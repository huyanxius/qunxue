"""Export and verify media replicas from one approved private offline backup.

Use Python -B and the SHA-256 from a trusted inventory of completed SQLite
Backup API artifacts. Never pass a live database, an uncheckpointed file-only
copy, or a served destination. A successful bundle contains replicas/ for one
active owner/task. It does not enable dual reads or change retained SQLite data.
"""

import hashlib
import json
import os
import signal
import sqlite3
import stat
import tempfile
from collections.abc import Iterator, Sequence
from contextlib import ExitStack, contextmanager
from pathlib import Path
from threading import current_thread, main_thread
from types import FrameType
from uuid import UUID

from qunxue_api.adapters.sqlite.material_backup_source import (
    CHUNK_BYTES,
    SHA256_HEX,
    BackupParser,
    BackupRejected,
    backup_path,
    require_table,
    sealed_material_backup,
    stream_sha256,
)
from qunxue_api.modules.research_materials import MaterialFormat, MaterialStatus

_ACTIVE = tuple(state.value for state in MaterialStatus if state != MaterialStatus.DELETED)
_VIDEO = tuple(
    fmt.canonical_media_type
    for fmt in MaterialFormat
    if fmt.is_media and fmt.canonical_media_type.startswith("video/")
)
_SCOPE = """
    SELECT 1
    FROM main.research_tasks AS t
    JOIN main.users AS u ON u.user_id = t.user_id
    WHERE u.user_id = ? AND t.task_id = ?
      AND u.status = 'active' AND u.deactivated_at IS NULL
"""
_MEDIA = f"""
    SELECT CASE WHEN typeof(m.material_id) = 'text'
                  AND length(CAST(m.material_id AS BLOB)) = 36 THEN m.material_id END,
           CASE WHEN typeof(m.size_bytes) = 'integer' THEN m.size_bytes END,
           CASE WHEN typeof(m.content_hash) = 'text'
                  AND length(CAST(m.content_hash AS BLOB)) = 64 THEN m.content_hash END,
           b.rowid,
           CASE WHEN typeof(b.size_bytes) = 'integer' THEN b.size_bytes END,
           CASE WHEN typeof(b.content_hash) = 'text'
                  AND length(CAST(b.content_hash AS BLOB)) = 64 THEN b.content_hash END,
           typeof(b.content) = 'blob'
    FROM main.research_materials AS m
    LEFT JOIN main.research_material_blobs AS b ON b.material_id = m.material_id
    WHERE m.user_id = ? AND m.task_id = ? AND m.deleted_at IS NULL
      AND m.status IN ({", ".join("?" for _ in _ACTIVE)})
      AND (substr(m.media_type, 1, 6) = 'audio/'
           OR m.media_type IN ({", ".join("?" for _ in _VIDEO)}))
"""


class _Unverified(Exception):
    """Fixed media verification reason. Do not include content or identity."""


def _uuid(value: str | None) -> UUID:
    if value is None:
        raise ValueError("UUID missing")
    identity = UUID(value)
    if str(identity) != value:
        raise ValueError("UUID is not canonical")
    return identity


def _output_path(value: str, backup: Path) -> Path:
    output = Path(value)
    try:
        if (
            output.is_absolute()
            and str(output) == value
            and output.name not in ("", ".", "..")
            and output.parent.resolve(strict=True) == output.parent
            and not output.parent.is_relative_to(backup.parent)
            and not backup.parent.is_relative_to(output.parent)
        ):
            return output
    except (OSError, RuntimeError, ValueError):
        pass
    raise BackupRejected("unsafe_output_path")


def _fd_identity(info: os.stat_result) -> tuple[int, int]:
    return info.st_dev, info.st_ino


def _open_directory(path: Path | str, *, parent: int | None = None) -> int:
    return os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)


@contextmanager
def _output_parent(output: Path) -> Iterator[int]:
    fd = _open_directory(output.parent)
    try:
        info = os.fstat(fd)
        if info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o700:
            raise BackupRejected("output_directory_not_private")
        try:
            os.stat(output.name, dir_fd=fd, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            raise BackupRejected("output_exists")
        yield fd
    finally:
        os.close(fd)


def _copy_replica(
    db: sqlite3.Connection,
    stage: Path,
    identity: UUID,
    rowid: int,
    size: int,
    expected: str,
) -> None:
    with db.blobopen("research_material_blobs", "content", rowid, readonly=True) as blob:
        if len(blob) != size:
            raise _Unverified("legacy_wrong_length")
        pending = stage / f"{identity.hex}.part"
        file_mode = os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        fd = os.open(pending, file_mode, 0o600)
        with os.fdopen(fd, "w+b") as replica:
            digest = hashlib.sha256()
            copied = 0
            while chunk := blob.read(CHUNK_BYTES):
                if replica.write(chunk) != len(chunk):
                    raise OSError("incomplete staged write")
                digest.update(chunk)
                copied += len(chunk)
            if copied != size:
                raise _Unverified("legacy_wrong_length")
            if digest.hexdigest() != expected:
                raise _Unverified("legacy_checksum_mismatch")

            replica.flush()
            replica.seek(0)
            if os.fstat(fd).st_size != size or stream_sha256(replica.read) != expected:
                raise _Unverified("staged_checksum_mismatch")
            os.fchmod(fd, 0o400)
            os.fsync(fd)
        # An interrupted write never gets a reader-compatible name. Link is
        # no-replace, and a crash before unlink still leaves a two-link file
        # which the optional reader will refuse.
        os.link(pending, stage / f"{identity.hex}.blob")
        pending.unlink()


def _export_media(
    db: sqlite3.Connection,
    stage: Path,
    owner: UUID,
    task: UUID,
) -> tuple[int, int]:
    require_table(db, "users", {"user_id", "status", "deactivated_at"}, key="user_id")
    require_table(db, "research_tasks", {"user_id", "task_id"}, key="task_id")
    require_table(db, "research_materials", {
        "material_id", "user_id", "task_id", "media_type", "status", "deleted_at",
        "size_bytes", "content_hash",
    })
    require_table(
        db, "research_material_blobs", {"material_id", "size_bytes", "content_hash", "content"},
    )
    scope = str(owner), str(task)
    if db.execute(_SCOPE, scope).fetchone() is None:
        raise BackupRejected("inactive_or_unowned_scope")
    count = byte_count = 0
    for identity, size, digest, rowid, blob_size, blob_hash, binary_content in db.execute(
        _MEDIA, (*scope, *_ACTIVE, *_VIDEO),
    ):
        try:
            material_id = _uuid(identity)
        except (TypeError, ValueError, AttributeError) as exc:
            raise _Unverified("invalid_material_identity") from exc
        if type(size) is not int or size <= 0 or not digest or not SHA256_HEX.fullmatch(digest):
            raise _Unverified("invalid_material_reference")
        if rowid is None:
            raise _Unverified("legacy_missing")
        if not binary_content or blob_size != size or blob_hash != digest:
            raise _Unverified("legacy_metadata_conflict")
        _copy_replica(db, stage, material_id, rowid, size, digest)
        count += 1
        byte_count += size
    return count, byte_count


@contextmanager
def _defer_cli_interrupts() -> Iterator[None]:
    """Delay the Python CLI's signals only while recording or removing its reservation."""
    if current_thread() is not main_thread():
        yield
        return

    interrupted = False

    def remember(_signum: int, _frame: FrameType | None) -> None:
        nonlocal interrupted
        interrupted = True

    with ExitStack() as restore:
        for signum in (signal.SIGINT, signal.SIGTERM):
            previous = signal.getsignal(signum)
            if previous in (signal.default_int_handler, _interrupt):
                restore.callback(signal.signal, signum, previous)
                signal.signal(signum, remember)
        yield
    if interrupted:
        raise KeyboardInterrupt


def _identity_at(parent_fd: int, name: str) -> tuple[int, int] | None:
    try:
        return _fd_identity(os.stat(name, dir_fd=parent_fd, follow_symlinks=False))
    except FileNotFoundError:
        return None


def _publish(stage: Path, destination: Path, parent_fd: int) -> None:
    """Reserve a new bundle without replacing an existing directory or file."""
    parent = os.fstat(parent_fd)
    if (
        destination.parent.resolve(strict=True) != destination.parent
        or _fd_identity(destination.parent.stat()) != _fd_identity(parent)
        or parent.st_uid != os.geteuid()
        or stat.S_IMODE(parent.st_mode) != 0o700
    ):
        raise BackupRejected("output_directory_changed")

    with ExitStack() as close:
        stage_fd = _open_directory(stage.name, parent=parent_fd)
        close.callback(os.close, stage_fd)
        staged = _fd_identity(os.fstat(stage_fd))
        os.fsync(stage_fd)
        owned = None
        bundle = None
        try:
            # mkdir and the identity assignment must not be split by a
            # Python signal handler. A losing mkdir never records ownership.
            with _defer_cli_interrupts():
                try:
                    os.mkdir(destination.name, 0o700, dir_fd=parent_fd)
                except FileExistsError as exc:
                    raise BackupRejected("output_exists") from exc
                owned = _identity_at(parent_fd, destination.name)
                if owned is None:
                    raise BackupRejected("output_directory_changed")
                bundle = _open_directory(destination.name, parent=parent_fd)
                close.callback(os.close, bundle)
                if _fd_identity(os.fstat(bundle)) != owned:
                    raise BackupRejected("output_directory_changed")

            # Every file has been read back and the source was re-hashed.
            # Before this rename a bundle has no reader-compatible subtree.
            os.rename(stage.name, "replicas", src_dir_fd=parent_fd, dst_dir_fd=bundle)
            os.fsync(bundle)
            os.fsync(parent_fd)
        except BaseException:
            with _defer_cli_interrupts():
                if owned is not None and _identity_at(parent_fd, destination.name) == owned:
                    if bundle is not None and _identity_at(bundle, "replicas") == staged:
                        os.rename("replicas", stage.name, src_dir_fd=bundle, dst_dir_fd=parent_fd)
                    os.rmdir(destination.name, dir_fd=parent_fd)
            raise


def _run(backup: Path, expected: str, output: Path, owner: UUID, task: UUID) -> tuple[int, int]:
    with ExitStack() as cleanup, _output_parent(output) as parent:
        with sealed_material_backup(backup, expected) as db:
            with _defer_cli_interrupts():
                stage = Path(cleanup.enter_context(tempfile.TemporaryDirectory(
                    dir=output.parent, prefix=".material-replicas-",
                )))
            count, byte_count = _export_media(db, stage, owner, task)
        if count:
            _publish(stage, output, parent)
        return count, byte_count


def _report(status: str, replicas: int = 0, byte_count: int = 0, **extra: str) -> None:
    print(json.dumps({
        "status": status, "replicas": replicas, "bytes": byte_count, **extra,
    }, sort_keys=True))


def main(argv: Sequence[str] | None = None) -> int:
    parser = BackupParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--backup", required=True, help="Explicit sealed offline SQLite copy.")
    parser.add_argument(
        "--expected-file-sha256", required=True, help="From the trusted backup inventory.",
    )
    parser.add_argument("--user-id", required=True, help="Canonical UUID of the active owner.")
    parser.add_argument("--task-id", required=True, help="Canonical UUID of the owner's task.")
    parser.add_argument("--output", required=True, help="New bundle in a separate private parent.")
    try:
        args = parser.parse_args(argv)
        if not SHA256_HEX.fullmatch(args.expected_file_sha256):
            raise BackupRejected("invalid_backup_digest")
        try:
            owner, task = _uuid(args.user_id), _uuid(args.task_id)
        except ValueError as exc:
            raise BackupRejected("invalid_scope") from exc
        if os.name != "posix" or not all(hasattr(os, x) for x in ("O_NOFOLLOW", "O_DIRECTORY")):
            raise BackupRejected("unsupported_platform")
        backup = backup_path(args.backup)
        output = _output_path(args.output, backup)
        replicas, byte_count = _run(backup, args.expected_file_sha256, output, owner, task)
    except _Unverified as error:
        _report("unverified", reason=str(error))
        return 1
    except BackupRejected as error:
        _report("rejected", reason=str(error))
        return 2
    except KeyboardInterrupt:
        _report("interrupted")
        return 130
    except (OSError, ValueError, sqlite3.Error):
        _report("rejected", reason="offline_io_failed")
        return 2

    _report("verified" if replicas else "empty", replicas, byte_count)
    return 0


def _interrupt(_signum: int, _frame: FrameType | None) -> None:
    raise KeyboardInterrupt


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, _interrupt)
    raise SystemExit(main())
