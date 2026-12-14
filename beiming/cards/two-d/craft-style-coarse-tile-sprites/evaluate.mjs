// 来源：本文件参考 肖雄 sy-style-100 固定快照里 13-pixel 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/13-pixel/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/coarse-tile-sprites data evaluator:
// 30fps side-scrolling Beiming night-harbor pixel choreography:
// stone quay -> two bobbing wooden skiff hops -> arched tide-bridge pearl leap ->
// tossing lantern spark up to ignite the hexagonal harbor lighthouse & twin golden searchlight beams.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutSine, easeOutBack, easeOutCubic } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-coarse-tile-sprites';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

export const LOGIC_W = 320;
export const LOGIC_H = 180;
export const WORLD_W = 960;

export const QUAY_Y = 142;
export const CAPE_Y = 135;

export const BAY_INLET = Object.freeze([234, 412]);
export const SKIFF_CENTERS = Object.freeze([288, 358]);
export const ARCH_BRIDGE = Object.freeze([556, 668]);
export const CAPE_START_X = 728;
export const TOWER_CENTER_X = 858;
export const PEARL_POS = Object.freeze([614, 96]);

export const PARAMS_SPEC = Object.freeze({
  pixelSize: { type: 'integer', unit: 'px', range: [2, 8], default: 4, coupling: 'resolution' },
  ditherStrength: { type: 'number', unit: 'none', range: [0.0, 1.0], default: 1.0, coupling: 'view-transform' },
  lanternRadius: { type: 'number', unit: 'px', range: [12, 64], default: 38, coupling: 'resolution' },
  accentHue: { type: 'color', unit: 'none', space: 'display', default: '#dc4c3f', coupling: 'view-transform' },
  waterColor: { type: 'color', unit: 'none', space: 'display', default: '#34b2ac', coupling: 'view-transform' },
});

const START_TIME = 0.28;
const START_X = 38;
const RUN_SPEED = 106;
const STOP_X = TOWER_CENTER_X - 40;

// Four crisp parabolic jump arcs: quay->skiff1, skiff1->skiff2, skiff2->quay, and arched bridge pearl jump
const JUMP_ARCS = Object.freeze([
  Object.freeze({ startX: 222, endX: 282, baseA: QUAY_Y, baseB: QUAY_Y + 4, peakH: 28, splash: true }),
  Object.freeze({ startX: 294, endX: 352, baseA: QUAY_Y + 4, baseB: QUAY_Y + 4, peakH: 27, splash: true }),
  Object.freeze({ startX: 364, endX: 422, baseA: QUAY_Y + 4, baseB: QUAY_Y, peakH: 30, splash: false }),
  Object.freeze({ startX: 580, endX: 650, baseA: QUAY_Y - 5, baseB: QUAY_Y - 5, peakH: 35, splash: false }),
]);

export const PEARL_PICKUP_TIME = START_TIME + (PEARL_POS[0] - START_X) / RUN_SPEED;
export const ARRIVE_TIME = START_TIME + (STOP_X - START_X) / RUN_SPEED;
export const SPARK_LAUNCH_TIME = ARRIVE_TIME + 0.06;
export const TOWER_IGNITE_TIME = SPARK_LAUNCH_TIME + 0.44;
export const BANNER_START_TIME = 8.15;

export function groundHeightAt(worldX) {
  if (worldX >= BAY_INLET[0] && worldX < BAY_INLET[1]) return 999;
  if (worldX >= ARCH_BRIDGE[0] && worldX < ARCH_BRIDGE[1]) return 999;
  if (worldX >= CAPE_START_X) return CAPE_Y;
  return QUAY_Y;
}

export function bridgeDeckY(worldX) {
  const u = clamp((worldX - ARCH_BRIDGE[0]) / (ARCH_BRIDGE[1] - ARCH_BRIDGE[0]), 0, 1);
  return QUAY_Y - Math.round(Math.sin(u * Math.PI) * 7);
}

export function skiffBobAt(t, idx) {
  return Math.round(Math.sin(t * 2.8 + idx * 1.9) * 1.4);
}

export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const fEff = f + (Number.isFinite(dt) ? dt : 0);
  const timing = frameToTime(fEff, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;

  // Runner horizontal travel & arrival before the cape lighthouse
  let heroX = START_X + Math.max(0, t - START_TIME) * RUN_SPEED;
  let arrived = false;
  if (heroX >= STOP_X) {
    heroX = STOP_X;
    arrived = true;
  }

  // Baseline elevation on quay, bobbing skiffs, arched stone bridge, and cape terrace
  let heroY = heroX >= CAPE_START_X - 2 ? CAPE_Y : QUAY_Y;
  if (heroX >= ARCH_BRIDGE[0] && heroX < ARCH_BRIDGE[1]) {
    heroY = bridgeDeckY(heroX);
  } else if (heroX >= BAY_INLET[0] && heroX < BAY_INLET[1]) {
    const skIdx = heroX < 322 ? 0 : 1;
    heroY = QUAY_Y + 4 + skiffBobAt(t, skIdx);
  }

  let airborne = false;
  const landingEvents = [];
  for (let i = 0; i < JUMP_ARCS.length; i++) {
    const arc = JUMP_ARCS[i];
    if (heroX >= arc.startX && heroX < arc.endX) {
      const u = (heroX - arc.startX) / (arc.endX - arc.startX);
      const base = arc.baseA + (arc.baseB - arc.baseA) * u;
      heroY = base - arc.peakH * 4 * u * (1 - u);
      airborne = true;
    }
    const landTime = START_TIME + (arc.endX - START_X) / RUN_SPEED;
    landingEvents.push({
      worldX: arc.endX,
      baseY: arc.baseB,
      age: t - landTime,
      splash: arc.splash,
    });
  }

  // Celebratory leap after the lighthouse ignites
  let celebrating = false;
  if (t >= 8.70 && t < 9.26) {
    const u = (t - 8.70) / 0.56;
    heroY = CAPE_Y - 15 * 4 * u * (1 - u);
    airborne = true;
    celebrating = true;
  }

  // Integer camera scroll clamped cleanly within harbor world bounds
  const camX = Math.round(clamp(heroX - 114, 0, WORLD_W - LOGIC_W));
  const heroScreenX = Math.round(heroX - camX);
  const heroScreenY = Math.round(heroY);

  // Discrete 12 Hz 6-frame run cadence
  const strideFrame = (arrived && !airborne) || t < START_TIME
    ? 0
    : Math.floor(t * 12) % 6;

  // Sea-pearl pickup burst & HUD counter flash
  const pearlCollected = t >= PEARL_PICKUP_TIME;
  const pearlAge = t - PEARL_PICKUP_TIME;
  const pearlCount = pearlCollected ? 3 : 2;
  const hudFlash = pearlCollected && pearlAge < 0.56 && (Math.floor(t * 12) & 1) === 1;

  // Golden lantern spark arcing from hero's hand up into the lighthouse brazier
  const sparkP = clamp((t - SPARK_LAUNCH_TIME) / (TOWER_IGNITE_TIME - SPARK_LAUNCH_TIME), 0, 1);
  const sparkActive = t >= SPARK_LAUNCH_TIME && t < TOWER_IGNITE_TIME;
  const sparkFromX = STOP_X + 10;
  const sparkFromY = CAPE_Y - 14;
  const sparkToX = TOWER_CENTER_X;
  const sparkToY = CAPE_Y - 58;
  const sparkX = sparkFromX + (sparkToX - sparkFromX) * sparkP;
  const sparkY = sparkFromY + (sparkToY - sparkFromY) * sparkP - Math.sin(sparkP * Math.PI) * 24;

  // Lighthouse ignition, glowing rune tiers, twin sweeping searchlight beams, and warm doorway
  const towerLit = t >= TOWER_IGNITE_TIME;
  const towerPower = easeOutCubic(clamp((t - TOWER_IGNITE_TIME) / 0.58, 0, 1));
  const gateOpen = easeInOutSine(clamp((t - TOWER_IGNITE_TIME - 0.06) / 0.60, 0, 1));
  const beamSweep = (t - TOWER_IGNITE_TIME) * 1.15;

  // Milestone pixel banner & three stars (settled cleanly by t = 9.05s for poster)
  const bannerElapsed = Math.max(0, t - BANNER_START_TIME);
  const bannerVisible = t >= BANNER_START_TIME;
  const starScales = [0, 1, 2].map((idx) => {
    const v = clamp((bannerElapsed - 0.34 - idx * 0.16) / 0.22, 0, 1);
    return v > 0 ? easeOutBack(v) : 0;
  });

  // Normalized lantern coords for comp.process()
  const lanternNormX = clamp((heroScreenX + 8) / LOGIC_W, 0.05, 0.95);
  const lanternNormY = clamp((heroScreenY - 10) / LOGIC_H, 0.1, 0.9);

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      logicWidth: LOGIC_W,
      logicHeight: LOGIC_H,
      camX,
      heroX,
      heroY,
      heroScreenX,
      heroScreenY,
      strideFrame,
      airborne,
      arrived,
      celebrating,
      landingEvents,
      pearlCollected,
      pearlAge,
      pearlCount,
      hudFlash,
      sparkActive,
      sparkP,
      sparkX,
      sparkY,
      towerLit,
      towerPower,
      gateOpen,
      beamSweep,
      bannerVisible,
      bannerElapsed,
      starScales,
      lanternNormX,
      lanternNormY,
      params,
    },
  };
}
