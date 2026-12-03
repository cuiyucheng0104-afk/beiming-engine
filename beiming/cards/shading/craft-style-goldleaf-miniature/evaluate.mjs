// bm/goldleaf-miniature data evaluator: 30fps illuminated screen layering, lantern sweep & foil glint phase.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { easeInOutCubic, easeOutCubic, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'shading.craft-style-goldleaf-miniature';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  foilTilePx: { type: 'integer', unit: 'px', range: [12, 48], default: 24, coupling: 'resolution' },
  specularGain: { type: 'number', unit: 'none', range: [0.2, 2.0], default: 1.25, coupling: 'none' },
  lightAngleDeg: { type: 'number', unit: 'deg', range: [-180, 180], default: 32, coupling: 'none' },
  lapisColor: { type: 'color', unit: 'none', space: 'display', default: '#14254c', coupling: 'view-transform' },
  goldColor: { type: 'color', unit: 'none', space: 'display', default: '#d6a83c', coupling: 'view-transform' },
});

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = timing.t;

  // Act 1 (0..3.3s): border & mountain mineral layering reveal
  const frameReveal = easeOutCubic(smoothstep(0.0, 1.0, t));
  const mountainLayerP = easeOutCubic(smoothstep(0.35, 2.6, t));
  const pigmentStepP = easeOutCubic(smoothstep(0.9, 3.1, t));

  // Act 2 (3.3..7.0s): sweeping lantern/solar light ignites hammered gold-leaf tiles + cranes glide
  const sweepU = easeInOutCubic(smoothstep(0.4, 8.8, t));
  const angleRad = (params.lightAngleDeg * Math.PI) / 180;
  const lightX = lerp(0.14, 0.86, sweepU);
  const lightY = 0.34 + Math.sin(sweepU * Math.PI * 1.15 + angleRad * 0.25) * 0.14;
  const lightIntensity = lerp(0.45, 1.0, smoothstep(1.2, 4.4, t)) * params.specularGain;

  // Crane flight & auspicious cloud drift (settled by t=9.0s)
  const craneU = easeInOutCubic(smoothstep(2.4, 8.8, t));
  const craneWingPhase = t * TAU * 1.15;
  const cloudDrift = easeInOutCubic(smoothstep(0.0, 9.0, t)) * 68;

  // Act 3 (7.0..10.0s): pull-back to full illuminated screen & brush-wipe title/scroll lockup
  const screenPull = easeInOutCubic(smoothstep(6.6, 8.6, t));
  const titleWipe = easeOutCubic(smoothstep(7.0, 8.3, t));
  const scrollWipe = easeOutCubic(smoothstep(1.0, 2.4, t));
  const act3ScrollWipe = easeOutCubic(smoothstep(7.3, 8.5, t));

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      frameReveal,
      mountainLayerP,
      pigmentStepP,
      sweepU,
      lightX,
      lightY,
      lightIntensity,
      craneU,
      craneWingPhase,
      cloudDrift,
      screenPull,
      titleWipe,
      scrollWipe,
      act3ScrollWipe,
      params,
    },
  };
}
