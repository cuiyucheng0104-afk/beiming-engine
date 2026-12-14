import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, makeTestPatternRgba, pixelDiffStats, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: {
    mergeTension: 0.62,
    pearlTint: 0.72,
    deckReflect: 0.25,
    coolStripColor: '#5cf0ff',
    roseStripColor: '#ff52a8',
    bloomGain: 0.85,
  },
  invalidParams: { mergeTension: 1.5 },
  frames: [24, 120, 273],
});

test('shading.craft-style-mercury-blob-drift: speed-ramped fluid clock stays strictly monotonic and slows across impact', () => {
  let prev = -1;
  for (let f = 0; f <= 300; f += 5) {
    const t = f / 30;
    const s = evalMod.fluidSimTime(t);
    assert.ok(s > prev, `fluidSimTime must increase strictly at t=${t}`);
    prev = s;
  }
  const slowDelta = evalMod.fluidSimTime(1.2) - evalMod.fluidSimTime(0.6);
  const realDelta = evalMod.fluidSimTime(4.6) - evalMod.fluidSimTime(4.0);
  assert.ok(slowDelta < realDelta * 0.4, `impact window must run in slow motion (${slowDelta.toFixed(3)} vs ${realDelta.toFixed(3)})`);
});

test('shading.craft-style-mercury-blob-drift: crown splash -> helical rise -> astrolabe cast -> studio sweep progression', () => {
  const ctx = makeTestCtx();
  const sCrown = evalMod.evaluate(ctx, {}, 24, 0).styleState;   // t = 0.8s
  const sRain = evalMod.evaluate(ctx, {}, 66, 0).styleState;    // t = 2.2s
  const sRise = evalMod.evaluate(ctx, {}, 120, 0).styleState;   // t = 4.0s
  const sCast = evalMod.evaluate(ctx, {}, 174, 0).styleState;   // t = 5.8s
  const sSweep = evalMod.evaluate(ctx, {}, 228, 0).styleState;  // t = 7.6s
  const sHero = evalMod.evaluate(ctx, {}, 273, 0).styleState;   // t = 9.1s

  assert.equal(sCrown.phase, 'impact-crown');
  assert.equal(sCrown.crown.active, true, 'mercury crown must be active at t=0.8s');
  assert.ok(sCrown.crown.height > 0.25, 'crown height must peak visibly in Act 1 slow-mo');

  assert.equal(sRain.phase, 'droplet-rain');
  assert.ok(sRain.blobs.length >= 4, 'multiple mercury droplets must populate the basin at t=2.2s');

  assert.equal(sRise.phase, 'helical-rise');
  assert.equal(sRise.column.active, true, 'helical rising mercury column must be active at t=4.0s');
  assert.ok(sRise.column.height > 0.8, 'rising column must clear the basin height');

  assert.equal(sCast.phase, 'astrolabe-cast');
  assert.ok(sCast.astrolabe.morph > 0.95, 'astrolabe ring must be formed by t=5.8s');
  assert.ok(sCast.satellites.length >= 3, 'orbiting satellite mercury beads must emerge around the ring');

  assert.equal(sSweep.phase, 'sweep-hero');
  assert.ok(sSweep.sweepStrength > 2.2, 'studio sweep bar must peak near t=7.6s');
  assert.ok(sSweep.pearlLevel > sCrown.pearlLevel * 2, 'thin-film iridescence must bloom in Act 3');

  assert.ok(sHero.titleAlpha > 0.95, 'hero caption must settle before poster timestamp t=9.1s');
});

test('shading.craft-style-mercury-blob-drift: process() reflects deckReflect parameter in lower studio floor band', () => {
  const ctx = makeTestCtx();
  const img = makeTestPatternRgba(64, 36);
  const lowDeck = compMod.create(ctx, { deckReflect: 0.12 });
  const highDeck = compMod.create(ctx, { deckReflect: 0.95 });
  lowDeck.apply(228, 0);
  highDeck.apply(228, 0);
  const outLow = lowDeck.object.process(img, [64, 36]);
  const outHigh = highDeck.object.process(img, [64, 36]);
  lowDeck.dispose?.();
  highDeck.dispose?.();

  // Compare only lower deck reflection rows (y >= 26).
  const startByte = 26 * 64 * 4;
  const stats = pixelDiffStats(outLow.subarray(startByte), outHigh.subarray(startByte));
  assert.ok(stats.meanAbsDiff > 6, `deckReflect must noticeably brighten lower floor mirror reflection (meanAbsDiff=${stats.meanAbsDiff.toFixed(2)})`);
});
