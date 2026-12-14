import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const E = evalMod;
const C = compMod;
const ID = E.CARD_ID;
const st = (f, params = {}) => E.evaluate(makeTestCtx(), params, f, 0).styleState;
const defaults = Object.fromEntries(Object.entries(E.PARAMS_SPEC).map(([k, p]) => [k, p.default]));

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { registerPx: 4.5, grainAmount: 1.8, figureStep: 2, blueColor: '#2b5a3c' },
  invalidParams: { figureStep: 2.5 },
  frames: [0, 96, 192],
});

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(E.PARAMS_SPEC, card.params);
});

test(`${ID}: every screen string sits inside the repo font subset of its face`, () => {
  const files = { NotoSansSC: 'NotoSansSC-var.woff2', MaShanZheng: 'MaShanZheng-400.woff2' };
  for (const [face, text] of E.scriptStrings()) {
    const fam = C.FACES[face]?.family;
    assert.ok(files[fam], `unknown face ${face}`);
    const cmap = fontInfo(readFileSync(new URL(`../../../../fonts/${files[fam]}`, import.meta.url))).cmap;
    for (const ch of text) assert.ok(cmap.has(ch.codePointAt(0)), `"${ch}" of "${text}" is missing from fonts/${files[fam]}`);
  }
});

test(`${ID}: sheet one prints key line, blue, green, red in turn, each in a third of a second, sliding into register`, () => {
  const blockAt = (f, name) => st(f).blocks.find((b) => b.sheet === 'A' && b.block === name);
  let prevEnd = -1;
  for (const name of E.BLOCK_ORDER) {
    const f0 = E.CUES.printA[name];
    assert.ok(f0 > prevEnd, `${name} must start after the previous block has landed`);
    assert.equal(blockAt(f0, name).p, 0);
    assert.equal(blockAt(f0 + E.REVEAL_FRAMES, name).p, 1);
    assert.ok(E.REVEAL_FRAMES / E.NATIVE_FPS <= 0.34, 'a block lands within about a third of a second');
    const start = blockAt(f0, name).off, end = blockAt(f0 + E.REVEAL_FRAMES, name).off;
    const reg = E.REG_DIR[name].map((v) => v * defaults.registerPx);
    assert.ok(Math.hypot(start[0] - reg[0], start[1] - reg[1]) > 5, `${name} lands from about six px away`);
    assert.deepEqual(end.map((v) => +v.toFixed(6)), reg.map((v) => +v.toFixed(6)), `${name} settles on its register offset`);
    prevEnd = f0 + E.REVEAL_FRAMES - 1;
  }
  const dirs = ['blue', 'green', 'red'].map((n) => Math.atan2(E.REG_DIR[n][1], E.REG_DIR[n][0]));
  assert.equal(new Set(dirs.map((a) => a.toFixed(2))).size, 3, 'each colour block is out of register in its own direction');
});

test(`${ID}: the seal stamps from 1.35x down to size in a fifth of a second`, () => {
  const f0 = E.CUES.sealA;
  assert.equal(st(f0 - 1).seals.A.alpha, 0);
  assert.equal(st(f0).seals.A.scale, E.STAMP_SCALE0);
  assert.ok(Math.abs(E.STAMP_SCALE0 - 1.35) < 1e-9);
  assert.equal(st(f0 + E.STAMP_FRAMES).seals.A.scale, 1);
  assert.ok(E.STAMP_FRAMES / E.NATIVE_FPS <= 0.21);
});

test(`${ID}: figures step on threes, fast water on twos, the camera on ones; the scroll slides right to left`, () => {
  const a = st(99), b = st(100), c = st(101), d = st(102);
  assert.deepEqual(b.boats, c.boats, 'frames 100 and 101 share one figure pose');
  assert.notDeepEqual(c.boats, d.boats, 'frame 102 steps to the next figure pose');
  assert.equal(st(146).waterFrame, st(147).waterFrame);
  assert.notEqual(st(147).waterFrame, st(148).waterFrame);
  assert.notDeepEqual(a.camera, b.camera, 'the slow push moves every frame');
  let prev = -Infinity;
  for (let f = E.CUES.slide[0]; f <= E.CUES.slide[1]; f++) {
    const cx = st(f).camera.cx;
    assert.ok(cx >= prev, `the scroll never slides back (frame ${f})`);
    prev = cx;
  }
  assert.equal(st(E.CUES.slide[1]).camera.cx, E.SHEET_LEFT.B + E.SHEET_W / 2);
  const slideSec = (E.CUES.slide[1] - E.CUES.slide[0]) / E.NATIVE_FPS;
  assert.ok(slideSec >= 0.6 && slideSec <= 1.0, `handscroll slide takes ${slideSec}s`);
});

test(`${ID}: subtitles hold at least 1.8 s and the poster frame is the finished dusk print`, () => {
  for (const s of E.SUBTITLES) assert.ok((s.out - s.in) / E.NATIVE_FPS >= 1.8, `"${s.text}" holds ${(s.out - s.in) / 24}s`);
  const poster = st(Math.round(9.1 * E.NATIVE_FPS));
  assert.equal(poster.impression, 'dusk');
  assert.equal(poster.camera.zoom, 1);
  for (const b of poster.blocks.filter((x) => x.sheet === 'B')) {
    if (b.set === 'dusk' || b.block === 'key') assert.equal(b.p, 1);
    else assert.equal(b.out, 1, 'the day colour blocks are gone');
  }
  assert.equal(poster.seals.B.scale, 1);
  assert.equal(poster.cartouches.B.numeral, 3);
});

test(`${ID}: the dusk impression reuses the one key block of sheet two; only colour blocks are swapped`, () => {
  const late = st(220).blocks.filter((b) => b.sheet === 'B');
  assert.deepEqual(late.filter((b) => b.block === 'key').map((b) => b.set), ['day']);
  assert.deepEqual(late.filter((b) => b.set === 'dusk').map((b) => b.block).sort(), ['blue', 'red']);
  const day = C.pigmentSet(defaults, 'day'), dusk = C.pigmentSet(defaults, 'dusk');
  assert.equal(day.key, dusk.key);
  assert.notEqual(day.skyBand, dusk.skyBand);
});

test(`${ID}: bokashi start edge wanders smoothly column by column (no vertical seams)`, () => {
  let lo = Infinity, hi = -Infinity;
  for (let x = 30; x < 1250; x++) {
    const a = C.bokashiEdge(x, 3, 22), b = C.bokashiEdge(x + 1, 3, 22);
    assert.ok(Math.abs(a - b) < 1.2, `seam between columns ${x} and ${x + 1}`);
    lo = Math.min(lo, a); hi = Math.max(hi, a);
  }
  assert.ok(hi - lo > 14, `the edge must wander, range ${(hi - lo).toFixed(1)} px`);
});

test(`${ID}: carved lines are thin at both ends and full in the middle; the reveal sweep only advances`, () => {
  assert.ok(C.carveProfile(0) < 0.25 && C.carveProfile(1) < 0.25 && C.carveProfile(0.5) === 1);
  let prev = -1;
  for (let i = 0; i <= 20; i++) {
    const a = C.revealAlpha(C.revealField(0.5, 0.5), i / 20);
    assert.ok(a >= prev, 'coverage never goes back');
    prev = a;
  }
  assert.equal(C.revealAlpha(C.revealField(0.9, 0.9), 0), 0);
  assert.equal(C.revealAlpha(C.revealField(0.9, 0.9), 1), 1);
});

test(`${ID}: near wave rows are bigger and carry heavier key lines than far rows`, () => {
  const near = { y: 600, d: 1, i: 9, L: 214, A: 17 }, far = { y: 270, d: 0, i: 0, L: 40, A: 2.2 };
  const amp = (r) => Math.max(...C.rowWaves(r, 0).map((w) => w.amp));
  assert.ok(amp(near) > amp(far) * 4);
});

test(`${ID}: the print filter keeps to the pigment set, never prints brighter than paper, and misregisters colour`, () => {
  const W = 192, H = 108;
  const img = makeTestPatternRgba(W, H);
  const h = C.create(makeTestCtx(), {});
  h.apply(100, 0);
  const out = h.object.process(img, [W, H]);
  const pig = C.pigmentSet(defaults, 'day');
  const set = ['paper', 'key', 'seaFar', 'seaMid', 'seaNear', 'seaDeep', 'grass', 'pine', 'ochre', 'wood', 'beniPale', 'beni', 'skin']
    .map((r) => parseHexColor(pig[r]));
  const paperL = rgbLuma(...parseHexColor(pig.paper));
  let near = 0, brighter = 0;
  for (let i = 0; i < out.length; i += 4) {
    let bd = Infinity;
    for (const c of set) bd = Math.min(bd, Math.hypot(out[i] - c[0], out[i + 1] - c[1], out[i + 2] - c[2]));
    if (bd < 34) near++;
    if (rgbLuma(out[i], out[i + 1], out[i + 2]) > paperL + 0.03) brighter++;
  }
  assert.ok(near / (W * H) > 0.9, `flat pigment share ${(near / (W * H)).toFixed(3)}`);
  assert.equal(brighter, 0, 'no white pigment: paper is the brightest colour');
  const shifted = C.create(makeTestCtx(), { registerPx: 6 });
  shifted.apply(100, 0);
  const out2 = shifted.object.process(img, [W, H]);
  let diff = 0;
  for (let i = 0; i < out.length; i += 4) if (out[i] !== out2[i] || out[i + 2] !== out2[i + 2]) diff++;
  assert.ok(diff > W * 2, 'a larger register offset moves colour edges');
  h.dispose();
  shifted.dispose();
});

test(`${ID}: source never names a fallback font stack`, () => {
  const src = readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  assert.ok(!/sans-serif|serif"|monospace/.test(src), 'one family per face, no fallback stack');
});
