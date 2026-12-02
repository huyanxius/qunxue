import base64
import hashlib
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

TOOLS = Path(__file__).resolve().parents[2] / 'tools'
sys.path.insert(0, str(TOOLS))
import frontend_asset_origins as assets

SOURCE = b'git source fixture'
VENDOR = b'npm source fixture'
PUBLIC = b'public copied fixture'


class FrontendCopiedOriginsTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.repo, self.cache = self.root/'repo', self.root/'cache'
        self.repo.mkdir()
        self.cache.mkdir()
        for name, source in [('src/icon.svg', SOURCE), ('public/guide.txt', PUBLIC)]:
            p = self.repo/'frontend'/name
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(source)
        self.git('init','-q')
        self.git('add','frontend')
        self.git('-c','user.name=fixture','-c','user.email=fixture@example.test',
                 '-c','core.hooksPath=/dev/null','commit','-qm','asset origins fixture')
        self.head = self.git('rev-parse','HEAD')
        package = BytesIO()
        with tarfile.open(fileobj=package, mode='w:gz') as tar:
            for name,data in [('package/package.json',json.dumps({'name':'@fixture/icons','version':'1.2.3'}).encode()),
                              ('package/icons/third-party.svg',VENDOR)]:
                item = tarfile.TarInfo(name)
                item.size = len(data)
                tar.addfile(item, BytesIO(data))
        data = package.getvalue()
        d = hashlib.sha512(data).digest()
        h = d.hex()
        self.entry = self.cache/'_cacache/content-v2/sha512'/h[:2]/h[2:4]/h[4:]
        self.entry.parent.mkdir(parents=True)
        self.entry.write_bytes(data)
        self.lock = {'packages':{'node_modules/@fixture/icons':{
            'version':'1.2.3','integrity':'sha512-'+base64.b64encode(d).decode()}}}
        self.map = {p: assets.sha(b) for p,b in [('assets/icon-a.svg',SOURCE),
                                                ('assets/vendor-b.svg',VENDOR),
                                                ('guide.txt',PUBLIC),
                                                ('index.html',b'HTML fixture'),
                                                ('assets/bundled.css',b'transformed CSS fixture')]}
        self.observer = {'publicDir':'public','assets':[
            {'file':'assets/icon-a.svg','sha256':assets.sha(SOURCE),'originals':['src/icon.svg']},
            {'file':'assets/vendor-b.svg','sha256':assets.sha(VENDOR),
             'originals':['node_modules/@fixture/icons/icons/third-party.svg']},
            {'file':'assets/bundled.css','sha256':assets.sha(b'transformed CSS fixture'),'originals':[]},
        ]}

    def git(self,*args):
        return subprocess.check_output(['git',*args], cwd=self.repo, text=True).strip()

    def check(self, cache=True):
        return assets.copied_assets(self.repo,self.head,self.lock,self.map,self.observer,
                                    self.cache if cache else None)

    def test_git_bundled_npm_and_public_proofs_without_css_claim(self):
        proofs = self.check()
        self.assertEqual({r['type'] for r in proofs},{'git-bundled-copy','npm-original-copy','git-public-copy'})
        self.assertNotIn('assets/bundled.css',{r['output'] for r in proofs})
        self.assertEqual(next(r for r in proofs if r['type']=='npm-original-copy')['sha256'],assets.sha(VENDOR))
        self.assertEqual(proofs,self.check())

    def test_missing_and_multi_origin_entries_fail_closed(self):
        for possible in ([], ['src/icon.svg','public/guide.txt'], ['../source.svg']):
            with self.subTest(possible=possible), self.assertRaisesRegex(ValueError,'Unknown or ambiguous'):
                self.observer['assets'][0]['originals'] = possible
                self.check()

    def test_duplicate_bundler_output_rows_are_not_silently_chosen(self):
        self.observer['assets'].append(self.observer['assets'][0])
        with self.assertRaisesRegex(ValueError,'Duplicate or unshipped'):
            self.check()

    def test_wrong_locked_asset_bytes_and_wrong_vite_digest_are_rejected(self):
        self.observer['assets'][0]['originals'] = ['public/guide.txt']
        with self.assertRaisesRegex(ValueError,'not byte-identical'):
            self.check()
        self.observer['assets'][0]['sha256'] = '0'*64
        with self.assertRaisesRegex(ValueError,'differs from final release bytes'):
            self.check()

    def test_copied_public_only_known_and_collision_rejected(self):
        self.observer['assets'].append({'file':'guide.txt','sha256':assets.sha(PUBLIC),
                                        'originals':['public/guide.txt']})
        with self.assertRaisesRegex(ValueError,'Public and bundled origins collide'):
            self.check()
        self.observer['assets'].pop()
        self.observer['publicDir']='missing'
        with self.assertRaisesRegex(ValueError,'no verified public source'):
            self.check()

    def test_missing_or_tampered_npm_cache_is_not_replaced_with_installed_bytes(self):
        with self.assertRaisesRegex(ValueError,'npm-cache is required'):
            self.check(cache=False)
        self.entry.write_bytes(self.entry.read_bytes()+b'changed')
        with self.assertRaisesRegex(ValueError,'integrity differs from the lock'):
            self.check()


if __name__ == '__main__':
    unittest.main()
