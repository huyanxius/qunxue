#!/usr/bin/env python3
"""Preserve exact root vendor notices from cache tarballs proven to back release JS packages."""
import argparse
import base64
import gzip
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
import subprocess
import tarfile

from frontend_release_inventory import ArtifactPin, ROOT, inventory

MIB = 1024 * 1024
MAX_PACKAGE_BYTES = 64 * MIB
MAX_EXPANDED_BYTES = 128 * MIB
MAX_MEMBER_BYTES = 2 * MIB
MAX_MEMBERS = 20_000
PACKAGE_JSON = 'package/package.json'
ROOT_NOTICE = re.compile(r'(?:notice(?:s)?|third[_. -]?party[_. -]?notice(?:s)?)(?:[_. -][A-Za-z0-9_. -]+)?', re.I)


def cached_bytes(cache, pin, label):
    if not isinstance(pin, str) or not pin.startswith('sha512-'):
        raise ValueError('A pinned npm SHA-512 integrity entry is required: ' + label)
    expected = base64.b64decode(pin.removeprefix('sha512-'), validate=True)
    if len(expected) != 64:
        raise ValueError('Malformed locked npm integrity: ' + label)
    digest = expected.hex()
    path = cache / '_cacache' / 'content-v2' / 'sha512' / digest[:2] / digest[2:4] / digest[4:]
    if path.is_symlink() or not path.is_file():
        raise ValueError('Locked npm archive is missing from the local cache: ' + label)
    with path.open('rb') as stream:
        data = stream.read(MAX_PACKAGE_BYTES + 1)
    if len(data) > MAX_PACKAGE_BYTES:
        raise ValueError('Locked npm archive exceeds the inspection size limit: ' + label)
    if hashlib.sha512(data).digest() != expected:
        raise ValueError('Cached npm archive integrity differs from the lock: ' + label)
    return data


def read_notice_members(data, row):
    records = {}
    metadata = None
    observed = set()
    total = 0
    label = row['name'] + '@' + row['version']
    with gzip.GzipFile(fileobj=BytesIO(data)) as compressed:
        expanded = compressed.read(MAX_EXPANDED_BYTES + 1)
    if len(expanded) > MAX_EXPANDED_BYTES:
        raise ValueError('Locked npm archive exceeds expanded byte limit: ' + label)
    with tarfile.open(fileobj=BytesIO(expanded), mode='r|') as bundle:
        for index, member in enumerate(bundle):
            total += member.size
            if index >= MAX_MEMBERS or member.size < 0 or total > MAX_EXPANDED_BYTES:
                raise ValueError('Locked npm archive exceeds expanded size or member limit: ' + label)
            path = member.name
            if path != PACKAGE_JSON and (
                    not path.startswith('package/') or not ROOT_NOTICE.fullmatch(path.removeprefix('package/'))):
                continue
            if (not member.isfile() or member.issparse() or member.size > MAX_MEMBER_BYTES
                    or path in observed):
                raise ValueError('Expected one bounded regular npm root record: ' + label + ' ' + path)
            observed.add(path)
            content = bundle.extractfile(member).read()
            if path == PACKAGE_JSON:
                metadata = json.loads(content)
            else:
                records[path] = {
                    'path': path, 'size': len(content),
                    'sha256': hashlib.sha256(content).hexdigest(),
                    'content_base64': base64.b64encode(content).decode('ascii'),
                }
    if not isinstance(metadata, dict) or (
            metadata.get('name'), metadata.get('version'), metadata.get('license')
    ) != (row['name'], row['version'], row['license_identifier']):
        raise ValueError('Cached npm metadata disagrees with verified release JS evidence: ' + label)
    return [records[path] for path in sorted(records)]


def collect(checkout, target, baselines, cache):
    if not cache.is_dir():
        raise ValueError('Expected the root of a populated local npm cache')
    proof = inventory(checkout, target, baselines)
    lock_bytes = (checkout / 'frontend/package-lock.json').read_bytes()
    if hashlib.sha256(lock_bytes).hexdigest() != proof['frontend_lock_sha256']:
        raise ValueError('The trusted frontend lock changed during collection')
    locked = json.loads(lock_bytes)['packages']
    proven = []
    for row in proof['packages']:
        label = row['name'] + '@' + row['version']
        locations = row['matching_lock_paths']
        pins = {locked[path].get('integrity') for path in locations}
        if len(pins) != 1:
            raise ValueError('Ambiguous or absent npm archive identity for the emitted JS package: ' + label)
        pin, = pins
        data = cached_bytes(cache, pin, label)
        proven.append({
            'name': row['name'], 'version': row['version'], 'npm_integrity': pin,
            'matching_lock_paths': locations, 'notices': read_notice_members(data, row),
        })
    binding = {key: proof[key] for key in (
        'artifact_sha256', 'revision', 'manifest_sha256', 'baseline_artifacts',
        'frontend_revision', 'frontend_source_sha256', 'frontend_lock_sha256',
    )}
    return {
        'schema_version': 1, 'scope': 'vite-js-conventional-package-root-vendor-notices',
        **binding, 'packages': proven,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--checkout', type=Path, default=ROOT, help='Trusted Qunxue checkout with locked dependencies installed')
    parser.add_argument('--npm-cache', type=Path, required=True, help='Root of the already populated npm cache')
    parser.add_argument('--artifact', type=Path, required=True)
    parser.add_argument('--revision', required=True)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--baseline', nargs=3, action='append', default=[],
                        metavar=('ARCHIVE', 'REVISION', 'SHA256'))
    args = parser.parse_args()
    target = ArtifactPin(args.artifact, args.sha256, args.revision)
    baselines = tuple(ArtifactPin(Path(path), digest, revision) for path, revision, digest in args.baseline)
    try:
        report = collect(args.checkout.resolve(), target, baselines, args.npm_cache.resolve())
    except (ValueError, KeyError, TypeError, OSError, EOFError, RuntimeError, tarfile.TarError,
            subprocess.CalledProcessError) as error:
        parser.exit(1, 'Frontend vendor notices: ' + str(error) + '\n')
    print(json.dumps(report, indent=2, sort_keys=True))


if __name__ == '__main__':
    main()
