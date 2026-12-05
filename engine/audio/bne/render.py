# -*- coding: utf-8 -*-
"""北冥引擎 · .bne 参数拟合音效包的确定性解码回放（纯 numpy + scipy + 标准库，严禁 torch）。

与冻结试验脚本逐位等价的回放核：单层（宽带与调性 ton_f 谱线合成、细频率雕刻 fq_apply、shape 峰整形与 am 周期调幅）
与两层+前景（纹理去周期铺满 + 事件层 + 前景原子层 + 静态 EQ + 侧声道 + 整形 + 门控）。
中间量一律 float64，输出 float32；8 个 default_rng 种子偏移与冻结实现一致（见各函数注释）。

接口：
    render_layer(z, seed=None, shape=True) -> (y, side|None)   单层资产 dict → (M, S) float32（含宽带与调性 ton_f）
    full_render(zt, ze, n, seed=None, shape=True) -> (y, s)    纹理/事件两资产 → (M, S|None) float64
    evt_solo(zt, ze, n, seed=None) -> ev                       事件层 solo（float64）
    ms_to_lr(y, s) -> (n, 2) float32                           M/S 组装立体声（s=None 时复制 M）
    side_render2(y, z) -> side                                 由 mid 与 side_c/side_r 生成侧声道
    am_pack/am_unpack/am_gains/am_apply                        周期调幅（宽带与调性噪声底）
    deq_amp/deq_phase/tonal_synth/fq_apply/swell_conv          调性谱线合成、细频率雕刻与柔和峰收敛整形
"""
import json
import math
import zlib

import numpy as np

SR = 48000
NB = 28            # ERB 带数（时间包络）
NB_FINE = 128      # 细谱带数（时不变 FIR 谱形，与包络解耦）
NFFT, HOP = 2048, 512


# ---------------- 频带与激励 ----------------

def erb_centers(nb=NB, fmin=30.0, fmax=20000.0):
    def hz2erb(f): return 21.4 * math.log10(1 + 0.00437 * f)
    def erb2hz(e): return (10 ** (e / 21.4) - 1) / 0.00437
    es = np.linspace(hz2erb(fmin), hz2erb(fmax), nb)
    return erb2hz(es)


def band_masks(sr=SR, nfft=NFFT, nb=NB):
    centers = erb_centers(nb)
    freqs = np.linspace(0, sr / 2, nfft // 2 + 1)
    M = np.zeros((nb, len(freqs)), dtype=np.float32)
    edges = np.concatenate([[centers[0] * 0.5], centers, [sr / 2]])
    for b in range(nb):
        lo, c, hi = edges[b], centers[b], edges[b + 2]
        up = (freqs - lo) / max(c - lo, 1e-6)
        dn = (hi - freqs) / max(hi - c, 1e-6)
        M[b] = np.clip(np.minimum(up, dn), 0, 1)
    M /= np.maximum(M.sum(0, keepdims=True), 1e-8)
    return M


def make_excitation(spec, n, seed=1234, *, offset=0):
    """spec: {"kind": white|sparse|ss, ...} -> float32[n]。.bne 只存 spec，回放端按种子重生成（种子偏移 = crc32(kind+p|rate) % 100000）；offset 是调用方另加的固定偏移（侧声道 99）。"""
    tag = spec["kind"] + str(spec.get("p", spec.get("rate", 0)))
    g = np.random.default_rng(_check_seed(seed) + offset + zlib.crc32(tag.encode()) % 100000)
    kind = spec["kind"]
    if kind == "white":
        return g.standard_normal(n).astype(np.float32)
    if kind == "sparse":
        p = spec["p"]
        amp = g.laplace(0, 1, n)
        return ((g.random(n) < p) * amp).astype(np.float32)
    if kind == "ss":
        rate, jitter = float(spec["rate"]), float(spec.get("jitter", 0.25))
        if not math.isfinite(rate) or rate <= 0:
            raise ValueError(f"ss 激励的 rate 必须为正有限数：{rate!r}")
        period = SR / rate
        y = np.zeros(n, dtype=np.float32)
        tpos = 0.0
        while tpos < n:
            i = int(tpos)
            if i < n:
                y[i] += float(np.exp(g.normal(0, 0.6)))
            tpos += period * (1 + jitter * g.standard_normal())
        return y
    raise ValueError(f"未知激励类型：{kind!r}")


def _bw_mask(n, fc, roll=200.0):
    """rfft(n) 上的带宽截止掩膜：fc 以下为 1，向上 roll Hz 内线性降到 0。冻结实现经 torch float32 往返，这里直接给同值的 float32→float64。"""
    f = np.fft.rfftfreq(n, 1 / SR)
    return np.clip((fc - f) / roll + 1.0, 0.0, 1.0).astype(np.float32).astype(np.float64)


# ---------------- STFT（center=True 等价：两端 reflect 补 nfft//2） ----------------

def _stft(x, nfft, hop, win):
    pad = nfft // 2
    xp = np.pad(x, (pad, pad), mode="reflect")
    nf = 1 + (len(xp) - nfft) // hop
    frames = np.lib.stride_tricks.as_strided(xp, shape=(nf, nfft), strides=(xp.strides[0] * hop, xp.strides[0])).copy()
    return np.fft.rfft(frames * win, axis=1).T


def _istft(Y, n, nfft, hop, win):
    Y = Y.T
    frames = np.fft.irfft(Y, n=nfft, axis=1) * win
    out = np.zeros((Y.shape[0] - 1) * hop + nfft)
    wsum = np.zeros_like(out)
    for i in range(Y.shape[0]):
        out[i * hop: i * hop + nfft] += frames[i]
        wsum[i * hop: i * hop + nfft] += win ** 2
    out /= np.maximum(wsum, 1e-8)
    return out[nfft // 2: nfft // 2 + n]


def band_pass(x, lo, hi):
    """时域带通（FFT 掩膜，metrics4.M3_bp / fitlib._sh_band 同口径）。"""
    X = np.fft.rfft(x)
    fr = np.fft.rfftfreq(len(x), 1 / SR)
    return np.fft.irfft(X * ((fr >= lo) & (fr < hi)), len(x))


def _env_ms(x, ms=1.0):
    """|x| 的 ms 级滑动均方根包络（metrics3._env 同口径）。"""
    k = max(1, int(SR * ms / 1000))
    return np.sqrt(np.convolve(x ** 2, np.ones(k) / k, mode="same"))


# ---------------- 侧声道（S = 与 mid 相关的 c(f)·M + 与 mid 无关的残差噪声） ----------------
_SIDE_WIN = np.hanning(NFFT)


def _frame_w(Mst):
    e = np.sqrt((np.abs(Mst) ** 2).mean(0)) + 1e-12
    return e / np.sqrt((e ** 2).mean())


def side_render2(y, z):
    """y: 回放 mid（含事件层与门控）。返回 side（与 y 等长，float64）。残差噪声种子 = seed + 99。"""
    n = len(y)
    mk = band_masks(SR, NFFT, NB_FINE).astype(np.float64)
    cb = mk.T @ z["side_c"].astype(np.float64)
    rb = mk.T @ z["side_r"].astype(np.float64)
    Ym = _stft(y, NFFT, HOP, _SIDE_WIN)
    w = _frame_w(Ym) if np.abs(Ym).max() > 0 else np.ones(Ym.shape[1])
    N2 = _stft(make_excitation({"kind": "white"}, n, z["seed"], offset=99).astype(np.float64), NFFT, HOP, _SIDE_WIN)
    nf = min(N2.shape[1], Ym.shape[1])
    S = cb[:, None] * Ym[:, :nf] + N2[:, :nf] * rb[:, None] * w[None, :nf]
    return _istft(S, n, NFFT, HOP, _SIDE_WIN)


# ---------------- 回放端确定性峰整形：分频段凸起对比度(γ) → 频响还原 EQ → 限幅/抬峰到原声 crest → 电平还原 ----------------
SHAPE_BANDS = [(800, 2000, 3.0), (2000, 6000, 2.0), (6000, 12000, 2.0), (12000, 19000, 2.0)]
EV_BANDS = SHAPE_BANDS      # 分频段事件校准与峰整形同组频带


def _sh_gain(yb, ms, gamma, gmin=0.3, gmax=3.0):
    """带内 ms 级包络相对 100ms 局部中位数比值作分枢轴幂律缩放（γ>1 仅抬已超 1.8× 中位数的凸起；γ<1 从 1.4× 起压低）。"""
    from numpy.lib.stride_tricks import sliding_window_view
    n = len(yb)
    k = max(1, int(SR * ms / 1000))
    e = np.sqrt(np.convolve(yb ** 2, np.ones(k) / k, mode="same"))
    st = max(1, int(ms / 1000 * SR / 2))
    ds = e[::st]
    kk = max(3, (int(0.1 * SR) // st) | 1)
    med = np.median(sliding_window_view(np.pad(ds, (kk // 2, kk // 2), mode="edge"), kk), axis=1) + 1e-12
    r = ds / med
    p0 = 1.8 if gamma > 1.0 else 1.4
    g = np.where(r > p0, np.clip((r / p0) ** (gamma - 1.0), gmin, gmax), 1.0)
    return np.interp(np.arange(n), np.arange(len(ds)) * st, g)


def _sh_contrast(m, s, gam):
    dm = np.zeros_like(m)
    ds_ = None if s is None else np.zeros_like(s)
    for (lo, hi, ms), g in zip(SHAPE_BANDS, gam):
        if abs(float(g) - 1.0) < 1e-6:
            continue
        yb = band_pass(m, lo, hi)
        gt = _sh_gain(yb, ms, float(g))
        gt = gt * (np.sqrt(np.mean(yb ** 2)) / (np.sqrt(np.mean((yb * gt) ** 2)) + 1e-12))   # 带内能量不变
        dm += yb * (gt - 1.0)
        if s is not None:
            ds_ += band_pass(s, lo, hi) * (gt - 1.0)
    return m + dm, (None if s is None else s + ds_)


def _sh_psd(x, nfft=16384, hop=4096):
    """Welch 谱（汉宁，与验收的 1/12 倍频程谱同口径）；片段短于 nfft 时退化为整段周期图。"""
    if len(x) < nfft:
        nfft, hop = len(x), len(x)
    w = np.hanning(nfft)
    P = 0
    c = 0
    for s0 in range(0, len(x) - nfft + 1, hop):
        P = P + np.abs(np.fft.rfft(x[s0:s0 + nfft] * w)) ** 2
        c += 1
    return P / max(c, 1) / (w ** 2).sum(), np.fft.rfftfreq(nfft, 1 / SR)


def _sh_eqcurve(x0, x1):
    """按验收同口径（16384 Welch，≥100 Hz）的 1/12 倍频程比值生成平滑 EQ 修正曲线（±3 dB 内）。"""
    n = len(x0)
    frn = np.fft.rfftfreq(n, 1 / SR)
    P0, fr = _sh_psd(x0)
    P1, _ = _sh_psd(x1)
    c_, r_ = [], []
    k = 0
    while True:
        c = 100.0 * 2 ** (k / 12)
        k += 1
        if c > 19300:
            break
        sel = (fr >= c * 2 ** (-1 / 24)) & (fr < c * 2 ** (1 / 24))
        if sel.any() and P1[sel].mean() > 0 and P0[sel].mean() > 0:
            c_.append(c)
            r_.append(0.5 * np.log(P0[sel].mean() / P1[sel].mean()))
    if len(c_) < 2:
        return np.ones(len(frn))
    r = np.exp(np.clip(np.interp(np.log(np.maximum(frn, 1.0)), np.log(c_), r_), -0.35, 0.35))
    r[frn < c_[0]] = 1.0
    return r


def _sh_eq(m0, m1, s0, s1):
    """把整形后的 M、S 各自平滑谱拉回整形前（≥100 Hz，±3 dB 内）。"""
    n = len(m0)
    for _ in range(2):   # 第二遍修正第一遍的残差
        m1 = np.fft.irfft(np.fft.rfft(m1) * _sh_eqcurve(m0, m1), n)
        if s1 is not None:
            s1 = np.fft.irfft(np.fft.rfft(s1) * _sh_eqcurve(s0, s1), n)
    return m1, s1


def _sh_crest(m, s, crest_db, rms0, w=96):
    """限幅（前瞻最小值滤波+汉宁平滑，增益≤1）与抬峰（最高峰处 1 ms 汉宁增益）把 M 的 峰/RMS 拉到 crest_db；电平回到 rms0。"""
    from numpy.lib.stride_tricks import sliding_window_view
    thr = rms0 * 10 ** (crest_db / 20)
    hw = np.hanning(w)
    hw /= hw.sum()
    for it in range(6):
        pk = float(np.abs(m).max())
        if pk < thr * 0.995:
            i = int(np.argmax(np.abs(m)))
            f = min(thr / pk, 4.0)
            lo, hi = max(0, i - w // 2), min(len(m), i + w // 2)
            bump = np.ones(len(m))
            bump[lo:hi] = 1.0 + (f - 1.0) * np.hanning(w)[(lo - i + w // 2):(hi - i + w // 2)]
            m = m * bump
            s = None if s is None else s * bump
        need = np.minimum(1.0, thr / np.maximum(np.abs(m), 1e-12))
        if need.min() < 1.0:
            mn = sliding_window_view(np.pad(need, (w // 2, w - w // 2 - 1), constant_values=1.0), w).min(axis=1)
            g = np.convolve(np.pad(mn, (w // 2, w - w // 2 - 1), mode="edge"), hw, mode="valid")[:len(m)]
            m = m * g
            s = None if s is None else s * g
        if it < 5:
            k = rms0 / (np.sqrt(np.mean(m ** 2)) + 1e-12)
            m = m * k
            s = None if s is None else s * k
    return m, s


def _sh_count(m, s, d3, rms0, w=96, margin=0.03):
    """把 M 的「1 ms 包络局部极大 > 3×RMS」个数校准到 d3（个/秒）：多了压最弱的超线峰，少了抬最高的线下峰（2 ms 汉宁局部增益）。"""
    k = 48
    ker = np.ones(k) / k
    target = int(round(d3 * len(m) / 48000))
    hw = np.hanning(w)
    for _ in range(8):
        e = np.sqrt(np.convolve(m ** 2, ker, mode="same"))
        r = np.sqrt(np.mean(m ** 2))
        T = 3.0 * r
        pk = np.where((e[1:-1] > e[:-2]) & (e[1:-1] >= e[2:]))[0] + 1
        h = e[pk]
        above = h > T
        na = int(above.sum())
        if na == target:
            break
        if na > target:
            idx = pk[above][np.argsort(h[above])[: na - target]]
            goal = T * (1 - margin)
        else:
            idx = pk[~above][np.argsort(-h[~above])[: target - na]]
            goal = T * (1 + margin)
        g = np.ones(len(m))
        for i in idx:
            f = min(max(goal / max(e[i], 1e-12), 0.25), 3.0)
            lo, hi = max(0, i - w // 2), min(len(m), i + w // 2)
            g[lo:hi] = np.minimum(g[lo:hi], 1.0 + (f - 1.0) * hw[(lo - i + w // 2):(hi - i + w // 2)]) if f < 1 \
                else np.maximum(g[lo:hi], 1.0 + (f - 1.0) * hw[(lo - i + w // 2):(hi - i + w // 2)])
        m = m * g
        s = None if s is None else s * g
    return m, s


def _sh_swell(m, s, crest_db, rms0, w=4800, iters=40):
    """调性包柔和峰整形：在最高峰处施加 100 ms（w=4800）汉宁局部增益，使峰/rms0 逼近 crest_db。"""
    crest_db = _check_crest_db(crest_db, "shape_crest_db")
    if len(m) == 0 or rms0 <= 0.0:
        return m, s
    thr = rms0 * 10 ** (crest_db / 20)
    if not math.isfinite(thr):
        raise ValueError(f"shape_crest_db 目标阈值非有限：{thr!r}")
    if thr <= 0.0:
        return m, s
    hw = np.hanning(w)
    for _ in range(iters):
        pk = float(np.abs(m).max())
        if pk <= 0.0 or abs(pk / thr - 1.0) < 0.005:
            break
        i = int(np.argmax(np.abs(m)))
        g = float(np.clip(thr / pk, 0.5, 2.0))
        lo, hi = max(0, i - w // 2), min(len(m), i + w // 2)
        b = np.ones(len(m))
        b[lo:hi] = 1.0 + (g - 1.0) * hw[(lo - i + w // 2):(hi - i + w // 2)]
        m = m * b
        s = None if s is None else s * b
    return m, s


def shape_apply(m, s, z, stages=None):
    """m: 单声道 M（float64），s: S 或 None；z: 含 shape_gamma / shape_crest_db 的资产。
    stages 逐字符执行：a=分频段凸起对比度 c=限幅/抬峰 e=频响还原 n=3×RMS 尖峰个数校准（需 shape_d3，没有则跳过）t=柔和峰整形（调性包）。"""
    if stages is None:
        use_tonal_shape = _check_flag_scalar(z["shape_tonal"], "shape_tonal") if "shape_tonal" in z else False
        stages = "t" if use_tonal_shape else ("acencne" if "shape_d3" in z else "acecece")
    m = m.astype(np.float64)
    s = None if s is None else s.astype(np.float64)
    rms0 = float(np.sqrt(np.mean(m ** 2)))
    if rms0 <= 0:
        return m, s
    m0, s0 = m, s
    for ch in stages:
        if ch == "a":
            m, s = _sh_contrast(m, s, np.asarray(z["shape_gamma"], dtype=np.float64))
        elif ch == "e":
            m, s = _sh_eq(m0, m, s0, s)
        elif ch == "c":
            m, s = _sh_crest(m, s, float(z["shape_crest_db"]), rms0)
        elif ch == "n" and "shape_d3" in z:
            m, s = _sh_count(m, s, float(z["shape_d3"]), rms0)
        elif ch == "t":
            m, s = _sh_swell(m, s, _check_crest_db(z["shape_crest_db"], "shape_crest_db"), rms0)
    return m, s


def swell_conv(y, side, crest_db, passes=8, tol_db=0.05):
    """调性 + am 路径的峰因子迭代收敛整形：重复执行 _sh_swell 直至峰/RMS 落入 crest_db ± tol_db，末段恢复原始 RMS。"""
    y = np.asarray(y, np.float64)
    side = None if side is None else np.asarray(side, np.float64)
    crest_db = _check_crest_db(crest_db, "shape_crest_db")
    if len(y) == 0:
        return y, side
    r0 = float(np.sqrt(np.mean(y ** 2)))
    if r0 == 0.0:
        return y, side
    for _ in range(passes):
        rc = float(np.sqrt(np.mean(y ** 2)))
        if rc == 0.0:
            break
        y, side = _sh_swell(y, side, crest_db, rc)
        rc2 = float(np.sqrt(np.mean(y ** 2)))
        pk = float(np.abs(y).max())
        if rc2 == 0.0 or pk == 0.0:
            break
        if abs(20.0 * np.log10(pk / rc2) - crest_db) < tol_db:
            break
    rc_end = float(np.sqrt(np.mean(y ** 2)))
    if rc_end == 0.0:
        return y, side
    k = r0 / rc_end
    return y * k, (None if side is None else side * k)


# ---------------- 调性谱线合成与细频率雕刻（ton_f / fq_apply） ----------------
QA_STEP = 0.5
QA_OFF = 127.0
FQ_DF = SR / 16384.0
FQ_FINE = 683
FQ_STEP = 0.5
FQ_FREQS = np.concatenate([
    np.arange(FQ_FINE, dtype=np.float64) * FQ_DF,
    FQ_FINE * FQ_DF + np.arange(1, 428, dtype=np.float64) * 16.0 * FQ_DF,
])  # 长度 1110（683 + 427）


_CREST_DB_MAX = 200.0
_INT_SCALAR_MAX = 1 << 53
_FQ_GAIN_MAX = 256.0


def _check_real_scalar(val, name):
    """校验有限实数标量（拒绝 bool、复数、字符串、NaN/inf 与非标量）。"""
    a = np.asarray(val)
    if a.ndim != 0 or a.dtype.kind not in "iuf":
        raise ValueError(f"{name} 必须为有限实数标量：{val!r}")
    v = float(a.item())
    if not math.isfinite(v):
        raise ValueError(f"{name} 必须为有限实数标量：{val!r}")
    return v


def _check_crest_db(val, name="shape_crest_db"):
    """校验峰因子目标（dB）：有限实数标量且 |crest_db| <= 200 dB（防 10**(crest_db/20) 溢出）。"""
    v = _check_real_scalar(val, name)
    if abs(v) > _CREST_DB_MAX:
        raise ValueError(f"{name} 超出安全值域 [-{_CREST_DB_MAX:g}, {_CREST_DB_MAX:g}] dB：{v!r}")
    return v


def _check_flag_scalar(val, name):
    """校验整型或布尔标志标量（允许 0 维 bool/int/uint，非零为真；拒绝浮点、字符串与多维数组）。"""
    a = np.asarray(val)
    if a.ndim != 0 or a.dtype.kind not in "iub":
        raise ValueError(f"{name} 必须为整型或布尔标量：shape={a.shape}, dtype={a.dtype}")
    return int(a.item()) != 0


def _check_int_scalar(val, name):
    """校验安全有限整数标量（拒绝 bool、NaN/inf、分数、非标量及超 ±2^53 越界值）。"""
    a = np.asarray(val)
    if a.ndim != 0 or a.dtype.kind not in "iuf":
        raise ValueError(f"{name} 必须为有限整数标量：{val!r}")
    if a.dtype.kind in "iu":
        v = int(a.item())
    else:
        vf = float(a.item())
        if not math.isfinite(vf) or not vf.is_integer():
            raise ValueError(f"{name} 必须为有限整数标量：{val!r}")
        if abs(vf) > _INT_SCALAR_MAX:
            raise ValueError(f"{name} 超出安全整数范围 [-{_INT_SCALAR_MAX}, {_INT_SCALAR_MAX}]：{vf!r}")
        v = int(vf)
    if abs(v) > _INT_SCALAR_MAX:
        raise ValueError(f"{name} 超出安全整数范围 [-{_INT_SCALAR_MAX}, {_INT_SCALAR_MAX}]：{v!r}")
    return v


def _check_tonal_q(val, name, expected_len):
    """校验调性谱线量化码（ton_qa/ton_qp/ton_sqa/ton_sqp）：1D、与 ton_f 等长、值域 [0, 255] 有限整数。"""
    a = np.asarray(val)
    if a.ndim != 1 or len(a) != expected_len or a.dtype.kind not in "iuf":
        raise ValueError(f"{name} 必须为长度 {expected_len} 的一维整型/量化数组：shape={a.shape}, dtype={a.dtype}")
    if a.size == 0:
        return a
    if a.dtype.kind in "iu":
        if int(a.min()) < 0 or int(a.max()) > 255:
            raise ValueError(f"{name} 超出量化范围 [0, 255]")
        return a
    af = a.astype(np.float64)
    if not np.isfinite(af).all() or not np.equal(af, np.floor(af)).all():
        raise ValueError(f"{name} 必须为有限整数数组")
    if float(af.min()) < 0.0 or float(af.max()) > 255.0:
        raise ValueError(f"{name} 超出量化范围 [0, 255]")
    return af


def _check_fq_gain(g, name="fq_g"):
    """校验细频率雕刻增益数组：1D、长度 len(FQ_FREQS)（1110）、有限数值且落在安全值域 [-256, 256]（±128 dB）。"""
    a = np.asarray(g)
    if a.ndim != 1 or len(a) != len(FQ_FREQS) or a.dtype.kind not in "iuf":
        raise ValueError(f"{name} 必须为长度 {len(FQ_FREQS)} 的一维有限数值数组：shape={a.shape}, dtype={a.dtype}")
    af = a.astype(np.float64)
    if not np.isfinite(af).all():
        raise ValueError(f"{name} 包含非有限值（NaN/inf）")
    max_abs = float(np.abs(af).max())
    if max_abs > _FQ_GAIN_MAX:
        raise ValueError(f"{name} 超出安全值域 [-{_FQ_GAIN_MAX:g}, {_FQ_GAIN_MAX:g}]：max_abs={max_abs!r}")
    with np.errstate(over="ignore", invalid="ignore"):
        lin = 10.0 ** (af * FQ_STEP / 20.0)
    if not np.isfinite(lin).all():
        raise ValueError(f"{name} 线性增益溢出（非有限值）")
    return af


def _validate_tonal(z, sr):
    """Fail-Closed 校验调性包字段契约；任何畸形键一律抛 ValueError。"""
    tf = np.asarray(z["ton_f"])
    if tf.ndim != 1 or tf.dtype.kind not in "iuf":
        raise ValueError(f"ton_f 必须为一维有限非负实数数组：shape={tf.shape}, dtype={tf.dtype}")
    tf64 = tf.astype(np.float64)
    if not np.isfinite(tf64).all() or (tf64 < 0.0).any() or (tf64 > sr / 2.0).any():
        raise ValueError("ton_f 包含非有限、负值或超奈奎斯特频率元素")
    if "ton_qa" not in z or "ton_qp" not in z:
        raise ValueError("调性资产必须同时包含 ton_qa 与 ton_qp")
    n_lines = len(tf64)
    _check_tonal_q(z["ton_qa"], "ton_qa", n_lines)
    _check_tonal_q(z["ton_qp"], "ton_qp", n_lines)
    has_sqa, has_sqp = "ton_sqa" in z, "ton_sqp" in z
    if has_sqa != has_sqp:
        raise ValueError("ton_sqa 与 ton_sqp 必须成对出现")
    if has_sqa:
        _check_tonal_q(z["ton_sqa"], "ton_sqa", n_lines)
        _check_tonal_q(z["ton_sqp"], "ton_sqp", n_lines)
    if "ton_dc" in z:
        _check_real_scalar(z["ton_dc"], "ton_dc")
    if "ton_sdc" in z:
        _check_real_scalar(z["ton_sdc"], "ton_sdc")
    if "fq_gm" in z:
        _check_fq_gain(z["fq_gm"], "fq_gm")
    if "fq_gs" in z:
        _check_fq_gain(z["fq_gs"], "fq_gs")
    if "shape_crest_db" in z:
        _check_crest_db(z["shape_crest_db"], "shape_crest_db")
    if "shape_tonal" in z:
        _check_flag_scalar(z["shape_tonal"], "shape_tonal")
    if "am" in z:
        if "clk_dpos" in z or "gate_a" in z:
            raise ValueError("调性 am 路径不支持点击层（clk_dpos）或门控（gate_a）")
        if "side_A" in z:
            raise ValueError("调性 am 路径不支持旧版 side_A（仅支持 side_c/side_r）")
        if "use_modal" in z and _check_flag_scalar(z["use_modal"], "use_modal"):
            raise ValueError("调性 am 路径不支持模态层（use_modal）")


def deq_amp(q):
    """量化谱线幅度码（0..255）→ 线性幅度（float64）；0 映射为 0.0，其余 10^((q*0.5 - 127)/20)。"""
    q = np.asarray(q, np.float64)
    return np.where(q > 0, 10.0 ** ((q * QA_STEP - QA_OFF) / 20.0), 0.0)


def deq_phase(q):
    """量化谱线相位码（0..255）→ 弧度（float64，2π/256 均匀网格）。"""
    return np.asarray(q, np.float64) * (2.0 * np.pi / 256.0)


def tonal_synth(f, A, ph, n, t0=0):
    """纯 numpy float64 谱线合成：固定 32 条一组顺序累加，保证与冻结实现逐位一致。"""
    f = np.asarray(f, np.float64)
    A = np.asarray(A, np.float64)
    ph = np.asarray(ph, np.float64)
    if f.ndim != 1 or A.ndim != 1 or ph.ndim != 1 or not (len(f) == len(A) == len(ph)):
        raise ValueError(f"tonal_synth 输入必须为等长一维数组：{f.shape}, {A.shape}, {ph.shape}")
    t0_f = _check_real_scalar(t0, "t0")
    t = (np.arange(n, dtype=np.float64) + t0_f) / SR
    y = np.zeros(n, dtype=np.float64)
    if len(f) == 0 or n == 0 or not np.any(A):
        return y
    for s in range(0, len(f), 32):
        y += (A[s:s + 32, None] * np.cos(2.0 * np.pi * f[s:s + 32, None] * t[None, :] + ph[s:s + 32, None])).sum(0)
    return y


def fq_apply(x, g):
    """细频率静态雕刻（1110 点非均匀频率网格 FQ_FREQS，步长 0.5 dB，反射延拓防边界振铃）。"""
    x = np.asarray(x, np.float64)
    gf = _check_fq_gain(g, "fq_g")
    if len(x) == 0:
        return x.copy()
    P = min(16384, max(0, len(x) - 1))
    xp = np.pad(x, (P, P), mode="reflect")
    X = np.fft.rfft(xp)
    fr = np.fft.rfftfreq(len(xp), 1.0 / SR)
    gdb = np.interp(fr, FQ_FREQS, gf * FQ_STEP)
    return np.fft.irfft(X * 10.0 ** (gdb / 20.0), len(xp))[P:P + len(x)]


# ---------------- am 周期调幅（宽带与调性噪声层） ----------------
AM_EDGES = (150.0, 600.0, 2000.0, 6000.0)
AM_NB = len(AM_EDGES) + 1
AM_XW = 1.15       # 交叉区 e/1.15–e·1.15，cos² 过渡（对数频率）；各带掩码和恒为 1


def am_masks(freqs):
    lf = np.log(np.maximum(freqs, 1e-3))
    lp = []
    for e in AM_EDGES:
        a, b = np.log(e / AM_XW), np.log(e * AM_XW)
        u = np.clip((lf - a) / (b - a), 0, 1)
        lp.append(np.cos(0.5 * np.pi * u) ** 2)
    lp = [np.zeros_like(freqs)] + lp + [np.ones_like(freqs)]
    return [lp[i + 1] - lp[i] for i in range(AM_NB)]


def _am_split(x, P=16384):
    """反射延拓后频域分带；返回 AM_NB 个与 x 等长的带信号（和 = x，到舍入）。"""
    x = np.asarray(x, np.float64)
    P = min(P, len(x) - 1)
    xp = np.pad(x, (P, P), mode="reflect")
    X = np.fft.rfft(xp)
    fr = np.fft.rfftfreq(len(xp), 1 / SR)
    return [np.fft.irfft(X * m, len(xp))[P:P + len(x)] for m in am_masks(fr)]


def am_unpack(am):
    """am（float32 一维）= [fm, H, 然后 AM_NB 带 × H 个谐波 × (p, q)] → (fm, H, 复系数 A[AM_NB, H])。"""
    am = np.asarray(am, np.float64)
    if am.ndim != 1 or len(am) < 2:
        raise ValueError("am 参数长度不足")
    fm, harmonics = map(float, am[:2])
    if not math.isfinite(harmonics) or harmonics < 0 or not harmonics.is_integer():
        raise ValueError(f"am 的 H 必须为非负整数：{harmonics!r}")
    H = int(harmonics)
    if not math.isfinite(fm) or fm <= 0 or len(am) != 2 + AM_NB * H * 2:
        raise ValueError(f"am 参数非法：fm={fm!r}, H={H!r}")
    c = am[2:].reshape(AM_NB, H, 2)
    return fm, H, c[..., 0] + 1j * c[..., 1]


def am_pack(fm, A):
    A = np.asarray(A)
    return np.concatenate([[fm, A.shape[1]], np.stack([A.real, A.imag], -1).ravel()]).astype(np.float32)


def am_gains(am, n, t0=0):
    """返回 [AM_NB, n] 增益；g_b(t) = c_b·max(0, 1 + Σ_h Re(A_bh e^{j2π h fm t}))，c_b 让一个周期内 g² 均值 = 1。t = (t0 + arange(n)) / SR。"""
    fm, H, A = am_unpack(am)
    t0 = _check_int_scalar(t0, "am_t0")
    h = np.arange(1, H + 1)
    tp = np.arange(4096) / 4096 / fm
    t = (t0 + np.arange(n)) / SR
    G = np.empty((AM_NB, n))
    for b in range(AM_NB):
        raw = lambda tt: np.maximum(0.0, 1.0 + (np.exp(2j * np.pi * fm * np.outer(h, tt)) * A[b][:, None]).real.sum(0))
        p = float(np.mean(raw(tp) ** 2))
        if not math.isfinite(p) or p <= 0:
            raise ValueError(f"am 第 {b} 频带单周期均方功率非法：{p!r}")
        c = 1.0 / np.sqrt(p)
        G[b] = c * raw(t)
    return G


def am_apply(x, am, t0=0):
    if x is None:
        return None
    G = am_gains(am, len(x), t0)
    return sum(g * xb for g, xb in zip(G, _am_split(x)))


# ---------------- 单层回放（fitlib.npz_render 等价） ----------------

def _apply_activity_gate(x, ga, gb, sr):
    """对单声道信号施加与单层 gate_a/gate_b 一致的活动区门控及淡入淡出（返回 float64 新数组）。"""
    out = np.array(x, dtype=np.float64, copy=True)
    n = len(out)
    fi = min(int(0.002 * sr), max(1, ga))
    fo = min(int(0.010 * sr), max(1, n - gb))
    if ga > 0:
        out[:ga] = 0.0
        out[ga:ga + fi] *= np.linspace(0, 1, fi)
    if gb < n:
        out[gb - fo:gb] *= np.linspace(1, 0, fo)
        out[gb:] = 0.0
    return out


def _render_base(z, shape=True):
    """单层资产 dict → (M, S|None) float32。中间量 float64；支持模态、调性谱线、细频率雕刻、点击层、门控、侧声道、峰整形。"""
    sr, n = int(z["sr"]), int(z["n"])
    nfft, hop = int(z["nfft"]), int(z["hop"])
    if "ton_f" in z:
        _validate_tonal(z, sr)
    t = np.arange(n) / sr
    y = np.zeros(n, dtype=np.float64)
    if int(z["use_modal"]):
        f = z["mod_f"].astype(np.float64)
        al = z["mod_alpha"].astype(np.float64)
        A = z["mod_A"].astype(np.float64)
        ph = z["mod_phi"].astype(np.float64)
        tau = z["mod_tau"].astype(np.float64) if "mod_tau" in z else np.zeros_like(f)
        t0 = float(z["mod_t0"]) if "mod_t0" in z else 0.0
        tm = np.maximum(t[None, :] - t0 - tau[:, None], 0.0)
        gate = (t[None, :] >= (t0 + tau[:, None])).astype(np.float64)
        mod = (A[:, None] * np.exp(-al[:, None] * tm)
               * np.cos(2 * np.pi * f[:, None] * tm + ph[:, None]) * gate).sum(0)
        y += mod
    ton_m = None
    if "ton_f" in z:
        ton_m = tonal_synth(z["ton_f"], deq_amp(z["ton_qa"]), deq_phase(z["ton_qp"]), n)
        if "ton_dc" in z:
            ton_m = ton_m + float(z["ton_dc"])
        y = y + ton_m
    mask = band_masks(sr, nfft, int(z["nb"]))
    win = np.hanning(nfft)
    n_frames = 1 + n // hop

    def env(G):
        G = G.astype(np.float64)
        nodes = G.shape[1]
        pos = np.linspace(0, nodes - 1, n_frames)
        out = np.empty((G.shape[0], n_frames))
        for b in range(G.shape[0]):
            out[b] = np.interp(pos, np.arange(nodes), G[b])
        return np.exp(out)

    exc = json.loads(str(z["exc"]))
    env_group = z["env_group"].tolist()
    A_all = z["noise_A_all"].astype(np.float64)
    mask_fine = band_masks(sr, nfft, NB_FINE)
    Gg = mask.T @ env(z["noise_Gg"])
    Gs = mask.T @ env(z["noise_Gs"]) if "noise_Gs" in z else None
    Y = 0
    for i, spec in enumerate(exc):
        N = _stft(make_excitation(spec, n, z["seed"]), nfft, hop, win)
        G = Gg if env_group[i] == 0 else Gs
        Afine = A_all[i] @ mask_fine
        gain = Afine[:, None] * G
        nf = min(N.shape[1], gain.shape[1])
        Y = Y + N[:, :nf] * gain[:, :nf]
    if "noise_EQ" in z:
        EQ = z["noise_EQ"].astype(np.float64)
        Y = Y * EQ[:, None]
    yn = _istft(Y, n, nfft, hop, win)
    if "fq_gm" in z:
        yn = fq_apply(yn, z["fq_gm"])
    y += yn
    if "clk_dpos" in z:
        pos = np.cumsum(z["clk_dpos"].astype(np.int64))
        amp = z["clk_amp"].astype(np.float64)
        grp = z["clk_grp"].astype(np.int64)
        ker = z["clk_ker"].astype(np.float64)
        ck = np.zeros(n)
        for b in range(ker.shape[0]):
            sb = np.zeros(n)
            np.add.at(sb, pos[grp == b], amp[grp == b])
            nn = 1 << int(np.ceil(np.log2(n + ker.shape[1])))
            ck += np.fft.irfft(np.fft.rfft(sb, nn) * np.fft.rfft(ker[b], nn), nn)[:n]
        y += np.fft.irfft(np.fft.rfft(ck) * _bw_mask(n, float(z["clk_fc"])), n)
    has_gate = "gate_a" in z
    ton_m_gated = ton_m
    if has_gate:
        ga, gb = int(z["gate_a"]), int(z["gate_b"])
        y = _apply_activity_gate(y, ga, gb, sr)
        if ton_m is not None:
            ton_m_gated = _apply_activity_gate(ton_m, ga, gb, sr)
    side = None
    if "side_c" in z:
        if ton_m is not None and "ton_sqa" in z:
            side = side_render2(y - ton_m_gated, z)
            if "fq_gs" in z:
                side = fq_apply(side, z["fq_gs"])
            if has_gate:
                ton_s = tonal_synth(z["ton_f"], deq_amp(z["ton_sqa"]), deq_phase(z["ton_sqp"]), n)
                if "ton_sdc" in z:
                    ton_s = ton_s + float(z["ton_sdc"])
                side = side + _apply_activity_gate(ton_s, ga, gb, sr)
            else:
                side = side + tonal_synth(z["ton_f"], deq_amp(z["ton_sqa"]), deq_phase(z["ton_sqp"]), n)
                if "ton_sdc" in z:
                    side = side + float(z["ton_sdc"])
        else:
            side = side_render2(y, z)
            if "fq_gs" in z:
                side = fq_apply(side, z["fq_gs"])
    elif "side_A" in z:
        gain_side = z["side_A"].astype(np.float64) @ mask
        N2 = _stft(make_excitation({"kind": "white"}, n, z["seed"], offset=99), nfft, hop, win)
        Y2 = N2 * gain_side[:, None]
        s = _istft(Y2, n, nfft, hop, win)
        side_rms = float(z["side_rms"]) if "side_rms" in z else 0.02
        s = s * (side_rms / (np.sqrt(np.mean(s ** 2)) + 1e-9))
        env_m = np.abs(y)
        k = int(0.01 * sr)
        env_m = np.convolve(env_m, np.ones(k) / k, mode="same") + 1e-6
        side = s * (env_m / (np.mean(env_m) + 1e-9))
    if shape and "shape_gamma" in z:
        if "ton_f" in z:
            use_tonal_shape = _check_flag_scalar(z["shape_tonal"], "shape_tonal") if "shape_tonal" in z else False
            stages = "t" if use_tonal_shape else "acecece"
            y, side = shape_apply(y, side, z, stages=stages)
        else:
            y, side = shape_apply(y, side, z)
    return y.astype(np.float32), (side.astype(np.float32) if side is not None else None)


def _check_seed(seed):
    """种子契约，在转换或偏移之前校验：整数标量（Python/numpy 整数或 0 维整数数组），取值 [0, 2^31-1]；偏移量另算，不占这个范围。"""
    if isinstance(seed, (np.ndarray, np.generic)) and seed.ndim == 0 and seed.dtype.kind in "iu":
        seed = seed.item()
    if isinstance(seed, bool) or not isinstance(seed, int):
        raise ValueError(f"seed 必须为整数：{seed!r}")
    s = int(seed)
    if s < 0 or s > 0x7FFFFFFF:
        raise ValueError(f"seed 超出非负 int32 范围 [0, 2^31-1]：{s}")
    return s


def render_layer(z, seed=None, shape=True):
    """单层资产 dict（或 NpzFile）→ (M, S|None) float32；seed 覆盖噪声种子。
    宽带带 am：未整形回放 → am 调幅（M 与 S）→ 整形链 acecece。
    调性（ton_f）无 am：谱线 M + 模态 + 可选 fq_gm 噪声 → 侧声道 + 谱线 S → shape_tonal 时 stages='t' 否则 acecece。
    调性（ton_f）带 am：纯噪声底 → 先 am_apply(am_t0) 再 fq_gm → 叠加 t0=0 谱线 M → 侧声道继承 am + fq_gs + 谱线 S → swell_conv。"""
    z = {k: np.asarray(v) for k, v in dict(z).items()}
    if seed is not None:
        z["seed"] = np.int32(_check_seed(seed))
    if "ton_f" in z:
        sr = int(z["sr"])
        _validate_tonal(z, sr)
        if "am" in z:
            am = z["am"]
            t0 = _check_int_scalar(z["am_t0"], "am_t0") if "am_t0" in z else 0
            drop = {
                "am", "am_t0", "fq_gm", "fq_gs", "side_c", "side_r", "side_A",
                "mod_f", "mod_alpha", "mod_A", "mod_phi", "mod_tau", "mod_t0",
            }
            zn = {k: v for k, v in z.items() if k not in drop}
            zn["use_modal"] = np.int32(0)
            for k in ("ton_qa", "ton_sqa", "ton_dc", "ton_sdc"):
                if k in zn:
                    zn[k] = np.zeros_like(zn[k])
            yn0, _ = _render_base(zn, shape=False)
            yn = am_apply(yn0.astype(np.float64), am, t0)
            if "fq_gm" in z:
                yn = fq_apply(yn, z["fq_gm"])
            n = len(yn)
            LM = tonal_synth(z["ton_f"], deq_amp(z["ton_qa"]), deq_phase(z["ton_qp"]), n)
            if "ton_dc" in z:
                LM = LM + float(z["ton_dc"])
            y = yn + LM
            side = None
            if "side_c" in z:
                side = side_render2(yn, z)
                if "fq_gs" in z:
                    side = fq_apply(side, z["fq_gs"])
                if "ton_sqa" in z:
                    side = side + tonal_synth(z["ton_f"], deq_amp(z["ton_sqa"]), deq_phase(z["ton_sqp"]), n)
                    if "ton_sdc" in z:
                        side = side + float(z["ton_sdc"])
            if shape and "shape_gamma" in z:
                crest_db = _check_crest_db(z["shape_crest_db"], "shape_crest_db")
                y, side = swell_conv(y, side, crest_db, passes=8, tol_db=0.05)
            return y.astype(np.float32), (side.astype(np.float32) if side is not None else None)
        return _render_base(z, shape=shape)
    if "am" in z:
        am = z.pop("am")
        t0 = _check_int_scalar(z.pop("am_t0"), "am_t0") if "am_t0" in z else 0
        y, side = _render_base(z, shape=False)
        y = am_apply(y.astype(np.float64), am, t0)
        side = None if side is None else am_apply(side.astype(np.float64), am, t0)
        if shape and "shape_gamma" in z:
            y, side = shape_apply(y, side, z, stages="acecece")
        return y.astype(np.float32), (side.astype(np.float32) if side is not None else None)
    return _render_base(z, shape=shape)


# ---------------- C 类两层合成（纹理去周期铺满 + 事件层 + 前景原子层） ----------------
TILE_Q = SR // 200   # c_tile_o 的单位：5 ms
EDGE = int(0.015 * SR)
GAP = int(0.03 * SR)


def tile(tex, n, k=int(0.25 * SR)):
    """纹理 loop：250 ms 线性交叉淡化，铺满 n 点。"""
    if len(tex) <= k:
        raise ValueError(f"tile 纹理长度 {len(tex)} 必须大于交叉淡化窗长 {k}")
    out = np.zeros(n + k)
    wsum = np.zeros_like(out)
    pos = 0
    ramp = np.linspace(0, 1, k)
    while pos < n:
        L = min(len(tex), len(out) - pos)
        w = np.ones(L)
        kk = min(k, L // 2)
        w[:kk] = ramp[:kk]
        w[-kk:] = ramp[::-1][:kk]
        out[pos: pos + L] += tex[:L] * w
        wsum[pos: pos + L] += w
        pos += len(tex) - k
    return (out / np.maximum(wsum, 1e-9))[:n]


def tile_lengths(n, seed, hmin=2.2, hmax=3.4):
    """c_tilev=5 的段长序列：只用 PCG64(seed+0x7115) 取段长，编码端与回放共用。"""
    rng = np.random.default_rng(_check_seed(seed) + 0x7115)
    hs = []
    pos = 0
    while pos < n:
        h = int(rng.uniform(hmin, hmax) * SR)
        hs.append(h)
        pos += h
    return hs


def tile2(tex, n, seed, k=int(0.25 * SR), hmin=2.2, hmax=3.4, gap_min=0.6, events=None, fg=None, tol=0.3, fixed=None, plan_seed=None):
    """去周期铺满：loop 首尾 k 点等功率交叉成环；每段从环上取 h∈[hmin,hmax] s（环状取模），段间 k 点等功率重叠；
    相邻段重叠区在环上相距 ≥gap_min s。fixed（c_tilev=5）时段长只随包内种子、起点取编码端拟合的 c_tile_o；
    events 给定时事件窗内候选起点按 2–12 kHz 局部能量最小选；fg 给定时避开拆/造前景节律串的起点。确定性：PCG64(seed)。"""
    seed = _check_seed(seed)
    L = len(tex)
    if L <= k:
        raise ValueError(f"tile2 纹理长度 {L} 必须大于交叉淡化窗长 {k}")
    Lc = L - k
    w = np.linspace(0, 1, k)
    cyc = tex[:Lc].astype(np.float64).copy()
    cyc[:k] = np.sqrt(w) * tex[:k] + np.sqrt(1 - w) * tex[Lc:Lc + k]
    rng = np.random.default_rng(seed + 0x7115)
    out = np.zeros(n + int(hmax * SR) + 2 * k)
    u = np.linspace(0, 1, k)
    fi = np.sin(0.5 * np.pi * u)
    fo = np.cos(0.5 * np.pi * u)
    pos = 0
    prev_end = None
    plan = []
    if fixed is not None:
        hs = tile_lengths(n, seed if plan_seed is None else plan_seed, hmin, hmax)
        if len(fixed) < len(hs):
            raise ValueError(f"c_tile_o 长度 {len(fixed)} 小于所需段数 {len(hs)}")
        for h, o in zip(hs, fixed):
            plan.append((pos, h, int(o) * TILE_Q))
            pos += h
    while pos < n:
        h = int(rng.uniform(hmin, hmax) * SR)
        for _ in range(64):
            o = int(rng.integers(0, Lc))
            if prev_end is None or min((o - prev_end) % Lc, (prev_end - o) % Lc) >= gap_min * SR:
                break
        plan.append((pos, h, o))
        prev_end = (o + h) % Lc
        pos += h
    if events is not None:
        offsets, lengths = events
        probes = np.concatenate([np.arange(a + SR // 100, a + length, SR // 50) for a, length in zip(offsets, lengths)]) if len(offsets) else np.array([], dtype=int)
        power = band_pass(cyc, 2000, 12000) ** 2
        from scipy.ndimage import uniform_filter1d
        energy = uniform_filter1d(power, SR // 10, mode='wrap')
        phase_rng = np.random.default_rng(seed + 0x7117)
    if fg is not None:
        # 节律保护：纹理起音落在前景节律串内、且不在前景起音 30 ms 内的为「受保护格」（5 ms 格），候选起点按落入数比较
        st = SR // 200
        ng = (len(out) // st) + 2
        prot = []
        ring = []
        r3 = onsets(np.tile(cyc, 3))
        for lo, hi in ON_BANDS[1:]:
            b = f"{lo}-{hi}"
            ft = onsets(fg)[b][1]
            m = np.zeros(ng, bool)
            for a, e, _, _ in seqs(ft):
                m[int((a - 0.1) * 200): int((e + 0.1) * 200) + 1] = True
            for t_ in ft:
                m[max(0, int(round(t_ * 200)) - 6): int(round(t_ * 200)) + 7] = False
            tt = r3[b][1] * SR
            tt = tt[(tt >= Lc) & (tt < 2 * Lc)].astype(np.int64) - Lc
            prot.append(m)
            ring.append(tt)

        def hits(o, pos, h):
            c = 0
            for m, tt in zip(prot, ring):
                rel = (tt - o) % Lc
                rel = rel[rel < h]
                c += int(m[(pos + rel) // st].sum())
            return c
        slot_rng = np.random.default_rng(seed + 0x7118)
    prev_end = None
    for i, (pos, h, o) in enumerate(plan):
        if events is not None:
            t = probes[(probes >= pos) & (probes < pos + h + k)] - pos
            if len(t):
                alts = np.r_[o, phase_rng.integers(0, Lc, 64)]
                for edge in (prev_end, (plan[i + 1][2] - h) % Lc if i + 1 < len(plan) else None):
                    if edge is not None:
                        alts = alts[np.minimum((alts - edge) % Lc, (edge - alts) % Lc) >= gap_min * SR]
                if len(alts):
                    en = energy[(alts[:, None] + t) % Lc].mean(axis=1)
                    if fg is not None:
                        ok = np.flatnonzero(en <= en.min() * 10 ** (tol / 10))
                        hh = np.array([hits(int(alts[j]), pos, h) for j in ok])
                        keys = (en[ok], hh) if fixed is None else (en[ok], alts[ok] != o, hh)   # v5：拟合起点在容差内且节律不更差时保留
                        j = ok[np.lexsort(keys)[0]]
                        o = int(alts[j])
                    else:
                        o = int(alts[np.argmin(en)])
        if fg is not None and not (events is not None and len(t)) and hits(o, pos, h):
            # 非事件段：基础起点会拆/造节律串时，在独立随机流的备选里选严格更少的
            alts = slot_rng.integers(0, Lc, 32)
            for edge in (prev_end, (plan[i + 1][2] - h) % Lc if i + 1 < len(plan) else None):
                if edge is not None:
                    alts = alts[np.minimum((alts - edge) % Lc, (edge - alts) % Lc) >= gap_min * SR]
            if len(alts):
                hh = np.array([hits(int(a), pos, h) for a in alts])
                j = int(np.argmin(hh))
                if hh[j] < hits(o, pos, h):
                    o = int(alts[j])
        seg = cyc[(o + np.arange(h + k)) % Lc].copy()
        if pos > 0:
            seg[:k] *= fi
        seg[h:] *= fo
        out[pos: pos + h + k] += seg
        prev_end = (o + h) % Lc
    return out[:n]


def edge_win(L, k=EDGE):
    w = np.ones(L)
    k = min(k, L // 2)
    r = np.sin(0.5 * np.pi * np.linspace(0, 1, k))
    w[:k] = r
    w[L - k:] = r[::-1]
    return w


def glide_layer(g, n, seed, ref_rms):
    """统计式「7→3 kHz 大下滑音」层。g=float32[9]：速率/s、f0 中位 Hz、f0 σ(ln)、降幅中位 oct、降幅 σ(ln)、时长中位 s、时长 σ(ln)、电平 dB、电平 σ dB。
    泊松到达；f(t)=f_end·2^(drop·(1-u)^1.4)；幅度 sin 爬升 + cos 回落；叠 -12 dB 二次谐波（f*2<10 kHz 才加）。PCG64(seed+0x61C)。"""
    rate, f0m, f0s, dm, ds, tm, ts, lv, lsg = [float(v) for v in g]
    rng = np.random.default_rng(_check_seed(seed) + 0x61C)
    out = np.zeros(n + SR)
    t = 0.0
    while True:
        t += rng.exponential(1 / rate)
        if t * SR >= n:
            break
        f0 = float(np.clip(f0m * np.exp(f0s * rng.standard_normal()), 3500, 10500))
        drop = float(np.clip(dm * np.exp(ds * rng.standard_normal()), 0.6, 3.0))
        dur = float(np.clip(tm * np.exp(ts * rng.standard_normal()), 0.04, 0.4))
        A = ref_rms * 10 ** ((lv + lsg * rng.standard_normal()) / 20)
        L = int(dur * SR)
        u = np.arange(L) / L
        f = f0 * 2 ** (-drop * (1 - (1 - u) ** 1.4))
        ph = 2 * np.pi * np.cumsum(f) / SR
        ph += rng.uniform(0, 2 * np.pi)
        env = np.sin(0.5 * np.pi * np.minimum(u / 0.6, 1)) ** 1.5 * np.where(u > 0.75, np.cos(0.5 * np.pi * (u - 0.75) / 0.25) ** 2, 1.0)
        no = min(480, L // 4)
        env[:no] *= np.linspace(0, 1, no)
        y = np.sin(ph) + 0.25 * (f * 2 < 10000) * np.sin(2 * ph + rng.uniform(0, 2 * np.pi))
        a = int(t * SR)
        out[a:a + L] += A * env * y
    return out[:n]


def compose_layers(zt, ze, n, seed=None, fg=None):
    """纹理铺满 + 事件片 → (tex_solo, evt_mix, mix)。事件片按原位置放回；纹理在事件窗内按 sqrt(1-w²) 让位（c_duck）。均未 EQ / 未整形。"""
    tm, _ = render_layer(zt, seed=seed, shape=False)
    tm = tm.astype(np.float64)
    em, _ = render_layer(ze, seed=seed, shape=False)
    em = em.astype(np.float64)
    version = int(zt.get("c_tilev", 0))
    windows = (zt["ev_off"], zt["ev_len"]) if version in (3, 4, 5) else None
    fixed = zt["c_tile_o"] if version == 5 else None
    fg_use = (fg if fg is not None else fg_layer(zt, n, seed)) if version in (4, 5) else None
    texture_seed = zt["seed"] if seed is None else seed
    plan_seed = _check_seed(zt["seed"]) if version == 5 else None  # 固定段长只认包内计划种子
    tex = tile2(tm, n, texture_seed, events=windows, fg=fg_use, fixed=fixed,
                plan_seed=plan_seed) if version in (2, 3, 4, 5) else tile(tm, n)
    if "c_gl" in zt:
        tex = tex + glide_layer(zt["c_gl"], n, texture_seed, float(np.std(tex)))
    off, ln, cpos = zt["ev_off"].astype(np.int64), zt["ev_len"].astype(np.int64), zt["ev_cpos"].astype(np.int64)
    ev = np.zeros(n)
    duck = np.ones(n)
    for a, L, c in zip(off, ln, cpos):
        L = int(min(L, n - a))
        w = edge_win(L)
        ev[a:a + L] += em[c:c + L] * (w if int(zt.get("c_evwin", 0)) else 1.0)
        if int(zt.get("c_duck", 1)):
            duck[a:a + L] = np.minimum(duck[a:a + L], np.sqrt(np.maximum(1 - w ** 2, 0.0)))
    return tex, ev, tex * duck + ev


def evt_solo(zt, ze, n, seed=None):
    """事件层 solo：关掉 noise_A_all（含 mod_A 时一并关），只剩点击/模态事件，按原位置放回、不带让位。"""
    zz = dict(ze)
    for k in (("noise_A_all", "mod_A") if "mod_A" in zz else ("noise_A_all",)):
        if k in zz:
            zz[k] = np.zeros_like(zz[k])
    em, _ = render_layer(zz, seed=seed, shape=False)
    em = em.astype(np.float64)
    off, ln, cpos = zt["ev_off"].astype(np.int64), zt["ev_len"].astype(np.int64), zt["ev_cpos"].astype(np.int64)
    ev = np.zeros(n)
    for a, L, c in zip(off, ln, cpos):
        L = int(min(L, n - a))
        ev[a:a + L] += em[c:c + L]
    return ev


# ---------------- 静态 1/12 倍频程 EQ ----------------
_CEN = []
_k = 0
while 20.0 * 2 ** (_k / 12) <= 20000:
    _CEN.append(20.0 * 2 ** (_k / 12))
    _k += 1
EQ_CEN = np.array(_CEN)[np.array(_CEN) >= 50.0]     # 静态 EQ 的中心频率网格（与验收同），<50 Hz 不修
EQ_Q = 0.25                                        # EQ 量化步长 dB（int8，±31 dB）


def nfast(n):
    """≥n 的 5-光滑数，避免大素数长度 FFT 变慢。"""
    m = n
    while True:
        k = m
        for p in (2, 3, 5):
            while k % p == 0:
                k //= p
        if k == 1:
            return m
        m += 1


def eq_gain(n, q):
    """q: int8（EQ_CEN 处，单位 EQ_Q dB）→ 整段 rfft 的幅度增益（频率轴 log 插值，两端保持）。"""
    N = nfast(n)
    fr = np.fft.rfftfreq(N, 1 / SR)
    return N, 10 ** (np.interp(np.log(np.maximum(fr, 1.0)), np.log(EQ_CEN), q.astype(np.float64) * EQ_Q) / 20)


def eq_apply(x, q):
    if q is None or not np.any(q):
        return x
    n = len(x)
    N, g = eq_gain(n, q)
    return np.fft.irfft(np.fft.rfft(x, N) * g, N)[:n]


# ---------------- 峰数 / 对比度 / 峭度校准（C 类整形扩展） ----------------

def count_mult(m, s, mult, target_per_s, w=96, margin=0.03):
    """_sh_count 的参数化版本：把「1 ms 包络局部极大 > mult×RMS」个数校准到 target_per_s（个/秒），用于 d5(mult=5)。"""
    k = 48
    ker = np.ones(k) / k
    target = int(round(target_per_s * len(m) / SR))
    hw = np.hanning(w)
    for _ in range(8):
        e = np.sqrt(np.convolve(m ** 2, ker, mode="same"))
        r = np.sqrt(np.mean(m ** 2))
        T = mult * r
        pk = np.where((e[1:-1] > e[:-2]) & (e[1:-1] >= e[2:]))[0] + 1
        h = e[pk]
        above = h > T
        na = int(above.sum())
        if na == target:
            break
        if na > target:
            idx = pk[above][np.argsort(h[above])[: na - target]]
            goal = T * (1 - margin)
        else:
            idx = pk[~above][np.argsort(-h[~above])[: target - na]]
            goal = T * (1 + margin)
        g = np.ones(len(m))
        for i in idx:
            f = min(max(goal / max(e[i], 1e-12), 0.25), 4.0)
            lo, hi = max(0, i - w // 2), min(len(m), i + w // 2)
            seg = 1.0 + (f - 1.0) * hw[(lo - i + w // 2):(hi - i + w // 2)]
            g[lo:hi] = np.minimum(g[lo:hi], seg) if f < 1 else np.maximum(g[lo:hi], seg)
        m = m * g
        s = None if s is None else s * g
    return m, s


def _band_bumps(yb, ms):
    """返回 (ds, med, st, 峰下标)：ms 级包络降采样序列、100ms 局部中位数、步长、局部极大下标。"""
    from numpy.lib.stride_tricks import sliding_window_view
    e = _env_ms(yb, ms)
    st = max(1, int(ms / 1000 * SR / 2))
    ds = e[::st]
    kk = max(3, (int(0.1 * SR) // st) | 1)
    pad = np.pad(ds, (kk // 2, kk // 2), mode="edge")
    med = np.median(sliding_window_view(pad, kk), axis=1) + 1e-12
    pk = np.where((ds[1:-1] > ds[:-2]) & (ds[1:-1] >= ds[2:]))[0] + 1
    return ds, med, st, pk


def count_band(yb, ms, target, up=2.2, down=1.8, iters=6, fmax=3.0, gmax=4.0):
    """带内凸起数（峰 > 2×局部中位数）校准到 target 个：多了压最弱的到 down×中位数，少了抬最强次级峰到 up×中位数。
    返回 (校准后的带内信号, 时域增益)。增益窗 = 平顶 + 余弦边；单次 ≤ fmax，累计限 [1/gmax, gmax]。"""
    k = max(2, int(SR * ms / 1000))
    w = 4 * k + 1
    hw = np.ones(w)
    r = np.sin(0.5 * np.pi * np.linspace(0, 1, k)) ** 2
    hw[:k] = r
    hw[-k:] = r[::-1]
    g_tot = np.ones(len(yb))
    for _ in range(iters):
        ds, med, st, pk = _band_bumps(yb, ms)
        ab = ds[pk] > 2.0 * med[pk]
        na = int(ab.sum())
        if na == target:
            break
        if na > target:
            rt = ds[pk] / med[pk]
            sel = pk[ab][np.argsort(rt[ab])[: na - target]]
            goal = down
        else:
            rt = ds[pk] / med[pk]
            sel = pk[~ab][np.argsort(-rt[~ab])[: target - na]]
            goal = up
        g = np.ones(len(yb))
        for i in sel:
            f = float(np.clip(goal * med[i] / max(ds[i], 1e-12), 1 / fmax, fmax))
            c = i * st
            lo, hi = max(0, c - w // 2), min(len(yb), c + w // 2 + 1)
            seg = 1.0 + (f - 1.0) * hw[(lo - c + w // 2):(hi - c + w // 2)]
            g[lo:hi] = np.minimum(g[lo:hi], seg) if f < 1 else np.maximum(g[lo:hi], seg)
        g2 = np.clip(g_tot * g, 1 / gmax, gmax)
        yb = yb * (g2 / g_tot)
        g_tot = g2
    return yb, g_tot


def contrast_band(yb, ms, o50, o90, fmax=3.0, gmax=4.0):
    """带内凸起对比度（峰/局部中位数，dB）的 p50、p90 映射到原声值：锚点 (6.02→6.02, s50→o50, s90→o90)，p90 以上整体平移。返回 (信号, 增益)。"""
    k = max(2, int(SR * ms / 1000))
    w = 4 * k + 1
    hw = np.ones(w)
    r = np.sin(0.5 * np.pi * np.linspace(0, 1, k)) ** 2
    hw[:k] = r
    hw[-k:] = r[::-1]
    ds, med, st, pk = _band_bumps(yb, ms)
    ab = ds[pk] > 2.0 * med[pk]
    idx = pk[ab]
    if len(idx) < 20 or o50 <= 6.02:
        return yb, np.ones(len(yb))
    rd = 20 * np.log10(ds[idx] / med[idx])
    s50, s90 = np.percentile(rd, 50), np.percentile(rd, 90)
    if s50 <= 6.03 or s90 <= s50 + 0.05:
        return yb, np.ones(len(yb))
    new = np.where(rd <= s50, np.interp(rd, [6.02, s50], [6.02, o50]),
                   np.where(rd <= s90, np.interp(rd, [s50, s90], [o50, o90]), rd + (o90 - s90)))
    g = np.ones(len(yb))
    for i, d in zip(idx, new - rd):
        f = float(np.clip(10 ** (d / 20), 1 / fmax, fmax))
        c = i * st
        lo, hi = max(0, c - w // 2), min(len(yb), c + w // 2 + 1)
        seg = 1.0 + (f - 1.0) * hw[(lo - c + w // 2):(hi - c + w // 2)]
        g[lo:hi] = np.minimum(g[lo:hi], seg) if f < 1 else np.maximum(g[lo:hi], seg)
    g = np.clip(g, 1 / gmax, gmax)
    return yb * g, g


def band_count_stage(m, s, bd, bq=None):
    """各事件频段（EV_BANDS，互不重叠）内：凸起数校准到 bd[k]（个/秒，<0 跳过）→ 对比度 p50/p90 映射到 bq[k]（可选）→ 再校一次个数；S 取同一时域增益。"""
    n = len(m)
    for k, (lo, hi, ms) in enumerate(EV_BANDS):
        if bd[k] < 0:
            continue
        yb = band_pass(m, lo, hi)
        tgt = int(round(float(bd[k]) * n / SR))
        y1, g1 = count_band(yb, ms, tgt)
        gt = g1
        if bq is not None:
            y2, g2 = contrast_band(y1, ms, float(bq[k][0]), float(bq[k][1]))
            y3, g3 = count_band(y2, ms, tgt, iters=3)
            y1, gt = y3, g1 * g2 * g3
        if not np.array_equal(y1, yb):
            m = m - yb + y1
            if s is not None:
                sb = band_pass(s, lo, hi)
                s = s - sb + sb * gt
    return m, s


KB_EDGES = (100, 1000, 4000, 10000, 20000)


def _kurt(y):
    v = np.mean(y ** 2) + 1e-18
    return float(np.mean(y ** 4) / v ** 2 - 3.0)


def kurt_band(yb, ko, per_s=0.05, fmax=40.0, tol=0.35, cap=1.0, full=None, pmax=None):
    """带内超额峭度不足（log1p 误差 > tol）时，抬最强的 per_s 个/秒包络峰，二分找倍数使峭度 = ko。平顶窗同 count_band。返回 (信号, 增益)。"""
    n = len(yb)
    ks = _kurt(yb)
    if np.log1p(max(ko, 0)) - np.log1p(max(ks, 0)) <= tol:
        return yb, np.ones(n)
    e = _env_ms(yb, 1.0)
    pk = np.where((e[1:-1] > e[:-2]) & (e[1:-1] >= e[2:]))[0] + 1
    N = max(3, int(round(per_s * n / SR)))
    emax = float(e.max())
    k = 48
    w = 4 * k + 1
    hw = np.ones(w)
    r = np.sin(0.5 * np.pi * np.linspace(0, 1, k)) ** 2
    hw[:k] = r
    hw[-k:] = r[::-1]
    cand = pk[np.argsort(-e[pk])[:N * 40]]
    lims = {}
    for i in cand:
        lo, hi = max(0, i - w // 2), min(n, i + w // 2 + 1)
        lims[i] = 1e9 if full is None else 1.0 + (0.98 * pmax - float(np.abs(full[lo:hi]).max())) / max(float(np.abs(yb[lo:hi]).max()), 1e-12)
    top = [i for i in cand if lims[i] >= 1.5][:N]

    def app(f):
        g = np.ones(n)
        for i in top:
            ff = float(min(f, cap * emax / max(e[i], 1e-12), lims[i]))
            if ff <= 1.0:
                continue
            lo, hi = max(0, i - w // 2), min(n, i + w // 2 + 1)
            seg = 1.0 + (ff - 1.0) * hw[(lo - i + w // 2):(hi - i + w // 2)]
            g[lo:hi] = np.maximum(g[lo:hi], seg)
        return g
    lo_f, hi_f = 1.0, fmax
    for _ in range(14):
        mid = np.sqrt(lo_f * hi_f)
        y = yb * app(mid)
        if _kurt(y) < ko:
            lo_f = mid
        else:
            hi_f = mid
    g = app(hi_f)
    return yb * g, g


def kurt_stage(m, s, kt, cap=1.0, limit=False):
    """4 个峭度带（KB_EDGES）逐带校准；S 取同一增益。kt[k]<0 跳过。"""
    pm = float(np.abs(m).max())
    for k, (lo, hi) in enumerate(zip(KB_EDGES[:-1], KB_EDGES[1:])):
        if kt[k] < 0:
            continue
        yb = band_pass(m, lo, hi)
        y1, g = kurt_band(yb, float(kt[k]), cap=cap, full=(m if limit else None), pmax=pm)
        if g.max() > 1.0:
            m = m - yb + y1
            if s is not None:
                sb = band_pass(s, lo, hi)
                s = s - sb + sb * g
    return m, s


def shape_apply_c(m, s, z):
    """C 类整形链：acencne 基础上多一道 d5（5×RMS 尖峰数）→ acen5cne；shape_bd 在 a 后插 b，shape_kt 插 k，shape_kcap 把峭度校准挪到链尾（K）。"""
    stages = "acen5cne" if "shape_d5" in z else "acencne"
    if "shape_bd" in z:
        stages = stages[0] + "b" + stages[1:]
    if "shape_kt" in z:
        stages = stages[:2] + "k" + stages[2:] if "shape_bd" in z else stages[0] + "k" + stages[1:]
    if "shape_kcap" in z:
        stages = stages.replace("k", "") + "K"
    m = m.astype(np.float64)
    s = None if s is None else s.astype(np.float64)
    rms0 = float(np.sqrt(np.mean(m ** 2)))
    if rms0 <= 0:
        return m, s
    m0, s0 = m, s
    for ch in stages:
        if ch == "a":
            m, s = _sh_contrast(m, s, np.asarray(z["shape_gamma"], dtype=np.float64))
        elif ch == "e":
            m, s = _sh_eq(m0, m, s0, s)
        elif ch == "c":
            m, s = _sh_crest(m, s, float(z["shape_crest_db"]), rms0)
        elif ch == "n":
            m, s = _sh_count(m, s, float(z["shape_d3"]), rms0)
        elif ch == "5":
            m, s = count_mult(m, s, 5.0, float(z["shape_d5"]))
        elif ch == "k":
            m, s = kurt_stage(m, s, np.asarray(z["shape_kt"], dtype=np.float64))
        elif ch == "K":
            m, s = kurt_stage(m, s, np.asarray(z["shape_kt"], dtype=np.float64), cap=float(z["shape_kcap"]), limit=True)
        elif ch == "b":
            m, s = band_count_stage(m, s, np.asarray(z["shape_bd"], dtype=np.float64),
                                    np.asarray(z["shape_bq"], dtype=np.float64) if "shape_bq" in z else None)
    return m, s


# ---------------- 分频段慢包络（宏观动态）：c_env int8 差分 → STFT 域平滑增益 ----------------
ENV_BANDS = [(50, 250), (250, 1000), (1000, 2000), (2000, 4000), (4000, 8000), (8000, 12000), (12000, 16000), (16000, 20000)]
ENV_NFFT, ENV_HOP, ENV_H = 2048, 512, 1.0     # STFT 2048/512；节点间隔 1 s；1 dB 量化；增益限幅 ±ENV_CLIP dB
ENV_CLIP = 24.0
_ENV_F = np.fft.rfftfreq(ENV_NFFT, 1 / SR)


def _env_frames(x):
    """x → 逐帧 STFT（分块生成器 yield (起始帧, 复谱块)），帧 i 中心 = i*ENV_HOP（center=True 等价：两端各补 ENV_NFFT/2 反射）。"""
    xp = np.pad(x, (ENV_NFFT // 2, ENV_NFFT // 2), mode="reflect")
    w = np.hanning(ENV_NFFT + 1)[:-1]
    nf = 1 + len(x) // ENV_HOP
    for a in range(0, nf, 2048):
        b = min(nf, a + 2048)
        idx = (np.arange(a, b)[:, None] * ENV_HOP + np.arange(ENV_NFFT)[None, :])
        yield a, np.fft.rfft(xp[idx] * w, axis=1)


def _env_nodes(x):
    """x → (各频段节点能量 dB（nb×nn，减去各频段中位数）, nn)。节点 k 取 [k*H-H/2, k*H+H/2) 内帧的平均功率。"""
    nf = 1 + len(x) // ENV_HOP
    nn = int(np.ceil(len(x) / (ENV_H * SR))) + 1
    hf = ENV_H * SR / ENV_HOP
    P = np.zeros((nf, len(ENV_BANDS)))
    sel = [(_ENV_F >= a) & (_ENV_F < b) for a, b in ENV_BANDS]
    for a, X in _env_frames(x):
        pw = np.abs(X) ** 2
        for j, k in enumerate(sel):
            P[a:a + len(X), j] = pw[:, k].mean(1)
    k_of = np.minimum(np.floor(np.arange(nf) / hf + 0.5).astype(int), nn - 1)
    E = np.zeros((len(ENV_BANDS), nn))
    c = np.maximum(np.bincount(k_of, minlength=nn), 1)
    for j in range(len(ENV_BANDS)):
        E[j] = 10 * np.log10(np.bincount(k_of, P[:, j], minlength=nn) / c + 1e-14)
    return E - np.median(E, axis=1, keepdims=True), nn


def env_apply(x, cenv):
    """x 乘 STFT 域增益：g(node,band) = 目标(cenv) - 自身(x) 的节点 dB，时间线性插值、频率按各频段中心 log 插值，OLA 重建。"""
    tgt = np.cumsum(cenv.astype(np.int64), axis=1).astype(np.float64)
    own, nn = _env_nodes(x)
    if tgt.shape[1] != nn:
        raise ValueError("c_env 节点数与长度不符")
    g = np.clip(tgt - own, -ENV_CLIP, ENV_CLIP)
    nf = 1 + len(x) // ENV_HOP
    tn = np.arange(nn) * ENV_H * SR / ENV_HOP
    fi = np.arange(nf)
    G = np.stack([np.interp(fi, tn, g[j]) for j in range(len(ENV_BANDS))], axis=1)          # nf×nb
    cen = np.log([np.sqrt(a * b) for a, b in ENV_BANDS])
    lf = np.log(np.maximum(_ENV_F, 1.0))
    w = np.hanning(ENV_NFFT + 1)[:-1]
    out = np.zeros(len(x) + ENV_NFFT)
    wsum = np.zeros_like(out)
    for a, X in _env_frames(x):
        gb = np.stack([np.interp(lf, cen, G[a + i]) for i in range(len(X))])
        y = np.fft.irfft(X * 10 ** (gb / 20), ENV_NFFT, axis=1) * w
        for i in range(len(X)):
            s0 = (a + i) * ENV_HOP
            out[s0:s0 + ENV_NFFT] += y[i]
            wsum[s0:s0 + ENV_NFFT] += w ** 2
    return (out / np.maximum(wsum, 1e-9))[ENV_NFFT // 2: ENV_NFFT // 2 + len(x)]


# ---------------- 活动区间门控 ----------------

def gate_pack(runs):
    return np.array([v for r in runs for v in r], np.int32)


def gate_unpack(g):
    g = np.asarray(g)
    if g.ndim != 1 or len(g) % 2 != 0:
        raise ValueError(f"gate_unpack 长度必须为偶数一维数组，实际 shape={g.shape}")
    return [(int(g[i]), int(g[i + 1])) for i in range(0, len(g), 2)]


def gate_apply(y, runs, fi=int(0.002 * SR), fo=int(0.010 * SR)):
    """y 乘活动区间门控：区间外严格 0；每个区间入口淡入 fi、出口淡出 fo。"""
    n = len(y)
    g = np.zeros(n)
    for (a, b) in runs:
        a, b = max(0, a), min(n, b)
        L = b - a
        if L <= 0:
            continue
        w = np.ones(L)
        k1 = min(fi, L // 2)
        k2 = min(fo, L // 2)
        if a > 0 and k1 > 0:
            w[:k1] = np.linspace(0, 1, k1)
        if b < n and k2 > 0:
            w[L - k2:] = np.linspace(1, 0, k2)
        g[a:b] = w
    return y * g


# ---------------- 前景原子层 fg（鸟鸣模板/节律串/敲击原子，c8lib 同口径） ----------------
FG_NF, FG_HOP = 1024, 256
P_CT = 12                                   # 鸟鸣模板轮廓点数
KB_CEN = 100 * 2 ** (np.arange(22) / 3)     # 敲击原子 1/3 倍频程中心 100 Hz–12.7 kHz
ON_W, ON_PRE = 1920, 480                    # 起音锁定窗 40 ms（起音前 10 ms 开始），2048 点 Hann
KN3_PRE, KN3_W = 96, 96 + int(0.16 * SR)    # v3 逐带衰减敲击：起点前 2 ms、总长 162 ms
ACC_Q = 3.0                                 # 逐下力度量化步长 dB
EX_BITS = 6
JIT_BG = 14.5
JIT_GAIN = 1.0
_TCOL = 14 + 2 * P_CT                       # 模板表每行：c0, cd, cl, ct, cq×2, cs×8, cf×P_CT, ca×P_CT
ON_BANDS = [(50, 300), (300, 800), (800, 2000), (2000, 6000), (6000, 12000)]


def onsets(x, rise_db=8.0, min_gap=0.08):
    """分频段起音：10 ms RMS 包络（5 ms 步）比 0.5 s 局部中位数高 rise_db 的局部峰。返回每带 (每秒个数, 起音时刻)。"""
    from numpy.lib.stride_tricks import sliding_window_view
    out = {}
    st = int(0.005 * SR)
    for lo, hi in ON_BANDS:
        y = band_pass(x, lo, hi)
        e = np.sqrt(np.convolve(y ** 2, np.ones(480) / 480, mode="same"))[::st] + 1e-12
        ed = 20 * np.log10(e)
        kk = 101
        med = np.median(sliding_window_view(np.pad(ed, (kk // 2, kk // 2), mode="edge"), kk), axis=1)
        pk = np.where((ed[1:-1] > ed[:-2]) & (ed[1:-1] >= ed[2:]) & (ed[1:-1] - med[1:-1] > rise_db))[0] + 1
        keep = []
        for p in pk[np.argsort(-ed[pk])]:
            if all(abs(p - q) * st / SR >= min_gap for q in keep):
                keep.append(p)
        t = np.sort(np.array(keep)) * st / SR
        out[f"{lo}-{hi}"] = (len(t) / (len(x) / SR), t)
    return out


def seqs(t, lo=0.3, hi=0.9, cv=0.2, k=4):
    """起音时刻序列 → 节律串 [(起点, 终点, 拍数, 平均间隔)]：同频段 ≥k 个起音、相邻间隔 lo–hi s 且间隔变异系数 <cv。"""
    out, i = [], 0
    while i < len(t) - k + 1:
        j = i + 1
        while j < len(t) and lo <= t[j] - t[j - 1] <= hi and (j - i < 2 or np.std(np.diff(t[i:j + 1])) / np.mean(np.diff(t[i:j + 1])) < cv):
            j += 1
        if j - i >= k:
            out.append((round(t[i], 2), round(t[j - 1], 2), j - i, round(float(np.mean(np.diff(t[i:j]))), 2)))
            i = j
        else:
            i += 1
    return out


def _fg_fail(msg):
    raise ValueError(f"fg 前景层数据非法：{msg}")


def _unpack3(b, out, K, ntr, hk, nb, fl):
    p = 0

    def by(nby):
        nw = (nby + 1) // 2
        if nby < 0 or p + nw > len(b):
            _fg_fail("字节流截断")
        return (b[p:p + nw].astype("<i2").view(np.uint8)[:nby].astype(np.int64), nw)
    if fl & 1:
        v, k = by(ntr * 2 * P_CT)
        out["fg_tc"] = v.astype(np.uint8).view(np.int8).astype(np.int64).reshape(ntr, 2 * P_CT)
        p += k
    if hk:
        if p + 28 > len(b):
            _fg_fail("敲击头截断")
        out.update(fg_kb=b[p:p + 22], fg_kp=b[p + 22:p + 23], fg_kd=b[p + 23:p + 24], fg_ks=b[p + 24:p + 28])
        p += 28
    if fl & 4:
        out["fg_tq"] = 4
    if hk and fl & 8:
        v, k = by(22)
        out["fg_ktau"] = v
        p += k
    if nb:
        if p + 3 * nb > len(b):
            _fg_fail("敲击串头截断")
        H = b[p:p + 3 * nb].reshape(nb, 3)
        p += 3 * nb
        if (H[:, 1] < 1).any():
            _fg_fail("敲击串节拍数非法")
        nh = int(H[:, 1].sum())
        d, k = by(nh - nb)
        p += k
        acc = None
        if fl & 2:
            a2, k = by((nh + 1) // 2)
            p += k
            acc = np.stack([a2 & 15, a2 >> 4], 1).ravel()[:nh] - 8
        q = r = 0
        kh = []
        for st_, c, l in H:
            e = (int(st_), int(c), int(l), list(d[q:q + c - 1])) + ((list(acc[r:r + c]),) if acc is not None else ())
            kh.append(e)
            q += c - 1
            r += c
        out["fg_kh"] = kh
    if fl & 16:
        if p + 2 * K > len(b):
            _fg_fail("自然度表截断")
        out["fg_nat"] = b[p:p + 2 * K].reshape(K, 2)
        p += 2 * K
    if fl & 32:
        if p + 1 > len(b):
            _fg_fail("样本原子头截断（缺 E）")
        E = int(b[p])
        p += 1
        if E < 0 or p + 8 * E > len(b):
            _fg_fail("样本原子表截断")
        out["fg_exh"] = b[p:p + 8 * E].reshape(E, 8)
        p += 8 * E
        out["fg_exc"] = []
        for h in out["fg_exh"]:
            v, k = by(2 * int(h[2]))
            out["fg_exc"].append(v.astype(np.uint8).view(np.int8).astype(np.int64))
            p += k
    if p != len(b):
        _fg_fail("长度不符")
    return out


def _check_fg_ref_values(refs, count, *, partner=False, knock=False):
    kind = refs.dtype.kind
    if (kind not in "biuf" or
            (kind == "f" and (not np.isfinite(refs).all() or (refs != np.trunc(refs)).any()))):
        _fg_fail("串表和伴音的模板号必须为有限整数")
    if kind == "f":
        count = np.float64(count)  # 不让 float16 引用把模板数舍入到较小的整数
    bad = refs >= count if partner else (refs < 0) | (refs >= count)
    if knock:
        bad &= refs != 255
    if bad.any():
        _fg_fail(f"串表的模板号不在模板表内（模板数 {count}）")


def fg_unpack(b):
    """fg 数组 → fg_* 字段（int64）。模板引用在整数转换前校验。"""
    b = np.asarray(b)
    if b.ndim != 1 or len(b) < 1:
        _fg_fail("数据为空或维度非法")
    ver = int(b[:1].astype(np.int64)[0])
    if ver not in (1, 2, 3):
        _fg_fail("布局版本不符")
    hdr = 4 + ver
    if len(b) < hdr:
        _fg_fail("v3 头不足 7 项" if ver == 3 else "头长度不足")
    head = b[:hdr].astype(np.int64)
    _, K, P, ntr, hk = (int(v) for v in head[:5])
    nb = int(head[5]) if ver != 1 else 0
    p = hdr
    nc = 6 if ver == 1 else 7
    out = {"fg_ver": ver}
    if P != P_CT or K < 0 or ntr < 0 or hk not in (0, 1) or nb < 0:
        _fg_fail("头参数非法")
    if K:
        if p + K * _TCOL > len(b):
            _fg_fail("模板表截断")
        T = b[p:p + K * _TCOL].reshape(K, _TCOL)
        _check_fg_ref_values(T[:, 4], K, partner=True)
        T = T.astype(np.int64)
        p += K * _TCOL
        out.update(fg_c0=T[:, 0], fg_cd=T[:, 1], fg_cl=T[:, 2], fg_ct=T[:, 3], fg_cq=T[:, 4:6], fg_cs=T[:, 6:14], fg_cf=T[:, 14:14 + P], fg_ca=T[:, 14 + P:])
    if p + nc * ntr > len(b):
        _fg_fail("串表截断")
    tr = b[p:p + nc * ntr].reshape(ntr, nc)
    _check_fg_ref_values(tr[:, 1], K, knock=ver == 1)
    out["fg_tr"] = tr.astype(np.int64)
    b = b[p + nc * ntr:].astype(np.int64)
    if ver == 3:
        return _unpack3(b, out, K, ntr, hk, nb, int(head[6]))
    p = 0
    if hk:
        if p + 28 > len(b):
            _fg_fail("敲击头截断")
        out.update(fg_kb=b[p:p + 22], fg_kp=b[p + 22:p + 23], fg_kd=b[p + 23:p + 24], fg_ks=b[p + 24:p + 28])
        p += 28
    if nb:
        if p + 3 * nb > len(b):
            _fg_fail("敲击串头截断")
        H = b[p:p + 3 * nb].reshape(nb, 3)
        p += 3 * nb
        if (H[:, 1] < 1).any():
            _fg_fail("敲击串节拍数非法")
        nd = int((H[:, 1] - 1).sum())
        nw = (nd + 1) // 2
        if p + nw > len(b):
            _fg_fail("敲击串截断")
        d = b[p:p + nw].astype("<i2").view(np.uint8)[:nd].astype(np.int64)
        p += nw
        q = 0
        kh = []
        for st_, c, l in H:
            kh.append((int(st_), int(c), int(l), list(d[q:q + c - 1])))
            q += c - 1
        out["fg_kh"] = kh
    if p != len(b):
        _fg_fail("长度不符")
    return out


def _unmu(c, bits=EX_BITS, u=255.0):
    q = 2 ** (bits - 1) - 1
    v = np.asarray(c, np.float64) / q
    return np.sign(v) * np.expm1(np.abs(v) * np.log1p(u)) / u


def ex_decode(ns, dec, fc, sc, codes):
    """样本原子码流 → 解析信号（复，长 ns·dec，载频 fc）。频域补零上采样（带限插值）。"""
    zr = (_unmu(codes[0::2]) + 1j * _unmu(codes[1::2])) * float(sc)
    N = ns * dec
    Zr = np.fft.fft(zr)
    Zu = np.zeros(N, complex)
    h = ns // 2
    Zu[:h] = Zr[:h]
    Zu[N - (ns - h):] = Zr[h:]
    return np.fft.ifft(Zu) * dec * np.exp(2j * np.pi * fc * np.arange(N) / SR)


def _sched(rng, rate, ml, ioi, dur, jit=0.04, psd=0.0, lsd=0.0):
    """阵排布：串数 = rate·dur 随机取整、起点均匀，串长 ~ 1+Poisson(ml-1)，串内间隔 ioi·(1±jit)（ioi=0 时串内随机 0–0.3 s）。
    返回 [(t, 音高倍数, 电平偏移 dB)]：每串抽一次音高偏移 2^(psd·N) 与电平偏移 lsd·N。"""
    out = []
    for _ in range(int(rate * dur + rng.uniform())):
        t = rng.uniform(0, dur)
        k = 1 + rng.poisson(max(ml - 1, 0))
        pf = 2 ** (psd * rng.standard_normal())
        lv = lsd * rng.standard_normal()
        for j in range(k):
            out.append((t, pf, lv))
            t += max(0.02, ioi * (1 + jit * rng.standard_normal())) if ioi > 0 else rng.uniform(0.02, 0.3)
    return [v for v in out if v[0] < dur]


def _knock(z, rng, y, kn):
    """敲击原子（白噪声 × 1 ms 起音指数衰减包络 × 1/3 oct 超出谱）逐下叠加。kn = [(t, 电平 dB)]。"""
    tau = float(z["fg_kd"][0]) / 1000
    tt = np.arange(ON_W) / SR
    env = np.where(tt < 0.001, tt / 0.001, np.exp(-(tt - 0.001) / tau))
    env = np.concatenate([np.zeros(ON_PRE), env])[:ON_W]
    w = np.hanning(2048)[:ON_W]
    norm = float(((env * w) ** 2).sum())
    exb = 10 ** ((z["fg_kb"].astype(np.float64) + float(z["fg_kp"][0])) / 10)
    NFk = 4096
    frk = np.fft.rfftfreq(NFk, 1 / SR)
    H = np.sqrt(10 ** (np.interp(np.log(np.maximum(frk, 1)), np.log(KB_CEN), np.log10(exb / norm), left=-30, right=-30)))
    for t, lv in kn:
        b = np.fft.irfft(np.fft.rfft(rng.standard_normal(ON_W) * env, NFk) * H, NFk)[:ON_W] * 10 ** ((lv + rng.standard_normal()) / 20)
        s0 = int(t * SR) - ON_PRE
        if 0 <= s0 and s0 + ON_W <= len(y):
            y[s0:s0 + ON_W] += b


def _knock3(z, rng, y, kn):
    """v3 敲击原子（逐带衰减）：白噪声 → 各 1/3 oct 带各乘 1 ms 线性起音 + [exp(−t/τ_b) + 冲击 √ρ·exp(−t/1.5 ms)] 包络 → 求和（ρ = fg_kd dB）。"""
    tau = np.maximum(np.asarray(z["fg_ktau"], np.float64), 1.0) / 1000
    tt = np.arange(KN3_W) / SR - KN3_PRE / SR
    att = np.clip(tt / 0.001, 0, 1)
    NFk = 1 << int(np.ceil(np.log2(KN3_W)))
    frk = np.fft.rfftfreq(NFk, 1 / SR)
    exb = 10 ** ((z["fg_kb"].astype(np.float64) + float(z["fg_kp"][0])) / 10)
    edges = np.sqrt(KB_CEN[:-1] * KB_CEN[1:])
    bi = np.searchsorted(edges, frk)
    bi[frk < KB_CEN[0] * 2 ** (-1 / 6)] = -1
    bi[frk >= KB_CEN[-1] * 2 ** (1 / 6)] = -1
    w = np.hanning(2048)[:ON_W]
    G_ = []
    for k in range(len(KB_CEN)):
        env = att * (np.exp(-np.maximum(tt, 0) / tau[k]) + 10 ** (float(z["fg_kd"][0]) / 20) * np.exp(-np.maximum(tt, 0) / 0.0015))
        seg = np.r_[np.zeros(ON_PRE - KN3_PRE), env][:ON_W]
        norm = float(((seg * w) ** 2).sum())
        G_.append((env, np.sqrt(exb[k] / max(norm, 1e-12))))
    for t, lv in kn:
        s0 = int(t * SR) - KN3_PRE
        if s0 < 0 or s0 + KN3_W > len(y):
            continue
        N = np.fft.rfft(rng.standard_normal(NFk))
        g = 10 ** ((lv + rng.standard_normal()) / 20)
        out = np.zeros(KN3_W)
        for k, (env, gk) in enumerate(G_):
            out += np.fft.irfft(np.where(bi == k, N, 0), NFk)[:KN3_W] * env * gk
        y[s0:s0 + KN3_W] += out * g


def _jitter(rng2, L, cents):
    """音高微抖动（音分）：每 FG_HOP（5.3 ms，与轨迹帧距相同）一个独立高斯控制点（二阶差分 rms = cents·JIT_GAIN），线性插值到样本。"""
    nc = L // FG_HOP + 3
    c = rng2.standard_normal(nc) * cents * JIT_GAIN / np.sqrt(6.0)
    return np.interp(np.arange(L) / FG_HOP, np.arange(nc), c)


def _render2(z, n, rng, y, v3=False, sd=0):
    """fg v2/v3 回放：串内各拍 = 起点 + j·间隔 + 1% 间隔的独立抖动；串内叫声时长用该串实测值；脚步按 fg_kh 原位逐下发；阵按统计随机成簇发。
    v3：有 fg_tc 时串内叫声用逐串实测音高/幅度轮廓；fg_kh 带逐下力度时每下电平 = 段电平 + 力度 × ACC_Q。"""
    from collections import defaultdict
    q_ = defaultdict(list)
    dur = n / SR
    tc = z.get("fg_tc") if v3 else None
    nat = z.get("fg_nat") if v3 else None
    EX = {}
    rng2 = None
    if nat is not None or (v3 and "fg_exh" in z):
        rng2 = np.random.default_rng(np.uint32(sd) + np.uint32(0x51A))   # 独立随机流：主随机序列与无自然度块时完全一致
    if v3 and "fg_exh" in z:
        for h, c in zip(z["fg_exh"], z["fg_exc"]):
            EX[int(h[0])] = dict(use_tr=int(h[1]), ns=int(h[2]), dec=int(h[3]), fc=float(h[4]), off=float(h[5]) / 10000,
                                 sc=float(np.array([h[6]], np.int16).view(np.float16)[0]), A=float(h[7]) / 10, codes=c)
    for r_, (t0, k, cnt, ioi, lv, pq, dc) in enumerate(z["fg_tr"].astype(np.float64)):
        t0 /= 100
        ioi /= 1000
        k = int(k)
        lv -= 128
        pf = 2 ** ((pq - 128) / 24)
        ts = [t0 + j * ioi + 0.01 * ioi * rng.standard_normal() for j in range(int(cnt))]
        sh = None if tc is None else (tc[r_, :P_CT].astype(np.float64), tc[r_, P_CT:].astype(np.float64))
        q_[k] += [((t, pf, lv), float(z["fg_ct"][k]), 1.0, dc * 0.005, sh) for t in ts]
        cq = z["fg_cq"][k]
        if int(cq[0]) >= 0:
            q_[int(cq[0])] += [((t, pf, lv), float(cq[1]) - float(z["fg_cl"][int(cq[0])]), 1.0, dc * 0.005, None) for t in ts]
    if "fg_cf" in z:
        for k in range(len(z["fg_c0"])):
            rate, ml, ioi, br, bl, bi, sp, psd = [float(v) for v in z["fg_cs"][k]]
            br /= 100
            bl /= 4
            bi /= 100
            sp /= 4
            psd /= 200
            f0 = float(z["fg_c0"][k])
            fcont = f0 * 2 ** (z["fg_cf"][k].astype(np.float64) / 24)
            acont = z["fg_ca"][k].astype(np.float64) + float(z["fg_cl"][k])
            d0 = float(z["fg_cd"][k]) * 0.005
            ex = EX.get(k)
            jk, h2k = (float(nat[k][0]), float(nat[k][1])) if nat is not None else (0.0, None)
            partner = int(z["fg_cq"][k][0]) >= 0
            items = [it + (True,) for it in q_.pop(k, [])] + [(v, 0.0, sp, d0, None, False) for v in _sched(rng, br, bl, bi, dur, jit=0.25, psd=psd)]
            for (t, pf, lv), dl, nsd, dd, sh, is_tr in items:
                if not 0 <= t < dur:
                    continue
                fc_, ac_ = (fcont, acont) if sh is None else (f0 * 2 ** (sh[0] / 24), sh[1] + float(z["fg_cl"][k]))
                d = dd * (1 + 0.05 * rng.standard_normal())
                L = min(max(int(d * SR), 64), len(y) - int(t * SR))
                u = np.linspace(0, P_CT - 1, L)
                nf_ = rng.standard_normal()
                f = np.interp(u, np.arange(P_CT), fc_) * pf * 2 ** (0.01 * nf_)
                a = 10 ** ((np.interp(u, np.arange(P_CT), ac_) + dl + lv + nsd * rng.standard_normal()) / 20)
                e = min(int(0.003 * SR), L // 2)
                w = np.ones(L)
                w[:e] = np.sin(0.5 * np.pi * np.arange(e) / e) ** 2
                w[L - e:] = w[:e][::-1]
                s0 = int(t * SR)
                ph = rng.uniform(0, 2 * np.pi)
                if ex is not None and (ex["use_tr"] or not is_tr):        # 真实样本原子（峰电平对齐合成音的峰，音高按 pf 与 ±1% 抖动平移载频）
                    zc = ex_decode(ex["ns"], ex["dec"], ex["fc"] * pf * 2 ** (0.01 * nf_), ex["sc"], ex["codes"])
                    g = float(a.max()) / 10 ** (ex["A"] / 20)
                    wav = np.real(zc) if h2k is None else np.real(zc) + 10 ** (h2k / 20) * np.real(zc ** 2) / (np.abs(zc).max() + 1e-12)
                    a0_ = int(round((t - ex["off"]) * SR))
                    i0 = max(0, -a0_)
                    i1 = min(len(wav), len(y) - a0_)
                    if i1 > i0:
                        y[a0_ + i0:a0_ + i1] += g * wav[i0:i1]
                    continue
                if rng2 is not None and jk > 0:
                    f = f * 2 ** (_jitter(rng2, L, jk) / 1200)
                phi = 2 * np.pi * np.cumsum(f) / SR + ph
                y[s0:s0 + L] += a * w * np.sin(phi)
                if h2k is not None and sh is None and not (is_tr and partner):
                    y[s0:s0 + L] += a * w * 10 ** (h2k / 20) * np.sin(2 * phi)   # 二次谐波只加在用模板自身轮廓的音上
    if "fg_kh" in z:
        sp = float(z["fg_ks"][3]) / 4
        kn = []
        u_ = 0.004 if int(z.get("fg_tq", 10)) == 4 else 0.01
        for e in z["fg_kh"]:
            st_, c, l, ds = e[:4]
            ts = (st_ + np.r_[0, np.cumsum(ds)]) * u_ if u_ != 0.01 else st_ / 100 + np.r_[0, np.cumsum(ds)] / 100   # 10 ms 格（v2）保持原算式
            kn += [(t, l + sp * rng.standard_normal()) for t in ts] if len(e) == 4 else [(t, l + a_ * ACC_Q) for t, a_ in zip(ts, e[4])]
        _knock3(z, rng, y, kn) if "fg_ktau" in z else _knock(z, rng, y, kn)
    return y[:n]


def _check_fg_refs(z, version):
    """进入渲染前验证串表的模板引用（否则越界模板号会漏出 IndexError，负数会静默取到倒数的模板）。
    v1 的模板号 255 = 敲击串标记，不引用模板（v2/v3 的脚步走 fg_kh，串表模板号没有标记）；伴音号 -1 = 无伴音。"""
    count = len(z.get("fg_c0", ()))
    if "fg_tr" in z and len(z["fg_tr"]):
        tr = np.asarray(z["fg_tr"])
        if tr.ndim != 2 or tr.shape[1] < 2:
            _fg_fail("串表形状非法")
        _check_fg_ref_values(tr[:, 1], count, knock=version not in (2, 3))
    if "fg_cq" in z and len(z["fg_cq"]):
        cq = np.asarray(z["fg_cq"])
        if cq.ndim != 2 or cq.shape[1] < 1:
            _fg_fail("伴音表形状非法")
        _check_fg_ref_values(cq[:, 0], count, partner=True)


def fg_render(z, n, seed=None):
    """fg_* → 前景原子层（M，float64，长度 n）。种子 = z['seed'] 或传入值（PCG64(uint32(seed) + 0x8F6)）。
    节律串（fg_tr：鸟鸣叫声串 / 脚步串）按原位发；其余鸟鸣按模板的「阵」统计随机成簇发。"""
    sd = _check_seed(z["seed"] if seed is None else seed)
    if "fg" in z:
        z = {**z, **fg_unpack(z["fg"])}
    version = z.get("fg_ver", 1)
    _check_fg_refs(z, version)
    rng = np.random.default_rng(np.uint32(sd) + np.uint32(0x8F6))
    y = np.zeros(n + SR)
    dur = n / SR
    from collections import defaultdict
    q_ = defaultdict(list)
    kn = []
    if version == 2:
        return _render2(z, n, rng, y)
    if version == 3:
        return _render2(z, n, rng, y, v3=True, sd=sd)
    for t0, k, cnt, ioi, lv, pq in z["fg_tr"].astype(np.float64) if "fg_tr" in z else []:
        t0 /= 100
        ioi /= 1000
        k = int(k)
        lv -= 128
        ts = [t0 + j * ioi * (1 + 0.01 * rng.standard_normal()) for j in range(int(cnt))]
        if k == 255:
            kn += [(t, lv) for t in ts]
            continue
        pf = 2 ** ((pq - 128) / 24)
        q_[k] += [((t, pf, lv), float(z["fg_ct"][k]), 1.0) for t in ts]
        cq = z["fg_cq"][k] if "fg_cq" in z else (-1, 0)
        if int(cq[0]) >= 0:
            q_[int(cq[0])] += [((t, pf, lv), float(cq[1]) - float(z["fg_cl"][int(cq[0])]), 1.0) for t in ts]
    if "fg_cf" in z:
        for k in range(len(z["fg_c0"])):
            rate, ml, ioi, br, bl, bi, sp, psd = [float(v) for v in z["fg_cs"][k]]
            br /= 100
            bl /= 4
            bi /= 100
            sp /= 4
            psd /= 200
            f0 = float(z["fg_c0"][k])
            fcont = f0 * 2 ** (z["fg_cf"][k].astype(np.float64) / 24)
            acont = z["fg_ca"][k].astype(np.float64) + float(z["fg_cl"][k])
            d0 = float(z["fg_cd"][k]) * 0.005
            for (t, pf, lv), dl, nsd in q_.pop(k, []) + [(v, 0.0, sp) for v in _sched(rng, br, bl, bi, dur, jit=0.25, psd=psd)]:
                if not 0 <= t < dur:
                    continue
                d = d0 * (1 + 0.05 * rng.standard_normal())
                L = min(max(int(d * SR), 64), len(y) - int(t * SR))
                u = np.linspace(0, P_CT - 1, L)
                f = np.interp(u, np.arange(P_CT), fcont) * pf * 2 ** (0.01 * rng.standard_normal())
                a = 10 ** ((np.interp(u, np.arange(P_CT), acont) + dl + lv + nsd * rng.standard_normal()) / 20)
                e = min(int(0.003 * SR), L // 2)
                w = np.ones(L)
                w[:e] = np.sin(0.5 * np.pi * np.arange(e) / e) ** 2
                w[L - e:] = w[:e][::-1]
                s0 = int(t * SR)
                y[s0:s0 + L] += a * w * np.sin(2 * np.pi * np.cumsum(f) / SR + rng.uniform(0, 2 * np.pi))
    if "fg_kb" in z:
        rate, ml, ioi, sp = [float(v) for v in z["fg_ks"]]
        rate /= 100
        ml /= 4
        ioi /= 100
        sp /= 4
        tau = float(z["fg_kd"][0]) / 1000
        tt = np.arange(ON_W) / SR
        env = np.where(tt < 0.001, tt / 0.001, np.exp(-(tt - 0.001) / tau))
        env = np.concatenate([np.zeros(ON_PRE), env])[:ON_W]
        w = np.hanning(2048)[:ON_W]
        norm = float(((env * w) ** 2).sum())
        exb = 10 ** ((z["fg_kb"].astype(np.float64) + float(z["fg_kp"][0])) / 10)
        NFk = 4096
        frk = np.fft.rfftfreq(NFk, 1 / SR)
        H = np.sqrt(10 ** (np.interp(np.log(np.maximum(frk, 1)), np.log(KB_CEN), np.log10(exb / norm), left=-30, right=-30)))
        for t, lv in kn:
            b = np.fft.irfft(np.fft.rfft(rng.standard_normal(ON_W) * env, NFk) * H, NFk)[:ON_W] * 10 ** ((lv + rng.standard_normal()) / 20)
            s0 = int(t * SR) - ON_PRE
            if 0 <= s0 and s0 + ON_W <= len(y):
                y[s0:s0 + ON_W] += b
    return y[:n]


def fg_layer(zt, n, seed=None):
    """有 fg 字段时返回前景原子层，否则 None。"""
    if "fg" not in zt:
        return None
    return fg_render(zt, n, seed)


# ---------------- 整套两层回放 ----------------

def full_render(zt, ze, n, seed=None, shape=True):
    """纹理 zt + 事件 ze → (M, S|None) float64。链：铺满+事件 → c_env 慢包络 → 静态 EQ(M) → 前景原子层 → 侧声道 → EQ(S) → shape_apply_c → 活动门控。"""
    if seed is not None:
        seed = _check_seed(seed)
    fg = fg_layer(zt, n, seed)
    tex, ev, mix = compose_layers(zt, ze, n, seed, fg=fg)
    if "c_env" in zt:
        mix = env_apply(mix, zt["c_env"])
    zc = dict(side_c=zt["side_c"], side_r=zt["side_r"], seed=zt["seed"] if seed is None else seed) if "side_c" in zt else None
    y = eq_apply(mix, zt["c_eq_m"]) if "c_eq_m" in zt else mix
    if fg is not None:
        y = y + fg      # 前景原子层在静态 EQ 之后叠加——EQ 只修背景，不在前景叫声的频点上挖坑
    s = None
    if zc is not None:
        s = side_render2(y, zc)
        if "c_eq_s" in zt:
            s = eq_apply(s, zt["c_eq_s"])
    if shape and "shape_gamma" in zt:
        y, s = shape_apply_c(y, s, zt)
    runs = gate_unpack(zt["c_gate"]) if "c_gate" in zt else [(0, n)]
    y = gate_apply(y, runs)
    s = None if s is None else gate_apply(s, runs)
    return y, s


def ms_to_lr(y, s):
    """(M, S|None) → (n, 2) float32 立体声：L=M+S，R=M−S；无 S 时双声道复制 M。"""
    y = np.asarray(y, dtype=np.float64)
    if s is None:
        return np.stack([y, y], 1).astype(np.float32)
    return np.stack([y + s, y - s], 1).astype(np.float32)
