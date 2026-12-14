// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 silkscreen-poster 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/silkscreen-poster/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/stencil-layer-landscape data evaluator: 24 fps, 120 BPM, ten-second stencil print "北冥 · 远航".
// One opaque ink per beat builds a night harbour; the plates float loose while the Kun surfaces,
// clamp into perfect register on a downbeat, the info band is printed last, then one diagonal
// pull re-inks the same stencils for dawn and the title lands in the sky.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutSine, easeOutCubic, lerp, quantizeFrame, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';

export const CARD_ID = 'two-d.craft-style-stencil-layer-landscape';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const BPM = 120;
export const BEAT_SEC = 60 / BPM;
export const BAR_SEC = BEAT_SEC * 4;

/** The print lives in a 1280×720 art space; the camera never leaves it (scale ≥ 1). */
export const ART_W = 1280;
export const ART_H = 720;

export const PARAMS_SPEC = Object.freeze({
  registerPx: { type: 'number', unit: 'px', range: [0, 6], default: 2, coupling: 'resolution' },
  looseDriftPx: { type: 'number', unit: 'px', range: [0, 48], default: 22, coupling: 'resolution' },
  bandSteps: { type: 'integer', unit: 'none', range: [3, 10], default: 6, coupling: 'resolution' },
  textureAmount: { type: 'number', unit: 'none', range: [0, 2], default: 1, coupling: 'none' },
  paperColor: { type: 'color', unit: 'none', space: 'display', default: '#EFE4CC', coupling: 'view-transform' },
  moonInk: { type: 'color', unit: 'none', space: 'display', default: '#F0C35A', coupling: 'view-transform' },
  sunInk: { type: 'color', unit: 'none', space: 'display', default: '#E0552F', coupling: 'view-transform' },
});

/** Two ink sets for one set of stencils. Values step from far (light) to near (dark). */
export const NIGHT_INKS = Object.freeze({
  sky1: '#3A4A85', sky2: '#222C5E', far: '#5B6BA0', lit: '#8A9CCB', mid: '#29396F', near: '#11172E',
});
export const DAWN_INKS = Object.freeze({
  sky1: '#F3D48E', sky2: '#E68A6C', far: '#A386B0', lit: '#EDBFA6', mid: '#2C7584', near: '#16302E',
});

/** Resolved inks of one print run; the bright accent and the paper come from params. */
export function inksFor(run, params) {
  const base = run === 'dawn' ? DAWN_INKS : NIGHT_INKS;
  return { paper: params.paperColor, ...base, accent: run === 'dawn' ? params.sunInk : params.moonInk };
}

// ---------------------------------------------------------------- layout shared with comp and tests
export const HORIZON = 446;
export const WATERLINE = 478;
export const MOON = Object.freeze({ x: 980, y: 190, r: 54, rings: Object.freeze([90, 86, 74, 68]) });
export const KUN = Object.freeze({ x0: 360, x1: 830, h: 112 });
export const BAND = Object.freeze({ x: 772, y: 588, w: 466, h: 114 });
export const SKY_STRIPES = Object.freeze({ y0: 104, y1: 318 });
export const SEA_STRIPES = Object.freeze({ y0: 640, y1: 720 });

// ---------------------------------------------------------------- timeline
export const PULL_SEC = 0.42;
export const LOOSE = Object.freeze({ from: 4.0, full: 5.4 });
export const SNAP_SEC = 6.0;
// the diagonal re-ink is centred on the beat at 7.5 s: the blade crosses the middle of the sheet on the hit
export const SWEEP = Object.freeze({ at: 7.3, dur: 0.4 });
export const WET_SEC = 0.9;
export const RISE_SEC = 1.8;

/**
 * Plates in print order. `at` null = no pull of its own (the Kun is printed but starts under water).
 * depth drives how far a plate floats while the stack is loose.
 */
export const PLATES = Object.freeze([
  Object.freeze({ key: 'skyLow', role: 'sky1', at: 0.0, dir: 'down', depth: 0.15 }),
  Object.freeze({ key: 'skyHigh', role: 'sky2', at: 0.5, dir: 'down', depth: 0.3 }),
  Object.freeze({ key: 'ridge', role: 'far', at: 1.0, dir: 'right', depth: 0.45 }),
  Object.freeze({ key: 'ridgeLit', role: 'lit', at: 1.5, dir: 'right', depth: 0.5 }),
  Object.freeze({ key: 'sea', role: 'mid', at: 2.0, dir: 'left', depth: 0.7 }),
  Object.freeze({ key: 'kun', role: 'near', at: null, dir: null, depth: 0.85 }),
  Object.freeze({ key: 'kunLit', role: 'lit', at: null, dir: null, depth: 0.9 }),
  Object.freeze({ key: 'foam', role: 'paper', at: null, dir: null, depth: 0.8 }),
  Object.freeze({ key: 'shore', role: 'near', at: 2.5, dir: 'right', depth: 1.0 }),
  Object.freeze({ key: 'boat', role: 'near', at: 3.0, dir: 'right', depth: 1.1 }),
  Object.freeze({ key: 'moon', role: 'accent', at: 3.25, dir: 'down', depth: 0.25 }),
  Object.freeze({ key: 'band', role: 'near', at: 6.0, dir: 'right', depth: 0, dur: 0.25 }),
]);

/** Info items print left to right on eighth-note subdivisions right after the snap. */
export const INFO_ITEMS = Object.freeze([
  Object.freeze({ key: 'tag', face: 'label', text: '远航', x: 800, y: 604, size: 24, at: 6.25 }),
  Object.freeze({ key: 'clock', face: 'number', text: '4:30', x: 800, y: 632, size: 60, at: 6.375, accent: true }),
  Object.freeze({ key: 'rule', face: null, text: '', x: 934, y: 606, w: 4, h: 80, at: 6.5, accent: true }),
  Object.freeze({ key: 'range', face: 'label', text: '航距', x: 962, y: 604, size: 24, at: 6.625 }),
  Object.freeze({ key: 'dist', face: 'number', text: '45000', x: 962, y: 632, size: 60, at: 6.75, unit: 'KM' }),
]);
export const INFO_PULL_SEC = 0.12;

export const TITLE = Object.freeze({ face: 'title', text: '北冥', x: 418, y: 52, size: 150, at: 8.0, dir: 'down' });

/** 2-frame jolt when the loose plates clamp into register (design px). */
export const SNAP_JOLT = Object.freeze({ 144: [5, -3], 145: [-2, 2], 146: [1, -1] });

/** Every string the film puts on screen, with the face that sets it. */
export function scriptStrings() {
  const out = [];
  for (const it of INFO_ITEMS) {
    if (it.text) out.push([it.face, it.text]);
    if (it.unit) out.push([it.face, it.unit]);
  }
  out.push([TITLE.face, TITLE.text]);
  return out;
}

// ---------------------------------------------------------------- colour helpers (WCAG)
function channelLin(v) {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
export function relLuminance(hex) {
  const [r, g, b] = parseHexColor(hex);
  return 0.2126 * channelLin(r) + 0.7152 * channelLin(g) + 0.0722 * channelLin(b);
}
export function contrastRatio(a, b) {
  const la = relLuminance(a), lb = relLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
/** Text ink is chosen by contrast against the ink under it, never by a fixed key. */
export function pickTextInk(bg, candidates, prefer = null, minRatio = 3) {
  if (prefer && contrastRatio(prefer, bg) >= minRatio) return prefer;
  let best = candidates[0];
  for (const c of candidates) if (contrastRatio(c, bg) > contrastRatio(best, bg)) best = c;
  return best;
}

// ---------------------------------------------------------------- motion
/** Squeegee pulls do not ease: progress is linear in time. */
export function pullProgress(at, t, dur = PULL_SEC) {
  if (at === null || at === undefined) return 1;
  return clamp((t - at) / dur, 0, 1);
}

export function loosenessAt(t) {
  return t >= LOOSE.from && t < SNAP_SEC ? smoothstep(LOOSE.from, LOOSE.full, t) : 0;
}

export function kunRiseAt(t) {
  return t < LOOSE.from ? 0 : easeOutCubic(clamp((t - LOOSE.from) / RISE_SEC, 0, 1));
}

/** Push to the band, hold on it, and start backing out as the re-ink pull begins. */
export const PUSH_END = SWEEP.at;

/** The camera stays inside the print: locked sheet → crane through loose plates → push to the band → back out. */
export function cameraAt(t) {
  let cx = ART_W / 2, cy = ART_H / 2, s;
  if (t < LOOSE.from) {
    s = 1 + 0.04 * (t / LOOSE.from);
  } else if (t < SNAP_SEC) {
    const e = easeInOutSine((t - LOOSE.from) / (SNAP_SEC - LOOSE.from));
    s = lerp(1.04, 1.12, e); cx = lerp(640, 604, e); cy = lerp(360, 332, e);
  } else if (t < PUSH_END) {
    const e = easeInOutSine(clamp((t - SNAP_SEC) / (7.0 - SNAP_SEC), 0, 1));
    s = lerp(1.12, 1.6, e); cx = lerp(604, 880, e); cy = lerp(332, 495, e);
  } else if (t < PUSH_END + 0.8) {
    const e = easeInOutSine((t - PUSH_END) / 0.8);
    s = lerp(1.6, 1, e); cx = lerp(880, 640, e); cy = lerp(495, 360, e);
  } else {
    s = 1 + 0.03 * clamp((t - PUSH_END - 0.8) / (DURATION_SEC - PUSH_END - 0.8), 0, 1);
  }
  const hw = ART_W / 2 / s, hh = ART_H / 2 / s;
  return { cx: clamp(cx, hw, ART_W - hw), cy: clamp(cy, hh, ART_H - hh), s };
}

function regFor(run, idx, registerPx) {
  const seed = run === 'dawn' ? 911 : 517;
  const a = hash1d(idx, seed) * TAU;
  const m = registerPx * (0.5 + 0.5 * hash1d(idx, seed + 1));
  return [Math.cos(a) * m, Math.sin(a) * m];
}

function looseVec(plate, idx, t, L, driftPx) {
  if (L <= 0 || plate.depth <= 0) return [0, 0];
  const ph = hash1d(idx, 77);
  const d = plate.depth;
  return [
    driftPx * L * (-0.45 * d + 0.18 * Math.sin(TAU * (0.55 * t + ph))),
    driftPx * L * (0.85 * d + 0.12 * Math.cos(TAU * (0.5 * t + ph))),
  ];
}

const round3 = (v) => Math.round(v * 1000) / 1000;

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Math.max(0, Number.isFinite(frame) ? Math.floor(frame) : 0);
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = f / NATIVE_FPS;
  const L = loosenessAt(t);
  const snapped = t >= SNAP_SEC;
  const sweepP = t < SWEEP.at ? 0 : clamp((t - SWEEP.at) / SWEEP.dur, 0, 1);

  const night = PLATES.map((pl, i) => {
    const p = pullProgress(pl.at, t, pl.dur ?? PULL_SEC);
    const done = pl.at === null ? -99 : pl.at + (pl.dur ?? PULL_SEC);
    const reg = snapped ? [0, 0] : regFor('night', i, params.registerPx);
    const lv = looseVec(pl, i, t, L, params.looseDriftPx);
    return {
      key: pl.key,
      p,
      wet: p > 0 ? round3(clamp(1 - (t - done) / WET_SEC, 0, 1)) : 0,
      off: [round3(reg[0] + lv[0]), round3(reg[1] + lv[1])],
    };
  });
  const sweepEnd = SWEEP.at + SWEEP.dur;
  const dawnWet = sweepP > 0 ? round3(clamp(1 - (t - sweepEnd) / WET_SEC, 0, 1)) : 0;
  const dawn = PLATES.map((pl, i) => {
    const reg = regFor('dawn', i, params.registerPx * 0.8);
    return { key: pl.key, p: sweepP > 0 ? 1 : 0, wet: dawnWet, off: [round3(reg[0]), round3(reg[1])] };
  });

  const run = sweepP >= 0.5 ? 'dawn' : 'night';
  const plates = run === 'dawn' ? dawn : night;
  const inkOffsets = {};
  PLATES.forEach((pl, i) => {
    if (pl.role !== 'paper' && !inkOffsets[pl.role]) inkOffsets[pl.role] = plates[i].off;
  });

  // The boat bobs on twos; pulls, camera and the rise run on ones.
  const ts = quantizeFrame(f, 2) / NATIVE_FPS;
  const boat = { x: round3(900 + 9 * t), y: round3(512 + 1.6 * Math.sin(TAU * 0.8 * ts)) };

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      beat: Math.floor(t / BEAT_SEC + 1e-9),
      bar: Math.floor(t / BAR_SEC + 1e-9),
      camera: cameraAt(t),
      jolt: SNAP_JOLT[f] ?? [0, 0],
      looseness: round3(L),
      snapped,
      kunRise: round3(kunRiseAt(t)),
      boat,
      night,
      dawn,
      sweep: { p: round3(sweepP) },
      run,
      inkOffsets,
      info: INFO_ITEMS.map((it) => ({ key: it.key, p: pullProgress(it.at, t, INFO_PULL_SEC) })),
      title: { p: pullProgress(TITLE.at, t) },
      params,
    },
  };
}
