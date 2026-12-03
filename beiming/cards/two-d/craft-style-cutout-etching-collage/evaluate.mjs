// bm/cutout-etching-collage data evaluator: 24fps on-twos stop-motion cutout pivots, lift shadows & slips.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { cadenceIndex, easeOutBack, easeOutCubic, lerp, quantizeFrame, smoothstep } from '../../_style-lib/noise.mjs';
import { hash2d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'two-d.craft-style-cutout-etching-collage';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  hatchDensity: { type: 'number', unit: 'none', range: [0.5, 2.0], default: 1.15, coupling: 'resolution' },
  shadowLiftPx: { type: 'number', unit: 'px', range: [2, 18], default: 8, coupling: 'resolution' },
  cadenceStep: { type: 'integer', unit: 'frames', range: [1, 3], default: 2, coupling: 'none' },
  parchmentColor: { type: 'color', unit: 'none', space: 'display', default: '#e8dcc4', coupling: 'view-transform' },
  ochreRed: { type: 'color', unit: 'none', space: 'display', default: '#b64332', coupling: 'view-transform' },
});

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const smoothTiming = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);

  // Paper cutouts animate strictly on twos (or params.cadenceStep) while camera stays smooth!
  const steppedFrame = quantizeFrame(f, params.cadenceStep);
  const stepIdx = cadenceIndex(f, params.cadenceStep);
  const ts = steppedFrame / NATIVE_FPS;

  // Act 1 (0..3.3s): Torn colored paper backdrops & antique brass telescope + celestial globe land
  const swatchIn = easeOutCubic(smoothstep(0.0, 1.3, ts));
  const telescopeIn = easeOutBack(smoothstep(0.45, 1.85, ts), 1.25);
  const globeIn = easeOutBack(smoothstep(1.35, 2.75, ts), 1.2);

  // Act 2 (3.3..7.0s): Crescent moon, Montgolfier hot-air balloon & brass-pin pointing hand enter & animate
  const moonIn = easeOutBack(smoothstep(3.0, 4.1, ts), 1.25);
  const balloonIn = easeOutCubic(smoothstep(3.5, 5.2, ts));
  const handIn = easeOutBack(smoothstep(4.6, 5.8, ts), 1.35);

  // Stop-motion hinge pivots & balloon ascent (settle cleanly by t=8.8s!)
  const activeMotion = 1 - smoothstep(7.8, 8.8, ts);
  const telescopeTilt = lerp(-0.14, 0.08, smoothstep(2.2, 7.6, ts)) + Math.sin(ts * 2.1) * 0.03 * activeMotion;
  const globeSpin = smoothstep(1.6, 8.6, ts) * 1.4;
  const balloonBob = Math.sin(ts * 2.4) * 10 * activeMotion;
  const handPivot = Math.sin(ts * 3.2) * 0.09 * activeMotion;
  const moonRock = Math.cos(ts * 1.9) * 0.06 * activeMotion;

  // Sub-pixel hand jitter ONLY while moving (zero jitter once settled!)
  const jitterX = activeMotion > 0.05 ? (hash2d(stepIdx, 11, 701) - 0.5) * 2.2 * activeMotion : 0;
  const jitterY = activeMotion > 0.05 ? (hash2d(stepIdx, 29, 919) - 0.5) * 2.2 * activeMotion : 0;

  // Act 3 (7.0..10.0s): Vintage typography paper strips & data engraving scale strip snap down
  const titleStripIn = easeOutBack(smoothstep(6.6, 7.45, ts), 1.2);
  const tagStripIn = easeOutBack(smoothstep(7.0, 7.8, ts), 1.25);
  const subStripIn = easeOutCubic(smoothstep(1.1, 2.0, ts));

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      steppedFrame,
      stepIdx,
      fps: NATIVE_FPS,
      t: smoothTiming.t,
      ts,
      u: smoothTiming.u,
      act: smoothTiming.stage.act,
      stage: smoothTiming.stage,
      swatchIn,
      telescopeIn,
      globeIn,
      moonIn,
      balloonIn,
      handIn,
      telescopeTilt,
      globeSpin,
      balloonBob,
      handPivot,
      moonRock,
      jitterX,
      jitterY,
      titleStripIn,
      tagStripIn,
      subStripIn,
      params,
    },
  };
}
