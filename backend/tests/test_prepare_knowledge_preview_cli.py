"""Real SQLite behavior of the explicit preview maintenance entrypoint."""

import json
import sqlite3
from collections import Counter
from contextlib import closing
from pathlib import Path

import pytest
from alembic import command
from sqlalchemy import event
from sqlalchemy.engine import Engine

from qunxue_api.adapters.sqlite import prepare_knowledge_preview as cli

_TABLES = (
    "knowledge_releases",
    "knowledge_entry_revisions",
    "knowledge_sources",
    "knowledge_relation_candidates",
    "knowledge_relations",
    "knowledge_search_fts",
)


@pytest.fixture
def prepared_path(tmp_path, monkeypatch, alembic_config):
    database = tmp_path / "fixture # 已迁移.db"
    monkeypatch.setenv("QUNXUE_DATABASE_URL", f"sqlite:///{database}")
    command.upgrade(alembic_config, "head")
    decoy = tmp_path / "ambient-should-not-be-opened.db"
    monkeypatch.setenv("QUNXUE_DATABASE_URL", f"sqlite:///{decoy}")
    root = tmp_path / "knowledge"
    source = root / "本体论" / "first.md"
    source.parent.mkdir(parents=True)
    _write(source, "first")
    monkeypatch.setattr(cli, "KNOWLEDGE_ROOT", root)
    return database, source, decoy


def _write(source, marker):
    source.write_text(f"# Test corpus\n\n## C001 A synthetic entry\n\n{marker}.\n",
                      encoding="utf8", newline="\n")


def _fingerprint(capsys):
    assert cli.main(["fingerprint"]) == 0
    result = json.loads(capsys.readouterr().out)
    assert set(result) == {"content_hash"}
    return result["content_hash"]


def _args(path, digest):
    return ["prepare", "--database", str(path), "--expected-content-hash", digest]


def _tables(path):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        return tuple(
            db.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall() for table in _TABLES
        )


def _current(path):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        return db.execute(
            "SELECT knowledge_release_id FROM knowledge_releases "
            "WHERE is_current=1 AND level='preview'"
        ).fetchone()[0]


def _fail(args, capsys, reason):
    with pytest.raises(SystemExit) as failure:
        cli.main(args)
    assert failure.value.code == 2
    captured = capsys.readouterr()
    assert not captured.out
    assert reason in captured.err


def test_explicit_path_and_digest_produce_same_receipt_without_repeat_writes(
    prepared_path,
    monkeypatch,
    capsys,
):
    path, _, decoy = prepared_path
    assert not any(_tables(path))
    with monkeypatch.context() as blocker:
        blocker.setattr(cli, "Database", lambda *_a: pytest.fail("fingerprint opened a DB"))
        digest = _fingerprint(capsys)

    assert cli.main(_args(path, digest)) == 0
    first = json.loads(capsys.readouterr().out)
    assert first["level"] == "preview" and first["migration_heads"]
    assert first["content_hash"] == digest
    assert _current(path) == first["knowledge_release_id"]
    frozen = _tables(path)
    assert [len(x) for x in frozen] == [1, 1, 1, 0, 0, 1]
    verbs = []

    def trace(_conn, _cursor, statement, *_args):
        verbs.append(statement.split()[0])

    event.listen(Engine, "before_cursor_execute", trace)
    try:
        assert cli.main(_args(path, digest)) == 0
    finally:
        event.remove(Engine, "before_cursor_execute", trace)
    assert json.loads(capsys.readouterr().out) == first
    assert Counter(verbs) == {"BEGIN": 1, "SELECT": 3}
    assert _tables(path) == frozen
    assert not decoy.exists()


def test_rejects_unscoped_missing_unmigrated_or_different_head(prepared_path, capsys, tmp_path):
    path, _, decoy = prepared_path
    digest = _fingerprint(capsys)
    args = _args(path, digest)
    _fail(["prepare", "--expected-content-hash", digest], capsys, "--database")
    _fail(_args(Path("relative.db"), digest), capsys, "existing absolute SQLite")
    _fail(_args(decoy, digest), capsys, "existing absolute SQLite")
    assert not decoy.exists()
    alias = tmp_path / "ambiguous.db"
    alias.symlink_to(path)
    _fail(_args(alias, digest), capsys, "existing absolute SQLite")
    empty = tmp_path / "not-migrated.db"
    with closing(sqlite3.connect(empty)):
        pass
    _fail(_args(empty, digest), capsys, "target SQLite database is not usable")
    with closing(sqlite3.connect(path)) as db:
        db.execute("UPDATE alembic_version SET version_num='detached-old-head'")
        db.commit()
    _fail(args, capsys, "migration heads do not match")
    assert not any(_tables(path))


def test_disappearing_database_is_not_recreated(prepared_path, capsys, monkeypatch):
    path, _, _ = prepared_path
    digest = _fingerprint(capsys)
    original = cli.Database

    def before_open(url):
        path.unlink()
        return original(url)

    monkeypatch.setattr(cli, "Database", before_open)
    _fail(_args(path, digest), capsys, "target SQLite database is not usable")
    assert not path.exists()


@pytest.mark.parametrize(
    ("mode", "reason"),
    [
        ("changed", "source does not match"),
        ("empty", "empty knowledge preview"),
        ("binary", "decode"),
        ("duplicate", "Duplicate knowledge id"),
        ("symlink", "regular Markdown files"),
    ],
)
def test_invalid_or_modified_source_never_opens_sqlite(
    prepared_path,
    capsys,
    mode,
    reason,
    tmp_path,
):
    path, source, _ = prepared_path
    digest = _fingerprint(capsys)
    assert cli.main(_args(path, digest)) == 0
    capsys.readouterr()
    frozen = _tables(path)
    if mode == "changed":
        _write(source, "changed")
    elif mode == "empty":
        source.write_text("# Not an entry", encoding="utf8")
    elif mode == "duplicate":
        _write(source.with_name("duplicate.md"), "different")
    elif mode == "symlink":
        external = tmp_path / "outside.md"
        _write(external, "outside synthetic marker")
        source.unlink()
        source.symlink_to(external)
    else:
        source.write_bytes(b"\xff")
    verbs = []

    def trace(_conn, _cursor, statement, *_args):
        verbs.append(statement.split()[0])

    event.listen(Engine, "before_cursor_execute", trace)
    try:
        _fail(_args(path, digest), capsys, reason)
    finally:
        event.remove(Engine, "before_cursor_execute", trace)
    assert verbs == []
    assert _tables(path) == frozen


def test_late_fts_database_failure_rolls_back_pointer_and_projection(prepared_path, capsys):
    path, source, _ = prepared_path
    first_digest = _fingerprint(capsys)
    assert cli.main(_args(path, first_digest)) == 0
    first = json.loads(capsys.readouterr().out)["knowledge_release_id"]
    frozen = _tables(path)
    _write(source, "next version")
    next_digest = _fingerprint(capsys)
    assert first_digest != next_digest
    seen = []

    def fail_fts(connection, _cursor, statement, values, *_args):
        if statement.startswith("INSERT INTO knowledge_search_fts "):
            (in_transaction,) = connection.connection.driver_connection.execute(
                "SELECT knowledge_release_id FROM knowledge_releases WHERE is_current=1"
            ).fetchone()
            assert in_transaction != first and _current(path) == first
            seen.append(in_transaction)
            # Let the real SQLite driver fail after the new pointer/revisions/sources are written.
            return statement.replace("knowledge_search_fts", "missing_fixture_index", 1), values
        return statement, values

    event.listen(Engine, "before_cursor_execute", fail_fts, retval=True)
    try:
        _fail(_args(path, next_digest), capsys, "preparation rolled back")
    finally:
        event.remove(Engine, "before_cursor_execute", fail_fts)
    assert len(seen) == 1
    assert _current(path) == first and _tables(path) == frozen
    assert cli.main(_args(path, next_digest)) == 0
    assert _current(path) == json.loads(capsys.readouterr().out)["knowledge_release_id"] == seen[0]


def test_preparation_writes_the_same_frozen_bytes_it_fingerprinted(prepared_path, capsys):
    path, source, _ = prepared_path
    digest = _fingerprint(capsys)

    def change_later(_conn, _cursor, statement, *_args):
        if statement == "BEGIN IMMEDIATE":
            _write(source, "modified after validation")

    event.listen(Engine, "before_cursor_execute", change_later)
    try:
        assert cli.main(_args(path, digest)) == 0
    finally:
        event.remove(Engine, "before_cursor_execute", change_later)
    result = json.loads(capsys.readouterr().out)
    assert result["content_hash"] == digest
    assert _fingerprint(capsys) != digest
    with closing(sqlite3.connect(path)) as db:
        assert (
            db.execute("SELECT content FROM knowledge_entry_revisions").fetchone()[0].strip()
            == "## C001 A synthetic entry\n\nfirst."
        )
