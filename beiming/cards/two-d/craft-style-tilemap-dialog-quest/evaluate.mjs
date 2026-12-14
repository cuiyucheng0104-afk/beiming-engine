// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 pixel-rpg 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/pixel-rpg/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/tilemap-dialog-quest data side: a 10 s sixteen-bit adventure on the North Sea, told the way a
// console game tells it. Night harbour as a top-down tile map; the fisher walks the pier while a box
// types "北冥有鱼"; a huge shadow slides under the planks, a "!" pops, the screen shakes and swirls into
// a side-view encounter; the kun rises, the command menu offers 钓 / 观, the cursor hesitates and picks
// 观; the palette steps to white, the kun is now a bird, and dawn floods in through an ordered-dither
// wave while the camera tilts up after it; a pixel title closes the film.
// 24 fps on a 320x180 native grid. Sprites change drawing at spriteRate; camera, windows and shake move
// in whole native pixels; fades are whole palette steps. Pure: everything is recomputed from the frame.

import { resolveStyleParams, stageOf } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInCubic, easeInOutCubic, easeOutCubic, easeOutQuad } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-tilemap-dialog-quest';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const TOTAL_FRAMES = NATIVE_FPS * DURATION_SEC;
export const NATIVE_W = 320;
export const NATIVE_H = 180;
export const TILE = 16;
/** Harbour map in tiles (20 x 22) and the walk line along the pier. */
export const MAP_W = 20 * TILE;
export const MAP_H = 22 * TILE;
export const WALK = Object.freeze({ x: 160, fromY: 248, toY: 160, frames: 55 });
/** Screen row the camera keeps the walker's feet on; the dialog box starts 34 px lower. */
export const FOLLOW_ROW = 96;
export const SLIDE_FRAMES = 7;
export const SLIDE_OUT_FRAMES = 5;
/** Bottom box (dialog in the harbour, status + command menu in the encounter) and the top message strip. */
export const LOW_BOX = Object.freeze({ x: 8, y: 134, w: 304, h: 42 });
export const TOP_BOX = Object.freeze({ x: 84, y: 5, w: 152, h: 22 });
/** Encounter geometry on the native grid. */
export const SEA_LINE = 104;
export const KUN_HOME = Object.freeze({ x: 98, y: 80 });
export const KUN_WATERLINE = 113;
export const BOAT = Object.freeze({ x: 222, y: 112, w: 62, h: 13 });
export const FLOAT_AT = Object.freeze({ x: 203, y: 120 });
export const PENG_END = Object.freeze({ x: 160, y: 54 });
export const TILT_MAX = 40;
export const FLOOD_BAND = 26;
export const FLOOD_REACH = 340;
/** Shake: 3-2-1 px, each held two frames, alternating sides. */
/** The shadow under the pier glides 7 px a frame and passes the walker as the "!" pops. */
export const SHADOW_SPEED = 7;
export const SHAKE = Object.freeze([[3, 0], [-3, 1], [2, -1], [-2, 0], [1, 1], [-1, 0], [0, 0], [0, 0]]);

export const CUE = Object.freeze({
  fadeInEnd: 12,
  dialogIn: 20, dialogType: 27, dialogOut: 50,
  shadowFrom: 26, shadowTo: 66,
  balloonFrom: 50, balloonTo: 68,
  shakeFrom: 56,
  swirlFrom: 68, swirlTo: 88,
  whiteOutTo: 96,
  kunRiseTo: 112,
  uiIn: 90,
  msgIn: 98, msgType: 105, msgOut: 144,
  cursorOn: 114, cursorMove: 132, cursorPick: 148, cursorFlashTo: 156,
  glowFrom: 148, glowTo: 166,
  flashFrom: 160, cut: 172,
  whiteInTo: 180,
  floodTo: 200,
  riseTo: 214,
  tiltFrom: 180, tiltTo: 214,
  msg2In: 182, msg2Type: 189, msg2Out: 204,
  titleFrom: 209, titleInk: 211, titleIn: 217, caretFrom: 218,
});

export const PARAMS_SPEC = Object.freeze({
  spriteRate: { type: 'integer', unit: 'drawing/s', range: [4, 12], default: 8, coupling: 'fps' },
  typeRate: { type: 'number', unit: 'glyph/s', range: [4, 20], default: 10, coupling: 'fps' },
  fadeSteps: { type: 'integer', unit: 'step', range: [2, 8], default: 4, coupling: 'none' },
  windowTint: { type: 'color', unit: 'none', space: 'display', default: '#2C5CB4', coupling: 'view-transform' },
  keepColor: { type: 'color', unit: 'none', space: 'display', default: '#E2463A', coupling: 'view-transform' },
});

/** Every string that reaches the screen; all of it is drawn from the card's own bitmap glyphs. */
export const SCREEN_TEXT = Object.freeze({
  harbor: '北冥有鱼',
  encounter: '其名为鲲',
  dawn: '化而为鸟',
  menu: Object.freeze(['钓', '观']),
  status: Object.freeze(['LV 12', 'HP 36/36']),
  title: '北冥',
});

const frameOf = (frame) => clamp(Math.round(Number.isFinite(frame) ? frame : 0), 0, TOTAL_FRAMES - 1);
const unit = (f, a, b) => clamp((f - a) / Math.max(1, b - a), 0, 1);

/** Drawing counter: one new drawing every 1/rate s, shared by every sprite on screen. */
export function spriteStep(f, rate) {
  return Math.floor((f * rate) / NATIVE_FPS);
}

/** Window slide offset in whole native pixels: `dist` at `from`, 0 after SLIDE_FRAMES (ease-out). */
export function slideIn(f, from, dist) {
  return Math.round(dist * (1 - easeOutCubic(unit(f, from, from + SLIDE_FRAMES))));
}

/** Window leaving: 0 at `from`, `dist` after SLIDE_OUT_FRAMES (ease-in). */
export function slideOut(f, from, dist) {
  return Math.round(dist * easeInCubic(unit(f, from, from + SLIDE_OUT_FRAMES)));
}

/** Glyphs shown by a typing box: the first glyph lands on `start`, then one per 1/rate s. */
export function typedCount(f, start, rate, total) {
  if (f < start) return 0;
  return Math.min(total, 1 + Math.floor(((f - start) * rate) / NATIVE_FPS));
}

/** Palette step level for a 0..1 amount: whole steps only, never a blend. */
export function stepLevel(u, steps) {
  return clamp(Math.round(clamp(u, 0, 1) * steps), 0, steps);
}

/** Caret / prompt blink at 3 Hz (4 frames on, 4 off). */
export const blink3Hz = (f) => Math.floor(f / 4) % 2 === 0;

export function walkerY(f) {
  return WALK.fromY - ((WALK.fromY - WALK.toY) * Math.min(f, WALK.frames)) / WALK.frames;
}

export function cameraY(f) {
  return clamp(Math.round(walkerY(f)) - FOLLOW_ROW, 0, MAP_H - NATIVE_H);
}

export function shakeAt(f) {
  const i = f - CUE.shakeFrom;
  return i >= 0 && i < SHAKE.length ? [...SHAKE[i]] : [0, 0];
}

export function tiltAt(f) {
  return Math.round(TILT_MAX * easeInOutCubic(unit(f, CUE.tiltFrom, CUE.tiltTo)));
}

/** Flood front radius in native px around the kun's last spot (world space of the dawn shot). */
export function floodRadius(f) {
  if (f < CUE.cut) return -1;
  return FLOOD_REACH * easeOutQuad(unit(f, CUE.cut, CUE.floodTo));
}

/** Ordered-dither front: the share of Bayer thresholds a pixel at distance d has already passed. */
export function floodCoverage(d, radius) {
  if (radius < 0) return 0;
  return clamp((radius - d) / FLOOD_BAND, 0, 1);
}

function harborState(f, P, step) {
  const wy = walkerY(f);
  const camY = cameraY(f);
  const walking = f < WALK.frames;
  const dialogVisible = f >= CUE.dialogIn && f < CUE.dialogOut + SLIDE_OUT_FRAMES;
  const total = [...SCREEN_TEXT.harbor].length;
  const shown = typedCount(f, CUE.dialogType, P.typeRate, total);
  return {
    camY,
    fisher: {
      x: WALK.x,
      y: Math.round(wy),
      screenY: Math.round(wy) - camY,
      walking,
      drawing: walking ? step % 4 : -1,
    },
    dialog: dialogVisible
      ? {
          text: SCREEN_TEXT.harbor,
          shown,
          total,
          slide: f < CUE.dialogOut ? slideIn(f, CUE.dialogIn, LOW_BOX.h + 4) : slideOut(f, CUE.dialogOut, LOW_BOX.h + 4),
          caret: shown === total && f < CUE.dialogOut && blink3Hz(f),
        }
      : null,
    shadow: f >= CUE.shadowFrom && f < CUE.shadowTo
      ? { x: 330 - (f - CUE.shadowFrom) * SHADOW_SPEED, y: 116 }
      : null,
    balloon: f >= CUE.balloonFrom && f < CUE.balloonTo ? { hop: f - CUE.balloonFrom < 2 ? 2 : 0 } : null,
  };
}

function encounterState(f, P, step) {
  const rise = Math.round(66 * (1 - easeOutCubic(unit(f, CUE.swirlTo, CUE.kunRiseTo))));
  const settled = f >= CUE.kunRiseTo;
  const total = [...SCREEN_TEXT.encounter].length;
  const cursorItem = f < CUE.cursorMove ? 0 : 1;
  return {
    kun: {
      x: KUN_HOME.x,
      y: KUN_HOME.y + rise + (settled && Math.floor(f / 12) % 2 ? 1 : 0),
      rise,
      eye: f % 44 < 3 ? 'shut' : 'open',
      glow: f >= CUE.glowFrom ? 150 * easeOutCubic(unit(f, CUE.glowFrom, CUE.glowTo)) : -1,
    },
    ui: { slide: slideIn(f, CUE.uiIn, LOW_BOX.h + 4) },
    msg: f >= CUE.msgIn && f < CUE.msgOut
      ? { text: SCREEN_TEXT.encounter, shown: typedCount(f, CUE.msgType, P.typeRate, total), total, slide: slideIn(f, CUE.msgIn, 30) }
      : null,
    menu: f >= CUE.cursorOn
      ? {
          item: cursorItem,
          // The cursor bobs 1 px at 4 fps while it rests on 钓, and freezes the moment it moves to 观.
          bob: cursorItem === 0 ? Math.floor(f / 6) % 2 : 0,
          picked: f >= CUE.cursorPick,
          flash: f >= CUE.cursorPick && f < CUE.cursorFlashTo ? Math.floor((f - CUE.cursorPick) / 2) % 2 === 1 : false,
        }
      : null,
    breath: Math.floor(step / 4) % 2,
  };
}

function dawnState(f, P, step) {
  const u = easeInOutCubic(unit(f, CUE.cut, CUE.riseTo));
  const total = [...SCREEN_TEXT.dawn].length;
  const tilt = tiltAt(f);
  return {
    tilt,
    peng: {
      x: Math.round(KUN_HOME.x + (PENG_END.x - KUN_HOME.x) * u),
      y: Math.round(KUN_HOME.y + (PENG_END.y - KUN_HOME.y) * u),
      wing: step % 4,
    },
    flood: { radius: floodRadius(f), cx: KUN_HOME.x, cy: KUN_HOME.y },
    msg: f >= CUE.msg2In && f < CUE.msg2Out + SLIDE_OUT_FRAMES
      ? {
          text: SCREEN_TEXT.dawn,
          shown: typedCount(f, CUE.msg2Type, P.typeRate, total),
          total,
          slide: f < CUE.msg2Out ? slideIn(f, CUE.msg2In, 30) : slideOut(f, CUE.msg2Out, 30),
        }
      : null,
    title: f >= CUE.titleFrom
      ? { slide: slideIn(f, CUE.titleFrom, 56), dissolve: unit(f, CUE.titleInk, CUE.titleIn), caret: f >= CUE.caretFrom && blink3Hz(f) }
      : null,
    breath: Math.floor(step / 4) % 2,
  };
}

function shotOf(f) {
  if (f < CUE.swirlFrom) return 'harbor';
  if (f < CUE.swirlTo) return 'swirl';
  if (f < CUE.cut) return 'encounter';
  return 'dawn';
}

function paletteFade(f, steps) {
  let dark = 0;
  let white = 0;
  if (f < CUE.fadeInEnd) dark = stepLevel(1 - f / CUE.fadeInEnd, steps);
  if (f >= CUE.swirlTo && f < CUE.whiteOutTo) white = stepLevel(1 - (f - CUE.swirlTo) / (CUE.whiteOutTo - CUE.swirlTo), steps);
  if (f >= CUE.flashFrom && f < CUE.cut) white = stepLevel((f - CUE.flashFrom + 1) / (CUE.cut - CUE.flashFrom), steps);
  if (f >= CUE.cut && f < CUE.whiteInTo) white = stepLevel(1 - (f - CUE.cut) / (CUE.whiteInTo - CUE.cut), steps);
  return { dark, white, steps };
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  void ctx;
  void dt;
  const f = frameOf(frame);
  const step = spriteStep(f, params.spriteRate);
  const shot = shotOf(f);
  const stage = stageOf(f / NATIVE_FPS, DURATION_SEC);
  const base = {
    cardId: CARD_ID,
    frame: f,
    fps: NATIVE_FPS,
    t: f / NATIVE_FPS,
    act: stage.act,
    shot,
    step,
    cycle: Math.floor(f / 6),
    twinkle: Math.floor(f / 2),
    floatBob: Math.floor(f / 6) % 2,
    fade: paletteFade(f, params.fadeSteps),
    shake: shakeAt(f),
    params,
  };
  if (shot === 'harbor') return { styleState: { ...base, harbor: harborState(f, params, step) } };
  if (shot === 'swirl') {
    // The swirl distorts the last harbour frame: freeze walk and windows there, keep the water cycling.
    return {
      styleState: {
        ...base,
        harbor: harborState(CUE.swirlFrom - 1, params, spriteStep(CUE.swirlFrom - 1, params.spriteRate)),
        swirl: (f - CUE.swirlFrom + 1) / (CUE.swirlTo - CUE.swirlFrom),
      },
    };
  }
  if (shot === 'encounter') return { styleState: { ...base, encounter: encounterState(f, params, step) } };
  return { styleState: { ...base, dawn: dawnState(f, params, step) } };
}
