// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 rubber-hose 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/rubber-hose/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/noodle-limb-bounce · comp side.
// renderCanvas: a 10 s harbour cartoon drawn in code inside a 4:3 projector gate. Characters are flat white /
// grey / ink with one hard form-shadow band, noodle limbs of constant width, four-finger gloves, pie eyes and
// big shoes; their outlines are mapped to screen first and then inked, so the line stays the same width at
// any zoom, and they boil through three drawings. The painted harbour never boils and stays in the middle greys.
// process: the print pass for any frame — gate mask, soft focus, contrast, flicker, vignette, scratches,
// specks, a hair, grain and one grey ramp with a slight temperature.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import {
  CARD_ID,
  evaluate,
  resolveParams,
  RIG,
  rigToWorld,
  STAGE,
} from './evaluate.mjs';

// One grey ramp. Characters own the two ends (ink, white); the painted harbour lives between them.
export const GREYS = Object.freeze({
  ink: 14,
  white: 252,
  shade: 204,
  charDark: 78,
  charMid: 104,
  glass: 64,
  sky0: 92,
  sky1: 152,
  moon: 186,
  diamond: 182,
  cloud: 172,
  bgLine: 70,
  island: 124,
  sea: 110,
  seaCrest: 138,
  nearSea: 102,
  deck: 142,
  quay: 98,
  mortar: 122,
});
export const BACKDROP_KEYS = Object.freeze(['sky0', 'sky1', 'moon', 'diamond', 'cloud', 'bgLine', 'island', 'sea', 'seaCrest', 'nearSea', 'deck', 'quay', 'mortar']);

const grey = (v, a = 1) => (a >= 1 ? `rgb(${v},${v},${v})` : `rgba(${v},${v},${v},${a})`);
const INK = grey(GREYS.ink);
const WHITE = grey(GREYS.white);
const SHADE = grey(GREYS.shade);
const DARK = grey(GREYS.charDark);
const MID = grey(GREYS.charMid);

/** Gate box: 4:3 aperture centred in the frame, rounded corners. */
export function gateBox(w, h) {
  const gw = Math.min(w, Math.round((h * 4) / 3));
  return { x: Math.floor((w - gw) / 2), y: 0, w: gw, h, r: Math.max(2, Math.round(h * 0.026)) };
}

// ---------------------------------------------------------------- shape points (local units)
function ovalPts(cx, cy, rx, ry, n = 26, rot = 0) {
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    const x = Math.cos(a) * rx;
    const y = Math.sin(a) * ry;
    out.push([cx + x * c - y * s, cy + x * s + y * c]);
  }
  return out;
}

function arcPts(cx, cy, rx, ry, a0, a1, n = 14) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = lerp(a0, a1, i / n);
    out.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
  }
  return out;
}

function bezierPts(a, c, b, n = 16) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const v = 1 - t;
    out.push([v * v * a[0] + 2 * v * t * c[0] + t * t * b[0], v * v * a[1] + 2 * v * t * c[1] + t * t * b[1]]);
  }
  return out;
}

/** Polygon with rounded corners and edges cut every `step` units, so the boil bends long edges evenly. */
function softPoly(corners, r = 6, step = 14) {
  const out = [];
  const n = corners.length;
  for (let i = 0; i < n; i++) {
    const p0 = corners[(i + n - 1) % n];
    const p1 = corners[i];
    const p2 = corners[(i + 1) % n];
    const d0 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
    const d2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) || 1;
    const rr = Math.min(r, d0 / 2, d2 / 2);
    const a = [p1[0] + ((p0[0] - p1[0]) / d0) * rr, p1[1] + ((p0[1] - p1[1]) / d0) * rr];
    const b = [p1[0] + ((p2[0] - p1[0]) / d2) * rr, p1[1] + ((p2[1] - p1[1]) / d2) * rr];
    out.push(...bezierPts(a, p1, b, 4));
    const edge = Math.hypot(p2[0] - b[0], p2[1] - b[1]);
    const cuts = Math.max(0, Math.floor(edge / step));
    const far = [p2[0] + ((p1[0] - p2[0]) / d2) * Math.min(r, d2 / 2), p2[1] + ((p1[1] - p2[1]) / d2) * Math.min(r, d2 / 2)];
    for (let k = 1; k <= cuts; k++) out.push([lerp(b[0], far[0], k / (cuts + 1)), lerp(b[1], far[1], k / (cuts + 1))]);
  }
  return out;
}

function starPts(outer, inner, n = 5) {
  const out = [];
  for (let i = 0; i < n * 2; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / n;
    const r = i % 2 === 0 ? outer : inner;
    out.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  return out;
}

function tracePath(g, pts, closed, smooth = true) {
  g.beginPath();
  const n = pts.length;
  if (!n) return;
  if (!smooth || n < 3) {
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < n; i++) g.lineTo(pts[i][0], pts[i][1]);
    if (closed) g.closePath();
    return;
  }
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  if (closed) {
    const s = mid(pts[n - 1], pts[0]);
    g.moveTo(s[0], s[1]);
    for (let i = 0; i < n; i++) {
      const m = mid(pts[i], pts[(i + 1) % n]);
      g.quadraticCurveTo(pts[i][0], pts[i][1], m[0], m[1]);
    }
    g.closePath();
    return;
  }
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < n - 1; i++) {
    const m = mid(pts[i], pts[i + 1]);
    g.quadraticCurveTo(pts[i][0], pts[i][1], m[0], m[1]);
  }
  g.lineTo(pts[n - 1][0], pts[n - 1][1]);
}

function roundRectPath(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.lineTo(x + w - r, y);
  g.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
  g.lineTo(x + w, y + h - r);
  g.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
  g.lineTo(x + r, y + h);
  g.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
  g.lineTo(x, y + r);
  g.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
  g.closePath();
}

// ---------------------------------------------------------------- the quill: own affine stack, ink in screen space
class Quill {
  constructor(g, base, { inkW, boilAmp, boil }) {
    this.g = g;
    this.m = base.slice();
    this.stack = [];
    this.inkW = inkW;
    this.boilAmp = boilAmp;
    this.boil = boil;
    this.seq = 0;
  }

  push() { this.stack.push(this.m.slice()); }
  pop() { this.m = this.stack.pop(); }
  shift(x, y) {
    const m = this.m;
    m[4] += m[0] * x + m[2] * y;
    m[5] += m[1] * x + m[3] * y;
  }
  spin(a) {
    const m = this.m;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const [a0, b0, c0, d0] = m;
    m[0] = a0 * c + c0 * s;
    m[1] = b0 * c + d0 * s;
    m[2] = c0 * c - a0 * s;
    m[3] = d0 * c - b0 * s;
  }
  scale(sx, sy = sx) {
    const m = this.m;
    m[0] *= sx; m[1] *= sx; m[2] *= sy; m[3] *= sy;
  }
  at(x, y) {
    const m = this.m;
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  }
  unit() {
    const m = this.m;
    return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
  }

  /** Screen-space boil: a smooth per-shape wave that changes with each of the three drawings. */
  wobble(spts, closed) {
    const id = this.seq++;
    const A = this.boilAmp;
    if (!(A > 0) || spts.length < 3) return spts;
    const k = id * 13 + this.boil * 101;
    const p1 = hash1d(k, 501) * TAU;
    const p2 = hash1d(k, 502) * TAU;
    const f1 = 2 + Math.floor(hash1d(k, 503) * 2);
    const f2 = 2 + Math.floor(hash1d(k, 504) * 2);
    const n = closed ? spts.length : spts.length - 1;
    return spts.map(([x, y], i) => [x + A * Math.sin((TAU * f1 * i) / n + p1), y + A * Math.cos((TAU * f2 * i) / n + p2)]);
  }

  screen(pts, closed = true, boil = true) {
    const s = pts.map(([x, y]) => this.at(x, y));
    return boil ? this.wobble(s, closed) : s;
  }

  inkScreen(spts, closed = true, width = this.inkW, smooth = true) {
    const g = this.g;
    tracePath(g, spts, closed, smooth);
    g.strokeStyle = INK;
    g.lineWidth = width;
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.stroke();
  }

  fillScreen(spts, fill, smooth = true) {
    const g = this.g;
    tracePath(g, spts, true, smooth);
    g.fillStyle = fill;
    g.fill();
  }

  /** Flat fill, optional hard shadow band (drawn inside a clip), then ink. Returns the boiled screen points. */
  shape(pts, { fill = null, ink = true, shade = null, smooth = true, width = this.inkW } = {}) {
    const s = this.screen(pts, true);
    const g = this.g;
    if (fill) this.fillScreen(s, fill, smooth);
    if (shade) {
      g.save();
      tracePath(g, s, true, smooth);
      g.clip();
      shade();
      g.restore();
    }
    if (ink) this.inkScreen(s, true, width, smooth);
    return s;
  }

  /** Unboiled flat fill in local units (shadow bands, stripes, glints). */
  flat(pts, fill, smooth = false) {
    this.fillScreen(pts.map(([x, y]) => this.at(x, y)), fill, smooth);
  }

  line(pts, width = this.inkW) {
    this.inkScreen(this.screen(pts, false), false, width);
  }

  /** Noodle limb: one smooth bend, constant width, round caps, solid ink. Width is in local units. */
  tube(a, c, b, width) {
    const s = this.screen(bezierPts(a, c, b, 18), false);
    const g = this.g;
    tracePath(g, s, false, false);
    g.strokeStyle = INK;
    g.lineWidth = width * this.unit();
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.stroke();
    return s;
  }

  /** White hose with an ink rim (water spouts). */
  hose(a, c, b, width) {
    const s = this.screen(bezierPts(a, c, b, 16), false);
    const g = this.g;
    tracePath(g, s, false, false);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.strokeStyle = INK;
    g.lineWidth = width * this.unit() + this.inkW * 2;
    g.stroke();
    g.strokeStyle = WHITE;
    g.lineWidth = width * this.unit();
    g.stroke();
  }
}

// ---------------------------------------------------------------- anatomy kit
/** Four-finger glove. Wrist at the origin, fingers toward -y; outline is the union of all parts. */
function drawGlove(q, x, y, angle, size, kind, mirror) {
  q.push();
  q.shift(x, y);
  q.spin(angle);
  q.scale(mirror ? -size : size, size);
  const palm = [0, -27];
  const parts = [softPoly([[-8, 3], [8, 3], [14, -13], [-14, -13]], 4, 5), ovalPts(palm[0], palm[1], 15, 14, 22)];
  const fingerAt = (a, reach, rx, ry) => {
    const d = [Math.sin(a), -Math.cos(a)];
    return ovalPts(palm[0] + d[0] * reach, palm[1] + d[1] * reach, rx, ry, 16, a);
  };
  if (kind === 'fist' || kind === 'grab') {
    for (const a of [-0.55, 0, 0.55]) parts.push(fingerAt(a, 13, 6, 6.5));
    parts.push(fingerAt(-1.35, 13, 5, 7));
  } else if (kind === 'point') {
    parts.push(fingerAt(0.05, 24, 5, 12));
    for (const a of [0.6, 1.0]) parts.push(fingerAt(a, 13, 5.5, 6));
    parts.push(fingerAt(-1.25, 14, 5, 8));
  } else {
    const spread = kind === 'wave' ? [-0.62, -0.08, 0.46] : [-0.42, 0, 0.42];
    for (const a of spread) parts.push(fingerAt(a, 21, 5.6, 10.5));
    parts.push(fingerAt(-1.3, 16, 5, 9));
  }
  const s = parts.map((p) => q.screen(p, true));
  const g = q.g;
  for (const sp of s) {
    tracePath(g, sp, true);
    g.strokeStyle = INK;
    g.lineWidth = q.inkW * 2;
    g.lineJoin = 'round';
    g.stroke();
  }
  for (const sp of s) q.fillScreen(sp, WHITE);
  q.flat([[2, 3], [8, 3], [14, -13], [6, -13]], SHADE);
  q.line([[-13, -10], [13, -10]], q.inkW * 0.7);
  for (const sx of [-5, 0, 5]) q.line([[sx, -37], [sx, -27]], q.inkW * 0.55);
  q.pop();
}

function drawShoe(q, x, y, size, facing) {
  q.push();
  q.shift(x, y);
  q.scale(size);
  q.shape(ovalPts(facing * 5, 0, 21, 10, 22), { fill: INK });
  q.flat(ovalPts(facing * 14, -4, 5, 2.4, 10), WHITE, true);
  q.pop();
}

/** Pie eye: white oval, big black pupil with a wedge cut toward the upper right, body-coloured lid. */
function drawEye(q, cx, cy, rx, ry, face, bodyFill) {
  const g = q.g;
  if (face.eyes === 'happy') {
    q.line(arcPts(cx, cy + ry * 0.3, rx * 0.85, ry * 0.62, Math.PI + 0.2, TAU - 0.2));
    return;
  }
  if (face.eyes === 'sleep') {
    q.line(arcPts(cx, cy, rx * 0.85, ry * 0.4, 0.2, Math.PI - 0.2));
    return;
  }
  if (face.eyes === 'squeeze') {
    const side = cx < 0 ? -1 : 1;
    q.line([[cx - side * rx * 0.8, cy - ry * 0.5], [cx + side * rx * 0.5, cy], [cx - side * rx * 0.8, cy + ry * 0.5]]);
    return;
  }
  const white = q.screen(ovalPts(cx, cy, rx, ry, 26), true);
  q.fillScreen(white, WHITE);
  g.save();
  tracePath(g, white, true);
  g.clip();
  const look = face.look ?? [0, 0];
  const px = cx + look[0] * rx * 0.34;
  const py = cy + look[1] * ry * 0.3 + ry * 0.08;
  const prx = rx * 0.64;
  const pry = ry * 0.74;
  const wedge = -0.85;
  const half = 0.3;
  const pupil = [];
  for (let i = 0; i <= 20; i++) {
    const a = wedge + half + (i / 20) * (TAU - 2 * half);
    pupil.push([px + Math.cos(a) * prx, py + Math.sin(a) * pry]);
  }
  pupil.push([px + Math.cos(wedge) * prx * 0.3, py + Math.sin(wedge) * pry * 0.3]);
  q.flat(pupil, INK);
  if (face.lid > 0.01) {
    const lidY = cy - ry - 2 + (2 * ry + 4) * clamp(face.lid, 0, 1);
    q.flat([[cx - rx - 3, cy - ry - 3], [cx + rx + 3, cy - ry - 3], [cx + rx + 3, lidY], [cx - rx - 3, lidY]], bodyFill);
    q.line([[cx - rx, lidY], [cx, lidY + 1.5], [cx + rx, lidY]], q.inkW * 0.8);
  }
  g.restore();
  q.inkScreen(white, true);
}

/** Brows by inner/outer end (inner = toward the nose), never by left/right. */
function drawBrow(q, cx, cy, rx, ry, kind) {
  if (kind === 'none') return;
  const side = cx < 0 ? -1 : 1;
  const inner = [cx - side * rx * 0.55, cy - ry];
  const outer = [cx + side * rx * 0.75, cy - ry];
  if (kind === 'sad') { inner[1] -= 12; outer[1] -= 3; }
  else if (kind === 'firm') { inner[1] -= 3; outer[1] -= 12; }
  else { inner[1] -= 10; outer[1] -= 10; }
  q.line(bezierPts(inner, [(inner[0] + outer[0]) / 2, Math.min(inner[1], outer[1]) - 4], outer, 6), q.inkW * 1.1);
}

function cheekTicks(q, x0, x1, y) {
  q.line([[x0 - 3, y - 5], [x0 + 2, y + 3]], q.inkW * 0.8);
  q.line([[x1 + 3, y - 5], [x1 - 2, y + 3]], q.inkW * 0.8);
}

function drawMouth(q, mx, my, mw, kind) {
  const hw = mw / 2;
  if (kind === 'sleep') {
    q.line(bezierPts([mx - hw * 0.45, my], [mx, my + 6], [mx + hw * 0.45, my], 8));
  } else if (kind === 'smile') {
    q.line(bezierPts([mx - hw, my - 4], [mx, my + 14], [mx + hw, my - 4], 12));
    cheekTicks(q, mx - hw, mx + hw, my - 4);
  } else if (kind === 'frown') {
    q.line(bezierPts([mx - hw * 0.7, my + 7], [mx, my - 9], [mx + hw * 0.7, my + 7], 10));
  } else if (kind === 'firm') {
    q.line([[mx - hw * 0.55, my + 1], [mx, my - 1], [mx + hw * 0.55, my + 1]]);
  } else if (kind === 'o') {
    q.shape(ovalPts(mx, my + 2, mw * 0.17, mw * 0.23, 18), { fill: INK });
  } else if (kind === 'yawn') {
    const s = q.shape(ovalPts(mx, my + 4, mw * 0.32, mw * 0.5, 22), { fill: INK });
    const g = q.g;
    g.save();
    tracePath(g, s, true);
    g.clip();
    q.flat(ovalPts(mx, my + 4 + mw * 0.36, mw * 0.24, mw * 0.2, 16), SHADE, true);
    g.restore();
  } else if (kind === 'grin') {
    const top = bezierPts([mx - hw, my - 6], [mx, my - 1], [mx + hw, my - 6], 10);
    const bottom = bezierPts([mx + hw, my - 6], [mx, my + mw * 0.95], [mx - hw, my - 6], 14);
    const s = q.shape([...top, ...bottom.slice(1, -1)], { fill: INK, smooth: true });
    const g = q.g;
    g.save();
    tracePath(g, s, true);
    g.clip();
    q.flat(ovalPts(mx, my + mw * 0.42, hw * 0.62, mw * 0.2, 16), grey(110), true);
    g.restore();
    cheekTicks(q, mx - hw, mx + hw, my - 6);
  }
}

// ---------------------------------------------------------------- painted harbour (never boils)
function paintBackdrop(g, base, st, u, front) {
  const cam = st.camera;
  const s = base[0];
  const lw = (px) => (px * u) / s;
  const b = st.actBeat;
  const breath = st.breath;
  g.save();
  g.setTransform(base[0], base[1], base[2], base[3], base[4], base[5]);
  if (st.bgSquash) {
    g.translate(480, STAGE.deck);
    g.scale(1 + st.bgSquash * 0.5, 1 - st.bgSquash);
    g.translate(-480, -STAGE.deck);
  }
  const x0 = cam.x - 600 / cam.zoom - 80;
  const x1 = cam.x + 600 / cam.zoom + 80;
  if (!front) {
    const sky = g.createLinearGradient(0, STAGE.skyTop, 0, STAGE.horizon);
    sky.addColorStop(0, grey(GREYS.sky0));
    sky.addColorStop(1, grey(GREYS.sky1));
    g.fillStyle = sky;
    g.fillRect(x0, STAGE.skyTop - 400, x1 - x0, STAGE.horizon - STAGE.skyTop + 400);
    // watercolour blotches: soft, a few percent either way
    for (let i = 0; i < 44; i++) {
      const bx = -200 + hash1d(i, 601) * 1400;
      const by = STAGE.skyTop + hash1d(i, 602) * (STAGE.horizon - STAGE.skyTop);
      const br = 90 + hash1d(i, 603) * 170;
      const lift = hash1d(i, 604) > 0.5 ? 255 : 0;
      const rg = g.createRadialGradient(bx, by, 0, bx, by, br);
      rg.addColorStop(0, grey(lift, 0.09));
      rg.addColorStop(1, grey(lift, 0));
      g.fillStyle = rg;
      g.fillRect(bx - br, by - br, br * 2, br * 2);
    }
    // gulls: two arcs, wings beat with the band
    g.strokeStyle = grey(GREYS.bgLine);
    g.lineWidth = lw(2.4);
    for (const gull of st.props.gulls) {
      const lift = 5 + 4 * gull.flap;
      g.beginPath();
      g.moveTo(gull.x - 16, gull.y);
      g.quadraticCurveTo(gull.x - 8, gull.y - lift - 4, gull.x, gull.y);
      g.quadraticCurveTo(gull.x + 8, gull.y - lift - 4, gull.x + 16, gull.y);
      g.stroke();
    }
    // moon
    g.fillStyle = grey(GREYS.moon);
    g.strokeStyle = grey(GREYS.bgLine);
    g.lineWidth = lw(1.6);
    g.beginPath();
    g.arc(220, -360, 52, 0, TAU);
    g.fill();
    g.stroke();
    g.fillStyle = grey(GREYS.moon - 16);
    for (const [cx, cy, r] of [[205, -375, 11], [240, -340, 8], [228, -390, 6]]) {
      g.beginPath();
      g.arc(cx, cy, r, 0, TAU);
      g.fill();
    }
    // period diamonds for stars
    g.fillStyle = grey(GREYS.diamond);
    for (let i = 0; i < 70; i++) {
      const dx = -150 + hash1d(i, 611) * 1300;
      const dy = STAGE.skyTop + hash1d(i, 612) * (STAGE.horizon - 60 - STAGE.skyTop);
      const r = (3.5 + hash1d(i, 613) * 3.5) * (1 + 0.15 * breath);
      g.beginPath();
      g.moveTo(dx, dy - r * 1.5);
      g.lineTo(dx + r, dy);
      g.lineTo(dx, dy + r * 1.5);
      g.lineTo(dx - r, dy);
      g.closePath();
      g.fill();
    }
    // breathing clouds: union of puffs, thin dark-grey rim
    const puffs = [[-0.95, 0.1, 0.62], [-0.45, -0.35, 0.72], [0.2, -0.5, 0.84], [0.82, -0.08, 0.64], [0.25, 0.18, 0.7], [-0.35, 0.22, 0.6]];
    for (const c of st.props.clouds) {
      const r = c.r * c.s;
      for (const pass of [0, 1]) {
        for (const [ox, oy, k] of puffs) {
          g.beginPath();
          g.arc(c.x + ox * r * 1.2, c.y + oy * r, k * r, 0, TAU);
          if (pass === 0) {
            g.strokeStyle = grey(GREYS.bgLine);
            g.lineWidth = lw(3.2);
            g.stroke();
          } else {
            g.fillStyle = grey(GREYS.cloud);
            g.fill();
          }
        }
      }
    }
    // far islands
    g.beginPath();
    g.moveTo(x0, STAGE.horizon);
    for (let x = x0; x <= x1; x += 12) {
      const hill = 46 * Math.exp(-(((x - 120) / 150) ** 2)) + 30 * Math.exp(-(((x - 300) / 90) ** 2)) + 38 * Math.exp(-(((x - 930) / 170) ** 2));
      g.lineTo(x, STAGE.horizon - hill - (hill > 2 ? 4 * valueNoise2d(x / 40, 0.5, 621) : 0));
    }
    g.lineTo(x1, STAGE.horizon);
    g.closePath();
    g.fillStyle = grey(GREYS.island);
    g.fill();
    g.strokeStyle = grey(GREYS.bgLine);
    g.lineWidth = lw(1.6);
    g.stroke();
    // a sail on the horizon
    g.beginPath();
    g.moveTo(790, STAGE.horizon + 10);
    g.lineTo(846, STAGE.horizon + 10);
    g.lineTo(838, STAGE.horizon + 20);
    g.lineTo(798, STAGE.horizon + 20);
    g.closePath();
    g.fillStyle = grey(GREYS.bgLine + 18);
    g.fill();
    g.beginPath();
    g.moveTo(816, STAGE.horizon + 9);
    g.lineTo(816, STAGE.horizon - 44);
    g.lineTo(842, STAGE.horizon + 4);
    g.closePath();
    g.fillStyle = grey(GREYS.cloud - 14);
    g.fill();
    g.strokeStyle = grey(GREYS.bgLine);
    g.lineWidth = lw(1.4);
    g.stroke();
    // far sea with breathing crest rows
    g.fillStyle = grey(GREYS.sea);
    g.fillRect(x0, STAGE.horizon, x1 - x0, STAGE.waterline - STAGE.horizon + 4);
    for (let i = 0; i < 12; i++) {
      const bx = -100 + hash1d(i, 641) * 1200;
      const by = STAGE.horizon + hash1d(i, 642) * (STAGE.waterline - STAGE.horizon);
      const br = 60 + hash1d(i, 643) * 80;
      const rg = g.createRadialGradient(bx, by, 0, bx, by, br);
      const lift = hash1d(i, 644) > 0.5 ? 255 : 0;
      rg.addColorStop(0, grey(lift, 0.08));
      rg.addColorStop(1, grey(lift, 0));
      g.fillStyle = rg;
      g.fillRect(bx - br, by - br, br * 2, br * 2);
    }
    g.strokeStyle = grey(GREYS.seaCrest);
    g.lineWidth = lw(1.8);
    const rows = [440, 466, 498, 534];
    rows.forEach((ry, i) => {
      const step = 26 + i * 8;
      const y = ry - 2 * breath;
      g.beginPath();
      for (let x = Math.floor(x0 / step) * step + (i % 2) * step * 0.5; x < x1; x += step * 1.6) {
        g.moveTo(x, y);
        g.quadraticCurveTo(x + step * 0.4, y - 6 - i, x + step * 0.8, y);
      }
      g.stroke();
    });
    g.restore();
    return;
  }
  // near water, deck, brick quay
  g.fillStyle = grey(GREYS.nearSea);
  g.beginPath();
  g.moveTo(x0, STAGE.deck);
  const crest = STAGE.waterline - 2 * breath;
  for (let x = Math.floor(x0 / 30) * 30; x <= x1 + 30; x += 30) {
    g.lineTo(x, crest);
    g.quadraticCurveTo(x + 15, crest - 9, x + 30, crest);
  }
  g.lineTo(x1 + 30, STAGE.deck);
  g.closePath();
  g.fill();
  g.strokeStyle = grey(GREYS.seaCrest);
  g.lineWidth = lw(1.8);
  g.stroke();
  g.fillStyle = grey(GREYS.deck);
  g.fillRect(x0, STAGE.deck, x1 - x0, STAGE.quay - STAGE.deck);
  g.strokeStyle = grey(GREYS.bgLine);
  g.lineWidth = lw(1.3);
  g.beginPath();
  for (let x = Math.floor(x0 / 46) * 46; x < x1; x += 46) {
    g.moveTo(x, STAGE.deck);
    g.lineTo(x - 4, STAGE.quay);
  }
  g.stroke();
  g.fillStyle = grey(GREYS.quay);
  g.fillRect(x0, STAGE.quay, x1 - x0, STAGE.floor - STAGE.quay + 200);
  g.strokeStyle = grey(GREYS.mortar);
  g.lineWidth = lw(1.5);
  g.beginPath();
  for (let row = 0, y = STAGE.quay + 22; y < STAGE.floor + 200; y += 22, row++) {
    g.moveTo(x0, y);
    g.lineTo(x1, y);
    for (let x = Math.floor(x0 / 56) * 56 + (row % 2) * 28; x < x1; x += 56) {
      g.moveTo(x, y - 22);
      g.lineTo(x, y);
    }
  }
  g.stroke();
  // a coil of rope on the deck and soft wash over the near water and the stones
  g.strokeStyle = grey(GREYS.bgLine);
  g.lineWidth = lw(2);
  for (let k = 0; k < 3; k++) {
    g.beginPath();
    g.ellipse(232, STAGE.deck + 9, 26 - k * 7, 7 - k * 2, 0, 0, TAU);
    g.stroke();
  }
  for (let i = 0; i < 18; i++) {
    const bx = -100 + hash1d(i, 631) * 1200;
    const by = STAGE.waterline + hash1d(i, 632) * (STAGE.floor - STAGE.waterline);
    const br = 50 + hash1d(i, 633) * 90;
    const rg = g.createRadialGradient(bx, by, 0, bx, by, br);
    const lift = hash1d(i, 634) > 0.5 ? 255 : 0;
    rg.addColorStop(0, grey(lift, 0.08));
    rg.addColorStop(1, grey(lift, 0));
    g.fillStyle = rg;
    g.fillRect(bx - br, by - br, br * 2, br * 2);
  }
  g.strokeStyle = grey(GREYS.bgLine);
  g.lineWidth = lw(2.4);
  g.beginPath();
  g.moveTo(x0, STAGE.deck);
  g.lineTo(x1, STAGE.deck);
  g.moveTo(x0, STAGE.quay);
  g.lineTo(x1, STAGE.quay);
  g.stroke();
  void b;
  g.restore();
}

function drawBeam(g, base, lh) {
  if (!lh.beamOn) return;
  const lamp = rigToWorld(lh, 0, RIG.lampY);
  g.save();
  g.setTransform(base[0], base[1], base[2], base[3], base[4], base[5]);
  for (const [half, a] of [[0.085, 0.16], [0.04, 0.14]]) {
    g.beginPath();
    g.moveTo(lamp[0], lamp[1]);
    g.lineTo(lamp[0] + Math.cos(lh.beamAngle - half) * 1600, lamp[1] + Math.sin(lh.beamAngle - half) * 1600);
    g.lineTo(lamp[0] + Math.cos(lh.beamAngle + half) * 1600, lamp[1] + Math.sin(lh.beamAngle + half) * 1600);
    g.closePath();
    g.fillStyle = grey(250, a);
    g.fill();
  }
  g.restore();
}

// ---------------------------------------------------------------- cast
function drawLighthouse(q, lh) {
  q.push();
  q.shift(lh.x, lh.y);
  q.spin(lh.lean);
  q.scale(lh.sx, lh.sy);
  // legs + shoes
  for (const [hip, foot, facing] of [[[-24, -40], lh.footL, -1], [[24, -40], lh.footR, 1]]) {
    const end = [foot[0], foot[1] - 8];
    q.tube(hip, [(hip[0] + end[0]) / 2 + facing * 4, (hip[1] + end[1]) / 2], end, RIG.limb);
    drawShoe(q, end[0], end[1], 1, facing);
  }
  // tower with stripes and one hard shadow band away from the upper-left light
  q.shape(softPoly([[-62, -36], [62, -36], [44, -300], [-44, -300]], 10, 14), {
    fill: WHITE,
    shade: () => {
      q.flat([[-90, -66], [90, -66], [90, -96], [-90, -96]], DARK);
      q.flat([[-90, -270], [90, -270], [90, -290], [-90, -290]], DARK);
      q.flat([[24, -30], [80, -30], [62, -310], [18, -310]], grey(GREYS.shade, 0.85));
    },
  });
  // gallery, railing, lamp room, cap
  q.shape(softPoly([[-62, -296], [62, -296], [62, -314], [-62, -314]], 4, 14), { fill: DARK });
  for (let x = -54; x <= 54; x += 18) q.line([[x, -314], [x, -336]], q.inkW * 0.7);
  q.line([[-58, -336], [58, -336]], q.inkW * 0.8);
  q.shape(softPoly([[-34, -314], [34, -314], [34, -372], [-34, -372]], 3, 12), {
    fill: lh.lamp ? WHITE : grey(GREYS.glass),
    shade: lh.lamp ? null : () => q.flat([[-30, -368], [-18, -368], [-30, -330]], grey(120)),
  });
  q.line([[-12, -316], [-12, -370]], q.inkW * 0.6);
  q.line([[12, -316], [12, -370]], q.inkW * 0.6);
  q.shape([...arcPts(0, -372, 46, 34, Math.PI, TAU, 16), [46, -372]], {
    fill: DARK,
    shade: () => q.flat([[18, -420], [60, -420], [60, -370], [24, -370]], grey(GREYS.charDark - 20)),
  });
  q.shape(ovalPts(0, -414, 8, 8, 14), { fill: DARK });
  // face on the tower
  const f = lh.face;
  for (const side of [-1, 1]) {
    drawEye(q, side * RIG.eyeX, RIG.eyeY, 16, 21, f, WHITE);
    drawBrow(q, side * RIG.eyeX, RIG.eyeY, 16, 21, f.brows);
  }
  if (f.cheeks) for (const side of [-1, 1]) q.flat(ovalPts(side * 36, -180, 11, 6, 14), SHADE, true);
  q.shape(ovalPts(0, -192, 8, 7, 14), { fill: INK });
  q.flat(ovalPts(-2.5, -195, 2.5, 1.6, 8), WHITE, true);
  drawMouth(q, 0, -166, 46, f.mouth);
  q.pop();
}

function drawLighthouseArms(q, lh) {
  const size = (lh.sx + lh.sy) / 2;
  for (const side of [-1, 1]) {
    const shoulder = rigToWorld(lh, side * RIG.shoulderX, RIG.shoulderY);
    const hand = side > 0 ? (lh.rightWorld ?? rigToWorld(lh, lh.handR[0], lh.handR[1])) : rigToWorld(lh, lh.handL[0], lh.handL[1]);
    const dx = hand[0] - shoulder[0];
    const dy = hand[1] - shoulder[1];
    const len = Math.hypot(dx, dy) || 1;
    // the bend always bows outward, away from the body
    const n = dy / len * side >= 0 ? [dy / len, -dx / len] : [-dy / len, dx / len];
    const bend = side > 0 ? lh.bendR : lh.bendL;
    const c = [(shoulder[0] + hand[0]) / 2 + n[0] * bend, (shoulder[1] + hand[1]) / 2 + n[1] * bend];
    q.tube(shoulder, c, hand, RIG.limb * size);
    const dir = [hand[0] - c[0], hand[1] - c[1]];
    drawGlove(q, hand[0], hand[1], Math.atan2(dir[0], -dir[1]), size, side > 0 ? lh.gloveR : lh.gloveL, side < 0);
  }
}

function drawRays(q, lh) {
  if (!(lh.rays > 0 && lh.rays < 1)) return;
  const lamp = rigToWorld(lh, 0, RIG.lampY);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU + 0.13;
    const r0 = 52 + 70 * lh.rays;
    const r1 = r0 + 30 * (1 - lh.rays) + 8;
    q.line([[lamp[0] + Math.cos(a) * r0, lamp[1] + Math.sin(a) * r0], [lamp[0] + Math.cos(a) * r1, lamp[1] + Math.sin(a) * r1]], q.inkW * 1.1);
  }
}

function drawStar(q, star) {
  q.push();
  q.shift(star.x, star.y);
  q.spin(star.rot);
  q.scale(star.scale);
  q.shape(starPts(34, 16), {
    fill: WHITE,
    shade: () => q.flat([[4, -40], [40, -40], [40, 40], [-36, 40], [-36, 22]], SHADE),
  });
  const face = { eyes: star.mood === 'sleep' ? 'happy' : 'open', look: [0, 0.2], lid: 0 };
  drawEye(q, -7, -3, 4.6, 6.4, face, WHITE);
  drawEye(q, 7, -3, 4.6, 6.4, face, WHITE);
  drawMouth(q, 0, 9, 12, star.mood === 'o' ? 'o' : 'smile');
  q.pop();
}

function drawKun(q, kun) {
  if (!kun.visible) return;
  q.push();
  q.shift(kun.x, kun.y);
  q.spin(kun.rot);
  q.scale(1.25 * kun.sx, 1.25 * kun.sy);
  // spout carries the mood
  const top = [10, -31];
  if (kun.spout === 'droop') {
    q.hose(top, [12, -58], [30, -46], 6);
    q.shape(ovalPts(32, -38, 3.5, 5, 10), { fill: WHITE });
  } else if (kun.spout === 'jet') {
    q.hose(top, [10, -55], [10, -80], 6.5);
    for (const [dx, dy] of [[-8, -88], [0, -94], [8, -88]]) q.shape(ovalPts(10 + dx, dy, 3.4, 4.2, 10), { fill: WHITE });
  } else if (kun.spout === 'fountain') {
    q.hose(top, [-4, -74], [-22, -50], 6);
    q.hose(top, [24, -74], [42, -50], 6);
    for (const [dx, dy] of [[-26, -40], [46, -40], [10, -80]]) q.shape(ovalPts(dx, dy, 3.4, 4.4, 10), { fill: WHITE });
  } else if (kun.spout === 'puff') {
    q.hose(top, [10, -44], [12, -52], 6);
  }
  // arms
  const pose = kun.pose;
  const b = kun.beat;
  let hands = [[-14, 46], [44, 44]];
  let kinds = ['open', 'open'];
  if (pose === 'point') { hands = [[-22, 40], [70, -40]]; kinds = ['fist', 'point']; }
  else if (pose === 'cheer' || pose === 'tada') { hands = [[-44, -44], [74, -42]]; kinds = ['wave', 'wave']; }
  else if (pose === 'dance') {
    const up = Math.cos(Math.PI * b);
    hands = [[-44, -14 - 30 * Math.max(0, up)], [74, -12 - 30 * Math.max(0, -up)]];
    kinds = ['wave', 'wave'];
  } else if (pose === 'leap') { hands = [[-40, 8], [-26, 30]]; }
  // fins become arms on the body's edge, clear of the face
  const shoulders = [[-14, 8], [40, 17]];
  const arm = (i) => {
    const s = shoulders[i];
    const h = hands[i];
    const c = [(s[0] + h[0]) / 2 + (i ? 10 : -10), (s[1] + h[1]) / 2 + 2];
    q.tube(s, c, h, 6);
    drawGlove(q, h[0], h[1], Math.atan2(h[0] - c[0], -(h[1] - c[1])), 0.42, kinds[i], i === 0);
  };
  // the far arm hides behind the body so it seems to grow from the silhouette edge
  arm(0);
  // tail fluke, body with a belly shadow band
  q.shape([[-36, -10], [-56, -24], [-72, -32], [-70, -16], [-60, -4], [-72, 10], [-70, 24], [-54, 16], [-36, 8]], { fill: WHITE });
  q.shape(ovalPts(0, 0, 46, 32, 28), {
    fill: WHITE,
    shade: () => q.flat([[-60, 14], [60, 8], [60, 40], [-60, 40]], SHADE),
  });
  arm(1);
  // face
  const face = { eyes: kun.eyes, look: kun.look, lid: 0 };
  drawEye(q, 13, -10, 8.5, 11, face, WHITE);
  drawEye(q, 31, -8, 8.5, 11, face, WHITE);
  drawMouth(q, 31, 10, 15, kun.mouth);
  q.pop();
}

function drawSplash(q, kun) {
  if (!kun.visible || !(kun.splash > 0)) return;
  const k = kun.splash;
  for (let i = 0; i < 7; i++) {
    const a = -Math.PI / 2 + (i - 3) * 0.42;
    const v = 70 + 18 * (i % 3);
    const x = kun.x + Math.cos(a) * v * k * 1.4;
    const y = STAGE.waterline - 4 + Math.sin(a) * v * k * 1.6 + 160 * k * k;
    const r = 6 * (1 - 0.6 * k);
    q.shape(ovalPts(x, y, r * 0.8, r, 10), { fill: WHITE });
  }
}

function propFrame(q, pr) {
  q.push();
  q.shift(pr.x, pr.y);
  q.spin(pr.lean);
  q.scale(pr.sx, pr.sy);
}

function drawBollard(q, bo) {
  propFrame(q, bo);
  drawShoe(q, -12, -5, 0.5, -1);
  drawShoe(q, 12, -5, 0.5, 1);
  q.shape(softPoly([[-22, -7], [22, -7], [19, -46], [-19, -46]], 6, 10), {
    fill: MID,
    shade: () => q.flat([[8, 0], [40, 0], [40, -60], [7, -60]], DARK),
  });
  q.shape(ovalPts(0, -47, 29, 9, 22), { fill: MID });
  const face = { eyes: bo.eyes, look: bo.look, lid: 0 };
  drawEye(q, -8, -30, 6, 8, face, MID);
  drawEye(q, 8, -30, 6, 8, face, MID);
  drawMouth(q, 0, -17, 16, bo.mouth);
  q.pop();
}

function drawBarrel(q, pr) {
  propFrame(q, pr);
  drawShoe(q, -13, -5, 0.55, -1);
  drawShoe(q, 13, -5, 0.55, 1);
  q.shape(softPoly([[-21, -7], [21, -7], [27, -34], [21, -62], [-21, -62], [-27, -34]], 8, 9), {
    fill: MID,
    shade: () => {
      q.flat([[10, 0], [40, 0], [40, -70], [10, -70]], DARK);
      q.flat([[-40, -16], [40, -16], [40, -21], [-40, -21]], grey(GREYS.ink + 30));
      q.flat([[-40, -50], [40, -50], [40, -55], [-40, -55]], grey(GREYS.ink + 30));
    },
  });
  q.shape(ovalPts(0, -62, 21, 6, 18), { fill: DARK });
  const face = { eyes: pr.eyes, look: pr.look, lid: 0 };
  drawEye(q, -8, -38, 6, 8, face, MID);
  drawEye(q, 8, -38, 6, 8, face, MID);
  drawMouth(q, 0, -26, 15, pr.mouth);
  q.pop();
}

function drawLantern(q, pr) {
  propFrame(q, pr);
  drawShoe(q, -11, -5, 0.5, -1);
  drawShoe(q, 11, -5, 0.5, 1);
  q.shape(softPoly([[-17, -8], [17, -8], [17, -14], [-17, -14]], 2, 8), { fill: DARK });
  q.shape(softPoly([[-14, -14], [14, -14], [16, -50], [-16, -50]], 5, 8), {
    fill: WHITE,
    shade: () => q.flat([[6, -10], [30, -10], [30, -56], [7, -56]], SHADE),
  });
  q.line([[-15, -50], [-13, -14]], q.inkW * 0.7);
  q.line([[15, -50], [13, -14]], q.inkW * 0.7);
  q.shape(softPoly([[-20, -50], [20, -50], [0, -66]], 3, 6), { fill: DARK });
  q.shape(ovalPts(0, -72, 6, 6, 12), { fill: null });
  const face = { eyes: pr.eyes, look: pr.look, lid: 0 };
  drawEye(q, -6, -36, 4.8, 6.4, face, WHITE);
  drawEye(q, 6, -36, 4.8, 6.4, face, WHITE);
  drawMouth(q, 0, -24, 12, pr.mouth);
  q.pop();
}

const DECK_DRAW = Object.freeze({ bollard: drawBollard, barrel: drawBarrel, lantern: drawLantern });

function drawBuoy(q, buoy, g, base, u) {
  q.push();
  q.shift(buoy.x, buoy.y);
  q.spin(buoy.tilt);
  q.scale(buoy.sx, buoy.sy);
  q.line([[0, -28], [0, -50]], q.inkW);
  q.shape(ovalPts(0, -54, 6, 6, 12), { fill: DARK });
  q.shape(ovalPts(0, 0, 30, 30, 28), {
    fill: WHITE,
    shade: () => {
      q.flat([[-40, 11], [40, 11], [40, 40], [-40, 40]], DARK);
      q.flat([[14, -40], [40, -40], [40, 12], [14, 12]], grey(GREYS.shade, 0.9));
    },
  });
  const face = { eyes: buoy.eyes, look: buoy.look, lid: 0 };
  drawEye(q, -10, -11, 6.5, 8.5, face, WHITE);
  drawEye(q, 10, -11, 6.5, 8.5, face, WHITE);
  drawMouth(q, 0, 2, 14, buoy.mouth);
  q.pop();
  // the sea laps at its waterline (background strokes, no boil)
  g.save();
  g.setTransform(base[0], base[1], base[2], base[3], base[4], base[5]);
  const y = buoy.y + 24;
  g.strokeStyle = grey(GREYS.seaCrest + 30);
  g.lineWidth = (2.2 * u) / base[0];
  g.beginPath();
  for (const [x0, x1, dy] of [[-44, -14, 2], [-12, 14, 5], [16, 46, 2]]) {
    g.moveTo(buoy.x + x0, y + dy);
    g.quadraticCurveTo(buoy.x + (x0 + x1) / 2, y + dy - 7, buoy.x + x1, y + dy);
  }
  g.stroke();
  g.restore();
}

// ---------------------------------------------------------------- screen-space layers inside the gate
export const TITLE_TEXT = Object.freeze({ main: '北冥', sub: '远航' });
export const TITLE_FONTS = Object.freeze({ main: 'MaShanZheng', sub: 'NotoSansSC' });

function drawTitleCard(g, gate, u, st, ox, oy) {
  if (!st.title) return;
  const w = 380 * u;
  const h = 116 * u;
  const x = gate.x + gate.w / 2 - w / 2 + ox;
  const y = gate.h - h - 16 * u + oy;
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  roundRectPath(g, x, y, w, h, 10 * u);
  g.fillStyle = grey(24, 0.95);
  g.fill();
  g.strokeStyle = WHITE;
  g.lineWidth = 1.8 * u;
  roundRectPath(g, x + 7 * u, y + 7 * u, w - 14 * u, h - 14 * u, 7 * u);
  g.stroke();
  g.lineWidth = 0.9 * u;
  roundRectPath(g, x + 12 * u, y + 12 * u, w - 24 * u, h - 24 * u, 5 * u);
  g.stroke();
  for (const [cx, cy] of [[x + 20 * u, y + 20 * u], [x + w - 20 * u, y + 20 * u], [x + 20 * u, y + h - 20 * u], [x + w - 20 * u, y + h - 20 * u]]) {
    g.beginPath();
    g.arc(cx, cy, 4.6 * u, 0, TAU);
    g.stroke();
    g.beginPath();
    g.arc(cx, cy, 1.7 * u, 0, TAU);
    g.fillStyle = WHITE;
    g.fill();
  }
  // big letters hop in a travelling wave on the beat; frozen with everything else at the ta-da
  const size = Math.round(60 * u);
  g.font = `400 ${size}px "${TITLE_FONTS.main}"`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const chars = [...TITLE_TEXT.main];
  chars.forEach((ch, i) => {
    const hop = 9 * u * Math.max(0, Math.sin(Math.PI * st.title.beat * 2 - i * 1.1));
    const cx = x + w / 2 + (i - (chars.length - 1) / 2) * size * 1.02;
    const cy = y + h * 0.41 - hop;
    g.fillStyle = INK;
    g.fillText(ch, cx + 4 * u, cy + 4 * u);
    g.lineWidth = size * 0.14;
    g.lineJoin = 'round';
    g.strokeStyle = INK;
    g.strokeText(ch, cx, cy);
    g.fillStyle = WHITE;
    g.fillText(ch, cx, cy);
  });
  const subSize = Math.round(20 * u);
  g.font = `700 ${subSize}px "${TITLE_FONTS.sub}"`;
  g.fillStyle = WHITE;
  const subY = y + h * 0.79;
  [...TITLE_TEXT.sub].forEach((ch, i, arr) => g.fillText(ch, x + w / 2 + (i - (arr.length - 1) / 2) * subSize * 1.9, subY));
  g.strokeStyle = WHITE;
  g.lineWidth = 1.4 * u;
  g.beginPath();
  for (const sgn of [-1, 1]) {
    g.moveTo(x + w / 2 + sgn * subSize * 2.1, subY);
    g.lineTo(x + w / 2 + sgn * subSize * 4.6, subY);
  }
  g.stroke();
  g.restore();
}

function drawIris(g, gate, base, st) {
  const iris = st.iris;
  if (!iris || iris.r >= 1.29) return;
  const cx = base[0] * iris.x + base[4];
  const cy = base[3] * iris.y + base[5];
  const r = iris.r * Math.hypot(gate.w, gate.h) * 0.5;
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.beginPath();
  g.rect(gate.x - 4, gate.y - 4, gate.w + 8, gate.h + 8);
  if (r > 0.5) {
    g.moveTo(cx + r, cy);
    g.arc(cx, cy, r, 0, TAU, true);
  }
  g.fillStyle = '#000';
  g.fill('evenodd');
  g.restore();
}

// ---------------------------------------------------------------- the print pass
function printPass(rgba, w, h, st) {
  const p = st.params;
  const wear = st.print;
  const u = h / 720;
  const gate = gateBox(w, h);
  const n = w * h;
  const L = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) L[i] = (0.2126 * rgba[j] + 0.7152 * rgba[j + 1] + 0.0722 * rgba[j + 2]) / 255;
  // soft focus of an old print: a light cross blur mixed back in
  const S = new Float32Array(n);
  const soft = 0.35;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const up = (y > 0 ? y - 1 : y) * w;
    const dn = (y < h - 1 ? y + 1 : y) * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      const l = x > 0 ? i - 1 : i;
      const r = x < w - 1 ? i + 1 : i;
      S[i] = L[i] * (1 - soft) + ((L[l] + L[r] + L[up + x] + L[dn + x]) / 4) * soft;
    }
  }
  const stamp = (x, y, target, alpha) => {
    const xi = Math.round(x);
    const yi = Math.round(y);
    if (xi < 0 || yi < 0 || xi >= w || yi >= h || alpha <= 0) return;
    const i = yi * w + xi;
    S[i] = lerp(S[i], target, clamp(alpha, 0, 1));
  };
  for (const sc of wear.scratches) {
    const sx = gate.x + sc.x * gate.w;
    const half = Math.max(0.6, sc.px * u);
    const target = sc.light ? 0.93 : 0.05;
    for (let y = Math.floor(sc.y0 * h); y < Math.min(h, Math.ceil(sc.y1 * h)); y++) {
      const xx = sx + Math.sin(y * 0.013 + sc.x * 40) * 1.2 * u;
      for (let x = Math.floor(xx - half - 1); x <= Math.ceil(xx + half + 1); x++) stamp(x, y, target, 0.55 * (1 - Math.abs(x - xx) / (half + 1)));
    }
  }
  for (const sp of wear.specks) {
    const cx = gate.x + sp.x * gate.w;
    const cy = sp.y * h;
    const rx = sp.px * sp.stretch * u;
    const ry = sp.px * u;
    const target = sp.dark ? 0.04 : 0.95;
    for (let y = Math.floor(cy - ry - 1); y <= Math.ceil(cy + ry + 1); y++) {
      for (let x = Math.floor(cx - rx - 1); x <= Math.ceil(cx + rx + 1); x++) {
        const d = ((x - cx) / (rx + 0.5)) ** 2 + ((y - cy) / (ry + 0.5)) ** 2;
        if (d < 1) stamp(x, y, target, 0.85 * (1 - d * d));
      }
    }
  }
  if (wear.hair) {
    const hx = gate.x + wear.hair.x * gate.w;
    const hy = wear.hair.y * h;
    const seed = wear.hair.seed;
    for (let t = 0; t <= 1; t += 0.5 / (90 * u)) {
      const x = hx + t * 70 * u + Math.sin(t * 7 + seed) * 9 * u;
      const y = hy + Math.sin(t * 5.3 + seed * 2) * 12 * u + t * 22 * u;
      stamp(x, y, 0.05, 0.7);
    }
  }
  const out = new Uint8ClampedArray(rgba.length);
  const gcx = gate.x + gate.w / 2;
  const gcy = gate.h / 2;
  const hx = gate.w / 2;
  const hy = gate.h / 2;
  const edgeSoft = 11 * u;
  const grainAmp = 0.045 * (0.5 + p.wear);
  const tint = p.printTone * 9;
  const seed = 700 + (st.frame | 0);
  for (let y = 0; y < h; y++) {
    const py = y + 0.5 - gcy;
    const qy = Math.abs(py) - (hy - gate.r);
    const ny = py / hy;
    for (let x = 0; x < w; x++) {
      const j = (y * w + x) * 4;
      out[j + 3] = 255;
      const px = x + 0.5 - gcx;
      const qx = Math.abs(px) - (hx - gate.r);
      const sd = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - gate.r;
      if (sd > 0.5) continue;
      let v = (S[y * w + x] - 0.5) * p.contrast + 0.5;
      v *= wear.flicker;
      const nx = px / hx;
      const r2 = nx * nx + ny * ny;
      v *= 1 - 0.6 * smoothstep(0.32, 2, r2);
      v *= 0.5 + 0.5 * smoothstep(0, edgeSoft, -sd);
      v += (hash2d(x, y, seed) - 0.5) * grainAmp * (1 - 0.6 * Math.abs(2 * v - 1));
      v = clamp(v, 0, 1);
      const cover = clamp(0.5 - sd, 0, 1);
      const base = v * 255;
      const warm = tint * 4 * v * (1 - v);
      out[j] = (base + warm) * cover;
      out[j + 1] = (base + warm * 0.25) * cover;
      out[j + 2] = (base - warm) * cover;
    }
  }
  return out;
}

// ---------------------------------------------------------------- card entry
export function create(ctx = {}, givenParams = {}) {
  const params = resolveParams(givenParams);
  let applied = false;
  let lastState = null;

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const g = ctx2d;
    const u = H / 720;
    const gate = gateBox(W, H);
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    roundRectPath(g, gate.x, gate.y, gate.w, gate.h, gate.r);
    g.clip();
    const ox = st.print.weaveX * u;
    const oy = st.print.weaveY * u;
    const cam = st.camera;
    const s = u * cam.zoom;
    const base = [s, 0, 0, s, gate.x + gate.w / 2 + ox - cam.x * s, H / 2 + oy - cam.y * s];

    paintBackdrop(g, base, st, u, false);
    drawBeam(g, base, st.lighthouse);
    const q = new Quill(g, base, { inkW: p.inkPx * u, boilAmp: p.boilPx * u, boil: st.boil });
    drawBuoy(q, st.props.buoy, g, base, u);
    drawKun(q, st.kun);
    paintBackdrop(g, base, st, u, true);
    drawSplash(q, st.kun);
    for (const pr of st.props.deck) DECK_DRAW[pr.kind](q, pr);
    drawLighthouse(q, st.lighthouse);
    drawRays(q, st.lighthouse);
    drawStar(q, st.star);
    drawLighthouseArms(q, st.lighthouse);
    drawTitleCard(g, gate, u, st, ox, oy);
    drawIris(g, gate, base, st);
    g.restore();
  }

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    return printPass(rgba, w, h, lastState);
  }

  return {
    apply(frame, dt = 0) {
      lastState = evaluate(ctx, params, frame, dt).styleState;
      applied = true;
    },
    object: { renderCanvas, process },
    dispose() {
      lastState = null;
      applied = false;
    },
  };
}
