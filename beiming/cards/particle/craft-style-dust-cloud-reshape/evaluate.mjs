// 来源：本文件参考 肖雄 sy-style-100 固定快照里 06-morph 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/06-morph/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/dust-cloud-reshape data side: one fixed pool of glowing sea dust that keeps re-forming into the next shape.
// Every grain's position is a closed-form function of (grain index, time), so any frame can be evaluated alone,
// in any order, with no simulation state carried between frames.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, smootherstep, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';

export const CARD_ID = card.id;
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
export const BEAT = 0.5; // 120 BPM; every cue below sits on this grid
export const TRAVEL = 0.95; // seconds one grain spends in the air between two shapes
export const START_JITTER = 0.05; // per-grain start scatter on top of the left-to-right sweep
export const EDGE_SHARE = 0.35; // share of grains parked on the outline band, so silhouettes read crisp
export const EDGE_BAND = 0.07; // width of that band just inside the outline, world units (never outside it)

// One reshape every three beats; the title seals on the beat after the last grains land.
export const CUE = Object.freeze({
  kun: 0.5,
  wave: 2.0,
  peng: 3.5,
  compass: 5.0,
  glyph: 6.5,
  seal: 8.0,
  caption: 8.5,
});
export const SHAPE_ORDER = Object.freeze(['kun', 'wave', 'peng', 'compass', 'glyph']);
export const SHAPE_ONSETS = Object.freeze(SHAPE_ORDER.map((k) => CUE[k]));

// ---------------------------------------------------------------- 2D signed fields (negative = inside)

function segDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const wx = px - ax, wy = py - ay;
  const h = clamp((wx * vx + wy * vy) / (vx * vx + vy * vy || 1), 0, 1);
  return Math.hypot(wx - vx * h, wy - vy * h);
}

function ovalField(px, py, cx, cy, a, b) {
  const dx = (px - cx) / a, dy = (py - cy) / b;
  const k = Math.hypot(dx, dy);
  if (k < 1e-6) return -Math.min(a, b);
  const g = Math.hypot(dx / a, dy / b) / k; // |grad k|: first-order distance estimate near the rim
  return (k - 1) / g;
}

function polygonField(px, py, pts) {
  let d = Infinity;
  let inside = false;
  for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
    const ax = pts[j], ay = pts[j + 1], bx = pts[i], by = pts[i + 1];
    d = Math.min(d, segDist(px, py, ax, ay, bx, by));
    if ((ay > py) !== (by > py) && px < ax + ((py - ay) * (bx - ax)) / (by - ay)) inside = !inside;
  }
  return inside ? -d : d;
}

/** Union of round-capped strokes; each stroke is [radius, x0, y0, x1, y1, ...]. */
function strokeField(px, py, strokes) {
  let d = Infinity;
  for (const s of strokes) {
    const r = s[0];
    for (let i = 1; i + 3 < s.length; i += 2) {
      d = Math.min(d, segDist(px, py, s[i], s[i + 1], s[i + 2], s[i + 3]) - r);
    }
  }
  return d;
}

const circleField = (px, py, cx, cy, r) => Math.hypot(px - cx, py - cy) - r;

// ---------------------------------------------------------------- the five shapes, in world units

// The kun: a heavy whale-fish swimming right, forked tail, pectoral fin, eye and gill cut out.
const KUN = Object.freeze({
  stalk: [-1.35, 0.8, -3.0, 0.2, -3.0, -0.12, -1.35, -0.72],
  fluke: [-2.8, 0.05, -3.95, 1.22, -3.58, 0.03, -3.95, -1.06],
  fin: [0.85, -0.62, 1.7, -0.76, 0.15, -1.78],
  ridge: [-0.55, 1.0, 0.5, 1.1, -0.9, 1.6],
});
function kunField(x, y) {
  let d = ovalField(x, y, 0.7, 0, 2.8, 1.15);
  d = Math.min(d, polygonField(x, y, KUN.stalk), polygonField(x, y, KUN.fluke));
  d = Math.min(d, polygonField(x, y, KUN.fin), polygonField(x, y, KUN.ridge));
  d = Math.max(d, -circleField(x, y, 2.62, 0.3, 0.16));
  d = Math.max(d, -(segDist(x, y, 3.42, -0.2, 2.4, -0.36) - 0.05));
  d = Math.max(d, -(segDist(x, y, 1.92, 0.55, 2.08, -0.5) - 0.045));
  return d;
}

/** Points along a tapering inward spiral, returned as one variable-width stroke list. */
function curlStrokes(cx, cy, scale, turns, r0, width0, width1) {
  const out = [];
  const steps = 36;
  for (let s = 0; s < steps; s++) {
    const a0 = (s / steps) * turns, a1 = ((s + 1) / steps) * turns;
    const ang0 = -0.55 + a0, ang1 = -0.55 + a1;
    const rad0 = (r0 - 0.3 * a0) * scale, rad1 = (r0 - 0.3 * a1) * scale;
    const w = (width0 + (width1 - width0) * ((s + 0.5) / steps)) * scale;
    out.push([
      w,
      cx + Math.cos(ang0) * rad0, cy + Math.sin(ang0) * rad0,
      cx + Math.cos(ang1) * rad1, cy + Math.sin(ang1) * rad1,
    ]);
  }
  return out;
}

// The wave: a sea band with one tall curling crest, a smaller one behind it, and spray flung off the lip.
const WAVE = Object.freeze({
  crest: curlStrokes(0.6, 0.35, 1, 4.7, 1.85, 0.6, 0.08),
  small: curlStrokes(-2.55, -0.55, 0.42, 4.4, 1.85, 0.62, 0.12),
  foot: [0.8, -0.92, 3.4, -0.92, 2.6, -0.4, 2.15, 0.05],
  spray: [[-1.18, 1.62, 0.13], [-1.55, 1.18, 0.1], [-1.66, 0.74, 0.08], [-0.82, 2.02, 0.09], [-1.95, 1.45, 0.07]],
});
function waveField(x, y) {
  const top = -0.95 + 0.16 * Math.sin(1.7 * x + 0.6) + 0.07 * Math.sin(3.1 * x);
  let d = Math.max(y - top, -1.95 - y, Math.abs(x) - 4.3);
  d = Math.min(d, strokeField(x, y, WAVE.crest), strokeField(x, y, WAVE.small), polygonField(x, y, WAVE.foot));
  for (const [cx, cy, r] of WAVE.spray) d = Math.min(d, circleField(x, y, cx, cy, r));
  return d;
}

// The peng: the great bird seen from below, gliding with wings spread; the wing tips split into five long
// primaries like fingers, and the tail fans out.
const PENG_ARM = Object.freeze([
  0.3, 0.6, 1.3, 1.0, 2.3, 1.3, 3.1, 1.38, 3.35, 0.95, 3.2, 0.35, 2.6, 0.04, 2.25, 0.1, 1.9, -0.14, 1.5, -0.1,
  1.2, -0.32, 0.35, -0.46,
]);
const PENG_FINGERS = Object.freeze([
  [0.1, 3.0, 1.3, 4.45, 1.62],
  [0.1, 3.1, 1.08, 4.46, 1.2],
  [0.095, 3.15, 0.85, 4.3, 0.78],
  [0.09, 3.12, 0.6, 4.0, 0.4],
  [0.085, 3.0, 0.38, 3.62, 0.06],
]);
const PENG_TAIL = Object.freeze([-0.3, -1.05, 0.3, -1.05, 0.78, -2.0, 0.26, -1.8, 0, -2.08, -0.26, -1.8, -0.78, -2.0]);
const PENG_BEAK = Object.freeze([-0.13, 1.52, 0.13, 1.52, 0, 1.98]);
function pengField(x, y) {
  const ax = Math.abs(x); // the bird is mirror symmetric
  let d = ovalField(x, y, 0, -0.1, 0.44, 1.25);
  d = Math.min(d, circleField(x, y, 0, 1.28, 0.36), polygonField(x, y, PENG_BEAK), polygonField(x, y, PENG_TAIL));
  d = Math.min(d, polygonField(ax, y, PENG_ARM), strokeField(ax, y, PENG_FINGERS));
  // covert line along each wing, so the wing reads as feathered rather than as a flat plate
  d = Math.max(d, -(segDist(ax, y, 0.6, 0.3, 2.9, 1.0) - 0.04));
  return d;
}

function starPolygon(points, outer, inner, phase) {
  const out = [];
  for (let k = 0; k < points * 2; k++) {
    const a = phase + (k * Math.PI) / points;
    const r = k % 2 === 0 ? outer : inner;
    out.push(Math.cos(a) * r, Math.sin(a) * r);
  }
  return out;
}

// The compass: an outer bezel with twelve ticks, an inner ring, a long four-point needle star and a short diagonal one.
const COMPASS = Object.freeze({
  major: (() => {
    const pts = starPolygon(4, 2.1, 0.36, Math.PI / 2);
    pts[1] = 2.6; // the north point is longer, so the needle's swing and settle read
    return pts;
  })(),
  minor: starPolygon(4, 1.25, 0.28, Math.PI / 4),
  ticks: Array.from({ length: 12 }, (_, k) => {
    const a = (k * TAU) / 12;
    return [0.04, Math.cos(a) * 1.9, Math.sin(a) * 1.9, Math.cos(a) * 2.08, Math.sin(a) * 2.08];
  }),
});
function compassField(x, y) {
  const r = Math.hypot(x, y);
  let d = Math.abs(r - 1.75) - 0.12;
  d = Math.min(d, Math.abs(r - 1.36) - 0.045);
  d = Math.min(d, polygonField(x, y, COMPASS.major), polygonField(x, y, COMPASS.minor));
  d = Math.min(d, strokeField(x, y, COMPASS.ticks));
  return Math.max(d, -(r - 0.13));
}

// The title: two characters built from round-capped strokes in a unit box (y up), so no font is needed.
const GLYPH_STROKES = Object.freeze({
  bei: [
    [0.065, 0.37, 0.93, 0.37, 0.09],
    [0.057, 0.1, 0.58, 0.37, 0.58],
    [0.057, 0.06, 0.2, 0.37, 0.36],
    [0.057, 0.87, 0.75, 0.63, 0.61],
    [0.065, 0.63, 0.94, 0.63, 0.18, 0.7, 0.08, 0.9, 0.08, 0.94, 0.21],
  ],
  ming: [
    [0.052, 0.1, 0.89, 0.14, 0.8],
    [0.052, 0.1, 0.95, 0.9, 0.95, 0.87, 0.85],
    [0.042, 0.3, 0.79, 0.3, 0.48],
    [0.042, 0.3, 0.79, 0.7, 0.79, 0.7, 0.48],
    [0.04, 0.3, 0.635, 0.7, 0.635],
    [0.04, 0.3, 0.48, 0.7, 0.48],
    [0.042, 0.49, 0.37, 0.52, 0.33],
    [0.052, 0.07, 0.27, 0.93, 0.27],
    [0.055, 0.4, 0.2, 0.17, 0.01],
    [0.055, 0.6, 0.2, 0.84, 0.02],
  ],
});
export const GLYPH_BOX = Object.freeze({ size: 2.75, gap: 0.45, y: 0.12 });
function glyphField(x, y) {
  const s = GLYPH_BOX.size, half = (s + GLYPH_BOX.gap) / 2;
  const ly = (y - GLYPH_BOX.y) / s + 0.5;
  const dl = strokeField((x + half) / s + 0.5, ly, GLYPH_STROKES.bei);
  const dr = strokeField((x - half) / s + 0.5, ly, GLYPH_STROKES.ming);
  return Math.min(dl, dr) * s;
}

/**
 * Shape table: signed field, sampling box, pivot for the landing spring, and how much z volume interior grains
 * get so the silhouettes read as sculptures while the camera orbits.
 */
export const SHAPES = Object.freeze({
  kun: Object.freeze({ field: kunField, box: [-4.05, 3.65, -1.9, 1.75], pivot: [0, 0], volume: 0.55 }),
  wave: Object.freeze({ field: waveField, box: [-4.35, 4.35, -2.0, 2.4], pivot: [0, 0], volume: 0.35 }),
  peng: Object.freeze({ field: pengField, box: [-4.4, 4.4, -2.15, 2.05], pivot: [0, 0.2], volume: 0.3 }),
  compass: Object.freeze({ field: compassField, box: [-2.2, 2.2, -2.2, 2.65], pivot: [0, 0], volume: 0.18 }),
  glyph: Object.freeze({ field: glyphField, box: [-3.2, 3.2, -1.3, 1.55], pivot: [0, GLYPH_BOX.y], volume: 0.12 }),
});

export function shapeField(name, x, y) {
  return SHAPES[name].field(x, y);
}

// ---------------------------------------------------------------- per-grain tables (cached by pool size)

const poolCache = new Map();

function sampleShape(name, n, salt) {
  const { field, box, volume } = SHAPES[name];
  const [x0, x1, y0, y1] = box;
  const xs = new Float32Array(n), ys = new Float32Array(n), zs = new Float32Array(n);
  const qs = new Float32Array(n), edge = new Uint8Array(n);
  let fallbackX = (x0 + x1) / 2, fallbackY = (y0 + y1) / 2, haveFallback = false;
  for (let i = 0; i < n; i++) {
    const onEdge = hash1d(i, salt + 1) < EDGE_SHARE;
    let px = fallbackX, py = fallbackY, depth = 0, found = false;
    for (let a = 0; a < 600 && !found; a++) {
      const cx = x0 + (x1 - x0) * hash2d(i, a, salt + 2);
      const cy = y0 + (y1 - y0) * hash2d(i, a, salt + 3);
      const d = field(cx, cy);
      if (onEdge ? d < 0 && d > -EDGE_BAND : d < 0) {
        px = cx; py = cy; depth = d; found = true;
      }
    }
    if (found && !haveFallback && depth < 0) {
      fallbackX = px; fallbackY = py; haveFallback = true;
    }
    const zr = hash1d(i, salt + 4) * 2 - 1;
    xs[i] = px;
    ys[i] = py;
    zs[i] = onEdge ? zr * 0.05 : zr * volume * Math.sqrt(clamp(-depth / 0.8, 0.05, 1));
    qs[i] = clamp((px - x0) / (x1 - x0), 0, 1);
    edge[i] = onEdge ? 1 : 0;
  }
  return Object.freeze({ xs, ys, zs, qs, edge });
}

/** Deterministic grain tables for a pool of n grains: sampled targets per shape plus each grain's own traits. */
export function dustPool(n) {
  const key = n | 0;
  if (poolCache.has(key)) return poolCache.get(key);
  const size = new Float32Array(key), phase = new Float32Array(key), jitter = new Float32Array(key);
  const swirlSeed = new Float32Array(key), tint = new Float32Array(key);
  for (let i = 0; i < key; i++) {
    size[i] = 0.6 + 1.7 * hash1d(i, 11) ** 3;
    phase[i] = hash1d(i, 13) * TAU;
    jitter[i] = hash1d(i, 17) * START_JITTER;
    swirlSeed[i] = hash1d(i, 19) * 0.7; // small spread keeps neighbours in the same gust, so swirls read as streams
    tint[i] = hash1d(i, 23) - 0.5;
  }
  const targets = {};
  SHAPE_ORDER.forEach((name, k) => {
    targets[name] = sampleShape(name, key, 1000 + k * 97);
  });
  const pool = Object.freeze({ n: key, size, phase, jitter, swirlSeed, tint, targets: Object.freeze(targets) });
  poolCache.set(key, pool);
  return pool;
}

// ---------------------------------------------------------------- motion pieces

const POOL_TILT = 0.48;

/** Opening state: a three-armed whirlpool funnel, inner water turning faster than the rim. */
export function whirlpoolAt(i, t, out) {
  const a = hash1d(i, 71), b = hash1d(i, 73), c = hash1d(i, 79);
  const r = 0.25 + 4.1 * a ** 0.62;
  const ang = ((i % 3) * TAU) / 3 + 1.75 * Math.log(1 + r) + (b - 0.5) * (0.5 + 0.12 * r) + (0.95 / (0.55 + r)) * t;
  const fx = Math.cos(ang) * r, fz = Math.sin(ang) * r;
  const sink = -1.5 / (1 + 1.2 * r) + (c - 0.5) * 0.18;
  const ct = Math.cos(POOL_TILT), st = Math.sin(POOL_TILT);
  out[0] = fx;
  out[1] = sink * ct - fz * st + 0.25;
  out[2] = sink * st + fz * ct;
  out[3] = clamp(r / 4.35, 0, 1);
  return out;
}

/** Divergence-free gust: curl of a three-component trig potential, so the wind swirls instead of pushing. */
export function gustCurl(x, y, z, t, out) {
  const A = 1.3 * y + 0.7 * t, B = 0.9 * z, C = 1.1 * z + 0.5 * t, D = 1.2 * x, E = 1.5 * x - 0.6 * t, F = y;
  const dzdy = -Math.sin(E) * Math.sin(F);
  const dydz = 1.1 * Math.cos(C) * Math.cos(D);
  const dxdz = -0.9 * Math.sin(A) * Math.sin(B);
  const dzdx = 1.5 * Math.cos(E) * Math.cos(F);
  const dydx = -1.2 * Math.sin(C) * Math.sin(D);
  const dxdy = 1.3 * Math.cos(A) * Math.cos(B);
  out[0] = dzdy - dydz;
  out[1] = dxdz - dzdx;
  out[2] = dydx - dxdy;
  return out;
}

/** Each shape keeps living after it lands: the kun swims, the crest sways, the peng beats, the needle settles. */
export function poseShape(name, x, y, z, t, out) {
  let px = x, py = y, pz = z;
  if (name === 'kun') {
    py += 0.16 * Math.sin(1.25 * x - 2.8 * t) * smoothstep(1.2, -3.8, x) + 0.05 * Math.sin(1.1 * t);
  } else if (name === 'wave') {
    px += 0.14 * Math.sin(1.6 * t) * smoothstep(-0.8, 2.2, y);
    py += 0.05 * Math.sin(2.1 * t + x);
  } else if (name === 'peng') {
    const reach = Math.max(0, Math.abs(x) - 0.4) / 4;
    py += 0.34 * reach ** 1.3 * Math.sin(TAU * 0.9 * (t - CUE.peng)) + 0.05 * Math.sin(TAU * 0.9 * (t - CUE.peng) - 1.2);
    pz -= 0.25 * reach * reach;
  } else if (name === 'compass') {
    const s = Math.max(0, t - CUE.compass - 0.35);
    const ang = 0.6 * Math.exp(-1.7 * s) * Math.cos(5.5 * s);
    const c = Math.cos(ang), sn = Math.sin(ang);
    px = x * c - y * sn;
    py = x * sn + y * c;
  } else if (name === 'glyph') {
    const k = 1 + 0.008 * Math.sin(1.3 * t);
    px = x * k;
    py = GLYPH_BOX.y + (y - GLYPH_BOX.y) * k;
  }
  out[0] = px;
  out[1] = py;
  out[2] = pz;
  return out;
}

/** Start time of grain i's flight into shape k: the sweep runs left to right across the destination shape. */
export function flightStart(pool, i, k, staggerSec) {
  return SHAPE_ONSETS[k] + staggerSec * pool.targets[SHAPE_ORDER[k]].qs[i] + pool.jitter[i];
}

/** Landing spring: a short damped overshoot about the shape's pivot, e seconds after the grain touched down. */
function springAbout(name, e, p) {
  const sp = 0.05 * Math.exp(-6.5 * e) * Math.sin(19 * e);
  const [cx, cy] = SHAPES[name].pivot;
  p[0] = cx + (p[0] - cx) * (1 + sp);
  p[1] = cy + (p[1] - cy) * (1 + sp);
}

const tmpA = new Float64Array(4);
const tmpB = new Float64Array(4);
const tmpC = new Float64Array(3);

/**
 * Where grain i is at time t. Writes [x, y, z, shapeIndex, eased progress, defocus gain, colour key from, colour key to]
 * into out. shapeIndex is -1 while the grain still belongs to the opening whirlpool.
 */
export function dustAt(pool, i, t, params, out) {
  const { swirl, staggerSec } = params;
  let k = -1;
  for (let m = 0; m < SHAPE_ORDER.length; m++) if (t >= flightStart(pool, i, m, staggerSec)) k = m;

  if (k < 0) {
    whirlpoolAt(i, t, tmpA);
    out[0] = tmpA[0]; out[1] = tmpA[1]; out[2] = tmpA[2];
    out[3] = -1; out[4] = 0; out[5] = 0.6; out[6] = tmpA[3]; out[7] = tmpA[3];
  } else {
    const name = SHAPE_ORDER[k];
    const dst = pool.targets[name];
    poseShape(name, dst.xs[i], dst.ys[i], dst.zs[i], t, tmpB);
    let keyFrom;
    if (k === 0) {
      whirlpoolAt(i, t, tmpA);
      keyFrom = tmpA[3];
    } else {
      // take off from where the grain rests now, landing spring included, so the hand-over is seamless
      const prevName = SHAPE_ORDER[k - 1];
      const src = pool.targets[prevName];
      poseShape(prevName, src.xs[i], src.ys[i], src.zs[i], t, tmpA);
      springAbout(prevName, t - flightStart(pool, i, k - 1, staggerSec) - TRAVEL, tmpA);
      keyFrom = src.qs[i];
    }
    const t0 = flightStart(pool, i, k, staggerSec);
    const raw = clamp((t - t0) / TRAVEL, 0, 1);
    const u = smootherstep(0, 1, raw);
    let x = tmpA[0] + (tmpB[0] - tmpA[0]) * u;
    let y = tmpA[1] + (tmpB[1] - tmpA[1]) * u;
    let z = tmpA[2] + (tmpB[2] - tmpA[2]) * u;
    const lift = Math.sin(Math.PI * u);
    if (lift > 1e-4 && swirl > 0) {
      const o = pool.swirlSeed[i];
      gustCurl(x * 0.6 + o, y * 0.6, z * 0.6 + o * 0.7, t, tmpC);
      x += tmpC[0] * swirl * lift;
      y += tmpC[1] * swirl * lift;
      z += tmpC[2] * swirl * lift;
    }
    if (raw >= 1) {
      tmpB[0] = x; tmpB[1] = y;
      springAbout(name, t - t0 - TRAVEL, tmpB);
      x = tmpB[0]; y = tmpB[1];
    }
    const [cx, cy] = SHAPES[name].pivot;
    if (name === 'glyph') {
      // the seal: one outward breath of the finished title on the beat after it lands
      const b = Math.exp(-(((t - CUE.seal) / 0.18) ** 2));
      const push = 0.16 * b * (pool.size[i] / 1.4);
      x = cx + (x - cx) * (1 + push);
      y = cy + (y - cy) * (1 + push);
      z += b * (pool.phase[i] / TAU - 0.5) * 0.9;
    }
    out[0] = x; out[1] = y; out[2] = z;
    out[3] = k; out[4] = u; out[5] = 0.35 + 0.65 * lift; out[6] = keyFrom; out[7] = dst.qs[i];
  }
  const ph = pool.phase[i];
  out[0] += 0.009 * Math.sin(1.4 * t + ph);
  out[1] += 0.009 * Math.cos(1.2 * t + 1.3 * ph);
  return out;
}

// ---------------------------------------------------------------- camera and frame summary

/** Slow orbit with a gentle push-in, so the flat shapes read as sculptures hanging in space. */
export function cameraAt(t) {
  const yaw = 0.3 * Math.sin(0.52 * t + 0.35) - 0.06;
  const pitch = 0.07 + 0.05 * Math.sin(0.41 * t);
  const dist = 9.8 - 0.45 * smoothstep(0, DURATION_SEC, t);
  const target = [0, 0.05, 0];
  const eye = [
    target[0] + dist * Math.sin(yaw) * Math.cos(pitch),
    target[1] + dist * Math.sin(pitch),
    target[2] + dist * Math.cos(yaw) * Math.cos(pitch),
  ];
  return { eye, target, fovDeg: 38, dist };
}

/** Brightness kick: a small one as each shape completes, a full one at the seal. */
export function flashAt(t, staggerSec) {
  let f = 0;
  for (let k = 0; k < SHAPE_ONSETS.length - 1; k++) {
    const done = SHAPE_ONSETS[k] + staggerSec + TRAVEL + START_JITTER;
    f += 0.25 * Math.exp(-(((t - done) / 0.14) ** 2));
  }
  return f + Math.exp(-(((t - CUE.seal) / 0.2) ** 2));
}

export function evaluate(_ctx = {}, params = {}, frame = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const f = (Number.isFinite(frame) ? frame : 0) + (Number.isFinite(dt) ? dt : 0);
  const { t, u, stage } = frameToTime(f, NATIVE_FPS, DURATION_SEC);
  let shapeIndex = -1;
  for (let k = 0; k < SHAPE_ONSETS.length; k++) if (t >= SHAPE_ONSETS[k]) shapeIndex = k;
  const span = p.staggerSec + TRAVEL + START_JITTER;
  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/dust-cloud-reshape', fps: NATIVE_FPS }),
      frame: f,
      fps: NATIVE_FPS,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      dustCount: p.dustCount,
      shapeIndex,
      shapeName: shapeIndex < 0 ? 'whirlpool' : SHAPE_ORDER[shapeIndex],
      sweep: shapeIndex < 0 ? 0 : clamp((t - SHAPE_ONSETS[shapeIndex]) / span, 0, 1),
      camera: cameraAt(t),
      flash: flashAt(t, p.staggerSec),
      fadeIn: smoothstep(0, 0.45, t),
      captionAlpha: smoothstep(CUE.caption, CUE.caption + 0.7, t),
    },
  };
}
