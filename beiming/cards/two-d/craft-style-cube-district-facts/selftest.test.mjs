import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'two-d.craft-style-cube-district-facts';
const FPS = evalMod.NATIVE_FPS;
const FRAMES = evalMod.DURATION_SEC * FPS;
const W = 1280;
const H = 720;
const states = Array.from({ length: FRAMES }, (_, f) => evalMod.evaluate(makeTestCtx(), {}, f, 0).styleState);
const plan = evalMod.harborPlan();

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { focusDepth: 0.6, haloPx: 6.5, grain: 0.045, subjectColor: '#D98A2B', dataColor: '#A8343A' },
  invalidParams: { focusDepth: 0.1 },
  frames: [12, 120, 200],
});

test(`${ID}: true isometric projection, never rotated — the camera only pans and zooms`, () => {
  for (const st of states) {
    const v = compMod.makeView(st.cam, W, H);
    const o = v.P(0, 0, 0);
    const ex = v.P(1, 0, 0).map((c, i) => c - o[i]);
    const ey = v.P(0, 1, 0).map((c, i) => c - o[i]);
    const ez = v.P(0, 0, 1).map((c, i) => c - o[i]);
    const len = Math.hypot(...ex);
    assert.ok(Math.abs(Math.hypot(...ey) - len) < 1e-6 && Math.abs(Math.hypot(...ez) - len) < 1e-6, 'three axes project to equal length');
    assert.ok(Math.abs(Math.atan2(ex[1], ex[0]) - Math.PI / 6) < 1e-9, 'x runs 30° below horizontal to the right');
    assert.ok(Math.abs(Math.atan2(ez[1], -ez[0]) - Math.PI / 6) < 1e-9, 'z runs 30° below horizontal to the left');
    assert.ok(Math.abs(ey[0]) < 1e-9 && ey[1] < 0, 'up stays straight up');
    assert.ok(Math.abs(len / st.cam.k - Math.sqrt(2 / 3)) < 1e-9, 'zoom is the only scale');
  }
});

test(`${ID}: the numbers add up — one cube per docked boat, towers sum to the counter`, () => {
  for (const st of states) {
    const t = st.t;
    assert.equal(st.docked + st.atSea, evalMod.FLEET_TOTAL);
    const sum = st.towers.reduce((a, b) => a + b, 0);
    assert.equal(sum, plan.cubes.filter((c) => c.land <= t).length);
    assert.ok(sum <= st.docked, 'a cube never lands before its boat has docked');
    evalMod.HARBOR.forEach((pier, i) => {
      const dockedHere = plan.boats.filter((b) => b.pier === i && b.dock <= t).length;
      assert.ok(st.towers[i] <= dockedHere && st.towers[i] <= pier.berths);
    });
  }
  const end = states[FRAMES - 1];
  assert.deepEqual(end.towers, evalMod.HARBOR.map((h) => h.berths));
  assert.equal(end.docked, evalMod.FLEET_TOTAL);
  assert.equal(end.atSea, 0);
  for (let i = 1; i < FRAMES; i++) assert.ok(states[i].docked >= states[i - 1].docked, 'the counter only counts up');
});

test(`${ID}: arrivals accelerate — quarters, then eighths, then one-frame bursts`, () => {
  const docks = evalMod.fleetSchedule();
  const gaps = docks.slice(1).map((d, i) => d - docks[i]);
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const quarter = mean(gaps.slice(0, 3));
  const eighth = mean(gaps.slice(4, 11));
  const burst = Math.max(...gaps.slice(12).filter((g) => g < 0.2));
  assert.ok(quarter > eighth && eighth > burst, `${quarter} > ${eighth} > ${burst}`);
  assert.ok(Math.abs(quarter - evalMod.BEAT) < 1e-9 && Math.abs(eighth - evalMod.BEAT / 2) < 1e-9);
  assert.ok(Math.max(...docks) < 6.5 && evalMod.LATE_DOCK > Math.max(...docks) + 1, 'the late boat is clearly last');
});

test(`${ID}: solids arrive by motion and stay put once they land`, () => {
  for (const c of plan.cubes) {
    assert.equal(evalMod.cubePose(c, c.land - evalMod.UNLOAD - 0.01), null);
    const falling = evalMod.cubePose(c, c.land - evalMod.UNLOAD / 2);
    assert.ok(falling.y > c.base && falling.h === evalMod.CUBE, 'falls in at full size, from above');
    const rest = evalMod.cubePose(c, c.land + 0.8);
    assert.deepEqual(evalMod.cubePose(c, 10), rest);
    assert.equal(rest.y, c.base);
  }
  for (const b of plan.boats) {
    const a = evalMod.boatPose(b, b.dock);
    for (const t of [b.dock + 0.4, 9.5, 10]) {
      const p = evalMod.boatPose(b, t);
      assert.deepEqual([p.x, p.z, p.yaw], [a.x, a.z, a.yaw], `boat ${b.id} drifts after docking`);
    }
  }
});

test(`${ID}: no two hulls touch, and the late boat keeps clear of the lighthouse rock`, () => {
  let closest = Infinity;
  for (let f = 0; f < FRAMES; f++) {
    const poses = plan.boats.map((b) => evalMod.boatPose(b, f / FPS));
    for (let i = 0; i < poses.length; i++) {
      for (let j = i + 1; j < poses.length; j++) {
        closest = Math.min(closest, Math.hypot(poses[i].x - poses[j].x, poses[i].z - poses[j].z));
      }
    }
    const late = poses[poses.length - 1];
    assert.ok(Math.hypot(late.x - evalMod.ISLET.x, late.z - evalMod.ISLET.z) > evalMod.ISLET.r + 2);
  }
  assert.ok(closest >= 2.5, `closest hulls ${closest.toFixed(2)} units apart`);
});

test(`${ID}: fish-farm rafts sit between the lanes and never block a boat`, () => {
  const S = compMod.RAFT_SIZE;
  for (let f = 0; f < FRAMES; f++) {
    for (const b of plan.boats) {
      const p = evalMod.boatPose(b, f / FPS);
      for (const [x, z] of compMod.RAFTS) {
        const gap = Math.hypot(Math.max(x - p.x, 0, p.x - (x + S)), Math.max(z - p.z, 0, p.z - (z + S)));
        assert.ok(gap > 1.3, `boat ${b.id} brushes a raft at frame ${f}`);
      }
    }
  }
});

test(`${ID}: focus + context only while the last boat is still out`, () => {
  for (const st of states) {
    if (st.t < 6.1 || st.t > 8.45) assert.equal(st.desat, 0, `colour drained at t=${st.t}`);
    if (st.t > 6.7 && st.t < 7.95) assert.ok(st.desat > 0.85 * st.params.focusDepth);
    if (st.desat > 0) assert.ok(st.atSea >= 1 || st.t < 8.45);
  }
});

test(`${ID}: log zoom is continuous and the last frame is a finished infographic`, () => {
  for (let f = 1; f < FRAMES; f++) {
    const step = Math.abs(Math.log(states[f].cam.k) - Math.log(states[f - 1].cam.k));
    // 最快的一段是收尾的快速拉远（0.8 秒拉开三倍），也不许一帧跳过两成
    assert.ok(step < 0.2, `zoom jumps at frame ${f}`);
  }
  for (const f of [Math.round(9.1 * FPS), FRAMES - 1]) {
    const st = states[f];
    const v = compMod.makeView(st.cam, W, H);
    const L = evalMod.BOARD_HALF;
    const corners = [[-L, 0, -L], [L, 0, -L], [L, evalMod.BOARD_BASE, L], [-L, 0, L], [L, evalMod.BOARD_BASE, -L], [-L, evalMod.BOARD_BASE, L]];
    for (const c of corners) {
      const [x, y] = v.P(...c);
      assert.ok(x > 8 && x < W - 8 && y > 8 && y < H - 8, `board corner off frame at frame ${f}`);
    }
    // 图例卡落在底板外的空角
    const card = { x0: W - 26 - 312, y0: H - 26 - 188 };
    const edgeAt = (x) => {
      const a = v.P(L, evalMod.BOARD_BASE, -L);
      const b = v.P(L, evalMod.BOARD_BASE, L);
      return a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]);
    };
    assert.ok(edgeAt(card.x0) < card.y0, 'legend card sits below the board edge');
    const r = st.reveal;
    assert.ok(r.lightPin === 1 && r.seaPin === 1 && r.towerPins.every((a) => a === 1) && r.legend > 0.9, 'every label is on screen at the end');
  }
});

test(`${ID}: three tones per face keep their order: top light, left mid, right dark`, () => {
  for (const rgb of Object.values(compMod.PALETTE)) {
    const t = compMod.threeTone(rgb);
    assert.ok(compMod.luma(t.top) > compMod.luma(t.side) && compMod.luma(t.side) > compMod.luma(t.deep));
  }
});

test(`${ID}: on-screen text only uses glyphs present in the repo font subsets`, () => {
  const cps = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const sets = {
    sans: cps('NotoSansSC-var.woff2'),
    latin: cps('Barlow-400.woff2'),
    brush: cps('MaShanZheng-400.woff2'),
  };
  for (const w of ['Barlow-500.woff2']) for (const cp of sets.latin) assert.ok(cps(w).has(cp));
  for (const [font, strings] of Object.entries(compMod.ON_SCREEN)) {
    for (const s of strings) for (const ch of s) assert.ok(sets[font].has(ch.codePointAt(0)), `${font} glyph ${ch} missing`);
  }
  const numbers = [
    ...states.map((s) => compMod.fmtKm(s.late.kmLeft)),
    ...states.flatMap((s) => [compMod.fmtCount(s.docked), compMod.fmtCount(s.atSea), ...s.towers.map(compMod.fmtCount)]),
    compMod.fmtCount(evalMod.SEA_KM),
    compMod.fmtCount(evalMod.LIGHT_KM),
  ];
  for (const s of numbers) for (const ch of s) assert.ok(sets.latin.has(ch.codePointAt(0)), `number glyph ${ch} missing`);
});
