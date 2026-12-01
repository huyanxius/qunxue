from pathlib import Path
import hashlib
from io import BytesIO
import json
import subprocess
import sys
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from check_release_chain import ArtifactPin, materialize_release

BASE, TARGET = 'a' * 40, 'b' * 40


def sha(data):
    return hashlib.sha256(data).hexdigest()


def fixture(file, revision, files, *, previous=None, payload=None, changed_bytes=None):
    policy = {'version': 1, 'strategy': 'expand-only', 'rollback_compatible': True,
              'approved_additions': []}
    manifest = {
        'app': 'qunxue', 'revision': revision, 'python': '3.12', 'platform': 'linux-x86_64',
        'version': 1 if previous is None else 2, 'migration_policy': policy,
        'files': {name: sha(value) for name, value in files.items()},
    }
    if previous:
        manifest.update(base_revision=previous, payload=payload)
    shipped = files if payload is None else {name: files[name] for name in payload}
    if changed_bytes:
        shipped = {**shipped, **changed_bytes}
    with tarfile.open(file, 'w:gz') as archive:
        for name, value in {**shipped, 'release.json': json.dumps(manifest).encode()}.items():
            info = tarfile.TarInfo(name)
            info.size = len(value)
            archive.addfile(info, BytesIO(value))
    return ArtifactPin(file, sha(file.read_bytes()), revision)


class ReleaseChainTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        policy = {'version': 1, 'strategy': 'expand-only', 'rollback_compatible': True,
                  'approved_additions': []}
        self.files = {
            'backend/src/example.py': b'# fixture only',
            'frontend/index.html': b'<html>fixture</html>',
            'requirements.lock': b'# fixture only',
            'wheelhouse/inert-fixture.whl': b'not an installable package',
            'deploy/migration-policy.json': json.dumps(policy).encode(),
        }
        self.base = fixture(self.root / 'base.tar.gz', BASE, self.files)
        self.change = 'backend/src/example.py'
        self.updated = {**self.files, self.change: b'# updated fixture'}
        self.full = fixture(self.root / 'current-full.tar.gz', TARGET, self.updated)
        self.delta = fixture(self.root / 'current-delta.tar.gz', TARGET, self.updated,
                             previous=BASE, payload=[self.change])

    def test_offline_cli_full_and_delta_prove_same_final_bytes(self):
        def call(target, *parameters):
            output = subprocess.check_output([
                sys.executable, '-B', str(ROOT / 'check_release_chain.py'),
                '--artifact', str(target.path), '--sha256', target.sha256,
                '--revision', target.revision, *parameters,
            ], text=True)
            return json.loads(output)
        full = call(self.full)
        delta = call(self.delta, '--baseline', str(self.base.path), BASE, self.base.sha256)
        self.assertEqual(full['resolved_payload_sha256'], delta['resolved_payload_sha256'])
        self.assertEqual(full['resolved_entries'], delta['resolved_entries'])
        self.assertNotEqual(full['artifact_sha256'], delta['artifact_sha256'])
        self.assertEqual((delta['archive_payload_entries'], delta['reused_entries']), (1, 4))
        self.assertEqual(delta['baseline_archives'], [{'revision': BASE, 'sha256': self.base.sha256}])

    def test_two_deltas_read_final_bytes_and_clean_up(self):
        second = fixture(self.root / 'second-delta.tar.gz', TARGET, self.updated,
                         previous=TARGET, payload=[])
        with materialize_release(second, (self.base, self.delta)) as (stage, manifest):
            self.assertEqual(manifest['version'], 2)
            for name, data in self.updated.items():
                self.assertEqual((stage / name).read_bytes(), data)
        self.assertFalse(stage.exists())

    def test_missing_baseline_is_rejected(self):
        with self.assertRaisesRegex(RuntimeError, 'Delta needs an existing verified baseline'):
            with materialize_release(self.delta):
                self.fail('unverified bytes must never be yielded')

    def test_stale_baseline_is_rejected(self):
        with self.assertRaisesRegex(RuntimeError, 'Stale delta baseline'):
            with materialize_release(self.delta, (self.full,)):
                self.fail('unverified bytes must never be yielded')

    def test_wrong_baseline_digest_is_rejected(self):
        wrong = ArtifactPin(self.base.path, '0' * 64, BASE)
        with self.assertRaisesRegex(ValueError, 'Archive digest differs'):
            with materialize_release(self.delta, (wrong,)):
                self.fail('unverified bytes must never be yielded')

    def test_full_archive_cannot_appear_in_middle_of_chain(self):
        with self.assertRaisesRegex(ValueError, 'one full release followed by verified deltas'):
            with materialize_release(self.full, (self.base,)):
                self.fail('unverified bytes must never be yielded')

    def test_valid_outer_digest_does_not_excuse_modified_payload(self):
        altered = fixture(self.root / 'altered-delta.tar.gz', TARGET, self.updated,
                          previous=BASE, payload=[self.change],
                          changed_bytes={self.change: b'# accidental corruption fixture'})
        with self.assertRaisesRegex(RuntimeError, 'File integrity mismatch'):
            with materialize_release(altered, (self.base,)):
                self.fail('unverified bytes must never be yielded')
