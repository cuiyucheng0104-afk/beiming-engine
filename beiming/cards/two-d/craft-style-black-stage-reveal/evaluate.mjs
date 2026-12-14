// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 dark-keynote 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/dark-keynote/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/black-stage-reveal data side. One integer-frame clock on a 120 bpm grid (beat 0.5 s, tick = a sixteenth =
// 3 frames at 24 fps) drives a ten-second product reveal on a black stage: the number comes first, the number
// collapses into the sonar mess it stands for, the beacon winds up and presses once, a rotating light identifies
// every echo and lights the product, the same number returns in the accent, and the title card closes.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import {
  TAU, clamp, easeInCubic, easeInOutCubic, easeOutBack, easeOutCubic, lerp, smoothstep,
} from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'two-d.craft-style-black-stage-reveal';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const BEAT = 0.5;
export const TICK = BEAT / 4;

export const PARAMS_SPEC = Object.freeze({
  accentColor: { type: 'color', unit: 'none', space: 'display', default: '#4FE3C1', coupling: 'view-transform' },
  problemColor: { type: 'color', unit: 'none', space: 'display', default: '#F25A50', coupling: 'view-transform' },
  sweepSec: { type: 'number', unit: 's', range: [0.5, 1.3], default: 0.75, coupling: 'fps' },
  unlit: { type: 'number', unit: 'none', range: [0.03, 0.15], default: 0.07, coupling: 'none' },
  glint: { type: 'number', unit: 'none', range: [0, 0.2], default: 0.16, coupling: 'none' },
  gridAlpha: { type: 'number', unit: 'none', range: [0, 0.08], default: 0.03, coupling: 'none' },
});

// ---- World layout (reference frame 1280x720, camera zoom 1 = one world px per screen px) ----
export const STAGE = Object.freeze({ w: 1280, h: 720, cx: 640, cy: 360 });
export const MODULE = 48; // hairline grid module = snap-tile pitch, so tiles land inside grid cells
export const WIN = Object.freeze({ x: 144, y: 96, w: 992, h: 528, r: 14, bar: 40, side: 192, status: 36 });
export const TILE = Object.freeze({ size: 40, inset: 4, col0: 8, cols: 15 });
export const GROUP_ROWS = Object.freeze([Object.freeze([4, 5]), Object.freeze([7, 8]), Object.freeze([10, 11])]);
export const HOME = Object.freeze({ x: 736, y: 360 }); // the beacon's home: centre of the product's content area
export const STATUS = Object.freeze({ y: 606, dotX: 166, labelX: 178, countX: 239, tailX: 262, px: 13 });
export const BADGE = Object.freeze({ dx: 36, dy: -24, w: 58, h: 22, px: 14 });
export const HEAD = Object.freeze({ x0: 449, y: 150, adv: 88, gap: 24, text: '远洋导航' });
export const NUMBER = '1296';
export const COUNTS = Object.freeze([864, 312, 120]);
export const KINDS = Object.freeze(['shoal', 'reef', 'vessel']);
export const CARD_SIZE = Object.freeze([Object.freeze([92, 68]), Object.freeze([132, 56]), Object.freeze([180, 54])]);
const BEND = Object.freeze([1, -1, 1]); // one bend direction per kind, so same-kind paths never cross
const SPAWN = Object.freeze([
  Object.freeze({ dur: 0.22, motion: 'pop' }),
  Object.freeze({ dur: 0.24, motion: 'slide' }),
  Object.freeze({ dur: 0.22, motion: 'drop' }),
]);
const PRESENT = 14; // echoes already on the plan when the number collapses into it

export const T = Object.freeze({
  lock0: 0.25, // the rightmost digit locks first, then one digit per tick
  label0: 0.375,
  collapse: Object.freeze([1.5, 1.875]),
  pull: Object.freeze([1.5, 2, 2.5, 3, 3.5]), // pull-back keyed per beat
  tremble: Object.freeze([3.25, 3.75]),
  freeze: 3.75,
  press: 4.25,
  contactSec: 2 / 24,
  toast: Object.freeze([5.5, 6.625]),
  dive: Object.freeze([6.75, 7.125]),
  rhymeSweep: 7.25,
  rhymeSweepSec: 0.5,
  rhymeLabel: 7.75,
  outro: Object.freeze([8.25, 8.625]),
  caretFly: 8.5,
  title: 8.625,
  overline: 8.875,
  crt: Object.freeze([9.5, 9.72, 9.85, 9.97]),
});

export const ZOOM = Object.freeze({ plan: 1.45, wide: 0.94, push: 1.22, product: 1.035, dive: 13, end: 0.74 });
export const DUTCH = (1.2 * Math.PI) / 180;
export const END_WIN_Y = 484; // in the title card the window centre sits at this screen y, under the headline
const END_CAM = Object.freeze({ x: 640, y: 360 - (END_WIN_Y - 360) / ZOOM.end });

export const TOAST_TEXT = '距吴淞口还有 36 分钟';
export const LABELS = Object.freeze({ problem: '未能识别', solved: '已识别' });

const q = (v) => Math.round(v * 1000) / 1000;

/** Round a time up onto the sixteenth-note grid. */
export function ceilTick(t) {
  return Math.ceil(t / TICK - 1e-9) * TICK;
}

/** Clockwise angle from 12 o'clock around the beacon's home, in [0, TAU). */
export function angleFromHome(x, y) {
  const a = Math.atan2(x - HOME.x, -(y - HOME.y));
  return a < 0 ? a + TAU : a;
}

export function slotCenter(col, row) {
  return [col * MODULE + MODULE / 2, row * MODULE + MODULE / 2];
}

function spawnPose(e, tt) {
  const p = clamp((tt - e.spawn) / SPAWN[e.kind].dur, 0, 1);
  const alpha = Math.min(1, p * 4);
  let dx = 0;
  let dy = 0;
  let s = 1;
  if (e.kind === 0) s = 0.9 + 0.1 * easeOutBack(p, 1.6);
  else if (e.kind === 1) dx = 84 * (1 - easeOutBack(p, 1.3));
  else dy = -30 * (1 - easeOutBack(p, 1.8));
  return { dx, dy, s, alpha };
}

function trembleAt(e, tt) {
  const amp = 2.4 * smoothstep(T.tremble[0], T.tremble[1], tt);
  return [amp * Math.sin(TAU * 13 * tt + e.ph), amp * Math.cos(TAU * 11 * tt + 1.7 * e.ph)];
}

function cardPose(e, t) {
  const tt = Math.min(t, T.freeze); // the freeze holds every card exactly where it was
  const sp = e.spawn < 0 ? { dx: 0, dy: 0, s: 1, alpha: 1 } : spawnPose(e, tt);
  const [tx, ty] = trembleAt(e, tt);
  return { x: e.cx + sp.dx + tx, y: e.cy + sp.dy + ty, s: sp.s, alpha: sp.alpha };
}

let echoMemo = null;
/** The 90 generated echoes (30 per kind), their spawn ticks, frozen poses and snap slots. Static, param-free. */
export function echoes() {
  if (echoMemo) return echoMemo;
  const n = 90;
  const kinds = Array.from({ length: n }, (_, i) => i % 3);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(hash1d(i, 71) * (i + 1));
    [kinds[i], kinds[j]] = [kinds[j], kinds[i]];
  }
  const list = [];
  for (let i = 0; i < n; i++) {
    const kind = kinds[i];
    const [w, h] = CARD_SIZE[kind];
    const k = (i + 0.5) / n;
    const rad = 0.2 + 0.8 * Math.sqrt(k);
    const a = i * 2.39996323 + (hash1d(i, 5) - 0.5) * 0.6;
    const cx = clamp(690 + Math.cos(a) * rad * 580 + (hash1d(i, 6) - 0.5) * 36, 20 + w / 2, 1260 - w / 2);
    const cy = clamp(362 + Math.sin(a) * rad * 318 + (hash1d(i, 7) - 0.5) * 28, 22 + h / 2, 698 - h / 2);
    const spawn = i < PRESENT ? -1 : ceilTick(T.pull[0] + 0.375 + 1.75 * ((i - PRESENT) / (n - PRESENT)) ** 0.62);
    list.push({ id: i, kind, w, h, cx, cy, spawn, ph: hash1d(i, 9) * TAU, badge: 1 + Math.floor(hash1d(i, 13) * 9), salt: hash1d(i, 17) });
  }
  for (const e of list) {
    const p = cardPose(e, T.freeze);
    e.p0 = [p.x, p.y];
    e.size0 = [e.w * p.s, e.h * p.s];
    e.ang = angleFromHome(e.cx, e.cy);
  }
  for (let kind = 0; kind < 3; kind++) {
    const group = list.filter((e) => e.kind === kind).sort((a, b) => a.p0[1] - b.p0[1] || a.p0[0] - b.p0[0]);
    for (let rr = 0; rr < 2; rr++) {
      const row = group.slice(rr * TILE.cols, (rr + 1) * TILE.cols).sort((a, b) => a.p0[0] - b.p0[0]);
      row.forEach((e, c) => {
        e.slot = Object.freeze({ col: TILE.col0 + c, row: GROUP_ROWS[kind][rr] });
        const [sx, sy] = slotCenter(e.slot.col, e.slot.row);
        e.p1 = [sx, sy];
        e.slotAng = angleFromHome(sx, sy);
        const dist = Math.hypot(sx - e.p0[0], sy - e.p0[1]);
        e.dur = 0.26 + 0.14 * clamp(dist / 700, 0, 1);
        const nx = -(sy - e.p0[1]) / Math.max(1, dist);
        const ny = (sx - e.p0[0]) / Math.max(1, dist);
        e.ctrl = [(e.p0[0] + sx) / 2 + nx * 0.22 * dist * BEND[kind], (e.p0[1] + sy) / 2 + ny * 0.22 * dist * BEND[kind]];
      });
    }
  }
  echoMemo = Object.freeze(list.map((e) => Object.freeze(e)));
  return echoMemo;
}

/** Centre of an echo's flight at normalized time u (u may exceed the curve: overshoot runs along the end tangent). */
export function flightPoint(e, u) {
  const k = easeOutBack(clamp(u, 0, 1), 1.3);
  const [x0, y0] = e.p0;
  const [cx, cy] = e.ctrl;
  const [x1, y1] = e.p1;
  if (k <= 1) {
    const m = 1 - k;
    return [m * m * x0 + 2 * m * k * cx + k * k * x1, m * m * y0 + 2 * m * k * cy + k * k * y1];
  }
  return [x1 + 2 * (x1 - cx) * (k - 1), y1 + 2 * (y1 - cy) * (k - 1)];
}

export function launchOf(e, sweepSec) {
  return T.press + (sweepSec * e.ang) / TAU;
}

function echoState(e, t, sweepSec) {
  if (e.spawn >= 0 && t < e.spawn) return null;
  const launch = launchOf(e, sweepSec);
  const slotAt = T.press + (sweepSec * e.slotAng) / TAU;
  const slotGlow = t >= slotAt ? q(0.6 * Math.exp(-(t - slotAt) / 0.3)) : 0;
  if (t < launch) {
    const p = cardPose(e, t);
    return { id: e.id, phase: 'card', x: q(p.x), y: q(p.y), s: q(p.s), a: q(p.alpha), slotGlow };
  }
  const u = (t - launch) / e.dur;
  const land = launch + e.dur;
  const m = smoothstep(0, 0.33, u);
  const [x, y] = flightPoint(e, u);
  const w = lerp(e.size0[0], TILE.size, m);
  const h = lerp(e.size0[1], TILE.size, m);
  let trail = null;
  if (t < land + 0.14) {
    trail = [];
    for (let k = 0; k < 9; k++) {
      const uk = Math.max(0, (t - k * 0.016 - launch) / e.dur);
      const pt = flightPoint(e, uk);
      trail.push([q(pt[0]), q(pt[1])]);
    }
  }
  return {
    id: e.id,
    phase: t < land ? 'flight' : 'tile',
    x: q(x),
    y: q(y),
    w: q(w),
    h: q(h),
    m: q(m),
    u: q(Math.min(u, 1)),
    flash: t >= land ? q(Math.exp(-(t - land) / 0.1)) : 0,
    trail,
    slotGlow,
  };
}

function dutchAt(t) {
  if (t < T.freeze) return DUTCH * smoothstep(2.75, T.freeze, t);
  if (t < T.press) return DUTCH;
  return DUTCH * (1 - easeOutCubic(clamp((t - T.press) / 0.5, 0, 1)));
}

/** Interpolate the camera centre so the tracked point glides to/from screen centre while zooming. */
function zoomTrack(a, b, za, zb, z) {
  const w = (1 / za - 1 / z) / (1 / za - 1 / zb);
  return [lerp(a[0], b[0], w), lerp(a[1], b[1], w)];
}

export function liftAt(t) {
  return smoothstep(T.toast[0], T.toast[0] + 0.16, t) * (1 - smoothstep(T.toast[1] - 0.125, T.toast[1], t));
}

/** 2.5D camera: world point -> screen via translate(centre) rotate(rot) scale(z) translate(-c). */
export function cameraAt(t) {
  const rot = dutchAt(t);
  if (t < T.pull[0]) return { x: HOME.x, y: HOME.y, z: ZOOM.plan, rot };
  if (t < T.freeze) {
    const keys = T.pull;
    const n = keys.length - 1;
    let k = 0;
    while (k < n - 1 && t >= keys[k + 1]) k++;
    const s = clamp((t - keys[k]) / (keys[k + 1] - keys[k]), 0, 1);
    const prog = (k + 0.35 * s + 0.65 * easeOutCubic(s)) / n; // one notch per beat, velocity never drops to zero
    return { x: lerp(HOME.x, 676, prog), y: HOME.y, z: ZOOM.plan * (ZOOM.wide / ZOOM.plan) ** prog, rot };
  }
  if (t < T.press) {
    const p = easeInOutCubic((t - T.freeze) / (T.press - T.freeze));
    return { x: lerp(676, HOME.x, p), y: HOME.y, z: ZOOM.wide * (ZOOM.push / ZOOM.wide) ** p, rot };
  }
  if (t < T.press + 0.5) {
    const p = easeOutCubic((t - T.press) / 0.5); // whip pull-out in one beat
    return { x: lerp(HOME.x, 640, p), y: lerp(HOME.y, 360, p), z: ZOOM.push * (1 / ZOOM.push) ** p, rot };
  }
  if (t < T.dive[0]) {
    const p = easeInOutCubic((t - T.press - 0.5) / (T.dive[0] - T.press - 0.5));
    return { x: 640, y: 360 + 16 * liftAt(t), z: 1 + (ZOOM.product - 1) * p, rot: 0 };
  }
  const counter = [STATUS.countX, STATUS.y];
  if (t < T.dive[1]) {
    const p = easeInCubic((t - T.dive[0]) / (T.dive[1] - T.dive[0]));
    const z = ZOOM.product * (ZOOM.dive / ZOOM.product) ** p;
    const [x, y] = zoomTrack([640, 360], counter, ZOOM.product, ZOOM.dive, z);
    return { x, y, z, rot: 0 };
  }
  if (t < T.outro[0]) return { x: counter[0], y: counter[1], z: ZOOM.dive, rot: 0 };
  if (t < T.outro[1]) {
    const p = easeOutCubic((t - T.outro[0]) / (T.outro[1] - T.outro[0]));
    const z = ZOOM.dive * (ZOOM.end / ZOOM.dive) ** p;
    const [x, y] = zoomTrack(counter, [END_CAM.x, END_CAM.y], ZOOM.dive, ZOOM.end, z);
    return { x, y, z, rot: 0 };
  }
  return { x: END_CAM.x, y: END_CAM.y, z: ZOOM.end, rot: 0 };
}

export function toScreen(cam, x, y) {
  const dx = (x - cam.x) * cam.z;
  const dy = (y - cam.y) * cam.z;
  const c = Math.cos(cam.rot);
  const s = Math.sin(cam.rot);
  return [STAGE.cx + dx * c - dy * s, STAGE.cy + dx * s + dy * c];
}

function damped(tau) {
  return tau < 0 ? 0 : -0.1 * Math.exp(-tau / 0.07) * Math.cos((TAU * tau) / 0.16);
}

function digitsOpen(t, frame) {
  return [...NUMBER].map((ch, i) => {
    const lockAt = T.lock0 + (NUMBER.length - 1 - i) * TICK;
    if (t < lockAt) return { ch: String(Math.floor(hash1d(frame * 7 + i, 41) * 10)), locked: false, dy: 0 };
    return { ch, locked: true, dy: q(damped(t - lockAt)) };
  });
}

function typedCount(text, t0, t) {
  return Math.max(0, Math.min([...text].length, Math.floor((t - t0) / TICK + 1e-9) + 1));
}

/** Number card in screen space: full frame, or collapsing into the world element it stands for. */
function numberCardAt(t, frame) {
  const full = { x: 0, y: 0, w: STAGE.w, h: STAGE.h, r: 0 };
  const bigPx = 250;
  const bigC = [640, 400];
  let target = null;
  let p = 0;
  let mode;
  if (t < T.collapse[1]) {
    mode = 'open';
    if (t >= T.collapse[0]) {
      p = easeInOutCubic((t - T.collapse[0]) / (T.collapse[1] - T.collapse[0]));
      const cam = cameraAt(t);
      const [bx, by] = toScreen(cam, HOME.x + BADGE.dx, HOME.y + BADGE.dy);
      target = { cx: bx, cy: by, w: BADGE.w * cam.z, h: BADGE.h * cam.z, px: BADGE.px * cam.z, r: (BADGE.h * cam.z) / 2 };
    }
  } else if (t >= T.dive[1] && t < T.outro[1]) {
    mode = 'rhyme';
    if (t >= T.outro[0]) {
      p = easeInOutCubic((t - T.outro[0]) / (T.outro[1] - T.outro[0]));
      const cam = cameraAt(t);
      const [bx, by] = toScreen(cam, STATUS.countX, STATUS.y);
      target = { cx: bx, cy: by, w: 34 * cam.z, h: 18 * cam.z, px: STATUS.px * cam.z, r: 3 * cam.z };
    }
  } else {
    return null;
  }
  let rect = full;
  let px = bigPx;
  let c = bigC;
  if (target) {
    const w = STAGE.w * (target.w / STAGE.w) ** p;
    const h = STAGE.h * (target.h / STAGE.h) ** p;
    const cx = lerp(STAGE.cx, target.cx, p);
    const cy = lerp(STAGE.cy, target.cy, p);
    rect = { x: q(cx - w / 2), y: q(cy - h / 2), w: q(w), h: q(h), r: q(lerp(0, target.r, p)) };
    px = bigPx * (target.px / bigPx) ** p;
    c = [lerp(bigC[0], target.cx, p), lerp(bigC[1], target.cy, p)];
  }
  const card = { mode, rect, px: q(px), cx: q(c[0]), cy: q(c[1]), collapse: q(p), tint: q(smoothstep(0.55, 1, p)) };
  if (mode === 'open') {
    card.digits = digitsOpen(t, frame);
    card.label = { text: LABELS.problem, shown: typedCount(LABELS.problem, T.label0, t), role: 'problem' };
    card.lit = 0;
    card.front = null;
  } else {
    card.digits = [...NUMBER].map((ch) => ({ ch, locked: true, dy: 0 }));
    card.label = { text: LABELS.solved, shown: t >= T.rhymeLabel ? typedCount(LABELS.solved, T.rhymeLabel, t) : 0, role: 'solved' };
    const s = clamp((t - T.rhymeSweep) / T.rhymeSweepSec, 0, 1);
    card.front = t >= T.rhymeSweep && s < 1 ? q(s) : null; // 0..1 across the digits, soft front in comp
    card.lit = q(s);
  }
  return card;
}

function beaconAt(t, cam, sweepEnd) {
  const moveAt = ceilTick(Math.max(sweepEnd, 5));
  const dot = [STATUS.dotX, STATUS.y];
  let wx = HOME.x;
  let wy = HOME.y;
  let wr = 9;
  if (t >= moveAt) {
    const p = clamp((t - moveAt) / 0.375, 0, 1);
    const k = easeOutBack(p, 1.3);
    const c = [HOME.x - 140, HOME.y + 330];
    if (k <= 1) {
      const m = 1 - k;
      wx = m * m * HOME.x + 2 * m * k * c[0] + k * k * dot[0];
      wy = m * m * HOME.y + 2 * m * k * c[1] + k * k * dot[1];
    } else {
      wx = dot[0] + 2 * (dot[0] - c[0]) * (k - 1);
      wy = dot[1] + 2 * (dot[1] - c[1]) * (k - 1);
    }
    wr = lerp(9, 5, smoothstep(0, 1, p));
  }
  let [x, y] = toScreen(cam, wx, wy);
  let r = wr * cam.z;
  let typed = 0;
  if (t >= T.caretFly) {
    const caret = (n) => HEAD.x0 + HEAD.adv * n + HEAD.gap;
    if (t < T.title) {
      const p = easeInOutCubic((t - T.caretFly) / (T.title - T.caretFly));
      x = lerp(x, caret(0), p);
      y = lerp(y, HEAD.y, p);
      r = lerp(r, 11, p);
    } else {
      typed = typedCount(HEAD.text, T.title, t);
      const tn = T.title + (typed - 1) * TICK;
      const step = typed < [...HEAD.text].length || t - tn < 0.1 ? easeOutBack(clamp((t - tn) / 0.1, 0, 1), 1.6) : 1;
      x = caret(typed - 1) + HEAD.adv * step;
      y = HEAD.y;
      r = 11;
    }
  }
  // Acting: wind-up (>= 8 frames of anticipation), a 2-frame contact, spring follow-through.
  let sx = 1;
  let sy = 1;
  if (t >= T.freeze && t < T.press) {
    const e = easeInCubic((t - T.freeze) / (T.press - T.freeze));
    sx = 1 - 0.2 * e;
    sy = 1 + 0.35 * e;
  } else if (t >= T.press && t < T.press + T.contactSec - 1e-9) {
    sx = 2.2;
    sy = 0.4;
  } else if (t >= T.press && t < T.press + 0.7) {
    const tau = t - T.press - T.contactSec;
    const sp = Math.exp(-tau / 0.1) * Math.cos((TAU * tau) / 0.26);
    sx = 1 + 0.9 * sp;
    sy = 1 - 0.45 * sp;
  }
  const acting = (t >= T.freeze && t < T.press + 0.7) || (t >= moveAt && t < moveAt + 0.375)
    || (t >= T.caretFly && t < T.title + 4 * TICK + 0.25);
  const phase = (((t % BEAT) + BEAT) % BEAT) / BEAT;
  const level = acting || phase < 0.5 ? 1 : 0.32; // the blink is the metronome: on for the first half of every beat
  const ping = acting || t < T.collapse[1] ? null : q(phase);
  const absorb = t >= T.crt[3] ? q(Math.exp(-(t - T.crt[3]) / 0.05)) : 0;
  const hidden = t < T.collapse[0] || (t >= T.dive[1] && t < T.outro[0]);
  let badge = null;
  if (t >= T.collapse[1]) {
    const tau = t - T.press;
    let s = 1;
    if (tau >= 0.14) s = 0;
    else if (tau >= 0.06) s = 1.25 * (1 - (tau - 0.06) / 0.08);
    else if (tau >= 0) s = 1 + 0.25 * (tau / 0.06);
    if (s > 0) badge = { x: HOME.x + BADGE.dx, y: HOME.y + BADGE.dy, s: q(s) };
  }
  return { x: q(x), y: q(y), r: q(r * (1 + 0.4 * absorb)), sx: q(sx), sy: q(sy), level, ping, hidden, typed, badge };
}

function crtAt(t) {
  const [a, b, c, d] = T.crt;
  if (t < a) return { sx: 1, sy: 1, glow: 0, dot: null, gone: false };
  if (t < b) {
    const p = (t - a) / (b - a);
    return { sx: 1, sy: q(1 - 0.985 * easeInCubic(p)), glow: q(0.7 * easeInCubic(p)), dot: null, gone: false };
  }
  if (t < c) return { sx: q(1 - easeInCubic((t - b) / (c - b))), sy: 0.015, glow: 0.8, dot: null, gone: false };
  if (t < d) {
    const p = easeInCubic((t - c) / (d - c));
    const [hx, hy] = [HEAD.x0 + HEAD.adv * 4 + HEAD.gap, HEAD.y];
    return { sx: 0, sy: 0, glow: 0, dot: { x: q(lerp(640, hx, p)), y: q(lerp(END_WIN_Y, hy, p)) }, gone: true };
  }
  return { sx: 0, sy: 0, glow: 0, dot: null, gone: true };
}

function phaseName(t, sweepEnd) {
  if (t < T.collapse[1]) return 'number';
  if (t < T.freeze) return 'mess';
  if (t < T.press) return 'freeze';
  if (t < sweepEnd) return 'sweep';
  if (t < T.dive[0]) return 'product';
  if (t < T.dive[1]) return 'dive';
  if (t < T.outro[0]) return 'rhyme';
  if (t < T.outro[1]) return 'outro';
  return 'title';
}

/** Deterministic per-frame state; any frame can be evaluated alone and out of order. */
export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = timing.t;
  const sweepEnd = T.press + params.sweepSec;
  const cam = cameraAt(t);
  const theta = t < T.press ? 0 : TAU * clamp((t - T.press) / params.sweepSec, 0, 1);
  const beamLen = t < T.press ? 0 : t < sweepEnd ? 1 : 1 - clamp((t - sweepEnd) / 0.125, 0, 1);
  const moveAt = ceilTick(Math.max(sweepEnd, 5));
  const checks = [1, 2, 3].map((k) => {
    const at = moveAt + k * TICK;
    return t < at ? 0 : q(easeOutBack(clamp((t - at) / 0.15, 0, 1), 1.6));
  });
  const lift = liftAt(t);
  const toast = t >= T.toast[0] && t < T.toast[1]
    ? {
        text: TOAST_TEXT,
        alpha: q(smoothstep(T.toast[0], T.toast[0] + 0.16, t) * (1 - smoothstep(T.toast[1] - 0.125, T.toast[1], t))),
        rise: q(10 * (1 - easeOutCubic(clamp((t - T.toast[0]) / 0.16, 0, 1))) + 6 * smoothstep(T.toast[1] - 0.125, T.toast[1], t)),
      }
    : null;
  const end = t >= T.title
    ? {
        typed: typedCount(HEAD.text, T.title, t),
        overline: q(easeOutCubic(clamp((t - T.overline) / 0.16, 0, 1))),
      }
    : null;
  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      phase: phaseName(t, sweepEnd),
      params,
      camera: { x: q(cam.x), y: q(cam.y), z: q(cam.z), rot: q(cam.rot) },
      showWorld: t >= T.collapse[0] && !(t >= T.dive[1] && t < T.outro[0]),
      echoes: echoes().map((e) => echoState(e, t, params.sweepSec)).filter(Boolean),
      chrome: { theta: q(theta), swept: t >= sweepEnd },
      beam: beamLen > 0 && t < sweepEnd + 0.125 ? { theta: q(theta), len: q(beamLen) } : null,
      rings: t < sweepEnd,
      checks,
      beacon: beaconAt(t, cam, sweepEnd),
      numberCard: numberCardAt(t, f),
      toast,
      lift: q(lift),
      end,
      crt: crtAt(t),
    },
  };
}
