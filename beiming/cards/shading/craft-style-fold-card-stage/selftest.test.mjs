import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { mat4 } from '../../_style-lib/math3d.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'shading.craft-style-fold-card-stage';
const FPS = evalMod.NATIVE_FPS;
const LAST = FPS * evalMod.DURATION_SEC - 1;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { popOvershoot: 2.4, riseStagger: 0.07, borderWidth: 0.6, aperture: 2.0, lampWarmth: 0.3, inkColor: '#2A2030', borderColor: '#F4EEDC' },
  invalidParams: { borderWidth: 3 },
  frames: [30, 300, 560],
});

const at = (f, params = {}) => evalMod.evaluate(makeTestCtx(), params, f, 0).styleState;
const atT = (sec, params = {}) => at(Math.round(sec * FPS), params);

test(`${ID}: the board swings from closed over the page to an upright backdrop`, () => {
  assert.equal(atT(0).board, 0, 'the book starts closed');
  const open = atT(2);
  assert.ok(Math.abs(open.board - 90) < 1e-6, `board settles upright (got ${open.board})`);
  let peak = 0;
  for (let f = 0; f <= FPS * 2; f++) peak = Math.max(peak, at(f).board);
  assert.ok(peak > 90 && peak < 100, `the board swings a little past upright before settling (peak ${peak.toFixed(2)})`);
});

test(`${ID}: pieces rise back to front, overshoot past upright, then stand at exactly 90 degrees`, () => {
  const order = [...evalMod.STAGE].sort((a, b) => a.z - b.z);
  for (let f = 0; f <= LAST; f += 2) {
    const s = at(f);
    // At any instant a piece nearer the backdrop has risen at least as far as every piece in front of it has started.
    for (let i = 1; i < order.length; i++) {
      const back = s.rise[order[i - 1].id];
      const front = s.rise[order[i].id];
      if (front > 0) assert.ok(back > 0, `frame ${f}: ${order[i].id} rose before ${order[i - 1].id}`);
    }
  }
  for (const piece of evalMod.STAGE) {
    let peak = 0;
    for (let f = 0; f <= FPS * 4; f++) peak = Math.max(peak, at(f).rise[piece.id]);
    assert.ok(peak > 95, `${piece.id} springs past upright (peak ${peak.toFixed(1)})`);
    assert.ok(Math.abs(atT(4).rise[piece.id] - 90) < 1e-9, `${piece.id} stands upright by 4 s`);
  }
  assert.equal(atT(1).rise.ridge, 0, 'nothing pops before the board is open');
  // A softer spring overshoots less.
  const soft = Math.max(...Array.from({ length: 120 }, (_, k) => atT(1.4 + k / 60, { popOvershoot: 1.0 }).rise.ridge));
  const hard = Math.max(...Array.from({ length: 120 }, (_, k) => atT(1.4 + k / 60, { popOvershoot: 2.6 }).rise.ridge));
  assert.ok(hard > soft + 3, `overshoot follows popOvershoot (${soft.toFixed(1)} vs ${hard.toFixed(1)})`);
});

test(`${ID}: every piece folds flat inside the page, forward when it fits, back otherwise`, () => {
  for (const piece of evalMod.STAGE) {
    const lyingFrom = piece.fold === 'forward' ? piece.z : piece.z - piece.h;
    const lyingTo = piece.fold === 'forward' ? piece.z + piece.h : piece.z;
    assert.ok(lyingFrom >= 0 && lyingTo <= evalMod.BOOK.depth, `${piece.id} lies within the page when folded`);
    assert.equal(piece.fold, evalMod.foldSide(piece.z, piece.h));
  }
  assert.equal(evalMod.foldSide(5, 10), 'forward');
  assert.equal(evalMod.foldSide(25, 10), 'back');
});

test(`${ID}: neighbouring wave strips slide in opposite directions like a pull-tab`, () => {
  for (const sec of [4, 5.5, 8.2, 9.5]) {
    const w = atT(sec).waves;
    for (let k = 1; k < w.length; k++) {
      if (Math.abs(w[k]) > 1e-3) assert.ok(Math.sign(w[k]) === -Math.sign(w[k - 1]), `t=${sec}: strips ${k - 1}/${k} move apart`);
    }
  }
  assert.ok(atT(1).waves.every((v) => v === 0), 'strips hold still until they stand');
});

test(`${ID}: dusk, the lighthouse beam and the window lights only grow, in that order, and the sign settles`, () => {
  let prev = at(0);
  for (let f = 1; f <= LAST; f++) {
    const s = at(f);
    assert.ok(s.dusk >= prev.dusk - 1e-12 && s.beam.on >= prev.beam.on - 1e-12 && s.windows >= prev.windows - 1e-12, `frame ${f}: lights never dim`);
    assert.ok(s.sunDrop >= prev.sunDrop - 1e-12, `frame ${f}: the sun only sinks`);
    prev = s;
  }
  const firstAbove = (key, thr) => {
    for (let f = 0; f <= LAST; f++) {
      const s = at(f);
      const v = key === 'beam' ? s.beam.on : s[key];
      if (v > thr) return f;
    }
    return Infinity;
  };
  assert.ok(firstAbove('dusk', 0.05) < firstAbove('beam', 0.05), 'dusk starts before the beam');
  assert.ok(firstAbove('beam', 0.05) < firstAbove('windows', 0.05), 'the beam lights before the windows');
  const early = Math.abs(atT(8.4).sign.swing);
  const late = Math.abs(atT(9.9).sign.swing);
  assert.ok(atT(7.0).sign.drop > 30, 'the sign hangs out of frame before it drops');
  assert.ok(Math.abs(atT(9.5).sign.drop) < 0.2, 'the sign ends near its rest height');
  let maxLate = 0;
  for (let f = Math.round(9.2 * FPS); f <= LAST; f++) maxLate = Math.max(maxLate, Math.abs(at(f).sign.swing));
  let maxEarly = 0;
  for (let f = Math.round(7.9 * FPS); f <= Math.round(8.6 * FPS); f++) maxEarly = Math.max(maxEarly, Math.abs(at(f).sign.swing));
  assert.ok(maxLate < maxEarly * 0.5, `the swing decays (${maxEarly.toFixed(3)} -> ${maxLate.toFixed(3)}; ${early.toFixed(3)}, ${late.toFixed(3)})`);
});

test(`${ID}: the distance-field border is a uniform ring and the cardboard edge only shows below`, () => {
  const W = 60;
  const H = 60;
  const art = new Uint8ClampedArray(W * H * 4);
  for (let y = 20; y < 40; y++) {
    for (let x = 20; x < 40; x++) {
      const i = (y * W + x) * 4;
      art[i] = 200; art[i + 1] = 40; art[i + 2] = 40; art[i + 3] = 255;
    }
  }
  const border = 6;
  const { front, alpha } = compMod.finishCutout(art, W, H, { border, drop: 3, thick: 1, grain: 0 });
  const opaque = (x, y) => alpha[y * W + x] >= 120; // half-covered anti-aliased rim pixels count
  const isBorder = (x, y) => opaque(x, y) && front[(y * W + x) * 4 + 1] > 180; // paper, not art (green 40) nor the bare cardboard rim (155)
  // Ring width measured on the left, right and top: exactly `border` px of off-white paper.
  let left = 0;
  for (let x = 19; x >= 0 && isBorder(x, 30); x--) left++;
  let right = 0;
  for (let x = 40; x < W && isBorder(x, 30); x++) right++;
  let top = 0;
  for (let y = 19; y >= 0 && isBorder(30, y); y--) top++;
  assert.deepEqual([left, right, top], [border, border, border]);
  // Below the art the paper is followed by a darker cardboard edge; above it, nothing.
  let below = 0;
  for (let y = 40; y < H && opaque(30, y); y++) below++;
  assert.ok(below >= border + 3, `edge shows below the border (${below} px)`);
  assert.ok(!opaque(30, 20 - border - 1), 'no edge above the border');
  const edgePx = (30 + (40 + border + 1) * W) * 4;
  assert.ok(front[edgePx + 1] < 200, 'the lowest rim is the grey cardboard, not the white border');
  // Exact distances on a single point.
  const one = new Uint8Array(25);
  one[12] = 1;
  const d = compMod.distanceToShape(one, 5, 5);
  assert.ok(Math.abs(d[0] - Math.SQRT2 * 2) < 1e-6 && d[12] === 0 && d[14] === 2);
});

test(`${ID}: strip projection needs one strip for an upright card facing the lens and many for a flat page`, () => {
  const eye = [0, 9, 64];
  const vp = mat4.mul(mat4.perspective(32, 16 / 9, 0.5, 900), mat4.lookAt(eye, [0, 9, 0], [0, 1, 0]));
  const geom = { cw: 10, ch: 5, ox: 0, oy: 0 };
  const upright = compMod.placeCard(geom, [0, 0, 10], [1, 0, 0], [0, 1, 0], [5, 0]);
  assert.equal(compMod.stripPlan(upright, vp, 1280, 720, 200, 100).length, 1);
  assert.equal(compMod.facesEye(upright, eye), true);
  const flat = compMod.placeCard({ cw: 44, ch: 30, ox: 0, oy: 0 }, [-22, 0, 30], [1, 0, 0], [0, 0, -1]);
  assert.ok(compMod.stripPlan(flat, vp, 1280, 720, 440, 300).length >= 12, 'a page seen at a grazing angle is split finely');
  const faceDown = compMod.placeCard(geom, [0, 0, 10], [1, 0, 0], [0, 0, 1], [5, 0]);
  assert.equal(compMod.facesEye(faceDown, eye), false, 'a piece folded forward shows its back to the lens');
  // Clipping to the page keeps only the part above y = 0.
  const sunk = compMod.placeCard(geom, [0, -2.5, 10], [1, 0, 0], [0, 1, 0], [5, 0]);
  const [strip] = compMod.stripPlan(sunk, vp, 1280, 720, 200, 100, [0, 30]);
  assert.ok(strip.sy === 0 && strip.sh <= 51 && strip.sh >= 50, `only the upper half is drawn (rows ${strip.sy}+${strip.sh})`);
});

test(`${ID}: on-screen text only uses glyphs present in the repo font subsets`, () => {
  const cps = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const mashan = cps('MaShanZheng-400.woff2');
  const barlow = cps('Barlow-500.woff2');
  for (const ch of compMod.SCREEN_TEXT.title) assert.ok(mashan.has(ch.codePointAt(0)), `title glyph ${ch} missing`);
  for (const ch of compMod.SCREEN_TEXT.sailNo) assert.ok(barlow.has(ch.codePointAt(0)), `sail number glyph ${ch} missing`);
  const src = fs.readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  assert.equal(/fillText\(\s*['"`]/.test(src), false, 'no literal strings drawn outside SCREEN_TEXT');
});

test(`${ID}: the process() grade warms with lampWarmth and cools shadows only as dusk falls`, () => {
  const W = 32;
  const H = 18;
  const grey = new Uint8ClampedArray(W * H * 4).fill(60);
  const run = (sec, params = {}) => {
    const h = compMod.create(makeTestCtx(), params);
    h.apply(Math.round(sec * FPS), 0);
    return h.object.process(grey, [W, H]);
  };
  const c = ((H / 2) * W + W / 2) * 4;
  const day = run(1);
  const night = run(9.5);
  assert.ok(day[c] > day[c + 2], 'the lamp grade is warm (red above blue)');
  assert.ok(night[c + 2] > day[c + 2] && night[c] < day[c], 'dusk pushes dark tones toward blue');
  const cold = run(1, { lampWarmth: 0 });
  assert.ok(Math.abs(cold[c] - cold[c + 2]) <= 1, 'no warmth leaves greys neutral at the centre');
  assert.ok(day[0] < day[c], 'corners are vignetted');
});
