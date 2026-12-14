// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 papercut-red 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/papercut-red/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/scarlet-lattice-cut data evaluator: 24 fps, 10 s film "北冥 · 灯花引鲲".
// A red square is folded into one wedge, cut, and opened into a mirrored rosette; the table sheet peels away to a
// night harbour, the rosette is pasted on the lighthouse lantern, lit from behind, and its holes cast a patterned
// beam that calls the kun up from the sea. Figures pose on twos; camera, light, paper actions and flying scraps on ones.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import {
  cadenceIndex, clamp, easeInOutCubic, easeInOutSine, easeOutCubic, lerp, quantizeFrame, smoothstep,
} from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-scarlet-lattice-cut';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const DESIGN_W = 1280;
export const DESIGN_H = 720;
/** 144 BPM: one beat is exactly ten frames at 24 fps, an eighth note five. */
export const BEAT_FRAMES = 10;

export const PARAMS_SPEC = Object.freeze({
  foldDepth: { type: 'integer', unit: 'folds', range: [2, 4], default: 3, coupling: 'none' },
  holdFrames: { type: 'integer', unit: 'frames', range: [1, 3], default: 2, coupling: 'fps' },
  edgeWobble: { type: 'number', unit: 'none', range: [0, 2], default: 1, coupling: 'resolution' },
  heroRed: { type: 'color', unit: 'none', space: 'display', default: '#cc1f24', coupling: 'view-transform' },
  nightPaper: { type: 'color', unit: 'none', space: 'display', default: '#1d2a60', coupling: 'view-transform' },
  goldFoil: { type: 'color', unit: 'none', space: 'display', default: '#d6a845', coupling: 'view-transform' },
});

// ---------------------------------------------------------------- the sheet on the table

/** Centre of the square sheet and half its side, in design px; the rosette radius equals the half side. */
export const SHEET = Object.freeze({ cx: 640, cy: 372, half: 270 });

/** Wedge angle after `depth` folds: every fold halves the sector, so the opened rosette has 2^depth copies. */
export function wedgeAngle(depth) {
  return (Math.PI * 2) / (2 ** depth);
}

/** Point at radius r (1 = sheet half side) and fraction q of the wedge angle; φ runs clockwise from straight up. */
export function wedgePoint(r, q, alpha) {
  const phi = q * alpha;
  return [r * Math.sin(phi), -r * Math.cos(phi)];
}

/** Where the scissors stop for each cut, in wedge (r, q). Index i is the i-th snip; comp.mjs draws the same order. */
export const CUT_PLAN = Object.freeze([
  Object.freeze({ id: 'heart-petal', r: 0.1, q: 0.5 }),
  Object.freeze({ id: 'fold-dots', r: 0.19, q: 0.08 }),
  Object.freeze({ id: 'inner-saw', r: 0.235, q: 0.5 }),
  Object.freeze({ id: 'wave-row-a', r: 0.31, q: 0.5 }),
  Object.freeze({ id: 'wave-row-b', r: 0.4, q: 0.35 }),
  Object.freeze({ id: 'kun-band', r: 0.61, q: 0.55 }),
  Object.freeze({ id: 'kun-detail', r: 0.62, q: 0.3 }),
  Object.freeze({ id: 'swirl', r: 0.835, q: 0.5 }),
  Object.freeze({ id: 'leaf-slits', r: 0.83, q: 0.2 }),
  Object.freeze({ id: 'edge-crescents', r: 0.82, q: 0.06 }),
  Object.freeze({ id: 'outer-saw', r: 0.91, q: 0.6 }),
  Object.freeze({ id: 'scallop-edge', r: 0.97, q: 0.85 }),
]);

// ---------------------------------------------------------------- timeline (integer frames, 24 fps)

export const TL = Object.freeze({
  foldSpan: Object.freeze([4, 38]),
  cutStart: 40,
  snipEvery: 2,
  offcutDrop: Object.freeze([64, 74]),
  unfoldSpan: Object.freeze([70, 90]),
  bloom: 91,
  lift: Object.freeze([98, 102]),
  peel: Object.freeze([102, 114]),
  fly: Object.freeze([114, 128]),
  lampOn: 130,
  beamSweep: Object.freeze([134, 158]),
  kun: Object.freeze({ f0: 158, f1: 230 }),
  title: 196,
  glint: Object.freeze([204, 236]),
  pushIn: Object.freeze([140, 240]),
});

export const SNIP_FRAMES = Object.freeze(CUT_PLAN.map((_, i) => TL.cutStart + TL.snipEvery * (i + 1)));
const SPAN_GAP = 2;

/** Sub-windows of one span split evenly over n actions with a small gap between them. */
export function splitSpan([a, b], n, gap = SPAN_GAP) {
  const len = (b - a + gap) / n - gap;
  return Array.from({ length: n }, (_, i) => [a + i * (len + gap), a + i * (len + gap) + len]);
}

/** Lighthouse lantern window centre (design px, harbour space) and the rosette radius once pasted there. */
export const LANTERN = Object.freeze({ x: 1010, y: 217, hole: 40, rosette: 35 });
/** The kun's ballistic leap: out of the near sea, over, and back in. */
export const KUN_ARC = Object.freeze({ x0: 262, x1: 800, yWater: 694, yPeak: 236 });

/** Kun position along its leap for a (possibly stepped) frame value. */
export function kunAt(fk) {
  const u = (fk - TL.kun.f0) / (TL.kun.f1 - TL.kun.f0);
  const h = KUN_ARC.yWater - KUN_ARC.yPeak;
  const x = lerp(KUN_ARC.x0, KUN_ARC.x1, u);
  const y = KUN_ARC.yWater - 4 * h * u * (1 - u);
  const rot = Math.atan2(-4 * h * (1 - 2 * u), KUN_ARC.x1 - KUN_ARC.x0);
  return { u, x, y, rot };
}

// ---------------------------------------------------------------- per-shot state

function foldState(f, depth) {
  const wins = splitSpan(TL.foldSpan, depth);
  let done = 0;
  let active = null;
  for (let i = 0; i < wins.length; i++) {
    const [a, b] = wins[i];
    if (f >= b) done = i + 1;
    else if (f >= a) active = { k: i + 1, theta: Math.PI * easeInOutSine((f - a) / (b - a)) };
  }
  const crease = wins.some(([, b]) => f >= b && f < b + 2);
  return { done, active, crease };
}

function unfoldState(f, depth) {
  const wins = splitSpan(TL.unfoldSpan, depth);
  let opened = 0;
  let active = null;
  for (let i = 0; i < wins.length; i++) {
    const [a, b] = wins[i];
    if (f >= b) opened = i + 1;
    else if (f >= a) {
      // "pa!": the flap leaves the stack fast and lands flat with ease-out.
      active = { j: i + 1, theta: Math.PI * (1 - easeOutCubic((f - a) / (b - a))) };
    }
  }
  return { opened, active };
}

const CUT_ENTRY = Object.freeze({ r: 1.55, q: 1.6 });
const CUT_EXIT = Object.freeze({ r: 1.7, q: 2.2 });

function cutState(f, alpha) {
  const toScreen = (w) => {
    const [x, y] = wedgePoint(w.r, w.q, alpha);
    return [SHEET.cx + x * SHEET.half, SHEET.cy + y * SHEET.half];
  };
  const pts = CUT_PLAN.map(toScreen);
  const first = SNIP_FRAMES[0];
  const last = SNIP_FRAMES[SNIP_FRAMES.length - 1];
  const done = SNIP_FRAMES.filter((sf) => f >= sf).length;
  let tip;
  let from;
  let to;
  if (f < first) {
    const e = easeInOutSine(clamp((f - (first - 4)) / 4, 0, 1));
    from = toScreen(CUT_ENTRY);
    to = pts[0];
    tip = [lerp(from[0], to[0], e), lerp(from[1], to[1], e)];
  } else if (f >= last) {
    const e = easeInOutSine(clamp((f - last) / 6, 0, 1));
    from = pts[pts.length - 1];
    to = toScreen(CUT_EXIT);
    tip = [lerp(from[0], to[0], e), lerp(from[1], to[1], e)];
  } else {
    const i = done;
    from = pts[i - 1];
    to = pts[i];
    const e = easeInOutSine((f - SNIP_FRAMES[i - 1]) / TL.snipEvery);
    tip = [lerp(from[0], to[0], e), lerp(from[1], to[1], e)];
  }
  const heading = Math.atan2(to[1] - from[1], to[0] - from[0]);
  // Blades shut on every snip frame and open in between: one snip per eighth of a beat.
  const open = f >= first && f < last + 1 ? ((f - first) % TL.snipEvery === 0 ? 0.05 : 0.42) : 0.3;
  const visible = f >= first - 4 && f < last + 7;
  return { done, tip, heading, open, visible, waypoints: pts };
}

function tableCamera(f, cut) {
  const wedgeC = [SHEET.cx + 0.33 * SHEET.half, SHEET.cy - 0.62 * SHEET.half];
  if (f < TL.foldSpan[1]) {
    const e = smoothstep(TL.foldSpan[0], TL.foldSpan[1], f);
    return { cx: lerp(SHEET.cx, wedgeC[0] - 40, e * 0.6), cy: lerp(SHEET.cy - 12, wedgeC[1] + 50, e * 0.6), zoom: lerp(1.0, 1.18, e) };
  }
  if (f < TL.unfoldSpan[0]) {
    const e = easeInOutSine(clamp((f - TL.foldSpan[1]) / 8, 0, 1));
    const base0 = [lerp(SHEET.cx, wedgeC[0] - 40, 0.6), lerp(SHEET.cy - 12, wedgeC[1] + 50, 0.6)];
    const follow = 0.3 * (1 - smoothstep(SNIP_FRAMES[SNIP_FRAMES.length - 1], TL.unfoldSpan[0] - 1, f));
    const tx = wedgeC[0] + (cut.tip[0] - wedgeC[0]) * follow;
    const ty = wedgeC[1] + (cut.tip[1] - wedgeC[1]) * follow;
    return { cx: lerp(base0[0], tx, e), cy: lerp(base0[1], ty, e), zoom: lerp(1.18, 1.55, e) };
  }
  const e = easeInOutCubic(clamp((f - TL.unfoldSpan[0]) / (TL.unfoldSpan[1] - TL.unfoldSpan[0] + 2), 0, 1));
  return { cx: lerp(wedgeC[0], SHEET.cx, e), cy: lerp(wedgeC[1], SHEET.cy - 10, e), zoom: lerp(1.55, 1.12, e) };
}

function harbourCamera(f) {
  const e = easeInOutSine(clamp((f - TL.pushIn[0]) / (TL.pushIn[1] - TL.pushIn[0]), 0, 1));
  return { scale: 1 + 0.055 * e, panX: -34 * e, panY: 6 * e };
}

/** Lamp strength on ones: a match-strike stutter, then a steady flame with a slow breath. */
export function lampAt(f) {
  if (f < TL.lampOn) return 0;
  const stutter = [0.35, 0.08, 0.7, 0.45, 0.95];
  const i = f - TL.lampOn;
  if (i < stutter.length) return stutter[i];
  return 0.93 + 0.07 * Math.sin((f - TL.lampOn) * 0.21);
}

function beamTarget(f) {
  const [a, b] = TL.beamSweep;
  if (f < a) return [900, 590];
  if (f < b) {
    const e = easeInOutSine((f - a) / (b - a));
    return [lerp(900, 300, e), lerp(590, 632, e)];
  }
  const kf = Math.min(f - 3, TL.kun.f1 - 4);
  if (f < TL.kun.f1 - 2) {
    const k = kunAt(Math.max(TL.kun.f0, kf));
    const settle = smoothstep(b, b + 8, f);
    return [lerp(300, k.x + 20, settle), lerp(632, Math.min(k.y, 640), settle)];
  }
  const k = kunAt(TL.kun.f1 - 4);
  const e = smoothstep(TL.kun.f1 - 2, TL.kun.f1 + 8, f);
  return [lerp(k.x + 20, 790, e), lerp(Math.min(k.y, 640), 646, e)];
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Math.max(0, Number.isFinite(frame) ? Math.floor(frame) : 0);
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = f / NATIVE_FPS;
  const depth = params.foldDepth;
  const alpha = wedgeAngle(depth);

  // Figures pose on twos (twelve poses a second); everything else below runs on ones.
  const stepFrame = quantizeFrame(f, params.holdFrames);
  const stepIdx = cadenceIndex(f, params.holdFrames);
  const ts = stepFrame / NATIVE_FPS;

  const scene = f < TL.peel[0] ? 'table' : 'harbour';
  const fold = foldState(f, depth);
  const unfold = unfoldState(f, depth);
  const cut = cutState(f, alpha);
  const offcut = clamp((f - TL.offcutDrop[0]) / (TL.offcutDrop[1] - TL.offcutDrop[0]), 0, 1);

  // Rosette pop on the downbeat after the last unfold: one big step, one small, then rest.
  const bloomStep = f - TL.bloom;
  const bloomScale = bloomStep === 0 ? 1.1 : bloomStep === 1 ? 1.04 : 1;
  const flash = bloomStep >= 0 && bloomStep < 3 ? 0.3 * (1 - bloomStep / 3) : 0;
  const spin = f >= TL.bloom ? 0.05 * (f - TL.bloom) / NATIVE_FPS : 0;
  const lift = smoothstep(TL.lift[0], TL.lift[1], f) * (1 - smoothstep(TL.fly[0], TL.fly[1], f));
  const peel = f >= TL.peel[0] && f < TL.peel[1] ? easeInOutSine((f - TL.peel[0] + 1) / (TL.peel[1] - TL.peel[0])) : f >= TL.peel[1] ? 1 : 0;
  const fly = easeInOutCubic(clamp((f - TL.fly[0]) / (TL.fly[1] - TL.fly[0]), 0, 1));
  const stick = f === TL.fly[1] || f === TL.fly[1] + 1 ? 1.15 : 1;

  const lamp = lampAt(f);
  const kunVisible = f >= TL.kun.f0 && f < TL.kun.f1 + 4;
  const kun = kunAt(clamp(quantizeFrame(f, params.holdFrames), TL.kun.f0, TL.kun.f1 + 4));
  const titleStep = f < TL.title ? 0 : f < TL.title + 2 ? 1 : 2;
  const gold = titleStep === 0 ? 0 : 1;

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stepFrame,
      stepIdx,
      ts,
      scene,
      depth,
      alpha,
      fold,
      unfold,
      cut: { done: cut.done, tip: cut.tip, heading: cut.heading, open: cut.open, visible: cut.visible },
      offcut,
      tableCam: tableCamera(f, cut),
      bloomScale,
      flash,
      spin,
      lift,
      peel,
      fly,
      stick,
      harbourCam: harbourCamera(f),
      lamp,
      beam: lamp > 0 ? beamTarget(f) : null,
      kun: kunVisible ? {
        x: kun.x,
        y: kun.y,
        rot: kun.rot,
        u: kun.u,
        tail: Math.sin(ts * 5.2) * 0.32,
        fin: Math.sin(ts * 5.2 + 1.1) * 0.28,
        eye: kun.u > 0.78 ? 'shut' : 'open',
      } : null,
      boat: { x: lerp(700, 792, t / DURATION_SEC), y: 512 + Math.sin(ts * 3.1) * 2.5, tilt: Math.sin(ts * 2.4) * 0.045 },
      seaDrift: Math.sin(t * 0.9) * 9,
      titleStep,
      gold,
      glint: smoothstep(TL.glint[0], TL.glint[1], f),
      params,
    },
  };
}
