import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'shading.craft-style-studded-block-stopmotion';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { stepFrames: 3, snapOvershoot: 0.5, apertureScale: 1.6, coolGrade: 0.9, flickerAmp: 0.04 },
  invalidParams: { stepFrames: 9 },
  frames: [12, 108, 218],
});

test(`${ID}: bricks and puppet hold for a drawing while the camera keeps moving on ones`, () => {
  const ctx = makeTestCtx();
  for (const f of [30, 100, 150, 200]) {
    const a = evalMod.evaluate(ctx, {}, f, 0).styleState;
    const b = evalMod.evaluate(ctx, {}, f + 1, 0).styleState;
    assert.equal(a.heldFrame, b.heldFrame, `frames ${f} and ${f + 1} share one drawing`);
    assert.deepEqual(b.parts, a.parts, 'brick positions are held within a drawing');
    assert.deepEqual(b.fisher, a.fisher, 'puppet pose is held within a drawing');
    assert.deepEqual(b.waves, a.waves, 'brick waves are rebuilt only once per drawing');
    assert.notDeepEqual(b.cam.eye, a.cam.eye, 'camera moves on ones');
  }
});

test(`${ID}: every snap overshoots by a fraction of a stud and settles within two drawings`, () => {
  const ctx = makeTestCtx();
  const overshoot = 0.3;
  for (let i = 0; i < evalMod.KUN_PLAN.length; i++) {
    const offs = [];
    for (let f = 0; f < 240; f++) {
      const q = evalMod.evaluate(ctx, { snapOvershoot: overshoot }, f, 0).styleState.parts[i];
      if (q.state === 'snapping' || q.state === 'seated') offs.push({ f, offY: q.offY, state: q.state });
    }
    assert.ok(offs.length > 0, `part ${i} must land within the film`);
    assert.ok(Math.abs(offs[0].offY - overshoot) < 1e-9, `part ${i} starts its snap hovering by the overshoot`);
    const settled = offs.findIndex((o) => o.offY === 0);
    assert.ok(offs[settled].f - offs[0].f <= 4, `part ${i} settles within 4 frames (two drawings on twos)`);
    for (const o of offs.slice(settled)) assert.equal(o.offY, 0, `part ${i} never moves again once seated`);
    for (const o of offs) assert.ok(Math.abs(o.offY) <= overshoot + 1e-9);
  }
});

test(`${ID}: bricks are rigid whole-stud pieces and every one lands on an earlier support`, () => {
  const plan = evalMod.KUN_PLAN;
  const top = (q) => evalMod.seatY(q.layer) + evalMod.partHeight(q.shape);
  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.z < b.z + b.d && b.z < a.z + a.d;
  plan.forEach((q, i) => {
    assert.ok(Number.isInteger(q.x) && Number.isInteger(q.z) && Number.isInteger(q.w) && Number.isInteger(q.d));
    assert.ok([evalMod.BRICK_H, evalMod.PLATE_H].includes(evalMod.partHeight(q.shape)));
    if (q.layer === 0) return;
    const base = evalMod.seatY(q.layer);
    const support = plan.slice(0, i).some((s) => Math.abs(top(s) - base) < 1e-9 && overlaps(q, s));
    assert.ok(support, `part ${i} must sit on a brick that landed before it`);
  });
  plan.forEach((a, i) => plan.slice(i + 1).forEach((b, k) => {
    const yOverlap = evalMod.seatY(a.layer) < top(b) - 1e-9 && evalMod.seatY(b.layer) < top(a) - 1e-9;
    assert.ok(!(yOverlap && overlaps(a, b)), `parts ${i} and ${i + 1 + k} must not interpenetrate`);
  }));
  const ctx = makeTestCtx();
  for (const f of [40, 120, 239]) {
    for (const q of evalMod.evaluate(ctx, {}, f, 0).styleState.parts) {
      const p = plan[q.i];
      assert.deepEqual([q.w, q.d, q.h], [p.w, p.d, evalMod.partHeight(p.shape)], 'no stretch or squash at any time');
    }
  }
  const late = evalMod.evaluate(ctx, {}, Math.round(6.2 * evalMod.NATIVE_FPS), 0).styleState;
  assert.equal(late.seatedCount, plan.length, 'the whole build is seated before the spout');
  assert.ok(late.spout.column > 0, 'the spout starts once the build is done');
});

test(`${ID}: on-screen text only uses glyphs present in the repo font subsets`, () => {
  const cps = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const mashan = cps('MaShanZheng-400.woff2');
  const noto = cps('NotoSansSC-var.woff2');
  for (const ch of compMod.SCREEN_TEXT.title) assert.ok(mashan.has(ch.codePointAt(0)), `title glyph ${ch} missing in MaShanZheng subset`);
  for (const ch of compMod.SCREEN_TEXT.tag) assert.ok(noto.has(ch.codePointAt(0)), `tag glyph ${ch} missing in NotoSansSC subset`);
});

test(`${ID}: grade keeps whites white-to-cool and flickers per drawing, not per frame`, () => {
  const warmWhite = new Uint8ClampedArray([248, 242, 230, 255]);
  const out = compMod.gradeStopMotion(warmWhite, 1, 1, 0.4, 1);
  assert.ok(out[2] - out[0] > (warmWhite[2] - warmWhite[0]), 'highlights shift toward cool');
  const ctx = makeTestCtx();
  const g = (f) => evalMod.evaluate(ctx, {}, f, 0).styleState.flickerGain;
  assert.equal(g(40), g(41), 'exposure is constant within a drawing');
  assert.notEqual(g(40), g(42), 'exposure varies between drawings');
  assert.ok(Math.abs(g(40) - 1) <= 0.012 + 1e-12);
});
