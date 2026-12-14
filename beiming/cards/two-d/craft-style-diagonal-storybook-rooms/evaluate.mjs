// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 isometric-picture-book 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/isometric-picture-book/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 斜角剖屋绘本：北冥港鱼棚一页的时间表求值。
// 世界单位是米：x 朝画面右下、z 朝画面左下、h 向上；斜角固定，镜头只平移和缩放。
// 一拍一（30 fps），人、箱子、棚顶和镜头全是时间的解析函数，乱序求值结果一致。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams, stageOf } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeInOutSine, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = card.id;
export const STYLE_ID = 'bm/diagonal-storybook-rooms';
export const PARAMS_SPEC = card.params;
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

/** 码头与水面：x 小于岸线是海。 */
export const QUAY_EDGE_X = -3.0;
export const WATER_H = -0.95;

/** 五个渔人站成一条直线传箱，面朝海（-x），背对镜头。下标 0 离船最近。 */
export const LINE_X = -2.3;
export const SPOTS_Z = Object.freeze([2.0, 0.6, -0.8, -2.2, -3.6]);
/** 开场五人刚下船挤在船边，间距 0.75 米。 */
export const QUEUE_Z = Object.freeze([3.6, 2.85, 2.1, 1.35, 0.6]);
export const WALK_SPEED = 1.7;
const WALK_RAMP = 0.3;
/** 两拍之间一整步的长度（米），腿的剪刀相位按走过的路程算。 */
const GAIT_LEN = 1.3;

/** 手里的箱子：在身前 0.4 米（远离镜头），箱底离地 0.8 米。 */
export const HOLD_DX = -0.4;
export const HOLD_H = 0.8;
export const CRATE = Object.freeze({ sx: 0.7, sh: 0.34, sz: 0.9 });

/** 渔船：靠岸停在海里，船头朝 -z；平甲板和码头差不多齐平。 */
export const BOAT = Object.freeze({ cx: -4.55, z0: -1.6, z1: 7.6, deckH: 0.05 });
/** 船上五箱鱼：先拿上层。 */
export const STACK = Object.freeze([
  [-3.75, 1, 1.55], [-3.75, 1, 2.5],
  [-3.75, 0, 1.1], [-3.75, 0, 2.0], [-3.75, 0, 2.9],
]);

/** 鱼棚：近墙矮、远墙高，棚顶是一块活页盖板，铰在远边（-x）。 */
export const SHED = Object.freeze({
  x0: -2.95, x1: 3.15, z0: -10.7, z1: -5.0,
  wallH: 3.1, lowH: 0.75, wall: 0.18,
  doorX: [-2.8, -1.8],
  laneZ: -7.5,
});
/** 棚里两排箱位夹着一条滚道；隔一格放，旧箱（浅）和新箱（深）织成格子。 */
export const SLOT_COLS = Object.freeze([-1.05, -0.15, 0.75, 1.65, 2.55]);
export const ROW_OFFSET = 1.25;
/** 新箱的去向：先放最远的格，后来的箱子沿滚道走时从不穿过已占的格。 */
export const FILL_ORDER = Object.freeze([[4, 1], [3, -1], [2, 1], [1, -1], [0, 1]]);
/** 旧箱占另一半格（列，排：+1 靠门一排，-1 靠里一排）。 */
export const OLD_SLOTS = Object.freeze([[4, -1], [3, 1], [2, -1], [1, 1], [0, -1]]);

/** 节拍（秒）。 */
export const CUES = Object.freeze({
  spotLight: Object.freeze({ t0: 0.22, step: 0.12 }),
  walk: Object.freeze({ t0: 0.95, step: 0.15 }),
  title: Object.freeze({ t0: 0.2, out: Object.freeze([3.4, 4.0]) }),
  lidFlip: Object.freeze([3.1, 4.1]),
  lidGlide: Object.freeze([4.1, 4.85]),
  toLid: Object.freeze([2.4, 3.6]),
  toWide: Object.freeze([4.4, 5.8]),
  pass: Object.freeze({ t0: 3.3, gap: 0.4, lift: 0.5, drop: 0.45 }),
  rule: Object.freeze({ t0: 4.3 }),
  kun: Object.freeze([7.3, 9.5]),
  push: Object.freeze([6.6, 10]),
});
export const ROLL_SPEED = 3.6;
const ROLL_RAMP = 0.3;
export const LAND_SEC = 0.42;

/** 地上的两句字：标题与规则。每字 [字, 字高米数, 是否强调色]；x 是字脚一侧（靠镜头）。 */
export const PHRASES = Object.freeze({
  title: Object.freeze({ x: 3.2, z: 6.9, gap: 0.3, chars: Object.freeze([['北', 2.8, false], ['冥', 2.8, false]]) }),
  rule: Object.freeze({ x: 3.6, z: 3.6, gap: 0.2, chars: Object.freeze([['只', 1.4, false], ['传', 2.4, true], ['不', 1.4, false], ['走', 2.4, false]]) }),
});

/** 镜头：开场近看渔人和标题；掀棚顶时升起、把棚放在画面下半给盖板留出翻转的空；再退到全景，最后慢推。k 是 1280 宽时每米的像素。 */
const CAM_OPEN = Object.freeze({ x: -1.55, z: 1.95, k: 71 });
const CAM_OPEN_END = Object.freeze({ x: -1.6, z: 1.7, k: 74 });
const CAM_LID = Object.freeze({ x: -4.6, z: -7.6, k: 45 });
const CAM_WIDE = Object.freeze({ x: -1.6, z: -4.6, k: 55 });
const CAM_END = Object.freeze({ x: -0.9, z: -5.4, k: 59.5 });

const span = (a, b, t) => clamp((t - a) / (b - a), 0, 1);
const mixCam = (a, b, k) => ({ x: lerp(a.x, b.x, k), z: lerp(a.z, b.z, k), k: lerp(a.k, b.k, k) });

export function cameraAt(t) {
  const drift = mixCam(CAM_OPEN, CAM_OPEN_END, easeInOutSine(span(0, CUES.toLid[0], t)));
  const lid = mixCam(drift, CAM_LID, easeInOutCubic(span(CUES.toLid[0], CUES.toLid[1], t)));
  const wide = mixCam(lid, CAM_WIDE, easeInOutCubic(span(CUES.toWide[0], CUES.toWide[1], t)));
  return mixCam(wide, CAM_END, easeInOutSine(span(CUES.push[0], CUES.push[1], t)));
}

/** 匀速走、头尾各 0.3 秒加减速，返回走过的路程。 */
function travelled(tau, dist, v, ramp) {
  if (tau <= 0) return 0;
  const T = dist / v + ramp;
  if (tau >= T) return dist;
  if (tau < ramp) return (v * tau * tau) / (2 * ramp);
  if (tau < T - ramp) return v * (tau - ramp / 2);
  const r = T - tau;
  return dist - (v * r * r) / (2 * ramp);
}

/** 第 j 个渔人在时刻 t 的位置与步态；走得最远的（j=4）最先出发。 */
export function fisherAt(j, t) {
  const start = CUES.walk.t0 + (SPOTS_Z.length - 1 - j) * CUES.walk.step;
  const dist = QUEUE_Z[j] - SPOTS_Z[j];
  const d = travelled(t - start, dist, WALK_SPEED, WALK_RAMP);
  const arrive = start + dist / WALK_SPEED + WALK_RAMP;
  return {
    j,
    x: LINE_X,
    z: QUEUE_Z[j] - d,
    walking: t > start && t < arrive,
    phase: (d / GAIT_LEN) * Math.PI * 2,
    arrive,
    settled: smoothstep(arrive, arrive + 0.5, t),
  };
}

/** 箱子在传手链上的停靠点：0 是船上的原位，1..5 是五双手，6 是棚门口的地面。 */
function chainPoint(n, s) {
  if (s === 0) {
    const [x, layer, z] = STACK[n];
    return [x, BOAT.deckH + layer * CRATE.sh, z];
  }
  if (s <= SPOTS_Z.length) return [LINE_X + HOLD_DX, HOLD_H, SPOTS_Z[s - 1]];
  return [LINE_X, 0, SHED.z1 + 0.35];
}

/** 滚道路线：门口 → 滚道 → 沿滚道到列 → 侧移进格。 */
export function rollPath(n) {
  const [col, row] = FILL_ORDER[n];
  const x = SLOT_COLS[col];
  return [
    [LINE_X, SHED.z1 + 0.35],
    [LINE_X, SHED.laneZ],
    [x, SHED.laneZ],
    [x, SHED.laneZ + row * ROW_OFFSET],
  ];
}

function pathLength(pts) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return L;
}

function alongPath(pts, d) {
  let left = d;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (left <= seg || i === pts.length - 1) {
      const k = seg > 0 ? clamp(left / seg, 0, 1) : 1;
      return [lerp(pts[i - 1][0], pts[i][0], k), lerp(pts[i - 1][1], pts[i][1], k)];
    }
    left -= seg;
  }
  return pts[pts.length - 1];
}

/** 一只新箱在时刻 t 的状态。hop 是一手到下一手的秒数（参数）。 */
export function crateAt(n, t, hop, bob = 0) {
  const { t0, gap, lift, drop } = CUES.pass;
  const leave = t0 + n * gap;
  const durs = [lift, ...SPOTS_Z.slice(1).map(() => hop), drop];
  let tau = t - leave;
  if (tau < 0) {
    const [x, h, z] = chainPoint(n, 0);
    return { n, phase: 'stack', x, h: h + bob, z, s: 0 };
  }
  for (let seg = 0; seg < durs.length; seg++) {
    if (tau < durs[seg]) {
      const u = tau / durs[seg];
      const k = easeInOutSine(u);
      const a = chainPoint(n, seg);
      const b = chainPoint(n, seg + 1);
      const arc = seg === 0 ? 0.35 : seg === durs.length - 1 ? 0.12 : 0.16;
      const a0 = seg === 0 ? bob : 0;
      return {
        n,
        phase: 'chain',
        x: lerp(a[0], b[0], k),
        h: lerp(a[1] + a0, b[1], k) + arc * Math.sin(Math.PI * u),
        z: lerp(a[2], b[2], k),
        s: seg + k,
      };
    }
    tau -= durs[seg];
  }
  const pts = rollPath(n);
  const L = pathLength(pts);
  const d = travelled(tau, L, ROLL_SPEED, ROLL_RAMP);
  const [x, z] = alongPath(pts, d);
  return { n, phase: d >= L ? 'placed' : 'roll', x, h: 0, z, s: SPOTS_Z.length + 1 + d / L };
}

/** 棚顶盖板：先绕远边翻过去（纸面朝上），再往远处滑走、淡出。 */
export function lidAt(t) {
  const flip = easeInOutCubic(span(CUES.lidFlip[0], CUES.lidFlip[1], t));
  const glide = easeInOutSine(span(CUES.lidGlide[0], CUES.lidGlide[1], t));
  return { angle: flip * Math.PI, glide, alpha: 1 - smoothstep(0.55, 1, glide) };
}

/** 一句地面字每个字的落地进度；字按 charStep 秒一个接一个落下。 */
export function phraseAt(key, t, charStep) {
  const P = PHRASES[key];
  const t0 = key === 'title' ? CUES.title.t0 : CUES.rule.t0;
  const out = key === 'title' ? 1 - smoothstep(CUES.title.out[0], CUES.title.out[1], t) : 1;
  return {
    key,
    land: P.chars.map((_, i) => span(t0 + i * charStep, t0 + i * charStep + LAND_SEC, t)),
    fade: out,
  };
}

/** 箭头只标第一箱正在走的那一段：头领先首箱一个身位，尾巴在后面淡掉。 */
export function arrowAt(t, hop) {
  const first = crateAt(0, t, hop);
  const fromZ = SPOTS_Z[0] + 0.6;
  const toZ = SHED.z1 + 0.25;
  const lead = first.phase === 'stack' ? fromZ : Math.max(toZ, first.z - 1.4);
  const grow = smoothstep(CUES.pass.t0 - 0.25, CUES.pass.t0 + 0.2, t);
  const atDoor = CUES.pass.t0 + CUES.pass.lift + (SPOTS_Z.length - 1) * hop + CUES.pass.drop;
  const done = smoothstep(atDoor - 0.2, atDoor + 0.5, t);
  return { fromZ, toZ, head: lerp(fromZ, lead, grow), alpha: grow * (1 - done) };
}

export function evaluate(_ctx, params = {}, f = 0, _dt = 0) {
  const p = resolveStyleParams(card, params);
  // dt 是宿主给的帧长，不是帧内偏移：时间只由整数帧决定。
  const frame = Number.isFinite(f) ? Math.max(0, Math.floor(f)) : 0;
  const t = frame / NATIVE_FPS;
  const stage = stageOf(t, DURATION_SEC);
  const bob = 0.035 * Math.sin((t / 2.6) * Math.PI * 2);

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
      bob,
      spots: SPOTS_Z.map((_, j) => {
        const order = SPOTS_Z.length - 1 - j;
        const lit = smoothstep(0, 0.25, t - (CUES.spotLight.t0 + order * CUES.spotLight.step));
        return { lit, taken: fisherAt(j, t).settled };
      }),
      fishers: SPOTS_Z.map((_, j) => fisherAt(j, t)),
      crates: FILL_ORDER.map((_, n) => crateAt(n, t, p.hopSec, bob)),
      lid: lidAt(t),
      title: phraseAt('title', t, p.charStep),
      rule: phraseAt('rule', t, p.charStep),
      arrow: arrowAt(t, p.hopSec),
      kunRise: easeInOutSine(span(CUES.kun[0], CUES.kun[1], t)),
      seaDrift: t * 0.22,
    },
  };
}
