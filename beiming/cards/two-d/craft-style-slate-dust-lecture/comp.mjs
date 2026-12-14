// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 chalkboard 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/chalkboard/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/slate-dust-lecture · comp side.
// Everything is pixels written by plain JS: the classroom wall, frame, tray and slate are baked once in world
// units; each chalk stroke is baked once into a world-space sprite (deposit alpha after the slate grain bites,
// plus a reveal key along the stroke with a rounded nose); every frame composites the strokes written so far,
// the single felt pass and its haze, then an area-weighted resample through the flat-on camera, a soft room
// light and a dither. object.process() turns any frame into chalk on the same slate.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  BOARD, CARD_ID, ERASER, FRAME_W, PAINTED_GRIDS, PARAMS_SPEC,
  cameraAt, eraserTravel, evaluate, lessonPlan, strokeReach,
} from './evaluate.mjs';

export const CHALK_WHITE = Object.freeze([238, 236, 226]);
export const CHALK_PALE = Object.freeze([244, 228, 156]);
const PAINT_OLIVE = [100, 114, 80];
const WALL = [196, 190, 174];
const DADO = [86, 108, 94];
const DADO_TOP = 1222;
const FELT_DUST = [150, 160, 152];

const wave1 = (x, seed) => valueNoise2d(x, 0.61, seed);

// ── slate grain: one periodic 256-unit tile in world space (peaks take chalk, pits refuse it)
let GRAIN = null;
export function grainTile() {
  if (GRAIN) return GRAIN;
  const N = 256;
  const g = new Float32Array(N * N);
  const layers = [[8, 0.3, 301], [32, 0.28, 302], [64, 0.26, 303], [128, 0.22, 304]];
  for (const [cells, amp, seed] of layers) {
    const cs = N / cells;
    const lat = new Float32Array(cells * cells);
    for (let i = 0; i < lat.length; i++) lat[i] = hash2d(i % cells, (i / cells) | 0, seed);
    for (let y = 0; y < N; y++) {
      const fy = y / cs, iy = Math.floor(fy), ty = fy - iy, sy = ty * ty * (3 - 2 * ty);
      const r0 = (iy % cells) * cells, r1 = ((iy + 1) % cells) * cells;
      for (let x = 0; x < N; x++) {
        const fx = x / cs, ix = Math.floor(fx), tx = fx - ix, sx = tx * tx * (3 - 2 * tx);
        const c0 = ix % cells, c1 = (ix + 1) % cells;
        const v = lerp(lerp(lat[r0 + c0], lat[r0 + c1], sx), lerp(lat[r1 + c0], lat[r1 + c1], sx), sy);
        g[y * N + x] += (v - 0.5) * amp;
      }
    }
  }
  const pitLattice = (x, y) => {
    const fx = x / 4, fy = y / 4, ix = Math.floor(fx), iy = Math.floor(fy);
    const sx = (fx - ix) * (fx - ix) * (3 - 2 * (fx - ix)), sy = (fy - iy) * (fy - iy) * (3 - 2 * (fy - iy));
    const h = (i, j) => hash2d(i & 63, j & 63, 311);
    return lerp(lerp(h(ix, iy), h(ix + 1, iy), sx), lerp(h(ix, iy + 1), h(ix + 1, iy + 1), sx), sy);
  };
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      const pit = 0.6 * pitLattice(x, y) + 0.4 * hash2d(x >> 1, y >> 1, 312);
      g[i] = clamp(g[i] + 0.5 - 0.34 * smoothstep(0.66, 0.8, pit), 0, 1);
    }
  }
  GRAIN = g;
  return g;
}
const grainAt = (g, wx, wy) => g[((wy & 255) << 8) | (wx & 255)];

// ── chalk tip profiles along one stroke
export function halfWidthAt(st, s) {
  const { len, hw } = st;
  const u = clamp(s / len, 0, 1);
  let m;
  if (st.family === 'taper') m = lerp(1.08, 0.24, smoothstep(0.42, 1, u));
  else if (st.family === 'foot') m = 0.56 + 0.8 * smoothstep(0.04, 0.82, u) - 0.55 * smoothstep(0.88, 1, u);
  else if (st.family === 'drop') m = 0.58 + 0.72 * smoothstep(0, 0.85, u);
  else m = 1 + 0.06 * smoothstep(len - 3 * hw, len - hw, s) - 0.22 * smoothstep(len - 0.8 * hw, len, s);
  if (st.family === 'even' || st.family === 'taper') m *= 1 + 0.12 * (1 - smoothstep(0, 1.8 * hw, s));
  for (const c of st.cornerS) m *= 1 + 0.18 * Math.exp(-(((s - c) / (1.3 * hw)) ** 2));
  if (st.hookS >= 0 && s > st.hookS) m *= lerp(1.04, 0.26, smoothstep(st.hookS, len, s));
  return hw * m * (0.94 + 0.12 * wave1(s / (hw * 2.8), st.seed));
}

export function pressureAt(st, s) {
  const u = clamp(s / st.len, 0, 1);
  let p = 0.86 + 0.16 * (1 - Math.sin(Math.PI * u)); // heavier where the hand lands and lifts
  p *= 1 - 0.3 * smoothstep(0.64, 0.95, wave1(s / 52, st.seed + 19)); // chalk skipping over the slate's bumps
  return p * (0.88 + 0.22 * wave1(s / 11, st.seed + 23));
}

function inkColor(ink, accent) {
  if (ink === 'accent') return accent;
  if (ink === 'pale') return CHALK_PALE;
  return CHALK_WHITE;
}

// ── one stroke → one world-space sprite: deposit alpha (0..255) and the arc length at which each pixel appears
export function bakeStroke(st, P, grain = grainTile()) {
  const pts = st.pts;
  const n = pts.length;
  const reach = st.hw * 1.5 * 1.75 + 3;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x; if (y < minY) minY = y;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  }
  const x0 = Math.floor(minX - reach), y0 = Math.floor(minY - reach);
  const W = Math.ceil(maxX + reach) - x0 + 1, H = Math.ceil(maxY + reach + st.hw) - y0 + 1;
  const N = W * H;
  const dist = new Float32Array(N).fill(1e9);
  const arc = new Float32Array(N).fill(-1);
  const side = new Int8Array(N);
  const cap = new Float32Array(N);
  for (let i = 0; i < Math.max(1, n - 1); i++) {
    const a = pts[i], b = pts[Math.min(n - 1, i + 1)];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const sl = Math.hypot(dx, dy) || 1e-6;
    const tx = dx / sl, ty = dy / sl;
    const qx0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - reach - x0));
    const qx1 = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0]) + reach - x0));
    const qy0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - reach - y0));
    const qy1 = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1]) + reach - y0));
    const s0 = st.cum[i];
    for (let py = qy0; py <= qy1; py++) {
      const ry = y0 + py + 0.5 - a[1];
      for (let px = qx0; px <= qx1; px++) {
        const rx = x0 + px + 0.5 - a[0];
        let along = rx * tx + ry * ty;
        const end = along <= 0 && i === 0 ? -1 : along >= sl && i >= n - 2 ? 1 : 0;
        along = along < 0 ? 0 : along > sl ? sl : along;
        const ox = rx - tx * along, oy = ry - ty * along;
        const d = Math.hypot(ox, oy);
        const k = py * W + px;
        if (d < dist[k]) {
          dist[k] = d;
          arc[k] = s0 + along;
          side[k] = tx * oy - ty * ox >= 0 ? 1 : -1;
          cap[k] = end ? Math.atan2(oy, ox) + end * 10 : 0;
        }
      }
    }
  }
  // per-arc tables keep the pixel loop cheap
  const L = Math.ceil(st.len) + 2;
  const wTab = new Float32Array(L), pTab = new Float32Array(L), driftTab = new Float32Array(L);
  const rimTab = [new Float32Array(L), new Float32Array(L)];
  for (let s = 0; s < L; s++) {
    wTab[s] = halfWidthAt(st, s);
    pTab[s] = pressureAt(st, s);
    driftTab[s] = wave1(s / (st.hw * 16), st.seed + 5) * 2.6;
    for (let k = 0; k < 2; k++) {
      rimTab[k][s] = 0.86 + 0.32 * (wave1(s / (st.hw * 0.7) + k * 31.7, st.seed + 3) - 0.5) + 0.12 * (wave1(s / (st.hw * 0.18) + k * 9.1, st.seed + 4) - 0.5);
    }
  }
  const load = P.chalkLoad;
  const bite = P.grainBite;
  const alpha = new Uint8Array(N);
  const key = new Float32Array(N);
  for (let k = 0; k < N; k++) {
    const s = arc[k];
    if (s < 0) continue;
    const si = s | 0;
    const w = wTab[si];
    const q = dist[k] / w;
    if (q > 1.75) continue;
    let capFit = 1;
    if (cap[k]) {
      // ends are blunt and ragged, not drawn with a compass
      const lim = 0.62 + 0.38 * wave1(cap[k] * 2.4 + 5, st.seed + 29);
      if (q > lim * 1.05) continue;
      capFit = 1 - smoothstep(lim * 0.7, lim * 1.05, q);
    }
    const sd = side[k] > 0 ? 1 : 0;
    const rim = rimTab[sd][si];
    const body = 1 - smoothstep(rim - 0.16, rim + 0.04, q);
    const crown = Math.pow(Math.max(0, 1 - q * q), 0.45);
    const lat = side[k] * Math.min(q, 1);
    const streak = 0.56 + 0.4 * wave1(lat * 3.1 + driftTab[si], st.seed + 6) + 0.22 * wave1(lat * 7.3 + driftTab[si] * 2, st.seed + 8);
    const cov = body * capFit * (0.38 + 0.62 * crown) * streak * pTab[si] * load;
    const px = k % W, py = (k - px) / W;
    const g = grainAt(grain, x0 + px, y0 + py);
    let a = smoothstep(0.2, 0.68, cov * (1 + bite * (2 * g - 1) * 1.7));
    if (q > 0.9) a = Math.max(a, 0.05 * (1 - smoothstep(1, 1.75, q)) * (0.5 + g) * load); // faint powder halo
    alpha[k] = Math.round(clamp(a, 0, 1) * 255);
    key[k] = s + w * (1 - Math.sqrt(Math.max(0, 1 - Math.min(1, q) ** 2)));
  }
  // two to five loose grains fall off where the chalk lifts
  const grains = 2 + Math.floor(hash1d(st.seed, 41) * 4);
  for (let j = 0; j < grains; j++) {
    const s = st.len * (1 - 0.14 * hash1d(st.seed + j, 43) ** 2);
    const i = Math.min(n - 1, Math.max(0, Math.round((s / st.len) * (n - 1))));
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    const tl = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const nx = -(b[1] - a[1]) / tl, ny = (b[0] - a[0]) / tl;
    const off = (hash1d(st.seed + j, 44) < 0.5 ? -1 : 1) * st.hw * (1.1 + 1.2 * hash1d(st.seed + j, 45));
    const gx = pts[i][0] + nx * off - x0, gy = pts[i][1] + ny * off + st.hw * 0.8 * hash1d(st.seed + j, 46) - y0;
    const rad = 0.6 + 0.7 * hash1d(st.seed + j, 47), av = 0.45 + 0.35 * hash1d(st.seed + j, 48);
    for (let py = Math.max(0, Math.floor(gy - rad - 1)); py <= Math.min(H - 1, Math.ceil(gy + rad + 1)); py++) {
      for (let px = Math.max(0, Math.floor(gx - rad - 1)); px <= Math.min(W - 1, Math.ceil(gx + rad + 1)); px++) {
        const v = av * clamp(rad + 0.5 - Math.hypot(px + 0.5 - gx, py + 0.5 - gy), 0, 1);
        const k = py * W + px;
        if (v * 255 > alpha[k]) { alpha[k] = Math.round(v * 255); key[k] = s; }
      }
    }
  }
  return { x0, y0, W, H, alpha, key };
}

// ── the felt pass: when (path travel 0..1) each pixel is first lifted, and how fully
export function bakeEraser() {
  const raw = ERASER.path;
  const dense = [];
  for (let i = 0; i < raw.length - 1; i++) {
    const a = raw[Math.max(0, i - 1)], b = raw[i], c = raw[i + 1], d = raw[Math.min(raw.length - 1, i + 2)];
    for (let k = 0; k < 24; k++) {
      const t = k / 24, t2 = t * t, t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = 3 * t2 - 2 * t3, h11 = t3 - t2;
      dense.push([0, 1].map((j) => h00 * b[j] + h10 * (c[j] - a[j]) * 0.5 + h01 * c[j] + h11 * (d[j] - b[j]) * 0.5));
    }
  }
  dense.push(raw[raw.length - 1].slice());
  const cum = [0];
  for (let i = 1; i < dense.length; i++) cum.push(cum[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
  const total = cum[cum.length - 1];
  const { rx, ry } = ERASER;
  const xs = dense.map((p) => p[0]), ys = dense.map((p) => p[1]);
  const x0 = Math.floor(Math.min(...xs) - rx - 4), y0 = Math.floor(Math.min(...ys) - ry - 4);
  const W = Math.ceil(Math.max(...xs) + rx + 4) - x0, H = Math.ceil(Math.max(...ys) + ry + 4) - y0;
  const eu = new Float32Array(W * H).fill(2);
  const ew = new Float32Array(W * H);
  for (let j = 0; j < dense.length; j += 1) {
    const [cx, cy] = dense[j];
    const u = (cum[j] / total) * 0.96; // the last pixels finish lifting before the pass ends
    for (let py = Math.max(0, Math.floor(cy - ry - y0 - 2)); py <= Math.min(H - 1, Math.ceil(cy + ry - y0 + 2)); py++) {
      const dy = Math.abs(y0 + py + 0.5 - cy) / ry;
      for (let px = Math.max(0, Math.floor(cx - rx - x0 - 2)); px <= Math.min(W - 1, Math.ceil(cx + rx - x0 + 2)); px++) {
        const dx = Math.abs(x0 + px + 0.5 - cx) / rx;
        const felt = 1 + 0.07 * (wave1((y0 + py) / 9 + j * 0.01, 71) - 0.5);
        const r = Math.pow(dx ** 4 + dy ** 4, 0.25) * felt;
        const wgt = 1 - smoothstep(0.75, 1, r);
        if (wgt <= 0) continue;
        const k = py * W + px;
        if (wgt > ew[k]) ew[k] = wgt;
        if (wgt > 0.3 && u < eu[k]) eu[k] = u;
      }
    }
  }
  return { x0, y0, W, H, eu, ew };
}

function eraseAmount(map, wx, wy, travel) {
  if (travel < 0) return 0;
  const px = wx - map.x0, py = wy - map.y0;
  if (px < 0 || py < 0 || px >= map.W || py >= map.H) return 0;
  const k = py * map.W + px;
  return map.ew[k] * clamp((travel - map.eu[k]) / 0.035, 0, 1);
}

// ── a used board: soft clouds where earlier lessons were wiped with the felt, never quite clean
const OLD_WIPES = Object.freeze(Array.from({ length: 9 }, (_, i) => Object.freeze({
  cx: 120 + 1960 * hash1d(i, 81),
  cy: 70 + 900 * hash1d(i, 82),
  half: 260 + 380 * hash1d(i, 83),
  h: 70 + 70 * hash1d(i, 84),
  bend: (hash1d(i, 85) - 0.5) * 90,
  amt: 0.035 + 0.05 * hash1d(i, 86),
  seed: 90 + i,
})));

function oldWipeHaze(wx, wy) {
  let a = 0;
  for (const w of OLD_WIPES) {
    const u = (wx - w.cx) / w.half;
    if (u <= -1 || u >= 1) continue;
    const across = wy - (w.cy + w.bend * u * u);
    if (Math.abs(across) > w.h) continue;
    const body = (1 - smoothstep(0.55, 1, Math.abs(u))) * (1 - smoothstep(0.45, 1, Math.abs(across) / w.h));
    const felt = 0.55 + 0.75 * valueNoise2d(wx / 150, across / 5.5, w.seed) * valueNoise2d(wx / 420, wy / 160, w.seed + 40);
    a += w.amt * body * felt;
  }
  return Math.min(a, 0.12);
}

// ── the classroom wall, frame, tray and slate, baked once in world units (Uint8 RGB)
function woodTone(along, across, seed, base) {
  const streak = wave1(along / 210 + across * 0.37, seed);
  const fine = valueNoise2d(along / 26, across / 1.1, seed + 1);
  let k = 0.8 + 0.26 * streak + 0.08 * (fine - 0.5);
  if ((streak * 9) % 1 < 0.07) k *= 0.88;
  return [base[0] * k, base[1] * k, base[2] * k];
}

export function bakeRoom(P) {
  const [X0, Y0, X1, Y1] = BOARD.raster;
  const W = X1 - X0, H = Y1 - Y0;
  const rgb = new Uint8ClampedArray(W * H * 3);
  const slate = parseHexColor(P.slateTint, [22, 38, 30]);
  const accent = parseHexColor(P.accentChalk, [243, 154, 82]);
  const grain = grainTile();
  const [sx0, sy0, sx1, sy1] = BOARD.slate;
  const fw = BOARD.frame;
  const [ly0, ly1, ly2] = BOARD.ledge;
  const shadowRect = [-fw + 16, -fw + 22, sx1 + fw + 16, ly2 + 22];
  for (let y = 0; y < H; y++) {
    const wy = Y0 + y;
    for (let x = 0; x < W; x++) {
      const wx = X0 + x;
      let r, g, b;
      if (wx >= sx0 && wx < sx1 && wy >= sy0 && wy < sy1) {
        const gr = grainAt(grain, wx, wy);
        const mot = (valueNoise2d(wx / 380, wy / 380, 41) - 0.5) * 0.1 + (valueNoise2d(wx / 110, wy / 110, 42) - 0.5) * 0.04;
        const edge = Math.min(wx - sx0, sx1 - 1 - wx, wy - sy0, sy1 - 1 - wy);
        const k = (1 + mot + (gr - 0.5) * 0.075) * (1 - 0.3 * (1 - smoothstep(0, 22, edge)));
        r = slate[0] * k; g = slate[1] * k; b = slate[2] * k;
        const fromTray = sy1 - 1 - wy;
        const dust = oldWipeHaze(wx, wy) + 0.08 * (1 - smoothstep(0, 52, fromTray)) * (0.35 + valueNoise2d(wx / 26, wy / 7, 87));
        r = lerp(r, FELT_DUST[0] * k, dust); g = lerp(g, FELT_DUST[1] * k, dust); b = lerp(b, FELT_DUST[2] * k, dust);
        for (const [gx, gy, side] of PAINTED_GRIDS) {
          if (wx < gx - 2 || wx > gx + side + 2 || wy < gy - 2 || wy > gy + side + 2) continue;
          const border = Math.min(Math.abs(wx - gx), Math.abs(wx - gx - side), Math.abs(wy - gy), Math.abs(wy - gy - side));
          let paint = 0.5 * (1 - smoothstep(0.6, 1.5, border));
          const mx = Math.abs(wx - gx - side / 2), my = Math.abs(wy - gy - side / 2);
          if (wx > gx && wx < gx + side && wy > gy && wy < gy + side) {
            if (mx < 1 && ((wy - gy) % 24) < 13) paint = Math.max(paint, 0.34);
            if (my < 1 && ((wx - gx) % 24) < 13) paint = Math.max(paint, 0.34);
          }
          paint *= 0.7 + 0.6 * gr;
          r = lerp(r, PAINT_OLIVE[0] * k, paint); g = lerp(g, PAINT_OLIVE[1] * k, paint); b = lerp(b, PAINT_OLIVE[2] * k, paint);
        }
      } else if (wy >= ly0 && wy < ly2 && wx >= -fw - 24 && wx < sx1 + fw + 24) {
        if (wy < ly1) {
          [r, g, b] = woodTone(wx, wy * 0.2, 61, [140, 102, 66]);
          const lit = 1.08 - 0.16 * ((wy - ly0) / (ly1 - ly0));
          r *= lit; g *= lit; b *= lit;
          const dust = (hash2d(wx, wy, 91) > 0.982 ? 0.45 : 0) + 0.08 * (1 - smoothstep(0, 9, wy - ly0));
          r = lerp(r, 205, dust); g = lerp(g, 204, dust); b = lerp(b, 194, dust);
        } else {
          [r, g, b] = woodTone(wx, wy * 0.2, 62, [96, 66, 42]);
          const k = wy - ly1 < 2 ? 1.25 : 1 - 0.22 * ((wy - ly1) / (ly2 - ly1));
          r *= k; g *= k; b *= k;
        }
      } else if (wx >= -fw && wx < sx1 + fw && wy >= -fw && wy < ly0) {
        const horizontal = wy < 0;
        [r, g, b] = horizontal ? woodTone(wx, wy, 63, [112, 78, 48]) : woodTone(wy, wx, wx < 0 ? 64 : 65, [112, 78, 48]);
        const toSlate = horizontal ? -wy : wx < 0 ? -wx : wx - sx1 + 1;
        const k = toSlate <= 4 ? 0.7 : toSlate >= fw - 3 ? 1.18 : 1;
        r *= k; g *= k; b *= k;
      } else {
        const base = wy >= DADO_TOP ? DADO : WALL;
        const k = 1 + (valueNoise2d(wx / 160, wy / 160, 51) - 0.5) * 0.06 + (hash2d(wx, wy, 52) - 0.5) * 0.03;
        r = base[0] * k; g = base[1] * k; b = base[2] * k;
        if (wy >= DADO_TOP && wy < DADO_TOP + 8) { r *= 0.7; g *= 0.7; b *= 0.7; }
        else if (wy >= DADO_TOP + 8 && wy < DADO_TOP + 10) { r *= 1.12; g *= 1.12; b *= 1.12; }
        const ox = Math.max(shadowRect[0] - wx, 0, wx - shadowRect[2]);
        const oy = Math.max(shadowRect[1] - wy, 0, wy - shadowRect[3]);
        const sh = 1 - 0.42 * (1 - smoothstep(0, 78, Math.hypot(ox, oy)));
        r *= sh; g *= sh; b *= sh;
      }
      const o = (y * W + x) * 3;
      rgb[o] = r; rgb[o + 1] = g; rgb[o + 2] = b;
    }
  }
  const put = (wx, wy, c, a = 1) => {
    const x = wx - X0, y = wy - Y0;
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const o = (y * W + x) * 3;
    rgb[o] = lerp(rgb[o], c[0], a); rgb[o + 1] = lerp(rgb[o + 1], c[1], a); rgb[o + 2] = lerp(rgb[o + 2], c[2], a);
  };
  // chalk sticks lying on the tray: white, an accent stub, a pale one
  const stick = (xa, xb, yc, rad, col) => {
    for (let wy = Math.floor(yc - rad); wy <= Math.ceil(yc + rad + 4); wy++) {
      for (let wx = Math.floor(xa - rad); wx <= Math.ceil(xb + rad); wx++) {
        const ex = wx < xa ? xa - wx : wx > xb ? wx - xb : 0;
        const v = (wy - yc) / rad;
        if (wy > yc + rad) {
          if (ex === 0) put(wx, wy, [40, 28, 18], 0.35 * (1 - (wy - yc - rad) / 5));
          continue;
        }
        if (Math.hypot(ex, wy - yc) > rad) continue;
        const shade = 1.1 - 0.42 * ((v + 1) / 2) ** 1.4;
        put(wx, wy, [col[0] * shade, col[1] * shade, col[2] * shade]);
      }
    }
  };
  stick(452, 532, 1055, 6.5, CHALK_WHITE);
  stick(562, 588, 1056, 6.5, accent);
  stick(1918, 1978, 1055, 6.5, CHALK_PALE);
  // the felt duster resting on the tray, in front of the slate's bottom edge
  for (let wy = 1016; wy < 1066; wy++) {
    for (let wx = 1500; wx < 1664; wx++) {
      if (wy < 1046) {
        const [r, g, b] = woodTone(wx, wy * 0.3, 66, [126, 88, 54]);
        const k = wy < 1019 ? 1.22 : wx < 1503 || wx > 1660 ? 0.8 : 1 - 0.18 * ((wy - 1019) / 27);
        put(wx, wy, [r * k, g * k, b * k]);
      } else {
        const fib = 0.86 + 0.2 * valueNoise2d(wx / 1.6, wy / 7, 67);
        const dusty = 0.25 * smoothstep(1050, 1066, wy);
        put(wx, wy, [lerp(66 * fib, 190, dusty), lerp(68 * fib, 192, dusty), lerp(74 * fib, 186, dusty)]);
      }
    }
  }
  return { rgb, W, H, X0, Y0 };
}

// ── area-weighted 1D resampling taps (box when shrinking, linear when enlarging), four per output sample
function buildTaps(n, origin, scale, srcStart, srcLen, idx, wts) {
  const foot = 1 / scale;
  for (let i = 0; i < n; i++) {
    const base = i * 4;
    idx[base] = idx[base + 1] = idx[base + 2] = idx[base + 3] = 0;
    wts[base] = wts[base + 1] = wts[base + 2] = wts[base + 3] = 0;
    if (foot >= 1) {
      const a = origin + i * foot - srcStart, b = a + foot;
      let k = 0;
      for (let j = Math.floor(a); j < b && k < 4; j++, k++) {
        idx[base + k] = j < 0 ? 0 : j >= srcLen ? srcLen - 1 : j;
        wts[base + k] = (Math.min(b, j + 1) - Math.max(a, j)) / foot;
      }
    } else {
      const c = origin + (i + 0.5) * foot - srcStart - 0.5;
      const j = Math.floor(c), f = c - j;
      idx[base] = j < 0 ? 0 : j >= srcLen ? srcLen - 1 : j;
      idx[base + 1] = j + 1 < 0 ? 0 : j + 1 >= srcLen ? srcLen - 1 : j + 1;
      wts[base] = 1 - f;
      wts[base + 1] = f;
    }
  }
}

function lightAt(wx, wy) {
  const lx = 1.05 - 0.1 * smoothstep(-300, 2600, wx) - 0.06 * smoothstep(-250, 1250, wy);
  const win = 0.05 * Math.exp(-(((wx - 260) / 460) ** 2 + ((wy - 760) / 330) ** 2));
  return [lx + 1.15 * win, lx + 0.9 * win, lx + 0.5 * win];
}

/** A renderer bound to one parameter set; caches the world and the stroke sprites. */
export function makeFrameRenderer(P) {
  const accent = parseHexColor(P.accentChalk, [243, 154, 82]);
  let world = null;
  const bufs = { F: null, T: null, O: null, tx: null, tw: null, ty: null, yw: null };
  const ensure = () => {
    if (world) return world;
    const grain = grainTile();
    const room = bakeRoom(P);
    const { strokes } = lessonPlan();
    const sprites = strokes.map((st) => bakeStroke(st, P, grain));
    world = { room, strokes, sprites, eraser: bakeEraser() };
    return world;
  };
  const grow = (name, len, Ctor) => {
    if (!bufs[name] || bufs[name].length < len) bufs[name] = new Ctor(len);
    return bufs[name];
  };

  function composite(t, F, fx0, fy0, Fw, Fh) {
    const { strokes, sprites, eraser } = ensure();
    const travel = eraserTravel(t);
    let hazed = false;
    const haze = () => {
      hazed = true;
      if (travel < 0) return;
      for (let py = 0; py < eraser.H; py++) {
        const wy = eraser.y0 + py, fy = wy - fy0;
        if (fy < 0 || fy >= Fh) continue;
        for (let px = 0; px < eraser.W; px++) {
          const wx = eraser.x0 + px, fx = wx - fx0;
          if (fx < 0 || fx >= Fw) continue;
          const e = eraseAmount(eraser, wx, wy, travel);
          if (e <= 0) continue;
          const h = e * e * P.eraseHaze * 0.3 * (0.7 + 0.6 * valueNoise2d(wx / 60, wy / 3.5, 73));
          const o = (fy * Fw + fx) * 3;
          F[o] += (FELT_DUST[0] - F[o]) * h; F[o + 1] += (FELT_DUST[1] - F[o + 1]) * h; F[o + 2] += (FELT_DUST[2] - F[o + 2]) * h;
        }
      }
    };
    for (let i = 0; i < strokes.length; i++) {
      const st = strokes[i];
      if (!hazed && st.t0 >= ERASER.t[0]) haze();
      const sNow = strokeReach(st, t);
      if (sNow < 0) continue;
      const sp = sprites[i];
      const col = inkColor(st.ink, accent);
      const residue = P.eraseHaze * 0.25;
      for (let py = 0; py < sp.H; py++) {
        const wy = sp.y0 + py, fy = wy - fy0;
        if (fy < 0 || fy >= Fh) continue;
        for (let px = 0; px < sp.W; px++) {
          const k = py * sp.W + px;
          const a8 = sp.alpha[k];
          if (!a8) continue;
          const wx = sp.x0 + px, fx = wx - fx0;
          if (fx < 0 || fx >= Fw) continue;
          let a = a8 / 255;
          if (sNow !== Infinity) {
            const lead = sNow - sp.key[k];
            if (lead <= -1.2) continue;
            if (lead < 0) a *= (lead + 1.2) / 1.2;
          }
          if (st.wipe) a *= 1 - eraseAmount(eraser, wx, wy, travel) * (1 - residue);
          const o = (fy * Fw + fx) * 3;
          F[o] += (col[0] - F[o]) * a; F[o + 1] += (col[1] - F[o + 1]) * a; F[o + 2] += (col[2] - F[o + 2]) * a;
        }
      }
    }
    if (!hazed) haze();
  }

  /** Full frame at time t through camera cam → RGBA bytes. */
  function render(t, cam, W, H, frame = 0) {
    const { room } = ensure();
    const s = cam.s * (W / FRAME_W);
    const ax = cam.cx - W / 2 / s, ay = cam.cy - H / 2 / s;
    const cx0 = clamp(Math.floor(ax - room.X0) - 2, 0, room.W - 1);
    const cy0 = clamp(Math.floor(ay - room.Y0) - 2, 0, room.H - 1);
    const cx1 = clamp(Math.ceil(ax + W / s - room.X0) + 3, cx0 + 1, room.W);
    const cy1 = clamp(Math.ceil(ay + H / s - room.Y0) + 3, cy0 + 1, room.H);
    const Fw = cx1 - cx0, Fh = cy1 - cy0;
    const F = grow('F', Fw * Fh * 3, Float32Array);
    for (let r = 0; r < Fh; r++) {
      const src = ((cy0 + r) * room.W + cx0) * 3;
      F.set(room.rgb.subarray(src, src + Fw * 3), r * Fw * 3);
    }
    composite(t, F, room.X0 + cx0, room.Y0 + cy0, Fw, Fh);

    const tx = grow('tx', W * 4, Int32Array), tw = grow('tw', W * 4, Float32Array);
    const ty = grow('ty', H * 4, Int32Array), yw = grow('yw', H * 4, Float32Array);
    buildTaps(W, ax, s, room.X0 + cx0, Fw, tx, tw);
    buildTaps(H, ay, s, room.Y0 + cy0, Fh, ty, yw);
    const T = grow('T', Fh * W * 3, Float32Array);
    for (let r = 0; r < Fh; r++) {
      const rowF = r * Fw * 3, rowT = r * W * 3;
      for (let x = 0; x < W; x++) {
        let R = 0, G = 0, B = 0;
        for (let k = 0; k < 4; k++) {
          const w = tw[x * 4 + k];
          if (!w) continue;
          const o = rowF + tx[x * 4 + k] * 3;
          R += F[o] * w; G += F[o + 1] * w; B += F[o + 2] * w;
        }
        const o = rowT + x * 3;
        T[o] = R; T[o + 1] = G; T[o + 2] = B;
      }
    }
    const out = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) {
      const wy = ay + (y + 0.5) / s;
      const vy = (y / H - 0.5) * 1.3;
      for (let x = 0; x < W; x++) {
        let R = 0, G = 0, B = 0;
        for (let k = 0; k < 4; k++) {
          const w = yw[y * 4 + k];
          if (!w) continue;
          const o = (ty[y * 4 + k] * W + x) * 3;
          R += T[o] * w; G += T[o + 1] * w; B += T[o + 2] * w;
        }
        const wx = ax + (x + 0.5) / s;
        const [lr, lg, lb] = lightAt(wx, wy);
        const vx = (x / W - 0.5) * 1.3;
        const vig = 1 - 0.2 * (vx * vx + vy * vy);
        const dith = (hash2d(x, y, 977 + frame) - 0.5) * 1.6;
        const o = (y * W + x) * 4;
        out[o] = R * lr * vig + dith;
        out[o + 1] = G * lg * vig + dith;
        out[o + 2] = B * lb * vig + dith;
        out[o + 3] = 255;
      }
    }
    return out;
  }

  return { render, ensure };
}

// ── any frame → chalk on slate: bright areas and edges become chalk deposited through the grain
function chalkFilter(rgba, w, h, st) {
  const P = st.params;
  const slate = parseHexColor(P.slateTint, [22, 38, 30]);
  const accent = parseHexColor(P.accentChalk, [243, 154, 82]);
  const grain = grainTile();
  const Y = new Float32Array(w * h);
  for (let i = 0, p = 0; i < Y.length; i++, p += 4) Y[i] = (0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2]) / 255;
  const out = new Uint8ClampedArray(rgba.length);
  const reveal = (0.08 + 0.92 * smoothstep(0, 0.85, st.u)) * (w + 8);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, p = i * 4;
      const xl = Math.max(0, x - 1), xr = Math.min(w - 1, x + 1), yu = Math.max(0, y - 1), yd = Math.min(h - 1, y + 1);
      const gx = Y[y * w + xr] - Y[y * w + xl], gy = Y[yd * w + x] - Y[yu * w + x];
      const edge = Math.hypot(gx, gy);
      const cov = clamp(1.8 * edge + 0.9 * smoothstep(0.6, 0.92, Y[i]), 0, 1) * P.chalkLoad;
      const g = grainAt(grain, x, y);
      let a = smoothstep(0.16, 0.6, cov * (1 + P.grainBite * (2 * g - 1) * 1.35));
      a *= clamp((reveal - x) / 4, 0, 1);
      const r0 = rgba[p], g0 = rgba[p + 1], b0 = rgba[p + 2];
      const warm = r0 > g0 + 40 && r0 > b0 + 40;
      const col = warm ? accent : CHALK_WHITE;
      const k = 1 + (g - 0.5) * 0.075;
      out[p] = lerp(slate[0] * k, col[0], a);
      out[p + 1] = lerp(slate[1] * k, col[1], a);
      out[p + 2] = lerp(slate[2] * k, col[2], a);
      out[p + 3] = rgba[p + 3];
    }
  }
  return out;
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  const renderers = new Map();
  const rendererFor = (P) => {
    const k = JSON.stringify(P);
    if (!renderers.has(k)) renderers.set(k, makeFrameRenderer(P));
    return renderers.get(k);
  };

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const P = st.params ?? params;
    const cam = st.camera ?? cameraAt(st.t ?? 0);
    const bytes = rendererFor(P).render(st.t ?? 0, cam, W, H, st.frame ?? 0);
    const img = ctx2d.createImageData(W, H);
    img.data.set(bytes);
    ctx2d.putImageData(img, 0, 0);
  }

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    return chalkFilter(rgba, w, h, lastState);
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
      applied = false;
      lastState = null;
      renderers.clear();
    },
  };
}
