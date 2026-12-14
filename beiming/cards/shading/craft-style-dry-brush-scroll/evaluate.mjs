// 来源：本文件参考 肖雄 sy-style-100 固定快照里 18-ink 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/18-ink/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/dry-brush-scroll data evaluator:
// 30fps continuous Xuan-paper ink-bloom opening, 5-plane depth-parallax glide,
// coastal pine/junk choreography, vertical dry-brush calligraphy & vermilion seal press.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import {
  clamp,
  easeInOutSine,
  easeInQuad,
  easeOutCubic,
  easeOutQuad,
  invLerp,
  lerp,
  smoothstep,
} from '../../_style-lib/noise.mjs';

export const CARD_ID = 'shading.craft-style-dry-brush-scroll';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  dryBrushStrength: { type: 'number', unit: 'none', range: [0.1, 1.0], default: 0.62, coupling: 'resolution' },
  mistDensity: { type: 'number', unit: 'none', range: [0.1, 1.0], default: 0.68, coupling: 'none' },
  paperGrain: { type: 'number', unit: 'none', range: [0.05, 0.45], default: 0.2, coupling: 'resolution' },
  paperTint: { type: 'color', unit: 'none', space: 'display', default: '#f3ede2', coupling: 'view-transform' },
  vermilionAccent: { type: 'color', unit: 'none', space: 'display', default: '#c93b2b', coupling: 'view-transform' },
});

function winEase(t, t0, t1, easeFn = easeOutCubic) {
  return easeFn(clamp(invLerp(t0, t1, t), 0, 1));
}

export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const timing = frameToTime(f + sub, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;

  // Act 1: Ink drop falls from top edge and impacts Xuan paper at t = 0.44s
  const dropStart = 0.08;
  const impactSec = 0.44;
  const impactNormX = 0.50;
  const impactNormY = 0.43;
  const dropActive = t >= dropStart && t < impactSec;
  const dropFallU = clamp(invLerp(dropStart, impactSec, t), 0, 1);
  const dropNormY = lerp(-0.08, impactNormY, easeInQuad(dropFallU));

  // Capillary radial ink bloom expands rapidly, then core wash settles into distant peaks
  const bloomAge = Math.max(0, t - impactSec);
  const bloomRadiusPx = t < impactSec
    ? 0
    : 860 * (1 - Math.exp(-bloomAge * 1.48)) + 24 * bloomAge;
  const bloomCoreInk = t < impactSec
    ? 0
    : 0.88 * Math.exp(-bloomAge * 2.05) * clamp(bloomAge / 0.055, 0, 1);
  const bloomRimInk = t < impactSec
    ? 0
    : 0.30 * Math.exp(-bloomAge * 1.55) * smoothstep(0.03, 0.22, bloomAge);

  // Smooth continuous 3D camera glide into layered mountain depth planes (t = 2.4s -> 10.0s)
  const camU = easeInOutSine(clamp(invLerp(2.4, 10.2, t), 0, 1));
  const camera = {
    x: lerp(0.0, 0.92, camU),
    y: lerp(3.05, 2.82, camU),
    z: lerp(0.0, 3.05, camU),
  };

  // Sequential layer reveals: far archipelago -> mid ranges -> main peak -> near reef -> crag/pine -> sea/junk
  const reveal = {
    skyWash: smoothstep(0.46, 1.85, t),
    farRange: winEase(t, 0.56, 2.15, easeOutCubic),
    midFarRange: winEase(t, 0.78, 2.38, easeOutCubic),
    mainPeak: winEase(t, 1.02, 2.62, easeOutCubic),
    nearReef: winEase(t, 1.45, 2.95, easeOutCubic),
    cliffCrag: winEase(t, 1.85, 3.30, easeOutCubic),
    pineCanopy: winEase(t, 2.45, 4.20, easeOutCubic),
    sunDisc: smoothstep(2.15, 3.45, t),
    seaRipples: winEase(t, 2.65, 3.95, easeOutCubic),
    sailJunk: winEase(t, 3.05, 3.80, easeOutCubic),
  };

  // Beiming single-masted lug-sail junk gliding peacefully across the misty bay
  const junkU = clamp(invLerp(3.05, 10.0, t), 0, 1);
  const junk = {
    worldX: lerp(-2.85, 0.55, junkU),
    worldZ: 14.9,
    bobY: 0.028 * Math.sin(t * 2.15 + 0.4),
    sailSwell: 0.5 + 0.5 * Math.sin(t * 1.35),
  };

  // Drifting mist offsets (world-rate parallax phases)
  const mistDrift = {
    far: t * 0.032,
    mid: t * 0.048,
    waist: t * 0.056,
    near: t * 0.068,
  };

  // Act 3: Vertical calligraphy on quiet left margin + pressed carved vermilion seal
  const titleChars = [
    winEase(t, 5.65, 6.18, easeInOutSine), // 北
    winEase(t, 6.15, 6.72, easeInOutSine), // 冥
  ];
  const subChars = [
    winEase(t, 6.95, 7.22, easeOutQuad), // 飞
    winEase(t, 7.18, 7.46, easeOutQuad), // 白
    winEase(t, 7.42, 7.72, easeOutQuad), // 卷
  ];

  // Carved vermilion seal stamp press at t = 8.05s
  const sealStart = 8.05;
  const sealU = clamp(invLerp(sealStart, sealStart + 0.24, t), 0, 1);
  const seal = {
    active: t >= sealStart,
    alpha: easeOutQuad(sealU),
    scale: t >= sealStart ? 1 + 0.34 * Math.pow(1 - sealU, 3) : 1.34,
  };

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      drop: {
        active: dropActive,
        normX: impactNormX,
        normY: dropNormY,
      },
      bloom: {
        impactNormX,
        impactNormY,
        radiusPx: bloomRadiusPx,
        coreInk: bloomCoreInk,
        rimInk: bloomRimInk,
      },
      camera,
      reveal,
      junk,
      mistDrift,
      titleChars,
      subChars,
      seal,
      params,
    },
  };
}
