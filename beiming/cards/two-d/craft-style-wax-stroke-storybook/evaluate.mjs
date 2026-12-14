// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 crayon-book 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/crayon-book/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 蜡笔涂抹绘本：一页故事书的时间表与镜头求值。
// 画出来的东西（勾线、涂色、表情替换、写字、沸腾种子）按 drawStep 定格，默认一拍二即 12 张/秒；
// 镜头和水彩笔头按 24 fps 一拍一平滑走。纯同构模块，只吃整数帧。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams, stageOf } from '../../_style-lib/card-kit.mjs';
import { cadenceIndex, clamp, easeInOutCubic, easeInOutSine, lerp, quantizeFrame, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = card.id;
export const STYLE_ID = 'bm/wax-stroke-storybook';
export const PARAMS_SPEC = card.params;
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
/** 整页纸的坐标范围；镜头 s = 1 时正好看到整页。 */
export const PAGE_W = 1280;
export const PAGE_H = 720;

/** 每组笔画开画与画完的秒数（先勾线、后涂色；先画船，海面绕着船画）。 */
export const SCHEDULE = Object.freeze({
  boatLine: [0.25, 1.25],
  seaLine: [0.9, 1.9],
  hullColour: [1.3, 2.3],
  sailColour: [1.6, 2.4],
  fisherLine: [1.7, 2.5],
  coatColour: [2.3, 2.9],
  sun: [2.4, 3.2],
  gulls: [2.9, 3.3],
  rod: [2.9, 3.4],
  eyeLid: [5.9, 6.2],
  eyeOpen: 6.8,
  surprise: 7.0,
  blush: [7.1, 7.5],
  title: [7.4, 9.0],
  calm: [7.8, 8.6],
  push: [7.0, 9.6],
});

/** 三道水彩：纸面上的带心高度、带高与起止秒数，从上到下、每道从左往右扫。 */
export const WASH_BANDS = Object.freeze([
  Object.freeze({ yc: 400, hh: 132, t: [3.4, 4.6], seed: 31 }),
  Object.freeze({ yc: 530, hh: 156, t: [4.3, 5.5], seed: 47 }),
  Object.freeze({ yc: 664, hh: 170, t: [5.2, 6.4], seed: 59 }),
]);
export const WASH_FROM_X = -90;
export const WASH_TO_X = 1380;

const CAM_WIDE = Object.freeze({ cx: PAGE_W / 2, cy: PAGE_H / 2, s: 1 });
const CAM_NEAR = Object.freeze({ cx: 612, cy: 352, s: 1.12 });

const span = ([a, b], t) => clamp((t - a) / (b - a), 0, 1);

/** 一拍一的镜头：前七秒锁定整页，之后缓推向船与鲲，标题仍留在画里。 */
export function cameraAt(t) {
  const k = easeInOutCubic(span(SCHEDULE.push, t));
  return {
    cx: lerp(CAM_WIDE.cx, CAM_NEAR.cx, k),
    cy: lerp(CAM_WIDE.cy, CAM_NEAR.cy, k),
    s: lerp(CAM_WIDE.s, CAM_NEAR.s, k),
  };
}

/** 一道水彩在时刻 t 的笔头位置（纸面 x）与进度；一拍一，不跟画线一起定格。 */
export function washAt(band, t) {
  const u = span(band.t, t);
  return { u, head: lerp(WASH_FROM_X, WASH_TO_X, easeInOutSine(u)), wet: u > 0 && u < 1 };
}

export function evaluate(_ctx, params = {}, f = 0, _dt = 0) {
  const p = resolveStyleParams(card, params);
  // dt 是宿主给的帧长，不是帧内偏移；时间只由整数帧决定，乱序求值结果一致。
  const frame = Number.isFinite(f) ? Math.max(0, Math.floor(f)) : 0;
  const t = frame / NATIVE_FPS;
  const heldFrame = quantizeFrame(frame, p.drawStep);
  const heldT = heldFrame / NATIVE_FPS;
  const stage = stageOf(t, DURATION_SEC);
  const calm = smoothstep(SCHEDULE.calm[0], SCHEDULE.calm[1], heldT);

  const draw = {};
  for (const key of ['boatLine', 'seaLine', 'hullColour', 'sailColour', 'fisherLine', 'coatColour', 'sun', 'gulls', 'rod', 'eyeLid', 'blush', 'title']) {
    draw[key] = span(SCHEDULE[key], heldT);
  }

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: STYLE_ID, fps: NATIVE_FPS }),
      frame,
      t,
      u: stage.u,
      heldFrame,
      heldT,
      act: stage.act,
      actName: stage.name,
      params: p,
      boilStep: cadenceIndex(frame, p.drawStep),
      boil: p.boilAmp * lerp(1, 0.5, calm),
      camera: cameraAt(t),
      draw,
      wash: WASH_BANDS.map((b) => washAt(b, t)),
      eyeOpen: heldT >= SCHEDULE.eyeOpen,
      surprised: heldT >= SCHEDULE.surprise,
    },
  };
}
