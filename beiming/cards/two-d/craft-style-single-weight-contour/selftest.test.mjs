import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'two-d.craft-style-single-weight-contour';
const FPS = evalMod.NATIVE_FPS;
const ctx = makeTestCtx();
const at = (f, params = {}) => evalMod.evaluate(ctx, params, f, 0).styleState;
const atT = (t, params = {}) => at(Math.round(t * FPS), params);
const SHEET_TIMES = [0.8, 2.2, 4.0, 5.8, 7.6, 9.2];

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: {
    lineWeight: 1.8, rowCount: 48, kunRise: 1.4, lineColor: '#9FD3E6', groundColor: '#101010', accentColor: '#FF8A5C', grain: 0.1, vignette: 0.2,
  },
  invalidParams: { rowCount: 12.5 },
  frames: [0, 96, 192],
});

/** 画一帧，返回录制日志。 */
function drawLog(st, W = 640, H = 360) {
  const entries = [];
  let path = [];
  const state = {
    lineWidth: 1, strokeStyle: '#000', fillStyle: '#000', globalCompositeOperation: 'source-over', font: '10px sans-serif',
  };
  const stack = [];
  const grad = () => ({ addColorStop() {} });
  const methods = {
    save: () => stack.push({ ...state }),
    restore: () => Object.assign(state, stack.pop()),
    setTransform() {}, clip() {}, rect() {}, closePath() {},
    beginPath: () => { path = []; },
    moveTo: (x, y) => path.push([x, y]),
    lineTo: (x, y) => path.push([x, y]),
    arc: (x, y) => path.push([x, y]),
    stroke: () => entries.push({ op: 'stroke', width: state.lineWidth, style: state.strokeStyle, pts: path.slice() }),
    fill: () => entries.push({ op: 'fill', style: state.fillStyle, pts: path.slice() }),
    fillRect: () => entries.push({ op: 'fillRect', style: state.fillStyle }),
    strokeText: (text) => entries.push({ op: 'strokeText', width: state.lineWidth, style: state.strokeStyle, text, font: state.font }),
    fillText: (text) => entries.push({ op: 'fillText', text, font: state.font }),
    measureText: (text) => ({ width: text.length * 50 }),
    createLinearGradient: grad,
    createRadialGradient: grad,
  };
  const ctx2d = new Proxy(methods, {
    get: (o, k) => (k in o ? o[k] : state[k]),
    set: (_o, k, v) => { state[k] = v; return true; },
  });
  compMod.drawFrame(ctx2d, st, W, H);
  return entries;
}

const rgbOf = (style) => style.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number);
const sameRgb = (style, hex) => rgbOf(style).every((v, i) => Math.abs(v - parseHexColor(hex)[i]) <= 1);

test(`${ID}: every cue lands on the 90 BPM half-beat grid and on a whole 30 fps frame`, () => {
  for (const [name, t] of Object.entries(evalMod.CUE)) {
    const halfBeats = t / (evalMod.BEAT / 2);
    assert.ok(Math.abs(halfBeats - Math.round(halfBeats)) < 1e-9, `${name} is off the half-beat grid`);
    assert.ok(Math.abs(t * FPS - Math.round(t * FPS)) < 1e-6, `${name} is not a whole frame`);
  }
  assert.ok(evalMod.SETTLE_DONE <= evalMod.CUE.solidEnd + 1e-9, 'every current has settled before the sea turns solid');
});

test(`${ID}: one line weight for the whole frame, equal to the parameter scaled to the frame width`, () => {
  for (const [W, H, weight] of [[640, 360, 1.1], [1280, 720, 1.7]]) {
    for (const t of SHEET_TIMES) {
      const entries = drawLog(atT(t, { lineWeight: weight }), W, H);
      const widths = new Set(entries.filter((e) => e.op === 'stroke' || e.op === 'strokeText').map((e) => e.width));
      assert.deepEqual([...widths], [weight * (W / 1280)], `t=${t}s ${W}px: stroke widths ${[...widths].join(', ')}`);
    }
  }
  const late = drawLog(atT(9.2), 640, 360);
  assert.ok(late.some((e) => e.op === 'strokeText'), 'the title is an outline (strokeText), drawn with the same weight');
  assert.ok(!late.some((e) => e.op === 'fillText' && e.text === '北冥'), 'the title is never filled');
});

test(`${ID}: once solid, every sea row is filled with the ground colour right before it is stroked, far rows first`, () => {
  const st = atT(5.8);
  assert.equal(st.solid, 1);
  const entries = drawLog(st, 640, 360);
  const rows = [];
  entries.forEach((e, k) => {
    if (e.op === 'stroke' && e.pts.length === evalMod.SEA.points) rows.push(k);
  });
  assert.equal(rows.length, st.params.rowCount, 'every row drawn once as a single contour');
  for (const k of rows) {
    const prev = entries[k - 1];
    assert.equal(prev.op, 'fill', 'row stroke follows its occluding fill');
    assert.ok(sameRgb(prev.style, st.params.groundColor), 'occluder uses the ground colour');
    assert.equal(prev.pts.length, evalMod.SEA.points + 2, 'occluder is the row closed down past the frame bottom');
  }
  const meanY = (k) => entries[k].pts.reduce((a, p) => a + p[1], 0) / entries[k].pts.length;
  assert.ok(meanY(rows[0]) < meanY(rows[rows.length - 1]), 'first row drawn sits higher (farther) than the last');
});

test(`${ID}: each current settles once, near rows first, and the segments of a row join end to end`, () => {
  const R = 64;
  const N = R * evalMod.SEA.perRow;
  for (let i = 0; i < N; i += 37) {
    let prev = -1;
    for (let f = 0; f < FPS * evalMod.DURATION_SEC; f += 3) {
      const m = evalMod.settleOf(i, f / FPS, R);
      assert.ok(m >= prev, `current ${i} un-settles at frame ${f}`);
      prev = m;
    }
    assert.equal(evalMod.settleOf(i, evalMod.CUE.settle - 1e-6, R), 0);
    assert.equal(evalMod.settleOf(i, evalMod.SETTLE_DONE, R), 1);
  }
  const nearStart = evalMod.settleOf(0, evalMod.CUE.settle + 0.6, R);
  const farStart = evalMod.settleOf(N - 1, evalMod.CUE.settle + 0.6, R);
  assert.ok(nearStart > farStart, 'nearest row settles before the farthest');
  for (let k = 0; k < evalMod.SEA.perRow - 1; k++) {
    assert.equal(evalMod.segmentSpan(k)[1], evalMod.segmentSpan(k + 1)[0], `segment ${k} meets segment ${k + 1}`);
  }
  assert.equal(evalMod.segmentSpan(0)[0], 0);
  assert.equal(evalMod.segmentSpan(evalMod.SEA.perRow - 1)[1], 1);
  const s = atT(4.5);
  assert.equal(s.currentsLive, false, 'after settling only whole rows are drawn');
});

test(`${ID}: the accent colour appears only once the spine trace starts, and then only on the spine`, () => {
  const accent = at(0).params.accentColor;
  const accentStrokes = (t) => drawLog(atT(t), 640, 360).filter((e) => (e.op === 'stroke' || e.op === 'strokeText') && sameRgb(e.style, accent));
  for (const t of [0.8, 2.2, 4.0, 5.8, evalMod.CUE.trace - 0.05]) assert.equal(accentStrokes(t).length, 0, `no accent stroke at ${t}s`);
  for (const t of [7.6, 9.2]) {
    const hits = accentStrokes(t);
    assert.equal(hits.length, 1, `exactly one accent stroke at ${t}s`);
  }
  assert.ok(accentStrokes(9.2)[0].pts.length > accentStrokes(7.0)[0].pts.length, 'the spine grows along the trace');
});

test(`${ID}: the kun's back only rises to its height, the ripple front only spreads`, () => {
  let prev = -1;
  for (let f = Math.round(evalMod.CUE.rise * FPS); f <= Math.round(evalMod.CUE.riseEnd * FPS); f++) {
    const h = evalMod.kunLift(f / FPS);
    assert.ok(h >= prev - 1e-9, `back sinks at frame ${f}`);
    prev = h;
  }
  assert.equal(evalMod.kunLift(evalMod.CUE.rise - 0.01), 0);
  assert.ok(Math.abs(evalMod.kunLift(evalMod.CUE.riseEnd) - evalMod.KUN.height) < 1e-9);
  const crest = (t) => evalMod.seaHeight(evalMod.KUN.x, evalMod.KUN.z, t);
  assert.ok(crest(6.0) - crest(3.0) > evalMod.KUN.height * 0.8, 'the back breaks the surface');
  let r0 = -Infinity;
  for (let t = evalMod.CUE.spout; t < 10; t += 0.25) {
    const r = evalMod.rippleRadius(t);
    assert.ok(r > r0, 'ripple radius grows');
    r0 = r;
  }
  assert.equal(evalMod.rippleRadius(evalMod.CUE.spout - 0.01), -1);
});

test(`${ID}: the pixel filter draws one-pixel contour lines between equal-luminance bands`, () => {
  const W = 48, H = 8;
  const img = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4;
    img[o] = img[o + 1] = img[o + 2] = Math.round((x / (W - 1)) * 255);
    img[o + 3] = 255;
  }
  const p = { ...at(0).params, grain: 0, vignette: 0 };
  const out = compMod.contourFrame(img, W, H, at(0), p);
  const line = parseHexColor(p.lineColor);
  const row = Array.from({ length: W }, (_, x) => out[(4 * W + x) * 4] !== parseHexColor(p.groundColor)[0]);
  let runs = 0, longest = 0, cur = 0;
  for (const on of row) {
    if (on) { cur++; if (cur === 1) runs++; longest = Math.max(longest, cur); } else cur = 0;
  }
  assert.ok(runs >= 8, `a smooth ramp yields many contour lines (${runs})`);
  assert.equal(longest, 1, 'each contour is exactly one pixel wide');
  assert.ok(out[(4 * W + row.indexOf(true)) * 4] <= line[0], 'contours use the line colour');
});

test(`${ID}: the camera never stops and never jumps`, () => {
  let prev = null;
  for (let f = 1; f < FPS * evalMod.DURATION_SEC; f++) {
    const a = evalMod.cameraAt((f - 1) / FPS).eye;
    const b = evalMod.cameraAt(f / FPS).eye;
    const step = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    assert.ok(step > 1e-3 && step < 0.2, `frame ${f}: camera step ${step}`);
    if (prev !== null) assert.ok(Math.abs(step - prev) < 0.01, `frame ${f}: speed jumps`);
    prev = step;
  }
});

test(`${ID}: every on-screen character exists in the repo font subsets`, () => {
  const cps = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const sets = { brush: cps('MaShanZheng-400.woff2'), sans: cps('NotoSansSC-var.woff2') };
  const has = (set, ch) => (set.has ? set.has(ch.codePointAt(0)) : ch.codePointAt(0) in set);
  for (const [face, strings] of Object.entries(compMod.SCREEN_TEXT)) {
    for (const s of strings) for (const ch of s) assert.ok(has(sets[face], ch), `${face} lacks "${ch}"`);
  }
  const written = drawLog(atT(9.6), 640, 360).filter((e) => e.op === 'strokeText' || e.op === 'fillText');
  const allowed = new Set(Object.values(compMod.SCREEN_TEXT).flat());
  assert.ok(written.length >= 2);
  for (const e of written) {
    assert.ok(allowed.has(e.text), `unexpected on-screen text "${e.text}"`);
    assert.ok(/MaShanZheng|NotoSansSC/.test(e.font) && !/sans-serif|serif/.test(e.font.replace(/"[^"]*"/g, '')), `font has no system fallback: ${e.font}`);
  }
});
