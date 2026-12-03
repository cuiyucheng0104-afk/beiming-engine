// bm/darkroom-double-exp data evaluator: 24fps silver-halide developer rise, dual-speed parallax, sequential viaduct lights & registration lock.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'post.craft-style-darkroom-double-exp';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  silverGrain: { type: 'number', unit: 'none', range: [0.02, 0.35], default: 0.14, coupling: 'none' },
  parallaxSpeed: { type: 'number', unit: 'none', range: [0.2, 2.5], default: 1.0, coupling: 'fps' },
  safelightGlow: { type: 'number', unit: 'none', range: [0.0, 1.0], default: 0.45, coupling: 'none' },
  lampColor: { type: 'color', unit: 'none', space: 'display', default: '#f5b855', coupling: 'view-transform' },
  paperTone: { type: 'color', unit: 'none', space: 'display', default: '#e8e3d9', coupling: 'view-transform' },
});

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const fEff = f + (Number.isFinite(dt) ? dt : 0);
  const timing = frameToTime(fEff, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;

  // Act 1 (0..3.3s): Shutter flash -> silver-halide developer rises inside hooded traveler & ridge silhouette
  const shutterFlash = smoothstep(0.0, 0.08, t) * (1 - smoothstep(0.08, 0.35, t));
  const developP = easeOutCubic(smoothstep(0.15, 2.65, t));

  // Dual-speed continuous parallax inside the matte (slow pines, faster viaduct & clouds)
  const slowParallax = t * 18 * params.parallaxSpeed;
  const fastParallax = t * 44 * params.parallaxSpeed;

  // Living organic cloak / ridge breathing wave
  const breathPhase = t * 1.45;

  // Act 2 (3.3..7.0s): Night viaduct glides across and warm tungsten lamps ignite sequentially (0..12)
  const viaductIn = easeInOutCubic(smoothstep(2.4, 4.2, t));
  const lampRevealP = easeInOutCubic(smoothstep(3.35, 6.75, t));

  // Act 3 (7.0..10.0s): Inner & outer mountain horizons lock into poetic registration by t=8.9s
  const alignP = easeOutCubic(smoothstep(6.8, 8.75, t));
  const titleDevelop = easeOutCubic(smoothstep(7.15, 8.65, t));

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      shutterFlash: clamp(shutterFlash, 0, 1),
      developP,
      slowParallax,
      fastParallax,
      breathPhase,
      viaductIn,
      lampRevealP,
      alignP,
      titleDevelop,
      params,
    },
  };
}
