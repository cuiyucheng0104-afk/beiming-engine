// bm/paper-puppet-chronicle data evaluator: 24fps 1-on-2 hinged paper-puppet hops & south-pointing chariot kinematics.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import {
  cadenceIndex,
  clamp,
  easeInOutCubic,
  easeOutBack,
  easeOutCubic,
  quantizeFrame,
  smoothstep,
  TAU,
} from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-paper-puppet-chronicle';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  puppetHoldFrames: { type: 'integer', unit: 'frames', range: [1, 4], default: 2, coupling: 'fps' },
  paperEdgePx: { type: 'integer', unit: 'px', range: [2, 8], default: 4, coupling: 'resolution' },
  shadowDepth: { type: 'number', unit: 'none', range: [0.2, 1.5], default: 0.85, coupling: 'none' },
  primaryColor: { type: 'color', unit: 'none', space: 'display', default: '#2b5c8f', coupling: 'view-transform' },
  secondaryColor: { type: 'color', unit: 'none', space: 'display', default: '#68766e', coupling: 'view-transform' },
  accentColor: { type: 'color', unit: 'none', space: 'display', default: '#c93326', coupling: 'view-transform' },
});

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const fEff = f + (Number.isFinite(dt) ? dt : 0);
  const timing = frameToTime(fEff, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;

  // 1-on-2 (or puppetHoldFrames) quantized time for authentic stop-motion paper puppet hops
  const heldFrame = quantizeFrame(fEff, params.puppetHoldFrames);
  const puppetStep = cadenceIndex(fEff, params.puppetHoldFrames);
  const tHeld = clamp(heldFrame / NATIVE_FPS, 0, DURATION_SEC);

  // Act 1 (0..3.3s): Curtains lift, Inventor enters left, introduces south-pointing chariot
  const stageLift = easeOutCubic(smoothstep(0.0, 0.85, t));
  const inventorEnter = easeOutBack(smoothstep(0.15, 1.15, tHeld), 1.35);
  const act1Bubble = smoothstep(1.05, 1.45, t) * (1 - smoothstep(2.95, 3.25, t));

  // Act 2 (3.3..7.0s): Charioteer spins the chariot around the map loop while compass stays stubbornly SOUTH!
  const spinP = easeInOutCubic(smoothstep(3.35, 6.85, tHeld));
  const cartAngleRad = spinP * TAU * 1.5; // 540 degrees of comical spins & turns
  const cartOrbitX = Math.sin(spinP * TAU) * 145;
  const cartOrbitY = -Math.sin(spinP * Math.PI) * 52;
  // Stubborn south-pointing invariant: world pointer angle stays locked to 0 (due south/right-down indicator)
  // with tiny comical spring wobble when the cart spins fastest
  const pointerWorldAngle = Math.sin(tHeld * 14) * 0.06 * smoothstep(3.3, 4.0, tHeld) * (1 - smoothstep(6.6, 7.2, tHeld));
  const act2Bubble = smoothstep(3.75, 4.15, t) * (1 - smoothstep(6.55, 6.95, t));

  // Expressive jaw flap & hop height driven by quantized puppetStep
  const inventorHop = (tHeld < 3.2 || tHeld > 7.2) ? Math.abs(Math.sin(puppetStep * 0.65)) * (tHeld > 8.6 ? 2 : 14) : 4;
  const charioteerHop = tHeld > 3.1 ? Math.abs(Math.sin(puppetStep * 0.82 + 1.1)) * (tHeld > 8.4 ? 3 : 20) : 0;
  const jawFlapInventor = act1Bubble > 0.2 ? Math.abs(Math.sin(puppetStep * 1.3)) : 0.08;
  const jawFlapCharioteer = act2Bubble > 0.2 ? Math.abs(Math.sin(puppetStep * 1.5)) : 0.12;

  // Act 3 (7.0..10.0s): Map pin drops, chariot settles hero pose by t=8.9s, bottom cardstock title banner appears
  const pinDrop = easeOutBack(smoothstep(7.05, 7.65, t), 1.5);
  const settleP = easeOutCubic(smoothstep(7.0, 8.65, t));
  const bannerIn = easeOutCubic(smoothstep(7.25, 8.15, t));
  const sealStamp = easeOutBack(smoothstep(8.1, 8.7, t), 1.6);

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      heldFrame,
      puppetStep,
      tHeld,
      stageLift,
      inventorEnter: clamp(inventorEnter, 0, 1.15),
      act1Bubble,
      spinP,
      cartAngleRad,
      cartOrbitX,
      cartOrbitY,
      pointerWorldAngle,
      act2Bubble,
      inventorHop,
      charioteerHop,
      jawFlapInventor,
      jawFlapCharioteer,
      pinDrop: clamp(pinDrop, 0, 1.2),
      settleP,
      bannerIn,
      sealStamp: clamp(sealStamp, 0, 1.2),
      params,
    },
  };
}
