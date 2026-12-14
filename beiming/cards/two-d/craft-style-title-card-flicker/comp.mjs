// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 silent-film 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/silent-film/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/title-card-flicker, comp side.
// Order of work for every printed frame:
//   1. picture, painted in grey values only (sky, sea, pier, a jointed fisherman, the Kun) or a black intertitle,
//      in 4:3 gate space, carried by the gate weave and the occasional perforation slip; the iris is part of it;
//   2. re-inking (scenes only): wash posterised into five soft steps, dark-side contours from a two-radius blur
//      difference, 45-degree hatching in the darks and a crossing set in the deepest, redrawn on twos;
//   3. one print pass: flicker, uneven density, halation, S-curve into print black/white, rounded gate with a soft
//      rim, vignette, broken scratches, one-frame dust, a hair in the gate, edge burn, two-octave grain, sepia mix;
//   4. the theatre: velvet drapes either side of the gate, lit by the screen and by footlights, parting at the start.
// Screen text uses only the repo font subsets (MaShanZheng for 北冥, NotoSansSC for the rest); the exclamation
// mark is drawn as a shape. Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { CARD_ID, GATE_ASPECT, KUN_EYE, PARAMS_SPEC, REF, STAGE, evaluate } from './evaluate.mjs';

/** Grey values of the painting (0 black, 1 white), before re-inking and printing. */
const TONE = Object.freeze({
  line: 0.07,
  skyTop: 0.82,
  sky: 0.93,
  cloud: 0.98,
  headland: 0.42,
  tower: 0.95,
  seaFar: 0.7,
  seaNear: 0.46,
  rippleDark: 0.4,
  rippleLight: 0.92,
  deckTop: 0.56,
  pierSide: 0.27,
  piling: 0.2,
  basket: 0.7,
  jacket: 0.19,
  sash: 0.76,
  trousers: 0.5,
  skin: 0.8,
  sandal: 0.24,
  hat: 0.7,
  rod: 0.36,
  kun: 0.26,
  kunSpot: 0.72,
  eyeWhite: 0.97,
  foam: 0.98,
  gull: 0.97,
  fish: 0.93,
  card: 0.06,
  cardInk: 0.94,
  cardRule: 0.8,
});

/** Thresholds of the hatch sets on the posterised wash. */
export const HATCH_LIGHT = 0.6;
export const HATCH_CROSS = 0.33;
const WASH_STEPS = 5;

const FACE = Object.freeze({ brush: 'MaShanZheng', sans: 'NotoSansSC' });
const fontOf = (weight, px, face) => `${weight} ${Math.round(px)}px "${FACE[face]}"`;
const grey = (v, a = 1) => {
  const n = Math.round(clamp(v, 0, 1) * 255);
  return a >= 1 ? `rgb(${n},${n},${n})` : `rgba(${n},${n},${n},${a})`;
};

/** The projected picture inside a frame of any size (pixels): 4:3, full height, centred. */
export function gateBox(w, h) {
  const gw = Math.min(w, Math.round(h * GATE_ASPECT));
  return { x: Math.round((w - gw) / 2), y: 0, w: gw, h };
}

// ---- Small drawing kit (reference px). ----

function pathOf(c, pts, close = true) {
  c.beginPath();
  c.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]);
  if (close) c.closePath();
}

function fillShape(c, pts, v, line = 2.2) {
  pathOf(c, pts);
  c.fillStyle = grey(v);
  c.fill();
  if (line > 0) {
    c.lineWidth = line;
    c.strokeStyle = grey(TONE.line);
    c.stroke();
  }
}

/** Tapered capsule from a (radius ra) to b (radius rb). */
function limb(c, a, b, ra, rb, v, line = 2) {
  const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
  c.beginPath();
  c.arc(a[0], a[1], ra, ang + Math.PI / 2, ang + Math.PI * 1.5);
  c.arc(b[0], b[1], rb, ang - Math.PI / 2, ang + Math.PI / 2);
  c.closePath();
  c.fillStyle = grey(v);
  c.fill();
  if (line > 0) {
    c.lineWidth = line;
    c.strokeStyle = grey(TONE.line);
    c.stroke();
  }
}

function disc(c, x, y, r, v, line = 0) {
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.fillStyle = grey(v);
  c.fill();
  if (line > 0) {
    c.lineWidth = line;
    c.strokeStyle = grey(TONE.line);
    c.stroke();
  }
}

function stroke(c, pts, w, v = TONE.line, a = 1) {
  pathOf(c, pts, false);
  c.lineWidth = w;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.strokeStyle = grey(v, a);
  c.stroke();
}

/** Two-bone solve: the joint between `from` and `to`, on the side `prefer` scores higher. */
function joint(from, to, a, b, prefer) {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const d = clamp(Math.hypot(dx, dy), Math.abs(a - b) + 1, a + b - 0.5);
  const base = Math.atan2(dy, dx);
  const off = Math.acos(clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1));
  const c1 = [from[0] + a * Math.cos(base + off), from[1] + a * Math.sin(base + off)];
  const c2 = [from[0] + a * Math.cos(base - off), from[1] + a * Math.sin(base - off)];
  return prefer(c1) >= prefer(c2) ? c1 : c2;
}

function quadAt(p0, p1, p2, u) {
  const v = 1 - u;
  return [v * v * p0[0] + 2 * v * u * p1[0] + u * u * p2[0], v * v * p0[1] + 2 * v * u * p1[1] + u * u * p2[1]];
}

// ---- The fisherman: a jointed side-view figure, about seven heads tall. ----

const BODY = Object.freeze({ thigh: 62, shin: 60, torso: 90, neck: 9, headR: 17, upper: 47, fore: 45, rod: 215 });
/** The puppet is built at one size and staged larger, scaled about his feet, so the body acting reads as a thumbnail. */
const FIGURE_SCALE = 1.3;

/** Joint positions in puppet space (feet on the deck, unscaled); the rod is held at two grips. */
function puppetRig(fs) {
  const f = fs.facing;
  const ground = STAGE.deck;
  const hip = [fs.x + f * 18 * fs.lean, ground - (117 - 42 * fs.crouch)];
  const up = [-f * Math.sin(fs.lean), -Math.cos(fs.lean)];
  const at = (p, d, s) => [p[0] + d[0] * s, p[1] + d[1] * s];
  const shoulder = at(hip, up, 78);
  const neck = at(hip, up, BODY.torso);
  const head = at(neck, up, BODY.neck + BODY.headR);
  const feet = [[fs.x - f * 19, ground], [fs.x + f * 16, ground]];
  const knees = feet.map((ft) => joint(hip, ft, BODY.thigh, BODY.shin, (p) => f * p[0]));
  const rodDir = [f * Math.cos(fs.rod), -Math.sin(fs.rod)];
  const butt = [hip[0] + f * 10, hip[1] - 6];
  const gripLow = at(butt, rodDir, 16);
  const gripHigh = at(butt, rodDir, 58);
  const hatY = head[1] - BODY.headR + 6 - fs.hatJump - 24 * fs.hatRaise;
  const brim = [head[0] + f * 6, hatY + 2];
  const nearHand = [lerp(gripLow[0], brim[0], fs.hatHand), lerp(gripLow[1], brim[1], fs.hatHand)];
  const hands = [gripHigh, nearHand];
  const elbows = hands.map((h) => joint(shoulder, h, BODY.upper, BODY.fore, (p) => p[1] - f * 0.3 * p[0]));
  const straightTip = at(butt, rodDir, BODY.rod);
  const tip = [straightTip[0] + f * 0.05 * BODY.rod * fs.bend, straightTip[1] + 0.3 * BODY.rod * fs.bend];
  const mid = at(butt, rodDir, BODY.rod * 0.6);
  return { f, hip, up, shoulder, neck, head, feet, knees, butt, mid, tip, hands, elbows, hatY };
}

/** The same joints in stage space (reference px). */
export function fisherRig(fs) {
  const r = puppetRig(fs);
  const ground = STAGE.deck;
  const map = (p) => [fs.x + (p[0] - fs.x) * FIGURE_SCALE, ground + (p[1] - ground) * FIGURE_SCALE];
  const out = { f: r.f, up: r.up, hatY: ground + (r.hatY - ground) * FIGURE_SCALE };
  for (const k of ['hip', 'shoulder', 'neck', 'head', 'butt', 'mid', 'tip']) out[k] = map(r[k]);
  for (const k of ['feet', 'knees', 'hands', 'elbows']) out[k] = r[k].map(map);
  return out;
}

/** Where the hooked fish is (reference px), from the rig and the fish state. */
export function fishAt(rig, sc) {
  const line = 64;
  const hang = [rig.tip[0] + Math.sin(sc.fish.swing) * line, rig.tip[1] + Math.cos(sc.fish.swing) * line];
  if (sc.fish.phase !== 'flying') return hang;
  const u = sc.fish.flight;
  return [lerp(STAGE.float[0], hang[0], u), lerp(STAGE.float[1], hang[1], u) - 120 * Math.sin(Math.PI * u)];
}

/** Gate-space anchors the iris has to hold: the Kun's eye, the fisherman's head and feet, the fish. */
export function sceneAnchors(sc) {
  const rig = fisherRig(sc.fisher);
  return {
    eye: [STAGE.kunCenterX + KUN_EYE.dx, sc.kun.top + KUN_EYE.dy],
    head: rig.head,
    feet: rig.feet[0],
    fish: fishAt(rig, sc),
  };
}

function paintHead(c, rig, fs) {
  const h = fs.headFacing;
  const [x, y] = rig.head;
  c.save();
  c.translate(rig.neck[0], rig.neck[1]);
  c.rotate(h * fs.nod + rig.f * 0.4 * fs.lean * -1);
  c.translate(x - rig.neck[0], y - rig.neck[1]);
  disc(c, 0, 0, BODY.headR, TONE.skin, 1.5);
  // dark hair at the back of the head, under the hat
  c.beginPath();
  c.arc(0, 0, BODY.headR, h > 0 ? Math.PI * 0.55 : -Math.PI * 0.5, h > 0 ? Math.PI * 1.5 : Math.PI * 0.45);
  c.closePath();
  c.fillStyle = grey(0.16);
  c.fill();
  fillShape(c, [[h * 14, -2], [h * 22, 5], [h * 14, 8]], TONE.skin, 1.2);
  disc(c, h * 8, -2, 1.9, TONE.line);
  stroke(c, [[h * 4, -7], [h * 12, -6]], 1.6);
  stroke(c, [[h * 8, 10], [h * 14, 10]], 1.3);
  c.restore();
}

function paintHat(c, rig, fs) {
  const [x] = rig.head;
  const y = rig.hatY;
  const tilt = -rig.f * 0.25 * fs.hatRaise;
  c.save();
  c.translate(x, y);
  c.rotate(tilt);
  const pts = [[-40, 0], [40, 0], [3, -23]];
  fillShape(c, pts, TONE.hat, 1.7);
  for (let i = 1; i < 8; i++) stroke(c, [[3, -23], [-40 + i * 10, 0]], 0.9, 0.35, 0.8);
  stroke(c, [[-40, 0], [40, 0]], 2.4, 0.28);
  c.restore();
}

function paintFisher(c, sc) {
  const fs = sc.fisher;
  const rig = puppetRig(fs);
  c.save();
  c.translate(fs.x, STAGE.deck);
  c.scale(FIGURE_SCALE, FIGURE_SCALE);
  c.translate(-fs.x, -STAGE.deck);
  const f = rig.f;
  const shade = (v, far) => (far ? v * 0.8 : v);
  const legs = [0, 1].map((i) => ({ hip: rig.hip, knee: rig.knees[i], foot: rig.feet[i] }));
  const drawLeg = (L, far) => {
    limb(c, L.hip, L.knee, 10.5, 8.5, shade(TONE.trousers, far));
    const calf = [lerp(L.knee[0], L.foot[0], 0.45), lerp(L.knee[1], L.foot[1], 0.45)];
    limb(c, calf, [L.foot[0], L.foot[1] - 5], 5.5, 4.5, shade(TONE.skin, far));
    limb(c, L.knee, calf, 8.5, 7.5, shade(TONE.trousers, far));
    fillShape(c, [[L.foot[0] - f * 5, L.foot[1] - 6], [L.foot[0] + f * 17, L.foot[1] - 3], [L.foot[0] + f * 17, L.foot[1]], [L.foot[0] - f * 6, L.foot[1]]], TONE.sandal, 1.2);
  };
  const drawArm = (i, far) => {
    const hand = rig.hands[i];
    const elbow = rig.elbows[i];
    limb(c, rig.shoulder, elbow, 8.5, 7, shade(TONE.jacket + 0.04, far));
    limb(c, elbow, hand, 6, 5, shade(TONE.skin, far));
    disc(c, hand[0], hand[1], 6, shade(TONE.skin, far), 1.3);
  };
  // far side first
  drawLeg(legs[0], true);
  drawArm(0, true);
  // jacket and sash
  const hem = [rig.hip[0] - rig.up[0] * 16, rig.hip[1] - rig.up[1] * 16];
  limb(c, hem, rig.neck, 21, 17, TONE.jacket, 1.8);
  // a narrow sash across the waist
  const waist = [rig.hip[0] + rig.up[0] * 10, rig.hip[1] + rig.up[1] * 10];
  const across = [-rig.up[1], rig.up[0]];
  limb(c, [waist[0] - across[0] * 17, waist[1] - across[1] * 17], [waist[0] + across[0] * 17, waist[1] + across[1] * 17], 4.5, 4.5, TONE.sash, 1.2);
  fillShape(c, [[rig.neck[0] - 7, rig.neck[1] - 2], [rig.neck[0] + 7, rig.neck[1] - 2], [rig.neck[0] + f * 3, rig.neck[1] + 16]], TONE.sash, 1);
  drawLeg(legs[1], false);
  // the rod: a cane that bends under load, thick at the butt
  const split = quadAt(rig.butt, rig.mid, rig.tip, 0.5);
  const q1 = quadAt(rig.butt, rig.mid, rig.tip, 0.25);
  c.beginPath();
  c.moveTo(rig.butt[0], rig.butt[1]);
  c.quadraticCurveTo(lerp(rig.butt[0], rig.mid[0], 0.5), lerp(rig.butt[1], rig.mid[1], 0.5), split[0], split[1]);
  c.lineWidth = 4.2;
  c.lineCap = 'round';
  c.strokeStyle = grey(TONE.rod);
  c.stroke();
  c.beginPath();
  c.moveTo(split[0], split[1]);
  c.quadraticCurveTo(lerp(rig.mid[0], rig.tip[0], 0.5), lerp(rig.mid[1], rig.tip[1], 0.5), rig.tip[0], rig.tip[1]);
  c.lineWidth = 2.2;
  c.stroke();
  disc(c, q1[0], q1[1], 2.8, TONE.line);
  drawArm(1, false);
  paintHead(c, rig, fs);
  paintHat(c, rig, fs);
  c.restore();
}

function paintLineAndCatch(c, sc, rig) {
  if (sc.float.visible) {
    const fl = sc.float;
    const sag = 26 * (1 - clamp(sc.fisher.bend, 0, 1));
    c.beginPath();
    c.moveTo(rig.tip[0], rig.tip[1]);
    c.quadraticCurveTo((rig.tip[0] + fl.x) / 2, (rig.tip[1] + fl.y) / 2 + sag, fl.x, fl.y);
    c.lineWidth = 1.1;
    c.strokeStyle = grey(0.12, 0.9);
    c.stroke();
    if (fl.alpha > 0.02) {
      c.save();
      c.globalAlpha = fl.alpha;
      c.beginPath();
      c.ellipse(fl.x, fl.y + 6, 16, 3.5, 0, 0, TAU);
      c.lineWidth = 1.2;
      c.strokeStyle = grey(0.95);
      c.stroke();
      limb(c, [fl.x, fl.y - 9], [fl.x, fl.y - 2], 3.5, 4.5, 0.95, 1.1);
      limb(c, [fl.x, fl.y - 2], [fl.x, fl.y + 5], 4.5, 3.2, 0.18, 1.1);
      c.restore();
    }
  }
  if (sc.fish.phase === 'hooked') return;
  const p = fishAt(rig, sc);
  stroke(c, [rig.tip, [p[0], p[1] - 10]], 1.1, 0.12, 0.9);
  c.save();
  c.translate(p[0], p[1]);
  c.rotate(Math.PI / 2 + 0.35 * sc.fish.wiggle + sc.fish.swing);
  c.beginPath();
  c.ellipse(0, 0, 13, 5.5, 0, 0, TAU);
  c.fillStyle = grey(TONE.fish);
  c.fill();
  c.lineWidth = 1.3;
  c.strokeStyle = grey(TONE.line);
  c.stroke();
  fillShape(c, [[11, 0], [21, -6], [21, 6]], TONE.fish, 1.2);
  disc(c, -7, -1.5, 1.4, TONE.line);
  c.restore();
}

// ---- The locked wide shot. ----

function paintSkyAndShore(c, tm) {
  const sky = c.createLinearGradient(0, 0, 0, STAGE.horizon);
  sky.addColorStop(0, grey(TONE.skyTop));
  sky.addColorStop(1, grey(TONE.sky));
  c.fillStyle = sky;
  c.fillRect(-60, -60, REF.w + 120, STAGE.horizon + 60);
  const clouds = [[240 + tm * 3, 112, 1], [690 + tm * 2, 70, 0.8]];
  for (const [cx, cy, s] of clouds) {
    const puffs = [[-60, 8, 26], [-28, -6, 32], [10, -14, 36], [48, -2, 30], [78, 10, 22], [0, 12, 30]];
    for (const [dx, dy, r] of puffs) disc(c, cx + dx * s, cy + dy * s, r * s + 1.6, TONE.line);
    for (const [dx, dy, r] of puffs) disc(c, cx + dx * s, cy + dy * s, r * s, TONE.cloud);
  }
  fillShape(c, [[690, STAGE.horizon], [760, 272], [960 + 60, 262], [960 + 60, STAGE.horizon]], TONE.headland, 1.5);
  const lx = 872;
  fillShape(c, [[lx - 10, 268], [lx + 10, 268], [lx + 6, 198], [lx - 6, 198]], TONE.tower, 1.3);
  for (const by of [222, 246]) fillShape(c, [[lx - 9, by + 9], [lx + 9, by + 9], [lx + 8.5, by], [lx - 8.5, by]], 0.25, 0.8);
  fillShape(c, [[lx - 9, 198], [lx + 9, 198], [lx + 9, 194], [lx - 9, 194]], 0.3, 0.8);
  fillShape(c, [[lx - 5, 194], [lx + 5, 194], [lx + 5, 186], [lx - 5, 186]], 0.85, 0.8);
  fillShape(c, [[lx - 7, 186], [lx + 7, 186], [lx, 177]], 0.25, 0.8);
}

function paintSea(c, tm) {
  const sea = c.createLinearGradient(0, STAGE.horizon, 0, REF.h);
  sea.addColorStop(0, grey(TONE.seaFar));
  sea.addColorStop(1, grey(TONE.seaNear));
  c.fillStyle = sea;
  c.fillRect(-60, STAGE.horizon, REF.w + 120, REF.h - STAGE.horizon + 60);
  stroke(c, [[-60, STAGE.horizon], [REF.w + 60, STAGE.horizon]], 1.6);
  const rows = 22;
  for (let i = 1; i <= rows; i++) {
    const depth = (i / rows) ** 1.7;
    const y = STAGE.horizon + 4 + depth * (REF.h - STAGE.horizon);
    const len = 10 + 46 * depth;
    const gap = 60 + 90 * depth;
    const drift = tm * (6 + 14 * depth) * (i % 2 ? 1 : -1);
    for (let j = -1; j < REF.w / gap + 2; j++) {
      const x0 = ((j * gap + hash1d(i * 31 + j, 7) * gap * 0.7 + drift) % (REF.w + gap * 2) + REF.w + gap * 2) % (REF.w + gap * 2) - gap;
      const light = (i + j) % 3 === 0;
      stroke(c, [[x0, y], [x0 + len * 0.5, y - 1.5 * depth], [x0 + len, y]], 1 + 2.2 * depth, light ? TONE.rippleLight : TONE.rippleDark, light ? 0.9 : 0.75);
    }
  }
}

function kunOutline(top) {
  const cx = STAGE.kunCenterX;
  const rx = 196;
  const ry = 172;
  const cy = top + ry;
  const pts = [];
  for (let i = 0; i <= 40; i++) {
    const a = Math.PI + (i / 40) * Math.PI * 1.25;
    // a blunt brow and snout on the side that faces the pier
    const front = Math.max(0, Math.cos(a)) * (0.06 + 0.06 * Math.max(0, Math.sin(a + 0.6)));
    pts.push([cx + rx * (1 + front) * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return { pts, cx, cy, rx, ry };
}

function paintKun(c, sc) {
  const k = sc.kun;
  const shape = kunOutline(k.top);
  c.save();
  c.beginPath();
  c.rect(-80, -60, REF.w + 160, STAGE.waterline + 60);
  c.clip();
  fillShape(c, [...shape.pts, [shape.cx + shape.rx * 1.1, STAGE.waterline + 40], [-120, STAGE.waterline + 40]], TONE.kun, 2.2);
  // pale spots along the back, the way the old prints draw a whale shark
  for (let i = 0; i < 16; i++) {
    const a = Math.PI * (1.08 + 0.78 * hash1d(i, 811));
    const rr = 0.55 + 0.38 * hash1d(i, 813);
    const x = shape.cx + shape.rx * rr * Math.cos(a);
    const y = shape.cy + shape.ry * rr * Math.sin(a);
    disc(c, x, y, 4 + 5 * hash1d(i, 815), TONE.kunSpot, 1.1);
  }
  // mouth line and gill folds
  stroke(c, [[shape.cx + shape.rx * 1.02, shape.cy - 18], [shape.cx + shape.rx * 0.7, shape.cy + 4], [shape.cx + 40, shape.cy + 14]], 2.4);
  for (let i = 0; i < 3; i++) {
    const gx = shape.cx - 20 - i * 16;
    stroke(c, [[gx, shape.cy - 70], [gx - 8, shape.cy - 30], [gx - 6, shape.cy + 10]], 1.8);
  }
  // the eye: a heavy lid line when shut, a white almond with a pupil turned to the pier when open
  const ex = STAGE.kunCenterX + KUN_EYE.dx;
  const ey = k.top + KUN_EYE.dy;
  stroke(c, [[ex - 26, ey - 22], [ex, ey - 30], [ex + 24, ey - 24]], 3);
  if (k.eye > 0.04) {
    c.beginPath();
    c.ellipse(ex, ey, 19, 12 * k.eye, 0, 0, TAU);
    c.fillStyle = grey(TONE.eyeWhite);
    c.fill();
    c.lineWidth = 2.2;
    c.strokeStyle = grey(TONE.line);
    c.stroke();
    c.save();
    c.clip();
    disc(c, ex + 7, ey, 8.5, 0.05);
    disc(c, ex + 5, ey - 3, 2.2, 0.98);
    c.restore();
  } else {
    stroke(c, [[ex - 18, ey], [ex, ey + 4], [ex + 18, ey]], 2.6);
  }
  // water running off the head while it rises
  if (k.splash > 0) {
    for (let i = 0; i < 12; i++) {
      const x = shape.cx - 140 + 300 * hash1d(i, 821);
      const a = Math.acos(clamp((x - shape.cx) / shape.rx, -1, 1));
      const ys = shape.cy - shape.ry * Math.sin(a);
      const len = 30 + 70 * hash1d(i, 823);
      stroke(c, [[x, ys + 6], [x + 2, ys + 6 + len * k.splash]], 2.2, TONE.foam, 0.85 * k.splash);
    }
  }
  c.restore();
  // foam where the head breaks the surface
  const wl = STAGE.waterline;
  const half = shape.rx * Math.sqrt(clamp(1 - ((wl - shape.cy) / shape.ry) ** 2, 0, 1));
  const lap = [];
  for (let i = 0; i <= 24; i++) {
    const x = shape.cx - half * 1.08 + (i / 24) * half * 2.16;
    lap.push([x, wl + 1 + 2.5 * Math.sin(i * 1.9 + sc.tm * 6)]);
  }
  stroke(c, lap, 3, TONE.foam, 0.95);
  for (let i = 0; i < 14 && k.splash > 0.02; i++) {
    const x = shape.cx - half * 1.05 + (i / 13) * half * 2.1 + (hash1d(i, 833) - 0.5) * 16;
    if (x < -40) continue;
    const r = (2 + 4 * hash1d(i, 831)) * k.splash;
    disc(c, x, wl - 3 - 14 * hash1d(i, 835) - 3 * Math.sin(sc.tm * 7 + i), r, TONE.foam, 1);
  }
  if (k.splash > 0) {
    for (let i = 0; i < 18; i++) {
      const life = (sc.tm * 1.7 + hash1d(i, 841)) % 1;
      const x = shape.cx - half + 2 * half * hash1d(i, 843) + (hash1d(i, 845) - 0.5) * 60 * life;
      const y = wl - 150 * k.splash * (4 * life * (1 - life)) * (0.5 + hash1d(i, 847));
      disc(c, x, y, 1.6 + 1.6 * hash1d(i, 849), TONE.foam, 0.8);
    }
  }
}

function paintGull(c, sc) {
  const k = sc.kun;
  if (k.gullAway >= 1) return;
  const base = [STAGE.kunCenterX + 4, kunOutline(k.top).cy - 172 - 8];
  const u = k.gullAway;
  const x = base[0] - 240 * u;
  const y = base[1] - 380 * u;
  const flap = u > 0 ? Math.sin(sc.tm * 18) * 0.8 : 0;
  c.beginPath();
  c.ellipse(x, y, 11, 6, 0, 0, TAU);
  c.fillStyle = grey(TONE.gull);
  c.fill();
  c.lineWidth = 1.3;
  c.strokeStyle = grey(TONE.line);
  c.stroke();
  disc(c, x + 10, y - 5, 4.5, TONE.gull, 1.2);
  fillShape(c, [[x + 14, y - 5], [x + 20, y - 3], [x + 14, y - 2]], 0.35, 1);
  const wing = u > 0 ? [[x - 2, y - 2], [x - 16, y - 18 - 10 * flap], [x - 26, y - 8 - 14 * flap], [x - 6, y + 1]] : [[x - 2, y - 3], [x - 16, y - 2], [x - 6, y + 2]];
  fillShape(c, wing, 0.62, 1.2);
}

function paintPier(c) {
  const x0 = STAGE.pierEnd;
  const top = STAGE.deck;
  for (const px of [442, 562, 692, 822, 942]) {
    fillShape(c, [[px - 8, top + 20], [px + 8, top + 20], [px + 8, 612], [px - 8, 612]], TONE.piling, 1.5);
    for (let i = 0; i < 4; i++) stroke(c, [[px - 10 + i * 2, 618 + i * 9], [px + 10 - i * 3, 618 + i * 9]], 3 - i * 0.5, 0.25, 0.6);
  }
  fillShape(c, [[x0, top + 1], [REF.w + 60, top + 1], [REF.w + 60, top + 26], [x0, top + 26]], TONE.pierSide, 1.6);
  for (let x = x0 + 30; x < REF.w + 40; x += 30) stroke(c, [[x, top + 3], [x, top + 25]], 1.2, 0.12, 0.8);
  fillShape(c, [[x0 - 4, top - 6], [REF.w + 60, top - 6], [REF.w + 60, top + 1], [x0 - 4, top + 1]], TONE.deckTop, 1.5);
  // a fish basket and a bollard
  fillShape(c, [[606, top - 6], [646, top - 6], [652, top - 40], [600, top - 40]], TONE.basket, 1.5);
  for (let y = top - 34; y < top - 6; y += 7) stroke(c, [[602, y], [650, y]], 1, 0.35, 0.7);
  fillShape(c, [[594, top - 40], [658, top - 40], [656, top - 46], [596, top - 46]], 0.5, 1.3);
  fillShape(c, [[744, top - 6], [762, top - 6], [762, top - 28], [744, top - 28]], 0.3, 1.4);
  fillShape(c, [[740, top - 28], [766, top - 28], [766, top - 33], [740, top - 33]], 0.3, 1.3);
}

function paintIris(c, iris) {
  if (iris.r >= STAGE.irisFullR - 0.5) return;
  c.beginPath();
  c.rect(-100, -100, REF.w + 200, REF.h + 200);
  c.moveTo(iris.cx + Math.max(0, iris.r), iris.cy);
  c.arc(iris.cx, iris.cy, Math.max(0, iris.r), 0, TAU, true);
  c.fillStyle = grey(0);
  c.fill('evenodd');
}

function paintScene(c, sc) {
  paintSkyAndShore(c, sc.tm);
  paintSea(c, sc.tm);
  paintKun(c, sc);
  paintGull(c, sc);
  paintPier(c);
  const rig = fisherRig(sc.fisher);
  paintLineAndCatch(c, sc, rig);
  paintFisher(c, sc);
  paintIris(c, sc.iris);
}

// ---- Intertitles. ----

function steppedRect(x0, y0, x1, y1, s) {
  return [
    [x0 + s, y0], [x1 - s, y0], [x1 - s, y0 + s], [x1, y0 + s],
    [x1, y1 - s], [x1 - s, y1 - s], [x1 - s, y1], [x0 + s, y1],
    [x0 + s, y1 - s], [x0, y1 - s], [x0, y0 + s], [x0 + s, y0 + s],
  ];
}

function waveCrest(c, cx, cy, flip) {
  const s = flip ? -1 : 1;
  for (const dx of [-16, 0, 16]) {
    c.beginPath();
    c.arc(cx + dx, cy, 6, Math.PI, Math.PI * 2.1, false);
    c.lineWidth = 1.6;
    c.strokeStyle = grey(TONE.cardRule);
    c.stroke();
    disc(c, cx + dx + 2, cy + s * 1, 1.6, TONE.cardRule);
  }
  stroke(c, [[cx - 120, cy + 4 * s], [cx - 30, cy + 4 * s]], 1.2, TONE.cardRule);
  stroke(c, [[cx + 30, cy + 4 * s], [cx + 120, cy + 4 * s]], 1.2, TONE.cardRule);
  disc(c, cx - 124, cy + 4 * s, 2.2, TONE.cardRule);
  disc(c, cx + 124, cy + 4 * s, 2.2, TONE.cardRule);
}

function cornerFan(c, x, y, sx, sy) {
  for (let i = 0; i <= 4; i++) {
    const a = (i / 4) * (Math.PI / 2);
    stroke(c, [[x, y], [x + sx * 22 * Math.cos(a), y + sy * 22 * Math.sin(a)]], 1, TONE.cardRule);
  }
  c.beginPath();
  c.arc(x, y, 22, sx > 0 ? (sy > 0 ? 0 : -Math.PI / 2) : (sy > 0 ? Math.PI / 2 : Math.PI), sx > 0 ? (sy > 0 ? Math.PI / 2 : 0) : (sy > 0 ? Math.PI : Math.PI * 1.5));
  c.lineWidth = 1.2;
  c.strokeStyle = grey(TONE.cardRule);
  c.stroke();
}

function paintBorder(c, kind) {
  const W = REF.w;
  const H = REF.h;
  if (kind === 'shout') {
    c.lineWidth = 10;
    c.strokeStyle = grey(TONE.cardRule);
    c.strokeRect(44, 40, W - 88, H - 80);
    return;
  }
  pathOf(c, steppedRect(40, 36, W - 40, H - 36, 18));
  c.lineWidth = 3.2;
  c.strokeStyle = grey(TONE.cardRule);
  c.stroke();
  pathOf(c, steppedRect(54, 50, W - 54, H - 50, 9));
  c.lineWidth = 1.2;
  c.stroke();
  cornerFan(c, 54 + 9, 50 + 9, 1, 1);
  cornerFan(c, W - 54 - 9, 50 + 9, -1, 1);
  cornerFan(c, 54 + 9, H - 50 - 9, 1, -1);
  cornerFan(c, W - 54 - 9, H - 50 - 9, -1, -1);
  waveCrest(c, W / 2, 76, false);
  waveCrest(c, W / 2, H - 78, true);
}

/** An exclamation mark as a shape (the sans subset has no glyph for it), sized to `px`. */
function paintBang(c, x, baseline, px) {
  const w = px * 0.16;
  fillShape(c, [[x, baseline - px * 0.8], [x + w, baseline - px * 0.8], [x + w * 0.66, baseline - px * 0.25], [x + w * 0.34, baseline - px * 0.25]], TONE.cardInk, 0);
  disc(c, x + w / 2, baseline - px * 0.08, px * 0.075, TONE.cardInk);
  return w;
}

/** Hand-set lettering: every glyph sits a little off the line and a little turned, the same on every frame. */
function paintLettering(c, line, seed) {
  c.font = fontOf(line.weight, line.px, line.face);
  c.textBaseline = 'alphabetic';
  c.textAlign = 'left';
  const glyphs = [...line.text];
  const widths = glyphs.map((g) => c.measureText(g).width);
  const bangW = line.bang ? line.px * 0.16 + line.track : 0;
  const total = widths.reduce((a, b) => a + b, 0) + line.track * (glyphs.length - 1) + bangW;
  let x = (REF.w - total) / 2;
  c.fillStyle = grey(TONE.cardInk);
  glyphs.forEach((g, i) => {
    const rot = (hash1d(i, seed) - 0.5) * 0.06;
    const dy = (hash1d(i, seed + 1) - 0.5) * line.px * 0.03;
    c.save();
    c.translate(x + widths[i] / 2, line.y + dy);
    c.rotate(rot);
    c.fillText(g, -widths[i] / 2, 0);
    c.restore();
    x += widths[i] + line.track;
  });
  if (line.bang) paintBang(c, x, line.y, line.px);
  if (line.rules) {
    const y = line.y - line.px * 0.36;
    const hw = total / 2;
    stroke(c, [[REF.w / 2 - hw - 110, y], [REF.w / 2 - hw - 22, y]], 1.3, TONE.cardRule);
    stroke(c, [[REF.w / 2 + hw + 22, y], [REF.w / 2 + hw + 110, y]], 1.3, TONE.cardRule);
  }
}

function paintCard(c, cs) {
  const bg = c.createRadialGradient(REF.w / 2, REF.h * 0.45, 40, REF.w / 2, REF.h / 2, REF.w * 0.62);
  bg.addColorStop(0, grey(TONE.card + 0.05));
  bg.addColorStop(1, grey(TONE.card));
  c.fillStyle = bg;
  c.fillRect(-60, -60, REF.w + 120, REF.h + 120);
  c.save();
  c.translate(REF.w / 2 + cs.shake.dx, REF.h / 2 + cs.shake.dy);
  c.rotate(cs.shake.rot);
  c.translate(-REF.w / 2, -REF.h / 2);
  if (cs.border !== 'shout') paintBorder(c, cs.border);
  cs.lines.forEach((line, i) => paintLettering(c, line, 900 + i * 17));
  c.restore();
  if (cs.border === 'shout') paintBorder(c, 'shout');
}

function paintPicture(c, st) {
  if (st.card) paintCard(c, st.card);
  else paintScene(c, st.scene);
}

// ---- Pixel passes. ----

/** Five soft wash steps: flat bands with short ramps between them. */
export function washStep(v) {
  const x = clamp(v, 0, 1) * (WASH_STEPS - 1);
  const i = Math.floor(x);
  return Math.min(1, (i + smoothstep(0.38, 0.62, x - i)) / (WASH_STEPS - 1));
}

/** Ink coverage (0..1) of the hatch sets at a point in reference px; `pxSize` is one pixel in reference px. */
export function hatchCover(v, x, y, pitch, boil, pxSize = 1) {
  if (v >= HATCH_LIGHT) return 0;
  const a = boil * 1.618;
  const b = boil * 2.414;
  const wob = 0.26 * Math.sin(x * 0.021 + y * 0.013 + a) + 0.17 * Math.sin(x * 0.009 - y * 0.027 + b);
  const aa = (0.75 * pxSize) / pitch;
  const u1 = (x + y) / pitch + wob + a;
  const d1 = Math.abs(u1 - Math.floor(u1) - 0.5);
  const hw1 = 0.4 * (HATCH_LIGHT - v) / HATCH_LIGHT + 0.07;
  let cover = (1 - smoothstep(hw1 - aa, hw1 + aa, d1)) * smoothstep(0, 0.07, HATCH_LIGHT - v);
  if (v < HATCH_CROSS) {
    const u2 = (x - y) / pitch + 0.8 * wob + b;
    const d2 = Math.abs(u2 - Math.floor(u2) - 0.5);
    const hw2 = 0.34 * (HATCH_CROSS - v) / HATCH_CROSS + 0.04;
    const c2 = (1 - smoothstep(hw2 - aa, hw2 + aa, d2)) * smoothstep(0, 0.06, HATCH_CROSS - v);
    cover = 1 - (1 - cover) * (1 - c2);
  }
  return cover;
}

function boxBlur(src, dst, tmp, w, h, r) {
  if (r < 1) {
    dst.set(src);
    return;
  }
  const n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += src[row + clamp(k, 0, w - 1)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / n;
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += tmp[clamp(k, 0, h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = acc / n;
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
}

function buffersFor(cache, w, h) {
  const key = `${w}x${h}`;
  if (cache.bufKey === key) return cache.buf;
  const n = w * h;
  const mk = () => new Float32Array(n);
  const mask = mk();
  // rounded aperture with a soft dark rim, then a vignette towards the corners
  const rr = Math.max(2, h * 0.022);
  const rim = Math.max(1, h * 0.012);
  const hw = w / 2;
  const hh = h / 2;
  const diag = Math.hypot(hw, hh);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const qx = Math.abs(x + 0.5 - hw) - (hw - rr);
      const qy = Math.abs(y + 0.5 - hh) - (hh - rr);
      const sd = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rr;
      const edge = smoothstep(0, rim, -sd);
      const vig = 1 - 0.4 * smoothstep(0.42, 1.02, Math.hypot(x + 0.5 - hw, y + 0.5 - hh) / diag);
      mask[y * w + x] = edge * vig;
    }
  }
  cache.bufKey = key;
  cache.buf = { lum: mk(), a: mk(), b: mk(), tmp: mk(), val: mk(), hal: mk(), mask };
  return cache.buf;
}

/** Re-ink a tonal painting: soft wash steps, dark-side contours, boiling hatch. Writes into `out`. */
function reink(lum, out, buf, w, h, st) {
  const k = h / REF.h;
  boxBlur(lum, buf.a, buf.tmp, w, h, Math.max(1, Math.round(k)));
  boxBlur(buf.a, buf.b, buf.tmp, w, h, Math.max(1, Math.round(2.5 * k)));
  boxBlur(buf.b, buf.b, buf.tmp, w, h, Math.max(1, Math.round(2.5 * k)));
  const e0 = 0.012 + 0.004 * Math.sin(st.boil * 1.7);
  const e1 = e0 + 0.05;
  for (let y = 0, j = 0; y < h; y++) {
    for (let x = 0; x < w; x++, j++) {
      const wash = washStep(buf.a[j]);
      const hatch = hatchCover(wash, x / k, y / k, st.params.hatchPitch, st.boil, 1 / k);
      // contour on the dark side of every edge: the wide blur is brighter than the narrow one there
      const edge = smoothstep(e0, e1, buf.b[j] - buf.a[j]);
      // darks keep a lighter wash under them so the hatch lines, not a flat fill, carry the darkness
      const base = Math.max(wash, 0.36 + 0.4 * wash);
      out[j] = base * (1 - 0.9 * hatch) * (1 - 0.92 * edge);
    }
  }
}

/** Integer hash for grain, in [0, 1). */
function grainHash(x, y, s) {
  let h = Math.imul(x, 0x1b873593) ^ Math.imul(y, 0x5bd1e995) ^ s;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/** The print: picture values (0..1) in, display RGBA out. Returns the mean print value (for the screen spill). */
function printGate(val, out, buf, w, h, st) {
  const p = st.print;
  const k = h / REF.h;
  // halation: highlights bleed a little into their neighbours
  for (let j = 0; j < val.length; j++) buf.hal[j] = Math.max(0, val[j] - 0.8) * 4;
  const hr = Math.max(1, Math.round(5 * k));
  boxBlur(buf.hal, buf.hal, buf.tmp, w, h, hr);
  boxBlur(buf.hal, buf.hal, buf.tmp, w, h, hr);
  // uneven density: a coarse drifting field
  const cell = Math.max(8, Math.round(48 * k));
  const gx = Math.ceil(w / cell) + 2;
  const gy = Math.ceil(h / cell) + 2;
  const dens = new Float32Array(gx * gy);
  const dAmp = 0.03 + 0.06 * st.mood.wear;
  for (let y = 0; y < gy; y++) for (let x = 0; x < gx; x++) dens[y * gx + x] = (valueNoise2d(x * 0.33, y * 0.33 + p.densPhase, 77) - 0.5) * 2 * dAmp;
  const d = buf.val;
  const seed = p.grainSeed | 0;
  const gAmp = p.grain;
  for (let y = 0, j = 0; y < h; y++) {
    const fy = y / cell;
    const iy = Math.floor(fy);
    const ty = fy - iy;
    for (let x = 0; x < w; x++, j++) {
      const fx = x / cell;
      const ix = Math.floor(fx);
      const tx = fx - ix;
      const r0 = dens[iy * gx + ix] * (1 - tx) + dens[iy * gx + ix + 1] * tx;
      const r1 = dens[(iy + 1) * gx + ix] * (1 - tx) + dens[(iy + 1) * gx + ix + 1] * tx;
      let v = val[j] * p.flicker * (1 + r0 * (1 - ty) + r1 * ty) + 0.12 * buf.hal[j];
      v = clamp(v, 0, 1);
      v += 0.32 * (v * v * (3 - 2 * v) - v);
      let q = (0.055 + 0.875 * v) * buf.mask[j];
      const g = (grainHash(x, y, seed) + grainHash(x >> 1, y >> 1, seed ^ 0x5f3759df)) * 0.5 - 0.5;
      q += g * 2 * gAmp * (0.35 + 2.6 * q * (1 - q)) * buf.mask[j];
      d[j] = q;
    }
  }
  stampDefects(d, buf.mask, w, h, st);
  // sepia: a warm ramp mixed in by the mood, burn browns the edges when the print is worn
  const warm = clamp(st.mood.sepia * 2, 0, 1);
  const burnDepth = p.burn * 44 * k;
  let sum = 0;
  for (let y = 0, j = 0; y < h; y++) {
    const creepL = burnDepth * (0.4 + 0.6 * valueNoise2d(y / (70 * k), st.t * 1.3, 91));
    const creepR = burnDepth * (0.4 + 0.6 * valueNoise2d(y / (70 * k), st.t * 1.3 + 9, 93));
    for (let x = 0; x < w; x++, j++) {
      const q = clamp(d[j], 0, 1);
      let r = lerp(q, q ** 0.88, warm);
      let g = lerp(q, q ** 0.98, warm);
      let b = lerp(q, q ** 1.25, warm);
      if (burnDepth > 0) {
        const bl = creepL > 0.5 ? 1 - smoothstep(creepL * 0.3, creepL, x) : 0;
        const br = creepR > 0.5 ? 1 - smoothstep(creepR * 0.3, creepR, w - 1 - x) : 0;
        const burn = Math.max(bl, br) * 0.8;
        r = lerp(r, q * 0.9 + 0.1, burn);
        g = lerp(g, q * 0.62 + 0.04, burn);
        b = lerp(b, q * 0.34, burn);
      }
      const o = j * 4;
      out[o] = r * 255;
      out[o + 1] = g * 255;
      out[o + 2] = b * 255;
      out[o + 3] = 255;
      sum += q;
    }
  }
  return sum / Math.max(1, w * h);
}

function stampDot(d, mask, w, h, cx, cy, rx, ry, fn) {
  for (let y = Math.max(0, Math.floor(cy - ry)); y <= Math.min(h - 1, Math.ceil(cy + ry)); y++) {
    for (let x = Math.max(0, Math.floor(cx - rx)); x <= Math.min(w - 1, Math.ceil(cx + rx)); x++) {
      const q = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
      if (q > 1) continue;
      const j = y * w + x;
      d[j] = fn(d[j], (1 - q) * mask[j]);
    }
  }
}

function stampDefects(d, mask, w, h, st) {
  const p = st.print;
  const k = h / REF.h;
  // scratches: white where the emulsion is scraped, dark where dirt sat on the negative; broken along their length
  for (const sc of p.scratches) {
    const cx = sc.x * w;
    const half = Math.max(0.5, (sc.w * k) / 2);
    const seg = Math.max(4, 26 * k);
    for (let y = Math.round(sc.y0 * h); y < Math.round(sc.y1 * h); y++) {
      if (hash2d(Math.floor(y / seg), sc.seed, 431) < 0.22) continue;
      for (let x = Math.floor(cx - half - 1); x <= Math.ceil(cx + half + 1); x++) {
        if (x < 0 || x >= w) continue;
        const a = sc.alpha * (1 - smoothstep(half - 0.5, half + 1, Math.abs(x - cx))) * mask[y * w + x];
        const j = y * w + x;
        d[j] = sc.bright ? lerp(d[j], 0.97, a * 2) : d[j] * (1 - a * 1.6);
      }
    }
  }
  for (const s of p.dust) {
    const r = Math.max(0.6, s.r * k);
    stampDot(d, mask, w, h, s.x * w, s.y * h, r, r * 0.8, (v, a) => (s.dark ? v * (1 - 0.85 * a) : lerp(v, 0.96, 0.85 * a)));
  }
  if (p.hair) {
    const hr = Math.max(0.6, 1.1 * k);
    for (let i = 0; i <= 90; i++) {
      const s = i / 90;
      const wig = p.hair.wiggle;
      const along = s * 70 * k;
      const across = 16 * k * Math.sin(s * 6.5 + wig * 0.7) + 9 * k * Math.sin(s * 13 + wig * 0.3);
      const [x, y] = p.hair.edge === 'left'
        ? [along * 0.9 + across * 0.3, p.hair.y * h + across + s * 20 * k]
        : [p.hair.y * w + across + s * 24 * k, h - 1 - along];
      stampDot(d, mask, w, h, x, y, hr, hr, (v, a) => v * (1 - 0.9 * a));
    }
  }
  if (p.blotch) {
    const b = p.blotch;
    const r = b.r * h;
    const cx = b.x * w;
    const cy = b.y * h;
    // a ragged stain: several overlapping lobes of uneven size
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * TAU + hash1d(i, 871) * 1.2;
      const lr = r * (0.35 + 0.45 * hash1d(i, 873));
      stampDot(d, mask, w, h, cx + Math.cos(a) * r * 0.45, cy + Math.sin(a) * r * 0.35, lr, lr * 0.85, (v, q) => (b.dark ? v * (1 - 0.55 * q) : lerp(v, 0.95, 0.6 * q)));
    }
  }
}

function lumaOf(rgba, x0, y0, w, h, stride, out) {
  for (let y = 0, j = 0; y < h; y++) {
    for (let x = 0; x < w; x++, j++) {
      const i = ((y0 + y) * stride + x0 + x) * 4;
      out[j] = (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
    }
  }
}

/** Develop the gate: optional re-inking, then the print. Returns the mean print value. */
function developGate(lumSrc, out, buf, w, h, st, ink) {
  if (ink) reink(lumSrc, buf.lum, buf, w, h, st);
  else buf.lum.set(lumSrc);
  return printGate(buf.lum, out, buf, w, h, st);
}

// ---- The theatre. ----

const rgbCss = (rgb, s) => `rgb(${Math.round(clamp(rgb[0] * s, 0, 255))},${Math.round(clamp(rgb[1] * s, 0, 255))},${Math.round(clamp(rgb[2] * s, 0, 255))})`;

/** Velvet fold brightness at u across a drape of `folds` folds. */
function velvetFold(u, folds) {
  const fold = 0.5 + 0.5 * Math.cos(u * folds * TAU);
  return 0.22 + 0.78 * fold ** 1.8;
}

function drape(c, x0, x1, H, innerRight, rgb, spill) {
  const w = x1 - x0;
  if (w < 0.5) return;
  const folds = 7;
  const grad = c.createLinearGradient(x0, 0, x1, 0);
  for (let i = 0; i <= 56; i++) {
    const u = i / 56;
    const toInner = innerRight ? 1 - u : u;
    const lit = velvetFold(u, folds) * (0.45 + 1.2 * spill * Math.exp(-(toInner * w) / (H * 0.1)));
    grad.addColorStop(u, rgbCss(rgb, lit));
  }
  c.fillStyle = grad;
  c.fillRect(x0, 0, w, H);
  const vg = c.createLinearGradient(0, 0, 0, H);
  vg.addColorStop(0, 'rgba(0,0,0,0.62)');
  vg.addColorStop(0.45, 'rgba(0,0,0,0)');
  vg.addColorStop(0.78, 'rgba(255,176,96,0)');
  vg.addColorStop(1, 'rgba(255,180,104,0.3)');
  c.fillStyle = vg;
  c.fillRect(x0, 0, w, H);
  // the hem throws a narrow shadow on the inner edge
  const ex = innerRight ? x1 : x0;
  const sg = c.createLinearGradient(ex, 0, ex + (innerRight ? -14 : 14), 0);
  sg.addColorStop(0, 'rgba(0,0,0,0.55)');
  sg.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = sg;
  c.fillRect(innerRight ? x1 - 14 : x0, 0, 14, H);
}

function paintTheatre(c, W, H, g, open, spill, rgb) {
  const cover = (1 - open) * (g.w / 2 + 2);
  drape(c, 0, g.x + cover, H, true, rgb, spill);
  drape(c, g.x + g.w - cover, W, H, false, rgb, spill);
}

/** Per-pixel drapes for the post filter (open, lit by the gate). */
function velvetPixel(x, y, g, W, H, rgb, spill) {
  const left = x < g.x;
  const stripW = left ? g.x : W - g.x - g.w;
  const toInner = left ? g.x - x : x - (g.x + g.w);
  const u = left ? x / Math.max(1, stripW) : toInner / Math.max(1, stripW);
  const foot = smoothstep(0.7, 1, y / H) * 0.3;
  const top = 1 - 0.6 * (1 - smoothstep(0, 0.45, y / H));
  const lit = velvetFold(u, 7) * (0.45 + 1.2 * spill * Math.exp(-toInner / (H * 0.1))) * top;
  return [rgb[0] * lit + 255 * foot * 0.4, rgb[1] * lit + 176 * foot * 0.4, rgb[2] * lit + 96 * foot * 0.4];
}

// ---- Card object. ----

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const velvet = parseHexColor(params.curtainVelvet, [90, 23, 28]);
  let lastState = null;
  const cache = { bufKey: '', buf: null };

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const g = gateBox(W, H);
    const k = g.h / REF.h;
    ctx2d.save();
    ctx2d.fillStyle = '#000';
    ctx2d.fillRect(0, 0, W, H);
    // 1. the picture on the film, carried by the gate weave; a perforation slip shows the frame line
    ctx2d.save();
    ctx2d.beginPath();
    ctx2d.rect(g.x, 0, g.w, g.h);
    ctx2d.clip();
    ctx2d.translate(g.x + st.print.weave.x * k, st.print.weave.y * k);
    ctx2d.scale(g.w / REF.w, k);
    const slip = st.print.slip * REF.h;
    if (slip > 0) {
      const bar = REF.h * 0.04;
      ctx2d.save();
      ctx2d.translate(0, slip - REF.h - bar);
      paintPicture(ctx2d, st);
      ctx2d.restore();
      ctx2d.translate(0, slip);
      paintPicture(ctx2d, st);
      ctx2d.fillStyle = '#000';
      ctx2d.fillRect(-60, -bar, REF.w + 120, bar);
    } else {
      paintPicture(ctx2d, st);
    }
    ctx2d.restore();
    // 2-3. re-ink and print (a recording context in tests has no pixels to read)
    let spill = 0.35;
    if (typeof ctx2d.getImageData === 'function') {
      const img = ctx2d.getImageData(g.x, 0, g.w, g.h);
      const buf = buffersFor(cache, g.w, g.h);
      const src = new Float32Array(g.w * g.h);
      lumaOf(img.data, 0, 0, g.w, g.h, g.w, src);
      spill = developGate(src, img.data, buf, g.w, g.h, st, st.shot.kind === 'scene');
      ctx2d.putImageData(img, g.x, 0);
    }
    // 4. the theatre
    paintTheatre(ctx2d, W, H, g, st.curtain, spill, velvet);
    ctx2d.restore();
  }

  function process(rgba, size) {
    if (!lastState) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const g = gateBox(w, h);
    const buf = buffersFor(cache, g.w, g.h);
    const src = new Float32Array(g.w * g.h);
    lumaOf(rgba, g.x, 0, g.w, g.h, w, src);
    const gate = new Uint8ClampedArray(g.w * g.h * 4);
    const spill = developGate(src, gate, buf, g.w, g.h, lastState, true);
    const out = new Uint8ClampedArray(rgba.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (x >= g.x && x < g.x + g.w) {
          const o = (y * g.w + x - g.x) * 4;
          out[i] = gate[o];
          out[i + 1] = gate[o + 1];
          out[i + 2] = gate[o + 2];
        } else {
          const [r, gg, b] = velvetPixel(x, y, g, w, h, velvet, spill);
          out[i] = r;
          out[i + 1] = gg;
          out[i + 2] = b;
        }
        out[i + 3] = rgba[i + 3];
      }
    }
    return out;
  }

  return {
    apply(frame, dt = 0) {
      lastState = evaluate(ctx, params, frame, dt).styleState;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas,
      process,
    },
    dispose() {
      cache.bufKey = '';
      cache.buf = null;
    },
  };
}
