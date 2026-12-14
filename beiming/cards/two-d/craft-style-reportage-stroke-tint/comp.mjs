// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 urban-sketch 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/urban-sketch/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 街头速写淡彩：整页逐像素的钢笔淡彩渲染，外加把任意画面转成钢笔淡彩的像素滤镜。
// 一页纸只烘焙一次：纸的斑驳与纸齿、带笔顺时间的墨线层、叠乘的淡彩层（错开墨线、积边、颗粒沉进纸纹）、
// 页边（带噪声的圆角边界、边内白洞、边外色点、左下留白）、颜色到达场。每帧只做三件事：
// 按镜头取样纸面（墨线按时间显影、淡彩按到达场带湿边显影），在屏幕层上画会动的东西（鲲、水柱、渔人、海鸥、落款），再叠起来。
// 全程纯 JS，不用字体、不用 WebGL。
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  CARD_ID, FISHER, FLUKE_X, HORIZON_Y, KUN, PAGE_H, PAGE_W, PARAMS_SPEC, PEN_GROUPS, RING_LIFE, SIGN, SPOUT,
  arrivalAt, evaluate, washPigment,
} from './evaluate.mjs';

/** 墨线盖住纸的比例：钢笔线不是纯平涂，留一点纸色。 */
export const INK_COVER = 0.96;

const unit = (hex) => parseHexColor(hex, [128, 128, 128]).map((v) => v / 255);
const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// 少数几种颜料，在纸上混：暗面一律混向同一个冷紫灰，远处一律混向同一个雾色。
const PIG = {
  sky: unit('#8db4da'),
  skyDeep: unit('#6d90bd'),
  belly: unit('#ab9fc4'),
  haze: unit('#b9c3d0'),
  violet: unit('#55578a'),
  sea: unit('#4b95b4'),
  seaDeep: unit('#2d7292'),
  seaLight: unit('#8fc4cd'),
  rock: unit('#cba672'),
  hill: unit('#7c9d54'),
  grass: unit('#9cb946'),
  wall: unit('#e4c593'),
  ochre: unit('#d99b52'),
  pink: unit('#de967e'),
  slate: unit('#7888aa'),
  terra: unit('#c85636'),
  stone: unit('#d1b487'),
  hullRed: unit('#cb3f29'),
  hullTeal: unit('#1f7d8e'),
  wood: unit('#cc974e'),
  oilskin: unit('#eaaa26'),
  boot: unit('#4d5d5a'),
  kun: unit('#38608e'),
  lamp: unit('#eca535'),
  beacon: unit('#cf3b28'),
};
const LEAVES = ['#d6d266', '#a6c04a', '#77a03f', '#4f7a34', '#365b2f'].map(unit);
const shadeOf = (c) => mixc(c, PIG.violet, 0.45);
const farOf = (c) => mixc(c, PIG.haze, 0.5);

// ───────────────────────── 平滑噪声：256 格点表 ─────────────────────────
const NT = 256;
const NM = NT - 1;
let NOISE = null;
function noiseTable() {
  NOISE = new Float32Array(NT * NT);
  for (let j = 0; j < NT; j++) for (let i = 0; i < NT; i++) NOISE[j * NT + i] = hash2d(i, j, 40961);
  return NOISE;
}
/** 二维平滑噪声，[0, 1]。 */
export function grain(x, y) {
  const T = NOISE ?? noiseTable();
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const x0 = xi & NM;
  const y0 = yi & NM;
  const x1 = (x0 + 1) & NM;
  const y1 = (y0 + 1) & NM;
  const a = T[y0 * NT + x0];
  const b = T[y0 * NT + x1];
  const c = T[y1 * NT + x0];
  const d = T[y1 * NT + x1];
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
const along = (s, row) => grain(s, row * 17.3 + 0.5);

// ───────────────────────── 画层与形状 ─────────────────────────
/** 一个画层：像素 (px, py) 的中心对应纸面坐标 ((px + .5) / k + ox, (py + .5) / k + oy)。 */
export function makeLayer(w, h, { k = 1, ox = 0, oy = 0, withTime = false } = {}) {
  const n = w * h;
  return {
    w, h, n, k, ox, oy,
    ink: new Float32Array(n),
    time: withTime ? new Float32Array(n).fill(1e9) : null,
    wr: new Float32Array(n).fill(1),
    wg: new Float32Array(n).fill(1),
    wb: new Float32Array(n).fill(1),
    knock: new Float32Array(n),
  };
}
function resetLayer(L, k, ox, oy) {
  L.k = k; L.ox = ox; L.oy = oy;
  L.ink.fill(0); L.wr.fill(1); L.wg.fill(1); L.wb.fill(1); L.knock.fill(0);
}
function pixBox(L, x0, y0, x1, y1) {
  return [
    Math.max(0, Math.floor((x0 - L.ox) * L.k)),
    Math.max(0, Math.floor((y0 - L.oy) * L.k)),
    Math.min(L.w - 1, Math.ceil((x1 - L.ox) * L.k)),
    Math.min(L.h - 1, Math.ceil((y1 - L.oy) * L.k)),
  ];
}

/** 多边形：sd 是到边的有向距离（里面为负）。 */
export function polyShape(pts) {
  const n = pts.length;
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    xs[i] = pts[i][0]; ys[i] = pts[i][1];
    x0 = Math.min(x0, xs[i]); x1 = Math.max(x1, xs[i]);
    y0 = Math.min(y0, ys[i]); y1 = Math.max(y1, ys[i]);
  }
  return {
    x0, y0, x1, y1,
    sd(px, py) {
      let inside = false;
      let best = Infinity;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const ax = xs[j], ay = ys[j], bx = xs[i], by = ys[i];
        if ((by > py) !== (ay > py) && px < ((ax - bx) * (py - by)) / (ay - by) + bx) inside = !inside;
        const ex = ax - bx, ey = ay - by, qx = px - bx, qy = py - by;
        let h = (qx * ex + qy * ey) / (ex * ex + ey * ey || 1e-9);
        h = h < 0 ? 0 : h > 1 ? 1 : h;
        const dx = qx - ex * h, dy = qy - ey * h;
        const d = dx * dx + dy * dy;
        if (d < best) best = d;
      }
      const d = Math.sqrt(best);
      return inside ? -d : d;
    },
  };
}
export function ellShape(cx, cy, rx, ry) {
  const m = Math.min(rx, ry);
  return {
    x0: cx - rx, y0: cy - ry, x1: cx + rx, y1: cy + ry,
    sd(x, y) {
      const qx = (x - cx) / rx, qy = (y - cy) / ry;
      return (Math.sqrt(qx * qx + qy * qy) - 1) * m;
    },
  };
}
function blobShape(circles) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y, r] of circles) {
    x0 = Math.min(x0, x - r); x1 = Math.max(x1, x + r); y0 = Math.min(y0, y - r); y1 = Math.max(y1, y + r);
  }
  return {
    x0, y0, x1, y1,
    sd(px, py) {
      let d = Infinity;
      for (const [x, y, r] of circles) d = Math.min(d, Math.hypot(px - x, py - y) - r);
      return d;
    },
  };
}
const rectPts = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

// ───────────────────────── 淡彩：叠乘、积边、颗粒 ─────────────────────────
/**
 * 一层淡彩：形状整体按 (dx, dy) 错开，边界按噪声起伏，2–3 遍叠乘；边内几个像素颜料更多（干后积边），
 * 颜料按纸纹颗粒沉淀。col 是颜料盖满时透出的颜色。
 */
export function tint(L, shape, col, o = {}) {
  const a = o.a ?? 0.5, layers = o.layers ?? 2, jit = o.jit ?? 6, fq = o.freq ?? 0.02;
  const rim = o.rim ?? 0.4, rimW = o.rimW ?? 5, gran = o.gran ?? 0.36, vary = o.vary ?? 0.56;
  const dx = o.dx ?? 0, dy = o.dy ?? 0, seed = o.seed ?? 1, clip = o.clip ?? null;
  const k = L.k;
  const cr = 1 - col[0], cg = 1 - col[1], cb = 1 - col[2];
  for (let l = 0; l < layers; l++) {
    const amp = jit * (1 + 0.3 * l);
    const reach = amp * 1.4 + 1.5 / k;
    const al = (a / layers) * (1.15 - 0.15 * l);
    const so = seed * 13.7 + l * 41.3;
    const [px0, py0, px1, py1] = pixBox(L, shape.x0 + dx - reach, shape.y0 + dy - reach, shape.x1 + dx + reach, shape.y1 + dy + reach);
    for (let py = py0; py <= py1; py++) {
      const wy = (py + 0.5) / k + L.oy;
      const sy = wy - dy;
      let i = py * L.w + px0;
      for (let px = px0; px <= px1; px++, i++) {
        const wx = (px + 0.5) / k + L.ox;
        const sx = wx - dx;
        let d = shape.sd(sx, sy);
        if (d > reach) continue;
        d += (grain(sx * fq + so, sy * fq - so) - 0.5) * 2 * amp + (grain(sx * fq * 4.3 - so, sy * fq * 4.3 + so) - 0.5) * 0.7 * amp;
        const cov = 0.5 - d * k;
        if (cov <= 0) continue;
        let pig = al * (cov >= 1 ? 1 : cov) * (1 + rim * (d < 0 ? Math.exp(d / rimW) : 1));
        // 颜料不均：大块的浓淡起伏，加上沉进纸纹的颗粒（细的一层看近景，粗的一层整页拉远时还看得见）。
        if (vary > 0) pig *= 1 - vary * 0.5 + vary * grain(wx * 0.009 + so, wy * 0.009 - so);
        if (gran > 0) pig *= 1 - gran * 0.5 + gran * (0.55 * grain(wx * 0.37 + so, wy * 0.37) + 0.45 * grain(wx * 0.085 - so, wy * 0.085 + so));
        if (clip) pig *= clip(wx, wy);
        if (pig <= 0) continue;
        if (pig > 0.98) pig = 0.98;
        L.wr[i] *= 1 - pig * cr;
        L.wg[i] *= 1 - pig * cg;
        L.wb[i] *= 1 - pig * cb;
      }
    }
  }
}

/** 留白：把形状里的颜色洗回纸色（a 是洗掉几成）；knock 为真时只记在挖空层上，用来盖住纸面上已有的线和色。 */
export function lift(L, shape, a = 0.9, o = {}) {
  const jit = o.jit ?? 3, fq = o.freq ?? 0.03, seed = o.seed ?? 3, knock = o.knock ?? false;
  const k = L.k;
  const reach = jit * 1.4 + 1.5 / k;
  const [px0, py0, px1, py1] = pixBox(L, shape.x0 - reach, shape.y0 - reach, shape.x1 + reach, shape.y1 + reach);
  for (let py = py0; py <= py1; py++) {
    const wy = (py + 0.5) / k + L.oy;
    let i = py * L.w + px0;
    for (let px = px0; px <= px1; px++, i++) {
      const wx = (px + 0.5) / k + L.ox;
      let d = shape.sd(wx, wy);
      if (d > reach) continue;
      if (jit > 0) d += (grain(wx * fq + seed, wy * fq - seed) - 0.5) * 2 * jit;
      const cov = 0.5 - d * k;
      if (cov <= 0) continue;
      const f = a * (cov >= 1 ? 1 : cov);
      if (knock) {
        if (f > L.knock[i]) L.knock[i] = f;
      } else {
        L.wr[i] += (1 - L.wr[i]) * f;
        L.wg[i] += (1 - L.wg[i]) * f;
        L.wb[i] += (1 - L.wb[i]) * f;
      }
    }
  }
}

/** 一片叶形色点（树冠、页边碎点）：拉长的不规则小块，轮廓半径沿一圈按平滑噪声起伏；mode 为 lift 时是白洞。 */
export function dab(L, x, y, r, ang, col, a, seed, mode = 'tint') {
  const el = 1.15 + hash1d(seed, 5) * 0.5;
  const ph = hash1d(seed, 7) * 200;
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const k = L.k;
  const R = r * el * 1.4 + 1.5 / k;
  const [px0, py0, px1, py1] = pixBox(L, x - R, y - R, x + R, y + R);
  for (let py = py0; py <= py1; py++) {
    const wy = (py + 0.5) / k + L.oy;
    let i = py * L.w + px0;
    for (let px = px0; px <= px1; px++, i++) {
      const wx = (px + 0.5) / k + L.ox;
      const qx = wx - x, qy = wy - y;
      const lx = (qx * ca + qy * sa) / el;
      const ly = -qx * sa + qy * ca;
      const th = Math.atan2(ly, lx);
      const rr = r * (0.62 + 0.55 * grain(Math.cos(th) * 1.4 + ph, Math.sin(th) * 1.4 + ph));
      const cov = 0.5 - (Math.sqrt(lx * lx + ly * ly) - rr) * k;
      if (cov <= 0) continue;
      const f = a * (cov >= 1 ? 1 : cov);
      if (mode === 'lift') {
        L.wr[i] += (1 - L.wr[i]) * f;
        L.wg[i] += (1 - L.wg[i]) * f;
        L.wb[i] += (1 - L.wb[i]) * f;
      } else {
        L.wr[i] *= 1 - f * (1 - col[0]);
        L.wg[i] *= 1 - f * (1 - col[1]);
        L.wb[i] *= 1 - f * (1 - col[2]);
      }
    }
  }
}

// ───────────────────────── 钢笔：抖、出头、断笔、收笔变细 ─────────────────────────
function catmull(pts, per) {
  const out = [];
  const n = pts.length;
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n - 1, i + 2)];
    for (let j = 0; j < per; j++) {
      const t = j / per, t2 = t * t, t3 = t2 * t;
      out.push([0, 1].map((c) => 0.5 * ((2 * p1[c]) + (-p0[c] + p2[c]) * t + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t2 + (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * t3)));
    }
  }
  out.push([pts[n - 1][0], pts[n - 1][1]]);
  return out;
}
function resample(pts, step) {
  const out = [[pts[0][0], pts[0][1]]];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1][0], ay = pts[i - 1][1], bx = pts[i][0], by = pts[i][1];
    const len = Math.hypot(bx - ax, by - ay);
    let s = step - carry;
    while (s <= len) {
      out.push([ax + ((bx - ax) * s) / len, ay + ((by - ay) * s) / len]);
      s += step;
    }
    carry = len - (s - step);
  }
  const last = pts[pts.length - 1];
  const tail = out[out.length - 1];
  if (Math.hypot(last[0] - tail[0], last[1] - tail[1]) > step * 0.3) out.push([last[0], last[1]]);
  return out;
}

/** 把一条折线准备成一笔钢笔线：沿法向慢抖、两头出头、起收笔变细、长线偶尔断一下。 */
export function pen(pts, o = {}) {
  const w = o.w ?? 2.4, wob = o.wob ?? 1, seed = o.seed ?? 1;
  const smooth = o.smooth ?? pts.length >= 5;
  let P = smooth ? catmull(pts, 6) : pts.map((p) => [p[0], p[1]]);
  P = resample(P, o.step ?? Math.max(1.6, w * 1.2));
  if (P.length < 2) P = [[pts[0][0], pts[0][1]], [pts[pts.length - 1][0], pts[pts.length - 1][1]]];
  const over = o.over ?? 4;
  if (over > 0 && P.length >= 2) {
    const ext = (a, b, d) => {
      const l = Math.hypot(a[0] - b[0], a[1] - b[1]) || 1;
      return [a[0] + ((a[0] - b[0]) / l) * d, a[1] + ((a[1] - b[1]) / l) * d];
    };
    P.unshift(ext(P[0], P[1], over * (0.15 + 0.45 * hash1d(11, seed))));
    P.push(ext(P[P.length - 1], P[P.length - 2], over * (0.45 + 0.8 * hash1d(12, seed))));
  }
  const n = P.length;
  const xs = new Float32Array(n), ys = new Float32Array(n), wd = new Float32Array(n), cum = new Float32Array(n);
  const ph = hash1d(13, seed) * 200;
  const fr = (o.freq ?? 0.02) * (0.75 + 0.5 * hash1d(14, seed));
  let s = 0;
  for (let i = 0; i < n; i++) {
    if (i) s += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
    const a = P[Math.max(0, i - 1)], b = P[Math.min(n - 1, i + 1)];
    let nx = -(b[1] - a[1]), ny = b[0] - a[0];
    const nl = Math.hypot(nx, ny) || 1;
    nx /= nl; ny /= nl;
    const off = (along(s * fr + ph, 3) - 0.5) * 2 * wob + (along(s * fr * 4.6 + ph, 7) - 0.5) * 0.7 * wob;
    xs[i] = P[i][0] + nx * off;
    ys[i] = P[i][1] + ny * off;
    const u = n > 1 ? i / (n - 1) : 0;
    const taper = Math.pow(Math.sin(Math.PI * clamp(u * 1.08 - 0.04, 0, 1)), 0.4);
    wd[i] = w * (0.55 + 0.45 * taper) * (0.86 + 0.28 * along(s * 0.013 + ph, 11));
  }
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]);
  const L = cum[n - 1] || 1e-6;
  let gap = null;
  if (L > 70 && hash1d(15, seed) < (o.gap ?? 0.4)) {
    const g0 = 0.22 + 0.55 * hash1d(16, seed);
    gap = [g0, g0 + (3 + 6 * hash1d(17, seed)) / L];
  }
  return { xs, ys, wd, cum, L, n, gap, alpha: o.alpha ?? 1 };
}

/**
 * 把一笔落到画层上：p 是画到几成、from 是从尾巴擦掉几成；画层带时间时，每一段记下笔走到这里的时刻（t0 + dur · 弧长比）。
 */
export function inkStroke(L, st, o = {}) {
  const p = o.p ?? 1, from = o.from ?? 0;
  if (p <= 0 || from >= p) return;
  const alpha = (o.alpha ?? 1) * st.alpha * INK_COVER;
  const t0 = o.t0 ?? 0, dur = o.dur ?? 0;
  const end = st.L * Math.min(1, p), beg = st.L * from;
  const k = L.k;
  const { xs, ys, wd, cum } = st;
  for (let s = 1; s < st.n; s++) {
    const s0 = cum[s - 1], s1 = cum[s];
    if (s0 >= end) break;
    if (s1 <= beg) continue;
    const um = (s0 + s1) * 0.5 / st.L;
    if (st.gap && um > st.gap[0] && um < st.gap[1]) continue;
    let ax = xs[s - 1], ay = ys[s - 1], bx = xs[s], by = ys[s];
    const sl = s1 - s0 || 1e-6;
    if (s1 > end) { const f = (end - s0) / sl; bx = ax + (bx - ax) * f; by = ay + (by - ay) * f; }
    if (s0 < beg) { const f = (beg - s0) / sl; ax += (xs[s] - ax) * f; ay += (ys[s] - ay) * f; }
    const hw = (wd[s - 1] + wd[s]) * 0.25 * k;
    const hwp = Math.max(hw, 0.55);
    const thin = Math.min(1, 0.45 + 0.55 * (hw / 0.55));
    const a = alpha * thin;
    const reach = (hwp + 1) / k;
    const [px0, py0, px1, py1] = pixBox(L, Math.min(ax, bx) - reach, Math.min(ay, by) - reach, Math.max(ax, bx) + reach, Math.max(ay, by) + reach);
    const ex = bx - ax, ey = by - ay, ee = ex * ex + ey * ey || 1e-9;
    const tt = t0 + dur * (s0 / st.L);
    for (let py = py0; py <= py1; py++) {
      const wy = (py + 0.5) / k + L.oy;
      let i = py * L.w + px0;
      for (let px = px0; px <= px1; px++, i++) {
        const wx = (px + 0.5) / k + L.ox;
        let h = ((wx - ax) * ex + (wy - ay) * ey) / ee;
        h = h < 0 ? 0 : h > 1 ? 1 : h;
        const qx = wx - ax - ex * h, qy = wy - ay - ey * h;
        const cov = hwp + 0.5 - Math.sqrt(qx * qx + qy * qy) * k;
        if (cov <= 0) continue;
        const v = (cov >= 1 ? 1 : cov) * a;
        if (L.time && (v > 0.2 || L.ink[i] <= 0.2) && tt < L.time[i]) L.time[i] = tt;
        if (v > L.ink[i]) L.ink[i] = v;
      }
    }
  }
}

// ───────────────────────── 手写字形：钢笔笔画骨架（单位方框，y 向下） ─────────────────────────
const ring = (cx, cy, rx, ry, n, a0 = -Math.PI / 2, turns = 1.06) =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 - (i / n) * Math.PI * 2 * turns;
    return [cx + Math.cos(a) * rx, cy + Math.sin(a) * ry];
  });
export const GLYPHS = Object.freeze({
  北: [
    [[0.36, 0.1], [0.37, 0.88]],
    [[0.1, 0.41], [0.37, 0.4]],
    [[0.08, 0.8], [0.37, 0.65]],
    [[0.86, 0.24], [0.62, 0.42]],
    [[0.62, 0.06], [0.62, 0.8], [0.67, 0.9], [0.9, 0.9], [0.93, 0.78]],
  ],
  冥: [
    [[0.13, 0.08], [0.14, 0.2]],
    [[0.14, 0.09], [0.87, 0.09], [0.84, 0.2]],
    [[0.3, 0.27], [0.3, 0.53]],
    [[0.3, 0.27], [0.7, 0.27], [0.7, 0.53]],
    [[0.31, 0.4], [0.69, 0.4]],
    [[0.31, 0.53], [0.69, 0.53]],
    [[0.48, 0.58], [0.53, 0.64]],
    [[0.07, 0.69], [0.93, 0.68]],
    [[0.4, 0.73], [0.34, 0.85], [0.19, 0.96]],
    [[0.6, 0.74], [0.7, 0.85], [0.81, 0.94]],
  ],
  0: [ring(0.3, 0.5, 0.25, 0.46, 14)],
  1: [[[0.14, 0.2], [0.34, 0.04], [0.34, 0.98]]],
  2: [[[0.06, 0.24], [0.14, 0.08], [0.32, 0.02], [0.5, 0.12], [0.52, 0.32], [0.34, 0.6], [0.05, 0.96], [0.58, 0.95]]],
  4: [[[0.44, 0.98], [0.44, 0.03], [0.04, 0.68], [0.6, 0.68]]],
  6: [[[0.5, 0.08], [0.32, 0.04], [0.14, 0.24], [0.06, 0.6], [0.14, 0.9], [0.34, 0.97], [0.52, 0.84], [0.52, 0.62], [0.34, 0.5], [0.12, 0.6]]],
  '.': [[[0.1, 0.94], [0.16, 0.95]]],
  ':': [[[0.12, 0.34], [0.18, 0.35]], [[0.12, 0.88], [0.18, 0.89]]],
});
const ADVANCE = { '.': 0.3, ':': 0.32, ' ': 0.45 };
/** 一行手写：返回按笔顺排好的笔画（纸面坐标）。 */
export function handLine(text, x, y, size) {
  const out = [];
  let cx = x;
  for (const ch of text) {
    const g = GLYPHS[ch];
    if (g) for (const s of g) out.push(s.map(([u, v]) => [cx + u * size, y + v * size]));
    cx += size * (ADVANCE[ch] ?? (/[0-9]/.test(ch) ? 0.66 : 1.12));
  }
  return out;
}
const TITLE_AT = { x: 150, y: 900, size: 120 };
const NOTE_AT = { x: 158, y: 1036, size: 36 };
const SUN_AT = { x: 418, y: 1054, r: 12 };

// ───────────────────────── 页边：带噪声的圆角边界，左下整块留白 ─────────────────────────
function roundRectSd(x, y, x0, y0, x1, y1, r) {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const qx = Math.abs(x - cx) - ((x1 - x0) / 2 - r);
  const qy = Math.abs(y - cy) - ((y1 - y0) / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
/** 着色区的有向距离（里面为负）。 */
export function paintEdgeSd(x, y) {
  const body = roundRectSd(x, y, 72, 58, 1930, 1012, 46);
  const corner = roundRectSd(x, y, -200, 880, 650, 1400, 70);
  return Math.max(body, -corner)
    + (grain(x * 0.0042 + 3.1, y * 0.0042 + 7.7) - 0.5) * 2 * 40
    + (grain(x * 0.021, y * 0.021 + 5) - 0.5) * 2 * 11;
}

// ───────────────────────── 整页：一次烘焙 ─────────────────────────
function span01(t, a, b) { return clamp((t - a) / (b - a), 0, 1); }

function bakePage(P) {
  const page = makeLayer(PAGE_W, PAGE_H, { withTime: true });
  const WS = P.washStrength;
  const MR = P.misregister;
  const wash = (shape, col, a, o = {}) => tint(page, shape, col, { dx: MR, dy: MR * 0.6, ...o, a: a * WS });
  const reserve = (shape, a = 0.9, o = {}) => lift(page, shape, a, o);
  const strokes = [];
  const draw = (group, pts, o = {}) => strokes.push({ group, st: pen(pts, { seed: strokes.length * 7 + 101, ...o }) });
  const H0 = HORIZON_Y;

  // —— 天：几块大而淡的蓝，往上越淡；云是留白，云肚子带一点紫灰
  wash(polyShape(rectPts(-40, -40, PAGE_W + 40, H0 + 3)), PIG.sky, 0.36, {
    jit: 60, freq: 0.0035, layers: 2, rim: 0.1, seed: 1, clip: (x, y) => 0.3 + 0.7 * smoothstep(20, 430, y),
  });
  wash(ellShape(660, 140, 380, 96), PIG.skyDeep, 0.26, { jit: 40, freq: 0.006, rim: 0.25, seed: 2 });
  wash(ellShape(1390, 118, 430, 88), PIG.skyDeep, 0.22, { jit: 40, freq: 0.006, rim: 0.25, seed: 3 });
  wash(ellShape(1730, 262, 230, 70), PIG.skyDeep, 0.15, { jit: 30, freq: 0.008, rim: 0.2, seed: 4 });
  const clouds = [
    [[470, 252, 46], [530, 226, 60], [602, 232, 54], [660, 256, 38], [420, 264, 28]],
    [[1340, 302, 40], [1396, 280, 54], [1460, 287, 50], [1516, 302, 34]],
    [[1782, 206, 28], [1826, 192, 38], [1870, 207, 26]],
  ];
  for (const [ci, c] of clouds.entries()) {
    const sh = blobShape(c);
    reserve(sh, 0.88, { jit: 7, freq: 0.03, seed: 20 + ci });
    const cx = (sh.x0 + sh.x1) / 2;
    wash(ellShape(cx, sh.y1 - 10, (sh.x1 - sh.x0) * 0.42, 14), PIG.belly, 0.3, { jit: 6, freq: 0.03, rim: 0.3, seed: 24 + ci });
  }
  for (const [ci, c] of clouds.slice(0, 2).entries()) {
    for (const [j, [x, y, r]] of c.entries()) {
      if (j % 2 === 1 && ci === 1) continue;
      const a0 = -Math.PI * (0.88 - 0.05 * j), a1 = -Math.PI * (0.22 + 0.04 * j);
      const arc = Array.from({ length: 7 }, (_, q) => {
        const a = a0 + ((a1 - a0) * q) / 6;
        return [x + Math.cos(a) * r, y + Math.sin(a) * r];
      });
      draw('clouds', arc, { w: 1.5, wob: 0.6, over: 2, alpha: 0.72 });
    }
  }

  // —— 码头背后的远山：混一半雾色
  const hill = [[1262, H0], [1330, 442], [1420, 421], [1520, 399], [1620, 387], [1720, 381], [1820, 393], [1900, 410], [1975, 432]];
  wash(polyShape([...hill, [1975, 560], [1262, 560]]), farOf(PIG.hill), 0.5, { jit: 10, freq: 0.012, seed: 30 });
  draw('farHill', hill.slice(0, 5), { w: 1.5, alpha: 0.78, over: 3 });
  draw('farHill', hill.slice(4), { w: 1.5, alpha: 0.78, over: 3 });

  // —— 海：近处深、远处浅，横向的水痕和几处亮光留白
  const sea = polyShape(rectPts(-40, H0 - 1, PAGE_W + 40, PAGE_H + 40));
  wash(polyShape([[-40, H0 - 1], [PAGE_W + 40, H0 - 1], [PAGE_W + 40, 600], [-40, 614]]), PIG.seaLight, 0.4, { jit: 18, freq: 0.006, seed: 40 });
  wash(sea, PIG.sea, 0.52, { jit: 30, freq: 0.004, layers: 3, rim: 0.12, seed: 41, clip: (x, y) => 0.5 + 0.5 * smoothstep(H0, 900, y) });
  wash(polyShape([[-40, 790], [PAGE_W + 40, 770], [PAGE_W + 40, PAGE_H + 40], [-40, PAGE_H + 40]]), PIG.seaDeep, 0.26, { jit: 50, freq: 0.004, seed: 42 });
  for (let i = 0; i < 52; i++) {
    const h = hash1d(i, 501);
    const y = H0 + 24 + (1000 - H0 - 24) * Math.pow(h, 0.8);
    const x = 60 + 1880 * hash1d(i, 502);
    const near = 0.45 + (y - H0) / 560;
    const rx = (16 + 64 * hash1d(i, 503)) * near;
    wash(ellShape(x, y, rx, rx * 0.06 + 1.6 * near), PIG.seaDeep, 0.2, { jit: 3, freq: 0.05, layers: 1, rim: 0.4, rimW: 2, seed: 60 + i });
  }
  for (let i = 0; i < 14; i++) {
    const x = 700 + 640 * hash1d(i, 511);
    const y = 486 + 140 * hash1d(i, 512);
    reserve(ellShape(x, y, 8 + 22 * hash1d(i, 513), 1.6 + hash1d(i, 514)), 0.8, { jit: 1.5, seed: 80 + i });
  }

  // —— 左边岬角：石色、朝海的暗面、顶上一层草，几团树冠用叶形色点点出来
  const top = [[40, 452], [95, 418], [160, 382], [225, 345], [290, 316], [350, 302], [410, 304], [470, 322], [530, 356], [590, 400], [650, 438], [705, 468], [735, 486]];
  const headland = polyShape([...top, [738, 505], [40, 513]]);
  reserve(headland, 0.9, { jit: 4 });
  wash(headland, PIG.rock, 0.5, { jit: 8, freq: 0.015, seed: 90 });
  wash(polyShape([[470, 322], [530, 356], [590, 400], [650, 438], [705, 468], [735, 486], [738, 505], [560, 509], [522, 430], [484, 362]]), shadeOf(PIG.rock), 0.42, { jit: 8, freq: 0.02, seed: 91 });
  wash(polyShape([...top.slice(1, 10), [590, 420], [530, 380], [470, 348], [410, 330], [350, 328], [290, 342], [225, 370], [160, 405], [95, 436]]), PIG.grass, 0.45, { jit: 7, freq: 0.02, seed: 92 });
  const crowns = [
    [[96, 418, 17], [120, 408, 22], [144, 418, 15]],
    [[182, 352, 24], [210, 342, 30], [238, 356, 21]],
    [[486, 324, 21], [512, 316, 26], [536, 332, 17]],
    [[598, 400, 15], [620, 394, 17]],
    [[664, 440, 13], [684, 446, 11]],
  ];
  for (const [ci, crown] of crowns.entries()) {
    const sh = blobShape(crown);
    wash(sh, LEAVES[0], 0.24, { jit: 6, freq: 0.03, rim: 0, seed: 100 + ci });
    const cx = (sh.x0 + sh.x1) / 2, cy = (sh.y0 + sh.y1) / 2, rad = Math.max(sh.x1 - sh.x0, sh.y1 - sh.y0) / 2;
    const count = Math.round(((sh.x1 - sh.x0) * (sh.y1 - sh.y0)) / 70);
    for (let i = 0; i < count; i++) {
      const x = sh.x0 + (sh.x1 - sh.x0) * hash1d(i, 600 + ci);
      const y = sh.y0 + (sh.y1 - sh.y0) * hash1d(i, 610 + ci);
      const depth = -sh.sd(x, y) / rad;
      if (depth < -0.08) continue;
      if (depth < 0.35 && grain(x * 0.05, y * 0.05) > 0.62 + depth) continue;
      const lit = clamp(0.55 - ((x - cx) / rad) * 0.45 - ((y - cy) / rad) * 0.6 + (hash1d(i, 620 + ci) - 0.5) * 0.5, 0, 1);
      const col = LEAVES[lit > 0.78 ? 0 : lit > 0.56 ? 1 : lit > 0.34 ? 2 : lit > 0.16 ? 3 : 4];
      dab(page, x + MR, y + MR * 0.6, (2.5 + 6 * hash1d(i, 630 + ci) ** 2) * (1.05 - 0.3 * Math.max(0, depth)), hash1d(i, 640 + ci) * 6.28, col, (0.3 + 0.35 * hash1d(i, 650 + ci)) * WS, 700 + i * 3 + ci);
    }
    for (const [j, [x, y, r]] of crown.entries()) {
      const a0 = -Math.PI * 0.95, a1 = -Math.PI * (0.35 - 0.1 * j);
      const scallop = Array.from({ length: 9 }, (_, q) => {
        const a = a0 + ((a1 - a0) * q) / 8;
        const rr = r * (1 + 0.12 * Math.sin(q * 2.4));
        return [x + Math.cos(a) * rr, y + Math.sin(a) * rr];
      });
      draw('headland', scallop, { w: 1.6, wob: 0.5, over: 2, gap: 0 });
    }
    draw('headland', [[cx + 2, sh.y1 - 4], [cx + 1, sh.y1 + 12]], { w: 1.8, over: 1 });
  }
  draw('headland', top.slice(0, 6), { w: 2.3, over: 5 });
  draw('headland', top.slice(5), { w: 2.3, over: 5 });
  for (const [a, b] of [[[480, 346], [500, 380]], [[520, 372], [548, 420]], [[575, 405], [598, 452]], [[612, 430], [640, 470]], [[645, 452], [668, 488]], [[690, 472], [712, 498]], [[110, 432], [124, 466]], [[260, 352], [270, 384]]]) {
    draw('headland', [a, b], { w: 1.5, over: 2, alpha: 0.85 });
  }
  for (const [a, b] of [[60, 180], [232, 380], [430, 600], [640, 736]]) {
    draw('headland', [[a, 512 - a * 0.009], [b, 512 - b * 0.009]], { w: 1.6, over: 4, gap: 0.6 });
  }

  // —— 灯塔与看守小屋：塔身留白，红色腰带和顶，玻璃间一点暖黄
  const towerX = (y) => [352 + ((302 - y) / 130) * 6, 392 - ((302 - y) / 130) * 6];
  const [tl, tr] = [towerX(172), towerX(302)];
  reserve(polyShape([[352, 304], [392, 304], [tl[1], 172], [tl[0], 172]]), 0.95, { jit: 2 });
  reserve(polyShape(rectPts(348, 120, 396, 172)), 0.95, { jit: 2 });
  reserve(polyShape([[400, 314], [400, 290], [430, 268], [462, 290], [460, 314]]), 0.92, { jit: 2 });
  const band = (y0, y1) => polyShape([[towerX(y1)[0], y1], [towerX(y1)[1], y1], [towerX(y0)[1], y0], [towerX(y0)[0], y0]]);
  wash(band(222, 242), PIG.beacon, 0.55, { jit: 2, freq: 0.05, seed: 120 });
  wash(polyShape([[356, 141], [364, 129], [372, 123], [380, 129], [388, 141]]), PIG.beacon, 0.62, { jit: 2, seed: 121 });
  wash(polyShape(rectPts(361, 142, 383, 164)), PIG.lamp, 0.45, { jit: 2, seed: 122 });
  wash(polyShape([[380, 302], [392, 302], [tl[1], 172], [tl[1] - 8, 172]]), mixc(PIG.violet, [1, 1, 1], 0.45), 0.3, { jit: 2, seed: 123 });
  wash(polyShape([[404, 314], [404, 290], [456, 288], [456, 314]]), PIG.wall, 0.42, { jit: 3, seed: 124 });
  wash(polyShape([[398, 291], [430, 268], [462, 289]]), PIG.terra, 0.55, { jit: 3, seed: 125 });
  draw('lighthouse', [[352, 302], [tl[0], 172]], { w: 1.9, over: 4 });
  draw('lighthouse', [[392, 302], [tl[1], 172]], { w: 1.9, over: 4 });
  draw('lighthouse', [[347, 172], [397, 171]], { w: 1.7, over: 3 });
  draw('lighthouse', [[349, 165], [395, 165]], { w: 1.5, over: 3 });
  for (const x of [352, 364, 380, 392]) draw('lighthouse', [[x, 165], [x, 172]], { w: 1.2, over: 1 });
  draw('lighthouse', [[361, 164], [361, 141]], { w: 1.5, over: 2 });
  draw('lighthouse', [[383, 164], [383, 141]], { w: 1.5, over: 2 });
  draw('lighthouse', [[372, 164], [372, 142]], { w: 1.2, over: 1 });
  draw('lighthouse', [[354, 142], [364, 129], [372, 123], [380, 129], [390, 142]], { w: 1.7, over: 3, smooth: false });
  draw('lighthouse', [[372, 123], [372, 110]], { w: 1.3, over: 1 });
  for (const y of [222, 242]) draw('lighthouse', [[towerX(y)[0], y], [towerX(y)[1], y]], { w: 1.3, over: 2 });
  draw('lighthouse', [[366, 302], [366, 287], [378, 287], [378, 302]], { w: 1.4, over: 1, smooth: false });
  draw('lighthouse', [[396, 292], [430, 267], [464, 290]], { w: 1.7, over: 4, smooth: false });
  draw('lighthouse', [[404, 291], [404, 314]], { w: 1.6, over: 2 });
  draw('lighthouse', [[456, 289], [456, 314]], { w: 1.6, over: 2 });
  draw('lighthouse', [[424, 300], [424, 307]], { w: 1.4, over: 1 });

  // —— 海平线：只画露在外面的一段（岬角与远山之间）
  draw('horizon', [[706, H0 + 0.5], [990, H0]], { w: 1.7, wob: 0.6, over: 6, gap: 0.6, alpha: 0.85 });
  draw('horizon', [[984, H0], [1262, H0 - 0.5]], { w: 1.7, wob: 0.6, over: 6, gap: 0.6, alpha: 0.85 });

  // —— 防波堤与码头石墙：顶面亮、立面暗，石缝只点几笔
  const breakwater = polyShape([[944, 640], [1430, 626], [2000, 620], [2000, 700], [1430, 690], [948, 700]]);
  reserve(breakwater, 0.9, { jit: 3 });
  wash(breakwater, PIG.stone, 0.45, { jit: 5, freq: 0.02, seed: 130 });
  wash(polyShape([[946, 653], [1430, 639], [2000, 634], [2000, 700], [1430, 690], [948, 700]]), shadeOf(PIG.stone), 0.36, { jit: 4, freq: 0.03, seed: 131 });
  draw('breakwater', [[944, 640], [1430, 626]], { w: 2.1, over: 6 });
  draw('breakwater', [[946, 653], [1428, 639]], { w: 1.6, over: 4, gap: 0.5 });
  draw('breakwater', [[944, 640], [948, 700]], { w: 1.9, over: 3 });
  draw('breakwater', [[952, 701], [1200, 696]], { w: 1.7, over: 5, gap: 0.7 });
  draw('breakwater', [[1214, 696], [1430, 691]], { w: 1.7, over: 5, gap: 0.7 });
  for (let i = 0; i < 13; i++) {
    if (hash1d(i, 700) < 0.3) continue;
    const x = 982 + i * 36 + hash1d(i, 701) * 10;
    const yTop = 653 - (x - 946) * 0.029;
    draw('breakwater', [[x, yTop + 3], [x + 1, yTop + 18 + 14 * hash1d(i, 702)]], { w: 1.3, over: 1, alpha: 0.8 });
  }
  for (const bx of [1010, 1184, 1330]) {
    const by = 640 - (bx - 944) * 0.029;
    wash(polyShape(rectPts(bx - 5, by - 13, bx + 5, by + 1)), shadeOf(PIG.stone), 0.5, { jit: 1.5, seed: 140 + bx });
    draw('breakwater', [[bx - 5, by], [bx - 5, by - 12], [bx + 5, by - 12], [bx + 5, by]], { w: 1.4, over: 1, smooth: false });
  }
  // 堤头的小航标
  wash(polyShape(rectPts(951, 574, 965, 590)), PIG.beacon, 0.6, { jit: 1.5, seed: 150 });
  draw('breakwater', [[958, 640], [958, 590]], { w: 1.6, over: 2 });
  draw('breakwater', [[951, 590], [951, 574], [965, 574], [965, 590], [951, 590]], { w: 1.4, over: 1, smooth: false });
  draw('breakwater', [[948, 574], [958, 566], [968, 574]], { w: 1.4, over: 2, smooth: false });

  // —— 码头小屋：墙、坡顶、檐下阴影、右侧暗面；窗只点几笔
  const houses = [
    { x0: 1450, x1: 1555, wt: 528, peak: 478, wall: PIG.wall, roof: PIG.terra, chim: 1520 },
    { x0: 1555, x1: 1660, wt: 508, peak: 0, wall: PIG.ochre, roof: PIG.slate },
    { x0: 1660, x1: 1745, wt: 548, peak: 500, wall: PIG.pink, roof: PIG.slate },
    { x0: 1745, x1: 1880, wt: 478, peak: 425, wall: PIG.wall, roof: PIG.slate, barn: true },
    { x0: 1880, x1: 1975, wt: 530, peak: 486, wall: mixc(PIG.ochre, PIG.pink, 0.5), roof: PIG.terra, chim: 1950 },
  ];
  for (const [hi, h] of houses.entries()) {
    const base = 628 - (h.x0 - 1430) * 0.01;
    const xm = (h.x0 + h.x1) / 2;
    const roofPts = h.peak ? [[h.x0 - 8, h.wt + 2], [xm, h.peak], [h.x1 + 8, h.wt + 2]] : [[h.x0 - 3, h.wt + 4], [h.x0 - 3, h.wt - 10], [h.x1 + 3, h.wt - 10], [h.x1 + 3, h.wt + 4]];
    reserve(polyShape([[h.x0, base], [h.x0, h.wt], ...roofPts, [h.x1, h.wt], [h.x1, base]]), 0.93, { jit: 2 });
    wash(polyShape(rectPts(h.x0, h.wt, h.x1, base)), h.wall, 0.5, { jit: 3, freq: 0.04, seed: 160 + hi });
    wash(polyShape(roofPts), h.roof, 0.6, { jit: 3, freq: 0.04, seed: 170 + hi });
    wash(polyShape(rectPts(h.x0, h.wt, h.x1, h.wt + 13)), shadeOf(h.wall), 0.42, { jit: 2.5, freq: 0.05, seed: 180 + hi });
    wash(polyShape(rectPts(h.x1 - 15, h.wt, h.x1, base)), shadeOf(h.wall), 0.3, { jit: 2, freq: 0.05, seed: 190 + hi });
    const nWin = h.barn ? 2 : 3;
    for (let w = 0; w < nWin; w++) {
      const wx = h.x0 + ((w + 0.7) * (h.x1 - h.x0)) / (nWin + 0.4);
      const wy = h.wt + 26 + (w % 2) * 4;
      if (hash1d(hi * 5 + w, 801) < 0.2) continue;
      wash(polyShape(rectPts(wx - 5, wy, wx + 5, wy + 15)), shadeOf(mixc(h.wall, PIG.slate, 0.5)), 0.5, { jit: 1.5, seed: 200 + hi * 5 + w });
      draw('town', [[wx - 5, wy + 1], [wx - 5, wy + 14]], { w: 1.15, over: 1, alpha: 0.85 });
      draw('town', [[wx + 5, wy + 2], [wx + 5, wy + 13]], { w: 1.15, over: 1, alpha: 0.85 });
      if (hash1d(hi * 5 + w, 802) > 0.55) draw('town', [[wx - 7, wy + 16], [wx + 7, wy + 16]], { w: 1.1, over: 2, alpha: 0.85 });
    }
    const dx = h.barn ? xm - 18 : h.x0 + 18;
    const dw = h.barn ? 36 : 14;
    wash(polyShape(rectPts(dx, base - (h.barn ? 52 : 30), dx + dw, base)), shadeOf(h.roof), 0.45, { jit: 1.5, seed: 210 + hi });
    draw('town', [[dx, base], [dx, base - (h.barn ? 52 : 30)], [dx + dw, base - (h.barn ? 52 : 30)], [dx + dw, base]], { w: 1.4, over: 1, smooth: false });
    if (h.chim) {
      const cy = h.peak + ((h.wt - h.peak) * Math.abs(h.chim - xm)) / ((h.x1 - h.x0) / 2 + 8);
      wash(polyShape(rectPts(h.chim - 6, cy - 22, h.chim + 6, cy)), PIG.terra, 0.55, { jit: 1.5, seed: 220 + hi });
      draw('town', [[h.chim - 6, cy + 2], [h.chim - 6, cy - 22], [h.chim + 6, cy - 22], [h.chim + 6, cy + 2]], { w: 1.4, over: 1, smooth: false });
    }
    draw('town', [[h.x0, base + 1], [h.x0, h.wt]], { w: 1.9, over: 5 });
    draw('town', roofPts, { w: 1.9, over: 6, smooth: false });
    draw('town', [[h.x0 + 2, h.wt + 1], [h.x1 - 2, h.wt]], { w: 1.4, over: 3, gap: 0.5 });
    draw('town', [[h.x1, h.wt], [h.x1, base + 1]], { w: 1.9, over: 5 });
  }
  draw('town', [[1430, 627], [1990, 621]], { w: 2, over: 6, gap: 0.5 });
  draw('town', [[1430, 690], [1700, 694]], { w: 1.6, over: 4, gap: 0.6 });
  draw('town', [[1712, 694], [1990, 697]], { w: 1.6, over: 4, gap: 0.6 });

  // —— 船：红船靠堤、绿船在码头前、一条小舢板；倒影是几道错开的横向色块
  const boats = [
    { hull: [[1058, 758], [1120, 772], [1200, 776], [1300, 768], [1296, 792], [1280, 808], [1090, 806], [1072, 790]], col: PIG.hullRed, cabin: [1190, 732, 1250, 774], mast: [1150, 774, 640], boom: [[1150, 702], [1232, 712]], wl: 808 },
    { hull: [[1410, 826], [1480, 840], [1580, 842], [1680, 826], [1672, 852], [1650, 870], [1440, 872], [1422, 850]], col: PIG.hullTeal, cabin: [1448, 790, 1516, 840], mast: [1560, 842, 704], boom: [[1560, 760], [1640, 774]], wl: 872 },
    { hull: [[800, 876], [860, 884], [922, 874], [912, 896], [812, 898]], col: PIG.wood, cabin: null, mast: null, wl: 898 },
  ];
  for (const [bi, b] of boats.entries()) {
    const hull = polyShape(b.hull);
    reserve(hull, 0.92, { jit: 2 });
    if (b.cabin) reserve(polyShape(rectPts(...b.cabin)), 0.9, { jit: 2 });
    wash(hull, b.col, 0.62, { jit: 3, freq: 0.03, rim: 0.5, seed: 230 + bi });
    const sheer = b.hull.slice(0, 4);
    wash(polyShape([...sheer, ...sheer.slice().reverse().map(([x, y]) => [x, y + 7])]), PIG.wood, 0.5, { jit: 1.5, seed: 240 + bi });
    wash(polyShape([[hull.x0 + 14, b.wl - 14], [hull.x1 - 12, b.wl - 16], [hull.x1 - 26, b.wl], [hull.x0 + 30, b.wl]]), shadeOf(b.col), 0.36, { jit: 2, seed: 250 + bi });
    if (b.cabin) {
      const [c0, c1, c2, c3] = b.cabin;
      wash(polyShape(rectPts(c2 - 12, c1, c2, c3)), shadeOf(PIG.wall), 0.28, { jit: 1.5, seed: 260 + bi });
      draw('boats', [[c0, c3], [c0, c1], [c2, c1], [c2, c3]], { w: 1.6, over: 2, smooth: false });
      draw('boats', [[c0 + 10, c1 + 10], [c0 + 26, c1 + 10]], { w: 1.2, over: 1 });
      draw('boats', [[c0 + 34, c1 + 10], [c0 + 34, c1 + 22]], { w: 1.2, over: 1 });
    }
    for (let r = 0; r < 5; r++) {
      const y = b.wl + 6 + r * 9;
      const half = ((hull.x1 - hull.x0) / 2) * (1 - r * 0.15);
      const cx = (hull.x0 + hull.x1) / 2 + (hash1d(r, 900 + bi) - 0.5) * 30;
      wash(ellShape(cx, y, half, 2.6), mixc(b.col, PIG.sea, 0.45), 0.34 - r * 0.05, { jit: 3, freq: 0.05, layers: 1, rim: 0.3, rimW: 2, seed: 270 + bi * 7 + r });
      if (r < 3) draw('water', [[cx - half * 0.7, y + 3], [cx + half * (0.3 + 0.4 * hash1d(r, 910 + bi)), y + 2]], { w: 1.4, over: 2, gap: 0.8, alpha: 0.85 });
    }
    draw('boats', b.hull.slice(0, 4), { w: 2.2, over: 6 });
    draw('boats', [b.hull[0], ...b.hull.slice(4).reverse()], { w: 2.2, over: 4 });
    if (b.mast) {
      const [mx, my0, my1] = b.mast;
      draw('boats', [[mx, my0], [mx, my1]], { w: 1.8, over: 4 });
      draw('boats', b.boom, { w: 1.5, over: 3 });
      draw('boats', [[mx, my1 + 2], b.hull[0]], { w: 1.0, wob: 0.4, over: 0, alpha: 0.75 });
      draw('boats', [[mx, my1 + 2], b.hull[3]], { w: 1.0, wob: 0.4, over: 0, alpha: 0.75 });
    }
  }
  draw('boats', [[1184, 629], [1140, 700], [1078, 774]], { w: 1.1, wob: 0.5, over: 0, alpha: 0.8, smooth: true });
  draw('boats', [[836, 880], [880, 858]], { w: 1.5, over: 2 });

  // —— 水纹：越近越密、越长，避开船、堤、岬角和鲲浮起的地方
  const keepOut = [[1040, 720, 1320, 880], [1395, 690, 1700, 930], [780, 850, 940, 960], [930, 600, 2000, 712], [0, 0, 760, 520], [770, 440, 1250, 505]];
  let flicks = 0;
  for (let i = 0; i < 400 && flicks < 92; i++) {
    const x = 80 + 1840 * hash1d(i, 950);
    const y = H0 + 18 + 520 * hash1d(i, 951);
    const depth = (y - H0) / 530;
    if (hash1d(i, 952) > 0.2 + 0.8 * depth) continue;
    if (keepOut.some(([a, b, c, d]) => x > a && x < c && y > b && y < d)) continue;
    const len = (8 + 30 * hash1d(i, 953)) * (0.45 + depth);
    const bow = (hash1d(i, 955) - 0.5) * 3;
    draw('water', [[x, y], [x + len * 0.5, y + bow], [x + len, y + (hash1d(i, 954) - 0.5) * 2]], { w: 1.1 + 0.9 * depth, over: 2, wob: 0.5, alpha: 0.55 + 0.35 * depth, smooth: false });
    if (hash1d(i, 956) < 0.3) draw('water', [[x + len * 0.25, y + 5 + 3 * depth], [x + len * 0.8, y + 5 + 3 * depth]], { w: 1 + 0.6 * depth, over: 1, wob: 0.4, alpha: 0.5 + 0.3 * depth });
    flicks++;
  }

  // —— 笔顺时间：同一组里一笔接一笔，按长度分配这一组的时间窗
  const byGroup = new Map();
  for (const s of strokes) {
    if (!byGroup.has(s.group)) byGroup.set(s.group, []);
    byGroup.get(s.group).push(s);
  }
  for (const [g, list] of byGroup) {
    const [a, b] = PEN_GROUPS[g];
    const total = list.reduce((acc, s) => acc + s.st.L, 0);
    let acc = 0;
    for (const s of list) {
      inkStroke(page, s.st, { t0: a + ((b - a) * acc) / total, dur: ((b - a) * s.st.L) / total });
      acc += s.st.L;
    }
  }

  // —— 页边：先记下边外色点该用的颜色，再收边，最后点上色点和白洞
  const spray = [];
  for (let i = 0; i < 1400 && spray.length < 420; i++) {
    const x = 20 + (PAGE_W - 40) * hash1d(i, 1001);
    const y = 20 + (PAGE_H - 40) * hash1d(i, 1002);
    const d = paintEdgeSd(x, y);
    if (d < 3 || d > 80 || hash1d(i, 1003) > 1.1 - d / 75) continue;
    const ex = paintEdgeSd(x + 2, y) - paintEdgeSd(x - 2, y), ey = paintEdgeSd(x, y + 2) - paintEdgeSd(x, y - 2);
    const el = Math.hypot(ex, ey) || 1;
    const sx = clamp(Math.round(x - (ex / el) * (d + 26)), 0, PAGE_W - 1), sy = clamp(Math.round(y - (ey / el) * (d + 26)), 0, PAGE_H - 1);
    const j = sy * PAGE_W + sx;
    spray.push([x, y, [page.wr[j], page.wg[j], page.wb[j]], i]);
  }
  for (let i = 0; i < PAGE_W * PAGE_H; i++) {
    const x = (i % PAGE_W) + 0.5, y = Math.floor(i / PAGE_W) + 0.5;
    const d = paintEdgeSd(x, y);
    if (d < -4) continue;
    const m = d >= 3 ? 0 : smoothstep(3, -4, d);
    page.wr[i] = 1 - m * (1 - page.wr[i]);
    page.wg[i] = 1 - m * (1 - page.wg[i]);
    page.wb[i] = 1 - m * (1 - page.wb[i]);
    page.ink[i] *= smoothstep(14, -6, d - 22);
  }
  for (const [x, y, col, i] of spray) dab(page, x, y, 3 + 9 * hash1d(i, 1004) ** 1.5, hash1d(i, 1005) * 6.28, col, 0.6 + 0.35 * hash1d(i, 1006), 1200 + i);
  for (let i = 0, n = 0; i < 1400 && n < 200; i++) {
    const x = 20 + (PAGE_W - 40) * hash1d(i, 1011);
    const y = 20 + (PAGE_H - 40) * hash1d(i, 1012);
    const d = paintEdgeSd(x, y);
    if (d > -3 || d < -60 || hash1d(i, 1013) > 1 + d / 55) continue;
    dab(page, x, y, 2.5 + 8 * hash1d(i, 1014) ** 1.5, hash1d(i, 1015) * 6.28, null, 0.85, 1600 + i, 'lift');
    n++;
  }

  // —— 纸：两层大斑驳（几个百分点）乘细纸齿
  const paper = new Float32Array(PAGE_W * PAGE_H);
  for (let y = 0, i = 0; y < PAGE_H; y++) {
    for (let x = 0; x < PAGE_W; x++, i++) {
      const mottle = 1 + 0.045 * ((grain(x * 0.0016 + 1.3, y * 0.0016 + 2.1) - 0.5) * 1.2 + (grain(x * 0.0085, y * 0.0085 + 9) - 0.5) * 0.8);
      const toothV = 0.6 * grain(x * 0.45, y * 0.45 + 31) + 0.4 * hash2d(x, y, 733);
      paper[i] = mottle * (0.955 + 0.06 * toothV);
    }
  }

  // —— 颜色到达场：半分辨率
  const AW = PAGE_W / 2, AH = Math.ceil(PAGE_H / 2);
  const arrival = new Float32Array(AW * AH);
  for (let j = 0; j < AH; j++) for (let i = 0; i < AW; i++) arrival[j * AW + i] = arrivalAt(i * 2 + 1, j * 2 + 1, P.bloomSpeed);

  return { page, paper, arrival, AW, AH, strokes: strokes.length };
}

// ───────────────────────── 会动的东西：画在屏幕层上 ─────────────────────────
function kunTop(lift, breath) {
  const pts = [];
  for (let q = 0; q <= 32; q++) {
    const u = -1 + q / 16;
    const s = Math.pow(Math.max(0, 1 - u * u), 0.55) * (1 - 0.3 * Math.max(0, u)) + 0.1 * Math.exp(-(((u + 0.72) / 0.12) ** 2)) * (1 - u * u);
    pts.push([KUN.x + u * KUN.half, KUN.y - KUN.height * lift * s * (1 + breath)]);
  }
  return pts;
}
const blowholeU = (SPOUT.x - KUN.x) / KUN.half;

function bloomClip(cx, cy, t0, t, speed) {
  if (t <= t0) return null;
  const R = (t - t0) * speed;
  return (x, y) => {
    const d = Math.hypot(x - cx, y - cy) + (grain(x * 0.06, y * 0.06 + 40) - 0.5) * 30;
    return smoothstep(R + 12, R - 12, d);
  };
}

function drawKun(D, st, P, inkCol) {
  const k = st.kun, t = st.t, bs = st.boilStep;
  const MR = P.misregister;
  const colourOn = t >= SPOUT.t;
  if (k.lift > 0.005) {
    const top = kunTop(k.lift, k.breath);
    const body = polyShape([...top, [KUN.x + KUN.half, KUN.y + 1.5], [KUN.x - KUN.half, KUN.y + 1.5]]);
    lift(D, body, 0.8, { knock: true, jit: 1.5 });
    if (colourOn) {
      const clip = bloomClip(SPOUT.x, SPOUT.y, SPOUT.t, t, P.bloomSpeed * 1.2) ?? (() => 0);
      tint(D, body, PIG.kun, { a: 0.66 * P.washStrength, jit: 3, freq: 0.04, rim: 0.5, rimW: 4, dx: MR, dy: MR * 0.6, seed: 500 + (bs % 3), clip });
      const sheen = polyShape([...top.slice(4, 24), ...top.slice(4, 24).reverse().map(([x, y]) => [x + 3, y + 8 * k.lift])]);
      lift(D, sheen, 0.55, { jit: 2, seed: 510 + (bs % 3) });
    }
    lift(D, ellShape(KUN.x, KUN.y + 3, KUN.half * 1.04, 4 + 3 * k.lift), 0.6, { knock: true, jit: 3, seed: 520 });
    inkStroke(D, pen(top.slice(1, 32), { w: 2.3, wob: 1.1, over: 5, seed: 530 + bs, gap: 0.3 }), { p: k.inkP });
    for (let r = 0; r < 5; r++) {
      const q = 13 + r * 3;
      const [x, y] = top[q];
      inkStroke(D, pen([[x, y + 1], [x + 7, y + 7 + k.lift * 3]], { w: 1.4, over: 1, seed: 540 + r + bs }), { p: smoothstep(0.55, 1, k.inkP) * k.lift });
    }
    if (k.lift > 0.55) {
      const [ex, ey] = top[3];
      inkStroke(D, pen(ring(ex + 9, ey + 16 * k.lift, 2.6, 2.4, 8), { w: 1.4, over: 0, seed: 550 + bs, smooth: true }), { p: smoothstep(0.55, 0.8, k.lift) });
      inkStroke(D, pen([[top[1][0] + 2, top[1][1] + 22 * k.lift], [top[1][0] + 24, top[1][1] + 26 * k.lift]], { w: 1.3, over: 1, seed: 560 + bs }), { p: smoothstep(0.6, 0.9, k.lift) });
    }
    for (const side of [-1, 1]) {
      const x0 = KUN.x + side * (KUN.half - 30);
      inkStroke(D, pen([[x0, KUN.y + 3], [x0 + side * 90, KUN.y + 2.5]], { w: 1.6, over: 4, seed: 570 + side + bs, gap: 0.6 }), { p: k.lift });
    }
  }
  for (const [ri, age] of k.rings.entries()) {
    if (age <= 0 || age >= RING_LIFE) continue;
    const rx = KUN.half * 0.7 + age * 150, ry = 5 + age * 4.5;
    const fade = (1 - age / RING_LIFE) ** 1.2;
    const cx = ri < 2 ? KUN.x : FLUKE_X - 120;
    const arcPts = Array.from({ length: 17 }, (_, q) => {
      const a = Math.PI * (0.08 + 0.84 * (q / 16));
      return [cx + Math.cos(a) * rx, KUN.y + 8 + age * 5 + Math.sin(a) * ry];
    });
    inkStroke(D, pen(arcPts, { w: 1.5, wob: 0.8, over: 2, seed: 580 + ri * 7 + bs, gap: 0.9 }), { p: 1, alpha: fade * 0.9 });
  }
  if (k.fluke > 0.01) {
    const ty = KUN.y - 108 * k.fluke;
    const tilt = k.flukeTilt;
    const rot = ([x, y]) => [FLUKE_X + (x - FLUKE_X) * Math.cos(tilt) - (y - KUN.y) * Math.sin(tilt), KUN.y + (x - FLUKE_X) * Math.sin(tilt) + (y - KUN.y) * Math.cos(tilt)];
    const outline = [
      [FLUKE_X - 7, KUN.y + 1], [FLUKE_X - 5, ty + 16], [FLUKE_X - 24, ty + 2], [FLUKE_X - 52, ty - 10], [FLUKE_X - 60, ty - 22],
      [FLUKE_X - 34, ty - 14], [FLUKE_X - 10, ty - 2], [FLUKE_X, ty + 6], [FLUKE_X + 10, ty - 2], [FLUKE_X + 34, ty - 14],
      [FLUKE_X + 60, ty - 22], [FLUKE_X + 52, ty - 10], [FLUKE_X + 24, ty + 2], [FLUKE_X + 5, ty + 16], [FLUKE_X + 7, KUN.y + 1],
    ].map(rot);
    const sh = polyShape(outline);
    lift(D, sh, 0.85, { knock: true, jit: 1.2 });
    tint(D, sh, PIG.kun, { a: 0.66 * P.washStrength, jit: 2.5, freq: 0.05, rim: 0.5, rimW: 3, dx: MR, dy: MR * 0.6, seed: 590 + (bs % 3) });
    inkStroke(D, pen(outline.slice(0, 8), { w: 2.0, over: 3, seed: 600 + bs, smooth: false }), { p: 1 });
    inkStroke(D, pen(outline.slice(7), { w: 2.0, over: 3, seed: 610 + bs, smooth: false }), { p: 1 });
    for (let j = 0; j < 9; j++) {
      const x = FLUKE_X + (hash1d(j, 620) - 0.5) * 120;
      const y0 = ty - 10 + hash1d(j, 621) * 20 + ((st.poseT * 3 + hash1d(j, 622)) % 1) * 70;
      if (y0 > KUN.y - 2) continue;
      inkStroke(D, pen([[x, y0], [x + 0.6, y0 + 6]], { w: 1.3, over: 0, seed: 630 + j + bs }), { p: 1, alpha: k.fluke });
    }
  }
}

function drawSpout(D, st, P) {
  const sp = st.spout, k = st.kun, bs = st.boilStep;
  if (sp.up <= 0.001 || sp.erase >= 0.999) return;
  const top = kunTop(k.lift, k.breath);
  const q = Math.round((blowholeU + 1) * 16);
  const bx = top[q][0], by = top[q][1];
  const ax = bx - 6, ay = by - SPOUT.height * sp.up;
  if (sp.mist > 0.01) {
    const mist = ellShape(ax + 4, ay + 34, 70 + 30 * sp.up, 48 + 18 * sp.up);
    lift(D, mist, 0.6 * sp.mist, { knock: true, jit: 10, freq: 0.03, seed: 640 });
    tint(D, mist, mixc(PIG.sky, [1, 1, 1], 0.3), { a: 0.22 * sp.mist * P.washStrength, jit: 10, freq: 0.03, rim: 0.3, seed: 641 + (bs % 3), layers: 1 });
  }
  // 水柱散开后整体淡去：从根部往上擦，同时褪色，不留孤零零的卷头。
  const fade = 1 - smoothstep(0.35, 0.85, sp.erase);
  for (let j = 0; j < 3; j++) {
    const ox = (j - 1) * 5;
    const sway = Math.sin(st.poseT * 6 + j) * 3;
    inkStroke(D, pen([[bx + ox, by], [bx + ox * 1.6 + sway, (by + ay) / 2], [ax + ox * 0.6, ay]], { w: 1.8, wob: 1.2, over: 2, seed: 650 + j * 3 + bs, smooth: true }), { p: sp.up, from: sp.erase, alpha: fade });
  }
  const fall = smoothstep(0.5, 1, sp.up);
  for (let j = 0; j < 6; j++) {
    const dir = j % 2 ? 1 : -1;
    const m = Math.floor(j / 2);
    const ex = ax + dir * (42 + 30 * m), ey = ay + 66 + 26 * m;
    const curl = Array.from({ length: 4 }, (_, c) => {
      const a = (c / 3) * Math.PI * 1.4 + (dir > 0 ? Math.PI : 0);
      return [ex + dir * 5 + Math.cos(a) * 5 * (1 - c / 5), ey - 5 + Math.sin(a) * 5 * (1 - c / 5)];
    });
    const pts = [[ax + dir * 3, ay + 2], [ax + dir * (24 + 14 * m), ay - 16 + 6 * m], ...[[ex, ey - 12]], ...curl];
    inkStroke(D, pen(pts, { w: 1.6, wob: 1.0, over: 1, seed: 670 + j * 5 + bs, smooth: true }), { p: smoothstep(m * 0.12, 0.7 + m * 0.1, fall), from: sp.erase * 0.85, alpha: fade });
  }
  if (sp.up > 0.6 && sp.erase < 0.85) {
    for (let j = 0; j < 16; j++) {
      const dir = hash1d(j, 690) - 0.5;
      const life = (sp.dropT * 0.9 + hash1d(j, 691)) % 1;
      const x = ax + dir * 150 * life + (hash1d(j, 692) - 0.5) * 20;
      const y = ay + 10 + life * life * 120 + hash1d(j, 693) * 20;
      inkStroke(D, pen([[x, y], [x + dir * 2, y + 5]], { w: 1.3, over: 0, seed: 700 + j + bs }), { p: 1, alpha: 1 - life });
    }
  }
}

/** 沿一条折线的锥形管（手臂、腿）：两侧各偏半个宽度，首尾相接成多边形。 */
function tube(pts, w0, w1) {
  const n = pts.length;
  const left = [], right = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    let nx = -(b[1] - a[1]), ny = b[0] - a[0];
    const l = Math.hypot(nx, ny) || 1;
    nx /= l; ny /= l;
    const hw = (w0 + ((w1 - w0) * i) / (n - 1)) / 2;
    left.push([pts[i][0] + nx * hw, pts[i][1] + ny * hw]);
    right.push([pts[i][0] - nx * hw, pts[i][1] - ny * hw]);
  }
  return [...left, ...right.reverse()];
}

function drawFisher(D, st, P) {
  const f = st.fisher, bs = st.boilStep, t = st.t;
  if (f.drawP <= 0) return;
  const MR = P.misregister;
  const F = FISHER.height / 78;
  const X = (x) => f.x + x * F;
  const Y = (y) => f.y + y * F;
  const at = ([x, y]) => [X(x), Y(y)];
  const c = f.crouch;
  const hipY = -30 + c * 0.8, shY = -58 + c, headY = -68 + c;
  const coat = [[-9, shY], [9, shY], [13, hipY + 3], [-12, hipY + 3]].map(at);
  const legL = tube([[-4, hipY + 2], [-5, -14], [-6, -1]].map(at), 6.5 * F, 5 * F);
  const legR = tube([[4, hipY + 2], [5, -14], [7, -1]].map(at), 6.5 * F, 5 * F);
  const mixArm = (a, b, u) => a.map((p, i) => [p[0] + (b[i][0] - p[0]) * u, p[1] + (b[i][1] - p[1]) * u]);
  const idleL = [[-8, shY + 2], [-6 + f.coil * 2, shY + 14], [1 + f.coil * 3, hipY + 2]];
  const pointL = [[-8, shY + 2], [-21, shY - 5], [-36, shY - 13]];
  const armLine = mixArm(idleL, pointL, f.point).map(at);
  const idleR = [[8, shY + 2], [7 - f.coil * 2, shY + 14], [2 - f.coil * 3, hipY + 3]];
  const waveR = [[8, shY + 2], [15, shY - 10], [14 + f.waveSwing * 6, shY - 26]];
  const armRLine = mixArm(idleR, waveR, f.wave).map(at);
  const armL = tube(armLine, 5.5 * F, 4 * F);
  const armR = tube(armRLine, 5.5 * F, 4 * F);
  const hat = [[-13, headY - 3], [-7, headY - 11], [0, headY - 14], [7, headY - 11], [13, headY - 4]].map(at);
  const head = ellShape(X(0), Y(headY + 1), 6.2 * F, 6.6 * F);
  for (const s of [polyShape(coat), head, polyShape(legL), polyShape(legR), polyShape(armL), polyShape(armR), polyShape(hat)]) lift(D, s, 0.92 * f.drawP, { knock: true, jit: 0.8 });
  if (t >= f.colourAt) {
    const clip = bloomClip(X(0), Y(-45), f.colourAt, t, 150 * F);
    const o = { jit: 1.5, freq: 0.08, rim: 0.45, rimW: 2, dx: MR * 0.6, dy: MR * 0.4, clip, layers: 2 };
    const ws = P.washStrength;
    tint(D, polyShape(coat), PIG.oilskin, { ...o, a: 0.7 * ws, seed: 800 + (bs % 3) });
    tint(D, polyShape(armL), PIG.oilskin, { ...o, a: 0.62 * ws, seed: 801 + (bs % 3) });
    tint(D, polyShape(armR), shadeOf(PIG.oilskin), { ...o, a: 0.55 * ws, seed: 802 + (bs % 3) });
    tint(D, polyShape(legL), PIG.boot, { ...o, a: 0.6 * ws, seed: 803 + (bs % 3) });
    tint(D, polyShape(legR), shadeOf(PIG.boot), { ...o, a: 0.6 * ws, seed: 804 + (bs % 3) });
    tint(D, polyShape(hat), PIG.oilskin, { ...o, a: 0.72 * ws, seed: 806 + (bs % 3) });
    tint(D, head, mixc(PIG.pink, [1, 1, 1], 0.2), { ...o, a: 0.38 * ws, seed: 809 + (bs % 3) });
    tint(D, polyShape([[X(4), Y(shY)], [X(9), Y(shY)], [X(13), Y(hipY + 3)], [X(5), Y(hipY + 3)]]), PIG.violet, { ...o, a: 0.22 * ws, seed: 810 + (bs % 3) });
    tint(D, ellShape(X(12), Y(1), 24 * F, 3.5 * F), shadeOf(PIG.stone), { ...o, a: 0.4 * ws, seed: 812 });
    tint(D, ellShape(X(18), Y(-3), 8 * F, 3.5 * F), PIG.wood, { ...o, a: 0.6 * ws, seed: 815 });
  }
  const s = (i) => 820 + i * 11 + bs;
  const W = 1.5;
  const parts = [
    [coat.concat([coat[0]]), false],
    [legL.concat([legL[0]]), false],
    [legR.concat([legR[0]]), false],
    [armL.concat([armL[0]]), false],
    [armR.concat([armR[0]]), false],
    [ring(X(0), Y(headY + 1), 6.2 * F, 6.6 * F, 10), true],
    [[[-15, headY - 3], [0, headY - 5], [15, headY - 4]].map(at), false],
    [[[-7, headY - 4], [-5, headY - 11], [2, headY - 14], [7, headY - 9], [7, headY - 4]].map(at), true],
    [ring(X(18), Y(-3), 8 * F, 3.2 * F, 10, 0, 2.2), true],
  ];
  parts.forEach(([pts, smooth], i) => {
    const p = clamp(f.drawP * parts.length - i, 0, 1);
    if (p > 0) inkStroke(D, pen(pts, { w: W, over: smooth ? 0 : 1.5, seed: s(i), smooth, wob: 0.7 }), { p });
  });
}

function drawGulls(D, st) {
  const bs = st.boilStep;
  for (const g of st.gulls) {
    const sz = g.size;
    const x = g.x, y = g.y;
    const seed = 900 + g.i * 13 + bs;
    if (!g.flying) {
      if (g.drawP <= 0) continue;
      const p = g.drawP;
      lift(D, ellShape(x, y - 3, 8 * sz, 3.5 * sz), 0.9 * p, { knock: true, jit: 0.5 });
      inkStroke(D, pen([[x - 8 * sz, y - 4 * sz], [x - 2 * sz, y - 0.5 * sz], [x + 9 * sz, y - 2 * sz], [x + 12 * sz, y - 5 * sz]], { w: 1.3, over: 1, seed, smooth: false }), { p: clamp(p * 2, 0, 1) });
      inkStroke(D, pen(ring(x - 9 * sz, y - 6 * sz, 2.3 * sz, 2.3 * sz, 7), { w: 1.2, over: 0, seed: seed + 1, smooth: true }), { p: clamp(p * 2 - 0.6, 0, 1) });
      inkStroke(D, pen([[x - 1 * sz, y - 7 * sz], [x + 8 * sz, y - 5 * sz]], { w: 1.2, over: 1, seed: seed + 2 }), { p: clamp(p * 2 - 1, 0, 1) });
      continue;
    }
    const up = g.flap;
    lift(D, ellShape(x, y, 5 * sz, 2.2 * sz), 0.9, { knock: true, jit: 0.4 });
    for (const side of [-1, 1]) {
      const wing = [[x, y], [x + side * 8 * sz, y - (2 + 6 * up) * sz], [x + side * 18 * sz, y + (1 - 5 * up) * sz]];
      inkStroke(D, pen(wing, { w: 1.4, wob: 0.4, over: 1, seed: seed + (side > 0 ? 3 : 4) }), {});
    }
  }
}

function strokeSchedule(list, a, b, t) {
  const pens = list.map((pts, i) => pen(pts, { w: 0, seed: i }));
  const total = pens.reduce((acc, p) => acc + p.L, 0);
  const now = clamp((t - a) / (b - a), 0, 1) * total;
  let acc = 0;
  return list.map((_, i) => {
    const p = clamp((now - acc) / pens[i].L, 0, 1);
    acc += pens[i].L;
    return p;
  });
}
const TITLE_STROKES = [...handLine('北', TITLE_AT.x, TITLE_AT.y, TITLE_AT.size), ...handLine('冥', TITLE_AT.x + TITLE_AT.size * 1.12, TITLE_AT.y, TITLE_AT.size)];
const NOTE_STROKES = handLine('12.14 6:40', NOTE_AT.x, NOTE_AT.y, NOTE_AT.size);
const SUN_STROKES = [
  ring(SUN_AT.x, SUN_AT.y, SUN_AT.r, SUN_AT.r, 12),
  ...Array.from({ length: 8 }, (_, i) => {
    const a = (i / 8) * Math.PI * 2;
    return [[SUN_AT.x + Math.cos(a) * SUN_AT.r * 1.45, SUN_AT.y + Math.sin(a) * SUN_AT.r * 1.45], [SUN_AT.x + Math.cos(a) * SUN_AT.r * 1.95, SUN_AT.y + Math.sin(a) * SUN_AT.r * 1.95]];
  }),
];
/** 落款的世界坐标外框：测试用来找北冥两字。 */
export const TITLE_BOX = Object.freeze([TITLE_AT.x, TITLE_AT.y, TITLE_AT.x + TITLE_AT.size * 2.12, TITLE_AT.y + TITLE_AT.size]);

function drawSign(D, st) {
  const t = st.t;
  if (t < SIGN.title[0]) return;
  const groups = [
    [TITLE_STROKES, SIGN.title, 3.4, 0.9],
    [NOTE_STROKES, SIGN.note, 2.2, 0.6],
    [SUN_STROKES, SIGN.sun, 1.8, 0.4],
  ];
  for (const [gi, [list, [a, b], w, wob]] of groups.entries()) {
    const ps = strokeSchedule(list, a, b, t);
    list.forEach((pts, i) => {
      if (ps[i] <= 0) return;
      const len = pts.reduce((acc, q, j) => (j ? acc + Math.hypot(q[0] - pts[j - 1][0], q[1] - pts[j - 1][1]) : 0), 0);
      // 点和冒号只有一两个单位长，不出头，否则会写成一撇。
      inkStroke(D, pen(pts, { w, wob, over: len < 4 ? 0 : 2, seed: 1000 + gi * 50 + i, gap: 0 }), { p: ps[i] });
    });
  }
}

// ───────────────────────── 每帧：取样纸面 + 叠动态层 ─────────────────────────
export function makeStudio(P) {
  let baked = null;
  let D = null;
  const paperCol = unit(P.paperColor);
  const inkCol = unit(P.inkColor);
  const sc = new Float64Array(6);

  function staticAt(B, wx, wy, t) {
    const { page, paper, arrival, AW, AH } = B;
    let fx = wx - 0.5, fy = wy - 0.5;
    if (fx < 0) fx = 0; else if (fx > PAGE_W - 1.001) fx = PAGE_W - 1.001;
    if (fy < 0) fy = 0; else if (fy > PAGE_H - 1.001) fy = PAGE_H - 1.001;
    const ix = fx | 0, iy = fy | 0, ax = fx - ix, ay = fy - iy;
    const i00 = iy * PAGE_W + ix, i10 = i00 + 1, i01 = i00 + PAGE_W, i11 = i01 + 1;
    const w00 = (1 - ax) * (1 - ay), w10 = ax * (1 - ay), w01 = (1 - ax) * ay, w11 = ax * ay;
    const T = page.time, I = page.ink;
    const ink = (T[i00] <= t ? I[i00] * w00 : 0) + (T[i10] <= t ? I[i10] * w10 : 0) + (T[i01] <= t ? I[i01] * w01 : 0) + (T[i11] <= t ? I[i11] * w11 : 0);
    const pm = paper[i00] * w00 + paper[i10] * w10 + paper[i01] * w01 + paper[i11] * w11;
    const br = paperCol[0] * pm, bg = paperCol[1] * pm, bb = paperCol[2] * pm;
    let r = br, g = bg, b = bb;
    if (t >= SPOUT.t) {
      let gx = wx * 0.5 - 0.5, gy = wy * 0.5 - 0.5;
      if (gx < 0) gx = 0; else if (gx > AW - 1.001) gx = AW - 1.001;
      if (gy < 0) gy = 0; else if (gy > AH - 1.001) gy = AH - 1.001;
      const jx = gx | 0, jy = gy | 0, cx = gx - jx, cy = gy - jy, j00 = jy * AW + jx;
      const arr = (arrival[j00] * (1 - cx) + arrival[j00 + 1] * cx) * (1 - cy) + (arrival[j00 + AW] * (1 - cx) + arrival[j00 + AW + 1] * cx) * cy;
      const Pg = washPigment(t - arr);
      if (Pg > 0) {
        const WR = page.wr, WG = page.wg, WB = page.wb;
        const wr = WR[i00] * w00 + WR[i10] * w10 + WR[i01] * w01 + WR[i11] * w11;
        const wg = WG[i00] * w00 + WG[i10] * w10 + WG[i01] * w01 + WG[i11] * w11;
        const wb = WB[i00] * w00 + WB[i10] * w10 + WB[i01] * w01 + WB[i11] * w11;
        // 颜料强度到 1 是盖满，湿边处超过 1 时再按同一比例往深里叠一层（不会叠成负数）。
        if (Pg <= 1) {
          r *= 1 - Pg * (1 - wr); g *= 1 - Pg * (1 - wg); b *= 1 - Pg * (1 - wb);
        } else {
          const e = Pg - 1;
          r *= wr * (1 - e * (1 - wr)); g *= wg * (1 - e * (1 - wg)); b *= wb * (1 - e * (1 - wb));
        }
      }
    }
    sc[0] = r * (1 - ink) + inkCol[0] * pm * ink;
    sc[1] = g * (1 - ink) + inkCol[1] * pm * ink;
    sc[2] = b * (1 - ink) + inkCol[2] * pm * ink;
    sc[3] = br; sc[4] = bg; sc[5] = bb;
  }

  return {
    params: P,
    bake() {
      if (!baked) baked = bakePage(P);
      return baked;
    },
    /** 画出一帧，返回 W×H×4 字节。 */
    paint(st, W, H) {
      const B = this.bake();
      const cam = st.camera;
      const S = (cam.s * W) / 1280;
      const ox = cam.cx - W / (2 * S), oy = cam.cy - H / (2 * S);
      if (!D || D.w !== W || D.h !== H) D = makeLayer(W, H, { k: S, ox, oy });
      else resetLayer(D, S, ox, oy);
      drawKun(D, st, P, inkCol);
      drawSpout(D, st, P);
      drawFisher(D, st, P);
      drawGulls(D, st);
      drawSign(D, st);

      const out = new Uint8ClampedArray(W * H * 4);
      const ss = S < 0.86 ? 2 : 1;
      const n2 = ss * ss;
      const t = st.t;
      for (let y = 0, i = 0; y < H; y++) {
        for (let x = 0; x < W; x++, i++) {
          let r = 0, g = 0, b = 0, pr = 0, pg = 0, pb = 0;
          for (let sy = 0; sy < ss; sy++) {
            const wy = oy + (y + (sy + 0.5) / ss) / S;
            for (let sx = 0; sx < ss; sx++) {
              staticAt(B, ox + (x + (sx + 0.5) / ss) / S, wy, t);
              r += sc[0]; g += sc[1]; b += sc[2]; pr += sc[3]; pg += sc[4]; pb += sc[5];
            }
          }
          r /= n2; g /= n2; b /= n2;
          const kn = D.knock[i];
          if (kn > 0) {
            r += (pr / n2 - r) * kn; g += (pg / n2 - g) * kn; b += (pb / n2 - b) * kn;
          }
          r *= D.wr[i]; g *= D.wg[i]; b *= D.wb[i];
          const dk = D.ink[i];
          if (dk > 0) {
            r += (inkCol[0] - r) * dk; g += (inkCol[1] - g) * dk; b += (inkCol[2] - b) * dk;
          }
          const o = i * 4;
          out[o] = r * 255 + 0.5;
          out[o + 1] = g * 255 + 0.5;
          out[o + 2] = b * 255 + 0.5;
          out[o + 3] = 255;
        }
      }
      return out;
    },
  };
}

// ───────────────────────── 像素滤镜：任意画面 → 钢笔淡彩 ─────────────────────────
/**
 * 亮度的梯度变成深褐钢笔线（取样位置按抖线步号微微挪动，所以线一拍二地抖），
 * 原画颜色变淡、错开 misregister 后叠乘在纸上，按从画面中央漫开的到达时间带湿边显影。
 */
export function penWashFilter(rgba, w, h, st) {
  const P = st.params;
  const paperCol = unit(P.paperColor);
  const inkCol = unit(P.inkColor);
  const n = w * h;
  const lum = new Float32Array(n);
  for (let i = 0, o = 0; i < n; i++, o += 4) lum[i] = (0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2]) / 255;
  const edge = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const ya = Math.max(0, y - 1) * w, yb = y * w, yc = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++) {
      const xa = Math.max(0, x - 1), xc = Math.min(w - 1, x + 1);
      const gx = lum[ya + xc] + 2 * lum[yb + xc] + lum[yc + xc] - lum[ya + xa] - 2 * lum[yb + xa] - lum[yc + xa];
      const gy = lum[yc + xa] + 2 * lum[yc + x] + lum[yc + xc] - lum[ya + xa] - 2 * lum[ya + x] - lum[ya + xc];
      edge[yb + x] = Math.sqrt(gx * gx + gy * gy);
    }
  }
  const mr = Math.max(1, Math.round((P.misregister * w) / 1280 * 2));
  const my = Math.round(mr * 0.6);
  const seedShift = (st.boilStep % 5) * 37.3;
  const diag = Math.hypot(w, h);
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const pm = 0.955 + 0.06 * grain(x * 0.45, y * 0.45 + 31) + 0.045 * (grain(x * 0.02, y * 0.02) - 0.5);
      let r = paperCol[0] * pm, g = paperCol[1] * pm, b = paperCol[2] * pm;
      const arr = 0.4 + (3.4 * Math.hypot(x - w * 0.45, y - h * 0.4)) / diag + (grain(x * 0.05 + 7, y * 0.05) - 0.5) * 0.8;
      const Pg = Math.min(1.5, washPigment(st.t - arr)) * P.washStrength;
      if (Pg > 0) {
        const sx = clamp(x - mr, 0, w - 1), sy = clamp(y - my, 0, h - 1);
        const so = (sy * w + sx) * 4;
        const gr = 0.82 + 0.36 * grain(x * 0.37, y * 0.37);
        const k = Math.min(1, Pg * gr);
        r *= 1 - k * (1 - (0.3 + 0.7 * rgba[so] / 255));
        g *= 1 - k * (1 - (0.3 + 0.7 * rgba[so + 1] / 255));
        b *= 1 - k * (1 - (0.3 + 0.7 * rgba[so + 2] / 255));
      }
      const jx = clamp(Math.round(x + (grain(x * 0.11 + seedShift, y * 0.11) - 0.5) * 2.4), 0, w - 1);
      const jy = clamp(Math.round(y + (grain(x * 0.11, y * 0.11 + seedShift) - 0.5) * 2.4), 0, h - 1);
      const ink = smoothstep(0.18, 0.5, edge[jy * w + jx]) * INK_COVER;
      const o = i * 4;
      out[o] = (r + (inkCol[0] * pm - r) * ink) * 255 + 0.5;
      out[o + 1] = (g + (inkCol[1] * pm - g) * ink) * 255 + 0.5;
      out[o + 2] = (b + (inkCol[2] * pm - b) * ink) * 255 + 0.5;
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
    const key = JSON.stringify(P);
    if (!studios.has(key)) studios.set(key, makeStudio(P));
    return studios.get(key);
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
        return penWashFilter(rgba, w, h, lastState);
      },
    },
    dispose() {
      lastState = null;
      studios.clear();
    },
  };
}
