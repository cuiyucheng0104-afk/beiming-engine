// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 tilt-shift 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/tilt-shift/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 模糊带微缩：数据侧。晴天早晨的北冥渔港按延时跳帧，渔船一艘艘出港；最后一条红船出港口时，
// 时间从延时跌到实速，鲲在船边浮起，片名写在防波堤顶上。
// 相机与清晰带每帧平滑；世界（船、人、车、云影、水纹）只在步进帧更新。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4, projectPerspective } from '../../_style-lib/math3d.mjs';
import { clamp, easeInOutSine, easeOutCubic, lerp, smoothstep, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const FPS = 24;
export const DURATION_SEC = 10;
export const FRAME_COUNT = FPS * DURATION_SEC;
/** 120 拍每分钟：一拍 0.5 s = 12 帧，8 次/秒的步进正好是十六分音符。 */
export const BEAT_SEC = 0.5;
export const ASPECT = 16 / 9;
export const NEAR = 1;
export const FAR = 2000;
/** 片中钟表的起点 05:52:00（秒）。 */
export const CLOCK_ORIGIN = 5 * 3600 + 52 * 60;
/** 清晰带中心在画面高度上的钳位（0 为顶）。 */
export const BAND_LIMITS = Object.freeze([0.22, 0.72]);
/** 实速段清晰带收窄到的比例。 */
export const BAND_NARROW = 0.78;

/** 关键时刻，按拍写。 */
export const CUE = Object.freeze({
  rampFrom: 11, // 5.5 s 开始减速
  rampTo: 13, // 6.5 s 到实速
  heroCast: 6, // 3.0 s 红船解缆
  kunGlide: [8.8, 13.2], // 4.4–6.6 s 水下暗影游近
  kunRise: [13, 16], // 6.5–8.0 s 浮起
  spout: 15, // 7.5 s 喷气
  rack: [16, 17], // 8.0–8.5 s 清晰带从鲲移到防波堤
  glyphs: [16.75, 17.5], // 8.375 s「北」、8.75 s「冥」
});
export const cueSec = (beat) => beat * BEAT_SEC;

/**
 * 港口布局（米）。x 朝东，y 朝上，z 朝南（朝镜头）。水面 y = 0。
 * 矩形都写成 [x0, x1, z0, z1]。
 */
export const HARBOR = Object.freeze({
  shoreZ: 30,
  landTop: 1.6,
  apron: Object.freeze([30, 47]),
  road: Object.freeze([47, 57]),
  walk: Object.freeze([57, 60]),
  townZ: 60,
  moleTop: 2.4,
  /** 防波堤：[x0, x1, z0, z1, 护岸块石所在的外侧 n/w/e]。 */
  moles: Object.freeze([
    Object.freeze([-92, -80, -52, 30, 'w']),
    Object.freeze([-92, -12, -52, -40, 'n']),
    Object.freeze([20, 96, -52, -40, 'n']),
    Object.freeze([84, 96, -52, 30, 'e']),
  ]),
  basin: Object.freeze([-80, 84, -40, 30]),
  piers: Object.freeze([
    Object.freeze([-44, -39, -18, 30]),
    Object.freeze([26, 31, -14, 30]),
  ]),
  pierTop: 1.2,
  mouth: Object.freeze([4, -46]),
  lighthouse: Object.freeze([24.5, -46]),
  shed: Object.freeze([-84, -54, 35, 44]),
  warehouse: Object.freeze([56, 92, 35, 44]),
  /** 片名写在东防波堤顶面上的范围。 */
  title: Object.freeze([36, 80, -52, -40]),
  crossStreets: Object.freeze([-150, -100, -40, 14, 70, 128]),
});

/** 一直系着不走的船：[x, z, 船身色]。船头朝北。 */
export const MOORED = Object.freeze([
  Object.freeze([-48.5, 20, 'cream']),
  Object.freeze([-34.5, 7, 'cobalt']),
  Object.freeze([21.5, 20, 'teal']),
  Object.freeze([35.5, 11, 'cream']),
  Object.freeze([-75, -8, 'saffron']),
  Object.freeze([-75, 8, 'mint']),
  Object.freeze([-48.5, -6, 'cream']),
  Object.freeze([79, 10, 'teal']),
  Object.freeze([79, -6, 'cobalt']),
  Object.freeze([35.5, 24, 'saffron']),
]);

/**
 * 出港的船。depart：解缆时刻（片内秒，可为负表示开片前已出港）；knots：世界航速（m/s）；
 * lane：过港口时的横向偏移（m）。
 */
export const FLEET = Object.freeze([
  Object.freeze({ id: 'f0', berth: [-34.5, -8], depart: -2.4, knots: 1.1, lane: -4, hull: 'cobalt' }),
  Object.freeze({ id: 'f1', berth: [21.5, -6], depart: -1.0, knots: 1.0, lane: 7, hull: 'saffron' }),
  Object.freeze({ id: 'f2', berth: [-48.5, 7], depart: 0.25, knots: 1.05, lane: -7, hull: 'teal' }),
  Object.freeze({ id: 'f3', berth: [-75, -24], depart: 0.75, knots: 1.2, lane: -9, hull: 'cream' }),
  Object.freeze({ id: 'f4', berth: [-34.5, 20], depart: 1.25, knots: 1.0, lane: 0, hull: 'cobalt' }),
  Object.freeze({ id: 'f5', berth: [21.5, 8], depart: 1.75, knots: 1.1, lane: 9, hull: 'mint' }),
  Object.freeze({ id: 'f6', berth: [79, -22], depart: 2.25, knots: 1.1, lane: 6, hull: 'saffron' }),
  Object.freeze({ id: 'hero', berth: [35.5, -3], depart: 3.0, knots: 0.5, lane: 1, hull: 'vermilion', hero: true }),
]);
/** 红船过了实速点后熄火滑行的时间常数（世界秒）。 */
export const HERO_COAST = 2.2;

/** 鲲：长半轴 a（身长一半）、高半轴 b、宽半轴 c；从 glideFrom 潜游到 rest，头朝 heading（水平单位向量）。 */
export const KUN = Object.freeze({
  a: 33,
  b: 6,
  c: 9,
  glideFrom: Object.freeze([118, -150]),
  rest: Object.freeze([49, -85]),
  heading: Object.freeze([-0.92, 0.39]),
  sunkTop: -2.6,
  raisedTop: 3.1,
});

// ---------------------------------------------------------------- 时间：倍率、世界时钟、步进

/** 延时倍率：前段恒为 lapse，在 rampFrom–rampTo 两拍里按平滑曲线跌到 1。 */
export function lapseRateAt(t, lapse) {
  const a = cueSec(CUE.rampFrom);
  const b = cueSec(CUE.rampTo);
  if (t <= a) return lapse;
  if (t >= b) return 1;
  const u = (t - a) / (b - a);
  return 1 + (lapse - 1) * (1 - u * u * (3 - 2 * u));
}

/** 世界秒数 = 倍率曲线从 0 到 t 的积分（闭式；t 为负时按前段倍率外推）。 */
export function worldSecondsAt(t, lapse) {
  const a = cueSec(CUE.rampFrom);
  const b = cueSec(CUE.rampTo);
  if (t <= a) return lapse * t;
  const span = b - a;
  if (t < b) {
    const u = (t - a) / span;
    return lapse * a + (t - a) + (lapse - 1) * span * (u - u * u * u + 0.5 * u * u * u * u);
  }
  return lapse * a + span + (lapse - 1) * span * 0.5 + (t - b);
}

/** 当前倍率下世界多少帧更新一次：快进按 stutterHz，2–6 倍按 1.5 倍频率，2 倍以下每帧更新。 */
export function holdFramesFor(rate, stutterHz) {
  if (rate >= 6) return Math.max(1, Math.round(FPS / stutterHz));
  if (rate >= 2) return Math.max(1, Math.round(FPS / (stutterHz * 1.5)));
  return 1;
}

const updateTables = new Map();
/** 整片的「上一次世界更新帧」表：从第 0 帧走一遍，距上次更新满 hold 帧才更新，保证只进不退。 */
export function updateTable(stutterHz, lapse) {
  const key = `${stutterHz}/${lapse}`;
  let table = updateTables.get(key);
  if (!table) {
    table = new Int32Array(FRAME_COUNT);
    let last = 0;
    for (let f = 0; f < FRAME_COUNT; f++) {
      if (f - last >= holdFramesFor(lapseRateAt(f / FPS, lapse), stutterHz)) last = f;
      table[f] = last;
    }
    updateTables.set(key, table);
  }
  return table;
}

export function heldFrameOf(frame, stutterHz, lapse) {
  const f = clamp(Math.floor(frame), 0, FRAME_COUNT - 1);
  return updateTable(stutterHz, lapse)[f];
}

// ---------------------------------------------------------------- 船的航线

/** 航线：泊位 → 港内北上 → 港口 → 外海。二次贝塞尔接直线，按弧长查表。 */
function buildRoute(boat) {
  const [bx, bz] = boat.berth;
  const mx = HARBOR.mouth[0] + boat.lane;
  const mz = HARBOR.mouth[1];
  const pts = [];
  const ctrl = [bx, Math.min(bz - 16, -30)];
  for (let i = 0; i <= 40; i++) {
    const s = i / 40;
    const k0 = (1 - s) * (1 - s);
    const k1 = 2 * (1 - s) * s;
    const k2 = s * s;
    pts.push([k0 * bx + k1 * ctrl[0] + k2 * mx, k0 * bz + k1 * ctrl[1] + k2 * mz]);
  }
  pts.push([mx + boat.lane * 1.6, -340]);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { pts, cum, length: cum[cum.length - 1] };
}

export const ROUTES = Object.freeze(Object.fromEntries(FLEET.map((b) => [b.id, buildRoute(b)])));

/** 航线上弧长 s 处的位置与航向（航向为水平单位向量，指向船头）。 */
export function routePose(route, s) {
  const { pts, cum, length } = route;
  const d = clamp(s, 0, length);
  let i = 1;
  while (i < cum.length - 1 && cum[i] < d) i++;
  const seg = cum[i] - cum[i - 1] || 1;
  const u = (d - cum[i - 1]) / seg;
  const dx = pts[i][0] - pts[i - 1][0];
  const dz = pts[i][1] - pts[i - 1][1];
  const l = Math.hypot(dx, dz) || 1;
  return { x: lerp(pts[i - 1][0], pts[i][0], u), z: lerp(pts[i - 1][1], pts[i][1], u), hx: dx / l, hz: dz / l };
}

/** 一条船在世界秒 ws 时走过的航程与当下航速占比。红船过实速点后熄火滑行。 */
export function boatRun(boat, ws, lapse) {
  const ws0 = worldSecondsAt(boat.depart, lapse);
  const run = ws - ws0;
  if (run <= 0) return { s: 0, pace: 0 };
  if (boat.hero) {
    const wsStop = worldSecondsAt(cueSec(CUE.rampTo), lapse);
    if (ws > wsStop) {
      const k = Math.exp(-(ws - wsStop) / HERO_COAST);
      return { s: boat.knots * ((wsStop - ws0) + HERO_COAST * (1 - k)), pace: k };
    }
  }
  return { s: boat.knots * run, pace: 1 };
}

export function fleetAt(ws, lapse) {
  return FLEET.map((boat) => {
    const { s, pace } = boatRun(boat, ws, lapse);
    const pose = routePose(ROUTES[boat.id], s);
    return { id: boat.id, hull: boat.hull, hero: !!boat.hero, x: pose.x, z: pose.z, hx: pose.hx, hz: pose.hz, pace: s > 0 ? pace : 0, run: s };
  });
}

// ---------------------------------------------------------------- 码头人群与小车（由合成侧按世界秒取）

/** 人群：返回 [x, z, 衣色号, 身高] 的平铺数组。按世界秒取，快进时位置每步跳几米。 */
export const CROWD_SIZE = 190;
export function crowdAt(ws) {
  const out = new Float32Array(CROWD_SIZE * 4);
  for (let i = 0; i < CROWD_SIZE; i++) {
    const h0 = hash1d(i, 7101);
    const h1 = hash1d(i, 7102);
    const h2 = hash1d(i, 7103);
    let x;
    let z;
    if (i < 70) {
      // 鱼市棚子四周聚着挑鱼的人。
      const side = i % 4;
      const [x0, x1, z0, z1] = HARBOR.shed;
      const along = h0;
      if (side === 0) { x = lerp(x0, x1, along); z = z0 - 1.6 - h1 * 2.2; }
      else if (side === 1) { x = lerp(x0, x1, along); z = z1 + 1.4 + h1 * 2.2; }
      else if (side === 2) { x = x0 - 1.5 - h1 * 3; z = lerp(z0, z1, along); }
      else { x = x1 + 1.5 + h1 * 3; z = lerp(z0, z1, along); }
      x += (valueNoise2d(ws / 45 + i * 3.1, 0.5, 31) - 0.5) * 3.2;
      z += (valueNoise2d(ws / 45 + i * 3.1, 7.5, 37) - 0.5) * 2.2;
    } else if (i < 120) {
      // 沿码头前沿来回走的人，越界就绕回。
      const dir = h0 < 0.5 ? 1 : -1;
      const span = 300;
      x = -150 + ((((h1 * span + dir * 1.25 * ws) % span) + span) % span);
      z = lerp(HARBOR.apron[0] + 2.5, HARBOR.apron[1] - 1.5, h2);
    } else if (i < 145) {
      // 栈桥上的渔人，原地小幅挪动。
      const pier = HARBOR.piers[i % 2];
      x = lerp(pier[0] + 1, pier[1] - 1, h0) + (valueNoise2d(ws / 30 + i, 2.5, 41) - 0.5) * 1.2;
      z = lerp(pier[2] + 2, pier[3] - 2, h1) + (valueNoise2d(ws / 30 + i, 9.5, 43) - 0.5) * 3;
    } else if (i < 168) {
      // 防波堤上的人：西堤北沿一排钓鱼的，东堤拐角和灯塔边几个，东堤长臂上来回散步的；都避开写片名的那段堤面。
      const k = i - 145;
      const jx = (valueNoise2d(ws / 40 + i, 4.5, 47) - 0.5) * 0.8;
      const [wx0, wx1, wz0] = HARBOR.moles[1];
      const east = HARBOR.moles[3];
      if (k < 11) { x = lerp(wx0 + 4, wx1 - 3, (k + h0 * 0.6) / 11) + jx; z = wz0 + 1.0; }
      else if (k < 15) { x = lerp(HARBOR.lighthouse[0] + 4, HARBOR.title[0] - 1.5, h0) + jx; z = HARBOR.moles[2][2] + 1.0 + h1 * 9; }
      else if (k < 19) { x = lerp(east[0] + 1.5, east[1] - 1.5, h0) + jx; z = east[2] + 1.0 + h1 * 1.5; }
      else {
        const span = east[3] - east[2] - 16;
        const dir = h1 < 0.5 ? 1 : -1;
        x = lerp(east[0] + 2, east[1] - 2, h2);
        z = east[2] + 14 + ((((h0 * span + dir * 1.2 * ws) % span) + span) % span);
      }
    } else {
      // 镇上人行道的行人。
      const dir = h0 < 0.5 ? 1 : -1;
      const span = 320;
      x = -160 + ((((h1 * span + dir * 1.1 * ws) % span) + span) % span);
      z = h2 < 0.5 ? HARBOR.walk[0] + 1.2 : HARBOR.road[0] - 1.0;
    }
    out[i * 4] = x;
    out[i * 4 + 1] = z;
    out[i * 4 + 2] = Math.floor(hash1d(i, 7104) * 8);
    out[i * 4 + 3] = 1.55 + hash1d(i, 7105) * 0.3;
  }
  return out;
}

/** 沿海路的小货车：返回 [x, z, 朝向(±1), 车身色号] 的平铺数组。 */
export const VAN_COUNT = 9;
export function vansAt(ws) {
  const out = new Float32Array(VAN_COUNT * 4);
  for (let i = 0; i < VAN_COUNT; i++) {
    const dir = i % 2 === 0 ? 1 : -1;
    const span = 360;
    const speed = 2.6 + hash1d(i, 7201) * 1.2;
    out[i * 4] = -180 + ((((hash1d(i, 7202) * span + dir * speed * ws) % span) + span) % span);
    out[i * 4 + 1] = dir > 0 ? 50.5 : 53.5;
    out[i * 4 + 2] = dir;
    out[i * 4 + 3] = Math.floor(hash1d(i, 7203) * 5);
  }
  return out;
}

// ---------------------------------------------------------------- 鲲

/** 鲲在片内秒 t（读步进后的时刻）的状态：水平位置、背顶高度、水下暗影浓度、喷气年龄。 */
export function kunAt(t) {
  const [g0, g1] = CUE.kunGlide.map(cueSec);
  const glide = easeOutCubic(smoothstep(g0, g1, t));
  const x = lerp(KUN.glideFrom[0], KUN.rest[0], glide);
  const z = lerp(KUN.glideFrom[1], KUN.rest[1], glide);
  const [r0, r1] = CUE.kunRise.map(cueSec);
  const rise = easeOutCubic(smoothstep(r0, r1, t));
  const breathe = 0.35 * Math.sin(((t - r1) / 2.4) * Math.PI * 2) * smoothstep(r1, r1 + 0.6, t);
  const top = lerp(KUN.sunkTop, KUN.raisedTop, rise) + breathe;
  const shade = smoothstep(g0, g0 + 0.7, t);
  const spoutAge = t - cueSec(CUE.spout);
  return { x, z, hx: KUN.heading[0], hz: KUN.heading[1], top, cy: top - KUN.b, rise, shade, spoutAge, ringAge: t - (r0 + 0.35) };
}

// ---------------------------------------------------------------- 相机与清晰带

const EYE_CTRL = [[-40, 152, 172], [-26, 146, 136], [2, 156, 118], [12, 166, 112]];
const LOOK_CTRL = [[-10, 0, 24], [2, 0, -12], [18, 0, -46], [22, 0, -54]];

function bezier3(c, s) {
  const k0 = (1 - s) ** 3;
  const k1 = 3 * (1 - s) ** 2 * s;
  const k2 = 3 * (1 - s) * s * s;
  const k3 = s ** 3;
  return [0, 1, 2].map((d) => k0 * c[0][d] + k1 * c[1][d] + k2 * c[2][d] + k3 * c[3][d]);
}

/** 相机：一条三次贝塞尔，参数带一点匀速分量，保证第一帧就在动；前段贴着港口推进，后段升高，把整座港看成一盘模型；视场角从 28 度收到 25 度。 */
export function cameraAt(t) {
  const u = clamp(t / DURATION_SEC, 0, 1);
  const s = 0.1 * u + 0.9 * easeInOutSine(u);
  return { eye: bezier3(EYE_CTRL, s), target: bezier3(LOOK_CTRL, s), fov: lerp(28, 25, s) };
}

export function viewProjOf(cam) {
  const view = mat4.lookAt(cam.eye, cam.target, [0, 1, 0]);
  const proj = mat4.perspective(cam.fov, ASPECT, NEAR, FAR);
  return mat4.mul(proj, view);
}

/** 清晰带要对准的世界点：先是港内航道，再交给红船，再落在红船与鲲之间，最后移到写片名的防波堤。 */
export function focusSubject(t, heroLive, kun) {
  const lane = [2, 1, -16];
  const hero = [heroLive.x, 1.5, heroLive.z];
  const back = [kun.x, Math.max(0, kun.top), kun.z];
  const tr = HARBOR.title;
  const titleMid = [(tr[0] + tr[1]) / 2, HARBOR.moleTop, (tr[2] + tr[3]) / 2];
  const pair = [0, 1, 2].map((d) => (hero[d] + back[d]) / 2);
  const w1 = smoothstep(2.6, 3.4, t);
  const w2 = smoothstep(6.0, 7.2, t);
  const w3 = smoothstep(cueSec(CUE.rack[0]), cueSec(CUE.rack[1]), t);
  return [0, 1, 2].map((d) => lerp(lerp(lerp(lane[d], hero[d], w1), pair[d], w2), titleMid[d], w3));
}

// ---------------------------------------------------------------- 读数

export function clockText(ws) {
  const s = Math.floor(CLOCK_ORIGIN + ws);
  const hh = String(Math.floor(s / 3600) % 24).padStart(2, '0');
  const mm = String(Math.floor(s / 60) % 60).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return { hm: `${hh}:${mm}`, sec: ss };
}

export function evaluate(_ctx, params = {}, f = 0, _dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const t = clamp(frame / FPS, 0, DURATION_SEC);
  const lapse = p.lapseRate;
  const rate = lapseRateAt(t, lapse);
  const heldFrame = heldFrameOf(frame, p.stutterHz, lapse);
  const heldT = heldFrame / FPS;
  const ws = worldSecondsAt(heldT, lapse);
  const wsLive = worldSecondsAt(t, lapse);

  const cam = cameraAt(t);
  const fleet = fleetAt(ws, lapse);
  const heroBoat = FLEET.find((b) => b.hero);
  const heroLiveRun = boatRun(heroBoat, wsLive, lapse);
  const heroLive = routePose(ROUTES[heroBoat.id], heroLiveRun.s);
  const kun = kunAt(heldT);
  const kunLive = kunAt(t);

  const subject = focusSubject(t, heroLive, kunLive);
  const sp = projectPerspective(subject, viewProjOf(cam), 1, 1);
  const bandCenter = clamp(sp.y, BAND_LIMITS[0], BAND_LIMITS[1]);
  const narrow = lerp(1, BAND_NARROW, smoothstep(cueSec(CUE.rampFrom), cueSec(CUE.rampTo), t));
  const focusDist = Math.hypot(subject[0] - cam.eye[0], subject[1] - cam.eye[1], subject[2] - cam.eye[2]);

  const glyphs = CUE.glyphs.map((b) => smoothstep(cueSec(b), cueSec(b) + 0.3, t));
  const clock = clockText(ws);

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/blur-band-miniature', fps: FPS }),
      frame,
      t,
      params: p,
      rate,
      heldFrame,
      worldSec: ws,
      worldSecLive: wsLive,
      cam,
      fleet,
      kun,
      band: { center: bandCenter, half: p.bandHalf * narrow, subject, focusDist },
      hud: { hm: clock.hm, sec: clock.sec, rate: Math.max(1, Math.round(rate)), realTime: rate < 1.05 },
      title: { glyphs },
    },
  };
}
