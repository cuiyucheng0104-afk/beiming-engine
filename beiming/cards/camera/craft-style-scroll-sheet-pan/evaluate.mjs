// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 printed-long-take 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/printed-long-take/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 卷轴长摇 · 求值侧：一张刻在墨与纸上的北冥海景，镜头一路不停地摇过去。
// 单位是米，y 朝上，海面 y = 0；镜头方位角 0 时朝 +z 看，正值向右（+x）转。
// 片长 10 秒、30 fps：天被一行行刻开、渔灯是唯一的红、鲲的长背浮出水面、喷汽吞掉画面半秒不到、
// 汽的另一边镜头升高拉远，「北冥」两字刻进天上的一块墨版。
// 纯同构模块：不读时钟、不用全局随机数。

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutSine, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'camera.craft-style-scroll-sheet-pan';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
export const DESIGN_W = 1280;
export const DESIGN_H = 720;

export const PARAMS_SPEC = Object.freeze({
  cutPitch: { type: 'number', unit: 'px', range: [3, 9], default: 4.6, coupling: 'resolution' },
  flickerHz: { type: 'integer', unit: 'Hz', range: [6, 15], default: 12, coupling: 'fps' },
  redMinPx: { type: 'number', unit: 'px', range: [2, 7], default: 3.6, coupling: 'resolution' },
  paperColor: { type: 'color', unit: 'none', space: 'display', default: '#ece3cb', coupling: 'view-transform' },
  inkColor: { type: 'color', unit: 'none', space: 'display', default: '#17171b', coupling: 'view-transform' },
  redColor: { type: 'color', unit: 'none', space: 'display', default: '#c3342c', coupling: 'view-transform' },
  warmColor: { type: 'color', unit: 'none', space: 'display', default: '#dea445', coupling: 'view-transform' },
});

// ---------------------------------------------------------------- 时间表（秒）
export const BEATS = Object.freeze({
  starsGone: [2.4, 5.2],
  carve: [1.7, 6.1], // 天从地平线往上一行行刻开
  carveTop: 0.56, // 刻到的最高仰角（弧度）
  warm: [2.6, 6.4],
  sunUp: [4.4, 8.8],
  kunRise: [3.0, 4.9],
  spout: [5.35, 6.5],
  whiteIn: 5.94,
  cut: 6.12, // 藏在纸白里的唯一一刀
  whiteOut: 6.3,
  birds: [6.3, 10],
  plate: [7.3, 7.92], // 「北冥」从左往右刻出
  lookHold: 7.3, // 此后镜头朝向锁住，只剩位置缓缓漂移
});

// ---------------------------------------------------------------- 世界布局
export const BOAT = Object.freeze({ z: 20, x0: 6.0, speed: 1.6, lampY: 3.45, lampR: 0.17 });
export const KUN = Object.freeze({ z: 52, head: -4, tail: 98, height: 9.4, blowP: 0.1, sink: 3.2 });
export const FOREST = Object.freeze({ z: 420, x0: -36, x1: 560, cell: 3.4 });
export const SHORE = Object.freeze({ x0: -22, x1: 540, z0: 352, depth: 46 });
export const POSTS = Object.freeze({ z: 6.2, xs: Object.freeze([-17, -13.2, -9.8, -6.1, -2.4, 0.6]), top: 2.7, w: 0.44 });
/** 晒网杆：只在汽的另一边进画，做那一段的前景；另一根杆在画外，网从画外垂进来。 */
export const NET_POLE = Object.freeze({ x: 9.8, z: -8, top: 9.2, w: 0.3, far: Object.freeze([2.0, 7.6, -14]) });
export const SUN = Object.freeze({ az: -0.42, r: 0.034, el0: -0.045, el1: 0.05 });
/** 一个方向，只用来决定每个面受光还是背光。 */
export const LIGHT = Object.freeze((() => {
  const v = [-0.8, 0.45, -0.25];
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
})());

// 远山：一排低多边形锥，各在自己的深度上；s 是从左到右的面界（-1..1）。
export const CONES = Object.freeze([
  { x: -160, z: 1650, h: 210, rl: 330, rr: 290, facets: 7, crater: 0 },
  { x: 230, z: 2050, h: 330, rl: 430, rr: 500, facets: 9, crater: 0.9 },
  { x: 610, z: 1820, h: 170, rl: 260, rr: 330, facets: 6, crater: 0 },
  { x: 980, z: 2400, h: 290, rl: 520, rr: 470, facets: 8, crater: 0 },
  { x: 1380, z: 1900, h: 150, rl: 300, rr: 260, facets: 6, crater: 0 },
].map((c, i) => Object.freeze({ ...c, id: i })));

/** 「北冥」墨版挂在方向空间里：方位角与仰角（弧度）。 */
export const PLATE = Object.freeze({ az0: 0.05, az1: 0.29, el0: 0.211, el1: 0.318 });
export const PLATE_TEXT = '北冥';

/** 鲲背的轮廓（沿身长 0..1 的位置，背高占全高的比例），折线即低多边形面。 */
export const KUN_RIDGE = Object.freeze([
  [0, 0.0], [0.012, 0.42], [0.035, 0.7], [0.07, 0.86], [0.12, 0.95], [0.2, 1.0], [0.29, 0.97],
  [0.38, 0.9], [0.47, 0.84], [0.53, 0.88], [0.58, 0.8], [0.67, 0.66], [0.76, 0.5], [0.85, 0.33],
  [0.93, 0.18], [1.0, 0.0],
]);

/** 鲲背高（米），已乘浮出进度；rise=0 时整条在水下。 */
export function kunTopAt(x, rise) {
  const p = (x - KUN.head) / (KUN.tail - KUN.head);
  if (p <= 0 || p >= 1) return -99;
  let i = 1;
  while (i < KUN_RIDGE.length - 1 && KUN_RIDGE[i][0] < p) i++;
  const [p0, h0] = KUN_RIDGE[i - 1];
  const [p1, h1] = KUN_RIDGE[i];
  const h = lerp(h0, h1, (p - p0) / Math.max(1e-9, p1 - p0));
  return h * KUN.height * rise - (1 - rise) * KUN.sink;
}

// ---------------------------------------------------------------- 镜头
// 关键帧之间用单调三次插值：不过冲、到停住处自然减速；两段之间唯一的切点藏在纸白最满的时候。
const key = (t, x, y, z, yawDeg, pitchDeg, fovDeg) => Object.freeze({ t, x, y, z, yaw: yawDeg * Math.PI / 180, pitch: pitchDeg * Math.PI / 180, fov: fovDeg * Math.PI / 180 });

export const CAMERA_TAKES = Object.freeze([
  Object.freeze([
    key(0.0, -6.5, 9.6, -17, 7.0, -6.6, 40),
    key(2.2, 1.0, 4.4, -7, 5.4, -3.6, 39),
    key(4.0, 8.6, 1.85, 1.5, 3.6, -0.4, 38),
    key(5.4, 14.2, 2.5, 6.5, 0.6, 2.2, 38),
    key(6.12, 16.4, 5.0, 10.0, -1.4, 4.8, 37),
  ]),
  Object.freeze([
    key(6.12, 9.0, 4.8, -4, -4.0, 1.6, 39),
    key(7.3, 13.4, 6.4, -13, -8.0, 3.2, 40),
    key(10.0, 17.2, 7.0, -18.5, -8.0, 3.2, 40),
  ]),
]);

function monotoneTangents(ts, vs) {
  const n = vs.length;
  const d = [];
  for (let i = 0; i < n - 1; i++) d.push((vs[i + 1] - vs[i]) / (ts[i + 1] - ts[i]));
  const m = new Array(n).fill(0);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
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

const TAKE_CHANNELS = ['x', 'y', 'z', 'yaw', 'pitch', 'fov'];
const TAKE_TANGENTS = CAMERA_TAKES.map((keys) => {
  const ts = keys.map((k) => k.t);
  return Object.fromEntries(TAKE_CHANNELS.map((c) => [c, monotoneTangents(ts, keys.map((k) => k[c]))]));
});

function sampleTake(idx, t) {
  const keys = CAMERA_TAKES[idx];
  const tan = TAKE_TANGENTS[idx];
  const tt = clamp(t, keys[0].t, keys[keys.length - 1].t);
  let i = 0;
  while (i < keys.length - 2 && tt > keys[i + 1].t) i++;
  const a = keys[i];
  const b = keys[i + 1];
  const h = b.t - a.t;
  const s = (tt - a.t) / h;
  const s2 = s * s;
  const s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1;
  const h10 = s3 - 2 * s2 + s;
  const h01 = -2 * s3 + 3 * s2;
  const h11 = s3 - s2;
  const out = {};
  for (const c of TAKE_CHANNELS) out[c] = h00 * a[c] + h10 * h * tan[c][i] + h01 * b[c] + h11 * h * tan[c][i + 1];
  return out;
}

export function cameraAt(t) {
  const take = t < BEATS.cut ? 0 : 1;
  const c = sampleTake(take, t);
  return { take, pos: [c.x, c.y, c.z], yaw: c.yaw, pitch: c.pitch, fov: c.fov };
}

/** 视图：前、右、上三个基向量与像素焦距；project 把世界点投到屏幕像素。 */
export function makeView(cam, W, H) {
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const F = [sy * cp, sp, cy * cp];
  const R = [cy, 0, -sy];
  const U = [-sy * sp, cp, -cy * sp];
  const f = (H / 2) / Math.tan(cam.fov / 2);
  const [px, py, pz] = cam.pos;
  return {
    F, R, U, f, W, H, pos: cam.pos,
    project(p) {
      const dx = p[0] - px, dy = p[1] - py, dz = p[2] - pz;
      const zc = dx * F[0] + dy * F[1] + dz * F[2];
      if (zc <= 0.05) return null;
      const xc = dx * R[0] + dy * R[1] + dz * R[2];
      const yc = dx * U[0] + dy * U[1] + dz * U[2];
      return { x: W / 2 + (xc / zc) * f, y: H / 2 - (yc / zc) * f, depth: zc, scale: f / zc };
    },
    /** 方向（方位角、仰角）投到屏幕；用来摆方向空间里的东西。 */
    projectDir(az, el) {
      const d = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
      const zc = d[0] * F[0] + d[1] * F[1] + d[2] * F[2];
      if (zc <= 0.01) return null;
      const xc = d[0] * R[0] + d[1] * R[1] + d[2] * R[2];
      const yc = d[0] * U[0] + d[1] * U[1] + d[2] * U[2];
      return { x: W / 2 + (xc / zc) * f, y: H / 2 - (yc / zc) * f };
    },
  };
}

// ---------------------------------------------------------------- 各部件的时间曲线
export function boatAt(t) {
  return {
    x: BOAT.x0 + BOAT.speed * t,
    z: BOAT.z,
    bob: 0.07 * Math.sin(t * 2.3) + 0.03 * Math.sin(t * 5.1 + 1),
    roll: 0.025 * Math.sin(t * 1.9 + 0.4),
    // 摇橹三个姿势，每 0.3 秒换一个，不在姿势之间过渡
    pose: Math.floor(t / 0.3) % 4 === 3 ? 1 : Math.floor(t / 0.3) % 4,
  };
}

/** 纸白吞画面的程度 0..1：进和出各约 0.1 秒，满白不足半秒。 */
export function whiteoutAt(t) {
  const up = smoothstep(BEATS.whiteIn - 0.14, BEATS.whiteIn + 0.05, t);
  const down = 1 - smoothstep(BEATS.whiteOut - 0.04, BEATS.whiteOut + 0.12, t);
  return clamp(Math.min(up, down), 0, 1);
}

export const BIRD_COUNT = 9;
/** 一群海鸟从鲲背上起飞，朝太阳那边飞；翅膀只在三个固定姿势间切换。 */
export function birdsAt(t) {
  if (t < BEATS.birds[0]) return [];
  const out = [];
  for (let i = 0; i < BIRD_COUNT; i++) {
    const lag = i * 0.11;
    const u = Math.max(0, t - BEATS.birds[0] - lag);
    const x0 = 14 + i * 3.1 + (i % 3) * 1.3;
    const up = u < 0.35 ? 0 : 1;
    out.push({
      x: x0 - 4.1 * u - 0.35 * u * u,
      y: KUN.height * 0.92 + 3.2 * u - 0.12 * u * u - 0.6 * (i % 3),
      z: KUN.z - 3 - (i % 4) * 1.4,
      wing: up === 0 ? 3 : (Math.floor((t * 30 + i * 2) / 3) % 3),
    });
  }
  return out;
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Math.max(0, Number.isFinite(frame) ? Math.floor(frame) : 0);
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = f / NATIVE_FPS;

  const cam = cameraAt(t);
  const carveP = easeInOutSine(clamp((t - BEATS.carve[0]) / (BEATS.carve[1] - BEATS.carve[0]), 0, 1));
  const plateAmt = clamp((t - BEATS.plate[0]) / (BEATS.plate[1] - BEATS.plate[0]), 0, 1);

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      camera: cam,
      // 纸的呼吸按固定频率跳，与输出帧率无关
      printIdx: Math.floor(t * params.flickerHz),
      sky: {
        front: -0.01 + carveP * (BEATS.carveTop + 0.01),
        stars: 1 - smoothstep(BEATS.starsGone[0], BEATS.starsGone[1], t),
        warm: smoothstep(BEATS.warm[0], BEATS.warm[1], t),
        sunEl: lerp(SUN.el0, SUN.el1, easeInOutSine(clamp((t - BEATS.sunUp[0]) / (BEATS.sunUp[1] - BEATS.sunUp[0]), 0, 1))),
      },
      kunRise: easeInOutSine(clamp((t - BEATS.kunRise[0]) / (BEATS.kunRise[1] - BEATS.kunRise[0]), 0, 1)),
      runnels: smoothstep(BEATS.kunRise[0] + 0.3, BEATS.kunRise[1], t) * (1 - smoothstep(BEATS.kunRise[1] + 0.4, BEATS.kunRise[1] + 2.2, t)),
      spout: clamp((t - BEATS.spout[0]) / (BEATS.spout[1] - BEATS.spout[0]), 0, 1),
      whiteout: whiteoutAt(t),
      boat: boatAt(t),
      birds: birdsAt(t),
      plate: { amt: plateAmt, on: plateAmt > 0 },
      params,
    },
  };
}
