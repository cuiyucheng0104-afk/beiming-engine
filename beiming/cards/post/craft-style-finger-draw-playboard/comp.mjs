// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 telestrator 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/telestrator/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/finger-draw-playboard (手绘战术标注) comp. Layer order per window: code-built harbour footage (water strips,
// wave crests, float lines, wakes, breakwater with its crowd, lighthouses, quay, junks) -> freeze grade (less
// colour, a cool cast) -> spotlight -> world-space marks drawn with the same camera and the same punch-in (rings on
// the water, trails, link lines, the red space patch, marker paths, the chalk line) -> vignette. Then screen-space
// labels, the tape-rewind layer, the packaging (source clock, stopwatch, corner bug, score bar, camera labels), the
// freeze flash and the slanted yellow wipe. object.process() is the master pass: a light broadcast grade and grain.
// Chinese, figures and the brush mark come only from the repo font subsets; every Latin label is drawn by the
// stroke font below, which throws on a missing glyph instead of falling back to a system font.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { makeBox, makeCylinder, mat4, prepareFaces, projectPerspective } from '../../_style-lib/math3d.mjs';
import { TAU, clamp, easeOutBack, easeOutCubic, lerp, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  BOATS, CARD_ID, FRAME, HARBOUR, HULL, PARAMS_SPEC, TEXT,
  boatAt, cameraPose, evaluate, viewProj,
} from './evaluate.mjs';

export const FONT_FAMILIES = Object.freeze({ sans: 'NotoSansSC', brush: 'MaShanZheng', figures: 'Barlow' });
const SANS = (px) => `900 ${px}px "${FONT_FAMILIES.sans}"`;
const BRUSH = (px) => `400 ${px}px "${FONT_FAMILIES.brush}"`;
const FIG = (px) => `500 ${px}px "${FONT_FAMILIES.figures}"`;

const PACK = Object.freeze({
  card: 'rgba(7,10,12,0.9)',
  solid: '#06090B',
  ink: '#0B0E10',
  white: '#F7F6F1',
  grey: 'rgba(247,246,241,0.62)',
  chalk: '#F1EEE4',
});

// ---- Stroke font: monoline capitals and figures on a 4 x 6 grid (y down). ----

const STROKE_SRC = Object.freeze({
  0: 'M1 0L3 0L4 1L4 5L3 6L1 6L0 5L0 1Z M3.4 1.1L0.6 4.9',
  1: 'M0.8 1.2L2 0L2 6M0.8 6L3.2 6',
  2: 'M0 1L1 0L3 0L4 1L4 2.3L0 6L4 6',
  3: 'M0 0L4 0L2 2.5L3 2.5L4 3.5L4 5L3 6L1 6L0 5',
  4: 'M3 6L3 0L0 4.2L4 4.2',
  5: 'M4 0L0.4 0L0.1 2.7L3 2.6L4 3.6L4 5L3 6L1 6L0 5',
  6: 'M3.5 0L1.6 0L0 1.7L0 5L1 6L3 6L4 5L4 3.6L3 2.7L0.2 2.8',
  7: 'M0 0L4 0L1.4 6',
  8: 'M1 0L3 0L4 1L4 1.9L3 2.8L1 2.8L0 1.9L0 1Z M1 2.8L0 3.8L0 5L1 6L3 6L4 5L4 3.8L3 2.8',
  9: 'M0.5 6L2.4 6L4 4.3L4 1L3 0L1 0L0 1L0 2.4L1 3.3L3.8 3.2',
  A: 'M0 6L0 1.5L1.5 0L2.5 0L4 1.5L4 6M0 3.6L4 3.6',
  B: 'M0 6L0 0L3 0L4 1L4 1.9L3 2.8L0 2.8M3 2.8L4 3.8L4 5L3 6L0 6',
  C: 'M4 1L3 0L1 0L0 1L0 5L1 6L3 6L4 5',
  D: 'M0 0L2.6 0L4 1.4L4 4.6L2.6 6L0 6Z',
  E: 'M4 0L0 0L0 6L4 6M0 2.9L3 2.9',
  F: 'M4 0L0 0L0 6M0 2.9L3 2.9',
  G: 'M4 1L3 0L1 0L0 1L0 5L1 6L3 6L4 5L4 3.3L2.2 3.3',
  H: 'M0 0L0 6M4 0L4 6M0 2.9L4 2.9',
  I: 'M1 0L3 0M2 0L2 6M1 6L3 6',
  K: 'M0 0L0 6M4 0L0 3.7M1.3 2.7L4 6',
  L: 'M0 0L0 6L4 6',
  M: 'M0 6L0 0L2 3.2L4 0L4 6',
  N: 'M0 6L0 0L4 6L4 0',
  O: 'M1 0L3 0L4 1L4 5L3 6L1 6L0 5L0 1Z',
  P: 'M0 6L0 0L3 0L4 1L4 2.2L3 3.2L0 3.2',
  Q: 'M1 0L3 0L4 1L4 5L3 6L1 6L0 5L0 1Z M2.5 4.5L4.1 6.1',
  R: 'M0 6L0 0L3 0L4 1L4 2.2L3 3.2L0 3.2M2 3.2L4 6',
  S: 'M4 1L3 0L1 0L0 1L0 2L1 2.8L3 3.2L4 4L4 5L3 6L1 6L0 5',
  T: 'M0 0L4 0M2 0L2 6',
  U: 'M0 0L0 5L1 6L3 6L4 5L4 0',
  V: 'M0 0L2 6L4 0',
  W: 'M0 0L0.9 6L2 2.4L3.1 6L4 0',
  Y: 'M0 0L2 3L4 0M2 3L2 6',
  '.': 'M1 5.7L1 6',
  ':': 'M1 1.7L1 2M1 5.7L1 6',
  '-': 'M0.6 3.2L3.4 3.2',
  '/': 'M3.4 0L0.6 6',
  ' ': '',
});

function parseStroke(src) {
  const lines = [];
  let cur = null;
  for (const tok of src.match(/[MLZ]|-?\d+(?:\.\d+)?/g) ?? []) {
    if (tok === 'M') { cur = []; lines.push(cur); continue; }
    if (tok === 'L') continue;
    if (tok === 'Z') { cur.push([...cur[0]]); continue; }
    const last = cur.at(-1);
    if (last && last.length === 1) last.push(Number(tok));
    else cur.push([Number(tok)]);
  }
  return lines;
}

export const STROKE_GLYPHS = new Map(Object.entries(STROKE_SRC).map(([ch, src]) => {
  const lines = parseStroke(src);
  const wide = lines.flat().reduce((m, p) => Math.max(m, p[0]), 0);
  return [ch, { lines, advance: ch === ' ' ? 2.6 : wide + 1.7 }];
}));

function glyph(ch, text) {
  const g = STROKE_GLYPHS.get(ch);
  if (!g) throw new Error(`${CARD_ID}: stroke font has no glyph for "${ch}" in "${text}"`);
  return g;
}

/** Width of a stroke-font string at cap height `cap` (px); throws on a missing glyph. */
export function strokeWidth(text, cap, track = 0.24) {
  let w = 0;
  for (const ch of text) w += glyph(ch, text).advance * (cap / 6) + track * cap;
  return Math.max(0, w - track * cap);
}

function drawStroke(c, text, x, top, cap, color, { weight = 0.13, track = 0.24 } = {}) {
  const k = cap / 6;
  c.save();
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.lineWidth = Math.max(1, cap * weight);
  c.strokeStyle = color;
  c.beginPath();
  let pen = x;
  for (const ch of text) {
    const g = glyph(ch, text);
    for (const line of g.lines) {
      line.forEach(([gx, gy], i) => (i ? c.lineTo(pen + gx * k, top + gy * k) : c.moveTo(pen + gx * k, top + gy * k)));
    }
    pen += g.advance * k + track * cap;
  }
  c.stroke();
  c.restore();
}

/** Upright Barlow figures pushed into a broadcast oblique and thickened by a same-colour outline. */
function drawFigures(c, text, x, baseline, px, color, { align = 'left', skew = -0.2 } = {}) {
  c.save();
  c.font = FIG(px);
  const w = c.measureText(text).width;
  const x0 = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  c.translate(x0, baseline);
  c.transform(1, 0, skew, 1, 0, 0);
  c.textBaseline = 'alphabetic';
  c.textAlign = 'left';
  c.fillStyle = color;
  c.strokeStyle = color;
  c.lineWidth = px * 0.06;
  c.lineJoin = 'round';
  c.fillText(text, 0, 0);
  c.strokeText(text, 0, 0);
  c.restore();
  return w;
}

// ---- Small colour helpers. ----

const rgb = (a) => `rgb(${a[0] | 0},${a[1] | 0},${a[2] | 0})`;
const rgba = (a, al) => `rgba(${a[0] | 0},${a[1] | 0},${a[2] | 0},${clamp(al, 0, 1).toFixed(3)})`;
const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const shade = (a, k) => [a[0] * k, a[1] * k, a[2] * k];

function roleRgb(p, role) {
  if (role === 'ours') return parseHexColor(p.oursColor);
  if (role === 'rival') return parseHexColor(p.rivalColor);
  if (role === 'space') return parseHexColor(p.spaceColor);
  return parseHexColor(PACK.chalk);
}

// ---- Footage palette (natural; the identity colours live only in the overlays). ----

const SEA = Object.freeze({ deep: [36, 82, 86], mid: [62, 118, 118], far: [134, 156, 152] });
const STONE = Object.freeze({ top: [150, 148, 140], side: [96, 93, 88], rock: [70, 70, 68] });
const SAILS = Object.freeze({ yuan: [172, 72, 50], dao: [214, 202, 176], wu: [124, 96, 70] });
const HULLS = Object.freeze({ yuan: [74, 44, 32], dao: [36, 40, 46], wu: [58, 50, 40] });
const SAIL_INK = Object.freeze({ yuan: [242, 232, 214], dao: [40, 36, 32], wu: [236, 226, 206] });
const JACKETS = Object.freeze([[196, 70, 52], [214, 196, 90], [60, 92, 140], [226, 222, 210], [40, 44, 48], [120, 150, 96], [168, 120, 160]]);
const LIGHT_DIR = Object.freeze([0.35, 0.8, 0.45]);

// ---- Projection inside one window. ----

function makeProjector(cam, s) {
  const vp = viewProj(cam, s);
  return (x, y, z) => {
    const q = projectPerspective([x, y, z], vp, FRAME[0], FRAME[1]);
    return q.visible && q.w > 0.6 ? [q.x, q.y, q.w] : null;
  };
}

function polyPath(c, pts) {
  c.beginPath();
  c.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
}

function convexHull(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper = [];
  for (let i = p.length - 1; i >= 0; i--) {
    while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), p[i]) <= 0) upper.pop();
    upper.push(p[i]);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

function drawMesh(c, mesh, vp, model, colorOf) {
  const faces = prepareFaces(mesh, vp, model, FRAME[0], FRAME[1], { lightDir: LIGHT_DIR, ambient: 0.42, diffuse: 0.62, cullBackface: false });
  for (const f of faces) {
    polyPath(c, f.pts.map((q) => [q.x, q.y]));
    c.closePath();
    c.fillStyle = rgb(shade(colorOf(f), f.shade));
    c.fill();
  }
}

// ---- Static world pieces (built once). ----

const ARM_CHUNK = 10;
const ARM_CHUNKS = (() => {
  const out = [];
  for (const side of [-1, 1]) {
    for (let x0 = HARBOUR.lightX; x0 < HARBOUR.armOuter; x0 += ARM_CHUNK) {
      out.push({ side, cx: side * (x0 + ARM_CHUNK / 2), ix: x0 });
    }
  }
  return out;
})();
const ARM_DEPTH = HARBOUR.armFront - HARBOUR.armBack;
const ARM_BOX = makeBox(ARM_CHUNK, HARBOUR.armHeight, ARM_DEPTH);

const HOUSES = (() => {
  const out = [];
  let x = -150;
  let i = 0;
  while (x < 150) {
    const w = 6 + hash1d(i, 'house-w') * 8;
    const h = 4.5 + hash1d(i, 'house-h') * 9;
    const tint = [[224, 220, 208], [196, 186, 166], [170, 160, 150], [208, 196, 172], [150, 136, 120]][Math.floor(hash1d(i, 'house-c') * 5)];
    out.push({ x: x + w / 2, w, h, d: 7 + hash1d(i, 'house-d') * 5, tint, z: HARBOUR.quayZ - 8 - hash1d(i, 'house-z') * 6 });
    x += w + 0.6 + hash1d(i, 'house-gap') * 2.5;
    i++;
  }
  return out;
})();

const CROWD = (() => {
  const out = [];
  for (const side of [-1, 1]) {
    for (let x = HARBOUR.lightX + 3; x < 72; x += 0.75) {
      for (let r = 0; r < 3; r++) {
        const n = Math.round(x * 10) * 7 + r + (side > 0 ? 9000 : 0);
        if (hash1d(n, 'crowd-gap') < 0.18 + x / 200) continue;
        out.push({
          x: side * (x + (hash1d(n, 'crowd-x') - 0.5) * 0.5),
          z: lerp(HARBOUR.armBack + 0.8, HARBOUR.armFront - 0.6, r / 2) + (hash1d(n, 'crowd-z') - 0.5) * 0.6,
          tall: 1.55 + hash1d(n, 'crowd-h') * 0.3,
          jacket: JACKETS[Math.floor(hash1d(n, 'crowd-c') * JACKETS.length)],
          phase: hash1d(n, 'crowd-p') * TAU,
          waver: hash1d(n, 'crowd-w') > 0.82,
        });
      }
    }
  }
  return out;
})();

const LIGHTHOUSES = Object.freeze([
  Object.freeze({ x: -HARBOUR.lightX, band: [176, 54, 46] }),
  Object.freeze({ x: HARBOUR.lightX, band: [58, 118, 80] }),
]);

// ---- Footage layers. ----

function drawSkyAndHills(c, P, cam, s) {
  const pose = cameraPose(cam, s);
  const dx = pose.target[0] - pose.eye[0];
  const dz = pose.target[2] - pose.eye[2];
  const dl = Math.hypot(dx, dz);
  const far = P(pose.eye[0] + (dx / dl) * 5000, 0, pose.eye[2] + (dz / dl) * 5000);
  const horizon = far ? far[1] : -1e9;
  c.fillStyle = rgb(mix(SEA.deep, SEA.mid, 0.35));
  c.fillRect(-40, -40, FRAME[0] + 80, FRAME[1] + 80);
  if (horizon > -10) {
    const g = c.createLinearGradient(0, horizon - 260, 0, horizon);
    g.addColorStop(0, '#8E9DA6');
    g.addColorStop(0.7, '#C3C4BC');
    g.addColorStop(1, '#D8D2C2');
    c.fillStyle = g;
    c.fillRect(-40, -40, FRAME[0] + 80, horizon + 40);
    // a low headland far out to sea
    const land = [];
    for (let i = 0; i <= 40; i++) {
      const x = lerp(-1800, -300, i / 40);
      const h = 18 + 40 * valueNoise2d(i * 0.21, 4.2, 11) * Math.sin((i / 40) * Math.PI);
      const q = P(x, h, 2600);
      if (q) land.push(q);
    }
    if (land.length > 2) {
      const b0 = P(-300, 0, 2600);
      const b1 = P(-1800, 0, 2600);
      if (b0 && b1) {
        polyPath(c, [...land, b0, b1]);
        c.closePath();
        c.fillStyle = 'rgba(118,128,130,0.75)';
        c.fill();
      }
    }
  }
  // hills and the town behind the quay (seen by the high side camera)
  const ridge = [];
  for (let i = 0; i <= 60; i++) {
    const x = lerp(-700, 700, i / 60);
    const h = 26 + 46 * valueNoise2d(i * 0.17, 1.7, 5) + 12 * valueNoise2d(i * 0.6, 8.1, 6);
    const q = P(x, h, -320);
    if (q) ridge.push(q);
  }
  const r0 = P(700, 0, -320);
  const r1 = P(-700, 0, -320);
  if (ridge.length > 2 && r0 && r1) {
    polyPath(c, [...ridge, r0, r1]);
    c.closePath();
    c.fillStyle = 'rgb(70,84,74)';
    c.fill();
  }
}

function drawWater(c, P, cam, s) {
  const pose = cameraPose(cam, s);
  const zLo = cam === 'B' ? -40 : -90;
  const zHi = cam === 'B' ? 600 : 140;
  let z = zLo;
  while (z < zHi) {
    const dz = Math.max(1.6, Math.abs(z - pose.eye[2]) * 0.06);
    const dist = Math.hypot(z - pose.eye[2], pose.eye[1]);
    const fog = clamp((dist - 30) / (cam === 'B' ? 500 : 220), 0, 1);
    const swell = valueNoise2d(z * 0.09 + s * 0.22, 3.1, 21) - 0.5;
    const base = mix(mix(SEA.deep, SEA.mid, 0.35 + swell * 0.7), SEA.far, Math.pow(fog, 0.7));
    c.fillStyle = rgb(base);
    for (let xi = 0; xi < 8; xi++) {
      const x0 = -320 + xi * 80;
      const q = [P(x0, 0, z), P(x0 + 80.5, 0, z), P(x0 + 80.5, 0, z + dz + 0.05), P(x0, 0, z + dz + 0.05)];
      if (q.some((v) => !v)) continue;
      polyPath(c, q);
      c.closePath();
      c.fill();
    }
    z += dz;
  }
  // wave crests and troughs, batched by tone and width; they move with source time only
  const batches = new Map();
  const add = (key, a, b) => {
    let list = batches.get(key);
    if (!list) batches.set(key, (list = []));
    list.push(a, b);
  };
  const fx = pose.target[0] - pose.eye[0];
  const fz = pose.target[2] - pose.eye[2];
  const fl = Math.hypot(fx, fz) || 1;
  const across = [-fz / fl, fx / fl];
  const xs = cam === 'B' ? [-60, 80] : [-90, 70];
  const zs = cam === 'B' ? [-36, 120] : [-60, 110];
  for (let gz = zs[0]; gz < zs[1]; gz += 1.3) {
    for (let gx = xs[0]; gx < xs[1]; gx += 1.9) {
      const i = Math.round(gx * 10);
      const j = Math.round(gz * 10);
      const h = hash2d(i, j, 77);
      const phase = h * TAU + s * (1.6 + h);
      const lit = Math.sin(phase);
      if (Math.abs(lit) < 0.45) continue;
      const cx = gx + hash2d(i, j, 78) * 1.9;
      const cz = gz + hash2d(i, j, 79) * 1.3 - s * 0.6;
      const len = 0.45 + hash2d(i, j, 80) * 1.1;
      const tilt = (hash2d(i, j, 81) - 0.5) * 0.35;
      const ux = across[0] - across[1] * tilt;
      const uz = across[1] + across[0] * tilt;
      const a = P(cx - ux * len / 2, 0, cz - uz * len / 2);
      const b = P(cx + ux * len / 2, 0, cz + uz * len / 2);
      if (!a || !b) continue;
      if (a[0] < -20 || a[0] > FRAME[0] + 20 || a[1] < -20 || a[1] > FRAME[1] + 20) continue;
      if (Math.abs(b[0] - a[0]) < 1.2) continue;
      const band = a[2] < 45 ? 0 : a[2] < 90 ? 1 : 2;
      add(`${lit > 0 ? 'c' : 't'}${band}`, a, b);
    }
  }
  const style = {
    c0: ['rgba(214,232,226,0.24)', 2.4], c1: ['rgba(206,226,220,0.2)', 1.6], c2: ['rgba(196,214,210,0.16)', 1],
    t0: ['rgba(8,26,30,0.3)', 3], t1: ['rgba(8,26,30,0.24)', 1.9], t2: ['rgba(10,30,34,0.18)', 1.2],
  };
  c.lineCap = 'round';
  for (const [key, list] of batches) {
    c.beginPath();
    for (let k = 0; k < list.length; k += 2) {
      c.moveTo(list[k][0], list[k][1]);
      c.lineTo(list[k + 1][0], list[k + 1][1]);
    }
    c.strokeStyle = style[key][0];
    c.lineWidth = style[key][1];
    c.stroke();
  }
}

function drawFloatLines(c, P) {
  const lines = [
    { a: [-HARBOUR.lightX + 1.6, HARBOUR.mouthZ], b: [HARBOUR.lightX - 1.6, HARBOUR.mouthZ], step: 1.4 },
    { a: [-HARBOUR.lightX - 1, HARBOUR.armFront + 2], b: [-31, 130], step: 2 },
    { a: [HARBOUR.lightX + 1, HARBOUR.armFront + 2], b: [34, 130], step: 2 },
  ];
  for (const ln of lines) {
    const n = Math.floor(Math.hypot(ln.b[0] - ln.a[0], ln.b[1] - ln.a[1]) / ln.step);
    for (let i = 0; i <= n; i++) {
      const x = lerp(ln.a[0], ln.b[0], i / n);
      const z = lerp(ln.a[1], ln.b[1], i / n);
      const q = P(x, 0.15, z);
      if (!q) continue;
      const r = clamp(55 / q[2], 0.8, 3.4);
      c.fillStyle = i % 2 ? 'rgba(236,236,228,0.9)' : 'rgba(232,128,58,0.92)';
      c.beginPath();
      c.ellipse(q[0], q[1], r * 1.4, r * 0.75, 0, 0, TAU);
      c.fill();
    }
  }
}

function sternOf(id, s) {
  const p = boatAt(id, s);
  return { x: p.x - p.hx * HULL.length * 0.45, z: p.z - p.hz * HULL.length * 0.45, hx: p.hx, hz: p.hz };
}

function drawWake(c, P, id, s) {
  const N = 26;
  const age = (i) => i * 0.07;
  const left = [];
  const right = [];
  const core = [];
  for (let i = 0; i <= N; i++) {
    const a = age(i);
    const p = sternOf(id, s - a);
    const hw = 0.9 + a * 1.9;
    // the right of the heading is (-hz, hx); arms sit hw metres either side of the stern track
    const L = P(p.x + p.hz * hw, 0.02, p.z - p.hx * hw);
    const R = P(p.x - p.hz * hw, 0.02, p.z + p.hx * hw);
    const cw = 0.7 + a * 0.6;
    const cl = P(p.x + p.hz * cw, 0.02, p.z - p.hx * cw);
    const cr = P(p.x - p.hz * cw, 0.02, p.z + p.hx * cw);
    left.push(L);
    right.push(R);
    core.push([cl, cr]);
  }
  for (let i = 0; i < N; i++) {
    const fade = Math.pow(1 - i / N, 1.5);
    const q = [core[i][0], core[i][1], core[i + 1][1], core[i + 1][0]];
    if (q.every(Boolean)) {
      polyPath(c, q);
      c.closePath();
      const broken = 0.45 + 0.55 * hash1d(i + Math.round(s * 12), `${id}-foam`);
      c.fillStyle = `rgba(232,240,236,${(0.26 * fade * broken).toFixed(3)})`;
      c.fill();
      for (let k = 0; k < 3; k++) {
        const u = hash1d(i * 7 + k, `${id}-speck-u`);
        const v = hash1d(i * 7 + k, `${id}-speck-v`);
        const sx = lerp(lerp(q[0][0], q[1][0], u), lerp(q[3][0], q[2][0], u), v);
        const sy = lerp(lerp(q[0][1], q[1][1], u), lerp(q[3][1], q[2][1], u), v);
        c.fillStyle = `rgba(240,246,242,${(0.6 * fade).toFixed(3)})`;
        c.fillRect(sx, sy, 2, 1.5);
      }
    }
    for (const arm of [left, right]) {
      if (!arm[i] || !arm[i + 1]) continue;
      c.beginPath();
      c.moveTo(arm[i][0], arm[i][1]);
      c.lineTo(arm[i + 1][0], arm[i + 1][1]);
      c.strokeStyle = `rgba(226,236,232,${(0.55 * fade).toFixed(3)})`;
      c.lineWidth = clamp(90 / arm[i][2], 0.8, 3);
      c.stroke();
    }
  }
}

const HULL_PLAN = Object.freeze([[0.5, 0], [0.34, 0.5], [0.05, 0.52], [-0.36, 0.48], [-0.5, 0.36], [-0.5, -0.36], [-0.36, -0.48], [0.05, -0.52], [0.34, -0.5]]);

function boatFrame(id, s) {
  const p = boatAt(id, s);
  // right of the heading on the water plane
  const rx = -p.hz;
  const rz = p.hx;
  const at = (a, b, y) => [p.x + p.hx * a + rx * b, y, p.z + p.hz * a + rz * b];
  return { p, at };
}

function drawBoat(c, P, vp, id, s) {
  const { p, at } = boatFrame(id, s);
  const L = HULL.length;
  const B = HULL.beam;
  const plan = (k, y) => HULL_PLAN.map(([a, b]) => P(...at(a * L * k, b * B * k, y)));
  const water = plan(0.94, 0);
  const deck = plan(1, HULL.freeboard);
  if (water.some((q) => !q) || deck.some((q) => !q)) return;
  // shadow on the water
  const shadowPts = HULL_PLAN.map(([a, b]) => P(...at(a * L * 1.05 - 0.6, b * B * 1.3 + 0.7, 0.01)));
  if (shadowPts.every(Boolean)) {
    polyPath(c, shadowPts);
    c.closePath();
    c.fillStyle = 'rgba(6,18,20,0.35)';
    c.fill();
  }
  const hullCol = HULLS[id];
  polyPath(c, convexHull([...water, ...deck].map((q) => [q[0], q[1]])));
  c.closePath();
  c.fillStyle = rgb(hullCol);
  c.fill();
  polyPath(c, deck);
  c.closePath();
  c.fillStyle = rgb([150, 118, 84]);
  c.fill();
  c.strokeStyle = rgb(shade(hullCol, 1.9));
  c.lineWidth = clamp(70 / deck[0][2], 0.8, 2.4);
  c.stroke();
  // deckhouse aft, crew amidships
  const house = mat4.mul(
    mat4.translate(...at(-L * 0.32, 0, HULL.freeboard + 0.4)),
    mat4.rotateY(Math.atan2(-p.hz, p.hx)),
  );
  drawMesh(c, makeBox(1.7, 0.8, 1.5), vp, house, () => [112, 82, 58]);
  for (let k = 0; k < 3; k++) {
    const foot = P(...at(-L * 0.05 + k * 1.1, (k - 1) * 0.5, HULL.freeboard));
    const head = P(...at(-L * 0.05 + k * 1.1, (k - 1) * 0.5, HULL.freeboard + 1.5));
    if (!foot || !head) continue;
    c.beginPath();
    c.moveTo(foot[0], foot[1]);
    c.lineTo(head[0], head[1]);
    c.strokeStyle = 'rgb(30,30,32)';
    c.lineWidth = clamp(60 / foot[2], 1, 3);
    c.stroke();
  }
  // mast and a battened sail in the vertical plane through the mast, swung 22 degrees off the centreline
  const mastA = L * 0.14;
  const foot = P(...at(mastA, 0, HULL.freeboard));
  const top = P(...at(mastA, 0, HULL.mast + HULL.freeboard));
  if (!foot || !top) return;
  const swing = 0.95;
  const back = [-Math.cos(swing), Math.sin(swing)];
  const sailAt = (u, y) => at(mastA + back[0] * u, back[1] * u, y);
  const y0 = HULL.freeboard + 1.3;
  const y1 = HULL.freeboard + HULL.mast - 0.4;
  const corners = [sailAt(-0.9, y0), sailAt(4.6, y0), sailAt(4.2, y1 - 0.9), sailAt(-0.6, y1)].map((v) => P(...v));
  if (corners.every(Boolean)) {
    const e1 = [corners[1][0] - corners[0][0], corners[1][1] - corners[0][1]];
    const e2 = [corners[3][0] - corners[0][0], corners[3][1] - corners[0][1]];
    const facing = Math.sign(e1[0] * e2[1] - e1[1] * e2[0]);
    const sail = SAILS[id];
    polyPath(c, corners);
    c.closePath();
    c.fillStyle = rgb(shade(sail, facing > 0 ? 1.08 : 0.78));
    c.fill();
    c.strokeStyle = rgba(shade(sail, 0.45), 0.9);
    c.lineWidth = clamp(40 / corners[0][2], 0.6, 1.6);
    for (let k = 1; k < 6; k++) {
      const yb = lerp(y0, y1, k / 6);
      const a = P(...sailAt(lerp(-0.9, -0.6, k / 6), yb));
      const b = P(...sailAt(lerp(4.6, 4.2, k / 6), yb - 0.9 * (k / 6)));
      if (!a || !b) continue;
      c.beginPath();
      c.moveTo(a[0], a[1]);
      c.lineTo(b[0], b[1]);
      c.stroke();
    }
    // the sail number, painted in the sail's own plane (affine from three projected corners)
    const o = corners[0];
    const ux = [(corners[1][0] - o[0]) / 5.5, (corners[1][1] - o[1]) / 5.5];
    const vy = [(corners[3][0] - o[0]) / (y1 - y0), (corners[3][1] - o[1]) / (y1 - y0)];
    c.save();
    c.transform(ux[0], ux[1], -vy[0], -vy[1], o[0], o[1]);
    c.translate(2.7, -(y1 - y0) * 0.55);
    c.scale(facing > 0 ? -0.1 : 0.1, 0.1);
    c.font = FIG(40);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = rgb(SAIL_INK[id]);
    c.fillText(String(BOATS.find((b) => b.id === id).no), 0, 0);
    c.restore();
  }
  c.beginPath();
  c.moveTo(foot[0], foot[1]);
  c.lineTo(top[0], top[1]);
  c.strokeStyle = 'rgb(46,36,28)';
  c.lineWidth = clamp(70 / foot[2], 1, 2.6);
  c.stroke();
  // bow spray
  const bow = P(...at(L * 0.52, 0, 0.1));
  if (bow) {
    c.fillStyle = 'rgba(238,244,240,0.6)';
    for (let k = 0; k < 5; k++) {
      const r = clamp(70 / bow[2], 0.8, 3) * (1 + hash1d(k, id) * 0.8);
      c.beginPath();
      c.arc(bow[0] + (hash1d(k * 3 + Math.round(s * 30), id) - 0.5) * 9, bow[1] + (hash1d(k * 5, id) - 0.5) * 3, r, 0, TAU);
      c.fill();
    }
  }
}

function drawArmChunk(c, P, vp, chunk, s) {
  const model = mat4.translate(chunk.cx, HARBOUR.armHeight / 2, (HARBOUR.armFront + HARBOUR.armBack) / 2);
  drawMesh(c, ARM_BOX, vp, model, (f) => (f.normal[1] > 0.5 ? STONE.top : STONE.side));
  // armour rocks along both feet
  for (const zf of [HARBOUR.armFront + 0.8, HARBOUR.armBack - 0.8]) {
    for (let k = 0; k < 7; k++) {
      const x = chunk.cx - ARM_CHUNK / 2 + (k + hash1d(k, chunk.cx) * 0.8) * (ARM_CHUNK / 7);
      const q = P(x, 0.35, zf);
      if (!q) continue;
      const r = clamp(70 / q[2], 0.8, 4);
      c.fillStyle = rgb(shade(STONE.rock, 0.8 + hash1d(k + 31, chunk.cx) * 0.5));
      c.beginPath();
      c.ellipse(q[0], q[1], r * 1.5, r, 0, 0, TAU);
      c.fill();
    }
  }
  // spectators standing on this chunk
  const lo = chunk.cx - ARM_CHUNK / 2;
  for (const m of CROWD) {
    if (m.x < lo || m.x >= lo + ARM_CHUNK) continue;
    const bob = m.waver ? Math.sin(m.phase + s * 9) * 0.25 : 0;
    const feet = P(m.x, HARBOUR.armHeight, m.z);
    const head = P(m.x, HARBOUR.armHeight + m.tall + bob, m.z);
    if (!feet || !head) continue;
    const w = clamp(55 / feet[2], 0.9, 3.4);
    c.strokeStyle = rgb(m.jacket);
    c.lineWidth = w;
    c.beginPath();
    c.moveTo(feet[0], feet[1]);
    c.lineTo(head[0], head[1] + w);
    c.stroke();
    c.fillStyle = 'rgb(214,176,146)';
    c.beginPath();
    c.arc(head[0], head[1], w * 0.55, 0, TAU);
    c.fill();
  }
}

function drawLighthouse(c, vp, lh) {
  const y0 = HARBOUR.armHeight;
  const z = HARBOUR.mouthZ;
  const bands = 4;
  for (let i = 0; i < bands; i++) {
    const h = 2.4;
    const r0 = lerp(1.75, 1.35, i / bands);
    const r1 = lerp(1.75, 1.35, (i + 1) / bands);
    drawMesh(c, makeCylinder(r1, r0, h, 14, true), vp, mat4.translate(lh.x, y0 + h * (i + 0.5), z), () => (i % 2 ? [226, 222, 212] : lh.band));
  }
  const yTop = y0 + 2.4 * bands;
  drawMesh(c, makeCylinder(2, 2, 0.3, 14, true), vp, mat4.translate(lh.x, yTop + 0.15, z), () => [40, 42, 44]);
  drawMesh(c, makeCylinder(1.05, 1.05, 1.4, 12, true), vp, mat4.translate(lh.x, yTop + 1, z), () => [150, 160, 132]);
  drawMesh(c, makeCylinder(0, 1.3, 1, 12, true), vp, mat4.translate(lh.x, yTop + 2.2, z), () => lh.band);
}

function drawQuay(c, P, vp) {
  drawMesh(c, makeBox(320, 1.6, 8), vp, mat4.translate(0, 0.8, HARBOUR.quayZ), (f) => (f.normal[1] > 0.5 ? [132, 128, 118] : [88, 84, 78]));
  for (const h of HOUSES) {
    const tint = shade(h.tint, 0.86);
    drawMesh(c, makeBox(h.w, h.h, h.d), vp, mat4.translate(h.x, h.h / 2 + 1.6, h.z), (f) => (f.normal[1] > 0.5 ? shade(tint, 0.6) : tint));
    const zf = h.z + h.d / 2 + 0.05;
    for (let row = 0; row < Math.floor(h.h / 3); row++) {
      for (let col = 0; col < Math.floor(h.w / 2.4); col++) {
        const n = Math.round(h.x * 10) + row * 31 + col * 7;
        if (hash1d(n, 'window') < 0.45) continue;
        const q = P(h.x - h.w / 2 + 1.2 + col * 2.4, 3.2 + row * 3, zf);
        if (!q) continue;
        const r = clamp(60 / q[2], 0.6, 2.2);
        c.fillStyle = hash1d(n, 'lit') < 0.6 ? 'rgba(250,214,150,0.85)' : 'rgba(30,34,38,0.8)';
        c.fillRect(q[0] - r, q[1] - r * 1.3, r * 2, r * 2.6);
      }
    }
  }
}

/** The whole code-built camera frame for one camera at source time s, in picture pixels. */
export function drawPicture(c, cam, s) {
  const P = makeProjector(cam, s);
  const vp = viewProj(cam, s);
  const eye = cameraPose(cam, s).eye;
  drawSkyAndHills(c, P, cam, s);
  drawWater(c, P, cam, s);
  for (const b of BOATS) drawWake(c, P, b.id, s);
  drawFloatLines(c, P);
  const items = [{ d: Math.hypot(eye[0], eye[2] - HARBOUR.quayZ) + 40, draw: () => drawQuay(c, P, vp) }];
  for (const ch of ARM_CHUNKS) {
    const nx = ch.side > 0 ? Math.max(ch.ix, Math.min(eye[0], ch.ix + ARM_CHUNK)) : -Math.max(ch.ix, Math.min(-eye[0], ch.ix + ARM_CHUNK));
    items.push({ d: Math.hypot(nx - eye[0], (HARBOUR.armFront + HARBOUR.armBack) / 2 - eye[2]), draw: () => drawArmChunk(c, P, vp, ch, s) });
  }
  for (const lh of LIGHTHOUSES) items.push({ d: Math.hypot(lh.x - eye[0], HARBOUR.mouthZ - eye[2]) - 1, draw: () => drawLighthouse(c, vp, lh) });
  for (const b of BOATS) {
    const p = boatAt(b.id, s);
    items.push({ d: Math.hypot(p.x - eye[0], p.z - eye[2]), draw: () => drawBoat(c, P, vp, b.id, s) });
  }
  items.sort((a, b) => b.d - a.d);
  for (const it of items) it.draw();
}

// ---- World-space marks (drawn inside the same camera and punch-in as the boats). ----

function wobble(pts, amp, seed) {
  return pts.map((q, i) => {
    if (i === 0 || i === pts.length - 1) return q;
    const n = (hash1d(i, seed) - 0.5) * 2 * amp;
    return [q[0] + n * 0.7, q[1] + n];
  });
}

function cutAlong(pts, k) {
  if (k >= 1) return pts;
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  let left = total * clamp(k, 0, 1);
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (d >= left) {
      const u = left / (d || 1);
      out.push([lerp(pts[i - 1][0], pts[i][0], u), lerp(pts[i - 1][1], pts[i][1], u)]);
      return out;
    }
    left -= d;
    out.push(pts[i]);
  }
  return out;
}

function glowStroke(c, pts, color, w, dash = null) {
  c.save();
  c.lineCap = 'round';
  c.lineJoin = 'round';
  if (dash) c.setLineDash(dash);
  polyPath(c, pts);
  c.strokeStyle = 'rgba(0,0,0,0.5)';
  c.lineWidth = w + 5;
  c.stroke();
  c.shadowColor = rgb(color);
  c.shadowBlur = 13;
  polyPath(c, pts);
  c.strokeStyle = rgb(color);
  c.lineWidth = w;
  c.stroke();
  c.shadowBlur = 0;
  polyPath(c, pts);
  c.strokeStyle = 'rgba(255,255,255,0.5)';
  c.lineWidth = Math.max(1.4, w * 0.3);
  c.stroke();
  c.restore();
}

function arrowHead(c, pts, color, w, pop) {
  if (pop <= 0 || pts.length < 2) return;
  const a = pts.at(-1);
  const b = pts[Math.max(0, pts.length - 3)];
  const ang = Math.atan2(a[1] - b[1], a[0] - b[0]);
  const sz = w * 2.9 * easeOutBack(pop, 2);
  c.save();
  c.translate(a[0], a[1]);
  c.rotate(ang);
  c.beginPath();
  c.moveTo(sz * 0.5, 0);
  c.lineTo(-sz, -sz * 0.66);
  c.lineTo(-sz * 0.55, 0);
  c.lineTo(-sz, sz * 0.66);
  c.closePath();
  c.lineJoin = 'round';
  c.strokeStyle = 'rgba(0,0,0,0.5)';
  c.lineWidth = 5;
  c.stroke();
  c.shadowColor = rgb(color);
  c.shadowBlur = 12;
  c.fillStyle = rgb(color);
  c.fill();
  c.restore();
}

/** Screen points of a world circle on the water, starting at the far side and running clockwise on screen. */
export function ringPoints(P, cx, cz, r, eye, n = 56) {
  const a0 = Math.atan2(cz - eye[2], cx - eye[0]);
  const probe0 = P(cx + Math.cos(a0) * r, 0.05, cz + Math.sin(a0) * r);
  const probe1 = P(cx + Math.cos(a0 + 0.2) * r, 0.05, cz + Math.sin(a0 + 0.2) * r);
  const dir = probe0 && probe1 && probe1[0] < probe0[0] ? -1 : 1;
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + dir * (i / n) * TAU;
    const q = P(cx + Math.cos(a) * r, 0.05, cz + Math.sin(a) * r);
    if (q) out.push([q[0], q[1]]);
  }
  return out;
}

export const RING_R = 5.4;

function drawRing(c, P, eye, o, col, t) {
  if (o.k <= 0) return;
  const p = boatAt(o.boat, o.s);
  const k = easeOutCubic(o.k);
  const pts = ringPoints(P, p.x, p.z, RING_R, eye);
  if (pts.length < 8) return;
  if (o.beam) {
    const top = P(p.x, 13, p.z);
    const minX = Math.min(...pts.map((q) => q[0]));
    const maxX = Math.max(...pts.map((q) => q[0]));
    const base = P(p.x, 0, p.z);
    if (top && base) {
      const g = c.createLinearGradient(0, top[1], 0, base[1]);
      g.addColorStop(0, rgba(col, 0));
      g.addColorStop(1, rgba(col, 0.32));
      c.fillStyle = g;
      const half = (maxX - minX) / 2;
      c.beginPath();
      c.moveTo(base[0] - half * 0.5, top[1]);
      c.lineTo(base[0] + half * 0.5, top[1]);
      c.lineTo(maxX, base[1]);
      c.lineTo(minX, base[1]);
      c.closePath();
      c.fill();
    }
  }
  const ctr = P(p.x, 0.05, p.z);
  c.save();
  if (ctr) {
    c.translate(ctr[0], ctr[1]);
    c.scale(k, k);
    c.translate(-ctr[0], -ctr[1]);
  }
  polyPath(c, pts);
  c.closePath();
  c.fillStyle = rgba(col, 0.19);
  c.fill();
  c.restore();
  const arc = cutAlong(pts, k);
  c.save();
  c.lineCap = 'round';
  polyPath(c, arc);
  c.strokeStyle = 'rgba(0,0,0,0.5)';
  c.lineWidth = 8;
  c.stroke();
  c.shadowColor = rgb(col);
  c.shadowBlur = 12;
  polyPath(c, arc);
  c.strokeStyle = rgb(col);
  c.lineWidth = 4;
  c.stroke();
  c.shadowBlur = 0;
  const outer = ringPoints(P, p.x, p.z, RING_R * 1.3, eye);
  if (outer.length > 8) {
    c.setLineDash([11, 10]);
    c.lineDashOffset = -t * 42;
    c.globalAlpha = 0.85 * k;
    polyPath(c, outer);
    c.closePath();
    c.lineWidth = 2;
    c.stroke();
  }
  c.restore();
}

function drawTrail(c, P, o, col) {
  const pts = [];
  for (let i = 0; i <= 16; i++) {
    const p = boatAt(o.boat, lerp(o.s0, o.s1, i / 16));
    const q = P(p.x, 0.05, p.z);
    if (q) pts.push([q[0], q[1]]);
  }
  c.save();
  c.lineCap = 'round';
  for (let i = 1; i < pts.length; i++) {
    const a = i / pts.length;
    c.beginPath();
    c.moveTo(pts[i - 1][0], pts[i - 1][1]);
    c.lineTo(pts[i][0], pts[i][1]);
    c.strokeStyle = rgba(col, 0.75 * a);
    c.lineWidth = 2 + 6 * a;
    c.stroke();
  }
  c.restore();
}

function drawLink(c, P, o, col) {
  if (o.k <= 0) return;
  const a = boatAt(o.a, o.s);
  const b = boatAt(o.b, o.s);
  const qa = P(a.x, 0.05, a.z);
  const qb = P(b.x, 0.05, b.z);
  if (!qa || !qb) return;
  const pts = cutAlong([[qa[0], qa[1]], [qb[0], qb[1]]], easeOutCubic(o.k));
  glowStroke(c, pts, col, 3);
  c.fillStyle = rgb(col);
  for (const q of [pts[0], pts.at(-1)]) {
    c.beginPath();
    c.arc(q[0], q[1], 4.5, 0, TAU);
    c.fill();
  }
}

function drawPatch(c, P, o, col) {
  if (o.k <= 0) return;
  const q = o.pts.map(([x, z]) => P(x, 0.04, z));
  if (q.some((v) => !v)) return;
  const cx = q.reduce((m, v) => m + v[0], 0) / q.length;
  const cy = q.reduce((m, v) => m + v[1], 0) / q.length;
  const g = easeOutBack(o.k, 1.6);
  const pts = q.map((v) => [cx + (v[0] - cx) * g, cy + (v[1] - cy) * g]);
  c.save();
  polyPath(c, pts);
  c.closePath();
  c.fillStyle = rgba(col, 0.36);
  c.fill();
  c.setLineDash([9, 7]);
  c.strokeStyle = rgb(col);
  c.lineWidth = 2.6;
  c.stroke();
  c.restore();
}

function drawPath(c, P, o, col, seed) {
  if (o.k <= 0) return;
  const pts = [];
  for (const [x, z] of o.pts) {
    const q = P(x, 0.05, z);
    if (q) pts.push([q[0], q[1]]);
  }
  if (pts.length < 2) return;
  const w = o.w ?? 7;
  const drawn = cutAlong(wobble(pts, 1.6, seed), o.k);
  glowStroke(c, drawn, col, w, o.dash ? [w * 2.1, w * 1.7] : null);
  if (o.arrow) arrowHead(c, drawn, col, w, clamp((o.k - 0.88) / 0.12, 0, 1));
}

function drawChalk(c, P, o) {
  if (o.k <= 0) return;
  const pts = [];
  for (let i = 0; i <= 12; i++) {
    const x = lerp(o.pts[0][0], o.pts[1][0], i / 12);
    const z = lerp(o.pts[0][1], o.pts[1][1], i / 12);
    const q = P(x, 0.06, z);
    if (q) pts.push([q[0], q[1]]);
  }
  const drawn = cutAlong(pts, easeOutCubic(o.k));
  c.save();
  c.lineCap = 'round';
  for (const [dx, dy, a] of [[0, 0, 0.95], [1.2, 0.8, 0.45]]) {
    polyPath(c, drawn.map((q, i) => [q[0] + dx * Math.sin(i * 1.7), q[1] + dy]));
    c.strokeStyle = `rgba(241,238,228,${a})`;
    c.lineWidth = 3;
    c.stroke();
  }
  c.restore();
}

// ---- Windows. ----

function focusPicture(win) {
  if (!win.focus) return [FRAME[0] / 2, FRAME[1] / 2];
  const q = makeProjector(win.cam, win.s)(...win.focus);
  return q ? [q[0], q[1]] : [FRAME[0] / 2, FRAME[1] / 2];
}

/** Picture pixel of a world point -> screen pixel, through the window's slice, tape jitter and punch-in. */
export function windowToScreen(win, world) {
  const q = makeProjector(win.cam, win.s)(...world);
  if (!q) return null;
  const [fx, fy] = focusPicture(win);
  return [win.rect[0] - win.sliceX + win.jitter + fx + (q[0] - fx) * win.zoom, win.rect[1] + fy + (q[1] - fy) * win.zoom];
}

function freezeGrade(c, k, desat) {
  if (k <= 0) return;
  c.save();
  c.globalCompositeOperation = 'saturation';
  c.fillStyle = `hsla(0,0%,50%,${(desat * k).toFixed(3)})`;
  c.fillRect(-60, -60, FRAME[0] + 120, FRAME[1] + 120);
  c.restore();
  c.fillStyle = `rgba(10,24,34,${(0.12 * k).toFixed(3)})`;
  c.fillRect(-60, -60, FRAME[0] + 120, FRAME[1] + 120);
}

function spotlight(c, P, spot) {
  if (!spot || spot.k <= 0) return;
  const q = P(...spot.at);
  if (!q) return;
  c.save();
  c.translate(q[0], q[1]);
  c.scale(spot.rx, spot.ry);
  const g = c.createRadialGradient(0, 0, 0.9, 0, 0, 1.12);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, `rgba(0,0,0,${(0.42 * spot.k).toFixed(3)})`);
  c.fillStyle = g;
  c.fillRect(-12, -12, 24, 24);
  c.restore();
}

function drawWindow(c, win, st) {
  const p = st.params;
  const [rx, ry, rw, rh] = win.rect;
  const P = makeProjector(win.cam, win.s);
  const eye = cameraPose(win.cam, win.s).eye;
  const [fx, fy] = focusPicture(win);
  c.save();
  c.beginPath();
  c.rect(rx, ry, rw, rh);
  c.clip();
  c.fillStyle = '#000';
  c.fillRect(rx, ry, rw, rh);
  c.translate(rx - win.sliceX + win.jitter, ry);
  c.translate(fx, fy);
  c.scale(win.zoom, win.zoom);
  c.translate(-fx, -fy);
  drawPicture(c, win.cam, win.s);
  freezeGrade(c, win.freeze, p.freezeDesat);
  spotlight(c, P, win.spot);
  let seed = 0;
  for (const o of win.overlays) {
    const col = roleRgb(p, o.role);
    seed++;
    if (o.kind === 'ring') drawRing(c, P, eye, o, col, st.t);
    else if (o.kind === 'trail') drawTrail(c, P, o, col);
    else if (o.kind === 'link') drawLink(c, P, o, col);
    else if (o.kind === 'patch') drawPatch(c, P, o, col);
    else if (o.kind === 'path') drawPath(c, P, o, col, `path-${seed}`);
    else if (o.kind === 'chalk') drawChalk(c, P, o);
  }
  c.restore();
  // vignette, heavier on a freeze
  c.save();
  c.beginPath();
  c.rect(rx, ry, rw, rh);
  c.clip();
  const g = c.createRadialGradient(rx + rw / 2, ry + rh / 2, rh * 0.42, rx + rw / 2, ry + rh / 2, rh * 1.05);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, `rgba(0,0,0,${(0.26 + 0.2 * win.freeze).toFixed(3)})`);
  c.fillStyle = g;
  c.fillRect(rx, ry, rw, rh);
  c.restore();
}

// ---- Screen-space pieces. ----

export const LABEL_TYPE = Object.freeze({
  finding: Object.freeze({ zh: 27, cap: 8.5, pad: 12 }),
  name: Object.freeze({ zh: 20, cap: 7, pad: 9 }),
  cam: Object.freeze({ big: 17, cap: 7, pad: 10 }),
});

/** Label card: black card, a bar in the colour of what it names, one big line, one small spaced English line. */
function drawLabel(c, x, y, lab, col) {
  if (lab.k <= 0) return;
  const T = LABEL_TYPE[lab.size];
  c.save();
  let bigW;
  if (lab.size === 'cam') bigW = strokeWidth(lab.zh, T.big, 0.2);
  else {
    c.font = SANS(T.zh);
    bigW = c.measureText(lab.zh).width;
  }
  const enW = strokeWidth(lab.en, T.cap);
  const bigH = lab.size === 'cam' ? T.big : T.zh;
  const w = Math.max(bigW, enW) + T.pad * 2 + 8;
  const h = bigH + T.cap + T.pad * 2 + 6;
  const k = easeOutCubic(lab.k);
  c.beginPath();
  c.rect(x, y, w * k, h);
  c.clip();
  c.fillStyle = PACK.card;
  c.fillRect(x, y, w, h);
  c.fillStyle = rgb(col);
  c.fillRect(x, y, 5, h);
  if (lab.size === 'cam') drawStroke(c, lab.zh, x + T.pad + 6, y + T.pad - 1, T.big, PACK.white, { weight: 0.17, track: 0.2 });
  else {
    c.font = SANS(T.zh);
    c.textBaseline = 'top';
    c.textAlign = 'left';
    c.fillStyle = PACK.white;
    c.fillText(lab.zh, x + T.pad + 6, y + T.pad - 3);
  }
  drawStroke(c, lab.en, x + T.pad + 7, y + T.pad + bigH + 5, T.cap, rgb(col), { weight: 0.15 });
  c.restore();
}

function drawClock(c, clock, accent) {
  if (!clock) return;
  const x = 26;
  const y = 24;
  c.fillStyle = 'rgba(7,10,12,0.86)';
  c.fillRect(x, y, 226, 36);
  const col = clock.icon === 'pause' ? rgb(accent) : PACK.white;
  c.fillStyle = col;
  const cy = y + 18;
  if (clock.icon === 'pause') {
    c.fillRect(x + 14, cy - 7, 4, 14);
    c.fillRect(x + 22, cy - 7, 4, 14);
  } else if (clock.icon === 'rewind') {
    for (const dx of [0, 10]) {
      c.beginPath();
      c.moveTo(x + 14 + dx, cy);
      c.lineTo(x + 24 + dx, cy - 7);
      c.lineTo(x + 24 + dx, cy + 7);
      c.closePath();
      c.fill();
    }
  } else {
    c.beginPath();
    c.moveTo(x + 14, cy - 7);
    c.lineTo(x + 25, cy);
    c.lineTo(x + 14, cy + 7);
    c.closePath();
    c.fill();
    if (clock.icon === 'slow') drawStroke(c, '1/2', x + 30, cy - 4, 8, col, { weight: 0.16, track: 0.1 });
  }
  drawStroke(c, clock.text, x + 62, cy - 6.5, 13, col, { weight: 0.13, track: 0.2 });
}

function drawStopwatch(c, sw, accent) {
  if (!sw) return;
  const x = 26;
  const y = 66;
  c.fillStyle = 'rgba(7,10,12,0.86)';
  c.fillRect(x, y, 166, 52);
  const col = sw.held ? rgb(accent) : PACK.white;
  const cx = x + 26;
  const cy = y + 27;
  c.strokeStyle = col;
  c.lineWidth = 2.4;
  c.beginPath();
  c.arc(cx, cy, 13, 0, TAU);
  c.stroke();
  c.fillStyle = col;
  c.fillRect(cx - 3, cy - 19, 6, 4);
  const ang = -Math.PI / 2 + (sw.value % 1) * TAU;
  c.beginPath();
  c.moveTo(cx, cy);
  c.lineTo(cx + Math.cos(ang) * 10, cy + Math.sin(ang) * 10);
  c.stroke();
  drawFigures(c, sw.value.toFixed(2), x + 50, y + 39, 30, col);
  drawStroke(c, TEXT.stopUnit, x + 124, y + 25, 9, PACK.grey, { weight: 0.15 });
}

function drawBug(c, mode, p) {
  const x = 968;
  const y = 24;
  const h = 50;
  const yellow = parseHexColor(p.oursColor);
  c.fillStyle = rgb(yellow);
  c.fillRect(x, y, 72, h);
  c.font = BRUSH(32);
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = PACK.ink;
  c.fillText('北冥', x + 36, y + h / 2 + 2);
  c.fillStyle = PACK.solid;
  c.fillRect(x + 72, y, 214, h);
  c.font = SANS(17);
  c.textAlign = 'left';
  c.textBaseline = 'top';
  c.fillStyle = PACK.white;
  c.fillText(TEXT.show, x + 84, y + 6);
  drawStroke(c, TEXT.showEn, x + 128, y + 10, 8, PACK.grey, { weight: 0.15 });
  const modeCol = mode === 'live' ? parseHexColor(p.spaceColor) : mode === 'rep' ? parseHexColor(p.rivalColor) : yellow;
  let mx = x + 84;
  if (mode === 'live') {
    c.fillStyle = rgb(modeCol);
    c.beginPath();
    c.arc(mx + 5, y + 36, 4.5, 0, TAU);
    c.fill();
    mx += 15;
  }
  drawStroke(c, TEXT.modes[mode], mx, y + 31, 9, rgb(modeCol), { weight: 0.16, track: 0.32 });
}

function drawScoreBar(c, st, p) {
  const x = 920;
  const y = 616;
  const h = 48;
  const yellow = parseHexColor(p.oursColor);
  c.fillStyle = PACK.solid;
  c.fillRect(x, y, 334, h);
  c.font = SANS(21);
  c.textBaseline = 'middle';
  c.textAlign = 'left';
  c.fillStyle = PACK.white;
  c.fillText('远航', x + 14, y + h / 2 + 1);
  c.fillStyle = rgb(yellow);
  c.fillRect(x + 66, y + 7, 104, h - 14);
  const g = st.score.roll;
  const oldOurs = g > 0 && g < 0.5 ? st.score.ours - 1 : st.score.ours;
  c.save();
  c.beginPath();
  c.rect(x + 74, y + 7, 30, h - 14);
  c.clip();
  const lift = g > 0 && g < 1 ? Math.sin(g * Math.PI) * -7 : 0;
  drawFigures(c, String(oldOurs), x + 90, y + 35 + lift, 30, PACK.ink, { align: 'center' });
  c.restore();
  c.fillStyle = PACK.ink;
  c.fillRect(x + 109, y + 23, 12, 4);
  drawFigures(c, String(st.score.rival), x + 145, y + 35, 30, PACK.ink, { align: 'center' });
  c.font = SANS(21);
  c.textBaseline = 'middle';
  c.fillStyle = PACK.white;
  c.fillText('导航', x + 182, y + h / 2 + 1);
  c.fillStyle = 'rgba(255,255,255,0.16)';
  c.fillRect(x + 240, y + 10, 2, h - 20);
  drawFigures(c, st.raceClock, x + 256, y + 34, 25, rgb(yellow));
  if (g > 0 && g < 1) {
    c.fillStyle = rgba(yellow, 0.6 * (1 - g));
    c.fillRect(x, y, 334, h);
  }
}

function drawRewind(c, rw) {
  if (!rw) return;
  for (const b of rw.bars) {
    c.fillStyle = `rgba(240,240,236,${b.a.toFixed(3)})`;
    c.fillRect(0, b.y, FRAME[0], b.h);
    c.fillStyle = 'rgba(0,0,0,0.25)';
    c.fillRect(0, b.y + b.h, FRAME[0], 2);
  }
  c.save();
  c.shadowColor = 'rgba(0,0,0,0.6)';
  c.shadowBlur = 10;
  c.fillStyle = PACK.white;
  for (const dx of [0, 38]) {
    c.beginPath();
    c.moveTo(96 + dx, 360);
    c.lineTo(134 + dx, 334);
    c.lineTo(134 + dx, 386);
    c.closePath();
    c.fill();
  }
  c.restore();
  drawStroke(c, TEXT.rewind, 190, 346, 28, PACK.white, { weight: 0.15, track: 0.3 });
}

function drawWipe(c, wipe, p) {
  if (!wipe) return;
  const band = 300;
  const slant = 240;
  const cx = lerp(-band - slant, FRAME[0] + band + slant, wipe.u);
  const quad = [[cx - band / 2, 0], [cx + band / 2 + slant, 0], [cx + band / 2, FRAME[1]], [cx - band / 2 - slant, FRAME[1]]];
  polyPath(c, quad);
  c.closePath();
  c.fillStyle = rgb(parseHexColor(p.oursColor));
  c.fill();
  c.strokeStyle = PACK.ink;
  c.lineWidth = 10;
  for (const [a, b] of [[quad[0], quad[3]], [quad[1], quad[2]]]) {
    c.beginPath();
    c.moveTo(a[0], a[1]);
    c.lineTo(b[0], b[1]);
    c.stroke();
  }
}

function labelOrigin(st, lab) {
  if (lab.at) return lab.at;
  const win = st.windows[lab.win ?? 0];
  const b = boatAt(lab.anchor.boat, win.s);
  const q = windowToScreen(win, [b.x, 0, b.z]);
  if (!q) return [win.rect[0] + 20, 140];
  const [rx, , rw] = win.rect;
  return [clamp(q[0] + lab.anchor.dx, rx + 12, rx + rw - 150), clamp(q[1] + lab.anchor.dy, 120, 560)];
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  let lastFrame = 0;

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const c = ctx2d;
    c.save();
    c.scale(W / FRAME[0], H / FRAME[1]);
    c.fillStyle = '#000';
    c.fillRect(0, 0, FRAME[0], FRAME[1]);
    for (const win of st.windows) drawWindow(c, win, st);
    if (st.view === 'split') {
      c.fillStyle = rgb(parseHexColor(p.oursColor));
      c.fillRect(638, 0, 4, FRAME[1]);
      for (const win of st.windows) {
        const lab = { ...win.camLabel, size: 'cam' };
        drawLabel(c, win.rect[0] + 22, 24, lab, roleRgb(p, lab.role));
      }
    }
    for (const lab of st.labels) {
      const [x, y] = labelOrigin(st, lab);
      drawLabel(c, x, y, lab, roleRgb(p, lab.role));
    }
    drawRewind(c, st.rewind);
    const accent = parseHexColor(p.oursColor);
    drawClock(c, st.clock, accent);
    drawStopwatch(c, st.stopwatch, accent);
    drawBug(c, st.mode, p);
    drawScoreBar(c, st, p);
    if (st.flash > 0.003) {
      c.fillStyle = `rgba(255,255,255,${st.flash.toFixed(3)})`;
      c.fillRect(0, 0, FRAME[0], FRAME[1]);
    }
    drawWipe(c, st.wipe, p);
    c.restore();
  }

  /** Master pass for any RGBA frame: saturation 0.92, a touch of contrast, cool shadows, per-frame grain. */
  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const out = new Uint8ClampedArray(rgba.length);
    const amp = (lastState?.params ?? params).grain * 255;
    const seed = 1009 + lastFrame * 7919;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4) {
        const r = rgba[i];
        const g = rgba[i + 1];
        const b = rgba[i + 2];
        const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const cool = clamp((110 - l) / 110, 0, 1) * 5;
        const n = (hash2d(x, y, seed) - 0.5) * amp;
        out[i] = 128 + (l + (r - l) * 0.92 - 128) * 1.04 - cool + n;
        out[i + 1] = 128 + (l + (g - l) * 0.92 - 128) * 1.04 + n;
        out[i + 2] = 128 + (l + (b - l) * 0.92 - 128) * 1.04 + cool + n;
        out[i + 3] = rgba[i + 3];
      }
    }
    return out;
  }

  return {
    apply(frame, dt = 0) {
      lastState = evaluate(ctx, params, frame, dt).styleState;
      lastFrame = Number.isFinite(frame) ? Math.round(frame) : 0;
      applied = true;
    },
    object: {
      renderCanvas,
      process,
    },
    dispose() {
      lastState = null;
    },
  };
}
