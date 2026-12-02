#!/usr/bin/env python3
"""Reproduce and verify byte-identical, non-code frontend asset origins offline."""
import argparse
import gzip
import hashlib
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import subprocess
import sys
import tarfile
import tempfile

from frontend_release_inventory import (
    ArtifactPin, ROOT, SIDECAR, checkout_head, compare_files, materialize_release, sha256,
)
from frontend_vendor_notices import MAX_EXPANDED_BYTES, MAX_MEMBERS, cached_bytes

PROBE = Path(__file__).with_name('frontend_asset_origin_probe.mjs').resolve()
MAX_ASSET = 16 * 1024 ** 2
CODE_SUFFIXES = {'.css', '.html', '.js', '.mjs', '.cjs', '.map'}


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def safe(path):
    return (isinstance(path, str) and bool(path)
            and not any(part in {'', '.', '..'} for part in path.split('/'))
            and not any(c in '\\:' or ord(c) < 32 for c in path))


def sha(content):
    return hashlib.sha256(content).hexdigest()


def git(repo, *args):
    return subprocess.check_output(['git', *args], cwd=repo)


def tracked_bytes(repo, rev, source):
    require(safe(source), 'Unsafe Git asset source path')
    path = 'frontend/' + source
    rows = git(repo, '--literal-pathspecs', 'ls-tree', '-z', rev, '--', path).split(b'\0')
    require(len(rows) == 2 and rows[0].startswith((b'100644 blob ', b'100755 blob '))
            and rows[0].split(b'\t', 1)[1].decode() == path, 'No exact regular tracked source: ' + source)
    blob = rev + ':' + path
    require(int(git(repo, 'cat-file', '-s', blob)) <= MAX_ASSET, 'Tracked source exceeds proof bound: ' + source)
    return git(repo, 'show', blob)


def from_npm(origin, packages, cache):
    require(cache is not None and cache.is_dir(), '--npm-cache is required for source ' + origin)
    matches = [p for p in packages if p.startswith('node_modules/') and origin.startswith(p + '/')]
    require(matches, 'No exact npm lock entry for ' + origin)
    location = max(matches, key=len)
    locked = packages[location]
    rel = origin[len(location) + 1:]
    require(safe(rel) and rel != 'package.json', 'Unsafe npm asset member')
    label = locked.get('name') or location.split('node_modules/')[-1]
    data = cached_bytes(cache, locked['integrity'], label)
    with gzip.GzipFile(fileobj=BytesIO(data)) as archive:
        expanded = archive.read(MAX_EXPANDED_BYTES + 1)
    require(len(expanded) <= MAX_EXPANDED_BYTES, 'Npm asset archive exceeds expanded proof bound')
    wanted, found = {'package/package.json', 'package/' + rel}, {}
    with tarfile.open(fileobj=BytesIO(expanded), mode='r|') as tar:
        for count, item in enumerate(tar):
            require(count < MAX_MEMBERS, 'Npm asset archive exceeds member bound')
            if item.name in wanted:
                require(item.name not in found and item.isfile() and not item.issparse()
                        and 0 <= item.size <= MAX_ASSET, 'Unsafe or duplicate npm original asset')
                found[item.name] = tar.extractfile(item).read()
    require(set(found) == wanted, 'Npm original asset missing for ' + origin)
    inner = json.loads(found['package/package.json'])
    require((inner['name'], inner['version']) == (label, locked['version']), 'Npm archive package identity differs')
    return found['package/' + rel], {'type': 'npm-original-copy', 'package': label,
                                    'version': locked['version'], 'integrity': locked['integrity']}


def copied_assets(checkout, head, lock, expected, observer, cache):
    public = observer['publicDir']
    require(public is None or safe(public), 'Resolved public root is outside the supported checkout')
    public_root = checkout / 'frontend' / public if public else None
    if public_root is not None:
        require(public_root.resolve().is_relative_to(checkout / 'frontend'), 'Resolved public root escapes checkout')
    pending = {row['file']: row for row in observer['assets']}
    require(len(pending) == len(observer['assets']) and set(pending) <= set(expected),
            'Duplicate or unshipped Vite asset observation')
    copies = []
    for output, digest in sorted(expected.items()):
        require(safe(output), 'Unsafe materialized asset path')
        if PurePosixPath(output).suffix.lower() in CODE_SUFFIXES:
            continue
        row = pending.get(output)
        public_candidate = public_root / output if public_root else None
        present = public_candidate is not None and (public_candidate.exists() or public_candidate.is_symlink())
        require(not (present and row), 'Public and bundled origins collide: ' + output)
        if row is None:
            require(present, 'Non-bundle asset has no verified public source: ' + output)
            require(public_candidate.is_file() and not public_candidate.is_symlink()
                    and public_candidate.resolve().is_relative_to(public_root),
                    'Public copy must resolve to a regular source within publicDir')
            origin = public + '/' + output
            content, details = tracked_bytes(checkout, head, origin), {'type': 'git-public-copy'}
        else:
            require(row['sha256'] == digest, 'Vite asset differs from final release bytes: ' + output)
            sources = row['originals']
            require(isinstance(sources, list) and len(sources) == 1 and safe(sources[0]),
                    'Unknown or ambiguous emitted asset origin: ' + output)
            origin = sources[0]
            if origin.startswith('node_modules/'):
                content, details = from_npm(origin, lock['packages'], cache)
            else:
                content, details = tracked_bytes(checkout, head, origin), {'type': 'git-bundled-copy'}
        require(sha(content) == digest, 'Candidate original is not byte-identical: ' + output)
        copies.append({'output': output, 'source': origin, 'sha256': digest, **details})
    return copies


def run_probe(frontend, out, receipt):
    subprocess.run(['node', str(PROBE), str(frontend), str(out), str(receipt)],
                   cwd=frontend, stdout=sys.stderr, check=True)


def inventory(checkout, target, baselines=(), cache=None):
    checkout = checkout.resolve()
    with materialize_release(target, baselines) as (stage, manifest):
        head = checkout_head(checkout, manifest)
        lock_bytes = tracked_bytes(checkout, head, 'package-lock.json')
        lock = json.loads(lock_bytes)
        expected = {p.removeprefix('frontend/'): digest for p, digest in manifest['files'].items()
                    if p.startswith('frontend/')}
        require('index.html' in expected and SIDECAR not in expected, 'Expected normal release frontend output')
        with tempfile.TemporaryDirectory(prefix='qunxue-asset-origins-') as temp:
            out, receipt = Path(temp) / 'dist', Path(temp) / 'origins.json'
            run_probe(checkout / 'frontend', out, receipt)
            require(not (out / SIDECAR).exists(), 'Unexpected private sidecar in normal build')
            compare_files(out, expected)
            observer = json.loads(receipt.read_bytes())
        require(all(observer[tool] == lock['packages']['node_modules/' + tool]['version']
                    for tool in ('vite', 'rolldown')), 'Vite or Rolldown differs from the npm lock')
        copies = copied_assets(checkout, head, lock, expected, observer, cache)
        return {'schema_version': 1, 'scope': 'reproduced-non-code-byte-identical-asset-origins',
                'excludes': ['CSS, HTML, JS and source maps', 'inlined content',
                             'copyright, ownership and license conclusions'],
                'revision': target.revision, 'artifact_sha256': target.sha256,
                'baseline_artifacts': [{'revision': p.revision, 'sha256': p.sha256} for p in baselines],
                'manifest_sha256': sha256(stage / 'release.json'),
                'checkout_revision': head, 'frontend_revision': manifest.get('frontend_revision', target.revision),
                'frontend_source_sha256': manifest['frontend_source_sha256'],
                'frontend_lock_sha256': sha(lock_bytes),
                'build_tools': {tool: observer[tool] for tool in ('node', 'vite', 'rolldown')},
                'matched_frontend_files': len(expected), 'copied_assets': copies}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--checkout', type=Path, default=ROOT)
    parser.add_argument('--npm-cache', type=Path)
    parser.add_argument('--artifact', type=Path, required=True)
    parser.add_argument('--revision', required=True)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--baseline', nargs=3, action='append', default=[],
                        metavar=('ARCHIVE', 'REVISION', 'SHA256'))
    args = parser.parse_args()
    target = ArtifactPin(args.artifact, args.sha256, args.revision)
    baselines = tuple(ArtifactPin(Path(path), digest, rev) for path, rev, digest in args.baseline)
    try:
        result = inventory(args.checkout, target, baselines, args.npm_cache)
    except (ValueError, OSError, RuntimeError, EOFError, KeyError, TypeError, tarfile.TarError,
            subprocess.CalledProcessError) as error:
        parser.exit(1, 'Frontend asset origins: ' + str(error) + '\n')
    print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == '__main__':
    main()
