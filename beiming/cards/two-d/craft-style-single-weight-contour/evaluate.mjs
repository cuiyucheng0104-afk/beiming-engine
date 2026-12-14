// 来源：本文件参考 肖雄 sy-style-100 固定快照里 04-lineart 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/04-lineart/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// 等粗轮廓线 · 求值侧：北冥夜海的一段 10 秒短片。
// 这里只放纯函数：拍点表、海面高度场（涌浪 + 鲲背 + 喷气涟漪）、行的深度分布、相机路径、
// 每条海流线什么时候并进哪一行的哪一段，以及每帧的出场量。描线、遮挡填底、标题轮廓与颗粒都在 comp.mjs。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import {
  TAU, clamp, easeInOutCubic, easeInOutSine, easeOutCubic, fbm2d, lerp, smoothstep,
} from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
export const BPM = 90;
export const BEAT = 60 / BPM; // 2/3 秒 = 30 fps 的 20 帧

const onBeat = (n) => n * BEAT;

/** 全片拍点（秒）。全部落在 90 BPM 的半拍上，且都是 30 fps 的整帧（自测逐项核对）。 */
export const CUE = Object.freeze({
  pen: onBeat(0), // 海流线开始生长
  penFull: onBeat(2), // 长度长满
  settle: onBeat(2.5), // 最近一行的海流线开始并线
  solid: onBeat(5.5), // 海面开始不透明（逐行消隐）
  solidEnd: onBeat(6.5),
  rise: onBeat(6), // 鲲背开始顶起海面
  riseEnd: onBeat(9),
  spout: onBeat(8), // 喷气：细线水柱 + 涟漪
  dipper: onBeat(9), // 北斗逐颗连线
  dipperEnd: onBeat(11),
  trace: onBeat(10), // 强调色沿鲲脊从尾描到头
  traceEnd: onBeat(12),
  title: onBeat(11), // 片名外轮廓从左写出
  titleEnd: onBeat(12.5),
  fluke: onBeat(12), // 鲲背下沉、尾鳍竖出水面
  flukeEnd: onBeat(13.5),
});

/** 海流线并线节奏：近行先并，按行深度错开，再加每条线自己的小抖动。全部在海面转实之前并完。 */
export const SETTLE = Object.freeze({ spread: 1.1, jitter: 0.28, dur: 0.92 });
export const SETTLE_DONE = CUE.settle + SETTLE.spread + SETTLE.jitter + SETTLE.dur;

/** 海面网格：行在世界里固定（z 向远），每行的横向半宽随深度放大，正好盖住视野。 */
export const SEA = Object.freeze({
  zNear: 4.2, zFar: 66, power: 1.5, points: 150, perRow: 11, widthAt0: 8.5, widthSlope: 0.98, widthMax: 64,
});

export function rowHalfWidth(z) {
  return Math.min(SEA.widthMax, SEA.widthAt0 + SEA.widthSlope * z);
}

const depthMemo = new Map();
/** 每行的世界深度 z（r = 0 最近）。 */
export function rowDepths(rows) {
  if (depthMemo.has(rows)) return depthMemo.get(rows);
  const out = new Float64Array(rows);
  for (let r = 0; r < rows; r++) out[r] = SEA.zNear + (SEA.zFar - SEA.zNear) * (r / (rows - 1)) ** SEA.power;
  depthMemo.set(rows, out);
  return out;
}

// ---------- 鲲 ----------
/** 鲲背：中心、身轴朝向（弧度，从 +x 转向 +z）、半身长、半宽、背高（米）。 */
export const KUN = Object.freeze({ x: 1.5, z: 27, heading: 0.36, half: 14, girth: 4.6, height: 6.2 });
const KC = Math.cos(KUN.heading);
const KS = Math.sin(KUN.heading);

/** 世界坐标转鲲的身轴坐标：a 沿身（头为正），c 横向。 */
export function kunLocal(x, z) {
  const dx = x - KUN.x, dz = z - KUN.z;
  return { a: dx * KC + dz * KS, c: -dx * KS + dz * KC };
}

/** 身轴坐标转世界坐标。 */
export function kunWorld(a, c) {
  return { x: KUN.x + a * KC - c * KS, z: KUN.z + a * KS + c * KC };
}

/** 鲲背形状 0..1：头端钝圆、尾端缓收，横截面随身段变窄。 */
export function kunShape(x, z) {
  const { a, c } = kunLocal(x, z);
  const u = a / KUN.half;
  const along = u >= 0 ? Math.exp(-((u / 0.82) ** 4)) : Math.exp(-1.5 * u * u);
  const w = KUN.girth * (0.4 + 0.6 * along);
  return along * Math.exp(-((c / w) ** 2));
}

/** 喷气孔：身轴前段偏头。 */
export const BLOWHOLE = Object.freeze(kunWorld(0.42 * KUN.half, 0));

const span01 = (t, a, b) => clamp((t - a) / (b - a), 0, 1);

/** 鲲背抬升高度（米）：抬升段只升不降，到位后轻微起伏，尾鳍出水时背下沉三成（下潜）。 */
export function kunLift(t, kunRise = 1) {
  const up = easeInOutCubic(span01(t, CUE.rise, CUE.riseEnd));
  const breathe = t > CUE.riseEnd ? 0.05 * Math.sin((TAU * (t - CUE.riseEnd)) / (3 * BEAT)) : 0;
  const dive = 1 - 0.3 * easeInOutSine(span01(t, CUE.fluke, CUE.flukeEnd + BEAT));
  return kunRise * KUN.height * up * (1 + breathe) * dive;
}

/**
 * 尾鳍：竖在鲲尾处的一片薄板，正对镜头略偏（为了读得出形状，不按真鲸的朝向）。
 * 轮廓在板面局部坐标 (u 横, v 竖，米)：鳍柄 → 左前缘 → 左尖 → 后缘缺刻 → 右尖 → 右前缘 → 鳍柄。
 */
export const FLUKE = Object.freeze({ along: -0.88, span: 6.6, neck: 2.4, notch: 3.6, tip: 5.6, stem: 0.8, facing: 0.16, sunk: -8.2, up: 0.3 });

/** 一侧尾叶（side = -1 左、1 右）：前缘从鳍柄顶端先横出再上扬到叶尖，后缘从叶尖鼓着回到缺刻。 */
function flukeLobe(side, n = 20) {
  const { span, neck, notch, tip, stem } = FLUKE;
  const lead = [];
  const trail = [];
  for (let k = 0; k <= n; k++) {
    const w = k / n;
    lead.push([side * (stem + (span - stem) * w), neck + (tip - neck - 2.2) * w + 2.2 * w ** 3]);
    trail.push([side * span * w, notch + (tip - notch) * w ** 0.9 + 0.5 * Math.sin(Math.PI * w)]);
  }
  return { lead, trail };
}

function buildFlukeOutline() {
  const { stem, neck } = FLUKE;
  const L = flukeLobe(-1);
  const Rt = flukeLobe(1);
  return [
    [-stem * 1.25, -3], [-stem, neck],
    ...L.lead.slice(1), ...L.trail.slice(0, -1).reverse(),
    ...Rt.trail.slice(1), ...Rt.lead.slice(0, -1).reverse(),
    [stem, neck], [stem * 1.25, -3],
  ];
}

export const FLUKE_OUTLINE = Object.freeze(buildFlukeOutline());
export const FLUKE_ROOT = Object.freeze(kunWorld(FLUKE.along * KUN.half, 0));

/** 尾鳍板面竖向偏移（米）：出水前整片在水下。 */
export function flukeLift(t) {
  return lerp(FLUKE.sunk, FLUKE.up, easeOutCubic(span01(t, CUE.fluke, CUE.flukeEnd)));
}

export const RIPPLE = Object.freeze({ speed: 8, wave: 1.25, packet: 6, amp: 1.5, decay: 3.2 });

/** 涟漪前沿半径（米），喷气之前为 -1。 */
export function rippleRadius(t) {
  return t < CUE.spout ? -1 : RIPPLE.speed * (t - CUE.spout);
}

export function rippleAmp(t) {
  return t < CUE.spout ? 0 : RIPPLE.amp * Math.exp(-(t - CUE.spout) / RIPPLE.decay);
}

/** 涌浪 + 碎浪（米）：涌浪朝镜头方向推来。 */
export function swell(x, z, t) {
  const roll = 0.95 * Math.sin(0.07 * x + 0.43 * z + 1.35 * t);
  const cross = 0.38 * Math.sin(-0.27 * x + 0.31 * z + 0.85 * t + 1.7);
  const chop = (fbm2d(x * 0.12 + 0.05 * t, z * 0.12 - 0.11 * t, { octaves: 3, seed: 29 }) - 0.5) * 3.0;
  return roll + cross + chop;
}

/** 海面高度（米）：涌浪在鲲背上被压平，鲲背顶起，涟漪只在水面上走。 */
export function seaHeight(x, z, t, kunRise = 1) {
  const lift = kunLift(t, kunRise);
  const k = kunShape(x, z);
  const flat = clamp(lift / KUN.height, 0, 1) * k;
  let h = swell(x, z, t) * (1 - 0.85 * flat) + lift * k;
  const R = rippleRadius(t);
  if (R > 0) {
    const r = Math.hypot(x - BLOWHOLE.x, z - BLOWHOLE.z);
    const lag = r - R;
    if (lag < 2) h += rippleAmp(t) * Math.sin(lag * RIPPLE.wave) * Math.exp(-(((lag + RIPPLE.packet * 0.6) / RIPPLE.packet) ** 2)) * (1 - k);
  }
  return h;
}

// ---------- 海流线 → 行的分段 ----------
/** 海流线 i 属于第几行、第几段。 */
export function currentSlot(i, perRow = SEA.perRow) {
  return { row: Math.floor(i / perRow), seg: i % perRow };
}

/** 第 seg 段在行上的参数范围 [u0, u1]（0..1），各段首尾相接。 */
export function segmentSpan(seg, perRow = SEA.perRow) {
  return [seg / perRow, (seg + 1) / perRow];
}

/** 海流线 i 的并线进度 0..1（近行先并，深度错开加抖动）。 */
export function settleOf(i, t, rows, perRow = SEA.perRow) {
  const { row } = currentSlot(i, perRow);
  const start = CUE.settle + (row / Math.max(1, rows - 1)) * SETTLE.spread + hash1d(i, 4127) * SETTLE.jitter;
  return easeInOutCubic(span01(t, start, start + SETTLE.dur));
}

// ---------- 相机 ----------
/** 全片一条连续的前推：开头就在动（线性项保底），中段最快，结尾放缓。 */
export function cameraAt(t) {
  const u = clamp(t / DURATION_SEC, 0, 1);
  const k = 0.22 * u + 0.78 * easeInOutSine(u);
  return {
    eye: [lerp(-3.2, 1.2, k), lerp(7.6, 5.9, k), lerp(-7, -1.5, k)],
    target: [lerp(-1.6, 1.4, k), lerp(1.0, 2.2, k), lerp(42, 40, k)],
    fov: 50,
  };
}

// ---------- 每帧出场量 ----------
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, DURATION_SEC);
  const spoutAge = t - CUE.spout;

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/single-weight-contour', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      beat: t / BEAT,
      act: stage.act,
      actName: stage.name,
      params: p,
      camera: cameraAt(t),
      penGrow: easeOutCubic(span01(t, CUE.pen, CUE.penFull)),
      settling: t >= CUE.settle && t < SETTLE_DONE,
      currentsLive: t < SETTLE_DONE,
      solid: easeInOutSine(span01(t, CUE.solid, CUE.solidEnd)),
      kunLift: kunLift(t, p.kunRise),
      ripple: { radius: rippleRadius(t), amp: rippleAmp(t) },
      spout: {
        age: spoutAge,
        alpha: spoutAge < 0 ? 0 : smoothstep(0, 0.12, spoutAge) * (1 - smoothstep(1.3, 2.1, spoutAge)),
      },
      dipper: { u: span01(t, CUE.dipper, CUE.dipperEnd), alpha: smoothstep(CUE.dipper - 0.2, CUE.dipper + 0.3, t) },
      trace: { u: easeInOutCubic(span01(t, CUE.trace, CUE.traceEnd)), live: t >= CUE.trace, endT: CUE.traceEnd },
      fluke: { live: t >= CUE.fluke, lift: flukeLift(t), sway: 0.06 * Math.sin((TAU * Math.max(0, t - CUE.fluke)) / (4 * BEAT)) },
      title: {
        write: easeInOutSine(span01(t, CUE.title, CUE.titleEnd)),
        rule: easeOutCubic(span01(t, CUE.title + 0.5 * BEAT, CUE.titleEnd + 0.5 * BEAT)),
        sub: smoothstep(CUE.titleEnd - 0.2, CUE.titleEnd + 0.5, t),
      },
      fadeIn: smoothstep(0, 0.45, t),
    },
  };
}
