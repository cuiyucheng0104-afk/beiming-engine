// bm/stylus-offset-sketch data evaluator: 24fps steady-line stylus progression & boustrophedon wash timing.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-stylus-offset-sketch';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  colorOffset: { type: 'number', unit: 'px', range: [2, 16], default: 7, coupling: 'resolution' },
  toothThreshold: { type: 'number', unit: 'none', range: [0.1, 0.8], default: 0.35, coupling: 'resolution' },
  coralAccent: { type: 'color', unit: 'none', space: 'display', default: '#e05844', coupling: 'view-transform' },
  canvasTint: { type: 'color', unit: 'none', space: 'display', default: '#f8f3e8', coupling: 'view-transform' },
});

export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const timing = frameToTime(f + sub, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;

  // Act 1 (0.0 - 3.3s): Construction lines -> graphite contours of kettle, V60 dripper, glass server + title
  const constructP = easeOutCubic(smoothstep(0.0, 1.0, t));
  const titleP = easeOutCubic(smoothstep(0.15, 1.25, t));
  const kettleDraw = easeInOutCubic(smoothstep(0.45, 2.05, t));
  const dripperDraw = easeInOutCubic(smoothstep(1.45, 3.25, t));

  // Act 2 (3.3 - 7.0s): Offset pastel boustrophedon washes + pouring water + extraction temp/time curve
  const washKettle = easeInOutCubic(smoothstep(3.15, 4.35, t));
  const washDripper = easeInOutCubic(smoothstep(3.95, 5.15, t));
  const pourFlow = easeInOutCubic(smoothstep(4.20, 6.40, t));
  const curveDraw = easeInOutCubic(smoothstep(4.65, 6.85, t));

  // Act 3 (7.0 - 10.0s): Flavor wheel wedges + coral annotations + stylus parks cleanly in bottom-right margin
  const wheelDraw = easeOutCubic(smoothstep(6.75, 8.15, t));
  const notesDraw = easeOutCubic(smoothstep(7.45, 8.65, t));
  const stylusExit = easeInOutCubic(smoothstep(8.35, 9.05, t));

  // Deterministic stylus hover path following active drawing focus
  let sx;
  let sy;
  if (t < 2.05) {
    sx = lerp(0.12, 0.31, kettleDraw);
    sy = lerp(0.32, 0.44, Math.sin(kettleDraw * Math.PI));
  } else if (t < 3.30) {
    sx = lerp(0.32, 0.43, dripperDraw);
    sy = lerp(0.42, 0.72, dripperDraw);
  } else if (t < 5.15) {
    // Boustrophedon (back-and-forth) shading motion over dripper/server
    const uW = clamp((t - 3.3) / 1.85, 0, 1);
    sx = 0.28 + Math.sin(uW * Math.PI * 6) * 0.11;
    sy = lerp(0.36, 0.76, uW);
  } else if (t < 6.85) {
    sx = lerp(0.55, 0.91, curveDraw);
    sy = lerp(0.44, 0.27, Math.sin(curveDraw * Math.PI * 0.8));
  } else if (t < 8.45) {
    const a = wheelDraw * Math.PI * 1.8;
    sx = 0.64 + Math.cos(a) * 0.08;
    sy = 0.76 + Math.sin(a) * 0.09;
  } else {
    sx = lerp(0.72, 0.96, stylusExit);
    sy = lerp(0.78, 0.93, stylusExit);
  }

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      constructP,
      titleP,
      kettleDraw,
      dripperDraw,
      washKettle,
      washDripper,
      pourFlow,
      curveDraw,
      wheelDraw,
      notesDraw,
      stylusExit,
      stylusX: sx,
      stylusY: sy,
      steamPhase: t * 2.2,
      params,
    },
  };
}
