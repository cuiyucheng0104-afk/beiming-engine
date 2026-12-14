// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 brick-toy 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/brick-toy/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 颗粒积木定格 · 求值侧：积木、渔人与积木特效按「张」定格，相机与焦点逐帧平滑。
// 长度单位 = 一个凸点间距；砖高 1.2，薄板高 0.4。纯同构模块，不读时钟、不用全局随机数。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { cadenceIndex, clamp, easeInOutSine, easeOutQuad, lerp, quantizeFrame, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';

export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const BRICK_H = 1.2;
export const PLATE_H = 0.4;
export const SEA_TOP = 0.4;
export const SEA_RECT = Object.freeze({ x0: -16, x1: 16, z0: -10, z1: 10 });
export const PILE_AT = Object.freeze([-23, 0, 5]);
export const FLIGHT_SEC = 0.5;
export const FIRST_LAND = 0.55;
export const LAND_GAP = 0.18;
export const CUT_A = 3.25;
export const CUT_B = 6.9;
export const SPOUT_AT = 5.95;
export const TITLE_AT = 7.9;
export const BLOWHOLE = Object.freeze([1, -5]);
export const BOAT = Object.freeze({ x: 8, z: 3, w: 6, d: 2, cabinX: 12 });
export const FISHER_FEET = Object.freeze([9.5, SEA_TOP + BRICK_H, 4]);

const part = (x, z, w, d, layer, tint, shape = 'brick') => Object.freeze({ x, z, w, d, layer, tint, shape });

// 鲲的拼装清单，数组顺序就是入位顺序：自下而上，后排先于前排，眼睛最后一块。
export const KUN_PLAN = Object.freeze([
  part(-4, -4, 8, 2, 0, 'belly'),
  part(-4, -6, 8, 2, 0, 'belly'),
  part(-10, -5, 6, 2, 0, 'hide'),
  part(4, -6, 2, 4, 0, 'hide'),
  part(-8, -6, 8, 2, 1, 'hide'),
  part(0, -6, 8, 2, 1, 'hide'),
  part(-8, -4, 6, 2, 1, 'hide'),
  part(-2, -4, 6, 2, 1, 'hide'),
  part(4, -4, 4, 2, 1, 'belly'),
  part(-8, -6, 6, 2, 2, 'hide'),
  part(-2, -6, 6, 2, 2, 'hide'),
  part(4, -6, 4, 2, 2, 'hide'),
  part(-8, -4, 8, 2, 2, 'hide'),
  part(0, -4, 8, 2, 2, 'hide'),
  part(-12, -5, 4, 2, 1, 'hide'),
  part(-12, -5, 4, 2, 2, 'hide'),
  part(-15, -8, 4, 8, 3, 'back', 'plate'),
  part(-6, -6, 6, 2, 3, 'hide'),
  part(0, -6, 8, 2, 3, 'hide'),
  part(-6, -4, 8, 2, 3, 'hide'),
  part(2, -4, 4, 2, 3, 'hide'),
  part(6, -4, 1, 1, 3, 'hide'),
  part(7, -4, 1, 2, 3, 'hide'),
  part(-4, -6, 8, 2, 4, 'back'),
  part(-4, -4, 8, 2, 4, 'back'),
  part(4, -6, 2, 4, 4, 'back'),
  part(-3, -5, 1, 1, 5, 'spot', 'round-plate'),
  part(0, -4, 1, 1, 5, 'spot', 'round-plate'),
  part(3, -5, 1, 1, 5, 'spot', 'round-plate'),
  part(6, -3, 1, 1, 3, 'eye'),
]);

export function partHeight(shape) {
  return shape === 'brick' ? BRICK_H : PLATE_H;
}

export function seatY(layer) {
  return SEA_TOP + layer * BRICK_H;
}

export function landTime(i) {
  return FIRST_LAND + i * LAND_GAP;
}

/** 入位后的过冲：第 0 张悬在座位上方，第 1 张轻压过头一点，第 2 张起归零。 */
export function snapOffset(drawingsSinceLand, overshoot) {
  if (drawingsSinceLand <= 0) return overshoot;
  if (drawingsSinceLand === 1) return -0.15 * overshoot;
  return 0;
}

function inKunFootprint(x, z) {
  return (x >= -16 && x < 9 && z >= -9 && z < 1);
}

function inBoatFootprint(x, z) {
  return x >= BOAT.x - 1 && x < BOAT.x + BOAT.w + 1 && z >= BOAT.z - 1 && z < BOAT.z + BOAT.d + 1;
}

// 浪花格子：一次算好，按张只决定显隐与左右挪一格。
const WAVE_CELLS = (() => {
  const out = [];
  for (let n = 0; out.length < 30 && n < 400; n++) {
    const x = Math.floor(SEA_RECT.x0 + 1 + hash1d(n, 11) * (SEA_RECT.x1 - SEA_RECT.x0 - 2));
    const z = Math.floor(SEA_RECT.z0 + 1 + hash1d(n, 23) * (SEA_RECT.z1 - SEA_RECT.z0 - 2));
    if (inKunFootprint(x, z) || inBoatFootprint(x, z)) continue;
    if (out.some((c) => Math.abs(c[0] - x) < 2 && Math.abs(c[1] - z) < 2)) continue;
    out.push([x, z]);
  }
  return Object.freeze(out);
})();

function partState(i, heldT, stepSec, overshoot) {
  const plan = KUN_PLAN[i];
  const h = partHeight(plan.shape);
  const seat = [plan.x, seatY(plan.layer), plan.z];
  const tLand = landTime(i);
  const base = { i, w: plan.w, d: plan.d, h, layer: plan.layer, tint: plan.tint, shape: plan.shape };
  if (heldT < tLand - FLIGHT_SEC) return { ...base, state: 'waiting', x: seat[0], y: seat[1], z: seat[2], offY: 0 };
  if (heldT < tLand) {
    const u = clamp((heldT - (tLand - FLIGHT_SEC)) / FLIGHT_SEC, 0, 1);
    const from = [
      PILE_AT[0] + (hash1d(i, 3) - 0.5) * 4,
      1.6 + hash1d(i, 5) * 1.2,
      PILE_AT[2] + (hash1d(i, 7) - 0.5) * 4,
    ];
    const to = [seat[0], seat[1] + overshoot, seat[2]];
    const lift = 4.5 + hash1d(i, 9) * 2.5 + Math.max(0, to[1] - from[1]) * 0.3;
    const k = easeOutQuad(u);
    return {
      ...base,
      state: 'flying',
      x: lerp(from[0], to[0], k),
      y: lerp(from[1], to[1], k) + lift * 4 * k * (1 - k),
      z: lerp(from[2], to[2], k),
      offY: 0,
    };
  }
  const drawings = Math.floor((heldT - tLand) / stepSec + 1e-6);
  const offY = snapOffset(drawings, overshoot);
  return { ...base, state: drawings >= 2 ? 'seated' : 'snapping', x: seat[0], y: seat[1] + offY, z: seat[2], offY };
}

function fisherPose(heldT, drawIdx, stepSec) {
  const pose = { yaw: -0.55, hop: 0, head: 0.15, armL: [0.35, 0.12], armR: [1.05, 0.1], rod: 'held' };
  if (heldT >= 1.6) pose.head = -0.35;
  if (heldT >= 3.0) pose.head = 0.05;
  if (heldT >= 4.6) { pose.head = -0.95; pose.armR = [1.2, 0.15]; }
  if (heldT >= 5.0) {
    pose.rod = 'dropped';
    pose.head = -0.85;
    pose.armL = [0.2, 2.6];
    pose.armR = [0.2, 2.6];
  }
  if (heldT >= 5.5) { pose.head = -0.7; pose.armL = [0.5, 2.2]; pose.armR = [0.5, 2.2]; }
  if (heldT >= 6.0) {
    const k = Math.floor((heldT - 6.0) / stepSec + 1e-6);
    pose.hop = [0, 0.7, 1.0, 0.7, 0, 0][k % 6];
    pose.armL = [0, 2.35];
    pose.armR = [0, 2.35];
    pose.head = -0.5;
  }
  if (heldT >= 6.9) {
    pose.hop = 0;
    pose.head = 0.35;
    pose.armL = [0.1, 0.18];
    pose.armR = [0.05, (drawIdx >> 1) % 2 === 0 ? 2.55 : 2.0];
  }
  return pose;
}

function waveTiles(heldT, drawIdx) {
  const tiles = [];
  for (let n = 0; n < WAVE_CELLS.length; n++) {
    if (hash2d(n, drawIdx, 5) < 0.28) continue;
    const [cx, cz] = WAVE_CELLS[n];
    const shift = Math.floor(hash2d(n, drawIdx, 7) * 3) - 1;
    const x = inKunFootprint(cx + shift, cz) || inBoatFootprint(cx + shift, cz) ? cx : cx + shift;
    tiles.push({ x, z: cz, foam: hash2d(n, drawIdx, 9) > 0.72 });
  }
  // 喷水时鲲身边一圈白浪
  const splash = smoothstep(SPOUT_AT - 0.1, SPOUT_AT + 0.2, heldT) * (1 - smoothstep(SPOUT_AT + 1.6, SPOUT_AT + 2.4, heldT));
  if (splash > 0.01) {
    const ring = [[-10, 0], [-7, 1], [-3, 0], [1, 1], [5, 0], [8, -1], [9, -4], [8, -7], [-14, 0], [-16, -3]];
    ring.forEach(([x, z], k) => {
      if (hash2d(k, drawIdx, 13) < splash * 0.85 && x >= SEA_RECT.x0 && x < SEA_RECT.x1) {
        tiles.push({ x, z, foam: true });
      }
    });
  }
  return tiles;
}

function spoutState(heldT, drawIdx, stepSec) {
  if (heldT < SPOUT_AT) return { column: 0, spray: [], drops: [] };
  const steps = Math.floor((heldT - SPOUT_AT) / stepSec + 1e-6);
  const fall = SPOUT_AT + 1.5;
  let column = Math.min(6, steps + 1);
  if (heldT >= fall) column = Math.max(0, 6 - Math.floor((heldT - fall) / stepSec + 1e-6));
  const topY = seatY(5) + column * BRICK_H;
  const spray = [];
  if (column >= 3) {
    for (let k = 0; k < 7; k++) {
      spray.push({
        x: BLOWHOLE[0] + Math.round((hash2d(k, drawIdx, 31) - 0.5) * 4),
        y: topY + Math.floor(hash2d(k, drawIdx, 37) * 3) * PLATE_H,
        z: BLOWHOLE[1] + Math.round((hash2d(k, drawIdx, 41) - 0.5) * 3),
      });
    }
  }
  const drops = [];
  for (let k = 0; k < 6; k++) {
    const t0 = SPOUT_AT + 0.55 + k * 0.17;
    const u = (heldT - t0) / 0.9;
    if (u < 0 || u > 1) continue;
    const dir = (k % 2 === 0 ? 1 : -1) * (2.5 + hash1d(k, 43) * 3);
    drops.push({
      x: BLOWHOLE[0] + dir * u,
      y: seatY(5) + 6 * BRICK_H * (1 - u * u) + 2.5 * u * (1 - u),
      z: BLOWHOLE[1] + (hash1d(k, 47) - 0.5) * 6 * u,
    });
  }
  return { column, spray, drops };
}

function cameraAt(t, apertureScale) {
  let eye;
  let target;
  let fov;
  let focusAt;
  let aperture;
  let shot;
  if (t < CUT_A) {
    const u = easeInOutSine(clamp(t / CUT_A, 0, 1));
    shot = 'macro';
    eye = [lerp(-4.2, -2.6, u), lerp(1.9, 1.55, u), lerp(5.6, 3.7, u)];
    target = [lerp(0.2, 0.4, u), lerp(1.15, 1.0, u), lerp(-3.2, -3.0, u)];
    fov = 34;
    focusAt = [0, 1.0, -2.2];
    aperture = 110;
  } else if (t < CUT_B) {
    const u = easeInOutSine(clamp((t - CUT_A) / (CUT_B - CUT_A), 0, 1));
    shot = 'build';
    eye = [lerp(23, 19.5, u), lerp(3.2, 4.0, u), lerp(16, 19, u)];
    target = [lerp(-1.5, 0.5, u), lerp(3.0, 3.4, u), lerp(-3.5, -3.0, u)];
    fov = 40;
    const rack = smoothstep(4.9, 5.5, t);
    focusAt = [lerp(-1.5, FISHER_FEET[0], rack), lerp(3.2, 5.2, rack), lerp(-2.4, FISHER_FEET[2], rack)];
    aperture = 210;
  } else {
    const u = easeInOutSine(clamp((t - CUT_B) / 2.75, 0, 1));
    shot = 'reveal';
    eye = [lerp(12, 16, u), lerp(8.5, 31, u), lerp(24, 49, u)];
    target = [lerp(0, -1, u), lerp(3.4, 1.4, u), lerp(-3, -6, u)];
    fov = lerp(38, 36, u);
    focusAt = [0, 3, -3];
    aperture = lerp(240, 300, u);
  }
  const focus = Math.hypot(focusAt[0] - eye[0], focusAt[1] - eye[1], focusAt[2] - eye[2]);
  return { shot, eye, target, fov, focus, aperture: aperture * apertureScale };
}

/** 纯函数求值：相机逐帧，积木与角色按 stepFrames 定格。 */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, DURATION_SEC);

  const whole = Math.max(0, Math.floor(frame));
  const heldFrame = quantizeFrame(whole, p.stepFrames);
  const drawIdx = cadenceIndex(whole, p.stepFrames);
  const heldT = clamp(heldFrame / NATIVE_FPS, 0, DURATION_SEC);
  const stepSec = p.stepFrames / NATIVE_FPS;

  const parts = KUN_PLAN.map((_, i) => partState(i, heldT, stepSec, p.snapOvershoot));
  const seatedCount = parts.filter((q) => q.state === 'seated').length;

  let title = { scale: 0, tag: 0 };
  if (heldT >= TITLE_AT) {
    const k = Math.floor((heldT - TITLE_AT) / stepSec + 1e-6);
    const pops = [0.55, 1.12, 0.96, 1];
    const tagK = k - 4;
    title = { scale: pops[Math.min(k, 3)], tag: tagK < 0 ? 0 : pops[Math.min(tagK, 3)] };
  }

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/studded-block-stopmotion', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      heldFrame,
      heldT,
      drawIdx,
      params: p,
      cam: cameraAt(t, p.apertureScale),
      parts,
      seatedCount,
      fisher: fisherPose(heldT, drawIdx, stepSec),
      boatBob: 0.06 * Math.sin(drawIdx * 1.9),
      waves: waveTiles(heldT, drawIdx),
      spout: spoutState(heldT, drawIdx, stepSec),
      title,
      flickerGain: 1 + p.flickerAmp * (hash1d(drawIdx, 77) * 2 - 1),
    },
  };
}
