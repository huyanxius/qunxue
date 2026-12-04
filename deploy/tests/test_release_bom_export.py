import base64
from contextlib import redirect_stdout
from copy import deepcopy
from hashlib import sha256, sha512
from io import BytesIO, StringIO
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'tools'), str(ROOT / 'deploy')]
from build_release import NOTICE_ROOT, NOTICE_SOURCES, package
from check_release_chain import ArtifactPin, materialize_release, receipt
from export_release_bom import (
    INLINE_WITNESS_SCOPE,
    NOTICE_LIMIT,
    bind_project_notices,
    build_bom,
)

FULL = 'a' * 40
DELTA = 'b' * 40
SOURCE_SHA = 'c' * 64
BACKEND_SHA = 'd' * 64
WHEEL = 'wheelhouse/fixture-1.2.3-py3-none-any.whl'
NOTICE = b'fixture notice\r\n'
NOTICE_PROPERTY = 'qunxue:project_notices:committed_files'
INLINE_PIN = 'qunxue:frontend_inline_witness_sha256'
INLINE_SCOPE = 'qunxue:frontend_inline_witness_scope'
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

    def evidence(self, pin, bases=(), *, label=None):
        with materialize_release(pin, bases) as (stage, m):
            stock = receipt(stage, m, pin, bases)
        scope = {'schema_version': 1, 'revision': stock['revision'], 'artifact_sha256': pin.sha256,
                 'baseline_artifacts': stock['baseline_archives']}
        browser = {'manifest_sha256': stock['manifest_sha256'],
                   'frontend_revision': m.get('frontend_revision', pin.revision),
                   'frontend_source_sha256': m['frontend_source_sha256'], 'frontend_lock_sha256': self.lock_sha}
        pg = {**scope, 'scope': 'backend-python-wheels', 'offline_lock_sha256': m['files']['requirements.lock'],
              'source_lock_sha256': m['dependency_lock_sha256'], 'python': m['python'], 'platform': m['platform'],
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
        label = label or pin.revision
        return [pin.path, *self.json_file(label + '-receipt', stock),
                *self.json_file(label + '-backend', pg), *self.json_file(label + '-js', js),
                *self.json_file(label + '-vendor', vendor), self.npm_lock]

    def git(self, repo, *args):
        env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
        env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull)
        return subprocess.run(['git', '-C', str(repo), *args], env=env, check=True, capture_output=True).stdout

    def stock_notices(self, *, inline=False):
        repo = self.root / 'checkout'
        inline_sources = {}
        if inline:
            lock = json.loads(self.npm_lock.read_bytes())
            lock['packages']['node_modules/@paper-design/shaders'] = {'version': '0.0.78', 'integrity': NPM_PIN}
            self.npm_lock, self.lock_sha = self.json_file('inline-npm.lock.json', lock)
            inline_sources = {
                'frontend/package-lock.json': self.npm_lock.read_bytes(),
                'frontend/dist/assets/noise.js': b'const noise="data:image/png;base64,c25hcA=="',
                'frontend/dist/assets/pixel.js': b'const pixel="data:image/gif;base64,dGlueQ=="',
                'frontend/dist/assets/other.css': b'body{color:red}',
            }
        for name, body in {
            **inline_sources,
            **{name: ('fixture for ' + name + '\\r\\n').encode() for name in NOTICE_SOURCES},
            'frontend/dist/index.html': self.files['frontend/index.html'],
            'frontend/dist/assets/out.js': self.files['frontend/assets/out.js'],
            'backend/src/example.py': self.files['backend/src/example.py'],
            'backend/uv.lock': b'# synthetic lock',
            'deploy/migration-policy.json': self.files['deploy/migration-policy.json'],
        }.items():
            path = repo / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(body)
        self.git(repo, 'init', '-q')
        self.git(repo, 'config', 'core.fileMode', 'true')
        (repo / 'NOTICE').chmod(0o755)
        wheels = self.root / 'wheelhouse'
        wheels.mkdir()
        (self.root / WHEEL).write_bytes(self.files[WHEEL])
        requirements = self.root / 'requirements.lock'
        requirements.write_bytes(self.files['requirements.lock'])

        def make_release(name, baseline=None):
            self.git(repo, 'add', '--', 'backend', 'deploy', *NOTICE_SOURCES,
                     *(['frontend/package-lock.json'] if inline else []))
            self.git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
                     'commit', '-qm', name)
            revision = self.git(repo, 'rev-parse', 'HEAD').decode().strip()
            output = self.root / (name + '.tar.gz')
            with patch.dict(os.environ, {'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': os.devnull}, clear=True):
                with redirect_stdout(StringIO()):
                    package(repo, wheels, requirements, output, revision, baseline=baseline)
            return ArtifactPin(output, digest(output.read_bytes()), revision)

        full = make_release('stock-full')
        baseline = self.root / 'baseline.json'
        self.assertTrue(self.git(repo, 'ls-tree', full.revision, '--', 'NOTICE').startswith(b'100755 '))
        with tarfile.open(full.path) as archive:
            baseline.write_bytes(archive.extractfile('release.json').read())
        (repo / 'backend/src/example.py').write_bytes(b'# after fixture')
        changed = 'docs/third-party-notices.md'
        self.assertIn(changed, NOTICE_SOURCES)
        (repo / changed).write_bytes(b'new attribution on target commit\\r\\n')
        return repo, full, make_release('stock-delta', baseline), changed

    def repin(self, pin, label, revised):
        with tarfile.open(pin.path) as archive:
            contents = {member.name: archive.extractfile(member).read() for member in archive}
        manifest = json.loads(contents.pop('release.json'))
        revised(contents, manifest)
        contents['release.json'] = json.dumps(manifest, sort_keys=True).encode()
        output = self.root / (label + '.tar.gz')
        with tarfile.open(output, 'w:gz') as archive:
            for name, body in sorted(contents.items()):
                member = tarfile.TarInfo(name)
                member.size = len(body)
                archive.addfile(member, BytesIO(body))
        return ArtifactPin(output, digest(output.read_bytes()), pin.revision)

    def cli(self, args, checkout=None, *, exporter=ROOT / 'tools/export_release_bom.py', inline=(), extra=()):
        archive, rec, rsha, wheel, wsha, js, jsha, vd, vsha, lock = args
        cmd = [sys.executable, '-B', str(exporter), '--archive', str(archive),
               '--receipt', str(rec), rsha, '--backend', str(wheel), wsha, '--frontend', str(js), jsha,
               '--vendor', str(vd), vsha, '--npm-lock', str(lock)]
        if checkout is not None:
            cmd += ['--notice-checkout', str(checkout)]
        if inline:
            witness, pin, repo = inline
            cmd += ['--inline-witness', str(witness), pin, '--inline-frontend-checkout', str(repo)]
        return subprocess.run([*cmd, *extra], capture_output=True, check=False)

    def inline_case(self):
        repo, full, delta, _ = self.stock_notices(inline=True)
        args = self.evidence(full)
        js = json.loads(args[5].read_bytes())
        files = js['frontend_files']
        tree = self.git(repo, 'rev-parse', full.revision + ':frontend').decode().strip()
        module = {'package': '@paper-design/shaders', 'version': '0.0.78', 'integrity': NPM_PIN,
                  'member': 'package/dist/get-shader-noise-texture.js', 'member_sha256': digest(b'fixture module'),
                  'export': 'getShaderNoiseTexture'}
        cases = [{'file': path, 'chunk_sha256': files[path], 'mime': mime, 'byte_offset': offset,
                  'size': len(payload), 'payload_sha256': digest(payload), 'module': origin}
                 for path, mime, offset, payload, origin in (
                     ('assets/noise.js', 'image/png', 13, b'snap', module),
                     ('assets/pixel.js', 'image/gif', 13, b'tiny', None),
                 )]
        report = {'schema_version': 1, 'scope': INLINE_WITNESS_SCOPE,
                  'frontend_revision': full.revision, 'frontend_tree': tree,
                  'frontend_lock_sha256': self.lock_sha, 'build_tools': js['build_tools'],
                  'frontend_files': files, 'literals': cases}
        return repo, full, delta, args, report

    def test_inline_witness_full_and_retained_frontend_delta(self):
        repo, full, delta, args, report = self.inline_case()
        witness, sha = self.json_file('inline-witness.json', report)
        # Worktree-only bytes, or the newer target revision of backend-only
        # deltas, are not authorities for the historical committed build.
        (repo / 'frontend/package-lock.json').write_bytes(b'not a committed lock')
        for pin, inputs in ((full, args), (delta, self.evidence(delta, [full]))):
            with self.subTest(revision=pin.revision):
                default, bound = self.cli(inputs), self.cli(inputs, inline=(witness, sha, repo))
                self.assertEqual(default.returncode, 0, default.stderr)
                self.assertEqual(bound.returncode, 0, bound.stderr)
                self.assertEqual(default.stdout, self.cli(inputs).stdout)
                self.assertEqual(digest(pin.path.read_bytes()), pin.sha256)
                out = json.loads(bound.stdout)
                props = out['metadata']['properties']
                inline = {p['name']: p['value'] for p in props if p['name'] in {INLINE_PIN, INLINE_SCOPE}}
                self.assertEqual(inline, {INLINE_PIN: sha,
                                          INLINE_SCOPE: 'pinned module observation for PNG; final GIF origin unknown'})
                props[:] = [p for p in props if p['name'] not in inline]
                self.assertEqual(out, json.loads(default.stdout))
                for hidden in (str(repo), str(witness), 'getShaderNoiseTexture', 'base64,c25hcA=='):
                    self.assertNotIn(hidden.encode(), bound.stdout)
                with tarfile.open(pin.path) as archive:
                    self.assertFalse(any('inline-witness' in name or name.endswith('.map') for name in archive.getnames()))

    def test_inline_witness_rejects_repinned_extra_missing_and_nonliteral_css_byte(self):
        repo, full, _, _, report = self.inline_case()
        witness, sha = self.json_file('stale-witness.json', report)

        def extra(contents, manifest):
            path = 'frontend/assets/extra.css'
            contents[path] = b'body{}'
            manifest['files'][path] = digest(contents[path])

        def missing(contents, manifest):
            path = 'frontend/assets/other.css'
            del contents[path], manifest['files'][path]

        def byte_changed(contents, manifest):
            path = 'frontend/assets/other.css'
            before = contents[path]
            contents[path] = before.replace(b'red', b'xed')
            self.assertEqual(len(before), len(contents[path]))
            self.assertEqual(sum(old != new for old, new in zip(before, contents[path], strict=True)), 1)
            manifest['files'][path] = digest(contents[path])

        for revise in (extra, missing, byte_changed):
            with self.subTest(case=revise.__name__):
                # Repin each different archive and independently create all the
                # ordinary evidence again. Only the old witness remains.
                pin = self.repin(full, 'inline-' + revise.__name__, revise)
                args = self.evidence(pin, label=revise.__name__)
                plain, bound = self.cli(args), self.cli(args, inline=(witness, sha, repo))
                self.assertEqual(plain.returncode, 0, plain.stderr)
                self.assertEqual(bound.returncode, 1, bound.stderr)
                self.assertEqual(bound.stdout, b'')
                self.assertIn(b'complete frontend file map', bound.stderr)

    def test_inline_witness_rejects_wrong_tree_build_lock_and_an_upgraded_gif(self):
        repo, full, delta, args, report = self.inline_case()
        cases = (
            (dict(report, frontend_tree='f' * 40), b'pinned frontend tree'),
            (dict(report, frontend_revision=delta.revision), b'different frontend build revision'),
            (dict(report, frontend_lock_sha256='e' * 64), b'verified npm lock'),
            (dict(report, build_tools={**report['build_tools'], 'vite': '0.0.0'}), b'verified build tools'),
            (dict(report, literals=[report['literals'][0],
                                    dict(report['literals'][1], module=report['literals'][0]['module'])]), b'remain unresolved'),
            (dict(report, literals=[dict(report['literals'][0], chunk_sha256='e' * 64), report['literals'][1]]), b'pinned chunk'),
        )
        for i, (wrong, reason) in enumerate(cases):
            with self.subTest(reason=reason):
                witness, sha = self.json_file('wrong-witness-' + str(i) + '.json', wrong)
                out = self.cli(args, inline=(witness, sha, repo))
                self.assertEqual(out.returncode, 1, out.stderr)
                self.assertEqual(out.stdout, b'')
                self.assertIn(reason, out.stderr)

        # Even a freshly repinned lock/report pair is not the lock read
        # directly from the archive-selected Git object.
        lock = json.loads(self.npm_lock.read_bytes())
        lock['name'] = 'different synthetic lock, same dependencies'
        self.npm_lock, self.lock_sha = self.json_file('repinned-lock.json', lock)
        args = self.evidence(full, label='repinned-lock')
        witness, sha = self.json_file('repinned-lock-witness.json', dict(report, frontend_lock_sha256=self.lock_sha))
        self.assertEqual(self.cli(args).returncode, 0)
        out = self.cli(args, inline=(witness, sha, repo))
        self.assertEqual(out.returncode, 1, out.stderr)
        self.assertEqual(out.stdout, b'')
        self.assertIn(b'Verified npm lock differs from the pinned frontend commit', out.stderr)

    def test_inline_witness_will_not_bind_a_map_even_when_every_pin_agrees(self):
        repo, full, _, _, report = self.inline_case()
        path = 'frontend/assets/noise.js.map'
        body = b'{"version":3,"sources":[],"names":[],"mappings":""}'

        def add_map(contents, manifest):
            contents[path] = body
            manifest['files'][path] = digest(body)

        archive = self.repin(full, 'with-map', add_map)
        args = self.evidence(archive, label='with-map')
        report['frontend_files'][path.removeprefix('frontend/')] = digest(body)
        witness, sha = self.json_file('with-map-witness.json', report)
        self.assertEqual(self.cli(args).returncode, 0)
        out = self.cli(args, inline=(witness, sha, repo))
        self.assertEqual(out.returncode, 1, out.stderr)
        self.assertEqual(out.stdout, b'')
        self.assertIn(b'without private build metadata', out.stderr)

    def test_inline_witness_checksum_and_schema_errors_do_not_echo_private_inputs(self):
        repo, _, _, args, report = self.inline_case()
        secure = 'private-local-placeholder'
        fake = self.root / f'{secure}.json'
        fake.write_bytes(('{"' + secure + '": 1, "' + secure + '": 2}').encode())
        original, original_sha = self.json_file('inline.json', report)
        attempts = (
            self.cli(args, inline=(fake, original_sha, repo)),
            self.cli(args, inline=(fake, digest(fake.read_bytes()), repo)),
            self.cli(args, inline=(self.root / secure / 'absent.json', original_sha, repo)),
            self.cli(args, extra=('--inline-witness', str(original), original_sha)),
            self.cli(args, extra=('--inline-frontend-checkout', str(repo))),
        )
        for out in attempts:
            self.assertNotEqual(out.returncode, 0)
            self.assertEqual(out.stdout, b'')
            self.assertNotIn(secure.encode(), out.stderr)

    def test_project_notice_binding_stock_full_and_delta_agrees_with_target_commit(self):
        repo, full, delta, changed = self.stock_notices()
        expected_paths = {f'{NOTICE_ROOT}/{name}' for name in NOTICE_SOURCES}
        changed_path = f'{NOTICE_ROOT}/{changed}'
        with tarfile.open(delta.path) as archive:
            manifest = json.load(archive.extractfile('release.json'))
            self.assertEqual(expected_paths.intersection(archive.getnames()), {changed_path})
            self.assertEqual(expected_paths.intersection(manifest['payload']), {changed_path})
            self.assertEqual(expected_paths.intersection(manifest['files']), expected_paths)
            self.assertEqual(manifest['frontend_revision'], full.revision)
        for pin, bases in ((full, ()), (delta, (full,))):
            with self.subTest(revision=pin.revision):
                args = self.evidence(pin, bases)
                default, verified = self.cli(args), self.cli(args, repo)
                self.assertEqual(default.returncode, 0, default.stderr)
                self.assertEqual(verified.returncode, 0, verified.stderr)
                self.assertEqual(verified.stdout, self.cli(args, repo).stdout)
                bom = json.loads(verified.stdout)
                properties = bom['metadata']['properties']
                prop = next(row for row in properties if row['name'] == NOTICE_PROPERTY)
                rows = json.loads(prop['value'])
                self.assertEqual([row['path'] for row in rows], sorted(expected_paths))
                for row in rows:
                    source = row['path'].removeprefix(NOTICE_ROOT + '/')
                    blob = self.git(repo, 'show', pin.revision + ':' + source)
                    self.assertEqual(row, {
                        'path': row['path'],
                        'git_blob': self.git(repo, 'rev-parse', pin.revision + ':' + source).decode().strip(),
                        'size': len(blob),
                        'sha256': digest(blob),
                    })
                properties.remove(prop)
                self.assertEqual(bom, json.loads(default.stdout))

    def test_project_notice_binding_detects_independently_repinned_gaps(self):
        repo, full, delta, changed = self.stock_notices()
        first, second = f'{NOTICE_ROOT}/LICENSE', f'{NOTICE_ROOT}/NOTICE'
        changed_path = f'{NOTICE_ROOT}/{changed}'

        def omit(contents, manifest):
            del contents[first], manifest['files'][first]

        def swap(contents, manifest):
            contents[first], contents[second] = contents[second], contents[first]
            manifest['files'].update({path: digest(contents[path]) for path in (first, second)})

        def reuse_old_notice(contents, manifest):
            del contents[changed_path]
            manifest['payload'].remove(changed_path)
            manifest['files'][changed_path] = digest(self.git(repo, 'show', full.revision + ':' + changed))

        for pin, bases, revise, reason in (
            (full, (), omit, b'lacks a project notice'),
            (full, (), swap, b'project notice differs from the pinned commit'),
            (delta, (full,), reuse_old_notice, b'project notice differs from the pinned commit'),
        ):
            with self.subTest(case=revise.__name__):
                # A new archive pin and all new evidence pins still prove only the
                # bytes of this particular synthetic archive, not its notice source.
                repinned = self.repin(pin, revise.__name__, revise)
                args = self.evidence(repinned, bases, label=revise.__name__)
                default, verified = self.cli(args), self.cli(args, repo)
                self.assertEqual(default.returncode, 0, default.stderr)
                self.assertEqual(verified.returncode, 1, verified.stderr)
                self.assertEqual(verified.stdout, b'')
                self.assertIn(reason, verified.stderr)

    def test_project_notice_binding_ignores_worktree_and_replacement_objects(self):
        repo, full, delta, changed = self.stock_notices()
        args = self.evidence(full)
        expected = self.cli(args, repo)
        self.assertEqual(expected.returncode, 0, expected.stderr)
        earlier = self.git(repo, 'show', full.revision + ':' + changed)
        (repo / changed).write_bytes(b'uncommitted change in the verifier checkout')
        self.git(repo, 'replace', full.revision, delta.revision)
        self.assertNotEqual(self.git(repo, 'show', full.revision + ':' + changed), earlier)
        self.assertEqual(self.cli(args, repo).stdout, expected.stdout)
        with patch.dict(os.environ, {
            'GIT_DIR': str(self.root / 'not-the-repository'),
            'GIT_WORK_TREE': str(self.root),
            'GIT_CONFIG_COUNT': '1',
            'GIT_CONFIG_KEY_0': 'core.worktree',
            'GIT_CONFIG_VALUE_0': str(self.root),
        }):
            self.assertEqual(self.cli(args, repo).stdout, expected.stdout)

    def test_project_notice_binding_requires_a_root_commit_and_bounded_regular_blobs(self):
        repo, full, _, _ = self.stock_notices()
        with self.assertRaisesRegex(ValueError, 'Expected the root'):
            bind_project_notices(repo / 'docs', full.revision, {})
        with self.assertRaisesRegex(ValueError, 'Could not read the pinned project notices'):
            bind_project_notices(repo, 'f' * 40, {})
        self.git(repo, 'config', 'core.worktree', str(self.root))
        with self.assertRaisesRegex(ValueError, 'Expected the root'):
            bind_project_notices(repo, full.revision, {})
        self.git(repo, 'config', '--unset', 'core.worktree')
        self.git(repo, 'checkout', '--detach', full.revision)
        (repo / 'LICENSE').unlink()
        (repo / 'LICENSE').symlink_to('NOTICE')
        self.git(repo, 'add', '--', 'LICENSE')
        self.git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'link')
        revision = self.git(repo, 'rev-parse', 'HEAD').decode().strip()
        with self.assertRaisesRegex(ValueError, 'Expected a committed regular project notice: LICENSE'):
            bind_project_notices(repo, revision, {})
        (repo / 'LICENSE').unlink()
        (repo / 'LICENSE').write_bytes(b'x' * (NOTICE_LIMIT + 1))
        self.git(repo, 'add', '--', 'LICENSE')
        self.git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'too large')
        revision = self.git(repo, 'rev-parse', 'HEAD').decode().strip()
        with self.assertRaisesRegex(ValueError, 'Oversized committed project notice: LICENSE'):
            bind_project_notices(repo, revision, {f'{NOTICE_ROOT}/LICENSE': ''})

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
        args = list(self.delta_args)
        vd = args[7]
        vd.write_bytes(vd.read_bytes() + b' ')
        for path in (vd, self.root / 'missing'):
            with self.subTest(path=path):
                args[7] = path
                result = self.cli(args)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, b'')
                expected = b'Frontend vendor evidence SHA-256 mismatch' if path == vd else b'No such file'
                self.assertIn(expected, result.stderr)


if __name__ == '__main__':
    unittest.main()
