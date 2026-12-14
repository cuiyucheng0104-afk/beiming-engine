// 来源：本文件参考 肖雄 sy-style-100 固定快照里 01-handdrawn 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/01-handdrawn/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/redrawn-each-frame data evaluator: one held "drawing clock" drives the whole picture.
// Every value below is sampled at the held drawing time, so the entire frame is re-drawn
// 12 times a second (default) and holds in between — the source of the boil.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeInOutSine, easeOutCubic, easeOutQuad, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-redrawn-each-frame';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  drawingsPerSecond: { type: 'integer', unit: 'drawing/s', range: [6, 24], default: 12, coupling: 'fps' },
  boilAmp: { type: 'number', unit: 'px', range: [0, 3], default: 1.2, coupling: 'resolution' },
  paperTooth: { type: 'number', unit: 'none', range: [0.05, 0.6], default: 0.3, coupling: 'resolution' },
  paperTint: { type: 'color', unit: 'none', space: 'display', default: '#f5f0e4', coupling: 'view-transform' },
  graphiteTint: { type: 'color', unit: 'none', space: 'display', default: '#433d38', coupling: 'view-transform' },
});

/** Painting order of the film, in seconds of held drawing time. Comp reads the same table. */
export const PHASES = Object.freeze({
  sketchFrom: 0.15, // blue construction pencil
  inkFrom: 1.2, // graphite line art
  washFrom: 2.45, // first watercolour flood (sky)
  detailFrom: 3.6, // graphite detail drawn over the dried base wash
  glazeFrom: 4.0, // second, shadow glaze layer
  hatchFrom: 4.45, // graphite hatching in the deepest shade
  sketchDimFrom: 3.4,
  sketchDimTo: 4.6,
  cameraFrom: 4.7,
  cameraTo: 10.6,
  duskFrom: 6.2,
  duskTo: 8.6,
  titleFrom: 7.75,
});

const span = (a, b, t) => clamp((t - a) / (b - a), 0, 1);

/** Integer drawing index for an integer render frame at the given render fps. */
export function drawingIndexOf(frame, drawingsPerSecond, fps = NATIVE_FPS) {
  const f = Math.max(0, Math.floor(Number.isFinite(frame) ? frame : 0));
  return Math.floor((f * drawingsPerSecond) / fps + 1e-6);
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  if (!Number.isFinite(dt)) throw Object.assign(new Error(`${CARD_ID}: dt must be finite`), { code: 'usage.bad-argument' });
  const f = Number.isFinite(frame) ? Math.max(0, Math.floor(frame)) : 0;
  const timing = frameToTime(f, NATIVE_FPS, DURATION_SEC);
  const drawing = drawingIndexOf(f, params.drawingsPerSecond);
  const t = Math.min(DURATION_SEC, drawing / params.drawingsPerSecond);
  const P = PHASES;

  // camera: still while the page is drawn and painted, then the painting turns out to be a world
  const camU = easeInOutSine(span(P.cameraFrom, P.cameraTo, t));
  const dusk = easeInOutSine(span(P.duskFrom, P.duskTo, t));
  const sketchAlpha = 1 - 0.58 * easeInOutSine(span(P.sketchDimFrom, P.sketchDimTo, t));

  // the kun: back breaks the surface, cruises, then sounds and lifts its forked tail
  const kunRise = easeOutCubic(span(4.9, 6.5, t));
  const kunDive = easeInOutCubic(span(7.2, 8.7, t));
  const tailLift = easeOutCubic(span(7.5, 8.9, t));
  const splash = span(5.0, 7.2, t);

  // the fisherman rows home; the lamp is lit as the light goes golden
  const boatDrift = easeInOutSine(span(0, DURATION_SEC, t));
  const lamp = smoothstep(6.9, 7.7, t);

  const titleChars = [0, 1].map((i) => easeOutQuad(span(P.titleFrom + i * 0.22, P.titleFrom + i * 0.22 + 0.32, t)));
  const subtitle = easeOutQuad(span(P.titleFrom + 0.9, P.titleFrom + 1.4, t));
  const underline = easeOutQuad(span(P.titleFrom + 0.7, P.titleFrom + 1.15, t));

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      tRaw: timing.t,
      act: timing.stage.act,
      drawing,
      t,
      camU,
      dusk,
      sketchAlpha,
      kunRise,
      kunDive,
      tailLift,
      splash,
      boatDrift,
      lamp,
      titleChars,
      subtitle,
      underline,
      params,
    },
  };
}
