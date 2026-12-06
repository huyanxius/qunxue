import asyncio
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from starlette.datastructures import Headers
from test_account_management_api import account_test_client
from test_agent_memory import register, save, seed_learning_source

from qunxue_api.adapters.sqlite.agent_conversation_model import AgentMessageRow
from qunxue_api.api.private_cache import PrivateResponseCacheMiddleware


@pytest.mark.parametrize("path,private", [
    ("/api/session", True), ("/api/session/login", True),
    ("/api/account/data-exports/example/download", True), ("/api/admin/users", True),
    ("/api/agent/turns", True), ("/api/memories/settings", True),
    ("/api/research-tasks", True), ("/api/research-tasks/", True),
    ("/api/research-tasks/example/materials/example/content", True),
    ("/api/research-documents", True), ("/api/research-documents/", True),
    ("/api/research-documents/example/export", True),
    ("/api/research-document-proposals", True), ("/api/research-document-proposals/", True),
    ("/api/research-document-proposals/example/accept", True),
    ("/api/shared-knowledge-bases", True), ("/api/shared-knowledge-bases/", True),
    ("/api/shared-knowledge-bases/example/documents/example/source", True),
    ("/api/shared-knowledge-base-subscriptions", True),
    ("/api/shared-knowledge-base-subscriptions/", True),
    ("/api/shared-knowledge-base-subscriptions/example", True),
    ("/api/course-profile", True), ("/api/course-profile/", True),
    ("/api/agents", False), ("/api/accounting", False),
    ("/api/research-tasks-extra", False), ("/api/research-task", False),
    ("/api/research-documents-extra", False), ("/api/research-document", False),
    ("/api/research-document-proposals-extra", False),
    ("/api/shared-knowledge-bases-extra", False),
    ("/api/shared-knowledge-base-subscriptions-extra", False),
    ("/api/course-profiles", False),
    ("/api/knowledge/directory", False), ("/assets/app.js", False),
])
def test_cache_policy_preserves_stream_messages_and_headers(path, private):
    chunks = [b"event: ready\n\n", b"data: partial\n\n", b"data: done\n\n"]
    delivered = []

    async def receive():
        return {"type": "http.request", "body": b""}

    async def send(message):
        delivered.append(message)

    async def stream(scope, receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": [
            (b"cache-control", b"public, max-age=3600"),
            (b"content-type", b"text/event-stream"),
            (b"set-cookie", b"session=test; HttpOnly"),
            (b"x-accel-buffering", b"no"),
            (b"x-request-id", b"synthetic"),
        ]})
        for index, chunk in enumerate(chunks):
            await send({"type": "http.response.body", "body": chunk,
                        "more_body": index < len(chunks) - 1})
            # Delivery occurs before the downstream app emits its next chunk.
            assert delivered[-1]["body"] == chunk

    asyncio.run(PrivateResponseCacheMiddleware(stream)(
        {"type": "http", "path": path}, receive, send,
    ))
    headers = Headers(raw=delivered[0]["headers"])
    assert headers["cache-control"] == ("no-store" if private else "public, max-age=3600")
    assert headers["set-cookie"] == "session=test; HttpOnly"
    assert headers["x-accel-buffering"] == "no" and headers["x-request-id"] == "synthetic"
    assert delivered[1:] == [
        {"type": "http.response.body", "body": chunk, "more_body": i < len(chunks) - 1}
        for i, chunk in enumerate(chunks)
    ]
    assert (headers.get("pragma") == "no-cache") is private
    assert (headers.get("expires") == "0") is private


def test_non_http_scope_is_forwarded_unchanged():
    messages = []

    async def application(scope, receive, send):
        assert scope["type"] == "websocket"
        await send({"type": "websocket.close", "code": 1000})

    async def receive():
        return {"type": "websocket.connect"}

    async def send(message):
        messages.append(message)

    asyncio.run(PrivateResponseCacheMiddleware(application)(
        {"type": "websocket", "path": "/api/agent"}, receive, send,
    ))
    assert messages == [{"type": "websocket.close", "code": 1000}]


def assert_private(response):
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers["Pragma"] == "no-cache"
    assert response.headers["Expires"] == "0"
    assert UUID(response.headers["X-Request-ID"]).version == 4


def test_private_api_success_errors_cookie_and_cors(plain_client):
    client = plain_client
    denied = client.get("/api/agent/conversations")
    assert denied.status_code == 401
    assert_private(denied)
    user = register(client)
    assert user
    conversation, _ = seed_learning_source(client, user)
    # This read exercises a complete turn. The learning-source helper creates
    # only a user message, which is intentionally not a complete chat fixture.
    from sqlalchemy import select

    with client.app.state.database.session() as session:
        source = session.scalar(select(AgentMessageRow).where(
            AgentMessageRow.conversation_id == str(conversation)
        ))
        session.add(AgentMessageRow(
            message_id=str(uuid4()), conversation_id=str(conversation), turn_id=source.turn_id,
            role="assistant", content="合成回答", citations=[], sequence=1,
            created_at=datetime.now(UTC),
        ))
    assert save(client).status_code == 201
    for path in ["/api/session", "/api/agent/conversations",
                 f"/api/agent/conversations/{conversation}", "/api/memories",
                 "/api/memories/settings"]:
        response = client.get(path, headers={"Origin": "http://localhost:5173"})
        assert response.status_code == 200
        assert_private(response)
        assert response.headers["Access-Control-Allow-Origin"] == "http://localhost:5173"
    invalid = client.post("/api/session/login", json={})
    assert invalid.status_code == 422
    assert_private(invalid)
    missing = client.get(f"/api/agent/conversations/{uuid4()}")
    assert missing.status_code == 404
    assert_private(missing)
    logout = client.post("/api/session/logout", headers={"Idempotency-Key": str(uuid4())})
    assert logout.status_code == 200
    assert_private(logout)
    assert "max-age=0" in logout.headers["Set-Cookie"].lower()
    public = client.get("/api/health")
    assert "no-store" not in public.headers.get("Cache-Control", "")


def test_account_export_headers_remain_private(tmp_path, monkeypatch, alembic_config):
    with account_test_client(tmp_path, monkeypatch, alembic_config) as client:
        register(client)
        created = client.post("/api/account/data-exports", json={"format": "json"},
                              headers={"Idempotency-Key": str(uuid4())})
        assert created.status_code == 201
        assert_private(created)
        export_id = created.json()["export_id"]
        for path in ["/api/account", "/api/account/sessions",
                     f"/api/account/data-exports/{export_id}",
                     f"/api/account/data-exports/{export_id}/download"]:
            response = client.get(path)
            assert response.status_code == 200
            assert_private(response)
        assert response.headers["X-Content-Type-Options"] == "nosniff"
        assert response.headers["Content-Disposition"].startswith("attachment;")
        denied = client.get("/api/admin/users")
        assert denied.status_code == 403
        assert_private(denied)
