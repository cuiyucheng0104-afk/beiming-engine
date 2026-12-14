import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'two-d.craft-style-retro-acetate-airbrush';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { celFps: 8, scanlineDepth: 0.42, chromaBleedPx: 11, bloomGain: 0.4, accentColor: '#E8503A' },
  invalidParams: { celFps: 30 },
  frames: [30, 100, 200],
});

const ctx = makeTestCtx(2714, 'retro-acetate');
const at = (f, params = {}) => evalMod.evaluate(ctx, params, f, 0).styleState;

test(`${ID}: drawings hold on twos while camera and light move on ones`, () => {
  for (let f = 12; f < 76; f += 2) {
    const a = at(f);
    const b = at(f + 1);
    assert.equal(a.celTick, b.celTick, `frame ${f} and ${f + 1} must share one drawing`);
    assert.equal(a.bob, b.bob, 'held drawing: the boat must not move inside a pair');
    assert.notEqual(a.camX, b.camX, 'the camera slides on ones');
  }
  assert.notEqual(at(20).celTick, at(22).celTick);
  // a slower cadence holds each drawing longer
  assert.equal(at(24, { celFps: 8 }).celTick, at(26, { celFps: 8 }).celTick);
});

test(`${ID}: blink and eye opening change only on 8 fps beats, eyes open in three drawings`, () => {
  const seen = [];
  for (let f = evalMod.REELS[1].from; f < evalMod.REELS[1].to; f++) {
    const s = at(f);
    if (Math.floor(f / 3) === Math.floor((f - 1) / 3)) assert.equal(s.eyeStage, at(f - 1).eyeStage, `frame ${f} changed eyes off the beat`);
    if (seen[seen.length - 1] !== s.eyeStage) seen.push(s.eyeStage);
  }
  assert.deepEqual(seen, [0, -1, 0, 1, 2], 'open, one closed blink drawing, then open → wider → widest');
  const closed = [];
  for (let f = 79; f < 125; f++) if (at(f).eyeStage === -1) closed.push(f);
  assert.equal(closed.length, 3, 'the blink holds one 8 fps drawing (three frames)');
});

test(`${ID}: impact grammar is two white frames, two monochrome frames, then a held painted still`, () => {
  const count = (kind) => Array.from({ length: evalMod.TOTAL_FRAMES }, (_, f) => at(f).impact).filter((k) => k === kind).length;
  assert.equal(count('flash'), 2);
  assert.equal(count('invert'), 2);
  assert.equal(at(evalMod.MARKS.invert - 1).impact, 'flash');
  assert.equal(at(evalMod.MARKS.still).harmony, true);
  assert.equal(at(evalMod.MARKS.still).rise, at(evalMod.REELS[2].to - 1).rise, 'the kun drawing is held through the still');
  assert.notEqual(at(evalMod.MARKS.still).camY, at(evalMod.REELS[2].to - 1).camY, 'only the camera tilts over the still');
});

test(`${ID}: one composition, two colour models: night harbour opens, dawn harbour closes`, () => {
  assert.equal(at(0).look, 'night');
  assert.equal(at(evalMod.TOTAL_FRAMES - 1).look, 'dawn');
  assert.notEqual(at(30).osd, at(220).osd, 'the tape clock jumps across the cut');
  assert.ok(at(evalMod.MARKS.rollFrom).tapeRoll > 0 && at(evalMod.MARKS.rollTo).tapeRoll === 0, 'tracking roll marks the cut to dawn');
});

test(`${ID}: every on-screen glyph exists in the repo font subsets (no system fallback)`, () => {
  const noto = new Set('05:54 远洋聘书·回复截止06:00 识别中…未能识别 导航·吴淞口23km AI眼镜·品牌短片·概念样片 提醒距还有分钟已发送0123456789%');
  const barlow = new Set('0123456789:·…%. kmAIKM');
  const brush = new Set('北冥');
  const check = (text, set, label) => {
    for (const ch of text) assert.ok(set.has(ch), `${label}: glyph「${ch}」is not in the font subset`);
  };
  check(evalMod.SCREEN_TEXT.waitLine, noto, 'subtitle');
  check(evalMod.SCREEN_TEXT.title, brush, 'title');
  check(evalMod.SCREEN_TEXT.clockNight, barlow, 'clock');
  check(evalMod.SCREEN_TEXT.clockDawn, barlow, 'clock');
  for (let f = 0; f < evalMod.TOTAL_FRAMES; f++) {
    const s = at(f);
    check(s.subtitle, noto, `frame ${f} subtitle`);
    check(s.osd, barlow, `frame ${f} clock`);
    check(s.title, brush, `frame ${f} title`);
  }
});

function flat(w, h, rgb) {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = rgb[0];
    buf[i + 1] = rgb[1];
    buf[i + 2] = rgb[2];
    buf[i + 3] = 255;
  }
  return buf;
}
function runPass(img, w, h, frame, params = {}) {
  const hd = compMod.create(ctx, params);
  hd.apply(frame, 0);
  const out = hd.object.process(img, [w, h]);
  hd.dispose();
  return out;
}
const luma = (o, i) => 0.299 * o[i] + 0.587 * o[i + 1] + 0.114 * o[i + 2];

test(`${ID}: scanline gaps close up on bright picture content`, () => {
  const w = 60;
  const h = 36;
  const ratio = (level) => {
    const out = runPass(flat(w, h, [level, level, level]), w, h, 100, { chromaBleedPx: 0 });
    let gapSum = 0;
    let lineSum = 0;
    for (let y = 12; y < 24; y++) {
      for (let x = 20; x < 40; x++) {
        const v = luma(out, (y * w + x) * 4);
        if (y % 3 === 2) gapSum += v;
        else if (y % 3 === 0) lineSum += v;
      }
    }
    return gapSum / lineSum;
  };
  const dark = ratio(60);
  const bright = ratio(225);
  assert.ok(dark < 0.85, `dark rows need a visible gap (ratio ${dark.toFixed(3)})`);
  assert.ok(bright > dark + 0.05, `bright rows must close the gap (dark ${dark.toFixed(3)}, bright ${bright.toFixed(3)})`);
});

test(`${ID}: chroma smears sideways while luma stays sharp`, () => {
  const w = 48;
  const h = 12;
  const img = flat(w, h, [128, 128, 128]);
  for (let y = 0; y < h; y++) {
    const i = (y * w + 24) * 4;
    img[i] = 255; // equal-luma red line
    img[i + 1] = 70;
    img[i + 2] = 70;
  }
  const bleed = runPass(img, w, h, 100);
  const sharp = runPass(img, w, h, 100, { chromaBleedPx: 0 });
  let redGain = 0;
  let lumaDiff = 0;
  for (let y = 3; y < 9; y++) {
    const i = (y * w + 27) * 4;
    redGain += (bleed[i] - bleed[i + 1]) - (sharp[i] - sharp[i + 1]);
    lumaDiff += Math.abs(luma(bleed, i) - luma(sharp, i));
  }
  assert.ok(redGain / 6 > 6, `red should spread 3 px sideways (gain ${(redGain / 6).toFixed(2)})`);
  assert.ok(lumaDiff / 6 < 4, `luma next to the line must stay put (diff ${(lumaDiff / 6).toFixed(2)})`);
});

test(`${ID}: the tube powers on from black (dot, line, picture)`, () => {
  const w = 64;
  const h = 36;
  const img = flat(w, h, [140, 140, 140]);
  const mean = (o) => {
    let s = 0;
    for (let i = 0; i < o.length; i += 4) s += luma(o, i);
    return s / (o.length / 4);
  };
  assert.ok(mean(runPass(img, w, h, 0)) < 12, 'frame 0 is a dark tube with a dot');
  assert.ok(mean(runPass(img, w, h, 4)) < 30, 'frame 4 is a single bright line');
  assert.ok(mean(runPass(img, w, h, 60)) > 100, 'after warm-up the picture is up');
});
