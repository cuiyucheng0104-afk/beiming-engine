import assert from 'node:assert/strict';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { columns: 10, gutterPx: 22, signalColor: '#1f45e0', pageColor: '#efece4' },
  frames: [0, 96, 192],
});

const ctx = makeTestCtx(7316, 'grotesk-grid-kinetic');
const at = (f) => evalMod.evaluate(ctx, {}, f, 0).styleState;
const FRAMES = evalMod.NATIVE_FPS * evalMod.DURATION_SEC;
const FRAMES_PER_BEAT = evalMod.NATIVE_FPS * 60 / evalMod.TEMPO;

test('grotesk-grid-kinetic: PARAMS_SPEC matches card.json and the frame grid adds up to the frame width', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  for (let n = 10; n <= 14; n++) {
    for (const gut of [8, 16, 28]) {
      const g = evalMod.frameGrid(n, gut);
      const total = 2 * evalMod.STAGE.margin + n * g.col + (n - 1) * gut;
      assert.ok(Math.abs(total - evalMod.STAGE.w) < 1e-9, `columns ${n} gutter ${gut} sum to ${total}`);
      assert.ok(g.sheet.x > g.page.x1, 'the chart sheet sits right of the programme page');
    }
  }
});

test('grotesk-grid-kinetic: the press curve stays in [0, 1], never goes back, and is the only snap shape', () => {
  const { pressCurve } = evalMod;
  assert.equal(pressCurve(0), 0);
  assert.equal(pressCurve(1), 1);
  let prev = 0;
  for (let i = 1; i <= 400; i++) {
    const v = pressCurve(i / 400);
    assert.ok(v >= prev - 1e-12 && v <= 1, `no overshoot or reversal at ${i / 400}`);
    prev = v;
  }
  assert.ok(pressCurve(0.25) < 0.08, 'slow lift-off');
  assert.ok(pressCurve(0.75) > 0.92, 'dead stop at the end');
});

test('grotesk-grid-kinetic: every snap lands on a whole frame on the sixteenth-note grid', () => {
  for (const beat of evalMod.SNAP_LANDINGS) {
    const f = beat * FRAMES_PER_BEAT;
    assert.ok(Number.isInteger(f), `landing beat ${beat} must be a whole frame (got ${f})`);
    assert.equal(f % 3, 0, `landing beat ${beat} must sit on a sixteenth`);
  }
  // a concrete snap: the KUN headline is still moving one frame before its beat and settled on it
  assert.ok(at(23).head.inP < 1 && at(24).head.inP === 1);
});

test('grotesk-grid-kinetic: only the red module leaves the grid; it moves at one speed and pauses for exactly one eighth', () => {
  const s = (f) => evalMod.flightProgress(f / FRAMES_PER_BEAT);
  for (const f of [12, 48, 80]) assert.ok(at(f).hero.onGrid, `red module on grid at frame ${f}`);
  const mid = at(139);
  assert.equal(mid.hero.onGrid, false);
  assert.ok(Math.abs(mid.hero.col - Math.round(mid.hero.col)) > 0.01, 'its column is fractional');
  for (const bar of mid.bars) {
    assert.ok(Number.isInteger(bar.row) && Number.isInteger(bar.month), 'every other bar stays on grid lines');
  }
  assert.match(mid.readout.coords, /^\d\d\.\d\d · \d\d\.\d\d$/);
  assert.equal(mid.readout.alarm, true);

  const steps = [];
  for (let f = 105; f < 147; f++) steps.push(s(f + 1) - s(f));
  const moving = steps.filter((d) => d > 1e-9);
  const still = steps.filter((d) => d <= 1e-9);
  for (const d of moving) assert.ok(Math.abs(d - moving[0]) < 1e-9 || d < moving[0], 'linear: one speed throughout');
  assert.ok(still.length >= FRAMES_PER_BEAT / 2 - 1 && still.length <= FRAMES_PER_BEAT / 2 + 1,
    `pause lasts one eighth (${still.length} frames)`);
  assert.equal(at(FRAMES - 1).hero.flight, 1);
  assert.ok(Math.abs(at(FRAMES - 1).hero.radius - at(FRAMES - 1).hero.w / 2) < 1e-9, 'it lands as a disc');
});

test('grotesk-grid-kinetic: re-flow ripples two bars at a time, nearest to the disc first', () => {
  const first = new Map();
  for (let f = 140; f < 180; f++) {
    at(f).bars.forEach((bar, i) => { if (bar.moving && !first.has(i)) first.set(i, f); });
  }
  assert.equal(first.size, 9, 'all nine bars re-flow');
  const counts = {};
  for (const f of first.values()) counts[f] = (counts[f] ?? 0) + 1;
  for (const c of Object.values(counts)) assert.ok(c <= 2, 'never more than two bars start together');
  const { monthW, rowH } = evalMod.sheetModule(evalMod.frameGrid(12, 16).sheet.w);
  const { inset } = evalMod.SHEET;
  const dx = inset + evalMod.DISC.month * monthW;
  const dy = inset + evalMod.DISC.row * rowH;
  const dist = evalMod.CALM_BARS.map(([m, r, span]) => Math.hypot(inset + (m + 0.5) * monthW - dx, inset + (r + span / 2) * rowH - dy));
  const byStart = [...first.entries()].sort((a, z) => a[1] - z[1] || dist[a[0]] - dist[z[0]]).map(([i]) => i);
  for (let k = 1; k < byStart.length; k++) {
    assert.ok(dist[byStart[k]] >= dist[byStart[k - 1]], 'bars nearer the landed disc move first');
  }
});

// recording stand-in for CanvasRenderingContext2D: no-ops, plus a log of every fillText/strokeText and its font
function recordingContext() {
  const log = [];
  const state = { font: '10px sans-serif' };
  const pxOf = (font) => Number(/([\d.]+)px/.exec(font)?.[1] ?? 10);
  const api = {
    measureText(text) {
      const px = pxOf(state.font);
      return {
        width: text.length * px * 0.55,
        actualBoundingBoxLeft: -px * 0.03,
        actualBoundingBoxRight: px * 0.5,
        actualBoundingBoxAscent: px * 0.7,
      };
    },
    fillText(text) { log.push({ text, font: state.font }); },
    strokeText(text) { log.push({ text, font: state.font }); },
  };
  const g = new Proxy(state, {
    get(target, key) {
      if (key in api) return api[key];
      if (key in target) return target[key];
      return () => {};
    },
    set(target, key, value) { target[key] = value; return true; },
  });
  return { g, log };
}

test('grotesk-grid-kinetic: every frame renders, and all font text stays inside the repo font subsets (no system fallback)', () => {
  const h = compMod.create(ctx, {});
  const { g, log } = recordingContext();
  for (let f = 0; f < FRAMES; f++) {
    h.apply(f, 0);
    h.object.renderCanvas(g, [1280, 720], at(f));
  }
  h.dispose();
  assert.ok(log.length > 200, 'the film draws figures and readouts');
  const families = new Set();
  for (const { text, font } of log) {
    const fam = /"([^"]+)"/.exec(font)?.[1];
    families.add(fam);
    assert.ok(Object.hasOwn(compMod.FONT_SUBSETS, fam), `unexpected font family ${fam}`);
    for (const ch of text) assert.ok(compMod.FONT_SUBSETS[fam].includes(ch), `"${ch}" is not in the ${fam} subset`);
  }
  assert.ok(families.has('Barlow') && families.has('NotoSansSC'));
  for (const word of ['KUN', 'PENG', 'BEIMING', 'GRID', 'BAR', 'LI']) {
    for (const ch of word) assert.equal(compMod.glyphRoute(ch), 'code', `${ch} is a code-drawn capital`);
  }
  assert.throws(() => compMod.glyphRoute('Q'), RangeError);
});

test('grotesk-grid-kinetic: the print filter keeps paper, ink, greys and exactly one saturated colour', () => {
  const W = 128, H = 72;
  const h = compMod.create(ctx, {});
  h.apply(96, 0);
  const out = h.object.process(makeTestPatternRgba(W, H), [W, H]);
  h.dispose();
  const sig = parseHexColor(card.params.signalColor.default);
  const colours = new Set();
  let signal = 0;
  for (let i = 0; i < out.length; i += 4) {
    const r = out[i], g = out[i + 1], b = out[i + 2];
    colours.add(`${r},${g},${b}`);
    const mx = Math.max(r, g, b);
    const sat = mx ? (mx - Math.min(r, g, b)) / mx : 0;
    if (sat > 0.3) {
      assert.deepEqual([r, g, b], sig, 'the only saturated colour is the signal');
      signal++;
    }
  }
  assert.ok(colours.size <= 6, `at most page, paper, ink, grey, rule and signal (got ${colours.size})`);
  assert.ok(signal > 20, 'the red disc of the test pattern prints in the signal colour');
});
