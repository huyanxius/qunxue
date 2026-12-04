import logging

from fastapi import FastAPI
from starlette.testclient import TestClient

from qunxue_api.api.request_id import RequestIdMiddleware
from qunxue_api.api.security_events import SecurityEventsMiddleware


def test_security_logs_only_metadata_and_adds_headers(caplog):
    app = FastAPI()
    app.add_middleware(SecurityEventsMiddleware)
    app.add_middleware(RequestIdMiddleware)
    with TestClient(app) as client, caplog.at_level(logging.WARNING, logger="qunxue.security"):
        response = client.post("/api/unknown-private-id?secret=canary", content="private-canary",
                               headers={"Authorization": "Bearer synthetic-secret"})
    assert response.status_code == 404
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["X-Frame-Options"] == "DENY"
    assert "canary" not in caplog.text and "synthetic-secret" not in caplog.text
    assert "unknown-private-id" not in caplog.text
    assert response.headers["X-Request-ID"] in caplog.text
