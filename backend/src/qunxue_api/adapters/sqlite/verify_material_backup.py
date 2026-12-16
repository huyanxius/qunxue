"""Verify retained SQLite material bytes in an operator-supplied, sealed backup.

Run with Python -B (no bytecode files). The input must be a completed SQLite
Backup API artifact, offline in a private directory, with a trusted external
file SHA-256. This verifies only the active material rows present in that
artifact. It cannot establish backup completeness, or whether anything absent
from it was lost, and never verifies or writes a separate media store.
"""

import json
import sqlite3
from collections.abc import Sequence
from pathlib import Path

from qunxue_api.adapters.sqlite import material_backup_source as source

_SHA256 = source.SHA256_HEX
_hash_stream = source.stream_sha256
_require_table = source.require_table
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
    with source.sealed_material_backup(path, expected, hash_stream=_hash_stream) as database:
        return _count_materials(database)


def main(argv: Sequence[str] | None = None) -> int:
    parser = source.BackupParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--backup", required=True, help="Explicit, sealed offline SQLite copy.")
    parser.add_argument(
        "--expected-file-sha256", required=True, help="From the trusted backup inventory.",
    )
    try:
        args = parser.parse_args(argv)
        if not source.SHA256_HEX.fullmatch(args.expected_file_sha256):
            raise source.BackupRejected("invalid_backup_digest")
        counts = _verify(source.backup_path(args.backup), args.expected_file_sha256)
    except source.BackupRejected as error:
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
