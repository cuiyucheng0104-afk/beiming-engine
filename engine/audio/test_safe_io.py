# -*- coding: utf-8 -*-
"""engine/audio/_safe_io.py 单元测试（含 Windows realpath 竞态、junction 与 8 类对抗夹具全覆盖）。"""
from __future__ import annotations
import importlib.util, json, os, tempfile, unittest  # noqa: E401
from pathlib import Path
from unittest import mock
from engine.audio import _safe_io as sio

_FIXTURES_PATH = Path(__file__).resolve().parents[2] / 'tests' / 'helpers' / 'adversarial-fixtures.py'
_SPEC = importlib.util.spec_from_file_location('beiming_adversarial_fixtures', _FIXTURES_PATH)
assert _SPEC and _SPEC.loader
fx = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(fx)


class TestSafeIo(unittest.TestCase):
    def test_strip_win_ext_and_resolve_norm_race(self):
        for case in fx.win_extended_prefixes():
            self.assertEqual(sio.strip_win_ext(case['input']), case['expected'])
        self.assertEqual(sio.strip_win_ext('/tmp/audio/a.wav'), '/tmp/audio/a.wav')
        self.assertEqual(sio.strip_win_ext('\\\\?\\UNC\\'), '\\\\?\\UNC\\')
        for bad in (None, 123, {}, ['a'], True, b'raw'):
            with self.assertRaises(TypeError):
                sio.strip_win_ext(bad)  # type: ignore[arg-type]
        leaked, expected = '\\\\?\\' + 'C:' + '\\w\\cache\\clip.wav', 'C:' + '\\w\\cache\\clip.wav'
        with mock.patch.object(os.path, 'realpath', return_value=leaked):
            self.assertEqual(str(sio.resolve_norm(leaked)), expected)
        with mock.patch.object(os.path, 'realpath', return_value='\\\\?\\UNC\\srv\\share\\clip.wav'):
            self.assertEqual(str(sio.resolve_norm('\\\\?\\UNC\\srv\\share\\clip.wav')), '\\\\srv\\share\\clip.wav')

    def test_is_reparse_or_symlink_and_junction_compat(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            real_dir = root / 'real'
            real_dir.mkdir()
            self.assertFalse(sio.is_reparse_or_symlink(real_dir))
            with fx.dangling_symlink(root) as dlink:
                self.assertTrue(sio.is_reparse_or_symlink(dlink))
                self.assertTrue(sio.is_reparse_or_symlink(str(dlink.path) + '/'))
            self.assertFalse(dlink.path.exists() or os.path.islink(dlink.path))
            with mock.patch.object(os.path, 'isjunction', return_value=True, create=True):
                self.assertTrue(sio.is_reparse_or_symlink(real_dir))
            with mock.patch.object(os.path, 'isjunction', None, create=True):
                self.assertFalse(sio.is_reparse_or_symlink(real_dir))

    def test_safe_child_path_containment_and_adversarial_vectors(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            base, outside = root / 'base', root / 'outside'
            base.mkdir(); outside.mkdir()
            (outside / 'secret.txt').write_text('secret', encoding='utf-8')
            self.assertEqual(sio.safe_child_path(base, 'tier1', 'clip.wav'), sio.resolve_norm(base) / 'tier1' / 'clip.wav')
            with self.assertRaises(FileNotFoundError):
                sio.safe_child_path(base, 'missing.wav', allow_missing_leaf=False)
            for args in ((), ('.',)):
                with self.assertRaises(ValueError):
                    sio.safe_child_path(base, *args)
            for payload in fx.traversal_payloads():
                if payload != 'safe\\link':
                    with self.assertRaises(ValueError, msg=f'应拦截：{payload!r}'):
                        sio.safe_child_path(base, payload)
            for mut in fx.non_string_type_mutations():
                with self.assertRaises(ValueError):
                    sio.safe_child_path(base, mut)
            with fx.dangling_symlink(base, 'dlink'):
                with self.assertRaises(ValueError): sio.safe_child_path(base, 'dlink')
                with self.assertRaises(ValueError): sio.safe_child_path(base, 'dlink', 'leaf.wav')
            with fx.escape_symlink(base, root / 'base-evil', 'sib-link'):
                with self.assertRaises(ValueError): sio.safe_child_path(base, 'sib-link', 'x.txt')
            with fx.escape_symlink(base, outside, 'elink'):
                with self.assertRaises(ValueError): sio.safe_child_path(base, 'elink', 'secret.txt')
            if os.name != 'nt':
                with fx.escape_symlink(base, outside, 'safe\\link'):
                    with self.assertRaises(ValueError): sio.safe_child_path(base, 'safe\\link')
            jdir = base / 'jdir'
            jdir.mkdir()
            with mock.patch.object(os.path, 'isjunction', side_effect=lambda p: Path(p) == sio.resolve_norm(jdir), create=True):
                with self.assertRaises(ValueError): sio.safe_child_path(base, 'jdir', 'clip.wav')
            (base / 'plain.txt').write_text('x', encoding='utf-8')
            with self.assertRaises(ValueError): sio.safe_child_path(base, 'plain.txt', 'child.wav')

    def test_atomic_write_bytes_guards_and_zero_tmp_residue(self):
        with tempfile.TemporaryDirectory() as td:
            root = sio.resolve_norm(td)
            base, outside = root / 'base', root / 'outside'
            base.mkdir(); outside.mkdir()
            dest = base / 'lock.json'
            self.assertEqual(sio.atomic_write_bytes(dest, b'{"ok":true}'), dest)
            self.assertEqual(dest.read_bytes(), b'{"ok":true}')
            self.assertEqual(list(base.glob('*.tmp')), [])
            with fx.dangling_symlink(base, 'sym-dest') as dlink:
                with self.assertRaises(ValueError): sio.atomic_write_bytes(dlink.path, b'evil')
                self.assertFalse(dlink.target.exists())
            outside_sub = outside / 'sub'; outside_sub.mkdir(); (outside_sub / 'keep.bin').write_bytes(b'keep')
            with fx.escape_symlink(base, outside, 'sym-dir') as elink:
                with self.assertRaises(ValueError): sio.atomic_write_bytes(elink.path / 'pwn.bin', b'evil')
                with self.assertRaises(ValueError): sio.atomic_write_bytes(elink.path / 'sub' / 'state', b'evil')
                with self.assertRaises(ValueError): sio.atomic_write_bytes(elink.path / 'sub' / 'keep.bin', b'evil')
                self.assertFalse((outside / 'pwn.bin').exists() or (outside_sub / 'state').exists())
                self.assertEqual((outside_sub / 'keep.bin').read_bytes(), b'keep')
                self.assertEqual([p.name for p in outside_sub.iterdir()], ['keep.bin'])
            jdir = base / 'jdir'; (jdir / 'sub').mkdir(parents=True)
            with mock.patch.object(os.path, 'isjunction', side_effect=lambda p: Path(p) == jdir, create=True):
                with self.assertRaises(ValueError): sio.atomic_write_bytes(jdir / 'sub' / 'state', b'evil')
            self.assertFalse((jdir / 'sub' / 'state').exists())
            with mock.patch.object(os, 'replace', side_effect=OSError('disk full')):
                with self.assertRaises(OSError): sio.atomic_write_bytes(dest, b'fail')
            self.assertEqual(dest.read_bytes(), b'{"ok":true}')
            self.assertEqual(list(base.glob('*.tmp')), [])
            seen: list[tuple[str, int]] = []
            reentrant = fx.reentrant_payload(lambda phase, n: seen.append((phase, n)))
            with self.assertRaises(TypeError): sio.atomic_write_bytes(dest, reentrant)  # type: ignore[arg-type]
            self.assertEqual(seen, [])
            self.assertEqual(reentrant.value, 'reentrant-1')
            self.assertEqual(json.loads(json.dumps(reentrant, default=lambda o: o.to_json())), {'ok': True, 'calls': 2})
            self.assertEqual(seen, [('getter', 1), ('to_json', 2)])

    def test_escape_symlink_resolves_relative_target(self):
        with tempfile.TemporaryDirectory() as td:
            root = sio.resolve_norm(td)
            base, outside = root / 'base', root / 'outside'; base.mkdir(); outside.mkdir()
            (outside / 'probe.txt').write_text('ok', encoding='utf-8')
            prev_cwd = os.getcwd()
            try:
                os.chdir(root)
                with fx.escape_symlink('base', 'outside') as elink:
                    self.assertEqual(elink.target, Path(os.path.abspath('outside')))
                    self.assertTrue(elink.path.exists() and elink.path.is_dir())
                    self.assertEqual(sio.resolve_norm(elink.path), outside)
                    self.assertEqual((elink.path / 'probe.txt').read_text(encoding='utf-8'), 'ok')
                self.assertFalse(os.path.islink(base / 'escape-link'))
            finally: os.chdir(prev_cwd)

    def test_ndjson_and_unicode_confusable_fixture_vectors(self):
        for sample in fx.truncated_or_corrupt_ndjson():
            broken = False
            for ln in [s for s in sample.splitlines() if s.strip()]:
                try: json.loads(ln, parse_constant=lambda c: (_ for _ in ()).throw(ValueError(c)))
                except (ValueError, UnicodeDecodeError): broken = True
            self.assertTrue(broken, f'样本应含损坏行：{sample!r}')
        conf = fx.unicode_confusables()
        self.assertTrue(any('\u200B' in s for s in conf) and any('\uFEFF' in s for s in conf) and any('\uFF0F' in s for s in conf))


if __name__ == '__main__':
    unittest.main()
