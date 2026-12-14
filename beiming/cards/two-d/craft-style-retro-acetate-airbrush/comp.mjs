// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 cel-anime-80s 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/cel-anime-80s/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/retro-acetate-airbrush · comp side.
// renderCanvas: airbrushed background plates (painted once with an emissive twin, then only slid),
// flat two-tone cels with hard shade / glint crescents and coloured lines, glow taken from the emissive layer only.
// process: the frame played back from videotape on a tube set (chroma bleed, scanlines, grille, phosphor glow,
// corner falloff, signal noise, power-on, tracking roll).
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { evaluate, MARKS } from './evaluate.mjs';

// ---------------------------------------------------------------- design space
const DW = 1280;
const DH = 720;
const HORIZON = 418; // harbour plate horizon (night and dawn share the composition)
const PLATE_W = DW + 240;
const GAZE_W = DW + 80;
const DEEP_H = DH + 96; // breach plate is taller for the tilt
const DEEP_HORIZON = 492;
const WATERLINE = 610; // where the kun breaks the surface, breach plate coords

// ---------------------------------------------------------------- colour helpers
const hexOf = (rgb) => `#${rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('')}`;
const scaleHex = (hex, m) => hexOf(parseHexColor(hex).map((v, i) => v * m[i]));
const mixHex = (a, b, t) => {
  const A = parseHexColor(a);
  const B = parseHexColor(b);
  return hexOf(A.map((v, i) => lerp(v, B[i], t)));
};
const rgba = (hex, a) => {
  const [r, g, b] = parseHexColor(hex);
  return `rgba(${r},${g},${b},${clamp(a, 0, 1).toFixed(3)})`;
};

// Daylight colour model: [fill, shade, glint, line] per material. Every lighting set is derived from it.
const DAYLIGHT = Object.freeze({
  hair: ['#2e4d74', '#1b3052', '#76a8d4', '#13203c'],
  iris: ['#2c9c8e', '#134841', '#a8eed8', '#0c2a26'],
  eyeWhite: ['#fbfaf4', '#cdd1e6', '#ffffff', '#3a3550'],
  hull: ['#95523b', '#63311f', '#d08b63', '#30160d'],
  trim: ['#efe2c2', '#b9a37d', '#fffaf0', '#5b4730'],
  mat: ['#6e5b3f', '#473922', '#9c8762', '#22190c'],
  post: ['#4b3c34', '#2c221d', '#80695b', '#130d0a'],
  kun: ['#31729a', '#1c4768', '#88c9e0', '#0f2b42'],
  belly: ['#dbe7e2', '#99b0b3', '#ffffff', '#3e5963'],
  sheet: ['#c6edf5', '#76bbd2', '#ffffff', '#2d6e89'],
  boot: ['#3b3e4d', '#232530', '#6c7189', '#0d0e13'],
  toggle: ['#a8743f', '#6e4520', '#e0b07a', '#2c1708'],
});
// Skin is set by hand per lighting: multiplying daylight skin turns night faces pink.
const SKIN_BY_LOOK = Object.freeze({
  night: ['#dccbd3', '#8c84b3', '#f3edf4', '#4b2e40'],
  deep: ['#cfdbe3', '#7f8fb4', '#f1fbff', '#3b3050'],
  dawn: ['#ffd8c2', '#d98e8e', '#fff1e2', '#6a3434'],
  backlit: ['#5b4a63', '#3b2f48', '#7a6582', '#22172c'],
});
const LIGHTING = Object.freeze({
  night: { lit: [0.72, 0.77, 1.06], shade: [0.5, 0.54, 0.9], line: [0.72, 0.7, 1.04], accent: [0.96, 0.9, 0.86] },
  deep: { lit: [0.6, 0.82, 1.0], shade: [0.36, 0.5, 0.82], line: [0.55, 0.7, 0.96], accent: [0.9, 0.95, 0.92] },
  dawn: { lit: [1.05, 0.91, 0.83], shade: [0.84, 0.62, 0.76], line: [1.0, 0.8, 0.86], accent: [1.03, 0.96, 0.86] },
  backlit: { lit: [0.34, 0.27, 0.46], shade: [0.22, 0.17, 0.33], line: [0.32, 0.22, 0.44], accent: [0.5, 0.34, 0.36] },
});

/** Derive a lighting set (色指定) from the daylight model: lit/glint, shade and line are scaled separately. */
function inkBook(lookName, accentHex) {
  const L = LIGHTING[lookName];
  const book = {};
  for (const [name, [f, s, g, l]] of Object.entries(DAYLIGHT)) {
    book[name] = { fill: scaleHex(f, L.lit), shade: scaleHex(s, L.shade), glint: scaleHex(g, L.lit), line: scaleHex(l, L.line) };
  }
  const [sf, ss, sg, sl] = SKIN_BY_LOOK[lookName];
  book.skin = { fill: sf, shade: ss, glint: sg, line: sl };
  // The accent (the girl's oilskin) keeps popping in every set: its own gentler scale.
  const a = accentHex;
  book.oilskin = {
    fill: scaleHex(a, L.accent),
    shade: scaleHex(scaleHex(a, [0.8, 0.6, 0.44]), L.accent),
    glint: scaleHex(mixHex(a, '#ffffff', 0.55), L.accent),
    line: scaleHex(scaleHex(a, [0.34, 0.24, 0.16]), L.line),
  };
  book.lash = lookName === 'backlit' ? '#1a1024' : '#120c1e';
  return book;
}

// ---------------------------------------------------------------- offscreen layers
function makeLayer(ref, w, h) {
  const doc = ref?.canvas?.ownerDocument;
  let c = null;
  if (doc && typeof doc.createElement === 'function') {
    c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
  } else if (typeof globalThis.OffscreenCanvas === 'function') {
    c = new globalThis.OffscreenCanvas(w, h);
  }
  if (!c) throw new Error(`${card.id}: no offscreen canvas available on this host`);
  return { c, g: c.getContext('2d', { willReadFrequently: true }), w, h };
}

// ---------------------------------------------------------------- shapes
/**
 * Closed or open outline through mid-points: smooth points act as quadratic controls,
 * points flagged with a third entry 1 are hard corners (hair tips, chins, fin points).
 */
function curvePath(pts, closed = true) {
  const P = new globalThis.Path2D();
  const n = pts.length;
  if (n < 2) return P;
  const mid = (a, b) => [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
  const step = (p, to) => {
    if (p[2]) {
      P.lineTo(p[0], p[1]);
      P.lineTo(to[0], to[1]);
    } else P.quadraticCurveTo(p[0], p[1], to[0], to[1]);
  };
  if (closed) {
    const s = pts[0][2] ? pts[0] : mid(pts[n - 1], pts[0]);
    P.moveTo(s[0], s[1]);
    for (let i = pts[0][2] ? 1 : 0; i < n; i++) step(pts[i], mid(pts[i], pts[(i + 1) % n]));
    if (pts[0][2]) P.lineTo(pts[0][0], pts[0][1]);
    P.closePath();
  } else {
    P.moveTo(pts[0][0], pts[0][1]);
    if (n === 2) P.lineTo(pts[1][0], pts[1][1]);
    for (let i = 1; i < n - 1; i++) step(pts[i], i === n - 2 ? pts[n - 1] : mid(pts[i], pts[i + 1]));
  }
  return P;
}

function ovalPath(cx, cy, rx, ry, rot = 0) {
  const P = new globalThis.Path2D();
  P.ellipse(cx, cy, rx, ry, rot, 0, TAU);
  return P;
}

/** A tapered lock (hair, water sheet, splash spike): bent spine from root to a sharp tip. */
function lockPoints(x0, y0, x1, y1, width, bend = 0, steps = 6) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const cx = (x0 + x1) * 0.5 - (dy / len) * bend * len;
  const cy = (y0 + y1) * 0.5 + (dx / len) * bend * len;
  const a = [];
  const b = [];
  for (let i = 0; i < steps; i++) {
    const u = i / steps;
    const px = (1 - u) * (1 - u) * x0 + 2 * u * (1 - u) * cx + u * u * x1;
    const py = (1 - u) * (1 - u) * y0 + 2 * u * (1 - u) * cy + u * u * y1;
    const tx = 2 * (1 - u) * (cx - x0) + 2 * u * (x1 - cx);
    const ty = 2 * (1 - u) * (cy - y0) + 2 * u * (y1 - cy);
    const tl = Math.hypot(tx, ty) || 1;
    const half = width * 0.5 * Math.pow(1 - u, 0.7);
    a.push([px - (ty / tl) * half, py + (tx / tl) * half]);
    b.push([px + (ty / tl) * half, py - (tx / tl) * half]);
  }
  return [...a, [x1, y1, 1], ...b.reverse()];
}

const FAR = 1e5;
/** Everything except P moved by (dx, dy): clipping to it inside P leaves the crescent on the far side. */
function outsideShifted(P, dx, dy) {
  const Q = new globalThis.Path2D();
  Q.rect(-FAR, -FAR, 2 * FAR, 2 * FAR);
  Q.addPath(P, { a: 1, b: 0, c: 0, d: 1, e: dx, f: dy });
  return Q;
}

/**
 * One cel: flat fill, a hard shade crescent away from the key light, a hard glint crescent toward it,
 * optional rim crescent and hand-placed shapes, then the coloured line. No gradients inside.
 * o.key: offset toward the key light in current units.
 */
function paintCel(g, P, ink, o = {}) {
  const key = o.key ?? [-5, -4];
  g.fillStyle = ink.fill;
  g.fill(P);
  g.save();
  g.clip(P);
  if (!o.flat) {
    g.save();
    g.clip(outsideShifted(P, key[0], key[1]), 'evenodd');
    g.fillStyle = ink.shade;
    g.fill(P);
    g.restore();
  }
  if (o.shades) {
    g.fillStyle = ink.shade;
    for (const s of o.shades) g.fill(s);
  }
  const gk = o.glint ?? 0.45;
  if (gk > 0 && !o.flat) {
    g.save();
    g.clip(outsideShifted(P, -key[0] * gk, -key[1] * gk), 'evenodd');
    g.fillStyle = ink.glint;
    g.fill(P);
    g.restore();
  }
  if (o.glints) {
    g.fillStyle = ink.glint;
    for (const s of o.glints) g.fill(s);
  }
  if (o.rim) {
    g.save();
    g.clip(outsideShifted(P, o.rim.off[0], o.rim.off[1]), 'evenodd');
    g.fillStyle = o.rim.color;
    g.fill(P);
    g.restore();
  }
  g.restore();
  if (o.lw !== 0) {
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.strokeStyle = ink.line;
    g.lineWidth = o.lw ?? 1.6;
    g.stroke(P);
  }
  return P;
}

function strokeLine(g, pts, color, lw) {
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.strokeStyle = color;
  g.lineWidth = lw;
  g.stroke(curvePath(pts, false));
}

/** Airbrush spot: soft-edged ellipse, used only on painted plates and the one painted still. */
function spray(g, x, y, rx, ry, color, alpha, core = 0.15) {
  if (alpha <= 0.002 || rx <= 0 || ry <= 0) return;
  g.save();
  g.translate(x, y);
  g.scale(1, ry / rx);
  const gr = g.createRadialGradient(0, 0, rx * core, 0, 0, rx);
  gr.addColorStop(0, rgba(color, alpha));
  gr.addColorStop(0.55, rgba(color, alpha * 0.42));
  gr.addColorStop(1, rgba(color, 0));
  g.fillStyle = gr;
  g.fillRect(-rx, -rx, rx * 2, rx * 2);
  g.restore();
}

function vertical(g, x, y, w, h, stops) {
  const gr = g.createLinearGradient(0, y, 0, y + h);
  for (const [o, c] of stops) gr.addColorStop(o, c);
  g.fillStyle = gr;
  g.fillRect(x, y, w, h);
}

// ---------------------------------------------------------------- painted plates
const HARBOR_LOOKS = Object.freeze({
  night: {
    sky: [[0, '#070a24'], [0.42, '#16164b'], [0.72, '#3b2064'], [0.9, '#7c3170'], [1, '#c4567b']],
    cloud: '#271b4c', cloudLit: '#c65b8a', stars: 1, moon: true,
    land: ['#1e1739', '#0b0a1c'], town: ['#2b2049', '#110e25'],
    windows: ['#ffd46e', '#ffb24a', '#ffe9a8', '#9ff0ff'], windowRate: 0.42, lampsLit: true,
    sea: [[0, '#3a2160'], [0.2, '#1e1848'], [1, '#06071a']], ripple: '#05061a', lighthouse: true,
  },
  dawn: {
    sky: [[0, '#26427c'], [0.36, '#5d6aab'], [0.64, '#c78ba7'], [0.86, '#ffbf8e'], [1, '#fff0c8']],
    cloud: '#8875a8', cloudLit: '#ffcf98', stars: 0.12, moon: false,
    land: ['#4b3868', '#2a2047'], town: ['#5b4576', '#2f2449'],
    windows: ['#ffe3a2'], windowRate: 0.06, lampsLit: false,
    sea: [[0, '#e4a78f'], [0.16, '#8a73a6'], [1, '#262859']], ripple: '#1d1d48', lighthouse: false,
  },
});

function paintStars(g, glow, w, h, density, seed) {
  const n = Math.round(150 * density);
  for (let i = 0; i < n; i++) {
    const x = hash1d(i, seed) * w;
    const y = Math.pow(hash1d(i, seed + 1), 1.6) * h;
    const s = 0.6 + hash1d(i, seed + 2) * 1.4;
    const a = 0.35 + hash1d(i, seed + 3) * 0.65;
    for (const c of [g, glow]) {
      c.fillStyle = `rgba(255,248,236,${a.toFixed(3)})`;
      c.fillRect(x, y, s, s);
    }
    if (hash1d(i, seed + 4) > 0.93) {
      for (const c of [g, glow]) {
        c.fillStyle = 'rgba(255,250,240,0.55)';
        c.fillRect(x - 4, y + s * 0.5 - 0.5, 8 + s, 1);
        c.fillRect(x + s * 0.5 - 0.5, y - 4, 1, 8 + s);
      }
    }
  }
}

/** Long airbrushed cloud banks: soft bodies, then lit undersides painted only onto the bodies. */
function paintCloudBank(ref, g, w, h, banks, body, lit) {
  const tmp = makeLayer(ref, Math.ceil(w * ref.__k), Math.ceil(h * ref.__k));
  const t = tmp.g;
  t.setTransform(ref.__k, 0, 0, ref.__k, 0, 0);
  for (const [cx, cy, span, seed] of banks) {
    for (let j = 0; j < 7; j++) {
      const x = cx + (hash1d(j, seed) - 0.5) * span;
      const y = cy + (hash1d(j, seed + 1) - 0.5) * 16;
      const rx = span * (0.18 + hash1d(j, seed + 2) * 0.22);
      const ry = 9 + hash1d(j, seed + 3) * 16;
      spray(t, x, y, rx, ry, body, 0.9, 0.55);
    }
  }
  t.globalCompositeOperation = 'source-atop';
  for (const [cx, cy, span, seed] of banks) {
    for (let j = 0; j < 7; j++) {
      const x = cx + (hash1d(j, seed) - 0.5) * span;
      const y = cy + (hash1d(j, seed + 1) - 0.5) * 16;
      const rx = span * (0.18 + hash1d(j, seed + 2) * 0.22);
      const ry = 9 + hash1d(j, seed + 3) * 16;
      spray(t, x, y + ry * 0.55, rx * 0.85, ry * 0.5, lit, 0.75, 0.3);
    }
  }
  g.drawImage(tmp.c, 0, 0, w, h);
}

function paintHarbourTown(g, glow, look) {
  let x = 520;
  let i = 0;
  while (x < PLATE_W + 30) {
    const bw = 30 + Math.floor(hash1d(i, 71) * 64);
    const tall = x > 880 && x < 1130 ? 34 : 0;
    const bh = 16 + Math.floor(hash1d(i, 73) * 56) + tall;
    const top = HORIZON - bh;
    vertical(g, x, top, bw, bh, [[0, look.town[0]], [1, look.town[1]]]);
    if (hash1d(i, 79) > 0.62) {
      g.fillStyle = look.town[0];
      g.beginPath();
      g.moveTo(x - 4, top);
      g.lineTo(x + bw * 0.5, top - 11);
      g.lineTo(x + bw + 4, top);
      g.fill();
    }
    for (let wy = top + 5; wy < HORIZON - 6; wy += 9) {
      for (let wx = x + 4; wx < x + bw - 5; wx += 8) {
        if (hash2d(wx, wy, 83) < look.windowRate) {
          const col = look.windows[Math.floor(hash2d(wx, wy, 89) * look.windows.length)];
          for (const c of [g, glow]) {
            c.fillStyle = col;
            c.fillRect(wx, wy, 4, 5);
          }
        }
      }
    }
    x += bw + (hash1d(i, 97) < 0.3 ? 7 : 0);
    i++;
  }
  // Harbour crane (A-frame and boom) and a temple roof against the sky.
  g.strokeStyle = look.town[0];
  g.lineWidth = 4;
  g.beginPath();
  g.moveTo(680, HORIZON);
  g.lineTo(705, HORIZON - 96);
  g.lineTo(730, HORIZON);
  g.moveTo(705, HORIZON - 96);
  g.lineTo(800, HORIZON - 112);
  g.moveTo(705, HORIZON - 96);
  g.lineTo(668, HORIZON - 84);
  g.stroke();
  for (const c of [g, glow]) {
    c.fillStyle = look.lampsLit ? '#ff5a4a' : '#8a5060';
    c.beginPath();
    c.arc(800, HORIZON - 113, 2.6, 0, TAU);
    c.fill();
  }
  g.fillStyle = look.town[0];
  const roof = curvePath([[1150, HORIZON - 62, 1], [1196, HORIZON - 80], [1214, HORIZON - 92, 1], [1232, HORIZON - 80], [1278, HORIZON - 62, 1], [1214, HORIZON - 70]]);
  g.fill(roof);
  g.fillRect(1166, HORIZON - 66, 96, 30);
  if (look.lampsLit) {
    for (let lx = 530; lx < PLATE_W; lx += 38) {
      for (const c of [g, glow]) {
        c.fillStyle = '#ffe2a0';
        c.beginPath();
        c.arc(lx + hash1d(lx, 5) * 10, HORIZON - 3, 1.7, 0, TAU);
        c.fill();
      }
    }
  }
}

function paintHeadland(g, glow, look) {
  const land = curvePath([[-20, HORIZON + 2, 1], [-20, HORIZON - 60], [60, HORIZON - 78], [150, HORIZON - 100], [235, HORIZON - 96], [320, HORIZON - 58], [400, HORIZON - 20], [460, HORIZON + 2, 1]]);
  const gr = g.createLinearGradient(0, HORIZON - 100, 0, HORIZON);
  gr.addColorStop(0, look.land[0]);
  gr.addColorStop(1, look.land[1]);
  g.fillStyle = gr;
  g.fill(land);
  g.save();
  g.clip(land);
  spray(g, 170, HORIZON - 96, 150, 18, look.sky[3][1], 0.35, 0.2);
  g.restore();
  // lighthouse
  const tower = curvePath([[193, HORIZON - 96, 1], [197, HORIZON - 158, 1], [207, HORIZON - 158, 1], [211, HORIZON - 96, 1]]);
  g.fillStyle = scaleHex('#dcd6ea', look.lighthouse ? [0.6, 0.6, 0.85] : [0.75, 0.62, 0.78]);
  g.fill(tower);
  g.fillStyle = scaleHex('#b03a4a', look.lighthouse ? [0.6, 0.6, 0.85] : [0.7, 0.6, 0.75]);
  g.fillRect(194, HORIZON - 128, 16, 8);
  g.fillRect(195, HORIZON - 146, 14, 7);
  g.fillStyle = look.land[1];
  g.fillRect(193, HORIZON - 172, 18, 4);
  g.fillRect(195, HORIZON - 168, 14, 10);
  for (const c of [g, glow]) {
    c.fillStyle = look.lighthouse ? '#fff1b8' : '#9a8aa8';
    c.fillRect(197, HORIZON - 167, 10, 8);
  }
}

/** Flipped, streaked copy of the band above the horizon, darkened with ripple bands. */
function paintReflection(ref, target, source, look, isGlow) {
  const k = ref.__k;
  const band = 230;
  const flip = makeLayer(ref, Math.ceil(PLATE_W * k), Math.ceil(band * k));
  flip.g.setTransform(1, 0, 0, -1, 0, flip.h);
  flip.g.drawImage(source, 0, Math.floor((HORIZON - band) * k), flip.w, flip.h, 0, 0, flip.w, flip.h);
  target.save();
  for (let i = 0; i < 8; i++) {
    target.globalAlpha = isGlow ? 0.2 : 0.16;
    target.drawImage(flip.c, (i % 2 ? 2 : -2), HORIZON + i * 4, PLATE_W, band * 1.3);
  }
  target.globalAlpha = 1;
  // ripple bands: broken dark dashes, thicker and sparser toward the viewer
  target.fillStyle = isGlow ? 'rgba(0,0,0,0.7)' : rgba(look.ripple, 0.42);
  let row = 0;
  for (let y = HORIZON + 2; y < DH; row++) {
    const d = (y - HORIZON) / (DH - HORIZON);
    const th = 1 + d * 4;
    for (let x = -hash1d(row, 33) * 120; x < PLATE_W; ) {
      const run = 60 + hash2d(row, Math.floor(x), 35) * 320;
      target.fillRect(x, y, run, th);
      x += run + 8 + hash2d(row, Math.floor(x), 37) * 60;
    }
    y += th + 2 + d * 9 + hash1d(Math.floor(y), 31) * 3;
  }
  target.restore();
}

function paintHarbourPlate(ref, lookName) {
  const look = HARBOR_LOOKS[lookName];
  const k = ref.__k;
  const colour = makeLayer(ref, Math.ceil(PLATE_W * k), Math.ceil(DH * k));
  const glow = makeLayer(ref, colour.w, colour.h);
  const g = colour.g;
  const e = glow.g;
  g.setTransform(k, 0, 0, k, 0, 0);
  e.setTransform(k, 0, 0, k, 0, 0);
  e.fillStyle = '#000';
  e.fillRect(0, 0, PLATE_W, DH);
  vertical(g, 0, 0, PLATE_W, HORIZON, look.sky);
  paintStars(g, e, PLATE_W, HORIZON - 40, look.stars, 401);
  if (look.moon) {
    spray(g, 252, 118, 150, 150, '#a58ad0', 0.35, 0.1);
    spray(e, 252, 118, 120, 120, '#c8b4ff', 0.25, 0.1);
    for (const c of [g, e]) {
      c.fillStyle = '#fff6dc';
      c.beginPath();
      c.arc(252, 118, 34, 0, TAU);
      c.fill();
    }
    g.save();
    g.beginPath();
    g.arc(252, 118, 34, 0, TAU);
    g.clip();
    spray(g, 240, 108, 12, 9, '#d9cfb2', 0.7, 0.4);
    spray(g, 266, 130, 9, 7, '#d9cfb2', 0.6, 0.4);
    spray(g, 270, 104, 6, 5, '#d9cfb2', 0.5, 0.4);
    g.restore();
  } else {
    spray(g, 760, HORIZON, 520, 170, '#ffe2a6', 0.55, 0.05);
    spray(e, 760, HORIZON, 360, 110, '#ffcf8a', 0.35, 0.05);
  }
  const banks = lookName === 'night'
    ? [[520, 82, 520, 11], [1150, 140, 640, 13], [260, 250, 560, 17], [980, 300, 700, 19], [1420, 230, 420, 23]]
    : [[520, 90, 560, 11], [1160, 150, 660, 13], [250, 255, 560, 17], [960, 310, 720, 19], [1430, 240, 440, 23]];
  paintCloudBank(ref, g, PLATE_W, DH, banks, look.cloud, look.cloudLit);
  paintHeadland(g, e, look);
  paintHarbourTown(g, e, look);
  g.fillStyle = rgba(look.sky[4][1], 0.7);
  g.fillRect(0, HORIZON - 1, PLATE_W, 1.5);
  vertical(g, 0, HORIZON, PLATE_W, DH - HORIZON, look.sea);
  paintReflection(ref, g, colour.c, look, false);
  paintReflection(ref, e, glow.c, look, true);
  return { colour, glow, look };
}

function paintGazePlate(ref) {
  const k = ref.__k;
  const colour = makeLayer(ref, Math.ceil(GAZE_W * k), Math.ceil(DH * k));
  const glow = makeLayer(ref, colour.w, colour.h);
  const g = colour.g;
  const e = glow.g;
  g.setTransform(k, 0, 0, k, 0, 0);
  e.setTransform(k, 0, 0, k, 0, 0);
  e.fillStyle = '#000';
  e.fillRect(0, 0, GAZE_W, DH);
  vertical(g, 0, 0, GAZE_W, DH, [[0, '#0b0a28'], [0.5, '#1c1650'], [0.82, '#2c2060'], [1, '#18264e']]);
  spray(g, 900, 380, 700, 120, '#5a2f78', 0.45, 0.1);
  const tints = ['#ffcf6e', '#ff8fb8', '#7ce8ff', '#b79bff', '#ffb066'];
  for (let i = 0; i < 30; i++) {
    const x = 520 + hash1d(i, 211) * (GAZE_W - 520);
    const y = 180 + hash1d(i, 213) * 330;
    const r = 16 + Math.pow(hash1d(i, 217), 2) * 48;
    const col = tints[i % tints.length];
    const a = 0.16 + hash1d(i, 219) * 0.3;
    for (const [c, m] of [[g, 1], [e, 0.8]]) {
      c.fillStyle = rgba(col, a * m);
      c.beginPath();
      c.arc(x, y, r, 0, TAU);
      c.fill();
      c.strokeStyle = rgba(mixHex(col, '#ffffff', 0.4), Math.min(1, a * 1.5 * m));
      c.lineWidth = 1.5;
      c.stroke();
    }
  }
  return { colour, glow };
}

function paintDeepPlate(ref) {
  const k = ref.__k;
  const colour = makeLayer(ref, Math.ceil(DW * k), Math.ceil(DEEP_H * k));
  const glow = makeLayer(ref, colour.w, colour.h);
  const g = colour.g;
  const e = glow.g;
  g.setTransform(k, 0, 0, k, 0, 0);
  e.setTransform(k, 0, 0, k, 0, 0);
  e.fillStyle = '#000';
  e.fillRect(0, 0, DW, DEEP_H);
  vertical(g, 0, 0, DW, DEEP_HORIZON, [[0, '#050822'], [0.45, '#0f1a48'], [0.8, '#183f6c'], [1, '#2f7a92']]);
  paintStars(g, e, DW, DEEP_HORIZON - 80, 0.8, 503);
  paintCloudBank(ref, g, DW, DEEP_H, [[300, 120, 560, 31], [980, 200, 640, 37], [520, 330, 760, 41]], '#16224f', '#58d6e8');
  const land = curvePath([[-10, DEEP_HORIZON + 1, 1], [-10, DEEP_HORIZON - 26], [90, DEEP_HORIZON - 40], [210, DEEP_HORIZON - 22], [300, DEEP_HORIZON + 1, 1]]);
  g.fillStyle = '#0c1430';
  g.fill(land);
  vertical(g, 0, DEEP_HORIZON, DW, DEEP_H - DEEP_HORIZON, [[0, '#1d4f78'], [0.3, '#0f2a52'], [1, '#050a22']]);
  spray(g, 690, WATERLINE - 10, 520, 120, '#43e2ff', 0.55, 0.08);
  spray(g, 690, WATERLINE - 10, 250, 60, '#d8fbff', 0.6, 0.1);
  spray(e, 690, WATERLINE - 10, 420, 100, '#43e2ff', 0.45, 0.08);
  spray(e, 690, WATERLINE - 10, 200, 46, '#e8fdff', 0.55, 0.1);
  for (let y = DEEP_HORIZON + 3; y < DEEP_H; ) {
    const d = (y - DEEP_HORIZON) / (DEEP_H - DEEP_HORIZON);
    const th = 1 + d * 4;
    g.fillStyle = 'rgba(4,10,34,0.45)';
    g.fillRect(0, y, DW, th);
    e.fillStyle = 'rgba(0,0,0,0.5)';
    e.fillRect(0, y, DW, th);
    y += th + 3 + d * 10 + hash1d(Math.floor(y), 47) * 3;
  }
  return { colour, glow };
}

// ---------------------------------------------------------------- cels
/** Side-view skiff with a woven canopy, a bow lantern and the girl in her oilskin. Returns the lantern position. */
function drawSkiff(g, x, y, roll, book, st, rim, lanternLit) {
  g.save();
  g.translate(x, y);
  g.rotate(roll);
  // reflection broken into ripple strips
  g.save();
  const strips = new globalThis.Path2D();
  for (let sy = 4; sy < 70; sy += 5) strips.rect(-150 + ((sy / 5) % 2) * 4, sy, 300, 2.6);
  g.clip(strips);
  g.scale(1, -0.55);
  g.fillStyle = 'rgba(8,6,20,0.45)';
  g.fill(curvePath([[-124, -34, 1], [-60, -20], [20, -22], [96, -30], [134, -50, 1], [118, -10], [20, 6], [-116, 4]]));
  g.fillRect(-96, -82, 104, 60);
  g.restore();

  const k = [-3.2, -2.6];
  const hull = curvePath([[-124, -34, 1], [-60, -22], [20, -24], [96, -32], [134, -50, 1], [120, -20], [96, 2], [20, 14], [-80, 12], [-116, -2]]);
  paintCel(g, hull, book.hull, { key: k, rim, lw: 1.7 });
  paintCel(g, curvePath([[-122, -33, 1], [-60, -24], [20, -26], [96, -34], [131, -48, 1], [125, -41], [96, -27], [20, -19], [-60, -16], [-118, -24, 1]]), book.trim, { key: k, glint: 0, lw: 1.2 });
  strokeLine(g, [[-110, -4], [0, 4], [110, -6]], book.hull.line, 1.1);
  const canopy = curvePath([[-96, -26, 1], [-102, -54], [-80, -76], [-40, -82], [0, -76], [14, -54], [10, -26, 1]]);
  paintCel(g, canopy, book.mat, { key: k, rim, lw: 1.6 });
  for (const sx of [-70, -44, -18]) strokeLine(g, [[sx - 6, -30], [sx - 2, -66], [sx + 6, -78]], book.mat.line, 1);
  // lantern pole and lantern
  strokeLine(g, [[104, -32], [114, -80], [122, -118]], book.post.line, 2.6);
  strokeLine(g, [[122, -118], [128, -104]], book.post.line, 1);
  const lantern = ovalPath(128, -92, 9, 12);
  paintCel(g, lantern, lanternLit
    ? { fill: '#ffb066', shade: '#ff7a3a', glint: '#fff1c4', line: '#5b1b0d' }
    : { fill: '#b8604a', shade: '#7a3426', glint: '#e09a70', line: '#3a120a' }, { key: [-2, -2], lw: 1.2 });
  g.fillStyle = '#2a140c';
  g.fillRect(122, -106, 12, 3);
  g.fillRect(122, -81, 12, 3);

  // the girl, seated, facing the open sea (right)
  const wind = [0, 1.5, 3, 1.5][st.flutter];
  const tail = curvePath(lockPoints(33, -97, 8 - wind, -94 + wind * 0.6, 8, 0.18, 5));
  paintCel(g, tail, book.hair, { key: [-2, -2], rim, lw: 1.1 });
  paintCel(g, curvePath([[26, -82], [36, -84], [40, -72], [26, -70, 1]]), book.oilskin, { key: [-2, -2], lw: 1.1 });
  const coat = curvePath([[8, -24, 1], [10, -50], [20, -68], [36, -76], [50, -70], [56, -54], [70, -46], [86, -36], [88, -24, 1]]);
  paintCel(g, coat, book.oilskin, { key: [-3, -2.5], rim, lw: 1.4 });
  strokeLine(g, [[48, -66], [56, -50], [74, -40]], book.oilskin.line, 1);
  paintCel(g, curvePath([[76, -31], [92, -31], [97, -24, 1], [75, -23, 1]]), book.boot, { key: [-2, -2], lw: 1.1 });
  paintCel(g, curvePath([[37, -80], [46, -80], [46, -72], [37, -72]]), book.skin, { flat: true, lw: 0.9 });
  const face = curvePath([[38, -99], [50, -99], [56, -91], [60, -86, 1], [56, -84], [57, -80], [51, -75, 1], [42, -76], [37, -85]]);
  paintCel(g, face, book.skin, { key: [-2, -1.6], rim, lw: 1 });
  const hair = curvePath([[30, -93], [34, -103], [46, -107], [56, -102], [55, -96], [49, -97], [45, -92], [42, -85], [40, -77, 1], [35, -83], [30, -75, 1], [28, -85]]);
  paintCel(g, hair, book.hair, { key: [-2, -2], rim, lw: 1.1 });
  strokeLine(g, [[51, -91], [55, -90]], book.lash, 1.6);
  g.restore();

  const c = Math.cos(roll);
  const s = Math.sin(roll);
  return [x + 128 * c + 92 * s, y + 128 * s - 92 * c];
}

function drawPosts(g, camX, factor, book, rim) {
  for (const [base, top, i] of [[1230, 338, 0], [1470, 300, 1]]) {
    const x = base - camX * factor;
    if (x < -80 || x > DW + 80) continue;
    const post = curvePath([[x - 25, DH + 10, 1], [x - 27, top + 14], [x - 20, top, 1], [x + 22, top - 6, 1], [x + 27, top + 12], [x + 25, DH + 10, 1]]);
    paintCel(g, post, book.post, { key: [-6, -4], rim, lw: 2, shades: [curvePath([[x - 30, top + 60], [x + 30, top + 48], [x + 30, top + 64], [x - 30, top + 78]])] });
    strokeLine(g, [[x - 27, top + 70], [x - 140, top + 118 + i * 10], [x - 260, top + 64]], '#120c18', 3);
  }
}

/** The kun: a whale-fish body built along a bent spine, with a wing-like pectoral fin. Returns its paths. */
function kunBody(ox, oy, scale = 1) {
  const T = [ox - 470 * scale, oy + 390 * scale];
  const C = [ox - 130 * scale, oy + 20 * scale];
  const Hd = [ox + 250 * scale, oy - 10 * scale];
  const maxW = 220 * scale;
  const at = (s) => {
    const a = (1 - s) * (1 - s);
    const b = 2 * s * (1 - s);
    const c = s * s;
    const px = a * T[0] + b * C[0] + c * Hd[0];
    const py = a * T[1] + b * C[1] + c * Hd[1];
    const tx = 2 * (1 - s) * (C[0] - T[0]) + 2 * s * (Hd[0] - C[0]);
    const ty = 2 * (1 - s) * (C[1] - T[1]) + 2 * s * (Hd[1] - C[1]);
    const tl = Math.hypot(tx, ty) || 1;
    return { x: px, y: py, nx: ty / tl, ny: -tx / tl };
  };
  const width = (s) => (s < 0.72 ? 0.2 + 0.8 * Math.pow(s / 0.72, 0.75) : Math.sqrt(Math.max(0, 1 - Math.pow((s - 0.72) / 0.28, 2)))) * maxW;
  const back = [];
  const belly = [];
  const N = 26;
  for (let i = 0; i <= N; i++) {
    const s = i / N;
    const p = at(s);
    const w = width(s);
    back.push([p.x + p.nx * w * 0.52, p.y + p.ny * w * 0.52]);
    belly.push([p.x - p.nx * w * 0.48, p.y - p.ny * w * 0.48]);
  }
  const body = curvePath([...back, ...belly.reverse()]);
  const bellyBand = [];
  const inner = [];
  for (let i = 6; i <= N - 1; i++) {
    const s = i / N;
    const p = at(s);
    const w = width(s);
    bellyBand.push([p.x - p.nx * w * 0.5, p.y - p.ny * w * 0.5]);
    inner.push([p.x - p.nx * w * 0.08, p.y - p.ny * w * 0.08]);
  }
  const bellyPath = curvePath([...bellyBand, ...inner.reverse()]);
  const grooves = [0.3, 0.2, 0.12].map((d) => {
    const pts = [];
    for (let i = 8; i <= N - 3; i++) {
      const p = at(i / N);
      const w = width(i / N);
      pts.push([p.x - p.nx * w * d - p.nx * w * 0.08, p.y - p.ny * w * d - p.ny * w * 0.08]);
    }
    return pts;
  });
  const r0 = at(0.6);
  const w0 = width(0.6);
  const root = [r0.x - r0.nx * w0 * 0.18, r0.y - r0.ny * w0 * 0.18];
  const fin = curvePath([
    root, [root[0] + 40 * scale, root[1] - 30 * scale], [root[0] - 120 * scale, root[1] - 150 * scale],
    [root[0] - 300 * scale, root[1] - 190 * scale, 1], [root[0] - 250 * scale, root[1] - 130 * scale],
    [root[0] - 268 * scale, root[1] - 92 * scale, 1], [root[0] - 200 * scale, root[1] - 70 * scale],
    [root[0] - 214 * scale, root[1] - 34 * scale, 1], [root[0] - 140 * scale, root[1] - 20 * scale],
    [root[0] - 120 * scale, root[1] + 14 * scale, 1], [root[0] - 40 * scale, root[1] + 30 * scale],
  ]);
  const eyeP = at(0.88);
  const eye = [eyeP.x + eyeP.nx * width(0.88) * 0.06, eyeP.y + eyeP.ny * width(0.88) * 0.06];
  const mouth = [0.985, 0.94, 0.86, 0.8].map((s) => {
    const p = at(s);
    const w = width(s);
    return [p.x - p.nx * w * 0.16, p.y - p.ny * w * 0.16];
  });
  const spots = [];
  for (let i = 0; i < 11; i++) {
    const s = 0.32 + i * 0.05;
    const p = at(s);
    const w = width(s);
    spots.push([p.x + p.nx * w * 0.2, p.y + p.ny * w * 0.2, (3 + (i % 3) * 1.8) * scale, i % 2]);
  }
  const ridges = [];
  for (let i = 0; i < 5; i++) {
    const s = 0.34 + i * 0.09;
    const p = at(s);
    const w = width(s);
    const bx = p.x + p.nx * w * 0.5;
    const by = p.y + p.ny * w * 0.5;
    ridges.push(curvePath([[bx - p.ny * 14 * scale, by + p.nx * 14 * scale], [bx + p.nx * 22 * scale, by + p.ny * 22 * scale, 1], [bx + p.ny * 14 * scale, by - p.nx * 14 * scale]]));
  }
  return { at, width, body, bellyPath, grooves, fin, eye, mouth, spots, ridges };
}

function drawKun(g, K, book, o) {
  const key = o.key;
  for (const r of K.ridges) paintCel(g, r, book.kun, { key, lw: 1.6, rim: o.rim });
  paintCel(g, K.body, book.kun, { key, rim: o.rim, lw: 2.2, shades: o.bands });
  g.save();
  g.clip(K.body);
  paintCel(g, K.bellyPath, book.belly, { key, lw: 1.2 });
  for (const gp of K.grooves) strokeLine(g, gp, book.belly.line, 1.2);
  g.restore();
  for (const [sx, sy, r, warm] of K.spots) {
    g.fillStyle = warm ? '#ffe08a' : '#a8fbff';
    g.beginPath();
    g.arc(sx, sy, r, 0, TAU);
    g.fill();
  }
  strokeLine(g, K.mouth, book.kun.line, 2.2);
  g.fillStyle = '#f6fbff';
  g.beginPath();
  g.ellipse(K.eye[0], K.eye[1], 7, 6, 0, 0, TAU);
  g.fill();
  g.fillStyle = '#0b1a2a';
  g.beginPath();
  g.arc(K.eye[0] + 1.5, K.eye[1], 4, 0, TAU);
  g.fill();
  g.fillStyle = '#ffffff';
  g.fillRect(K.eye[0] - 1, K.eye[1] - 3, 2, 2);
  paintCel(g, K.fin, book.kun, { key, rim: o.rim, lw: 2 });
}

/** Close-up of the girl in 3/4 view facing right: 80s head construction in head units (crown −1, chin +1). */
function drawBust(g, st, book, U, cx, cy, rimColor, rimAmt) {
  g.save();
  g.translate(cx, cy);
  g.scale(U, U);
  const px = 1 / U;
  const key = [-5 * px, -4 * px];
  const rim = rimAmt > 0.12 ? { color: rimColor, off: [-3.2 * px, -1.6 * px] } : null;
  const sway = [0, 1, 2, 1][st.flutter];
  const w = (i) => -0.022 * sway * (1 + (i % 3) * 0.4);

  // back hair mass with uneven sharp tips blown left by the sea wind
  const back = curvePath([
    [-0.05, -1.14], [0.5, -1.05], [0.82, -0.7], [0.9, -0.25], [0.84, 0.18], [0.76, 0.44, 1], [0.64, 0.2], [0.58, -0.05],
    [0.0, 0.3], [-0.3, 0.9], [-0.42 + w(0), 1.2, 1], [-0.55, 0.98], [-0.74 + w(1), 1.26, 1], [-0.86, 0.98],
    [-1.04 + w(2), 1.12, 1], [-1.06, 0.8], [-1.22 + w(3), 0.66, 1], [-1.13, 0.3], [-1.18, -0.1], [-1.06, -0.6], [-0.62, -1.0],
  ]);
  paintCel(g, back, book.hair, { key, rim, lw: 1.8 * px });
  // hood bunched behind the collar
  paintCel(g, curvePath([[-1.25, 1.52], [-1.1, 1.08], [-0.76, 0.98], [-0.52, 1.3]]), book.oilskin, { key, lw: 2 * px });
  // coat
  const coat = curvePath([[-1.6, 2.7, 1], [-1.52, 1.86], [-1.24, 1.44], [-0.62, 1.24], [-0.3, 1.2], [0.2, 1.22], [0.76, 1.38], [1.2, 1.74], [1.36, 2.7, 1]]);
  paintCel(g, coat, book.oilskin, {
    key, rim, lw: 2.2 * px,
    shades: [curvePath([[-0.62, 1.32], [0.62, 1.34], [0.4, 1.52], [-0.4, 1.5]]), curvePath([[0.7, 1.9], [1.0, 1.84], [1.2, 2.7, 1], [0.86, 2.7, 1]])],
  });
  strokeLine(g, [[0.04, 1.42], [0.1, 2.0], [0.14, 2.7]], book.oilskin.line, 1.8 * px);
  for (const [tx, ty] of [[0.16, 1.72], [0.2, 2.1]]) {
    strokeLine(g, [[tx - 0.12, ty], [tx - 0.02, ty + 0.02]], book.toggle.line, 1.6 * px);
    paintCel(g, ovalPath(tx, ty, 0.07, 0.025, -0.1), book.toggle, { key, lw: 1.2 * px });
  }
  // neck with the jaw's cast shadow
  paintCel(g, curvePath([[-0.38, 0.5], [0.06, 0.7], [0.14, 1.0], [0.16, 1.34], [-0.36, 1.38], [-0.42, 0.95]]), book.skin, {
    key, lw: 1.3 * px, glint: 0,
    shades: [curvePath([[-0.44, 0.55], [0.12, 0.84], [0.16, 1.02], [-0.42, 0.96]])],
  });
  // turned-up collar
  paintCel(g, curvePath([[-0.72, 1.3], [-0.58, 0.92], [-0.32, 0.98], [-0.12, 1.32, 1], [-0.36, 1.46]]), book.oilskin, { key, rim, lw: 2 * px });
  paintCel(g, curvePath([[0.0, 1.32, 1], [0.22, 1.0], [0.5, 1.02], [0.64, 1.32], [0.3, 1.47]]), book.oilskin, { key, rim, lw: 2 * px });

  // face: long egg, soft-point chin, cheekbone turn on the far side
  // fringe locks: [root x, root y, tip x, tip y, width, bend]; one longer strand falls between the eyes
  const fringe = [
    [-0.58, -0.62, -0.62, -0.18, 0.26, 0.1],
    [-0.4, -0.7, -0.38, -0.27, 0.32, -0.08],
    [-0.2, -0.72, -0.16, -0.31, 0.3, 0.06],
    [-0.02, -0.72, 0.11, -0.07, 0.24, -0.07],
    [0.18, -0.7, 0.25, -0.33, 0.29, 0.08],
    [0.36, -0.66, 0.43, -0.27, 0.27, -0.06],
    [0.52, -0.6, 0.6, -0.35, 0.2, 0.05],
  ];
  const bangTips = fringe.map(([, , tx, ty]) => [tx, ty]);
  const fringeShadow = curvePath([
    [-0.66, -0.4], ...bangTips.map(([x, y], i) => [x, y + (i % 2 ? 0.07 : 0.1), 1]), [0.62, -0.4], [0.62, -0.7], [-0.66, -0.7],
  ]);
  const face = curvePath([
    [-0.6, -0.42], [-0.66, 0.05], [-0.6, 0.46], [-0.4, 0.78], [-0.08, 0.96], [0.17, 1.0, 1], [0.38, 0.82], [0.52, 0.56],
    [0.6, 0.3], [0.64, 0.07, 1], [0.56, -0.06], [0.61, -0.27], [0.53, -0.65], [0.05, -0.86], [-0.46, -0.74],
  ]);
  paintCel(g, face, book.skin, { key, rim: rim ? { color: mixHex(rimColor, book.skin.fill, 0.45), off: rim.off } : null, lw: 1.4 * px, shades: [fringeShadow] });
  paintCel(g, curvePath([[-0.56, -0.06], [-0.72, -0.12], [-0.8, 0.08], [-0.72, 0.3], [-0.56, 0.28]]), book.skin, { key, lw: 1.3 * px });
  strokeLine(g, [[-0.6, 0.02], [-0.7, 0.06], [-0.66, 0.2]], book.skin.line, 1.1 * px);
  // one flat blush layer
  g.fillStyle = rgba('#ff8f9f', 0.22);
  g.fill(ovalPath(-0.27, 0.4, 0.12, 0.045));
  g.fill(ovalPath(0.47, 0.37, 0.06, 0.035));

  // eyes: almond, near the vertical middle; far eye foreshortened
  const lift = st.eyeStage === 2 ? -0.06 : st.eyeStage === 1 ? -0.03 : 0;
  const irisK = st.eyeStage === 2 ? 0.86 : 1;
  const eyes = [
    { c: [-0.21, 0.11], inner: [0.0, 0.14], outer: [-0.42, 0.1], top: [[-0.1, 0.0], [-0.26, -0.03]], bot: [[-0.3, 0.22], [-0.12, 0.23]], iris: [-0.13, 0.1, 0.085, 0.135], flick: -1 },
    { c: [0.41, 0.11], inner: [0.27, 0.14], outer: [0.55, 0.1], top: [[0.33, 0.02], [0.46, -0.01]], bot: [[0.5, 0.2], [0.36, 0.22]], iris: [0.45, 0.1, 0.06, 0.13], flick: 1 },
  ];
  const EYE_SCALE = 1.24;
  for (const e of eyes) {
    const [ix, iy] = e.inner;
    const [ox, oy] = e.outer;
    g.save();
    g.translate(e.c[0], e.c[1]);
    g.scale(EYE_SCALE, EYE_SCALE);
    g.translate(-e.c[0], -e.c[1]);
    if (st.eyeStage === -1) {
      const midX = (ix + ox) * 0.5;
      strokeLine(g, [[ix, iy - 0.01], [midX, iy + 0.07], [ox, oy]], book.lash, 0.034);
      strokeLine(g, [[ox, oy], [ox + e.flick * 0.07, oy - 0.04]], book.lash, 0.024);
      g.restore();
      continue;
    }
    const top = e.top.map(([x, y]) => [x, y + lift]);
    const white = curvePath([[ix, iy, 1], ...top, [ox, oy, 1], ...e.bot]);
    g.fillStyle = book.eyeWhite.fill;
    g.fill(white);
    g.save();
    g.clip(white);
    g.fillStyle = book.eyeWhite.shade;
    g.fill(curvePath([[ix, iy - 0.2], ...top.map(([x, y]) => [x, y + 0.05]), [ox, oy - 0.2]]));
    const [cxI, cyI, rx0, ry0] = e.iris;
    const rx = rx0 * irisK;
    const ry = ry0 * irisK;
    g.fillStyle = book.iris.fill;
    g.fill(ovalPath(cxI, cyI, rx, ry));
    g.fillStyle = book.iris.shade;
    g.save();
    g.clip(ovalPath(cxI, cyI, rx, ry));
    g.fillRect(cxI - rx, cyI - ry, rx * 2, ry * 0.62);
    g.fillStyle = book.iris.glint;
    g.fill(ovalPath(cxI, cyI + ry * 0.62, rx * 0.72, ry * 0.36));
    g.restore();
    g.fillStyle = book.iris.line;
    g.fill(ovalPath(cxI, cyI + 0.01, rx * 0.46, ry * 0.5));
    g.fillStyle = '#ffffff';
    g.fill(ovalPath(cxI - rx * 0.38, cyI - ry * 0.36, rx * 0.4, ry * 0.26));
    g.fill(ovalPath(cxI + rx * 0.4, cyI + ry * 0.42, rx * 0.17, ry * 0.12));
    if (st.eyeStage === 2) {
      g.fillRect(cxI - rx * 0.38 - 0.003, cyI - ry * 0.36 - 0.06, 0.006, 0.12);
      g.fillRect(cxI - rx * 0.38 - 0.06, cyI - ry * 0.36 - 0.003, 0.12, 0.006);
    }
    g.restore();
    // thick upper lash line with an outward flick, two separate lashes, a thin lower lid, the crease
    strokeLine(g, [[ix, iy - 0.005], ...top, [ox, oy]], book.lash, 0.036);
    g.fillStyle = book.lash;
    g.fill(curvePath([[ox, oy, 1], [ox + e.flick * 0.1, oy - 0.1 + lift * 0.5, 1], [ox - e.flick * 0.05, oy - 0.05 + lift, 1]]));
    for (const [d, h] of [[0.06, 0.08], [0.13, 0.1]]) {
      const bx = ox - e.flick * d;
      const by = oy - 0.07 + lift;
      strokeLine(g, [[bx, by], [bx + e.flick * 0.06, by - h]], book.lash, 0.014);
    }
    strokeLine(g, [[ox - e.flick * 0.04, oy + 0.07], [(ix + ox) * 0.5, iy + 0.11]], book.skin.line, 0.012);
    strokeLine(g, [[ix - e.flick * 0.06, iy - 0.18 + lift], [(ix + ox) * 0.5, iy - 0.2 + lift], [ox + e.flick * 0.02, oy - 0.15 + lift]], book.skin.line, 0.01);
    g.restore();
  }
  // long thin brows, raised in awe
  const browUp = st.eyeStage === 2 ? -0.05 : 0;
  g.fillStyle = book.hair.line;
  g.fill(curvePath(lockPoints(0.0, -0.25 + browUp, -0.5, -0.17 + browUp, 0.036, 0.06, 5)));
  g.fill(curvePath(lockPoints(0.27, -0.27 + browUp, 0.58, -0.19 + browUp, 0.032, -0.05, 5)));
  // nose: one shadow plane and one stroke
  g.fillStyle = book.skin.shade;
  g.fill(curvePath([[0.27, 0.22, 1], [0.35, 0.43, 1], [0.26, 0.44, 1]]));
  strokeLine(g, [[0.35, 0.43], [0.29, 0.47]], book.skin.line, 0.014);
  // mouth
  if (st.mouth === 'open') {
    paintCel(g, ovalPath(0.17, 0.68, 0.05, 0.045), { fill: '#7d2a3a', shade: '#5a1c2a', glint: '#a84a5a', line: book.skin.line }, { key, lw: 1.2 * px });
    strokeLine(g, [[0.13, 0.76], [0.21, 0.76]], rgba(book.skin.line, 0.5), 0.01);
  } else {
    strokeLine(g, [[0.07, 0.69], [0.16, 0.67], [0.25, 0.665]], book.skin.line, 0.016);
    strokeLine(g, [[0.13, 0.74], [0.2, 0.735]], rgba(book.skin.line, 0.45), 0.01);
  }

  // crown with the angel ring, fringe locks with sharp uneven tips, side locks framing the face
  const ring = curvePath([
    [-0.58, -0.7], [-0.12, -0.99], [0.52, -0.84],
    [0.44, -0.74, 1], [0.34, -0.8, 1], [0.24, -0.72, 1], [0.1, -0.79, 1], [-0.02, -0.7, 1], [-0.16, -0.77, 1], [-0.3, -0.66, 1], [-0.44, -0.72, 1], [-0.56, -0.6, 1],
  ]);
  paintCel(g, curvePath([[-0.68, -0.48], [-0.64, -0.92], [-0.2, -1.14], [0.32, -1.09], [0.64, -0.78], [0.66, -0.44], [0.4, -0.58], [0.0, -0.66], [-0.4, -0.58]]), book.hair, { key, rim, glints: [ring], lw: 1.8 * px });
  for (const i of [0, 6, 1, 5, 2, 4, 3]) {
    const [rx, ry, tx, ty, wd, bend] = fringe[i];
    paintCel(g, curvePath(lockPoints(rx, ry, tx + w(i) * 0.4, ty, wd, bend, 6)), book.hair, { key, rim, lw: 1.7 * px });
  }
  for (const [x0, y0, x1, y1, wd, bend] of [[-0.55, -0.62, -0.66, 0.66, 0.2, 0.06], [-0.44, -0.55, -0.5, 0.36, 0.14, 0.05], [0.56, -0.56, 0.67, 0.28, 0.14, -0.05]]) {
    paintCel(g, curvePath(lockPoints(x0, y0, x1 + w(3), y1, wd, bend, 7)), book.hair, { key, rim, lw: 1.6 * px });
  }
  g.restore();
}

// ---------------------------------------------------------------- scene helpers
function flushCels(kit) {
  const { g, cel, glow } = kit;
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.drawImage(cel.c, 0, 0);
  g.restore();
  // stamp the cel silhouettes out of the emissive layer so glow never bleeds through characters
  glow.g.save();
  glow.g.setTransform(1, 0, 0, 1, 0, 0);
  glow.g.globalCompositeOperation = 'destination-out';
  glow.g.drawImage(cel.c, 0, 0, glow.w, glow.h);
  // holes must be black, not transparent: the tinted wide bloom would otherwise fill them with its tint
  glow.g.globalCompositeOperation = 'destination-over';
  glow.g.fillStyle = '#000';
  glow.g.fillRect(0, 0, glow.w, glow.h);
  glow.g.restore();
  cel.g.save();
  cel.g.setTransform(1, 0, 0, 1, 0, 0);
  cel.g.clearRect(0, 0, cel.w, cel.h);
  cel.g.restore();
}

function bloom(kit, gain) {
  if (gain <= 0) return;
  const { g, glow, haze, mist, W, H } = kit;
  for (const [L, blur] of [[haze, 2], [mist, 5]]) {
    L.g.save();
    L.g.setTransform(1, 0, 0, 1, 0, 0);
    L.g.clearRect(0, 0, L.w, L.h);
    // shortcut: relies on canvas filter blur (Chromium); elsewhere the downscale alone softens it, upgrade with a manual box blur if a host lacks it
    if ('filter' in L.g) L.g.filter = `blur(${blur}px)`;
    L.g.drawImage(glow.c, 0, 0, L.w, L.h);
    if ('filter' in L.g) L.g.filter = 'none';
    L.g.restore();
  }
  // the widest bloom is tinted toward red-orange (halation)
  mist.g.save();
  mist.g.globalCompositeOperation = 'multiply';
  mist.g.fillStyle = '#ff9a66';
  mist.g.fillRect(0, 0, mist.w, mist.h);
  mist.g.restore();
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'lighter';
  g.globalAlpha = clamp(0.8 * gain, 0, 1);
  g.drawImage(haze.c, 0, 0, W, H);
  g.globalAlpha = clamp(0.75 * gain, 0, 1);
  g.drawImage(mist.c, 0, 0, W, H);
  g.restore();
}

function addGlow(kit, fn) {
  const e = kit.glow.g;
  e.save();
  e.setTransform(kit.k * 0.25, 0, 0, kit.k * 0.25, 0, 0);
  e.globalCompositeOperation = 'lighter';
  fn(e);
  e.restore();
}

function slidePlate(kit, plate, x, y, width, height) {
  kit.g.drawImage(plate.colour.c, x, y, width, height);
  kit.glow.g.save();
  kit.glow.g.setTransform(kit.k * 0.25, 0, 0, kit.k * 0.25, 0, 0);
  kit.glow.g.drawImage(plate.glow.c, x, y, width, height);
  kit.glow.g.restore();
}

function lighthouseBeam(g, x, y, ang, alpha) {
  g.save();
  g.translate(x, y);
  g.rotate(ang);
  const gr = g.createLinearGradient(0, 0, 900, 0);
  gr.addColorStop(0, rgba('#fff4c8', alpha));
  gr.addColorStop(1, rgba('#fff4c8', 0));
  g.fillStyle = gr;
  g.beginPath();
  g.moveTo(0, -3);
  g.lineTo(900, -46);
  g.lineTo(900, 46);
  g.lineTo(0, 3);
  g.fill();
  g.restore();
}

function seaGlints(g, st, xs, colour, alpha) {
  for (let i = 0; i < 46; i++) {
    const col = xs[i % xs.length];
    const x = col + (hash2d(i, st.frame, 61) - 0.5) * 70;
    const y = HORIZON + 8 + Math.pow(hash1d(i, 67), 1.3) * (DH - HORIZON - 20);
    const len = 6 + hash2d(i, st.frame, 71) * 18;
    g.fillStyle = rgba(colour, alpha * (0.4 + hash2d(i, st.frame, 73) * 0.6));
    g.fillRect(x - len * 0.5, y, len, 1.4);
  }
}

function speedRays(g, st, cx, cy, colour, alpha, thick) {
  g.save();
  g.fillStyle = rgba(colour, alpha);
  for (let i = 0; i < 64; i++) {
    const a = hash2d(i, st.frame, 101) * TAU;
    const r0 = 210 + hash2d(i, st.frame, 103) * 160;
    const half = (0.004 + hash2d(i, st.frame, 107) * 0.01) * thick;
    g.beginPath();
    g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    g.lineTo(cx + Math.cos(a - half) * 1600, cy + Math.sin(a - half) * 1600);
    g.lineTo(cx + Math.cos(a + half) * 1600, cy + Math.sin(a + half) * 1600);
    g.fill();
  }
  g.restore();
}

function lensFlare(g, sx, sy, amt) {
  g.save();
  g.globalCompositeOperation = 'lighter';
  // anamorphic streak
  const gr = g.createLinearGradient(sx - 700, 0, sx + 700, 0);
  gr.addColorStop(0, 'rgba(255,190,140,0)');
  gr.addColorStop(0.5, rgba('#fff0d0', 0.55 * amt));
  gr.addColorStop(1, 'rgba(255,190,140,0)');
  g.fillStyle = gr;
  g.fillRect(sx - 700, sy - 2, 1400, 4);
  // star-burst
  g.strokeStyle = rgba('#fff6e0', 0.32 * amt);
  g.lineWidth = 1.4;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU + 0.13;
    const len = 60 + hash1d(i, 131) * 90;
    g.beginPath();
    g.moveTo(sx, sy);
    g.lineTo(sx + Math.cos(a) * len, sy + Math.sin(a) * len);
    g.stroke();
  }
  // hexagonal ghosts along the line through frame centre
  const tints = ['#b49cff', '#7fe0d8', '#ffc27a', '#ff9ec8'];
  [0.55, 1.15, 1.45, 1.9].forEach((t, i) => {
    const x = lerp(sx, DW * 0.5, t);
    const y = lerp(sy, DH * 0.5, t);
    const r = [16, 46, 24, 66][i];
    g.fillStyle = rgba(tints[i], 0.06 * amt);
    g.beginPath();
    for (let j = 0; j < 6; j++) {
      const a = (j / 6) * TAU + 0.26;
      if (j === 0) g.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
      else g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    }
    g.fill();
  });
  g.restore();
}

function starGlint(g, x, y, size, alpha) {
  if (alpha <= 0.01) return;
  g.save();
  g.globalCompositeOperation = 'lighter';
  g.fillStyle = rgba('#ffffff', alpha);
  for (const [w, h] of [[size, size * 0.09], [size * 0.09, size]]) {
    g.beginPath();
    g.moveTo(x - w, y);
    g.lineTo(x, y - h);
    g.lineTo(x + w, y);
    g.lineTo(x, y + h);
    g.fill();
  }
  spray(g, x, y, size * 0.35, size * 0.35, '#ffffff', alpha * 0.8, 0.2);
  g.restore();
}

// ---------------------------------------------------------------- shots
function shotHarbour(kit, st, p) {
  const { g } = kit;
  const book = inkBook('night', p.accentColor);
  const plate = kit.plates.night;
  slidePlate(kit, plate, -st.camX, 0, PLATE_W, DH);
  const beamAng = Math.PI - 0.05 + Math.sin(st.t * 1.25) * 0.42;
  const lx = 202 - st.camX;
  const ly = HORIZON - 163;
  g.save();
  g.globalCompositeOperation = 'lighter';
  lighthouseBeam(g, lx, ly, beamAng + Math.PI, 0.13);
  seaGlints(g, st, [700 - st.camX, 960 - st.camX, 1180 - st.camX, 252 - st.camX], '#ffd98a', 0.55);
  g.restore();
  const rim = { color: '#8fd8ff', off: [3, 2] };
  const lantern = drawSkiff(kit.cel.g, 410, 566 + st.bob, st.roll, book, st, rim, true);
  drawPosts(kit.cel.g, st.camX, 2.2, book, { color: '#b49cff', off: [3.5, 1] });
  flushCels(kit);
  addGlow(kit, (e) => {
    spray(e, lantern[0], lantern[1], 46, 46, '#ffb066', 0.9, 0.2);
    lighthouseBeam(e, lx, ly, beamAng + Math.PI, 0.35);
  });
  // lantern light on the water (on ones)
  g.save();
  g.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 9; i++) {
    const yy = 590 + i * 9;
    const ww = 10 + hash2d(i, st.frame, 151) * 22;
    g.fillStyle = rgba('#ffb066', 0.5 - i * 0.045);
    g.fillRect(lantern[0] - ww * 0.5 + (hash2d(i, st.frame, 157) - 0.5) * 10, yy, ww, 1.6);
  }
  g.restore();
}

function shotGaze(kit, st, p) {
  const { g } = kit;
  const book = inkBook('night', p.accentColor);
  slidePlate(kit, kit.plates.gaze, -st.camX, 0, GAZE_W, DH);
  spray(g, 1120, 790, 760, 420, '#3fe0ff', 0.5 * st.seaGlow, 0.1);
  addGlow(kit, (e) => spray(e, 1120, 790, 640, 360, '#3fe0ff', 0.55 * st.seaGlow, 0.1));
  const rimColor = mixHex('#7fe9ff', '#ffffff', 0.15);
  drawBust(kit.cel.g, st, book, 168, 470, 318, rimColor, st.seaGlow);
  // move light, not drawings: bands sweep up across the held cel
  const c = kit.cel.g;
  c.save();
  c.globalCompositeOperation = 'source-atop';
  for (const v of st.bands) {
    const y = v * DH;
    c.fillStyle = rgba('#6fe9ff', 0.17 * st.seaGlow);
    c.beginPath();
    c.moveTo(0, y + 140);
    c.lineTo(DW, y - 120);
    c.lineTo(DW, y - 64);
    c.lineTo(0, y + 196);
    c.fill();
  }
  c.restore();
  flushCels(kit);
}

function shotBreach(kit, st, p) {
  const { g } = kit;
  const book = inkBook('deep', p.accentColor);
  const plate = kit.plates.deep;
  const oy = -st.camY;
  slidePlate(kit, plate, 0, oy, DW, DEEP_H);
  const sink = (1 - st.rise) * 420;
  const K = kunBody(830, 300 + oy + sink, 1);
  const rim = { color: '#d9ccff', off: [0, 3.5] };
  const bands = [curvePath([[K.at(0.5).x - 60, K.at(0.5).y - 120], [K.at(0.5).x + 40, K.at(0.5).y - 140], [K.at(0.5).x + 70, K.at(0.5).y + 20], [K.at(0.5).x - 20, K.at(0.5).y + 40]])];
  drawKun(kit.cel.g, K, book, { key: [0, 9], rim, bands });
  if (st.harmony) {
    // the one painted still: airbrush gradients inside the cel at the peak
    const c = kit.cel.g;
    c.save();
    c.clip(K.body);
    spray(c, 640, 600 + oy, 460, 230, '#5fe6ff', 0.3, 0.1);
    spray(c, 880, 150 + oy, 420, 150, '#0c0630', 0.35, 0.1);
    c.restore();
  }
  flushCels(kit);
  // the sea in front of the body: the plate again, below a swelling waterline
  const wl = WATERLINE + oy;
  const front = new globalThis.Path2D();
  front.moveTo(-10, DH + 20);
  for (let x = -10; x <= DW + 10; x += 20) {
    const swell = Math.exp(-Math.pow((x - 560) / 260, 2)) * 26 * (0.4 + st.rise * 0.6);
    front.lineTo(x, wl - swell + Math.sin(x * 0.03 + st.celTick * 0.9) * 4);
  }
  front.lineTo(DW + 10, DH + 20);
  front.closePath();
  g.save();
  g.clip(front);
  g.drawImage(plate.colour.c, 0, oy, DW, DEEP_H);
  g.restore();
  kit.glow.g.save();
  kit.glow.g.setTransform(kit.k * 0.25, 0, 0, kit.k * 0.25, 0, 0);
  kit.glow.g.clip(front);
  kit.glow.g.drawImage(plate.glow.c, 0, oy, DW, DEEP_H);
  kit.glow.g.restore();
  // splash crown, sheets running off the back, drops on held drawings
  const cel = kit.cel.g;
  const sheetK = [0, -5];
  // splash crown: spikes leaning away from where the body enters, foam lumps at their feet
  const centre = 520;
  for (let i = 0; i < 14; i++) {
    const x = 300 + i * 34 + hash1d(i, 171) * 18;
    const away = (x - centre) / 240;
    const h = (34 + Math.pow(hash1d(i, 173), 1.5) * 130 * (1 - Math.min(0.7, Math.abs(away) * 0.5))) * (0.45 + st.rise * 0.55);
    paintCel(cel, curvePath(lockPoints(x, wl + 8, x + away * h * 0.7 + (hash1d(i, 177) - 0.5) * 16, wl - h, 16 + hash1d(i, 179) * 14, (i % 2 ? 0.14 : -0.14), 5)), book.sheet, { key: sheetK, lw: 1.3 });
  }
  const foam = [];
  for (let i = 0; i <= 18; i++) {
    const x = 280 + i * 28;
    foam.push([x, wl + 10 + (i % 2 ? 6 : 0)]);
  }
  for (let i = 18; i >= 0; i--) {
    const x = 280 + i * 28;
    foam.push([x, wl - 6 - hash1d(i, 187) * 14, i % 3 === 0 ? 1 : 0]);
  }
  paintCel(cel, curvePath(foam), book.sheet, { key: sheetK, lw: 1.3 });
  if (st.rise > 0.5) {
    // thin streams running off the back along the flank
    for (let i = 0; i < 5; i++) {
      const s = 0.42 + i * 0.1;
      const pt = K.at(s);
      const w = K.width(s);
      const x0 = pt.x + pt.nx * w * 0.5;
      const y0 = pt.y + pt.ny * w * 0.5;
      const len = w * (0.55 + hash1d(i, 181) * 0.35);
      paintCel(cel, curvePath(lockPoints(x0, y0 + 2, x0 - pt.nx * len - 14, y0 - pt.ny * len, 9 + (i % 2) * 3, 0.16, 5)), book.sheet, { key: sheetK, glint: 0.3, lw: 1 });
    }
    const tick = st.celTick;
    for (let i = 0; i < 22; i++) {
      const x = 420 + hash1d(i, 191) * 560;
      const fall = ((tick * 9 + hash1d(i, 193) * 300) % 300);
      const y = 120 + oy + hash1d(i, 197) * 200 + fall;
      if (y > wl) continue;
      paintCel(cel, ovalPath(x, y, 4 + (i % 3), 7 + (i % 3) * 1.5), book.sheet, { key: [0, -2], lw: 1 });
    }
  }
  flushCels(kit);
  addGlow(kit, (e) => {
    for (const [sx, sy, r, warm] of K.spots) {
      e.fillStyle = warm ? '#ffd27a' : '#8ff8ff';
      e.beginPath();
      e.arc(sx, sy, r * 2.4, 0, TAU);
      e.fill();
    }
  });
}

function shotDawn(kit, st, p) {
  const { g } = kit;
  const back = inkBook('backlit', p.accentColor);
  const plate = kit.plates.dawn;
  slidePlate(kit, plate, -st.camX, 0, PLATE_W, DH);
  const sunX = 790 - st.camX;
  const sunY = HORIZON + 46 - st.sunUp * 120;
  g.save();
  g.beginPath();
  g.rect(0, 0, DW, HORIZON);
  g.clip();
  spray(g, sunX, sunY, 150, 150, '#ffd9a0', 0.55, 0.1);
  g.fillStyle = '#fff6dc';
  g.beginPath();
  g.arc(sunX, sunY, 44, 0, TAU);
  g.fill();
  g.restore();
  g.save();
  g.globalCompositeOperation = 'lighter';
  seaGlints(g, st, [sunX, sunX - 20, sunX + 24], '#ffe2a8', 0.8);
  g.restore();
  // the far kun surfacing on held drawings, a spout over its back
  const kx = 1010 - st.camX * 0.7 - st.kunGlide * 10;
  const ky = HORIZON + 18;
  const warmRim = { color: '#ffc27e', off: [3, 1.5] };
  const c = kit.cel.g;
  // long low back with a dorsal ridge, tail fluke raised at the far end, foam ring where it breaks the water
  const backArc = curvePath([[kx - 150, ky + 5, 1], [kx - 100, ky - 14], [kx - 20, ky - 27], [kx + 60, ky - 21], [kx + 112, ky + 5, 1]]);
  paintCel(c, backArc, back.kun, { key: [4, -3], rim: warmRim, lw: 1.4 });
  paintCel(c, curvePath([[kx - 34, ky - 24], [kx - 20, ky - 40, 1], [kx - 6, ky - 27]]), back.kun, { key: [4, -3], rim: warmRim, lw: 1.2 });
  const fluke = curvePath([
    [kx - 182, ky + 5, 1], [kx - 188, ky - 22], [kx - 196, ky - 40], [kx - 238, ky - 56, 1], [kx - 210, ky - 46],
    [kx - 192, ky - 46, 1], [kx - 176, ky - 62], [kx - 150, ky - 74, 1], [kx - 172, ky - 42], [kx - 166, ky + 5, 1],
  ]);
  paintCel(c, fluke, back.kun, { key: [4, -3], rim: warmRim, lw: 1.3 });
  const foamInk = { fill: '#ffe9cf', shade: '#e0b49a', glint: '#ffffff', line: '#8a6070' };
  for (let i = 0; i < 9; i++) {
    const x0 = kx - 250 + i * 44 + hash1d(i, 211) * 12;
    paintCel(c, ovalPath(x0, ky + 6, 16 + hash1d(i, 213) * 10, 3.2), foamInk, { flat: true, lw: 1 });
  }
  const puff = [0, 1, 2, 1][st.flutter] * 3;
  for (let i = 0; i < 5; i++) {
    const a = -2.0 + i * 0.2;
    const len = 62 + (i % 2) * 20 + puff;
    paintCel(c, curvePath(lockPoints(kx + 38, ky - 24, kx + 38 + Math.cos(a) * len, ky - 24 + Math.sin(a) * len, 12, i % 2 ? 0.12 : -0.12, 5)),
      foamInk, { key: [3, -2], lw: 1.1 });
  }
  const lantern = drawSkiff(c, 410, 566 + st.bob, st.roll, back, st, warmRim, true);
  drawPosts(c, st.camX, 2.2, back, warmRim);
  flushCels(kit);
  addGlow(kit, (e) => {
    spray(e, sunX, Math.min(sunY, HORIZON), 110, 70, '#ffe7b0', 0.6, 0.15);
    spray(e, lantern[0], lantern[1], 30, 30, '#ffb066', 0.45, 0.2);
    if (st.titleOn) {
      e.font = '400 190px "MaShanZheng"';
      e.textAlign = 'center';
      e.textBaseline = 'alphabetic';
      e.fillStyle = '#ff7cc0';
      e.fillText(st.title || '北冥', DW * 0.5, 232);
    }
  });
  kit.sun = [sunX, Math.min(sunY, HORIZON - 4)];
}

// ---------------------------------------------------------------- overlays
function chromeTitle(kit, st) {
  if (!st.titleOn || !st.title) return;
  const { g, title } = kit;
  const t = title.g;
  t.save();
  t.setTransform(1, 0, 0, 1, 0, 0);
  t.clearRect(0, 0, title.w, title.h);
  t.setTransform(kit.k, 0, 0, kit.k, 0, 0);
  t.font = '400 190px "MaShanZheng"';
  t.textAlign = 'center';
  t.textBaseline = 'alphabetic';
  const x = DW * 0.5;
  const y = 232;
  t.lineJoin = 'round';
  t.strokeStyle = '#120c2c';
  t.lineWidth = 18;
  t.strokeText(st.title, x, y);
  t.strokeStyle = '#ff6fb5';
  t.lineWidth = 6;
  t.strokeText(st.title, x, y);
  const gr = t.createLinearGradient(0, y - 165, 0, y + 18);
  gr.addColorStop(0, '#1d5f8e');
  gr.addColorStop(0.4, '#a8e6ff');
  gr.addColorStop(0.5, '#ffffff');
  gr.addColorStop(0.515, '#3a2466');
  gr.addColorStop(0.72, '#c963a6');
  gr.addColorStop(1, '#ffd98c');
  t.fillStyle = gr;
  t.fillText(st.title, x, y);
  if (st.sweep > 0 && st.sweep < 1) {
    t.globalCompositeOperation = 'source-atop';
    const bx = lerp(360, 920, st.sweep);
    t.fillStyle = 'rgba(255,255,255,0.75)';
    t.beginPath();
    t.moveTo(bx - 20, y - 190);
    t.lineTo(bx + 24, y - 190);
    t.lineTo(bx - 36, y + 30);
    t.lineTo(bx - 80, y + 30);
    t.fill();
  }
  t.restore();
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.drawImage(title.c, 0, 0);
  g.restore();
  starGlint(g, x + 150, y - 150, 46, st.glint);
}

function tapeOsd(g, st) {
  if (!st.osd) return;
  g.save();
  g.shadowColor = 'rgba(10,6,24,0.85)';
  g.shadowOffsetX = 2;
  g.shadowOffsetY = 2;
  g.fillStyle = '#f2f4f2';
  g.beginPath();
  g.moveTo(56, 42);
  g.lineTo(56, 64);
  g.lineTo(74, 53);
  g.closePath();
  g.fill();
  g.font = '500 30px "Barlow"';
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  g.fillText(st.osd, 86, 64);
  g.restore();
}

function tapeSubtitle(g, st) {
  if (!st.subtitle) return;
  g.save();
  g.font = '500 40px "NotoSansSC"';
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  g.lineJoin = 'round';
  const x = DW * 0.5;
  const y = DH - 64;
  g.fillStyle = 'rgba(8,4,20,0.55)';
  g.fillText(st.subtitle, x + 3, y + 4);
  g.strokeStyle = '#1a1030';
  g.lineWidth = 9;
  g.strokeText(st.subtitle, x, y);
  g.fillStyle = '#fff09c';
  g.fillText(st.subtitle, x, y);
  g.restore();
}

function impactOverlay(kit, st) {
  const { g } = kit;
  if (st.impact === 'flash') {
    g.fillStyle = st.frame === MARKS.flash ? 'rgba(255,255,255,0.94)' : 'rgba(250,252,255,0.7)';
    g.fillRect(0, 0, DW, DH);
  } else if (st.impact === 'invert') {
    g.fillStyle = '#f3eee0';
    g.fillRect(0, 0, DW, DH);
    speedRays(g, st, 700, 340, '#151028', 0.92, 3);
    const K = kunBody(830, 300 - st.camY, 1);
    g.fillStyle = '#151028';
    g.fill(K.body);
    g.fill(K.fin);
    g.fillRect(0, WATERLINE - st.camY, DW, DH);
  }
}

// ---------------------------------------------------------------- tape + tube pass
let NOISE = null;
function noiseTable() {
  if (!NOISE) {
    NOISE = new Float32Array(65536);
    for (let i = 0; i < 65536; i++) NOISE[i] = hash2d(i & 255, i >> 8, 7919);
  }
  return NOISE;
}

/** Power-on: dot, then a line, then the picture opening vertically. Returns [visible 0..1, white mix 0..1]. */
function powerMask(x, y, w, h, frame) {
  const cx = w * 0.5;
  const cy = h * 0.5;
  const s = h / 720;
  if (frame <= 2) {
    const r = (3 + frame * 5) * s + 1;
    return Math.hypot(x - cx, y - cy) <= r ? [1, 0.95] : [0, 0];
  }
  if (frame <= 5) {
    const hw = (w * 0.5 * (frame - 2)) / 3;
    const hh = Math.max(1, 2 * s);
    return Math.abs(x - cx) <= hw && Math.abs(y - cy) <= hh ? [1, 0.85] : [0, 0];
  }
  const open = Math.pow((frame - 5) / (MARKS.warmUp - 5), 1.4);
  const hh = Math.max(1, h * 0.5 * open);
  if (Math.abs(y - cy) > hh) return [0, 0];
  return [1, 0.55 * (1 - open)];
}

function tapeAndTube(src, w, h, st, p) {
  const out = new Uint8ClampedArray(src.length);
  const NT = noiseTable();
  const f = st.frame;
  const R = p.chromaBleedPx;
  const crShift = Math.min(2, R);
  const depth = p.scanlineDepth;
  const warming = f < MARKS.warmUp;

  const rowShift = new Int32Array(h);
  const rowHiss = new Float32Array(h);
  let hop = 0;
  if (st.tapeRoll > 0) {
    const centre = h * (1.15 - 1.3 * st.tapeRoll);
    const half = Math.max(2, h * 0.075);
    for (let y = 0; y < h; y++) {
      const d = Math.abs(y - centre) / half;
      if (d < 1) {
        const e = 1 - d;
        rowShift[y] = Math.round((hash1d(y, f * 7 + 3) - 0.3) * w * 0.05 * e);
        rowHiss[y] = e * (0.3 + 0.7 * hash1d(y, f * 11 + 5));
      }
    }
    if (st.tapeRoll > 0.4 && st.tapeRoll < 0.7) hop = Math.max(1, Math.round(h * 0.005));
  }

  const yA = new Float32Array(w);
  const sY = new Float64Array(w + 1);
  const sB = new Float64Array(w + 1);
  const sR = new Float64Array(w + 1);
  const ux2 = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const u = ((x + 0.5) / w) * 2 - 1;
    ux2[x] = u * u;
  }

  for (let y = 0; y < h; y++) {
    const sy = Math.min(h - 1, y + hop);
    const row = sy * w;
    const sh = rowShift[y];
    for (let x = 0; x < w; x++) {
      let sx = x - sh;
      if (sx < 0) sx = 0;
      else if (sx >= w) sx = w - 1;
      const i = (row + sx) * 4;
      const r = src[i];
      const g = src[i + 1];
      const b = src[i + 2];
      const Y = 0.299 * r + 0.587 * g + 0.114 * b;
      yA[x] = Y;
      sY[x + 1] = sY[x] + Y;
      sB[x + 1] = sB[x] + (b - Y);
      sR[x + 1] = sR[x] + (r - Y);
    }
    const v = ((y + 0.5) / h) * 2 - 1;
    const vy2 = v * v;
    const phase = y % 3;
    const hiss = rowHiss[y];
    const nRow = ((y + f * 17) & 255) << 8;
    for (let x = 0; x < w; x++) {
      // chroma: sharp luma, horizontally smeared colour difference, red difference trailing a little
      const a0 = x - R < 0 ? 0 : x - R;
      const a1 = x + R + 1 > w ? w : x + R + 1;
      const cb = (sB[a1] - sB[a0]) / (a1 - a0);
      let c0 = x - crShift - R;
      let c1 = x - crShift + R + 1;
      if (c0 < 0) c0 = 0;
      if (c1 > w) c1 = w;
      if (c1 <= c0) c1 = c0 + 1;
      const cr = (sR[c1] - sR[c0]) / (c1 - c0);
      // phosphor glow from a wider luma average
      const g0 = x - 6 < 0 ? 0 : x - 6;
      const g1 = x + 7 > w ? w : x + 7;
      const wide = (sY[g1] - sY[g0]) / (g1 - g0);
      const Y = yA[x] + (wide > 150 ? (wide - 150) * 0.2 : 0);
      let r = Y + cr;
      let b = Y + cb;
      let g = (Y - 0.299 * r - 0.114 * b) / 0.587;
      // scanline gap closes up on bright lines
      const L = Y > 255 ? 1 : Y / 255;
      const gap = depth * (1 - 0.62 * L);
      const scan = phase === 2 ? 1 - gap : phase === 1 ? 1 - gap * 0.3 : 1 + gap * 0.1;
      // faint aperture grille
      const col = x % 3;
      const gr = col === 0 ? 1.045 : 0.978;
      const gg = col === 1 ? 1.045 : 0.978;
      const gb = col === 2 ? 1.045 : 0.978;
      // darkened corners, no curved border
      const vig = 1 - 0.3 * (ux2[x] * vy2 * 1.7 + 0.12 * (ux2[x] * ux2[x] + vy2 * vy2));
      const m = scan * vig;
      const nz = NT[((x + f * 31) & 255) | nRow];
      let n = (nz - 0.5) * 7;
      if (hiss > 0) n += hiss * (nz > 0.55 ? 150 : -40);
      r = r * m * gr + n;
      g = g * m * gg + n;
      b = b * m * gb + n;
      if (warming) {
        const [vis, white] = powerMask(x, y, w, h, f);
        r = (r + (255 - r) * white) * vis;
        g = (g + (255 - g) * white) * vis;
        b = (b + (255 - b) * white) * vis;
      }
      const o = (y * w + x) * 4;
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = src[(y * w + x) * 4 + 3];
    }
  }
  return out;
}

// ---------------------------------------------------------------- handle
export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  let kit = null;

  function ensureKit(ctx2d, W, H) {
    if (kit && kit.W === W && kit.H === H) return kit;
    const k = W / DW;
    const ref = { canvas: ctx2d.canvas, __k: k };
    const cel = makeLayer(ref, W, H);
    const glow = makeLayer(ref, Math.max(1, Math.round(W / 4)), Math.max(1, Math.round(H / 4)));
    const haze = makeLayer(ref, glow.w, glow.h);
    const mist = makeLayer(ref, Math.max(1, Math.round(W / 8)), Math.max(1, Math.round(H / 8)));
    const title = makeLayer(ref, W, H);
    kit = {
      W, H, k, g: ctx2d, cel, glow, haze, mist, title,
      plates: {
        night: paintHarbourPlate(ref, 'night'),
        dawn: paintHarbourPlate(ref, 'dawn'),
        gaze: paintGazePlate(ref),
        deep: paintDeepPlate(ref),
      },
    };
    return kit;
  }

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      applyPostToCanvas: true,
      process(rgba, size) {
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const [w, h] = checkRgba(rgba, size, card.id);
        const { styleState } = evaluate(ctx, resolved, frame, sub);
        return tapeAndTube(rgba, w, h, styleState, resolved);
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const p = st.params ?? resolved;
        const K = ensureKit(ctx2d, W, H);
        const g = ctx2d;
        K.g = g;
        g.save();
        g.setTransform(K.k, 0, 0, K.k, 0, 0);
        g.fillStyle = '#05040f';
        g.fillRect(0, 0, DW, DH);
        K.glow.g.save();
        K.glow.g.setTransform(1, 0, 0, 1, 0, 0);
        K.glow.g.globalCompositeOperation = 'source-over';
        K.glow.g.fillStyle = '#000';
        K.glow.g.fillRect(0, 0, K.glow.w, K.glow.h);
        K.glow.g.restore();
        K.cel.g.setTransform(K.k, 0, 0, K.k, 0, 0);

        g.save();
        g.translate(st.shake[0], st.shake[1]);
        if (st.shot === 'harbor') shotHarbour(K, st, p);
        else if (st.shot === 'gaze') shotGaze(K, st, p);
        else if (st.shot === 'breach') shotBreach(K, st, p);
        else shotDawn(K, st, p);
        g.restore();

        bloom(K, p.bloomGain);
        if (st.shot === 'breach' && st.speedLines > 0) speedRays(g, st, 700, 330, '#e9fbff', 0.45 * st.speedLines, 1);
        if (st.shot === 'dawn' && K.sun) lensFlare(g, K.sun[0], K.sun[1], 0.9);
        if (st.shot === 'dawn') chromeTitle(K, st);
        impactOverlay(K, st);
        tapeOsd(g, st);
        tapeSubtitle(g, st);
        g.restore();
      },
    },
    dispose() {
      kit = null;
    },
  };
}
