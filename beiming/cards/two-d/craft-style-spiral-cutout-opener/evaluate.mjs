// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 spy-titles 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/spy-titles/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/spiral-cutout-opener data evaluator: shot list, beat grid, cameras, puppet skeletons and paths for a
// 10 s cut-paper opening title ("北冥" — a harbour pilot chases a small golden Kun until it becomes a stroke of the title).
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInCubic, easeInOutCubic, easeOutCubic, lerp, quantizeFrame, TAU } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-spiral-cutout-opener';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const TOTAL_FRAMES = NATIVE_FPS * DURATION_SEC;
export const TEMPO_BPM = 120;
export const BEAT_FRAMES = (NATIVE_FPS * 60) / TEMPO_BPM; // 12 native frames per beat
export const SIXTEENTH_FRAMES = BEAT_FRAMES / 4; // 3
export const REF_W = 1280;
export const REF_H = 720;
export const DIAGONAL_RAD = Math.PI / 6; // every split, seam and flight runs along this 30° rise
export const INK_ROLES = Object.freeze(['ink', 'paper', 'hot', 'gold']);
// The only typeset text on screen (repo font subset); every other letter is cut as a paper shape.
export const SCREEN_TEXT = Object.freeze({ badge: '概念样片' });

export const PARAMS_SPEC = Object.freeze({
  holdFrames: { type: 'integer', unit: 'frames', range: [1, 4], default: 2, coupling: 'fps' },
  cutGapPx: { type: 'number', unit: 'px', range: [0, 5], default: 1.8, coupling: 'resolution' },
  scissorPx: { type: 'number', unit: 'px', range: [0, 4], default: 1.5, coupling: 'resolution' },
  spiralTurnsPerSec: { type: 'number', unit: 'none', range: [0.05, 1.2], default: 0.3, coupling: 'none' },
  inkColor: { type: 'color', unit: 'none', space: 'display', default: '#151b29', coupling: 'view-transform' },
  paperColor: { type: 'color', unit: 'none', space: 'display', default: '#ede4cf', coupling: 'view-transform' },
  hotColor: { type: 'color', unit: 'none', space: 'display', default: '#d8482c', coupling: 'view-transform' },
  goldColor: { type: 'color', unit: 'none', space: 'display', default: '#eab23b', coupling: 'view-transform' },
});

// Hard cuts sit on the beat grid; each location owns one dominant ground ink.
export const SHOTS = Object.freeze([
  Object.freeze({ id: 'whirl-open', from: 0, to: 48, ground: 'ink' }),
  Object.freeze({ id: 'harbour', from: 48, to: 120, ground: 'hot' }),
  Object.freeze({ id: 'whirlpool', from: 120, to: 138, ground: 'paper' }),
  Object.freeze({ id: 'kun-eye', from: 138, to: 150, ground: 'gold' }),
  Object.freeze({ id: 'moon-catch', from: 150, to: 174, ground: 'ink' }),
  Object.freeze({ id: 'title', from: 174, to: TOTAL_FRAMES, ground: 'paper' }),
]);

// Stop-time gag: on the stab everything (scroll, camera, puppets) holds, then resumes where it stopped.
export const STOP_TIME = Object.freeze({ from: 96, to: 108 });

// The outgoing picture is sliced into strips parallel to the diagonal that slide off alternately.
export const STRIP_CUTS = Object.freeze([
  Object.freeze({ at: 48, frames: 12, strips: 4, fromShot: 'whirl-open', fromFrame: 47 }),
  Object.freeze({ at: 174, frames: 16, strips: 6, fromShot: 'moon-catch', fromFrame: 173 }),
]);

// ---------- the credit line that *is* the harbour: letters stand in the sea like pilings ----------
const GLYPH_UNITS = Object.freeze({ T: 60, H: 60, E: 56, P: 61, I: 22, L: 50, O: 100 });
export const CREDIT = Object.freeze({
  text: 'THE PILOT',
  unitPx: 1.95,
  capTop: 300,
  tracking: 14,
  wordGap: 50,
  seaTop: 490,
});

function layoutCredit() {
  const u = CREDIT.unitPx;
  const items = [];
  let cursor = 0;
  const words = CREDIT.text.split(' ');
  words.forEach((word, wi) => {
    if (wi > 0) cursor += CREDIT.wordGap - CREDIT.tracking;
    for (const ch of word) {
      items.push({ ch, u0: cursor, u1: cursor + GLYPH_UNITS[ch] });
      cursor += GLYPH_UNITS[ch] + CREDIT.tracking;
    }
  });
  const totalUnits = cursor - CREDIT.tracking;
  const left = (REF_W - totalUnits * u) / 2;
  return items.map((it, i) => Object.freeze({
    index: i, ch: it.ch, x0: left + it.u0 * u, x1: left + it.u1 * u,
  }));
}
export const CREDIT_GLYPHS = Object.freeze(layoutCredit());
const G = (i) => CREDIT_GLYPHS[i];
const GLYPH_T = G(0), GLYPH_E = G(2), GLYPH_P = G(3), GLYPH_L = G(5), GLYPH_O = G(6);
export const RING = Object.freeze({
  cx: (GLYPH_O.x0 + GLYPH_O.x1) / 2,
  cy: CREDIT.capTop + 50 * CREDIT.unitPx,
  r: 50 * CREDIT.unitPx,
});
const RING_PUSH_ZOOM = 2.2;
const CIRCLE_START_R = RING.r * RING_PUSH_ZOOM;
const MONTAGE_R = Object.freeze({ whirlpool: [CIRCLE_START_R, 240], 'kun-eye': [240, 262], 'moon-catch': [262, 300] });

// ---------- title: geometric cut strokes of 北冥, landing on consecutive sixteenths ----------
export const TITLE_BOX = Object.freeze({
  size: 2.55, // px per glyph unit (a glyph is 100 units square)
  glyphs: Object.freeze([
    Object.freeze({ x: 371, y: 192, tilt: -0.026 }),
    Object.freeze({ x: 654, y: 214, tilt: 0.018 }),
  ]),
});
export const TITLE_PIECES = Object.freeze([
  ['bei-stem-l', 0, 180], ['bei-bar-l', 0, 183], ['bei-rise-l', 0, 186], ['bei-hook-r', 0, 189], ['bei-tick-r', 0, 192],
  ['ming-roof', 1, 195], ['ming-sun', 1, 198], ['ming-dot', 1, 201], ['ming-beam', 1, 204], ['ming-leg-l', 1, 207],
].map(([id, glyph, land]) => Object.freeze({ id, glyph, land })));
export const FISH_SLOT = Object.freeze({ glyph: 1, from: [58, 78], to: [91, 97], land: 213 });

// ---------- puppet skeleton (units; origin = midpoint between the feet, +x = facing, y down) ----------
export const RIG = Object.freeze({
  hip: 66, torso: 46, neck: 6, headR: 10, thigh: 33, shin: 30, upperArm: 25, foreArm: 23, hand: 9, foot: 15,
});

const POSES = Object.freeze({
  stand: { lean: 0.02, bob: 0, legF: 0.06, kneeF: 0.04, legB: -0.06, kneeB: 0.04, footF: 0, footB: 0, armF: 0.12, elbowF: 0.25, armB: -0.1, elbowB: 0.2, scarf: 0.15, scarfPhase: 0.4 },
  leap: { lean: 0.34, bob: -4, legF: 1.2, kneeF: 1.05, legB: -0.9, kneeB: 0.5, footF: 0.1, footB: 0.45, armF: 2.55, elbowF: 0.15, armB: -1.15, elbowB: 0.35, scarf: 1.05, scarfPhase: 2.2 },
  reach: { lean: 0.16, bob: 0, legF: 0.45, kneeF: 0.15, legB: -0.38, kneeB: 0.2, footF: 0, footB: 0.3, armF: 2.15, elbowF: 0.05, armB: -0.7, elbowB: 0.5, scarf: 0.6, scarfPhase: 3.1 },
  catch: { lean: 0.22, bob: -4, legF: 1.05, kneeF: 1.25, legB: -0.85, kneeB: 0.65, footF: 0.15, footB: 0.45, armF: 2.05, elbowF: 0.1, armB: -1.25, elbowB: 0.4, scarf: 1.0, scarfPhase: 4.0 },
  drop: { lean: -0.05, bob: -3, legF: 0.3, kneeF: 0.5, legB: -0.25, kneeB: 0.6, footF: 0.2, footB: 0.2, armF: 2.2, elbowF: 0.4, armB: -2.0, elbowB: 0.3, scarf: -0.6, scarfPhase: 1.0 },
  squash: { lean: 0.12, bob: 9, legF: 0.55, kneeF: 1.1, legB: -0.45, kneeB: 1.0, footF: 0, footB: 0, armF: 0.9, elbowF: 0.6, armB: -0.9, elbowB: 0.5, scarf: 0.35, scarfPhase: 2.0 },
  windup: { lean: -0.14, bob: 1, legF: 0.3, kneeF: 0.2, legB: -0.35, kneeB: 0.25, footF: 0, footB: 0.1, armF: -1.9, elbowF: 0.6, armB: 0.6, elbowB: 0.8, scarf: 0.3, scarfPhase: 2.6 },
  release: { lean: 0.26, bob: 2, legF: 0.5, kneeF: 0.35, legB: -0.45, kneeB: 0.3, footF: 0, footB: 0.35, armF: 1.55, elbowF: 0.05, armB: -0.95, elbowB: 0.4, scarf: 0.7, scarfPhase: 3.4 },
});
export const POSE_NAMES = Object.freeze(['run', ...Object.keys(POSES)]);

/** Run cycle: 6 drawings per 2 steps (one cycle per beat), strong lean, scarf streaming back. */
export function runPose(phase) {
  const a = (((phase % 1) + 1) % 1) * TAU;
  const leg = (q) => [
    0.12 + 0.74 * Math.sin(q),
    0.22 + 1.3 * Math.pow(Math.max(0, Math.sin(q - 2.2)), 1.3) + 0.22 * Math.max(0, -Math.sin(q)),
    0.5 * Math.max(0, Math.sin(q + 2.4)),
  ];
  const [legF, kneeF, footF] = leg(a);
  const [legB, kneeB, footB] = leg(a + Math.PI);
  return {
    lean: 0.32, bob: -7 * Math.abs(Math.cos(a)) + 3,
    legF, kneeF, footF, legB, kneeB, footB,
    armF: 0.15 - 0.85 * Math.sin(a), elbowF: 1.5 + 0.2 * Math.sin(a),
    armB: 0.15 + 0.85 * Math.sin(a), elbowB: 1.5 - 0.2 * Math.sin(a),
    scarf: 0.92, scarfPhase: a * 1.5,
  };
}

export function poseValues(name, phase = 0) {
  if (name === 'run') return runPose(phase);
  const p = POSES[name];
  if (!p) throw new RangeError(`${CARD_ID}: unknown pose ${name}`);
  return { ...p };
}

const dirOf = (theta) => [Math.sin(theta), Math.cos(theta)]; // theta 0 = hanging down, >0 swings toward the facing side
const add = (p, d, len) => [p[0] + d[0] * len, p[1] + d[1] * len];

/** Joint positions in rig units for a pose (facing +x, feet midpoint at origin). */
export function skeleton(pose) {
  const hip = [0, -RIG.hip + pose.bob];
  const up = [Math.sin(pose.lean), -Math.cos(pose.lean)];
  const shoulder = add(hip, up, RIG.torso);
  const neck = add(hip, up, RIG.torso + RIG.neck);
  const head = add(neck, up, RIG.headR);
  const kneeF = add(hip, dirOf(pose.legF), RIG.thigh);
  const ankleF = add(kneeF, dirOf(pose.legF - pose.kneeF), RIG.shin);
  const kneeB = add(hip, dirOf(pose.legB), RIG.thigh);
  const ankleB = add(kneeB, dirOf(pose.legB - pose.kneeB), RIG.shin);
  const elbowF = add(shoulder, dirOf(pose.armF), RIG.upperArm);
  const wristF = add(elbowF, dirOf(pose.armF + pose.elbowF), RIG.foreArm);
  const handF = add(wristF, dirOf(pose.armF + pose.elbowF), RIG.hand);
  const elbowB = add(shoulder, dirOf(pose.armB), RIG.upperArm);
  const wristB = add(elbowB, dirOf(pose.armB + pose.elbowB), RIG.foreArm);
  const handB = add(wristB, dirOf(pose.armB + pose.elbowB), RIG.hand);
  return { hip, shoulder, neck, head, kneeF, ankleF, kneeB, ankleB, elbowF, wristF, handF, elbowB, wristB, handB };
}

/** Rig-unit point -> world point for a puppet placed at (x, y) with scale s and facing ±1. */
export function rigToWorld(fig, p) {
  return [fig.x + p[0] * fig.s * fig.facing, fig.y + p[1] * fig.s];
}

// ---------- small path helpers ----------
const bez = (p0, p1, p2, t) => {
  const u = 1 - t;
  return [u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]];
};
const bezHeading = (p0, p1, p2, t) => {
  const dx = 2 * (1 - t) * (p1[0] - p0[0]) + 2 * t * (p2[0] - p1[0]);
  const dy = 2 * (1 - t) * (p1[1] - p0[1]) + 2 * t * (p2[1] - p1[1]);
  return Math.atan2(dy, dx);
};
const span = (f, a, b) => clamp((f - a) / Math.max(1e-9, b - a), 0, 1);
const arcCtrl = (p0, p2, apexY) => [(p0[0] + p2[0]) / 2, 2 * apexY - (p0[1] + p2[1]) / 2];

export function shotAt(nf) {
  for (const s of SHOTS) if (nf >= s.from && nf < s.to) return s;
  return SHOTS[SHOTS.length - 1];
}

/** Harbour scene clock: holds through the stop-time window, then resumes where it stopped. */
export function harbourClock(nf) {
  if (nf <= STOP_TIME.from) return nf;
  return Math.max(STOP_TIME.from, nf - (STOP_TIME.to - STOP_TIME.from));
}

const FISHER_HARBOUR = Object.freeze({
  s: 1.03,
  inStart: [GLYPH_T.x0 - 150, CREDIT.capTop - 60],
  onT: [GLYPH_T.x0 + 26, CREDIT.capTop],
  leapFrom: [GLYPH_E.x1 - 12, CREDIT.capTop],
  leapTo: [GLYPH_P.x0 + 46, CREDIT.capTop],
});

function harbourFisher(sf) {
  const F = FISHER_HARBOUR;
  if (sf < 52) return null;
  let pos;
  let pose = 'run';
  let phase = 0;
  if (sf < 60) {
    const t = span(sf, 52, 60);
    pos = bez(F.inStart, arcCtrl(F.inStart, F.onT, CREDIT.capTop - 170), F.onT, t);
    pose = 'leap';
  } else if (sf < 90) {
    pos = [lerp(F.onT[0], F.leapFrom[0], span(sf, 60, 90)), CREDIT.capTop];
    phase = (sf - 60) / BEAT_FRAMES;
  } else if (sf < 102) {
    pos = bez(F.leapFrom, arcCtrl(F.leapFrom, F.leapTo, CREDIT.capTop - 115), F.leapTo, span(sf, 90, 102));
    pose = 'leap';
  } else {
    pos = [...F.leapTo];
    pose = 'reach';
  }
  return { x: pos[0], y: pos[1], s: F.s, facing: 1, pose, phase };
}

const FISH_ARC_A = (() => {
  const p0 = [GLYPH_T.x1 + 4, 524];
  const p2 = [GLYPH_E.x0 + 24, 524];
  return Object.freeze({ from: 56, to: 76, p0, p1: arcCtrl(p0, p2, 186), p2 });
})();
const FISH_ARC_B = (() => {
  const p0 = [GLYPH_E.x1 + 16, 524];
  const p2 = [RING.cx, RING.cy];
  return Object.freeze({ from: 80, to: 107, p0, p1: [(GLYPH_P.x0 + GLYPH_L.x0) / 2, -150], p2 });
})();

function harbourFish(sf) {
  for (const arc of [FISH_ARC_A, FISH_ARC_B]) {
    if (sf >= arc.from && sf <= arc.to) {
      const t = span(sf, arc.from, arc.to);
      const [x, y] = bez(arc.p0, arc.p1, arc.p2, t);
      const dive = arc === FISH_ARC_B ? lerp(1, 0.62, span(sf, 100, 107)) : 1;
      return { x, y, angle: bezHeading(arc.p0, arc.p1, arc.p2, t), s: 1.4 * dive, visible: true };
    }
  }
  return { x: 0, y: 0, angle: 0, s: 1.4, visible: false };
}

/** Camera on ones: wide on the full credit line, truck in on the chase, push into the O. */
function harbourCamera(sfc) {
  const wide = { cx: REF_W / 2, cy: REF_H / 2, zoom: 1 };
  const follow = (sf) => {
    const f = harbourFisher(Math.max(52, sf)) ?? { x: FISHER_HARBOUR.onT[0], y: CREDIT.capTop };
    return { cx: f.x + 150, cy: 330 + (f.y - CREDIT.capTop) * 0.7, zoom: 1.5 };
  };
  if (sfc <= 64) return wide;
  if (sfc <= 76) {
    const e = easeInOutCubic(span(sfc, 64, 76));
    const fo = follow(sfc);
    return { cx: lerp(wide.cx, fo.cx, e), cy: lerp(wide.cy, fo.cy, e), zoom: lerp(1, fo.zoom, e) };
  }
  if (sfc <= 97) return follow(sfc);
  const fo = follow(97);
  const e = easeInOutCubic(span(sfc, 97, 107));
  return { cx: lerp(fo.cx, RING.cx, e), cy: lerp(fo.cy, RING.cy, e), zoom: lerp(fo.zoom, RING_PUSH_ZOOM, e) };
}

/** World -> screen for a camera centred on (cx, cy). */
export function worldToScreen(cam, p) {
  return [(p[0] - cam.cx) * cam.zoom + REF_W / 2, (p[1] - cam.cy) * cam.zoom + REF_H / 2];
}

function montageCircle(shotId, nf) {
  const s = SHOTS.find((x) => x.id === shotId);
  const [r0, r1] = MONTAGE_R[shotId];
  return { cx: REF_W / 2, cy: REF_H / 2, r: lerp(r0, r1, span(nf, s.from, s.to - 1)) };
}

// the leap stays inside the moon disc: an ink silhouette only reads against the paper moon
const MOON_PATH = Object.freeze({ p0: [470, 610], p1: [640, 150], p2: [840, 640], from: 150, to: 174, catchAt: 162, s: 1.8 });

function moonFisher(hf) {
  const t = span(hf, MOON_PATH.from, MOON_PATH.to);
  const [x, y] = bez(MOON_PATH.p0, MOON_PATH.p1, MOON_PATH.p2, t);
  const pose = hf < 156 ? 'leap' : hf < 168 ? 'catch' : 'leap';
  return { x, y, s: MOON_PATH.s, facing: 1, pose, phase: 0 };
}

function moonFish(hf) {
  const catcher = moonFisher(MOON_PATH.catchAt);
  const hand = rigToWorld(catcher, skeleton(poseValues(catcher.pose)).handF);
  if (hf < 152) return { x: 0, y: 0, angle: 0, s: 1.8, visible: false };
  if (hf < MOON_PATH.catchAt) {
    const p0 = [1190, 800];
    const p1 = [1000, 170];
    const t = span(hf, 152, MOON_PATH.catchAt);
    const [x, y] = bez(p0, p1, hand, t);
    return { x, y, angle: bezHeading(p0, p1, hand, t), s: 1.8, visible: true };
  }
  const fig = moonFisher(hf);
  const h = rigToWorld(fig, skeleton(poseValues(fig.pose)).handF);
  return { x: h[0], y: h[1], angle: -0.6, s: 1.8, visible: true, held: true };
}

const TITLE_FISHER = Object.freeze({ x: 724, s: 1.0, drop: [196, 199] });
export function titleRoofY() {
  const g = TITLE_BOX.glyphs[1];
  return g.y + 6 * TITLE_BOX.size;
}

function titleFisher(hf) {
  if (hf < TITLE_FISHER.drop[0]) return null;
  const roof = titleRoofY();
  let y = roof;
  let pose = 'stand';
  if (hf < TITLE_FISHER.drop[1]) {
    y = lerp(roof - 260, roof, easeInCubic(span(hf, TITLE_FISHER.drop[0], TITLE_FISHER.drop[1])));
    pose = 'drop';
  } else if (hf < 201) pose = 'squash';
  else if (hf < 203) pose = 'stand';
  else if (hf < 207) pose = 'windup';
  else pose = 'release';
  return { x: TITLE_FISHER.x, y, s: TITLE_FISHER.s, facing: 1, pose, phase: 0 };
}

/** Title-glyph unit point -> screen, honouring the per-glyph tilt (rotation about the glyph centre). */
export function titleGlyphToScreen(glyphIndex, p) {
  const g = TITLE_BOX.glyphs[glyphIndex];
  const S = TITLE_BOX.size;
  const lx = (p[0] - 50) * S;
  const ly = (p[1] - 50) * S;
  const c = Math.cos(g.tilt);
  const s = Math.sin(g.tilt);
  return [g.x + 50 * S + lx * c - ly * s, g.y + 50 * S + lx * s + ly * c];
}

function titleFish(hf) {
  const slotA = titleGlyphToScreen(FISH_SLOT.glyph, FISH_SLOT.from);
  const slotB = titleGlyphToScreen(FISH_SLOT.glyph, FISH_SLOT.to);
  const slot = [(slotA[0] + slotB[0]) / 2, (slotA[1] + slotB[1]) / 2];
  const slotAngle = Math.atan2(slotB[1] - slotA[1], slotB[0] - slotA[0]);
  const slotScale = Math.hypot(slotB[0] - slotA[0], slotB[1] - slotA[1]) / 40;
  if (hf >= FISH_SLOT.land) return { x: slot[0], y: slot[1], angle: slotAngle, s: slotScale, visible: true, landed: true };
  const fig = titleFisher(hf);
  if (!fig) return { x: 0, y: 0, angle: 0, s: 1.3, visible: false };
  const hand = rigToWorld(fig, skeleton(poseValues(fig.pose)).handF);
  if (hf < 207) return { x: hand[0], y: hand[1], angle: -0.5, s: 1.3, visible: true, held: true };
  const release = rigToWorld(titleFisher(207), skeleton(poseValues('release')).handF);
  const ctrl = [lerp(release[0], slot[0], 0.55), release[1] - 120];
  const t = span(hf, 207, FISH_SLOT.land);
  const [x, y] = bez(release, ctrl, slot, t);
  return { x, y, angle: bezHeading(release, ctrl, slot, t), s: lerp(1.3, slotScale, t), visible: true };
}

/** Hold on twos but phase-locked to an event frame, so a held drawing still lands exactly on its sixteenth. */
export function holdAnchored(nf, anchor, hold) {
  return anchor + hold * Math.floor((nf - anchor) / hold);
}

function titlePieces(nf, hold) {
  const d = [Math.cos(DIAGONAL_RAD), -Math.sin(DIAGONAL_RAD)];
  return TITLE_PIECES.map((piece, i) => {
    const flightFrames = 3 * SIXTEENTH_FRAMES;
    const hf = holdAnchored(nf, piece.land, hold);
    const u = span(hf, piece.land - flightFrames, piece.land);
    const e = easeOutCubic(u);
    const side = i % 2 === 0 ? -1 : 1;
    const dist = 1150 * (1 - e) * side;
    const sinceLand = hf - piece.land;
    const slap = sinceLand >= 0 && sinceLand < 4 ? 1 + 0.05 * (1 - sinceLand / 4) : 1;
    return { id: piece.id, glyph: piece.glyph, land: piece.land, visible: u > 0, landed: hf >= piece.land, offset: [d[0] * dist, d[1] * dist], slap };
  });
}

/** Scene state for one native frame (no params). Shared by the live shot and frozen strip transitions. */
export function sceneState(nf, params) {
  const hold = params.holdFrames;
  const shot = shotAt(nf);
  const hf = Math.max(shot.from, quantizeFrame(nf, hold)); // puppets on twos (never across a cut)
  const t = nf / NATIVE_FPS;
  const spin = params.spiralTurnsPerSec;
  const st = { shot: shot.id, ground: shot.ground, nativeFrame: nf, heldFrame: hf, t, frozen: false };

  if (shot.id === 'whirl-open') {
    const u = hf / (shot.to - 1);
    const r = 26 + 214 * u;
    const th = -1.1 - u * 5.6;
    const fx = REF_W / 2 + Math.cos(th) * r;
    const fy = REF_H / 2 + Math.sin(th) * r;
    st.spiral = { cx: REF_W / 2, cy: REF_H / 2, r: 330, arms: 2, angle: -TAU * spin * t };
    st.fish = { x: fx, y: fy, angle: th - Math.PI / 2 + 0.3, s: 1.3, visible: true };
    st.creditSlide = easeOutCubic(span(nf, 17, 24)); // stops dead on beat 2
    st.cutLine = easeInOutCubic(span(nf, 34, 46));
    st.camera = { cx: REF_W / 2, cy: REF_H / 2, zoom: 1 };
  } else if (shot.id === 'harbour') {
    const sfc = harbourClock(nf);
    const sfh = harbourClock(Math.max(shot.from, quantizeFrame(nf, hold)));
    st.frozen = nf > STOP_TIME.from && nf <= STOP_TIME.to;
    st.sceneFrame = sfc;
    st.camera = harbourCamera(sfc);
    st.fisher = harbourFisher(sfh);
    st.fish = harbourFish(sfh);
    st.waveScroll = (sfh - shot.from) * 1.6;
    st.beamAngle = -0.9 + (sfc - shot.from) * 0.045;
    st.ring = { ...RING };
    st.ringScreen = (() => {
      const [x, y] = worldToScreen(st.camera, [RING.cx, RING.cy]);
      return { cx: x, cy: y, r: RING.r * st.camera.zoom };
    })();
  } else if (shot.id === 'whirlpool') {
    const c = montageCircle('whirlpool', nf);
    const u = span(hf, shot.from, shot.to - 2);
    st.circle = c;
    st.spiral = { cx: c.cx, cy: c.cy, r: c.r, arms: 3, angle: -TAU * spin * 2.6 * (t - shot.from / NATIVE_FPS) * (1 + span(nf, shot.from, shot.to)) };
    const th = 0.4 - u * 7.2;
    const rr = c.r * 0.78 * (1 - u);
    st.fish = { x: c.cx + Math.cos(th) * rr, y: c.cy + Math.sin(th) * rr, angle: th - Math.PI / 2 - 0.3, s: lerp(1.25, 0.35, u), visible: u < 0.97 };
  } else if (shot.id === 'kun-eye') {
    const c = montageCircle('kun-eye', nf);
    const u = span(hf, shot.from, shot.to - 1);
    st.circle = c;
    st.fish = { x: lerp(c.cx - c.r * 1.25, c.cx + c.r * 1.05, u), y: c.cy + c.r * 0.08, angle: -0.05, s: 1.35, visible: true };
    st.pupil = { r: lerp(0.46, 0.3, easeOutCubic(span(hf, shot.from + 2, shot.from + 8))), dx: lerp(-0.18, 0.2, u) };
  } else if (shot.id === 'moon-catch') {
    st.circle = montageCircle('moon-catch', nf);
    st.fisher = moonFisher(hf);
    st.fish = moonFish(hf);
  } else {
    st.spiral = { cx: REF_W / 2, cy: 372, r: 760, arms: 2, angle: -TAU * spin * 0.22 * t };
    st.seam = easeInOutCubic(span(nf, 176, 188));
    const hfa = Math.max(shot.from, holdAnchored(nf, FISH_SLOT.land, hold));
    st.heldFrame = hfa;
    st.pieces = titlePieces(nf, hold);
    st.fisher = titleFisher(hfa);
    st.fish = titleFish(hfa);
    st.fishSlap = hfa >= FISH_SLOT.land && hfa < FISH_SLOT.land + 4 ? 1 + 0.06 * (1 - (hfa - FISH_SLOT.land) / 4) : 1;
    const push = easeInOutCubic(span(nf, 190, TOTAL_FRAMES - 1));
    st.camera = { cx: REF_W / 2, cy: REF_H / 2, zoom: 1 + 0.045 * push };
  }
  return st;
}

function stripTransition(nf, params) {
  for (const cut of STRIP_CUTS) {
    if (nf >= cut.at && nf < cut.at + cut.frames) {
      const u = (nf - cut.at) / cut.frames; // grid motion runs on ones
      return { kind: cut.at === 48 ? 'split' : 'shatter', strips: cut.strips, progress: u, travel: 1500 * easeInCubic(u), from: sceneState(cut.fromFrame, params) };
    }
  }
  return null;
}

/** Host frame -> native 24 fps frame (the film is authored on a 24 fps, 120 BPM grid). */
export function nativeFrameOf(ctx, frame) {
  const f = Number.isFinite(frame) ? frame : 0;
  const hostFps = Number.isFinite(ctx?.fps) && ctx.fps > 0 ? ctx.fps : NATIVE_FPS;
  return clamp(Math.floor((f * NATIVE_FPS) / hostFps + 1e-6), 0, TOTAL_FRAMES - 1);
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  if (!Number.isFinite(dt)) throw new RangeError(`${CARD_ID}: dt must be finite`);
  const nf = nativeFrameOf(ctx, frame);
  const scene = sceneState(nf, params);
  return {
    styleState: {
      cardId: CARD_ID,
      frame: Number.isFinite(frame) ? frame : 0,
      fps: NATIVE_FPS,
      beat: Math.floor(nf / BEAT_FRAMES),
      sixteenth: Math.floor(nf / SIXTEENTH_FRAMES),
      cadenceStep: Math.floor(nf / params.holdFrames),
      ...scene,
      transition: stripTransition(nf, params),
      params,
    },
  };
}
