// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 ukiyoe 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/ukiyoe/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/woodblock-wave-tint data evaluator: a 24 fps, 10 s handscroll of two woodblock sheets, "北冥 · 远航".
// Sheet one is printed in front of us block by block (key line, blue, green, red); the scroll slides right to
// left to sheet two, where the Kun's back rises out of banded waves and spouts paper-white spray; the same
// key block is then reprinted with a dusk set of colour blocks while the boat turns home.
// Figures and nature step on threes (8 fps), fast water on twos (12 fps), the camera moves on ones.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import {
  cadenceIndex, clamp, easeInOutCubic, easeInOutSine, easeOutCubic, lerp, quantizeFrame,
} from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-woodblock-wave-tint';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const TOTAL_FRAMES = NATIVE_FPS * DURATION_SEC;

/** One sheet = the screen at zoom 1; sheets sit side by side on a darker mounting scroll. */
export const SHEET_W = 1280;
export const SHEET_H = 720;
export const MOUNT_GAP = 176;
export const SHEET_LEFT = Object.freeze({ A: 0, B: SHEET_W + MOUNT_GAP });
/** Thick key-line border of the picture; a hairline runs 6 px outside it, paper margin beyond. */
export const FRAME_BOX = Object.freeze({ x0: 30, y0: 26, x1: 1250, y1: 694 });

export const WATER_STEP = 2; // fast water on twos (12 fps)
export const REVEAL_FRAMES = 8; // one block lands in a third of a second
export const LAND_SLIDE_PX = 6; // each block slides this far into register as it lands
export const STAMP_FRAMES = 5;
export const STAMP_SCALE0 = 1.35;
export const BLOCK_ORDER = Object.freeze(['key', 'blue', 'green', 'red']);

export const PARAMS_SPEC = Object.freeze({
  registerPx: { type: 'number', unit: 'px', range: [0, 6], default: 1.6, coupling: 'resolution' },
  grainAmount: { type: 'number', unit: 'none', range: [0, 2], default: 1, coupling: 'none' },
  figureStep: { type: 'integer', unit: 'frames', range: [1, 4], default: 3, coupling: 'fps' },
  paperColor: { type: 'color', unit: 'none', space: 'display', default: '#f0e4c9', coupling: 'view-transform' },
  keyColor: { type: 'color', unit: 'none', space: 'display', default: '#221d1a', coupling: 'view-transform' },
  blueColor: { type: 'color', unit: 'none', space: 'display', default: '#1f3d6b', coupling: 'view-transform' },
  beniColor: { type: 'color', unit: 'none', space: 'display', default: '#b5402e', coupling: 'view-transform' },
});

// Final register offset of each block (times registerPx) and the direction it lands from (unit vectors).
export const REG_DIR = Object.freeze({ key: [0, 0], blue: [0.95, -0.6], green: [-0.8, 0.85], red: [0.65, 1.0] });
const LAND_DIR = Object.freeze({ key: [-0.6, -0.8], blue: [0.8, -0.6], green: [-Math.SQRT1_2, Math.SQRT1_2], red: [0.6, 0.8] });

/** The whole film as frame numbers (integer frames at 24 fps). */
export const CUES = Object.freeze({
  printA: Object.freeze({ key: 4, blue: 14, green: 24, red: 34 }),
  cartA: Object.freeze([44, 50]),
  sealA: 52,
  slide: Object.freeze([72, 92]),
  push: Object.freeze([96, 166]),
  kunRise: Object.freeze([100, 130]),
  spout: Object.freeze({ grow: 132, full: 140, fall: 158, gone: 168 }),
  wipe: Object.freeze([168, 176]),
  pullBack: Object.freeze([168, 190]),
  printDusk: Object.freeze({ blue: 177, red: 187 }),
  cartB: Object.freeze({ lift: [168, 173], drop: [198, 204] }),
  sealB: 206,
  turn: 176,
});

/** Screen text: one family per face, only glyphs inside the repo subsets. */
export const SUBTITLES = Object.freeze([
  Object.freeze({ text: '远航', in: 30, out: 74 }),
  Object.freeze({ text: '远洋已醒', in: 124, out: 168 }),
  Object.freeze({ text: '回航', in: 196, out: 240 }),
]);
export const SUB_IN_FRAMES = 5;
export const SUB_OUT_FRAMES = 6;
export const TITLE_TEXT = '北冥';
export function scriptStrings() {
  return [...SUBTITLES.map((s) => ['subtitle', s.text]), ['title', TITLE_TEXT]];
}

/** Where the push-in on sheet B holds still: the Kun's blowhole (sheet-local px). */
export const BLOWHOLE = Object.freeze([548, 338]);

const ramp = (f, a, b) => clamp((f - a) / Math.max(1, b - a), 0, 1);

function blockState(name, f, f0, registerPx) {
  const p = ramp(f, f0, f0 + REVEAL_FRAMES);
  const land = (1 - easeOutCubic(p)) * LAND_SLIDE_PX;
  const [rx, ry] = REG_DIR[name];
  const [lx, ly] = LAND_DIR[name];
  return { p, off: [rx * registerPx + lx * land, ry * registerPx + ly * land] };
}

function stampState(f, f0) {
  if (f < f0) return { alpha: 0, scale: STAMP_SCALE0 };
  const q = ramp(f, f0, f0 + STAMP_FRAMES);
  return { alpha: clamp(q * 2.5, 0, 1), scale: lerp(STAMP_SCALE0, 1, easeOutCubic(q)) };
}

function cameraAt(f) {
  const cA = SHEET_LEFT.A + SHEET_W / 2;
  const cB = SHEET_LEFT.B + SHEET_W / 2;
  const cy = SHEET_H / 2;
  if (f < CUES.slide[0]) return { cx: cA, cy, zoom: 1 };
  if (f < CUES.slide[1]) return { cx: lerp(cA, cB, easeInOutSine(ramp(f, ...CUES.slide))), cy, zoom: 1 };
  // A very slow push toward the blowhole, then back out to the whole sheet for the dusk impression.
  const zoom = 1 + 0.06 * easeInOutSine(ramp(f, ...CUES.push)) * (1 - easeInOutCubic(ramp(f, ...CUES.pullBack)));
  const fx = SHEET_LEFT.B + BLOWHOLE[0], fy = BLOWHOLE[1];
  return { cx: fx - (fx - cB) / zoom, cy: fy - (fy - cy) / zoom, zoom };
}

function subtitleAt(f) {
  for (const s of SUBTITLES) {
    if (f < s.in || f >= s.out + SUB_OUT_FRAMES) continue;
    const reveal = ramp(f, s.in, s.in + SUB_IN_FRAMES);
    const alpha = f < s.out ? 1 : 1 - ramp(f, s.out, s.out + SUB_OUT_FRAMES);
    return { text: s.text, reveal, alpha };
  }
  return null;
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Math.max(0, Number.isFinite(frame) ? Math.floor(frame) : 0);
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = f / NATIVE_FPS;
  const reg = params.registerPx;

  // Figures and nature hold each pose for figureStep frames; fast water for two.
  const figFrame = quantizeFrame(f, params.figureStep);
  const figT = figFrame / NATIVE_FPS;
  const waterFrame = quantizeFrame(f, WATER_STEP);
  const waterT = waterFrame / NATIVE_FPS;

  // ---- blocks
  const blocks = [];
  for (const name of BLOCK_ORDER) {
    const b = blockState(name, f, CUES.printA[name], reg);
    blocks.push({ sheet: 'A', set: 'day', block: name, p: b.p, out: 0, off: b.off });
  }
  const wipe = ramp(f, ...CUES.wipe);
  for (const name of BLOCK_ORDER) {
    blocks.push({
      sheet: 'B', set: 'day', block: name, p: 1, out: name === 'key' ? 0 : wipe,
      off: REG_DIR[name].map((v) => v * reg),
    });
  }
  for (const name of ['blue', 'red']) {
    const b = blockState(name, f, CUES.printDusk[name], reg);
    blocks.push({ sheet: 'B', set: 'dusk', block: name, p: b.p, out: 0, off: b.off });
  }

  // ---- cartouches and seals (objects laid on the print, not part of a block)
  const qA = ramp(f, ...CUES.cartA);
  const cartA = { alpha: qA, dy: -12 * (1 - easeOutCubic(qA)), numeral: 1 };
  const lift = ramp(f, ...CUES.cartB.lift);
  const drop = ramp(f, ...CUES.cartB.drop);
  const cartB = f < CUES.cartB.drop[0]
    ? { alpha: 1 - lift, dy: -10 * easeOutCubic(lift), numeral: 2 }
    : { alpha: drop, dy: -12 * (1 - easeOutCubic(drop)), numeral: 3 };
  const sealA = stampState(f, CUES.sealA);
  const sealB = f < CUES.cartB.lift[0] ? { alpha: 1, scale: 1 }
    : f < CUES.sealB ? { alpha: 1 - lift, scale: 1 } : stampState(f, CUES.sealB);

  // ---- figures and nature (stepped)
  const dusk = f >= CUES.printDusk.blue;
  const boatA = {
    x: lerp(330, 560, clamp(figFrame / CUES.slide[1], 0, 1)),
    y: 486 + 2.2 * Math.sin(figT * 3.1),
    dir: 1,
    oar: 0.34 * Math.sin(figT * Math.PI * 1.8),
    tilt: 0.025 * Math.sin(figT * 3.1 + 0.6),
    lantern: false,
  };
  const turnK = ramp(figFrame, CUES.turn, TOTAL_FRAMES);
  const boatB = {
    x: figFrame < CUES.turn ? lerp(236, 286, ramp(figFrame, CUES.slide[0], CUES.turn)) : lerp(286, 196, turnK),
    y: 548 + 2.6 * Math.sin(figT * 2.7),
    dir: figFrame < CUES.turn ? 1 : -1,
    oar: figFrame < CUES.turn ? 0.06 * Math.sin(figT * 2) : 0.34 * Math.sin(figT * Math.PI * 1.8),
    tilt: 0.03 * Math.sin(figT * 2.7 + 1.1),
    lantern: f >= CUES.printDusk.red + REVEAL_FRAMES / 2,
  };
  const rise = easeOutCubic(ramp(figFrame, ...CUES.kunRise));
  const kun = { rise, bob: rise * 2.4 * Math.sin(figT * 2.3) };
  const sp = CUES.spout;
  const spout = {
    grow: easeOutCubic(ramp(waterFrame, sp.grow, sp.full)),
    fall: ramp(waterFrame, sp.fall, sp.gone),
    phase: waterT,
  };
  const birds = [0, 1, 2].map((i) => ({
    x: 880 + 120 * i - 70 * (figT - 4),
    y: 150 + 34 * i + 6 * Math.sin(figT * 2 + i),
    up: (cadenceIndex(figFrame, params.figureStep) + i) % 2 === 0,
  }));
  const gulls = [0, 1].map((i) => ({
    x: 540 + 90 * i + 26 * figT,
    y: 132 + 28 * i + 4 * Math.sin(figT * 2.4 + i * 2),
    up: (cadenceIndex(figFrame, params.figureStep) + i) % 2 === 0,
  }));

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      figFrame,
      waterFrame,
      waterT,
      camera: cameraAt(f),
      blocks,
      impression: dusk ? 'dusk' : 'day',
      cartouches: { A: cartA, B: cartB },
      seals: { A: sealA, B: sealB },
      subtitle: subtitleAt(f),
      boats: { A: boatA, B: boatB },
      kun,
      spout,
      birds,
      gulls,
      params,
    },
  };
}
