# -*- coding: utf-8 -*-
"""engine/audio/bne：.bne 参数拟合音效包的容器编解码与确定性回放。

素材全部是测试里现造的合成参数包（pack_bne 打包的随机参数，不含任何真实录音），不依赖下载文件。
覆盖：pack/unpack 往返与量化字段、坏包报错（含压缩流后的尾随数据）、单层（含 shape 峰整形与 am 周期调幅）、
两层+前景（c_tilev=5 / c_tile_o / fg v1、v2、v3）、同种子逐样本一致、种子契约（各使用点与合法端点）、
前景串表模板引用、CLI --json 信封与 48 kHz WAV（Python 与 Node 入口）、无 torch。
"""
import json
import lzma
import os
import shutil
import struct
import sys
import tempfile
import unittest
import zlib
from unittest import mock

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..')))
from engine.audio.bne import codec, render  # noqa: E402
from engine.audio.bne import (deq_amp, deq_phase, fq_apply, swell_conv, tonal_synth)  # noqa: E402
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
    zt.update(c_n=np.int32(n), c_tilev=np.int32(5), c_tile_o=np.array([0], np.int32),
              ev_off=np.array([7200], np.int32), ev_len=np.array([ev_len], np.int32), ev_cpos=np.array([0], np.int32),
              c_evwin=np.int32(1), c_duck=np.int32(1),
              c_gl=np.array([2.0, 7000.0, 0.2, 1.0, 0.2, 0.1, 0.3, -20.0, 3.0], np.float32),
              c_env=np.zeros((8, 2), np.int8),
              c_eq_m=np.clip(np.round(np.linspace(2, -2, len(render.EQ_CEN))), -127, 127).astype(np.int8),
              c_eq_s=np.zeros(len(render.EQ_CEN), np.int8),
              c_gate=np.array([0, n], np.int32),
              fg=fg_packed(1, [(0, 2)]),
              shape_bd=np.array([1.0, 2.0, 1.0, -1.0], np.float32),
              shape_bq=np.array([[8.0, 14.0], [8.0, 14.0], [8.0, 14.0], [0.0, 0.0]], np.float32),
              shape_kt=np.array([3.0, 1.0, 1.0, 0.5], np.float32), shape_kcap=np.float32(1.5),
              shape_d3=np.float32(4.0), shape_d5=np.float32(1.0))
    return zt, ze, n


FG_TABLE = ([3000, 20, -20, 0, -1, 0]                              # 前景模板表一行：c0 cd cl ct cq×2（下标 4 = 伴音号，-1 = 无）
            + [0, 64, 35, 0, 64, 50, 12, 100]                       # cs×8
            + [0, 2, 4, 6, 8, 10, 12, 10, 8, 6, 4, 2]               # cf（1/24 oct 相对 f0）
            + [-12, -9, -6, -3, -1, 0, -2, -5, -9, -14, -20, -27])  # ca（dB 相对峰）


def fg_packed(version, trains, knock=False, partner=-1, dtype=np.int16):
    """含一个模板的前景层，trains 每项为（模板号，拍数）。"""
    table = FG_TABLE[:4] + [partner, 0] + FG_TABLE[6:]
    rows = [[5, k, cnt, 350, 128, 128] + ([20] if version != 1 else []) for k, cnt in trains]
    head = [version, 1, 12, len(rows), int(knock)] + [0] * (version - 1)
    atom = [0] * 22 + [0, 20, 0, 0, 0, 0] if knock else []              # 敲击原子：kb×22、kp、kd(20 ms)、ks×4
    return np.array(head + table + sum(rows, []) + atom, dtype=dtype)


def tonal_asset(n=14400, seed=19, side=True, side_tonal=True, fq=True, shape=True,
                shape_tonal=True, with_am=False, am_t0=None, dc=True, n_lines=40):
    """合成调性单层资产（ton_f 谱线 + 可选侧声道谱线 + 细频率雕刻 + 柔和峰整形 + 可选 am）。"""
    z = single_asset(n=n, seed=seed, modal=False, clicks=False, side=side, shape=shape)
    g = np.random.default_rng(seed + 101)
    # 故意乱序并含相邻频点，检验 pack_bne 稳定升序排序与差分编码精度
    freqs = np.linspace(110.0, 4400.0, n_lines, dtype=np.float64)
    perm = g.permutation(n_lines)
    z["ton_f"] = freqs[perm]
    z["ton_qa"] = g.integers(150, 215, size=n_lines, dtype=np.uint8)
    z["ton_qp"] = g.integers(0, 256, size=n_lines, dtype=np.uint8)
    if side and side_tonal:
        z["ton_sqa"] = g.integers(140, 200, size=n_lines, dtype=np.uint8)
        z["ton_sqp"] = g.integers(0, 256, size=n_lines, dtype=np.uint8)
    if dc:
        z["ton_dc"] = np.float32(0.0025)
        if side and side_tonal:
            z["ton_sdc"] = np.float32(-0.0015)
    if fq:
        # 细频率梳状雕刻（跨 AM 频带边界与边带剧烈起伏，确保 am->fq 与 fq->am 顺序差异显著可观测）
        idx = np.arange(len(render.FQ_FREQS), dtype=np.float64)
        z["fq_gm"] = np.round(24.0 * np.cos(idx * 0.35)).astype(np.int8)
        z["fq_gs"] = np.round(-12.0 * np.sin(idx * 0.25)).astype(np.int8)
    if shape:
        z["shape_crest_db"] = np.float32(10.5)
        if shape_tonal:
            z["shape_tonal"] = np.int32(1)
    if with_am:
        A = np.zeros((render.AM_NB, 2), dtype=np.complex128)
        A[:, 0] = np.array([0.55 + 0.1j, -0.45 + 0.3j, 0.6 - 0.15j, -0.5 - 0.25j, 0.4 + 0.35j])
        A[:, 1] = np.array([0.2 - 0.15j, 0.25 + 0.05j, -0.15 + 0.25j, 0.2 - 0.2j, -0.25 + 0.15j])
        z["am"] = am_pack(29.0, A)
        if am_t0 is not None:
            z["am_t0"] = np.int64(am_t0)
    return z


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
        # 压缩流是单块：之后不许有任何数据。微小合法包，分别在后面接普通尾随字节、再接一个完整流
        mj = json.dumps({"k": {"t": "s", "v": "x"}}).encode()
        tiny = MAGIC + lzma.compress(struct.pack('<H', len(mj)) + mj, format=lzma.FORMAT_RAW, filters=_LZ)
        self.assertEqual(str(unpack_bne(tiny)["k"]), 'x')
        for tail in (b'\x00\x01', tiny[4:]):
            with self.assertRaises(ValueError):
                unpack_bne(tiny + tail)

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

    def test_pack_tonal_sort_and_roundtrip(self):
        # 故意放两个相同频率 220.0 Hz，但联动量化码不同，验证 kind="stable" 稳定重排
        z = single_asset(modal=False, clicks=False)
        ton_f = np.array([1760.1234, 220.001, 440.5678, 220.001, 880.9999, 12345.6789], np.float64)
        ton_qa = np.array([180, 190, 200, 175, 210, 160], np.uint8)
        ton_qp = np.array([10, 20, 30, 40, 50, 60], np.uint8)
        ton_sqa = np.array([150, 165, 170, 155, 185, 140], np.uint8)
        ton_sqp = np.array([11, 22, 33, 44, 55, 66], np.uint8)
        z.update(ton_f=ton_f, ton_qa=ton_qa, ton_qp=ton_qp, ton_sqa=ton_sqa, ton_sqp=ton_sqp)
        order = np.argsort(ton_f, kind="stable")
        for qscale in (0.1, 0.5):
            z2 = unpack_bne(pack_bne(z, qscale=qscale))
            self.assertEqual(z2["ton_f"].dtype, np.float64)
            np.testing.assert_allclose(z2["ton_f"], ton_f[order], rtol=0, atol=0.004 * qscale)
            for k, orig in (("ton_qa", ton_qa), ("ton_qp", ton_qp), ("ton_sqa", ton_sqa), ("ton_sqp", ton_sqp)):
                np.testing.assert_array_equal(z2[k], orig[order])
        # 仅含 M 谱线（无 ton_sqa/ton_sqp）与空谱线均可正常打包解包
        z_m_only = {k: v for k, v in z.items() if k not in ("ton_sqa", "ton_sqp")}
        z_m2 = unpack_bne(pack_bne(z_m_only))
        self.assertNotIn("ton_sqa", z_m2)
        np.testing.assert_array_equal(z_m2["ton_qa"], ton_qa[order])
        z_empty = {**z_m_only, "ton_f": np.array([], np.float64),
                   "ton_qa": np.array([], np.uint8), "ton_qp": np.array([], np.uint8)}
        z_e2 = unpack_bne(pack_bne(z_empty))
        self.assertEqual(len(z_e2["ton_f"]), 0)
        # 畸形维度或长度不匹配在 pack_bne 即被拦下，防截断
        with self.assertRaises(ValueError):
            pack_bne({**z_m_only, "ton_f": np.zeros((2, 3), np.float64)})
        with self.assertRaises(ValueError):
            pack_bne({**z_m_only, "ton_qa": ton_qa[:-1]})

    def test_pack_tonal_fail_closed_frequencies(self):
        # 无 sr 与有 sr 两种形态下，非法 ton_f 均在 pack_bne 量化前即被拦下，杜绝折返绕过 _validate_tonal
        z_with_sr = {
            "sr": np.int32(SR),
            "ton_f": np.array([220.0, 440.0], np.float64),
            "ton_qa": np.array([180, 190], np.uint8),
            "ton_qp": np.array([10, 20], np.uint8),
        }
        bad_freqs = [
            ("nan", np.array([np.nan, 440.0], np.float64)),
            ("pos_inf", np.array([np.inf, 440.0], np.float64)),
            ("neg_inf", np.array([-np.inf, 440.0], np.float64)),
            ("neg_val", np.array([-10.0, 440.0], np.float64)),
            ("overflow_1e30", np.array([1e30, 440.0], np.float64)),
            ("overflow_int32_step", np.array([900000.0, 440.0], np.float64)),
            ("bool_dtype", np.array([True, False], dtype=bool)),
            ("complex_dtype", np.array([220.0 + 1j, 440.0], dtype=np.complex128)),
            ("str_dtype", np.array(["220.0", "440.0"])),
        ]
        for label, bad_tf in bad_freqs:
            with self.subTest(scope="with_sr", case=label):
                with self.assertRaises(ValueError):
                    pack_bne({**z_with_sr, "ton_f": bad_tf})
            with self.subTest(scope="no_sr", case=label):
                with self.assertRaises(ValueError):
                    pack_bne({"ton_f": bad_tf})
        # 带 sr 时超奈奎斯特被拦；无 sr 时合法有限非负且不超 int32 量化上限的频率正常往返
        with self.assertRaises(ValueError):
            pack_bne({**z_with_sr, "ton_f": np.array([24001.0, 440.0], np.float64)})
        only_ton = unpack_bne(pack_bne({"ton_f": np.array([880.5, 220.25], np.float64)}))
        self.assertEqual(only_ton["ton_f"].dtype, np.float64)
        np.testing.assert_allclose(only_ton["ton_f"], np.array([220.25, 880.5]), rtol=0, atol=0.0004)
        # 非法 qscale（<=0、NaN、inf、bool）在浮点 ton_f 量化路径下被拦
        for bad_qs in (0.0, -0.1, np.nan, np.inf, True, np.bool_(True), "0.1"):
            with self.subTest(bad_qscale=bad_qs):
                with self.assertRaises(ValueError):
                    pack_bne({"ton_f": np.array([220.0, 440.0], np.float64)}, qscale=bad_qs)

    def test_pack_qscale_numpy_floating_and_nyquist_roundup(self):
        # P2-1：np.floating / np.integer qscale 转为 Python float，json.dumps 不抛 TypeError
        for qs in (np.float32(0.1), np.float64(0.1), np.int32(1)):
            with self.subTest(qscale=repr(qs)):
                z_ton = unpack_bne(pack_bne({"ton_f": np.array([220.0, 440.0])}, qscale=qs))
                self.assertEqual(z_ton["ton_f"].dtype, np.float64)
                np.testing.assert_allclose(z_ton["ton_f"], [220.0, 440.0], rtol=0, atol=0.004 * float(qs))
        z_bb = unpack_bne(pack_bne(single_asset(), qscale=np.float32(0.1)))
        self.assertIn("noise_Gg", z_bb)

        # P2-2：近奈奎斯特 ton_f 经非整除 qscale=0.7 量化上舍入超 SR/2 时在 pack_bne 即 Fail-Closed
        z_nyq = tonal_asset(n=4800, seed=51, side=False, fq=False, shape=False, n_lines=1)
        z_nyq["ton_f"] = np.array([24000.0], np.float64)
        with self.assertRaisesRegex(ValueError, "奈奎斯特"):
            pack_bne({"sr": np.int32(SR), "ton_f": np.array([24000.0], np.float64)}, qscale=0.7)
        with self.assertRaisesRegex(ValueError, "奈奎斯特"):
            pack_bne(z_nyq, qscale=0.7)
        # 整除 qscale=0.1 与 qscale=2.0 正常往返且 render_layer 成功
        for qs in (0.1, 2.0):
            with self.subTest(nyquist_qscale=qs):
                z_rt = unpack_bne(pack_bne(z_nyq, qscale=qs))
                self.assertLessEqual(float(z_rt["ton_f"].max()), SR / 2.0)
                y_rt, _ = render_layer(z_rt, shape=False)
                self.assertEqual(y_rt.shape, (4800,))
                self.assertTrue(np.isfinite(y_rt).all())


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
                       + [10, 2, -10]                                     # fg_kh 段头：40 ms、2 下、-10 dB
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
        with mock.patch.object(render, '_knock3', lambda z, rng, yy, kn: None):
            y_no, _ = full_render(zt, ze, n)                             # 只去掉 v3 敲击这一步
        self.assertGreater(float(np.abs(y - y_no).max()), 1e-4)         # 敲击对输出有实际贡献
        for pos, bad in ((46, 255), (46, 1), (46, -1), (11, 1)):          # 串表模板号（255 在 v3 不是标记）、伴音号越界
            zt["fg"] = fg3.copy()
            zt["fg"][pos] = bad
            with self.assertRaises(ValueError, msg=(pos, bad)):
                full_render(zt, ze, n)

    def test_fg_template_refs(self):
        zt, ze, n = two_layer_assets(n=24000, seed=17)
        zt["fg"] = fg_packed(1, [(0, 2)])
        y_v1, _ = full_render(zt, ze, n)
        zt["fg"] = fg_packed(2, [(0, 2)])
        y_v2, _ = full_render(zt, ze, n)                                 # v2 正向：模板号在表内就能出
        for y in (y_v1, y_v2):
            self.assertTrue(np.isfinite(y).all())
            self.assertGreater(float(np.abs(y).max()), 1e-4)
        # v1 的模板号 255 = 敲击串：有敲击原子时发出敲击，不当模板引用
        fg_knock = fg_packed(1, [(255, 2)], knock=True)
        d = np.abs(render.fg_render({**zt, "fg": fg_knock}, n) - render.fg_render({**zt, "fg": fg_packed(1, [(255, 2)])}, n))
        self.assertGreater(float(d.max()), 1e-4)
        for version, trains, partner in ((1, [(1, 2)], -1), (1, [(254, 2)], -1), (1, [(-1, 2)], -1), (1, [(0, 2)], 1),
                                         (2, [(255, 2)], -1), (2, [(1, 2)], -1), (2, [(-1, 2)], -1), (2, [(0, 2)], 1)):
            with self.assertRaises(ValueError, msg=(version, trains, partner)):
                render.fg_render({**zt, "fg": fg_packed(version, trains, partner=partner)}, n)

    def test_seed_contract(self):
        top = 2 ** 31 - 1
        for s in (np.int8(0), np.uint32(top), np.int64(top)):              # 合法端点与各种整数 dtype 的 0 维数组
            self.assertEqual(np.asarray(s).ndim, 0)
            y, side = render_layer({**self.z1, "seed": np.asarray(s)})
            y2, side2 = render_layer(self.z1, seed=int(s))              # 包内种子与显式种子走同一条生效路径
            np.testing.assert_array_equal(y, y2)
            np.testing.assert_array_equal(side, side2)
            zt, ze = {**self.zt, "seed": np.asarray(s)}, {**self.ze, "seed": np.asarray(s)}
            mid, side = full_render(zt, ze, self.n2)
            expected_mid, expected_side = full_render(zt, self.ze, self.n2, seed=int(s))
            np.testing.assert_array_equal(mid, expected_mid)
            np.testing.assert_array_equal(side, expected_side)
            self.assertTrue(np.isfinite(mid).all() and np.isfinite(side).all())
        np.testing.assert_array_equal(render.make_excitation({"kind": "white"}, 8), render.make_excitation({"kind": "white"}, 8, 1234))
        offset = zlib.crc32(b"white0") % 100000 + 99
        expected = np.random.default_rng(top + offset).standard_normal(8).astype(np.float32)
        np.testing.assert_array_equal(render.make_excitation({"kind": "white"}, 8, np.int32(top), offset=99), expected)
        # 显式种子覆盖包内种子；v5 固定段长只认包内计划种子。
        zt_legacy = {**self.zt, "c_tilev": np.int32(4)}
        expected = full_render(zt_legacy, self.ze, self.n2, seed=99)
        actual = full_render({**zt_legacy, "seed": np.array(True)}, {**self.ze, "seed": np.array(True)}, self.n2, seed=99)
        for a, b in zip(actual, expected):
            np.testing.assert_array_equal(a, b)
        with mock.patch.object(render, 'tile_lengths', wraps=render.tile_lengths) as spy:
            full_render(self.zt, self.ze, self.n2, seed=99)
        self.assertEqual(spy.call_args.args[1], int(self.zt["seed"]))
        # 坏的包内种子：每个使用点各自拒绝（显式种子合法也不能让包内计划种子漏过）
        bad_seeds = (np.float32(1234.0), np.array([1234]), np.array(True), np.array("1234"), np.array(np.inf),
                     np.array(np.nan), np.int32(-1), np.int64(top + 1), 1234.5)
        for bad in bad_seeds:
            with self.assertRaises(ValueError, msg=repr(bad)):
                render_layer({**self.z1, "seed": bad})
            with self.assertRaises(ValueError, msg=repr(bad)):
                full_render({**self.zt, "seed": bad}, self.ze, self.n2, seed=7)
            with self.assertRaises(ValueError, msg=repr(bad)):
                full_render(self.zt, {**self.ze, "seed": bad}, self.n2)
            with self.assertRaises(ValueError, msg=repr(bad)):
                render.side_render2(np.zeros(64), dict(side_c=self.z1["side_c"], side_r=self.z1["side_r"], seed=bad))
            with self.assertRaises(ValueError, msg=repr(bad)):
                render.fg_render(self.zt, 4800, bad)
            with self.assertRaises(ValueError, msg=repr(bad)):
                render.fg_render({**self.zt, "seed": bad}, 4800)
            with self.assertRaises(ValueError, msg=repr(bad)):
                render.tile2(np.zeros(SR), 4800, bad)
            with self.assertRaises(ValueError, msg=repr(bad)):
                render.tile_lengths(48000, bad)
            with self.assertRaises(ValueError, msg=repr(bad)):
                render.glide_layer(self.zt["c_gl"], 4800, bad, 1.0)

    def test_am_harmonics_validation(self):
        A = np.full((5, 4), 1 + 1j)
        am_f = am_pack(18.0, A)                                           # 合法包：H 存成值为整数的 float32
        am_i = np.concatenate([[18, 4], np.ones(40)]).astype(np.int64)    # 同一份参数按整数存
        self.assertEqual(am_f.dtype, np.float32)
        self.assertEqual(render.am_unpack(am_f)[1], 4)
        for x, y in zip(render.am_unpack(am_f), render.am_unpack(am_i)):
            np.testing.assert_array_equal(x, y)
        z = dict(self.z1)
        z["am"] = am_f
        for x, y in zip(render_layer(z), render_layer({**self.z1, "am": am_i})):
            np.testing.assert_array_equal(x, y)
        for bad_h in (np.nan, np.inf, -np.inf, 2.5, -1.0, -0.5, 1e30):   # 转整数前拦下，不漏出 OverflowError
            with self.assertRaises(ValueError, msg=repr(bad_h)):
                render.am_unpack(np.array([18.0, bad_h] + [0.0] * 20, np.float32))
        with self.assertRaises(ValueError):
            render_layer({**self.z1, "am": np.array([np.inf, np.inf] + [0.0] * 40, np.float32)})

    def test_node_cli_contract(self):
        node = ['node', 'tools/audio/bne.mjs']
        r = H.run(node + ['--help'], BEIMING_PYTHON='/nonexistent-py-binary')   # --help 不起 Python
        self.assertEqual(r.returncode, 0, r.stderr[-800:])
        self.assertIn('ton_f', r.stdout)
        self.assertIn('0 到 2^31-1', r.stdout)
        single = single_asset()
        good = pack_bne(single)
        zt, ze, _ = two_layer_assets()
        cases = [
            ('trailing-bytes', good + b'\x00\x01'),
            ('extra-stream', good + good[4:]),
            ('seed-float', pack_bne({**single, "seed": np.float32(1234.0)})),
            ('seed-negative', pack_bne({**single, "seed": np.int32(-1)})),
            ('seed-vector', pack_bne({**single, "seed": np.array([1234])})),
            ('seed-overflow', pack_bne({**single, "seed": np.int64(2 ** 31)})),
            ('am-inf', pack_bne({**single, "am": np.array([18.0, np.inf], np.float32)})),
            ('am-fraction', pack_bne({**single, "am": np.array([18.0, 2.5] + [0.0] * 20, np.float32)})),
            ('am-negative', pack_bne({**single, "am": np.array([18.0, -0.5], np.float32)})),
        ]
        for name, buf in cases:
            with open(os.path.join(self.tmp, f'{name}.bne'), 'wb') as f:
                f.write(buf)
        cli_cases = [(name, ['--in', os.path.join(self.tmp, f'{name}.bne')]) for name, _ in cases]
        for version in (1, 2, 3):
            name = f'fg-ref-v{version}'
            ref = -1 if version == 1 else 255
            tex = pack_file(self.tmp, f'{name}.bne', {**zt, "fg": fg_packed(version, [(ref, 2)])})
            cli_cases.append((name, ['--tex', tex, '--evt', self.pe]))
        tex = pack_file(self.tmp, 'bad-plan.bne', {**zt, "seed": np.array(True)})
        cli_cases.append(('plan-seed', ['--tex', tex, '--evt', self.pe, '--seed', '7']))
        evt = pack_file(self.tmp, 'bad-event-seed.bne', {**ze, "seed": np.array(True)})
        cli_cases.append(('event-seed', ['--tex', self.pt, '--evt', evt]))
        for name, args in cli_cases:
            with self.subTest(name=name):
                out = os.path.join(self.tmp, f'{name}.wav')
                r = H.run(node + args + ['--out', out, '--json'], BEIMING_PYTHON=sys.executable)
                self.assertEqual(r.returncode, 2, (r.stdout, r.stderr))
                env = H.envelope(r)
                self.assertEqual(env['exitCode'], 2)
                self.assertEqual(env['error']['code'], 'usage.bad-pack')
                self.assertFalse(os.path.exists(out))
        # 合法端点照常出片；越界的显式种子同样被拒
        ends = {name: pack_file(self.tmp, f'{name}.bne', {**single, "seed": np.int64(s)}) for name, s in (('seed-0', 0), ('seed-max', 2 ** 31 - 1))}
        for name, args in [(name, ['--in', path]) for name, path in ends.items()] + \
                           [('explicit-0', ['--in', self.p1, '--seed', '0']), ('explicit-max', ['--in', self.p1, '--seed', '2147483647'])]:
            out = os.path.join(self.tmp, f'{name}.wav')
            r = H.run(node + args + ['--out', out, '--json'], BEIMING_PYTHON=sys.executable)
            self.assertEqual(r.returncode, 0, r.stderr[-800:])
            self.assertEqual(H.envelope(r)['data']['seconds'], 0.3)
            self.assertTrue(os.path.isfile(out), name)
        out = os.path.join(self.tmp, 'explicit-overflow.wav')
        r = H.run(node + ['--in', self.p1, '--seed', '2147483648', '--out', out, '--json'], BEIMING_PYTHON=sys.executable)
        self.assertEqual(r.returncode, 2)
        self.assertEqual(H.envelope(r)['error']['code'], 'usage.bad-pack')
        self.assertFalse(os.path.exists(out))

    def test_node_cli_fg_raw_refs(self):
        # 分数若先转 int64，就会变成合法模板号、敲击标记或无伴音标记。
        cases = (
            ('v1-train', 1, 255.5, -1, False),
            ('v2-train', 2, 0.5, -1, False),
            ('v3-train', 3, -0.5, -1, False),
            ('v3-partner', 3, 0, -1.5, False),
            ('v1-knock', 1, 255.0, -2, True),
            ('v2-template', 2, 0.0, -2, True),
            ('v3-template', 3, 0.0, -2, True),
        )
        for name, version, ref, partner, valid in cases:
            with self.subTest(name=name):
                fg = fg_packed(version, [(ref, 2)], knock=version == 1, partner=partner, dtype=np.float32)
                tex = pack_file(self.tmp, f'{name}.bne', {**self.zt, 'fg': fg})
                stored = load_bne(tex)['fg']
                self.assertEqual(stored.dtype, np.float32)
                np.testing.assert_array_equal(stored, fg)
                out = os.path.join(self.tmp, f'{name}.wav')
                r = H.run(['node', 'tools/audio/bne.mjs', '--tex', tex, '--evt', self.pe,
                           '--out', out, '--json'], BEIMING_PYTHON=sys.executable)
                if valid:
                    self.assertEqual(r.returncode, 0, (r.stdout, r.stderr))
                    self.assertTrue(os.path.isfile(out))
                else:
                    self.assertEqual(r.returncode, 2, (r.stdout, r.stderr))
                    env = H.envelope(r)
                    self.assertEqual(env['exitCode'], 2)
                    self.assertEqual(env['error']['code'], 'usage.bad-pack')
                    self.assertFalse(os.path.exists(out))

    def test_fg_raw_ref_values(self):
        for value in (np.nan, np.inf, -np.inf):
            with self.subTest(value=value):
                for fg in (fg_packed(3, [(value, 2)], dtype=np.float64),
                           fg_packed(3, [(0, 2)], partner=value, dtype=np.float64)):
                    with self.assertRaisesRegex(ValueError, '有限整数'):
                        render.fg_unpack(fg)
        fg = fg_packed(3, [(0, 2)], partner=0).astype(np.uint64)
        fg[7 + 4] = 2 ** 64 - 1  # v3 头之后的伴音号，转 int64 会绕回 -1
        with self.assertRaisesRegex(ValueError, '模板号'):
            render.fg_unpack(fg)

        # float16 能精确表示最后一个索引 2048，但不能精确表示模板数 2049。
        fg = np.array([3, 2049, 12, 1, 0, 0, 0] + FG_TABLE * 2049 + [5.5, 2048, 2, 350, 128, 128, 20], np.float32)
        out = render.fg_unpack(fg)
        np.testing.assert_array_equal(out['fg_tr'][0, :2], [5, 2048])  # 非引用字段仍按旧契约截断
        render._check_fg_refs({**out, 'fg_tr': out['fg_tr'].astype(np.float16)}, 3)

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

    def test_tonal_helpers_exact(self):
        self.assertEqual(len(render.FQ_FREQS), 1110)
        # deq_amp / deq_phase 边界与量化点精确值
        amps = deq_amp(np.array([0, 200, 254], np.uint8))
        self.assertEqual(amps.dtype, np.float64)
        self.assertEqual(amps[0], 0.0)
        np.testing.assert_allclose(amps[1], 10.0 ** ((200 * 0.5 - 127.0) / 20.0), rtol=0, atol=1e-15)
        np.testing.assert_allclose(amps[2], 1.0, rtol=0, atol=1e-15)
        phs = deq_phase(np.array([0, 64, 128], np.uint8))
        np.testing.assert_allclose(phs, [0.0, 0.5 * np.pi, np.pi], rtol=0, atol=1e-15)
        # tonal_synth：跨 3 个 32 线分块（70 条谱线），与显式 32 线循环逐位等价
        g = np.random.default_rng(2026)
        f = g.uniform(80.0, 8000.0, 70)
        A = deq_amp(g.integers(140, 220, 70))
        ph = deq_phase(g.integers(0, 256, 70))
        n = 1024
        got = tonal_synth(f, A, ph, n, t0=37)
        t = (np.arange(n, dtype=np.float64) + 37) / SR
        ref = np.zeros(n, dtype=np.float64)
        for s in range(0, 70, 32):
            ref += (A[s:s + 32, None] * np.cos(2.0 * np.pi * f[s:s + 32, None] * t[None, :] + ph[s:s + 32, None])).sum(0)
        np.testing.assert_array_equal(got, ref)
        # 空谱线安全返回全零
        np.testing.assert_array_equal(tonal_synth([], [], [], 256), np.zeros(256, np.float64))
        # fq_apply：全零增益恒等、全 +6 dB（g=12 * 0.5 dB）幅度精确倍增，覆盖短信号与 >16384 长信号
        for sig_n in (2048, 20000):
            x = g.standard_normal(sig_n)
            np.testing.assert_allclose(fq_apply(x, np.zeros(1110)), x, rtol=0, atol=1e-11)
            y6 = fq_apply(x, np.full(1110, 12.0))
            np.testing.assert_allclose(y6, x * (10.0 ** (6.0 / 20.0)), rtol=1e-5, atol=1e-6)

    def test_tonal_no_am_playback(self):
        raw = tonal_asset(n=14400, seed=19, side=True, side_tonal=True, fq=True, shape=True, shape_tonal=True)
        z = unpack_bne(pack_bne(raw))
        y, s = render_layer(z, shape=True)
        self.assertEqual(y.shape, (14400,))
        self.assertEqual(y.dtype, np.float32)
        self.assertIsNotNone(s)
        self.assertEqual(s.dtype, np.float32)
        self.assertTrue(np.isfinite(y).all() and np.isfinite(s).all())
        # 同包同种子重渲染逐位一致
        y2, s2 = render_layer(z, shape=True)
        np.testing.assert_array_equal(y, y2)
        np.testing.assert_array_equal(s, s2)
        # 无整形下验证：更换 seed 仅变噪声，谱线成分严格恒定
        y_s1, s_s1 = render_layer(z, seed=19, shape=False)
        y_s2, s_s2 = render_layer(z, seed=77, shape=False)
        self.assertGreater(float(np.abs(y_s1 - y_s2).max()), 1e-4)
        z_no_lines = dict(z, ton_qa=np.zeros_like(z["ton_qa"]), ton_sqa=np.zeros_like(z["ton_sqa"]),
                          ton_dc=np.float32(0.0), ton_sdc=np.float32(0.0))
        yn_s1, sn_s1 = render_layer(z_no_lines, seed=19, shape=False)
        yn_s2, sn_s2 = render_layer(z_no_lines, seed=77, shape=False)
        expected_m = tonal_synth(z["ton_f"], deq_amp(z["ton_qa"]), deq_phase(z["ton_qp"]), 14400) + float(z["ton_dc"])
        expected_s = tonal_synth(z["ton_f"], deq_amp(z["ton_sqa"]), deq_phase(z["ton_sqp"]), 14400) + float(z["ton_sdc"])
        np.testing.assert_allclose(y_s1.astype(np.float64) - yn_s1.astype(np.float64), expected_m, rtol=0, atol=2e-6)
        np.testing.assert_allclose(y_s2.astype(np.float64) - yn_s2.astype(np.float64), expected_m, rtol=0, atol=2e-6)
        np.testing.assert_allclose(s_s1.astype(np.float64) - sn_s1.astype(np.float64), expected_s, rtol=0, atol=2e-6)
        np.testing.assert_allclose(s_s2.astype(np.float64) - sn_s2.astype(np.float64), expected_s, rtol=0, atol=2e-6)
        # 验证 fq_gm 与 fq_gs 分别独立作用于噪声 M 与侧声道
        z_no_fq = {k: v for k, v in z.items() if k not in ("fq_gm", "fq_gs")}
        y_nofq, s_nofq = render_layer(z_no_fq, shape=False)
        self.assertGreater(float(np.abs(y_s1 - y_nofq).max()), 1e-4)
        self.assertGreater(float(np.abs(s_s1 - s_nofq).max()), 1e-4)
        # 验证无 ton_sqa/ton_sqp 分支：侧声道由 y（含 M 谱线）生成，再走 fq_gs
        z_no_st = {k: v for k, v in z.items() if k not in ("ton_sqa", "ton_sqp", "ton_sdc")}
        y_nst, s_nst = render_layer(z_no_st, shape=False)
        np.testing.assert_array_equal(y_nst, y_s1)
        ref_s_nst = fq_apply(render.side_render2(y_s1.astype(np.float64), z_no_st), z_no_st["fq_gs"]).astype(np.float32)
        np.testing.assert_allclose(s_nst, ref_s_nst, rtol=0, atol=2e-6)
        self.assertGreater(float(np.abs(s_nst - s_s1).max()), 1e-4)
        # 验证 shape_tonal -> stages="t" 与不含 shape_tonal -> stages="acecece" 差异及精确匹配
        z_ace = {k: v for k, v in z.items() if k != "shape_tonal"}
        y_ace, _ = render_layer(z_ace, shape=True)
        self.assertGreater(float(np.abs(y - y_ace).max()), 1e-4)
        y_t_ref, s_t_ref = render.shape_apply(y_s1.astype(np.float64), s_s1.astype(np.float64), z, stages="t")
        np.testing.assert_allclose(y, y_t_ref.astype(np.float32), rtol=0, atol=2e-6)
        np.testing.assert_allclose(s, s_t_ref.astype(np.float32), rtol=0, atol=2e-6)
        # 验证 Python 与 Node CLI 均可直接渲染调性 .bne
        p_ton = pack_file(self.tmp, 'tonal_no_am.bne', raw)
        out_py = os.path.join(self.tmp, 'tonal_no_am_py.wav')
        out_js = os.path.join(self.tmp, 'tonal_no_am_js.wav')
        for cmd, out in ((['python', '-m', 'engine.audio.bne', '--in', p_ton, '--out', out_py, '--json'], out_py),
                         (['node', 'tools/audio/bne.mjs', '--in', p_ton, '--out', out_js, '--json'], out_js)):
            r = H.run(cmd, BEIMING_PYTHON=sys.executable)
            self.assertEqual(r.returncode, 0, (r.stdout, r.stderr))
            self.assertEqual(H.envelope(r)['exitCode'], 0)
            self.assertTrue(os.path.isfile(out))

    def test_tonal_am_playback(self):
        raw = tonal_asset(n=14400, seed=29, side=True, side_tonal=True, fq=True, shape=True,
                          shape_tonal=True, with_am=True, am_t0=321)
        z = unpack_bne(pack_bne(raw))
        y, s = render_layer(z, shape=True)
        self.assertEqual(y.shape, (14400,))
        self.assertEqual(y.dtype, np.float32)
        self.assertIsNotNone(s)
        self.assertTrue(np.isfinite(y).all() and np.isfinite(s).all())
        # 同包同种子逐位一致
        y2, s2 = render_layer(z, shape=True)
        np.testing.assert_array_equal(y, y2)
        np.testing.assert_array_equal(s, s2)
        # 无整形下验证：1) 先 am 后 fq_gm；2) 谱线不经 am 且 t0=0；3) 侧声道由雕刻后噪声导出（继承 am）
        y0, s0 = render_layer(z, shape=False)
        drop = {"am", "am_t0", "fq_gm", "fq_gs", "side_c", "side_r", "side_A"}
        zn = {k: v for k, v in z.items() if k not in drop}
        for k in ("ton_qa", "ton_sqa", "ton_dc", "ton_sdc"):
            zn[k] = np.zeros_like(zn[k])
        yn0, _ = render._render_base(zn, shape=False)
        yn_am_then_fq = fq_apply(render.am_apply(yn0.astype(np.float64), z["am"], 321), z["fq_gm"])
        yn_fq_then_am = render.am_apply(fq_apply(yn0.astype(np.float64), z["fq_gm"]), z["am"], 321)
        self.assertGreater(float(np.abs(yn_am_then_fq - yn_fq_then_am).max()), 1e-4)  # 顺序颠倒必然可观测
        lm = tonal_synth(z["ton_f"], deq_amp(z["ton_qa"]), deq_phase(z["ton_qp"]), 14400, t0=0) + float(z["ton_dc"])
        ls = tonal_synth(z["ton_f"], deq_amp(z["ton_sqa"]), deq_phase(z["ton_sqp"]), 14400, t0=0) + float(z["ton_sdc"])
        ref_y0 = (yn_am_then_fq + lm).astype(np.float32)
        ref_s0 = (fq_apply(render.side_render2(yn_am_then_fq, z), z["fq_gs"]) + ls).astype(np.float32)
        np.testing.assert_array_equal(y0, ref_y0)
        np.testing.assert_array_equal(s0, ref_s0)
        # 验证谱线不受 am 调制（即使 am_t0=321，扣除噪声后严格等于 t0=0 谱线）
        z_zero_lines = dict(z, ton_qa=np.zeros_like(z["ton_qa"]), ton_sqa=np.zeros_like(z["ton_sqa"]),
                            ton_dc=np.float32(0.0), ton_sdc=np.float32(0.0))
        yn_only, sn_only = render_layer(z_zero_lines, shape=False)
        np.testing.assert_allclose(y0.astype(np.float64) - yn_only.astype(np.float64), lm, rtol=0, atol=2e-6)
        np.testing.assert_allclose(s0.astype(np.float64) - sn_only.astype(np.float64), ls, rtol=0, atol=2e-6)
        # 验证 am_t0 平移调幅相位，同时不改变谱线成分
        z_t0_0 = dict(z, am_t0=np.int64(0))
        y_t0_0, s_t0_0 = render_layer(z_t0_0, shape=False)
        self.assertGreater(float(np.abs(y0 - y_t0_0).max()), 1e-4)
        self.assertGreater(float(np.abs(s0 - s_t0_0).max()), 1e-4)
        yn_t0_0, _ = render_layer(dict(z_zero_lines, am_t0=np.int64(0)), shape=False)
        np.testing.assert_allclose(y_t0_0.astype(np.float64) - yn_t0_0.astype(np.float64), lm, rtol=0, atol=2e-6)
        # 验证无 ton_sqa / 无 fq_gm / 无 fq_gs 组合分支与 side 继承 am
        z_minimal_am = {k: v for k, v in z.items() if k not in ("ton_sqa", "ton_sqp", "ton_sdc", "fq_gm", "fq_gs")}
        ym_min, sm_min = render_layer(z_minimal_am, shape=False)
        yn_am_only = render.am_apply(yn0.astype(np.float64), z["am"], 321)
        np.testing.assert_array_equal(ym_min, (yn_am_only + lm).astype(np.float32))
        np.testing.assert_array_equal(sm_min, render.side_render2(yn_am_only, z_minimal_am).astype(np.float32))
        # 验证 swell_conv 收敛峰因子并严格保持 RMS（同步缩放 side）
        rng = np.random.default_rng(42)
        sig = rng.standard_normal(24000) * 0.1
        sig[12000] += 2.5
        sig_s = rng.standard_normal(24000) * 0.05
        r0 = float(np.sqrt(np.mean(sig ** 2)))
        target_crest = 12.0
        sy, ss = swell_conv(sig, sig_s, target_crest, passes=8, tol_db=0.05)
        r_after = float(np.sqrt(np.mean(sy ** 2)))
        crest_after = 20.0 * np.log10(float(np.abs(sy).max()) / r_after)
        self.assertAlmostEqual(r_after, r0, places=12)
        self.assertLess(abs(crest_after - target_crest), 0.05)
        self.assertIsNotNone(ss)
        # 端到端 shape=True 走 swell_conv：保 RMS 且与显式 swell_conv 一致
        sy_ref, ss_ref = swell_conv(yn_am_then_fq + lm,
                                    fq_apply(render.side_render2(yn_am_then_fq, z), z["fq_gs"]) + ls,
                                    float(z["shape_crest_db"]), passes=8, tol_db=0.05)
        np.testing.assert_array_equal(y, sy_ref.astype(np.float32))
        np.testing.assert_array_equal(s, ss_ref.astype(np.float32))
        self.assertAlmostEqual(float(np.sqrt(np.mean(y.astype(np.float64) ** 2))),
                               float(np.sqrt(np.mean((yn_am_then_fq + lm) ** 2))), places=5)
        # CLI 渲染带 am 调性包
        p_am = pack_file(self.tmp, 'tonal_am.bne', raw)
        out_am = os.path.join(self.tmp, 'tonal_am.wav')
        r = H.run(['node', 'tools/audio/bne.mjs', '--in', p_am, '--out', out_am, '--json'], BEIMING_PYTHON=sys.executable)
        self.assertEqual(r.returncode, 0, (r.stdout, r.stderr))
        self.assertEqual(H.envelope(r)['exitCode'], 0)

    def test_tonal_fail_closed_and_empty(self):
        base = tonal_asset(n=4800, seed=31, side=True, side_tonal=True, fq=True, shape=True, with_am=False, n_lines=6)
        base_am = tonal_asset(n=4800, seed=31, side=True, side_tonal=True, fq=True, shape=True, with_am=True, n_lines=6)
        bad_cases = [
            ("missing_ton_qa", {k: v for k, v in base.items() if k != "ton_qa"}),
            ("missing_ton_qp", {k: v for k, v in base.items() if k != "ton_qp"}),
            ("len_mismatch_qa", {**base, "ton_qa": base["ton_qa"][:-1]}),
            ("len_mismatch_qp", {**base, "ton_qp": base["ton_qp"][:-1]}),
            ("2d_ton_f", {**base, "ton_f": base["ton_f"].reshape(2, 3)}),
            ("2d_ton_qa", {**base, "ton_qa": base["ton_qa"].reshape(2, 3)}),
            ("ton_sqa_only", {k: v for k, v in base.items() if k != "ton_sqp"}),
            ("ton_sqp_only", {k: v for k, v in base.items() if k != "ton_sqa"}),
            ("ton_sqa_len_mismatch", {**base, "ton_sqa": base["ton_sqa"][:-1]}),
            ("ton_f_neg", {**base, "ton_f": np.array([-1.0, 100.0, 200.0, 300.0, 400.0, 500.0])}),
            ("ton_f_nan", {**base, "ton_f": np.array([np.nan, 100.0, 200.0, 300.0, 400.0, 500.0])}),
            ("ton_f_inf", {**base, "ton_f": np.array([np.inf, 100.0, 200.0, 300.0, 400.0, 500.0])}),
            ("ton_f_above_nyquist", {**base, "ton_f": np.array([25000.0, 100.0, 200.0, 300.0, 400.0, 500.0])}),
            ("ton_f_bool", {**base, "ton_f": np.zeros(6, dtype=bool)}),
            ("ton_qa_neg", {**base, "ton_qa": np.array([-1, 100, 100, 100, 100, 100], np.int16)}),
            ("ton_qa_overflow", {**base, "ton_qa": np.array([256, 100, 100, 100, 100, 100], np.int16)}),
            ("ton_qa_nan", {**base, "ton_qa": np.array([np.nan, 100, 100, 100, 100, 100], np.float32)}),
            ("ton_qa_frac", {**base, "ton_qa": np.array([100.5, 100, 100, 100, 100, 100], np.float32)}),
            ("ton_qp_bool", {**base, "ton_qp": np.zeros(6, dtype=bool)}),
            ("ton_sqp_overflow", {**base, "ton_sqp": np.array([256, 0, 0, 0, 0, 0], np.int16)}),
            ("ton_dc_nan", {**base, "ton_dc": np.float32(np.nan)}),
            ("ton_dc_vec", {**base, "ton_dc": np.array([0.0, 0.1], np.float32)}),
            ("ton_sdc_inf", {**base, "ton_sdc": np.float32(np.inf)}),
            ("ton_dc_bool", {**base, "ton_dc": np.bool_(True)}),
            ("fq_gm_bad_len", {**base, "fq_gm": np.zeros(1109, np.int8)}),
            ("fq_gs_bad_len", {**base, "fq_gs": np.zeros(1111, np.int8)}),
            ("fq_gm_nan", {**base, "fq_gm": np.concatenate([[np.nan], np.zeros(1109)])}),
            ("fq_gm_bool", {**base, "fq_gm": np.zeros(1110, dtype=bool)}),
            ("tonal_am_with_clicks", {**base_am, "clk_dpos": np.array([100], np.uint16),
                                      "clk_grp": np.array([0], np.uint8), "clk_amp": np.array([0.1], np.float16),
                                      "clk_ker": np.zeros((1, 16), np.float16), "clk_fc": np.float32(10000.0)}),
            ("tonal_am_with_gate", {**base_am, "gate_a": np.int32(100), "gate_b": np.int32(4000)}),
            ("tonal_am_t0_frac", {**base_am, "am_t0": np.float32(1.5)}),
            ("tonal_am_t0_nan", {**base_am, "am_t0": np.float32(np.nan)}),
            ("tonal_am_t0_bool", {**base_am, "am_t0": np.bool_(True)}),
            ("tonal_am_t0_vec", {**base_am, "am_t0": np.array([0, 1], np.int32)}),
        ]
        for label, bad_z in bad_cases:
            with self.subTest(case=label):
                with self.assertRaises(ValueError):
                    render_layer(bad_z)
        with self.assertRaises(ValueError):
            fq_apply(np.zeros(256), np.zeros(100))
        # 空谱线边界 len(ton_f) == 0：无 am 与有 am 均可安全回放
        for label, tpl in (("empty_no_am", base), ("empty_with_am", base_am)):
            with self.subTest(case=label):
                ze = {**tpl,
                      "ton_f": np.array([], np.float64),
                      "ton_qa": np.array([], np.uint8),
                      "ton_qp": np.array([], np.uint8),
                      "ton_sqa": np.array([], np.uint8),
                      "ton_sqp": np.array([], np.uint8)}
                y_e, s_e = render_layer(ze, shape=True)
                self.assertEqual(y_e.shape, (4800,))
                self.assertIsNotNone(s_e)
                self.assertTrue(np.isfinite(y_e).all() and np.isfinite(s_e).all())

    def test_tonal_no_am_activity_gate_side_consistency(self):
        n, ga, gb = 14400, 2400, 10800
        fi = min(int(0.002 * SR), max(1, ga))
        fo = min(int(0.010 * SR), max(1, n - gb))
        raw = tonal_asset(n=n, seed=41, side=True, side_tonal=True, fq=True, shape=True,
                          shape_tonal=True, with_am=False, dc=True)
        raw["noise_A_all"] = np.zeros_like(raw["noise_A_all"])
        raw["side_r"] = np.zeros_like(raw["side_r"])
        raw["gate_a"] = np.int32(ga)
        raw["gate_b"] = np.int32(gb)
        self.assertGreater(float(np.abs(raw["side_c"]).max()), 0.05)

        # 1) 噪声严格为 0 且 side_r=0：门控区外 [0, ga) 与 [gb, n) 的 M 与 S 严格为 0.0，活动区与淡入淡出精确一致
        y, s = render_layer(raw, shape=False)
        self.assertIsNotNone(s)
        self.assertEqual(float(np.abs(y[:ga]).max()), 0.0)
        self.assertEqual(float(np.abs(y[gb:]).max()), 0.0)
        self.assertEqual(float(np.abs(s[:ga]).max()), 0.0)
        self.assertEqual(float(np.abs(s[gb:]).max()), 0.0)

        ton_m = tonal_synth(raw["ton_f"], deq_amp(raw["ton_qa"]), deq_phase(raw["ton_qp"]), n) + float(raw["ton_dc"])
        ton_s = tonal_synth(raw["ton_f"], deq_amp(raw["ton_sqa"]), deq_phase(raw["ton_sqp"]), n) + float(raw["ton_sdc"])
        self.assertGreater(float(np.abs(y[ga + fi:gb - fo]).max()), 1e-2)
        self.assertGreater(float(np.abs(s[ga + fi:gb - fo]).max()), 1e-2)
        np.testing.assert_array_equal(y[ga + fi:gb - fo], ton_m[ga + fi:gb - fo].astype(np.float32))
        np.testing.assert_array_equal(s[ga + fi:gb - fo], ton_s[ga + fi:gb - fo].astype(np.float32))
        np.testing.assert_array_equal(y, render._apply_activity_gate(ton_m, ga, gb, SR).astype(np.float32))
        np.testing.assert_array_equal(s, render._apply_activity_gate(ton_s, ga, gb, SR).astype(np.float32))

        # 2) 独立隔离侧谱线清零分支：验证 y - ton_m_gated 全长严格抵消，不产生 -ton_m 负拷贝泄露到 side_render2
        raw_no_side_lines = dict(raw, ton_sqa=np.zeros_like(raw["ton_sqa"]), ton_sdc=np.float32(0.0))
        ym_only, sm_only = render_layer(raw_no_side_lines, shape=False)
        np.testing.assert_array_equal(ym_only, y)
        self.assertEqual(float(np.abs(sm_only).max()), 0.0)

        # 3) 开启柔和峰整形（shape_tonal）后门控区外仍严格为 0.0，活动区谱线保持有效能量
        ys, ss = render_layer(raw, shape=True)
        self.assertIsNotNone(ss)
        self.assertEqual(float(np.abs(ys[:ga]).max()), 0.0)
        self.assertEqual(float(np.abs(ys[gb:]).max()), 0.0)
        self.assertEqual(float(np.abs(ss[:ga]).max()), 0.0)
        self.assertEqual(float(np.abs(ss[gb:]).max()), 0.0)
        self.assertGreater(float(np.abs(ys[ga + fi:gb - fo]).max()), 1e-2)
        self.assertGreater(float(np.abs(ss[ga + fi:gb - fo]).max()), 1e-2)

        # 4) 经 pack_bne/unpack_bne 往返（noise_A_all 对数量化底噪 ~1e-12）：门控区外 M 严格 0.0、S < 1e-12，活动区谱线完整保留
        z = unpack_bne(pack_bne(raw))
        yz, sz = render_layer(z, shape=False)
        self.assertIsNotNone(sz)
        self.assertEqual(float(np.abs(yz[:ga]).max()), 0.0)
        self.assertEqual(float(np.abs(yz[gb:]).max()), 0.0)
        self.assertLess(float(np.abs(sz[:ga]).max()), 1e-12)
        self.assertLess(float(np.abs(sz[gb:]).max()), 1e-12)
        ton_m_z = tonal_synth(z["ton_f"], deq_amp(z["ton_qa"]), deq_phase(z["ton_qp"]), n) + float(z["ton_dc"])
        ton_s_z = tonal_synth(z["ton_f"], deq_amp(z["ton_sqa"]), deq_phase(z["ton_sqp"]), n) + float(z["ton_sdc"])
        np.testing.assert_allclose(yz[ga + fi:gb - fo], ton_m_z[ga + fi:gb - fo].astype(np.float32), rtol=0, atol=1e-6)
        np.testing.assert_allclose(sz[ga + fi:gb - fo], ton_s_z[ga + fi:gb - fo].astype(np.float32), rtol=0, atol=1e-6)

    def test_tonal_am_modal_rejected_and_zero_modal_isolated(self):
        n = 14400
        modal_fields = {
            "mod_f": np.array([620.0, 1240.0, 2480.0], np.float32),
            "mod_alpha": np.array([3.0, 4.0, 5.0], np.float16),
            "mod_A": np.array([0.25, 0.2, 0.15], np.float16),
            "mod_phi": np.array([0.2, 1.1, 2.3], np.float16),
            "mod_tau": np.array([0.0, 0.001, 0.002], np.float32),
            "mod_t0": np.float32(0.0),
        }
        base_am = tonal_asset(n=n, seed=37, side=True, side_tonal=True, fq=True, shape=True,
                              shape_tonal=True, with_am=True, am_t0=123, dc=True)
        # 1) 调性 + am + use_modal=1（含完整 mod_*）在直接调用与 pack/unpack 往返后均抛 ValueError
        bad_modal_am = {**base_am, "use_modal": np.int32(1), **modal_fields}
        with self.assertRaises(ValueError):
            render_layer(bad_modal_am, shape=False)
        with self.assertRaises(ValueError):
            render_layer(unpack_bne(pack_bne(bad_modal_am)), shape=True)
        # 非零布尔/负整型与非法形状/类型 use_modal 均 Fail-Closed
        for label, bad_um in (
            ("bool_true", np.bool_(True)),
            ("neg_int", np.int32(-1)),
            ("float_zero", np.float32(0.0)),
            ("float_nan", np.float64(np.nan)),
            ("1d_array", np.array([0], np.int32)),
            ("str_zero", np.array("0")),
        ):
            with self.subTest(bad_use_modal=label):
                with self.assertRaises(ValueError):
                    render_layer({**base_am, "use_modal": bad_um}, shape=False)

        # 2) 调性 + am + use_modal=0（无 mod_* 与布尔 False）正常放行，且附带残留 mod_* 时输出逐位一致
        z_am_clean = unpack_bne(pack_bne(base_am))
        y_clean_f, s_clean_f = render_layer(z_am_clean, shape=False)
        y_clean_t, s_clean_t = render_layer(z_am_clean, shape=True)
        self.assertTrue(np.isfinite(y_clean_t).all() and np.isfinite(s_clean_t).all())
        y_bool0, s_bool0 = render_layer({**z_am_clean, "use_modal": np.bool_(False)}, shape=True)
        np.testing.assert_array_equal(y_bool0, y_clean_t)
        np.testing.assert_array_equal(s_bool0, s_clean_t)

        z_am_stale_mod = {**z_am_clean, "use_modal": np.int32(0), **modal_fields}
        y_stale_f, s_stale_f = render_layer(z_am_stale_mod, shape=False)
        y_stale_t, s_stale_t = render_layer(z_am_stale_mod, shape=True)
        np.testing.assert_array_equal(y_stale_f, y_clean_f)
        np.testing.assert_array_equal(s_stale_f, s_clean_f)
        np.testing.assert_array_equal(y_stale_t, y_clean_t)
        np.testing.assert_array_equal(s_stale_t, s_clean_t)
        # 噪声底清零 + 侧残差清零 + 谱线清零后 M/S 严格全 0，确保无任何模态泄露到 AM 纯噪声底
        z_am_zero_noise = {
            **z_am_stale_mod,
            "noise_A_all": np.zeros_like(z_am_stale_mod["noise_A_all"]),
            "side_r": np.zeros_like(z_am_stale_mod["side_r"]),
            "ton_qa": np.zeros_like(z_am_stale_mod["ton_qa"]),
            "ton_sqa": np.zeros_like(z_am_stale_mod["ton_sqa"]),
            "ton_dc": np.float32(0.0),
            "ton_sdc": np.float32(0.0),
        }
        yz, sz = render_layer(z_am_zero_noise, shape=False)
        self.assertEqual(float(np.abs(yz).max()), 0.0)
        self.assertEqual(float(np.abs(sz).max()), 0.0)

        # 3) 无 am 调性路径 + use_modal=1（含完整 mod_*）行为保持不变且模态贡献真实存在
        base_no_am = tonal_asset(n=n, seed=37, side=True, side_tonal=True, fq=True, shape=False, with_am=False)
        y_m0, _ = render_layer({**base_no_am, "use_modal": np.int32(0)}, shape=False)
        y_m1, _ = render_layer({**base_no_am, "use_modal": np.int32(1), **modal_fields}, shape=False)
        self.assertGreater(float(np.abs(y_m1 - y_m0).max()), 1e-2)

    def test_fq_freqs_grid_and_independent_fft_oracle(self):
        # P2-3：独立校验 FQ_FREQS 非均匀两段网格（精细段 FQ_DF 683 点 + 粗段 16*FQ_DF 427 点），必杀 M5 粗段步长变异
        df = 48000.0 / 16384.0
        fine_n = 683
        coarse_n = 427
        expected_fine = np.arange(fine_n, dtype=np.float64) * df
        expected_coarse = fine_n * df + np.arange(1, coarse_n + 1, dtype=np.float64) * (16.0 * df)
        expected_grid = np.concatenate([expected_fine, expected_coarse])

        self.assertEqual(len(render.FQ_FREQS), fine_n + coarse_n)
        self.assertEqual(len(render.FQ_FREQS), 1110)
        self.assertEqual(render.FQ_FREQS[0], 0.0)
        self.assertEqual(render.FQ_FREQS[fine_n - 1], 682.0 * df)
        self.assertEqual(render.FQ_FREQS[fine_n], 699.0 * df)
        self.assertEqual(render.FQ_FREQS[fine_n] - render.FQ_FREQS[fine_n - 1], 17.0 * df)
        self.assertEqual(render.FQ_FREQS[-1], 7515.0 * df)
        np.testing.assert_allclose(np.diff(render.FQ_FREQS[:fine_n]), df, rtol=0, atol=1e-12)
        np.testing.assert_allclose(np.diff(render.FQ_FREQS[fine_n:]), 16.0 * df, rtol=0, atol=1e-12)
        np.testing.assert_array_equal(render.FQ_FREQS, expected_grid)

        # 独立 FFT oracle：仅在粗段 ~10 kHz（index=853，3419*df ≈ 10016.6015625 Hz）施加局部阶跃/平台增益，不引用 render.FQ_FREQS
        idx_10k = 853
        f_hit = float(expected_grid[idx_10k])
        self.assertAlmostEqual(f_hit, 3419.0 * df, places=12)
        g_local = np.zeros(1110, dtype=np.float64)
        g_local[idx_10k - 2:idx_10k + 3] = [10.0, 20.0, 20.0, 20.0, 10.0]  # 粗段 ~10 kHz 局部 +10 dB 平台

        rng = np.random.default_rng(202612)
        for sig_n in (4096, 20000):
            with self.subTest(oracle_sig_n=sig_n):
                x = rng.standard_normal(sig_n)
                y_got = fq_apply(x, g_local)
                pad = min(16384, max(0, sig_n - 1))
                xp = np.pad(x, (pad, pad), mode="reflect")
                fr = np.fft.rfftfreq(len(xp), 1.0 / SR)
                gdb = np.interp(fr, expected_grid, g_local * 0.5)
                y_ref = np.fft.irfft(np.fft.rfft(xp) * (10.0 ** (gdb / 20.0)), len(xp))[pad:pad + sig_n]
                self.assertLess(float(np.abs(y_got - y_ref).max()), 1e-12)

        # 独立多音窄带频响验证：目标 ~10 kHz 精确放大 +10 dB，未设增益频点（含 M5 偏移频点 ~6008.8 Hz）增益保持 1.0
        n_tone = 32768
        t = np.arange(n_tone, dtype=np.float64) / SR
        f_m5_alias = (fine_n + (idx_10k - fine_n + 1) * 8.0) * df  # 若粗段误为 8*FQ_DF，index 853 将落于此频点
        f_low = 341.0 * df
        f_high = 5461.0 * df
        x_tones = (np.cos(2.0 * np.pi * f_hit * t)
                   + np.cos(2.0 * np.pi * f_m5_alias * t)
                   + np.cos(2.0 * np.pi * f_low * t)
                   + np.cos(2.0 * np.pi * f_high * t))
        y_tones = fq_apply(x_tones, g_local)
        sl = slice(8192, n_tone - 8192)  # 长度 16384，使上述频点严格落在 rfft 整数 bin 上
        w = np.hanning(n_tone - 16384)
        spec_in = np.abs(np.fft.rfft(x_tones[sl] * w))
        spec_out = np.abs(np.fft.rfft(y_tones[sl] * w))
        freqs = np.fft.rfftfreq(len(w), 1.0 / SR)

        def tone_gain(freq_hz):
            k = int(np.argmin(np.abs(freqs - freq_hz)))
            return float(spec_out[k] / spec_in[k])

        self.assertAlmostEqual(tone_gain(f_hit), 10.0 ** (10.0 / 20.0), delta=1e-3)
        for f_flat in (f_low, f_m5_alias, f_high):
            with self.subTest(flat_freq=f_flat):
                self.assertAlmostEqual(tone_gain(f_flat), 1.0, delta=1e-3)

    def test_p1_numeric_range_fail_closed_and_cli_exit2(self):
        base_no_am = tonal_asset(n=4800, seed=61, side=True, side_tonal=True, fq=True, shape=True,
                                 shape_tonal=True, with_am=False, n_lines=6)
        base_am = tonal_asset(n=4800, seed=61, side=True, side_tonal=True, fq=True, shape=True,
                              shape_tonal=True, with_am=True, am_t0=100, n_lines=6)
        base_bb_am = dict(self.z1, am=base_am["am"], am_t0=np.int64(100))

        # P1-1：fq_gm / fq_gs 大有限值越界一律抛 ValueError（防 10**(gdb/20) 溢出 inf/NaN）
        fq_12332 = np.zeros(1110, dtype=np.int16)
        fq_12332[0] = 12332
        fq_20000 = np.full(1110, 20000.0, dtype=np.float64)
        fq_1600 = np.zeros(1110, dtype=np.int16)
        fq_1600[10] = 1600
        fq_257 = np.zeros(1110, dtype=np.float64)
        fq_257[5] = -257.0
        for label, bad_fq in (
            ("fq_gm_12332_i16", fq_12332),
            ("fq_gm_20000_f64", fq_20000),
            ("fq_gm_1600_i16", fq_1600),
            ("fq_gm_neg257_f64", fq_257),
        ):
            with self.subTest(p1_1=label):
                with self.assertRaises(ValueError):
                    fq_apply(np.ones(256), bad_fq)
                with self.assertRaises(ValueError):
                    render_layer({**base_no_am, "fq_gm": bad_fq})
                with self.assertRaises(ValueError):
                    render_layer({**base_no_am, "fq_gs": bad_fq})
        # 安全边界 ±256.0 正常放行且输出有限
        for bound in (256.0, -256.0):
            g_ok = np.zeros(1110, dtype=np.float64)
            g_ok[0] = bound
            self.assertTrue(np.isfinite(fq_apply(np.ones(256) * 0.01, g_ok)).all())

        # P1-2：shape_crest_db 大有限值在无 am（stages="t"）与带 am（swell_conv）均抛 ValueError 而非 OverflowError
        for bad_crest in (np.float32(6166.0), np.float64(10000.0), np.float64(-201.0), np.float64(200.1)):
            with self.subTest(p1_2_crest=float(bad_crest)):
                with self.assertRaises(ValueError):
                    render_layer({**base_no_am, "shape_crest_db": bad_crest}, shape=True)
                with self.assertRaises(ValueError):
                    render_layer({**base_am, "shape_crest_db": bad_crest}, shape=True)
                with self.assertRaises(ValueError):
                    render._sh_swell(np.ones(256), None, bad_crest, 1.0)
                with self.assertRaises(ValueError):
                    swell_conv(np.ones(256), None, bad_crest)
        # _sh_swell 目标阈值溢出为 inf 亦抛 ValueError；安全边界 ±200 dB 正常放行
        with self.assertRaises(ValueError):
            render._sh_swell(np.ones(256), None, 200.0, 1e305)
        for ok_crest in (200.0, -200.0):
            y_ok, _ = swell_conv(np.ones(256) * 0.1, None, ok_crest)
            self.assertTrue(np.isfinite(y_ok).all())

        # P1-3：超 int64 / 超 ±2^53 的 am_t0 在调性带 am、宽带带 am 与 am_gains 均抛 ValueError 而非 OverflowError
        for label, bad_t0 in (
            ("f64_1e20", np.float64(1e20)),
            ("u64_1shl63", np.uint64(1 << 63)),
            ("i64_over_2p53", np.int64((1 << 53) + 1)),
            ("i64_under_neg2p53", np.int64(-(1 << 53) - 1)),
        ):
            with self.subTest(p1_3_t0=label):
                with self.assertRaises(ValueError):
                    render_layer({**base_am, "am_t0": bad_t0})
                with self.assertRaises(ValueError):
                    render_layer({**base_bb_am, "am_t0": bad_t0})
                with self.assertRaises(ValueError):
                    render.am_gains(base_am["am"], 128, bad_t0)
        # 安全边界 ±2^53 正常放行且输出有限
        for ok_t0 in (np.int64(1 << 53), np.int64(-(1 << 53))):
            G_ok = render.am_gains(base_am["am"], 128, ok_t0)
            self.assertTrue(np.isfinite(G_ok).all())

        # CLI 子进程端到端断言：全部 P1 坏包经 python -m engine.audio.bne 返回 exitCode=2（usage.bad-pack）且不写出 WAV
        cli_bad_packs = [
            ("p1-1-fq-12332", {**base_no_am, "fq_gm": fq_12332}),
            ("p1-1-fq-20000", {**base_no_am, "fq_gm": fq_20000}),
            ("p1-1-fq-1600", {**base_no_am, "fq_gm": fq_1600}),
            ("p1-2-crest-6166-noam", {**base_no_am, "shape_crest_db": np.float32(6166.0)}),
            ("p1-2-crest-10000-noam", {**base_no_am, "shape_crest_db": np.float64(10000.0)}),
            ("p1-2-crest-6166-am", {**base_am, "shape_crest_db": np.float32(6166.0)}),
            ("p1-2-crest-10000-am", {**base_am, "shape_crest_db": np.float64(10000.0)}),
            ("p1-3-t0-1e20-tonal", {**base_am, "am_t0": np.float64(1e20)}),
            ("p1-3-t0-u64-tonal", {**base_am, "am_t0": np.uint64(1 << 63)}),
            ("p1-3-t0-1e20-bb", {**base_bb_am, "am_t0": np.float64(1e20)}),
            ("p1-3-t0-u64-bb", {**base_bb_am, "am_t0": np.uint64(1 << 63)}),
        ]
        from concurrent.futures import ThreadPoolExecutor

        def run_cli_case(item):
            name, bad_z = item
            p = pack_file(self.tmp, f"{name}.bne", bad_z)
            out = os.path.join(self.tmp, f"{name}.wav")
            r = H.run(['python', '-m', 'engine.audio.bne', '--in', p, '--out', out, '--json'])
            return name, out, r

        with ThreadPoolExecutor(max_workers=4) as pool:
            cli_results = list(pool.map(run_cli_case, cli_bad_packs))
        for name, out, r in cli_results:
            with self.subTest(cli_p1=name):
                self.assertEqual(r.returncode, 2, (r.stdout, r.stderr))
                env = H.envelope(r)
                self.assertEqual(env['exitCode'], 2)
                self.assertEqual(env['error']['code'], 'usage.bad-pack')
                self.assertFalse(os.path.exists(out))

    def test_tonal_shape_flag_truthiness_and_am_side_a_rejected(self):
        # P3-2：shape_tonal 按标量真值判定（0/False 走 acecece，1/True 走 stages="t"，非法类型/形状抛 ValueError）
        raw = tonal_asset(n=14400, seed=71, side=True, side_tonal=True, fq=True, shape=True,
                          shape_tonal=True, with_am=False)
        z1 = unpack_bne(pack_bne(raw))
        z_absent = {k: v for k, v in z1.items() if k != "shape_tonal"}
        z0 = dict(z_absent, shape_tonal=np.int32(0))
        z_false = dict(z_absent, shape_tonal=np.bool_(False))
        z_true = dict(z_absent, shape_tonal=np.bool_(True))

        y_t1, s_t1 = render_layer(z1, shape=True)
        y_ttrue, s_ttrue = render_layer(z_true, shape=True)
        y_absent, s_absent = render_layer(z_absent, shape=True)
        y_t0, s_t0 = render_layer(z0, shape=True)
        y_tfalse, s_tfalse = render_layer(z_false, shape=True)

        np.testing.assert_array_equal(y_ttrue, y_t1)
        np.testing.assert_array_equal(s_ttrue, s_t1)
        np.testing.assert_array_equal(y_t0, y_absent)
        np.testing.assert_array_equal(s_t0, s_absent)
        np.testing.assert_array_equal(y_tfalse, y_absent)
        np.testing.assert_array_equal(s_tfalse, s_absent)
        self.assertGreater(float(np.abs(y_t1 - y_t0).max()), 1e-4)

        # shape_apply(stages=None) 同步按标量真值选择路径
        y_unshaped, s_unshaped = render_layer(z_absent, shape=False)
        ya0, sa0 = render.shape_apply(y_unshaped, s_unshaped, z0)
        ya_ref, sa_ref = render.shape_apply(y_unshaped, s_unshaped, z_absent, stages="acecece")
        np.testing.assert_array_equal(ya0, ya_ref)
        np.testing.assert_array_equal(sa0, sa_ref)
        ya1, sa1 = render.shape_apply(y_unshaped, s_unshaped, z1)
        yt_ref, st_ref = render.shape_apply(y_unshaped, s_unshaped, z1, stages="t")
        np.testing.assert_array_equal(ya1, yt_ref)
        np.testing.assert_array_equal(sa1, st_ref)

        for label, bad_flag in (
            ("float_one", np.float32(1.0)),
            ("float_zero", np.float64(0.0)),
            ("1d_array", np.array([1], np.int32)),
            ("str_one", np.array("1")),
        ):
            with self.subTest(bad_shape_tonal=label):
                with self.assertRaises(ValueError):
                    render_layer({**z_absent, "shape_tonal": bad_flag}, shape=True)
                with self.assertRaises(ValueError):
                    render.shape_apply(y_unshaped, s_unshaped, {**z_absent, "shape_tonal": bad_flag})

        # P3-3：调性 + am 含旧版 side_A 一律 Fail-Closed 抛 ValueError（禁止静默返回 side=None），CLI 返回 exitCode=2
        base_am = tonal_asset(n=4800, seed=73, side=False, fq=True, shape=True, with_am=True, am_t0=64, n_lines=6)
        side_a_arr = np.ones(28, dtype=np.float32) * 0.05
        bad_am_side_a = {**base_am, "side_A": side_a_arr, "side_rms": np.float32(0.02)}
        with self.assertRaisesRegex(ValueError, "side_A"):
            render_layer(bad_am_side_a, shape=False)
        with self.assertRaisesRegex(ValueError, "side_A"):
            render_layer({**bad_am_side_a, "side_c": np.zeros(128, np.float16), "side_r": np.zeros(128, np.float32)})
        p_sa = pack_file(self.tmp, "p3-3-tonal-am-side-a.bne", bad_am_side_a)
        out_sa = os.path.join(self.tmp, "p3-3-tonal-am-side-a.wav")
        r = H.run(['python', '-m', 'engine.audio.bne', '--in', p_sa, '--out', out_sa, '--json'])
        self.assertEqual(r.returncode, 2, (r.stdout, r.stderr))
        self.assertEqual(H.envelope(r)['error']['code'], 'usage.bad-pack')
        self.assertFalse(os.path.exists(out_sa))
        # 无 am 调性包使用旧版 side_A 仍正常出侧声道
        no_am_side_a = {**tonal_asset(n=4800, seed=73, side=False, fq=False, shape=False, with_am=False, n_lines=6),
                        "side_A": side_a_arr, "side_rms": np.float32(0.02)}
        y_sa, s_sa = render_layer(no_am_side_a, shape=False)
        self.assertIsNotNone(s_sa)
        self.assertTrue(np.isfinite(y_sa).all() and np.isfinite(s_sa).all())


if __name__ == '__main__':
    unittest.main()
