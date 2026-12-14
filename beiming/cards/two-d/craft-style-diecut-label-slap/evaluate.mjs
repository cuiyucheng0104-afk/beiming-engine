// 来源：本文件参考 肖雄 sy-style-100 固定快照里 07-sticker 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/07-sticker/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/diecut-label-slap data side: a 10 s sticker board at 30 fps. A fishing voyage from 吴淞口 to 北冥 is
// explained by vinyl labels slapped one by one onto a self-healing cutting mat seen from straight above:
// four route steps joined by paint-marker arrows, a kun that lands with a thump, two notes from the
// lookout while the camera pulls back over the whole mat, and a closing seal.
// Pure: every value is recomputed from the frame number alone, nothing is carried between frames.

import { resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutSine } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-diecut-label-slap';
export const FPS = 30;
export const FILM_SECONDS = 10;
export const FILM_FRAMES = FPS * FILM_SECONDS;
/** Cue grid: every placement lands on a multiple of this many frames (a sixteenth at 112.5 BPM). */
export const TICK = 4;
/** Frames from "hand lets go" to the label touching the mat. */
export const DROP_FRAMES = 6;
/** Extra twist a label carries while in the air, unwound as it falls. */
export const SPIN_IN = 0.22;
/** Damped press-in after touchdown: amplitude, decay per second, angular rate (rad/s). */
export const SETTLE = Object.freeze({ amp: 0.055, decay: 16, rate: 38 });
export const SETTLE_SECONDS = 0.35;
/** Glossy streak that crosses a fresh label, in frames. */
export const SHEEN_FRAMES = 24;
/** Paint-marker arrow: frames to draw the shaft, then frames to flick the head. */
export const INK_FRAMES = 12;
export const HEAD_FRAMES = 3;
/** The closing glint runs across every label from left to right. */
export const GLINT = Object.freeze({ start: 268, frames: 18, spread: 12 });

/** Board (cutting mat) and screen sizes in design units. */
export const MAT = Object.freeze({ w: 3400, h: 2000 });
export const VIEW = Object.freeze({ w: 1920, h: 1080 });

export const PARAMS_SPEC = Object.freeze({
  borderPx: { type: 'number', unit: 'px', range: [6, 36], default: 16, coupling: 'resolution' },
  liftPx: { type: 'number', unit: 'px', range: [0, 80], default: 44, coupling: 'resolution' },
  slapScale: { type: 'number', unit: 'none', range: [1, 1.8], default: 1.3, coupling: 'none' },
  glossStrength: { type: 'number', unit: 'none', range: [0, 1], default: 0.5, coupling: 'none' },
  matColor: { type: 'color', unit: 'none', space: 'display', default: '#1D4F5F', coupling: 'view-transform' },
});

// ---------- layout (design units on the mat) ----------

const STEP_PERIOD = 32;
const FIRST_STEP = 32;
const stepAt = (i) => FIRST_STEP + STEP_PERIOD * i;

const ROUTE = Object.freeze([
  Object.freeze({ x: 560, y: 880, art: 'lighthouse', word: '吴淞口', family: 'sans', fill: '#3C82D8', tilt: -0.06 }),
  Object.freeze({ x: 1140, y: 1000, art: 'compass', word: '导航', family: 'sans', fill: '#F08A2E', tilt: 0.07 }),
  Object.freeze({ x: 1720, y: 880, art: 'boat', word: '远洋', family: 'sans', fill: '#8A5CD0', tilt: -0.05 }),
  Object.freeze({ x: 2260, y: 600, art: 'sky', word: '北冥', family: 'brush', fill: '#E2483D', tilt: 0.06 }),
]);

const ICON_SIZE = Object.freeze({ lighthouse: [240, 240], compass: [240, 240], boat: [260, 230], sky: [240, 240] });
const LEG_KM = Object.freeze(['20km', '680km', '3800km']);
const KUN_AT = 164;

function legGeometry(i) {
  const a = ROUTE[i];
  const b = ROUTE[i + 1];
  const from = [a.x + 140, a.y - 20];
  const to = [b.x - 140, b.y - 30];
  return { from, to };
}

/** Paint-marker arrows: route legs, then the last leg into the kun. Bow is the sideways bulge, left of travel. */
export const ARROWS = Object.freeze([
  ...[0, 1, 2].map((i) => Object.freeze({ id: `leg-${i + 1}`, ...legGeometry(i), bow: 90, start: stepAt(i) + 16 })),
  Object.freeze({ id: 'leg-4', from: [2400, 590], to: [2500, 690], bow: 60, start: stepAt(3) + 16 }),
]);

/** Point on an arrow's quadratic arch, u in [0, 1]. */
export function arrowPoint(a, u) {
  const [x0, y0] = a.from;
  const [x1, y1] = a.to;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const cx = (x0 + x1) / 2 + (dy / len) * a.bow;
  const cy = (y0 + y1) / 2 - (dx / len) * a.bow;
  const v = 1 - u;
  return [v * v * x0 + 2 * v * u * cx + u * u * x1, v * v * y0 + 2 * v * u * cy + u * u * y1, cx, cy];
}

function piece(id, art, x, y, w, h, tilt, at, extra = {}) {
  return Object.freeze({ id, art, x, y, w, h, tilt, at, ...extra });
}

const pieces = [piece('title', 'title', 780, 330, 640, 150, -0.05, 8, { word: '远洋导航' })];
ROUTE.forEach((s, i) => {
  const [w, h] = ICON_SIZE[s.art];
  const at = stepAt(i);
  pieces.push(piece(`step-${i + 1}`, s.art, s.x, s.y, w, h, s.tilt, at));
  pieces.push(piece(`badge-${i + 1}`, 'badge', s.x - 135, s.y - 130, 72, 72, 0, at + 4, { word: String(i + 1) }));
  pieces.push(piece(`label-${i + 1}`, 'pill', s.x + 20, s.y + 190, 220, 84, -s.tilt * 0.6, at + 8,
    { word: s.word, family: s.family, fill: s.fill }));
  if (i < 3) {
    const a = ARROWS[i];
    const [mx, my] = arrowPoint(a, 0.5);
    const word = LEG_KM[i];
    pieces.push(piece(`km-${i + 1}`, 'tag', mx, my - 62, 40 + word.length * 20, 56, (i % 2 ? 0.05 : -0.05),
      a.start + INK_FRAMES, { word }));
  }
});
pieces.push(
  piece('burst', 'burst', 2800, 820, 520, 520, 0.1, KUN_AT - 4),
  piece('kun', 'kun', 2790, 850, 560, 330, -0.06, KUN_AT, { hero: true }),
  piece('peng', 'bird', 3020, 470, 220, 170, 0.18, KUN_AT + 8),
  piece('reach', 'pill', 2760, 1160, 400, 80, -0.03, KUN_AT + 16,
    { word: '距吴淞口 4500km', family: 'sans', fill: '#1B2433', ink: '#FFD44D' }),
  piece('spark', 'star', 2500, 1060, 130, 130, 0.2, KUN_AT + 20),
  // lookout notes land right to left while the camera pulls back across them
  piece('swell', 'wave', 1960, 1380, 180, 170, -0.1, 216),
  piece('note-lost', 'note', 1620, 1410, 320, 200, 0.05, 224, { word: '未能识别', fill: '#FFC9D6' }),
  piece('note-scan', 'note', 1200, 1400, 320, 200, -0.06, 232, { word: '识别中…', fill: '#FFF0A0' }),
  piece('lookout', 'eye', 900, 1380, 180, 130, 0.12, 240),
  piece('seal', 'seal', 1330, 300, 180, 180, -0.12, 248, { word: '北冥' }),
);
/** Every label on the mat, in placement order; drawing order is the same, so later labels lie on top. */
export const PIECES = Object.freeze(pieces);
export const KUN = PIECES.find((p) => p.id === 'kun');

// ---------- camera over the mat ----------

/** Keyframes: frame, centre on the mat, zoom (1 = one design unit per screen unit). */
export const CAMERA_KEYS = Object.freeze([
  [0, 930, 640, 1.0],
  [24, 930, 650, 1.03],
  [60, 900, 1000, 0.96],
  [92, 1260, 1010, 0.96],
  [124, 1720, 990, 0.95],
  [156, 2280, 720, 0.93],
  [188, 2330, 820, 0.9],
  [252, 1765, 870, 0.665],
  [300, 1765, 870, 0.65],
].map((k) => Object.freeze(k)));

/** Camera centre and zoom; zoom moves on a log scale so push-ins and pull-backs feel even. */
export function cameraAt(f) {
  let i = 0;
  while (i < CAMERA_KEYS.length - 2 && f > CAMERA_KEYS[i + 1][0]) i++;
  const [fa, xa, ya, za] = CAMERA_KEYS[i];
  const [fb, xb, yb, zb] = CAMERA_KEYS[i + 1];
  const e = easeInOutSine(clamp((f - fa) / (fb - fa), 0, 1));
  const z = Math.exp(Math.log(za) + (Math.log(zb) - Math.log(za)) * e);
  const hw = VIEW.w / 2 / z;
  const hh = VIEW.h / 2 / z;
  return {
    x: clamp(xa + (xb - xa) * e, hw + 4, MAT.w - hw - 4),
    y: clamp(ya + (yb - ya) * e, hh + 4, MAT.h - hh - 4),
    z,
  };
}

/** Hand-held jolt after the kun hits the mat, in design units; zero outside half a second. */
export function thumpAt(f) {
  const a = (f - (KUN.at + DROP_FRAMES)) / FPS;
  if (a < 0 || a >= 0.5) return { x: 0, y: 0 };
  const env = Math.exp(-9 * a);
  return { x: 12 * env * Math.sin(47 * a), y: 8 * env * Math.sin(61 * a + 0.7) };
}

// ---------- one label's slap ----------

/** Press-in wobble after touchdown, as a fraction of size; dt in seconds since touchdown. */
export function settleAt(dt) {
  if (dt < 0 || dt >= SETTLE_SECONDS) return 0;
  return SETTLE.amp * Math.exp(-SETTLE.decay * dt) * Math.cos(SETTLE.rate * dt);
}

/** Lift above the mat, 1 when released and 0 on touchdown; falls with gravity (quadratic). */
export function liftAt(age) {
  if (age < 0) return 1;
  if (age >= DROP_FRAMES) return 0;
  const v = age / DROP_FRAMES;
  return 1 - v * v;
}

function glintCentre(f, p) {
  const begin = GLINT.start + Math.round((p.x / MAT.w) * GLINT.spread);
  const c = -0.25 + (1.5 * (f - begin)) / GLINT.frames;
  return c >= -0.25 && c <= 1.25 ? c : null;
}

function pieceState(p, idx, f, params) {
  const age = f - p.at;
  if (age < 0) return { id: p.id, on: false, lift: 1, scale: 1, spin: 0, sheen: null };
  const lift = liftAt(age);
  const heft = p.hero ? 1.15 : 1;
  const settle = settleAt((age - DROP_FRAMES) / FPS);
  const turn = idx % 2 ? -1 : 1;
  let sheen = null;
  if (age < SHEEN_FRAMES) sheen = -0.25 + (1.5 * age) / SHEEN_FRAMES;
  else sheen = glintCentre(f, p);
  return {
    id: p.id,
    on: true,
    lift,
    scale: (1 + (params.slapScale - 1) * heft * lift) * (1 - settle),
    spin: lift > 0 ? SPIN_IN * heft * lift * turn : 0,
    sheen,
  };
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  void ctx;
  void dt;
  const f = clamp(Math.round(Number.isFinite(frame) ? frame : 0), 0, FILM_FRAMES - 1);
  const t = f / FPS;
  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: FPS,
      t,
      u: t / FILM_SECONDS,
      camera: cameraAt(f),
      thump: thumpAt(f),
      pieces: PIECES.map((p, i) => pieceState(p, i, f, params)),
      arrows: ARROWS.map((a) => ({
        id: a.id,
        draw: clamp((f - a.start) / INK_FRAMES, 0, 1),
        head: clamp((f - a.start - INK_FRAMES) / HEAD_FRAMES, 0, 1),
      })),
      // the post filter's own glint: a slow streak across the label every 72 frames
      filterGlint: -0.2 + 1.4 * ((f % 72) / 72),
      params,
    },
  };
}
