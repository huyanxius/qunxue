import asyncio
import json
from uuid import uuid4

import pytest
from fastapi.routing import APIRoute, iter_route_contexts
from starlette.datastructures import Headers
from test_agent_memory import register
from test_private_response_cache import assert_private
from test_shared_knowledge_api import create_library, mutation
from test_teaching_assistant_api import create_activity

from qunxue_api.api.dependencies import get_current_session
from qunxue_api.api.private_cache import PrivateResponseCacheMiddleware

REMAINING_ROOTS = (
    "material-intake-runs", "match-runs", "decision-sets", "theory-plans",
    "method-plans", "frameworks", "teaching-activities", "roadshow",
)


def policy_headers(path):
    messages = []

    async def application(scope, receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": [
            (b"cache-control", b"public, max-age=60"),
        ]})
        await send({"type": "http.response.body", "body": b"synthetic"})

    async def receive():
        return {"type": "http.request", "body": b""}

    async def send(message):
        messages.append(message)

    asyncio.run(PrivateResponseCacheMiddleware(application)(
        {"type": "http", "path": path}, receive, send,
    ))
    return Headers(raw=messages[0]["headers"])


@pytest.mark.parametrize("root", REMAINING_ROOTS)
def test_remaining_root_policy_and_prefix_boundary(root):
    for suffix in ("", "/", "/synthetic/detail"):
        headers = policy_headers(f"/api/{root}{suffix}")
        assert headers["cache-control"] == "no-store"
        assert headers["pragma"] == "no-cache" and headers["expires"] == "0"
    assert policy_headers(f"/api/{root}-extra")["cache-control"] == "public, max-age=60"


def test_every_registered_session_dependency_has_private_cache_policy(plain_client):
    def needs_session(dependency):
        return dependency.call is get_current_session or any(
            needs_session(child) for child in dependency.dependencies
        )

    routes = [route for route in iter_route_contexts(plain_client.app.routes)
              if isinstance(route.original_route, APIRoute) and needs_session(route.dependant)]
    assert routes, "The coverage guard must inspect actual authenticated routes"
    missing = [f"{','.join(sorted(route.methods))} {route.path}" for route in routes
               if policy_headers(route.path)["cache-control"] != "no-store"]
    assert not missing, "Authenticated routes without no-store: " + "; ".join(missing)
    for path in ("/api/health", "/api/knowledge/directory", "/api/frontier/records",
                 "/api/phenomenon-examples", "/assets/app.js"):
        assert policy_headers(path)["cache-control"] == "public, max-age=60"


def test_remaining_api_errors_keep_status_and_private_headers(plain_client, tmp_path):
    client = plain_client
    client.app.state.roadshow_path = tmp_path / "missing-synthetic-config.json"
    identifier = str(uuid4())
    paths = [f"/api/{root}/{identifier}" for root in REMAINING_ROOTS
             if root not in {"decision-sets", "roadshow"}]
    requests = [("get", path, {}) for path in paths] + [
        ("get", "/api/roadshow", {}),
        ("post", f"/api/decision-sets/{identifier}/confirm", {
            "json": {"expected_decision_set_version": 1},
            "headers": {"Idempotency-Key": str(uuid4())},
        }),
    ]
    for method, path, kwargs in requests:
        response = client.request(method, path, **kwargs)
        assert response.status_code == 401, response.text
        assert_private(response)
    register(client)
    for method, path, kwargs in requests:
        response = client.request(method, path, **kwargs)
        assert response.status_code == (410 if "/frameworks/" in path else 404), response.text
        assert_private(response)
        if response.status_code == 410:
            assert 'rel="successor-version"' in response.headers["Link"]
    invalid = client.get("/api/method-plans/invalid")
    assert invalid.status_code == 422
    assert_private(invalid)


def test_teaching_private_activity_and_version_conflict(plain_client):
    client = plain_client
    register(client)
    kb = create_library(client)
    teacher = dict(client.cookies)
    assert mutation(client, "patch", f"/api/shared-knowledge-bases/{kb['id']}",
                    json={"sharing_enabled": True}).status_code == 200
    client.cookies.clear()
    register(client)
    assert mutation(client, "post", "/api/shared-knowledge-base-subscriptions",
                    json={"share_token": kb["share_token"]}).status_code == 200
    created = create_activity(client, kb)
    assert created.status_code == 201, created.text
    assert_private(created)
    path = f"/api/teaching-activities/{created.json()['id']}"
    response = client.get(path)
    assert response.status_code == 200 and response.json()["shared_with_teacher"] is False
    assert_private(response)
    updated = mutation(client, "patch", path,
                       json={"version": 1, "input": {"objectives": "合成私人教学目标"}})
    assert updated.status_code == 200
    assert_private(updated)
    conflict = mutation(client, "patch", path,
                        json={"version": 1, "shared_with_teacher": True})
    assert conflict.status_code == 409
    assert_private(conflict)
    assert client.get(path).json()["shared_with_teacher"] is False
    client.cookies.clear()
    client.cookies.update(teacher)
    denied = client.get(path)
    assert denied.status_code == 404 and "合成私人教学目标" not in denied.text
    assert_private(denied)


def test_roadshow_only_configured_account_can_read(unstarted_client, tmp_path):
    client = unstarted_client
    path = tmp_path / "synthetic-roadshow.json"
    # The route binds its settings path during startup, before any request.
    client.app.state.roadshow_path = path
    with client:
        owner = register(client)
    path.write_text(json.dumps({"user_id": owner, "cases": [{
        "title": "synthetic", "keywords": ["test"], "question": "test?",
        "options": ["test"], "steps": ["test"], "answer": "synthetic-private-answer",
    }]}), encoding="utf-8")
    with client:
        response = client.get("/api/roadshow")
        assert response.status_code == 200 and "synthetic-private-answer" in response.text
        assert "user_id" not in response.json()
        assert_private(response)
        client.cookies.clear()
        register(client)
        denied = client.get("/api/roadshow")
        assert denied.status_code == 404 and "synthetic-private-answer" not in denied.text
        assert_private(denied)
