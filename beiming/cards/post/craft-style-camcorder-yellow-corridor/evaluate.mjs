// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 backrooms 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/backrooms/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 黄廊手持录像：一盘录像带的全部时间曲线（机位、手持、对焦、曝光、灯、磁带事件、屏显）。
// 纯数据求值：只依赖帧号，乱序调用结果一致。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = card.id;
export const NATIVE_FPS = 24;
export const FILM_SEC = 10;
/** 磁带噪声按 30 Hz 换花样，和出片帧率无关。 */
export const TAPE_HZ = 30;

/** 一镜到底的节拍（秒）。只有磁带出事的地方才有“剪辑”。 */
export const BEATS = Object.freeze({
  rollInEnd: 0.45,
  titleFrom: 0.35,
  titleClearAt: 2.05,
  blackouts: Object.freeze([[2.25, 2.35], [2.43, 2.53], [2.62, 2.74]]),
  walkEaseFrom: 2.15,
  walkStopAt: 2.5,
  turnFrom: 2.95,
  turnTo: 3.6,
  readLockAt: 3.95,
  turnBackFrom: 5.7,
  turnBackTo: 6.4,
  zoomFrom: 6.0,
  zoomTo: 6.55,
  shadowFrom: 6.55,
  shadowTo: 7.22,
  breathFrom: 6.72,
  breathTo: 7.28,
  tearFrom: 7.55,
  tearTo: 7.72,
  batteryLowAt: 9.15,
  batteryDieAt: 9.35,
  breakFrom: 9.55,
  blankAt: 9.74,
});
const TEAR_CUT = (BEATS.tearFrom + BEATS.tearTo) / 2;

/** 墙上告示的字（只用仓库思源黑体子集里有的字，自测逐字核对）。 */
export const NOTICE = Object.freeze({
  head: '远洋聘书',
  sub: '回复截止 06:00',
  items: Object.freeze(['1  导航 · 吴淞口 23km', '2  识别中…未能识别', '3  提醒 · 已发送']),
});

/** 屏显字（只用卡内点阵表里有的字形，自测逐字核对）。 */
export const OSD_TEXT = Object.freeze({
  title: Object.freeze(['SEA OFFICE', 'TAPE 07']),
  rec: 'REC',
  date: '1997.12.14',
  clockBefore: 'AM 3:12',
  clockAfter: 'AM 5:54',
});

/** 远处那个影子：大厅深处、死灯区里横游过去的鲲。 */
export const SHADOW = Object.freeze({ z: -28.5, y: 1.62, length: 3.6, speed: 1.1, crossAt: 6.95 });

const EYE_Y = 1.56;
const STEP_M = 0.68;
const NOTICE_Z = -2.4;
const FLOOR_POSE = Object.freeze({ x: -0.32, y: 0.13, z: -1.7, yaw: -0.045, pitch: 0.06, roll: -0.13, fov: 50 });

function ease(a, b, t) {
  return smoothstep(0, 1, clamp((t - a) / (b - a), 0, 1));
}

/** 关键点插值：相邻两点之间走平滑缓动；toSpace/fromSpace 可换到倒数空间（对焦用屈光度插值）。 */
function keyed(keys, t, toSpace = (v) => v, fromSpace = (v) => v) {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (t <= keys[i][0]) {
      const [ta, va] = keys[i - 1];
      const [tb, vb] = keys[i];
      return fromSpace(lerp(toSpace(va), toSpace(vb), ease(ta, tb, t)));
    }
  }
  return keys[keys.length - 1][1];
}

/** 走过的路程：匀速 1.15 m/s，灯开始坏时减速停下。 */
function walked(t) {
  const v = 1.15;
  const a = BEATS.walkEaseFrom;
  const b = BEATS.walkStopAt;
  if (t <= a) return v * t;
  const u = clamp((t - a) / (b - a), 0, 1);
  return v * a + v * (b - a) * (u - 0.5 * u * u);
}

/** 灯的总闸：三次约 0.1 s 的熄灭，复燃瞬间先亮一半。 */
export function lightMaster(t) {
  for (const [a, b] of BEATS.blackouts) {
    if (t >= a && t < b) return 0;
    if (t >= b && t < b + 0.05) return 0.55;
  }
  return 1;
}

const FEAR_KEYS = [[0, 0.12], [2.15, 0.16], [2.4, 0.62], [3.0, 0.55], [4.6, 0.3], [6.2, 0.45], [6.6, 0.88], [7.55, 0.92]];
// 对焦距离（米），在屈光度空间插值：拉近时远处才真正糊，拉到无穷远时远处几乎不糊。
const FOCUS_KEYS = [
  [0, 0.45], [0.32, 14], [0.48, 4.2], [0.62, 7.5], [2.9, 7], [3.3, 2.6], [3.62, 0.55], [3.8, 1.35], [3.95, 0.95],
  [5.7, 0.95], [6.3, 4.2], [6.55, 1.15], [6.72, 60], [6.78, 25], [7.21, 25], [7.28, 1.4], [7.34, 1.7], [7.4, 25], [7.6, 25],
];
const AWB_KEYS = [[0, [0.86, 0.8, 1.18]], [0.45, [0.9, 0.86, 1.08]], [1.1, [1.0, 0.97, 0.9]]];

function awbAt(t) {
  let base;
  if (t >= TEAR_CUT) base = [0.98, 1.02, 0.86];
  else {
    const i = t <= AWB_KEYS[1][0] ? 1 : 2;
    const [ta, ca] = AWB_KEYS[i - 1];
    const [tb, cb] = AWB_KEYS[i];
    const u = ease(ta, tb, t);
    base = ca.map((c, k) => lerp(c, cb[k], u));
  }
  return [base[0] + 0.025 * Math.sin(t * 0.9), base[1], base[2] - 0.02 * Math.sin(t * 0.7 + 1)];
}

/** 自动曝光：目标增益跟着画面亮度走，带约 0.42 s 的滞后；熄灯时增益爬高、复燃后过曝再回落。 */
export function exposureGain(t) {
  const step = 1 / 120;
  const tau = 0.42;
  const k = 1 - Math.exp(-step / tau);
  let g = 1;
  const end = Math.min(t, BEATS.batteryDieAt);
  for (let s = 0; s < end; s += step) {
    const level = 0.05 + 0.95 * lightMaster(s);
    const target = clamp(1 / (level * 0.94 + 0.06), 1, 3.4);
    g += (target - g) * k;
  }
  return g;
}

function basePose(t) {
  const p = { x: 0, y: EYE_Y, z: 1.0 - walked(Math.min(t, BEATS.turnFrom)), yaw: 0, pitch: -0.02, roll: 0, fov: 52 };
  const u1 = ease(BEATS.turnFrom, BEATS.turnTo, t);
  if (u1 > 0) {
    p.x = lerp(0, 0.25, u1);
    p.y = lerp(EYE_Y, 1.4, u1);
    p.z = lerp(p.z, NOTICE_Z, u1);
    p.yaw = lerp(0, Math.PI / 2, u1);
    p.pitch = lerp(-0.02, 0, u1);
  }
  const u2 = ease(BEATS.turnBackFrom, BEATS.turnBackTo, t);
  if (u2 > 0) {
    p.x = lerp(0.25, 0.08, u2);
    p.y = lerp(1.4, 1.5, u2);
    p.yaw = lerp(Math.PI / 2, 0.015, u2);
    p.pitch = lerp(0, 0.012, u2);
  }
  p.fov = lerp(52, 27, ease(BEATS.zoomFrom, BEATS.zoomTo, t));
  return p;
}

function gaitWeight(t) {
  if (t < BEATS.turnFrom) return 1 - ease(BEATS.walkEaseFrom, BEATS.walkStopAt, t);
  if (t < BEATS.turnTo) return 0.45 * Math.sin(Math.PI * (t - BEATS.turnFrom) / (BEATS.turnTo - BEATS.turnFrom));
  if (t > BEATS.turnBackFrom && t < BEATS.turnBackTo) {
    return 0.25 * Math.sin(Math.PI * (t - BEATS.turnBackFrom) / (BEATS.turnBackTo - BEATS.turnBackFrom));
  }
  return 0;
}

/** 手持：步态（一步一颠、两步一晃）+ 呼吸 0.25 Hz + 三个频率的抖动，抖动幅度跟恐惧走；屏息时全部冻住。 */
function handheldPose(t, fear, amount) {
  const p = basePose(t);
  const hold = ease(BEATS.breathFrom, BEATS.breathFrom + 0.05, t) * (1 - ease(BEATS.breathTo, BEATS.breathTo + 0.07, t));
  const live = amount * (1 - hold);
  if (live <= 0) return p;
  const phase = ((walked(t) + 0.55 * Math.max(0, t - BEATS.turnFrom)) / STEP_M) * Math.PI;
  const gw = gaitWeight(t);
  const bob = 0.026 * (Math.abs(Math.sin(phase)) - 0.63) * gw;
  const sway = 0.022 * Math.sin(phase) * gw;
  const breath = Math.sin(2 * Math.PI * 0.25 * t);
  const tr = (ph) => Math.sin(2 * Math.PI * 1.3 * t + ph) + 0.5 * Math.sin(2 * Math.PI * 4.1 * t + ph * 1.7)
    + 0.25 * Math.sin(2 * Math.PI * 8.7 * t + ph * 2.3);
  const rotAmp = 0.0015 + 0.01 * fear;
  const posAmp = 0.002 + 0.008 * fear;
  const right = [Math.cos(p.yaw), Math.sin(p.yaw)];
  p.x += live * (sway * right[0] + posAmp * 0.5 * tr(0.3) * right[0]);
  p.z += live * (sway * right[1] + posAmp * 0.5 * tr(0.3) * right[1]);
  p.y += live * (bob + 0.005 * breath + posAmp * 0.4 * tr(2.1));
  p.yaw += live * (0.006 * Math.sin(phase + 0.4) * gw + rotAmp * tr(1.1));
  p.pitch += live * (0.004 * breath + 0.5 * rotAmp * tr(4.2));
  p.roll += live * (0.012 * Math.sin(phase + 0.6) * gw + 0.6 * rotAmp * tr(5.3));
  return p;
}

function tearEnvelope(t) {
  const a = ease(BEATS.tearFrom, BEATS.tearFrom + 0.03, t) * (1 - ease(BEATS.tearTo - 0.03, BEATS.tearTo, t));
  const b = ease(BEATS.breakFrom, BEATS.breakFrom + 0.04, t);
  return Math.max(a, t < BEATS.blankAt ? b : 0);
}

/** Pure data evaluation for one frame. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, FILM_SEC);
  // 电池耗尽后画面定格：场景时间停在那一刻，磁带噪声照走。
  const sceneT = Math.min(t, BEATS.batteryDieAt);
  const afterTear = sceneT >= TEAR_CUT;

  const fear = afterTear ? 0 : keyed(FEAR_KEYS, sceneT);
  const pose = afterTear ? { ...FLOOR_POSE } : handheldPose(sceneT, fear, p.handheld);
  const focus = afterTear ? 5 : keyed(FOCUS_KEYS, sceneT, (d) => 1 / d, (q) => 1 / q);
  const zoomed = ease(BEATS.zoomFrom, BEATS.zoomTo, sceneT) * (afterTear ? 0 : 1);
  const aperture = lerp(1, 4.5, zoomed);

  const shadowOn = ease(BEATS.shadowFrom, BEATS.shadowFrom + 0.05, sceneT) * (1 - ease(BEATS.shadowTo - 0.02, BEATS.shadowTo + 0.01, sceneT));
  const typed = Math.max(0, Math.floor((t - BEATS.titleFrom) * 14));
  const bars = t < TEAR_CUT ? 3 : t < BEATS.batteryLowAt ? 1 : 0;
  const blinkHz = t < BEATS.batteryLowAt ? 2 : 4;
  const blinking = t >= TEAR_CUT && (t * blinkHz) % 1 > 0.6;

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/camcorder-yellow-corridor', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      sceneT,
      act: stage.act,
      actName: stage.name,
      params: p,
      pose,
      fear,
      focus,
      aperture,
      lightMaster: lightMaster(sceneT),
      extraDead: afterTear,
      exposure: exposureGain(t),
      awb: awbAt(sceneT),
      tapeFrame: Math.floor(t * TAPE_HZ + 1e-6),
      // 竖滚：开机时画面从下往上滚入；电池耗尽时画面掉帧往上滚走。
      rollIn: t < BEATS.rollInEnd ? 1 - smoothstep(0, 1, t / BEATS.rollInEnd)
        : t >= BEATS.breakFrom && t < BEATS.blankAt ? 0.4 * ease(BEATS.breakFrom, BEATS.blankAt, t) : 0,
      tear: tearEnvelope(t),
      tearY: t < BEATS.breakFrom ? lerp(0.78, 0.22, ease(BEATS.tearFrom, BEATS.tearTo, t)) : lerp(0.3, 0.85, ease(BEATS.breakFrom, BEATS.blankAt, t)),
      blank: t >= BEATS.blankAt,
      shadow: { on: shadowOn, x: (sceneT - SHADOW.crossAt) * SHADOW.speed, phase: sceneT / 3.4 },
      osd: {
        rec: t < BEATS.blankAt,
        clock: t < TEAR_CUT ? OSD_TEXT.clockBefore : OSD_TEXT.clockAfter,
        date: OSD_TEXT.date,
        bars,
        batteryVisible: t < BEATS.blankAt && !blinking,
        titleLines: t < BEATS.titleClearAt ? OSD_TEXT.title : [],
        titleTyped: typed,
      },
    },
  };
}
