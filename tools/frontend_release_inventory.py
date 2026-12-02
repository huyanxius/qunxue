#!/usr/bin/env python3
"""Collect offline license evidence for JavaScript chunks proven to match a Qunxue release."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'deploy'))
from check_release_chain import ArtifactPin, materialize_release, sha256
from release_scope import frontend_fingerprint

PROBE = Path(__file__).with_name('frontend_release_probe.mjs').resolve()
SIDECAR = '.vite/qunxue-private-license-evidence.json'
SHA = r'[0-9a-f]{40}'


def checkout_head(checkout, manifest):
    found = subprocess.check_output(
        ['git', 'rev-parse', '--show-toplevel', 'HEAD'], cwd=checkout, text=True).splitlines()
    if len(found) != 2 or Path(found[0]).resolve() != checkout.resolve() or not re.fullmatch(SHA, found[1]):
        raise ValueError('Expected the root of a trusted Qunxue source checkout')
    head = found[1]
    if subprocess.run(['git', 'diff', '--quiet', head, '--', 'frontend'], cwd=checkout).returncode:
        raise ValueError('Tracked frontend inputs in the trusted checkout are not clean')
    if frontend_fingerprint(checkout, head) != manifest.get('frontend_source_sha256'):
        raise ValueError('Trusted frontend source fingerprint differs from the release')
    return head


def run_probe(frontend, out_dir, versions_path):
    subprocess.run(['node', str(PROBE), str(frontend), str(out_dir), str(versions_path)],
                   cwd=frontend, stdout=sys.stderr, check=True)


def compare_files(out_dir, expected):
    actual = {}
    for path in out_dir.rglob('*'):
        key = path.relative_to(out_dir).as_posix()
        if path.is_symlink():
            raise ValueError('Rebuilt output contains an unexpected filesystem link: ' + key)
        if path.is_file() and key != SIDECAR:
            actual[key] = sha256(path)
    mismatches = sorted(name for name in set(actual) | set(expected) if actual.get(name) != expected.get(name))
    if mismatches:
        raise ValueError(f'{len(mismatches)} rebuilt frontend file(s) differ from the release: '
                         + ', '.join(mismatches[:4]))
    return dict(sorted(actual.items()))


def verified_licenses(raw, lock):
    packages = {}
    for path, package in lock['packages'].items():
        if path.startswith('node_modules/') or '/node_modules/' in path:
            name = package.get('name') or path.split('node_modules/')[-1]
            packages.setdefault((name, package.get('version')), []).append((path, package.get('license')))
    rows = {}
    if not isinstance(raw, list) or not raw:
        raise ValueError('Missing or empty Vite chunk license evidence')
    for entry in raw:
        name, version = entry['name'], entry['version']
        identifier, text = entry.get('identifier'), entry.get('text')
        key = (name, version)
        if (not isinstance(name, str) or not name or not isinstance(version, str) or not version
                or identifier is not None and not isinstance(identifier, str)
                or text is not None and not isinstance(text, str)
                or key in rows):
            raise ValueError('Invalid or duplicate Vite chunk package row')
        matching = [path for path, declared in packages.get(key, []) if declared == identifier]
        if not matching:
            raise ValueError(f'Vite chunk package name/version/license differs from the lock: {name}@{version}')
        rows[key] = {'name': name, 'version': version, 'license_identifier': identifier,
                     'vite_license_text': text, 'matching_lock_paths': sorted(matching)}
    return [rows[key] for key in sorted(rows)]


def inventory(checkout, target, baselines=()):
    checkout = checkout.resolve()
    with materialize_release(target, baselines) as (stage, manifest):
        head = checkout_head(checkout, manifest)
        frontend = checkout / 'frontend'
        lock_bytes = (frontend / 'package-lock.json').read_bytes()
        lock = json.loads(lock_bytes)
        source_revision = manifest.get('frontend_revision', manifest['revision'])
        if not isinstance(source_revision, str) or not re.fullmatch(SHA, source_revision):
            raise ValueError('Missing or invalid artifact frontend revision')
        expected = {path.removeprefix('frontend/'): value for path, value in manifest['files'].items()
                    if path.startswith('frontend/')}
        if 'index.html' not in expected or SIDECAR in expected:
            raise ValueError('Expected normal release frontend output without the private evidence sidecar')
        with tempfile.TemporaryDirectory(prefix='qunxue-frontend-license-') as tmp:
            out_dir = Path(tmp) / 'dist'
            versions_path = Path(tmp) / 'versions.json'
            run_probe(frontend, out_dir, versions_path)
            verified_files = compare_files(out_dir, expected)
            versions = json.loads(versions_path.read_bytes())
            if any(versions.get(name) != lock['packages']['node_modules/' + name].get('version')
                   for name in ('vite', 'rolldown')):
                raise ValueError('Installed Vite or Rolldown version differs from the checkout lock')
            rows = verified_licenses(json.loads((out_dir / SIDECAR).read_bytes()), lock)
        return {
            'schema_version': 1, 'scope': 'vite-js-chunk-license-evidence',
            'artifact_sha256': target.sha256, 'revision': target.revision,
            'baseline_artifacts': [{'revision': pin.revision, 'sha256': pin.sha256} for pin in baselines],
            'manifest_sha256': sha256(stage / 'release.json'),
            'checkout_revision': head, 'frontend_revision': source_revision,
            'frontend_source_sha256': manifest['frontend_source_sha256'],
            'frontend_lock_sha256': hashlib.sha256(lock_bytes).hexdigest(),
            'build_tools': versions, 'frontend_files': verified_files, 'packages': rows,
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--checkout', type=Path, default=ROOT, help='Trusted repository root with locked frontend dependencies installed')
    parser.add_argument('--artifact', type=Path, required=True)
    parser.add_argument('--revision', required=True)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--baseline', nargs=3, action='append', default=[],
                        metavar=('ARCHIVE', 'REVISION', 'SHA256'))
    args = parser.parse_args()
    target = ArtifactPin(args.artifact, args.sha256, args.revision)
    baselines = tuple(ArtifactPin(Path(path), digest, revision) for path, revision, digest in args.baseline)
    try:
        report = inventory(args.checkout, target, baselines)
    except (ValueError, KeyError, TypeError, OSError, EOFError, RuntimeError, tarfile.TarError,
            subprocess.CalledProcessError) as error:
        parser.exit(1, 'Frontend release inventory: ' + str(error) + '\n')
    print(json.dumps(report, indent=2, sort_keys=True))


if __name__ == '__main__':
    main()
