import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { strokeWeight: 1.7, pressureGain: 0.3, followWeight: 0.2, paperTone: '#E9E2D2', accentInk: '#2F5D8A' },
  invalidParams: { strokeWeight: 9 },
  frames: [12, 120, 216],
});

const ID = 'two-d.craft-style-unbroken-stroke-trace';
const trace = evalMod.buildTrace();
const at = (f) => evalMod.evaluate(makeTestCtx(), {}, f, 0).styleState;

test(`${ID}: the whole film is one trace with no pen lift`, () => {
  let worst = 0;
  for (let i = 1; i < trace.N; i++) worst = Math.max(worst, Math.hypot(trace.X[i] - trace.X[i - 1], trace.Y[i] - trace.Y[i - 1]));
  assert.ok(worst < evalMod.SAMPLE_GAP * 2, `largest gap between neighbouring samples is ${worst.toFixed(2)} units`);
  assert.ok(trace.N > 2000 && trace.length > 3000, 'trace should carry the whole picture');
  assert.deepEqual(trace.chapterIds, ['sea', 'kun', 'gust', 'peng', 'trail', 'sun', 'away']);
});

test(`${ID}: drawing time only moves forward and fills the chapter windows`, () => {
  for (let i = 1; i < trace.N; i++) assert.ok(trace.T[i] >= trace.T[i - 1], `time steps back at sample ${i}`);
  assert.equal(trace.T[0], evalMod.PEN_DOWN_AT);
  assert.ok(Math.abs(trace.T[trace.N - 1] - evalMod.PEN_OFF_AT) < 1e-6);
  let prevArc = -1;
  for (let f = 0; f < 240; f += 6) {
    const s = at(f);
    assert.ok(s.arc >= prevArc, `drawn arc shrinks at frame ${f}`);
    prevArc = s.arc;
  }
});

test(`${ID}: the pen rests on the kun's eye while the ink pool keeps spreading`, () => {
  assert.equal(trace.holds.length, 1);
  const eye = trace.holds[0];
  assert.equal(eye.mark, 'eye');
  const f0 = Math.ceil((eye.t0 + 0.02) * evalMod.FPS);
  const f1 = Math.floor((eye.t0 + eye.dur - 0.02) * evalMod.FPS);
  const a = at(f0);
  const b = at(f1);
  assert.ok(a.resting && b.resting && a.speed === 0);
  assert.equal(a.arc, b.arc, 'nib must not travel during the stop');
  assert.ok(b.pool > a.pool && at(f1 + 12).pool > b.pool, 'pool grows through and after the stop');
  assert.equal(at(Math.floor(eye.t0 * evalMod.FPS) - 2).pool, 0);
});

test(`${ID}: slow pen draws fuller than fast pen, and the gain can flatten it`, () => {
  assert.ok(evalMod.pressureOf(30) > evalMod.pressureOf(300));
  assert.ok(evalMod.pressureOf(300) > evalMod.pressureOf(900));
  assert.equal(evalMod.pressureOf(30, 0), 1);
  assert.equal(evalMod.pressureOf(900, 0), 1);
});

test(`${ID}: the accent colour sits on one unbroken stretch only (the sun)`, () => {
  let runs = 0;
  let inRun = false;
  for (let i = 0; i < trace.N; i++) {
    const on = trace.ACCENT[i] > 0.5;
    if (on && !inRun) runs++;
    inRun = on;
  }
  assert.equal(runs, 1);
  const [a, b] = trace.chapterRanges[trace.chapterIds.indexOf('sun')];
  for (let i = 0; i < trace.N; i++) {
    if (trace.ACCENT[i] > 0.05) assert.ok(i > a - 60 && i < b + 60, `accent leaks to sample ${i}`);
  }
});

test(`${ID}: while drawing, the camera keeps the nib inside the frame's safe window`, () => {
  for (let f = 8; f <= 200; f += 2) {
    const s = at(f);
    if (s.penLift > 0) continue;
    const { x, y, zoom, roll } = s.cam;
    const c = Math.cos(-roll);
    const sn = Math.sin(-roll);
    const ox = (s.nib[0] - x) * zoom;
    const oy = (s.nib[1] - y) * zoom;
    const sx = c * ox - sn * oy;
    const sy = sn * ox + c * oy;
    assert.ok(Math.abs(sx) < 1280 * 0.42 && Math.abs(sy) < 720 * 0.4, `nib leaves the safe window at frame ${f}`);
  }
});

test(`${ID}: title is written only after the line has left the sheet`, () => {
  assert.equal(at(Math.floor(8.4 * evalMod.FPS)).titleP, 0);
  assert.ok(at(Math.round(9.6 * evalMod.FPS)).titleP > 0.99);
  assert.ok(at(Math.round(9.6 * evalMod.FPS)).subtitleP > 0.99);
});

test(`${ID}: pixel filter inks the frame in a single pass order`, () => {
  const W = 64;
  const H = 36;
  const img = makeTestPatternRgba(W, H);
  const h = compMod.create(makeTestCtx(), {});
  const inkedShare = (f) => {
    h.apply(f, 0);
    const out = h.object.process(img, [W, H]);
    let dark = 0;
    for (let i = 0; i < out.length; i += 4) if (out[i] + out[i + 1] + out[i + 2] < 360) dark++;
    return dark;
  };
  const early = inkedShare(30);
  const mid = inkedShare(130);
  const late = inkedShare(230);
  assert.ok(early < mid && mid <= late, `ink coverage must grow along the pass (${early}, ${mid}, ${late})`);
  assert.ok(compMod.passOrder(0, 0, W, H, 3) < compMod.passOrder(W - 1, 0, W, H, 3));
  assert.ok(compMod.passOrder(W - 1, H / 2, W, H, 3) < compMod.passOrder(0, H / 2, W, H, 3), 'second band runs back');
});
