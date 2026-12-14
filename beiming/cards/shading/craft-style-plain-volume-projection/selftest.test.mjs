import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'shading.craft-style-plain-volume-projection';
const FPS = evalMod.NATIVE_FPS;
const FRAMES = evalMod.DURATION_SEC * FPS;
const at = (f, params = {}) => evalMod.evaluate(makeTestCtx(), params, f, 0).styleState;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { reachMinutes: 7, facingFloor: 0.55, grain: 0.06, accentColor: '#FF7A3C', modelTint: '#F4F2EC' },
  invalidParams: { reachMinutes: 2 },
  frames: [20, 110, 200],
});

test(`${ID}: with the projector off the model is plain white (no data colour in the material)`, () => {
  const st = at(12);
  assert.equal(st.proj, 0, 'projector is dark in the gallery-light opening');
  assert.ok(st.house > 0.99);
  const W = 96;
  const H = 54;
  const { rgba } = compMod.renderModelRgba(st, W, H, { ss: 1 });
  let lit = 0;
  for (let i = 0; i < W * H; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    if (r + g + b < 3 * 120) continue;
    lit++;
    assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 14, `pixel ${i} is tinted (${r},${g},${b})`);
  }
  assert.ok(lit > W * H * 0.2, 'the white model fills a good part of the opening frame');
});

test(`${ID}: projected light falls off with facing and never drops below the floor`, () => {
  const p = [0.1, 0.005, -0.1];
  const floor = 0.36;
  const roof = compMod.facingGain([0, 1, 0], p, floor);
  const south = compMod.facingGain([0, 0, 1], p, floor);
  const north = compMod.facingGain([0, 0, -1], p, floor);
  assert.ok(roof > south && south > north, 'surfaces facing the projector receive more light');
  assert.ok(roof <= 1 + 1e-9);
  assert.equal(north, floor, 'a wall turned away still gets the floor value');
  assert.ok(compMod.facingGain([0, 0, -1], p, 0.6) > north, 'the floor parameter lifts turned-away walls');
});

test(`${ID}: the throw stops just past the plate`, () => {
  const { hx, hz } = evalMod.PLATE;
  assert.equal(compMod.throwMask(0, 0), 1);
  assert.equal(compMod.throwMask(hx - 0.01, hz - 0.01), 1);
  assert.ok(compMod.throwMask(hx + 0.045, 0) > 0, 'a little light reaches onto the plinth');
  assert.equal(compMod.throwMask(hx + 0.08, 0), 0);
  assert.equal(compMod.throwMask(0, -(hz + 0.08)), 0);
});

test(`${ID}: every number on screen comes from the same buildings`, () => {
  for (const minutes of [3, 5, 8]) {
    const town = evalMod.portTown(minutes);
    const { buildings, stats } = town;
    const reachM = minutes * evalMod.WALK_M_PER_MIN;
    const inside = buildings.filter((b) => b.distM <= reachM).length;
    assert.equal(stats.inReach, inside);
    assert.equal(stats.pct, Math.round((100 * inside) / buildings.length));
    assert.equal(stats.count, buildings.length);
    const farthest = Math.max(...buildings.map((b) => b.distM));
    assert.equal(buildings[town.far].distM, farthest);
    assert.equal(stats.farM, Math.round(farthest / 10) * 10);
    assert.equal(stats.farMin, Math.round(farthest / evalMod.WALK_M_PER_MIN));
    assert.equal(buildings[town.bell].kind, 'bell');
    assert.equal(stats.bellM, stats.tallestM, 'the bell tower is the tallest building');
    assert.ok(buildings.filter((b) => b.topM === stats.tallestM).length === 1);
  }
  const top = at(Math.round(evalMod.T.pin * FPS) + 2);
  assert.equal(top.level.readingM, evalMod.portTown(5).stats.tallestM, 'the climbing reading lands on the tallest roof');
  const end = at(FRAMES - 1);
  const s = evalMod.portTown(5).stats;
  assert.equal(end.reach.pct, s.pct);
  assert.equal(end.reach.popped, s.inReach);
  assert.equal(end.reach.minutes, 5);
  assert.equal(end.trace.lengthM, s.farM);
});

test(`${ID}: buildings switch on in order of distance, and none outside the reach ever does`, () => {
  const town = evalMod.portTown(5);
  const lit = town.buildings.map((b) => ({ d: b.distM, t: town.onT[b.id] }));
  for (const b of lit) {
    if (b.d <= town.reachM) assert.ok(b.t >= evalMod.T.reach0 && b.t <= evalMod.T.reach1 + 1e-9);
    else assert.equal(b.t, Infinity);
  }
  const ordered = lit.filter((b) => Number.isFinite(b.t)).sort((a, b) => a.d - b.d);
  for (let i = 1; i < ordered.length; i++) assert.ok(ordered[i].t >= ordered[i - 1].t, 'nearer buildings light first');
  let prev = -1;
  for (let f = 0; f < FRAMES; f++) {
    const st = at(f);
    assert.ok(st.reach.popped >= prev, 'the lit count never goes back');
    prev = st.reach.popped;
    const front = st.reach.frontM;
    const shouldBe = town.buildings.filter((b) => b.distM <= town.reachM && town.onT[b.id] <= st.t).length;
    assert.equal(st.reach.popped, shouldBe, `frame ${f}`);
    assert.ok(front <= town.reachM + 1e-9);
  }
});

test(`${ID}: house lights cut fast, the lamp strikes after the cut, at most two data palettes at once`, () => {
  const { T } = evalMod;
  assert.ok(T.relayEnd - T.relay <= 0.3, 'house lights go out within 0.3 s');
  assert.ok(T.strike >= T.relayEnd, 'the lamp strikes only after the room is dark');
  for (let f = 0; f < FRAMES; f++) {
    const st = at(f);
    if (st.proj > 0) assert.ok(st.house < 0.02, `frame ${f}: projection over gallery light`);
    const palettes = (st.level.on > 0.01 ? 1 : 0) + (st.reach.on > 0.01 ? 1 : 0);
    assert.ok(palettes <= 2);
  }
  // 节拍：关键起落都落在 96 拍每分的拍点（一拍 15 帧）上
  for (const key of ['relay', 'strike', 'pin', 'reach0', 'reach1', 'trace1']) {
    const frames = T[key] * FPS;
    assert.ok(Math.abs(frames / 15 - Math.round(frames / 15)) < 1e-9, `${key} sits on a beat`);
  }
});

test(`${ID}: the camera never stops and the model never moves`, () => {
  let prev = at(0).cam.eye;
  for (let f = 1; f < FRAMES; f++) {
    const eye = at(f).cam.eye;
    const step = Math.hypot(eye[0] - prev[0], eye[1] - prev[1], eye[2] - prev[2]);
    assert.ok(step > 1e-4, `camera held still at frame ${f}`);
    prev = eye;
  }
  const a = JSON.stringify(evalMod.portTown(5).buildings.map((b) => b.parts));
  at(150);
  assert.equal(JSON.stringify(evalMod.portTown(5).buildings.map((b) => b.parts)), a);
});

test(`${ID}: on-screen text only uses glyphs present in the repo font subsets`, () => {
  const cps = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const sets = {
    sans: cps('NotoSansSC-var.woff2'),
    latin: cps('Barlow-300.woff2'),
    brush: cps('MaShanZheng-400.woff2'),
  };
  for (const w of ['Barlow-400.woff2', 'Barlow-500.woff2']) {
    for (const cp of sets.latin) assert.ok(cps(w).has(cp), `${w} matches Barlow-300 coverage`);
  }
  for (const [font, strings] of Object.entries(compMod.SCREEN_TEXT)) {
    for (const s of strings) for (const ch of s) assert.ok(sets[font].has(ch.codePointAt(0)), `${font} glyph ${ch} missing`);
  }
  const s = evalMod.portTown(5).stats;
  const numbers = [s.count, s.inReach, s.pct, s.bellM, s.farM, s.farMin, 1234567890].map(compMod.formatInt);
  for (const n of numbers) for (const ch of n) assert.ok(sets.latin.has(ch.codePointAt(0)), `number glyph ${ch} missing`);
});
