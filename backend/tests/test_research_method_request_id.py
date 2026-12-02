from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import replace
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.research_task_repository import SqliteResearchTaskRepository
from qunxue_api.api.contracts.common import ErrorResponse
from qunxue_api.application.research_method import ResearchMethodPlanApplication
from qunxue_api.modules.research_framework import ResearchDocumentStatus
from qunxue_api.modules.research_intake import ResearchTaskStatus


def _key() -> dict[str, str]:
    return {"Idempotency-Key": str(uuid4())}


def _setup_confirmed_inputs(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> tuple[str, str, str]:
    registered = client.post(
        "/api/session/register",
        headers=_key(),
        json={
            "email": "method-plan-requests@example.invalid",
            "password": "fixture-only-passphrase",
        },
    )
    assert registered.status_code == 201
    owner_id = UUID(registered.json()["user"]["user_id"])
    created = client.post(
        "/api/research-tasks", headers=_key(), json={"entry_type": "direct_input"}
    )
    assert created.status_code == 201
    task_id = UUID(created.json()["task_id"])
    framework_id, theory_id = uuid4(), uuid4()

    # Pretend prior research stages completed; do not invoke a model. Method
    # mutations, version checks, history and idempotency are real, not mocked.
    database = Database(client.app.state.settings.database_url)
    try:
        with database.session() as session:
            tasks = SqliteResearchTaskRepository(session)
            task = tasks.get(task_id, owner_id)
            assert task is not None
            assert (
                tasks.save_progress(
                    replace(
                        task,
                        status=ResearchTaskStatus.FRAMEWORK_CONFIRMED,
                        version=task.version + 1,
                        current_framework_id=framework_id,
                        current_theory_plan_id=theory_id,
                        updated_at=datetime.now(UTC),
                    )
                )
                is not None
            )
    finally:
        database.engine.dispose()

    framework = SimpleNamespace(
        document_id=framework_id,
        task_id=task_id,
        version=1,
        status=ResearchDocumentStatus.CONFIRMED,
        sections=(),
    )
    theory = SimpleNamespace(
        theory_plan_id=theory_id,
        task_id=task_id,
        version=1,
        knowledge_release=SimpleNamespace(knowledge_release_id="fixture-release"),
        candidates=(),
        evidence_bundle=SimpleNamespace(evidence_items=()),
    )
    original_scope = client.app.state.research_method_plan_application_scope

    @contextmanager
    def scope() -> Iterator[ResearchMethodPlanApplication]:
        with original_scope() as application:
            application._get_framework = lambda requested: (
                framework if requested == framework_id else None
            )
            application._get_theory_plan = lambda requested: (
                theory if requested == theory_id else None
            )
            application._get_cycle_snapshot = None
            yield application

    monkeypatch.setattr(client.app.state, "research_method_plan_application_scope", scope)
    return str(task_id), str(framework_id), str(theory_id)


def test_method_plan_route_correlates_its_own_errors_without_changing_workflow(
    plain_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = plain_client
    task_id, framework_id, theory_id = _setup_confirmed_inputs(client, monkeypatch)
    base = f"/api/research-tasks/{task_id}/method-plans"
    current = base + "/current"
    prior = client.get(current)
    assert prior.status_code == 200 and prior.json() is None
    creation = client.post(
        base,
        headers=_key(),
        json={
            "framework_id": framework_id,
            "theory_plan_id": theory_id,
            "method_kind": "qualitative",
        },
    )
    assert creation.status_code == 201
    original = creation.json()
    assert original["version"] == 1 and original["status"] == "draft"
    assert client.get(current).json() == original
    path = f"/api/method-plans/{original['plan_id']}"

    def revision(rationale: str) -> dict[str, object]:
        return {
            "expected_version": 1,
            "method_kind": "qualitative",
            "rationale": rationale,
            "change_summary": "复核合成研究",
            "sections": [
                {**section, "source": "user", "content": "合成观察记录：" + section["title"]}
                for section in original["sections"]
            ],
        }

    trace_matches: list[bool] = []
    served_ids: set[str] = set()
    caller_id = str(uuid4())

    def error(method, url, status_code, code, message, body=None, headers=None):
        response = client.request(
            method,
            url,
            headers={**(headers or _key()), "X-Request-ID": caller_id},
            **({} if body is None else {"json": body}),
        )
        assert response.status_code == status_code
        payload = response.json()
        ErrorResponse.model_validate(payload)
        server_id, trace = response.headers["X-Request-ID"], payload["error"]["trace_id"]
        assert UUID(server_id).version == UUID(trace).version == 4
        assert caller_id not in {server_id, trace}
        assert server_id not in served_ids
        served_ids.add(server_id)
        assert payload == {"error": {"code": code, "message": message, "trace_id": trace}}
        trace_matches.append(trace == server_id)

    saved_key = _key()
    payload = revision("先保存的草稿")
    saved = client.patch(path, headers=saved_key, json=payload)
    assert saved.status_code == 200 and saved.json()["version"] == 2
    stale = "stale method plan version"
    error("PATCH", path, 409, "validation_error", stale, revision("晚到的草稿"))
    assert client.get(current).json() == saved.json()
    error(
        "PATCH",
        path,
        409,
        "idempotency_conflict",
        "Idempotency-Key was already used for another document mutation",
        revision("同一键，不同编辑"),
        saved_key,
    )
    replay = client.patch(path, headers=saved_key, json=payload)
    assert replay.status_code == 200 and replay.json() == saved.json()
    review = client.post(
        path + "/reviews",
        headers=_key(),
        json={
            "expected_version": 2,
            "note": "确认访谈范围",
            "blocking": True,
        },
    )
    assert review.status_code == 200 and review.json()["version"] == 3
    pending = review.json()["reviews"][0]
    assert pending["blocking"] is True and pending["resolved_at"] is None
    resolve_path = path + f"/reviews/{pending['review_id']}/resolve"
    error(
        "POST",
        path + "/reviews",
        409,
        "validation_error",
        stale,
        {
            "expected_version": 2,
            "note": "晚到的编辑页意见",
            "blocking": False,
        },
    )
    error(
        "POST",
        path + "/confirm",
        409,
        "validation_error",
        "blocking method plan review must be resolved before confirmation",
        {"expected_version": 3, "reason": "确认研究方法"},
    )
    error(
        "POST",
        path + "/restore",
        409,
        "validation_error",
        stale,
        {
            "source_version": 1,
            "expected_version": 2,
            "reason": "恢复第一版",
        },
    )
    error(
        "POST",
        resolve_path,
        409,
        "validation_error",
        stale,
        {
            "expected_version": 2,
            "reason": "晚到的页处理意见",
        },
    )
    error("GET", f"/api/method-plans/{uuid4()}", 404, "not_found", "MethodPlan not found.")

    assert review.json()["status"] == "under_review"
    assert client.get(current).json() == review.json()
    versions = client.get(path + "/versions")
    assert versions.status_code == 200
    assert sorted(item["version"] for item in versions.json()["items"]) == [1, 2, 3]
    resolved = client.post(
        resolve_path, headers=_key(), json={"expected_version": 3, "reason": "已处理"}
    )
    assert resolved.status_code == 200 and resolved.json()["version"] == 4
    assert resolved.json()["reviews"][0]["resolved_at"]
    confirmed = client.post(
        path + "/confirm",
        headers=_key(),
        json={
            "expected_version": 4,
            "reason": "确认合成研究方法方案",
        },
    )
    assert confirmed.status_code == 200 and confirmed.json()["version"] == 5
    assert confirmed.json()["status"] == "confirmed"
    assert client.get(current).json() == confirmed.json()
    wrong_method = client.delete(path)
    assert wrong_method.status_code == 405 and wrong_method.headers["Allow"] == "GET"
    assert trace_matches == [True] * 7
