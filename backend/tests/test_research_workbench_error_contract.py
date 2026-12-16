"""Wire-level R24 tests covering theory selection through document revision."""

import logging
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from test_theory_matching_api import (
    _create_confirmed_task,
    _install_pre_reviewed_release,
    _start_payload,
)

from qunxue_api.adapters.retrieval import RetrievalPipelineUnavailable
from qunxue_api.api.contracts.common import ErrorResponse

_LOG = "qunxue_api.api.research_workbench_errors"
_CLIENT_ID = "671386a3-2755-4250-8912-378622e567b9"


def _enable_diagnostics(caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch) -> None:
    # Alembic's test migration fileConfig can disable pre-existing app loggers.
    # Restore this logger alone for pytest's diagnostic sink, like an opted-in deployment.
    monkeypatch.setattr(logging.getLogger(_LOG), "disabled", False)
    caplog.set_level(logging.DEBUG, logger=_LOG)


def _headers() -> dict[str, str]:
    return {"Idempotency-Key": str(uuid4()), "X-Request-ID": _CLIENT_ID}


class _ObservedErrors:
    def __init__(self, client: TestClient, caplog: pytest.LogCaptureFixture) -> None:
        self.client = client
        self.schema = client.get("/openapi.json").json()["paths"]
        self.caplog = caplog
        self.failures: list[str] = []
        self.ids: set[str] = set()

    def check(
        self,
        response: Response,
        *,
        method: str,
        route: str,
        code: str,
        status: int,
    ) -> None:
        assert response.status_code == status, response.text
        assert response.headers["content-type"] == "application/json"
        observed_id = response.headers["X-Request-ID"]
        assert UUID(observed_id).version == 4
        assert observed_id != _CLIENT_ID and observed_id not in self.ids
        self.ids.add(observed_id)
        body = ErrorResponse.model_validate(response.json())
        assert body.error.code == code
        assert set(response.json()) == {"error"}
        assert set(response.json()["error"]) == {"code", "message", "trace_id"}
        contract = self.schema[route][method]
        operation_id = contract["operationId"]
        if body.error.trace_id != observed_id:
            self.failures.append(f"{operation_id}/{status}: trace/header differ")
        documented = contract["responses"].get(str(status), {})
        schema = documented.get("content", {}).get("application/json", {}).get("schema", {})
        if schema != {"$ref": "#/components/schemas/ErrorResponse"}:
            self.failures.append(f"{operation_id}/{status}: missing ErrorResponse")
        spec_header = documented.get("headers", {}).get("X-Request-ID", {})
        if spec_header.get("schema") != {"type": "string", "format": "uuid"}:
            self.failures.append(f"{operation_id}/{status}: missing request ID declaration")
        log = [
            item
            for item in self.caplog.records
            if item.name == _LOG and getattr(item, "request_id", None) == observed_id
        ]
        if len(log) != 1 or (
            getattr(log[0], "operation_id", None),
            getattr(log[0], "status_code", None),
            getattr(log[0], "error_code", None),
        ) != (operation_id, status, code):
            self.failures.append(f"{operation_id}/{status}: missing correlated diagnostic")

    def assert_all(self) -> None:
        assert not self.failures, "\n".join(self.failures)


def test_matching_business_errors_document_the_wire_contract(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    _enable_diagnostics(caplog, monkeypatch)
    navigation, phenomenon = _create_confirmed_task(client)
    release = _install_pre_reviewed_release(client)
    observed = _ObservedErrors(client, caplog)
    task_path = f"/api/research-tasks/{navigation['task_id']}"
    payload = _start_payload(navigation, phenomenon, knowledge_release_id=release)

    class LocalRetrievalOutage:
        def search(self, **_kwargs: object) -> None:
            raise RetrievalPipelineUnavailable("private-retrieval-diagnostic")

    with monkeypatch.context() as patcher:
        app = client.app
        assert isinstance(app, FastAPI)
        patcher.setattr(app.state, "knowledge_retriever", LocalRetrievalOutage())
        response = client.post(f"{task_path}/match-runs", headers=_headers(), json=payload)
    assert "private-retrieval-diagnostic" not in response.text
    assert "private-retrieval-diagnostic" not in caplog.text
    observed.check(
        response,
        method="post",
        route="/api/research-tasks/{task_id}/match-runs",
        code="retrieval_unavailable",
        status=503,
    )

    run = client.post(f"{task_path}/match-runs", headers=_headers(), json=payload)
    assert run.status_code == 200, run.text
    run_data = run.json()
    run_path = f"/api/match-runs/{run_data['match_run_id']}"
    assert run_data["candidate_page"]["candidates"]
    assert run_data["model"]["trace"]["trace_id"] != run.headers["X-Request-ID"]
    other_run = f"/api/match-runs/{uuid4()}"

    observed.check(
        client.get(f"{run_path}/candidates", headers=_headers(), params={"cursor": "old-page"}),
        method="get",
        route="/api/match-runs/{match_run_id}/candidates",
        code="validation_error",
        status=409,
    )
    observed.check(
        client.get(other_run, headers=_headers()),
        method="get",
        route="/api/match-runs/{match_run_id}",
        code="not_found",
        status=404,
    )
    observed.check(
        client.post(
            f"{other_run}/partial-completion-acknowledgements",
            headers=_headers(),
            json={
                "expected_version": 1,
                "acknowledged_candidate_ids": [],
                "failed_candidate_ids": [str(uuid4())],
                "reason": "合成部分结果摘要",
            },
        ),
        method="post",
        route="/api/match-runs/{match_run_id}/partial-completion-acknowledgements",
        code="not_found",
        status=404,
    )
    item = run_data["candidate_page"]["candidates"][0]
    observed.check(
        client.post(
            f"{other_run}/decisions",
            headers=_headers(),
            json={
                "expected_match_run_version": 1,
                "completion_basis": run_data["completion_basis"],
                "decisions": [
                    {
                        "candidate_id": item["candidate_id"],
                        "candidate_version": item["version"],
                        "action": "exclude",
                        "reason": "不适用于该合成资料",
                        "related_candidate_ids": [],
                    }
                ],
                "use_assignments": [],
                "relations": [],
            },
        ),
        method="post",
        route="/api/match-runs/{match_run_id}/decisions",
        code="not_found",
        status=404,
    )
    observed.check(
        client.get(f"{run_path}/decision-draft", headers=_headers()),
        method="get",
        route="/api/match-runs/{match_run_id}/decision-draft",
        code="not_found",
        status=404,
    )
    observed.check(
        client.get(f"{run_path}/decisions", headers=_headers(), params={"cursor": "old-page"}),
        method="get",
        route="/api/match-runs/{match_run_id}/decisions",
        code="validation_error",
        status=409,
    )
    # Unimplemented deferral keeps the old public status/envelope.
    deferred = client.post(
        f"{run_path}/defer",
        headers=_headers(),
        json={"expected_match_run_version": run_data["version"], "reason": "暂不确认"},
    )
    assert deferred.status_code == 501
    assert deferred.json()["error"]["code"] == "not_implemented"
    assert len(observed.ids) == 7
    observed.assert_all()


def _open_a_draft(client: TestClient) -> dict:
    def post(path: str, data: dict, status: int = 200) -> dict:
        response = client.post(path, headers=_headers(), json=data)
        assert response.status_code == status, response.text
        return response.json()

    task, phenomenon = _create_confirmed_task(client)
    release = _install_pre_reviewed_release(client)
    task_path = f"/api/research-tasks/{task['task_id']}"
    run = post(
        f"{task_path}/match-runs", _start_payload(task, phenomenon, knowledge_release_id=release)
    )
    candidates = run["candidate_page"]["candidates"]
    primary = next(x["candidate_id"] for x in candidates if x["formal_adoption_eligible"])
    decision = post(
        f"/api/match-runs/{run['match_run_id']}/decisions",
        {
            "expected_match_run_version": run["version"],
            "completion_basis": run["completion_basis"],
            "decisions": [
                {
                    "candidate_id": x["candidate_id"],
                    "candidate_version": x["version"],
                    "action": "adopt" if x["candidate_id"] == primary else "exclude",
                    "reason": "合成场景的单一主解释",
                    "related_source_ids": x["source_ids"],
                    "related_candidate_ids": [],
                }
                for x in candidates
            ],
            "use_assignments": [
                {
                    "candidate_id": primary,
                    "role_code": "primary",
                    "responsibility": "解释合成社区互助案例",
                }
            ],
            "relations": [],
        },
    )
    plan = post(
        f"/api/decision-sets/{decision['decision_set_id']}/confirm",
        {"expected_decision_set_version": decision["version"]},
    )
    return post(
        f"{task_path}/research-documents",
        {
            "theory_plan_id": plan["theory_plan_id"],
            "title": "合成文稿",
            "sections": [
                {
                    "section_id": "research_question",
                    "key": "research_question",
                    "title": "研究问题",
                    "content": "课堂合成资料。",
                    "status": "draft",
                }
            ],
        },
        201,
    )


def test_document_failures_and_replay_keep_a_single_revision(
    client: TestClient,
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_diagnostics(caplog, monkeypatch)
    before = _open_a_draft(client)
    observed = _ObservedErrors(client, caplog)
    path = f"/api/research-documents/{before['document_id']}"
    route = "/api/research-documents/{document_id}"
    other = f"/api/research-documents/{uuid4()}"

    for suffix in ("", "/versions", "/completion-gate", "/proposals", "/export"):
        observed.check(
            client.get(other + suffix, headers=_headers()),
            method="get",
            route=route + suffix,
            code="not_found",
            status=404,
        )

    private_text = "Synthetic private document正文 only"
    save_body = {
        "expected_version": before["version"],
        "sections": [{**before["sections"][0], "content": private_text}, *before["sections"][1:]],
        "change_summary": "合成并发编辑",
        "source": "user_edit",
    }
    key = _headers()
    revised = client.patch(path, headers=key, json=save_body)
    assert revised.status_code == 200, revised.text
    assert revised.json()["version"] == before["version"] + 1
    replay = client.patch(path, headers=key, json=save_body)
    assert replay.status_code == 200, replay.text
    assert replay.json() == revised.json()
    observed.check(
        client.patch(path, headers=_headers(), json=save_body),
        method="patch",
        route=route,
        code="validation_error",
        status=409,
    )

    observed.check(
        client.get(f"{path}/export", headers=_headers()),
        method="get",
        route=f"{route}/export",
        code="validation_error",
        status=409,
    )
    observed.check(
        client.post(
            f"{path}/restore",
            headers=_headers(),
            json={
                "source_version": revised.json()["version"] + 100,
                "expected_version": revised.json()["version"],
                "reason": "该版本不存在",
            },
        ),
        method="post",
        route=f"{route}/restore",
        code="not_found",
        status=404,
    )
    history = client.get(f"{path}/versions")
    assert history.status_code == 200
    assert [x["version"] for x in history.json()["items"]] == [
        revised.json()["version"],
        before["version"],
    ]
    assert private_text not in caplog.text
    assert all(item.headers["X-Request-ID"] not in observed.ids for item in (revised, replay))
    assert len(observed.ids) == 8
    observed.assert_all()
