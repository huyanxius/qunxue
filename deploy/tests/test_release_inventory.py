import hashlib
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
import zipfile

DEPLOY = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(DEPLOY))
from release_inventory import ArtifactPin, inventory

REVISION = 'a' * 40
WHEEL = 'wheelhouse/example_demo-1.2.3-py3-none-any.whl'
DIST = 'example_demo-1.2.3.dist-info/'
LICENSE = b'Test license bytes\n'


def sha256(data):
    return hashlib.sha256(data).hexdigest()


class ReleaseInventoryTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.archive_path = Path(work.name) / 'release.tar.gz'

    def wheel(self, *, name='Example_Demo', core='2.4', headers=None, files=None):
        if headers is None:
            headers = 'License-Expression: MIT AND BSD-3-Clause\nLicense-File: third-party/LICENSE.md\n'
        if files is None:
            files = {'licenses/third-party/LICENSE.md': LICENSE}
        buffer = BytesIO()
        with zipfile.ZipFile(buffer, 'w') as archive:
            archive.writestr(DIST + 'METADATA',
                             f'Metadata-Version: {core}\nName: {name}\nVersion: 1.2.3\n{headers}\n')
            for path, data in files.items():
                archive.writestr(DIST + path, data)
        return buffer.getvalue()

    def artifact(self, *, wheel=None, lock_hash=None, wheel_manifest_hash=None,
                 version=1, omit=(), duplicate=None, revision=REVISION, path=None):
        wheel = self.wheel() if wheel is None else wheel
        lock = ('# Offline wheel hashes\nexample-demo==1.2.3 --hash=sha256:'
                + (lock_hash or sha256(wheel)) + '\n').encode()
        policy = {'version': 1}
        files = {WHEEL: wheel, 'requirements.lock': lock,
                 'frontend/index.html': b'<html>fixture</html>',
                 'deploy/migration-policy.json': json.dumps(policy).encode()}
        hashes = {name: sha256(data) for name, data in files.items()}
        if wheel_manifest_hash is not None:
            hashes[WHEEL] = wheel_manifest_hash
        manifest = {'app': 'qunxue', 'version': version, 'revision': revision,
                    'python': '3.12', 'platform': 'linux-x86_64',
                    'dependency_lock_sha256': 'd' * 64, 'migration_policy': policy, 'files': hashes}
        if version == 2:
            manifest.update(base_revision=REVISION, payload=sorted(files.keys() - set(omit)))
        files = {name: data for name, data in files.items() if name not in omit}
        files['release.json'] = json.dumps(manifest).encode()
        path = self.archive_path if path is None else path
        with tarfile.open(path, 'w:gz') as archive:
            for name in sorted(files) + ([duplicate] if duplicate else []):
                data = files[name]
                member = tarfile.TarInfo(name)
                member.size = len(data)
                archive.addfile(member, BytesIO(data))
        return ArtifactPin(path, sha256(path.read_bytes()), revision)

    def test_exact_artifact_provenance_and_modern_nested_license(self):
        pin = self.artifact()
        report = inventory(pin)
        self.assertEqual(inventory(pin), report)
        self.assertEqual(report['artifact_sha256'], pin.sha256)
        self.assertEqual(report['source_lock_sha256'], 'd' * 64)
        row, = report['wheels']
        self.assertEqual((row['name'], row['version']), ('example-demo', '1.2.3'))
        self.assertEqual(row['wheel'], WHEEL)
        self.assertEqual(row['license_expression'], 'MIT AND BSD-3-Clause')
        self.assertEqual(row['license_files'], [
            {'path': DIST + 'licenses/third-party/LICENSE.md', 'sha256': sha256(LICENSE)},
        ])
        self.assertEqual(row['missing_declared_license_files'], [])

    def test_legacy_fields_do_not_imply_an_spdx_expression(self):
        pin = self.artifact(wheel=self.wheel(
            core='2.1', headers='License: BSD\nClassifier: License :: OSI Approved\nLicense-File: COPYING\n',
            files={'COPYING': LICENSE}))
        row, = inventory(pin)['wheels']
        self.assertIsNone(row['license_expression'])
        self.assertEqual(row['legacy_license'], 'BSD')
        self.assertEqual(row['license_classifiers'], ['License :: OSI Approved'])
        self.assertEqual(row['license_files'][0]['path'], DIST + 'COPYING')
        self.assertEqual(row['missing_declared_license_files'], [])

    def test_missing_modern_declaration_not_filled_from_legacy_path(self):
        pin = self.artifact(wheel=self.wheel(
            headers='License-File: LICENSE\n', files={'LICENSE': LICENSE}))
        row, = inventory(pin)['wheels']
        self.assertEqual(row['missing_declared_license_files'], ['LICENSE'])
        self.assertEqual(row['license_files'][0]['path'], DIST + 'LICENSE')

    def test_real_delta_shape_requires_pinned_chain_and_keeps_reused_wheel(self):
        full = self.artifact(path=self.archive_path.with_name('full.tar.gz'))
        delta = self.artifact(version=2, revision='b' * 40, omit=(WHEEL, 'requirements.lock'))
        with self.assertRaisesRegex(RuntimeError, 'Delta needs an existing verified baseline'):
            inventory(delta)
        report = inventory(delta, (full,))
        self.assertEqual(report['wheels'], inventory(full)['wheels'])
        self.assertEqual(report['baseline_artifacts'], [{'revision': REVISION, 'sha256': full.sha256}])
        with self.assertRaisesRegex(ValueError, 'digest differs'):
            inventory(delta, (ArtifactPin(full.path, 'c' * 64, full.revision),))

    def test_distinguishes_pinned_archive_revision_and_internal_digests(self):
        pin = self.artifact()
        with self.assertRaisesRegex(ValueError, 'digest differs'):
            inventory(ArtifactPin(pin.path, 'c' * 64, REVISION))
        with self.assertRaisesRegex(RuntimeError, 'identity mismatch'):
            inventory(ArtifactPin(pin.path, pin.sha256, 'b' * 40))
        mismatched = self.artifact(wheel_manifest_hash='c' * 64)
        with self.assertRaisesRegex(RuntimeError, 'File integrity mismatch'):
            inventory(mismatched)

    def test_rejects_wheel_lock_and_metadata_disagreement(self):
        lock_changed = self.artifact(lock_hash='c' * 64)
        with self.assertRaisesRegex(ValueError, 'offline requirements lock'):
            inventory(lock_changed)
        metadata_changed = self.artifact(wheel=self.wheel(name='other'))
        with self.assertRaisesRegex(ValueError, 'metadata identities differ'):
            inventory(metadata_changed)

    def test_rejects_duplicate_evidence_and_invalid_declared_path(self):
        doubled = self.artifact(duplicate=WHEEL)
        with self.assertRaisesRegex(RuntimeError, 'Duplicate archive member'):
            inventory(doubled)
        malformed = self.artifact(wheel=self.wheel(headers='License-File: invalid\\name\n'))
        with self.assertRaisesRegex(ValueError, 'Invalid declared license file path'):
            inventory(malformed)

    def test_cli_emits_report_only_for_verified_input(self):
        pin = self.artifact()
        command = [sys.executable, '-B', str(DEPLOY / 'release_inventory.py'), '--artifact', str(self.archive_path),
                   '--revision', REVISION, '--sha256']
        good = subprocess.run(command + [pin.sha256], capture_output=True, check=True)
        self.assertEqual(json.loads(good.stdout)['artifact_sha256'], pin.sha256)
        bad = subprocess.run(command + ['c' * 64], capture_output=True, check=False)
        self.assertEqual(bad.returncode, 1)
        self.assertEqual(bad.stdout, b'')
        self.assertIn(b'Archive digest differs', bad.stderr)


if __name__ == '__main__':
    unittest.main()
