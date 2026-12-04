from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Event
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select
from test_account_management_api import account_test_client
from test_agent_memory import register, save, seed_learning_source

from qunxue_api.adapters.sqlite.account_management_model import PersonalDataExportRow
from qunxue_api.adapters.sqlite.account_management_repository import SqliteAccountRepository
from qunxue_api.adapters.sqlite.agent_conversation_model import AgentConversationRow
from qunxue_api.adapters.sqlite.agent_conversation_repository import SqliteConversationRepository
from qunxue_api.adapters.sqlite.agent_memory_model import MemoryRow
from qunxue_api.adapters.sqlite.agent_memory_repository import SqliteMemoryRepository


@pytest.fixture
def export_client(tmp_path, monkeypatch, alembic_config):
    with account_test_client(tmp_path, monkeypatch, alembic_config) as client:
        yield client


def create_export(client, key=None):
    key = key or str(uuid4())
    response = client.post("/api/account/data-exports", headers={"Idempotency-Key": key},
                           json={"format": "json"})
    assert response.status_code == 201, response.text
    return response.json()["export_id"], key


@pytest.mark.parametrize("kind", ["conversation", "memory"])
def test_delete_revokes_own_snapshots_but_keeps_other_user_and_new_export(export_client, kind):
    client = export_client
    user = register(client)
    conversation, _ = seed_learning_source(client, user, content="SYNTHETIC-DELETE-SOURCE")
    memory = save(client, key="private", content="SYNTHETIC-DELETE-MEMORY").json()
    first, key = create_export(client)
    second, _ = create_export(client)
    original = client.get(f"/api/account/data-exports/{first}/download").text
    assert "SYNTHETIC-DELETE-SOURCE" in original and "SYNTHETIC-DELETE-MEMORY" in original
    owner_cookies = dict(client.cookies)
    client.cookies.clear()
    other = register(client)
    other_export, _ = create_export(client)
    client.cookies.clear()
    client.cookies.update(owner_cookies)
    if kind == "conversation":
        response = client.delete(f"/api/agent/conversations/{conversation}",
                                 headers={"Idempotency-Key": str(uuid4())})
        removed, kept = "SYNTHETIC-DELETE-SOURCE", "SYNTHETIC-DELETE-MEMORY"
    else:
        response = client.delete(f"/api/memories/{memory['memory_id']}",
                                 params={"expected_version": memory["version"]},
                                 headers={"Idempotency-Key": str(uuid4())})
        removed, kept = "SYNTHETIC-DELETE-MEMORY", "SYNTHETIC-DELETE-SOURCE"
    assert response.status_code == 204
    for export_id in (first, second):
        assert client.get(f"/api/account/data-exports/{export_id}").status_code == 404
        assert client.get(f"/api/account/data-exports/{export_id}/download").status_code == 404
    replay = client.post("/api/account/data-exports", headers={"Idempotency-Key": key},
                         json={"format": "json"})
    assert replay.status_code == 404
    with client.app.state.database.session() as session:
        rows = session.scalars(select(PersonalDataExportRow)).all()
        assert [row.export_id for row in rows] == [other_export]
        assert rows[0].user_id == other
    fresh, _ = create_export(client)
    payload = client.get(f"/api/account/data-exports/{fresh}/download").text
    assert removed not in payload and kept in payload


def test_denied_and_stale_deletion_does_not_revoke_exports(export_client):
    client = export_client
    user = register(client)
    conversation, _ = seed_learning_source(client, user)
    memory = save(client).json()
    export_id, _ = create_export(client)
    owner = dict(client.cookies)
    client.cookies.clear()
    register(client)
    assert client.delete(f"/api/agent/conversations/{conversation}",
                         headers={"Idempotency-Key": str(uuid4())}).status_code == 404
    assert client.delete(f"/api/memories/{memory['memory_id']}", params={"expected_version": 1},
                         headers={"Idempotency-Key": str(uuid4())}).status_code == 404
    client.cookies.clear()
    client.cookies.update(owner)
    assert client.delete(f"/api/memories/{memory['memory_id']}", params={"expected_version": 2},
                         headers={"Idempotency-Key": str(uuid4())}).status_code == 409
    assert client.get(f"/api/account/data-exports/{export_id}/download").status_code == 200


@pytest.mark.parametrize("kind", ["conversation", "memory"])
def test_invalidation_failure_rolls_back_source_and_exports(export_client, monkeypatch, kind):
    client = export_client
    user = register(client)
    conversation, _ = seed_learning_source(client, user)
    memory = save(client).json()
    export_id, _ = create_export(client)
    original = SqliteAccountRepository.invalidate_data_exports

    def fail(repository, **kwargs):
        original(repository, **kwargs)
        raise RuntimeError("synthetic invalidation failure")

    monkeypatch.setattr(SqliteAccountRepository, "invalidate_data_exports", fail)
    with pytest.raises(RuntimeError, match="synthetic invalidation failure"):
        if kind == "conversation":
            client.delete(f"/api/agent/conversations/{conversation}",
                          headers={"Idempotency-Key": str(uuid4())})
        else:
            client.delete(f"/api/memories/{memory['memory_id']}", params={"expected_version": 1},
                          headers={"Idempotency-Key": str(uuid4())})
    with client.app.state.database.session() as session:
        assert session.get(AgentConversationRow, str(conversation)) is not None
        assert not session.get(MemoryRow, memory["memory_id"]).deleted
        assert session.get(PersonalDataExportRow, export_id).payload


@pytest.mark.parametrize("kind", ["conversation", "memory"])
def test_export_snapshot_is_serialized_with_source_deletion(export_client, monkeypatch, kind):
    client = export_client
    user = UUID(register(client))
    conversation, _ = seed_learning_source(client, str(user))
    memory = save(client).json()
    database = client.app.state.database
    snapshot_taken, release_snapshot, deletion_started = Event(), Event(), Event()
    original = SqliteAccountRepository._personal_snapshot

    def pause_after_snapshot(repository, **kwargs):
        value = original(repository, **kwargs)
        snapshot_taken.set()
        assert release_snapshot.wait(timeout=5)
        return value

    monkeypatch.setattr(SqliteAccountRepository, "_personal_snapshot", pause_after_snapshot)
    export_id = uuid4()

    def export():
        with database.session() as session:
            now = datetime.now(UTC)
            SqliteAccountRepository(session).create_export(
                user_id=user, export_id=export_id, now=now, expires_at=now + timedelta(days=7),
            )

    def remove():
        deletion_started.set()
        with database.session() as session:
            if kind == "conversation":
                SqliteConversationRepository(session).delete(user_id=user,
                                                             conversation_id=conversation)
            else:
                SqliteMemoryRepository(session).delete(user, UUID(memory["memory_id"]), 1)

    with ThreadPoolExecutor(max_workers=2) as pool:
        exporting = pool.submit(export)
        try:
            assert snapshot_taken.wait(timeout=5)
            deleting = pool.submit(remove)
            assert deletion_started.wait(timeout=5)
        finally:
            release_snapshot.set()
        exporting.result(timeout=10)
        deleting.result(timeout=10)
    with database.session() as session:
        assert session.get(PersonalDataExportRow, str(export_id)) is None


@pytest.mark.parametrize("kind", ["conversation", "memory"])
def test_export_started_during_deletion_reads_only_committed_current_data(
    export_client, monkeypatch, kind,
):
    client = export_client
    user = UUID(register(client))
    conversation, _ = seed_learning_source(client, str(user), content="REMOVED-CONVERSATION")
    memory = save(client, content="REMOVED-MEMORY").json()
    database = client.app.state.database
    deletion_locked, release_deletion, export_started = Event(), Event(), Event()
    original = SqliteAccountRepository.invalidate_data_exports

    def pause_deletion(repository, **kwargs):
        original(repository, **kwargs)
        deletion_locked.set()
        assert release_deletion.wait(timeout=5)

    monkeypatch.setattr(SqliteAccountRepository, "invalidate_data_exports", pause_deletion)
    export_id = uuid4()

    def remove():
        with database.session() as session:
            if kind == "conversation":
                SqliteConversationRepository(session).delete(user_id=user,
                                                             conversation_id=conversation)
            else:
                SqliteMemoryRepository(session).delete(user, UUID(memory["memory_id"]), 1)

    def export():
        export_started.set()
        with database.session() as session:
            now = datetime.now(UTC)
            SqliteAccountRepository(session).create_export(
                user_id=user, export_id=export_id, now=now, expires_at=now + timedelta(days=7),
            )

    with ThreadPoolExecutor(max_workers=2) as pool:
        deleting = pool.submit(remove)
        try:
            assert deletion_locked.wait(timeout=5)
            exporting = pool.submit(export)
            assert export_started.wait(timeout=5)
        finally:
            release_deletion.set()
        deleting.result(timeout=10)
        exporting.result(timeout=10)
    with database.session() as session:
        payload = str(session.get(PersonalDataExportRow, str(export_id)).payload)
        removed = "REMOVED-CONVERSATION" if kind == "conversation" else "REMOVED-MEMORY"
        assert removed not in payload
