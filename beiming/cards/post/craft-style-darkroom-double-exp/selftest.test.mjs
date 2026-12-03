import assert from 'node:assert/strict';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { silverGrain: 0.26, parallaxSpeed: 2.0, safelightGlow: 0.9, lampColor: '#ff9d2e' },
  frames: [0, 96, 192],
});

test('darkroom-double-exp: dual-speed parallax ratio, Act 3 registration lock, and monochrome silver-halide restraint', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(7303, 'darkroom-double-exp');

  // Verify dual-speed parallax: fastParallax strictly faster than slowParallax
  const sMid = evalMod.evaluate(ctx, {}, 120, 0).styleState;
  assert.ok(sMid.fastParallax > sMid.slowParallax * 2, 'viaduct fastParallax must exceed pine slowParallax');

  // Verify Act 3 registration alignment settles by t=9.1s (frame 218 at 24fps)
  const sHero = evalMod.evaluate(ctx, {}, 218, 0).styleState;
  assert.ok(sHero.alignP > 0.99 && sHero.titleDevelop > 0.99, 'double-exposure alignment and title must settle by t=9.1s');

  // Verify process() keeps overall chroma restrained (B&W silver-halide + warm lamp only)
  const h = compMod.create(ctx, { safelightGlow: 0.1 });
  h.apply(120, 0);
  const out = h.object.process(makeTestPatternRgba(64, 36), [64, 36]);
  let sumChroma = 0;
  for (let i = 0; i < out.length; i += 4) {
    const mx = Math.max(out[i], out[i + 1], out[i + 2]);
    const mn = Math.min(out[i], out[i + 1], out[i + 2]);
    sumChroma += mx - mn;
  }
  const meanChroma = sumChroma / (64 * 36);
  assert.ok(meanChroma < 26, `silver-halide B&W output must stay low-chroma (meanChroma=${meanChroma.toFixed(2)})`);
  h.dispose();
});
