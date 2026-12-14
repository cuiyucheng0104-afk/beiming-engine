import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { cutDensity: 1.6, registerOffsetPx: 7, cadenceStep: 3, accentColor: '#2a6fe0' },
  frames: [0, 96, 192],
});

const ctx = makeTestCtx(5021, 'knife-cut-block');
const at = (f) => evalMod.evaluate(ctx, {}, f, 0).styleState;

test('knife-cut-block: PARAMS_SPEC matches card.json', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test('knife-cut-block: objects pose on twos while the camera moves on ones', () => {
  const a = at(106), b = at(107), c = at(108);
  assert.deepEqual(a.pose, b.pose, 'frames 106 and 107 must share one pose');
  assert.notDeepEqual(b.pose, c.pose, 'frame 108 must step to the next pose');
  assert.notDeepEqual(a.camera, b.camera, 'the slow push-in must move every frame');
});

test('knife-cut-block: big actions wind up, strike fast, then settle with overshoot', () => {
  const { anticipate } = evalMod;
  const o = { t0: 1, tAct: 1.3, tHit: 1.5, dip: 0.2, over: 0.1 };
  assert.ok(anticipate(1.2, o) < 0, 'wind-up goes the opposite way first');
  assert.ok(anticipate(1.5, o) > 1, 'the strike overshoots');
  assert.ok(Math.abs(anticipate(3, o) - 1) < 0.01, 'and then settles');
});

test('knife-cut-block: cuts jolt one or two frames, captions sit under every sheet and poster time, the peel only advances', () => {
  for (const f of [92, 144, 192]) assert.notDeepEqual(at(f).jolt, [0, 0], `frame ${f} must jolt`);
  for (const f of [95, 147, 195]) assert.deepEqual(at(f).jolt, [0, 0], `frame ${f} must be back in register`);
  for (const sec of [0.8, 2.2, 4.0, 5.8, 7.6, 9.1, 9.2]) assert.ok(at(Math.round(sec * 24)).caption, `caption must show at ${sec}s`);
  let prev = -1;
  for (let f = evalMod.PEEL.dropEnd; f < evalMod.PEEL.f1; f++) {
    const tr = at(f).transition;
    assert.equal(tr.phase, 'peel');
    assert.ok(tr.q >= prev, `peel progress must not go backwards at frame ${f}`);
    prev = tr.q;
  }
});

test('knife-cut-block: every gouge enters blunt and leaves sharp; three distinct widths', () => {
  for (const kind of ['cut', 'wedge', 'line']) {
    assert.ok(compMod.cutProfile(kind, 0) >= 0.7, `${kind} head must be blunt`);
    assert.ok(compMod.cutProfile(kind, 1) <= 0.001, `${kind} tail must come to a point`);
  }
  const { fine, mid, wide } = compMod.CUT_TIERS;
  assert.ok(fine < mid && mid < wide && wide / fine >= 5, 'hairline, hatch and gouge must read as three tiers');
});

test('knife-cut-block: the print filter is two-valued, keeps a wide bottom margin, and lets one accent show only on paper', () => {
  const W = 256, H = 144;
  const h = compMod.create(ctx, {});
  h.apply(100, 0);
  const out = h.object.process(makeTestPatternRgba(W, H), [W, H]);
  let mid = 0, accent = 0, dark = 0;
  for (let i = 0; i < out.length; i += 4) {
    const r = out[i], g = out[i + 1], b = out[i + 2];
    if (r - b > 80) { accent++; continue; }
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (l < 70) dark++;
    else if (l < 180) mid++;
  }
  assert.ok(mid / (W * H) < 0.02, `no grey ramps: mid-tone share ${(mid / (W * H)).toFixed(4)}`);
  assert.ok(dark / (W * H) > 0.15, 'the block must print mostly black ink');
  assert.ok(accent > 20, 'the warm red disc must come through as the single accent');
  const rowLuma = (y) => {
    let s = 0;
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      s += 0.2126 * out[o] + 0.7152 * out[o + 1] + 0.0722 * out[o + 2];
    }
    return s / W;
  };
  const paperRows = (from, step) => {
    let n = 0;
    for (let y = from; y >= 0 && y < H && rowLuma(y) > 200; y += step) n++;
    return n;
  };
  const top = paperRows(0, 1), bottom = paperRows(H - 1, -1);
  assert.ok(top >= 2 && bottom >= top * 3, `bottom paper margin must be much wider than the top (top ${top}, bottom ${bottom})`);
  h.dispose();
});

test('knife-cut-block: the closing title is fully carved before the poster and last contact-sheet frame', () => {
  const tPoster = 9.1 - 8.0;
  for (let i = 0; i < 'BEIMING'.length; i++) {
    assert.equal(compMod.titleCarve(i, 0.12, tPoster - 0.25), 1, `letter ${i} must be finished well before the poster time`);
  }
});

test('knife-cut-block: solid ink has no large-scale drift (no vignette or soft gradient across the block)', () => {
  const W = 256, H = 144;
  const h = compMod.create(ctx, {});
  h.apply(160, 0);
  const black = new Uint8ClampedArray(W * H * 4);
  for (let i = 3; i < black.length; i += 4) black[i] = 255;
  const out = h.object.process(black, [W, H]);
  const band = (x0, x1) => {
    let s = 0, n = 0;
    for (let y = 20; y < 100; y++) for (let x = x0; x < x1; x++) { const o = (y * W + x) * 4; s += 0.2126 * out[o] + 0.7152 * out[o + 1] + 0.0722 * out[o + 2]; n++; }
    return s / n;
  };
  const left = band(12, 60), mid = band(104, 152), right = band(196, 244);
  assert.ok(Math.max(left, mid, right) - Math.min(left, mid, right) < 3, `ink bands drift: ${left.toFixed(1)} / ${mid.toFixed(1)} / ${right.toFixed(1)}`);
  h.dispose();
});

test('knife-cut-block: only ink and paper, so no soft fall-off is ever drawn (gradients, blur, shadows)', () => {
  const src = readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  for (const bad of ['createRadialGradient', 'createLinearGradient', 'createConicGradient', 'shadowBlur', '.filter =']) {
    assert.ok(!src.includes(bad), `comp.mjs uses ${bad}: a woodblock has two values; cut shapes instead`);
  }
});
