// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 glass-product 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/glass-product/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 折射瓶体渲染 · 求值侧：节拍网格上的镜头表、灯条强度、爆炸视图、瓶内光脉冲与地面波纹。
// 题材：北冥潮瓶——厚壁玻璃瓶里睡着一尾镀铬小鲲，合拢的一拍把它唤醒，鲲鸣化作沿螺旋上行的光。
// 长度单位约等于 10 厘米；瓶底贴地 y = 0。纯同构模块，不读时钟、不用全局随机数。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import {
  clamp, easeInCubic, easeInOutSine, easeOutCubic, lerp, smoothstep,
} from '../../_style-lib/noise.mjs';

export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const TEMPO_BPM = 120;
export const BEAT_SEC = 60 / TEMPO_BPM;
export const BAR_SEC = BEAT_SEC * 4;

// 镜头表：每个切点都落在拍点上（整小节或半小节）。
export const SHOT_TABLE = Object.freeze([
  Object.freeze({ id: 'contour', from: 0, to: 2 }),
  Object.freeze({ id: 'macro', from: 2, to: 4 }),
  Object.freeze({ id: 'assembly', from: 4, to: 6.5 }),
  Object.freeze({ id: 'tide-floor', from: 6.5, to: 8 }),
  Object.freeze({ id: 'hero', from: 8, to: 10 }),
]);

// 强拍合拢：第四小节的第一拍。
export const CLOSE_AT = 6.0;
const SPREAD_FROM = 4.0;
const SPREAD_OPEN_SEC = 1.25;
const SPREAD_HOVER_END = 5.75;

// 灯条扫过：方向 +1 从左到右，-1 反向。开场两道、微距每小节一道、片尾一道首尾呼应。
export const SWEEP_TABLE = Object.freeze([
  Object.freeze({ from: 0.25, to: 1.0, dir: 1, gain: 1.0 }),
  Object.freeze({ from: 1.0, to: 1.75, dir: -1, gain: 0.9 }),
  Object.freeze({ from: 2.0, to: 2.5, dir: 1, gain: 0.6 }),
  Object.freeze({ from: 3.0, to: 3.5, dir: -1, gain: 0.6 }),
  Object.freeze({ from: 8.25, to: 9.15, dir: 1, gain: 1.05 }),
]);

// 合拢后每小节的切分脉冲（以拍计）。
const PULSE_BEATS_IN_BAR = Object.freeze([0, 1, 2.5, 3]);
export const PULSE_TIMES = Object.freeze((() => {
  const list = [];
  for (let bar = 3; bar < 5; bar++) {
    for (const b of PULSE_BEATS_IN_BAR) list.push(bar * BAR_SEC + b * BEAT_SEC);
  }
  return list;
})());
const PULSE_RISE_SEC = 0.62;
const PULSE_LIFE_SEC = 1.9;
const RIPPLE_LIFE_SEC = 2.4;

// 零件：沿瓶轴的散开距离（合拢时为 0）。
export const PART_SPREAD = Object.freeze({
  shell: -0.6,
  coil: 0.15,
  kun: 1.0,
  neck: 1.45,
  collar: 1.72,
  stopper: 2.05,
});
// 散开时零件的轴向重心（相对合拢时），整组绕它倾斜，镜头对准它不跟着跳。
const SPREAD_CENTROID = Object.values(PART_SPREAD).reduce((a, b) => a + b, 0) / Object.keys(PART_SPREAD).length;
const ASSEMBLY_CENTER_Y = 2.5;
const BOTTLE_MID_Y = 1.6;
const PART_ORDER = Object.freeze(['shell', 'coil', 'kun', 'neck', 'collar', 'stopper']);

// 每个镜头的灯条配比：侧条、顶箱、地平线条、前补、顶前主光、背景、焦散。
const SHOT_LIGHTS = Object.freeze({
  contour: { side: 0.4, top: 0.08, horizon: 0.25, front: 0, key: 0, backdrop: 0.16, caustic: 0.12, vignette: 1.0 },
  macro: { side: 1.0, top: 0.55, horizon: 0.6, front: 0.12, key: 0, backdrop: 0.5, caustic: 0.35, vignette: 0.7 },
  assembly: { side: 1.0, top: 0.8, horizon: 0.55, front: 0.08, key: 0.75, backdrop: 0.62, caustic: 0.3, vignette: 0.8 },
  'tide-floor': { side: 0.75, top: 0.9, horizon: 0.4, front: 0, key: 0, backdrop: 0.3, caustic: 1.0, vignette: 0.92 },
  hero: { side: 1.0, top: 0.95, horizon: 0.62, front: 0.1, key: 0, backdrop: 0.72, caustic: 0.6, vignette: 0.75 },
});

// 片名区与磨砂字幕（归一化坐标，渲染端按画幅换算）。
export const TITLE_BOX = Object.freeze([0.16, 0.05, 0.84, 0.2]);
const SUBTITLE_LINE = '还未醒';
const TAGLINE = '远洋已醒';
const TITLE_WORD = 'BEIMING';

function badArg(message) {
  return Object.assign(new Error(`${card.id}: ${message}`), { code: 'usage.bad-argument' });
}

export function shotAt(t) {
  for (const s of SHOT_TABLE) if (t >= s.from && t < s.to) return s;
  return SHOT_TABLE[SHOT_TABLE.length - 1];
}

/** 爆炸量：长缓出散开 → 漂浮 3% → 0.25 秒缓入合拢，恰在 CLOSE_AT 归零。 */
export function spreadAmount(t) {
  if (t < SPREAD_FROM || t >= CLOSE_AT) return 0;
  if (t < SPREAD_FROM + SPREAD_OPEN_SEC) return easeOutCubic((t - SPREAD_FROM) / SPREAD_OPEN_SEC);
  if (t < SPREAD_HOVER_END) return 1 + 0.03 * easeInOutSine((t - SPREAD_FROM - SPREAD_OPEN_SEC) / (SPREAD_HOVER_END - SPREAD_FROM - SPREAD_OPEN_SEC));
  return 1.03 * (1 - easeInCubic((t - SPREAD_HOVER_END) / (CLOSE_AT - SPREAD_HOVER_END)));
}

function orbitCamera(shot, p, t) {
  const e = easeInOutSine(p);
  let az; let el; let dist; let target; let fov;
  if (shot === 'contour') {
    az = lerp(0.62, 0.46, e); el = 0.12; dist = lerp(8.2, 7.4, e); target = [0, 1.6, 0]; fov = 30;
  } else if (shot === 'macro') {
    az = lerp(-0.42, -0.1, e); el = 0.36; dist = lerp(3.55, 3.2, e); target = [0, 1.18, 0]; fov = 30;
  } else if (shot === 'assembly') {
    az = lerp(0.78, 1.06, e); el = 0.3; dist = lerp(10.2, 9.6, e); target = [0, ASSEMBLY_CENTER_Y, 0]; fov = 30;
    if (t >= CLOSE_AT) dist *= 1 - 0.3 * easeOutCubic(clamp((t - CLOSE_AT) / 0.5));
  } else if (shot === 'tide-floor') {
    az = lerp(0.3, 0.62, e); el = 1.1; dist = lerp(7.4, 6.9, e); target = [0, 0.3, 0]; fov = 34;
  } else {
    az = lerp(0.05, -0.04, e); el = 0.1; dist = lerp(8.6, 9.2, e); target = [0, 2.2, 0]; fov = 30;
  }
  const ce = Math.cos(el);
  const eye = [target[0] + dist * ce * Math.sin(az), target[1] + dist * Math.sin(el), target[2] + dist * ce * Math.cos(az)];
  return { az, el, dist, eye, target, fov };
}

function sweepState(t) {
  for (const s of SWEEP_TABLE) {
    if (t >= s.from && t < s.to) {
      const p = (t - s.from) / (s.to - s.from);
      const x = s.dir * lerp(-1, 1, easeInOutSine(p));
      return { active: true, x, intensity: s.gain * Math.sqrt(Math.sin(Math.PI * p)), progress: s.dir > 0 ? p : 1 - p };
    }
  }
  return { active: false, x: 0, intensity: 0, progress: 0 };
}

function pulseState(t) {
  const pulses = [];
  const ripples = [];
  let energy = 0;
  for (let i = 0; i < PULSE_TIMES.length; i++) {
    const age = t - PULSE_TIMES[i];
    if (age < 0) continue;
    const onBar = Math.abs((PULSE_TIMES[i] / BAR_SEC) - Math.round(PULSE_TIMES[i] / BAR_SEC)) < 1e-6;
    const gain = onBar ? 1.3 : 0.85;
    if (age < PULSE_LIFE_SEC) {
      pulses.push({ head: age / PULSE_RISE_SEC, age, gain, hue: clamp(age / 1.1) });
      energy += gain * Math.exp(-age * 2.4);
    }
    if (age < RIPPLE_LIFE_SEC) {
      ripples.push({
        radius: 0.5 + age * 1.85,
        strength: gain * Math.exp(-age * 1.25) * smoothstep(0, 0.06, age),
        hue: clamp(age / RIPPLE_LIFE_SEC),
      });
    }
  }
  return { pulses, ripples, energy };
}

function partPoses(spread) {
  const poses = {};
  PART_ORDER.forEach((id, i) => {
    const off = PART_SPREAD[id] * spread;
    poses[id] = {
      offset: off,
      tiltX: 0.24 * Math.sin(1.9 * i + 0.7) * spread,
      tiltZ: 0.2 * Math.cos(2.6 * i + 0.3) * spread,
      spin: 0.4 * PART_SPREAD[id] * spread,
    };
  });
  return poses;
}

/** 纯数据求值：镜头、灯条、零件姿态、脉冲与文字时序。 */
export function evaluate(ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  if (!(p.ior - p.dispersion * 0.5 > 1.05)) throw badArg('ior minus half dispersion must stay above 1.05');
  const fps = Number.isFinite(ctx?.fps) && ctx.fps > 0 ? ctx.fps : NATIVE_FPS;
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const t = clamp((frame + sub) / fps, 0, DURATION_SEC);
  const shot = shotAt(t);
  const local = clamp((t - shot.from) / (shot.to - shot.from));
  const camera = orbitCamera(shot.id, local, t);

  // 合拢那一拍的两帧微震。
  const snapFrame = Math.round(CLOSE_AT * fps);
  const k = Math.round(frame) - snapFrame;
  const shake = k === 0 ? [0.035, -0.02] : k === 1 ? [-0.022, 0.014] : [0, 0];
  camera.target = [camera.target[0] + shake[0], camera.target[1] + shake[1], camera.target[2]];

  const spread = spreadAmount(t);
  const inAssembly = shot.id === 'assembly';
  const base = SHOT_LIGHTS[shot.id];
  const sweep = sweepState(t);
  const awake = t >= CLOSE_AT ? 1 : 0;
  const { pulses, ripples, energy } = pulseState(t);

  // 开场从黑里亮起侧条。
  const open = shot.id === 'contour' ? smoothstep(0, 0.4, t) : 1;
  const lights = {
    side: base.side * open,
    top: base.top * open,
    horizon: base.horizon * open,
    front: base.front,
    key: base.key * (inAssembly ? smoothstep(4.0, 4.4, t) : 1),
    backdrop: base.backdrop * open,
    caustic: base.caustic * (0.45 + 0.55 * awake),
    accent: awake * clamp(0.18 + energy * 0.55, 0, 1.4),
    vignette: base.vignette,
    sweepX: sweep.x,
    sweepI: sweep.intensity,
  };

  const titleAlpha = smoothstep(8.1, 8.6, t);
  const fade = 1 - smoothstep(9.45, 10.0, t);
  const subtitleAlpha = smoothstep(2.2, 2.4, t) * (1 - smoothstep(3.75, 3.95, t));
  const taglineAlpha = smoothstep(8.7, 9.2, t);
  const glintGain = shot.id === 'hero' && sweep.active ? sweep.intensity : 0;

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/refractive-bottle-render', fps }),
      frame,
      t,
      shot: shot.id,
      shotLocal: local,
      params: p,
      camera,
      assembly: {
        pivotY: BOTTLE_MID_Y + SPREAD_CENTROID * spread,
        lift: inAssembly ? ASSEMBLY_CENTER_Y - BOTTLE_MID_Y - SPREAD_CENTROID * spread : 0,
        leanScreen: -0.62 * spread,
        leanDepth: 0.4 * spread,
        spread,
        parts: partPoses(spread),
      },
      kun: { yaw: 0.6 + t * 0.45, bob: 0.03 * Math.sin(t * 1.7) },
      lights,
      awake,
      coilEnergy: energy,
      pulses,
      ripples,
      text: {
        title: TITLE_WORD,
        titleAlpha: titleAlpha * fade,
        tagline: TAGLINE,
        taglineAlpha: taglineAlpha * fade,
        subtitle: SUBTITLE_LINE,
        subtitleAlpha,
      },
      glint: { box: TITLE_BOX, pos: sweep.progress, gain: glintGain * titleAlpha },
      fade,
    },
  };
}
