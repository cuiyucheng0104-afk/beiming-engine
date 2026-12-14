import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import card from './card.json' with { type: 'json' };
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = card.id;
const FPS = evalMod.NATIVE_FPS;
const LAST = FPS * evalMod.DURATION_SEC - 1;
const DEFAULTS = resolveStyleParams(card, {});

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: {
    drawingsPerSecond: 8, jitterPx: 3, tearRoughness: 1.6, shadowLength: 2,
    goldenHour: 0.5, boardColor: '#8A5E34', grain: 0.1, vignette: 0.6,
  },
  invalidParams: { drawingsPerSecond: 50 },
  frames: [0, 96, 192],
});

const at = (f, params = {}) => evalMod.evaluate(makeTestCtx(), params, f, 0).styleState;
const held = ({ frame, ...rest }) => rest;
const luma = (px, i) => 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];

test(`${ID}: everything holds still within one drawing; 12 drawings a second at 30 fps hold 2 or 3 frames each`, () => {
  const runs = new Map();
  let prev = null;
  for (let f = 0; f <= LAST; f++) {
    const s = at(f);
    runs.set(s.drawing, (runs.get(s.drawing) ?? 0) + 1);
    if (prev) {
      assert.ok(s.drawing === prev.drawing || s.drawing === prev.drawing + 1, `frame ${f} skips no drawing`);
      if (s.drawing === prev.drawing) assert.deepEqual(held(s), held(prev), `frame ${f} repeats drawing ${s.drawing} exactly`);
    }
    prev = s;
  }
  assert.equal(runs.size, 120);
  for (const [d, n] of runs) assert.ok(n === 2 || n === 3, `drawing ${d} holds ${n} frames`);
  // 改成每秒 6 张，每张停 5 帧
  assert.equal(at(4, { drawingsPerSecond: 6 }).drawing, 0);
  assert.equal(at(5, { drawingsPerSecond: 6 }).drawing, 1);
});

test(`${ID}: scraps arrive in paste order, never vanish, and once flat sit exactly on their mark`, () => {
  const { SCRAPS, scrapById } = evalMod;
  for (let i = 1; i < SCRAPS.length; i++) assert.ok(SCRAPS[i].t0 >= SCRAPS[i - 1].t0, `${SCRAPS[i].id} is pasted after ${SCRAPS[i - 1].id}`);
  const index = new Map(SCRAPS.map((s, i) => [s.id, i]));
  let prevIds = [];
  for (let f = 0; f <= LAST; f++) {
    const s = at(f);
    const ids = s.scraps.map((sp) => sp.id);
    for (let i = 1; i < ids.length; i++) assert.ok(index.get(ids[i]) > index.get(ids[i - 1]), 'draw order follows paste order');
    for (const id of prevIds) assert.ok(ids.includes(id), `frame ${f}: ${id} is still on the board`);
    for (const sp of s.scraps) {
      const def = scrapById(sp.id);
      if (def.t0 < 0 || s.t >= def.t0 + def.dur - 1e-9) {
        assert.equal(sp.lift, 0, `${sp.id} lies flat`);
        assert.equal(sp.moving, false);
        assert.deepEqual([sp.x, sp.y, sp.rot], [def.x, def.y, def.rot], `${sp.id} rests exactly on its mark (no jitter once glued)`);
      } else {
        assert.ok(sp.lift > 0, `${sp.id} is still in the air while sliding in`);
      }
    }
    prevIds = ids;
  }
  assert.equal(at(LAST).scraps.length, SCRAPS.length);
});

test(`${ID}: the ransom-note chips land one per beat, stand higher than paper, and stay inside the final frame`, () => {
  const chips = evalMod.SCRAPS.filter((s) => s.kind === 'chip');
  assert.equal(chips.length, 5);
  for (let i = 1; i < chips.length; i++) assert.ok(Math.abs(chips[i].t0 - chips[i - 1].t0 - evalMod.CHIP_BEAT) < 1e-9);
  const paperMax = Math.max(...evalMod.SCRAPS.filter((s) => s.kind !== 'chip').map((s) => s.z));
  for (const c of chips) assert.ok(c.z > paperMax * 3, `${c.id} sits on foam pads (z ${c.z})`);
  // 落定后的字片两两不重叠
  for (let i = 1; i < chips.length; i++) {
    const a = chips[i - 1];
    const b = chips[i];
    assert.ok(b.x - b.w / 2 > a.x + a.w / 2 - 12, `${a.id} and ${b.id} barely overlap`);
  }
  // 最后一帧推镜后仍完整可见：字片、船票、朱印
  const cam = at(LAST).camera;
  const halfW = evalMod.DESIGN[0] / 2 / cam.zoom;
  const halfH = evalMod.DESIGN[1] / 2 / cam.zoom;
  const boxes = [...chips, evalMod.scrapById('ticket')].map((s) => [s.x - s.w / 2, s.y - s.h / 2, s.x + s.w / 2, s.y + s.h / 2]);
  const seal = evalMod.MARKS.seal;
  boxes.push([seal.x - seal.size / 2, seal.y - seal.size * 0.66, seal.x + seal.size / 2, seal.y + seal.size * 0.66]);
  for (const [x0, y0, x1, y1] of boxes) {
    assert.ok(x0 > cam.cx - halfW + 4 && x1 < cam.cx + halfW - 4 && y0 > cam.cy - halfH + 4 && y1 < cam.cy + halfH - 4, `box ${x0},${y0}-${x1},${y1} stays in frame`);
  }
});

test(`${ID}: shadows reach further, blur wider and fade with height; contact shadow only while touching; dusk stretches and turns them`, () => {
  const day = evalMod.lightAt(2, 24, DEFAULTS);
  const dusk = evalMod.lightAt(9.9, 118, DEFAULTS);
  assert.equal(day.k, 0);
  assert.ok(dusk.k > 0.99);
  let prev = null;
  for (const h of [0.4, 1, 3, 6, 20, 60, 110]) {
    const s = evalMod.shadowOf(h, day);
    const len = Math.hypot(s.dx, s.dy);
    if (prev) {
      assert.ok(len > prev.len && s.blur > prev.blur && s.alpha < prev.alpha, `height ${h}`);
      assert.ok(s.contactAlpha <= prev.contactAlpha);
    }
    prev = { len, blur: s.blur, alpha: s.alpha, contactAlpha: s.contactAlpha };
  }
  assert.ok(Math.hypot(evalMod.shadowOf(0.4, day).dx, evalMod.shadowOf(0.4, day).dy) < 1, 'flat paper casts a hairline shadow');
  assert.equal(evalMod.shadowOf(60, day).contactAlpha, 0, 'a scrap in the air has no contact shadow');
  const sDay = evalMod.shadowOf(5, day);
  const sDusk = evalMod.shadowOf(5, dusk);
  assert.ok(Math.hypot(sDusk.dx, sDusk.dy) > Math.hypot(sDay.dx, sDay.dy) * 1.8, 'dusk shadows are long');
  assert.ok(Math.atan2(sDusk.dy, sDusk.dx) < Math.atan2(sDay.dy, sDay.dx) - 0.2, 'dusk shadows turn toward the horizontal');
  assert.equal(evalMod.lightAt(9.9, 118, { ...DEFAULTS, goldenHour: 0 }).k, 0);
  assert.equal(evalMod.lightAt(7.0, 84, DEFAULTS).k, 0, 'the light holds until the last act');
});

test(`${ID}: the camera pushes in monotonically and only jitters a hair per drawing`, () => {
  let prev = at(0).camera;
  for (let f = 1; f <= LAST; f++) {
    const c = at(f).camera;
    assert.ok(c.zoom >= prev.zoom - 1e-12);
    assert.ok(Math.abs(c.jx) <= DEFAULTS.jitterPx / 2 && Math.abs(c.jy) <= DEFAULTS.jitterPx / 2);
    prev = c;
  }
  assert.ok(Math.abs(prev.zoom - (1 + evalMod.PUSH)) < 0.002);
  const still = at(150, { jitterPx: 0 }).camera;
  assert.ok(still.jx === 0 && still.jy === 0, 'jitterPx 0 holds the camera dead still');
});

test(`${ID}: torn edges wander within bounds and show a white core band; scissor edges stay straight`, () => {
  const w = 300;
  const h = 120;
  const amp = 6;
  const band = 7;
  const edgeDist = ([x, y]) => Math.min(Math.abs(y), Math.abs(y - h), Math.abs(x), Math.abs(x - w));
  const torn = compMod.tornOutline(w, h, { sides: 'tttt', amp, band, seed: 5, corner: 0 });
  const dists = torn.outer.map(edgeDist);
  assert.ok(Math.max(...dists) <= amp * 1.2, `torn edge stays within ${amp * 1.2}px of the sheet`);
  const mean = dists.reduce((a, b) => a + b, 0) / dists.length;
  assert.ok(mean > amp * 0.15, `torn edge actually wanders (mean ${mean.toFixed(2)})`);
  const bands = torn.outer.map((p, i) => Math.hypot(p[0] - torn.inner[i][0], p[1] - torn.inner[i][1]));
  assert.ok(Math.max(...bands) <= band + 1e-9);
  assert.ok(bands.reduce((a, b) => a + b, 0) / bands.length > band * 0.2, 'the white core band is visible');
  assert.ok(torn.hairs.length > 50, 'fibres stick out of the torn edge');

  const cut = compMod.tornOutline(w, h, { sides: 'cccc', amp, band, seed: 5, corner: 0 });
  assert.ok(Math.max(...cut.outer.map(edgeDist)) <= 0.81, 'scissor edges are straight up to a small snip');
  assert.deepEqual(cut.inner, cut.outer, 'scissor edges have no core band');
  assert.equal(cut.hairs.length, 0);

  const rough = compMod.tornOutline(w, h, { sides: 'tttt', amp: amp * 2, band, seed: 5, corner: 0 });
  const roughMean = rough.outer.map(edgeDist).reduce((a, b) => a + b, 0) / rough.outer.length;
  assert.ok(roughMean > mean * 1.5, 'tear roughness scales the wander');
});

test(`${ID}: the cut-out keeps a white margin around the printed kun, perforations bite inward`, () => {
  const { body, cut } = compMod.kunCutout(330, 130);
  const inside = (pt, poly) => {
    let hit = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) hit = !hit;
    }
    return hit;
  };
  const covered = body.filter((p) => inside(p, cut)).length / body.length;
  assert.ok(covered > 0.9, `scissor cut keeps the printed body inside (${covered.toFixed(2)})`);
  for (const [x, y] of cut) assert.ok(x > -1 && x < 331 && y > -1 && y < 131, 'cut stays on the sheet');
  const perf = compMod.perforatedOutline(100, 80, { pitch: 10, r: 3 });
  for (const [x, y] of perf) assert.ok(x >= -1e-9 && x <= 100 + 1e-9 && y >= -1e-9 && y <= 80 + 1e-9, 'perforations only bite inward');
  assert.ok(perf.some(([x, y]) => y > 2.5 && y < 3.5 && x > 5 && x < 95), 'top edge has round bites');
});

test(`${ID}: process() darkens corners, warms at dusk, and locks grain to the drawing`, () => {
  const W = 96;
  const H = 54;
  const img = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < img.length; i += 4) img.set([150, 150, 150, 255], i);
  const h = compMod.create(makeTestCtx(), {});
  const run = (f) => {
    h.apply(f, 0);
    return h.object.process(img, [W, H]);
  };
  const early = run(60);
  const centre = luma(early, ((H / 2) * W + W / 2) * 4);
  const corner = luma(early, (1 * W + 1) * 4);
  assert.ok(centre > corner + 10, `vignette: centre ${centre.toFixed(1)} vs corner ${corner.toFixed(1)}`);
  assert.deepEqual(run(61), early, 'frames 60 and 61 share drawing 24 and get the same grain');
  assert.notDeepEqual(run(63), early, 'the next drawing gets new grain');
  const warmth = (px) => {
    let sum = 0;
    for (let i = 0; i < px.length; i += 4) sum += px[i] - px[i + 2];
    return sum / (px.length / 4);
  };
  const dusk = run(LAST);
  assert.ok(warmth(dusk) > warmth(early) + 2, `dusk is warmer: ${warmth(dusk).toFixed(2)} vs ${warmth(early).toFixed(2)}`);
  h.dispose();
});

test(`${ID}: on-screen text only uses glyphs present in the three repo font subsets`, () => {
  const files = {
    MaShanZheng: ['MaShanZheng-400.woff2'],
    NotoSansSC: ['NotoSansSC-var.woff2'],
    Barlow: ['Barlow-300.woff2', 'Barlow-400.woff2', 'Barlow-500.woff2'],
  };
  assert.deepEqual(Object.keys(compMod.SCREEN_TEXT).sort(), Object.keys(files).sort());
  assert.deepEqual(Object.values(compMod.FONT).sort(), Object.keys(files).sort());
  for (const [family, text] of Object.entries(compMod.SCREEN_TEXT)) {
    for (const file of files[family]) {
      const cmap = fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
      for (const ch of text) assert.ok(cmap.has(ch.codePointAt(0)), `${family} (${file}) is missing ${ch}`);
    }
  }
  const src = fs.readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  assert.deepEqual([...src.matchAll(/\d+px\s*["'][^"']+["']/g)].map((m) => m[0]), [], 'fonts go through font(), never a literal family');
});
