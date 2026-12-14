// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 halftone-dossier 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/halftone-dossier/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 网点案卷（bm/dot-screen-casefile）数据侧：30 fps、120 BPM（一拍 0.5 秒，一小节 2 秒）上排出四页案卷的时间轨。
// 纯同构 ES 模块：不引宿主模块，不用随机数和时钟。

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInCubic, easeInOutCubic, easeOutBack, easeOutCubic, lerp } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-dot-screen-casefile';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
export const BEAT_SEC = 0.5;
export const STAGE = Object.freeze({ w: 1280, h: 720 });

export const PARAMS_SPEC = Object.freeze({
  screenPitchPx: { type: 'integer', unit: 'px', range: [9, 30], default: 15, coupling: 'resolution' },
  dotReach: { type: 'number', unit: 'none', range: [0.5, 0.8], default: 0.68, coupling: 'none' },
  misregPx: { type: 'number', unit: 'px', range: [0, 12], default: 5, coupling: 'resolution' },
  boilHz: { type: 'integer', unit: 'Hz', range: [6, 15], default: 10, coupling: 'fps' },
  paperColor: { type: 'color', unit: 'none', space: 'display', default: '#EFE4CB', coupling: 'view-transform' },
  inkColor: { type: 'color', unit: 'none', space: 'display', default: '#1D2A42', coupling: 'view-transform' },
  stampColor: { type: 'color', unit: 'none', space: 'display', default: '#D8432E', coupling: 'view-transform' },
});

// 屏上全部文字。字体只用仓库 fonts/ 的三个子集：sans=思源黑体，brush=马善政（只有“北冥”），num=Barlow。
export const SCRIPT = Object.freeze({
  caseNo: 'A 0917',
  date: '2026·12·14',
  chips: ['未识别', '样品 01 · 眼', '样品 02 · 航距', '已识别'],
  alertTitle: '未识别',
  alertCaption: [['吴淞口 已发送'], ['提醒', 'key']],
  eyeTitle: '样品 01',
  eyeNumeral: '01',
  eyeTag: '90 m',
  eyeCaption: [['眼距 '], ['90 m', 'key']],
  voyageTitle: '航距',
  voyageUnit: 'km',
  voyageCaption: [['远洋航距 '], ['9000 km', 'key']],
  rulerUnit: 'km',
  rulerMarks: ['4000', '3000', '2000', '1000', '0'],
  profile: [['眼距', '90 m'], ['航距', '9000 km']],
  plateName: '北冥',
  plateCode: 'A 0917',
  scanCaption: [['识别中…']],
  doneCaption: [['已识别 · '], ['北冥', 'key', 'brush']],
  stamp: '已识别',
});

/** 屏上每段文字和它用的字体：[字体, 文字]。自测逐字核对字体子集。 */
export function scriptStrings() {
  const s = SCRIPT;
  const cap = (parts) => parts.map(([text, , font]) => [font ?? 'sans', text]);
  return [
    ['num', s.caseNo], ['num', s.date], ...s.chips.map((c) => ['sans', c]),
    ['sans', s.alertTitle], ...cap(s.alertCaption),
    ['sans', s.eyeTitle], ['num', s.eyeNumeral], ['num', s.eyeTag], ...cap(s.eyeCaption),
    ['sans', s.voyageTitle], ['num', s.voyageUnit], ...cap(s.voyageCaption),
    ['num', s.rulerUnit], ...s.rulerMarks.map((m) => ['num', m]),
    ...s.profile.flatMap(([k, v]) => [['sans', k], ['num', v]]),
    ['brush', s.plateName], ['num', s.plateCode],
    ...cap(s.scanCaption), ...cap(s.doneCaption), ['sans', s.stamp],
    ['num', '0123456789'],
  ];
}

// 四页：港口来电 → 样品 01（眼距）→ 样品 02（夜航航距）→ 档案照与盖章。切点都在小节线上。
export const SHOTS = Object.freeze([
  { key: 'alert', from: 0, to: 2 },
  { key: 'eye', from: 2, to: 5 },
  { key: 'voyage', from: 5, to: 7 },
  { key: 'mugshot', from: 7, to: 10 },
]);

// 网点转场：切点前后各 0.22 秒；7 秒那一刀是闪光下的硬切。
export const WIPES = Object.freeze([{ at: 2, ink: 'mustard' }, { at: 5, ink: 'ink' }]);
export const WIPE = Object.freeze({ cell: 56, half: 0.22, grow: 0.09, spread: 0.1, hold: 0.02 });
export const HARD_CUTS = Object.freeze([7]);
export const STAMP_AT = 8.5;

// [起点秒, 振幅像素, 时长秒]，二次衰减
const SHAKES = [[0.6, 6, 0.22], [2.5, 5, 0.2], [6.2, 7, 0.24], [STAMP_AT, 17, 0.45]];
// [起点秒, 峰值, 时长秒]：两下拍照闪光，盖章那一下封顶 0.5
export const FLASHES = Object.freeze([[7.0, 0.85, 0.3], [7.45, 0.8, 0.28], [STAMP_AT, 0.5, 0.12]]);
const GROOVE = [[0, 4.3], [8.6, 10]];

// 版面（1280×720 设计坐标）
export const LAYOUT = Object.freeze({
  horizonY: 404,
  boat: { x: 846, y: 398 },
  burst: { x: 1004, y: 272 },
  eyeCard: { cx: 920, cy: 336, w: 470, h: 330, tiltDeg: -3, unit: 92, eyeDx: 1.55, eyeDy: -0.35 },
  kun: { x: 640, y: 338, unit: 86 },
  plate: { x: 640, y: 520, w: 360, h: 104, tiltDeg: -2 },
  stamp: { x: 948, y: 322, tiltDeg: -9 },
  rulerY: [150, 245, 340, 435, 530],
});

const seg = (t, t0, d) => clamp((t - t0) / d);
const stagger = (t, t0, n, gap, d) => Array.from({ length: n }, (_, i) => Number(seg(t, t0 + i * gap, d).toFixed(4)));

/** 逐字弹入：落下一段距离、从小放大并带过冲；没到时间就不出现（不淡入）。 */
export function glyphPose(p, dropPx = 46) {
  if (p <= 0) return { visible: false, dy: 0, scale: 0 };
  const e = easeOutBack(p, 1.6);
  return { visible: true, dy: -dropPx * (1 - e), scale: lerp(0.35, 1, e) };
}

/** 落地挤压：返回 [sx, sy]，sx·sy = 1 保体积。 */
export function landSquash(age, k = 0.18) {
  if (age < 0) return [1, 1];
  const sy = 1 - k * Math.exp(-age * 8) * Math.cos(age * 23);
  return [1 / sy, sy];
}

/** 网点转场里一颗点在切点前后 s 秒时的半径；切点那一刻每颗点都盖满自己的格。 */
export function wipeDotRadius(x, y, s) {
  const { cell, half, grow, spread, hold } = WIPE;
  if (s <= -half || s >= half) return 0;
  const full = cell * Math.SQRT1_2 + 2;
  const lag = (x / STAGE.w * 0.6 + y / STAGE.h * 0.4) * spread;
  const up = clamp((s + half - lag) / grow);
  const down = clamp((s - hold - lag) / grow);
  return full * easeOutCubic(up) * (1 - easeInCubic(down));
}

/** 印章落下：0.1 秒内从 2.5 倍砸到 1 倍，然后小幅阻尼回弹。 */
export function stampPose(t, at = STAMP_AT) {
  const lead = 0.1;
  if (t < at - lead) return { visible: false, scale: 0, alpha: 0, landed: false };
  if (t < at) {
    const p = (t - (at - lead)) / lead;
    return { visible: true, scale: lerp(2.5, 1, easeInCubic(p)), alpha: 0.35 + 0.6 * p, landed: false };
  }
  const age = t - at;
  return { visible: true, scale: 1 + 0.05 * Math.sin(age * 32) * Math.exp(-age * 9), alpha: 0.93, landed: true };
}

function eyeOpenAt(t, blinks) {
  let open = 1;
  for (const b of blinks) {
    const d = Math.abs(t - b);
    if (d < 0.07) open = Math.min(open, d / 0.07);
  }
  return open;
}

function shakeAt(t) {
  let x = 0;
  let y = 0;
  for (const [at, amp, dur] of SHAKES) {
    if (t < at || t >= at + dur) continue;
    const k = (1 - (t - at) / dur) ** 2;
    x += amp * k * Math.sin(t * 87 + at * 5);
    y += amp * k * Math.cos(t * 71 + at * 2);
  }
  return [x, y];
}

export function flashAt(t) {
  let v = 0;
  for (const [at, peak, dur] of FLASHES) {
    if (t >= at && t < at + dur) v = Math.max(v, peak * (1 - (t - at) / dur) ** 2);
  }
  return v;
}

/** 左眼在页面上的位置（档案卡微倾），快推镜头对准它。 */
export function eyeFocus() {
  const c = LAYOUT.eyeCard;
  const a = (c.tiltDeg * Math.PI) / 180;
  const lx = -c.eyeDx * c.unit;
  const ly = c.eyeDy * c.unit;
  return [c.cx + lx * Math.cos(a) - ly * Math.sin(a), c.cy + lx * Math.sin(a) + ly * Math.cos(a)];
}

function cameraAt(t, key) {
  const [sx, sy] = shakeAt(t);
  const inGroove = GROOVE.some(([a, b]) => t >= a && t < b);
  const pulse = inGroove ? 1 + 0.006 * Math.exp(-((t % BEAT_SEC) / 0.07)) : 1;
  let zoom = 1;
  let fx = STAGE.w / 2;
  let fy = STAGE.h / 2;
  if (key === 'eye') {
    const p = easeInCubic(seg(t, 4.35, 0.5));
    const [ex, ey] = eyeFocus();
    zoom = 1 + 1.7 * p;
    fx = lerp(fx, ex, p);
    fy = lerp(fy, ey, p);
  } else if (key === 'voyage') {
    zoom = 1 + 0.025 * seg(t, 5, 2);
  } else if (key === 'mugshot') {
    zoom = 1 + 0.05 * easeInOutCubic(seg(t, 7, 1.5));
  }
  return { zoom: zoom * pulse, fx, fy, shakeX: sx, shakeY: sy };
}

function wipeAt(t) {
  for (const w of WIPES) {
    const s = t - w.at;
    if (Math.abs(s) < WIPE.half) return { at: w.at, ink: w.ink, s: Number(s.toFixed(5)) };
  }
  return null;
}

function shotState(key, t) {
  if (key === 'alert') {
    return {
      title: stagger(t, 0.15, SCRIPT.alertTitle.length, 0.08, 0.3),
      shadow: easeOutCubic(seg(t, 0.05, 1.4)),
      burst: seg(t, 0.6, 0.32),
      caption: seg(t, 1.1, 0.4),
    };
  }
  if (key === 'eye') {
    return {
      numeral: seg(t, 2.02, 0.4),
      card: seg(t, 2.1, 0.4),
      title: stagger(t, 2.06, SCRIPT.eyeTitle.length, 0.06, 0.28),
      eyeOpen: eyeOpenAt(t, [3.6, 4.1]),
      caliper: easeOutCubic(seg(t, 3.0, 0.35)),
      tag: seg(t, 3.3, 0.3),
      caption: seg(t, 3.25, 0.4),
    };
  }
  if (key === 'voyage') {
    const run = easeOutCubic(seg(t, 5.25, 0.95));
    return {
      title: stagger(t, 5.12, SCRIPT.voyageTitle.length, 0.08, 0.3),
      route: easeInOutCubic(seg(t, 5.15, 1.25)),
      count: Math.round((9000 * run) / 10) * 10,
      landAge: Number((t - 6.2).toFixed(4)),
      caption: seg(t, 5.55, 0.4),
    };
  }
  const flashSquint = (t >= 7.0 && t < 7.3) || (t >= 7.45 && t < 7.75);
  const done = t >= STAMP_AT;
  return {
    plate: seg(t, 7.12, 0.4),
    profile: stagger(t, 7.55, SCRIPT.profile.length, 0.18, 0.35),
    squint: flashSquint || (t >= STAMP_AT && t < STAMP_AT + 0.35),
    eyeOpen: eyeOpenAt(t, [9.45]),
    stamp: stampPose(t),
    bloom: easeOutCubic(seg(t, STAMP_AT, 0.6)),
    caption: done ? { which: 'done', p: seg(t, 8.62, 0.4) } : { which: 'scan', p: seg(t, 7.6, 0.4) },
  };
}

export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = timing.t;
  let index = SHOTS.findIndex((s) => t >= s.from && t < s.to);
  if (index < 0) index = SHOTS.length - 1;
  const shot = SHOTS[index];
  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      params,
      shot: { index, key: shot.key, local: Number((t - shot.from).toFixed(4)), chip: SCRIPT.chips[index] },
      dark: shot.key === 'voyage',
      beat: Math.floor(t / BEAT_SEC),
      boilTick: Math.floor(t * params.boilHz),
      grainTick: Math.floor(f / 2),
      rec: Math.floor(t * 2) % 2 === 0,
      camera: cameraAt(t, shot.key),
      flash: flashAt(t),
      wipe: wipeAt(t),
      page: shotState(shot.key, t),
    },
  };
}
