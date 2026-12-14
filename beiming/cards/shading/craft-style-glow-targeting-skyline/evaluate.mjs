// 来源：本文件参考 肖雄 sy-style-100 固定快照里 08-hud 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/08-hud/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// 霓虹瞄准都市 · 求值侧：一架巡检无人机夜飞北冥港城，激光扫描把楼群扫成点云，瞄准框踩拍追上一只掠过的大鹏并锁定。
// 这里只放纯函数：拍点表、飞行路线、大鹏航迹、扫描脉冲与回波环、瞄准框各档、仪表通电量与读数、故障与后期量。
// 点云生成、逐像素叠加、仪表绘制和屏幕后期都在 comp.mjs。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { vec3 } from '../../_style-lib/math3d.mjs';
import { clamp, easeInOutSine, easeOutCubic, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';

export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
export const BPM = 120;
export const BEAT = 60 / BPM; // 0.5 秒 = 15 帧

const onBeat = (n) => n * BEAT;

/** 全片拍点（秒），全部落在整拍上；自测逐项核对。 */
export const CUE = Object.freeze({
  boot: onBeat(0), // 仪表开始通电
  pulse: onBeat(1), // 激光脉冲从机身推出
  seek: onBeat(5), // 瞄准框出现，开始搜
  ping1: onBeat(7), // 第一声回波：咬紧一档
  ping2: onBeat(9), // 第二声：转琥珀
  ping3: onBeat(11), // 第三声
  lock: onBeat(12), // 锁定
  burst: onBeat(15), // 故障一闪，倾斜转向出海
  title: onBeat(16), // 片名
});
export const PINGS = Object.freeze([CUE.ping1, CUE.ping2, CUE.ping3]);

/** 瞄准框在每声回波之后停住的尺寸（占画面高度的比例）；最后一项是锁定尺寸。 */
export const RETICLE_STEPS = Object.freeze([0.36, 0.27, 0.21, 0.165, 0.125]);
const SNAP_SEC = 0.18;

/** 仪表各部件通电时刻（秒）。 */
export const BOOT_AT = Object.freeze({
  frame: 0.05, compass: 0.3, tapes: 0.55, ladder: 0.8, radar: 1.0, panel: 1.2, clock: 1.35,
});

/** 三个故障窗：[起点, 时长]。只有这三个事件允许画面撕裂。 */
export const GLITCH_WINDOWS = Object.freeze([
  [CUE.ping1, 0.1], [CUE.lock, 0.14], [CUE.burst, 0.32],
]);

const span = (t, a, b) => clamp((t - a) / (b - a), 0, 1);
const BASE_HEADING_DEG = 18; // 运河大致朝北偏东
const FOV_DEG = 56;

// ---------- 飞行 ----------
/** 无人机机身姿态：位置、偏航、俯仰、横滚（弧度）。x 向右、y 向上、z 沿运河向前。 */
export function flightAt(t) {
  const cruise = easeInOutSine(span(t, 1.5, 6));
  const glide = easeInOutSine(span(t, 1, 6.5));
  const turn = easeInOutSine(span(t, CUE.burst, DURATION_SEC));
  const z = -60 + 42 * t + 90 * cruise;
  const x = 2.4 * Math.sin(0.42 * t) + 16 * turn * turn;
  const y = 44 - 17 * glide - 4 * turn + 0.6 * Math.sin(1.2 * t);
  const yaw = 0.05 * Math.sin(0.42 * t + 0.5) + 0.21 * turn;
  const pitch = -0.21 + 0.12 * glide + 0.03 * turn;
  const roll = 0.035 * Math.sin(0.42 * t) + 0.15 * Math.sin(Math.PI * turn);
  return { eye: [x, y, z], yaw, pitch, roll };
}

/** 由姿态算相机基：前、右、上三个单位向量（横滚后）。 */
export function cameraBasis(pose) {
  const { yaw, pitch, roll } = pose;
  const fwd = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
  const flatRight = [Math.cos(yaw), 0, -Math.sin(yaw)];
  const flatUp = vec3.norm(vec3.cross(fwd, flatRight));
  const c = Math.cos(roll), s = Math.sin(roll);
  const right = vec3.sub(vec3.scale(flatRight, c), vec3.scale(flatUp, s));
  const up = vec3.add(vec3.scale(flatRight, s), vec3.scale(flatUp, c));
  return { fwd, right, up };
}

function velocityAt(fn, t) {
  const h = 1 / 120;
  const a = fn(t - h), b = fn(t + h);
  return vec3.scale(vec3.sub(b, a), 1 / (2 * h));
}

// ---------- 大鹏 ----------
/** 大鹏位置：放在无人机水平航向坐标里，转弯时跟着一起转，始终在前方楼间。 */
export function birdAt(t) {
  const pose = flightAt(t);
  // 贴着运河低飞，比无人机低十几米，镜头能看到它的背和整对翅膀。
  const lx = 2 + 6 * Math.sin(0.9 * t + 0.4);
  const lz = 134 + 12 * Math.sin(0.52 * t + 1.1);
  const y = pose.eye[1] - 18 + 2 * Math.sin(1.25 * t);
  const c = Math.cos(pose.yaw), s = Math.sin(pose.yaw);
  return [pose.eye[0] + lx * c + lz * s, y, pose.eye[2] - lx * s + lz * c];
}

/** 大鹏姿态：位置、航向、横滚和扑翼角。 */
export function birdPose(t) {
  const pos = birdAt(t);
  const v = velocityAt(birdAt, t);
  const heading = Math.atan2(v[0], v[2]);
  const v2 = velocityAt(birdAt, t + 0.05);
  const turnRate = (Math.atan2(v2[0], v2[2]) - heading) / 0.05;
  const flapAmp = 0.62 + 0.15 * Math.sin(0.9 * t + 0.7);
  return {
    pos,
    heading,
    bank: clamp(-turnRate * 1.8, -0.5, 0.5) + 0.25 * Math.cos(0.9 * t + 0.4),
    flap: flapAmp * Math.sin(TAU * 1.2 * t),
  };
}

// ---------- 扫描与回波 ----------
/** 激光脉冲原点：脉冲推出那一刻的机身位置（固定，不随飞机走）。 */
export const PULSE_ORIGIN = Object.freeze(flightAt(CUE.pulse).eye);

/** 脉冲半径（米）；推出之前为负，表示一个点都还没扫到。 */
export function scanRadiusAt(t, speed) {
  return t < CUE.pulse ? -1 : speed * (t - CUE.pulse);
}

/** 某点距脉冲原点 d 米，t 时刻的显现量：前锋走过后 26 米内爬满，之后不再回落。 */
export function revealOf(d, radius) {
  return clamp((radius - d) / 26, 0, 1);
}

const PING_LIFE = 1.4;
const PING_SPEED = 380;

/** 最近一声回波（含锁定那一拍）的环：原点、半径、余量。 */
export function pingRingAt(t) {
  const events = [...PINGS, CUE.lock];
  let last = null;
  for (const e of events) if (t >= e) last = e;
  if (last === null || t - last > PING_LIFE) return { on: false, origin: [0, 0, 0], radius: 0, fade: 0, at: -1 };
  const age = t - last;
  return { on: true, origin: flightAt(last).eye, radius: PING_SPEED * age, fade: 1 - age / PING_LIFE, at: last };
}

// ---------- 瞄准框 ----------
function pingsPassed(t) {
  let k = 0;
  for (const p of PINGS) if (t >= p) k++;
  return k;
}

/** 瞄准框的基准尺寸（不含呼吸）：出现时从大框收到第一档，每声回波咬紧一档，锁定再收一档。 */
export function reticleBaseAt(t) {
  if (t < CUE.seek) return RETICLE_STEPS[0] * 1.35;
  let size = lerp(RETICLE_STEPS[0] * 1.35, RETICLE_STEPS[0], easeOutCubic(span(t, CUE.seek, CUE.seek + 0.3)));
  const stops = [...PINGS, CUE.lock];
  for (let k = 0; k < stops.length; k++) {
    if (t < stops[k]) break;
    size = lerp(RETICLE_STEPS[k], RETICLE_STEPS[k + 1], easeOutCubic(span(t, stops[k], stops[k] + SNAP_SEC)));
  }
  return size;
}

/** 搜索时框慢转，每声回波后转得更慢；把各段角度积起来，免得档位切换时角度跳。 */
function reticleSpin(t) {
  const marks = [CUE.seek, ...PINGS, CUE.lock];
  let angle = 0;
  for (let k = 0; k < marks.length - 1; k++) {
    const rate = 0.9 * (1 - k / 3);
    angle += rate * clamp(t - marks[k], 0, marks[k + 1] - marks[k]);
  }
  return angle;
}

export function reticleAt(t) {
  const on = t >= CUE.seek;
  const locked = t >= CUE.lock;
  const stage = pingsPassed(t);
  const base = reticleBaseAt(t);
  const calm = locked ? 0 : 1 - stage / 3;
  const breathe = on && !locked ? 0.011 * calm * Math.sin(TAU * 1.6 * t) : 0;
  const amp = on && !locked ? 0.022 * calm : 0;
  let flash = 0;
  for (const p of [...PINGS, CUE.lock]) if (t >= p) flash = Math.max(flash, Math.exp(-(t - p) / 0.11));
  const lockIn = easeOutCubic(span(t, CUE.lock, CUE.lock + 0.25));
  return {
    on,
    locked,
    stage,
    role: locked ? 'lock' : stage >= 2 ? 'warn' : 'hud',
    baseFrac: base,
    sizeFrac: base + breathe,
    spin: reticleSpin(t) + (Math.PI / 4) * lockIn,
    jitter: amp > 0 ? [amp * Math.sin(7.1 * t + 0.3), amp * Math.cos(5.7 * t)] : [0, 0],
    flash: on ? flash : 0,
    alpha: smoothstep(CUE.seek, CUE.seek + 0.15, t),
    ringFrac: RETICLE_STEPS[4] * 0.9 + 0.13 * span(t, CUE.lock, CUE.lock + 0.5),
    ringAlpha: locked ? 1 - span(t, CUE.lock, CUE.lock + 0.5) : 0,
    blinkOn: locked && Math.floor((t - CUE.lock) / (BEAT / 2)) % 2 === 0,
    dots: on ? 1 + (Math.floor((t - CUE.seek) / (BEAT / 2)) % 3) : 0,
  };
}

// ---------- 仪表 ----------
function bootLevels(t) {
  const out = {};
  for (const [k, at] of Object.entries(BOOT_AT)) out[k] = easeOutCubic(span(t, at, at + 0.35));
  return out;
}

function glitchAt(t, gain) {
  let amount = 0;
  for (const [a, d] of GLITCH_WINDOWS) if (t >= a && t < a + d) amount = Math.max(amount, 1 - (t - a) / d);
  return { amount: amount * gain, seed: Math.floor(t * NATIVE_FPS) };
}

export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, DURATION_SEC);

  const pose = flightAt(t);
  const basis = cameraBasis(pose);
  const vel = velocityAt((s) => flightAt(s).eye, t);
  const bird = birdPose(t);
  const radius = scanRadiusAt(t, p.scanSpeedMps);
  const ret = reticleAt(t);
  const titleA = easeOutCubic(span(t, CUE.title, CUE.title + 0.45));

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/glow-targeting-skyline', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      camera: {
        eye: pose.eye,
        fwd: basis.fwd,
        right: basis.right,
        up: basis.up,
        fovDeg: FOV_DEG,
        yawDeg: (pose.yaw * 180) / Math.PI,
        pitchDeg: (pose.pitch * 180) / Math.PI,
        rollDeg: (pose.roll * 180) / Math.PI,
      },
      scan: { origin: [...PULSE_ORIGIN], radius, front: radius > 0 && radius < 1700 },
      ping: pingRingAt(t),
      bird,
      reticle: ret,
      boot: bootLevels(t),
      bootLine: {
        alpha: smoothstep(0, 0.15, t) * (1 - smoothstep(1.3, 1.6, t)),
        cursor: Math.floor(t * 6) % 2 === 0,
      },
      readout: {
        headingDeg: (((BASE_HEADING_DEG + (pose.yaw * 180) / Math.PI) % 360) + 360) % 360,
        altM: pose.eye[1],
        speedKmh: vec3.len(vel) * 3.6,
        rangeM: vec3.dist(pose.eye, bird.pos),
        sweep: clamp(radius / 1650, 0, 1),
        mode: ret.locked ? 'LOCK' : ret.on ? 'SEEK' : 'SCAN',
        clockSec: t,
      },
      radarSweep: 2.4 * t,
      glitch: glitchAt(t, p.glitchGain),
      title: {
        alpha: titleA,
        split: 0.004 + 0.03 * (1 - titleA),
        subAlpha: smoothstep(CUE.title + 0.3, CUE.title + 0.8, t),
      },
      hudDim: 1 - 0.3 * titleA,
      post: {
        scanline: p.scanlineDepth,
        vignette: p.vignette,
        rollPos: (t / 3.2) % 1,
      },
    },
  };
}
