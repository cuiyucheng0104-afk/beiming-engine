// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 midcentury-toon 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/midcentury-toon/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/boxy-vector-retro comp side.
// renderCanvas paints 《远航提醒》 in Canvas2D, 1280x720 design space, as two printed cels per shape: a flat colour
// cel set down-right of its ink line by the per-drawing register, and a breathing ink ribbon that never quite
// closes. Shading is one flat darker plane clipped inside a shape; no gradients, no bitmaps.
// process() is the print finish for any RGBA frame: paper mottling, a dry-brush tooth that travels with the
// colour cel (so it re-rolls on twos), light print holes, and a warm vignette. Ink stays solid.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { TAU, clamp, fbm2d, lerp, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { mixRgb, parseHexColor } from '../../_style-lib/raster.mjs';
import {
  CARD_ID, DESIGN_H, DESIGN_W, HEADING, ON_SCREEN, PALETTE, PARAMS_SPEC, SCENE_GROUND, STAMP_AT, TAP_HIT,
  celShift, evaluate,
} from './evaluate.mjs';

export const FACES = Object.freeze({ sans: 'NotoSansSC', brush: 'MaShanZheng', digits: 'Barlow' });
const C = PALETTE;
const toHex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const tone = (a, b, t) => toHex(mixRgb(parseHexColor(a), parseHexColor(b), t));

// ---------------------------------------------------------------- geometry

function oval(cx, cy, rx, ry = rx, n = 40, rot = 0) {
  const out = [];
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    const x = Math.cos(a) * rx;
    const y = Math.sin(a) * ry;
    out.push([cx + x * c - y * s, cy + x * s + y * c]);
  }
  return out;
}

/** Hermite curve through control points with centred tangents. */
function smooth(ctrl, closed = true, per = 6) {
  const n = ctrl.length;
  const at = (i) => (closed ? ctrl[((i % n) + n) % n] : ctrl[clamp(i, 0, n - 1)]);
  const out = [];
  const spans = closed ? n : n - 1;
  for (let i = 0; i < spans; i++) {
    const a = at(i - 1);
    const b = at(i);
    const c = at(i + 1);
    const d = at(i + 2);
    for (let k = 0; k < per; k++) {
      const u = k / per;
      const u2 = u * u;
      const u3 = u2 * u;
      const w0 = 2 * u3 - 3 * u2 + 1;
      const w1 = u3 - 2 * u2 + u;
      const w2 = -2 * u3 + 3 * u2;
      const w3 = u3 - u2;
      out.push([0, 1].map((q) => w0 * b[q] + w1 * (c[q] - a[q]) * 0.5 + w2 * c[q] + w3 * (d[q] - b[q]) * 0.5));
    }
  }
  if (!closed) out.push(ctrl[n - 1]);
  return out;
}

const moved = (pts, dx, dy) => pts.map(([x, y]) => [x + dx, y + dy]);

function box(x, y, w, h, r = 0) {
  if (r <= 0) return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  const rr = Math.min(r, w / 2, h / 2);
  const out = [];
  const corners = [[x + w - rr, y + rr, -Math.PI / 2], [x + w - rr, y + h - rr, 0], [x + rr, y + h - rr, Math.PI / 2], [x + rr, y + rr, Math.PI]];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= 4; i++) {
      const a = a0 + (Math.PI / 2) * (i / 4);
      out.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
    }
  }
  return out;
}

function burst(cx, cy, r, points, inner, rot = 0) {
  const out = [];
  for (let i = 0; i < points * 2; i++) {
    const a = rot - Math.PI / 2 + (i * Math.PI) / points;
    const rr = i % 2 ? r * inner : r;
    out.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
  }
  return out;
}

function trace(g, pts, close = true) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  if (close) g.closePath();
}

function fillPoly(g, pts, color) {
  trace(g, pts);
  g.fillStyle = color;
  g.fill();
}

function disc(g, x, y, r, color) {
  g.beginPath();
  g.arc(x, y, Math.max(0.1, r), 0, TAU);
  g.fillStyle = color;
  g.fill();
}

// ---------------------------------------------------------------- the ink ribbon

/**
 * Split a polyline into ink runs: width breathes ±breathe around `width`, and about `breaks` of the length is
 * left open in short gaps. Each sample is [x, y, nx, ny, halfWidth, distance].
 */
export function ribbonRuns(pts, width, { closed = false, seed = 1, breaks = 0.18, taper = true, breathe = 0.4 } = {}) {
  const P = closed ? [...pts, pts[0]] : pts;
  if (P.length < 2 || !(width > 0)) return [];
  const cum = [0];
  for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  const total = cum[cum.length - 1];
  if (total < 0.5) return [];
  const step = clamp(width * 0.6, 0.6, 4);
  const count = Math.max(2, Math.ceil(total / step));
  const cell = width * 10;
  const open = (d) => {
    if (breaks <= 0) return false;
    const ci = Math.floor(d / cell);
    if (hash1d(ci, seed * 31 + 5) >= 0.5) return false;
    const len = Math.min(0.9, 2 * breaks * (0.7 + 0.6 * hash1d(ci, seed * 31 + 9))) * cell;
    const start = (cell - len) * hash1d(ci, seed * 31 + 13);
    const local = d - ci * cell;
    return local >= start && local < start + len;
  };
  const half = (d) => {
    let k = 1 + breathe * (2 * valueNoise2d(d / (width * 15), 0.5, seed) - 1);
    if (taper) k *= Math.min(1, 0.35 + (0.65 * Math.min(d, total - d)) / (width * 4));
    return Math.max(0.1, k) * width * 0.5;
  };
  const S = [];
  let j = 0;
  for (let i = 0; i <= count; i++) {
    const d = (total * i) / count;
    while (j < P.length - 2 && cum[j + 1] < d) j++;
    const u = (d - cum[j]) / (cum[j + 1] - cum[j] || 1);
    S.push([lerp(P[j][0], P[j + 1][0], u), lerp(P[j][1], P[j + 1][1], u), d]);
  }
  const runs = [];
  let cur = [];
  for (let i = 0; i < S.length; i++) {
    if (open(S[i][2])) {
      if (cur.length > 1) runs.push(cur);
      cur = [];
      continue;
    }
    const a = S[Math.max(0, i - 1)];
    const b = S[Math.min(S.length - 1, i + 1)];
    const nx = a[1] - b[1];
    const ny = b[0] - a[0];
    const l = Math.hypot(nx, ny) || 1;
    cur.push([S[i][0], S[i][1], nx / l, ny / l, half(S[i][2]), S[i][2]]);
  }
  if (cur.length > 1) runs.push(cur);
  return runs;
}

function paintRuns(g, runs, color) {
  g.fillStyle = color;
  for (const run of runs) {
    const n = run.length;
    g.beginPath();
    for (let i = 0; i < n; i++) {
      const [x, y, nx, ny, r] = run[i];
      if (i) g.lineTo(x + nx * r, y + ny * r);
      else g.moveTo(x + nx * r, y + ny * r);
    }
    for (let i = n - 1; i >= 0; i--) {
      const [x, y, nx, ny, r] = run[i];
      g.lineTo(x - nx * r, y - ny * r);
    }
    g.closePath();
    g.fill();
    for (const q of [run[0], run[n - 1]]) {
      g.beginPath();
      g.arc(q[0], q[1], q[4], 0, TAU);
      g.fill();
    }
  }
}

// ---------------------------------------------------------------- the pen

/** A pen knows the frame state and how many local units make one screen px (sign carries mirroring). */
function makePen(g, st) {
  return { g, st, p: st.params, ux: 1, uy: 1, accent: st.accentColor, product: st.productColor };
}

function inside(k, s, dir = 1) {
  return { ...k, ux: k.ux / (s * dir), uy: k.uy / s };
}

const unit = (k) => Math.abs(k.uy);

/** Register offset of one colour cel on this drawing, in the pen's local units (always down-right on screen). */
function shiftOf(k, seed, gain = 1) {
  const [dx, dy] = celShift(k.st.drawing, seed, k.p);
  return [dx * gain * k.ux, dy * gain * k.uy];
}

function inkLine(k, pts, { closed = false, seed = 1, breaks = k.p.lineBreaks, weight = 1, taper = !closed, color = C.ink } = {}) {
  paintRuns(k.g, ribbonRuns(pts, k.p.inkPx * weight * unit(k), { closed, seed, breaks, taper }), color);
}

/** One printed shape: colour cel off-register, optional flat shade planes inside it, ink ribbon on top. */
function cel(k, outline, { fill = null, seed = 1, weight = 1, breaks = k.p.lineBreaks, shade = null, drop = 0, line = true } = {}) {
  const g = k.g;
  if (drop > 0) {
    g.save();
    g.globalAlpha = 0.5;
    fillPoly(g, moved(outline, drop * k.ux, drop * k.uy), C.paperDeep);
    g.restore();
  }
  if (fill) {
    const [dx, dy] = shiftOf(k, seed);
    const F = moved(outline, dx, dy);
    fillPoly(g, F, fill);
    if (shade) {
      g.save();
      trace(g, F);
      g.clip();
      for (const s of shade) fillPoly(g, moved(s.pts, dx, dy), s.fill);
      g.restore();
    }
  }
  if (line) inkLine(k, outline, { closed: true, seed, breaks, weight });
}

/** Two-plate lettering: a colour plate printed off-register under the ink plate. One family, no fallback. */
function letter(k, str, x, y, { face, weight, px, color = C.ink, plate = null, align = 'left', seed = 5, reveal = 1, track = 0 }) {
  const g = k.g;
  g.save();
  g.font = `${weight} ${px}px "${face}"`;
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  const chars = [...str];
  const widths = chars.map((c) => g.measureText(c).width);
  const total = widths.reduce((a, b) => a + b, 0) + track * (chars.length - 1);
  const x0 = align === 'center' ? x - total / 2 : align === 'right' ? x - total : x;
  if (reveal < 1) {
    g.beginPath();
    g.rect(x0 - px * 0.3, y - px * 1.4, (total + px * 0.6) * clamp(reveal, 0, 1), px * 2.2);
    g.clip();
  }
  const run = (ox, oy, col) => {
    g.fillStyle = col;
    let cx = x0 + ox;
    chars.forEach((c, i) => {
      if (c !== ' ') g.fillText(c, cx, y + oy);
      cx += widths[i] + track;
    });
  };
  if (plate) {
    const [dx, dy] = shiftOf(k, seed, 1.3);
    run(dx, dy, plate);
  }
  run(0, 0, color);
  g.restore();
  return { x0, width: total };
}

/** The degree sign is not in the digit subset, so it is drawn as a small ring after the numerals. */
function degreeRing(k, x, y, px, color = C.ink) {
  const g = k.g;
  g.beginPath();
  g.arc(x + px * 0.2, y - px * 0.62, px * 0.12, 0, TAU);
  g.lineWidth = px * 0.075;
  g.strokeStyle = color;
  g.stroke();
}

function sparkle4(g, x, y, r, rot, color) {
  const pts = [];
  for (let i = 0; i < 8; i++) {
    const a = rot - Math.PI / 2 + (i * Math.PI) / 4;
    const rr = i % 2 ? r * 0.17 : r;
    pts.push([x + Math.cos(a) * rr, y + Math.sin(a) * rr]);
  }
  fillPoly(g, pts, color);
}

function sunRays(g, cx, cy, count, r0, r1, rot, color, alpha) {
  g.save();
  g.globalAlpha = alpha;
  g.fillStyle = color;
  g.beginPath();
  const w = (TAU / count) * 0.5;
  for (let i = 0; i < count; i++) {
    const a = rot + (i * TAU) / count;
    g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    g.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    g.lineTo(cx + Math.cos(a + w) * r1, cy + Math.sin(a + w) * r1);
    g.lineTo(cx + Math.cos(a + w) * r0, cy + Math.sin(a + w) * r0);
    g.closePath();
  }
  g.fill();
  g.restore();
}

function dashes(k, a, b, progress, { dash = 14, gap = 10, seed = 41, weight = 0.9, color = C.ink } = {}) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) * clamp(progress, 0, 1);
  const ux = (b[0] - a[0]) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);
  const uy = (b[1] - a[1]) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);
  for (let d = 0, i = 0; d < len; d += dash + gap, i++) {
    const e = Math.min(len, d + dash);
    inkLine(k, [[a[0] + ux * d, a[1] + uy * d], [a[0] + ux * e, a[1] + uy * e]], { seed: seed + i, breaks: 0, weight, color });
  }
}

// ---------------------------------------------------------------- the fisherman (feet at 0, facing right)

const ARM = Object.freeze({ upper: 96, fore: 88, near: [44, -382], far: [-40, -384] });
const BODY = Object.freeze({
  bootFar: [[-40, -46], [-10, -46], [-8, -16], [4, -12], [6, 0], [-42, 0]],
  bootNear: [[4, -46], [36, -46], [38, -16], [52, -12], [54, 0], [2, 0]],
  legFar: [[-46, -252], [-6, -252], [-10, -44], [-40, -44]],
  legNear: [[0, -252], [44, -252], [38, -44], [6, -44]],
  torso: [[-50, -394], [50, -394], [58, -300], [62, -246], [-60, -246], [-56, -300]],
  torsoBack: [[-60, -400], [-18, -400], [-22, -240], [-66, -240]],
  hem: [[-70, -264], [70, -264], [70, -240], [-70, -240]],
  stripe: [[-53, -352], [54, -352], [55.5, -334], [-54.5, -334]],
  collar: [[-22, -414], [24, -414], [26, -392], [-24, -392]],
  head: smooth([[-50, -446], [-46, -490], [-10, -516], [32, -506], [48, -482], [52, -466], [74, -466], [84, -452], [74, -438], [54, -436], [52, -416], [30, -402], [-10, -402], [-42, -418]], true, 5),
  beard: smooth([[-28, -440], [-8, -428], [22, -432], [54, -432], [58, -414], [38, -398], [0, -396], [-32, -408]], true, 4),
  ear: oval(-16, -452, 9, 12, 20),
  capDome: smooth([[-56, -470], [-54, -506], [-24, -532], [16, -534], [46, -514], [56, -488]], false, 5),
  capBand: [[-60, -484], [58, -494], [58, -476], [-62, -466]],
  cheek: oval(14, -446, 9, 6, 16),
});
const CAP = [...BODY.capDome, [56, -480], [-58, -470]];

const GLOVES = Object.freeze({
  open: { palm: 13, segs: [[[14, 0], [38, -17]], [[14, 0], [42, 0]], [[14, 0], [38, 17]], [[6, -8], [2, -24]]], seps: [] },
  point: { palm: 12, segs: [[[14, -3], [48, -4]], [[16, 5], [26, 7]], [[14, 10], [23, 12]], [[8, -8], [16, -18]]], seps: [[[18, 3], [27, 4]]] },
  grip: { palm: 13, segs: [[[18, -8], [28, -8]], [[19, 0], [30, 0]], [[18, 8], [27, 8]], [[8, -10], [20, -14]]], seps: [[[20, -4], [29, -4]], [[20, 4], [29, 4]]] },
});
/** Fingertip of the pointing glove, in glove units along the wrist direction. */
const POINT_TIP = [53, -4];

/** Two-bone reach from the shoulder; the elbow bends below the shoulder-hand line unless `elbowUp`. */
export function reach(sh, to, elbowUp = false, a = ARM.upper, b = ARM.fore) {
  const dx = to[0] - sh[0];
  const dy = to[1] - sh[1];
  const dist = Math.hypot(dx, dy) || 1;
  const d = clamp(dist, Math.abs(a - b) + 1e-3, a + b - 1e-3);
  const base = Math.atan2(dy, dx);
  const bendA = Math.acos(clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1));
  const ang = elbowUp ? base - bendA : base + bendA;
  const elbow = [sh[0] + Math.cos(ang) * a, sh[1] + Math.sin(ang) * a];
  const wrist = [sh[0] + (dx / dist) * d, sh[1] + (dy / dist) * d];
  return { elbow, wrist, angle: Math.atan2(wrist[1] - elbow[1], wrist[0] - elbow[0]) };
}

function strokeLine(g, pts, width, color) {
  trace(g, pts, false);
  g.lineWidth = width;
  g.strokeStyle = color;
  g.stroke();
}

function glove(k, at, ang, kind, seed, size = 1) {
  const g = k.g;
  const spec = GLOVES[kind] ?? GLOVES.open;
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const tf = (p) => [at[0] + (p[0] * c - p[1] * s) * size, at[1] + (p[0] * s + p[1] * c) * size];
  const segs = spec.segs.map(([a, b]) => [tf(a), tf(b)]);
  const palm = tf([12, 0]);
  const thick = 10.5 * size;
  const rim = 2 * k.p.inkPx * unit(k);
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const sg of segs) strokeLine(g, sg, thick + rim, C.ink);
  disc(g, palm[0], palm[1], spec.palm * size + rim / 2, C.ink);
  const [dx, dy] = shiftOf(k, seed, 0.5);
  for (const sg of segs) strokeLine(g, moved(sg, dx, dy), thick, C.skin);
  disc(g, palm[0] + dx, palm[1] + dy, spec.palm * size, C.skin);
  for (const [a, b] of spec.seps) strokeLine(g, [tf(a), tf(b)], 0.8 * k.p.inkPx * unit(k), C.ink);
  g.restore();
}

function arm(k, shoulder, limb, seed, sleeve) {
  const g = k.g;
  const { elbow, wrist, angle } = reach(shoulder, limb.to, limb.elbowUp === true);
  const path = [shoulder, elbow, wrist];
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  strokeLine(g, path, 25, C.ink);
  const [dx, dy] = shiftOf(k, seed, 0.7);
  strokeLine(g, moved(path, dx, dy), 15, sleeve);
  g.restore();
  glove(k, wrist, angle, limb.hand, seed + 3);
  return { elbow, wrist, angle };
}

function face(k, pose) {
  const g = k.g;
  const [lx, ly] = pose.look;
  const ex = 30 + lx;
  const ey = -468 + ly;
  const w = k.p.inkPx * unit(k);
  g.save();
  g.lineCap = 'round';
  if (pose.eye === 'open') {
    g.beginPath();
    g.ellipse(ex, ey, 4.6, 6.4, 0, 0, TAU);
    g.fillStyle = C.ink;
    g.fill();
  } else {
    g.beginPath();
    if (pose.eye === 'happy') g.arc(ex, ey + 3, 6, Math.PI * 1.1, Math.PI * 1.9);
    else {
      g.moveTo(ex - 6, ey + 1);
      g.lineTo(ex + 6, ey + 1);
    }
    g.lineWidth = w;
    g.strokeStyle = C.ink;
    g.stroke();
  }
  g.beginPath();
  if (pose.mouth === 'open') {
    g.ellipse(44, -419, 7, 6, 0, 0, Math.PI);
    g.closePath();
    g.fillStyle = C.paperLight;
    g.fill();
  } else if (pose.mouth === 'smile') {
    g.arc(42, -426, 8, Math.PI * 0.2, Math.PI * 0.8);
    g.lineWidth = w * 0.9;
    g.strokeStyle = C.paperLight;
    g.stroke();
  } else {
    g.moveTo(36, -420);
    g.lineTo(50, -420);
    g.lineWidth = w * 0.9;
    g.strokeStyle = C.paperLight;
    g.stroke();
  }
  g.restore();
}

/** The held body: only arms, hands, eyes and mouth come from the pose. `prop` draws in the near hand. */
function fisherman(k0, pose, prop = null) {
  const g = k0.g;
  g.save();
  g.translate(pose.x, pose.y);
  g.scale(pose.s * pose.dir, pose.s);
  const k = inside(k0, pose.s, pose.dir);
  const accent = k.accent;
  const accentDark = tone(accent, C.ink, 0.28);
  g.save();
  g.globalAlpha = 0.18;
  g.beginPath();
  g.ellipse(6, 2, 80, 9, 0, 0, TAU);
  g.fillStyle = C.ink;
  g.fill();
  g.restore();
  const far = arm(k, ARM.far, pose.far, 61, accentDark);
  cel(k, BODY.legFar, { fill: C.navyDark, seed: 11 });
  cel(k, BODY.legNear, { fill: C.navy, seed: 12 });
  cel(k, BODY.bootFar, { fill: C.boot, seed: 13, breaks: 0.08 });
  cel(k, BODY.bootNear, { fill: C.boot, seed: 14, breaks: 0.08 });
  cel(k, BODY.torso, {
    fill: accent,
    seed: 15,
    shade: [{ pts: BODY.torsoBack, fill: accentDark }, { pts: BODY.hem, fill: accentDark }, { pts: BODY.stripe, fill: C.paperLight }],
  });
  cel(k, BODY.collar, { fill: accentDark, seed: 16, breaks: 0.1 });
  cel(k, BODY.head, { fill: C.skin, seed: 17 });
  g.save();
  g.globalAlpha = 0.5;
  fillPoly(g, BODY.cheek, C.blush);
  g.restore();
  cel(k, BODY.ear, { fill: C.skin, seed: 18, breaks: 0 });
  cel(k, BODY.beard, { fill: C.beard, seed: 19, breaks: 0.1 });
  cel(k, CAP, { fill: C.navy, seed: 20, shade: [{ pts: BODY.capBand, fill: C.navyLight }] });
  inkLine(k, BODY.capBand.slice(0, 2), { seed: 21, breaks: 0.2 });
  face(k, pose);
  const near = arm(k, ARM.near, pose.near, 71, accent);
  if (prop) prop(k, near);
  g.restore();
  return { far, near };
}

// ---------------------------------------------------------------- props and icons

const HULL = [[-148, -44], [150, -50], [176, -70], [150, -6], [116, 22], [-112, 22], [-140, -6]];
const HULL_KEEL = [[-170, -8], [200, -8], [200, 40], [-170, 40]];
const RAIL = [[-146, -44], [150, -50], [151, -38], [-145, -33]];

/** The product: a small harbour boat, the same colour in every scene. Waterline at 0, facing right. */
function boat(k0, x, y, s, seed = 100) {
  const g = k0.g;
  g.save();
  g.translate(x, y);
  g.scale(s, s);
  const k = inside(k0, s);
  const product = k.product;
  inkLine(k, [[46, -48], [46, -214]], { seed: seed + 1, breaks: 0, weight: 1.6, taper: false });
  inkLine(k, [[24, -176], [68, -176]], { seed: seed + 2, breaks: 0, weight: 1.2, taper: false });
  cel(k, box(36, -234, 20, 22, 4), { fill: C.mustard, seed: seed + 3, breaks: 0 });
  cel(k, box(-96, -124, 82, 80), { fill: C.paperLight, seed: seed + 4 });
  fillPoly(g, box(-106, -134, 102, 14, 4), C.ink);
  cel(k, oval(-55, -84, 15, 15, 24), { fill: C.blueLight, seed: seed + 5, breaks: 0 });
  cel(k, HULL, { fill: product, seed: seed + 6, weight: 1.15, shade: [{ pts: HULL_KEEL, fill: tone(product, C.ink, 0.3) }] });
  cel(k, RAIL, { fill: C.paperLight, seed: seed + 7, breaks: 0.3, weight: 0.7 });
  g.restore();
}

function compass(k, x, y, r, needle, seed = 300, detail = false) {
  const g = k.g;
  cel(k, box(x - r * 0.16, y - r * 1.16, r * 0.32, r * 0.24, r * 0.06), { fill: C.mustardDark, seed: seed + 1, breaks: 0 });
  cel(k, oval(x, y, r, r, 44), { fill: C.mustard, seed, weight: detail ? 1.2 : 1 });
  cel(k, oval(x, y, r * 0.78, r * 0.78, 40), { fill: C.paperLight, seed: seed + 2, breaks: 0.1 });
  const ticks = detail ? 16 : 8;
  for (let i = 0; i < ticks; i++) {
    const a = (i / ticks) * TAU - Math.PI / 2;
    const long = i % (ticks / 4) === 0;
    const r0 = r * (long ? 0.56 : 0.64);
    inkLine(k, [[x + Math.cos(a) * r0, y + Math.sin(a) * r0], [x + Math.cos(a) * r * 0.74, y + Math.sin(a) * r * 0.74]], { seed: seed + 10 + i, breaks: 0, weight: long ? 0.9 : 0.6 });
  }
  const dx = Math.sin(needle);
  const dy = -Math.cos(needle);
  const L = r * 0.62;
  const W = r * 0.13;
  const tip = [x + dx * L, y + dy * L];
  const tail = [x - dx * L, y - dy * L];
  const side = [-dy * W, dx * W];
  fillPoly(g, [tip, [x + side[0], y + side[1]], [x - side[0], y - side[1]]], k.accent);
  fillPoly(g, [tail, [x + side[0], y + side[1]], [x - side[0], y - side[1]]], C.ink);
  disc(g, x, y, r * 0.08, C.paperLight);
}

function lamp(k, x, y, r, seed = 400) {
  for (let i = 0; i < 3; i++) {
    const rr = r * (0.75 + i * 0.32);
    const arc = [];
    for (let q = 0; q <= 12; q++) {
      const a = -0.55 + (q / 12) * 1.1;
      arc.push([x + r * 0.35 + Math.cos(a) * rr, y - r * 0.1 + Math.sin(a) * rr]);
    }
    inkLine(k, arc, { seed: seed + 10 + i, breaks: 0.15, weight: 1 });
  }
  cel(k, box(x - r * 0.42, y - r * 0.62, r * 0.84, r * 1.1, r * 0.12), { fill: C.paperLight, seed });
  cel(k, box(x - r * 0.26, y - r * 0.42, r * 0.52, r * 0.6, r * 0.08), { fill: C.mustardLight, seed: seed + 1, breaks: 0 });
  fillPoly(k.g, box(x - r * 0.52, y - r * 0.78, r * 1.04, r * 0.2, r * 0.06), C.ink);
  fillPoly(k.g, box(x - r * 0.5, y + r * 0.46, r * 1.0, r * 0.16, r * 0.05), C.ink);
}

function boatReturn(k, x, y, r, progress = 1) {
  boat(k, x + r * 0.05, y + r * 0.38, r / 300, 500);
  const arc = [];
  for (let q = 0; q <= 20; q++) {
    const a = -0.15 - (q / 20) * 2.6;
    arc.push([x + Math.cos(a) * r * 0.62, y - r * 0.05 + Math.sin(a) * r * 0.5]);
  }
  inkLine(k, arc.slice(0, Math.max(2, Math.round(arc.length * progress))), { seed: 520, breaks: 0, weight: 1.1 });
  const end = arc[arc.length - 1];
  cel(k, [[end[0] - 4, end[1] + 16], [end[0] - 16, end[1] - 6], [end[0] + 10, end[1] - 4]], { fill: k.accent, seed: 521, breaks: 0, weight: 0.8 });
}

function medallion(k, x, y, r, color, num, icon, scale, seed) {
  if (scale <= 0) return;
  const g = k.g;
  g.save();
  g.translate(x, y);
  g.scale(scale, scale);
  const q = inside(k, scale);
  g.save();
  g.globalAlpha = 0.5;
  disc(g, 9, 9, r, C.paperDeep);
  g.restore();
  fillPoly(g, burst(0, 0, r * 1.24, 18, 0.86), C.paperShade);
  cel(q, oval(0, 0, r, r, 48), { fill: color, seed, weight: 1.15 });
  icon(q, r);
  const nx = -r * 0.72;
  const ny = -r * 0.72;
  const [dx, dy] = shiftOf(q, seed + 1, 1.2);
  disc(g, nx + dx, ny + dy, r * 0.3, q.accent);
  disc(g, nx, ny, r * 0.3, C.ink);
  letter(q, String(num), nx, ny + r * 0.13, { face: FACES.digits, weight: 500, px: Math.round(r * 0.38), color: C.paperLight, align: 'center' });
  g.restore();
}

// ---------------------------------------------------------------- scenes

function ground(k, color, floorY, floorColor) {
  const g = k.g;
  g.fillStyle = color;
  g.fillRect(-20, -20, DESIGN_W + 40, DESIGN_H + 40);
  g.fillStyle = floorColor;
  g.fillRect(-20, floorY, DESIGN_W + 40, DESIGN_H - floorY + 40);
}

function withCamera(g, cam, fn) {
  g.save();
  g.translate(cam.cx, cam.cy);
  g.scale(cam.z, cam.z);
  g.translate(-cam.cx, -cam.cy);
  fn();
  g.restore();
}

const SPARKS = [[452, 262, 26], [838, 252, 20], [872, 420, 16]];

function paintHook(k, st) {
  const g = k.g;
  const s = st.hook;
  ground(k, SCENE_GROUND.hook, 572, C.mustardDark);
  withCamera(g, s.camera, () => {
    g.save();
    g.beginPath();
    g.rect(-20, -20, DESIGN_W + 40, 592);
    g.clip();
    sunRays(g, 620, 470, 28, 0, 1600, s.rays, C.mustardLight, 0.55);
    g.restore();
    inkLine(k, [[-30, 572], [DESIGN_W + 30, 572]], { seed: 901, breaks: 0.3, weight: 1.2, taper: false });
    const stage = oval(620, 470, 232, 232, 72);
    cel(k, stage, { fill: C.paperLight, seed: 902, weight: 1.2 });
    g.save();
    trace(g, stage);
    g.clip();
    const sea = [[380, 720]];
    for (let x = 380; x <= 860; x += 4) sea.push([x, 546 + 6 * Math.sin((x - 380) / 19)]);
    sea.push([860, 720]);
    fillPoly(g, sea, C.blueLight);
    g.restore();
    boat(k, 620, 552, 1, 100);
    inkLine(k, sea.slice(1, -1), { seed: 903, breaks: 0.35, weight: 0.8, taper: false });
    SPARKS.forEach(([x, y, r], i) => {
      const sp = s.sparkles[i];
      if (sp.scale > 0) sparkle4(g, x, y, r * sp.scale, sp.rot, i === 1 ? C.paperLight : k.accent);
    });
    fisherman(k, s.fisher);
    medallion(k, STAMP_AT.x, STAMP_AT.y, STAMP_AT.r, C.blue, 1, (q, r) => compass(q, 0, 4, r * 0.5, HEADING, 320), s.stamp, 910);
  });
  letter(k, ON_SCREEN.kicker, 84, 214, { face: FACES.brush, weight: 400, px: 128, plate: k.accent, seed: 31, reveal: s.kicker });
  if (s.titleShift !== null) {
    letter(k, ON_SCREEN.title, 88 + s.titleShift, 310, { face: FACES.sans, weight: 900, px: 78, plate: C.paperLight, seed: 32 });
  }
  if (s.pill > 0) {
    g.save();
    g.translate(191, 360);
    g.scale(s.pill, s.pill);
    fillPoly(g, box(-103, -24, 206, 48, 24), C.ink);
    letter(k, ON_SCREEN.pill, 0, 10, { face: FACES.digits, weight: 500, px: 28, color: C.paperLight, align: 'center', track: 6 });
    g.restore();
  }
}

const CALLOUT = Object.freeze({ x: 930, y: 330, r: 180, compassR: 118 });
const WIDE_COMPASS_R = 30;

function bollard(k, x, y) {
  for (let i = 0; i < 3; i++) inkLine(k, oval(x, y - 6 - i * 9, 44 - i * 3, 10, 30), { seed: 700 + i, breaks: 0.2, color: C.rope, weight: 1.6 });
  cel(k, box(x - 24, y - 70, 48, 66, 6), { fill: C.navyLight, seed: 710 });
  cel(k, oval(x, y - 72, 32, 11, 28), { fill: C.paperLight, seed: 711, breaks: 0.1 });
}

function paintStep(k, st) {
  const g = k.g;
  const s = st.step;
  ground(k, SCENE_GROUND.step, 604, C.blueDark);
  let hands = null;
  let wideCompass = null;
  withCamera(g, s.camera, () => {
    fillPoly(g, smooth([[120, 210], [300, 150], [420, 190], [330, 240], [250, 300], [150, 290]], true, 6), C.blueLight);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) disc(g, 560 + i * 34, 96 + j * 34 + (i % 2) * 17, 6, C.blueLight);
    inkLine(k, [[-30, 604], [DESIGN_W + 30, 604]], { seed: 921, breaks: 0.3, weight: 1.2, taper: false });
    bollard(k, 168, 650);
    const pose = s.fisher;
    hands = fisherman(k, pose, (q, near) => {
      const c = [near.wrist[0] + 16, near.wrist[1] - 8];
      compass(q, c[0], c[1], WIDE_COMPASS_R, s.needle, 300);
      glove(q, near.wrist, near.angle, 'grip', 74);
    });
    const c = [hands.near.wrist[0] + 16, hands.near.wrist[1] - 8];
    wideCompass = [pose.x + c[0] * pose.s * pose.dir, pose.y + c[1] * pose.s];
    if (s.callout > 0) {
      const toward = Math.atan2(CALLOUT.y - wideCompass[1], CALLOUT.x - wideCompass[0]);
      const end = [CALLOUT.x - Math.cos(toward) * CALLOUT.r * s.callout, CALLOUT.y - Math.sin(toward) * CALLOUT.r * s.callout];
      const start = [wideCompass[0] + Math.cos(toward) * 40, wideCompass[1] + Math.sin(toward) * 40];
      dashes(k, start, end, s.leader);
    }
  });
  if (s.callout > 0) {
    // The close-up is drawn at native scale: the same ink weight as the wide, only the subject grows.
    g.save();
    g.translate(CALLOUT.x, CALLOUT.y);
    g.scale(s.callout, s.callout);
    const q = inside(k, s.callout);
    g.save();
    g.globalAlpha = 0.5;
    disc(g, 11, 11, CALLOUT.r, C.paperDeep);
    g.restore();
    const rim = oval(0, 0, CALLOUT.r, CALLOUT.r, 72);
    cel(q, oval(0, 0, CALLOUT.r + 9, CALLOUT.r + 9, 72), { fill: C.mustardLight, seed: 931, line: false });
    cel(q, rim, { fill: C.paperLight, seed: 932, line: false });
    g.save();
    trace(g, rim);
    g.clip();
    compass(q, 0, 14, CALLOUT.compassR, s.needle, 340, true);
    // The big finger mirrors the wide hand's travel around a fixed strike point on the bezel.
    const to = st.step.fisher.far.to;
    const tip = [-74 + (to[0] - TAP_HIT[0]) * 2.4, -60 + (to[1] - TAP_HIT[1]) * 2.4];
    const ang = 0.72;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const size = 2.5;
    const wrist = [tip[0] - (POINT_TIP[0] * ca - POINT_TIP[1] * sa) * size, tip[1] - (POINT_TIP[0] * sa + POINT_TIP[1] * ca) * size];
    g.lineCap = 'round';
    const forearm = [[wrist[0] - ca * 160, wrist[1] - sa * 160], wrist];
    strokeLine(g, forearm, 33 + 2 * k.p.inkPx * unit(q), C.ink);
    strokeLine(g, forearm, 33, tone(k.accent, C.ink, 0.28));
    glove(q, wrist, ang, 'point', 64, size);
    g.restore();
    inkLine(q, rim, { closed: true, seed: 933, weight: 1.3 });
    g.restore();
  }
  if (s.tag > 0) {
    g.save();
    g.translate(CALLOUT.x, 556);
    g.scale(s.tag, s.tag);
    const q = inside(k, s.tag);
    cel(q, box(-88, -33, 176, 66, 12), { fill: C.paperLight, seed: 941, breaks: 0.1 });
    fillPoly(g, burst(-56, 0, 15, 6, 0.45, 0.3), k.accent);
    const info = letter(q, ON_SCREEN.steps[0].detail, -32, 14, { face: FACES.digits, weight: 500, px: 40 });
    degreeRing(q, info.x0 + info.width, 14, 40);
    g.restore();
  }
  if (s.header > 0) {
    g.save();
    g.translate(92, 90);
    g.scale(s.header, s.header);
    const q = inside(k, s.header);
    const [dx, dy] = shiftOf(q, 951, 1.3);
    disc(g, dx, dy, 40, k.accent);
    disc(g, 0, 0, 40, C.ink);
    letter(q, '1', 0, 18, { face: FACES.digits, weight: 500, px: 50, color: C.paperLight, align: 'center' });
    g.restore();
  }
  if (s.titleShift !== null) {
    letter(k, ON_SCREEN.steps[0].label, 150 + s.titleShift, 112, { face: FACES.sans, weight: 900, px: 60, plate: C.paperLight, seed: 952 });
    for (let i = 0; i < 3; i++) {
      g.beginPath();
      g.arc(160 + s.titleShift + i * 22, 140, 6, 0, TAU);
      if (i === 0) {
        g.fillStyle = C.ink;
        g.fill();
      } else {
        g.lineWidth = 2;
        g.strokeStyle = C.ink;
        g.stroke();
      }
    }
  }
  if (s.caption > 0) {
    g.save();
    g.globalAlpha = s.caption;
    g.translate(640, 664 + 10 * (1 - s.caption));
    cel(k, box(-150, -28, 300, 56, 14), { fill: C.paperLight, seed: 961, breaks: 0.08 });
    sparkle4(g, -126, 0, 11, s.starSpin, k.accent);
    sparkle4(g, 126, 0, 11, -s.starSpin, k.accent);
    letter(k, ON_SCREEN.caption, 0, 11, { face: FACES.sans, weight: 500, px: 30, align: 'center' });
    g.restore();
  }
}

const MEDALS = Object.freeze([
  { x: 360, color: C.blue },
  { x: 640, color: C.mustard },
  { x: 920, color: C.olive },
]);
const MEDAL_Y = 352;
const MEDAL_R = 88;

function paintLockup(k, st) {
  const g = k.g;
  const s = st.lockup;
  ground(k, SCENE_GROUND.lockup, DESIGN_H + 40, C.paper);
  letter(k, ON_SCREEN.kicker, 640, 104, { face: FACES.brush, weight: 400, px: 72, plate: k.accent, align: 'center', seed: 33 });
  letter(k, ON_SCREEN.title, 640, 182, { face: FACES.sans, weight: 900, px: 62, plate: C.mustard, align: 'center', seed: 34 });
  // the boat in its sunburst, floating on the sea band
  sunRays(g, 190, 556, 24, 96, 156, 0.1, C.mustard, 0.75);
  cel(k, oval(190, 556, 96, 96, 56), { fill: C.paperLight, seed: 971 });
  const sea = [[-20, DESIGN_H + 20]];
  for (let x = -20; x <= DESIGN_W + 20; x += 4) sea.push([x, 614 - Math.abs(Math.sin((x * Math.PI) / 40)) * 10]);
  sea.push([DESIGN_W + 20, DESIGN_H + 20]);
  fillPoly(g, sea, C.blue);
  inkLine(k, sea.slice(1, -1), { seed: 972, breaks: 0.12, weight: 1, taper: false });
  boat(k, 190, 610, 0.5, 120);
  const wave = [];
  for (let x = 40; x <= DESIGN_W - 40; x += 6) wave.push([x, 668 + 5 * Math.sin(x / 22)]);
  inkLine(k, wave, { seed: 973, breaks: 0.4, weight: 0.8, color: C.blueDark, taper: false });
  [[420, 690], [760, 652], [980, 700], [600, 702]].forEach(([x, y], i) => sparkle4(g, x, y, 10, i * 0.4, C.paperLight));
  // the dock the fisherman stands on
  cel(k, box(1010, 596, 290, 18, 3), { fill: C.rope, seed: 974 });
  for (const px of [1040, 1190]) cel(k, box(px, 612, 16, 80), { fill: tone(C.rope, C.ink, 0.35), seed: 975 + px });
  fisherman(k, s.fisher);
  // arrows between medallions draw on, then the row
  for (let i = 0; i < 2; i++) {
    const a = [MEDALS[i].x + MEDAL_R * 0.95, MEDAL_Y - 40];
    const b = [MEDALS[i + 1].x - MEDAL_R * 1.05, MEDAL_Y - 40];
    const pr = s.arrows[i];
    if (pr <= 0) continue;
    const pts = [];
    for (let q = 0; q <= 16; q++) {
      const u = (q / 16) * pr;
      pts.push([lerp(a[0], b[0], u), a[1] - Math.sin(u * Math.PI) * 26]);
    }
    for (let q = 0; q + 1 < pts.length; q += 2) inkLine(k, [pts[q], pts[q + 1]], { seed: 980 + q + i * 40, breaks: 0, weight: 0.9 });
    if (pr >= 1) cel(k, [[b[0] + 6, b[1]], [b[0] - 16, b[1] - 11], [b[0] - 12, b[1] + 1], [b[0] - 18, b[1] + 12]], { fill: k.accent, seed: 990 + i, breaks: 0, weight: 0.8 });
  }
  const icons = [
    (q, r) => compass(q, 0, 6, r * 0.5, HEADING, 360),
    (q, r) => lamp(q, -r * 0.12, 4, r * 0.62, 420),
    (q, r) => boatReturn(q, 0, 0, r * 0.95),
  ];
  MEDALS.forEach((m, i) => {
    const sc = s.medals[i];
    medallion(k, m.x, MEDAL_Y, MEDAL_R, m.color, i + 1, icons[i], sc, 1000 + i * 10);
    if (sc <= 0) return;
    g.save();
    g.translate(m.x, 0);
    const info = ON_SCREEN.steps[i];
    letter(k, info.label, 0, 498, { face: FACES.sans, weight: 700, px: 34, align: 'center' });
    const t = letter(k, info.detail, info.degree ? -6 : 0, 538, { face: FACES.digits, weight: 400, px: 26, align: 'center' });
    if (info.degree) degreeRing(k, t.x0 + t.width, 538, 26);
    g.restore();
  });
}

const PAINTERS = { hook: paintHook, step: paintStep, lockup: paintLockup };

/** Paint one full frame of the film for a given state (a pure function of that state). */
export function paintFrame(g, size, st) {
  const [W, H] = size;
  const k = makePen(g, st);
  g.save();
  g.scale(W / DESIGN_W, H / DESIGN_H);
  PAINTERS[st.layers.base](k, st);
  const over = st.layers.over;
  if (over) {
    g.save();
    g.beginPath();
    if (over.kind === 'iris') g.arc(over.cx, over.cy, over.r, 0, TAU);
    else g.rect(-20, over.edge, DESIGN_W + 40, DESIGN_H - over.edge + 40);
    g.clip();
    PAINTERS[over.scene](k, st);
    g.restore();
    if (over.kind === 'iris') inkLine(k, oval(over.cx, over.cy, over.r, over.r, 96), { closed: true, seed: 1201, weight: 1.4, breaks: 0.1 });
    else {
      fillPoly(g, box(-20, over.edge - 40, DESIGN_W + 40, 40), C.mustard);
      inkLine(k, [[-30, over.edge], [DESIGN_W + 30, over.edge]], { seed: 1202, weight: 1.4, breaks: 0.05, taper: false });
      inkLine(k, [[-30, over.edge - 40], [DESIGN_W + 30, over.edge - 40]], { seed: 1203, weight: 1, breaks: 0.2, taper: false });
    }
  }
  g.restore();
}

// ---------------------------------------------------------------- print finish (pixel pass)

function printMaps(w, h) {
  const n = w * h;
  const scale = w / DESIGN_W;
  const mottle = new Float32Array(n);
  const tooth = new Float32Array(n);
  const corner = new Float32Array(n);
  const cx = w / 2;
  const cy = h * 0.48;
  const inv = 1 / (cx * cx + cy * cy);
  const cellW = Math.max(2, 7 * scale);
  const blot = Math.max(2, 42 * scale);
  for (let y = 0, q = 0; y < h; y++) {
    const rowShift = Math.floor(hash1d(y, 515) * 11);
    for (let x = 0; x < w; x++, q++) {
      mottle[q] = (fbm2d(x / blot, y / blot, { octaves: 3, seed: 37 }) - 0.5) * 1.8 + (hash2d(x, y, 71) - 0.5) * 0.5;
      const fleck = hash2d(Math.floor((x + rowShift) / cellW), y, 913);
      tooth[q] = hash2d(x, y, 4441) > 0.993 ? 0.7 : fleck > 0.86 ? -(fleck - 0.86) / 0.14 : 0;
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      corner[q] = (dx * dx + dy * dy) * inv;
    }
  }
  return { mottle, tooth, corner };
}

function printFinish(rgba, w, h, st, maps) {
  const p = st.params;
  const out = new Uint8ClampedArray(rgba.length);
  // The tooth lives in the paint: it travels with this drawing's colour-cel register and is re-inked per drawing.
  const ox = Math.round((st.register.dx * w) / DESIGN_W) + Math.floor(hash1d(st.drawing, 613) * 9) - 4;
  const oy = Math.round((st.register.dy * h) / DESIGN_H) + Math.floor(hash1d(st.drawing, 617) * 9) - 4;
  const gm = p.grainAmount * 110;
  const gt = p.grainAmount * 260;
  const v = p.vignette;
  const { mottle, tooth, corner } = maps;
  for (let y = 0, q = 0; y < h; y++) {
    const row = ((((y - oy) % h) + h) % h) * w;
    for (let x = 0; x < w; x++, q++) {
      const i = q * 4;
      const r = rgba[i];
      const g = rgba[i + 1];
      const b = rgba[i + 2];
      const paint = clamp((0.299 * r + 0.587 * g + 0.114 * b - 62) / 34, 0, 1);
      const d = mottle[q] * gm + tooth[row + ((((x - ox) % w) + w) % w)] * gt * paint;
      const c = corner[q] * v;
      out[i] = (r + d) * (1 - c * 0.75);
      out[i + 1] = (g + d) * (1 - c * 0.95);
      out[i + 2] = (b + d) * (1 - c * 1.25);
      out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let state = null;
  const maps = new Map();
  return {
    apply(frame, dt = 0) {
      state = evaluate(ctx, params, frame, dt).styleState;
    },
    object: {
      applyPostToCanvas: true,
      renderCanvas(ctx2d, size, externalState = null) {
        paintFrame(ctx2d, size, externalState ?? state ?? evaluate(ctx, params, 0, 0).styleState);
      },
      /** Print finish for any RGBA frame: paper mottling, dry-brush tooth riding the colour cel, warm vignette. */
      process(rgba, size) {
        if (!state) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
        const [w, h] = checkRgba(rgba, size, CARD_ID);
        const key = `${w}x${h}`;
        if (!maps.has(key)) maps.set(key, printMaps(w, h));
        return printFinish(rgba, w, h, state, maps.get(key));
      },
    },
    dispose() {
      state = null;
      maps.clear();
    },
  };
}
