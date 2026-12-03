"""Offline, authenticated snapshots; restore only to a new isolated directory."""

import hashlib
import io
import json
import os
import sqlite3
import tempfile
import zipfile
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MAGIC = b"QUNXUE-BACKUP-1\n"
MAX_ARCHIVE = 512 * 1024 * 1024


def create_backup(databases: dict[str, Path], output: Path, key: bytes):
    if len(key) != 32 or not databases or len(databases) > 31:
        raise ValueError("32-byte external key and 1–31 database inventory required")
    output = Path(output)
    if output.exists():
        raise FileExistsError("backup target already exists")
    payload = io.BytesIO()
    manifest = {"created_at": datetime.now(UTC).isoformat(), "databases": {}}
    with (
        tempfile.TemporaryDirectory(prefix="qunxue-snapshot-") as tmp,
        zipfile.ZipFile(payload, "w", compression=zipfile.ZIP_STORED) as archive,
    ):
        for name, path in databases.items():
            if not name.isascii() or not name.replace("_", "").isalnum():
                raise ValueError("invalid database alias")
            path = Path(path).resolve(strict=True)
            if path.stat().st_size > MAX_ARCHIVE:
                raise ValueError("database exceeds local backup budget")
            snapshot = Path(tmp) / (name + ".sqlite3")
            with (
                closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as source,
                closing(sqlite3.connect(snapshot)) as target,
            ):
                source.backup(target)
                if target.execute("PRAGMA integrity_check").fetchone() != ("ok",):
                    raise ValueError("database integrity check failed")
            data = snapshot.read_bytes()
            if payload.tell() + len(data) > MAX_ARCHIVE:
                raise ValueError("backup exceeds local archive budget")
            archive.writestr(name + ".sqlite3", data)
            manifest["databases"][name] = hashlib.sha256(data).hexdigest()
        archive.writestr("manifest.json", json.dumps(manifest))
    nonce = os.urandom(12)
    envelope = MAGIC + nonce + AESGCM(key).encrypt(nonce, payload.getvalue(), MAGIC)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("xb") as handle:
        os.chmod(output, 0o600)
        handle.write(envelope)
        handle.flush()
        os.fsync(handle.fileno())
    return manifest


def restore_backup(backup: Path, destination: Path, key: bytes):
    """No overwrite and no activation: callers must replay deletions before using a restore."""
    backup, destination = Path(backup), Path(destination)
    if destination.exists() or backup.stat().st_size > MAX_ARCHIVE + 1024 * 1024:
        raise ValueError("new isolated destination and bounded archive required")
    data = backup.read_bytes()
    if not data.startswith(MAGIC):
        raise ValueError("unsupported backup")
    nonce = data[len(MAGIC) : len(MAGIC) + 12]
    decoded = AESGCM(key).decrypt(nonce, data[len(MAGIC) + 12 :], MAGIC)
    with zipfile.ZipFile(io.BytesIO(decoded)) as archive:
        members = archive.infolist()
        if (len(members) > 32 or len({m.filename for m in members}) != len(members)
                or sum(m.file_size for m in members) > MAX_ARCHIVE
                or any(m.file_size > MAX_ARCHIVE for m in members)):
            raise ValueError("restore archive exceeds budget")
        manifest = json.loads(archive.read("manifest.json"))
        expected = {name + ".sqlite3" for name in manifest["databases"]}
        if set(archive.namelist()) != expected | {"manifest.json"}:
            raise ValueError("invalid backup inventory")
        verified = {}
        for name, digest in manifest["databases"].items():
            if not name.isascii() or not name.replace("_", "").isalnum():
                raise ValueError("unsafe backup alias")
            content = archive.read(name + ".sqlite3")
            if hashlib.sha256(content).hexdigest() != digest:
                raise ValueError("backup content mismatch")
            verified[name] = content
    destination.mkdir(parents=True)
    try:
        for name, content in verified.items():
            target = destination / (name + ".sqlite3")
            target.write_bytes(content)
            os.chmod(target, 0o600)
            with closing(sqlite3.connect(target)) as connection:
                if connection.execute("PRAGMA integrity_check").fetchone() != ("ok",):
                    raise ValueError("restored database integrity failure")
        (destination / "DO_NOT_ACTIVATE.txt").write_text(
            "Isolated recovery only. Replay deletions after backup; review permissions, "
            "revoke restored sessions/reset tokens, rotate secrets "
            "and explicitly approve activation.",
            encoding="utf-8",
        )
    except BaseException:
        # Preserve the failed directory for inspection; never make it an active database.
        raise
    return manifest
