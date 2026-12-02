"""Verify retained SQLite material bytes in an operator-supplied, sealed backup.

Run with Python -B (no bytecode files). The input must be a completed SQLite
Backup API artifact, offline in a private directory, with a trusted external
file SHA-256. This verifies only the active material rows present in that
artifact. It cannot establish backup completeness, or whether anything absent
from it was lost, and never verifies or writes a separate media store.
"""

import argparse
import hashlib
import json
import os
import re
import sqlite3
import stat
from collections.abc import Callable, Sequence
from contextlib import ExitStack, closing
from pathlib import Path

_CHUNK_BYTES = 64 * 1024
_SHA256 = re.compile(r"[0-9a-f]{64}")
_SIDECARS = ("-wal", "-shm", "-journal")
_COUNTS = (
    "verified", "missing", "unknown_reference", "metadata_conflict", "wrong_length",
    "content_mismatch",
)

# Read metadata only. Even malformed oversized hash columns aren't materialized
# in Python; SQLite opens each actual BLOB separately by its own rowid.
_MATERIALS = """
    SELECT m.status IN ('uploaded', 'parsing', 'ready', 'failed'),
           m.deleted_at IS NULL,
           typeof(m.material_id) = 'text' AND length(m.material_id) BETWEEN 1 AND 36,
           m.size_bytes,
           CASE WHEN typeof(m.content_hash) = 'text'
                     AND length(CAST(m.content_hash AS BLOB)) = 64 THEN m.content_hash END,
           b.rowid,
           b.size_bytes,
           CASE WHEN typeof(b.content_hash) = 'text'
                     AND length(CAST(b.content_hash AS BLOB)) = 64 THEN b.content_hash END,
           typeof(b.content) = 'blob'
    FROM main.research_materials AS m
    LEFT JOIN main.research_material_blobs AS b ON b.material_id = m.material_id
    WHERE m.status IS NOT 'deleted'
"""


class _Rejected(Exception):
    """A fixed rejection reason, never a raw path, argument or DB error."""


class _Parser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        raise _Rejected("invalid_arguments")


def _path(value: str) -> Path:
    path = Path(value)
    try:
        if path.is_absolute() and str(path) == value and path.resolve(strict=True) == path:
            return path
    except (OSError, RuntimeError, ValueError):
        pass
    raise _Rejected("unsafe_backup_path")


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
        _path(str(path)) != path
        or _stamp(path.parent.lstat()) != directory_stamp
        or _stamp(os.fstat(directory_fd)) != directory_stamp
        or _stamp(os.stat(path.name, dir_fd=directory_fd, follow_symlinks=False)) != file_stamp
        or _stamp(os.fstat(file_fd)) != file_stamp
    ):
        raise _Rejected("backup_changed")
    for suffix in _SIDECARS:
        try:
            os.stat(path.name + suffix, dir_fd=directory_fd, follow_symlinks=False)
        except FileNotFoundError:
            continue
        raise _Rejected("sqlite_sidecar_present")


def _hash_stream(read: Callable[[int], bytes]) -> str:
    digest = hashlib.sha256()
    while chunk := read(_CHUNK_BYTES):
        digest.update(chunk)
    return digest.hexdigest()


def _require_table(
    database: sqlite3.Connection,
    name: str,
    required: set[str],
) -> None:
    # Fixed schema names, never interpolated from arguments or the on-disk data.
    tables = database.execute(f"PRAGMA main.table_list('{name}')").fetchall()
    if len(tables) != 1 or tables[0][:3] != ("main", name, "table") or tables[0][4]:
        raise _Rejected("unsupported_material_schema")
    fields = database.execute(f"PRAGMA main.table_xinfo('{name}')").fetchall()
    normal_columns = {field[1] for field in fields if not field[6]}
    primary_key = [field[1] for field in fields if field[5]]
    if (
        not required <= normal_columns
        or primary_key != ["material_id"]
        or any(field[1].lower() == "rowid" for field in fields)
    ):
        raise _Rejected("unsupported_material_schema")


def _count_materials(database: sqlite3.Connection) -> dict[str, int]:
    _require_table(database, "research_materials", {
        "material_id", "size_bytes", "content_hash", "status", "deleted_at",
        "user_id", "task_id",
    })
    _require_table(database, "research_material_blobs", {
        "material_id", "size_bytes", "content_hash", "content",
    })
    counts = dict.fromkeys(_COUNTS, 0)
    for (
        active_status, not_tombstoned, has_key, expected_size, expected_hash,
        rowid, blob_size, blob_hash, binary_content,
    ) in database.execute(_MATERIALS):
        if (
            not (active_status and not_tombstoned and has_key)
            or type(expected_size) is not int or expected_size <= 0
            or not isinstance(expected_hash, str) or not _SHA256.fullmatch(expected_hash)
        ):
            counts["unknown_reference"] += 1
        elif rowid is None:
            counts["missing"] += 1
        elif (
            not binary_content or type(blob_size) is not int
            or blob_size != expected_size or blob_hash != expected_hash
        ):
            counts["metadata_conflict"] += 1
        else:
            with database.blobopen(
                "research_material_blobs", "content", rowid, readonly=True,
            ) as blob:
                if len(blob) != expected_size:
                    counts["wrong_length"] += 1
                elif _hash_stream(blob.read) != expected_hash:
                    counts["content_mismatch"] += 1
                else:
                    counts["verified"] += 1
    return counts


def _verify(path: Path, expected: str) -> dict[str, int]:
    if os.name != "posix" or not all(hasattr(os, x) for x in ("O_NOFOLLOW", "O_DIRECTORY")):
        raise _Rejected("unsupported_platform")
    with ExitStack() as cleanup:
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        cleanup.callback(os.close, directory)
        parent = os.fstat(directory)
        if parent.st_uid != os.geteuid() or stat.S_IMODE(parent.st_mode) not in (0o500, 0o700):
            raise _Rejected("backup_directory_not_private")
        file_fd = os.open(
            path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory,
        )
        cleanup.callback(os.close, file_fd)
        source = os.fstat(file_fd)
        if (
            not stat.S_ISREG(source.st_mode) or source.st_uid != os.geteuid()
            or source.st_nlink != 1 or stat.S_IMODE(source.st_mode) != 0o400
        ):
            raise _Rejected("backup_not_sealed")
        directory_stamp, file_stamp = _stamp(parent), _stamp(source)
        _check_binding(path, directory, file_fd, directory_stamp, file_stamp)

        header = os.read(file_fd, 20)
        if header[:16] != b"SQLite format 3\0":
            raise _Rejected("unreadable_backup")
        # Backup API may carry the WAL format header to a complete destination.
        # It is the external SHA, not the header, that binds that artifact.
        if header[18:20] not in (b"\x01\x01", b"\x02\x02"):
            raise _Rejected("unreadable_backup")
        os.lseek(file_fd, 0, os.SEEK_SET)
        if _hash_stream(lambda amount: os.read(file_fd, amount)) != expected:
            raise _Rejected("backup_digest_mismatch")
        _check_binding(path, directory, file_fd, directory_stamp, file_stamp)

        # The CLI only operates on an already frozen, private offline copy.
        # SQLite opens this pathname, so check it again within and after the
        # connection as well as binding the hashes to the original descriptor.
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as database:
            _check_binding(path, directory, file_fd, directory_stamp, file_stamp)
            database.execute("PRAGMA query_only=ON")
            database.execute("PRAGMA trusted_schema=OFF")
            database.execute("PRAGMA temp_store=MEMORY")
            counts = _count_materials(database)

        os.lseek(file_fd, 0, os.SEEK_SET)
        if _hash_stream(lambda amount: os.read(file_fd, amount)) != expected:
            raise _Rejected("backup_changed")
        _check_binding(path, directory, file_fd, directory_stamp, file_stamp)
        return counts


def main(argv: Sequence[str] | None = None) -> int:
    parser = _Parser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--backup", required=True, help="Explicit, sealed offline SQLite copy.")
    parser.add_argument(
        "--expected-file-sha256", required=True, help="From the trusted backup inventory.",
    )
    try:
        args = parser.parse_args(argv)
        if not _SHA256.fullmatch(args.expected_file_sha256):
            raise _Rejected("invalid_backup_digest")
        counts = _verify(_path(args.backup), args.expected_file_sha256)
    except _Rejected as error:
        print(json.dumps({"status": "rejected", "reason": str(error)}, sort_keys=True))
        return 2
    except (OSError, ValueError, sqlite3.Error):
        print(json.dumps({"status": "rejected", "reason": "unreadable_backup"}, sort_keys=True))
        return 2

    active = sum(counts.values())
    verified = counts["verified"] == active
    print(json.dumps({
        "status": "verified" if verified else "unverified",
        "active_materials": active,
        **counts,
    }, sort_keys=True))
    return 0 if verified else 1


if __name__ == "__main__":
    raise SystemExit(main())
