import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const E = evalMod;
const ID = E.CARD_ID;
const FPS = E.NATIVE_FPS;
const at = (t, params = {}) => E.evaluate(makeTestCtx(), params, Math.round(t * FPS), 0).styleState;
const allFrames = Array.from({ length: E.RUNTIME_SEC * FPS }, (_, f) => f);

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { pointerRed: '#D63A2A', sourceGrain: 0.42, chartPush: 1.3, flashFrames: 5 },
  invalidParams: { chartPush: 2.4 },
  frames: [12, 120, 218],
});

/** A Canvas2D stand-in that records every fillText with the font it was set in. */
function recordingCanvas(log) {
  const state = {};
  const calls = {
    measureText: (s) => ({ width: [...s].length * 10 }),
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    fillText: (s) => log.push({ text: String(s), font: state.font }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };
  return new Proxy(state, {
    get: (t, k) => (k in calls ? calls[k] : k in t ? t[k] : () => {}),
    set: (t, k, v) => {
      t[k] = v;
      return true;
    },
  });
}

test(`${ID}: layouts tile the film and every cut sits on the half-second grid`, () => {
  assert.deepEqual(E.LAYOUTS.map((l) => l.id), ['wire-chart', 'freeze-loupe', 'chart-push', 'plan-cones', 'evidence-map']);
  assert.equal(E.LAYOUTS[0].from, 0);
  assert.equal(E.LAYOUTS.at(-1).to, E.RUNTIME_SEC);
  for (let i = 0; i < E.LAYOUTS.length; i++) {
    const l = E.LAYOUTS[i];
    if (i > 0) assert.equal(l.from, E.LAYOUTS[i - 1].to, 'no gaps, no overlaps');
    for (const edge of [l.from, l.to]) assert.equal(edge / E.CUT_GRID_SEC, Math.round(edge / E.CUT_GRID_SEC), `cut ${edge}s off the grid`);
  }
  const seen = allFrames.map((f) => E.evaluate(makeTestCtx(), {}, f, 0).styleState.layoutIndex);
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i] === seen[i - 1] || seen[i] === seen[i - 1] + 1, 'layouts only advance');
});

test(`${ID}: one event clock — never runs backwards, freezes on the decisive second and stays there`, () => {
  let prev = -Infinity;
  for (const f of allFrames) {
    const s = E.evaluate(makeTestCtx(), {}, f, 0).styleState;
    assert.ok(s.clock >= prev - 1e-9, `clock went backwards at frame ${f}`);
    prev = s.clock;
    if (s.t >= E.FREEZE_AT) {
      assert.equal(s.clock, E.MOMENT);
      assert.equal(s.clockLabel, '05:54:07');
    }
  }
  // the last half second before the freeze runs at real speed: one event second per film second
  const a = at(2.6).clock;
  const b = at(2.9).clock;
  assert.ok(Math.abs((b - a) - 0.3) < 1e-6);
});

test(`${ID}: messages land exactly when the clock reaches their stamp, in order, and type out`, () => {
  for (const f of allFrames.filter((x) => x < E.LAYOUTS[1].from * FPS)) {
    const s = E.evaluate(makeTestCtx(), {}, f, 0).styleState;
    s.wires.forEach((w, i) => assert.equal(w.landed, s.clock >= E.WIRES[i].stamp, `wire ${i} at frame ${f}`));
  }
  const land = E.WIRES.map((w) => E.filmTimeOfClock(w.stamp));
  for (let i = 1; i < land.length; i++) assert.ok(land[i] > land[i - 1]);
  const end = at(2.45);
  end.wires.forEach((w, i) => assert.equal(w.typed, [...E.WIRES[i].body].length, 'every body fully typed before the cut'));
});

test(`${ID}: the circle is drawn clockwise in exactly half a second; the label waits for 60 %`, () => {
  assert.equal(E.RING_SEC, 0.5);
  const f0 = Math.round(E.RING_START * FPS);
  const f1 = Math.round((E.RING_START + E.RING_SEC) * FPS);
  assert.equal(f1 - f0, 15);
  assert.equal(E.evaluate(makeTestCtx(), {}, f0, 0).styleState.ringSweep, 0);
  assert.equal(E.evaluate(makeTestCtx(), {}, f1, 0).styleState.ringSweep, 1);
  let prev = 0;
  for (let f = f0; f <= f1; f++) {
    const s = E.evaluate(makeTestCtx(), {}, f, 0).styleState;
    assert.ok(s.ringSweep >= prev);
    assert.equal(s.ringLabel, s.ringSweep >= 0.6);
    prev = s.ringSweep;
  }
  assert.ok(E.RING_START >= E.FREEZE_AT, 'circle only on a frozen frame');
});

test(`${ID}: cut-in flashes last exactly flashFrames frames`, () => {
  for (const n of [2, 3, 5]) {
    const cut = Math.round(E.LAYOUTS[3].from * FPS);
    const lit = [];
    for (let f = cut; f < cut + 8; f++) lit.push(E.evaluate(makeTestCtx(), { flashFrames: n }, f, 0).styleState.cutFlash > 0);
    assert.equal(lit.filter(Boolean).length, n);
    assert.ok(lit.slice(0, n).every(Boolean));
  }
});

test(`${ID}: chart push never exceeds 1.9x`, () => {
  assert.throws(() => at(5.4, { chartPush: 1.95 }));
  for (const f of allFrames) assert.ok(E.evaluate(makeTestCtx(), { chartPush: 1.9 }, f, 0).styleState.chartZoom <= 1.9 + 1e-9);
});

test(`${ID}: evidence map — every link converges on one point, ticks land 0.12 s apart after their link`, () => {
  const { sources, target, zoneSpan } = compMod.evidenceLinks();
  assert.equal(sources.length, E.LINK_COUNT);
  assert.ok(target[0] >= zoneSpan[0] && target[0] <= zoneSpan[1], 'the shared point sits inside the red zone');
  assert.equal(new Set(sources.map((s) => s.join(','))).size, E.LINK_COUNT, 'five different sources');
  for (let i = 0; i < E.LINK_COUNT; i++) {
    const linkDone = E.LINK_FIRST + i * E.LINK_STAGGER + E.LINK_SEC;
    const tick = E.BADGE_FIRST + i * E.BADGE_STAGGER;
    assert.ok(tick >= linkDone, `tick ${i} lands only after its link is drawn`);
    if (i > 0) assert.ok(Math.abs(tick - (E.BADGE_FIRST + (i - 1) * E.BADGE_STAGGER) - 0.12) < 1e-9);
  }
  const poster = at(9.1);
  assert.ok(poster.links.every((k) => k === 1) && poster.badges.every((a) => a >= 0), 'the poster frame shows the whole map');
});

test(`${ID}: every typeset glyph is in the repo subset of its face — one fillText, no generic fallback`, () => {
  const files = { NotoSansSC: 'NotoSansSC-var.woff2', MaShanZheng: 'MaShanZheng-400.woff2', Barlow: 'Barlow-400.woff2' };
  const cmaps = Object.fromEntries(Object.entries(files).map(([family, file]) => [
    family, fontInfo(readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap,
  ]));
  for (const [family, glyphs] of Object.entries(compMod.GLYPHS)) {
    for (const ch of glyphs) assert.ok(cmaps[family].has(ch.codePointAt(0)), `GLYPHS.${family} claims "${ch}" but fonts/${files[family]} lacks it`);
  }
  for (const f of Object.values(compMod.FACES)) if (f.family === 'Barlow') assert.ok([300, 400, 500].includes(f.weight));
  // Render every frame into a recording canvas and check what was really typeset.
  const log = [];
  const canvas = recordingCanvas(log);
  const h = compMod.create(makeTestCtx(), {});
  for (const f of allFrames) {
    h.apply(f, 0);
    h.object.renderCanvas(canvas, [1280, 720], E.evaluate(makeTestCtx(), {}, f, 0).styleState);
  }
  assert.ok(log.length > 1000);
  for (const { text, font } of log) {
    const fam = /"([^"]+)"/.exec(font)?.[1];
    assert.ok(cmaps[fam], `font "${font}" is not a repo face`);
    assert.ok(!/,/.test(font), 'a single family, no fallback list');
    for (const ch of text) assert.ok(cmaps[fam].has(ch.codePointAt(0)), `"${ch}" in "${text}" drawn in ${fam} but not in its subset`);
  }
  for (const w of compMod.SCREEN_WORDS) assert.doesNotThrow(() => compMod.typeRuns(w, { brush: w === '北冥' }));
  assert.throws(() => compMod.typeRuns('照片'), RangeError, 'a missing glyph must fail, not fall back');
  assert.throws(() => compMod.typeRuns('北海', { brush: true }), RangeError);
  const src = readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  assert.equal((src.match(/\.fillText\(/g) ?? []).length, 1, 'only setType() may call fillText');
  assert.ok(!/\.strokeText\(/.test(src));
  assert.ok(!/sans-serif|\bserif\b|monospace|system-ui|cursive/.test(src), 'no generic font fallbacks');
});

test(`${ID}: the filter develops sources to greyscale — the only colour left is the red sync line`, () => {
  const W = 64;
  const H = 36;
  const img = makeTestPatternRgba(W, H);
  const h = compMod.create(makeTestCtx(), {});
  h.apply(75, 0);
  const out = h.object.process(img, [W, H]);
  const st = E.evaluate(makeTestCtx(), {}, 75, 0).styleState;
  const sx = Math.round(st.syncSweep * (W - 1));
  let redPx = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const [r, g, b] = [out[i], out[i + 1], out[i + 2]];
      if (x === sx || x === sx + 1) {
        if (((y >> 2) & 1) === 0) {
          assert.deepEqual([r, g, b], [0xF0, 0x47, 0x2C]);
          redPx++;
        }
      } else {
        assert.ok(r === g && g === b, `pixel ${x},${y} kept colour`);
      }
    }
  }
  assert.ok(redPx > 0);
  // grain rotates per frame and scales with the param
  h.apply(76, 0);
  const next = h.object.process(img, [W, H]);
  assert.notDeepEqual(next.slice(0, 64), out.slice(0, 64));
  const quiet = compMod.create(makeTestCtx(), { sourceGrain: 0 });
  const lineCols = new Set();
  const frames = [75, 76].map((f) => {
    quiet.apply(f, 0);
    const s = Math.round(E.evaluate(makeTestCtx(), {}, f, 0).styleState.syncSweep * (W - 1));
    lineCols.add(s).add(s + 1);
    return quiet.object.process(img, [W, H]);
  });
  for (let i = 0; i < frames[0].length; i += 4) {
    if (lineCols.has((i / 4) % W)) continue;
    assert.equal(frames[0][i], frames[1][i], 'with zero grain, only the sync line moves');
  }
});
