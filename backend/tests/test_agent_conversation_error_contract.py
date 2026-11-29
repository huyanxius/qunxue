import json
from http.cookies import SimpleCookie
from pathlib import Path
from uuid import UUID, uuid4

from qunxue_api.adapters.sqlite.agent_conversation_repository import SqliteConversationRepository
from qunxue_api.modules.agent_conversation import ConversationService

LIST = "/api/agent/conversations"
ITEM = f"{LIST}/{{conversation_id}}"
WRITE_KEY = {"Idempotency-Key": "synthetic-conversation-key"}
UNTRUSTED_ID = "untrusted-client-request-id"
AUTH = ("unauthenticated", "请先登录。")
HIDDEN = ("not_found", "对话不存在或无权访问。")
INVALID = ("validation_error", "Request validation failed.")


def register(client):
    client.cookies.clear()
    response = client.post(
        "/api/session/register",
        json={"email": f"{uuid4()}@example.test", "password": "synthetic-password"},
        headers=WRITE_KEY,
    )
    assert response.status_code == 201
    return UUID(response.json()["user"]["user_id"])


def create_conversation(client, owner):
    with client.app.state.database.session() as session:
        return ConversationService(SqliteConversationRepository(session)).create_conversation(
            user_id=owner, title="Synthetic original title",
        )


def request(client, method, path, *, headers=None, **kwargs):
    return client.request(
        method, path, headers={"X-Request-ID": UNTRUSTED_ID, **(headers or {})}, **kwargs,
    )


def response_contract(client, response, method, path):
    schema = client.app.openapi()
    operation = schema["paths"][path][method.lower()]
    exported = json.loads((Path(__file__).resolve().parents[1] / "openapi.json").read_text())
    assert operation == exported["paths"][path][method.lower()]
    success = "204" if method == "DELETE" else "200"
    assert set(operation["responses"]) == {success, "401", "404", "422"}
    recorded = operation["responses"][str(response.status_code)]
    expected_headers = {"X-Request-ID"}
    if response.status_code == 401:
        expected_headers.add("Set-Cookie")
        settings = client.app.state.settings
        session = SimpleCookie(response.headers["Set-Cookie"])[settings.session_cookie_name]
        assert session.value == ""
        assert session["max-age"] == "0"
        assert session["expires"]
        assert session["path"] == "/"
        assert session["httponly"]
        assert bool(session["secure"]) == settings.session_cookie_secure
        assert session["samesite"] == settings.session_cookie_samesite
    else:
        assert "Set-Cookie" not in response.headers
    assert set(recorded["headers"]) == expected_headers
    assert recorded["headers"]["X-Request-ID"]["schema"] == {"type": "string", "format": "uuid"}
    assert UUID(response.headers["X-Request-ID"]).version == 4
    assert "WWW-Authenticate" not in response.headers
    assert "Retry-After" not in response.headers
    return recorded


def checked_error(client, response, method, path, status, expected):
    assert response.status_code == status
    recorded = response_contract(client, response, method, path)
    assert response.headers["Content-Type"] == "application/json"
    assert recorded["content"]["application/json"]["schema"]["$ref"] == (
        "#/components/schemas/ErrorResponse"
    )
    assert set(response.json()) == {"error"}
    error = response.json()["error"]
    assert set(error) == {"code", "message", "trace_id"}
    assert (error["code"], error["message"]) == expected
    assert error["trace_id"] == response.headers["X-Request-ID"]
    assert UNTRUSTED_ID not in response.text
    return error


def test_agent_conversation_401_clear_cookie_and_422_parse_order(plain_client):
    client = plain_client
    target = ITEM.format(conversation_id=uuid4())
    cases = [
        ("GET", LIST, LIST, {}),
        ("GET", target, ITEM, {}),
        ("PATCH", target, ITEM, {"headers": WRITE_KEY, "json": {"title": "Synthetic"}}),
        ("DELETE", target, ITEM, {"headers": WRITE_KEY}),
    ]
    ids = set()
    for method, path, schema_path, kwargs in cases:
        for cookie in (None, "invalid-synthetic-cookie"):
            client.cookies.clear()
            if cookie:
                client.cookies.set(client.app.state.settings.session_cookie_name, cookie)
            response = request(client, method, path, **kwargs)
            ids.add(checked_error(client, response, method, schema_path, 401, AUTH)["trace_id"])
            if cookie:
                assert cookie not in response.text
    assert len(ids) == 8

    path = ITEM.format(conversation_id="synthetic-invalid-uuid")
    unauthorized = request(client, "PATCH", path, json={"title": " "})
    checked_error(client, unauthorized, "PATCH", ITEM, 401, AUTH)
    malformed = request(
        client, "PATCH", path, headers={"Content-Type": "application/json"},
        content='{"title":"synthetic-malformed-marker"',
    )
    checked_error(client, malformed, "PATCH", ITEM, 422, INVALID)
    assert "synthetic-malformed-marker" not in malformed.text
    assert "synthetic-invalid-uuid" not in malformed.text


def test_agent_conversation_hides_ownership_and_rejects_invalid_writes(plain_client):
    client = plain_client
    owner_id = register(client)
    item = create_conversation(client, owner_id)
    session_name = client.app.state.settings.session_cookie_name
    owner_cookie = {session_name: client.cookies.get(session_name)}
    register(client)
    target = ITEM.format(conversation_id=item.conversation_id)
    missing = ITEM.format(conversation_id=uuid4())
    assert request(client, "GET", LIST).json() == {"items": []}
    for method, kwargs in [
        ("GET", {}),
        ("PATCH", {"headers": WRITE_KEY, "json": {"title": "Synthetic other owner patch"}}),
        ("DELETE", {"headers": WRITE_KEY}),
    ]:
        results = []
        for path in (missing, target):
            response = request(client, method, path, **kwargs)
            error = checked_error(client, response, method, ITEM, 404, HIDDEN)
            assert str(item.conversation_id) not in response.text
            results.append({key: value for key, value in error.items() if key != "trace_id"})
        assert results[0] == results[1]

    for method, path, kwargs in [
        ("GET", ITEM.format(conversation_id="bad-synthetic-uuid"), {}),
        ("PATCH", target, {"headers": WRITE_KEY, "json": {"title": " "}}),
        ("PATCH", target, {"headers": WRITE_KEY, "json": {"title": "X" * 121}}),
        ("PATCH", target, {"json": {"title": "Synthetic title without key"}}),
        ("DELETE", target, {"headers": {"Idempotency-Key": "short"}}),
    ]:
        response = request(client, method, path, **kwargs)
        checked_error(client, response, method, ITEM, 422, INVALID)

    client.cookies.clear()
    client.cookies.update(owner_cookie)
    detail = request(client, "GET", target)
    assert detail.status_code == 200
    assert detail.json()["title"] == "Synthetic original title"


def test_agent_conversation_success_and_scope_boundary(plain_client):
    client = plain_client
    missing = ITEM.format(conversation_id=uuid4())
    adjacent = f"{missing}/research-map/nodes/synthetic"
    adjacent_body = {
        "title": "Synthetic", "summary": "", "expected_title": "", "expected_version": 0,
    }
    unauthorized = request(client, "PATCH", adjacent, headers=WRITE_KEY, json=adjacent_body)
    assert unauthorized.status_code == 401
    assert unauthorized.json()["error"]["trace_id"] != unauthorized.headers["X-Request-ID"]
    item = create_conversation(client, register(client))
    for status, body in ((404, adjacent_body), (422, {})):
        response = request(client, "PATCH", adjacent, headers=WRITE_KEY, json=body)
        assert response.status_code == status
        assert response.json()["error"]["trace_id"] != response.headers["X-Request-ID"]

    target = ITEM.format(conversation_id=item.conversation_id)
    for method, path, template, kwargs, status in [
        ("GET", LIST, LIST, {}, 200),
        ("GET", target, ITEM, {}, 200),
        ("PATCH", target, ITEM, {"headers": WRITE_KEY, "json": {"title": " Renamed "}}, 200),
        ("DELETE", target, ITEM, {"headers": WRITE_KEY}, 204),
    ]:
        response = request(client, method, path, **kwargs)
        assert response.status_code == status
        recorded = response_contract(client, response, method, template)
        assert response.headers["Content-Type"] == "application/json"
        if method == "PATCH":
            assert response.json()["title"] == "Renamed"
        if method == "DELETE":
            assert response.content == b""
            assert "content" not in recorded

    repeat = request(client, "DELETE", target, headers=WRITE_KEY)
    checked_error(client, repeat, "DELETE", ITEM, 404, HIDDEN)
