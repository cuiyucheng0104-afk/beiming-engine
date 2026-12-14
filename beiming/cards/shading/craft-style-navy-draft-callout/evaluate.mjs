// 来源：本文件参考 肖雄 sy-style-100 固定快照里 20-blueprint 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/20-blueprint/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/navy-draft-callout data evaluator: 30fps 3-act choreography for nautical beacon blueprint-to-studio reveal.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import {
  clamp,
  easeInOutCubic,
  easeInOutSine,
  easeOutCubic,
  invLerp,
  lerp,
} from '../../_style-lib/noise.mjs';

export const CARD_ID = 'shading.craft-style-navy-draft-callout';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  explodeFactor: {
    type: 'number',
    unit: 'none',
    range: [0.25, 1.5],
    default: 1.0,
    coupling: 'view-transform',
  },
  lineGain: {
    type: 'number',
    unit: 'none',
    range: [0.6, 1.8],
    default: 1.0,
    coupling: 'resolution',
  },
  paperNavy: {
    type: 'color',
    unit: 'none',
    space: 'display',
    default: '#104296',
    coupling: 'view-transform',
  },
  scanGlow: {
    type: 'color',
    unit: 'none',
    space: 'display',
    default: '#7ccbff',
    coupling: 'view-transform',
  },
});

function segEase(t, t0, t1, fn = easeOutCubic) {
  return fn(clamp(invLerp(t0, t1, t), 0, 1));
}

export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const timing = frameToTime(f + sub, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;
  const u = timing.u;

  // Global opening fade-in (0.0 - 0.36s)
  const fadeIn = segEase(t, 0.0, 0.36, easeOutCubic);

  // Blueprint top-down plotter draw-on frontier in world Y (from top +3.90 down to -2.65)
  const revealProgress = segEase(t, 0.28, 2.35, easeInOutSine);
  const revealWorldY = lerp(3.90, -2.75, revealProgress);
  const frontierActive = t >= 0.25 && t <= 2.55 ? Math.sin(Math.PI * clamp(invLerp(0.25, 2.55, t), 0, 1)) : 0;

  // Vertical center axis & bottom-right engineering title block
  const axisAlpha = segEase(t, 0.45, 1.15, easeOutCubic);
  const titleBlockAlpha = segEase(t, 0.42, 1.02, easeOutCubic);

  // Exploded stack collapse (3.85s - 5.02s) with crisp damped mechanical lock settle
  const collapseU = clamp(invLerp(3.85, 5.02, t), 0, 1);
  let explodeRaw = 1 - easeInOutCubic(collapseU);
  if (t > 5.02) {
    const dtLock = t - 5.02;
    explodeRaw += 0.020 * Math.exp(-dtLock * 9.5) * Math.sin(dtLock * 38.0);
  }
  const explodeAmount = explodeRaw * params.explodeFactor;

  // Six staggered leader callouts: emerge 1.02s - 2.55s, retract cleanly 3.65s - 4.02s
  const calloutRetract = 1 - clamp(invLerp(3.65, 4.02, t), 0, 1);
  const calloutProgress = [];
  for (let i = 0; i < 6; i++) {
    const startT = 1.02 + i * 0.19;
    const grow = segEase(t, startT, startT + 0.56, easeOutCubic);
    calloutProgress.push(grow * calloutRetract);
  }

  // Dimension lines: exploded diameter + height (1.75s - 4.02s), compact assembled height (4.92s - 6.65s)
  const explodedDimAlpha = segEase(t, 1.75, 2.38, easeOutCubic) * calloutRetract;
  const assembledDimAlpha = segEase(t, 4.92, 5.26, easeOutCubic) * (t < 6.65 ? 1 : 0);

  // Horizontal scanline wipe transforming blueprint into dark studio product (5.20s - 6.55s)
  let scanLineY = -0.12;
  let scanActive = 0;
  if (t >= 5.20 && t <= 6.55) {
    const sU = easeInOutSine(clamp(invLerp(5.20, 6.55, t), 0, 1));
    scanLineY = lerp(-0.02, 1.03, sU);
    scanActive = Math.sin(Math.PI * clamp(invLerp(5.20, 6.55, t), 0, 1));
  } else if (t > 6.55) {
    scanLineY = 1.15;
  }

  // Continuous 3D perspective camera trajectory with generous top/bottom headroom
  const orbitU = easeInOutSine(u);
  const camYaw = lerp(0.56, -0.17, orbitU);
  const camDist = lerp(13.4, 9.25, segEase(t, 3.85, 9.4, easeInOutCubic));
  const targetX = lerp(0.0, -1.06, segEase(t, 6.35, 8.15, easeInOutCubic));
  const targetY = lerp(0.95, 0.88, segEase(t, 3.85, 6.1, easeInOutCubic));
  const camElev = lerp(2.35, 1.52, orbitU);
  const breathX = 0.009 * Math.sin(t * 1.15);
  const breathY = 0.006 * Math.sin(t * 1.55 + 0.9);
  const camEye = [
    Math.sin(camYaw) * camDist + breathX,
    targetY + camElev + breathY,
    Math.cos(camYaw) * camDist,
  ];
  const camTarget = [targetX, targetY, 0];

  // Product slow showcase turntable yaw & studio vertical sweep highlight in Act 3
  const productYaw = lerp(0.0, 0.56, segEase(t, 6.30, 10.0, easeInOutSine));
  const sweepU1 = clamp(invLerp(6.85, 8.60, t), 0, 1);
  const sweepU2 = clamp(invLerp(8.45, 9.95, t), 0, 1);
  const sweepAngle = t < 8.55
    ? lerp(-1.25, 1.25, easeInOutSine(sweepU1))
    : lerp(1.10, -0.50, easeInOutSine(sweepU2));
  const sweepStrength = t < 8.55
    ? 3.1 * Math.sin(Math.PI * sweepU1)
    : 1.65 * Math.sin(Math.PI * sweepU2);

  // Act 3 left hero caption emergence (7.15s - 7.95s)
  const heroCaptionAlpha = segEase(t, 7.15, 7.95, easeOutCubic);

  // Subtle internal beacon glow once scanline passes upper lens dome
  const beaconGlow = segEase(t, 5.45, 7.20, easeInOutCubic);

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u,
      act: timing.stage.act,
      stage: timing.stage,
      fadeIn,
      revealProgress,
      revealWorldY,
      frontierActive,
      axisAlpha,
      titleBlockAlpha,
      explodeAmount,
      calloutProgress,
      explodedDimAlpha,
      assembledDimAlpha,
      scanLineY,
      scanActive,
      camEye,
      camTarget,
      productYaw,
      sweepAngle,
      sweepStrength,
      heroCaptionAlpha,
      beaconGlow,
      params,
    },
  };
}
