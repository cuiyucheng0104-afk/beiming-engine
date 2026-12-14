// 来源：本文件参考 肖雄 sy-style-100 固定快照里 02-isometric 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/02-isometric/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// 斜角积木场景（数据侧）：港城地台的布局表、到达时刻表、相机与时段。全部是按时间直接求值的纯函数。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutSine, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';

export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

// —— 地台：12×12 格，格边长 1；z 向上，地面 z = 0 ——
export const GRID = 12;
export const RIM = 0.2;
export const EDGE = GRID + RIM;
export const FLOOR_H = 0.34;
export const SLAB_BOTTOM = -1.05;
export const ROAD_ROWS = Object.freeze([3, 7]);
export const ROAD_COL = 6;
export const HARBOR_ROW = 8;
/** 防波堤沿地台左缘伸到前沿，灯塔立在堤头。 */
export const MOLE = Object.freeze({ x0: -RIM, x1: 0.45, y0: HARBOR_ROW, y1: EDGE, top: 0.06 });
/** 港池：地台前缘开口，水从开口泻下。 */
export const BASIN = Object.freeze({ x0: MOLE.x1, x1: ROAD_COL, y0: HARBOR_ROW, y1: EDGE, floor: -0.5, surface: -0.12 });
export const PARK = Object.freeze({ x0: 8, x1: GRID, y0: 0, y1: 3 });
export const YARD = Object.freeze({ x0: 7, x1: 10, y0: 8, y1: 10 });
export const CRANE = Object.freeze({ x: 7.5, y: 10.9, top: 2.5, reachX: 2.7, tailX: 8.6, t0: 1.85 });
export const LIGHTHOUSE = Object.freeze({ x: 0.125, y: 11.7, t0: 1.15 });
/** 弹起波的源点：港口两条路的交叉口。 */
export const WAVE_ORIGIN = Object.freeze([ROAD_COL + 0.5, ROAD_ROWS[1] + 0.5]);

export function zoneOf(x, y) {
  if (ROAD_ROWS.includes(y) || x === ROAD_COL) return 'road';
  if (x < ROAD_COL && y >= HARBOR_ROW) return 'basin';
  if (x >= PARK.x0 && y < PARK.y1) return 'park';
  if (x >= YARD.x0 && x < YARD.x1 && y >= YARD.y0 && y < YARD.y1) return 'yard';
  if (x === 7 && y >= 10) return 'crane';
  return 'lot';
}

// —— 弹起：零初速的欠阻尼弹簧阶跃响应，过冲一成多 ——
export const RISE = Object.freeze({ k: 9, w: 16 });
export const DROP_IN = Object.freeze({ k: 6.5, w: 8 });
export function springRise(s, sp = RISE) {
  if (s <= 0) return 0;
  const e = Math.exp(-sp.k * s);
  return 1 - e * (Math.cos(sp.w * s) + (sp.k / sp.w) * Math.sin(sp.w * s));
}
/** 小件（树、灯、小车）的弹出：初速不为零，冒头更脆。 */
export function popIn(s) {
  if (s <= 0) return 0;
  return 1 - Math.exp(-8 * s) * Math.cos(13 * s);
}

// —— 地块：逐格扫描，偶尔并成 2×1 或 1×2；高度离“城中心”越近越高 ——
const DOWNTOWN = [9.6, 5.4];
function buildLots() {
  const taken = new Set();
  const free = (x, y) => x < GRID && y < GRID && zoneOf(x, y) === 'lot' && !taken.has(`${x},${y}`);
  const lots = [];
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      if (!free(x, y)) continue;
      let w = 1;
      let d = 1;
      if (hash2d(x, y, 'span') < 0.3 && free(x + 1, y)) w = 2;
      else if (hash2d(x, y, 'deep') < 0.22 && free(x, y + 1)) d = 2;
      for (let j = 0; j < d; j++) for (let i = 0; i < w; i++) taken.add(`${x + i},${y + j}`);
      const cx = x + w / 2;
      const cy = y + d / 2;
      const boost = Math.max(0, 4 - Math.hypot(cx - DOWNTOWN[0], cy - DOWNTOWN[1])) * 1.3 * (0.4 + 0.6 * hash2d(x, y, 'boost'));
      let floors = Math.min(7, 1 + Math.floor(hash2d(x, y, 'floors') * 2.6) + Math.round(boost));
      const garden = hash2d(x, y, 'garden') > 0.93;
      if (garden) floors = 0;
      const nearHarbor = y >= 4 && y < ROAD_ROWS[1] && x < ROAD_COL;
      const gable = !garden && w * d === 1 && floors <= 2 && (nearHarbor || hash2d(x, y, 'gable') > 0.78);
      if (gable) floors = Math.min(floors, nearHarbor ? 1 + (hash2d(x, y, 'ridge') > 0.6 ? 1 : 0) : 2);
      lots.push({
        id: `lot-${x}-${y}`,
        x,
        y,
        w,
        d,
        cx,
        cy,
        floors,
        garden,
        roof: gable ? 'gable' : 'flat',
        ridgeAlongX: w >= d ? hash2d(x, y, 'axis') > 0.4 : false,
        wall: Math.floor(hash2d(x, y, 'wall') * 10),
        roofTone: Math.floor(hash2d(x, y, 'tone') * 3),
        prop: floors >= 3 ? (hash2d(x, y, 'prop') > 0.5 ? 'tank' : 'vent') : null,
        seed: x * 31 + y * 17 + 5,
        dist: Math.hypot(cx - WAVE_ORIGIN[0], cy - WAVE_ORIGIN[1]),
        jitter: hash2d(x, y, 'late') * 0.16,
      });
    }
  }
  // 离城中心最近的那栋拔高成全城最高的一栋，给天际线一个尖
  const heart = lots.filter((l) => !l.garden && l.roof === 'flat')
    .reduce((m, l) => (Math.hypot(l.cx - DOWNTOWN[0], l.cy - DOWNTOWN[1]) < Math.hypot(m.cx - DOWNTOWN[0], m.cy - DOWNTOWN[1]) ? l : m));
  return Object.freeze(lots.map((l) => Object.freeze(l === heart ? { ...l, floors: 8, prop: 'tank' } : l)));
}
export const LOTS = buildLots();
export const RISE_BASE = 0.95;
export const RISE_JITTER = 0.16;
export const riseStart = (lot, stagger) => RISE_BASE + stagger * lot.dist + lot.jitter;
/** 楼体高度：地基先铺、楼身按弹簧竖向长出（只伸缩高度，不挪位置）。 */
export function lotHeight(lot, t, stagger) {
  return lot.floors * FLOOR_H * clamp(springRise(t - riseStart(lot, stagger)), 0, 1.2);
}

// —— 集装箱：两列四排，按拍从下往上一只只落下 ——
export const BOX = Object.freeze({ len: 1.3, wide: 0.42, tall: 0.38 });
export const DROP = Object.freeze({ first: 2.05, beat: 0.08, fall: 0.2, height: 1.6 });
function buildContainers() {
  const cols = [7.1, 8.55];
  const rows = [8.12, 8.6, 9.08, 9.56];
  const stacks = [];
  cols.forEach((x0, ci) => rows.forEach((y0, ri) => {
    stacks.push({ id: `stack-${ci}-${ri}`, x0, y0, levels: 1 + Math.floor(hash2d(ci, ri, 'stack') * 3) });
  }));
  const boxes = [];
  for (let lv = 0; lv < 3; lv++) {
    for (const s of stacks) {
      if (lv < s.levels) boxes.push({ stack: s.id, x0: s.x0, y0: s.y0, level: lv, tone: Math.floor(hash2d(s.x0 * 10, s.y0 * 10 + lv, 'box') * 6) });
    }
  }
  return {
    stacks: Object.freeze(stacks.map((s) => Object.freeze(s))),
    boxes: Object.freeze(boxes.map((b, i) => Object.freeze({ ...b, id: `box-${i}`, land: DROP.first + i * DROP.beat }))),
  };
}
const YARD_PLAN = buildContainers();
export const STACKS = YARD_PLAN.stacks;
export const CONTAINERS = YARD_PLAN.boxes;
/** 落箱：重力下落，落地后一次衰减小跳。返回离静止位的抬高；还没出现时为 null。 */
export function dropLift(s) {
  if (s < -DROP.fall) return null;
  if (s < 0) {
    const u = 1 + s / DROP.fall;
    return DROP.height * (1 - u * u);
  }
  return 0.1 * Math.abs(Math.sin(17 * s)) * Math.exp(-11 * s);
}

// —— 树、路灯 ——
function buildTrees() {
  const trees = [];
  for (let i = 0; i < 16; i++) {
    trees.push({
      x: PARK.x0 + 0.35 + hash1d(i, 'park-x') * (PARK.x1 - PARK.x0 - 0.7),
      y: PARK.y0 + 0.35 + hash1d(i, 'park-y') * (PARK.y1 - PARK.y0 - 0.7),
      r: 0.24 + hash1d(i, 'park-r') * 0.12,
      cone: hash1d(i, 'park-cone') > 0.62,
      t0: 2.25 + hash1d(i, 'park-t') * 0.6,
    });
  }
  for (const lot of LOTS) {
    if (!lot.garden) continue;
    for (let k = 0; k < 3; k++) {
      trees.push({
        x: lot.x + 0.22 + hash1d(lot.seed + k, 'gx') * (lot.w - 0.44),
        y: lot.y + 0.22 + hash1d(lot.seed + k, 'gy') * (lot.d - 0.44),
        r: 0.18 + hash1d(lot.seed + k, 'gr') * 0.07,
        cone: k === 2,
        t0: 2.4 + hash1d(lot.seed + k, 'gt') * 0.4,
      });
    }
  }
  return Object.freeze(trees.map((tr, i) => Object.freeze({ ...tr, id: `tree-${i}` })));
}
export const TREES = buildTrees();

function buildLamps() {
  const lamps = [];
  // 灯杆立在人行道上（路格两侧各 0.14 宽），不进车道、不进楼
  for (let i = 0; i < GRID; i += 2) {
    if (i !== ROAD_COL) {
      lamps.push([i + 0.5, ROAD_ROWS[0] + 0.07]);
      lamps.push([i + 0.5, ROAD_ROWS[1] + 0.07]);
      if (i >= YARD.x1) lamps.push([i + 0.5, ROAD_ROWS[1] + 0.93]);
    }
    lamps.push(i < HARBOR_ROW ? [ROAD_COL + 0.93, i + 0.5] : [ROAD_COL + 0.07, i + 0.5]);
  }
  return Object.freeze(lamps.map(([x, y], i) => Object.freeze({ id: `lamp-${i}`, x, y, h: hash1d(i, 'lamp'), t0: 1.6 + hash1d(i, 'lamp-t') * 0.9 })));
}
export const LAMPS = buildLamps();

// —— 路上的小车：单向车道靠右，绕出地台再回来 ——
export const CART_LANE = 0.22;
const CART_ROWS = [
  ['row', 0, 1, 0.3, 1.2], ['row', 0, -1, 4.1, 1.0], ['row', 1, 1, 7.6, 1.35], ['row', 1, -1, 2.2, 1.1],
  ['row', 1, 1, 12.4, 1.05], ['col', 0, 1, 1.2, 1.25], ['col', 0, -1, 6.3, 0.95], ['col', 0, 1, 9.9, 1.15],
];
export const CARTS = Object.freeze(CART_ROWS.map(([axis, road, dir, off, v], i) => Object.freeze({
  id: `cart-${i}`, axis, road, dir, off, v, tone: i % 6, t0: 2.6 + i * 0.1,
})));
export function cartPose(c, t) {
  const loop = GRID + 2;
  const u = ((((c.off + c.dir * c.v * t) % loop) + loop) % loop) - 1;
  const lane = 0.5 + c.dir * CART_LANE;
  const x = c.axis === 'row' ? u : ROAD_COL + (1 - lane);
  const y = c.axis === 'row' ? ROAD_ROWS[c.road] + lane : u;
  return {
    x,
    y,
    hx: c.axis === 'row' ? c.dir : 0,
    hy: c.axis === 'col' ? c.dir : 0,
    u,
    onSlab: u > 0.25 && u < GRID - 0.25,
    pop: clamp(popIn(t - c.t0), 0, 1.25),
  };
}

// —— 渔船：一条靠岸，一条在港池里绕圈、入夜后驶出港口 ——
export const DEPART = 6.8;
export const SAIL_END = 8.8;
const LOOP = Object.freeze({ cx: 2.9, cy: 10.15, rx: 1.7, ry: 0.92, w: 0.55 });
const LOOP_PHASE = 2 * Math.PI - LOOP.w * DEPART; // 出发那一刻正好在椭圆最右端、船头朝前沿
// 第一段控制柄长度让出港初速等于绕圈速度，之后一路加速
const SAIL = [[LOOP.cx + LOOP.rx, LOOP.cy], [LOOP.cx + LOOP.rx, LOOP.cy + (LOOP.ry * LOOP.w * (SAIL_END - DEPART)) / 3], [4.1, 11.3], [4.1, 12.4]];
const SAIL_SPEED = 3 * Math.hypot(SAIL[3][0] - SAIL[2][0], SAIL[3][1] - SAIL[2][1]) / (SAIL_END - DEPART);
function bezier(u) {
  const a = (1 - u) ** 3, b = 3 * u * (1 - u) ** 2, c = 3 * u * u * (1 - u), d = u ** 3;
  return [0, 1].map((k) => a * SAIL[0][k] + b * SAIL[1][k] + c * SAIL[2][k] + d * SAIL[3][k]);
}
function boatSpot(id, t) {
  if (id === 'berth') return [5.32, 9.55];
  if (t < DEPART) {
    const a = LOOP_PHASE + LOOP.w * t;
    return [LOOP.cx + LOOP.rx * Math.cos(a), LOOP.cy + LOOP.ry * Math.sin(a)];
  }
  if (t < SAIL_END) return bezier((t - DEPART) / (SAIL_END - DEPART));
  return [SAIL[3][0], SAIL[3][1] + SAIL_SPEED * (t - SAIL_END)];
}
export const BOATS = Object.freeze([
  Object.freeze({ id: 'berth', hull: 0, t0: 1.7 }),
  Object.freeze({ id: 'roam', hull: 1, t0: 1.95 }),
]);
export function boatPose(boat, t, level = BASIN.surface) {
  const [x, y] = boatSpot(boat.id, t);
  const [xa, ya] = boatSpot(boat.id, t - 0.03);
  const [xb, yb] = boatSpot(boat.id, t + 0.03);
  const moving = Math.hypot(xb - xa, yb - ya) > 1e-6;
  const heading = moving ? Math.atan2(yb - ya, xb - xa) : Math.PI / 2;
  const beyond = Math.max(0, y - EDGE);
  return {
    x,
    y,
    z: level + 0.015 * Math.sin(2.1 * t + (boat.hull ? 1.3 : 0)) + 0.3 * beyond,
    heading,
    speed: Math.hypot(xb - xa, yb - ya) / 0.06,
    onWater: beyond <= 0,
    pop: clamp(springRise(t - boat.t0), 0, 1.2),
  };
}

// —— 时段：白天 → 黄昏 → 入夜 ——
const SUN_DAY = [0.5, -0.42, 0.76];
const SUN_DUSK = [0.86, -0.2, 0.3];
const MOON = [-0.3, -0.5, 0.8];
const DUSK_TINT = [1.0, 0.8, 0.68];
const norm3 = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};
const mix3 = (a, b, u) => [lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u)];
export const duskAt = (t) => easeInOutSine(clamp((t - 4.5) / 1.6));
export const nightAt = (t) => easeInOutSine(clamp((t - 5.9) / 1.6));
export function lightAt(t, p) {
  const dusk = duskAt(t);
  const night = nightAt(t);
  const nd = p.nightDepth;
  const nightTint = [1 - 1.5 * nd, 1 - 1.3 * nd, 1 - 0.55 * nd];
  return {
    dusk,
    night,
    sun: norm3(mix3(mix3(SUN_DAY, SUN_DUSK, dusk), MOON, night)),
    amb: lerp(0.6, 0.64, night),
    dif: lerp(lerp(0.44, 0.36, dusk), 0.16, night),
    tint: mix3(mix3([1, 1, 1], DUSK_TINT, dusk), nightTint, night),
  };
}
/** 窗灯：每扇窗一个固定门槛，夜色越深亮得越多，亮了就不灭；约两成的窗整夜不亮。 */
export const windowLit = (hs, night) => hs < 0.8 && night > 0.08 + 0.85 * hs;
export const lampLit = (h, night) => night > 0.18 + 0.3 * h;

// —— 相机：正交，固定仰角；开场从下方托入，之后慢慢绕转、略推近 ——
export const YAW_START_DEG = 45;
export function cameraAt(t, p) {
  return {
    kind: 'ortho',
    yawDeg: YAW_START_DEG + p.orbitDeg * easeInOutSine(clamp((t - 3) / 7)),
    tiltDeg: p.tiltDeg,
    scale: lerp(62, 67, easeInOutSine(clamp((t - 2) / 8))),
    cx: 0.5,
    cy: 0.5,
    drop: 0.95 * (1 - springRise(t, DROP_IN)),
  };
}

export const roadReveal = (t) => easeOutCubic(clamp((t - 0.3) / 1.0));
export const waterLevel = (t) => lerp(BASIN.floor, BASIN.surface, easeOutCubic(clamp((t - 0.55) / 0.8)));
export const fallFlow = (t) => smoothstep(1.2, 1.6, t);
export const lighthouseOn = (night) => clamp((night - 0.12) / 0.15);
export const BEAM_RATE = 1.7;
export const CAPTION_T = 7.9;
export const captionIn = (t) => easeOutCubic(clamp((t - CAPTION_T) / 0.7));

/** 纯函数：30 fps 下每帧的相机、时段、道路与水位、灯塔、片名和建成进度。 */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, DURATION_SEC);
  const light = lightAt(t, p);
  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/cabinet-angle-blocks', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      cam: cameraAt(t, p),
      light,
      roads: roadReveal(t),
      water: { level: waterLevel(t), flow: fallFlow(t) },
      beam: { angle: BEAM_RATE * t, on: lighthouseOn(light.night) },
      caption: captionIn(t),
      risen: LOTS.filter((l) => l.floors > 0 && t >= riseStart(l, p.riseStagger)).length,
      landed: CONTAINERS.filter((b) => t >= b.land).length,
    },
  };
}
