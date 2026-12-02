import base64
from copy import deepcopy
from hashlib import sha256, sha512
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'tools'), str(ROOT / 'deploy')]
from check_release_chain import ArtifactPin, materialize_release, receipt
from export_release_bom import build_bom

FULL = 'a' * 40
DELTA = 'b' * 40
SOURCE_SHA = 'c' * 64
BACKEND_SHA = 'd' * 64
WHEEL = 'wheelhouse/fixture-1.2.3-py3-none-any.whl'
NOTICE = b'fixture notice\r\n'
NPM_PIN = 'sha512-' + base64.b64encode(sha512(b'locked origin fixture').digest()).decode()
WHEEL_ROW = {'name': 'fixture', 'version': '1.2.3', 'wheel': WHEEL,
             'metadata_sha256': 'e' * 64, 'license_expression': 'MIT', 'legacy_license': None,
             'license_classifiers': [], 'license_files': [], 'missing_declared_license_files': []}
JS_ROW = {'name': '@fixture/shaders', 'version': '1.0.1', 'license_identifier': 'Apache-2.0',
          'vite_license_text': 'fixture license',
          'matching_lock_paths': ['node_modules/@fixture/shaders']}
NOTICE_ROW = {'path': 'package/NOTICE', 'size': len(NOTICE), 'sha256': sha256(NOTICE).hexdigest(),
              'content_base64': base64.b64encode(NOTICE).decode()}


def digest(body):
    return sha256(body).hexdigest()


class ReleaseBomTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.npm_lock, self.lock_sha = self.json_file('npm.lock.json', {'packages': {
            'node_modules/vite': {'version': '8.1.5'},
            'node_modules/rolldown': {'version': '1.1.5'},
            'node_modules/@fixture/shaders': {'version': '1.0.1', 'license': 'Apache-2.0',
                                             'integrity': NPM_PIN},
        }})
        self.files = {
            'frontend/index.html': b'<html>fixture</html>',
            'frontend/assets/out.js': b'console.log("fixture")',
            'deploy/migration-policy.json': b'{"version":1}',
            'requirements.lock': b'fixture lock marker', WHEEL: b'fixture wheel marker',
            'backend/src/example.py': b'# before fixture',
        }
        self.full = self.artifact(False)
        self.delta = self.artifact(True)
        self.full_args = self.evidence(self.full)
        self.delta_args = self.evidence(self.delta, [self.full])

    def json_file(self, name, body):
        p = self.root / name
        raw = json.dumps(body, sort_keys=True).encode()
        p.write_bytes(raw)
        return p, digest(raw)

    def artifact(self, delta):
        files = dict(self.files)
        if delta:
            files['backend/src/example.py'] = b'# after fixture'
        manifest = {
            'version': 2 if delta else 1, 'revision': DELTA if delta else FULL, 'app': 'qunxue',
            'platform': 'linux-x86_64', 'python': '3.12', 'migration_policy': {'version': 1},
            'frontend_source_sha256': SOURCE_SHA, 'dependency_lock_sha256': BACKEND_SHA,
            'files': {name: digest(content) for name, content in files.items()},
        }
        if delta:
            manifest.update(base_revision=FULL, frontend_revision=FULL, payload=['backend/src/example.py'])
            files = {'backend/src/example.py': files['backend/src/example.py']}
        files['release.json'] = json.dumps(manifest, sort_keys=True).encode()
        path = self.root / ('delta.tar.gz' if delta else 'full.tar.gz')
        with tarfile.open(path, 'w:gz') as tar:
            for name, content in files.items():
                member = tarfile.TarInfo(name)
                member.size = len(content)
                tar.addfile(member, BytesIO(content))
        return ArtifactPin(path, digest(path.read_bytes()), manifest['revision'])

    def evidence(self, pin, bases=()):
        with materialize_release(pin, bases) as (stage, m):
            stock = receipt(stage, m, pin, bases)
        scope = {'schema_version': 1, 'revision': stock['revision'], 'artifact_sha256': pin.sha256,
                 'baseline_artifacts': stock['baseline_archives']}
        browser = {'manifest_sha256': stock['manifest_sha256'],
                   'frontend_revision': m.get('frontend_revision', pin.revision),
                   'frontend_source_sha256': SOURCE_SHA, 'frontend_lock_sha256': self.lock_sha}
        pg = {**scope, 'scope': 'backend-python-wheels', 'offline_lock_sha256': m['files']['requirements.lock'],
              'source_lock_sha256': BACKEND_SHA, 'python': m['python'], 'platform': m['platform'],
              'wheels': [dict(WHEEL_ROW, wheel_sha256=m['files'][WHEEL])]}
        js = {**scope, **browser, 'scope': 'vite-js-chunk-license-evidence',
              'build_tools': {'node': 'v22.23.5', 'vite': '8.1.5', 'rolldown': '1.1.5'},
              'checkout_revision': pin.revision, 'packages': [JS_ROW],
              'frontend_files': {name.removeprefix('frontend/'): val for name, val in m['files'].items()
                                 if name.startswith('frontend/')}}
        vendor = {**scope, **browser, 'scope': 'vite-js-conventional-package-root-vendor-notices',
                  'packages': [{'name': JS_ROW['name'], 'version': JS_ROW['version'],
                                'matching_lock_paths': JS_ROW['matching_lock_paths'],
                                'npm_integrity': NPM_PIN, 'notices': [NOTICE_ROW]}]}
        return [pin.path, *self.json_file(pin.revision + '-receipt', stock),
                *self.json_file(pin.revision + '-backend', pg), *self.json_file(pin.revision + '-js', js),
                *self.json_file(pin.revision + '-vendor', vendor), self.npm_lock]

    def mutate(self, index, operation):
        args = list(self.delta_args)
        snapshot = json.loads(args[index].read_bytes())
        operation(snapshot)
        args[index:index + 2] = self.json_file('altered', snapshot)
        return args

    def test_full_delta_same_proven_components_with_distinct_release_identity(self):
        a, b = build_bom(*self.full_args), build_bom(*self.delta_args)
        self.assertEqual(a['components'], b['components'])
        self.assertNotEqual(a['metadata'], b['metadata'])
        self.assertEqual(b, build_bom(*self.delta_args))
        self.assertEqual(b['compositions'][0]['aggregate'], 'incomplete')
        self.assertNotIn('dependencies', b)
        wheel = next(c for c in b['components'] if c['purl'].startswith('pkg:pypi/'))
        npm = next(c for c in b['components'] if c['purl'].startswith('pkg:npm/'))
        self.assertEqual(wheel['hashes'][0]['alg'], 'SHA-256')
        self.assertEqual(npm['hashes'][0]['alg'], 'SHA-512')
        notices = json.loads(next(p['value'] for p in npm['properties'] if p['name'] == 'qunxue:vendor:root_notices'))
        self.assertEqual(base64.b64decode(notices[0]['content_base64']), NOTICE)

    def test_cannot_mix_archive_or_baseline_evidence(self):
        mixed = list(self.delta_args)
        mixed[7:9] = self.full_args[7:9]
        with self.assertRaisesRegex(ValueError, 'different release archive or revision'):
            build_bom(*mixed)
        with self.assertRaisesRegex(ValueError, 'different baseline resolution'):
            build_bom(*self.mutate(7, lambda d: d.update(baseline_artifacts=[])))

    def test_vendor_coverage_missing_duplicate_and_wrong_context_are_rejected(self):
        for substitute in ([], [deepcopy(JS_ROW), deepcopy(JS_ROW)]):
            with self.subTest(substitute=substitute), self.assertRaisesRegex(ValueError, 'Vendor package coverage'):
                build_bom(*self.mutate(7, lambda d: d.update(packages=substitute)))
        with self.assertRaisesRegex(ValueError, 'differs from the verified JS context'):
            build_bom(*self.mutate(7, lambda d: d.update(frontend_source_sha256='f' * 64)))

    def test_vendor_notice_original_bytes_and_target_npm_integrity_are_checked(self):
        with self.assertRaisesRegex(ValueError, 'notice content does not match'):
            build_bom(*self.mutate(7, lambda d: d['packages'][0]['notices'][0].update(size=1)))
        with self.assertRaisesRegex(ValueError, 'archive integrity differs'):
            build_bom(*self.mutate(7, lambda d: d['packages'][0].update(npm_integrity='sha512-broken')))

    def test_mismatch_of_wheel_js_or_compiler_evidence_fails(self):
        for index, mutate, reason in (
            (3, lambda d: d['wheels'][0].update(wheel_sha256='f' * 64), 'Wheel inventory differs'),
            (5, lambda d: d['frontend_files'].update({'index.html': 'f' * 64}), 'Frontend bytes'),
            (5, lambda d: d['build_tools'].update(vite='8.1.4'), 'compiler versions'),
        ):
            with self.subTest(reason=reason), self.assertRaisesRegex(ValueError, reason):
                build_bom(*self.mutate(index, mutate))

    def test_cli_returns_no_output_on_missing_or_tampered_vendor_evidence(self):
        archive, rec, rsha, wheel, wsha, js, jsha, vd, vsha, lock = self.delta_args
        cmd = [sys.executable, '-B', str(ROOT / 'tools/export_release_bom.py'), '--archive', str(archive),
               '--receipt', str(rec), rsha, '--backend', str(wheel), wsha, '--frontend', str(js), jsha,
               '--npm-lock', str(lock)]
        vd.write_bytes(vd.read_bytes() + b' ')
        for path in (vd, self.root / 'missing'):
            with self.subTest(path=path):
                result = subprocess.run(cmd + ['--vendor', str(path), vsha], capture_output=True)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, b'')
                expected = b'Frontend vendor evidence SHA-256 mismatch' if path == vd else b'No such file'
                self.assertIn(expected, result.stderr)


if __name__ == '__main__':
    unittest.main()
