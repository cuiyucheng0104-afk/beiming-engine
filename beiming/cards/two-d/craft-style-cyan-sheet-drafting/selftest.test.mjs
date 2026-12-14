import assert from 'node:assert/strict';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { paperBlue: '#1B3F7A', lineGlow: 0.8, weightExponent: 0.75, obliqueDepth: 0.35, sealColor: '#A62E24' },
  invalidParams: { lineGlow: 3 },
  frames: [0, 96, 192],
});

const { BEAT, CUTS, DRAFTING_ORDER, NOTES, NOTE_WRITE_FRAMES, SCHEDULE, TOTAL_FRAMES, cameraAt, evaluate } = evalMod;
const ctx = makeTestCtx(5150, 'cyan-sheet-drafting');
const stateAt = (f, params = {}) => evaluate(ctx, params, f, 0).styleState;
const isBlueFamily = ([r, g, b]) => b >= g && g >= r;
const luma = (a, i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];

test('cyan-sheet-drafting: params mirror card.json; drafting layers land on beats in drafting order', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  let prev = -1;
  for (const layer of DRAFTING_ORDER) {
    const [start] = SCHEDULE[layer];
    assert.equal(start % BEAT, 0, `${layer} must start on a beat`);
    assert.ok(start > prev, `${layer} must come after the previous layer`);
    prev = start;
  }
});

test('cyan-sheet-drafting: camera moves continuously inside shots and cuts hard only on beats', () => {
  for (const c of CUTS) assert.equal(c % BEAT, 0, `cut at ${c} is not on a beat`);
  for (let f = 0; f < TOTAL_FRAMES; f++) {
    const a = cameraAt(f);
    const b = cameraAt(f + 1);
    const jump = Math.hypot(b.cx - a.cx, b.cy - a.cy);
    const dz = Math.abs(b.zoom - a.zoom);
    if (CUTS.includes(f + 1)) assert.ok(jump > 60 || dz > 0.05, `cut at ${f + 1} should be a visible hard cut`);
    else assert.ok(jump < 60 && dz < 0.03, `camera jumps between ${f} and ${f + 1} without a cut`);
  }
});

test('cyan-sheet-drafting: line width grows sub-linearly with zoom; dashes stay in sheet units', () => {
  const e = card.params.weightExponent.default;
  const w1 = compMod.screenLineWidth(compMod.WEIGHTS.contour, 1, e);
  const w2 = compMod.screenLineWidth(compMod.WEIGHTS.contour, 2, e);
  assert.ok(Math.abs(w2 / w1 - 2 ** e) < 1e-9);
  assert.ok(w2 / w1 > 1 && w2 / w1 < 2, 'a 2x push-in must thicken lines by less than 2x');
  assert.ok(compMod.WEIGHTS.contour > compMod.WEIGHTS.detail && compMod.WEIGHTS.detail > compMod.WEIGHTS.thin && compMod.WEIGHTS.thin > compMod.WEIGHTS.hair);
  for (const d of Object.values(compMod.DASHES)) assert.ok(d.length % 2 === 0 && d.every((v) => v > 0));
});

test('cyan-sheet-drafting: every solid erases what lies behind it before its own edges are stroked', () => {
  for (const f of [100, 130, 200]) {
    const { ops } = compMod.buildPlates(stateAt(f));
    for (const tag of ['rock', 'tower', 'plinth', 'gallery', 'dome', 'vent', 'boat']) {
      const firstPaper = ops.findIndex((o) => o.kind === 'paper' && o.tag === tag);
      const firstLine = ops.findIndex((o) => o.kind === 'line' && o.tag === tag);
      assert.ok(firstPaper >= 0 && firstLine >= 0, `${tag} missing at f${f}`);
      assert.ok(firstPaper < firstLine, `${tag}: paper fill must come before its outline at f${f}`);
    }
    const lastSolidPaper = ops.findLastIndex((o) => o.kind === 'paper' && o.tag === 'vent');
    const axisLine = ops.findLastIndex((o) => o.kind === 'line' && o.tag === 'datum');
    assert.ok(axisLine > lastSolidPaper, 'the axis centre line is drawn over the solids');
  }
});

test('cyan-sheet-drafting: oblique keeps the picture plane true and only then shows top faces', () => {
  assert.deepEqual(compMod.obliquePoint(640, 700, 0, 0.5), [640, 700]);
  const flat = compMod.octSolid(compMod.SOLIDS.tower, 0);
  const deep = compMod.octSolid(compMod.SOLIDS.tower, 0.5);
  assert.equal(flat.topSeen, false);
  assert.equal(deep.topSeen, true);
  assert.ok(deep.polys.length > flat.polys.length);
  assert.equal(stateAt(100).oblique, 0, 'shot B is a true elevation');
  assert.ok(Math.abs(stateAt(200).oblique - card.params.obliqueDepth.default) < 1e-9);
  assert.ok(Math.abs(stateAt(200, { obliqueDepth: 0.3 }).oblique - 0.3) < 1e-9);
});

test('cyan-sheet-drafting: all lettering exists in the stroke font or in the repo font subsets', () => {
  assert.throws(() => compMod.lettering('Z', 0, 0, 10), /no glyph/);
  for (let f = 0; f <= TOTAL_FRAMES; f += 1) {
    const { strokeTexts, cjkTexts } = compMod.buildPlates(stateAt(f));
    for (const t of strokeTexts) for (const ch of t) assert.ok(compMod.STROKE_FONT.has(ch), `missing stroke glyph ${ch}`);
    for (const [font, text] of cjkTexts) {
      for (const ch of text) assert.ok(ch === ' ' || compMod.FONT_SUBSETS[font].includes(ch), `${ch} not in ${font}`);
    }
  }
  for (const n of NOTES) for (const ch of n.text) assert.ok(ch === ' ' || compMod.FONT_SUBSETS.NotoSansSC.includes(ch));
});

test('cyan-sheet-drafting: note boxes sit in the upper half, clear of the subject, and write on in a third of a second', () => {
  const subjects = [[412, 330, 884, 1258], [1556, 1010, 1782, 1164]];
  for (const n of NOTES) {
    const bw = 92 + 40 + 40 * [...n.text].length;
    const [x0, y0] = [n.box[0] * 1280, n.box[1] * 720];
    assert.ok(y0 + 84 < 360, `note ${n.id} must stay in the upper half`);
    for (let f = n.from; f <= n.to; f++) {
      const c = cameraAt(f);
      for (const [sx0, sy0, sx1, sy1] of subjects) {
        const a = [640 + (sx0 - c.cx) * c.zoom, 360 + (sy0 - c.cy) * c.zoom, 640 + (sx1 - c.cx) * c.zoom, 360 + (sy1 - c.cy) * c.zoom];
        const overlap = a[0] < x0 + bw && a[2] > x0 && a[1] < y0 + 84 && a[3] > y0;
        assert.equal(overlap, false, `note ${n.id} covers the subject at f${f}`);
      }
    }
    const half = stateAt(n.from + NOTE_WRITE_FRAMES / 2).notes.find((x) => x.id === n.id);
    const done = stateAt(n.from + NOTE_WRITE_FRAMES).notes.find((x) => x.id === n.id);
    assert.ok(Math.abs(half.write - 0.5) < 1e-9 && done.write === 1);
    assert.ok(NOTE_WRITE_FRAMES / 24 > 0.3 && NOTE_WRITE_FRAMES / 24 < 0.4);
  }
});

test('cyan-sheet-drafting: the symbol becomes real light exactly once and leaves a pale imprint; counts end on their values', () => {
  let births = 0;
  let prev = 0;
  for (let f = 0; f <= TOTAL_FRAMES; f++) {
    const s = stateAt(f);
    if (prev === 0 && s.beam.on > 0) births++;
    assert.ok(s.beam.on >= prev, 'the light never switches back off');
    prev = s.beam.on;
  }
  assert.equal(births, 1);
  assert.ok(stateAt(SCHEDULE.beamBirth[0]).beam.on === 0 && stateAt(TOTAL_FRAMES).beam.on === 1);
  assert.ok(Math.abs(stateAt(TOTAL_FRAMES).symbolAlpha - 0.3) < 1e-9);
  const end = stateAt(TOTAL_FRAMES - 1).dims;
  assert.deepEqual(end, { height: 42, focal: 38.5, distance: 23 });
});

test('cyan-sheet-drafting: the sheet is blue-on-blue; the seal is the only other colour and lands once', () => {
  for (const hex of [card.params.paperBlue.default, '#1B3F7A']) {
    const r = compMod.makeSheetRaster(parseHexColor(hex), 0.06);
    for (let i = 0; i < r.data.length; i += 4) assert.ok(isBlueFamily([r.data[i], r.data[i + 1], r.data[i + 2]]), `${hex} texel ${i / 4}`);
  }
  assert.ok(isBlueFamily(compMod.LINE_RGB));
  for (let f = 0; f < SCHEDULE.seal[0]; f++) assert.equal(stateAt(f).seal.alpha, 0);
  assert.ok(stateAt(SCHEDULE.seal[0] + SCHEDULE.seal[1]).seal.landed);
});

function makeHost() {
  const log = { fonts: [], texts: [], colors: [], draws: [] };
  let next = 0;
  const doc = { createElement: () => makeCanvas(0, 0) };
  function recorder(id) {
    const rec = { id, font: '', texts: [] };
    const target = {
      __rec: rec,
      measureText: (t) => ({ width: 30 * [...t].length }),
      createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      createPattern: () => ({ setTransform() {} }),
      createLinearGradient: () => ({ addColorStop: (_o, c) => log.colors.push(c) }),
      createRadialGradient: () => ({ addColorStop: (_o, c) => log.colors.push(c) }),
      fillText: (t) => {
        rec.texts.push(t);
        log.texts.push([rec.font, t]);
      },
      drawImage: (img) => log.draws.push({ on: id, img }),
    };
    return new Proxy(target, {
      get: (t, k) => (k in t ? t[k] : () => {}),
      set: (t, k, v) => {
        if (k === 'font') {
          rec.font = v;
          log.fonts.push(v);
        }
        if (['fillStyle', 'strokeStyle', 'shadowColor'].includes(k) && typeof v === 'string') log.colors.push(v);
        t[k] = v;
        return true;
      },
    });
  }
  function makeCanvas(w, h) {
    const c = { width: w, height: h, ownerDocument: doc };
    const g = recorder(next++);
    g.canvas = c;
    c.getContext = () => g;
    c.__ctx = g;
    return c;
  }
  return { log, main: makeCanvas(1280, 720).__ctx };
}

const familyOf = (font) => /"([^"]+)"/.exec(font)?.[1];
function parseCss(c) {
  if (c.startsWith('#')) return parseHexColor(c);
  const m = /rgba?\(([^)]+)\)/.exec(c);
  return m ? m[1].split(',').slice(0, 3).map(Number) : null;
}

test('cyan-sheet-drafting: renderCanvas only asks the three repo fonts for glyphs they have, and only the seal is not blue', () => {
  const { log, main } = makeHost();
  const handle = compMod.create(ctx, {});
  const sealDraws = {};
  for (const f of [53, 182, 209, 230]) {
    handle.apply(f, 0);
    const before = log.draws.length;
    handle.object.renderCanvas(main, [1280, 720], stateAt(f));
    sealDraws[f] = log.draws.slice(before).filter((d) => d.img?.__ctx?.__rec.texts.includes('北')).length;
  }
  handle.dispose();
  for (const font of log.fonts) assert.ok(Object.hasOwn(compMod.FONT_SUBSETS, familyOf(font)), `unexpected font ${font}`);
  for (const [font, text] of log.texts) {
    const set = compMod.FONT_SUBSETS[familyOf(font)];
    for (const ch of text) assert.ok(ch === ' ' || set.includes(ch), `"${ch}" is not in ${font}`);
  }
  const seal = parseHexColor(card.params.sealColor.default).join(',');
  for (const c of log.colors) {
    const rgb = parseCss(c);
    assert.ok(rgb, `unparsed colour ${c}`);
    if (rgb.join(',') === seal) continue;
    assert.ok(isBlueFamily(rgb), `non-blue colour ${c}`);
  }
  assert.deepEqual(sealDraws, { 53: 0, 182: 0, 209: 0, 230: 1 });
});

test('cyan-sheet-drafting: process() turns edges into pale lines on the sheet and reveals them over time', () => {
  const [W, H] = [64, 36];
  const img = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = x < W / 2 ? 20 : 235;
      img.set([v, v, v, 255], (y * W + x) * 4);
    }
  }
  const run = (f) => {
    const h = compMod.create(ctx, {});
    h.apply(f, 0);
    const out = h.object.process(img, [W, H]);
    h.dispose();
    return out;
  };
  const late = run(200);
  for (let i = 0; i < late.length; i += 4) assert.ok(isBlueFamily([late[i], late[i + 1], late[i + 2]]));
  const row = 18 * W * 4;
  assert.ok(luma(late, row + 32 * 4) - luma(late, row + 52 * 4) > 40, 'the step edge must read as a pale line');
  const total = (a) => a.reduce((s, v, i) => (i % 4 === 3 ? s : s + v), 0);
  assert.ok(total(run(12)) < total(run(48)) && total(run(48)) < total(run(120)), 'the drawing must reveal progressively');
});
