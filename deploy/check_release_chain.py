"""Read-only, offline release-materialization proof; never invoke receiver CLI."""
from __future__ import annotations

import argparse
from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import re
import shutil
import tarfile
import tempfile

from receiver import MAX_ARCHIVE, extract, migration_changes, sha256


@dataclass(frozen=True)
class ArtifactPin:
    path: Path
    sha256: str
    revision: str

    def verify(self):
        if (not re.fullmatch(r"[0-9a-f]{40}", self.revision)
                or not re.fullmatch(r"[0-9a-f]{64}", self.sha256)):
            raise ValueError("Every release artifact needs a full revision and SHA-256")
        if self.path.is_symlink() or not self.path.is_file():
            raise ValueError("Artifact must be a local regular file")
        if self.path.stat().st_size > MAX_ARCHIVE or sha256(self.path) != self.sha256:
            raise ValueError("Archive digest differs from its attested value or size exceeds limit")


@contextmanager
def _materialize_release(target, baselines, *, check_migrations_from=None):
    if check_migrations_from is not None and (
        not baselines or baselines[-1].revision != check_migrations_from
    ):
        raise ValueError("The declared migration predecessor must match the final pinned baseline")
    if len(baselines) > 32:
        raise ValueError("Baseline chain exceeds the offline materialization bound")
    with tempfile.TemporaryDirectory(prefix="qunxue-release-replay-") as tmp:
        previous = None
        transition = None
        for index, pin in enumerate((*baselines, target)):
            pin.verify()
            stage = Path(tmp) / str(index)
            manifest = extract(pin.path, stage, pin.revision, previous=previous)
            pin.verify()
            if manifest["version"] != (1 if previous is None else 2):
                raise ValueError("Expected one full release followed by verified deltas")
            if check_migrations_from is not None and index == len(baselines):
                predecessor = baselines[-1]
                try:
                    additions = migration_changes(previous, stage, manifest["migration_policy"])
                except (RuntimeError, SyntaxError) as exc:
                    raise ValueError(f"Migration transition from {predecessor.revision}: {exc}") from exc
                transition = {
                    "predecessor_revision": predecessor.revision,
                    "predecessor_artifact_sha256": predecessor.sha256,
                    "additions": sorted(additions),
                    "receiver_acceptance_verified": False,
                }
            if previous is not None:
                shutil.rmtree(previous)
            previous = stage
        yield stage, manifest, transition


@contextmanager
def materialize_release(target, baselines=()):
    """Follow pinned full → delta chain using exactly the receiver byte checks."""
    with _materialize_release(target, baselines) as (stage, manifest, _):
        yield stage, manifest


def receipt(stage, manifest, target, baselines):
    files = manifest['files']
    serialized = json.dumps(files, sort_keys=True, separators=(',', ':')).encode()
    payload_count = len(set(manifest.get('payload', files)))
    return {
        'artifact_sha256': target.sha256,
        'manifest_sha256': sha256(stage / 'release.json'),
        'revision': target.revision,
        'artifact_format': manifest['version'],
        'baseline_archives': [
            {'sha256': pin.sha256, 'revision': pin.revision} for pin in baselines
        ],
        'resolved_payload_sha256': hashlib.sha256(serialized).hexdigest(),
        'resolved_entries': len(files),
        'archive_payload_entries': payload_count,
        'reused_entries': len(files) - payload_count,
    }


def main():
    parser = argparse.ArgumentParser(
        description='Verify retained local release files offline and print a JSON payload receipt.')
    parser.add_argument('--artifact', type=Path, required=True)
    parser.add_argument('--sha256', required=True, help='Recorded SHA-256 for the target archive')
    parser.add_argument('--revision', required=True, help='Recorded full commit ID for the target archive')
    parser.add_argument('--baseline', nargs=3, action='append', default=[],
                        metavar=('ARCHIVE', 'REVISION', 'SHA256'),
                        help='Pinned full archive then any prior deltas, oldest first; repeat as needed')
    parser.add_argument('--check-migrations-from', metavar='REVISION',
                        help='Offline check of the final delta against this caller-verified predecessor revision')
    args = parser.parse_args()
    target = ArtifactPin(args.artifact, args.sha256, args.revision)
    baselines = tuple(ArtifactPin(Path(path), digest, revision)
                      for path, revision, digest in args.baseline)
    try:
        with _materialize_release(
            target, baselines, check_migrations_from=args.check_migrations_from,
        ) as (stage, manifest, transition):
            report = receipt(stage, manifest, target, baselines)
            if transition is not None:
                report['migration_transition'] = transition
    except (ValueError, KeyError, TypeError, OSError, RuntimeError, tarfile.TarError) as exc:
        parser.exit(1, 'Release chain verification failed: ' + str(exc) + '\n')
    print(json.dumps(report, sort_keys=True))


if __name__ == '__main__':
    main()
