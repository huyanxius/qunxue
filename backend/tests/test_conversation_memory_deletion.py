from uuid import UUID, uuid4

import pytest
from sqlalchemy import select
from test_agent_memory import project, register, save, seed_learning_source

from qunxue_api.adapters.research_agent.memory_tools import AgentMemoryTools
from qunxue_api.adapters.sqlite.agent_conversation_model import AgentConversationRow
from qunxue_api.adapters.sqlite.agent_memory_model import (
    MemoryRevisionRow,
    MemoryRow,
    MemoryScopeRow,
)
from qunxue_api.adapters.sqlite.agent_memory_repository import SqliteMemoryRepository
from qunxue_api.modules.agent_memory import MemoryCandidate


def delete_conversation(client, conversation):
    return client.delete(
        f"/api/agent/conversations/{conversation}",
        headers={"Idempotency-Key": str(uuid4())},
    )


def source_memory(client, user_id, conversation, *, task_id=None, key="source"):
    with client.app.state.memory_service_scope() as service:
        return service.save(
            user_id=UUID(user_id),
            task_id=UUID(task_id) if task_id else None,
            key=key,
            content="需要删除的来源内容",
            origin="explicit",
            source_conversation_id=conversation,
            source_quote="需要删除的来源摘录",
            idempotency_key=str(uuid4()),
        )


def test_delete_clears_source_content_and_history_but_preserves_independent_notes(plain_client):
    client = plain_client
    user_id = register(client)
    task_id = project(client)
    conversation, _ = seed_learning_source(client, user_id, task_id)
    other_conversation, _ = seed_learning_source(client, user_id)
    personal = source_memory(client, user_id, conversation)
    scoped = source_memory(client, user_id, conversation, task_id=task_id)
    edited = source_memory(client, user_id, conversation, key="edited")
    independent = save(client, key="manual").json()
    other = source_memory(client, user_id, other_conversation, key="other")
    response = client.patch(
        f"/api/memories/{edited.memory_id}",
        headers={"Idempotency-Key": str(uuid4())},
        json={"content": "用户重新撰写的独立记忆", "expected_version": 1},
    )
    assert response.status_code == 200

    overview = client.app.state.memory_overview
    overview.generate = lambda items: "旧来源概览"
    with client.app.state.memory_service_scope() as service:
        for scope in (None, UUID(task_id)):
            overview.summarize(
                UUID(user_id), scope, 0, service.model_items(UUID(user_id), scope)
            )
    assert len(overview._cache) == 2
    assert delete_conversation(client, conversation).status_code == 204
    assert overview._cache == {}
    assert delete_conversation(client, conversation).status_code == 404

    entries = client.get("/api/memories").json()["items"]
    assert {entry["memory_id"] for entry in entries} == {
        independent["memory_id"], str(other.memory_id), str(edited.memory_id)
    }
    assert client.get("/api/memories", params={"task_id": task_id}).json()["items"] == []
    with client.app.state.database.session() as session:
        for memory in (personal, scoped):
            row = session.get(MemoryRow, str(memory.memory_id))
            assert row.deleted and row.content == "" and row.source_quote is None
            revisions = session.scalars(
                select(MemoryRevisionRow).where(
                    MemoryRevisionRow.memory_id == str(memory.memory_id)
                )
            ).all()
            assert len(revisions) == 1
            assert revisions[0].snapshot["content"] == ""
        edited_revisions = session.scalars(
            select(MemoryRevisionRow).where(MemoryRevisionRow.memory_id == str(edited.memory_id))
        ).all()
        assert len(edited_revisions) == 1
        assert edited_revisions[0].snapshot["content"] == "用户重新撰写的独立记忆"
    scope = client.get("/api/memories/settings", params={"task_id": task_id}).json()
    response = client.post(
        "/api/memories/overview",
        headers={"Idempotency-Key": str(uuid4())},
        json={"task_id": task_id, "expected_version": scope["version"]},
    )
    assert response.status_code == 200 and response.json()["summary"] == ""


def test_foreign_user_cannot_delete_conversation_or_source_memory(plain_client):
    client = plain_client
    owner = register(client)
    conversation, _ = seed_learning_source(client, owner)
    memory = source_memory(client, owner, conversation)
    client.cookies.clear()
    register(client)
    assert delete_conversation(client, conversation).status_code == 404
    with client.app.state.database.session() as session:
        assert session.get(AgentConversationRow, str(conversation)) is not None
        assert session.get(MemoryRow, str(memory.memory_id)).content == memory.content


def test_cleanup_failure_rolls_back_conversation_and_memory(plain_client, monkeypatch):
    client = plain_client
    user_id = register(client)
    conversation, _ = seed_learning_source(client, user_id)
    memory = source_memory(client, user_id, conversation)
    original = SqliteMemoryRepository.delete_conversation_sources

    def fail_after_cleanup(repository, *args):
        original(repository, *args)
        raise RuntimeError("synthetic cleanup failure")

    monkeypatch.setattr(SqliteMemoryRepository, "delete_conversation_sources", fail_after_cleanup)
    # Agent bootstrap may commit an outer session on errors to preserve run
    # evidence. The deletion itself must still roll back its partial cleanup.
    with pytest.raises(RuntimeError, match="synthetic cleanup failure"):
        delete_conversation(client, conversation)
    with client.app.state.database.session() as session:
        assert session.get(AgentConversationRow, str(conversation)) is not None
        assert session.get(MemoryRow, str(memory.memory_id)).content == memory.content


def test_deleting_while_learning_prevents_worker_and_delayed_tool_writes(plain_client):
    client = plain_client
    user_id = register(client)
    conversation, message = seed_learning_source(client, user_id)
    tools = AgentMemoryTools(
        client.app.state.memory_service_scope,
        user_id=UUID(user_id), task_id=None, conversation_id=conversation,
        run_id=uuid4(), prompt="记住：中文简洁回答",
    )

    def extract(batch):
        assert delete_conversation(client, conversation).status_code == 204
        return (
            (MemoryCandidate("user", "style", "中文简洁回答", message, "以后请用中文简洁回答"),),
            10, 10,
        )

    assert client.app.state.memory_worker.run_once(extractor=extract)
    result = tools.change(action="remember", scope="user", key="delayed", content="中文简洁回答")
    assert result["error"] == "memory_change_rejected"
    assert client.get("/api/memories").json()["items"] == []
    assert not client.app.state.memory_worker.run_once(extractor=extract)


def test_deletion_does_not_block_learning_from_other_conversations(plain_client):
    client = plain_client
    user_id = register(client)
    conversation, _ = seed_learning_source(client, user_id)
    source_memory(client, user_id, conversation)
    other, message = seed_learning_source(client, user_id)
    # The helper's explicit write sets its own manual-edit fence. Remove that
    # fixture fence so this checks only the effect of conversation deletion.
    with client.app.state.database.session() as session:
        session.get(MemoryScopeRow, (user_id, "user")).learn_after = None
    assert delete_conversation(client, conversation).status_code == 204

    def extract(batch):
        assert batch.conversation_id == other
        return (
            (MemoryCandidate("user", "other", "中文简洁回答", message, "以后请用中文简洁回答"),),
            10, 10,
        )

    assert client.app.state.memory_worker.run_once(extractor=extract)
    assert client.get("/api/memories").json()["items"][0]["key"] == "other"


def test_overview_in_progress_cannot_return_deleted_source_content(plain_client):
    client = plain_client
    user_id = register(client)
    conversation, _ = seed_learning_source(client, user_id)
    source_memory(client, user_id, conversation)
    scope = client.get("/api/memories/settings").json()

    def generate(items):
        assert delete_conversation(client, conversation).status_code == 204
        return "删除前的旧概览"

    client.app.state.memory_overview.generate = generate
    response = client.post(
        "/api/memories/overview",
        headers={"Idempotency-Key": str(uuid4())},
        json={"expected_version": scope["version"]},
    )
    assert response.status_code == 409
    assert "删除前的旧概览" not in response.text
    assert client.app.state.memory_overview._cache == {}
