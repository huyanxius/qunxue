"""Run the offline exporter against synthetic backups and real migrated uploads."""

import hashlib
import json
import os
import selectors
import signal
import sqlite3
import stat
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from shutil import copyfile
from uuid import UUID, uuid4

import pytest
from test_verify_material_backup_cli import _archive, _upload_wav

from qunxue_api.adapters.sqlite import export_material_replicas as cli

_OWNER = UUID(int=1)
_TASK = UUID(int=2)
_ALT_OWNER = UUID(int=3)
_ALT_TASK = UUID(int=4)
_KEEP = UUID(int=5)
_PAYLOAD = (b"\x34\x96\x11\x00" * 40_000) + b"tail"


def _hash(content):
    return hashlib.sha256(content).hexdigest()


def _location(tmp_path):
    source = tmp_path / "private source"
    output = tmp_path / "private output"
    source.mkdir(mode=0o700)
    output.mkdir(mode=0o700)
    return source / "checked # 离线.sqlite", output / "bundle"


def _arguments(pinned, output, owner=_OWNER, task=_TASK):
    return [*pinned, "--output", str(output), "--user-id", str(owner), "--task-id", str(task)]


def _execute(command):
    result = subprocess.run(
        [sys.executable, "-B", "-m", cli.__name__, *command],
        check=False, capture_output=True, text=True,
        env={**os.environ, "QUNXUE_DATABASE_URL": "sqlite:////must-not-be-opened.db"},
    )
    assert not result.stderr
    return result.returncode, json.loads(result.stdout)


def _run(capsys, command, expected):
    assert cli.main(command) == expected
    out, err = capsys.readouterr()
    assert not err
    return json.loads(out)


def _fixture_table(db):
    # Disposable offline schema. The API test below separately uses Alembic's real schema.
    db.executescript("""
      CREATE TABLE users (
          user_id TEXT PRIMARY KEY, status TEXT NOT NULL, deactivated_at TEXT
      );
      CREATE TABLE research_tasks (task_id TEXT PRIMARY KEY, user_id TEXT);
      CREATE TABLE research_materials (
          material_id TEXT PRIMARY KEY, user_id TEXT, task_id TEXT, status TEXT,
          deleted_at TEXT, media_type TEXT, size_bytes INTEGER, content_hash TEXT
      );
      CREATE TABLE research_material_blobs (
          material_id TEXT PRIMARY KEY, size_bytes INTEGER, content_hash TEXT, content BLOB
      );
    """)
    db.executemany("INSERT INTO users VALUES (?, 'active', NULL)", [
        (str(_OWNER),), (str(_ALT_OWNER),),
    ])
    db.executemany("INSERT INTO research_tasks VALUES (?, ?)", [
        (str(_TASK), str(_OWNER)), (str(_ALT_TASK), str(_ALT_OWNER)),
    ])


def _add(db, identity, payload=_PAYLOAD, *, owner=_OWNER, task=_TASK, kind="audio/x-wav",
         status="ready", deleted_at=None):
    fields = str(identity), len(payload), _hash(payload)
    db.execute(
        "INSERT INTO research_materials VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (fields[0], str(owner), str(task), status, deleted_at, kind, *fields[1:]),
    )
    db.execute("INSERT INTO research_material_blobs VALUES (?, ?, ?, ?)", (*fields, payload))


def _synthetic(tmp_path, prepare):
    source, output = _location(tmp_path)
    live = tmp_path / "fixture.sqlite"
    with closing(sqlite3.connect(live)) as db, db:
        _fixture_table(db)
        prepare(db)
    return source, output, _archive(live, source)


def test_real_migrated_upload_and_legacy_range_cli_round_trip(plain_client, tmp_path):
    source, output = _location(tmp_path)
    live = tmp_path / "test.db"
    owner, task, endpoint, payload = _upload_wav(plain_client)
    media_id = UUID(endpoint.split("/")[-2])
    route = endpoint.rsplit("/", 2)[0]
    document = plain_client.post(
        route, headers={"Idempotency-Key": str(uuid4())}, data={"defer_processing": "true"},
        files={"file": ("synthetic.txt", b"Offline fixture document.", "text/plain")},
    )
    assert document.status_code == 201
    pinned = _archive(live, source)
    before = source.stat(), source.read_bytes()
    result = _execute(_arguments(pinned, output, owner, task))
    assert result == (0, {"status": "verified", "replicas": 1, "bytes": len(payload)})
    directory = output / "replicas"
    (replica,) = directory.iterdir()
    assert replica.name == f"{media_id.hex}.blob"
    assert replica.read_bytes() == payload
    assert [stat.S_IMODE(p.stat().st_mode) for p in (output, directory, replica)] == [
        0o700, 0o700, 0o400,
    ]
    assert source.read_bytes() == before[1]
    assert (source.stat().st_mtime_ns, source.stat().st_ctime_ns) == (
        before[0].st_mtime_ns, before[0].st_ctime_ns,
    )
    assert list(source.parent.iterdir()) == [source]
    assert list(output.parent.iterdir()) == [output]

    for value, status, body in (
        (None, 200, payload),
        ("bytes=65511-65599", 206, payload[65511:65600]),
        ("bytes=-128", 206, payload[-128:]),
        ("bytes=invalid", 416, b""),
    ):
        response = plain_client.get(endpoint, headers={"Range": value} if value else {})
        assert (response.status_code, response.content) == (status, body)


def test_export_scope_excludes_tombstones_other_owners_and_unsupported_media(tmp_path, capsys):
    video = UUID(int=6)

    def arrange(db):
        _add(db, _KEEP)
        _add(db, video, b"synthetic video", kind="video/webm", status="uploaded")
        _add(db, UUID(int=10), status="deleted")
        _add(db, UUID(int=11), deleted_at="2026-12-01")
        _add(db, UUID(int=12), kind="text/plain")
        _add(db, UUID(int=13), kind="video/avi")
        _add(db, UUID(int=14), owner=_ALT_OWNER, task=_ALT_TASK)
        _add(db, UUID(int=15), owner=_ALT_OWNER)
        _add(db, UUID(int=16), task=_ALT_TASK)

    _, output, pinned = _synthetic(tmp_path, arrange)
    result = _run(capsys, _arguments(pinned, output), 0)
    assert result == {"status": "verified", "replicas": 2, "bytes": len(_PAYLOAD) + 15}
    assert {p.name for p in (output / "replicas").iterdir()} == {
        f"{_KEEP.hex}.blob", f"{video.hex}.blob",
    }
    denied = output.with_name("denied")
    assert _run(capsys, _arguments(pinned, denied, task=_ALT_TASK), 2)["reason"] == (
        "inactive_or_unowned_scope"
    )
    assert not denied.exists()
    assert list(output.parent.iterdir()) == [output]


@pytest.mark.parametrize("status", ["disabled", "deactivated"])
def test_inactive_owner_is_not_exportable(tmp_path, capsys, status):
    def arrange(db):
        _add(db, _KEEP)
        db.execute("UPDATE users SET status=? WHERE user_id=?", (status, str(_OWNER)))

    _, output, pinned = _synthetic(tmp_path, arrange)
    assert _run(capsys, _arguments(pinned, output), 2)["reason"] == "inactive_or_unowned_scope"
    assert not list(output.parent.iterdir())


def test_empty_scope_does_not_create_a_bundle(tmp_path, capsys):
    _, output, pinned = _synthetic(tmp_path, lambda db: _add(db, _KEEP, kind="text/plain"))
    assert _run(capsys, _arguments(pinned, output), 0) == {
        "status": "empty", "replicas": 0, "bytes": 0,
    }
    assert not list(output.parent.iterdir())


@pytest.mark.parametrize(("fault", "reason"), [
    ("checksum", "legacy_checksum_mismatch"),
    ("length", "legacy_wrong_length"),
    ("metadata", "legacy_metadata_conflict"),
    ("missing", "legacy_missing"),
    ("identity", "invalid_material_identity"),
    ("reference", "invalid_material_reference"),
])
def test_corrupt_active_media_never_publishes_a_partial_scope(tmp_path, capsys, fault, reason):
    corrupt = "non-canonical" if fault == "identity" else str(UUID(int=7))

    def arrange(db):
        _add(db, _KEEP)
        _add(db, corrupt)
        match fault:
            case "checksum":
                db.execute("UPDATE research_material_blobs SET content=? WHERE material_id=?",
                           (b"!" + _PAYLOAD[1:], corrupt))
            case "length":
                db.execute("UPDATE research_material_blobs SET content=? WHERE material_id=?",
                           (_PAYLOAD[:-1], corrupt))
            case "metadata":
                db.execute("UPDATE research_material_blobs SET content_hash=? WHERE material_id=?",
                           ("0" * 64, corrupt))
            case "missing":
                db.execute("DELETE FROM research_material_blobs WHERE material_id=?", (corrupt,))
            case "reference":
                db.execute("UPDATE research_materials SET size_bytes=NULL WHERE material_id=?",
                           (corrupt,))

    source, output, pinned = _synthetic(tmp_path, arrange)
    assert _run(capsys, _arguments(pinned, output), 1) == {
        "status": "unverified", "reason": reason, "replicas": 0, "bytes": 0,
    }
    assert not list(output.parent.iterdir())
    assert _hash(source.read_bytes()) == pinned[-1]


@pytest.mark.parametrize("disruption", ["interruption", "staged_corruption", "source_changed"])
def test_disruption_after_staged_bytes_removes_the_entire_candidate(
    tmp_path, capsys, monkeypatch, disruption,
):
    source, output, pinned = _synthetic(tmp_path, lambda db: _add(db, _KEEP))
    original = cli._copy_replica
    if disruption == "staged_corruption":
        def broken_readback(read):
            assert read(cli.CHUNK_BYTES) == _PAYLOAD[:cli.CHUNK_BYTES]
            return "0" * 64

        monkeypatch.setattr(cli, "stream_sha256", broken_readback)
        code, status, reason = 1, "unverified", "staged_checksum_mismatch"
    else:
        def disrupted(*args):
            original(*args)
            assert (args[1] / f"{_KEEP.hex}.blob").read_bytes() == _PAYLOAD
            if disruption == "interruption":
                raise KeyboardInterrupt
            # Idle test fixture only, not a live DB. A new inode with the same
            # bytes must still fail the second source-binding check.
            replacement = source.with_suffix(".replacement")
            copyfile(source, replacement)
            replacement.chmod(0o400)
            replacement.replace(source)

        monkeypatch.setattr(cli, "_copy_replica", disrupted)
        code, status, reason = (
            (130, "interrupted", None) if disruption == "interruption"
            else (2, "rejected", "backup_changed")
        )
    result = _run(capsys, _arguments(pinned, output), code)
    assert (result["status"], result.get("reason"), result["replicas"]) == (status, reason, 0)
    assert not list(output.parent.iterdir())


def test_real_sigterm_cleans_staged_bytes(tmp_path):
    _, output, pinned = _synthetic(tmp_path, lambda db: _add(db, _KEEP))
    # Use the actual CLI's signal handler and stop after a known partial boundary.
    command = """
import signal
import sys
from qunxue_api.adapters.sqlite import export_material_replicas as cli
def pause_before_readback(read):
    print("staged", flush=True)
    signal.pause()
    return original(read)
original = cli.stream_sha256
cli.stream_sha256 = pause_before_readback
signal.signal(signal.SIGTERM, cli._interrupt)
raise SystemExit(cli.main(sys.argv[1:]))
"""
    with subprocess.Popen(
        [sys.executable, "-B", "-c", command, *_arguments(pinned, output)],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    ) as process:
        try:
            assert process.stdout is not None
            with selectors.DefaultSelector() as ready:
                ready.register(process.stdout, selectors.EVENT_READ)
                assert ready.select(timeout=10), "synthetic child never staged an object"
            assert process.stdout.readline().strip() == "staged"
            assert not output.exists()
            (stage,) = output.parent.iterdir()
            (incomplete,) = stage.iterdir()
            assert incomplete.name == f"{_KEEP.hex}.part"
            process.send_signal(signal.SIGTERM)
            stdout, stderr = process.communicate(timeout=4)
        finally:
            if process.poll() is None:
                process.kill()
    assert not stderr and process.returncode == 130
    assert json.loads(stdout) == {"status": "interrupted", "replicas": 0, "bytes": 0}
    assert not list(output.parent.iterdir())


@pytest.mark.parametrize("problem", ["writable", "sidecar", "digest", "same_parent", "public"])
def test_rejects_non_offline_input_without_creating_a_stage(tmp_path, capsys, problem):
    backup, output, pinned = _synthetic(tmp_path, lambda db: _add(db, _KEEP))
    if problem == "writable":
        backup.chmod(0o600)
    elif problem == "sidecar":
        backup.with_name(backup.name + "-wal").write_bytes(b"fixture sidecar")
    elif problem == "digest":
        pinned[-1] = "f" * 64
    elif problem == "same_parent":
        output = backup.with_name("bundle")
    else:
        output.parent.chmod(0o755)

    before = sorted(output.parent.iterdir())
    result = _run(capsys, _arguments(pinned, output), 2)
    assert result["status"] == "rejected"
    assert set(result) == {"status", "reason", "replicas", "bytes"}
    assert str(backup) not in json.dumps(result)
    assert sorted(output.parent.iterdir()) == before


@pytest.mark.parametrize("existing", ["file", "directory"])
def test_existing_output_remains_untouched(tmp_path, capsys, existing):
    _, output, pinned = _synthetic(tmp_path, lambda db: _add(db, _KEEP))
    if existing == "directory":
        output.mkdir(mode=0o700)
    else:
        output.write_bytes(b"existing file")
    before = output.stat()
    assert _run(capsys, _arguments(pinned, output), 2)["reason"] == "output_exists"
    assert output.stat().st_ino == before.st_ino
    if existing == "directory":
        assert not list(output.iterdir())
    else:
        assert output.read_bytes() == b"existing file"
    assert list(output.parent.iterdir()) == [output]


@pytest.mark.parametrize("event", [
    "sigint", "sigterm", "stage-sigterm", "winner", "bundle-open-io", "bundle-fsync-io",
])
def test_interruption_at_bundle_reservation_does_not_leave_or_remove_an_output(tmp_path, event):
    _, output, pinned = _synthetic(tmp_path, lambda db: _add(db, _KEEP))
    command = """
import errno
import os
import signal
import sys
from pathlib import Path
from qunxue_api.adapters.sqlite import export_material_replicas as cli

event, target, *args = sys.argv[1:]
mkdir, open_directory, fsync = os.mkdir, cli._open_directory, os.fsync
bundle_fd = None

def at_reservation(path, mode=0o777, *, dir_fd=None):
    mkdir(path, mode, dir_fd=dir_fd)
    is_stage = Path(path).name.startswith(".material-replicas-") and dir_fd is None
    if is_stage and event == "stage-sigterm":
        os.kill(os.getpid(), signal.SIGTERM)
    if path == target and dir_fd is not None and event in {"sigint", "sigterm", "winner"}:
        signum = signal.SIGINT if event == "sigint" else signal.SIGTERM
        os.kill(os.getpid(), signum)
        if event == "winner":
            # Model the losing mkdir interleaving after another process reserved
            # the same name. Its empty output must not be removed by this CLI.
            mkdir(path, mode, dir_fd=dir_fd)

def open_after_reservation(path, *, parent=None):
    global bundle_fd
    is_bundle = path == target and parent is not None
    if is_bundle and event == "bundle-open-io":
        raise OSError(errno.EIO, "injected local directory failure")
    result = open_directory(path, parent=parent)
    if is_bundle:
        bundle_fd = result
    return result

def sync_after_rename(fd):
    if event == "bundle-fsync-io" and fd == bundle_fd:
        assert os.stat("replicas", dir_fd=fd)
        raise OSError(errno.EIO, "injected directory sync failure")
    fsync(fd)

os.mkdir, cli._open_directory, os.fsync = at_reservation, open_after_reservation, sync_after_rename
signal.signal(signal.SIGTERM, cli._interrupt)
raise SystemExit(cli.main(args))
"""
    result = subprocess.run(
        [sys.executable, "-B", "-c", command, event, output.name, *_arguments(pinned, output)],
        check=False, capture_output=True, text=True, timeout=10,
    )
    assert not result.stderr
    report = json.loads(result.stdout)
    if event == "winner":
        assert list(output.parent.iterdir()) == [output] and list(output.iterdir()) == []
        assert (result.returncode, report.get("reason")) == (2, "output_exists")
    else:
        if event in {"bundle-open-io", "bundle-fsync-io"}:
            assert (result.returncode, report["reason"]) == (2, "offline_io_failed")
        else:
            assert result.returncode == 130 and report["status"] == "interrupted"
        assert not list(output.parent.iterdir())
        assert _execute(_arguments(pinned, output)) == (
            0, {"status": "verified", "replicas": 1, "bytes": len(_PAYLOAD)},
        )


def test_two_commands_cannot_replace_the_same_bundle(tmp_path):
    _, output, pinned = _synthetic(tmp_path, lambda db: _add(db, _KEEP))
    args = _arguments(pinned, output)
    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = sorted(pool.map(_execute, [args, args]))
    assert outcomes[0] == (0, {"status": "verified", "replicas": 1, "bytes": len(_PAYLOAD)})
    assert outcomes[1][0] == 2 and outcomes[1][1]["reason"] == "output_exists"
    (replica,) = (output / "replicas").iterdir()
    assert replica.read_bytes() == _PAYLOAD
    assert list(output.parent.iterdir()) == [output]
