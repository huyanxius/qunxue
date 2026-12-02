# Offline bundled frontend vendor notices

This is an opt-in companion to
[frontend release-license evidence](frontend_release_inventory.md). It
rebuilds from the trusted checkout, verifies the same packaged frontend
bytes, then looks up the JavaScript packages' original npm tarballs in a
populated local cache. It does not fetch, install, publish, or execute
anything found in those tarballs.

```bash
python3 tools/frontend_vendor_notices.py \
  --checkout /path/to/trusted/qunxue-checkout --npm-cache /path/to/npm-cache \
  --artifact /path/to/qunxue-release.tar.gz \
  --revision "$EXPECTED_REVISION" --sha256 "$EXPECTED_ARCHIVE_SHA256" \
  > frontend-vendor-notices.json
```

For incremental releases, append each pinned baseline as documented by the
companion command. Every named JavaScript package must resolve to one
integrity identity in the verified checkout lock. The npm cache must already
contain those archives. The tool looks up each SHA-512 content address, verifies
all archive bytes before opening it, and checks its embedded package name,
version and license declaration. It only reads bounded regular root files
with conventional names such as `NOTICE` and `THIRD_PARTY_NOTICES.md`; it
does not extract them onto disk. The sidecar preserves original bytes in
`content_base64` and records the SHA-256 for exact comparison. Diff the
`packages` arrays for a byte/provenance comparison between releases.

A missing, differing or ambiguously locked archive results in failure without
a report. An empty `notices` array means that this package did not have a
recognized root notice, not that it has no license or attribution conditions.
This is evidence for packages already identified in released JavaScript. It
does not cover CSS-only and copied assets, arbitrary nested/vendor file names,
what authorities require, or a complete release SBOM.
