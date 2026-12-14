// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 visual-investigation 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/visual-investigation/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 证据地图复盘 · data side: one event clock, five layouts, and when each piece of evidence cuts in.
// Pure isomorphic ES module: no host imports, no clocks, no global randomness.
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeInOutSine, easeOutCubic } from '../../_style-lib/noise.mjs';

export const CARD_ID = card.id;
export const NATIVE_FPS = 30;
export const RUNTIME_SEC = 10;
export const CUT_GRID_SEC = 0.5;

const hms = (h, m, s) => h * 3600 + m * 60 + s;

/** The one second every source agrees on: the back breaks the surface. */
export const MOMENT = hms(5, 54, 7);

/** Layouts change only on hard cuts; every cut sits on the half-second grid. */
export const LAYOUTS = Object.freeze([
  Object.freeze({ id: 'wire-chart', from: 0, to: 2.5 }),
  Object.freeze({ id: 'freeze-loupe', from: 2.5, to: 4.5 }),
  Object.freeze({ id: 'chart-push', from: 4.5, to: 5.5 }),
  Object.freeze({ id: 'plan-cones', from: 5.5, to: 7 }),
  Object.freeze({ id: 'evidence-map', from: 7, to: 10 }),
]);

/** Typeset messages that land on the clock (transcriptions, drawn on paper cards). */
export const WIRES = Object.freeze([
  Object.freeze({ stamp: hms(5, 50, 7), kind: '已发送', body: '距 2.3km' }),
  Object.freeze({ stamp: hms(5, 52, 31), kind: '回复', body: '识别中…' }),
  Object.freeze({ stamp: hms(5, 53, 58), kind: '提醒', body: '未能识别' }),
]);

/** Data-chart time axis (hydrophone level), shown at minute scale. */
export const AXIS_SPAN = Object.freeze([hms(5, 49, 30), hms(5, 54, 30)]);

const DIAL_FROM = hms(5, 49, 50);
const DIAL_TO = MOMENT - 0.5;
const DIAL_RUN = [0.15, 2.35];
/** Footage runs in real time for the last half second, then freezes. */
export const FREEZE_AT = 3.0;
export const RING_START = 3.1;
export const RING_SEC = 0.5;
export const LOUPE_AT = 3.75;
export const TRACE_AT = 3.9;
export const SYNC_LINK_AT = 4.05;

/** Evidence map: links converge on one zone, badges land one after another. */
export const LINK_COUNT = 5;
export const LINK_FIRST = 0.8;
export const LINK_STAGGER = 0.1;
export const LINK_SEC = 0.45;
export const BADGE_FIRST = 1.5;
export const BADGE_STAGGER = 0.12;

/** Seconds since midnight → event clock reading. */
export function eventClock(t) {
  if (t < LAYOUTS[1].from) {
    const k = clamp((t - DIAL_RUN[0]) / (DIAL_RUN[1] - DIAL_RUN[0]), 0, 1);
    return DIAL_FROM + (DIAL_TO - DIAL_FROM) * easeInOutSine(k);
  }
  return Math.min(MOMENT, DIAL_TO + (t - LAYOUTS[1].from));
}

/** Film time at which the clock first reads `sec` (bisection; the clock never runs backwards). */
export function filmTimeOfClock(sec) {
  let lo = 0;
  let hi = FREEZE_AT;
  if (eventClock(hi) < sec) return Infinity;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (eventClock(mid) >= sec) hi = mid;
    else lo = mid;
  }
  return hi;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** "05:54:07" — whole seconds, or with tenths when `tenths` is set. */
export function clockText(sec, tenths = false) {
  const whole = Math.floor(sec + 1e-6);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const base = `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
  if (!tenths) return base;
  const d = Math.floor((sec - whole) * 10 + 1e-6);
  return `${base}.${clamp(d, 0, 9)}`;
}

export function layoutAt(t) {
  let idx = LAYOUTS.length - 1;
  for (let i = 0; i < LAYOUTS.length; i++) {
    if (t < LAYOUTS[i].to) {
      idx = i;
      break;
    }
  }
  return { index: idx, ...LAYOUTS[idx], age: t - LAYOUTS[idx].from };
}

/** White cut-in flash: full on the cut frame, gone after `frames` frames. */
export function flashLevel(ageSec, frames) {
  const k = Math.floor(ageSec * NATIVE_FPS + 1e-6);
  if (ageSec < 0 || k >= frames) return 0;
  return 0.9 * (1 - k / frames);
}

const span = (t, a, d) => clamp((t - a) / d, 0, 1);

/** Hydrophone level in 0..1 for a clock reading (shared by the chart and the waveform thumbnail). */
export function hydrophoneLevel(sec) {
  const x = sec - AXIS_SPAN[0];
  const hum = 0.2 + 0.05 * Math.sin(x * 0.21) + 0.035 * Math.sin(x * 0.67 + 1.3) + 0.02 * Math.sin(x * 1.9 + 0.4);
  const approach = Math.max(0, sec - hms(5, 52, 31)) / (MOMENT - hms(5, 52, 31));
  const swell = 0.28 * approach * approach;
  const dt = sec - MOMENT;
  const spike = dt > -1.5 ? 0.62 * Math.exp(-(dt * dt) / 0.9) : 0;
  return clamp(hum + swell + spike, 0, 1);
}

/** Pure data evaluation for frame `f` (+ sub-frame `dt`). */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, RUNTIME_SEC);
  const layout = layoutAt(t);
  const flashes = p.flashFrames;

  const clock = eventClock(t);
  const frozen = t >= FREEZE_AT;

  // Layout 1 — messages land on the clock; a playhead carries the reading across the chart.
  const wires = WIRES.map((w) => {
    const landAt = filmTimeOfClock(w.stamp);
    const age = t - landAt;
    const landed = age >= 0;
    const chars = [...w.body].length;
    return {
      stamp: w.stamp,
      landed,
      age: landed ? age : -1,
      typed: landed ? Math.min(chars, Math.floor(Math.max(0, age - 0.1) / 0.06) + 1) : 0,
      leader: landed ? span(age, 0.12, 0.4) : 0,
      flash: landed ? flashLevel(age, flashes) : 0,
    };
  });
  const playhead = clamp((clock - AXIS_SPAN[0]) / (AXIS_SPAN[1] - AXIS_SPAN[0]), 0, 1);
  const spanBracket = span(t, 1.95, 0.3);

  // Layout 2 — freeze, circle clockwise, open the loupe, then the sound peak joins the same second.
  const ringSweep = easeOutCubic(span(t, RING_START, RING_SEC));
  const loupeAge = t - LOUPE_AT;
  const traceAge = t - TRACE_AT;
  const syncLink = span(t, SYNC_LINK_AT, 0.3);

  // Layout 3 — the sea chart pushes in on the site, then cuts to a plan drawn stroke by stroke.
  const pushK = easeInOutCubic(span(t, LAYOUTS[2].from, 0.9));
  const chartZoom = 1 + (p.chartPush - 1) * pushK;
  const targetBox = span(t, 4.85, 0.4);
  const pl = t - LAYOUTS[3].from;
  const planDraw = {
    track: span(pl, 0.1, 0.5),
    boat: pl >= 0.25 ? 1 : 0,
    ring: span(pl, 0.35, 0.6),
    cone: span(pl, 0.6, 0.4),
    buoy: pl >= 0.7 ? 1 : 0,
    bearing: span(pl, 0.8, 0.4),
    zone: span(pl, 1.15, 0.3),
  };

  // Layout 4 — evidence map: every source sends a red dashed link to the same zone; ticks land in turn.
  const ev = t - LAYOUTS[4].from;
  const links = Array.from({ length: LINK_COUNT }, (_, i) => span(ev, LINK_FIRST + i * LINK_STAGGER, LINK_SEC));
  const badges = Array.from({ length: LINK_COUNT }, (_, i) => {
    const age = ev - (BADGE_FIRST + i * BADGE_STAGGER);
    return age >= 0 ? age : -1;
  });
  const mapDraw = {
    surface: span(ev, 0.1, 0.4),
    body: span(ev, 0.2, 0.6),
    zone: ev >= 0.8 ? 1 : 0,
    zoneLabel: ev >= 1.0 ? 1 : 0,
    tailLabel: ev >= 1.9 ? 1 : 0,
    thumbs: [0.3, 0.35, 0.4, 0.45].map((a) => (ev >= a ? ev - a : -1)),
  };

  // One grain: five tiles cycled per frame, each with its own offset.
  const grainTile = ((Math.floor(frame) % 5) + 5) % 5;
  // Sync line used by the pixel filter: sweeps across once per layout length.
  const syncSweep = (t / 2.5) % 1;

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/evidence-chart-replay', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      layout: layout.id,
      layoutIndex: layout.index,
      layoutAge: layout.age,
      cutFlash: layout.index > 0 ? flashLevel(layout.age, flashes) : 0,
      clock,
      clockLabel: clockText(clock),
      clockFine: clockText(clock, true),
      frozen,
      freezeFlash: flashLevel(t - FREEZE_AT, flashes),
      wires,
      playhead,
      spanBracket,
      ringSweep,
      ringLabel: ringSweep >= 0.6,
      loupe: loupeAge >= 0 ? 1 : 0,
      loupeFlash: flashLevel(loupeAge, flashes),
      trace: traceAge >= 0 ? 1 : 0,
      traceFlash: flashLevel(traceAge, flashes),
      syncLink,
      chartZoom,
      targetBox,
      planDraw,
      links,
      badges,
      mapDraw,
      grainTile,
      syncSweep,
      pointerRed: p.pointerRed,
      sourceGrain: p.sourceGrain,
      flashFrames: flashes,
    },
  };
}
