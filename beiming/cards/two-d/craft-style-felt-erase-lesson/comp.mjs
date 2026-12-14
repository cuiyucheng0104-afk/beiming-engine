// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 whiteboard 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/whiteboard/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/felt-erase-lesson · comp side.
// The wall unit (glossy board, aluminium rim and tray, wall) is baked once in world units with old-lesson
// ghosts and micro-scratches. Each marker stroke is baked once into a world-space sprite (ink alpha with
// edge pooling, dry streaks and speckle, plus a reveal key along the stroke with a round nib head). A frame
// multiplies the strokes written so far onto a board crop, lifts the wiped ones with the felt footprint,
// resamples through the 2D camera (several sub-frames when it moves fast), adds a gloss sheen that drifts
// slower than the board, then draws the floating markers, the eraser and the magnet with Canvas2D paths.
// object.process() turns any frame into marker ink on the same board.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  CARD_ID, DARK_INK, FRAME_W, MAGNET, PARAMS_SPEC, SIGNAL_INK, SURFACE, WIPE,
  cameraAt, evaluate, glyphStrokes, handProgress, lessonPlan, revealReach, shapeStrokes, wipeTravel,
} from './evaluate.mjs';

const BOARD_TOP = [251, 251, 248];
const BOARD_BOTTOM = [239, 238, 233];
const WALL = [212, 206, 196];
const ALU = [188, 192, 197];
const GHOST_GREY = [150, 156, 166];
const GHOST_BLUE = [138, 158, 202];
const NIB_TILT = (40 * Math.PI) / 180; // chisel nib held at this angle
const LIGHT = [0.5, 0.866]; // shadows fall down-right

export function inkColorOf(pen, P) {
  if (pen === 'accent') return parseHexColor(P.accentInk, [212, 105, 75]);
  if (pen === 'signal') return SIGNAL_INK.slice();
  return DARK_INK.slice();
}

// ── micro-scratches: one periodic 256-unit tile of short faint wipe marks
let SCRATCH = null;
function scratchTile() {
  if (SCRATCH) return SCRATCH;
  const N = 256;
  const tile = new Float32Array(N * N);
  for (let i = 0; i < 110; i++) {
    const cx = hash1d(i, 401) * N, cy = hash1d(i, 402) * N;
    const ang = (hash1d(i, 403) - 0.5) * 0.9;
    const len = 8 + 40 * hash1d(i, 404);
    const dark = 0.006 + 0.022 * hash1d(i, 405);
    const dx = Math.cos(ang), dy = Math.sin(ang);
    for (let s = -len / 2; s <= len / 2; s += 0.5) {
      const x = Math.round(cx + dx * s), y = Math.round(cy + dy * s);
      const k = ((y & 255) << 8) | (x & 255);
      tile[k] = Math.max(tile[k], dark);
    }
  }
  SCRATCH = tile;
  return tile;
}

// ── one stroke → one world-space sprite: ink alpha (0..255) and the arc length at which each pixel appears
export function inkSprite(st, P, { ghost = false } = {}) {
  const pts = st.pts;
  const n = pts.length;
  const hw = st.hw;
  const reach = hw * 1.3 + 2;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x; if (y < minY) minY = y;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  }
  const x0 = Math.floor(minX - reach), y0 = Math.floor(minY - reach);
  const W = Math.ceil(maxX + reach) - x0 + 1, H = Math.ceil(maxY + reach) - y0 + 1;
  const N = W * H;
  const dist = new Float32Array(N).fill(1e9);
  const arc = new Float32Array(N).fill(-1);
  const lat = new Float32Array(N);
  const near = new Int32Array(N);
  const segs = Math.max(1, n - 1);
  for (let i = 0; i < segs; i++) {
    const a = pts[i], b = pts[Math.min(n - 1, i + 1)];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const sl = Math.hypot(dx, dy) || 1e-6;
    const tx = dx / sl, ty = dy / sl;
    const qx0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - reach - x0));
    const qx1 = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0]) + reach - x0));
    const qy0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - reach - y0));
    const qy1 = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1]) + reach - y0));
    for (let py = qy0; py <= qy1; py++) {
      const ry = y0 + py + 0.5 - a[1];
      for (let px = qx0; px <= qx1; px++) {
        const rx = x0 + px + 0.5 - a[0];
        let along = rx * tx + ry * ty;
        along = along < 0 ? 0 : along > sl ? sl : along;
        const ox = rx - tx * along, oy = ry - ty * along;
        const d = Math.hypot(ox, oy);
        const k = py * W + px;
        if (d < dist[k]) {
          dist[k] = d;
          arc[k] = st.cum[i] + along;
          lat[k] = (tx * oy - ty * ox) >= 0 ? d : -d;
          near[k] = i;
        }
      }
    }
  }
  // nib width per path point: chisel by direction, a pressure ramp at the landing, a small taper at the lift
  const wTab = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (st.dot) { wTab[i] = hw * 1.05; continue; }
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    const th = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const s = st.cum[i];
    let w = hw * (0.84 + 0.16 * Math.abs(Math.sin(th - NIB_TILT)));
    if (st.kind !== 'dash') {
      w *= 0.78 + 0.22 * smoothstep(0, 1.8 * hw, s);
      w *= 1 - 0.13 * smoothstep(st.len - 1.5 * hw, st.len, s);
    }
    wTab[i] = w;
  }
  const load = P.inkLoad;
  const dry = P.dryness;
  const longStroke = !st.dot && st.len > 8 * hw;
  const pool = longStroke ? (() => {
    const s0 = 0.75 * hw;
    let i = 0;
    while (i < n - 1 && st.cum[i] < s0) i++;
    return pts[i];
  })() : null;
  const alpha = new Uint8Array(N);
  const key = new Float32Array(N);
  for (let k = 0; k < N; k++) {
    const s = arc[k];
    if (s < 0) continue;
    const w = wTab[near[k]];
    const d = dist[k];
    const cov = clamp((w - d) / 0.9 + 0.5, 0, 1);
    if (cov <= 0) continue;
    const q = Math.min(1, d / w);
    const px = k % W, py = (k - px) / W;
    const wx = x0 + px, wy = y0 + py;
    let dens = 0.99 + 0.035 * smoothstep(0.6, 0.95, q); // ink gathers at the edges as it dries
    if (pool) {
      const r = Math.hypot(wx + 0.5 - pool[0], wy + 0.5 - pool[1]) / (0.7 * hw);
      if (r < 1) dens += 0.1 * (1 - r) * (1 - r);
    }
    if (!st.dot) {
      const u = s / Math.max(1e-6, st.len);
      const speed = (1 - 0.78 * Math.cos(2 * Math.PI * u)) / 1.78;
      const streak = valueNoise2d(s / (hw * 5), (lat[k] / w) * 2.6 + 3.1, st.seed);
      const amt = dry * (0.3 + 0.7 * speed) * (0.55 + 0.45 * smoothstep(0.2, 1, u));
      dens *= 1 - amt * 0.32 * smoothstep(0.55, 0.85, streak);
    }
    if (hash2d(wx, wy, 77) > 0.992) dens *= 0.74; // dry speckle
    if (ghost) dens *= smoothstep(0.32, 0.62, valueNoise2d(wx / 46, wy / 46, st.seed + 9)); // half-wiped
    alpha[k] = Math.round(clamp(dens * cov * 0.94 * load, 0, 1) * 255);
    key[k] = s - Math.sqrt(Math.max(0, w * w - d * d));
  }
  return { x0, y0, W, H, alpha, key };
}

// ── the felt footprint along its path: when (travel 0..1) each pixel is first lifted, and how fully
let WIPE_FIELD = null;
export function wipeField() {
  if (WIPE_FIELD) return WIPE_FIELD;
  const { pts, cum, len } = lessonPlan().wipePath;
  const { hx, hy } = WIPE;
  const r = Math.hypot(hx, hy) + 4;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.floor(Math.min(...xs) - r), y0 = Math.floor(Math.min(...ys) - r);
  const W = Math.ceil(Math.max(...xs) + r) - x0, H = Math.ceil(Math.max(...ys) + r) - y0;
  const eu = new Float32Array(W * H).fill(2);
  const ew = new Float32Array(W * H);
  for (let j = 0; j < pts.length; j++) {
    const [cx, cy] = pts[j];
    const b = pts[Math.min(pts.length - 1, j + 1)], a = pts[Math.max(0, j - 1)];
    const tilt = clamp(Math.atan2(b[1] - a[1], b[0] - a[0]) * 0.35, -0.2, 0.2);
    const c = Math.cos(tilt), s = Math.sin(tilt);
    const u = (cum[j] / len) * 0.97;
    for (let py = Math.max(0, Math.floor(cy - r - y0)); py <= Math.min(H - 1, Math.ceil(cy + r - y0)); py++) {
      for (let px = Math.max(0, Math.floor(cx - r - x0)); px <= Math.min(W - 1, Math.ceil(cx + r - x0)); px++) {
        const dx = x0 + px + 0.5 - cx, dy = y0 + py + 0.5 - cy;
        const lx = Math.abs(c * dx + s * dy) / hx, ly = Math.abs(-s * dx + c * dy) / hy;
        const felt = 1 + 0.05 * (valueNoise2d((y0 + py) / 7, j * 0.05, 91) - 0.5);
        const rr = Math.pow(lx ** 4 + ly ** 4, 0.25) * felt;
        const wgt = 1 - smoothstep(0.8, 1, rr);
        if (wgt <= 0) continue;
        const k = py * W + px;
        if (wgt > ew[k]) ew[k] = wgt;
        if (wgt > 0.25 && u < eu[k]) eu[k] = u;
      }
    }
  }
  WIPE_FIELD = { x0, y0, W, H, eu, ew };
  return WIPE_FIELD;
}

export function wipedAmount(field, wx, wy, travel) {
  if (travel < 0) return 0;
  const px = wx - field.x0, py = wy - field.y0;
  if (px < 0 || py < 0 || px >= field.W || py >= field.H) return 0;
  const k = py * field.W + px;
  return field.ew[k] * clamp((travel - field.eu[k]) / 0.03, 0, 1);
}

// ── old lessons, never fully wiped: faint marks in grey and pale blue
const GHOST_TEXT = ['35', '米', '0.5', '12', '秒', '×3', '2', '=1', '50', '米'];
export function ghostStrokes() {
  const out = [];
  const [bx0, by0, bx1, by1] = SURFACE.board;
  for (let i = 0; i < 34; i++) {
    const x = bx0 + 60 + (bx1 - bx0 - 360) * hash1d(i, 501);
    const y = by0 + 60 + (by1 - by0 - 300) * hash1d(i, 502);
    const pick = hash1d(i, 503);
    const blue = hash1d(i, 504) < 0.35;
    const level = 0.7 + 0.6 * hash1d(i, 505);
    let own;
    if (pick < 0.5) {
      const text = GHOST_TEXT[Math.floor(hash1d(i, 506) * GHOST_TEXT.length)].replace('.', '');
      own = glyphStrokes({ id: `ghost${i}`, kind: 'text', text, x, y, size: 70 + 130 * hash1d(i, 507) });
    } else if (pick < 0.68) {
      const r = 40 + 90 * hash1d(i, 508);
      own = shapeStrokes({ id: `ghost${i}`, kind: 'ellipse', cx: x + r, cy: y + r, rx: r, ry: r * (0.7 + 0.3 * hash1d(i, 509)), from: 200, sweep: 380 });
    } else if (pick < 0.85) {
      const len = 160 + 260 * hash1d(i, 510);
      own = shapeStrokes({ id: `ghost${i}`, kind: 'shapes', shapes: [[['l', x, y, x + len, y - 20]], [['l', x + len - 34, y - 36, x + len, y - 20, x + len - 30, y + 6]]] });
    } else {
      own = shapeStrokes({ id: `ghost${i}`, kind: 'wave', x0: x, x1: x + 220 + 240 * hash1d(i, 511), y, amp: 18, cycles: 2 });
    }
    for (const st of own) out.push({ st, color: blue ? GHOST_BLUE : GHOST_GREY, level });
  }
  return out;
}

// ── the wall unit, baked once in world units (Uint8 RGB)
export function paintSurface(P) {
  const [X0, Y0, X1, Y1] = SURFACE.raster;
  const W = X1 - X0, H = Y1 - Y0;
  const rgb = new Uint8ClampedArray(W * H * 3);
  const [bx0, by0, bx1, by1] = SURFACE.board;
  const rim = SURFACE.rim;
  const [ty0, ty1, ty2] = SURFACE.tray;
  const tile = scratchTile();
  const smudges = Array.from({ length: 7 }, (_, i) => ({
    cx: bx0 + 200 + (bx1 - 400) * hash1d(i, 601), cy: by0 + 150 + (by1 - 300) * hash1d(i, 602),
    rx: 220 + 320 * hash1d(i, 603), ry: 60 + 70 * hash1d(i, 604), amt: 0.012 + 0.016 * hash1d(i, 605),
  }));
  const shadowBox = [bx0 - rim + 18, by0 - rim + 26, bx1 + rim + 18, ty2 + 22];
  for (let y = 0; y < H; y++) {
    const wy = Y0 + y;
    for (let x = 0; x < W; x++) {
      const wx = X0 + x;
      let r, g, b;
      if (wx >= bx0 && wx < bx1 && wy >= by0 && wy < by1) {
        const v = (wy - by0) / (by1 - by0);
        const mot = 1 + 0.012 * (valueNoise2d(wx / 700, wy / 700, 611) - 0.5) + 0.006 * (valueNoise2d(wx / 90, wy / 90, 612) - 0.5);
        let k = mot - tile[((wy & 255) << 8) | (wx & 255)];
        for (const sm of smudges) {
          const e = ((wx - sm.cx) / sm.rx) ** 2 + ((wy - sm.cy) / sm.ry) ** 2;
          if (e < 1) k -= sm.amt * (1 - e) * (0.4 + 0.6 * valueNoise2d(wx / 160, wy / 4.5, 613));
        }
        const edge = Math.min(wx - bx0, wy - by0); // the rim shades the top and left edges a touch
        k *= 1 - 0.05 * (1 - smoothstep(0, 9, edge));
        r = lerp(BOARD_TOP[0], BOARD_BOTTOM[0], v) * k;
        g = lerp(BOARD_TOP[1], BOARD_BOTTOM[1], v) * k;
        b = lerp(BOARD_TOP[2], BOARD_BOTTOM[2], v) * k;
      } else if (wx >= bx0 - rim && wx < bx1 + rim && wy >= by0 - rim && wy < by1 + rim) {
        const cornerX = wx < bx0 - rim + 12 ? bx0 - rim + 12 : wx > bx1 + rim - 13 ? bx1 + rim - 13 : wx;
        const cornerY = wy < by0 - rim + 12 ? by0 - rim + 12 : wy > by1 + rim - 13 ? by1 + rim - 13 : wy;
        if (Math.hypot(wx - cornerX, wy - cornerY) > 12) {
          [r, g, b] = WALL;
        } else {
          const horizontal = wy < by0 || wy >= by1;
          const along = horizontal ? wx : wy;
          const across = horizontal ? (wy < by0 ? wy - (by0 - rim) : by1 + rim - 1 - wy) : (wx < bx0 ? wx - (bx0 - rim) : bx1 + rim - 1 - wx);
          const brushed = 1 + 0.035 * (valueNoise2d(along / 60, across * 0.9, 621) - 0.5) + 0.02 * (hash2d(along, across, 622) - 0.5);
          const litSide = wy < by0 || (wx < bx0 && wy >= by0);
          let k = brushed * (litSide ? 1.06 : 0.9);
          if (across < 3) k *= 1.12; // outer bevel catches the light
          if (across > rim - 4) k *= 0.72; // inner lip against the board
          r = ALU[0] * k; g = ALU[1] * k; b = ALU[2] * k;
        }
      } else if (wy >= ty0 && wy < ty2 && wx >= bx0 - rim - 30 && wx < bx1 + rim + 30) {
        const ends = Math.min(wx - (bx0 - rim - 30), bx1 + rim + 30 - wx);
        if (wy < ty1) {
          const k = 1.08 - 0.12 * ((wy - ty0) / (ty1 - ty0));
          r = 206 * k; g = 209 * k; b = 214 * k;
        } else {
          const k = wy - ty1 < 2 ? 1.18 : 0.94 - 0.16 * ((wy - ty1) / (ty2 - ty1));
          r = 182 * k; g = 186 * k; b = 192 * k;
        }
        const fade = smoothstep(0, 6, ends);
        r = lerp(WALL[0] * 0.8, r, fade); g = lerp(WALL[1] * 0.8, g, fade); b = lerp(WALL[2] * 0.8, b, fade);
      } else {
        const k = 1 + 0.03 * (valueNoise2d(wx / 140, wy / 140, 631) - 0.5) + 0.016 * (hash2d(wx, wy, 632) - 0.5);
        const ox = Math.max(shadowBox[0] - wx, 0, wx - shadowBox[2]);
        const oy = Math.max(shadowBox[1] - wy, 0, wy - shadowBox[3]);
        const inside = ox === 0 && oy === 0;
        const sh = inside ? 0.66 : 1 - 0.34 * (1 - smoothstep(0, 80, Math.hypot(ox, oy)));
        r = WALL[0] * k * sh; g = WALL[1] * k * sh; b = WALL[2] * k * sh;
      }
      const o = (y * W + x) * 3;
      rgb[o] = r; rgb[o + 1] = g; rgb[o + 2] = b;
    }
  }
  // ghosts multiply into the board
  for (const { st, color, level } of ghostStrokes()) {
    const sp = inkSprite(st, { ...P, inkLoad: 1 }, { ghost: true });
    const lv = P.ghostLevel * level;
    for (let py = 0; py < sp.H; py++) {
      const wy = sp.y0 + py, y = wy - Y0;
      if (wy < by0 || wy >= by1) continue;
      for (let px = 0; px < sp.W; px++) {
        const a8 = sp.alpha[py * sp.W + px];
        if (!a8) continue;
        const wx = sp.x0 + px, x = wx - X0;
        if (wx < bx0 || wx >= bx1) continue;
        const a = (a8 / 255) * lv;
        const o = (y * W + x) * 3;
        rgb[o] *= 1 - a * (1 - color[0] / 255);
        rgb[o + 1] *= 1 - a * (1 - color[1] / 255);
        rgb[o + 2] *= 1 - a * (1 - color[2] / 255);
      }
    }
  }
  return { rgb, W, H, X0, Y0 };
}

/** Gloss sheen in world units; it drifts at 0.35x the board's screen motion (it follows 0.65 of the camera). */
export function sheenAt(wx, wy, cam, strength) {
  const q = (wx - 0.65 * (cam.cx - 1600)) * 0.8 + (wy - 0.65 * (cam.cy - 900)) * 0.6;
  const m = ((q % 2600) + 2600) % 2600;
  const band = Math.exp(-(((m - 900) / 250) ** 2)) + 0.6 * Math.exp(-(((m - 1390) / 80) ** 2)) + 0.35 * Math.exp(-(((m - 2120) / 170) ** 2));
  return strength * band;
}

// ── area-weighted 1D taps: box when shrinking, linear when enlarging; K taps per output sample
function buildTaps(n, origin, s, cropStart, cropLen, K) {
  const idx = new Int32Array(n * K);
  const wts = new Float32Array(n * K);
  const foot = 1 / s;
  for (let i = 0; i < n; i++) {
    const base = i * K;
    if (foot > 1) {
      const a = origin + i * foot - cropStart, b = a + foot;
      let k = 0;
      for (let j = Math.floor(a); j < b && k < K; j++, k++) {
        idx[base + k] = j < 0 ? 0 : j >= cropLen ? cropLen - 1 : j;
        wts[base + k] = (Math.min(b, j + 1) - Math.max(a, j)) / foot;
      }
    } else {
      const c = origin + (i + 0.5) * foot - cropStart - 0.5;
      const j = Math.floor(c), f = c - j;
      idx[base] = j < 0 ? 0 : j >= cropLen ? cropLen - 1 : j;
      idx[base + 1] = j + 1 >= cropLen ? cropLen - 1 : j + 1 < 0 ? 0 : j + 1;
      wts[base] = 1 - f;
      wts[base + 1] = f;
    }
  }
  return { idx, wts };
}

const viewOf = (cam, W, H) => {
  const s = cam.s * (W / FRAME_W);
  return { s, ax: cam.cx - W / 2 / s, ay: cam.cy - H / 2 / s, bx: cam.cx + W / 2 / s, by: cam.cy + H / 2 / s };
};

/** Camera samples across a 180-degree shutter; more of them when the board slides far within one frame. */
export function shutterCameras(t, fps, W, H) {
  const half = 0.25 / fps;
  const a = cameraAt(t - half), b = cameraAt(t + half);
  const va = viewOf(a, W, H), vb = viewOf(b, W, H);
  let disp = 0;
  for (const [sx, sy] of [[0, 0], [W, 0], [0, H], [W, H]]) {
    const wx = va.ax + sx / va.s, wy = va.ay + sy / va.s;
    disp = Math.max(disp, Math.hypot((wx - vb.ax) * vb.s - sx, (wy - vb.ay) * vb.s - sy));
  }
  const n = clamp(Math.ceil(disp / 3), 1, 128); // sub-frames at most ~3 px apart, or text strobes
  if (n === 1) return [cameraAt(t)];
  return Array.from({ length: n }, (_, i) => cameraAt(t + (i / (n - 1) - 0.5) * 2 * half));
}

/** A renderer bound to one parameter set; caches the wall unit and the stroke sprites. */
export function makeBoardRenderer(P) {
  let world = null;
  const ensure = () => {
    if (world) return world;
    const surface = paintSurface(P);
    const { strokes } = lessonPlan();
    world = {
      surface,
      strokes,
      sprites: strokes.map((st) => inkSprite(st, P)),
      inks: strokes.map((st) => inkColorOf(st.pen, P)),
      field: wipeField(),
    };
    return world;
  };

  /** Multiply the ink present at time t onto a world crop F (Float32 RGB) at origin (fx0, fy0). */
  function layInk(t, F, fx0, fy0, Fw, Fh) {
    const { strokes, sprites, inks, field } = ensure();
    const travel = wipeTravel(t);
    for (let i = 0; i < strokes.length; i++) {
      const st = strokes[i];
      const reach = revealReach(st, t);
      if (reach < 0) continue;
      const sp = sprites[i];
      if (sp.x0 >= fx0 + Fw || sp.y0 >= fy0 + Fh || sp.x0 + sp.W <= fx0 || sp.y0 + sp.H <= fy0) continue;
      const [cr, cg, cb] = inks[i];
      const mr = 1 - cr / 255, mg = 1 - cg / 255, mb = 1 - cb / 255;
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
          if (reach !== Infinity) {
            const lead = reach - sp.key[k];
            if (lead <= 0) continue;
            if (lead < 1.2) a *= lead / 1.2;
          }
          if (st.wipe) a *= 1 - (1 - WIPE.ghost) * wipedAmount(field, wx, wy, travel);
          const o = (fy * Fw + fx) * 3;
          F[o] *= 1 - a * mr; F[o + 1] *= 1 - a * mg; F[o + 2] *= 1 - a * mb;
        }
      }
    }
    // the felt leaves a faint grey smear in the band it wiped
    if (travel >= 0) {
      for (let py = 0; py < field.H; py++) {
        const wy = field.y0 + py, fy = wy - fy0;
        if (fy < 0 || fy >= Fh) continue;
        for (let px = 0; px < field.W; px++) {
          const wx = field.x0 + px, fx = wx - fx0;
          if (fx < 0 || fx >= Fw) continue;
          const e = wipedAmount(field, wx, wy, travel);
          if (e <= 0) continue;
          const smear = 0.016 * e * (0.35 + 0.65 * valueNoise2d(wx / 90, wy / 3.5, 711));
          const o = (fy * Fw + fx) * 3;
          F[o] *= 1 - smear; F[o + 1] *= 1 - smear; F[o + 2] *= 1 - smear * 0.8;
        }
      }
    }
  }

  /** Full frame at time t → RGBA bytes (board, ink, sheen; props are drawn separately). */
  function render(t, W, H, { fps = 24, frame = 0, cams = null } = {}) {
    const { surface } = ensure();
    const shots = cams ?? shutterCameras(t, fps, W, H);
    let ux0 = Infinity, uy0 = Infinity, ux1 = -Infinity, uy1 = -Infinity;
    for (const c of shots) {
      const v = viewOf(c, W, H);
      ux0 = Math.min(ux0, v.ax); uy0 = Math.min(uy0, v.ay); ux1 = Math.max(ux1, v.bx); uy1 = Math.max(uy1, v.by);
    }
    const cx0 = clamp(Math.floor(ux0 - surface.X0) - 3, 0, surface.W - 1);
    const cy0 = clamp(Math.floor(uy0 - surface.Y0) - 3, 0, surface.H - 1);
    const cx1 = clamp(Math.ceil(ux1 - surface.X0) + 4, cx0 + 1, surface.W);
    const cy1 = clamp(Math.ceil(uy1 - surface.Y0) + 4, cy0 + 1, surface.H);
    const Fw = cx1 - cx0, Fh = cy1 - cy0;
    const F = new Float32Array(Fw * Fh * 3);
    for (let r = 0; r < Fh; r++) {
      const src = ((cy0 + r) * surface.W + cx0) * 3;
      F.set(surface.rgb.subarray(src, src + Fw * 3), r * Fw * 3);
    }
    const fx0 = surface.X0 + cx0, fy0 = surface.Y0 + cy0;
    layInk(t, F, fx0, fy0, Fw, Fh);

    const acc = new Float32Array(W * H * 3);
    const T = new Float32Array(Fh * W * 3);
    const [bx0, by0, bx1, by1] = SURFACE.board;
    for (const cam of shots) {
      const v = viewOf(cam, W, H);
      const K = Math.ceil(1 / v.s) + 2;
      const tx = buildTaps(W, v.ax, v.s, fx0, Fw, K);
      const ty = buildTaps(H, v.ay, v.s, fy0, Fh, K);
      for (let r = 0; r < Fh; r++) {
        const rowF = r * Fw * 3, rowT = r * W * 3;
        for (let x = 0; x < W; x++) {
          let R = 0, G = 0, B = 0;
          for (let k = 0; k < K; k++) {
            const w = tx.wts[x * K + k];
            if (!w) continue;
            const o = rowF + tx.idx[x * K + k] * 3;
            R += F[o] * w; G += F[o + 1] * w; B += F[o + 2] * w;
          }
          const o = rowT + x * 3;
          T[o] = R; T[o + 1] = G; T[o + 2] = B;
        }
      }
      for (let y = 0; y < H; y++) {
        const wy = v.ay + (y + 0.5) / v.s;
        for (let x = 0; x < W; x++) {
          let R = 0, G = 0, B = 0;
          for (let k = 0; k < K; k++) {
            const w = ty.wts[y * K + k];
            if (!w) continue;
            const o = (ty.idx[y * K + k] * W + x) * 3;
            R += T[o] * w; G += T[o + 1] * w; B += T[o + 2] * w;
          }
          const wx = v.ax + (x + 0.5) / v.s;
          if (wx >= bx0 && wx < bx1 && wy >= by0 && wy < by1) {
            const sh = sheenAt(wx, wy, cam, P.sheen);
            R += (255 - R) * sh; G += (255 - G) * sh; B += (255 - B) * sh;
          }
          const o = (y * W + x) * 3;
          acc[o] += R; acc[o + 1] += G; acc[o + 2] += B;
        }
      }
    }
    const out = new Uint8ClampedArray(W * H * 4);
    const inv = 1 / shots.length;
    for (let y = 0; y < H; y++) {
      const vy = y / H - 0.5;
      for (let x = 0; x < W; x++) {
        const vx = x / W - 0.5;
        const vig = 1 - 0.09 * (vx * vx + vy * vy);
        const dith = (hash2d(x, y, 900 + frame) - 0.5) * 1.4;
        const o = (y * W + x) * 3, p = (y * W + x) * 4;
        out[p] = acc[o] * inv * vig + dith;
        out[p + 1] = acc[o + 1] * inv * vig + dith;
        out[p + 2] = acc[o + 2] * inv * vig + dith;
        out[p + 3] = 255;
      }
    }
    return out;
  }

  return { render, ensure, layInk };
}

// ── the physical props, drawn as Canvas2D paths in screen space
const rgbStr = (c, a = 1) => `rgba(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}, ${a})`;
const shade = (c, k) => c.map((v) => clamp(v * k, 0, 255));
const tint = (c, w) => c.map((v) => lerp(v, 255, w));

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  g.lineTo(x + r, y + h); g.quadraticCurveTo(x, y + h, x, y + h - r);
  g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y);
  g.closePath();
}

function markerSilhouette(g) {
  g.beginPath();
  g.moveTo(0, -3); g.lineTo(24, -9); g.lineTo(50, -16); g.lineTo(304, -18); g.lineTo(304, 18); g.lineTo(50, 16); g.lineTo(24, 9); g.lineTo(0, 3);
  g.closePath();
}

/** A floating dry-erase marker: nib at (x, y) in screen px, barrel along `angle`, k px per world unit. */
export function drawMarker(g, pose, ink, k) {
  const sc = k * (1 + 0.1 * pose.lift);
  const c = Math.cos(pose.angle), s = Math.sin(pose.angle);
  const { x, y, lift } = pose;
  // shadow: the barrel rises off the board, so its shadow spreads along the light as it goes
  const off = (6 + 70 * lift) * k;
  const skew = 0.16 * sc;
  g.save();
  g.setTransform(c * sc + skew * LIGHT[0], s * sc + skew * LIGHT[1], -s * sc, c * sc, x + off * LIGHT[0], y + off * LIGHT[1]);
  g.filter = `blur(${((1.6 + 9 * lift) * k).toFixed(2)}px)`;
  g.fillStyle = `rgba(30, 32, 42, ${(0.24 - 0.1 * lift).toFixed(3)})`;
  markerSilhouette(g);
  g.fill();
  g.restore();

  g.save();
  g.setTransform(c * sc, s * sc, -s * sc, c * sc, x, y);
  g.filter = 'none';
  // felt nib
  g.fillStyle = rgbStr(shade(ink, 0.85));
  g.beginPath(); g.moveTo(0, -3); g.lineTo(24, -8); g.lineTo(24, 8); g.lineTo(0, 3); g.closePath(); g.fill();
  // collar
  const collar = g.createLinearGradient(0, -15, 0, 15);
  collar.addColorStop(0, 'rgb(236, 238, 241)'); collar.addColorStop(1, 'rgb(170, 174, 182)');
  g.fillStyle = collar;
  g.beginPath(); g.moveTo(22, -9); g.lineTo(50, -16); g.lineTo(50, 16); g.lineTo(22, 9); g.closePath(); g.fill();
  // barrel
  const body = g.createLinearGradient(0, -16, 0, 16);
  body.addColorStop(0, 'rgb(252, 252, 253)'); body.addColorStop(0.45, 'rgb(242, 243, 245)'); body.addColorStop(1, 'rgb(196, 199, 206)');
  g.fillStyle = body;
  roundRect(g, 48, -16, 214, 32, 6); g.fill();
  g.lineWidth = 1 / sc; g.strokeStyle = 'rgba(40, 44, 56, 0.25)'; g.stroke();
  // colour band
  g.fillStyle = rgbStr(ink);
  g.fillRect(150, -16, 46, 32);
  const bandShade = g.createLinearGradient(0, -16, 0, 16);
  bandShade.addColorStop(0, 'rgba(255, 255, 255, 0.28)'); bandShade.addColorStop(0.5, 'rgba(255, 255, 255, 0)'); bandShade.addColorStop(1, 'rgba(0, 0, 0, 0.22)');
  g.fillStyle = bandShade; g.fillRect(150, -16, 46, 32);
  // cap posted on the back
  const cap = g.createLinearGradient(0, -18, 0, 18);
  cap.addColorStop(0, rgbStr(tint(ink, 0.25))); cap.addColorStop(0.5, rgbStr(ink)); cap.addColorStop(1, rgbStr(shade(ink, 0.62)));
  g.fillStyle = cap;
  roundRect(g, 232, -18, 72, 36, 9); g.fill();
  g.fillStyle = rgbStr(shade(ink, 0.55), 0.7); g.fillRect(244, -18, 3, 36);
  // highlight along the barrel
  g.strokeStyle = 'rgba(255, 255, 255, 0.75)'; g.lineWidth = 2.6;
  g.beginPath(); g.moveTo(60, -9); g.lineTo(226, -9); g.stroke();
  g.restore();
}

/** The felt eraser seen from the front of the board; angle 0 = long side vertical. */
export function drawEraser(g, pose, k) {
  const sc = k * (1 + 0.08 * pose.lift);
  const c = Math.cos(pose.angle), s = Math.sin(pose.angle);
  const off = (5 + 60 * pose.lift) * k;
  g.save();
  g.setTransform(c * sc, s * sc, -s * sc, c * sc, pose.x + off * LIGHT[0], pose.y + off * LIGHT[1]);
  g.filter = `blur(${((2 + 10 * pose.lift) * k).toFixed(2)}px)`;
  g.fillStyle = 'rgba(30, 32, 42, 0.26)';
  roundRect(g, -46, -114, 92, 228, 14); g.fill();
  g.restore();
  g.save();
  g.setTransform(c * sc, s * sc, -s * sc, c * sc, pose.x, pose.y);
  g.filter = 'none';
  g.fillStyle = 'rgb(56, 57, 63)';
  roundRect(g, -46, -114, 92, 228, 14); g.fill();
  const top = g.createLinearGradient(-38, 0, 38, 0);
  top.addColorStop(0, 'rgb(150, 153, 160)'); top.addColorStop(0.5, 'rgb(122, 125, 133)'); top.addColorStop(1, 'rgb(92, 95, 103)');
  g.fillStyle = top;
  roundRect(g, -36, -102, 72, 204, 18); g.fill();
  g.fillStyle = 'rgb(214, 214, 210)';
  roundRect(g, -20, -38, 40, 76, 5); g.fill();
  g.strokeStyle = 'rgba(80, 82, 90, 0.7)'; g.lineWidth = 3;
  for (const yy of [-20, -4, 12]) { g.beginPath(); g.moveTo(-11, yy); g.lineTo(11, yy); g.stroke(); }
  g.restore();
}

/** A round board magnet in the accent colour, lifted by `lift` (0 = on the board). */
export function drawMagnet(g, pose, accent, k) {
  const r = MAGNET.radius * k * (1 + 0.25 * pose.lift);
  const off = (4 + 52 * pose.lift) * k;
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.filter = `blur(${((2 + 11 * pose.lift) * k).toFixed(2)}px)`;
  g.fillStyle = `rgba(30, 32, 42, ${(0.3 - 0.12 * pose.lift).toFixed(3)})`;
  g.beginPath(); g.arc(pose.x + off * LIGHT[0], pose.y + off * LIGHT[1], r * 1.02, 0, Math.PI * 2); g.fill();
  g.filter = 'none';
  const body = g.createRadialGradient(pose.x - 0.35 * r, pose.y - 0.4 * r, 0.1 * r, pose.x, pose.y, r);
  body.addColorStop(0, rgbStr(tint(accent, 0.42))); body.addColorStop(0.55, rgbStr(accent)); body.addColorStop(1, rgbStr(shade(accent, 0.66)));
  g.fillStyle = body;
  g.beginPath(); g.arc(pose.x, pose.y, r, 0, Math.PI * 2); g.fill();
  g.strokeStyle = rgbStr(shade(accent, 0.55), 0.8); g.lineWidth = Math.max(1, 0.06 * r);
  g.stroke();
  g.strokeStyle = rgbStr(shade(accent, 0.8), 0.6); g.lineWidth = Math.max(1, 0.05 * r);
  g.beginPath(); g.arc(pose.x + 0.04 * r, pose.y + 0.04 * r, 0.42 * r, 0, Math.PI * 2); g.stroke();
  g.fillStyle = 'rgba(255, 255, 255, 0.82)';
  g.beginPath(); g.ellipse(pose.x - 0.4 * r, pose.y - 0.44 * r, 0.3 * r, 0.16 * r, -0.65, 0, Math.PI * 2); g.fill();
  g.restore();
}

/** Every prop at its pose for this frame (screen px). Returns how many were drawn. */
export function drawProps(g, state, W, H, P) {
  const cam = state.camera ?? cameraAt(state.t ?? 0);
  const v = viewOf(cam, W, H);
  const toScreen = (p) => ({ ...p, x: (p.x - cam.cx) * v.s + W / 2, y: (p.y - cam.cy) * v.s + H / 2 });
  const near = (p, reach) => p.x > -reach && p.y > -reach && p.x < W + reach && p.y < H + reach;
  const accent = parseHexColor(P.accentInk, [212, 105, 75]);
  let drawn = 0;
  const mag = toScreen(state.magnet);
  if (near(mag, 80 * v.s)) { drawMagnet(g, mag, accent, v.s); drawn++; }
  const er = toScreen(state.eraser);
  if (near(er, 130 * v.s)) { drawEraser(g, er, v.s); drawn++; }
  const pens = [...state.pens].sort((a, b) => a.lift - b.lift);
  for (const pen of pens) {
    const p = toScreen(pen);
    if (!near(p, 330 * v.s)) continue;
    drawMarker(g, p, inkColorOf(pen.id, P), v.s);
    drawn++;
  }
  return drawn;
}

// ── any frame → marker ink on the same glossy board, written on from left to right
function markerFilter(rgba, w, h, st) {
  const P = st.params;
  const accent = parseHexColor(P.accentInk, [212, 105, 75]);
  const Y = new Float32Array(w * h);
  for (let i = 0, p = 0; i < Y.length; i++, p += 4) Y[i] = (0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2]) / 255;
  const u = clamp((st.t ?? 0) / 10, 0, 1);
  const front = (0.06 + 0.94 * smoothstep(0, 0.9, u)) * (w + 8);
  const cam = { cx: 1600 + 900 * u, cy: 900 };
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, p = i * 4;
      const xl = Math.max(0, x - 1), xr = Math.min(w - 1, x + 1), yu = Math.max(0, y - 1), yd = Math.min(h - 1, y + 1);
      const edge = Math.hypot(Y[y * w + xr] - Y[y * w + xl], Y[yd * w + x] - Y[yu * w + x]);
      let a = clamp(2.4 * edge + 0.95 * smoothstep(0.5, 0.18, Y[i]), 0, 1);
      const streak = valueNoise2d(x / 9, y / 2.2, 733);
      a *= 1 - P.dryness * 0.5 * smoothstep(0.55, 0.85, streak);
      if (hash2d(x, y, 77) > 0.988) a *= 0.45;
      a = clamp(a * 0.94 * P.inkLoad, 0, 1) * clamp((front - x) / 3, 0, 1);
      const r0 = rgba[p], g0 = rgba[p + 1], b0 = rgba[p + 2];
      const ink = r0 > g0 + 35 && r0 > b0 + 35 ? accent : b0 > r0 + 30 ? SIGNAL_INK : DARK_INK;
      const v = y / Math.max(1, h - 1);
      const wx = (x / w) * 3200, wy = v * 1800;
      const sh = sheenAt(wx, wy, cam, P.sheen);
      const old = P.ghostLevel * 0.3 * smoothstep(0.6, 0.9, valueNoise2d(x / 11, y / 11, 744));
      for (let c = 0; c < 3; c++) {
        const base = lerp(BOARD_TOP[c], BOARD_BOTTOM[c], v) * (1 - old);
        out[p + c] = (base + (255 - base) * sh) * (1 - a * (1 - ink[c] / 255));
      }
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
    const key = JSON.stringify(P);
    if (!renderers.has(key)) renderers.set(key, makeBoardRenderer(P));
    return renderers.get(key);
  };

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const P = st.params ?? params;
    const bytes = rendererFor(P).render(st.t ?? 0, W, H, { fps: st.fps ?? 24, frame: st.frame ?? 0 });
    const img = ctx2d.createImageData(W, H);
    img.data.set(bytes);
    ctx2d.putImageData(img, 0, 0);
    drawProps(ctx2d, st, W, H, P);
  }

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    return markerFilter(rgba, w, h, lastState);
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

export { handProgress };
