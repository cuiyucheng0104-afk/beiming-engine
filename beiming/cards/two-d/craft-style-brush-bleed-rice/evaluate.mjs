// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 ink-wash 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/ink-wash/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 宣纸晕染：一幅挂轴水墨的行笔时间表与镜头求值。
// 行笔、晕开、墨圈、鹏的位置与镜头一拍一（24 fps）；鹏扇翅与笔宽沸腾按 drawStep 定格（默认一拍二）。
// 纯同构模块，只吃整数帧，乱序求值结果一致。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams, stageOf } from '../../_style-lib/card-kit.mjs';
import { cadenceIndex, clamp, easeInOutCubic, easeInOutSine, easeOutCubic, lerp, quantizeFrame, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = card.id;
export const STYLE_ID = 'bm/brush-bleed-rice';
export const PARAMS_SPEC = card.params;
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
/** 整幅挂轴的画面坐标：宽一屏、高约两屏；下半是海，上半是天。 */
export const SCROLL_W = 1280;
export const SCROLL_H = 1400;

/** 各组笔画开画与画完的秒数（先远后近，先景后人；静一拍之后一笔定乾坤）。 */
export const BEATS = Object.freeze({
  farHills: [0.05, 1.25],
  midHills: [0.5, 1.7],
  jetty: [0.85, 2.15],
  streaks: [1.2, 3.1],
  boat: [1.65, 2.45],
  fisher: [2.05, 2.85],
  lantern: [2.8, 3.0],
  kunBloom: [3.3, 4.6],
  kun: [3.7, 5.0],
  hush: [5.0, 5.75],
  wing: [5.75, 6.0],
  lift: [6.0, 7.6],
  peng: [6.05, 7.0],
  cloud: [6.6, 7.8],
  title: [7.6, 8.7],
  seal: [8.75, 8.92],
});
/** 三圈墨圈从船边荡开的起始秒数；每圈约 2.4 秒散尽。 */
export const RING_STARTS = Object.freeze([3.5, 4.1, 4.7]);
export const RING_LIFE = 2.4;

const PUSH = [3.3, 5.75];
const TILT = [5.85, 8.3];
const FLIGHT = [6.8, 10];
const VIEW_SEA = Object.freeze({ cx: 640, cy: 1040, s: 1 });
const VIEW_NEAR = Object.freeze({ cx: 660, cy: 1052, s: 1.05 });
const VIEW_SKY = Object.freeze({ cx: 640, cy: 470, s: 1 });
/** 鹏画成时的位置与飞走后的位置（画面坐标）与大小。 */
export const PENG_FROM = Object.freeze({ x: 470, y: 610, k: 1 });
export const PENG_TO = Object.freeze({ x: 330, y: 300, k: 0.55 });

const span = ([a, b], t) => clamp((t - a) / (b - a), 0, 1);

/** 一拍一的镜头：先锁在海面，鲲浮起时微推，干笔之后像挂轴一样往上摇到天。 */
export function cameraAt(t) {
  const a = easeInOutSine(span(PUSH, t));
  const b = easeInOutCubic(span(TILT, t));
  const near = {
    cx: lerp(VIEW_SEA.cx, VIEW_NEAR.cx, a),
    cy: lerp(VIEW_SEA.cy, VIEW_NEAR.cy, a),
    s: lerp(VIEW_SEA.s, VIEW_NEAR.s, a),
  };
  return {
    cx: lerp(near.cx, VIEW_SKY.cx, b),
    cy: lerp(near.cy, VIEW_SKY.cy, b),
    s: lerp(near.s, VIEW_SKY.s, b),
  };
}

/** 小船随水起伏（一拍一）：鲲浮起时浪大一些。 */
export function boatSway(t) {
  const heave = smoothstep(3.3, 4.2, t) * (1 - smoothstep(5.6, 6.6, t));
  const w = (Math.PI * 2 * t) / 2.4;
  return { dy: (1.4 + 2.6 * heave) * Math.sin(w), roll: (0.01 + 0.02 * heave) * Math.sin(w + 0.8) };
}

/** 鹏的位置与大小一拍一；扇翅相位只吃定格时刻。 */
export function pengFlight(t, heldT) {
  const u = easeInOutSine(span(FLIGHT, t));
  const arc = Math.sin(Math.PI * u) * 26;
  const flapIn = smoothstep(6.95, 7.5, heldT);
  return {
    x: lerp(PENG_FROM.x, PENG_TO.x, u) - arc,
    y: lerp(PENG_FROM.y, PENG_TO.y, u),
    k: lerp(PENG_FROM.k, PENG_TO.k, u),
    flap: flapIn * Math.sin((Math.PI * 2 * (heldT - 6.95)) / 0.8),
  };
}

export function evaluate(_ctx, params = {}, f = 0, _dt = 0) {
  const p = resolveStyleParams(card, params);
  // dt 是宿主给的帧长，不是帧内偏移；时间只由整数帧决定。
  const frame = Number.isFinite(f) ? Math.max(0, Math.floor(f)) : 0;
  const t = frame / NATIVE_FPS;
  const poseFrame = quantizeFrame(frame, p.drawStep);
  const poseT = poseFrame / NATIVE_FPS;
  const stage = stageOf(t, DURATION_SEC);

  const paint = {};
  for (const key of ['farHills', 'midHills', 'jetty', 'streaks', 'boat', 'fisher', 'lantern', 'kunBloom', 'kun', 'wing', 'peng', 'cloud', 'title']) {
    paint[key] = span(BEATS[key], t);
  }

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
      boilStep: cadenceIndex(frame, p.drawStep),
      camera: cameraAt(t),
      paint,
      lift: easeInOutSine(span(BEATS.lift, t)),
      rings: RING_STARTS.map((s) => t - s),
      boat: boatSway(t),
      peng: pengFlight(t, poseT),
      seal: easeOutCubic(span(BEATS.seal, t)),
    },
  };
}
