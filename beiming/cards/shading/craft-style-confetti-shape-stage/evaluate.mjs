// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 memphis-diorama 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/memphis-diorama/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams, stageOf } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInCubic, easeInOutSine, easeOutCubic, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

// 彩屑几何舞台 · 数据侧：一座北冥小渔港的沙盘。
// 夜里窗灯亮着、渔船挂灯在海上往回走；钟楼一蹲一弹，天光从它脚下一圈圈铺开，
// 圈到哪里哪里就天亮、灯灭、海鸥起飞；五条船按拍靠岸，远处鲲浮上来喷一口水，画框收回。

export const NATIVE_FPS = 60;
export const DURATION_SEC = 10;
export const GRAIN_FPS = 12; // 画框边缘的颗粒一拍五（60 fps 下每秒换 12 次），全片只有它不是一拍一
export const BEAT = 0.625; // 96 BPM，一小节 2.5 秒
export const beatAt = (n) => 0.625 + n * BEAT;

/** 渲染器给了交付帧率就跟着它走，否则按本卡原生 60 fps 换算时间。 */
export function rateOf(ctx) {
  const f = Number(ctx?.fps);
  return Number.isFinite(f) && f > 0 ? f : NATIVE_FPS;
}

// —— 沙盘布局（世界单位约等于米；x 朝东，z 朝南，y 朝上；海在北边） ——
export const SEA_Y = -0.6;
export const COAST_Z = -4.5;
export const DECK_Y = 0.06;
export const QUAY = Object.freeze({ z0: COAST_Z, z1: -1.3 });
export const LANE = Object.freeze({ z0: 3.5, z1: 6.2 });
export const PLAZA = Object.freeze({ x: 0, z: 1, r: 3.2, h: 0.14 });
export const TOWER = Object.freeze({ x: 0, z: 1, half: 1.35, shaft: 4.4, belfry: 6.3, cornice: 6.7, apex: 9.2 });
export const ISLET = Object.freeze({ x: -19, z: -11, r: 2.8, top: 0.5 });
export const PIERS = Object.freeze([
  Object.freeze({ x0: -12.2, x1: -9.8, z0: -14, z1: COAST_Z }),
  Object.freeze({ x0: 5.8, x1: 8.2, z0: -12.5, z1: COAST_Z }),
]);

// 两排各三栋，中间空出钟楼广场
const houseX0 = (i) => (i < 3 ? -19.6 + i * 5.6 : 3.8 + (i - 3) * 5.6);
export const HOUSES = Object.freeze([3.4, 4.2, 3.6, 4.4, 3.2, 4.0].map((h, i) => Object.freeze({
  i,
  x0: houseX0(i),
  x1: houseX0(i) + 4.6,
  z0: -1.0,
  z1: 3.0,
  h,
  ridge: h + 1.8,
  chimney: i === 1 || i === 3,
})));

export const LAMPS = Object.freeze([-20.1, -14.5, -8.9, 8.9, 14.5, 20.1].map((x, i) => Object.freeze({ i, x, z: 6.55, h: 2.6 })));

export const FIELDS = Object.freeze([
  Object.freeze({ x0: -18, x1: -9.6, z0: 11, z1: 16, kind: 'rows', hue: 0 }),
  Object.freeze({ x0: 6.5, x1: 14.5, z0: 12, z1: 17, kind: 'rows', hue: 1 }),
  Object.freeze({ x0: -18, x1: -6, z0: 17, z1: 22, kind: 'zigzag', hue: 2 }),
]);

// 五种树冠轮流用：圆团、云朵、蛋形、三层塔、柱形
export const TREES = Object.freeze([
  [-22, 1, 'round', 0, 1.0], [-20.5, 8.5, 'cloud', 3, 1.0], [21, 1.5, 'egg', 1, 0.95],
  [20.5, 8.5, 'column', 4, 1.0], [-7, 9.2, 'tiers', 0, 1.05], [7, 9.2, 'round', 2, 0.95],
  [-12, 8.6, 'egg', 5, 0.9], [12.5, 8.8, 'cloud', 1, 1.0], [-3.6, 16, 'round', 3, 1.0],
  [3.6, 16.5, 'column', 4, 0.95], [17.5, 14, 'tiers', 5, 1.0], [-22, 15, 'round', 2, 1.0],
  [24.5, 5, 'egg', 0, 1.0], [-24.5, 6, 'cloud', 3, 1.0], [0, 10.5, 'cloud', 1, 1.1], [10, 20, 'round', 4, 1.0],
].map(([x, z, shape, hue, s], i) => Object.freeze({ i, x, z, shape, hue, s, phase: hash1d(i, 61) * TAU })));

// —— 钟楼：先蹲（预备），落在小节重拍上弹起，弹起那一刻天光开始铺 ——
export const SPRING_AT = beatAt(4); // 3.125 s
export const SQUAT_AT = SPRING_AT - 0.55;
export const SQUAT_DEPTH = 0.24;

export function towerSquash(t) {
  let sy = 1;
  let bell = 0;
  if (t >= SQUAT_AT && t < SPRING_AT) {
    sy = 1 - SQUAT_DEPTH * smoothstep(SQUAT_AT, SPRING_AT, t);
  } else if (t >= SPRING_AT) {
    const k = t - SPRING_AT;
    sy = 1 - SQUAT_DEPTH * Math.exp(-5 * k) * Math.cos(15 * k);
    bell = 0.55 * Math.exp(-1.1 * k) * Math.sin(10 * k);
  }
  return { sy, sxz: 1 + 0.45 * (1 - sy), bell };
}

// —— 天光圈：从钟楼脚下铺开，先加速 0.3 秒，然后匀速 30 单位/秒 ——
export const WAVE_SPEED = 30;
export function waveRadius(t) {
  const k = t - SPRING_AT;
  if (k <= 0) return 0;
  return k < 0.3 ? 50 * k * k : WAVE_SPEED * (k - 0.15);
}
/** 天光圈走到离钟楼 d 远的地方是哪一刻（waveRadius 的反函数）。 */
export function ringReachTime(d) {
  if (d <= 4.5) return SPRING_AT + Math.sqrt(Math.max(0, d) / 50);
  return SPRING_AT + d / WAVE_SPEED + 0.15;
}
export const distToTower = (x, z) => Math.hypot(x - TOWER.x, z - TOWER.z);

// —— 画框：从中心长开，结尾收回；字跟着画框淡入淡出，位置不动 ——
export const OPEN_END = 1.25;
export const CLOSE_AT = 9.5;
export function frameOpen(t) {
  if (t < OPEN_END) return 1 - (1 - clamp(t / OPEN_END, 0, 1)) ** 3;
  if (t > CLOSE_AT) return 1 - easeInCubic(clamp((t - CLOSE_AT) / (DURATION_SEC - CLOSE_AT), 0, 1));
  return 1;
}
export const typeAlpha = (t) => smoothstep(0.55, 1.35, t) * (1 - smoothstep(9.35, 9.8, t));

// —— 第二行字：每句至少停 1.8 秒，换句时旧句 0.4 秒淡出、新句 0.4 秒淡入 ——
export const CAPTIONS = Object.freeze([
  Object.freeze({ text: '钟未醒', t0: 0, t1: 4.3 }),
  Object.freeze({ text: '钟醒', t0: 4.3, t1: 7.65 }),
  Object.freeze({ text: '远航已回', t0: 7.65, t1: DURATION_SEC }),
]);
export const XFADE = 0.4;
export function captionsAt(t) {
  const out = [];
  CAPTIONS.forEach((c, i) => {
    const fadeIn = i === 0 ? 1 : smoothstep(c.t0, c.t0 + XFADE, t);
    const fadeOut = i === CAPTIONS.length - 1 ? 1 : 1 - smoothstep(c.t1 - XFADE, c.t1, t);
    const a = Math.min(fadeIn, fadeOut);
    if (a > 0.001) out.push({ text: c.text, alpha: a });
  });
  return out;
}

/** 第三行的钟点：05:12 起，每三分之一秒走一分钟。 */
export const clockAt = (t) => ({ h: 5, m: 12 + Math.floor(clamp(t, 0, DURATION_SEC - 1e-6) * 3) });

// —— 渔船：从远海往回走，最后一段刹住，一拍一条靠岸 ——
const SOUTH = Math.PI / 2;
export const BOATS = Object.freeze([
  { from: [16, -58], berth: [9.45, -10.2], head: SOUTH, dock: beatAt(7) },
  { from: [-20, -60], berth: [-13.45, -11], head: SOUTH, dock: beatAt(8) },
  { from: [2, -62], berth: [-1.5, -8.2], head: SOUTH, dock: beatAt(9) },
  { from: [-6, -64], berth: [-8.55, -9.4], head: SOUTH, dock: beatAt(10) },
  { from: [8, -60], berth: [4.55, -8], head: SOUTH, dock: beatAt(11) },
].map((b, i) => {
  const ctrl = [b.berth[0] - 10 * Math.cos(b.head), b.berth[1] - 10 * Math.sin(b.head)];
  return Object.freeze({ ...b, i, ctrl, phase: hash1d(i, 211) * TAU });
}));

function bezier(b, u) {
  const a = (1 - u) * (1 - u);
  const m = 2 * u * (1 - u);
  const c = u * u;
  return [a * b.from[0] + m * b.ctrl[0] + c * b.berth[0], a * b.from[1] + m * b.ctrl[1] + c * b.berth[1]];
}

/** 一条船在时刻 t 的位置、船头朝向和起伏；靠岸之后位置和朝向不再变，只剩点头和轻晃。 */
export function boatPose(b, t) {
  const s = clamp(t / b.dock, 0, 1);
  const u = 1 - (1 - s) * (1 - s);
  const [x, z] = bezier(b, u);
  let yaw = b.head;
  if (s < 1) {
    const [x2, z2] = bezier(b, Math.min(1, u + 0.01));
    const [x1, z1] = bezier(b, Math.max(0, u - 0.01));
    yaw = Math.atan2(z2 - z1, x2 - x1);
  }
  const k = t - b.dock;
  const nod = k > 0 ? -0.16 * Math.exp(-4 * k) * Math.sin(9 * k) : 0;
  return {
    x,
    z,
    yaw,
    y: SEA_Y + 0.05 * Math.sin(2.1 * t + b.phase) + nod,
    speed: s < 1 ? 2 * (1 - s) : 0,
    docked: t >= b.dock,
  };
}
export const dockedCount = (t) => BOATS.filter((b) => b.dock <= t).length;

// —— 鲲：天亮之后在远海浮上来，喷一口水，甩尾沉下去 ——
export const KUN = Object.freeze({ x: -1, z: -17, head: Math.atan2(-0.4, -1), rise0: 5.8, spout0: 6.45, tail0: 7.35, gone: 8.4 });
export function kunAt(t) {
  const rise = smoothstep(KUN.rise0, KUN.rise0 + 0.7, t) * (1 - smoothstep(KUN.tail0 + 0.1, KUN.gone - 0.2, t));
  const tail = smoothstep(KUN.tail0, KUN.tail0 + 0.45, t) * (1 - smoothstep(KUN.gone - 0.45, KUN.gone, t));
  const travel = 1.1 * clamp(t - KUN.rise0, 0, KUN.gone - KUN.rise0);
  return {
    x: KUN.x + Math.cos(KUN.head) * travel,
    z: KUN.z + Math.sin(KUN.head) * travel,
    head: KUN.head,
    rise,
    tail,
    spout: clamp((t - KUN.spout0) / 1.2, 0, 1),
    age: t - KUN.rise0,
  };
}

// —— 海鸥：夜里蹲在屋脊上，天光圈一到就起飞，绕着港口盘旋 ——
export const GULL_ROOSTS = Object.freeze([1, 3, 4, 5].map((hi, i) => {
  const hs = HOUSES[hi];
  const x = lerp(hs.x0, hs.x1, 0.3 + 0.4 * hash1d(i, 7));
  return Object.freeze({ i, x, y: hs.ridge + 0.12, z: (hs.z0 + hs.z1) / 2, lift: ringReachTime(distToTower(x, (hs.z0 + hs.z1) / 2)) });
}));
export function gullPose(g, t) {
  const k = t - g.lift;
  const orbit = (tt) => {
    const a = g.i * 1.7 + 0.85 * tt;
    const r = 6.5 + 1.4 * g.i;
    return [r * Math.cos(a), 7.2 + 0.7 * g.i + 0.5 * Math.sin(1.3 * tt + g.i), -6 + 0.7 * r * Math.sin(a)];
  };
  if (k <= 0) return { x: g.x, y: g.y, z: g.z, flap: 0, perched: true };
  const hop = [g.x, g.y + 2.2 * easeOutCubic(clamp(k / 0.6, 0, 1)), g.z];
  const o = orbit(t);
  const w = smoothstep(0.25, 1.8, k);
  return {
    x: lerp(hop[0], o[0], w),
    y: lerp(hop[1], o[1], w),
    z: lerp(hop[2], o[2], w),
    flap: Math.sin(15 * t + 2 * g.i),
    perched: false,
  };
}

// —— 远处的人：很小，只走路 ——
export const WALKERS = Object.freeze([
  Object.freeze({ i: 0, x0: -18, z: -2.45, speed: 0.85 }),
  Object.freeze({ i: 1, x0: 14, z: 4.6, speed: -0.7 }),
  Object.freeze({ i: 2, x0: 3, z: -2.95, speed: -0.6 }),
]);
export const walkerAt = (w, t) => ({ x: w.x0 + w.speed * t, z: w.z, stride: Math.sin(9 * t + w.i * 2), dir: Math.sign(w.speed) });

// —— 烟：从烟囱口长出来，飘高后缩没，不是突然出现或消失 ——
export function smokeAt(t) {
  const out = [];
  for (const hs of HOUSES) {
    if (!hs.chimney) continue;
    const cx = hs.x1 - 0.98;
    for (let k = 0; k < 5; k++) {
      const age = ((t + k * 0.44 + hs.i * 0.3) % 2.2) / 2.2;
      out.push({ x: cx + 1.6 * age * age, y: hs.ridge + 0.5 + 2.6 * age, z: 2.0 - 0.6 * age, r: 0.62 * Math.sin(Math.PI * age) + 0.02 });
    }
  }
  return out;
}

/** 云影：天亮后从西南飘向东北，只是地上的一块硬边紫影。 */
export const cloudAt = (t) => {
  const u = clamp((t - 3) / 7, 0, 1);
  return { x: lerp(-32, 22, u), z: lerp(20, -4, u) };
};

// —— 机位：从西南高位三分之四俯视，缓慢环绕约 10° 加轻推，速度两头放缓 ——
export const PITCH_DEG = 37;
export const FOV_DEG = 30;
export function cameraAt(t) {
  const u = easeInOutSine(clamp(t / DURATION_SEC, 0, 1));
  return {
    tx: -2.5 + 0.8 * u,
    tz: -3.5 - 0.5 * u,
    yaw: -0.8 + 0.18 * u,
    pitch: (PITCH_DEG * Math.PI) / 180,
    dist: 67 - 2 * u,
    fov: FOV_DEG,
  };
}

/** 纯函数：按帧号给出这一帧所有会动的东西。 */
export function evaluate(ctx, params = {}, f = 0, _dt = 0) {
  const p = resolveStyleParams(card, params);
  const fps = rateOf(ctx);
  const frame = Number.isFinite(f) ? f : 0;
  const t = clamp(frame / fps, 0, DURATION_SEC);
  const stage = stageOf(t, DURATION_SEC);
  const docked = dockedCount(t);
  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/confetti-shape-stage', fps: NATIVE_FPS }),
      frame,
      t,
      u: stage.u,
      act: stage.act,
      actName: stage.name,
      params: p,
      cam: cameraAt(t),
      open: frameOpen(t),
      type: typeAlpha(t),
      grainStep: Math.floor(t * GRAIN_FPS + 1e-9),
      squash: towerSquash(t),
      wave: { r: waveRadius(t), x: TOWER.x, z: TOWER.z },
      boats: BOATS.map((b) => boatPose(b, t)),
      docked,
      atSea: BOATS.length - docked,
      kun: kunAt(t),
      gulls: GULL_ROOSTS.map((g) => gullPose(g, t)),
      walkers: WALKERS.map((w) => walkerAt(w, t)),
      smoke: smokeAt(t),
      cloud: cloudAt(t),
      captions: captionsAt(t),
      clock: clockAt(t),
    },
  };
}
