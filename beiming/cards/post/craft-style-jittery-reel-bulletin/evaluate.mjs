// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 newsreel 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/newsreel/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/jittery-reel-bulletin, data side.
// One cinema-bulletin item cut to a hot-band clock: at the default 192 bpm a bar is exactly 30 frames at 24 fps,
// so every cut, slam, punch-in and label entrance falls on a whole frame. The item (Beiming's own):
// ident -> the harbour paper spins in ("unidentified at sea") -> chart of the track from open sea into port with a
// clock odometer -> soft harbour footage, the Kun surfaces by the lighthouse -> freeze, grease-pencil ring, identified.
// Every value is a pure function of the frame index. Pure isomorphic ES module.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInCubic, easeInOutCubic, easeOutBack, easeOutCubic, lerp, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'post.craft-style-jittery-reel-bulletin';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
/** Projected picture: 1.37:1, full height, black on both sides. */
export const GATE_ASPECT = 1.37;

export const PARAMS_SPEC = Object.freeze({
  bpm: { type: 'number', unit: 'bpm', range: [190, 220], default: 192, coupling: 'none' },
  weavePx: { type: 'number', unit: 'px', range: [0, 3], default: 1.1, coupling: 'resolution' },
  flicker: { type: 'number', unit: 'none', range: [0, 0.08], default: 0.035, coupling: 'none' },
  grain: { type: 'number', unit: 'none', range: [0, 0.15], default: 0.085, coupling: 'none' },
  printHighlight: { type: 'color', unit: 'none', space: 'display', default: '#F1EBDD', coupling: 'view-transform' },
  printShadow: { type: 'color', unit: 'none', space: 'display', default: '#110F0C', coupling: 'view-transform' },
});

// ---- Script, in beats (a bar is 4 beats). ----

/** Shots butt end to end; `in` names the punctuation that brings each one on (each kind used once). */
export const CUT_SHEET = Object.freeze([
  Object.freeze({ key: 'ident', from: 0, to: 6, in: 'snap' }),
  Object.freeze({ key: 'paper', from: 6, to: 14, in: 'iris-cut' }),
  Object.freeze({ key: 'chart', from: 14, to: 20, in: 'wipe', inBeats: 0.8 }),
  Object.freeze({ key: 'harbor', from: 20, to: 28, in: 'clock', inBeats: 1 }),
  Object.freeze({ key: 'freeze', from: 28, to: 32, in: 'freeze' }),
]);

export const HITS = Object.freeze({
  beamsOn: 0.4,
  titleLand: [1, 2.6],
  titleZh: [2.2, 3.2],
  dateLine: [3, 3.8],
  identIris: [4.6, 6],
  paperFly: [6, 8],
  paperSlam: 8,
  paperPush: [8.5, 12],
  paperPunch: [12, 12.35],
  paperRing: [12.4, 13.5],
  chartDots: [15, 18],
  chartStar: 18,
  chartPush: [18.4, 20],
  odometer: [14.6, 18],
  kunRise: [21.5, 25],
  spout: 24,
  freeze: 28,
  freezeRing: [28.05, 28.75],
  freezeArrow: [28.5, 29],
});
/** The item ends on an iris closing onto the evidence (seconds, so it always lands on the last frame). */
export const END_IRIS_SEC = Object.freeze([9.4, 9.95]);

/** Place-and-date cards: Latin line over one Chinese line, top left of the gate. */
export const PLACE_CARDS = Object.freeze([
  Object.freeze({ shot: 'paper', from: 8.2, to: 13.9, en: 'BEIMING · DEC 14', zh: '北冥', zhFace: 'brush' }),
  Object.freeze({ shot: 'harbor', from: 21.2, to: 31.2, en: 'HARBOR · 18:40', zh: '回航中', zhFace: 'sans' }),
]);

/** Subtitle cues: one Chinese line over one Latin line, never wrapped. */
export const SUB_CUES = Object.freeze([
  Object.freeze({ from: 8.3, to: 13.8, zh: '远洋中有未识别…', en: 'SOMETHING HUGE IS OUT AT SEA!' }),
  Object.freeze({ from: 14.6, to: 19.8, zh: '导航已发送提醒', en: 'THE HARBOR GETS THE WORD!' }),
  Object.freeze({ from: 28.4, to: 40, zh: '已识别', en: 'IDENTIFIED: THE KUN!' }),
]);

/** Chart labels sit in screen space next to their map anchors. */
export const CHART_LABELS = Object.freeze([
  Object.freeze({ id: 'sea', at: 15, en: 'OPEN SEA', zh: '远洋', zhFace: 'sans' }),
  Object.freeze({ id: 'harbor', at: 18, en: 'BEIMING', zh: '北冥', zhFace: 'brush' }),
]);

export const ODOMETER = Object.freeze({ fromMin: 6 * 60, toMin: 18 * 60 + 40 });

// ---- Clock helpers. ----

const span = (x, a, b) => clamp((x - a) / (b - a), 0, 1);
const within = (x, [a, b]) => span(x, a, b);

export function shotIndexAt(beat) {
  let idx = 0;
  for (let i = 0; i < CUT_SHEET.length; i++) if (beat >= CUT_SHEET[i].from) idx = i;
  return idx;
}

/** Damped vertical jolt (reference px) after a slam, in seconds since the hit. */
function jolt(sec, amp) {
  if (sec < 0) return 0;
  return amp * Math.exp(-sec * 6) * Math.sin(sec * 26);
}

function identState(b, t) {
  const on = b < HITS.beamsOn ? 0 : clamp(1 - 0.5 * Math.exp(-(b - HITS.beamsOn) * 2.5), 0, 1);
  const kTitle = within(b, HITS.titleLand);
  return {
    beams: on,
    flash: b >= HITS.beamsOn ? Math.exp(-(b - HITS.beamsOn) * 2.2) : 0,
    sweep: t,
    burstRot: t * 0.1,
    globeR: lerp(36, 142, easeOutCubic(span(b, 0.2, 2.6))),
    globeSpin: t * 1.25,
    title: { scale: lerp(2.2, 1, easeOutBack(kTitle, 1.4)), alpha: b < HITS.titleLand[0] ? 0 : clamp(kTitle * 3, 0, 1) },
    zh: easeOutCubic(within(b, HITS.titleZh)),
    date: easeOutCubic(within(b, HITS.dateLine)),
    iris: 1 - easeInCubic(within(b, HITS.identIris)),
  };
}

function paperState(b, bps) {
  const bb = Math.min(b, 14);
  const u = within(bb, HITS.paperFly);
  const pose = (uu) => ({ scale: 0.03 + 0.97 * Math.pow(uu, 2.2), rot: 2.25 * Math.PI * 2 * Math.pow(1 - uu, 1.4) });
  const ghosts = u < 1
    ? [0.07, 0.14].map((lag, i) => ({ ...pose(clamp(u - lag, 0, 1)), alpha: i === 0 ? 0.34 : 0.17 })).filter((g) => g.scale > 0.035)
    : [];
  const sinceSlam = (bb - HITS.paperSlam) / bps;
  return {
    spinU: u,
    ...pose(u),
    ghosts,
    bounce: sinceSlam >= 0 ? 1 + 0.035 * Math.exp(-sinceSlam * 9) * Math.cos(sinceSlam * 28) : 1,
    push: easeInOutCubic(within(bb, HITS.paperPush)),
    punch: easeOutCubic(within(bb, HITS.paperPunch)),
    ring: within(bb, HITS.paperRing),
  };
}

function chartState(b) {
  const bb = clamp(b, 14, 20);
  const [d0, d1] = HITS.chartDots;
  const steps = d1 - d0;
  const seg = clamp(Math.floor(bb - d0), 0, steps);
  // the track is laid down a beat at a time, like a telegraph tapping out the route
  const frac = seg < steps ? easeOutCubic(span(bb - d0 - seg, 0, 0.6)) : 0;
  const dots = bb < d0 ? 0 : clamp((seg + frac) / steps, 0, 1);
  const fade = 1 - span(bb, 19.6, 20);
  return {
    dots,
    star: easeOutBack(span(bb, HITS.chartStar, HITS.chartStar + 0.6), 2),
    starRing: span(bb, HITS.chartStar, HITS.chartStar + 1.4),
    push: easeInOutCubic(within(bb, HITS.chartPush)),
    minutes: lerp(ODOMETER.fromMin, ODOMETER.toMin, easeInOutCubic(within(bb, HITS.odometer))),
    odometerAlpha: easeOutCubic(span(bb, 14.8, 15.2)) * fade,
    labels: CHART_LABELS.map((l) => ({ ...l, alpha: easeOutCubic(span(bb, l.at, l.at + 0.5)) * fade })),
  };
}

function harborState(b, bps) {
  const bf = Math.min(b, HITS.freeze);
  const time = (bf - 20) / bps;
  return {
    time,
    rise: easeInOutCubic(within(bf, HITS.kunRise)),
    spoutSec: (bf - HITS.spout) / bps,
    push: lerp(1, 1.05, span(bf, 20, HITS.freeze)),
    shakeX: (valueNoise2d(time * 2.2, 0.5, 91) - 0.5) * 3,
    shakeY: (valueNoise2d(time * 2.2, 7.5, 93) - 0.5) * 2.4,
    frozen: b >= HITS.freeze,
  };
}

function freezeState(b, t) {
  return {
    ring: within(b, HITS.freezeRing),
    arrow: within(b, HITS.freezeArrow),
    iris: 1 - easeInCubic(span(t, END_IRIS_SEC[0], END_IRIS_SEC[1])),
  };
}

function transitionAt(b) {
  for (let i = 1; i < CUT_SHEET.length; i++) {
    const s = CUT_SHEET[i];
    if (s.inBeats && b >= s.from && b < s.from + s.inBeats) {
      return { type: s.in, u: easeInOutCubic(span(b, s.from, s.from + s.inBeats)), from: CUT_SHEET[i - 1].key, to: s.key };
    }
  }
  return null;
}

function subtitleState(b, bps) {
  // the strip is held through gaps shorter than a second so it never blinks
  const runs = [];
  for (const c of SUB_CUES) {
    const last = runs.at(-1);
    if (last && (c.from - last[1]) / bps < 1) last[1] = c.to;
    else runs.push([c.from, c.to]);
  }
  const lead = 0.25 * bps;
  let band = 0;
  for (const [r0, r1] of runs) band = Math.max(band, Math.min(span(b, r0 - lead, r0), 1 - span(b, r1, r1 + lead)));
  const cue = SUB_CUES.find((c) => b >= c.from - 0.15 && b < c.to);
  return {
    band,
    cue: cue ? { zh: cue.zh, en: cue.en, alpha: Math.min(span(b, cue.from - 0.15, cue.from + 0.2), 1 - span(b, cue.to - 0.2, cue.to)) } : null,
  };
}

function placeCardState(b, bps) {
  const card = PLACE_CARDS.find((c) => b >= c.from && b < c.to);
  if (!card) return null;
  return {
    en: card.en,
    zh: card.zh,
    zhFace: card.zhFace,
    pull: easeOutCubic(span(b, card.from, card.from + 0.22 * bps)),
    alpha: 1 - span(b, card.to - 0.15 * bps, card.to),
  };
}

/** Print defects: per-frame flicker, gate weave, scratches that live several frames, one-frame dust. */
function printState(f, t, b, bps, p) {
  const flick = 1 + p.flicker * (0.8 * (2 * hash1d(f, 401) - 1) + 0.5 * Math.sin(t * Math.PI * 2 * 2.7));
  const scratches = [];
  for (let k = 0; k < 3; k++) {
    const life = 8 + k;
    const epoch = Math.floor((f + k * 5) / life);
    const id = epoch * 3 + k;
    if (hash1d(id, 503) > 0.5) continue;
    const age = f + k * 5 - epoch * life;
    scratches.push({
      id: `${k}:${epoch}`,
      x: 0.06 + hash1d(id, 505) * 0.88 + age * (hash1d(id, 507) - 0.5) * 0.0016,
      y0: hash1d(id, 509) * 0.4,
      y1: 1 - hash1d(id, 511) * 0.3,
      w: 1 + hash1d(id, 513) * 1.2,
      tone: hash1d(id, 515) > 0.5 ? 1 : -1,
      alpha: 0.12 + hash1d(id, 517) * 0.12,
    });
  }
  const dust = [];
  const nDust = Math.floor(hash1d(f, 601) * 5);
  for (let k = 0; k < nDust; k++) {
    const s = f * 17 + k * 5;
    dust.push({
      x: hash1d(s, 603),
      y: hash1d(s, 605),
      r: 0.8 + hash1d(s, 607) * 2.4,
      squash: 0.4 + hash1d(s, 609) * 0.6,
      dark: hash1d(s, 611) > 0.35,
    });
  }
  return {
    flicker: flick,
    weave: {
      x: p.weavePx * (2 * valueNoise2d(t * 5.5, 0.37, 71) - 1),
      y: p.weavePx * 1.35 * (2 * valueNoise2d(t * 5.5, 4.1, 73) - 1),
    },
    jolt: jolt((b - HITS.paperSlam) / bps, 10) + jolt((b - HITS.freeze) / bps, 7),
    scratches,
    dust,
    grainSeed: (Math.imul(f + 1, 0x9e3779b1) ^ 0x51ed27) | 0,
  };
}

export function evaluate(_ctx = {}, givenParams = {}, frame = 0, _dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? Math.max(0, Math.round(frame)) : 0;
  const timing = frameToTime(f, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;
  const bps = params.bpm / 60;
  const b = t * bps;
  const index = shotIndexAt(b);
  const shot = CUT_SHEET[index];
  const transition = transitionAt(b);
  const visible = new Set([shot.key, transition?.from].filter(Boolean));
  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      beat: b,
      act: timing.stage.act,
      params,
      shot: { index, key: shot.key, from: shot.from, to: shot.to },
      transition,
      ident: visible.has('ident') ? identState(b, t) : null,
      paper: visible.has('paper') ? paperState(b, bps) : null,
      chart: visible.has('chart') ? chartState(b) : null,
      harbor: visible.has('harbor') || visible.has('freeze') ? harborState(b, bps) : null,
      freeze: visible.has('freeze') ? freezeState(b, t) : null,
      type: {
        placeCard: placeCardState(b, bps),
        subtitle: subtitleState(b, bps),
      },
      print: printState(f, t, b, bps, params),
    },
  };
}
