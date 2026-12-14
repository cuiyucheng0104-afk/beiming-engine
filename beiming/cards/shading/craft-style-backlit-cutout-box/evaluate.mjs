// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 paper-lantern 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/paper-lantern/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 背光镂空盒：数据侧。一只放在桌上的北冥夜港灯箱：开灯后灯源先亮，各层纸由后往前依次透光，
// 港口窗格一扇扇亮起；镜头从盒外推进盒内，鲲从两层浪纸之间浮起、背上镂孔逐个透光，沉下后鹏从同一处升起掠过月亮，
// 最前层展开一条镂出「北冥」的字条并翻落一枚印章。时刻全部由 30 fps 帧号算出；纸片只平移、绕支点转、单轴展开。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInCubic, easeInOutCubic, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
export const FRAME_ASPECT = 16 / 9;
/** 竖直视场角（度）：小镜头钻进浅盒子的窄视角。 */
export const VFOV_DEG = 26;
const TAN_HALF = Math.tan((VFOV_DEG * Math.PI) / 360);

/** 灯箱内腔（m）：盒口在 z = 0，背板在 z = −depth；y 朝上。 */
export const CAVITY = Object.freeze({ halfW: 0.3, halfH: 0.17, depth: 0.15 });
/** 木框宽（m），框面与盒口同在 z = 0。 */
export const FRAME_RIM = 0.032;

/**
 * 纸层表，从后往前。tone 是明度阶梯的档位（0 最亮最透，6 最暗），也是开灯先后的顺序；
 * trans 是背光透过这层纸的比例。鲲和鹏是同一档的「故事层」。
 */
export const SHEETS = Object.freeze([
  Object.freeze({ id: 'sky', z: -0.15, tone: -1, trans: 0.95 }),
  Object.freeze({ id: 'peaks', z: -0.128, tone: 0, trans: 0.86 }),
  Object.freeze({ id: 'shelf', z: -0.112, tone: 1, trans: 0.64 }),
  Object.freeze({ id: 'swellFar', z: -0.097, tone: 2, trans: 0.46 }),
  Object.freeze({ id: 'peng', z: -0.0885, tone: 3, trans: 0.32 }),
  Object.freeze({ id: 'kun', z: -0.086, tone: 3, trans: 0.18 }),
  Object.freeze({ id: 'swellNear', z: -0.076, tone: 4, trans: 0.16 }),
  Object.freeze({ id: 'harbor', z: -0.06, tone: 5, trans: 0.1 }),
  Object.freeze({ id: 'shore', z: -0.036, tone: 6, trans: 0.05 }),
  Object.freeze({ id: 'title', z: -0.031, tone: 6, trans: 0.05 }),
  Object.freeze({ id: 'seal', z: -0.0302, tone: 6, trans: 0.18 }),
]);
export const TONE_COUNT = 7;
export const sheetById = (id) => SHEETS.find((s) => s.id === id);

/** 明度阶梯：每档相对主色往纸白（正）或往墨黑（负）混合的比例。 */
export const LADDER_MIX = Object.freeze([0.42, 0.15, -0.16, -0.36, -0.5, -0.7, -0.88]);
export const PAPER_WHITE = Object.freeze([236, 240, 248]);
export const PAPER_INK = Object.freeze([4, 5, 12]);

function hexRgb(hex) {
  const s = String(hex).trim().replace(/^#/, '');
  const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s.slice(0, 6);
  const v = Number.parseInt(full, 16);
  if (!Number.isFinite(v) || full.length !== 6) return [128, 128, 128];
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/** 由一个主色推出整盒纸的明度阶梯（显示空间 0..255），以及天幕顶部与地平线两色。 */
export function paperLadder(tintHex) {
  const tint = hexRgb(tintHex);
  const mixTo = (k) => tint.map((c, i) => Math.round(k >= 0 ? lerp(c, PAPER_WHITE[i], k) : lerp(c, PAPER_INK[i], -k)));
  return {
    tones: LADDER_MIX.map(mixTo),
    skyTop: mixTo(-0.9),
    skyLow: mixTo(-0.6),
  };
}
export { hexRgb };

// ---------------------------------------------------------------- 场景几何（单位 m，各层自己的平面坐标）

/** 月亮是天幕上的一个透光圆孔；背光中心在月亮下方偏左。 */
export const MOON = Object.freeze({ x: 0.125, y: 0.092, r: 0.021 });
export const BACKLIGHT_AT = Object.freeze([0.1, 0.055]);

/** 港口：坡地上的房子（墙宽、墙顶、屋脊）和灯塔；窗格是透光孔，order 是亮起顺序。 */
export const HOUSES = Object.freeze([
  Object.freeze({ x0: -0.25, x1: -0.214, wall: -0.018, apex: -0.004 }),
  Object.freeze({ x0: -0.198, x1: -0.164, wall: -0.014, apex: 0.002 }),
  Object.freeze({ x0: -0.148, x1: -0.116, wall: -0.022, apex: -0.008 }),
  Object.freeze({ x0: -0.1, x1: -0.076, wall: -0.028, apex: -0.016 }),
  Object.freeze({ x0: -0.064, x1: -0.046, wall: -0.034, apex: -0.024 }),
]);
export const WINDOW_HALF = Object.freeze([0.0034, 0.0042]);
export const WINDOWS = Object.freeze([
  Object.freeze({ x: -0.241, y: -0.0265, order: 6 }),
  Object.freeze({ x: -0.223, y: -0.0265, order: 2 }),
  Object.freeze({ x: -0.19, y: -0.0225, order: 4 }),
  Object.freeze({ x: -0.172, y: -0.0225, order: 0 }),
  Object.freeze({ x: -0.14, y: -0.0305, order: 5 }),
  Object.freeze({ x: -0.124, y: -0.0305, order: 1 }),
  Object.freeze({ x: -0.088, y: -0.0365, order: 3 }),
  Object.freeze({ x: -0.055, y: -0.0415, order: 7 }),
]);
export const LIGHTHOUSE = Object.freeze({
  x: -0.012, base: -0.05, top: 0.004, halfBase: 0.0062, halfTop: 0.0042,
  lampTop: 0.013, lampHalf: 0.0048, capTop: 0.02, capHalf: 0.0056,
  glass: Object.freeze({ half: 0.0034, y0: 0.0052, y1: 0.0118 }),
});

/** 鲲：身体中心在故事层上的位置与升降时刻；背上 7 个镂孔加一只眼。 */
export const KUN = Object.freeze({
  x: 0.088, yLow: -0.084, yHigh: -0.024,
  riseFrom: 3.7, riseTo: 5.1, sinkFrom: 6.3, sinkTo: 7.2,
  spotsFrom: 5.0, spotGap: 0.13, eyeAt: 4.9,
  halfLen: 0.072, halfH: 0.022,
});
export const KUN_SPOTS = Object.freeze(Array.from({ length: 7 }, (_, i) => {
  const x = lerp(0.044, -0.046, i / 6);
  const top = KUN.halfH * Math.sqrt(Math.max(0, 1 - (x / KUN.halfLen) ** 2));
  return Object.freeze({ x, y: top - 0.0066, r: 0.0026 + 0.0006 * Math.sin(i * 1.9 + 0.5) });
}));
export const KUN_EYE = Object.freeze({ x: 0.056, y: 0.0035, r: 0.0021 });

/** 鹏：身体 + 两只绕肩点转动的翅膀；路径终点让它在 arriveAt 时正好挡在月亮前。 */
export const PENG = Object.freeze({
  emergeAt: 6.85, arriveAt: 9.2, endAt: 10.0,
  start: Object.freeze([0.094, -0.08]), ctrl: Object.freeze([0.07, 0.004]),
  shoulder: Object.freeze([0.003, 0.0035]), wingLen: 0.04, flapHz: 1.45,
  aim: Object.freeze([-0.004, -0.006]),
});

/** 字条：最前层上一条从左端展开的纸，镂出两个字并在右端翻落一枚印章。 */
export const TITLE = Object.freeze({
  x0: -0.044, width: 0.08, y: -0.078, half: 0.0105,
  unrollFrom: 7.5, unrollTo: 8.3, glyphFrom: 8.05, glyphTo: 8.45,
  glyphBox: Object.freeze({ cx: -0.0165, cy: -0.0782, w: 0.04, h: 0.02 }),
  seal: Object.freeze({ cx: 0.0185, cy: -0.0775, half: 0.0068, rot: 0.05, from: 8.5, to: 8.8 }),
  text: '北冥',
});

// ---------------------------------------------------------------- 灯

export const LAMP = Object.freeze({ switchAt: 0.55, sourceRise: 0.3, firstSheetDelay: 0.25, sheetRise: 0.35, windowGap: 0.15, windowLead: 0.2, beaconAfter: 0.2 });

export function sourceLevel(t) {
  return smoothstep(LAMP.switchAt, LAMP.switchAt + LAMP.sourceRise, t);
}
/** 第 tone 档纸开始透光的时刻：灯源亮起后由后往前，每档相隔 stagger 秒。 */
export function sheetOnAt(tone, stagger) {
  return LAMP.switchAt + LAMP.firstSheetDelay + Math.max(0, tone) * stagger;
}
export function sheetLevel(tone, t, stagger) {
  const t0 = sheetOnAt(tone, stagger);
  return smoothstep(t0, t0 + LAMP.sheetRise, t);
}
export function windowOnAt(order, stagger) {
  return sheetOnAt(5, stagger) + LAMP.windowLead + order * LAMP.windowGap;
}
const pop = (t, t0) => smoothstep(t0, t0 + 0.08, t);
/** 灯的呼吸：两条正弦相乘，幅度不超过 5 %。 */
export function flicker(t) {
  return 1 + 0.05 * Math.sin(6.1 * t) * Math.sin(2.7 * t + 0.9);
}

// ---------------------------------------------------------------- 相机

// [时刻, x, y, 到盒口的距离]。0–1.3 s 盒外静止、1.3–3.8 s 推进盒内、之后在盒内慢移，各段两端速度为零。
export const CAMERA_KEYS = Object.freeze([
  Object.freeze([0.0, 0.0, -0.004, 1.02]),
  Object.freeze([1.3, 0.0, -0.004, 1.02]),
  Object.freeze([3.8, 0.004, 0.002, 0.445]),
  Object.freeze([7.0, 0.022, 0.003, 0.425]),
  Object.freeze([10.0, 0.03, 0.012, 0.44]),
]);

/** 手持微晃：两条正弦相加，每轴不超过 0.6 mm。 */
export function handDrift(t) {
  return [
    0.00034 * Math.sin(1.21 * t + 0.4) + 0.0002 * Math.sin(2.83 * t + 1.9),
    0.0003 * Math.sin(1.57 * t + 2.2) + 0.00018 * Math.sin(3.31 * t + 0.7),
  ];
}

export function cameraBase(t) {
  const keys = CAMERA_KEYS;
  const tc = clamp(t, keys[0][0], keys[keys.length - 1][0]);
  let k = 0;
  while (k < keys.length - 2 && tc > keys[k + 1][0]) k++;
  const a = keys[k];
  const b = keys[k + 1];
  const e = easeInOutCubic(clamp((tc - a[0]) / (b[0] - a[0]), 0, 1));
  // 推拉按距离的对数插值，画面放大速度才均匀。
  return { x: lerp(a[1], b[1], e), y: lerp(a[2], b[2], e), d: Math.exp(lerp(Math.log(a[3]), Math.log(b[3]), e)) };
}

export function cameraAt(t) {
  const c = cameraBase(t);
  const [hx, hy] = handDrift(t);
  return { x: c.x + hx, y: c.y + hy, d: c.d };
}

/** 深度 z 处的纸面每米对应多少屏幕像素。 */
export function sheetScale(cam, z, H) {
  return H / (2 * TAN_HALF * (cam.d - z));
}
export function toScreen(cam, x, y, z, W, H) {
  const s = sheetScale(cam, z, H);
  return [W / 2 + (x - cam.x) * s, H / 2 - (y - cam.y) * s];
}

/** 对焦深度：先对港口，鲲浮起时拉到故事层。 */
export function focusZ(t) {
  const a = smoothstep(3.9, 4.9, t);
  const b = smoothstep(7.0, 7.6, t);
  return lerp(lerp(-0.06, -0.086, a), -0.0885, b);
}

// ---------------------------------------------------------------- 鲲与鹏

export function kunPose(t) {
  const rise = easeOutCubic(smoothstep(KUN.riseFrom, KUN.riseTo, t));
  const sink = easeInCubic(smoothstep(KUN.sinkFrom, KUN.sinkTo, t));
  const presence = rise * (1 - sink);
  const y = KUN.yLow + (KUN.yHigh - KUN.yLow) * (rise - sink) + 0.0012 * Math.sin(2.1 * (t - KUN.riseTo)) * presence;
  return {
    x: KUN.x + 0.006 * rise + 0.01 * sink,
    y,
    rot: 0.022 * Math.sin(1.7 * t + 0.3) * presence - 0.07 * sink,
  };
}

const bez = (p0, p1, p2, u) => [
  (1 - u) ** 2 * p0[0] + 2 * u * (1 - u) * p1[0] + u * u * p2[0],
  (1 - u) ** 2 * p0[1] + 2 * u * (1 - u) * p1[1] + u * u * p2[1],
];
/** 起步加速、到站仍在飞的路程曲线：s(0)=0、s(1)=1、起点速度为零。 */
const pengTravel = (u) => u * u * (1.6 - 0.6 * u);

/** 把 arriveAt 时刻月亮在屏幕上的位置反投影到鹏所在的纸层，解出贝塞尔终点。 */
export const PENG_PATH_END = Object.freeze((() => {
  const cam = cameraBase(PENG.arriveAt);
  const zm = sheetById('sky').z;
  const zp = sheetById('peng').z;
  const k = (cam.d - zp) / (cam.d - zm);
  const target = [cam.x + (MOON.x - cam.x) * k + PENG.aim[0], cam.y + (MOON.y - cam.y) * k + PENG.aim[1]];
  const ua = pengTravel((PENG.arriveAt - PENG.emergeAt) / (PENG.endAt - PENG.emergeAt));
  const s0 = (1 - ua) ** 2;
  const s1 = 2 * ua * (1 - ua);
  const s2 = ua * ua;
  return [0, 1].map((i) => (target[i] - s0 * PENG.start[i] - s1 * PENG.ctrl[i]) / s2);
})());

export function pengPose(t) {
  const u = clamp((t - PENG.emergeAt) / (PENG.endAt - PENG.emergeAt), 0, 1);
  const s = pengTravel(u);
  const [x, y] = bez(PENG.start, PENG.ctrl, PENG_PATH_END, s);
  const [ax, ay] = bez(PENG.start, PENG.ctrl, PENG_PATH_END, Math.min(1, s + 0.02));
  const heading = Math.atan2(ay - y, Math.max(1e-6, ax - x));
  const open = smoothstep(PENG.emergeAt + 0.15, PENG.emergeAt + 0.7, t);
  const phase = 2 * Math.PI * PENG.flapHz * Math.max(0, t - PENG.emergeAt);
  // 翅膀方向角（身体局部系，0 朝前、π/2 朝上）：收拢时贴着背往后，展开后在上举与下压之间绕肩点转。
  const near = lerp(Math.PI - 0.12, Math.PI - 1.25 * Math.sin(phase), open);
  const far = lerp(Math.PI - 0.08, Math.PI - 0.1 - 1.05 * Math.sin(phase - 0.3), open);
  return { x, y, rot: 0.55 * heading, wings: [far, near], open, active: t >= PENG.emergeAt };
}

// ---------------------------------------------------------------- 求值

export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, DURATION_SEC);
  const stagger = p.layerStagger;

  const tones = Array.from({ length: TONE_COUNT }, (_, k) => sheetLevel(k, t, stagger));
  const windows = WINDOWS.map((w) => pop(t, windowOnAt(w.order, stagger)));
  const beaconAt = windowOnAt(WINDOWS.length - 1, stagger) + LAMP.beaconAfter;
  const kun = kunPose(t);
  const peng = pengPose(t);
  const title = {
    reveal: easeOutCubic(smoothstep(TITLE.unrollFrom, TITLE.unrollTo, t)),
    glyph: smoothstep(TITLE.glyphFrom, TITLE.glyphTo, t),
    seal: easeOutCubic(smoothstep(TITLE.seal.from, TITLE.seal.to, t)),
  };

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/backlit-cutout-box', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      cam: cameraAt(t),
      focusZ: focusZ(t),
      light: {
        source: sourceLevel(t),
        flicker: flicker(t),
        center: [...BACKLIGHT_AT],
        radius: p.backlightRadius,
        tones,
        windows,
        beacon: pop(t, beaconAt),
      },
      swell: { far: 0.0045 * Math.sin(0.85 * t + 0.3), near: -0.006 * Math.sin(0.7 * t + 1.4) },
      kun: {
        ...kun,
        eye: pop(t, KUN.eyeAt),
        spots: KUN_SPOTS.map((_, i) => pop(t, KUN.spotsFrom + i * KUN.spotGap)),
      },
      peng,
      title,
    },
  };
}
