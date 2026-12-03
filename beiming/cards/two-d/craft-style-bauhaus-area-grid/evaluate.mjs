// bm/bauhaus-area-grid data evaluator: 30fps true-area ratios, golden/third grid rails & cycloid motion.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { easeInOutCubic, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-bauhaus-area-grid';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  ratioMode: { type: 'number', unit: 'none', range: [1.2, 2.0], default: 1.618, coupling: 'none' },
  gridBarPx: { type: 'integer', unit: 'px', range: [4, 20], default: 10, coupling: 'resolution' },
  paperColor: { type: 'color', unit: 'none', space: 'display', default: '#f3ede0', coupling: 'view-transform' },
  heroRed: { type: 'color', unit: 'none', space: 'display', default: '#cf2d24', coupling: 'view-transform' },
  fieldBlue: { type: 'color', unit: 'none', space: 'display', default: '#1c4f9c', coupling: 'view-transform' },
});

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = timing.t;
  const invRatio = 1 / params.ratioMode;

  // Construction hairlines enter first, retract cleanly from one end BEFORE Act 3 hero title locks
  const guideIn = easeOutCubic(smoothstep(0.0, 0.85, t));
  const guideRetract = easeInOutCubic(smoothstep(6.2, 7.25, t));

  // Primary structural rails keep left/center as geometric arena & right column as open cream poster zone!
  const toAct2 = easeInOutCubic(smoothstep(3.0, 4.0, t));
  const toAct3 = easeInOutCubic(smoothstep(6.4, 7.4, t));

  // railX1 separates left geometric stage from right cream poster bay (stays <= 0.56!)
  const railX1 = lerp(lerp(1 - invRatio, 0.50, toAct2), 0.56, toAct3);
  // railX2 always subdivides the LEFT geometric compartment (never crosses right text column!)
  const railX2 = lerp(lerp(0.18, 0.22, toAct2), 0.24, toAct3);
  const railY1 = lerp(lerp(invRatio, 0.56, toAct2), 0.62, toAct3);
  const railY2 = lerp(lerp(1 - invRatio, 0.24, toAct2), 0.28, toAct3);
  const barsLock = easeOutCubic(smoothstep(0.45, 1.8, t));

  // True mathematical area growth: A=1 (r), A=2 (r*sqrt(2)), A=4 (2*r)
  const areaStep1 = easeOutCubic(smoothstep(0.25, 1.3, t));
  const areaStep2 = easeInOutCubic(smoothstep(3.3, 4.6, t));
  const areaStep4 = easeInOutCubic(smoothstep(4.5, 5.8, t));
  const areaScale = lerp(1, Math.SQRT2, areaStep2) * lerp(1, Math.SQRT2, areaStep4 * 0.5);

  // Pure rolling disc travels cleanly inside the right lower rail (strictly inside poster margins!)
  const rollP = easeInOutCubic(smoothstep(3.25, 6.15, t));
  const rollDistPx = rollP * 330;
  const rollRadius = 36;
  const rollAngle = rollDistPx / rollRadius;

  // Block reveals & Act 3 poster typography baseline-slot reveals
  const blueFieldP = easeOutCubic(smoothstep(1.15, 2.35, t));
  const ochreTriP = easeOutCubic(smoothstep(1.55, 2.75, t));
  const cutoutP = easeInOutCubic(smoothstep(4.8, 6.2, t));
  const titleSlot = easeOutCubic(smoothstep(6.7, 7.45, t));
  const subSlot = easeOutCubic(smoothstep(7.0, 7.65, t));
  const legendP = easeOutCubic(smoothstep(7.7, 8.7, t));
  const compassSweep = easeInOutCubic(smoothstep(7.4, 9.3, t));

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      guideIn,
      guideRetract,
      barsLock,
      railX1,
      railX2,
      railY1,
      railY2,
      areaStep1,
      areaStep2,
      areaStep4,
      areaScale,
      rollP,
      rollDistPx,
      rollAngle,
      blueFieldP,
      ochreTriP,
      cutoutP,
      titleSlot,
      subSlot,
      legendP,
      compassSweep,
      toAct2,
      toAct3,
      params,
    },
  };
}
