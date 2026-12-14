import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'shading.craft-style-soft-studio-matte';
const FPS = evalMod.NATIVE_FPS;
const FRAMES = evalMod.DURATION_SEC * FPS;
const at = (f, params = {}) => evalMod.evaluate(makeTestCtx(), params, f, 0).styleState;
const luma = (rgba, i) => (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { keySoftness: 0.34, aperture: 1.8, sheen: 0.9, cycColor: '#CFE3EE', vignette: 0.5, grain: 0.04 },
  invalidParams: { keySoftness: 0.9 },
  frames: [20, 140, 260],
});

test(`${ID}: every landing sits on the 100 BPM beat grid at 30 fps and touches down on that exact frame`, () => {
  const { BEAT_SEC } = evalMod;
  for (const { id, t } of evalMod.LANDINGS) {
    assert.ok(Math.abs(t / BEAT_SEC - Math.round(t / BEAT_SEC)) < 1e-9, `${id} must land on a beat`);
    assert.ok(Math.abs(t * FPS - Math.round(t * FPS)) < 1e-9, `${id} must land on a whole frame`);
  }
  const land = evalMod.LANDINGS[0].t;
  const pose = (dt) => evalMod.bouncePose(land + dt, land, 3.6, 0.34, 0.22);
  assert.ok(pose(-1 / FPS).lift > 0.1, 'still falling one frame before the beat');
  assert.equal(pose(0).lift, 0, 'on the ground exactly on the beat');
  assert.ok(pose(1 / FPS).lift === 0 && pose(1 / FPS).sy < 0.85, 'pressed flat against the ground right after impact');
  const pearlLand = Math.round(evalMod.LANDINGS.find((l) => l.id === 'pearl').t * FPS);
  assert.ok(Math.abs(at(pearlLand).pearl.c[1] - (evalMod.PODIUM.h + evalMod.PEARL.r)) < 1e-9, 'the pearl rests on the podium on its beat');
  assert.ok(at(pearlLand - 1).pearl.c[1] > evalMod.PODIUM.h + evalMod.PEARL.r + 0.05, 'and is still in the air a frame earlier');
});

test(`${ID}: squash keeps volume and the stacked tower never gaps or interpenetrates once settled`, () => {
  let sawSquash = false;
  for (let f = 0; f < FRAMES; f++) {
    const st = at(f);
    for (const p of [...st.tower, ...st.buoys]) {
      assert.ok(Math.abs(p.sy * p.sxz * p.sxz - 1) < 1e-9, `frame ${f}: ${p.id} changed volume`);
      if (p.sy < 0.85) sawSquash = true;
    }
  }
  assert.ok(sawSquash, 'somewhere in the film a body is visibly squashed');
  const settled = at(Math.round(3.3 * FPS));
  let top = evalMod.PODIUM.h;
  for (const p of settled.tower) {
    assert.ok(Math.abs(p.bottom - top) < 1e-9, `${p.id} sits on what is below it`);
    top = p.bottom + p.h * p.sy;
  }
  assert.ok(Math.abs(settled.lamp.c[1] - evalMod.LAMP.r - top) < 1e-9, 'the glass lamp sits on the crown');
});

test(`${ID}: a bigger softbox gives a wider penumbra, but the shadow core stays dark`, () => {
  const KEY_H = Math.hypot(0.6, 0.22);
  const sx = -0.6 / KEY_H, sz = -0.22 / KEY_H;
  const c = [sx * 0.6, evalMod.PODIUM.h + 0.002, sz * 0.6];
  const a = [c[0] + sz * 0.9, c[1], c[2] - sx * 0.9];
  const b = [c[0] - sz * 0.9, c[1], c[2] + sx * 0.9];
  const settledFrame = Math.round(3.3 * FPS);
  const line = (keySoftness) => compMod.keyShadowLine(at(settledFrame, { keySoftness }), a, b, 61);
  const halfLit = (vals) => vals.filter((v) => v > 0.05 && v < 0.95).length;
  const hard = line(0.08);
  const base = line(0.2);
  const soft = line(0.4);
  assert.ok(Math.min(...base) < 0.25, `the tower casts a real shadow (darkest ${Math.min(...base).toFixed(3)})`);
  assert.ok(base[0] > 0.95 && base[base.length - 1] > 0.95, 'both ends of the line are in full light');
  assert.ok(halfLit(hard) < halfLit(base) && halfLit(base) < halfLit(soft),
    `penumbra samples must grow with softness (${halfLit(hard)} < ${halfLit(base)} < ${halfLit(soft)})`);
});

test(`${ID}: high-key pastel studio with a seamless cove: bright, soft colour, no horizon line`, () => {
  const W = 192;
  const H = 108;
  const rgba = compMod.renderFrameRgba(at(15), W, H);
  let sum = 0;
  let dark = 0;
  let chroma = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const l = luma(rgba, i);
    sum += l;
    if (l < 0.2) dark++;
    chroma += (Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) - Math.min(rgba[i], rgba[i + 1], rgba[i + 2])) / 255;
  }
  const n = W * H;
  assert.ok(sum / n > 0.72, `the studio must read high-key (mean luma ${(sum / n).toFixed(3)})`);
  assert.ok(dark / n < 0.005, `almost no deep shadows (${dark} dark px)`);
  assert.ok(chroma / n > 0.05 && chroma / n < 0.3, `pastel, not grey and not candy-loud (mean chroma ${(chroma / n).toFixed(3)})`);
  for (const x of [Math.round(W * 0.05), Math.round(W * 0.95)]) {
    let jump = 0;
    for (let y = 1; y < H; y++) jump = Math.max(jump, Math.abs(luma(rgba, (y * W + x) * 4) - luma(rgba, ((y - 1) * W + x) * 4)));
    assert.ok(jump < 0.03, `column ${x} crosses floor, cove and wall without a seam (largest step ${jump.toFixed(3)})`);
  }
});

test(`${ID}: the lamp glows warm only after its beat`, () => {
  const onFrame = Math.round(evalMod.LAMP.onBeat * evalMod.BEAT_SEC * FPS);
  for (let f = 0; f < onFrame; f++) assert.equal(at(f).lamp.glow, 0, `frame ${f} must be dark`);
  for (let f = onFrame + 7; f < FRAMES; f++) assert.ok(at(f).lamp.glow > 0.8, `frame ${f} must be lit`);
  const warm = (f) => {
    const { hdr } = compMod.renderHdr(at(f), 192, 108);
    let n = 0;
    for (let i = 0; i < hdr.length; i += 3) if (hdr[i] > 2 && hdr[i + 1] > 1.3 && hdr[i] > 1.6 * hdr[i + 2]) n++;
    return n;
  };
  assert.equal(warm(onFrame - 16), 0, 'no warm glow before the lamp beat');
  assert.ok(warm(onFrame + 24) > 6, `the lamp core glows warm after its beat (${warm(onFrame + 24)} px)`);
});

test(`${ID}: on-screen text only uses glyphs present in the repo font subsets`, () => {
  const cps = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const sets = { sans: cps('NotoSansSC-var.woff2'), latin: cps('Barlow-500.woff2') };
  for (const [font, strings] of Object.entries(compMod.SCREEN_TEXT)) {
    for (const s of strings) for (const ch of s) assert.ok(sets[font].has(ch.codePointAt(0)), `${font} glyph ${ch} missing`);
  }
  const shown = at(FRAMES - 1).text;
  assert.equal(shown.chars.map((c) => c.ch).join(''), compMod.SCREEN_TEXT.sans.join(''));
  assert.equal(shown.subtitle, compMod.SCREEN_TEXT.latin.join(''));
});
