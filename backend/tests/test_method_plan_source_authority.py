"""Only a new confirmation may turn a reviewed draft into a formal method."""

from dataclasses import replace
from uuid import UUID

import pytest
from sqlalchemy import event, select
from test_method_plan_framework_reconfirmation import _propose_method
from test_research_analysis_api import _material
from test_research_cycle_composition import _method_request, _versions
from test_research_document_completion_evidence import (
    _confirm,
    _key,
    _owned_source,
    _restore,
    _save_evidence,
    _start_cycle_document,
)

from qunxue_api.adapters.sqlite.research_cycle_repository import SqliteResearchCycleRepository
from qunxue_api.adapters.sqlite.research_document_model import ResearchDocumentMutationRequestRow
from qunxue_api.adapters.sqlite.research_intake_model import ResearchTaskRow
from qunxue_api.application.research_analysis import ResearchAnalysisApplication


def _owner(client):
    return UUID(client.get("/api/session").json()["user"]["user_id"])


def _choose(client, task, framework):
    plan = _propose_method(client, task + "/method-plans", framework)
    path = "/api/method-plans/" + plan["plan_id"]
    chosen = client.patch(path, headers=_key("choose"), json={
        "expected_version": plan["version"],
        "method_kind": plan["method_kind"],
        "rationale": "选用合成访谈",
        "change_summary": "提交人工完成的方法设计",
        "sections": [
            {**item, "source": "user", "content": "合成设计：" + item["title"]}
            for item in plan["sections"]
        ],
    })
    assert chosen.status_code == 200, chosen.text
    return path, chosen.json()


def _approve(client, path, draft, headers):
    return client.post(path + "/confirm", headers=headers, json={
        "expected_version": draft["version"], "reason": "确认人工审阅后的计划",
    })


def _state(client, path, task):
    with client.app.state.database.session() as session:
        row = session.get(ResearchTaskRow, task.rsplit("/", 1)[1])
        projection = row.version, row.current_method_plan_id, row.current_method_plan_status
    return projection, client.get(path + "/versions").json(), _versions(client, task)


def _blocked(client, path, task, draft, headers):
    before = _state(client, path, task)
    result = _approve(client, path, draft, headers)
    assert result.status_code == 409, result.text
    error = result.json()["error"]
    assert error["code"] == "validation_error"
    assert error["trace_id"] == result.headers["X-Request-ID"]
    assert error["message"] == (
        "方法计划引用的材料或分析依据已变化或不可用。请核对原文，更新研究依据后重新确认。"
    )
    assert client.get(path).json() == draft
    assert _state(client, path, task) == before
    with client.app.state.database.session() as session:
        row = session.scalar(select(ResearchDocumentMutationRequestRow).where(
            ResearchDocumentMutationRequestRow.idempotency_key == headers["Idempotency-Key"]
        ))
        assert (row.status, row.result_id, row.result_version) == ("failed", None, None)


@pytest.mark.parametrize("personal_framework", [False, True], ids=["m4-projection", "direct"])
def test_missing_material_blocks_either_framework_form_even_without_cycle_evidence(
    client, personal_framework,
):
    if personal_framework:
        task, payload = _method_request(client)
        url = "/api/research-documents/" + payload["framework_id"]
        document = _restore(client, url, client.get(url).json())
        ref = _owned_source(client, document["task_id"], _owner(client), label="直接依据")
        draft = _save_evidence(client, url, document, ref)
    else:
        url, draft, ref = _start_cycle_document(client)
        task = "/api/research-tasks/" + draft["task_id"]
    saved = _confirm(client, url, draft)
    assert saved.status_code == 200, saved.text
    # Withdraw before method creation, so its cycle projection cannot by itself
    # detect this dependency. The formal framework remains historically readable.
    material = task + "/materials/" + ref["material_id"]
    assert client.delete(material, headers=_key("withdraw")).status_code == 204
    assert client.get(url + "/export").status_code == 200
    path, picked = _choose(client, task, saved.json())
    items = {item["key"]: item["evidence_refs"] for item in picked["shared_context"]}
    assert not items["confirmed_analysis"]
    assert items["theoretical_perspective"][0]["source_kind"] == (
        "personal_material" if personal_framework else "public_knowledge"
    )
    _blocked(client, path, task, picked, _key("missing"))
    assert client.get(url + "/export").status_code == 409
    assert not client.get(url + "/completion-gate").json()["ready"]


def test_method_pins_one_cycle_and_does_not_refresh_or_replay_deleted_evidence(
    client, monkeypatch,
):
    task, payload = _method_request(client)
    url = "/api/research-documents/" + payload["framework_id"]
    framework = client.get(url).json()
    task_id, owner = framework["task_id"], _owner(client)
    source = _owned_source(client, task_id, owner, label="方法计划直接使用的材料")
    path, draft = _choose(client, task, framework)
    (pinned,) = _versions(client, task)
    assert len(pinned["evidence"]) == 1
    link = task + "/materials/" + source["material_id"]
    parsed = client.post(link + "/reparse", headers=_key("new-parse"))
    assert parsed.status_code == 200 and parsed.json()["parse_id"] != source["parse_id"]
    _owned_source(client, task_id, owner, label="后续新增，不影响原计划")
    later = client.get(task + "/research-cycle").json()
    assert len(later["evidence"]) == 2 and later["content_hash"] != pinned["content_hash"]
    cycles = _versions(client, task)
    assert len(cycles) == 2
    headers = _key("approve-cycle")
    lookup = SqliteResearchCycleRepository.by_content_hash

    def observed(repository, task_id, content_hash):
        assert content_hash == pinned["content_hash"]
        result = lookup(repository, task_id, content_hash)
        assert result is not None
        (evidence,) = result.evidence
        return replace(result, evidence=(replace(evidence, quote="不匹配的合成引文"),))

    with monkeypatch.context() as scoped:
        scoped.setattr(SqliteResearchCycleRepository, "by_content_hash", observed)
        _blocked(client, path, task, draft, headers)

    engine = client.app.state.database.engine
    queries = []

    def observe(_conn, _cursor, statement, params, *_):
        if "research_cycle_snapshots" in statement.lower():
            queries.append((" ".join(statement.lower().split()), params))

    event.listen(engine, "before_cursor_execute", observe)
    try:
        approved = _approve(client, path, draft, headers)
    finally:
        event.remove(engine, "before_cursor_execute", observe)
    assert approved.status_code == 200, approved.text
    (query, parameters), = queries
    assert query.startswith("select ") and "content_hash =" in query
    assert parameters == (task_id, pinned["content_hash"])
    value = approved.json()
    assert value["status"] == "confirmed" and value["version"] == draft["version"] + 1
    assert value["shared_context"] == draft["shared_context"]
    assert _versions(client, task) == cycles
    assert client.delete(link, headers=_key("withdraw")).status_code == 204
    assert client.get(url + "/export").status_code == 200
    history = _state(client, path, task)

    def unexpected(*_args, **_kwargs):
        pytest.fail("a completed key or historical read re-checked a mutable source")

    with monkeypatch.context() as scoped:
        scoped.setattr(ResearchAnalysisApplication, "formal_handoff", unexpected)
        scoped.setattr(SqliteResearchCycleRepository, "by_content_hash", unexpected)
        assert _approve(client, path, draft, headers).json() == value
        assert client.get(path).json() == value
        assert client.get(path + "/versions").json() == history[1]
    assert _state(client, path, task) == history
    restore = client.post(path + "/restore", headers=_key("restore-method"), json={
        "expected_version": value["version"], "source_version": value["version"],
        "reason": "重新确认现有条件",
    })
    assert restore.status_code == 200, restore.text
    _blocked(client, path, task, restore.json(), _key("fresh"))


def test_user_verified_external_reference_does_not_depend_on_analysis_or_materials(
    client, monkeypatch,
):
    task, payload = _method_request(client)
    url = "/api/research-documents/" + payload["framework_id"]
    framework = client.get(url).json()
    assert framework["sections"][0]["citation_refs"][0]["state"] == "verified"
    path, draft = _choose(client, task, framework)
    _material(client, framework["task_id"], filename="无关材料.txt")

    def unexpected(*_args, **_kwargs):
        pytest.fail("no material source was used by the method")

    with monkeypatch.context() as scoped:
        scoped.setattr(ResearchAnalysisApplication, "formal_handoff", unexpected)
        scoped.setattr(SqliteResearchCycleRepository, "by_content_hash", unexpected)
        result = _approve(client, path, draft, _key("external"))
    assert result.status_code == 200, result.text
    assert client.get(url + "/export").status_code == 200


def test_source_read_outage_does_not_publish_or_consume_a_confirmation_key(client, monkeypatch):
    url, draft, _ = _start_cycle_document(client)
    task = "/api/research-tasks/" + draft["task_id"]
    document = _confirm(client, url, draft)
    assert document.status_code == 200, document.text
    path, chosen = _choose(client, task, document.json())
    headers = _key("retry-after-read-failure")
    before = _state(client, path, task)

    def unavailable(*_args, **_kwargs):
        raise RuntimeError("synthetic analysis read failure")

    with monkeypatch.context() as scoped:
        scoped.setattr(ResearchAnalysisApplication, "formal_handoff", unavailable)
        with pytest.raises(RuntimeError, match="synthetic analysis read failure"):
            _approve(client, path, chosen, headers)
    assert _state(client, path, task) == before
    assert client.get(url + "/export").status_code == 409
    approved = _approve(client, path, chosen, headers)
    assert approved.status_code == 200, approved.text
    assert approved.json()["version"] == chosen["version"] + 1
    assert _approve(client, path, chosen, headers).json() == approved.json()
    assert client.get(url + "/export").status_code == 200
    assert _versions(client, task) == before[2]
