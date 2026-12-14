// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 engraving 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/engraving/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/burin-hatch-plate comp implementation:
// 10 s pure-code copperplate "北冥 · 鲲图第九版" — every tone is a family of swelling burin lines on bare paper,
// lettering is cut glyph by glyph, hand washes arrive last — plus a pure-JS hatched-line print filter for any RGBA frame.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeOutCubic, lerp, paperGrain, smoothstep, TAU, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import {
  BODY_BELLY, BODY_TOP, bodyPoint, bodyProfile, CARD_ID, COPPER_END, CUT_PLAN, evaluate, EYE_R, EYE_SV,
  FIRST_CUT, firstCutPath, PARAMS_SPEC, POSTER_SEC, resampleEven, ROUNDELS, SHEET_H, SHEET_W, SKIFF_AT,
  spineFrame, WASHES,
} from './evaluate.mjs';

/** Tone (0 light … 1 dark) at which the first, crossing and third line families switch on. */
export const FAMILY_THRESHOLDS = Object.freeze([0.11, 0.47, 0.73]);
/** One light for the whole plate, upper left, slightly toward the viewer (screen x right, y down, z out). */
const LIGHT = (() => {
  const v = [-0.5, -0.62, 0.6];
  const l = Math.hypot(...v);
  return Object.freeze(v.map((c) => c / l));
})();

const PLATE_MARK = Object.freeze({ x0: 40, y0: 28, x1: 1240, y1: 692 });
const BORDER = Object.freeze({ x0: 64, y0: 50, x1: 1216, y1: 670, gap: 5 });
const PAPER_TEX = 1.5;

const WASH_TINTS = Object.freeze({
  body: ['#6f8e86', 0.46],
  belly: ['#d8b685', 0.5],
  fins: ['#8797a6', 0.4],
  eyeR: ['#c48f3e', 0.7],
  sea: ['#8eb1a5', 0.38],
});

// ---------------------------------------------------------------- burin lines

/** Width along one burin line (u = 0 entry … 1 lift): enters on a hair, bites to full depth, lifts out to a point. */
export function burinSwell(u) {
  const x = clamp(u, 0, 1);
  const bite = smoothstep(0, 0.3, x);
  const lift = 1 - smoothstep(0.8, 1, x);
  return 0.12 + 0.88 * Math.pow(bite * lift, 0.75);
}

function prepLine(pts, widths) {
  const n = pts.length;
  const xs = new Float32Array(n), ys = new Float32Array(n), hw = new Float32Array(n);
  const nx = new Float32Array(n), ny = new Float32Array(n);
  let len = 0;
  for (let i = 0; i < n; i++) {
    xs[i] = pts[i][0];
    ys[i] = pts[i][1];
    hw[i] = Math.max(0, widths[i]) * 0.5;
    if (i) len += Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]);
  }
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    const dx = xs[b] - xs[a], dy = ys[b] - ys[a];
    const l = Math.hypot(dx, dy) || 1;
    nx[i] = -dy / l;
    ny[i] = dx / l;
  }
  return { n, xs, ys, hw, nx, ny, len, t0: 0, dur: 0.1, key: 0 };
}

/** A swelling line through pts: width(i, u) gives the full width before the swell; gain scales the whole line. */
function swellLine(pts, widthAt, gain = 1) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = cum[cum.length - 1] || 1;
  return prepLine(pts, pts.map((_, i) => widthAt(i, cum[i] / L) * burinSwell(cum[i] / L) * gain));
}

/** A constant-profile line (lettering, ruled borders, leaders): no swell, flat ends. */
function plainLine(pts, widths) {
  return prepLine(pts, Array.isArray(widths) ? widths : pts.map(() => widths));
}

/** Append one line's outline, cut up to progress p, to the current path; wk scales its width. */
function traceLine(g, L, p, wk = 1, ox = 0, oy = 0) {
  const { n, xs, ys, nx, ny, hw } = L;
  let last = n - 1;
  let tipX = 0, tipY = 0, tip = false;
  if (p < 1) {
    const fpos = p * (n - 1);
    last = Math.floor(fpos);
    if (last < n - 1) {
      const u = fpos - last;
      tipX = xs[last] + (xs[last + 1] - xs[last]) * u;
      tipY = ys[last] + (ys[last + 1] - ys[last]) * u;
      tip = true;
    }
  }
  g.moveTo(xs[0] + nx[0] * hw[0] * wk + ox, ys[0] + ny[0] * hw[0] * wk + oy);
  for (let i = 1; i <= last; i++) g.lineTo(xs[i] + nx[i] * hw[i] * wk + ox, ys[i] + ny[i] * hw[i] * wk + oy);
  if (tip) g.lineTo(tipX + ox, tipY + oy);
  for (let i = last; i >= 0; i--) g.lineTo(xs[i] - nx[i] * hw[i] * wk + ox, ys[i] - ny[i] * hw[i] * wk + oy);
  g.closePath();
}

function lineProgress(L, t) {
  if (t >= L.t0 + L.dur) return 1;
  return t <= L.t0 ? 0 : (t - L.t0) / L.dur;
}

/** Fill every line cut by time t as one path (all outlines share one winding, so overlaps never cancel). */
function inkLines(g, lines, t, wk = 1, ox = 0, oy = 0) {
  g.beginPath();
  for (const L of lines) {
    const p = lineProgress(L, t);
    if (p > 0) traceLine(g, L, p, wk, ox, oy);
  }
  g.fill();
}

/** Spread a group over its window at constant burin speed, swept in key order, many lines running at once. */
function schedule(lines, win, speed, minDur = 0.05) {
  if (!lines.length) return lines;
  const span = win.t1 - win.t0;
  const order = lines.map((L, i) => i).sort((a, b) => lines[a].key - lines[b].key || a - b);
  const n = order.length;
  order.forEach((idx, rank) => {
    const L = lines[idx];
    L.dur = clamp(L.len / speed, minDur, span * 0.75);
    L.t0 = win.t0 + (span - L.dur) * (n > 1 ? rank / (n - 1) : 0);
  });
  return lines;
}

/** Split a sampled pass into runs where keep() holds, each run one swelling line. */
function cutRuns(out, samples, keep, widthOf, key, gain) {
  let run = [];
  const flush = () => {
    if (run.length >= 3) {
      const pts = run.map((r) => [r[0], r[1]]);
      const L = swellLine(pts, (i) => widthOf(run[i][2]), gain);
      if (L.len > 2.5) {
        L.key = key;
        out.push(L);
      }
    }
    run = [];
  };
  for (const smp of samples) {
    if (keep(smp)) run.push(smp);
    else flush();
  }
  flush();
}

function toneWidth(thr, wMin, wMax) {
  return (tone) => wMin + (wMax - wMin) * Math.pow(smoothstep(thr, 1, tone), 0.85);
}

// ---------------------------------------------------------------- small geometry helpers

function arcPts(cx, cy, rx, ry, a0, a1, n = 24) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return out;
}

function circlePoly(cx, cy, r, n = 48) {
  const out = [];
  for (let i = 0; i < n; i++) out.push([cx + r * Math.cos((i / n) * TAU), cy + r * Math.sin((i / n) * TAU)]);
  return out;
}

function quad(a, c, b, u) {
  const m = 1 - u;
  return [m * m * a[0] + 2 * m * u * c[0] + u * u * b[0], m * m * a[1] + 2 * m * u * c[1] + u * u * b[1]];
}

function catmull(pts, steps = 6) {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let k = 0; k < steps; k++) {
      const t = k / steps, t2 = t * t, t3 = t2 * t;
      out.push([0, 1].map((d) => 0.5 * ((2 * p1[d]) + (-p0[d] + p2[d]) * t + (2 * p0[d] - 5 * p1[d] + 4 * p2[d] - p3[d]) * t2
        + (-p0[d] + 3 * p1[d] - 3 * p2[d] + p3[d]) * t3)));
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function inPoly(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Occlusion map: which part is on top at each sheet pixel (later parts cover earlier ones). */
function makeCover(w, h) {
  return { w, h, id: new Uint8Array(w * h) };
}
function paintCover(cover, poly, id) {
  const { w, h } = cover;
  let y0 = Infinity, y1 = -Infinity;
  for (const p of poly) {
    y0 = Math.min(y0, p[1]);
    y1 = Math.max(y1, p[1]);
  }
  const xsI = [];
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(h - 1, Math.ceil(y1)); y++) {
    const yc = y + 0.5;
    xsI.length = 0;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[j], b = poly[i];
      if ((a[1] <= yc && b[1] > yc) || (b[1] <= yc && a[1] > yc)) xsI.push(a[0] + ((yc - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
    }
    xsI.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xsI.length; k += 2) {
      for (let x = Math.max(0, Math.ceil(xsI[k] - 0.5)); x <= Math.min(w - 1, Math.floor(xsI[k + 1] - 0.5)); x++) cover.id[y * w + x] = id;
    }
  }
}
function coverAt(cover, x, y, ox = 0, oy = 0) {
  const xi = Math.floor(x + ox), yi = Math.floor(y + oy);
  if (xi < 0 || yi < 0 || xi >= cover.w || yi >= cover.h) return 0;
  return cover.id[yi * cover.w + xi];
}

// ---------------------------------------------------------------- roman capitals, cut glyph by glyph

// Cap height 1, baseline y = 0, cap line y = −1. 'S' stem, 'h' hairline, 'c' curve with vertical stress.
const STEM = 0.13;
const HAIR = 0.034;
const G = {};
{
  const ln = (x0, y0, x1, y1, w) => ({ pts: [[x0, y0], [x1, y1]], w });
  const arc = (cx, cy, rx, ry, a0, a1, w = 'c') => ({ pts: arcPts(cx, cy, rx, ry, a0, a1, 22), w });
  const path = (w, ...parts) => ({ pts: parts.flat(), w });
  const ser = (x, y, half = 0.1) => ln(x - half, y, x + half, y, 'h');
  G.A = { w: 0.76, s: [ln(0.05, 0, 0.38, -1, 'h'), ln(0.38, -1, 0.71, 0, 'S'), ln(0.18, -0.32, 0.58, -0.32, 'h'), ser(0.05, 0, 0.09), ser(0.71, 0, 0.1)] };
  G.B = { w: 0.64, s: [ln(0.1, 0, 0.1, -1, 'S'), path('c', [[0.1, -1], [0.36, -1]], arcPts(0.36, -0.76, 0.2, 0.24, -90, 90, 18), [[0.1, -0.52]]),
    path('c', [[0.1, -0.52], [0.39, -0.52]], arcPts(0.39, -0.26, 0.23, 0.26, -90, 90, 18), [[0.1, 0]]), ln(0, -1, 0.1, -1, 'h'), ln(0, 0, 0.1, 0, 'h')] };
  G.C = { w: 0.7, s: [arc(0.39, -0.5, 0.32, 0.5, -40, -320), ln(0.635, -0.86, 0.635, -0.68, 'h'), ln(0.635, -0.32, 0.635, -0.14, 'h')] };
  G.D = { w: 0.75, s: [ln(0.1, 0, 0.1, -1, 'S'), path('c', [[0.1, -1], [0.35, -1]], arcPts(0.35, -0.5, 0.32, 0.5, -90, 90, 24), [[0.1, 0]]), ln(0, -1, 0.1, -1, 'h'), ln(0, 0, 0.1, 0, 'h')] };
  G.E = { w: 0.6, s: [ln(0.1, 0, 0.1, -1, 'S'), ln(0.1, -1, 0.54, -1, 'h'), ln(0.54, -1, 0.54, -0.82, 'h'), ln(0.1, -0.52, 0.44, -0.52, 'h'),
    ln(0.44, -0.6, 0.44, -0.44, 'h'), ln(0.1, 0, 0.57, 0, 'h'), ln(0.57, 0, 0.57, -0.2, 'h'), ln(0, -1, 0.1, -1, 'h'), ln(0, 0, 0.1, 0, 'h')] };
  G.F = { w: 0.57, s: [ln(0.1, 0, 0.1, -1, 'S'), ln(0.1, -1, 0.54, -1, 'h'), ln(0.54, -1, 0.54, -0.82, 'h'), ln(0.1, -0.52, 0.44, -0.52, 'h'),
    ln(0.44, -0.6, 0.44, -0.44, 'h'), ln(0, -1, 0.1, -1, 'h'), ser(0.1, 0, 0.11)] };
  G.G = { w: 0.75, s: [arc(0.39, -0.5, 0.32, 0.5, -40, -330), ln(0.67, -0.44, 0.67, -0.05, 'S'), ln(0.55, -0.44, 0.79, -0.44, 'h'), ln(0.635, -0.86, 0.635, -0.68, 'h')] };
  G.H = { w: 0.8, s: [ln(0.1, 0, 0.1, -1, 'S'), ln(0.7, 0, 0.7, -1, 'S'), ln(0.1, -0.52, 0.7, -0.52, 'h'), ser(0.1, 0), ser(0.1, -1), ser(0.7, 0), ser(0.7, -1)] };
  G.I = { w: 0.3, s: [ln(0.15, 0, 0.15, -1, 'S'), ser(0.15, 0), ser(0.15, -1)] };
  G.K = { w: 0.74, s: [ln(0.1, 0, 0.1, -1, 'S'), ln(0.13, -0.38, 0.64, -1, 'h'), ln(0.32, -0.6, 0.69, 0, 'S'), ser(0.1, 0), ser(0.1, -1), ln(0.54, -1, 0.76, -1, 'h'), ln(0.58, 0, 0.8, 0, 'h')] };
  G.L = { w: 0.58, s: [ln(0.1, 0, 0.1, -1, 'S'), ln(0.1, 0, 0.55, 0, 'h'), ln(0.55, 0, 0.55, -0.2, 'h'), ser(0.1, -1), ln(0, 0, 0.1, 0, 'h')] };
  G.M = { w: 0.94, s: [ln(0.08, 0, 0.08, -1, 'h'), ln(0.08, -1, 0.47, 0, 'S'), ln(0.47, 0, 0.86, -1, 'h'), ln(0.86, -1, 0.86, 0, 'S'), ser(0.08, 0, 0.08), ln(0, -1, 0.08, -1, 'h'), ln(0.86, -1, 0.95, -1, 'h'), ser(0.86, 0, 0.1)] };
  G.N = { w: 0.8, s: [ln(0.09, 0, 0.09, -1, 'h'), ln(0.09, -1, 0.71, 0, 'S'), ln(0.71, 0, 0.71, -1, 'h'), ser(0.09, 0, 0.08), ln(0, -1, 0.09, -1, 'h'), ser(0.71, -1, 0.08)] };
  G.O = { w: 0.8, s: [arc(0.4, -0.5, 0.34, 0.5, -90, 270)] };
  G.P = { w: 0.63, s: [ln(0.1, 0, 0.1, -1, 'S'), path('c', [[0.1, -1], [0.38, -1]], arcPts(0.38, -0.74, 0.22, 0.26, -90, 90, 18), [[0.1, -0.48]]), ser(0.1, 0, 0.11), ln(0, -1, 0.1, -1, 'h')] };
  G.R = { w: 0.68, s: [...G.P.s, ln(0.33, -0.48, 0.64, 0, 'S'), ln(0.56, 0, 0.73, 0, 'h')] };
  G.S = { w: 0.58, s: [path('c', arcPts(0.29, -0.75, 0.22, 0.25, -15, -270, 20), arcPts(0.29, -0.25, 0.24, 0.25, -90, 165, 22)),
    ln(0.505, -0.86, 0.505, -0.7, 'h'), ln(0.055, -0.3, 0.055, -0.12, 'h')] };
  G.T = { w: 0.7, s: [ln(0.35, 0, 0.35, -1, 'S'), ln(0.02, -1, 0.68, -1, 'h'), ln(0.02, -1, 0.02, -0.82, 'h'), ln(0.68, -1, 0.68, -0.82, 'h'), ser(0.35, 0, 0.11)] };
  G.U = { w: 0.78, s: [ln(0.1, -1, 0.1, -0.34, 'S'), arc(0.39, -0.34, 0.29, 0.34, 180, 90), arc(0.39, -0.34, 0.29, 0.34, 90, 0, 'h'), ln(0.68, -0.34, 0.68, -1, 'h'), ser(0.1, -1), ser(0.68, -1, 0.08)] };
  G.W = { w: 1.1, s: [ln(0.03, -1, 0.29, 0, 'S'), ln(0.29, 0, 0.55, -1, 'h'), ln(0.55, -1, 0.81, 0, 'S'), ln(0.81, 0, 1.07, -1, 'h'), ser(0.03, -1, 0.08), ser(0.55, -1, 0.08), ser(1.07, -1, 0.08)] };
  G.X = { w: 0.74, s: [ln(0.06, -1, 0.68, 0, 'S'), ln(0.67, -1, 0.07, 0, 'h'), ser(0.06, -1, 0.09), ser(0.68, 0, 0.1), ser(0.67, -1, 0.09), ser(0.07, 0, 0.09)] };
  G.Y = { w: 0.74, s: [ln(0.06, -1, 0.37, -0.46, 'S'), ln(0.68, -1, 0.37, -0.46, 'h'), ln(0.37, -0.46, 0.37, 0, 'S'), ser(0.06, -1, 0.09), ser(0.68, -1, 0.09), ser(0.37, 0, 0.11)] };
  G['0'] = { w: 0.6, s: [arc(0.3, -0.5, 0.24, 0.5, -90, 270)] };
  G['1'] = { w: 0.44, s: [ln(0.24, 0, 0.24, -1, 'S'), ln(0.24, -1, 0.09, -0.86, 'h'), ln(0.1, 0, 0.38, 0, 'h')] };
  G['2'] = { w: 0.58, s: [arc(0.29, -0.72, 0.23, 0.28, -170, 22), ln(0.503, -0.615, 0.05, 0, 'S'), ln(0.05, 0, 0.55, 0, 'h'), ln(0.55, 0, 0.55, -0.16, 'h')] };
  G['3'] = { w: 0.58, s: [path('c', arcPts(0.28, -0.75, 0.21, 0.25, -160, 90, 18), arcPts(0.28, -0.26, 0.25, 0.26, -90, 160, 20))] };
  // a dot is a ring whose width equals its radius twice over, so it closes to a solid disc
  const dot = (cx, cy) => ({ pts: arcPts(cx, cy, 0.055, 0.055, 0, 360, 14), w: 'd' });
  G['.'] = { w: 0.26, s: [dot(0.13, -0.06)] };
  G[','] = { w: 0.26, s: [dot(0.13, -0.06), ln(0.15, -0.02, 0.07, 0.15, 'h')] };
  G['·'] = { w: 0.32, s: [dot(0.16, -0.48)] };
  G[' '] = { w: 0.3, s: [] };
}
export const GLYPH_SET = Object.freeze(Object.keys(G).join(''));

function strokeWidths(pts, kind, cap, weight = 1) {
  const stem = Math.max(1.0, STEM * weight * cap), hair = Math.max(0.45, HAIR * (0.6 + 0.4 * weight) * cap);
  if (kind === 'S') return pts.map(() => stem);
  if (kind === 'h') return pts.map(() => hair);
  if (kind === 'd') return pts.map(() => Math.max(0.9, 0.108 * cap));
  return pts.map((_, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return hair + (stem - hair) * Math.pow(Math.abs((b[1] - a[1]) / l), 1.6);
  });
}

/**
 * Lay out one line of capitals as cut lines. Each glyph is cut stroke by stroke; glyphs follow left to right.
 * Returns the lines (already scheduled inside [t0, t1]) and the measured width.
 */
function letterLine(text, x, baseline, cap, { align = 'left', track = 0.12, oblique = false, weight = 1, t0 = 0, t1 = 1 } = {}) {
  const chars = [...text.toUpperCase()].filter((c) => G[c]);
  const adv = chars.map((c) => (G[c].w + track) * cap);
  const width = adv.reduce((a, b) => a + b, 0) - track * cap;
  let pen = align === 'center' ? x - width / 2 : align === 'right' ? x - width : x;
  const out = [];
  const nG = Math.max(1, chars.filter((c) => c !== ' ').length);
  const per = Math.min(0.2, (t1 - t0) / Math.max(1, nG * 0.55));
  let gi = 0;
  chars.forEach((c, ci) => {
    const glyph = G[c];
    if (glyph.s.length) {
      const g0 = t0 + (nG > 1 ? ((t1 - t0 - per) * gi) / (nG - 1) : 0);
      const sd = per / glyph.s.length;
      glyph.s.forEach((st, si) => {
        const pts = st.pts.map(([gx, gy]) => [pen + (gx - (oblique ? gy * 0.22 : 0)) * cap, baseline + gy * cap]);
        const dense = pts.length === 2 ? resampleEven(pts, 1.5) : pts;
        const L = plainLine(dense, strokeWidths(dense, st.w, cap, weight));
        L.t0 = g0 + si * sd;
        L.dur = sd;
        out.push(L);
      });
      gi++;
    }
    pen += adv[ci];
  });
  return { lines: out, width };
}

// ---------------------------------------------------------------- the kun

const PART = Object.freeze({ BODY: 1, TAIL: 2, DORSAL: 3, PELVIC: 4, ANAL: 5, PECT: 6, EYE: 7 });
const SPINE_LEN = (() => {
  let L = 0;
  let prev = bodyPoint(0, 0);
  for (let i = 1; i <= 400; i++) {
    const p = bodyPoint(i / 400, 0);
    L += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
    prev = p;
  }
  return L;
})();
const PECT_SHADOW = bodyPoint(0.29, -0.58);

function kunTone(s, v, x, y) {
  const fr = spineFrame(s);
  const nz = Math.sqrt(Math.max(0, 1 - v * v * 0.96));
  const lit = Math.max(0, v * (fr.nx * LIGHT[0] + fr.ny * LIGHT[1]) + nz * LIGHT[2]);
  let tone = 1 - lit;
  tone += 0.24 * smoothstep(0.15, 0.95, v);
  tone -= 0.24 * smoothstep(-0.1, -0.65, v) * (1 - smoothstep(-0.8, -0.98, v));
  tone -= 0.3 * Math.exp(-(((v - 0.42) / 0.13) ** 2)) * smoothstep(0.04, 0.22, s) * (1 - smoothstep(0.82, 0.96, s));
  tone += 0.14 * smoothstep(0.7, 1.0, s);
  tone += 0.22 * smoothstep(0.86, 1.0, Math.abs(v));
  tone += 0.2 * Math.exp(-(((s - 0.232) / 0.022) ** 2)) * (1 - smoothstep(0.6, 0.95, Math.abs(v)));
  const dx = (x - PECT_SHADOW[0]) / 44, dy = (y - PECT_SHADOW[1]) / 17;
  tone += 0.28 * Math.exp(-(dx * dx + dy * dy));
  return clamp(tone, 0, 1);
}

/** A fin as a fan of rays from base(kf) to edge(kf), each ray a gentle quadratic. */
function makeFan(base, edge, bend) {
  const ray = (kf, r) => {
    const b = base(kf), e = edge(kf);
    const dx = e[0] - b[0], dy = e[1] - b[1];
    const c = [(b[0] + e[0]) / 2 - dy * bend, (b[1] + e[1]) / 2 + dx * bend];
    return quad(b, c, e, r);
  };
  const poly = [];
  for (let i = 0; i <= 16; i++) poly.push(ray(0, i / 16));
  for (let i = 1; i <= 40; i++) poly.push(ray(i / 40, 1));
  for (let i = 15; i >= 0; i--) poly.push(ray(1, i / 16));
  for (let i = 39; i > 0; i--) poly.push(ray(i / 40, 0));
  let edgeLen = 0;
  for (let i = 1; i <= 40; i++) {
    const a = ray((i - 1) / 40, 1), b = ray(i / 40, 1);
    edgeLen += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  const b0 = base(0.5), e0 = edge(0.5);
  return { ray, poly, edgeLen, rayLen: Math.hypot(e0[0] - b0[0], e0[1] - b0[1]) };
}

function buildFins() {
  const root = spineFrame(1);
  const R = [root.x, root.y];
  const at = (dx, dy) => [R[0] + dx, R[1] + dy];
  const tTop = bodyPoint(0.975, 0.97), tBot = bodyPoint(0.975, -0.97);
  const U = at(118, -94), Nn = at(62, 4), D = at(110, 90), C1 = at(92, -36), C2 = at(90, 40);
  const tail = makeFan(
    (kf) => [lerp(tTop[0], tBot[0], kf), lerp(tTop[1], tBot[1], kf)],
    (kf) => (kf < 0.5 ? quad(U, C1, Nn, kf * 2) : quad(Nn, C2, D, kf * 2 - 1)),
    0.05,
  );
  const lean = (s, ang) => {
    const f = spineFrame(s);
    return [f.nx * Math.cos(ang) + f.tx * Math.sin(ang), f.ny * Math.cos(ang) + f.ty * Math.sin(ang)];
  };
  const dorsal = makeFan(
    (kf) => bodyPoint(lerp(0.36, 0.64, kf), 0.93),
    (kf) => {
      const s = lerp(0.36, 0.64, kf);
      const b = bodyPoint(s, 0.93);
      const d = lean(s, 0.62);
      const hgt = (kf < 0.1 ? lerp(24, 58, kf / 0.1) : 58 - 40 * ((kf - 0.1) / 0.9) ** 0.75) * (1 - 0.05 * Math.abs(Math.sin(Math.PI * kf * 11)));
      return [b[0] + d[0] * hgt, b[1] + d[1] * hgt];
    },
    0.05,
  );
  const fanAt = (s0, s1, v0, v1, a0, a1, l0, l1, bend) => {
    const c = bodyPoint((s0 + s1) / 2, (v0 + v1) / 2);
    return makeFan(
      (kf) => bodyPoint(lerp(s0, s1, kf), lerp(v0, v1, kf)),
      (kf) => {
        const a = lerp(a0, a1, kf), l = lerp(l0, l1, kf);
        return [c[0] + Math.cos(a) * l, c[1] + Math.sin(a) * l];
      },
      bend,
    );
  };
  return {
    tail,
    dorsal,
    pect: fanAt(0.205, 0.238, -0.36, -0.52, 0.42, 1.12, 70, 44, 0.08),
    pelvic: fanAt(0.45, 0.52, -0.9, -0.96, 0.78, 0.34, 46, 32, 0.07),
    anal: fanAt(0.72, 0.8, -0.9, -0.96, 0.7, 0.28, 40, 28, 0.06),
  };
}

const FIN_TONE = Object.freeze({
  tail: (kf, r) => 0.16 + 0.4 * (1 - r) ** 1.4 + 0.3 * smoothstep(0.45, 1, kf),
  dorsal: (kf, r) => 0.2 + 0.38 * (1 - r) ** 1.3 + 0.16 * kf,
  pect: (kf, r) => 0.12 + 0.3 * (1 - r) + 0.28 * kf,
  pelvic: (kf, r) => 0.36 + 0.34 * (1 - r),
  anal: (kf, r) => 0.36 + 0.32 * (1 - r),
});

function bodyOutlinePoly() {
  const poly = [];
  for (let i = 0; i <= 120; i++) poly.push(bodyPoint(i / 120, 1));
  for (let i = 120; i >= 0; i--) poly.push(bodyPoint(i / 120, -1));
  return poly;
}

/** Build every line of the kun into the given buckets (keyed by cutting group). */
function buildKun(p, B) {
  const sp = p.hatchSpacing, gain = p.swellGain;
  const [thr1, thr2, thr3] = FAMILY_THRESHOLDS;
  const fins = buildFins();
  const cover = makeCover(SHEET_W, SHEET_H);
  const body = bodyOutlinePoly();
  const eyeC = bodyPoint(EYE_SV[0], EYE_SV[1]);
  paintCover(cover, fins.tail.poly, PART.TAIL);
  paintCover(cover, fins.dorsal.poly, PART.DORSAL);
  paintCover(cover, fins.pelvic.poly, PART.PELVIC);
  paintCover(cover, fins.anal.poly, PART.ANAL);
  paintCover(cover, body, PART.BODY);
  paintCover(cover, fins.pect.poly, PART.PECT);
  paintCover(cover, circlePoly(eyeC[0], eyeC[1], EYE_R + 1.2, 36), PART.EYE);

  const onBody = (smp) => coverAt(cover, smp[0], smp[1]) === PART.BODY;

  // --- first family: contour lines along the body (v = const), thinned where the form narrows
  const ds = 2.4 / SPINE_LEN;
  const w1 = toneWidth(thr1, 0.24, 1.95);
  const kTop = Math.floor(0.975 / (sp / BODY_TOP)), kBot = Math.floor(0.975 / (sp / BODY_BELLY));
  for (let k = -kBot; k <= kTop; k++) {
    const v = k >= 0 ? (k * sp) / BODY_TOP : (k * sp) / BODY_BELLY;
    const samples = [];
    for (let s = 0.003; s <= 0.999; s += ds) {
      const [x, y] = bodyPoint(s, v);
      const f = bodyProfile(s);
      const m = f < 0.62 ? 2 ** Math.ceil(Math.log2(0.62 / Math.max(f, 0.04))) : 1;
      samples.push([x, y, kunTone(s, v, x, y), Math.abs(k) % m === 0]);
    }
    cutRuns(B.pass1, samples, (q) => q[3] && q[2] > thr1 && onBody(q), w1, -v, gain);
  }

  // --- second family: crossing lines around the girth (s = const, slight lean), only in half-tone and shadow
  const w2 = toneWidth(thr2, 0.22, 1.45);
  for (let s0 = 0.012; s0 < 1; s0 += (sp * 1.12) / SPINE_LEN) {
    const samples = [];
    for (let v = 0.985; v >= -0.985;) {
      const s = s0 + 0.05 * v;
      if (s > 0 && s < 1) {
        const [x, y] = bodyPoint(s, v);
        samples.push([x, y, kunTone(s, v, x, y)]);
      } else samples.push([0, 0, 0]);
      v -= 2.2 / ((v >= 0 ? BODY_TOP : BODY_BELLY) * Math.max(bodyProfile(clamp(s, 0, 1)), 0.08));
    }
    cutRuns(B.pass2, samples, (q) => q[2] > thr2 && onBody(q), w2, s0, gain);
  }

  // --- third family: diagonals for the deepest darks
  const w3 = toneWidth(thr3, 0.2, 1.05);
  for (let c = -80; c < SPINE_LEN + 80; c += sp * 1.7) {
    const samples = [];
    for (let v = 0.985; v >= -0.985;) {
      const s = (c + v * 58) / SPINE_LEN;
      if (s > 0 && s < 1) {
        const [x, y] = bodyPoint(s, v);
        samples.push([x, y, kunTone(s, v, x, y)]);
      } else samples.push([0, 0, 0]);
      v -= 2.2 / ((v >= 0 ? BODY_TOP : BODY_BELLY) * Math.max(bodyProfile(clamp(s, 0, 1)), 0.08));
    }
    cutRuns(B.pass3, samples, (q) => q[2] > thr3 && onBody(q), w3, c, gain);
  }

  // --- scales: each one's free hind edge, with inner arcs where the tone is deep
  const rowStep = 0.16;
  for (let j = 0, v = -0.86; v <= 0.87; v += rowStep, j++) {
    for (let s = 0.236 + (j % 2 ? 6.75 / SPINE_LEN : 0); s <= 0.955; s += 13.5 / SPINE_LEN) {
      const c = bodyPoint(s, v);
      if (coverAt(cover, c[0], c[1]) !== PART.BODY) continue;
      const f = spineFrame(s);
      const tone = kunTone(s, v, c[0], c[1]);
      const r = 7.6 * Math.sqrt(Math.max(bodyProfile(s), 0.1));
      const rings = [[1, 0.06], [0.64, 0.5], [0.34, 0.74]];
      for (const [k, th] of rings) {
        if (tone <= th) continue;
        const samples = [];
        for (let a = -1.45; a <= 1.451; a += 0.18) {
          const x = c[0] + r * k * (Math.cos(a) * f.tx + Math.sin(a) * f.nx);
          const y = c[1] + r * k * (Math.cos(a) * f.ty + Math.sin(a) * f.ny);
          samples.push([x, y, tone]);
        }
        cutRuns(B.pass2, samples, onBody, toneWidth(th, 0.22, k === 1 ? 1.25 : 0.9), s, gain);
      }
    }
  }

  // --- lateral line: a row of short dashes
  for (let s = 0.24; s < 0.97; s += 7 / SPINE_LEN) {
    const pts = [];
    for (let q = 0; q <= 4; q++) {
      const ss = s + (q / 4) * (3.6 / SPINE_LEN);
      pts.push(bodyPoint(ss, 0.06 + 0.03 * Math.sin(ss * 9)));
    }
    if (pts.every((q) => coverAt(cover, q[0], q[1]) === PART.BODY)) {
      const L = swellLine(pts, () => 1.25, gain);
      L.key = s;
      B.pass3.push(L);
    }
  }

  // --- outlines, cut in several runs that pinch where one hands over to the next
  const outlineRun = (v, s0, s1, w) => {
    const pts = [];
    for (let i = 0; i <= 80; i++) pts.push(bodyPoint(lerp(s0, s1, i / 80), v));
    return swellLine(resampleEven(pts, 2.5), () => w);
  };
  const first = plainLine(firstCutPath(), firstCutPath().map((_, i, a) => 1.55 * burinSwell(i / (a.length - 1))));
  first.t0 = FIRST_CUT.t0;
  first.dur = FIRST_CUT.t1 - FIRST_CUT.t0;
  B.fixed.push(first);
  const belly1 = outlineRun(-1, 0, 0.25, 2.4);
  belly1.key = 0;
  B.precut.push(belly1);
  for (const [v, s0, s1, w] of [[1, 0.355, 0.7, 1.6], [1, 0.68, 1.0, 1.5], [-1, 0.235, 0.6, 2.5], [-1, 0.585, 1.0, 2.3]]) {
    const L = outlineRun(v, s0, s1, w);
    L.key = s0;
    B.outline.push(L);
  }
  // gill cover and the line in front of it
  const gill = [];
  for (let v = 0.82; v >= -0.86; v -= 0.04) gill.push(bodyPoint(0.17 + 0.05 * Math.cos(v * 1.25), v));
  const gL = swellLine(gill, (i) => 0.7 + 1.5 * smoothstep(0.5, -0.6, 0.82 - i * 0.04));
  gL.key = 0.2;
  B.outline.push(gL);
  const pre = [];
  for (let v = 0.5; v >= -0.66; v -= 0.04) pre.push(bodyPoint(0.135 + 0.035 * Math.cos(v * 1.4), v));
  const pL = swellLine(pre, () => 0.85, gain);
  pL.key = -2;
  B.pass1.push(pL);
  // mouth, nostril, barbels, eye
  const mouth = swellLine(catmull([bodyPoint(0.003, -0.08), bodyPoint(0.024, -0.25), bodyPoint(0.052, -0.36)], 8), () => 1.5);
  mouth.key = 1;
  B.precut.push(mouth);
  const m = bodyPoint(0.052, -0.36);
  const barbel1 = swellLine(catmull([m, [m[0] - 4, m[1] + 14], [m[0], m[1] + 31], [m[0] + 12, m[1] + 45], [m[0] + 28, m[1] + 51], [m[0] + 37, m[1] + 46]], 8), () => 1.6);
  barbel1.key = 2;
  B.precut.push(barbel1);
  const lip = bodyPoint(0.012, -0.2);
  const barbel2 = swellLine(catmull([lip, [lip[0] - 12, lip[1] + 8], [lip[0] - 16, lip[1] + 20], [lip[0] - 10, lip[1] + 30], [lip[0] - 2, lip[1] + 34]], 8), () => 1.3);
  barbel2.key = 3;
  B.outline.push(barbel2);
  const nos = bodyPoint(0.035, 0.42);
  const nL = swellLine(arcPts(nos[0], nos[1], 2.6, 2.2, 160, 380, 10), () => 0.9);
  nL.key = 4;
  B.outline.push(nL);
  // eye ring heavier toward the shadow, iris ring, pupil cut in three crossing families with a bare highlight
  const ring = arcPts(eyeC[0], eyeC[1], EYE_R, EYE_R, -135, 225, 36);
  const eyeRing = swellLine(ring, (i, u) => 1.0 + 0.9 * (0.5 + 0.5 * Math.cos(u * TAU - Math.PI)));
  eyeRing.key = 0;
  B.precut.push(eyeRing);
  const iris = plainLine(arcPts(eyeC[0], eyeC[1], 6.6, 6.6, 0, 360, 30), 0.55);
  iris.key = 0;
  B.pass1.push(iris);
  const hl = [eyeC[0] - 1.9, eyeC[1] - 2.0];
  for (const [ang, step] of [[0.4, 1.0], [1.5, 1.05], [-0.7, 1.1]]) {
    const ca = Math.cos(ang), sa = Math.sin(ang);
    for (let o = -4.3; o <= 4.3; o += step) {
      const samples = [];
      for (let q = -4.5; q <= 4.5; q += 0.5) {
        const x = eyeC[0] + ca * q - sa * o, y = eyeC[1] + sa * q + ca * o;
        samples.push([x, y, 1]);
      }
      cutRuns(B.pass3, samples, (q) => Math.hypot(q[0] - eyeC[0], q[1] - eyeC[1]) < 4.4 && Math.hypot(q[0] - hl[0], q[1] - hl[1]) > 1.7,
        () => 0.62, o, 1);
    }
  }

  // --- fins: outline edge and main rays, fine rays (first family), concentric crossing lines (second family)
  const finIds = { tail: PART.TAIL, dorsal: PART.DORSAL, pect: PART.PECT, pelvic: PART.PELVIC, anal: PART.ANAL };
  for (const [name, fin] of Object.entries(fins)) {
    const id = finIds[name];
    const tone = FIN_TONE[name];
    const onFin = (q) => coverAt(cover, q[0], q[1]) === id;
    const edge = [];
    for (let i = 0; i <= 60; i++) edge.push(fin.ray(i / 60, 1));
    const eL = swellLine(edge, (i, u) => 1.0 + 0.4 * u);
    eL.key = 0;
    B.fins.push(eL);
    const lead = [];
    for (let i = 0; i <= 24; i++) lead.push(fin.ray(0, i / 24));
    cutRuns(B.fins, lead.map((q) => [q[0], q[1], 1]), onFin, () => 1.3, 0, 1);
    const nFine = Math.max(6, Math.round(fin.edgeLen / (sp * 1.05)));
    for (let i = 1; i < nFine; i++) {
      const kf = i / nFine;
      const main = i % 3 === 0;
      const samples = [];
      for (let r = 0; r <= 1.0001; r += 2.2 / Math.max(fin.rayLen, 8)) {
        const [x, y] = fin.ray(kf, Math.min(r, 0.995));
        samples.push([x, y, tone(kf, r)]);
      }
      if (main) cutRuns(B.fins, samples, onFin, (tn) => 0.55 + 0.8 * tn, kf, gain);
      else cutRuns(B.pass1, samples, (q) => q[2] > thr1 + 0.06 && onFin(q), toneWidth(thr1 + 0.06, 0.2, 0.95), kf + 10, gain);
    }
    for (let r = 0.04; r < 0.97; r += (sp * 1.3) / Math.max(fin.rayLen, 8)) {
      const samples = [];
      const n = Math.max(8, Math.round(fin.edgeLen / 2.4));
      for (let i = 0; i <= n; i++) {
        const [x, y] = fin.ray(i / n, r);
        samples.push([x, y, tone(i / n, r)]);
      }
      cutRuns(B.pass2, samples, (q) => q[2] > thr2 && onFin(q), toneWidth(thr2, 0.2, 0.85), r + 10, gain);
    }
  }

  return {
    cover,
    polys: {
      body,
      belly: (() => {
        const q = [];
        for (let i = 0; i <= 80; i++) q.push(bodyPoint(lerp(0.03, 0.97, i / 80), -0.18 + 0.1 * Math.sin(i / 7)));
        for (let i = 80; i >= 0; i--) q.push(bodyPoint(lerp(0.03, 0.97, i / 80), -1));
        return q;
      })(),
      fins: [fins.tail.poly, fins.dorsal.poly, fins.pect.poly, fins.pelvic.poly, fins.anal.poly],
      eye: circlePoly(eyeC[0], eyeC[1], 6.6, 24),
    },
    eye: eyeC,
  };
}

// ---------------------------------------------------------------- the skiff and the two roundels (local ±100)

function skiffShapes() {
  const hullTop = (x) => 16 - 9 * (x / 65) ** 2;
  const hullBot = (x) => 16 + 18 * Math.max(0, 1 - (x / 65) ** 2) ** 0.8;
  const hull = [];
  for (let x = -65; x <= 65; x += 5) hull.push([x, hullTop(x)]);
  for (let x = 65; x >= -65; x -= 5) hull.push([x, hullBot(x)]);
  return {
    hullTop,
    hullBot,
    hull,
    sail: [[8, -76], [54, -66], [58, 6], [10, 8]],
    man: [[-41, -6], [-28, -6], [-25, 14], [-44, 14]],
    hat: [[-46, -13], [-22, -13], [-34, -25]],
  };
}

/** The skiff's own lines (hull, mast, battened sail, fisherman), in local units. */
function buildSkiffFigure(sp, gain) {
  const S = skiffShapes();
  const out = { outline: [], hatch: [], sail: [], man: [] };
  const top = [], bot = [];
  for (let x = -65; x <= 65; x += 2.5) {
    top.push([x, S.hullTop(x)]);
    bot.push([x, S.hullBot(x)]);
  }
  out.outline.push(swellLine(top, () => 1.7), swellLine(bot, () => 2.4));
  for (let q = 0.12; q < 0.98; q += sp / 20) {
    const samples = [];
    for (let x = -64; x <= 64; x += 2.2) samples.push([x, lerp(S.hullTop(x), S.hullBot(x), q), 0.3 + 0.6 * q]);
    cutRuns(out.hatch, samples, (s) => s[2] > 0.3, (tn) => 0.3 + 1.3 * (tn - 0.3), q, gain);
  }
  for (const q of [0.36, 0.68]) {
    const pts = [];
    for (let x = -60; x <= 60; x += 3) pts.push([x, lerp(S.hullTop(x), S.hullBot(x), q)]);
    out.outline.push(swellLine(pts, () => 1.1));
  }
  out.outline.push(plainLine(resampleEven([[4, 15], [4, -82]], 2), (() => {
    const n = resampleEven([[4, 15], [4, -82]], 2).length;
    return Array.from({ length: n }, (_, i) => lerp(2.4, 1.1, i / (n - 1)));
  })()));
  const sail = S.sail;
  const edgePt = (a, b, u) => [lerp(a[0], b[0], u), lerp(a[1], b[1], u)];
  out.sail.push(swellLine(resampleEven([...sail, sail[0]], 2), () => 1.3));
  for (let i = 1; i <= 5; i++) {
    const u = i / 6;
    const a = edgePt(sail[0], sail[3], u), b = edgePt(sail[1], sail[2], u);
    out.sail.push(swellLine(catmull([a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 2.5], b], 8), () => 1.5));
  }
  for (let u = 0.08; u < 0.97; u += sp / 46) {
    const a = edgePt(sail[0], sail[1], u), b = edgePt(sail[3], sail[2], u);
    const samples = [];
    for (let q = 0; q <= 1; q += 0.04) samples.push([lerp(a[0], b[0], q), lerp(a[1], b[1], q), 0.18 + 0.5 * u + 0.1 * Math.sin(q * 19)]);
    cutRuns(out.sail, samples, (s) => s[2] > FAMILY_THRESHOLDS[0], toneWidth(FAMILY_THRESHOLDS[0], 0.22, 0.9), u, gain);
  }
  out.man.push(swellLine(resampleEven([...S.hat, S.hat[0]], 1.5), () => 1.1));
  for (let o = -10; o <= 10; o += 2.2) out.man.push(plainLine([[-34 + o * 0.5 - 6, -14], [-34 + o * 0.3, -22]].map((q) => q), 0.5));
  out.man.push(plainLine(arcPts(-34, -9, 3.2, 3.2, 0, 360, 14), 0.8));
  out.man.push(swellLine(resampleEven([...S.man, S.man[0]], 1.5), () => 1.2));
  for (let o = 0; o < 20; o += 1.6) out.man.push(plainLine([[lerp(-41, -44, o / 20), -6 + o], [lerp(-28, -25, o / 20), -6 + o]], 0.75));
  out.man.push(swellLine(resampleEven([[-30, -2], [-84, -46]], 2), () => 1.1));
  out.man.push(plainLine(catmull([[-84, -46], [-87, -10], [-88, 30]], 8), 0.4));
  return out;
}

/** Content lines of the two roundels in local units, each line scheduled on a 0..1 recut clock. */
function buildRoundels(p) {
  const sp = p.hatchSpacing, gain = p.swellGain;
  const [thr1, thr2] = FAMILY_THRESHOLDS;
  const sched = (lines, a, b, key = (L) => L.key) => {
    lines.forEach((L) => { L.key = key(L); });
    return schedule(lines, { t0: a, t1: b }, 420, 0.04);
  };

  // FIG. 1, the eye: skin in concentric lines, socket rim, iris striations, cross-cut pupil, a bare window of light
  const skin = [], cross = [], rim = [], iris = [], pupil = [];
  const darkDir = Math.PI / 4;
  const skinTone = (a, r) => clamp(0.34 + 0.36 * Math.cos(a - darkDir) + 0.16 * ((r - 64) / 32), 0, 1);
  for (let r = 66; r < 99; r += sp) {
    const samples = [];
    for (let a = -Math.PI; a <= Math.PI; a += 2.2 / r) samples.push([Math.cos(a) * r, Math.sin(a) * r, skinTone(a, r), a]);
    cutRuns(skin, samples, (q) => q[2] > thr1, toneWidth(thr1, 0.3, 1.6), r, gain);
  }
  for (let a = -Math.PI; a < Math.PI; a += (sp * 1.15) / 80) {
    const samples = [];
    for (let r = 63; r <= 99; r += 2) samples.push([Math.cos(a) * r, Math.sin(a) * r, skinTone(a, r)]);
    cutRuns(cross, samples, (q) => q[2] > thr2, toneWidth(thr2, 0.25, 1.1), a, gain);
  }
  rim.push(swellLine(arcPts(0, 0, 62, 62, -180, 180, 90), (i, u) => 1.6 + 1.6 * (0.5 + 0.5 * Math.cos(u * TAU - Math.PI - darkDir))));
  rim.push(plainLine(arcPts(0, 0, 56, 56, 0, 360, 80), 0.9), plainLine(arcPts(0, 0, 30, 30, 0, 360, 50), 0.9));
  for (let a = 0; a < TAU; a += (2.6 * Math.PI) / 180) {
    const tn = clamp(0.3 + 0.32 * Math.cos(a - darkDir) + 0.18 * (hash2d(Math.round(a * 100), 3, 61) - 0.5), 0, 1);
    const samples = [];
    for (let r = 31; r <= 55; r += 1.5) samples.push([Math.cos(a) * r, Math.sin(a) * r, tn]);
    cutRuns(iris, samples, (q) => Math.hypot(q[0] + 30, q[1] + 28) > 10 && q[2] > 0.12, toneWidth(0.12, 0.35, 1.35), a, gain);
  }
  for (const [ang, step, w] of [[0.44, 2.5, 1.5], [1.48, 2.7, 1.25], [-0.68, 2.9, 1.0]]) {
    const ca = Math.cos(ang), sa = Math.sin(ang);
    for (let o = -29; o <= 29; o += step) {
      const samples = [];
      for (let q = -30; q <= 30; q += 1.5) samples.push([ca * q - sa * o, sa * q + ca * o, 1]);
      cutRuns(pupil, samples, (s) => Math.hypot(s[0], s[1]) < 29 && Math.hypot((s[0] + 9) / 1.15, s[1] + 10) > 7.5 && Math.hypot(s[0] - 9, s[1] - 9) > 2.6, () => w, o, 1);
    }
  }
  const eyeLines = [
    ...sched(rim, 0.0, 0.32),
    ...sched(skin, 0.1, 0.62),
    ...sched(iris, 0.25, 0.75, (L) => Math.atan2(L.ys[0], L.xs[0])),
    ...sched(pupil, 0.45, 0.94),
    ...sched(cross, 0.55, 1.0),
  ];

  // FIG. 2, the skiff: ruled sky with a white halo round the figure, broken water lines, the figure itself
  const S = skiffShapes();
  const halo = makeCover(200, 200);
  const dil = (poly, d) => poly.map(([x, y]) => [x + 100 + Math.sign(x - 10) * d, y + 100 + Math.sign(y + 20) * d]);
  paintCover(halo, dil(S.hull, 7), 1);
  paintCover(halo, dil(S.sail, 7), 1);
  paintCover(halo, dil([...S.man, ...S.hat], 7), 1);
  paintCover(halo, [[96, 10], [112, 10], [112, 118], [96, 118]], 1);
  const ground = [], water = [];
  for (let y = -93; y < 24; y += 4.0) {
    const samples = [];
    for (let x = -100; x <= 100; x += 2) samples.push([x, y, 1]);
    cutRuns(ground, samples, (q) => Math.hypot(q[0], q[1]) < 95 && coverAt(halo, q[0], q[1], 100, 100) === 0, () => 0.62, y, 1);
  }
  let row = 0;
  for (let y = 27; y < 98; y += 4.6, row++) {
    let x = -100 + hash2d(row, 1, 77) * 20;
    while (x < 100) {
      const len = 16 + 30 * hash2d(row, Math.round(x), 79);
      const samples = [];
      for (let q = 0; q <= len; q += 2) {
        const xx = x + q;
        const under = Math.abs(xx) < 60 && y < 48 ? 0.35 : 0;
        samples.push([xx, y + 1.3 * Math.sin(xx / 5.4 + row * 1.7), clamp(0.25 + 0.55 * ((y - 27) / 70) + under, 0, 1)]);
      }
      cutRuns(water, samples, (q) => Math.hypot(q[0], q[1]) < 95, toneWidth(0.1, 0.4, 1.7), y, gain);
      x += len + 4 + 8 * hash2d(row, Math.round(x), 83);
    }
  }
  const fig = buildSkiffFigure(sp, gain);
  const skiffLines = [
    ...sched(ground, 0.0, 0.42, (L) => L.ys[0]),
    ...sched(water, 0.12, 0.6),
    ...sched(fig.outline, 0.2, 0.55, (L) => L.xs[0]),
    ...sched(fig.hatch, 0.35, 0.8),
    ...sched(fig.sail, 0.4, 0.9),
    ...sched(fig.man, 0.45, 0.98, (L) => -L.ys[0]),
  ];
  return { eye: eyeLines, skiff: skiffLines, skiffFigure: fig };
}

// ---------------------------------------------------------------- plate furniture: border, compass, scale bar

function buildFurniture(p, B) {
  const sp = p.hatchSpacing;
  const { x0, y0, x1, y1, gap } = BORDER;
  const rule = (a, b, w) => plainLine(resampleEven([a, b], 3), w);
  const sides = [
    [[x0, y0], [x1, y0]], [[x1, y0], [x1, y1]], [[x1, y1], [x0, y1]], [[x0, y1], [x0, y0]],
  ];
  sides.forEach(([a, b], i) => {
    const L = rule(a, b, 2.0);
    L.key = i;
    B.border.push(L);
    const inset = (q) => [q[0] + (q[0] < 640 ? gap : -gap), q[1] + (q[1] < 360 ? gap : -gap)];
    const H = rule(inset(a), inset(b), 0.6);
    H.key = i + 0.5;
    B.border.push(H);
  });

  // compass star: eight points, each split into a cut (shaded) half and a bare half
  const C = [1116, 214];
  const ringR = 42;
  const compass = [];
  compass.push(plainLine(arcPts(C[0], C[1], ringR, ringR, 0, 360, 72), 1.1), plainLine(arcPts(C[0], C[1], ringR - 3.2, ringR - 3.2, 0, 360, 72), 0.5));
  for (let i = 0; i < 36; i++) {
    const a = (i / 36) * TAU;
    compass.push(plainLine([[C[0] + Math.cos(a) * (ringR - 3.2), C[1] + Math.sin(a) * (ringR - 3.2)], [C[0] + Math.cos(a) * ringR, C[1] + Math.sin(a) * ringR]], i % 9 === 0 ? 0.9 : 0.45));
  }
  const longTris = [];
  const points = [];
  for (let i = 0; i < 8; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 4;
    const len = i % 2 ? 32 : 56, hwid = i % 2 ? 6.5 : 9.5;
    const tip = [C[0] + Math.cos(a) * len, C[1] + Math.sin(a) * len];
    const bl = [C[0] + Math.cos(a - Math.PI / 2) * hwid, C[1] + Math.sin(a - Math.PI / 2) * hwid];
    const br = [C[0] + Math.cos(a + Math.PI / 2) * hwid, C[1] + Math.sin(a + Math.PI / 2) * hwid];
    points.push({ long: !(i % 2), tip, bl, br });
    if (!(i % 2)) longTris.push([C, tip, bl], [C, tip, br]);
  }
  for (const pt of [...points.filter((q) => !q.long), ...points.filter((q) => q.long)]) {
    const blocked = (x, y) => !pt.long && longTris.some((tri) => inPoly(tri, x, y));
    for (let q = 0.06; q < 1; q += 1.9 / 9.5) {
      const a = [lerp(C[0], pt.br[0], q), lerp(C[1], pt.br[1], q)];
      const samples = [];
      for (let u = 0; u <= 1; u += 0.04) samples.push([lerp(a[0], pt.tip[0], u), lerp(a[1], pt.tip[1], u), 1]);
      cutRuns(compass, samples, (s) => !blocked(s[0], s[1]), () => 0.75, q, 1);
    }
    for (const [a, b] of [[pt.bl, pt.tip], [pt.tip, pt.br], [C, pt.tip]]) {
      const samples = resampleEven([a, b], 1.5).map((s) => [s[0], s[1], 1]);
      cutRuns(compass, samples, (s) => !blocked(s[0], s[1]), () => (pt.long ? 1.0 : 0.8), 2, 1);
    }
  }
  compass.push(plainLine(arcPts(C[0], C[1], 4.2, 4.2, 0, 360, 20), 1.0));
  compass.forEach((L, i) => { L.key = i; });
  B.compass.push(...compass);
  B.compass.push(...letterLine('N', C[0], C[1] - 62, 11, { align: 'center', t0: 5.35, t1: 5.5 }).lines.map((L) => Object.assign(L, { fixed: true })));

  // scale bar: three segments, alternate ones cut solid with close lines
  const bx = 1010, by = 584, seg = 60, bh = 7;
  const bar = [];
  bar.push(plainLine(resampleEven([[bx, by], [bx + 3 * seg, by]], 3), 0.9), plainLine(resampleEven([[bx, by + bh], [bx + 3 * seg, by + bh]], 3), 0.9));
  for (let i = 0; i <= 3; i++) bar.push(plainLine([[bx + i * seg, by - 4], [bx + i * seg, by + bh]], 0.9));
  for (const i of [0, 2]) {
    for (let x = bx + i * seg + 1.2; x < bx + (i + 1) * seg; x += Math.max(1.6, sp * 0.45)) bar.push(plainLine([[x, by + 0.6], [x, by + bh - 0.6]], 0.8));
  }
  bar.forEach((L, i) => { L.key = i; });
  B.scaleBar.push(...bar);
  ['0', '1', '2', '3'].forEach((d, i) => {
    B.scaleBar.push(...letterLine(d, bx + i * seg, by - 8, 8, { align: 'center', t0: 5.5 + i * 0.06, t1: 5.62 + i * 0.06 }).lines.map((L) => Object.assign(L, { fixed: true })));
  });
}

// ---------------------------------------------------------------- the whole plate

/** Every cut line of the plate, scheduled. Pure: usable in Node for tests, in the page for rendering. */
export function buildPlate(params) {
  const p = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, params);
  const B = {
    fixed: [], precut: [], outline: [], fins: [], pass1: [], pass2: [], pass3: [], border: [], compass: [], scaleBar: [],
  };
  const kun = buildKun(p, B);
  buildFurniture(p, B);
  const rd = buildRoundels(p);

  // the tiny skiff, drawn at the fish's own scale beside it
  const tiny = [];
  const k = 0.16;
  for (const L of [...rd.skiffFigure.outline, ...rd.skiffFigure.sail.slice(0, 6), ...rd.skiffFigure.man.slice(-3)]) {
    const pts = [];
    const ws = [];
    for (let i = 0; i < L.n; i++) {
      pts.push([SKIFF_AT[0] + L.xs[i] * k, SKIFF_AT[1] + L.ys[i] * k]);
      ws.push(Math.max(0.5, L.hw[i] * 2 * k));
    }
    const T = plainLine(pts, ws);
    T.key = pts[0][0];
    tiny.push(T);
  }
  for (const dy of [7, 9.5]) {
    const T = swellLine(resampleEven([[SKIFF_AT[0] - 14 + dy, SKIFF_AT[1] + dy], [SKIFF_AT[0] + 14 - dy * 0.4, SKIFF_AT[1] + dy]], 1.2), () => 0.7);
    T.key = 99;
    tiny.push(T);
  }

  const main = [
    ...B.fixed,
    ...schedule(B.precut, CUT_PLAN.precut, 300),
    ...schedule(B.outline, CUT_PLAN.outline, 520),
    ...schedule(B.fins, CUT_PLAN.fins, 420),
    ...schedule(B.pass1, CUT_PLAN.pass1, 700),
    ...schedule(B.pass2, CUT_PLAN.pass2, 520),
    ...schedule([...B.pass3, ...tiny], CUT_PLAN.pass3, 520),
    ...schedule(B.border, CUT_PLAN.border, 1400),
    ...schedule(B.compass.filter((L) => !L.fixed), CUT_PLAN.compass, 260),
    ...B.compass.filter((L) => L.fixed),
    ...schedule(B.scaleBar.filter((L) => !L.fixed), CUT_PLAN.scaleBar, 300),
    ...B.scaleBar.filter((L) => L.fixed),
  ];

  // lettering
  const T = CUT_PLAN;
  const text = (s, x, y, cap, o) => main.push(...letterLine(s, x, y, cap, o).lines);
  text('THE GREAT FISH KUN.', 640, 108, 30, { align: 'center', track: 0.2, weight: 1.75, t0: T.title.t0, t1: T.title.t1 - 0.22 });
  text('PISCIS IMMENSUS', 640, 131, 11.5, { align: 'center', track: 0.14, oblique: true, t0: T.title.t1 - 0.3, t1: T.title.t1 });
  text('FISHES OF THE NORTHERN DARK', 84, 80, 8, { track: 0.24, weight: 1.25, t0: T.header.t0, t1: T.header.t1 - 0.1 });
  text('PL. IX.', 1198, 82, 13, { align: 'right', track: 0.16, weight: 1.45, t0: T.header.t0 + 0.2, t1: T.header.t1 });
  text('HOW MANY THOUSAND LI, NONE CAN TELL', 640, 653, 10, { align: 'center', track: 0.16, oblique: true, t0: T.caption.t0, t1: T.caption.t1 });
  text('THOUSANDS OF LI', 1100, 606, 7.5, { align: 'center', track: 0.14, oblique: true, t0: 5.62, t1: 5.8 });
  text('BEIMING DEL.', 66, 684, 6.5, { track: 0.14, oblique: true, t0: T.credits.t0, t1: T.credits.t1 - 0.2 });
  text('CODE SCULP.', 1214, 684, 6.5, { align: 'right', track: 0.14, oblique: true, t0: T.credits.t0 + 0.2, t1: T.credits.t1 });

  // roundel labels, leaders and figure numbers on the sheet
  const labels = [['FIG. 1 · THE EYE', 'OCULUS'], ['FIG. 2 · A SKIFF', 'AT THE SAME SCALE']];
  ROUNDELS.forEach((r, i) => {
    const yl = r.to[1] + r.R + 24;
    text(labels[i][0], r.to[0], yl, 10, { align: 'center', track: 0.2, weight: 1.4, t0: r.label[0], t1: r.label[1] - 0.15 });
    text(labels[i][1], r.to[0], yl + 16, 8.5, { align: 'center', track: 0.14, oblique: true, t0: r.label[1] - 0.2, t1: r.label[1] });
    const from = i === 0 ? kun.eye : SKIFF_AT;
    const dx = from[0] - r.to[0], dy = from[1] - r.to[1];
    const d = Math.hypot(dx, dy);
    const rim = [r.to[0] + (dx / d) * r.R, r.to[1] + (dy / d) * r.R];
    const start = [from[0] - (dx / d) * (i === 0 ? EYE_R + 3 : 13), from[1] - (dy / d) * (i === 0 ? EYE_R + 3 : 13)];
    const L = plainLine(resampleEven([start, rim], 2), 0.8);
    L.t0 = r.leader[0];
    L.dur = r.leader[1] - r.leader[0];
    main.push(L);
    const dot = plainLine(arcPts(start[0], start[1], 0.9, 0.9, 0, 360, 10), 1.4);
    dot.t0 = r.leader[0];
    dot.dur = 0.05;
    main.push(dot);
    text(String(i + 1), start[0] - 3 + (i === 0 ? -8 : 0), start[1] - 6 + (i === 0 ? -4 : -2), 8, { oblique: true, t0: r.leader[1] - 0.06, t1: r.leader[1] + 0.06 });
  });

  return {
    main,
    guide: [...B.outline, ...B.fins],
    roundels: { eye: rd.eye, skiff: rd.skiff },
    polys: kun.polys,
    eye: kun.eye,
    stats: {
      lines: main.length,
      byGroup: Object.fromEntries(Object.entries(B).map(([kk, v]) => [kk, v.length])),
      lastCut: Math.max(...main.map((L) => L.t0 + L.dur)),
    },
  };
}

// ---------------------------------------------------------------- page-side drawing

function makeCanvas(g, w, h) {
  const doc = g?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  return null;
}

/** Laid paper in sheet space: mottling, fibres, laid and chain lines, a little foxing, plate tone inside the mark. */
function buildPaper(g, p) {
  const W = Math.round(SHEET_W * PAPER_TEX), H = Math.round(SHEET_H * PAPER_TEX);
  const c = makeCanvas(g, W, H);
  const x2 = c.getContext('2d');
  const img = x2.createImageData(W, H);
  const base = parseHexColor(p.paperColor, [237, 227, 199]);
  const spots = [];
  for (let i = 0; i < 34; i++) spots.push([hash2d(i, 1, 901) * SHEET_W, hash2d(i, 2, 901) * SHEET_H, 1.2 + 4.5 * hash2d(i, 3, 901) ** 2, 0.04 + 0.08 * hash2d(i, 4, 901)]);
  const pm = PLATE_MARK;
  for (let y = 0; y < H; y++) {
    const sy = y / PAPER_TEX;
    for (let x = 0; x < W; x++) {
      const sx = x / PAPER_TEX;
      let v = (valueNoise2d(sx * 0.0045, sy * 0.006, 911) - 0.5) * 8;
      v += paperGrain(sx, sy, { scale: 0.34, fiber: 0.55, seed: 913 }) * 3.6;
      v += 1.6 * Math.cos((sy / 6.3) * TAU) * (0.4 + 0.6 * valueNoise2d(sx * 0.03, sy * 0.01, 915));
      const cx = (sx % 150) - 75;
      v -= 2.4 * Math.exp(-(cx * cx) / 6);
      let mul = 1;
      if (sx > pm.x0 && sx < pm.x1 && sy > pm.y0 && sy < pm.y1) mul *= 0.972;
      for (const [fx, fy, fr, fa] of spots) {
        const d = Math.hypot(sx - fx, sy - fy);
        if (d < fr * 2.2) mul *= 1 - fa * Math.exp(-((d / fr) ** 2));
      }
      const o = (y * W + x) * 4;
      img.data[o] = clamp(Math.round((base[0] + v) * mul), 0, 255);
      img.data[o + 1] = clamp(Math.round((base[1] + v * 0.97) * mul * (mul < 0.99 ? 0.985 : 1)), 0, 255);
      img.data[o + 2] = clamp(Math.round((base[2] + v * 0.9) * mul * (mul < 0.99 ? 0.95 : 1)), 0, 255);
      img.data[o + 3] = 255;
    }
  }
  x2.putImageData(img, 0, 0);
  return c;
}

function buildGrain(g) {
  const c = makeCanvas(g, 96, 96);
  const x2 = c.getContext('2d');
  const img = x2.createImageData(96, 96);
  for (let i = 0; i < 96 * 96; i++) {
    const h = hash2d(i % 96, Math.floor(i / 96), 931);
    const n = valueNoise2d((i % 96) * 0.25, Math.floor(i / 96) * 0.25, 933);
    img.data[i * 4] = 70;
    img.data[i * 4 + 1] = 60;
    img.data[i * 4 + 2] = 55;
    img.data[i * 4 + 3] = h > 0.86 ? Math.round(120 * n) : Math.round(28 * n);
  }
  x2.putImageData(img, 0, 0);
  return c;
}

/** Copper polishing marks around the stretch the camera crosses (mirrored sheet units). */
function buildPolish() {
  const out = [];
  for (let i = 0; i < 520; i++) {
    const cx = 560 + hash2d(i, 1, 941) * 560, cy = 150 + hash2d(i, 2, 941) * 340;
    const r = 30 + 170 * hash2d(i, 3, 941);
    const a0 = hash2d(i, 4, 941) * TAU, span = 0.15 + 0.5 * hash2d(i, 5, 941);
    out.push({ cx, cy, r, a0, a1: a0 + span, light: hash2d(i, 6, 941) > 0.4 });
  }
  return out;
}

function setCamera(g, cam, W, H, k, mirror = false, dx = 0, dy = 0) {
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.translate(W / 2 + dx, H / 2 + dy);
  g.rotate(cam.roll || 0);
  g.scale(cam.s * k, cam.s * k);
  g.translate(-cam.cx, -cam.cy);
  if (mirror) {
    g.translate(SHEET_W, 0);
    g.scale(-1, 1);
  }
}

function toScreen(cam, W, H, k, x, y, mirror = false) {
  const mx = mirror ? SHEET_W - x : x;
  const u = (mx - cam.cx) * cam.s * k, v = (y - cam.cy) * cam.s * k;
  const c = Math.cos(cam.roll || 0), s = Math.sin(cam.roll || 0);
  return [W / 2 + u * c - v * s, H / 2 + u * s + v * c];
}

function tracePoly(g, poly) {
  g.moveTo(poly[0][0], poly[0][1]);
  for (let i = 1; i < poly.length; i++) g.lineTo(poly[i][0], poly[i][1]);
  g.closePath();
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  let plate = null;
  let env = null;

  function ensure(g, W, H, p) {
    if (!plate) plate = buildPlate(p);
    if (env && env.W === W && env.H === H) return env;
    const wash = makeCanvas(g, W, H);
    env = {
      W,
      H,
      paper: env?.paper ?? buildPaper(g, p),
      grain: env?.grain ?? buildGrain(g),
      polish: env?.polish ?? buildPolish(),
      wash,
      washG: wash.getContext('2d'),
    };
    return env;
  }

  // ------------------------------------------------ copper

  function drawCopper(g, st, cam, W, H, k, t) {
    const p = st.params;
    g.setTransform(1, 0, 0, 1, 0, 0);
    const base = g.createLinearGradient(0, 0, W, H);
    base.addColorStop(0, '#4d2310');
    base.addColorStop(0.45, '#95562f');
    base.addColorStop(0.6, '#a5653a');
    base.addColorStop(1, '#44200d');
    g.fillStyle = base;
    g.fillRect(0, 0, W, H);
    // the studio light pooled on the polished plate, with one soft diagonal sheen
    const glow = g.createRadialGradient(W * 0.68, H * 0.22, 0, W * 0.68, H * 0.22, W * 0.46);
    glow.addColorStop(0, 'rgba(255, 210, 160, 0.30)');
    glow.addColorStop(1, 'rgba(255, 210, 160, 0)');
    g.fillStyle = glow;
    g.fillRect(0, 0, W, H);
    const sheen = g.createLinearGradient(W * 0.42, 0, W * 0.78, H * 0.5);
    sheen.addColorStop(0, 'rgba(255, 232, 196, 0)');
    sheen.addColorStop(0.46, 'rgba(255, 232, 196, 0.05)');
    sheen.addColorStop(0.52, 'rgba(255, 236, 205, 0.2)');
    sheen.addColorStop(0.58, 'rgba(255, 232, 196, 0.05)');
    sheen.addColorStop(1, 'rgba(255, 232, 196, 0)');
    g.fillStyle = sheen;
    g.fillRect(0, 0, W, H);
    // polishing marks travel with the plate
    setCamera(g, cam, W, H, k, false);
    g.lineWidth = 0.6 / (cam.s * k);
    for (const light of [true, false]) {
      g.beginPath();
      for (const m of env.polish) {
        if (m.light !== light) continue;
        g.moveTo(m.cx + Math.cos(m.a0) * m.r, m.cy + Math.sin(m.a0) * m.r);
        g.arc(m.cx, m.cy, m.r, m.a0, m.a1);
      }
      g.strokeStyle = light ? 'rgba(255, 214, 172, 0.11)' : 'rgba(46, 16, 6, 0.12)';
      g.stroke();
    }
    // the design traced onto the plate before cutting: faint scratches the burin follows
    setCamera(g, cam, W, H, k, true);
    g.fillStyle = 'rgba(255, 222, 186, 0.16)';
    inkLines(g, plate.guide, Infinity, 0.3);
    // the grooves: bright burr toward the light, dark trough, warm glint on the far wall
    const lines = plate.main;
    const kk = cam.s * k;
    setCamera(g, cam, W, H, k, true, -0.55 * kk, -0.65 * kk);
    g.fillStyle = 'rgba(255, 228, 190, 0.85)';
    inkLines(g, lines, t, 1.25);
    setCamera(g, cam, W, H, k, true);
    g.fillStyle = '#26100a';
    inkLines(g, lines, t, 1.0);
    setCamera(g, cam, W, H, k, true, 0.22 * kk, 0.26 * kk);
    g.fillStyle = 'rgba(206, 128, 80, 0.75)';
    inkLines(g, lines, t, 0.32);
    g.setTransform(1, 0, 0, 1, 0, 0);
    const vig = g.createRadialGradient(W / 2, H / 2, H * 0.25, W / 2, H / 2, W * 0.72);
    vig.addColorStop(0, 'rgba(20, 6, 2, 0)');
    vig.addColorStop(1, 'rgba(20, 6, 2, 0.62)');
    g.fillStyle = vig;
    g.fillRect(0, 0, W, H);
    if (st.tip) drawBurin(g, st, cam, W, H, k);
    void p;
  }

  function drawBurin(g, st, cam, W, H, k) {
    const tip = st.tip;
    const T = toScreen(cam, W, H, k, tip.x, tip.y, true);
    const ahead = toScreen(cam, W, H, k, tip.x + tip.dx * 10, tip.y + tip.dy * 10, true);
    let dx = ahead[0] - T[0], dy = ahead[1] - T[1];
    const dl = Math.hypot(dx, dy) || 1;
    dx /= dl;
    dy /= dl;
    // the tool lies behind the point, turned a little off the line so the fresh groove stays visible
    const turn = 0.2;
    const ax = -dx * Math.cos(turn) + dy * Math.sin(turn), ay = -dy * Math.cos(turn) - dx * Math.sin(turn);
    const nx = -ay, ny = ax;
    const P = (along, side) => [T[0] + ax * along * k + nx * side * k, T[1] + ay * along * k + ny * side * k];
    const poly = (pts) => {
      g.beginPath();
      tracePoly(g, pts);
    };
    g.setTransform(1, 0, 0, 1, 0, 0);
    for (let i = 0; i < 4; i++) {
      g.fillStyle = 'rgba(18, 6, 2, 0.12)';
      const o = (10 + i * 4) * k;
      g.save();
      g.translate(o * 0.8, o);
      poly([P(4, 0), P(40, 13), P(330, 15), P(430, 62), P(470, 0), P(430, -62), P(330, -15), P(40, -13)]);
      g.fill();
      g.restore();
    }
    // handle and ferrule far back along the shaft
    g.fillStyle = '#6a3f22';
    g.beginPath();
    g.ellipse(...P(400, 0), 72 * k, 62 * k, Math.atan2(ay, ax), 0, TAU);
    g.fill();
    g.fillStyle = 'rgba(255, 214, 160, 0.22)';
    g.beginPath();
    g.ellipse(...P(385, -22), 34 * k, 18 * k, Math.atan2(ay, ax), 0, TAU);
    g.fill();
    g.strokeStyle = 'rgba(30, 14, 6, 0.5)';
    g.lineWidth = 1.2 * k;
    for (let i = -3; i <= 3; i++) {
      g.beginPath();
      g.moveTo(...P(350, i * 12));
      g.lineTo(...P(455, i * 14 + 4));
      g.stroke();
    }
    g.fillStyle = '#b48b3c';
    poly([P(300, 16), P(335, 18), P(335, -18), P(300, -16)]);
    g.fill();
    g.fillStyle = 'rgba(255, 238, 190, 0.6)';
    poly([P(300, -6), P(335, -7), P(335, -11), P(300, -10)]);
    g.fill();
    // lozenge steel shaft: lit face, shadow face, bright ridge
    g.fillStyle = '#cfd7de';
    poly([P(36, -12), P(305, -15), P(305, 0), P(36, 0)]);
    g.fill();
    g.fillStyle = '#2c3237';
    poly([P(36, 0), P(305, 0), P(305, 15), P(36, 12)]);
    g.fill();
    g.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    g.lineWidth = 1.4 * k;
    g.beginPath();
    g.moveTo(...P(40, -0.5));
    g.lineTo(...P(305, -0.5));
    g.stroke();
    // the bevelled face at the point
    g.fillStyle = '#9ba5ad';
    poly([T, P(36, -12), P(36, 12)]);
    g.fill();
    g.fillStyle = '#e8eef2';
    poly([T, P(36, -12), P(36, -3)]);
    g.fill();
    drawSwarf(g, st, T, dx, dy, k);
  }

  function drawSwarf(g, st, T, dx, dy, k) {
    // a narrowing copper ribbon curling up out of the groove ahead of the point, one edge catching the light
    const turns = st.swarf;
    const ux = dy, uy = -dx;
    const side = ux * LIGHT[0] + uy * LIGHT[1] > 0 ? 1 : -1;
    const pts = [];
    const n = Math.max(8, Math.round(turns * 26));
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * turns * TAU;
      const r = (3 + a * 1.25) * k;
      const c = (3 + a * 2.4) * k;
      const wob = 1 + 0.12 * Math.sin(a * 1.7 + turns);
      pts.push([
        T[0] + dx * (c + r * Math.sin(a) * wob) + ux * side * r * (1 - Math.cos(a)) * 0.85,
        T[1] + dy * (c + r * Math.sin(a) * wob) + uy * side * r * (1 - Math.cos(a)) * 0.85,
        a,
      ]);
    }
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const w = Math.max(0.8, (4.4 - (i / n) * 3)) * k;
      const lit = 0.5 + 0.5 * Math.cos(a[2] - 0.8);
      g.strokeStyle = `rgb(${Math.round(lerp(92, 246, lit))}, ${Math.round(lerp(42, 176, lit))}, ${Math.round(lerp(18, 120, lit))})`;
      g.lineWidth = w;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(a[0], a[1]);
      g.lineTo(b[0], b[1]);
      g.stroke();
    }
    g.lineCap = 'butt';
  }

  // ------------------------------------------------ paper

  function drawSheet(g, cam, W, H, k) {
    setCamera(g, cam, W, H, k);
    g.drawImage(env.paper, 0, 0, SHEET_W, SHEET_H);
    // plate mark: walls away from the light in shade, walls facing it catch a highlight
    const pm = PLATE_MARK;
    g.lineWidth = 1.3;
    g.strokeStyle = 'rgba(70, 52, 34, 0.32)';
    g.beginPath();
    g.moveTo(pm.x0, pm.y1);
    g.lineTo(pm.x0, pm.y0);
    g.lineTo(pm.x1, pm.y0);
    g.stroke();
    g.lineWidth = 3.5;
    g.strokeStyle = 'rgba(70, 52, 34, 0.07)';
    g.beginPath();
    g.moveTo(pm.x0 + 2.5, pm.y1 - 2);
    g.lineTo(pm.x0 + 2.5, pm.y0 + 2.5);
    g.lineTo(pm.x1 - 2, pm.y0 + 2.5);
    g.stroke();
    g.lineWidth = 1.6;
    g.strokeStyle = 'rgba(255, 252, 240, 0.7)';
    g.beginPath();
    g.moveTo(pm.x1, pm.y0);
    g.lineTo(pm.x1, pm.y1);
    g.lineTo(pm.x0, pm.y1);
    g.stroke();
  }

  function washTint(id, p) {
    if (id === 'sail') return [p.accentPigment, 0.78];
    return WASH_TINTS[id];
  }

  /** One hand wash: blooms from a touch point with a ragged wet front, spills a little, dries to a tide line. */
  function paintWash(wg, polys, id, q, p, seed, touch) {
    if (q <= 0) return;
    const [color, alpha0] = washTint(id, p);
    const alpha = alpha0 * p.washStrength;
    if (alpha <= 0) return;
    let maxD = 0;
    for (const poly of polys) for (const v of poly) maxD = Math.max(maxD, Math.hypot(v[0] - touch[0], v[1] - touch[1]));
    const rad = (maxD + 8) * Math.pow(easeOutCubic(q), 0.9);
    const front = [];
    for (let i = 0; i < 56; i++) {
      const a = (i / 56) * TAU;
      const rr = rad * (1 + 0.09 * (valueNoise2d(Math.cos(a) * 2.2 + seed, Math.sin(a) * 2.2, 951) - 0.5) * 2);
      front.push([touch[0] + Math.cos(a) * rr, touch[1] + Math.sin(a) * rr]);
    }
    const mx = (hash2d(seed, 1, 953) - 0.5) * 3.4, my = (hash2d(seed, 2, 953) - 0.3) * 2.6;
    wg.save();
    wg.beginPath();
    tracePoly(wg, front);
    wg.clip();
    wg.translate(mx, my);
    wg.globalAlpha = alpha;
    wg.fillStyle = color;
    wg.strokeStyle = color;
    wg.lineJoin = 'round';
    wg.lineWidth = 3.2;
    wg.beginPath();
    for (const poly of polys) tracePoly(wg, poly);
    wg.fill();
    wg.stroke();
    // uneven density: a second, partial layer in loose blotches
    wg.globalAlpha = alpha * 0.4;
    wg.beginPath();
    for (const poly of polys) tracePoly(wg, poly);
    wg.save();
    wg.clip();
    wg.beginPath();
    for (let i = 0; i < 7; i++) {
      const v = polys[0][Math.floor(hash2d(seed, i, 955) * polys[0].length)];
      wg.moveTo(v[0] + 40, v[1]);
      wg.arc(lerp(v[0], touch[0], 0.4), lerp(v[1], touch[1], 0.4), 18 + 30 * hash2d(seed, i, 957), 0, TAU);
    }
    wg.fill();
    wg.restore();
    // granulation
    wg.globalAlpha = 0.55 * p.washStrength;
    wg.globalCompositeOperation = 'source-atop';
    wg.fillStyle = env.grainPattern;
    wg.beginPath();
    for (const poly of polys) tracePoly(wg, poly);
    wg.fill();
    wg.globalCompositeOperation = 'source-over';
    // wet rim while it spreads, tide line once dry
    wg.globalAlpha = alpha * (q < 1 ? 0.55 * (1 - q) + 0.2 : 0.32);
    wg.lineWidth = q < 1 ? 3 : 1.3;
    wg.beginPath();
    if (q < 1) tracePoly(wg, front.map(([x, y]) => [x - mx, y - my]));
    else for (const poly of polys) tracePoly(wg, poly);
    wg.stroke();
    wg.restore();
  }

  function drawWashes(g, st, cam, W, H, k) {
    const p = st.params;
    const wg = env.washG;
    wg.setTransform(1, 0, 0, 1, 0, 0);
    wg.clearRect(0, 0, W, H);
    if (!env.grainPattern) env.grainPattern = wg.createPattern(env.grain, 'repeat');
    setCamera(wg, cam, W, H, k);
    const q = Object.fromEntries(st.washes.map((w) => [w.id, w.q]));
    const P = plate.polys;
    paintWash(wg, [P.body], 'body', q.body, p, 11, bodyPoint(0.42, 0.25));
    paintWash(wg, [P.belly], 'belly', q.belly, p, 13, bodyPoint(0.5, -0.6));
    paintWash(wg, P.fins, 'fins', q.fins, p, 17, bodyPoint(0.98, 0));
    paintWash(wg, [P.eye], 'eyeR', q.eyeR, p, 19, plate.eye);
    const S = skiffShapes();
    paintWash(wg, [S.sail.map(([x, y]) => [SKIFF_AT[0] + x * 0.16, SKIFF_AT[1] + y * 0.16])], 'sail', q.sail, p, 23, SKIFF_AT);
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'multiply';
    g.drawImage(env.wash, 0, 0);
    g.restore();
  }

  function drawRoundel(g, rs, which, st, cam, W, H, k, t) {
    const p = st.params;
    if (!rs.visible) return;
    setCamera(g, cam, W, H, k);
    if (rs.recutP > 0) {
      g.save();
      g.beginPath();
      g.arc(rs.x, rs.y, rs.radius, 0, TAU);
      g.clip();
      // burnished clean: fresh paper inside the ring
      g.save();
      g.translate(rs.x - SKIFF_AT[0] * 0, rs.y);
      g.translate(-rs.x, -rs.y);
      g.drawImage(env.paper, 0, 0, SHEET_W, SHEET_H);
      g.restore();
      g.translate(rs.x, rs.y);
      const sc = rs.radius / 100;
      g.scale(sc, sc);
      const q = Object.fromEntries(st.washes.map((w) => [w.id, w.q]));
      const wash = (polys, id, qq, touch) => {
        if (qq <= 0) return;
        const [color, a0] = washTint(id, p);
        g.save();
        g.globalCompositeOperation = 'multiply';
        g.globalAlpha = a0 * p.washStrength;
        g.fillStyle = color;
        g.beginPath();
        tracePoly(g, polys.map(([x, y]) => [lerp(touch[0], x, easeOutCubic(qq)), lerp(touch[1], y, easeOutCubic(qq))]));
        g.fill();
        g.restore();
      };
      if (which === 'eye') {
        wash(circlePoly(0, 0, 57, 40), 'eyeR', q.eyeR, [-10, -10]);
        g.save();
        g.beginPath();
        g.arc(0, 0, 100, 0, TAU);
        g.arc(0, 0, 62, 0, TAU, true);
        g.clip();
        wash(circlePoly(0, 0, 100, 40), 'body', q.body, [60, 60]);
        g.restore();
      } else {
        wash([[-100, 26], [100, 26], [100, 100], [-100, 100]], 'sea', q.sea, [0, 60]);
        wash(skiffShapes().sail, 'sail', q.sail, [30, -30]);
      }
      g.fillStyle = p.inkColor;
      const book = plate.roundels[which];
      inkLines(g, book, rs.recutP);
      g.restore();
    }
    // the scribed double ring stays a constant width on the sheet
    g.strokeStyle = p.inkColor;
    const a0 = -Math.PI / 2;
    g.lineWidth = 1.9;
    g.beginPath();
    g.arc(rs.x, rs.y, rs.radius, a0, a0 + TAU * rs.ringP);
    g.stroke();
    if (rs.radius > 30) {
      g.lineWidth = 0.7;
      g.beginPath();
      g.arc(rs.x, rs.y, rs.radius - 4.5, a0, a0 + TAU * rs.ringP);
      g.stroke();
    }
    void t;
  }

  function drawPaper(g, st, cam, W, H, k, t) {
    const p = st.params;
    drawSheet(g, cam, W, H, k);
    if (t >= WASHES[0].t0) drawWashes(g, st, cam, W, H, k);
    setCamera(g, cam, W, H, k);
    g.fillStyle = p.inkColor;
    inkLines(g, plate.main, t);
    st.roundels.forEach((rs, i) => drawRoundel(g, rs, i === 0 ? 'eye' : 'skiff', st, cam, W, H, k, t));
  }

  function renderCanvas(g, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    ensure(g, W, H, p);
    const k = W / SHEET_W;
    const t = st.t;
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#2a2420';
    g.fillRect(0, 0, W, H);
    if (st.surface === 'copper') {
      drawCopper(g, st, st.camera, W, H, k, t);
    } else if (st.surface === 'peel') {
      drawPaper(g, st, st.paperCamera, W, H, k, Math.max(t, COPPER_END));
      // the proof is turned face up across the plate: copper below the fold line, a curl of paper back on it
      const mxv = 0.94, myv = 0.34, nn2 = mxv * mxv + myv * myv;
      const flapW = 150 * k;
      const d = lerp(W * mxv + H * myv + 10 * k, -flapW - 30 * k, st.peel.q);
      const below = (f) => {
        const pts = [];
        const rect = [[0, 0], [W, 0], [W, H], [0, H]];
        for (let i = 0; i < 4; i++) {
          const a = rect[i], b = rect[(i + 1) % 4];
          const fa = a[0] * mxv + a[1] * myv - f, fb = b[0] * mxv + b[1] * myv - f;
          if (fa < 0) pts.push(a);
          if ((fa < 0) !== (fb < 0)) {
            const u = fa / (fa - fb);
            pts.push([lerp(a[0], b[0], u), lerp(a[1], b[1], u)]);
          }
        }
        return pts;
      };
      const at = (f) => [(mxv * f) / nn2, (myv * f) / nn2];
      const copperPart = below(d);
      g.setTransform(1, 0, 0, 1, 0, 0);
      if (copperPart.length > 2) {
        g.save();
        g.beginPath();
        tracePoly(g, copperPart);
        g.clip();
        drawCopper(g, { ...st, tip: null }, st.camera, W, H, k, COPPER_END);
        g.setTransform(1, 0, 0, 1, 0, 0);
        const [s0x, s0y] = at(d - 28 * k), [s1x, s1y] = at(d);
        const sh = g.createLinearGradient(s0x, s0y, s1x, s1y);
        sh.addColorStop(0, 'rgba(10, 4, 2, 0)');
        sh.addColorStop(1, 'rgba(10, 4, 2, 0.5)');
        g.fillStyle = sh;
        g.fillRect(0, 0, W, H);
        g.restore();
      }
      const top = below(d + flapW);
      if (top.length > 2) {
        g.save();
        g.beginPath();
        tracePoly(g, top);
        if (copperPart.length > 2) tracePoly(g, copperPart);
        g.clip('evenodd');
        const [c0x, c0y] = at(d), [c1x, c1y] = at(d + flapW);
        const curl = g.createLinearGradient(c0x, c0y, c1x, c1y);
        curl.addColorStop(0, '#d6c8a8');
        curl.addColorStop(0.35, '#f5eedb');
        curl.addColorStop(0.82, '#e2d4b5');
        curl.addColorStop(1, '#b3a383');
        g.fillStyle = curl;
        g.fillRect(0, 0, W, H);
        g.restore();
      }
    } else {
      drawPaper(g, st, st.camera, W, H, k, t);
    }
    g.restore();
  }

  // ------------------------------------------------ the hatched-line print filter for any frame

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    const out = new Uint8ClampedArray(rgba.length);
    const paper = parseHexColor(p.paperColor, [237, 227, 199]);
    const ink = parseHexColor(p.inkColor, [33, 25, 20]);
    const t = st.t;
    const pitch = Math.max(2.2, (p.hatchSpacing * h) / SHEET_H);
    const fam = [
      { a: 0.52, frac: 0.52, reveal: CUT_PLAN.pass1 },
      { a: 0.52 + 1.2, frac: 0.42, reveal: CUT_PLAN.pass2 },
      { a: 0.52 - 0.66, frac: 0.34, reveal: CUT_PLAN.pass3 },
    ].map((f, i) => ({ ...f, thr: FAMILY_THRESHOLDS[i], ca: Math.cos(f.a), sa: Math.sin(f.a), front: clamp((t - f.reveal.t0) / (f.reveal.t1 - f.reveal.t0), 0, 1) }));
    const washA = p.washStrength * st.washMix * 0.6;
    const lum = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) lum[i] = rgbLuma(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
    const sweepOf = (x, y) => (x / w) * 0.7 + (y / h) * 0.3;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x, o = i * 4;
        const L = lum[i];
        const tone = Math.pow(1 - L, 1.1);
        let inked = false;
        // contour: luminance edges are always the first cut
        const gx = lum[y * w + Math.min(w - 1, x + 1)] - lum[y * w + Math.max(0, x - 1)];
        const gy = lum[Math.min(h - 1, y + 1) * w + x] - lum[Math.max(0, y - 1) * w + x];
        if (Math.hypot(gx, gy) > 0.36) inked = true;
        const sw = sweepOf(x, y);
        for (let fi = 0; fi < 3 && !inked; fi++) {
          const F = fam[fi];
          if (tone <= F.thr || sw > F.front) continue;
          const along = x * F.ca + y * F.sa;
          let across = -x * F.sa + y * F.ca;
          across += Math.sin(along / (pitch * 7)) * pitch * 0.3;
          const row = Math.floor(across / pitch);
          const dist = Math.abs(across / pitch - row - 0.5);
          const segLen = pitch * (12 + 10 * hash2d(row, fi, 961));
          const s = (along + hash2d(row, fi, 963) * segLen) / segLen;
          const swell = burinSwell(s - Math.floor(s));
          const half = 0.5 * Math.min(0.9, F.frac * p.swellGain * Math.pow(smoothstep(F.thr, 1, tone), 0.8) * swell * 1.6);
          if (dist < half) inked = true;
        }
        if (inked) {
          out[o] = ink[0];
          out[o + 1] = ink[1];
          out[o + 2] = ink[2];
        } else {
          const gr = (hash2d(x, y, 967) - 0.5) * 8;
          let r = paper[0] + gr, gg = paper[1] + gr, b = paper[2] + gr * 0.9;
          if (washA > 0) {
            const m = Math.max(rgba[o], rgba[o + 1], rgba[o + 2], 1);
            r *= lerp(1, lerp(1, rgba[o] / m, 0.55), washA);
            gg *= lerp(1, lerp(1, rgba[o + 1] / m, 0.55), washA);
            b *= lerp(1, lerp(1, rgba[o + 2] / m, 0.55), washA);
          }
          out[o] = r;
          out[o + 1] = gg;
          out[o + 2] = b;
        }
        out[o + 3] = 255;
      }
    }
    return out;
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
      plate = null;
      env = null;
    },
  };
}

export { POSTER_SEC };
