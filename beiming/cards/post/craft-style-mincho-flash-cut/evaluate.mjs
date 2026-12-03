// bm/mincho-flash-cut data evaluator: 30fps BPM beat-aligned flash cuts, slam impulse & red-black inversion.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { easeOutCubic, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'post.craft-style-mincho-flash-cut';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  bpm: { type: 'number', unit: 'bpm', range: [90, 180], default: 132, coupling: 'none' },
  invertStrength: { type: 'number', unit: 'none', range: [0, 1], default: 0.85, coupling: 'none' },
  crimsonRed: { type: 'color', unit: 'none', space: 'display', default: '#c91f24', coupling: 'view-transform' },
  charcoalBlack: { type: 'color', unit: 'none', space: 'display', default: '#111114', coupling: 'view-transform' },
  paperWhite: { type: 'color', unit: 'none', space: 'display', default: '#f4efe4', coupling: 'view-transform' },
});

const FLASH_GLYPHS = ['形', '光', '墨', '帧'];

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = timing.t;

  // Beat-aligned editorial cut clock
  const beatSec = 60 / params.bpm;
  const beatFloat = t / beatSec;
  const beatIdx = Math.floor(beatFloat);
  const beatFrac = beatFloat - beatIdx;

  // Impact slam decay on the first ~18% of each beat (integer-pixel slam & micro overshoot!)
  const slamImpulse = Math.max(0, 1 - beatFrac / 0.22);
  const slamScale = 1 + slamImpulse * 0.085;
  const slamShiftPx = Math.round(slamImpulse * 10) * ((beatIdx & 1) === 0 ? 1 : -1);

  // Determine scene mode across 3 acts (settled hero poster lockup in Act 3 from t >= 7.0s!)
  let sceneMode;
  let glyphIndex = 0;
  let polarity; // 'dark' | 'light' | 'crimson'
  let invertActive = false;

  if (t < 3.3) {
    // Act 1: Sawtooth flash cuts between architectural perspective corridor & giant glyphs 形 / 光 / 墨
    const seg = beatIdx % 4;
    if (seg === 1) {
      sceneMode = 'corridor';
      polarity = 'dark';
    } else {
      sceneMode = 'glyph';
      glyphIndex = Math.min(2, Math.floor(beatIdx / 2) % 3);
      polarity = seg === 0 ? 'dark' : (seg === 2 ? 'light' : 'crimson');
    }
    invertActive = (seg === 3 && beatFrac < 0.35);
  } else if (t < 7.0) {
    // Act 2: Accelerated rhythm: 帧 slam, 9-grid architectural crop, crimson-black inversion hits!
    const fastBeat = Math.floor((t - 3.3) / (beatSec * 0.5));
    const seg = fastBeat % 5;
    if (seg === 0) {
      sceneMode = 'glyph';
      glyphIndex = 3; // 帧
      polarity = 'crimson';
      invertActive = true;
    } else if (seg === 1 || seg === 3) {
      sceneMode = 'grid9';
      polarity = seg === 1 ? 'dark' : 'light';
      invertActive = seg === 3;
    } else if (seg === 2) {
      sceneMode = 'corridor';
      polarity = 'light';
    } else {
      sceneMode = 'glyph';
      glyphIndex = fastBeat % 4;
      polarity = 'dark';
    }
  } else {
    // Act 3 (7.0..10.0s): Settled avant-garde typographic poster lockup by t=8.5s (perfect for 9.1s poster!)
    sceneMode = 'poster';
    polarity = 'dark';
    invertActive = t >= 7.0 && t < 7.18;
  }

  const corridorPush = (beatFrac * 0.5 + (t % 2.0) * 0.25);
  const posterLockP = easeOutCubic(smoothstep(7.0, 8.2, t));
  const railRevealP = easeOutCubic(smoothstep(0.15, 0.85, t));

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      beatIdx,
      beatFrac,
      slamImpulse,
      slamScale,
      slamShiftPx,
      sceneMode,
      glyph: FLASH_GLYPHS[glyphIndex] ?? '形',
      glyphIndex,
      polarity,
      invertActive,
      corridorPush,
      posterLockP,
      railRevealP,
      params,
    },
  };
}
