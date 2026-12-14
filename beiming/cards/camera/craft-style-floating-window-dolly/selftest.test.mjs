import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'camera.craft-style-floating-window-dolly';
const FPS = evalMod.NATIVE_FPS;
const LAST = FPS * evalMod.DURATION_SEC - 1;
const ctx = makeTestCtx();
const at = (f, params = {}) => evalMod.evaluate(ctx, params, f, 0).styleState;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { sunElevDeg: 28, squashAmt: 0.15, bankDeg: 12, dofScale: 1.6, warmGrade: 0.9, shutter: 1 },
  invalidParams: { sunElevDeg: 60 },
  frames: [12, 120, 255],
});

test(`${ID}: every pop, hop, landing, blink, idle bounce and title drop sits on the 16th-note grid`, () => {
  for (const t of evalMod.BEAT_EVENTS) {
    const k = t / evalMod.TICK;
    assert.ok(Math.abs(k - Math.round(k)) < 1e-9, `event at ${t}s is off the 16th grid`);
  }
  assert.equal(evalMod.TICK, 0.125);
});

test(`${ID}: landings squash by squashAmt, the air stretches by about half of that, and zero squash means rigid`, () => {
  const S = 0.3;
  for (const l of evalMod.LANDINGS) {
    const f = Math.ceil(l * FPS - 1e-9);
    const sq = at(f, { squashAmt: S }).kun.sq;
    assert.ok(sq <= 1 - 0.85 * S + 1e-9 && sq >= 1 - 1.25 * S, `landing at ${l}s squashes (sq=${sq.toFixed(3)})`);
  }
  let maxAir = 0;
  for (let f = 0; f <= LAST; f++) {
    const k = at(f, { squashAmt: S }).kun;
    if (k.air) maxAir = Math.max(maxAir, k.sq);
    assert.equal(at(f, { squashAmt: 0 }).kun.sq, 1, `frame ${f}: no squash when squashAmt is 0`);
  }
  assert.ok(maxAir > 1 + 0.35 * S && maxAir <= 1 + 0.5 * S + 1e-9, `in-air stretch ${maxAir.toFixed(3)}`);
});

test(`${ID}: the voxel character is a fifth to a third of the pane it stands on, thicker inside than at the edge`, () => {
  const width = evalMod.KUN_SPRITE[0].length * evalMod.CELL;
  for (const row of evalMod.KUN_SPRITE) assert.equal(row.length, evalMod.KUN_SPRITE[0].length);
  for (const p of evalMod.PANES) {
    const r = width / p.w;
    assert.ok(r >= 0.2 && r <= 1 / 3, `${p.id}: character/pane width ratio ${r.toFixed(3)}`);
  }
  const toy = compMod.spriteBoxes;
  assert.equal(typeof toy, 'function');
  const flat = at(0).kun;
  assert.equal(flat.hinge, 0, 'starts as a flat sticker');
  assert.equal(flat.e, 0, 'sticker is not yet extruded');
  const standing = at(Math.round(1.1 * FPS)).kun;
  assert.ok(standing.hinge > 0.99 && standing.e > 0.99, 'popped into a toy after the pop');
});

test(`${ID}: a low sun throws shadows two to three times an object's height`, () => {
  const r = compMod.shadowRatio(20);
  assert.ok(r >= 2 && r <= 3, `shadow ratio ${r.toFixed(2)}`);
  const s = at(0).sun.dir;
  assert.ok(Math.abs(s[1] - Math.sin((20 * Math.PI) / 180)) < 1e-9);
  const heading = [-s[0], -s[2]];
  assert.ok(heading[1] > 0 && heading[0] > 0, 'shadows fall toward the camera side and to the right');
  // 浮窗的影子离窗身有一道缝
  assert.ok(evalMod.HOVER * r > 1, 'hover gap reads as at least a centimetre of light between pane and shadow');
});

test(`${ID}: one take: no cuts, bounded turn per frame, and whip smear never exceeds 8 px`, () => {
  let prev = null;
  let maxSmear = 0;
  for (let f = 0; f <= LAST; f++) {
    const st = at(f);
    const v = evalMod.makeView(st.cam, 1280, 720);
    if (prev) {
      const move = Math.hypot(st.cam.eye[0] - prev.eye[0], st.cam.eye[1] - prev.eye[1], st.cam.eye[2] - prev.eye[2]);
      assert.ok(move < 0.25 * st.cam.dist, `frame ${f}: camera jumps ${move.toFixed(2)} cm`);
      const cos = v.F[0] * prev.F[0] + v.F[1] * prev.F[1] + v.F[2] * prev.F[2];
      const deg = (Math.acos(Math.min(1, cos)) * 180) / Math.PI;
      assert.ok(deg < 10, `frame ${f}: view turns ${deg.toFixed(2)} deg in one frame`);
    }
    const sm = Math.hypot(st.smear[0], st.smear[1]);
    assert.ok(sm <= 8 + 1e-9, `frame ${f}: smear ${sm.toFixed(2)} px`);
    maxSmear = Math.max(maxSmear, sm);
    prev = { eye: st.cam.eye, F: v.F };
  }
  assert.ok(maxSmear > 1.5, 'whips leave a visible smear');
});

test(`${ID}: panes only move vertically (landing jolt, curtain hop); the route stays on the mat`, () => {
  for (let f = 0; f <= LAST; f++) {
    const st = at(f);
    for (const q of st.panes) {
      assert.deepEqual(Object.keys(q).sort(), ['id', 'lift']);
      assert.ok(q.lift >= -0.2 && q.lift <= 0.75, `frame ${f}: ${q.id} lift ${q.lift}`);
    }
  }
  assert.ok(evalMod.ROUTE_DOTS.length > 20);
  for (const d of evalMod.ROUTE_DOTS) {
    assert.ok(Math.abs(d.x) < evalMod.MAT.w / 2 && Math.abs(d.z) < evalMod.MAT.d / 2, 'route dot on the mat');
    assert.equal(evalMod.underAnyPane(d.x, d.z), false, 'route dot not hidden under a pane');
  }
});

test(`${ID}: reading moments hold still and look down; pills leave before the camera moves on`, () => {
  for (let f = 1; f <= LAST; f++) {
    const st = at(f);
    if (!st.pills.length) continue;
    const a = evalMod.makeView(at(f - 1).cam, 1280, 720).F;
    const b = evalMod.makeView(st.cam, 1280, 720).F;
    const deg = (Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * 180) / Math.PI;
    assert.ok(deg < 2.5, `frame ${f}: pill shown while the view turns ${deg.toFixed(2)} deg/frame`);
  }
  for (let t = 3.5; t <= 4.5; t += 0.25) {
    const st = at(Math.round(t * FPS));
    assert.ok(st.cam.elDeg >= 54, `reading the distance card at ${t}s from ${st.cam.elDeg.toFixed(1)} deg`);
    if (t >= evalMod.COUNT_RUN[1]) assert.equal(st.print.counter, '12.6', 'counter settles on its value and holds for the read');
  }
});

test(`${ID}: the closing wide frames every pane and the route, keeps the character readable, and lands the title`, () => {
  for (const sec of [9.1, 9.97]) {
    const st = at(Math.round(sec * FPS));
    const v = evalMod.makeView(st.cam, 1280, 720);
    const xs = [];
    for (const p of [...evalMod.PANES, evalMod.TITLE_PANE]) {
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const [x, z] = evalMod.paneToWorld(p, (a * p.w) / 2, (b * p.d) / 2);
        const q = v.project([x, evalMod.PANE_TOP, z]);
        assert.ok(q && q.x >= 0 && q.x <= 1280 && q.y >= 0 && q.y <= 720, `${sec}s: ${p.id} corner in frame`);
        if (p.id !== 'title') xs.push(q.x);
      }
    }
    assert.ok((Math.max(...xs) - Math.min(...xs)) / 1280 >= 0.7, `${sec}s: stations span at least 70% of the width`);
    for (const d of evalMod.ROUTE_DOTS) {
      const q = v.project([d.x, evalMod.MAT.top, d.z]);
      assert.ok(q && q.x >= 0 && q.x <= 1280 && q.y >= 0 && q.y <= 720, `${sec}s: route dot in frame`);
    }
    const k = st.kun.pos;
    const half = (evalMod.KUN_SPRITE[0].length * evalMod.CELL) / 2;
    const a = v.project([k[0] - half, k[1] + 0.9, k[2]]);
    const b = v.project([k[0] + half, k[1] + 0.9, k[2]]);
    assert.ok(Math.hypot(b.x - a.x, b.y - a.y) >= 35, `${sec}s: character at least 35 px wide`);
    assert.ok(st.title.on && Math.abs(st.title.lift) < 0.7, `${sec}s: title has landed`);
  }
});

test(`${ID}: on-screen text only uses glyphs present in the repo font subsets`, () => {
  const cps = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const brush = cps('MaShanZheng-400.woff2');
  const sans = cps('NotoSansSC-var.woff2');
  const latin = ['Barlow-400.woff2', 'Barlow-500.woff2'].map(cps);
  for (const s of compMod.SCREEN_TEXT.brush) for (const ch of s) assert.ok(brush.has(ch.codePointAt(0)), `brush glyph ${ch}`);
  for (const s of compMod.SCREEN_TEXT.sans) for (const ch of s) assert.ok(sans.has(ch.codePointAt(0)), `sans glyph ${ch}`);
  for (const s of compMod.SCREEN_TEXT.latin) for (const ch of s) for (const L of latin) assert.ok(L.has(ch.codePointAt(0)), `latin glyph ${ch}`);
  for (let f = 0; f <= LAST; f += 3) {
    const st = at(f);
    for (const ch of st.print.counter) assert.ok(latin[1].has(ch.codePointAt(0)), `counter glyph ${ch}`);
    for (const p of st.pills) {
      assert.ok(compMod.SCREEN_TEXT.sans.includes(p.word));
      assert.ok(compMod.SCREEN_TEXT.latin.includes(p.digit));
    }
  }
});

test(`${ID}: grade keeps the paper mat light, nudges it warm, and smears only along the whip`, () => {
  const paper = new Uint8ClampedArray([222, 229, 235, 255]);
  const out = compMod.gradeFrame(paper, 1, 1, { warm: 0.5, smear: [0, 0], closeness: 0 });
  const lum = (0.2126 * out[0] + 0.7152 * out[1] + 0.0722 * out[2]) / 255;
  assert.ok(lum > 0.82, `mat stays light (${lum.toFixed(3)})`);
  assert.ok(out[0] - out[2] > paper[0] - paper[2], 'nudged warm');
  // 一条竖线：横向拖影把它抹开，竖向拖影不动它
  const w = 32;
  const h = 32;
  const img = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const x = i % w;
    const v = x === 16 ? 0 : 230;
    img.set([v, v, v, 255], i * 4);
  }
  const across = compMod.gradeFrame(img, w, h, { warm: 0, smear: [8 * (720 / h), 0], closeness: 0 });
  const along = compMod.gradeFrame(img, w, h, { warm: 0, smear: [0, 8 * (720 / h)], closeness: 0 });
  const row = 16 * w * 4;
  assert.ok(across[row + 16 * 4] > along[row + 16 * 4] + 40, 'horizontal whip smears a vertical line');
  assert.ok(along[row + 15 * 4] > 150, 'vertical smear leaves its neighbours alone');
});
