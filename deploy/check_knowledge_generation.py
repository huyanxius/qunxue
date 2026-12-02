"""Report comparison of a closed offline snapshot; never validate live readiness."""

from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import stat
from contextlib import closing, contextmanager
from hashlib import sha256
from pathlib import Path

SCHEMA = "qx-r37-offline-inventory/v1"
HEX = re.compile(r"[0-9a-f]{64}")
REVISION = re.compile(r"[0-9a-f]{40}")
SUBJECT = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:/+-]{0,159}")
FILENAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}\.sqlite3")
CONTENT = re.compile(r"sha256:[0-9a-f]{64}")
RO_MASK = 0o222

# Exact selected-row semantics verified against stock SQLite index selector AST.
INDEX_SELECTOR = """
SELECT
    manifest.retrieval_index_id,
    manifest.knowledge_release_id,
    manifest.release_content_hash,
    manifest.embedding_model,
    manifest.chunk_schema_version,
    manifest.vector_dimension,
    manifest.point_count,
    manifest.manifest_content_hash,
    manifest.status
FROM retrieval_indexes AS manifest
WHERE manifest.knowledge_release_id = ?
  AND manifest.release_content_hash = ?
  AND manifest.embedding_model = ?
  AND manifest.chunk_schema_version = ?
  AND manifest.status = 'ready'
  AND manifest.point_count > 0
  AND (
      SELECT COUNT(*)
      FROM retrieval_points AS point
      WHERE point.retrieval_index_id = manifest.retrieval_index_id
  ) = manifest.point_count
ORDER BY manifest.retrieval_index_id
LIMIT 1
"""


class Refusal(ValueError):
    """Stable, content-free reason suitable for an offline comparison report."""


def check(ok, code):
    if not ok:
        raise Refusal(code)


def matches(expression, value):
    return isinstance(value, str) and expression.fullmatch(value) is not None


def exact_keys(value, keys):
    check(isinstance(value, dict) and set(value) == set(keys.split()), "plan-format")


def unique_json(pairs):
    result = dict(pairs)
    check(len(result) == len(pairs), "json-duplicate-keys")
    return result


def read_plan(path, trusted_hash):
    check(matches(HEX, trusted_hash), "plan-hash-format")
    check(stat.S_ISREG(path.lstat().st_mode), "plan-file")
    with path.open("rb") as file:
        data = file.read(65537)
    check(len(data) <= 65536 and sha256(data).hexdigest() == trusted_hash, "plan-hash")
    value = json.loads(data, object_pairs_hook=unique_json)
    exact_keys(value, "schema heads primary active retained")
    check(
        value["schema"] == SCHEMA and matches(FILENAME, value["primary"]), "plan-format"
    )
    heads = value["heads"]
    check(
        isinstance(heads, list)
        and 1 <= len(heads) <= 8
        and all(matches(SUBJECT, x) for x in heads)
        and len(set(heads)) == len(heads),
        "plan-format",
    )
    for label in ("active", "retained"):
        generation = value[label]
        exact_keys(generation, "revision mode preview final review_schema index")
        check(
            matches(REVISION, generation["revision"])
            and generation["mode"] in ("base", "sft"),
            "plan-format",
        )
        check(
            generation["review_schema"]
            in ("pre-reviewed-theory-release/v1", "final-theory-release/v1"),
            "plan-format",
        )
        for level in ("preview", "final"):
            pin = generation[level]
            exact_keys(pin, "id digest config")
            check(
                matches(SUBJECT, pin["id"])
                and matches(CONTENT, pin["digest"])
                and matches(SUBJECT, pin["config"]),
                "plan-format",
            )
        index = generation["index"]
        exact_keys(
            index,
            "file sha256 size id model chunk_schema dimension points manifest_digest",
        )
        check(
            matches(FILENAME, index["file"])
            and matches(HEX, index["sha256"])
            and all(
                matches(SUBJECT, index[key]) for key in ("id", "model", "chunk_schema")
            )
            and matches(CONTENT, index["manifest_digest"])
            and all(
                type(index[key]) is int and index[key] > 0
                for key in ("size", "dimension", "points")
            ),
            "plan-format",
        )
    check(
        len(
            {
                value["primary"],
                value["active"]["index"]["file"],
                value["retained"]["index"]["file"],
            }
        )
        == 3
        and value["active"]["revision"] != value["retained"]["revision"],
        "plan-distinct-generations",
    )
    return value


def stamp(part):
    return part.st_dev, part.st_ino, part.st_size, part.st_mtime_ns, part.st_ctime_ns


def no_sidecars(path, role):
    check(
        not any(
            os.path.lexists(str(path) + suffix)
            for suffix in ("-journal", "-wal", "-shm")
        ),
        f"{role}-sidecar",
    )


def check_file(path, role):
    try:
        details = path.lstat()
    except FileNotFoundError as error:
        raise Refusal(f"{role}-missing") from error
    check(
        stat.S_ISREG(details.st_mode)
        and not details.st_mode & RO_MASK
        and details.st_nlink == 1,
        f"{role}-not-frozen",
    )
    no_sidecars(path, role)
    return stamp(details)


def read_only_authorizer(action, _table, name, db, _trigger):
    if action == sqlite3.SQLITE_SELECT:
        return sqlite3.SQLITE_OK
    if action == sqlite3.SQLITE_READ and db == "main":
        return sqlite3.SQLITE_OK
    if action == sqlite3.SQLITE_FUNCTION and name == "count":
        return sqlite3.SQLITE_OK
    return sqlite3.SQLITE_DENY


@contextmanager
def offline_db(path, role, index=None):
    original = check_file(path, role)
    if index is not None:
        check(original[2] == index["size"], f"{role}-size")
    with path.open("rb") as file:
        check(stamp(os.fstat(file.fileno())) == original, f"{role}-changed")
        head = file.read(100)
        check(
            len(head) == 100 and head[:16] == b"SQLite format 3\x00",
            f"{role}-not-sqlite",
        )
        # immutable=1 ignores potential WAL, so accept only explicitly closed rollback-format copies.
        check(head[18:20] == b"\x01\x01", f"{role}-wal-format")
        if index is not None:
            digest = sha256(head)
            while block := file.read(1 << 20):
                digest.update(block)
            check(digest.hexdigest() == index["sha256"], f"{role}-digest")
    check(check_file(path, role) == original, f"{role}-changed")
    with closing(
        sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1&cache=private", uri=True)
    ) as conn:
        conn.execute("PRAGMA query_only=ON")
        conn.execute("PRAGMA trusted_schema=OFF")
        conn.set_authorizer(read_only_authorizer)
        yield conn
    check(check_file(path, role) == original, f"{role}-changed")


def identities(gen):
    return [
        (level, gen[level]["id"], gen[level]["digest"], gen[level]["config"])
        for level in ("final", "preview")
    ]


def check_primary(conn, plan):
    heads = conn.execute(
        "SELECT version_num FROM alembic_version LIMIT ?", (len(plan["heads"]) + 1,)
    ).fetchall()
    check(
        len(heads) == len(plan["heads"])
        and all(isinstance(row[0], str) for row in heads)
        and {row[0] for row in heads} == set(plan["heads"]),
        "primary-schema-heads",
    )
    observed = conn.execute(
        "SELECT level,knowledge_release_id,content_hash,build_config_version "
        "FROM knowledge_releases WHERE level IN ('final','preview') AND is_current=1 "
        "ORDER BY level,knowledge_release_id LIMIT 3"
    ).fetchall()
    check(observed == identities(plan["active"]), "current-pair-not-active")
    for label in ("active", "retained"):
        gen = plan[label]
        for level, identity, digest, config in identities(gen):
            row = conn.execute(
                "SELECT level,content_hash,build_config_version,manifest "
                "FROM knowledge_releases WHERE knowledge_release_id=?",
                (identity,),
            ).fetchone()
            check(row is not None, f"{label}-{level}-missing")
            check(row[:3] == (level, digest, config), f"{label}-{level}-identity")
            if level == "final":
                try:
                    attrs = json.loads(row[3], object_pairs_hook=unique_json)[
                        "artifact_hashes"
                    ]
                    ancestry = {
                        "base_release": gen["preview"]["digest"],
                        "review_bundle": gen["final"]["digest"],
                        "review_schema": gen["review_schema"],
                    }
                    check(
                        len(attrs) == len(ancestry) and dict(attrs) == ancestry,
                        f"{label}-final-ancestry",
                    )
                except (TypeError, KeyError, json.JSONDecodeError) as error:
                    raise Refusal(f"{label}-final-ancestry") from error


def check_index(root, label, gen):
    pin = gen["index"]
    namespace = f"{label}-index"
    with offline_db(root / pin["file"], namespace, pin) as conn:
        selected = conn.execute(
            INDEX_SELECTOR,
            (
                gen["final"]["id"],
                gen["final"]["digest"],
                pin["model"],
                pin["chunk_schema"],
            ),
        ).fetchone()
        check(
            selected
            == (
                pin["id"],
                gen["final"]["id"],
                gen["final"]["digest"],
                pin["model"],
                pin["chunk_schema"],
                pin["dimension"],
                pin["points"],
                pin["manifest_digest"],
                "ready",
            ),
            f"{namespace}-selection",
        )


def compare(snapshot, plan):
    root = snapshot.absolute()
    start = root.lstat()
    check(
        root.resolve(strict=True) == root
        and stat.S_ISDIR(start.st_mode)
        and not start.st_mode & RO_MASK,
        "snapshot-directory-not-frozen",
    )
    with offline_db(root / plan["primary"], "primary") as conn:
        check_primary(conn, plan)
    for label in ("active", "retained"):
        check_index(root, label, plan[label])
    check(stamp(root.lstat()) == stamp(start), "snapshot-directory-changed")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--snapshot",
        type=Path,
        required=True,
        help="sealed, already exported SQLite snapshots; never the live store",
    )
    parser.add_argument(
        "--expected",
        type=Path,
        required=True,
        help="independently constructed and reviewed expectation JSON",
    )
    parser.add_argument(
        "--expected-sha256",
        required=True,
        help="externally trusted exact expectation-file SHA-256",
    )
    args = parser.parse_args(argv)
    receipt = {
        "schema": SCHEMA,
        "scope": "offline-evidence-only",
        "runtime_identity_verified": False,
        "authorizes_release": False,
    }
    try:
        plan = read_plan(args.expected, args.expected_sha256)
        compare(args.snapshot, plan)
        receipt.update(status="snapshot-matches", expected_sha256=args.expected_sha256)
        rc = 0
    except Refusal as exc:
        receipt.update(status="refused", reason=str(exc))
        rc = 2
    except (UnicodeDecodeError, json.JSONDecodeError):
        receipt.update(status="refused", reason="plan-format")
        rc = 2
    except OSError:
        receipt.update(status="refused", reason="unreadable-input")
        rc = 2
    except sqlite3.Error:
        receipt.update(status="refused", reason="sqlite-read-failed")
        rc = 2
    print(json.dumps(receipt, sort_keys=True), flush=True)
    return rc


if __name__ == "__main__":
    raise SystemExit(main())
