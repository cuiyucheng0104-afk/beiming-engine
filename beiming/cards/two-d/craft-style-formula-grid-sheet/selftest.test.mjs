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
  paramMutation: { waveSpeed: 2.2, cols: 12, emeraldColor: '#1f8a5b', coralColor: '#e6422c' },
  frames: [0, 96, 192],
});

test('formula-grid-sheet: discrete integer cursor hops, hidden column expansion, and Act 3 hero merge', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(8404, 'formula-grid-sheet');

  // Verify cursor coordinates are strictly integer cell indices across all acts
  for (const f of [0, 36, 96, 144, 218]) {
    const s = evalMod.evaluate(ctx, {}, f, 0).styleState;
    assert.equal(Number.isInteger(s.cursorCol), true, `cursorCol must be an integer at frame ${f}`);
    assert.equal(Number.isInteger(s.cursorRow), true, `cursorRow must be an integer at frame ${f}`);
    assert.ok(s.formulaText.startsWith('='), `formulaText must start with '=' at frame ${f}`);
  }

  // Verify column I un-hiding progression between Act 1 and Act 2
  const sAct1 = evalMod.evaluate(ctx, {}, 48, 0).styleState;
  const sAct2 = evalMod.evaluate(ctx, {}, 120, 0).styleState;
  assert.equal(sAct1.unhideColI, 0, 'column I should remain hidden during Act 1');
  assert.ok(sAct2.unhideColI > 0.95, 'column I should expand cleanly in Act 2');

  // Verify hero merged title & comment settle by t=9.1s (frame 218 at 24fps)
  const sHero = evalMod.evaluate(ctx, {}, 218, 0).styleState;
  assert.ok(sHero.heroMergeP > 0.99 && sHero.commentIn > 0.99, 'merged title & comment must settle by t=9.1s');
});
