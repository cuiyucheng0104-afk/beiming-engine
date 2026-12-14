import assert from 'node:assert/strict';
import fs from 'node:fs';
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
    outlineScale: 1.45,
    punchIntensity: 0.35,
    candyGold: '#ff9a2e',
    contourInk: '#182458',
    stampVermilion: '#d91848',
  },
  frames: [0, 120, 222],
});

test('bubble-lettering-burst: PARAMS_SPEC matches card.json, dual impact punches, climax pearl opening, and finale 5-star stamp', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(9415, 'bubble-burst-beats');

  // Pre-drop frame vs drop impact frame (0.62s -> frame 19 at 30fps)
  const sPre = evalMod.evaluate(ctx, {}, 6, 0).styleState;
  const sDrop = evalMod.evaluate(ctx, {}, 19, 0).styleState;
  assert.ok(sPre.shellDropY < -100, 'shell must start falling from above before impact');
  assert.equal(sDrop.shellDropY, 0, 'shell must land at impact frame');
  assert.ok(sDrop.hitFlash > 0.3, `drop impact must trigger hitFlash (got ${sDrop.hitFlash})`);
  assert.ok(sDrop.camZoom > 1.06, `drop impact must trigger zoom punch (got ${sDrop.camZoom})`);

  // Beat 2 per-character staggered jitter onset (2.55s -> frame 77..86)
  const sStagger = evalMod.evaluate(ctx, {}, 79, 0).styleState;
  assert.ok(sStagger.beats.beat2Chars[0] > sStagger.beats.beat2Chars[3], 'jitter characters must pop in staggered');

  // Beat 4 suspense dim vs Beat 5 climax burst (7.22s -> frame 217)
  const sSuspense = evalMod.evaluate(ctx, {}, 207, 0).styleState;
  const sClimax = evalMod.evaluate(ctx, {}, 218, 0).styleState;
  assert.ok(sSuspense.suspenseDim > 0.6, 'Beat 4 must darken exposure for suspense');
  assert.ok(sSuspense.pickVisible, 'brass pearl-pick must be visible during suspense');
  assert.ok(sClimax.hitFlash > 0.45, 'climax shell opening must trigger peak hitFlash');
  assert.ok(sClimax.camZoom > 1.25, 'climax shell opening must trigger zoom punch');

  // Poster hero frame (9.10s -> frame 273) has open shell, blazing pearl, 5 stars, and slammed approval stamp
  const sPoster = evalMod.evaluate(ctx, {}, 273, 0).styleState;
  assert.equal(sPoster.activeBeat, 6);
  assert.ok(sPoster.valveOpenRad > 0.9, 'shell must stay wide open in finale');
  assert.ok(sPoster.pearlGlow > 0.9, 'luminous pearl must glow at full intensity in finale');
  assert.ok(sPoster.beats.beat6Title > 0.9, 'hero finale bubble title must be settled at 9.1s');
  assert.ok(sPoster.beats.beat6Stars.every((v) => v > 0.5), 'all 5 stars must be visible by 9.1s poster');
  assert.ok(sPoster.beats.beat6StampScale > 0.8, '100-point approval stamp must be visible at 9.1s poster');
});

test('bubble-lettering-burst: strict repository font subset coverage and zero system-font fallback', () => {
  const compSrc = fs.readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  for (const forbidden of ['sans-serif', 'serif', 'monospace', 'Emoji', 'Noto Sans CJK']) {
    assert.equal(compSrc.includes(forbidden), false, `comp.mjs must not reference fallback font ${forbidden}`);
  }

  const allAllowed = new Set([
    ...compMod.REPO_MASHAN_CHARS,
    ...compMod.REPO_NOTO_CHARS,
    ...compMod.REPO_BARLOW_CHARS,
    ...compMod.VECTOR_BUBBLE_CHARS,
  ]);
  const strings = [
    compMod.SCREEN_TEXTS.pillTag,
    compMod.SCREEN_TEXTS.cornerHandle,
    compMod.SCREEN_TEXTS.beat1Burst,
    compMod.SCREEN_TEXTS.beat1bCallout,
    compMod.SCREEN_TEXTS.beat2Jitter,
    compMod.SCREEN_TEXTS.beat2Comment,
    compMod.SCREEN_TEXTS.beat3Salt,
    compMod.SCREEN_TEXTS.beat3Hot,
    compMod.SCREEN_TEXTS.beat4Suspense,
    compMod.SCREEN_TEXTS.beat5Climax,
    compMod.SCREEN_TEXTS.beat6Title,
    compMod.SCREEN_TEXTS.beat6Stamp,
    ...compMod.SCREEN_TEXTS.subtitles.map((s) => s[2]),
  ];
  for (const s of strings) {
    for (const ch of [...s]) {
      assert.ok(allAllowed.has(ch), `screen character "${ch}" in "${s}" is missing from repo font subsets & vector glyph table`);
    }
  }
});

test('bubble-lettering-burst: punchIntensity=0 suppresses impact zoom/flash and reduces pixel delta on climax frame', () => {
  const ctx = makeTestCtx(9416, 'bubble-punch-scale');
  const sZero = evalMod.evaluate(ctx, { punchIntensity: 0 }, 218, 0).styleState;
  const sFull = evalMod.evaluate(ctx, { punchIntensity: 1.4 }, 218, 0).styleState;
  assert.equal(sZero.hitFlash, 0, 'punchIntensity=0 must zero out hitFlash');
  assert.ok(sFull.hitFlash > 0.6, 'high punchIntensity must amplify hitFlash');

  const pattern = makeTestPatternRgba(64, 36);
  const hZero = compMod.create(ctx, { punchIntensity: 0 });
  const hFull = compMod.create(ctx, { punchIntensity: 1.4 });
  hZero.apply(218, 0);
  hFull.apply(218, 0);
  const outZero = hZero.object.process(pattern, [64, 36]);
  const outFull = hFull.object.process(pattern, [64, 36]);
  const diff = pixelDiffStats(outZero, outFull);
  assert.ok(diff.meanAbsDiff > 4, `punchIntensity must visibly change climax pixel output (meanAbsDiff=${diff.meanAbsDiff.toFixed(2)})`);
  hZero.dispose();
  hFull.dispose();
});
