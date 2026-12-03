// bm/halftone-pop-wall data evaluator: 24fps plate-by-plate registration, 2x2 stamp cadence & card flip.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutBack, easeOutCubic, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'post.craft-style-halftone-pop-wall';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  dotPitchPx: { type: 'integer', unit: 'px', range: [6, 28], default: 12, coupling: 'resolution' },
  misregPx: { type: 'number', unit: 'px', range: [0, 10], default: 3.5, coupling: 'resolution' },
  inkBlack: { type: 'color', unit: 'none', space: 'display', default: '#111214', coupling: 'view-transform' },
  popRed: { type: 'color', unit: 'none', space: 'display', default: '#e52c2b', coupling: 'view-transform' },
  popYellow: { type: 'color', unit: 'none', space: 'display', default: '#f6c91b', coupling: 'view-transform' },
  popBlue: { type: 'color', unit: 'none', space: 'display', default: '#1369c8', coupling: 'view-transform' },
});

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = timing.t;

  // Act 1 (0..3.3s): Giant halftone pull-back & sequential Y -> R -> B -> K plate registration
  const introZoom = lerp(2.2, 1.0, easeOutCubic(smoothstep(0.0, 1.35, t)));
  const plateY = easeOutBack(smoothstep(0.2, 0.95, t), 1.2);
  const plateR = easeOutBack(smoothstep(0.75, 1.5, t), 1.2);
  const plateB = easeOutBack(smoothstep(1.3, 2.05, t), 1.2);
  const plateK = easeOutBack(smoothstep(1.85, 2.55, t), 1.3);

  // Act 2 (3.3..7.0s): Stamp-multiply 2x2 grid with accelerating intervals + Panel 4 horizontal flip
  const wallBlend = easeInOutCubic(smoothstep(2.9, 3.7, t));
  const stamp1 = easeOutBack(smoothstep(3.1, 3.65, t), 1.35);
  const stamp2 = easeOutBack(smoothstep(3.85, 4.32, t), 1.35);
  const stamp3 = easeOutBack(smoothstep(4.45, 4.86, t), 1.35);
  const stamp4 = easeOutBack(smoothstep(4.95, 5.32, t), 1.35);

  // Panel 4 horizontal flip (scaleX passes through 0 at t=6.15s) to invert colorway
  const flipU = clamp((t - 5.75) / 0.8, 0, 1);
  const flipScaleX = Math.abs(Math.cos(flipU * Math.PI));
  const flipSwapped = flipU >= 0.5;

  // Vinyl spin + starburst beat pulse (settles smoothly by t=9.0s)
  const spinAngle = easeInOutCubic(smoothstep(0.0, 9.2, t)) * TAU * 2.5;
  const beatPulse = Math.pow(Math.max(0, Math.cos(t * Math.PI * 2.0)), 4) * (1 - smoothstep(8.2, 9.0, t));

  // Act 3 (7.0..10.0s): Poster header & ribbon stamp lockup
  const headerStamp = easeOutBack(smoothstep(6.8, 7.55, t), 1.25);
  const ribbonStamp = easeOutCubic(smoothstep(7.2, 8.0, t));
  const plateShiftX = params.misregPx * (1 + Math.sin(t * 1.8) * 0.22);

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      introZoom,
      plateY,
      plateR,
      plateB,
      plateK,
      wallBlend,
      stamp1,
      stamp2,
      stamp3,
      stamp4,
      flipScaleX,
      flipSwapped,
      spinAngle,
      beatPulse,
      headerStamp,
      ribbonStamp,
      plateShiftX,
      params,
    },
  };
}
