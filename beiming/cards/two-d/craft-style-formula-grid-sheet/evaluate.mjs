// bm/formula-grid-sheet data evaluator: 24fps prefix-sum variable columns, discrete cursor hops, formula typing & heatwave ripples.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-formula-grid-sheet';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  waveSpeed: { type: 'number', unit: 'none', range: [0.3, 3.0], default: 1.0, coupling: 'fps' },
  cols: { type: 'integer', unit: 'cells', range: [10, 20], default: 16, coupling: 'resolution' },
  emeraldColor: { type: 'color', unit: 'none', space: 'display', default: '#2aa876', coupling: 'view-transform' },
  amberColor: { type: 'color', unit: 'none', space: 'display', default: '#e5a324', coupling: 'view-transform' },
  coralColor: { type: 'color', unit: 'none', space: 'display', default: '#d9503b', coupling: 'view-transform' },
});

const FORMULA_ACT1 = '=SIN(ROW()*0.4+COL()*0.3)*SCALE';
const FORMULA_ACT2 = '=SORT(A1:P18, WAVE_SCORE, 1)';
const FORMULA_ACT3 = '=MATRIX_HERO(A1:P18, "HEATWAVE")';

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const fEff = f + (Number.isFinite(dt) ? dt : 0);
  const timing = frameToTime(fEff, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;

  // Act 1 (0..3.3s): Type formula into formula bar -> Enter at t=1.45s -> radial heatwave ripple expands!
  const typeP = clamp(t / 1.35, 0, 1);
  const rippleRadius = t < 1.4 ? 0 : easeOutCubic(smoothstep(1.4, 3.25, t)) * 24;
  const enterFlash = smoothstep(1.38, 1.44, t) * (1 - smoothstep(1.48, 1.72, t));

  // Act 2 (3.3..7.0s): Hidden column I un-hides via prefix-sum width expansion + discrete cell-hop sort/reorder!
  const unhideColI = easeInOutCubic(smoothstep(3.35, 4.15, t));
  const sortStep = clamp(Math.floor(smoothstep(4.2, 6.7, t) * 8), 0, 8);
  const sortP = sortStep / 8;

  // Act 3 (7.0..10.0s): Merged title & metrics blocks + bottom-left cell comment settle by t=8.8s
  const heroMergeP = easeOutCubic(smoothstep(7.05, 8.25, t));
  const commentIn = easeOutCubic(smoothstep(7.45, 8.35, t));

  // Strictly discrete integer cell-hop cursor (never sub-cell smooth slide!)
  const hopIdx = Math.floor(t * 2.4);
  const pathCols = [2, 3, 5, 7, 8, 10, 12, 11, 9, 8, 6, 4, 3, 2, 7, 8, 9, 9, 9, 9, 9, 9, 9, 9, 9];
  const pathRows = [3, 3, 5, 7, 8, 8, 6, 9, 11, 10, 8, 6, 4, 2, 7, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8];
  const cursorCol = Math.min(params.cols - 1, pathCols[Math.min(pathCols.length - 1, hopIdx)]);
  const cursorRow = pathRows[Math.min(pathRows.length - 1, hopIdx)];

  let formulaText;
  if (t < 3.35) {
    formulaText = FORMULA_ACT1.slice(0, Math.max(1, Math.ceil(FORMULA_ACT1.length * typeP)));
  } else if (t < 7.05) {
    const p2 = clamp((t - 3.35) / 0.85, 0, 1);
    formulaText = FORMULA_ACT2.slice(0, Math.max(1, Math.ceil(FORMULA_ACT2.length * p2)));
  } else {
    const p3 = clamp((t - 7.05) / 0.75, 0, 1);
    formulaText = FORMULA_ACT3.slice(0, Math.max(1, Math.ceil(FORMULA_ACT3.length * p3)));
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
      wavePhase: t * 2.4 * params.waveSpeed,
      rippleRadius,
      enterFlash: clamp(enterFlash, 0, 1),
      unhideColI,
      sortStep,
      sortP,
      heroMergeP,
      commentIn,
      cursorCol,
      cursorRow,
      formulaText,
      params,
    },
  };
}
