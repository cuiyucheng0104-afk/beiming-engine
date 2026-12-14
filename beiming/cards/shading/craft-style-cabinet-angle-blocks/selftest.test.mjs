import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'shading.craft-style-cabinet-angle-blocks';
const FPS = evalMod.NATIVE_FPS;
const FRAMES = evalMod.DURATION_SEC * FPS;
const DEFAULTS = evalMod.evaluate(makeTestCtx(), {}, 0, 0).styleState.params;
const at = (f, params = {}) => evalMod.evaluate(makeTestCtx(), params, f, 0).styleState;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { orbitDeg: 30, tiltDeg: 36, riseStagger: 0.18, nightDepth: 0.5, vignette: 0.35, lampColor: '#FFB060' },
  invalidParams: { tiltDeg: 10 },
  frames: [12, 150, 270],
});

test(`${ID}: the projection is orthographic on every frame — verticals stay vertical, equal heights stay equal, parallels stay parallel`, () => {
  for (const params of [{}, { orbitDeg: 40, tiltDeg: 24 }, { orbitDeg: -40, tiltDeg: 42 }]) {
    for (let f = 0; f < FRAMES; f += 7) {
      const st = at(f, params);
      assert.equal(st.cam.kind, 'ortho');
      assert.equal(st.cam.tiltDeg, params.tiltDeg ?? DEFAULTS.tiltDeg, 'elevation never changes inside a film');
      assert.ok(st.cam.scale >= 60 && st.cam.scale <= 70, 'framing only pushes in a little');
      const view = compMod.makeView(st.cam, 1280, 720);
      const rise = (x, y) => {
        const a = view.pt(x, y, 0);
        const b = view.pt(x, y, 2);
        assert.ok(Math.abs(a[0] - b[0]) < 1e-9, 'a vertical edge is vertical on screen');
        return a[1] - b[1];
      };
      const h0 = rise(1, 1);
      for (const [x, y] of [[11, 2], [6, 6], [3, 10], [12, 12]]) assert.ok(Math.abs(rise(x, y) - h0) < 1e-9, 'no perspective shrink with distance');
      const d1 = [view.pt(1, 4, 0), view.pt(5, 4, 0)];
      const d2 = [view.pt(2, 10, 0.7), view.pt(6, 10, 0.7)];
      const cross = (d1[1][0] - d1[0][0]) * (d2[1][1] - d2[0][1]) - (d1[1][1] - d1[0][1]) * (d2[1][0] - d2[0][0]);
      assert.ok(Math.abs(cross) < 1e-6, 'parallel world edges stay parallel');
    }
  }
});

test(`${ID}: blocks spring up as a wave out from the harbour crossing, then stand still`, () => {
  for (const stagger of [DEFAULTS.riseStagger, 0.04, 0.2]) {
    const built = evalMod.LOTS.filter((l) => l.floors > 0);
    assert.ok(built.length >= 30, 'a town, not a handful of blocks');
    for (const lot of built) {
      const lag = evalMod.riseStart(lot, stagger) - stagger * lot.dist;
      assert.ok(lag >= evalMod.RISE_BASE && lag <= evalMod.RISE_BASE + evalMod.RISE_JITTER, `${lot.id} rises on the wave`);
      const full = lot.floors * evalMod.FLOOR_H;
      assert.equal(evalMod.lotHeight(lot, evalMod.riseStart(lot, stagger) - 0.01, stagger), 0, 'nothing before its turn');
      assert.ok(Math.abs(evalMod.lotHeight(lot, 4.2, stagger) - full) < 0.01 * full, `${lot.id} has settled by 4.2 s`);
      assert.ok(Math.abs(evalMod.lotHeight(lot, 9.9, stagger) - evalMod.lotHeight(lot, 4.6, stagger)) < 2e-3 * full, `${lot.id} never moves after settling`);
    }
    // 近处的楼不会比远处的楼晚太多：距离每远一格，平均晚 stagger 秒
    const sorted = [...built].sort((a, b) => a.dist - b.dist);
    const first = evalMod.riseStart(sorted[0], stagger);
    const last = evalMod.riseStart(sorted[sorted.length - 1], stagger);
    assert.ok(last - first >= stagger * (sorted[sorted.length - 1].dist - sorted[0].dist) - evalMod.RISE_JITTER);
  }
  let peak = 0;
  for (let s = 0; s < 1.5; s += 0.002) peak = Math.max(peak, evalMod.springRise(s));
  assert.ok(peak > 1.1 && peak < 1.25, `the spring overshoots a little (${peak.toFixed(3)})`);
  assert.equal(evalMod.springRise(0), 0);
  const drop = [0, 6, 45].map((f) => at(f).cam.drop);
  assert.ok(drop[0] > 0.9 && drop[1] < drop[0] && Math.abs(drop[2]) < 0.02, 'the slab is lifted into frame from below at the start');
});

test(`${ID}: containers drop on a fixed beat, lower boxes land before the ones stacked on them`, () => {
  evalMod.CONTAINERS.forEach((box, i) => {
    assert.ok(Math.abs(box.land - (evalMod.DROP.first + i * evalMod.DROP.beat)) < 1e-9, `${box.id} lands on its beat`);
    if (box.level > 0) {
      const below = evalMod.CONTAINERS.find((b) => b.stack === box.stack && b.level === box.level - 1);
      assert.ok(below && below.land < box.land, `${box.id} has something to land on`);
    }
  });
  assert.equal(evalMod.dropLift(-1), null);
  assert.ok(Math.abs(evalMod.dropLift(-evalMod.DROP.fall) - evalMod.DROP.height) < 1e-9, 'falls from its release height');
  for (let s = -evalMod.DROP.fall; s < 2; s += 0.005) assert.ok(evalMod.dropLift(s) >= 0, 'never sinks into the box below');
  assert.ok(evalMod.dropLift(1) < 1e-4, 'the bounce dies out');
});

test(`${ID}: three-tone blocks — top brighter than the lit side brighter than the shaded side; nothing ever goes black`, () => {
  const day = at(60);
  const view = compMod.makeView(day.cam, 1280, 720);
  const walls = [[1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0]].filter((n) => n[0] * view.eye[0] + n[1] * view.eye[1] > 0);
  assert.equal(walls.length, 2, 'two walls face the camera');
  const luma = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  for (const alb of compMod.ALL_ALBEDOS) {
    const top = luma(compMod.shadeAlbedo(alb, [0, 0, 1], day.light));
    const sides = walls.map((n) => luma(compMod.shadeAlbedo(alb, n, day.light))).sort((a, b) => b - a);
    if (luma(alb) < 0.05) continue;
    assert.ok(top > sides[0] * 1.04 && sides[0] > sides[1] * 1.12, `albedo ${alb}: ${top.toFixed(3)} / ${sides[0].toFixed(3)} / ${sides[1].toFixed(3)}`);
  }
  const normals = [[0, 0, 1], [1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0], [0.6, 0, 0.8], [0, -0.6, 0.8]];
  for (const params of [{}, { nightDepth: 0.55 }]) {
    for (let f = 0; f < FRAMES; f += 10) {
      const light = at(f, params).light;
      for (const alb of compMod.ALL_ALBEDOS) {
        for (const n of normals) assert.ok(luma(compMod.shadeAlbedo(alb, n, light)) > 0.03, `frame ${f}: albedo ${alb} goes black`);
      }
    }
  }
});

test(`${ID}: day turns to dusk turns to night; windows and street lamps only ever come on`, () => {
  let prev = { dusk: -1, night: -1, windows: 0, lamps: 0 };
  const hashes = Array.from({ length: 400 }, (_, i) => (i + 0.5) / 400);
  for (let f = 0; f < FRAMES; f++) {
    const { light } = at(f);
    assert.ok(light.dusk >= prev.dusk && light.night >= prev.night, 'time only runs forward');
    const windows = hashes.filter((h) => evalMod.windowLit(h, light.night)).length;
    const lamps = evalMod.LAMPS.filter((l) => evalMod.lampLit(l.h, light.night)).length;
    assert.ok(windows >= prev.windows && lamps >= prev.lamps, `frame ${f}: a light went out`);
    if (f / FPS < 5.9) assert.equal(windows + lamps, 0, 'no lights in daylight');
    prev = { dusk: light.dusk, night: light.night, windows, lamps };
  }
  assert.ok(prev.night > 0.999, 'the film ends at night');
  assert.ok(prev.windows / hashes.length > 0.7 && prev.windows < hashes.length, 'most windows lit, a few stay dark');
  assert.equal(prev.lamps, evalMod.LAMPS.length);
  assert.ok(at(FRAMES - 1).beam.on > 0.99 && at(100).beam.on === 0, 'the lighthouse is lit only at night');
});

test(`${ID}: carts keep to their lanes; boats stay in the basin until one sails out through the open edge`, () => {
  const { BASIN, GRID, ROAD_COL, ROAD_ROWS, CART_LANE, EDGE } = evalMod;
  for (const c of evalMod.CARTS) {
    for (let f = 0; f < FRAMES; f += 3) {
      const p = evalMod.cartPose(c, f / FPS);
      if (!p.onSlab) continue;
      assert.ok(p.x >= 0 && p.x <= GRID && p.y >= 0 && p.y <= GRID, `${c.id} on the slab`);
      if (c.axis === 'row') assert.ok(Math.abs(p.y - (ROAD_ROWS[c.road] + 0.5 + c.dir * CART_LANE)) < 1e-9, `${c.id} in lane`);
      else assert.ok(Math.abs(p.x - (ROAD_COL + 0.5 - c.dir * CART_LANE)) < 1e-9, `${c.id} in lane`);
    }
  }
  let crossed = null;
  for (let f = 0; f < FRAMES; f++) {
    const t = f / FPS;
    for (const boat of evalMod.BOATS) {
      const p = evalMod.boatPose(boat, t);
      const inside = p.x > BASIN.x0 + 0.4 && p.x < BASIN.x1 - 0.4 && p.y > BASIN.y0 + 0.4;
      if (boat.id === 'berth' || t < evalMod.DEPART) assert.ok(inside && p.y < EDGE - 0.4 && p.onWater, `${boat.id} inside the basin at ${t.toFixed(2)} s`);
      if (boat.id === 'roam' && !p.onWater && crossed === null) crossed = { t, x: p.x };
    }
  }
  assert.ok(crossed && crossed.t > evalMod.DEPART && crossed.t < evalMod.DURATION_SEC - 0.8, 'the boat leaves well before the end');
  assert.ok(crossed.x > BASIN.x0 && crossed.x < BASIN.x1, 'it leaves through the open edge of the basin');
  const speeds = [];
  for (let t = evalMod.DEPART - 0.5; t < evalMod.DURATION_SEC; t += 0.1) speeds.push(evalMod.boatPose(evalMod.BOATS[1], t).speed);
  for (let i = 1; i < speeds.length; i++) assert.ok(speeds[i] >= speeds[i - 1] - 0.03, 'sets sail without a jolt and keeps gaining way');
});

test(`${ID}: on-screen text only uses glyphs present in the repo font subsets`, () => {
  const cps = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const sets = { sans: cps('NotoSansSC-var.woff2'), latin: cps('Barlow-500.woff2') };
  for (const [font, strings] of Object.entries(compMod.SCREEN_TEXT)) {
    for (const s of strings) for (const ch of s) assert.ok(sets[font].has(ch.codePointAt(0)), `${font} glyph ${ch} missing`);
  }
  assert.ok(at(FRAMES - 1).caption > 0.99 && at(200).caption === 0, 'the title only arrives at the end');
});
