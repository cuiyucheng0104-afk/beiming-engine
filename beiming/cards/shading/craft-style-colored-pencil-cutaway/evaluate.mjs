// bm/colored-pencil-cutaway data evaluator: 24fps 3-act cutaway progression & 1-on-2 boil cadence.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { cadenceIndex, clamp, easeInOutCubic, easeOutCubic, lerp, quantizeFrame, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'shading.craft-style-colored-pencil-cutaway';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  paperGrain: { type: 'number', unit: 'none', range: [0.05, 0.45], default: 0.22, coupling: 'resolution' },
  hatchDensity: { type: 'number', unit: 'none', range: [0.4, 2.0], default: 1.0, coupling: 'resolution' },
  cadenceStep: { type: 'integer', unit: 'frame', range: [1, 4], default: 2, coupling: 'fps' },
  paperTint: { type: 'color', unit: 'none', space: 'display', default: '#f4eee1', coupling: 'view-transform' },
  accentAmber: { type: 'color', unit: 'none', space: 'display', default: '#d89224', coupling: 'view-transform' },
});

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = timing.t;
  const heldFrame = quantizeFrame(Math.max(0, Math.floor(f)), params.cadenceStep);
  const heldT = heldFrame / NATIVE_FPS;
  const boilPhase = cadenceIndex(Math.max(0, Math.floor(f)), params.cadenceStep) % 3;

  // Progressive drawing reveals: trunk & branches finish early so leaves never detach!
  const skyDraw = easeOutCubic(smoothstep(0.0, 1.05, t));
  const trunkDraw = easeOutCubic(smoothstep(0.0, 0.78, t));
  const leafBloom = easeOutCubic(smoothstep(0.45, 2.05, t));
  const strataDraw = easeInOutCubic(smoothstep(0.0, 2.35, t));
  const rootGrowth = easeInOutCubic(smoothstep(0.65, 3.85, t));
  const hyphaeSpread = easeInOutCubic(smoothstep(2.65, 5.45, t));
  const waterPulse = clamp((t - 2.4) / 7.6, 0, 1);

  // Hand-drawn botanical magnifying lens enters Act 2, inspects junction, settles gracefully in Act 3
  const lensReveal = easeOutCubic(smoothstep(4.0, 5.0, t));
  const lensFill = easeInOutCubic(smoothstep(4.45, 5.65, t));
  const lensGlide = easeInOutCubic(smoothstep(4.2, 7.1, t));
  const lensDrift = Math.sin(clamp((t - 7.1) / 2.9, 0, 1) * Math.PI) * 0.018;
  const lensX = lerp(0.55, 0.28, lensGlide) - lensDrift;
  const lensY = lerp(0.71, 0.62, lensGlide) + lensDrift * 0.6;

  // Sequential Act 3 botanical specimen labels & title card so t=7.6s vs t=9.2s evolve cleanly
  const titleReveal = easeOutCubic(smoothstep(6.7, 7.65, t));
  const label1 = easeOutCubic(smoothstep(6.85, 7.55, t));
  const label2 = easeOutCubic(smoothstep(7.45, 8.20, t));
  const label3 = easeOutCubic(smoothstep(8.05, 8.85, t));

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      heldFrame,
      heldT,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      boilPhase,
      leafSway: Math.sin(heldT * 2.5) * 0.05,
      skyDraw,
      trunkDraw,
      leafBloom,
      strataDraw,
      rootGrowth,
      hyphaeSpread,
      waterPulse,
      lensReveal,
      lensFill,
      lensX,
      lensY,
      titleReveal,
      label1,
      label2,
      label3,
      params,
    },
  };
}
