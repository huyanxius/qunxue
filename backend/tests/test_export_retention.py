import asyncio
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from alembic import command
from sqlalchemy import select
from test_account_management_api import account_test_client
from test_agent_memory import register

from qunxue_api.adapters.sqlite.account_management_model import PersonalDataExportRow
from qunxue_api.adapters.sqlite.account_management_repository import SqliteAccountRepository
from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.adapters.sqlite.identity_model import UserRow
from qunxue_api.bootstrap import create_app
from qunxue_api.settings import Settings


def export_row(user, *, expires, payload=None):
    return PersonalDataExportRow(
        export_id=str(uuid4()), user_id=user, status="ready", format="json",
        payload=payload or {"synthetic": "private export body"},
        created_at=expires - timedelta(days=7), expires_at=expires,
    )


def test_cleanup_expiry_boundary_batching_and_source_preservation(plain_client):
    client = plain_client
    user = register(client)
    now = datetime.now(UTC)
    expired = [export_row(user, expires=now - timedelta(seconds=i)) for i in range(3)]
    live = export_row(user, expires=now + timedelta(days=1))
    with client.app.state.database.session() as session:
        session.add_all([*expired, live])
    with client.app.state.database.session() as session:
        repo = SqliteAccountRepository(session)
        assert repo.delete_expired_exports(now=now, limit=2) == 2
        assert repo.delete_expired_exports(now=now) == 1
        assert repo.delete_expired_exports(now=now) == 0
    with client.app.state.database.session() as session:
        assert [row.export_id for row in session.scalars(select(PersonalDataExportRow))] == [
            live.export_id
        ]
        assert session.get(UserRow, user) is not None
        assert session.get(PersonalDataExportRow, live.export_id).payload == live.payload


def test_cleanup_rolls_back_on_failure(plain_client):
    user = register(plain_client)
    row = export_row(user, expires=datetime.now(UTC) - timedelta(seconds=1))
    database = plain_client.app.state.database
    with database.session() as session:
        session.add(row)
    with pytest.raises(RuntimeError, match="synthetic"), database.session() as session:
        assert SqliteAccountRepository(session).delete_expired_exports(now=datetime.now(UTC)) == 1
        raise RuntimeError("synthetic rollback")
    with database.session() as session:
        assert session.get(PersonalDataExportRow, row.export_id).payload == row.payload


@pytest.fixture
def export_client(tmp_path, monkeypatch, alembic_config):
    with account_test_client(tmp_path, monkeypatch, alembic_config) as client:
        yield client


def test_expired_metadata_download_and_idempotent_replay_are_unavailable(export_client):
    client = export_client
    user = register(client)
    headers = {"Idempotency-Key": str(uuid4())}
    created = client.post("/api/account/data-exports", headers=headers, json={"format": "json"})
    assert created.status_code == 201
    export_id = created.json()["export_id"]
    path = f"/api/account/data-exports/{export_id}"
    assert client.get(path).status_code == 200
    assert client.get(f"{path}/download").status_code == 200
    with client.app.state.database.session() as session:
        session.get(PersonalDataExportRow, export_id).expires_at = (
            datetime.now(UTC) - timedelta(seconds=1)
        )
    assert client.get(path).status_code == 404
    assert client.get(f"{path}/download").status_code == 404
    assert client.post("/api/account/data-exports", headers=headers,
                       json={"format": "json"}).status_code == 404
    with client.app.state.database.session() as session:
        repo = SqliteAccountRepository(session)
        assert repo.delete_expired_exports(now=datetime.now(UTC)) == 1
    fresh = client.post("/api/account/data-exports", headers={"Idempotency-Key": str(uuid4())},
                        json={"format": "json"})
    assert fresh.status_code == 201 and fresh.json()["export_id"] != export_id
    client.cookies.clear()
    register(client)
    assert client.get(f"/api/account/data-exports/{fresh.json()['export_id']}").status_code == 404
    assert client.get(
        f"/api/account/data-exports/{fresh.json()['export_id']}/download"
    ).status_code == 404
    with client.app.state.database.session() as session:
        assert session.get(UserRow, user) is not None


def test_startup_periodic_retry_and_shutdown_without_model_keys(
    tmp_path, monkeypatch, alembic_config,
):
    url = f"sqlite:///{tmp_path / 'retention.db'}"
    monkeypatch.setenv("QUNXUE_DATABASE_URL", url)
    command.upgrade(alembic_config, "head")
    database = Database(url)
    user = str(uuid4())
    now = datetime.now(UTC)
    with database.session() as session:
        session.add(UserRow(user_id=user, email="retention@example.test", password_hash="synthetic",
                            created_at=now, updated_at=now))
        session.flush()
        session.add(export_row(user, expires=now - timedelta(days=1)))
    app = create_app(settings=Settings(_env_file=None, database_url=url, runtime_mode="mock"),
                     database=database)
    original = SqliteAccountRepository.delete_expired_exports
    sleep = asyncio.sleep
    attempts = []

    def cleanup(repo, **kwargs):
        attempts.append(True)
        if len(attempts) == 1:
            raise RuntimeError("synthetic failure; should retry")
        return original(repo, **kwargs)

    async def fast_retention_sleep(seconds):
        if asyncio.current_task().get_name() == "qunxue-export-retention":
            await sleep(0.01)
        else:
            await sleep(seconds)

    monkeypatch.setattr(SqliteAccountRepository, "delete_expired_exports", cleanup)
    monkeypatch.setattr(asyncio, "sleep", fast_retention_sleep)

    async def exercise():
        async with app.router.lifespan_context(app):
            async def wait_until_clean():
                while True:
                    with database.session() as session:
                        if session.scalar(select(PersonalDataExportRow.export_id)) is None:
                            break
                    await sleep(0.01)
            await asyncio.wait_for(wait_until_clean(), timeout=5)
            # New expiry after startup is cleaned without any account request.
            with database.session() as session:
                session.add(export_row(user, expires=now - timedelta(days=1)))
            await asyncio.wait_for(wait_until_clean(), timeout=5)
        assert not any(t.get_name() == "qunxue-export-retention" for t in asyncio.all_tasks())

    try:
        asyncio.run(exercise())
        assert len(attempts) >= 3
    finally:
        database.engine.dispose()
