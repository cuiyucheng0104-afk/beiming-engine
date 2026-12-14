// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 silent-film 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/silent-film/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/title-card-flicker, data side.
// A one-reel gag projected in a picture house: theatre drapes part on a black title card, an iris opens on a
// fisherman at the end of the Beiming pier, he heaves in a fish the size of his thumb; a heavy-rule card shouts
// that the deep is awake; in the same locked wide shot the "rock" behind him rises as the Kun's head, he looks,
// looks away, snaps back, then raises his hat to it; the iris closes on the two of them.
// Picture motion is sampled at a hand-crank rate (a few frames short of the 24 fps print), the ink boils on twos,
// and flicker, weave, scratches, dust and grain change on every printed frame. Every value is a pure function of
// the frame index. Pure isomorphic ES module.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInCubic, easeInOutCubic, easeOutCubic, lerp, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'two-d.craft-style-title-card-flicker';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const TOTAL_FRAMES = NATIVE_FPS * DURATION_SEC;
/** The print is a 4:3 picture in the middle of the 16:9 frame; the sides belong to the theatre. */
export const GATE_ASPECT = 4 / 3;
/** Picture-space reference size every drawing coordinate is written in. */
export const REF = Object.freeze({ w: 960, h: 720 });

export const PARAMS_SPEC = Object.freeze({
  crankFps: { type: 'number', unit: 'fps', range: [12, 20], default: 16, coupling: 'none' },
  sepia: { type: 'number', unit: 'none', range: [0, 0.4], default: 0.2, coupling: 'none' },
  wear: { type: 'number', unit: 'none', range: [0, 1], default: 0.6, coupling: 'none' },
  hatchPitch: { type: 'number', unit: 'px', range: [4, 10], default: 7, coupling: 'resolution' },
  curtainVelvet: { type: 'color', unit: 'none', space: 'display', default: '#5A171C', coupling: 'view-transform' },
});

// ---- Reel: shots butt end to end, in printed frames. ----

export const REEL = Object.freeze([
  Object.freeze({ key: 'title', kind: 'card', from: 0, to: 57 }),
  Object.freeze({ key: 'pier', kind: 'scene', from: 57, to: 127 }),
  Object.freeze({ key: 'shout', kind: 'card', from: 127, to: 173 }),
  Object.freeze({ key: 'rise', kind: 'scene', from: 173, to: 240 }),
]);

/**
 * Intertitles. The border follows the feeling: `grand` is a double rule with stepped corners, corner fans and a
 * wave crest; `shout` is one heavy rule and the words shake. Lines are drawn in reference card space.
 */
export const TITLE_CARDS = Object.freeze({
  title: Object.freeze({
    border: 'grand',
    lines: Object.freeze([
      Object.freeze({ text: '北冥', face: 'brush', weight: 400, px: 176, y: 330, track: 26 }),
      Object.freeze({ text: '远洋有奇', face: 'sans', weight: 500, px: 34, y: 452, track: 16, rules: true }),
    ]),
  }),
  shout: Object.freeze({
    border: 'shout',
    lines: Object.freeze([
      Object.freeze({ text: '北冥', face: 'brush', weight: 400, px: 132, y: 292, track: 18 }),
      Object.freeze({ text: '已醒', face: 'sans', weight: 900, px: 124, y: 486, track: 10, bang: true }),
    ]),
  }),
});

/** A card has to stay up long enough to be read twice: max(1.8 s, chars / 4 per s + 0.6 s). */
export function cardHoldNeed(card) {
  const chars = card.lines.reduce((n, l) => n + [...l.text].length + (l.bang ? 1 : 0), 0);
  return Math.max(1.8, chars / 4 + 0.6);
}

// ---- Mood plan: print warmth, wear and crank speed are set per passage (frames). ----

/** warm: added to the sepia param; wear: multiplies the wear param; crankUp: added to the crank rate. */
export const MOODS = Object.freeze([
  Object.freeze({ at: 0, name: 'overture', warm: 0, wear: 0.75, crankUp: 0 }),
  Object.freeze({ at: 57, name: 'calm', warm: 0.07, wear: 0.55, crankUp: 0 }),
  Object.freeze({ at: 82, name: 'struggle', warm: 0.0, wear: 0.85, crankUp: 2 }),
  Object.freeze({ at: 108, name: 'pride', warm: 0.07, wear: 0.55, crankUp: 0 }),
  Object.freeze({ at: 127, name: 'alarm', warm: -0.17, wear: 1.0, crankUp: 0 }),
  Object.freeze({ at: 173, name: 'surge', warm: -0.15, wear: 1.0, crankUp: 2 }),
  Object.freeze({ at: 210, name: 'courtesy', warm: 0.09, wear: 0.5, crankUp: 0 }),
]);
const MOOD_BLEND_SEC = 0.3;

// ---- Eased keyframe tracks (seconds). A third entry 'snap' makes that key jump instead of ease. ----

export const FISHER_TRACKS = Object.freeze({
  crouch: [[0, 0], [3.42, 0], [3.72, 0.78], [4.02, 0.1], [4.4, 0.04], [4.8, 0], [8.62, 0], [8.7, 0.3], [8.95, 0.05], [9.05, 0.05], [9.38, 0.2]],
  lean: [[0, 0], [3.42, 0], [3.72, -0.12], [4.05, 0.42], [4.4, 0.12], [4.8, 0], [8.62, 0], [8.7, 0.16], [8.95, 0], [9.05, 0], [9.38, -0.3]],
  rod: [[0, 0.6], [3.18, 0.6], [3.26, 0.53], [3.34, 0.6], [3.45, 0.42], [3.72, 0.2], [4.05, 1.28], [4.38, 1.2], [4.6, 1.45], [4.95, 1.18], [8.62, 1.18], [8.7, 1.32], [8.98, 1.42], [9.3, 1.18]],
  bend: [[0, 0.05], [3.18, 0.05], [3.24, 0.2], [3.34, 0.05], [3.45, 0.32], [3.72, 0.78], [4.06, 1], [4.14, 1]],
  nod: [[0, 0], [4.8, 0], [5.1, -0.22], [8.42, -0.22], [8.46, 0]],
  hatJump: [[0, 0], [8.62, 0], [8.64, 26, 'snap'], [8.92, 0]],
  hatHand: [[0, 0], [9.02, 0], [9.22, 1]],
  hatRaise: [[0, 0], [9.16, 0], [9.38, 1]],
});

/** Facing flips are the only snaps in the performance: the turn and the double take. */
export const FISHER_FLIPS = Object.freeze({
  body: [[0, -1], [4.6, 1], [8.98, -1]],
  head: [[0, -1], [4.6, 1], [8.46, -1], [8.54, 1], [8.62, -1]],
});

export const BEATS = Object.freeze({
  irisOpen: [2.375, 3.05],
  nibbles: [3.2, 3.3],
  tug: 3.45,
  pop: 4.14,
  fishFlight: [4.14, 4.44],
  rise: [7.33, 8.28],
  gullAway: [7.4, 8.2],
  eyeOpen: [8.3, 8.38],
  doubleTake: 8.62,
  irisHalf: [8.75, 9.05],
  blink: [9.34, 9.62],
  irisShut: [9.45, 9.9],
});

/** Gate-space anchors of the locked wide shot (reference px). */
export const STAGE = Object.freeze({
  horizon: 300,
  deck: 468,
  pierEnd: 430,
  fisherX: 505,
  float: Object.freeze([330, 556]),
  waterline: 482,
  kunCenterX: 110,
  kunTop: Object.freeze([440, 228]),
  irisWide: Object.freeze([420, 380]),
  irisEnd: Object.freeze([370, 290]),
  irisHalfR: 282,
  irisFullR: 820,
});

/** Kun eye position relative to the head top (reference px). */
export const KUN_EYE = Object.freeze({ dx: 112, dy: 102 });

/** Perforation slips: the picture jumps by a fraction of the gate height for one printed frame. */
export const SLIPS = Object.freeze([
  Object.freeze({ f: 127, dy: 0.08 }),
  Object.freeze({ f: 128, dy: 0.03 }),
  Object.freeze({ f: 200, dy: 0.05 }),
]);

/** Hairs caught in the gate: printed-frame windows. */
export const HAIRS = Object.freeze([
  Object.freeze({ from: 94, to: 104, edge: 'left', y: 0.7 }),
  Object.freeze({ from: 186, to: 197, edge: 'bottom', y: 0.62 }),
]);

/** Rare blotches, one printed frame each. */
export const BLOTCHES = Object.freeze([
  Object.freeze({ f: 150, x: 0.72, y: 0.3, r: 0.05, dark: false }),
  Object.freeze({ f: 206, x: 0.2, y: 0.78, r: 0.04, dark: true }),
]);

// ---- Helpers. ----

const span = (x, a, b) => clamp((x - a) / (b - a), 0, 1);

/** Value of an eased keyframe track at time t. */
export function sampleTrack(track, t) {
  if (t <= track[0][0]) return track[0][1];
  for (let i = 1; i < track.length; i++) {
    const [t1, v1, mode] = track[i];
    if (t < t1) {
      const [t0, v0] = track[i - 1];
      if (mode === 'snap') return v0;
      return lerp(v0, v1, easeInOutCubic(span(t, t0, t1)));
    }
  }
  return track[track.length - 1][1];
}

function sampleFlip(track, t) {
  let v = track[0][1];
  for (const [t0, s] of track) if (t >= t0) v = s;
  return v;
}

export function shotIndexAt(f) {
  let idx = 0;
  for (let i = 0; i < REEL.length; i++) if (f >= REEL[i].from) idx = i;
  return idx;
}

function moodIndexAt(f) {
  let idx = 0;
  for (let i = 0; i < MOODS.length; i++) if (f >= MOODS[i].at) idx = i;
  return idx;
}

/** Print warmth, wear and crank rate for this printed frame; warmth and wear ease, the crank switches. */
function moodAt(f, p) {
  const i = moodIndexAt(f);
  const cur = MOODS[i];
  const prev = MOODS[Math.max(0, i - 1)];
  const k = i === 0 ? 1 : easeInOutCubic(span((f - cur.at) / NATIVE_FPS, 0, MOOD_BLEND_SEC));
  return {
    name: cur.name,
    sepia: clamp(p.sepia + lerp(prev.warm, cur.warm, k), 0, 0.5),
    wear: clamp(p.wear * lerp(prev.wear, cur.wear, k), 0, 1),
    crank: p.crankFps + cur.crankUp,
    anchor: cur.at,
  };
}

/** Hand-cranked sampling: motion time only advances on crank ticks counted from the passage start. */
export function crankTime(f, mood) {
  const t0 = mood.anchor / NATIVE_FPS;
  const t = f / NATIVE_FPS;
  const ticks = Math.floor((t - t0) * mood.crank + 1e-6);
  return { tm: t0 + ticks / mood.crank, tick: ticks };
}

function fisherState(tm) {
  const out = {};
  for (const [k, tr] of Object.entries(FISHER_TRACKS)) out[k] = sampleTrack(tr, tm);
  // after the pop the rod springs back with a damped wobble and keeps a little load from the fish
  if (tm >= BEATS.pop) {
    const s = tm - BEATS.pop;
    out.bend = 0.06 + 0.55 * Math.exp(-s * 6) * Math.cos(s * 28);
  }
  out.facing = sampleFlip(FISHER_FLIPS.body, tm);
  out.headFacing = sampleFlip(FISHER_FLIPS.head, tm);
  out.x = STAGE.fisherX;
  return out;
}

function floatState(tm) {
  const [fx, fy] = STAGE.float;
  let dy = 3 * Math.sin(tm * 5.2);
  for (const n of BEATS.nibbles) dy += 9 * Math.exp(-(((tm - n) / 0.035) ** 2));
  const under = span(tm, BEATS.tug, BEATS.tug + 0.12);
  return { x: fx, y: fy + dy + 26 * under, alpha: 1 - under, visible: tm < BEATS.pop };
}

function fishState(tm) {
  if (tm < BEATS.fishFlight[0]) return { phase: 'hooked', flight: 0, swing: 0, wiggle: 0 };
  const flight = easeOutCubic(span(tm, ...BEATS.fishFlight));
  const since = tm - BEATS.fishFlight[1];
  const swing = since > 0 ? 0.5 * Math.exp(-since * 1.6) * Math.sin(since * 6.5) + 0.06 * Math.sin(tm * 2.3) : 0;
  return {
    phase: flight < 1 ? 'flying' : 'hanging',
    flight,
    swing,
    wiggle: Math.sin(tm * 21) * (tm > 8.6 && tm < 8.95 ? 1 : 0.45),
  };
}

function kunState(tm) {
  const rise = easeInOutCubic(span(tm, ...BEATS.rise));
  let eye = easeOutCubic(span(tm, ...BEATS.eyeOpen));
  const [b0, b1] = BEATS.blink;
  if (tm > b0 && tm < b1) eye *= 1 - Math.sin(Math.PI * span(tm, b0, b1)) ** 2 * 0.95;
  return {
    rise,
    top: lerp(STAGE.kunTop[0], STAGE.kunTop[1], rise),
    eye,
    splash: Math.min(span(tm, BEATS.rise[0], BEATS.rise[0] + 0.15), 1 - span(tm, BEATS.rise[1], BEATS.rise[1] + 0.7)),
    gullAway: easeInCubic(span(tm, ...BEATS.gullAway)),
  };
}

/** Iris in reference picture space; r >= irisFullR means wide open. */
function irisState(key, tm) {
  if (key === 'pier') {
    return { cx: STAGE.irisWide[0], cy: STAGE.irisWide[1], r: STAGE.irisFullR * easeOutCubic(span(tm, ...BEATS.irisOpen)) };
  }
  const h = easeInOutCubic(span(tm, ...BEATS.irisHalf));
  const shut = easeInCubic(span(tm, ...BEATS.irisShut));
  return {
    cx: lerp(STAGE.irisWide[0], STAGE.irisEnd[0], h),
    cy: lerp(STAGE.irisWide[1], STAGE.irisEnd[1], h),
    r: lerp(STAGE.irisFullR, STAGE.irisHalfR, h) * (1 - shut),
  };
}

function sceneState(key, tm) {
  return {
    key,
    tm,
    fisher: fisherState(tm),
    float: floatState(tm),
    fish: fishState(tm),
    kun: kunState(tm),
    iris: irisState(key, tm),
  };
}

/** Theatre drapes part over the first second (theatre time, not film time). */
export function curtainOpenAt(t) {
  return easeInOutCubic(span(t, 0.05, 0.92));
}

function cardState(key, f) {
  const spec = TITLE_CARDS[key];
  const shake = spec.border === 'shout'
    ? { dx: (hash1d(f, 211) - 0.5) * 8, dy: (hash1d(f, 213) - 0.5) * 6, rot: (hash1d(f, 217) - 0.5) * 0.024 }
    : { dx: 0, dy: 0, rot: 0 };
  return { key, border: spec.border, lines: spec.lines, shake };
}

/** Print defects for this printed frame; `wear` scales everything. */
function printState(f, t, wear) {
  const flicker = 1 + (0.025 + 0.05 * wear) * (2 * hash1d(f, 301) - 1) + 0.018 * Math.sin(t * Math.PI * 2 * 1.9);
  const weaveAmp = 0.8 + 1.2 * wear;
  const slip = SLIPS.find((s) => s.f === f);
  const scratches = [];
  for (let k = 0; k < 4; k++) {
    const life = 7 + 3 * k;
    const epoch = Math.floor((f + 4 * k) / life);
    const id = epoch * 4 + k;
    if (hash1d(id, 401) > 0.25 + 0.45 * wear) continue;
    const age = f + 4 * k - epoch * life;
    scratches.push({
      id: `${k}:${epoch}`,
      x: 0.05 + 0.9 * hash1d(id, 403) + age * (hash1d(id, 405) - 0.5) * 0.002,
      y0: hash1d(id, 407) * 0.35,
      y1: 1 - hash1d(id, 409) * 0.25,
      w: 0.8 + hash1d(id, 411) * 1.4,
      bright: hash1d(id, 413) < 0.6,
      alpha: 0.15 + 0.2 * hash1d(id, 415),
      seed: id,
    });
  }
  const dust = [];
  const nDust = Math.floor(hash1d(f, 501) * (2 + 6 * wear));
  for (let k = 0; k < nDust; k++) {
    const s = f * 13 + k * 7;
    dust.push({ x: hash1d(s, 503), y: hash1d(s, 505), r: 0.7 + 2.6 * hash1d(s, 507), dark: hash1d(s, 509) < 0.7 });
  }
  const hair = HAIRS.find((h) => f >= h.from && f < h.to);
  const blotch = BLOTCHES.find((b) => b.f === f) ?? null;
  return {
    flicker,
    weave: {
      x: weaveAmp * (2 * valueNoise2d(t * 6.1, 0.3, 61) - 1),
      y: weaveAmp * 1.3 * (2 * valueNoise2d(t * 6.1, 5.7, 67) - 1),
    },
    slip: slip ? slip.dy : 0,
    scratches,
    dust,
    hair: hair ? { edge: hair.edge, y: hair.y, wiggle: f - hair.from, seed: hair.from } : null,
    blotch,
    burn: clamp((wear - 0.55) / 0.45, 0, 1),
    grain: 0.035 + 0.045 * wear,
    grainSeed: (Math.imul(f + 7, 0x2c9277b5) ^ 0x6a09e667) | 0,
    densPhase: t * 0.45,
  };
}

export function evaluate(_ctx = {}, givenParams = {}, frame = 0, _dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? clamp(Math.round(frame), 0, TOTAL_FRAMES - 1) : 0;
  const timing = frameToTime(f, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;
  const index = shotIndexAt(f);
  const shot = REEL[index];
  const mood = moodAt(f, params);
  const crank = crankTime(f, mood);
  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      act: timing.stage.act,
      params,
      shot: { index, key: shot.key, kind: shot.kind, from: shot.from, to: shot.to },
      mood: { name: mood.name, sepia: mood.sepia, wear: mood.wear, crank: mood.crank },
      tick: crank.tick,
      boil: Math.floor(f / 2),
      curtain: curtainOpenAt(t),
      card: shot.kind === 'card' ? cardState(shot.key, f) : null,
      scene: shot.kind === 'scene' ? sceneState(shot.key, crank.tm) : null,
      print: printState(f, t, mood.wear),
    },
  };
}
