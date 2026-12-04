"""The analysis router correlates its own errors with the public request ID."""

import json
from contextlib import closing
from pathlib import Path
from uuid import UUID, uuid4

from fastapi.testclient import TestClient
from httpx import Response
from sqlalchemy import select
from test_research_analysis_api import _authenticate, _material, _task

from qunxue_api.adapters.sqlite import ResearchAnalysisWriteRequestRow
from qunxue_api.api.contracts.common import ErrorResponse

CODES = "/api/research-tasks/{task_id}/analysis/codes"
CODE_DECISION = CODES + "/{code_id}/decision"


def _persisted_state(client: TestClient, base: str, task_id: str) -> tuple:
    snapshot = client.get(base)
    audit = client.get(f"{base}/audit")
    assert snapshot.status_code == audit.status_code == 200
    write = ResearchAnalysisWriteRequestRow
    with client.app.state.database.session() as session:
        claims = session.execute(
            select(write.namespace, write.idempotency_key, write.operation, write.result_id)
            .where(write.task_id == task_id)
            .order_by(write.request_id)
        ).all()
    return snapshot.content, audit.content, claims


def _checked_error(
    response: Response, *, status: int, code: str, message: str, caller_id: str
) -> tuple[str, str]:
    assert response.status_code == status, response.text
    body = response.json()
    trace_id = ErrorResponse.model_validate(body).error.trace_id
    server_id = response.headers["X-Request-ID"]
    assert body == {"error": {"code": code, "message": message, "trace_id": trace_id}}
    assert UUID(trace_id).version == UUID(server_id).version == 4
    assert caller_id not in {server_id, trace_id}
    return server_id, trace_id


def _assert_code_conflicts_match_contract(
    client: TestClient, failures: dict[str, Response]
) -> None:
    live = client.app.openapi()
    exported_path = Path(__file__).resolve().parents[1] / "openapi.json"
    exported = json.loads(exported_path.read_text(encoding="utf-8"))
    missing = []
    for path, response in failures.items():
        operation = live["paths"][path]["post"]
        assert operation == exported["paths"][path]["post"]
        recorded = operation["responses"].get(str(response.status_code))
        if recorded is None:
            missing.append(path)
            continue
        assert response.headers["Content-Type"] == "application/json"
        assert recorded["content"]["application/json"]["schema"] == {
            "$ref": "#/components/schemas/ErrorResponse",
        }
        assert set(recorded["headers"]) == {"X-Request-ID"}
        assert recorded["headers"]["X-Request-ID"]["schema"] == {
            "type": "string", "format": "uuid",
        }
        assert "Retry-After" not in response.headers
        assert "Set-Cookie" not in response.headers
    assert not missing, f"Actual HTTP 409 omitted from OpenAPI: {missing}"


def test_analysis_business_errors_share_server_request_id_without_changing_records(
    plain_client: TestClient,
) -> None:
    client = plain_client
    owner_id = UUID(_authenticate(client))
    task_id = _task(client)
    material, segment = _material(client, task_id)
    base = f"/api/research-tasks/{task_id}/analysis"
    annotations = f"{base}/annotations"
    caller_id = str(uuid4())

    def headers(key: str | None = None) -> dict[str, str]:
        return {"Idempotency-Key": key or str(uuid4()), "X-Request-ID": caller_id}

    annotation_payload = {
        "material_id": material["material_id"],
        "parse_id": segment["parse_id"],
        "segment_id": segment["segment_id"],
        "quote_start": 0,
        "quote_end": 3,
        "annotation_kind": "descriptive",
        "note": "保留合成访谈中的原始标注。",
    }
    annotation_key = headers()
    created = client.post(annotations, headers=annotation_key, json=annotation_payload)
    assert created.status_code == 201, created.text

    # Set up a real persisted candidate without running a model; both decisions
    # below use the ordinary authenticated endpoint with its actual SQLite CAS.
    with client.app.state.research_analysis_application_scope() as analysis:
        candidate = analysis.propose_code_from_agent(
            user_id=owner_id,
            task_id=UUID(task_id),
            label="家庭照护",
            definition="家庭成员的照护责任。",
            annotation_ids=(UUID(created.json()["annotation_id"]),),
            rationale="依据已录入的合成标注。",
            conversation_id=uuid4(),
            agent_run_id=uuid4(),
            agent_turn_id=uuid4(),
            tool_call_id="synthetic-analysis-trace",
        )
    code_decision = f"{base}/codes/{candidate.code_id}/decision"
    decision_payload = {
        "expected_version": candidate.version, "decision": "confirmed", "reason": "复核后确认",
    }
    decision_key = headers()
    decision = client.post(code_decision, headers=decision_key, json=decision_payload)
    assert decision.status_code == 200, decision.text
    assert decision.json()["version"] == candidate.version + 1
    assert decision.json()["status"] == "confirmed"
    committed = _persisted_state(client, base, task_id)
    missing_theme = f"{base}/workspace/themes/{uuid4()}/decision"
    stale_key = headers()
    conflicting_code = client.post(
        CODES.format(task_id=task_id),
        headers=annotation_key,
        json={
            "label": "家庭照护",
            "definition": "家庭成员的照护责任。",
            "annotation_ids": [created.json()["annotation_id"]],
            "rationale": "使用先前标注的请求键，改为建立编码。",
        },
    )
    stale_decision = client.post(
        code_decision, headers=stale_key,
        json={**decision_payload, "decision": "rejected", "reason": "另一窗口的旧决定"},
    )

    replies = [
        (
            "different write, same idempotency key",
            client.post(
                annotations,
                headers=annotation_key,
                json={**annotation_payload, "note": "复用同一键但更换标注。"},
            ),
            409, "idempotency_conflict",
            "idempotency key was already used for a different analysis write",
        ),
        (
            "create code with an existing annotation key", conflicting_code,
            409, "idempotency_conflict",
            "idempotency key was already used for a different analysis write",
        ),
        (
            "stale candidate decision", stale_decision,
            409, "conflict", "stale analysis record version",
        ),
        (
            "out-of-bounds selection",
            client.post(
                annotations, headers=headers(),
                json={**annotation_payload, "quote_end": len(segment["text"]) + 1},
            ),
            422, "validation_error", "selection is outside the source segment",
        ),
        (
            "missing source in owned task",
            client.post(
                annotations, headers=headers(),
                json={**annotation_payload, "segment_id": "missing-synthetic-segment"},
            ),
            404, "research_material_not_found", "原文片段不存在或无权访问。",
        ),
        (
            "missing workspace theme in owned task",
            client.post(missing_theme, headers=headers(), json=decision_payload),
            404, "not_found", "质性分析对象不存在或无权访问。",
        ),
    ]

    after_errors = _persisted_state(client, base, task_id)
    assert after_errors[:2] == committed[:2]
    # The existing decision path may reserve a key before its version check.
    # This diagnostic change does not modify that transaction policy.
    assert [row for row in after_errors[2] if row[1] != stale_key["Idempotency-Key"]] == (
        committed[2]
    )
    annotation_replay = client.post(annotations, headers=annotation_key, json=annotation_payload)
    decision_replay = client.post(code_decision, headers=decision_key, json=decision_payload)
    assert (annotation_replay.status_code, annotation_replay.content) == (201, created.content)
    assert (decision_replay.status_code, decision_replay.content) == (200, decision.content)
    assert _persisted_state(client, base, task_id) == after_errors

    returned_ids: set[str] = set()
    mismatches: list[str] = []
    for name, response, status, code, message in replies:
        server_id, trace_id = _checked_error(
            response, status=status, code=code, message=message, caller_id=caller_id,
        )
        assert server_id not in returned_ids
        returned_ids.add(server_id)
        if trace_id != server_id:
            mismatches.append(name)
    assert not mismatches, f"analysis body/header mismatches: {mismatches}"
    _assert_code_conflicts_match_contract(
        client, {CODES: conflicting_code, CODE_DECISION: stale_decision},
    )


def test_analysis_router_leaves_framework_errors_and_task_ownership_intact(
    plain_client: TestClient,
) -> None:
    owner = plain_client
    _authenticate(owner)
    task_id = _task(owner)
    annotations = f"/api/research-tasks/{task_id}/analysis/annotations"
    caller_id = str(uuid4())
    headers = {"Idempotency-Key": str(uuid4()), "X-Request-ID": caller_id}
    payload = {
        "material_id": str(uuid4()),
        "parse_id": str(uuid4()),
        "segment_id": "synthetic",
        "quote_start": 0,
        "quote_end": 1,
        "annotation_kind": "descriptive",
        "note": "合成标注",
    }

    with closing(TestClient(owner.app)) as other:
        unauthorized = other.post(annotations, headers=headers, json=payload)
        _authenticate(other)
        foreign = other.post(annotations, headers=headers, json=payload)
    validation = owner.post(annotations, json={}, headers=headers)
    wrong_method = owner.delete(annotations, headers=headers)
    assert wrong_method.headers["Allow"] == "POST"

    for response, status, code, message in (
        (unauthorized, 401, "unauthenticated", "请先登录。"),
        (foreign, 404, "research_task_not_found", f"Research task {task_id} was not found."),
        (validation, 422, "validation_error", "Request validation failed."),
        (wrong_method, 405, "method_not_allowed", "Method not allowed."),
    ):
        _checked_error(response, status=status, code=code, message=message, caller_id=caller_id)
