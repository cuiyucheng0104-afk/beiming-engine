// 来源：本文件参考 肖雄 sy-style-100 固定快照里 01-handdrawn 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/01-handdrawn/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/redrawn-each-frame comp: 10 s film "灯塔港的鲲" painted in pencil + watercolour and re-drawn
// on every drawing (12 per second by default), plus a pure-JS RGBA "redrawn" filter for any footage.
//
// How a frame is built (all on the held drawing clock):
//   1. paper sheet (tooth height field, emboss, mottling) and two masks: where paint may reach
//      (ragged dry-brush border) and where pencil may reach (a little wider);
//   2. scene objects, far to near, each knocking out what is behind it on two layers:
//      a watercolour layer (multiply washes that flood in, dry with darker rims, then glaze) and
//      a graphite layer (pressure/wobble lines that boil with the drawing index);
//   3. one pixel pass multiplies paper x paint x graphite, pooling pigment in tooth valleys and
//      catching graphite on tooth peaks; blue construction pencil and the sheet number go on top.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4, projectPerspective, vec3 } from '../../_style-lib/math3d.mjs';
import { clamp, easeOutQuad, lerp, smoothstep, TAU, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { CARD_ID, DURATION_SEC, evaluate, PARAMS_SPEC, PHASES } from './evaluate.mjs';

/** Every string the film puts on screen, with the font subset it must be set in. */
export const TEXTS = Object.freeze({ title: '北冥', subtitle: '远洋 · 回航' });
export const FONTS = Object.freeze({
  title: '400 78px "MaShanZheng"',
  subtitle: '400 22px "NotoSansSC"',
  sheetNo: '400 16px "Barlow"',
});

const PI = Math.PI;
const { add, sub, scale: scl, norm, dot, cross } = vec3;
const UP = [0, 1, 0];
const span = (a, b, t) => clamp((t - a) / (b - a), 0, 1);
const sn = (x, seed) => valueNoise2d(x, 0.37, seed) * 2 - 1; // smooth 1D noise in [-1, 1]
const mixC = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const deepen = (c, k = 0.74) => [c[0] * k, c[1] * k, c[2] * k];
const lerpPt = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
const css = (c, a = 1) => `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a})`;

// ---------------------------------------------------------------- pigments (day -> dusk)
const INK = {
  skyTop: [[96, 146, 206], [98, 92, 168]],
  skyMid: [[176, 208, 234], [232, 160, 172]],
  skyLow: [[247, 238, 218], [252, 204, 150]],
  cloudShade: [[206, 208, 232], [228, 176, 196]],
  rangeFar: [[208, 210, 230], [196, 168, 198]],
  rangeNear: [[176, 190, 210], [160, 140, 182]],
  island: [[150, 176, 168], [136, 124, 158]],
  seaFar: [[188, 214, 220], [244, 186, 160]],
  seaNear: [[78, 132, 156], [88, 90, 144]],
  rock: [[196, 178, 152], [190, 150, 150]],
  grass: [[156, 190, 112], [170, 158, 104]],
  tower: [[248, 244, 236], [250, 226, 206]],
  red: [[206, 88, 68], [188, 70, 74]],
  roofDark: [[96, 104, 122], [86, 78, 108]],
  glass: [[156, 182, 206], [255, 206, 118]],
  wood: [[168, 128, 92], [150, 104, 90]],
  hullIn: [[112, 84, 62], [96, 66, 62]],
  canopy: [[140, 112, 78], [128, 94, 78]],
  cape: [[184, 152, 100], [176, 126, 96]],
  hat: [[226, 202, 140], [232, 186, 130]],
  cloth: [[86, 104, 140], [82, 78, 128]],
  kun: [[62, 98, 118], [70, 72, 112]],
  fin: [[212, 164, 88], [222, 140, 86]],
  glaze: [[186, 178, 224], [172, 148, 214]],
  warm: [[255, 255, 255], [255, 208, 160]],
  bluePencil: [[118, 158, 222], [118, 158, 222]],
};
const pig = (key, dusk) => mixC(INK[key][0], INK[key][1], dusk);

// ---------------------------------------------------------------- world layout (metres)
const FOV_DEG = 38;
const PIVOT = [0.6, 0, -3.4];
const LOOK_A = [0.2, 2.0, -3.8];
const LOOK_B = [1.4, 2.2, -6.5];
const ROCKS = [
  { c: [-6.7, 0, -4.4], r: [2.0, 0.95, 1.7], seed: 13, grass: true },
  { c: [-4.4, 0, -3.4], r: [2.7, 1.35, 2.1], seed: 11, grass: true },
  { c: [-5.9, 0, -1.8], r: [1.1, 0.55, 0.8], seed: 15 },
  { c: [-2.2, 0, -2.5], r: [1.5, 0.8, 1.2], seed: 12 },
  { c: [-1.0, 0, -1.7], r: [0.75, 0.38, 0.62], seed: 14 },
];
const TOWER = { base: [-4.4, 1.35, -3.4], h: 4.0, rb: 0.62, rt: 0.44 };
const POSTS = [[-1.1, -1.0, 1.15], [-0.35, -0.55, 0.95], [0.4, -0.15, 1.2], [1.15, 0.2, 0.9], [1.9, 0.5, 1.05]];
const ISLANDS = [
  { c: [-24, 0, -48], r: [9, 3.4, 4], seed: 21 },
  { c: [18, 0, -54], r: [12, 4.6, 5], seed: 22 },
  { c: [40, 0, -72], r: [9, 3.0, 4], seed: 23 },
];
const KUN = { head: [0.5, 0, -14], dir: norm([-1, 0, 0.1]), len: 12, rmax: 1.45, speed: 0.55 };
const BOAT = { from: [3.2, 0, 3.4], to: [2.0, 0, 2.7], dir: norm([-1, 0, -0.32]), half: 1.45, beam: 0.56 };
const CLOUDS = [
  { az: -0.5, el: 0.115, w: 0.22, h: 0.05, seed: 31 },
  { az: -0.08, el: 0.15, w: 0.2, h: 0.055, seed: 32 },
  { az: 0.3, el: 0.12, w: 0.18, h: 0.045, seed: 33 },
  { az: 0.62, el: 0.15, w: 0.2, h: 0.05, seed: 34 },
  { az: -0.3, el: 0.06, w: 0.34, h: 0.016, seed: 35 },
  { az: 0.9, el: 0.09, w: 0.16, h: 0.035, seed: 36 },
];

// ---------------------------------------------------------------- camera
function makeCamera(st, W, H) {
  const u = st.camU;
  const ang = lerp(-0.05, 0.24, u);
  const rad = lerp(16.5, 13.2, u);
  const eye = [PIVOT[0] + Math.sin(ang) * rad, lerp(3.2, 2.6, u) + 0.3 * Math.sin(u * PI), PIVOT[2] + Math.cos(ang) * rad];
  const look = vec3.lerp(LOOK_A, LOOK_B, u);
  const vp = mat4.mul(mat4.perspective(FOV_DEG, W / H, 0.05, 6000), mat4.lookAt(eye, look, UP));
  return { eye, vp, W, H, focal: H / 2 / Math.tan((FOV_DEG * PI) / 360), fwd: norm(sub(look, eye)) };
}
function pj(cam, p) {
  const r = projectPerspective(p, cam.vp, cam.W, cam.H);
  return [r.x, r.y, r.w];
}
function horizonY(cam) {
  const f = norm([cam.fwd[0], 0, cam.fwd[2]]);
  return pj(cam, [cam.eye[0] + f[0] * 5000, 0, cam.eye[2] + f[2] * 5000])[1];
}
const skyPoint = (cam, az, el) => pj(cam, add(cam.eye, scl([Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)], 3000)));

function lightDir(st) {
  const day = norm([-0.55, 0.62, 0.58]);
  const low = norm([Math.sin(0.62), 0.14, -Math.cos(0.62)]);
  return norm(vec3.lerp(day, low, st.dusk));
}

// ---------------------------------------------------------------- 2D geometry helpers
function hull(points) {
  const p = points.map((q) => [q[0], q[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [];
  for (const q of p) {
    while (lo.length >= 2 && turn(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop();
    lo.push(q);
  }
  const hi = [];
  for (let i = p.length - 1; i >= 0; i--) {
    while (hi.length >= 2 && turn(hi[hi.length - 2], hi[hi.length - 1], p[i]) <= 0) hi.pop();
    hi.push(p[i]);
  }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}
function bbox(polys) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const poly of polys) for (const [x, y] of poly) {
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}
function densify(poly, step, closed = true) {
  const out = [];
  const n = poly.length;
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    const k = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let j = 0; j < k; j++) out.push([lerp(a[0], b[0], j / k), lerp(a[1], b[1], j / k)]);
  }
  if (!closed) out.push(poly[n - 1]);
  return out;
}
/** Hand misregistration: a fixed per-object warp plus a fresh tremor for every drawing. */
function tremble(poly, seed, drawing, fixedAmp, liveAmp) {
  return poly.map(([x, y]) => [
    x + (valueNoise2d(x * 0.021, y * 0.021, seed) - 0.5) * 2 * fixedAmp
      + (valueNoise2d(x * 0.034 + drawing * 13.7, y * 0.034, seed + 5) - 0.5) * 2 * liveAmp,
    y + (valueNoise2d(x * 0.021, y * 0.021, seed + 9) - 0.5) * 2 * fixedAmp
      + (valueNoise2d(x * 0.034, y * 0.034 + drawing * 19.3, seed + 11) - 0.5) * 2 * liveAmp,
  ]);
}
function addPath(g, poly, closed = true) {
  if (!poly.length) return;
  g.moveTo(poly[0][0], poly[0][1]);
  for (let i = 1; i < poly.length; i++) g.lineTo(poly[i][0], poly[i][1]);
  if (closed) g.closePath();
}
function blobAround(c, R, seed, drawing) {
  const pts = [];
  for (let i = 0; i < 30; i++) {
    const a = (i / 30) * TAU;
    const rr = R * (1 + 0.24 * sn(a * 1.7 + 3, seed) + 0.03 * sn(drawing * 0.9 + a, seed + 3));
    pts.push([c[0] + Math.cos(a) * rr, c[1] + Math.sin(a) * rr]);
  }
  return pts;
}
// ring of 3D points around a vertical axis
function ringPts(c, y, rx, rz, n, seed = 0, wob = 0) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    const k = 1 + wob * sn(a * 2.3, seed);
    out.push([c[0] + Math.cos(a) * rx * k, y, c[2] + Math.sin(a) * rz * k]);
  }
  return out;
}

// ---------------------------------------------------------------- paper sheet (cached per size)
function buildSheet(w, h, tint, toothAmt) {
  const n = w * h;
  const tooth = new Float32Array(n);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      tooth[i] = 0.5 * valueNoise2d(x / 3.3, y / 3.3, 41) + 0.3 * valueNoise2d(x / 1.4, y / 1.4, 42) + 0.2 * hash2d(x, y, 43);
    }
  }
  const paper = new Float32Array(n * 3);
  const paintMask = new Float32Array(n);
  const pool = new Float32Array(n);
  const lineMask = new Float32Array(n);
  const sx = Math.max(1, w / 1280);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const emb = x > 0 && y > 0 ? tooth[i - w - 1] - tooth[i] : 0;
      const mott = valueNoise2d(x / (210 * sx), y / (210 * sx), 44);
      const fib = valueNoise2d(x / (90 * sx), y / (6 * sx), 45);
      const qx = (x / w - 0.5) / 0.47, qy = (y / h - 0.5) / 0.44;
      const corner = Math.sqrt(qx * qx + qy * qy);
      const k = (1 + emb * 0.6 * toothAmt) * (1 - 0.04 * mott) * (1 - 0.014 * fib) * (1 - 0.05 * smoothstep(0.7, 1.5, corner));
      paper[i * 3] = tint[0] * k;
      paper[i * 3 + 1] = tint[1] * k;
      paper[i * 3 + 2] = tint[2] * k;
      // superellipse page border, bent by slow noise, frayed by horizontal dry-brush streaks
      const d = Math.pow(qx ** 4 + qy ** 4, 0.25) + (valueNoise2d(x / (240 * sx), y / (240 * sx), 46) - 0.5) * 0.24;
      const streak = valueNoise2d(x / (140 * sx), y / (9 * sx), 47);
      paintMask[i] = clamp((1 - d) * 6.5 + (tooth[i] - 0.5) * 1.3 + (streak - 0.5) * 1.3, 0, 1);
      lineMask[i] = clamp((1.1 - d) * 6 + (tooth[i] - 0.5) * 0.6, 0, 1);
      // granulation: pigment collects in a coarse, paper-fixed pattern
      pool[i] = 0.78 + 0.34 * valueNoise2d(x / (38 * sx), y / (38 * sx), 48) + 0.16 * valueNoise2d(x / (11 * sx), y / (11 * sx), 49);
    }
  }
  return { w, h, tooth, paper, paintMask, lineMask, pool };
}

// ---------------------------------------------------------------- brushes
/** One watercolour wash over one or more polygons (unioned): floods in, darkens while wet, dries with a rim. */
function wash(L, polys, colour, o) {
  const { t, drawing } = L;
  const start = o.start ?? 0;
  const age = t - start;
  if (age <= 0) return;
  const g = L.paint;
  const shapes = polys.filter((p) => p.length >= 3).map((p) => tremble(densify(p, 12), o.seed, drawing, 2.2, 0.5 * L.boil));
  if (!shapes.length) return;
  const bb = bbox(shapes);
  const dur = o.dur ?? 0.45;
  const rev = clamp(age / dur, 0, 1);
  const wet = Math.exp(-age / 0.55);
  g.save();
  g.beginPath();
  for (const s of shapes) addPath(g, s);
  g.clip();
  let front = null;
  if (rev < 1) {
    const from = o.from ?? [bb.x0, bb.y0];
    const far = Math.max(...[[bb.x0, bb.y0], [bb.x1, bb.y0], [bb.x0, bb.y1], [bb.x1, bb.y1]].map((q) => Math.hypot(q[0] - from[0], q[1] - from[1])));
    front = blobAround(from, Math.max(2, rev * far * 1.15), o.seed + 7, drawing);
    g.beginPath();
    addPath(g, front);
    g.clip();
  }
  g.globalCompositeOperation = 'multiply';
  const a = o.alpha ?? 0.9;
  if (o.gradient) {
    const gr = g.createLinearGradient(...o.gradient.line);
    for (const [s, c] of o.gradient.stops) gr.addColorStop(s, css(mixC(c, deepen(c, 0.86), wet), a));
    g.fillStyle = gr;
  } else {
    g.fillStyle = css(mixC(colour, deepen(colour, 0.86), wet), a);
  }
  g.fillRect(bb.x0 - 4, bb.y0 - 4, bb.w + 8, bb.h + 8);
  // pigment settles unevenly: soft blooms of deeper colour
  const blot = o.mottle ?? 4;
  const base = o.gradient ? o.gradient.stops[o.gradient.stops.length - 1][1] : colour;
  for (let k = 0; k < blot; k++) {
    const cx = bb.x0 + hash1d(k, o.seed + 101) * bb.w;
    const cy = bb.y0 + hash1d(k, o.seed + 103) * bb.h;
    const r = (0.18 + 0.3 * hash1d(k, o.seed + 107)) * Math.max(bb.w, bb.h) * 0.6 + 6;
    const gr = g.createRadialGradient(cx, cy, 0, cx, cy, r);
    gr.addColorStop(0, css(deepen(base, 0.8), 0.18 * a));
    gr.addColorStop(1, css(deepen(base, 0.8), 0));
    g.fillStyle = gr;
    g.fillRect(cx - r, cy - r, 2 * r, 2 * r);
  }
  // dried edge: pigment carried to the rim of the puddle
  const dry = 1 - wet;
  g.lineJoin = 'round';
  g.strokeStyle = css(deepen(base, 0.7), (o.rim ?? 0.2) * (0.35 + 0.65 * dry));
  g.lineWidth = o.rimWidth ?? 6;
  g.beginPath();
  for (const s of shapes) addPath(g, s);
  g.stroke();
  if (front) {
    g.strokeStyle = css(deepen(base, 0.66), 0.32);
    g.lineWidth = 3;
    g.beginPath();
    addPath(g, front);
    g.stroke();
  }
  g.restore();
}

/** Lift pigment back to paper (clouds, foam, glints). */
function lift(L, polys, alpha, seed, soft = 0) {
  const g = L.paint;
  g.save();
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = `rgba(255,255,255,${alpha})`;
  if (soft) g.filter = `blur(${soft}px)`;
  g.beginPath();
  for (const p of polys) if (p.length >= 3) addPath(g, tremble(densify(p, 10), seed, L.drawing, 1.6, 0.6 * L.boil));
  g.fill();
  g.restore();
}

/** Opaque objects hide whatever is behind them on both layers. */
function knock(L, polys) {
  for (const g of [L.paint, L.line]) {
    g.save();
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = '#ffffff';
    g.beginPath();
    for (const p of polys) if (p.length >= 3) addPath(g, p);
    g.fill();
    g.restore();
  }
}

/** Shadow glaze: a second transparent layer after the first one dried. */
function glaze(L, polys, o = {}) {
  const ga = smoothstep(PHASES.glazeFrom, PHASES.glazeFrom + 0.3, L.t - (o.delay ?? 0));
  if (ga <= 0) return;
  wash(L, polys, pig('glaze', L.dusk), {
    start: 0, dur: 0.01, seed: o.seed ?? 5, alpha: (o.alpha ?? 0.62) * ga, mottle: 2, rim: 0.12, rimWidth: 4,
  });
}

/**
 * A graphite line: wobble (slow, fixed per stroke + quick, new per drawing), pressure,
 * tapered ends, overshoot, and small skips where the lead jumps the tooth.
 */
function pencil(g, pts, o) {
  const prog = o.prog ?? 1;
  if (!pts || pts.length < 2 || prog <= 0) return;
  const P = o.closed ? [...pts, pts[0]] : pts.slice();
  const over = o.over ?? 0;
  if (over) {
    const a = P[0], b = P[1], c = P[P.length - 2], d = P[P.length - 1];
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, l2 = Math.hypot(d[0] - c[0], d[1] - c[1]) || 1;
    P[0] = [a[0] - ((b[0] - a[0]) / l1) * over, a[1] - ((b[1] - a[1]) / l1) * over];
    P[P.length - 1] = [d[0] + ((d[0] - c[0]) / l2) * over, d[1] + ((d[1] - c[1]) / l2) * over];
  }
  const seg = [];
  let total = 0;
  for (let i = 1; i < P.length; i++) {
    const l = Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
    seg.push(l);
    total += l;
  }
  if (total < 0.5) return;
  const end = total * prog;
  const step = 4;
  const seed = o.seed ?? 1;
  const drawing = o.drawing ?? 0;
  const amp = o.amp ?? 1;
  const col = o.color;
  const w = o.w ?? 1.35;
  const alpha = o.alpha ?? 0.85;
  g.save();
  g.globalCompositeOperation = o.mode ?? 'darken';
  g.lineCap = 'round';
  let si = 0, acc = 0, prev = null;
  for (let s = 0; ; s += step) {
    const sc = Math.min(s, end);
    while (si < seg.length - 1 && sc > acc + seg[si]) { acc += seg[si]; si++; }
    const sl = seg[si] || 1;
    const u = (sc - acc) / sl;
    const a = P[si], b = P[si + 1];
    const tx = (b[0] - a[0]) / sl, ty = (b[1] - a[1]) / sl;
    const wob = (sn(sc / 36 + seed * 7.3, 301) * 1.0 + sn(sc / 9 + seed * 3.1 + drawing * 5.7, 302) * 0.45) * amp;
    const x = lerp(a[0], b[0], u) - ty * wob, y = lerp(a[1], b[1], u) + tx * wob;
    if (prev) {
      const press = 0.55 + 0.45 * (0.5 + 0.5 * sn(sc / 22 + seed * 11.1 + drawing * 0.3, 303));
      const ends = Math.min(1, sc / 14 + 0.35) * Math.min(1, (total - sc) / 14 + 0.35);
      const skip = o.skips !== false && total > 60 && sn(sc / 17 + seed * 2.9 + drawing * 0.21, 304) < -0.6;
      if (!skip) {
        const k = alpha * (0.7 + 0.3 * press);
        g.strokeStyle = o.mode === 'multiply' ? css(col, k) : css([255 - (255 - col[0]) * k, 255 - (255 - col[1]) * k, 255 - (255 - col[2]) * k]);
        g.lineWidth = w * press * (0.6 + 0.4 * ends);
        g.beginPath();
        g.moveTo(prev[0], prev[1]);
        g.lineTo(x, y);
        g.stroke();
      }
    }
    prev = [x, y];
    if (sc >= end) break;
  }
  g.restore();
}

/** Outline plus a lighter, looser second pass, the way a hand goes over a line twice. */
function ink(L, pts, o) {
  const base = { color: L.graphite, drawing: L.drawing, amp: L.boil, ...o };
  pencil(L.line, pts, base);
  if (o.second !== false) {
    pencil(L.line, pts, {
      ...base, seed: (o.seed ?? 1) + 0.37, amp: L.boil * 1.9, alpha: (o.alpha ?? 0.85) * 0.26, w: (o.w ?? 1.35) * 0.8,
      prog: clamp((o.prog ?? 1) * 1.15, 0, 1),
    });
  }
}

function hatch(L, polys, o) {
  const ha = smoothstep(PHASES.hatchFrom + (o.delay ?? 0), PHASES.hatchFrom + (o.delay ?? 0) + 0.25, L.t);
  if (ha <= 0) return;
  const g = L.line;
  const bb = bbox(polys);
  const dirX = 0.62, dirY = 0.78; // strokes lean like a right hand's
  const gap = o.gap ?? 5;
  g.save();
  g.beginPath();
  for (const p of polys) addPath(g, p);
  g.clip();
  g.globalCompositeOperation = 'darken';
  g.lineCap = 'round';
  const k = (o.alpha ?? 0.3) * ha;
  g.strokeStyle = css([255 - (255 - L.graphite[0]) * k, 255 - (255 - L.graphite[1]) * k, 255 - (255 - L.graphite[2]) * k]);
  g.lineWidth = 0.9;
  const diag = Math.hypot(bb.w, bb.h);
  const cx = (bb.x0 + bb.x1) / 2, cy = (bb.y0 + bb.y1) / 2;
  let j = 0;
  for (let off = -diag / 2; off <= diag / 2; off += gap, j++) {
    const jitter = sn(j * 0.7 + L.drawing * 3.3, 311) * 0.8;
    const ox = cx - dirY * (off + jitter), oy = cy + dirX * (off + jitter);
    g.beginPath();
    for (let s = -diag / 2; s < diag / 2; s += 9) {
      if (sn(s * 0.06 + j * 1.7 + L.drawing * 0.4, 313) < -0.2) continue;
      g.moveTo(ox + dirX * s, oy + dirY * s);
      g.lineTo(ox + dirX * (s + 8), oy + dirY * (s + 8));
    }
    g.stroke();
  }
  g.restore();
}

// ---------------------------------------------------------------- scene parts
const inkProg = (t, t0, dur) => easeOutQuad(span(t0, t0 + dur, t));

/** Contiguous runs of true entries on a circular list of flags. */
function circularRuns(ok) {
  const n = ok.length;
  if (ok.every(Boolean)) return [[...Array(n).keys()]];
  const gap = ok.findIndex((v) => !v);
  const out = [];
  let cur = null;
  for (let k = 1; k <= n; k++) {
    const i = (gap + k) % n;
    if (ok[i]) (cur ??= []).push(i);
    else if (cur) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out;
}
const towardsXZ = (from, to) => norm([to[0] - from[0], 0, to[2] - from[2]]);
const radial = (i, n) => [Math.cos((i / n) * TAU), 0, Math.sin((i / n) * TAU)];

/** Side bands of a ring-swept solid: polygons of the parts that face the camera (and, for 'shade', turn from the light). */
function sideBands(cam, rings, centre, light, want) {
  const n = rings[0].length;
  const toCam = towardsXZ(centre, cam.eye);
  const sunH = norm([light[0], 0, light[2]]);
  const lowSun = 0.35 * (1 - Math.min(1, light[1] * 3));
  const ok = rings[0].map((_, i) => dot(radial(i, n), toCam) > -0.02 && (want !== 'shade' || dot(radial(i, n), sunH) < -0.08 + lowSun));
  return circularRuns(ok).map((run) => run.map((j) => pj(cam, rings[0][j])).concat(run.map((j) => pj(cam, rings[rings.length - 1][j])).reverse()));
}
/** Points of a ring that face the camera, as a 2D polyline. */
function frontArc(cam, ring, centre) {
  const toCam = towardsXZ(centre, cam.eye);
  const runs = circularRuns(ring.map((_, i) => dot(radial(i, ring.length), toCam) > 0));
  return runs.length ? runs[0].map((j) => pj(cam, ring[j])) : [];
}

function drawSkyAndSea(L, cam, st) {
  const { W, H } = cam;
  const hy = horizonY(cam);
  const t = st.t, d = st.dusk;
  // sky floods in from the top-left corner
  const skyRect = [[-40, -40], [W + 40, -40], [W + 40, hy + 2], [-40, hy + 2]];
  wash(L, [skyRect], null, {
    start: PHASES.washFrom, dur: 1.1, seed: 501, from: [-30, -30], alpha: 0.95, mottle: 6, rim: 0,
    gradient: { line: [0, 0, 0, hy], stops: [[0, pig('skyTop', d)], [0.55, pig('skyMid', d)], [1, pig('skyLow', d)]] },
  });
  const skyAge = t - PHASES.washFrom;
  if (skyAge > 0) {
    // clouds are paper left white, their bellies shaded
    for (const c of CLOUDS) {
      const ctr = skyPoint(cam, c.az + t * 0.004, c.el);
      const puffs = [];
      for (let k = 0; k < 6; k++) {
        const fx = (k / 5 - 0.5) * c.w * 1.4 + sn(k * 1.3, c.seed) * c.w * 0.08;
        const fy = c.h * (0.25 + 0.5 * hash1d(k, c.seed));
        const rx = c.w * (0.22 + 0.16 * hash1d(k, c.seed + 1)) * cam.focal;
        const ry = c.h * (0.7 + 0.5 * hash1d(k, c.seed + 2)) * cam.focal;
        const px = ctr[0] + fx * cam.focal, py = ctr[1] - fy * cam.focal;
        const poly = [];
        for (let i = 0; i < 18; i++) {
          const a = (i / 18) * TAU;
          poly.push([px + Math.cos(a) * rx, Math.min(ctr[1] + 2, py + Math.sin(a) * ry)]);
        }
        puffs.push(poly);
      }
      const reveal = smoothstep(0, 0.5, skyAge - 0.1);
      lift(L, puffs, 0.92 * reveal, c.seed, 5);
      // shaded underside: the same puffs, smaller and sunk, in a pale cool wash
      const belly = puffs.map((p) => {
        const cx = p.reduce((a, q) => a + q[0], 0) / p.length, cy = p.reduce((a, q) => a + q[1], 0) / p.length;
        return p.map(([x, y]) => [cx + (x - cx) * 0.8, Math.min(ctr[1], cy + (y - cy) * 0.6 + c.h * 0.3 * cam.focal)]);
      });
      wash(L, belly, pig('cloudShade', d), { start: PHASES.washFrom + 0.4, dur: 0.3, seed: c.seed + 50, alpha: 0.38, mottle: 0, rim: 0.06, rimWidth: 2 });
    }
    // low sun at dusk: an untouched disc with a warm halo
    if (d > 0.05) {
      const s = skyPoint(cam, 0.62, 0.075);
      const g = L.paint;
      g.save();
      g.globalCompositeOperation = 'multiply';
      const halo = g.createRadialGradient(s[0], s[1], 0, s[0], s[1], 220);
      halo.addColorStop(0, css([255, 196, 120], 0.55 * d));
      halo.addColorStop(1, css([255, 196, 120], 0));
      g.fillStyle = halo;
      g.fillRect(s[0] - 220, s[1] - 220, 440, 440);
      g.restore();
      const disc = [];
      for (let i = 0; i < 20; i++) disc.push([s[0] + Math.cos((i / 20) * TAU) * 17, s[1] + Math.sin((i / 20) * TAU) * 17]);
      lift(L, [disc], 0.9 * d, 77);
    }
  }
  // distant ranges, standing on the far sea
  const ranges = [
    { rad: 190, base: 7, amp: 16, f: 2.3, seed: 61, key: 'rangeFar', ink: 1.2, alpha: 0.75 },
    { rad: 130, base: 3, amp: 8, f: 3.6, seed: 62, key: 'rangeNear', ink: 1.3, alpha: 0.8 },
  ];
  for (const r of ranges) {
    const ridge = [];
    for (let az = -1.5; az <= 1.5001; az += 0.03) {
      const hgt = r.base + r.amp * Math.pow(valueNoise2d(az * r.f, 0.5, r.seed) * 0.7 + valueNoise2d(az * r.f * 2.7, 0.5, r.seed + 1) * 0.3, 1.6);
      ridge.push(pj(cam, [Math.sin(az) * r.rad, hgt, -Math.cos(az) * r.rad]));
    }
    const poly = ridge.concat([[ridge[ridge.length - 1][0], hy + 30], [ridge[0][0], hy + 30]]);
    wash(L, [poly], pig(r.key, d), { start: PHASES.washFrom + 0.5 + (r.seed - 61) * 0.15, dur: 0.6, seed: r.seed, from: [0, hy], alpha: r.alpha, mottle: 5 });
    ink(L, ridge, { seed: r.seed, w: 0.9, alpha: 0.42, prog: inkProg(t, r.ink, 0.5), second: false });
  }
  // the sea: deep near the viewer, pale towards the horizon
  const seaRect = [[-40, hy], [W + 40, hy], [W + 40, H + 40], [-40, H + 40]];
  wash(L, [seaRect], null, {
    start: PHASES.washFrom + 0.5, dur: 0.9, seed: 511, from: [-30, hy], alpha: 0.92, mottle: 7, rim: 0,
    gradient: { line: [0, hy, 0, H], stops: [[0, pig('seaFar', d)], [0.35, mixC(pig('seaFar', d), pig('seaNear', d), 0.55)], [1, pig('seaNear', d)]] },
  });
  if (t > PHASES.washFrom + 0.9) {
    // dry-brush skips: paper flashes through in long horizontal strokes, anchored on the water
    const streaks = [];
    for (let k = 0; k < 34; k++) {
      const z = -70 + Math.pow(hash1d(k, 601), 0.6) * 78;
      const x = -30 + hash1d(k, 602) * 60;
      const len = 2 + hash1d(k, 603) * 7;
      const a = pj(cam, [x, 0, z]), b = pj(cam, [x + len, 0, z]);
      if (a[2] < 1) continue;
      const th = Math.max(0.8, 26 / a[2]);
      streaks.push([[a[0], a[1] - th], [b[0], b[1] - th * 0.6], [b[0], b[1] + th * 0.4], [a[0], a[1] + th]]);
    }
    lift(L, streaks, 0.32 * smoothstep(0, 0.4, t - PHASES.washFrom - 0.9), 603, 1);
    // glitter path under the low sun
    if (d > 0.1) {
      const s = skyPoint(cam, 0.62, 0.075);
      const glints = [];
      for (let k = 0; k < 26; k++) {
        const yy = hy + 4 + Math.pow(hash1d(k, 611), 1.4) * (H - hy) * 0.6;
        const spread = 6 + (yy - hy) * 0.35;
        const xx = s[0] + sn(k * 2.1 + st.drawing * 0.7, 612) * spread;
        const ww = 6 + (yy - hy) * 0.12;
        glints.push([[xx - ww, yy], [xx + ww, yy - 1], [xx + ww, yy + 1.5], [xx - ww, yy + 1]]);
      }
      lift(L, glints, 0.75 * d, 613);
    }
  }
  // graphite wave marks scattered on the water, inked left to right
  for (let k = 0; k < 110; k++) {
    const x = -18 + hash1d(k, 621) * 40, z = -22 + hash1d(k, 622) * 30;
    const c = pj(cam, [x, 0, z]);
    if (c[2] < 2 || c[2] > 45 || c[0] < 20 || c[0] > W - 20 || c[1] < hy + 3) continue;
    const s = cam.focal / c[2];
    const wv = 0.35 + 0.25 * hash1d(k, 623);
    const sway = Math.sin(t * 1.6 + k) * 0.06;
    const pts = [[c[0] - wv * s, c[1]], [c[0] - wv * 0.3 * s, c[1] - (0.05 + sway) * s], [c[0] + wv * 0.4 * s, c[1] - 0.02 * s], [c[0] + wv * s, c[1] + 0.01 * s]];
    const t0 = 2.55 + (c[0] / W) * 0.55 + hash1d(k, 624) * 0.1;
    ink(L, pts, { seed: 700 + k, w: 0.85, alpha: 0.5 * clamp(1.4 - c[2] / 30, 0.2, 1), prog: inkProg(t, t0, 0.12), second: false, skips: false });
  }
  return hy;
}

function drawIslands(L, cam, st, light) {
  for (const isl of ISLANDS) {
    // a weathered dome: rings shrink like a quarter circle, the summit pushed off-centre
    const rings = [0, 0.4, 0.7, 0.88, 1].map((f, k) => {
      const rr = Math.sqrt(1 - f * f * 0.92);
      return ringPts([isl.c[0] + isl.r[0] * 0.2 * f, 0, isl.c[2]], isl.r[1] * f, isl.r[0] * rr, isl.r[2] * rr, 16, isl.seed + k, 0.14);
    });
    const sil = hull(rings.flat().map((p) => pj(cam, p)));
    knock(L, [sil]);
    wash(L, [sil], pig('island', st.dusk), { start: PHASES.washFrom + 0.75, dur: 0.5, seed: isl.seed, alpha: 0.82, mottle: 3 });
    glaze(L, sideBands(cam, [rings[0], rings[1]], isl.c, light, 'shade'), { seed: isl.seed + 3, alpha: 0.45 });
    ink(L, sil, { seed: isl.seed, closed: true, w: 0.95, alpha: 0.5, prog: inkProg(st.t, 1.4 + (sil[0][0] / cam.W) * 0.3, 0.4), second: false });
  }
}

function drawHeadland(L, cam, st, light) {
  const t = st.t, d = st.dusk;
  const order = ROCKS.map((r) => ({ r, dist: vec3.dist(cam.eye, r.c) })).sort((a, b) => b.dist - a.dist);
  for (const { r } of order) {
    const rings = [
      ringPts(r.c, 0, r.r[0], r.r[2], 18, r.seed, 0.1),
      ringPts(r.c, r.r[1] * 0.62, r.r[0] * 0.9, r.r[2] * 0.9, 18, r.seed + 1, 0.12),
      ringPts(r.c, r.r[1], r.r[0] * 0.6, r.r[2] * 0.6, 18, r.seed + 2, 0.08),
    ];
    const sil = hull(rings.flat().map((p) => pj(cam, p)));
    knock(L, [sil]);
    wash(L, [sil], pig('rock', d), { start: 3.3 + (sil[0][0] / cam.W) * 0.2, dur: 0.45, seed: r.seed, alpha: 0.85, mottle: 4 });
    const top = rings[2].map((p) => pj(cam, p));
    if (r.grass) wash(L, [hull(top)], pig('grass', d), { start: 3.4, dur: 0.4, seed: r.seed + 40, alpha: 0.85, mottle: 2 });
    const shade = sideBands(cam, [rings[0], rings[1]], r.c, light, 'shade');
    glaze(L, shade, { seed: r.seed + 3, alpha: 0.6 });
    hatch(L, shade, { gap: 5, alpha: 0.32, delay: (sil[0][0] / cam.W) * 0.4 });
    const t0 = 1.5 + (sil[0][0] / cam.W) * 0.3;
    ink(L, sil, { seed: r.seed, closed: true, w: 1.35, prog: inkProg(t, t0, 0.3) });
    ink(L, frontArc(cam, rings[2], r.c), { seed: r.seed + 0.5, w: 1.0, alpha: 0.6, prog: inkProg(t, t0 + 0.2, 0.2), second: false });
    // cracks, drawn over the dried base wash
    const toCam = norm(sub(cam.eye, r.c));
    for (let k = 0; k < 3; k++) {
      const a = Math.atan2(toCam[2], toCam[0]) + (hash1d(k, r.seed) - 0.5) * 2.2;
      const crack = [];
      for (let m = 0; m <= 4; m++) {
        const f = m / 4;
        const rr = lerp(0.6, 1.0, f);
        const aa = a + sn(m * 1.3 + k, r.seed + 9) * 0.08;
        crack.push(pj(cam, [r.c[0] + Math.cos(aa) * r.r[0] * rr, r.r[1] * (1 - f) * 0.95, r.c[2] + Math.sin(aa) * r.r[2] * rr]));
      }
      ink(L, crack, { seed: r.seed * 7 + k, w: 0.8, alpha: 0.45, prog: inkProg(t, PHASES.detailFrom + k * 0.08, 0.25), second: false });
    }
  }
  drawTower(L, cam, st, light);
}

function drawTower(L, cam, st, light) {
  const t = st.t, d = st.dusk;
  const T = TOWER;
  const y0 = T.base[1], y1 = y0 + T.h;
  const n = 24;
  const ring = (y, r) => ringPts(T.base, y, r, r, n);
  const radiusAt = (y) => lerp(T.rb, T.rt, (y - y0) / T.h);
  const shaft = [ring(y0, T.rb), ring(y1, T.rt)];
  const sil = hull(shaft.flat().map((p) => pj(cam, p)));
  const gallery = ring(y1 + 0.02, 0.7).map((p) => pj(cam, p));
  const lantern = [ring(y1 + 0.06, 0.32), ring(y1 + 0.58, 0.32)];
  const lanSil = hull(lantern.flat().map((p) => pj(cam, p)));
  const roofRing = ring(y1 + 0.58, 0.46);
  const apex = [T.base[0], y1 + 1.0, T.base[2]];
  const roof = hull([...roofRing, apex].map((p) => pj(cam, p)));
  const whole = [sil, hull(gallery), lanSil, roof];
  knock(L, whole);
  const top = pj(cam, [T.base[0], y1, T.base[2]]);
  wash(L, [sil], pig('tower', d), { start: 3.45, dur: 0.5, seed: 801, from: [top[0], top[1]], alpha: 0.7, mottle: 2, rim: 0.1 });
  // red bands
  for (const [fa, fb] of [[0.2, 0.36], [0.56, 0.72]]) {
    const ya = y0 + T.h * fa, yb = y0 + T.h * fb;
    const band = sideBands(cam, [ring(ya, radiusAt(ya)), ring(yb, radiusAt(yb))], T.base, light, 'front');
    wash(L, band, pig('red', d), { start: 3.55 + fa * 0.2, dur: 0.35, seed: 811 + fa * 10, alpha: 0.88, mottle: 1, rim: 0.25, rimWidth: 3 });
  }
  // door and two windows facing the harbour
  const facing = (a, ya, yb, wa) => {
    const pts = [];
    for (const [aa, yy] of [[a - wa, ya], [a + wa, ya], [a + wa, yb], [a, yb + 0.12], [a - wa, yb]]) {
      const r = radiusAt(yy) + 0.01;
      pts.push(pj(cam, [T.base[0] + Math.cos(aa) * r, yy, T.base[2] + Math.sin(aa) * r]));
    }
    return pts;
  };
  const toCamA = Math.atan2(cam.eye[2] - T.base[2], cam.eye[0] - T.base[0]);
  const openings = [facing(PI / 2 + 0.25, y0, y0 + 0.62, 0.2), facing(PI / 2 + 0.1, y0 + 1.7, y0 + 2.0, 0.12), facing(PI / 2 + 0.1, y0 + 2.95, y0 + 3.2, 0.1)];
  const doorVis = Math.cos(toCamA - PI / 2) > 0.1;
  if (doorVis) wash(L, openings, pig('roofDark', d), { start: 3.7, dur: 0.2, seed: 821, alpha: 0.85, mottle: 0, rim: 0.2, rimWidth: 2 });
  wash(L, [hull(gallery)], pig('roofDark', d), { start: 3.6, dur: 0.3, seed: 831, alpha: 0.85, mottle: 1 });
  wash(L, [lanSil], mixC(pig('glass', 0), INK.glass[1], Math.max(st.lamp, 0)), { start: 3.65, dur: 0.3, seed: 841, alpha: 0.88, mottle: 1, rim: 0.15 });
  wash(L, [roof], pig('red', d), { start: 3.65, dur: 0.3, seed: 851, alpha: 0.9, mottle: 1 });
  const shade = sideBands(cam, shaft, T.base, light, 'shade');
  glaze(L, shade, { seed: 861, alpha: 0.7 });
  hatch(L, shade, { gap: 4.5, alpha: 0.3, delay: 0.05 });
  // graphite, top down
  const a0 = 1.55;
  ink(L, roof, { seed: 881, closed: true, w: 1.3, prog: inkProg(t, a0, 0.12) });
  ink(L, lanSil, { seed: 882, closed: true, w: 1.2, prog: inkProg(t, a0 + 0.08, 0.12) });
  ink(L, frontArc(cam, ring(y1 + 0.02, 0.7), T.base), { seed: 883, w: 1.2, prog: inkProg(t, a0 + 0.14, 0.12) });
  ink(L, sil, { seed: 884, closed: true, w: 1.4, prog: inkProg(t, a0 + 0.2, 0.25) });
  for (const [k, fy] of [0.2, 0.36, 0.56, 0.72].entries()) {
    const yy = y0 + T.h * fy;
    ink(L, frontArc(cam, ring(yy, radiusAt(yy)), T.base), { seed: 885 + k, w: 0.9, alpha: 0.6, prog: inkProg(t, a0 + 0.3 + k * 0.04, 0.12), second: false });
  }
  if (doorVis) for (const [k, o] of openings.entries()) ink(L, o, { seed: 890 + k, closed: true, w: 0.9, alpha: 0.7, prog: inkProg(t, PHASES.detailFrom + 0.1 * k, 0.15), second: false });
  // lantern mullions
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * TAU + 0.3;
    const nrm = [Math.cos(a), 0, Math.sin(a)];
    if (dot(nrm, norm(sub(cam.eye, T.base))) < 0.05) continue;
    const p = (y) => pj(cam, [T.base[0] + Math.cos(a) * 0.32, y, T.base[2] + Math.sin(a) * 0.32]);
    ink(L, [p(y1 + 0.06), p(y1 + 0.58)], { seed: 895 + k, w: 0.8, alpha: 0.7, prog: inkProg(t, PHASES.detailFrom + 0.2, 0.1), second: false });
  }
}

/**
 * The lamp is lit: a level beam out over the harbour, lifted back to paper after the dusk glaze so
 * it stays the lightest thing in the sky; in perspective it narrows towards the horizon.
 */
function drawLampBeam(L, cam, st) {
  if (st.lamp <= 0.02) return;
  const T = TOWER;
  const src = [T.base[0], T.base[1] + T.h + 0.32, T.base[2]];
  const az = Math.atan2(-10.6, 4.9) + 0.22 * Math.sin(st.t * 0.7);
  const dirv = [Math.cos(az), 0, Math.sin(az)];
  const side = [-dirv[2], 0, dirv[0]];
  const end = add(src, scl(dirv, 70));
  const beam = [pj(cam, add(src, scl(side, 0.25))), pj(cam, add(end, scl(side, 9))), pj(cam, add(end, scl(side, -9))), pj(cam, add(src, scl(side, -0.25)))];
  const lc = pj(cam, src), ec = pj(cam, end);
  const g = L.paint;
  const shape = tremble(densify(beam, 14), 871, L.drawing, 2, 0.8 * L.boil);
  g.save();
  g.globalCompositeOperation = 'source-over';
  g.filter = 'blur(4px)';
  const fade = g.createLinearGradient(lc[0], lc[1], ec[0], ec[1]);
  fade.addColorStop(0, `rgba(255,255,255,${st.lamp})`);
  fade.addColorStop(1, `rgba(255,255,255,${0.25 * st.lamp})`);
  g.fillStyle = fade;
  g.beginPath();
  addPath(g, shape);
  g.fill();
  g.restore();
  wash(L, [shape], [255, 232, 160], { start: 0, dur: 0.01, seed: 872, alpha: 0.4 * st.lamp, mottle: 0, rim: 0.08, rimWidth: 3 });
}

function drawPosts(L, cam, st) {
  const t = st.t;
  for (const [k, [x, z, h]] of POSTS.entries()) {
    const base = [x, 0, z], tip = [x, h, z];
    const side = scl(norm(cross(UP, sub(cam.eye, base))), 0.08);
    const quad = [pj(cam, add(base, side)), pj(cam, add(tip, side)), pj(cam, sub(tip, side)), pj(cam, sub(base, side))];
    knock(L, [quad]);
    wash(L, [quad], pig('wood', st.dusk), { start: 3.7, dur: 0.2, seed: 901 + k, alpha: 0.85, mottle: 0, rim: 0.3, rimWidth: 2 });
    ink(L, [quad[0], quad[1]], { seed: 910 + k, w: 1.1, prog: inkProg(t, 1.95 + k * 0.03, 0.1), second: false });
    ink(L, [quad[2], quad[3]], { seed: 915 + k, w: 1.1, prog: inkProg(t, 1.98 + k * 0.03, 0.1), second: false });
    const rip = [];
    for (let i = 0; i <= 12; i++) {
      const a = PI * 0.05 + (i / 12) * PI * 0.9;
      rip.push(pj(cam, [x + Math.cos(a) * 0.3, 0, z + Math.sin(a) * 0.22]));
    }
    ink(L, rip, { seed: 920 + k, w: 0.8, alpha: 0.5, prog: inkProg(t, 2.6, 0.15), second: false, skips: false });
  }
}

/** The kun: a whale-sized fish with a crest, breaching then sounding with a forked tail. */
function kunSpine(st) {
  const cruise = Math.max(0, st.t - 4.9) * KUN.speed;
  const head = add(KUN.head, scl(KUN.dir, cruise));
  const pts = [];
  for (let i = 0; i <= 36; i++) {
    const s = i / 36;
    const r = KUN.rmax * Math.max(0.12, Math.pow(Math.sin(PI * Math.min(1, s * 1.08 + 0.04)), 0.75)) * (s < 0.1 ? 0.75 + 2.5 * s : 1);
    const bump = Math.exp(-(((s - 0.36) / 0.3) ** 2));
    let y = -r - 0.35 + st.kunRise * (r + 1.3) * bump;
    y -= st.kunDive * 2.8 * Math.pow(1 - s, 1.3);
    y += st.tailLift * 3.6 * Math.pow(smoothstep(0.6, 1, s), 1.5) - st.tailLift * 0.4;
    const along = s * KUN.len * (1 - 0.18 * st.tailLift * smoothstep(0.6, 1, s));
    pts.push({ s, c: [head[0] - KUN.dir[0] * along, y, head[2] - KUN.dir[2] * along], r });
  }
  return pts;
}

function drawKun(L, cam, st, light) {
  if (st.kunRise <= 0.001) return;
  const t = st.t, d = st.dusk;
  const sp = kunSpine(st);
  const toCamOf = (p) => norm(sub(cam.eye, p));
  const frames = sp.map((q, i) => {
    const a = sp[Math.max(0, i - 1)].c, b = sp[Math.min(sp.length - 1, i + 1)].c;
    const T = norm(sub(b, a));
    const lat = norm(cross(T, UP));
    const dor = norm(cross(lat, T));
    return { ...q, T, lat, dor };
  });
  const above = (p) => [p[0], Math.max(0, p[1]), p[2]];
  const ringOf = (f) => {
    const out = [];
    for (let k = 0; k < 14; k++) {
      const a = (k / 14) * TAU;
      out.push(above(add(f.c, add(scl(f.lat, Math.cos(a) * f.r), scl(f.dor, Math.sin(a) * f.r)))));
    }
    return out.map((p) => pj(cam, p));
  };
  const up = frames.map((f) => f.c[1] + f.r > 0.03);
  const body = [];
  for (let i = 0; i < frames.length - 1; i++) if (up[i] && up[i + 1]) body.push(hull(ringOf(frames[i]).concat(ringOf(frames[i + 1]))));
  // forked tail fin, in the body's vertical plane; it only breaks the surface when the tail lifts
  const tail = frames[frames.length - 1];
  const fin = [];
  let finPts3 = [];
  if (st.tailLift > 0.05) {
    const axis = norm(add(scl(tail.T, 1 - st.tailLift * 0.8), scl(UP, st.tailLift * 1.6)));
    const side = norm(cross(tail.lat, axis));
    const lobe = 2.1 * st.tailLift + 0.4;
    finPts3 = [
      add(tail.c, scl(side, 0.3)),
      add(add(tail.c, scl(axis, lobe * 0.55)), scl(side, lobe * 0.6)),
      add(add(tail.c, scl(axis, lobe)), scl(side, lobe * 1.05)),
      add(tail.c, scl(axis, lobe * 0.5)),
      add(add(tail.c, scl(axis, lobe)), scl(side, -lobe * 1.05)),
      add(add(tail.c, scl(axis, lobe * 0.55)), scl(side, -lobe * 0.6)),
      add(tail.c, scl(side, -0.3)),
    ];
    if (finPts3.some((p) => p[1] > 0.05)) for (const p of finPts3) fin.push(pj(cam, above(p)));
  }
  // crest: a serrated row of short spines, only where the back itself is above the water
  const crestPoly = [];
  const crestTips = [];
  let crestBase = [];
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (f.s < 0.22 || f.s > 0.62) continue;
    const baseP = add(f.c, scl(f.dor, f.r * 0.97));
    if (baseP[1] < 0.08) continue;
    crestBase.push(pj(cam, baseP));
    if (i % 2 === 0) {
      const h = 0.3 + 0.45 * Math.sin(((f.s - 0.22) / 0.4) * PI);
      const tipP = add(add(baseP, scl(f.dor, h)), scl(f.T, 0.28));
      crestTips.push([pj(cam, baseP), pj(cam, tipP)]);
    }
  }
  if (crestBase.length > 2) {
    for (let i = 0; i < crestBase.length; i++) {
      crestPoly.push(crestBase[i]);
      const tip = crestTips.find((q) => q[0] === crestBase[i]);
      if (tip) crestPoly.push(tip[1]);
    }
  } else crestBase = [];
  const parts = [...body, ...(fin.length ? [fin] : []), ...(crestPoly.length > 2 ? [crestPoly] : [])];
  if (!parts.length) return;
  // foam footprint on the water first (it sits on the sea, under the body)
  const mid = frames[14];
  const age = t - 4.95;
  for (let k = 0; k < 3; k++) {
    const rr = 1.6 + age * (1.6 + k * 0.9) + k * 0.8;
    if (age < 0 || rr > 14) continue;
    const ring = [];
    for (let i = 0; i <= 40; i++) {
      const a = (i / 40) * TAU;
      ring.push(pj(cam, [mid.c[0] + Math.cos(a) * rr * 1.5, 0, mid.c[2] + Math.sin(a) * rr]));
    }
    ink(L, ring, { seed: 1001 + k, w: 0.9, alpha: 0.45 * (1 - rr / 14), second: false, skips: true });
  }
  knock(L, parts);
  wash(L, body, pig('kun', d), { start: 0, dur: 0.01, seed: 1011, alpha: 0.92, mottle: 5, rim: 0.3, rimWidth: 7 });
  if (crestPoly.length > 2) wash(L, [crestPoly], pig('fin', d), { start: 0, dur: 0.01, seed: 1012, alpha: 0.85, mottle: 1, rim: 0.3, rimWidth: 2 });
  if (fin.length) {
    wash(L, [fin], pig('kun', d), { start: 0, dur: 0.01, seed: 1013, alpha: 0.9, mottle: 2, rim: 0.3 });
    wash(L, [fin], pig('fin', d), { start: 0, dur: 0.01, seed: 1014, alpha: 0.45, mottle: 1, rim: 0.5, rimWidth: 9 });
  }
  // light catches the top of the back: a thin band of paper lifted just inside the back line
  const topF = frames.filter((f) => f.c[1] + f.r > 0.05);
  const ridge = topF.map((f) => pj(cam, above(add(f.c, scl(f.dor, f.r * 0.86)))));
  if (ridge.length > 1) lift(L, [ridge.map(([x, y]) => [x, y - 1.5]).concat(ridge.slice().reverse().map(([x, y]) => [x, y + 2.5]))], 0.35 * (1 - 0.6 * d), 1015);
  // shade: the part of each ring turned from the light
  const darkSide = (fr) => {
    const out = [];
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * TAU;
      const nv = add(scl(fr.lat, Math.cos(a)), scl(fr.dor, Math.sin(a)));
      if (dot(nv, light) < 0.05) out.push(pj(cam, above(add(fr.c, scl(nv, fr.r)))));
    }
    return out;
  };
  const shade = [];
  for (let i = 0; i < frames.length - 1; i++) {
    if (!(up[i] && up[i + 1])) continue;
    const pts = darkSide(frames[i]).concat(darkSide(frames[i + 1]));
    if (pts.length >= 3) shade.push(hull(pts));
  }
  glaze(L, shade, { seed: 1021, alpha: 0.55, delay: -10 });
  // graphite: back, waterline, eye, crest, tail, scales
  ink(L, topF.map((f) => pj(cam, above(add(f.c, scl(f.dor, f.r))))), { seed: 1031, w: 1.5 });
  const near = (f) => (dot(f.lat, toCamOf(f.c)) > 0 ? 1 : -1);
  const water = frames.filter((f) => Math.abs(f.c[1]) < f.r).map((f) => {
    const wv = Math.sqrt(Math.max(0, f.r * f.r - f.c[1] * f.c[1]));
    return pj(cam, [f.c[0] + f.lat[0] * wv * near(f), 0, f.c[2] + f.lat[2] * wv * near(f)]);
  });
  ink(L, water, { seed: 1032, w: 1.2, alpha: 0.75 });
  const foam = water.map(([x, y]) => [[x - 6, y - 2], [x + 6, y - 3], [x + 7, y + 1.5], [x - 5, y + 2]]);
  lift(L, foam, 0.75, 1033);
  if (crestPoly.length > 2) ink(L, crestPoly, { seed: 1034, w: 1.0, skips: false });
  if (fin.length) ink(L, fin, { seed: 1041, closed: true, w: 1.3 });
  const eyeF = frames[2];
  const eyeP = add(add(eyeF.c, scl(eyeF.dor, eyeF.r * 0.35)), scl(eyeF.lat, eyeF.r * 0.8 * near(eyeF)));
  if (eyeP[1] > 0.08) {
    const e = pj(cam, eyeP);
    const er = Math.max(2, (0.16 * cam.focal) / e[2]);
    const circ = [];
    for (let i = 0; i < 12; i++) circ.push([e[0] + Math.cos((i / 12) * TAU) * er, e[1] + Math.sin((i / 12) * TAU) * er]);
    wash(L, [circ], [40, 44, 56], { start: 0, dur: 0.01, seed: 1042, alpha: 0.9, mottle: 0, rim: 0 });
    ink(L, circ, { seed: 1043, closed: true, w: 1, second: false });
  }
  for (let i = 6; i < frames.length - 4; i += 2) {
    const f = frames[i];
    for (let k = 0; k < 3; k++) {
      const a = 0.35 + k * 0.38;
      const at = (da) => add(f.c, add(scl(f.lat, Math.cos(a + da) * f.r * near(f)), scl(f.dor, Math.sin(a + da) * f.r)));
      const p0 = at(-0.12), p1 = add(at(0), scl(f.T, 0.35)), p2 = at(0.12);
      if (p0[1] < 0.05 || p2[1] < 0.05) continue;
      ink(L, [pj(cam, p0), pj(cam, p1), pj(cam, p2)], { seed: 1100 + i * 3 + k, w: 0.75, alpha: 0.45, second: false, skips: false });
    }
  }
  // spray where the back broke the surface, then water streaming off the lifted tail
  const cuts = water.length > 1 ? [water[0], water[water.length - 1]] : [];
  const puffs = [];
  for (let k = 0; k < 16 && cuts.length; k++) {
    const a = t - (5.0 + (k >> 1) * 0.14);
    if (a <= 0 || a > 1.6) continue;
    const from = cuts[k & 1];
    const sgn = k & 1 ? 1 : -1;
    const s0 = cam.focal / vec3.dist(cam.eye, frames[14].c);
    const rise = (2.2 * a - 1.6 * a * a) * s0;
    const c = [from[0] + sgn * (0.3 + 1.1 * a) * s0 * (0.6 + hash1d(k, 1201)), from[1] - Math.max(0, rise)];
    const rr = (0.18 + 0.22 * a) * s0 * (0.7 + 0.5 * hash1d(k, 1202));
    const al = smoothstep(0, 0.15, a) * (1 - smoothstep(0.8, 1.6, a));
    puffs.push({ c, rr, al, k });
  }
  // water running off the raised flukes: short falling drops, not ropes
  if (st.tailLift > 0.2 && fin.length) {
    for (let k = 0; k < 7; k++) {
      const p0 = vec3.lerp(finPts3[2], finPts3[4], (k + 0.5) / 7);
      if (p0[1] < 0.3) continue;
      const a = pj(cam, p0), b = pj(cam, [p0[0], 0, p0[2]]);
      for (let j = 0; j < 2; j++) {
        const fall = (st.t * 1.3 + hash1d(k * 2 + j, 1211)) % 1;
        const y0 = lerp(a[1], b[1], fall * fall), y1d = Math.min(b[1], y0 + 12 + 18 * fall);
        lift(L, [[[a[0] - 1.2, y0], [a[0] + 1.2, y0], [a[0] + 0.8, y1d], [a[0] - 0.8, y1d]]], 0.85, 1212 + k);
      }
    }
  }
  for (const p of puffs) {
    const blob = blobAround([p.c[0], p.c[1]], p.rr, 1230 + p.k, st.drawing);
    lift(L, [blob], 0.6 * p.al, 1240 + p.k, 2);
    if (p.k % 3 === 0) {
      const curl = [];
      for (let i = 0; i <= 14; i++) {
        const a = 2.3 + p.k * 1.1 + (i / 14) * PI * 1.2;
        const rk = p.rr * (0.95 - 0.45 * (i / 14));
        curl.push([p.c[0] + Math.cos(a) * rk, p.c[1] + Math.sin(a) * rk]);
      }
      ink(L, curl, { seed: 1250 + p.k, w: 0.8, alpha: 0.5 * p.al, second: false, skips: false });
    }
  }
}

function drawBoat(L, cam, st, light) {
  const t = st.t, d = st.dusk;
  const ctr = vec3.lerp(BOAT.from, BOAT.to, st.boatDrift);
  const heave = 0.05 * Math.sin(t * 1.9);
  const fwd = BOAT.dir;
  const lat = norm(cross(UP, fwd));
  const roll = 0.04 * Math.sin(t * 1.9 + 0.8);
  const at = (s, side, h) => {
    const p = add(ctr, add(scl(fwd, s * BOAT.half), scl(lat, side)));
    return [p[0], h + heave + roll * side, p[2]];
  };
  const sheer = (s) => 0.34 + 0.24 * s * s;
  const beamAt = (s) => BOAT.beam * Math.pow(Math.max(0, 1 - s * s), 0.6);
  const sNear = dot(lat, sub(cam.eye, ctr)) > 0 ? 1 : -1;
  const S = [];
  for (let i = 0; i <= 16; i++) S.push(-1 + (i / 16) * 2);
  const gunNear = S.map((s) => pj(cam, at(s, beamAt(s) * sNear, sheer(s))));
  const gunFar = S.map((s) => pj(cam, at(s, -beamAt(s) * sNear, sheer(s))));
  const waterNear = S.map((s) => pj(cam, at(s * 0.93, beamAt(s) * 0.9 * sNear, 0)));
  const hullSide = gunNear.concat(waterNear.slice().reverse());
  const inside = gunNear.concat(gunFar.slice().reverse());
  // canopy of woven mats, an arch over the middle
  const arch = (s) => {
    const out = [];
    for (let k = 0; k <= 10; k++) {
      const a = (k / 10) * PI;
      out.push(at(s, Math.cos(a) * BOAT.beam * 0.85, 0.38 + 0.46 * Math.sin(a)));
    }
    return out;
  };
  const archA = arch(-0.3), archB = arch(0.2);
  const canopy = hull(archA.concat(archB).map((p) => pj(cam, p)));
  // the fisherman at the stern, sculling home
  const foot = pj(cam, at(-0.66, 0, 0.26));
  const k = cam.focal / foot[2];
  const row = Math.sin(t * 2.6);
  const fx = foot[0], fy = foot[1];
  const P = (x, y) => [fx + x * k, fy - y * k];
  // standing sculler, about 1.5 m: trousers, straw rain cape, head, broad bamboo hat, arms on the oar
  const legs = [P(-0.1, 0.62), P(0.1, 0.62), P(0.12, 0.02), P(-0.12, 0.02)];
  const cape = [P(-0.12, 1.06), P(0.12, 1.06), P(0.27, 0.56), P(0.12, 0.6), P(0, 0.54), P(-0.13, 0.6), P(-0.25, 0.56)];
  const headC = P(0.01, 1.15);
  const hat = [P(-0.34, 1.2), P(0.36, 1.18), P(0.02, 1.38)];
  const oarTop = P(0.46 + 0.08 * row, 0.86);
  const shoulder = P(0.1, 1.0);
  const oarEnd = pj(cam, at(-1.75, 0.15 * row, 0));
  // shadow on the water first
  const shadow = [];
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * TAU;
    shadow.push(pj(cam, add(ctr, add(scl(fwd, Math.cos(a) * BOAT.half * 1.05), scl(lat, Math.sin(a) * BOAT.beam * 1.3)))));
  }
  glaze(L, [shadow], { seed: 1301, alpha: 0.45 });
  const headPoly = [];
  for (let i = 0; i < 12; i++) headPoly.push([headC[0] + Math.cos((i / 12) * TAU) * 0.085 * k, headC[1] + Math.sin((i / 12) * TAU) * 0.1 * k]);
  const parts = [hullSide, inside, canopy, legs, cape, headPoly, hat];
  knock(L, parts);
  wash(L, [inside], pig('hullIn', d), { start: 3.6, dur: 0.3, seed: 1311, alpha: 0.85, mottle: 1 });
  wash(L, [hullSide], pig('wood', d), { start: 3.6, dur: 0.35, seed: 1312, alpha: 0.9, mottle: 2 });
  wash(L, [canopy], pig('canopy', d), { start: 3.7, dur: 0.3, seed: 1313, alpha: 0.9, mottle: 2 });
  wash(L, [legs], pig('cloth', d), { start: 3.72, dur: 0.2, seed: 1318, alpha: 0.85, mottle: 0 });
  wash(L, [cape], pig('cape', d), { start: 3.75, dur: 0.25, seed: 1314, alpha: 0.9, mottle: 1 });
  wash(L, [headPoly], [226, 178, 140], { start: 3.78, dur: 0.15, seed: 1319, alpha: 0.75, mottle: 0, rim: 0.15, rimWidth: 2 });
  wash(L, [hat], pig('hat', d), { start: 3.8, dur: 0.25, seed: 1315, alpha: 0.9, mottle: 1 });
  glaze(L, [hullSide.slice(0, 9).concat(waterNear.slice(0, 9).reverse())], { seed: 1316, alpha: 0.4 });
  // bow lantern
  const lampP = pj(cam, at(0.98, 0, 0.95));
  const lampR = Math.max(2.5, 0.09 * k);
  const lampPoly = [];
  for (let i = 0; i < 10; i++) lampPoly.push([lampP[0] + Math.cos((i / 10) * TAU) * lampR, lampP[1] + Math.sin((i / 10) * TAU) * lampR * 1.3]);
  knock(L, [lampPoly]);
  wash(L, [lampPoly], mixC(pig('red', d), INK.glass[1], st.lamp), { start: 3.85, dur: 0.2, seed: 1317, alpha: 0.9, mottle: 0, rim: 0.3, rimWidth: 2 });
  // graphite
  const b0 = 2.1;
  ink(L, hullSide, { seed: 1321, closed: true, w: 1.4, prog: inkProg(t, b0, 0.22) });
  ink(L, gunFar, { seed: 1322, w: 1.1, prog: inkProg(t, b0 + 0.12, 0.15) });
  ink(L, canopy, { seed: 1323, closed: true, w: 1.2, prog: inkProg(t, b0 + 0.18, 0.15) });
  for (let r = 0; r < 4; r++) {
    const s = lerp(-0.3, 0.2, r / 3);
    ink(L, arch(s).map((p) => pj(cam, p)).slice(sNear > 0 ? 0 : 5, sNear > 0 ? 6 : 11), { seed: 1324 + r, w: 0.7, alpha: 0.5, prog: inkProg(t, PHASES.detailFrom, 0.2), second: false });
  }
  for (let pl = 1; pl <= 2; pl++) {
    const plank = S.map((s) => pj(cam, at(s * (0.93 + 0.035 * pl), beamAt(s) * (0.9 + 0.035 * pl) * sNear, sheer(s) * (pl / 3))));
    ink(L, plank.slice(2, -2), { seed: 1330 + pl, w: 0.7, alpha: 0.45, prog: inkProg(t, PHASES.detailFrom + 0.1, 0.2), second: false });
  }
  const f0 = 2.3;
  ink(L, [oarTop, [oarEnd[0], oarEnd[1]]], { seed: 1341, w: 1.2, prog: inkProg(t, f0, 0.12) });
  ink(L, legs, { seed: 1342, closed: true, w: 1.1, prog: inkProg(t, f0, 0.1), second: false });
  ink(L, cape, { seed: 1344, closed: true, w: 1.2, prog: inkProg(t, f0 + 0.05, 0.12) });
  ink(L, headPoly, { seed: 1346, closed: true, w: 1.0, prog: inkProg(t, f0 + 0.1, 0.08), second: false });
  ink(L, [shoulder, P(0.3 + 0.04 * row, 0.9), oarTop], { seed: 1345, w: 1.5, prog: inkProg(t, f0 + 0.08, 0.08), second: false });
  ink(L, [P(-0.04, 0.98), P(0.2 + 0.04 * row, 0.8), lerpPt(oarTop, oarEnd, 0.12)], { seed: 1352, w: 1.4, prog: inkProg(t, f0 + 0.1, 0.08), second: false });
  ink(L, hat, { seed: 1347, closed: true, w: 1.2, prog: inkProg(t, f0 + 0.12, 0.1) });
  ink(L, lampPoly, { seed: 1348, closed: true, w: 0.9, prog: inkProg(t, f0 + 0.15, 0.1), second: false });
  ink(L, [pj(cam, at(0.98, 0, sheer(1))), [lampP[0], lampP[1] - lampR * 1.3]], { seed: 1349, w: 0.8, prog: inkProg(t, f0 + 0.15, 0.1), second: false });
  // straw fringe of the cape
  for (let i = 0; i < 6; i++) {
    const x = lerp(-0.18, 0.18, i / 5);
    ink(L, [P(x * 0.6, 0.95), P(x * 1.3, 0.6)], { seed: 1350 + i, w: 0.6, alpha: 0.5, prog: inkProg(t, PHASES.detailFrom + 0.15, 0.15), second: false });
  }
  // wake behind the stern
  for (let r = 0; r < 3; r++) {
    const wk = [];
    for (let i = 0; i <= 10; i++) {
      const s = -1.1 - r * 0.7 - i * 0.12;
      wk.push(pj(cam, add(ctr, add(scl(fwd, s * BOAT.half), scl(lat, (0.3 + i * 0.06) * (r % 2 ? 1 : -1))))));
    }
    ink(L, wk, { seed: 1360 + r, w: 0.8, alpha: 0.45, prog: inkProg(t, 2.6, 0.2), second: false });
  }
}

function drawGulls(L, cam, st) {
  if (st.t < 4.7) return;
  for (let b = 0; b < 5; b++) {
    const tb = st.t - 4.7 - b * 0.16;
    if (tb < 0) continue;
    const p = [-22 + tb * 3.1 + b * 1.6, 9 + b * 0.6 + Math.sin(tb * 0.8 + b) * 0.3, -26 - b * 1.4];
    const c = pj(cam, p);
    if (c[2] < 1) continue;
    const sz = (0.6 * cam.focal) / c[2];
    const flap = Math.sin(tb * 9 + b * 2.1);
    const x = c[0], y = c[1];
    ink(L, [[x - sz, y - sz * 0.25 * flap - sz * 0.12], [x - sz * 0.45, y - sz * (0.12 + 0.4 * flap)], [x, y], [x + sz * 0.45, y - sz * (0.12 + 0.4 * flap)], [x + sz, y - sz * 0.25 * flap - sz * 0.12]],
      { seed: 1401 + b, w: 1.1, alpha: 0.8 * clamp((st.t - 4.7) / 0.4, 0, 1), second: false, skips: false });
  }
}

/** Blue construction pencil: loose boxes and axes laid in before any graphite. */
function drawConstruction(g, cam, st, colour, boil) {
  const t = st.t;
  const a = st.sketchAlpha;
  const strokes = [];
  const hy = horizonY(cam);
  strokes.push({ pts: [[30, hy], [cam.W - 30, hy + 1]], t0: 0.15, dur: 0.4, w: 0.9 });
  const ridge = [];
  for (let az = -1.2; az <= 1.2; az += 0.3) ridge.push(pj(cam, [Math.sin(az) * 160, 9 + 7 * valueNoise2d(az * 2.3, 0.5, 61), -Math.cos(az) * 160]));
  strokes.push({ pts: ridge, t0: 0.3, dur: 0.35, w: 0.8 });
  strokes.push({ pts: [pj(cam, [-8.6, 0, -3.6]), pj(cam, [-0.2, 0, -1.4])], t0: 0.5, dur: 0.12, over: 14 });
  strokes.push({ pts: [pj(cam, [-6.2, 1.35, -3.4]), pj(cam, [-2.6, 1.35, -3.4])], t0: 0.58, dur: 0.1, over: 12 });
  const T = TOWER;
  const side = norm(cross(UP, sub(cam.eye, T.base)));
  for (const sg of [-1, 1]) {
    strokes.push({ pts: [pj(cam, add(T.base, scl(side, sg * T.rb))), pj(cam, add([T.base[0], T.base[1] + T.h, T.base[2]], scl(side, sg * T.rt)))], t0: 0.66 + (sg > 0 ? 0.06 : 0), dur: 0.1, over: 10 });
  }
  strokes.push({ pts: [pj(cam, T.base), pj(cam, [T.base[0], T.base[1] + T.h + 1.1, T.base[2]])], t0: 0.62, dur: 0.12, over: 8, w: 0.7 });
  strokes.push({ pts: [pj(cam, add([T.base[0], T.base[1] + T.h, T.base[2]], scl(side, -0.8))), pj(cam, add([T.base[0], T.base[1] + T.h, T.base[2]], scl(side, 0.8)))], t0: 0.82, dur: 0.08, over: 6 });
  strokes.push({ pts: [pj(cam, add([T.base[0], T.base[1] + T.h + 0.6, T.base[2]], scl(side, -0.5))), pj(cam, [T.base[0], T.base[1] + T.h + 1.0, T.base[2]]), pj(cam, add([T.base[0], T.base[1] + T.h + 0.6, T.base[2]], scl(side, 0.5)))], t0: 0.9, dur: 0.1 });
  const ctr = vec3.lerp(BOAT.from, BOAT.to, st.boatDrift);
  const bow = add(ctr, scl(BOAT.dir, BOAT.half)), stern = add(ctr, scl(BOAT.dir, -BOAT.half));
  strokes.push({ pts: [pj(cam, [bow[0], 0.58, bow[2]]), pj(cam, [ctr[0], 0.34, ctr[2]]), pj(cam, [stern[0], 0.58, stern[2]])], t0: 1.15, dur: 0.12, over: 10 });
  strokes.push({ pts: [pj(cam, [bow[0], 0, bow[2]]), pj(cam, [stern[0], 0, stern[2]])], t0: 1.22, dur: 0.1, over: 12 });
  const figBase = add(ctr, scl(BOAT.dir, -0.66 * BOAT.half));
  strokes.push({ pts: [pj(cam, [figBase[0], 0.26, figBase[2]]), pj(cam, [figBase[0], 1.4, figBase[2]])], t0: 1.32, dur: 0.08, over: 6 });
  for (const isl of ISLANDS) strokes.push({ pts: [pj(cam, [isl.c[0] - isl.r[0], 0, isl.c[2]]), pj(cam, [isl.c[0], isl.r[1], isl.c[2]]), pj(cam, [isl.c[0] + isl.r[0], 0, isl.c[2]])], t0: 1.4 + (isl.seed - 21) * 0.06, dur: 0.12 });
  for (const [k, [x, z, h]] of POSTS.entries()) strokes.push({ pts: [pj(cam, [x, 0, z]), pj(cam, [x, h, z])], t0: 1.55 + k * 0.03, dur: 0.06, over: 4 });
  for (const [k, s] of strokes.entries()) {
    const prog = easeOutQuad(span(s.t0, s.t0 + s.dur, t));
    pencil(g, s.pts, { color: colour, alpha: 0.75 * a, w: s.w ?? 1.1, seed: 1500 + k, drawing: st.drawing, amp: boil, prog, over: s.over ?? 0, mode: 'multiply', skips: false });
  }
}

// ---------------------------------------------------------------- the card object
function makeCanvas(host, w, h) {
  const doc = host?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  return null;
}

export function create(ctx, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const paperRgb = parseHexColor(params.paperTint, [245, 240, 228]);
  const graphite = parseHexColor(params.graphiteTint, [67, 61, 56]);
  let state = null;
  let sheet = null;
  let layers = null;

  const sheetFor = (w, h) => {
    if (!sheet || sheet.w !== w || sheet.h !== h) sheet = buildSheet(w, h, paperRgb, params.paperTooth);
    return sheet;
  };

  function renderCanvas(c2d, size, given) {
    const st = given && given.cardId === CARD_ID ? given : state;
    if (!st) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before renderCanvas()`);
    const [W, H] = size;
    const sh = sheetFor(W, H);
    if (!layers || layers.w !== W || layers.h !== H) {
      const pc = makeCanvas(c2d, W, H), lc = makeCanvas(c2d, W, H);
      if (!pc || !lc) throw new Error(`${CARD_ID}: no offscreen canvas available`);
      layers = { w: W, h: H, pc, lc, paint: pc.getContext('2d', { willReadFrequently: true }), line: lc.getContext('2d', { willReadFrequently: true }) };
    }
    const L = {
      paint: layers.paint, line: layers.line, t: st.t, drawing: st.drawing, dusk: st.dusk,
      boil: params.boilAmp, graphite,
    };
    for (const g of [L.paint, L.line]) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = 1;
      g.filter = 'none';
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, W, H);
    }
    const cam = makeCamera(st, W, H);
    const light = lightDir(st);

    drawSkyAndSea(L, cam, st);
    drawIslands(L, cam, st, light);
    const near = [
      { d: vec3.dist(cam.eye, TOWER.base), draw: () => drawHeadland(L, cam, st, light) },
      { d: vec3.dist(cam.eye, [0.4, 0, -0.2]), draw: () => drawPosts(L, cam, st) },
      { d: vec3.dist(cam.eye, add(KUN.head, scl(KUN.dir, -5))), draw: () => drawKun(L, cam, st, light) },
      { d: vec3.dist(cam.eye, vec3.lerp(BOAT.from, BOAT.to, st.boatDrift)), draw: () => drawBoat(L, cam, st, light) },
    ].sort((a, b) => b.d - a.d);
    for (const o of near) o.draw();
    drawGulls(L, cam, st);
    // golden hour: everything the low sun touches warms up
    if (st.dusk > 0.01) {
      const s = skyPoint(cam, 0.62, 0.075);
      const g = L.paint;
      g.save();
      g.globalCompositeOperation = 'multiply';
      const gr = g.createRadialGradient(s[0], s[1], 0, s[0], s[1], W * 1.1);
      gr.addColorStop(0, css(pig('warm', 1), 0.55 * st.dusk));
      gr.addColorStop(1, css(pig('warm', 1), 0.18 * st.dusk));
      g.fillStyle = gr;
      g.fillRect(0, 0, W, H);
      g.restore();
    }
    drawLampBeam(L, cam, st);
    // title, set in graphite on the drawing so it catches the paper tooth like every other line
    drawTitle(L, st, W);

    // one pass: paper x watercolour x graphite
    const pd = L.paint.getImageData(0, 0, W, H).data;
    const ld = L.line.getImageData(0, 0, W, H).data;
    const out = c2d.createImageData(W, H);
    const od = out.data;
    const tAmt = params.paperTooth;
    for (let i = 0, n = W * H; i < n; i++) {
      const q = i * 4;
      const tooth = sh.tooth[i];
      const m = Math.min(1, sh.paintMask[i] * sh.pool[i] * (1 + tAmt * 1.6 * (0.5 - tooth)));
      const lm = sh.lineMask[i] * (0.5 + 0.5 * smoothstep(0.2, 0.75, tooth + 0.25));
      const dither = hash2d(i, st.drawing, 97) - 0.5;
      for (let c = 0; c < 3; c++) {
        const paint = 1 - (1 - pd[q + c] / 255) * m;
        const lead = 1 - (1 - ld[q + c] / 255) * lm;
        od[q + c] = sh.paper[i * 3 + c] * Math.max(0, paint) * lead + dither;
      }
      od[q + 3] = 255;
    }
    c2d.putImageData(out, 0, 0);
    drawConstruction(c2d, cam, st, INK.bluePencil[0], params.boilAmp);
    drawSheetNumber(c2d, st, W, H, graphite);
  }

  // title block in the top-right sky, written character by character
  function drawTitle(L, st, W) {
    const g = L.line;
    if (st.titleChars.every((a) => a <= 0)) return;
    g.save();
    g.globalCompositeOperation = 'darken';
    g.textBaseline = 'alphabetic';
    g.font = FONTS.title;
    const chars = [...TEXTS.title];
    const widths = chars.map((ch) => g.measureText(ch).width + 6);
    const right = W - 118;
    const x0 = right - widths.reduce((a, b) => a + b, 0);
    const y = 150;
    let x = x0;
    chars.forEach((ch, i) => {
      const a = st.titleChars[i];
      if (a > 0) {
        g.fillStyle = css(graphite, 0.92 * a);
        g.fillText(ch, x + sn(st.drawing * 1.3 + i, 1601) * 0.7, y + sn(st.drawing * 2.1 + i * 3, 1602) * 0.7);
      }
      x += widths[i];
    });
    g.restore();
    ink(L, [[x0 - 4, y + 16], [lerp(x0, right, 0.55), y + 14], [right + 8, y + 17]], { seed: 1611, w: 1.2, prog: st.underline, second: false });
    if (st.subtitle > 0) {
      g.save();
      g.globalCompositeOperation = 'darken';
      g.font = FONTS.subtitle;
      g.textAlign = 'right';
      if ('letterSpacing' in g) g.letterSpacing = '6px';
      g.fillStyle = css(graphite, 0.85 * st.subtitle);
      g.fillText(TEXTS.subtitle, right + 4, y + 48);
      g.restore();
    }
  }

  // the animator's sheet number, pencilled in the margin of every drawing
  function drawSheetNumber(g, st, W, H, colour) {
    g.save();
    g.globalCompositeOperation = 'multiply';
    g.translate(W - 58, H - 22);
    g.rotate(-0.04 + sn(st.drawing, 1701) * 0.01);
    g.font = FONTS.sheetNo;
    g.textAlign = 'right';
    g.fillStyle = css(colour, 0.7);
    g.fillText(String(st.drawing + 1).padStart(3, '0'), 0, 0);
    g.restore();
  }

  /** Any footage, re-drawn: per-drawing wobble, graphite on edges, transparent wash, paper tooth and border. */
  function process(rgba, size) {
    if (!state) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const sh = sheetFor(w, h);
    const d = state.drawing;
    const amp = params.boilAmp * Math.max(1, w / 640) * 1.5;
    const out = new Uint8ClampedArray(rgba.length);
    const lum = new Float32Array(w * h);
    const src = new Int32Array(w * h);
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const ox = (valueNoise2d(x * 0.045 + d * 7.31, y * 0.045, 61) - 0.5) * 2 * amp;
        const oy = (valueNoise2d(x * 0.045, y * 0.045 + d * 5.17, 62) - 0.5) * 2 * amp;
        const sx = clamp(Math.round(x + ox), 0, w - 1), sy = clamp(Math.round(y + oy), 0, h - 1);
        const j = sy * w + sx;
        src[i] = j;
        lum[i] = (0.2126 * rgba[j * 4] + 0.7152 * rgba[j * 4 + 1] + 0.0722 * rgba[j * 4 + 2]) / 255;
      }
    }
    const tAmt = params.paperTooth;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const j = src[i] * 4;
        const e = Math.abs(lum[i] - lum[y * w + Math.min(w - 1, x + 1)]) + Math.abs(lum[i] - lum[Math.min(h - 1, y + 1) * w + x]);
        const skip = valueNoise2d(x * 0.09 + d * 3.7, y * 0.09, 63) < 0.28 ? 0.35 : 1;
        const line = smoothstep(0.05, 0.18, e) * skip * sh.lineMask[i] * (0.55 + 0.45 * sh.tooth[i]) * 0.85;
        // transparent wash: paper always shows through, so even black footage stays a dark glaze
        const m = Math.min(0.8, sh.paintMask[i] * 0.85 * (1 + tAmt * 1.6 * (0.5 - sh.tooth[i])));
        for (let c = 0; c < 3; c++) {
          const paint = 1 - (1 - rgba[j + c] / 255) * m;
          const lead = 1 - (1 - graphite[c] / 255) * line;
          out[i * 4 + c] = sh.paper[i * 3 + c] * Math.max(0, paint) * lead;
        }
        out[i * 4 + 3] = rgba[i * 4 + 3];
      }
    }
    return out;
  }

  return {
    apply(frame, dt = 0) {
      state = evaluate(ctx, params, frame, dt).styleState;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas,
      process,
    },
    dispose() {
      sheet = null;
      layers = null;
      state = null;
    },
  };
}

export { DURATION_SEC };
