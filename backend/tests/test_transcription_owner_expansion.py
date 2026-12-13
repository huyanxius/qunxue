"""The local maintenance step must not give existing in-flight jobs an owner."""

from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import inspect, text
from test_transcription_atomic_admission import _prepare, _snapshot

from qunxue_api.adapters.sqlite.database import Database
from qunxue_api.bootstrap import create_app
from qunxue_api.settings import Settings


def test_older_job_remains_unowned_without_resetting_legacy_material(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, alembic_config: Config
) -> None:
    url = f"sqlite:///{tmp_path / 'ownership.sqlite3'}"
    monkeypatch.setenv("QUNXUE_DATABASE_URL", url)
    command.upgrade(alembic_config, "20261213_0465")
    db = Database(url)
    try:
        app = create_app(
            settings=Settings(_env_file=None, database_url=url, runtime_mode="mock"),
            database=db,
            require_email_verification=False,
        )
        with TestClient(app) as client:
            material_id, route, imported = _prepare(client)
            workspace = client.get(route + "/transcription").json()
            before = _snapshot(db, material_id)
        jobs = "research_material_transcription_jobs"
        slots = "research_material_transcription_slots"
        budgets = "research_material_transcription_read_budgets"
        old_names = set(inspect(db.engine).get_table_names())
        with db.engine.begin() as c:
            c.execute(
                text(
                    f"INSERT INTO {jobs} "
                    "(parse_id,phase,lease_generation,available_at,provider_key,updated_at) "
                    "VALUES (:p,'submission_uncertain',1,CURRENT_TIMESTAMP,"
                    "'test',CURRENT_TIMESTAMP)"
                ),
                {"p": imported["version_id"]},
            )
        command.upgrade(alembic_config, "20261213_0466")
        assert set(inspect(db.engine).get_table_names()) == old_names | {slots, budgets}
        with db.engine.begin() as c:
            assert (
                c.exec_driver_sql(f"SELECT phase FROM {jobs}").scalar_one()
                == "submission_uncertain"
            )
            assert c.exec_driver_sql(f"SELECT count(*) FROM {slots}").scalar_one() == 0
            assert c.exec_driver_sql(f"SELECT count(*) FROM {budgets}").scalar_one() == 0
            assert c.exec_driver_sql("PRAGMA foreign_key_check").all() == []
            assert c.exec_driver_sql(
                "SELECT name FROM sqlite_master WHERE type='trigger' "
                "AND name='research_material_transcription_slot_invalidate'"
            ).scalar_one()
        assert _snapshot(db, material_id) == before
        assert workspace["current_version"] == imported
    finally:
        db.engine.dispose()
