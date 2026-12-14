// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 satellite-briefing 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/satellite-briefing/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/orbital-tile-zoom (轨道图块缩放), comp side.
// renderCanvas paints the whole 10 s film from the data side's state. The ground is a pyramid of image tiles generated
// once from one procedural surface (so every level agrees with its parent), sampled per pixel where each camera ray
// meets the globe; a finer tile only loads when its texels match the pixel footprint. Over it: the analyst's grade
// (true colour at orbit, cool grey after the dive, colour back only where the story turns), soft scan passes that
// swap the image time, and the analyst's marks: thin white hairlines with a dark halo, one accent for the one reading,
// instruments in the corners, a transcript strip, and the lock brackets that open into the title.
// process() is the reusable look: the analyst grade, a soft pass swath, vignette and grain on any frame.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  CARD_ID, EARTH_KM, FRAME, PARAMS_SPEC, PLATES, SHAPE_HALF_KM, SHAPE_OUTLINE, TRACK, TRACK_HEADINGS, TRACK_KM,
  evaluate, loadWeight, projectKm, shapeToWorld, texelKm, viewOf,
} from './evaluate.mjs';

/** The only three families this card may name; the selftest checks every drawn glyph against fonts/. */
export const FONT_FAMILIES = Object.freeze({ sans: 'NotoSansSC', figures: 'Barlow', brush: 'MaShanZheng' });
const FIGURE_SET = new Set([...'0123456789.:%·…kmAIKM']);
const BRUSH_SET = new Set([...'北冥']);
const fontOf = (family, weight, px) => `${weight} ${Math.max(1, Math.round(px * 10) / 10)}px "${family}"`;

const INK = 'rgba(243, 246, 247, 0.96)';
const INK_DIM = 'rgba(232, 236, 238, 0.62)';
const HALO = 'rgba(4, 7, 9, 0.62)';
const TONE_DARK = Object.freeze([7, 10, 13]);
const TONE_LIGHT = Object.freeze([164, 170, 174]);
const SPACE = Object.freeze([3, 5, 8]);
const AIR = Object.freeze([62, 118, 214]);
const DEEP_BODY = Object.freeze([18, 40, 92]);
const POLE = Object.freeze([0, 2891]);
const LANDING_CLEAR = Object.freeze([20, 0]);

const css = (rgb, a = 1) => `rgba(${rgb[0] | 0}, ${rgb[1] | 0}, ${rgb[2] | 0}, ${Math.round(clamp(a, 0, 1) * 1000) / 1000})`;

// ---------------------------------------------------------------------------------------------------------------
// The ground: one surface function, evaluated at each tile's resolution. Octaves shorter than about two texels are
// left out, so a tile is its parent plus the detail its parent could not hold.

// each octave is turned by a fixed angle so the lattice of the value noise never lines up into squares
const TURN_C = Array.from({ length: 18 }, (_, i) => Math.cos(0.71 + i * 1.37));
const TURN_S = Array.from({ length: 18 }, (_, i) => Math.sin(0.71 + i * 1.37));

function octaves(x, y, longKm, shortKm, rough, seed) {
  let sum = 0;
  let lam = longKm;
  let amp = 1;
  for (let i = 0; i < 18 && lam >= shortKm; i++) {
    const u = (x * TURN_C[i] - y * TURN_S[i]) / lam;
    const v = (x * TURN_S[i] + y * TURN_C[i]) / lam;
    sum += amp * (valueNoise2d(u, v, seed + i * 131) - 0.5);
    lam *= 0.5;
    amp *= rough;
  }
  return sum;
}

function mixInto(out, rgb, k) {
  out[0] += (rgb[0] - out[0]) * k;
  out[1] += (rgb[1] - out[1]) * k;
  out[2] += (rgb[2] - out[2]) * k;
}

const COAST_AT = Object.freeze([-22, 28]);
const BEND_AT_COAST = octaves(COAST_AT[0], COAST_AT[1], 420, 20, 0.58, 29);

/** Land height proxy: positive is land. The anchor sits in open sea with a fjord coast to its north-west. */
export function landField(x, y, texel) {
  const cut = texel * 2.2;
  const r = Math.hypot(x - 10, y - 30);
  const near = Math.exp(-((r / 900) ** 2));
  // the near coast runs south-west to north-east; bays and headlands bend it harder the further from the landing
  const bendAmp = 150 + 420 * smoothstep(90, 520, r);
  const bend = (octaves(x, y, 420, Math.max(cut, 12), 0.62, 29) - BEND_AT_COAST) * bendAmp;
  const across = ((x - COAST_AT[0]) - (y - COAST_AT[1])) * Math.SQRT1_2 + bend;
  const coast = -across / 60;
  const basin = Math.exp(-((Math.hypot(x - 260, y - 380) / 1500) ** 2));
  const far = octaves(x, y, 6400, Math.max(cut, 360), 0.56, 11) * 2.6 + 0.12 - 1.05 * basin;
  return coast * near + far * (1 - near) + octaves(x, y, 260, cut, 0.6, 23) * 0.9;
}

/** Folded ranges on land: sharp crests in long lines, 0 in the valleys and 1 on the crest. */
function ranges(x, y, texel) {
  const n = octaves(x, y, 140, Math.max(texel * 2.2, 0.4), 0.52, 47);
  return (1 - Math.min(1, Math.abs(n) * 1.8)) ** 2;
}

/** Height used for shading the land: the land field plus the ranges standing on it. */
function terrain(x, y, texel) {
  const e = landField(x, y, texel);
  return e + (e > 0 ? 0.45 * ranges(x, y, texel) * smoothstep(0, 0.4, e) : 0);
}

/** True colour of the surface at (x, y) km seen with texels of `texel` km; writes 0..255 into out. */
export function groundRgb(x, y, texel, out) {
  const cut = texel * 2.2;
  const e = landField(x, y, texel);
  const edge = Math.max(0.003, texel * 0.012);
  const landK = smoothstep(-edge, edge, e);
  const north = smoothstep(400, 2400, y);
  out[0] = 0; out[1] = 0; out[2] = 0;

  if (landK < 1) {
    // sea: shelf teal to deep navy; eddies drawn out into filaments; faint wind streaks; floes near the coast
    const depth = clamp(-e / 0.9, 0, 1) ** 0.6;
    const sea = [lerp(40, 14, depth), lerp(84, 36, depth), lerp(96, 58, depth)];
    const wx = x + octaves(x, y, 90, Math.max(cut, 1.5), 0.55, 61) * 46;
    const wy = y + octaves(x + 300, y - 200, 90, Math.max(cut, 1.5), 0.55, 62) * 46;
    const swirl = octaves(wx, wy, 40, cut, 0.6, 63);
    const fine = smoothstep(5, 1.6, cut);
    const patch = smoothstep(-0.25, 0.25, octaves(x, y, 160, Math.max(cut, 8), 0.5, 64));
    const band = clamp(0.5 + swirl * 2.4, 0, 1);
    const filament = (1 - smoothstep(0, 0.14, Math.abs(swirl))) * patch;
    mixInto(sea, [34, 70, 84], band * patch * 0.6 * fine);
    mixInto(sea, [60, 98, 106], filament * 0.3 * fine);
    const silt = smoothstep(0.5, 0.04, -e) * smoothstep(-0.05, 0.14, swirl + 0.05);
    mixInto(sea, [82, 112, 112], silt * 0.55 * fine);
    if (cut < 2) {
      const c = Math.cos(0.62);
      const s = Math.sin(0.62);
      const u = x * c + y * s;
      const v = -x * s + y * c;
      const streak = valueNoise2d(u / 2.6, v / 30, 301) - 0.5;
      const k = 1 + streak * 0.1 * smoothstep(2, 0.8, cut);
      sea[0] *= k; sea[1] *= k; sea[2] *= k;
    }
    if (cut < 0.4) {
      const ripple = valueNoise2d(x / 0.34, y / 0.52, 303) - 0.5;
      const k = 1 + ripple * 0.12 * smoothstep(0.4, 0.2, cut);
      sea[0] *= k; sea[1] *= k; sea[2] *= k;
    }
    const floeBand = smoothstep(0.6, 0.15, -e) * smoothstep(-20, 30, y);
    if (floeBand > 0) {
      const fl = octaves(x, y, 6, cut, 0.62, 91) - 0.2 + 0.16 * floeBand;
      const floe = smoothstep(0, 0.02, fl) * floeBand;
      mixInto(sea, [196, 205, 212], floe * 0.85);
    }
    const pole = Math.hypot(x - POLE[0], y - POLE[1]) + octaves(x, y, 900, Math.max(cut, 18), 0.52, 151) * 1100;
    const pack = smoothstep(1550, 1250, pole);
    if (pack > 0) {
      const lead = smoothstep(0.035, 0, Math.abs(octaves(x, y, 160, Math.max(cut, 6), 0.6, 157)));
      mixInto(sea, [212, 220, 228], pack * 0.92);
      mixInto(sea, [70, 92, 110], pack * lead * 0.6);
    }
    mixInto(out, sea, 1 - landK);
  }

  if (landK > 0) {
    // land: relief lit from the north-west, olive lowlands, brown-grey rock higher up, snow along the crests
    const step = Math.max(texel * 2, 0.25);
    const t0 = terrain(x, y, texel);
    const gx = (terrain(x + step, y, texel) - t0) / step;
    const gy = (terrain(x, y + step, texel) - t0) / step;
    const relief = clamp(1 + (-gx + gy) * 14, 0.66, 1.34);
    const h = 1 - Math.exp(-1.2 * Math.max(0, e));
    const crest = ranges(x, y, texel) * smoothstep(0, 0.4, e);
    const lv = octaves(x, y, 60, Math.max(cut, 4), 0.55, 37);
    const land = [lerp(80, 104, clamp(0.5 + lv * 2, 0, 1)), lerp(82, 98, clamp(0.5 + lv * 2, 0, 1)), lerp(62, 78, clamp(0.5 + lv * 2, 0, 1))];
    mixInto(land, [114, 108, 100], smoothstep(0.25, 0.8, h) * 0.8 + crest * 0.2);
    const lake = smoothstep(0.24, 0.27, octaves(x, y, 9, Math.max(cut, 0.5), 0.6, 53)) * smoothstep(0.05, 0.15, h) * (1 - smoothstep(0.35, 0.5, h)) * (1 - crest);
    mixInto(land, [20, 34, 46], lake * (cut < 6 ? 1 : 0));
    const snow = smoothstep(0.72, 0.95, crest * 0.55 + lv * 1.1 + north * 0.35 + h * 0.25) * (1 - lake);
    mixInto(land, [222, 228, 234], snow * 0.92);
    land[0] *= relief; land[1] *= relief; land[2] *= relief;
    mixInto(out, land, landK);
  }

  // weather: cloud decks swirled by a warp, far from the landing frame, none over it
  const clear = smoothstep(220, 620, Math.hypot(x - LANDING_CLEAR[0], y - LANDING_CLEAR[1]));
  if (clear > 0) {
    const qx = x + octaves(x, y, 2200, Math.max(cut, 60), 0.5, 133) * 900;
    const qy = y + octaves(x - 900, y + 400, 2200, Math.max(cut, 60), 0.5, 134) * 900;
    const cl = octaves(qx, qy, 1400, Math.max(cut, 3), 0.6, 131);
    const cover = smoothstep(0.0, 0.26, cl) * clear;
    mixInto(out, [234, 237, 240], cover * 0.92);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The tile pyramid in memory: RGB plus a local-contrast luminance in the fourth channel, with two coarser mips each.

function boxBlur(src, n, r) {
  const tmp = new Float32Array(n * n);
  const dst = new Float32Array(n * n);
  const k = 1 / (2 * r + 1);
  for (let y = 0; y < n; y++) {
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += src[y * n + clamp(i, 0, n - 1)];
    for (let x = 0; x < n; x++) {
      tmp[y * n + x] = acc * k;
      acc += src[y * n + Math.min(n - 1, x + r + 1)] - src[y * n + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < n; x++) {
    let acc = 0;
    for (let i = -r; i <= r; i++) acc += tmp[clamp(i, 0, n - 1) * n + x];
    for (let y = 0; y < n; y++) {
      dst[y * n + x] = acc * k;
      acc += tmp[Math.min(n - 1, y + r + 1) * n + x] - tmp[Math.max(0, y - r) * n + x];
    }
  }
  return dst;
}

function halve(m) {
  const n = m.n >> 1;
  const data = new Uint8ClampedArray(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const a = ((2 * y) * m.n + 2 * x) * 4;
      const b = a + m.n * 4;
      for (let c = 0; c < 4; c++) data[(y * n + x) * 4 + c] = (m.data[a + c] + m.data[a + 4 + c] + m.data[b + c] + m.data[b + 4 + c] + 2) >> 2;
    }
  }
  return { n, data };
}

/** Build one tile at `texels` resolution (smaller than the plate spec is allowed for drafts and tests). */
export function buildTile(plate, texels = plate.texels) {
  const n = texels;
  const tx = (plate.half * 2) / n;
  const data = new Uint8ClampedArray(n * n * 4);
  const luma = new Float32Array(n * n);
  const rgb = [0, 0, 0];
  for (let j = 0; j < n; j++) {
    const y = plate.cy + plate.half - (j + 0.5) * tx;
    for (let i = 0; i < n; i++) {
      const x = plate.cx - plate.half + (i + 0.5) * tx;
      groundRgb(x, y, tx, rgb);
      const o = (j * n + i) * 4;
      data[o] = rgb[0];
      data[o + 1] = rgb[1];
      data[o + 2] = rgb[2];
      luma[j * n + i] = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
    }
  }
  // clarity: luminance pushed away from a wide local mean, baked once so it holds at every zoom
  const wide = boxBlur(boxBlur(luma, n, 5), n, 5);
  for (let k = 0; k < n * n; k++) data[k * 4 + 3] = clamp(luma[k] + 0.85 * (luma[k] - wide[k]), 0, 255);
  const mips = [{ n, data }];
  while (mips.length < 3 && mips[mips.length - 1].n >= 64) mips.push(halve(mips[mips.length - 1]));
  return { plate, tx, mips };
}

let pyramid = null;
function thePyramid() {
  if (!pyramid) pyramid = PLATES.map((p) => buildTile(p));
  return pyramid;
}

function sampleMip(m, fx, fy, w, acc) {
  const n = m.n;
  const gx = clamp(fx * n - 0.5, 0, n - 1.001);
  const gy = clamp(fy * n - 0.5, 0, n - 1.001);
  const x0 = gx | 0;
  const y0 = gy | 0;
  const ax = gx - x0;
  const ay = gy - y0;
  const i00 = (y0 * n + x0) * 4;
  const i10 = i00 + 4;
  const i01 = i00 + n * 4;
  const i11 = i01 + 4;
  const d = m.data;
  const w00 = (1 - ax) * (1 - ay) * w;
  const w10 = ax * (1 - ay) * w;
  const w01 = (1 - ax) * ay * w;
  const w11 = ax * ay * w;
  acc[0] += d[i00] * w00 + d[i10] * w10 + d[i01] * w01 + d[i11] * w11;
  acc[1] += d[i00 + 1] * w00 + d[i10 + 1] * w10 + d[i01 + 1] * w01 + d[i11 + 1] * w11;
  acc[2] += d[i00 + 2] * w00 + d[i10 + 2] * w10 + d[i01 + 2] * w01 + d[i11 + 2] * w11;
  acc[3] += d[i00 + 3] * w00 + d[i10 + 3] * w10 + d[i01 + 3] * w01 + d[i11 + 3] * w11;
}

/** Trilinear read of a tile at plane km; `ratio` is pixel footprint over texel size (mip choice). */
function sampleTile(tile, fx, fy, ratio, acc) {
  const lv = clamp(Math.log2(Math.max(1, ratio)), 0, tile.mips.length - 1);
  const l0 = Math.floor(lv);
  const k = lv - l0;
  acc[0] = 0; acc[1] = 0; acc[2] = 0; acc[3] = 0;
  sampleMip(tile.mips[l0], fx, fy, 1 - k, acc);
  if (k > 0.001) sampleMip(tile.mips[l0 + 1], fx, fy, k, acc);
}

// ---------------------------------------------------------------------------------------------------------------
// The shape under the water: signed distance to the shared outline, a soft dark mass, and a wake behind it.

const SHAPE_EDGES = (() => {
  const pts = SHAPE_OUTLINE;
  const out = new Float64Array(pts.length * 4);
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    out.set([a[0], a[1], b[0], b[1]], i * 4);
  }
  return out;
})();

/** Signed distance (km) from a shape-local point to the outline: negative inside. */
export function shapeDistance(u, v) {
  let best = Infinity;
  let inside = false;
  const e = SHAPE_EDGES;
  for (let i = 0; i < e.length; i += 4) {
    const ax = e[i];
    const ay = e[i + 1];
    const bx = e[i + 2];
    const by = e[i + 3];
    if ((ay > v) !== (by > v) && u < ((bx - ax) * (v - ay)) / (by - ay) + ax) inside = !inside;
    const dx = bx - ax;
    const dy = by - ay;
    const h = clamp(((u - ax) * dx + (v - ay) * dy) / (dx * dx + dy * dy), 0, 1);
    const qx = u - ax - dx * h;
    const qy = v - ay - dy * h;
    const d2 = qx * qx + qy * qy;
    if (d2 < best) best = d2;
  }
  return inside ? -Math.sqrt(best) : Math.sqrt(best);
}

const SHAPE_REACH_U = SHAPE_HALF_KM * 1.6 + 2;
const SHAPE_REACH_V = 6.5;
const WAKE_KM = 24;

/** Darkening of the sea (mask 0..1) and wake foam (0..1) by the shape of pass k at world km (x, y). */
export function shapeAt(k, x, y, out) {
  out[0] = 0;
  out[1] = 0;
  const [cx, cy] = TRACK[k - 1];
  const a = TRACK_HEADINGS[k - 1];
  const c = Math.cos(a);
  const s = Math.sin(a);
  const dx = x - cx;
  const dy = y - cy;
  const u = dx * c + dy * s;
  const v = -dx * s + dy * c;
  if (u > -SHAPE_REACH_U && u < SHAPE_REACH_U && Math.abs(v) < SHAPE_REACH_V) {
    const sd = shapeDistance(u, v);
    // seen through water: soft-edged, darker along the spine
    const body = 1 - smoothstep(-1.2, 1.0, sd);
    out[0] = body * (0.8 + 0.2 * Math.exp(-(v * v) / 2.2));
  }
  const behind = -u - SHAPE_HALF_KM * 0.9;
  if (behind > 0 && behind < WAKE_KM && Math.abs(v) < behind * 0.45 + 2) {
    const arm = Math.abs(Math.abs(v) - 0.36 * behind);
    const arms = Math.exp(-(arm * arm) / (0.3 + behind * 0.05)) * Math.exp(-behind / 8);
    const churn = Math.exp(-(v * v) / 0.9) * Math.exp(-behind / 5);
    out[1] = clamp(arms * 0.55 + churn * 0.5, 0, 1);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The analyst's grade.

/** Colour to the analyst's cool grey: local-contrast luminance with a shoulder, a little chroma kept. */
export function analystTone(r, g, b, detail, chroma, out) {
  let v = clamp((detail / 255 - 0.03) / 0.9, 0, 1);
  v = (1 - Math.exp(-2.2 * v)) / (1 - Math.exp(-2.2));
  v = v * 0.78 + v * v * (3 - 2 * v) * 0.22;
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  out[0] = TONE_DARK[0] + (TONE_LIGHT[0] - TONE_DARK[0]) * v + (r - l) * chroma;
  out[1] = TONE_DARK[1] + (TONE_LIGHT[1] - TONE_DARK[1]) * v + (g - l) * chroma;
  out[2] = TONE_DARK[2] + (TONE_LIGHT[2] - TONE_DARK[2]) * v + (b - l) * chroma;
  return out;
}

/** Paint the ground for one frame into an RGBA buffer of the given size. */
export function paintGround(state, W, H, buf, tiles = thePyramid()) {
  const p = state.params;
  const view = viewOf(state.cam, [W, H]);
  const { focal, cx, cy } = view;
  const [fx0, fy0, fz0] = view.fwd;
  const [rx, ry, rz] = view.right;
  const [ux, uy, uz] = view.up;
  const ox = view.pos[0];
  const oy = view.pos[1];
  const oz = view.pos[2] + EARTH_KM;
  const occ = ox * ox + oy * oy + oz * oz;
  const cc = occ - EARTH_KM * EARTH_KM;
  const R = EARTH_KM;
  const grey = state.grey;
  const chroma = p.greyChroma;
  const atm = state.atmosphere;
  const back = state.colourBack;
  const grainAmp = p.grain * 255;
  const seed = (state.frame | 0) * 7919 + 17;
  const acc = [0, 0, 0, 0];
  const tap = [0, 0, 0, 0];
  const tone = [0, 0, 0];
  const sh = [0, 0];
  const passes = state.passes;
  const anyPass = passes.some((ps) => ps.p > 0);
  const landing = tiles[3].plate;
  const hero = TRACK[3];
  const vigX = 1 / (W * 0.62);
  const vigY = 1 / (H * 0.62);

  for (let py = 0; py < H; py++) {
    const b = (py + 0.5 - cy) / focal;
    for (let px = 0; px < W; px++) {
      const a = (px + 0.5 - cx) / focal;
      let dx = fx0 + a * rx - b * ux;
      let dy = fy0 + a * ry - b * uy;
      let dz = fz0 + a * rz - b * uz;
      const il = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
      dx *= il; dy *= il; dz *= il;
      const bb = ox * dx + oy * dy + oz * dz;
      const disc = bb * bb - cc;
      let r;
      let g;
      let bl;
      if (disc <= 0 || bb >= 0) {
        // space, with the thin air of the limb glowing where a ray grazes it
        r = SPACE[0]; g = SPACE[1]; bl = SPACE[2];
        if (atm > 0 && bb < 0) {
          const alt = Math.sqrt(Math.max(0, occ - bb * bb)) - R;
          const glow = Math.exp(-Math.max(0, alt) / 38) * atm;
          r += AIR[0] * glow * 0.85; g += AIR[1] * glow * 0.85; bl += AIR[2] * glow * 0.85;
        }
      } else {
        const tHit = -bb - Math.sqrt(disc);
        const nx = (ox + dx * tHit) / R;
        const ny = (oy + dy * tHit) / R;
        const nz = (oz + dz * tHit) / R;
        const mu = Math.max(0, -(dx * nx + dy * ny + dz * nz));
        const hh = Math.sqrt(nx * nx + ny * ny);
        const arc = Math.atan2(hh, nz) * R;
        const gx = hh > 1e-12 ? (nx / hh) * arc : 0;
        const gy = hh > 1e-12 ? (ny / hh) * arc : 0;
        const fp = tHit / (focal * Math.sqrt(Math.max(0.05, mu)));

        // the pyramid, coarse to fine; each finer tile feathers in at its border and loads by footprint
        const t0 = tiles[0];
        sampleTile(t0, (gx - t0.plate.cx + t0.plate.half) / (2 * t0.plate.half), (t0.plate.cy + t0.plate.half - gy) / (2 * t0.plate.half), fp / t0.tx, acc);
        for (let k = 1; k < tiles.length; k++) {
          const tl = tiles[k];
          const pl = tl.plate;
          const fu = (gx - pl.cx + pl.half) / (2 * pl.half);
          const fv = (pl.cy + pl.half - gy) / (2 * pl.half);
          if (fu <= 0 || fu >= 1 || fv <= 0 || fv >= 1) continue;
          const feather = smoothstep(0, 0.035, Math.min(fu, fv, 1 - fu, 1 - fv));
          const w = feather * loadWeight(fp / tl.tx);
          if (w < 0.002) continue;
          sampleTile(tl, fu, fv, fp / tl.tx, tap);
          acc[0] += (tap[0] - acc[0]) * w;
          acc[1] += (tap[1] - acc[1]) * w;
          acc[2] += (tap[2] - acc[2]) * w;
          acc[3] += (tap[3] - acc[3]) * w;
        }
        r = acc[0]; g = acc[1]; bl = acc[2];
        let detail = acc[3];

        // the passes: each soft front swaps the image time; the shape of that time darkens the water
        let mask = 0;
        let foam = 0;
        let swath = 0;
        if (anyPass && Math.abs(gx - landing.cx) < landing.half + 10 && Math.abs(gy - landing.cy) < landing.half + 10) {
          for (let i = 0; i < passes.length; i++) {
            const ps = passes[i];
            if (ps.p <= 0) continue;
            const s = smoothstep(ps.front - 1.8, ps.front + 1.8, gy);
            if (s > 0) {
              shapeAt(ps.k, gx, gy, sh);
              mask += (sh[0] - mask) * s;
              foam += (sh[1] - foam) * s;
            }
            if (ps.glow > 0 && gy > ps.front) swath += ps.glow * Math.exp(-(gy - ps.front) / 7) * smoothstep(0, 2, gy - ps.front);
          }
          if (mask > 0) {
            const keep = 1 - 0.62 * mask;
            r = lerp(r * keep, DEEP_BODY[0], mask * 0.45);
            g = lerp(g * keep, DEEP_BODY[1], mask * 0.45);
            bl = lerp(bl * keep, DEEP_BODY[2], mask * 0.45);
            detail *= 1 - 0.66 * mask;
          }
          if (foam > 0) {
            r += foam * 64; g += foam * 70; bl += foam * 72;
            detail += foam * 70;
          }
        }

        // grade: true colour at orbit, analyst grey after the dive, colour back around the last shape
        let gAmt = grey;
        if (back > 0) {
          const dh = Math.hypot(gx - hero[0], gy - hero[1]);
          gAmt *= 1 - 0.92 * back * smoothstep(27, 11, dh);
        }
        if (gAmt > 0) {
          analystTone(r, g, bl, detail, chroma, tone);
          r = lerp(r, tone[0], gAmt);
          g = lerp(g, tone[1], gAmt);
          bl = lerp(bl, tone[2], gAmt);
        }
        if (swath > 0) {
          const lift = swath * 0.16;
          r += (236 - r) * lift; g += (240 - g) * lift; bl += (244 - bl) * lift;
        }

        // the limb at orbit: shading toward the edge of the disc and a thin blue air
        if (atm > 0) {
          const shade = lerp(1, 0.5 + 0.5 * mu ** 0.4, atm);
          const haze = atm * (1 - mu) ** 3 * 0.7;
          r = r * shade + AIR[0] * haze;
          g = g * shade + AIR[1] * haze;
          bl = bl * shade + AIR[2] * haze;
        }
      }

      const qx = (px - cx) * vigX;
      const qy = (py - cy) * vigY;
      const vig = 1 - 0.34 * (qx * qx + qy * qy);
      const grain = (hash2d(px, py, seed) - 0.5) * grainAmp;
      const o = (py * W + px) * 4;
      buf[o] = r * vig + grain;
      buf[o + 1] = g * vig + grain;
      buf[o + 2] = bl * vig + grain;
      buf[o + 3] = 255;
    }
  }
  return buf;
}

// ---------------------------------------------------------------------------------------------------------------
// Type: runs split by family (brush for the two title glyphs, Barlow for figures and its few Latin letters, the sans
// for everything else); spaces become fixed gaps so no space glyph is ever asked of a fallback.

export function splitRuns(text) {
  const runs = [];
  for (const ch of String(text)) {
    const family = ch === ' ' ? null : BRUSH_SET.has(ch) ? FONT_FAMILIES.brush : FIGURE_SET.has(ch) ? FONT_FAMILIES.figures : FONT_FAMILIES.sans;
    const last = runs[runs.length - 1];
    if (last && last.family === family) last.s += ch;
    else runs.push({ family, s: ch });
  }
  return runs;
}

function runFont(family, px, weight) {
  if (family === FONT_FAMILIES.brush) return fontOf(family, 400, px);
  if (family === FONT_FAMILIES.figures) return fontOf(family, weight >= 500 ? 500 : weight <= 300 ? 300 : 400, px);
  return fontOf(family, weight, px);
}

function textWidth(c, text, px, weight) {
  let w = 0;
  for (const r of splitRuns(text)) {
    if (r.family === null) {
      w += px * 0.3 * r.s.length;
      continue;
    }
    c.font = runFont(r.family, px, weight);
    w += c.measureText(r.s).width;
  }
  return w;
}

/** Draw mixed-family text on a baseline with an optional dark halo; returns its width. */
function drawText(c, text, x, base, px, { color = INK, weight = 400, align = 'left', halo = true, alpha = 1 } = {}) {
  if (alpha <= 0.003 || !text) return 0;
  const w = textWidth(c, text, px, weight);
  let pen = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  c.save();
  c.globalAlpha *= clamp(alpha, 0, 1);
  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  for (const r of splitRuns(text)) {
    if (r.family === null) {
      pen += px * 0.3 * r.s.length;
      continue;
    }
    c.font = runFont(r.family, px, weight);
    if (halo) {
      c.lineJoin = 'round';
      c.lineWidth = clamp(px * 0.14, 2.5, 4.5);
      c.strokeStyle = HALO;
      c.strokeText(r.s, pen, base);
    }
    c.fillStyle = color;
    c.fillText(r.s, pen, base);
    pen += c.measureText(r.s).width;
  }
  c.restore();
  return w;
}

// ---------------------------------------------------------------------------------------------------------------
// Marks: hairlines with a halo, always drawn as a dark under-stroke then the white line.

function hairline(c, trace, { width = 1.4, color = INK, alpha = 1, dash = null, haloWidth = 3 } = {}) {
  if (alpha <= 0.003) return;
  c.save();
  c.globalAlpha *= clamp(alpha, 0, 1);
  c.lineJoin = 'round';
  c.lineCap = 'round';
  if (dash) c.setLineDash(dash);
  c.beginPath();
  trace();
  c.strokeStyle = HALO;
  c.lineWidth = width + haloWidth;
  c.stroke();
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke();
  c.restore();
}

/** Trace a ground polyline (km) through the camera, lifting the pen where a point is hidden or `keep` says no. */
function traceGround(c, view, pts, { keep = null, close = false } = {}) {
  let pen = false;
  let first = null;
  let all = true;
  for (const [x, y] of pts) {
    const q = keep && !keep(x, y) ? null : projectKm(view, x, y);
    if (!q || q.hidden) {
      pen = false;
      all = false;
      continue;
    }
    if (!pen) {
      c.moveTo(q.x, q.y);
      if (!first) first = q;
      pen = true;
    } else c.lineTo(q.x, q.y);
  }
  if (close && all && first) c.closePath();
}

function edgePoints(x0, y0, x1, y1, n) {
  const out = [];
  for (let i = 0; i <= n; i++) out.push([lerp(x0, x1, i / n), lerp(y0, y1, i / n)]);
  return out;
}

function squarePoints(pl, n = 24) {
  const x0 = pl.cx - pl.half;
  const x1 = pl.cx + pl.half;
  const y0 = pl.cy - pl.half;
  const y1 = pl.cy + pl.half;
  return [
    ...edgePoints(x0, y1, x1, y1, n), ...edgePoints(x1, y1, x1, y0, n).slice(1),
    ...edgePoints(x1, y0, x0, y0, n).slice(1), ...edgePoints(x0, y0, x0, y1, n).slice(1),
  ];
}

function brackets(c, x0, y0, x1, y1, { len = 18, width = 1.6, alpha = 1, color = INK } = {}) {
  const l = Math.min(len, Math.abs(x1 - x0) * 0.4, Math.abs(y1 - y0) * 0.4);
  hairline(c, () => {
    c.moveTo(x0, y0 + l); c.lineTo(x0, y0); c.lineTo(x0 + l, y0);
    c.moveTo(x1 - l, y0); c.lineTo(x1, y0); c.lineTo(x1, y0 + l);
    c.moveTo(x1, y1 - l); c.lineTo(x1, y1); c.lineTo(x1 - l, y1);
    c.moveTo(x0 + l, y1); c.lineTo(x0, y1); c.lineTo(x0, y1 - l);
  }, { width, alpha, color });
}

function drawTiles(c, st, view) {
  for (let k = 1; k < PLATES.length; k++) {
    const tl = st.tiles[k];
    const pl = PLATES[k];
    if (tl.grid > 0.003) {
      // the parent splits into its 4 x 4 cells just before this one loads
      const parent = PLATES[k - 1];
      const cell = (parent.half * 2) / 4;
      hairline(c, () => {
        for (let i = 1; i < 4; i++) {
          const x = parent.cx - parent.half + i * cell;
          traceGround(c, view, edgePoints(x, parent.cy - parent.half, x, parent.cy + parent.half, 24));
          const y = parent.cy - parent.half + i * cell;
          traceGround(c, view, edgePoints(parent.cx - parent.half, y, parent.cx + parent.half, y, 24));
        }
        traceGround(c, view, squarePoints(parent), { close: true });
      }, { width: 1, alpha: tl.grid * 0.55, color: INK_DIM, haloWidth: 2 });
    }
    if (tl.frame > 0.003) {
      hairline(c, () => traceGround(c, view, squarePoints(pl), { close: true }), { width: 1.5, alpha: tl.frame });
      // corner ticks and the level number in the north-west corner of the tile
      const nw = projectKm(view, pl.cx - pl.half, pl.cy + pl.half);
      if (nw && !nw.hidden) {
        drawText(c, String(pl.level), nw.x + 8, nw.y + 24, 20, { weight: 500, alpha: tl.frame });
      }
    }
  }
}

function drawOutlines(c, st, view) {
  let newest = 0;
  for (const ps of st.passes) if (ps.printed > 0) newest = ps.k;
  for (const ps of st.passes) {
    if (ps.printed <= 0) continue;
    const pts = SHAPE_OUTLINE.map((q) => shapeToWorld(ps.k, q));
    pts.push(pts[0]);
    const old = ps.k < newest;
    hairline(c, () => traceGround(c, view, pts, { keep: (_x, y) => y > ps.front }), {
      width: old ? 1.2 : 1.8,
      alpha: old ? 0.72 : 1,
      dash: old ? [5, 4] : null,
    });
    // the pass time sits on the south-east side of its outline on a short leader
    const la = smoothstep(0.55, 0.95, ps.printed);
    if (la > 0) {
      const a = TRACK_HEADINGS[ps.k - 1];
      const [cx, cy] = TRACK[ps.k - 1];
      const nx = Math.sin(a);
      const ny = -Math.cos(a);
      const from = projectKm(view, cx + nx * 3.2, cy + ny * 3.2);
      const to = projectKm(view, cx + nx * 9.5, cy + ny * 9.5);
      if (from && to && !from.hidden) {
        hairline(c, () => { c.moveTo(from.x, from.y); c.lineTo(to.x, to.y); }, { width: 1, alpha: la * (old ? 0.7 : 1) });
        drawText(c, ps.clock, to.x + 4, to.y + 16, 19, { weight: 500, alpha: la * (old ? 0.8 : 1) });
      }
    }
  }
}

function drawRange(c, st, view, accent) {
  const rg = st.range;
  if (rg.alpha <= 0.003) return;
  const legs = [];
  let walked = 0;
  for (let i = 1; i < TRACK.length; i++) {
    const a = TRACK[i - 1];
    const b = TRACK[i];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    legs.push({ a, b, len, from: walked });
    walked += len;
  }
  const reach = TRACK_KM * rg.p;
  const at = (d) => {
    for (const lg of legs) {
      if (d <= lg.from + lg.len + 1e-9) {
        const k = clamp((d - lg.from) / lg.len, 0, 1);
        return [lerp(lg.a[0], lg.b[0], k), lerp(lg.a[1], lg.b[1], k)];
      }
    }
    return [...TRACK[TRACK.length - 1]];
  };
  const pts = [];
  for (let d = 0; d < reach; d += 1) pts.push(at(d));
  pts.push(at(reach));
  hairline(c, () => traceGround(c, view, pts), { width: 2.2, alpha: rg.alpha, haloWidth: 3.5 });
  // ticks every 5 km, longer and numbered every 20 km
  for (let d = 5; d <= reach + 1e-6; d += 5) {
    const p0 = at(d);
    const p1 = at(Math.min(TRACK_KM, d + 0.5));
    const q0 = projectKm(view, p0[0], p0[1]);
    const q1 = projectKm(view, p1[0], p1[1]);
    if (!q0 || !q1) continue;
    const len = Math.hypot(q1.x - q0.x, q1.y - q0.y) || 1;
    const nx = -(q1.y - q0.y) / len;
    const ny = (q1.x - q0.x) / len;
    const major = d % 20 === 0;
    const L = major ? 10 : 5;
    hairline(c, () => { c.moveTo(q0.x - nx * L, q0.y - ny * L); c.lineTo(q0.x + nx * L, q0.y + ny * L); }, { width: 1.2, alpha: rg.alpha });
    if (major) drawText(c, String(d), q0.x + nx * 16, q0.y + ny * 16 + 6, 17, { weight: 400, align: 'center', alpha: rg.alpha * 0.9 });
  }
  // the tip: a small open ring chased by the rolling count until it lands
  const tip = at(reach);
  const q = projectKm(view, tip[0], tip[1]);
  if (q && !rg.landed) {
    hairline(c, () => { c.moveTo(q.x + 7, q.y); c.arc(q.x, q.y, 7, 0, Math.PI * 2); }, { width: 1.4, alpha: rg.alpha });
    drawText(c, `${rg.rolled} km`, q.x + 14, q.y - 12, 21, { weight: 500, color: css(accent, 1), alpha: rg.alpha });
  }
}

function drawReading(c, st, view, accent) {
  const rg = st.range;
  if (rg.alpha <= 0.003) return;
  const x = 892;
  const yLabel = 262;
  const bright = rg.landed ? 1 : 0.72;
  drawText(c, rg.label, x, yLabel, 30, { weight: 500, alpha: rg.alpha });
  const scale = 1 + 0.09 * rg.pop;
  const px = 118 * scale;
  const numW = drawText(c, String(rg.rolled), x - 4, yLabel + 18 + px * 0.86, px, { weight: 300, color: css(accent, 1), alpha: rg.alpha * bright });
  drawText(c, 'km', x + numW + 8, yLabel + 18 + 118 * 0.86, 34, { weight: 400, color: css(accent, 1), alpha: rg.alpha * bright });
  const ruleY = yLabel + 18 + 118 + 4;
  hairline(c, () => { c.moveTo(x, ruleY); c.lineTo(x + 250, ruleY); }, { width: 1, alpha: rg.alpha * 0.8, haloWidth: 2 });
  drawText(c, rg.note, x, ruleY + 30, 21, { weight: 400, color: INK_DIM, alpha: rg.alpha });
  if (rg.landed) {
    const end = projectKm(view, TRACK[3][0], TRACK[3][1]);
    if (end && !end.hidden) {
      const a = smoothstep(0, 0.25, st.t - 7.72) * rg.alpha * (1 - st.title.p);
      hairline(c, () => { c.moveTo(x - 14, ruleY); c.lineTo(end.x + 12, end.y + 6); }, { width: 1, alpha: a * 0.8 });
    }
  }
}

function shapeBox(view, k) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const q of SHAPE_OUTLINE) {
    const w = shapeToWorld(k, q);
    const s = projectKm(view, w[0], w[1]);
    if (!s) continue;
    x0 = Math.min(x0, s.x); y0 = Math.min(y0, s.y); x1 = Math.max(x1, s.x); y1 = Math.max(y1, s.y);
  }
  return Number.isFinite(x0) ? [x0, y0, x1, y1] : null;
}

export const TITLE_BOX = Object.freeze([70, 206, 520, 492]);

function drawReticles(c, st, view) {
  const { orbit, probe, final } = st.reticles;
  if (orbit.alpha > 0.003) {
    const q = projectKm(view, orbit.at[0], orbit.at[1]);
    if (q && !q.hidden) {
      const s = orbit.sizePx;
      const x = q.x + orbit.offPx[0];
      const y = q.y + orbit.offPx[1];
      brackets(c, x - s, y - s, x + s, y + s, { len: 16, alpha: orbit.alpha });
      if (orbit.locked) {
        hairline(c, () => { c.moveTo(x - 6, y); c.lineTo(x + 6, y); c.moveTo(x, y - 6); c.lineTo(x, y + 6); }, { width: 1.2, alpha: orbit.alpha });
      }
    }
  }
  if (probe.alpha > 0.003) {
    const box = shapeBox(view, 1);
    if (box) {
      const pad = lerp(46, 14, clamp(probe.lockP, 0, 1.2));
      const jx = Math.sin(st.t * 23) * 18 * probe.wander;
      const jy = Math.cos(st.t * 17) * 12 * probe.wander;
      brackets(c, box[0] - pad + jx, box[1] - pad + jy, box[2] + pad + jx, box[3] + pad + jy, { len: 14, alpha: probe.alpha });
    }
  }
  if (final.alpha > 0.003) {
    const box = shapeBox(view, 4);
    if (box) {
      const pad = lerp(40, 12, clamp(final.lockP, 0, 1.2));
      const from = [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad];
      const o = final.openP;
      const r = from.map((v, i) => lerp(v, TITLE_BOX[i], o));
      if (o > 0.01) {
        c.save();
        c.fillStyle = `rgba(4, 7, 10, ${0.5 * o})`;
        c.fillRect(r[0], r[1], r[2] - r[0], r[3] - r[1]);
        c.restore();
      }
      brackets(c, r[0], r[1], r[2], r[3], { len: lerp(14, 34, o), width: lerp(1.6, 2, o), alpha: final.alpha });
    }
  }
}

function drawTitle(c, st) {
  const p = st.title.p;
  if (p <= 0.003) return;
  const [x0, y0, x1] = TITLE_BOX;
  const mid = (x0 + x1) / 2;
  drawText(c, '北冥', mid, y0 + 190, 150, { alpha: p, align: 'center' });
  const ruleY = y0 + 222;
  hairline(c, () => { c.moveTo(mid - 120 * p, ruleY); c.lineTo(mid + 120 * p, ruleY); }, { width: 1, alpha: p, haloWidth: 2 });
  drawText(c, `${st.range.note.split(' · ')[1]} · ${Math.round(TRACK_KM)} km`, mid, ruleY + 34, 22, { weight: 400, color: INK_DIM, align: 'center', alpha: p });
}

function drawInstruments(c, st) {
  const a = st.instrumentsIn;
  if (a <= 0.003) return;
  const [W] = FRAME;
  // top right: height above the ground, with a code-drawn satellite mark; the image time below it
  const right = W - 40;
  const altW = drawText(c, st.altLabel, right, 58, 26, { weight: 400, align: 'right', alpha: a });
  const ix = right - altW - 30;
  hairline(c, () => {
    c.rect(ix - 4, 44, 8, 8);
    c.moveTo(ix - 16, 48); c.lineTo(ix - 5, 48);
    c.moveTo(ix + 5, 48); c.lineTo(ix + 16, 48);
    c.moveTo(ix, 53); c.lineTo(ix, 62);
    c.moveTo(ix - 4, 58); c.lineTo(ix, 62); c.lineTo(ix + 4, 58);
  }, { width: 1.3, alpha: a });
  drawText(c, st.clock, right, 90, 21, { weight: 400, align: 'right', color: INK_DIM, alpha: a * st.clockIn });

  // top left: the pyramid level, nested squares filled as each tile loads
  const lx = 40;
  const ly = 36;
  for (let k = 0; k < PLATES.length; k++) {
    const s = 30 - k * 8;
    const o = (30 - s) / 2;
    const on = k === 0 ? 1 : st.tiles[k].load;
    hairline(c, () => c.rect(lx + o, ly + o, s, s), { width: 1.2, alpha: a * lerp(0.35, 1, on), color: on > 0.5 ? INK : INK_DIM, haloWidth: 2 });
  }
  drawText(c, String(st.level), lx + 44, ly + 24, 24, { weight: 500, alpha: a });

  // bottom right: the scale bar, true km at the frame centre on a 1-2-5 ladder
  const bar = st.scaleBar;
  const by = FRAME[1] - 52;
  const bx1 = right;
  const bx0 = bx1 - bar.px;
  hairline(c, () => {
    c.moveTo(bx0, by - 6); c.lineTo(bx0, by); c.lineTo(bx1, by); c.lineTo(bx1, by - 6);
  }, { width: 1.4, alpha: a });
  drawText(c, bar.label, bx1, by - 12, 20, { weight: 400, align: 'right', alpha: a });
}

function drawStrip(c, st) {
  for (const s of st.strip) {
    const x = 44;
    const base = FRAME[1] - 50;
    const w = textWidth(c, s.text, 28, 500);
    c.save();
    c.globalAlpha *= s.alpha;
    const g = c.createLinearGradient(x - 14, 0, x + w + 160, 0);
    g.addColorStop(0, 'rgba(5, 8, 11, 0.66)');
    g.addColorStop(1, 'rgba(5, 8, 11, 0)');
    c.fillStyle = g;
    c.fillRect(x - 14, base - 40, w + 174, 56);
    c.fillStyle = INK;
    c.fillRect(x - 14, base - 42, Math.min(w + 28, 60 + w * 0.5), 2);
    c.restore();
    drawText(c, s.text, x, base, 28, { weight: 500, alpha: s.alpha, halo: false });
  }
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const accent = parseHexColor(params.accent);
  let applied = false;
  let lastState = null;

  function apply(frame, dt = 0) {
    lastState = evaluate(ctx, params, frame, dt).styleState;
    applied = true;
  }

  function renderCanvas(c, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const img = typeof c.createImageData === 'function' ? c.createImageData(W, H) : null;
    if (img && img.data) {
      paintGround(st, W, H, img.data);
      c.putImageData(img, 0, 0);
    }
    const view = viewOf(st.cam, FRAME);
    c.save();
    if (W !== FRAME[0] || H !== FRAME[1]) c.scale(W / FRAME[0], H / FRAME[1]);
    drawTiles(c, st, view);
    drawOutlines(c, st, view);
    drawRange(c, st, view, accent);
    drawReticles(c, st, view);
    drawReading(c, st, view, accent);
    drawTitle(c, st);
    drawInstruments(c, st);
    drawStrip(c, st);
    c.restore();
  }

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const out = new Uint8ClampedArray(rgba.length);
    const tone = [0, 0, 0];
    const grey = st.grey;
    const chroma = params.greyChroma;
    const grainAmp = params.grain * 255;
    const seed = (st.frame | 0) * 7919 + 17;
    // a soft pass swath walks down any frame, one sweep every 2.5 s
    const front = ((st.t / 2.5) % 1) * (h + 40) - 20;
    for (let y = 0; y < h; y++) {
      const above = front - y;
      const swath = above > 0 ? Math.exp(-above / (h * 0.08)) * 0.14 : 0;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const r = rgba[i];
        const g = rgba[i + 1];
        const b = rgba[i + 2];
        const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        analystTone(r, g, b, l, chroma, tone);
        let rr = lerp(r, tone[0], grey);
        let gg = lerp(g, tone[1], grey);
        let bb = lerp(b, tone[2], grey);
        rr += (236 - rr) * swath; gg += (240 - gg) * swath; bb += (244 - bb) * swath;
        const qx = (x - w / 2) / (w * 0.62);
        const qy = (y - h / 2) / (h * 0.62);
        const vig = 1 - 0.34 * (qx * qx + qy * qy);
        const grain = (hash2d(x, y, seed) - 0.5) * grainAmp;
        out[i] = rr * vig + grain;
        out[i + 1] = gg * vig + grain;
        out[i + 2] = bb * vig + grain;
        out[i + 3] = rgba[i + 3];
      }
    }
    return out;
  }

  return {
    apply,
    object: {
      applyPostToCanvas: false,
      renderCanvas,
      process,
    },
    dispose() {
      applied = false;
      lastState = null;
    },
  };
}
