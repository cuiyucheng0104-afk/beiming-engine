# -*- coding: utf-8 -*-
"""Step 0 溯源与合规门禁（tools/verify_provenance.py）单元测试：正向通过 + 4 类违规注入改坏即红。"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..')))
from tools import verify_provenance  # noqa: E402

_REPO_ROOT = Path(__file__).resolve().parents[2]
_TOOL = _REPO_ROOT / 'tools' / 'verify_provenance.py'


def _make_clean_sandbox(root: Path) -> None:
    """构造最小合规公仓沙盒，用于精确验证各类违规注入必红。"""
    (root / 'engine' / 'audio').mkdir(parents=True, exist_ok=True)
    (root / 'tools').mkdir(parents=True, exist_ok=True)
    (root / 'docs' / 'rights').mkdir(parents=True, exist_ok=True)
    (root / 'tests' / 'audio').mkdir(parents=True, exist_ok=True)

    manifest = {
        'schema': 'beiming.sfx-manifest/2',
        'mode': 'byo-local-scan',
        'source': {
            'provider': 'byo',
            'config_default': '~/.config/beiming/sfx.json',
            'env_config': 'BEIMING_SFX_CONFIG',
            'env_root': 'BEIMING_SFX_ROOT',
            'env_cache': 'BEIMING_SFX_CACHE',
            'rights': 'byo-commercial',
            'allowed_licenses': ['cc0', 'byo-commercial', 'owner-confirmed', 'procedural-generated', 'mit', 'apache-2.0'],
        },
        'stats': {'total': 0, 'active': 0, 'defective': 0, 'roots': 0, 'sublibraries': 0},
        'roots': [],
    }
    (root / 'engine' / 'audio' / 'sfx_library_manifest.json').write_text(
        json.dumps(manifest, indent=2) + '\n', encoding='utf-8',
    )
    (root / 'engine' / 'audio' / 'sfx_library.py').write_text('# clean module\n', encoding='utf-8')
    (root / 'docs' / 'rights' / 'sfx-library.md').write_text('# BYO SFX Guide\n', encoding='utf-8')


def _run_cli(*argv):
    return subprocess.run(
        [sys.executable, str(_TOOL), *argv],
        capture_output=True, text=True, encoding='utf-8',
    )


class VerifyProvenanceLiveRepoTests(unittest.TestCase):
    def test_live_repository_passes_with_zero_violations(self):
        res = verify_provenance.verify_provenance(_REPO_ROOT)
        self.assertTrue(res['ok'], f"仓库应零违规，实际：{res['findings']}")
        self.assertEqual(res['violation_count'], 0)
        self.assertEqual(res['checks'], {
            'no_gdrive_hardcode': 0,
            'no_static_private_index': 0,
            'no_private_leak': 0,
            'license_whitelist': 0,
        })

    def test_live_cli_json_exits_zero(self):
        r = _run_cli('--json')
        self.assertEqual(r.returncode, 0, r.stderr or r.stdout)
        env = json.loads(r.stdout)
        self.assertTrue(env['ok'])
        self.assertEqual(env['data']['violation_count'], 0)


class VerifyProvenanceNegativeMutationTests(unittest.TestCase):
    """4 类违规注入改坏即红断言（Fail-Closed）。"""

    def test_sandbox_clean_baseline_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _make_clean_sandbox(root)
            res = verify_provenance.verify_provenance(root)
            self.assertTrue(res['ok'], res['findings'])

    def test_mutation_1_gdrive_hardcode_is_blocked(self):
        # 分别注入 folder URL / rclone gdrive / folder_id / provider=gdrive
        payloads = [
            ('engine/audio/bad_url.py', 'URL = "https://drive.' + 'google.com/drive/folders/AbCdEfGhIjKlMnOpQrStUvWxYz"\n'),
            ('tools/bad_remote.py', 'REM = "' + 'gdrive' + ':my-private-sfx"\n'),
            ('docs/rights/bad_id.md', 'folder_id: "1234567890abcdefghijKLMNOP"\n'),
            ('engine/audio/bad_prov.json', '{"provider": "' + 'gdrive' + '"}\n'),
        ]
        for rel_file, content in payloads:
            with self.subTest(file=rel_file), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                _make_clean_sandbox(root)
                p = root / rel_file
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(content, encoding='utf-8')
                res = verify_provenance.verify_provenance(root)
                self.assertFalse(res['ok'])
                self.assertGreater(res['checks']['no_gdrive_hardcode'], 0, res)
                r = _run_cli('--root', str(root), '--json')
                self.assertEqual(r.returncode, 4)

    def test_mutation_2_static_private_index_reflow_is_blocked(self):
        cases = [
            ('engine/audio/sfx_library_index.jsonl', b'{"dirs":[]}\n'),
            ('engine/audio/sfx_library_gids.json.gz', b'\x1f\x8b\x08\x00dummy'),
            ('engine/audio/big_private_dump.jsonl', b'x' * (verify_provenance.MAX_STATIC_INDEX_BYTES + 10)),
        ]
        for rel_file, data in cases:
            with self.subTest(file=rel_file), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                _make_clean_sandbox(root)
                (root / rel_file).write_bytes(data)
                res = verify_provenance.verify_provenance(root)
                self.assertFalse(res['ok'])
                self.assertGreater(res['checks']['no_static_private_index'], 0, res)
                r = _run_cli('--root', str(root), '--json')
                self.assertEqual(r.returncode, 4)

    def test_mutation_3_private_ip_host_path_and_internal_hostname_blocked(self):
        leaks = [
            ('private_ip_192', 'engine/audio/sfx_library.py', 'HOST = "' + '192.168' + '.1.99"\n'),
            ('private_ip_10', 'docs/rights/sfx-library.md', 'server ' + '10.0.0' + '.12\n'),
            ('private_ip_172', 'docs/rights/sfx-library.md', 'nas ' + '172.16.5' + '.4\n'),
            ('mac_user_path', 'engine/audio/sfx_library.py', 'P = "/' + 'Users/alice/sfx/lib"\n'),
            ('linux_home_path', 'docs/rights/sfx-library.md', '/' + 'home/bob/sfx/\n'),
            ('win_user_path', 'docs/rights/sfx-library.md', 'C:\\' + 'Users\\dev\\sfx\\\n'),
            ('mnt_data_path', 'docs/rights/sfx-library.md', '/' + 'mnt/data1/share/sfx/\n'),
            ('internal_host', 'tests/audio/test_sfx_library.py', '# connects to ' + 'rog-' + '5090\n'),
            ('corp_domain', 'engine/audio/sfx_library.py', 'SMB = "files.corp.' + 'internal"\n'),
        ]
        for name, rel_file, content in leaks:
            with self.subTest(case=name), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                _make_clean_sandbox(root)
                p = root / rel_file
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(content, encoding='utf-8')
                res = verify_provenance.verify_provenance(root)
                self.assertFalse(res['ok'], f'{name} 应被拦截')
                self.assertGreater(res['checks']['no_private_leak'], 0, res)
                r = _run_cli('--root', str(root), '--json')
                self.assertEqual(r.returncode, 4)

    def test_mutation_4_license_whitelist_and_config_validation(self):
        # 4a. manifest 未知/空 rights 或旧 schema
        for mutate_name, mutator in (
            ('empty_rights', lambda m: m['source'].__setitem__('rights', '')),
            ('unknown_rights', lambda m: m['source'].__setitem__('rights', 'unverified-rip')),
            ('old_schema', lambda m: m.__setitem__('schema', 'beiming.sfx-manifest/1')),
            ('bad_root_license', lambda m: m.__setitem__('roots', [{'name': 'r1', 'license': 'mystery'}])),
        ):
            with self.subTest(case=mutate_name), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                _make_clean_sandbox(root)
                mp = root / 'engine' / 'audio' / 'sfx_library_manifest.json'
                m = json.loads(mp.read_text(encoding='utf-8'))
                mutator(m)
                mp.write_text(json.dumps(m, indent=2), encoding='utf-8')
                res = verify_provenance.verify_provenance(root)
                self.assertFalse(res['ok'], f'{mutate_name} 应被拦截')
                self.assertGreater(res['checks']['license_whitelist'], 0, res)
                r = _run_cli('--root', str(root), '--json')
                self.assertEqual(r.returncode, 4)

        # 4b. BYO config (--config) 含非法 license 或路径穿越必须失败；合法配置通过
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _make_clean_sandbox(root)

            good_cfg = root / 'good_sfx.json'
            good_cfg.write_text(json.dumps({
                'schema': 'beiming.sfx-config/1',
                'roots': [
                    {'name': 'cc0_dir', 'path': '/mnt/sfx/cc0', 'license': 'cc0'},
                    {'name': 'win_share', 'path': r'\\fileserver\share\sfx', 'license': 'byo-commercial'},
                ],
            }), encoding='utf-8')
            r_ok = _run_cli('--root', str(root), '--config', str(good_cfg), '--json')
            self.assertEqual(r_ok.returncode, 0, r_ok.stderr or r_ok.stdout)

            bad_lic_cfg = root / 'bad_lic.json'
            bad_lic_cfg.write_text(json.dumps({
                'schema': 'beiming.sfx-config/1',
                'roots': [{'name': 'x', 'path': '/mnt/sfx', 'license': 'unknown-license'}],
            }), encoding='utf-8')
            r_bad1 = _run_cli('--root', str(root), '--config', str(bad_lic_cfg), '--json')
            self.assertEqual(r_bad1.returncode, 4)

            bad_trav_cfg = root / 'bad_trav.json'
            bad_trav_cfg.write_text(json.dumps({
                'schema': 'beiming.sfx-config/1',
                'roots': [{'name': 'x', 'path': '/mnt/sfx/../../etc', 'license': 'cc0'}],
            }), encoding='utf-8')
            r_bad2 = _run_cli('--root', str(root), '--config', str(bad_trav_cfg), '--json')
            self.assertEqual(r_bad2.returncode, 4)

    def test_mutation_5_non_object_top_level_json_rejected(self):
        """P2 回归：manifest 或 config 顶层为非对象 JSON（[]/null/数字/字符串）时必须 Fail-Closed 拒过。"""
        non_objects = (
            ('array', '[]'),
            ('null', 'null'),
            ('number', '42'),
            ('string', '"oops"'),
        )
        for label, payload in non_objects:
            with self.subTest(target='manifest', kind=label), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                _make_clean_sandbox(root)
                mp = root / 'engine' / 'audio' / 'sfx_library_manifest.json'
                mp.write_text(payload + '\n', encoding='utf-8')
                res = verify_provenance.verify_provenance(root)
                self.assertFalse(res['ok'], f'manifest={payload} 必须被拦截')
                self.assertGreater(res['checks']['license_whitelist'], 0, res)
                self.assertTrue(any(f['rule'] == 'manifest_not_object' for f in res['findings']), res)
                r = _run_cli('--root', str(root), '--json')
                self.assertEqual(r.returncode, 4)

            with self.subTest(target='config', kind=label), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                _make_clean_sandbox(root)
                cfg = root / 'bad_top_cfg.json'
                cfg.write_text(payload + '\n', encoding='utf-8')
                res = verify_provenance.verify_provenance(root, config_path=cfg)
                self.assertFalse(res['ok'], f'config={payload} 必须被拦截')
                self.assertGreater(res['checks']['license_whitelist'], 0, res)
                self.assertTrue(any(f['rule'] == 'config_not_object' for f in res['findings']), res)
                r = _run_cli('--root', str(root), '--config', str(cfg), '--json')
                self.assertEqual(r.returncode, 4)

    def test_mutation_6_json_escaped_windows_user_path_blocked(self):
        """P2 回归：JSON 序列化转义的双反斜杠或 Unicode 转义 Windows 用户路径必须被拦截。"""
        sep = chr(92)
        win_user_path = sep.join(('C:', 'Users', 'alice', 'sfx'))

        # 1. json.dumps 序列化 Windows 用户路径写入仓库内 JSON
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _make_clean_sandbox(root)
            leak_json = json.dumps({'roots': [{'path': win_user_path}]})
            self.assertIn(sep + sep, leak_json)
            (root / 'engine' / 'audio' / 'leaked_roots.json').write_text(leak_json + '\n', encoding='utf-8')
            res = verify_provenance.verify_provenance(root)
            self.assertFalse(res['ok'], 'JSON 转义的 Windows 用户路径必须被拦截')
            self.assertGreater(res['checks']['no_private_leak'], 0, res)
            r = _run_cli('--root', str(root), '--json')
            self.assertEqual(r.returncode, 4)

        # 2. manifest 中携带 json.dumps 序列化后的 Windows 用户路径
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _make_clean_sandbox(root)
            mp = root / 'engine' / 'audio' / 'sfx_library_manifest.json'
            m = json.loads(mp.read_text(encoding='utf-8'))
            m['roots'] = [{'name': 'local', 'path': win_user_path, 'license': 'cc0'}]
            mp.write_text(json.dumps(m, indent=2) + '\n', encoding='utf-8')
            res = verify_provenance.verify_provenance(root)
            self.assertFalse(res['ok'], 'manifest 内 JSON 转义的 Windows 用户路径必须被拦截')
            self.assertGreater(res['checks']['no_private_leak'], 0, res)
            r = _run_cli('--root', str(root), '--json')
            self.assertEqual(r.returncode, 4)

        # 3. Unicode 反斜杠转义绕过原始文本正则时，递归扫描解码 JSON 字符串值仍必拦截
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _make_clean_sandbox(root)
            esc_bs = sep + 'u005c'
            escaped_path = esc_bs.join(('C:', 'Users', 'alice', 'sfx'))
            escaped_payload = '{"roots": [{"path": "' + escaped_path + '"}]}\n'
            (root / 'engine' / 'audio' / 'unicode_escaped.json').write_text(escaped_payload, encoding='utf-8')
            res = verify_provenance.verify_provenance(root)
            self.assertFalse(res['ok'], 'Unicode 转义的 Windows 用户路径必须被解码扫描拦截')
            self.assertGreater(res['checks']['no_private_leak'], 0, res)
            r = _run_cli('--root', str(root), '--json')
            self.assertEqual(r.returncode, 4)


if __name__ == '__main__':
    unittest.main()
