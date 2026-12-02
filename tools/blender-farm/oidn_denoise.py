#!/usr/bin/env python3
"""北冥仓库 · Blender 5.2.3 统一 GPU OIDN 后处理与跨端接缝核验（路径 D 跨机异构 Cycles 联渲的回收端，工单 #405 E4 实测配方）。

用法（在统一的那台 NVIDIA GPU 机器上，由 tools/blender-farm/cli.mjs check-seams 调用，或直接跑）：
    blender -b --factory-startup --python-exit-code 1 --python tools/blender-farm/oidn_denoise.py -- \\
        --manifest <清单.json> --out-dir <输出目录> [--seam-report <json>] [--view-transform AgX] [--look None] \\
        [--exposure 0.0] [--max-seam-ratio 2.5] [--max-ge15-delta 0.5] [--skip-denoise] [--skip-seams]

做什么：
  1. 逐帧读工作节点送回的 16-bit ZIP 多层 EXR（Combined + Denoising Albedo + Denoising Normal），用 Blender 5.2 的合成器节点组
     （scene.compositing_node_group）搭 Image → Denoise（5.2：HDR / Prefilter / Quality 是输入插口；compositor_device = 'GPU'）→ Group Output，
     写出降噪后的线性 EXR（16-bit ZIP）和带视图变换的 PNG 预览。工作节点自己不做任何降噪。
  2. 按 --seam-report 找出帧号相邻、却分属不同 backend / nodeId 的交界，对 PNG 预览算 meanAbs、p999、ge15_pct、le2_pct、
     邻域中位基准与 seam_ratio：seam_ratio > 2.5 且 ge15_delta > 0.5 个百分点判闪跳（阈值可用 --max-seam-ratio / --max-ge15-delta 改）。
     清单 overlap 段里同一帧的双节点渲染另算同帧 PSNR（E4 实测 62 dB 那个数）。
  3. 报告 JSON 写到 --seam-report（--report 同义）并打印到 stdout 最后一行；路径都相对 --out-dir，不写本机绝对路径。

清单 schema（schemaVersion 1；路径相对清单所在目录，或绝对路径；frames 每个帧号只登记最终采用的那一份）：
    { "schemaVersion": 1,
      "frames":  [ { "frame": 0, "nodeId": "node-a", "backend": "OPTIX", "file": "raw/f0000.exr" } ],
      "overlap": [ { "frame": 11, "renders": [ { "nodeId": "node-a", "backend": "OPTIX", "file": "raw/a/f0011.exr" },
                                               { "nodeId": "node-b", "backend": "HIP-RT", "file": "raw/b/f0011.exr" } ] } ] }

退出码（docs/CLI.md）：0 通过；1 读写或 Blender 内部失败；3 缺输入，或不在 Blender 里运行；4 接缝契约不通过。
  Blender 把脚本里的一切异常都映射成 --python-exit-code 的那一个码，所以 3 / 4 在写完报告后用 os._exit 直接退出。
接缝指标与判定和 tools/blender-farm/plan.mjs 的 seamMetrics / judgeSeam 同一口径（纯 Node 的 check-seams 直接读 PNG 预览）。
"""
import argparse
from collections import OrderedDict
import json
import os
import re
import struct
import sys

import numpy as np

OVERLAP_WINDOW = 4          # 接缝基准：两侧各取这么多对同节点相邻帧
PREVIEW_CACHE_LIMIT = 16    # 接缝/重叠比对阶段解码预览的 LRU 缓存上限（与 cli.mjs 对齐）
MAX_ERROR_LEN = 300


class InputError(Exception):
    """缺输入或清单不合格（退出码 3）。"""


class _DenoiseMissingError(Exception):
    """某帧降噪失败导致缺少 PNG 预览，接缝核验时跳过该帧并保留失败报告（退出码 1）。"""


def parse_args(argv):
    p = argparse.ArgumentParser(prog="blender -b --python oidn_denoise.py --", description="统一 GPU OIDN 后处理与跨端接缝核验", allow_abbrev=False)
    p.add_argument("--manifest", required=True, help="帧清单 JSON（schema 见文件头）")
    p.add_argument("--out-dir", required=True, help="降噪结果、PNG 预览与报告的输出目录")
    p.add_argument("--seam-report", help="接缝报告写到哪里（JSON）；--report 同义")
    p.add_argument("--report", help=argparse.SUPPRESS)
    p.add_argument("--view-transform", default="AgX", help="PNG 预览的视图变换（默认 AgX）")
    p.add_argument("--look", default="None", help="PNG 预览的 look（默认 None）")
    p.add_argument("--exposure", type=float, default=0.0, help="PNG 预览的曝光（默认 0.0）")
    p.add_argument("--max-seam-ratio", type=float, default=2.5, help="接缝跳变比上限（默认 2.5）")
    p.add_argument("--max-ge15-delta", type=float, default=0.5, help="接缝 ge15 比邻域基准多出的百分点上限（默认 0.5）")
    p.add_argument("--skip-denoise", action="store_true", help="不降噪，只核验接缝（用清单里的 preview PNG）")
    p.add_argument("--skip-seams", action="store_true", help="只降噪，不核验接缝")
    return p.parse_args(argv)


# ───────────────────────── 清单与接缝位置（纯函数） ─────────────────────────

def load_manifest(path):
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except OSError as e:
        raise InputError(f"读不了清单 {os.path.basename(path)}：{e.strerror or e}")
    except ValueError as e:
        raise InputError(f"清单 {os.path.basename(path)} 不是合法 JSON：{e}")
    if not isinstance(data, dict) or not isinstance(data.get("frames"), list) or not data["frames"]:
        raise InputError("清单要是有非空 frames 数组的对象")
    base = os.path.dirname(os.path.abspath(path))
    frames, seen = [], set()
    for i, f in enumerate(data["frames"]):
        if not isinstance(f, dict) or not isinstance(f.get("frame"), int) or not isinstance(f.get("file"), str):
            raise InputError(f"frames[{i}] 要有整数 frame 与字符串 file")
        if f["frame"] in seen:
            raise InputError(f"frames 里帧 {f['frame']} 重复：每个帧号只登记最终采用的那一份，重叠校准帧写进 overlap 段")
        seen.add(f["frame"])
        frames.append({**f, "abs": resolve(base, f["file"]), "preview_abs": resolve(base, f["preview"]) if isinstance(f.get("preview"), str) else None})
    frames.sort(key=lambda f: f["frame"])
    overlap = []
    for i, o in enumerate(data.get("overlap") or []):
        renders = o.get("renders") if isinstance(o, dict) else None
        if not isinstance(o, dict) or not isinstance(o.get("frame"), int) or not isinstance(renders, list) or len(renders) < 2:
            raise InputError(f"overlap[{i}] 要有整数 frame 与至少两项的 renders")
        items = []
        for r in renders:
            if not isinstance(r, dict) or not isinstance(r.get("file"), str):
                raise InputError(f"overlap[{i}].renders 每一项都要有字符串 file")
            items.append({**r, "abs": resolve(base, r["file"]), "preview_abs": resolve(base, r["preview"]) if isinstance(r.get("preview"), str) else None})
        overlap.append({"frame": o["frame"], "renders": items})
    return {"frames": frames, "overlap": overlap}


def resolve(base, p):
    return p if os.path.isabs(p) else os.path.normpath(os.path.join(base, p))


def _owner(f):
    """这一帧是谁渲的：nodeId 缺省为空串、backend 缺省为 UNKNOWN，与 plan.mjs 的 seamBoundaries 一致。"""
    return {"nodeId": str(f.get("nodeId") if f.get("nodeId") is not None else ""),
            "backend": str(f.get("backend") if f.get("backend") is not None else "UNKNOWN")}


def seam_boundaries(frames):
    """帧号相邻、但 nodeId 或 backend 不同的位置；断帧不算接缝（另行报缺帧）。"""
    out = []
    for a, b in zip(frames, frames[1:]):
        if b["frame"] != a["frame"] + 1:
            continue
        left, right = _owner(a), _owner(b)
        if left != right:
            out.append({"frame": a["frame"], "next": b["frame"], "left": left, "right": right})
    return out


def missing_frames(frames):
    """帧号断开的地方 → [[缺的首帧, 缺的末帧（含）], …]；连续时为空。"""
    return [[a["frame"] + 1, b["frame"] - 1] for a, b in zip(frames, frames[1:]) if b["frame"] > a["frame"] + 1]


# ───────────────────────── 指标与判定（numpy，不依赖 Blender） ─────────────────────────

def seam_metrics(a, b):
    """两张同尺寸 H×W×3、0–255 的图的逐像素差（RGB 三通道差的平均）。"""
    if a.shape != b.shape:
        raise InputError(f"接缝两侧画幅不同：{a.shape[1]}×{a.shape[0]} 与 {b.shape[1]}×{b.shape[0]}")
    diff = np.abs(a.astype(np.float32) - b.astype(np.float32))
    d = diff.mean(axis=2)
    mse = float((diff ** 2).mean())
    n = d.size
    ordered = np.sort(d.ravel())               # p999 取第 floor(0.999 · n) 个次序统计量（不做插值），与 plan.mjs 的 quantile 一致
    return {
        "meanAbs": round(float(d.mean()), 4),
        "p999": round(float(ordered[min(n - 1, int(0.999 * n))]), 4),
        "ge15Pct": round(float((d >= 15).sum()) / n * 100, 4),
        "le2Pct": round(float((d <= 2).sum()) / n * 100, 4),
        "mse": round(mse, 4),
        "psnrDb": round(10 * np.log10(255 * 255 / mse), 3) if mse > 0 else None,
    }


def _median(values):
    vals = sorted(v for v in values if v is not None)
    if not vals:
        return None
    m = len(vals) >> 1
    return vals[m] if len(vals) % 2 else (vals[m - 1] + vals[m]) / 2


def neighbor_baseline(frames, seam, metrics_of, window=OVERLAP_WINDOW):
    """接缝两侧各取至多 window 对「同节点同后端」的相邻帧（从 f-1→f 与 f+1→f+2 起算），返回中位基准。"""
    index = {f["frame"]: i for i, f in enumerate(frames)}

    def side(start, owner, step):
        out = []
        i = index.get(start)
        if i is None:
            return out
        owns = lambda f: _owner(f) == owner  # noqa: E731
        for _ in range(window):
            j = i + step
            if j < 0 or j >= len(frames):
                break
            a, b = frames[min(i, j)], frames[max(i, j)]
            if b["frame"] != a["frame"] + 1 or not owns(a) or not owns(b):
                break
            m = metrics_of(a, b)
            if m is None:
                break
            out.append(m)
            i = j
        return out

    pairs = side(seam["frame"], seam["left"], -1) + side(seam["next"], seam["right"], +1)
    return {"neighborPairs": len(pairs), "neighborMedian": _median(p["meanAbs"] for p in pairs),
            "ge15Baseline": _median(p["ge15Pct"] for p in pairs)}


def judge_seam(metrics, thresholds):
    """seam_ratio > maxSeamRatio 且 ge15_delta > maxGe15Delta 才算闪跳；基准算不出来记 inconclusive。
    只超了跳变比、ge15 没超（整幅亮度偏移这类）不判闪跳，但标 ratioOnly 提醒人看。"""
    base = metrics.get("neighborMedian")
    ge_base = metrics.get("ge15Baseline")
    seam_ratio = metrics["meanAbs"] / base if base else None
    ge15_delta = metrics["ge15Pct"] - ge_base if ge_base is not None else None
    status = "inconclusive"
    ratio_only = False
    if seam_ratio is not None and ge15_delta is not None:
        over_ratio, over_ge = seam_ratio > thresholds["maxSeamRatio"], ge15_delta > thresholds["maxGe15Delta"]
        status = "fail" if over_ratio and over_ge else "pass"
        ratio_only = over_ratio and not over_ge
    metrics["seamRatio"] = round(seam_ratio, 4) if seam_ratio is not None else None
    metrics["ge15Delta"] = round(ge15_delta, 4) if ge15_delta is not None else None
    metrics["status"] = status
    metrics["ratioOnly"] = ratio_only
    return metrics


# ───────────────────────── OpenEXR 文件头（纯 Python，不依赖 Blender） ─────────────────────────

EXR_MAGIC = b"\x76\x2f\x31\x01"


def _read_cstring(fh, what):
    out = bytearray()
    while True:
        c = fh.read(1)
        if not c:
            raise RuntimeError(f"OpenEXR 头意外结束（读 {what} 时）")
        if c == b"\0":
            return bytes(out)
        out += c


def read_exr_size(path):
    """从 OpenEXR 第一个部件的头里读画幅 (宽, 高)：dataWindow 属性（box2i：xMin yMin xMax yMax，小端 int32）。

    Blender 5.2 懒加载多层 EXR：bpy.data.images.load 之后 ima.size 还是 [0, 0]，拿它定 resolution 会被静默钳成 4×4。
    这里只读文件头（魔数、版本号、一串「名字\\0 类型\\0 长度 数据」属性，空名字结束），不用 OpenEXR 库。
    头坏了、没有 dataWindow 或画幅不是正数都抛 RuntimeError。
    """
    with open(path, "rb") as fh:
        if fh.read(4) != EXR_MAGIC:
            raise RuntimeError(f"不是 OpenEXR 文件（魔数不符）：{os.path.basename(path)}")
        if len(fh.read(4)) != 4:                                 # 版本号 + 标志位（多部件 0x1000、长名 0x400 等），这里不用
            raise RuntimeError(f"OpenEXR 头被截断：{os.path.basename(path)}")
        while True:
            name = _read_cstring(fh, "属性名")
            if not name:                                         # 空属性名 = 这一个部件的头结束
                break
            typ = _read_cstring(fh, "属性类型")
            raw = fh.read(4)
            if len(raw) != 4:
                raise RuntimeError(f"OpenEXR 头被截断（{name.decode('latin-1')} 的长度）：{os.path.basename(path)}")
            (size,) = struct.unpack("<i", raw)
            data = fh.read(size)
            if size < 0 or len(data) != size:
                raise RuntimeError(f"OpenEXR 头被截断（{name.decode('latin-1')} 的数据）：{os.path.basename(path)}")
            if name == b"dataWindow":
                if typ != b"box2i" or size != 16:
                    raise RuntimeError(f"dataWindow 的类型 {typ.decode('latin-1')} / 长度 {size} 不认识：{os.path.basename(path)}")
                x0, y0, x1, y1 = struct.unpack("<iiii", data)
                if x1 < x0 or y1 < y0:
                    raise RuntimeError(f"dataWindow 不是合法矩形（{x0}, {y0}）–（{x1}, {y1}）：{os.path.basename(path)}")
                return x1 - x0 + 1, y1 - y0 + 1
    raise RuntimeError(f"OpenEXR 头里没有 dataWindow：{os.path.basename(path)}")


# ───────────────────────── Blender 5.2 合成器降噪 ─────────────────────────

def _norm(name):
    """插口名归一：小写、去空格，丢掉视图层前缀（'ViewLayer.Denoising Albedo' → 'denoisingalbedo'）。"""
    return "".join(str(name).lower().split()).rsplit(".", 1)[-1]


def find_socket(sockets, candidates, what):
    by_name = {}
    for s in sockets:
        key = _norm(s.name)
        if key not in by_name:
            by_name[key] = s
    for c in candidates:
        sock = by_name.get(_norm(c))
        if sock is not None:
            return sock
    raise RuntimeError(f"合成器节点上找不到 {what} 插口（试过 {candidates}）；现有插口：{[s.name for s in sockets]}")


# Denoise 节点的三个选项：Blender 5.2 起从节点属性改成了输入插口，菜单值也改成首字母大写；旧版仍是全大写的属性。
# 每项记 (名字, 插口名, 属性名, 插口候选值, 属性候选值)，哪个在就用哪个。
DENOISE_OPTIONS = (
    ("hdr", "HDR", ("hdr",), (True,), (True,)),
    ("quality", "Quality", ("quality",), ("Follow Scene", "HIGH"), ("HIGH", "High")),
    ("prefilter", "Prefilter", ("prefilter",), ("Accurate", "ACCURATE"), ("ACCURATE", "Accurate")),
)


def set_input(node, name, values):
    """给节点的输入插口逐个试候选值，读回来一致才算设上（菜单插口的标识符随版本变）。没有这个插口返回 False。"""
    inputs = getattr(node, "inputs", None)
    if inputs is None or name not in inputs:
        return False
    sock = inputs[name]
    for v in values:
        try:
            sock.default_value = v
        except (TypeError, ValueError, RuntimeError):
            continue
        if sock.default_value == v:
            return True
    return False


def set_property(node, names, values):
    """旧版写法：给属性逐个试候选值，读回来一致才算设上。没有这些属性返回 False。"""
    for attr in names:
        if not hasattr(node, attr):
            continue
        for v in values:
            try:
                setattr(node, attr, v)
            except (TypeError, ValueError, RuntimeError):
                continue
            if getattr(node, attr) == v:
                return True
    return False


def set_denoise_options(den):
    """HDR 开、Prefilter 用 Accurate、Quality 跟随场景（场景里定成 HIGH）。

    返回 { 选项: "input" | "property" | None }，写进报告，真机上能看到走的哪条路。
    """
    applied = {}
    for key, socket, attrs, socket_values, attr_values in DENOISE_OPTIONS:
        applied[key] = "input" if set_input(den, socket, socket_values) else "property" if set_property(den, attrs, attr_values) else None
    set_property(den, ("denoiser",), ("OPENIMAGEDENOISE",))
    return applied


def setup_compositor(bpy):
    """空场景（1 个相机、Cycles CPU 1 采样）只为触发合成器；合成器在 GPU 上跑 OIDN。"""
    scene = bpy.context.scene
    r = scene.render
    r.engine = "CYCLES"
    r.resolution_percentage = 100
    r.use_compositing = True
    set_property(r, ("compositor_device",), ("GPU",))
    set_property(r, ("compositor_denoise_device",), ("GPU",))           # 5.2 的合成器降噪设备，旧版没有
    set_property(r, ("compositor_denoise_final_quality",), ("HIGH", "High"))   # Denoise 的 Quality 设 Follow Scene 时由它定
    scene.cycles.device = "CPU"
    scene.cycles.samples = 1
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.use_denoising = False
    if hasattr(scene.cycles, "denoising_use_gpu"):  # 合成器 Denoise 节点同样看它决定 OIDN 用不用 GPU
        scene.cycles.denoising_use_gpu = True
    cam = bpy.data.cameras.new("beiming-oidn-cam")
    cam_ob = bpy.data.objects.new("beiming-oidn-cam", cam)
    scene.collection.objects.link(cam_ob)
    scene.camera = cam_ob

    tree = bpy.data.node_groups.new("BeimingOIDN", "CompositorNodeTree")
    scene.compositing_node_group = tree
    tree.interface.new_socket(name="Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    img_node = tree.nodes.new("CompositorNodeImage")
    img_node.location = (-400, 0)
    den = tree.nodes.new("CompositorNodeDenoise")
    den.location = (0, 0)
    out = tree.nodes.new("NodeGroupOutput")
    out.location = (300, 0)
    options = set_denoise_options(den)
    links = tree.links
    links.new(find_socket(den.outputs, ["Image"], "Denoise 输出"), out.inputs[0])
    return scene, tree, img_node, den, options


def single_image(r):
    """Blender 5.x 的输出先分 media_type（IMAGE / MULTI_LAYER_IMAGE / VIDEO）：写单层 EXR 与 PNG 前先切回 IMAGE；旧版没有这个属性。"""
    s = r.image_settings
    if hasattr(s, "media_type"):
        s.media_type = "IMAGE"


def composite(bpy, scene, out_stem):
    """把合成器结果写成单层 16-bit ZIP EXR；out_stem 不带扩展名。"""
    r = scene.render
    r.filepath = out_stem
    r.use_file_extension = True
    single_image(r)
    r.image_settings.file_format = "OPEN_EXR"
    r.image_settings.color_mode = "RGB"
    r.image_settings.color_depth = "16"
    r.image_settings.exr_codec = "ZIP"
    bpy.ops.render.render(write_still=True, scene=scene.name)
    return out_stem + ".exr"


def write_preview(bpy, scene, exr_path, png_path, args):
    """用场景的视图变换 / look / 曝光把线性 EXR 存成 8 位 PNG 预览（不重跑合成器）。"""
    vs = scene.view_settings
    vs.view_transform = args.view_transform
    try:
        vs.look = args.look
    except TypeError:
        vs.look = "None"
        print(f"警告：视图变换 {args.view_transform} 没有 look {args.look}，改用 None", file=sys.stderr)
    vs.exposure = args.exposure
    r = scene.render
    single_image(r)
    r.image_settings.file_format = "PNG"
    r.image_settings.color_mode = "RGB"
    r.image_settings.color_depth = "8"
    r.image_settings.compression = 15
    img = bpy.data.images.load(exr_path, check_existing=False)
    try:
        img.save_render(png_path, scene=scene)
    finally:
        bpy.data.images.remove(img)
    return png_path


def read_png_rgb(bpy, path):
    """8 位 PNG → H×W×3、0–255 的 float32（pixels 对字节图给的是 原值/255，不做线性化）。"""
    img = bpy.data.images.load(path, check_existing=False)
    try:
        w, h = img.size
        buf = np.empty(len(img.pixels), dtype=np.float32)
        img.pixels.foreach_get(buf)
        return buf.reshape(h, w, -1)[:, :, :3] * 255.0
    finally:
        bpy.data.images.remove(img)


def denoise_one(bpy, scene, tree, img_node, den, src, out_stem, args):
    """一张多层 EXR → 降噪 EXR + PNG 预览。每帧重新接一遍辅助层插口，插口名随 Blender 版本变时报出实际名字。"""
    ima = bpy.data.images.load(src, check_existing=False)
    try:
        img_node.image = ima                      # 多层 EXR 默认取第一个视图层；插口随图片更新成各通道
        links = tree.links
        for src_name, dst_name, what in (("Combined", "Image", "Combined → Denoise.Image"), ("Albedo", "Albedo", "Denoising Albedo → Denoise.Albedo"),
                                         ("Normal", "Normal", "Denoising Normal → Denoise.Normal")):
            out_sock = find_socket(img_node.outputs, {"Combined": ["Image", "Combined"], "Albedo": ["Denoising Albedo", "Albedo"], "Normal": ["Denoising Normal", "Normal"]}[src_name], what)
            in_sock = find_socket(den.inputs, [dst_name], f"Denoise.{dst_name}")
            for l in list(in_sock.links):
                links.remove(l)
            links.new(out_sock, in_sock)
        r = scene.render
        w, h = int(ima.size[0]), int(ima.size[1])
        if w <= 0 or h <= 0:                                     # Blender 5.2 懒加载多层 EXR 时 ima.size 是 [0, 0]：改读文件头
            w, h = read_exr_size(src)
        if w <= 0 or h <= 0:                                     # 绝不把 0 交给 resolution_x / y（Blender 会静默钳成 4×4）
            raise RuntimeError(f"无法从 EXR 读取有效画幅：{os.path.basename(src)}")
        r.resolution_x, r.resolution_y = w, h
        exr_path = composite(bpy, scene, out_stem)
        png_path = write_preview(bpy, scene, exr_path, out_stem + ".png", args)
        return {"exr": exr_path, "png": png_path, "width": w, "height": h}
    finally:
        img_node.image = None
        bpy.data.images.remove(ima)


# ───────────────────────── 主流程 ─────────────────────────

def rel(path, base):
    try:
        return os.path.relpath(path, base).replace(os.sep, "/")
    except ValueError:
        return os.path.basename(path)


def _safe_token(value, fallback=""):
    """清洗文件名/目录片段：只保留安全字符，防止路径穿越与特殊字符冲突。"""
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", str(value or "")).strip("._-")
    return cleaned or fallback


def output_target(kind, item, used):
    """为每条 (kind, frame, nodeId) 派生唯一且安全的降噪输出子目录与无扩展名文件名。"""
    frame_tag = f"f{item['frame']:06d}"
    safe_stem = _safe_token(os.path.splitext(os.path.basename(item["file"]))[0])
    base_name = f"{frame_tag}_{safe_stem}" if safe_stem else frame_tag
    if kind == "frame":
        sub = "denoised"
    else:
        safe_node = _safe_token(item.get("nodeId"), fallback="node")
        sub = os.path.join("denoised", "overlap", safe_node)
    name = base_name
    suffix = 1
    while (sub, name) in used:
        suffix += 1
        name = f"{base_name}_{suffix}"
    used.add((sub, name))
    return sub, name


def run_in_blender(args):
    import bpy  # noqa: PLC0415  只有在 Blender 里才导得到

    manifest = load_manifest(args.manifest)
    out_dir = os.path.abspath(args.out_dir)
    os.makedirs(out_dir, exist_ok=True)
    thresholds = {"maxSeamRatio": args.max_seam_ratio, "maxGe15Delta": args.max_ge15_delta}
    report = {"schemaVersion": 1, "ok": False, "thresholds": thresholds, "blender": bpy.app.version_string, "errors": [], "denoised": [], "seams": [], "overlap": []}
    try:
        import _cycles  # noqa: PLC0415

        report["oidnDevices"] = sorted(_cycles.available_devices("OIDN"))
    except Exception:  # noqa: BLE001  老版本没有这个接口，不影响流程
        report["oidnDevices"] = None

    jobs = [("frame", f) for f in manifest["frames"]] + [("overlap", r | {"frame": o["frame"]}) for o in manifest["overlap"] for r in o["renders"]]
    previews = {}
    failed_keys = set()
    used_outputs = set()
    if not args.skip_denoise:
        scene, tree, img_node, den, options = setup_compositor(bpy)
        report["denoiseOptions"] = options
        for kind, item in jobs:
            sub, out_name = output_target(kind, item, used_outputs)
            os.makedirs(os.path.join(out_dir, sub), exist_ok=True)
            key = (kind, item["frame"], item.get("nodeId"))
            try:
                res = denoise_one(bpy, scene, tree, img_node, den, item["abs"], os.path.join(out_dir, sub, out_name), args)
            except Exception as e:  # noqa: BLE001  单帧失败记下来继续，最后整体按失败退出
                failed_keys.add(key)
                report["errors"].append({"frame": item["frame"], "nodeId": item.get("nodeId"), "file": rel(item["abs"], out_dir), "message": str(e)[:MAX_ERROR_LEN]})
                print(f"错误：第 {item['frame']} 帧（{item.get('nodeId')}）降噪失败：{e}", file=sys.stderr)
                continue
            previews[key] = res["png"]
            report["denoised"].append({"frame": item["frame"], "nodeId": item.get("nodeId"), "backend": item.get("backend"), "kind": kind,
                                       "exr": rel(res["exr"], out_dir), "png": rel(res["png"], out_dir), "width": res["width"], "height": res["height"]})
    elif not args.skip_seams:
        validated = set()

        def validate_preview(p, label):
            if not p:
                raise InputError(f"{label}没有 PNG 预览（--skip-denoise 模式下清单里每帧都要写 preview）")
            if p in validated:
                return
            try:
                read_png_rgb(bpy, p)
            except Exception as e:  # noqa: BLE001
                raise InputError(f"读不了{label}的 PNG 预览 {os.path.basename(p)}：{e}") from e
            validated.add(p)

        for f in manifest["frames"]:
            p = f.get("preview_abs")
            validate_preview(p, f"第 {f['frame']} 帧（{f.get('nodeId')}）")
            previews[("frame", f["frame"], f.get("nodeId"))] = p
        for o in manifest["overlap"]:
            for r in o["renders"]:
                p = r.get("preview_abs")
                validate_preview(p, f"重叠校准帧 f{o['frame']}（{r.get('nodeId')}）")
                previews[("overlap", o["frame"], r.get("nodeId"))] = p

    if not args.skip_seams:
        frames = manifest["frames"]
        cache = OrderedDict()

        def load_preview(key):
            if key in cache:
                cache.move_to_end(key)
                return cache[key]
            arr = read_png_rgb(bpy, previews[key])
            cache[key] = arr
            if len(cache) > PREVIEW_CACHE_LIMIT:
                cache.popitem(last=False)
            return arr

        def png_of(f):
            key = ("frame", f["frame"], f.get("nodeId"))
            if key not in previews:
                if key in failed_keys:
                    raise _DenoiseMissingError(f"第 {f['frame']} 帧（{f.get('nodeId')}）降噪失败，缺少 PNG 预览")
                raise InputError(f"第 {f['frame']} 帧没有 PNG 预览可供核验接缝（先降噪，或在清单里写 preview）")
            return load_preview(key)

        def metrics_of(a, b):
            try:
                return seam_metrics(png_of(a), png_of(b))
            except _DenoiseMissingError:
                return None

        gaps = missing_frames(frames)
        if gaps:
            report["missingFrames"] = gaps
        for seam in seam_boundaries(frames):
            a, b = frames[[f["frame"] for f in frames].index(seam["frame"])], frames[[f["frame"] for f in frames].index(seam["next"])]
            try:
                metrics = seam_metrics(png_of(a), png_of(b))
            except _DenoiseMissingError as e:
                report["seams"].append({**seam, "status": "error", "error": str(e), "seamRatio": None, "ge15Delta": None, "ratioOnly": False})
                continue
            metrics.update(neighbor_baseline(frames, seam, metrics_of))
            metrics.update(seam)
            report["seams"].append(judge_seam(metrics, thresholds))
        for o in manifest["overlap"]:
            items = []
            for r in o["renders"]:
                key = ("overlap", o["frame"], r.get("nodeId"))
                if key in previews:
                    items.append((r, load_preview(key)))
            entry = {"frame": o["frame"], "pairs": []}
            for (ra, aa), (rb, ab) in zip(items, items[1:]):
                m = seam_metrics(aa, ab)
                entry["pairs"].append({"left": {"nodeId": ra.get("nodeId"), "backend": ra.get("backend")}, "right": {"nodeId": rb.get("nodeId"), "backend": rb.get("backend")}, **m})
            report["overlap"].append(entry)

    # 与 cli.mjs 的 finishSeams 同一口径：闪跳、缺帧、算不出基准（inconclusive）都按契约不通过退出 4；单帧降噪失败退出 1
    failed = [s for s in report["seams"] if s["status"] == "fail"]
    gaps = report.get("missingFrames") or []
    inconclusive = sum(1 for s in report["seams"] if s["status"] == "inconclusive")
    report["ok"] = not report["errors"] and not failed and not gaps and not inconclusive
    report["summary"] = {"frames": len(manifest["frames"]), "denoised": len(report["denoised"]), "seams": len(report["seams"]),
                         "seamsFailed": len(failed), "seamsInconclusive": inconclusive, "missingFrames": sum(g[1] - g[0] + 1 for g in gaps),
                         "overlapPairs": sum(len(o["pairs"]) for o in report["overlap"]), "errors": len(report["errors"])}
    return report, (1 if report["errors"] else 0 if report["ok"] else 4)


def finish(code):
    """Blender 把脚本的任何异常都映射成 --python-exit-code 那一个码，所以带着精确退出码直接结束进程。"""
    sys.stdout.flush()
    sys.stderr.flush()
    if "bpy" in sys.modules:
        os._exit(code)
    sys.exit(code)


def emit(report, path):
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if path:
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text + "\n")
    print(text)


def main(argv):
    args = parse_args(argv)
    if "bpy" not in sys.modules:
        print("错误：这个脚本要在 Blender 里运行（blender -b --factory-startup --python-exit-code 1 --python oidn_denoise.py -- …）；"
              "没有 Blender 时用 node tools/blender-farm/cli.mjs check-seams 读 PNG 预览核验接缝。", file=sys.stderr)
        return 3
    try:
        report, code = run_in_blender(args)
    except InputError as e:
        print(f"错误：{e}", file=sys.stderr)
        return 3
    except Exception as e:  # noqa: BLE001  其它失败按 1 退出，报告里写明原因
        print(f"错误：{type(e).__name__}: {e}", file=sys.stderr)
        return 1
    emit(report, args.seam_report or args.report)
    return code


if __name__ == "__main__":
    # Blender 把 `--` 之后的参数原样留给脚本；直接用 python3 跑（只为自检纯函数路径）时没有 `--`
    finish(main(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]))
