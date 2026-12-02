#!/usr/bin/env python3
"""Report backend wheel license evidence from a pinned release artifact, offline."""
import argparse
from email.parser import Parser
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
import stat
import tarfile
import zipfile

from packaging.utils import canonicalize_name, parse_wheel_filename
from packaging.version import Version

from check_release_chain import ArtifactPin, materialize_release


MiB = 1024 * 1024
SHA256 = r'[0-9a-f]{64}'
WHEELS = 'wheelhouse/'
LOCK = 'requirements.lock'
LOCK_ROW = re.compile(r'([a-z0-9]+(?:-[a-z0-9]+)*)==([^\s]+) --hash=sha256:(' + SHA256 + ')')
LEGACY_FILENAME = re.compile(r'(?:licen[sc]e|copying|notice)(?:[._-].+)?', re.IGNORECASE)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def safe_relative(path):
    return (not any(part in {'', '.', '..'} for part in path.split('/'))
            and not any(char in ':\\' or ord(char) < 32 for char in path))


def lock_rows(data):
    rows = {}
    for line in data.decode('utf-8').splitlines():
        if not line or line.startswith('#'):
            continue
        match = LOCK_ROW.fullmatch(line)
        if not match or match[1] in rows:
            raise ValueError('Malformed or duplicate offline requirements entry')
        rows[match[1]] = (str(Version(match[2])), match[3])
    return rows


def wheel_row(path, data):
    name, version, _, _ = parse_wheel_filename(path.removeprefix(WHEELS))
    with zipfile.ZipFile(BytesIO(data)) as wheel:
        entries = wheel.infolist()
        if len(entries) > 20_000:
            raise ValueError('Too many members in ' + path)
        metadata = [item for item in entries
                    if item.filename.count('/') == 1 and item.filename.endswith('.dist-info/METADATA')]
        if len(metadata) != 1 or metadata[0].file_size > MiB:
            raise ValueError('Missing, ambiguous, or oversized wheel METADATA: ' + path)
        if (not safe_relative(metadata[0].filename)
                or stat.S_IFMT(metadata[0].external_attr >> 16) not in {0, stat.S_IFREG}):
            raise ValueError('Invalid wheel METADATA member: ' + path)
        metadata_bytes = wheel.read(metadata[0])
        info = Parser().parsestr(metadata_bytes.decode('utf-8'), headersonly=True)

        def field(key):
            values = info.get_all(key, [])
            if len(values) > 1:
                raise ValueError('Ambiguous ' + key + ' in ' + path)
            return values[0].strip() if values else None

        metadata_name, metadata_version = field('Name'), field('Version')
        if (metadata_name is None or canonicalize_name(metadata_name, validate=True) != name
                or metadata_version is None or Version(metadata_version) != version):
            raise ValueError('Wheel filename and metadata identities differ: ' + path)
        core_version = field('Metadata-Version')
        if not core_version or not re.fullmatch(r'[0-9]+\.[0-9]+', core_version):
            raise ValueError('Missing or invalid metadata format version: ' + path)
        legacy = Version(core_version) < Version('2.4')
        dist_info = metadata[0].filename.split('/')[0] + '/'
        declared = sorted({item.strip() for item in info.get_all('License-File', [])})
        if not all(map(safe_relative, declared)):
            raise ValueError('Invalid declared license file path in ' + path)
        declared_paths = {dist_info + 'licenses/' + item for item in declared}
        if legacy:
            declared_paths.update(dist_info + item for item in declared)
        evidence = {}
        for entry in entries:
            member = entry.filename
            if not member.startswith(dist_info) or entry.is_dir():
                continue
            relative = member.removeprefix(dist_info)
            if not (member in declared_paths or relative.startswith('licenses/')
                    or LEGACY_FILENAME.fullmatch(relative)):
                continue
            mode = stat.S_IFMT(entry.external_attr >> 16)
            if (not safe_relative(member) or mode not in {0, stat.S_IFREG}
                    or entry.file_size > 2 * MiB or member in evidence or len(evidence) >= 100):
                raise ValueError('Invalid or ambiguous embedded license file in ' + path)
            evidence[member] = digest(wheel.read(entry))
        missing = [item for item in declared
                   if dist_info + 'licenses/' + item not in evidence
                   and not (legacy and dist_info + item in evidence)]
    return {
        'name': str(name), 'version': str(version), 'wheel': path, 'wheel_sha256': digest(data),
        'metadata_sha256': digest(metadata_bytes), 'metadata_version': core_version,
        'license_expression': field('License-Expression'), 'legacy_license': field('License'),
        'license_classifiers': sorted({item for item in info.get_all('Classifier', [])
                                       if item.startswith('License ::')}),
        'declared_license_files': declared, 'missing_declared_license_files': missing,
        'license_files': [{'path': member, 'sha256': value} for member, value in sorted(evidence.items())],
    }


def inventory(target, baselines=()):
    with materialize_release(target, baselines) as (stage, manifest):
        files = manifest['files']
        wheels = {}
        for path in sorted(name for name in files if name.startswith(WHEELS)):
            wheel = stage / path
            if wheel.stat().st_size > 64 * MiB:
                raise ValueError('Wheel exceeds the inventory size limit: ' + path)
            row = wheel_row(path, wheel.read_bytes())
            if row['name'] in wheels:
                raise ValueError('Duplicate dependency: ' + row['name'])
            wheels[row['name']] = row
        if not wheels or LOCK not in files:
            raise ValueError('No complete offline dependency set in the resolved artifact')
        lock = stage / LOCK
        if lock.stat().st_size > 4 * MiB or lock_rows(lock.read_bytes()) != {
                name: (row['version'], row['wheel_sha256']) for name, row in wheels.items()}:
            raise ValueError('Archived wheels do not match the offline requirements lock')
        source_lock = manifest.get('dependency_lock_sha256')
        if not isinstance(source_lock, str) or not re.fullmatch(SHA256, source_lock):
            raise ValueError('Missing or invalid source dependency lock checksum')
        return {
            'schema_version': 1, 'scope': 'backend-python-wheels',
            'python': manifest['python'], 'platform': manifest['platform'],
            'revision': target.revision, 'artifact_sha256': target.sha256,
            'baseline_artifacts': [{'revision': pin.revision, 'sha256': pin.sha256} for pin in baselines],
            'source_lock_sha256': source_lock, 'offline_lock_sha256': files[LOCK],
            'wheels': [wheels[name] for name in sorted(wheels)],
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--artifact', type=Path, required=True)
    parser.add_argument('--revision', required=True)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--baseline', nargs=3, action='append', default=[],
                        metavar=('ARCHIVE', 'REVISION', 'SHA256'),
                        help='Pinned full archive then any prior deltas, oldest first; repeat as needed')
    args = parser.parse_args()
    target = ArtifactPin(args.artifact, args.sha256, args.revision)
    baselines = tuple(ArtifactPin(Path(path), digest, revision) for path, revision, digest in args.baseline)
    try:
        report = inventory(target, baselines)
    except (ValueError, KeyError, TypeError, OSError, EOFError, RuntimeError,
            tarfile.TarError, zipfile.BadZipFile) as error:
        parser.exit(1, 'Release inventory: ' + str(error) + '\n')
    print(json.dumps(report, indent=2, sort_keys=True))


if __name__ == '__main__':
    main()
