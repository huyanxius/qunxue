#!/usr/bin/env python3
"""Export offline CycloneDX 1.6 from pinned wheel, JavaScript and vendor evidence."""
from argparse import ArgumentParser
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
from urllib.parse import quote

from packaging import __version__ as packaging_version
from packaging.licenses import InvalidLicenseExpression, canonicalize_license_expression
from packaging.utils import canonicalize_name

SHA256 = re.compile(r'[0-9a-f]{64}')
GIT_SHA = re.compile(r'[0-9a-f]{40}')
REPORT_LIMIT = 8 * 1024 ** 2
NOTICE_LIMIT = 2 * 1024 ** 2
ROOT_NOTICE = re.compile(r'package/(?i:(?:notice(?:s)?|third[_. -]?party[_. -]?notices?)(?:[_. -][A-Za-z0-9_. -]+)?)')
SCHEMA = 'http://cyclonedx.org/schema/bom-1.6.schema.json'
INLINE_WITNESS_SCOPE = 'vite-two-vendor-inline-literals'


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def canonical(value):
    return json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(',', ':')).encode()


def unique_object(pairs):
    value = {}
    for key, item in pairs:
        require(key not in value, 'Duplicate JSON key in pinned evidence: ' + key)
        value[key] = item
    return value


def inspect_json(path, pin, label):
    require(SHA256.fullmatch(pin), 'Expected a trusted SHA-256 for ' + label)
    with Path(path).open('rb') as stream:
        data = stream.read(REPORT_LIMIT + 1)
    require(len(data) <= REPORT_LIMIT and sha(data) == pin, label + ' SHA-256 mismatch or oversized evidence')
    return json.loads(data, object_pairs_hook=unique_object)


def verified_manifest(archive, pin):
    require(isinstance(pin, str) and SHA256.fullmatch(pin), 'Invalid archive SHA-256 in receipt')
    require(not archive.is_symlink() and archive.is_file() and archive.stat().st_size <= 1024 ** 3, 'Expected bounded local release archive')
    with archive.open('rb') as stream:
        require(hashlib.file_digest(stream, 'sha256').hexdigest() == pin, 'Actual compressed release SHA-256 mismatch')
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode='r|gz') as tar:
            for member in tar:
                if member.name != 'release.json':
                    continue
                require(member.isfile() and not member.issparse() and 0 <= member.size <= REPORT_LIMIT,
                        'Expected bounded regular release.json')
                data = tar.extractfile(member).read()
                return json.loads(data, object_pairs_hook=unique_object), sha(data)
    raise ValueError('No release.json in local archive')


def properties(values):
    return [{'name': 'qunxue:' + key, 'value': str(value)} for key, value in sorted(values.items())
            if value is not None]


def digest_entry(value):
    require(isinstance(value, str) and SHA256.fullmatch(value), 'Malformed component digest')
    return {'alg': 'SHA-256', 'content': value}


def component(ecosystem, row, vendor=None):
    name, version = row['name'], row['version']
    require(isinstance(name, str) and isinstance(version, str) and version, 'Malformed package identity')
    if ecosystem == 'pypi':
        require(name == canonicalize_name(name, validate=True), 'Expected canonical wheel identity')
        group, short = None, name
        declared = row['license_expression']
        backing = {
            'basis': 'verified release wheel bytes',
            'wheel': row['wheel'],
            'wheel_metadata_sha256': row['metadata_sha256'],
            'license:legacy_raw': row['legacy_license'],
            'license:classifiers': canonical(row['license_classifiers']).decode(),
            'license:files': canonical(row['license_files']).decode(),
            'license:missing_files': canonical(row['missing_declared_license_files']).decode(),
        }
    else:
        require(re.fullmatch(r'(?:@[A-Za-z0-9_.~-]+/)?[A-Za-z0-9_.~-]+', name), 'Malformed npm package identity')
        group, _, short = name.rpartition('/')
        declared = row['license_identifier']
        backing = {
            'basis': 'emitted JavaScript lineage; hash is the verified locked npm source archive, not a chunk',
            'vendor:root_notices': canonical(vendor['notices']).decode(),
            'lock_paths': canonical(row['matching_lock_paths']).decode(),
            'license:vite_text_sha256': sha(row['vite_license_text'].encode()) if row['vite_license_text'] else None,
        }
    purl = f'pkg:{ecosystem}/' + (quote(group, safe='') + '/' if group else '') + quote(short, safe='') + '@' + quote(version, safe='')
    out = {'type': 'library', 'bom-ref': purl, 'name': short, 'version': version, 'purl': purl}
    if group:
        out['group'] = group
    if ecosystem == 'pypi':
        out['hashes'] = [digest_entry(row['wheel_sha256'])]
    else:
        out['hashes'] = [{'alg': 'SHA-512', 'content': vendor['archive_sha512']}]
    if declared is not None:
        backing['license:declared_raw'] = declared
        try:
            expression = canonicalize_license_expression(declared)
        except InvalidLicenseExpression:
            backing['license:structured_status'] = 'raw declaration only; not a validated SPDX expression'
        else:
            out['licenses'] = [{'expression': expression, 'acknowledgement': 'declared'}]
    out['properties'] = properties(backing)
    return out


def verify_vendor(frontend, vendor, locked):
    for key in ('manifest_sha256', 'frontend_revision', 'frontend_source_sha256', 'frontend_lock_sha256'):
        require(vendor[key] == frontend[key], 'Vendor evidence differs from the verified JS context: ' + key)
    javascript = {(row['name'], row['version']): row for row in frontend['packages']}
    originals = {(row['name'], row['version']): row for row in vendor['packages']}
    require(javascript and set(javascript) == set(originals) and len(javascript) == len(frontend['packages'])
            and len(originals) == len(vendor['packages']), 'Vendor package coverage differs from emitted JavaScript')
    exact = {}
    for identity, row in originals.items():
        origins = row['matching_lock_paths']
        require(origins and origins == javascript[identity]['matching_lock_paths']
                and len(origins) == len(set(origins)), 'Vendor evidence lock locations differ')
        pin = row['npm_integrity']
        require(pin.startswith('sha512-') and {locked[path]['integrity'] for path in origins} == {pin},
                'Vendor evidence archive integrity differs from the npm lock')
        expected = base64.b64decode(pin.removeprefix('sha512-'), validate=True)
        require(len(expected) == 64 and 'sha512-' + base64.b64encode(expected).decode() == pin,
                'Malformed npm lock integrity')
        notices = {}
        for notice in row['notices']:
            require(set(notice) == {'path', 'content_base64', 'size', 'sha256'},
                    'Unexpected root vendor notice fields')
            path = notice['path']
            require(ROOT_NOTICE.fullmatch(path) and path not in notices, 'Invalid or duplicate root vendor notice')
            content = base64.b64decode(notice['content_base64'], validate=True)
            require(0 <= len(content) <= NOTICE_LIMIT and type(notice['size']) is int and len(content) == notice['size']
                    and sha(content) == notice['sha256']
                    and base64.b64encode(content).decode() == notice['content_base64'],
                    'Vendor notice content does not match its pinned size or SHA-256')
            notices[path] = notice
        exact[identity] = {'archive_sha512': expected.hex(), 'notices': [notices[key] for key in sorted(notices)]}
    return exact


def pinned_git_reader(checkout, subject):
    # No inherited Git overrides, replacement objects, worktree filters, or
    # object fetches. Both callers read immutable objects in a trusted repo.
    checkout = Path(checkout).resolve()
    env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
    env.update(GIT_ALLOW_PROTOCOL='', GIT_NO_LAZY_FETCH='1', GIT_TERMINAL_PROMPT='0',
               GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull)
    command = ['git', '--no-pager', '--literal-pathspecs', '--no-replace-objects', '--no-optional-locks',
               '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=' + os.devnull, '-C', str(checkout)]

    def git(*args, limit=64 * 1024):
        with subprocess.Popen(command + list(args), env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
            data = process.stdout.read(limit + 1)
            if len(data) > limit:
                process.kill()
            status = process.wait()
        require(len(data) <= limit, 'Oversized Git output while reading pinned ' + subject)
        require(status == 0, 'Could not read the pinned ' + subject + ' from the trusted Git checkout')
        return data

    top = os.fsdecode(git('rev-parse', '--show-toplevel').removesuffix(b'\n'))
    require(Path(top).resolve() == checkout, 'Expected the root of a trusted ' + subject + ' checkout')
    return git


def bind_inline_witness(report, checkout, frontend, files, locked):
    """Bind a pinned observation to one independently verified frontend build."""
    require(isinstance(report, dict) and set(report) == {
        'schema_version', 'scope', 'frontend_revision', 'frontend_tree',
        'frontend_lock_sha256', 'build_tools', 'frontend_files', 'literals',
    } and type(report['schema_version']) is int and report['schema_version'] == 1
        and report['scope'] == INLINE_WITNESS_SCOPE, 'Unexpected inline witness schema')
    revision = frontend['frontend_revision']
    lock_sha = frontend['frontend_lock_sha256']
    require(isinstance(revision, str) and GIT_SHA.fullmatch(revision) and report['frontend_revision'] == revision,
            'Inline witness is for a different frontend build revision')
    require(report['frontend_files'] == files, 'Inline witness differs from the complete frontend file map')
    require(not any(path.startswith('.vite/') or path.endswith('.map') for path in files),
            'Inline witness expects release files without private build metadata')
    require(report['frontend_lock_sha256'] == lock_sha, 'Inline witness differs from the verified npm lock')
    require(report['build_tools'] == frontend['build_tools'], 'Inline witness differs from the verified build tools')
    try:
        git = pinned_git_reader(checkout, 'inline frontend')
        require(git('cat-file', '-t', revision) == b'commit\n', 'Inline witness requires the pinned frontend commit')
        tree = git('rev-parse', '--verify', revision + ':frontend').decode('ascii').strip()
        require(GIT_SHA.fullmatch(tree) and report['frontend_tree'] == tree and git('cat-file', '-t', tree) == b'tree\n',
                'Inline witness differs from the pinned frontend tree')
        require(sha(git('cat-file', 'blob', revision + ':frontend/package-lock.json', limit=REPORT_LIMIT)) == lock_sha,
                'Verified npm lock differs from the pinned frontend commit')
    except (OSError, RuntimeError, UnicodeError):
        raise ValueError('Could not resolve the pinned inline frontend Git objects') from None

    literals = report['literals']
    require(isinstance(literals, list) and len(literals) == 2, 'Expected both bounded inline witness cases')
    seen = set()
    for row in literals:
        require(isinstance(row, dict) and set(row) == {
            'file', 'chunk_sha256', 'mime', 'byte_offset', 'size', 'payload_sha256', 'module',
        }, 'Unexpected inline literal fields')
        mime = row['mime']
        require(isinstance(mime, str) and mime in {'image/png', 'image/gif'} and mime not in seen,
                'Unexpected or duplicate watched MIME')
        seen.add(mime)
        path = row['file']
        require(isinstance(path, str) and re.fullmatch(r'assets/[A-Za-z0-9_.-]+\.js', path) and path in files
                and row['chunk_sha256'] == files[path] and isinstance(row['payload_sha256'], str)
                and SHA256.fullmatch(row['payload_sha256']) and type(row['byte_offset']) is int
                and 0 <= row['byte_offset'] < REPORT_LIMIT and type(row['size']) is int
                and 0 < row['size'] <= REPORT_LIMIT, 'Inline literal differs from the pinned chunk or bounds')
        module = row['module']
        if mime == 'image/gif':
            require(module is None, 'The inline GIF final origin must remain unresolved')
            continue
        shader = locked.get('node_modules/@paper-design/shaders', {})
        require(isinstance(module, dict) and set(module) == {
            'package', 'version', 'integrity', 'member', 'member_sha256', 'export',
        } and module['package'] == '@paper-design/shaders' and isinstance(module['version'], str)
            and module['version'] == shader.get('version') and isinstance(module['integrity'], str)
            and module['integrity'].startswith('sha512-') and module['integrity'] == shader.get('integrity')
            and module['member'] == 'package/dist/get-shader-noise-texture.js'
            and module['export'] == 'getShaderNoiseTexture' and isinstance(module['member_sha256'], str)
            and SHA256.fullmatch(module['member_sha256']), 'Inline PNG differs from its locked observed module')


def bind_project_notices(checkout, revision, files):
    # Reuse trusted packager paths, never execute code from the input checkout.
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deploy'))
    try:
        from build_release import NOTICE_ROOT, NOTICE_SOURCES
    finally:
        sys.path.pop(0)

    require(GIT_SHA.fullmatch(revision), 'Project notices require the pinned target commit')
    git = pinned_git_reader(checkout, 'project notices')
    require(git('cat-file', '-t', revision) == b'commit\n', 'Project notices require the pinned target commit')

    blobs = {}
    for entry in git('ls-tree', '-l', '-z', '--full-tree', revision, '--', *NOTICE_SOURCES).split(b'\0'):
        if not entry:
            continue
        fields, path = entry.split(b'\t', 1)
        mode, kind, oid, size = fields.decode('ascii').split()
        source = path.decode('utf-8')
        require(source in NOTICE_SOURCES and source not in blobs
                and mode in ('100644', '100755') and kind == 'blob' and GIT_SHA.fullmatch(oid),
                'Expected a committed regular project notice: ' + source)
        blobs[source] = (oid, int(size))

    rows = []
    for source in sorted(NOTICE_SOURCES):
        path = f'{NOTICE_ROOT}/{source}'
        require(source in blobs, 'Pinned commit lacks a project notice: ' + source)
        require(path in files, 'Verified release lacks a project notice: ' + path)
        oid, size = blobs[source]
        require(0 <= size <= NOTICE_LIMIT, 'Oversized committed project notice: ' + source)
        data = git('cat-file', 'blob', oid, limit=size)
        digest = sha(data)
        require(len(data) == size and files[path] == digest,
                'Release project notice differs from the pinned commit: ' + path)
        rows.append({'path': path, 'git_blob': oid, 'size': size, 'sha256': digest})
    return rows


def bind_reports(archive, receipt, backend, frontend, vendor, npm_lock_path, *, notice_checkout=None,
                 inline_witness=None):
    manifest, recorded_manifest_sha = verified_manifest(archive, receipt['artifact_sha256'])
    files = manifest['files']
    revision = receipt['revision']
    require(GIT_SHA.fullmatch(revision) and manifest['app'] == 'qunxue' and revision == manifest['revision'],
            'Release identity mismatch')
    require(recorded_manifest_sha == receipt['manifest_sha256'] == frontend['manifest_sha256'],
            'Embedded release manifest mismatch')
    require(receipt['artifact_format'] == manifest['version'] and receipt['resolved_entries'] == len(files)
            and sha(canonical(files)) == receipt['resolved_payload_sha256'], 'Materialized payload proof differs')
    payload = manifest.get('payload', files)
    baselines = receipt['baseline_archives']
    require(receipt['archive_payload_entries'] == len(payload)
            and receipt['reused_entries'] == len(files) - len(payload), 'Materialized payload counts differ')
    require((manifest['version'] == 1 and not baselines) or
            (manifest['version'] == 2 and baselines and baselines[-1]['revision'] == manifest['base_revision']),
            'Materialization receipt does not describe the archive baseline')
    scopes = ((backend, 'backend-python-wheels'), (frontend, 'vite-js-chunk-license-evidence'),
              (vendor, 'vite-js-conventional-package-root-vendor-notices'))
    for report, scope in scopes:
        require(report['schema_version'] == 1 and report['scope'] == scope, 'Unexpected evidence scope')
        require(report['artifact_sha256'] == receipt['artifact_sha256'] and report['revision'] == revision,
                'Evidence is for a different release archive or revision')
        require(report['baseline_artifacts'] == receipt['baseline_archives'], 'Evidence has a different baseline resolution')
    actual_wheels = {row['wheel']: row['wheel_sha256'] for row in backend['wheels']}
    expected_wheels = {name: value for name, value in files.items() if name.startswith('wheelhouse/')}
    require(actual_wheels and actual_wheels == expected_wheels and len(actual_wheels) == len(backend['wheels']),
            'Wheel inventory differs from the verified release')
    require(files['requirements.lock'] == backend['offline_lock_sha256']
            and manifest['dependency_lock_sha256'] == backend['source_lock_sha256']
            and manifest['platform'] == backend['platform'] and manifest['python'] == backend['python'],
            'Backend lock or target mismatch')
    manifest_frontend = {name.removeprefix('frontend/'): value for name, value in files.items()
                         if name.startswith('frontend/')}
    require(manifest_frontend and frontend['frontend_files'] == manifest_frontend
            and frontend['frontend_source_sha256'] == manifest['frontend_source_sha256']
            and frontend['frontend_revision'] == manifest.get('frontend_revision', revision),
            'Frontend bytes, source fingerprint, or retained build revision differs')
    lock = inspect_json(npm_lock_path, frontend['frontend_lock_sha256'], 'Frozen frontend lock')
    tools = frontend['build_tools']
    require(set(tools) == {'node', 'vite', 'rolldown'} and re.fullmatch(r'v22\.\d+\.\d+', tools['node'])
            and all(lock['packages']['node_modules/' + name]['version'] == tools[name]
                    for name in ('vite', 'rolldown')), 'Frontend compiler versions do not match the frozen lock')
    require(frontend['packages'], 'Empty emitted npm package evidence')
    for row in frontend['packages']:
        for location in row['matching_lock_paths']:
            entry = lock['packages'][location]
            require((entry.get('name') or location.split('node_modules/')[-1], entry['version'], entry.get('license'))
                    == (row['name'], row['version'], row['license_identifier']), 'Emitted npm package identity differs from the lock')
        require(row['matching_lock_paths'], 'No exact lock match for emitted npm package')
    originals = verify_vendor(frontend, vendor, lock['packages'])
    if inline_witness is not None:
        report, checkout = inline_witness
        bind_inline_witness(report, checkout, frontend, manifest_frontend, lock['packages'])
    notices = None if notice_checkout is None else bind_project_notices(notice_checkout, revision, files)
    return originals, notices


def build_bom(archive, receipt_path, receipt_pin, backend_path, backend_pin,
              frontend_path, frontend_pin, vendor_path, vendor_pin, npm_lock, *, notice_checkout=None,
              inline_witness=None):
    receipt = inspect_json(receipt_path, receipt_pin, 'Release materialization receipt')
    backend = inspect_json(backend_path, backend_pin, 'Backend wheel evidence')
    frontend = inspect_json(frontend_path, frontend_pin, 'Frontend JS evidence')
    vendor = inspect_json(vendor_path, vendor_pin, 'Frontend vendor evidence')
    observed = witness_pin = None
    if inline_witness is not None:
        witness_path, witness_pin, checkout = inline_witness
        try:
            observed = (inspect_json(witness_path, witness_pin, 'Inline witness'), checkout)
        except (OSError, ValueError):
            # Do not repeat private file locations or untrusted JSON keys.
            raise ValueError('Invalid independently pinned inline witness SHA-256 or JSON') from None
    originals, project_notices = bind_reports(
        archive, receipt, backend, frontend, vendor, npm_lock, notice_checkout=notice_checkout,
        inline_witness=observed,
    )
    component_rows = sorted(
        [component('pypi', row) for row in backend['wheels']]
        + [component('npm', row, originals[(row['name'], row['version'])]) for row in frontend['packages']],
        key=lambda row: row['bom-ref'],
    )
    require(len({row['bom-ref'] for row in component_rows}) == len(component_rows), 'Duplicate package identity')
    root = 'qunxue-release-sha256:' + receipt['artifact_sha256']
    return {
        '$schema': SCHEMA, 'bomFormat': 'CycloneDX', 'specVersion': '1.6', 'version': 1,
        'metadata': {
            'component': {'type': 'application', 'name': 'Qunxue release archive', 'bom-ref': root,
                          'version': receipt['revision'], 'hashes': [digest_entry(receipt['artifact_sha256'])]},
            'properties': properties({
                'materialization_receipt_sha256': receipt_pin, 'backend_evidence_sha256': backend_pin,
                'frontend_evidence_sha256': frontend_pin, 'vendor_evidence_sha256': vendor_pin,
                'release_manifest_sha256': receipt['manifest_sha256'],
                'resolved_file_map_sha256': receipt['resolved_payload_sha256'],
                'baseline_archives': canonical(receipt['baseline_archives']).decode(),
                'backend_source_lock_sha256': backend['source_lock_sha256'],
                'backend_offline_lock_sha256': backend['offline_lock_sha256'],
                'backend_target': backend['python'] + '/' + backend['platform'],
                'frontend_checkout_revision': frontend['checkout_revision'],
                'frontend_build_revision': frontend['frontend_revision'],
                'frontend_source_sha256': frontend['frontend_source_sha256'],
                'frontend_lock_sha256': frontend['frontend_lock_sha256'],
                'frontend_compilers': canonical(frontend['build_tools']).decode(),
                'frontend_inline_witness_sha256': witness_pin,
                'frontend_inline_witness_scope': (
                    'pinned module observation for PNG; final GIF origin unknown' if witness_pin is not None else None
                ),
                'license_parser_packaging': packaging_version,
                'project_notices:committed_files': canonical(project_notices).decode() if project_notices is not None else None,
                'scope:included': 'verified wheels; packages matched to emitted JavaScript; their conventional root notices',
                'scope:excluded': 'CSS-only dependencies; copied assets; embedded code and nested notices; '
                                  'other vendored code; external/system libraries; full dependency graph; licensing conclusions',
            }),
        },
        'components': component_rows,
        'compositions': [{'aggregate': 'incomplete', 'assemblies': [root]}],
    }


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--archive', type=Path, required=True)
    for key in ('receipt', 'backend', 'frontend', 'vendor'):
        parser.add_argument('--' + key, nargs=2, required=True, metavar=('JSON', 'SHA256'))
    parser.add_argument('--npm-lock', type=Path, required=True)
    parser.add_argument('--notice-checkout', type=Path, metavar='ROOT',
                        help='Also verify the six release notices against a trusted local Git checkout')
    parser.add_argument('--inline-witness', nargs=2, metavar=('JSON', 'SHA256'),
                        help='Also bind an independently pinned, private two-literal frontend witness')
    parser.add_argument('--inline-frontend-checkout', type=Path, metavar='ROOT',
                        help='Trusted local Git checkout containing the archived frontend build commit')
    args = parser.parse_args()
    if (args.inline_witness is None) != (args.inline_frontend_checkout is None):
        parser.error('--inline-witness and --inline-frontend-checkout must be used together')
    inline_witness = None if args.inline_witness is None else (*args.inline_witness, args.inline_frontend_checkout)
    try:
        bom = build_bom(args.archive, *args.receipt, *args.backend, *args.frontend, *args.vendor,
                        args.npm_lock, notice_checkout=args.notice_checkout, inline_witness=inline_witness)
    except (ValueError, KeyError, TypeError, OSError, EOFError, tarfile.TarError) as error:
        parser.exit(1, 'Release BOM export: ' + str(error) + '\n')
    print(json.dumps(bom, indent=2, sort_keys=True))


if __name__ == '__main__':
    main()
