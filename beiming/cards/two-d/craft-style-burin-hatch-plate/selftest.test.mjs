import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { hatchSpacing: 6.5, swellGain: 1.6, washStrength: 0.3, accentPigment: '#3a5ea9' },
  frames: [0, 96, 192],
});

const ctx = makeTestCtx(6113, 'burin-hatch-plate');
const at = (f) => evalMod.evaluate(ctx, {}, f, 0).styleState;
const firstWash = Math.min(...evalMod.WASHES.map((w) => w.t0));

test('burin-hatch-plate: PARAMS_SPEC matches card.json', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test('burin-hatch-plate: every line enters on a point, swells, and leaves on a point', () => {
  const { burinSwell } = compMod;
  assert.ok(burinSwell(0) <= 0.15, 'the entry must be a point');
  assert.ok(burinSwell(1) <= 0.15, 'the exit must be a point');
  assert.ok(burinSwell(0.55) >= 0.95, 'the middle must carry the full width');
  assert.ok(burinSwell(0.1) < burinSwell(0.3), 'the swell must grow from the entry');
});

test('burin-hatch-plate: three line families switch on at rising tone thresholds', () => {
  const t = compMod.FAMILY_THRESHOLDS;
  assert.equal(t.length, 3);
  assert.ok(t[0] > 0 && t[0] < t[1] && t[1] < t[2] && t[2] < 1, `thresholds must rise inside (0, 1): ${t.join(', ')}`);
});

test('burin-hatch-plate: the plate is cut in order and every line is cut before the first wash', () => {
  const P = evalMod.CUT_PLAN;
  assert.ok(P.outline.t0 < P.pass1.t0 && P.pass1.t0 < P.pass2.t0 && P.pass2.t0 < P.pass3.t0, 'outline, then the three passes');
  for (const [k, w] of Object.entries(P)) assert.ok(w.t1 <= firstWash, `${k} ends at ${w.t1}s, after the first wash at ${firstWash}s`);
  for (const r of evalMod.ROUNDELS) assert.ok(r.label[1] <= firstWash, `roundel ${r.id} lettering must finish before colour`);
  const plate = compMod.buildPlate(resolveStyleParams(card, {}));
  assert.ok(plate.stats.lastCut <= firstWash, `last line cut at ${plate.stats.lastCut}s`);
  assert.ok(plate.stats.lines > 1500, `tone needs dense line work (${plate.stats.lines} lines)`);
  for (const w of evalMod.WASHES) assert.ok(w.t0 + w.dur <= evalMod.POSTER_SEC, `wash ${w.id} must have settled by the poster`);
});

test('burin-hatch-plate: it opens on the copper, mirrored and close, with the burin moving at one speed', () => {
  const s0 = at(0);
  assert.equal(s0.surface, 'copper');
  assert.equal(s0.camera.mirror, true, 'the plate reads mirror-wise');
  assert.equal(s0.camera.s, evalMod.COPPER_ZOOM);
  assert.ok(s0.tip.p > 0.25 && s0.tip.p < 0.5, `the cut is already under way at frame 0 (p=${s0.tip.p.toFixed(3)})`);
  const steps = [];
  for (let f = 4; f < 44; f++) {
    const a = at(f).tip, b = at(f + 1).tip;
    steps.push(Math.hypot(b.x - a.x, b.y - a.y));
  }
  const lo = Math.min(...steps), hi = Math.max(...steps);
  assert.ok(hi / lo < 1.08, `burin speed must stay even (${lo.toFixed(2)}..${hi.toFixed(2)} px/frame)`);
  const order = [];
  for (let f = 0; f < 240; f++) {
    const s = at(f).surface;
    if (order[order.length - 1] !== s) order.push(s);
  }
  assert.deepEqual(order, ['copper', 'peel', 'paper'], 'copper, the proof is pulled, then paper');
  assert.equal(at(120).camera.mirror, false, 'the proof reads the right way round');
});

test('burin-hatch-plate: roundels grow log-linearly while they fly', () => {
  let seen = 0;
  for (let f = 130; f < 180; f++) {
    for (const r of at(f).roundels) {
      if (r.fly <= 0 || r.fly >= 1) continue;
      const spec = evalMod.ROUNDELS.find((x) => x.id === r.id);
      const k = Math.log(r.radius / spec.r0) / Math.log(spec.R / spec.r0);
      assert.ok(Math.abs(k - r.fly) < 1e-9, `${r.id} radius must be exp-lerped (k=${k}, fly=${r.fly})`);
      seen++;
    }
  }
  assert.ok(seen > 10, 'roundels must be caught mid-flight');
});

test('burin-hatch-plate: without washes the filter prints only ink and paper; colour comes only after the line work', () => {
  const W = 256, H = 144;
  const img = makeTestPatternRgba(W, H);
  const run = (f, params) => {
    const h = compMod.create(ctx, params);
    h.apply(f, 0);
    const out = h.object.process(img, [W, H]);
    h.dispose();
    let mid = 0, warm = 0;
    for (let i = 0; i < out.length; i += 4) {
      const l = 0.2126 * out[i] + 0.7152 * out[i + 1] + 0.0722 * out[i + 2];
      if (l > 70 && l < 190) mid++;
      if (out[i] - out[i + 2] > 60) warm++;
    }
    return { mid: mid / (W * H), warm };
  };
  const before = run(96, {});
  assert.ok(before.mid < 0.005, `line work alone must be two-valued (mid share ${before.mid.toFixed(4)})`);
  assert.equal(before.warm, 0, 'no colour before the washes');
  const after = run(220, {});
  assert.ok(after.warm > 200, 'the washes must tint the print once the line work is done');
  const dry = run(220, { washStrength: 0 });
  assert.ok(dry.mid < 0.005 && dry.warm === 0, 'washStrength 0 keeps a pure line print');
});

test('burin-hatch-plate: lettering is cut in code, never set from a system font', () => {
  const src = readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  for (const bad of ['fillText', 'strokeText', '.font =']) assert.ok(!src.includes(bad), `comp.mjs uses ${bad}; cut the glyph as lines instead`);
  for (const ch of 'THE GREAT FISH KUN. PISCIS IMMENSUS PL. IX. FIG. 1 · 2 3 0 OCULUS SKIFF BEIMING DEL. CODE SCULP. N W') {
    assert.ok(compMod.GLYPH_SET.includes(ch), `glyph ${JSON.stringify(ch)} must be in the cut alphabet`);
  }
});
