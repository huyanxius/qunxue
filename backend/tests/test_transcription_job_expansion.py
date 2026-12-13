"""R33a: old records must stay readable and must not silently become retryable jobs."""

from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError
from test_transcription_atomic_admission import _prepare, _snapshot

from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.bootstrap import create_app
from qunxue_api.settings import Settings


def test_populated_0464_to_0465_is_additive_and_preserves_old_route(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, alembic_config: Config
) -> None:
    url = f"sqlite:///{tmp_path / 'migration.db'}"
    monkeypatch.setenv("QUNXUE_DATABASE_URL", url)
    command.upgrade(alembic_config, "20261129_0464")
    db = Database(url)
    try:
        app = create_app(
            settings=Settings(_env_file=None, database_url=url, runtime_mode="mock"),
            database=db,
            require_email_verification=False,
        )
        table = "research_material_transcription_jobs"
        old_names = set(inspect(db.engine).get_table_names())
        with TestClient(app) as client:
            material_id, route, imported = _prepare(client)
            before = _snapshot(db, material_id)
            workspace = client.get(route + "/transcription").json()
            assert workspace["current_version"] == imported
            assert table not in old_names and "agent_theory_plan_confirmation_receipts" in old_names
            command.upgrade(alembic_config, "20261213_0465")
            assert set(inspect(db.engine).get_table_names()) == old_names | {table}
            assert client.get(route + "/transcription").json() == workspace
            assert _snapshot(db, material_id) == before
        with db.engine.begin() as connection:
            assert connection.exec_driver_sql(f"SELECT count(*) FROM {table}").scalar_one() == 0
            with pytest.raises(IntegrityError, match="FOREIGN KEY"), connection.begin_nested():
                connection.execute(
                    text(
                        f"INSERT INTO {table} "
                        "(parse_id,phase,lease_generation,available_at,provider_key,updated_at)"
                        " VALUES ('missing','queued',0,CURRENT_TIMESTAMP,'test',CURRENT_TIMESTAMP)"
                    )
                )
            assert connection.exec_driver_sql("PRAGMA foreign_key_check").all() == []
    finally:
        db.engine.dispose()
