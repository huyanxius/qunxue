"""Saveable drafts, live evidence authority, and historical export semantics."""

from dataclasses import replace
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, select, update
from test_research_analysis_api import _annotation, _authenticate, _material
from test_research_document_agent_tools import (
    framework_section_payloads,
)
from test_research_document_agent_tools import (
    test_agent_research_task_binding_survives_a_new_scope as _establish_document,
)
from test_theory_matching_api import (
    _create_confirmed_task,
    _install_pre_reviewed_release,
    _start_payload,
)

from qunxue_api import bootstrap
from qunxue_api.adapters.sqlite.research_document_model import (
    ResearchDocumentMutationRequestRow,
    ResearchDocumentVersionRow,
)
from qunxue_api.adapters.sqlite.research_intake_model import ResearchTaskRow
from qunxue_api.adapters.sqlite.research_material_model import ResearchMaterialBlockRow
from qunxue_api.application.research_documents import (
    ResearchDocumentApplication,
    _analysis_handoff_payload,
)
from qunxue_api.modules.research_framework import (
    ResearchDocumentEvidenceRef,
    ResearchDocumentEvidenceSourceKind,
)
from qunxue_api.modules.research_materials import MaterialParseError


class _DocumentSetup:
    def __init__(self, client: TestClient) -> None:
        self.client = client
        self.final_document_url = None

    def __getattr__(self, name):
        return getattr(self.client, name)

    def post(self, path, *args, **kwargs):
        response = self.client.post(path, *args, **kwargs)
        if (
            path.startswith("/api/research-documents/")
            and path.endswith("/confirm")
            and response.status_code == 200
        ):
            self.final_document_url = path.removesuffix("/confirm")
        return response


def _key(label: str):
    return {"Idempotency-Key": f"completion-evidence-{label}-{uuid4()}"}


def _owned_source(client, task_id, user_id, *, label):
    material, segment = _material(
        client,
        task_id,
        filename=f"合成-{label}.txt",
        text="合成练习：迁移后姐姐承担了大部分照护，弟弟主要提供经济支持。",
    )
    annotation = _annotation(client, task_id, material, segment)
    accepted = client.post(
        f"/api/research-tasks/{task_id}/analysis/codes",
        headers=_key("confirm-code"),
        json={
            "label": f"确认分类-{label}",
            "definition": "区分照护职责承担者",
            "annotation_ids": [annotation["annotation_id"]],
            "rationale": "用户查阅原文后手动确认。",
        },
    )
    assert accepted.status_code == 201 and accepted.json()["status"] == "confirmed"
    # Use the same exact location as the real app-owned confirmed evidence,
    # not the general annotations list's shape.
    with client.app.state.research_analysis_application_scope() as service:
        payload = _analysis_handoff_payload(
            service.formal_handoff(user_id=user_id, task_id=UUID(task_id)),
            expected_task_id=UUID(task_id),
        )
    exact = next(
        item for item in payload["annotations"]
        if item["annotation_id"] == annotation["annotation_id"]
    )
    return {
        "evidence_ref_id": f"analysis-annotation:{annotation['annotation_id']}",
        "source_id": f"material-segment:{annotation['segment_id']}",
        "knowledge_release_id": None,
        "source_kind": "personal_material",
        "annotation_id": annotation["annotation_id"],
        "material_id": material["material_id"],
        "parse_id": annotation["parse_id"],
        "segment_id": annotation["segment_id"],
        "locator": exact["locator"],
    }


def _save_evidence(client, url, snapshot, ref):
    sections = snapshot["sections"]
    next(section for section in sections if section["key"] == "theoretical_perspective").update(
        status="reviewed",
        evidence_refs=[ref],
    )
    response = client.patch(
        url,
        headers=_key("save-evidence"),
        json={
            "expected_version": snapshot["version"],
            "sections": sections,
            "change_summary": "合成验收：更新已确认的文稿依据",
            "source": "user_edit",
        },
    )
    assert response.status_code == 200, response.text
    return response.json()


def _restore(client, url, snapshot):
    version = snapshot["version"]
    response = client.post(
        url + "/restore",
        headers=_key("restore"),
        json={
            "source_version": version, "expected_version": version,
            "reason": "合成验收：恢复后重新复核",
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "draft"
    return response.json()


def _confirm(client, url, snapshot):
    return client.post(
        url + "/confirm",
        headers=_key("confirm"),
        json={"expected_version": snapshot["version"]},
    )


def _gate(client, url):
    database = client.app.state.database
    statements = []

    def record(_conn, _cur, statement, _pars, _context, _many):
        statements.append(statement.split(None, 1)[0].upper())

    event.listen(database.engine, "before_cursor_execute", record)
    try:
        response = client.get(url + "/completion-gate")
    finally:
        event.remove(database.engine, "before_cursor_execute", record)

    assert not {"INSERT", "UPDATE", "DELETE", "REPLACE"}.intersection(statements)
    assert response.status_code == 200, response.text
    return response.json()


def test_synthetic_own_document_readiness_follows_the_live_confirmed_source(client) -> None:
    setup = _DocumentSetup(client)
    _establish_document(setup)
    url = setup.final_document_url
    assert url is not None
    starting_document = client.get(url).json()
    task_id = starting_document["task_id"]
    database = client.app.state.database
    with database.session() as db:
        user_id = db.scalar(
            select(ResearchTaskRow.user_id).where(ResearchTaskRow.task_id == task_id)
        )
    assert user_id is not None

    draft = _restore(client, url, starting_document)
    default_gate = _gate(client, url)
    assert default_gate["ready"] and default_gate["blockers"] == []
    assert len(default_gate["checks"]) == 9

    reference = _owned_source(client, task_id, UUID(user_id), label="原材料")
    draft = _save_evidence(client, url, draft, reference)
    assert _gate(client, url)["ready"]
    passed = _confirm(client, url, draft)
    assert passed.status_code == 200, passed.text
    confirmed = passed.json()
    export_url = url + "/export"
    before = client.get(export_url, params={"version": confirmed["version"]})
    assert before.status_code == 200, before.text

    source = f"/api/research-tasks/{task_id}/materials/{reference['material_id']}"
    assert client.delete(source, headers=_key("remove-source")).status_code == 204
    assert client.get(source).status_code == 404

    # Existing confirmed history is not retroactively made non-exportable.
    assert _gate(client, url)["ready"]
    retained = client.get(export_url, params={"version": confirmed["version"]})
    assert retained.status_code == 200, retained.text
    assert retained.json()["version"] == before.json()["version"]
    assert retained.json()["filename"] == before.json()["filename"]

    # The restored version is again an unconfirmed draft, with the now
    # unavailable pinned source; the user's draft itself is kept intact.
    draft = _restore(client, url, confirmed)
    loaded = client.get(url).json()
    assert loaded["research_analysis"]["unavailable_annotation_ids"] == [
        reference["annotation_id"]
    ]
    unavailable = loaded["research_analysis"]["annotations"][0]
    assert unavailable["source_available"] is False and "quote" not in unavailable

    blocked = _gate(client, url)
    assert blocked["version"] == draft["version"] and not blocked["ready"]
    assert blocked["blockers"] == [
        "文稿有引用的材料当前不可用。请更换可用来源，或移除该引用。"
    ]
    checks = {check["code"]: check["passed"] for check in blocked["checks"]}
    assert checks["critical_provenance"] is checks["exportable"] is False
    assert checks["delivery_package"] is True
    assert reference["annotation_id"] not in repr(blocked)
    assert reference["segment_id"] not in repr(blocked)
    assert "姐姐承担了大部分照护" not in repr(blocked)

    denied = _confirm(client, url, draft)
    assert denied.status_code == 409
    assert denied.json()["error"]["code"] == "validation_error"
    assert denied.json()["error"]["message"] == (
        "personal material evidence requires an available confirmed annotation"
    )
    assert client.get(url).json() == loaded

    with TestClient(client.app) as other:
        _authenticate(other, email="other-synthetic-document-owner@example.invalid")
        assert other.get(url + "/completion-gate").status_code == 404
        assert _confirm(other, url, draft).status_code == 404

    alternative = _owned_source(client, task_id, UUID(user_id), label="替代材料")
    final_draft = _save_evidence(client, url, draft, alternative)
    updated_gate = _gate(client, url)
    assert updated_gate["version"] == final_draft["version"] and updated_gate["ready"]
    assert updated_gate["blockers"] == []
    final = _confirm(client, url, final_draft)
    assert final.status_code == 200, final.text
    assert final.json()["status"] == "confirmed"


@pytest.mark.parametrize(
    "state,error",
    (
        ("absent", "available confirmed annotation"),
        ("not-in-formal-handoff", "available confirmed annotation"),
        ("revoked", "available confirmed annotation"),
        ("unavailable", "available confirmed annotation"),
        ("locator-changed", "locator does not match analysis"),
    ),
)
def test_live_personal_evidence_authority_keeps_strict_existing_conditions(state, error) -> None:
    annotation, material, parse = UUID(int=1), UUID(int=2), UUID(int=3)
    evidence = ResearchDocumentEvidenceRef(
        evidence_ref_id=f"analysis-annotation:{annotation}",
        source_id="material-segment:one",
        knowledge_release_id=None,
        source_kind=ResearchDocumentEvidenceSourceKind.PERSONAL_MATERIAL,
        annotation_id=annotation, material_id=material, parse_id=parse,
        segment_id="one", locator={"paragraph": 1},
    )
    source = dict(
        annotation_id=str(annotation), material_id=str(material),
        parse_id=str(parse), segment_id="one", locator={"paragraph": 1},
    )
    payload = {"annotations": [source], "unavailable_annotation_ids": []}
    if state == "absent":
        payload = None
    elif state == "not-in-formal-handoff":
        payload["annotations"] = []
    elif state == "revoked":
        payload["unavailable_annotation_ids"] = [str(annotation)]
    elif state == "unavailable":
        source["source_available"] = False
    elif state == "locator-changed":
        evidence = replace(evidence, locator={"paragraph": 2})
    section = SimpleNamespace(evidence_refs=(evidence,))
    plan = SimpleNamespace(
        knowledge_release=SimpleNamespace(knowledge_release_id="allowed"),
        evidence_bundle=SimpleNamespace(evidence_items=()),
    )
    with pytest.raises(ValueError, match=error):
        ResearchDocumentApplication._validate_evidence_refs(
            (section,), theory_plan=plan, analysis_handoff=payload,
        )


def _start_cycle_document(client, *, via_agent=False):
    user_id = UUID(_authenticate(client))
    navigation, phenomenon = _create_confirmed_task(client, register=False)
    task_id = navigation["task_id"]
    release_id = _install_pre_reviewed_release(client)
    annotation_ref = _owned_source(client, task_id, user_id, label="M4理论依据")
    task_url = f"/api/research-tasks/{task_id}"
    navigation = client.get(task_url + "/navigation").json()
    matched_response = client.post(
        task_url + "/match-runs",
        headers=_key("matching"),
        json=_start_payload(navigation, phenomenon, knowledge_release_id=release_id),
    )
    assert matched_response.status_code == 200, matched_response.text
    matched = matched_response.json()
    candidates = matched["candidate_page"]["candidates"]
    decisions = client.post(
        f"/api/match-runs/{matched['match_run_id']}/decisions",
        headers=_key("record-theory-decision"),
        json={
            "expected_match_run_version": matched["version"],
            "completion_basis": matched["completion_basis"],
            "decisions": [
                {
                    "candidate_id": item["candidate_id"],
                    "candidate_version": item["version"],
                    "action": "adopt" if index == 0 else "exclude",
                    "reason": "采用主解释视角" if index == 0 else "暂不采用",
                    "related_source_ids": item["source_ids"],
                    "related_candidate_ids": [],
                }
                for index, item in enumerate(candidates)
            ],
            "use_assignments": [
                {
                    "candidate_id": candidates[0]["candidate_id"],
                    "role_code": "primary",
                    "responsibility": "解释社区流动与互助变化的主要机制",
                }
            ],
            "relations": [],
        },
    )
    assert decisions.status_code == 200, decisions.text
    decision_set = decisions.json()
    confirmed = client.post(
        f"/api/decision-sets/{decision_set['decision_set_id']}/confirm",
        headers=_key("confirm-theory-plan"),
        json={"expected_decision_set_version": decision_set["version"]},
    )
    assert confirmed.status_code == 200, confirmed.text
    plan = confirmed.json()
    with client.app.state.research_document_application_scope() as documents:
        pinned_plan = documents.get_theory_plan_for_agent(
            user_id=user_id, theory_plan_id=UUID(plan["theory_plan_id"])
        )
    source = next(
        item for item in pinned_plan.evidence_bundle.evidence_items
        if item.evidence_ref_id.endswith(":" + annotation_ref["annotation_id"])
    )
    assert source.evidence_ref_id.startswith("cycle:analysis_code:")
    assert source.source is not None
    assert source.source.source_type == "personal_research_material"
    pinned_ref = {
        "evidence_ref_id": source.evidence_ref_id,
        "source_id": source.source.source_id,
        "knowledge_release_id": release_id,
    }
    sections = [
        {**section, "status": "evidence_gap"} for section in framework_section_payloads()
    ]
    next(section for section in sections if section["key"] == "theoretical_perspective").update(
        status="reviewed", evidence_refs=[pinned_ref],
    )
    title = "社区互助研究框架：合成核验"
    if via_agent:
        with client.app.state.disciplinary_agent_scope() as application:
            turn = application.run_turn(
                user_id=user_id,
                conversation_id=None,
                prompt="根据已确认理论整理研究框架",
                idempotency_key=_key("agent-turn")["Idempotency-Key"],
                workspace="research",
                task_id=UUID(task_id),
                theory_plan_id=pinned_plan.theory_plan_id,
            )
            tools = application._tools_factory()
            tools.enable_research_document_tools()
            tools.bind_agent_context(
                user_id=user_id,
                conversation_id=turn.conversation.conversation_id,
                agent_run_id=turn.run_id,
                task_id=UUID(task_id),
                theory_plan_id=pinned_plan.theory_plan_id,
            )
            proposal = tools.propose_document_creation(
                title=title, sections=sections, rationale="按已确认理论生成草案"
            )
        assert proposal.get("status") == "pending", proposal
        accepted = client.post(
            f"/api/research-document-proposals/{proposal['proposal_id']}/accept",
            headers=_key("accept-cited-draft"),
            json={},
        )
        assert accepted.status_code == 200, accepted.text
        proposed = accepted.json()["document"]
        draft = _review_cycle_sections(client, proposed, sections)
    else:
        created = client.post(
            task_url + "/research-documents",
            headers=_key("create-cited-draft"),
            json={
                "theory_plan_id": plan["theory_plan_id"],
                "title": title,
                "sections": sections,
            },
        )
        assert created.status_code == 201, created.text
        draft = created.json()
    assert draft["status"] == "draft"
    assert draft["research_analysis"]["annotations"][0]["source_available"] is True
    saved_ref = next(
        section for section in draft["sections"] if section["key"] == "theoretical_perspective"
    )["evidence_refs"][0]
    assert saved_ref["source_kind"] == "public_knowledge"
    assert saved_ref["evidence_ref_id"] == pinned_ref["evidence_ref_id"]
    return f"/api/research-documents/{draft['document_id']}", draft, annotation_ref


def _review_cycle_sections(client, draft, sections):
    reviewed = client.patch(
        f"/api/research-documents/{draft['document_id']}",
        headers=_key("review-cycle-sections"),
        json={
            "expected_version": draft["version"],
            "sections": sections,
            "change_summary": "合成核验：审阅框架与证据缺口",
            "source": "user_edit",
        },
    )
    assert reviewed.status_code == 200, reviewed.text
    return reviewed.json()


def _cycle_business_state(client, draft):
    with client.app.state.database.session() as db:
        task = db.get(ResearchTaskRow, draft["task_id"])
        assert task is not None
        versions = db.execute(
            select(
                ResearchDocumentVersionRow.version,
                ResearchDocumentVersionRow.revision_id,
                ResearchDocumentVersionRow.status,
                ResearchDocumentVersionRow.sections,
                ResearchDocumentVersionRow.analysis_handoff,
            )
            .where(ResearchDocumentVersionRow.document_id == draft["document_id"])
            .order_by(ResearchDocumentVersionRow.version)
        ).all()
        return (
            versions,
            (task.version, task.status, task.current_framework_id,
             task.current_method_plan_status),
        )


_CYCLE_SOURCE_BLOCKER = "文稿有引用的材料当前不可用。请更换可用来源，或移除该引用。"


def _assert_cycle_source_blocked(client, url, draft, annotation, *, actor):
    loaded = client.get(url).json()
    before = _cycle_business_state(client, draft)
    gate = _gate(client, url)
    confirmation_key = _key(actor)
    denied = client.post(
        url + "/confirm", headers=confirmation_key, json={"expected_version": draft["version"]}
    )
    assert not gate["ready"] and gate["version"] == draft["version"]
    checks = {check["code"]: check["passed"] for check in gate["checks"]}
    assert checks["critical_provenance"] is checks["exportable"] is False
    assert checks["delivery_package"] is True
    assert gate["blockers"] == [_CYCLE_SOURCE_BLOCKER]
    assert denied.status_code == 409, denied.text
    assert denied.json()["error"]["message"] == (
        "completion gate blocked: " + _CYCLE_SOURCE_BLOCKER
    )
    for value in (annotation["annotation_id"], annotation["segment_id"], annotation["material_id"]):
        assert value not in repr(gate) and value not in denied.text
    assert client.get(url).json() == loaded
    assert _cycle_business_state(client, draft) == before
    with client.app.state.database.session() as db:
        row = db.scalar(
            select(ResearchDocumentMutationRequestRow).where(
                ResearchDocumentMutationRequestRow.idempotency_key
                == confirmation_key["Idempotency-Key"]
            )
        )
        assert row is not None and (row.status, row.result_id, row.result_version) == (
            "failed", None, None
        )


def test_cycle_private_source_must_be_available_before_draft_confirmation(client) -> None:
    url, draft, annotation = _start_cycle_document(client)
    assert _gate(client, url)["ready"]

    source_url = f"/api/research-tasks/{draft['task_id']}/materials/{annotation['material_id']}"
    assert client.delete(source_url, headers=_key("remove-cycle-source")).status_code == 204
    assert client.get(source_url).status_code == 404
    loaded = client.get(url).json()
    assert loaded["research_analysis"]["unavailable_annotation_ids"] == [
        annotation["annotation_id"]
    ]
    assert loaded["research_analysis"]["annotations"][0]["source_available"] is False
    # The owner can read and repair the exact existing draft; robot or nonowner
    # activity is not used to stand in for a human confirmation.
    _assert_cycle_source_blocked(client, url, draft, annotation, actor="deleted")
    with TestClient(client.app) as other:
        _authenticate(other, email="other-cycle-owner@example.invalid")
        assert other.get(url + "/completion-gate").status_code == 404
        assert _confirm(other, url, draft).status_code == 404

    repaired = _review_cycle_sections(
        client, loaded,
        [
            {**section, "status": "evidence_gap", "evidence_refs": []}
            if section["key"] == "theoretical_perspective" else section
            for section in loaded["sections"]
        ],
    )
    assert _gate(client, url)["ready"]
    assert _confirm(client, url, draft).status_code == 409
    confirmed = _confirm(client, url, repaired)
    assert confirmed.status_code == 200 and confirmed.json()["status"] == "confirmed"


def test_agent_cycle_evidence_tracks_live_exact_parse_and_keeps_confirmed_history(
    client, monkeypatch
) -> None:
    url, draft, annotation = _start_cycle_document(client, via_agent=True)
    assert _gate(client, url)["ready"]
    material_path = f"/api/research-tasks/{draft['task_id']}/materials/{annotation['material_id']}"
    reparse = client.post(material_path + "/reparse", headers=_key("successful-reparse"))
    assert reparse.status_code == 200 and reparse.json()["parse_id"] != annotation["parse_id"]
    assert _gate(client, url)["ready"]  # The valid older pinned parse still counts.

    db = client.app.state.database
    key = (annotation["parse_id"], annotation["segment_id"])
    with db.session() as session:
        segment = session.get(ResearchMaterialBlockRow, key)
        assert segment is not None
        original_hash, original_text = segment.content_hash, segment.text

    def update_segment(**values):
        with db.session() as session:
            session.execute(
                update(ResearchMaterialBlockRow)
                .where(
                    ResearchMaterialBlockRow.parse_id == key[0],
                    ResearchMaterialBlockRow.segment_id == key[1],
                )
                .values(**values)
            )

    # Local negative controls: the current parse is newer and valid, so the
    # gate must check the cited immutable historical block, not that newer source.
    update_segment(content_hash="0" * 64)
    _assert_cycle_source_blocked(client, url, draft, annotation, actor="mismatched-hash")
    update_segment(content_hash=original_hash, text="不对应原引用的合成改写")
    _assert_cycle_source_blocked(client, url, draft, annotation, actor="mismatched-quote")
    update_segment(text=original_text)
    assert _gate(client, url)["ready"]

    # Both ref forms share one user-facing blocker when the same source fails.
    draft = _review_cycle_sections(
        client, draft,
        [
            {**section, "evidence_refs": [*section["evidence_refs"], annotation]}
            if section["key"] == "theoretical_perspective" else section
            for section in draft["sections"]
        ],
    )
    confirmed = _confirm(client, url, draft)
    assert confirmed.status_code == 200, confirmed.text
    original = confirmed.json()
    before = client.get(url + "/export", params={"version": original["version"]})
    assert before.status_code == 200, before.text

    def fail_parser(*, filename, **_kwargs):
        assert filename == "合成-M4理论依据.txt"
        raise MaterialParseError("fixture_parse_failed", "Deterministic local parser failure")

    with monkeypatch.context() as patch:
        patch.setattr(bootstrap, "parse_material", fail_parser)
        failed = client.post(material_path + "/reparse", headers=_key("failed-reparse"))
    assert failed.status_code == 422, failed.text
    assert client.get(material_path).json()["status"] == "failed"

    assert _gate(client, url)["ready"]  # This revision was already formally confirmed.
    after = client.get(url + "/export", params={"version": original["version"]})
    assert after.status_code == 200, after.text
    assert after.json()["version"] == before.json()["version"]
    assert after.json()["filename"] == before.json()["filename"]

    restored = _restore(client, url, original)
    history = client.get(url, params={"version": original["version"]})
    assert history.status_code == 200 and history.json()["status"] == "confirmed"
    _assert_cycle_source_blocked(client, url, restored, annotation, actor="failed-reparse")

    retry = client.post(material_path + "/reparse", headers=_key("retry-reparse"))
    assert retry.status_code == 200, retry.text
    assert retry.json()["parse_id"] != annotation["parse_id"]
    assert _gate(client, url)["ready"]
    recovered = _confirm(client, url, restored)
    assert recovered.status_code == 200, recovered.text
    assert recovered.json()["version"] == restored["version"] + 1
