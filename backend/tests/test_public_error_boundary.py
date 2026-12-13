"""Exercise the mounted error boundary, not just its Python return value."""

import logging
from hashlib import sha256
from io import BytesIO
from uuid import UUID, uuid4
from zipfile import ZipFile

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from test_research_project_exchange_api import _create_existing_research, _register

from qunxue_api.adapters.model import ModelInvocationError
from qunxue_api.api.contracts.common import ErrorResponse
from qunxue_api.modules.billing import (
    BillingBudgetExceeded,
    BillingContextMissing,
    BillingReplayBlocked,
    CreditRunInProgress,
    CreditsDepleted,
)

_CALLER_ID = "0c1617a9-d6a6-467c-8a7d-44c7ae5c28f6"
_ORIGIN = "http://localhost:5173"
_HEADERS = {"X-Request-ID": _CALLER_ID, "Origin": _ORIGIN, "Idempotency-Key": "r24-public-error"}


def _error_id(response: Response, status: int, code: str, message: str) -> str:
    assert response.status_code == status, response.text
    assert response.headers["content-type"] == "application/json"
    server_id = response.headers["x-request-id"]
    assert UUID(server_id).version == 4 and server_id != _CALLER_ID
    assert response.headers.get_list("x-request-id") == [server_id]
    exposed = response.headers["access-control-expose-headers"].lower()
    assert "x-request-id" in exposed and "retry-after" in exposed
    payload = response.json()
    ErrorResponse.model_validate(payload)
    assert payload == {"error": {"code": code, "message": message, "trace_id": server_id}}
    return server_id


def test_real_exchange_replay_and_research_errors_use_distinct_server_ids(plain_client: TestClient):
    client = plain_client
    _register(client)
    task = _create_existing_research(client)
    path = f"/api/research-tasks/{task['task_id']}"
    archive = f"{path}/exchange/archive"
    exported = client.post(archive, headers=_HEADERS)
    assert exported.status_code == 200 and exported.headers["content-type"] == "application/zip"
    assert exported.headers["x-qunxue-artifact-sha256"] == sha256(exported.content).hexdigest()
    audit = f"{path}/exchange/audit"
    history = client.get(audit).json()["items"]
    assert len(history) == 1 and history[0]["event_type"] == "project.exported"

    missing = uuid4()
    cases = [
        (
            client.post(archive, headers=_HEADERS),
            409,
            "idempotency_conflict",
            "exchange request key was already used; use the recorded exchange ID",
        ),
        (
            client.post(
                f"{path}/analysis/coding-plans/{missing}/revoke",
                headers=_HEADERS,
                json={"expected_version": 1, "reason": "合成确认"},
            ),
            404,
            "not_found",
            "编码计划不存在或无权访问。",
        ),
        (
            client.get(f"{path}/batch-coding/{missing}", headers=_HEADERS),
            404,
            "not_found",
            "批量编码批次不存在。",
        ),
        (
            client.get(f"/api/method-plans/{missing}", headers=_HEADERS),
            404,
            "not_found",
            "MethodPlan not found.",
        ),
        (
            client.post(
                f"/api/agent/conversations/{missing}/theory-plan-confirmation-receipts",
                headers=_HEADERS,
                json={},
            ),
            404,
            "not_found",
            "确认回执不可用。",
        ),
    ]
    ids = [_error_id(*case) for case in cases]
    assert len(set(ids + [exported.headers["x-request-id"]])) == len(cases) + 1
    assert client.get(audit).json()["items"] == history
    assert client.get(path).json()["version"] == task["version"]
    app = client.app
    assert isinstance(app, FastAPI)
    operation = app.openapi()["paths"]["/api/research-tasks/{task_id}/exchange/archive"]
    schema = operation["post"]["responses"]["409"]["content"]["application/json"]["schema"]
    assert schema == {"$ref": "#/components/schemas/ErrorResponse"}


def test_preview_errors_keep_private_archive_diagnostics_out_of_the_response(
    plain_client: TestClient,
):
    client = plain_client
    _register(client)
    task = _create_existing_research(client)
    path = f"/api/research-tasks/{task['task_id']}/exchange"
    marker = "synthetic-interview-private"
    duplicates = BytesIO()
    with ZipFile(duplicates, "w") as archive:
        archive.writestr(f"{marker}.txt", b"one")
        with pytest.warns(UserWarning, match="Duplicate name"):
            archive.writestr(f"{marker}.txt", b"two")
    invalid_xml = BytesIO()
    with ZipFile(invalid_xml, "w") as archive:
        archive.writestr("project.qde", f"<{marker} />")
    responses = [
        client.post(
            f"{path}/qdpx-preview",
            headers={**_HEADERS, "Idempotency-Key": str(uuid4())},
            files={"file": ("preview.qdpx", data.getvalue(), "application/vnd.qdpx")},
        )
        for data in (duplicates, invalid_xml)
    ]
    for response in responses:
        assert marker not in response.text
        _error_id(
            response,
            422,
            "validation_error",
            "这份 QDPX 文件无法读取。请重新导出完整的 .qdpx 文件后再上传。",
        )
    assert client.get(f"{path}/audit").json()["items"] == []


def test_billing_errors_correlate_without_replacing_model_traces_or_retry_headers(
    plain_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
):
    # Alembic's in-process fileConfig disables existing loggers in tests only.
    logger = logging.getLogger("qunxue_api.api.billing_errors")
    monkeypatch.setattr(logger, "disabled", False)
    caplog.set_level(logging.WARNING, logger=logger.name)
    client = plain_client
    _register(client)
    app = client.app
    assert isinstance(app, FastAPI)
    created = client.post(
        "/api/research-tasks", headers=_HEADERS, json={"entry_type": "direct_input"}
    )
    assert created.status_code == 201
    task = f"/api/research-tasks/{created.json()['task_id']}"
    submitted = client.post(
        f"{task}/inputs/direct",
        headers=_HEADERS,
        json={"phenomenon": "合成输入"},
    )
    assert submitted.status_code == 200

    def fail_before_invocation(error):
        # Keep validation, authenticated ownership and exception dispatch mounted.
        # Only the billing/extraction boundary is synthetic; no model can be called.
        def stop(**kwargs):
            raise error

        monkeypatch.setattr(app.state, "phenomenon_extraction_scope", stop)
        return client.post(
            f"{task}/phenomenon-candidates",
            headers=_HEADERS,
            json={"expected_task_version": 1, "requested_count": 1},
        )

    private = "synthetic-provider-private-value"
    shortage = (402, "credits_depleted", "额度不足，请前往账户设置查看积分。")
    busy = (409, "credit_run_in_progress", "已有一轮在进行，完成后可继续发送。")
    cases = [
        (CreditsDepleted(), *shortage),
        (BillingBudgetExceeded(private, reason="credits_depleted"), *shortage),
        (CreditRunInProgress(), *busy),
        (BillingBudgetExceeded(private, reason="credits_frozen"), *busy),
        (BillingReplayBlocked(private), 409, "conflict", "这条请求已处理，请刷新查看结果。"),
        (
            BillingContextMissing(private, reason=private),
            503,
            "capability_unavailable",
            "本轮未完成。你的问题还在，可以重新发送。",
        ),
    ]
    failures = [
        (fail_before_invocation(error), status, code, message)
        for error, status, code, message in cases
    ]

    # A real domain trace has a different owner; a blanket JSON rewrite would lose it.
    model_trace = uuid4()
    invocation = fail_before_invocation(
        ModelInvocationError(
            code="model_timeout",
            message="合成超时",
            trace_id=model_trace,
            request_id=uuid4(),
            provider="fixture",
        )
    )
    assert invocation.status_code == 503
    assert invocation.json()["error"]["trace_id"] == str(model_trace)
    monkeypatch.setattr(app.state, "reserve_session_request", lambda **kw: False)
    denied = client.post(
        "/api/session/registration-code", headers=_HEADERS, json={"email": "fixture@example.test"}
    )
    assert denied.status_code == 429 and denied.headers["retry-after"] == "60"
    assert denied.json()["error"]["trace_id"] == denied.headers["x-request-id"]
    warnings = [record.getMessage() for record in caplog.records if record.name == logger.name]
    assert warnings == ["Billing operation stopped: BillingContextMissing"]
    assert private not in caplog.text
    receipts = [_error_id(*failure) for failure in failures]
    assert len(set(receipts)) == len(cases)
    assert all("retry-after" not in failure[0].headers for failure in failures)
    assert invocation.headers["x-request-id"] not in {_CALLER_ID, str(model_trace), *receipts}
