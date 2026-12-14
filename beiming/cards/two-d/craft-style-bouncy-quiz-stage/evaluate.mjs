// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 game-show 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/game-show/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/bouncy-quiz-stage data side: one quiz round on the 北冥 stage, 10 s at 30 fps on a 150 BPM grid
// (12 frames a beat, 48 a bar). The cast drops in, a question card asks how high the 鹏 climbs, three
// buzz-ins, a roulette on eighths, the altitude reveal, then the verdict stamps.
// Pure: every value is recomputed from the frame number alone, nothing is carried between frames.

import { resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeOutBack, easeOutCubic } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-bouncy-quiz-stage';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
export const TOTAL_FRAMES = NATIVE_FPS * DURATION_SEC;
export const BPM = 150;
export const BEAT_FRAMES = (NATIVE_FPS * 60) / BPM;
export const BAR_FRAMES = BEAT_FRAMES * 4;
/** Summed camera punch never goes past this zoom, so the frame edge never shows. */
export const PUNCH_CEILING = 0.06;
export const DROP_FRAMES = 9;
export const DROP_HEIGHT = 760;
export const FLASH_FRAMES = 3;

/** Grid address to frame: bar and beat both count from 0; beat 0.5 is the off-beat eighth. */
export function gridFrame(bar, beat = 0) {
  return bar * BAR_FRAMES + beat * BEAT_FRAMES;
}
const G = gridFrame;

export const PARAMS_SPEC = Object.freeze({
  outlinePx: { type: 'number', unit: 'px', range: [3, 16], default: 8, coupling: 'resolution' },
  shadowPx: { type: 'number', unit: 'px', range: [0, 24], default: 12, coupling: 'resolution' },
  hopPx: { type: 'number', unit: 'px', range: [0, 40], default: 18, coupling: 'resolution' },
  punchGain: { type: 'number', unit: 'none', range: [0, 1.5], default: 1, coupling: 'none' },
  inkColor: { type: 'color', unit: 'none', space: 'display', default: '#1E1A24', coupling: 'view-transform' },
  stageColor: { type: 'color', unit: 'none', space: 'display', default: '#1FA67A', coupling: 'view-transform' },
});

// Glyphs the repo font subsets carry; anything else on screen is drawn as code strokes (comp STROKE_GLYPHS).
export const FONT_SUBSETS = Object.freeze({
  NotoSansSC: ' %0123456789:AIkm·…中乐书分别发口吴品回复奇导已念截提有未样概止洋淞片牌眼短聘能航识距还远送醒钟镜',
  MaShanZheng: '北冥',
  Barlow: ' %.0123456789:AIKMkm·…',
});

export const PALETTE = Object.freeze({
  white: '#FFFFFF',
  cream: '#FFF2DC',
  yellow: '#FFCB3C',
  orange: '#FF8A3D',
  red: '#F7534F',
  pink: '#FF86B2',
  green: '#52D488',
  lime: '#C9EE6B',
  sky: '#86CCF9',
  blue: '#4A76F2',
  purple: '#6E4FC4',
  navy: '#252A55',
  straw: '#F3C04F',
  blush: '#FF9DBE',
  mouth: '#E5405B',
});
export const CANDY = Object.freeze([PALETTE.yellow, PALETTE.pink, PALETTE.sky, PALETTE.lime, PALETTE.orange, PALETTE.white]);

// Contestants own their body colour for the whole film; x is the stage slot in 1920x1080 design space.
export const CAST = Object.freeze([
  Object.freeze({ key: 'fisher', tag: '1', x: 520, body: PALETTE.orange, mark: 'hat', answer: '3000' }),
  Object.freeze({ key: 'kun', tag: '2', x: 960, body: PALETTE.blue, mark: 'spout', answer: '45000' }),
  Object.freeze({ key: 'stargazer', tag: '3', x: 1400, body: PALETTE.pink, mark: 'star', answer: '900' }),
]);
export const PENG = Object.freeze({ key: 'peng', body: PALETTE.red, mark: 'crest' });
export const WINNER = 1;
export const COUNTER_STEPS = Object.freeze([0, 2000, 6000, 12000, 21000, 33000, 45000]);

export const CUES = Object.freeze({
  cuts: Object.freeze([G(1), G(2), G(4), G(5)]),
  titleGlyphs: Object.freeze([G(0, 0), G(0, 0.5)]),
  landings: Object.freeze([G(0, 1), G(0, 2), G(0, 3)]),
  card: G(1, 0),
  cardIcon: G(1, 0.5),
  cardArrow: G(1, 1),
  cardAsk: G(1, 1.5),
  podiums: G(2, 0),
  buzz: Object.freeze([G(2, 1), G(2, 2), G(2, 3)]),
  roulette: Object.freeze([0, 1, 2, 3, 4, 5, 6, 7].map((k) => G(3, k / 2))),
  counter: Object.freeze([0, 1, 2, 3, 4, 5, 6].map((k) => G(4, k / 2))),
  judge: G(5, 0),
  stamps: Object.freeze([G(5, 1), G(5, 0), G(5, 2)]),
  finale: G(6, 0),
});

// One set = one ground hue; neighbouring scenes never share one. 'stage' resolves to params.stageColor.
export const SCENES = Object.freeze([
  Object.freeze({ id: 'intro', from: 0, set: 'stage' }),
  Object.freeze({ id: 'question', from: G(1), set: 'yellow' }),
  Object.freeze({ id: 'play', from: G(2), set: 'stage' }),
  Object.freeze({ id: 'reveal', from: G(4), set: 'purple' }),
  Object.freeze({ id: 'verdict', from: G(5), set: 'stage' }),
]);

export function setColorOf(sceneId, params) {
  const set = SCENES.find((s) => s.id === sceneId)?.set ?? 'stage';
  return set === 'stage' ? params.stageColor : PALETTE[set];
}

const PUNCHES = Object.freeze([
  ...CUES.titleGlyphs.map((f) => ({ f, amp: 0.014 })),
  ...CUES.landings.map((f) => ({ f, amp: 0.02 })),
  { f: CUES.card, amp: 0.02 },
  ...[CUES.cardIcon, CUES.cardArrow, CUES.cardAsk].map((f) => ({ f, amp: 0.012 })),
  { f: CUES.podiums, amp: 0.016 },
  ...CUES.buzz.map((f) => ({ f, amp: 0.024 })),
  ...CUES.roulette.map((f) => ({ f, amp: 0.008 })),
  { f: CUES.counter[0], amp: 0.02 },
  ...CUES.counter.slice(1, -1).map((f) => ({ f, amp: 0.008 })),
  { f: CUES.counter[CUES.counter.length - 1], amp: 0.042 },
  { f: CUES.judge, amp: 0.05 },
  ...CUES.stamps.filter((f) => f !== CUES.judge).map((f) => ({ f, amp: 0.02 })),
  { f: CUES.finale, amp: 0.03 },
]);

const frac = (x) => x - Math.floor(x);

/** Back-eased pop from 0 to 1 starting on frame f0; things are either off or popping, never fading. */
function popAt(f, f0, dur, overshoot = 1.9) {
  if (f < f0) return 0;
  return easeOutBack(clamp((f - f0) / dur, 0, 1), overshoot);
}

/** Damped squash wobble after a hit: about 30 rad/s, gone within 0.35 s. */
export function hitWobble(f, f0, amp = 0.18) {
  if (!(f0 >= 0) || f < f0) return 0;
  const dt = (f - f0) / NATIVE_FPS;
  if (dt >= 0.35) return 0;
  return amp * Math.exp(-dt * 9) * Math.cos(dt * 30);
}

function lastAtOrBefore(list, f) {
  let hit = -1;
  for (const x of list) if (x <= f) hit = Math.max(hit, x);
  return hit;
}

/** First frame at or after `from` where a hop with this phase starts on the ground. */
function hopStart(from, period, phase) {
  const offset = ((1 - phase) % 1) * period;
  return Math.ceil((from - offset) / period) * period + offset;
}

/** Parabolic hop, one per period; negative y is up. Returns the lift and a touchdown squash. */
function hopAt(f, start, period, height, phase) {
  if (f < start || height <= 0) return { y: 0, sq: 0 };
  const u = frac(f / period + phase);
  return { y: 0 - height * 4 * u * (1 - u), sq: 0.07 * Math.exp(-(u * period) / 1.6) };
}

export function sceneAt(f) {
  let current = SCENES[0];
  for (const s of SCENES) if (f >= s.from) current = s;
  return current;
}

function castPose(i, f, scene, params) {
  const land = CUES.landings[i];
  const phase = (i % 2) * 0.5;
  let visible = true;
  let dropY = 0;
  let hop = { y: 0, sq: 0 };
  let hitFrame = -1;
  let arm = 'rest';
  let hey = 0;
  let eyes = 'open';
  let mouth = 'smile';

  if (scene === 'intro') {
    const fallStart = land - DROP_FRAMES;
    if (f < fallStart) visible = false;
    else if (f < land) {
      const p = (f - fallStart) / DROP_FRAMES;
      dropY = -DROP_HEIGHT * (1 - p * p);
    }
    hop = hopAt(f, hopStart(land + BEAT_FRAMES / 2, BEAT_FRAMES, phase), BEAT_FRAMES, params.hopPx, phase);
    hitFrame = f >= land ? land : -1;
    if (f >= land && f < land + 5) mouth = 'open';
  } else if (scene === 'play') {
    if (f < G(3)) hop = hopAt(f, hopStart(G(2, 1), BEAT_FRAMES, phase), BEAT_FRAMES, params.hopPx * 0.45, phase);
    else hop = hopAt(f, G(3), BEAT_FRAMES / 2, params.hopPx * 0.35, phase);
    const buzz = CUES.buzz[i];
    hitFrame = f >= buzz ? buzz : -1;
    const d = f - buzz;
    if (d >= -4 && d < 0) arm = 'raise';
    else if (d >= 0 && d < 5) {
      arm = 'press';
      mouth = 'open';
    }
  } else if (scene === 'verdict') {
    const stamp = CUES.stamps[i];
    hitFrame = lastAtOrBefore([stamp, CUES.finale], f);
    if (i === WINNER) {
      hop = hopAt(f, CUES.judge, BEAT_FRAMES, params.hopPx * 1.7, 0);
      hey = 1;
      eyes = 'happy';
      mouth = 'open';
    } else if (f >= stamp) {
      eyes = 'dizzy';
      mouth = 'o';
    }
    if (f >= CUES.finale) hey = 1;
  }

  return {
    key: CAST[i].key,
    visible,
    dropY,
    hopY: hop.y,
    squash: hitWobble(f, hitFrame) + hop.sq,
    arm,
    hey,
    eyes,
    mouth,
  };
}

/** Index of the podium the roulette light sits on, or -1. */
function litIndexAt(f, scene) {
  if (scene === 'verdict') return WINNER;
  if (scene !== 'play' || f < CUES.roulette[0]) return -1;
  const k = Math.min(CUES.roulette.length - 1, Math.floor((f - CUES.roulette[0]) / (BEAT_FRAMES / 2)));
  return k % CAST.length;
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  void ctx;
  void dt;
  const f = clamp(Math.round(Number.isFinite(frame) ? frame : 0), 0, TOTAL_FRAMES - 1);
  const t = f / NATIVE_FPS;
  const scene = sceneAt(f);
  const beatPos = f / BEAT_FRAMES;

  let punch = 0;
  for (const { f: pf, amp } of PUNCHES) {
    const age = (f - pf) / NATIVE_FPS;
    if (age >= 0 && age < 0.3) punch += amp * Math.exp(-age / 0.055);
  }
  punch = Math.min(PUNCH_CEILING, punch * params.punchGain);

  const lastCut = lastAtOrBefore(CUES.cuts, f);
  const sinceCut = lastCut < 0 ? Infinity : f - lastCut;
  const flash = sinceCut < FLASH_FRAMES ? 1 - sinceCut / FLASH_FRAMES : 0;

  const counterIdx = Math.max(0, CUES.counter.filter((c) => c <= f).length - 1);
  const counterCue = CUES.counter[counterIdx];
  const lit = litIndexAt(f, scene.id);
  const litCue = scene.id === 'play' && lit >= 0 ? lastAtOrBefore(CUES.roulette, f) : CUES.judge;
  const revealAge = Math.max(0, f - G(4));

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: t / DURATION_SEC,
      bar: Math.floor(f / BAR_FRAMES),
      beat: Math.floor(beatPos) % 4,
      beatFrac: frac(beatPos),
      scene: scene.id,
      sceneFrom: scene.from,
      ground: setColorOf(scene.id, params),
      punch,
      flash,
      cast: CAST.map((_, i) => castPose(i, f, scene.id, params)),
      title: { glyphs: CUES.titleGlyphs.map((c) => popAt(f, c, 6, 2.2)) },
      card: {
        pop: popAt(f, CUES.card, 7, 1.8),
        icon: popAt(f, CUES.cardIcon, 5, 2.4),
        arrow: popAt(f, CUES.cardArrow, 5, 2.4),
        ask: popAt(f, CUES.cardAsk, 5, 2.4),
        iconHop: hopAt(f, CUES.cardIcon, BEAT_FRAMES, 14, 0).y,
      },
      banner: popAt(f, CUES.podiums, 8, 1.6),
      plate: scene.id === 'play' ? popAt(f, CUES.podiums, 7, 1.8) : 0,
      podiums: popAt(f, CUES.podiums, 6, 1.8),
      boards: CUES.buzz.map((c) => popAt(f, c, 4, 2.0)),
      pressed: CUES.buzz.map((c) => f >= c && f < c + 5),
      lit,
      litPop: lit >= 0 ? popAt(f, litCue, 4, 2.4) : 0,
      reveal: {
        rise: easeOutCubic(clamp(revealAge / BAR_FRAMES, 0, 1)),
        scroll: revealAge * 26 + revealAge * revealAge * 0.35,
        flap: Math.sin((revealAge / BEAT_FRAMES) * Math.PI * 2),
        counter: COUNTER_STEPS[counterIdx],
        counterBump: 1 - clamp((f - counterCue) / 5, 0, 1),
        landed: f >= CUES.counter[CUES.counter.length - 1],
      },
      verdict: {
        judge: popAt(f, CUES.judge, 7, 2.2),
        burst: clamp((f - CUES.judge) / 9, 0, 1),
        stamps: CUES.stamps.map((c) => popAt(f, c, 5, 2.4)),
        confettiAge: (f - CUES.judge) / NATIVE_FPS,
        breath: Math.exp(-frac(beatPos) * 6),
      },
      dotDrift: f * 0.6,
      stripeShift: f * 3,
      rayAngle: f * 0.015,
      params,
    },
  };
}
