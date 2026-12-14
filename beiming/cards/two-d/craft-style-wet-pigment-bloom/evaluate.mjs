// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 watercolor 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/watercolor/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 湿润颜料晕：一页「北冥晨海手记」的时间表与镜头求值。
// 60 fps 一拍一：颜料晕开、逐笔画入、镜头、小船起伏与水圈都是时间的连续函数；画完的颜料永远不再变（不沸腾）。
// 纯同构模块，只吃整数帧，乱序求值结果一致。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams, stageOf } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeInOutSine, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = card.id;
export const STYLE_ID = 'bm/wet-pigment-bloom';
export const PARAMS_SPEC = card.params;
export const NATIVE_FPS = 60;
export const DURATION_SEC = 10;
/** 设计视口：镜头缩放为 1 时一屏看到的纸面宽高（纸面单位）。 */
export const VIEW_W = 1280;
export const VIEW_H = 720;
/** 海天线（纸面坐标）。 */
export const HORIZON_Y = 330;
/** 第一滴颜料落在湿纸上的位置与时刻。 */
export const DROP = Object.freeze({ x: 600, y: 520, t: 0.35 });

/** 各组东西开画与画完的秒数：先天后海、先远后近、先结构后细节，最后才写字。 */
export const CUES = Object.freeze({
  skyWarm: [2.0, 2.95],
  horizon: [2.05, 2.6],
  skyCool: [2.45, 3.35],
  isles: [2.95, 3.75],
  clouds: [3.05, 3.7],
  swell: [3.4, 4.3],
  pier: [3.45, 4.7],
  gulls: [3.9, 4.5],
  boat: [4.15, 5.35],
  kunShadow: [5.2, 5.95],
  kunBack: [5.65, 6.4],
  kunDetail: [6.15, 6.95],
  title: [7.2, 8.2],
  leader: [7.35, 7.9],
  note: [7.85, 8.45],
  dateline: [8.05, 8.6],
});
/** 鲲背浮起后荡开的三圈水纹：出生秒数与寿命。 */
export const RING_BIRTHS = Object.freeze([6.1, 6.9, 7.7]);
export const RING_LIFE = 2.9;
/** 晕开的颜料在这些时刻停过一下，留下一圈淡淡的水渍线。 */
export const TIDE_MARKS = Object.freeze([0.9, 1.95]);

const span = ([a, b], t) => clamp((t - a) / (b - a), 0, 1);

/** 颜料前沿的半径（纸面单位，竖向）：先在特写里慢慢晕开，镜头拉远时顺着湿纸一路铺满整片海。 */
export function bloomRadius(t) {
  if (t <= DROP.t) return 0;
  const near = 118 * easeOutCubic(clamp((t - DROP.t) / 1.05, 0, 1));
  const far = 560 * easeInOutCubic(clamp((t - 1.3) / 2.0, 0, 1));
  return near + far;
}

/** 一拍一的镜头：先贴着那滴颜料，再拉远成整页，随后极慢地横移，最后微微前倾。 */
export function cameraAt(t) {
  const a = easeInOutCubic(clamp((t - 1.3) / 2.1, 0, 1));
  const b = easeInOutSine(clamp((t - 3.4) / 6.6, 0, 1));
  const c = easeInOutSine(clamp((t - 6.8) / 3.2, 0, 1));
  return {
    cx: lerp(DROP.x, 640, a) + 90 * b,
    cy: lerp(DROP.y - 5, 360, a) + 8 * c,
    s: lerp(1.75, 1, a) * (1 + 0.035 * c),
  };
}

/** 系在码头边的小船随水起伏（一拍一）。 */
export function boatBob(t) {
  const w = (Math.PI * 2 * t) / 2.6;
  return { dy: 2.2 * Math.sin(w), roll: 0.017 * Math.sin(w + 0.9) };
}

export function evaluate(_ctx, params = {}, f = 0, _dt = 0) {
  const p = resolveStyleParams(card, params);
  // 时间只由整数帧决定；dt 是宿主给的帧长，不参与计算。
  const frame = Number.isFinite(f) ? Math.max(0, Math.floor(f)) : 0;
  const t = frame / NATIVE_FPS;
  const stage = stageOf(t, DURATION_SEC);
  const paint = {};
  for (const [key, range] of Object.entries(CUES)) paint[key] = span(range, t);
  const R = bloomRadius(t);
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
      bloom: { radius: R, marks: TIDE_MARKS.filter((m) => m < t).map(bloomRadius) },
      paint,
      boat: boatBob(t),
      rings: RING_BIRTHS.map((b) => t - b),
      // 纸面由湿到干：像素滤镜用它决定晕开多少。
      wetness: 1 - smoothstep(0.3, 6.5, t),
    },
  };
}
