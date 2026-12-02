"""Recover a restored framework without weakening complete-package delivery."""

from types import SimpleNamespace
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from test_research_analysis_api import _authenticate
from test_research_document_agent_tools import (
    test_agent_research_task_binding_survives_a_new_scope as _establish_document,
)
from test_research_document_completion_evidence import _DocumentSetup, _gate, _key, _restore

from qunxue_api.application.research_documents import ResearchDocumentApplication
from qunxue_api.modules.research_framework import ResearchDocumentStatus
from qunxue_api.modules.research_method import MethodPlanStatus


def _propose_method(client, base, document):
    response = client.post(
        base,
        headers=_key("new-method"),
        json={
            "framework_id": document["document_id"],
            "theory_plan_id": document["theory_plan_id"],
            "method_kind": "qualitative",
        },
    )
    assert response.status_code == 201, response.text
    result = response.json()
    assert result["status"] == "draft" and result["framework_version"] == document["version"]
    return result


def _choose_and_confirm_method(client, plan):
    path = f"/api/method-plans/{plan['plan_id']}"
    chosen = client.patch(
        path,
        headers=_key("choose-method"),
        json={
            "expected_version": plan["version"],
            "method_kind": plan["method_kind"],
            "rationale": "用经核对的合成访谈进行质性分析",
            "change_summary": "选定合成研究的方法步骤",
            "sections": [
                {**item, "source": "user", "content": "合成研究：" + item["title"]}
                for item in plan["sections"]
            ],
        },
    )
    assert chosen.status_code == 200, chosen.text
    outcome = client.post(
        path + "/confirm",
        headers=_key("approve-method"),
        json={"expected_version": chosen.json()["version"], "reason": "确认方法计划"},
    )
    assert outcome.status_code == 200, outcome.text
    assert outcome.json()["status"] == "confirmed"
    return outcome.json()


def test_restored_framework_can_be_reconfirmed_before_rebuilding_expired_method(client) -> None:
    setup = _DocumentSetup(client)
    _establish_document(setup)
    url = setup.final_document_url
    assert url
    original = client.get(url).json()
    task = f"/api/research-tasks/{original['task_id']}"
    methods = task + "/method-plans"
    export = url + "/export"

    old_plan = _choose_and_confirm_method(client, _propose_method(client, methods, original))
    history = f"/api/method-plans/{old_plan['plan_id']}/versions"
    old_versions = client.get(history).json()["items"]
    assert _gate(client, url)["ready"]
    initial_download = client.get(export, params={"version": original["version"]})
    assert initial_download.status_code == 200, initial_download.text
    assert initial_download.json()["manifest"]["method_plan"]["version"] == old_plan["version"]
    assert client.get(task + "/navigation").json()["current_stage"] == "completed"

    restored = _restore(client, url, original)
    expired = client.get(methods + "/current").json()
    assert expired["status"] == "stale"
    assert expired["plan_id"] == old_plan["plan_id"]
    assert expired["framework_version"] == original["version"] < restored["version"]
    delivery = _gate(client, url)
    assert not delivery["ready"]
    assert client.get(export, params={"version": restored["version"]}).status_code == 409
    still_cannot_build_method = client.post(
        methods, headers=_key("method-before-framework"), json={
            "framework_id": restored["document_id"],
            "theory_plan_id": restored["theory_plan_id"],
            "method_kind": "qualitative",
        }
    )
    assert still_cannot_build_method.status_code == 409
    assert still_cannot_build_method.json()["error"]["message"] == (
        "confirmed research framework is required"
    )

    with TestClient(client.app) as other:
        _authenticate(other, email="other-synthetic-method-recovery@example.invalid")
        assert other.get(url + "/completion-gate").status_code == 404
        assert other.post(
            url + "/confirm", headers=_key("other"),
            json={"expected_version": restored["version"]},
        ).status_code == 404

    payload = {"expected_version": restored["version"]}
    claim = _key("confirm-restored-framework")
    approved = client.post(url + "/confirm", headers=claim, json=payload)
    # Stock returns 409 here, after valid ordinary setup, rather than confirming.
    assert approved.status_code == 200, approved.text
    updated = approved.json()
    assert updated["status"] == "confirmed" and updated["version"] == restored["version"] + 1
    assert client.post(url + "/confirm", headers=claim, json=payload).json() == updated
    assert client.get(url, params={"version": original["version"]}).json() == original

    assert delivery["blockers"] == [
        "旧方法计划基于旧版框架。请在文稿顶栏确认本版框架，再重建并确认方法计划，最后导出成果包。"
    ]
    assert sorted(check["code"] for check in delivery["checks"] if not check["passed"]) == [
        "delivery_package", "exportable",
    ]
    assert client.get(task + "/navigation").json()["current_stage"] == "method_design"
    assert not _gate(client, url)["ready"]
    assert client.get(export, params={"version": updated["version"]}).status_code == 409

    replacement = _propose_method(client, methods, updated)
    assert replacement["plan_id"] == old_plan["plan_id"]
    assert replacement["version"] == expired["version"] + 1
    unconfirmed_download = client.get(export, params={"version": updated["version"]})
    assert unconfirmed_download.status_code == 409
    assert unconfirmed_download.json()["error"]["message"] == (
        "confirmed method plan is required before export"
    )
    final_plan = _choose_and_confirm_method(client, replacement)
    assert client.get(task + "/navigation").json()["current_stage"] == "completed"
    assert _gate(client, url)["ready"]
    downloaded = client.get(export, params={"version": updated["version"]})
    assert downloaded.status_code == 200, downloaded.text
    manifest = downloaded.json()["manifest"]
    assert manifest["method_plan"]["version"] == final_plan["version"]
    assert manifest["method_plan"]["framework_version"] == updated["version"]
    assert client.get(history).json()["items"][-len(old_versions):] == old_versions


@pytest.mark.parametrize(
    "mismatch",
    (
        "task", "framework", "theory", "theory-version", "not-stale",
        "no-confirmed-revision", "future", "confirmed-document",
    ),
)
def test_deferral_never_accepts_untrusted_or_nonpredecessor_plan(mismatch) -> None:
    task, doc, theory_id = UUID(int=1), UUID(int=2), UUID(int=3)
    current = SimpleNamespace(
        task_id=task, document_id=doc, status=ResearchDocumentStatus.DRAFT, version=13,
    )
    theory = SimpleNamespace(theory_plan_id=theory_id, version=2)
    plan = SimpleNamespace(
        task_id=task, framework_id=doc, framework_version=12, theory_plan_id=theory_id,
        theory_plan_version=2, status=MethodPlanStatus.STALE,
    )
    expected_confirmed = frozenset({12})
    if mismatch == "task":
        plan.task_id = UUID(int=9)
    elif mismatch == "framework":
        plan.framework_id = UUID(int=9)
    elif mismatch == "theory":
        plan.theory_plan_id = UUID(int=9)
    elif mismatch == "theory-version":
        plan.theory_plan_version = 1
    elif mismatch == "not-stale":
        plan.status = MethodPlanStatus.CONFIRMED
    elif mismatch == "no-confirmed-revision":
        expected_confirmed = frozenset({11})
    elif mismatch == "future":
        plan.framework_version = 14
        expected_confirmed = frozenset({14})
    elif mismatch == "confirmed-document":
        current.status = ResearchDocumentStatus.CONFIRMED
    application = ResearchDocumentApplication(
        documents=None,
        research_tasks=None,
        mutations=None,
        get_theory_plan=lambda _id: None,
        get_match_run=lambda _id: None,
        list_proposals_for_task=lambda _id: (),
        list_actionable_proposals_for_task=lambda _id: (),
        owns_match_run=lambda **_kwargs: False,
        get_method_plan=lambda _task_id: plan,
    )
    with pytest.raises(ValueError, match="method plan does not match"):
        application._resolve_document_method_plan(
            current, theory_plan=theory, prior_confirmed_versions=expected_confirmed,
        )


def test_strict_export_never_uses_the_prior_method_exception() -> None:
    task, doc, theory_id = UUID(int=1), UUID(int=2), UUID(int=3)
    draft = SimpleNamespace(
        task_id=task, document_id=doc, status=ResearchDocumentStatus.DRAFT, version=13,
    )
    theory = SimpleNamespace(theory_plan_id=theory_id, version=2)
    plan = SimpleNamespace(
        task_id=task, framework_id=doc, framework_version=12, theory_plan_id=theory_id,
        theory_plan_version=2, status=MethodPlanStatus.STALE,
    )
    service = SimpleNamespace(
        _get_method_plan=lambda _id: plan,
    )
    service._resolve_document_method_plan = (
        ResearchDocumentApplication._resolve_document_method_plan.__get__(service)
    )
    assert service._resolve_document_method_plan(
        draft, theory_plan=theory, prior_confirmed_versions=frozenset({12}),
    ) == (None, True)
    with pytest.raises(ValueError, match="method plan does not match"):
        ResearchDocumentApplication._method_plan_for_export(service, draft, theory_plan=theory)
