// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 paper-popup 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/paper-popup/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4 } from '../../_style-lib/math3d.mjs';
import { clamp, fbm2d, lerp, paperGrain, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { BOAT_PATH, BOOK, SIGN, STAGE, evaluate } from './evaluate.mjs';

/** Every on-screen glyph, kept here so the selftest can check it against the repo font subsets. */
export const SCREEN_TEXT = Object.freeze({ title: '北冥', sailNo: '05' });

const PAL = Object.freeze({
  skyTop: '#86c4e4', skyLow: '#e6f3ea', cloud: '#fff9ec', cloudShade: '#dbe6ea',
  ridgeFar: '#a8bfd8', ridgeFarShade: '#8aa3c3', ridgeNear: '#72b08f', ridgeNearShade: '#57937a', pine: '#3a7a5b',
  rock: '#a89c8d', rockShade: '#85796c',
  tower: '#fcf6eb', towerShade: '#d8cdbd', towerRed: '#de4b3e', towerRedShade: '#b63a2f', lamp: '#ffe27c',
  hill: '#b6d67e', hillShade: '#93bb60', sand: '#efd8a2',
  wallA: '#f5dcae', wallAShade: '#ddbd86', wallB: '#f3cbb6', wallBShade: '#dba890', wallC: '#d8e7ef', wallCShade: '#b2c9d6',
  roofRed: '#e0573f', roofRedShade: '#b8432f', roofBlue: '#3f78b8', roofBlueShade: '#2f5e95', roofTeal: '#2f807a', roofTealShade: '#226460',
  windowDay: '#5c7189', windowLit: '#ffd35a', door: '#8c5a35',
  wood: '#b98650', woodShade: '#93643a', woodDark: '#6e4a2c',
  sea: ['#a6dfd6', '#7cc8c4', '#56acb4', '#3d90a2', '#2c768b'],
  seaShade: ['#86c9c2', '#5eafae', '#3f929d', '#2c7688', '#1f5e71'],
  foam: '#f1fbf6',
  hull: '#d84a3a', hullShade: '#ae392d', hullStripe: '#f7e7c6',
  sail: '#e27c3e', sailShade: '#bf602b', batten: '#7c4124', sailDisc: '#fbf3df',
  skin: '#f7d3ae', skinShade: '#e5b087', cheek: '#f39a8a', straw: '#e8c46e', strawShade: '#c79e48', jacket: '#3e5f9f', jacketShade: '#2e4a80',
  gull: '#fcfcf7', gullShade: '#d5dce3', gullTip: '#8a96a2', beak: '#f2a33a',
  buoyRed: '#e04a3b', buoyRedShade: '#b9392d', buoyWhite: '#fbf4e6', flag: '#ffd04a',
  weed: '#4f9a5c', weedShade: '#3b7a47', star: '#f08a3c',
  signWood: '#bd8149', signWoodShade: '#97623a', signPanel: '#2f6f86', signGold: '#f6c654',
  duskTop: '#6b67a6', duskMid: '#c88fb2', duskLow: '#f4a983', duskEdge: '#ffd38f', duskShade: '#e48f78', moon: '#fff1c4', moonShade: '#efd393',
  sun: '#ffd45c', sunShade: '#f4a13c',
  cloth: '#263d68', clothLine: '#30497a', foil: '#e2b85a',
  page: '#f3ead6', pageLine: '#d6c9b0', seaPage: '#9fd3cf', seaPageDeep: '#6fb4b8',
  desk: '#946a45', deskDark: '#6c482d', deskLight: '#ab8058',
  paperBack: '#ebe1ce', cardEdge: '#a99b86',
});

/** Lamp position (cm, world) — the real desk lamp sits up and to the left, in front of the book. */
const LAMP = [-34, 42, 26];
const SHADOW_DIR = (() => {
  const c = [0, 5, 12];
  const d = [c[0] - LAMP[0], c[1] - LAMP[1], c[2] - LAMP[2]];
  const l = Math.hypot(d[0], d[1], d[2]);
  // Flatten the drop toward the backdrop so standing cards throw their silhouette onto what is behind them.
  return [d[0] / l, (d[1] / l) * 0.35, -0.95];
})();
const TO_LAMP = (() => {
  const c = [0, 5, 12];
  const d = [LAMP[0] - c[0], LAMP[1] - c[1], LAMP[2] - c[2]];
  const l = Math.hypot(d[0], d[1], d[2]);
  return [d[0] / l, d[1] / l, d[2] / l];
})();

// ---------------------------------------------------------------------------
// Pure helpers (no canvas): distance field, cut-paper finishing, card placement, strip projection.
// ---------------------------------------------------------------------------

const FAR = 1e20;

function squaredDistance1d(f, n, d, v, zb) {
  let k = 0;
  v[0] = 0;
  zb[0] = -FAR;
  zb[1] = FAR;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= zb[k]) {
      k--;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    zb[k] = s;
    zb[k + 1] = FAR;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (zb[k + 1] < q) k++;
    const dq = q - v[k];
    d[q] = dq * dq + f[v[k]];
  }
}

/** Exact Euclidean distance (px) from every pixel to the nearest `inside` pixel (0 inside). */
export function distanceToShape(inside, w, h) {
  const n = Math.max(w, h);
  const f = new Float64Array(n);
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const zb = new Float64Array(n + 1);
  const grid = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) grid[i] = inside[i] ? 0 : FAR;
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    squaredDistance1d(f, h, d, v, zb);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) f[x] = grid[row + x];
    squaredDistance1d(f, w, d, v, zb);
    for (let x = 0; x < w; x++) out[row + x] = Math.sqrt(d[x]);
  }
  return out;
}

/**
 * Turn transparent art into a die-cut card: an off-white border `border` px wide grown from the exact distance field,
 * a cardboard edge that only peeks out below (shifted `drop` px down, `thick` px wider), and fixed paper fibre.
 * Returns front RGBA, plain-paper back RGBA and the silhouette alpha.
 */
export function finishCutout(art, w, h, opts = {}) {
  const {
    border = 8,
    drop = 2,
    thick = 1,
    borderRgb = [251, 246, 234],
    edgeRgb = [169, 155, 134],
    backRgb = [235, 225, 206],
    grain = 0.06,
    seed = 7,
  } = opts;
  const inside = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) inside[i] = art[i * 4 + 3] >= 128 ? 1 : 0;
  const dist = distanceToShape(inside, w, h);
  const front = new Uint8ClampedArray(w * h * 4);
  const back = new Uint8ClampedArray(w * h * 4);
  const alpha = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const aB = clamp(border + 0.5 - dist[i], 0, 1);
      const dUp = y - drop >= 0 ? dist[(y - drop) * w + x] : FAR;
      const aE = clamp(border + thick + 0.5 - dUp, 0, 1);
      let a = aE;
      let r = edgeRgb[0] * aE;
      let g = edgeRgb[1] * aE;
      let b = edgeRgb[2] * aE;
      r = borderRgb[0] * aB + r * (1 - aB);
      g = borderRgb[1] * aB + g * (1 - aB);
      b = borderRgb[2] * aB + b * (1 - aB);
      a = aB + a * (1 - aB);
      const aA = art[i * 4 + 3] / 255;
      r = art[i * 4] * aA + r * (1 - aA);
      g = art[i * 4 + 1] * aA + g * (1 - aA);
      b = art[i * 4 + 2] * aA + b * (1 - aA);
      a = aA + a * (1 - aA);
      const o = i * 4;
      if (a <= 0.002) continue;
      const fibre = 1 + grain * paperGrain(x, y, { scale: 0.3, fiber: 0.55, seed });
      front[o] = (r / a) * fibre;
      front[o + 1] = (g / a) * fibre;
      front[o + 2] = (b / a) * fibre;
      front[o + 3] = a * 255;
      const backFibre = 1 + grain * 1.3 * paperGrain(x, y, { scale: 0.22, fiber: 0.7, seed: seed + 5 });
      back[o] = backRgb[0] * backFibre;
      back[o + 1] = backRgb[1] * backFibre;
      back[o + 2] = backRgb[2] * backFibre;
      back[o + 3] = a * 255;
      alpha[i] = a * 255;
    }
  }
  return { front, back, alpha };
}

function rotateBasis(eu, ev, rot) {
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  return [
    [eu[0] * c + ev[0] * s, eu[1] * c + ev[1] * s, eu[2] * c + ev[2] * s],
    [-eu[0] * s + ev[0] * c, -eu[1] * s + ev[1] * c, -eu[2] * s + ev[2] * c],
  ];
}

/**
 * Place a card: `anchor` (world) is where art-box point `pivot` (cm from the art box's bottom-left, y up) lands;
 * eu/ev are the card's in-world right/up unit vectors before an in-plane rotation `rot`.
 * Returns the canvas rectangle as origin O plus edge vectors U (width) and V (height).
 */
export function placeCard(geom, anchor, eu, ev, pivot = [0, 0], rot = 0) {
  const [u, v] = rotateBasis(eu, ev, rot);
  const px = geom.ox + pivot[0];
  const py = geom.oy + pivot[1];
  return {
    O: [anchor[0] - u[0] * px - v[0] * py, anchor[1] - u[1] * px - v[1] * py, anchor[2] - u[2] * px - v[2] * py],
    U: [u[0] * geom.cw, u[1] * geom.cw, u[2] * geom.cw],
    V: [v[0] * geom.ch, v[1] * geom.ch, v[2] * geom.ch],
  };
}

function toScreen(vp, p, W, H) {
  const x = vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12];
  const y = vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13];
  const w = vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15];
  if (w < 0.5) return null;
  return [(x / w * 0.5 + 0.5) * W, (0.5 - (y / w) * 0.5) * H, w];
}

const along = (O, U, V, u, v) => [O[0] + U[0] * u + V[0] * v, O[1] + U[1] * u + V[1] * v, O[2] + U[2] * u + V[2] * v];

/** True when the card's front (U × V) faces the eye. */
export function facesEye(place, eye) {
  const { O, U, V } = place;
  const n = [U[1] * V[2] - U[2] * V[1], U[2] * V[0] - U[0] * V[2], U[0] * V[1] - U[1] * V[0]];
  return n[0] * (eye[0] - O[0]) + n[1] * (eye[1] - O[1]) + n[2] * (eye[2] - O[2]) > 0;
}

/**
 * Split a card into horizontal strips, each drawn with one affine map. Strip count grows with how much the depth
 * changes from the card's bottom to its top, so an upright card facing the lens needs one strip and a flat page many.
 * `clip` keeps only the part between world heights [lo, hi].
 */
export function stripPlan(place, vp, W, H, iw, ih, clip = null) {
  const { O, U, V } = place;
  let vlo = 0;
  let vhi = 1;
  if (clip && Math.abs(V[1]) > 1e-6) {
    const a = (clip[0] - O[1]) / V[1];
    const b = (clip[1] - O[1]) / V[1];
    vlo = Math.max(0, Math.min(a, b));
    vhi = Math.min(1, Math.max(a, b));
  }
  if (vhi - vlo <= 1e-4) return [];
  const mid0 = toScreen(vp, along(O, U, V, 0.5, vlo), W, H);
  const mid1 = toScreen(vp, along(O, U, V, 0.5, vhi), W, H);
  const rel = mid0 && mid1 ? Math.abs(mid1[2] - mid0[2]) / Math.max(1e-3, Math.min(mid0[2], mid1[2])) : 1;
  // Perspective tilts the two side edges differently; one affine strip can only split that error, so cut finer.
  const c00 = toScreen(vp, along(O, U, V, 0, vlo), W, H);
  const c10 = toScreen(vp, along(O, U, V, 1, vlo), W, H);
  const c01 = toScreen(vp, along(O, U, V, 0, vhi), W, H);
  const c11 = toScreen(vp, along(O, U, V, 1, vhi), W, H);
  const skew = c00 && c10 && c01 && c11
    ? Math.hypot((c10[0] - c00[0]) - (c11[0] - c01[0]), (c10[1] - c00[1]) - (c11[1] - c01[1]))
    : 0;
  const n = clamp(Math.max(Math.ceil(rel * 36), Math.ceil(skew / 1.2)), 1, Math.max(1, Math.min(160, Math.floor(ih / 2))));
  const strips = [];
  for (let k = 0; k < n; k++) {
    const v0 = vlo + ((vhi - vlo) * k) / n;
    const v1 = vlo + ((vhi - vlo) * (k + 1)) / n;
    const sy0 = ih * (1 - v1);
    const sy1 = ih * (1 - v0);
    const tl = toScreen(vp, along(O, U, V, 0, v1), W, H);
    const tr = toScreen(vp, along(O, U, V, 1, v1), W, H);
    const bl = toScreen(vp, along(O, U, V, 0, v0), W, H);
    const br = toScreen(vp, along(O, U, V, 1, v0), W, H);
    if (!tl || !tr || !bl || !br) continue;
    // Best-fit parallelogram of the strip's four projected corners (each corner off by a quarter of the skew).
    const span = Math.max(1e-6, sy1 - sy0);
    const a = ((tr[0] - tl[0]) + (br[0] - bl[0])) / (2 * iw);
    const b = ((tr[1] - tl[1]) + (br[1] - bl[1])) / (2 * iw);
    const c = ((bl[0] - tl[0]) + (br[0] - tr[0])) / (2 * span);
    const d = ((bl[1] - tl[1]) + (br[1] - tr[1])) / (2 * span);
    const cx = (tl[0] + tr[0] + bl[0] + br[0]) / 4;
    const cy = (tl[1] + tr[1] + bl[1] + br[1]) / 4;
    const midRow = (sy0 + sy1) / 2;
    const top = n > 1 ? Math.max(0, Math.floor(sy0) - 1) : Math.max(0, Math.floor(sy0));
    const bot = n > 1 ? Math.min(ih, Math.ceil(sy1) + 1) : Math.min(ih, Math.ceil(sy1));
    strips.push({ a, b, c, d, e: cx - a * iw / 2 - c * midRow, f: cy - b * iw / 2 - d * midRow, sy: top, sh: Math.max(1, bot - top) });
  }
  return strips;
}

// ---------------------------------------------------------------------------
// Pixel post: warm lamp grade, dusk-cooled shadows, vignette.
// ---------------------------------------------------------------------------

function gradePixels(rgba, w, h, warmth, dusk) {
  const out = new Uint8ClampedArray(rgba.length);
  const cx = w * 0.5;
  const cy = h * 0.5;
  const kr = 1 + warmth * 0.55;
  const kg = 1 + warmth * 0.12;
  const kb = 1 - warmth * 0.5;
  for (let y = 0, i = 0; y < h; y++) {
    const ny = (y + 0.5 - cy) / cy;
    for (let x = 0; x < w; x++, i += 4) {
      const nx = (x + 0.5 - cx) / cx;
      const vig = 1 - 0.2 * (nx * nx * 0.75 + ny * ny * 0.95);
      const r = rgba[i];
      const g = rgba[i + 1];
      const b = rgba[i + 2];
      const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      const cool = dusk * 0.18 * (1 - lum) * (1 - lum);
      out[i] = (r * kr - cool * 34) * vig;
      out[i + 1] = (g * kg - cool * 12) * vig;
      out[i + 2] = (b * kb + cool * 46) * vig;
      out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Canvas art (browser only). Painters draw in centimetres, y down, inside a w × h art box.
// ---------------------------------------------------------------------------

function makeCanvas(ctx2d, w, h) {
  const doc = ctx2d?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  throw new Error(`${card.id}: no canvas factory available for renderCanvas()`);
}

const LINE = 0.15;
const FINE = 0.075;

function smoothLoop(pts) {
  const path = new globalThis.Path2D();
  const n = pts.length;
  const mid = (i) => [(pts[i % n][0] + pts[(i + 1) % n][0]) / 2, (pts[i % n][1] + pts[(i + 1) % n][1]) / 2];
  const m0 = mid(n - 1);
  path.moveTo(m0[0], m0[1]);
  for (let i = 0; i < n; i++) {
    const m = mid(i);
    path.quadraticCurveTo(pts[i][0], pts[i][1], m[0], m[1]);
  }
  path.closePath();
  return path;
}

function wobblyEllipse(cx, cy, rx, ry, seed, amp = 0.05, n = 36) {
  const ph = [hash1d(1, seed) * TAU, hash1d(2, seed) * TAU, hash1d(3, seed) * TAU];
  const pts = [];
  for (let k = 0; k < n; k++) {
    const a = (k / n) * TAU;
    const r = 1 + amp * (Math.sin(2 * a + ph[0]) * 0.55 + Math.sin(3 * a + ph[1]) * 0.3 + Math.sin(5 * a + ph[2]) * 0.15);
    pts.push([cx + Math.cos(a) * rx * r, cy + Math.sin(a) * ry * r]);
  }
  return smoothLoop(pts);
}

function polyPath(pts, closed = true) {
  const path = new globalThis.Path2D();
  path.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) path.lineTo(pts[i][0], pts[i][1]);
  if (closed) path.closePath();
  return path;
}

function roundRect(x, y, w, h, r) {
  const p = new globalThis.Path2D();
  p.moveTo(x + r, y);
  p.arcTo(x + w, y, x + w, y + h, r);
  p.arcTo(x + w, y + h, x, y + h, r);
  p.arcTo(x, y + h, x, y, r);
  p.arcTo(x, y, x + w, y, r);
  p.closePath();
  return p;
}

/** One hard shade crescent: fill the shade, then refill the base shifted toward the lamp, clipped to the shape. */
function crescent(g, path, base, shade, dx = -0.24, dy = -0.2) {
  g.save();
  g.clip(path);
  g.fillStyle = shade;
  g.fill(path);
  g.translate(dx, dy);
  g.fillStyle = base;
  g.fill(path);
  g.restore();
}

function ink(g, path, inkHex, w = LINE) {
  g.save();
  g.lineWidth = w;
  g.strokeStyle = inkHex;
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.stroke(path);
  g.restore();
}

function fillInk(g, path, base, shade, inkHex, dx, dy) {
  crescent(g, path, base, shade, dx, dy);
  ink(g, path, inkHex);
}

function textPx(g, str, family, sizeCm, cx, cy, fill, inkHex, strokeCm) {
  const m = g.getTransform();
  const s = Math.hypot(m.a, m.b);
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.font = `${family.weight} ${Math.round(sizeCm * s)}px "${family.name}"`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  // Keep a vertical flip of the art (the closed cover) so the words flip with it.
  g.setTransform(1, 0, 0, Math.sign(m.d) || 1, m.a * cx + m.c * cy + m.e, m.b * cx + m.d * cy + m.f);
  if (strokeCm > 0) {
    g.lineJoin = 'round';
    g.lineWidth = strokeCm * s * 2;
    g.strokeStyle = inkHex;
    g.strokeText(str, 0, 0);
  }
  g.fillStyle = fill;
  g.fillText(str, 0, 0);
  g.restore();
}

const TITLE_FACE = { name: 'MaShanZheng', weight: 400 };
const NUMBER_FACE = { name: 'Barlow', weight: 500 };

const PAINT = {
  ridge(g, w, h, k) {
    const far = [];
    const near = [];
    for (let x = 0; x <= w + 0.001; x += 0.5) {
      far.push([x, h - (5.2 + 1.9 * Math.sin(x * 0.2 + 0.6) + 1.1 * Math.sin(x * 0.45 + 1.7) + 0.35 * Math.sin(x * 1.3))]);
      near.push([x, h - (2.2 + 3.4 * Math.exp(-(((x - 9) / 5.2) ** 2)) + 3.0 * Math.exp(-(((x - 30.5) / 5.8) ** 2)) + 0.45 * Math.sin(x * 0.9 + 0.3))]);
    }
    const farPath = polyPath([[0, h], ...far, [w, h]]);
    const nearPath = polyPath([[0, h], ...near, [w, h]]);
    fillInk(g, farPath, PAL.ridgeFar, PAL.ridgeFarShade, k.ink, -0.35, -0.3);
    fillInk(g, nearPath, PAL.ridgeNear, PAL.ridgeNearShade, k.ink, -0.3, -0.28);
    for (let i = 0; i < 9; i++) {
      const x = 5 + i * 1.15 + (i > 4 ? 18.5 : 0) + hash1d(i, 3) * 0.5;
      const top = near[Math.round(x / 0.5)][1];
      const tri = polyPath([[x - 0.45, top + 1.2], [x, top - 0.15], [x + 0.45, top + 1.2]]);
      g.fillStyle = PAL.pine;
      g.fill(tri);
      ink(g, tri, k.ink, FINE);
    }
  },
  lighthouse(g, w, h, k) {
    const rockPts = [];
    for (let i = 0; i <= 24; i++) {
      const u = i / 24;
      const x = 0.3 + u * (w - 0.6);
      const bump = Math.sin(u * Math.PI) ** 0.7 * 4.6 + 0.3 * Math.sin(u * 17 + 1);
      rockPts.push([x, h - bump]);
    }
    const rock = polyPath([[0.3, h], ...rockPts, [w - 0.3, h]]);
    fillInk(g, rock, PAL.rock, PAL.rockShade, k.ink, -0.4, -0.3);
    const tower = polyPath([[3.6, 15.3], [4.35, 6.0], [6.65, 6.0], [7.4, 15.3]]);
    crescent(g, tower, PAL.tower, PAL.towerShade, -0.3, 0);
    g.save();
    g.clip(tower);
    for (const [y0, y1] of [[7.4, 8.9], [10.4, 11.9], [13.4, 14.9]]) {
      const band = polyPath([[3, y0], [8, y0], [8, y1], [3, y1]]);
      crescent(g, band, PAL.towerRed, PAL.towerRedShade, -0.3, 0);
    }
    g.restore();
    ink(g, tower, k.ink);
    const gallery = roundRect(3.5, 5.4, 4.0, 0.7, 0.15);
    fillInk(g, gallery, PAL.towerRed, PAL.towerRedShade, k.ink, 0, -0.2);
    const lampRoom = roundRect(4.55, 3.5, 1.9, 1.95, 0.12);
    g.fillStyle = PAL.lamp;
    g.fill(lampRoom);
    ink(g, lampRoom, k.ink);
    g.beginPath();
    g.moveTo(5.5, 3.5);
    g.lineTo(5.5, 5.4);
    g.lineWidth = FINE;
    g.strokeStyle = k.ink;
    g.stroke();
    const dome = new globalThis.Path2D();
    dome.moveTo(4.3, 3.55);
    dome.quadraticCurveTo(4.4, 2.1, 5.5, 2.0);
    dome.quadraticCurveTo(6.6, 2.1, 6.7, 3.55);
    dome.closePath();
    fillInk(g, dome, PAL.towerRed, PAL.towerRedShade, k.ink, -0.2, -0.15);
    const knob = wobblyEllipse(5.5, 1.75, 0.3, 0.3, 9, 0.02, 16);
    fillInk(g, knob, PAL.towerRed, PAL.towerRedShade, k.ink, -0.08, -0.08);
    const door = new globalThis.Path2D();
    door.moveTo(5.0, 15.3);
    door.lineTo(5.0, 14.2);
    door.quadraticCurveTo(5.5, 13.6, 6.0, 14.2);
    door.lineTo(6.0, 15.3);
    door.closePath();
    g.fillStyle = PAL.door;
    g.fill(door);
    ink(g, door, k.ink, FINE);
    const win = wobblyEllipse(5.5, 9.8, 0.3, 0.38, 4, 0.02, 16);
    g.fillStyle = PAL.windowDay;
    g.fill(win);
    ink(g, win, k.ink, FINE);
  },
  houses(g, w, h, k) {
    const shore = [];
    for (let i = 0; i <= 30; i++) {
      const u = i / 30;
      shore.push([u * w, h - (4.9 + 0.8 * Math.sin(u * Math.PI) + 0.25 * Math.sin(u * 11))]);
    }
    const hill = polyPath([[0, h], ...shore, [w, h]]);
    fillInk(g, hill, PAL.hill, PAL.hillShade, k.ink, -0.35, -0.25);
    const house = (x0, x1, wallTop, apex, wall, wallShade, roof, roofShade, seed) => {
      const base = h - 5.2;
      const body = polyPath([[x0, base + 0.4], [x0, wallTop], [x1, wallTop], [x1, base + 0.4]]);
      fillInk(g, body, wall, wallShade, k.ink, -0.3, 0);
      const mid = (x0 + x1) / 2;
      const roofPath = new globalThis.Path2D();
      roofPath.moveTo(x0 - 0.55, wallTop + 0.2);
      roofPath.quadraticCurveTo(mid - 0.8, apex + 0.6, mid, apex);
      roofPath.quadraticCurveTo(mid + 0.8, apex + 0.6, x1 + 0.55, wallTop + 0.2);
      roofPath.closePath();
      fillInk(g, roofPath, roof, roofShade, k.ink, -0.25, -0.22);
      const cols = x1 - x0 > 4.6 ? 2 : 1;
      for (let c = 0; c < cols; c++) {
        const wx = cols === 1 ? mid - 0.5 : x0 + 0.85 + c * (x1 - x0 - 2.7);
        const wy = wallTop + 0.75 + hash1d(seed + c, 5) * 0.2;
        const pane = roundRect(wx, wy, 1.0, 1.15, 0.18);
        if (k.variant === 'lit') {
          const glow = g.createRadialGradient(wx + 0.5, wy + 0.58, 0.1, wx + 0.5, wy + 0.58, 1.1);
          glow.addColorStop(0, 'rgba(255, 214, 110, 0.55)');
          glow.addColorStop(1, 'rgba(255, 214, 110, 0)');
          g.save();
          g.clip(body);
          g.fillStyle = glow;
          g.fillRect(wx - 1, wy - 1, 3, 3.2);
          g.restore();
        }
        g.fillStyle = k.variant === 'lit' ? PAL.windowLit : PAL.windowDay;
        g.fill(pane);
        ink(g, pane, k.ink, FINE);
        g.beginPath();
        g.moveTo(wx + 0.5, wy);
        g.lineTo(wx + 0.5, wy + 1.15);
        g.lineWidth = FINE * 0.8;
        g.strokeStyle = k.ink;
        g.stroke();
      }
      return body;
    };
    const chimney = roundRect(6.9, 0.9, 0.8, 1.8, 0.08);
    fillInk(g, chimney, PAL.roofBlue, PAL.roofBlueShade, k.ink, -0.12, 0);
    house(4.9, 10.5, 3.3, 0.55, PAL.wallC, PAL.wallCShade, PAL.roofBlue, PAL.roofBlueShade, 11);
    const h1 = house(0.9, 5.4, 4.4, 2.2, PAL.wallA, PAL.wallAShade, PAL.roofRed, PAL.roofRedShade, 21);
    house(10.2, 14.7, 4.9, 2.8, PAL.wallB, PAL.wallBShade, PAL.roofTeal, PAL.roofTealShade, 31);
    void h1;
    const door = roundRect(1.3, h - 6.45, 0.9, 1.45, 0.3);
    g.fillStyle = PAL.door;
    g.fill(door);
    ink(g, door, k.ink, FINE);
    const bush = wobblyEllipse(14.6, h - 5.3, 0.85, 0.75, 17, 0.08, 24);
    fillInk(g, bush, PAL.ridgeNear, PAL.ridgeNearShade, k.ink, -0.16, -0.14);
  },
  pier(g, w, h, k) {
    for (const px of [1.0, 4.4, 7.8, 11.2, 14.4]) {
      const post = roundRect(px, 2.4, 0.6, h - 2.4 + 0.2, 0.1);
      fillInk(g, post, PAL.wood, PAL.woodShade, k.ink, -0.14, 0);
    }
    const deck = roundRect(0.1, 1.8, w - 0.2, 0.95, 0.18);
    fillInk(g, deck, PAL.wood, PAL.woodShade, k.ink, 0, -0.22);
    for (let x = 1.5; x < w - 0.5; x += 1.45) {
      g.beginPath();
      g.moveTo(x, 1.95);
      g.lineTo(x + 0.05, 2.6);
      g.lineWidth = FINE * 0.8;
      g.strokeStyle = k.ink;
      g.stroke();
    }
    const pole = roundRect(14.95, 0.55, 0.3, 1.35, 0.06);
    g.fillStyle = PAL.woodDark;
    g.fill(pole);
    ink(g, pole, k.ink, FINE);
    const lantern = roundRect(14.65, 0.05, 0.9, 0.75, 0.2);
    g.fillStyle = PAL.lamp;
    g.fill(lantern);
    ink(g, lantern, k.ink, FINE);
    const bollard = roundRect(3.0, 1.15, 0.65, 0.75, 0.22);
    fillInk(g, bollard, PAL.woodDark, '#4f341f', k.ink, -0.08, 0);
  },
  wave(g, w, h, k) {
    const idx = k.index;
    const amp = 0.95 - idx * 0.05;
    const period = 4.4 - idx * 0.15;
    const base = amp + 0.15;
    const phase = hash1d(idx, 41) * period;
    const profile = [];
    const fill = new globalThis.Path2D();
    const edge = new globalThis.Path2D();
    let x = -phase;
    fill.moveTo(x, h + 0.5);
    fill.lineTo(x, base);
    edge.moveTo(x, base);
    const crests = [];
    for (; x < w; x += period) {
      const P = period;
      for (const p of [fill, edge]) {
        p.quadraticCurveTo(x + 0.42 * P, base - 0.08 * amp, x + 0.62 * P, base - amp);
        p.quadraticCurveTo(x + 0.88 * P, base - 1.08 * amp, x + 0.8 * P, base - 0.48 * amp);
        p.quadraticCurveTo(x + 0.83 * P, base + 0.02 * amp, x + P, base);
      }
      crests.push(x);
      profile.push(x);
    }
    fill.lineTo(x, h + 0.5);
    fill.closePath();
    g.save();
    g.beginPath();
    g.rect(0, -1, w, h + 1);
    g.clip();
    crescent(g, fill, PAL.sea[idx], PAL.seaShade[idx], -0.3, -0.26);
    g.strokeStyle = PAL.foam;
    g.lineCap = 'round';
    for (const cx of crests) {
      const P = period;
      g.lineWidth = 0.2;
      g.beginPath();
      g.moveTo(cx + 0.22 * P, base + 0.28 * amp);
      g.quadraticCurveTo(cx + 0.5 * P, base + 0.05 * amp, cx + 0.63 * P, base - 0.6 * amp);
      g.stroke();
      g.lineWidth = 0.13;
      g.beginPath();
      g.arc(cx + 0.74 * P, base - 0.62 * amp, 0.17 * amp, 0, TAU);
      g.stroke();
    }
    g.strokeStyle = PAL.seaShade[idx];
    g.lineWidth = FINE;
    for (let r = 0; r < 3; r++) {
      const y = base + 0.75 + r * 0.7;
      if (y > h - 0.3) break;
      for (let c = 0; c < 9; c++) {
        const x0 = ((c + (r % 2) * 0.5) * w) / 9 + hash2d(c, r, 9 + idx) * 1.5;
        g.beginPath();
        g.moveTo(x0, y);
        g.quadraticCurveTo(x0 + 0.6, y - 0.22, x0 + 1.2, y);
        g.stroke();
      }
    }
    ink(g, edge, k.ink);
    g.restore();
    g.beginPath();
    g.moveTo(0.04, base);
    g.lineTo(0.04, h);
    g.moveTo(w - 0.04, base);
    g.lineTo(w - 0.04, h);
    g.lineWidth = LINE;
    g.strokeStyle = k.ink;
    g.stroke();
  },
  sun(g, w, h, k) {
    const stick = roundRect(w / 2 - 0.26, 5.2, 0.52, h - 5.2 + 0.2, 0.1);
    fillInk(g, stick, PAL.wood, PAL.woodShade, k.ink, -0.12, 0);
    const disc = wobblyEllipse(w / 2, 3.2, 2.9, 2.9, 23, 0.025, 40);
    fillInk(g, disc, PAL.sun, PAL.sunShade, k.ink, -0.45, -0.4);
    g.lineWidth = FINE;
    g.strokeStyle = k.ink;
    g.lineCap = 'round';
    for (const ex of [-0.85, 0.85]) {
      g.beginPath();
      g.arc(w / 2 + ex, 3.0, 0.32, 0.15 * Math.PI, 0.85 * Math.PI);
      g.stroke();
    }
    g.beginPath();
    g.arc(w / 2, 3.65, 0.5, 0.2 * Math.PI, 0.8 * Math.PI);
    g.stroke();
    g.fillStyle = 'rgba(240, 120, 90, 0.55)';
    for (const ex of [-1.55, 1.55]) {
      g.beginPath();
      g.ellipse(w / 2 + ex, 3.7, 0.38, 0.24, 0, 0, TAU);
      g.fill();
    }
  },
  hull(g, w, h, k) {
    const hull = new globalThis.Path2D();
    hull.moveTo(0.1, 0.55);
    hull.quadraticCurveTo(4.6, 1.05, w - 0.05, 0.05);
    hull.quadraticCurveTo(w - 0.6, 2.5, w - 2.0, h - 0.1);
    hull.lineTo(1.4, h - 0.1);
    hull.quadraticCurveTo(0.35, 2.3, 0.1, 0.55);
    hull.closePath();
    crescent(g, hull, PAL.hull, PAL.hullShade, -0.3, -0.25);
    g.save();
    g.clip(hull);
    const band = new globalThis.Path2D();
    band.moveTo(0, 1.25);
    band.quadraticCurveTo(4.6, 1.7, w, 0.75);
    band.lineTo(w, 1.25);
    band.quadraticCurveTo(4.6, 2.2, 0, 1.75);
    band.closePath();
    g.fillStyle = PAL.hullStripe;
    g.fill(band);
    g.restore();
    ink(g, hull, k.ink);
    const eye = wobblyEllipse(w - 1.25, 1.55, 0.42, 0.34, 3, 0.02, 18);
    g.fillStyle = '#fffdf6';
    g.fill(eye);
    ink(g, eye, k.ink, FINE);
    g.fillStyle = k.ink;
    g.beginPath();
    g.arc(w - 1.15, 1.58, 0.17, 0, TAU);
    g.fill();
  },
  sail(g, w, h, k) {
    const mast = roundRect(w / 2 - 0.2, 0.2, 0.4, h - 0.2, 0.1);
    fillInk(g, mast, PAL.wood, PAL.woodShade, k.ink, -0.1, 0);
    const sail = new globalThis.Path2D();
    sail.moveTo(0.7, 0.9);
    sail.quadraticCurveTo(3.1, 0.2, w - 0.6, 0.45);
    sail.lineTo(w - 0.1, h - 1.6);
    sail.quadraticCurveTo(3.0, h - 1.1, 0.1, h - 1.4);
    sail.closePath();
    crescent(g, sail, PAL.sail, PAL.sailShade, -0.32, -0.25);
    g.save();
    g.clip(sail);
    g.strokeStyle = PAL.batten;
    g.lineWidth = 0.11;
    for (let i = 1; i <= 5; i++) {
      const y = 0.6 + i * ((h - 2.2) / 6);
      g.beginPath();
      g.moveTo(0, y + 0.15);
      g.quadraticCurveTo(w / 2, y - 0.25, w, y + 0.05);
      g.stroke();
    }
    g.restore();
    ink(g, sail, k.ink);
    const disc = wobblyEllipse(w / 2 - 0.1, 3.9, 1.25, 1.2, 8, 0.02, 24);
    g.fillStyle = PAL.sailDisc;
    g.fill(disc);
    ink(g, disc, k.ink, FINE);
    textPx(g, SCREEN_TEXT.sailNo, NUMBER_FACE, 1.45, w / 2 - 0.1, 3.95, k.ink, k.ink, 0);
  },
  fisher(g, w, h, k) {
    const body = new globalThis.Path2D();
    body.moveTo(0.85, 3.05);
    body.quadraticCurveTo(1.8, 2.75, 2.75, 3.05);
    body.lineTo(3.15, h);
    body.lineTo(0.45, h);
    body.closePath();
    fillInk(g, body, PAL.jacket, PAL.jacketShade, k.ink, -0.2, -0.1);
    g.beginPath();
    g.moveTo(1.8, 3.0);
    g.lineTo(1.8, h - 0.3);
    g.lineWidth = FINE;
    g.strokeStyle = k.ink;
    g.stroke();
    const face = wobblyEllipse(1.8, 2.35, 0.98, 0.9, 12, 0.02, 28);
    fillInk(g, face, PAL.skin, PAL.skinShade, k.ink, -0.18, -0.12);
    g.fillStyle = k.ink;
    if (k.variant === 'blink') {
      g.lineWidth = FINE;
      g.strokeStyle = k.ink;
      for (const ex of [1.42, 2.18]) {
        g.beginPath();
        g.arc(ex, 2.42, 0.14, 0.1 * Math.PI, 0.9 * Math.PI);
        g.stroke();
      }
    } else {
      for (const ex of [1.42, 2.18]) {
        g.beginPath();
        g.ellipse(ex, 2.45, 0.11, 0.15, 0, 0, TAU);
        g.fill();
      }
      g.fillStyle = '#ffffff';
      for (const ex of [1.45, 2.21]) {
        g.beginPath();
        g.arc(ex, 2.4, 0.04, 0, TAU);
        g.fill();
      }
    }
    g.fillStyle = 'rgba(240, 130, 115, 0.6)';
    for (const ex of [1.05, 2.55]) {
      g.beginPath();
      g.ellipse(ex, 2.78, 0.22, 0.14, 0, 0, TAU);
      g.fill();
    }
    g.beginPath();
    g.arc(1.8, 2.72, 0.24, 0.15 * Math.PI, 0.85 * Math.PI);
    g.lineWidth = FINE;
    g.strokeStyle = k.ink;
    g.stroke();
    const hat = new globalThis.Path2D();
    hat.moveTo(0.05, 1.72);
    hat.quadraticCurveTo(1.0, 0.75, 1.8, 0.08);
    hat.quadraticCurveTo(2.6, 0.75, 3.55, 1.72);
    hat.quadraticCurveTo(1.8, 2.0, 0.05, 1.72);
    hat.closePath();
    crescent(g, hat, PAL.straw, PAL.strawShade, -0.22, -0.18);
    g.save();
    g.clip(hat);
    g.strokeStyle = PAL.strawShade;
    g.lineWidth = FINE * 0.8;
    for (let i = -3; i <= 3; i++) {
      g.beginPath();
      g.moveTo(1.8, 0.08);
      g.lineTo(1.8 + i * 0.55, 1.95);
      g.stroke();
    }
    g.restore();
    ink(g, hat, k.ink);
  },
  arm(g, w, h, k) {
    const sleeve = roundRect(0.08, 0.05, w - 0.16, h - 0.65, 0.3);
    fillInk(g, sleeve, PAL.jacket, PAL.jacketShade, k.ink, -0.12, 0);
    const hand = wobblyEllipse(w / 2, h - 0.42, 0.36, 0.36, 5, 0.03, 16);
    fillInk(g, hand, PAL.skin, PAL.skinShade, k.ink, -0.08, -0.06);
  },
  gull(g, w, h, k) {
    const up = k.variant === 'up';
    const wingFar = up
      ? polyPath([[1.5, 1.5], [0.9, 0.15], [2.3, 1.35]])
      : polyPath([[1.4, 1.5], [0.4, 2.45], [2.4, 1.7]]);
    const wingNear = up
      ? polyPath([[1.9, 1.5], [2.6, 0.1], [2.9, 1.45]])
      : polyPath([[2.0, 1.55], [3.0, 2.5], [2.9, 1.6]]);
    for (const wing of [wingFar]) {
      fillInk(g, wing, PAL.gullShade, PAL.gullTip, k.ink, 0.25, up ? 0.35 : -0.35);
    }
    const body = wobblyEllipse(2.1, 1.65, 1.15, 0.5, 31, 0.03, 24);
    fillInk(g, body, PAL.gull, PAL.gullShade, k.ink, -0.12, -0.12);
    const tail = polyPath([[1.05, 1.55], [0.15, 1.25], [0.35, 1.95]]);
    fillInk(g, tail, PAL.gull, PAL.gullShade, k.ink, 0, -0.1);
    const head = wobblyEllipse(3.25, 1.3, 0.48, 0.44, 37, 0.02, 20);
    fillInk(g, head, PAL.gull, PAL.gullShade, k.ink, -0.08, -0.08);
    const beak = polyPath([[3.65, 1.25], [4.35, 1.42], [3.65, 1.55]]);
    g.fillStyle = PAL.beak;
    g.fill(beak);
    ink(g, beak, k.ink, FINE);
    g.fillStyle = k.ink;
    g.beginPath();
    g.arc(3.35, 1.2, 0.08, 0, TAU);
    g.fill();
    fillInk(g, wingNear, PAL.gull, PAL.gullTip, k.ink, -0.3, up ? 0.4 : -0.4);
  },
  buoy(g, w, h, k) {
    const flagPole = roundRect(w / 2 - 0.07, 0.3, 0.14, 2.3, 0.05);
    g.fillStyle = k.ink;
    g.fill(flagPole);
    const flag = polyPath([[w / 2 + 0.05, 0.35], [w / 2 + 1.25, 0.75], [w / 2 + 0.05, 1.2]]);
    fillInk(g, flag, PAL.flag, '#e3ae2c', k.ink, -0.08, -0.06);
    const top = polyPath([[w / 2 - 0.55, 2.7], [w / 2, 1.9], [w / 2 + 0.55, 2.7]]);
    fillInk(g, top, PAL.buoyRed, PAL.buoyRedShade, k.ink, -0.1, 0);
    const body = roundRect(0.5, 2.6, w - 1.0, h - 2.6 + 0.3, 0.9);
    crescent(g, body, PAL.buoyRed, PAL.buoyRedShade, -0.3, 0);
    g.save();
    g.clip(body);
    const stripe = polyPath([[0, 4.1], [w, 3.9], [w, 4.9], [0, 5.1]]);
    crescent(g, stripe, PAL.buoyWhite, '#e2d6c2', -0.3, 0);
    g.restore();
    ink(g, body, k.ink);
  },
  rocks(g, w, h, k) {
    // Drawn on a 9.4 × 4.8 layout, scaled to the piece's box.
    g.scale(w / 9.4, h / 4.8);
    w = 9.4;
    h = 4.8;
    const weeds = [[1.0, 0.3], [2.3, 1.2], [6.9, 0.7], [8.4, 1.4]];
    for (const [x, top] of weeds) {
      const frond = new globalThis.Path2D();
      frond.moveTo(x - 0.35, h);
      frond.quadraticCurveTo(x - 0.9, (h + top) / 2, x, top);
      frond.quadraticCurveTo(x + 0.5, (h + top) / 2, x + 0.35, h);
      frond.closePath();
      fillInk(g, frond, PAL.weed, PAL.weedShade, k.ink, -0.14, 0);
    }
    const big = wobblyEllipse(4.0, h - 0.4, 3.2, 2.6, 51, 0.08, 30);
    const small = wobblyEllipse(7.4, h - 0.2, 1.8, 1.5, 53, 0.1, 24);
    g.save();
    g.beginPath();
    g.rect(0, -1, w, h + 1);
    g.clip();
    fillInk(g, big, PAL.rock, PAL.rockShade, k.ink, -0.35, -0.3);
    fillInk(g, small, PAL.rock, PAL.rockShade, k.ink, -0.25, -0.22);
    g.restore();
    const star = new globalThis.Path2D();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const r = i % 2 === 0 ? 0.72 : 0.3;
      const px = 3.4 + Math.cos(a) * r;
      const py = h - 2.1 + Math.sin(a) * r;
      if (i === 0) star.moveTo(px, py);
      else star.lineTo(px, py);
    }
    star.closePath();
    fillInk(g, star, PAL.star, '#d06a28', k.ink, -0.08, -0.08);
  },
  sign(g, w, h, k) {
    for (const ex of [2.2, w - 2.2]) {
      const ring = new globalThis.Path2D();
      ring.arc(ex, 0.65, 0.45, 0, TAU);
      g.lineWidth = 0.18;
      g.strokeStyle = '#9a8a6a';
      g.stroke(ring);
      ink(g, ring, k.ink, FINE * 0.8);
    }
    const board = roundRect(0.15, 0.95, w - 0.3, h - 1.1, 0.55);
    fillInk(g, board, PAL.signWood, PAL.signWoodShade, k.ink, -0.3, -0.28);
    g.save();
    g.clip(board);
    g.strokeStyle = PAL.signWoodShade;
    g.lineWidth = FINE * 0.7;
    for (let i = 0; i < 6; i++) {
      const y = 1.3 + i * 0.85;
      g.beginPath();
      g.moveTo(0, y);
      g.bezierCurveTo(w * 0.3, y + 0.25, w * 0.6, y - 0.25, w, y + 0.1);
      g.stroke();
    }
    g.restore();
    const panel = roundRect(1.1, 1.75, w - 2.2, h - 2.6, 0.35);
    g.fillStyle = PAL.signPanel;
    g.fill(panel);
    ink(g, panel, k.ink, FINE);
    textPx(g, SCREEN_TEXT.title, TITLE_FACE, 3.7, w / 2, 1.75 + (h - 2.6) / 2 + 0.1, PAL.signGold, k.ink, 0.11);
  },
  curtain(g, w, h, k) {
    const edge = [];
    for (let x = 0; x <= w + 0.001; x += 0.4) {
      const scallop = Math.abs(Math.sin((x / w) * Math.PI * 7 + 0.4));
      edge.push([x, h - 0.2 - scallop * 1.6 - 0.3 * Math.sin(x * 0.7)]);
    }
    const sheet = polyPath([[0, 0], [w, 0], ...edge.reverse()]);
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, PAL.duskTop);
    grad.addColorStop(0.45, PAL.duskMid);
    grad.addColorStop(0.8, PAL.duskLow);
    grad.addColorStop(1, PAL.duskEdge);
    g.save();
    g.clip(sheet);
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 26; i++) {
      const sx = hash1d(i, 61) * w;
      const sy = 6.5 + hash1d(i, 67) * 11;
      const r = 0.12 + hash1d(i, 71) * 0.2;
      g.fillStyle = 'rgba(255, 246, 214, 0.9)';
      g.beginPath();
      g.moveTo(sx, sy - r * 2);
      g.quadraticCurveTo(sx, sy, sx + r * 2, sy);
      g.quadraticCurveTo(sx, sy, sx, sy + r * 2);
      g.quadraticCurveTo(sx, sy, sx - r * 2, sy);
      g.quadraticCurveTo(sx, sy, sx, sy - r * 2);
      g.fill();
    }
    for (const [cx, cy, rx] of [[9, 19.5, 4.2], [24, 22.5, 3.4]]) {
      const cloud = wobblyEllipse(cx, cy, rx, rx * 0.36, cx * 3, 0.12, 30);
      crescent(g, cloud, 'rgba(255, 214, 196, 0.85)', 'rgba(214, 150, 160, 0.85)', -0.2, -0.25);
    }
    g.restore();
    const moon = new globalThis.Path2D();
  moon.arc(31, 10.5, 2.1, 0, TAU);
  const bite = new globalThis.Path2D();
  bite.arc(31.9, 9.8, 1.75, 0, TAU);
  g.save();
  g.clip(sheet);
  crescent(g, moon, PAL.moon, PAL.moonShade, 0.18, 0.15);
  g.clip(moon);
  g.fillStyle = grad;
  g.fill(bite);
  g.lineWidth = FINE;
  g.strokeStyle = k.ink;
  g.stroke(bite);
  g.restore();
  g.save();
  const outside = new globalThis.Path2D();
  outside.rect(-1, -1, w + 2, h + 2);
  outside.arc(31.9, 9.8, 1.75, 0, TAU);
  g.clip(outside, 'evenodd');
  ink(g, moon, k.ink, FINE);
  g.restore();
    ink(g, polyPath(edge, false), k.ink);
  },
  beam(g, w, h, k) {
    const fan = new globalThis.Path2D();
    fan.moveTo(0.3, h / 2 - 0.25);
    fan.lineTo(w - 0.6, 0.2);
    fan.quadraticCurveTo(w + 0.2, h / 2, w - 0.6, h - 0.2);
    fan.lineTo(0.3, h / 2 + 0.25);
    fan.closePath();
    const grad = g.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, '#fff3b0');
    grad.addColorStop(1, '#ffe08a');
    g.fillStyle = grad;
    g.fill(fan);
    g.strokeStyle = 'rgba(255, 255, 255, 0.7)';
    g.lineWidth = 0.12;
    for (let i = 1; i <= 3; i++) {
      g.beginPath();
      g.moveTo(1.5, h / 2);
      g.lineTo(w - 1.2, h / 2 + (i - 2) * 1.6);
      g.stroke();
    }
    ink(g, fan, k.ink, FINE);
  },
  sky(g, w, h, k) {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, PAL.skyTop);
    grad.addColorStop(1, PAL.skyLow);
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    for (const [cx, cy, rx, seed] of [[9, 7, 4.6, 3], [27, 4.5, 3.6, 7], [38, 11, 3.2, 11]]) {
      for (let j = 0; j < 4; j++) {
        const blob = wobblyEllipse(cx - rx * 0.6 + j * rx * 0.42, cy - Math.sin((j / 3) * Math.PI) * 0.9, rx * 0.42, rx * 0.36, seed + j, 0.06, 24);
        crescent(g, blob, PAL.cloud, PAL.cloudShade, -0.15, -0.3);
      }
    }
    g.strokeStyle = k.ink;
    g.globalAlpha = 0.55;
    g.lineWidth = FINE;
    for (const [bx, by] of [[18, 8.5], [19.6, 9.4], [33, 16]]) {
      g.beginPath();
      g.moveTo(bx - 0.6, by);
      g.quadraticCurveTo(bx - 0.3, by - 0.35, bx, by);
      g.quadraticCurveTo(bx + 0.3, by - 0.35, bx + 0.6, by);
      g.stroke();
    }
    g.globalAlpha = 1;
    const gutter = g.createLinearGradient(0, h - 1.4, 0, h);
    gutter.addColorStop(0, 'rgba(60, 40, 20, 0)');
    gutter.addColorStop(1, 'rgba(60, 40, 20, 0.22)');
    g.fillStyle = gutter;
    g.fillRect(0, h - 1.4, w, 1.4);
    g.strokeStyle = PAL.pageLine;
    g.lineWidth = 0.12;
    g.strokeRect(0.06, 0.06, w - 0.12, h - 0.12);
  },
  cover(g, w, h) {
    // Drawn upside down: seen from the front while the closed board lies flat, its top edge is nearest the lens.
    g.translate(0, h);
    g.scale(1, -1);
    g.fillStyle = PAL.cloth;
    g.fillRect(0, 0, w, h);
    g.strokeStyle = PAL.clothLine;
    g.lineWidth = 0.05;
    for (let y = 0.1; y < h; y += 0.18) {
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(w, y);
      g.stroke();
    }
    g.strokeStyle = PAL.foil;
    g.lineWidth = 0.16;
    g.strokeRect(1.6, 1.6, w - 3.2, h - 3.2);
    g.lineWidth = 0.07;
    g.strokeRect(2.1, 2.1, w - 4.2, h - 4.2);
    textPx(g, SCREEN_TEXT.title, TITLE_FACE, 8.5, w / 2, h * 0.43, PAL.foil, PAL.foil, 0);
    g.lineWidth = 0.12;
    g.beginPath();
    for (let i = 0; i < 6; i++) {
      const x0 = w / 2 - 6 + i * 2;
      g.moveTo(x0, h * 0.66);
      g.quadraticCurveTo(x0 + 1, h * 0.66 - 0.9, x0 + 2, h * 0.66);
    }
    g.stroke();
  },
  ground(g, w, h) {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, PAL.seaPage);
    grad.addColorStop(1, PAL.seaPageDeep);
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    g.fillStyle = PAL.sand;
    g.beginPath();
    g.moveTo(w * 0.55, 0);
    g.quadraticCurveTo(w * 0.7, 8, w, 10);
    g.lineTo(w, 0);
    g.closePath();
    g.fill();
    g.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    g.lineWidth = 0.1;
    for (let i = 0; i < 40; i++) {
      const x = hash1d(i, 81) * w;
      const y = 6 + hash1d(i, 83) * (h - 7);
      g.beginPath();
      g.moveTo(x, y);
      g.quadraticCurveTo(x + 0.6, y - 0.25, x + 1.2, y);
      g.stroke();
    }
  },
  block(g, w, h) {
    g.fillStyle = PAL.page;
    g.fillRect(0, 0, w, h);
    g.strokeStyle = PAL.pageLine;
    g.lineWidth = 0.025;
    for (let y = 0.05; y < h; y += 0.09) {
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(w, y);
      g.stroke();
    }
  },
  cloth(g, w, h) {
    g.fillStyle = PAL.cloth;
    g.fillRect(0, 0, w, h);
    g.strokeStyle = PAL.clothLine;
    g.lineWidth = 0.06;
    for (let y = 0.1; y < h; y += 0.2) {
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(w, y);
      g.stroke();
    }
  },
};

function paintDesk(make, w, h, res) {
  const iw = Math.round(w * res);
  const ih = Math.round(h * res);
  const c = make(iw, ih);
  const g = c.getContext('2d');
  const img = g.createImageData(iw, ih);
  const base = parseHexColor(PAL.desk);
  const dark = parseHexColor(PAL.deskDark);
  const light = parseHexColor(PAL.deskLight);
  for (let y = 0, i = 0; y < ih; y++) {
    for (let x = 0; x < iw; x++, i += 4) {
      // Grain runs along x (the planks), wavy and low-contrast; it sits out of focus behind the book.
      const warp = fbm2d(x * 0.012, y * 0.06, { octaves: 3, seed: 91 });
      const fleck = fbm2d(x * 0.08, y * 0.5, { octaves: 2, seed: 97 }) - 0.5;
      const ring = Math.sin(y * 0.42 + warp * 9 + Math.sin(x * 0.008) * 1.5);
      const plank = (Math.floor(y / (22 * res)) % 2) * 0.08;
      const t = clamp(0.5 + 0.2 * ring + 0.18 * fleck + plank, 0, 1);
      const seam = (y % Math.round(22 * res)) < 1 ? 0.7 : 1;
      const col = t < 0.5 ? [lerp(dark[0], base[0], t * 2), lerp(dark[1], base[1], t * 2), lerp(dark[2], base[2], t * 2)]
        : [lerp(base[0], light[0], (t - 0.5) * 2), lerp(base[1], light[1], (t - 0.5) * 2), lerp(base[2], light[2], (t - 0.5) * 2)];
      img.data[i] = col[0] * seam;
      img.data[i + 1] = col[1] * seam;
      img.data[i + 2] = col[2] * seam;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return { front: c, back: c, iw, ih, geom: { cw: w, ch: h, ox: 0, oy: 0 } };
}

function paintRoom(make) {
  const c = make(192, 108);
  const g = c.getContext('2d');
  const wall = g.createLinearGradient(0, 0, 0, 108);
  wall.addColorStop(0, '#6b5444');
  wall.addColorStop(0.6, '#4a3a2f');
  wall.addColorStop(1, '#3a2d25');
  g.fillStyle = wall;
  g.fillRect(0, 0, 192, 108);
  const win = g.createRadialGradient(156, 26, 2, 156, 26, 46);
  win.addColorStop(0, 'rgba(255, 236, 200, 0.9)');
  win.addColorStop(1, 'rgba(255, 236, 200, 0)');
  g.fillStyle = win;
  g.fillRect(100, 0, 92, 80);
  const shade = g.createLinearGradient(0, 0, 192, 0);
  shade.addColorStop(0, 'rgba(36, 26, 20, 0.35)');
  shade.addColorStop(0.5, 'rgba(36, 26, 20, 0)');
  g.fillStyle = shade;
  g.fillRect(0, 0, 192, 108);
  for (let i = 0; i < 14; i++) {
    const x = hash1d(i, 201) * 192;
    const y = 8 + hash1d(i, 203) * 60;
    const r = 3 + hash1d(i, 207) * 6;
    const b = g.createRadialGradient(x, y, 0, x, y, r);
    b.addColorStop(0, 'rgba(255, 210, 150, 0.35)');
    b.addColorStop(0.8, 'rgba(255, 210, 150, 0.22)');
    b.addColorStop(1, 'rgba(255, 210, 150, 0)');
    g.fillStyle = b;
    g.beginPath();
    g.arc(x, y, r, 0, TAU);
    g.fill();
  }
  return c;
}

/** Art definitions: size (cm), art resolution (px/cm), hinged (no padding below the fold line), cut finishing. */
const ART = {
  ridge: { w: 41, h: 8.5, res: 20, hinged: true, gap: 1.5 },
  lighthouse: { w: 11, h: 19, res: 24, hinged: true, gap: 2.2 },
  houses: { w: 15.5, h: 11, res: 24, hinged: true, gap: 2.0, variants: ['day', 'lit'] },
  pier: { w: 16, h: 4.8, res: 24, hinged: true, gap: 1.5 },
  wave: { w: 43, res: 22, hinged: true, gap: 1.5 },
  buoy: { w: 3.4, h: 6.6, res: 28, hinged: true, gap: 1.8 },
  rocks: { w: 7.6, h: 3.9, res: 26, hinged: true, gap: 1.8 },
  sun: { w: 6.6, h: 19, res: 22, hinged: true, gap: 0.9 },
  hull: { w: 9.6, h: 3.4, res: 32, hinged: false, gap: 1.2 },
  sail: { w: 6.2, h: 9.2, res: 30, hinged: false, gap: 1.2 },
  fisher: { w: 3.6, h: 4.8, res: 40, hinged: false, gap: 0.8, variants: ['open', 'blink'] },
  arm: { w: 0.8, h: 2.2, res: 40, hinged: false, gap: 0.6 },
  gull: { w: 4.4, h: 2.6, res: 32, hinged: false, gap: 2.4, variants: ['up', 'down'] },
  sign: { w: 16, h: 6.6, res: 30, hinged: false, gap: 2.6 },
  curtain: { w: 43.2, h: 30, res: 16, hinged: false, gap: 0.5 },
  beam: { w: 22, h: 7, res: 16, hinged: false, gap: 0.6 },
};

function bakeCut(make, painter, def, p, variant, extra = {}) {
  const res = def.res;
  const border = p.borderWidth * res;
  const drop = Math.max(1, Math.round(0.08 * res));
  const thick = 0.05 * res;
  const soft = 0.22 * res;
  const pad = Math.ceil(border + thick + drop + soft * 2.5 + 2);
  const aw = Math.round(def.w * res);
  const ah = Math.round(def.h * res);
  const iw = aw + 2 * pad;
  const ih = ah + pad + (def.hinged ? 0 : pad);
  const c = make(iw, ih);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.setTransform(res, 0, 0, res, pad, pad);
  painter(g, def.w, def.h, { ink: p.inkColor, variant, ...extra });
  g.setTransform(1, 0, 0, 1, 0, 0);
  const art = g.getImageData(0, 0, iw, ih).data;
  const seed = 13 + Math.round(def.w * 7 + def.h * 3);
  const fin = finishCutout(art, iw, ih, {
    border,
    drop,
    thick,
    borderRgb: parseHexColor(p.borderColor),
    edgeRgb: parseHexColor(PAL.cardEdge),
    backRgb: parseHexColor(PAL.paperBack),
    grain: 0.07,
    seed,
  });
  const toCanvas = (rgba) => {
    const out = make(iw, ih);
    const og = out.getContext('2d');
    const img = og.createImageData(iw, ih);
    img.data.set(rgba);
    og.putImageData(img, 0, 0);
    return out;
  };
  const silRgba = new Uint8ClampedArray(iw * ih * 4);
  for (let i = 0; i < iw * ih; i++) {
    silRgba[i * 4] = 34;
    silRgba[i * 4 + 1] = 24;
    silRgba[i * 4 + 2] = 20;
    silRgba[i * 4 + 3] = fin.alpha[i];
  }
  const sil = toCanvas(silRgba);
  const shadow = make(iw, ih);
  const sg = shadow.getContext('2d');
  sg.filter = `blur(${soft.toFixed(1)}px)`;
  sg.drawImage(sil, 0, 0);
  sg.filter = 'none';
  return {
    front: toCanvas(fin.front),
    back: toCanvas(fin.back),
    sil,
    shadow,
    iw,
    ih,
    geom: { cw: iw / res, ch: ih / res, ox: pad / res, oy: def.hinged ? 0 : pad / res },
    gap: def.gap,
  };
}

function bakePlain(make, painter, w, h, res, p) {
  const iw = Math.round(w * res);
  const ih = Math.round(h * res);
  const c = make(iw, ih);
  const g = c.getContext('2d');
  g.setTransform(res, 0, 0, res, 0, 0);
  painter(g, w, h, { ink: p.inkColor });
  return { front: c, back: c, iw, ih, geom: { cw: w, ch: h, ox: 0, oy: 0 } };
}

function bakeAll(ctx2d, p) {
  const make = (w, h) => makeCanvas(ctx2d, w, h);
  const A = {};
  for (const [id, def] of Object.entries(ART)) {
    if (id === 'wave') continue;
    const variants = def.variants ?? ['main'];
    A[id] = {};
    for (const v of variants) A[id][v] = bakeCut(make, PAINT[id], def, p, v);
  }
  A.wave = STAGE.filter((s) => s.id.startsWith('wave')).map((s, index) => bakeCut(make, PAINT.wave, { ...ART.wave, h: s.h }, p, 'main', { index }));
  A.sky = bakePlain(make, PAINT.sky, BOOK.width, BOOK.boardHeight, 18, p);
  A.cover = bakePlain(make, PAINT.cover, BOOK.width, BOOK.boardHeight, 18, p);
  A.ground = bakePlain(make, PAINT.ground, BOOK.width, BOOK.depth, 12, p);
  A.block = bakePlain(make, PAINT.block, BOOK.width, BOOK.blockHeight, 24, p);
  A.cloth = bakePlain(make, PAINT.cloth, BOOK.width + 2 * BOOK.coverPad, BOOK.depth + 2 * BOOK.coverPad, 8, p);
  A.clothEdge = bakePlain(make, PAINT.cloth, BOOK.width + 2 * BOOK.coverPad, 0.4, 24, p);
  A.desk = paintDesk(make, 220, 150, 4);
  A.room = paintRoom(make);
  return A;
}

// ---------------------------------------------------------------------------
// Frame assembly
// ---------------------------------------------------------------------------

const X = [1, 0, 0];
const UP = [0, 1, 0];
const BAND_DEPTH = [3, 10, 18, 27];
const bandOf = (z) => (z < 6 ? 0 : z < 14 ? 1 : z < 24 ? 2 : 3);

function hingeAxis(angleDeg, fold) {
  const a = (angleDeg * Math.PI) / 180;
  return [0, Math.sin(a), fold === 'back' ? -Math.cos(a) : Math.cos(a)];
}

function blurForDepth(st, z, W) {
  const eye = st.cam.eye;
  const d = Math.hypot(0, 6 - eye[1], z - eye[2]);
  const coc = st.params.aperture * 520 * Math.abs(1 / st.focus.dist - 1 / d) * (W / 1280);
  return Math.min(10 * (W / 1280), coc);
}

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  let assets = null;
  let bands = null;
  let bloom = null;
  let scratch = null;

  function drawStrips(g, img, strips, dx = 0, dy = 0) {
    for (const s of strips) {
      g.setTransform(s.a, s.b, s.c, s.d, s.e + dx, s.f + dy);
      g.drawImage(img, 0, s.sy, img.width, s.sh, 0, s.sy, img.width, s.sh);
    }
  }

  /** Strips overlap by a row to hide seams; drawn see-through that overlap would show as lines, so flatten first. */
  function drawSoft(g, img, strips, alpha) {
    g.globalAlpha = alpha;
    if (strips.length <= 1 || alpha >= 0.999) {
      drawStrips(g, img, strips);
      g.globalAlpha = 1;
      return;
    }
    const sg = scratch.getContext('2d');
    sg.setTransform(1, 0, 0, 1, 0, 0);
    sg.clearRect(0, 0, scratch.width, scratch.height);
    sg.imageSmoothingEnabled = true;
    sg.imageSmoothingQuality = 'high';
    sg.globalAlpha = 1;
    drawStrips(sg, img, strips);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(scratch, 0, 0);
    g.globalAlpha = 1;
  }

  function drawCard(g, view, asset, place, opts = {}) {
    const { vp, W, H, eye } = view;
    const strips = stripPlan(place, vp, W, H, asset.iw, asset.ih, opts.clip ?? null);
    if (!strips.length) return;
    const front = facesEye(place, eye);
    const shadowAlpha = opts.shadow ?? 0;
    if (asset.shadow && shadowAlpha > 0.01) {
      const gap = asset.gap ?? 1.5;
      const S = [SHADOW_DIR[0] * gap, SHADOW_DIR[1] * gap, SHADOW_DIR[2] * gap];
      const moved = { O: [place.O[0] + S[0], place.O[1] + S[1], place.O[2] + S[2]], U: place.U, V: place.V };
      const sStrips = stripPlan(moved, vp, W, H, asset.iw, asset.ih, opts.clip ?? null);
      drawSoft(g, asset.shadow, sStrips, shadowAlpha * (opts.alpha ?? 1));
    }
    drawSoft(g, front ? asset.front : asset.back, strips, opts.alpha ?? 1);
    if (asset.sil) {
      const { U, V } = place;
      let n = [U[1] * V[2] - U[2] * V[1], U[2] * V[0] - U[0] * V[2], U[0] * V[1] - U[1] * V[0]];
      const ln = Math.hypot(n[0], n[1], n[2]) || 1;
      n = n.map((c) => (c / ln) * (front ? 1 : -1));
      const ndl = n[0] * TO_LAMP[0] + n[1] * TO_LAMP[1] + n[2] * TO_LAMP[2];
      const ref = 0.6 + 0.4 * TO_LAMP[2];
      const lit = clamp((0.6 + 0.4 * Math.max(0, ndl)) / ref, 0.5, 1);
      if (lit < 0.985) {
        drawSoft(g, asset.sil, strips, (1 - lit) * 0.8 * (opts.alpha ?? 1));
      }
    }
    if (opts.overlay && opts.overlayAlpha > 0.01) {
      drawSoft(g, front ? opts.overlay.front : opts.overlay.back, strips, opts.overlayAlpha * (opts.alpha ?? 1));
    }
    g.globalAlpha = 1;
  }

  function drawLine(g, view, a, b, width, color) {
    const pa = toScreen(view.vp, a, view.W, view.H);
    const pb = toScreen(view.vp, b, view.W, view.H);
    if (!pa || !pb) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.strokeStyle = color;
    g.lineWidth = Math.max(0.8, (width * view.H) / Math.max(1, (pa[2] + pb[2]) * 0.5) * 1.9);
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(pa[0], pa[1]);
    g.lineTo(pb[0], pb[1]);
    g.stroke();
  }

  function render(ctx2d, size, st) {
    const [W, H] = size;
    const p = st.params ?? resolved;
    if (!assets) assets = bakeAll(ctx2d, p);
    if (!bands || bands[0].width !== W || bands[0].height !== H) {
      bands = [0, 1, 2, 3].map(() => makeCanvas(ctx2d, W, H));
      bloom = makeCanvas(ctx2d, Math.max(1, Math.round(W / 4)), Math.max(1, Math.round(H / 4)));
      scratch = makeCanvas(ctx2d, W, H);
    }
    const eye = st.cam.eye;
    const view = {
      vp: mat4.mul(mat4.perspective(st.cam.fov, W / H, 0.5, 900), mat4.lookAt(eye, st.cam.target, UP)),
      W,
      H,
      eye,
    };
    const ink = p.inkColor;

    // 0. The real room behind the book: tiny canvas stretched up, so it is soft for free.
    ctx2d.save();
    ctx2d.setTransform(1, 0, 0, 1, 0, 0);
    ctx2d.imageSmoothingEnabled = true;
    ctx2d.imageSmoothingQuality = 'high';
    const px = -eye[0] * 3 * (W / 1280);
    const py = (eye[1] - 10) * 2.2 * (H / 720);
    ctx2d.drawImage(assets.room, -W * 0.08 + px, -H * 0.08 + py, W * 1.16, H * 1.16);
    ctx2d.restore();

    const gs = bands.map((c) => {
      const g = c.getContext('2d');
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, W, H);
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      return g;
    });
    const items = [];
    const add = (z, fn) => items.push({ z, band: bandOf(z), fn });

    // 1. Desk, the book's lower half and the ground page.
    const g0 = gs[0];
    const flat = (asset, x0, y, zNear) => placeCard(asset.geom, [x0, y, zNear], X, [0, 0, -1]);
    drawCard(g0, view, assets.desk, flat(assets.desk, -110, -BOOK.blockHeight - 0.4, 60));
    const cw = BOOK.width + 2 * BOOK.coverPad;
    drawCard(g0, view, assets.cloth, flat(assets.cloth, -cw / 2, -BOOK.blockHeight, BOOK.depth + BOOK.coverPad));
    drawCard(g0, view, assets.clothEdge, placeCard(assets.clothEdge.geom, [-cw / 2, -BOOK.blockHeight - 0.4, BOOK.depth + BOOK.coverPad], X, UP));
    drawCard(g0, view, assets.block, placeCard(assets.block.geom, [-BOOK.width / 2, -BOOK.blockHeight, BOOK.depth], X, UP));
    drawCard(g0, view, assets.ground, flat(assets.ground, -BOOK.width / 2, 0, BOOK.depth));

    // 2. The board: closed, it is the cover lying on top; open past the lens elevation, it is the sky backdrop.
    const boardEv = hingeAxis(st.board, 'forward');
    const boardPlace = placeCard(assets.sky.geom, [0, 0, 0], X, boardEv, [BOOK.width / 2, 0]);
    const elevation = (Math.atan2(eye[1], eye[2]) * 180) / Math.PI;
    if (st.board < elevation) {
      drawCard(g0, view, { ...assets.sky, back: assets.cover.front }, boardPlace);
    } else {
      drawCard(g0, view, { ...assets.sky, back: assets.cover.front }, boardPlace);
      const r = st.rise;
      const pick = (id, v = 'main') => assets[id][v];

      if (st.dusk > 0.001) {
        const cur = pick('curtain');
        const bottom = BOOK.boardHeight - 24 * st.dusk;
        add(0.25, (g) => drawCard(g, view, cur, placeCard(cur.geom, [0, bottom, 0.25], X, UP, [ART.curtain.w / 2, 0]), {
          clip: [0, BOOK.boardHeight], shadow: 0.35,
        }));
      }
      const sun = pick('sun');
      add(1.2, (g) => drawCard(g, view, sun, placeCard(sun.geom, [9.5, -st.sunDrop, 1.2], X, hingeAxis(r.sun, 'forward'), [ART.sun.w / 2, 0]), {
        clip: [0, BOOK.boardHeight], shadow: 0.3 * Math.sin((Math.min(r.sun, 90) * Math.PI) / 180),
      }));

      let waveIdx = 0;
      for (const piece of STAGE) {
        const isWave = piece.id.startsWith('wave');
        const asset = isWave ? assets.wave[waveIdx] : pick(piece.id, piece.id === 'houses' ? 'day' : 'main');
        const slide = isWave ? st.waves[waveIdx] : 0;
        if (isWave) waveIdx++;
        const ang = r[piece.id];
        const place = placeCard(asset.geom, [piece.x + slide, 0, piece.z], X, hingeAxis(ang, piece.fold), [piece.w / 2, 0]);
        const sh = 0.6 * Math.max(0, Math.sin((Math.min(ang, 90) * Math.PI) / 180));
        const opts = { shadow: sh };
        if (piece.id === 'houses') Object.assign(opts, { overlay: assets.houses.lit, overlayAlpha: st.windows });
        add(piece.z, (g) => drawCard(g, view, asset, place, opts));

        if (piece.id === 'lighthouse' && st.beam.on > 0.01) {
          // A vellum beam card on a pivot at the lamp: half see-through, so the dusk shows through it.
          const beam = pick('beam');
          const lampY = (ART.lighthouse.h - 4.45) * Math.sin((ang * Math.PI) / 180);
          add(piece.z + 0.3, (g) => drawCard(g, view, beam, placeCard(beam.geom, [piece.x, lampY, piece.z + 0.3], X, UP, [0.3, ART.beam.h / 2], st.beam.angle), {
            alpha: st.beam.on * 0.62, shadow: 0.25,
          }));
        }
      }

      // Gulls on wire stems, hinged with their row.
      const gullAxis = hingeAxis(r.gulls, 'forward');
      [[-6.2, 12.2, 6.2], [6.6, 14.2, 10.4]].forEach(([gx, gy, gz], k) => {
        const gs2 = st.gulls[k];
        const asset = pick('gull', gs2.flap ? 'up' : 'down');
        const ax = gx + gs2.sway;
        const ay = gy + gs2.bob;
        const anchor = [ax, gullAxis[1] * ay, gz + gullAxis[2] * ay];
        add(gz, (g) => {
          drawLine(g, view, [gx, 0, gz], anchor, 0.05, ink);
          drawCard(g, view, asset, placeCard(asset.geom, anchor, X, gullAxis, [2.1, 0.95], k ? 0.06 : -0.05), { shadow: 0.3 });
        });
      });

      // The boat: sail behind, fisherman between, hull in front, all rolling about one point and hinged together.
      const b = st.boat;
      const boatAxis = hingeAxis(r.boat, 'forward');
      const cr = Math.cos(b.roll);
      const sr = Math.sin(b.roll);
      const rollPivot = [0, b.y + 1.2];
      const local = (ox, oy) => {
        const dx = ox - rollPivot[0];
        const dy = oy - rollPivot[1];
        return [b.x + rollPivot[0] + dx * cr - dy * sr, rollPivot[1] + dx * sr + dy * cr];
      };
      const onBoat = (ox, oy, z) => {
        const [lx, ly] = local(ox, oy);
        return [lx, boatAxis[1] * ly, z + boatAxis[2] * ly];
      };
      const sail = pick('sail');
      const fisher = pick('fisher', st.fisher.blink ? 'blink' : 'open');
      const arm = pick('arm');
      const hull = pick('hull');
      add(BOAT_PATH.z - 0.3, (g) => drawCard(g, view, sail, placeCard(sail.geom, onBoat(-1.0, b.y + 2.2, BOAT_PATH.z - 0.3), X, boatAxis, [ART.sail.w / 2, 0], b.roll), { shadow: 0.38 }));
      add(BOAT_PATH.z, (g) => drawCard(g, view, fisher, placeCard(fisher.geom, onBoat(1.7, b.y + 2.2, BOAT_PATH.z), X, boatAxis, [ART.fisher.w / 2, 0], b.roll), { shadow: 0.3 }));
      add(BOAT_PATH.z + 0.05, (g) => drawCard(g, view, arm, placeCard(arm.geom, onBoat(2.6, b.y + 4.0, BOAT_PATH.z + 0.05), X, boatAxis, [ART.arm.w / 2, 2.0], b.roll + st.fisher.arm), { shadow: 0.25 }));
      add(BOAT_PATH.z + 0.3, (g) => drawCard(g, view, hull, placeCard(hull.geom, onBoat(0, b.y, BOAT_PATH.z + 0.3), X, boatAxis, [ART.hull.w / 2, 0], b.roll), { shadow: 0.4 }));

      // The title card drops on two strings and swings about a point high above it.
      if (st.sign.drop < 33.9) {
        const sign = pick('sign');
        const sw = st.sign.swing;
        const pivotUp = 8;
        const anchor = [SIGN.x, SIGN.restY + ART.sign.h + pivotUp + st.sign.drop, SIGN.z];
        const place = placeCard(sign.geom, anchor, X, UP, [ART.sign.w / 2, ART.sign.h + pivotUp], sw);
        add(SIGN.z, (g) => {
          for (const ex of [2.2, ART.sign.w - 2.2]) {
            const dx = ex - ART.sign.w / 2;
            const dy = -pivotUp - 0.65;
            const eyelet = [anchor[0] + dx * Math.cos(sw) - dy * Math.sin(sw), anchor[1] + dx * Math.sin(sw) + dy * Math.cos(sw), SIGN.z];
            drawLine(g, view, eyelet, [SIGN.x + dx * 0.92, anchor[1] + 40, SIGN.z], 0.045, ink);
          }
          drawCard(g, view, sign, place, { shadow: 0.45 });
        });
      }
    }

    items.sort((a, b) => a.z - b.z);
    for (const it of items) it.fn(gs[it.band]);
    for (const g of gs) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalAlpha = 1;
    }

    // 3. Lens: each depth layer gets its own defocus against the focus distance.
    ctx2d.save();
    ctx2d.setTransform(1, 0, 0, 1, 0, 0);
    bands.forEach((c, i) => {
      const blur = blurForDepth(st, BAND_DEPTH[i], W);
      // A touch of extra colour and contrast keeps the matte paper from going grey under the lamp haze.
      ctx2d.filter = `${blur > 0.35 ? `blur(${blur.toFixed(2)}px) ` : ''}saturate(1.14) contrast(1.05)`;
      ctx2d.drawImage(c, 0, 0);
    });
    ctx2d.filter = 'none';

    // 4. Warm lamp pool from the upper left, dust in the beam, and a soft highlight bloom.
    const lampSpot = toScreen(view.vp, [-24, 24, 10], W, H) ?? [0, 0];
    const pool = ctx2d.createRadialGradient(lampSpot[0], lampSpot[1], W * 0.02, lampSpot[0], lampSpot[1], W * 0.95);
    pool.addColorStop(0, 'rgba(255, 214, 160, 0.2)');
    pool.addColorStop(0.55, 'rgba(255, 200, 140, 0.06)');
    pool.addColorStop(1, 'rgba(255, 190, 130, 0)');
    ctx2d.globalCompositeOperation = 'screen';
    ctx2d.fillStyle = pool;
    ctx2d.fillRect(0, 0, W, H);
    for (let i = 0; i < 22; i++) {
      const sx = (((hash1d(i, 301) + st.t * 0.006 * (0.5 + hash1d(i, 303))) % 1) * 0.75) * W;
      const sy = (1 - ((hash1d(i, 307) + st.t * 0.012 * (0.4 + hash1d(i, 311))) % 1)) * H * 0.85;
      const r = (1.2 + hash1d(i, 313) * 2.2) * (W / 1280);
      const tw = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(st.t * (1.5 + hash1d(i, 317) * 2) + i));
      const m = ctx2d.createRadialGradient(sx, sy, 0, sx, sy, r * 2.2);
      m.addColorStop(0, `rgba(255, 236, 200, ${tw.toFixed(3)})`);
      m.addColorStop(1, 'rgba(255, 236, 200, 0)');
      ctx2d.fillStyle = m;
      ctx2d.fillRect(sx - r * 2.2, sy - r * 2.2, r * 4.4, r * 4.4);
    }
    const bg = bloom.getContext('2d');
    bg.setTransform(1, 0, 0, 1, 0, 0);
    bg.globalCompositeOperation = 'copy';
    bg.filter = 'brightness(0.8) contrast(3) blur(2px)';
    bg.drawImage(ctx2d.canvas, 0, 0, bloom.width, bloom.height);
    bg.filter = 'none';
    bg.globalCompositeOperation = 'source-over';
    ctx2d.globalAlpha = 0.22;
    ctx2d.drawImage(bloom, 0, 0, W, H);
    ctx2d.globalAlpha = 1;
    ctx2d.globalCompositeOperation = 'source-over';
    ctx2d.restore();
  }

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const { styleState } = evaluate(ctx, resolved, frame, sub);
        return gradePixels(rgba, w, h, styleState.params.lampWarmth, styleState.dusk);
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        render(ctx2d, size, st);
      },
    },
    dispose() {
      assets = null;
      bands = null;
      bloom = null;
      scratch = null;
    },
  };
}
