"""Guard the MATCH boundary during explicit browse preparation and rollback."""

import json
import sqlite3
from contextlib import closing
from shutil import copyfile

import pytest
from sqlalchemy import event
from sqlalchemy.engine import Engine

from qunxue_api.adapters.sqlite import prepare_knowledge_preview as cli

_PROJECTIONS = (
    "knowledge_entry_revisions",
    "knowledge_sources",
    "knowledge_relation_candidates",
    "knowledge_relations",
    "knowledge_theory_profiles",
    "knowledge_entry_reviews",
    "knowledge_search_fts",
)


def _pointers(path):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        return db.execute(
            "SELECT level, knowledge_release_id FROM knowledge_releases "
            "WHERE is_current=1 ORDER BY level, knowledge_release_id"
        ).fetchall()


def _sealed_rows(path, release_id):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        release = db.execute(
            "SELECT level, content_hash, build_config_version, manifest, built_at "
            "FROM knowledge_releases WHERE knowledge_release_id=?",
            (release_id,),
        ).fetchone()
        assert release is not None
        tables = {
            table: db.execute(
                f"SELECT rowid, * FROM {table} WHERE knowledge_release_id=? ORDER BY rowid",
                (release_id,),
            ).fetchall()
            for table in _PROJECTIONS
        }
        return release, tables


@pytest.fixture
def prepared_catalog(tmp_path, monkeypatch, knowledge_database_template):
    # The shared template runs the real FINAL installer; this own copy avoids
    # accidentally exercising only PREVIEW rows.
    database = tmp_path / "preview-isolation.sqlite3"
    copyfile(knowledge_database_template, database)
    pointers = _pointers(database)
    assert [level for level, _release_id in pointers] == ["final", "preview"]
    match_id = pointers[0][1]
    _, match_rows = _sealed_rows(database, match_id)
    assert match_rows["knowledge_theory_profiles"] and match_rows["knowledge_entry_reviews"]

    root = tmp_path / "knowledge"
    source = root / "本体论" / "fixture.md"
    source.parent.mkdir(parents=True)
    monkeypatch.setattr(cli, "KNOWLEDGE_ROOT", root)
    return database, source, match_id


def _prepare(database, source, body, capsys):
    source.write_text(f"# Fixture\n\n## C001 A synthetic entry\n\n{body}.\n", encoding="utf-8")
    assert cli.main(["fingerprint"]) == 0
    digest = json.loads(capsys.readouterr().out)["content_hash"]
    args = ["prepare", "--database", str(database), "--expected-content-hash", digest]
    assert cli.main(args) == 0
    receipt = json.loads(capsys.readouterr().out)
    assert receipt["content_hash"] == digest and receipt["level"] == "preview"
    return receipt


def test_fresh_preview_isolated_from_installed_match(prepared_catalog, capsys):
    database, source, match_id = prepared_catalog
    match_before = _sealed_rows(database, match_id)
    prior_preview = _pointers(database)[1][1]

    receipt = _prepare(database, source, "First new fixture preview", capsys)
    preview_id = receipt["knowledge_release_id"]
    assert preview_id != prior_preview
    assert _pointers(database) == [("final", match_id), ("preview", preview_id)]
    assert _sealed_rows(database, match_id) == match_before


def test_retained_preview_reactivation_keeps_match_and_does_not_rebuild(prepared_catalog, capsys):
    database, source, match_id = prepared_catalog
    retained = _prepare(database, source, "Retained fixture preview", capsys)
    newer = _prepare(database, source, "Newer fixture preview", capsys)
    retained_id = retained["knowledge_release_id"]
    newer_id = newer["knowledge_release_id"]
    assert retained_id != newer_id
    assert _pointers(database) == [("final", match_id), ("preview", newer_id)]
    frozen = {
        release_id: _sealed_rows(database, release_id)
        for release_id in (match_id, retained_id, newer_id)
    }
    statements = []

    def capture(_conn, _cursor, statement, *_args):
        statements.append(" ".join(statement.split()))

    event.listen(Engine, "before_cursor_execute", capture)
    try:
        restored = _prepare(database, source, "Retained fixture preview", capsys)
    finally:
        event.remove(Engine, "before_cursor_execute", capture)

    assert restored == retained
    assert _pointers(database) == [("final", match_id), ("preview", retained_id)]
    assert {release_id: _sealed_rows(database, release_id) for release_id in frozen} == frozen
    assert {statement.split()[0] for statement in statements} <= {"BEGIN", "SELECT", "UPDATE"}
    updates = [statement for statement in statements if statement.startswith("UPDATE ")]
    assert 1 <= len(updates) <= 2
    pointer_update = "UPDATE knowledge_releases SET is_current="
    assert all(statement.startswith(pointer_update) for statement in updates)
