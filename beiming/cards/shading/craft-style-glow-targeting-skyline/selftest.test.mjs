import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'shading.craft-style-glow-targeting-skyline';
const FPS = evalMod.NATIVE_FPS;
const LAST = FPS * evalMod.DURATION_SEC - 1;
const ctx = makeTestCtx();
const at = (f, params = {}) => evalMod.evaluate(ctx, params, f, 0).styleState;
const atT = (t, params = {}) => at(Math.round(t * FPS), params);
const { CUE } = evalMod;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { scanSpeedMps: 320, pointGain: 1.4, hudColor: '#7CFFB2', lockColor: '#FF6A3D', glitchGain: 1.6, scanlineDepth: 0.35, vignette: 0.6 },
  invalidParams: { scanSpeedMps: 900 },
  frames: [15, 105, 228],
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

test(`${ID}: every cue sits on a whole beat of 120 BPM and on a whole frame at 30 fps; pings two beats apart, lock one beat after the last`, () => {
  assert.equal(evalMod.BEAT, 0.5);
  for (const [name, t] of Object.entries(CUE)) {
    const beats = t / evalMod.BEAT;
    assert.ok(Math.abs(beats - Math.round(beats)) < 1e-9, `${name} at ${t}s is off the beat`);
    assert.ok(Math.abs(t * FPS - Math.round(t * FPS)) < 1e-9, `${name} at ${t}s is not a whole frame`);
  }
  const [p1, p2, p3] = evalMod.PINGS;
  assert.equal(p2 - p1, 2 * evalMod.BEAT);
  assert.equal(p3 - p2, 2 * evalMod.BEAT);
  assert.equal(CUE.lock - p3, evalMod.BEAT);
});

test(`${ID}: before the pulse the city is pure backdrop; the scanned side has points; nothing scanned ever disappears`, () => {
  const W = 160, H = 90;
  const early = atT(0.4);
  const { buf, view } = compMod.renderCityBuffer(early, W, H, evalMod.birdPose);
  const bare = new Float32Array(W * H * 3);
  compMod.paintBackdrop(bare, view);
  assert.deepEqual(buf, bare, 'no point energy before the pulse');

  const mid = atT(2.2);
  const lit = compMod.renderCityBuffer(mid, W, H, evalMod.birdPose);
  const base = new Float32Array(W * H * 3);
  compMod.paintBackdrop(base, lit.view);
  let n = 0;
  for (let i = 0; i < W * H; i++) if (lit.buf[i * 3 + 1] - base[i * 3 + 1] > 0.05) n++;
  assert.ok(n / (W * H) > 0.03, `scanned city covers the frame (${(n / (W * H)).toFixed(3)})`);

  const cloud = compMod.harborCloud();
  const speed = early.params.scanSpeedMps;
  for (const i of [0, 1234, 40000, 90000, cloud.n - 1]) {
    let prev = 0;
    for (let f = 0; f <= LAST; f++) {
      const r = evalMod.revealOf(cloud.dPulse[i], evalMod.scanRadiusAt(f / FPS, speed));
      assert.ok(r >= prev, `point ${i} faded back at frame ${f}`);
      prev = r;
    }
  }
  assert.equal(compMod.revealedCount(evalMod.scanRadiusAt(9, speed)), cloud.n, 'whole harbor scanned before the end');
  assert.equal(compMod.revealedCount(-1), 0);
});

test(`${ID}: the reticle only tightens, steps cyan to amber to lock and never back, locks exactly on its beat and stops shaking`, () => {
  const order = { hud: 0, warn: 1, lock: 2 };
  let prevBase = Infinity, prevRole = -1;
  for (let f = Math.round(CUE.seek * FPS); f <= LAST; f++) {
    const r = at(f).reticle;
    assert.ok(r.baseFrac <= prevBase + 1e-12, `frame ${f}: reticle grew`);
    assert.ok(order[r.role] >= prevRole, `frame ${f}: colour went back to ${r.role}`);
    prevBase = r.baseFrac;
    prevRole = order[r.role];
    if (r.locked) assert.deepEqual(r.jitter, [0, 0], `frame ${f}: locked reticle still shakes`);
  }
  const lockF = Math.round(CUE.lock * FPS);
  assert.equal(at(lockF - 1).reticle.locked, false);
  assert.equal(at(lockF).reticle.locked, true);
  assert.equal(at(Math.round(CUE.seek * FPS) - 1).reticle.on, false);
  for (const [k, p] of evalMod.PINGS.entries()) {
    const settled = evalMod.reticleBaseAt(p + 0.4);
    assert.ok(Math.abs(settled - evalMod.RETICLE_STEPS[k + 1]) < 1e-9, `ping ${k + 1} settles at its step`);
  }
});

test(`${ID}: the bird stays inside the frame safe area from the first search to the last frame`, () => {
  const W = 1280, H = 720;
  for (let f = Math.round(CUE.seek * FPS); f <= LAST; f++) {
    const st = at(f);
    const s = compMod.makeView(st.camera, W, H).project(st.bird.pos);
    assert.ok(s, `frame ${f}: bird behind camera`);
    assert.ok(s.x > W * 0.12 && s.x < W * 0.88 && s.y > H * 0.12 && s.y < H * 0.72, `frame ${f}: bird at ${s.x.toFixed(0)},${s.y.toFixed(0)}`);
  }
});

test(`${ID}: one continuous flight, no cuts and no frozen frames`, () => {
  let prevStep = null;
  for (let f = 1; f <= LAST; f++) {
    const a = at(f - 1).camera.eye, b = at(f).camera.eye;
    const step = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    assert.ok(step > 0.5, `frame ${f}: camera froze`);
    assert.ok(step < 4, `frame ${f}: camera jumped ${step.toFixed(2)} m`);
    if (prevStep !== null) assert.ok(Math.abs(step - prevStep) < 0.15, `frame ${f}: speed changed abruptly`);
    prevStep = step;
  }
});

test(`${ID}: buildings are lit only in the cool cyan-to-violet family; warmth belongs to windows, signs and beacons`, () => {
  for (const k of ['near', 'far', 'water', 'street']) {
    const { h } = hueSat(parseHexColor(compMod.HEX[k]));
    assert.ok(h > 180 && h < 285, `${k} hue ${h.toFixed(0)} is not cool`);
  }
  assert.ok(hueSat(parseHexColor(compMod.HEX.window)).h < 45, 'windows are warm');
  assert.ok(hueSat(parseHexColor(compMod.HEX.warn)).h < 50, 'search colour is amber');
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  const hud = hueSat(parseHexColor(card.params.hudColor.default));
  const lock = hueSat(parseHexColor(card.params.lockColor.default));
  assert.ok(hud.h > 175 && hud.h < 200 && hud.s > 0.6, 'default HUD is cyan');
  assert.ok((lock.h > 320 || lock.h < 10) && lock.s > 0.6, 'default lock colour is pink');
});

test(`${ID}: tearing happens only inside the three glitch windows; scanlines darken every third row`, () => {
  const inside = (t) => evalMod.GLITCH_WINDOWS.some(([a, d]) => t >= a && t < a + d);
  for (let f = 0; f <= LAST; f++) {
    const g = at(f).glitch.amount;
    if (inside(f / FPS)) assert.ok(g > 0, `frame ${f} should tear`);
    else assert.equal(g, 0, `frame ${f} tears outside a window`);
  }
  const W = 96, H = 72;
  const flat = new Uint8ClampedArray(W * H * 4).fill(160);
  const calm = atT(2.0, { vignette: 0 });
  const out = compMod.screenPost(flat, W, H, calm);
  const period = Math.max(2, Math.round((3 * H) / 720));
  const px = (y) => out[(y * W + W / 2) * 4 + 1];
  for (let y = period; y < H - period; y++) {
    if (y % period === period - 1) assert.ok(px(y) < px(y - 1), `row ${y} should be a dark scanline`);
  }
  const quiet = compMod.screenPost(flat, W, H, atT(2.0, { glitchGain: 0, vignette: 0 }));
  assert.deepEqual(out, quiet, 'outside the windows glitchGain changes nothing');
  const BW = 320, BH = 180;
  const img = new Uint8ClampedArray(BW * BH * 4);
  for (let i = 0; i < BW * BH; i++) {
    const v = Math.floor((i % BW) / 6) % 2 ? 230 : 20; // 竖条纹：行一错位就看得出
    img[i * 4] = v; img[i * 4 + 1] = v; img[i * 4 + 2] = v; img[i * 4 + 3] = 255;
  }
  const burst = Math.round(CUE.burst * FPS);
  const torn = compMod.screenPost(img, BW, BH, at(burst));
  const still = compMod.screenPost(img, BW, BH, at(burst, { glitchGain: 0 }));
  let rows = 0;
  for (let y = 0; y < BH; y++) {
    let d = 0;
    for (let x = 0; x < BW; x++) d += Math.abs(torn[(y * BW + x) * 4 + 1] - still[(y * BW + x) * 4 + 1]);
    if (d / BW > 20) rows++;
  }
  assert.ok(rows / BH > 0.08, `the burst tears a visible share of rows (${rows}/${BH})`);
});

test(`${ID}: every on-screen character exists in the repo font subsets or in the card's stroke font`, () => {
  const cps = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const sets = { sans: cps('NotoSansSC-var.woff2'), brush: cps('MaShanZheng-400.woff2') };
  const has = (set, ch) => (set.has ? set.has(ch.codePointAt(0)) : ch.codePointAt(0) in set);
  for (const face of ['sans', 'brush']) {
    for (const s of compMod.SCREEN_TEXT[face]) for (const ch of s) assert.ok(has(sets[face], ch), `${face} lacks "${ch}" in "${s}"`);
  }
  for (const s of compMod.SCREEN_TEXT.stroke) assert.ok(compMod.strokeCovers(s), `stroke font cannot draw "${s}"`);
  // 动态读数只由数字和少数符号组成。
  for (const f of [0, 120, 200, LAST]) {
    const r = at(f).readout;
    for (const s of [`${r.headingDeg.toFixed(1)}°`, r.speedKmh.toFixed(1), r.altM.toFixed(1), `${Math.round(r.rangeM)}M`, r.sweep.toFixed(2), `T+${r.clockSec.toFixed(2)}`, `MODE ${r.mode}`]) {
      assert.ok(compMod.strokeCovers(s), `stroke font cannot draw readout "${s}"`);
    }
  }
});
