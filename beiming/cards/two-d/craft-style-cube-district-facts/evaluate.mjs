// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 iso-infographic 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/iso-infographic/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams, stageOf } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutSine, easeOutCubic, lerp, smootherstep, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

// 世界单位：x 朝画面右下、z 朝左下、y 朝上；底板是 120×120 的正方形，海在 x < COAST_X 一侧。
export const BOARD_HALF = 60;
export const COAST_X = -6;
export const SEA_Y = -0.9;
export const BOARD_BASE = -9;
export const DECK_Y = 0.25;

// 概念数据（片中标「概念样片」）：三座码头的泊位数就是这一早回港的船数。
export const HARBOR = Object.freeze([
  Object.freeze({ z: -26, berths: 14 }),
  Object.freeze({ z: 0, berths: 12 }),
  Object.freeze({ z: 26, berths: 10 }),
]);
export const FLEET_TOTAL = HARBOR.reduce((n, h) => n + h.berths, 0);
export const LATE_PIER = 2;

export const BERTH_X0 = -8.6;
export const BERTH_STEP = 2.6;
export const BERTH_SIDE = 2.0;
export const CUBE = 2.0;
export const CUBE_PITCH = 2.14;
export const TOWER_X = -2.4;
export const ISLET = Object.freeze({ x: -26, z: 50, r: 3.6 });
export const LAMP_TOP = 8.6;
export const SEA_KM = 38;
export const LIGHT_KM = 22;
export const FISHING_GROUND = Object.freeze([-56, 20]);

const CRUISE = 7.5; // 单位/秒
const BRAKE = 0.6; // 靠泊前减速的秒数
export const UNLOAD = 0.3; // 靠泊到方块落定
const DROP = 6;
export const LATE_SAIL = 4.6;
export const LATE_DOCK = 8.0;
export const BEAT = 0.5; // 120 BPM
const SNAP_AT = 8.25;
const SNAP_LEN = 0.8;

/** 靠泊时刻：四拍四分、八条八分，然后三批每帧一条。 */
export function fleetSchedule() {
  const out = [];
  for (let i = 0; i < 4; i++) out.push(1.25 + i * BEAT);
  for (let i = 0; i < 8; i++) out.push(3.0 + (i * BEAT) / 2);
  for (const [t0, n] of [[5.0, 8], [5.5, 8], [6.0, 7]]) {
    for (let i = 0; i < n; i++) out.push(t0 + i / NATIVE_FPS);
  }
  return out;
}

/** 前四条都进开场画面里的那座码头，其余按各码头剩余比例穿插。 */
function pierOrder(n) {
  const left = HARBOR.map((h, i) => h.berths - (i === LATE_PIER ? 1 : 0));
  const out = [];
  for (let i = 0; i < 4; i++) {
    out.push(LATE_PIER);
    left[LATE_PIER]--;
  }
  const size = left.slice();
  while (out.length < n) {
    let pick = -1;
    let best = -1;
    for (let p = 0; p < left.length; p++) {
      if (left[p] <= 0) continue;
      const share = left[p] / size[p];
      if (share > best + 1e-9) {
        best = share;
        pick = p;
      }
    }
    out.push(pick);
    left[pick]--;
  }
  return out;
}

/** 泊位：同一座码头按靠泊顺序先占内侧，两侧交替。 */
export function berthAt(pier, slot) {
  const row = Math.floor(slot / 2);
  const side = slot % 2 === 0 ? -1 : 1;
  return { x: BERTH_X0 - BERTH_STEP * row, z: HARBOR[pier].z + side * BERTH_SIDE, row, side };
}

export function pierTipX(pier) {
  return BERTH_X0 - BERTH_STEP * (Math.ceil(HARBOR[pier].berths / 2) - 1) - 1.8;
}

function toward(a, b, d) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [a[0] + ((b[0] - a[0]) * d) / len, a[1] + ((b[1] - a[1]) * d) / len];
}

/** 折线按半径倒圆角后的航线，带累计弧长。 */
export function buildRoute(ctrl, radius) {
  const pts = [ctrl[0]];
  for (let i = 1; i < ctrl.length - 1; i++) {
    const a = ctrl[i - 1];
    const b = ctrl[i];
    const c = ctrl[i + 1];
    const r = Math.min(radius, 0.45 * Math.hypot(b[0] - a[0], b[1] - a[1]), 0.45 * Math.hypot(c[0] - b[0], c[1] - b[1]));
    const p0 = toward(b, a, r);
    const p1 = toward(b, c, r);
    for (let k = 0; k <= 8; k++) {
      const u = k / 8;
      const w0 = (1 - u) * (1 - u);
      const w1 = 2 * u * (1 - u);
      const w2 = u * u;
      pts.push([w0 * p0[0] + w1 * b[0] + w2 * p1[0], w0 * p0[1] + w1 * b[1] + w2 * p1[1]]);
    }
  }
  pts.push(ctrl[ctrl.length - 1]);
  const acc = [0];
  for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return Object.freeze({ pts, acc, length: acc[acc.length - 1] });
}

export function routePoint(route, s) {
  const d = clamp(s, 0, route.length);
  const { acc, pts } = route;
  let lo = 0;
  let hi = acc.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (acc[mid] <= d) lo = mid;
    else hi = mid;
  }
  const seg = acc[hi] - acc[lo];
  const u = seg > 1e-9 ? (d - acc[lo]) / seg : 0;
  return [lerp(pts[lo][0], pts[hi][0], u), lerp(pts[lo][1], pts[hi][1], u)];
}

const fleetRoute = (b) => buildRoute([[-59, b.z - 28], [-34, b.z], [b.x, b.z]], 6);
const lateRoute = (b) => buildRoute([FISHING_GROUND, [-46, b.z], [b.x, b.z]], 6);

let planMemo = null;

/** 全片的船、泊位、航线和方块；与参数无关，只算一次。 */
export function harborPlan() {
  if (planMemo) return planMemo;
  const docks = fleetSchedule();
  const piers = pierOrder(docks.length);
  const used = HARBOR.map(() => 0);
  const boats = [];
  const add = (dock, pier, late) => {
    const slot = used[pier]++;
    const berth = berthAt(pier, slot);
    boats.push(Object.freeze({
      id: boats.length,
      pier,
      slot,
      dock,
      late,
      berth,
      route: late ? lateRoute(berth) : fleetRoute(berth),
      phase: hash1d(boats.length, 4409) * Math.PI * 2,
    }));
  };
  docks.forEach((dock, i) => add(dock, piers[i], false));
  add(LATE_DOCK, LATE_PIER, true);
  const cubes = boats.map((b) => {
    const layer = Math.floor(b.slot / 4);
    const q = b.slot % 4;
    const ix = q % 2;
    const iz = Math.floor(q / 2);
    return Object.freeze({
      boat: b.id,
      pier: b.pier,
      x: TOWER_X + (ix - 0.5) * CUBE_PITCH,
      z: HARBOR[b.pier].z + (iz - 0.5) * CUBE_PITCH,
      base: layer * CUBE_PITCH,
      land: b.dock + UNLOAD,
    });
  });
  planMemo = Object.freeze({ boats: Object.freeze(boats), cubes: Object.freeze(cubes), late: boats[boats.length - 1] });
  return planMemo;
}

/** 剩余航程：匀速巡航，最后 BRAKE 秒线性减速到零。 */
function distanceToGo(tau) {
  if (tau <= 0) return 0;
  return tau >= BRAKE ? CRUISE * (tau - BRAKE / 2) : (CRUISE * tau * tau) / (2 * BRAKE);
}

export function boatArc(boat, t) {
  if (boat.late) {
    const u = clamp((t - LATE_SAIL) / (LATE_DOCK - LATE_SAIL), 0, 1);
    return easeInOutSine(u) * boat.route.length;
  }
  return Math.max(0, boat.route.length - distanceToGo(boat.dock - t));
}

/** 一条船在时刻 t 的位置、朝向和起伏；靠泊后 x、z、朝向不再变。 */
export function boatPose(boat, t) {
  const arc = boatArc(boat, t);
  const [x, z] = routePoint(boat.route, arc);
  const a = routePoint(boat.route, arc - 0.8);
  const b = routePoint(boat.route, arc + 0.8);
  const speed = arc - boatArc(boat, t - 1 / NATIVE_FPS);
  return {
    x,
    z,
    y: SEA_Y + 0.05 * Math.sin(t * 2.4 + boat.phase),
    yaw: Math.atan2(b[1] - a[1], b[0] - a[0]),
    speed,
    progress: arc / boat.route.length,
    docked: t >= boat.dock,
  };
}

/** 方块：随船靠泊开始自由下落，落定后压扁回弹两下，0.7 秒后静止。 */
export function cubePose(cube, t) {
  const start = cube.land - UNLOAD;
  if (t < start) return null;
  if (t < cube.land) {
    const u = (t - start) / UNLOAD;
    return { x: cube.x, z: cube.z, y: cube.base + DROP * (1 - u * u), h: CUBE, w: CUBE, landed: false };
  }
  const w = t - cube.land;
  const squash = w < 0.7 ? 0.16 * Math.exp(-7 * w) * Math.cos(20 * w) : 0;
  return { x: cube.x, z: cube.z, y: cube.base, h: CUBE * (1 - squash), w: CUBE * (1 + 0.4 * squash), landed: true };
}

export function towerCounts(plan, t) {
  const n = HARBOR.map(() => 0);
  for (const c of plan.cubes) if (c.land <= t) n[c.pier]++;
  return n;
}

export function dockedCount(plan, t) {
  let n = 0;
  for (const b of plan.boats) if (b.dock <= t) n++;
  return n;
}

export const towerTop = (count) => Math.ceil(count / 4) * CUBE_PITCH;

// 机位：世界中心 + 每单位像素数 k；k 在对数域插值，投影本身从不改变。
const SHOTS = Object.freeze([
  { t: 0.0, x: -20, z: 32, k: 24 },
  { t: 2.6, x: -18, z: 29, k: 21 },
  { t: 4.4, x: -24, z: 12, k: 9.0 },
  { t: 6.1, x: -25.5, z: 13, k: 8.6 },
]);
export const WIDE = Object.freeze({ x: 8.3, z: 0.24, k: 6.3 });

function shotAt(t) {
  if (t <= SHOTS[0].t) return { ...SHOTS[0] };
  for (let i = 0; i < SHOTS.length - 1; i++) {
    const a = SHOTS[i];
    const b = SHOTS[i + 1];
    if (t <= b.t) {
      const u = smootherstep(a.t, b.t, t);
      return { x: lerp(a.x, b.x, u), z: lerp(a.z, b.z, u), k: Math.exp(lerp(Math.log(a.k), Math.log(b.k), u)) };
    }
  }
  return { ...SHOTS[SHOTS.length - 1] };
}

function followShot(plan, t) {
  const base = shotAt(t);
  const w = smoothstep(6.1, 6.9, t);
  if (w <= 0) return base;
  const s = boatPose(plan.late, t);
  const kFollow = lerp(14.5, 17.5, smoothstep(6.6, 8.2, t));
  return {
    x: lerp(base.x, s.x, w),
    z: lerp(base.z, s.z, w),
    k: Math.exp(lerp(Math.log(base.k), Math.log(kFollow), w)),
  };
}

export function cameraAt(t) {
  const plan = harborPlan();
  if (t <= SNAP_AT) return { ...followShot(plan, t), y: 0 };
  const from = followShot(plan, SNAP_AT);
  const u = easeOutCubic(clamp((t - SNAP_AT) / SNAP_LEN, 0, 1));
  const kWide = WIDE.k * (1 - 0.02 * smoothstep(SNAP_AT + SNAP_LEN, DURATION_SEC, t));
  return {
    x: lerp(from.x, WIDE.x, u),
    y: 0,
    z: lerp(from.z, WIDE.z, u),
    k: Math.exp(lerp(Math.log(from.k), Math.log(kWide), u)),
  };
}

/** 聚焦段：除最后那条船外全图褪向暖灰，靠岸后颜色回来。 */
export function desatAt(t, depth) {
  return depth * smoothstep(6.1, 6.6, t) * (1 - smoothstep(8.05, 8.45, t));
}

const ramp = (t, a, len) => clamp((t - a) / len, 0, 1);

/** 纯函数：24 fps 下每帧的机位、计数、褪色和标签显现进度。 */
export function evaluate(_ctx, params = {}, f = 0, _dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const t = clamp(frame / NATIVE_FPS, 0, DURATION_SEC);
  const stage = stageOf(t, DURATION_SEC);
  const plan = harborPlan();
  const late = boatPose(plan.late, t);
  const docked = dockedCount(plan, t);

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/cube-district-facts', fps: NATIVE_FPS }),
      frame,
      t,
      u: stage.u,
      act: stage.act,
      actName: stage.name,
      params: p,
      cam: cameraAt(t),
      desat: desatAt(t, p.focusDepth),
      docked,
      atSea: FLEET_TOTAL - docked,
      towers: towerCounts(plan, t),
      late: {
        x: late.x,
        z: late.z,
        yaw: late.yaw,
        progress: late.progress,
        kmLeft: SEA_KM * (1 - late.progress),
      },
      reveal: {
        lanes: smoothstep(0, 0.9, t),
        lightPin: ramp(t, 0.25, 0.8),
        towerPins: [ramp(t, 3.3, 0.7), ramp(t, 3.5, 0.7), ramp(t, 1.6, 0.6)],
        counter: smoothstep(2.9, 3.4, t) * (1 - smoothstep(8.45, 8.85, t)),
        route: ramp(t, 4.0, 0.7),
        seaPin: ramp(t, 4.0, 0.8),
        ring: smoothstep(4.2, 4.6, t) * (1 - smoothstep(8.1, 8.4, t)),
        legend: ramp(t, 8.6, 0.5),
      },
    },
  };
}
