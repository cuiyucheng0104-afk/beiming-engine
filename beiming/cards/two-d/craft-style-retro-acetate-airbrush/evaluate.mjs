// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 cel-anime-80s 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/cel-anime-80s/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/retro-acetate-airbrush · data side.
// Integer-frame timeline for the 10 s demo「北冥 · 晨鲲」: a fisher girl waits in a night harbour,
// the sea lights up from below, the kun breaches, and the same harbour is repainted at dawn.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams, stageOf } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutSine, easeOutCubic, smoothstep } from '../../_style-lib/noise.mjs';

export const FPS = 24;
export const DURATION = 10;
export const TOTAL_FRAMES = FPS * DURATION;

/** Shot table in integer frames [from, to). `look` names the colour model (色指定) the shot is painted in. */
export const REELS = Object.freeze([
  Object.freeze({ id: 'harbor', from: 0, to: 79, look: 'night' }),
  Object.freeze({ id: 'gaze', from: 79, to: 125, look: 'night' }),
  Object.freeze({ id: 'breach', from: 125, to: 168, look: 'deep' }),
  Object.freeze({ id: 'dawn', from: 168, to: 240, look: 'dawn' }),
]);

/** Beat marks (integer frames). */
export const MARKS = Object.freeze({
  warmUp: 11, // CRT power-on finishes
  lineIn: 22,
  lineOut: 75,
  blink: 88, // one closed drawing held for one 8 fps beat
  eyesWide: 100, // eyes open in three 8 fps drawings
  flash: 134, // two white frames
  invert: 136, // two monochrome impact frames
  still: 138, // held painted still with a slow tilt
  rollFrom: 164, // tape tracking roll around the cut to dawn
  rollTo: 172,
  titleFrom: 182, // title flickers on at 12 fps
  sweepFrom: 196,
  glintFrom: 206,
});

/** Every string that reaches the screen. The selftest checks each glyph against the repo font subsets. */
export const SCREEN_TEXT = Object.freeze({
  waitLine: '还有6分钟',
  title: '北冥',
  clockNight: 'AM 05:54',
  clockDawn: 'AM 06:00',
});

const TITLE_BLINKS = [1, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0, 1];

function reelAt(frame) {
  for (const r of REELS) if (frame >= r.from && frame < r.to) return r;
  return REELS[REELS.length - 1];
}

/** Pure analytic evaluation: everything is a function of the integer frame, so any frame order gives the same state. */
export function evaluate(_ctx, params = {}, f = 0, _dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = clamp(Math.floor(Number.isFinite(f) ? f : 0), 0, TOTAL_FRAMES - 1);
  const t = frame / FPS;
  const stage = stageOf(t, DURATION);
  const reel = reelAt(frame);
  const local = frame - reel.from;
  const span = reel.to - reel.from;

  // Drawings change on `celFps` (twos by default); performance beats on threes; camera and light on ones.
  const celTick = Math.floor((frame * p.celFps) / FPS);
  const celT = celTick / p.celFps;
  const beatTick = Math.floor((frame * 8) / FPS);
  const flutter = celTick % 4;

  // Camera (ones).
  let camX = 0;
  let camY = 0;
  if (reel.id === 'harbor') camX = t * 17;
  else if (reel.id === 'dawn') camX = 24 + (t - REELS[3].from / FPS) * 17;
  else if (reel.id === 'gaze') camX = local * 0.6;
  else if (reel.id === 'breach') {
    if (frame >= MARKS.still) camY = 86 * (1 - easeInOutSine((frame - MARKS.still) / (reel.to - MARKS.still)));
    else camY = 86;
  }
  let shake = [0, 0];
  if (frame >= MARKS.invert && frame < MARKS.invert + 6) {
    const k = 1 - (frame - MARKS.invert) / 6;
    shake = [((frame * 37) % 7 - 3) * 2.2 * k, ((frame * 53) % 5 - 2) * 2.6 * k];
  }

  // Boat rocking (held drawings).
  const bob = Math.sin(celT * Math.PI * 0.9) * 4;
  const roll = Math.sin(celT * Math.PI * 0.9 + 0.8) * 0.025;

  // Gaze shot: blink, eyes widening in three drawings, sea glow and light bands sweeping up the held cel.
  let eyeStage = 0;
  let mouth = 'closed';
  if (reel.id === 'gaze') {
    const blinkBeat = Math.floor((MARKS.blink * 8) / FPS);
    if (beatTick === blinkBeat) eyeStage = -1;
    const wideBeat = Math.floor((MARKS.eyesWide * 8) / FPS);
    if (beatTick >= wideBeat) eyeStage = Math.min(2, 1 + (beatTick - wideBeat));
    if (eyeStage === 2) mouth = 'open';
  }
  const seaGlow = reel.id === 'gaze'
    ? smoothstep(4, span - 6, local)
    : reel.id === 'breach' ? 1 : 0;
  const bands = reel.id === 'gaze'
    ? [0, 1, 2].map((k) => {
      const v = ((local / FPS) * 0.62 + k / 3) % 1;
      return Number((1.15 - v * 1.5).toFixed(4));
    })
    : [];

  // Breach: rise on held drawings, flash, impact, painted still.
  let rise = 0;
  let impact = 'none';
  let harmony = false;
  if (reel.id === 'breach') {
    if (frame < MARKS.flash) {
      const heldLocal = Math.floor((local * p.celFps) / FPS) / p.celFps;
      rise = easeOutCubic(clamp(heldLocal / ((MARKS.flash - reel.from) / FPS), 0, 1)) * 0.62;
    } else rise = 1;
    if (frame >= MARKS.flash && frame < MARKS.invert) impact = 'flash';
    else if (frame >= MARKS.invert && frame < MARKS.still) impact = 'invert';
    harmony = frame >= MARKS.still;
  }
  const speedLines = reel.id === 'breach' && frame < MARKS.still ? smoothstep(reel.from, reel.from + 6, frame) : 0;

  // Dawn: sun climbs on ones, the far kun glides on held drawings.
  const dawnT = reel.id === 'dawn' ? (frame - REELS[3].from) / FPS : 0;
  const sunUp = reel.id === 'dawn' ? 0.35 + 0.25 * smoothstep(0, 3, dawnT) : 0;
  const kunGlide = reel.id === 'dawn' ? Math.floor(dawnT * p.celFps) / p.celFps : 0;

  // Title: flicker on at 12 fps, then a light bar sweep and a star glint.
  let titleOn = 0;
  if (frame >= MARKS.titleFrom) {
    const tick = Math.floor((frame - MARKS.titleFrom) / 2);
    titleOn = tick < TITLE_BLINKS.length ? TITLE_BLINKS[tick] : 1;
  }
  const sweep = frame >= MARKS.sweepFrom ? clamp((frame - MARKS.sweepFrom) / 16, 0, 1) : 0;
  const glint = frame >= MARKS.glintFrom ? Math.sin(clamp((frame - MARKS.glintFrom) / 14, 0, 1) * Math.PI) : 0;

  // Tape layer.
  const powerOn = clamp(frame / MARKS.warmUp, 0, 1);
  const tapeRoll = frame >= MARKS.rollFrom && frame < MARKS.rollTo ? (frame - MARKS.rollFrom + 1) / (MARKS.rollTo - MARKS.rollFrom) : 0;
  const osdOn = frame >= MARKS.warmUp && impact === 'none';
  const clock = frame < REELS[3].from ? SCREEN_TEXT.clockNight : SCREEN_TEXT.clockDawn;
  const lineOn = frame >= MARKS.lineIn && frame < MARKS.lineOut;

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/retro-acetate-airbrush', fps: FPS }),
      frame,
      t,
      u: stage.u,
      act: stage.act,
      actName: stage.name,
      params: p,
      shot: reel.id,
      look: reel.look,
      shotFrame: local,
      celTick,
      beatTick,
      flutter,
      camX,
      camY,
      shake,
      bob,
      roll,
      eyeStage,
      mouth,
      seaGlow,
      bands,
      rise,
      impact,
      harmony,
      speedLines,
      sunUp,
      kunGlide,
      titleOn,
      sweep,
      glint,
      powerOn,
      tapeRoll,
      osd: osdOn ? clock : '',
      subtitle: lineOn ? SCREEN_TEXT.waitLine : '',
      title: reel.id === 'dawn' && titleOn ? SCREEN_TEXT.title : '',
    },
  };
}
