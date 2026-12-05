# -*- coding: utf-8 -*-
"""北冥引擎 · .bne 参数拟合音效包的容器编解码（与冻结试验脚本 packlib.py 逐位等价，加坏包防御）。

.bne 单块容器：无损小字段 + 量化差分编码的大数组，整体 LZMA(raw)。字节布局：

    0     4 字节   magic = b"BNE1"
    4     …        LZMA(FORMAT_RAW, 固定 filters) 压缩流
    解压后：
    0     2 字节   uint16 LE：元数据 JSON 长度 lm
    2     lm 字节  UTF-8 JSON：{键: 字段描述}，顺序即 blob 拼接顺序
    2+lm  …        各字段 blob 顺序拼接

字段三种类型（元数据里的 "t"）：
    "s"  字符串     {"t":"s","v":str}（不占 blob）
    "r"  原始数组   {"t":"r","dt":dtype.str,"sh":shape,"n":nbytes}
    "q"  量化数组   {"t":"q","tf":"lin"|"log","st":步长,"dl":是否末轴差分,"dt":整型dtype,"sh":shape,"n":nbytes}
                    解码 q = cumsum(blob)（dl 时）→ x = q*st → exp(x)（tf="log" 时）→ float32（mod_f、ton_f 例外，保持 float64）

接口：
    pack_bne(z, qscale=0.1) → bytes            dict（numpy 数组/标量）→ .bne 字节；STEPS 里的浮点键按 步长×qscale 量化
    unpack_bne(buf) → dict                     bytes → dict；坏包（magic 错、截断、元数据越界、类型未知）抛 ValueError
    load_bne(src) → dict                       src 为路径（str/PathLike，.bne 走 unpack_bne，否则 np.load 后转 dict）或 bytes
"""
import json
import lzma
import math
import struct

import numpy as np

# key: (变换, 步长, 是否按末轴差分)；pack_bne 的 qscale 同比缩放所有步长（<1 更精、更大）
STEPS = {
    "noise_Gg": ("lin", 0.05, True), "noise_Gs": ("lin", 0.05, True),      # 对数增益，步长 0.05 nat ≈ 0.43 dB
    "noise_A_all": ("log", 0.03, False), "noise_EQ": ("log", 0.02, True),  # 线性幅度，取对数后量化
    "mod_A": ("log", 0.02, False), "mod_alpha": ("log", 0.01, False),
    "mod_phi": ("lin", 0.02, False), "mod_tau": ("lin", 1e-4, False), "mod_f": ("lin", 0.01, True),
    "ton_f": ("lin", 0.004, True),
}
_LZ = [{"id": lzma.FILTER_LZMA2, "preset": 9 | lzma.PRESET_EXTREME, "dict_size": 1 << 16, "lc": 0, "lp": 0, "pb": 0}]
MAGIC = b"BNE1"
# 允许出现在元数据里的 dtype（防构造怪异 dtype 越界或触发对象数组）
_DT_OK = {np.dtype(t) for t in ("i1", "i2", "i4", "i8", "u1", "u2", "u4", "u8", "f2", "f4", "f8", "b1", "?")}
_MAX_BLOB = 1 << 31          # 单字段 blob 上限 2 GiB（防恶意 n 值）
_MAX_ELEMS = 1 << 31         # 单字段元素数上限
_MAX_RAW = 128 << 20         # 解压后载荷上限 128 MiB


def _reject_const(c):
    raise ValueError(f"非法 JSON 常量：{c!r}")


def _int_dtype(q):
    m = int(np.abs(q).max()) if q.size else 0
    return np.int8 if m < 127 else (np.int16 if m < 32767 else np.int32)


def pack_bne(z, qscale=0.1):
    """dict → .bne 字节。z 的值先 np.asarray；mod_f/ton_f 存在时分别按频率升序重排联动数组（求和与顺序无关，排序后差分更可压）。"""
    if isinstance(qscale, (bool, np.bool_)) or not isinstance(qscale, (int, float, np.integer, np.floating)):
        raise ValueError(f"qscale 必须为有限正实数：{qscale!r}")
    qscale = float(qscale)
    if not math.isfinite(qscale) or qscale <= 0.0:
        raise ValueError(f"qscale 必须为有限正实数：{qscale!r}")
    z = {k: np.asarray(z[k]) for k in z.keys()}
    if "mod_f" in z:
        o = np.argsort(z["mod_f"])
        for k in ("mod_f", "mod_alpha", "mod_A", "mod_phi", "mod_tau"):
            if k in z:
                z[k] = z[k][o]
        if "mod_phi" in z:
            z["mod_phi"] = np.angle(np.exp(1j * z["mod_phi"].astype(np.float64)))
    if "ton_f" in z:
        tf = z["ton_f"]
        if tf.ndim != 1:
            raise ValueError(f"ton_f 必须为一维数组：ndim={tf.ndim}")
        if tf.dtype.kind not in "iuf":
            raise ValueError(f"ton_f 必须为实数值数组：dtype={tf.dtype}")
        tf64 = tf.astype(np.float64)
        if not np.isfinite(tf64).all() or (tf64 < 0.0).any():
            raise ValueError("ton_f 包含非有限或负频率元素")
        sr_v = None
        if "sr" in z:
            sr_a = z["sr"]
            if sr_a.ndim == 0 and sr_a.dtype.kind in "iuf":
                v = float(sr_a.item())
                if math.isfinite(v) and v > 0.0:
                    sr_v = v
                    if (tf64 > sr_v / 2.0).any():
                        raise ValueError(f"ton_f 包含超奈奎斯特频率元素（sr={sr_v}）")
        st_ton = None
        if tf.dtype.kind == "f" and tf.size:
            st_ton = float(STEPS["ton_f"][1]) * qscale
            if not math.isfinite(st_ton) or st_ton <= 0.0:
                raise ValueError(f"qscale 必须为有限正实数：{qscale!r}")
            with np.errstate(over="ignore", invalid="ignore"):
                q_flt = np.round(tf64 / st_ton)
            if not np.isfinite(q_flt).all() or (np.abs(q_flt) > 0x7FFFFFFF).any():
                raise ValueError("ton_f 量化值超出 int32 安全范围")
        o = np.argsort(tf, kind="stable")
        for k in ("ton_f", "ton_qa", "ton_qp", "ton_sqa", "ton_sqp"):
            if k in z:
                a = z[k]
                if a.ndim != 1 or len(a) != len(tf):
                    raise ValueError(f"{k} 必须为一维且与 ton_f 等长：{a.shape} vs {tf.shape}")
                z[k] = a[o]
        if st_ton is not None:
            q_sorted = np.round(z["ton_f"].astype(np.float64) / st_ton).astype(np.int64)
            dq = np.diff(q_sorted, prepend=0)
            if (np.abs(q_sorted) > 0x7FFFFFFF).any() or (np.abs(dq) > 0x7FFFFFFF).any():
                raise ValueError("ton_f 量化值或相邻差分超出 int32 安全范围")
            if sr_v is not None and not (q_sorted.astype(np.float64) * st_ton <= sr_v / 2.0).all():
                raise ValueError(f"ton_f 量化上舍入超出奈奎斯特频率上限（sr={sr_v}, qscale={qscale}）")
    meta, blobs = {}, []
    for k, a in z.items():
        if k in STEPS and a.dtype.kind == "f" and a.size:
            tf, st, dl = STEPS[k]
            st = float(st) * qscale
            if not math.isfinite(st) or st <= 0.0:
                raise ValueError(f"qscale 超出字段 {k!r} 量化步长安全范围：{qscale!r}")
            x = np.log(np.maximum(a.astype(np.float64), 1e-12)) if tf == "log" else a.astype(np.float64)
            q = np.round(x / st).astype(np.int64)
            if dl:
                q = np.diff(q, axis=-1, prepend=0 if q.ndim == 1 else np.zeros(q.shape[:-1] + (1,), np.int64))
            dt = _int_dtype(q)
            b = q.astype(dt).tobytes()
            meta[k] = dict(t="q", tf=tf, st=st, dl=dl, dt=np.dtype(dt).str, sh=list(a.shape), n=len(b))
        elif a.dtype.kind in "US":
            meta[k] = dict(t="s", v=str(a))
            continue
        else:
            b = np.ascontiguousarray(a).tobytes()
            meta[k] = dict(t="r", dt=a.dtype.str, sh=list(a.shape), n=len(b))
        blobs.append(b)
    mj = json.dumps(meta, separators=(",", ":")).encode()
    raw = struct.pack("<H", len(mj)) + mj + b"".join(blobs)
    return MAGIC + lzma.compress(raw, format=lzma.FORMAT_RAW, filters=_LZ)


def _check_shape(m, itemsize):
    sh = m["sh"]
    if not isinstance(sh, list) or any(isinstance(d, bool) or not isinstance(d, int) or d < 0 for d in sh):
        raise ValueError(f"字段形状非法：{sh!r}")
    n = 1
    for d in sh:
        n *= d
    if n > _MAX_ELEMS or n * itemsize != m["n"]:
        raise ValueError(f"字段形状 {sh} 与字节数 {m['n']} 不符")


def unpack_bne(buf):
    """.bne 字节 → dict。坏包一律 ValueError（信息里带原因，不吞异常）。"""
    buf = bytes(buf)
    if buf[:4] != MAGIC:
        raise ValueError("不是 .bne 包（magic 不是 BNE1）")
    dec = lzma.LZMADecompressor(format=lzma.FORMAT_RAW, filters=_LZ)
    try:
        raw = dec.decompress(buf[4:], max_length=_MAX_RAW + 1)
    except lzma.LZMAError as e:
        raise ValueError(f".bne 解压失败（截断或损坏）：{e}") from e
    if len(raw) > _MAX_RAW:
        raise ValueError(f".bne 解压后超过上限 {_MAX_RAW} 字节")
    if not dec.eof:
        raise ValueError(".bne 解压失败（流未结束或被截断）")
    if dec.unused_data:
        raise ValueError(".bne 压缩流后有尾随数据")
    if len(raw) < 2:
        raise ValueError(".bne 元数据不完整（不足 2 字节）")
    (lm,) = struct.unpack("<H", raw[:2])
    if len(raw) < 2 + lm:
        raise ValueError(f".bne 元数据不完整（声明 {lm} 字节，实际 {len(raw) - 2}）")
    try:
        meta = json.loads(raw[2:2 + lm], parse_constant=_reject_const)
    except ValueError as e:
        raise ValueError(f".bne 元数据不是合法 JSON：{e}") from e
    if not isinstance(meta, dict):
        raise ValueError(".bne 元数据不是对象")
    p = 2 + lm
    z = {}
    for k, m in meta.items():
        if not isinstance(m, dict) or "t" not in m:
            raise ValueError(f"字段 {k!r} 的元数据非法")
        if m["t"] == "s":
            if not isinstance(m.get("v"), str):
                raise ValueError(f"字段 {k!r} 的字符串值非法")
            z[k] = np.array(m["v"])
            continue
        for f in ("dt", "sh", "n"):
            if f not in m:
                raise ValueError(f"字段 {k!r} 缺元数据 {f!r}")
        if isinstance(m["n"], bool) or not isinstance(m["n"], int) or m["n"] < 0 or m["n"] > _MAX_BLOB:
            raise ValueError(f"字段 {k!r} 的字节数非法：{m['n']!r}")
        if p + m["n"] > len(raw):
            raise ValueError(f"字段 {k!r} 的 blob 越界（包被截断）")
        try:
            dt = np.dtype(m["dt"])
        except (TypeError, ValueError):
            dt = None
        if dt is None or dt not in _DT_OK:
            raise ValueError(f"字段 {k!r} 的 dtype 不允许：{m['dt']!r}")
        _check_shape(m, dt.itemsize)
        b = raw[p:p + m["n"]]
        p += m["n"]
        a = np.frombuffer(b, dtype=dt).reshape(m["sh"]).copy()
        if m["t"] == "q":
            st = m.get("st")
            if m.get("tf") not in ("lin", "log") or isinstance(st, bool) or not isinstance(st, (int, float)) or not math.isfinite(st) or st <= 0:
                raise ValueError(f"字段 {k!r} 的量化参数非法")
            if dt.kind not in "iu":
                raise ValueError(f"字段 {k!r} 的量化码不是整型：{m['dt']!r}")
            q = a.astype(np.int64)
            if m.get("dl"):
                q = np.cumsum(q, axis=-1)
            x = q * m["st"]
            z[k] = (np.exp(x) if m["tf"] == "log" else x).astype(np.float32 if k not in ("mod_f", "ton_f") else np.float64)
        elif m["t"] == "r":
            z[k] = a
        else:
            raise ValueError(f"字段 {k!r} 的类型未知：{m['t']!r}")
    if p != len(raw):
        raise ValueError(f".bne 尾部多出 {len(raw) - p} 字节（元数据与 blob 不符）")
    return z


def load_bne(src):
    """路径（.bne/.BNE 走 unpack_bne，其他后缀走 np.load 并转为 dict）或 bytes → dict。"""
    if isinstance(src, (bytes, bytearray, memoryview)):
        return unpack_bne(src)
    if str(src).lower().endswith(".bne"):
        with open(src, "rb") as f:
            return unpack_bne(f.read())
    with np.load(src, allow_pickle=False) as f:
        return {k: f[k] for k in f.files}


def save_bne(npz_path, out_path, qscale=0.1):
    """工具：把现有 .npz 转成 .bne（只在本机转换资产时用，回放链路不需要）。"""
    z = np.load(npz_path, allow_pickle=False)
    buf = pack_bne({k: z[k] for k in z.files}, qscale)
    with open(out_path, "wb") as f:
        f.write(buf)
    return len(buf)
