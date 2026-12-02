# Offline backend release inventory

Use this local sidecar report to review the Python wheels actually packaged in a
Qunxue release. It uses Python 3.12 and `packaging` from the existing
`deploy/wheel-build-tools.lock`. It reuses the offline release-chain verifier,
materializing only a disposable local directory. Nothing is installed or run
from the archive.

```bash
python3 deploy/release_inventory.py --artifact path/to/qunxue-release.tar.gz \
  --revision "$EXPECTED_REVISION" --sha256 "$EXPECTED_ARTIFACT_SHA256" \
  > backend-release-inventory.json
```

Supply expected revisions and hashes from trusted build receipts. If the target
is a delta, append `--baseline ARCHIVE REVISION SHA256` for the full baseline,
then for any earlier deltas in order. Every baseline is required. A missing,
wrong, or incomplete chain exits nonzero without a report. The existing
verifier checks artifact pins and file digests, including bytes reused from an
earlier artifact. The inventory additionally checks that the materialized
wheels match `requirements.lock` and their embedded identities.

For comparisons, diff the `wheels` arrays; the top-level archive and revision
pins change even if the wheel arrays do not. Each row keeps the package's
declared expression, older license text and classifiers, and paths and
content checksums for license files declared by the wheel or present in
conventional wheel locations. A missing declared file is reported separately.
Unset expressions remain null. This is wheel-level evidence from
[Python core metadata](https://packaging.python.org/en/latest/specifications/core-metadata/)
and the [wheel format](https://packaging.python.org/en/latest/specifications/binary-distribution-format/).
It does not infer permissions or attest that package authors' declarations
are correct. It does not cover bundled frontend dependencies, system libraries,
or separately packaged project notices. It is not a whole-release SBOM,
an automatic CI gate, or a production step.
