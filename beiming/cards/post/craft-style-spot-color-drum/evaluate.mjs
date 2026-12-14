// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 risograph 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/risograph/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 专色滚筒印（bm/spot-color-drum）数据侧：24 fps、120 BPM（一拍 0.5 秒，一小节 2 秒）上排出四张印张的时间轨。
// 每张印张定下：哪几只滚筒在机上、滚筒从哪一帧推进来、每只滚筒的套准偏移（整张固定，重音处一记弹跳，停顿的一小节里慢慢漂开、落拍归位）、
// 角色一拍二的动作和镜头一拍一的推进。
// 纯同构 ES 模块：不引宿主模块，不用随机数和时钟。

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeInOutSine, easeOutCubic, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'post.craft-style-spot-color-drum';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const BEAT_SEC = 0.5;
export const BAR_SEC = 2;
export const STAGE = Object.freeze({ w: 1280, h: 720 });

// 三只滚筒：0 海蓝（主版，单独印也撑得起剪影）、1 荧光桃红、2 向日黄。分色画布里依次占 R、G、B 三个通道。
export const DRUMS = Object.freeze(['sea', 'peach', 'sun']);

export const PARAMS_SPEC = Object.freeze({
  screenPitchPx: { type: 'number', unit: 'px', range: [3.5, 12], default: 6, coupling: 'resolution' },
  registerPx: { type: 'number', unit: 'px', range: [0, 6], default: 2.2, coupling: 'resolution' },
  kickPx: { type: 'number', unit: 'px', range: [0, 24], default: 11, coupling: 'resolution' },
  grainAmount: { type: 'number', unit: 'none', range: [0, 2], default: 1, coupling: 'none' },
  boilShare: { type: 'number', unit: 'none', range: [0, 1], default: 0.33, coupling: 'fps' },
  seaInk: { type: 'color', unit: 'none', space: 'display', default: '#1F6EB5', coupling: 'view-transform' },
  peachInk: { type: 'color', unit: 'none', space: 'display', default: '#FF4F9A', coupling: 'view-transform' },
  sunInk: { type: 'color', unit: 'none', space: 'display', default: '#FFD21F', coupling: 'view-transform' },
  paperTone: { type: 'color', unit: 'none', space: 'display', default: '#F3ECDD', coupling: 'view-transform' },
});

// 屏上全部文字。face：brush=马善政（子集只有“北冥”），sans=思源黑体，digits=Barlow。
export const SCRIPT = Object.freeze({
  title: '北冥',
  outbound: '远航',
  homebound: '回航',
  drumDigits: ['1', '2', '3'],
});

/** 屏上每段文字和它用的字面：[face, text]。自测逐字核对仓库字体子集。 */
export function scriptStrings() {
  return [
    ['brush', SCRIPT.title],
    ['sans', SCRIPT.outbound],
    ['sans', SCRIPT.homebound],
    ...SCRIPT.drumDigits.map((d) => ['digits', d]),
  ];
}

// 四张印张：暖色两版的渔人黄昏 → 只上海蓝一版的深海与鲲 → 三版相遇的剖面 → 三版全开的鲲出水。切点都在小节线上。
export const SHEETS = Object.freeze([
  { key: 'dusk', from: 0, to: 2, drums: Object.freeze([0, 1, 1]) },
  { key: 'deep', from: 2, to: 4, drums: Object.freeze([1, 0, 0]) },
  { key: 'meet', from: 4, to: 6, drums: Object.freeze([1, 1, 1]) },
  { key: 'breach', from: 6, to: 10, drums: Object.freeze([1, 1, 1]) },
]);

// 滚筒上机：从左往右推过画面，推到哪里墨就上到哪里，推进的边上墨略重。
export const ROLL_ONS = Object.freeze([
  Object.freeze({ drum: 0, at: 2.0, dur: 0.45 }),
  Object.freeze({ drum: 1, at: 4.0, dur: 0.4 }),
  Object.freeze({ drum: 2, at: 4.1, dur: 0.4 }),
]);
export const ROLL_SPAN = Object.freeze([-70, STAGE.w + 70]);

// 套准：开场三版重影从远处收拢、第一下重拍咬合；重音处弹一下（约 0.25 秒衰减、带一点回振）；停顿的一小节慢慢漂开，下一小节线归位。
export const GHOSTS = Object.freeze({ until: 1.0, from: Object.freeze([[-40, 18], [-62, -22], [58, 26]]) });
export const KICKS = Object.freeze([
  Object.freeze({ at: 1.0, gain: 1 }),
  Object.freeze({ at: 5.0, gain: 0.8 }),
  Object.freeze({ at: 6.5, gain: 1 }),
  Object.freeze({ at: 8.0, gain: 0.9 }),
]);
export const KICK = Object.freeze({ decaySec: 0.075, ringHz: 4.5, window: 0.3 });
export const HOLD = Object.freeze({ from: 7.0, to: 8.0, full: 7.9, push: Object.freeze([[-13, 6], [16, -5], [5, -15]]) });
const KICK_REF_PX = 11;

const seg = (t, t0, d) => clamp((t - t0) / d);

export function sheetIndexAt(t) {
  const i = SHEETS.findIndex((s) => t >= s.from && t < s.to);
  return i < 0 ? SHEETS.length - 1 : i;
}

/** 某只滚筒的推进位置（舞台像素）：null 表示整张已上满墨；数字表示只有 x 小于它的地方有墨。 */
export function rollerX(drum, t) {
  const sheet = SHEETS[sheetIndexAt(t)];
  for (const r of ROLL_ONS) {
    if (r.drum !== drum || r.at < sheet.from || r.at >= sheet.to) continue;
    if (t < r.at) return ROLL_SPAN[0];
    if (t < r.at + r.dur) return lerp(ROLL_SPAN[0], ROLL_SPAN[1], (t - r.at) / r.dur);
  }
  return null;
}

/** 一记弹跳在 age 秒时的位移包络（1 → 0，带回振）；窗口外为 0。 */
export function kickEnvelope(age) {
  if (age < 0 || age >= KICK.window) return 0;
  return Math.exp(-age / KICK.decaySec) * Math.cos(TAU * KICK.ringHz * age);
}

/** 三只滚筒在 t 秒的套准：offset 像素（舞台坐标）与绕画面中心的微小转角（弧度）。 */
export function registrationAt(t, params) {
  const sheet = sheetIndexAt(t);
  const gain = params.kickPx / KICK_REF_PX;
  const offset = [];
  const turn = [];
  for (let i = 0; i < DRUMS.length; i++) {
    let dx = 0;
    let dy = 0;
    if (i > 0) {
      dx = (hash1d(sheet * 11 + i, 901) - 0.5) * 2 * params.registerPx;
      dy = (hash1d(sheet * 11 + i, 902) - 0.5) * 2 * params.registerPx;
    }
    if (t < GHOSTS.until) {
      const k = 1 - easeInOutCubic(t / GHOSTS.until);
      dx += GHOSTS.from[i][0] * k;
      dy += GHOSTS.from[i][1] * k;
    }
    if (t >= HOLD.from && t < HOLD.to) {
      const k = smoothstep(HOLD.from, HOLD.full, t) * gain;
      dx += HOLD.push[i][0] * k;
      dy += HOLD.push[i][1] * k;
    }
    for (let k = 0; k < KICKS.length; k++) {
      const env = kickEnvelope(t - KICKS[k].at);
      if (env === 0) continue;
      const a = hash1d(k * 5 + i, 77) * TAU;
      const amp = params.kickPx * KICKS[k].gain * (i === 0 ? 0.55 : 1);
      dx += Math.cos(a) * amp * env;
      dy += Math.sin(a) * amp * env;
    }
    offset.push([Number(dx.toFixed(4)), Number(dy.toFixed(4))]);
    turn.push(i === 0 ? 0 : Number(((hash1d(sheet * 11 + i, 903) - 0.5) * 0.0012).toFixed(6)));
  }
  return { offset, turn };
}

function duskPose(t, tc) {
  return {
    bob: 4 * Math.sin((TAU * tc) / 1.6),
    roll: 0.035 * Math.sin((TAU * tc) / 1.6 + 0.9),
    rod: 0.07 * Math.sin((TAU * tc) / 1.1),
    wings: tc,
    caption: t >= 0.5,
    camera: { zoom: 1, fx: STAGE.w / 2, fy: STAGE.h / 2 },
  };
}

function deepPose(t, tc) {
  return {
    kunX: lerp(1180, 560, easeInOutSine(seg(tc, 2, 2))),
    tail: (TAU * tc) / 1.15,
    glance: t >= 3.0 ? 1 : 0,
    bubbles: tc,
    caption: false,
    camera: { zoom: 1, fx: STAGE.w / 2, fy: STAGE.h / 2 },
  };
}

function meetPose(t, tc) {
  const rise = easeOutCubic(seg(tc, 4.0, 1.0));
  const hover = tc >= 5 ? 6 * Math.sin((TAU * (tc - 5)) / 1.4) : 0;
  const startle = tc >= 5 && tc < 5.5 ? 1 - seg(tc, 5, 0.5) : 0;
  const p = easeInOutSine(seg(t, 4, 2));
  return {
    rise,
    bob: 3 * Math.sin((TAU * tc) / 1.7),
    head: [lerp(470, 690, rise), lerp(930, 520, rise) + hover],
    tail: (TAU * tc) / 1.3,
    lean: smoothstep(4.35, 4.85, tc) - 1.4 * startle,
    bubbles: tc,
    caption: false,
    camera: { zoom: 1 + 0.07 * p, fx: lerp(640, 680, p), fy: lerp(360, 390, p) },
  };
}

function breachPose(t, tc) {
  return {
    rise: easeOutCubic(seg(tc, 6.0, 1.0)),
    fluke: easeOutCubic(seg(tc, 6.25, 0.9)),
    spout: seg(tc, 6.7, 0.9),
    ripple: tc,
    title: seg(t, 8.0, 0.35),
    caption: t >= 8.5,
    camera: { zoom: 1, fx: STAGE.w / 2, fy: STAGE.h / 2 },
  };
}

const POSES = { dusk: duskPose, deep: deepPose, meet: meetPose, breach: breachPose };

export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = timing.t;
  const whole = Math.max(0, Math.floor(f));
  // 角色一拍二：动作只在偶数帧换稿；镜头、滚筒和套准一拍一。
  const tc = (Math.floor(whole / 2) * 2) / NATIVE_FPS;
  const index = sheetIndexAt(t);
  const sheet = SHEETS[index];
  const reg = registrationAt(t, params);
  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      tc,
      u: timing.u,
      act: timing.stage.act,
      params,
      sheet: { index, key: sheet.key, local: Number((t - sheet.from).toFixed(4)) },
      // 一张印张一份纸面斑驳与滚筒条纹；墨粒每印一张（一拍二）换掉一部分。
      press: {
        drums: [...sheet.drums],
        roller: DRUMS.map((_, i) => rollerX(i, t)),
        offset: reg.offset,
        turn: reg.turn,
        sheetSeed: index,
        printIndex: Math.floor(whole / 2),
      },
      beat: Math.floor(t / BEAT_SEC),
      pose: POSES[sheet.key](t, tc),
    },
  };
}
