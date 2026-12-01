from types import SimpleNamespace
from uuid import UUID

import pytest
from sqlalchemy import select
from test_agent_memory import register
from test_shared_knowledge_api import create_library, mutation, upload

from qunxue_api.adapters.research_agent.shared_knowledge import SharedKnowledgeReferences
from qunxue_api.adapters.sqlite.shared_knowledge import (
    SharedDocumentAvailabilityEventRow,
    SharedDocumentRow,
)
from qunxue_api.modules.agent_conversation import AgentCitation, AgentTurn


def availability(client, kb, doc, enabled):
    return mutation(client, "patch",
                    f"/api/shared-knowledge-bases/{kb}/documents/{doc}/availability",
                    json={"enabled": enabled})


def tools():
    return SimpleNamespace(evidence={}, selected_evidence_ids=(), select_evidence=lambda ids: None)


def test_disable_restore_read_retrieve_and_audit_isolation(plain_client):
    client = plain_client
    user = register(client)
    owner = dict(client.cookies)
    kb = create_library(client)
    doc = upload(client, kb["id"], "社会资本研究资料")
    other = create_library(client)
    other_doc = upload(client, other["id"], "其他集合")
    path = f"/api/shared-knowledge-bases/{kb['id']}"
    assert availability(client, kb["id"], other_doc["id"], False).status_code == 404
    mutation(client, "patch", path, json={"sharing_enabled": True})
    client.cookies.clear()
    register(client)
    assert availability(client, kb["id"], doc["id"], False).status_code == 404
    mutation(client, "post", "/api/shared-knowledge-base-subscriptions",
             json={"share_token": kb["share_token"]})
    assert availability(client, kb["id"], doc["id"], False).status_code == 403
    reader = dict(client.cookies)
    client.cookies.clear()
    client.cookies.update(owner)
    result = availability(client, kb["id"], doc["id"], False)
    assert result.status_code == 200 and result.json()["enabled"] is False
    assert result.json()["knowledge"] is None
    assert availability(client, kb["id"], doc["id"], False).status_code == 200
    events_path = f"{path}/documents/{doc['id']}/availability-events"
    events = client.get(events_path).json()["items"]
    assert len(events) == 1 and events[0]["actor_user_id"] == user
    assert client.get(path).json()["ready_document_count"] == 0
    assert client.get(f"{path}/documents/{doc['id']}/source").status_code == 404
    assert mutation(client, "post", f"{path}/documents/{doc['id']}/organize").status_code == 404
    with client.app.state.shared_knowledge_scope() as app:
        target = tools()
        refs = SharedKnowledgeReferences(app, None)
        assert refs.prepare(
            user_id=UUID(user), kb_id=UUID(kb["id"]), query="社会资本", tools=target,
        ) == []
        turn = AgentTurn.create(
            user_content="请解释", assistant_content="不再允许重放的原文",
            citations=(AgentCitation("c1", "来源", "research_material",
                                    source_kind="shared_material", material_id=doc["id"]),),
            evidence_ids=frozenset({"c1"}),
        )
        filtered = refs.filter_history(user_id=UUID(user), kb_id=UUID(kb["id"]), turns=(turn,))
        assert "不再允许重放" not in filtered[0].assistant_message.content
        assert filtered[0].assistant_message.citations == ()
    with client.app.state.database.session() as session:
        assert session.get(SharedDocumentRow, doc["id"]).content
    client.cookies.clear()
    client.cookies.update(reader)
    assert client.get(path).json()["documents"] == []
    assert client.get(events_path).status_code == 403
    client.cookies.clear()
    client.cookies.update(owner)
    assert availability(client, kb["id"], doc["id"], True).json()["enabled"] is True
    assert len(client.get(events_path).json()["items"]) == 2
    client.cookies.clear()
    client.cookies.update(reader)
    assert client.get(f"{path}/documents/{doc['id']}/source").status_code == 200


@pytest.mark.parametrize("reenable", [False, True])
def test_running_worker_cannot_write_results_after_disable(plain_client, reenable):
    client = plain_client
    register(client)
    kb = create_library(client)
    doc = upload(client, kb["id"])
    source = client.get(
        f"/api/shared-knowledge-bases/{kb['id']}/documents/{doc['id']}/source"
    ).json()["segments"][0]["segment_id"]
    worker = client.app.state.course_organization_worker

    def generate(document):
        assert availability(client, kb["id"], doc["id"], False).status_code == 200
        if reenable:
            assert availability(client, kb["id"], doc["id"], True).status_code == 200
        return {"summary": "旧任务结果", "topics": [
            {"title": "旧知识", "summary": "旧内容", "segment_ids": [source]},
        ], "relations": []}

    worker.generate = generate
    assert worker.run_once()
    with client.app.state.database.session() as session:
        row = session.get(SharedDocumentRow, doc["id"])
        assert row.knowledge is None and row.job_token is None
        assert row.knowledge_status == "queued"
    if not reenable:
        assert not worker.run_once()
    with client.app.state.database.session() as session:
        assert len(session.scalars(select(SharedDocumentAvailabilityEventRow)).all()) == (
            2 if reenable else 1
        )


def test_index_worker_cannot_write_after_disable_and_resume(plain_client):
    client = plain_client
    register(client)
    kb = create_library(client)
    doc = upload(client, kb["id"])
    with client.app.state.database.session() as session:
        row = session.get(SharedDocumentRow, doc["id"])
        row.knowledge_status = "ready"
        row.knowledge = {"summary": "保留的原有结果", "topics": []}

    class Embedder:
        def embed_documents(self, texts):
            assert availability(client, kb["id"], doc["id"], False).status_code == 200
            assert availability(client, kb["id"], doc["id"], True).status_code == 200
            return [[1.0] for _ in texts]

    worker = client.app.state.course_organization_worker
    worker.embedder, worker.embedding_model = Embedder(), "synthetic-model"
    assert worker.run_once()
    with client.app.state.database.session() as session:
        row = session.get(SharedDocumentRow, doc["id"])
        assert row.vectors == {} and row.index_status == "queued"
        assert row.knowledge["summary"] == "保留的原有结果"


def test_retrieval_rechecks_availability_after_external_work(plain_client):
    client = plain_client
    user = register(client)
    kb = create_library(client)
    doc = upload(client, kb["id"], "社会资本")

    class Retriever:
        def search_chunks(self, *, chunks, **kwargs):
            assert availability(client, kb["id"], doc["id"], False).status_code == 200
            return SimpleNamespace(
                hits=[SimpleNamespace(chunk=chunk) for chunk in chunks],
                mode="synthetic", degraded_reason=None,
            )

    with client.app.state.shared_knowledge_scope() as app:
        target = tools()
        items = SharedKnowledgeReferences(app, Retriever()).prepare(
            user_id=UUID(user), kb_id=UUID(kb["id"]), query="社会资本", tools=target,
        )
        assert items == [] and target.evidence == {}
