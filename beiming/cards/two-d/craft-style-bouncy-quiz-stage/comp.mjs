// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 game-show 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/game-show/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/bouncy-quiz-stage comp side. renderCanvas draws the 10 s quiz round as flat candy vector shapes in a
// 1920x1080 design space: one heavy ink outline, hard offset shadows, no gradient, blur or texture.
// process() turns any frame into flat candy fills with ink edges and a same-hue stripe on its main fill.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { TAU } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';
import { mixRgb, parseHexColor } from '../../_style-lib/raster.mjs';
import { CANDY, CARD_ID, CAST, PALETTE, PARAMS_SPEC, PENG, WINNER, evaluate } from './evaluate.mjs';

export const DESIGN_W = 1920;
export const DESIGN_H = 1080;
const FLOOR_LINE_Y = 880;
const INTRO_FEET_Y = 950;
const PLAY_FEET_Y = 905;
const PODIUM_BASE_Y = 1062;
const INTRO_SCALE = 1.45;
const PLAY_SCALE = 1.45;
const PODIUM_SCALE = 1.2;
const HALF_PI = Math.PI / 2;

const toHex = ([r, g, b]) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
/** Same-hue step: mix a colour toward another by t (flat result, no gradient). */
export function shade(color, toward, t) {
  return toHex(mixRgb(parseHexColor(color), parseHexColor(toward), t));
}

// Rounded stroke letters for words the font subsets cannot spell. Skeleton in a 1-em box: y 0 top,
// y 1 baseline; w is the skeleton width. Drawn as ink stroke, then a narrower colour stroke on top.
const Q = Math.PI / 4;
export const STROKE_GLYPHS = Object.freeze({
  B: { w: 0.615, d: [['M', 0, 1], ['L', 0, 0], ['L', 0.3, 0], ['E', 0.3, 0.245, 0.245, 0.245, -HALF_PI, HALF_PI, false], ['L', 0, 0.49], ['L', 0.36, 0.49], ['E', 0.36, 0.745, 0.255, 0.255, -HALF_PI, HALF_PI, false], ['Z']] },
  I: { w: 0, d: [['M', 0, 0], ['L', 0, 1]] },
  N: { w: 0.6, d: [['M', 0, 1], ['L', 0, 0], ['L', 0.6, 1], ['L', 0.6, 0]] },
  G: { w: 0.9, d: [['M', 0.45 + 0.45 * Math.cos(-Q), 0.5 + 0.5 * Math.sin(-Q)], ['E', 0.45, 0.5, 0.45, 0.5, -Q, 0, true], ['L', 0.52, 0.5]] },
  O: { w: 0.9, d: [['M', 0.9, 0.5], ['E', 0.45, 0.5, 0.45, 0.5, 0, TAU, false]] },
  '!': { w: 0, d: [['M', 0, 0], ['L', 0, 0.6], ['M', 0, 0.96], ['L', 0, 0.962]] },
  '?': { w: 0.58, d: [['M', 0, 0.3], ['E', 0.29, 0.3, 0.29, 0.28, Math.PI, Math.PI * 2.35, false], ['L', 0.29, 0.64], ['L', 0.29, 0.68], ['M', 0.29, 0.96], ['L', 0.29, 0.962]] },
});
export const JUDGE_WORD = 'BINGO!';

// ---------- pen ----------

function finish(k, fill, lw = k.ol) {
  const { g } = k;
  if (fill) {
    g.fillStyle = fill;
    g.fill();
  }
  if (lw > 0) {
    g.lineWidth = lw;
    g.strokeStyle = k.ink;
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.stroke();
  }
}

/** Hard offset shadow: the same shape in ink shifted down-right, then the coloured shape on top. */
function withDrop(k, depth, trace, fill, lw = k.ol) {
  if (depth > 0) {
    k.g.save();
    k.g.translate(depth, depth);
    trace();
    finish(k, k.ink, lw);
    k.g.restore();
  }
  trace();
  finish(k, fill, lw);
}

function roundRect(g, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + rr, y);
  g.lineTo(x + w - rr, y);
  g.arcTo(x + w, y, x + w, y + rr, rr);
  g.lineTo(x + w, y + h - rr);
  g.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  g.lineTo(x + rr, y + h);
  g.arcTo(x, y + h, x, y + h - rr, rr);
  g.lineTo(x, y + rr);
  g.arcTo(x, y, x + rr, y, rr);
  g.closePath();
}

function oval(g, x, y, rx, ry, rot = 0) {
  g.beginPath();
  g.ellipse(x, y, rx, ry, rot, 0, TAU);
}

function starPath(g, x, y, points, rOut, rIn, rot = 0) {
  g.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 ? rIn : rOut;
    const a = rot - HALF_PI + (i * Math.PI) / points;
    if (i === 0) g.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    else g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
  }
  g.closePath();
}

/** Outlined telop: ink stroke painted under the fill, optional hard ink drop. One family, no fallback. */
function telop(k, text, x, y, px, family, weight, fill, { align = 'center', strokeRatio = 0.24, drop = 0 } = {}) {
  const { g } = k;
  g.font = `${weight} ${Math.round(px)}px "${family}"`;
  g.textAlign = align;
  g.textBaseline = 'alphabetic';
  g.lineJoin = 'round';
  g.strokeStyle = k.ink;
  const stroked = strokeRatio > 0;
  if (stroked) g.lineWidth = px * strokeRatio;
  if (drop > 0) {
    g.fillStyle = k.ink;
    if (stroked) g.strokeText(text, x + drop, y + drop);
    g.fillText(text, x + drop, y + drop);
  }
  if (stroked) g.strokeText(text, x, y);
  g.fillStyle = fill;
  g.fillText(text, x, y);
}

/** A word in rounded stroke letters, centred on cx with its baseline at y. */
export function strokeWord(k, word, cx, y, em, fill, { tilt = 0, drop = 0, core = 0.22, gap = 0.46 } = {}) {
  const glyphs = [...word].map((ch) => {
    const gl = STROKE_GLYPHS[ch];
    if (!gl) throw new RangeError(`${CARD_ID}: no stroke glyph for "${ch}"`);
    return gl;
  });
  const total = glyphs.reduce((s, gl) => s + gl.w, 0) + gap * (glyphs.length - 1);
  const { g } = k;
  const trace = () => {
    g.beginPath();
    let x0 = -total / 2;
    for (const gl of glyphs) {
      for (const [op, ...a] of gl.d) {
        if (op === 'M') g.moveTo(x0 + a[0], a[1] - 1);
        else if (op === 'L') g.lineTo(x0 + a[0], a[1] - 1);
        else if (op === 'E') g.ellipse(x0 + a[0], a[1] - 1, a[2], a[3], 0, a[4], a[5], a[6]);
        else if (op === 'Z') g.closePath();
      }
      x0 += gl.w + gap;
    }
  };
  const outer = core + (2 * k.ol) / em;
  g.save();
  g.translate(cx, y);
  g.rotate(tilt);
  g.scale(em, em);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.strokeStyle = k.ink;
  g.lineWidth = outer;
  if (drop > 0) {
    g.save();
    g.translate(drop / em, drop / em);
    trace();
    g.stroke();
    g.restore();
  }
  trace();
  g.stroke();
  g.strokeStyle = fill;
  g.lineWidth = core;
  g.stroke();
  g.restore();
}

// ---------- characters ----------

function traceBody(g) {
  g.beginPath();
  g.moveTo(-66, -20);
  g.bezierCurveTo(-82, -96, -60, -172, 0, -174);
  g.bezierCurveTo(60, -172, 82, -96, 66, -20);
  g.quadraticCurveTo(0, -6, -66, -20);
  g.closePath();
}

function handFor(side, pose) {
  if (side === 1 && pose.arm === 'raise') return [64, -178];
  if (side === 1 && pose.arm === 'press') return [14, -15];
  const rest = [side * 94, -52];
  const up = [side * 104, -184];
  return [rest[0] + (up[0] - rest[0]) * pose.hey, rest[1] + (up[1] - rest[1]) * pose.hey];
}

export function drawArm(k, c, side, pose) {
  const { g } = k;
  const [hx, hy] = handFor(side, pose);
  g.beginPath();
  g.moveTo(side * 58, -90);
  g.lineTo(hx, hy);
  g.lineCap = 'round';
  g.strokeStyle = k.ink;
  g.lineWidth = 26 + 2 * k.ol;
  g.stroke();
  g.strokeStyle = c.body;
  g.lineWidth = 26;
  g.stroke();
  oval(g, hx, hy, 15, 15);
  finish(k, PALETTE.white);
}

function drawEyes(k, eyes) {
  const { g } = k;
  for (const s of [-1, 1]) {
    const x = s * 25;
    if (eyes === 'happy') {
      g.beginPath();
      g.arc(x, -106, 11, Math.PI * 1.12, Math.PI * 1.88);
      g.strokeStyle = k.ink;
      g.lineWidth = 6;
      g.lineCap = 'round';
      g.stroke();
    } else if (eyes === 'dizzy') {
      g.beginPath();
      for (let j = 0; j <= 22; j++) {
        const a = j * 0.6 * s;
        const r = 1.5 + j * 0.55;
        const px = x + Math.cos(a) * r;
        const py = -114 + Math.sin(a) * r;
        if (j === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.strokeStyle = k.ink;
      g.lineWidth = 4;
      g.stroke();
    } else {
      oval(g, x, -116, 10, 15);
      finish(k, k.ink, 0);
      oval(g, x + 3.5, -122, 4.2, 4.2);
      finish(k, PALETTE.white, 0);
    }
  }
}

function drawMouth(k, c, mouth) {
  const { g } = k;
  if (c.mark === 'crest') {
    const gape = mouth === 'open' ? 9 : 0;
    g.beginPath();
    g.moveTo(-15, -104 - gape * 0.3);
    g.lineTo(15, -104 - gape * 0.3);
    g.lineTo(0, -80);
    g.closePath();
    finish(k, PALETTE.yellow, k.ol * 0.75);
    return;
  }
  if (mouth === 'open') {
    g.beginPath();
    g.moveTo(-17, -101);
    g.quadraticCurveTo(0, -62, 17, -101);
    g.closePath();
    finish(k, PALETTE.mouth, k.ol * 0.75);
  } else if (mouth === 'o') {
    oval(g, 0, -92, 8, 10);
    finish(k, PALETTE.mouth, 5);
  } else {
    g.beginPath();
    g.arc(0, -102, 12, Math.PI * 0.18, Math.PI * 0.82);
    g.strokeStyle = k.ink;
    g.lineWidth = 6;
    g.lineCap = 'round';
    g.stroke();
  }
}

function drawHeadMark(k, c) {
  const { g } = k;
  if (c.mark === 'hat') {
    g.beginPath();
    g.moveTo(-108, -146);
    g.quadraticCurveTo(0, -172, 108, -146);
    g.lineTo(10, -226);
    g.quadraticCurveTo(0, -232, -10, -226);
    g.closePath();
    finish(k, PALETTE.straw);
    g.beginPath();
    for (const x of [-46, 46]) {
      g.moveTo(0, -222);
      g.lineTo(x, -158);
    }
    g.lineWidth = 4;
    g.strokeStyle = k.ink;
    g.stroke();
  } else if (c.mark === 'spout') {
    g.beginPath();
    g.moveTo(0, -174);
    g.lineTo(0, -196);
    g.lineWidth = 7;
    g.strokeStyle = k.ink;
    g.lineCap = 'round';
    g.stroke();
    for (const [x, y, rx, ry, r] of [[-22, -200, 8, 11, -0.5], [22, -200, 8, 11, 0.5], [0, -214, 12, 15, 0]]) {
      oval(g, x, y, rx, ry, r);
      finish(k, PALETTE.sky);
    }
  } else if (c.mark === 'star') {
    g.beginPath();
    g.moveTo(0, -174);
    g.lineTo(0, -202);
    g.lineWidth = 6;
    g.strokeStyle = k.ink;
    g.stroke();
    starPath(g, 0, -224, 5, 24, 11);
    finish(k, PALETTE.yellow);
  } else if (c.mark === 'crest') {
    for (const [x, y, r] of [[-17, -184, -0.45], [17, -184, 0.45], [0, -194, 0]]) {
      oval(g, x, y, 9, 21, r);
      finish(k, PALETTE.yellow);
    }
  }
}

/** One contestant in local space: origin at the feet, body 174 units tall at scale 1. */
export function drawBean(k, c, pose, { skipArm = 0, flap = 0 } = {}) {
  const { g } = k;
  const dark = shade(c.body, k.ink, 0.3);
  if (c.mark === 'spout') {
    g.beginPath();
    g.moveTo(58, -48);
    g.quadraticCurveTo(96, -62, 118, -98);
    g.quadraticCurveTo(104, -54, 126, -20);
    g.quadraticCurveTo(90, -30, 58, -26);
    g.closePath();
    finish(k, c.body);
  }
  if (c.mark === 'crest') {
    for (const s of [-1, 1]) {
      g.save();
      g.translate(s * 56, -104);
      g.rotate(s * (-0.3 - 0.55 * flap));
      oval(g, s * 72, 0, 80, 34);
      finish(k, PALETTE.yellow);
      g.restore();
    }
  }
  for (const s of [-1, 1]) {
    oval(g, s * 32, -12, 23, 13);
    finish(k, dark);
  }
  traceBody(g);
  finish(k, c.body);
  oval(g, 0, -66, 42, 34);
  finish(k, shade(c.body, PALETTE.white, 0.5), 0);
  drawEyes(k, pose.eyes);
  for (const s of [-1, 1]) {
    oval(g, s * 47, -94, 12, 7);
    finish(k, PALETTE.blush, 0);
  }
  drawMouth(k, c, pose.mouth);
  drawHeadMark(k, c);
  for (const s of [-1, 1]) if (s !== skipArm && c.mark !== 'crest') drawArm(k, c, s, pose);
}

function placeBean(k, c, pose, x, feetY, scale, opts = {}) {
  const { g } = k;
  const lift = pose.dropY + pose.hopY;
  const sq = pose.squash;
  oval(g, x, feetY + 6, 76 * scale * (1 - Math.min(0.5, -lift / 400)), 13 * scale);
  finish(k, k.floorShade, 0);
  g.save();
  g.translate(x, feetY + lift);
  g.scale(scale * (1 + sq * 0.6), scale * (1 - sq));
  drawBean(k, c, pose, opts);
  g.restore();
}

// ---------- sets ----------

function drawDotSet(k, st) {
  const { g } = k;
  g.fillStyle = st.ground;
  g.fillRect(0, 0, DESIGN_W, DESIGN_H);
  const step = 72;
  const drift = st.dotDrift % step;
  g.beginPath();
  for (let row = -1; row * step < FLOOR_LINE_Y + step; row++) {
    const y = row * step + drift * 0.5;
    const off = (row % 2 ? step / 2 : 0) + drift;
    for (let x = -step + off; x < DESIGN_W + step; x += step) {
      g.moveTo(x + 10, y);
      g.arc(x, y, 10, 0, TAU);
    }
  }
  g.fillStyle = shade(st.ground, PALETTE.white, 0.22);
  g.fill();
}

function drawBunting(k) {
  const { g } = k;
  const swags = [[-40, 960], [960, 1960]];
  g.beginPath();
  for (const [x0, x1] of swags) {
    g.moveTo(x0, 26);
    g.quadraticCurveTo((x0 + x1) / 2, 116, x1, 26);
  }
  g.lineWidth = 5;
  g.strokeStyle = k.ink;
  g.stroke();
  let n = 0;
  for (const [x0, x1] of swags) {
    for (let j = 1; j < 9; j++) {
      const u = j / 9;
      const x = (1 - u) * (1 - u) * x0 + 2 * u * (1 - u) * ((x0 + x1) / 2) + u * u * x1;
      const y = (1 - u) * (1 - u) * 26 + 2 * u * (1 - u) * 116 + u * u * 26;
      g.beginPath();
      g.moveTo(x - 30, y);
      g.lineTo(x + 30, y);
      g.lineTo(x, y + 64);
      g.closePath();
      finish(k, CANDY[n++ % 5], k.ol * 0.75);
    }
  }
}

function drawFloor(k) {
  const { g } = k;
  g.fillStyle = k.floor;
  g.fillRect(0, FLOOR_LINE_Y, DESIGN_W, DESIGN_H - FLOOR_LINE_Y);
  g.beginPath();
  g.moveTo(-20, FLOOR_LINE_Y);
  g.lineTo(DESIGN_W + 20, FLOOR_LINE_Y);
  g.lineWidth = k.ol;
  g.strokeStyle = k.ink;
  g.stroke();
}

function drawStage(k, st) {
  drawDotSet(k, st);
  drawFloor(k);
  drawBunting(k);
}

function drawStripeSet(k, st) {
  const { g } = k;
  g.fillStyle = st.ground;
  g.fillRect(0, 0, DESIGN_W, DESIGN_H);
  const period = 150;
  const off = st.stripeShift % period;
  g.save();
  g.translate(DESIGN_W / 2, DESIGN_H / 2);
  g.rotate(-0.45);
  g.fillStyle = shade(st.ground, PALETTE.white, 0.24);
  for (let x = -1500 + off; x < 1500; x += period) g.fillRect(x, -1400, period / 2, 2800);
  g.restore();
}

function drawRaySet(k, st) {
  const { g } = k;
  g.fillStyle = st.ground;
  g.fillRect(0, 0, DESIGN_W, DESIGN_H);
  const n = 20;
  const cx = 960;
  const cy = 600;
  g.beginPath();
  for (let i = 0; i < n; i += 2) {
    const a0 = st.rayAngle + (i * TAU) / n;
    const a1 = a0 + TAU / n;
    g.moveTo(cx, cy);
    g.lineTo(cx + Math.cos(a0) * 2400, cy + Math.sin(a0) * 2400);
    g.lineTo(cx + Math.cos(a1) * 2400, cy + Math.sin(a1) * 2400);
    g.closePath();
  }
  g.fillStyle = shade(st.ground, PALETTE.white, 0.12);
  g.fill();
}

/** A cloud is a union of discs: ink rims first, white fills over them, so only the silhouette is outlined. */
function drawCloud(k, x, y, s) {
  const { g } = k;
  const discs = [[-64, 4, 44], [-4, -24, 60], [60, 2, 46], [0, 18, 50]];
  g.beginPath();
  for (const [dx, dy, r] of discs) {
    g.moveTo(x + (dx + r) * s, y + dy * s);
    g.arc(x + dx * s, y + dy * s, r * s, 0, TAU);
  }
  g.lineWidth = k.ol * 2;
  g.strokeStyle = k.ink;
  g.stroke();
  g.fillStyle = PALETTE.white;
  g.fill();
}

// ---------- props ----------

function drawPodium(k, c, i, st) {
  const { g } = k;
  const lit = st.lit === i;
  withDrop(k, k.sh * 0.8, () => roundRect(g, -112, -112, 224, 112, 16), lit ? PALETTE.yellow : PALETTE.cream);
  roundRect(g, -126, -134, 252, 28, 12);
  finish(k, c.body);
  oval(g, -112, -126, 25, 25);
  finish(k, k.ink, 0);
  telop(k, c.tag, -112, -114, 32, 'NotoSansSC', 900, PALETTE.white, { strokeRatio: 0 });
  const hot = st.pressed[i] || lit;
  oval(g, 0, -134, 36, 9);
  finish(k, k.ink, 0);
  g.beginPath();
  g.ellipse(0, -136, 27, 22, 0, Math.PI, TAU);
  g.closePath();
  finish(k, hot ? PALETTE.yellow : PALETTE.red);
  if (st.pressed[i]) {
    g.beginPath();
    for (let j = 0; j < 7; j++) {
      const a = Math.PI + (j * Math.PI) / 6;
      g.moveTo(Math.cos(a) * 44, -140 + Math.sin(a) * 40);
      g.lineTo(Math.cos(a) * 64, -140 + Math.sin(a) * 58);
    }
    g.lineWidth = 6;
    g.strokeStyle = k.ink;
    g.stroke();
  }
  const flip = st.boards[i];
  if (flip > 0) {
    g.save();
    g.translate(0, -56);
    g.scale(1, flip);
    roundRect(g, -92, -34, 184, 68, 12);
    finish(k, PALETTE.navy);
    telop(k, c.answer, 0, 17, 48, 'NotoSansSC', 900, PALETTE.yellow, { strokeRatio: 0 });
    g.restore();
  }
  const stamp = st.scene === 'verdict' ? st.verdict.stamps[i] : 0;
  if (stamp > 0) {
    g.save();
    g.translate(0, -56);
    g.scale(stamp, stamp);
    g.rotate(-0.14);
    g.beginPath();
    if (i === WINNER) g.ellipse(0, 0, 118, 58, 0, 0, TAU);
    else {
      g.moveTo(-74, -42);
      g.lineTo(74, 42);
      g.moveTo(74, -42);
      g.lineTo(-74, 42);
    }
    g.lineCap = 'round';
    g.strokeStyle = k.ink;
    g.lineWidth = 15 + 2 * k.ol;
    g.stroke();
    g.strokeStyle = i === WINNER ? PALETTE.red : PALETTE.sky;
    g.lineWidth = 15;
    g.stroke();
    g.restore();
  }
}

function drawPointer(k, x, y, pop) {
  const { g } = k;
  g.save();
  g.translate(x, y);
  g.scale(pop, pop);
  withDrop(k, k.sh * 0.6, () => {
    g.beginPath();
    g.moveTo(-36, -30);
    g.lineTo(36, -30);
    g.lineTo(0, 28);
    g.closePath();
  }, PALETTE.yellow);
  g.restore();
}

function drawBanner(k, slide) {
  if (slide <= 0) return;
  const { g } = k;
  g.save();
  g.translate(64 - 640 * (1 - slide), 58);
  g.rotate(-0.035);
  withDrop(k, k.sh, () => roundRect(g, 0, 0, 396, 136, 30), PALETTE.red);
  oval(g, 80, 68, 44, 44);
  finish(k, PALETTE.yellow);
  telop(k, '1', 80, 92, 66, 'NotoSansSC', 900, k.ink, { strokeRatio: 0 });
  telop(k, '北冥', 254, 102, 92, 'MaShanZheng', 400, PALETTE.white, { strokeRatio: 0.22 });
  g.restore();
}

function drawBurst(k, x, y, st) {
  const { g } = k;
  const v = st.verdict;
  const s = v.judge * (1 + 0.05 * v.breath);
  g.save();
  g.translate(x, y);
  g.scale(s, s);
  withDrop(k, k.sh, () => starPath(g, 0, 0, 14, 236, 168, st.rayAngle * 0.6), PALETTE.yellow);
  g.restore();
  if (v.burst > 0 && v.burst < 1) {
    const p = v.burst;
    g.beginPath();
    g.arc(x, y, 150 + 300 * p, 0, TAU);
    g.lineWidth = 22 * (1 - p);
    g.strokeStyle = PALETTE.white;
    g.stroke();
    g.beginPath();
    for (let j = 0; j < 12; j++) {
      const a = (j * TAU) / 12 + 0.13;
      g.moveTo(x + Math.cos(a) * (280 + 160 * p), y + Math.sin(a) * (230 + 140 * p));
      g.lineTo(x + Math.cos(a) * (340 + 220 * p), y + Math.sin(a) * (280 + 190 * p));
    }
    g.lineWidth = 9;
    g.lineCap = 'round';
    g.strokeStyle = k.ink;
    g.stroke();
  }
}

function drawConfetti(k, age) {
  if (age < 0) return;
  const { g } = k;
  for (let i = 0; i < 96; i++) {
    const hs = hash1d(i, 'quiz-confetti-spin');
    const x = hash1d(i, 'quiz-confetti-x') * DESIGN_W + Math.sin(age * (2 + 3 * hs) + i) * 26;
    const y = -60 - hash1d(i, 'quiz-confetti-y') * 760 + age * (430 + 280 * hash1d(i, 'quiz-confetti-v'));
    if (y < -60 || y > DESIGN_H + 40) continue;
    g.save();
    g.translate(x, y);
    g.rotate(hs * TAU + age * (4 + 6 * hs) * (i % 2 ? 1 : -1));
    g.fillStyle = CANDY[i % CANDY.length];
    g.fillRect(-12, -5, 24, 10);
    g.restore();
  }
}

// ---------- scenes ----------

function drawIntro(k, st) {
  drawStage(k, st);
  const { g } = k;
  const glyphs = ['北', '冥'];
  glyphs.forEach((ch, j) => {
    const s = st.title.glyphs[j];
    if (s <= 0) return;
    g.save();
    g.translate(960 + (j ? 150 : -150), 330);
    g.scale(s, s);
    g.rotate(j ? 0.05 : -0.05);
    telop(k, ch, 0, 100, 290, 'MaShanZheng', 400, PALETTE.white, { strokeRatio: 0.2, drop: k.sh });
    g.restore();
  });
  st.cast.forEach((pose, i) => {
    if (!pose.visible) return;
    const c = CAST[i];
    placeBean(k, c, pose, c.x, INTRO_FEET_Y, INTRO_SCALE);
    if (pose.dropY === 0) {
      g.save();
      g.translate(c.x, INTRO_FEET_Y + 30);
      roundRect(g, -46, 0, 92, 58, 29);
      finish(k, k.ink, 0);
      telop(k, c.tag, 0, 46, 46, 'NotoSansSC', 900, PALETTE.white, { strokeRatio: 0 });
      g.restore();
    }
  });
}

/** The question as pictures: the 鹏, an up arrow, then "? km". Laid out in card space (1160 x 500). */
function drawAskRow(k, st, { icon, arrow, ask, iconHop }) {
  const { g } = k;
  const sway = (Math.floor(st.frame / 12) % 2 ? 1 : -1) * 0.06;
  if (icon > 0) {
    g.save();
    g.translate(-330, 175 + iconHop);
    g.scale(1.05 * icon, 1.05 * icon);
    drawBean(k, PENG, { arm: 'rest', hey: 0, eyes: 'open', mouth: 'smile' }, { flap: Math.sin(st.frame * 0.52) });
    g.restore();
  }
  if (arrow > 0) {
    g.save();
    g.translate(20, 175);
    g.scale(arrow, arrow);
    withDrop(k, k.sh, () => {
      g.beginPath();
      g.moveTo(-40, 0);
      g.lineTo(40, 0);
      g.lineTo(40, -170);
      g.lineTo(100, -170);
      g.lineTo(0, -320);
      g.lineTo(-100, -170);
      g.lineTo(-40, -170);
      g.closePath();
    }, PALETTE.orange);
    g.restore();
  }
  if (ask > 0) {
    g.save();
    g.translate(350, 40);
    g.scale(ask, ask);
    g.rotate(sway);
    strokeWord(k, '?', -110, 90, 230, PALETTE.pink, { drop: k.sh * 0.8 });
    telop(k, 'km', 80, 84, 140, 'NotoSansSC', 900, PALETTE.white, { drop: k.sh * 0.8 });
    g.restore();
  }
}

function drawQuestion(k, st) {
  drawStripeSet(k, st);
  const { g } = k;
  const cd = st.card;
  if (cd.pop <= 0) return;
  g.save();
  g.translate(960, 540);
  g.scale(cd.pop, cd.pop);
  g.rotate(-0.015);
  withDrop(k, k.sh * 1.2, () => roundRect(g, -580, -250, 1160, 500, 44), PALETTE.cream, k.ol * 1.25);
  oval(g, -506, -236, 54, 54);
  finish(k, PALETTE.yellow);
  telop(k, '1', -506, -208, 78, 'NotoSansSC', 900, k.ink, { strokeRatio: 0 });
  drawAskRow(k, st, cd);
  g.restore();
}

/** During play the question shrinks to a plate at the top centre, so the stage never loses it. */
function drawQuestionPlate(k, st) {
  if (st.plate <= 0) return;
  const { g } = k;
  g.save();
  g.translate(1010, 150);
  g.scale(st.plate * 0.4, st.plate * 0.4);
  withDrop(k, k.sh * 2.2, () => roundRect(g, -620, -270, 1240, 540, 70), PALETTE.cream, k.ol * 2.4);
  const kk = { ...k, ol: k.ol * 2.2, sh: k.sh * 1.6 };
  drawAskRow(kk, st, { icon: 1, arrow: 1, ask: 1, iconHop: st.card.iconHop });
  g.restore();
}

function drawContestRow(k, st) {
  const { g } = k;
  st.cast.forEach((pose, i) => {
    const c = CAST[i];
    const pressing = pose.arm === 'press';
    placeBean(k, c, pose, c.x, PLAY_FEET_Y, PLAY_SCALE, { skipArm: pressing ? 1 : 0 });
    g.save();
    g.translate(c.x, PODIUM_BASE_Y);
    const s = PODIUM_SCALE * st.podiums;
    g.scale(s, s);
    drawPodium(k, c, i, st);
    g.restore();
    if (pressing) {
      g.save();
      g.translate(c.x, PLAY_FEET_Y + pose.hopY);
      g.scale(PLAY_SCALE, PLAY_SCALE);
      drawArm(k, c, 1, pose);
      g.restore();
    }
  });
  if (st.lit >= 0) {
    const c = CAST[st.lit];
    drawPointer(k, c.x, PLAY_FEET_Y - 300 * PLAY_SCALE + 10 * (1 - st.beatFrac), 0.7 + 0.3 * st.litPop);
  }
}

function drawPlay(k, st) {
  drawStage(k, st);
  drawQuestionPlate(k, st);
  drawContestRow(k, st);
  drawBanner(k, st.banner);
}

function drawReveal(k, st) {
  drawRaySet(k, st);
  const { g } = k;
  const r = st.reveal;
  for (let i = 0; i < 7; i++) {
    const span = DESIGN_H + 420;
    const y = ((hash1d(i, 'quiz-cloud-y') * span + r.scroll * (0.7 + 0.5 * hash1d(i, 'quiz-cloud-v'))) % span) - 210;
    drawCloud(k, 120 + i * 280 + hash1d(i, 'quiz-cloud-x') * 90, y, 0.8 + 0.5 * hash1d(i, 'quiz-cloud-s'));
  }
  g.beginPath();
  for (let i = 0; i < 10; i++) {
    const x = 640 + hash1d(i, 'quiz-speed-x') * 640;
    const len = 90 + hash1d(i, 'quiz-speed-l') * 140;
    const y = ((hash1d(i, 'quiz-speed-y') * 1400 + r.scroll * 1.8) % 1400) - 160;
    g.moveTo(x, y);
    g.lineTo(x, y + len);
  }
  g.lineWidth = 8;
  g.lineCap = 'round';
  g.strokeStyle = k.ink;
  g.stroke();
  withDrop(k, k.sh * 0.6, () => roundRect(g, 1712, 270, 64, 720, 30), PALETTE.cream);
  g.save();
  roundRect(g, 1712, 270, 64, 720, 30);
  g.clip();
  g.beginPath();
  for (let y = 270 + (r.scroll % 72) - 72; y < 1000; y += 72) {
    g.moveTo(1712, y);
    g.lineTo(1748, y);
  }
  g.lineWidth = 6;
  g.strokeStyle = k.ink;
  g.stroke();
  g.restore();
  g.save();
  g.translate(1690, 630);
  withDrop(k, 0, () => {
    g.beginPath();
    g.moveTo(-34, -26);
    g.lineTo(14, 0);
    g.lineTo(-34, 26);
    g.closePath();
  }, PALETTE.red);
  g.restore();
  g.save();
  g.translate(960, 820 - 150 * r.rise + 14 * Math.sin(st.frame * 0.52));
  g.scale(1.6, 1.6);
  drawBean(k, PENG, { arm: 'rest', hey: 0, eyes: r.landed ? 'happy' : 'open', mouth: 'open' }, { flap: r.flap });
  g.restore();
  g.save();
  g.translate(960, 150);
  const bump = 1 + (r.landed ? 0.22 : 0.1) * r.counterBump;
  g.scale(bump, bump);
  withDrop(k, k.sh, () => roundRect(g, -340, -76, 680, 152, 40), PALETTE.navy);
  telop(k, `${r.counter} km`, 0, 40, 108, 'NotoSansSC', 900, PALETTE.yellow, { strokeRatio: 0.2 });
  g.restore();
}

function drawVerdict(k, st) {
  drawStage(k, st);
  drawBurst(k, 960, 280, st);
  drawContestRow(k, st);
  drawBanner(k, st.banner);
  if (st.verdict.judge > 0) {
    const { g } = k;
    g.save();
    g.translate(960, 280);
    g.scale(st.verdict.judge, st.verdict.judge);
    strokeWord(k, JUDGE_WORD, 0, 70, 150, PALETTE.pink, { tilt: -0.1, drop: k.sh });
    g.restore();
  }
  drawConfetti(k, st.verdict.confettiAge);
}

const SCENE_PAINTERS = Object.freeze({
  intro: drawIntro,
  question: drawQuestion,
  play: drawPlay,
  reveal: drawReveal,
  verdict: drawVerdict,
});

// ---------- pixel filter ----------

function filterPalette(p) {
  return [p.inkColor, PALETTE.white, PALETTE.cream, PALETTE.yellow, PALETTE.orange, PALETTE.red, PALETTE.pink,
    PALETTE.green, PALETTE.lime, PALETTE.sky, PALETTE.blue, PALETTE.purple, PALETTE.navy, p.stageColor];
}

function dilate(mask, w, h, r) {
  const tmp = new Uint8Array(mask.length);
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let dx = -r; dx <= r; dx++) {
        const xx = x + dx;
        if (xx >= 0 && xx < w && mask[y * w + xx]) {
          tmp[y * w + x] = 1;
          break;
        }
      }
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy;
        if (yy >= 0 && yy < h && tmp[yy * w + x]) {
          out[y * w + x] = 1;
          break;
        }
      }
    }
  }
  return out;
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;

  function renderCanvas(g, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const k = {
      g,
      ink: p.inkColor,
      ol: p.outlinePx,
      sh: p.shadowPx,
      floor: shade(st.ground, p.inkColor, 0.28),
      floorShade: shade(st.ground, p.inkColor, 0.45),
    };
    g.save();
    g.scale(W / DESIGN_W, H / DESIGN_H);
    const z = 1 + st.punch;
    g.translate(DESIGN_W / 2, DESIGN_H / 2);
    g.scale(z, z);
    g.translate(-DESIGN_W / 2, -DESIGN_H / 2);
    (SCENE_PAINTERS[st.scene] ?? drawIntro)(k, st);
    g.restore();
    if (st.flash > 0) {
      g.fillStyle = `rgba(255, 255, 255, ${(0.9 * st.flash).toFixed(3)})`;
      g.fillRect(0, 0, W, H);
    }
  }

  function process(rgba, size) {
    if (!applied) {
      throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    }
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    const pal = filterPalette(p).map((c) => parseHexColor(c));
    const n = w * h;
    const label = new Uint8Array(n);
    const counts = new Uint32Array(pal.length);
    for (let q = 0, i = 0; q < n; q++, i += 4) {
      const m = (rgba[i] + rgba[i + 1] + rgba[i + 2]) / 3;
      const r = m + (rgba[i] - m) * 1.4;
      const gg = m + (rgba[i + 1] - m) * 1.4;
      const b = m + (rgba[i + 2] - m) * 1.4;
      let best = 0;
      let bestD = Infinity;
      for (let j = 0; j < pal.length; j++) {
        const c = pal[j];
        const dr = r - c[0];
        const dg = gg - c[1];
        const db = b - c[2];
        const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
        if (d < bestD) {
          bestD = d;
          best = j;
        }
      }
      label[q] = best;
      counts[best]++;
    }
    let dominant = 0;
    for (let j = 1; j < pal.length; j++) if (counts[j] > counts[dominant]) dominant = j;

    const edge = new Uint8Array(n);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const q = y * w + x;
        const l = label[q];
        if ((x + 1 < w && label[q + 1] !== l) || (y + 1 < h && label[q + w] !== l)) edge[q] = 1;
      }
    }
    const reach = Math.max(0, Math.round((p.outlinePx * w) / DESIGN_W / 2) - 1);
    const inked = reach > 0 ? dilate(edge, w, h, reach) : edge;

    const ink = pal[0];
    const stripe = mixRgb(pal[dominant], [255, 255, 255], 0.2);
    const period = Math.max(4, Math.round((96 * w) / DESIGN_W));
    const shift = Math.round((st.stripeShift * w) / DESIGN_W);
    const out = new Uint8ClampedArray(rgba.length);
    for (let y = 0, q = 0; y < h; y++) {
      for (let x = 0; x < w; x++, q++) {
        const i = q * 4;
        let c = pal[label[q]];
        if (inked[q]) c = ink;
        else if (label[q] === dominant && (((x + y + shift) % period) + period) % period < period / 2) c = stripe;
        out[i] = c[0];
        out[i + 1] = c[1];
        out[i + 2] = c[2];
        out[i + 3] = rgba[i + 3];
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
      lastState = null;
      applied = false;
    },
  };
}
