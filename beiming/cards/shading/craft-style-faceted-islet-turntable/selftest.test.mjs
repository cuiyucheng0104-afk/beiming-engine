import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'shading.craft-style-faceted-islet-turntable';
const FPS = evalMod.NATIVE_FPS;
const FRAMES = evalMod.DURATION_SEC * FPS;
const DEFAULTS = evalMod.evaluate(makeTestCtx(), {}, 0, 0).styleState.params;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { turnRate: 15, facetJitter: 0.08, tiltShiftPx: 4, gradeSaturation: 1.2, seaColor: '#3A7FB0', lampColor: '#FFB060' },
  invalidParams: { tiltShiftPx: -1 },
  frames: [12, 108, 218],
});

test(`${ID}: every arrival sits on the sixteenth-note grid, one piece per slot, each with a pentatonic pitch`, () => {
  const slots = new Set();
  for (const e of evalMod.EVENTS) {
    assert.ok(Number.isInteger(e.slot), `${e.id} slot is an integer`);
    assert.ok(Math.abs(e.t - e.slot * evalMod.SLOT_SEC) < 1e-9, `${e.id} lands exactly on its slot`);
    assert.ok(!slots.has(e.slot), `slot ${e.slot} holds more than one piece`);
    slots.add(e.slot);
    assert.ok([0, 2, 4, 7, 9].includes(((e.note % 12) + 12) % 12), `${e.id} note ${e.note} is off the pentatonic scale`);
    assert.ok(e.t > 0 && e.t < evalMod.DURATION_SEC, `${e.id} lands inside the film`);
  }
  // 加速靠加密度：内圈八分音符、外圈十六分音符
  const gaps = (ring) => {
    const s = evalMod.CELLS.filter((c) => c.ring === ring).map((c) => c.slot).sort((a, b) => a - b);
    return s.slice(1).map((v, i) => v - s[i]);
  };
  assert.ok(gaps(1).every((g) => g === 2), 'inner ring rises on eighth notes');
  assert.ok([...gaps(2)].every((g) => g >= 1), 'outer ring rises on sixteenth notes');
  assert.ok(evalMod.CELLS.filter((c) => c.ring >= 2).map((c) => c.slot).sort((a, b) => a - b).slice(1).every((v, i, arr) => i === 0 || v - arr[i - 1] === 1), 'outer cells fill consecutive sixteenths');
});

test(`${ID}: a cell has risen before anything lands on it, floors stack in order, lights come after their house`, () => {
  for (const p of evalMod.PROPS) {
    if (!p.cell) continue;
    const cell = evalMod.cellByKey(p.cell);
    assert.ok(cell, `${p.id} sits on a known cell`);
    assert.ok(cell.te < p.start, `${p.id} starts after its cell has surfaced`);
  }
  for (const hid of Object.keys(evalMod.HOUSES)) {
    const parts = evalMod.PROPS.filter((p) => p.house === hid);
    const floors = parts.filter((p) => p.kind === 'floor').sort((a, b) => a.level - b.level);
    const roof = parts.find((p) => p.kind === 'roof');
    for (let i = 1; i < floors.length; i++) assert.ok(floors[i].te > floors[i - 1].te);
    assert.ok(roof.te > floors[floors.length - 1].te, 'roof lands last');
    const light = evalMod.LIGHTS.find((l) => l.target === hid);
    assert.ok(light.te > roof.te, 'windows light only on a finished house');
  }
  for (const l of evalMod.LIGHTS) {
    const sun = evalMod.sunDirection(evalMod.clockMinutes(l.te));
    assert.ok(sun[1] < 0.06, `${l.id} lights at dusk, not in daylight`);
  }
});

test(`${ID}: arrival curves settle at rest; the stack squash keeps volume; pops overshoot about a fifth`, () => {
  const lead = evalMod.springLead();
  assert.ok(Math.abs(evalMod.springOffset(lead, 1.5)) < 1e-9, 'rise reaches its rest height at the event time');
  assert.ok(Math.abs(evalMod.springOffset(0, 1.5) + 1.5) < 1e-12, 'rise starts fully under water');
  let peak = 0;
  for (let s = lead; s < 3; s += 0.002) peak = Math.max(peak, evalMod.springOffset(s, 1));
  assert.ok(peak > 0.08 && peak < 0.25, `rise overshoots a little (${peak.toFixed(3)})`);
  assert.ok(Math.abs(evalMod.springOffset(3, 1.5)) < 0.002, 'rise has settled within three seconds');
  for (let s = -0.2; s < 1.5; s += 0.01) {
    const pose = evalMod.stackPose(s);
    assert.ok(Math.abs(pose.sxz * pose.sxz * pose.sy - 1) < 1e-9, 'squash and stretch preserve volume');
    assert.ok(pose.lift >= 0, 'a stacked piece never sinks below its seat');
  }
  assert.equal(evalMod.stackPose(-1), null);
  assert.ok(Math.abs(evalMod.stackPose(2).lift) < 1e-6 && Math.abs(evalMod.stackPose(2).sy - 1) < 1e-6, 'stack settles');
  let popPeak = 0;
  for (let s = 0; s < 1; s += 0.001) popPeak = Math.max(popPeak, evalMod.popScale(s));
  assert.ok(popPeak > 1.15 && popPeak < 1.3, `pop overshoot ${popPeak.toFixed(3)}`);
  assert.ok(Math.abs(evalMod.popScale(evalMod.popLead) - 1) < 1e-9, 'pop first reaches full size at the event time');
  assert.ok(Math.abs(evalMod.popScale(2) - 1) < 1e-4, 'pop settles');
});

test(`${ID}: the projection is orthographic on every frame and the turntable turns at a constant rate`, () => {
  const ctx = makeTestCtx();
  for (const rate of [DEFAULTS.turnRate, 15]) {
    let prev = null;
    for (let f = 0; f < FRAMES; f++) {
      const cam = evalMod.evaluate(ctx, { turnRate: rate }, f, 0).styleState.cam;
      assert.equal(cam.kind, 'ortho');
      assert.ok(cam.elDeg >= 20 && cam.elDeg <= 50, 'elevation stays in the isometric band');
      assert.ok(cam.frustumH >= 4 && cam.frustumH <= 20);
      if (prev) assert.ok(Math.abs((prev.azDeg - cam.azDeg) - rate / FPS) < 1e-9, `frame ${f}: constant angular speed`);
      prev = cam;
    }
  }
});

test(`${ID}: light is the clock — the sun peaks at noon, and the gnomon's shadow then points due north and is shortest`, () => {
  let prevMin = -Infinity;
  let best = { up: -2, f: -1 };
  for (let f = 0; f < FRAMES; f++) {
    const t = f / FPS;
    const m = evalMod.clockMinutes(t);
    assert.ok(m >= prevMin, 'clock never runs backwards');
    prevMin = m;
    const up = evalMod.sunDirection(m)[1];
    if (up > best.up) best = { up, f };
  }
  const noon = evalMod.clockMinutes(best.f / FPS);
  assert.ok(Math.abs(noon - 720) < 4, `sun is highest at noon (got ${noon.toFixed(1)} min)`);
  const sh = evalMod.gnomonShadow(noon);
  assert.ok(sh.dz < 0 && Math.abs(sh.dx) < 0.05 * sh.len, 'noon shadow points north along the ruler');
  assert.ok(sh.len < evalMod.GNOMON.rulerSouth - evalMod.GNOMON.rulerNorth, 'noon shadow falls on the ruler');
  for (let f = 0; f < FRAMES; f++) {
    const other = evalMod.gnomonShadow(evalMod.clockMinutes(f / FPS));
    if (other) assert.ok(other.len >= sh.len - 1e-9, 'noon shadow is the shortest of the day');
  }
  const first = evalMod.evaluate(makeTestCtx(), {}, 0, 0).styleState.light;
  const last = evalMod.evaluate(makeTestCtx(), {}, FRAMES - 1, 0).styleState.light;
  assert.ok(first.night < 0.5 && last.night > 0.9, 'the film runs from dawn into night');
});

test(`${ID}: no facet goes black at any hour (shadow and seams are the only darks)`, () => {
  const ctx = makeTestCtx();
  const normals = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    for (const ny of [0, 0.4, 0.8, 1]) {
      const h = Math.sqrt(1 - ny * ny);
      normals.push([Math.cos(a) * h, ny, Math.sin(a) * h]);
    }
  }
  for (let f = 0; f < FRAMES; f += 6) {
    const light = evalMod.evaluate(ctx, {}, f, 0).styleState.light;
    for (const alb of compMod.ALL_ALBEDOS) {
      for (const n of normals) {
        const [r, g, b] = compMod.shadeFacet(alb, n, light);
        const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        assert.ok(luma > 0.03, `frame ${f}: albedo ${alb} goes black (${luma.toFixed(3)})`);
      }
    }
  }
});

test(`${ID}: windows light one by one in their scheduled order and stay lit`, () => {
  const ctx = makeTestCtx();
  const order = evalMod.LIGHTS.map((l) => l.target);
  let prevCount = 0;
  for (let f = 0; f < FRAMES; f++) {
    const lit = evalMod.evaluate(ctx, {}, f, 0).styleState.lit;
    const on = order.filter((k) => lit[k] >= 1);
    assert.deepEqual(on, order.slice(0, on.length), `frame ${f}: lamps follow the schedule`);
    assert.ok(on.length >= prevCount, 'a lit window never goes out');
    prevCount = on.length;
  }
  assert.equal(prevCount, order.length);
});

test(`${ID}: on-screen text only uses glyphs present in the repo font subsets`, () => {
  const cps = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const sets = { latin: cps('Barlow-500.woff2'), brush: cps('MaShanZheng-400.woff2') };
  for (const [font, strings] of Object.entries(compMod.SCREEN_TEXT)) {
    for (const s of strings) for (const ch of s) assert.ok(sets[font].has(ch.codePointAt(0)), `${font} glyph ${ch} missing`);
  }
  for (const g of evalMod.TITLE_GLYPHS) assert.ok(sets.brush.has(g.ch.codePointAt(0)), `title glyph ${g.ch} missing`);
  const ctx = makeTestCtx();
  for (let f = 0; f < FRAMES; f += 3) {
    const text = evalMod.evaluate(ctx, {}, f, 0).styleState.clock;
    assert.match(text, /^[0-9]{2}:[0-9]0$/);
    for (const ch of text) assert.ok(sets.latin.has(ch.codePointAt(0)), `clock glyph ${ch} missing`);
  }
});
