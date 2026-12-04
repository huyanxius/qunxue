import asyncio
from uuid import uuid4

import pytest
from starlette.testclient import TestClient
from test_agent_memory import register
from test_shared_knowledge_api import create_library, mutation

from qunxue_api.api.csrf import RequestOriginMiddleware


@pytest.mark.parametrize("headers,allowed", [
    ({"Origin": "https://api.example.test"}, True),
    ({"Origin": "https://api.example.test:443"}, True),
    ({"Origin": "https://front.example.test"}, True),
    ({"Referer": "https://front.example.test/page?q=1"}, True),
    ({"Sec-Fetch-Site": "same-origin"}, True), ({}, True),
    ({"Origin": "null"}, False),
    ({"Origin": "https://front.example.test.evil.invalid"}, False),
    ({"Origin": "https://front.example.test@evil.invalid"}, False),
    ({"Origin": "https://front.example.test/path"}, False),
    ({"Origin": "https://front.example.test:0"}, False),
    ({"Origin": "https://front.example.test:invalid"}, False),
    ({"Origin": ""}, False),
    ({"Origin": "https://front.example.test:444"}, False),
    ({"Origin": "https://front.example.test https://api.example.test"}, False),
    ({"Origin": "https://evil.invalid", "Referer": "https://front.example.test/page"}, False),
    ({"Origin": "https://evil.invalid", "Sec-Fetch-Site": "same-origin"}, False),
    ({"Referer": "https://evil.invalid/page"}, False),
    ({"Sec-Fetch-Site": "cross-site"}, False),
    ({"Sec-Fetch-Site": "same-site"}, False),
    ({"Origin": "https://evil.invalid", "X-Forwarded-Host": "evil.invalid"}, False),
])
def test_origin_policy_before_body_or_handler(headers, allowed):
    called = []
    messages = []

    async def downstream(scope, receive, send):
        called.append(True)
        assert (await receive())["body"] == b"synthetic-upload"
        await send({"type": "http.response.start", "status": 204, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    async def receive():
        assert allowed, "Rejected requests must not read the upload body"
        return {"type": "http.request", "body": b"synthetic-upload"}

    async def send(message):
        messages.append(message)

    scope = {"type": "http", "path": "/api/example", "method": "POST", "scheme": "https",
             "server": ("api.example.test", 443), "headers": [
                 (k.lower().encode(), v.encode()) for k, v in headers.items()
             ]}
    asyncio.run(RequestOriginMiddleware(downstream, allowed_origins=["https://front.example.test"])(
        scope, receive, send,
    ))
    assert bool(called) is allowed
    assert messages[0]["status"] == (204 if allowed else 403)


def test_browser_origin_rejection_does_not_mutate_or_logout(plain_client):
    client = plain_client
    register(client)
    kb = create_library(client)
    path = f"/api/shared-knowledge-bases/{kb['id']}"
    hostile = {"Origin": "https://evil.invalid", "Idempotency-Key": str(uuid4())}
    rejected = client.patch(path, headers=hostile, json={"name": "不应生效"})
    assert rejected.status_code == 403
    assert rejected.json()["error"]["code"] == "forbidden"

    assert rejected.json()["error"]["trace_id"] == rejected.headers["X-Request-ID"]
    assert "Set-Cookie" not in rejected.headers
    assert client.get(path).json()["name"] == kb["name"]
    assert client.post("/api/session/logout", headers=hostile).status_code == 403
    assert client.get("/api/session").status_code == 200
    for origin in ("http://testserver", "http://localhost:5173"):
        response = client.patch(path, headers={"Origin": origin, "Idempotency-Key": str(uuid4())},
                                json={"name": "可信修改"})
        assert response.status_code == 200

        if origin == "http://localhost:5173":
            assert response.headers["Access-Control-Allow-Origin"] == origin
    assert client.get(path).json()["name"] == "可信修改"
    # Anonymous endpoints also reject browser provenance before payload validation.
    with TestClient(client.app) as anonymous:
        assert anonymous.post("/api/session/login", headers=hostile, json={}).status_code == 403


def test_duplicate_origin_and_fallback_and_safe_requests(plain_client):
    client = plain_client
    register(client)
    kb = create_library(client)
    path = f"/api/shared-knowledge-bases/{kb['id']}"
    duplicate = client.patch(path, json={"name": "拒绝"}, headers=[
        ("Origin", "http://testserver"), ("Origin", "http://testserver"),
        ("Idempotency-Key", str(uuid4())),
    ])
    assert duplicate.status_code == 403
    for headers in ({"Referer": "https://evil.invalid/page"}, {"Sec-Fetch-Site": "cross-site"}):
        response = client.patch(path, headers={**headers, "Idempotency-Key": str(uuid4())},
                                json={"name": "拒绝"})
        assert response.status_code == 403
    trusted = client.patch(path, headers={"Referer": "http://localhost:5173/courses",
                                         "Idempotency-Key": str(uuid4())},
                           json={"name": "Referer 兼容"})
    assert trusted.status_code == 200
    assert mutation(client, "patch", path, json={"name": "脚本兼容"}).status_code == 200
    assert client.get(path, headers={"Origin": "https://evil.invalid"}).status_code == 200
    preflight = client.options(path, headers={
        "Origin": "http://localhost:5173", "Access-Control-Request-Method": "PATCH",
        "Access-Control-Request-Headers": "Idempotency-Key,Content-Type",
    })
    assert preflight.status_code == 200


def test_multipart_upload_rejects_hostile_origin_without_creating_a_document(plain_client):
    client = plain_client
    register(client)
    kb = create_library(client)
    path = f"/api/shared-knowledge-bases/{kb['id']}"
    file = ("synthetic.txt", b"synthetic-private-material", "text/plain")
    rejected = client.post(
        f"{path}/documents", files={"file": file},
        headers={"Origin": "https://evil.invalid", "Idempotency-Key": str(uuid4())},
    )
    assert rejected.status_code == 403

    assert client.get(path).json()["documents"] == []
    uploaded = client.post(
        f"{path}/documents", files={"file": file},
        headers={"Origin": "http://localhost:5173", "Idempotency-Key": str(uuid4())},
    )
    assert uploaded.status_code == 201, uploaded.text
    assert uploaded.headers["Access-Control-Allow-Origin"] == "http://localhost:5173"
    assert uploaded.json()["status"] == "ready"



@pytest.mark.parametrize("kind,path,method", [
    ("http", "/api/example", "GET"), ("http", "/api/example", "HEAD"),
    ("http", "/api/example", "OPTIONS"), ("http", "/api-other", "POST"),
    ("websocket", "/api/agent", None),
])
def test_unaffected_requests_are_passed_through(kind, path, method):
    seen = []
    scope = {"type": kind, "path": path, "headers": [(b"origin", b"null")]}
    if method:
        scope["method"] = method

    async def downstream(actual, receive, send):
        assert actual is scope
        seen.append(True)

    async def receive():
        raise AssertionError("Middleware must not consume the body")

    async def send(message):
        raise AssertionError("Middleware must not synthesize a response")

    asyncio.run(RequestOriginMiddleware(downstream, allowed_origins=[])(scope, receive, send))
    assert seen == [True]


@pytest.mark.parametrize("origin,forwarded,allowed", [
    ("https://qunxue.xyz", "https", True),
    ("https://qunxue.xyz", "http", True),
    ("https://evil.invalid", "https", False),
])
def test_explicit_public_origin_survives_tls_termination(origin, forwarded, allowed):
    from fastapi import FastAPI

    app = FastAPI()
    app.add_middleware(RequestOriginMiddleware, allowed_origins=["https://qunxue.xyz"])

    @app.post("/api/change")
    def change():
        return {"ok": True}

    with TestClient(app, base_url="http://backend.internal") as client:
        response = client.post("/api/change", headers={
            "Origin": origin, "X-Forwarded-Proto": forwarded,
            "X-Forwarded-Host": "evil.invalid",
        })
    assert response.status_code == (200 if allowed else 403)
