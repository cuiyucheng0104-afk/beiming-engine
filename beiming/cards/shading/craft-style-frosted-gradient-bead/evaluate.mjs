// 来源：本文件参考 肖雄 sy-style-100 固定快照里 10-glass 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/10-glass/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// 磨砂渐变珠 · 求值侧：一条整数帧时钟算出这一帧所有玻璃形体（落珠、面板、浮球串、透镜珠、滑轨与滑珠）
// 以及背景和玻璃上文字要用的状态。
// 题材：黎明前的北冥海面。渔网上的玻璃浮球给归港的渔船当仪表：三颗珠落下融成导航面板，
// 浮球从海里浮起，中间一颗被拉出来变成透镜，飘过“北冥”大字去找天上的鲲星，找到后落回，
// 浮球收成滑轨，滑珠一路滑到头，离吴淞口的距离数到零。
// 设计坐标固定 1280×720，y 向下。纯同构模块，不读时钟、不用全局随机数。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { TAU, clamp, easeInOutCubic, easeInOutSine, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = card.id;
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
export const DESIGN = Object.freeze({ w: 1280, h: 720 });

export const LAYOUT = Object.freeze({
  panel: Object.freeze({ cx: 640, cy: 96, hw: 280, hh: 62, corner: 40 }),
  horizon: 468,
  bigTitle: Object.freeze({ x: 640, y: 318, px: 230 }),
  caption: Object.freeze({ x: 640, y: 530 }),
  floats: Object.freeze({ y: 592, x0: 384, gap: 128, r: 34 }),
  track: Object.freeze({ y: 642, x0: 340, x1: 940, hh: 7 }),
  lensR: 104,
});

// 鲲星：天空右侧一尾向左游的鲲，十二颗星连成轮廓，第一颗是头。
export const KUN_STARS = Object.freeze([
  [928, 272], [962, 250], [1008, 241], [1058, 246], [1098, 260], [1128, 271],
  [1168, 243], [1166, 301], [1100, 284], [1052, 296], [998, 294], [956, 288],
].map((p) => Object.freeze(p)));
export const KUN_LINKS = Object.freeze([
  [0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [5, 7], [5, 8], [8, 9], [9, 10], [10, 11], [11, 0],
].map((p) => Object.freeze(p)));

// 节拍（秒）。所有动作都是连续函数，没有硬切。
export const BEATS = Object.freeze({
  drops: Object.freeze([0.3, 0.5, 0.7]),
  meld: 1.3,
  content: 1.8,
  rise: 2.35,
  riseStagger: 0.09,
  pull: 3.4,
  drift: 4.1,
  hover: 5.75,
  back: 6.4,
  track: 7.15,
  slide: 7.6,
  caption: 8.3,
  arrive: 8.8,
});

/** 给声音对位用的事件表。 */
export const CUES = Object.freeze([
  { t: 0.3, kind: 'drop' }, { t: 0.5, kind: 'drop' }, { t: 0.7, kind: 'drop' },
  { t: 1.3, kind: 'melt' }, { t: 2.35, kind: 'rise' }, { t: 3.4, kind: 'pinch' },
  { t: 4.1, kind: 'glide' }, { t: 5.9, kind: 'star' }, { t: 6.9, kind: 'land' },
  { t: 7.15, kind: 'melt' }, { t: 7.6, kind: 'slide' }, { t: 8.8, kind: 'arrive' },
].map((c) => Object.freeze(c)));

export const PANEL_TEXT = Object.freeze({ seeking: '导航中', home: '已回航', to: '距吴淞口', unit: 'km' });
export const CAPTION_TEXT = '远洋回航';
export const BIG_TITLE = '北冥';
export const START_KM = 23;

/** 欠阻尼弹簧的阶跃响应：t≤0 为 0，越过 1 再回落，最后停在 1。 */
export function settle(t, hz = 2, damping = 0.4) {
  if (t <= 0) return 0;
  const w = TAU * hz;
  const wd = w * Math.sqrt(1 - damping * damping);
  return 1 - Math.exp(-damping * w * t) * (Math.cos(wd * t) + (damping * w / wd) * Math.sin(wd * t));
}

function quad(a, c, b, u) {
  const v = 1 - u;
  return [v * v * a[0] + 2 * u * v * c[0] + u * u * b[0], v * v * a[1] + 2 * u * v * c[1] + u * u * b[1]];
}

const LENS_PATH = Object.freeze({ start: [420, 330], bend: [740, 372], end: [1040, 272] });

/** 浮球 i 在 t 时的随浪起伏位置（浮起之前在画面下方）。 */
function floatRest(i, t) {
  const F = LAYOUT.floats;
  const t0 = BEATS.rise + BEATS.riseStagger * i;
  const up = settle(t - t0, 1.7, 0.42);
  const swell = smoothstep(t0, t0 + 0.6, t) * (1 - smoothstep(7.1, 7.6, t));
  return [F.x0 + F.gap * i, lerp(790, F.y, up) + 5 * Math.sin(TAU * 0.42 * t - 0.9 * i) * swell];
}

/** 透镜珠（第 3 颗浮球）的中心：拉出、沿弧线飘到鲲星、悬停、落回。 */
function lensCentre(t) {
  const rest = floatRest(2, t);
  if (t < BEATS.drift) {
    const pull = easeInOutSine(clamp((t - BEATS.pull) / 0.7));
    return [lerp(rest[0], LENS_PATH.start[0], pull), lerp(rest[1], LENS_PATH.start[1], pull)];
  }
  const u = easeInOutSine(clamp((t - BEATS.drift) / (BEATS.hover - BEATS.drift)));
  const p = quad(LENS_PATH.start, LENS_PATH.bend, LENS_PATH.end, u);
  const hov = smoothstep(BEATS.hover - 0.3, BEATS.hover + 0.1, t);
  p[0] += 7 * Math.sin(TAU * 0.7 * (t - BEATS.hover)) * hov;
  p[1] += 5 * Math.sin(TAU * 1.1 * (t - BEATS.hover)) * hov;
  const back = easeInOutSine(clamp((t - BEATS.back) / 0.75));
  return [lerp(p[0], rest[0], back), lerp(p[1], rest[1], back)];
}

/** 第三幕滑珠的横坐标：先移到滑轨左端，再带一点回弹滑到右端。 */
export function slideX(t) {
  const T = LAYOUT.track;
  if (t < BEATS.slide) return lerp(640, T.x0, easeInOutSine(clamp((t - BEATS.track) / (BEATS.slide - BEATS.track))));
  return lerp(T.x0, T.x1, settle(t - BEATS.slide, 0.5, 0.78));
}

function glass(id, x, y, hw, hh, corner, melt, frost, bevel, lens = 0) {
  return { id, x, y, hw, hh, corner: Math.min(corner, hw, hh), melt, frost, bevel, lens };
}

/** 这一帧的全部玻璃形体（设计坐标）。顺序就是平滑并集的合并顺序。 */
export function shapesAt(t, meltRadius = 44) {
  const out = [];
  const P = LAYOUT.panel;
  const F = LAYOUT.floats;
  const T = LAYOUT.track;
  const meld = easeInOutCubic(clamp((t - BEATS.meld) / 0.6));

  // 面板：从中间那颗落珠的位置长出来，弹到全宽。
  if (t >= BEATS.meld) {
    const g = settle(t - BEATS.meld, 1.5, 0.5);
    out.push(glass('panel', P.cx, P.cy, lerp(30, P.hw, g), lerp(30, P.hh, g), P.corner, 0.9 * meltRadius, 1, 24));
  }
  // 三颗落珠：从画面上方弹落，向中间靠拢时融进面板。
  const dropX = [470, 640, 810];
  BEATS.drops.forEach((t0, i) => {
    if (t < t0) return;
    const r = 30 * (1 - meld);
    if (r < 0.75) return;
    out.push(glass(`drop${i}`, lerp(dropX[i], P.cx, meld), lerp(-50, P.cy, settle(t - t0, 2.1, 0.36)), r, r, r, meltRadius, 0.75, 22));
  });
  // 滑轨：第三幕从中间长出。
  const tr = t >= BEATS.track ? settle(t - BEATS.track, 1.6, 0.6) : 0;
  if (tr > 0.004) out.push(glass('track', 640, T.y, Math.max(T.hh, 300 * tr), T.hh, T.hh, 0, 0.8, T.hh));

  // 浮球串：两侧四颗。透镜离开时中间两颗挤到一起融成一颗胶囊，透镜回来前再分开。
  const squeeze = smoothstep(3.6, 4.5, t) * (1 - smoothstep(6.25, 6.85, t));
  const shift = [44, 88, 0, -88, -44];
  const absorb = easeInOutCubic(clamp((t - BEATS.track) / 0.55));
  for (const i of [0, 1, 3, 4]) {
    if (t < BEATS.rise + BEATS.riseStagger * i) continue;
    const [x, y] = floatRest(i, t);
    const r = F.r * (1 - absorb);
    if (r < 0.75) continue;
    out.push(glass(`float${i}`, x + shift[i] * squeeze, lerp(y, T.y, absorb), r, r, r, meltRadius * lerp(1, 0.7, absorb), 0.7, 22));
  }

  // 中间那颗（编号 lens）：先是浮球，被拉出时留下一截会断开的液颈，变成清透的透镜珠，第三幕成为滑珠。
  if (t >= BEATS.rise + BEATS.riseStagger * 2) {
    const pull = easeInOutSine(clamp((t - BEATS.pull) / 0.7));
    const back = easeInOutSine(clamp((t - BEATS.back) / 0.75));
    const lensAmt = pull * (1 - back);
    const neck = F.r * (1 - smoothstep(BEATS.pull, BEATS.pull + 0.55, t));
    if (pull > 0 && neck > 0.75 && t < BEATS.drift) {
      const [nx, ny] = floatRest(2, t);
      out.push(glass('neck', nx, ny, neck, neck, neck, meltRadius, 0.7, 22));
    }
    if (t < BEATS.track) {
      const [x, y] = lensCentre(t);
      const r = lerp(F.r, LAYOUT.lensR, pull) * (1 - back) + F.r * back;
      out.push(glass('lens', x, y, r, r, r, meltRadius, 0.7 * (1 - lensAmt), lerp(22, 28, lensAmt), lensAmt));
    } else {
      const mv = easeInOutCubic(clamp((t - BEATS.track) / 0.45));
      const x = slideX(t);
      const speed = Math.abs(slideX(t + 0.02) - slideX(t - 0.02)) / 0.04;
      const stretch = clamp(speed / 650, 0, 1.2);
      const r = lerp(F.r, 24, mv);
      const y = lerp(floatRest(2, t)[1], T.y, mv);
      out.push(glass('lens', x, y, r * (1 + 0.5 * stretch), r * (1 - 0.2 * stretch), r, lerp(1, 0.3, mv) * meltRadius, lerp(0.7, 0.35, mv), lerp(22, 20, mv)));
    }
  }
  return out;
}

/** 网绳穿过的点：四颗浮球加中间那颗；透镜离开时中间那点退回两侧之间的绳上，保持连续。 */
function ropePoints(shapes, t) {
  const pick = (id) => shapes.find((s) => s.id === id);
  const pts = [];
  for (const id of ['float0', 'float1', 'lens', 'float3', 'float4']) {
    const s = pick(id);
    if (!s) continue;
    if (id === 'lens') {
      const a = pick('float1');
      const b = pick('float3');
      if (a && b) {
        const mid = [(a.x + b.x) / 2, (a.y + b.y) / 2 + 10];
        pts.push([lerp(s.x, mid[0], s.lens), lerp(s.y, mid[1], s.lens)]);
      }
      continue;
    }
    pts.push([s.x, s.y]);
  }
  return pts;
}

/** 纯解析求值：同一帧号永远得到同一份状态。 */
export function evaluate(_ctx = {}, params = {}, frame = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const f = Number.isFinite(frame) ? frame : 0;
  const { t, u, stage } = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const shapes = shapesAt(t, p.meltRadius);
  const panel = shapes.find((s) => s.id === 'panel') ?? null;
  const lens = shapes.find((s) => s.id === 'lens');
  const bead = t >= BEATS.slide ? lens : null;
  const T = LAYOUT.track;
  const progress = bead ? clamp((bead.x - T.x0) / (T.x1 - T.x0)) : 0;
  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/frosted-gradient-bead', fps: NATIVE_FPS }),
      frame: f,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      shapes,
      lensAmt: lens ? lens.lens : 0,
      backdrop: {
        t,
        ropeAlpha: smoothstep(2.4, 2.9, t) * (1 - smoothstep(7.1, 7.5, t)),
        rope: ropePoints(shapes, t),
        kunGlow: smoothstep(5.5, 6.0, t) * (1 - 0.45 * smoothstep(6.7, 7.4, t)),
        captionAlpha: smoothstep(BEATS.caption, BEATS.caption + 0.7, t),
      },
      panel: panel && {
        cx: panel.x,
        cy: panel.y,
        hw: panel.hw,
        hh: panel.hh,
        contentAlpha: smoothstep(BEATS.content, BEATS.content + 0.45, t),
        km: Math.round(START_KM * (1 - progress)),
        swap: smoothstep(BEATS.arrive - 0.05, BEATS.arrive + 0.25, t),
      },
      trackAlpha: smoothstep(BEATS.track + 0.2, BEATS.track + 0.6, t),
    },
  };
}
