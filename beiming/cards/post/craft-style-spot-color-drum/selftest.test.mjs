import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const E = evalMod;
const C = compMod;
const ID = E.CARD_ID;
const FPS = E.NATIVE_FPS;
const st = (f, params = {}) => E.evaluate(makeTestCtx(), params, f, 0).styleState;
const at = (t, params = {}) => st(Math.round(t * FPS), params);
const luma = (r, g, b) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { screenPitchPx: 9, kickPx: 18, peachInk: '#F0602E', paperTone: '#EFE6D2', grainAmount: 1.6 },
  invalidParams: { boilShare: 1.5 },
  frames: [0, 120, 200],
});

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(E.PARAMS_SPEC, card.params);
});

// ---------- 字 ----------

const FONT_FILES = { MaShanZheng: 'MaShanZheng-400.woff2', NotoSansSC: 'NotoSansSC-var.woff2', Barlow: 'Barlow-500.woff2' };
const CMAPS = Object.fromEntries(Object.entries(FONT_FILES).map(([family, file]) => [
  family, fontInfo(readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap,
]));

test(`${ID}: every scripted string is inside the repo font subset of its face`, () => {
  for (const [face, text] of E.scriptStrings()) {
    const fam = C.FACES[face]?.family;
    assert.ok(fam && CMAPS[fam], `unknown face ${face}`);
    for (const ch of text) {
      assert.ok(CMAPS[fam].has(ch.codePointAt(0)), `"${ch}" in "${text}" is not in fonts/${FONT_FILES[fam]}: reword or draw it in code`);
    }
  }
});

/** 只记录写字调用的假画布，其余绘图调用空转；读像素返回全零。 */
function recordingCtx(log) {
  const store = { font: '10px x' };
  const base = {
    canvas: { ownerDocument: { createElement: () => ({ width: 0, height: 0, getContext: () => recordingCtx(log) }) } },
    measureText(text) {
      const m = /(\d+)px/.exec(store.font);
      return { width: Array.from(String(text)).length * (m ? Number(m[1]) : 10) };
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

test(`${ID}: everything typeset over the film names exactly one repo family and stays inside its subset`, () => {
  const log = [];
  const h = C.create(makeTestCtx(), {});
  for (let f = 0; f < E.DURATION_SEC * FPS; f += 9) {
    h.apply(f, 0);
    h.object.renderCanvas(recordingCtx(log), [160, 90], st(f));
  }
  h.dispose();
  const texts = new Set(log.map(([, t]) => t));
  for (const want of [E.SCRIPT.title, E.SCRIPT.outbound, E.SCRIPT.homebound]) assert.ok(texts.has(want), `"${want}" never reached the screen`);
  for (const [font, text] of log) {
    const fam = /"([^"]+)"/.exec(font)?.[1];
    assert.ok(fam && !font.includes(','), `font "${font}" must name one repo family with no fallback stack`);
    assert.ok(CMAPS[fam], `family ${fam} is not a repo subset`);
    for (const ch of text) assert.ok(CMAPS[fam].has(ch.codePointAt(0)), `"${ch}" drawn with ${fam} is outside its subset`);
  }
});

// ---------- 时间轨：滚筒上机、套准、一拍二 ----------

test(`${ID}: drums go on the press as the story turns, and sheets change only on bar lines`, () => {
  assert.deepEqual(at(1.0).press.drums, [0, 1, 1], 'the fisherman sheet prints only the two warm drums');
  assert.deepEqual(at(3.0).press.drums, [1, 0, 0], 'the deep-sea sheet is a one-drum print in sea blue');
  assert.deepEqual(at(5.0).press.drums, [1, 1, 1]);
  assert.deepEqual(at(9.0).press.drums, [1, 1, 1]);
  let prev = st(0).sheet.index;
  for (let f = 1; f < E.DURATION_SEC * FPS; f++) {
    const cur = st(f).sheet.index;
    if (cur !== prev) assert.equal((f / FPS / E.BAR_SEC) % 1, 0, `sheet changed at frame ${f}, off the bar grid`);
    prev = cur;
  }
  for (const k of E.KICKS) assert.equal((k.at / E.BEAT_SEC) % 1, 0, `kick at ${k.at}s must sit on a beat`);
});

test(`${ID}: a drum rolls on left to right and is fully inked after its pass`, () => {
  assert.equal(E.rollerX(0, 2.0), E.ROLL_SPAN[0], 'nothing printed at the first frame of the roll');
  const mid = E.rollerX(0, 2.2);
  assert.ok(mid > 0 && mid < E.STAGE.w, `roller mid-pass at ${mid}`);
  assert.equal(E.rollerX(0, 2.5), null);
  assert.equal(E.rollerX(2, 4.05), E.ROLL_SPAN[0], 'the third drum waits for its own pass');
  assert.equal(E.rollerX(1, 1.0), null, 'drums already on the press stay fully inked');
});

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

test(`${ID}: registration holds per sheet, kicks on accents decay inside 0.3s, the held bar drifts and snaps back on the downbeat`, () => {
  const a = at(4.6).press.offset;
  const b = at(5.7).press.offset;
  assert.deepEqual(a, b, 'offsets stay fixed through a sheet outside kicks and drifts');
  assert.ok(at(4.6).press.offset.some((o) => Math.hypot(...o) > 0.2), 'each sheet has its own small misregistration');
  const base = at(5.7).press.offset;
  const peak = st(Math.round(5.0 * FPS)).press.offset;
  assert.ok(Math.max(...peak.map((o, i) => dist(o, base[i]))) > 0.5 * 11 * 0.8, 'the accent kick is visible on its frame');
  const after = at(5.0 + E.KICK.window + 0.01).press.offset;
  assert.ok(Math.max(...after.map((o, i) => dist(o, base[i]))) < 0.5, 'the kick has died out after 0.3s');
  const held = st(Math.round(7.95 * FPS)).press.offset;
  const rest = at(9.5).press.offset;
  assert.ok(Math.max(...held.map((o, i) => dist(o, rest[i]))) > 12, 'plates drift well apart in the held bar');
  const snap = st(8 * FPS).press.offset;
  const env = E.kickEnvelope(0);
  for (let i = 0; i < 3; i++) {
    assert.ok(dist(snap[i], rest[i]) <= 11 * 0.9 * env + 0.01, 'on the downbeat only the kick is left, the drift is gone');
  }
  const ghost = st(0).press.offset;
  assert.ok(Math.hypot(...ghost[1]) > 40 && Math.hypot(...ghost[2]) > 40, 'the opening starts as separated ghosts');
  const meshed = at(1.0 + E.KICK.window + 0.05).press.offset;
  const settled = at(1.8).press.offset;
  assert.deepEqual(meshed, settled, 'ghosts lock into register on the first accent');
  assert.equal(st(Math.round(7.95 * FPS), { kickPx: 0 }).press.offset.every((o, i) => dist(o, at(9.5, { kickPx: 0 }).press.offset[i]) < 1e-9), true,
    'kickPx 0 turns off kicks and drift');
});

test(`${ID}: characters act on twos while the camera and the roller move on ones`, () => {
  const f = Math.round(4.6 * FPS);
  const even = f - (f % 2);
  assert.equal(st(even).tc, st(even + 1).tc);
  assert.deepEqual(st(even).pose.head, st(even + 1).pose.head, 'the Kun holds its drawing for two frames');
  assert.notEqual(st(even).pose.camera.zoom, st(even + 1).pose.camera.zoom, 'the push-in advances every frame');
  assert.notEqual(st(49).press.roller[0], st(50).press.roller[0], 'the roller advances every frame');
  assert.equal(st(even).press.printIndex, st(even + 1).press.printIndex, 'one printed sheet per two frames');
});

// ---------- 上机印刷 ----------

const PAPER = parseHexColor(E.PARAMS_SPEC.paperTone.default).map((v) => v / 255);
const INKS = ['seaInk', 'peachInk', 'sunInk'].map((k) => parseHexColor(E.PARAMS_SPEC[k].default).map((v) => v / 255));
const PW = 160;
const PH = 96;
const fibre = new Float32Array(PW * PH).fill(1);
const boil = new Float32Array(PW * PH).map((_, i) => ((i * 2654435761) % 4294967296) / 4294967296);
const traces = C.bakeDrumTraces(PW, PH, 0);

function sepOf(fill) {
  const s = new Uint8ClampedArray(PW * PH * 4);
  for (let y = 0; y < PH; y++) {
    for (let x = 0; x < PW; x++) {
      const d = fill(x, y);
      const o = (y * PW + x) * 4;
      s[o] = d[0] * 255; s[o + 1] = d[1] * 255; s[o + 2] = d[2] * 255; s[o + 3] = 255;
    }
  }
  return s;
}

function press(sep, over = {}) {
  return C.pressSheet(sep, PW, PH, {
    inks: INKS, paper: PAPER, drums: [1, 1, 1], roller: [null, null, null],
    offset: [[0, 0], [0, 0], [0, 0]], turn: [0, 0, 0], pitch: 6, grain: 1, boilShare: 0.33, printIndex: 3,
    traces, fibre, boil, ...over,
  });
}

function meanLuma(px, x0, x1, y0, y1) {
  let s = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const o = (y * PW + x) * 4; s += luma(px[o], px[o + 1], px[o + 2]); n++; }
  return s / n;
}

test(`${ID}: overprinting two translucent inks multiplies into a darker third colour`, () => {
  const sea = press(sepOf(() => [1, 0, 0]));
  const peach = press(sepOf(() => [0, 1, 0]));
  const both = press(sepOf(() => [1, 1, 0]));
  const [ls, lp, lb] = [sea, peach, both].map((px) => meanLuma(px, 10, 150, 10, 86));
  assert.ok(lb < ls - 0.03 && lb < lp - 0.1, `two inks (${lb.toFixed(3)}) must be darker than each alone (${ls.toFixed(3)}, ${lp.toFixed(3)})`);
  const o = (48 * PW + 80) * 4;
  assert.ok(both[o + 2] > both[o + 1], 'sea blue over fluorescent peach reads violet (blue above green)');
});

test(`${ID}: halftone coverage grows with ink amount and tints split into ink and paper`, () => {
  const paperL = luma(...PAPER.map((v) => v * 255));
  const inkL = luma(...PAPER.map((v, c) => v * INKS[0][c] * 255));
  const cut = (paperL + inkL) / 2;
  const coverage = (d) => {
    const px = press(sepOf(() => [d, 0, 0]), { grain: 0 });
    let ink = 0;
    let mid = 0;
    for (let i = 0; i < px.length; i += 4) {
      const l = luma(px[i], px[i + 1], px[i + 2]);
      if (l < cut) ink++;
      if (Math.abs(l - cut) < (paperL - inkL) * 0.15) mid++;
    }
    return { ink: ink / (PW * PH), mid: mid / (PW * PH) };
  };
  const c2 = coverage(0.2), c45 = coverage(0.45), c7 = coverage(0.7);
  assert.ok(c2.ink < c45.ink && c45.ink < c7.ink, 'more ink, more dot area');
  for (const [d, c] of [[0.2, c2], [0.45, c45], [0.7, c7]]) {
    assert.ok(Math.abs(c.ink - d) < 0.14, `tint ${d} should cover about ${d} of the paper, got ${c.ink.toFixed(3)}`);
    assert.ok(c.mid < 0.2, `tint ${d} must be dots on paper, not a flat mid-tone (${c.mid.toFixed(3)})`);
  }
});

test(`${ID}: the dot screen is anchored to the paper, not to the drawing`, () => {
  const a = press(sepOf((x) => (x >= 10 && x < 90 ? [0.4, 0, 0] : [0, 0, 0])));
  const b = press(sepOf((x) => (x >= 40 && x < 140 ? [0.4, 0, 0] : [0, 0, 0])));
  for (let y = 0; y < PH; y++) {
    for (let x = 44; x < 86; x++) {
      const o = (y * PW + x) * 4;
      assert.equal(a[o], b[o], `dot at (${x}, ${y}) moved with the shape`);
    }
  }
});

test(`${ID}: misregistered drums leave single-ink fringes on either side of an overprint`, () => {
  const sep = sepOf((x, y) => (x >= 40 && x < 100 && y >= 20 && y < 76 ? [1, 1, 0] : [0, 0, 0]));
  const px = press(sep, { offset: [[0, 0], [6, 0], [0, 0]], grain: 0 });
  const at2 = (x, y) => { const o = (y * PW + x) * 4; return [px[o], px[o + 1], px[o + 2]]; };
  const [lr, lg] = at2(42, 48);
  const [rr, rg] = at2(103, 48);
  const [mr, mg, mb] = at2(70, 48);
  assert.ok(lr < 110 && lg > 70, 'left fringe is sea blue alone');
  assert.ok(rr > 180 && rg < 140, 'right fringe is fluorescent peach alone');
  assert.ok(mr < 80 && mg < 80 && mb > mg, 'the middle is the dark violet overprint');
});

test(`${ID}: grain holds within a printed sheet and only part of it re-rolls on the next print`, () => {
  const sep = sepOf(() => [0.5, 0, 0]);
  const p3 = press(sep, { printIndex: 3 });
  assert.deepEqual(press(sep, { printIndex: 3 }), p3);
  const p4 = press(sep, { printIndex: 4 });
  let changed = 0;
  for (let i = 0; i < p3.length; i += 4) if (p3[i] !== p4[i]) changed++;
  const frac = changed / (PW * PH);
  assert.ok(frac > 0.01 && frac < 0.5, `next print should re-roll part of the grain, changed ${frac.toFixed(3)}`);
  assert.deepEqual(press(sep, { printIndex: 4, boilShare: 0 }), press(sep, { printIndex: 9, boilShare: 0 }), 'boilShare 0 freezes the grain');
  const other = press(sep, { traces: C.bakeDrumTraces(PW, PH, 2) });
  assert.notDeepEqual(other, p3, 'a new sheet brings new streaks and blots');
});

test(`${ID}: a drum off the press prints nothing, and a rolling drum inks only where it has passed`, () => {
  const full = sepOf(() => [1, 1, 1]);
  const onlySea = sepOf(() => [1, 0, 0]);
  assert.deepEqual(press(full, { drums: [1, 0, 0] }), press(onlySea, { drums: [1, 0, 0] }));
  const rolled = press(onlySea, { drums: [1, 0, 0], roller: [80, null, null], grain: 0 });
  const steady = press(onlySea, { drums: [1, 0, 0], grain: 0 });
  const paperish = Math.round(PAPER[0] * 255 * 0.95);
  for (let y = 0; y < PH; y++) {
    for (let x = 92; x < PW; x++) assert.ok(rolled[(y * PW + x) * 4] >= paperish, `ink ahead of the roller at (${x}, ${y})`);
  }
  assert.ok(meanLuma(rolled, 0, 40, 0, PH) - meanLuma(steady, 0, 40, 0, PH) < 0.01, 'behind the roller the sheet is printed');
  assert.ok(meanLuma(rolled, 56, 74, 0, PH) < meanLuma(steady, 56, 74, 0, PH) - 0.01, 'the leading edge carries a heavier band of ink');
});

test(`${ID}: screens sit at least 15 degrees apart`, () => {
  const a = C.SCREEN_ANGLES_DEG;
  for (let i = 0; i < a.length; i++) {
    for (let j = i + 1; j < a.length; j++) {
      const d = Math.abs(a[i] - a[j]) % 90;
      assert.ok(Math.min(d, 90 - d) >= 15, `screens ${i} and ${j} too close`);
    }
  }
});

test(`${ID}: the filter separates a single spot ink back onto its own drum`, () => {
  const unmix = C.unmixMatrix(INKS);
  const W = 32, H = 18;
  for (let k = 0; k < 3; k++) {
    const rgba = new Uint8ClampedArray(W * H * 4);
    const col = PAPER.map((v, c) => v * INKS[k][c] * 255);
    for (let i = 0; i < rgba.length; i += 4) { rgba[i] = col[0]; rgba[i + 1] = col[1]; rgba[i + 2] = col[2]; rgba[i + 3] = 255; }
    const sep = C.separateToDrums(rgba, W, H, unmix, PAPER);
    for (let c = 0; c < 3; c++) {
      if (c === k) assert.ok(sep[c] > 0.85 * 255, `drum ${k} should carry ink, got ${sep[c]}`);
      else assert.ok(sep[c] < 0.15 * 255, `drum ${c} should stay dry for ink ${k}, got ${sep[c]}`);
    }
  }
  const h = C.create(makeTestCtx(), {});
  h.apply(150, 0);
  const white = new Uint8ClampedArray(64 * 36 * 4).fill(255);
  const out = h.object.process(white, [64, 36]);
  let dark = 0;
  for (let i = 0; i < out.length; i += 4) if (luma(out[i], out[i + 1], out[i + 2]) < 0.7) dark++;
  assert.ok(dark / (64 * 36) < 0.02, 'white input stays paper');
  h.dispose();
});
