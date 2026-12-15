// Node-only contract test suite harness for executable style cards (imported ONLY by selftest.test.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { URL, fileURLToPath } from 'node:url';
import { scanCardLeaks, validateCard } from '../validate-card-core.mjs';
import { stream, streamName } from '../../kernel/eval/rng.mjs';
import { resolveStyleParams } from './card-kit.mjs';

const FORBIDDEN_SOURCE_PATTERNS = [
  { name: 'node-import', re: new RegExp(`\\bfrom\\s+['"]${'node'}:`, 'm') },
  { name: 'rng-global', re: new RegExp(`\\b${'Math'}\\.${'random'}\\b`) },
  { name: 'clock-date-now', re: new RegExp(`\\b${'Date'}\\.${'now'}\\b`) },
  { name: 'clock-perf-now', re: new RegExp(`\\b${'performance'}\\.${'now'}\\b`) },
  { name: 'clock-new-date', re: new RegExp(`\\bnew\\s+${'Date'}\\b`) },
];

/** Create a Beiming-compatible deterministic ctx with named RNG streams. */
export function makeTestCtx(seed = 4201, shotId = 'style-selftest') {
  return {
    rng: (arg) => {
      const clean = String(arg ?? 'style/main').trim() || 'style/main';
      const named = clean.includes('/') ? clean : `style/${clean}`;
      return stream(streamName(seed, shotId, named));
    },
  };
}

/** Generate a richly structured deterministic RGBA test pattern (gradients, edges, accents). */
export function makeTestPatternRgba(w = 64, h = 36) {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let y = 0, i = 0; y < h; y++) {
    const ny = y / Math.max(1, h - 1);
    for (let x = 0; x < w; x++, i += 4) {
      const nx = x / Math.max(1, w - 1);
      const checker = (((x >> 3) + (y >> 3)) & 1) === 0;
      let r = Math.round(40 + nx * 185);
      let g = Math.round(35 + ny * 175);
      let b = Math.round(50 + (1 - nx) * 165);
      if (checker && x > w * 0.22 && x < w * 0.78 && y > h * 0.2 && y < h * 0.8) {
        r = Math.min(255, r + 48);
        g = Math.max(0, g - 28);
      }
      const dx = nx - 0.5, dy = ny - 0.5;
      if (dx * dx + dy * dy < 0.032) {
        r = 228; g = 46; b = 38;
      }
      buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = 255;
    }
  }
  return buf;
}

/** Compute pixel-level difference metrics between two equal-length RGBA buffers. */
export function pixelDiffStats(a, b) {
  assert.equal(a.length, b.length, 'RGBA buffer length mismatch');
  const totalPixels = a.length / 4;
  let changedPixels = 0;
  let sumAbs = 0;
  let maxDiff = 0;
  for (let i = 0; i < a.length; i += 4) {
    const dr = Math.abs(a[i] - b[i]);
    const dg = Math.abs(a[i + 1] - b[i + 1]);
    const db = Math.abs(a[i + 2] - b[i + 2]);
    const d = Math.max(dr, dg, db);
    if (d > 0) changedPixels++;
    if (d > maxDiff) maxDiff = d;
    sumAbs += (dr + dg + db) / 3;
  }
  return {
    changedPixels,
    totalPixels,
    changedRatio: changedPixels / Math.max(1, totalPixels),
    meanAbsDiff: sumAbs / Math.max(1, totalPixels),
    maxDiff,
  };
}

function buildInvalidParamCases(card, explicitInvalid) {
  const cases = [{ __unknownStyleParam: 123 }];
  if (explicitInvalid) cases.push(explicitInvalid);
  for (const [k, p] of Object.entries(card.params ?? {})) {
    if (Array.isArray(p.range)) {
      cases.push({ [k]: p.range[1] + 9999 });
      break;
    }
  }
  return cases;
}

/**
 * Standard contract selftest suite for any executable Beiming style card.
 * Checks schema/CF validation, zero leakage, isomorphic purity, evaluate() determinism,
 * comp.create()/apply()/process() determinism, out-of-order invariance, non-zero pixel delta,
 * temporal evolution, param sensitivity, and invalid-param rejection.
 */
export function runStyleCardContractSuite({
  cardUrl,
  evalMod,
  compMod,
  paramMutation,
  invalidParams = null,
  frames = [0, 96, 192],
  size = [64, 36],
}) {
  const cardPath = cardUrl instanceof URL ? fileURLToPath(cardUrl) : String(cardUrl);
  const cardDir = path.dirname(cardPath);
  const rawJson = fs.readFileSync(cardPath, 'utf8');
  const card = JSON.parse(rawJson);
  const defaults = resolveStyleParams(card, {});
  const mutated = resolveStyleParams(card, paramMutation ?? {});
  const [W, H] = size;

  test(`${card.id}: card.json schema, CF invariants, zero leaks, and executable metadata`, () => {
    const v = validateCard(card);
    assert.ok(v.ok, `${card.id} validateCard failed: ${JSON.stringify(v)}`);
    assert.deepEqual(scanCardLeaks(rawJson), []);
    assert.equal(card.version, '1.1.0');
    assert.equal(card.visibleToAgent, true);
    assert.ok(card.livesIn.includes('data') && card.livesIn.includes('comp'));
    assert.ok(card.status.some((s) => s.level === 'reproduced'));
    assert.ok(Object.keys(card.params).length >= 3, `${card.id} should declare at least 3 params`);
  });

  test(`${card.id}: evaluate.mjs and comp.mjs are pure isomorphic ES modules`, () => {
    for (const fname of ['evaluate.mjs', 'comp.mjs']) {
      const fpath = path.join(cardDir, fname);
      assert.ok(fs.existsSync(fpath), `missing ${fname}`);
      const src = fs.readFileSync(fpath, 'utf8');
      for (const { name, re } of FORBIDDEN_SOURCE_PATTERNS) {
        assert.equal(re.test(src), false, `${card.id}/${fname} contains forbidden pattern ${name}`);
      }
    }
  });

  test(`${card.id}: evaluate() determinism, out-of-order invariance, temporal + param sensitivity`, () => {
    assert.equal(typeof evalMod?.evaluate, 'function');
    const ctx = makeTestCtx();
    const [f0, f1, f2] = frames;
    const r0a = evalMod.evaluate(ctx, defaults, f0, 0);
    const r1 = evalMod.evaluate(ctx, defaults, f1, 0);
    const r2 = evalMod.evaluate(ctx, defaults, f2, 0);
    const r0b = evalMod.evaluate(ctx, defaults, f0, 0);

    assert.ok(r0a && typeof r0a.styleState === 'object', 'evaluate() must return { styleState }');
    assert.deepEqual(r0b, r0a, 'evaluate() must be deterministic across out-of-order calls');
    assert.notDeepEqual(r1.styleState, r0a.styleState, 'styleState must evolve over time');
    assert.notDeepEqual(r2.styleState, r1.styleState, 'styleState must evolve across acts');

    if (paramMutation && Object.keys(paramMutation).length > 0) {
      const rMut = evalMod.evaluate(ctx, mutated, f1, 0);
      assert.notDeepEqual(rMut.styleState, r1.styleState, 'evaluate() must reflect param mutations');
    }
    for (const bad of buildInvalidParamCases(card, invalidParams)) {
      assert.throws(() => evalMod.evaluate(ctx, bad, f0, 0));
    }
  });

  test(`${card.id}: comp.create() pixel process determinism, temporal change, param sensitivity, and guards`, () => {
    assert.equal(typeof compMod?.create, 'function');
    const ctx = makeTestCtx();
    const img = makeTestPatternRgba(W, H);
    const imgCopy = new Uint8ClampedArray(img);
    const [f0, f1, f2] = frames;

    const fresh = compMod.create(ctx, defaults);
    assert.equal(typeof fresh.apply, 'function');
    assert.equal(typeof fresh.object?.process, 'function');
    assert.equal(typeof fresh.object?.renderCanvas, 'function');
    assert.throws(() => fresh.object.process(img, [W, H]), /apply/i);
    fresh.apply(f0, 0);
    assert.throws(() => fresh.object.process(new Uint8ClampedArray(12), [W, H]), RangeError);
    fresh.dispose?.();

    const handle = compMod.create(ctx, defaults);
    const runAt = (f) => {
      handle.apply(f, 0);
      return handle.object.process(img, [W, H]);
    };
    const out0a = runAt(f0);
    const out1 = runAt(f1);
    const out2 = runAt(f2);
    const out0b = runAt(f0);
    handle.dispose?.();

    assert.ok(out0a instanceof Uint8ClampedArray);
    assert.equal(out0a.length, img.length);
    assert.notEqual(out0a, img);
    assert.deepEqual(img, imgCopy, 'process() must not mutate input RGBA buffer');
    assert.deepEqual(out0b, out0a, 'process() must be deterministic across out-of-order frames');

    const deltaInput = pixelDiffStats(img, out1);
    assert.ok(deltaInput.changedRatio > 0.02 && deltaInput.meanAbsDiff > 0.5,
      `process() must transform pixels meaningfully (changedRatio=${deltaInput.changedRatio.toFixed(3)}, meanAbsDiff=${deltaInput.meanAbsDiff.toFixed(2)})`);

    const deltaTime01 = pixelDiffStats(out0a, out1);
    const deltaTime12 = pixelDiffStats(out1, out2);
    assert.ok(deltaTime01.changedPixels > 0 || deltaTime12.changedPixels > 0,
      'process() output must change across frames');

    if (paramMutation && Object.keys(paramMutation).length > 0) {
      const hMut = compMod.create(ctx, mutated);
      hMut.apply(f1, 0);
      const outMut = hMut.object.process(img, [W, H]);
      hMut.dispose?.();
      const deltaParam = pixelDiffStats(out1, outMut);
      assert.ok(deltaParam.changedPixels > 0, 'process() output must respond to param mutations');
    }

    for (const bad of buildInvalidParamCases(card, invalidParams)) {
      assert.throws(() => compMod.create(ctx, bad));
    }
  });
}
