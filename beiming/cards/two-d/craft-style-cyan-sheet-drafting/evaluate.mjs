// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 blueprint 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/blueprint/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/cyan-sheet-drafting data evaluator.
// One cyanotype drawing sheet on a dark table, read shot by shot: a harbour light is drafted layer by layer on a
// 120 BPM grid (12 frames per beat at 24 fps, on ones), the elevation turns oblique, the beam-sector symbol becomes
// real light that finds a fishing boat, and a single red seal lands on the title block.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-cyan-sheet-drafting';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const TOTAL_FRAMES = NATIVE_FPS * DURATION_SEC;
/** Frames per beat: 120 BPM on ones at 24 fps. Every layer start and every cut sits on this grid. */
export const BEAT = 12;

export const PARAMS_SPEC = Object.freeze({
  paperBlue: { type: 'color', unit: 'none', space: 'display', default: '#224A8D', coupling: 'view-transform' },
  lineGlow: { type: 'number', unit: 'none', range: [0, 1], default: 0.45, coupling: 'none' },
  weightExponent: { type: 'number', unit: 'none', range: [0.4, 0.9], default: 0.6, coupling: 'resolution' },
  obliqueDepth: { type: 'number', unit: 'none', range: [0.2, 0.7], default: 0.5, coupling: 'none' },
  sealColor: { type: 'color', unit: 'none', space: 'display', default: '#B8352B', coupling: 'view-transform' },
});

const beat = (n) => n * BEAT;

/** Sheet geometry in sheet units (su). y grows downward. */
export const LAYOUT = Object.freeze({
  sheet: Object.freeze({ w: 2600, h: 1500 }),
  axisX: 640,
  seaY: 1150,
  lens: Object.freeze([640, 466]),
  boat: Object.freeze({ x: 1680, mastX: 1720, target: Object.freeze([1712, 1062]) }),
  titleBlock: Object.freeze({ x0: 1880, y0: 1200, x1: 2540, y1: 1440 }),
  seal: Object.freeze({ cx: 2462, cy: 1390, w: 84, h: 136, tilt: -0.07 }),
  symbolAngleDeg: -12,
  beamHalfDeg: 7,
  symbolLen: 560,
});

/** Layer schedule [startFrame, durationFrames]. Drafting layers start on beats. */
export const SCHEDULE = Object.freeze({
  settle: [0, 8],
  header: [3, 24],
  headerSub: [20, 12],
  datum: [beat(1), 10],
  outline: [beat(3), 10],
  detail: [beat(4), 10],
  hatch: [beat(5), 10],
  tbValues: [beat(5), 14],
  phantomBoat: [beat(5) + 4, 8],
  dims: [beat(6), 10],
  balloons: [beat(7), 10],
  labels: [beat(8), 10],
  note1Sheet: [beat(8) + 2, 10],
  figLabel: [beat(8) + 2, 10],
  oblique: [beat(9), 16],
  figStrike: [beat(10), 4],
  figRewrite: [beat(10) + 3, 9],
  symbol: [beat(11), 10],
  beamBirth: [beat(12), 6],
  sweep: [beat(12) + 3, beat(14) - beat(12) - 3],
  found: [beat(14), 9],
  distDim: [beat(14) + 4, 12],
  note2Sheet: [beat(15) + 2, 10],
  seal: [beat(18) - 6, 6],
  drawnBy: [beat(18) + 4, 14],
});

/** The drafting order of the main figure, one layer per beat. */
export const DRAFTING_ORDER = Object.freeze(['datum', 'outline', 'detail', 'hatch', 'dims', 'balloons', 'labels']);

/** Camera keys per shot: [frame, cx, cy, zoom] in sheet units; zoom = screen px per su at 1280 px wide. */
export const SHOTS = Object.freeze([
  { id: 'sheet', from: 0, to: beat(3), keys: [[0, 1300, 750, 0.455], [beat(3), 1300, 742, 0.47]] },
  { id: 'drafting', from: beat(3), to: beat(9), keys: [[beat(3), 905, 790, 0.78], [beat(9), 935, 770, 0.85]] },
  { id: 'oblique', from: beat(9), to: beat(11), keys: [[beat(9), 1060, 830, 0.62], [beat(11), 1050, 826, 0.64]] },
  {
    id: 'beam',
    from: beat(11),
    to: beat(17),
    keys: [[beat(11), 760, 540, 1.12], [beat(12), 768, 536, 1.13], [beat(15), 1400, 950, 0.92], [beat(17), 1430, 968, 0.95]],
  },
  {
    id: 'verdict',
    from: beat(17),
    to: TOTAL_FRAMES,
    keys: [[beat(17), 1300, 750, 0.455], [beat(18) + 3, 1300, 752, 0.46], [TOTAL_FRAMES, 1530, 900, 0.6]],
  },
]);
export const CUTS = Object.freeze(SHOTS.slice(1).map((s) => s.from));

/** Drawing notes shown over empty sky, one per shot; box = top-left corner as fractions of the frame. */
export const NOTES = Object.freeze([
  { id: 1, text: '远洋导航', from: 50, to: beat(9) - 1, box: [0.665, 0.095] },
  { id: 2, text: '距 23km', from: beat(14) + 4, to: beat(17) - 1, box: [0.62, 0.085] },
]);
/** Frames a note needs to letter itself on (about a third of a second). */
export const NOTE_WRITE_FRAMES = 8;

export const DIM_VALUES = Object.freeze({ height: 42.0, focal: 38.5, distance: 23 });

const BUMPS = Object.freeze([[SCHEDULE.settle[0] + SCHEDULE.settle[1], 3.2], [SCHEDULE.seal[0] + SCHEDULE.seal[1], 5.5]]);

export function progress(f, [start, dur]) {
  return clamp((f - start) / Math.max(1, dur), 0, 1);
}

export function shotAt(f) {
  for (const s of SHOTS) if (f >= s.from && f < s.to) return s;
  return SHOTS[SHOTS.length - 1];
}

/** Camera for a (possibly fractional) frame: eased between the keys of the current shot, hard switch at cuts. */
export function cameraAt(f) {
  const shot = shotAt(f);
  const keys = shot.keys;
  let k = 0;
  while (k < keys.length - 2 && f >= keys[k + 1][0]) k++;
  const [f0, x0, y0, z0] = keys[k];
  const [f1, x1, y1, z1] = keys[k + 1];
  const e = smoothstep(0, 1, (f - f0) / Math.max(1, f1 - f0));
  return { shot: shot.id, cx: lerp(x0, x1, e), cy: lerp(y0, y1, e), zoom: lerp(z0, z1, e) };
}

/** Small physical bumps (paper slap, seal thump) in screen px at 1280 wide. */
export function bumpAt(f) {
  let bx = 0;
  let by = 0;
  for (const [f0, amp] of BUMPS) {
    const a = f - f0;
    if (a < 0 || a > 10) continue;
    const env = amp * Math.exp(-a / 2.2);
    by += env * Math.sin(a * 2.4 + 0.6);
    bx += env * 0.35 * Math.sin(a * 3.1);
  }
  return { bx, by };
}

export function beamAimDeg() {
  const [lx, ly] = LAYOUT.lens;
  const [tx, ty] = LAYOUT.boat.target;
  return (Math.atan2(ty - ly, tx - lx) * 180) / Math.PI;
}

export function beamReach() {
  const [lx, ly] = LAYOUT.lens;
  const [tx, ty] = LAYOUT.boat.target;
  return Math.hypot(tx - lx, ty - ly) + 90;
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f0 = Number.isFinite(frame) ? frame : 0;
  const f = clamp(f0 + (Number.isFinite(dt) ? dt : 0), 0, TOTAL_FRAMES);
  const timing = frameToTime(f, NATIVE_FPS, DURATION_SEC);

  const p = {};
  for (const [name, span] of Object.entries(SCHEDULE)) p[name] = progress(f, span);

  const settle = easeOutCubic(p.settle);
  const sheetPose = {
    dx: lerp(-46, 0, settle),
    dy: lerp(-30, 0, settle),
    rot: lerp(-0.012, 0, settle),
    scale: lerp(1.025, 1, settle),
  };

  const birth = easeOutCubic(p.beamBirth);
  const sweep = easeInOutCubic(p.sweep);
  const beam = {
    on: birth,
    angleDeg: lerp(LAYOUT.symbolAngleDeg, beamAimDeg(), sweep),
    length: lerp(LAYOUT.symbolLen, beamReach(), sweep) * birth,
    halfDeg: LAYOUT.beamHalfDeg,
  };

  const sealIn = p.seal;
  const seal = {
    alpha: smoothstep(0, 0.35, sealIn),
    scale: lerp(1.45, 1, easeOutCubic(sealIn)),
    landed: sealIn >= 1,
  };

  const notes = NOTES
    .filter((n) => f >= n.from && f <= n.to)
    .map((n) => ({
      id: n.id,
      text: n.text,
      box: n.box,
      write: clamp((f - n.from) / NOTE_WRITE_FRAMES, 0, 1),
      alpha: Math.min(clamp((f - n.from) / 3, 0, 1), clamp((n.to - f) / 3, 0, 1)),
    }));

  const cam = cameraAt(f);
  const { bx, by } = bumpAt(f);

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f0,
      f,
      fps: NATIVE_FPS,
      t: timing.t,
      u: timing.u,
      act: timing.stage.act,
      beatIndex: Math.floor(f / BEAT),
      shot: cam.shot,
      cam: { cx: cam.cx, cy: cam.cy, zoom: cam.zoom, bx, by },
      sheetPose,
      p,
      oblique: params.obliqueDepth * easeInOutCubic(p.oblique),
      dims: {
        height: Math.round(DIM_VALUES.height * easeOutCubic(p.dims) * 10) / 10,
        focal: Math.round(DIM_VALUES.focal * easeOutCubic(p.dims) * 10) / 10,
        distance: Math.round(DIM_VALUES.distance * easeOutCubic(p.distDim)),
      },
      beam,
      symbolAlpha: 1 - 0.7 * birth,
      found: easeOutCubic(p.found),
      seal,
      notes,
      params,
    },
  };
}
