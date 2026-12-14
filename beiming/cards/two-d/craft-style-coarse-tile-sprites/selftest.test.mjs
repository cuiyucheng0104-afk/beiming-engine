import assert from 'node:assert/strict';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import {
  makeTestCtx,
  makeTestPatternRgba,
  runStyleCardContractSuite,
} from '../../_style-lib/selftest-kit.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: {
    pixelSize: 2,
    ditherStrength: 0.25,
    lanternRadius: 56,
    accentHue: '#e87a24',
    waterColor: '#4288e0',
  },
  frames: [0, 120, 270],
});

test('coarse-tile-sprites: integer camera, 6-frame run cadence, skiff hops, pearl pickup, and lighthouse ignition', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(9113, 'coarse-tile-sprites');

  // Camera & sprite coordinates stay strictly integer across all three acts
  for (const f of [0, 45, 76, 120, 168, 225, 273]) {
    const s = evalMod.evaluate(ctx, {}, f, 0).styleState;
    assert.equal(Number.isInteger(s.camX), true, `camX must be integer at frame ${f}`);
    assert.equal(Number.isInteger(s.heroScreenX), true, `heroScreenX must be integer at frame ${f}`);
    assert.equal(Number.isInteger(s.heroScreenY), true, `heroScreenY must be integer at frame ${f}`);
    assert.ok(s.strideFrame >= 0 && s.strideFrame < 6, `strideFrame out of 6-frame range at frame ${f}`);
  }

  // Pearl collection transitions count 2 -> 3, spark ignites lighthouse, banner & 3 stars settle by t=9.1s
  const beforePearl = evalMod.evaluate(ctx, {}, 120, 0).styleState;
  const afterPearl = evalMod.evaluate(ctx, {}, 180, 0).styleState;
  const sparkMid = evalMod.evaluate(ctx, {}, Math.round((evalMod.SPARK_LAUNCH_TIME + 0.25) * 30), 0).styleState;
  const posterFrame = evalMod.evaluate(ctx, {}, 273, 0).styleState; // t = 9.1s at 30fps

  assert.equal(beforePearl.pearlCount, 2);
  assert.equal(beforePearl.pearlCollected, false);
  assert.equal(afterPearl.pearlCount, 3);
  assert.equal(afterPearl.pearlCollected, true);
  assert.equal(sparkMid.sparkActive, true, 'golden spark should be in flight toward lighthouse brazier');
  assert.equal(posterFrame.towerLit, true);
  assert.ok(posterFrame.towerPower > 0.99, 'lighthouse beams must reach full power by t=9.1s');
  assert.ok(posterFrame.gateOpen > 0.99, 'lighthouse doorway must open by t=9.1s');
  assert.equal(posterFrame.bannerVisible, true);
  assert.ok(posterFrame.starScales.every((sc) => sc > 0.9), 'all 3 milestone stars must settle by t=9.1s');
});

test('coarse-tile-sprites: process() strictly quantizes into finite indexed palette and preserves coarse pixel blocks', () => {
  const ctx = makeTestCtx(9114, 'coarse-tile-sprites-palette');
  const W = 64;
  const H = 36;
  const img = makeTestPatternRgba(W, H);
  const handle = compMod.create(ctx, { pixelSize: 4, ditherStrength: 1.0, lanternRadius: 36 });
  handle.apply(120, 0);
  const out = handle.object.process(img, [W, H]);
  handle.dispose?.();

  const bank = compMod.buildPaletteBank(card.params.accentHue.default, card.params.waterColor.default);
  const allowed = new Set(bank.rgbList.map(([r, g, b]) => `${r},${g},${b}`));
  const seen = new Set();
  for (let i = 0; i < out.length; i += 4) {
    const key = `${out[i]},${out[i + 1]},${out[i + 2]}`;
    assert.equal(allowed.has(key), true, `pixel color ${key} escaped indexed palette bank`);
    seen.add(key);
  }
  assert.ok(seen.size >= 4 && seen.size <= bank.rgbList.length, `unexpected quantized color count: ${seen.size}`);

  for (let by = 0; by < H; by += 4) {
    for (let bx = 0; bx < W; bx += 4) {
      const i0 = (by * W + bx) * 4;
      for (let dy = 0; dy < 4 && by + dy < H; dy++) {
        for (let dx = 0; dx < 4 && bx + dx < W; dx++) {
          const i = ((by + dy) * W + (bx + dx)) * 4;
          assert.equal(out[i], out[i0], `block (${bx},${by}) R mismatch`);
          assert.equal(out[i + 1], out[i0 + 1], `block (${bx},${by}) G mismatch`);
          assert.equal(out[i + 2], out[i0 + 2], `block (${bx},${by}) B mismatch`);
        }
      }
    }
  }
});
