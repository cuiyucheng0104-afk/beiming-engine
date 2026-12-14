// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 impasto 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/impasto/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 刮刀厚涂：《北冥破晓》这幅厚油画的时间表、镜头、光与会动的东西的姿态。
// 这个画种要清楚：全片 24 fps 一拍一平滑走，不抽帧；静止的颜料永不重画，只有故事里动的东西才动。
// 纯同构模块，时间只由整数帧决定。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams, stageOf } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeInOutSine, easeOutBack, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = card.id;
export const STYLE_ID = 'bm/palette-knife-thick';
export const PARAMS_SPEC = card.params;
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
/** 画面坐标（设计单位）；镜头 zoom = 1 时正好看到整幅。 */
export const PLATE_W = 1280;
export const PLATE_H = 720;
export const HORIZON_Y = 392;
export const SUN = Object.freeze({ x: 902, y: 392, r: 42 });
/** 鲲在水线中部的锚点、船在水线上的锚点。 */
export const KUN_HOME = Object.freeze({ x: 742, y: 478 });
export const BOAT_HOME = Object.freeze({ x: 318, y: 592 });
/** 彩色从鲲身边一圈圈往外刮开：起点、开始时刻、每秒半径、纵向压扁（透视）。 */
export const COLOUR_WAVE = Object.freeze({ x: 742, y: 452, start: 4.7, speed: 330, squash: 1.3 });

/** 故事的节拍（秒）。 */
export const BEATS = Object.freeze({
  sunLay: [0.45, 1.35],
  goldPath: [1.4, 3.1],
  swell: [2.75, 4.4],
  kunRise: [3.15, 4.6],
  splash: [4.3, 5.4],
  rakeDown: [6.15, 6.95],
  rakeUp: [7.2, 7.95],
  crouch: [6.85, 7.3],
  raise: [7.3, 7.9],
  title: [7.25, 8.75],
  drift: [0, 6.7],
  push: [6.7, 9.7],
});

const span = ([a, b], t) => clamp((t - a) / (b - a), 0, 1);

/** 某一点被刮成彩色的时刻（秒）：离鲲越远越晚。 */
export function colourTimeAt(x, y) {
  const dx = x - COLOUR_WAVE.x;
  const dy = (y - COLOUR_WAVE.y) * COLOUR_WAVE.squash;
  return COLOUR_WAVE.start + Math.sqrt(dx * dx + dy * dy) / COLOUR_WAVE.speed;
}

/** 镜头：前段缓慢横移带一点推，后段推向鲲与船；中心与缩放都保证不看出画外。 */
export function cameraAt(t) {
  const d = easeInOutSine(span(BEATS.drift, t));
  const p = easeInOutCubic(span(BEATS.push, t));
  const cx0 = lerp(624, 660, d), cy0 = lerp(372, 380, d), z0 = lerp(1.05, 1.085, d);
  return {
    cx: lerp(cx0, 600, p),
    cy: lerp(cy0, 404, p),
    zoom: lerp(z0, 1.22, p),
  };
}

/**
 * 光：从太阳那一侧斜照。前六秒随日出缓缓抬高，高潮压到掠射角让每道颜料脊都亮，再回落。
 * 返回指向光源的单位向量（屏幕 x 向右、y 向下、z 朝观众）与掠射程度 rake ∈ [0, 1]。
 */
export function lightAt(t, azimuthDeg = -32) {
  const rake = smoothstep(BEATS.rakeDown[0], BEATS.rakeDown[1], t) * (1 - smoothstep(BEATS.rakeUp[0], BEATS.rakeUp[1], t));
  const climb = lerp(44, 52, smoothstep(0, 6, t));
  const settle = t > BEATS.rakeUp[0] ? lerp(52, 47, span([BEATS.rakeUp[0], 9.5], t)) : climb;
  const elev = lerp(settle, 13, rake) * Math.PI / 180;
  const az = (azimuthDeg + 10 * rake) * Math.PI / 180;
  const c = Math.cos(elev);
  return { dir: [Math.cos(az) * c, Math.sin(az) * c, Math.sin(elev)], rake };
}

/** 鲲：先鼓起水面，再带着回弹浮出，最后随呼吸轻浮。dy > 0 表示还在水下。 */
export function kunPoseAt(t) {
  const p = span(BEATS.kunRise, t);
  const e = p <= 0 ? 0 : easeOutBack(p, 1.25);
  const breathe = 3 * Math.sin((2 * Math.PI * (t - BEATS.kunRise[1])) / 3.2) * smoothstep(BEATS.kunRise[1], BEATS.kunRise[1] + 0.8, t);
  return {
    dx: lerp(26, 0, easeOutCubic(p)),
    dy: (1 - e) * 150 + breathe,
    rise: p,
  };
}

/** 船：轻轻起伏，鲲出水时被推一下再慢慢平息。 */
export function boatPoseAt(t) {
  const k = t - 3.8;
  const wake = k > 0 ? 6 * Math.exp(-k / 0.9) * Math.sin((2 * Math.PI * k) / 1.15) : 0;
  return { dx: 0.8 * Math.sin((2 * Math.PI * t) / 5.3), dy: 2.2 * Math.sin((2 * Math.PI * t) / 2.7) + wake };
}

/** 渔人：先蹲一下蓄力，再把手臂举向鲲，过头一点再落定。armDeg 是上臂相对竖直向下的角度。 */
export function fisherPoseAt(t) {
  const c = span(BEATS.crouch, t);
  const dip = Math.sin(Math.PI * c) * 5;
  const r = span(BEATS.raise, t);
  const lift = r <= 0 ? 0 : easeOutBack(r, 2.2);
  return { dip, armDeg: lerp(18, 148, lift), elbowDeg: lerp(12, -24, lift) };
}

export function evaluate(_ctx, params = {}, f = 0, _dt = 0) {
  const p = resolveStyleParams(card, params);
  // dt 是宿主给的帧长，不是帧内偏移；时间只由整数帧决定，乱序求值结果一致。
  const frame = Number.isFinite(f) ? Math.max(0, Math.floor(f)) : 0;
  const t = frame / NATIVE_FPS;
  const stage = stageOf(t, DURATION_SEC);
  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: STYLE_ID, fps: NATIVE_FPS }),
      frame,
      t,
      u: stage.u,
      act: stage.act,
      actName: stage.name,
      params: p,
      camera: cameraAt(t),
      light: lightAt(t, p.lightAzimuthDeg),
      sunLay: span(BEATS.sunLay, t),
      goldPath: span(BEATS.goldPath, t),
      swell: span(BEATS.swell, t),
      kun: kunPoseAt(t),
      splash: span(BEATS.splash, t),
      boat: boatPoseAt(t),
      fisher: fisherPoseAt(t),
      waveRadius: Math.max(0, t - COLOUR_WAVE.start) * COLOUR_WAVE.speed,
      title: span(BEATS.title, t),
    },
  };
}
