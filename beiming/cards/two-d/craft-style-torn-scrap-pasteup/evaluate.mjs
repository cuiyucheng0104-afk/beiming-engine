// 来源：本文件参考 肖雄 sy-style-100 固定快照里 09-collage 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/09-collage/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// 撕边剪贴：数据侧。牛皮纸台面上，一页「北冥远航」剪贴手账按每秒 12 张定格一片片贴成：
// 先落一张撕边海图、一枚剪刀剪的大太阳、港口明信片和印着鹏的邮票，深蓝海纸从左滑进来，鲲的剪报浮在海上，
// 小纸船靠岸，青绿海纸从右压住鲲的下半身；剪报拼字「北冥·远航」一张一拍贴在泡沫胶上，再贴船票和四截美纹纸胶带；
// 红蜡笔从港口画出航线、圈住鲲，邮戳盖在邮票上，朱印落在船票上，最后窗光西斜成黄昏，树影爬上桌面。
// 一切（纸片、镜头、灯光、蜡笔线）都按定格张数取整：同一张之内画面完全不变，这是定格拼贴的手感来源。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams, stageOf } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutSine, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
/** 设计坐标（像素）：所有位置按 1280×720 写，出片时整体缩放。 */
export const DESIGN = Object.freeze([1280, 720]);
/** 牛皮纸台面比画面大一圈，推镜与抖动都不露边。 */
export const BOARD = Object.freeze({ x: -70, y: -50, w: 1420, h: 820 });
/** 全片缓推 8.5%，镜头中心慢慢移向鲲。 */
export const PUSH = 0.085;
export const CAMERA_PATH = Object.freeze({ from: Object.freeze([640, 360]), to: Object.freeze([668, 374]) });
/** 黄昏：窗光从 7.1 秒起用 2.5 秒转暖、压低、转向。 */
export const DUSK = Object.freeze({ from: 7.1, to: 9.6 });

const slide = (o) => Object.freeze({ from: [0, -200], drop: 100, dur: 0.42, spin: 0, seed: 1, ...o });

/**
 * 贴纸顺序表（也是画的先后）。x、y、rot 是落定后的位置；from 是入场起点相对落点的偏移，spin 是入场时多转的角，
 * drop 是入场时离台面的高度（像素），dur 是从出手到贴平的秒数，z 是贴平后纸面离下层的厚度（泡沫胶垫高的更厚）。
 * t0 < 0 表示开场前就散在台面上的边角料。
 */
export const SCRAPS = Object.freeze([
  slide({ id: 'offcut-0', kind: 'offcut', x: 30, y: 330, w: 70, h: 16, rot: 0.55, t0: -1, z: 0.3, tint: 'mustard', seed: 11 }),
  slide({ id: 'offcut-1', kind: 'offcut', x: 1252, y: 300, w: 82, h: 18, rot: -0.42, t0: -1, z: 0.3, tint: 'blue', seed: 12 }),
  slide({ id: 'offcut-2', kind: 'offcut', x: 640, y: 712, w: 64, h: 14, rot: 0.18, t0: -1, z: 0.3, tint: 'cream', seed: 13 }),
  slide({ id: 'offcut-3', kind: 'offcut', x: 790, y: 18, w: 58, h: 15, rot: -1.05, t0: -1, z: 0.3, tint: 'red', seed: 14 }),
  slide({ id: 'offcut-4', kind: 'offcut', x: 1232, y: 704, w: 76, h: 17, rot: 0.86, t0: -1, z: 0.3, tint: 'teal', seed: 15 }),
  slide({ id: 'offcut-5', kind: 'offcut', x: 22, y: 694, w: 60, h: 14, rot: 1.9, t0: -1, z: 0.3, tint: 'pink', seed: 16 }),

  slide({ id: 'chart', kind: 'chart', x: 238, y: 548, w: 360, h: 250, rot: 0.045, t0: 0.2, from: [-300, 220], spin: -0.1, z: 0.4, seed: 21 }),
  slide({ id: 'sun', kind: 'sun', x: 700, y: 285, w: 336, h: 336, rot: 0, t0: 0.45, from: [40, -330], drop: 110, z: 0.8, seed: 22 }),
  slide({ id: 'postcard', kind: 'postcard', x: 238, y: 180, w: 300, h: 206, rot: -0.065, t0: 0.75, from: [-320, -60], spin: -0.14, z: 1.1, seed: 23 }),
  slide({ id: 'stamp', kind: 'stamp', x: 1102, y: 172, w: 176, h: 214, rot: 0.075, t0: 1.0, from: [300, -90], spin: 0.16, z: 0.6, seed: 24 }),
  slide({ id: 'seaDeep', kind: 'seaDeep', x: 782, y: 452, w: 964, h: 128, rot: -0.022, t0: 1.25, from: [-860, 30], spin: -0.05, drop: 90, z: 1.0, seed: 25 }),
  slide({ id: 'kun', kind: 'kun', x: 820, y: 446, w: 330, h: 130, rot: -0.05, t0: 1.5, from: [380, 260], spin: 0.12, z: 1.3, seed: 26 }),
  slide({ id: 'boat', kind: 'boat', x: 430, y: 404, w: 120, h: 92, rot: 0.05, t0: 1.65, from: [-200, -150], spin: -0.2, z: 0.9, seed: 27 }),
  slide({ id: 'seaNear', kind: 'seaNear', x: 804, y: 540, w: 924, h: 84, rot: 0.016, t0: 1.85, from: [900, 40], spin: 0.05, drop: 90, z: 1.0, seed: 28 }),

  slide({ id: 'chip-bei', kind: 'chip', x: 470, y: 636, w: 100, h: 112, rot: -0.07, t0: 2.2, from: [110, -150], spin: 0.18, drop: 75, dur: 0.38, z: 4.4, seed: 31 }),
  slide({ id: 'chip-ming', kind: 'chip', x: 578, y: 640, w: 104, h: 112, rot: 0.06, t0: 2.45, from: [110, -150], spin: 0.18, drop: 75, dur: 0.38, z: 5.6, seed: 32 }),
  slide({ id: 'chip-dot', kind: 'chip', x: 652, y: 628, w: 42, h: 42, rot: 0, t0: 2.7, from: [110, -150], spin: 0.18, drop: 75, dur: 0.38, z: 4.0, seed: 33 }),
  slide({ id: 'chip-yuan', kind: 'chip', x: 724, y: 638, w: 98, h: 108, rot: -0.04, t0: 2.95, from: [110, -150], spin: 0.18, drop: 75, dur: 0.38, z: 4.8, seed: 34 }),
  slide({ id: 'chip-hang', kind: 'chip', x: 830, y: 634, w: 106, h: 118, rot: 0.09, t0: 3.2, from: [110, -150], spin: 0.18, drop: 75, dur: 0.38, z: 6.0, seed: 35 }),

  slide({ id: 'ticket', kind: 'ticket', x: 1062, y: 642, w: 290, h: 96, rot: -0.035, t0: 4.0, from: [420, 80], spin: 0.1, drop: 90, z: 1.0, seed: 41 }),
  slide({ id: 'tape-0', kind: 'tape', x: 100, y: 84, w: 104, h: 34, rot: -0.72, t0: 4.35, from: [-60, -200], spin: 0.3, drop: 70, dur: 0.33, z: 0.25, seed: 51 }),
  slide({ id: 'tape-1', kind: 'tape', x: 378, y: 70, w: 96, h: 34, rot: 0.66, t0: 4.5, from: [80, -200], spin: 0.3, drop: 70, dur: 0.33, z: 0.25, seed: 52 }),
  slide({ id: 'tape-2', kind: 'tape', x: 978, y: 420, w: 92, h: 34, rot: -0.95, t0: 4.65, from: [-40, -200], spin: 0.3, drop: 70, dur: 0.33, z: 0.25, seed: 53 }),
  slide({ id: 'tape-3', kind: 'tape', x: 920, y: 640, w: 84, h: 34, rot: 1.52, t0: 4.8, from: [60, -200], spin: 0.3, drop: 70, dur: 0.33, z: 0.25, seed: 54 }),
]);
export const scrapById = (id) => SCRAPS.find((s) => s.id === id);
/** 拼字：每张字片落下的间隔（秒）就是贴字的鼓点。 */
export const CHIP_BEAT = 0.25;

/** 画在纸上的记号：红蜡笔航线（港口 → 海图 → 海上 → 鲲）、圈住鲲的椭圆、邮戳和朱印。 */
export const MARKS = Object.freeze({
  route: Object.freeze({
    from: 5.2, to: 6.0,
    points: Object.freeze([[300, 288], [262, 362], [256, 440], [298, 500], [420, 522], [560, 506], [650, 468]].map((p) => Object.freeze(p))),
  }),
  ring: Object.freeze({ from: 6.05, to: 6.45, cx: 822, cy: 446, rx: 196, ry: 90, start: -2.6, sweep: Math.PI * 2 + 0.5 }),
  postmark: Object.freeze({ at: 6.65, x: 1060, y: 204, r: 48, rot: -0.18 }),
  seal: Object.freeze({ at: 7.0, x: 1156, y: 640, size: 64, rot: 0.05 }),
});

/** 定格张号：每秒 dps 张，帧号按播放帧率换算后向下取整。 */
export function drawingOf(frame, fps, dps) {
  return Math.floor((frame * dps) / fps + 1e-6);
}

/** 一张纸在时刻 t（已按定格取整）的姿态；还没出手返回 null。移动中的纸每张带一点手抖，贴平后纹丝不动。 */
export function scrapPose(s, t, drawing, jitterPx) {
  if (s.t0 < 0) return { x: s.x, y: s.y, rot: s.rot, lift: 0, moving: false };
  const u = (t - s.t0) / s.dur;
  if (u < -1e-9) return null;
  const p = clamp(u, 0, 1);
  const glide = easeOutCubic(clamp(p / 0.62, 0, 1));
  const settle = smoothstep(0.28, 1, p);
  const moving = p < 1;
  const shake = moving ? jitterPx * 0.6 : 0;
  return {
    x: s.x + s.from[0] * (1 - glide) + (hash1d(drawing * 7 + s.seed, 501) - 0.5) * shake,
    y: s.y + s.from[1] * (1 - glide) + (hash1d(drawing * 7 + s.seed, 503) - 0.5) * shake,
    rot: s.rot + s.spin * (1 - glide),
    lift: s.drop * (1 - settle),
    moving,
  };
}

/** 镜头：缓推加每张一跳的手持微抖（定格拍摄时每拍一张都会轻轻碰到相机）。 */
export function cameraAt(t, drawing, jitterPx) {
  const e = easeInOutSine(clamp(t / DURATION_SEC, 0, 1));
  return {
    zoom: 1 + PUSH * e,
    cx: lerp(CAMERA_PATH.from[0], CAMERA_PATH.to[0], e),
    cy: lerp(CAMERA_PATH.from[1], CAMERA_PATH.to[1], e),
    jx: (hash1d(drawing, 101) - 0.5) * jitterPx,
    jy: (hash1d(drawing, 211) - 0.5) * jitterPx,
  };
}

/** 窗光：dir 是影子在屏幕上的走向（y 朝下），reach 是每像素高度投出的影长；黄昏时影子变长、往水平方向转、光变暖。 */
export function lightAt(t, drawing, params) {
  const k = params.goldenHour * easeInOutSine(clamp((t - DUSK.from) / (DUSK.to - DUSK.from), 0, 1));
  const az = lerp(0.62, 0.3, k);
  return {
    k,
    dir: [Math.cos(az), Math.sin(az)],
    reach: lerp(1.5, 3.1, k) * params.shadowLength,
    exposure: 1 + (hash1d(drawing, 401) - 0.5) * 0.03,
    goboShift: [-(1 - k) * 260 + Math.sin(drawing * 0.9) * 4, Math.cos(drawing * 0.7) * 3],
  };
}

/**
 * 一张离下层 height 像素的纸投下的两道影：贴面的接触影（窄、暗，纸一离台就淡掉）和随高度变远变软变淡的落影。
 * 窗户是面光源，所以落影的软边宽度跟高度成正比；这就是「越高越虚」的接触硬化。
 */
export function shadowOf(height, light) {
  const h = Math.max(0, height);
  const len = h * light.reach;
  return {
    dx: light.dir[0] * len,
    dy: light.dir[1] * len,
    blur: 0.6 + h * 0.42,
    alpha: 0.6 / (1 + h / 70),
    contactBlur: 1.4 + Math.min(h, 8) * 0.12,
    contactAlpha: 0.3 * (1 - smoothstep(3, 25, h)),
  };
}

export function evaluate(ctx, params = {}, f = 0, _dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  // 定格没有帧间插值：dt 不参与取张，只按整帧号换算。
  const fps = Number.isFinite(ctx?.fps) && ctx.fps > 0 ? ctx.fps : NATIVE_FPS;
  const drawing = drawingOf(frame, fps, p.drawingsPerSecond);
  const t = clamp(drawing / p.drawingsPerSecond, 0, DURATION_SEC);
  const stage = stageOf(t, DURATION_SEC);

  const scraps = [];
  for (const s of SCRAPS) {
    const pose = scrapPose(s, t, drawing, p.jitterPx);
    if (pose) scraps.push({ id: s.id, ...pose, z: s.z });
  }
  const { route, ring, postmark, seal } = MARKS;
  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/torn-scrap-pasteup', fps: NATIVE_FPS }),
      frame,
      fps,
      drawing,
      t,
      act: stage.act,
      actName: stage.name,
      params: p,
      camera: cameraAt(t, drawing, p.jitterPx),
      light: lightAt(t, drawing, p),
      scraps,
      marks: {
        route: clamp((t - route.from) / (route.to - route.from), 0, 1),
        ring: clamp((t - ring.from) / (ring.to - ring.from), 0, 1),
        postmark: t >= postmark.at,
        seal: t >= seal.at,
      },
    },
  };
}
