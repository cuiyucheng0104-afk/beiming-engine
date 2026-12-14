import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { CAPTION_SHEET, CUT_SHEET, HOOK, SPLIT_SHEET, evaluate } = evalMod;
const ID = evalMod.CARD_ID;
const FPS = evalMod.NATIVE_FPS;
const frameAt = (sec) => Math.round(sec * FPS);
const stateAt = (frame, params = {}) => evaluate(makeTestCtx(), params, frame, 0).styleState;
const beatSec = 60 / 120;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { bpm: 132, keyColor: '#3FC8FF', alertColor: '#E0306A', grade: 0.4, grain: 0.08 },
  invalidParams: { grain: 0.5 },
  frames: [0, 96, 192],
});

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test(`${ID}: every cut lands on the beat grid (0.5 s at 120 bpm) and shots run 1.5-4.5 s`, () => {
  for (let i = 0; i < CUT_SHEET.length; i++) {
    const s = CUT_SHEET[i];
    assert.ok(Number.isInteger(s.from) && Number.isInteger(s.to), `${s.key}: cuts must be whole beats`);
    const lenSec = (s.to - s.from) * beatSec;
    assert.ok(lenSec >= 1.5 && lenSec <= 4.5, `${s.key}: ${lenSec}s`);
    if (i > 0) assert.equal(s.from, CUT_SHEET[i - 1].to, 'shots must butt with hard cuts');
    assert.ok(s.credit, `${s.key}: every footage shot carries a credit`);
  }
  assert.equal(CUT_SHEET.at(-1).to * beatSec, evalMod.DURATION_SEC);
});

test(`${ID}: captions are one line per language, at most one keyword, and stay up long enough`, () => {
  let prevTo = -Infinity;
  for (const c of CAPTION_SHEET) {
    const zh = c.chunks.map((k) => k.text).join('');
    assert.ok(zh.length <= 14, `caption too long for one line: ${zh}`);
    assert.ok(c.chunks.length >= 2 && c.chunks.length <= 3, `${zh}: 2-3 chunks`);
    assert.ok(c.chunks.filter((k) => k.key).length <= 1, `${zh}: at most one keyword block`);
    assert.ok(!/\n/.test(c.en) && c.en.length <= 56, `${c.en}: one short English line`);
    const onScreen = (Math.min(c.to, CUT_SHEET.at(-1).to) - c.from) * beatSec;
    assert.ok(onScreen >= 1.8, `${zh}: on screen only ${onScreen}s`);
    assert.ok(c.from >= prevTo, 'captions never overlap');
    prevTo = c.to;
  }
});

test(`${ID}: the number hook is on screen at frame 4 and rolls monotonically to its value`, () => {
  const s4 = stateAt(4);
  assert.ok(s4.hook && s4.hook.number.alpha > 0, 'the giant number must already show on frame 4');
  let prev = -1;
  for (let f = 0; f <= frameAt(1); f++) {
    const v = stateAt(f).hook?.number.value ?? 0;
    assert.ok(v >= prev, `counter went backwards at frame ${f}`);
    prev = v;
  }
  assert.equal(stateAt(frameAt(0.6)).hook.number.value, HOOK.value, 'counter must arrive by 0.6 s');
});

test(`${ID}: the freeze stops the picture, flashes, punches in and drains colour`, () => {
  const shot = CUT_SHEET.find((s) => s.freezeAt !== undefined);
  const fz = frameAt(shot.freezeAt * beatSec);
  const end = frameAt(shot.to * beatSec) - 1;
  const at = stateAt(fz);
  assert.ok(at.flash > 0.5, 'white flash on the freeze frame');
  const frozen = at.plate.time;
  for (let f = fz; f <= end; f += 3) assert.equal(stateAt(f).plate.time, frozen, `plate time must hold at frame ${f}`);
  assert.ok(stateAt(fz - 3).plate.time < frozen, 'the picture moves before the freeze');
  const late = stateAt(fz + 18);
  assert.ok(late.plate.sat <= 0.46, `saturation after freeze ${late.plate.sat}`);
  assert.ok(late.plate.zoom >= 1.12, `punch-in after freeze ${late.plate.zoom}`);
  assert.match(late.freeze.timecode, /^\d\d:\d\d:\d\d$/);
});

test(`${ID}: the two-column ledger adds up and the counters change colour only on arrival`, () => {
  const { tally, sides } = SPLIT_SHEET;
  assert.equal(Math.round((tally.count / tally.of) * 100), sides[1].value);
  assert.equal(Math.round(((tally.of - tally.count) / tally.of) * 100), sides[0].value);
  const shot = CUT_SHEET.find((s) => s.key === 'split');
  const mid = stateAt(frameAt((shot.from + 1.5) * beatSec)).split;
  assert.ok(mid.sides.every((s) => !s.arrived), 'still rolling mid-shot');
  const done = stateAt(frameAt((shot.to - 0.2) * beatSec)).split;
  assert.deepEqual(done.sides.map((s) => s.value), sides.map((s) => s.value));
  assert.ok(done.sides.every((s) => s.arrived));
  assert.ok(done.tally.alpha > 0, 'the tally chip lands after both counters settle');
});

// A recording 2D context: no pixels, but it logs every font + string handed to fillText/strokeText and
// every fillRect colour, so the test can check glyph coverage against the real font files.
function recordingContext(log) {
  const state = { font: '', fillStyle: '#000' };
  const gradient = () => ({ addColorStop() {} });
  const target = {
    canvas: {
      ownerDocument: {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => ({ createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} }),
        }),
      },
    },
    measureText: (s) => ({ width: [...s].length * (Number(/(\d+(?:\.\d+)?)px/.exec(state.font)?.[1]) || 10) * 0.6 }),
    createLinearGradient: gradient,
    createRadialGradient: gradient,
    fillText: (s) => log.text.push([state.font, s]),
    strokeText: (s) => log.text.push([state.font, s]),
    fillRect: () => log.rects.push(String(state.fillStyle)),
  };
  return new Proxy(target, {
    get(t, k) {
      if (k in t) return t[k];
      if (k in state) return state[k];
      return () => {};
    },
    set(_t, k, v) {
      state[k] = v;
      return true;
    },
  });
}

function renderLog(frames, params = {}) {
  const log = { text: [], rects: [] };
  const ctx2d = recordingContext(log);
  const handle = compMod.create(makeTestCtx(), params);
  for (const f of frames) {
    handle.apply(f, 0);
    handle.object.renderCanvas(ctx2d, [1280, 720], stateAt(f, params));
  }
  handle.dispose();
  return log;
}

test(`${ID}: every drawn glyph exists in the repo font subsets; Latin lines come from the stroke font`, () => {
  const files = {
    NotoSansSC: ['NotoSansSC-var.woff2'],
    MaShanZheng: ['MaShanZheng-400.woff2'],
    Barlow: ['Barlow-500.woff2'],
  };
  const cover = {};
  for (const [family, names] of Object.entries(files)) {
    cover[family] = new Set();
    for (const n of names) for (const cp of fontInfo(fs.readFileSync(new URL(`../../../../fonts/${n}`, import.meta.url))).cmap) cover[family].add(cp);
  }
  const frames = [];
  for (let f = 0; f < FPS * evalMod.DURATION_SEC; f += 9) frames.push(f);
  // drawing a Latin line with a missing stroke glyph throws, so a clean run proves stroke coverage too
  const log = renderLog(frames);
  const families = new Set();
  for (const [font, s] of log.text) {
    const m = /^(\d+) [\d.]+px "([^"]+)"$/.exec(font);
    assert.ok(m, `font string must name exactly one repo family with no fallback: ${font}`);
    const family = m[2];
    assert.ok(cover[family], `unknown family ${family}`);
    families.add(family);
    for (const ch of s) {
      if (ch === ' ') continue;
      assert.ok(cover[family].has(ch.codePointAt(0)), `"${ch}" in "${s}" is not in the ${family} subset under fonts/`);
    }
  }
  assert.deepEqual([...families].sort(), ['Barlow', 'MaShanZheng', 'NotoSansSC']);
  for (const c of CAPTION_SHEET) assert.ok(compMod.latinWidth(c.en, 15) > 0);
  assert.throws(() => compMod.latinWidth('naïve', 15), /stroke font has no glyph/);
});

test(`${ID}: the keyword block takes keyColor, and the grade warms neutrals and darkens the caption zone`, () => {
  const capFrame = frameAt((CAPTION_SHEET[0].from + 0.6) * beatSec);
  const log = renderLog([capFrame], { keyColor: '#3FC8FF' });
  assert.ok(log.rects.includes('#3FC8FF'), 'keyword block must be filled with keyColor');

  const W = 64;
  const H = 36;
  const grey = new Uint8ClampedArray(W * H * 4).fill(128);
  const h = compMod.create(makeTestCtx(), { grain: 0 });
  h.apply(10, 0);
  const out = h.object.process(grey, [W, H]);
  const px = (x, y) => (y * W + x) * 4;
  const mid = px(48, 14);
  assert.ok(out[mid] > out[mid + 2] + 3, `neutral grey must warm up (r=${out[mid]}, b=${out[mid + 2]})`);
  const low = px(48, 34);
  assert.ok(out[low] < out[mid] - 30, 'the bottom band under the captions must be darker');

  const pattern = makeTestPatternRgba(W, H);
  const chroma = (a) => {
    let sum = 0;
    for (let i = 0; i < a.length; i += 4) sum += Math.max(a[i], a[i + 1], a[i + 2]) - Math.min(a[i], a[i + 1], a[i + 2]);
    return sum;
  };
  const shot = CUT_SHEET.find((s) => s.freezeAt !== undefined);
  h.apply(frameAt(shot.freezeAt * beatSec) - 6, 0);
  const before = chroma(h.object.process(pattern, [W, H]));
  h.apply(frameAt(shot.freezeAt * beatSec) + 20, 0);
  const after = chroma(h.object.process(pattern, [W, H]));
  assert.ok(after < before * 0.6, `freeze must drain colour (${after} vs ${before})`);
  h.dispose();
});
