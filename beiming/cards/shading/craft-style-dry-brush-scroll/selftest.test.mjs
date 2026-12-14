import assert from 'node:assert/strict';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { makeTestCtx, makeTestPatternRgba, pixelDiffStats, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: {
    dryBrushStrength: 0.92,
    mistDensity: 0.25,
    paperGrain: 0.38,
    paperTint: '#eae0cc',
    vermilionAccent: '#b82a1e',
  },
  frames: [15, 135, 270],
});

test('dry-brush-scroll: PARAMS_SPEC matches card.json and 30fps ink-drop -> parallax -> seal chronology holds', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  assert.equal(evalMod.NATIVE_FPS, 30);

  const ctx = makeTestCtx(7301, 'scroll-chronology');
  const sDrop = evalMod.evaluate(ctx, {}, 9, 0).styleState; // t = 0.30s (drop falling)
  const sBloom = evalMod.evaluate(ctx, {}, 30, 0).styleState; // t = 1.00s (capillary bloom)
  const sGlide = evalMod.evaluate(ctx, {}, 150, 0).styleState; // t = 5.00s (camera gliding, junk sailing)
  const sFinale = evalMod.evaluate(ctx, {}, 270, 0).styleState; // t = 9.00s (calligraphy + seal stamped)

  assert.equal(sDrop.drop.active, true, 'ink drop must be falling before impact');
  assert.equal(sDrop.bloom.radiusPx, 0, 'capillary bloom must not begin before impact');

  assert.equal(sBloom.drop.active, false, 'falling drop disappears after impact');
  assert.ok(sBloom.bloom.radiusPx > 300 && sBloom.bloom.coreInk > 0.1, 'capillary bloom expands strongly at t=1.0s');
  assert.ok(sBloom.reveal.farRange > sBloom.reveal.cliffCrag, 'far mountains must emerge before foreground cliff');

  assert.ok(sGlide.camera.z > 0.5 && sFinale.camera.z > sGlide.camera.z, 'camera glides monotonically deeper into scroll');
  assert.ok(sFinale.junk.worldX > sGlide.junk.worldX, 'sail junk glides continuously across the bay');

  assert.equal(sGlide.seal.active, false, 'vermilion seal must not appear prematurely in Act 2');
  assert.equal(sFinale.seal.active, true, 'vermilion seal must be stamped in Act 3 finale');
  assert.ok(sFinale.titleChars[0] > 0.99 && sFinale.titleChars[1] > 0.99, 'vertical title completes by t=9.0s');
  assert.ok(sFinale.subChars[2] > 0.99, 'dry-brush colophon completes by t=9.0s');
});

test('dry-brush-scroll: process() enforces pine-soot non-black floor, vermilion preservation, and dryBrushStrength response', () => {
  const ctx = makeTestCtx(7302, 'scroll-pixel-props');
  const darkBuf = new Uint8ClampedArray(64 * 36 * 4);
  for (let i = 0; i < darkBuf.length; i += 4) darkBuf[i + 3] = 255;

  const hDefault = compMod.create(ctx, {});
  hDefault.apply(240, 0);
  const darkOut = hDefault.object.process(darkBuf, [64, 36]);
  let minChannel = 255;
  for (let i = 0; i < darkOut.length; i += 4) {
    minChannel = Math.min(minChannel, darkOut[i], darkOut[i + 1], darkOut[i + 2]);
  }
  assert.ok(minChannel >= 22, `sumi ink must preserve warm pine-soot dark floor >= 22 (got ${minChannel})`);

  // Red accent region in test pattern (center circle) should retain warm vermilion dominance
  const pat = makeTestPatternRgba(64, 36);
  const outLowDry = compMod.create(ctx, { dryBrushStrength: 0.15 });
  outLowDry.apply(210, 0);
  const bufLow = outLowDry.object.process(pat, [64, 36]);
  outLowDry.dispose();

  const outHighDry = compMod.create(ctx, { dryBrushStrength: 0.95 });
  outHighDry.apply(210, 0);
  const bufHigh = outHighDry.object.process(pat, [64, 36]);
  outHighDry.dispose();

  const dryDelta = pixelDiffStats(bufLow, bufHigh);
  assert.ok(dryDelta.changedRatio > 0.15, `dryBrushStrength must visibly modulate flying-white pixels (changedRatio=${dryDelta.changedRatio.toFixed(3)})`);

  // Center pixel of makeTestPatternRgba is saturated red (228, 46, 38) -> should remain clearly warm vermilion (R > B + 40)
  const centerIdx = (18 * 64 + 32) * 4;
  assert.ok(
    bufLow[centerIdx] > bufLow[centerIdx + 2] + 40,
    `vermilion accent role must survive ink conversion (center rgb=${bufLow[centerIdx]},${bufLow[centerIdx + 1]},${bufLow[centerIdx + 2]})`,
  );
  hDefault.dispose();
});
