import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = evalMod.CARD_ID;
const { BEATS, NOTICE, OSD_TEXT, SHADOW, evaluate, exposureGain } = evalMod;
const { OSD_GLYPHS, renderSceneRgba, tapePass, tapeWindow } = compMod;
const at = (t, params = {}) => evaluate(makeTestCtx(), params, Math.round(t * evalMod.NATIVE_FPS), 0).styleState;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { wallTint: '#B9C49A', signalColor: '#FF3A22', tapeWear: 0.9, barrel: 0.12, handheld: 1.6 },
  invalidParams: { tapeWear: 3 },
  frames: [20, 120, 200],
});

function hsv(r, g, b) {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  let h = 0;
  if (d > 0) {
    if (mx === r) h = 60 * (((g - b) / d) % 6);
    else if (mx === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  return { h: (h + 360) % 360, s: mx > 0 ? d / mx : 0, v: mx / 255 };
}
const luma = (p, i) => (0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]) / 255;

test(`${ID}: every notice glyph is in the repo Noto Sans SC subset; canvas text only names that family`, () => {
  const lic = fs.readFileSync(new URL('../../../../fonts/LICENSE.md', import.meta.url), 'utf8');
  const m = lic.match(/\| `NotoSansSC-var\.woff2` \| `family=[^`]*` \| `([^`]*)` \|/);
  assert.ok(m, 'subset text list for NotoSansSC-var.woff2 not found in fonts/LICENSE.md');
  const have = new Set([...m[1]]);
  for (const line of [NOTICE.head, NOTICE.sub, ...NOTICE.items]) {
    for (const ch of line) {
      if (ch === ' ') continue;
      assert.ok(have.has(ch), `"${ch}" in "${line}" is not in the Noto Sans SC subset; the browser would fall back to a system font`);
    }
  }
  const src = fs.readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  const fonts = [...src.matchAll(/\.font = '([^']+)'/g)].map((x) => x[1]);
  assert.ok(fonts.length >= 3);
  for (const f of fonts) assert.match(f, /^\d{3} \d+px "NotoSansSC"$/, `canvas font must be the repo subset with no fallback list: ${f}`);
});

test(`${ID}: every on-screen-display character has a hand-made 5x7 glyph in the card`, () => {
  const strings = [...OSD_TEXT.title, OSD_TEXT.rec, OSD_TEXT.date, OSD_TEXT.clockBefore, OSD_TEXT.clockAfter];
  for (const s of strings) for (const ch of s) assert.ok(OSD_GLYPHS.has(ch), `OSD glyph missing for "${ch}" in "${s}"`);
  for (const [ch, rows] of OSD_GLYPHS) {
    assert.equal(rows.length, 7, `glyph ${ch} must be 7 rows`);
    for (const row of rows) assert.equal(row.length, 5, `glyph ${ch} must be 5 columns`);
  }
});

test(`${ID}: tape pass keeps the 4:3 window; side bars stay pure black whatever the input`, () => {
  const W = 160;
  const H = 90;
  const white = new Uint8ClampedArray(W * H * 4).fill(255);
  const { x0, ww } = tapeWindow(W, H);
  assert.equal(ww, 120);
  for (const t of [0.2, 4, 7.62, 9.6]) {
    const st = at(t);
    const out = tapePass(white, W, H, st, st.params);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (x >= x0 && x < x0 + ww) continue;
        const i = (y * W + x) * 4;
        assert.ok(out[i] === 0 && out[i + 1] === 0 && out[i + 2] === 0, `bar pixel (${x},${y}) not black at t=${t}`);
      }
    }
  }
});

test(`${ID}: corridor reads as one sickly yellow; the only other saturated colour is the green sign; far end sinks into the dark`, () => {
  const rw = 160;
  const rh = 120;
  const st = at(1.5);
  const img = renderSceneRgba(st, rw, rh);
  let hueSum = 0;
  let lit = 0;
  let green = 0;
  let stray = 0;
  for (let i = 0; i < img.length; i += 4) {
    const c = hsv(img[i], img[i + 1], img[i + 2]);
    if (c.v > 0.3 && c.s > 0.25) {
      if (c.h >= 30 && c.h <= 75) { hueSum += c.h; lit++; }
      else if (c.h >= 100 && c.h <= 170) green++;
      else stray++;
    }
  }
  assert.ok(lit > rw * rh * 0.3, `yellow family should dominate (${lit} px)`);
  const meanHue = hueSum / lit;
  assert.ok(meanHue > 38 && meanHue < 62, `mean hue ${meanHue.toFixed(1)} should be mustard yellow`);
  assert.ok(green > 0, 'green navigation sign must be visible down the corridor');
  assert.equal(stray, 0, `no other saturated hue allowed (${stray} px)`);
  const band = (x0, x1, y0, y1) => {
    let s = 0;
    let n = 0;
    for (let y = Math.floor(y0 * rh); y < y1 * rh; y++) {
      for (let x = Math.floor(x0 * rw); x < x1 * rw; x++) { s += luma(img, (y * rw + x) * 4); n++; }
    }
    return s / n;
  };
  const far = band(0.46, 0.54, 0.42, 0.52);
  const walls = (band(0.05, 0.2, 0.35, 0.65) + band(0.8, 0.95, 0.35, 0.65)) / 2;
  assert.ok(far < 0.5 * walls, `corridor end (${far.toFixed(2)}) must be much darker than the near walls (${walls.toFixed(2)})`);
});

test(`${ID}: blackout leaves only the emergency sign lit, then auto-exposure overshoots and settles`, () => {
  const [a, b] = BEATS.blackouts[1];
  const st = at((a + b) / 2);
  assert.equal(st.lightMaster, 0);
  const img = renderSceneRgba(st, 160, 120);
  let sum = 0;
  let green = 0;
  for (let i = 0; i < img.length; i += 4) {
    sum += luma(img, i);
    const c = hsv(img[i], img[i + 1], img[i + 2]);
    if (c.s > 0.4 && c.v > 0.2 && c.h > 100 && c.h < 170) green++;
  }
  assert.ok(sum / (160 * 120) < 0.06, 'blackout frame must be near black');
  assert.ok(green > 0, 'the green sign stays lit during a blackout');
  const lastOn = BEATS.blackouts[2][1] + 0.06;
  assert.ok(exposureGain(lastOn) > 1.3, `AE should overshoot after the lights return (${exposureGain(lastOn).toFixed(2)})`);
  assert.ok(exposureGain(lastOn + 1.5) < 1.05, 'AE should settle back within about a second and a half');
  assert.ok(Math.abs(exposureGain(1.0) - 1) < 1e-6, 'AE sits at unity gain under normal light');
});

test(`${ID}: the shadow exists only while focus is locked on it; it is gone on the second lock`, () => {
  let seen = 0;
  for (let f = 0; f < evalMod.FILM_SEC * evalMod.NATIVE_FPS; f++) {
    const st = evaluate(makeTestCtx(), {}, f, 0).styleState;
    if (st.shadow.on <= 0) continue;
    assert.ok(st.t >= BEATS.shadowFrom - 0.01 && st.t <= BEATS.shadowTo + 0.02, `shadow outside its window at t=${st.t}`);
    if (st.shadow.on > 0.99) {
      seen++;
      const dist = Math.hypot(st.pose.z - SHADOW.z, st.pose.x - st.shadow.x);
      if (st.t > 6.8 && st.t < 7.18) {
        assert.ok(Math.abs(1 / st.focus - 1 / dist) < 0.02, `focus ${st.focus.toFixed(1)} m not on the shadow at ${dist.toFixed(1)} m (t=${st.t})`);
      }
    }
  }
  assert.ok(seen >= 10, 'shadow should be held for roughly half a second');
  const relock = at(7.46);
  assert.ok(relock.focus > 20 && relock.shadow.on === 0, 'second focus lock finds nothing');
});

test(`${ID}: held breath freezes the handheld rig; after the tear the camera lies still and the OSD proves time was removed`, () => {
  assert.deepEqual(at(6.85).pose, at(7.15).pose, 'handheld must freeze while the breath is held');
  assert.notDeepEqual(at(5.0).pose, at(5.1).pose, 'handheld must move otherwise');
  const before = at(BEATS.tearFrom - 0.05);
  const after = at(BEATS.tearTo + 0.05);
  assert.equal(before.osd.clock, OSD_TEXT.clockBefore);
  assert.equal(after.osd.clock, OSD_TEXT.clockAfter);
  assert.ok(after.osd.bars < before.osd.bars, 'battery drains across the tear');
  assert.ok(at((BEATS.tearFrom + BEATS.tearTo) / 2).tear > 0.5, 'tracking tear covers the cut');
  assert.deepEqual(at(8.0).pose, at(9.0).pose, 'camera set down: static');
  assert.ok(after.pose.y < 0.3, 'camera is on the floor');
  assert.equal(at(9.5).sceneT, BEATS.batteryDieAt, 'battery death freezes the picture');
  assert.equal(at(9.9).blank, true);
  assert.equal(at(9.9).osd.rec, false);
});

test(`${ID}: tape noise changes at 30 Hz, independent of the delivery frame rate`, () => {
  for (const f of [0, 7, 100, 239]) {
    const st = evaluate(makeTestCtx(), {}, f, 0).styleState;
    assert.equal(st.tapeFrame, Math.floor((f / 24) * 30 + 1e-6));
  }
});
