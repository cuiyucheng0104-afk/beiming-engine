# -*- coding: utf-8 -*-
"""engine/audio/bne：.bne 参数拟合音效包的容器编解码与确定性回放。

素材全部是测试里现造的合成参数包（pack_bne 打包的随机参数，不含任何真实录音），不依赖下载文件。
覆盖：pack/unpack 往返与量化字段、坏包报错、单层（含 shape 峰整形与 am 周期调幅）、
两层+前景（c_tilev=5 / c_tile_o / fg v1）、同种子逐样本一致、CLI --json 信封与 48 kHz WAV、无 torch。
"""
import json
import lzma
import os
import shutil
import struct
import sys
import tempfile
import unittest
from unittest import mock

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..')))
from engine.audio.bne import codec, render  # noqa: E402
from engine.audio.bne.codec import MAGIC, pack_bne, unpack_bne, load_bne  # noqa: E402
from engine.audio.bne.render import am_pack, full_render, ms_to_lr, render_layer  # noqa: E402
import _audiotest as H  # noqa: E402

SR = 48000
_LZ = [{"id": lzma.FILTER_LZMA2, "preset": 9 | lzma.PRESET_EXTREME, "dict_size": 1 << 16, "lc": 0, "lp": 0, "pb": 0}]


def single_asset(n=14400, seed=7, modal=True, clicks=True, side=True, shape=True):
    """最小但完整的单层资产（字段形状照冻结资产的契约）。"""
    g = np.random.default_rng(seed)
    nodes = 8
    z = {"sr": np.int32(SR), "n": np.int32(n), "nfft": np.int32(2048), "hop": np.int32(512),
         "nb": np.int32(28), "seed": np.int32(seed), "use_modal": np.int32(int(modal)),
         "exc": np.array(json.dumps([{"kind": "white"}, {"kind": "sparse", "p": 0.01}])),
         "env_group": np.array([0, 1], np.int32),
         "noise_A_all": np.exp(g.standard_normal((2, 128)) * 0.3 - 4).astype(np.float16),
         "noise_EQ": np.exp(g.standard_normal(1025) * 0.1).astype(np.float16),
         "noise_Gg": (g.standard_normal((28, nodes)) * 0.5 - 2).astype(np.float16),
         "noise_Gs": (g.standard_normal((28, nodes)) * 0.5 - 3).astype(np.float16)}
    if modal:
        z.update(mod_f=np.array([800.0, 300.0, 5200.0], np.float32),        # 故意乱序：pack 要按频率升序重排
                 mod_alpha=np.array([8.0, 20.0, 4.0], np.float16),
                 mod_A=np.array([0.02, 0.05, 0.01], np.float16),
                 mod_phi=np.array([0.3, 1.2, 2.5], np.float16),
                 mod_tau=np.array([0.0, 0.001, 0.0005], np.float32),
                 mod_t0=np.float32(0.0))
    if clicks:
        z.update(clk_dpos=np.array([1500, 1200], np.uint16), clk_grp=np.array([0, 1], np.uint8),
                 clk_amp=np.array([0.2, -0.15], np.float16),
                 clk_ker=(g.standard_normal((2, 64)) * 0.1).astype(np.float16), clk_fc=np.float32(20000.0))
    if side:
        z.update(side_c=(g.standard_normal(128) * 0.3).astype(np.float16),
                 side_r=np.abs(g.standard_normal(128) * 0.02).astype(np.float32))
    if shape:
        z.update(shape_gamma=np.array([1.3, 1.2, 1.1, 1.2], np.float32), shape_crest_db=np.float32(11.0))
    return z


def two_layer_assets(n=24000, seed=11):
    """C 类两层资产（纹理 c_tilev=5 + c_tile_o + fg v1 + 全整形链，事件层带点击）。"""
    tex_n, ev_n, ev_len = 4 * SR, 4800, 4800      # 纹理 loop 必须长于 250 ms 交叉淡化（真实资产 4 s）
    zt = single_asset(n=tex_n, seed=seed, modal=False, clicks=False)
    ze = single_asset(n=ev_n, seed=seed + 1, modal=True, clicks=True)
    fg = np.array([1, 1, 12, 1, 0]                                        # v1 头：K=1、1 串、无敲击原子
                  + [3000, 20, -20, 0, -1, 0]                             # c0 cd cl ct cq×2
                  + [0, 64, 35, 0, 64, 50, 12, 100]                       # cs×8
                  + [0, 2, 4, 6, 8, 10, 12, 10, 8, 6, 4, 2]               # cf（1/24 oct 相对 f0）
                  + [-12, -9, -6, -3, -1, 0, -2, -5, -9, -14, -20, -27]   # ca（dB 相对峰）
                  + [5, 0, 2, 350, 128, 128], np.int16)                   # 串：t0=0.05 s、模板 0、2 拍、ioi 0.35 s
    zt.update(c_n=np.int32(n), c_tilev=np.int32(5), c_tile_o=np.array([0], np.int32),
              ev_off=np.array([7200], np.int32), ev_len=np.array([ev_len], np.int32), ev_cpos=np.array([0], np.int32),
              c_evwin=np.int32(1), c_duck=np.int32(1),
              c_gl=np.array([2.0, 7000.0, 0.2, 1.0, 0.2, 0.1, 0.3, -20.0, 3.0], np.float32),
              c_env=np.zeros((8, 2), np.int8),
              c_eq_m=np.clip(np.round(np.linspace(2, -2, len(render.EQ_CEN))), -127, 127).astype(np.int8),
              c_eq_s=np.zeros(len(render.EQ_CEN), np.int8),
              c_gate=np.array([0, n], np.int32),
              fg=fg,
              shape_bd=np.array([1.0, 2.0, 1.0, -1.0], np.float32),
              shape_bq=np.array([[8.0, 14.0], [8.0, 14.0], [8.0, 14.0], [0.0, 0.0]], np.float32),
              shape_kt=np.array([3.0, 1.0, 1.0, 0.5], np.float32), shape_kcap=np.float32(1.5),
              shape_d3=np.float32(4.0), shape_d5=np.float32(1.0))
    return zt, ze, n


def pack_file(d, name, z):
    p = os.path.join(d, name)
    with open(p, 'wb') as f:
        f.write(pack_bne(z))
    return p


class CodecTest(unittest.TestCase):
    def test_pack_unpack_roundtrip(self):
        z = single_asset()
        z2 = unpack_bne(pack_bne(z))
        self.assertEqual(set(z2), set(z))
        for k in ("clk_dpos", "clk_grp", "env_group"):                    # 整型字段无损
            np.testing.assert_array_equal(z2[k], z[k])
        self.assertEqual(str(z2["exc"]), str(z["exc"]))
        self.assertEqual(z2["mod_f"].dtype, np.float64)                   # mod_f 例外保持 float64
        np.testing.assert_allclose(z2["mod_f"], np.sort(z["mod_f"]), rtol=0, atol=0.01)
        o = np.argsort(z["mod_f"])                                        # mod_* 一起重排
        np.testing.assert_allclose(z2["mod_A"], z["mod_A"][o].astype(np.float64), rtol=2e-2, atol=0)
        np.testing.assert_allclose(z2["noise_A_all"][0], z["noise_A_all"][0].astype(np.float64), rtol=2e-2, atol=0)  # 量化步长内
        self.assertLess(abs(float(z2["noise_Gg"][0, 0]) - float(z["noise_Gg"][0, 0])), 0.006)

    def test_load_bne_bytes_and_path(self):
        z = single_asset()
        b = pack_bne(z)
        self.assertEqual(set(unpack_bne(b)), set(z))
        with tempfile.TemporaryDirectory() as d:
            p = pack_file(d, 'a.bne', z)
            self.assertEqual(set(load_bne(p)), set(z))

    def test_bad_packs(self):
        good = pack_bne(single_asset())
        with self.assertRaises(ValueError):
            unpack_bne(b'NOPE' + good[4:])
        with self.assertRaises(ValueError):
            unpack_bne(good[:-7])                                         # 截断
        for meta in ({"k": {"t": "x"}},                                     # 未知类型
                     {"k": {"t": "s"}},                                     # 字符串缺 v
                     {"k": {"t": "s", "v": 123}},                           # 字符串 v 非 str
                     {"k": {"t": "r", "dt": "<f8", "sh": [4], "n": 32}},   # blob 越界（没有 blob）
                     {"k": {"t": "r", "dt": "<f8", "sh": [True], "n": 8}}, # sh 含 bool
                     {"k": {"t": "r", "dt": "|u1", "sh": [1], "n": True}},   # n 为 bool
                     {"k": {"t": "q", "tf": "lin", "st": True, "dl": False, "dt": "<i1", "sh": [1], "n": 1}},   # st 为 bool
                     {"k": {"t": "q", "tf": "lin", "st": 0.0, "dl": False, "dt": "<i1", "sh": [1], "n": 1}},    # st <= 0
                     {"k": {"t": "q", "tf": "log", "st": 0.1, "dl": False, "dt": "<f8", "sh": [2], "n": 16}},  # 量化码非整型
                     {"k": {"t": "q", "tf": "lin", "st": float("nan"), "dl": False, "dt": "<i1", "sh": [1], "n": 1}},   # st = NaN
                     {"k": {"t": "q", "tf": "lin", "st": float("inf"), "dl": False, "dt": "<i1", "sh": [1], "n": 1}},  # st = Infinity
                     {"k": {"t": "r", "dt": "<f8", "sh": [1, 3], "n": 8}}):  # 形状与字节数不符
            mj = json.dumps(meta).encode()
            blob = bytes(meta['k'].get('n', 0)) if meta['k'].get('sh') != [4] else b''
            bad = MAGIC + lzma.compress(struct.pack('<H', len(mj)) + mj + blob, format=lzma.FORMAT_RAW, filters=_LZ)
            with self.assertRaises(ValueError, msg=meta["k"]["t"]):
                unpack_bne(bad)
        # 解压上限：本身是合法包，只在解压后超过上限时被拒
        big = 5000
        mj = json.dumps({"pad": {"t": "r", "dt": "u1", "sh": [big], "n": big}}).encode()
        bomb = MAGIC + lzma.compress(struct.pack('<H', len(mj)) + mj + bytes(big), format=lzma.FORMAT_RAW, filters=_LZ)
        self.assertEqual(len(unpack_bne(bomb)["pad"]), big)
        with mock.patch.object(codec, '_MAX_RAW', 4096):
            with self.assertRaises(ValueError):
                unpack_bne(bomb)

    def test_load_uppercase_bne_and_npz_dict(self):
        z = single_asset()
        with tempfile.TemporaryDirectory() as d:
            p_bne = pack_file(d, 'UPPER.BNE', z)
            self.assertEqual(set(load_bne(p_bne)), set(z))
            p_npz = os.path.join(d, 'pack.npz')
            np.savez(p_npz, **z)
            loaded = load_bne(p_npz)
            self.assertIsInstance(loaded, dict)
            self.assertEqual(set(loaded), set(z))

    def test_pack_mod_f_without_mod_phi(self):
        z = single_asset()
        del z["mod_phi"]
        z2 = unpack_bne(pack_bne(z))
        self.assertNotIn("mod_phi", z2)
        np.testing.assert_allclose(z2["mod_f"], np.sort(z["mod_f"]), rtol=0, atol=0.01)


class RenderTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix='beiming-bne-test-')
        cls.z1 = unpack_bne(pack_bne(single_asset()))
        zt, ze, cls.n2 = two_layer_assets()
        cls.zt, cls.ze = unpack_bne(pack_bne(zt)), unpack_bne(pack_bne(ze))
        cls.p1 = pack_file(cls.tmp, 'single.bne', single_asset())
        cls.pt = pack_file(cls.tmp, 'tex.bne', zt)
        cls.pe = pack_file(cls.tmp, 'evt.bne', ze)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_no_torch(self):
        import sys as _sys
        self.assertNotIn('torch', _sys.modules)
        render_layer(self.z1)
        self.assertNotIn('torch', _sys.modules)

    def test_single_layer_shape(self):
        y, s = render_layer(self.z1, shape=True)
        self.assertEqual(y.shape, (14400,))
        self.assertEqual(y.dtype, np.float32)
        self.assertIsNotNone(s)
        self.assertTrue(np.isfinite(y).all() and np.isfinite(s).all())
        self.assertGreater(float(np.abs(y).max()), 1e-4)
        y0, s0 = render_layer(self.z1, shape=False)                       # 无整形：输出应不同但同样确定
        self.assertFalse(np.array_equal(y, y0))
        y2, s2 = render_layer(self.z1, shape=True)
        np.testing.assert_array_equal(y, y2)                              # 同包同种子逐样本一致
        np.testing.assert_array_equal(s, s2)

    def test_single_layer_am(self):
        g = np.random.default_rng(99)
        A = 0.3 * g.standard_normal((5, 3)) + 0.3j * g.standard_normal((5, 3))
        z = dict(self.z1)
        am = am_pack(17.0, A)
        per = am_pack(SR / 1024, 0.1 * A)                                 # 周期恰 1024 样本、幅度不触发截断
        Gp = render.am_gains(per, 4096)                                   # 4 个整周期 → 行均方即单周期均方
        np.testing.assert_allclose((Gp ** 2).mean(1), 1.0, rtol=0, atol=1e-9)
        x = np.random.default_rng(5).standard_normal(14400)
        G = render.am_gains(am, 14400, 321)
        np.testing.assert_allclose(render.am_apply(x, am, 321), sum(g * xb for g, xb in zip(G, render._am_split(x))), rtol=1e-12, atol=0)
        z["am"] = am
        z["am_t0"] = np.int64(321)
        y, s = render_layer(z, shape=True)
        y0, _ = render_layer(self.z1, shape=True)
        self.assertEqual(y.shape, y0.shape)
        self.assertTrue(np.isfinite(y).all())
        self.assertGreater(float(np.abs(y - y0).max()), 1e-6)             # 调幅确实改变了波形
        y2, _ = render_layer(z, shape=True)
        np.testing.assert_array_equal(y, y2)

    def test_am_tonal_rejected(self):
        z_no_am = dict(self.z1)
        z_no_am["ton_f"] = np.zeros(4, np.float32)
        with self.assertRaises(ValueError):
            render_layer(z_no_am)
        z = dict(z_no_am)
        z["am"] = am_pack(17.0, np.zeros((5, 2), complex))
        with self.assertRaises(ValueError):
            render_layer(z)

    def test_two_layer_fg_tilev5(self):
        y, s = full_render(self.zt, self.ze, self.n2)
        self.assertEqual(y.shape, (self.n2,))
        self.assertIsNotNone(s)
        self.assertTrue(np.isfinite(y).all() and np.isfinite(s).all())
        self.assertGreater(float(np.abs(y).max()), 1e-4)
        y2, s2 = full_render(self.zt, self.ze, self.n2)
        np.testing.assert_array_equal(y, y2)
        np.testing.assert_array_equal(s, s2)
        zt_nofg = {k: v for k, v in self.zt.items() if k != "fg"}
        y_nofg, _ = full_render(zt_nofg, self.ze, self.n2)
        self.assertGreater(float(np.abs(y - y_nofg).max()), 1e-4)
        del zt_nofg["c_gl"]
        _, evt, mix = render.compose_layers(zt_nofg, self.ze, self.n2)
        self.assertGreater(float(np.abs(mix - evt).max()), 1e-4)           # 关闭前景和滑音后，差值来自 tile2
        ev = render.evt_solo(self.zt, self.ze, self.n2)                   # 事件层 solo 也能出
        self.assertEqual(ev.shape, (self.n2,))
        self.assertTrue(np.isfinite(ev).all())
        x = ms_to_lr(y, s)
        self.assertEqual(x.shape, (self.n2, 2))
        np.testing.assert_allclose(x[:, 0], np.asarray(y + s, np.float32), rtol=0, atol=0)

    def test_fg_v3_end_to_end(self):
        zt, ze, n = two_layer_assets(n=24000, seed=13)
        fl = 1 | 2 | 4 | 8 | 16 | 32
        fg3 = np.array([3, 1, 12, 1, 1, 1, fl]
                       + [3000, 20, -20, 0, -1, 0]
                       + [0, 64, 35, 0, 64, 50, 12, 100]
                       + [0, 2, 4, 6, 8, 10, 12, 10, 8, 6, 4, 2]
                       + [-12, -9, -6, -3, -1, 0, -2, -5, -9, -14, -20, -27]
                       + [5, 0, 2, 350, 128, 128, 10]
                       + [0] * 12                                         # fg_tc (24 bytes -> 12 int16)
                       + [0] * 22 + [0, 10, 0, 0, 0, 0]                   # fg_kb(22), fg_kp, fg_kd, fg_ks(4)
                       + [0] * 11                                         # fg_ktau (22 bytes -> 11 int16)
                       + [10, 2, 110]                                     # fg_kh header: st=10 (50ms), c=2, l=110
                       + [20]                                             # d (1 byte -> 1 int16)
                       + [0x88]                                           # acc (1 byte -> 1 int16)
                       + [0, 0]                                           # fg_nat (2*K)
                       + [1, 0, 1, 4, 4, 3000, 0, int(np.array([np.float16(0.1)]).view(np.int16)[0]), 10]  # E=1 + fg_exh(8)
                       + [0, 0, 0, 0], np.int16)                          # fg_exc (8 bytes -> 4 int16)
        zt["fg"] = fg3
        y, s = full_render(zt, ze, n)
        self.assertEqual(y.shape, (n,))
        self.assertTrue(np.isfinite(y).all() and (s is None or np.isfinite(s).all()))
        self.assertGreater(float(np.abs(y).max()), 1e-4)

    def test_render_negative_inputs(self):
        with self.assertRaises(ValueError):
            render.make_excitation({"kind": "ss", "rate": 0}, 1000)
        with self.assertRaises(ValueError):
            render.make_excitation({"kind": "ss", "rate": -5.0}, 1000)
        with self.assertRaises(ValueError):
            render.am_gains(am_pack(0.0, np.zeros((5, 2), complex)), 1000)
        with self.assertRaises(ValueError):
            render.am_unpack(np.array([10.0, -1.0], np.float32))
        with self.assertRaises(ValueError):
            render.tile(np.zeros(100), 1000)
        with self.assertRaises(ValueError):
            render.gate_unpack([0, 10, 20])
        with self.assertRaises(ValueError):
            render.fg_unpack([])
        with self.assertRaises(ValueError):
            render.fg_unpack([3, 0, 12, 0, 0, 0, 32])                   # v3 缺 E
        zt_short = dict(self.zt)
        zt_short["c_tile_o"] = np.array([], np.int32)
        with self.assertRaises(ValueError):
            full_render(zt_short, self.ze, self.n2)
        for bad_seed in (-1, 1 << 100, True):
            with self.assertRaises(ValueError):
                render_layer(self.z1, seed=bad_seed)
            with self.assertRaises(ValueError):
                full_render(self.zt, self.ze, self.n2, seed=bad_seed)

    def test_cli_single_json(self):
        out = os.path.join(self.tmp, 'out1.wav')
        r = H.run(['python', '-m', 'engine.audio.bne', '--in', self.p1, '--out', out, '--seed', '3', '--json'])
        self.assertEqual(r.returncode, 0, r.stderr[-800:])
        env = H.envelope(r)
        self.assertEqual(env['exitCode'], 0)
        self.assertEqual(env['data']['sr'], 48000)
        self.assertEqual(env['data']['channels'], 2)
        self.assertTrue(env['outputs'][0]['sha256'])
        import soundfile as sf
        x, fs = sf.read(out, always_2d=True)
        self.assertEqual(fs, 48000)
        self.assertEqual(x.shape, (14400, 2))
        self.assertTrue(np.isfinite(x).all())
        self.assertGreater(float(np.abs(x).max()), 1e-4)

    def test_cli_two_layer(self):
        out = os.path.join(self.tmp, 'out2.wav')
        r = H.run(['python', '-m', 'engine.audio.bne', '--tex', self.pt, '--evt', self.pe, '--out', out])
        self.assertEqual(r.returncode, 0, r.stderr[-800:])
        import soundfile as sf
        x, fs = sf.read(out, always_2d=True)
        self.assertEqual((fs, x.shape), (48000, (self.n2, 2)))
        self.assertTrue(np.isfinite(x).all())

    def test_cli_bad_pack_and_usage(self):
        bad = os.path.join(self.tmp, 'bad.bne')
        with open(bad, 'wb') as f:
            f.write(b'not a pack')
        r = H.run(['python', '-m', 'engine.audio.bne', '--in', bad, '--out', os.path.join(self.tmp, 'x.wav'), '--json'])
        self.assertEqual(r.returncode, 2)
        self.assertEqual(H.envelope(r)['error']['code'], 'usage.bad-pack')
        r = H.run(['python', '-m', 'engine.audio.bne', '--in', self.p1, '--tex', self.pt, '--evt', self.pe,
                   '--out', os.path.join(self.tmp, 'x.wav'), '--json'])
        self.assertEqual(r.returncode, 2)                                 # --in 与 --tex/--evt 互斥
        r = H.run(['python', '-m', 'engine.audio.bne', '--in', os.path.join(self.tmp, 'none.bne'),
                   '--out', os.path.join(self.tmp, 'x.wav'), '--json'])
        self.assertEqual(r.returncode, 3)                                 # 输入不存在


if __name__ == '__main__':
    unittest.main()
