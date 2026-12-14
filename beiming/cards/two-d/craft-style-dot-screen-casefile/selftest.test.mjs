import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = evalMod.CARD_ID;
const { NATIVE_FPS: FPS, WIPE, WIPES, HARD_CUTS, STAMP_AT, evaluate, scriptStrings, wipeDotRadius } = evalMod;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { screenPitchPx: 22, misregPx: 9, boilHz: 12, stampColor: '#B82A1E', paperColor: '#F6EEDC' },
  invalidParams: { dotReach: 1.4 },
  frames: [0, 96, 192],
});

// 仓库 fonts/ 三个子集实际带的字（从 woff2 的字符表读出）。
const SUBSET = {
  sans: new Set(' %0123456789:AIkm·…中乐书分别发口吴品回复奇导已念截提有未样概止洋淞片牌眼短聘能航识距还远送醒钟镜'),
  brush: new Set(' 冥北'),
  num: new Set(' %.0123456789:AIKMkm·…'),
};
const FAMILY_TO_KIND = Object.fromEntries(Object.entries(compMod.FAMILY).map(([k, v]) => [v, k]));
const st = (f, params = {}) => evaluate(makeTestCtx(), params, f, 0).styleState;
const frameOf = (t) => Math.round(t * FPS);

/** 只记录写字调用的假画布：其余绘图调用一律空转。 */
function recordingCtx(log) {
  const store = { font: '10px x' };
  const base = {
    canvas: { ownerDocument: { createElement: () => ({ width: 0, height: 0, getContext: () => recordingCtx(log) }) } },
    measureText(text) {
      const m = /(\d+)px/.exec(store.font);
      return { width: Array.from(String(text)).length * (m ? Number(m[1]) : 10) * 0.6 };
    },
    fillText(text) { log.push([store.font, String(text)]); },
    strokeText(text) { log.push([store.font, String(text)]); },
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  };
  return new Proxy(base, {
    get: (target, prop) => (prop in target ? target[prop] : prop in store ? store[prop] : () => {}),
    set: (target, prop, value) => { store[prop] = value; return true; },
  });
}

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test(`${ID}: every scripted glyph is inside its repo font subset`, () => {
  for (const [kind, text] of scriptStrings()) {
    for (const ch of text) assert.ok(SUBSET[kind].has(ch), `"${ch}" in "${text}" is not in the ${kind} subset; pick another word or draw it in code`);
  }
});

test(`${ID}: everything actually drawn over the film names one repo font and stays inside its subset`, () => {
  const log = [];
  const h = compMod.create(makeTestCtx(), {});
  for (let f = 0; f < DURATION_FRAMES(); f += 7) {
    h.apply(f, 0);
    h.object.renderCanvas(recordingCtx(log), [320, 180], st(f));
  }
  h.dispose();
  assert.ok(log.length > 200, `expected many text draws, got ${log.length}`);
  for (const [font, text] of log) {
    const fam = /"[^"]+"/.exec(font)?.[0];
    assert.ok(fam && !font.includes(','), `font "${font}" must name exactly one repo family with no fallback stack`);
    const kind = FAMILY_TO_KIND[fam];
    assert.ok(kind, `font family ${fam} is not a repo subset`);
    for (const ch of text) assert.ok(SUBSET[kind].has(ch), `"${ch}" drawn with ${fam} is outside the subset ("${text}")`);
  }
});

function DURATION_FRAMES() {
  return evalMod.DURATION_SEC * FPS;
}

test(`${ID}: dot wipe fully covers its grid on the cut frame, hard cut hides under a flash, scenes switch only there`, () => {
  const cover = (WIPE.cell * Math.SQRT2) / 2;
  for (const w of WIPES) {
    for (let y = 0; y <= evalMod.STAGE.h + WIPE.cell; y += WIPE.cell) {
      for (let x = 0; x <= evalMod.STAGE.w + WIPE.cell; x += WIPE.cell) {
        assert.ok(wipeDotRadius(x, y, 0) >= cover, `wipe at ${w.at}s leaves the cell at (${x}, ${y}) uncovered on the cut`);
        assert.equal(wipeDotRadius(x, y, -WIPE.half), 0);
        assert.equal(wipeDotRadius(x, y, WIPE.half), 0);
      }
    }
    assert.ok(st(frameOf(w.at)).wipe, `cut frame at ${w.at}s must be inside the wipe window`);
  }
  for (const at of HARD_CUTS) assert.ok(st(frameOf(at)).flash >= 0.8, `hard cut at ${at}s must land on a camera flash`);
  const cuts = [...WIPES.map((w) => w.at), ...HARD_CUTS];
  for (const at of cuts) assert.equal((at / evalMod.BEAT_SEC) % 1, 0, `cut ${at}s must sit on the beat grid`);
  let prev = st(0).shot.index;
  for (let f = 1; f < DURATION_FRAMES(); f++) {
    const cur = st(f).shot.index;
    if (cur !== prev) assert.ok(cuts.some((c) => frameOf(c) === f), `scene changed at frame ${f} without a wipe or flash`);
    prev = cur;
  }
});

test(`${ID}: stamp slams in 0.1s from 2.5x with shake and a flash capped at 0.5 on the same frame`, () => {
  const before = st(frameOf(STAMP_AT) - 4).page.stamp;
  assert.equal(before.visible, false, 'stamp must be invisible before its slam (no fade-in)');
  const mid = evalMod.stampPose(STAMP_AT - 0.05);
  assert.ok(mid.scale > 1.2 && mid.scale < 2.5);
  const hit = st(frameOf(STAMP_AT));
  assert.ok(hit.page.stamp.landed && Math.abs(hit.page.stamp.scale - 1) < 0.06);
  assert.ok(Math.hypot(hit.camera.shakeX, hit.camera.shakeY) > 1, 'camera must shake on the stamp frame');
  assert.ok(hit.flash > 0.3 && hit.flash <= 0.5, `stamp flash ${hit.flash} must be visible and capped at 0.5`);
  for (let f = 0; f < DURATION_FRAMES(); f++) assert.ok(st(f).flash <= 0.95, 'no near-white flash frames');
});

test(`${ID}: drawings boil on their own 10 Hz beat while the camera moves every frame; nothing fades in`, () => {
  const a = st(frameOf(7.2)), b = st(frameOf(7.2) + 1), c = st(frameOf(7.2) + 3);
  assert.equal(a.boilTick, b.boilTick, 'boil must hold between 30 fps frames inside one 0.1 s step');
  assert.notEqual(a.boilTick, c.boilTick, 'boil must change after 0.1 s');
  assert.notEqual(a.camera.zoom, b.camera.zoom, 'camera push-in moves every frame');
  assert.equal(st(frameOf(7.2), { boilHz: 6 }).boilTick, Math.floor(7.2 * 6));
  const g0 = evalMod.glyphPose(0), g1 = evalMod.glyphPose(0.01);
  assert.equal(g0.visible, false);
  assert.ok(g1.visible && g1.dy < 0, 'glyphs drop in from above with an overshoot, never fade');
  const titles = st(frameOf(0.3)).page.title;
  assert.ok(titles[0] > titles[1] && titles[1] >= titles[2], 'headline glyphs pop in order');
});

function flatGray(w, h, v) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < px.length; i += 4) { px[i] = v; px[i + 1] = v; px[i + 2] = v; px[i + 3] = 255; }
  return px;
}

test(`${ID}: filter tone comes from dot size — darker input prints bigger ink dots, mid-gray has no mid-tones`, () => {
  const W = 320, H = 180;
  const h = compMod.create(makeTestCtx(), {});
  h.apply(30, 0);
  const coverage = (v) => {
    const out = h.object.process(flatGray(W, H, v), [W, H]);
    let ink = 0, mid = 0;
    for (let i = 0; i < out.length; i += 4) {
      const l = (0.2126 * out[i] + 0.7152 * out[i + 1] + 0.0722 * out[i + 2]) / 255;
      if (l < 0.3) ink++;
      else if (l < 0.55) mid++;
    }
    return { ink: ink / (W * H), mid: mid / (W * H) };
  };
  const dark = coverage(60), gray = coverage(128), light = coverage(205);
  h.dispose();
  assert.ok(dark.ink > gray.ink && gray.ink > light.ink, `ink coverage must grow with darkness (${dark.ink}, ${gray.ink}, ${light.ink})`);
  assert.ok(gray.ink > 0.15 && gray.ink < 0.85, `mid-gray must print as a real dot screen (${gray.ink})`);
  assert.ok(gray.mid < 0.08, `mid-gray must split into paper and ink, not a flat gray (${gray.mid} mid-tone pixels)`);
});

test(`${ID}: saturated input prints in spot inks on a second screen, white input stays paper`, () => {
  const W = 160, H = 90;
  const h = compMod.create(makeTestCtx(), {});
  h.apply(10, 0);
  const blue = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < blue.length; i += 4) { blue[i] = 40; blue[i + 1] = 110; blue[i + 2] = 230; blue[i + 3] = 255; }
  const out = h.object.process(blue, [W, H]);
  let bluish = 0;
  for (let i = 0; i < out.length; i += 4) if (out[i + 2] > out[i] + 40) bluish++;
  assert.ok(bluish / (W * H) > 0.2, 'a saturated blue field must print cobalt dots');
  const white = h.object.process(flatGray(W, H, 255), [W, H]);
  let dark = 0;
  for (let i = 0; i < white.length; i += 4) if (white[i] < 120) dark++;
  assert.ok(dark / (W * H) < 0.03, 'white input must stay paper (only stray specks)');
  h.dispose();
});
