from datetime import timedelta
from uuid import UUID, uuid4

HEADERS = {"Idempotency-Key": "synthetic-auth-key"}


def assert_id(response):
    value = response.headers["X-Request-ID"]
    assert UUID(value).version == 4
    if response.status_code >= 400:
        assert response.json()["error"]["trace_id"] == value
    return value


def test_auth_session_routes_correlate_without_changing_cookie_or_disclosure(
    plain_client, request_clock,
):
    client = plain_client
    email = "r24-auth@example.test"
    password = "synthetic-passphrase"
    assert (
        client.post(
            "/api/session/register",
            json={"email": email, "password": password},
            headers={"Idempotency-Key": str(uuid4())},
        ).status_code
        == 201
    )

    validation = client.post("/api/session/login", json={}, headers=HEADERS)
    assert validation.status_code == 422
    assert_id(validation)
    assert validation.json()["error"]["code"] == "validation_error"

    login = client.post(
        "/api/session/login", json={"email": email, "password": password}, headers=HEADERS
    )
    assert login.status_code == 200
    assert "httponly" in login.headers["Set-Cookie"].lower()
    assert_id(login)

    current = client.get("/api/session")
    assert current.status_code == 200
    assert_id(current)
    assert current.json()["session_id"] == login.json()["session_id"]

    invalid_logout = client.post("/api/session/logout")
    assert invalid_logout.status_code == 422
    assert_id(invalid_logout)

    logout = client.post("/api/session/logout", headers=HEADERS)
    assert logout.status_code == 200
    assert_id(logout)
    assert "max-age=0" in logout.headers["Set-Cookie"].lower()
    for rejected in (
        client.get("/api/session"),
        client.post("/api/session/logout", headers=HEADERS),
    ):
        assert rejected.status_code == 401
        assert_id(rejected)
        assert rejected.json()["error"]["code"] == "unauthenticated"
        assert "max-age=0" in rejected.headers["Set-Cookie"].lower()

    limited = client.post(
        "/api/session/login", json={"email": email, "password": password}, headers=HEADERS
    )
    assert limited.status_code == 429
    assert_id(limited)
    assert "set-cookie" not in limited.headers

    request_clock[0] += timedelta(seconds=2)
    known = client.post(
        "/api/session/login",
        json={"email": email, "password": "incorrect-password"},
        headers=HEADERS,
    )
    request_clock[0] += timedelta(seconds=2)
    absent = client.post(
        "/api/session/login",
        json={"email": "unknown@example.test", "password": "incorrect-password"},
        headers=HEADERS,
    )
    assert known.status_code == absent.status_code == 401
    assert assert_id(known) != assert_id(absent)
    assert {key: known.json()["error"][key] for key in ("code", "message")} == {
        key: absent.json()["error"][key] for key in ("code", "message")
    }
    assert known.json()["error"]["code"] == "unauthenticated"
    assert "set-cookie" not in known.headers

    paths = client.app.openapi()["paths"]
    for path, method in (
        ("/api/session", "get"),
        ("/api/session/login", "post"),
        ("/api/session/logout", "post"),
    ):
        responses = paths[path][method]["responses"]
        for status in ("200", "401"):
            assert responses[status]["headers"]["X-Request-ID"]["schema"]["format"] == "uuid"
        if method == "post":
            assert responses["422"]["headers"]["X-Request-ID"]["schema"]["format"] == "uuid"
        assert "headers" not in responses["501"]
    login_limit_headers = paths["/api/session/login"]["post"]["responses"]["429"]["headers"]
    assert login_limit_headers["X-Request-ID"]["schema"]["format"] == "uuid"
    assert login_limit_headers["Retry-After"]["schema"]["type"] == "integer"
