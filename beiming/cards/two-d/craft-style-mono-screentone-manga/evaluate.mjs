// bm/mono-screentone-manga data evaluator: 30fps R->L panel ink-wipes, boilHz cadence & vermilion slash beat.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutBack, easeOutCubic, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-mono-screentone-manga';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  dotCellPx: { type: 'integer', unit: 'px', range: [3, 12], default: 7, coupling: 'resolution' },
  boilHz: { type: 'integer', unit: 'Hz', range: [4, 15], default: 10, coupling: 'fps' },
  inkColor: { type: 'color', unit: 'none', space: 'display', default: '#121215', coupling: 'view-transform' },
  paperColor: { type: 'color', unit: 'none', space: 'display', default: '#f6f2e8', coupling: 'view-transform' },
  accentColor: { type: 'color', unit: 'none', space: 'display', default: '#d9261c', coupling: 'view-transform' },
});

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = timing.t;

  // Boil cadence freezes during Act 3 "Ma" (stillness event after 7.5s)
  const freezeStillness = t >= 7.5;
  const boilTick = freezeStillness ? 0 : Math.floor(t * params.boilHz);

  // Crisp rapid right-to-left manga panel ink-wipes (already lively at t=0.8s, all 3 full by t=2.1s!)
  const panel1Wipe = easeOutCubic(smoothstep(0.0, 0.50, t));
  const panel2Wipe = easeOutCubic(smoothstep(0.35, 1.15, t));
  const panel3Wipe = easeOutCubic(smoothstep(1.15, 2.05, t));

  // Act 2 tension -> 2-frame inverted impact flash (4.58-4.67s) -> full double-page breakout slash
  const tensionP = easeInOutCubic(smoothstep(3.15, 4.55, t));
  const impactFlash = t >= 4.58 && t <= 4.67;
  const spreadOpen = easeOutCubic(smoothstep(4.65, 5.15, t));
  const slashDraw = easeOutCubic(smoothstep(4.68, 5.42, t));
  const slashRetract = easeInOutCubic(smoothstep(7.2, 8.75, t));
  const sfxSlam = easeOutBack(smoothstep(4.95, 5.45, t), 1.6);

  const sinceImpact = Math.max(0, t - 4.65);
  const shakeAmp = t >= 4.65 && t < 5.55 ? Math.exp(-sinceImpact * 7.5) * 14 : 0;

  // Act 3 calm aftermath ("间") + sequential vertical narration plaque & crimson seal stamp!
  const aftermathP = easeInOutCubic(smoothstep(6.70, 7.60, t));
  const plaqueWipe = easeOutCubic(smoothstep(6.95, 7.70, t));
  const plaqueCol2 = easeOutCubic(smoothstep(7.70, 8.35, t));
  const sealStamp = easeOutBack(smoothstep(8.35, 8.85, t), 1.8);
  const sheathGlint = smoothstep(8.1, 8.65, t) * (1 - smoothstep(8.85, 9.5, t));

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      boilTick,
      freezeStillness,
      panel1Wipe,
      panel2Wipe,
      panel3Wipe,
      tensionP,
      impactFlash,
      spreadOpen,
      slashDraw,
      slashRetract,
      sfxSlam: clamp(sfxSlam, 0, 1.25),
      shakeAmp,
      aftermathP,
      plaqueWipe,
      plaqueCol2,
      sealStamp: clamp(sealStamp, 0, 1.2),
      sheathGlint,
      params,
    },
  };
}
