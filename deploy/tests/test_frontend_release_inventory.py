from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

TOOLS = Path(__file__).resolve().parents[2] / 'tools'
sys.path.insert(0, str(TOOLS))
import frontend_release_inventory as inventory

BASE_FILES = {
    'index.html': b'<script type="module" src="assets/entry.js"></script>',
    'assets/entry.js': b'console.log("fixture")',
    'assets/icon.svg': b'<svg/>',
}
LOCK = {'packages': {'node_modules/first': {'version': '1.2.3', 'license': 'MIT'},
                     'node_modules/vite': {'version': '8.1.5'},
                     'node_modules/rolldown': {'version': '1.1.5'}}}
CHUNK_EVIDENCE = [{'name': 'first', 'version': '1.2.3', 'identifier': 'MIT', 'text': 'test license'}]
VERSIONS = {'node': 'v22.23.5', 'vite': '8.1.5', 'rolldown': '1.1.5'}


def digest(data):
    return sha256(data).hexdigest()


class FrontendReleaseInventoryTests(unittest.TestCase):
    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.checkout, text=True).strip()

    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name).resolve()
        self.checkout = self.root / 'source'
        self.checkout.mkdir()
        self.frontend = self.checkout / 'frontend'
        self.frontend.mkdir()
        (self.frontend / 'package-lock.json').write_text(json.dumps(LOCK))
        (self.frontend / 'index.html').write_bytes(BASE_FILES['index.html'])
        self.git('init', '-q')
        self.git('add', 'frontend')
        self.git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.test',
                 '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'initial')
        self.head = self.git('rev-parse', 'HEAD')
        self.fingerprint = inventory.frontend_fingerprint(self.checkout, self.head)

    def artifact(self, *, frontend=None, fingerprint=None, delta=False):
        policy = {'version': 1}
        files = {'frontend/' + path: data for path, data in (frontend or BASE_FILES).items()}
        files['wheelhouse/fixture-1.0.0-py3-none-any.whl'] = b'fixture wheel marker'
        files['deploy/migration-policy.json'] = json.dumps(policy).encode()
        revision = 'b' * 40 if delta else self.head
        manifest = {'version': 2 if delta else 1, 'app': 'qunxue',
                    'python': '3.12', 'platform': 'linux-x86_64',
                    'revision': revision, 'migration_policy': policy,
                    'frontend_source_sha256': self.fingerprint if fingerprint is None else fingerprint}
        if delta:
            extra = 'backend/src/fixture.py'
            files[extra] = b'# unrelated backend change\n'
            manifest.update(base_revision=self.head, frontend_revision=self.head, payload=[extra])
        manifest['files'] = {name: digest(data) for name, data in sorted(files.items())}
        if delta:
            files = {extra: files[extra]}
        files['release.json'] = json.dumps(manifest).encode()
        path = self.root / ('delta.tar.gz' if delta else 'full.tar.gz')
        with tarfile.open(path, 'w:gz') as archive:
            for name, data in sorted(files.items()):
                member = tarfile.TarInfo(name)
                member.size = len(data)
                archive.addfile(member, BytesIO(data))
        return inventory.ArtifactPin(path, digest(path.read_bytes()), revision)

    def probe(self, *, files=None, rows=None, versions=None):
        def write(frontend, out_dir, versions_path):
            self.assertEqual(frontend, self.frontend)
            for key, data in (BASE_FILES if files is None else files).items():
                path = out_dir / key
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
            summary = out_dir / inventory.SIDECAR
            summary.parent.mkdir()
            summary.write_text(json.dumps(CHUNK_EVIDENCE if rows is None else rows))
            versions_path.write_text(json.dumps(VERSIONS if versions is None else versions))
        return patch.object(inventory, 'run_probe', side_effect=write)

    def test_exact_static_bytes_and_dependency_are_bound_to_artifact_and_source(self):
        pin = self.artifact()
        with self.probe():
            report = inventory.inventory(self.checkout, pin)
            self.assertEqual(report, inventory.inventory(self.checkout, pin))
        self.assertEqual(report['artifact_sha256'], pin.sha256)
        self.assertEqual(report['frontend_source_sha256'], self.fingerprint)
        self.assertEqual(report['frontend_files']['assets/icon.svg'], digest(b'<svg/>'))
        self.assertEqual(report['checkout_revision'], pin.revision)
        row, = report['packages']
        self.assertEqual((row['name'], row['version'], row['license_identifier']), ('first', '1.2.3', 'MIT'))
        self.assertEqual(row['matching_lock_paths'], ['node_modules/first'])

    def test_delta_requires_the_pinned_chain_and_retains_exact_frontend(self):
        full, delta = self.artifact(), self.artifact(delta=True)
        with self.probe() as probe:
            with self.assertRaisesRegex(RuntimeError, 'Delta needs an existing verified baseline'):
                inventory.inventory(self.checkout, delta)
            probe.assert_not_called()
            f = inventory.inventory(self.checkout, full)
            d = inventory.inventory(self.checkout, delta, (full,))
        self.assertEqual(d['frontend_files'], f['frontend_files'])
        self.assertEqual(d['packages'], f['packages'])
        self.assertEqual(d['frontend_revision'], f['revision'])

    def test_wrong_archive_pin_revision_and_source_stop_before_rebuild(self):
        pin = self.artifact(fingerprint='c' * 64)
        with self.probe() as probe:
            with self.assertRaisesRegex(ValueError, 'Archive digest differs'):
                inventory.inventory(self.checkout, inventory.ArtifactPin(pin.path, 'd' * 64, pin.revision))
            with self.assertRaisesRegex(RuntimeError, 'Release identity mismatch'):
                inventory.inventory(self.checkout, inventory.ArtifactPin(pin.path, pin.sha256, 'd' * 40))
            with self.assertRaisesRegex(ValueError, 'source fingerprint differs'):
                inventory.inventory(self.checkout, pin)
            probe.assert_not_called()

    def test_nonmatching_static_asset_missing_or_extra_file_rejects_report(self):
        pin = self.artifact()
        for files, name in ((dict(BASE_FILES, **{'assets/icon.svg': b'<svg>wrong</svg>'}), 'assets/icon.svg'),
                            ({'index.html': BASE_FILES['index.html'], 'assets/entry.js': BASE_FILES['assets/entry.js']},
                             'assets/icon.svg'),
                            (dict(BASE_FILES, **{'extra.html': b'extra'}), 'extra.html')):
            with self.subTest(name=name), self.probe(files=files):
                with self.assertRaisesRegex(ValueError, 'differ from the release: ' + name):
                    inventory.inventory(self.checkout, pin)

    def test_modified_lock_and_different_committed_lock_fingerprint_are_rejected(self):
        pin = self.artifact()
        changed = {'packages': dict(LOCK['packages'], **{'node_modules/first': {'version': '9.9.9', 'license': 'MIT'}})}
        (self.frontend / 'package-lock.json').write_text(json.dumps(changed))
        with self.probe() as probe:
            with self.assertRaisesRegex(ValueError, 'frontend inputs .* not clean'):
                inventory.inventory(self.checkout, pin)
            self.git('add', 'frontend/package-lock.json')
            self.git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.test',
                     '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'new pinned dependency metadata')
            with self.assertRaisesRegex(ValueError, 'source fingerprint differs'):
                inventory.inventory(self.checkout, pin)
            probe.assert_not_called()

    def test_chunk_package_lock_version_license_and_builder_mismatches_rejected(self):
        pin = self.artifact()
        for change in ({'version': '9.0.0'}, {'identifier': 'GPL-3.0-only'}):
            with self.subTest(change=change), self.probe(rows=[dict(CHUNK_EVIDENCE[0], **change)]):
                with self.assertRaisesRegex(ValueError, 'package name/version/license differs'):
                    inventory.inventory(self.checkout, pin)
        with self.probe(versions=dict(VERSIONS, vite='8.2.0')):
            with self.assertRaisesRegex(ValueError, 'Vite or Rolldown version differs'):
                inventory.inventory(self.checkout, pin)

    def test_cli_returns_no_json_for_a_bad_archive_pin(self):
        pin = self.artifact()
        built = subprocess.run([sys.executable, '-B', str(TOOLS / 'frontend_release_inventory.py'),
                                '--checkout', str(self.checkout), '--artifact', str(pin.path),
                                '--revision', pin.revision, '--sha256', 'b' * 64], capture_output=True)
        self.assertEqual(built.returncode, 1)
        self.assertEqual(built.stdout, b'')
        self.assertIn(b'Archive digest differs', built.stderr)


if __name__ == '__main__':
    unittest.main()
