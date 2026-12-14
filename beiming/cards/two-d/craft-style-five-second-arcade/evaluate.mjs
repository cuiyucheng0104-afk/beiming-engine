// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 microgame 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/microgame/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/five-second-arcade data side: a harbour game show where a small fisherman plays three five-second
// games, each in a different medium (wax crayon, ink wash, pixel), and the whole show speeds up.
// 24 fps, 10 s. Tempo ladder 120 -> 144 -> 180 BPM (12, 10, 8 frames a beat): game length, stage dwell,
// command hold and the character frame step shrink together at each step.
// Pure: every value is recomputed from the frame number alone, nothing is carried between frames.

import { resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInCubic, easeOutBack, easeOutCubic } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-five-second-arcade';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const TOTAL_FRAMES = NATIVE_FPS * DURATION_SEC;
/** The game screen is 2/5 of the frame width, so a 2.5x push fills the frame exactly. */
export const SCREEN_ZOOM = 2.5;
export const SHRINK_FRAMES = 8;
export const STAMP_POP_FRAMES = 4;
export const TAG_FRAMES = 5;

export const PARAMS_SPEC = Object.freeze({
  outlinePx: { type: 'number', unit: 'px', range: [3, 14], default: 7, coupling: 'resolution' },
  shadowPx: { type: 'number', unit: 'px', range: [0, 20], default: 9, coupling: 'resolution' },
  waxGain: { type: 'number', unit: 'none', range: [0.6, 2], default: 1.2, coupling: 'none' },
  pixelScale: { type: 'integer', unit: 'px', range: [6, 24], default: 12, coupling: 'resolution' },
  groundColor: { type: 'color', unit: 'none', space: 'display', default: '#0F3B66', coupling: 'view-transform' },
  floatColor: { type: 'color', unit: 'none', space: 'display', default: '#E8402F', coupling: 'view-transform' },
});

// Glyphs the repo font subsets carry; everything else on screen is drawn as code shapes.
export const FONT_SUBSETS = Object.freeze({
  NotoSansSC: ' %0123456789:AIkm·…中乐书分别发口吴品回复奇导已念截提有未样概止洋淞片牌眼短聘能航识距还远送醒钟镜',
  MaShanZheng: '北冥',
  Barlow: ' %.0123456789:AIKMkm·…',
});

/**
 * Speed ladder. Each round owns one tempo grid starting at `from`; beat = frames per beat (integer at
 * 24 fps); step = character frame step (8 -> 12 -> 24 fps); hold = command-word hold in frames.
 */
export const ROUNDS = Object.freeze([
  Object.freeze({ id: 'calm', from: 0, bpm: 120, beat: 12, step: 3, hold: 18 }),
  Object.freeze({ id: 'rush', from: 144, bpm: 144, beat: 10, step: 2, hold: 14 }),
  Object.freeze({ id: 'finale', from: 194, bpm: 180, beat: 8, step: 1, hold: 0 }),
]);

// One medium per game, one command word per game (the word is also the subtitle and the downbeat).
export const GAMES = Object.freeze([
  Object.freeze({ id: 'wake', medium: 'wax', word: '醒', from: 0, beats: 4, round: 'calm', result: 'win', action: 24 }),
  Object.freeze({ id: 'haul', medium: 'ink', word: '提', from: 72, beats: 4, round: 'calm', result: 'lose', action: 24 }),
  Object.freeze({ id: 'steer', medium: 'pixel', word: '导航', from: 164, beats: 3, round: 'rush', result: 'win', action: 20 }),
]);

// Home-stage shots between games. back = game frozen on the screen; next = game the push goes into;
// bell = the downbeat-adjacent eighth where the host rings and the push starts.
export const STAGES = Object.freeze([
  Object.freeze({ id: 'after-wake', from: 48, to: 72, back: 'wake', next: 'haul', bell: 66 }),
  Object.freeze({ id: 'after-haul', from: 120, to: 164, back: 'haul', next: 'steer', bell: 159 }),
  Object.freeze({ id: 'ending', from: 194, to: 240, back: 'steer', next: null, bell: 210 }),
]);

export const CUES = Object.freeze({
  lifeLost: 132,
  speedUp: 144,
  speedUpOut: 158,
  badgeFlips: Object.freeze([66, 154]),
  finaleBeats: Object.freeze([202, 210, 218, 226, 234]),
});

export const gameById = (id) => GAMES.find((g) => g.id === id);
export const roundById = (id) => ROUNDS.find((r) => r.id === id);
export const gameLength = (g) => g.beats * roundById(g.round).beat;

export function roundAt(f) {
  let r = ROUNDS[0];
  for (const x of ROUNDS) if (f >= x.from) r = x;
  return r;
}

/** Shot at frame f: { kind: 'game', game } or { kind: 'stage', stage }. */
export function shotAt(f) {
  for (const g of GAMES) if (f >= g.from && f < g.from + gameLength(g)) return { kind: 'game', game: g };
  for (const s of STAGES) if (f >= s.from && f < s.to) return { kind: 'stage', stage: s };
  return { kind: 'stage', stage: STAGES[STAGES.length - 1] };
}

const pop = (f, f0, dur, k = 2) => (f < f0 ? 0 : easeOutBack(clamp((f - f0) / dur, 0, 1), k));
const ramp = (f, f0, dur) => clamp((f - f0) / dur, 0, 1);
const stepped = (lf, step) => Math.floor(lf / step) * step;

// ---------- per-game choreography (lf = game-local frame, already stepped to the character rate) ----------

/** 醒: the sun pops over the horizon on beat 2, the fisherman springs awake on beat 3. */
export function wakePose(lf) {
  const jump = ramp(lf, 36, 9);
  return {
    sun: pop(lf, 24, 6, 2.4),
    awake: lf >= 36,
    lift: Math.sin(jump * Math.PI) * 120,
    hatLift: Math.sin(ramp(lf, 36, 8) * Math.PI) * 170,
    armsUp: lf >= 39,
    zzz: lf < 33 ? (lf % 18) / 18 : -1,
    bob: Math.sin((lf / 24) * Math.PI * 2) * 8,
  };
}

/** 提: the rod comes up on beat 2, the net brings up a 鲲 tail that slaps ink over the fisherman. */
export function haulPose(lf) {
  return {
    pull: pop(lf, 24, 6, 1.6),
    net: ramp(lf, 24, 10),
    blot: ramp(lf, 33, 3),
    tail: easeOutCubic(ramp(lf, 36, 6)),
    splash: ramp(lf, 39, 4),
    inked: lf >= 41,
    blink: lf >= 44 && lf < 46,
    bob: Math.sin((lf / 24) * Math.PI * 2) * 6,
  };
}

/** 导航: a reef closes in; the 鲲 from the failed haul surfaces and carries the boat over it. */
export function steerPose(lf) {
  const rise = easeOutCubic(ramp(lf, 20, 3));
  const fall = easeInCubic(ramp(lf, 25, 3));
  return {
    reefX: 1700 - lf * 44,
    kun: rise * (1 - fall * 0.85),
    lift: rise * (1 - fall),
    safe: lf >= 26,
    scroll: lf * 18,
    score: lf >= 26 ? 800 : 300,
  };
}

const POSES = { wake: wakePose, haul: haulPose, steer: steerPose };

/** Everything the comp needs to draw one game frame; pure in (game id, local frame). */
export function gameFrame(id, lfRaw) {
  const g = gameById(id);
  const r = roundById(g.round);
  const len = gameLength(g);
  const lfr = clamp(lfRaw, 0, len - 1);
  const lf = stepped(lfr, r.step);
  return { id, medium: g.medium, lf, lfRaw: lfr, boil: Math.floor(lfr / 2), ...POSES[id](lf) };
}

/** Command word: slams in over 3 frames (overshoot, undershoot, settle), holds, then shrinks to a corner tag. */
export function commandAt(g, lfRaw) {
  const r = roundById(g.round);
  const slam = [1.8, 0.94, 1][Math.min(2, lfRaw)];
  const tag = easeOutCubic(ramp(lfRaw, r.hold, TAG_FRAMES));
  return { word: g.word, scale: slam, tag };
}

/** Float-line timer: one float per beat; the spark passes float k exactly on beat k. */
export function timerAt(g, lfRaw) {
  const len = gameLength(g);
  return { floats: g.beats, p: clamp(lfRaw / len, 0, 1) };
}

function zoomAt(s, f) {
  const shrink = ramp(f, s.from - 1, SHRINK_FRAMES);
  let z = SCREEN_ZOOM - (SCREEN_ZOOM - 1) * easeOutCubic(shrink);
  if (s.next && f >= s.bell) z = 1 + (SCREEN_ZOOM - 1) * easeInCubic(ramp(f, s.bell - 1, s.to - s.bell));
  return z;
}

function badgeAt(f) {
  let n = 1;
  let flipAge = 99;
  for (const [i, c] of CUES.badgeFlips.entries()) {
    if (f >= c) {
      n = i + 2;
      flipAge = f - c;
    }
  }
  return { n, flip: flipAge < 4 ? Math.abs(Math.cos((flipAge / 4) * Math.PI)) : 1 };
}

/** Host lighthouse: the beam ticks one notch per beat, stops dead after the lost life, spins at speed-up. */
function hostAt(f) {
  const r = roundAt(f);
  const beats = (f - r.from) / r.beat;
  const k = Math.floor(beats);
  const settle = Math.min(1, (beats - k) * r.beat / 2);
  if (f >= CUES.lifeLost && f < CUES.speedUp) return { beam: null, mood: 'still', spin: 0 };
  if (f >= CUES.speedUp && f < STAGES[1].to) return { beam: (f - CUES.speedUp) * 0.62, mood: 'wild', spin: 1 };
  if (f >= STAGES[2].from) return { beam: (f - STAGES[2].from) * 0.42, mood: 'cheer', spin: 1 };
  const base = (r.from === 0 ? 0 : 3) + k;
  return { beam: (base + easeOutBack(settle, 3)) * (Math.PI / 4), mood: 'tick', spin: 0 };
}

function stageState(s, f) {
  const backGame = gameById(s.back);
  const showNext = s.next && f >= s.bell;
  const tv = showNext ? gameFrame(s.next, 0) : gameFrame(s.back, gameLength(backGame) - 1);
  const stampAt = s.from + SHRINK_FRAMES - 1;
  const bellAge = f - s.bell;
  return {
    id: s.id,
    zoom: zoomAt(s, f),
    tv,
    stamp: showNext ? null : { result: backGame.result, pop: pop(f, stampAt, STAMP_POP_FRAMES, 2.6) },
    bell: bellAge >= 0 && bellAge < 8 ? Math.sin(bellAge * 1.9) * Math.exp(-bellAge * 0.35) : 0,
    banner: f >= CUES.speedUp && f < CUES.speedUpOut ? (f - CUES.speedUp) / (CUES.speedUpOut - CUES.speedUp) : -1,
    confetti: s.id === 'ending' ? f - stampAt : -1,
  };
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  void ctx;
  void dt;
  const f = clamp(Math.round(Number.isFinite(frame) ? frame : 0), 0, TOTAL_FRAMES - 1);
  const r = roundAt(f);
  const shot = shotAt(f);
  const lost = f >= CUES.lifeLost ? 1 : 0;
  const base = {
    cardId: CARD_ID,
    frame: f,
    fps: NATIVE_FPS,
    t: f / NATIVE_FPS,
    round: r.id,
    bpm: r.bpm,
    beatFrames: r.beat,
    charStep: r.step,
    beatIndex: Math.floor((f - r.from) / r.beat),
    lives: { total: 3, lost, crackAge: lost ? f - CUES.lifeLost : -1 },
    badge: badgeAt(f),
    host: hostAt(f),
    burst: f * 0.004 + Math.max(0, f - CUES.speedUp) * 0.012,
    chase: Math.floor(f / Math.max(1, r.step * 2)),
    wheel: Math.floor((f - r.from) / r.beat) * (Math.PI / 6),
    params,
  };
  if (shot.kind === 'game') {
    const g = shot.game;
    const lfRaw = f - g.from;
    return {
      styleState: {
        ...base,
        mode: 'game',
        screen: gameFrame(g.id, lfRaw),
        command: commandAt(g, lfRaw),
        timer: timerAt(g, lfRaw),
      },
    };
  }
  const st = stageState(shot.stage, f);
  return { styleState: { ...base, mode: 'stage', screen: st.tv, stage: st } };
}
