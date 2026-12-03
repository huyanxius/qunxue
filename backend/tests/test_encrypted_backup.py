import sqlite3

import pytest
from cryptography.exceptions import InvalidTag

from qunxue_api.adapters.encrypted_backup import create_backup, restore_backup


def test_backup_rejects_inventory_that_cannot_be_restored(tmp_path):
    output = tmp_path / "too-many.enc"
    with pytest.raises(ValueError, match="1–31"):
        create_backup({f"db{i}": tmp_path / "missing" for i in range(32)}, output, b"x" * 32)
    assert not output.exists()


def test_authenticated_wal_snapshot_and_isolated_restore(tmp_path):
    source = tmp_path / "source.db"
    with sqlite3.connect(source) as connection:
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("CREATE TABLE sample(value TEXT)")
        connection.execute("INSERT INTO sample VALUES ('synthetic-private-content')")
        connection.commit()
        archive = tmp_path / "snapshot.enc"
        create_backup({"app": source}, archive, b"x" * 32)
    assert b"synthetic-private-content" not in archive.read_bytes()
    with pytest.raises(InvalidTag):
        restore_backup(archive, tmp_path / "bad-key", b"y" * 32)
    target = tmp_path / "isolated"
    restore_backup(archive, target, b"x" * 32)
    with sqlite3.connect(target / "app.sqlite3") as connection:
        assert connection.execute("SELECT value FROM sample").fetchone() == (
            "synthetic-private-content",
        )
    assert (target / "DO_NOT_ACTIVATE.txt").exists()
    with pytest.raises(ValueError):
        restore_backup(archive, target, b"x" * 32)
    damaged = bytearray(archive.read_bytes())
    damaged[-1] ^= 1
    archive.write_bytes(damaged)
    with pytest.raises(InvalidTag):
        restore_backup(archive, tmp_path / "tampered", b"x" * 32)
