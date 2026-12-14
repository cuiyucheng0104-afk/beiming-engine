import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'shading.craft-style-tangible-bar-column';
const FPS = evalMod.NATIVE_FPS;
const FRAMES = evalMod.DURATION_SEC * FPS;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { unitKm: 80, keyElevationDeg: 38, grain: 0.07, tileColor: '#C9C2B0', accentColor: '#B8321A' },
  invalidParams: { unitKm: 7 },
  frames: [12, 108, 218],
});

test(`${ID}: one tile is one fixed unit, column heights follow the data within half a tile`, () => {
  for (const unit of [25, 40, 50, 75, 100]) {
    const plan = evalMod.planColumns(unit);
    for (const leg of plan.legs) {
      assert.equal(leg.n, Math.round(leg.km / unit));
      assert.ok(Math.abs(leg.n * unit - leg.km) <= unit / 2 + 1e-9, `month ${leg.m + 1}: rounding stays within half a tile`);
      const height = leg.n * plan.tileH;
      const exact = (leg.km / unit) * plan.tileH;
      assert.ok(Math.abs(height - exact) <= plan.tileH / 2 + 1e-12, 'column height is computed from the value');
    }
  }
  // 砖厚随单位等比变化：同一个月的柱高与单位无关（差不超过一片）
  const a = evalMod.planColumns(25);
  const b = evalMod.planColumns(100);
  for (let m = 0; m < a.legs.length; m++) {
    assert.ok(Math.abs(a.legs[m].n * a.tileH - b.legs[m].n * b.tileH) <= b.tileH, 'scale is shared across units');
  }
});

test(`${ID}: every tenth tile, and only the tenth, is the bronze ruler tile`, () => {
  const plan = evalMod.planColumns(25);
  for (const tile of plan.tiles) {
    assert.equal(tile.marker, (tile.k + 1) % evalMod.MARKER_EVERY === 0);
  }
  assert.ok(plan.tiles.some((s) => s.marker), 'ruler tiles exist');
});

test(`${ID}: the counter rolls only with landed tiles and reaches zero`, () => {
  const ctx = makeTestCtx();
  const plan = evalMod.planColumns(evalMod.evaluate(ctx, {}, 0, 0).styleState.params.unitKm);
  let prev = Infinity;
  for (let f = 0; f < FRAMES; f++) {
    const st = evalMod.evaluate(ctx, {}, f, 0).styleState;
    const t = st.t;
    let landedKm = 0;
    for (const leg of plan.legs) {
      const landed = plan.tiles.slice(leg.first, leg.first + leg.n).filter((s) => s.land <= t).length;
      landedKm += t >= leg.done ? leg.km : Math.min(leg.km, landed * plan.unitKm);
    }
    assert.equal(st.remainingKm, Math.max(0, evalMod.TOTAL_KM - landedKm), `frame ${f}`);
    assert.ok(st.remainingKm <= prev, 'remaining distance never goes back up');
    prev = st.remainingKm;
  }
  assert.equal(evalMod.evaluate(ctx, {}, 0, 0).styleState.remainingKm, evalMod.TOTAL_KM);
  assert.equal(prev, 0);
});

test(`${ID}: a landed tile never moves again`, () => {
  const plan = evalMod.planColumns(25);
  for (const tile of plan.tiles) {
    const a = evalMod.tilePose(plan, tile, tile.land);
    const b = evalMod.tilePose(plan, tile, tile.land + 1.7);
    const c = evalMod.tilePose(plan, tile, 10);
    assert.deepEqual(b, a);
    assert.deepEqual(c, a);
    assert.equal(evalMod.tilePose(plan, tile, tile.t0 - 0.01), null, 'not on stage before it starts falling');
  }
});

test(`${ID}: the last month is fed at 8 to 16 tiles per second, after the cascade reached the previous level`, () => {
  for (const unit of [25, 40, 50, 100]) {
    const plan = evalMod.planColumns(unit);
    const last = plan.legs[plan.legs.length - 1];
    const prev = plan.legs[plan.legs.length - 2];
    const fed = plan.tiles.filter((s) => s.m === last.m && s.fed);
    assert.equal(fed.length, last.n - prev.n);
    assert.ok(plan.feedRate >= 8 && plan.feedRate <= 16);
    const cascadeDone = Math.max(...plan.tiles.filter((s) => s.m === last.m && !s.fed).map((s) => s.land));
    assert.ok(Math.min(...fed.map((s) => s.t0)) > cascadeDone, 'feed starts on top of last month\'s level');
    assert.ok(plan.lastLand < evalMod.PUCK_DROP, 'the last object falls only after every tile has landed');
  }
});

test(`${ID}: the camera never stops`, () => {
  const ctx = makeTestCtx();
  let prev = evalMod.evaluate(ctx, {}, 0, 0).styleState.cam.eye;
  for (let f = 1; f < FRAMES; f++) {
    const eye = evalMod.evaluate(ctx, {}, f, 0).styleState.cam.eye;
    const step = Math.hypot(eye[0] - prev[0], eye[1] - prev[1], eye[2] - prev[2]);
    assert.ok(step > 1e-4, `camera held still at frame ${f}`);
    prev = eye;
  }
});

test(`${ID}: on-screen text only uses glyphs present in the repo font subsets`, () => {
  const cps = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const sets = {
    sans: cps('NotoSansSC-var.woff2'),
    latin: cps('Barlow-300.woff2'),
    brush: cps('MaShanZheng-400.woff2'),
  };
  for (const w of ['Barlow-400.woff2', 'Barlow-500.woff2']) {
    for (const cp of sets.latin) assert.ok(cps(w).has(cp), `${w} matches Barlow-300 coverage`);
  }
  for (const [font, strings] of Object.entries(compMod.SCREEN_TEXT)) {
    for (const s of strings) {
      for (const ch of s) assert.ok(sets[font].has(ch.codePointAt(0)), `${font} glyph ${ch} missing`);
    }
  }
  const numbers = [compMod.formatKm(evalMod.TOTAL_KM), compMod.formatKm(1234.5), ...Array.from({ length: 12 }, (_, m) => compMod.monthLabel(m))];
  for (const s of numbers) for (const ch of s) assert.ok(sets.latin.has(ch.codePointAt(0)), `number glyph ${ch} missing`);
});
