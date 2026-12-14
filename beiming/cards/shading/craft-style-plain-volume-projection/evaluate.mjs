// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 white-model 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/white-model/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 素体体块投影的数据侧：一座概念港镇的 1:1000 白色体块、相机路径，以及每一层投影光在每一帧的状态。
// 屏上的每个数字都从 portTown() 这一份体块数据算出；模型本身从不随时间变化。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
/** 96 拍每分：24 fps 下一拍正好 15 帧，所有光的起落都落在拍上。 */
export const BEAT_SEC = 0.625;
/** 1:1000：一个世界单位 = 模型上 1 米 = 实地 1000 米。 */
export const REAL_M_PER_UNIT = 1000;
export const WALK_M_PER_MIN = 78;
export const PLATE = Object.freeze({ hx: 1.05, hz: 0.72, rim: 0.03, thick: 0.02 });
export const BASIN = Object.freeze({ x0: -0.47, x1: -0.15, z0: 0.03 });
const QUAY = 0.045;
const BELL_XZ = Object.freeze([-0.31, -0.11]);

// 时间点（秒），都落在拍上或拍的半分处
export const T = Object.freeze({
  relay: 2 * BEAT_SEC, // 1.25 展厅灯继电器切黑
  relayEnd: 2 * BEAT_SEC + 0.22,
  strike: 3 * BEAT_SEC, // 1.875 投影灯点亮
  strikeEnd: 3 * BEAT_SEC + 0.225,
  level0: 3.4 * BEAT_SEC, // 2.125 水平线开始爬
  pin: 7 * BEAT_SEC, // 4.375 水平线到顶、钟楼挑亮
  levelOff0: 7.6 * BEAT_SEC,
  levelOff1: 8.1 * BEAT_SEC,
  reach0: 8 * BEAT_SEC, // 5.0 步行圈从钟楼脚下铺开
  reach1: 11 * BEAT_SEC, // 6.875 前沿落地
  trace0: 11.2 * BEAT_SEC, // 7.0 量线开始长
  trace1: 13 * BEAT_SEC, // 8.125 量线落地、最远一栋挑亮
  title0: 13.5 * BEAT_SEC, // 8.4375
});

/** 海岸线：z 大于它就是海（南侧）。 */
export function shoreZ(x) {
  return 0.31 + 0.04 * Math.sin(1.9 * x + 0.7) + 0.018 * Math.sin(4.7 * x - 0.3);
}

/** 底板上的水面嵌片：外海加上切进陆地的港池。 */
export function isWater(x, z) {
  if (z > shoreZ(x)) return true;
  return x > BASIN.x0 && x < BASIN.x1 && z > BASIN.z0;
}

function landAt(x, z) {
  if (Math.abs(x) > PLATE.hx - 0.055 || Math.abs(z) > PLATE.hz - 0.055) return false;
  if (z > shoreZ(x) - 0.028) return false;
  return !(x > BASIN.x0 - QUAY && x < BASIN.x1 + QUAY && z > BASIN.z0 - QUAY);
}

/** 一块体块：中心、半宽、半深、偏转、底高、顶高（世界单位）。 */
function part(cx, cz, hw, hd, yaw, top, base = 0) {
  return { cx, cz, hw, hd, yaw, y0: base, y1: top };
}

export function partCorners(p) {
  const c = Math.cos(p.yaw);
  const s = Math.sin(p.yaw);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
    const lx = a * p.hw;
    const lz = b * p.hd;
    return [p.cx + lx * c - lz * s, p.cz + lx * s + lz * c];
  });
}

// 三个街区：老街围合小屋、北面平行板楼、东面新区；块内坐标沿街区偏转
const DISTRICTS = Object.freeze([
  { kind: 'old', x0: -0.99, x1: 0.03, z0: -0.32, z1: 0.45, px: 0.104, pz: 0.086, street: 0.015, yaw: 0.06, o: BELL_XZ },
  { kind: 'north', x0: -0.99, x1: 0.03, z0: -0.69, z1: -0.33, px: 0.124, pz: 0.094, street: 0.018, yaw: 0.13, o: [-0.4, -0.5] },
  { kind: 'east', x0: 0.045, x1: 0.99, z0: -0.69, z1: 0.45, px: 0.15, pz: 0.118, street: 0.021, yaw: -0.17, o: [0.5, -0.12] },
]);

function makeSeq(seed) {
  let n = 0;
  return () => hash1d(n++, seed);
}

/** 沿一条边切出一排地块：[起点, 终点] 内随机面宽，最后一块吃掉余量。 */
function frontages(start, end, rnd, wMin, wSpan) {
  const out = [];
  let pos = start;
  while (pos < end - 0.006) {
    let w = wMin + wSpan * rnd();
    if (end - pos - w < 0.009) w = end - pos;
    out.push([pos, pos + w]);
    pos += w;
  }
  return out;
}

function oldQuarterLots(block, rnd) {
  const { bw, bd } = block;
  const dep = 0.017 + 0.005 * rnd();
  const lots = [];
  const hx = bw / 2;
  const hz = bd / 2;
  for (const [a, b] of frontages(-hx, hx, rnd, 0.012, 0.011)) {
    lots.push({ x0: a, x1: b, z0: -hz, z1: -hz + dep, back: [0, 1] });
    lots.push({ x0: a, x1: b, z0: hz - dep, z1: hz, back: [0, -1] });
  }
  for (const [a, b] of frontages(-hz + dep, hz - dep, rnd, 0.012, 0.011)) {
    lots.push({ x0: -hx, x1: -hx + dep, z0: a, z1: b, back: [1, 0] });
    lots.push({ x0: hx - dep, x1: hx, z0: a, z1: b, back: [-1, 0] });
  }
  const gap = 0.0007;
  const out = [];
  for (const lot of lots) {
    if (rnd() < 0.06) continue;
    // 进深参差：沿街面不动，往院内缩进或伸出一点
    const cut = (rnd() - 0.6) * 0.006;
    if (lot.back[1] === 1) lot.z1 = Math.max(lot.z0 + 0.008, lot.z1 + cut);
    else if (lot.back[1] === -1) lot.z0 = Math.min(lot.z1 - 0.008, lot.z0 - cut);
    else if (lot.back[0] === 1) lot.x1 = Math.max(lot.x0 + 0.008, lot.x1 + cut);
    else lot.x0 = Math.min(lot.x1 - 0.008, lot.x0 - cut);
    const tall = rnd() < 0.16;
    const hM = tall ? 12 + 4 * rnd() : 5.5 + 6.5 * rnd();
    const alongX = lot.back[0] === 0;
    const x0 = lot.x0 + (alongX ? gap : 0);
    const x1 = lot.x1 - (alongX ? gap : 0);
    const z0 = lot.z0 + (alongX ? 0 : gap);
    const z1 = lot.z1 - (alongX ? 0 : gap);
    const parts = [{ x0, x1, z0, z1, hM }];
    if (rnd() < 0.22) {
      // 屋后加一段更高的体块，屋顶出台阶
      const f = 0.45;
      const extra = 2.5 + 2 * rnd();
      if (lot.back[1] === 1) parts.push({ x0, x1, z0: z0 + (z1 - z0) * (1 - f), z1, hM: hM + extra });
      else if (lot.back[1] === -1) parts.push({ x0, x1, z0, z1: z0 + (z1 - z0) * f, hM: hM + extra });
      else if (lot.back[0] === 1) parts.push({ x0: x0 + (x1 - x0) * (1 - f), x1, z0, z1, hM: hM + extra });
      else parts.push({ x0, x1: x0 + (x1 - x0) * f, z0, z1, hM: hM + extra });
    }
    out.push({ kind: 'house', parts });
  }
  // 院子里偶尔有一两间矮棚
  const inner = [hx - dep - 0.006, hz - dep - 0.006];
  if (inner[0] > 0.012 && inner[1] > 0.008) {
    const n = rnd() < 0.55 ? (rnd() < 0.4 ? 2 : 1) : 0;
    for (let i = 0; i < n; i++) {
      const w = 0.006 + 0.006 * rnd();
      const d = 0.005 + 0.004 * rnd();
      const cx = (rnd() * 2 - 1) * Math.max(0, inner[0] - w);
      const cz = (rnd() * 2 - 1) * Math.max(0, inner[1] - d);
      out.push({ kind: 'house', parts: [{ x0: cx - w, x1: cx + w, z0: cz - d, z1: cz + d, hM: 3.5 + 1.5 * rnd() }] });
    }
  }
  return out;
}

function northLots(block, rnd) {
  const { bw, bd } = block;
  const n = rnd() < 0.3 ? 3 : 2;
  const out = [];
  const len = bw * (0.78 + 0.1 * rnd());
  for (let i = 0; i < n; i++) {
    const zc = -bd / 2 + ((i + 0.5) / n) * bd;
    const hM = 14 + 10 * rnd();
    out.push({ kind: 'slab', parts: [{ x0: -len / 2, x1: len / 2, z0: zc - 0.0075, z1: zc + 0.0075, hM }] });
  }
  return out;
}

function eastLots(block, rnd) {
  const { bw, bd } = block;
  const hx = bw / 2;
  const hz = bd / 2;
  const pick = rnd();
  const out = [];
  if (pick < 0.55) {
    const d = 0.016;
    const ring = [
      { x0: -hx, x1: hx, z0: -hz, z1: -hz + d },
      { x0: -hx, x1: hx, z0: hz - d, z1: hz },
      { x0: -hx, x1: -hx + d, z0: -hz + d + 0.001, z1: hz - d - 0.001 },
      { x0: hx - d, x1: hx, z0: -hz + d + 0.001, z1: hz - d - 0.001 },
    ];
    for (const r of ring) {
      if (rnd() < 0.08) continue;
      out.push({ kind: 'slab', parts: [{ ...r, hM: 11 + 8 * rnd() }] });
    }
  } else if (pick < 0.8) {
    out.push({ kind: 'slab', parts: [{ x0: -hx * 0.8, x1: hx * 0.3, z0: -hz * 0.7, z1: hz * 0.7, hM: 7 + 2 * rnd() }] });
    const s = 0.011;
    const tx = hx * 0.55;
    out.push({ kind: 'point', parts: [{ x0: tx - s, x1: tx + s, z0: -s, z1: s, hM: 22 + 9 * rnd() }] });
  } else {
    out.push({ kind: 'hall', parts: [{ x0: -hx * 0.9, x1: hx * 0.9, z0: -hz * 0.75, z1: -hz * 0.05, hM: 9 + 3 * rnd() }] });
    out.push({ kind: 'hall', parts: [{ x0: -hx * 0.9, x1: hx * 0.5, z0: hz * 0.12, z1: hz * 0.75, hM: 8 + 3 * rnd() }] });
  }
  return out;
}

function quaySheds(rnd) {
  const out = [];
  const depth = 0.03;
  const north = BASIN.z0 - depth / 2 - 0.006;
  for (const [a, b] of frontages(BASIN.x0 - 0.02, BASIN.x1 + 0.02, rnd, 0.05, 0.022)) {
    if (b - a < 0.02) continue;
    out.push({ kind: 'shed', parts: [{ cx: (a + b) / 2, cz: north, hw: (b - a) / 2 - 0.004, hd: depth / 2, hM: 7 + 3 * rnd() }] });
  }
  for (const side of [-1, 1]) {
    const x = side < 0 ? BASIN.x0 - depth / 2 - 0.006 : BASIN.x1 + depth / 2 + 0.006;
    const zEnd = shoreZ(x) - 0.03;
    for (const [a, b] of frontages(BASIN.z0 + 0.012, zEnd, rnd, 0.045, 0.02)) {
      if (b - a < 0.02) continue;
      out.push({ kind: 'shed', parts: [{ cx: x, cz: (a + b) / 2, hw: depth / 2, hd: (b - a) / 2 - 0.004, hM: 6.5 + 3 * rnd() }] });
    }
  }
  return out;
}

const townCache = new Map();

/**
 * 港镇体块数据：buildings 每栋带部件、顶高（米）、到钟楼的直线距离（米）与步行分钟；
 * piers 是防波堤与灯塔（不计入房屋）。只依赖步行圈分钟数，按值缓存。
 */
export function portTown(reachMinutes = 5) {
  const key = String(reachMinutes);
  const hit = townCache.get(key);
  if (hit) return hit;
  const rnd = makeSeq(0x51b3);
  const raw = [];
  const bellClear = 0.052;

  for (const d of DISTRICTS) {
    const c = Math.cos(d.yaw);
    const s = Math.sin(d.yaw);
    const bw = d.px - d.street;
    const bd = d.pz - d.street;
    for (let j = -14; j <= 14; j++) {
      for (let i = -14; i <= 14; i++) {
        const lx = i * d.px;
        const lz = j * d.pz;
        const cx = d.o[0] + lx * c - lz * s;
        const cz = d.o[1] + lx * s + lz * c;
        const corners = partCorners({ cx, cz, hw: bw / 2, hd: bd / 2, yaw: d.yaw });
        const inside = corners.every(([x, z]) => x >= d.x0 && x <= d.x1 && z >= d.z0 && z <= d.z1 && landAt(x, z));
        if (!inside || !landAt(cx, cz)) continue;
        // 老街每块轻微错位、偏转，街道不再是一张死板的格子
        const jig = d.kind === 'old' ? 1 : 0.4;
        const bx = cx + (rnd() - 0.5) * 0.008 * jig;
        const bz = cz + (rnd() - 0.5) * 0.008 * jig;
        const byaw = d.yaw + (rnd() - 0.5) * 0.06 * jig;
        const bc = Math.cos(byaw);
        const bs = Math.sin(byaw);
        const block = { cx: bx, cz: bz, bw, bd, yaw: byaw };
        const lots = d.kind === 'old' ? oldQuarterLots(block, rnd) : d.kind === 'north' ? northLots(block, rnd) : eastLots(block, rnd);
        for (const lot of lots) {
          const parts = lot.parts.map((q) => {
            const mx = (q.x0 + q.x1) / 2;
            const mz = (q.z0 + q.z1) / 2;
            return part(bx + mx * bc - mz * bs, bz + mx * bs + mz * bc, (q.x1 - q.x0) / 2, (q.z1 - q.z0) / 2, byaw, q.hM / REAL_M_PER_UNIT);
          });
          const p0 = parts[0];
          if (Math.hypot(p0.cx - BELL_XZ[0], p0.cz - BELL_XZ[1]) < bellClear) continue;
          raw.push({ kind: lot.kind, parts });
        }
      }
    }
  }
  for (const shed of quaySheds(rnd)) {
    raw.push({ kind: shed.kind, parts: shed.parts.map((q) => part(q.cx, q.cz, q.hw, q.hd, 0, q.hM / REAL_M_PER_UNIT)) });
  }
  // 钟楼：广场正中一根细塔，上接钟亭
  raw.push({
    kind: 'bell',
    parts: [
      part(BELL_XZ[0], BELL_XZ[1], 0.0056, 0.0056, 0.06, 0.031),
      part(BELL_XZ[0], BELL_XZ[1], 0.0042, 0.0042, 0.06, 0.038, 0.031),
    ],
  });

  const buildings = raw.map((b, id) => {
    let ax = 0;
    let az = 0;
    let top = 0;
    let topPart = b.parts[0];
    for (const p of b.parts) {
      ax += p.cx;
      az += p.cz;
      if (p.y1 > top) {
        top = p.y1;
        topPart = p;
      }
    }
    ax /= b.parts.length;
    az /= b.parts.length;
    const distM = Math.hypot(ax - BELL_XZ[0], az - BELL_XZ[1]) * REAL_M_PER_UNIT;
    return {
      id,
      kind: b.kind,
      parts: b.parts,
      cx: ax,
      cz: az,
      roof: [topPart.cx, top, topPart.cz],
      topM: Math.round(top * REAL_M_PER_UNIT * 10) / 10,
      distM,
      walkMin: distM / WALK_M_PER_MIN,
    };
  });
  const bell = buildings.length - 1;
  const reachM = reachMinutes * WALK_M_PER_MIN;
  const inReach = buildings.filter((b) => b.distM <= reachM);
  let far = 0;
  for (const b of buildings) if (b.distM > buildings[far].distM) far = b.id;

  // 前沿按 easeOutCubic 铺开：每栋在前沿扫过它中心的那一刻点亮
  const span = T.reach1 - T.reach0;
  const onT = buildings.map((b) => (b.distM <= reachM ? T.reach0 + span * (1 - Math.cbrt(1 - b.distM / reachM)) : Infinity));
  const popTimes = onT.filter(Number.isFinite).sort((a, b) => a - b);

  const piers = [];
  const pierH = 0.004;
  const wx = -0.53;
  const ex = -0.085;
  const wz0 = shoreZ(wx) - 0.01;
  const ez0 = shoreZ(ex) - 0.01;
  piers.push(part(wx, (wz0 + 0.56) / 2, 0.007, (0.56 - wz0) / 2, 0, pierH));
  piers.push(part((wx + -0.37) / 2, 0.553, (-0.37 - wx) / 2, 0.007, 0, pierH));
  piers.push(part(ex, (ez0 + 0.5) / 2, 0.007, (0.5 - ez0) / 2, 0, pierH));
  piers.push(part((ex + -0.27) / 2, 0.493, (ex - -0.27) / 2, 0.007, 0, pierH));
  piers.push(part(-0.274, 0.493, 0.0045, 0.0045, 0, 0.015));
  piers.push(part(-0.274, 0.493, 0.0028, 0.0028, 0, 0.019, 0.015));

  const town = Object.freeze({
    bellXZ: BELL_XZ,
    buildings,
    piers,
    bell,
    far,
    reachMinutes,
    reachM,
    onT,
    popTimes,
    stats: Object.freeze({
      count: buildings.length,
      inReach: inReach.length,
      pct: Math.round((100 * inReach.length) / buildings.length),
      bellM: buildings[bell].topM,
      tallestM: Math.max(...buildings.map((b) => b.topM)),
      farM: Math.round(buildings[far].distM / 10) * 10,
      farMin: Math.round(buildings[far].walkMin),
    }),
  });
  townCache.set(key, town);
  return town;
}

/** 已点亮栋数：前沿扫过中心的房子数（二分查找）。 */
export function poppedAt(town, t) {
  const a = town.popTimes;
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 前沿半径（实地米）：easeOutCubic 铺开，落地后停在步行圈边上。 */
export function reachFrontM(town, t) {
  const u = clamp((t - T.reach0) / (T.reach1 - T.reach0), 0, 1);
  return town.reachM * easeOutCubic(u);
}

/** 水平线高度（实地米）：越过钟楼顶 1.5 米后停住；读数只跟到最高那栋为止。 */
export function levelM(town, t) {
  const u = clamp((t - T.level0) / (T.pin - T.level0), 0, 1);
  return (town.stats.tallestM + 1.5) * easeInOutCubic(u) ** 0.85;
}

// 相机关键帧：目标点、距离（取对数插值）、仰角、方位（0 = 从南边的海上往北看，正值往东转）
const CAM_KEYS = [
  { t: 0.0, tg: [-0.43, 0.006, 0.0], d: 0.2, el: 8, az: -40 },
  { t: 1.9, tg: [-0.36, 0.008, -0.05], d: 0.26, el: 11, az: -33 },
  { t: 3.2, tg: [-0.31, 0.01, -0.09], d: 0.56, el: 21, az: -27 },
  { t: 4.4, tg: [-0.25, 0.014, -0.12], d: 0.8, el: 29, az: -23 },
  { t: 5.6, tg: [-0.24, 0.0, -0.17], d: 1.18, el: 33, az: -21 },
  { t: 6.9, tg: [-0.16, 0.0, -0.3], d: 1.82, el: 36, az: -23 },
  { t: 8.1, tg: [-0.1, 0.0, -0.37], d: 2.28, el: 38, az: -24 },
  { t: 10.0, tg: [-0.13, 0.0, -0.36], d: 3.15, el: 44, az: -20 },
];

/** 按时间不均匀的关键帧做三次 Hermite，切线取两侧差商，镜头不停顿也不回头。 */
function hermiteKeys(get, t) {
  const k = CAM_KEYS;
  const n = k.length;
  if (t <= k[0].t) return get(k[0]);
  if (t >= k[n - 1].t) return get(k[n - 1]);
  let i = 0;
  while (t > k[i + 1].t) i++;
  const tan = (j) => {
    const a = k[Math.max(0, j - 1)];
    const b = k[Math.min(n - 1, j + 1)];
    return (get(b) - get(a)) / (b.t - a.t);
  };
  const h = k[i + 1].t - k[i].t;
  const s = (t - k[i].t) / h;
  const s2 = s * s;
  const s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * get(k[i]) + (s3 - 2 * s2 + s) * h * tan(i)
    + (-2 * s3 + 3 * s2) * get(k[i + 1]) + (s3 - s2) * h * tan(i + 1);
}

export function cameraAt(t) {
  const tg = [0, 1, 2].map((a) => hermiteKeys((k) => k.tg[a], t));
  const d = Math.exp(hermiteKeys((k) => Math.log(k.d), t));
  const el = (hermiteKeys((k) => k.el, t) * Math.PI) / 180;
  const az = (hermiteKeys((k) => k.az, t) * Math.PI) / 180;
  const eye = [
    tg[0] + d * Math.cos(el) * Math.sin(az),
    tg[1] + d * Math.sin(el),
    tg[2] + d * Math.cos(el) * Math.cos(az),
  ];
  return { eye, target: tg, dist: d, fovDeg: 28 };
}

/** 展厅灯：继电器切黑约 0.2 秒，之后不再回来（结尾留着最后一层光）。 */
export function houseLight(t) {
  return 1 - smoothstep(T.relay, T.relayEnd, t);
}

// 投影灯点亮时的闪烁：五小段亮度，之后常亮
const STRIKE_STEPS = [0.5, 0.06, 0.85, 0.22, 1];
export function projectorLevel(t) {
  if (t < T.strike) return 0;
  if (t >= T.strikeEnd) return 1;
  const i = Math.min(STRIKE_STEPS.length - 1, Math.floor(((t - T.strike) / (T.strikeEnd - T.strike)) * STRIKE_STEPS.length));
  return STRIKE_STEPS[i];
}

const fade = (t, a, b) => smoothstep(a, b, t);
const flashAt = (t, t0, tau) => (t >= t0 ? Math.exp(-(t - t0) / tau) : 0);

/** 纯函数：24 fps 下每帧的相机、灯、各层投影光与读数。 */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, DURATION_SEC);
  const town = portTown(p.reachMinutes);
  const st = town.stats;

  const lvl = levelM(town, t);
  const levelOn = fade(t, T.level0 - 0.1, T.level0 + 0.15) * (1 - fade(t, T.levelOff0, T.levelOff1));
  const frontM = reachFrontM(town, t);
  const popped = poppedAt(town, t);
  const traceU = clamp((t - T.trace0) / (T.trace1 - T.trace0), 0, 1);
  const traceProg = easeInOutCubic(traceU);

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/plain-volume-projection', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      cam: cameraAt(t),
      house: houseLight(t),
      proj: projectorLevel(t),
      level: {
        on: levelOn,
        y: lvl / REAL_M_PER_UNIT,
        readingM: Math.min(st.tallestM, Math.round(lvl)),
      },
      bell: { on: fade(t, T.pin - 0.05, T.pin + 0.08), flash: flashAt(t, T.pin, 0.2) },
      reach: {
        on: fade(t, T.reach0 - 0.15, T.reach0 + 0.05),
        frontM,
        minutes: Math.min(p.reachMinutes, Math.floor(frontM / WALK_M_PER_MIN + 1e-6)),
        popped,
        pct: Math.round((100 * popped) / st.count),
        rim: t < T.reach1 ? 1 : lerp(1, 0.3, fade(t, T.reach1, T.reach1 + 0.6)),
      },
      trace: {
        on: fade(t, T.trace0 - 0.1, T.trace0 + 0.05),
        prog: traceProg,
        lengthM: Math.round(traceProg * st.farM),
      },
      far: { on: fade(t, T.trace1 - 0.04, T.trace1 + 0.1), flash: flashAt(t, T.trace1, 0.22) },
      ui: {
        id: fade(t, 0.25, 0.7),
        r1: fade(t, T.level0, T.level0 + 0.3) * (1 - fade(t, T.levelOff0, T.levelOff1 - 0.1)),
        r2: fade(t, T.reach0 + 0.05, T.reach0 + 0.35),
        pinBell: fade(t, T.pin, T.pin + 0.25),
        pinFar: fade(t, T.trace1, T.trace1 + 0.25),
        headTag: fade(t, T.trace0 + 0.1, T.trace0 + 0.3) * (1 - fade(t, T.trace1 - 0.05, T.trace1 + 0.1)),
        title: fade(t, T.title0, T.title0 + 0.5),
      },
      // 浅景深只在开场贴屋顶滑行时打开
      defocus: 1 - fade(t, 1.5, 2.6),
    },
  };
}
