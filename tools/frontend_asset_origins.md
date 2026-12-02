# Offline copied frontend asset origins

This optional command checks exact copied-file source paths in a verified local
Qunxue release. Run it with a trusted, clean matching frontend checkout and
its installed locked dependencies. It repeats the normal Vite build in a
disposable directory with a passive output observer. The usual configuration
and `frontend/dist` stay unchanged.

```bash
python3 tools/frontend_asset_origins.py \
  --checkout /path/to/trusted/qunxue-checkout \
  --artifact /path/to/qunxue-release.tar.gz \
  --revision "$EXPECTED_REVISION" --sha256 "$EXPECTED_ARCHIVE_SHA256" \
  > frontend-copied-assets.json
```

Use revision and SHA values from trusted build receipts. For a delta, append
`--baseline ARCHIVE REVISION SHA256` for the full baseline and then each prior
delta in order. If an emitted asset comes from npm, supply `--npm-cache DIR`
with the already retained, locked package archives. It never fetches them.

Every reproduced frontend output path and digest must match the verified
release. Within the copied-asset scope, an emitted Vite asset must name one
exact original; a public copy must have one regular tracked source at its
copied path. The original Git blob or the integrity-checked npm archive
member must be byte-identical. Unknown, conflicting, multiple or changed
origins fail without JSON. Report rows show the path and content checksum,
not who authored the asset or what rights apply.

An uninstrumented older build, its output names, and same-byte Git candidates
alone do not establish the original emitter. This reports a verified
reproduction only if a trusted checkout, matching compiler inputs, and
identical output are available. It excludes CSS/HTML/JS, maps, and inlined assets. A generated non-code file
without an exact original blocks the report. It does not
attribute CSS-only packages, determine copyright or licenses, establish
complete asset provenance, or change any release workflow.
