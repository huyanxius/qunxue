"""Saveable drafts, live evidence authority, and historical export semantics."""

from dataclasses import replace
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, select
from test_research_analysis_api import _annotation, _authenticate, _material
from test_research_document_agent_tools import (
    test_agent_research_task_binding_survives_a_new_scope as _establish_document,
)

from qunxue_api.adapters.sqlite.research_intake_model import ResearchTaskRow
from qunxue_api.application.research_documents import (
    ResearchDocumentApplication,
    _analysis_handoff_payload,
)
from qunxue_api.modules.research_framework import (
    ResearchDocumentEvidenceRef,
    ResearchDocumentEvidenceSourceKind,
)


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
