import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { inkWidth: 10, printLift: 20, ghostLevel: 0.15, grain: 0.12, enamelColor: '#e6e2d6', measureBlue: '#1d3f8f', decisionRed: '#b02a18' },
  invalidParams: { inkWidth: 40 },
  frames: [0, 96, 192],
});

const ctx = makeTestCtx(5303, 'pinned-spec-panel');
const FPS = evalMod.NATIVE_FPS;
const at = (sec) => evalMod.evaluate(ctx, {}, Math.round(sec * FPS), 0).styleState;
const frames = (t0, t1) => {
  const out = [];
  for (let f = Math.ceil(t0 * FPS); f < Math.round(t1 * FPS); f++) out.push(f);
  return out;
};
const inside = (v, box) => box.x0 >= v.x0 && box.x1 <= v.x1 && box.y0 >= v.y0 && box.y1 <= v.y1;

test('pinned-spec-panel: every string on screen is covered by the repo font subset its face uses', () => {
  const files = {
    NotoSansSC: 'NotoSansSC-var.woff2',
    MaShanZheng: 'MaShanZheng-400.woff2',
    Barlow: 'Barlow-500.woff2',
  };
  const cmaps = Object.fromEntries(Object.entries(files).map(([family, file]) => [
    family, fontInfo(readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap,
  ]));
  const barlowWeights = new Set([300, 400, 500]);
  for (const [key, spec] of Object.entries(evalMod.LETTERING)) {
    const face = compMod.FACES[spec.face];
    assert.ok(face, `${key}: unknown face ${spec.face}`);
    if (face.family === 'Barlow') assert.ok(barlowWeights.has(face.weight), `Barlow ${face.weight} has no subset file`);
    for (const ch of spec.text) {
      assert.ok(cmaps[face.family].has(ch.codePointAt(0)),
        `${key}: "${ch}" is not in fonts/${files[face.family]}; reword with covered characters or draw the glyph in code`);
    }
  }
});

test('pinned-spec-panel: text is only set through the lettering table (no free strings, no fallback faces)', () => {
  const src = readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  assert.equal((src.match(/\.fillText\(/g) ?? []).length, 1, 'only letter() may call fillText; add a LETTERING entry instead');
  assert.ok(!/\.strokeText\(/.test(src), 'no strokeText: set text through letter()');
  assert.ok(!/sans-serif|\bserif\b|monospace|system-ui/.test(src), 'no generic font fallbacks: a missing glyph must fail the coverage test, not fall back');
});

test('pinned-spec-panel: chart and bench share one scale and every figure is measured, not typed', () => {
  for (const r of evalMod.ROUTES) {
    assert.equal(r.km, Math.round(r.lenPx / evalMod.PX_PER_KM), `${r.id}: figure must come from the measured length`);
    assert.ok(Math.abs(evalMod.pathLength(r.pts) - r.lenPx) < 1e-6);
  }
  for (const row of evalMod.ROWS) {
    const route = evalMod.ROUTES.find((r) => r.id === row.route);
    assert.ok(Math.abs((row.x1 - row.x0) - route.lenPx) < 1e-6, `${row.route}: bench line must be the route unrolled at chart scale`);
    assert.equal(row.x0, evalMod.HOME[0], 'bench lines start on the projection of the boat');
  }
  assert.equal(evalMod.LIMIT_X - evalMod.HOME[0], evalMod.REACH_KM * evalMod.PX_PER_KM);
  const byId = Object.fromEntries(evalMod.ROUTES.map((r) => [r.id, r]));
  assert.equal(byId.outer.withinReach, false, 'the outer route overruns the reach and is stamped');
  assert.equal(byId.north.withinReach, true, 'the northern route is the answer');
  assert.ok(byId.direct.lenPx < byId.north.lenPx, 'the erased route was the shortest: it is struck for the Kun, not for length');
  assert.equal(evalMod.LETTERING.row1.text, `${byId.outer.km}km`);
  assert.equal(evalMod.LETTERING.row2.text, `${byId.north.km}km`);
});

test('pinned-spec-panel: the whole wall is kept for the pull-back (≤ 60 % of the width, never both edges, never the right zone)', () => {
  const { BOARD, REVEAL_ZONE_X, CUES } = evalMod;
  for (const f of frames(0, CUES.pullBack[0])) {
    const v = evalMod.evaluate(ctx, {}, f, 0).styleState.cam.view;
    assert.ok(v.x1 - v.x0 <= 0.6 * BOARD.w, `frame ${f}: shows ${(100 * (v.x1 - v.x0) / BOARD.w).toFixed(1)} % of the board width`);
    assert.ok(!(v.x0 <= 0 && v.x1 >= BOARD.w), `frame ${f}: both side edges in frame before the reveal`);
    assert.ok(v.x1 < REVEAL_ZONE_X, `frame ${f}: camera reaches the reveal zone (x1 = ${v.x1.toFixed(0)})`);
  }
  for (const sec of [9.1, 9.2, 9.95]) {
    const v = at(sec).cam.view;
    assert.ok(v.x0 <= -BOARD.rim && v.x1 >= BOARD.w + BOARD.rim && v.y0 <= -BOARD.rim && v.y1 >= BOARD.h + BOARD.rim,
      `at ${sec}s the whole board and its frame must be in shot`);
  }
});

test('pinned-spec-panel: judgement frames hold the whole row, both bounds, the reading and the verdict', () => {
  const { ROWS, HOME, CUES } = evalMod;
  assert.ok(CUES.pullBack[0] - CUES.row1Label[0] >= 2.5, 'the judgement is held at least 2.5 s before the pull-back');
  const row1 = { x0: HOME[0] - 50, x1: ROWS[0].x1 + 50, y0: ROWS[0].y - 210, y1: ROWS[0].y + 130 };
  const row2 = { x0: HOME[0] - 50, x1: ROWS[1].x1 + 50, y0: ROWS[1].y - 60, y1: ROWS[1].y + 150 };
  for (const f of frames(CUES.row1Label[0], CUES.pullBack[0])) {
    assert.ok(inside(evalMod.evaluate(ctx, {}, f, 0).styleState.cam.view, row1), `frame ${f}: row 1 leaves its judgement frame`);
  }
  for (const f of frames(CUES.tag2, CUES.pullBack[0])) {
    assert.ok(inside(evalMod.evaluate(ctx, {}, f, 0).styleState.cam.view, row2), `frame ${f}: row 2 leaves its judgement frame`);
  }
});

test('pinned-spec-panel: red stays rare before the reveal (at most three red marks in frame)', () => {
  let peak = 0;
  for (const f of frames(0, evalMod.CUES.pullBack[0])) peak = Math.max(peak, evalMod.evaluate(ctx, {}, f, 0).styleState.redMarks);
  assert.ok(peak <= 3, `peak red marks in frame: ${peak}`);
  assert.ok(peak >= 2, 'the decision still needs its red');
});

test('pinned-spec-panel: moves ease by velocity u^a(1-u)^b, so the camera never jumps in speed', () => {
  const e = evalMod.velocityEase;
  assert.equal(e(0, 2, 3), 0);
  assert.equal(e(1, 2, 3), 1);
  let prev = 0;
  for (let i = 1; i <= 100; i++) {
    const v = e(i / 100, 2, 3);
    assert.ok(v >= prev - 1e-12, 'monotone');
    prev = v;
  }
  assert.ok(e(0.01, 2, 3) < 1e-4 && 1 - e(0.99, 2, 3) < 1e-3, 'starts and stops at rest');
  const speed = [];
  for (let f = 0; f < 240; f++) {
    const a = evalMod.cameraPath(f / FPS), b = evalMod.cameraPath((f + 1) / FPS);
    speed.push(Math.hypot(b.x - a.x, b.y - a.y) * a.zoom);
  }
  const peak = Math.max(...speed);
  let jump = 0;
  for (let f = 1; f < speed.length; f++) jump = Math.max(jump, Math.abs(speed[f] - speed[f - 1]));
  assert.ok(jump <= 0.4 * peak, `screen speed jumps by ${jump.toFixed(1)} px/frame against a peak of ${peak.toFixed(1)}`);
  assert.ok(speed[0] < 1 && speed[speed.length - 1] < 1, 'the film starts and ends with the camera at rest');
});

test('pinned-spec-panel: prints land from the camera side and settle; the stamp prints only when the block arrives', () => {
  const { CUES } = evalMod;
  const before = at(CUES.kunLand - 0.15).kun, landed = at(CUES.kunLand + 0.8).kun;
  assert.ok(before.shown && before.z > 40, 'the Kun print is still above the board just before it lands');
  assert.ok(landed.z < 0.5 && landed.settle === 1, 'and rests on the board afterwards');
  const descending = at(CUES.stamp - 0.1).rows[0].stamp;
  assert.ok(descending.block && !descending.inked, 'no impression before the block touches');
  const pressed = at(CUES.stamp + 0.05);
  assert.ok(pressed.rows[0].stamp.inked, 'impression after the press');
  assert.ok(Math.abs(pressed.cam.ox) + Math.abs(pressed.cam.oy) > 3, 'the press jolts the camera');
  const tag = at(CUES.tag1 + 0.1).rows[0].tag;
  assert.ok(Math.abs(tag.swing) > 0.05, 'a tag swings after it lands');
  assert.ok(Math.abs(at(CUES.tag1 + 2.0).rows[0].tag.swing) < 0.01, 'and comes to rest');
});

test('pinned-spec-panel: the boat print on the bench stops where the reach runs out, and makes the harbour on row 2', () => {
  const end = at(evalMod.CUES.pullBack[0]).rows;
  assert.ok(Math.abs(end[0].boat.bowX - evalMod.LIMIT_X) < 1e-6, 'row 1: the boat stops at the 26 km line');
  assert.ok(Math.abs(end[1].boat.bowX - evalMod.ROWS[1].x1) < 1e-6, 'row 2: the boat reaches the end of the route');
  const mid = at((evalMod.CUES.row2Line[0] + evalMod.CUES.row2Line[1]) / 2).rows[1].boat.bowX;
  assert.ok(mid > evalMod.ROWS[1].x0 && mid < evalMod.ROWS[1].x1, 'the boat moves with the line while it draws');
});

test('pinned-spec-panel: the print filter grades the frame and pins it on enamel with a shadow down-right', () => {
  const W = 160, H = 90;
  const black = new Uint8ClampedArray(W * H * 4);
  for (let i = 3; i < black.length; i += 4) black[i] = 255;
  const h = compMod.create(ctx, { grain: 0 });
  h.apply(10, 0);
  const out = h.object.process(black, [W, H]);
  const luma = (x, y) => {
    const o = (y * W + x) * 4;
    return 0.2126 * out[o] + 0.7152 * out[o + 1] + 0.0722 * out[o + 2];
  };
  assert.ok(luma(W >> 1, H >> 1) >= 17 && luma(W >> 1, H >> 1) < 40, 'blacks are lifted, not crushed');
  assert.ok(luma(3, 3) > 200, 'the enamel shows around the print');
  const px1 = W - Math.round(W * 0.09), py1 = H - Math.round(H * 0.12);
  assert.ok(luma(px1 + 1, py1 + 1) < luma(3, H - 3) - 8, 'the print casts its shadow down-right');
  h.dispose();
});
