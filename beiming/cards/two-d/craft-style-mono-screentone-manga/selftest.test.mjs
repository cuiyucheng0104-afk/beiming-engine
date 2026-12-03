import assert from 'node:assert/strict';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { dotCellPx: 9, boilHz: 6, accentColor: '#e53924', paperColor: '#fcf8ee' },
  frames: [0, 120, 240],
});

test('mono-screentone-manga: strict 3-color zero-gray purity, impact flash frame, and Act 3 Ma stillness freeze', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(9303, 'manga-3color');

  // Verify impact flash window (~4.62s => frame 139 at 30fps) & Act 3 stillness freeze
  const sFlash = evalMod.evaluate(ctx, {}, 139, 0).styleState;
  assert.equal(sFlash.impactFlash, true, 'frame 139 (4.63s) must trigger inverted impact flash');
  const sMa1 = evalMod.evaluate(ctx, {}, 240, 0).styleState;
  const sMa2 = evalMod.evaluate(ctx, {}, 270, 0).styleState;
  assert.equal(sMa1.freezeStillness, true);
  assert.equal(sMa1.boilTick, sMa2.boilTick, 'Act 3 Ma stillness must freeze boilTick');

  // Verify strict 3-color zero-gray pixel purity in process() output
  const h = compMod.create(ctx, {});
  h.apply(90, 0);
  const out = h.object.process(makeTestPatternRgba(64, 36), [64, 36]);
  const allowed = new Set([
    parseHexColor(card.params.inkColor.default).join(','),
    parseHexColor(card.params.paperColor.default).join(','),
    parseHexColor(card.params.accentColor.default).join(','),
  ]);
  const seen = new Set();
  for (let i = 0; i < out.length; i += 4) {
    const key = `${out[i]},${out[i + 1]},${out[i + 2]}`;
    assert.ok(allowed.has(key), `pixel RGB (${key}) violated strict 3-color zero-gray discipline`);
    seen.add(key);
  }
  assert.equal(seen.size, 3, `all 3 manga colors (ink, paper, vermilion accent) should appear (seen=${seen.size})`);
  h.dispose();
});
