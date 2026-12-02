import base64
import hashlib
from io import BytesIO
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

TOOLS = Path(__file__).resolve().parents[2] / 'tools'
sys.path.insert(0, str(TOOLS))
import frontend_vendor_notices as vendor

ROW = {'name': 'demo-vendor', 'version': '1.2.3', 'license_identifier': 'MIT',
       'matching_lock_paths': ['node_modules/demo-vendor']}
NOTICE = b'copyright fixture\r\n\xff\n'
META = json.dumps({'name': ROW['name'], 'version': ROW['version'], 'license': 'MIT'}).encode()


def archive(members):
    output = BytesIO()
    with tarfile.open(fileobj=output, mode='w:gz') as tar:
        for path, contents in members:
            entry = tarfile.TarInfo(path)
            if contents is None:
                entry.type = tarfile.SYMTYPE
                entry.linkname = 'other'
                tar.addfile(entry)
            else:
                entry.size = len(contents)
                tar.addfile(entry, BytesIO(contents))
    return output.getvalue()


class FrontendVendorNoticeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.cache = self.root / 'cache'
        self.cache.mkdir()
        self.checkout = self.root / 'checkout'
        (self.checkout / 'frontend').mkdir(parents=True)
        self.lock = self.checkout / 'frontend/package-lock.json'

    def install_cache(self, raw):
        hashed = hashlib.sha512(raw).digest()
        text = hashed.hex()
        path = self.cache / '_cacache/content-v2/sha512' / text[:2] / text[2:4] / text[4:]
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(raw)
        return 'sha512-' + base64.b64encode(hashed).decode('ascii'), path

    def fake_proof(self, locked, row=ROW):
        self.lock.write_text(json.dumps({'packages': locked}))
        proof = dict.fromkeys(('artifact_sha256', 'revision', 'manifest_sha256', 'baseline_artifacts',
                               'frontend_revision', 'frontend_source_sha256'), 'fixture')
        proof.update(frontend_lock_sha256=hashlib.sha256(self.lock.read_bytes()).hexdigest(), packages=[row])
        return patch.object(vendor, 'inventory', return_value=proof)

    def test_exact_root_notes_and_bytes_from_verified_tarball_only(self):
        raw = archive([(vendor.PACKAGE_JSON, META), ('package/THIRD_PARTY_NOTICES.md', NOTICE),
                       ('package/nested/NOTICE', b'not covered'), ('other/NOTICE', b'not covered'),
                       ('package/LICENSE', b'companion Vite report')])
        pin, _ = self.install_cache(raw)
        locked = {ROW['matching_lock_paths'][0]: {'integrity': pin}}
        with self.fake_proof(locked):
            result = vendor.collect(self.checkout, None, (), self.cache)
            self.assertEqual(result, vendor.collect(self.checkout, None, (), self.cache))
        row, = result['packages']
        self.assertEqual(row['npm_integrity'], pin)
        note, = row['notices']
        self.assertEqual(note['path'], 'package/THIRD_PARTY_NOTICES.md')
        self.assertEqual(base64.b64decode(note['content_base64'], validate=True), NOTICE)
        self.assertEqual(note['sha256'], hashlib.sha256(NOTICE).hexdigest())
        self.assertEqual(note['size'], len(NOTICE))

    def test_missing_or_changed_cache_bytes_fail_before_tar_is_opened(self):
        raw = archive([(vendor.PACKAGE_JSON, META)])
        pin, path = self.install_cache(raw)
        locked = {ROW['matching_lock_paths'][0]: {'integrity': pin}}
        with self.fake_proof(locked), patch.object(vendor.tarfile, 'open') as opened:
            path.write_bytes(raw + b'changed')
            with self.assertRaisesRegex(ValueError, 'integrity differs'):
                vendor.collect(self.checkout, None, (), self.cache)
            path.unlink()
            with self.assertRaisesRegex(ValueError, 'missing from the local cache'):
                vendor.collect(self.checkout, None, (), self.cache)
            opened.assert_not_called()

    def test_same_name_version_with_different_archives_is_ambiguous(self):
        old, _ = self.install_cache(archive([(vendor.PACKAGE_JSON, META), ('package/NOTICE', b'old')]))
        other, _ = self.install_cache(archive([(vendor.PACKAGE_JSON, META), ('package/NOTICE', b'other')]))
        locked = {'node_modules/one': {'integrity': old}, 'node_modules/two': {'integrity': other}}
        with self.fake_proof(locked, dict(ROW, matching_lock_paths=list(locked))):
            with self.assertRaisesRegex(ValueError, 'Ambiguous or absent npm archive identity'):
                vendor.collect(self.checkout, None, (), self.cache)

    def test_pin_does_not_substitute_for_the_package_identity(self):
        wrong = archive([(vendor.PACKAGE_JSON, json.dumps({'name': 'other', 'version': '1.2.3'}).encode())])
        pin, _ = self.install_cache(wrong)
        with self.fake_proof({ROW['matching_lock_paths'][0]: {'integrity': pin}}):
            with self.assertRaisesRegex(ValueError, 'metadata disagrees'):
                vendor.collect(self.checkout, None, (), self.cache)

    def test_oversized_nonregular_or_repeated_root_records_refuse_report(self):
        for members in ([(vendor.PACKAGE_JSON, META), ('package/NOTICE', None)],
                        [(vendor.PACKAGE_JSON, META), ('package/NOTICE', NOTICE), ('package/NOTICE', NOTICE)],
                        [(vendor.PACKAGE_JSON, b'null'), (vendor.PACKAGE_JSON, META)]):
            with self.subTest(members=members), self.assertRaisesRegex(ValueError, 'one bounded regular'):
                vendor.read_notice_members(archive(members), ROW)
        raw = archive([(vendor.PACKAGE_JSON, META), ('package/NOTICE', NOTICE)])
        with patch.object(vendor, 'MAX_EXPANDED_BYTES', 512):
            with self.assertRaisesRegex(ValueError, 'exceeds expanded byte limit'):
                vendor.read_notice_members(raw, ROW)
        with patch.object(vendor, 'MAX_MEMBERS', 1):
            with self.assertRaisesRegex(ValueError, 'expanded size or member limit'):
                vendor.read_notice_members(raw, ROW)

    def test_no_root_notice_is_explicit_and_uses_exact_npm_identity(self):
        self.assertEqual(vendor.read_notice_members(archive([
            (vendor.PACKAGE_JSON, META), ('package/nested/NOTICE', NOTICE),
        ]), ROW), [])


if __name__ == '__main__':
    unittest.main()
