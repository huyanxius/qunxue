"""Bind offline material work to one operator-approved immutable SQLite artifact."""

import argparse
import hashlib
import os
import re
import sqlite3
import stat
from collections.abc import Callable, Iterator
from contextlib import ExitStack, closing, contextmanager
from pathlib import Path

CHUNK_BYTES = 64 * 1024
SHA256_HEX = re.compile(r"[0-9a-f]{64}")
_SIDECARS = ("-wal", "-shm", "-journal")


class BackupRejected(Exception):
    """A fixed rejection reason, never a raw path, argument or DB error."""


class BackupParser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        raise BackupRejected("invalid_arguments")


def backup_path(value: str) -> Path:
    path = Path(value)
    try:
        if path.is_absolute() and str(path) == value and path.resolve(strict=True) == path:
            return path
    except (OSError, RuntimeError, ValueError):
        pass
    raise BackupRejected("unsafe_backup_path")


def _stamp(info: os.stat_result) -> tuple[int, ...]:
    return (
        info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_nlink,
        info.st_size, info.st_mtime_ns, info.st_ctime_ns,
    )


def _check_binding(
    path: Path,
    directory_fd: int,
    file_fd: int,
    directory_stamp: tuple[int, ...],
    file_stamp: tuple[int, ...],
) -> None:
    if (
        backup_path(str(path)) != path
        or _stamp(path.parent.lstat()) != directory_stamp
        or _stamp(os.fstat(directory_fd)) != directory_stamp
        or _stamp(os.stat(path.name, dir_fd=directory_fd, follow_symlinks=False)) != file_stamp
        or _stamp(os.fstat(file_fd)) != file_stamp
    ):
        raise BackupRejected("backup_changed")
    for suffix in _SIDECARS:
        try:
            os.stat(path.name + suffix, dir_fd=directory_fd, follow_symlinks=False)
        except FileNotFoundError:
            continue
        raise BackupRejected("sqlite_sidecar_present")


def stream_sha256(read: Callable[[int], bytes]) -> str:
    digest = hashlib.sha256()
    while chunk := read(CHUNK_BYTES):
        digest.update(chunk)
    return digest.hexdigest()


def require_table(
    database: sqlite3.Connection,
    name: str,
    required: set[str],
    *,
    key: str = "material_id",
) -> None:
    # Fixed schema names, never interpolated from arguments or the on-disk data.
    tables = database.execute(f"PRAGMA main.table_list('{name}')").fetchall()
    if len(tables) != 1 or tables[0][:3] != ("main", name, "table") or tables[0][4]:
        raise BackupRejected("unsupported_material_schema")
    fields = database.execute(f"PRAGMA main.table_xinfo('{name}')").fetchall()
    normal_columns = {field[1] for field in fields if not field[6]}
    primary_key = [field[1] for field in fields if field[5]]
    if (
        not required <= normal_columns
        or primary_key != [key]
        or any(field[1].lower() == "rowid" for field in fields)
    ):
        raise BackupRejected("unsupported_material_schema")


@contextmanager
def sealed_material_backup(
    path: Path,
    expected: str,
    *,
    hash_stream: Callable[[Callable[[int], bytes]], str] = stream_sha256,
) -> Iterator[sqlite3.Connection]:
    """Yield the approved snapshot; normal exit rechecks its digest and binding."""
    if os.name != "posix" or not all(hasattr(os, x) for x in ("O_NOFOLLOW", "O_DIRECTORY")):
        raise BackupRejected("unsupported_platform")
    with ExitStack() as cleanup:
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        cleanup.callback(os.close, directory)
        parent = os.fstat(directory)
        if parent.st_uid != os.geteuid() or stat.S_IMODE(parent.st_mode) not in (0o500, 0o700):
            raise BackupRejected("backup_directory_not_private")
        file_fd = os.open(
            path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory,
        )
        cleanup.callback(os.close, file_fd)
        source = os.fstat(file_fd)
        if (
            not stat.S_ISREG(source.st_mode) or source.st_uid != os.geteuid()
            or source.st_nlink != 1 or stat.S_IMODE(source.st_mode) != 0o400
        ):
            raise BackupRejected("backup_not_sealed")
        directory_stamp, file_stamp = _stamp(parent), _stamp(source)
        _check_binding(path, directory, file_fd, directory_stamp, file_stamp)

        header = os.read(file_fd, 20)
        if header[:16] != b"SQLite format 3\0":
            raise BackupRejected("unreadable_backup")
        # Backup API may carry the WAL format header to a complete destination.
        # It is the external SHA, not the header, that binds that artifact.
        if header[18:20] not in (b"\x01\x01", b"\x02\x02"):
            raise BackupRejected("unreadable_backup")
        os.lseek(file_fd, 0, os.SEEK_SET)
        if hash_stream(lambda amount: os.read(file_fd, amount)) != expected:
            raise BackupRejected("backup_digest_mismatch")
        _check_binding(path, directory, file_fd, directory_stamp, file_stamp)

        # The CLI only operates on an already frozen, private offline copy.
        # SQLite opens this pathname, so check it again within and after the
        # connection as well as binding the hashes to the original descriptor.
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as database:
            _check_binding(path, directory, file_fd, directory_stamp, file_stamp)
            database.execute("PRAGMA query_only=ON")
            database.execute("PRAGMA trusted_schema=OFF")
            database.execute("PRAGMA temp_store=MEMORY")
            yield database

        os.lseek(file_fd, 0, os.SEEK_SET)
        if hash_stream(lambda amount: os.read(file_fd, amount)) != expected:
            raise BackupRejected("backup_changed")
        _check_binding(path, directory, file_fd, directory_stamp, file_stamp)
