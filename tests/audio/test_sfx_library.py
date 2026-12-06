# -*- coding: utf-8 -*-
"""通用 BYO 音效库与本地 FTS5 扫盘（engine/audio/sfx_library.py）单元测试。

覆盖：
  - BOM CSV 离线解析、瑕疵标记、错误行号与 JSONL 往返（向后兼容）；
  - 多目录 BYO 扫盘自动建 FTS5 索引（WAV/AIFF/FLAC 纯 Python 头解析 + OGG/MP3/M4A 魔数校验与降级）；
  - 按 (root_id, rel_path, mtime_ns, size) O(1) 增量更新（未变跳过、新增、修改清旧词、删除自动清理）；
  - 0 字节文件与损坏文件头跳过统计；
  - Windows UNC / 盘符 / macOS /Volumes / Linux /mnt 路径规范化与路径穿越拦截；
  - 配置文件与环境变量优先级（BEIMING_SFX_CONFIG / BEIMING_SFX_ROOT / BEIMING_SFX_CACHE）及许可白名单拒绝；
  - UCS 命名提取与加权分类归一化（验证修复 creature / ui_scifi 偏科）；
  - 无外库 CI 离线优雅降级（0 网络请求）与完整 CLI 子命令。
"""
import json
import os
import struct
import subprocess
import sys
import tempfile
import unittest
import warnings
from pathlib import Path
from unittest import mock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..')))
from engine.audio import sfx_library  # noqa: E402

_CSV = (
    '品牌,子库,文件名,所在目录,格式,时长(秒),采样率,位深,声道,大小(MB),描述/关键词,分类,子分类,录制/设计者,描述来源\r\n'
    'TestBrand,Sub A,ok_hit.wav,Lib/Sub A,wav,1.50,48000,24,2,1.0,"water, splash, droplet",Water,,Tester,附带表格\r\n'
    'TestBrand,Sub A,renamed.wav,Lib/Sub A,wav,2.00,48000,24,2,1.0,"metal impact clang",Metal,,Tester,附带表格\r\n'
    'TestBrand,Sub A,renamed2.aif,Lib/Sub A,aif,2.50,48000,24,2,1.0,"metal clank ring",Metal,,Tester,附带表格\r\n'
    'TestBrand,Sub B,deleted.wav,Lib/Sub B,wav,3.00,48000,24,2,1.0,"footsteps wood",Foley,,Tester,附带表格\r\n'
)
_DEFECTS = (
    '# 音效库解压瑕疵清单（测试）\n\n'
    '## 扩展名 .wav 但文件头为 FORM（实为 AIFF）：2 个\n'
    'Lib/Sub A/renamed.wav\n'
    'Lib/Sub A/renamed2.wav\n\n'
    '## 0 字节空文件：1 个\n'
    'Lib/Sub B/deleted.wav\n\n'
    '## 处理记录（测试）\n'
    '- 已处理\n'
)
_HEADER = _CSV.split('\r\n')[0] + '\r\n'
_TOOL = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'tools', 'sfx_library.py')


def _make_wav_bytes(sr: int = 48000, ch: int = 2, bits: int = 16, dur_s: float = 0.5) -> bytes:
    n_frames = max(1, int(round(sr * dur_s)))
    block_align = ch * (bits // 8)
    byte_rate = sr * block_align
    data_size = n_frames * block_align
    fmt = struct.pack('<4sIHHIIHH', b'fmt ', 16, 1, ch, sr, byte_rate, block_align, bits)
    data = struct.pack('<4sI', b'data', data_size) + (b'\x00' * data_size)
    riff_size = 4 + len(fmt) + len(data)
    return struct.pack('<4sI4s', b'RIFF', riff_size, b'WAVE') + fmt + data


def _encode_ieee_extended_80(val: float) -> bytes:
    if val <= 0:
        return b'\x00' * 10
    import math
    mant, exp = math.frexp(val)
    expon = exp + 16382
    hi = int(mant * (1 << 32))
    return struct.pack('>HII', expon, hi, 0)


def _make_aiff_bytes(sr: int = 44100, ch: int = 2, bits: int = 24, dur_s: float = 1.0) -> bytes:
    n_frames = max(1, int(round(sr * dur_s)))
    comm_body = struct.pack('>HIH', ch, n_frames, bits) + _encode_ieee_extended_80(float(sr))
    comm = struct.pack('>4sI', b'COMM', len(comm_body)) + comm_body
    ssnd = struct.pack('>4sIII', b'SSND', 8, 0, 0)
    form_size = 4 + len(comm) + len(ssnd)
    return struct.pack('>4sI4s', b'FORM', form_size, b'AIFF') + comm + ssnd


def _make_flac_bytes(sr: int = 48000, ch: int = 2, bits: int = 24, dur_s: float = 2.0) -> bytes:
    total_samples = int(round(sr * dur_s))
    packed = (
        ((sr & 0xFFFFF) << 44)
        | (((ch - 1) & 0x7) << 41)
        | (((bits - 1) & 0x1F) << 36)
        | (total_samples & 0xFFFFFFFFF)
    )
    streaminfo = (b'\x00' * 10) + packed.to_bytes(8, 'big') + (b'\x00' * 16)
    hdr = bytes([0x80]) + len(streaminfo).to_bytes(3, 'big')
    return b'fLaC' + hdr + streaminfo


def _write_file(path: Path, data: bytes) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def _build(tmp):
    csv_path = os.path.join(tmp, '总目录.csv')
    defects_path = os.path.join(tmp, '瑕疵清单.txt')
    with open(csv_path, 'wb') as f:
        f.write(b'\xef\xbb\xbf' + _CSV.encode('utf-8'))
    with open(defects_path, 'w', encoding='utf-8') as f:
        f.write(_DEFECTS)
    return sfx_library.build_index(csv_path, defects_path)


def _write_csv(tmp, body, header=_HEADER):
    path = os.path.join(tmp, 'bad.csv')
    with open(path, 'wb') as f:
        f.write(b'\xef\xbb\xbf' + (header + body).encode('utf-8'))
    return path


def _cli(*argv, env=None):
    run_env = os.environ.copy()
    if env is not None:
        run_env.update(env)
    return subprocess.run(
        [sys.executable, _TOOL, *argv],
        capture_output=True, text=True, encoding='utf-8', env=run_env,
    )


class BuildIndexCompatTests(unittest.TestCase):
    """离线 CSV 工具向后兼容测试。"""

    def test_bom_csv_and_defect_marks(self):
        with tempfile.TemporaryDirectory() as tmp:
            rows, stats = _build(tmp)
            self.assertEqual(len(rows), 4)
            self.assertEqual(stats['renamed'], 2)
            self.assertEqual(stats['deleted'], 1)
            by_file = {r['file']: r for r in rows}
            self.assertEqual(by_file['renamed.wav']['defect'], 'aiff_renamed_from_wav')
            self.assertEqual(by_file['renamed2.aif']['defect'], 'aiff_renamed_from_wav')
            self.assertEqual(by_file['deleted.wav']['defect'], 'zero_byte_deleted')
            self.assertNotIn('defect', by_file['ok_hit.wav'])
            self.assertEqual(by_file['ok_hit.wav']['dur'], 1.5)

    def test_index_roundtrip_restores_dir(self):
        with tempfile.TemporaryDirectory() as tmp:
            rows, _ = _build(tmp)
            out = os.path.join(tmp, 'index.jsonl')
            size = sfx_library.write_index(rows, out)
            self.assertGreater(size, 0)
            loaded = sfx_library.load_index(out)
            self.assertEqual([r['file'] for r in loaded], [r['file'] for r in rows])
            self.assertEqual(loaded[0]['dir'], 'Lib/Sub A')
            self.assertEqual(loaded[0]['desc'], 'water, splash, droplet')

    def test_missing_column_and_bad_values_report_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = _write_csv(
                tmp, 'B,S,a.wav,D,wav,1.0,48000,24,2,1,x,c,,t,t\r\n',
                header=_HEADER.replace('时长(秒)', '长度'),
            )
            with self.assertRaises(sfx_library.IndexBuildError) as cm:
                sfx_library.build_index(path)
            self.assertIn('时长(秒)', str(cm.exception))

        with tempfile.TemporaryDirectory() as tmp:
            path = _write_csv(
                tmp,
                'B,S,ok.wav,D,wav,1.0,48000,24,2,1,x,c,,t,t\r\n'
                'B,S,bad.wav,D,wav,abc,48000,24,2,1,x,c,,t,t\r\n',
            )
            with self.assertRaises(sfx_library.IndexBuildError) as cm:
                sfx_library.build_index(path)
            self.assertIn('第 3 行', str(cm.exception))
            self.assertIn('bad.wav', str(cm.exception))

        for body, needle in (
            ('B,S,n.wav,D,wav,-1,48000,24,2,1,x,c,,t,t\r\n', '负数'),
            ('B,S,n.wav,D,wav,nan,48000,24,2,1,x,c,,t,t\r\n', '有限'),
        ):
            with tempfile.TemporaryDirectory() as tmp:
                path = _write_csv(tmp, body)
                with self.assertRaises(sfx_library.IndexBuildError) as cm:
                    sfx_library.build_index(path)
                self.assertIn(needle, str(cm.exception))

    def test_parse_defects_ignores_non_path_lines(self):
        d = sfx_library.parse_defects('## 0 字节空文件：1 个\n- 说明文字\nLib/x.wav\n噪声行\n')
        self.assertEqual(d, {'Lib/x.wav': 'zero_byte_deleted'})

    def test_deprecated_gids_helpers_warn_and_stay_offline(self):
        rows = [{'brand': 'B', 'sub': 'S', 'file': 'a.wav', 'dir': 'D', 'dur': 1.0, 'sr': 48000, 'bits': 16, 'ch': 2, 'desc': '', 'cat': '', 'subcat': ''}]
        with warnings.catch_warnings(record=True) as w:
            warnings.simplefilter('always')
            self.assertEqual(sfx_library.load_gids(), {})
            updated, stats = sfx_library.backfill_gids(rows, [{'Path': 'D/a.wav', 'ID': 'local-id-1', 'IsDir': False}])
            self.assertEqual(stats['matched'], 1)
            self.assertEqual(updated[0]['gid'], 'local-id-1')
            self.assertGreaterEqual(len(w), 2)
            with self.assertRaises(sfx_library.SfxFetchError):
                sfx_library.write_gids(updated)


class PathAndConfigTests(unittest.TestCase):
    """Windows UNC / 盘符 / macOS / Linux 路径规范化、路径穿越拦截、配置与环境变量优先级。"""

    def test_normalize_root_path_cross_platform(self):
        self.assertTrue(sfx_library.is_unc_path(r'\\fileserver\sfx-share\library'))
        unc1 = sfx_library.normalize_root_path(r'\\fileserver\sfx-share\library\sub')
        unc2 = sfx_library.normalize_root_path('//fileserver/sfx-share/library/sub/')
        self.assertEqual(unc1, unc2)
        self.assertIn('fileserver', unc1)
        self.assertIn('sfx-share', unc1)

        win_sample = '\\'.join(('z:', 'sfx', 'commercial', 'pack1'))
        win_expected = '/'.join(('Z:', 'sfx', 'commercial', 'pack1'))
        self.assertEqual(sfx_library.normalize_root_path(win_sample), win_expected)
        self.assertEqual(sfx_library.normalize_root_path('/Volumes/StudioNAS/SFX/'), '/Volumes/StudioNAS/SFX')
        self.assertEqual(sfx_library.normalize_root_path('/mnt/share/sfx/'), '/mnt/share/sfx')

    def test_normalize_root_path_rejects_traversal_and_malformed(self):
        bad_paths = [
            '',
            '   ',
            '/mnt/sfx/../../etc/passwd',
            '../secret/sfx',
            r'\\fileserver\sfx-share\..\private',
            r'\\only-server-no-share',
            'Z:' + '\\' + 'sfx' + '\\' + '..' + '\\' + 'windows',
            '/mnt/sfx/bad\x00path',
        ]
        for p in bad_paths:
            with self.subTest(path=p):
                with self.assertRaises(sfx_library.SfxConfigError):
                    sfx_library.normalize_root_path(p)

    def test_config_and_env_precedence_and_license_validation(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg_p = Path(tmp) / 'sfx.json'
            cache_cfg = Path(tmp) / 'cache_from_cfg'
            cache_env = Path(tmp) / 'cache_from_env'
            root_cfg = Path(tmp) / 'lib_cfg'
            root_env = Path(tmp) / 'lib_env'
            root_cfg.mkdir()
            root_env.mkdir()

            sfx_library.write_config(
                [{'name': 'studio', 'path': str(root_cfg), 'license': 'cc0', 'weight': 1.5}],
                config_path=cfg_p,
                cache_dir=str(cache_cfg),
            )

            # 1. 仅 BEIMING_SFX_CONFIG 生效
            clean_env = {k: v for k, v in os.environ.items() if k not in (sfx_library.ENV_ROOT, sfx_library.ENV_CACHE, sfx_library.ENV_CONFIG)}
            clean_env[sfx_library.ENV_CONFIG] = str(cfg_p)
            with mock.patch.dict(os.environ, clean_env, clear=True):
                cfg = sfx_library.load_config()
                self.assertTrue(cfg['config_exists'])
                self.assertEqual(len(cfg['roots']), 1)
                self.assertEqual(cfg['roots'][0]['name'], 'studio')
                self.assertEqual(cfg['roots'][0]['license'], 'cc0')
                self.assertEqual(Path(cfg['cache_dir']), cache_cfg)
                self.assertEqual(sfx_library.default_cache_dir(cfg_p), cache_cfg)
                self.assertEqual(cfg['cache_dir'], os.path.normpath(cfg['cache_dir']))
                self.assertEqual(os.path.normcase(cfg['cache_dir']), os.path.normcase(str(cache_cfg)))

            # 2. BEIMING_SFX_ROOT 与 BEIMING_SFX_CACHE 覆盖 config
            over_env = dict(clean_env)
            over_env[sfx_library.ENV_ROOT] = str(root_env)
            over_env[sfx_library.ENV_CACHE] = str(cache_env)
            with mock.patch.dict(os.environ, over_env, clear=True):
                cfg = sfx_library.load_config()
                self.assertEqual(cfg['roots'][0]['name'], 'env_root')
                self.assertEqual(cfg['roots'][0]['path'], sfx_library.normalize_root_path(str(root_env)))
                self.assertEqual(cfg['roots'][1]['name'], 'studio')
                self.assertEqual(cfg['cache_dir'], str(cache_env))

            # 3. 未知或空 license 必须被拒绝
            for bad_lic in ('', 'unknown-pack', 'pirated'):
                with self.assertRaises(sfx_library.SfxConfigError):
                    sfx_library.write_config(
                        [{'name': 'bad', 'path': str(root_cfg), 'license': bad_lic}],
                        config_path=Path(tmp) / 'bad.json',
                    )


class CategoryNormalizationTests(unittest.TestCase):
    """验证修复旧规则过度偏向 creature / ui_scifi 的分类偏科与 UCS 提取。"""

    def test_filename_and_subdir_override_biased_sublibrary_name(self):
        # 旧规则会把 Monster_Within 下的所有文件误划给 creature
        row_foot = {
            'brand': 'VendorX', 'sub': 'Monster_Within',
            'file': 'footstep_stone_heavy_01.wav', 'dir': 'Monster_Within/Footsteps',
            'dur': 0.8, 'desc': 'heavy footstep stone walk', 'cat': 'Footsteps', 'subcat': '',
        }
        self.assertEqual(sfx_library.normalize_category(row_foot), 'foley')

        row_hit = {
            'brand': 'VendorX', 'sub': 'Monster_Within',
            'file': 'body_impact_slam_02.wav', 'dir': 'Monster_Within/Impacts',
            'dur': 1.1, 'desc': 'heavy impact slam hit', 'cat': 'Impacts', 'subcat': '',
        }
        self.assertEqual(sfx_library.normalize_category(row_hit), 'impact')

        # 旧规则会把 Users of Tomorrow 或含 switch/button 的机械门锁误划给 ui_scifi
        row_mech = {
            'brand': 'VendorX', 'sub': 'Users of Tomorrow',
            'file': 'heavy_metal_door_latch_01.wav', 'dir': 'Users of Tomorrow/Mech',
            'dur': 1.2, 'desc': 'heavy metal door latch lock mechanical click', 'cat': 'Mechanical', 'subcat': 'Doors',
        }
        self.assertEqual(sfx_library.normalize_category(row_mech), 'mechanical')

        # 真正的 UI 提示音仍准确归类 ui_scifi
        row_ui = {
            'brand': 'VendorX', 'sub': 'UI Pack',
            'file': 'hud_scanner_beep_confirm_01.wav', 'dir': 'UI Pack/HUD',
            'dur': 0.4, 'desc': 'hitech hud scanner beep confirm telemetry', 'cat': 'User Interface', 'subcat': '',
        }
        self.assertEqual(sfx_library.normalize_category(row_ui), 'ui_scifi')

        # 真正的怪兽吼叫仍准确归类 creature
        row_roar = {
            'brand': 'VendorX', 'sub': 'Monster_Within',
            'file': 'beast_roar_growl_03.wav', 'dir': 'Monster_Within/Roars',
            'dur': 2.5, 'desc': 'monster beast roar growl snarl', 'cat': 'Creatures', 'subcat': '',
        }
        self.assertEqual(sfx_library.normalize_category(row_roar), 'creature')

    def test_ucs_filename_parsing_and_normalization(self):
        parsed = sfx_library.parse_ucs_metadata('MECHGear_ClockworkRatchet_BM_01', 'StudioA/Precision')
        self.assertEqual(parsed['ucs_cat_id'], 'MECHGear')
        self.assertEqual(parsed['cat'], 'MECHANICAL')
        self.assertIn('ratchet', parsed['desc'])
        row = {
            'file': 'MECHGear_ClockworkRatchet_BM_01.wav',
            'dir': 'StudioA/Precision',
            'brand': parsed['brand'], 'sub': parsed['sub'],
            'cat': parsed['cat'], 'subcat': parsed['subcat'], 'desc': parsed['desc'],
        }
        self.assertEqual(sfx_library.normalize_category(row), 'mechanical')

        parsed_amb = sfx_library.parse_ucs_metadata('AMBForst_NightWindTrees_01', 'Nature/Forest')
        self.assertEqual(parsed_amb['cat'], 'AMBIENCE')
        row_amb = {
            'file': 'AMBForst_NightWindTrees_01.wav', 'dir': 'Nature/Forest', 'dur': 30.0,
            'brand': parsed_amb['brand'], 'sub': parsed_amb['sub'],
            'cat': parsed_amb['cat'], 'subcat': parsed_amb['subcat'], 'desc': parsed_amb['desc'],
        }
        self.assertEqual(sfx_library.normalize_category(row_amb), 'ambience')
        self.assertEqual(sfx_library.classify_role(row_amb), 'bed')


class ByoScanAndFts5Tests(unittest.TestCase):
    """多目录扫盘建 FTS5、增量新增/修改/删除、0 字节与损坏头跳过、离线降级。"""

    def test_multi_root_scan_headers_corrupt_skip_and_search(self):
        with tempfile.TemporaryDirectory() as tmp:
            root_a = Path(tmp) / 'root_a'
            root_b = Path(tmp) / 'root_b'
            cache_dir = Path(tmp) / 'cache'

            # Root A (byo-commercial): WAV, AIFF, FLAC, AIFF-as-WAV defect, zero-byte, corrupt WAV
            _write_file(root_a / 'Mech' / 'MECHGear_ClockworkClick_01.wav', _make_wav_bytes(96000, 2, 24, 1.25))
            _write_file(root_a / 'Mech' / 'MECHGear_ClockworkClick_02.wav', _make_wav_bytes(96000, 2, 24, 1.35))
            _write_file(root_a / 'Ambience' / 'forest_rain_loop.aiff', _make_aiff_bytes(48000, 2, 24, 15.0))
            _write_file(root_a / 'Whoosh' / 'fast_sword_whoosh_01.flac', _make_flac_bytes(48000, 2, 24, 2.0))
            _write_file(root_a / 'Defect' / 'renamed_aiff.wav', _make_aiff_bytes(48000, 2, 16, 1.0))
            _write_file(root_a / 'Bad' / 'empty.wav', b'')
            _write_file(root_a / 'Bad' / 'corrupt.wav', b'NOT_A_RIFF_HEADER_AT_ALL_123456')
            _write_file(root_a / 'Bad' / 'corrupt.flac', b'NOFLAC_HEADER_GARBAGE_BYTES_0000')
            _write_file(root_a / 'Bad' / 'readme.txt', b'ignored non-audio file')

            # Root B (cc0): OGG / MP3 / M4A valid magic (graceful fallback without ffprobe) + corrupt mp3
            _write_file(root_b / 'Water' / 'ocean_water_splash_01.ogg', b'OggS' + b'\x00' * 128)
            _write_file(root_b / 'UI' / 'hud_telemetry_beep_01.mp3', b'ID3\x03\x00' + b'\x00' * 128)
            _write_file(root_b / 'Foley' / 'paper_scissors_cut_01.m4a', b'\x00\x00\x00\x18ftypM4A ' + b'\x00' * 128)
            _write_file(root_b / 'Bad' / 'corrupt.mp3', b'GARBAGE_NO_ID3_NO_SYNC')

            roots = [
                {'name': 'commercial', 'path': str(root_a), 'license': 'byo-commercial', 'weight': 1.0},
                {'name': 'cc0_pool', 'path': str(root_b), 'license': 'cc0', 'weight': 1.2},
            ]
            stats = sfx_library.scan_roots(roots, cache_dir=cache_dir, use_ffprobe=False)
            self.assertEqual(stats['added'], 8)
            self.assertEqual(stats['total'], 8)
            self.assertEqual(stats['skipped_zero'], 1)
            self.assertEqual(stats['skipped_corrupt'], 3)
            self.assertTrue((cache_dir / 'index.sqlite').is_file())
            self.assertTrue(sfx_library.available(cache_dir=cache_dir))

            # 验证纯 Python WAV / AIFF / FLAC 头精确解析
            hits_mech = sfx_library.search('clockwork', cache_dir=cache_dir)
            self.assertEqual(len(hits_mech), 2)
            self.assertEqual(hits_mech[0]['sr'], 96000)
            self.assertEqual(hits_mech[0]['bits'], 24)
            self.assertEqual(hits_mech[0]['ch'], 2)
            self.assertAlmostEqual(hits_mech[0]['dur'], 1.25, places=2)
            self.assertEqual(hits_mech[0]['norm_cat'], 'mechanical')
            self.assertEqual(hits_mech[0]['source_root'], 'commercial')
            self.assertEqual(hits_mech[0]['license'], 'byo-commercial')

            # 变体聚类
            grouped = sfx_library.search('clockwork', cache_dir=cache_dir, group_variants=True)
            self.assertEqual(len(grouped), 1)
            self.assertEqual(grouped[0]['variant_count'], 2)

            # AIFF 长环境底识别为 bed + ambience
            beds = sfx_library.search('forest rain', cache_dir=cache_dir, role='bed')
            self.assertEqual([h['file'] for h in beds], ['forest_rain_loop.aiff'])
            self.assertEqual(beds[0]['sr'], 48000)
            self.assertAlmostEqual(beds[0]['dur'], 15.0, places=1)

            # FLAC 纯 Python 解析
            whoosh = sfx_library.search('sword whoosh', cache_dir=cache_dir, norm_cat='whoosh')
            self.assertEqual([h['file'] for h in whoosh], ['fast_sword_whoosh_01.flac'])
            self.assertEqual(whoosh[0]['sr'], 48000)
            self.assertAlmostEqual(whoosh[0]['dur'], 2.0, places=2)

            # 无 ffprobe 降级：OGG/MP3/M4A 照常可搜且按 source_root / license 过滤
            cc0_hits = sfx_library.search('水', cache_dir=cache_dir, license='cc0')
            self.assertEqual([h['file'] for h in cc0_hits], ['ocean_water_splash_01.ogg'])
            self.assertEqual(cc0_hits[0]['source_root'], 'cc0_pool')

            ui_hits = sfx_library.search('telemetry beep', cache_dir=cache_dir, source_root='cc0_pool')
            self.assertEqual([h['file'] for h in ui_hits], ['hud_telemetry_beep_01.mp3'])
            self.assertEqual(ui_hits[0]['norm_cat'], 'ui_scifi')

            # .wav 实为 AIFF 的文件默认排除，include_defective=True 可见
            self.assertEqual(sfx_library.search('renamed_aiff', cache_dir=cache_dir), [])
            def_hits = sfx_library.search('renamed_aiff', cache_dir=cache_dir, include_defective=True)
            self.assertEqual(len(def_hits), 1)
            self.assertEqual(def_hits[0]['defect'], 'aiff_renamed_from_wav')

            # resolve 能够直接定位到扫盘记录的本地文件路径（不依赖 BEIMING_SFX_ROOT）
            clean_env = {k: v for k, v in os.environ.items() if k not in (sfx_library.ENV_ROOT, sfx_library.ENV_CONFIG)}
            with mock.patch.dict(os.environ, clean_env, clear=True):
                resolved = sfx_library.resolve(hits_mech[0]['id'], cache_dir=cache_dir)
                self.assertEqual(Path(resolved).resolve(), (root_a / 'Mech' / 'MECHGear_ClockworkClick_01.wav').resolve())

    def test_incremental_scan_unchanged_add_modify_delete(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'lib'
            cache_dir = Path(tmp) / 'cache'
            f1 = _write_file(root / 'Hits' / 'anvil_hit_01.wav', _make_wav_bytes(48000, 2, 16, 0.5))
            f2 = _write_file(root / 'Hits' / 'wood_knock_01.wav', _make_wav_bytes(48000, 2, 16, 0.4))
            roots = [{'name': 'main', 'path': str(root), 'license': 'byo-commercial'}]

            # 首次全量扫
            s1 = sfx_library.scan_roots(roots, cache_dir=cache_dir)
            self.assertEqual((s1['added'], s1['updated'], s1['unchanged'], s1['removed']), (2, 0, 0, 0))

            # 第二次无变化增量扫：必须 O(1) 跳过，不调用 probe_audio_header
            with mock.patch.object(sfx_library, 'probe_audio_header', side_effect=AssertionError('未变文件不应重读头')):
                s2 = sfx_library.scan_roots(roots, cache_dir=cache_dir, incremental=True)
            self.assertEqual((s2['added'], s2['updated'], s2['unchanged'], s2['removed']), (0, 0, 2, 0))

            # 新增 f3、修改 f1 大小与 mtime、删除 f2
            _write_file(root / 'Wind' / 'desert_wind_loop.wav', _make_wav_bytes(48000, 2, 16, 12.0))
            f1.write_bytes(_make_wav_bytes(48000, 2, 16, 1.5))
            os.utime(f1, (f1.stat().st_atime, f1.stat().st_mtime + 5))
            f2.unlink()

            s3 = sfx_library.scan_roots(roots, cache_dir=cache_dir, incremental=True)
            self.assertEqual((s3['added'], s3['updated'], s3['unchanged'], s3['removed'], s3['total']), (1, 1, 0, 1, 2))

            # 验证更新后时长生效、新增可搜、已删从 FTS5 彻底消失
            anvil = sfx_library.search('anvil', cache_dir=cache_dir)
            self.assertEqual(len(anvil), 1)
            self.assertAlmostEqual(anvil[0]['dur'], 1.5, places=2)
            self.assertEqual(len(sfx_library.search('desert wind', cache_dir=cache_dir)), 1)
            self.assertEqual(sfx_library.search('wood knock', cache_dir=cache_dir), [])

    def test_ci_offline_degradation_and_clean_manifest(self):
        # 公仓已删除私有静态索引与 gids
        self.assertFalse(sfx_library.INDEX_PATH.exists())
        self.assertFalse(sfx_library.GIDS_PATH.exists())
        self.assertTrue(sfx_library.MANIFEST_PATH.is_file())

        cm = sfx_library.load_manifest()
        self.assertEqual(cm['schema'], 'beiming.sfx-manifest/2')
        self.assertEqual(cm['source']['provider'], 'byo')
        self.assertEqual(cm['stats']['total'], 0)
        raw = json.dumps(cm, ensure_ascii=False)
        self.assertNotIn('gdrive', raw.lower())
        self.assertNotIn('folder_id', raw)
        self.assertNotIn('15784', raw)

        # 无外部库、无配置、空缓存目录：优雅返回空列表，绝不报错、绝不联网
        with tempfile.TemporaryDirectory() as tmp:
            empty_cache = Path(tmp) / 'empty_cache'
            missing_cfg = Path(tmp) / 'missing_sfx.json'
            clean_env = {
                k: v for k, v in os.environ.items()
                if k not in (sfx_library.ENV_ROOT, sfx_library.ENV_CACHE, sfx_library.ENV_CONFIG)
            }
            clean_env[sfx_library.ENV_CACHE] = str(empty_cache)
            clean_env[sfx_library.ENV_CONFIG] = str(missing_cfg)
            with mock.patch.dict(os.environ, clean_env, clear=True):
                self.assertFalse(sfx_library.available())
                self.assertEqual(sfx_library.load_index(), [])
                self.assertEqual(sfx_library.search('water splash'), [])
                self.assertIsNone(sfx_library.root())
                self.assertIsNone(sfx_library.abs_path('any/file.wav'))

    def test_resolve_fetch_guards_and_copy_to_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'nas_share'
            cache_dir = Path(tmp) / 'local_cache'
            wav = _write_file(root / 'Doors' / 'iron_latch_01.wav', _make_wav_bytes(48000, 2, 16, 0.5))
            sfx_library.scan_roots([{'name': 'nas', 'path': str(root), 'license': 'byo-commercial'}], cache_dir=cache_dir)

            # 路径穿越防护
            with self.assertRaises(sfx_library.SfxFetchError):
                sfx_library.resolve('../etc/passwd', cache_dir=cache_dir)
            # 拼错短 ID
            with self.assertRaises(sfx_library.SfxFetchError) as cm_id:
                sfx_library.resolve('sfx_0000000000', cache_dir=cache_dir)
            self.assertIn('找不到短 ID', str(cm_id.exception))
            # 缺失文件 fetch 明确抛 SfxFetchError（绝不联网）
            with self.assertRaises(sfx_library.SfxFetchError):
                sfx_library.fetch('Doors/not_exist.wav', cache_dir=cache_dir)

            # copy_to_cache 从本地/共享盘复制到缓存目录
            cached = sfx_library.fetch('Doors/iron_latch_01.wav', cache_dir=cache_dir, copy_to_cache=True)
            self.assertTrue(Path(cached).is_file())
            self.assertEqual(Path(cached).read_bytes(), wav.read_bytes())
            self.assertTrue(str(Path(cached).resolve()).startswith(str((cache_dir / 'raw').resolve())))

            # 自定义 downloader 回调仍然受支持
            calls = []

            def fake_dl(entry, dest_path):
                calls.append(entry['path'])
                Path(dest_path).write_bytes(_make_wav_bytes(48000, 2, 16, 0.2))

            p1 = sfx_library.fetch('Custom/demo_01.wav', cache_dir=cache_dir, downloader=fake_dl)
            p2 = sfx_library.fetch('Custom/demo_01.wav', cache_dir=cache_dir, downloader=fake_dl)
            self.assertEqual(p1, p2)
            self.assertEqual(len(calls), 1)

    def test_load_audio_one_shot_and_bed_deterministic(self):
        import numpy as np
        import soundfile as sf

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'lib'
            cache_dir = Path(tmp) / 'cache'
            rel_dir = root / 'Mech'
            rel_dir.mkdir(parents=True, exist_ok=True)
            t = np.arange(24000, dtype=np.float32) / 24000.0
            sig = 0.25 * np.sin(2 * np.pi * 440.0 * t)
            sf.write(str(rel_dir / 'mech_click_01.wav'), sig, 24000)
            sf.write(str(rel_dir / 'mech_click_02.wav'), sig * 0.8, 24000)
            sfx_library.scan_roots([{'name': 'local', 'path': str(root), 'license': 'byo-commercial'}], cache_dir=cache_dir)

            x = sfx_library.load_audio('Mech/mech_click_01.wav', cache_dir=cache_dir)
            self.assertEqual(x.dtype, np.float64)
            self.assertEqual(x.ndim, 2)
            self.assertEqual(x.shape[1], 2)
            self.assertAlmostEqual(len(x) / 48000.0, 1.0, places=2)

            pool = ['Mech/mech_click_01.wav', 'Mech/mech_click_02.wav']
            a1 = sfx_library.one_shot(pool, seed=99, cache_dir=cache_dir)
            a2 = sfx_library.one_shot(pool, seed=99, cache_dir=cache_dir)
            self.assertTrue(np.array_equal(a1, a2))

            b = sfx_library.bed('Mech/mech_click_01.wav', dur=2.5, seed=7, xfade=0.1, cache_dir=cache_dir)
            self.assertEqual(b.shape, (int(round(2.5 * 48000)), 2))

    def test_cache_isolation_for_same_relpath_across_roots(self):
        """P1 回归：双 root 同名 hit.wav 缓存须按源隔离，fetch A 后 resolve/info B 绝不串音。"""
        with tempfile.TemporaryDirectory() as tmp:
            root_a = Path(tmp) / 'root_a'
            root_b = Path(tmp) / 'root_b'
            cache_dir = Path(tmp) / 'cache'
            cfg_p = Path(tmp) / 'sfx.json'

            wav_a = _make_wav_bytes(48000, 1, 16, 0.25)
            wav_b = _make_wav_bytes(48000, 2, 16, 0.75)
            self.assertNotEqual(wav_a, wav_b)
            _write_file(root_a / 'hit.wav', wav_a)
            _write_file(root_b / 'hit.wav', wav_b)

            roots = [
                {'name': 'pack_a', 'path': str(root_a), 'license': 'byo-commercial'},
                {'name': 'pack_b', 'path': str(root_b), 'license': 'cc0'},
            ]
            sfx_library.write_config(roots, config_path=cfg_p, cache_dir=str(cache_dir))
            sfx_library.scan_roots(roots, cache_dir=cache_dir)

            rows = sfx_library.load_index(cache_dir=cache_dir)
            by_root = {r['source_root']: r for r in rows}
            a_id = by_root['pack_a']['id']
            b_id = by_root['pack_b']['id']
            self.assertNotEqual(a_id, b_id)

            # 仅缓存 root A 的 hit.wav
            cached_a = sfx_library.fetch(a_id, cache_dir=cache_dir, config_path=cfg_p, copy_to_cache=True)
            self.assertTrue(Path(cached_a).is_file())
            self.assertEqual(Path(cached_a).read_bytes(), wav_a)

            # info(a_id) 与 resolve(a_id) 命中 A 的缓存；resolve(b_id) 与 info(b_id) 必须指向 B 的源且未缓存
            info_a = sfx_library.info(a_id, cache_dir=cache_dir, config_path=cfg_p)
            info_b = sfx_library.info(b_id, cache_dir=cache_dir, config_path=cfg_p)
            self.assertTrue(info_a['cached'])
            self.assertEqual(Path(info_a['cached_path']).resolve(), Path(cached_a).resolve())
            self.assertFalse(info_b['cached'])
            self.assertIsNone(info_b['cached_path'])

            resolved_b = sfx_library.resolve(b_id, cache_dir=cache_dir, config_path=cfg_p)
            self.assertEqual(Path(resolved_b).resolve(), (root_b / 'hit.wav').resolve())
            self.assertEqual(Path(resolved_b).read_bytes(), wav_b)

            # 再缓存 root B 的 hit.wav，两者缓存路径不同且互不覆盖
            cached_b = sfx_library.fetch(b_id, cache_dir=cache_dir, config_path=cfg_p, copy_to_cache=True)
            self.assertNotEqual(Path(cached_a).resolve(), Path(cached_b).resolve())
            self.assertEqual(Path(cached_a).read_bytes(), wav_a)
            self.assertEqual(Path(cached_b).read_bytes(), wav_b)
            info_b2 = sfx_library.info(b_id, cache_dir=cache_dir, config_path=cfg_p)
            self.assertTrue(info_b2['cached'])
            self.assertEqual(Path(info_b2['cached_path']).resolve(), Path(cached_b).resolve())

            # 即使 B 的缓存和源文件都不可达，resolve(b_id) 也绝不回退串音到 A
            Path(cached_b).unlink()
            (root_b / 'hit.wav').unlink()
            self.assertIsNone(sfx_library.resolve(b_id, fetch=False, cache_dir=cache_dir, config_path=cfg_p))

    def test_incremental_scan_refreshes_root_derived_metadata(self):
        """P2 回归：音频文件 mtime/size 未变但 root 的 license/weight 变更时，增量扫盘必须同步刷新。"""
        import sqlite3

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'lib'
            cache_dir = Path(tmp) / 'cache'
            _write_file(root / 'Hits' / 'metal_clang_01.wav', _make_wav_bytes(48000, 2, 16, 0.5))

            s1 = sfx_library.scan_roots(
                [{'name': 'pack', 'path': str(root), 'license': 'cc0', 'weight': 1.0}],
                cache_dir=cache_dir,
                incremental=True,
            )
            self.assertEqual(s1['added'], 1)
            self.assertEqual(sfx_library.load_index(cache_dir=cache_dir)[0]['license'], 'cc0')
            self.assertEqual(len(sfx_library.search('metal clang', cache_dir=cache_dir, license='cc0')), 1)

            # 改 license 为 byo-commercial 且 weight 为 2.5，文件本身未改动：无需重读音频头但必须更新元数据
            with mock.patch.object(sfx_library, 'probe_audio_header', side_effect=AssertionError('仅改 root 元数据不应重读音频头')):
                s2 = sfx_library.scan_roots(
                    [{'name': 'pack', 'path': str(root), 'license': 'byo-commercial', 'weight': 2.5}],
                    cache_dir=cache_dir,
                    incremental=True,
                )
            self.assertEqual(s2['updated'], 1)
            self.assertEqual(s2['unchanged'], 0)

            rows = sfx_library.load_index(cache_dir=cache_dir)
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]['license'], 'byo-commercial')
            self.assertEqual(rows[0]['rights'], 'byo-commercial')
            self.assertEqual(sfx_library.search('metal clang', cache_dir=cache_dir, license='cc0'), [])
            hits_new = sfx_library.search('metal clang', cache_dir=cache_dir, license='byo-commercial')
            self.assertEqual(len(hits_new), 1)
            self.assertEqual(hits_new[0]['license'], 'byo-commercial')

            con = sqlite3.connect(str(cache_dir / 'index.sqlite'))
            try:
                r_row = con.execute('SELECT license, weight FROM roots WHERE name=?', ('pack',)).fetchone()
                self.assertEqual(r_row, ('byo-commercial', 2.5))
            finally:
                con.close()

    def test_offline_jsonl_search_does_not_overwrite_scanned_db(self):
        """P2 回归：search(index_path=..., cache_dir=...) 不得覆写同一 cache_dir 下的扫盘主库 index.sqlite。"""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'lib'
            cache_dir = Path(tmp) / 'cache'
            _write_file(root / 'Hits' / 'anvil_strike_01.wav', _make_wav_bytes(48000, 2, 16, 0.5))

            s = sfx_library.scan_roots(
                [{'name': 'studio', 'path': str(root), 'license': 'byo-commercial'}],
                cache_dir=cache_dir,
            )
            self.assertEqual(s['total'], 1)
            self.assertEqual(len(sfx_library.load_index(cache_dir=cache_dir)), 1)

            empty_jsonl = Path(tmp) / 'empty.jsonl'
            empty_jsonl.write_text('{"dirs":[]}\n', encoding='utf-8')
            self.assertEqual(sfx_library.search('anvil', index_path=empty_jsonl, cache_dir=cache_dir), [])

            # 离线 JSONL 缓存应独立存放，扫盘主库 index.sqlite 必须原样保留 1 条
            jsonl_dbs = list(cache_dir.glob('jsonl_*.sqlite'))
            self.assertEqual(len(jsonl_dbs), 1)
            self.assertEqual(len(sfx_library.load_index(cache_dir=cache_dir)), 1)
            hits = sfx_library.search('anvil', cache_dir=cache_dir)
            self.assertEqual(len(hits), 1)
            self.assertEqual(hits[0]['file'], 'anvil_strike_01.wav')

    def test_corrupt_aiff_extreme_exponent_skipped_without_crash(self):
        """P2 回归：38 字节畸形 AIFF（COMM 指数 0x7ffe）不得抛 OverflowError 中止扫盘，应判损坏并计入跳过。"""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'lib'
            cache_dir = Path(tmp) / 'cache'

            # 12B FORM/AIFF 头 + 8B COMM 头 + 18B COMM 体（指数 0x7ffe）= 38 字节
            comm_body = struct.pack('>HIHHII', 2, 100, 16, 0x7FFE, 0x80000000, 0)
            bad_aiff_bytes = struct.pack('>4sI4s4sI', b'FORM', 30, b'AIFF', b'COMM', len(comm_body)) + comm_body
            self.assertEqual(len(bad_aiff_bytes), 38)

            bad_p = _write_file(root / 'Bad' / 'overflow_sr.aiff', bad_aiff_bytes)
            _write_file(root / 'Good' / 'clean_hit.wav', _make_wav_bytes(48000, 2, 16, 0.5))

            meta, reason = sfx_library.probe_audio_header(bad_p)
            self.assertIsNone(meta)
            self.assertEqual(reason, 'corrupt_header')

            stats = sfx_library.scan_roots(
                [{'name': 'local', 'path': str(root), 'license': 'cc0'}],
                cache_dir=cache_dir,
            )
            self.assertEqual(stats['total'], 1)
            self.assertEqual(stats['skipped_corrupt'], 1)

    def test_item_id_stable_across_root_count_change_and_legacy_id_compat(self):
        """P2 回归：从双 root 缩减为单 root 全量重扫后，剩余 root A 条目 ID 不变，且兼容历史旧短 ID。"""
        with tempfile.TemporaryDirectory() as tmp:
            root_a = Path(tmp) / 'root_a'
            root_b = Path(tmp) / 'root_b'
            cache_dir = Path(tmp) / 'cache'
            _write_file(root_a / 'Doors' / 'gate_latch_01.wav', _make_wav_bytes(48000, 2, 16, 0.6))
            _write_file(root_b / 'Water' / 'splash_01.wav', _make_wav_bytes(48000, 2, 16, 0.4))

            def_a = {'name': 'pack_a', 'path': str(root_a), 'license': 'byo-commercial'}
            def_b = {'name': 'pack_b', 'path': str(root_b), 'license': 'cc0'}

            sfx_library.scan_roots([def_a, def_b], cache_dir=cache_dir, incremental=False)
            rows_ab = {r['source_root']: r for r in sfx_library.load_index(cache_dir=cache_dir)}
            old_id_a = rows_ab['pack_a']['id']
            self.assertEqual(old_id_a, sfx_library.stable_id('pack_a/Doors/gate_latch_01.wav'))

            # 仅留 A 做全量重建（incremental=False），ID 必须严格保持不变
            sfx_library.scan_roots([def_a], cache_dir=cache_dir, incremental=False)
            rows_a = sfx_library.load_index(cache_dir=cache_dir)
            self.assertEqual(len(rows_a), 1)
            self.assertEqual(rows_a[0]['id'], old_id_a)

            # info(old_id) 正常命中
            inf = sfx_library.info(old_id_a, cache_dir=cache_dir)
            self.assertIsNotNone(inf)
            self.assertEqual(inf['id'], old_id_a)
            self.assertEqual(inf['file'], 'gate_latch_01.wav')

            # 历史未限定 root 的旧短 ID stable_id(rel_path) 保持显式兼容查询
            legacy_id = sfx_library.stable_id('Doors/gate_latch_01.wav')
            self.assertNotEqual(legacy_id, old_id_a)
            inf_legacy = sfx_library.info(legacy_id, cache_dir=cache_dir)
            self.assertIsNotNone(inf_legacy)
            self.assertEqual(inf_legacy['id'], old_id_a)
            res_legacy = sfx_library.resolve(legacy_id, cache_dir=cache_dir)
            self.assertEqual(Path(res_legacy).resolve(), (root_a / 'Doors' / 'gate_latch_01.wav').resolve())

    def test_root_relocation_preserves_fts5_integrity_and_incremental_delete(self):
        """P1 回归（#4804208591）：同名 root 迁移路径时位移旧条目须同步从 existing 摘除，防止无内容 FTS5 双删腐库。"""
        import sqlite3

        with tempfile.TemporaryDirectory() as tmp:
            root_v1 = Path(tmp) / 'studio_v1'
            root_v2 = Path(tmp) / 'studio_v2'
            cache_dir = Path(tmp) / 'cache'

            _write_file(root_v1 / 'Hits' / 'anvil_hit_01.wav', _make_wav_bytes(48000, 2, 16, 0.5))
            _write_file(root_v1 / 'Hits' / 'wood_knock_01.wav', _make_wav_bytes(48000, 2, 16, 0.4))
            _write_file(root_v1 / 'Wind' / 'desert_wind_01.wav', _make_wav_bytes(48000, 2, 16, 12.0))

            s1 = sfx_library.scan_roots(
                [{'name': 'studio', 'path': str(root_v1), 'license': 'byo-commercial'}],
                cache_dir=cache_dir,
                incremental=True,
            )
            self.assertEqual((s1['added'], s1['removed'], s1['total']), (3, 0, 3))

            # 同名 root 迁至新路径后增量重扫：不应触发 FTS5 二次删除
            root_v1.rename(root_v2)
            s2 = sfx_library.scan_roots(
                [{'name': 'studio', 'path': str(root_v2), 'license': 'byo-commercial'}],
                cache_dir=cache_dir,
                incremental=True,
            )
            self.assertEqual(s2['total'], 3)
            self.assertEqual(s2['removed'], 0)

            db_path = cache_dir / 'index.sqlite'
            con = sqlite3.connect(str(db_path))
            try:
                con.execute("INSERT INTO items_fts(items_fts) VALUES('integrity-check')")
            finally:
                con.close()

            # 删除 1 个文件再增量重扫：仍无异常且 FTS5 integrity-check 持续通过
            (root_v2 / 'Hits' / 'wood_knock_01.wav').unlink()
            s3 = sfx_library.scan_roots(
                [{'name': 'studio', 'path': str(root_v2), 'license': 'byo-commercial'}],
                cache_dir=cache_dir,
                incremental=True,
            )
            self.assertEqual((s3['unchanged'], s3['removed'], s3['total']), (2, 1, 2))

            con = sqlite3.connect(str(db_path))
            try:
                con.execute("INSERT INTO items_fts(items_fts) VALUES('integrity-check')")
            finally:
                con.close()

            self.assertEqual(sfx_library.search('wood knock', cache_dir=cache_dir), [])
            anvil_hits = sfx_library.search('anvil', cache_dir=cache_dir)
            self.assertEqual(len(anvil_hits), 1)
            self.assertEqual(Path(anvil_hits[0]['root_path']).resolve(), root_v2.resolve())
            self.assertEqual(len(sfx_library.search('desert wind', cache_dir=cache_dir)), 1)

    def test_walk_permission_error_preserves_existing_entries(self):
        """P2 回归（#4804208578）：子目录遍历抛 PermissionError 时须保护该子树既有条目不被误删，且如实记录 walk_errors。"""
        import errno
        import sqlite3

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'share'
            cache_dir = Path(tmp) / 'cache'
            _write_file(root / 'Restricted' / 'secret_hit_01.wav', _make_wav_bytes(48000, 2, 16, 0.5))
            _write_file(root / 'Restricted2' / 'sibling_knock_01.wav', _make_wav_bytes(48000, 2, 16, 0.4))
            _write_file(root / 'Open' / 'open_whoosh_01.wav', _make_wav_bytes(48000, 2, 16, 0.8))

            roots = [{'name': 'nas', 'path': str(root), 'license': 'byo-commercial'}]
            s1 = sfx_library.scan_roots(roots, cache_dir=cache_dir, incremental=True)
            self.assertEqual((s1['total'], s1['walk_errors']), (3, 0))

            # 删除 Restricted2 下真实消失的文件，同时 mock os.scandir 对 Restricted 抛 PermissionError
            (root / 'Restricted2' / 'sibling_knock_01.wav').unlink()
            restricted_resolved = (root / 'Restricted').resolve()
            real_scandir = os.scandir

            def flaky_scandir(path='.'):
                if Path(path).resolve() == restricted_resolved:
                    raise PermissionError(errno.EACCES, 'Permission denied', str(path))
                return real_scandir(path)

            with mock.patch('os.scandir', side_effect=flaky_scandir):
                s2 = sfx_library.scan_roots(roots, cache_dir=cache_dir, incremental=True)

            self.assertEqual(s2['walk_errors'], 1)
            self.assertEqual(s2['roots'][0]['walk_errors'], 1)
            self.assertEqual(s2['removed'], 1)
            self.assertEqual(s2['total'], 2)
            # Restricted 下既有条目必须保留；同前缀兄弟目录 Restricted2 已删文件仍正常清理
            self.assertEqual([h['file'] for h in sfx_library.search('secret hit', cache_dir=cache_dir)], ['secret_hit_01.wav'])
            self.assertEqual(sfx_library.search('sibling knock', cache_dir=cache_dir), [])
            self.assertEqual([h['file'] for h in sfx_library.search('open whoosh', cache_dir=cache_dir)], ['open_whoosh_01.wav'])

            # 若 OSError 未携带 filename，须保守保护整个 root 不做误剪
            (root / 'Open' / 'open_whoosh_01.wav').unlink()

            def bare_perm_scandir(path='.'):
                if Path(path).resolve() == restricted_resolved:
                    raise PermissionError('denied without filename')
                return real_scandir(path)

            with mock.patch('os.scandir', side_effect=bare_perm_scandir):
                s3 = sfx_library.scan_roots(roots, cache_dir=cache_dir, incremental=True)

            self.assertEqual(s3['walk_errors'], 1)
            self.assertEqual(s3['removed'], 0)
            self.assertEqual(s3['total'], 2)

            con = sqlite3.connect(str(cache_dir / 'index.sqlite'))
            try:
                con.execute("INSERT INTO items_fts(items_fts) VALUES('integrity-check')")
            finally:
                con.close()

    def test_incremental_scan_reprobes_placeholder_metadata_when_ffprobe_enabled(self):
        """P2 回归（#4804208601）：MP3/OGG/M4A 首次无 ffprobe 入库占位值后，开启 use_ffprobe=True 增量扫须重探并更新 role。"""
        import sqlite3

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'lib'
            cache_dir = Path(tmp) / 'cache'
            _write_file(root / 'Ambience' / 'city_rain_field.mp3', b'ID3\x03\x00\x00\x00\x00\x00\x00' + b'\x00' * 32)
            _write_file(root / 'Hits' / 'quick_tap.wav', _make_wav_bytes(48000, 2, 16, 0.5))
            roots = [{'name': 'field', 'path': str(root), 'license': 'cc0'}]

            # 1. 首次关闭 ffprobe 扫盘：MP3 存占位 dur=0/sr=0/ch=0 且 role='oneshot'
            s1 = sfx_library.scan_roots(roots, cache_dir=cache_dir, incremental=True, use_ffprobe=False)
            self.assertEqual((s1['added'], s1['total']), (2, 2))
            by_file1 = {r['file']: r for r in sfx_library.load_index(cache_dir=cache_dir)}
            self.assertEqual(by_file1['city_rain_field.mp3']['dur'], 0.0)
            self.assertEqual(by_file1['city_rain_field.mp3']['sr'], 0)
            self.assertEqual(by_file1['city_rain_field.mp3']['role'], 'oneshot')
            self.assertEqual(sfx_library.search('city rain', cache_dir=cache_dir, dur_min=10), [])

            # 2. 仍关闭 ffprobe 的增量扫盘保持 O(1) 跳过
            with mock.patch.object(sfx_library, 'probe_audio_header', side_effect=AssertionError('未开 ffprobe 时不应重探')):
                s2 = sfx_library.scan_roots(roots, cache_dir=cache_dir, incremental=True, use_ffprobe=False)
            self.assertEqual((s2['unchanged'], s2['updated']), (2, 0))

            # 3. 开启 use_ffprobe=True 增量重扫：mock probe 返回 60s 录音，更新元数据与 role='bed' 且 dur_min=10 可检索命中
            probed_paths = []

            def fake_ffprobe(path: str):
                probed_paths.append(Path(path).name)
                return {'dur': 60.0, 'sr': 48000, 'bits': 0, 'ch': 2}

            with mock.patch.object(sfx_library, '_probe_via_ffprobe', side_effect=fake_ffprobe):
                s3 = sfx_library.scan_roots(roots, cache_dir=cache_dir, incremental=True, use_ffprobe=True)

            self.assertEqual(probed_paths, ['city_rain_field.mp3'])
            self.assertEqual((s3['updated'], s3['unchanged'], s3['total']), (1, 1, 2))

            by_file3 = {r['file']: r for r in sfx_library.load_index(cache_dir=cache_dir)}
            mp3_row = by_file3['city_rain_field.mp3']
            self.assertAlmostEqual(mp3_row['dur'], 60.0, places=2)
            self.assertEqual(mp3_row['sr'], 48000)
            self.assertEqual(mp3_row['ch'], 2)
            self.assertEqual(mp3_row['role'], 'bed')

            hits_dur = sfx_library.search('city rain', cache_dir=cache_dir, dur_min=10)
            self.assertEqual([h['file'] for h in hits_dur], ['city_rain_field.mp3'])
            self.assertEqual(hits_dur[0]['role'], 'bed')
            hits_bed = sfx_library.search('city rain', cache_dir=cache_dir, role='bed')
            self.assertEqual([h['file'] for h in hits_bed], ['city_rain_field.mp3'])

            # 4. 元数据已补齐后再次 use_ffprobe=True 增量扫盘恢复 O(1) 跳过
            with mock.patch.object(sfx_library, '_probe_via_ffprobe', side_effect=AssertionError('已探测条目不应重复调用 ffprobe')):
                s4 = sfx_library.scan_roots(roots, cache_dir=cache_dir, incremental=True, use_ffprobe=True)
            self.assertEqual((s4['unchanged'], s4['updated']), (2, 0))

            con = sqlite3.connect(str(cache_dir / 'index.sqlite'))
            try:
                con.execute("INSERT INTO items_fts(items_fts) VALUES('integrity-check')")
            finally:
                con.close()


class CliTests(unittest.TestCase):
    """tools/sfx_library.py 端到端 CLI 测试。"""

    def test_init_config_scan_status_search_info_fetch_e2e(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'my_sfx'
            cfg_p = Path(tmp) / 'sfx.json'
            cache_dir = Path(tmp) / 'cache'
            _write_file(root / 'Metal' / 'heavy_gate_latch_01.wav', _make_wav_bytes(48000, 2, 16, 1.0))
            _write_file(root / 'Metal' / 'heavy_gate_latch_02.wav', _make_wav_bytes(48000, 2, 16, 1.1))

            env = {
                sfx_library.ENV_CONFIG: str(cfg_p),
                sfx_library.ENV_CACHE: str(cache_dir),
                sfx_library.ENV_ROOT: '',
            }

            # 1. 未扫描时 status 与 search 均优雅返回 0（CI 离线降级）
            r_st0 = _cli('status', '--json', env=env)
            self.assertEqual(r_st0.returncode, 0, r_st0.stderr)
            self.assertFalse(json.loads(r_st0.stdout)['data']['available'])

            r_s0 = _cli('search', 'metal', '--json', env=env)
            self.assertEqual(r_s0.returncode, 0, r_s0.stderr)
            self.assertEqual(json.loads(r_s0.stdout)['data']['hits'], [])

            # 2. init-config
            r_ic = _cli(
                'init-config', '--config', str(cfg_p), '--cache-dir', str(cache_dir),
                '--root', f'studio={root}|byo-commercial', '--json', env=env,
            )
            self.assertEqual(r_ic.returncode, 0, r_ic.stderr)
            self.assertTrue(cfg_p.is_file())

            # 3. scan
            r_sc = _cli('scan', '--json', env=env)
            self.assertEqual(r_sc.returncode, 0, r_sc.stderr)
            sc_data = json.loads(r_sc.stdout)['data']
            self.assertEqual(sc_data['added'], 2)
            self.assertEqual(sc_data['total'], 2)

            # 4. status
            r_st1 = _cli('status', '--json', env=env)
            self.assertEqual(r_st1.returncode, 0, r_st1.stderr)
            st1 = json.loads(r_st1.stdout)['data']
            self.assertTrue(st1['available'])
            self.assertEqual(st1['stats']['total'], 2)

            # 5. search + info + fetch (--copy-to-cache)
            r_sea = _cli('--json', 'search', 'gate latch', '--source-root', 'studio', '--license', 'byo-commercial', env=env)
            self.assertEqual(r_sea.returncode, 0, r_sea.stderr)
            hits = json.loads(r_sea.stdout)['data']['hits']
            self.assertEqual(len(hits), 2)
            tid = hits[0]['id']

            r_inf = _cli('--json', 'info', tid, env=env)
            self.assertEqual(r_inf.returncode, 0, r_inf.stderr)
            self.assertEqual(len(json.loads(r_inf.stdout)['data']['variants']), 2)

            r_fet = _cli('fetch', tid, '--copy-to-cache', '--json', env=env)
            self.assertEqual(r_fet.returncode, 0, r_fet.stderr)
            f_path = json.loads(r_fet.stdout)['data']['fetched'][0]['local_path']
            self.assertTrue(Path(f_path).is_file())

    def test_custom_index_missing_and_bad_csv_and_quiet_flags(self):
        # 缺失 --index 文件仍退出 3
        r_miss = _cli('search', 'water', '--index', os.path.join(tempfile.gettempdir(), 'no-such-sfx-index.jsonl'))
        self.assertEqual(r_miss.returncode, 3, r_miss.stderr)

        with tempfile.TemporaryDirectory() as tmp:
            # 坏 CSV 退出 4 并报行号
            bad_csv = _write_csv(tmp, 'B,S,bad.wav,D,wav,abc,48000,24,2,1,x,c,,t,t\r\n')
            r_bad = _cli('index', '--csv', bad_csv, '--out', os.path.join(tmp, 'o.jsonl'))
            self.assertEqual(r_bad.returncode, 4, r_bad.stderr)
            self.assertIn('第 2 行', r_bad.stderr + r_bad.stdout)

            # 正常 --index 与 --quiet / --json 前置
            rows, _ = _build(tmp)
            idx = os.path.join(tmp, 'index.jsonl')
            man = os.path.join(tmp, 'manifest.json')
            sfx_library.write_index(rows, idx)
            sfx_library.write_manifest(sfx_library.build_manifest(rows), man)

            r_man = _cli('--json', 'manifest', '--manifest', man)
            self.assertEqual(r_man.returncode, 0, r_man.stderr)
            env_man = json.loads(r_man.stdout)
            self.assertEqual(env_man['data']['schema'], 'beiming.sfx-manifest/2')
            self.assertEqual(env_man['data']['stats']['total'], 4)

            r_q = _cli('--quiet', 'manifest', '--manifest', man)
            self.assertEqual(r_q.returncode, 0, r_q.stderr)
            self.assertEqual(r_q.stdout, '')

            r_plain = _cli('manifest', '--manifest', man)
            self.assertEqual(r_plain.returncode, 0, r_plain.stderr)
            self.assertIn('总地图', r_plain.stdout)


if __name__ == '__main__':
    unittest.main()
