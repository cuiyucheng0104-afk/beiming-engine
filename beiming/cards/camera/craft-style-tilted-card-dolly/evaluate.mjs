// 来源：本文件参考 肖雄 sy-style-100 固定快照里 16-pagecam 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/16-pagecam/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/tilted-card-dolly data evaluator:
// Deterministic 30fps choreography for 2.5D tilted dark-UI floating cards, Z-layer separation,
// optical focus rack, floating 3D pointer click ripple, timeline spring flight, and dolly push-in.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'camera.craft-style-tilted-card-dolly';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  tiltYawDeg: { type: 'number', unit: 'deg', range: [-32, -4], default: -19, coupling: 'none' },
  tiltPitchDeg: { type: 'number', unit: 'deg', range: [2, 18], default: 8, coupling: 'none' },
  depthSpread: { type: 'number', unit: 'none', range: [0.3, 2.0], default: 1.15, coupling: 'scene-scale' },
  dollyScale: { type: 'number', unit: 'none', range: [1.05, 1.65], default: 1.13, coupling: 'none' },
  accentColor: { type: 'color', unit: 'none', space: 'display', default: '#687eff', coupling: 'view-transform' },
});

/** Logical workspace panel descriptors (centered workspace: 1066 x 600 units). */
export const PANEL_LAYOUT = Object.freeze([
  Object.freeze({ id: 'lib', x: -533, y: -250, w: 240, h: 344, baseZ: -64, stagger: 0.16 }),
  Object.freeze({ id: 'ins', x: 293, y: -250, w: 240, h: 344, baseZ: -38, stagger: 0.24 }),
  Object.freeze({ id: 'mon', x: -283, y: -250, w: 566, h: 344, baseZ: 0, stagger: 0.20 }),
  Object.freeze({ id: 'top', x: -533, y: -300, w: 1066, h: 40, baseZ: 28, stagger: 0.08 }),
  Object.freeze({ id: 'tl', x: -533, y: 104, w: 1066, h: 196, baseZ: 74, stagger: 0.30 }),
]);

/** Analytical damped-harmonic step response for snappy UI spring settlement. */
export function dampedSpring(elapsedSec, stiffness = 135, damping = 16.5) {
  if (elapsedSec <= 0) return 0;
  const omega = Math.sqrt(Math.max(1, stiffness));
  const zeta = damping / (2 * omega);
  if (zeta < 0.999) {
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    const decay = Math.exp(-zeta * omega * elapsedSec);
    return 1 - decay * (Math.cos(wd * elapsedSec) + (zeta * omega / wd) * Math.sin(wd * elapsedSec));
  }
  const decay = Math.exp(-omega * elapsedSec);
  return 1 - decay * (1 + omega * elapsedSec);
}

function windowEase(t, startSec, spanSec) {
  return easeInOutCubic(clamp((t - startSec) / Math.max(1e-4, spanSec), 0, 1));
}

export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const sub = Number.isFinite(dt) && Math.abs(dt) < 1 ? dt : 0;
  const timing = frameToTime(f + sub, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;

  // Act 1 -> Act 2 layer separation ramps cleanly to 1.0, then eases to a poised 0.60 hero tilt in Act 3
  // so both the 9.1s poster and final dolly clearly retain unmistakable tilted floating-card depth
  // while keeping the glowing AI pill, inspector sliders, and crimson-playhead timeline framed cleanly.
  const openSep = windowEase(t, 1.05, 1.30);
  const settleSep = windowEase(t, 6.35, 1.90);
  const layerSep = openSep * lerp(1.0, 0.60, settleSep);

  // Camera dolly push-in into the central hero monitor during Act 3.
  // Act 2 holds at 0.85 wide studio framing so the Act 3 push to dollyScale (1.13) delivers a +33% dolly
  // while keeping the top-right AI pill, inspector percentages, and foreground timeline cleanly inside frame.
  const introScale = lerp(0.80, 0.96, windowEase(t, 0.0, 1.10));
  const dollyPush = windowEase(t, 6.25, 2.25);
  const cameraScale = introScale * lerp(1.0, 0.885, layerSep * (1 - dollyPush)) * lerp(1.0, params.dollyScale / 0.96, dollyPush);

  // 3D perspective tilt angles (yaw/pitch) & calibrated pan offsetting right-side perspective expansion.
  const yawDeg = params.tiltYawDeg * layerSep;
  const pitchDeg = params.tiltPitchDeg * layerSep;
  const panX = lerp(0, -34, dollyPush) + 12 * layerSep * (1 - dollyPush * 0.70);
  const panY = lerp(0, 26, dollyPush) + 14 * layerSep * (1 - dollyPush * 0.65);

  // Optical depth-of-field focal plane: locks onto foreground timeline during assembly,
  // then racks smoothly back to the central monitor (z = 0) before playback peaks.
  const focusRack = windowEase(t, 5.05, 0.95);
  const focusDepth = lerp(74 * params.depthSpread, 0, focusRack);

  // Per-panel spring entry, separated world Z depth, opacity, and calibrated DoF blur radius.
  const panels = {};
  for (let i = 0; i < PANEL_LAYOUT.length; i++) {
    const spec = PANEL_LAYOUT[i];
    const sp = dampedSpring(t - spec.stagger, 128, 16.0);
    const clampedSp = clamp(sp, 0, 1.08);
    const entryOffsetZ = (1 - clamp(sp, 0, 1)) * -420;
    const entryOffsetY = (1 - clamp(sp, 0, 1)) * 38;
    const targetZ = spec.baseZ * layerSep * params.depthSpread;
    const z = targetZ + entryOffsetZ;
    const dofDelta = Math.abs(targetZ - focusDepth);
    const blurPx = dofDelta * 0.020 * layerSep * (1 - dollyPush * 0.35);
    panels[spec.id] = {
      id: spec.id,
      z: Number(z.toFixed(2)),
      yOffset: Number(entryOffsetY.toFixed(2)),
      spring: Number(clampedSp.toFixed(4)),
      opacity: Number(clamp(sp * 1.45, 0, 1).toFixed(4)),
      blurPx: Number(clamp(blurPx, 0, 3.1).toFixed(2)),
    };
  }

  // 3D floating pointer cursor: glides from lower canvas up to top-bar AI action pill,
  // clicks at t = 3.48s, then drifts down toward the populated timeline and fades out before dolly-in.
  const clickTime = 3.48;
  const hopToBtn = windowEase(t, 2.05, 1.25);
  const hopToTl = windowEase(t, 4.05, 1.15);
  const curStart = [40, 175];
  const curBtn = [444, -280];
  const curTl = [-40, 195];
  const curX = lerp(lerp(curStart[0], curBtn[0], hopToBtn), curTl[0], hopToTl);
  const curY = lerp(lerp(curStart[1], curBtn[1], hopToBtn), curTl[1], hopToTl);
  const curZ = 104 * layerSep * params.depthSpread + 24;
  const curAlpha = clamp((t - 1.95) * 3.8, 0, 1) * (1 - clamp((t - 6.20) * 3.0, 0, 1));
  const clickDip = t >= clickTime - 0.04 && t <= clickTime + 0.14 ? 0.84 : 1.0;
  const buttonPress = t >= clickTime - 0.04 && t <= clickTime + 0.18 ? 0.92 : 1.0;
  const rippleProgress = t > clickTime ? clamp((t - clickTime) / 0.68, 0, 1) : 0;
  const buttonPhase = t < clickTime ? 0 : t < 4.85 ? 1 : 2;

  // Timeline assembly triggered by the AI button click: 8 clips fly in 3D space, 4 captions pop, waveform wipes.
  const clipProgress = [];
  for (let c = 0; c < 8; c++) {
    const a = dampedSpring(t - 3.62 - c * 0.10, 165, 14.8);
    clipProgress.push(Number(clamp(a, 0, 1.04).toFixed(4)));
  }
  const captionProgress = [];
  for (let k = 0; k < 4; k++) {
    const a = dampedSpring(t - 4.55 - k * 0.14, 210, 13.8);
    captionProgress.push(Number(clamp(a, 0, 1.10).toFixed(4)));
  }
  const waveformReveal = windowEase(t, 4.25, 1.05);

  // Live inspector slider adjustments reacting after the click.
  const sliderBoost = easeOutCubic(smoothstep(3.65, 5.05, t));
  const sliderValues = [
    Number(lerp(0.76, 0.90, sliderBoost).toFixed(3)),
    Number(lerp(0.52, 0.68, sliderBoost).toFixed(3)),
    Number(lerp(0.30, 0.50, sliderBoost).toFixed(3)),
    Number(lerp(0.58, 0.74, sliderBoost).toFixed(3)),
    Number(lerp(0.44, 0.62, sliderBoost).toFixed(3)),
  ];

  // Monitor playback & crimson playhead sweep (starts cleanly at t = 5.10s).
  const playStart = 5.10;
  const isPlaying = t >= playStart;
  const playTimeSec = isPlaying ? t - playStart : 0;
  const playheadU = isPlaying ? clamp(playTimeSec / (DURATION_SEC - playStart), 0, 1) : 0;

  // Closing hero title badge settles smoothly before t = 8.9s (ready for 9.1s poster extraction).
  const titleAlpha = smoothstep(8.00, 8.70, t);

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t: Number(t.toFixed(4)),
      u: Number(timing.u.toFixed(4)),
      act: timing.stage.act,
      actName: timing.stage.name,
      layerSep: Number(layerSep.toFixed(4)),
      dollyPush: Number(dollyPush.toFixed(4)),
      cameraScale: Number(cameraScale.toFixed(4)),
      yawDeg: Number(yawDeg.toFixed(3)),
      pitchDeg: Number(pitchDeg.toFixed(3)),
      panX: Number(panX.toFixed(2)),
      panY: Number(panY.toFixed(2)),
      focusDepth: Number(focusDepth.toFixed(2)),
      focusRack: Number(focusRack.toFixed(4)),
      panels,
      cursor: {
        x: Number(curX.toFixed(2)),
        y: Number(curY.toFixed(2)),
        z: Number(curZ.toFixed(2)),
        alpha: Number(curAlpha.toFixed(4)),
        scale: clickDip,
      },
      buttonPress,
      buttonPhase,
      rippleProgress: Number(rippleProgress.toFixed(4)),
      clipProgress,
      captionProgress,
      waveformReveal: Number(waveformReveal.toFixed(4)),
      sliderValues,
      isPlaying,
      playTimeSec: Number(playTimeSec.toFixed(4)),
      playheadU: Number(playheadU.toFixed(4)),
      titleAlpha: Number(titleAlpha.toFixed(4)),
      params,
    },
  };
}
