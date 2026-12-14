// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 caption-news 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/caption-news/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/subtitle-bar-bulletin, data side. One beat clock drives everything: the cut sheet (every cut on a whole
// beat, so on the half-second grid at 120 bpm), the caption chunks that slam in one after another with a single
// keyword block, the number hook that is already on screen at frame 4, the freeze-and-question, the two-column
// reply ledger and the circle callout. Every value is a pure function of the frame index.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInCubic, easeInOutCubic, easeOutBack, easeOutCubic, lerp } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'post.craft-style-subtitle-bar-bulletin';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
/** Plates are painted 16:9; scene x is measured in frame heights from the centre. */
export const ASPECT = 16 / 9;

export const PARAMS_SPEC = Object.freeze({
  bpm: { type: 'number', unit: 'bpm', range: [96, 144], default: 120, coupling: 'none' },
  keyColor: { type: 'color', unit: 'none', space: 'display', default: '#FFC52E', coupling: 'view-transform' },
  alertColor: { type: 'color', unit: 'none', space: 'display', default: '#F2483A', coupling: 'view-transform' },
  grade: { type: 'number', unit: 'none', range: [0, 1.5], default: 1, coupling: 'none' },
  grain: { type: 'number', unit: 'none', range: [0, 0.12], default: 0.035, coupling: 'none' },
});

// ---- Script. All times are in beats (one beat = 60 / bpm seconds). ----

export const CUT_SHEET = Object.freeze([
  Object.freeze({ key: 'dusk', from: 0, to: 5, credit: 'PLATE 01 · CODE-DRAWN', push: [1, 1.035] }),
  Object.freeze({ key: 'shadow', from: 5, to: 10, credit: 'PLATE 02 · CODE-DRAWN', push: [1.02, 1.045], freezeAt: 7 }),
  Object.freeze({ key: 'split', from: 10, to: 15, credit: 'PLATES 03 / 04 · CODE-DRAWN' }),
  Object.freeze({ key: 'surface', from: 15, to: 20, credit: 'PLATE 05 · CODE-DRAWN', push: [1, 1.03], punchAt: 15.2 }),
]);

/** Each caption: one Chinese line in 2-3 chunks (at most one keyword chunk) plus one English line. */
export const CAPTION_SHEET = Object.freeze([
  Object.freeze({
    from: 5.1,
    to: 10,
    chunks: [{ text: '远洋中' }, { text: '未识别', key: true }],
    en: 'Something unidentified is moving below.',
  }),
  Object.freeze({
    from: 10.1,
    to: 15,
    chunks: [{ text: '导航' }, { text: '已发送' }, { text: '提醒', key: true }],
    en: 'The navigation net alerted every boat.',
  }),
  Object.freeze({
    from: 15.8,
    to: 21,
    size: 1.22,
    chunks: [{ text: '已识别' }, { text: '航未止', key: true }],
    en: 'Identified: the Kun, heading north. Boats sail on.',
  }),
]);

export const HOOK = Object.freeze({
  kicker: '距吴淞口',
  value: 1260,
  unit: 'km',
  en: '1,260 km out from the Wusong river mouth',
  kickerAt: 0.12,
  numberAt: 0.24,
  rollEnd: 1.2,
  enAt: 0.6,
  exitFrom: 4.5,
  exitTo: 5,
});

export const SPLIT_SHEET = Object.freeze({
  sides: Object.freeze([
    Object.freeze({ label: '未回复', en: 'NO REPLY', value: 8, tone: 'alert' }),
    Object.freeze({ label: '已回复', en: 'REPLIED', value: 92, tone: 'key' }),
  ]),
  dateline: '12.14 · 18:40',
  tally: Object.freeze({ word: '回复', count: 412, of: 448, tail: '/ 448 BOATS' }),
  openFrom: -0.28,
  openTo: 0.4,
  rollFrom: 0.7,
  rollTo: 3.6,
  tallyAt: 3.9,
});

export const CHROME = Object.freeze({
  channel: '北冥',
  topic: '远洋',
  topicEn: 'OPEN SEA DESK',
  sourceWord: '导航',
  sourceLabel: 'NAV LOG · 2026.12.14',
});

export const CALLOUT = Object.freeze({ label: 'KUN', note: '38 m', circleFrom: 15.6, circleTo: 16.2, labelAt: 16, radius: 0.13 });

// ---- Scene geometry shared with the plate painter. ----

/** The shadow under the surface: x across (frame heights, centre 0), y down, heading points at the head. */
export const KUN_SHADOW = Object.freeze({ halfLen: 0.3, x0: 0.25, y0: 0.02, vx: -0.045, vy: 0.008, heading: Math.PI - 0.22 });

export function kunShadowPose(tp) {
  const k = KUN_SHADOW;
  return { x: k.x0 + k.vx * tp, y: k.y0 + k.vy * tp, heading: k.heading };
}

/** The back breaking the surface in the last shot (u, v in frame fractions, halfLen in frame heights). */
export const KUN_HUMP = Object.freeze({ u: 0.64, waterV: 0.57, halfLen: 0.17, height: 0.098 });

// ---- Clock helpers. ----

const span = (x, a, b) => clamp((x - a) / (b - a), 0, 1);
/** Slam: oversized to settled with a small overshoot. */
const slam = (k, from = 1.28) => lerp(from, 1, easeOutBack(k, 1.5));
const appear = (k) => clamp(k * 3, 0, 1);

export function shotIndexAt(beat) {
  let idx = 0;
  for (let i = 0; i < CUT_SHEET.length; i++) if (beat >= CUT_SHEET[i].from) idx = i;
  return idx;
}

function timecode(sec, fps) {
  const s = Math.floor(sec + 1e-9);
  const ff = Math.round((sec - s) * fps);
  const p2 = (n) => String(n).padStart(2, '0');
  return `${p2(Math.floor(s / 60))}:${p2(s % 60)}:${p2(ff)}`;
}

function plateState(shot, b, bps) {
  const local = (b - shot.from) / bps;
  const ease = easeInOutCubic(span(b, shot.from, shot.to));
  if (shot.key === 'dusk') {
    return { key: 'dusk', time: local, zoom: lerp(shot.push[0], shot.push[1], ease), focus: [0.5, 0.52], sat: 1, open: 1 };
  }
  if (shot.key === 'shadow') {
    const fz = shot.freezeAt;
    const tFrozen = (Math.min(b, fz) - shot.from) / bps;
    const pose = kunShadowPose((fz - shot.from) / bps);
    const focus = [0.5 + pose.x / ASPECT, 0.5 + pose.y];
    const zPush = lerp(shot.push[0], shot.push[1], easeInOutCubic(span(Math.min(b, fz), shot.from, fz)));
    const kp = easeOutCubic(span(b, fz, fz + 0.5));
    const zoom = zPush * lerp(1, 1.12, kp) * (1 + 0.03 * span(b, fz + 0.5, shot.to));
    return { key: 'shadow', time: tFrozen, zoom, focus, sat: lerp(1, 0.45, kp), open: 1 };
  }
  if (shot.key === 'split') {
    const open = easeOutCubic(span(b, shot.from + SPLIT_SHEET.openFrom, shot.from + SPLIT_SHEET.openTo));
    return { key: 'split', time: local + 0.3, zoom: 1, focus: [0.5, 0.5], sat: 1, open };
  }
  const h = KUN_HUMP;
  const punch = b < shot.punchAt ? 1 : lerp(1, 1.2, easeOutCubic(span(b, shot.punchAt, shot.punchAt + 0.6)));
  return {
    key: 'surface',
    time: local,
    zoom: lerp(shot.push[0], shot.push[1], ease) * punch,
    focus: [h.u, h.waterV - h.height * 0.55],
    sat: 1,
    open: 1,
  };
}

function captionState(b) {
  const cap = CAPTION_SHEET.find((c) => b >= c.from && b < c.to);
  if (!cap) return null;
  const chunks = cap.chunks.map((c, i) => {
    const c0 = cap.from + 0.08 + i * 0.24;
    const k = span(b, c0, c0 + 0.26);
    return {
      text: c.text,
      key: Boolean(c.key),
      shown: b >= c0,
      scale: slam(k),
      alpha: appear(k),
      wipe: c.key ? easeOutCubic(span(b, c0 + 0.1, c0 + 0.34)) : 0,
    };
  });
  return { chunks, en: cap.en, enAlpha: easeOutCubic(span(b, cap.from + 0.2, cap.from + 0.56)), size: cap.size ?? 1 };
}

function hookState(b) {
  const H = HOOK;
  if (b < H.kickerAt || b >= H.exitTo) return null;
  const kk = span(b, H.kickerAt, H.kickerAt + 0.26);
  const kn = span(b, H.numberAt, H.numberAt + 0.26);
  const roll = easeOutCubic(span(b, H.numberAt, H.rollEnd));
  return {
    kicker: { text: H.kicker, scale: slam(kk), alpha: appear(kk) },
    number: { value: Math.round(H.value * roll), unit: H.unit, scale: slam(kn, 1.42), alpha: b >= H.numberAt ? appear(kn) : 0 },
    en: H.en,
    enAlpha: easeOutCubic(span(b, H.enAt, H.enAt + 0.36)),
    exit: easeInCubic(span(b, H.exitFrom, H.exitTo)),
  };
}

function freezeState(shot, b, bps, plate) {
  if (shot.key !== 'shadow' || b < shot.freezeAt) return null;
  const fz = shot.freezeAt;
  const k = easeOutCubic(span(b, fz + 0.2, fz + 0.6));
  return {
    k,
    cx: plate.focus[0],
    cy: plate.focus[1],
    w: lerp(0.46, 0.38, k),
    h: lerp(0.44, 0.34, k),
    timecode: timecode(fz / bps, NATIVE_FPS),
  };
}

function splitState(shot, b) {
  if (shot.key !== 'split') return null;
  const S = SPLIT_SHEET;
  const roll = easeOutCubic(span(b, shot.from + S.rollFrom, shot.from + S.rollTo));
  const kt = span(b, shot.from + S.tallyAt, shot.from + S.tallyAt + 0.26);
  return {
    divider: easeOutCubic(span(b, shot.from - 0.2, shot.from + 0.3)),
    sides: S.sides.map((s, i) => {
      const l0 = shot.from + 0.4 + i * 0.3;
      return {
        label: s.label,
        en: s.en,
        tone: s.tone,
        alpha: easeOutCubic(span(b, l0, l0 + 0.4)),
        value: Math.round(s.value * roll),
        arrived: roll >= 1,
      };
    }),
    dateline: { text: S.dateline, alpha: easeOutCubic(span(b, shot.from + 1.2, shot.from + 1.6)) },
    tally: { ...S.tally, scale: slam(kt), alpha: b >= shot.from + S.tallyAt ? appear(kt) : 0 },
  };
}

function calloutState(shot, plate, b) {
  if (shot.key !== 'surface' || b < CALLOUT.circleFrom) return null;
  const kl = span(b, CALLOUT.labelAt, CALLOUT.labelAt + 0.26);
  return {
    cx: plate.focus[0],
    cy: plate.focus[1],
    r: CALLOUT.radius,
    circle: easeInOutCubic(span(b, CALLOUT.circleFrom, CALLOUT.circleTo)),
    label: CALLOUT.label,
    note: CALLOUT.note,
    labelScale: slam(kl),
    labelAlpha: b >= CALLOUT.labelAt ? appear(kl) : 0,
  };
}

function flashAt(shot, b) {
  // A 1-2 frame white flash marks the freeze and the turn; nothing else in the film dissolves.
  if (shot.key === 'shadow' && b >= shot.freezeAt) return 0.9 * (1 - span(b, shot.freezeAt, shot.freezeAt + 0.28));
  if (shot.key === 'surface') return 0.85 * (1 - span(b, shot.from, shot.from + 0.14));
  return 0;
}

export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = timing.t;
  const bps = params.bpm / 60;
  const b = t * bps;
  const index = shotIndexAt(b);
  const shot = CUT_SHEET[index];
  const plate = plateState(shot, b, bps);
  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      beat: b,
      act: timing.stage.act,
      params,
      shot: { index, key: shot.key, from: shot.from, to: shot.to, credit: shot.credit },
      plate,
      flash: flashAt(shot, b),
      hook: hookState(b),
      caption: captionState(b),
      freeze: freezeState(shot, b, bps, plate),
      split: splitState(shot, b),
      callout: calloutState(shot, plate, b),
      chrome: {
        bug: easeOutCubic(span(b, 0.3, 0.8)),
        source: shot.key === 'split' ? easeOutCubic(span(b, shot.from + 0.6, shot.from + 1.0)) : 0,
        credit: shot.credit,
      },
    },
  };
}
