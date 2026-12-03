// bm/log-scale-voyage data evaluator: 24fps continuous logarithmic zoom (10^-6m .. 10^21m) & guide rig.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'camera.craft-style-log-scale-voyage';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  minExponent: { type: 'number', unit: 'log10_m', range: [-9, -2], default: -6, coupling: 'none' },
  maxExponent: { type: 'number', unit: 'log10_m', range: [12, 24], default: 21, coupling: 'none' },
  parallaxWeight: { type: 'number', unit: 'none', range: [0.1, 1.0], default: 0.55, coupling: 'none' },
  nightBlue: { type: 'color', unit: 'none', space: 'display', default: '#0e1b38', coupling: 'view-transform' },
  sunYellow: { type: 'color', unit: 'none', space: 'display', default: '#f4c73b', coupling: 'view-transform' },
});

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = timing.t;

  // Continuous logarithmic zoom across 5 nested scales, settling cleanly by t=8.9s for poster at 9.1s!
  const voyageU = easeInOutCubic(smoothstep(0.25, 8.85, t));
  const log10Meters = lerp(params.minExponent, params.maxExponent, voyageU);

  // Normalized 0..4 stage coordinate mapping smoothly across 5 worlds:
  // 0: Cell (10^-6m), 1: Leaf (10^0m), 2: City Dome (10^4m), 3: Blue Planet (10^7m), 4: Spiral Galaxy (10^21m)
  const worldCoord = voyageU * 4.0;
  const activeWorldIdx = clamp(Math.round(worldCoord), 0, 4);

  // Guide character floating orbit, blink & smile in Act 3
  const guideBob = Math.sin(t * TAU * 0.55) * 10 * (1 - smoothstep(8.2, 9.0, t));
  const blinkCycle = (t % 3.4);
  const blink = blinkCycle > 3.18 && blinkCycle < 3.34 ? Math.sin(((blinkCycle - 3.18) / 0.16) * Math.PI) : 0;
  const smileP = easeOutCubic(smoothstep(7.2, 8.4, t));
  const sightlineDashOffset = -t * 42;

  // Title & overview lockup
  const labelWipe = easeOutCubic(smoothstep(0.15, 0.9, t));
  const overviewP = easeOutCubic(smoothstep(7.3, 8.6, t));

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      voyageU,
      log10Meters,
      worldCoord,
      activeWorldIdx,
      guideBob,
      blink,
      smileP,
      sightlineDashOffset,
      labelWipe,
      overviewP,
      params,
    },
  };
}
