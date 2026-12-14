// 来源：本文件参考 肖雄 sy-style-100 固定快照里 15-variety 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/15-variety/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/bubble-lettering-burst data evaluator:
// 30fps 6-beat variety-show bubble-lettering choreography: drop splash, foam bubble boil,
// star-salt rain, suspense clasp nudge, climax pearl burst, and 5-star approval stamp finale.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import {
  clamp,
  easeInOutSine,
  easeInQuad,
  easeOutBack,
  easeOutCubic,
  lerp,
} from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-bubble-lettering-burst';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

export const IMPACT_DROP_SEC = 0.62;
export const IMPACT_OPEN_SEC = 7.22;
export const STAMP_SLAM_SEC = 8.92;

export const PARAMS_SPEC = Object.freeze({
  outlineScale: { type: 'number', unit: 'none', range: [0.6, 1.6], default: 1.0, coupling: 'resolution' },
  punchIntensity: { type: 'number', unit: 'none', range: [0.0, 1.5], default: 1.0, coupling: 'none' },
  candyGold: { type: 'color', unit: 'none', space: 'display', default: '#ffc824', coupling: 'view-transform' },
  contourInk: { type: 'color', unit: 'none', space: 'display', default: '#2d0b4e', coupling: 'view-transform' },
  stampVermilion: { type: 'color', unit: 'none', space: 'display', default: '#f22e3e', coupling: 'view-transform' },
});

function springPopIn(t, t0, dur = 0.30, overshoot = 2.15) {
  if (t < t0) return 0;
  return easeOutBack(clamp((t - t0) / dur, 0, 1), overshoot);
}

function snapPopOut(t, t1, dur = 0.18) {
  if (t <= t1) return 1;
  return 1 - easeInQuad(clamp((t - t1) / dur, 0, 1));
}

function decayImpulse(t, t0, rate = 7.2) {
  if (t < t0) return 0;
  return Math.exp(-(t - t0) * rate);
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = timing.t;
  const pAmp = params.punchIntensity;

  // --- Shell & pearl physical animation (100% Beiming tidal pearl-shell subject) ---
  const dropSpan = clamp((t - 0.16) / (IMPACT_DROP_SEC - 0.16), 0, 1);
  const shellDropY = t < IMPACT_DROP_SEC ? lerp(-340, 0, easeInQuad(dropSpan)) : 0;
  const sinceDrop = Math.max(0, t - IMPACT_DROP_SEC);
  const shellSquash = t < IMPACT_DROP_SEC
    ? 1 + 0.08 * dropSpan
    : 1 - 0.24 * Math.exp(-sinceDrop * 5.6) * Math.cos(sinceDrop * 21);

  const splashProgress = t < IMPACT_DROP_SEC ? 0 : clamp(sinceDrop / 0.95, 0, 1);
  const bubbleActivity = easeInOutSine(clamp((t - 1.55) / 2.2, 0, 1));
  const rimIridescence = easeInOutSine(clamp((t - 3.1) / 2.6, 0, 1));
  const saltProgress = clamp((t - 4.95) / 1.15, 0, 1);

  // Brass pearl-pick enters from top-right during suspense window (6.45s - 8.20s)
  const pickIn = easeInOutSine(clamp((t - 6.45) / 0.62, 0, 1));
  const pickOut = easeInOutSine(clamp((t - 7.68) / 0.48, 0, 1));
  const pickVisible = t > 6.42 && t < 8.22;
  const pickNudge = t > IMPACT_OPEN_SEC - 0.08 && t < 7.65 ? 1 : 0;

  // Shell upper valve opens sharply with elastic bounce at IMPACT_OPEN_SEC
  const preCracked = lerp(0.03, 0.16, bubbleActivity);
  const openT = clamp((t - IMPACT_OPEN_SEC) / 0.56, 0, 1);
  const valveOpenRad = t < IMPACT_OPEN_SEC
    ? preCracked
    : lerp(preCracked, 1.06, easeOutBack(openT, 1.35));
  const pearlGlow = t < IMPACT_OPEN_SEC
    ? 0.12 * bubbleActivity + 0.08 * rimIridescence
    : clamp(0.25 + 0.75 * easeOutCubic(clamp((t - IMPACT_OPEN_SEC) / 0.42, 0, 1)), 0, 1);
  const nectarRipple = t < IMPACT_OPEN_SEC ? 0 : clamp((t - IMPACT_OPEN_SEC) / 1.5, 0, 1);

  // --- Camera push, zoom punches, shake, exposure dip & hit flash ---
  const dropPunch = decayImpulse(t, IMPACT_DROP_SEC, 7.2) * pAmp;
  const openPunch = decayImpulse(t, IMPACT_OPEN_SEC, 6.4) * pAmp;
  const stampPunch = decayImpulse(t, STAMP_SLAM_SEC, 8.8) * 0.42 * pAmp;

  const suspenseDim = easeInOutSine(clamp((t - 6.45) / 0.40, 0, 1))
    * (1 - easeInOutSine(clamp((t - 7.16) / 0.10, 0, 1)));
  const camPush = easeInOutSine(clamp((t - 6.25) / 1.15, 0, 1)) * 0.24
    - easeInOutSine(clamp((t - 8.50) / 1.05, 0, 1)) * 0.15;
  const camZoom = 1
    + camPush
    + dropPunch * 0.12
    + openPunch * 0.16
    + stampPunch * 0.05;

  const shakeAmp = (dropPunch * 9.5 + openPunch * 14.0 + stampPunch * 5.5);
  const camShakeX = Math.sin(t * 67 + 0.4) * shakeAmp;
  const camShakeY = Math.cos(t * 59 + 1.1) * shakeAmp * 0.82;
  const hitFlash = clamp(Math.max(dropPunch * 0.58, openPunch * 0.76, stampPunch * 0.26), 0, 0.88);
  const exposureShift = clamp(
    0.45 * dropPunch + 0.65 * openPunch - 0.24 * suspenseDim,
    -0.30,
    0.85,
  );

  // --- Six distinct variety-show bubble lettering beat envelopes ---
  const beat1Impact = springPopIn(t, IMPACT_DROP_SEC + 0.02, 0.28, 2.25) * snapPopOut(t, 1.78, 0.18);
  const beat1bMint = springPopIn(t, 1.38, 0.30, 2.1) * snapPopOut(t, 2.75, 0.18);

  const beat2JitterOut = snapPopOut(t, 4.92, 0.18);
  const beat2Chars = [0, 1, 2, 3].map((idx) => (
    springPopIn(t, 2.55 + idx * 0.085, 0.24, 2.2) * beat2JitterOut
  ));
  const beat2Pink = springPopIn(t, 3.05, 0.28, 2.0) * beat2JitterOut;
  const beat2Sticker = springPopIn(t, 3.20, 0.28, 2.15) * beat2JitterOut;

  const beat3Salt = springPopIn(t, 4.95, 0.28, 2.1) * snapPopOut(t, 6.28, 0.18);
  const beat3Hot = springPopIn(t, 5.55, 0.28, 2.2) * snapPopOut(t, 6.72, 0.18);

  const beat4Suspense = springPopIn(t, 6.48, 0.28, 1.95) * snapPopOut(t, 7.18, 0.09);

  const beat5Out = snapPopOut(t, 8.48, 0.16);
  const beat5Climax = springPopIn(t, IMPACT_OPEN_SEC + 0.02, 0.30, 2.3) * beat5Out;
  const beat5StickerL = springPopIn(t, IMPACT_OPEN_SEC + 0.14, 0.28, 2.15) * beat5Out;
  const beat5StickerR = springPopIn(t, IMPACT_OPEN_SEC + 0.22, 0.28, 2.15) * beat5Out;

  // Finale settles cleanly before t=9.1s (poster frame) and t=9.2s (contact sheet frame 6)
  const beat6Title = springPopIn(t, 8.54, 0.28, 2.1);
  const beat6Stars = [0, 1, 2, 3, 4].map((idx) => springPopIn(t, 8.68 + idx * 0.065, 0.22, 2.2));
  const beat6StampRaw = springPopIn(t, STAMP_SLAM_SEC, 0.22, 1.9);
  const beat6StampScale = t < STAMP_SLAM_SEC
    ? 0
    : beat6StampRaw * (1 + 0.52 * Math.exp(-(t - STAMP_SLAM_SEC) * 9.5));

  // Determine active beat index (1..6) for telemetry & selftest
  let activeBeat = 1;
  if (t >= 8.52) activeBeat = 6;
  else if (t >= IMPACT_OPEN_SEC) activeBeat = 5;
  else if (t >= 6.45) activeBeat = 4;
  else if (t >= 4.95) activeBeat = 3;
  else if (t >= 2.55) activeBeat = 2;

  const burstEnergy = clamp(
    Math.max(beat1Impact * 0.8, beat5Climax, beat6Title * 0.65, openPunch, dropPunch),
    0,
    1.35,
  );

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      activeBeat,
      shellDropY,
      shellSquash,
      splashProgress,
      bubbleActivity,
      rimIridescence,
      saltProgress,
      pickVisible,
      pickIn,
      pickOut,
      pickNudge,
      valveOpenRad,
      pearlGlow,
      nectarRipple,
      camZoom,
      camShakeX,
      camShakeY,
      hitFlash,
      exposureShift,
      suspenseDim,
      dropPunch,
      openPunch,
      stampPunch,
      burstEnergy,
      beats: {
        beat1Impact,
        beat1bMint,
        beat2Chars,
        beat2Pink,
        beat2Sticker,
        beat3Salt,
        beat3Hot,
        beat4Suspense,
        beat5Climax,
        beat5StickerL,
        beat5StickerR,
        beat6Title,
        beat6Stars,
        beat6StampScale,
      },
      params,
    },
  };
}
