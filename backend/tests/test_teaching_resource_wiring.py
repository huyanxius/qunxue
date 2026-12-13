"""Exercise the mounted course resources with real request scopes and SQLite."""

from uuid import UUID, uuid4

import pytest
from test_material_model_context import _restrict
from test_research_analysis_api import _authenticate, _material, _task
from test_shared_knowledge_api import create_library, mutation
from test_teaching_assistant_api import create_activity, model_output

from qunxue_api.adapters.sqlite.teaching import SqliteTeachingRepository
from qunxue_api.adapters.sqlite.teaching_documents import TeachingDocuments
from qunxue_api.modules.teaching_assistant import TeachingError


def test_course_reads_do_not_create_classroom_writers(client, monkeypatch):
    owner = UUID(_authenticate(client))
    course_id = UUID(create_library(client)["id"])
    state = client.app.state

    def unexpected_writer(self, session):
        pytest.fail("Course reads must not construct classroom writers")

    monkeypatch.setattr(SqliteTeachingRepository, "__init__", unexpected_writer)
    monkeypatch.setattr(TeachingDocuments, "__init__", unexpected_writer)
    with state.shared_knowledge_scope() as library:
        assert library.require_read(owner, course_id).id == course_id
    with state.disciplinary_agent_scope() as agent:
        references = agent._shared_references.application
        assert references.require_read(owner, course_id).id == course_id
        assert references.repository.session is not library.repository.session


def test_saved_teaching_source_pins_parse_but_rechecks_permission(client):
    owner = UUID(_authenticate(client))
    task_id = _task(client)
    material, first = _material(client, task_id, text="合成课堂记录")
    material_id = material["material_id"]
    activity = create_activity(
        client,
        create_library(client),
        input={"objectives": "课堂诊断", "material_ids": [material_id]},
    ).json()
    activity_id = UUID(activity["id"])
    source = f"/api/teaching-activities/{activity_id}/source"
    before = client.get(source)
    assert before.status_code == 200
    assert before.json()["items"][0]["segments"][0]["segment_id"] == first["segment_id"]
    reparsed = mutation(
        client, "post", f"/api/research-tasks/{task_id}/materials/{material_id}/reparse"
    )
    assert reparsed.json()["parse_version"] == 2
    assert client.get(source).json() == before.json()
    with client.app.state.teaching_scope() as teaching:
        saved, _ = teaching.read_raw(owner, activity_id)
        assert saved["source_parse_ids"] == {material_id: first["parse_id"]}
        current = teaching.source_reader(owner, [material_id], {})
        assert current[0]["parse_id"] != first["parse_id"]
        with pytest.raises(TeachingError, match="材料解析版本不可用") as unavailable:
            teaching.source_reader(owner, [material_id], {material_id: str(uuid4())})
        assert unavailable.value.status == 409
        with pytest.raises(TeachingError, match="提交材料不存在或已删除") as missing:
            teaching.source_reader(uuid4(), [material_id], saved["source_parse_ids"])
        assert missing.value.status == 404

    _restrict(client, {"user_id": owner, "task_id": UUID(task_id)}, UUID(material_id), "withdrawn")
    denied = client.get(source)
    assert denied.status_code == 403
    assert "此资料未授权用于模型分析。" in denied.text
    assert "合成课堂记录" not in denied.text


def test_losing_activity_edit_rolls_back_its_document_and_allows_retry(client, monkeypatch):
    owner = UUID(_authenticate(client))
    lesson = create_activity(client, create_library(client), kind="lesson_plan").json()
    model_output(monkeypatch, {"stage": "complete", "markdown": "# 初稿\n\n讨论 45 分钟。"})
    url = "/api/teaching-activities/" + lesson["id"]
    assert mutation(client, "post", url + "/run", json={"version": 1}).status_code == 202
    ready = client.get(url).json()
    versions = f"/api/research-documents/{ready['document_id']}/versions"
    before = client.get(versions).json()["items"]
    assert len(before) == 1
    original_save = TeachingDocuments.save

    def save_after_other_edit(documents, activity, markdown):
        # Another scope wins after this request reads the activity, before its first write.
        with client.app.state.teaching_scope() as other:
            other.update(
                owner,
                UUID(lesson["id"]),
                {"version": ready["version"], "revision_instruction": "补充案例"},
                str(uuid4()),
            )
        return original_save(documents, activity, markdown)

    headers = {"Idempotency-Key": str(uuid4())}
    edit = {"version": ready["version"], "document_markdown": "# 修订教案"}
    with monkeypatch.context() as patch:
        patch.setattr(TeachingDocuments, "save", save_after_other_edit)
        assert client.patch(url, json=edit, headers=headers).status_code == 409
    assert client.get(versions).json()["items"] == before
    winner = client.get(url).json()
    assert winner["version"] == ready["version"] + 1
    with client.app.state.teaching_scope() as scope:
        saved, _ = scope.read_raw(owner, UUID(lesson["id"]))
        assert saved["revision_instruction"] == "补充案例"
    edit["version"] = winner["version"]
    accepted = client.patch(url, json=edit, headers=headers)
    assert accepted.status_code == 200
    assert client.patch(url, json=edit, headers=headers).json() == accepted.json()
    after = client.get(versions).json()["items"]
    assert len(after) == 2
    assert after[1:] == before
    assert after[0]["sections"][0]["content"] == edit["document_markdown"]
