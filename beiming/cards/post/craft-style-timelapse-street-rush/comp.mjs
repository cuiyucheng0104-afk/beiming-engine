// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 city-symphony 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/city-symphony/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/timelapse-street-rush comp implementation:
// 100% pure-code 10s film "北冥 · 港口的一天" (a harbour day cut on the beat, frame-blended light rivers,
// quay crowd as tracks, mosaic split screen, slow-motion brake, rewind and hard stop) + release-print pixel grade.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeOutCubic, fbm2d, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { CARD_ID, daylightAt, evaluate, PARAMS_SPEC, SCREEN_TEXT } from './evaluate.mjs';

// ---------------------------------------------------------------- small helpers

const css = (c, a = 1) => `rgba(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}, ${clamp(a, 0, 1).toFixed(3)})`;
const mix3 = (p, q, t) => [lerp(p[0], q[0], t), lerp(p[1], q[1], t), lerp(p[2], q[2], t)];
const wrap = (v, m) => ((v % m) + m) % m;

function makeLayer(w, h) {
  const cw = Math.max(1, Math.round(w));
  const ch = Math.max(1, Math.round(h));
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(cw, ch);
  if (globalThis.document?.createElement) {
    const c = globalThis.document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    return c;
  }
  throw new Error(`${CARD_ID}: renderCanvas needs a Canvas2D host (OffscreenCanvas or document)`);
}

/** Light of the film day: zenith, horizon, water. Interpolated by hour. */
const DAY_TABLE = [
  [0.0, [6, 9, 18], [22, 28, 44], [10, 14, 24]],
  [4.4, [8, 12, 26], [30, 38, 60], [13, 18, 30]],
  [5.5, [26, 40, 72], [92, 102, 130], [36, 48, 70]],
  [6.3, [58, 80, 116], [226, 162, 116], [88, 92, 110]],
  [7.4, [104, 134, 170], [214, 202, 184], [92, 112, 128]],
  [10.0, [118, 150, 186], [202, 210, 216], [88, 112, 130]],
  [13.0, [126, 156, 190], [208, 214, 220], [92, 118, 136]],
  [16.4, [116, 144, 178], [218, 206, 186], [90, 108, 122]],
  [18.0, [60, 76, 118], [228, 140, 90], [78, 72, 88]],
  [18.9, [26, 36, 68], [118, 88, 104], [32, 36, 56]],
  [19.9, [9, 14, 30], [34, 42, 64], [13, 17, 30]],
  [24.0, [6, 9, 18], [22, 28, 44], [10, 14, 24]],
];

function lightOfDay(hour) {
  const h = wrap(hour, 24);
  for (let i = 1; i < DAY_TABLE.length; i++) {
    const [h1, z1, r1, w1] = DAY_TABLE[i];
    if (h <= h1) {
      const [h0, z0, r0, w0] = DAY_TABLE[i - 1];
      const t = (h - h0) / Math.max(1e-6, h1 - h0);
      return { zenith: mix3(z0, z1, t), horizon: mix3(r0, r1, t), water: mix3(w0, w1, t) };
    }
  }
  const last = DAY_TABLE[DAY_TABLE.length - 1];
  return { zenith: last[1], horizon: last[2], water: last[3] };
}

function goldnessAt(hour) {
  const h = wrap(hour, 24);
  return clamp(Math.max(1 - Math.abs(h - 6.4) / 1.1, 1 - Math.abs(h - 18.1) / 1.0, 0), 0, 1);
}

function eveningWindows(hour) {
  const h = wrap(hour, 24);
  return smoothstep(17.5, 19.0, h) * (1 - smoothstep(23.0, 24.0, h)) + (h < 1.5 ? 1 - smoothstep(0.5, 1.5, h) : 0);
}

// ---------------------------------------------------------------- static plates (built once per frame size)

const HORIZON = 0.455;
const PALETTE_FACADE = [
  [182, 172, 160], [152, 142, 132], [198, 190, 178], [134, 114, 102], [162, 156, 150],
  [114, 108, 104], [206, 200, 188], [142, 128, 112], [170, 160, 140], [126, 132, 138],
];
const PALETTE_BOX = [[150, 72, 62], [62, 92, 122], [182, 150, 92], [92, 112, 92], [172, 172, 166], [120, 70, 90]];

function buildTownBlocks(W, H) {
  const blocks = [];
  const rows = 11;
  for (let r = 0; r < rows; r++) {
    const k = r / (rows - 1);
    const base = H * lerp(0.712, 1.12, Math.pow(k, 1.3));
    const s = lerp(0.3, 2.0, Math.pow(k, 1.25));
    let x = -30 - hash1d(r, 31) * 70 * s;
    let i = 0;
    while (x < W + 40) {
      const a = hash2d(r, i, 41);
      const b = hash2d(r, i, 43);
      const c = hash2d(r, i, 47);
      const w = (30 + a * 64) * s;
      const h = (18 + b * b * 110) * s;
      blocks.push({ r, k, x, base, w, h, roof: (7 + c * 9) * s, s, tone: Math.floor(c * PALETTE_FACADE.length), id: i });
      x += w + (1 + hash2d(r, i, 53) * 4) * s;
      i++;
    }
  }
  return blocks;
}

function forEachWindow(b, fn) {
  if (b.s < 0.42) return;
  const sx = 6.2 * b.s;
  const sy = 7.6 * b.s;
  let row = 0;
  for (let y = b.base - b.h + 3.5 * b.s; y < b.base - 3 * b.s; y += sy, row++) {
    let col = 0;
    for (let x = b.x + 2.6 * b.s; x < b.x + b.w - 3.2 * b.s; x += sx, col++) fn(x, y, 2.8 * b.s, 3.6 * b.s, row, col);
  }
}

function paintLandBase(g, W, H, blocks) {
  const hz = H * HORIZON;
  // far islands and headland, hazy
  g.fillStyle = css([138, 148, 160]);
  g.beginPath();
  g.moveTo(-10, hz + 2);
  for (let x = -10; x <= W * 0.26; x += 6) {
    const u = x / (W * 0.26);
    const hill = Math.sin(clamp(u, 0, 1) * Math.PI) * 0.032 * H * (0.7 + 0.5 * fbm2d(x * 0.02, 3.1, { octaves: 3, seed: 11 }));
    g.lineTo(x, hz + 1 - hill);
  }
  g.lineTo(W * 0.26, hz + 2);
  g.closePath();
  g.fill();
  g.fillStyle = css([122, 134, 148]);
  g.beginPath();
  g.moveTo(W * 0.72, hz + 2);
  for (let x = W * 0.72; x <= W + 10; x += 6) {
    const u = (x - W * 0.72) / (W * 0.3);
    const hill = (0.02 + 0.04 * smoothstep(0, 0.6, u)) * H * (0.75 + 0.45 * fbm2d(x * 0.018, 7.7, { octaves: 3, seed: 13 }));
    g.lineTo(x, hz + 1 - hill);
  }
  g.lineTo(W + 10, hz + 2);
  g.closePath();
  g.fill();

  // far container quay across the basin, with stacked boxes
  const qy = H * 0.574;
  g.fillStyle = css([166, 162, 154]);
  g.fillRect(W * 0.555, qy, W * 0.47, H * 0.013);
  g.fillStyle = css([120, 118, 112]);
  g.fillRect(W * 0.555, qy + H * 0.01, W * 0.47, H * 0.004);
  for (let x = W * 0.565, i = 0; x < W; x += 9, i++) {
    const stack = 1 + Math.floor(hash1d(i, 61) * 4);
    for (let j = 0; j < stack; j++) {
      g.fillStyle = css(PALETTE_BOX[Math.floor(hash2d(i, j, 67) * PALETTE_BOX.length)]);
      g.fillRect(x, qy - (j + 1) * 3.6, 8, 3.2);
    }
  }
  // gantry cranes
  const craneXs = [0.62, 0.695, 0.77, 0.845];
  craneXs.forEach((cx, i) => {
    const x = W * cx;
    const top = H * 0.497;
    g.strokeStyle = css(i % 2 ? [178, 98, 82] : [162, 170, 178]);
    g.lineWidth = 2.2;
    g.beginPath();
    g.moveTo(x - 7, qy); g.lineTo(x - 7, top + 5);
    g.moveTo(x + 7, qy); g.lineTo(x + 7, top + 5);
    g.moveTo(x - 7, H * 0.52); g.lineTo(x + 7, H * 0.52);
    g.stroke();
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(x - 50, top); g.lineTo(x + 30, top);
    g.moveTo(x - 6, top); g.lineTo(x + 2, H * 0.466); g.lineTo(x + 12, top);
    g.stroke();
    g.lineWidth = 0.8;
    g.beginPath();
    g.moveTo(x + 2, H * 0.466); g.lineTo(x - 48, top);
    g.moveTo(x + 2, H * 0.466); g.lineTo(x + 29, top);
    g.stroke();
  });

  // breakwater with the lighthouse, and the opposite arm
  const bw = (x0, y0, x1, y1, t0, t1, bulge) => {
    g.beginPath();
    const n = 40;
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const x = lerp(x0, x1, u);
      const y = lerp(y0, y1, u) + Math.sin(u * Math.PI) * bulge;
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    for (let i = n; i >= 0; i--) {
      const u = i / n;
      const x = lerp(x0, x1, u);
      const y = lerp(y0, y1, u) + Math.sin(u * Math.PI) * bulge + lerp(t0, t1, u);
      g.lineTo(x, y);
    }
    g.closePath();
    g.fill();
  };
  g.fillStyle = css([152, 148, 140]);
  bw(-12, H * 0.612, W * 0.4, H * 0.549, 9, 3, H * 0.012);
  bw(W * 0.56, H * 0.583, W * 0.47, H * 0.553, 4, 2.2, H * 0.004);
  g.fillStyle = css([186, 182, 172]);
  bw(-12, H * 0.611, W * 0.4, H * 0.548, 1.6, 0.8, H * 0.012);
  // lighthouse
  const lx = W * 0.4;
  const ly = H * 0.548;
  g.fillStyle = css([228, 224, 216]);
  g.beginPath();
  g.moveTo(lx - 3.4, ly); g.lineTo(lx + 3.4, ly); g.lineTo(lx + 2.4, ly - 28); g.lineTo(lx - 2.4, ly - 28);
  g.closePath();
  g.fill();
  g.fillStyle = css([176, 62, 52]);
  g.fillRect(lx - 2.6, ly - 22, 5.2, 4);
  g.fillStyle = css([60, 58, 56]);
  g.fillRect(lx - 3, ly - 33, 6, 5);
  g.fillRect(lx - 1, ly - 35, 2, 2);
  g.fillStyle = css([90, 140, 100]);
  g.fillRect(W * 0.468, H * 0.553 - 9, 2.2, 9);

  // moored fishing boats along the near quay
  for (let i = 0; i < 16; i++) {
    const x = W * (0.03 + i * 0.031 + hash1d(i, 71) * 0.01);
    const y = H * (0.652 + hash1d(i, 73) * 0.004);
    const len = 22 + hash1d(i, 79) * 16;
    g.fillStyle = css(PALETTE_BOX[i % PALETTE_BOX.length]);
    g.beginPath();
    g.moveTo(x, y); g.lineTo(x + len, y); g.lineTo(x + len - 4, y + 5); g.lineTo(x + 3, y + 5);
    g.closePath();
    g.fill();
    g.fillStyle = css([226, 222, 212]);
    g.fillRect(x + len * 0.55, y - 5, len * 0.25, 5);
    g.strokeStyle = css([70, 70, 72]);
    g.lineWidth = 0.8;
    g.beginPath();
    g.moveTo(x + len * 0.35, y); g.lineTo(x + len * 0.35, y - 16 - hash1d(i, 83) * 8);
    g.stroke();
  }
  // seawall and waterfront road
  g.fillStyle = css([182, 174, 162]);
  g.fillRect(0, H * 0.66, W, H * 0.007);
  g.fillStyle = css([74, 76, 80]);
  g.fillRect(0, H * 0.667, W, H * 0.03);
  g.fillStyle = css([196, 192, 182]);
  for (let x = 0; x < W; x += 18) g.fillRect(x, H * 0.6805, 8, 1);

  // the town: far rows first, roofs seen from above
  for (const b of blocks) {
    const haze = (1 - b.k) * 0.5;
    const face = mix3(PALETTE_FACADE[b.tone], [176, 186, 198], haze);
    const roof = mix3(mix3(face, [210, 206, 198], 0.35), [176, 186, 198], haze);
    g.fillStyle = css(roof);
    g.fillRect(b.x, b.base - b.h - b.roof, b.w, b.roof);
    g.fillStyle = css(mix3(face, [0, 0, 0], lerp(0.12, 0.3, b.k)));
    g.fillRect(b.x, b.base - b.h, b.w, b.h);
    // shadow side and the dark street canyon at the foot of each block
    g.fillStyle = css(mix3(face, [0, 0, 0], 0.55));
    g.fillRect(b.x + b.w - 5 * b.s, b.base - b.h, 5 * b.s, b.h);
    const ao = g.createLinearGradient(0, b.base - b.h * 0.45, 0, b.base);
    ao.addColorStop(0, 'rgba(0, 0, 0, 0)');
    ao.addColorStop(1, `rgba(10, 12, 16, ${lerp(0.25, 0.6, b.k).toFixed(3)})`);
    g.fillStyle = ao;
    g.fillRect(b.x, b.base - b.h * 0.45, b.w, b.h * 0.45);
    if (hash2d(b.r, b.id, 89) > 0.7) {
      g.fillStyle = css(mix3(roof, [0, 0, 0], 0.25));
      g.fillRect(b.x + b.w * 0.2, b.base - b.h - b.roof - 4 * b.s, 5 * b.s, 4 * b.s);
    }
    const glass = mix3(face, [26, 34, 44], 0.68);
    g.fillStyle = css(glass);
    forEachWindow(b, (x, y, w, h) => g.fillRect(x, y, w, h));
  }
  // a street climbing from the bottom of frame to the waterfront
  g.fillStyle = css([62, 64, 68]);
  g.beginPath();
  g.moveTo(W * 0.17, H + 2); g.lineTo(W * 0.285, H + 2); g.lineTo(W * 0.392, H * 0.699); g.lineTo(W * 0.376, H * 0.699);
  g.closePath();
  g.fill();
  // haze on the far rows of the town
  const hg = g.createLinearGradient(0, H * 0.69, 0, H * 0.84);
  hg.addColorStop(0, css([178, 188, 200], 0.42));
  hg.addColorStop(1, css([178, 188, 200], 0));
  g.fillStyle = hg;
  g.fillRect(0, H * 0.69, W, H * 0.15);
}

/** Uneven surfaces: block-level and fine luminance jitter so the plate stops reading as flat vector fills. */
function mottle(layer, W, H) {
  const g = layer.getContext('2d');
  const img = g.getImageData(0, 0, W, H);
  const d = img.data;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (d[i + 3] === 0) continue;
      const k = 0.88 + 0.16 * fbm2d(x * 0.09, y * 0.14, { octaves: 2, seed: 811 }) + 0.06 * hash2d(x, y, 821);
      d[i] *= k;
      d[i + 1] *= k;
      d[i + 2] *= k;
    }
  }
  g.putImageData(img, 0, 0);
}

function tintedCopy(base, W, H, tint) {
  const layer = makeLayer(W, H);
  const g = layer.getContext('2d');
  g.drawImage(base, 0, 0);
  g.globalCompositeOperation = 'multiply';
  g.fillStyle = css(tint);
  g.fillRect(0, 0, W, H);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(base, 0, 0);
  return layer;
}

function paintNightLights(g, W, H, blocks, set) {
  const warm = [255, 196, 128];
  const cool = [214, 226, 255];
  const sodium = [255, 160, 80];
  for (const b of blocks) {
    if (b.s < 0.42) {
      const n = Math.floor(b.w / 3);
      for (let i = 0; i < n; i++) {
        if (hash2d(b.r * 977 + b.id, i, set === 'A' ? 101 : 103) < 0.28) {
          g.fillStyle = css(hash1d(i + b.id, 107) < 0.7 ? warm : cool, 0.75);
          g.fillRect(b.x + i * 3, b.base - b.h * (0.3 + 0.5 * hash1d(i, b.id)), 1.2, 1.2);
        }
      }
      continue;
    }
    forEachWindow(b, (x, y, w, h, row, col) => {
      const p = hash2d(b.r * 977 + b.id * 31 + row, col, set === 'A' ? 109 : 113);
      if (p < (set === 'A' ? 0.13 : 0.15)) {
        const pick = hash2d(b.id + row, col + b.r, 127);
        g.fillStyle = css(pick < 0.62 ? warm : pick < 0.88 ? cool : sodium, 0.9);
        g.fillRect(x, y, w, h);
      }
    });
  }
  if (set !== 'A') return;
  // seawall lamps
  for (let x = 6; x < W; x += 26) {
    const y = H * 0.662;
    const rg = g.createRadialGradient(x, y, 0, x, y, 9);
    rg.addColorStop(0, css([255, 200, 130], 0.9));
    rg.addColorStop(0.3, css(sodium, 0.45));
    rg.addColorStop(1, css(sodium, 0));
    g.fillStyle = rg;
    g.fillRect(x - 9, y - 9, 18, 18);
  }
  // lamps up the climbing street
  for (let i = 0; i < 12; i++) {
    const u = i / 11;
    const x = lerp(W * 0.165, W * 0.374, Math.pow(u, 0.85));
    const y = lerp(H * 1.0, H * 0.702, Math.pow(u, 0.85));
    const r = lerp(14, 4, u);
    const rg = g.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, css([255, 196, 120], 0.95));
    rg.addColorStop(0.35, css(sodium, 0.5));
    rg.addColorStop(1, css(sodium, 0));
    g.fillStyle = rg;
    g.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  // floodlights over the container quay, with their streaks in the basin
  for (let i = 0; i < 9; i++) {
    const x = W * (0.575 + i * 0.05);
    const y = H * 0.546;
    g.fillStyle = css(cool, 0.95);
    g.fillRect(x - 1, y - 1, 2.4, 2.4);
    const sg = g.createLinearGradient(0, H * 0.588, 0, H * 0.648);
    sg.addColorStop(0, css(cool, 0.32));
    sg.addColorStop(1, css(cool, 0));
    g.fillStyle = sg;
    g.fillRect(x - 1.5, H * 0.588, 3.5, H * 0.06);
  }
  // red obstruction lights on the cranes
  for (const cx of [0.62, 0.695, 0.77, 0.845]) {
    g.fillStyle = css([255, 70, 50], 0.95);
    g.fillRect(W * cx + 1, H * 0.466 - 1, 2, 2);
    g.fillRect(W * cx - 50, H * 0.497 - 1, 2, 2);
  }
  // villages on the far islands
  for (let i = 0; i < 40; i++) {
    const x = i < 20 ? W * (0.03 + hash1d(i, 131) * 0.2) : W * (0.76 + hash1d(i, 137) * 0.23);
    const y = H * (HORIZON - 0.004 - hash1d(i, 139) * 0.012);
    g.fillStyle = css(hash1d(i, 149) < 0.7 ? warm : cool, 0.7);
    g.fillRect(x, y, 1.2, 1.2);
  }
}

function buildCloudSprites() {
  const tints = {
    day: { top: [252, 251, 248], under: [128, 136, 150], a: 0.95 },
    gold: { top: [255, 214, 178], under: [132, 98, 112], a: 0.95 },
    night: { top: [58, 62, 78], under: [126, 84, 60], a: 0.88 },
  };
  const out = { day: [], gold: [], night: [] };
  const SW = 420;
  const SH = 170;
  for (let v = 0; v < 6; v++) {
    // cumulus body: bumpy top edge, flat base, fractal texture inside
    const dens = new Float32Array(SW * SH);
    const lit = new Float32Array(SW * SH);
    const base = SH * 0.82;
    for (let x = 0; x < SW; x++) {
      const u = (x - SW * 0.5) / (SW * 0.47);
      const dome = Math.max(0, 1 - u * u);
      const bump = 0.6 + 0.8 * fbm2d(x * 0.018, v * 3.7, { octaves: 3, seed: 900 + v });
      const top = base - SH * 0.7 * Math.pow(dome, 0.8) * bump;
      for (let y = 0; y < SH; y++) {
        const i = y * SW + x;
        const inside = (y - top) / Math.max(1, base - top);
        const n = fbm2d(x * 0.03, y * 0.04, { octaves: 5, seed: 700 + v * 13 });
        const edge = inside + (n - 0.5) * 0.8;
        dens[i] = smoothstep(-0.02, 0.22, edge) * (1 - smoothstep(0.88, 1.02, inside + (n - 0.5) * 0.12)) * smoothstep(0.02, 0.2, dome);
        lit[i] = clamp(1.05 - inside * 0.95 + (n - 0.5) * 1.1, 0, 1);
      }
    }
    for (const [name, tint] of Object.entries(tints)) {
      const layer = makeLayer(SW, SH);
      const g = layer.getContext('2d');
      const img = g.createImageData(SW, SH);
      for (let i = 0; i < SW * SH; i++) {
        const c = mix3(tint.under, tint.top, lit[i]);
        img.data[i * 4] = c[0];
        img.data[i * 4 + 1] = c[1];
        img.data[i * 4 + 2] = c[2];
        img.data[i * 4 + 3] = 255 * dens[i] * tint.a;
      }
      g.putImageData(img, 0, 0);
      out[name].push(layer);
    }
  }
  return { sprites: out, SW, SH };
}

function buildCloudField() {
  const field = [];
  for (let i = 0; i < 20; i++) {
    const y = 0.04 + 0.8 * hash1d(i, 173);
    field.push({
      sprite: i % 6,
      x0: hash1d(i, 179),
      y,
      scale: lerp(1.55, 0.32, y) * (0.75 + 0.5 * hash1d(i, 181)),
      speed: lerp(1.0, 0.3, y),
    });
  }
  return field.sort((p, q) => q.y - p.y);
}

function buildSeaTexture(W, H) {
  const top = H * HORIZON;
  const hgt = H * 0.22;
  const layer = makeLayer(W, hgt);
  const g = layer.getContext('2d');
  for (let i = 0; i < 2400; i++) {
    const v = Math.pow(hash1d(i, 191), 1.8);
    const y = v * hgt;
    const len = lerp(2, 26, v) * (0.5 + hash1d(i, 193));
    const x = hash1d(i, 197) * W;
    g.fillStyle = hash1d(i, 199) < 0.5 ? css([255, 255, 255], 0.2 + 0.25 * v) : css([0, 10, 20], 0.18 + 0.2 * v);
    g.fillRect(x, y, len, Math.max(0.6, v * 1.6));
  }
  return { layer, top };
}

function buildOrbitMap(W, H) {
  const MW = W * 2;
  const MH = H * 2;
  const layer = makeLayer(MW, MH);
  const g = layer.getContext('2d');
  const coast = (u) => 0.4 + 0.1 * Math.sin(u * 4.1 + 0.4) + 0.08 * (fbm2d(u * 3.3, 0.5, { octaves: 4, seed: 211 }) - 0.5);
  const onLand = (u, v) => {
    const bay = Math.hypot((u - 0.53) * 1.78, v - (coast(0.53) + 0.035));
    return v > coast(u) && bay > 0.055;
  };
  g.fillStyle = css([6, 9, 16]);
  g.fillRect(0, 0, MW, MH);
  g.fillStyle = css([17, 14, 13]);
  g.beginPath();
  g.moveTo(0, MH);
  for (let i = 0; i <= 200; i++) {
    const u = i / 200;
    g.lineTo(u * MW, coast(u) * MH);
  }
  g.lineTo(MW, MH);
  g.closePath();
  g.fill();
  g.fillStyle = css([6, 9, 16]);
  g.beginPath();
  g.ellipse(0.53 * MW, (coast(0.53) + 0.035) * MH, 0.055 * MH, 0.055 * MH, 0, 0, TAU);
  g.fill();
  // districts of sodium street grid
  const districts = [];
  for (let k = 0; k < 14; k++) {
    const u = 0.53 + (hash1d(k, 223) - 0.5) * (k < 5 ? 0.3 : 0.95);
    const v = coast(clamp(u, 0, 1)) + 0.05 + hash1d(k, 227) * (k < 5 ? 0.18 : 0.5);
    districts.push({ u, v, rot: hash1d(k, 229) * 0.9 - 0.45, rad: 0.07 + 0.11 * hash1d(k, 233), w: k < 5 ? 1 : 0.55 });
  }
  g.lineCap = 'round';
  for (const d of districts) {
    const step = 0.0085 + 0.004 * hash1d(Math.round(d.u * 100), 239);
    const c = Math.cos(d.rot);
    const s = Math.sin(d.rot);
    for (let dir = 0; dir < 2; dir++) {
      for (let a = -d.rad; a <= d.rad; a += step) {
        const major = hash1d(Math.round((a + 1) * 1000) + dir * 7, 241) < 0.12;
        for (let bb = -d.rad; bb < d.rad; bb += 0.008) {
          const lu = dir ? a : bb;
          const lv = dir ? bb : a;
          const u0 = d.u + lu * c - lv * s;
          const v0 = d.v + lu * s + lv * c;
          const u1 = d.u + (dir ? lu : lu + 0.008) * c - (dir ? lv + 0.008 : lv) * s;
          const v1 = d.v + (dir ? lu : lu + 0.008) * s + (dir ? lv + 0.008 : lv) * c;
          const dist = Math.hypot(lu, lv) / d.rad;
          if (dist > 1 || !onLand(u0, v0) || !onLand(u1, v1)) continue;
          const dens = Math.exp(-dist * dist * 2.2) * d.w;
          if (hash2d(Math.round(u0 * 5000), Math.round(v0 * 5000), 251) > dens + 0.15) continue;
          g.strokeStyle = major ? css([255, 196, 128], 0.85 * dens + 0.1) : css([238, 132, 56], 0.7 * dens + 0.08);
          g.lineWidth = major ? 2.6 : 1.3;
          g.beginPath();
          g.moveTo(u0 * MW, v0 * MH);
          g.lineTo(u1 * MW, v1 * MH);
          g.stroke();
        }
      }
    }
  }
  g.globalCompositeOperation = 'lighter';
  for (const d of districts) {
    const rg = g.createRadialGradient(d.u * MW, d.v * MH, 0, d.u * MW, d.v * MH, d.rad * MH * 1.4);
    rg.addColorStop(0, css([200, 100, 40], 0.22 * d.w));
    rg.addColorStop(1, css([200, 100, 40], 0));
    g.fillStyle = rg;
    g.fillRect(0, 0, MW, MH);
  }
  // port terminal lights, breakwater lines
  for (let i = 0; i < 70; i++) {
    const u = 0.555 + 0.12 * hash1d(i, 257);
    const v = coast(u) + 0.004 + 0.01 * hash1d(i, 263);
    g.fillStyle = css([200, 220, 255], 0.9);
    g.fillRect(u * MW, v * MH, 2.4, 2.4);
  }
  g.globalCompositeOperation = 'source-over';
  g.strokeStyle = css([90, 92, 98], 0.8);
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(0.47 * MW, (coast(0.47) + 0.004) * MH);
  g.quadraticCurveTo(0.5 * MW, (coast(0.5) - 0.03) * MH, 0.525 * MW, (coast(0.525) - 0.028) * MH);
  g.stroke();
  return { layer, coast };
}

function buildQuayGround(W, H) {
  const layer = makeLayer(W, H);
  const g = layer.getContext('2d');
  g.fillStyle = css([112, 110, 104]);
  g.fillRect(0, 0, W, H);
  for (let i = 0; i < 900; i++) {
    const x = hash1d(i, 271) * W;
    const y = hash1d(i, 277) * H;
    const r = 8 + hash1d(i, 281) * 46;
    const rg = g.createRadialGradient(x, y, 0, x, y, r);
    const dark = hash1d(i, 283) < 0.55;
    rg.addColorStop(0, dark ? css([60, 58, 54], 0.16) : css([170, 168, 160], 0.12));
    rg.addColorStop(1, css([0, 0, 0], 0));
    g.fillStyle = rg;
    g.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  // wet patches reflecting the sky
  for (let i = 0; i < 14; i++) {
    g.fillStyle = css([150, 160, 168], 0.35);
    g.beginPath();
    g.ellipse(hash1d(i, 293) * W, H * (0.25 + 0.7 * hash1d(i, 307)), 30 + 60 * hash1d(i, 311), 8 + 14 * hash1d(i, 313), 0.2, 0, TAU);
    g.fill();
  }
  // painted lanes and the quay edge with a boat hull
  g.fillStyle = css([196, 170, 82], 0.55);
  g.fillRect(0, H * 0.34, W, 4);
  g.fillRect(0, H * 0.78, W, 4);
  g.fillStyle = css([40, 70, 76]);
  g.fillRect(0, 0, W, H * 0.12);
  g.fillStyle = css([150, 60, 50]);
  g.fillRect(0, H * 0.105, W, H * 0.02);
  g.fillStyle = css([200, 196, 186]);
  g.fillRect(0, H * 0.125, W, H * 0.012);
  // stacks of fish crates
  for (let i = 0; i < 26; i++) {
    const x = hash1d(i, 317) * W;
    const y = H * (0.16 + 0.78 * hash1d(i, 331));
    const cols = 2 + Math.floor(hash1d(i, 337) * 3);
    const rows = 1 + Math.floor(hash1d(i, 347) * 3);
    const col = PALETTE_BOX[Math.floor(hash1d(i, 349) * PALETTE_BOX.length)];
    for (let a = 0; a < cols; a++) {
      for (let b = 0; b < rows; b++) {
        g.fillStyle = css(mix3(col, [255, 255, 255], 0.12));
        g.fillRect(x + a * 22, y + b * 15, 20, 13);
        g.fillStyle = css(mix3(col, [0, 0, 0], 0.35));
        g.fillRect(x + a * 22, y + b * 15 + 10, 20, 3);
      }
    }
  }
  return layer;
}

function buildAerialSea(W, H) {
  const layer = makeLayer(W, H);
  const g = layer.getContext('2d');
  const lg = g.createLinearGradient(0, 0, W, H);
  lg.addColorStop(0, css([30, 66, 80]));
  lg.addColorStop(1, css([22, 48, 64]));
  g.fillStyle = lg;
  g.fillRect(0, 0, W, H);
  for (let i = 0; i < 5000; i++) {
    const x = hash1d(i, 353) * W;
    const y = hash1d(i, 359) * H;
    const a = hash1d(i, 367) * Math.PI;
    const len = 3 + hash1d(i, 373) * 9;
    g.strokeStyle = hash1d(i, 379) < 0.5 ? css([170, 200, 210], 0.12) : css([0, 20, 30], 0.18);
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + Math.cos(a * 0.3) * len, y + Math.sin(a * 0.3) * len * 0.4);
    g.stroke();
  }
  // the breakwater head with armour blocks in one corner
  g.fillStyle = css([150, 146, 138]);
  g.beginPath();
  g.moveTo(W, H * 0.62); g.lineTo(W * 0.78, H); g.lineTo(W, H);
  g.closePath();
  g.fill();
  for (let i = 0; i < 160; i++) {
    const u = hash1d(i, 383);
    const x = lerp(W, W * 0.78, u) - hash1d(i, 389) * 26;
    const y = lerp(H * 0.62, H, u) + hash1d(i, 397) * 10;
    g.fillStyle = css(mix3([170, 166, 158], [60, 60, 58], hash1d(i, 401) * 0.6));
    g.fillRect(x, y, 6, 6);
  }
  return layer;
}

function platesFor(cache, W, H) {
  const key = `${W}x${H}`;
  if (cache.has(key)) return cache.get(key);
  const blocks = buildTownBlocks(W, H);
  const landBase = makeLayer(W, H);
  paintLandBase(landBase.getContext('2d'), W, H, blocks);
  mottle(landBase, W, H);
  const lightsA = makeLayer(W, H);
  paintNightLights(lightsA.getContext('2d'), W, H, blocks, 'A');
  const lightsB = makeLayer(W, H);
  paintNightLights(lightsB.getContext('2d'), W, H, blocks, 'B');
  const plates = {
    W,
    H,
    landDay: tintedCopy(landBase, W, H, [226, 222, 216]),
    landGold: tintedCopy(landBase, W, H, [238, 178, 138]),
    landNight: tintedCopy(landBase, W, H, [30, 34, 48]),
    lightsA,
    lightsB,
    clouds: buildCloudSprites(),
    cloudField: buildCloudField(),
    sea: buildSeaTexture(W, H),
    lazy: new Map(),
  };
  plates.get = (name) => {
    if (!plates.lazy.has(name)) {
      if (name === 'orbit') plates.lazy.set(name, buildOrbitMap(W, H));
      if (name === 'quay') plates.lazy.set(name, buildQuayGround(W, H));
      if (name === 'aerial') plates.lazy.set(name, buildAerialSea(W, H));
    }
    return plates.lazy.get(name);
  };
  cache.set(key, plates);
  return plates;
}

// ---------------------------------------------------------------- moving things (frame-blended over the shutter window)

function polyRoute(pts, W, H) {
  const P = pts.map(([x, y]) => [x * W, y * H]);
  const cum = [0];
  for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  const total = cum[cum.length - 1];
  return (u) => {
    const d = clamp(u, 0, 1) * total;
    let i = 1;
    while (i < cum.length - 1 && cum[i] < d) i++;
    const t = (d - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]);
    return [lerp(P[i - 1][0], P[i][0], t), lerp(P[i - 1][1], P[i][1], t)];
  };
}

const BOAT_ROUTES = [
  { pts: [[0.29, 0.646], [0.36, 0.612], [0.43, 0.566], [0.455, 0.549], [0.5, 0.515], [0.6, 0.484], [0.8, 0.468], [1.06, 0.462]], dur: 0.55, gap: 0.045, seed: 3 },
  { pts: [[1.06, 0.47], [0.76, 0.478], [0.56, 0.5], [0.468, 0.532], [0.452, 0.556], [0.52, 0.588], [0.6, 0.604]], dur: 0.5, gap: 0.07, seed: 5 },
  { pts: [[0.05, 0.636], [0.25, 0.628], [0.44, 0.612], [0.58, 0.598]], dur: 0.3, gap: 0.09, seed: 7 },
  { pts: [[-0.06, 0.467], [0.4, 0.468], [1.06, 0.464]], dur: 1.6, gap: 0.12, seed: 9 },
];

function depthScale(y, H) {
  return clamp(lerp(0.3, 1.0, (y / H - HORIZON) / (0.66 - HORIZON)), 0.25, 1.1);
}

function drawBoats(g, W, H, view, night, detail) {
  const win = view.window;
  for (const rt of BOAT_ROUTES) {
    const at = polyRoute(rt.pts, W, H);
    const h = view.hour + rt.seed * 0.37;
    const first = Math.floor((h - rt.dur - Math.abs(win)) / rt.gap) - 1;
    const last = Math.floor(h / rt.gap) + 1;
    for (let i = first; i <= last; i++) {
      const dep = i * rt.gap + hash1d(i, rt.seed * 101) * rt.gap * 0.6;
      const u = (h - dep) / rt.dur;
      if (u < -0.02 || u > 1.02 + Math.abs(win) / rt.dur) continue;
      const [x, y] = at(u);
      const s = depthScale(y, H);
      if (night > 0.05) {
        const steps = detail > 0.6 ? 12 : 6;
        g.globalCompositeOperation = 'lighter';
        const lights = [[0, -6, [255, 244, 224]], [-1.6, -2, [255, 70, 52]], [1.6, -2, [90, 255, 150]]];
        for (const [ox, oy, col] of lights) {
          g.strokeStyle = css(col, 0.8 * night);
          g.lineWidth = Math.max(0.9, 1.5 * s);
          g.beginPath();
          for (let k = 0; k < steps; k++) {
            const uu = (h - win * (k / (steps - 1)) - dep) / rt.dur;
            const [px, py] = at(uu);
            if (k === 0) g.moveTo(px + ox * s, py + oy * s); else g.lineTo(px + ox * s, py + oy * s);
          }
          g.stroke();
        }
        g.fillStyle = css([255, 240, 220], 0.25 * night);
        g.fillRect(x - 0.6, y, 1.2, 10 * s);
        g.globalCompositeOperation = 'source-over';
      }
      if (night < 0.95) {
        const a = 1 - night;
        // wake: a pale line trailing well behind the hull (the water keeps it)
        g.strokeStyle = css([236, 240, 240], 0.55 * a);
        g.lineWidth = Math.max(0.7, 1.4 * s);
        g.beginPath();
        for (let k = 0; k <= 8; k++) {
          const [px, py] = at(u - (0.06 + Math.abs(win) / rt.dur) * (k / 8));
          if (k === 0) g.moveTo(px, py); else g.lineTo(px, py);
        }
        g.stroke();
        const K = detail > 0.6 ? 4 : 2;
        for (let k = 0; k < K; k++) {
          const [px, py] = at((h - win * (k / Math.max(1, K - 1)) - dep) / rt.dur);
          g.fillStyle = css([34, 38, 44], (a * 0.9) / K * 1.6);
          g.fillRect(px - 5 * s, py - 2 * s, 10 * s, 2.6 * s);
          g.fillStyle = css([232, 230, 224], (a * 0.9) / K * 1.6);
          g.fillRect(px - 1 * s, py - 4.5 * s, 4 * s, 2.5 * s);
        }
      }
    }
  }
}

function drawRoadTraffic(g, W, H, view, night, detail) {
  const win = Math.abs(view.window);
  const lanes = [
    { y0: H * 0.6735, y1: H * 0.6735, x0: W * 1.04, x1: -W * 0.04, col: [255, 238, 206], seed: 11 },
    { y0: H * 0.687, y1: H * 0.687, x0: -W * 0.04, x1: W * 1.04, col: [255, 46, 34], seed: 13 },
    { y0: H * 1.0, y1: H * 0.702, x0: W * 0.215, x1: W * 0.381, col: [255, 236, 200], seed: 17, climb: true },
    { y0: H * 0.702, y1: H * 1.0, x0: W * 0.387, x1: W * 0.252, col: [255, 50, 36], seed: 19, climb: true },
  ];
  const T = 0.018;
  const gap = detail > 0.6 ? 0.0011 : 0.0024;
  for (const L of lanes) {
    const pos = (u) => [lerp(L.x0, L.x1, clamp(u, 0, 1)), lerp(L.y0, L.y1, clamp(u, 0, 1))];
    const h = view.hour;
    const first = Math.floor((h - T - win) / gap) - 1;
    const last = Math.floor(h / gap) + 1;
    if (night > 0.05) {
      g.globalCompositeOperation = 'lighter';
      for (let i = first; i <= last; i++) {
        const dep = i * gap + hash1d(i, L.seed) * gap * 0.8;
        // traffic thins out deep in the night
        if (hash1d(i, L.seed + 3) > 0.25 + 0.75 * clamp(Math.abs(wrap(h, 24) - 3.5) / 4, 0, 1)) continue;
        const ua = (h - dep) / T;
        const ub = (h - win - dep) / T;
        if (ua < 0 || ub > 1) continue;
        const [xa, ya] = pos(ua);
        const [xb, yb] = pos(ub);
        const s = L.climb ? lerp(1.4, 0.45, clamp(ua, 0, 1)) : 1;
        g.strokeStyle = css(L.col, 0.42 * night);
        g.lineWidth = 1.3 * s;
        g.beginPath();
        g.moveTo(xa, ya);
        g.lineTo(xb, yb);
        g.stroke();
      }
      g.globalCompositeOperation = 'source-over';
    }
    if (night < 0.9) {
      for (let i = first; i <= last; i++) {
        const dep = i * gap + hash1d(i, L.seed) * gap * 0.8;
        const ua = (h - dep) / T;
        if (ua < 0 || ua > 1 || hash1d(i, L.seed + 5) < 0.4) continue;
        const [x, y] = pos(ua);
        const [xb] = pos((h - win - dep) / T);
        const s = L.climb ? lerp(1.4, 0.45, ua) : 1;
        g.fillStyle = css(PALETTE_FACADE[i % PALETTE_FACADE.length], 0.55 * (1 - night));
        g.fillRect(Math.min(x, xb), y - 2 * s, Math.abs(x - xb) + 5 * s, 3 * s);
      }
    }
  }
}

function drawCloudLayer(g, W, H, P, hour, win, cover, detail) {
  const day = daylightAt(hour);
  const gold = goldnessAt(hour);
  const { sprites, SW, SH } = P.clouds;
  const wind = 0.42 * W;
  const span = W + SW * 1.6;
  for (const c of P.cloudField) {
    const sc = c.scale * (W / 1280);
    const sw = SW * sc;
    const sh = SH * sc;
    const y = H * HORIZON * c.y - sh * 0.55;
    const x = (h) => wrap(c.x0 * span + wind * c.speed * h, span) - sw;
    const disp = Math.abs(wind * c.speed * win);
    const K = clamp(Math.round(1 + disp / 6), 1, detail > 0.6 ? 9 : 4);
    const alphaEach = Math.min(1, 1.25 / K) * cover;
    for (let k = 0; k < K; k++) {
      const xx = x(hour - (win * k) / Math.max(1, K - 1));
      if (xx > W || xx + sw < 0) continue;
      g.globalAlpha = alphaEach * (1 - day) * 0.85;
      if (g.globalAlpha > 0.01) g.drawImage(sprites.night[c.sprite], xx, y, sw, sh);
      g.globalAlpha = alphaEach * day * (1 - gold);
      if (g.globalAlpha > 0.01) g.drawImage(sprites.day[c.sprite], xx, y, sw, sh);
      g.globalAlpha = alphaEach * gold * 0.9;
      if (g.globalAlpha > 0.01) g.drawImage(sprites.gold[c.sprite], xx, y, sw, sh);
    }
  }
  g.globalAlpha = 1;
}

// ---------------------------------------------------------------- shots

function drawClock(g, W, H, view, P, detail) {
  const hour = view.hour;
  const day = daylightAt(hour);
  const night = 1 - day;
  const gold = goldnessAt(hour);
  const L = lightOfDay(hour);
  const hz = H * HORIZON;

  const sky = g.createLinearGradient(0, 0, 0, hz);
  sky.addColorStop(0, css(L.zenith));
  sky.addColorStop(0.7, css(mix3(L.zenith, L.horizon, 0.55)));
  sky.addColorStop(1, css(L.horizon));
  g.fillStyle = sky;
  g.fillRect(0, 0, W, hz + 2);
  if (gold > 0.02) {
    const sx = wrap(hour, 24) < 12 ? W * 0.86 : W * 0.1;
    const rg = g.createRadialGradient(sx, hz, 0, sx, hz, W * 0.5);
    rg.addColorStop(0, css([255, 176, 110], 0.55 * gold));
    rg.addColorStop(1, css([255, 176, 110], 0));
    g.fillStyle = rg;
    g.fillRect(0, 0, W, hz + 2);
  }
  if (night > 0.3) {
    const n = detail > 0.6 ? 110 : 40;
    for (let i = 0; i < n; i++) {
      const a = (night - 0.3) / 0.7 * (0.3 + 0.7 * hash1d(i, 409)) * (0.7 + 0.3 * hash2d(i, Math.floor(hour * 300), 419));
      g.fillStyle = css([230, 236, 255], a);
      g.fillRect(hash1d(i, 421) * W, hash1d(i, 431) * hz * 0.82, 1.2, 1.2);
    }
  }
  drawCloudLayer(g, W, H, P, hour, view.window, lerp(0.75, 1.0, day), detail);
  if (night > 0.2) {
    const glow = g.createLinearGradient(0, hz * 0.55, 0, hz);
    glow.addColorStop(0, css([200, 110, 50], 0));
    glow.addColorStop(1, css([200, 110, 50], 0.28 * night));
    g.fillStyle = glow;
    g.fillRect(0, hz * 0.55, W, hz * 0.45 + 2);
  }

  // sea and harbour basin
  const sea = g.createLinearGradient(0, hz, 0, H * 0.67);
  sea.addColorStop(0, css(mix3(L.horizon, L.water, 0.45)));
  sea.addColorStop(1, css(mix3(L.water, [0, 0, 0], 0.25)));
  g.fillStyle = sea;
  g.fillRect(0, hz, W, H * 0.67 - hz);
  g.globalAlpha = lerp(0.12, 0.4, day);
  g.drawImage(P.sea.layer, 0, P.sea.top);
  g.globalAlpha = 1;
  if (day > 0.1) {
    const sx = W * (0.15 + 0.7 * clamp((wrap(hour, 24) - 6) / 12, 0, 1));
    const gl = g.createRadialGradient(sx, hz + 8, 0, sx, hz + 8, W * 0.22);
    gl.addColorStop(0, css([255, 250, 236], 0.35 * day));
    gl.addColorStop(1, css([255, 250, 236], 0));
    g.fillStyle = gl;
    g.fillRect(0, hz, W, H * 0.2);
  }
  drawBoats(g, W, H, view, night, detail);

  // land, blended between night, day and low-sun versions of the same plate
  g.drawImage(P.landNight, 0, 0);
  if (day > 0.01) {
    g.globalAlpha = day;
    g.drawImage(P.landDay, 0, 0);
  }
  if (gold > 0.01) {
    g.globalAlpha = gold * 0.85;
    g.drawImage(P.landGold, 0, 0);
  }
  g.globalAlpha = 1;
  if (night > 0.02) {
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = Math.pow(night, 0.8);
    g.drawImage(P.lightsA, 0, 0);
    g.globalAlpha = night * eveningWindows(hour);
    if (g.globalAlpha > 0.01) g.drawImage(P.lightsB, 0, 0);
    g.globalAlpha = 1;
    // the lighthouse: a turning beam smears into a soft fan in a time-lapse
    const lx = W * 0.4;
    const ly = H * 0.548 - 31;
    const rg = g.createRadialGradient(lx, ly, 0, lx, ly, 70);
    rg.addColorStop(0, css([255, 236, 200], 0.85 * night));
    rg.addColorStop(0.08, css([255, 220, 170], 0.35 * night));
    rg.addColorStop(1, css([255, 220, 170], 0));
    g.fillStyle = rg;
    g.save();
    g.translate(lx, ly);
    g.scale(2.4, 0.5);
    g.translate(-lx, -ly);
    g.fillRect(lx - 70, ly - 70, 140, 140);
    g.restore();
    g.globalCompositeOperation = 'source-over';
  }
  drawRoadTraffic(g, W, H, view, night, detail);
}

function drawOrbit(g, W, H, view, P) {
  const map = P.get('orbit');
  const MW = W * 2;
  const MH = H * 2;
  const p = Math.max(1, view.push);
  const sw = MW / p;
  const sh = MH / p;
  const fx = 0.53 * MW;
  const fy = (map.coast(0.53) + 0.02) * MH;
  const sx = clamp(fx - sw / 2, 0, MW - sw);
  const sy = clamp(fy - sh / 2, 0, MH - sh);
  g.drawImage(map.layer, sx, sy, sw, sh, 0, 0, W, H);
  // ships on the night sea, a short streak each
  const toScreen = (u, v) => [((u * MW) - sx) / sw * W, ((v * MH) - sy) / sh * H];
  g.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 16; i++) {
    const ang = hash1d(i, 443) * TAU;
    const spd = 0.02 + 0.04 * hash1d(i, 449);
    const u0 = hash1d(i, 457);
    const v0 = 0.05 + 0.28 * hash1d(i, 461);
    const at = (h) => [wrap(u0 + Math.cos(ang) * spd * h, 1), v0 + Math.sin(ang) * spd * h * 0.3];
    const [ua, va] = at(view.hour);
    const [ub, vb] = at(view.hour - view.window * 6);
    if (va > map.coast(ua) - 0.01) continue;
    const [xa, ya] = toScreen(ua, va);
    const [xb, yb] = toScreen(ub, vb);
    g.strokeStyle = css([230, 236, 255], 0.85);
    g.lineWidth = 1.2 * p;
    g.beginPath();
    g.moveTo(xa, ya);
    g.lineTo(xb, yb);
    g.stroke();
  }
  // the lighthouse blinking at the harbour mouth
  const [lx, ly] = toScreen(0.525, map.coast(0.525) - 0.028);
  const blink = hash1d(Math.floor(view.hour * 400), 467) > 0.5 ? 1 : 0.35;
  const rg = g.createRadialGradient(lx, ly, 0, lx, ly, 10 * p);
  rg.addColorStop(0, css([255, 240, 210], 0.9 * blink));
  rg.addColorStop(1, css([255, 240, 210], 0));
  g.fillStyle = rg;
  g.fillRect(lx - 10 * p, ly - 10 * p, 20 * p, 20 * p);
  g.globalCompositeOperation = 'source-over';
}

function drawSunrise(g, W, H, view) {
  const hz = H * 0.64;
  const u = clamp((view.hour - 6.7) / 0.35, 0, 1.2);
  const sky = g.createLinearGradient(0, 0, 0, hz);
  sky.addColorStop(0, css([46, 58, 92]));
  sky.addColorStop(0.55, css([150, 110, 118]));
  sky.addColorStop(1, css([240, 160, 104]));
  g.fillStyle = sky;
  g.fillRect(0, 0, W, hz);
  const R = H * 0.11;
  const cx = W * 0.5;
  const cy = hz + R * 0.25 - R * 1.05 * u;
  const halo = g.createRadialGradient(cx, cy, R * 0.8, cx, cy, R * 4.5);
  halo.addColorStop(0, css([255, 200, 140], 0.6));
  halo.addColorStop(1, css([255, 200, 140], 0));
  g.fillStyle = halo;
  g.fillRect(0, 0, W, hz);
  g.save();
  g.beginPath();
  g.rect(0, 0, W, hz);
  g.clip();
  const disc = g.createRadialGradient(cx, cy, 0, cx, cy, R);
  disc.addColorStop(0, css([255, 244, 214]));
  disc.addColorStop(0.8, css([255, 214, 150]));
  disc.addColorStop(1, css([250, 170, 100]));
  g.fillStyle = disc;
  g.beginPath();
  g.ellipse(cx, cy, R, R * 0.94, 0, 0, TAU);
  g.fill();
  g.restore();
  // headland and a fishing boat crossing in front of the sun
  g.fillStyle = css([36, 30, 40]);
  g.beginPath();
  g.moveTo(W * 0.72, hz);
  g.quadraticCurveTo(W * 0.86, hz - H * 0.07, W + 4, hz - H * 0.05);
  g.lineTo(W + 4, hz);
  g.closePath();
  g.fill();
  const bx = W * lerp(0.36, 0.5, u);
  g.fillRect(bx - 22, hz - 7, 44, 7);
  g.fillRect(bx - 4, hz - 15, 12, 8);
  g.fillRect(bx + 10, hz - 30, 1.5, 23);
  // sea with the glitter road under the sun
  const sea = g.createLinearGradient(0, hz, 0, H);
  sea.addColorStop(0, css([92, 80, 96]));
  sea.addColorStop(1, css([30, 34, 50]));
  g.fillStyle = sea;
  g.fillRect(0, hz, W, H - hz);
  g.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 520; i++) {
    const v = hash1d(i, 479);
    const y = hz + 2 + Math.pow(v, 1.6) * (H - hz);
    const spread = lerp(0.03, 0.2, Math.pow(v, 1.2)) * W;
    const x = cx + (hash2d(i, Math.floor(view.srcSec * 3), 487) - 0.5) * 2 * spread;
    const a = (0.25 + 0.5 * hash2d(i, Math.floor(view.hour * 4000), 491)) * (1 - 0.6 * v);
    g.fillStyle = css([255, 190, 120], a);
    g.fillRect(x, y, lerp(4, 22, v), lerp(0.8, 2.2, v));
  }
  g.globalCompositeOperation = 'source-over';
}

function drawLens(g, W, H, view) {
  const sky = g.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, css([142, 166, 192]));
  sky.addColorStop(1, css([214, 208, 196]));
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H);
  const cx = W * 0.5;
  const cy = H * 0.64 + H * 0.11 * 0.25 - H * 0.11 * 1.05; // where the sun disc ended
  const R = H * 0.11 * 1.6;
  const lamp = g.createRadialGradient(cx, cy, 0, cx, cy, R * 2.4);
  lamp.addColorStop(0, css([255, 236, 196], 0.55));
  lamp.addColorStop(1, css([255, 236, 196], 0));
  g.fillStyle = lamp;
  g.fillRect(0, 0, W, H);
  // Fresnel rings
  for (let i = 14; i >= 1; i--) {
    const r = (R * i) / 14;
    const lit = 0.55 + 0.45 * Math.cos(i * 1.7);
    g.fillStyle = css(mix3([120, 140, 150], [250, 246, 232], lit * (1 - i / 22)));
    g.beginPath();
    g.arc(cx, cy, r, 0, TAU);
    g.fill();
    g.strokeStyle = css([255, 255, 255], 0.35);
    g.lineWidth = 1;
    g.stroke();
  }
  // the turning bull's-eye flare, smeared across the shutter
  const ang = view.hour * 900;
  const sweep = clamp(Math.abs(view.window) * 900, 0.05, 2.6);
  g.globalCompositeOperation = 'lighter';
  for (let k = 0; k < 6; k++) {
    const a = ang - (sweep * k) / 5;
    g.strokeStyle = css([255, 246, 220], 0.16);
    g.lineWidth = R * 0.22;
    g.beginPath();
    g.arc(cx, cy, R * 0.62, a, a + 0.5);
    g.stroke();
  }
  g.globalCompositeOperation = 'source-over';
  // brass rim and the lantern room's glazing bars
  g.strokeStyle = css([120, 92, 52]);
  g.lineWidth = 10;
  g.beginPath();
  g.arc(cx, cy, R + 5, 0, TAU);
  g.stroke();
  g.strokeStyle = css([34, 36, 40]);
  for (let i = 0; i < 7; i++) {
    const x = W * (i / 6) - W * 0.1;
    g.lineWidth = 9;
    g.beginPath();
    g.moveTo(x, -10);
    g.lineTo(x + W * 0.16, H + 10);
    g.stroke();
  }
  g.fillStyle = css([28, 30, 34]);
  g.fillRect(0, H * 0.9, W, H * 0.1);
  g.fillRect(0, H * 0.89, W, 3);
}

/** People on a fixed-camera quay: drawn as ghosts, and joined frame to frame by the nearest-neighbour tracker. */
function crowdAt(srcSec, W, H, n) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const enter = hash1d(i, 503) * 90 - 70;
    const dir = hash1d(i, 509) < 0.5 ? 1 : -1;
    const y0 = H * (0.18 + 0.78 * hash1d(i, 521));
    const speed = W * (0.012 + 0.012 * hash1d(i, 523));
    const t = srcSec - enter;
    const x = dir > 0 ? -20 + speed * t : W + 20 - speed * t;
    const y = y0 + Math.sin(t * 0.09 + i) * H * 0.03 + (hash1d(i, 541) - 0.5) * t * H * 0.004;
    if (x < -30 || x > W + 30) continue;
    pts.push([x, y, i]);
  }
  return pts;
}

function drawTracks(g, W, H, view, P, sodium, detail) {
  g.drawImage(P.get('quay'), 0, 0);
  const n = detail > 0.6 ? 110 : 60;
  const clock = view.srcSec * 12; // twelve quay-seconds per film second
  const stepSec = 0.5;
  // ghosts of the walkers (frame blended)
  for (const [x, y] of crowdAt(clock, W, H, n)) {
    g.fillStyle = css([0, 0, 0], 0.22);
    g.beginPath();
    g.ellipse(x + 4, y + 3, 7, 3, 0, 0, TAU);
    g.fill();
    g.fillStyle = css([34, 34, 38], 0.75);
    g.beginPath();
    g.ellipse(x, y - 4, 4.2, 6, 0, 0, TAU);
    g.fill();
    g.fillStyle = css([60, 50, 44], 0.85);
    g.beginPath();
    g.arc(x, y - 10.5, 2.4, 0, TAU);
    g.fill();
  }
  // darken and desaturate the plate as the tracks take over
  const k = smoothstep(-0.1, 0.35, view.u);
  g.fillStyle = css([40, 40, 44], lerp(0.22, 0.58, k));
  g.fillRect(0, 0, W, H);
  // tracker: each node joins its nearest neighbour of the previous sample; lines fade back in time
  const back = 24;
  let prev = crowdAt(clock - back * stepSec, W, H, n);
  g.lineWidth = 1.3;
  for (let s = back - 1; s >= 0; s--) {
    const cur = crowdAt(clock - s * stepSec, W, H, n);
    const a = Math.pow(0.9, s) * lerp(0.6, 1, k);
    g.strokeStyle = css(sodium, 0.85 * a);
    g.fillStyle = css(sodium, 0.95 * a);
    g.beginPath();
    for (const [x, y] of cur) {
      let best = null;
      let bd = 70 * 70;
      for (const [px, py] of prev) {
        const d = (px - x) * (px - x) + (py - y) * (py - y);
        if (d < bd) { bd = d; best = [px, py]; }
      }
      if (best) { g.moveTo(best[0], best[1] - 4); g.lineTo(x, y - 4); }
    }
    g.stroke();
    if (s % 2 === 0) for (const [x, y] of cur) g.fillRect(x - 1.6, y - 5.6, 3.2, 3.2);
    prev = cur;
  }
}

function drawWakes(g, W, H, view, P, detail) {
  g.drawImage(P.get('aerial'), 0, 0);
  const t = view.srcSec + view.hour * 3600;
  const boats = detail > 0.6 ? 8 : 5;
  for (let i = 0; i < boats; i++) {
    const ang = -0.5 + hash1d(i, 557) * 1.0 + (i % 2 ? Math.PI : 0);
    const spd = W * (0.05 + 0.05 * hash1d(i, 563));
    const len = 18 + hash1d(i, 569) * 26;
    const span = W * 1.6;
    const along = wrap(hash1d(i, 571) * span + spd * t * 0.05, span) - W * 0.3;
    const cx = W * 0.5 + Math.cos(ang) * (along - W * 0.5) + Math.sin(ang) * H * (hash1d(i, 577) - 0.5) * 0.9;
    const cy = H * 0.5 + Math.sin(ang) * (along - W * 0.5) * 0.6 + Math.cos(ang) * H * (hash1d(i, 577) - 0.5) * 0.9;
    const dx = Math.cos(ang);
    const dy = Math.sin(ang) * 0.6;
    const nrm = Math.hypot(dx, dy);
    const ux = dx / nrm;
    const uy = dy / nrm;
    const blur = Math.abs(spd * 0.05 * view.window * 3600);
    // V-shaped wake, spreading and fading behind the hull
    for (let k = 1; k <= 30; k++) {
      const back = k * 9 + blur * 0.5;
      const spread = k * 2.2;
      const a = (1 - k / 31) * 0.5;
      g.strokeStyle = css([236, 244, 244], a);
      g.lineWidth = 1.4;
      g.beginPath();
      g.moveTo(cx - ux * back - uy * spread, cy - uy * back + ux * spread);
      g.lineTo(cx - ux * (back + 8) - uy * (spread + 2), cy - uy * (back + 8) + ux * (spread + 2));
      g.moveTo(cx - ux * back + uy * spread, cy - uy * back - ux * spread);
      g.lineTo(cx - ux * (back + 8) + uy * (spread + 2), cy - uy * (back + 8) - ux * (spread + 2));
      g.stroke();
    }
    g.strokeStyle = css([246, 250, 250], 0.7);
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(cx - ux * len * 0.5, cy - uy * len * 0.5);
    g.lineTo(cx - ux * (len * 0.5 + 60 + blur), cy - uy * (len * 0.5 + 60 + blur));
    g.stroke();
    const K = clamp(Math.round(1 + blur / 8), 1, 6);
    for (let k = 0; k < K; k++) {
      const off = (blur * k) / Math.max(1, K - 1);
      const hx = cx - ux * off;
      const hy = cy - uy * off;
      g.save();
      g.translate(hx, hy);
      g.rotate(Math.atan2(uy, ux));
      g.globalAlpha = 1 / K * 1.4;
      g.fillStyle = css(i % 3 === 0 ? [176, 64, 54] : i % 3 === 1 ? [232, 232, 226] : [60, 96, 140]);
      g.beginPath();
      g.moveTo(len * 0.5, 0);
      g.lineTo(len * 0.2, -len * 0.16);
      g.lineTo(-len * 0.5, -len * 0.16);
      g.lineTo(-len * 0.5, len * 0.16);
      g.lineTo(len * 0.2, len * 0.16);
      g.closePath();
      g.fill();
      g.fillStyle = css([244, 242, 236]);
      g.fillRect(-len * 0.2, -len * 0.09, len * 0.28, len * 0.18);
      g.restore();
    }
  }
  g.globalAlpha = 1;
}

function drawCrane(g, W, H, view, P, detail) {
  const sky = g.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, css([112, 142, 178]));
  sky.addColorStop(1, css([214, 206, 192]));
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H);
  drawCloudLayer(g, W, H * 1.6, P, view.hour * 4, view.window * 4, 0.9, detail);
  const steel = [150, 164, 176];
  const dark = [70, 80, 90];
  for (let c = 0; c < 2; c++) {
    const base = W * (0.28 + c * 0.5);
    const sc = c === 0 ? 1 : 0.7;
    const top = H * (0.18 + c * 0.1);
    g.fillStyle = css(mix3(steel, [0, 0, 0], c * 0.15));
    g.fillRect(base - 60 * sc, top, 16 * sc, H - top);
    g.fillRect(base + 44 * sc, top, 16 * sc, H - top);
    g.fillRect(base - 60 * sc, top + 40 * sc, 120 * sc, 12 * sc);
    g.fillRect(base - 60 * sc, top + 150 * sc, 120 * sc, 10 * sc);
    g.fillStyle = css(dark);
    g.fillRect(-20, top - 18 * sc, W + 40, 14 * sc);
    g.strokeStyle = css(dark);
    g.lineWidth = 2 * sc;
    g.beginPath();
    g.moveTo(base, top - 90 * sc);
    g.lineTo(base - 260 * sc, top - 18 * sc);
    g.moveTo(base, top - 90 * sc);
    g.lineTo(base + 260 * sc, top - 18 * sc);
    g.moveTo(base, top - 90 * sc);
    g.lineTo(base, top - 18 * sc);
    g.stroke();
    // trolley racing along the boom, container swinging under it (smeared)
    const run = (h) => 0.5 + 0.5 * Math.sin(h * 900 + c * 2);
    const K = clamp(Math.round(1 + Math.abs(view.window) * 900 * 40), 1, detail > 0.6 ? 8 : 4);
    for (let k = 0; k < K; k++) {
      const hh = view.hour - (view.window * k) / Math.max(1, K - 1);
      const tx = lerp(-W * 0.05, W * 1.0, run(hh));
      const drop = lerp(60, 260, 0.5 + 0.5 * Math.sin(hh * 1400 + c)) * sc;
      g.globalAlpha = Math.min(1, 1.4 / K);
      g.fillStyle = css(dark);
      g.fillRect(tx - 18 * sc, top - 6 * sc, 36 * sc, 10 * sc);
      g.strokeStyle = css([40, 44, 48]);
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(tx - 10 * sc, top + 4 * sc);
      g.lineTo(tx - 10 * sc, top + drop);
      g.moveTo(tx + 10 * sc, top + 4 * sc);
      g.lineTo(tx + 10 * sc, top + drop);
      g.stroke();
      g.fillStyle = css(PALETTE_BOX[(c * 3 + Math.floor(hh * 7)) % PALETTE_BOX.length]);
      g.fillRect(tx - 40 * sc, top + drop, 80 * sc, 32 * sc);
    }
    g.globalAlpha = 1;
  }
  // stacked boxes along the bottom
  for (let x = -10, i = 0; x < W; x += 74, i++) {
    const rows = 2 + Math.floor(hash1d(i, 587) * 3);
    for (let r = 0; r < rows; r++) {
      const col = PALETTE_BOX[Math.floor(hash2d(i, r, 593) * PALETTE_BOX.length)];
      const y = H - (r + 1) * 34;
      g.fillStyle = css(col);
      g.fillRect(x, y, 72, 33);
      g.fillStyle = css(mix3(col, [0, 0, 0], 0.3));
      for (let s = 4; s < 72; s += 6) g.fillRect(x + s, y + 3, 1.5, 27);
    }
  }
}

function drawFeatherBrake(g, W, H, view) {
  const bg = g.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, css([134, 150, 162]));
  bg.addColorStop(1, css([72, 90, 108]));
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  const tau = view.srcSec;
  // out-of-focus glitter of the sea behind
  for (let i = 0; i < 26; i++) {
    const r = 18 + 56 * hash1d(i, 601);
    const x = hash1d(i, 607) * W + tau * 8 * (hash1d(i, 613) - 0.5);
    const y = H * (0.45 + 0.55 * hash1d(i, 617));
    const rg = g.createRadialGradient(x, y, r * 0.7, x, y, r);
    rg.addColorStop(0, css([255, 246, 226], 0.22 + 0.14 * hash1d(i, 619)));
    rg.addColorStop(1, css([255, 250, 236], 0));
    g.fillStyle = rg;
    g.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  const Lf = H * 0.44;
  const cx = W * 0.56 + W * 0.07 * Math.sin(tau * 1.25);
  const cy = H * 0.2 + Lf * 0.5 + H * 0.06 * tau;
  const rot = -0.55 + 0.32 * Math.sin(tau * 1.25 + 0.7);
  g.save();
  g.translate(cx, cy);
  g.rotate(rot);
  g.translate(0, Lf * 0.5);
  const bend = 0.08;
  const spine = (t) => [bend * Lf * t * t, -Lf * t];
  const tangent = (t) => {
    const dx = 2 * bend * Lf * t;
    const dy = -Lf;
    const n = Math.hypot(dx, dy);
    return [dx / n, dy / n];
  };
  g.lineCap = 'round';
  const vane = (side, widthK, tone, seed) => {
    const N = 74;
    for (let j = 0; j < N; j++) {
      const t = 0.12 + (0.86 * j) / N;
      const [px, py] = spine(t);
      const [tx, ty] = tangent(t);
      const nx = -ty * side;
      const ny = tx * side;
      const w = Lf * widthK * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.8)), 0.75) * (1 - 0.2 * t);
      const gap = (side < 0 && Math.abs(t - 0.47) < 0.012) || (side > 0 && Math.abs(t - 0.66) < 0.01);
      const kink = gap ? 0.35 : 0;
      const dirx = nx * 0.8 + tx * (0.55 + kink);
      const diry = ny * 0.8 + ty * (0.55 + kink);
      const ex = px + dirx * w;
      const ey = py + diry * w;
      g.strokeStyle = css(tone, 0.78 + 0.2 * hash1d(j, seed));
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(px, py);
      g.quadraticCurveTo(px + nx * w * 0.6, py + ny * w * 0.6, ex, ey);
      g.stroke();
    }
  };
  vane(-1, 0.17, [250, 249, 245], 631);
  vane(1, 0.11, [222, 224, 226], 641);
  // downy base
  for (let j = 0; j < 40; j++) {
    const t = 0.03 + 0.12 * hash1d(j, 643);
    const [px, py] = spine(t);
    const a = hash1d(j, 647) * TAU;
    const r = Lf * (0.05 + 0.08 * hash1d(j, 653));
    g.strokeStyle = css([246, 244, 240], 0.35);
    g.beginPath();
    g.moveTo(px, py);
    g.quadraticCurveTo(px + Math.cos(a) * r, py + Math.sin(a) * r * 0.5, px + Math.cos(a + 0.8) * r, py + Math.sin(a + 0.8) * r);
    g.stroke();
  }
  // shaft
  g.strokeStyle = css([236, 232, 222]);
  g.lineWidth = 2.6;
  g.beginPath();
  for (let i = 0; i <= 30; i++) {
    const [x, y] = spine(i / 30);
    if (i === 0) g.moveTo(x, y + Lf * 0.04); else g.lineTo(x, y);
  }
  g.stroke();
  g.restore();
}

function cellRects(W, H, cols, rows, gutter) {
  const cw = (W - gutter * (cols - 1)) / cols;
  const ch = (H - gutter * (rows - 1)) / rows;
  const out = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out.push([c * (cw + gutter), r * (ch + gutter), cw, ch]);
  return out;
}

function drawMosaic(g, W, H, view, P, sodium) {
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, H);
  const gutter = Math.max(2, Math.round(H * 0.0056));
  for (const layer of view.layers) {
    const rects = layer.cols * layer.rows === 1 ? [[0, 0, W, H]] : cellRects(W, H, layer.cols, layer.rows, gutter);
    layer.cells.forEach((cell, i) => {
      if (!cell.lit) return;
      const [x, y, cw, ch] = rects[i];
      const sc = Math.max(cw / W, ch / H);
      g.save();
      g.beginPath();
      g.rect(x, y, cw, ch);
      g.clip();
      g.fillStyle = '#000';
      g.fillRect(x, y, cw, ch);
      g.translate(x + (cw - W * sc) / 2, y + (ch - H * sc) / 2);
      g.scale(sc, sc);
      drawView(g, W, H, { ...cell.view, push: 1 }, P, sodium, layer.cols >= 3 ? 0.4 : 0.7);
      g.restore();
    });
  }
}

function drawView(g, W, H, view, P, sodium, detail = 1) {
  switch (view.kind) {
    case 'clock': return drawClock(g, W, H, view, P, detail);
    case 'orbit': return drawOrbit(g, W, H, view, P);
    case 'sunrise': return drawSunrise(g, W, H, view);
    case 'lens': return drawLens(g, W, H, view);
    case 'tracks': return drawTracks(g, W, H, view, P, sodium, detail);
    case 'wakes': return drawWakes(g, W, H, view, P, detail);
    case 'crane': return drawCrane(g, W, H, view, P, detail);
    case 'brake': return drawFeatherBrake(g, W, H, view);
    case 'grid': return drawMosaic(g, W, H, view, P, sodium);
    default: return undefined;
  }
}

// ---------------------------------------------------------------- type: font subsets plus glyphs drawn in code

const R0 = 0.3;
const R1 = 0.22;
/** Wide geometric capitals drawn as strokes (cap height = 1, y down). Only the letters the film needs. */
export const WIDE_CAPS = Object.freeze({
  A: { w: 1.3, paths: [[['M', 0, 1], ['L', 0, R0], ['A', R0, R0, R0, 180, 270], ['L', 1.3 - R0, 0], ['A', 1.3 - R0, R0, R0, 270, 360], ['L', 1.3, 1]], [['M', 0, 0.6], ['L', 1.3, 0.6]]] },
  D: { w: 1.3, paths: [[['M', 0, 0], ['L', 1.3 - R0, 0], ['A', 1.3 - R0, R0, R0, 270, 360], ['L', 1.3, 1 - R0], ['A', 1.3 - R0, 1 - R0, R0, 0, 90], ['L', 0, 1], ['Z']]] },
  E: { w: 1.2, paths: [[['M', 1.2, 0], ['L', 0, 0], ['L', 0, 1], ['L', 1.2, 1]], [['M', 0, 0.5], ['L', 1.0, 0.5]]] },
  H: { w: 1.3, paths: [[['M', 0, 0], ['L', 0, 1]], [['M', 1.3, 0], ['L', 1.3, 1]], [['M', 0, 0.5], ['L', 1.3, 0.5]]] },
  I: { w: 0, paths: [[['M', 0, 0], ['L', 0, 1]]] },
  M: { w: 1.55, paths: [[['M', 0, 1], ['L', 0, 0], ['L', 0.775, 0.62], ['L', 1.55, 0], ['L', 1.55, 1]]] },
  N: { w: 1.3, paths: [[['M', 0, 1], ['L', 0, 0], ['L', 1.3, 1], ['L', 1.3, 0]]] },
  O: { w: 1.35, paths: [[['M', R0, 0], ['L', 1.35 - R0, 0], ['A', 1.35 - R0, R0, R0, 270, 360], ['L', 1.35, 1 - R0], ['A', 1.35 - R0, 1 - R0, R0, 0, 90], ['L', R0, 1], ['A', R0, 1 - R0, R0, 90, 180], ['L', 0, R0], ['A', R0, R0, R0, 180, 270], ['Z']]] },
  R: { w: 1.28, paths: [[['M', 0, 1], ['L', 0, 0], ['L', 1.28 - R1, 0], ['A', 1.28 - R1, R1, R1, 270, 360], ['L', 1.28, 0.55 - R1], ['A', 1.28 - R1, 0.55 - R1, R1, 0, 90], ['L', 0, 0.55]], [['M', 0.62, 0.55], ['L', 1.28, 1]]] },
  S: { w: 1.28, paths: [[['M', 1.28, 0], ['L', R1, 0], ['A', R1, R1, R1, 270, 180], ['L', 0, 0.5 - R1], ['A', R1, 0.5 - R1, R1, 180, 90], ['L', 1.28 - R1, 0.5], ['A', 1.28 - R1, 0.5 + R1, R1, 270, 360], ['L', 1.28, 1 - R1], ['A', 1.28 - R1, 1 - R1, R1, 0, 90], ['L', 0, 1]]] },
  T: { w: 1.25, paths: [[['M', 0, 0], ['L', 1.25, 0]], [['M', 0.625, 0], ['L', 0.625, 1]]] },
  U: { w: 1.3, paths: [[['M', 0, 0], ['L', 0, 1 - R0], ['A', R0, 1 - R0, R0, 180, 90], ['L', 1.3 - R0, 1], ['A', 1.3 - R0, 1 - R0, R0, 90, 0], ['L', 1.3, 0]]] },
  Y: { w: 1.3, paths: [[['M', 0, 0], ['L', 0.65, 0.52], ['L', 1.3, 0]], [['M', 0.65, 0.52], ['L', 0.65, 1]]] },
  '·': { w: 0.3, dot: [0.15, 0.5, 0.09] },
  ' ': { w: 0.55, paths: [] },
});

/** Two light-weight Han glyphs drawn as strokes in an em box (y down, baseline at 0.88). */
export const DRAWN_HAN = Object.freeze({
  一: [[[0.08, 0.5], [0.92, 0.5]]],
  日: [[[0.23, 0.12], [0.77, 0.12], [0.77, 0.86], [0.23, 0.86], [0.23, 0.12]], [[0.23, 0.49], [0.77, 0.49]]],
});

function drawWideCaps(g, text, x, baseline, capH, tracking, color, alpha) {
  if (alpha <= 0.01) return 0;
  g.save();
  g.globalAlpha = alpha;
  g.strokeStyle = color;
  g.fillStyle = color;
  g.lineWidth = Math.max(0.9, capH * 0.12);
  g.lineCap = 'butt';
  g.lineJoin = 'miter';
  let cx = x;
  const top = baseline - capH;
  for (const ch of text) {
    const gl = WIDE_CAPS[ch];
    if (!gl) throw new Error(`${CARD_ID}: no drawn capital for "${ch}"`);
    if (gl.dot) {
      g.beginPath();
      g.arc(cx + gl.dot[0] * capH, top + gl.dot[1] * capH, Math.max(0.9, gl.dot[2] * capH), 0, TAU);
      g.fill();
    }
    for (const path of gl.paths ?? []) {
      g.beginPath();
      for (const op of path) {
        if (op[0] === 'M') g.moveTo(cx + op[1] * capH, top + op[2] * capH);
        else if (op[0] === 'L') g.lineTo(cx + op[1] * capH, top + op[2] * capH);
        else if (op[0] === 'A') {
          const a0 = (op[4] * Math.PI) / 180;
          const a1 = (op[5] * Math.PI) / 180;
          g.arc(cx + op[1] * capH, top + op[2] * capH, op[3] * capH, a0, a1, a1 < a0);
        } else if (op[0] === 'Z') g.closePath();
      }
      g.stroke();
    }
    cx += (gl.w + tracking) * capH;
  }
  g.restore();
  return cx - x;
}

function drawHan(g, text, x, baseline, em, color, alpha) {
  g.save();
  g.globalAlpha = alpha;
  g.strokeStyle = color;
  g.lineWidth = Math.max(1, em * 0.065);
  g.lineCap = 'butt';
  g.lineJoin = 'miter';
  let cx = x;
  const top = baseline - em * 0.88;
  for (const ch of text) {
    const strokes = DRAWN_HAN[ch];
    if (!strokes) throw new Error(`${CARD_ID}: no drawn Han glyph for "${ch}"`);
    for (const s of strokes) {
      g.beginPath();
      s.forEach(([u, v], i) => (i ? g.lineTo(cx + u * em, top + v * em) : g.moveTo(cx + u * em, top + v * em)));
      g.stroke();
    }
    cx += em * 1.08;
  }
  g.restore();
  return cx - x;
}

function drawSpaced(g, text, x, baseline, font, tracking, color, alpha, stretch = 1) {
  g.save();
  g.globalAlpha = alpha;
  g.font = font;
  g.fillStyle = color;
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  let cx = x;
  for (const ch of text) {
    g.save();
    g.translate(cx, baseline);
    g.scale(stretch, 1);
    g.fillText(ch, 0, 0);
    g.restore();
    cx += (g.measureText(ch).width + tracking) * stretch;
  }
  g.restore();
  return cx - x;
}

function softShade(g, cx, cy, rx, ry, alpha) {
  g.save();
  g.translate(cx, cy);
  g.scale(rx, ry);
  const rg = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  rg.addColorStop(0, `rgba(0, 0, 0, ${alpha.toFixed(3)})`);
  rg.addColorStop(1, 'rgba(0, 0, 0, 0)');
  g.fillStyle = rg;
  g.fillRect(-1, -1, 2, 2);
  g.restore();
}

function drawDayRing(g, W, H, ring, sodium, white) {
  if (ring.alpha <= 0.01) return;
  const cx = W * 0.9;
  const cy = H * 0.878;
  const r = H * 0.036;
  const ang = (h) => -Math.PI / 2 + (h / 24) * TAU;
  g.save();
  g.globalAlpha = ring.alpha;
  g.strokeStyle = css(white, 0.75);
  g.lineWidth = 1;
  g.beginPath();
  g.arc(cx, cy, r, 0, TAU);
  g.stroke();
  for (let q = 0; q < 4; q++) {
    const a = ang(q * 6);
    g.beginPath();
    g.moveTo(cx + Math.cos(a) * (r - 3), cy + Math.sin(a) * (r - 3));
    g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    g.stroke();
  }
  g.font = `400 ${Math.round(H * 0.0135)}px "Barlow"`;
  g.fillStyle = css(white, 0.85);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const marks = SCREEN_TEXT.ringMarks.text.split(' ');
  const off = r + H * 0.017;
  g.fillText(marks[0], cx, cy - off);
  g.fillText(marks[1], cx + off + 2, cy);
  g.fillText(marks[2], cx, cy + off);
  g.fillText(marks[3], cx - off - 2, cy);
  g.strokeStyle = css(sodium, 0.95);
  g.lineWidth = 2;
  g.beginPath();
  g.arc(cx, cy, r - 1, ang(ring.hour - 3), ang(ring.hour));
  g.stroke();
  g.lineWidth = 1.4;
  g.beginPath();
  g.moveTo(cx, cy);
  g.lineTo(cx + Math.cos(ang(ring.hour)) * (r - 3), cy + Math.sin(ang(ring.hour)) * (r - 3));
  g.stroke();
  g.fillStyle = css(sodium);
  g.beginPath();
  g.arc(cx, cy, 1.6, 0, TAU);
  g.fill();
  g.restore();
}

function drawType(g, W, H, st, sodium, white) {
  const x0 = Math.round(W * 0.09);
  const whiteCss = css(white);
  const greyCss = css(mix3(white, [120, 116, 110], 0.35));
  if (st.title.alpha > 0.01) {
    const by = H * 0.66;
    softShade(g, x0 + W * 0.09, by - H * 0.03, W * 0.2, H * 0.12, 0.45 * st.title.alpha);
    drawSpaced(g, SCREEN_TEXT.titleBrush.text, x0, by, `400 ${Math.round(H * 0.1)}px "MaShanZheng"`, H * 0.012, whiteCss, st.title.alpha);
    drawWideCaps(g, SCREEN_TEXT.titleCaps.text, x0 + 2, by + H * 0.05, H * 0.0125, 0.62, greyCss, st.title.capsAlpha);
  }
  if (st.count.alpha > 0.01) {
    const by = H * 0.735;
    const a = st.count.alpha;
    softShade(g, x0 + W * 0.12, by - H * 0.0, W * 0.26, H * 0.17, 0.62 * a);
    const wNum = drawSpaced(g, st.count.shown, x0, by, `400 ${Math.round(H * 0.083)}px "Barlow"`, H * 0.006, whiteCss, a, 1.32);
    g.fillStyle = css(sodium, a);
    g.fillRect(x0, by + H * 0.018, wNum * st.count.rule, 2);
    const la = st.count.lineAlpha;
    const em = Math.round(H * 0.027);
    const hy = by + H * 0.065;
    const wHan = drawHan(g, SCREEN_TEXT.countHanDrawn.text, x0, hy, em, whiteCss, la);
    drawSpaced(g, SCREEN_TEXT.countHan.text, x0 + wHan, hy, `300 ${em}px "NotoSansSC"`, em * 0.08, whiteCss, la);
    drawWideCaps(g, SCREEN_TEXT.countCaps.text, x0 + 1, hy + H * 0.036, H * 0.0135, 0.62, css(white, 0.8), la);
  }
  if (st.endCard.alpha > 0.01) {
    const by = H * 0.69;
    const a = st.endCard.alpha;
    softShade(g, x0 + W * 0.1, by - H * 0.02, W * 0.22, H * 0.13, 0.5 * a);
    const wT = drawSpaced(g, SCREEN_TEXT.endBrush.text, x0, by, `400 ${Math.round(H * 0.09)}px "MaShanZheng"`, H * 0.01, whiteCss, a);
    g.fillStyle = css(sodium, a);
    g.fillRect(x0, by + H * 0.02, Math.max(wT, W * 0.16) * st.endCard.rule, 2);
    drawWideCaps(g, SCREEN_TEXT.endCaps.text, x0 + 1, by + H * 0.058, H * 0.0125, 0.62, greyCss, st.endCard.capsAlpha);
  }
}

// ---------------------------------------------------------------- release-print grade (pixel pass)

function buildToneCurve(warmth) {
  const k = 5.6;
  const pivot = 0.48;
  const sig = (x) => 1 / (1 + Math.exp(-k * (x - pivot)));
  const s0 = sig(0);
  const s1 = sig(1);
  const lo = 8 / 255;
  const hi = 247 / 255;
  const curve = new Float32Array(256);
  for (let v = 0; v < 256; v++) {
    const x = v / 255;
    const s = (sig(x) - s0) / (s1 - s0);
    curve[v] = lo + (hi - lo) * lerp(x, s, 0.68);
  }
  return { curve, rGain: 1 + 0.06 * warmth, bGain: 1 - 0.075 * warmth, shadowBlue: 0.012 * warmth };
}

export function matteBarPx(w, h, aspect) {
  const pictureH = Math.min(h, w / aspect);
  return Math.max(0, Math.round((h - pictureH) / 2));
}

function bloomMap(rgba, w, h, threshold) {
  const sw = Math.max(1, Math.ceil(w / 8));
  const sh = Math.max(1, Math.ceil(h / 8));
  let map = new Float32Array(sw * sh * 3);
  for (let by = 0; by < sh; by++) {
    for (let bx = 0; bx < sw; bx++) {
      let r = 0, gg = 0, b = 0, n = 0;
      for (let oy = 1; oy < 8; oy += 3) {
        const y = Math.min(h - 1, by * 8 + oy);
        for (let ox = 1; ox < 8; ox += 3) {
          const x = Math.min(w - 1, bx * 8 + ox);
          const i = (y * w + x) * 4;
          const l = (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
          const k = Math.max(0, l - threshold) / (1 - threshold);
          r += rgba[i] * k; gg += rgba[i + 1] * k; b += rgba[i + 2] * k; n++;
        }
      }
      const j = (by * sw + bx) * 3;
      map[j] = r / n; map[j + 1] = gg / n; map[j + 2] = b / n;
    }
  }
  // two separable box passes, radius 3 cells
  const rad = 3;
  for (let pass = 0; pass < 2; pass++) {
    const tmp = new Float32Array(map.length);
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        let r = 0, gg = 0, b = 0, n = 0;
        for (let d = -rad; d <= rad; d++) {
          const xx = clamp(x + d, 0, sw - 1);
          const j = (y * sw + xx) * 3;
          r += map[j]; gg += map[j + 1]; b += map[j + 2]; n++;
        }
        const j = (y * sw + x) * 3;
        tmp[j] = r / n; tmp[j + 1] = gg / n; tmp[j + 2] = b / n;
      }
    }
    const out = new Float32Array(map.length);
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        let r = 0, gg = 0, b = 0, n = 0;
        for (let d = -rad; d <= rad; d++) {
          const yy = clamp(y + d, 0, sh - 1);
          const j = (yy * sw + x) * 3;
          r += tmp[j]; gg += tmp[j + 1]; b += tmp[j + 2]; n++;
        }
        const j = (y * sw + x) * 3;
        out[j] = r / n; out[j + 1] = gg / n; out[j + 2] = b / n;
      }
    }
    map = out;
  }
  return { map, sw, sh };
}

// ---------------------------------------------------------------- card factory

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let lastState = null;
  let applied = false;
  const plateCache = new Map();

  function renderCanvas(g, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const sodium = parseHexColor(p.sodiumTone, [212, 123, 51]);
    const white = parseHexColor(p.printWhite, [235, 228, 216]);
    g.save();
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    if (!st.hardStop) {
      const P = platesFor(plateCache, W, H);
      g.save();
      g.translate(st.weave.dx, st.weave.dy);
      if (st.view.kind !== 'orbit' && st.view.push !== 1) {
        const fx = W * 0.45;
        const fy = H * 0.6;
        g.translate(fx, fy);
        g.scale(st.view.push, st.view.push);
        g.translate(-fx, -fy);
      }
      drawView(g, W, H, st.view, P, sodium, 1);
      g.restore();
      if (st.endCard.alpha > 0.01) {
        g.fillStyle = `rgba(0, 0, 0, ${(0.22 * st.endCard.alpha).toFixed(3)})`;
        g.fillRect(0, 0, W, H);
      }
      if (st.fadeIn < 1) {
        g.fillStyle = `rgba(0, 0, 0, ${(1 - st.fadeIn).toFixed(3)})`;
        g.fillRect(0, 0, W, H);
      }
      drawDayRing(g, W, H, st.ring, sodium, white);
      drawType(g, W, H, st, sodium, white);
    }
    g.restore();
  }

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    const out = new Uint8ClampedArray(rgba.length);
    const bar = matteBarPx(w, h, p.matteAspect);
    if (st.hardStop) {
      for (let i = 3; i < out.length; i += 4) out[i] = rgba[i];
      return out;
    }
    const tone = buildToneCurve(p.printWarmth);
    const bloomK = lerp(0.07, p.bloomNight, st.nightness);
    const bl = bloomMap(rgba, w, h, 0.66);
    const grainAmp = p.grain * 255 * 3.2;
    const sat = 0.84;
    const fseed = 7919 + (st.frame | 0) * 131;
    for (let y = 0; y < h; y++) {
      const inMatte = y < bar || y >= h - bar;
      const fy = clamp((y + 0.5) / 8 - 0.5, 0, bl.sh - 1);
      const y0 = Math.floor(fy);
      const y1 = Math.min(bl.sh - 1, y0 + 1);
      const ty = fy - y0;
      const ny = (y / Math.max(1, h - 1)) * 2 - 1;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        out[i + 3] = rgba[i + 3];
        if (inMatte) continue;
        let r = tone.curve[rgba[i]];
        let gg = tone.curve[rgba[i + 1]];
        let b = tone.curve[rgba[i + 2]];
        const l = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
        r = l + (r - l) * sat;
        gg = l + (gg - l) * sat;
        b = l + (b - l) * sat;
        // warm highlights, a touch of cold in the shadows
        r *= lerp(1, tone.rGain, l);
        b = b * lerp(1, tone.bGain, l) + tone.shadowBlue * (1 - l);
        // bloom (bilinear from the eighth-size map), warmer than the source
        const fx = clamp((x + 0.5) / 8 - 0.5, 0, bl.sw - 1);
        const x0 = Math.floor(fx);
        const x1 = Math.min(bl.sw - 1, x0 + 1);
        const tx = fx - x0;
        const j00 = (y0 * bl.sw + x0) * 3;
        const j10 = (y0 * bl.sw + x1) * 3;
        const j01 = (y1 * bl.sw + x0) * 3;
        const j11 = (y1 * bl.sw + x1) * 3;
        const bm = (c) => lerp(lerp(bl.map[j00 + c], bl.map[j10 + c], tx), lerp(bl.map[j01 + c], bl.map[j11 + c], tx), ty) / 255;
        r += bm(0) * bloomK;
        gg += bm(1) * bloomK * 0.82;
        b += bm(2) * bloomK * 0.62;
        // soft vignette
        const nx = (x / Math.max(1, w - 1)) * 2 - 1;
        const vig = 1 - 0.2 * Math.pow(Math.min(1, (nx * nx * 0.8 + ny * ny) / 1.8), 1.2) * 1.6;
        // clumped mid-tone grain
        const nz = 0.6 * hash2d(x >> 1, y >> 1, fseed) + 0.4 * hash2d(x, y, fseed + 1) - 0.5;
        const gw = 0.3 + 1.4 * l * (1 - l);
        const gn = nz * grainAmp * gw;
        out[i] = clamp(Math.round(r * vig * 255 + gn), 0, 255);
        out[i + 1] = clamp(Math.round(gg * vig * 255 + gn), 0, 255);
        out[i + 2] = clamp(Math.round(b * vig * 255 + gn), 0, 255);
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
      renderCanvas,
      process,
    },
    dispose() {
      plateCache.clear();
    },
  };
}
