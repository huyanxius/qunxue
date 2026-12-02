# Offline JavaScript release-license evidence

Use the same trusted Git checkout, Node 22 build settings and locked frontend
dependencies as the release build. The command reuses the offline archive-chain
verifier and never executes anything from the archive. It runs the trusted
checkout's existing Vite build, with Vite's built-in license output enabled in a
disposable directory. It leaves the normal `frontend/dist`, repo config, workflow
and release files unchanged.

```bash
python3 tools/frontend_release_inventory.py \
  --checkout /path/to/trusted/qunxue-checkout \
  --artifact /path/to/qunxue-release.tar.gz \
  --revision "$EXPECTED_REVISION" --sha256 "$EXPECTED_ARCHIVE_SHA256" \
  > frontend-js-license-evidence.json
```

Use expected values from the trusted release receipts. If the target is a delta,
append `--baseline ARCHIVE REVISION SHA256` once for the full baseline and then
for every earlier delta in ascending order. The checkout can be at a different
commit only if the recorded frontend input fingerprint still matches and those
inputs are unmodified. The command includes package-lock identity evidence and
checks every emitted frontend path and file SHA-256 against the verified
release, excluding only its private temporary license output. It emits no
report if any required pin, file, build-tool version, or reported package name,
version or license identifier differs.

The package rows come from Vite's
[build license output](https://vite.dev/config/build-options.html#build-license)
for JavaScript chunks, not from listing the whole dependency lock. Compare just
`packages` and `frontend_files` when diffing releases. Reported identifiers and
license texts are the installed packages' declarations; a missing text remains
null. The report does not establish compliance, CSS-only package attribution,
bundled or copied asset ownership, bundled third-party code inside a package,
externals, system libraries, or a full frontend SBOM. A matching CSS file hash
establishes byte parity, not license attribution.
