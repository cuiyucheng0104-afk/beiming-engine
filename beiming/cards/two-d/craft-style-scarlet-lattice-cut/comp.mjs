// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 papercut-red 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/papercut-red/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/scarlet-lattice-cut comp implementation:
// 10 s pure-code red lattice-cut film "北冥 · 灯花引鲲" plus a pure-JS cut-paper filter for arbitrary RGBA.
// Every visible thing is a flat sheet of paper: shapes are hand-cut polylines, detail is only what was cut away,
// each sheet carries fibre grain, a one-pixel cut face and a tight shadow on the sheet below.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { mixRgb, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import {
  CARD_ID, CUT_PLAN, DESIGN_H, DESIGN_W, evaluate, KUN_ARC, LANTERN, PARAMS_SPEC, SHEET, TL, wedgeAngle, wedgePoint,
} from './evaluate.mjs';

/** Every glyph that reaches the screen, by font. The title is the only text and it is cut, not printed. */
export const SCREEN_TEXT = Object.freeze({ brush: Object.freeze(['北冥']) });
export const RICE_PAPER = '#efe3c6';
export const BANNER_RED_SHIFT = 0.8;
const KUN_LEN = 450;
const PERSPECTIVE_D = 1500;

// ---------------------------------------------------------------- colour

function rgbStr(c, a = 1) {
  return a >= 1 ? `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})` : `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
}
const scaleRgb = (c, s) => [clamp(c[0] * s, 0, 255), clamp(c[1] * s, 0, 255), clamp(c[2] * s, 0, 255)];

/** Paper tones one step apart: depth and role shift the same dyed sheet, never a gradient. */
export function paperTones(params) {
  const red = parseHexColor(params.heroRed);
  const night = parseHexColor(params.nightPaper);
  return {
    red,
    redNear: mixRgb(red, [255, 112, 84], 0.22),
    redFar: scaleRgb(red, 0.72),
    redDeep: scaleRgb(red, 0.86),
    redBack: mixRgb(red, [255, 236, 220], 0.16),
    banner: scaleRgb(red, BANNER_RED_SHIFT),
    glowRed: mixRgb(red, [255, 64, 40], 0.32),
    sky: scaleRgb(night, 0.55),
    far: mixRgb(night, [120, 140, 205], 0.12),
    mid: night,
    tower: mixRgb(night, [150, 165, 225], 0.24),
    near: mixRgb(night, [150, 168, 230], 0.3),
    gold: parseHexColor(params.goldFoil),
    rice: parseHexColor(RICE_PAPER),
    star: [244, 230, 196],
    steel: [70, 74, 86],
  };
}

// ---------------------------------------------------------------- polyline cutting vocabulary (pure)

function circlePts(cx, cy, r, n = 24) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return out;
}

/** Crescent: two arcs sharing both tips, bulging toward (dx, dy); s1 outer sagitta, s2 inner. */
export function crescentPts(cx, cy, rho, dx, dy, s1, s2, n = 12) {
  const px = -dy, py = dx;
  const outer = [], inner = [];
  for (let i = 0; i <= n; i++) {
    const t = -1 + (2 * i) / n;
    const bx = cx + px * rho * t, by = cy + py * rho * t;
    const b = 1 - t * t;
    outer.push([bx + dx * s1 * b, by + dy * s1 * b]);
    inner.push([bx + dx * s2 * b, by + dy * s2 * b]);
  }
  return outer.concat(inner.reverse().slice(1, -1));
}

/** Tapered slit (a leaf-shaped cut), pointed at both ends, widest a third of the way in. */
export function slitPts(x0, y0, x1, y1, w, n = 10) {
  const dx = x1 - x0, dy = y1 - y0;
  const L = Math.hypot(dx, dy) || 1;
  const nx = -dy / L, ny = dx / L;
  const a = [], b = [];
  for (let i = 0; i <= n; i++) {
    const s = i / n;
    const prof = Math.sin(Math.PI * Math.pow(s, 0.72)) * w * 0.5;
    const x = x0 + dx * s, y = y0 + dy * s;
    a.push([x + nx * prof, y + ny * prof]);
    b.push([x - nx * prof, y - ny * prof]);
  }
  return a.concat(b.reverse().slice(1, -1));
}

/** Spiral strip cut (a swirl), never closed so the paper inside stays attached. */
export function swirlPts(cx, cy, rho, turns, w, rot = 0, n = 40) {
  const a = [], b = [];
  for (let i = 0; i <= n; i++) {
    const s = i / n;
    const ang = rot + s * turns * TAU;
    const r = rho * (0.18 + 0.82 * s);
    const ww = w * (0.35 + 0.65 * Math.sin(Math.PI * Math.min(1, s * 1.15)));
    a.push([cx + Math.cos(ang) * (r + ww * 0.5), cy + Math.sin(ang) * (r + ww * 0.5)]);
    b.push([cx + Math.cos(ang) * (r - ww * 0.5), cy + Math.sin(ang) * (r - ww * 0.5)]);
  }
  return a.concat(b.reverse());
}

/** Four-point star cut. */
function starPts(cx, cy, r) {
  const out = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU - Math.PI / 2;
    const rr = i % 2 === 0 ? r : r * 0.22;
    out.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
  }
  return out;
}

/** Row of triangular teeth between two parallel curves: f(s) → base point, normal; returns one polygon per tooth. */
function toothRow(count, at, depth, flip = false) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const s0 = i / count, s1 = (i + 1) / count, sm = (s0 + s1) / 2;
    const [a0] = at(s0), [a1] = at(s1);
    const [m, nrm] = at(sm);
    const d = flip ? -depth : depth;
    out.push([a0, a1, [m[0] + nrm[0] * d, m[1] + nrm[1] * d]]);
  }
  return out;
}

/** Hand-cut wobble: subdivide long edges, then push every vertex along its normal by a slow, seeded wave. */
export function wobblePoly(pts, amp, seed, step) {
  if (amp <= 0 || pts.length < 3) return pts.map((p) => [p[0], p[1]]);
  const dense = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(L / step));
    for (let j = 0; j < n; j++) dense.push([a[0] + ((b[0] - a[0]) * j) / n, a[1] + ((b[1] - a[1]) * j) / n]);
  }
  const out = [];
  let s = 0;
  for (let i = 0; i < dense.length; i++) {
    const p = dense[i], prev = dense[(i - 1 + dense.length) % dense.length], next = dense[(i + 1) % dense.length];
    const tx = next[0] - prev[0], ty = next[1] - prev[1];
    const tl = Math.hypot(tx, ty) || 1;
    if (i > 0) s += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
    const u = s / (step * 7);
    const i0 = Math.floor(u);
    const fr = u - i0;
    const v0 = hash1d(i0, seed), v1 = hash1d(i0 + 1, seed);
    const v = (v0 + (v1 - v0) * fr * fr * (3 - 2 * fr) - 0.5) * 2;
    out.push([p[0] - (ty / tl) * v * amp, p[1] + (tx / tl) * v * amp]);
  }
  return out;
}

/** Inset a closed polygon by d along averaged vertex normals (for the inner slit that doubles every outline). */
export function insetPoly(pts, d) {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const sgn = area > 0 ? 1 : -1;
  return pts.map((p, i) => {
    const a = pts[(i - 1 + pts.length) % pts.length], b = pts[(i + 1) % pts.length];
    const tx = b[0] - a[0], ty = b[1] - a[1];
    const tl = Math.hypot(tx, ty) || 1;
    return [p[0] - (ty / tl) * d * sgn, p[1] + (tx / tl) * d * sgn];
  });
}

function polyCentroid(pts) {
  let x = 0, y = 0;
  for (const p of pts) { x += p[0]; y += p[1]; }
  return [x / pts.length, y / pts.length];
}

// ---------------------------------------------------------------- the wedge pattern (unit = sheet half side)

/** Ray from the centre at wedge angle φ meets the square sheet edge (half side 1). */
function squareHit(phi) {
  const s = Math.sin(phi), c = -Math.cos(phi);
  const t = 1 / Math.max(Math.abs(s), Math.abs(c));
  return [s * t, c * t];
}

/** The square sheet cut down to the sector [φa, φb]: centre, edge hit, any corners in between, edge hit. */
export function sectorOfSquare(phiA, phiB) {
  if (phiB - phiA >= TAU - 1e-9) return [[1, -1], [1, 1], [-1, 1], [-1, -1]];
  const pts = [[0, 0], squareHit(phiA)];
  for (const cp of [Math.PI / 4, (3 * Math.PI) / 4, (5 * Math.PI) / 4, (7 * Math.PI) / 4, (9 * Math.PI) / 4]) {
    if (cp > phiA + 1e-9 && cp < phiB - 1e-9) pts.push(squareHit(cp));
  }
  pts.push(squareHit(phiB));
  return pts;
}

/** Scalloped, finely serrated outer edge radius; even about both fold lines so the opened rim is seamless. */
export function edgeRadius(q) {
  const tri = 1 - Math.abs(2 * (((q * 27) % 1 + 1) % 1) - 1);
  return 0.95 + 0.032 * Math.abs(Math.sin(3 * Math.PI * q)) + 0.009 * tri;
}

/**
 * One wedge of the rosette, cut group by cut group, in the order the scissors visit them (CUT_PLAN).
 * Each group: cut (holes), refill (paper laid back inside a band that was cut away), refillCut (holes in that paper),
 * slit (thin stroked cut). The middle band is cut "positive": the band goes, the kun and its pearl stay.
 */
export function buildWedgeGroups(alpha, wob = 1, seed = 31) {
  const P = (r, q) => wedgePoint(r, q, alpha);
  const W = (pts, s) => wobblePoly(pts, 0.0034 * wob, seed + s, 0.02);
  const arcPoly = (r0, r1, q0, q1, n = 24) => {
    const out = [];
    for (let i = 0; i <= n; i++) out.push(P(r0, q0 + ((q1 - q0) * i) / n));
    for (let i = n; i >= 0; i--) out.push(P(r1, q0 + ((q1 - q0) * i) / n));
    return out;
  };
  const tangentAt = (r, q) => {
    const phi = q * alpha;
    return [Math.cos(phi), Math.sin(phi)];
  };
  const radialAt = (q) => {
    const phi = q * alpha;
    return [Math.sin(phi), -Math.cos(phi)];
  };
  const unitScale = alpha / (Math.PI / 4);
  const groups = [];
  const g = (o) => groups.push({ cut: [], refill: [], refillCut: [], slit: [], ...o });

  // 0 · heart petal on the bisector (eight petals once opened)
  const petal = [];
  for (let i = 0; i <= 12; i++) {
    const s = i / 12;
    petal.push(P(0.035 + 0.12 * s, 0.5 + 0.34 * Math.sin(Math.PI * Math.pow(s, 0.7))));
  }
  for (let i = 12; i >= 0; i--) {
    const s = i / 12;
    petal.push(P(0.035 + 0.12 * s, 0.5 - 0.34 * Math.sin(Math.PI * Math.pow(s, 0.7))));
  }
  g({ cut: [W(petal, 1)] });

  // 1 · dots on both fold lines (half dots while folded, whole dots once opened)
  g({ cut: [circlePts(...P(0.19, 0), 0.022, 18), circlePts(...P(0.19, 1), 0.022, 18)] });

  // 2 · inner sawtooth ring
  g({ cut: toothRow(4, (s) => [P(0.212, s), radialAt(s)], 0.04).map((t, i) => W(t, 20 + i)) });

  // 3 · wave crescents, row A (opening outward)
  const rowA = [];
  for (const q of [1 / 6, 0.5, 5 / 6]) {
    const [cx, cy] = P(0.3, q);
    const d = radialAt(q);
    rowA.push(W(crescentPts(cx, cy, 0.034 * Math.min(1.25, unitScale), d[0], d[1], 0.03, 0.012), 40 + q * 10));
  }
  g({ cut: rowA });

  // 4 · wave crescents, row B (opening inward, the two on the fold lines are split by the fold)
  const rowB = [];
  for (const q of [0, 1 / 3, 2 / 3, 1]) {
    const [cx, cy] = P(0.4, q);
    const d = radialAt(q);
    rowB.push(crescentPts(cx, cy, 0.04 * Math.min(1.25, unitScale), -d[0], -d[1], 0.03, 0.013));
  }
  g({ cut: rowB });

  // 5 · the kun band: cut the whole band away, lay the kun, its pearl and the edge teeth back
  const rc = 0.61;
  const qOf = (s) => lerp(0.06, 1.0, s);
  const hh = (s) => {
    if (s < 0.12) return 0.075 * Math.sqrt(Math.max(0, 1 - ((0.12 - s) / 0.12) ** 2));
    if (s < 0.62) return 0.075 - 0.04 * ((s - 0.12) / 0.5) ** 1.6;
    if (s < 0.78) return 0.035 - 0.01 * ((s - 0.62) / 0.16);
    return 0.025 + 0.078 * ((s - 0.78) / 0.22) ** 1.3;
  };
  const kunTop = [], kunBot = [];
  for (let i = 0; i <= 44; i++) {
    const s = i / 44;
    kunTop.push(P(rc + hh(s) + 0.008 * s, qOf(s)));
    kunBot.push(P(rc - hh(s) + 0.004 * s, qOf(s)));
  }
  const kunBody = W(kunTop.concat(kunBot.reverse()), 60);
  const dorsal = W([P(rc + hh(0.22), qOf(0.22)), P(0.752, qOf(0.29)), P(0.728, qOf(0.33)), P(0.752, qOf(0.37)), P(0.726, qOf(0.41)), P(0.748, qOf(0.45)), P(rc + hh(0.52), qOf(0.52))], 61);
  const belly = W([P(rc - hh(0.3), qOf(0.3)), P(0.472, qOf(0.37)), P(0.49, qOf(0.4)), P(rc - hh(0.46), qOf(0.46))], 62);
  const pearl = circlePts(...P(rc, 0), 0.056, 26);
  const teeth = toothRow(7, (s) => [P(0.742, s), radialAt(s)], 0.036, true);
  g({
    cut: [arcPoly(0.48, 0.742, -0.02, 1.02, 40)],
    refill: [kunBody, dorsal, belly, pearl, ...teeth],
  });

  // 6 · the kun's own cuts: eye lids and pupil, gill, scales, fin rays, pearl highlight, inner outline slit
  const kunCuts = [];
  const eyeC = P(rc + 0.016, qOf(0.075));
  const tEye = tangentAt(rc, qOf(0.075));
  const rEye = radialAt(qOf(0.075));
  kunCuts.push(circlePts(eyeC[0], eyeC[1], 0.0105, 14));
  kunCuts.push(crescentPts(eyeC[0] + rEye[0] * 0.006, eyeC[1] + rEye[1] * 0.006, 0.022, rEye[0], rEye[1], 0.016, 0.006));
  const gill = P(rc, qOf(0.17));
  kunCuts.push(crescentPts(gill[0], gill[1], 0.05, tEye[0], tEye[1], 0.02, 0.009));
  for (let s = 0.27; s < 0.6; s += 0.065) {
    for (const dr of [-0.022, 0.022]) {
      const c = P(rc + dr + 0.004 * s, qOf(s + (dr > 0 ? 0.03 : 0)));
      const tg = tangentAt(rc, qOf(s));
      kunCuts.push(crescentPts(c[0], c[1], 0.019, tg[0], tg[1], 0.014, 0.005));
    }
  }
  for (const side of [-1, 1]) {
    const a = P(rc + side * 0.03, qOf(0.84)), b = P(rc + side * 0.078, qOf(0.98));
    kunCuts.push(slitPts(a[0], a[1], b[0], b[1], 0.014));
  }
  const pearlHi = P(rc + 0.018, 0.035);
  kunCuts.push(crescentPts(pearlHi[0], pearlHi[1], 0.022, ...radialAt(0.03), 0.012, 0.004));
  g({ refillCut: kunCuts, slit: [insetPoly(kunTop.concat([...kunBot].reverse()).slice(1, -1), 0.012)] });

  // 7 · outer swirl
  const sw = P(0.835, 0.5);
  g({ cut: [swirlPts(sw[0], sw[1], 0.05, 1.55, 0.017, 0.5 * alpha - Math.PI / 2)] });

  // 8 · leaf slits either side of the swirl
  const leaves = [];
  for (const q of [0.2, 0.8]) {
    const a = P(0.775, q), b = P(0.895, q);
    leaves.push(slitPts(a[0], a[1], b[0], b[1], 0.03));
  }
  g({ cut: leaves });

  // 9 · crescents split by the fold lines
  const halfC = [];
  for (const q of [0, 1]) {
    const [cx, cy] = P(0.82, q);
    const d = radialAt(q);
    halfC.push(crescentPts(cx, cy, 0.05, d[0], d[1], 0.035, 0.014));
  }
  g({ cut: halfC });

  // 10 · outer sawtooth ring
  g({ cut: toothRow(6, (s) => [P(0.893, s), radialAt(s)], 0.032).map((t, i) => W(t, 120 + i)) });

  // 11 · the scalloped edge: everything outside it falls away as one offcut
  const edge = [];
  for (let i = 0; i <= 90; i++) {
    const q = i / 90;
    edge.push(P(edgeRadius(q), q));
  }
  const sheet = sectorOfSquare(0, alpha).slice(1);
  const wide = [];
  for (let i = 0; i <= 30; i++) wide.push(P(2.2, -0.08 + (1.16 * i) / 30));
  const edgeWide = [];
  for (let i = 0; i <= 100; i++) {
    const q = -0.08 + (1.16 * i) / 100;
    edgeWide.push(P(edgeRadius(q), q));
  }
  g({ cut: [wide.concat(edgeWide.reverse())], offcut: true, piece: sheet.concat(edge.slice().reverse()), cutBase: [[0, 0], ...edgeWide.slice().reverse()] });

  return groups;
}

/** Group-wise centroid (cut holes, or refilled paper when a band is cut "positive"). */
export function groupCentroid(group) {
  const polys = group.refill.length ? group.refill.slice(0, 1) : group.cut.length ? group.cut : group.refillCut;
  const cs = polys.map(polyCentroid);
  return polyCentroid(cs);
}

/**
 * The 2^depth placements of one wedge in the opened rosette: copy i covers sector [iα, (i+1)α];
 * even copies are rotations, odd copies are mirrored across a fold line, so the set is the dihedral group of the folds.
 */
export function foldCopies(depth) {
  const alpha = wedgeAngle(depth);
  const n = 2 ** depth;
  const out = [];
  for (let i = 0; i < n; i++) {
    const mirror = i % 2 === 1;
    const rot = (mirror ? i + 1 : i) * alpha;
    const c = Math.cos(rot), s = Math.sin(rot);
    // canvas convention: rotate(rot) then optional scale(-1, 1)
    const m = mirror ? [-c, -s, -s, c] : [c, s, -s, c];
    out.push({ i, rot, mirror, m });
  }
  return out;
}

// ---------------------------------------------------------------- the kun (jointed cut-out, unit = body length)

export function buildKun(seed = 77) {
  const W = (pts, s) => wobblePoly(pts, 0.0022, seed + s, 0.018);
  const half = (t) => (t < 0.62 ? lerp(0.045, 0.165, Math.sin((Math.PI / 2) * (t / 0.62))) : 0.165 * Math.sqrt(Math.max(0, 1 - ((t - 0.62) / 0.38) ** 2)));
  const top = [], bot = [];
  for (let i = 0; i <= 46; i++) {
    const t = i / 46;
    const x = -0.42 + 0.92 * t;
    const lift = 0.02 * t * t * t;
    top.push([x, -half(t) * 0.94 + lift]);
    bot.push([x, half(t) * 1.06 + lift]);
  }
  const bodyRaw = top.concat(bot.reverse().slice(1, -1));
  const body = W(bodyRaw, 1);
  const bodyHoles = [];
  bodyHoles.push(slitPts(0.49, 0.045, 0.4, 0.056, 0.014));
  bodyHoles.push(crescentPts(0.21, 0.0, 0.105, -1, 0, 0.036, 0.022));
  bodyHoles.push(crescentPts(0.17, 0.0, 0.085, -1, 0, 0.034, 0.02));
  for (let x = -0.27; x < 0.12; x += 0.075) {
    const t = (x + 0.42) / 0.92;
    const lim = half(t) - 0.06;
    for (let yy = -0.105; yy <= 0.105; yy += 0.07) {
      const y = yy + ((Math.round((x + 0.27) / 0.075) % 2) ? 0.035 : 0);
      if (Math.abs(y) < lim) bodyHoles.push(crescentPts(x, y, 0.034, -1, 0, 0.028, 0.011));
    }
  }
  const ridge = (t) => {
    const x = -0.42 + 0.92 * t;
    return [[x, -half(t) * 0.94 + 0.02 * t * t * t + 0.036], [0, -1]];
  };
  for (let i = 0; i < 16; i++) {
    const t0 = 0.12 + (0.5 * i) / 16, t1 = 0.12 + (0.5 * (i + 1)) / 16;
    const [a0] = ridge(t0), [a1] = ridge(t1), [m] = ridge((t0 + t1) / 2);
    bodyHoles.push([a0, a1, [m[0], m[1] - 0.022]]);
  }
  for (let x = -0.24; x < 0.3; x += 0.06) {
    const t = (x + 0.42) / 0.92;
    bodyHoles.push(crescentPts(x, half(t) * 1.06 - 0.04, 0.02, 0, 1, 0.014, 0.005));
  }
  bodyHoles.push(swirlPts(0.155, 0.085, 0.026, 1.3, 0.008, 0.4));
  const eyeOpen = [
    circlePts(0.335, -0.035, 0.016, 16),
    crescentPts(0.335, -0.058, 0.04, 0, -1, 0.024, 0.008),
    crescentPts(0.335, -0.012, 0.034, 0, 1, 0.014, 0.005),
  ];
  const eyeShut = [crescentPts(0.335, -0.03, 0.038, 0, 1, 0.024, 0.009)];

  const tail = W([[-0.37, -0.05], [-0.46, -0.1], [-0.56, -0.19], [-0.65, -0.225], [-0.61, -0.13], [-0.565, -0.035],
    [-0.565, 0.035], [-0.61, 0.13], [-0.65, 0.225], [-0.56, 0.19], [-0.46, 0.1], [-0.37, 0.05]], 2);
  const tailHoles = [
    slitPts(-0.44, -0.045, -0.59, -0.17, 0.022), slitPts(-0.45, -0.015, -0.58, -0.07, 0.016),
    slitPts(-0.44, 0.045, -0.59, 0.17, 0.022), slitPts(-0.45, 0.015, -0.58, 0.07, 0.016),
    swirlPts(-0.405, 0, 0.022, 1.2, 0.007, 1.2),
  ];
  const dorsal = W([[0.13, -0.14], [0.06, -0.25], [0.0, -0.268], [-0.035, -0.235], [-0.075, -0.262], [-0.11, -0.226], [-0.15, -0.245], [-0.175, -0.13]], 3);
  const dorsalHoles = [slitPts(0.04, -0.165, -0.01, -0.24, 0.018), slitPts(-0.06, -0.16, -0.1, -0.225, 0.018)];
  const fin = W([[0.19, 0.06], [0.11, 0.13], [0.03, 0.215], [-0.025, 0.205], [0.04, 0.12], [0.14, 0.065]], 4);
  const finHoles = [slitPts(0.15, 0.085, 0.03, 0.19, 0.016)];

  return {
    pieces: [
      { name: 'finFar', poly: fin, holes: finHoles, pivot: [0.17, 0.07], offset: [0.07, -0.035], tone: 'redFar', joint: 'finFar' },
      { name: 'tail', poly: tail, holes: tailHoles, pivot: [-0.39, 0], offset: [0, 0], tone: 'redDeep', joint: 'tail', inset: 0.012 },
      { name: 'dorsal', poly: dorsal, holes: dorsalHoles, pivot: [0.0, -0.14], offset: [0, 0], tone: 'redDeep', joint: 'dorsal' },
      { name: 'body', poly: body, holes: bodyHoles, pivot: [0, 0], offset: [0, 0], tone: 'red', joint: null, inset: 0.016 },
      { name: 'finNear', poly: fin, holes: finHoles, pivot: [0.17, 0.07], offset: [0, 0], tone: 'redNear', joint: 'finNear' },
    ],
    eyeOpen,
    eyeShut,
  };
}

// ---------------------------------------------------------------- the harbour (design px)

function buildHarbour(wob, seed = 211) {
  const W = (pts, s, step = 12) => wobblePoly(pts, 0.9 * wob, seed + s, step);
  const stars = [];
  for (let i = 0; i < 74; i++) {
    const x = hash1d(i, 901) * DESIGN_W, y = 12 + hash1d(i, 902) * 360;
    stars.push(circlePts(x, y, 1.1 + hash1d(i, 903) * 1.5, 8));
  }
  for (let i = 0; i < 8; i++) stars.push(starPts(60 + hash1d(i, 905) * 1160, 30 + hash1d(i, 906) * 230, 4.5 + hash1d(i, 907) * 3.5));

  // two folk clouds: overlapping lobes cut as one sheet, each big lobe with a swirl, a curled tail
  const clouds = [], cloudHoles = [];
  for (const [cx, cy, s] of [[372, 128, 1], [760, 74, 0.8]]) {
    for (const [dx, dy, r] of [[-62, 8, 26], [-24, -10, 36], [24, -4, 30], [60, 10, 22], [0, 14, 30]]) {
      clouds.push(circlePts(cx + dx * s, cy + dy * s, r * s, 28));
    }
    clouds.push([[cx - 88 * s, cy + 30 * s], [cx + 86 * s, cy + 30 * s], [cx + 70 * s, cy + 18 * s], [cx - 76 * s, cy + 18 * s]]);
    cloudHoles.push(swirlPts(cx - 24 * s, cy - 10 * s, 22 * s, 1.6, 5.5 * s, 0.6));
    cloudHoles.push(swirlPts(cx + 26 * s, cy - 4 * s, 17 * s, 1.5, 4.5 * s, 2.4));
    cloudHoles.push(slitPts(cx - 70 * s, cy + 24 * s, cx + 60 * s, cy + 24 * s, 3.2 * s));
  }
  const crest = toothRow(30, (u) => [[-20 + 470 * u, 398 - 46 * Math.exp(-(((-20 + 470 * u - 150) / 150) ** 2)) + 6], [0, -1]], 9);

  const islandA = W([[-30, 440], [-30, 398], [40, 382], [96, 360], [150, 350], [206, 364], [262, 380], [332, 396], [394, 408], [446, 440]], 1, 14);
  const islandB = W([[512, 440], [556, 414], [622, 398], [690, 390], [760, 399], [824, 414], [868, 440]], 2, 14);
  const pagoda = [];
  for (let k = 0; k < 4; k++) {
    const y = 350 - k * 15, wdt = 26 - k * 5;
    pagoda.push([[150 - wdt, y], [150 + wdt, y], [150 + wdt * 0.6, y - 6], [150 + wdt * 0.5, y - 13], [150 - wdt * 0.5, y - 13], [150 - wdt * 0.6, y - 6]]);
  }
  pagoda.push([[148, 290], [152, 290], [151, 275], [149, 275]]);
  const farHoles = [];
  for (let i = 0; i < 9; i++) {
    const x = 30 + i * 46, top = 398 - 40 * Math.exp(-(((x - 150) / 130) ** 2));
    farHoles.push(slitPts(x, top + 26, x, top + 8, 7));
  }
  for (let i = 0; i < 7; i++) {
    const x = 560 + i * 44;
    farHoles.push(crescentPts(x, 418 + (i % 2) * 6, 9, 0, -1, 6, 2.5));
  }
  for (let k = 0; k < 4; k++) farHoles.push(circlePts(150, 343 - k * 15, 2, 6));

  const midTop = [];
  for (let x = -40; x <= 1320; x += 16) midTop.push([x, 422 + 2.5 * Math.sin(x / 37)]);
  const mid = W(midTop.concat([[1320, 740], [-40, 740]]), 3, 16);
  const midHoles = [];
  const rows = [[448, 40, 9], [474, 44, 11], [503, 48, 13], [536, 54, 15], [572, 60, 17]];
  rows.forEach(([y, sp, rho], ri) => {
    for (let x = -20 + (ri % 2) * sp * 0.5; x < 1300; x += sp) {
      const jx = (hash2d(ri, Math.round(x), 931) - 0.5) * sp * 0.3;
      midHoles.push(crescentPts(x + jx, y, rho, 0, -1, rho * 0.72, rho * 0.36));
    }
  });

  const rock = W([[836, 600], [862, 528], [900, 488], [952, 472], [1062, 466], [1118, 482], [1184, 470], [1240, 486], [1300, 506], [1300, 600]], 4, 18);
  const rockHoles = [crescentPts(905, 520, 16, 0, -1, 8, 3), crescentPts(1150, 512, 18, 0, -1, 9, 3.5), crescentPts(1225, 538, 15, 0, -1, 7, 3),
    slitPts(880, 560, 940, 545, 6), slitPts(1090, 532, 1170, 548, 6)];
  const tower = W([[958, 474], [1062, 474], [1042, 290], [978, 290]], 5, 12);
  const gallery = W([[944, 292], [1076, 292], [1076, 278], [944, 278]], 6, 14);
  const rail = W([[954, 279], [1066, 279], [1066, 260], [954, 260]], 7, 14);
  const lantern = W([[962, 262], [1058, 262], [1058, 172], [962, 172]], 8, 12);
  const roof = W([[946, 176], [1074, 176], [1046, 156], [1010, 132], [974, 156]], 9, 10);
  const finial = [[1010, 134], [1016, 124], [1010, 108], [1004, 124]];
  const towerHoles = [];
  for (const [y, w0] of [[430, 46], [372, 40], [318, 35]]) {
    towerHoles.push(...toothRow(Math.round(w0 / 7), (s) => [[1010 - w0 + 2 * w0 * s, y], [0, -1]], 8));
  }
  const arch = (cx, cy, w, h) => {
    const pts = [[cx - w / 2, cy + h / 2], [cx + w / 2, cy + h / 2]];
    for (let i = 0; i <= 8; i++) {
      const a = (i / 8) * Math.PI;
      pts.push([cx + Math.cos(a) * w / 2, cy - h / 2 + w / 2 - Math.sin(a) * w / 2]);
    }
    return pts;
  };
  towerHoles.push(arch(1010, 400, 9, 22), arch(1010, 344, 8, 20), arch(1010, 456, 18, 30));
  for (let x = 959; x < 1064; x += 10) towerHoles.push([[x, 264], [x + 5, 264], [x + 5, 276], [x, 276]]);
  towerHoles.push(circlePts(LANTERN.x, LANTERN.y, LANTERN.hole, 40));
  towerHoles.push(...toothRow(14, (s) => [[958 + 104 * s, 174], [0, -1]], 7));

  // two harbour houses on the rock: tiled roofs cut as sawtooth rows, lattice windows (lit from inside)
  const houses = [];
  const houseHoles = [];
  const windows = [];
  for (const [x0, w, y0, hgt] of [[868, 64, 474, 30], [1078, 70, 462, 34]]) {
    houses.push(W([[x0, y0 + hgt], [x0 + w, y0 + hgt], [x0 + w, y0], [x0 + w + 8, y0], [x0 + w / 2, y0 - 22], [x0 - 8, y0]], 14 + x0, 8));
    houseHoles.push(...toothRow(Math.round(w / 7), (s) => [[x0 - 2 + (w + 4) * s, y0 - 4], [0, -1]], 7));
    const wx = x0 + w * 0.3, wy = y0 + 8;
    for (const [dx, dy] of [[0, 0], [7, 0], [0, 7], [7, 7]]) houseHoles.push([[wx + dx, wy + dy], [wx + dx + 5.5, wy + dy], [wx + dx + 5.5, wy + dy + 5.5], [wx + dx, wy + dy + 5.5]]);
    windows.push([wx - 1, wy - 1, 15, 15]);
    houseHoles.push([[x0 + w * 0.66, y0 + hgt], [x0 + w * 0.66 + 10, y0 + hgt], [x0 + w * 0.66 + 10, y0 + 12], [x0 + w * 0.66, y0 + 12]]);
  }

  const boatHull = W([[-62, -8], [62, -8], [52, 10], [38, 18], [-44, 18], [-56, 8]], 10, 10);
  const boatHoles = toothRow(8, (s) => [[-46 + 92 * s, 7], [0, -1]], 9);
  const sail = W([[3, -92], [3, -12], [52, -14], [43, -40], [27, -70]], 11, 10);
  const sailHoles = [crescentPts(22, -32, 9, 1, 0, 6, 2.5), crescentPts(18, -54, 8, 1, 0, 5.5, 2.2), slitPts(8, -20, 8, -84, 3)];
  const fisher = W([[-34, -8], [-31, -26], [-37, -29], [-24, -43], [-12, -29], [-17, -26], [-14, -8]], 12, 6);

  const nearTop = [];
  for (let x = -60; x <= 1340; x += 6) {
    const base = 612 + 12 * Math.sin(x / 64 + 0.8) + 5 * Math.sin(x / 23);
    nearTop.push([x, base - ((Math.round(x / 6) % 2) ? 6 : 0)]);
  }
  const near = W(nearTop.concat([[1340, 740], [-60, 740]]), 13, 24);
  const nearHoles = [];
  for (const [x, r] of [[96, 24], [600, 26], [1150, 24]]) nearHoles.push(swirlPts(x, 668, r, 1.7, 7, hash1d(x, 941) * TAU));
  [[652, 38, 12], [680, 42, 14], [710, 46, 16]].forEach(([y, sp, rho], ri) => {
    for (let x = -30 + (ri % 2) * sp * 0.5; x < 1330; x += sp) {
      if ([96, 600, 1150].some((sx) => Math.abs(x - sx) < 40 && y < 690)) continue;
      nearHoles.push(crescentPts(x, y, rho, 0, -1, rho * 0.72, rho * 0.34));
    }
  });

  return {
    stars, islandA, islandB, pagoda, farHoles, clouds, cloudHoles, crest, mid, midHoles, rock, rockHoles,
    towerParts: [tower, gallery, rail, lantern, roof, finial, ...houses], towerHoles: [...towerHoles, ...houseHoles], windows,
    boat: { hull: boatHull, hullHoles: boatHoles, sail, sailHoles, fisher },
    near, nearHoles,
  };
}

// ---------------------------------------------------------------- the title strip (design px, screen space)

const STRIP = Object.freeze({ x0: 50, x1: 186, y0: 36, y1: 438, notch: 34 });

function buildStrip(wob) {
  const { x0, x1, y0, y1, notch } = STRIP;
  const xm = (x0 + x1) / 2;
  const outline = wobblePoly([[x0, y0], [x1, y0], [x1, y1], [xm, y1 - notch], [x0, y1]], 0.8 * wob, 501, 10);
  const foil = [[x0 + 10, y0 + 10], [x1 - 10, y0 + 10], [x1 - 10, y1 - 12], [xm, y1 - notch - 8], [x0 + 10, y1 - 12]];
  const holes = [];
  for (const [xa, dir] of [[x0 + 12, 1], [x1 - 12, -1]]) {
    holes.push(...toothRow(26, (s) => [[xa, y0 + 18 + (y1 - y0 - 60) * s], [dir, 0]], 9));
  }
  holes.push(crescentPts(xm, y1 - notch - 34, 16, 0, 1, 10, 4));
  holes.push(circlePts(xm, y1 - notch - 58, 4, 10));
  return { outline, foil, holes };
}

// ---------------------------------------------------------------- canvas runtime

function makeCanvas(g, w, h) {
  const doc = g?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  throw new Error(`${CARD_ID}: no canvas available for offscreen layers`);
}

function pathOf(polys) {
  const p = new globalThis.Path2D();
  for (const poly of polys) {
    if (!poly || poly.length < 2) continue;
    p.moveTo(poly[0][0], poly[0][1]);
    for (let i = 1; i < poly.length; i++) p.lineTo(poly[i][0], poly[i][1]);
    p.closePath();
  }
  return p;
}

/** Periodic value noise on a square lattice so the grain tile repeats without a seam. */
function tileNoise(x, y, period, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const w = (i) => ((i % period) + period) % period;
  const h = (i, j) => hash2d(w(i), w(j), seed);
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  return lerp(lerp(h(xi, yi), h(xi + 1, yi), u), lerp(h(xi, yi + 1), h(xi + 1, yi + 1), u), v);
}

/** Grain tile: transparent, with white and black alpha so drawing it source-atop lifts or sinks the dye by a few %. */
function buildGrainTile(g, size = 512) {
  const c = makeCanvas(g, size, size);
  const x2 = c.getContext('2d');
  const img = x2.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const mottle = (tileNoise(x / 128, y / 128, size / 128, 7) - 0.5) * 2;
      const cloud = (tileNoise(x / 32, y / 32, size / 32, 8) - 0.5) * 2;
      const tooth = hash2d(x, y, 9) - 0.5;
      const v = 0.6 * mottle + 0.25 * cloud + 0.35 * tooth;
      const o = (y * size + x) * 4;
      const a = Math.min(255, Math.abs(v) * 0.1 * 255);
      const c8 = v > 0 ? 255 : 0;
      img.data[o] = c8; img.data[o + 1] = c8; img.data[o + 2] = c8; img.data[o + 3] = a;
    }
  }
  x2.putImageData(img, 0, 0);
  x2.lineCap = 'round';
  for (let i = 0; i < 520; i++) {
    const x = hash1d(i, 11) * size, y = hash1d(i, 12) * size;
    const ang = hash1d(i, 13) * TAU, len = 3 + hash1d(i, 14) * 16, bend = (hash1d(i, 15) - 0.5) * 0.8;
    const light = hash1d(i, 16) < 0.6;
    x2.strokeStyle = light ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.11)';
    x2.lineWidth = 0.5 + hash1d(i, 17) * 0.6;
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        x2.beginPath();
        x2.moveTo(x + ox, y + oy);
        x2.quadraticCurveTo(x + ox + Math.cos(ang + bend) * len * 0.5, y + oy + Math.sin(ang + bend) * len * 0.5,
          x + ox + Math.cos(ang) * len, y + oy + Math.sin(ang) * len);
        x2.stroke();
      }
    }
  }
  for (let i = 0; i < 160; i++) {
    x2.fillStyle = `rgba(0,0,0,${0.12 + hash1d(i, 21) * 0.18})`;
    x2.beginPath();
    x2.arc(hash1d(i, 22) * size, hash1d(i, 23) * size, 0.4 + hash1d(i, 24) * 0.8, 0, TAU);
    x2.fill();
  }
  return c;
}

/** A screen-sized sheet we cut into before it is laid on the frame. */
function makeSheet(g, w, h) {
  const c = makeCanvas(g, w, h);
  return { c, x: c.getContext('2d') };
}

function clearSheet(s) {
  s.x.setTransform(1, 0, 0, 1, 0, 0);
  s.x.globalCompositeOperation = 'source-over';
  s.x.globalAlpha = 1;
  s.x.clearRect(0, 0, s.c.width, s.c.height);
}

// ---------------------------------------------------------------- card entry

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  let env = null;

  function ensureEnv(g, W, H, p) {
    const key = `${W}x${H}:${p.foldDepth}:${p.edgeWobble}`;
    if (env && env.key === key) return env;
    const alpha = wedgeAngle(p.foldDepth);
    const groups = buildWedgeGroups(alpha, p.edgeWobble);
    const wedgePaths = groups.map((gr) => ({
      cut: gr.cut.length ? pathOf(gr.cut) : null,
      refill: gr.refill.length ? pathOf(gr.refill) : null,
      refillCut: gr.refillCut.length ? pathOf(gr.refillCut) : null,
      slit: gr.slit.length ? pathOf(gr.slit) : null,
      offcut: !!gr.offcut,
    }));
    const cutBase = pathOf([groups[groups.length - 1].cutBase]);
    const offcutPoly = groups[groups.length - 1].piece;
    const kun = buildKun();
    const kunPaths = {
      pieces: kun.pieces.map((pc) => ({ ...pc, path: pathOf([pc.poly]), holePath: pathOf(pc.holes), insetPath: pc.inset ? pathOf([insetPoly(pc.poly, pc.inset)]) : null })),
      eyeOpen: pathOf(kun.eyeOpen),
      eyeShut: pathOf(kun.eyeShut),
    };
    const hb = buildHarbour(p.edgeWobble);
    const harbour = {
      stars: pathOf(hb.stars),
      far: pathOf([hb.islandA, hb.islandB, ...hb.pagoda, ...hb.clouds, ...hb.crest]),
      farHoles: pathOf([...hb.farHoles, ...hb.cloudHoles]),
      mid: pathOf([hb.mid]),
      midHoles: pathOf(hb.midHoles),
      tower: pathOf([hb.rock, ...hb.towerParts]),
      towerHoles: pathOf([...hb.rockHoles, ...hb.towerHoles]),
      windows: hb.windows,
      boatHull: pathOf([hb.boat.hull]),
      boatHullHoles: pathOf(hb.boat.hullHoles),
      sail: pathOf([hb.boat.sail]),
      sailHoles: pathOf(hb.boat.sailHoles),
      fisher: pathOf([hb.boat.fisher]),
      near: pathOf([hb.near]),
      nearHoles: pathOf(hb.nearHoles),
    };
    const strip = buildStrip(p.edgeWobble);
    const sheets = {};
    for (const name of ['a', 'b', 'tmp', 'mask', 'proj', 'table']) sheets[name] = makeSheet(g, W, H);
    const bloomA = makeSheet(g, Math.max(8, Math.round(W / 6)), Math.max(8, Math.round(H / 6)));
    const bloomB = makeSheet(g, Math.max(4, Math.round(W / 20)), Math.max(4, Math.round(H / 20)));
    const grain = buildGrainTile(g);
    env = {
      key, W, H, alpha, groups, wedgePaths, cutBase, offcutPoly, kunPaths, harbour, strip,
      stripPaths: { outline: pathOf([strip.outline]), foil: pathOf([strip.foil]), holes: pathOf(strip.holes) },
      sheets, bloomA, bloomB, grain, grainPattern: null, sprite: null, spriteKey: '',
    };
    return env;
  }

  // ------------------------------------------------ paper finishing: grain, cut faces, the shadow under the sheet

  function grainOver(s, k, scale = 1, ox = 0, oy = 0, strength = 1) {
    const pat = s.x.createPattern(env.grain, 'repeat');
    if (pat && typeof pat.setTransform === 'function' && typeof globalThis.DOMMatrix === 'function') {
      pat.setTransform(new globalThis.DOMMatrix([k * scale, 0, 0, k * scale, ox, oy]));
    }
    s.x.save();
    s.x.setTransform(1, 0, 0, 1, 0, 0);
    s.x.globalCompositeOperation = 'source-atop';
    s.x.globalAlpha = strength;
    s.x.fillStyle = pat;
    s.x.fillRect(0, 0, s.c.width, s.c.height);
    s.x.restore();
  }

  function cutFaces(s, k, dark = 'rgba(38,2,10,0.62)', light = 'rgba(255,238,226,0.42)') {
    const t = env.sheets.tmp;
    const d = Math.max(1, Math.round(k));
    for (const [dx, col] of [[d, dark], [-d, light]]) {
      clearSheet(t);
      t.x.drawImage(s.c, 0, 0);
      t.x.globalCompositeOperation = 'destination-out';
      t.x.drawImage(s.c, -dx, -dx);
      t.x.globalCompositeOperation = 'source-in';
      t.x.fillStyle = col;
      t.x.fillRect(0, 0, t.c.width, t.c.height);
      s.x.save();
      s.x.setTransform(1, 0, 0, 1, 0, 0);
      s.x.globalCompositeOperation = 'source-atop';
      s.x.drawImage(t.c, 0, 0);
      s.x.restore();
    }
  }

  function lay(g, s, k, { lift = 1, color = 'rgba(14,6,26,0.45)', stack = 0 } = {}) {
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (stack > 0) {
      // Folded stacks show their layers as darker offset edges below the top sheet.
      const t = env.sheets.tmp;
      clearSheet(t);
      t.x.drawImage(s.c, 0, 0);
      t.x.globalCompositeOperation = 'source-atop';
      t.x.fillStyle = 'rgba(40,0,8,0.42)';
      t.x.fillRect(0, 0, t.c.width, t.c.height);
      for (let i = stack; i >= 1; i--) {
        if (i === stack) {
          g.shadowColor = color;
          g.shadowBlur = 5 * k * lift;
          g.shadowOffsetX = 2.4 * k * lift;
          g.shadowOffsetY = 3.4 * k * lift;
        }
        g.drawImage(t.c, i * 0.85 * k, i * 0.85 * k);
        g.shadowColor = 'rgba(0,0,0,0)';
      }
    } else {
      g.shadowColor = color;
      g.shadowBlur = 5 * k * lift;
      g.shadowOffsetX = 2.4 * k * lift;
      g.shadowOffsetY = 3.4 * k * lift;
    }
    g.drawImage(s.c, 0, 0);
    g.restore();
  }

  // ------------------------------------------------ the wedge and the rosette

  /** Paint one wedge in unit coords (current transform), applying the first `done` cut groups. */
  function paintWedge(x, color, done, sectorOnly = true) {
    const wp = env.wedgePaths;
    x.save();
    if (sectorOnly) {
      x.beginPath();
      const sec = sectorOfSquare(0, env.alpha);
      x.moveTo(0, 0);
      for (const pt of sec.slice(1)) x.lineTo(pt[0] * 1.6, pt[1] * 1.6);
      x.closePath();
      x.clip();
    }
    x.fillStyle = color;
    const finished = done >= wp.length;
    if (finished) {
      x.fill(env.cutBase);
    } else {
      x.beginPath();
      const sec = sectorOfSquare(0, env.alpha);
      x.moveTo(sec[0][0], sec[0][1]);
      for (const pt of sec.slice(1)) x.lineTo(pt[0], pt[1]);
      x.closePath();
      x.fill();
    }
    for (let i = 0; i < Math.min(done, wp.length); i++) {
      const gr = wp[i];
      if (gr.cut && !(finished && gr.offcut)) {
        x.globalCompositeOperation = 'destination-out';
        x.fill(gr.cut);
      }
      if (gr.refill) {
        x.globalCompositeOperation = 'source-over';
        x.fillStyle = color;
        x.fill(gr.refill);
      }
      if (gr.refillCut) {
        x.globalCompositeOperation = 'destination-out';
        x.fill(gr.refillCut);
      }
      if (gr.slit) {
        x.globalCompositeOperation = 'destination-out';
        x.lineWidth = 0.0052;
        x.lineJoin = 'round';
        x.stroke(gr.slit);
      }
    }
    x.restore();
  }

  /** Paint wedge copies [i0, i1) of the opened rosette (current transform = rosette unit space). */
  function paintCopies(x, color, i0, i1) {
    const copies = foldCopies(lastDepth());
    for (let i = i0; i < i1; i++) {
      const cp = copies[i];
      x.save();
      x.rotate(cp.rot);
      if (cp.mirror) x.scale(-1, 1);
      paintWedge(x, color, env.groups.length, true);
      x.restore();
    }
  }

  function lastDepth() {
    return lastState?.depth ?? params.foldDepth;
  }

  /** Faint creases along every fold line, kept because a real opened cut keeps them. */
  function creases(x, n, alpha) {
    x.save();
    x.globalCompositeOperation = 'source-atop';
    x.strokeStyle = 'rgba(60,0,10,0.2)';
    x.lineWidth = 0.0045;
    for (let i = 0; i < n; i++) {
      const [px, py] = wedgePoint(1.1, i, alpha);
      x.beginPath();
      x.moveTo(0, 0);
      x.lineTo(px, py);
      x.stroke();
    }
    x.restore();
  }

  // ------------------------------------------------ table shot

  function tableXf(cam, k) {
    // design table space → canvas px
    const z = cam.zoom;
    return [k * z, 0, 0, k * z, k * (640 - cam.cx * z), k * (360 - cam.cy * z)];
  }

  function project(pt, cam, k, z) {
    // table design pt (z px above the table) → canvas px with a perspective lift toward the lens
    const sx = 640 + (pt[0] - cam.cx) * cam.zoom, sy = 360 + (pt[1] - cam.cy) * cam.zoom;
    const sig = PERSPECTIVE_D / (PERSPECTIVE_D - z * cam.zoom);
    return [k * (640 + (sx - 640) * sig), k * (360 + (sy - 360) * sig)];
  }

  function drawTableBase(s, st, k) {
    const tones = paperTones(st.params);
    clearSheet(s);
    s.x.fillStyle = rgbStr(tones.rice);
    s.x.fillRect(0, 0, s.c.width, s.c.height);
    const cam = st.tableCam;
    const xf = tableXf(cam, k);
    grainOver(s, k, cam.zoom * 1.2, xf[4], xf[5], 1);
  }

  /** Red scraps that fell during the cut, plus the falling offcut, in table space. */
  function drawScraps(g, st, k) {
    const tones = paperTones(st.params);
    const s = env.sheets.b;
    clearSheet(s);
    const xf = tableXf(st.tableCam, k);
    s.x.setTransform(...xf);
    s.x.fillStyle = rgbStr(tones.red);
    const f = st.frame;
    for (let i = 1; i < CUT_PLAN.length - 1; i += 2) {
      const sf = TL.cutStart + TL.snipEvery * (i + 1);
      if (f < sf) continue;
      const tip = scrapOrigin(i, st);
      const q = clamp((f - sf) / 7, 0, 1);
      const land = [tip[0] + (hash1d(i, 61) - 0.5) * 80, tip[1] + 80 + hash1d(i, 62) * 70];
      const x = lerp(tip[0], land[0], q) + Math.sin(q * 9 + i) * 6 * (1 - q);
      const y = lerp(tip[1], land[1], q * q);
      const rot = q * (2 + hash1d(i, 63) * 3);
      const sz = 9 + hash1d(i, 64) * 7;
      s.x.save();
      s.x.translate(x, y);
      s.x.rotate(rot);
      s.x.beginPath();
      s.x.moveTo(-sz, -sz * 0.3);
      s.x.lineTo(sz, -sz * 0.1);
      s.x.lineTo(-sz * 0.2, sz * 0.55);
      s.x.closePath();
      s.x.fill();
      s.x.restore();
    }
    if (st.cut.done >= CUT_PLAN.length) {
      const q = st.offcut;
      const R = SHEET.half;
      s.x.save();
      s.x.translate(SHEET.cx + 120 * q, SHEET.cy + 760 * q * q);
      s.x.rotate(0.9 * q);
      s.x.scale(R, R);
      s.x.beginPath();
      const poly = env.offcutPoly;
      s.x.moveTo(poly[0][0], poly[0][1]);
      for (const pt of poly.slice(1)) s.x.lineTo(pt[0], pt[1]);
      s.x.closePath();
      s.x.fill();
      s.x.restore();
    }
    grainOver(s, k, st.tableCam.zoom * 1.2, xf[4], xf[5], 1);
    cutFaces(s, k);
    lay(g, s, k, { color: 'rgba(90,40,20,0.3)' });
  }

  function scrapOrigin(i, st) {
    const [x, y] = wedgePoint(CUT_PLAN[i].r, CUT_PLAN[i].q, st.alpha);
    return [SHEET.cx + x * SHEET.half, SHEET.cy + y * SHEET.half];
  }

  /** Plain folding stage: the static stack plus a flap swinging over the fold line in perspective. */
  function drawFolding(g, st, k) {
    const tones = paperTones(st.params);
    const cam = st.tableCam;
    const fd = st.fold;
    const kAct = fd.active ? fd.active.k : null;
    const kStatic = kAct ?? fd.done;
    const phiStatic = TAU / (2 ** kStatic);
    const s = env.sheets.a;
    clearSheet(s);
    s.x.setTransform(...tableXf(cam, k));
    s.x.translate(SHEET.cx, SHEET.cy);
    s.x.scale(SHEET.half, SHEET.half);
    s.x.fillStyle = rgbStr(tones.red);
    const sec = sectorOfSquare(0, kStatic === 0 ? TAU : phiStatic);
    s.x.beginPath();
    s.x.moveTo(sec[0][0], sec[0][1]);
    for (const pt of sec.slice(1)) s.x.lineTo(pt[0], pt[1]);
    s.x.closePath();
    s.x.fill();
    const xf = tableXf(cam, k);
    grainOver(s, k, cam.zoom * 1.2, xf[4], xf[5], 1);
    cutFaces(s, k);
    const layers = 2 ** (kAct ? kAct - 1 : fd.done);
    lay(g, s, k, { color: 'rgba(90,40,20,0.32)', stack: Math.min(5, layers - 1) });
    if (!fd.active) return;

    const th = fd.active.theta;
    const phiK = TAU / (2 ** kAct), phiPrev = TAU / (2 ** (kAct - 1));
    const u = [Math.sin(phiK), -Math.cos(phiK)], n = [Math.cos(phiK), Math.sin(phiK)];
    const flap = sectorOfSquare(phiK, phiPrev);
    const pts = flap.map((p) => {
      const a = p[0] * u[0] + p[1] * u[1], b = p[0] * n[0] + p[1] * n[1];
      const fx = a * u[0] + b * Math.cos(th) * n[0], fy = a * u[1] + b * Math.cos(th) * n[1];
      const z = b * Math.sin(th) * SHEET.half;
      return project([SHEET.cx + fx * SHEET.half, SHEET.cy + fy * SHEET.half], cam, k, z);
    });
    const f2 = env.sheets.b;
    clearSheet(f2);
    const back = Math.cos(th) < 0;
    const shade = 1 - 0.32 * Math.sin(th);
    const base = back ? mixRgb(tones.red, tones.redBack, Math.sin(th)) : tones.red;
    f2.x.fillStyle = rgbStr(scaleRgb(base, shade));
    f2.x.beginPath();
    f2.x.moveTo(pts[0][0], pts[0][1]);
    for (const pt of pts.slice(1)) f2.x.lineTo(pt[0], pt[1]);
    f2.x.closePath();
    f2.x.fill();
    grainOver(f2, k, cam.zoom * 1.2, xf[4], xf[5], 1);
    cutFaces(f2, k);
    lay(g, f2, k, { lift: 1 + 3 * Math.sin(th), color: 'rgba(90,40,20,0.3)', stack: Math.min(5, layers - 1) });
  }

  /** The folded wedge being cut, with its stack of layers showing through every new hole. */
  function drawCutting(g, st, k) {
    const tones = paperTones(st.params);
    const cam = st.tableCam;
    const s = env.sheets.a;
    clearSheet(s);
    const xf = tableXf(cam, k);
    s.x.setTransform(...xf);
    s.x.translate(SHEET.cx, SHEET.cy);
    s.x.scale(SHEET.half, SHEET.half);
    paintWedge(s.x, rgbStr(tones.red), st.cut.done, true);
    grainOver(s, k, cam.zoom * 1.2, xf[4], xf[5], 1);
    cutFaces(s, k);
    lay(g, s, k, { color: 'rgba(90,40,20,0.32)', stack: Math.min(5, 2 ** st.depth - 1) });
  }

  function drawScissors(g, st, k) {
    const c = st.cut;
    if (!c.visible) return;
    const cam = st.tableCam;
    const tip = [k * (640 + (c.tip[0] - cam.cx) * cam.zoom), k * (360 + (c.tip[1] - cam.cy) * cam.zoom)];
    // A right hand holds them from the lower right: the blades mostly point up-left and lean toward the travel.
    const base = -2.35;
    const hx = 0.7 * Math.cos(base) + 0.3 * Math.cos(c.heading), hy = 0.7 * Math.sin(base) + 0.3 * Math.sin(c.heading);
    const head = Math.atan2(hy, hx);
    const sz = k * cam.zoom * 1.45;
    const s = env.sheets.b;
    clearSheet(s);
    s.x.setTransform(1, 0, 0, 1, 0, 0);
    s.x.translate(tip[0], tip[1]);
    s.x.rotate(head);
    s.x.scale(sz, sz);
    s.x.translate(-34, 0);
    const blade = (sign) => {
      s.x.save();
      s.x.rotate(sign * c.open * 0.5);
      s.x.fillStyle = sign > 0 ? 'rgb(78,82,96)' : 'rgb(62,66,80)';
      s.x.beginPath();
      s.x.moveTo(-6, -6 * sign);
      s.x.lineTo(78, -1 * sign);
      s.x.lineTo(80, 0);
      s.x.lineTo(-4, 7 * sign);
      s.x.closePath();
      s.x.fill();
      s.x.fillStyle = 'rgb(112,18,26)';
      s.x.beginPath();
      s.x.moveTo(-2, 4 * sign);
      s.x.lineTo(-40, 14 * sign);
      s.x.lineTo(-44, 6 * sign);
      s.x.lineTo(-4, -2 * sign);
      s.x.closePath();
      s.x.fill();
      s.x.beginPath();
      s.x.ellipse(-56, 16 * sign, 17, 13, 0.3 * sign, 0, TAU);
      s.x.ellipse(-56, 16 * sign, 10, 7, 0.3 * sign, 0, TAU, true);
      s.x.fill('evenodd');
      s.x.restore();
    };
    blade(-1);
    blade(1);
    s.x.fillStyle = 'rgb(214,206,188)';
    s.x.beginPath();
    s.x.arc(0, 0, 3.4, 0, TAU);
    s.x.fill();
    grainOver(s, k, 1.2, 0, 0, 0.8);
    cutFaces(s, k, 'rgba(10,10,20,0.7)', 'rgba(255,255,255,0.5)');
    lay(g, s, k, { lift: 2.4, color: 'rgba(60,30,20,0.38)' });
  }

  /** Opened (or opening) rosette on the table: flat part as a stack, the moving flap drawn in strips with perspective. */
  function drawUnfold(g, st, k, extra = {}) {
    const tones = paperTones(st.params);
    const cam = st.tableCam;
    const depth = st.depth;
    const alpha = st.alpha;
    const uf = st.unfold;
    const j = uf.active ? uf.active.j : null;
    const kFold = j ? depth - j + 1 : depth - uf.opened;
    const staticCopies = j ? 2 ** (j - 1) : 2 ** uf.opened;
    const layers = 2 ** (j ? kFold - 1 : kFold);
    const xf = tableXf(cam, k);
    const scale = extra.scale ?? 1;
    const spin = extra.spin ?? 0;

    const s = env.sheets.a;
    clearSheet(s);
    s.x.setTransform(...xf);
    s.x.translate(SHEET.cx, SHEET.cy);
    s.x.rotate(spin);
    s.x.scale(SHEET.half * scale, SHEET.half * scale);
    paintCopies(s.x, rgbStr(tones.red), 0, staticCopies);
    if (!j && uf.opened >= depth) creases(s.x, 2 ** depth, alpha);
    grainOver(s, k, cam.zoom * 1.2, xf[4], xf[5], 1);
    cutFaces(s, k);
    lay(g, s, k, { lift: extra.lift ?? 1, color: 'rgba(90,40,20,0.32)', stack: Math.min(5, layers - 1) });
    if (!j) return;

    // Moving flap: copies [2^(j-1), 2^j) rotate about the fold line at Φ_k from lying folded (θ = π) to flat (θ = 0).
    const th = uf.active.theta;
    const phiK = TAU / (2 ** kFold);
    const u = [Math.sin(phiK), -Math.cos(phiK)], n = [Math.cos(phiK), Math.sin(phiK)];
    const f2 = env.sheets.b;
    clearSheet(f2);
    const A = SHEET.half * cam.zoom;
    const T = [(SHEET.cx - cam.cx) * cam.zoom + 640, (SHEET.cy - cam.cy) * cam.zoom + 360];
    const strips = 14;
    for (let i = 0; i < strips; i++) {
      const b0 = (1.45 * i) / strips, b1 = (1.45 * (i + 1)) / strips;
      const bm = (b0 + b1) / 2;
      const z = bm * Math.sin(th) * A;
      const sig = PERSPECTIVE_D / (PERSPECTIVE_D - z);
      const c = Math.cos(th);
      // F = u uᵀ + cosθ n nᵀ in unit space, then σ·A, then translate about the lens centre.
      const m00 = sig * A * (u[0] * u[0] + c * n[0] * n[0]);
      const m01 = sig * A * (u[0] * u[1] + c * n[0] * n[1]);
      const m11 = sig * A * (u[1] * u[1] + c * n[1] * n[1]);
      const tx = sig * (T[0] - 640) + 640, ty = sig * (T[1] - 360) + 360;
      f2.x.save();
      f2.x.setTransform(k * m00, k * m01, k * m01, k * m11, k * tx, k * ty);
      f2.x.beginPath();
      f2.x.moveTo(-1.6 * u[0] + b0 * n[0], -1.6 * u[1] + b0 * n[1]);
      f2.x.lineTo(1.6 * u[0] + b0 * n[0], 1.6 * u[1] + b0 * n[1]);
      f2.x.lineTo(1.6 * u[0] + (b1 + 0.02) * n[0], 1.6 * u[1] + (b1 + 0.02) * n[1]);
      f2.x.lineTo(-1.6 * u[0] + (b1 + 0.02) * n[0], -1.6 * u[1] + (b1 + 0.02) * n[1]);
      f2.x.closePath();
      f2.x.clip();
      paintCopies(f2.x, rgbStr(tones.red), 2 ** (j - 1), 2 ** j);
      f2.x.restore();
    }
    f2.x.save();
    f2.x.globalCompositeOperation = 'source-atop';
    if (Math.cos(th) < 0) {
      f2.x.fillStyle = rgbStr(tones.redBack, 0.35 * Math.sin(th));
      f2.x.fillRect(0, 0, f2.c.width, f2.c.height);
    }
    f2.x.fillStyle = `rgba(30,0,6,${0.3 * Math.sin(th)})`;
    f2.x.fillRect(0, 0, f2.c.width, f2.c.height);
    f2.x.restore();
    grainOver(f2, k, cam.zoom * 1.2, xf[4], xf[5], 1);
    cutFaces(f2, k);
    lay(g, f2, k, { lift: 1 + 4 * Math.sin(th), color: 'rgba(90,40,20,0.3)', stack: Math.min(5, layers - 1) });
  }

  function renderTable(g, st, k) {
    const s = env.sheets.table;
    drawTableBase(s, st, k);
    g.drawImage(s.c, 0, 0);
    drawScraps(g, st, k);
    const f = st.frame;
    if (f < TL.foldSpan[1] + 1 && (st.fold.active || st.fold.done < st.depth)) {
      drawFolding(g, st, k);
    } else if (f < TL.unfoldSpan[0]) {
      drawCutting(g, st, k);
      drawScissors(g, st, k);
    } else {
      drawUnfold(g, st, k, { scale: st.bloomScale * (1 + 0.02 * st.lift), spin: st.spin, lift: 1 + 2.5 * st.lift });
      drawScissors(g, st, k);
    }
    if (st.flash > 0) {
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalCompositeOperation = 'screen';
      g.fillStyle = `rgba(255,214,160,${st.flash})`;
      g.fillRect(0, 0, env.W, env.H);
      g.restore();
    }
  }

  // ------------------------------------------------ harbour shot

  function hXf(st, par, k) {
    const cam = st.harbourCam;
    const S = 1 + (cam.scale - 1) * par;
    return [k * S, 0, 0, k * S, k * (640 - 640 * S + cam.panX * par * S), k * (360 - 360 * S + cam.panY * par * S)];
  }

  function hPt(st, par, x, y, k) {
    const m = hXf(st, par, k);
    return [m[0] * x + m[4], m[3] * y + m[5]];
  }

  const PAR = Object.freeze({ sky: 0.15, far: 0.35, mid: 0.65, tower: 0.72, boat: 0.75, kun: 0.88, near: 1.0 });

  function sheetLayer(g, st, k, par, paint, { color, holes, grain = 1, shadow = 'rgba(8,4,24,0.5)', mask = false, faces = true }) {
    const s = env.sheets.a;
    clearSheet(s);
    const m = hXf(st, par, k);
    s.x.setTransform(...m);
    paint(s.x, color);
    if (holes) {
      s.x.globalCompositeOperation = 'destination-out';
      s.x.fill(holes);
      s.x.globalCompositeOperation = 'source-over';
    }
    grainOver(s, k, m[0] / k * 1.1, m[4], m[5], grain);
    if (faces) cutFaces(s, k, 'rgba(4,2,16,0.6)', 'rgba(200,210,255,0.28)');
    lay(g, s, k, { color: shadow });
    if (mask) env.sheets.mask.x.drawImage(s.c, 0, 0);
  }

  function drawKun(g, st, k, tones) {
    const kn = st.kun;
    if (!kn) return;
    const kp = env.kunPaths;
    const assembled = env.sheets.b;
    clearSheet(assembled);
    const m = hXf(st, PAR.kun, k);
    const angles = { tail: kn.tail, dorsal: kn.fin * 0.3, finNear: kn.fin, finFar: -0.25 - kn.fin * 0.4 };
    const piece = env.sheets.proj;
    for (const pc of kp.pieces) {
      clearSheet(piece);
      piece.x.setTransform(...m);
      piece.x.translate(kn.x, kn.y);
      piece.x.rotate(kn.rot);
      piece.x.scale(KUN_LEN, KUN_LEN);
      piece.x.translate(pc.offset[0], pc.offset[1]);
      if (pc.joint) {
        piece.x.translate(pc.pivot[0], pc.pivot[1]);
        piece.x.rotate(angles[pc.joint] ?? 0);
        piece.x.translate(-pc.pivot[0], -pc.pivot[1]);
      }
      piece.x.fillStyle = rgbStr(tones[pc.tone]);
      piece.x.fill(pc.path);
      piece.x.globalCompositeOperation = 'destination-out';
      piece.x.fill(pc.holePath);
      if (pc.name === 'body') piece.x.fill(kn.eye === 'open' ? kp.eyeOpen : kp.eyeShut);
      if (pc.insetPath) {
        piece.x.lineWidth = 0.0055;
        piece.x.lineJoin = 'round';
        piece.x.stroke(pc.insetPath);
      }
      piece.x.globalCompositeOperation = 'source-over';
      assembled.x.save();
      assembled.x.shadowColor = 'rgba(30,0,10,0.4)';
      assembled.x.shadowBlur = 3 * k;
      assembled.x.shadowOffsetX = 1.4 * k;
      assembled.x.shadowOffsetY = 2 * k;
      assembled.x.drawImage(piece.c, 0, 0);
      assembled.x.restore();
    }
    grainOver(assembled, k, m[0] / k * 1.1, m[4] + kn.x * k, m[5] + kn.y * k, 1);
    cutFaces(assembled, k);
    lay(g, assembled, k, { color: 'rgba(6,2,20,0.5)', lift: 1.3 });
    env.sheets.mask.x.drawImage(assembled.c, 0, 0);
  }

  function drawSpray(g, st, k, tones) {
    const bursts = [[TL.kun.f0, KUN_ARC.x0 + 26], [TL.kun.f1 - 6, KUN_ARC.x1 - 14]];
    const m = hXf(st, PAR.kun, k);
    g.save();
    g.setTransform(...m);
    for (const [f0, x0] of bursts) {
      const dtF = st.frame - f0;
      if (dtF < 0 || dtF > 26) continue;
      const tt = dtF / 24;
      for (let i = 0; i < 18; i++) {
        const vx = (hash1d(i + f0, 71) - 0.5) * 260, vy = -(200 + hash1d(i + f0, 72) * 260);
        const x = x0 + vx * tt, y = 616 + vy * tt + 620 * tt * tt;
        if (y > 640) continue;
        const sz = 5 + hash1d(i + f0, 73) * 6;
        g.save();
        g.translate(x, y);
        g.rotate(tt * (4 + hash1d(i, 74) * 6));
        g.fillStyle = rgbStr(i % 3 === 0 ? tones.redNear : tones.red);
        g.shadowColor = 'rgba(6,2,20,0.45)';
        g.shadowOffsetX = 1.5;
        g.shadowOffsetY = 2;
        g.shadowBlur = 2;
        g.beginPath();
        g.moveTo(-sz, -sz * 0.35);
        g.lineTo(sz, -sz * 0.05);
        g.lineTo(-sz * 0.15, sz * 0.6);
        g.closePath();
        g.fill();
        g.restore();
      }
    }
    g.restore();
  }

  /** Light-through-holes sprite of the rosette: bright where cut, faint red where the paper transmits. */
  function rosetteSprite(g, st) {
    const key = `${st.params.heroRed}:${st.depth}`;
    if (env.sprite && env.spriteKey === key) return env.sprite;
    const N = 320;
    const paper = makeSheet(g, N, N);
    paper.x.translate(N / 2, N / 2);
    paper.x.scale(N * 0.47, N * 0.47);
    paintCopies(paper.x, '#000', 0, 2 ** st.depth);
    const spr = makeSheet(g, N, N);
    const grd = spr.x.createRadialGradient(N / 2, N / 2, 0, N / 2, N / 2, N * 0.5);
    grd.addColorStop(0, 'rgba(255,236,190,1)');
    grd.addColorStop(0.62, 'rgba(255,176,86,1)');
    grd.addColorStop(1, 'rgba(236,110,40,0)');
    spr.x.fillStyle = grd;
    spr.x.fillRect(0, 0, N, N);
    spr.x.globalCompositeOperation = 'destination-out';
    spr.x.drawImage(paper.c, 0, 0);
    spr.x.globalCompositeOperation = 'destination-over';
    spr.x.fillStyle = 'rgba(150,26,20,0.12)';
    spr.x.beginPath();
    spr.x.arc(N / 2, N / 2, N * 0.47, 0, TAU);
    spr.x.fill();
    env.sprite = spr.c;
    env.spriteKey = key;
    return env.sprite;
  }

  function drawRosetteAt(g, st, k, cx, cy, radiusPx, rot, lampOn, tones, liftK = 1, dim = 1) {
    const s = env.sheets.a;
    clearSheet(s);
    s.x.setTransform(1, 0, 0, 1, 0, 0);
    s.x.translate(cx, cy);
    s.x.rotate(rot);
    const unit = radiusPx / 0.985;
    s.x.scale(unit, unit);
    const col = lampOn > 0 ? mixRgb(tones.red, tones.glowRed, lampOn) : scaleRgb(tones.red, dim);
    paintCopies(s.x, rgbStr(col), 0, 2 ** st.depth);
    creases(s.x, 2 ** st.depth, st.alpha);
    grainOver(s, k, Math.max(0.4, unit / 300), cx, cy, 1 + 0.6 * lampOn);
    cutFaces(s, k);
    lay(g, s, k, { color: lampOn > 0 ? 'rgba(0,0,0,0)' : 'rgba(8,4,24,0.5)', lift: liftK });
  }

  function renderHarbour(g, st, k, { withLamp = true } = {}) {
    const tones = paperTones(st.params);
    const H = env.harbour;
    const W = env.W, Hh = env.H;
    clearSheet(env.sheets.mask);
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = rgbStr(tones.star);
    g.fillRect(0, 0, W, Hh);
    g.restore();
    const fill = (path) => (x, col) => { x.fillStyle = col; x.fill(path); };
    sheetLayer(g, st, k, PAR.sky, (x, col) => { x.fillStyle = col; x.fillRect(-200, -200, DESIGN_W + 400, DESIGN_H + 400); },
      { color: rgbStr(tones.sky), holes: H.stars, shadow: 'rgba(0,0,0,0.35)' });
    sheetLayer(g, st, k, PAR.far, fill(H.far), { color: rgbStr(tones.far), holes: H.farHoles });

    const lamp = withLamp ? st.lamp : 0;
    const lc = hPt(st, PAR.tower, LANTERN.x, LANTERN.y, k);
    const hs = hXf(st, PAR.tower, k)[0];
    const lampDisc = () => {
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.beginPath();
      g.arc(lc[0], lc[1], (LANTERN.hole + 2) * hs, 0, TAU);
      if (lamp > 0) {
        const grd = g.createRadialGradient(lc[0], lc[1], 0, lc[0], lc[1], (LANTERN.hole + 2) * hs);
        grd.addColorStop(0, rgbStr([255, 248, 222]));
        grd.addColorStop(0.55, rgbStr(mixRgb([60, 30, 30], [255, 196, 110], lamp)));
        grd.addColorStop(1, rgbStr(mixRgb([40, 20, 30], [236, 112, 44], lamp)));
        g.fillStyle = lamp > 0.2 ? grd : rgbStr([24, 18, 40]);
      } else {
        g.fillStyle = rgbStr([16, 18, 44]);
      }
      g.fill();
      g.restore();
    };
    lampDisc();
    sheetLayer(g, st, k, PAR.mid, fill(H.mid), { color: rgbStr(tones.mid), holes: H.midHoles, mask: true });
    // warm rooms behind the house lattices
    g.save();
    g.setTransform(...hXf(st, PAR.tower, k));
    g.fillStyle = rgbStr([255, 186, 104]);
    for (const [x, y, w, h] of H.windows) g.fillRect(x, y, w, h);
    g.restore();
    sheetLayer(g, st, k, PAR.tower, fill(H.tower), { color: rgbStr(tones.tower), holes: H.towerHoles });

    // the boat: three red pieces riding the mid sea
    const bt = st.boat;
    sheetLayer(g, st, k, PAR.boat, (x) => {
      x.translate(bt.x, bt.y);
      x.rotate(bt.tilt);
      x.fillStyle = rgbStr(tones.redFar);
      x.fill(H.fisher);
      x.fillStyle = rgbStr(tones.red);
      x.fill(H.sail);
      x.globalCompositeOperation = 'destination-out';
      x.fill(H.sailHoles);
      x.globalCompositeOperation = 'source-over';
      x.fillStyle = rgbStr(tones.redDeep);
      x.fill(H.boatHull);
      x.globalCompositeOperation = 'destination-out';
      x.fill(H.boatHullHoles);
      x.globalCompositeOperation = 'source-over';
    }, { color: null, mask: true });

    drawSpray(g, st, k, tones);
    drawKun(g, st, k, tones);
    drawNearSea(g, st, k, tones);

    // night: one cool wash over every front-lit sheet; the light itself is added after it
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = 'rgb(198,200,228)';
    g.fillRect(0, 0, W, Hh);
    g.restore();
    return { lc, hs, lamp, tones };
  }

  function drawNearSea(g, st, k, tones) {
    const H = env.harbour;
    const s = env.sheets.a;
    clearSheet(s);
    const m = hXf(st, PAR.near, k);
    s.x.setTransform(...m);
    s.x.translate(st.seaDrift, 0);
    s.x.fillStyle = rgbStr(tones.near);
    s.x.fill(H.near);
    s.x.globalCompositeOperation = 'destination-out';
    s.x.fill(H.nearHoles);
    s.x.globalCompositeOperation = 'source-over';
    grainOver(s, k, m[0] / k * 1.1, m[4] + st.seaDrift * k, m[5], 1);
    cutFaces(s, k, 'rgba(4,2,16,0.6)', 'rgba(200,210,255,0.28)');
    lay(g, s, k, { color: 'rgba(4,2,20,0.55)', lift: 1.4 });
    env.sheets.mask.x.drawImage(s.c, 0, 0);
  }

  function drawLight(g, st, k, info) {
    const { lc, hs, lamp, tones } = info;
    if (lamp <= 0) return;
    const W = env.W, H = env.H;
    // re-light the window interior after the night wash, then the rosette glowing in front of it
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.beginPath();
    g.arc(lc[0], lc[1], LANTERN.hole * hs, 0, TAU);
    const grd = g.createRadialGradient(lc[0], lc[1], 0, lc[0], lc[1], LANTERN.hole * hs);
    grd.addColorStop(0, rgbStr([255, 248, 224]));
    grd.addColorStop(0.55, rgbStr(mixRgb([90, 40, 30], [255, 200, 116], lamp)));
    grd.addColorStop(1, rgbStr(mixRgb([60, 24, 30], [236, 116, 46], lamp)));
    g.fillStyle = grd;
    g.fill();
    g.restore();
    drawRosetteAt(g, st, k, lc[0], lc[1], LANTERN.rosette * hs, st.spin * 0.3, lamp, tones);

    // air glow around the lantern
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'screen';
    const halo = g.createRadialGradient(lc[0], lc[1], 0, lc[0], lc[1], 170 * k);
    halo.addColorStop(0, `rgba(255,190,110,${0.34 * lamp})`);
    halo.addColorStop(1, 'rgba(255,190,110,0)');
    g.fillStyle = halo;
    g.fillRect(0, 0, W, H);

    // the beam: a soft cone through the air to where the pattern lands
    if (st.beam) {
      const bp = hPt(st, PAR.kun, st.beam[0], st.beam[1], k);
      const air = smoothstep(615, 560, st.beam[1]);
      const rx = lerp(158, 84, air) * hs, ry = lerp(44, 76, air) * hs;
      const dx = bp[0] - lc[0], dy = bp[1] - lc[1];
      const L = Math.hypot(dx, dy) || 1;
      const nx = -dy / L, ny = dx / L;
      const cone = g.createLinearGradient(lc[0], lc[1], bp[0], bp[1]);
      cone.addColorStop(0, `rgba(255,214,150,${0.3 * lamp})`);
      cone.addColorStop(1, `rgba(255,190,120,${0.06 * lamp})`);
      g.fillStyle = cone;
      g.beginPath();
      g.moveTo(lc[0] + nx * 10 * k, lc[1] + ny * 10 * k);
      g.lineTo(bp[0] + nx * rx * 0.92, bp[1] + ny * ry * 0.92);
      g.lineTo(bp[0] - nx * rx * 0.92, bp[1] - ny * ry * 0.92);
      g.lineTo(lc[0] - nx * 10 * k, lc[1] - ny * 10 * k);
      g.closePath();
      g.fill();
      g.restore();

      // projected pattern: the rosette's holes squashed onto whatever sheet the beam lands on
      const pr = env.sheets.proj;
      clearSheet(pr);
      pr.x.setTransform(1, 0, 0, 1, 0, 0);
      pr.x.translate(bp[0], bp[1]);
      pr.x.scale(rx / 160, ry / 160);
      pr.x.rotate(st.spin * 0.3);
      pr.x.globalAlpha = lamp;
      pr.x.drawImage(rosetteSprite(g, st), -160, -160);
      pr.x.setTransform(1, 0, 0, 1, 0, 0);
      pr.x.globalAlpha = 1;
      pr.x.globalCompositeOperation = 'destination-in';
      pr.x.drawImage(env.sheets.mask.c, 0, 0);
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = lerp(0.9, 0.5, air);
      g.drawImage(pr.c, 0, 0);
      g.restore();
      bloom(g, pr.c, 0.5);
    } else {
      g.restore();
    }
    // only the light through the holes blooms, so the cut pattern still reads at the lantern
    const ls = env.sheets.tmp;
    clearSheet(ls);
    const R = LANTERN.rosette * hs;
    ls.x.globalAlpha = lamp;
    ls.x.drawImage(rosetteSprite(g, st), lc[0] - R, lc[1] - R, 2 * R, 2 * R);
    ls.x.globalAlpha = 1;
    bloom(g, ls.c, 0.7);
  }

  /** Two-level bloom from an emissive sheet: downsample, upsample soft, add. */
  function bloom(g, src, strength) {
    for (const [b, w] of [[env.bloomA, 0.55], [env.bloomB, 0.45]]) {
      clearSheet(b);
      b.x.imageSmoothingEnabled = true;
      b.x.drawImage(src, 0, 0, b.c.width, b.c.height);
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = strength * w;
      g.imageSmoothingEnabled = true;
      g.drawImage(b.c, 0, 0, env.W, env.H);
      g.restore();
    }
  }

  function drawTitle(g, st, k, tones) {
    if (st.titleStep === 0) return;
    const sp = env.stripPaths;
    const pop = st.titleStep === 1;
    const s = env.sheets.a;
    clearSheet(s);
    const cx = (STRIP.x0 + STRIP.x1) / 2, cy = (STRIP.y0 + STRIP.y1) / 2;
    const place = (x) => {
      x.setTransform(k, 0, 0, k, 0, 0);
      x.translate(cx, cy + (pop ? -46 : 0));
      x.scale(pop ? 1.12 : 1, pop ? 1.12 : 1);
      x.translate(-cx, -cy);
    };
    // gold foil sheet behind: it only shows through the cut strokes
    place(s.x);
    s.x.fillStyle = rgbStr(tones.gold);
    s.x.fill(sp.foil);
    s.x.save();
    s.x.clip(sp.foil);
    s.x.globalCompositeOperation = 'source-atop';
    const gy = lerp(STRIP.y0 - 160, STRIP.y1 + 160, st.glint);
    const gl = s.x.createLinearGradient(cx - 60, gy - 90, cx + 60, gy + 30);
    gl.addColorStop(0, 'rgba(255,250,220,0)');
    gl.addColorStop(0.5, `rgba(255,250,220,${0.75 * (st.glint > 0 && st.glint < 1 ? 1 : 0)})`);
    gl.addColorStop(1, 'rgba(255,250,220,0)');
    s.x.fillStyle = gl;
    s.x.fillRect(STRIP.x0 - 20, STRIP.y0 - 20, 200, 500);
    s.x.restore();
    grainOver(s, k, 1, 0, 0, 0.7);
    lay(g, s, k, { color: 'rgba(0,0,0,0)' });

    clearSheet(s);
    place(s.x);
    s.x.fillStyle = rgbStr(tones.banner);
    s.x.fill(sp.outline);
    s.x.globalCompositeOperation = 'destination-out';
    s.x.fill(sp.holes);
    s.x.font = '400 86px "MaShanZheng"';
    s.x.textAlign = 'center';
    s.x.textBaseline = 'middle';
    const [t1, t2] = [...SCREEN_TEXT.brush[0]];
    s.x.fillText(t1, cx, 128);
    s.x.fillText(t2, cx, 236);
    s.x.globalCompositeOperation = 'source-over';
    grainOver(s, k, 1, 0, 0, 1);
    cutFaces(s, k);
    lay(g, s, k, { color: 'rgba(4,2,16,0.55)', lift: 1.6 });
  }

  function renderCanvas(g, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    lastState = st;
    ensureEnv(g, W, H, p);
    const k = W / DESIGN_W;
    const tones = paperTones(p);
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (st.scene === 'table') {
      renderTable(g, st, k);
      g.restore();
      return;
    }

    const f = st.frame;
    const info = renderHarbour(g, st, k, { withLamp: f >= TL.fly[1] });
    if (f < TL.peel[1]) {
      // the table sheet peels from the top-right corner toward the lens, uncovering the night harbour
      const ts = env.sheets.table;
      drawTableBase(ts, st, k);
      drawScraps(ts.x, st, k);
      const q = st.peel;
      const diag = Math.hypot(W, H);
      const m = [-W / diag, H / diag];
      const K = [W, 0];
      const d = q * diag * 1.08;
      const dot = (pt) => (pt[0] - K[0]) * m[0] + (pt[1] - K[1]) * m[1];
      const rect = [[0, 0], [W, 0], [W, H], [0, H]];
      const half = (keepFar) => {
        const res = [];
        for (let i = 0; i < 4; i++) {
          const P0 = rect[i], P1 = rect[(i + 1) % 4];
          const a = dot(P0) - d, b = dot(P1) - d;
          const inA = keepFar ? a >= 0 : a < 0, inB = keepFar ? b >= 0 : b < 0;
          if (inA) res.push(P0);
          if (inA !== inB) {
            const u = a / (a - b);
            res.push([P0[0] + (P1[0] - P0[0]) * u, P0[1] + (P1[1] - P0[1]) * u]);
          }
        }
        return res;
      };
      const flat = half(true), lifted = half(false);
      g.save();
      if (flat.length > 2) {
        g.beginPath();
        g.moveTo(flat[0][0], flat[0][1]);
        for (const pt of flat.slice(1)) g.lineTo(pt[0], pt[1]);
        g.closePath();
        g.save();
        g.clip();
        g.drawImage(ts.c, 0, 0);
        g.restore();
      }
      if (lifted.length > 2) {
        // the curl: the lifted part folds back over the line, foreshortened, showing the plain back of the sheet
        const flap = lifted.map((pt) => {
          const s = d - dot(pt);
          return [pt[0] + m[0] * s * 1.72, pt[1] + m[1] * s * 1.72];
        });
        g.shadowColor = 'rgba(10,4,24,0.5)';
        g.shadowBlur = 16 * k;
        g.shadowOffsetX = -6 * k;
        g.shadowOffsetY = 8 * k;
        g.fillStyle = rgbStr(mixRgb(tones.rice, [255, 252, 244], 0.45));
        g.beginPath();
        g.moveTo(flap[0][0], flap[0][1]);
        for (const pt of flap.slice(1)) g.lineTo(pt[0], pt[1]);
        g.closePath();
        g.fill();
      }
      g.restore();
    }
    if (f < TL.fly[1] + 2) {
      // the opened rosette: lifted off the table, then flown to the lantern window and pasted there
      const cam = st.tableCam;
      const fromX = k * (640 + (SHEET.cx - cam.cx) * cam.zoom), fromY = k * (360 + (SHEET.cy - cam.cy) * cam.zoom);
      const fromR = SHEET.half * 0.985 * cam.zoom * k * st.bloomScale * (1 + 0.02 * st.lift);
      const lc = hPt(st, PAR.tower, LANTERN.x, LANTERN.y, k);
      const toR = LANTERN.rosette * hXf(st, PAR.tower, k)[0];
      const q = st.fly;
      const x = lerp(fromX, lc[0], q) - Math.sin(q * Math.PI) * 120 * k;
      const y = lerp(fromY, lc[1], q) - Math.sin(q * Math.PI) * 90 * k;
      const r = Math.exp(lerp(Math.log(fromR), Math.log(toR), q)) * (f >= TL.fly[1] ? st.stick : 1);
      drawRosetteAt(g, st, k, x, y, r, st.spin + q * 1.4, 0, tones, 1 + 2.5 * st.lift * (1 - q), lerp(1, 0.8, q));
    } else if (info.lamp <= 0) {
      drawRosetteAt(g, st, k, info.lc[0], info.lc[1], LANTERN.rosette * info.hs, st.spin * 0.3, 0, tones, 1, 0.8);
    }
    drawLight(g, st, k, info);
    drawTitle(g, st, k, tones);
    g.restore();
  }

  // ------------------------------------------------ pixel filter: any picture becomes one red cut on a paper ground

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    return cutFilter(rgba, w, h, p, st.scene === 'table' ? 'day' : 'night', st.lamp);
  }

  return {
    apply(frame, dt = 0) {
      lastState = evaluate(ctx, params, frame, dt).styleState;
      applied = true;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas,
      process,
    },
    dispose() {
      env = null;
    },
  };
}

// ---------------------------------------------------------------- the filter (pure JS)

/** Erode a 0/1 mask with a square window of radius r (separable min). */
export function erodeMask(mask, w, h, r) {
  const tmp = new Uint8Array(mask.length);
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) {
    let run = 0;
    const row = y * w;
    // distance to the last zero on the left, then a right-to-left pass for the other side
    const left = new Int32Array(w);
    for (let x = 0; x < w; x++) { run = mask[row + x] ? run + 1 : 0; left[x] = run; }
    run = 0;
    for (let x = w - 1; x >= 0; x--) {
      run = mask[row + x] ? run + 1 : 0;
      tmp[row + x] = left[x] > r && run > r ? 1 : 0;
    }
  }
  const up = new Int32Array(h);
  for (let x = 0; x < w; x++) {
    let run = 0;
    for (let y = 0; y < h; y++) { run = tmp[y * w + x] ? run + 1 : 0; up[y] = run; }
    run = 0;
    for (let y = h - 1; y >= 0; y--) {
      run = tmp[y * w + x] ? run + 1 : 0;
      out[y * w + x] = up[y] > r && run > r ? 1 : 0;
    }
  }
  return out;
}

/** Inset slit geometry of the filter at a given frame height: offset from the outline and slit width, px. */
export function slitGeometry(h) {
  const k = h / DESIGN_H;
  const off = Math.max(2, Math.round(3.5 * k));
  return { off, width: Math.max(1, Math.round(1.6 * k)) };
}

/**
 * Two paper families only: dark or strongly red areas become the red sheet (with its inset slit, cut faces and grain),
 * everything else the ground sheet, darkened where the red sheet's shadow falls lower right.
 */
export function cutFilter(rgba, w, h, p, ground = 'night', lamp = 0) {
  const k = h / DESIGN_H;
  const red = parseHexColor(p.heroRed);
  const base = ground === 'day' ? parseHexColor(RICE_PAPER) : parseHexColor(p.nightPaper);
  const n = w * h;
  const amp = p.edgeWobble * Math.max(0.6, 1.6 * k);
  const cell = Math.max(6, 46 * k);
  const raw = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (hash2d(Math.floor(x / cell), Math.floor(y / cell), 701) - 0.5) * 2 * amp;
      const dy = (hash2d(Math.floor(x / cell), Math.floor(y / cell), 702) - 0.5) * 2 * amp;
      const sx = clamp(Math.round(x + dx), 0, w - 1), sy = clamp(Math.round(y + dy), 0, h - 1);
      const o = (sy * w + sx) * 4;
      const r = rgba[o], gg = rgba[o + 1], b = rgba[o + 2];
      const L = rgbLuma(r, gg, b);
      raw[y * w + x] = L < 0.47 || (r > 140 && r - gg > 70 && r - b > 50) ? 1 : 0;
    }
  }
  const { off, width } = slitGeometry(h);
  const e0 = erodeMask(raw, w, h, off);
  const e1 = erodeMask(raw, w, h, off + width);
  const paper = new Uint8Array(n);
  for (let i = 0; i < n; i++) paper[i] = raw[i] && !(e0[i] && !e1[i]) ? 1 : 0;
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : paper[y * w + x]);
  const rim = Math.max(1, Math.round(k));
  const sx = Math.max(1, Math.round(2.4 * k)), sy = Math.max(1, Math.round(3.4 * k));
  const out = new Uint8ClampedArray(rgba.length);
  const warm = clamp(lamp, 0, 1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, o = i * 4;
      const mot = (hash2d(Math.floor(x / Math.max(8, 130 * k)), Math.floor(y / Math.max(8, 130 * k)), 711) - 0.5) * 0.1;
      const tooth = (hash2d(x, y, 712) - 0.5) * 0.06;
      let c;
      if (paper[i]) {
        c = red;
        if (!at(x + rim, y + rim)) c = scaleRgb(red, 0.62);
        else if (!at(x - rim, y - rim)) c = mixRgb(red, [255, 236, 224], 0.3);
      } else {
        let sh = 0;
        if (at(x - sx, y - sy)) sh += 0.6;
        if (at(x - sx + 1, y - sy + 1)) sh += 0.25;
        if (at(x - sx - 1, y - sy - 1)) sh += 0.15;
        c = scaleRgb(base, 1 - 0.3 * sh);
        if (warm > 0 && ground === 'night') c = mixRgb(c, [255, 196, 120], 0.18 * warm * (1 - sh));
      }
      const gmul = 1 + mot + tooth;
      out[o] = c[0] * gmul;
      out[o + 1] = c[1] * gmul;
      out[o + 2] = c[2] * gmul;
      out[o + 3] = 255;
    }
  }
  return out;
}
