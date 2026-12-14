// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 urban-sketch 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/urban-sketch/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 街头速写淡彩：一页渔港写生的时间表、镜头与动态角色求值。
// 纸面上的墨线按笔顺时钟画出、颜色按到达场漫开，都只吃时间 t；鲲、渔人、海鸥、水柱的姿态按 boilStep 定格（默认一拍二），
// 镜头、飞行位置与行笔一拍一（24 fps）。纯同构模块，只吃整数帧，乱序求值结果一致。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams, stageOf } from '../../_style-lib/card-kit.mjs';
import {
  cadenceIndex, clamp, easeInCubic, easeInOutCubic, easeInOutSine, easeOutBack, easeOutCubic, fbm2d, lerp, quantizeFrame, smoothstep,
} from '../../_style-lib/noise.mjs';

export const CARD_ID = card.id;
export const STYLE_ID = 'bm/reportage-stroke-tint';
export const PARAMS_SPEC = card.params;
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
/** 整页纸的坐标：16:9，整页拉远时正好占满 1280 宽的画面。 */
export const PAGE_W = 2000;
export const PAGE_H = 1125;
export const HORIZON_Y = 468;

/** 静态墨线各组的开画与画完秒数：先海平线，再从左往右（岬角、灯塔、防波堤、房子、船、水纹）。 */
export const PEN_GROUPS = Object.freeze({
  horizon: [0.05, 0.55],
  clouds: [0.4, 0.95],
  headland: [0.3, 1.2],
  lighthouse: [0.85, 1.55],
  farHill: [1.0, 1.4],
  breakwater: [1.2, 2.0],
  boats: [1.85, 2.9],
  town: [1.65, 3.05],
  water: [2.2, 3.2],
});
/** 鲲、水柱与颜色源点（页面坐标）。颜色从水柱根部开始漫开。 */
export const KUN = Object.freeze({ x: 1010, y: HORIZON_Y + 1, half: 200, height: 62 });
export const SPOUT = Object.freeze({ x: 930, y: 414, t: 4.35, height: 150 });
export const FLUKE_X = 1252;
export const FISHER = Object.freeze({ x: 1105, y: 641, height: 100 });
/** 落款：北冥两字与日期的书写窗口。 */
export const SIGN = Object.freeze({ title: [7.45, 8.55], note: [8.55, 8.98], sun: [8.98, 9.2] });
/** 屋顶上的海鸥：停的位置与起飞时刻（颜色漫到码头时被惊飞）。 */
export const GULLS = Object.freeze([
  { x: 1503, y: 476, t0: 5.95, vx: -175, vy: -52, ph: 0.0 },
  { x: 1612, y: 505, t0: 6.1, vx: -150, vy: -66, ph: 1.7 },
  { x: 1812, y: 423, t0: 6.25, vx: -190, vy: -40, ph: 3.1 },
  { x: 1930, y: 484, t0: 6.4, vx: -165, vy: -58, ph: 4.4 },
]);
/** 水面波圈的起始秒数：鲲浮起两圈，下潜两圈；每圈约 2.6 秒散尽。 */
export const RING_STARTS = Object.freeze([3.55, 4.4, 7.0, 7.75]);
export const RING_LIFE = 2.6;
/** 湿边：颜色到达后 0.22 秒铺满，前沿后 0.17 秒处颜料堆得最深。 */
export const WET_SPREAD = 0.22;
export const WET_FRONT = Object.freeze({ gain: 0.6, at: 0.17, width: 0.1 });

const span = ([a, b], t) => clamp((t - a) / (b - a), 0, 1);

/** 颜色到达一点的时刻（秒）：从水柱根部按 bloomSpeed 漫开，竖向略慢，两层噪声让前沿像菜花一样不规则。 */
export function arrivalAt(x, y, speed = 440) {
  const dx = x - SPOUT.x;
  const dy = (y - SPOUT.y) * 1.25;
  const d = Math.max(0, Math.hypot(dx, dy) - 24);
  const coarse = (fbm2d(x * 0.0021, y * 0.0021, { octaves: 3, seed: 71 }) - 0.5) * 2 * 150;
  const fine = (fbm2d(x * 0.0093, y * 0.0093, { octaves: 2, seed: 113 }) - 0.5) * 2 * 36;
  return SPOUT.t + Math.max(0, d + coarse + fine) / speed;
}

/** 颜色到达后经过 e 秒时的颜料强度：0.22 秒铺满，前沿后一道深色湿边，干后回到 1。 */
export function washPigment(e) {
  if (e <= 0) return 0;
  const u = e >= WET_SPREAD ? 1 : e / WET_SPREAD;
  const z = (e - WET_FRONT.at) / WET_FRONT.width;
  return u * u * (3 - 2 * u) + WET_FRONT.gain * Math.exp(-z * z);
}

/** 一拍一的整页镜头：跟着笔从左往右，转到鲲、微推，跟颜色拉开，最后拉到整页。 */
const CAM_KEYS = [
  { t: 0.0, cx: 690, cy: 520, s: 1.15, ease: easeInOutSine },
  { t: 3.1, cx: 1380, cy: 600, s: 1.08, ease: easeInOutCubic },
  { t: 4.25, cx: 1040, cy: 512, s: 1.24, ease: easeOutCubic },
  { t: 4.9, cx: 1030, cy: 505, s: 1.29, ease: easeInOutCubic },
  { t: 6.9, cx: 1080, cy: 585, s: 0.84, ease: easeInOutCubic },
  { t: 8.1, cx: PAGE_W / 2, cy: PAGE_H / 2, s: 0.64, ease: null },
];
export function cameraAt(t) {
  let a = CAM_KEYS[0];
  let b = CAM_KEYS[CAM_KEYS.length - 1];
  let cam;
  if (t >= b.t) cam = { cx: b.cx, cy: b.cy, s: b.s };
  else {
    for (let i = 0; i < CAM_KEYS.length - 1; i++) {
      if (t < CAM_KEYS[i + 1].t) { a = CAM_KEYS[i]; b = CAM_KEYS[i + 1]; break; }
    }
    const k = a.ease(clamp((t - a.t) / (b.t - a.t), 0, 1));
    cam = { cx: lerp(a.cx, b.cx, k), cy: lerp(a.cy, b.cy, k), s: lerp(a.s, b.s, k) };
  }
  // 画面永远不出纸边。
  const s = Math.max(cam.s, 0.64);
  const hw = 640 / s;
  const hh = 360 / s;
  return {
    cx: clamp(cam.cx, hw, PAGE_W - hw),
    cy: clamp(cam.cy, hh, PAGE_H - hh),
    s,
  };
}

/** 鲲：浮起、喷水、下潜，鲲尾扬起又沉下。 */
function kunAt(t, poseT) {
  const rise = easeOutCubic(span([3.45, 4.35], t));
  const sink = easeInCubic(span([6.9, 7.9], t));
  const flukeU = span([7.5, 9.7], t);
  return {
    rise,
    sink,
    lift: rise * (1 - sink),
    inkP: easeInOutSine(span([3.45, 4.2], t)),
    breath: Math.sin(poseT * 2.1) * 0.03,
    fluke: Math.sin(Math.PI * flukeU) ** 1.3,
    flukeTilt: Math.sin(Math.PI * 2 * flukeU) * 0.12,
    rings: RING_STARTS.map((s) => t - s),
  };
}

function spoutAt(t, poseT) {
  return {
    up: easeOutCubic(span([4.3, 4.78], t)),
    erase: easeInOutSine(span([5.3, 6.1], t)),
    mist: smoothstep(4.4, 4.85, t) * (1 - smoothstep(5.7, 6.7, t)),
    dropT: poseT - 4.4,
  };
}

/** 渔人：先站着理绳，看见鲲蹲一下再伸手指过去，鲲尾扬起时挥手。姿态只吃定格时刻。 */
function fisherAt(poseT, speed) {
  const crouch = Math.exp(-(((poseT - 4.5) / 0.09) ** 2)) * 4;
  const point = poseT < 4.62 ? 0 : poseT < 7.25 ? easeOutBack(span([4.62, 4.95], poseT)) : 1 - easeInOutCubic(span([7.25, 7.6], poseT));
  const wave = smoothstep(7.75, 8.0, poseT) * (1 - smoothstep(9.35, 9.6, poseT));
  return {
    x: FISHER.x,
    y: FISHER.y,
    crouch,
    point,
    wave,
    waveSwing: Math.sin(poseT * 9.5),
    coil: Math.sin(poseT * 3.2) * (1 - smoothstep(4.3, 4.5, poseT)),
    drawP: span([1.85, 2.35], poseT),
    colourAt: arrivalAt(FISHER.x, FISHER.y - 50, speed),
  };
}

function gullsAt(t, poseT) {
  return GULLS.map((g, i) => {
    const air = Math.max(0, t - g.t0);
    const flying = air > 0;
    const climb = flying ? Math.min(air, 0.5) ** 2 * 60 : 0;
    return {
      i,
      flying,
      x: g.x + g.vx * air,
      y: g.y + g.vy * air - climb + (flying ? Math.sin(air * 2.6 + g.ph) * 9 : 0),
      flap: flying ? Math.sin(poseT * 15 + g.ph) : 0,
      size: 1 + i * 0.06,
      drawP: span([2.6 + i * 0.1, 2.85 + i * 0.1], t),
    };
  });
}

export function evaluate(_ctx, params = {}, f = 0, _dt = 0) {
  const p = resolveStyleParams(card, params);
  // dt 是宿主给的帧长，不是帧内偏移；时间只由整数帧决定。
  const frame = Number.isFinite(f) ? Math.max(0, Math.floor(f)) : 0;
  const t = frame / NATIVE_FPS;
  const poseFrame = quantizeFrame(frame, p.boilStep);
  const poseT = poseFrame / NATIVE_FPS;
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
      poseFrame,
      poseT,
      boilStep: cadenceIndex(frame, p.boilStep),
      camera: cameraAt(t),
      penDone: span([PEN_GROUPS.horizon[0], PEN_GROUPS.water[1]], t),
      colourStarted: t >= SPOUT.t,
      kun: kunAt(t, poseT),
      spout: spoutAt(t, poseT),
      fisher: fisherAt(poseT, p.bloomSpeed),
      gulls: gullsAt(t, poseT),
      sign: {
        title: span(SIGN.title, t),
        note: span(SIGN.note, t),
        sun: span(SIGN.sun, t),
      },
    },
  };
}
