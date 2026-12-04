"""Actual stale/replayed teaching requests match the documented compatible 409 body."""

import json
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import event
from test_research_material_api import _authenticate
from test_shared_knowledge_api import create_library
from test_teaching_assistant_api import create_activity

from qunxue_api.api.contracts.common import ErrorCode, ErrorDetail, ErrorResponse
from qunxue_api.api.routes import research_materials, transcription


def test_teaching_legacy_code_is_not_a_canonical_non_teaching_code():
    payload = {"code": "VALIDATION_ERROR", "message": "测试字段", "trace_id": "synthetic"}
    assert ErrorCode.VALIDATION_ERROR.value == "validation_error"
    with pytest.raises(ValueError):
        ErrorCode(payload["code"])
    assert research_materials._public_error_code(payload["code"]) is ErrorCode.VALIDATION_ERROR
    legacy_passthrough = transcription._error(422, payload["code"], payload["message"])
    assert json.loads(legacy_passthrough.body)["error"]["code"] == "VALIDATION_ERROR"
    ordinary = ErrorDetail.model_validate({**payload, "code": "validation_error"})
    assert ordinary.code is ErrorCode.VALIDATION_ERROR
    with pytest.raises(ValidationError):
        ErrorDetail.model_validate({**payload, "code": "synthetic_unknown_code"})


def test_teaching_conflicts_keep_legacy_code_and_share_the_declared_request_id(
    plain_client, monkeypatch,
):
    client = plain_client
    _authenticate(client)
    kb = create_library(client)
    root = f"/api/shared-knowledge-bases/{kb['id']}"
    settings = root + "/teaching-settings"
    activities = root + "/teaching-activities"
    settings_body = {"version": 0, "objectives": "先论证再归纳", "rubric": []}
    activity_body = {"kind": "learning_check", "input": {"objectives": "解释课堂沉默"}}
    rubric = [{"id": str(i), "title": f"维度{i}", "max_score": 10} for i in range(3)]

    def write(method, path, payload, *, key=None, caller=None):
        headers = {"Idempotency-Key": key or str(uuid4()), "Origin": "http://testserver"}
        if caller is not None:
            headers["X-Request-ID"] = caller
        return client.request(method, path, json=payload, headers=headers)

    settings_key, create_key, update_key = (str(uuid4()) for _ in range(3))
    course = write("PATCH", settings, settings_body, key=settings_key)
    assert course.status_code == 200 and course.json()["version"] == 1
    assert write("PATCH", settings, settings_body, key=settings_key).content == course.content
    created = write("POST", activities, activity_body, key=create_key)
    assert created.status_code == 201
    assert write("POST", activities, activity_body, key=create_key).content == created.content
    study = "/api/teaching-activities/" + created.json()["id"]
    update_body = {"version": 1, "input": {"objectives": "解释课堂互动"}}
    updated = write("PATCH", study, update_body, key=update_key)
    assert updated.status_code == 200 and updated.json()["version"] == 2
    assert write("PATCH", study, update_body, key=update_key).content == updated.content
    review = create_activity(client, kb, kind="assignment_review", input={
        "requirements": "论述题", "rubric": rubric, "submission_text": "仅供测试的作业正文",
    })
    assert review.status_code == 201
    review_path = "/api/teaching-activities/" + review.json()["id"]

    def no_model(*_args, **_kwargs):
        raise AssertionError("A rejected version must not schedule a teaching model")

    monkeypatch.setattr(client.app.state, "execute_teaching", no_model)

    course_path = "/api/shared-knowledge-bases/{kb_id}/teaching-settings"
    collection_path = "/api/shared-knowledge-bases/{kb_id}/teaching-activities"
    activity_path = "/api/teaching-activities/{activity_id}"
    stale_message = "记录已更新，请刷新后重试。"
    cases = (
        ("PATCH", settings, course_path, settings_body, None, "课程设置已更新，请刷新。"),
        ("POST", activities, collection_path, {
            **activity_body, "input": {"objectives": "同键不同请求"},
        }, create_key, "重复请求内容不一致。"),
        ("PATCH", study, activity_path, {"version": 1}, None, stale_message),
        ("POST", study + "/run", activity_path + "/run", {"version": 1}, None, stale_message),
        (
            "POST", review_path + "/publish", activity_path + "/publish",
            {"version": 99}, None, stale_message,
        ),
    )
    live = client.app.openapi()
    exported = json.loads((Path(__file__).resolve().parents[1] / "openapi.json").read_text())
    watched = (settings, activities, study, review_path)
    before = [client.get(path).content for path in watched]

    writes = []
    engine = client.app.state.database.engine

    def record_write(_conn, _cursor, statement, _parameters, _context, _executemany):
        verb = statement.lstrip().split(None, 1)[0].upper()
        if verb in {"INSERT", "UPDATE", "DELETE", "REPLACE"}:
            writes.append(verb)

    request_ids = set()
    mismatches = []
    event.listen(engine, "before_cursor_execute", record_write)
    try:
        for i, (method, path, template, payload, key, message) in enumerate(cases):
            # Both syntactically valid and malformed caller-supplied IDs are untrusted.
            forged = str(uuid4()) if i % 2 == 0 else "synthetic-untrusted-request-id"
            response = write(method, path, payload, key=key, caller=forged)
            assert response.status_code == 409, response.text
            request_id = response.headers["X-Request-ID"]
            assert UUID(request_id).version == 4
            assert request_id != forged and request_id not in request_ids
            request_ids.add(request_id)
            assert response.headers["Content-Type"] == "application/json"
            assert response.headers["Cache-Control"] == "no-store"
            assert "Retry-After" not in response.headers and "Set-Cookie" not in response.headers
            assert forged not in response.text and "仅供测试的作业正文" not in response.text
            body = response.json()
            assert body["error"]["code"] == "VALIDATION_ERROR"
            assert body["error"]["message"] == message
            operation = live["paths"][template][method.lower()]
            assert operation == exported["paths"][template][method.lower()]
            entry = operation["responses"].get("409")
            expected_body = {
                "error": {"code": "VALIDATION_ERROR", "message": message, "trace_id": request_id},
            }
            if body != expected_body or entry is None:
                mismatches.append(operation["operationId"])
                continue
            assert entry["headers"]["X-Request-ID"]["schema"] == {
                "type": "string", "format": "uuid",
            }
            assert set(entry["headers"]) == {"X-Request-ID"}
            content = entry["content"]["application/json"]["schema"]
            assert content == {"$ref": "#/components/schemas/ErrorResponse"}
            parsed = ErrorResponse.model_validate_json(response.content)
            assert parsed.model_dump(mode="json") == body
            schemas = live["components"]["schemas"]
            assert schemas["ErrorResponse"] == exported["components"]["schemas"]["ErrorResponse"]
            assert schemas["ErrorDetail"] == exported["components"]["schemas"]["ErrorDetail"]
            assert schemas["ErrorDetail"]["properties"]["code"]["anyOf"] == [
                {"$ref": "#/components/schemas/ErrorCode"},
                {"const": "VALIDATION_ERROR", "type": "string"},
            ]
            assert "VALIDATION_ERROR" not in schemas["ErrorCode"]["enum"]
    finally:
        event.remove(engine, "before_cursor_execute", record_write)
    assert writes == []
    assert before == [client.get(path).content for path in watched]
    assert not mismatches, (
        f"Missing compatible 409 declaration or request correlation: {mismatches}"
    )
