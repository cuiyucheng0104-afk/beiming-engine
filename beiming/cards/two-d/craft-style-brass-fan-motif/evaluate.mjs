// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 art-deco 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/art-deco/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/brass-fan-motif data side: a 120 BPM cue sheet (12 frames a beat at 24 fps) for a film that
// unfolds from one vertical axis — sea gate, doors split at the seam, the 鲲 rises on twos inside a
// crown of brass fans, then a stepped title plaque and counted bulbs. Pure, deterministic in frame.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, lerp } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-brass-fan-motif';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const BEAT_SEC = 0.5;

export const PARAMS_SPEC = Object.freeze({
  accentColor: { type: 'color', unit: 'none', space: 'display', default: '#C2412D', coupling: 'view-transform' },
  jewelColor: { type: 'color', unit: 'none', space: 'display', default: '#17524F', coupling: 'view-transform' },
  rayCount: { type: 'integer', unit: 'none', range: [24, 96], default: 60, coupling: 'none' },
  fanRibs: { type: 'integer', unit: 'none', range: [5, 15], default: 9, coupling: 'none' },
  glow: { type: 'number', unit: 'none', range: [0, 1.5], default: 0.8, coupling: 'none' },
});

// Glyphs the repo font subsets actually carry (fonts/LICENSE.md); comp may only draw SCREEN_TEXT.
export const FONT_SUBSETS = Object.freeze({
  MaShanZheng: '北冥',
  NotoSansSC: '05:4 远洋聘书·回复截止6识别中…未能导航吴淞口23kmAI眼镜品牌短片概念样提醒距还有分钟已发送0123456789%',
  Barlow: '0123456789:·…%. kmAIKM',
});
export const SCREEN_TEXT = Object.freeze({
  title: Object.freeze({ family: 'MaShanZheng', text: '北冥' }),
  subtitle: Object.freeze({ family: 'NotoSansSC', text: '远洋' }),
  gauge: Object.freeze({ family: 'Barlow', labels: Object.freeze(['0', '3', '6', '9']) }),
});

// Cue sheet in seconds. Story hits (gauge ticks, door split, fans, plaque, bulbs) land on the 120 BPM grid.
export const CUES = Object.freeze({
  spark: [0, 0.35],
  axis: [0.15, 0.9],
  wallRays: [0.35, 1.5],
  arch: [0.6, 2.0],
  doorPanels: [1.0, 2.0],
  grille: [1.5, 2.0],
  gaugeTicks: Object.freeze([2.0, 2.5, 3.0]),
  doorSheen: [2.85, 3.35],
  doorsOpen: [3.25, 4.25],
  horizonRays: [3.4, 4.6],
  dolly: [3.75, 5.5],
  kunRise: [4.5, 6.25],
  splash: [4.85, 6.0],
  fanOpen: Object.freeze([5.0, 5.5, 6.0, 6.5]),
  fanOpenDur: 0.3,
  crownArcs: [6.3, 7.1],
  crownSheen: [6.6, 7.3],
  plaque: [7.0, 7.6],
  titleRise: [7.45, 7.95],
  subtitle: [7.7, 8.2],
  wings: [7.95, 8.45],
  bulbOn: Object.freeze([8.0, 8.25, 8.5, 8.75, 9.0]),
  titleSheen: [8.55, 9.55],
  chase: 9.25,
});

export const BULB_COUNT = 9;
export const FAN_COUNT = 7;
export const DOOR_MAX_RAD = (105 * Math.PI) / 180;
export const BULB_FLASH = 1.6;
export const BULB_SETTLE_SEC = 0.18;
export const BULB_IDLE = 0.08;

// Gate geometry (world units, Y up; 1 unit = 1 px at the façade before the push-in).
export const GATE = Object.freeze({
  holeHalfW: 190,
  holeBottom: -320,
  holeTop: 60,
  hubY: 60,
  grilleR: 150,
  archGap: 20,
  archBaseHalfW: 205,
});
export const EYE_START = 989;
export const KUN = Object.freeze({ z: -3000, height: 1000, yStart: -740, yEnd: 250, seaY: -220 });

const span = (t, [a, b]) => clamp((t - a) / (b - a), 0, 1);

/** Firm in-out travel that arrives slightly past the stop and settles back, like a latch catching. */
export function latch(p, overshoot = 0.05) {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const travel = 0.8;
  if (p < travel) return easeInOutCubic(p / travel) * (1 + overshoot);
  const q = (p - travel) / (1 - travel);
  return 1 + overshoot * Math.cos(q * Math.PI * 1.5) * (1 - q);
}

/** Bulb brightness: dark glass, an ignition flash of 1.6x that settles to 1 in 0.18 s. */
export function bulbLevel(t, tOn) {
  if (t < tOn - 1e-9) return BULB_IDLE;
  return 1 + (BULB_FLASH - 1) * Math.max(0, 1 - (t - tOn) / BULB_SETTLE_SEC);
}

/** Left half of stepped arch k (base → apex), in world units; mirror x for the right half. */
export function archHalf(k, arcSteps = 24) {
  const hw = GATE.archBaseHalfW + k * GATE.archGap;
  const pts = [[-hw, GATE.holeBottom], [-hw, 60], [-hw + 24, 60], [-hw + 24, 105], [-hw + 48, 105], [-hw + 48, 150]];
  const r = hw - 48;
  for (let i = 1; i <= arcSteps; i++) {
    const a = Math.PI - (i / arcSteps) * (Math.PI / 2);
    pts.push([Math.cos(a) * r, 150 + Math.sin(a) * r]);
  }
  return pts;
}

/** Seven fan sectors around the sun, index -3..3 with 0 pointing straight up; pairs share a cue. */
export function fanCrownLayout() {
  const spread = (150 * Math.PI) / 180;
  const step = spread / FAN_COUNT;
  const out = [];
  for (let j = -3; j <= 3; j++) {
    out.push({ j, dir: -Math.PI / 2 + j * step, half: step * 0.47, cue: CUES.fanOpen[Math.abs(j)] });
  }
  return out;
}

/** Nine bulbs along the plaque's lower rail, lit from the centre outward in mirrored pairs. */
export function bulbLayout() {
  const out = [];
  for (let i = 0; i < BULB_COUNT; i++) {
    const ring = Math.abs(i - (BULB_COUNT - 1) / 2);
    out.push({ i, dx: (i - (BULB_COUNT - 1) / 2) * 54, ring, cue: CUES.bulbOn[ring] });
  }
  return out;
}

function eyeZAt(t) {
  const a = lerp(EYE_START, 950, easeInOutCubic(clamp(t / CUES.dolly[0], 0, 1)));
  const b = lerp(a, -520, easeInOutCubic(span(t, CUES.dolly)));
  return lerp(b, -600, clamp((t - CUES.dolly[1]) / (DURATION_SEC - CUES.dolly[1]), 0, 1));
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  if (!Number.isFinite(dt)) throw Object.assign(new Error(`${CARD_ID}: dt must be finite`), { code: 'usage.bad-argument' });
  const f = Number.isFinite(frame) ? Math.max(0, Math.round(frame)) : 0;
  const timing = frameToTime(f, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;
  // The creature is drawn on twos (12 drawings a second); camera, light and bulbs run on ones.
  const fTwos = f - (f % 2);
  const tk = fTwos / NATIVE_FPS;

  const gaugeValue = 3 * CUES.gaugeTicks.reduce((s, at) => s + latch(clamp((t - at) / 0.12, 0, 1), 0.12), 0);
  const doorP = latch(span(t, CUES.doorsOpen), 0.04);
  const rise = latch(span(tk, CUES.kunRise), 0.05);

  const fans = fanCrownLayout().map((fan) => ({
    j: fan.j,
    dir: fan.dir,
    half: fan.half,
    open: latch(clamp((t - fan.cue) / CUES.fanOpenDur, 0, 1), 0.08),
  }));
  const bulbs = bulbLayout().map((b) => {
    let level = bulbLevel(t, b.cue);
    if (t >= CUES.chase) {
      const head = ((t - CUES.chase) * 10) % 6;
      level += 0.45 * Math.max(0, 1 - Math.abs(b.ring - head));
    }
    return { i: b.i, dx: b.dx, ring: b.ring, level: Number(level.toFixed(5)) };
  });

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      beat: Math.floor(t / BEAT_SEC),
      spark: 1 - span(t, CUES.spark) * 0.6,
      axis: easeOutCubic(span(t, CUES.axis)),
      wallRays: easeOutCubic(span(t, CUES.wallRays)),
      arch: easeInOutCubic(span(t, CUES.arch)),
      doorPanels: easeInOutCubic(span(t, CUES.doorPanels)),
      grille: easeOutCubic(span(t, CUES.grille)),
      gaugeValue,
      doorSheen: lerp(-0.2, 1.2, span(t, CUES.doorSheen)),
      doorAngle: doorP * DOOR_MAX_RAD,
      eyeZ: eyeZAt(t),
      horizonRays: easeOutCubic(span(t, CUES.horizonRays)),
      dawn: easeInOutCubic(clamp((t - 3.4) / 4.5, 0, 1)),
      kun: {
        drawFrame: fTwos,
        y: lerp(KUN.yStart, KUN.yEnd, rise),
        fin: 0.82 + 0.18 * Math.sin(tk * Math.PI * 2 * 0.9),
        tail: 0.55 + 0.45 * easeOutCubic(clamp((tk - 5.5) / 0.75, 0, 1)),
      },
      splash: span(t, CUES.splash),
      fans,
      crownArcs: easeInOutCubic(span(t, CUES.crownArcs)),
      crownSheen: lerp(-0.2, 1.2, span(t, CUES.crownSheen)),
      plaque: span(t, CUES.plaque),
      titleRise: easeOutCubic(span(t, CUES.titleRise)),
      subtitle: easeOutCubic(span(t, CUES.subtitle)),
      wings: latch(span(t, CUES.wings), 0.06),
      bulbs,
      titleSheen: lerp(-0.2, 1.2, span(t, CUES.titleSheen)),
      seaPhase: t * 0.21,
      postSheen: ((t * 0.37) % 1.4) - 0.2,
      params,
    },
  };
}
