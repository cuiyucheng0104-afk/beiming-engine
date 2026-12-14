// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 shadow-puppet 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/shadow-puppet/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 关节皮偶幕：数据侧。北冥夜海的一出皮偶戏——幕后先亮一盏油灯，渔人立在小船上垂钓；钓线两沉，鲲从灯前被按上幕布，
// 渔人惊退、定住亮相；灯一盏盏添亮，鲲被揭离幕布，鹏在同一处按上、振翅升空；镜头退回观众席，一块镂出「北冥」的皮牌按上幕布。
// 时间全由 24 fps 帧号算出。皮偶只在铆钉处转动、整片平移，或整片按上、揭下、替换；挂着的小件预先按固定步长模拟。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams, stageOf } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, lerp, smoothstep, valueNoise2d } from '../../_style-lib/noise.mjs';

export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const FRAME_ASPECT = 16 / 9;
/** 幕布：宽 1600、高 900 单位，原点在幕心，y 朝下。 */
export const CLOTH = Object.freeze({ halfW: 800, halfH: 450 });
const TAU = Math.PI * 2;

// ---------------------------------------------------------------- 2D 仿射（与画布 setTransform 同序：a b c d e f）

export const affine = (x, y, rot = 0, s = 1) => {
  const c = Math.cos(rot) * s;
  const n = Math.sin(rot) * s;
  return [c, n, -n, c, x, y];
};
export const compose = (A, B) => [
  A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1],
  A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3],
  A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5],
];
export const applyM = (M, x, y) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]];
const invRigid = (M) => {
  const det = M[0] * M[3] - M[1] * M[2];
  const a = M[3] / det, b = -M[1] / det, c = -M[2] / det, d = M[0] / det;
  return [a, b, c, d, -(a * M[4] + c * M[5]), -(b * M[4] + d * M[5])];
};

/** 关键帧轨道：[时刻, 值…]，段内 easeInOutCubic，两端速度为零。 */
function track(keys, t) {
  if (t <= keys[0][0]) return keys[0].slice(1);
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (t <= b[0]) {
      const e = easeInOutCubic((t - a[0]) / (b[0] - a[0]));
      return a.slice(1).map((v, j) => lerp(v, b[j + 1], e));
    }
  }
  return keys[keys.length - 1].slice(1);
}

// ---------------------------------------------------------------- 灯

/** 幕后油灯：位置（幕布坐标）与点亮时刻。默认点前四盏，第五盏只在 lampCount = 5 时亮。 */
export const LAMPS = Object.freeze([
  Object.freeze({ x: 250, y: -150, at: 0.35 }),
  Object.freeze({ x: -430, y: -250, at: 4.15 }),
  Object.freeze({ x: 540, y: -300, at: 4.95 }),
  Object.freeze({ x: -60, y: -330, at: 6.3 }),
  Object.freeze({ x: 120, y: 150, at: 7.1 }),
]);
/** 点灯：0.08 s 冲到 1.45 倍，再用 0.34 s 落回 1。 */
export const FLARE = Object.freeze({ rise: 0.08, settle: 0.34, peak: 1.45 });
/** 曝光 = 基数 / (亮着的灯)^0.6，灯越多越亮但增长放缓。 */
export const EXPO_BASE = 0.95;
export const EXPO_POWER = 0.6;

export function lampLevel(t, at) {
  if (t <= at) return 0;
  const r = at + FLARE.rise;
  if (t < r) return FLARE.peak * smoothstep(at, r, t);
  return 1 + (FLARE.peak - 1) * (1 - smoothstep(r, r + FLARE.settle, t));
}
/** 火苗抖动：约 7 Hz 的值噪声 ±4 % 加一条 19 Hz 的细正弦 ±1.2 %。 */
export function lampFlicker(t, k) {
  return 1 + 0.04 * (2 * valueNoise2d(t * 7.1, k * 5.3 + 0.5, 911) - 1) + 0.012 * Math.sin(TAU * 19 * t + k * 1.7);
}

// ---------------------------------------------------------------- 相机

// [时刻, x, y, 横跨幕布单位数]：观众席 → 推过台框到渔人 → 拉开看水面 → 锁定 → 跟鹏上摇 → 退回观众席。
export const CAMERA_KEYS = Object.freeze([
  Object.freeze([0.0, 0, 60, 2300]),
  Object.freeze([1.0, 0, 60, 2300]),
  Object.freeze([2.5, -170, 85, 1180]),
  Object.freeze([3.3, -130, 95, 1130]),
  Object.freeze([4.0, 20, 25, 1500]),
  Object.freeze([6.3, 20, 25, 1500]),
  Object.freeze([7.5, 170, -95, 1240]),
  Object.freeze([8.9, 0, 66, 2300]),
  Object.freeze([10.0, 0, 64, 2340]),
]);
/** 鲲贴上幕布那一下鼓点，镜头猛推约 5 帧。 */
export const CRASH = Object.freeze({ at: 4.15, depth: 0.14, lead: 0.084, decay: 0.07 });

export function crashPulse(t) {
  const d = t - CRASH.at;
  if (d < -CRASH.lead || d > 0.45) return 0;
  return d < 0 ? smoothstep(-CRASH.lead, 0, d) : Math.exp(-d / CRASH.decay);
}

export function cameraAt(t) {
  const keys = CAMERA_KEYS;
  const tc = clamp(t, keys[0][0], keys[keys.length - 1][0]);
  let k = 0;
  while (k < keys.length - 2 && tc > keys[k + 1][0]) k++;
  const a = keys[k];
  const b = keys[k + 1];
  const e = easeInOutCubic(clamp((tc - a[0]) / (b[0] - a[0]), 0, 1));
  // 推拉按跨度的对数插值，画面放大速度才均匀。
  const span = Math.exp(lerp(Math.log(a[3]), Math.log(b[3]), e)) * (1 - CRASH.depth * crashPulse(t));
  return { x: lerp(a[1], b[1], e), y: lerp(a[2], b[2], e), span };
}

/** 画面在幕布坐标里看到的矩形。 */
export function viewRect(cam, aspect = FRAME_ASPECT) {
  const hw = cam.span / 2;
  const hh = cam.span / aspect / 2;
  return { x0: cam.x - hw, x1: cam.x + hw, y0: cam.y - hh, y1: cam.y + hh };
}

// ---------------------------------------------------------------- 渔人与船（一只皮偶，船和人由同一组杆撑着）

/** 定住亮相：鲲贴上幕布后渔人惊退，在 4.4–5.4 s 停住，只有挂件还在晃。 */
export const FREEZE = Object.freeze({ from: 4.4, to: 5.4 });
/** 皮偶时钟：定住时停表，之后接着走（挂件用真实时间，所以停表一刻它们被甩起来）。 */
export function puppetClock(t) {
  if (t < FREEZE.from) return t;
  if (t < FREEZE.to) return FREEZE.from;
  return t - (FREEZE.to - FREEZE.from);
}

export const BOAT = Object.freeze({ x: -250, y: 262, bobHz: 0.42, joltAt: 4.15 });
export const FISHER = Object.freeze({
  hip: Object.freeze([-50, -10]),
  torsoLen: 118,
  shoulderNear: Object.freeze([8, -103]),
  shoulderFar: Object.freeze([-6, -106]),
  upperArm: 64,
  foreArm: 56,
  gripGap: 44,
  rodLen: 380,
  lineLen: 205,
  polePivot: Object.freeze([214, -146]),
  lanternLen: 34,
  /** 整只渔人皮偶按这个比例挂上幕布（骨架尺寸是原大）。 */
  scale: 1.25,
});

// 姿态关键帧（皮偶时钟）：[τ, 躯干前倾, 头低, 后手握点 x, y（躯干局部）, 鱼竿相对躯干的角]。
// 负的前倾 = 往后仰；负的头角 = 抬头（昂首是决心，低头是哀愁）。
export const FISHER_KEYS = Object.freeze([
  Object.freeze([0.0, 0.06, 0.16, 49, -46, -0.55]),
  Object.freeze([2.55, 0.06, 0.16, 49, -46, -0.55]),
  Object.freeze([2.75, 0.16, 0.24, 59, -38, -0.3]),
  Object.freeze([3.0, 0.1, 0.2, 54, -44, -0.42]),
  Object.freeze([3.2, 0.18, 0.26, 61, -36, -0.26]),
  Object.freeze([3.6, 0.02, 0.1, 44, -56, -0.62]),
  Object.freeze([4.15, 0.02, 0.1, 44, -56, -0.62]),
  Object.freeze([4.28, -0.22, -0.32, 28, -77, -1.05]),
  Object.freeze([4.4, -0.2, -0.3, 28, -75, -1.0]),
  Object.freeze([4.9, 0.0, 0.05, 46, -51, -0.7]),
  Object.freeze([5.6, -0.04, 0.02, 46, -51, -0.72]),
  Object.freeze([6.2, -0.12, -0.42, 44, -59, -0.85]),
  Object.freeze([9.0, -0.12, -0.4, 44, -59, -0.85]),
]);

/** 两段反向求解：肩 S 到手 P，肘往下弯。返回肘与手（够不着时手停在伸直处）。 */
export function solveArm(S, P, a, b) {
  const dx = P[0] - S[0];
  const dy = P[1] - S[1];
  const d = clamp(Math.hypot(dx, dy), Math.abs(a - b) + 1e-6, a + b - 1e-6);
  const base = Math.atan2(dy, dx);
  const A = Math.acos(clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1));
  const elbow = [S[0] + a * Math.cos(base + A), S[1] + a * Math.sin(base + A)];
  const fore = Math.atan2(P[1] - elbow[1], P[0] - elbow[0]);
  const hand = [elbow[0] + b * Math.cos(fore), elbow[1] + b * Math.sin(fore)];
  return { shoulder: [...S], elbow, hand, upperRot: base + A, foreRot: fore };
}

function boatPose(tau) {
  const ph = TAU * BOAT.bobHz * tau;
  const d = tau - BOAT.joltAt;
  const jolt = d > 0 ? Math.sin(TAU * 1.6 * d) * Math.exp(-d / 0.5) : 0;
  return {
    x: BOAT.x + 10 * Math.sin(0.31 * tau),
    y: BOAT.y + 5 * Math.sin(ph) + 6 * jolt,
    rot: 0.035 * Math.sin(ph + 0.9) - 0.07 * jolt,
  };
}

/** 不含手抖的渔人骨架（世界坐标里的每片皮的 [x, y, 转角]）。 */
export function fisherRig(tau) {
  const [lean0, head0, gx, gy, rodRel] = track(FISHER_KEYS, tau);
  const breath = Math.sin(TAU * 0.33 * tau);
  const lean = lean0 + 0.012 * breath;
  const head = head0 + 0.02 * Math.sin(TAU * 0.33 * tau - 0.8);
  const boat = boatPose(tau);
  const boatM = affine(boat.x, boat.y, boat.rot);
  const hip = applyM(boatM, ...FISHER.hip);
  const torsoRot = boat.rot + lean;
  const torsoM = affine(hip[0], hip[1], torsoRot);
  const neck = applyM(torsoM, 0, -FISHER.torsoLen);
  const rodRot = torsoRot + rodRel;
  const grip = applyM(torsoM, gx, gy);
  const front = [grip[0] + FISHER.gripGap * Math.cos(rodRot), grip[1] + FISHER.gripGap * Math.sin(rodRot)];
  const far = solveArm(applyM(torsoM, ...FISHER.shoulderFar), grip, FISHER.upperArm, FISHER.foreArm);
  const near = solveArm(applyM(torsoM, ...FISHER.shoulderNear), front, FISHER.upperArm, FISHER.foreArm);
  const tip = [grip[0] + FISHER.rodLen * Math.cos(rodRot), grip[1] + FISHER.rodLen * Math.sin(rodRot)];
  return {
    pose: { lean: lean0, head: head0, gx, gy, rod: rodRel },
    boat: [boat.x, boat.y, boat.rot],
    hip,
    torso: [hip[0], hip[1], torsoRot],
    skirt: [hip[0], hip[1], boat.rot + 0.3 * lean],
    head: [neck[0], neck[1], torsoRot + head],
    neck,
    far,
    near,
    grip,
    front,
    rod: [grip[0], grip[1], rodRot],
    tip,
    lanternPivot: applyM(boatM, ...FISHER.polePivot),
  };
}

// ---------------------------------------------------------------- 鲲：按上幕布、浮起、揭离

export const KUN = Object.freeze({
  x: 230, yIn: 292, yUp: 215,
  pressFrom: 3.6, pressTo: 4.15, riseTo: 5.5,
  liftFrom: 5.55, liftTo: 6.45,
  tailRivet: Object.freeze([215, -2]),
  finRivet: Object.freeze([-118, 40]),
  arriveScale: 2.4, arriveBlur: 26, leaveScale: 1.85, leaveBlur: 24,
});

/** 按上：先大而虚、半透明，越贴近幕布越快，到点一下贴实。 */
export function pressOn(t, from, to, scale0, blur0) {
  const e = clamp((t - from) / (to - from), 0, 1);
  const far = 1 - e * e;
  return { scale: 1 + (scale0 - 1) * far, blur: blur0 * far, alpha: 0.3 + 0.7 * e };
}
/** 揭下：越揭越大、越虚、越淡。 */
export function liftOff(t, from, to, scale1, blur1) {
  const q = clamp((t - from) / (to - from), 0, 1);
  return { scale: 1 + (scale1 - 1) * q ** 1.5, blur: blur1 * q, alpha: 1 - q ** 1.3 };
}

export function kunState(t) {
  const visible = t >= KUN.pressFrom && t < KUN.liftTo;
  const rise = easeInOutCubic(smoothstep(KUN.pressTo, KUN.riseTo, t));
  const x = KUN.x + 10 * rise;
  const y = lerp(KUN.yIn, KUN.yUp, rise) + 4 * Math.sin(TAU * 0.5 * t) * rise;
  const rot = -0.05 * rise + 0.02 * Math.sin(TAU * 0.4 * t);
  const look = t < KUN.liftFrom
    ? pressOn(t, KUN.pressFrom, KUN.pressTo, KUN.arriveScale, KUN.arriveBlur)
    : liftOff(t, KUN.liftFrom, KUN.liftTo, KUN.leaveScale, KUN.leaveBlur);
  const bodyM = affine(x, y, rot);
  const tailAng = 0.3 * Math.sin(TAU * 0.85 * t);
  const finAng = 0.35 * Math.sin(TAU * 0.85 * t + 1.3);
  const tailAt = applyM(bodyM, ...KUN.tailRivet);
  const finAt = applyM(bodyM, ...KUN.finRivet);
  return {
    visible,
    anchor: [x, y],
    body: [x, y, rot],
    tail: [tailAt[0], tailAt[1], rot + tailAng],
    fin: [finAt[0], finAt[1], rot + finAng],
    ...look,
  };
}

// ---------------------------------------------------------------- 鹏：同一处按上、振翅、升空

export const PENG = Object.freeze({
  pressFrom: 5.85, pressTo: 6.3, flyTo: 8.8,
  start: Object.freeze([232, 178]), ctrl: Object.freeze([290, -40]), end: Object.freeze([460, -210]),
  wingRivet: Object.freeze([-6, -30]), farWingRivet: Object.freeze([4, -34]),
  flapHz: 1.4,
  tailBase: Object.freeze([-150, 8]),
  plumeSeg: 52, plumeCount: 2, plumeLinks: 3,
  arriveScale: 2.3, arriveBlur: 24,
});

const bez2 = (p0, p1, p2, s) => [
  (1 - s) ** 2 * p0[0] + 2 * s * (1 - s) * p1[0] + s * s * p2[0],
  (1 - s) ** 2 * p0[1] + 2 * s * (1 - s) * p1[1] + s * s * p2[1],
];

/** 鹏身体（不含手抖）：贝塞尔航线，爬升时头往上仰，到点后悬停轻颠。 */
export function pengBody(t) {
  const u = smoothstep(PENG.pressTo, PENG.flyTo, t);
  const [x, y0] = bez2(PENG.start, PENG.ctrl, PENG.end, u);
  const hover = smoothstep(PENG.flyTo - 0.4, PENG.flyTo + 0.4, t);
  const y = y0 + 8 * Math.sin(TAU * 0.5 * (t - PENG.flyTo)) * hover;
  const rot = -0.1 - 0.34 * Math.sin(Math.PI * u);
  return { x, y, rot };
}

function flapAmp(t) {
  const fly = smoothstep(PENG.pressTo - 0.1, PENG.pressTo + 0.2, t) * (1 - smoothstep(PENG.flyTo - 0.3, PENG.flyTo + 0.3, t));
  return 0.22 + 0.42 * fly;
}

// ---------------------------------------------------------------- 挂件预模拟（120 Hz，从静止起算，与参数无关）

export const SIM_HZ = 120;
const SIM_N = Math.ceil(DURATION_SEC * SIM_HZ) + 2;
const GRAV = 2600;

/** 吊点做加速运动的单摆：θ 从竖直向下量起，往 +x 为正。 */
function simulatePendulum(pivotAt, len, theta0, damp, maxAngle = Math.PI) {
  const out = new Float64Array(SIM_N);
  const h = 1 / SIM_HZ;
  let th = theta0;
  let om = 0;
  for (let i = 0; i < SIM_N; i++) {
    out[i] = th;
    const t = i * h;
    const p0 = pivotAt(t - h);
    const p1 = pivotAt(t);
    const p2 = pivotAt(t + h);
    const ax = (p2[0] - 2 * p1[0] + p0[0]) / (h * h);
    const ay = (p2[1] - 2 * p1[1] + p0[1]) / (h * h);
    const sub = 4;
    const dt = h / sub;
    for (let k = 0; k < sub; k++) {
      const alpha = -((GRAV + ay) * Math.sin(th) + ax * Math.cos(th)) / len - damp * om;
      om += alpha * dt;
      th += om * dt;
      // 线是软的：甩过限位就当它松了，角度停在限位、速度反弹三成。
      if (Math.abs(th) > maxAngle) {
        th = Math.sign(th) * maxAngle;
        om *= -0.3;
      }
    }
  }
  return out;
}

const sampleTable = (tab, t) => {
  const x = clamp(t, 0, (SIM_N - 1) / SIM_HZ) * SIM_HZ;
  const i = Math.min(SIM_N - 2, Math.floor(x));
  return lerp(tab[i], tab[i + 1], x - i);
};

/** 钓线：吊在竿梢，长 lineLen；船头灯笼：吊在杆头横担上。 */
export const LINE_TABLE = simulatePendulum((t) => fisherRig(puppetClock(Math.max(0, t))).tip, FISHER.lineLen, 0.12, 0.9, 1.15);
export const LANTERN_TABLE = simulatePendulum((t) => fisherRig(puppetClock(Math.max(0, t))).lanternPivot, FISHER.lanternLen, 0.3, 0.55, 1.15);

/** 鹏的两束尾羽：每束 lineLinks 节等长的羽片，用跟随约束的弹簧链模拟，存成鹏身体局部坐标。 */
export const PLUME_REST = Object.freeze([0.26, -0.08]);
export const PLUME_TABLE = (() => {
  const h = 1 / SIM_HZ;
  const n = PENG.plumeLinks;
  const L = PENG.plumeSeg;
  const start = Math.floor(PENG.pressFrom * SIM_HZ);
  const frames = [];
  const bodyM = (t) => {
    const b = pengBody(t);
    return affine(b.x, b.y, b.rot);
  };
  const restPts = (M, k) => {
    const dir = [-Math.cos(PLUME_REST[k]), Math.sin(PLUME_REST[k])];
    return Array.from({ length: n + 1 }, (_, i) => applyM(M, PENG.tailBase[0] + dir[0] * L * i, PENG.tailBase[1] + dir[1] * L * i));
  };
  const chains = PLUME_REST.map((_, k) => {
    const pts = restPts(bodyM(start * h), k);
    return { pts, prev: pts.map((p) => [...p]) };
  });
  for (let i = 0; i < SIM_N; i++) {
    const t = Math.max(i, start) * h;
    const M = bodyM(t);
    const inv = invRigid(M);
    if (i > start) {
      chains.forEach((c, k) => {
        const rest = restPts(M, k);
        c.pts[0] = rest[0];
        c.prev[0] = rest[0];
        for (let j = 1; j <= n; j++) {
          const p = c.pts[j];
          const q = c.prev[j];
          const vx = (p[0] - q[0]) * (1 - 2.2 * h);
          const vy = (p[1] - q[1]) * (1 - 2.2 * h);
          const ax = 70 * (rest[j][0] - p[0]);
          const ay = 70 * (rest[j][1] - p[1]) + 260;
          c.prev[j] = [p[0], p[1]];
          c.pts[j] = [p[0] + vx + ax * h * h, p[1] + vy + ay * h * h];
        }
        // 跟随约束：每节从上一节的端点量出固定长度，羽片不伸缩。
        for (let j = 1; j <= n; j++) {
          const a = c.pts[j - 1];
          const b = c.pts[j];
          const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          c.pts[j] = [a[0] + ((b[0] - a[0]) * L) / d, a[1] + ((b[1] - a[1]) * L) / d];
        }
      });
    }
    frames.push(chains.map((c) => c.pts.map((p) => applyM(inv, p[0], p[1]))));
  }
  return frames;
})();

function samplePlumes(t) {
  const x = clamp(t, 0, (SIM_N - 1) / SIM_HZ) * SIM_HZ;
  const i = Math.min(SIM_N - 2, Math.floor(x));
  const f = x - i;
  // 两帧之间按角度插值，保持每节长度不变。
  return PLUME_TABLE[i].map((chain, k) => {
    const next = PLUME_TABLE[i + 1][k];
    const out = [[...chain[0]]];
    for (let j = 1; j < chain.length; j++) {
      const a0 = Math.atan2(chain[j][1] - chain[j - 1][1], chain[j][0] - chain[j - 1][0]);
      let a1 = Math.atan2(next[j][1] - next[j - 1][1], next[j][0] - next[j - 1][0]);
      if (a1 - a0 > Math.PI) a1 -= TAU;
      if (a0 - a1 > Math.PI) a1 += TAU;
      const a = lerp(a0, a1, f);
      const p = out[j - 1];
      out.push([p[0] + PENG.plumeSeg * Math.cos(a), p[1] + PENG.plumeSeg * Math.sin(a)]);
    }
    return out;
  });
}

export function pengState(t) {
  const visible = t >= PENG.pressFrom;
  const b = pengBody(t);
  const M = affine(b.x, b.y, b.rot);
  const amp = flapAmp(t);
  const ph = TAU * PENG.flapHz * (t - PENG.pressFrom);
  const near = applyM(M, ...PENG.wingRivet);
  const far = applyM(M, ...PENG.farWingRivet);
  return {
    visible,
    anchor: [b.x, b.y],
    body: [b.x, b.y, b.rot],
    wingNear: [near[0], near[1], b.rot - 0.42 + amp * Math.sin(ph)],
    wingFar: [far[0], far[1], b.rot - 0.32 + 0.9 * amp * Math.sin(ph - 0.35)],
    plumes: samplePlumes(t),
    ...pressOn(t, PENG.pressFrom, PENG.pressTo, PENG.arriveScale, PENG.arriveBlur),
  };
}

// ---------------------------------------------------------------- 皮牌

export const PLAQUE = Object.freeze({ x: -330, y: -262, w: 340, h: 136, from: 8.2, to: 8.7, text: '北冥', scale0: 2.2, blur0: 22 });

// ---------------------------------------------------------------- 手抖

/** 紧张时（咬钩、定住亮相）手抖放大到 1.8 倍。 */
export function tension(t) {
  const bite = smoothstep(2.45, 2.6, t) * (1 - smoothstep(3.5, 3.7, t));
  const hold = smoothstep(4.1, 4.2, t) * (1 - smoothstep(5.4, 5.6, t));
  return 1 + 0.8 * Math.max(bite, hold);
}
export const TREMOR_ROT_PER_UNIT = 0.0065;
/** 低频手抖：位移每轴不超过 amp，转角不超过 amp × 0.0065 rad。 */
export function tremor(t, seed, amp) {
  const n = (o) => 2 * valueNoise2d(t * 1.7 + o, seed * 3.1 + 0.37, 577) - 1;
  return { dx: amp * n(0), dy: amp * 0.8 * n(19.3), rot: TREMOR_ROT_PER_UNIT * amp * n(41.7) };
}

// ---------------------------------------------------------------- 求值

const groupOf = (anchor, look, jitter) => ({
  ax: anchor[0], ay: anchor[1],
  dx: jitter.dx, dy: jitter.dy, rot: jitter.rot,
  scale: look.scale, blur: look.blur, alpha: look.alpha,
});
const STEADY = Object.freeze({ scale: 1, blur: 0, alpha: 1 });

export function evaluate(_ctx, params = {}, f = 0, _dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const t = frame / NATIVE_FPS;
  const stage = stageOf(t, DURATION_SEC);
  const tens = tension(t);
  const amp = p.tremorAmp;

  const lamps = LAMPS.map((l, k) => ({
    x: l.x, y: l.y,
    level: k < p.lampCount ? lampLevel(t, l.at) : 0,
    flicker: lampFlicker(t, k),
  }));
  const total = lamps.reduce((s, l) => s + l.level, 0);

  const tau = puppetClock(t);
  const rig = fisherRig(tau);
  const lineAng = sampleTable(LINE_TABLE, t);
  const lanternAng = sampleTable(LANTERN_TABLE, t);
  const kun = kunState(t);
  const peng = pengState(t);
  const plaqueLook = pressOn(t, PLAQUE.from, PLAQUE.to, PLAQUE.scale0, PLAQUE.blur0);

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/hinged-hide-screen', fps: NATIVE_FPS }),
      frame,
      t,
      u: stage.u,
      act: stage.act,
      actName: stage.name,
      params: p,
      cam: cameraAt(t),
      light: { lamps, total, exposure: EXPO_BASE / Math.max(1, total) ** EXPO_POWER },
      waves: { far: 14 * Math.sin(TAU * 0.18 * t), near: -18 * Math.sin(TAU * 0.22 * t + 1) },
      frozen: t >= FREEZE.from && t < FREEZE.to,
      fisher: {
        ...rig,
        lineAng,
        hook: [rig.tip[0] + FISHER.lineLen * Math.sin(lineAng), rig.tip[1] + FISHER.lineLen * Math.cos(lineAng)],
        lanternAng,
        group: groupOf([rig.boat[0], rig.boat[1]], { ...STEADY, scale: FISHER.scale }, tremor(t, 1, amp * tens)),
      },
      kun: { ...kun, group: groupOf(kun.anchor, kun, tremor(t, 2, amp)) },
      peng: { ...peng, group: groupOf(peng.anchor, peng, tremor(t, 3, amp)) },
      plaque: {
        visible: t >= PLAQUE.from,
        body: [PLAQUE.x, PLAQUE.y, 0],
        group: groupOf([PLAQUE.x, PLAQUE.y], plaqueLook, tremor(t, 4, amp * 0.6)),
      },
    },
  };
}
