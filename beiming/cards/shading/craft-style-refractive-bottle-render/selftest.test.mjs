import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'shading.craft-style-refractive-bottle-render';
const FPS = evalMod.NATIVE_FPS;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { ior: 1.62, dispersion: 0.05, stripGain: 1.4, backdropFalloff: 0.7, glintStrength: 1.3, accentColor: '#FFB347' },
  invalidParams: { dispersion: 0.5 },
  frames: [20, 110, 215],
});

const W = 192;
const H = 108;
const stateAt = (f, params = {}) => evalMod.evaluate(makeTestCtx(), params, f, 0).styleState;

// 强调色像素：青绿偏蓝（默认强调色家族），中性灰与白不算。
function accentPixels(rgba) {
  let n = 0;
  for (let i = 0; i < rgba.length; i += 4) if (rgba[i + 1] - rgba[i] > 30 && rgba[i + 2] - rgba[i] > 20) n++;
  return n;
}
function meanRedBlueGap(rgba) {
  let s = 0;
  for (let i = 0; i < rgba.length; i += 4) s += Math.abs(rgba[i] - rgba[i + 2]);
  return s / (rgba.length / 4);
}

test(`${ID}: every cut, the close and every pulse sit on the 120 BPM beat grid at 24 fps`, () => {
  const onGrid = (sec, step) => Math.abs(sec / step - Math.round(sec / step)) < 1e-9;
  for (const s of evalMod.SHOT_TABLE) {
    assert.ok(onGrid(s.from, evalMod.BEAT_SEC) && onGrid(s.to, evalMod.BEAT_SEC), `shot ${s.id} must start and end on a beat`);
    assert.ok(Number.isInteger(s.from * FPS), `shot ${s.id} must cut on a whole frame`);
  }
  assert.ok(onGrid(evalMod.CLOSE_AT, evalMod.BAR_SEC), 'the close must land on a bar line');
  for (const t of evalMod.PULSE_TIMES) assert.ok(onGrid(t, evalMod.BEAT_SEC / 2), `pulse ${t}s must sit on the half-beat grid`);
  assert.equal(evalMod.PULSE_TIMES[0], evalMod.CLOSE_AT, 'the first light pulse is the close itself');
});

test(`${ID}: exploded view spreads long, hovers, snaps shut exactly on the close frame and lights up in the same frame`, () => {
  const close = Math.round(evalMod.CLOSE_AT * FPS);
  assert.ok(evalMod.spreadAmount(5.5) > 1.0, 'parts should drift slightly past full spread while hovering');
  const before = stateAt(close - 1);
  const at = stateAt(close);
  assert.ok(before.assembly.spread > 0 && before.assembly.spread < 0.6, 'the snap is an ease-in: one frame before the close the parts are still closing fast');
  assert.equal(at.assembly.spread, 0);
  assert.equal(before.awake, 0);
  assert.equal(at.awake, 1);
  assert.ok(at.pulses.length === 1 && at.pulses[0].head === 0, 'a pulse is born at the foot of the guide on the close frame');
  assert.ok(stateAt(close + 6).pulses[0].head > 0.3, 'the pulse climbs the guide');
  assert.ok(at.ripples.length === 1, 'the close sends one ripple across the floor');
});

test(`${ID}: accent colour belongs to light only: none before the close, plenty after`, () => {
  const plain = { dispersion: 0 };
  const dark = compMod.renderFrameRgba(stateAt(60, plain), W, H);
  const exploded = compMod.renderFrameRgba(stateAt(130, plain), W, H);
  const lit = compMod.renderFrameRgba(stateAt(150, plain), W, H);
  assert.equal(accentPixels(dark), 0, 'macro shot before the close must stay neutral');
  assert.equal(accentPixels(exploded), 0, 'exploded view before the close must stay neutral');
  assert.ok(accentPixels(lit) > 150, `after the close the guide and floor must glow (${accentPixels(lit)} px)`);
});

test(`${ID}: dispersion splits red from blue at thick glass edges`, () => {
  const none = meanRedBlueGap(compMod.renderFrameRgba(stateAt(60, { dispersion: 0 }), W, H));
  const some = meanRedBlueGap(compMod.renderFrameRgba(stateAt(60, { dispersion: 0.03 }), W, H));
  const more = meanRedBlueGap(compMod.renderFrameRgba(stateAt(60, { dispersion: 0.06 }), W, H));
  assert.ok(some > none * 2, `default dispersion should at least double the red/blue gap (${none.toFixed(2)} -> ${some.toFixed(2)})`);
  assert.ok(more > some, 'more dispersion, wider rainbow edges');
});

test(`${ID}: dark field opening: a mostly black frame with thin bright outlines`, () => {
  const rgba = compMod.renderFrameRgba(stateAt(20), W, H);
  let sum = 0;
  let bright = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const l = (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
    sum += l;
    if (l > 0.75) bright++;
  }
  const mean = sum / (W * H);
  assert.ok(mean < 0.1, `opening must read as a dark studio (mean luma ${mean.toFixed(3)})`);
  assert.ok(bright > 20 && bright < W * H * 0.05, `outlines must be bright but thin (${bright} px)`);
});

test(`${ID}: title glint only lives inside the title box and only while the closing sweep crosses it`, () => {
  const flat = new Uint8ClampedArray(64 * 36 * 4).fill(235);
  const run = (f, glintStrength) => {
    const h = compMod.create(makeTestCtx(), { glintStrength, backdropFalloff: 0 });
    h.apply(f, 0);
    return h.object.process(flat, [64, 36]);
  };
  const sweepFrame = Math.round(8.7 * FPS);
  const lit = run(sweepFrame, 1.2);
  const off = run(sweepFrame, 0);
  let inside = 0;
  let outside = 0;
  for (let y = 0; y < 36; y++) {
    for (let x = 0; x < 64; x++) {
      const i = (y * 64 + x) * 4;
      const d = lit[i + 1] - off[i + 1];
      const [bx0, by0, bx1, by1] = evalMod.TITLE_BOX;
      const nx = (x + 0.5) / 64, ny = (y + 0.5) / 36;
      if (nx >= bx0 && nx <= bx1 && ny >= by0 && ny <= by1) inside += d;
      else outside += Math.abs(d);
    }
  }
  assert.ok(inside > 0, 'the glint must brighten the title box during the sweep');
  assert.equal(outside, 0, 'nothing outside the title box may be painted by the glint');
  assert.deepEqual(run(Math.round(5 * FPS), 1.2), run(Math.round(5 * FPS), 0), 'no glint before the title exists');
});
