// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 ink-wash 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/ink-wash/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 宣纸晕染：整幅逐像素水墨渲染，外加把任意画面转成宣纸水墨的像素滤镜。
// 一笔 = 中线 × 提按曲线 × 若干鬃毛；每根鬃毛的墨量沿笔画按指数耗尽，墨量低于纸面拦墨门槛处断开，就是飞白。
// 两层墨：干层只受纸纹颗粒；湿层在合成时晕出纤维状毛边、在湿区内缘积一道水线。墨按浓度由冷灰到暖黑，透射乘在纸上。
// 合成顺序：宣纸（锚定在画面上）→ 远山清墨 → 干层与湿层 → 朱红（船灯、印章）→ 暗角。全程纯 JS，不用字体、不用 WebGL。
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { CARD_ID, PARAMS_SPEC, RING_LIFE, SCROLL_H, SCROLL_W, evaluate } from './evaluate.mjs';

/** 五档墨色（不透明度）：焦、浓、重、淡、清。 */
export const INK_TONES = Object.freeze({ scorched: 0.94, dense: 0.8, heavy: 0.58, pale: 0.32, clear: 0.14 });
const TONE = INK_TONES;
/** 墨的两端透射色：淡处冷灰，浓处暖黑。 */
const COOL_GREY = [0.5, 0.535, 0.57];
const WARM_BLACK = [0.09, 0.078, 0.07];

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const unit = (hex, fb) => parseHexColor(hex, fb).map((x) => x / 255);

/** 浓度 d 处的墨色（整块盖满时的透射色），d ∈ [0, 1]。 */
export function inkColorAt(d) {
  const m = Math.pow(clamp01(d), 0.8);
  return [0, 1, 2].map((c) => COOL_GREY[c] + (WARM_BLACK[c] - COOL_GREY[c]) * m);
}

// ───────────────────────── 平滑噪声：128 格点表、五次插值 ─────────────────────────
const G = 128;
const GM = G - 1;
let GRID_TABLE = null;
function gridTable() {
  if (!GRID_TABLE) {
    GRID_TABLE = new Float32Array(G * G);
    for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) GRID_TABLE[j * G + i] = hash2d(i, j, 52711);
  }
  return GRID_TABLE;
}
/** 二维平滑噪声，[0, 1]。 */
function soft(x, y) {
  const T = GRID_TABLE ?? gridTable();
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const x0 = xi & GM, y0 = yi & GM, x1 = (x0 + 1) & GM, y1 = (y0 + 1) & GM;
  const a = T[y0 * G + x0], b = T[y0 * G + x1], c = T[y1 * G + x0], d = T[y1 * G + x1];
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
/** 沿一条线的一维噪声，[0, 1]。 */
const along = (seed, s) => soft(s, seed * 5.17 + 0.37);

// ───────────────────────── 宣纸与远山：按画面坐标算一次、缓存 ─────────────────────────
let SHEET = null;
/**
 * 整幅宣纸：base 纸色倍率（云絮斑驳 + 长纤维 + 纸浆碎屑），grain 细颗粒，fibre 晕染走向，drift 低频起伏（化雾与雾带用）。
 * 远山：far / mid 两条山脊（每列一个高度）与山脚雾带。
 */
export function scrollSheet() {
  if (SHEET) return SHEET;
  const n = SCROLL_W * SCROLL_H;
  const base = new Float32Array(n), grain = new Float32Array(n), fibre = new Float32Array(n), drift = new Float32Array(n);
  const c60 = 0.5, s60 = 0.866, c125 = -0.574, s125 = 0.819;
  for (let y = 0, i = 0; y < SCROLL_H; y++) {
    for (let x = 0; x < SCROLL_W; x++, i++) {
      const cloud = 0.62 * soft(x / 150 + 11.3, y / 150 + 4.1) + 0.38 * soft(x / 47 + 29.9, y / 47 + 70.4);
      // 三个方向的长纤维：沿纤维方向拉长的噪声，只取最亮的一截。
      const f1 = soft(x / 46 + 3.7, y / 1.7 + 91.2);
      const u2 = x * c60 + y * s60, v2 = -x * s60 + y * c60;
      const f2 = soft(u2 / 38 + 55.5, v2 / 1.5 + 12.8);
      const u3 = x * c125 + y * s125, v3 = -x * s125 + y * c125;
      const f3 = soft(u3 / 42 + 17.1, v3 / 1.6 + 44.6);
      // 纤维只在一段一段的地方露出来，不连成网格。
      const patch = smoothstep(0.58, 0.8, soft(x / 70 + 13.3, y / 70 + 61.7));
      const strand = smoothstep(0.86, 0.97, Math.max(f1, f2 * 0.97, f3 * 0.95)) * patch;
      const fleck = hash2d(x >> 1, y >> 1, 9133) < 0.0011 ? 1 : 0;
      base[i] = (0.956 + 0.07 * cloud) * (1 + 0.016 * strand) * (1 - 0.07 * fleck);
      grain[i] = 0.58 * soft(x / 1.35 + 7.7, y / 1.35 + 2.2) + 0.42 * soft(x / 3.2 + 41.4, y / 3.2 + 18.6);
      fibre[i] = 0.5 * f1 + 0.3 * soft(x / 9 + 66.6, y / 9 + 6.6) + 0.2 * strand;
      drift[i] = 0.55 * soft(x / 92 + 81.1, y / 92 + 33.3) + 0.3 * soft(x / 33 + 5.9, y / 33 + 47.2) + 0.15 * soft(x / 11 + 23.4, y / 11 + 88.8);
    }
  }
  const ridgeFar = new Float32Array(SCROLL_W), ridgeMid = new Float32Array(SCROLL_W), midEnds = new Float32Array(SCROLL_W);
  const farPeaks = [[110, 66, 95], [330, 104, 125], [540, 78, 105], [720, 128, 115], [910, 86, 100], [1100, 118, 135], [1240, 72, 85]];
  const midPeaks = [[820, 64, 58], [965, 118, 72], [1135, 92, 82], [1265, 56, 60]];
  const peakHeight = (peaks, x) => {
    let h = 0;
    for (const [xc, ph, w] of peaks) h = Math.max(h, ph * Math.exp(-Math.pow(Math.abs(x - xc) / w, 1.35)));
    return h;
  };
  for (let x = 0; x < SCROLL_W; x++) {
    const rough = 9 * (soft(x / 24 + 3.3, 7.1) - 0.5) + 4 * (soft(x / 7.5 + 9.9, 1.3) - 0.5);
    ridgeFar[x] = 862 - peakHeight(farPeaks, x) - rough;
    ridgeMid[x] = 906 - peakHeight(midPeaks, x) - 0.8 * rough;
    midEnds[x] = smoothstep(740, 830, x);
  }
  SHEET = { base, grain, fibre, drift, ridgeFar, ridgeMid, midEnds };
  return SHEET;
}

// ───────────────────────── 笔：提按曲线与鬃毛 ─────────────────────────
/** 提按曲线：s 为归一化弧长，返回笔宽倍率。 */
const PRESS_SHAPES = {
  // 两头尖：游丝、山脊线、墨圈
  spindle: (s) => Math.pow(Math.sin(Math.PI * clamp01(s * 0.94 + 0.03)), 0.55),
  // 藏锋入笔、行笔渐提、出锋收细
  press: (s) => (0.55 + 0.45 * Math.min(1, s / 0.08)) * (1 - 0.82 * Math.pow(s, 1.7)),
  // 由轻到重、末端略收：捺、竖弯钩
  sweep: (s) => (0.3 + 0.7 * Math.pow(Math.min(1, s / 0.78), 1.3)) * (s > 0.86 ? 1 - ((s - 0.86) / 0.14) * 0.65 : 1),
  // 头重尾尖：点、撇、皴、羽
  head: (s) => Math.pow(1 - s, 0.62) * Math.min(1, 0.62 + s * 7),
  // 侧锋斧劈：落笔方、略收、不出尖
  wedge: (s) => (1 - 0.55 * Math.pow(s, 1.3)) * Math.min(1, 0.7 + s * 6),
  // 匀速中锋：桩、缆、钓线
  even: (s) => Math.min(1, 0.6 + s * 9) * Math.min(1, 0.6 + (1 - s) * 9),
};

function catmull(pts, per) {
  if (pts.length < 3) {
    const [a, b] = [pts[0], pts[pts.length - 1]];
    return Array.from({ length: per + 1 }, (_, k) => [a[0] + ((b[0] - a[0]) * k) / per, a[1] + ((b[1] - a[1]) * k) / per]);
  }
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let k = 0; k < per; k++) {
      const t = k / per, t2 = t * t, t3 = t2 * t;
      const w0 = -0.5 * t3 + t2 - 0.5 * t, w1 = 1.5 * t3 - 2.5 * t2 + 1, w2 = -1.5 * t3 + 2 * t2 + 0.5 * t, w3 = 0.5 * t3 - 0.5 * t2;
      out.push([w0 * p0[0] + w1 * p1[0] + w2 * p2[0] + w3 * p3[0], w0 * p0[1] + w1 * p1[1] + w2 * p2[1] + w3 * p3[1]]);
    }
  }
  out.push(pts[pts.length - 1].slice());
  return out;
}

/**
 * 把一笔的描述整理成等弧长采样与鬃毛表（建一次、可反复画）。
 * spec: { path, width, tone, dry, wet, shape, side, hairs, key, boil, ref }
 */
export function prepStroke(spec) {
  const dense = catmull(spec.path, 10);
  const cum = [0];
  for (let i = 1; i < dense.length; i++) cum.push(cum[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
  const len = Math.max(1e-3, cum[cum.length - 1]);
  const step = Math.max(1.1, spec.width * 0.22);
  const n = Math.max(2, Math.min(900, Math.ceil(len / step) + 1));
  const xs = new Float32Array(n), ys = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++) {
    const s = (len * i) / (n - 1);
    while (j < dense.length - 2 && cum[j + 1] < s) j++;
    const seg = cum[j + 1] - cum[j] || 1e-6;
    const u = Math.min(1, Math.max(0, (s - cum[j]) / seg));
    xs[i] = dense[j][0] + (dense[j + 1][0] - dense[j][0]) * u;
    ys[i] = dense[j][1] + (dense[j + 1][1] - dense[j][1]) * u;
  }
  const key = spec.key ?? 1;
  const dry = spec.dry ?? 0.3;
  const nb = spec.hairs ?? Math.round(Math.min(48, Math.max(6, spec.width * 0.45)));
  const hairs = [];
  for (let j = 0; j < nb; j++) {
    const h1 = hash1d(j * 3 + 1, key), h2 = hash1d(j * 3 + 2, key), h3 = hash1d(j * 3 + 3, key);
    const edgeness = Math.abs((j + 0.5) / nb - 0.5) * 2;
    hairs.push({
      load: 1 - 0.38 * edgeness * (0.4 + 0.8 * h1), // 笔肚墨多，两边鬃毛先干
      gain: 0.62 + 0.38 * h2,
      phase: h3 * 400 + j * 7.3,
      scale: Math.max(7, spec.width * 1.25) * (0.55 + 1.5 * hash1d(j + 77, key)),
      shift: (h1 - 0.5) * 0.4,
    });
  }
  return {
    xs, ys, n, len,
    ref: spec.ref ?? len,
    width: spec.width,
    tone: spec.tone ?? TONE.dense,
    dry,
    wet: !!spec.wet,
    shape: PRESS_SHAPES[spec.shape ?? 'press'],
    side: spec.side ?? 0,
    rough: spec.rough ?? (dry > 0.25 ? 0.13 : 0.06),
    boil: !!spec.boil,
    key,
    hairs,
    nb,
  };
}

/** 一像素处的墨量：s 沿笔归一化弧长，o 横向 [-1, 1]，hw 屏幕半宽，dry 有效枯度。 */
function inkAt(P, s, o, hw, dry) {
  const ao = o < 0 ? -o : o;
  const feather = Math.max(1.3 / hw, P.wet ? 0.3 : 0.09);
  let edge = (1.02 - ao) / feather;
  if (edge <= 0) return 0;
  if (edge > 1) edge = 1;
  else edge = edge * edge * (3 - 2 * edge);
  // 鬃毛排得不匀：横向位置按笔自己的噪声扭一下，避免梳子一样的等距条纹。
  const q = (o * 0.5 + 0.5) * P.nb + 0.9 * (along(P.key + 5.5, o * 2.3) - 0.5);
  let j = Math.floor(q);
  if (j < 0) j = 0;
  else if (j >= P.nb) j = P.nb - 1;
  const hr = P.hairs[j];
  let fr = q - j + hr.shift;
  fr -= Math.floor(fr);
  const ridge = 1 - 0.85 * (2 * fr - 1) * (2 * fr - 1);
  // 鬃毛墨量按指数耗尽；纸面拦墨门槛随枯度抬高，并按长尺度噪声起伏。
  const reservoir = hr.load * Math.exp(-dry * 1.4 * s);
  const sw = s * P.ref;
  // 拦墨门槛：一半跟着相邻几根鬃毛一起起伏（笔锋分叉成几束），一半是每根自己的长断口。
  const clump = soft(o * 2.6 + P.key * 0.37, sw / (hr.scale * 1.6) + P.key * 0.11);
  const gate = dry * (0.18 + 0.34 * clump + 0.3 * along(hr.phase, sw / hr.scale) + 0.12 * along(hr.phase + 19.1, sw / (hr.scale * 0.2)));
  let on = (reservoir - gate + 0.05) / 0.1;
  on = on < 0 ? 0 : on > 1 ? 1 : on * on * (3 - 2 * on);
  const body = Math.pow(1 - dry, 1.5) * (1 - 0.35 * dry * s);
  // 鬃毛条纹的深浅差随枯度变大：湿笔几乎是一整片，枯笔才一根根分开。
  const groove = 0.12 + 0.55 * dry;
  const dense = body + (1 - body) * on * (1 - groove * (1 - ridge)) * hr.gain;
  let lat = 1;
  if (P.side) {
    const k = o * P.side;
    lat = 0.48 + 0.52 * smoothstep(-0.9, 0.45, k);
  }
  return P.tone * edge * lat * dense;
}

// ───────────────────────── 画布缓冲 ─────────────────────────
export function makeDesk(W, H) {
  const n = W * H;
  return {
    W, H, n,
    dryL: new Float32Array(n),
    wetL: new Float32Array(n),
    redL: new Float32Array(n),
    scratch: new Float32Array(n),
    mark: new Uint32Array(n),
    stamp: 0,
    touched: new Int32Array(n),
    nTouched: 0,
    blurA: new Float32Array(n),
    blurB: new Float32Array(n),
    tmp: new Float32Array(n),
    out: new Uint8ClampedArray(n * 4),
    wx: new Float32Array(W),
    wy: new Float32Array(H),
  };
}

/** 视图：画面坐标 → 屏幕像素；place 是局部坐标 → 画面坐标的仿射（位置、旋转、缩放）。 */
export function makeView(desk, cam) {
  const S = (cam.s * desk.W) / SCROLL_W;
  // 每列、每行像素中心对应的画面坐标，纸纹与晕染都按它取样。
  for (let x = 0; x < desk.W; x++) desk.wx[x] = (x + 0.5 - desk.W / 2) / S + cam.cx;
  for (let y = 0; y < desk.H; y++) desk.wy[y] = (y + 0.5 - desk.H / 2) / S + cam.cy;
  return {
    S,
    cam,
    sx: (x) => (x - cam.cx) * S + desk.W / 2,
    sy: (y) => (y - cam.cy) * S + desk.H / 2,
    worldX: (px) => (px - desk.W / 2) / S + cam.cx,
    worldY: (py) => (py - desk.H / 2) / S + cam.cy,
  };
}
const placeAt = (x, y, k = 1, rot = 0) => ({ x, y, k, c: Math.cos(rot) * k, s: Math.sin(rot) * k });
const IDENT = placeAt(0, 0, 1, 0);
const mapX = (pl, x, y) => pl.x + pl.c * x - pl.s * y;
const mapY = (pl, x, y) => pl.y + pl.s * x + pl.c * y;

function beginStamp(desk) {
  desk.stamp = (desk.stamp + 1) >>> 0;
  if (desk.stamp === 0) { desk.mark.fill(0); desk.stamp = 1; }
  desk.nTouched = 0;
}
function deposit(desk, i, v) {
  if (desk.mark[i] !== desk.stamp) {
    desk.mark[i] = desk.stamp;
    desk.scratch[i] = v;
    desk.touched[desk.nTouched++] = i;
  } else if (v > desk.scratch[i]) desk.scratch[i] = v;
}
/** 一笔画完后整笔上纸：透射相乘（叠墨变深但永远到不了纯黑）。 */
function flush(desk, layer, gain, keep) {
  const { touched, scratch } = desk;
  for (let k = 0; k < desk.nTouched; k++) {
    const i = touched[k];
    let v = scratch[i] * gain;
    if (keep) v *= keep(i);
    if (v > 0.995) v = 0.995;
    if (v > 0) layer[i] = 1 - (1 - layer[i]) * (1 - v);
  }
}

/**
 * 画一笔：沿中线的每一段是一块斜接四边形，四边形内每个像素按到这段中线的距离取横向位置，
 * 再查这一处鬃毛的墨。done 是画到几成（只截断、不重采样，所以飞白不会爬动）。
 */
export function drawStroke(desk, view, P, o) {
  const done = o.done ?? 1;
  if (done <= 0) return;
  const pl = o.place ?? IDENT;
  const dry = Math.min(0.97, P.dry * (o.dryK ?? 1));
  const cut = (P.n - 1) * Math.min(1, done);
  const last = Math.min(P.n - 1, Math.ceil(cut));
  if (last < 1 && cut <= 0) return;
  const S = view.S;
  const k = pl.k;
  const boilSeed = P.boil ? (o.boilStep % 3) * 0.61 + 0.3 : 0;
  const cnt = last + 1;
  const X = new Float32Array(cnt), Y = new Float32Array(cnt), HW = new Float32Array(cnt), SS = new Float32Array(cnt);
  for (let i = 0; i < cnt; i++) {
    let lx = P.xs[i], ly = P.ys[i], s = i / (P.n - 1);
    if (i === last && cut < last) {
      const f = cut - (last - 1);
      lx = P.xs[last - 1] + (P.xs[last] - P.xs[last - 1]) * f;
      ly = P.ys[last - 1] + (P.ys[last] - P.ys[last - 1]) * f;
      s = cut / (P.n - 1);
    }
    X[i] = view.sx(mapX(pl, lx, ly));
    Y[i] = view.sy(mapY(pl, lx, ly));
    SS[i] = s;
    const wob = 1 + P.rough * (along(P.key * 3.1 + boilSeed, (s * P.ref) / (P.width * 1.4 + 1)) * 2 - 1);
    HW[i] = Math.max(0.55, 0.5 * P.width * k * S * P.shape(s) * wob);
  }
  const NX = new Float32Array(cnt), NY = new Float32Array(cnt);
  for (let i = 0; i < cnt; i++) {
    const a = Math.max(0, i - 1), b = Math.min(cnt - 1, i + 1);
    const tx = X[b] - X[a], ty = Y[b] - Y[a];
    const tl = Math.hypot(tx, ty) || 1;
    NX[i] = -ty / tl;
    NY[i] = tx / tl;
  }
  const { W, H } = desk;
  beginStamp(desk);
  const qx = [0, 0, 0, 0], qy = [0, 0, 0, 0];
  for (let i = 0; i < cnt - 1; i++) {
    const ax = X[i], ay = Y[i], bx = X[i + 1], by = Y[i + 1];
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-8) continue;
    const ha = HW[i] + 1.2, hb = HW[i + 1] + 1.2;
    qx[0] = ax + NX[i] * ha; qy[0] = ay + NY[i] * ha;
    qx[1] = bx + NX[i + 1] * hb; qy[1] = by + NY[i + 1] * hb;
    qx[2] = bx - NX[i + 1] * hb; qy[2] = by - NY[i + 1] * hb;
    qx[3] = ax - NX[i] * ha; qy[3] = ay - NY[i] * ha;
    let y0 = Math.floor(Math.min(qy[0], qy[1], qy[2], qy[3])), y1 = Math.ceil(Math.max(qy[0], qy[1], qy[2], qy[3]));
    if (y0 < 0) y0 = 0;
    if (y1 > H - 1) y1 = H - 1;
    const s0 = SS[i], s1 = SS[i + 1], w0 = HW[i], w1 = HW[i + 1];
    for (let y = y0; y <= y1; y++) {
      const yc = y + 0.5;
      let xa = Infinity, xb = -Infinity;
      for (let e = 0; e < 4; e++) {
        const px0 = qx[e], py0 = qy[e], px1 = qx[(e + 1) & 3], py1 = qy[(e + 1) & 3];
        if ((py0 - yc) * (py1 - yc) > 0 || py0 === py1) continue;
        const xi = px0 + ((yc - py0) * (px1 - px0)) / (py1 - py0);
        if (xi < xa) xa = xi;
        if (xi > xb) xb = xi;
      }
      if (xa > xb) continue;
      let x0 = Math.floor(xa), x1 = Math.ceil(xb);
      if (x0 < 0) x0 = 0;
      if (x1 > W - 1) x1 = W - 1;
      for (let x = x0, idx = y * W + x0; x <= x1; x++, idx++) {
        const px = x + 0.5 - ax, py = yc - ay;
        let u = (px * dx + py * dy) / l2;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const ex = px - u * dx, ey = py - u * dy;
        const dist = Math.sqrt(ex * ex + ey * ey);
        const hw = w0 + (w1 - w0) * u;
        if (dist > hw + 1.2) continue;
        const sgn = px * dy - py * dx > 0 ? -1 : 1;
        const v = inkAt(P, s0 + (s1 - s0) * u, (sgn * dist) / hw, hw, dry);
        if (v > 0.002) deposit(desk, idx, v);
      }
    }
  }
  flush(desk, P.wet ? desk.wetL : desk.dryL, o.load ?? 1, o.keep);
}

// ───────────────────────── 墨块：抖边多边形 + 渐变 + 画入方式 ─────────────────────────
/** spec: { poly, tone, tone2, axis:[x0,y0,x1,y1], wet, jitter, key, reveal:'sweep'|'bloom', sweep:[x0,y0,x1,y1], bloom:{x,y,r} } */
export function prepMass(spec) {
  const pts = [];
  const N = spec.poly.length;
  const jit = spec.jitter ?? 3;
  const key = spec.key ?? 1;
  for (let i = 0; i < N; i++) {
    const p = spec.poly[i], q = spec.poly[(i + 1) % N];
    const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const nx = -(q[1] - p[1]) / (L || 1), ny = (q[0] - p[0]) / (L || 1);
    const k = Math.max(1, Math.round(L / 5));
    for (let j = 0; j < k; j++) {
      const u = j / k;
      const d = (along(key + i * 0.7, (u * L) / (spec.jitterLen ?? 14)) - 0.5) * 2 * jit;
      pts.push([p[0] + (q[0] - p[0]) * u + nx * d, p[1] + (q[1] - p[1]) * u + ny * d]);
    }
  }
  return { ...spec, pts, tone2: spec.tone2 ?? spec.tone, axis: spec.axis ?? [0, 0, 0, 1] };
}

function drawMass(desk, view, sheet, M, o) {
  const done = o.done ?? 1;
  if (done <= 0) return;
  const pl = o.place ?? IDENT;
  const { W, H } = desk;
  const sx = M.pts.map(([x, y]) => view.sx(mapX(pl, x, y)));
  const sy = M.pts.map(([x, y]) => view.sy(mapY(pl, x, y)));
  const tr = (x, y) => [view.sx(mapX(pl, x, y)), view.sy(mapY(pl, x, y))];
  const [gx0, gy0] = tr(M.axis[0], M.axis[1]), [gx1, gy1] = tr(M.axis[2], M.axis[3]);
  const gdx = gx1 - gx0, gdy = gy1 - gy0, gl2 = gdx * gdx + gdy * gdy || 1;
  let rx0 = 0, ry0 = 0, rdx = 0, rdy = 0, rl2 = 1, bx = 0, by = 0, br = 1;
  if (M.reveal === 'sweep' && M.sweep) {
    const [a0, a1] = tr(M.sweep[0], M.sweep[1]), [b0, b1] = tr(M.sweep[2], M.sweep[3]);
    rx0 = a0; ry0 = a1; rdx = b0 - a0; rdy = b1 - a1; rl2 = rdx * rdx + rdy * rdy || 1;
  } else if (M.reveal === 'bloom') {
    [bx, by] = tr(M.bloom.x, M.bloom.y);
    br = Math.max(1, M.bloom.r * view.S * pl.k * done);
  }
  let y0 = Math.floor(Math.min(...sy)), y1 = Math.ceil(Math.max(...sy));
  if (y0 < 0) y0 = 0;
  if (y1 > H - 1) y1 = H - 1;
  const n = sx.length;
  const xsAt = [];
  beginStamp(desk);
  const { drift } = sheet;
  for (let y = y0; y <= y1; y++) {
    const yc = y + 0.5;
    xsAt.length = 0;
    for (let e = 0; e < n; e++) {
      const ax = sx[e], ay = sy[e], bxe = sx[(e + 1) % n], bye = sy[(e + 1) % n];
      if ((ay <= yc && bye > yc) || (bye <= yc && ay > yc)) xsAt.push(ax + ((yc - ay) * (bxe - ax)) / (bye - ay));
    }
    if (xsAt.length < 2) continue;
    xsAt.sort((a, b) => a - b);
    const wyw = Math.min(SCROLL_H - 1, Math.max(0, Math.floor(view.worldY(yc))));
    for (let k = 0; k + 1 < xsAt.length; k += 2) {
      let x0 = Math.ceil(xsAt[k] - 0.5), x1 = Math.floor(xsAt[k + 1] - 0.5);
      if (x0 < 0) x0 = 0;
      if (x1 > W - 1) x1 = W - 1;
      for (let x = x0, idx = y * W + x0; x <= x1; x++, idx++) {
        const px = x + 0.5;
        const g = clamp01(((px - gx0) * gdx + (yc - gy0) * gdy) / gl2);
        let v = M.tone + (M.tone2 - M.tone) * g;
        const wxw = Math.min(SCROLL_W - 1, Math.max(0, Math.floor(view.worldX(px))));
        const dn = drift[wyw * SCROLL_W + wxw];
        if (M.mottle) v *= 1 - M.mottle * 0.5 + M.mottle * dn; // 湿墨积得不匀
        if (M.reveal === 'sweep' && done < 1) {
          const p = ((px - rx0) * rdx + (yc - ry0) * rdy) / rl2;
          v *= smoothstep(0.04, -0.04, p + 0.22 * dn - done * 1.22);
        } else if (M.reveal === 'bloom' && done < 1) {
          const r = Math.hypot(px - bx, yc - by) / br;
          v *= smoothstep(1, 0.86, r / (0.68 + 0.62 * dn));
        }
        if (v > 0.002) deposit(desk, idx, v);
      }
    }
  }
  flush(desk, M.wet ? desk.wetL : desk.dryL, o.load ?? 1, o.keep);
}

// ───────────────────────── 墨点：苔点、眼睛、灯 ─────────────────────────
function drawDot(desk, view, layer, d, o) {
  const pl = o.place ?? IDENT;
  const cx = view.sx(mapX(pl, d.x, d.y)), cy = view.sy(mapY(pl, d.x, d.y));
  const r = Math.max(0.8, d.r * view.S * pl.k * Math.min(1, (o.done ?? 1) * 1.6));
  if ((o.done ?? 1) <= 0) return;
  const sq = d.sq ?? 0.8;
  const { W, H } = desk;
  const y0 = Math.max(0, Math.floor(cy - r * 1.4)), y1 = Math.min(H - 1, Math.ceil(cy + r * 1.4));
  const x0 = Math.max(0, Math.floor(cx - r * 1.4)), x1 = Math.min(W - 1, Math.ceil(cx + r * 1.4));
  const rot = d.rot ?? hash1d(3, d.key ?? 5) * 3.14;
  const c = Math.cos(rot), s = Math.sin(rot);
  const kk = (d.key ?? 5) * 1.93;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0, i = y * W + x0; x <= x1; x++, i++) {
      const px = x + 0.5 - cx, py = y + 0.5 - cy;
      const lx = (px * c + py * s), ly = (-px * s + py * c) / sq;
      const rr = Math.hypot(lx, ly);
      const ca = rr > 1e-6 ? lx / rr : 1, sa = rr > 1e-6 ? ly / rr : 0;
      const edgeR = r * (0.76 + 0.44 * soft(ca * 1.6 + kk, sa * 1.6 + kk * 0.7));
      let v = (d.tone ?? TONE.scorched) * smoothstep(edgeR + 0.7, edgeR - 0.9, rr);
      if (o.keep && v > 0.002) v *= o.keep(i);
      if (v > 0.002) layer[i] = 1 - (1 - layer[i]) * (1 - Math.min(0.995, v * (o.load ?? 1)));
    }
  }
}

// ───────────────────────── 北冥二字的笔画骨架（100 × 100 格，按笔顺） ─────────────────────────
export const BRUSH_GLYPHS = Object.freeze({
  北: Object.freeze([
    { pts: [[30, 14], [31, 52], [29, 84]], shape: 'press' },
    { pts: [[8, 44], [30, 41]], shape: 'press' },
    { pts: [[6, 88], [33, 70]], shape: 'head' },
    { pts: [[86, 24], [71, 32], [58, 40]], shape: 'head' },
    { pts: [[57, 8], [56, 66], [60, 82], [72, 88], [88, 87], [94, 72]], shape: 'sweep' },
  ]),
  冥: Object.freeze([
    { pts: [[12, 8], [18, 19]], shape: 'head' },
    { pts: [[9, 24], [88, 21], [83, 33]], shape: 'press' },
    { pts: [[27, 33], [28, 58]], shape: 'press' },
    { pts: [[27, 33], [72, 31], [71, 58]], shape: 'press' },
    { pts: [[29, 44], [70, 44]], shape: 'even' },
    { pts: [[29, 57], [70, 56]], shape: 'even' },
    { pts: [[46, 61], [53, 68]], shape: 'head' },
    { pts: [[7, 73], [93, 70]], shape: 'press' },
    { pts: [[40, 76], [30, 87], [15, 97]], shape: 'head' },
    { pts: [[60, 77], [77, 94]], shape: 'sweep' },
  ]),
});
const TITLE_SLOTS = [['北', 1011, 150, 118], ['冥', 1011, 286, 118]];
/** 白文印：印面 100 × 100 格里挖掉的线（右行北、左行冥）。 */
export const SEAL_CUTS = Object.freeze([
  [[60, 14], [60, 86]], [[52, 40], [60, 40]], [[52, 64], [60, 58]],
  [[80, 14], [80, 86]], [[80, 36], [90, 28]], [[80, 86], [91, 86]],
  [[12, 14], [44, 14]], [[12, 14], [12, 22]], [[44, 14], [44, 22]],
  [[18, 28], [38, 28]], [[18, 28], [18, 50]], [[38, 28], [38, 50]], [[18, 39], [38, 39]], [[18, 50], [38, 50]],
  [[12, 60], [44, 60]], [[24, 64], [14, 86]], [[32, 64], [42, 86]],
]);
export const SEAL_AT = Object.freeze({ x: 1070, y: 470, size: 54 });
/** 船尾小灯（船的局部坐标）。 */
export const LANTERN_AT = Object.freeze({ x: 90, y: -55, r: 5.5 });
export const BOAT_AT = Object.freeze({ x: 720, y: 1012 });
/** 鹏朝左上飞：局部 -y 转到飞行方向。 */
const PENG_HEADING = -0.42;

// ───────────────────────── 整幅画的几何（画面坐标，1280 × 1400） ─────────────────────────
let SCENE = null;
const S_ = (path, o) => prepStroke({ path, ...o });
/** 整幅画：每组按画入顺序排好的笔、墨块和墨点。建一次。 */
export function scrollScene() {
  if (SCENE) return SCENE;
  const sheet = scrollSheet();
  const ridgeAt = (x) => sheet.ridgeMid[Math.max(0, Math.min(SCROLL_W - 1, Math.round(x)))];

  // 中景山：山脊一道重墨枯线、几道淡墨披麻皴。
  const midRidge = [];
  for (let x = 770; x <= 1280; x += 18) midRidge.push([x, ridgeAt(x) + 2]);
  // 中景山：没骨，山体靠墨色本身；只在两座高峰的背光一侧压一道侧锋，再加几笔短披麻皴。
  const flank = (x0, x1) => {
    const pts = [];
    for (let x = x0; x >= x1; x -= 12) pts.push([x, ridgeAt(x) + 3]);
    return pts;
  };
  const midHills = [
    { kind: 'stroke', p: S_(flank(966, 880), { width: 11, tone: TONE.heavy, dry: 0.5, shape: 'press', side: 1, key: 301 }) },
    { kind: 'stroke', p: S_(flank(1136, 1064), { width: 10, tone: TONE.heavy, dry: 0.55, shape: 'press', side: 1, key: 302 }) },
    ...[[950, 34], [1000, 28], [1130, 32], [1180, 26]].map(([x, l], k) => ({
      kind: 'stroke',
      p: S_([[x, ridgeAt(x) + 8], [x - 8, ridgeAt(x) + 8 + l * 0.6], [x - 12, ridgeAt(x) + 8 + l]], { width: 4, tone: TONE.pale, dry: 0.5, shape: 'spindle', key: 310 + k }),
    })),
  ];

  // 石埠与系船桩（左下）：分几笔勾出有棱角的石头 → 石缝 → 斧劈皴 → 淡墨打底 → 苔点，石上两根桩一条缆。
  const jetty = [
    ...[[[0, 1146], [36, 1134], [72, 1150]], [[70, 1152], [104, 1140], [150, 1162], [176, 1196]], [[174, 1194], [214, 1206], [250, 1246]],
      [[248, 1244], [270, 1300], [286, 1356], [292, 1400]]].map((path, k) => ({
      kind: 'stroke', p: S_(path, { width: 15, tone: TONE.dense, dry: 0.45, shape: 'press', side: 1, hairs: 22, key: 401 + k }),
    })),
    ...[[[72, 1150], [80, 1196], [70, 1240]], [[176, 1196], [170, 1248], [184, 1300]], [[30, 1270], [90, 1262], [130, 1290]]].map((path, k) => ({
      kind: 'stroke', p: S_(path, { width: 10, tone: TONE.heavy, dry: 0.52, shape: 'press', side: 1, key: 406 + k }),
    })),
    ...[[[106, 1160], [80, 1200]], [[138, 1170], [112, 1212]], [[216, 1216], [190, 1258]], [[246, 1260], [222, 1304]], [[48, 1166], [24, 1204]], [[162, 1222], [136, 1266]]]
      .map((path, k) => ({ kind: 'stroke', p: S_(path, { width: 20, tone: TONE.heavy, dry: 0.74, shape: 'wedge', side: -1, key: 410 + k }) })),
    {
      kind: 'mass',
      m: prepMass({ poly: [[50, 1236], [150, 1226], [240, 1258], [282, 1330], [292, 1400], [30, 1400]], tone: 0.1, tone2: TONE.pale, axis: [0, 1230, 0, 1400], wet: true, jitter: 5, key: 420, reveal: 'sweep', sweep: [0, 1226, 0, 1400] }),
    },
    { kind: 'stroke', p: S_([[96, 1084], [97, 1116], [98, 1148]], { width: 10, tone: TONE.dense, dry: 0.35, shape: 'even', side: -1, key: 431 }) },
    { kind: 'stroke', p: S_([[196, 1138], [197, 1170], [198, 1202]], { width: 10, tone: TONE.dense, dry: 0.38, shape: 'even', side: -1, key: 432 }) },
    { kind: 'stroke', p: S_([[97, 1094], [146, 1124], [196, 1148]], { width: 2.4, tone: TONE.heavy, dry: 0.3, shape: 'even', key: 434 }) },
    ...[[30, 1133, 5.5], [42, 1138, 3.5], [118, 1143, 5], [130, 1149, 3.5], [214, 1206, 5], [96, 1081, 4], [196, 1135, 4]]
      .map(([x, y, r], k) => ({ kind: 'dot', d: { x, y, r, key: 440 + k, tone: TONE.scorched } })),
  ];

  // 海面留白，只有几道枯笔水痕。
  const streaks = [[[380, 962], [520, 958]], [[860, 975], [1010, 970]], [[120, 1022], [240, 1019]], [[960, 1292], [1160, 1287]],
    [[470, 1332], [620, 1328]], [[1040, 1062], [1180, 1059]], [[560, 1290], [650, 1288]]]
    .map((path, k) => ({ kind: 'stroke', p: S_(path, { width: 4, tone: TONE.pale, dry: 0.74, shape: 'spindle', key: 501 + k }) }));

  // 小船（局部坐标，船心在 BOAT_AT）：一块淡墨船身 + 一道侧锋压底 + 船舷细线。
  const boat = [
    { kind: 'mass', m: prepMass({ poly: [[-82, -6], [-40, -2], [40, -3], [86, -12], [70, 6], [40, 16], [-30, 17], [-66, 8]], tone: TONE.pale, tone2: 0.2, axis: [0, -8, 0, 18], wet: true, jitter: 1.5, key: 601, reveal: 'sweep', sweep: [-86, 0, 90, 0] }) },
    { kind: 'stroke', p: S_([[-86, -8], [-60, 8], [-20, 17], [30, 16], [66, 6], [90, -14]], { width: 9, tone: TONE.dense, dry: 0.35, shape: 'press', side: 1, key: 602, boil: true }) },
    { kind: 'stroke', p: S_([[-82, -7], [-30, -3], [30, -4], [84, -13]], { width: 4, tone: TONE.heavy, dry: 0.4, shape: 'spindle', key: 603, boil: true }) },
  ];
  // 渔人坐在船尾：一块淡墨袍身 + 两道侧锋 + 斗笠 + 钓竿钓线。
  const fisher = [
    { kind: 'mass', m: prepMass({ poly: [[32, -46], [52, -46], [60, -4], [26, -4]], tone: TONE.pale, tone2: 0.24, axis: [0, -46, 0, -4], wet: true, jitter: 1.2, key: 611, reveal: 'sweep', sweep: [0, -48, 0, -2] }) },
    { kind: 'stroke', p: S_([[52, -48], [56, -26], [62, -4]], { width: 7, tone: TONE.dense, dry: 0.35, shape: 'head', side: -1, key: 612, boil: true }) },
    { kind: 'stroke', p: S_([[34, -44], [28, -24], [24, -5]], { width: 6, tone: TONE.dense, dry: 0.4, shape: 'head', side: 1, key: 613, boil: true }) },
    { kind: 'stroke', p: S_([[34, -34], [18, -30], [6, -36]], { width: 5, tone: TONE.heavy, dry: 0.35, shape: 'head', key: 614, boil: true }) },
    { kind: 'mass', m: prepMass({ poly: [[24, -50], [62, -50], [43, -66]], tone: TONE.heavy, wet: true, jitter: 0.8, key: 615 }) },
    { kind: 'stroke', p: S_([[20, -50], [66, -51]], { width: 3.6, tone: TONE.scorched, dry: 0.3, shape: 'spindle', key: 616, boil: true }) },
    { kind: 'stroke', p: S_([[6, -36], [-60, -80], [-118, -104]], { width: 2.6, tone: TONE.scorched, dry: 0.3, shape: 'spindle', key: 617 }) },
    { kind: 'stroke', p: S_([[-118, -104], [-121, -40], [-122, 14]], { width: 1.1, tone: TONE.heavy, dry: 0.2, shape: 'even', key: 618 }) },
  ];
  const lanternPole = S_([[84, -12], [87, -40], [89, -50]], { width: 2.4, tone: TONE.scorched, dry: 0.25, shape: 'even', key: 621 });

  // 鲲：一大块湿墨从中心晕开（背深腹淡，腹部化进水里，墨色不匀），再用几道大侧锋压出脊背、头、尾，一笔胸鳍、一点眼。
  const kunBody = prepMass({
    poly: [[330, 1160], [420, 1120], [560, 1086], [740, 1066], [900, 1070], [1030, 1096], [1110, 1140], [1130, 1180], [1100, 1214], [980, 1236], [780, 1246], [580, 1236], [440, 1206], [360, 1182]],
    tone: 0.46, tone2: 0.03, axis: [0, 1060, 0, 1240], wet: true, jitter: 6, jitterLen: 34, mottle: 0.6, key: 701, reveal: 'bloom', bloom: { x: 760, y: 1160, r: 540 },
  });
  const kun = [
    { kind: 'stroke', p: S_([[370, 1154], [500, 1104], [700, 1072], [900, 1076], [1040, 1104], [1112, 1148]], { width: 50, tone: TONE.dense, dry: 0.38, shape: 'press', side: -1, hairs: 44, key: 711 }) },
    { kind: 'stroke', p: S_([[1100, 1136], [1134, 1176], [1112, 1212], [1060, 1226]], { width: 26, tone: TONE.dense, dry: 0.32, shape: 'head', side: -1, key: 712 }) },
    { kind: 'stroke', p: S_([[372, 1160], [310, 1118], [262, 1096]], { width: 30, tone: TONE.dense, dry: 0.6, shape: 'head', key: 715 }) },
    { kind: 'stroke', p: S_([[372, 1170], [316, 1214], [276, 1248]], { width: 28, tone: TONE.dense, dry: 0.66, shape: 'head', key: 716 }) },
    { kind: 'stroke', p: S_([[920, 1208], [948, 1246], [990, 1262]], { width: 16, tone: TONE.heavy, dry: 0.55, shape: 'head', key: 717 }) },
    { kind: 'dot', d: { x: 1072, y: 1160, r: 6.5, key: 719, tone: TONE.scorched, sq: 0.9 } },
  ];

  // 化鹏的一笔：从鲲背横扫上天的大枯笔。
  const wing = S_([[960, 1120], [880, 1010], [760, 880], [610, 742], [470, 650], [400, 622]], { width: 120, tone: 0.86, dry: 0.86, shape: 'press', side: 1, hairs: 48, key: 801 });

  // 天上不画云，只留两缕枯笔风痕，天就是空白的纸。
  const cloud = [
    { kind: 'stroke', p: S_([[566, 342], [720, 335], [880, 337]], { width: 5, tone: TONE.pale, dry: 0.72, shape: 'spindle', key: 903 }) },
    { kind: 'stroke', p: S_([[640, 360], [760, 356], [840, 359]], { width: 3.5, tone: TONE.pale, dry: 0.7, shape: 'spindle', key: 905 }) },
    { kind: 'stroke', p: S_([[150, 524], [280, 518], [400, 522]], { width: 4.5, tone: TONE.pale, dry: 0.72, shape: 'spindle', key: 904 }) },
  ];

  // 北冥二字：焦墨、藏锋入笔、出锋收细，按笔顺。
  const title = [];
  for (const [ch, ox, oy, size] of TITLE_SLOTS) {
    BRUSH_GLYPHS[ch].forEach((g, k) => {
      title.push({
        kind: 'stroke',
        ch,
        p: S_(g.pts.map(([x, y]) => [ox + (x * size) / 100, oy + (y * size) / 100]), { width: 16, tone: TONE.scorched, dry: 0.2, shape: g.shape, hairs: 18, key: (ch === '北' ? 1000 : 1100) + k }),
      });
    });
  }

  SCENE = { midHills, jetty, streaks, boat, fisher, lanternPole, kunBody, kun, wing, cloud, title };
  return SCENE;
}

/** 鹏（局部坐标，身体中心为原点，头朝 -y）：两翼淡墨湿染打底 + 侧锋压出前缘 + 枯笔翼尖。每个定格姿态缓存一次。 */
const PENG_CACHE = new Map();
export function pengStrokes(flap) {
  const keyQ = Math.round(flap * 1000) / 1000;
  if (PENG_CACHE.has(keyQ)) return PENG_CACHE.get(keyQ);
  // 扇翅：翼尖往前（-y）或往后摆，展开略收。
  const beat = (pts) => pts.map(([x, y]) => [x * (1 - 0.12 * Math.abs(keyQ)), y - 0.32 * Math.abs(x) * keyQ]);
  const mirror = (pts) => pts.map(([x, y]) => [-x, y]);
  const B = { boil: true };
  const wingMass = [[10, -26], [80, -50], [160, -56], [226, -44], [160, -14], [80, -2], [12, -4]];
  const lead = [[6, -26], [70, -50], [150, -60], [232, -46]];
  const tips = [[[176, -52], [236, -38]], [[168, -44], [228, -22]], [[160, -36], [216, -8]]];
  const items = [
    { kind: 'mass', m: prepMass({ poly: beat(wingMass), tone: TONE.pale, tone2: 0.1, axis: [0, -52, 0, 0], wet: true, jitter: 4, key: 1201 }) },
    { kind: 'mass', m: prepMass({ poly: beat(mirror(wingMass)), tone: TONE.pale, tone2: 0.1, axis: [0, -52, 0, 0], wet: true, jitter: 4, key: 1202 }) },
    { kind: 'stroke', p: S_([[0, 46], [1, 10], [0, -30], [0, -52]], { width: 32, tone: TONE.dense, dry: 0.3, shape: 'spindle', key: 1203, ...B }) },
    { kind: 'dot', d: { x: 0, y: -62, r: 10.5, key: 1204, tone: TONE.scorched, sq: 0.9 } },
    { kind: 'stroke', p: S_([[0, -70], [-2, -90]], { width: 5.5, tone: TONE.scorched, dry: 0.3, shape: 'head', key: 1205 }) },
    { kind: 'stroke', p: S_(beat(lead), { width: 40, tone: TONE.dense, dry: 0.48, shape: 'head', side: -1, key: 1211, ...B }) },
    { kind: 'stroke', p: S_(beat(mirror(lead)), { width: 40, tone: TONE.dense, dry: 0.48, shape: 'head', side: 1, key: 1212, ...B }) },
    ...tips.map((path, k) => ({ kind: 'stroke', p: S_(beat(path), { width: 16, tone: TONE.heavy, dry: 0.72, shape: 'head', key: 1221 + k, ...B }) })),
    ...tips.map((path, k) => ({ kind: 'stroke', p: S_(beat(mirror(path)), { width: 16, tone: TONE.heavy, dry: 0.72, shape: 'head', key: 1231 + k, ...B }) })),
    ...[[[0, 40], [-18, 84]], [[0, 44], [0, 92]], [[0, 40], [18, 84]]]
      .map((path, k) => ({ kind: 'stroke', p: S_(path, { width: 15, tone: TONE.heavy, dry: 0.6, shape: 'head', key: 1241 + k, ...B }) })),
  ];
  if (PENG_CACHE.size > 64) PENG_CACHE.clear();
  PENG_CACHE.set(keyQ, items);
  return items;
}

/** 一组东西按画入顺序分配进度：长的笔占的时间多，墨块和墨点占固定一小段。 */
function inOrder(items, done, overlap = 0.12) {
  const w = items.map((it) => (it.kind === 'stroke' ? it.p.len + 24 : it.kind === 'mass' ? 140 : 18));
  const total = w.reduce((a, b) => a + b, 0);
  let acc = 0;
  return items.map((_, i) => {
    const a = acc / total, b = (acc + w[i]) / total;
    acc += w[i];
    return clamp01((done - a) / ((b - a) * (1 + overlap)));
  });
}

function drawGroup(desk, view, sheet, items, done, o) {
  if (done <= 0) return;
  const prog = inOrder(items, done);
  items.forEach((it, i) => {
    const d = prog[i];
    if (d <= 0) return;
    if (it.kind === 'stroke') drawStroke(desk, view, it.p, { ...o, done: d });
    else if (it.kind === 'mass') drawMass(desk, view, sheet, it.m, { ...o, done: d });
    else drawDot(desk, view, desk.dryL, it.d, { ...o, done: d });
  });
}

/** 一圈墨圈：开口椭圆、随年龄变大变淡。 */
function ringStroke(age, k) {
  const u = age / RING_LIFE;
  const r = 20 + 105 * Math.pow(age, 0.55);
  const a0 = hash1d(k, 557) * Math.PI * 2;
  const pts = [];
  for (let i = 0; i <= 36; i++) {
    const a = a0 + (i / 36) * Math.PI * 2 * 0.915;
    pts.push([BOAT_AT.x + Math.cos(a) * r, BOAT_AT.y + 18 + Math.sin(a) * r * 0.3]);
  }
  return prepStroke({ path: pts, width: 5 * (1 - 0.5 * u), tone: TONE.pale * Math.pow(1 - u, 1.3), dry: 0.45, shape: 'spindle', key: 560 + k, ref: 300 });
}

// ───────────────────────── 湿层晕开：盒式模糊（按行列累加，和半径无关） ─────────────────────────
function boxPass(src, dst, W, H, r, horizontal) {
  const inv = 1 / (2 * r + 1);
  if (horizontal) {
    for (let y = 0; y < H; y++) {
      const row = y * W;
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += src[row + Math.min(W - 1, Math.max(0, k))];
      for (let x = 0; x < W; x++) {
        dst[row + x] = acc * inv;
        acc += src[row + Math.min(W - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
      }
    }
  } else {
    for (let x = 0; x < W; x++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += src[Math.min(H - 1, Math.max(0, k)) * W + x];
      for (let y = 0; y < H; y++) {
        dst[y * W + x] = acc * inv;
        acc += src[Math.min(H - 1, y + r + 1) * W + x] - src[Math.max(0, y - r) * W + x];
      }
    }
  }
}
/** 两遍盒式模糊（近似高斯），结果写进 dst。 */
function softBlur(src, dst, tmp, W, H, r) {
  boxPass(src, tmp, W, H, r, true);
  boxPass(tmp, dst, W, H, r, false);
  boxPass(dst, tmp, W, H, r, true);
  boxPass(tmp, dst, W, H, r, false);
}

/**
 * 湿层晕开：纤维状毛边（小半径模糊乘纤维走向）+ 湿区内缘积墨（原值减大半径模糊）+ 纸纹颗粒。
 * 返回写回 wet 的最终湿层浓度；纸面量按画面坐标取，随镜头移动。
 */
export function bleedWet(desk, view, sheet, bleed) {
  const { W, H, wetL, blurA, blurB, tmp } = desk;
  if (bleed <= 0) return;
  const rS = Math.max(1, Math.round(2.2 * view.S * bleed));
  const rL = Math.max(2, Math.round(9 * view.S * bleed));
  softBlur(wetL, blurA, tmp, W, H, rS);
  softBlur(wetL, blurB, tmp, W, H, rL);
  const { fibre } = sheet;
  for (let y = 0; y < H; y++) {
    const wy = Math.min(SCROLL_H - 1, Math.max(0, Math.floor(desk.wy[y])));
    for (let x = 0, i = y * W; x < W; x++, i++) {
      const w = wetL[i];
      const halo = blurA[i];
      if (w < 0.002 && halo < 0.002) continue;
      const wx = Math.min(SCROLL_W - 1, Math.max(0, Math.floor(desk.wx[x])));
      const f = fibre[wy * SCROLL_W + wx];
      const spread = Math.max(w, halo * (0.42 + 0.72 * f));
      const rim = w > blurB[i] ? (w - blurB[i]) * 1.1 : 0;
      wetL[i] = Math.min(1, spread + rim);
    }
  }
}

// ───────────────────────── 整幅渲染 ─────────────────────────
export function makeStudio(params) {
  const P = params;
  const desks = new Map();
  const deskFor = (W, H) => {
    const k = `${W}x${H}`;
    if (!desks.has(k)) desks.set(k, makeDesk(W, H));
    return desks.get(k);
  };
  const paper = unit(P.paperColor, [241, 234, 219]);
  const seal = unit(P.sealColor, [173, 50, 38]);
  const dryK = 0.5 + P.dryness;
  const load = P.inkLoad;

  function paint(st, W, H) {
    const sheet = scrollSheet();
    const scene = scrollScene();
    const desk = deskFor(W, H);
    desk.dryL.fill(0);
    desk.wetL.fill(0);
    desk.redL.fill(0);
    const view = makeView(desk, st.camera);
    const base = { dryK, load, boilStep: st.boilStep };
    const pt = st.paint;

    drawGroup(desk, view, sheet, scene.midHills, pt.midHills, base);
    drawGroup(desk, view, sheet, scene.jetty, pt.jetty, base);
    drawGroup(desk, view, sheet, scene.streaks, pt.streaks, base);

    // 鲲：化雾时按画面上的低频起伏一块块淡掉（墨被提走），留下那道干笔。
    const L = st.lift * 1.3 - 0.15;
    const keep = st.lift > 0
      ? (i) => {
        const wx = Math.min(SCROLL_W - 1, Math.max(0, Math.floor(desk.wx[i % W])));
        const wy = Math.min(SCROLL_H - 1, Math.max(0, Math.floor(desk.wy[(i / W) | 0])));
        return smoothstep(L - 0.08, L + 0.08, sheet.drift[wy * SCROLL_W + wx]);
      }
      : null;
    if (st.lift < 1) {
      drawMass(desk, view, sheet, scene.kunBody, { ...base, done: pt.kunBloom, keep });
      drawGroup(desk, view, sheet, scene.kun, pt.kun, { ...base, keep });
    }
    st.rings.forEach((age, k) => {
      if (age >= 0 && age < RING_LIFE) drawStroke(desk, view, ringStroke(age, k), { ...base, done: Math.min(1, age / 0.35) });
    });

    // 小船、渔人、船灯跟着水起伏（一拍一）。
    const boatPl = placeAt(BOAT_AT.x, BOAT_AT.y + st.boat.dy, 1, st.boat.roll);
    drawGroup(desk, view, sheet, scene.boat, pt.boat, { ...base, place: boatPl });
    drawGroup(desk, view, sheet, scene.fisher, pt.fisher, { ...base, place: boatPl });
    if (pt.lantern > 0) {
      drawStroke(desk, view, scene.lanternPole, { ...base, place: boatPl, done: Math.min(1, pt.lantern * 2) });
      drawDot(desk, view, desk.redL, { ...LANTERN_AT, key: 631, tone: 0.9, sq: 1.25 }, { place: boatPl, done: clamp01(pt.lantern * 2 - 1) });
    }

    drawStroke(desk, view, scene.wing, { ...base, done: pt.wing });
    drawGroup(desk, view, sheet, scene.cloud, pt.cloud, base);
    if (pt.peng > 0) {
      const pg = st.peng;
      drawGroup(desk, view, sheet, pengStrokes(pg.flap), pt.peng, { ...base, place: placeAt(pg.x, pg.y, pg.k, PENG_HEADING) });
    }
    drawGroup(desk, view, sheet, scene.title, pt.title, base);
    if (st.seal > 0) stampSeal(desk, view, sheet, st.seal);

    bleedWet(desk, view, sheet, P.bleed);
    composite(desk, view, sheet, st, paper, seal, load);
    return desk.out;
  }
  return { paint };
}

/** 白文印：略不规整的朱红方块，挖掉白线，印泥有斑驳空点；盖下时先大后实。 */
function stampSeal(desk, view, sheet, k) {
  const { W, H, redL } = desk;
  const size = SEAL_AT.size * (1 + 0.08 * (1 - k));
  const cx = view.sx(SEAL_AT.x), cy = view.sy(SEAL_AT.y);
  const half = (size * view.S) / 2;
  const y0 = Math.max(0, Math.floor(cy - half - 2)), y1 = Math.min(H - 1, Math.ceil(cy + half + 2));
  const x0 = Math.max(0, Math.floor(cx - half - 2)), x1 = Math.min(W - 1, Math.ceil(cx + half + 2));
  const toUnit = 100 / (2 * half);
  const cutHalf = 3.7;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0, i = y * W + x0; x <= x1; x++, i++) {
      const ux = (x + 0.5 - (cx - half)) * toUnit, uy = (y + 0.5 - (cy - half)) * toUnit;
      // 印边不齐：四条边各自按噪声往里收一点
      const bite = 3 * soft(ux / 9 + 4.4, uy / 9 + 8.8);
      const inside = Math.min(ux - bite, 100 - bite - ux, uy - bite, 100 - bite - uy);
      if (inside < -1.5) continue;
      let v = smoothstep(-1.2, 1.2, inside / Math.max(0.5, toUnit));
      let cut = 0;
      for (const [[ax, ay], [bx, by]] of SEAL_CUTS) {
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
        const u = clamp01(((ux - ax) * dx + (uy - ay) * dy) / l2);
        const d = Math.hypot(ux - ax - u * dx, uy - ay - u * dy);
        const c = smoothstep(cutHalf + toUnit * 0.8, cutHalf - toUnit * 0.6, d + 1.2 * (soft(ux / 4 + 1.1, uy / 4 + 2.2) - 0.5));
        if (c > cut) cut = c;
      }
      v *= 1 - cut;
      const wx = Math.min(SCROLL_W - 1, Math.max(0, Math.floor(desk.wx[x]))), wy = Math.min(SCROLL_H - 1, Math.max(0, Math.floor(desk.wy[y])));
      const g = sheet.grain[wy * SCROLL_W + wx];
      v *= g < 0.16 ? 0.35 : 0.86 + 0.14 * g; // 印泥没吃进的纸纹空点
      v *= k;
      if (v > redL[i]) redL[i] = v;
    }
  }
}

/** 合成：纸色 × 纸纹 → 远山 → 干湿两层墨（透射相乘，冷灰到暖黑）→ 朱红 → 暗角。 */
function composite(desk, view, sheet, st, paper, seal, load) {
  const { W, H, dryL, wetL, redL, out } = desk;
  const { base, grain, drift, ridgeFar, ridgeMid, midEnds } = sheet;
  const gAmp = Math.min(1, Math.max(0.35, view.S));
  const farDone = st.paint.farHills, midDone = st.paint.midHills;
  const aspect = W / H;
  const farTone = TONE.clear * load, midTone = TONE.pale * 1.15 * load;
  const ink = new Float32Array(3);
  for (let y = 0; y < H; y++) {
    const wyf = desk.wy[y];
    const wy = Math.min(SCROLL_H - 2, Math.max(0, Math.floor(wyf)));
    const fy = Math.min(1, Math.max(0, wyf - wy));
    const vy = (y + 0.5) / H - 0.5;
    const hillRow = wyf > 690 && wyf < 1080;
    for (let x = 0, i = y * W; x < W; x++, i++) {
      const wxf = desk.wx[x];
      const wx = Math.min(SCROLL_W - 2, Math.max(0, Math.floor(wxf)));
      const fx = Math.min(1, Math.max(0, wxf - wx));
      const pi = wy * SCROLL_W + wx;
      const b0 = base[pi] + (base[pi + 1] - base[pi]) * fx;
      const b1 = base[pi + SCROLL_W] + (base[pi + SCROLL_W + 1] - base[pi + SCROLL_W]) * fx;
      const gr = grain[pi];
      const mul = (b0 + (b1 - b0) * fy) * (1 + (gr - 0.5) * 0.045 * gAmp);
      // 远山：每列一条山脊，往下化进雾里；雾带按拉长的低频起伏取。
      let hill = 0;
      if (hillRow) {
        const dn = drift[pi];
        const mist = drift[Math.min(SCROLL_H - 1, Math.floor((wyf - 690) * 1.7) + 100) * SCROLL_W + Math.floor(wx * 0.3)];
        const band = 1 - 0.7 * smoothstep(0.52, 0.8, mist);
        if (farDone > 0) {
          const below = wyf - ridgeFar[wx];
          if (below > -2 && below < 170) {
            const show = farDone >= 1 ? 1 : smoothstep(0.03, -0.03, wx / SCROLL_W + 0.25 * dn - farDone * 1.25);
            const body = smoothstep(-1.5, 1.5, below) * (0.3 + 0.7 * Math.exp(-below / 58)) * (1 - smoothstep(70, 165, below));
            hill = farTone * body * band * show * (0.85 + 0.3 * gr);
          }
        }
        if (midDone > 0 && midEnds[wx] > 0) {
          const below = wyf - ridgeMid[wx];
          if (below > -2 && below < 150) {
            const show = midDone >= 1 ? 1 : smoothstep(0.03, -0.03, (wx - 740) / 540 + 0.25 * dn - midDone * 1.25);
            const body = smoothstep(-1.2, 1.2, below) * (0.25 + 0.75 * Math.exp(-below / 42)) * (1 - smoothstep(55, 145, below));
            const m = midTone * body * band * show * midEnds[wx] * (0.85 + 0.3 * gr);
            hill = 1 - (1 - hill) * (1 - m);
          }
        }
      }
      const dW = wetL[i] * (0.86 + 0.28 * gr);
      const dD = dryL[i] * (0.93 + 0.14 * gr);
      const D = 1 - (1 - dD) * (1 - (dW > 1 ? 1 : dW)) * (1 - hill);
      let r = paper[0] * mul, g = paper[1] * mul, b = paper[2] * mul;
      if (D > 0.001) {
        const m = Math.pow(D, 0.8);
        ink[0] = COOL_GREY[0] + (WARM_BLACK[0] - COOL_GREY[0]) * m;
        ink[1] = COOL_GREY[1] + (WARM_BLACK[1] - COOL_GREY[1]) * m;
        ink[2] = COOL_GREY[2] + (WARM_BLACK[2] - COOL_GREY[2]) * m;
        r *= 1 - D * (1 - ink[0]);
        g *= 1 - D * (1 - ink[1]);
        b *= 1 - D * (1 - ink[2]);
      }
      const R = redL[i];
      if (R > 0.002) {
        r += (seal[0] * mul - r) * R;
        g += (seal[1] * mul - g) * R;
        b += (seal[2] * mul - b) * R;
      }
      const vx = ((x + 0.5) / W - 0.5) * aspect;
      const v = 1 - 0.13 * (vx * vx + vy * vy);
      const o = i * 4;
      out[o] = Math.round(clamp01(r * v) * 255);
      out[o + 1] = Math.round(clamp01(g * v * (1 - 0.012 * (1 - v))) * 255);
      out[o + 2] = Math.round(clamp01(b * v * (1 - 0.05 * (1 - v))) * 255);
      out[o + 3] = 255;
    }
  }
}

// ───────────────────────── 像素滤镜：任意画面 → 宣纸水墨 ─────────────────────────
const TONE_STEPS = [0, TONE.clear, TONE.pale, TONE.heavy, TONE.dense, TONE.scorched];
/**
 * 亮度换成墨浓度并往五档墨色上靠，暗处在纸上晕开一圈、边缘积墨；朱红只留给原画里很红的地方。
 * 纤维晕染的取样位置每个沸腾步挪一次，所以墨边在一拍二地微微呼吸。
 */
export function inkWashFilter(rgba, w, h, st) {
  const P = st.params;
  const sheet = scrollSheet();
  const paper = unit(P.paperColor, [241, 234, 219]);
  const seal = unit(P.sealColor, [173, 50, 38]);
  const n = w * h;
  const dens = new Float32Array(n), red = new Float32Array(n), soft1 = new Float32Array(n), wide = new Float32Array(n), tmp = new Float32Array(n);
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    const r = rgba[o] / 255, g = rgba[o + 1] / 255, b = rgba[o + 2] / 255;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    let d = clamp01(((0.93 - lum) / 0.85) * P.inkLoad);
    let best = 0;
    for (let k = 1; k < TONE_STEPS.length; k++) if (Math.abs(TONE_STEPS[k] - d) < Math.abs(TONE_STEPS[best] - d)) best = k;
    d += (TONE_STEPS[best] - d) * 0.55;
    if (r > 0.42 && r - g > 0.22 && r - b > 0.22) { red[i] = clamp01((r - Math.max(g, b)) * 1.6); d *= 1 - red[i]; }
    dens[i] = d;
  }
  const rS = Math.max(1, Math.round(1.5 * P.bleed)), rL = Math.max(2, Math.round(5 * P.bleed));
  if (P.bleed > 0) {
    softBlur(dens, soft1, tmp, w, h, rS);
    softBlur(dens, wide, tmp, w, h, rL);
  }
  const shift = (st.boilStep % 7) * 37;
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0, i = 0; y < h; y++) {
    const py = y % SCROLL_H;
    for (let x = 0; x < w; x++, i++) {
      const pi = py * SCROLL_W + (x % SCROLL_W);
      const fi = py * SCROLL_W + ((x + shift) % SCROLL_W);
      let D = dens[i];
      if (P.bleed > 0) {
        const spread = Math.max(D, soft1[i] * (0.42 + 0.72 * sheet.fibre[fi]));
        const rim = D > wide[i] ? (D - wide[i]) * 1.1 : 0;
        D = Math.min(1, spread + rim);
      }
      const gr = sheet.grain[pi];
      D *= 0.88 + 0.24 * gr;
      if (D > 1) D = 1;
      const mul = sheet.base[pi];
      const m = Math.pow(D, 0.8);
      let rr = paper[0] * mul * (1 - D * (1 - (COOL_GREY[0] + (WARM_BLACK[0] - COOL_GREY[0]) * m)));
      let gg = paper[1] * mul * (1 - D * (1 - (COOL_GREY[1] + (WARM_BLACK[1] - COOL_GREY[1]) * m)));
      let bb = paper[2] * mul * (1 - D * (1 - (COOL_GREY[2] + (WARM_BLACK[2] - COOL_GREY[2]) * m)));
      const R = red[i];
      if (R > 0) { rr += (seal[0] * mul - rr) * R; gg += (seal[1] * mul - gg) * R; bb += (seal[2] * mul - bb) * R; }
      const o = i * 4;
      out[o] = Math.round(clamp01(rr) * 255);
      out[o + 1] = Math.round(clamp01(gg) * 255);
      out[o + 2] = Math.round(clamp01(bb) * 255);
      out[o + 3] = rgba[o + 3];
    }
  }
  return out;
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let lastState = null;
  const studios = new Map();
  const studioFor = (P) => {
    const k = JSON.stringify(P);
    if (!studios.has(k)) studios.set(k, makeStudio(P));
    return studios.get(k);
  };
  return {
    apply(frame, dt = 0) {
      lastState = evaluate(ctx, params, frame, dt).styleState;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
        const bytes = studioFor(st.params ?? params).paint(st, W, H);
        const img = ctx2d.createImageData(W, H);
        img.data.set(bytes);
        ctx2d.putImageData(img, 0, 0);
      },
      process(rgba, size) {
        if (!lastState) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
        const [w, h] = checkRgba(rgba, size, CARD_ID);
        return inkWashFilter(rgba, w, h, lastState);
      },
    },
    dispose() {
      lastState = null;
      studios.clear();
    },
  };
}

