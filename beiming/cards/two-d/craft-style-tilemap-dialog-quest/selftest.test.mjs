import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'two-d.craft-style-tilemap-dialog-quest';
const { CUE, LOW_BOX, NATIVE_W, NATIVE_H, TOTAL_FRAMES } = evalMod;
const { IX } = compMod;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { spriteRate: 6, typeRate: 16, fadeSteps: 6, windowTint: '#7A3A9A', keepColor: '#30B8E0' },
  invalidParams: { fadeSteps: 99 },
  frames: [30, 130, 220],
});

const at = (f, params = {}) => evalMod.evaluate(makeTestCtx(), params, f, 0).styleState;
const params = (over = {}) => at(0, over).params;
const rgbKey = (c) => `${c[0]},${c[1]},${c[2]}`;

test(`${ID}: sprites change drawing only on the spriteRate grid while the camera scrolls every walking frame`, () => {
  for (const rate of [6, 8, 12]) {
    let prev = at(0, { spriteRate: rate });
    let changes = 0;
    for (let f = 1; f < evalMod.WALK.frames; f++) {
      const cur = at(f, { spriteRate: rate });
      if (cur.step === prev.step) assert.equal(cur.harbor.fisher.drawing, prev.harbor.fisher.drawing, `rate ${rate}: frame ${f} holds`);
      else changes++;
      assert.ok(Number.isInteger(cur.harbor.camY), 'camera sits on whole pixels');
      assert.ok(cur.harbor.camY <= prev.harbor.camY, 'camera only scrolls north');
      assert.ok(cur.harbor.fisher.y < prev.harbor.fisher.y, 'walker moves every frame');
      prev = cur;
    }
    assert.ok(Math.abs(changes - (rate * (evalMod.WALK.frames - 1)) / evalMod.NATIVE_FPS) <= 1, `rate ${rate}: ${changes} drawing changes`);
  }
  const walkDrawings = new Set();
  for (let f = 0; f < evalMod.WALK.frames; f++) walkDrawings.add(at(f).harbor.fisher.drawing);
  assert.deepEqual([...walkDrawings].sort(), [0, 1, 2, 3]);
  assert.equal(at(evalMod.WALK.frames + 2).harbor.fisher.drawing, -1, 'standing after the walk');
  for (let f = CUE.cut + 1; f < TOTAL_FRAMES; f++) {
    const a = at(f - 1);
    const b = at(f);
    if (a.step === b.step) assert.equal(a.dawn.peng.wing, b.dawn.peng.wing, `wing drawing held at frame ${f}`);
  }
});

test(`${ID}: windows slide on whole pixels with ease-out and settle in seven frames`, () => {
  const dist = LOW_BOX.h + 4;
  const seq = [];
  for (let f = CUE.dialogIn; f <= CUE.dialogIn + evalMod.SLIDE_FRAMES + 2; f++) seq.push(evalMod.slideIn(f, CUE.dialogIn, dist));
  assert.equal(seq[0], dist);
  assert.equal(seq[evalMod.SLIDE_FRAMES], 0);
  for (let i = 1; i < seq.length; i++) {
    assert.ok(Number.isInteger(seq[i]) && seq[i] <= seq[i - 1], `slide ${seq}`);
  }
  assert.ok(seq[0] - seq[1] > seq[evalMod.SLIDE_FRAMES - 1] - seq[evalMod.SLIDE_FRAMES], 'fast first, slow last');
  assert.equal(at(CUE.dialogIn + evalMod.SLIDE_FRAMES).harbor.dialog.slide, 0);
});

test(`${ID}: typing shows one glyph per 1/typeRate s and the caret only blinks at 3 Hz once the line is done`, () => {
  for (const rate of [4, 10, 20]) {
    let prev = 0;
    let doneAt = -1;
    for (let f = CUE.dialogIn; f < CUE.dialogOut; f++) {
      const d = at(f, { typeRate: rate }).harbor.dialog;
      assert.ok(d.shown >= prev && d.shown - prev <= 1, `rate ${rate}: one glyph at a time`);
      assert.equal(d.shown, evalMod.typedCount(f, CUE.dialogType, rate, d.total));
      if (d.shown < d.total) assert.equal(d.caret, false, 'no caret before the line is done');
      if (d.shown === d.total && doneAt < 0) doneAt = f;
      prev = d.shown;
    }
    const want = CUE.dialogType + Math.ceil(((4 - 1) * evalMod.NATIVE_FPS) / rate);
    if (want < CUE.dialogOut) assert.ok(Math.abs(doneAt - want) <= 1, `rate ${rate}: done at ${doneAt}, want ${want}`);
  }
  const pattern = [];
  for (let f = 40; f < 48; f++) pattern.push(at(f).harbor.dialog.caret ? 1 : 0);
  assert.deepEqual(pattern.sort(), [0, 0, 0, 0, 1, 1, 1, 1], 'four frames on, four off');
});

test(`${ID}: fades are whole palette steps, every rendered pixel is a palette ink, and the protected red survives the white flash`, () => {
  for (const steps of [2, 4, 8]) {
    const whites = new Set();
    for (let f = 0; f < TOTAL_FRAMES; f++) {
      const { fade } = at(f, { fadeSteps: steps });
      assert.ok(Number.isInteger(fade.dark) && Number.isInteger(fade.white));
      assert.ok(fade.dark >= 0 && fade.dark <= steps && fade.white >= 0 && fade.white <= steps);
      if (f >= CUE.flashFrom && f < CUE.cut && fade.white > 0) whites.add(fade.white);
    }
    assert.ok(whites.has(steps) && whites.size === steps, `steps ${steps}: flash climbs ${[...whites]}`);
  }
  for (const p of compMod.PROTECTED) {
    for (let k = 0; k <= 4; k++) assert.equal(compMod.stepInk(p, k, 0, 4), p);
  }
  for (let i = 0; i < compMod.INK_COUNT; i++) {
    if (compMod.PROTECTED.includes(i)) continue;
    assert.equal(compMod.stepInk(i, 0, 4, 4), IX.WHITE, `ink ${i} reaches white at the top step`);
    assert.equal(compMod.stepInk(i, 4, 0, 4), IX.INK, `ink ${i} reaches ink at the bottom step`);
  }
  const P = params();
  const pal = new Set(compMod.paletteRgb(P).map(rgbKey));
  for (const f of [3, 40, 75, 92, 120, 166, 171, 176, 190, 230]) {
    const px = compMod.renderFrame(at(f), NATIVE_W, NATIVE_H);
    for (let i = 0; i < px.length; i += 4) assert.ok(pal.has(rgbKey([px[i], px[i + 1], px[i + 2]])), `frame ${f}: off-palette pixel`);
  }
  const peak = compMod.nativeInks(at(CUE.cut - 1));
  let white = 0;
  let keep = 0;
  for (const c of peak.d) {
    if (c === IX.WHITE) white++;
    if (compMod.PROTECTED.includes(c)) keep++;
  }
  assert.ok(white > peak.d.length * 0.95, `white flash covers the frame (${white})`);
  assert.ok(keep > 10, `protected scarf and float stay red in the flash (${keep} px)`);
});

test(`${ID}: the shake runs 3-2-1 px and stops`, () => {
  const amp = [];
  for (let f = CUE.shakeFrom - 1; f < CUE.shakeFrom + 9; f++) {
    const [dx, dy] = evalMod.shakeAt(f);
    amp.push(Math.max(Math.abs(dx), Math.abs(dy)));
  }
  assert.deepEqual(amp, [0, 3, 3, 2, 2, 1, 1, 0, 0, 0]);
});

test(`${ID}: the dawn front is an ordered-dither wave that only grows and crosses the frame`, () => {
  let prevR = -1;
  for (let f = CUE.cut; f <= CUE.floodTo; f++) {
    const r = evalMod.floodRadius(f);
    assert.ok(r >= prevR);
    for (const d of [0, 40, 120, 250, 330]) {
      assert.ok(evalMod.floodCoverage(d, r) >= evalMod.floodCoverage(d, prevR) - 1e-12, `coverage never shrinks (f ${f}, d ${d})`);
    }
    prevR = r;
  }
  const corners = [[0, -evalMod.TILT_MAX], [NATIVE_W - 1, -evalMod.TILT_MAX], [0, NATIVE_H - 1], [NATIVE_W - 1, NATIVE_H - 1]];
  const far = Math.max(...corners.map(([x, y]) => Math.hypot(x - evalMod.KUN_HOME.x, y - evalMod.KUN_HOME.y)));
  assert.equal(evalMod.floodCoverage(far, evalMod.floodRadius(CUE.floodTo)), 1, 'the whole frame is dawn when the front ends');
  const row0 = (f) => new Set(compMod.nativeInks(at(f)).d.subarray(0, NATIVE_W));
  const mid = row0(182);
  assert.ok(mid.has(IX.PLUM) && mid.has(IX.N0), 'one frame holds both skies across the front');
  assert.deepEqual([...row0(205)], [IX.PLUM], 'after the front the top row is all dawn');
});

test(`${ID}: the cursor bobs 1 px at 4 fps on 钓 and freezes the moment it moves to 观`, () => {
  const bobs = [];
  for (let f = CUE.cursorOn; f < CUE.cursorMove; f++) {
    const m = at(f).encounter.menu;
    assert.equal(m.item, 0);
    bobs.push(m.bob);
  }
  for (let i = 1; i < bobs.length; i++) {
    const f = CUE.cursorOn + i;
    if (f % 6 === 0) assert.notEqual(bobs[i], bobs[i - 1], 'flips every 6 frames');
    else assert.equal(bobs[i], bobs[i - 1]);
  }
  for (let f = CUE.cursorMove; f < CUE.cut; f++) {
    const m = at(f).encounter.menu;
    assert.equal(m.item, 1);
    assert.equal(m.bob, 0, `frame ${f}: hesitation holds the cursor still`);
  }
  assert.equal(at(CUE.cursorPick).encounter.menu.picked, true);
});

test(`${ID}: characters stand above the bottom window`, () => {
  for (let f = 0; f < CUE.swirlFrom; f++) {
    const H = at(f).harbor;
    if (H.dialog) assert.ok(H.fisher.screenY < LOW_BOX.y - 20, `frame ${f}: walker feet at ${H.fisher.screenY}`);
  }
  assert.ok(evalMod.BOAT.y + evalMod.BOAT.h < LOW_BOX.y);
  assert.ok(evalMod.KUN_WATERLINE < LOW_BOX.y);
});

test(`${ID}: every on-screen string comes from the card's own bitmaps and no font is ever called`, () => {
  const strings = [];
  for (const v of Object.values(evalMod.SCREEN_TEXT)) strings.push(...(Array.isArray(v) ? v : [v]));
  for (const s of strings) {
    for (const ch of s) {
      assert.ok(ch === ' ' || compMod.HANZI[ch] || compMod.LETTERS[ch], `glyph "${ch}" missing`);
    }
  }
  for (const [ch, rows] of Object.entries(compMod.HANZI)) {
    assert.equal(rows.length, 12, ch);
    assert.ok(rows.every((r) => r.length === 12 && /^[#.]+$/.test(r)), ch);
    assert.ok(rows.join('').split('#').length - 1 >= 16, `${ch} has enough strokes`);
  }
  for (const [ch, rows] of Object.entries(compMod.LETTERS)) {
    assert.equal(rows.length, 7, ch);
    assert.ok(rows.every((r) => r.length === 5 && /^[#.]+$/.test(r)), ch);
  }
  const src = fs.readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  assert.equal(/fillText|strokeText|\.font\s*=/.test(src), false, 'no font rendering in the comp');
});

test(`${ID}: process() is blocky on the native grid and only returns the current shot's inks`, () => {
  const W = NATIVE_W * 2;
  const H = NATIVE_H * 2;
  const img = makeTestPatternRgba(W, H);
  for (const f of [40, 130, 225]) {
    const h = compMod.create(makeTestCtx(), {});
    h.apply(f, 0);
    const out = h.object.process(img, [W, H]);
    const st = at(f);
    const rgb = compMod.paletteRgb(st.params);
    const allowed = new Set(compMod.shotInks(st.shot).map((k) => rgbKey(rgb[compMod.stepInk(k, st.fade.dark, st.fade.white, st.fade.steps)])));
    for (let y = 0; y < H; y += 2) {
      for (let x = 0; x < W; x += 2) {
        const i = (y * W + x) * 4;
        assert.ok(allowed.has(rgbKey([out[i], out[i + 1], out[i + 2]])), `frame ${f}: off-palette output`);
        for (const [ax, ay] of [[1, 0], [0, 1], [1, 1]]) {
          const j = ((y + ay) * W + x + ax) * 4;
          assert.equal(out[j], out[i]);
          assert.equal(out[j + 2], out[i + 2]);
        }
      }
    }
    h.dispose();
  }
});
