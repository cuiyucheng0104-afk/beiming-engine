import assert from 'node:assert/strict';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { puppetHoldFrames: 3, paperEdgePx: 6, shadowDepth: 1.3, primaryColor: '#1f4975', accentColor: '#d94026' },
  frames: [0, 96, 192],
});

test('paper-puppet-chronicle: 1-on-2 puppet cadence quantization and south-pointing chariot invariant', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(5101, 'paper-puppet-kinematics');

  // Verify 1-on-2 hold: frame 24 and 25 share identical heldFrame & puppetStep
  const s24 = evalMod.evaluate(ctx, {}, 24, 0).styleState;
  const s25 = evalMod.evaluate(ctx, {}, 25, 0).styleState;
  const s26 = evalMod.evaluate(ctx, {}, 26, 0).styleState;
  assert.equal(s24.puppetStep, s25.puppetStep, '1-on-2 cadence must hold puppetStep across odd/even pair');
  assert.equal(s26.puppetStep, s24.puppetStep + 1, 'puppetStep must advance on next 1-on-2 beat');

  // Verify chariot spins widely in Act 2 while south-pointing pointer remains locked near 0 rad (due South)
  const sSpin = evalMod.evaluate(ctx, {}, 120, 0).styleState;
  assert.ok(sSpin.cartAngleRad > 2.5, `chariot should spin substantially in Act 2 (angle=${sSpin.cartAngleRad})`);
  assert.ok(Math.abs(sSpin.pointerWorldAngle) < 0.12, `south-pointing compass must stay locked near 0 rad (${sSpin.pointerWorldAngle})`);

  // Verify hero settlement by t=9.1s (frame 218 at 24fps)
  const sHero = evalMod.evaluate(ctx, {}, 218, 0).styleState;
  assert.ok(sHero.settleP > 0.99 && sHero.bannerIn > 0.99, 'hero composition & title banner must settle by t=9.1s');
});
