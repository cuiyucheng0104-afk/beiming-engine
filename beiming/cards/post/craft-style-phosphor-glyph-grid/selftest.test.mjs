import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { FONT, composeFrame, phosphorScreen } = compMod;
const { EYE_CELL, GRID, LAYOUT, SCRIPT, TIMING, evaluate, fishCells, scriptStrings } = evalMod;
const ID = evalMod.CARD_ID;
const W = 1280;
const H = 720;
const sec = (t) => Math.round(t * evalMod.NATIVE_FPS);

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { phosphorColor: '#FF8A2A', accentColor: '#7CF0D8', glow: 1.4, scanline: 0.7, curvature: 0.09, afterglowSec: 0.2 },
  invalidParams: { scanline: 2 },
  frames: [20, 139, 218],
});

function render(t, params = {}) {
  const st = evaluate(makeTestCtx(), params, sec(t), 0).styleState;
  const { amber, cold } = composeFrame(st, W, H);
  return { st, rgba: phosphorScreen(amber, cold, W, H, st.params, st) };
}
const luma = (p, i) => 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2];
const params = evaluate(makeTestCtx(), {}, 0, 0).styleState.params;

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test(`${ID}: every on-screen glyph exists in the repo font subsets baked into the card`, () => {
  for (const [font, text] of scriptStrings()) {
    for (const ch of text) {
      if (ch === ' ') continue;
      assert.ok(FONT[font].has(ch), `"${ch}" in "${text}" is missing from font ${font}; only glyphs from fonts/ subsets may appear`);
    }
  }
  for (const step of evalMod.DENSITY_LADDER) for (const ch of step.chars) assert.ok(FONT.s.has(ch), `ladder glyph ${ch}`);
  for (const l of SCRIPT.band) for (const [w] of l.words) assert.equal(w, w.toUpperCase(), `status band words must be upper case: ${w}`);
});

test(`${ID}: one shared grid — every glyph sits on integer cells and the grids nest`, () => {
  const g = GRID.grain;
  for (const k of ['text', 'title', 'band']) {
    assert.equal(GRID[k].h / GRID[k].w, 2, `${k} cell must be twice as tall as wide`);
  }
  for (const k of ['text', 'title']) assert.equal(GRID[k].w % g.w, 0, `${k} grid must share the image grain lines`);
  for (const c of fishCells()) assert.ok(Number.isInteger(c.col) && Number.isInteger(c.row));
  for (const l of [...SCRIPT.page1, ...SCRIPT.page2, ...SCRIPT.nested]) assert.ok(Number.isInteger(l.col) && Number.isInteger(l.row));
  assert.equal(W / GRID.text.w, 80, 'body terminal is 80 columns');
  assert.equal(W / GRID.title.w, 20, 'title grid is 20 columns');
  assert.equal(W / g.w, 160, 'image grain is 160 columns');
});

test(`${ID}: character image has dense / plain / dot tiers, a brighter rim, sparse far side and one cold eye`, () => {
  const cells = fishCells();
  const tiers = new Set(cells.map((c) => c.tier));
  for (const t of ['bold', 'normal', 'dot', 'rim']) assert.ok(tiers.has(t), `tier ${t} missing`);
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const rim = cells.filter((c) => c.rim && !c.cold).map((c) => c.energy);
  const inner = cells.filter((c) => !c.rim && !c.cold).map((c) => c.energy);
  assert.ok(mean(rim) > 1.3 * mean(inner), `rim ${mean(rim)} must out-shine interior ${mean(inner)}`);
  const near = cells.filter((c) => c.far < 0.2 && c.tier === 'bold').length;
  const far = cells.filter((c) => c.far > 0.8 && c.tier === 'bold').length;
  assert.ok(near > 40 && far === 0, 'near side dense and bold, far side thin');
  const cold = cells.filter((c) => c.cold);
  assert.equal(cold.length, 1);
  assert.deepEqual([cold[0].col, cold[0].row, cold[0].ch], [EYE_CELL.col, EYE_CELL.row, '0']);
});

test(`${ID}: hero frame is mostly near-black, single amber ramp, cold only on the eye`, () => {
  const { rgba } = render(5.8);
  let dark = 0;
  const ex = EYE_CELL.col * GRID.grain.w + 4;
  const ey = EYE_CELL.row * GRID.grain.h + 8;
  let coldPix = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (luma(rgba, i) < 40) dark++;
      const [r, g, b] = [rgba[i], rgba[i + 1], rgba[i + 2]];
      if (b > g + 2 || b > r + 2) {
        coldPix++;
        assert.ok(Math.hypot(x - ex, y - ey) < 48, `cold pixel at ${x},${y} outside the eye`);
      } else {
        assert.ok(r + 2 >= g && g + 2 >= b, `non-amber pixel ${r},${g},${b} at ${x},${y}`);
      }
    }
  }
  assert.ok(dark / (W * H) > 0.8, `near-black share ${(dark / (W * H)).toFixed(2)} must dominate`);
  assert.ok(coldPix > 20, 'the eye must actually read as cold');
});

// A lone glyph / flat fields through the screen pass, to measure the physics in isolation.
function field(fill) {
  const E = new Float32Array(W * H);
  fill(E);
  return phosphorScreen(E, null, W, H, params, { frame: 0, flicker: 0 });
}

test(`${ID}: bloom spills at least half a text cell past a bright glyph`, () => {
  const g = FONT.s.get('M');
  const x0 = 632;
  const y0 = 344;
  const out = field((E) => {
    for (let y = 0; y < 32; y++) for (let x = 0; x < 16; x++) if (g.bits[(y >> 1) * 8 + (x >> 1)]) E[(y0 + y) * W + x0 + x] = 0.95;
  });
  const row = y0 + 16;
  let inkRight = 0;
  for (let x = 0; x < 16; x++) if (g.bits[8 * 8 + (x >> 1)]) inkRight = x0 + x;
  const bg = luma(out, (row * W + 900) * 4);
  const half = GRID.text.w / 2;
  assert.ok(luma(out, (row * W + inkRight + half) * 4) > bg + 6, 'glow must still be visible half a text cell out');
  assert.ok(luma(out, (row * W + inkRight + 120) * 4) < bg + 3, 'glow must fade out, not wash the screen');
});

test(`${ID}: thin horizontal scanlines, pressed down where bright, no RGB triads`, () => {
  const mod = (lvl) => {
    const out = field((E) => E.fill(lvl));
    const col = [];
    for (let y = 300; y < 420; y++) col.push(luma(out, (y * W + 640) * 4));
    const mid = (Math.max(...col) + Math.min(...col)) / 2;
    const falls = [];
    for (let i = 1; i < col.length; i++) if (col[i - 1] >= mid && col[i] < mid) falls.push(i);
    const period = (falls.at(-1) - falls[0]) / (falls.length - 1);
    let flat = 0;
    for (let x = 560; x < 720; x++) {
      const i = (360 * W + x) * 4;
      flat = Math.max(flat, Math.abs(out[i + 1] / Math.max(1, out[i]) - out[(360 * W + 640) * 4 + 1] / Math.max(1, out[(360 * W + 640) * 4])));
    }
    return { depth: (Math.max(...col) - Math.min(...col)) / Math.max(...col), period, flat };
  };
  const dim = mod(0.25);
  const bright = mod(1.1);
  assert.ok(dim.depth > 0.2, `scanlines must show in dark areas (${dim.depth})`);
  assert.ok(bright.depth < dim.depth * 0.6, 'bright areas press the scanlines down');
  assert.ok(dim.period >= 5 && dim.period <= 7, `about 5-6 lines per text cell, period ${dim.period}`);
  assert.ok(GRID.text.h / dim.period <= 6.5);
  assert.ok(dim.flat < 0.06, 'no column-periodic RGB mask along a row');
});

test(`${ID}: curved glass, rounded dark corners, darker edges`, () => {
  const flat = field((E) => E.fill(0.3));
  assert.deepEqual([...flat.slice(0, 3)], [3, 2, 2], 'corner outside the rounded screen is bezel black');
  const c = luma(flat, (360 * W + 640) * 4);
  const edge = luma(flat, (360 * W + 30) * 4);
  assert.ok(edge < 0.8 * c, 'edges darker than centre');
  const line = field((E) => { for (let x = 0; x < W; x++) { E[80 * W + x] = 1; E[81 * W + x] = 1; } });
  const peakRow = (x) => {
    let best = 0;
    let by = 0;
    for (let y = 40; y < 140; y++) { const v = luma(line, (y * W + x) * 4); if (v > best) { best = v; by = y; } }
    return by;
  };
  assert.ok(peakRow(160) - peakRow(640) >= 2, 'a straight grid row bows toward the centre near the sides');
});

test(`${ID}: typing rhythm, square cursor on a fixed beat, status band never zooms`, () => {
  const deltas = (keys) => keys.slice(1).map((k, i) => k - keys[i]);
  const sd = (xs) => { const m = xs.reduce((a, b) => a + b, 0) / xs.length; return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length); };
  const [cmd, nav, scan] = SCRIPT.page1;
  assert.ok(sd(deltas(cmd.keys).filter((d) => d > 0)) > 0.05, 'human typing is uneven');
  assert.ok(sd(deltas(nav.keys)) < 1e-9 && Math.max(...deltas(nav.keys)) <= 0.04, 'machine output is fast and even');
  const emph = deltas(scan.keys.slice(6));
  assert.ok(Math.min(...emph) >= 0.15, 'emphasis lands one glyph per beat');

  const level = (t) => evaluate({}, {}, sec(t), 0).styleState.page1.cursor.level;
  const idle = [6.4, 6.4 + TIMING.blinkPeriod, 6.4 + 2 * TIMING.blinkPeriod].map(level);
  assert.ok(Math.abs(idle[0] - idle[1]) < 0.02 && Math.abs(idle[1] - idle[2]) < 0.02, 'cursor blinks on a fixed period');
  assert.ok(idle[0] < 0.5 && level(6.6) === 1, 'cursor actually goes dark between beats');
  for (const t of [9.1, 9.2]) assert.equal(evaluate({}, {}, sec(t), 0).styleState.page2.cursor.level, 1, `cursor lit on the poster frames (${t}s)`);
  const c = evaluate({}, {}, sec(5.5), 0).styleState.page1.cursor;
  assert.ok(Number.isInteger(c.col) && Number.isInteger(c.row));

  const bandEnergy = (t) => {
    const st = evaluate({}, {}, sec(t), 0).styleState;
    const { amber } = composeFrame(st, W, H);
    let s = 0;
    for (let y = LAYOUT.bandTop; y < H; y++) for (let x = 0; x < 6 * GRID.band.w + 40; x++) s += amber[y * W + x];
    return s;
  };
  assert.ok(Math.abs(bandEnergy(5.8) - bandEnergy(7.4)) < 1e-3, 'reverse-video label is pinned while the scene zooms 90x');
  assert.equal(SCRIPT.bandLabel.trim(), SCRIPT.bandLabel.trim().toUpperCase());
});

test(`${ID}: transitions are power cycles, clear-and-redraw and a held push into a glyph — never a cross-fade`, () => {
  const S = (t) => evaluate({}, {}, sec(t), 0).styleState;
  assert.ok(S(0.04).power.dot > 0 && S(0.04).power.sx === 0, 'power-on starts from a dot');
  assert.ok(S(0.17).power.line > 0 && S(0.17).power.sy === 0, 'then a line');
  assert.equal(S(1).power.sx, 1);
  assert.ok(S(9.95).power.sx === 0 && S(9.95).power.dot > 0, 'power-off collapses back to a dot');
  assert.equal(S(TIMING.zoom[0] - 0.05).zoom.z, 1, 'hold before the push-in');
  assert.ok(SCRIPT.page1.at(-1).keys.at(-1) < TIMING.zoom[0] - 0.3, 'the last line settles before the hold ends');
  const deep = S(7.6);
  assert.equal(deep.zoom.z, TIMING.zoomMax);
  assert.ok(deep.page1.nested.lines.length === 2, 'a smaller screen is typing inside the eye glyph');
  const clearing = S(TIMING.clear + 0.1);
  assert.equal(clearing.page2, null, 'old page fades out on phosphor afterglow before the redraw');
  assert.ok(clearing.page1.fade < 0.4);
  assert.ok(S(TIMING.redraw - 0.05).page1.fade < 0.05, 'old page has decayed before the redraw');
  assert.equal(S(TIMING.redraw + 0.05).page1, null, 'no overlap of old and new page');
});

test(`${ID}: renderCanvas only puts pixels (no strokes, panels or bitmaps) and process() turns any frame into amber glyphs`, () => {
  const calls = [];
  const ctx2d = new Proxy({}, {
    get: (_, k) => (k === 'createImageData'
      ? (w, h) => { calls.push(k); return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; }
      : (...a) => { calls.push(k); return a; }),
  });
  const h = compMod.create(makeTestCtx(), {});
  h.apply(sec(5.8), 0);
  h.object.renderCanvas(ctx2d, [320, 180]);
  assert.deepEqual(calls, ['createImageData', 'putImageData']);

  const w = 320;
  const hh = 180;
  const src = new Uint8ClampedArray(w * hh * 4);
  for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    src.set([x % 255, (y * 3) % 255, 255 - (x % 255), 255], i);
  }
  const out = h.object.process(src, [w, hh]);
  for (let i = 0; i < out.length; i += 4) assert.ok(out[i] + 2 >= out[i + 1] && out[i + 1] + 2 >= out[i + 2], 'process output is a single amber ramp');
  h.dispose();
});
