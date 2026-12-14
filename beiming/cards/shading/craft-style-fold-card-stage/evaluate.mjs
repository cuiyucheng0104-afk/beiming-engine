// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 paper-popup 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/paper-popup/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams, stageOf } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutSine, easeOutBack, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';

export const NATIVE_FPS = 60;
export const DURATION_SEC = 10;

/** Book geometry in centimetres: the backdrop board stands at z = 0, the lower page spans z ∈ [0, depth] toward the reader. */
export const BOOK = Object.freeze({ width: 44, depth: 30, boardHeight: 30, blockHeight: 1.6, coverPad: 0.8 });

/** Board swing window (s) and rise timing. */
export const BOARD_SWING = Object.freeze([0.35, 1.5]);
export const RISE_FROM = 1.45;
export const RISE_LEN = 0.55;

/**
 * Fold-out cards standing on the lower page. x = centre (cm), z = hinge depth from the backdrop (cm),
 * w/h = art box (cm). Every piece folds flat on its bottom hinge line.
 */
export const STAGE = Object.freeze([
  { id: 'ridge', x: 0, z: 2.0, w: 41, h: 8.5 },
  { id: 'lighthouse', x: -12.6, z: 5.0, w: 11, h: 19 },
  { id: 'houses', x: 12.4, z: 7.4, w: 15.5, h: 11 },
  { id: 'wave0', x: 0, z: 9.6, w: 43, h: 4.4 },
  { id: 'pier', x: 13.4, z: 11.6, w: 16, h: 4.8 },
  { id: 'wave1', x: 0, z: 13.4, w: 43, h: 3.7 },
  { id: 'wave2', x: 0, z: 17.6, w: 43, h: 3.3 },
  { id: 'wave3', x: 0, z: 21.6, w: 43, h: 2.9 },
  { id: 'wave4', x: 0, z: 25.6, w: 43, h: 2.5 },
  { id: 'buoy', x: 18.6, z: 27.4, w: 3.4, h: 6.6 },
  { id: 'rocks', x: -18.0, z: 28.2, w: 7.6, h: 3.9 },
].map((p) => Object.freeze({ ...p, fold: foldSide(p.z, p.h) })));

/** A piece lies forward face-down when it fits on the page in front of its hinge, otherwise it lies back face-up. */
export function foldSide(z, h, depth = BOOK.depth) {
  return z + h <= depth ? 'forward' : 'back';
}

/** Hinge angle (deg) of a fold-out card: 0 = lying flat, 90 = upright; overshoots past upright, then settles. */
export function riseAngle(t, z, stagger, overshoot) {
  const start = RISE_FROM + z * stagger;
  const u = clamp((t - start) / RISE_LEN, 0, 1);
  return u <= 0 ? 0 : u >= 1 ? 90 : 90 * easeOutBack(u, overshoot);
}

/** Board angle (deg): 0 = closed over the page, 90 = upright backdrop. */
export function boardAngle(t) {
  const [a, b] = BOARD_SWING;
  const u = clamp((t - a) / (b - a), 0, 1);
  return u <= 0 ? 0 : u >= 1 ? 90 : 90 * easeOutBack(u, 1.15);
}

/** Monotone piecewise-cubic track through [time, value[]] keys (Fritsch–Carlson slopes, never overshoots a key). */
export function smoothTrack(keys) {
  const n = keys.length;
  const dims = keys[0][1].length;
  const ts = keys.map((k) => k[0]);
  const slopes = [];
  for (let d = 0; d < dims; d++) {
    const ys = keys.map((k) => k[1][d]);
    const sec = [];
    for (let i = 0; i < n - 1; i++) sec.push((ys[i + 1] - ys[i]) / (ts[i + 1] - ts[i]));
    const m = new Array(n).fill(0);
    for (let i = 1; i < n - 1; i++) {
      if (sec[i - 1] * sec[i] > 0) {
        const w1 = 2 * (ts[i + 1] - ts[i]) + (ts[i] - ts[i - 1]);
        const w2 = (ts[i + 1] - ts[i]) + 2 * (ts[i] - ts[i - 1]);
        m[i] = (w1 + w2) / (w1 / sec[i - 1] + w2 / sec[i]);
      }
    }
    slopes.push({ ys, m });
  }
  return (t) => {
    if (t <= ts[0]) return keys[0][1].slice();
    if (t >= ts[n - 1]) return keys[n - 1][1].slice();
    let i = 0;
    while (t > ts[i + 1]) i++;
    const h = ts[i + 1] - ts[i];
    const s = (t - ts[i]) / h;
    const s2 = s * s;
    const s3 = s2 * s;
    const h00 = 2 * s3 - 3 * s2 + 1;
    const h10 = s3 - 2 * s2 + s;
    const h01 = -2 * s3 + 3 * s2;
    const h11 = s3 - s2;
    return slopes.map(({ ys, m }) => h00 * ys[i] + h10 * h * m[i] + h01 * ys[i + 1] + h11 * h * m[i + 1]);
  };
}

// [t, eyeX, eyeY, eyeZ, targetX, targetY, targetZ, fovDeg]
const CAMERA_KEYS = [
  [0.0, 3, 50, 84, 0, 0, 13, 34],
  [1.5, 1, 27, 74, 0, 6, 10, 33],
  [3.1, 0, 9.2, 64, 0, 8.6, 8, 32],
  [4.6, -9, 8.2, 56, -8.5, 7.4, 12, 31],
  [6.0, -2, 7.4, 47, -1.6, 6.8, 14, 30],
  [7.0, 0.6, 7.4, 44.5, 0.9, 7.0, 15, 30],
  [8.4, 0, 10.2, 61, 0, 10.6, 6, 32],
  [10.0, 0, 10.6, 63.5, 0, 10.8, 6, 32],
].map(([t, ...v]) => [t, v]);
const cameraTrack = smoothTrack(CAMERA_KEYS);

export const BOAT_PATH = Object.freeze({ from: -15, to: 1.5, t0: 2.4, t1: 7.2, z: 15.5 });
export const SIGN = Object.freeze({ x: 0, z: 9.0, restY: 16.4, dropAt: 7.5, fall: 0.35 });

function boatState(t) {
  const u = easeInOutSine((t - BOAT_PATH.t0) / (BOAT_PATH.t1 - BOAT_PATH.t0));
  const docked = smoothstep(BOAT_PATH.t1 - 0.4, BOAT_PATH.t1 + 0.6, t);
  const swell = TAU * 0.55 * t;
  return {
    x: lerp(BOAT_PATH.from, BOAT_PATH.to, u),
    y: 1.7 + 0.32 * Math.sin(swell) * (1 - 0.55 * docked),
    roll: 0.05 * Math.sin(swell + 0.9) * (1 - 0.6 * docked),
    z: BOAT_PATH.z,
  };
}

function signState(t) {
  const { dropAt, fall } = SIGN;
  if (t < dropAt) return { drop: 34, swing: 0, landed: false };
  const tau = t - dropAt;
  if (tau < fall) {
    const k = tau / fall;
    return { drop: 34 * (1 - k * k), swing: 0, landed: false };
  }
  const s = tau - fall;
  return {
    drop: -1.5 * Math.exp(-4.6 * s) * Math.sin(11 * s),
    swing: 0.13 * Math.exp(-1.15 * s) * Math.sin(5.4 * s + 0.35),
    landed: true,
  };
}

function focusPoint(t, boat) {
  const book = [0, 6, 10];
  const onBoat = [boat.x, 7.2, boat.z];
  const onSign = [SIGN.x, SIGN.restY + 3, SIGN.z];
  const toBoat = smoothstep(2.8, 3.6, t);
  const toSign = smoothstep(7.6, 8.4, t);
  return [0, 1, 2].map((i) => lerp(lerp(book[i], onBoat[i], toBoat), onSign[i], toSign));
}

/** Pure per-frame state for the fold-out harbour stage (60 fps, every frame a fresh function of time). */
export function evaluate(_ctx, params = {}, f = 0, _dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const t = clamp(frame / NATIVE_FPS, 0, DURATION_SEC);
  const stage = stageOf(t, DURATION_SEC);

  const cam = cameraTrack(t);
  const eye = cam.slice(0, 3);
  const target = cam.slice(3, 6);
  const boat = boatState(t);
  const focus = focusPoint(t, boat);

  const rise = {};
  for (const piece of STAGE) rise[piece.id] = riseAngle(t, piece.z, p.riseStagger, p.popOvershoot);
  // Boat parts, gulls and the far sun hinge too, so they spring up with the rest of their row.
  rise.sun = riseAngle(t, 1.2, p.riseStagger, p.popOvershoot);
  rise.gulls = riseAngle(t, 8.0, p.riseStagger, p.popOvershoot);
  rise.boat = riseAngle(t, BOAT_PATH.z, p.riseStagger, p.popOvershoot);

  // Pull-tab: wave strips slide in alternating directions once they stand.
  const slideIn = smoothstep(2.6, 3.4, t);
  const waves = [0, 1, 2, 3, 4].map((k) => 0.95 * Math.sin(TAU * 0.3 * t + k * Math.PI + 0.4) * slideIn);

  const waveEnv = smoothstep(5.5, 5.9, t) * (1 - smoothstep(7.4, 7.8, t));
  const arm = lerp(0.45, 2.05 + 0.5 * Math.sin(TAU * 2.1 * (t - 5.5)), waveEnv);
  const blink = (t % 3.1) > 2.98;

  const dusk = easeInOutSine((t - 4.6) / 3.4);
  const beamOn = smoothstep(7.0, 7.9, t);
  const sign = signState(t);

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/fold-card-stage', fps: NATIVE_FPS }),
      frame,
      t,
      u: stage.u,
      act: stage.act,
      actName: stage.name,
      params: p,
      cam: { eye, target, fov: cam[6] },
      focus: { point: focus, dist: Math.hypot(focus[0] - eye[0], focus[1] - eye[1], focus[2] - eye[2]) },
      board: boardAngle(t),
      rise,
      waves,
      boat,
      fisher: { arm, blink },
      gulls: [0, 1].map((k) => ({
        flap: Math.floor(t * 6 + k * 0.5) % 2,
        bob: 0.55 * Math.sin(TAU * 0.8 * t + k * 2.1),
        sway: 0.35 * Math.sin(TAU * 0.37 * t + k * 1.3),
      })),
      sunDrop: 11.5 * easeInOutSine((t - 4.0) / 4.4),
      dusk,
      beam: { on: beamOn, angle: 0.12 + 0.2 * Math.sin(1.5 * (t - 7.0)) },
      windows: smoothstep(7.4, 8.0, t),
      sign,
    },
  };
}
