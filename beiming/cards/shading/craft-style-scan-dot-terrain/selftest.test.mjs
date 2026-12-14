import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'shading.craft-style-scan-dot-terrain';
const FPS = evalMod.NATIVE_FPS;
const LAST = FPS * evalMod.DURATION_SEC - 1;
const ctx = makeTestCtx();
const at = (f, params = {}) => evalMod.evaluate(ctx, params, f, 0).styleState;
const atT = (t, params = {}) => at(Math.round(t * FPS), params);

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { dotSizeM: 0.9, reliefExag: 2.8, sunElevDeg: 20, accentColor: '#FF7A3A', bloomGain: 1.2, vignette: 0.5 },
  invalidParams: { reliefExag: 9 },
  frames: [12, 108, 216],
});

function hueSat(rgb) {
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d === 0) return { h: 0, s: 0 };
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: d / max };
}

/** 逐像素画一帧（不含仪表字），数出与琥珀色同族的像素占比。 */
function amberShare(t, W = 240, H = 135) {
  const st = atT(t);
  const { buf } = compMod.renderSurveyFrame(st, W, H);
  let n = 0;
  for (let i = 0; i < W * H; i++) {
    const { h, s } = hueSat([buf[i * 3], buf[i * 3 + 1], buf[i * 3 + 2]]);
    if (s > 0.5 && h > 22 && h < 48 && buf[i * 3] > 0.35) n++;
  }
  return n / (W * H);
}

test(`${ID}: every cue lands on the half-beat grid of 120 BPM, which is a whole number of frames at 24 fps`, () => {
  assert.equal(evalMod.BEAT, 0.5);
  for (const [name, t] of Object.entries(evalMod.CUE)) {
    const halfBeats = t / (evalMod.BEAT / 2);
    assert.ok(Math.abs(halfBeats - Math.round(halfBeats)) < 1e-9, `${name} at ${t}s is off the half-beat grid`);
    const f = t * FPS;
    assert.ok(Math.abs(f - Math.round(f)) < 1e-9, `${name} at ${t}s is not a whole frame`);
  }
});

test(`${ID}: the cutting plane only goes down, one step per beat, and rests exactly on each listed height`, () => {
  const { CUE, PEEL_LEVELS, BEAT } = evalMod;
  let prev = Infinity;
  for (let f = Math.round(CUE.planeIn * FPS); f <= Math.round((CUE.peelEnd + 1) * FPS); f++) {
    const y = at(f).cutY;
    assert.ok(y <= prev + 1e-9, `frame ${f}: cut rose from ${prev} to ${y}`);
    prev = y;
  }
  for (let k = 0; k < PEEL_LEVELS.length - 1; k++) {
    const rest = evalMod.cutHeightAt(CUE.peel + (k + 1) * BEAT - 1e-6);
    assert.ok(Math.abs(rest - PEEL_LEVELS[k + 1]) < 1e-6, `step ${k} rests at ${rest}, expected ${PEEL_LEVELS[k + 1]}`);
  }
  assert.equal(evalMod.cutHeightAt(CUE.planeIn - 0.01) > 1e5, true, 'no plane before it enters');
});

test(`${ID}: nothing exists ahead of the scan front, the first frame is black, and the scanned side has returns`, () => {
  const s0 = at(0);
  const W = 160, H = 90;
  const { buf } = compMod.renderSurveyFrame(s0, W, H);
  const v = parseHexColor(compMod.HEX.void).map((c) => c / 255);
  for (let i = 0; i < W * H; i++) {
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(buf[i * 3 + c] - v[c]) < 1e-6, 'frame 0 is the empty void');
  }
  const mid = atT(1.2);
  const out = [0, 0, 0];
  for (const cls of [0, 1]) {
    compMod.returnPresence(cls, mid.sweepX + 0.01, 8, 1, mid, out);
    assert.equal(out[0], 0, 'a return ahead of the front is absent');
    compMod.returnPresence(cls, mid.sweepX - 40, 8, 1, mid, out);
    assert.ok(out[0] > 0.9, 'a return behind the front is present');
  }
  let lit = 0;
  const r = compMod.renderSurveyFrame(mid, W, H).buf;
  for (let i = 0; i < W * H; i++) if (Math.abs(r[i * 3 + 1] - v[1]) > 0.02) lit++;
  assert.ok(lit / (W * H) > 0.05, `mid-sweep frame shows returns (${lit})`);
});

test(`${ID}: after the peel only seabed returns stay in the survey window, kelp outside keeps standing, peeled kelp lifts`, () => {
  const st = atT(5.2);
  const out = [0, 0, 0];
  compMod.returnPresence(1, 0, 3, 1, st, out);
  assert.ok(out[0] < 0.02, 'kelp inside the window is peeled away');
  compMod.returnPresence(1, 0, 3, 0, st, out);
  assert.equal(out[0], 1, 'kelp outside the window stays');
  compMod.returnPresence(0, 0, 0, 1, st, out);
  assert.equal(out[0], 1, 'seabed inside the window stays');
  const during = atT(3.6);
  compMod.returnPresence(1, 0, during.cutY + 0.5, 1, during, out);
  const [kNear, liftNear] = out;
  compMod.returnPresence(1, 0, during.cutY + 3, 1, during, out);
  assert.ok(liftNear > 0 && out[1] > liftNear, 'returns further above the plane lift further');
  assert.ok(out[0] < kNear, 'and fade faster');
});

test(`${ID}: amber only appears once the groove is being traced`, () => {
  assert.ok(amberShare(6.0) < 0.0005, `no amber before the trace (${amberShare(6.0)})`);
  assert.ok(amberShare(7.6) > 0.003, `amber hairline after the trace (${amberShare(7.6)})`);
});

test(`${ID}: kelp reads in one teal family by height, the accent is amber, and the seabed is a low-chroma sand`, () => {
  for (const k of ['kelpLo', 'kelpMid', 'kelpHi']) {
    const { h } = hueSat(parseHexColor(compMod.HEX[k]));
    assert.ok(h > 150 && h < 200, `${k} hue ${h.toFixed(0)}`);
  }
  const lum = (k) => parseHexColor(compMod.HEX[k]).reduce((a, c) => a + c, 0);
  assert.ok(lum('kelpLo') < lum('kelpMid') && lum('kelpMid') < lum('kelpHi'), 'higher kelp is lighter');
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  const accent = hueSat(parseHexColor(card.params.accentColor.default));
  assert.ok(accent.h > 25 && accent.h < 45 && accent.s > 0.6, 'default accent is amber');
  for (const k of ['sand', 'clay']) assert.ok(hueSat(parseHexColor(compMod.HEX[k])).s < 0.25, `${k} is low chroma`);
});

test(`${ID}: the reading rolls up and lands on the measured groove length exactly on its beat`, () => {
  const land = Math.round(evalMod.CUE.readLand * FPS);
  let prev = -1;
  for (let f = Math.round(evalMod.CUE.readIn * FPS); f <= land; f++) {
    const v = at(f).reading.valueM;
    assert.ok(v >= prev, `frame ${f}: reading went down`);
    prev = v;
  }
  assert.equal(at(land).reading.valueM, Math.round(evalMod.TRACK_LEN_M));
  assert.ok(at(land - 3).reading.valueM < Math.round(evalMod.TRACK_LEN_M));
  assert.ok(evalMod.TRACK_LEN_M > 300 && evalMod.TRACK_LEN_M < 500);
});

test(`${ID}: the section is measured from the returns themselves and agrees with the surveyed floor`, () => {
  const fromPts = compMod.sectionFromReturns(2);
  const fromGrid = compMod.sectionFromGrid();
  assert.ok(fromPts.pts.length > 80, `enough raw returns on the section line (${fromPts.pts.length})`);
  assert.ok(Math.abs(fromPts.depth - fromGrid.depth) / fromGrid.depth < 0.12, `depth ${fromPts.depth} vs ${fromGrid.depth}`);
  assert.ok(Math.abs(fromPts.width - fromGrid.width) / fromGrid.width < 0.15, `width ${fromPts.width} vs ${fromGrid.width}`);
  assert.ok(fromPts.depth > evalMod.GROOVE.depth * 0.8 && fromPts.depth < evalMod.GROOVE.depth * 2, 'depth is the groove, not noise');
});

test(`${ID}: one continuous camera move, no cuts and no frozen frames`, () => {
  let prevStep = null;
  for (let f = 1; f <= LAST; f++) {
    const a = at(f - 1).camera.eye, b = at(f).camera.eye;
    const step = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    assert.ok(step > 0.01, `frame ${f}: camera froze`);
    assert.ok(step < 25, `frame ${f}: camera jumped ${step.toFixed(1)} m`);
    if (prevStep !== null) assert.ok(Math.abs(step - prevStep) < 4, `frame ${f}: speed changed abruptly`);
    prevStep = step;
  }
});

test(`${ID}: every on-screen character exists in the repo font subsets`, () => {
  const cps = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const sets = {
    brush: cps('MaShanZheng-400.woff2'),
    sans: cps('NotoSansSC-var.woff2'),
    latin: cps('Barlow-400.woff2'),
  };
  const has = (set, ch) => (set.has ? set.has(ch.codePointAt(0)) : ch.codePointAt(0) in set);
  for (const [face, strings] of Object.entries(compMod.SCREEN_TEXT)) {
    for (const s of strings) for (const ch of s) assert.ok(has(sets[face], ch), `${face} lacks "${ch}" in "${s}"`);
  }
  for (const w of ['300', '500']) {
    const set = cps(`Barlow-${w}.woff2`);
    for (const s of compMod.SCREEN_TEXT.latin) for (const ch of s) assert.ok(has(set, ch), `Barlow ${w} lacks "${ch}"`);
  }
});
