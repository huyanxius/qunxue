"""The offline checker reads the real schema, including ordinary upload bytes."""

import hashlib
import json
import sqlite3
import subprocess
import sys
import wave
from contextlib import closing
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from shutil import copyfile
from uuid import UUID, uuid4

import pytest
from sqlalchemy.orm import Session

from qunxue_api.adapters.sqlite import verify_material_backup as cli
from qunxue_api.adapters.sqlite.research_material_repository import (
    SqliteResearchMaterialRepository,
)


def _digest(data):
    return hashlib.sha256(data).hexdigest()


def _sealed_directory(tmp_path):
    result = tmp_path / "sealed-snapshot"
    result.mkdir(mode=0o700)
    return result


def _archive(source, target):
    with (
        closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as src,
        closing(sqlite3.connect(target)) as dst,
    ):
        src.backup(dst)
    target.chmod(0o400)
    return _args(target)


def _args(path, digest=None):
    return [
        "--backup", str(path),
        "--expected-file-sha256", digest if digest is not None else _digest(path.read_bytes()),
    ]


def _run(capsys, args, code):
    assert cli.main(args) == code
    stdout, stderr = capsys.readouterr()
    assert not stderr
    return json.loads(stdout)


def _material_tables(db):
    # Older import shape intentionally permits NULL expected metadata.
    db.executescript("""
        CREATE TABLE research_materials (
            material_id TEXT PRIMARY KEY, user_id TEXT, task_id TEXT,
            status TEXT, deleted_at TEXT, size_bytes INTEGER, content_hash TEXT
        );
        CREATE TABLE research_material_blobs (
            material_id TEXT PRIMARY KEY REFERENCES research_materials,
            size_bytes INTEGER, content_hash TEXT, content BLOB
        );
    """)


def _fixture_row(db, key, payload, *, expected_hash=None, authority=None, status="ready"):
    content_hash = _digest(payload)
    db.execute(
        "INSERT INTO research_materials VALUES (?, 'owner', 'task', ?, NULL, ?, ?)",
        (key, status, len(payload), expected_hash if expected_hash is not None else content_hash),
    )
    db.execute(
        "INSERT INTO research_material_blobs VALUES (?, ?, ?, ?)",
        (key, len(payload), authority if authority is not None else content_hash, payload),
    )


def _upload_wav(client):
    def headers():
        return {"Idempotency-Key": str(uuid4())}

    registration = client.post(
        "/api/session/register", headers=headers(),
        json={"email": "offline-fixture@example.invalid", "password": "passphrase-for-tests"},
    )
    assert registration.status_code == 201
    task = client.post(
        "/api/research-tasks", headers=headers(), json={"entry_type": "direct_input"},
    )
    assert task.status_code == 201
    audio = BytesIO()
    with wave.open(audio, "wb") as builder:
        builder.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        builder.writeframes((b"\x01\x02") * 70003)

    user_id = UUID(registration.json()["user"]["user_id"])
    task_id = UUID(task.json()["task_id"])
    data = audio.getvalue()
    route = f"/api/research-tasks/{task_id}/materials"
    upload = client.post(
        route, headers=headers(), data={"defer_processing": "true"},
        files={"file": ("synthetic.wav", data, "audio/wav")},
    )
    assert upload.status_code == 201
    return user_id, task_id, route + "/" + upload.json()["material_id"] + "/content", data


def test_exact_migrated_backup_with_zero_one_and_100_materials(
    tmp_path, plain_client, capsys, monkeypatch,
):
    source = tmp_path / "test.db"
    bundle = _sealed_directory(tmp_path)
    assert _run(capsys, _archive(source, bundle / "empty.sqlite"), 0)["active_materials"] == 0

    user_id, task_id, endpoint, data = _upload_wav(plain_client)
    one = _archive(source, bundle / "one # 离线.sqlite")
    assert _run(capsys, one, 0)["verified"] == 1

    # The unchanged SQLite repository still writes inline bytes for old and new files.
    with Session(plain_client.app.state.database.engine) as session:
        materials = SqliteResearchMaterialRepository(session)
        materials.create(
            user_id=user_id, task_id=task_id, idempotency_key="older-media",
            filename="previous-audio.wav", media_type="audio/wav",
            content=data, now=datetime(2026, 8, 30, tzinfo=UTC),
        )
        for i in range(98):
            materials.create(
                user_id=user_id, task_id=task_id, idempotency_key=f"old-{i}",
                filename=f"synthetic-{i}.txt", media_type="text/plain",
                content=f"Synthetic sample {i}.".encode(), now=datetime.now(UTC),
            )
        session.commit()

    target = bundle / "100.sqlite"
    many = _archive(source, target)
    pre_sha = _digest(target.read_bytes())
    pre_info = target.stat()
    before_names = sorted(item.name for item in bundle.iterdir())
    sql = []
    reads = []
    sql_file_uris = []
    original_connect = sqlite3.connect

    class TracedConnection(sqlite3.Connection):
        def blobopen(self, table, column, row, /, *, readonly=False, name="main"):
            assert (table, column, readonly, name) == (
                "research_material_blobs", "content", True, "main",
            )
            return super().blobopen(table, column, row, readonly=readonly, name=name)

    def trace_connect(filename, **kwargs):
        sql_file_uris.append(filename)
        db = original_connect(filename, **kwargs, factory=TracedConnection)
        db.set_trace_callback(sql.append)
        return db

    original_hash = cli._hash_stream

    def record_reads(read):
        def read_and_count(size):
            chunk = read(size)
            reads.append((size, len(chunk)))
            return chunk

        return original_hash(read_and_count)

    with monkeypatch.context() as tracer:
        # A runtime DB or .env supplied via environment is deliberately ignored.
        tracer.setenv("QUNXUE_DATABASE_URL", "sqlite:////must-not-be-accessed.db")
        tracer.setattr(sqlite3, "connect", trace_connect)
        tracer.setattr(cli, "_hash_stream", record_reads)
        result = _run(capsys, many, 0)
        assert result["active_materials"] == result["verified"] == 100
        assert _run(capsys, many, 0) == result

    assert sql_file_uris == [target.as_uri() + "?mode=ro&immutable=1"] * 2
    selects = [item.strip() for item in sql if item.lstrip().startswith("SELECT")]
    assert selects.count(cli._MATERIALS.strip()) == 2
    # SQLite may internally read FTS5 config while loading the migration schema.
    assert set(selects) <= {
        cli._MATERIALS.strip(),
        "SELECT k, v FROM 'main'.'research_material_search_config'",
        "SELECT k, v FROM 'main'.'knowledge_search_fts_config'",
    }
    assert {item.strip().split()[0] for item in sql} == {"PRAGMA", "SELECT"}
    assert any(item == "PRAGMA query_only=ON" for item in sql)
    assert max(size for size, _ in reads) == max(size for _, size in reads) == 65_536
    assert _digest(target.read_bytes()) == pre_sha
    assert (target.stat().st_mtime_ns, target.stat().st_ctime_ns) == (
        pre_info.st_mtime_ns, pre_info.st_ctime_ns,
    )
    assert sorted(item.name for item in bundle.iterdir()) == before_names
    for range_value, status, expected in [
        (None, 200, data),
        ("bytes=64-1087", 206, data[64:1088]),
        ("bytes=invalid", 416, b""),
    ]:
        response = plain_client.get(endpoint, headers={"Range": range_value} if range_value else {})
        assert (response.status_code, response.content) == (status, expected)


def test_structurally_valid_backup_can_still_hide_missing_material_bytes(
    tmp_path, plain_client, capsys,
):
    source = tmp_path / "test.db"
    _, _, endpoint, _ = _upload_wav(plain_client)
    material = endpoint.split("/")[-2]
    # Synthetic restore control: delete only the child before backing up;
    # neither integrity_check nor FK validation expects a child for this parent.
    with closing(sqlite3.connect(source)) as db:
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("DELETE FROM research_material_blobs WHERE material_id=?", (material,))
        db.commit()
        assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
        assert db.execute("SELECT count(*) FROM research_materials").fetchone() == (1,)

    assert plain_client.get(endpoint).status_code == 404
    args = _archive(source, _sealed_directory(tmp_path) / "lost-child.sqlite")
    result = _run(capsys, args, 1)
    assert result["status"] == "unverified"
    assert result["active_materials"] == result["missing"] == 1
    assert result["verified"] == 0
    assert material not in json.dumps(result)


def test_malformed_authority_conflicts_and_corruption_are_distinct(tmp_path, capsys):
    directory = _sealed_directory(tmp_path)
    path = directory / "synthetic.sqlite"

    with closing(sqlite3.connect(path)) as db:
        _material_tables(db)
        _fixture_row(db, "verified", b"sample")
        _fixture_row(db, "mismatched", b"sample")
        _fixture_row(db, "too-short", b"sample")
        _fixture_row(db, "hash-conflict", b"sample", authority=_digest(b"other"))
        _fixture_row(db, "bad-expected", b"sample", expected_hash="not-sha256")
        _fixture_row(db, "null-expected", b"sample")
        _fixture_row(db, "null-size", b"sample")
        _fixture_row(db, "unknown-state", b"sample", status="external-unknown")
        _fixture_row(db, "discarded", b"do not verify", status="deleted")
        db.execute(
            "UPDATE research_material_blobs SET content=? WHERE material_id='mismatched'",
            (b"SAMPLE",),
        )
        db.execute(
            "UPDATE research_material_blobs SET content=? WHERE material_id='too-short'",
            (b"sample"[:-1],),
        )
        db.execute(
            "UPDATE research_materials SET content_hash=NULL WHERE material_id='null-expected'"
        )
        db.execute("UPDATE research_materials SET size_bytes=NULL WHERE material_id='null-size'")
        db.execute("DELETE FROM research_material_blobs WHERE material_id='discarded'")
        db.commit()

    path.chmod(0o400)
    result = _run(capsys, _args(path), 1)
    assert result == {
        "status": "unverified", "active_materials": 8, "verified": 1, "missing": 0,
        "unknown_reference": 4, "metadata_conflict": 1, "wrong_length": 1,
        "content_mismatch": 1,
    }
    assert "sample" not in json.dumps(result)
    assert "synthetic.sqlite" not in json.dumps(result)


def test_only_frozen_backup_api_output_includes_a_current_wal_row(tmp_path, capsys):
    directory = _sealed_directory(tmp_path)
    source = tmp_path / "synthetic-wal-source.sqlite"
    detached = directory / "unproven-file-only-copy.sqlite"
    target = directory / "completed-backup-api.sqlite"
    with closing(sqlite3.connect(source)) as db:
        assert db.execute("PRAGMA journal_mode=WAL").fetchone() == ("wal",)
        db.execute("PRAGMA wal_autocheckpoint=0")
        _material_tables(db)
        db.commit()
        # Establish a valid main file while leaving the next change solely in WAL.
        db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        _fixture_row(db, "last-wal-row", b"fixture")
        db.commit()
        assert source.with_name(source.name + "-wal").stat().st_size > 0
        copyfile(source, detached)
        detached.chmod(0o400)
        completed = _archive(source, target)
        assert _run(capsys, _args(detached, completed[-1]), 2) == {
            "status": "rejected", "reason": "backup_digest_mismatch",
        }
        assert _run(capsys, completed, 0)["verified"] == 1


@pytest.mark.parametrize("case", [
    "wrong-hash", "writable", "hardlink", "symlink", "aliased-parent", "public-dir",
    "relative", "wal", "shm", "journal-symlink", "directory", "unsupported", "view", "rowid-shadow",
])
def test_rejects_unsafe_or_unsupported_inputs(case, tmp_path, capsys):
    directory = _sealed_directory(tmp_path)
    path = directory / "sensitive-test-name.sqlite"
    with closing(sqlite3.connect(path)) as db:
        if case == "unsupported":
            db.execute("CREATE TABLE unrelated (id INTEGER PRIMARY KEY)")
        elif case == "view":
            db.execute("CREATE VIEW research_materials AS SELECT 1 AS material_id")
        elif case == "rowid-shadow":
            _material_tables(db)
            db.execute("ALTER TABLE research_material_blobs ADD COLUMN rowid INTEGER")
        else:
            _material_tables(db)
        db.commit()
    path.chmod(0o400)

    digest = _digest(path.read_bytes())
    if case == "wrong-hash":
        digest = "f" * 64
    elif case == "writable":
        path.chmod(0o600)
    elif case == "hardlink":
        path.with_name("hardlink.sqlite").hardlink_to(path)
    elif case == "symlink":
        alias = path.with_name("symlink.sqlite")
        alias.symlink_to(path)
        path = alias
    elif case == "aliased-parent":
        alias = tmp_path / "symlink-dir"
        alias.symlink_to(directory, target_is_directory=True)
        path = alias / path.name
    elif case == "public-dir":
        directory.chmod(0o755)
    elif case == "relative":
        path = Path(path.name)
    elif case == "directory":
        path = directory
    elif case in ("wal", "shm"):
        path.with_name(f"{path.name}-{case}").write_text("")
    elif case == "journal-symlink":
        path.with_name(path.name + "-journal").symlink_to(path.with_name("missing"))

    got = _run(capsys, _args(path, digest), 2)
    assert got["status"] == "rejected"
    assert set(got) == {"status", "reason"}
    assert "sensitive-test-name" not in json.dumps(got)
    assert digest not in json.dumps(got)


def test_identical_bytes_replacement_during_verification_never_reports_success(
    tmp_path, capsys, monkeypatch,
):
    directory = _sealed_directory(tmp_path)
    path = directory / "snapshot.sqlite"
    with closing(sqlite3.connect(path)) as db:
        _material_tables(db)
        db.commit()
    path.chmod(0o400)
    original = cli._count_materials

    def replace_path(db):
        result = original(db)
        replacement = path.with_name("same-bytes.sqlite")
        copyfile(path, replacement)
        replacement.chmod(0o400)
        replacement.replace(path)
        return result

    monkeypatch.setattr(cli, "_count_materials", replace_path)
    got = _run(capsys, _args(path), 2)
    assert got == {"status": "rejected", "reason": "backup_changed"}


def test_executable_cli_rejects_bad_invocation_without_echoing_sensitive_arguments():
    result = subprocess.run(
        [sys.executable, "-B", "-m", cli.__name__, "--unrecognized", "sensitive-argument-value"],
        check=False, capture_output=True, text=True,
    )
    assert result.returncode == 2
    assert not result.stderr
    assert json.loads(result.stdout) == {"status": "rejected", "reason": "invalid_arguments"}


def test_executable_cli_verifies_a_known_detached_backup(tmp_path):
    directory = _sealed_directory(tmp_path)
    path = directory / "snapshot.sqlite"
    with closing(sqlite3.connect(path)) as db:
        _material_tables(db)
        _fixture_row(db, "one", b"offline fixture")
        db.commit()
    path.chmod(0o400)
    result = subprocess.run(
        [sys.executable, "-B", "-m", cli.__name__, *_args(path)],
        check=False, capture_output=True, text=True,
    )
    assert result.returncode == 0
    assert not result.stderr
    assert json.loads(result.stdout)["verified"] == 1
