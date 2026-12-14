// 来源：本文件参考 肖雄 sy-style-100 固定快照里 11-bauhaus 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/11-bauhaus/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams, stageOf } from '../../_style-lib/card-kit.mjs';
import { mat4, vec3 } from '../../_style-lib/math3d.mjs';
import { clamp, easeInOutSine, lerp } from '../../_style-lib/noise.mjs';

// 原色构成海报 · 数据侧：一张原色海报被拆成十七块胶合板，按不同远近挂在画室里。
// 每块板的位置和大小都按「离对齐机位多远」等比放大，所以只有站在那一个机位、用那一个焦距看，
// 碎片才会拼回设计稿；镜头从斜上方绕过来，第 13 拍落位，之后字母板、题字、印章依次上版。

export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
export const BEAT = 0.5; // 120 BPM
export const LOCK_AT = 13 * BEAT; // 6.5 s：唯一的对齐机位
export const LEAD = 0.12; // 翻板在拍点前一点起动，拍点上落定
export const LENS = 2; // 对齐时的焦距，单位是画面半高
export const EYE_Z = 7;
export const PIVOT_R = 6.9; // 绕行中心到对齐机位的距离，落在雕塑中部
export const WALL_Z = EYE_Z - 10.2;
export const FLOOR_Y = -5.4;
export const PLY_HALF = 0.032; // 板厚的一半（世界单位，不随远近放大）
export const SHEET = Object.freeze({ hw: 1.62, hh: 0.94 }); // 裁切角标所在的版心
export const KEY_LIGHT = Object.freeze(vec3.norm([-0.38, 0.5, 0.78])); // 指向光源，偏正面，影子紧贴着板

// 字母板、题字、印章的上版时刻
export const TAGLINE_AT = 8.25;
export const STAMP_AT = 8.5;

/** 渲染器给了交付帧率就跟着它走，否则按本卡原生 30 fps 换算时间。 */
export function rateOf(ctx) {
  const f = Number(ctx?.fps);
  return Number.isFinite(f) && f > 0 ? f : NATIVE_FPS;
}

// —— 设计稿：对齐机位看到的版面，x 向右、y 向上，单位是画面半高（版心约 ±1.6 × ±0.92） ——
// role 是漆色职责；cue 是翻进来的拍号，null 表示开场就挂着；depth 是离对齐机位的距离。
const P = (name, role, at, depth, cue, form) => ({ name, role, at: Object.freeze(at), depth, cue, form: Object.freeze(form) });
const RAW_PLATES = [
  P('sea-west', 'ink', [-1.0, -0.3], 6.0, null, { kind: 'bar', hw: 0.5, hh: 0.016 }),
  P('sea-mid', 'ink', [0.05, -0.3], 7.7, null, { kind: 'bar', hw: 0.55, hh: 0.016 }),
  P('sea-east', 'ink', [1.05, -0.3], 5.3, 6, { kind: 'bar', hw: 0.45, hh: 0.016 }),
  P('back-west', 'blue', [-0.4, -0.284], 5.7, null, { kind: 'wedge', r: 0.6, from: 0.5, to: 1 }),
  P('back-east', 'blue', [-0.4, -0.284], 7.9, 3, { kind: 'wedge', r: 0.6, from: 0, to: 0.5 }),
  P('eye', 'yellow', [-0.7, -0.12], 5.1, 5, { kind: 'wedge', r: 0.052, from: 0, to: 2 }),
  P('fluke', 'yellow', [0.4533, -0.1563], 6.6, 4, { kind: 'poly', pts: [[-0.2533, -0.1277], [0.1267, -0.1277], [0.1267, 0.2563]] }),
  P('sun-west', 'red', [0.98, 0.4], 7.0, 2, { kind: 'wedge', r: 0.32, from: 0.5, to: 1.5 }),
  P('sun-east', 'red', [0.98, 0.4], 5.45, null, { kind: 'wedge', r: 0.32, from: -0.5, to: 0.5 }),
  P('halo', 'ink', [0.98, 0.4], 8.5, null, { kind: 'ring', r: 0.45, w: 0.008 }),
  P('spout', 'ink', [-0.4, 0.53], 6.3, 7, { kind: 'beads', n: 4, step: 0.11, r: 0.028 }),
  P('gust', 'red', [-1.1, 0.63], 4.9, null, { kind: 'bar', hw: 0.4, hh: 0.0075, ang: 0.62 }),
  P('block', 'blue', [1.18, -0.64], 7.3, 8, { kind: 'bar', hw: 0.22, hh: 0.22 }),
  P('corner', 'ink', [-1.52, -0.88], 8.1, null, { kind: 'wedge', r: 0.21, from: 0, to: 0.5 }),
  P('glyph-k', 'ink', [-0.98, -0.64], 6.15, 14, { kind: 'glyph', ch: 'K' }),
  P('glyph-u', 'ink', [-0.66, -0.64], 6.8, 15, { kind: 'glyph', ch: 'U' }),
  P('glyph-n', 'ink', [-0.34, -0.64], 5.85, 16, { kind: 'glyph', ch: 'N' }),
];
// 翻转方向左右交替，看上去像一页页翻进来
export const PLATES = Object.freeze(RAW_PLATES.map((p, i) => Object.freeze({ ...p, i, side: i % 2 ? 1 : -1 })));

// —— 设计稿形状 → 轮廓环（相对锚点，逆时针；环形的内环顺时针，按奇偶规则填） ——
const ARC_STEPS = 72;
function arcLoop(r, from, to, withCenter) {
  const n = Math.max(6, Math.round(ARC_STEPS * Math.abs(to - from) / 2));
  const pts = withCenter ? [[0, 0]] : [];
  for (let s = 0; s <= n; s++) {
    const a = Math.PI * (from + (to - from) * (s / n));
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return pts;
}
function slab(x0, y0, x1, y1) {
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}
// 竖向斜笔：上下两端都是水平切口，宽度按水平方向量
function slant(xb, yb, xt, yt, w) {
  return [[xb - w / 2, yb], [xb + w / 2, yb], [xt + w / 2, yt], [xt - w / 2, yt]];
}
const GLYPH_H = 0.15;
const GLYPH_W = 0.11;
const GLYPH_S = 0.058;
function glyphLoops(ch) {
  const h = GLYPH_H, w = GLYPH_W, s = GLYPH_S;
  if (ch === 'K') {
    return [slab(-w, -h, -w + s, h), slant(-w + s * 0.7, -0.02, w - 0.02, h, 0.075), slant(w - 0.01, -h, -0.03, 0.03, 0.075)];
  }
  if (ch === 'N') {
    return [slab(-w, -h, -w + s, h), slab(w - s, -h, w, h), slant(w - s * 0.5, -h, -w + s * 0.5, h, 0.072)];
  }
  // U：两根竖笔接一段半圆环，单个凹多边形
  const yc = -h + w;
  const outer = arcLoop(w, 1, 2, false);
  const inner = arcLoop(w - s, 2, 1, false);
  return [[[-w, h], ...outer.map(([x, y]) => [x, y + yc]), [w, h], [w - s, h], ...inner.map(([x, y]) => [x, y + yc]), [-w + s, h]]];
}
function ccw(loop) {
  let a = 0;
  for (let i = 0; i < loop.length; i++) {
    const [x0, y0] = loop[i];
    const [x1, y1] = loop[(i + 1) % loop.length];
    a += x0 * y1 - x1 * y0;
  }
  return a >= 0 ? loop : [...loop].reverse();
}
export function outlineOf(form) {
  switch (form.kind) {
    case 'bar': {
      const c = Math.cos(form.ang ?? 0), s = Math.sin(form.ang ?? 0);
      return [slab(-form.hw, -form.hh, form.hw, form.hh).map(([x, y]) => [x * c - y * s, x * s + y * c])];
    }
    case 'wedge': {
      const full = Math.abs(form.to - form.from) >= 2;
      return [ccw(arcLoop(form.r, form.from, form.to, !full))];
    }
    case 'ring': {
      const o = ccw(arcLoop(form.r + form.w, 0, 2, false));
      return [o, [...ccw(arcLoop(form.r - form.w, 0, 2, false))].reverse()];
    }
    case 'beads': {
      const y0 = -form.step * (form.n - 1) / 2;
      return Array.from({ length: form.n }, (_, k) => ccw(arcLoop(form.r, 0, 2, false)).map(([x, y]) => [x, y + y0 + k * form.step]));
    }
    case 'poly':
      return [ccw(form.pts.map((p) => [...p]))];
    case 'glyph':
      return glyphLoops(form.ch).map(ccw);
    default:
      throw new Error(`${card.id}: unknown plate form ${form.kind}`);
  }
}
export const OUTLINES = Object.freeze(PLATES.map((p) => Object.freeze(outlineOf(p.form).map((l) => Object.freeze(l.map((q) => Object.freeze(q)))))));

// —— 动作 ——
// 从 0 走到 1 的阻尼弹簧（略带过冲），u 是起动后的秒数
function spring(u, omega, zeta) {
  if (u <= 0) return 0;
  const wd = omega * Math.sqrt(1 - zeta * zeta);
  return 1 - Math.exp(-zeta * omega * u) * (Math.cos(wd * u) + (zeta * omega / wd) * Math.sin(wd * u));
}

export function cueTime(p) {
  return p.cue === null ? null : p.cue * BEAT - LEAD;
}

/** 一块板在 t 秒时的翻转角（绕自身竖轴）、缩放和下落量（设计稿单位）。 */
export function plateMotion(p, t) {
  const t0 = cueTime(p);
  if (t0 === null) return { shown: true, turn: 0, grow: 1, lift: 0 };
  const u = t - t0;
  if (u < 0) return { shown: false, turn: p.side * Math.PI / 2, grow: 0.6, lift: 0.24 };
  return {
    shown: true,
    turn: p.side * (Math.PI / 2) * (1 - spring(u, 12, 0.55)),
    grow: lerp(0.6, 1, spring(u, 15, 0.6)),
    lift: 0.24 * (1 - spring(u, 11, 0.7)),
  };
}

/** 环绕机位：开场在右上方斜看，先慢后快、最后缓缓落进对齐机位，落位时轻震一下，之后只推焦距。 */
export function cameraAt(t, orbitDeg) {
  const u = clamp(t / LOCK_AT, 0, 1);
  const e = easeInOutSine(Math.pow(u, 0.8));
  const swing = (orbitDeg * Math.PI / 180) * (1 - e);
  const tilt = 0.22 * (1 - e);
  const radius = lerp(8.4, PIVOT_R, e);
  const target = [lerp(2, 0, e), lerp(1, 0, e), EYE_Z - PIVOT_R];
  const eye = [
    target[0] + radius * Math.sin(swing) * Math.cos(tilt),
    target[1] + radius * Math.sin(tilt),
    target[2] + radius * Math.cos(swing) * Math.cos(tilt),
  ];
  let lens = lerp(1.6, LENS, e);
  let jolt = 0;
  if (t > LOCK_AT) {
    const k = t - LOCK_AT;
    lens = LENS * (1 + 0.042 * easeInOutSine(clamp(k / (DURATION_SEC - LOCK_AT), 0, 1)));
    jolt = Math.exp(-k * 17) * Math.sin(k * 64) * 0.014;
    eye[0] += jolt;
    eye[1] -= jolt * 0.6;
    target[0] += jolt;
    target[1] -= jolt * 0.6;
  }
  return { eye, target, roll: -0.065 * (1 - e), lens, e, jolt };
}

/** 景深光圈：绕行时开大，落位前 1.3 秒收到零。 */
export function apertureAt(t) {
  return 1 - easeInOutSine(clamp((t - (LOCK_AT - 1.3)) / 1.3, 0, 1));
}

// —— 几何：板的世界位置与视图投影（comp 侧和自测共用） ——
export function plateFrame(p, m) {
  const s = p.depth / LENS; // 世界单位 / 设计稿单位
  const cs = Math.cos(m.turn), sn = Math.sin(m.turn);
  return {
    c: [p.at[0] * s, (p.at[1] + m.lift) * s, EYE_Z - p.depth],
    k: s * m.grow,
    right: [cs, 0, -sn],
    normal: [sn, 0, cs],
  };
}
export function platePoint(fr, q, w = 0) {
  return [
    fr.c[0] + fr.right[0] * q[0] * fr.k + fr.normal[0] * w,
    fr.c[1] + q[1] * fr.k,
    fr.c[2] + fr.right[2] * q[0] * fr.k + fr.normal[2] * w,
  ];
}
/** 视图：世界点 → 相机空间（z 朝前为正）→ 设计稿单位或像素。 */
export function makeView(cam, W, H) {
  const view = mat4.mul(mat4.rotateZ(cam.roll), mat4.lookAt(cam.eye, cam.target, [0, 1, 0]));
  const half = H / 2;
  return {
    eye: cam.eye,
    toCam(p) {
      const q = mat4.transformPoint(view, p);
      return [q[0], q[1], -q[2]];
    },
    toUv: (c) => [(c[0] / c[2]) * cam.lens, (c[1] / c[2]) * cam.lens],
    toPx: (c) => [W / 2 + (c[0] / c[2]) * cam.lens * half, H / 2 - (c[1] / c[2]) * cam.lens * half],
    uvToPx: (u, v) => [W / 2 + u * half, H / 2 - v * half],
  };
}

export function evaluate(ctx = {}, params = {}, f = 0, _dt = 0) {
  const resolved = resolveStyleParams(card, params);
  const fps = rateOf(ctx);
  const frame = Number.isFinite(f) ? f : 0;
  const t = clamp(frame / fps, 0, DURATION_SEC); // 只认帧号，乱序求值也一样
  const stage = stageOf(t, DURATION_SEC);
  const cam = cameraAt(t, resolved.orbitDeg);
  const plates = PLATES.map((p) => {
    const m = plateMotion(p, t);
    return { name: p.name, shown: m.shown, turn: m.turn, grow: m.grow, lift: m.lift };
  });
  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/primary-form-sheet', fps: NATIVE_FPS }),
      frame,
      t,
      u: stage.u,
      act: stage.act,
      beat: Math.floor(t / BEAT + 1e-9),
      locked: t >= LOCK_AT,
      cam,
      aperture: apertureAt(t),
      zoom: cam.lens / LENS,
      plates,
      tagline: clamp((t - TAGLINE_AT) / 0.3, 0, 1),
      stamp: clamp((t - STAMP_AT) / 0.14, 0, 1),
      crop: clamp((t - STAMP_AT) / 0.2, 0, 1),
      params: resolved,
    },
  };
}
