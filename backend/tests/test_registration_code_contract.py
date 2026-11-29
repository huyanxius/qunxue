from uuid import UUID

from fastapi.testclient import TestClient

from qunxue_api.modules.identity import EmailDeliveryUnavailable

PATH = "/api/session/registration-code"
CLIENT_HEADERS = {"Idempotency-Key": "synthetic-r24-code", "X-Request-ID": "fake-id"}
ORIGIN = "http://localhost:5173"


class SyntheticProvider:
    def __init__(self, *, fails: bool = False) -> None:
        self.fails = fails

    def send_verification_code(self, _email: str, _code: str) -> None:
        if self.fails:
            raise EmailDeliveryUnavailable


def check_correlation(response) -> str:
    request_id = response.headers["X-Request-ID"]
    assert UUID(request_id).version == 4
    assert request_id != CLIENT_HEADERS["X-Request-ID"]
    if response.status_code >= 400:
        assert response.json()["error"]["trace_id"] == request_id
    return request_id


def test_registration_code_uses_documented_server_id_and_preserves_errors(plain_client):
    client = plain_client
    client.app.state.email_provider = SyntheticProvider()
    first = client.post(PATH, json={"email": "r24@example.test"}, headers=CLIENT_HEADERS)
    assert first.status_code == 202
    first_id = check_correlation(first)

    rejected = client.post(PATH, json={}, headers={**CLIENT_HEADERS, "Origin": ORIGIN})
    assert rejected.status_code == 422
    assert check_correlation(rejected) != first_id
    assert rejected.json()["error"]["code"] == "validation_error"
    assert rejected.headers["Access-Control-Allow-Origin"] == ORIGIN
    exposed = rejected.headers["Access-Control-Expose-Headers"].lower()
    assert "x-request-id" in exposed and "retry-after" in exposed

    client.app.state.reserve_session_request = lambda **_kwargs: False
    denied = client.post(PATH, json={"email": "r24@example.test"}, headers=CLIENT_HEADERS)
    assert denied.status_code == 429
    check_correlation(denied)
    assert denied.json()["error"]["code"] == "email_verification_rate_limited"
    assert int(denied.headers["Retry-After"]) > 0

    client.app.state.reserve_session_request = lambda **_kwargs: True
    client.app.state.email_provider = SyntheticProvider(fails=True)
    failed = client.post(PATH, json={"email": "other@example.test"}, headers=CLIENT_HEADERS)
    assert failed.status_code == 503
    check_correlation(failed)
    assert failed.json()["error"]["code"] == "email_delivery_unavailable"

    operation = client.app.openapi()["paths"][PATH]["post"]["responses"]
    for status in ("202", "422", "429", "503"):
        assert operation[status]["headers"]["X-Request-ID"]["schema"]["format"] == "uuid"
    assert operation["429"]["headers"]["Retry-After"]["schema"]["type"] == "integer"


def test_request_id_does_not_change_allow_or_generic_error_body(plain_client):
    client = plain_client

    @client.app.get("/r24-synthetic-failure")
    def synthetic_failure():
        raise RuntimeError("synthetic private detail")

    method = client.get(PATH)
    assert method.status_code == 405
    assert "POST" in method.headers["Allow"]
    assert UUID(method.headers["X-Request-ID"]).version == 4
    assert method.json()["error"]["code"] == "method_not_allowed"

    wrapped = TestClient(client.app, raise_server_exceptions=False)
    failure = wrapped.get("/r24-synthetic-failure")
    assert failure.status_code == 500
    assert failure.text == "Internal Server Error"
    assert UUID(failure.headers["X-Request-ID"]).version == 4
