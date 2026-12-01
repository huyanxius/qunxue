import hashlib
from types import SimpleNamespace
from uuid import UUID, uuid4

from test_agent_memory import register
from test_shared_knowledge_api import create_library, mutation, upload

from qunxue_api.adapters.research_agent.shared_knowledge import SharedKnowledgeReferences


def test_owner_provenance_is_server_bound_and_stable_across_responses(plain_client):
    client = plain_client
    user_id = register(client)
    kb = create_library(client)
    content = "用户自己的来源资料"
    response = mutation(
        client, "post", f"/api/shared-knowledge-bases/{kb['id']}/documents",
        files={"file": ("来源.txt", content.encode(), "text/plain")},
        data={"owner_user_id": str(uuid4()), "knowledge_base_id": str(uuid4()),
              "content_hash": "forged"},
    )
    assert response.status_code == 201
    doc = response.json()
    tags = doc["provenance"]
    assert tags == {
        "uploaded_by_user_id": user_id,
        "knowledge_base_id": kb["id"],
        "document_id": doc["id"],
        "parse_id": doc["parse_id"],
        "content_hash": hashlib.sha256(content.encode()).hexdigest(),
        "uploaded_at": doc["created_at"],
    }
    path = f"/api/shared-knowledge-bases/{kb['id']}"
    assert client.get(path).json()["documents"][0]["provenance"] == tags
    source = client.get(f"{path}/documents/{doc['id']}/source").json()
    assert source["document"]["provenance"] == tags
    assert all(item["parse_id"] == tags["parse_id"] for item in source["segments"])
    retry = mutation(client, "post", f"{path}/documents/{doc['id']}/organize")
    assert retry.status_code == 202 and retry.json()["provenance"] == tags
    other = create_library(client)
    assert client.get(
        f"/api/shared-knowledge-bases/{other['id']}/documents/{doc['id']}/source"
    ).status_code == 404
    assert client.get(f"/api/shared-knowledge-bases/{other['id']}").json()["documents"] == []


def test_shared_reader_can_read_without_upload_identity_or_management_rights(plain_client):
    client = plain_client
    owner = register(client)
    owner_cookies = dict(client.cookies)
    kb = create_library(client)
    doc = upload(client, kb["id"])
    path = f"/api/shared-knowledge-bases/{kb['id']}"
    mutation(client, "patch", path, json={"sharing_enabled": True})
    client.cookies.clear()
    register(client)
    assert client.get(path).status_code == 404
    assert client.get(f"{path}/documents/{doc['id']}/source").status_code == 404

    assert mutation(
        client, "post", "/api/shared-knowledge-base-subscriptions",
        json={"share_token": kb["share_token"]},
    ).status_code == 200
    response = client.get(path)
    assert response.status_code == 200
    assert "provenance" not in response.json()["documents"][0]
    source = client.get(f"{path}/documents/{doc['id']}/source")
    assert source.status_code == 200 and "provenance" not in source.json()["document"]
    assert owner not in response.text and owner not in source.text
    assert mutation(
        client, "post", f"{path}/documents",
        files={"file": ("foreign.txt", b"test", "text/plain")},
    ).status_code == 403
    assert mutation(client, "post", f"{path}/documents/{doc['id']}/organize").status_code == 403
    reader_cookies = dict(client.cookies)
    client.cookies.clear()
    client.cookies.update(owner_cookies)
    mutation(client, "patch", path, json={"sharing_enabled": False})
    client.cookies.clear()
    client.cookies.update(reader_cookies)
    assert client.get(f"{path}/documents/{doc['id']}/source").status_code == 404


def test_processing_and_retrieval_keep_document_lineage_in_selected_collection(plain_client):
    client = plain_client
    user_id = register(client)
    kb = create_library(client)
    doc = upload(client, kb["id"], "研究资料中的社会资本")
    other = create_library(client)
    upload(client, other["id"], "其他集合不得混入的社会资本")
    path = f"/api/shared-knowledge-bases/{kb['id']}"
    source = client.get(f"{path}/documents/{doc['id']}/source").json()
    segment_id = source["segments"][0]["segment_id"]
    worker = client.app.state.course_organization_worker
    worker.generate = lambda document: {
        "summary": "社会资本说明",
        "topics": [{"title": "社会资本", "summary": "来自原文", "segment_ids": [segment_id]}],
        "relations": [],
    }
    assert worker.run_once()
    organized = client.get(path).json()["documents"][0]
    assert organized["knowledge_status"] == "ready"
    assert organized["provenance"] == doc["provenance"]
    assert organized["knowledge"]["topics"][0]["segment_ids"] == [segment_id]
    tools = SimpleNamespace(evidence={}, selected_evidence_ids=(), select_evidence=lambda ids: None)
    with client.app.state.shared_knowledge_scope() as application:
        refs = SharedKnowledgeReferences(application, retriever=None)
        items = refs.prepare(
            user_id=UUID(user_id), kb_id=UUID(kb["id"]), query="社会资本", tools=tools,
        )
    assert items
    for evidence in tools.evidence.values():
        assert evidence.material_id == doc["id"]
        assert evidence.parse_id == doc["parse_id"]
        assert evidence.knowledge_base_id == kb["id"]
        assert evidence.segment_id == segment_id
        assert "其他集合" not in evidence.excerpt
