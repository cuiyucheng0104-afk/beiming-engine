// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 watercolor 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/watercolor/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 湿润颜料晕：整页逐像素的透明颜料渲染，外加把任意画面转成湿画颜料的像素滤镜。
// 颜料模型：每种颜料是一组三通道吸光系数，画在纸上的每一层只往「光学密度」里加，最后纸色 × exp(-密度)。
// 所以叠得越多越深、永远比纸暗：纸就是白，亮处是没画的纸。
// 一笔 = 中线 × 粗细曲线 × 一排笔毛：笔肚的颜料先往笔画两侧积（边深中浅），枯笔时笔毛沿笔画耗尽、只碰到纸纹凸起处，露出飞白。
// 一片晕染 = 抖边多边形 × 由浓到淡的渐变：湿边处颜料积成一道深线，颜料沉进纸纹凹处成颗粒。
// 合成顺序：纸（锚定在纸面上）→ 已画完的颜料（纸面缓存）→ 正在画的与会动的（屏幕现画）→ 海（解析的晕开）→ 暗角。
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { CARD_ID, DROP, HORIZON_Y, PARAMS_SPEC, RING_LIFE, VIEW_W, evaluate } from './evaluate.mjs';

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// ───────────────────────── 平滑噪声：256 格点表 ─────────────────────────
const NT = 256;
const NM = NT - 1;
let NOISE_T = null;
function noiseTable() {
  if (!NOISE_T) {
    NOISE_T = new Float32Array(NT * NT);
    for (let j = 0; j < NT; j++) for (let i = 0; i < NT; i++) NOISE_T[j * NT + i] = hash2d(i, j, 7741);
  }
  return NOISE_T;
}
/** 二维平滑噪声，[0, 1]，周期 256。 */
export function soft2(x, y) {
  const T = NOISE_T ?? noiseTable();
  const xi = Math.floor(x), yi = Math.floor(y);
  let fx = x - xi, fy = y - yi;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const x0 = xi & NM, y0 = yi & NM, x1 = (x0 + 1) & NM, y1 = (y0 + 1) & NM;
  const a = T[y0 * NT + x0], b = T[y0 * NT + x1], c = T[y1 * NT + x0], d = T[y1 * NT + x1];
  const top = a + (b - a) * fx;
  return top + (c + (d - c) * fx - top) * fy;
}
const soft1 = (seed, x) => soft2(x, seed * 3.71 + 0.5);

// ───────────────────────── 纸：按纸面坐标算一次、缓存 ─────────────────────────
export const PAPER_X0 = -200;
export const PAPER_Y0 = -120;
export const PAPER_W = 1840;
export const PAPER_H = 1000;
let PAPER = null;
/**
 * tone：纸色倍率（三层低频斑驳 ±3.5% + 约两千六百根短纤维）；
 * tooth：纸纹高低 [0, 1]（高处是凸起，干笔只碰得到它；颜料沉在低处）。
 */
export function paperSheet() {
  if (PAPER) return PAPER;
  const n = PAPER_W * PAPER_H;
  const tone = new Float32Array(n), tooth = new Float32Array(n);
  for (let y = 0, i = 0; y < PAPER_H; y++) {
    const wy = y + 0.5 + PAPER_Y0;
    for (let x = 0; x < PAPER_W; x++, i++) {
      const wx = x + 0.5 + PAPER_X0;
      const m = 0.5 * soft2(wx / 210 + 3.1, wy / 210 + 8.4) + 0.3 * soft2(wx / 70 + 21.7, wy / 70 + 5.5) + 0.2 * soft2(wx / 23 + 9.9, wy / 23 + 40.2);
      tone[i] = 1 + 0.07 * (m - 0.5);
      const raw = 0.55 * soft2(wx / 1.9 + 4.4, wy / 1.9 + 77.7) + 0.3 * soft2(wx / 4.6 + 61.2, wy / 4.6 + 13.3) + 0.15 * soft2(wx / 11 + 31.3, wy / 11 + 2.9);
      tooth[i] = clamp01(0.5 + (raw - 0.5) * 2.4);
    }
  }
  // 短纤维：弯弯的一根根细丝，亮暗各半，沿走向双线性撒进纸色。
  for (let k = 0; k < 2600; k++) {
    let x = hash1d(k, 11) * PAPER_W, y = hash1d(k, 12) * PAPER_H;
    let ang = hash1d(k, 13) * Math.PI;
    const len = 6 + 22 * hash1d(k, 14);
    const bend = (hash1d(k, 15) - 0.5) * 0.14;
    const amp = (hash1d(k, 16) < 0.5 ? -1 : 1) * (0.012 + 0.02 * hash1d(k, 17));
    for (let s = 0; s < len; s += 0.7) {
      const xi = Math.floor(x), yi = Math.floor(y);
      if (xi >= 0 && yi >= 0 && xi < PAPER_W - 1 && yi < PAPER_H - 1) {
        const fx = x - xi, fy = y - yi;
        const fade = Math.sin((Math.PI * s) / len);
        const a = amp * fade;
        tone[yi * PAPER_W + xi] += a * (1 - fx) * (1 - fy);
        tone[yi * PAPER_W + xi + 1] += a * fx * (1 - fy);
        tone[(yi + 1) * PAPER_W + xi] += a * (1 - fx) * fy;
        tone[(yi + 1) * PAPER_W + xi + 1] += a * fx * fy;
      }
      x += Math.cos(ang) * 0.7;
      y += Math.sin(ang) * 0.7;
      ang += bend;
    }
  }
  PAPER = { tone, tooth };
  return PAPER;
}
/** 纸纹高低（最近点，纸面坐标）。 */
function toothAt(T, wx, wy) {
  let x = Math.floor(wx - PAPER_X0), y = Math.floor(wy - PAPER_Y0);
  x = x < 0 ? 0 : x >= PAPER_W ? PAPER_W - 1 : x;
  y = y < 0 ? 0 : y >= PAPER_H ? PAPER_H - 1 : y;
  return T[y * PAPER_W + x];
}

// ───────────────────────── 颜料 ─────────────────────────
/** 每种颜料在白纸上画到满浓度时的样子；吸光系数由它反推。 */
export const PIGMENT_HEX = Object.freeze({
  skyBlue: '#8aaac4',
  seaBlue: '#2f5c80',
  apricot: '#e2a57d',
  violet: '#857c9b',
  umber: '#6f4d36',
  sepia: '#2a221c',
});
/** 满浓度颜色 → 三通道吸光系数（-ln 透射）。 */
export function absorbOf(hex) {
  return parseHexColor(hex, [128, 128, 128]).map((v) => -Math.log(Math.max(0.03, v / 255)));
}

/** 纸吃得下的颜料有限：密度过了拐点就越叠越难再深，最深也只到颜料本色，不会变成纯黑。 */
export const OD_KNEE = 1.5;
export const OD_ROOM = 0.8;
export const settleOd = (od) => (od <= OD_KNEE ? od : OD_KNEE + OD_ROOM * (1 - Math.exp(-(od - OD_KNEE) / OD_ROOM)));

// ───────────────────────── 画布缓冲 ─────────────────────────
/** 一块画布：三张光学密度图 + 单笔暂存（同一笔里取最大，不自己叠深）。 */
export function makeDesk(w, h) {
  const n = w * h;
  return {
    w, h, n,
    r: new Float32Array(n), g: new Float32Array(n), b: new Float32Array(n),
    scratch: new Float32Array(n), mark: new Uint32Array(n), stamp: 0,
    touched: new Int32Array(n), nTouched: 0,
  };
}
function clearDesk(desk) {
  desk.r.fill(0);
  desk.g.fill(0);
  desk.b.fill(0);
}
function beginStroke(desk) {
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
function settleStroke(desk, kv) {
  const { touched, scratch, r, g, b } = desk;
  for (let k = 0; k < desk.nTouched; k++) {
    const i = touched[k], d = scratch[i];
    r[i] += d * kv[0];
    g[i] += d * kv[1];
    b[i] += d * kv[2];
  }
}

/** 摆放：局部坐标 → 纸面（平移、旋转、缩放）。 */
export const placeAt = (x, y, rot = 0, scale = 1) => ({ x, y, scale, c: Math.cos(rot) * scale, s: Math.sin(rot) * scale });
const toWorldX = (pl, x, y) => (pl ? pl.x + pl.c * x - pl.s * y : x);
const toWorldY = (pl, x, y) => (pl ? pl.y + pl.s * x + pl.c * y : y);

// ───────────────────────── 笔 ─────────────────────────
/** 粗细曲线：s 为归一化弧长。 */
const PROFILES = {
  swell: (s) => Math.pow(Math.sin(Math.PI * (0.04 + 0.92 * s)), 0.6), // 两头尖：叶、鸟翼、背脊线
  load: (s) => (0.7 + 0.3 * Math.min(1, s / 0.12)) * (1 - 0.72 * Math.pow(s, 1.6)), // 饱蘸起笔、渐收
  even: (s) => Math.min(1, 0.55 + s * 10) * Math.min(1, 0.55 + (1 - s) * 10), // 匀速：线、索、引线
  post: (s) => (1 - 0.25 * s) * Math.min(1, 0.8 + s * 8), // 桩、桅、身躯
};

function densify(pts, per) {
  if (pts.length < 3) {
    const a = pts[0], b = pts[pts.length - 1];
    return Array.from({ length: per + 1 }, (_, k) => [a[0] + ((b[0] - a[0]) * k) / per, a[1] + ((b[1] - a[1]) * k) / per]);
  }
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let k = 0; k < per; k++) {
      const t = k / per, t2 = t * t, t3 = t2 * t;
      const a = -0.5 * t3 + t2 - 0.5 * t, b = 1.5 * t3 - 2.5 * t2 + 1, c = -1.5 * t3 + 2 * t2 + 0.5 * t, d = 0.5 * t3 - 0.5 * t2;
      out.push([a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]]);
    }
  }
  out.push(pts[pts.length - 1].slice());
  return out;
}

/**
 * 整理一笔：等弧长采样 + 一排笔毛（建一次、反复画）。
 * spec: { path, width, pigment, density, dry, profile, seed, wobble, ref }
 */
export function prepStroke(spec) {
  const dense = densify(spec.path, 8);
  const cum = [0];
  for (let i = 1; i < dense.length; i++) cum.push(cum[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
  const len = Math.max(1e-3, cum[cum.length - 1]);
  const step = clamp(spec.width * 0.3, 0.8, 6);
  const n = Math.max(2, Math.min(1200, Math.ceil(len / step) + 1));
  const xs = new Float32Array(n), ys = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++) {
    const s = (len * i) / (n - 1);
    while (j < dense.length - 2 && cum[j + 1] < s) j++;
    const u = clamp01((s - cum[j]) / (cum[j + 1] - cum[j] || 1e-6));
    xs[i] = dense[j][0] + (dense[j + 1][0] - dense[j][0]) * u;
    ys[i] = dense[j][1] + (dense[j + 1][1] - dense[j][1]) * u;
  }
  const seed = spec.seed ?? 1;
  const nb = Math.round(clamp(spec.width / 2.2, 3, 24));
  const hairs = [];
  for (let j = 0; j < nb; j++) {
    const side = Math.abs((j + 0.5) / nb - 0.5) * 2;
    hairs.push({
      load: 1 - 0.4 * side * (0.5 + hash1d(j * 5 + 1, seed)), // 两边的笔毛先干
      phase: hash1d(j * 5 + 2, seed) * 500 + j * 9.1,
      run: 14 + 50 * hash1d(j * 5 + 3, seed), // 一段接触纸面的典型长度
      gain: 0.78 + 0.22 * hash1d(j * 5 + 4, seed),
    });
  }
  return {
    kind: 'stroke',
    xs, ys, n, len,
    ref: spec.ref ?? len,
    width: spec.width,
    pigment: spec.pigment,
    density: spec.density ?? 0.6,
    dry: spec.dry ?? 0.3,
    profile: PROFILES[spec.profile ?? 'load'],
    wobble: spec.wobble ?? 0.16,
    seed,
    hairs,
    nb,
  };
}

/** 一笔里一点的颜料浓度：s 沿笔 [0,1]，o 横向 [-1,1]，hwPx 屏幕半宽，tooth 纸纹高低。 */
function strokeInk(P, s, o, hwPx, tooth, dryEff, pool) {
  const ao = o < 0 ? -o : o;
  const feather = Math.max(1.1 / hwPx, 0.1);
  let edge = (1 - ao) / feather;
  if (edge <= 0) return 0;
  edge = edge >= 1 ? 1 : edge * edge * (3 - 2 * edge);
  // 笔肚的水往两侧走，颜料在笔画边上积得深一些。
  const rim = 1 + pool * 0.6 * smoothstep(0.45, 0.95, ao);
  let cover = 1;
  if (dryEff > 0.01) {
    const q = (o * 0.5 + 0.5) * P.nb + 0.8 * (soft1(P.seed + 2.3, o * 3.1) - 0.5);
    const j = q < 0 ? 0 : q >= P.nb ? P.nb - 1 : Math.floor(q);
    const hair = P.hairs[j];
    // 笔毛里的颜料沿笔画耗尽；它要碰到纸才留色，纸纹越低越碰不到。
    const left = hair.load * Math.exp(-dryEff * 1.6 * s);
    const lift = soft1(hair.phase, (s * P.ref) / hair.run);
    const need = dryEff * (0.22 + 0.5 * lift) + dryEff * 0.45 * (0.55 - tooth);
    let on = (left - need) / 0.12;
    on = on <= 0 ? 0 : on >= 1 ? 1 : on * on * (3 - 2 * on);
    cover = 1 - dryEff + dryEff * on * hair.gain;
  }
  return P.density * edge * rim * cover;
}

/**
 * 画一笔（或画到 done 成）：沿中线的每一段扫它的外包框，每个像素按到这段中线的距离取横向位置。
 * 只截断、不重新采样，所以已画的部分和画完时逐像素相同。
 * xf：纸面 → 画布像素（k 倍 + 偏移）。o：{ done, place, load, dryK, pool, gran, kv }
 */
export function layStroke(desk, xf, P, o = {}) {
  const done = o.done ?? 1;
  if (done <= 0) return;
  const pl = o.place ?? null;
  const cut = (P.n - 1) * Math.min(1, done);
  const last = Math.min(P.n - 1, Math.ceil(cut));
  if (last < 1) return;
  const k = xf.k * (pl ? pl.scale : 1);
  const dryEff = Math.min(0.95, P.dry * (o.dryK ?? 1));
  const pool = o.pool ?? 0.8;
  const gran = o.gran ?? 0.5;
  const T = paperSheet().tooth;
  const cnt = last + 1;
  const X = new Float64Array(cnt), Y = new Float64Array(cnt), HW = new Float64Array(cnt), SA = new Float64Array(cnt);
  for (let i = 0; i < cnt; i++) {
    let lx = P.xs[i], ly = P.ys[i], s = i / (P.n - 1);
    if (i === last && cut < last) {
      const f = cut - (last - 1);
      lx = P.xs[last - 1] + (P.xs[last] - P.xs[last - 1]) * f;
      ly = P.ys[last - 1] + (P.ys[last] - P.ys[last - 1]) * f;
      s = cut / (P.n - 1);
    }
    X[i] = toWorldX(pl, lx, ly) * xf.k + xf.ox;
    Y[i] = toWorldY(pl, lx, ly) * xf.k + xf.oy;
    SA[i] = s;
    const wob = 1 + P.wobble * (soft1(P.seed * 1.7 + 4.1, (s * P.ref) / (P.width * 1.3 + 2)) * 2 - 1);
    HW[i] = Math.max(0.5, 0.5 * P.width * k * P.profile(s) * wob);
  }
  const inv = 1 / xf.k;
  const invS = pl ? 1 / (pl.scale * pl.scale) : 1;
  const { w: W, h: H } = desk;
  beginStroke(desk);
  for (let i = 0; i < cnt - 1; i++) {
    const ax = X[i], ay = Y[i], dx = X[i + 1] - ax, dy = Y[i + 1] - ay;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-10) continue;
    const reach = Math.max(HW[i], HW[i + 1]) + 1.5;
    let x0 = Math.floor(Math.min(ax, ax + dx) - reach), x1 = Math.ceil(Math.max(ax, ax + dx) + reach);
    let y0 = Math.floor(Math.min(ay, ay + dy) - reach), y1 = Math.ceil(Math.max(ay, ay + dy) + reach);
    if (x0 < 0) x0 = 0;
    if (y0 < 0) y0 = 0;
    if (x1 > W - 1) x1 = W - 1;
    if (y1 > H - 1) y1 = H - 1;
    const s0 = SA[i], s1 = SA[i + 1], w0 = HW[i], w1 = HW[i + 1];
    for (let y = y0; y <= y1; y++) {
      const vy = y + 0.5 - ay;
      for (let x = x0, idx = y * W + x0; x <= x1; x++, idx++) {
        const vx = x + 0.5 - ax;
        let u = (vx * dx + vy * dy) / l2;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const ex = vx - u * dx, ey = vy - u * dy;
        const dist = Math.sqrt(ex * ex + ey * ey);
        const hw = w0 + (w1 - w0) * u;
        if (dist > hw + 1) continue;
        // 纸纹锚定在这件东西自己的局部坐标上：东西动，颗粒跟着动，不闪。
        const wx = (x + 0.5 - xf.ox) * inv, wy = (y + 0.5 - xf.oy) * inv;
        let lx = wx, ly = wy;
        if (pl) {
          const qx = wx - pl.x, qy = wy - pl.y;
          lx = (pl.c * qx + pl.s * qy) * invS;
          ly = (-pl.s * qx + pl.c * qy) * invS;
        }
        const tooth = toothAt(T, lx, ly);
        const side = vx * dy - vy * dx > 0 ? -1 : 1;
        let v = strokeInk(P, s0 + (s1 - s0) * u, (side * dist) / hw, hw, tooth, dryEff, pool);
        if (v <= 0.002) continue;
        v *= 1 + gran * 0.45 * (tooth - 0.5);
        deposit(desk, idx, v);
      }
    }
  }
  const load = o.load ?? 1;
  const kv = o.kv;
  settleStroke(desk, [kv[0] * load, kv[1] * load, kv[2] * load]);
}

// ───────────────────────── 晕染 ─────────────────────────
/**
 * 整理一片晕染：沿边每隔几个单位按噪声往法向推一推，边就是湿纸上不规则的水边。
 * spec: { poly, pigment, density, grad:{axis:[x0,y0,x1,y1], stops:[[u,v],...]}, jitter, seed,
 *         poolRadius, feather, reveal:{kind:'wipe',dir:[dx,dy],wave} | {kind:'radial',at:[x,y],reach}, holes:[{x,y,rx,ry,rot,amt}] }
 */
export function prepWash(spec) {
  const pts = [];
  const N = spec.poly.length;
  const jit = spec.jitter ?? 2.5;
  const seed = spec.seed ?? 1;
  for (let i = 0; i < N; i++) {
    const p = spec.poly[i], q = spec.poly[(i + 1) % N];
    const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const nx = -(q[1] - p[1]) / (L || 1), ny = (q[0] - p[0]) / (L || 1);
    const m = Math.max(1, Math.round(L / 5));
    for (let j = 0; j < m; j++) {
      const u = j / m;
      const d = (soft1(seed + i * 0.37, (u * L) / 17) - 0.5) * 2 * jit + (soft1(seed + 50 + i, (u * L) / 4.5) - 0.5) * jit * 0.5;
      pts.push([p[0] + (q[0] - p[0]) * u + nx * d, p[1] + (q[1] - p[1]) * u + ny * d]);
    }
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const reveal = spec.reveal ?? { kind: 'wipe', dir: [1, 0], wave: 40 };
  if (reveal.kind === 'wipe') {
    const L = Math.hypot(reveal.dir[0], reveal.dir[1]) || 1;
    const dx = reveal.dir[0] / L, dy = reveal.dir[1] / L;
    let lo = Infinity, hi = -Infinity;
    for (const [x, y] of pts) {
      const p = x * dx + y * dy;
      if (p < lo) lo = p;
      if (p > hi) hi = p;
    }
    Object.assign(reveal, { ux: dx, uy: dy, lo, hi, wave: reveal.wave ?? 40 });
  }
  return {
    kind: 'wash',
    pts,
    bbox: [minX, minY, maxX, maxY],
    pigment: spec.pigment,
    density: spec.density ?? 0.5,
    grad: spec.grad ?? null,
    poolRadius: spec.poolRadius ?? 5,
    feather: spec.feather ?? 0,
    reveal,
    holes: spec.holes ?? [],
    seed,
  };
}

function gradAt(G, x, y) {
  if (!G) return 1;
  const [x0, y0, x1, y1] = G.axis;
  const ax = x1 - x0, ay = y1 - y0;
  const u = clamp01(((x - x0) * ax + (y - y0) * ay) / (ax * ax + ay * ay || 1));
  const S = G.stops;
  if (u <= S[0][0]) return S[0][1];
  for (let i = 1; i < S.length; i++) {
    if (u <= S[i][0]) {
      const f = (u - S[i - 1][0]) / (S[i][0] - S[i - 1][0] || 1);
      return S[i - 1][1] + (S[i][1] - S[i - 1][1]) * f;
    }
  }
  return S[S.length - 1][1];
}

/** 横竖两遍滑窗均值（半径 r 像素）。 */
function boxBlur(src, dst, tmp, w, h, r) {
  if (r < 1) { dst.set(src); return; }
  const inv = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[row + (x < 0 ? 0 : x >= w ? w - 1 : x)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc * inv;
      const add = x + r + 1, sub = x - r;
      acc += src[row + (add >= w ? w - 1 : add)] - src[row + (sub < 0 ? 0 : sub)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[(y < 0 ? 0 : y >= h ? h - 1 : y) * w + x];
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = acc * inv;
      const add = y + r + 1, sub = y - r;
      acc += tmp[(add >= h ? h - 1 : add) * w + x] - tmp[(sub < 0 ? 0 : sub) * w + x];
    }
  }
}

/** 画一片晕染（或刷到 done 成）：扫描线填色 → 画入前沿 → 湿边积色 → 渐变、留白、颗粒。 */
export function layWash(desk, xf, M, o = {}) {
  const done = o.done ?? 1;
  if (done <= 0) return;
  const pl = o.place ?? null;
  const k = xf.k * (pl ? pl.scale : 1);
  const n = M.pts.length;
  const X = new Float64Array(n + 1), Y = new Float64Array(n + 1);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const [lx, ly] = M.pts[i];
    X[i] = toWorldX(pl, lx, ly) * xf.k + xf.ox;
    Y[i] = toWorldY(pl, lx, ly) * xf.k + xf.oy;
    if (X[i] < minX) minX = X[i];
    if (X[i] > maxX) maxX = X[i];
    if (Y[i] < minY) minY = Y[i];
    if (Y[i] > maxY) maxY = Y[i];
  }
  X[n] = X[0];
  Y[n] = Y[0];
  const poolPx = Math.max(1, Math.round(M.poolRadius * k));
  const margin = 2;
  const bx0 = Math.max(0, Math.floor(minX) - margin), bx1 = Math.min(desk.w - 1, Math.ceil(maxX) + margin);
  const by0 = Math.max(0, Math.floor(minY) - margin), by1 = Math.min(desk.h - 1, Math.ceil(maxY) + margin);
  if (bx0 > bx1 || by0 > by1) return;
  const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
  const mask = new Float32Array(bw * bh);
  const xs = new Float64Array(n + 2);
  for (let r = 0; r < bh; r++) {
    const yc = by0 + r + 0.5;
    let c = 0;
    for (let e = 0; e < n; e++) {
      const ya = Y[e], yb = Y[e + 1];
      if ((ya <= yc) !== (yb <= yc)) xs[c++] = X[e] + ((yc - ya) * (X[e + 1] - X[e])) / (yb - ya);
    }
    if (c < 2) continue;
    const row = xs.subarray(0, c).sort();
    for (let q = 0; q + 1 < c; q += 2) {
      const xa = row[q] - bx0, xb = row[q + 1] - bx0;
      const p0 = Math.max(0, Math.floor(xa)), p1 = Math.min(bw - 1, Math.floor(xb));
      for (let p = p0; p <= p1; p++) {
        const cov = Math.min(p + 1, xb) - Math.max(p, xa);
        if (cov > 0) {
          const id = r * bw + p;
          mask[id] = Math.min(1, mask[id] + cov);
        }
      }
    }
  }
  // 竖向三点平滑：近水平的边不出锯齿。
  const tmp = new Float32Array(bw * bh), wide = new Float32Array(bw * bh);
  for (let x = 0; x < bw; x++) {
    for (let y = 0; y < bh; y++) {
      const a = mask[(y > 0 ? y - 1 : 0) * bw + x], b = mask[y * bw + x], c = mask[(y < bh - 1 ? y + 1 : y) * bw + x];
      tmp[y * bw + x] = 0.25 * a + 0.5 * b + 0.25 * c;
    }
  }
  mask.set(tmp);
  const inv = 1 / xf.k;
  const invS = pl ? 1 / (pl.scale * pl.scale) : 1;
  const local = (px, py) => {
    const wx = (px - xf.ox) * inv, wy = (py - xf.oy) * inv;
    if (!pl) return [wx, wy];
    const qx = wx - pl.x, qy = wy - pl.y;
    return [(pl.c * qx + pl.s * qy) * invS, (-pl.s * qx + pl.c * qy) * invS];
  };
  // 画入：前沿是一条起伏的湿边，正在画的那一侧同样积出深线。
  if (done < 1) {
    const R = M.reveal;
    const aa = 1.5 / k;
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        const id = y * bw + x;
        if (mask[id] <= 0) continue;
        const [lx, ly] = local(bx0 + x + 0.5, by0 + y + 0.5);
        let show;
        if (R.kind === 'radial') {
          const front = done * R.reach * (1 + 0.28 * (soft2(lx / 30 + 5.5, ly / 30 + 1.7) - 0.5));
          const d = Math.hypot(lx - R.at[0], (ly - R.at[1]) * 1.6);
          show = clamp01((front - d) / aa);
        } else {
          const along = lx * R.ux + ly * R.uy;
          const across = -lx * R.uy + ly * R.ux;
          const front = R.lo - R.wave + done * (R.hi - R.lo + 2 * R.wave) + R.wave * (soft1(M.seed + 9.3, across / 55) - 0.5) * 2;
          show = clamp01((front - along) / aa);
        }
        mask[id] *= show;
      }
    }
  }
  // 湿中湿：边先在湿纸上化开一圈，再在化开后的边上积色。
  if (M.feather > 0) {
    boxBlur(mask, wide, tmp, bw, bh, Math.max(1, Math.round(M.feather * k)));
    mask.set(wide);
  }
  boxBlur(mask, wide, tmp, bw, bh, poolPx);
  const T = paperSheet().tooth;
  const pool = o.pool ?? 0.8, gran = o.gran ?? 0.5, load = o.load ?? 1;
  const kv = o.kv;
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const id = y * bw + x;
      const m = mask[id];
      if (m <= 0.002) continue;
      const [lx, ly] = local(bx0 + x + 0.5, by0 + y + 0.5);
      let d = M.density * gradAt(M.grad, lx, ly);
      for (const hole of M.holes) {
        const qx = lx - hole.x, qy = ly - hole.y;
        const cr = Math.cos(hole.rot ?? 0), sr = Math.sin(hole.rot ?? 0);
        const ux = (qx * cr + qy * sr) / hole.rx, uy = (-qx * sr + qy * cr) / hole.ry;
        const g = 1 - ux * ux - uy * uy;
        if (g > 0) d *= 1 - hole.amt * smoothstep(0, 0.35, g);
      }
      const band = m - wide[id];
      const tooth = toothAt(T, lx, ly);
      d *= m * (1 + pool * 2.4 * (band > 0 ? band : 0)) * (1 + gran * 0.4 * (tooth - 0.5)) * load;
      const di = (by0 + y) * desk.w + bx0 + x;
      desk.r[di] += d * kv[0];
      desk.g[di] += d * kv[1];
      desk.b[di] += d * kv[2];
    }
  }
}

// ───────────────────────── 画入顺序 ─────────────────────────
/** 一件东西 = 按顺序画的一串笔与晕染；每一项按自己的分量占进度里的一段，前后搭一点。 */
function makeThing(id, cue, items, { overlap = 0.25, moving = false } = {}) {
  const weights = items.map((it) => (it.kind === 'stroke' ? it.len : (it.bbox[2] - it.bbox[0]) + (it.bbox[3] - it.bbox[1])));
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let acc = 0;
  const slots = weights.map((w) => {
    const a = (acc / total) * (1 - overlap);
    acc += w;
    return [a, (acc / total) * (1 - overlap) + overlap];
  });
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const it of items) {
    let b;
    if (it.kind === 'wash') b = it.bbox;
    else {
      b = [Infinity, Infinity, -Infinity, -Infinity];
      for (let i = 0; i < it.n; i++) {
        b[0] = Math.min(b[0], it.xs[i]);
        b[1] = Math.min(b[1], it.ys[i]);
        b[2] = Math.max(b[2], it.xs[i]);
        b[3] = Math.max(b[3], it.ys[i]);
      }
      const r = it.width;
      b = [b[0] - r, b[1] - r, b[2] + r, b[3] + r];
    }
    minX = Math.min(minX, b[0]);
    minY = Math.min(minY, b[1]);
    maxX = Math.max(maxX, b[2]);
    maxY = Math.max(maxY, b[3]);
  }
  return { id, cue, items, slots, moving, bbox: [minX, minY, maxX, maxY] };
}
/** 进度 p 时第 j 项画到几成。 */
export const itemProgress = (thing, j, p) => {
  const [a, b] = thing.slots[j];
  return clamp01((p - a) / (b - a));
};

// ───────────────────────── 这一页：北冥晨海 ─────────────────────────
/** 小船在纸面上的位置（局部原点在吃水线中点）与帆所在的局部范围。 */
export const BOAT_AT = Object.freeze({ x: 488, y: 492 });
export const SAIL_BOX = Object.freeze({ x0: -4, y0: -186, x1: 64, y1: -30 });
/** 鲲的身子中心（水圈从这里荡开）。 */
export const KUN_AT = Object.freeze({ x: 965, y: 445 });
/** 海面上留白的几道反光：{ x, y, rx, ry }。 */
export const GLINTS = Object.freeze([
  { x: 760, y: 348, rx: 120, ry: 3.2 },
  { x: 980, y: 352, rx: 90, ry: 2.6 },
  { x: 1180, y: 346, rx: 140, ry: 3.5 },
  { x: 560, y: 362, rx: 70, ry: 2.4 },
  { x: 300, y: 356, rx: 95, ry: 2.6 },
]);
/** 屏上的字：只用仓库三套字体子集里有的字。x, y 是纸面上的基线起点。 */
export const NOTES = Object.freeze([
  { key: 'title', size: 96, x: 150, y: 150, parts: [{ text: '北冥', family: 'MaShanZheng', weight: 400 }] },
  { key: 'dateline', size: 21, x: 156, y: 190, parts: [{ text: '远洋', family: 'NotoSansSC', weight: 300 }, { text: ' · 05:54', family: 'Barlow', weight: 400 }] },
  { key: 'note', size: 27, x: 1060, y: 238, parts: [{ text: '1.2 km', family: 'Barlow', weight: 400 }] },
]);
/** 三套子集各自收的字（见 fonts/LICENSE.md），屏上的字只能从这里取。 */
export const GLYPH_SETS = Object.freeze({
  NotoSansSC: '05:54 远洋聘书·回复截止06:00 识别中…未能识别 导航·吴淞口23km AI眼镜·品牌短片·概念样片 提醒距还有分钟已发送0123456789%',
  Barlow: '0123456789:·…%. kmAIKM',
  MaShanZheng: '北冥',
});

const range = (a, b, step) => {
  const out = [];
  for (let x = a; x <= b + 1e-6; x += step) out.push(x);
  return out;
};
const wavy = (x0, x1, y, amp, seed, step = 40) => range(x0, x1, step).map((x) => [x, y + amp * (soft1(seed, x / 70) - 0.5) * 2]);
const vertWiggle = (x, y0, y1, amp, seed) => range(y0, y1, 9).map((y, i) => [x + amp * (i % 2 ? 1 : -1) * (0.6 + 0.4 * hash1d(i, seed)), y]);

let SCENE = null;
/** 建一次整页的全部笔与晕染（纸面坐标；小船用自己的局部坐标）。 */
export function buildScene() {
  if (SCENE) return SCENE;
  const S = (spec) => prepStroke(spec);
  const Wsh = (spec) => prepWash(spec);
  const statics = [];

  // 天：先暖后冷两层晕染，叠出灰紫的过渡；海天线上方留一条纸色的亮带。
  statics.push(makeThing('skyWarm', 'skyWarm', [Wsh({
    poly: [...range(-200, 1640, 60).map((x) => [x, 118 + 16 * Math.sin(x / 300 + 1.9)]),
      ...range(-200, 1640, 30).reverse().map((x) => [x, 316 - 13 * Math.exp(-(((x - 1000) / 260) ** 2)) + 2 * Math.sin(x / 60)])],
    pigment: 'apricot', density: 1, seed: 3,
    grad: { axis: [0, 118, 0, 318], stops: [[0, 0.03], [0.5, 0.2], [0.88, 0.3], [1, 0.22]] },
    reveal: { kind: 'wipe', dir: [1, 0.1], wave: 70 }, jitter: 4, poolRadius: 6,
  })]));
  statics.push(makeThing('horizon', 'horizon', [S({
    path: range(-200, 1640, 230).map((x, i) => [x, HORIZON_Y + 0.6 + 0.7 * Math.sin(i * 1.7)]),
    width: 2.4, pigment: 'seaBlue', density: 0.5, dry: 0.55, profile: 'even', seed: 21, wobble: 0.3,
  })]));
  statics.push(makeThing('skyCool', 'skyCool', [Wsh({
    poly: [[-200, -120], [1640, -120],
      ...range(-200, 1640, 30).reverse().map((x) => [x, 178 + 22 * Math.sin(x / 240 + 0.7) + 10 * Math.sin(x / 97)])],
    pigment: 'skyBlue', density: 1, seed: 5,
    grad: { axis: [0, -120, 0, 190], stops: [[0, 0.4], [0.55, 0.22], [1, 0.05]] },
    reveal: { kind: 'wipe', dir: [1, 0.15], wave: 80 }, jitter: 5, poolRadius: 6,
  })]));

  // 远岛：远的一层淡、高、偏冷，近的一层深一点；山脚都化进海天线的雾里。
  const ridge = (x0, x1, peaks, base, seed) => {
    const top = range(x0, x1, 8).map((x) => {
      let h = 0;
      for (const [xc, ph, w] of peaks) h = Math.max(h, ph * Math.exp(-Math.pow(Math.abs(x - xc) / w, 1.6)));
      return [x, base - h - 3 * (soft1(seed, x / 23) - 0.5)];
    });
    return [...top, [x1, base + 1], [x0, base + 1]];
  };
  statics.push(makeThing('isles', 'isles', [
    Wsh({
      poly: ridge(740, 1660, [[900, 40, 90], [1060, 74, 120], [1230, 50, 100], [1420, 82, 130], [1590, 46, 90]], HORIZON_Y + 1, 31),
      pigment: 'violet', density: 1, seed: 7, grad: { axis: [0, 250, 0, HORIZON_Y], stops: [[0, 0.34], [0.6, 0.26], [1, 0.08]] },
      reveal: { kind: 'wipe', dir: [1, 0], wave: 30 }, jitter: 1.5, poolRadius: 4,
    }),
    Wsh({
      poly: ridge(1020, 1660, [[1140, 26, 70], [1320, 40, 90], [1500, 24, 80]], HORIZON_Y + 1, 37),
      pigment: 'violet', density: 1, seed: 9, grad: { axis: [0, 288, 0, HORIZON_Y], stops: [[0, 0.5], [1, 0.2]] },
      reveal: { kind: 'wipe', dir: [1, 0], wave: 24 }, jitter: 1.2, poolRadius: 4,
    }),
  ]));
  statics.push(makeThing('clouds', 'clouds', [
    S({ path: [[200, 92], [430, 87], [680, 95], [860, 91]], width: 18, pigment: 'violet', density: 0.2, dry: 0.82, profile: 'load', seed: 41 }),
    S({ path: [[260, 106], [500, 103], [740, 109]], width: 9, pigment: 'skyBlue', density: 0.28, dry: 0.85, profile: 'load', seed: 42 }),
    S({ path: [[880, 202], [1110, 197], [1360, 203], [1540, 199]], width: 20, pigment: 'violet', density: 0.18, dry: 0.82, profile: 'load', seed: 43 }),
    S({ path: [[960, 216], [1200, 213], [1420, 218]], width: 8, pigment: 'skyBlue', density: 0.3, dry: 0.85, profile: 'load', seed: 44 }),
    S({ path: [[140, 58], [380, 54], [580, 60]], width: 12, pigment: 'skyBlue', density: 0.22, dry: 0.85, profile: 'load', seed: 45 }),
  ], { overlap: 0.4 }));

  // 海上的笔触：几道长的横拖带飞白，再撒一片短促的小浪点；近处大、远处小，避开鲲和船。
  const swells = [[80, 520, 374, 4, 2], [-150, 400, 400, 5, 2.5], [1250, 1600, 394, 5, 2], [-180, 480, 566, 8, 4], [660, 1380, 584, 8, 4],
    [-60, 700, 622, 10, 5], [880, 1600, 652, 11, 5], [-200, 600, 690, 12, 6]];
  const bands = [[-200, 1640, 430, 46, 0.045], [-200, 1640, 540, 60, 0.055], [-200, 1640, 650, 76, 0.065]];
  const swellItems = bands.map(([x0, x1, y, w, d], i) => S({
    path: wavy(x0, x1, y, 6, 50 + i, 140), width: w, pigment: 'seaBlue', density: d, dry: 0.12, profile: 'even', seed: 50 + i, wobble: 0.3,
  }));
  swellItems.push(...swells.map(([x0, x1, y, w, amp], i) => S({
    path: wavy(x0, x1, y, amp, 60 + i, 60), width: w, pigment: 'seaBlue', density: 0.26, dry: 0.7, profile: 'load', seed: 60 + i,
  })));
  for (let k = 0, made = 0; k < 400 && made < 90; k++) {
    const y = 342 + 380 * Math.pow(hash1d(k, 301), 0.8);
    const x = -150 + 1750 * hash1d(k, 302);
    const nearKun = x > 620 && x < 1300 && y > 375 && y < 530;
    const nearBoat = x > 380 && x < 600 && y > 300 && y < 560;
    if (nearKun || nearBoat) continue;
    const depth = (y - HORIZON_Y) / 390;
    const len = (8 + 34 * hash1d(k, 303)) * (0.35 + depth);
    const w = (1.5 + 3.5 * hash1d(k, 304)) * (0.4 + depth);
    const sag = (hash1d(k, 305) - 0.5) * 3 * (0.4 + depth);
    swellItems.push(S({ path: [[x, y], [x + len * 0.5, y + sag], [x + len, y + 0.3 * sag]], width: w, pigment: 'seaBlue', density: 0.22 + 0.18 * hash1d(k, 306), dry: 0.45, profile: 'swell', seed: 400 + k }));
    made++;
  }
  statics.push(makeThing('swell', 'swell', swellItems, { overlap: 0.5 }));

  // 码头：先铺板面，再下桩、补暗面，然后栏杆，最后水里的倒影。
  const posts = [-130, -40, 50, 140, 230, 320, 392];
  statics.push(makeThing('pier', 'pier', [
    Wsh({ poly: [[-200, 444], [398, 447], [400, 462], [-200, 463]], pigment: 'umber', density: 0.5, seed: 11, jitter: 1.2, poolRadius: 3, reveal: { kind: 'wipe', dir: [1, 0], wave: 6 } }),
    Wsh({ poly: [[-200, 463], [400, 462], [396, 471], [-200, 472]], pigment: 'umber', density: 0.62, seed: 12, jitter: 0.8, poolRadius: 2, reveal: { kind: 'wipe', dir: [1, 0], wave: 4 } }),
    ...posts.map((x, i) => S({ path: [[x, 446], [x + 0.8, 485], [x + 1.5, 522]], width: 10, pigment: 'umber', density: 0.62, dry: 0.25, profile: 'post', seed: 80 + i })),
    ...posts.map((x, i) => S({ path: [[x + 4.5, 447], [x + 5.5, 520]], width: 2, pigment: 'sepia', density: 0.72, dry: 0.3, profile: 'even', seed: 90 + i })),
    S({ path: [[-200, 424], [100, 425.5], [398, 427]], width: 4, pigment: 'umber', density: 0.55, dry: 0.3, profile: 'even', seed: 99 }),
    ...range(-180, 380, 55).map((x, i) => S({ path: [[x, 426], [x + 0.5, 445]], width: 3, pigment: 'umber', density: 0.5, dry: 0.2, profile: 'even', seed: 110 + i })),
    ...posts.map((x, i) => S({ path: vertWiggle(x, 528, 592, 3, 130 + i), width: 8, pigment: 'umber', density: 0.24, dry: 0.7, profile: 'load', seed: 130 + i })),
  ], { overlap: 0.2 }));

  // 海鸥：每只两笔翅膀。
  statics.push(makeThing('gulls', 'gulls', [[452, 176, 15], [520, 150, 12], [586, 196, 17]].flatMap(([x, y, s], i) => [
    S({ path: [[x - s, y - s * 0.15], [x - s * 0.45, y - s * 0.42], [x, y]], width: 3.2, pigment: 'sepia', density: 0.62, dry: 0.15, profile: 'swell', seed: 150 + i * 2 }),
    S({ path: [[x, y], [x + s * 0.5, y - s * 0.45], [x + s * 1.05, y - s * 0.1]], width: 3.2, pigment: 'sepia', density: 0.62, dry: 0.15, profile: 'swell', seed: 151 + i * 2 }),
  ]), { overlap: 0.3 }));

  // 鲲：先在水下用淡紫晕开一团影子，再压出露出水面的深色背脊（叠在影子上变成靛色），背上留两道纸色反光。
  const kunTop = range(718, 1190, 8).map((x) => {
    const u = (x - 718) / 472;
    return [x, 434 - 47 * Math.pow(Math.sin(Math.PI * u), 0.75) * (1 - 0.25 * u)];
  });
  const body = range(700, 1215, 8).map((x) => {
    const v = (x - 700) / 515;
    const hh = 52 * (Math.pow(v, 0.45) * Math.pow(1 - v, 0.85)) / 0.432 + 4;
    return [x, 454 - hh * 0.95, 456 + hh * 1.05];
  });
  const tail = [[1236, 428], [1270, 414], [1252, 452], [1274, 496], [1236, 474]];
  statics.push(makeThing('kunShadow', 'kunShadow', [Wsh({
    poly: [...body.map(([x, a]) => [x, a]), ...tail, ...body.slice().reverse().map(([x, , b]) => [x, b])],
    pigment: 'violet', density: 1, seed: 13, jitter: 3, poolRadius: 9, feather: 5,
    grad: { axis: [0, 405, 0, 515], stops: [[0, 0.17], [1, 0.07]] },
    reveal: { kind: 'radial', at: [900, 455], reach: 380 },
  }),
  // 再顺着身子横扫几笔宽而湿的颜料：笔与笔交叠处更深，看得出是一笔一笔画的。
  ...[[700, 1150, 430, 30, 0.16], [690, 1210, 448, 38, 0.14], [720, 1180, 468, 34, 0.13], [760, 1120, 488, 26, 0.12], [1150, 1268, 452, 22, 0.14]].map(([x0, x1, y, w, d], i) => S({
    path: [[x0, y + 4], [(x0 + x1) / 2, y - 3 + 2 * i], [x1, y + 3]], width: w, pigment: i % 2 ? 'violet' : 'seaBlue', density: d, dry: 0.18, profile: 'swell', seed: 260 + i,
  })),
  ], { overlap: 0.35 }));
  statics.push(makeThing('kunBack', 'kunBack', [Wsh({
    poly: [...kunTop, ...range(718, 1190, 30).reverse().map((x) => [x, 434 + 2 * Math.sin(x / 45)])],
    pigment: 'seaBlue', density: 1, seed: 15, jitter: 1.2, poolRadius: 5,
    grad: { axis: [0, 386, 0, 436], stops: [[0, 0.5], [1, 0.3]] },
    holes: [{ x: 880, y: 402, rx: 70, ry: 4.5, rot: -0.06, amt: 0.85 }, { x: 1010, y: 401, rx: 30, ry: 3, rot: 0.08, amt: 0.7 }],
    reveal: { kind: 'wipe', dir: [1, -0.05], wave: 18 },
  })]));
  statics.push(makeThing('kunDetail', 'kunDetail', [
    S({ path: kunTop.filter((_, i) => i % 4 === 0).map(([x, y]) => [x, y + 9]), width: 16, pigment: 'seaBlue', density: 0.34, dry: 0.45, profile: 'swell', seed: 168 }),
    S({ path: kunTop.filter((_, i) => i > 6 && i < 50 && i % 4 === 1).map(([x, y]) => [x + 6, y + 22]), width: 12, pigment: 'violet', density: 0.3, dry: 0.5, profile: 'swell', seed: 169 }),
    S({ path: kunTop.filter((_, i) => i % 3 === 0).map(([x, y]) => [x, y - 0.8]), width: 2.6, pigment: 'sepia', density: 0.5, dry: 0.55, profile: 'swell', seed: 170 }),
    S({ path: [[748, 421], [751, 421]], width: 6, pigment: 'sepia', density: 0.82, dry: 0, profile: 'swell', seed: 171 }),
    S({ path: [[722, 430], [745, 427.5]], width: 1.8, pigment: 'sepia', density: 0.5, dry: 0.1, profile: 'even', seed: 172 }),
    S({ path: [[1002, 393], [1018, 380], [1030, 371]], width: 9, pigment: 'seaBlue', density: 0.7, dry: 0.2, profile: 'load', seed: 173 }),
    S({ path: [[1200, 434], [1236, 410], [1262, 392]], width: 13, pigment: 'seaBlue', density: 0.72, dry: 0.35, profile: 'load', seed: 174 }),
    S({ path: [[1206, 434], [1250, 428], [1282, 420]], width: 11, pigment: 'seaBlue', density: 0.65, dry: 0.35, profile: 'load', seed: 175 }),
    ...range(700, 1200, 62).map((x, i) => S({
      path: [[x, 437 + 3 * hash1d(i, 177)], [x + 22, 438], [x + 44, 437.5 + 2 * hash1d(i, 178)]], width: 6, pigment: 'seaBlue', density: 0.5, dry: 0.85, profile: 'load', seed: 180 + i,
    })),
  ], { overlap: 0.3 }));

  // 引线：从鲲背最高处拉到页边的手记。
  statics.push(makeThing('leader', 'leader', [
    S({ path: [[959, 389], [961, 389]], width: 5, pigment: 'sepia', density: 0.7, dry: 0, profile: 'swell', seed: 190 }),
    S({ path: [[960, 386], [990, 322], [1050, 246]], width: 1.8, pigment: 'sepia', density: 0.72, dry: 0.08, profile: 'even', seed: 191 }),
  ], { overlap: 0.1 }));

  // 小船（局部坐标，原点在吃水线中点）：船身、船舷、桅、横杆、朱红的帆，再是渔人和钓竿，最后船下倒影。
  const boat = makeThing('boat', 'boat', [
    Wsh({ poly: [[-78, -18], [-40, -15], [30, -15], [80, -21], [70, -6], [55, 4], [-50, 5], [-68, -4]], pigment: 'umber', density: 1, seed: 17,
      grad: { axis: [0, -18, 0, 5], stops: [[0, 0.55], [1, 0.8]] }, jitter: 0.8, poolRadius: 3, reveal: { kind: 'wipe', dir: [1, 0], wave: 5 } }),
    S({ path: [[-60, 2], [0, 3], [58, 2]], width: 7, pigment: 'sepia', density: 0.35, dry: 0.4, profile: 'swell', seed: 200 }),
    S({ path: [[-80, -19], [-40, -15.5], [30, -15.5], [82, -22]], width: 3, pigment: 'sepia', density: 0.78, dry: 0.3, profile: 'even', seed: 201 }),
    S({ path: [[-4, -17], [-2, -188]], width: 4.5, pigment: 'sepia', density: 0.72, dry: 0.2, profile: 'post', seed: 202 }),
    S({ path: [[-3, -30], [62, -36]], width: 3, pigment: 'sepia', density: 0.7, dry: 0.2, profile: 'even', seed: 203 }),
    Wsh({ poly: [[0, -182], [2, -34], [60, -38], [44, -80], [30, -130]], pigment: 'accent', density: 1, seed: 19,
      grad: { axis: [0, -182, 0, -34], stops: [[0, 0.5], [1, 0.72]] }, jitter: 1, poolRadius: 4, reveal: { kind: 'wipe', dir: [0, 1], wave: 6 } }),
    S({ path: [[4, -82], [40, -84]], width: 2, pigment: 'accent', density: 0.4, dry: 0.4, profile: 'even', seed: 204 }),
    S({ path: [[3, -132], [26, -133]], width: 2, pigment: 'accent', density: 0.4, dry: 0.4, profile: 'even', seed: 205 }),
    S({ path: [[-50, -18], [-51, -34], [-52, -50]], width: 10, pigment: 'sepia', density: 0.62, dry: 0.2, profile: 'post', seed: 206 }),
    S({ path: [[-53, -56], [-52, -60]], width: 9, pigment: 'sepia', density: 0.6, dry: 0, profile: 'swell', seed: 207 }),
    S({ path: [[-64, -59], [-52, -66], [-40, -59]], width: 3.5, pigment: 'sepia', density: 0.75, dry: 0.1, profile: 'swell', seed: 208 }),
    S({ path: [[-50, -42], [-62, -48]], width: 3.5, pigment: 'sepia', density: 0.62, dry: 0.1, profile: 'even', seed: 209 }),
    S({ path: [[-62, -48], [-96, -70], [-130, -92]], width: 1.6, pigment: 'sepia', density: 0.7, dry: 0.1, profile: 'load', seed: 210 }),
    S({ path: [[-130, -92], [-138, -40], [-140, 8]], width: 0.9, pigment: 'sepia', density: 0.35, dry: 0, profile: 'even', seed: 211 }),
    ...[-50, -15, 20, 50].map((x, i) => S({ path: vertWiggle(x, 9, 50, 3, 220 + i), width: 7, pigment: 'umber', density: 0.22, dry: 0.75, profile: 'load', seed: 220 + i })),
  ], { overlap: 0.2, moving: true });

  SCENE = { statics, boat };
  return SCENE;
}

/** 一圈水纹（只画前半圈）：半径随年龄长大，飞白的断口按固定参考长度取，所以随圈放大而不爬动。 */
export function ringStroke(age, idx) {
  const u = clamp01(age / RING_LIFE);
  const rx = 300 + 230 * (1 - Math.pow(1 - u, 3)), ry = rx * 0.11;
  const path = range(0.05, 0.95, 0.045).map((a) => [KUN_AT.x + rx * Math.cos(Math.PI * a), KUN_AT.y + ry * Math.sin(Math.PI * a)]);
  const fade = smoothstep(0, 0.15, u) * (1 - smoothstep(0.55, 1, u));
  return prepStroke({ path, width: 4.5, pigment: 'seaBlue', density: 0.5 * fade, dry: 0.85, profile: 'even', seed: 240 + idx, ref: 1500 });
}

// ───────────────────────── 海：一滴颜料在湿纸上晕开 ─────────────────────────
const horizonAt = (x) => HORIZON_Y + 1.6 * (soft1(77, x / 90) - 0.5);

/** 纸面一点的海水颜料浓度（不含颜料量与颗粒）；aa 是一个屏幕像素合多少纸面单位。 */
export function seaInk(wx, wy, bloom, pool, aa) {
  const R = bloom.radius;
  if (R <= 0) return 0;
  const dyH = wy - horizonAt(wx);
  if (dyH < -aa) return 0;
  const an = 1 + 0.9 * smoothstep(60, 420, R);
  const dx = (wx - DROP.x) / an, dy = wy - DROP.y;
  const q = Math.sqrt(dx * dx + dy * dy);
  // 菜花状的前沿：两档尺度的噪声推着它走。
  const wob = 1 + 0.2 * (soft2(wx / 38 + 2.2, wy / 38 + 6.1) - 0.5) + 0.1 * (soft2(wx / 13 + 7.4, wy / 13 + 3.3) - 0.5);
  const front = R * wob;
  const inside = front - q;
  if (inside < -aa) return 0;
  const cover = clamp01((inside + aa) / (2 * aa)) * clamp01((dyH + aa) / (2 * aa));
  const base = (0.12 + 0.4 * smoothstep(HORIZON_Y - 20, 780, wy)) * (0.86 + 0.28 * soft2(wx / 180 + 1.1, wy / 90 + 9.9));
  // 颜料被水推向外圈：落点附近浅，前沿和遇到干纸的海天线处积成深线。
  const light = 1 - 0.32 * Math.exp(-((q / (0.4 * R + 50)) ** 2));
  const rimFront = Math.exp(-Math.max(0, inside) / (3 + 0.012 * R));
  const rimTop = Math.exp(-Math.max(0, dyH) / 3);
  // 停过的水渍线：之后流过来的颜料会把它们慢慢冲淡，海铺满时就只剩一点影子。
  let tide = 0;
  const keep = 1 - 0.85 * smoothstep(300, 680, R);
  for (const Rk of bloom.marks) {
    const e = q - Rk * wob;
    tide += 0.32 * keep * Math.exp(-(e * e) / 12);
  }
  let reserve = 0;
  for (const gl of GLINTS) {
    const ux = (wx - gl.x) / gl.rx, uy = (wy - gl.y) / gl.ry;
    const g = 1 - ux * ux - uy * uy;
    if (g > 0) reserve = Math.max(reserve, smoothstep(0, 0.25, g));
  }
  return cover * base * light * (1 + pool * (1.4 * rimFront + 1.0 * rimTop + tide)) * (1 - 0.85 * reserve);
}

// ───────────────────────── 整页渲染 ─────────────────────────
export function makeStudio(params) {
  const P = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, params);
  const paperRgb = parseHexColor(P.paperTint, [239, 230, 211]).map((v) => v / 255);
  const kvs = Object.fromEntries(Object.entries(PIGMENT_HEX).map(([k, hex]) => [k, absorbOf(hex)]));
  kvs.accent = absorbOf(P.accentPigment);
  const dryK = P.dryBrush / 0.5;
  const opts = { pool: P.edgePool, gran: P.granulation, load: P.pigmentLoad, dryK };
  const sprites = new Map();
  let world = null, worldKey = null;
  const desks = new Map();

  const lay = (desk, xf, it, done, place) => {
    const o = { ...opts, done, place, kv: kvs[it.pigment] };
    if (it.kind === 'stroke') layStroke(desk, xf, it, o);
    else layWash(desk, xf, it, o);
  };
  const layThing = (desk, xf, thing, p, place = null) => {
    thing.items.forEach((it, j) => {
      const d = itemProgress(thing, j, p);
      if (d > 0) lay(desk, xf, it, d, place);
    });
  };
  /** 画完的一件东西：在纸面坐标里画一次，存成三张密度图。 */
  const spriteOf = (thing) => {
    if (sprites.has(thing.id)) return sprites.get(thing.id);
    const m = 14;
    const x0 = Math.floor(thing.bbox[0]) - m, y0 = Math.floor(thing.bbox[1]) - m;
    const w = Math.ceil(thing.bbox[2]) + m - x0, h = Math.ceil(thing.bbox[3]) + m - y0;
    const desk = makeDesk(w, h);
    layThing(desk, { k: 1, ox: -x0, oy: -y0 }, thing, 1);
    const sp = { x0, y0, w, h, r: desk.r, g: desk.g, b: desk.b };
    sprites.set(thing.id, sp);
    return sp;
  };
  /** 已画完的静物合成一张纸面密度图；画完的集合变了才重算。 */
  const worldFor = (st, scene) => {
    const done = scene.statics.filter((th) => st.paint[th.cue] >= 1);
    const key = done.map((th) => th.id).join('|');
    if (key === worldKey) return world;
    const n = PAPER_W * PAPER_H;
    if (!world) world = { r: new Float32Array(n), g: new Float32Array(n), b: new Float32Array(n) };
    else { world.r.fill(0); world.g.fill(0); world.b.fill(0); }
    for (const th of done) {
      const sp = spriteOf(th);
      for (let y = 0; y < sp.h; y++) {
        const wy = sp.y0 + y - PAPER_Y0;
        if (wy < 0 || wy >= PAPER_H) continue;
        for (let x = 0; x < sp.w; x++) {
          const wx = sp.x0 + x - PAPER_X0;
          if (wx < 0 || wx >= PAPER_W) continue;
          const si = y * sp.w + x, wi = wy * PAPER_W + wx;
          world.r[wi] += sp.r[si];
          world.g[wi] += sp.g[si];
          world.b[wi] += sp.b[si];
        }
      }
    }
    worldKey = key;
    return world;
  };

  function paint(st, W, H) {
    const scene = buildScene();
    const paper = paperSheet();
    const key = `${W}x${H}`;
    if (!desks.has(key)) desks.set(key, { desk: makeDesk(W, H), out: new Uint8ClampedArray(W * H * 4), col: new Float64Array(W), ix: new Int32Array(W), tx: new Float64Array(W), hz: new Float64Array(W) });
    const D = desks.get(key);
    const desk = D.desk, out = D.out;
    clearDesk(desk);
    const cam = st.camera;
    const S = (cam.s * W) / VIEW_W;
    const xf = { k: S, ox: W / 2 - cam.cx * S, oy: H / 2 - cam.cy * S };

    // 正在画的静物、会动的小船与水圈：按当前镜头直接画在屏幕上。
    for (const th of scene.statics) {
      const p = st.paint[th.cue];
      if (p > 0 && p < 1) layThing(desk, xf, th, p);
    }
    if (st.paint.boat > 0) layThing(desk, xf, scene.boat, st.paint.boat, placeAt(BOAT_AT.x, BOAT_AT.y + st.boat.dy, st.boat.roll));
    st.rings.forEach((age, i) => {
      if (age > 0 && age < RING_LIFE) layStroke(desk, xf, ringStroke(age, i), { ...opts, kv: kvs.seaBlue });
    });
    const wld = worldFor(st, scene);

    const ks = kvs.seaBlue;
    const aa = 0.75 / S;
    const pool = P.edgePool, gran = P.granulation, load = P.pigmentLoad;
    for (let x = 0; x < W; x++) {
      const wx = (x + 0.5 - W / 2) / S + cam.cx;
      const fx = Math.min(PAPER_W - 1.001, Math.max(0, wx - PAPER_X0 - 0.5));
      D.col[x] = wx;
      D.ix[x] = Math.floor(fx);
      D.tx[x] = fx - Math.floor(fx);
    }
    const { tone, tooth } = paper;
    const PW = PAPER_W;
    for (let y = 0, i = 0; y < H; y++) {
      const wy = (y + 0.5 - H / 2) / S + cam.cy;
      const fy = Math.min(PAPER_H - 1.001, Math.max(0, wy - PAPER_Y0 - 0.5));
      const iy = Math.floor(fy), ty = fy - iy;
      const vy = (y + 0.5) / H - 0.5;
      for (let x = 0; x < W; x++, i++) {
        const ix = D.ix[x], tx = D.tx[x];
        const a = iy * PW + ix, b = a + 1, c = a + PW, d = c + 1;
        const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
        const tn = tone[a] * w00 + tone[b] * w10 + tone[c] * w01 + tone[d] * w11;
        const th = tooth[a] * w00 + tooth[b] * w10 + tooth[c] * w01 + tooth[d] * w11;
        let odR = wld.r[a] * w00 + wld.r[b] * w10 + wld.r[c] * w01 + wld.r[d] * w11 + desk.r[i];
        let odG = wld.g[a] * w00 + wld.g[b] * w10 + wld.g[c] * w01 + wld.g[d] * w11 + desk.g[i];
        let odB = wld.b[a] * w00 + wld.b[b] * w10 + wld.b[c] * w01 + wld.b[d] * w11 + desk.b[i];
        const sea = seaInk(D.col[x], wy, st.bloom, pool, aa);
        if (sea > 0) {
          const ds = sea * load * (1 + gran * 0.4 * (th - 0.5));
          odR += ds * ks[0];
          odG += ds * ks[1];
          odB += ds * ks[2];
        }
        const vx = ((x + 0.5) / W - 0.5) * 1.6;
        const lit = tn * (1 - 0.07 * (vx * vx + vy * vy * 1.6)) * (1 + 0.035 * (th - 0.5));
        const o = i * 4;
        out[o] = Math.round(clamp01(paperRgb[0] * lit * Math.exp(-settleOd(odR))) * 255);
        out[o + 1] = Math.round(clamp01(paperRgb[1] * lit * Math.exp(-settleOd(odG))) * 255);
        out[o + 2] = Math.round(clamp01(paperRgb[2] * lit * Math.exp(-settleOd(odB))) * 255);
        out[o + 3] = 255;
      }
    }
    return out;
  }
  return { params: P, paint, paperRgb, kvs };
}

/** 手记：画完颜料后用字体写字，按书写方向从左到右露出，先垫一圈纸色再落两遍墨。 */
export function drawNotes(ctx2d, st, W, H) {
  if (typeof ctx2d.fillText !== 'function') return;
  const cam = st.camera;
  const S = (cam.s * W) / VIEW_W;
  const paper = parseHexColor(st.params.paperTint, [239, 230, 211]);
  ctx2d.save();
  ctx2d.setTransform(S, 0, 0, S, W / 2 - cam.cx * S, H / 2 - cam.cy * S);
  ctx2d.textBaseline = 'alphabetic';
  ctx2d.textAlign = 'left';
  for (const note of NOTES) {
    const p = st.paint[note.key] ?? 0;
    if (p <= 0) continue;
    const fonts = note.parts.map((part) => `${part.weight} ${note.size}px "${part.family}"`);
    const widths = note.parts.map((part, i) => {
      ctx2d.font = fonts[i];
      return ctx2d.measureText(part.text).width;
    });
    const total = widths.reduce((a, b) => a + b, 0);
    ctx2d.save();
    ctx2d.beginPath();
    ctx2d.rect(note.x - 8, note.y - note.size * 1.2, 16 + total * p, note.size * 1.6);
    ctx2d.clip();
    let x = note.x;
    note.parts.forEach((part, i) => {
      ctx2d.font = fonts[i];
      ctx2d.lineJoin = 'round';
      ctx2d.strokeStyle = `rgba(${paper[0]},${paper[1]},${paper[2]},0.4)`;
      ctx2d.lineWidth = Math.max(3, note.size * 0.08);
      ctx2d.strokeText(part.text, x, note.y);
      ctx2d.fillStyle = 'rgba(42,34,28,0.55)';
      ctx2d.fillText(part.text, x, note.y);
      ctx2d.fillText(part.text, x + 0.4, note.y + 0.2);
      x += widths[i];
    });
    ctx2d.restore();
  }
  ctx2d.restore();
}

// ───────────────────────── 像素滤镜：任意画面 → 湿画颜料 ─────────────────────────
/**
 * 亮度分成五档（色阶像颜料而不像软件），换成相对纸色的光学密度；
 * 纸越湿颜料晕得越开（随片子从湿到干），湿边积色、颗粒沉进纸纹，枯笔处露出纸纹凸起。
 */
export function pigmentFilter(rgba, w, h, st) {
  const P = st.params;
  const { tone, tooth } = paperSheet();
  const paper = parseHexColor(P.paperTint, [239, 230, 211]).map((v) => v / 255);
  const n = w * h;
  const od = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    const r = rgba[o] / 255, g = rgba[o + 1] / 255, b = rgba[o + 2] / 255;
    const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const band = Math.floor(L * 5);
    const Lq = (band + smoothstep(0.3, 0.7, L * 5 - band)) / 5;
    const k = L > 1e-3 ? Lq / L : 1;
    const ch = [r * k, g * k, b * k];
    for (let c = 0; c < 3; c++) od[c][i] = -Math.log(clamp(ch[c] / paper[c], 0.03, 1)) * P.pigmentLoad;
  }
  const wet = st.wetness ?? 0.5;
  const rBleed = Math.max(1, Math.round(1 + 3 * wet));
  const rPool = rBleed + 3;
  const tmp = new Float32Array(n), soft = new Float32Array(n), wide = new Float32Array(n);
  const out = new Uint8ClampedArray(rgba.length);
  const res = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let c = 0; c < 3; c++) {
    boxBlur(od[c], soft, tmp, w, h, rBleed);
    boxBlur(od[c], wide, tmp, w, h, rPool);
    const mixW = 0.2 + 0.6 * wet;
    for (let i = 0; i < n; i++) {
      const v = od[c][i] + (soft[i] - od[c][i]) * mixW;
      const rim = v - wide[i];
      res[c][i] = v + (rim > 0 ? rim * P.edgePool * 1.6 : 0);
    }
  }
  for (let y = 0, i = 0; y < h; y++) {
    const py = y % PAPER_H;
    for (let x = 0; x < w; x++, i++) {
      const pi = py * PAPER_W + (x % PAPER_W);
      const th = tooth[pi];
      const grain = 1 + P.granulation * 1.1 * (th - 0.5);
      const dry = 1 - P.dryBrush * 0.6 * smoothstep(0.35, 0.05, th);
      const lit = tone[pi];
      const o = i * 4;
      out[o] = Math.round(clamp01(paper[0] * lit * Math.exp(-res[0][i] * grain * dry)) * 255);
      out[o + 1] = Math.round(clamp01(paper[1] * lit * Math.exp(-res[1][i] * grain * dry)) * 255);
      out[o + 2] = Math.round(clamp01(paper[2] * lit * Math.exp(-res[2][i] * grain * dry)) * 255);
      out[o + 3] = rgba[o + 3];
    }
  }
  return out;
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let lastState = null;
  const studios = new Map();
  const studioFor = (p) => {
    const k = JSON.stringify(p);
    if (!studios.has(k)) studios.set(k, makeStudio(p));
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
        drawNotes(ctx2d, st, W, H);
      },
      process(rgba, size) {
        if (!lastState) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
        const [w, h] = checkRgba(rgba, size, CARD_ID);
        return pigmentFilter(rgba, w, h, lastState);
      },
    },
    dispose() {
      lastState = null;
      studios.clear();
    },
  };
}
