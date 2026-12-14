import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { projectPerspective } from '../../_style-lib/math3d.mjs';
import { clamp } from '../../_style-lib/noise.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'post.craft-style-blur-band-miniature';
const { FPS, FRAME_COUNT, CUE, cueSec } = evalMod;
const LAST = FRAME_COUNT - 1;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { stutterHz: 6, lapseRate: 30, bandHalf: 0.15, blurMax: 28, saturation: 1.8, shadowTint: '#8899AA' },
  invalidParams: { stutterHz: 99 },
  frames: [12, 120, 216],
});

const at = (f, params = {}) => evalMod.evaluate(makeTestCtx(), params, f, 0).styleState;
const rampFromFrame = Math.round(cueSec(CUE.rampFrom) * FPS);
const rampToFrame = Math.round(cueSec(CUE.rampTo) * FPS);

test(`${ID}: fast-forward holds the world for FPS/stutterHz frames while the camera moves every frame`, () => {
  for (const hz of [6, 8, 12]) {
    const hold = Math.round(FPS / hz);
    let prev = at(0, { stutterHz: hz });
    for (let f = 1; f < rampFromFrame; f++) {
      const cur = at(f, { stutterHz: hz });
      assert.equal(cur.heldFrame, f - (f % hold), `${hz} Hz: frame ${f} shows world frame ${f - (f % hold)}`);
      if (cur.heldFrame === prev.heldFrame) {
        assert.deepEqual(cur.fleet, prev.fleet, `${hz} Hz: boats stay put inside a hold`);
        assert.equal(cur.worldSec, prev.worldSec);
      }
      assert.notDeepEqual(cur.cam.eye, prev.cam.eye, `${hz} Hz: camera moves on frame ${f}`);
      prev = cur;
    }
  }
});

test(`${ID}: after the drop to real time every frame updates the world and the readout turns real-time`, () => {
  for (let f = rampToFrame; f <= LAST; f++) {
    const st = at(f);
    assert.equal(st.heldFrame, f);
    assert.equal(st.rate, 1);
    assert.equal(st.hud.realTime, true);
    assert.equal(st.hud.rate, 1);
  }
  const first = at(0);
  assert.equal(first.rate, 48);
  assert.equal(first.hud.rate, 48);
  assert.equal(first.hud.realTime, false);
});

test(`${ID}: the world clock is the integral of the lapse curve and never runs backwards`, () => {
  for (const lapse of [8, 48, 120]) {
    let acc = 0;
    const steps = 20000;
    const dt = evalMod.DURATION_SEC / steps;
    for (let i = 0; i < steps; i++) acc += evalMod.lapseRateAt((i + 0.5) * dt, lapse) * dt;
    assert.ok(Math.abs(acc - evalMod.worldSecondsAt(evalMod.DURATION_SEC, lapse)) < 1e-3 * acc, `lapse ${lapse}`);
  }
  let prev = -Infinity;
  for (let f = 0; f <= LAST; f++) {
    const st = at(f);
    assert.ok(st.worldSec >= prev, `frame ${f}`);
    prev = st.worldSec;
  }
  assert.equal(at(0).hud.hm, '05:52');
});

test(`${ID}: the camera stays a high oblique vantage (pitch 40–55 degrees, narrow lens)`, () => {
  for (let f = 0; f <= LAST; f += 6) {
    const { eye, target, fov } = at(f).cam;
    const d = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]];
    const pitch = (Math.atan2(-d[1], Math.hypot(d[0], d[2])) * 180) / Math.PI;
    assert.ok(pitch >= 40 && pitch <= 55, `frame ${f}: pitch ${pitch.toFixed(1)}`);
    assert.ok(fov >= 20 && fov <= 32, `frame ${f}: fov ${fov}`);
    assert.ok(eye[1] >= 100 && eye[1] <= 200, `frame ${f}: height ${eye[1]}`);
  }
});

test(`${ID}: the sharp band follows the projected subject, clamped to the safe range, and narrows after the drop`, () => {
  for (const f of [0, 60, 100, 140, 180, 220, LAST]) {
    const st = at(f);
    const sp = projectPerspective(st.band.subject, evalMod.viewProjOf(st.cam), 1, 1);
    assert.equal(st.band.center, clamp(sp.y, evalMod.BAND_LIMITS[0], evalMod.BAND_LIMITS[1]), `frame ${f}`);
  }
  assert.equal(at(0).band.half, 0.07);
  assert.ok(Math.abs(at(LAST).band.half - 0.07 * evalMod.BAND_NARROW) < 1e-12);
});

test(`${ID}: bandCoc is zero inside the band, background-positive above, foreground-negative below, and scales with height`, () => {
  const c = 0.45;
  const h = 0.07;
  for (const y of [c - h + 1e-6, c, c + h - 1e-6]) assert.equal(compMod.bandCoc(y, c, h, 19, 720), 0);
  assert.ok(compMod.bandCoc(0.1, c, h, 19, 720) > 0, 'above the band is background');
  assert.ok(compMod.bandCoc(0.9, c, h, 19, 720) < 0, 'below the band is foreground');
  let prev = 0;
  for (let y = c + h; y <= 1; y += 0.02) {
    const v = Math.abs(compMod.bandCoc(y, c, h, 19, 720));
    assert.ok(v >= prev, 'grows with distance from the band');
    prev = v;
  }
  assert.ok(Math.abs(compMod.bandCoc(0.95, c, h, 19, 1440) - 2 * compMod.bandCoc(0.95, c, h, 19, 720)) < 1e-9);
});

test(`${ID}: the finish keeps rows inside the band sharp, blurs rows outside, and raises saturation`, () => {
  const W = 96;
  const H = 96;
  const img = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const on = (x >> 1) % 2 === 0;
      const i = (y * W + x) * 4;
      img[i] = on ? 200 : 90;
      img[i + 1] = on ? 120 : 110;
      img[i + 2] = on ? 80 : 140;
      img[i + 3] = 255;
    }
  }
  const st = at(0);
  const center = 0.5;
  const finished = compMod.miniatureFinish(img, W, H, { ...st, band: { ...st.band, center, half: 0.1 } }, null);
  const rowContrast = (buf, y) => {
    let s = 0;
    for (let x = 1; x < W; x++) {
      for (let c = 0; c < 3; c++) s += Math.abs(buf[(y * W + x) * 4 + c] - buf[(y * W + x - 1) * 4 + c]);
    }
    return s / (W - 1);
  };
  const inside = rowContrast(finished, Math.round(center * H));
  const outside = rowContrast(finished, 4);
  assert.ok(inside > 0.8 * rowContrast(img, 48), `band row keeps its detail (${inside.toFixed(1)})`);
  assert.ok(outside < 0.25 * inside, `far row is blurred (${outside.toFixed(1)} vs ${inside.toFixed(1)})`);
  const chroma = (buf, i) => Math.max(buf[i], buf[i + 1], buf[i + 2]) - Math.min(buf[i], buf[i + 1], buf[i + 2]);
  const i = (Math.round(center * H) * W + 10) * 4;
  assert.ok(chroma(finished, i) > chroma(img, i), 'saturation goes up');
});

test(`${ID}: the rendered harbour is bright and saturated, and shadow fill follows shadowTint`, () => {
  const W = 192;
  const H = 108;
  const st = at(60);
  const frame = compMod.renderFrame(st, W, H);
  let lum = 0;
  let sat = 0;
  const N = W * H;
  for (let i = 0; i < N; i++) {
    const r = frame[i * 4] / 255;
    const g = frame[i * 4 + 1] / 255;
    const b = frame[i * 4 + 2] / 255;
    lum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sat += Math.max(r, g, b) - Math.min(r, g, b);
  }
  assert.ok(lum / N > 0.35, `sunny, not dark (mean luma ${(lum / N).toFixed(3)})`);
  assert.ok(sat / N > 0.25, `model-paint saturation (mean chroma ${(sat / N).toFixed(3)})`);

  // 阴影补光取自 shadowTint：换成暖色，画面最暗的一成像素整体往红偏。
  const darkestBias = (params) => {
    const s = at(60, params);
    const { rgba } = compMod.renderScene(s, W, H);
    const px = [];
    for (let i = 0; i < N; i++) px.push([rgba[i * 4] + rgba[i * 4 + 1] + rgba[i * 4 + 2], rgba[i * 4 + 2] - rgba[i * 4]]);
    px.sort((a, b) => a[0] - b[0]);
    const k = Math.floor(N / 10);
    return px.slice(0, k).reduce((acc, [, d]) => acc + d, 0) / k;
  };
  const cool = darkestBias({});
  const warm = darkestBias({ shadowTint: '#D89060' });
  assert.ok(cool > 0, `default shadows lean blue (b - r = ${cool.toFixed(1)})`);
  assert.ok(warm < cool - 5, `warm tint pulls shadows toward red (${warm.toFixed(1)} vs ${cool.toFixed(1)})`);
});

test(`${ID}: the red boat clears the harbour mouth during fast-forward and the kun only surfaces in real time`, () => {
  const hero = (st) => st.fleet.find((b) => b.hero);
  assert.equal(hero(at(0)).z, evalMod.FLEET.find((b) => b.hero).berth[1], 'red boat waits at its berth');
  assert.ok(hero(at(rampToFrame)).z < evalMod.HARBOR.mouth[1], 'red boat is past the mouth when time drops to ×1');
  for (let f = 0; f <= LAST; f++) {
    const st = at(f);
    if (st.kun.top > 0) assert.ok(st.rate <= 1.5, `frame ${f}: kun above water only at real time`);
  }
  assert.ok(at(LAST).kun.top > 2, 'kun is up by the end');
});

test(`${ID}: the title glyphs appear only after the band racks onto the breakwater`, () => {
  const rackStart = cueSec(CUE.rack[0]);
  for (let f = 0; f <= LAST; f++) {
    const st = at(f);
    if (st.t < rackStart) assert.deepEqual(st.title.glyphs, [0, 0], `frame ${f}`);
  }
  const end = at(LAST);
  assert.deepEqual(end.title.glyphs, [1, 1]);
  const tr = evalMod.HARBOR.title;
  assert.ok(Math.abs(end.band.subject[0] - (tr[0] + tr[1]) / 2) < 1e-9, 'band ends on the title');
});

test(`${ID}: on-screen text only uses glyphs present in the repo font subsets`, () => {
  const cps = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const mashan = cps('MaShanZheng-400.woff2');
  const T = compMod.SCREEN_TEXT;
  for (const ch of T.title) assert.ok(mashan.has(ch.codePointAt(0)), `title glyph ${ch} missing`);
  for (const file of ['Barlow-400.woff2', 'Barlow-500.woff2']) {
    const barlow = cps(file);
    for (const ch of T.digits) assert.ok(barlow.has(ch.codePointAt(0)), `${file}: glyph ${ch} missing`);
  }
  // 读数里实际出现的字符都在 digits 里（倍率前的乘号是画出来的）。
  for (const f of [0, 120, LAST]) {
    const { hud } = at(f);
    for (const ch of hud.hm + hud.sec + String(hud.rate)) assert.ok(T.digits.includes(ch), `readout char ${ch}`);
  }
});
