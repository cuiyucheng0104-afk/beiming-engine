import assert from 'node:assert/strict';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { makeTestCtx, makeTestPatternRgba, pixelDiffStats, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { boilAmp: 2.6, paperTooth: 0.55, drawingsPerSecond: 8, paperTint: '#ece3cf' },
  frames: [0, 120, 270],
});

const W = 64, H = 36;
const fps = evalMod.NATIVE_FPS;

function runProcess(handle, frame, img) {
  handle.apply(frame, 0);
  return handle.object.process(img, [W, H]);
}

test('redrawn-each-frame: PARAMS_SPEC matches card.json', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test('redrawn-each-frame: frames inside one drawing are identical, the next drawing always differs', () => {
  const ctx = makeTestCtx(7301, 'rdf-cadence');
  // 12 drawings/s at 30 fps: frames 0,1,2 are drawing 0; frame 3 starts drawing 1
  const s = [0, 1, 2, 3].map((f) => evalMod.evaluate(ctx, {}, f, 0).styleState);
  assert.equal(s[0].drawing, 0);
  assert.equal(s[2].drawing, 0);
  assert.equal(s[3].drawing, 1);
  const { frame: _f0, tRaw: _t0, ...hold0 } = s[0];
  const { frame: _f2, tRaw: _t2, ...hold2 } = s[2];
  assert.deepEqual(hold2, hold0, 'every animated value must hold for the whole drawing');
  assert.equal(evalMod.evaluate(ctx, {}, fps * 10 - 1, 0).styleState.drawing, 119, '10 s holds 120 drawings');

  const img = makeTestPatternRgba(W, H);
  const h = compMod.create(ctx, {});
  const a = runProcess(h, 0, img);
  const b = runProcess(h, 2, img);
  const c = runProcess(h, 3, img);
  assert.deepEqual(b, a, 'process() must repeat the same drawing within its hold');
  assert.ok(pixelDiffStats(b, c).changedPixels > 0, 'the next drawing must boil');
  const still = compMod.create(ctx, { boilAmp: 0 });
  const quietA = runProcess(still, 2, img), quietB = runProcess(still, 3, img);
  assert.ok(pixelDiffStats(quietA, quietB).changedPixels < pixelDiffStats(b, c).changedPixels, 'boilAmp=0 must calm the boil');
});

test('redrawn-each-frame: painting order and a still camera until the page is finished', () => {
  const P = evalMod.PHASES;
  const order = [P.sketchFrom, P.inkFrom, P.washFrom, P.detailFrom, P.glazeFrom, P.hatchFrom, P.cameraFrom];
  for (let i = 1; i < order.length; i++) assert.ok(order[i] > order[i - 1], `phase ${i} must come after phase ${i - 1}`);
  const ctx = makeTestCtx(7302, 'rdf-order');
  const at = (sec) => evalMod.evaluate(ctx, {}, Math.round(sec * fps), 0).styleState;
  for (const sec of [0, 1, 2.5, 4.0, 4.6]) {
    assert.equal(at(sec).camU, 0, `camera must not move at ${sec}s while the picture is still being made`);
    assert.equal(at(sec).kunRise, 0, `nothing comes alive before the page is painted (${sec}s)`);
  }
  assert.ok(at(6).camU > 0 && at(9.9).camU > at(6).camU, 'camera travels after the page is finished');
  assert.equal(at(5).dusk, 0);
  assert.ok(at(9).dusk > 0.95, 'golden hour by the end');
  assert.ok(at(3.4).sketchAlpha === 1 && at(5).sketchAlpha < 0.5, 'construction pencil dims once the washes are down');
  assert.ok(at(9.5).titleChars.every((v) => v === 1) && at(7).titleChars.every((v) => v === 0));
});

test('redrawn-each-frame: paint stops short of the sheet edge and never reaches black', () => {
  const ctx = makeTestCtx(7303, 'rdf-edge');
  const h = compMod.create(ctx, {});
  const red = new Uint8ClampedArray(W * H * 4);
  const black = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < red.length; i += 4) {
    red[i] = 220; red[i + 1] = 30; red[i + 2] = 30; red[i + 3] = 255;
    black[i + 3] = 255;
  }
  const out = runProcess(h, 60, red);
  const px = (x, y) => [...out.slice((y * W + x) * 4, (y * W + x) * 4 + 3)];
  const corner = px(0, 0), centre = px(W >> 1, H >> 1);
  assert.ok(Math.abs(corner[0] - corner[1]) < 25 && corner[1] > 200, `corner must stay near-blank paper, got ${corner}`);
  assert.ok(centre[0] - centre[1] > 80, `centre must carry the red wash, got ${centre}`);
  const dark = runProcess(h, 60, black);
  let minC = 255;
  for (let i = 0; i < dark.length; i += 4) minC = Math.min(minC, dark[i], dark[i + 1], dark[i + 2]);
  assert.ok(minC >= 15, `transparent watercolour must not reach pure black (min=${minC})`);
});

test('redrawn-each-frame: every on-screen string is inside the bundled font subsets', () => {
  const subsets = {
    MaShanZheng: '北冥',
    NotoSansSC: '05:54 远洋聘书·回复截止06:00 识别中…未能识别 导航·吴淞口23km AI眼镜·品牌短片·概念样片 提醒距还有分钟已发送0123456789%',
    Barlow: '0123456789:·…%. kmAIKM',
  };
  const familyOf = (font) => /"([^"]+)"\s*$/.exec(font)?.[1];
  assert.equal(familyOf(compMod.FONTS.title), 'MaShanZheng');
  assert.equal(familyOf(compMod.FONTS.subtitle), 'NotoSansSC');
  assert.equal(familyOf(compMod.FONTS.sheetNo), 'Barlow');
  for (const f of Object.values(compMod.FONTS)) assert.doesNotMatch(f, /sans-serif|serif|system-ui/, 'no fallback to system fonts');
  const check = (text, fam) => {
    for (const ch of text) assert.ok(subsets[fam].includes(ch), `glyph ${JSON.stringify(ch)} missing from the ${fam} subset`);
  };
  check(compMod.TEXTS.title, 'MaShanZheng');
  check(compMod.TEXTS.subtitle, 'NotoSansSC');
  check('0123456789', 'Barlow');
});
