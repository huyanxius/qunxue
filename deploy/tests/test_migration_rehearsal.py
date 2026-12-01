"""Only disposable SQLite snapshots; no deployment, secret files or service calls."""
from contextlib import closing
import os
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import receiver


class MigrationRehearsalSnapshotTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.release = self.root / 'release'
        self.release.mkdir()
        self.source = self.root / 'source.sqlite3'
        with closing(sqlite3.connect(self.source)) as connection, connection:
            connection.execute('CREATE TABLE witness (id INTEGER PRIMARY KEY, content TEXT)')
            connection.execute('INSERT INTO witness VALUES (?, ?)', (1, 'original'))
        self.source_hash = receiver.sha256(self.source)
        self.config = {
            'runtime_uid': os.getuid(),
            'runtime_gid': os.getgid(),
            'databases': [{'name': 'primary', 'path': str(self.source), 'migrate': True}],
        }
        self.backup = self.root / 'backup'
        self.inventory = receiver.snapshot_databases(self.config, self.backup)
        self.snapshot = self.backup / self.inventory[0]['backup']

    def rehearse(self):
        receiver.rehearse_migration(self.config, self.release, '0' * 40, self.inventory, self.backup)

    def test_rehearsal_uses_verified_copy_then_discards_only_the_copy(self):
        def verify_copied_database(_config, _release, _revision, target):
            self.assertNotEqual(target, self.source)
            self.assertNotEqual(target, self.snapshot)
            self.assertEqual(receiver.sha256(target), self.inventory[0]['sha256'])

        with patch.object(receiver, 'migrate', side_effect=verify_copied_database) as migration:
            self.rehearse()
        migration.assert_called_once()
        self.assertFalse((self.release / 'migration-rehearsal').exists())
        self.assertEqual(receiver.sha256(self.source), self.source_hash)
        self.assertEqual(receiver.sha256(self.snapshot), self.inventory[0]['sha256'])

    def test_valid_sqlite_with_different_snapshot_bytes_never_reaches_migration(self):
        with closing(sqlite3.connect(self.snapshot)) as connection, connection:
            connection.execute('UPDATE witness SET content = ?', ('changed!',))
        # Internal SQLite validity and equal row counts do not prove backup identity.
        receiver.validate_database_contents(self.inventory, {'primary': self.snapshot})
        changed_hash = receiver.sha256(self.snapshot)
        self.assertNotEqual(changed_hash, self.inventory[0]['sha256'])

        with patch.object(receiver, 'migrate') as migration, self.assertRaisesRegex(
            RuntimeError, 'Migration rehearsal snapshot SHA256 mismatch'
        ):
            self.rehearse()
        migration.assert_not_called()
        self.assertFalse((self.release / 'migration-rehearsal').exists())
        self.assertEqual(receiver.sha256(self.source), self.source_hash)
        self.assertEqual(receiver.sha256(self.snapshot), changed_hash)
