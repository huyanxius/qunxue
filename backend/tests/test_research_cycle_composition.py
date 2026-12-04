"""The two HTTP entry points share cycle projection and transaction ownership."""

from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from test_research_analysis_api import _authenticate
from test_research_document_agent_tools import (
    test_agent_research_task_binding_survives_a_new_scope as _establish_document,
)
from test_research_document_completion_evidence import _DocumentSetup, _key

from qunxue_api.adapters.sqlite.research_cycle_repository import SqliteResearchCycleRepository
from qunxue_api.adapters.sqlite.research_method_repository import SqliteMethodPlanRepository
from qunxue_api.modules.research_method import MethodPlanSnapshot


def _method_request(client: TestClient) -> tuple[str, dict[str, str]]:
    setup = _DocumentSetup(client)
    _establish_document(setup)
    assert setup.final_document_url
    document_response = client.get(setup.final_document_url)
    assert document_response.status_code == 200, document_response.text
    document = document_response.json()
    assert document["status"] == "confirmed"
    return (
        f"/api/research-tasks/{document['task_id']}",
        {
            "framework_id": document["document_id"],
            "theory_plan_id": document["theory_plan_id"],
            "method_kind": "qualitative",
        },
    )


def _versions(client: TestClient, task: str) -> list[dict]:
    response = client.get(task + "/research-cycle/versions")
    assert response.status_code == 200, response.text
    return response.json()["items"]


def _cycle_basis(plan: dict) -> str:
    return next(
        item["content"] for item in plan["shared_context"] if item["key"] == "research_cycle_basis"
    )


def _assert_no_method(client: TestClient, task: str) -> None:
    response = client.get(task + "/method-plans/current")
    assert response.status_code == 200 and response.json() is None, response.text


def test_cycle_get_and_method_proposal_share_the_same_version(client: TestClient) -> None:
    task, payload = _method_request(client)
    assert _versions(client, task) == []
    cycle_response = client.get(task + "/research-cycle")
    assert cycle_response.status_code == 200, cycle_response.text
    cycle = cycle_response.json()
    assert cycle["version"] == 1
    assert cycle["theory_plan_id"] == payload["theory_plan_id"]
    assert _versions(client, task) == [cycle]

    plan = client.post(task + "/method-plans", headers=_key("shared-cycle"), json=payload)
    assert plan.status_code == 201, plan.text
    assert _cycle_basis(plan.json()) == cycle["content_hash"]
    assert plan.json()["theory_plan_version"] == cycle["theory_plan_version"]
    assert _versions(client, task) == [cycle]

    # Independent cookie jar, using the already-running outer app lifespan.
    other = TestClient(client.app)
    try:
        _authenticate(other, email="other-synthetic-cycle@example.invalid")
        assert other.get(task + "/research-cycle").status_code == 404
        assert other.get(task + "/research-cycle/versions").status_code == 404
        denied = other.post(task + "/method-plans", headers=_key("other-cycle"), json=payload)
        assert denied.status_code == 404
    finally:
        other.close()
    assert _versions(client, task) == [cycle]
    assert client.get(task + "/method-plans/current").json() == plan.json()


def test_late_method_write_failure_rolls_back_its_cycle(
    client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    task, payload = _method_request(client)
    task_id = UUID(task.rsplit("/", 1)[1])
    assert _versions(client, task) == []
    _assert_no_method(client, task)
    save = SqliteMethodPlanRepository.add
    entered = []

    def fail_after_writes(
        repository: SqliteMethodPlanRepository, snapshot: MethodPlanSnapshot,
    ) -> MethodPlanSnapshot:
        stored = save(repository, snapshot)
        cycles = SqliteResearchCycleRepository(repository._session).list_versions(task_id)
        assert len(cycles) == 1 and cycles[0].version == 1
        basis = next(
            item.content for item in stored.shared_context if item.key == "research_cycle_basis"
        )
        assert cycles[0].content_hash == basis
        assert repository.latest_for_task(task_id) == stored
        entered.append(basis)
        raise RuntimeError("synthetic method failure after both writes")

    headers = _key("same-key-after-cycle-rollback")
    with monkeypatch.context() as fault:
        fault.setattr(SqliteMethodPlanRepository, "add", fail_after_writes)
        with pytest.raises(RuntimeError, match="synthetic method failure after both writes"):
            client.post(task + "/method-plans", headers=headers, json=payload)
    assert len(entered) == 1
    assert _versions(client, task) == []
    _assert_no_method(client, task)

    retry = client.post(task + "/method-plans", headers=headers, json=payload)
    assert retry.status_code == 201, retry.text
    assert _cycle_basis(retry.json()) == entered[0]
    assert [(item["version"], item["content_hash"]) for item in _versions(client, task)] == [
        (1, entered[0])
    ]
