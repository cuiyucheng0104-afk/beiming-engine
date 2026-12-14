import assert from 'node:assert/strict';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';

const ID = 'two-d.craft-style-spiral-cutout-opener';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { holdFrames: 3, cutGapPx: 3, scissorPx: 2.5, spiralTurnsPerSec: 0.6, hotColor: '#c23a26' },
  invalidParams: { holdFrames: 6 },
  frames: [0, 96, 192],
});

const ctx = makeTestCtx(6203, 'spiral-cutout-opener');
const at = (f, params = {}) => evalMod.evaluate(ctx, params, f, 0).styleState;
const near = (a, b, eps = 0.5) => Math.abs(a - b) <= eps;

test(`${ID}: params in code and card agree`, () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  assert.equal(evalMod.CARD_ID, card.id);
});

test(`${ID}: puppets hold on twos while the camera moves on ones`, () => {
  const a = at(70);
  const b = at(71);
  const c = at(72);
  assert.deepEqual(b.fisher, a.fisher, 'the pilot holds his drawing across a pair of frames');
  assert.notDeepEqual(b.camera, a.camera, 'the camera keeps moving on every frame');
  assert.notDeepEqual(c.fisher, a.fisher, 'the next drawing arrives two frames later');
  assert.notEqual(at(71, { holdFrames: 1 }).fisher.x, a.fisher.x, 'on ones the puppet moves every frame');
});

test(`${ID}: stop-time freeze holds the whole picture, then the world resumes`, () => {
  const { from, to } = evalMod.STOP_TIME;
  const pick = (s) => ({ fisher: s.fisher, fish: s.fish, camera: s.camera, wave: s.waveScroll });
  const held = pick(at(from + 1));
  for (let f = from + 1; f <= to; f++) {
    const s = at(f);
    assert.equal(s.frozen, true, `frame ${f} is inside the freeze`);
    assert.deepEqual(pick(s), held, `frame ${f} must be the same picture`);
  }
  assert.equal(at(to + 1).frozen, false);
  assert.notDeepEqual(at(to + 1).camera, held.camera, 'the camera pushes on as soon as the freeze ends');
});

test(`${ID}: every cut changes the ground, and every ground is one of the four inks`, () => {
  const shots = evalMod.SHOTS;
  for (let i = 0; i < shots.length; i++) {
    assert.ok(evalMod.INK_ROLES.includes(shots[i].ground), `${shots[i].id} ground ${shots[i].ground}`);
    assert.equal(at(shots[i].from).ground, shots[i].ground);
    if (i > 0) assert.notEqual(shots[i].ground, shots[i - 1].ground, `cut into ${shots[i].id} must flip the ground`);
  }
  assert.equal(shots[0].from, 0);
  assert.equal(shots.at(-1).to, evalMod.TOTAL_FRAMES);
});

test(`${ID}: graphic match cuts keep the circle's centre and size across the cut`, () => {
  const pairs = [
    [at(119).ringScreen, at(120).circle, 'letter O into whirlpool'],
    [at(137).circle, at(138).circle, 'whirlpool into eye'],
    [at(149).circle, at(150).circle, 'eye into moon'],
  ];
  for (const [a, b, label] of pairs) {
    assert.ok(near(a.cx, b.cx) && near(a.cy, b.cy) && near(a.r, b.r), `${label}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
  }
});

test(`${ID}: strip splits run along the single diagonal`, () => {
  for (const cut of evalMod.STRIP_CUTS) {
    assert.equal(at(cut.at - 1).transition, null);
    const tr = at(cut.at + 1).transition;
    assert.ok(tr && tr.strips === cut.strips && tr.progress > 0 && tr.progress < 1, `strips at ${cut.at}`);
  }
  const d = [Math.cos(evalMod.DIAGONAL_RAD), -Math.sin(evalMod.DIAGONAL_RAD)];
  for (const p of at(185).pieces.filter((x) => x.visible && !x.landed)) {
    const cross = p.offset[0] * d[1] - p.offset[1] * d[0];
    assert.ok(Math.abs(cross) < 1e-6, `${p.id} flies along the diagonal`);
  }
});

test(`${ID}: title strokes land on consecutive sixteenths and the gold fish lands last`, () => {
  const S = evalMod.SIXTEENTH_FRAMES;
  const lands = evalMod.TITLE_PIECES.map((p) => p.land);
  lands.forEach((land, i) => {
    assert.equal(land % S, 0, `piece ${i} lands on the grid`);
    if (i > 0) assert.equal(land - lands[i - 1], S, 'consecutive sixteenths');
    assert.equal(at(land).pieces[i].landed, true);
    assert.equal(at(land - 1).pieces[i].landed, false);
  });
  const fishLand = evalMod.FISH_SLOT.land;
  assert.equal(fishLand % S, 0);
  assert.ok(fishLand > Math.max(...lands));
  assert.equal(at(fishLand).fish.landed, true);
  assert.ok(!at(fishLand - 1).fish.landed);
});

test(`${ID}: scissor edge is cut once: deterministic, bounded, and moves with the piece`, () => {
  const square = [[0, 0], [200, 0], [200, 120], [0, 120]];
  const amp = 1.5;
  const a = compMod.scissorEdge(square, { seed: 7, amp });
  assert.deepEqual(compMod.scissorEdge(square, { seed: 7, amp }), a);
  assert.ok(a.length >= (2 * (200 + 120)) / 9, 'resampled roughly every 9 px');
  const shifted = compMod.scissorEdge(square.map(([x, y]) => [x + 333, y - 51]), { seed: 7, amp });
  shifted.forEach(([x, y], i) => assert.ok(near(x - 333, a[i][0], 1e-9) && near(y + 51, a[i][1], 1e-9), 'edge rides with the piece'));
  for (const [x, y] of a) {
    const d = Math.min(Math.abs(y), Math.abs(y - 120), Math.abs(x), Math.abs(x - 200));
    assert.ok(d <= amp * 2.5 + 1e-9, `vertex strays ${d.toFixed(2)} px`);
  }
  assert.deepEqual(compMod.scissorEdge(square, { seed: 7, amp: 0 }), square);
});

test(`${ID}: on-screen type stays inside the repo font subset`, () => {
  const noto = new Set('05:54 远洋聘书·回复截止06:00 识别中…未能识别 导航·吴淞口23km AI眼镜·品牌短片·概念样片 提醒距还有分钟已发送0123456789%');
  for (const ch of evalMod.SCREEN_TEXT.badge) assert.ok(noto.has(ch), `glyph「${ch}」is not in the subset`);
  for (const ch of new Set(evalMod.CREDIT.text.replace(/ /g, ''))) assert.doesNotThrow(() => compMod.letterOutlines(ch), `credit letter ${ch} is cut in code`);
});

test(`${ID}: process() leaves only the four inks and their shadow tones, with fresh grain per drawing`, () => {
  const [W, H] = [96, 54];
  const img = makeTestPatternRgba(W, H);
  const h = compMod.create(ctx, {});
  h.apply(10, 0);
  const out = h.object.process(img, [W, H]);
  h.apply(11, 0);
  const sameDrawing = h.object.process(img, [W, H]);
  h.apply(12, 0);
  const nextDrawing = h.object.process(img, [W, H]);
  assert.deepEqual(sameDrawing, out, 'grain holds with the drawing');
  assert.notDeepEqual(nextDrawing, out, 'grain changes with the next drawing');
  const inks = Object.values(compMod.inkSet(evalMod.evaluate(ctx, {}, 0, 0).styleState.params).rgb);
  let onPalette = 0;
  for (let i = 0; i < out.length; i += 4) {
    if (inks.some((c) => Math.max(Math.abs(out[i] - c[0]), Math.abs(out[i + 1] - c[1]), Math.abs(out[i + 2] - c[2])) <= 32)) onPalette++;
  }
  assert.ok(onPalette / (W * H) > 0.98, `only ${(100 * onPalette / (W * H)).toFixed(1)}% of pixels sit on the palette`);
  assert.equal(inks.length, 7);
  assert.deepEqual(inks.slice(0, 4), ['inkColor', 'paperColor', 'hotColor', 'goldColor'].map((k) => parseHexColor(card.params[k].default)));
  h.dispose();
});
