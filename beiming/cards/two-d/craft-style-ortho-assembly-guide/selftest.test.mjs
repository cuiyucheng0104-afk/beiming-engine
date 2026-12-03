import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { explodeSpread: 0.4, lineWeight: 3.2, safetyYellow: '#E89B22', paperTone: 0.85 },
  invalidParams: { explodeSpread: 5.0 },
  frames: [18, 132, 273],
});

test('two-d.craft-style-ortho-assembly-guide: 4-step assembly lock & safety-yellow fade to white', () => {
  const ctx = makeTestCtx();
  const s1 = evalMod.evaluate(ctx, {}, 30, 0).styleState;  // t = 1.0s (Step 1 active)
  const s3 = evalMod.evaluate(ctx, {}, 135, 0).styleState; // t = 4.5s (Step 3 active)
  const sHero = evalMod.evaluate(ctx, {}, 273, 0).styleState; // t = 9.1s (All settled)

  assert.equal(s1.activeStep, 1);
  assert.ok(s1.steps[0].yellow > 0.7 && s1.steps[2].yellow === 0, 'only active step 1 gets safety yellow');
  assert.equal(s3.activeStep, 3);
  assert.ok(s3.steps[0].drop > 0.99 && s3.steps[0].yellow < 0.01, 'completed step 1 fades back to white');
  assert.ok(sHero.steps.every((st) => st.drop > 0.99), 'all 4 parts snapped cleanly by t=9.1s');
  assert.ok(sHero.checkReveal > 0.95 && sHero.titleReveal > 0.95);
});
