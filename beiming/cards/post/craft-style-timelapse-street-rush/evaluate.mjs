// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 city-symphony 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/city-symphony/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/timelapse-street-rush data evaluator: one beat-addressed cut sheet drives every cut, retime curve,
// film-day ring (frozen in the brake, spun backwards in the rewind), mosaic stages, digit lock and type envelopes.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'post.craft-style-timelapse-street-rush';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
export const TEMPO_BPM = 120;
export const FRAMES_PER_BEAT = (NATIVE_FPS * 60) / TEMPO_BPM; // 15 frames: every beat is a whole number of frames
export const BEATS_PER_BAR = 4;

export const PARAMS_SPEC = Object.freeze({
  shutter: { type: 'number', unit: 'none', range: [0.1, 1.0], default: 0.45, coupling: 'fps' },
  grain: { type: 'number', unit: 'none', range: [0.0, 0.08], default: 0.03, coupling: 'resolution' },
  bloomNight: { type: 'number', unit: 'none', range: [0.0, 0.4], default: 0.17, coupling: 'none' },
  printWarmth: { type: 'number', unit: 'none', range: [0.0, 1.0], default: 0.5, coupling: 'view-transform' },
  matteAspect: { type: 'number', unit: 'none', range: [1.78, 2.4], default: 1.85, coupling: 'resolution' },
  sodiumTone: { type: 'color', unit: 'none', space: 'display', default: '#d47b33', coupling: 'view-transform' },
  printWhite: { type: 'color', unit: 'none', space: 'display', default: '#ebe4d8', coupling: 'view-transform' },
});

/** Beat address -> integer frame. Cut points are only ever written in beats. */
export function beatFrame(beat) {
  return Math.round(beat * FRAMES_PER_BEAT);
}

const sec = (s) => s / 3600; // source seconds -> hours of the film day

/**
 * The cut sheet (beats). h0/h1: film-day hours the shot covers (clock-type shots);
 * pace: source seconds per film second (near-real-time shots); ramp: [[localSec, relativeSpeed], ...];
 * ring: what the day ring shows across the shot.
 */
export const CUT_SHEET = Object.freeze([
  { id: 'overture', kind: 'orbit', from: 0, to: 2, h0: 2.6, h1: 3.3, ring: null, push: 'fall' },
  { id: 'dawnClock', kind: 'clock', from: 2, to: 4, h0: 3.3, h1: 6.8, ramp: [[0, 1], [1, 3]], ring: [3.3, 6.8] },
  { id: 'sunDisc', kind: 'sunrise', from: 4, to: 5, h0: 6.75, h1: 7.0, ring: [6.8, 7.2] },
  { id: 'lampMatch', kind: 'lens', from: 5, to: 6, h0: 7.2, h1: 7.6, ring: [7.2, 8.0] },
  { id: 'quayTracks', kind: 'tracks', from: 6, to: 7, h0: 8.0, pace: 2.2, ring: [8.0, 9.0] },
  { id: 'wakeAerial', kind: 'wakes', from: 7, to: 7.5, h0: 9.2, pace: 40, ring: [9.0, 10.0] },
  { id: 'craneRow', kind: 'crane', from: 7.5, to: 8, h0: 10.2, pace: 300, ring: [10.0, 11.2] },
  { id: 'noonClock', kind: 'clock', from: 8, to: 10, h0: 11.2, h1: 13.6, ring: [11.2, 13.6] },
  { id: 'mosaic', kind: 'grid', from: 10, to: 12, h0: 13.6, h1: 15.6, ring: [13.6, 15.6] },
  { id: 'featherBrake', kind: 'brake', from: 12, to: 14, h0: 15.6, pace: 1, ramp: [[0, 2.2], [0.55, 0.3], [1.0, 0.3]], ring: [15.6, 15.6], frozen: true },
  { id: 'duskClock', kind: 'clock', from: 14, to: 14.5, h0: 17.0, h1: 20.6, ramp: [[0, 1], [0.25, 4]], ring: [15.6, 20.6] },
  { id: 'dayNight', kind: 'flicker', from: 14.5, to: 15, h0: 12.9, h1: 21.4, ring: [20.6, 21.2] },
  { id: 'rewind', kind: 'rewind', from: 15, to: 16, h0: 21.2, h1: 7.0, ring: [21.2, 7.0], reverse: true },
  { id: 'cutBlack', kind: 'black', from: 16, to: 16.6, h0: 0, h1: 0, ring: null },
  { id: 'coda', kind: 'clock', from: 16.6, to: 20, h0: 3.4, h1: 5.3, ring: [3.4, 5.3], push: 'slow', fadeFrames: 6 },
]);

/** Mosaic stages: 1x2 -> 2x2 -> 3x3 -> 4x4, then every sixteenth of the last beat re-cuts the 16 cells. */
export const MOSAIC_STAGES = Object.freeze([
  { beat: 10, cols: 2, rows: 1 },
  { beat: 10.5, cols: 2, rows: 2 },
  { beat: 10.75, cols: 3, rows: 3 },
  { beat: 11, cols: 4, rows: 4 },
]);
export const MOSAIC_RECUT_FROM_BEAT = 11;
export const MOSAIC_LIGHT_FRAMES = 5;

/** Clips the mosaic draws from: each is a camera kind, a start hour and a pace (source seconds per film second). */
export const CLIP_POOL = Object.freeze([
  { kind: 'clock', h0: 6.1, pace: 9000 },
  { kind: 'wakes', h0: 9.4, pace: 40 },
  { kind: 'tracks', h0: 8.3, pace: 2.2 },
  { kind: 'clock', h0: 11.9, pace: 9000 },
  { kind: 'crane', h0: 10.4, pace: 300 },
  { kind: 'sunrise', h0: 6.85, pace: 900 },
  { kind: 'clock', h0: 16.9, pace: 9000 },
  { kind: 'orbit', h0: 2.9, pace: 2500 },
  { kind: 'lens', h0: 7.4, pace: 1800 },
  { kind: 'clock', h0: 20.2, pace: 9000 },
  { kind: 'wakes', h0: 14.1, pace: 40 },
  { kind: 'tracks', h0: 17.6, pace: 2.2 },
]);

/** The rewind bar replays earlier shots in reverse order, 4 frames each and then 2 frames each. */
export const REWIND_REEL = Object.freeze([
  ['mosaic', 4], ['noonClock', 4], ['craneRow', 2], ['wakeAerial', 2], ['quayTracks', 2], ['lampMatch', 1],
]);

/** On-screen text, one run per font. Glyphs outside each font subset are a test failure. */
export const SCREEN_TEXT = Object.freeze({
  titleBrush: { font: 'brush', text: '北冥' },
  titleCaps: { font: 'caps', text: 'NORTH SEA' },
  countDigits: { font: 'digits', text: '1 440' },
  countHanDrawn: { font: 'drawnHan', text: '一日' },
  countHan: { font: 'sans', text: ' · 分钟' },
  countCaps: { font: 'caps', text: 'MINUTES IN A DAY' },
  endBrush: { font: 'brush', text: '北冥' },
  endCaps: { font: 'caps', text: 'ONE DAY · NORTH SEA' },
  ringMarks: { font: 'digits', text: '00 06 12 18' },
});

/** Glyph coverage of the repository font subsets (fonts/). */
export const FONT_CHARSETS = Object.freeze({
  brush: '北冥',
  sans: ' 0123456789:·…%kmAI远洋聘书回复截止识别中未能导航吴淞口眼镜品牌短片概念样提醒距还有分钟已发送',
  digits: ' 0123456789:·…%.kmAIKM',
});

export const COUNT_LOCK_BEAT = 9; // first digit locks one beat into the noon shot, then one per sixteenth
export const TITLE_FRAMES = Object.freeze([2, 75]);
export const COUNT_FRAMES = Object.freeze([beatFrame(8), beatFrame(12)]);
export const END_CARD_FROM = 255;

/** Piecewise speed curve: smoothstep between keyed speeds. */
export function speedAt(keys, x) {
  if (!keys || keys.length === 0) return 1;
  if (x <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [t1, v1] = keys[i];
    if (x <= t1) {
      const [t0, v0] = keys[i - 1];
      return lerp(v0, v1, smoothstep(t0, t1, x));
    }
  }
  return keys[keys.length - 1][1];
}

/** Integrate a speed curve from 0 to t (seconds) with a fixed midpoint rule, so results are reproducible. */
export function retimedSeconds(keys, t) {
  if (!keys || keys.length === 0) return t;
  const n = Math.max(1, Math.ceil(Math.abs(t) * 240));
  const dx = t / n;
  let acc = 0;
  for (let i = 0; i < n; i++) acc += speedAt(keys, (i + 0.5) * dx) * dx;
  return acc;
}

/** Daylight 0..1 for an hour of the day (wraps at 24). */
export function daylightAt(hour) {
  const h = ((hour % 24) + 24) % 24;
  return smoothstep(5.0, 7.0, h) * (1 - smoothstep(17.8, 19.8, h));
}

function shotFrames(shot) {
  return [beatFrame(shot.from), beatFrame(shot.to)];
}

/** Find the shot that owns an output frame. */
export function shotIndexAt(frame) {
  for (let i = CUT_SHEET.length - 1; i >= 0; i--) {
    if (frame >= beatFrame(CUT_SHEET[i].from)) return i;
  }
  return 0;
}

function shotById(id) {
  return CUT_SHEET.find((s) => s.id === id);
}

/** Source clock of one shot at a local frame: hour of the film day plus retimed seconds. */
function sourceClock(shot, localF) {
  const [a, b] = shotFrames(shot);
  const lenSec = (b - a) / NATIVE_FPS;
  const s = retimedSeconds(shot.ramp, localF / NATIVE_FPS);
  if (shot.h1 !== undefined) {
    const full = retimedSeconds(shot.ramp, lenSec);
    return { hour: lerp(shot.h0, shot.h1, full > 0 ? s / full : 0), srcSec: s };
  }
  return { hour: shot.h0 + (shot.pace ?? 1) * sec(s), srcSec: s };
}

function exposureShutter(shutter, hour) {
  // Night light rivers use the whole shutter; daytime clouds keep the chosen fraction so they do not smear to grey.
  return lerp(shutter, 1, (1 - daylightAt(hour)) * 0.85);
}

/** View = what the compositor draws: camera kind, hour, retimed seconds and light-river window (hours). */
function viewOfShot(shot, localF, shutter, direction = 1) {
  const [a, b] = shotFrames(shot);
  const len = Math.max(1, b - a);
  const lf = clamp(localF, 0, len + 30);
  const now = sourceClock(shot, lf);
  const next = sourceClock(shot, lf + 1);
  const dHour = (next.hour - now.hour) * direction;
  return {
    kind: shot.kind,
    shotId: shot.id,
    u: clamp(lf / len, 0, 1.5),
    hour: now.hour,
    srcSec: now.srcSec,
    window: dHour * exposureShutter(shutter, now.hour),
    speed: speedAt(shot.ramp, lf / NATIVE_FPS),
  };
}

function viewOfClip(clip, framesIn, shutter, salt) {
  const hour = clip.h0 + clip.pace * sec(framesIn / NATIVE_FPS) + (salt % 7) * 0.013;
  const dHour = clip.pace * sec(1 / NATIVE_FPS);
  return {
    kind: clip.kind,
    shotId: 'clip',
    u: clamp(framesIn / FRAMES_PER_BEAT / 2, 0, 1),
    hour,
    srcSec: clip.pace * framesIn / NATIVE_FPS,
    window: dHour * exposureShutter(shutter, hour),
    speed: 1,
  };
}

function mosaicLayout(stageIdx, frame, shutter, startFrame) {
  const st = MOSAIC_STAGES[stageIdx];
  const stageF = beatFrame(st.beat);
  const n = st.cols * st.rows;
  const recutF = beatFrame(MOSAIC_RECUT_FROM_BEAT);
  const recut = frame >= recutF && stageIdx === MOSAIC_STAGES.length - 1
    ? Math.floor((frame - recutF) / (FRAMES_PER_BEAT / 4)) + 1
    : 0;
  // scattered light-up order for this stage
  const order = Array.from({ length: n }, (_, c) => [hash2d(stageIdx * 31 + c, 7, 4409), c])
    .sort((p, q) => p[0] - q[0])
    .map((p) => p[1]);
  const rank = new Array(n);
  order.forEach((c, r) => { rank[c] = r; });
  const cells = [];
  for (let c = 0; c < n; c++) {
    const pick = Math.floor(hash2d(stageIdx * 97 + c * 13, recut, 1873) * CLIP_POOL.length) % CLIP_POOL.length;
    const litAt = stageF + Math.floor((rank[c] * MOSAIC_LIGHT_FRAMES) / n);
    cells.push({
      pool: pick,
      lit: frame >= litAt,
      view: viewOfClip(CLIP_POOL[pick], frame - startFrame + c * 3, shutter, c + stageIdx * 5),
    });
  }
  return { cols: st.cols, rows: st.rows, recut, cells };
}

function mosaicView(frame, shutter) {
  const shot = shotById('mosaic');
  const [a] = shotFrames(shot);
  let stageIdx = 0;
  for (let i = 0; i < MOSAIC_STAGES.length; i++) if (frame >= beatFrame(MOSAIC_STAGES[i].beat)) stageIdx = i;
  const current = mosaicLayout(stageIdx, frame, shutter, a);
  const under = stageIdx === 0
    ? { cols: 1, rows: 1, recut: 0, cells: [{ pool: -1, lit: true, view: viewOfShot(shotById('noonClock'), frame - beatFrame(8), shutter) }] }
    : mosaicLayout(stageIdx - 1, beatFrame(MOSAIC_STAGES[stageIdx].beat) + MOSAIC_LIGHT_FRAMES, shutter, a);
  if (stageIdx > 0) under.cells.forEach((c) => { c.lit = true; });
  const own = viewOfShot(shot, frame - a, shutter);
  return { ...own, kind: 'grid', stage: stageIdx, cellCount: current.cells.length, layers: [under, current] };
}

function rewindView(localF, shutter) {
  let acc = 0;
  for (const [id, n] of REWIND_REEL) {
    if (localF < acc + n) {
      const j = localF - acc;
      const ref = shotById(id);
      const [a, b] = shotFrames(ref);
      const len = b - a;
      // play the reference shot backwards from late in the shot towards its middle
      const refLocal = Math.round(len * (0.86 - (0.4 * (j + 1)) / n));
      const view = id === 'mosaic'
        ? mosaicView(a + refLocal, shutter)
        : viewOfShot(ref, refLocal, shutter, -1);
      return { ...view, rewindOf: id, rewindStep: j, rewindLen: n, refLocal };
    }
    acc += n;
  }
  return viewOfShot(shotById('lampMatch'), 0, shutter, -1);
}

function flickerView(shot, localF, shutter) {
  const night = Math.floor(localF / 2) % 2 === 1;
  const hour = night ? shot.h1 : shot.h0;
  const dHour = 2.6 / NATIVE_FPS;
  return {
    kind: 'clock',
    shotId: shot.id,
    u: 0.5,
    hour,
    srcSec: 0,
    window: dHour * exposureShutter(shutter, hour),
    speed: 1,
    flickerNight: night,
  };
}

function pushOf(shot, localF, len) {
  const t = localF / NATIVE_FPS;
  if (shot.push === 'fall') {
    // fast falling push that settles, then accelerates into the cut
    const T = len / NATIVE_FPS;
    if (t < 0.35) return 1 + 0.3 * easeOutCubic(t / 0.35);
    const k = clamp((t - 0.35) / Math.max(0.01, T - 0.35), 0, 1);
    return 1.3 + 0.7 * k * k;
  }
  if (shot.push === 'slow') return lerp(1.0, 1.06, clamp(localF / len, 0, 1));
  return 1;
}

function envelope(frame, f0, f1, fadeIn, fadeOut) {
  if (frame < f0 || frame > f1) return 0;
  return clamp(Math.min((frame - f0) / Math.max(1, fadeIn), (f1 - frame) / Math.max(1, fadeOut), 1), 0, 1);
}

/** Digit lock: one digit settles per sixteenth, the rest roll. */
export function countState(frame) {
  const digits = SCREEN_TEXT.countDigits.text;
  const slots = [...digits].map((ch, i) => ({ ch, i })).filter((d) => d.ch !== ' ');
  const lockFrames = slots.map((_, k) => beatFrame(COUNT_LOCK_BEAT + k * 0.25));
  const locked = lockFrames.filter((lf) => frame >= lf).length;
  const shown = [...digits].map((ch, i) => {
    if (ch === ' ') return ' ';
    const k = slots.findIndex((d) => d.i === i);
    if (k < locked) return ch;
    return String(Math.floor(hash2d(frame, i, 557) * 10));
  }).join('');
  return { shown, locked, total: slots.length, lockFrames };
}

/** Ring hour, alpha and direction: runs with the film's day, freezes in the brake, spins back in the rewind. */
function ringOf(shot, localF, len) {
  if (!shot.ring) return { hour: shot.id === 'overture' ? 2.6 : 7.0, alpha: 0, frozen: false, reverse: false };
  const u = clamp(localF / len, 0, 1);
  const hour = lerp(shot.ring[0], shot.ring[1], u);
  let alpha = 0.82;
  if (shot.id === 'dawnClock') alpha *= smoothstep(0, 8, localF);
  if (shot.frozen) alpha = 0.3;
  if (shot.id === 'coda') alpha = 0.62 * smoothstep(0, (shot.fadeFrames ?? 6) + 4, localF);
  return { hour: ((hour % 24) + 24) % 24, alpha, frozen: !!shot.frozen, reverse: !!shot.reverse };
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const fEff = f + (Number.isFinite(dt) ? dt : 0);
  const timing = frameToTime(fEff, NATIVE_FPS, DURATION_SEC);
  const fi = Math.floor(fEff);

  const idx = shotIndexAt(fi);
  const shot = CUT_SHEET[idx];
  const [a, b] = shotFrames(shot);
  const len = Math.max(1, b - a);
  const localF = fi - a;

  let view;
  if (shot.kind === 'grid') view = mosaicView(fi, params.shutter);
  else if (shot.kind === 'rewind') view = rewindView(localF, params.shutter);
  else if (shot.kind === 'flicker') view = flickerView(shot, localF, params.shutter);
  else view = viewOfShot(shot, localF, params.shutter);
  view = { ...view, push: pushOf(shot, localF, len) };

  const hardStop = shot.kind === 'black';
  const fadeIn = shot.fadeFrames ? smoothstep(0, shot.fadeFrames, localF) : 1;
  const nightness = hardStop ? 0
    : shot.kind === 'grid' ? 0.35
      : shot.kind === 'brake' ? 0 : 1 - daylightAt(view.hour);

  const count = countState(fi);
  const countAlpha = envelope(fi, COUNT_FRAMES[0], COUNT_FRAMES[1], 8, 3);
  const titleAlpha = envelope(fi, TITLE_FRAMES[0], TITLE_FRAMES[1], 8, 6);
  const endAlpha = envelope(fi, END_CARD_FROM, 400, 8, 1);

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t: timing.t,
      u: timing.u,
      act: timing.stage.act,
      beat: fEff / FRAMES_PER_BEAT,
      bar: Math.floor(fEff / (FRAMES_PER_BEAT * BEATS_PER_BAR)),
      shot: { id: shot.id, kind: shot.kind, index: idx, localF, len },
      view,
      hardStop,
      fadeIn,
      nightness,
      ring: ringOf(shot, localF, len),
      title: { alpha: titleAlpha, capsAlpha: envelope(fi, TITLE_FRAMES[0] + 6, TITLE_FRAMES[1], 8, 6) },
      count: {
        alpha: countAlpha,
        rule: easeOutCubic(clamp((fi - COUNT_FRAMES[0]) / FRAMES_PER_BEAT, 0, 1)),
        lineAlpha: envelope(fi, COUNT_FRAMES[0] + 6, COUNT_FRAMES[1], 8, 3),
        ...count,
      },
      endCard: {
        alpha: endAlpha,
        rule: easeOutCubic(clamp((fi - END_CARD_FROM) / 20, 0, 1)),
        capsAlpha: envelope(fi, END_CARD_FROM + 6, 400, 8, 1),
      },
      weave: {
        dx: (hash1d(fi, 7103) - 0.5) * 0.7,
        dy: (hash1d(fi, 9157) - 0.5) * 0.7,
      },
      params,
    },
  };
}
