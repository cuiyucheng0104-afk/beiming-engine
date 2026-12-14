// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 desktop-flythrough 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/desktop-flythrough/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 浮窗穿行 · 求值侧：书桌上的悬浮纸窗、按十六分拍跳站的体素小鲲、一镜到底的相机。
// 长度单位是厘米，y 朝上；相机方位角 0 时站在 +z 一侧朝 −z 看，窗面印刷在这一侧正读（印刷图的上方朝 −z）。
// 纯同构模块：不读时钟、不用全局随机数。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInCubic, easeOutBack, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
export const BPM = 120;
/** 一个十六分音符的秒数：所有起跳、落地、弹出都落在这张格子上。 */
export const TICK = 60 / BPM / 4;
export const DOT_PITCH = 0.9;
/** 纸垫：长宽都是两个点距的整数倍，印刷点阵和航线点能对齐。 */
export const MAT = Object.freeze({ w: 84.6, d: 54, top: 0.15, r: 2.2 });
/** 浮窗离开纸垫的高度与窗片厚度。 */
export const HOVER = 0.5;
export const SLAB = 0.3;
export const PANE_TOP = MAT.top + HOVER + SLAB;
/** 体素格边长：16 格宽的小鲲约 3 厘米，是手机窗宽的三分之一。 */
export const CELL = 0.185;
/** 影子在桌面上伸向右前方；太阳在反方向的左后上方。 */
export const SHADOW_HEADING = Object.freeze([0.479, 0.878]);

const pane = (id, x, z, yaw, w, d, r, look, step) => Object.freeze({ id, x, z, yaw, w, d, r, look, step });

export const PANES = Object.freeze([
  pane('nav', -26, 3, 0.14, 9, 17.5, 1.3, 'phone', 1),
  pane('range', 0, -13.5, -0.05, 14, 10.5, 0.8, 'sheet', 2),
  pane('alarm', 25, 2, -0.15, 9, 17.5, 1.3, 'phone', 3),
]);
export const TITLE_PANE = pane('title', 0, 11.5, 0.03, 24, 11, 0.8, 'title', 0);

export function paneToWorld(p, u, v) {
  const c = Math.cos(p.yaw);
  const s = Math.sin(p.yaw);
  return [p.x + u * c + v * s, p.z - u * s + v * c];
}

export function worldToPane(p, x, z) {
  const c = Math.cos(p.yaw);
  const s = Math.sin(p.yaw);
  const dx = x - p.x;
  const dz = z - p.z;
  return [dx * c - dz * s, dx * s + dz * c];
}

const spotOn = (p, u, v) => {
  const [x, z] = paneToWorld(p, u, v);
  return Object.freeze([x, PANE_TOP, z]);
};

/** 小鲲在三扇窗上站的位置：都在要读的字前方留白处，挡不住字。 */
export const SPOTS = Object.freeze({
  nav: spotOn(PANES[0], 0.4, 1.6),
  range: spotOn(PANES[1], -3.3, 4.15),
  alarm: spotOn(PANES[2], 1.4, 4.25),
});
export const BELL_SPOT = spotOn(PANES[2], -2.0, 4.0);

// 柱条印在航距窗右半边，按印刷坐标（厘米，原点在窗的左上角）。
export const BAR_SLOTS = Object.freeze([0, 1, 2, 3, 4].map((i) => Object.freeze({ x: 8.6 + i * 1.0, w: 0.7, base: 8.6 })));
export const BAR_LEN = Object.freeze([1.6, 2.6, 2.1, 3.4, 4.2]);

// ---------- 航线：两段二次曲线，点阵只铺在纸垫上，窗片底下不铺 ----------
const quad = (a, c, b, s) => [
  (1 - s) * (1 - s) * a[0] + 2 * s * (1 - s) * c[0] + s * s * b[0],
  (1 - s) * (1 - s) * a[1] + 2 * s * (1 - s) * c[1] + s * s * b[1],
];
const ROUTE_LEGS = Object.freeze([
  { a: [SPOTS.nav[0], SPOTS.nav[2]], c: [-19, -15], b: [SPOTS.range[0], SPOTS.range[2]] },
  { a: [SPOTS.range[0], SPOTS.range[2]], c: [10, 4], b: [SPOTS.alarm[0], SPOTS.alarm[2]] },
]);

function sampleLeg(leg, n = 400) {
  const pts = [];
  let acc = 0;
  let prev = quad(leg.a, leg.c, leg.b, 0);
  for (let i = 0; i <= n; i++) {
    const p = quad(leg.a, leg.c, leg.b, i / n);
    acc += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
    pts.push({ x: p[0], z: p[1], len: acc });
    prev = p;
  }
  return pts;
}

function pointAtLength(samples, L) {
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].len >= L) {
      const a = samples[i - 1];
      const b = samples[i];
      const k = (L - a.len) / Math.max(1e-9, b.len - a.len);
      return [lerp(a.x, b.x, k), lerp(a.z, b.z, k)];
    }
  }
  const last = samples[samples.length - 1];
  return [last.x, last.z];
}

export function underAnyPane(x, z, margin = 0) {
  return PANES.some((p) => {
    const [u, v] = worldToPane(p, x, z);
    return Math.abs(u) < p.w / 2 + margin && Math.abs(v) < p.d / 2 + margin;
  });
}

const LEG_SAMPLES = ROUTE_LEGS.map((leg) => sampleLeg(leg));

/** 航线点：每段按 1.05 厘米弧长取点；leg 是第几段，k 是在本段的位置，s 是在全程的位置。 */
export const ROUTE_DOTS = Object.freeze((() => {
  const total = LEG_SAMPLES.reduce((a, s) => a + s[s.length - 1].len, 0);
  const out = [];
  let before = 0;
  LEG_SAMPLES.forEach((smp, leg) => {
    const L = smp[smp.length - 1].len;
    for (let d = 0.5; d < L; d += 1.05) {
      const [x, z] = pointAtLength(smp, d);
      if (underAnyPane(x, z, 0.35)) continue;
      out.push(Object.freeze({ x, z, leg, k: d / L, s: (before + d) / total }));
    }
    before += L;
  });
  return out;
})());

// 第二段的四跳落点按弧长四等分，落在纸垫上。
const BC_STOPS = [0.25, 0.5, 0.75].map((f) => {
  const smp = LEG_SAMPLES[1];
  const [x, z] = pointAtLength(smp, smp[smp.length - 1].len * f);
  return Object.freeze([x, MAT.top, z]);
});

/** 跳站表：起跳和落地时刻都在十六分拍格上。 */
export const HOPS = Object.freeze([
  { t0: 2.0, t1: 2.75, from: SPOTS.nav, to: SPOTS.range, h: 9, on: 'range' },
  { t0: 5.0, t1: 5.25, from: SPOTS.range, to: BC_STOPS[0], h: 3.0, on: null },
  { t0: 5.375, t1: 5.625, from: BC_STOPS[0], to: BC_STOPS[1], h: 3.0, on: null },
  { t0: 5.75, t1: 6.0, from: BC_STOPS[1], to: BC_STOPS[2], h: 3.0, on: null },
  { t0: 6.125, t1: 6.5, from: BC_STOPS[2], to: SPOTS.alarm, h: 3.6, on: 'alarm' },
].map(Object.freeze));

/** 贴纸立起：铰链起立、格子挤出、小跳一下落地。 */
export const POP = Object.freeze({ t0: 0.5, hingeEnd: 0.75, extrudeEnd: 0.6875, jump0: 0.625, land: 0.875 });
export const CURTAIN = Object.freeze({ nav: 7.75, range: 7.875, alarm: 8.0, kun: 8.125, kunLand: 8.375 });
export const TITLE_DROP = Object.freeze({ t0: 8.0, land: 8.5, from: 26 });
export const BANNER_AT = 6.625;
export const COUNT_RUN = Object.freeze([3.0, 4.0]);
export const BAR_RISE = 3.125;
export const BLINKS = Object.freeze([1.25, 3.625, 7.125, 9.25]);
/** 等待时的节拍小弹跳（拍点，0.5 秒一拍）。 */
export const IDLE_BEATS = Object.freeze([1.0, 1.5, 3.0, 3.5, 4.0, 4.5, 7.0, 7.5, 9.0, 9.5]);
export const LANDINGS = Object.freeze([POP.land, ...HOPS.map((h) => h.t1), CURTAIN.kunLand]);
export const TAKEOFFS = Object.freeze(HOPS.map((h) => h.t0));
/** 所有要卡拍的动作时刻，自测逐个核对是否在十六分拍格上。 */
export const BEAT_EVENTS = Object.freeze([
  POP.t0, POP.jump0, POP.land, ...TAKEOFFS, ...LANDINGS, ...IDLE_BEATS, ...BLINKS,
  CURTAIN.nav, CURTAIN.range, CURTAIN.alarm, CURTAIN.kun, TITLE_DROP.t0, TITLE_DROP.land, BANNER_AT,
  COUNT_RUN[0], COUNT_RUN[1], BAR_RISE,
]);

const PILLS = Object.freeze([
  { pane: 'nav', digit: '1', word: '导航', t0: 0.625, t1: 1.75 },
  { pane: 'range', digit: '2', word: '航距', t0: 2.875, t1: 4.625 },
  { pane: 'alarm', digit: '3', word: '提醒', t0: 6.625, t1: 7.375 },
]);

/** 小鲲：16 × 10 像素画；o 珊瑚身、O 深珊瑚背鳍尾、c 奶油肚、k 纯黑眼、w 眼里的白点。 */
export const KUN_SPRITE = Object.freeze([
  '.......OOO......',
  '.....OOoooOO....',
  'O...Oooooooooo..',
  'OO.Oooooooowko..',
  'OOOoooooooooko..',
  'OOOooooooooooooo',
  'OOOccccccccccco.',
  'OO.Occcccccccoo.',
  'O...OcccccccoO..',
  '......OO..OO....',
]);
/** 小铃：8 × 8；Y 深芥黄、y 芥黄、d 铃舌。 */
export const BELL_SPRITE = Object.freeze([
  '...YY...',
  '..YyyY..',
  '.YyyyyY.',
  '.YyyyyY.',
  '.YyyyyY.',
  'YyyyyyyY',
  'YYYYYYYY',
  '...dd...',
]);

// ---------- 小鲲 ----------
function hopPhase(t) {
  let base = SPOTS.nav;
  let on = 'nav';
  for (const h of HOPS) {
    if (t < h.t0) return { pos: base, on, air: false, next: h };
    if (t < h.t1) {
      const u = (t - h.t0) / (h.t1 - h.t0);
      const pos = [
        lerp(h.from[0], h.to[0], u),
        lerp(h.from[1], h.to[1], u) + h.h * 4 * u * (1 - u),
        lerp(h.from[2], h.to[2], u),
      ];
      return { pos, on: null, air: true, u, hop: h };
    }
    base = h.to;
    on = h.on;
  }
  return { pos: base, on, air: false, next: null };
}

const legYaw = (a, b) => Math.atan2(-(b[2] - a[2]), b[0] - a[0]);
const YAW_KEYS = Object.freeze([
  [0, -0.42], [1.75, -0.42], [2.0, legYaw(SPOTS.nav, SPOTS.range)], [2.75, legYaw(SPOTS.nav, SPOTS.range)],
  [3.0, 0], [4.75, 0], [5.0, legYaw(SPOTS.range, SPOTS.alarm)], [6.5, legYaw(SPOTS.range, SPOTS.alarm)], [6.75, -0.17],
]);

function yawAt(t) {
  if (t <= YAW_KEYS[0][0]) return YAW_KEYS[0][1];
  for (let i = 1; i < YAW_KEYS.length; i++) {
    const [ta, ya] = YAW_KEYS[i - 1];
    const [tb, yb] = YAW_KEYS[i];
    if (t < tb) return lerp(ya, yb, smoothstep(ta, tb, t));
  }
  return YAW_KEYS[YAW_KEYS.length - 1][1];
}

/** 落地挤压：前 0.08 秒压满，0.22 秒里带一点回弹地恢复。 */
export function landingSquash(dt, S) {
  if (dt < 0 || dt >= 0.3) return 1;
  if (dt < 0.08) return 1 - S;
  const k = clamp((dt - 0.08) / 0.22, 0, 1);
  return 1 - S * (1 - easeOutBack(k, 2.2));
}

function paneLift(id, t) {
  let y = 0;
  const jolt = { range: HOPS[0].t1, alarm: HOPS[HOPS.length - 1].t1 }[id];
  if (jolt !== undefined && t >= jolt && t < jolt + 0.5) {
    const dt = t - jolt;
    y -= 0.14 * Math.exp(-dt * 10) * Math.cos(dt * 30);
  }
  const hop = CURTAIN[id];
  if (hop !== undefined && t >= hop && t < hop + 0.25) y += 0.7 * Math.sin((Math.PI * (t - hop)) / 0.25);
  return y;
}

function kunAt(t, S) {
  const ph = hopPhase(t);
  const pos = [...ph.pos];
  let sq = 1;
  if (ph.air) {
    sq = 1 + 0.47 * S * Math.sin(Math.PI * ph.u);
  } else {
    if (ph.next && t >= ph.next.t0 - TICK) sq *= 1 - 0.4 * S * Math.sin((Math.PI * (t - (ph.next.t0 - TICK))) / TICK);
    for (const l of LANDINGS) sq *= landingSquash(t - l, S);
    for (const b of IDLE_BEATS) {
      const dt = t - b;
      if (dt >= 0 && dt < 0.25) {
        pos[1] += 0.35 * Math.sin((Math.PI * dt) / 0.25);
        sq *= 1 + 0.2 * S * Math.sin((Math.PI * dt) / 0.25);
      } else if (dt >= 0.25 && dt < 0.35) {
        sq *= 1 - 0.35 * S * Math.sin((Math.PI * (dt - 0.25)) / 0.1);
      }
    }
    if (ph.on) pos[1] += paneLift(ph.on, t);
  }
  // 贴纸立起与小跳
  let hinge = 1;
  let e = 1;
  if (t < POP.t0) {
    hinge = 0;
    e = 0;
  } else if (t < POP.land) {
    hinge = easeOutBack(clamp((t - POP.t0) / (POP.hingeEnd - POP.t0), 0, 1), 2.0);
    e = smoothstep(POP.t0, POP.extrudeEnd, t);
    if (t >= POP.jump0) pos[1] += 0.9 * Math.sin((Math.PI * (t - POP.jump0)) / (POP.land - POP.jump0));
  }
  // 谢幕：跟着窗片一起蹦一下
  if (t >= CURTAIN.kun && t < CURTAIN.kunLand) {
    const u = (t - CURTAIN.kun) / (CURTAIN.kunLand - CURTAIN.kun);
    pos[1] += 1.6 * 4 * u * (1 - u);
    sq = 1 + 0.47 * S * Math.sin(Math.PI * u);
  }
  const blink = BLINKS.some((b) => t >= b && t < b + 0.1);
  return { pos, yaw: yawAt(t), hinge, e, sq, blink, air: ph.air, on: ph.on };
}

// ---------- 相机：活目标 + Hermite，横甩按方位角速度侧倾 ----------
/** 相机跟的是小鲲的「行进轨迹」：大跳的弧线只跟一半，原地小弹跳和立起小跳不跟，免得镜头跟着颠。 */
function kunTrack(t) {
  const ph = hopPhase(t);
  if (!ph.air) return ph.pos;
  const h = ph.hop;
  return [ph.pos[0], lerp(h.from[1], h.to[1], ph.u) + 0.5 * h.h * 4 * ph.u * (1 - ph.u), ph.pos[2]];
}

function targetOf(name, t, kunPos) {
  if (name === 'kun') return [kunPos[0], kunPos[1] + 1.0, kunPos[2]];
  if (name === 'range') {
    const [x, z] = paneToWorld(PANES[1], -0.5, 0.8);
    return [x, PANE_TOP + 0.5, z];
  }
  if (name === 'alarm') {
    const [x, z] = paneToWorld(PANES[2], 0, -1.2);
    return [x, PANE_TOP + 0.6, z];
  }
  return [0, 1.0, -2.5];
}

// [时刻, 目标, 距离, 方位角°, 俯角°, 竖直视角°, 停稳]
export const CAM_KEYS = Object.freeze([
  [0.0, 'kun', 23, -32, 23, 36, 0],
  [1.875, 'kun', 19.5, -16, 27, 36, 1],
  [2.5, 'kun', 27, -6, 40, 38, 0],
  [3.125, 'range', 28, 0, 56, 38, 0],
  [4.75, 'range', 26.5, 4, 61, 38, 1],
  [5.3, 'kun', 19, -46, 22, 40, 0],
  [6.2, 'kun', 18.5, -38, 24, 40, 0],
  [6.8, 'alarm', 24, -12, 42, 38, 1],
  [7.375, 'alarm', 25, -8, 46, 38, 1],
  [8.75, 'desk', 70, -2, 50, 38, 0],
  [10.0, 'desk', 73, 3, 52, 38, 1],
].map(Object.freeze));

function hermite(p0, p1, m0, m1, dt, u) {
  const u2 = u * u;
  const u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * dt * m0 + (-2 * u3 + 3 * u2) * p1 + (u3 - u2) * dt * m1;
}

function keyTangent(vals, i) {
  const K = CAM_KEYS;
  if (K[i][6]) return 0;
  const a = Math.max(0, i - 1);
  const b = Math.min(K.length - 1, i + 1);
  return (vals[b] - vals[a]) / Math.max(1e-6, K[b][0] - K[a][0]);
}

function rigAt(t, kunPos) {
  const K = CAM_KEYS;
  let i = 0;
  while (i < K.length - 2 && t >= K[i + 1][0]) i++;
  const ta = K[i][0];
  const tb = K[i + 1][0];
  const dt = tb - ta;
  const u = clamp((t - ta) / dt, 0, 1);
  const tgts = K.map((k) => targetOf(k[1], t, kunPos));
  const channel = (vals) => hermite(vals[i], vals[i + 1], keyTangent(vals, i), keyTangent(vals, i + 1), dt, u);
  const target = [0, 1, 2].map((c) => channel(tgts.map((p) => p[c])));
  // 远距横甩：中途把目标抬高，让中间的窗留在画面里
  const span = Math.hypot(tgts[i + 1][0] - tgts[i][0], tgts[i + 1][2] - tgts[i][2]);
  if (dt < 0.9 && span > 8) target[1] += 0.22 * span * 4 * u * (1 - u);
  return {
    target,
    dist: channel(K.map((k) => k[2])),
    az: channel(K.map((k) => k[3])) + 0.6 * Math.sin(t * 0.9),
    el: channel(K.map((k) => k[4])) + 0.4 * Math.sin(t * 0.7 + 1.3),
    fov: channel(K.map((k) => k[5])),
  };
}

const DEG = Math.PI / 180;

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function unit(a) {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** 相机：眼点、朝向、侧倾。sec 是秒，不取整到帧，方便算速度。 */
export function cameraAt(sec, p) {
  const t = clamp(sec, 0, DURATION_SEC);
  const rig = rigAt(t, kunTrack(t));
  const h = 1 / 60;
  const ta = Math.max(0, t - h);
  const tb = Math.min(DURATION_SEC, t + h);
  const azRate = (rigAt(tb, kunTrack(tb)).az - rigAt(ta, kunTrack(ta)).az) / Math.max(1e-6, tb - ta);
  const bank = -p.bankDeg * clamp(azRate / 90, -1, 1) * DEG;
  const el = rig.el * DEG;
  const az = rig.az * DEG;
  const eye = [
    rig.target[0] + rig.dist * Math.cos(el) * Math.sin(az),
    rig.target[1] + rig.dist * Math.sin(el),
    rig.target[2] + rig.dist * Math.cos(el) * Math.cos(az),
  ];
  return { eye, target: rig.target, fov: rig.fov, dist: rig.dist, focus: rig.dist, bank, azDeg: rig.az, elDeg: rig.el };
}

/** 视图：正交基与透视投影（像素坐标），渲染与自测共用。 */
export function makeView(cam, W, H) {
  const F = unit([cam.target[0] - cam.eye[0], cam.target[1] - cam.eye[1], cam.target[2] - cam.eye[2]]);
  const r0 = unit(cross(F, [0, 1, 0]));
  const u0 = cross(r0, F);
  const cb = Math.cos(cam.bank);
  const sb = Math.sin(cam.bank);
  const R = [r0[0] * cb + u0[0] * sb, r0[1] * cb + u0[1] * sb, r0[2] * cb + u0[2] * sb];
  const U = [u0[0] * cb - r0[0] * sb, u0[1] * cb - r0[1] * sb, u0[2] * cb - r0[2] * sb];
  const focal = (H / 2) / Math.tan((cam.fov * DEG) / 2);
  const eye = cam.eye;
  const project = (p) => {
    const vx = p[0] - eye[0];
    const vy = p[1] - eye[1];
    const vz = p[2] - eye[2];
    const z = vx * F[0] + vy * F[1] + vz * F[2];
    if (z < 0.5) return null;
    return {
      x: W / 2 + ((vx * R[0] + vy * R[1] + vz * R[2]) / z) * focal,
      y: H / 2 - ((vx * U[0] + vy * U[1] + vz * U[2]) / z) * focal,
      depth: z,
    };
  };
  return { eye, F, R, U, focal, W, H, project };
}

/** 横甩拖影：画面中心落在纸垫上的那一点在半帧前后的屏幕位移（720 线像素），乘快门。 */
function smearAt(t, p) {
  const h = 0.5 / NATIVE_FPS;
  const c0 = cameraAt(t, p);
  const v0 = makeView(c0, 1280, 720);
  const k = (MAT.top - c0.eye[1]) / Math.min(-1e-3, v0.F[1]);
  const g = [c0.eye[0] + v0.F[0] * k, MAT.top, c0.eye[2] + v0.F[2] * k];
  const a = makeView(cameraAt(Math.max(0, t - h), p), 1280, 720).project(g);
  const b = makeView(cameraAt(Math.min(DURATION_SEC, t + h), p), 1280, 720).project(g);
  if (!a || !b) return [0, 0];
  let dx = (b.x - a.x) * p.shutter;
  let dy = (b.y - a.y) * p.shutter;
  const len = Math.hypot(dx, dy);
  if (len > 7.99) {
    dx *= 7.99 / len;
    dy *= 7.99 / len;
  }
  return [Number(dx.toFixed(3)), Number(dy.toFixed(3))];
}

function sunDir(elevDeg) {
  const el = elevDeg * DEG;
  const c = Math.cos(el);
  return [-SHADOW_HEADING[0] * c, Math.sin(el), -SHADOW_HEADING[1] * c];
}

function ringAt(t, t0, x, y, z, reach, width) {
  const age = t - t0;
  if (age < 0 || age >= 1) return null;
  return { x, y, z, r: 0.6 + reach * easeOutCubic(age), w: width, a: 0.85 * (1 - age) ** 1.6 };
}

function printState(t) {
  const q = Math.floor(t / TICK + 1e-9) * TICK;
  const run = clamp((q - COUNT_RUN[0]) / (COUNT_RUN[1] - COUNT_RUN[0]), 0, 1);
  const counter = (12.6 * (run > 0 ? easeOutBack(run, 1.4) : 0)).toFixed(1);
  const bars = BAR_LEN.map((L, i) => {
    const k = clamp((t - (BAR_RISE + i * TICK)) / 0.25, 0, 1);
    return { len: k > 0 ? L * easeOutBack(k, 1.6) : 0, lift: 0.32 * smoothstep(0, 0.6, k) };
  });
  const banner = t < BANNER_AT ? 0 : easeOutBack(clamp((t - BANNER_AT) / 0.25, 0, 1), 1.5);
  return { counter, bars, banner: Number(banner.toFixed(4)) };
}

/** 纯函数求值：一帧的全部画面状态。 */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, DURATION_SEC);
  const tc = clamp(t, 0, DURATION_SEC);

  const kun = kunAt(tc, p.squashAmt);
  const bellT = tc >= 6.5 ? 0.5 * Math.exp(-3 * (tc - 6.5)) * Math.sin(2 * Math.PI * 3.2 * (tc - 6.5)) : 0;
  const bellC = tc >= 8.0 ? 0.2 * Math.exp(-4 * (tc - 8.0)) * Math.sin(2 * Math.PI * 3 * (tc - 8.0)) : 0;

  let titleY = TITLE_DROP.from;
  if (tc >= TITLE_DROP.land) {
    const a = tc - TITLE_DROP.land;
    titleY = a < 0.3 ? 0.6 * Math.sin((Math.PI * a) / 0.3) : a < 0.5 ? 0.15 * Math.sin((Math.PI * (a - 0.3)) / 0.2) : 0;
  } else if (tc >= TITLE_DROP.t0) {
    titleY = TITLE_DROP.from * (1 - easeInCubic((tc - TITLE_DROP.t0) / (TITLE_DROP.land - TITLE_DROP.t0)));
  }

  const rings = [
    ringAt(tc, HOPS[0].t1, SPOTS.range[0], PANE_TOP, SPOTS.range[2], 6, 0.2),
    ringAt(tc, HOPS[HOPS.length - 1].t1, SPOTS.alarm[0], PANE_TOP, SPOTS.alarm[2], 6, 0.2),
    ringAt(tc, TITLE_DROP.land, TITLE_PANE.x, MAT.top, TITLE_PANE.z, 18, 0.32),
  ].filter(Boolean);

  const pills = PILLS.map((q) => {
    const s = tc < q.t0 || tc >= q.t1 ? 0 : easeOutBack(clamp((tc - q.t0) / 0.2, 0, 1), 1.8) * (1 - smoothstep(q.t1 - 0.15, q.t1, tc));
    return { pane: q.pane, digit: q.digit, word: q.word, s: Number(s.toFixed(4)) };
  }).filter((q) => q.s > 0.001);

  const marksOn = tc >= 6.5 && tc < 7.25;
  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/floating-window-dolly', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      sun: { dir: sunDir(p.sunElevDeg), elevDeg: p.sunElevDeg },
      cam: cameraAt(tc, p),
      smear: smearAt(tc, p),
      kun,
      bell: { tilt: bellT + bellC },
      panes: PANES.map((q) => ({ id: q.id, lift: paneLift(q.id, tc) })),
      title: { on: tc >= TITLE_DROP.t0, lift: titleY },
      print: printState(tc),
      route: {
        ab: clamp((tc - 1.0) / 0.75, 0, 1),
        bc: clamp((tc - 4.25) / 0.625, 0, 1),
        glow: tc >= 7.375 && tc < 8.5 ? (tc - 7.375) / 0.875 : -1,
      },
      rings,
      pills,
      marks: marksOn ? (Math.floor((tc - 6.5) / TICK) % 2 === 0 ? 1 : 0.55) : 0,
    },
  };
}
