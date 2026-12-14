import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = evalMod.CARD_ID;
const { MARKS, OSD, RIPPLE_SPEED, TITLE, WORLD, evaluate } = evalMod;
const { DOT_GLYPHS, cameraRig, paintBackdrop, ridgeHeight, stageList, sunCover, swellHeight, tapePass } = compMod;
const at = (t, params = {}) => evaluate(makeTestCtx(), params, Math.round(t * evalMod.NATIVE_FPS), 0).styleState;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { gridColor: '#FF8A2A', peakColor: '#B8FF5A', cruiseSpeed: 11, sunBands: 10, tapeWear: 0.95 },
  invalidParams: { sunBands: 2.5 },
  frames: [20, 140, 260],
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

function subsetText(file) {
  const lic = fs.readFileSync(new URL('../../../../fonts/LICENSE.md', import.meta.url), 'utf8');
  const esc = file.replace(/[.]/g, '\\.');
  const m = lic.match(new RegExp(`\\| \`${esc}\` \\| \`family=[^\`]*\` \\| \`([^\`]*)\` \\|`));
  assert.ok(m, `subset text list for ${file} not found in fonts/LICENSE.md`);
  return new Set([...m[1]]);
}

test(`${ID}: title glyphs are in the repo brush and sans subsets; canvas fonts name only those families`, () => {
  const brush = subsetText('MaShanZheng-400.woff2');
  const sans = subsetText('NotoSansSC-var.woff2');
  for (const ch of TITLE.main) assert.ok(brush.has(ch), `"${ch}" is not in the Ma Shan Zheng subset`);
  for (const ch of TITLE.sub) assert.ok(sans.has(ch), `"${ch}" is not in the Noto Sans SC subset`);
  const src = fs.readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  const fonts = [...src.matchAll(/\.font = `([^`]+)`/g)].map((x) => x[1]);
  assert.equal(fonts.length, 2);
  for (const f of fonts) assert.match(f, /^\d{3} \$\{[^}]+\}px "(MaShanZheng|NotoSansSC)"$/, `canvas font must be a repo subset with no fallback list: ${f}`);
});

test(`${ID}: every on-screen-display character has a 5x7 dot glyph in the card`, () => {
  const st = at(4);
  for (const s of [OSD.play, OSD.speed, OSD.date, st.osd.counter, at(9.9).osd.counter]) {
    for (const ch of s) assert.ok(DOT_GLYPHS.has(ch), `dot glyph missing for "${ch}" in "${s}"`);
  }
  for (const [ch, rows] of DOT_GLYPHS) {
    assert.equal(rows.length, 7, `glyph ${ch} must be 7 rows`);
    for (const row of rows) assert.equal(row.length, 5, `glyph ${ch} must be 5 columns`);
  }
});

test(`${ID}: sun bands cut only the lower half and widen toward the bottom`, () => {
  const sun = at(2).sun;
  const pix = 0.002;
  const gaps = [];
  let run = 0;
  let solidAbove = true;
  for (let s = -0.98; s < 0.98; s += 0.001) {
    const c = sunCover(Math.abs(s), s, sun, pix);
    if (s < -0.06 && c < 0.99) solidAbove = false;
    if (c < 0.5) run++;
    else if (run > 0) { gaps.push(run); run = 0; }
  }
  assert.ok(solidAbove, 'upper half of the sun must be solid');
  assert.ok(gaps.length >= sun.bands - 1, `expected about ${sun.bands} cuts, got ${gaps.length}`);
  for (let i = 1; i < gaps.length; i++) assert.ok(gaps[i] >= gaps[i - 1], `cut ${i} (${gaps[i]}) narrower than the one above (${gaps[i - 1]})`);
  assert.ok(gaps[gaps.length - 1] > 3 * gaps[0], 'bottom cut must be much wider than the first sliver');
  const later = at(8).sun;
  assert.ok(later.elev < sun.elev, 'the sun keeps sinking');
});

test(`${ID}: sky darkens from horizon to zenith, the sun is the brightest thing, and nothing is green`, () => {
  const w = 160;
  const h = 90;
  const st = at(1.2);
  const img = paintBackdrop(st, w, h);
  const rig = cameraRig(st, w, h);
  const hor = rig.project(rig.eye[0], rig.eye[1], rig.eye[2] - 1e5);
  const hy = Math.round(hor.y);
  const rowMean = (y) => {
    let s = 0;
    for (let x = 0; x < 30; x++) s += luma(img, (y * w + x) * 4);
    return s / 30;
  };
  assert.ok(rowMean(hy - 3) > rowMean(Math.round(hy * 0.5)) && rowMean(Math.round(hy * 0.5)) > rowMean(2), 'sky must darken upward away from the sun');
  assert.ok(rowMean(hy - 3) > rowMean(h - 3), 'sea near the camera is darker than the horizon glow');
  const sunPt = rig.project(rig.eye[0], rig.eye[1] + 1e5 * Math.tan(st.sun.elev + 0.4 * st.sun.radius), rig.eye[2] - 1e5);
  const si = (Math.round(sunPt.y) * w + Math.round(sunPt.x)) * 4;
  let maxSky = 0;
  for (let x = 0; x < 20; x++) maxSky = Math.max(maxSky, luma(img, (2 * w + x) * 4));
  assert.ok(luma(img, si) > 0.7 && luma(img, si) > 3 * maxSky, 'sun crown is the brightest part of the sky');
  let green = 0;
  for (let i = 0; i < img.length; i += 4) {
    const c = hsv(img[i], img[i + 1], img[i + 2]);
    if (c.s > 0.25 && c.v > 0.15 && c.h > 75 && c.h < 165) green++;
  }
  assert.equal(green, 0, 'no green anywhere in the sky and sea');
});

test(`${ID}: strait stays flat, ridges rise beside it, and sea lines converge on the horizon vanishing point`, () => {
  for (let z = -200; z <= 0; z += 7) {
    for (let x = -WORLD.strait; x <= WORLD.strait; x += 2.5) assert.equal(ridgeHeight(x, z), 0);
  }
  let peak = 0;
  for (let z = -200; z <= 0; z += 3) peak = Math.max(peak, ridgeHeight(30, z), ridgeHeight(-34, z));
  assert.ok(peak > 6, `ridges should climb well above the eye (${peak.toFixed(1)})`);
  const st = at(2);
  const rig = cameraRig({ ...st, camera: { ...st.camera, roll: 0, yaw: 0, x: 0 } }, 1280, 720);
  const vp = rig.project(0, rig.eye[1], rig.eye[2] - 1e6);
  for (const x of [-10, -4, 6, 10]) {
    const a = rig.project(x, 0, rig.eye[2] - 5);
    const b = rig.project(x, 0, rig.eye[2] - 20);
    const yAtVp = a.y + ((b.y - a.y) * (vp.x - a.x)) / (b.x - a.x || 1e-9);
    if (x !== 0) assert.ok(Math.abs(yAtVp - vp.y) < 1, `line x=${x} misses the vanishing point by ${Math.abs(yAtVp - vp.y).toFixed(2)} px`);
  }
});

test(`${ID}: the far-to-near draw list is ordered by depth and holds the kun only while airborne`, () => {
  for (const t of [1, 4.8, 6.2]) {
    const st = at(t);
    const list = stageList(st, cameraRig(st, 640, 360));
    for (let i = 1; i < list.length; i++) assert.ok(list[i].depth <= list[i - 1].depth, `draw list out of order at t=${t}`);
    assert.equal(list.some((it) => it.kind === 'kun'), st.kun.airborne, `kun presence wrong at t=${t}`);
    assert.ok(list.some((it) => it.kind === 'ridge') && list.some((it) => it.kind === 'beacon'));
  }
});

test(`${ID}: at its apex the kun crosses inside the sun disc; before the breach and after the plunge it is underwater`, () => {
  const apex = at((MARKS.breach + MARKS.plunge) / 2);
  const rig = cameraRig(apex, 1280, 720);
  const k = rig.project(apex.kun.x, apex.kun.y, apex.kun.z);
  const far = 1e5;
  const sc = rig.project(rig.eye[0], rig.eye[1] + far * Math.tan(apex.sun.elev), rig.eye[2] - far);
  const rpx = (rig.focal * 720 * 0.5) * Math.tan(apex.sun.radius);
  assert.ok(Math.hypot(k.x - sc.x, k.y - sc.y) < 0.8 * rpx, 'kun centre must sit inside the sun disc at the apex');
  for (const t of [MARKS.breach - 0.2, MARKS.plunge + 0.2]) {
    const st = at(t);
    assert.equal(st.kun.airborne, false);
  }
  const mid = at(4.4).kun;
  assert.ok(mid.airborne && mid.y > 0, 'kun is above water during the leap');
});

test(`${ID}: ripples appear only after the plunge and their front travels at the water speed`, () => {
  const before = at(MARKS.breach - 0.1);
  assert.equal(before.ripples.length, 0);
  for (let x = -10; x <= 10; x += 1) assert.equal(swellHeight(x, before.kun.exit[2] + 20, before), 0);
  const st = at(MARKS.plunge + 1);
  const src = st.ripples.find((r) => r.t0 === MARKS.plunge);
  assert.ok(src, 'plunge ripple source missing');
  const tau = st.t - MARKS.plunge;
  let best = 0;
  let bestR = 0;
  for (let r = 0; r < 40; r += 0.25) {
    const v = Math.abs(swellHeight(src.x, src.z + r, { ...st, ripples: [src] }));
    if (v > best) { best = v; bestR = r; }
  }
  assert.ok(best > 0.1, 'visible ripple');
  assert.ok(Math.abs(bestR - RIPPLE_SPEED * tau) < 3, `wave front at ${bestR} should be near ${(RIPPLE_SPEED * tau).toFixed(1)}`);
});

test(`${ID}: tape pass darkens alternate scan lines and smears chroma only to the right`, () => {
  const W = 120;
  const H = 40;
  const st = at(2.2);
  const prm = { ...st.params, tapeWear: 0 };
  const gray = new Uint8ClampedArray(W * H * 4).fill(128);
  const out = tapePass(gray, W, H, { ...st, tape: { ...st.tape, bandY: -1 } }, prm);
  let even = 0;
  let odd = 0;
  for (let y = 8; y < 32; y++) {
    for (let x = 30; x < 90; x++) {
      if (y % 2) odd += luma(out, (y * W + x) * 4);
      else even += luma(out, (y * W + x) * 4);
    }
  }
  assert.ok(odd < 0.9 * even, `odd scan lines (${odd.toFixed(1)}) must be darker than even ones (${even.toFixed(1)})`);
  const bar = new Uint8ClampedArray(gray);
  for (let y = 0; y < H; y++) {
    for (let x = 58; x < 62; x++) {
      const i = (y * W + x) * 4;
      bar[i] = 230; bar[i + 1] = 30; bar[i + 2] = 30;
    }
  }
  const smeared = tapePass(bar, W, H, { ...st, tape: { ...st.tape, bandY: -1 } }, prm);
  let rightRed = 0;
  let leftRed = 0;
  for (let y = 10; y < 30; y++) {
    const ir = (y * W + 64) * 4;
    const il = (y * W + 55) * 4;
    rightRed += smeared[ir] - smeared[ir + 1];
    leftRed += smeared[il] - smeared[il + 1];
  }
  assert.ok(rightRed > 4 * Math.max(1, leftRed), `chroma must trail right (right ${rightRed}, left ${leftRed})`);
});

test(`${ID}: tape noise changes at 30 Hz and the frame clock is native 30 fps`, () => {
  assert.equal(evalMod.NATIVE_FPS, 30);
  for (const f of [0, 7, 100, 299]) {
    const st = evaluate(makeTestCtx(), {}, f, 0).styleState;
    assert.equal(st.tape.frame, f);
  }
  assert.ok(at(MARKS.plunge + 0.03).tape.tear > 0.5, 'tracking tear covers the plunge');
  assert.equal(at(3).tape.tear, 0);
});
