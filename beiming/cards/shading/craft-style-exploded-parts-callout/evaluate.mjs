// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 teardown 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/teardown/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 零件爆炸标注 · 求值侧：器物的毫米模型、节拍上的分层升起、轨道相机、灯光编排与标注时序。
// 题材：北冥渔人的航海罗盘——合着时指针摆定北方，随后五层沿轴线升起，每层挂上名字与尺寸，
// 舱灯暗下时方位盘上的夜光点亮起，最后停成一张可以印出来的零件图。
// 长度单位毫米，地面 y = 0，器物轴线即 y 轴。纯同构模块：不读时钟、不用全局随机数。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = card.id;
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const TEMPO_BPM = 120;
export const BEAT_SEC = 60 / TEMPO_BPM;

// ───────── 器物：一只罗盘的毫米尺寸。屏上每个数字都从这里算出来 ─────────
export const MODEL = Object.freeze({
  base: Object.freeze({ r: 48, h: 8, chamfer: 2.5 }),
  bowl: Object.freeze({ r: 43, bottom: 8, top: 26, innerR: 39.5, floor: 12, foot: 2 }),
  pin: Object.freeze({ r: 1.2, top: 19.5 }),
  card: Object.freeze({ r: 34, y: 12.2, t: 1.2, hole: 1.7 }),
  needle: Object.freeze({ halfL: 31, halfW: 4.5, y: 18.9, t: 1.6, capR: 3, capH: 2.9 }),
  bezel: Object.freeze({ innerR: 38.5, r: 43.5, bottom: 26, top: 31, bevel: 1.5 }),
  glass: Object.freeze({ r: 38.5, top: 29.2 }),
  screw: Object.freeze({ ringR: 40.75, headR: 1.45, headTop: 31.9, shaftR: 0.85, shaftBottom: 22, count: 4 }),
});

/** 北方在水平面内的方向角（弧度，从 +x 向 +z 量）。方位盘上的 N 与指针静止时都朝这里。 */
export const NORTH_ANGLE = 0.3;

const fmt = (mm) => String(Math.round(mm * 10) / 10);

/** 每层合拢时的竖向范围 [下沿, 上沿]（含随层走的小件：外壳带轴尖，指针带帽）。 */
export const LAYER_SPAN = Object.freeze({
  base: Object.freeze([0, MODEL.base.h]),
  bowl: Object.freeze([MODEL.bowl.bottom, MODEL.bowl.top]),
  card: Object.freeze([MODEL.card.y, MODEL.card.y + MODEL.card.t]),
  needle: Object.freeze([MODEL.needle.y - 0.3, MODEL.needle.y + MODEL.needle.capH]),
  cover: Object.freeze([MODEL.bezel.bottom, MODEL.bezel.top]),
  screws: Object.freeze([MODEL.screw.shaftBottom, MODEL.screw.headTop]),
});
/** 散开时相邻两层包围盒之间的净空（毫米，乘 explodeGap）。 */
export const LAYER_GAP_MM = 15;

// 五个标注层（自上而下）；螺钉随上盖一同成组，不单独挂牌。
export const STACK = Object.freeze([
  Object.freeze({ id: 'cover', name: '上盖', spec: `⌀ ${fmt(2 * MODEL.bezel.r)} mm` }),
  Object.freeze({ id: 'needle', name: '指针', spec: `${fmt(2 * MODEL.needle.halfL)} × ${fmt(2 * MODEL.needle.halfW)} mm` }),
  Object.freeze({ id: 'card', name: '方位盘', spec: `⌀ ${fmt(2 * MODEL.card.r)} mm` }),
  Object.freeze({ id: 'bowl', name: '外壳', spec: `⌀ ${fmt(2 * MODEL.bowl.r)} × ${fmt(MODEL.bowl.top - MODEL.bowl.bottom)} mm` }),
  Object.freeze({ id: 'base', name: '木座', spec: `⌀ ${fmt(2 * MODEL.base.r)} × ${fmt(MODEL.base.h)} mm` }),
]);

/** 散开到位时各层的升起量：自下而上逐层叠，让每两层之间的净空都等于 gap。 */
export function restingLifts(gap) {
  const order = ['base', 'bowl', 'card', 'needle', 'cover', 'screws'];
  const out = { base: 0 };
  let ceiling = LAYER_SPAN.base[1];
  for (const id of order.slice(1)) {
    const [lo, hi] = LAYER_SPAN[id];
    // 方位盘要越过外壳的口沿，所以下一层的地板取已叠高度的最高处
    out[id] = Math.max(0, ceiling + gap - lo);
    ceiling = Math.max(ceiling, hi + out[id]);
  }
  return out;
}

// ───────── 时间线：120 BPM，一拍 0.5 秒；分层、标注、亮灯、尺寸都落在拍或半拍上 ─────────
export const CUE = Object.freeze({
  sweepIn: 0.25, sweepOut: 1.75,
  dimsIn: 1.0, dimsOut: 2.5, hush: 2.5,
  lift: 3.0, // 第二小节第三拍：分层的重拍
  labelsIn: 4.5, labelStep: 0.16,
  lumeIn: 6.0, lumeFull: 6.5,
  titleIn: 8.0,
});
const LIFT_SEC = 1.2;
const SCREW_WAVE_SEC = 0.06;
const FLOAT_MM = 1.1;
const FLOAT_PERIOD = 2.6;

/** 自上而下的起升时刻：螺钉成波先走，然后上盖、指针、方位盘、外壳，相邻错开 liftStagger 秒。 */
export function liftSchedule(stagger) {
  const at = {};
  const wave = MODEL.screw.count * SCREW_WAVE_SEC;
  STACK.forEach((layer, i) => { at[layer.id] = layer.id !== 'base' ? CUE.lift + wave + i * stagger : Infinity; });
  return at;
}

/** 起步平滑、中段最快、落定拖长：先把时间往前压，再走对称的三次缓动。 */
export function liftEase(u) {
  const w = 1 - (1 - clamp(u)) ** 1.8;
  return easeInOutCubic(w);
}

function heldFloat(t, settleAt, phase) {
  const on = smoothstep(settleAt, settleAt + 0.6, t);
  return on * FLOAT_MM * Math.sin((2 * Math.PI * t) / FLOAT_PERIOD + phase);
}

/** 螺钉按离镜头左后角的远近排成波：先离开的在左后。 */
export function screwOrder() {
  const n = MODEL.screw.count;
  const ids = Array.from({ length: n }, (_, k) => k);
  const corner = (k) => {
    const a = Math.PI / 4 + (k * 2 * Math.PI) / n;
    return Math.hypot(Math.cos(a) + 1, Math.sin(a) + 1);
  };
  return ids.sort((a, b) => corner(a) - corner(b));
}

function layerLifts(t, p) {
  const at = liftSchedule(p.liftStagger);
  const rest = restingLifts(LAYER_GAP_MM * p.explodeGap);
  const out = {};
  STACK.forEach((layer, i) => {
    if (layer.id === 'base') { out.base = 0; return; }
    const u = (t - at[layer.id]) / LIFT_SEC;
    const settle = at[layer.id] + LIFT_SEC;
    out[layer.id] = rest[layer.id] * liftEase(u) + (t > settle ? heldFloat(t, settle, 1.7 * i) : 0);
  });
  const order = screwOrder();
  out.screws = order.map(() => 0);
  order.forEach((k, rank) => {
    const start = CUE.lift + rank * SCREW_WAVE_SEC;
    const settle = start + LIFT_SEC;
    out.screws[k] = rest.screws * liftEase((t - start) / LIFT_SEC)
      + (t > settle ? heldFloat(t, settle, 0.9 * k) : 0);
  });
  return out;
}

/** 开场指针被晃过、带阻尼摆回北方；分层后只剩很轻的漂移。 */
export function needleHeading(t) {
  const swing = 0.62 * Math.exp(-t / 0.55) * Math.cos((2 * Math.PI * t) / 0.86);
  return NORTH_ANGLE + swing + 0.006 * Math.sin(t * 0.9);
}

// ───────── 相机：环绕轨道的关键帧，逐分量单调三次插值，不冲过关键帧 ─────────
// [秒, 方位角°, 仰角°, 距离 mm, 注视高度 mm, 视场°, 画面左移比例]
export const RAIL = Object.freeze([
  [0.0, -58, 13, 158, 24, 27, 0],
  [1.0, -47, 17, 205, 21, 27, 0],
  [2.0, -38, 24, 268, 18, 27, 0.02],
  [3.0, -31, 26, 300, 24, 27, 0.05],
  [4.3, -15, 22, 405, 56, 27, 0.11],
  [6.0, -3, 20, 412, 58, 27, 0.115],
  [8.0, 9, 19, 398, 58, 27, 0.115],
  [10.0, 17, 18, 390, 58, 27, 0.115],
].map((k) => Object.freeze(k)));

function monoSlopes(xs, ys) {
  const n = xs.length;
  const d = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  const m = new Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const k = 3 / Math.sqrt(s);
      m[i] = k * a * d[i];
      m[i + 1] = k * b * d[i];
    }
  }
  return m;
}
const RAIL_SLOPES = Object.freeze(
  Array.from({ length: RAIL[0].length - 1 }, (_, c) => Object.freeze(monoSlopes(RAIL.map((k) => k[0]), RAIL.map((k) => k[c + 1])))),
);

/** 第 c 个分量在 t 的取值（Hermite，斜率经单调修正）。 */
export function railValue(t, c) {
  const n = RAIL.length;
  if (t <= RAIL[0][0]) return RAIL[0][c + 1];
  if (t >= RAIL[n - 1][0]) return RAIL[n - 1][c + 1];
  let i = 0;
  while (t > RAIL[i + 1][0]) i++;
  const h = RAIL[i + 1][0] - RAIL[i][0];
  const s = (t - RAIL[i][0]) / h;
  const y0 = RAIL[i][c + 1];
  const y1 = RAIL[i + 1][c + 1];
  const m = RAIL_SLOPES[c];
  const s2 = s * s;
  const s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * y0 + (s3 - 2 * s2 + s) * h * m[i] + (-2 * s3 + 3 * s2) * y1 + (s3 - s2) * h * m[i + 1];
}

export function cameraAt(t) {
  const az = (railValue(t, 0) * Math.PI) / 180;
  const el = (railValue(t, 1) * Math.PI) / 180;
  const dist = railValue(t, 2);
  const target = [0, railValue(t, 3), 0];
  const ce = Math.cos(el);
  return {
    az, el, dist, target,
    eye: [target[0] + dist * ce * Math.sin(az), target[1] + dist * Math.sin(el), target[2] + dist * ce * Math.cos(az)],
    fov: railValue(t, 4),
    shift: railValue(t, 5),
  };
}

/** 相机基与投影：世界点 → 像素；像素 → 视线。合成侧与自测共用。 */
export function makeView(cam, W, H) {
  const [ex, ey, ez] = cam.eye;
  let fx = cam.target[0] - ex;
  let fy = cam.target[1] - ey;
  let fz = cam.target[2] - ez;
  const fl = Math.hypot(fx, fy, fz);
  fx /= fl; fy /= fl; fz /= fl;
  // right = f × up(0,1,0)
  let rx = -fz;
  let rz = fx;
  const rl = Math.hypot(rx, rz);
  rx /= rl; rz /= rl;
  const ux = -rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy;
  const focal = (H / 2) / Math.tan((cam.fov * Math.PI) / 360);
  const cx = W / 2 - cam.shift * W;
  const cy = H / 2;
  return {
    W, H, focal, cx, cy,
    eye: [ex, ey, ez], f: [fx, fy, fz], r: [rx, 0, rz], u: [ux, uy, uz],
    project(p) {
      const vx = p[0] - ex;
      const vy = p[1] - ey;
      const vz = p[2] - ez;
      const z = vx * fx + vy * fy + vz * fz;
      if (z <= 1e-3) return null;
      const x = vx * rx + vz * rz;
      const y = vx * ux + vy * uy + vz * uz;
      return { x: cx + (x / z) * focal, y: cy - (y / z) * focal, z };
    },
  };
}

// ───────── 布光：灯架跟着相机方位转，所以每一帧的高光关系一致 ─────────
function rigLights(t, p) {
  const lume = smoothstep(CUE.lumeIn, CUE.lumeFull, t) * p.cardGlow;
  const dim = smoothstep(CUE.lumeIn, CUE.lumeFull, t);
  const open = smoothstep(0, 0.35, t);
  const sweepU = clamp((t - CUE.sweepIn) / (CUE.sweepOut - CUE.sweepIn));
  const sweepOn = t >= CUE.sweepIn && t < CUE.sweepOut;
  return {
    key: lerp(0.35, 1.0, open) * lerp(1, 0.5, dim),
    rim: 1.0,
    top: lerp(0.42, 0.24, dim),
    lume,
    sweep: sweepOn ? Math.sin(Math.PI * sweepU) ** 1.5 : 0,
    sweepAngle: lerp(-1.25, 1.15, easeInOutCubic(sweepU)),
  };
}

// ───────── 标注：锚点在零件上，牌子在右侧固定的一列 ─────────
export const CALLOUT_COLUMN_X = 0.735; // 画幅宽度的比例，整片不动
export const CALLOUT_MIN_GAP = 0.085; // 相邻两牌最小竖向间距（画幅高度的比例）

function drawIn(t, t0, dur) {
  return easeOutCubic(clamp((t - t0) / dur));
}

function calloutStates(t, lifts) {
  return STACK.map((layer, i) => {
    const t0 = CUE.labelsIn + i * CUE.labelStep;
    return {
      id: layer.id,
      index: String(i + 1).padStart(2, '0'),
      name: layer.name,
      spec: layer.spec,
      lift: lifts[layer.id],
      leader: drawIn(t, t0, 0.38),
      text: drawIn(t, t0 + 0.18, 0.32),
    };
  });
}

/**
 * 每层锚点（世界坐标）：圆形零件取朝向镜头右前方的那一点，指针取北半段上的固定点。
 * 返回 [x, y, z]。
 */
export function anchorPoint(id, st) {
  const cam = st.camera;
  const side = cam.az + Math.PI / 2 - 0.5; // 镜头右手偏前
  const polar = (r, y) => [r * Math.sin(side), y, r * Math.cos(side)];
  const L = st.lifts;
  switch (id) {
    case 'cover': return polar(MODEL.bezel.innerR + 1.8, MODEL.bezel.top + L.cover);
    case 'needle': {
      const h = st.needle.heading;
      const u = MODEL.needle.halfL * 0.55;
      return [u * Math.cos(h), MODEL.needle.y + MODEL.needle.t + L.needle, u * Math.sin(h)];
    }
    case 'card': return polar(MODEL.card.r - 2.5, MODEL.card.y + MODEL.card.t + L.card);
    case 'bowl': return polar(MODEL.bowl.r, (MODEL.bowl.bottom + MODEL.bowl.top) / 2 + L.bowl);
    default: return polar(MODEL.base.r - 0.5, MODEL.base.h * 0.55);
  }
}

/** 牌子排位：锚点投影后按竖向顺序松弛，保证最小间距且整块留在画面内。 */
export function placeCallouts(st, W, H) {
  const view = makeView(st.camera, W, H);
  const col = Math.round(CALLOUT_COLUMN_X * W);
  const gap = CALLOUT_MIN_GAP * H;
  const items = st.callouts.map((c) => {
    const a = view.project(anchorPoint(c.id, st));
    return { ...c, ax: a ? a.x : col - 60, ay: a ? a.y : H / 2, x: col, y: a ? a.y : H / 2 };
  });
  // 在「自上而下、相邻至少 gap」的约束下离锚点最近的排法：对 y_i - i·gap 做保序回归
  const blocks = [];
  items.forEach((it, i) => {
    blocks.push({ sum: it.y - i * gap, n: 1 });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1];
      const a = blocks[blocks.length - 2];
      if (a.sum / a.n <= b.sum / b.n) break;
      a.sum += b.sum;
      a.n += b.n;
      blocks.pop();
    }
  });
  let k = 0;
  for (const b of blocks) for (let j = 0; j < b.n; j++, k++) items[k].y = b.sum / b.n + k * gap;
  const top = 0.12 * H;
  const bottom = 0.9 * H;
  const shiftDown = Math.max(0, top - items[0].y);
  const shiftUp = Math.max(0, items[items.length - 1].y + shiftDown - bottom);
  for (const it of items) it.y += shiftDown - shiftUp;
  const nameSize = Math.round(0.034 * H);
  const specSize = Math.round(0.02 * H);
  for (const it of items) {
    const width = Math.max(it.name.length * nameSize * 1.06, it.spec.length * specSize * 0.6);
    it.box = [col, it.y - nameSize * 1.25, col + 34 + width, it.y + specSize * 1.9];
  }
  return items;
}

// ───────── 尺寸线：开场画在合拢的器物上，零件动之前收掉 ─────────
function dimensionStates(t, st) {
  const cam = st.camera;
  const right = [Math.cos(cam.az), 0, -Math.sin(cam.az)];
  const toward = [Math.sin(cam.az), 0, Math.cos(cam.az)];
  const out = [];
  const actOne = 1 - smoothstep(CUE.dimsOut - 0.3, CUE.dimsOut, t);
  if (t > CUE.dimsIn - 0.05 && actOne > 0) {
    const R = MODEL.base.r;
    const front = R + 13;
    const at = (s, f, y) => [right[0] * s + toward[0] * f, y, right[2] * s + toward[2] * f];
    out.push({
      id: 'width', text: `${fmt(2 * R)} mm`, alpha: actOne, draw: drawIn(t, CUE.dimsIn, 0.55),
      a: at(-R, front, 0.2), b: at(R, front, 0.2),
      ext: [[at(-R, 2, 0.2), at(-R, front + 3, 0.2)], [at(R, 2, 0.2), at(R, front + 3, 0.2)]],
    });
    const side = R + 12;
    const hTop = MODEL.bezel.top;
    out.push({
      id: 'height', text: `${fmt(hTop)} mm`, alpha: actOne, draw: drawIn(t, CUE.dimsIn + BEAT_SEC, 0.55),
      a: at(side, 0, 0), b: at(side, 0, hTop),
      ext: [[at(MODEL.bezel.r, 0, hTop), at(side + 3, 0, hTop)]],
    });
  }
  return out;
}

function badArg(message) {
  return Object.assign(new Error(`${CARD_ID}: ${message}`), { code: 'usage.bad-argument' });
}

/** 纯数据求值：相机、各层升起量、指针、灯光、标注与尺寸线时序。 */
export function evaluate(ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  if (!/^#[0-9a-f]{6}$/i.test(p.accentColor)) throw badArg('accentColor must be #rrggbb');
  const fps = Number.isFinite(ctx?.fps) && ctx.fps > 0 ? ctx.fps : NATIVE_FPS;
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const t = clamp((frame + sub) / fps, 0, DURATION_SEC);

  const camera = cameraAt(t);
  const lifts = layerLifts(t, p);
  const st = {
    meta: buildStyleCardMeta(card, { styleId: 'bm/exploded-parts-callout', fps }),
    frame,
    t,
    params: p,
    camera,
    lifts,
    needle: { heading: needleHeading(t) },
    lights: rigLights(t, p),
    callouts: calloutStates(t, lifts),
    title: { alpha: smoothstep(CUE.titleIn, CUE.titleIn + 0.6, t), brush: '北冥', line: '远洋导航' },
  };
  st.dims = dimensionStates(t, st);
  return { styleState: st };
}
