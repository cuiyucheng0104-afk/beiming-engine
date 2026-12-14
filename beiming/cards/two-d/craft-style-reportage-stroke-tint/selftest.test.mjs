import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { GLYPHS, TITLE_BOX, ellShape, makeLayer, makeStudio, pen, inkStroke, tint } = compMod;
const { CARD_ID: ID, NATIVE_FPS, PAGE_W, SPOUT, evaluate, washPigment } = evalMod;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { paperColor: '#efe6d2', inkColor: '#3a2c24', washStrength: 1.2, misregister: 5, bloomSpeed: 600, boilStep: 3 },
  invalidParams: { boilStep: 7 },
  frames: [12, 120, 216],
});

const W = 320;
const H = 180;
const stateAt = (sec, params = {}) => evaluate({}, params, Math.round(sec * NATIVE_FPS), 0).styleState;
const studio = makeStudio(stateAt(0).params);
const cache = new Map();
const frameAt = (sec) => {
  if (!cache.has(sec)) cache.set(sec, studio.paint(stateAt(sec), W, H));
  return cache.get(sec);
};
const chroma = (a, i) => Math.max(a[i], a[i + 1], a[i + 2]) - Math.min(a[i], a[i + 1], a[i + 2]);
const luma = (a, i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
// 离开纸色的程度：每个通道除以纸色后的极差。纸的斑驳与墨线都是整体乘一个数，极差接近 0；淡彩会把它拉开。
const PAPER = [0xf3, 0xec, 0xdc];
const washed = (a, i) => {
  const r = a[i] / PAPER[0], g = a[i + 1] / PAPER[1], b = a[i + 2] / PAPER[2];
  return Math.max(r, g, b) - Math.min(r, g, b);
};
const share = (a, pred) => {
  let n = 0;
  for (let i = 0; i < a.length; i += 4) if (pred(a, i)) n++;
  return n / (a.length / 4);
};
/** 纸面坐标 → 这一帧的屏幕像素。 */
const toScreen = (st, x, y) => {
  const S = (st.camera.s * W) / 1280;
  return [Math.round((x - st.camera.cx) * S + W / 2), Math.round((y - st.camera.cy) * S + H / 2)];
};
function region(a, st, [x0, y0, x1, y1]) {
  const [p0, q0] = toScreen(st, x0, y0);
  const [p1, q1] = toScreen(st, x1, y1);
  const out = [];
  for (let y = Math.max(0, q0); y <= Math.min(H - 1, q1); y++) for (let x = Math.max(0, p0); x <= Math.min(W - 1, p1); x++) out.push((y * W + x) * 4);
  return out;
}

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test(`${ID}: figures, kun and gulls hold on twos; camera and flight run every frame`, () => {
  const a = evaluate({}, {}, 180, 0).styleState;
  const b = evaluate({}, {}, 181, 0).styleState;
  assert.equal(a.poseFrame, b.poseFrame);
  assert.equal(a.boilStep, b.boilStep);
  assert.deepEqual(a.fisher, b.fisher, 'the fisherman changes pose at 12 fps');
  assert.notDeepEqual(a.camera, b.camera, 'the page pull-back is smooth at 24 fps');
  assert.notEqual(a.gulls[0].x, b.gulls[0].x, 'gulls fly every frame');
  const ones = evaluate({}, { boilStep: 1 }, 181, 0).styleState;
  assert.notEqual(ones.poseFrame, a.poseFrame, 'boilStep 1 animates on ones');
});

test(`${ID}: line before colour — the page is ink on paper until the spout, then most of it is tinted`, () => {
  const ink = frameAt(3);
  assert.ok(share(ink, (a, i) => washed(a, i) > 0.1) < 0.002, 'no wash before the kun spouts');
  assert.ok(share(ink, (a, i) => luma(a, i) < 170) > 0.01, 'the pen has drawn the harbour');
  assert.equal(stateAt(3.3).penDone, 1, 'the pen finishes the page …');
  assert.equal(stateAt(3.3).colourStarted, false, '… before any colour goes down');
  const full = frameAt(9.6);
  assert.ok(share(full, (a, i) => washed(a, i) > 0.1) > 0.4, 'colour has reached most of the page');
});

test(`${ID}: ink is one warm sepia and paper white is the brightest value`, () => {
  const ink = frameAt(3);
  for (let i = 0; i < ink.length; i += 4) {
    assert.ok(ink[i] + 2 >= ink[i + 1] && ink[i + 1] + 2 >= ink[i + 2], 'every pixel sits on the paper–sepia line (warm, r ≥ g ≥ b)');
  }
  const paperL = 0.2126 * 0xf3 + 0.7152 * 0xec + 0.0722 * 0xdc;
  const full = frameAt(9.6);
  let max = 0;
  for (let i = 0; i < full.length; i += 4) max = Math.max(max, luma(full, i));
  assert.ok(max <= paperL * 1.06, `nothing is brighter than paper (max ${max.toFixed(1)} vs paper ${paperL.toFixed(1)})`);
});

test(`${ID}: wash is misregistered from the line by the misregister offset`, () => {
  const centroidX = (L) => {
    let sx = 0, sw = 0;
    for (let i = 0; i < L.n; i++) {
      const w = 1 - L.wr[i];
      sx += (i % L.w) * w; sw += w;
    }
    return sx / sw;
  };
  const shape = ellShape(60, 40, 22, 16);
  const still = makeLayer(120, 80);
  tint(still, shape, [0.3, 0.5, 0.7], { a: 0.6, jit: 0, gran: 0, vary: 0, seed: 5 });
  const moved = makeLayer(120, 80);
  tint(moved, shape, [0.3, 0.5, 0.7], { a: 0.6, jit: 0, gran: 0, vary: 0, seed: 5, dx: 4, dy: 2.4 });
  const shift = centroidX(moved) - centroidX(still);
  assert.ok(Math.abs(shift - 4) < 0.6, `wash centroid shifts by the offset (${shift.toFixed(2)})`);
});

test(`${ID}: dried edges pool pigment and the wet front is darker than the dried wash`, () => {
  const L = makeLayer(120, 80);
  tint(L, ellShape(60, 40, 30, 24), [0.3, 0.5, 0.7], { a: 0.6, jit: 0, gran: 0, vary: 0, layers: 1, rim: 0.5, rimW: 4 });
  const rimV = 1 - L.wr[40 * 120 + 32];
  const midV = 1 - L.wr[40 * 120 + 60];
  assert.ok(rimV > midV * 1.25, `rim ${rimV.toFixed(3)} darker than centre ${midV.toFixed(3)}`);
  assert.equal(washPigment(0), 0);
  assert.equal(washPigment(-1), 0);
  let peak = 0;
  for (let e = 0; e <= 0.5; e += 0.01) peak = Math.max(peak, washPigment(e));
  assert.ok(peak > 1.4, 'the band just behind the front carries extra pigment');
  assert.ok(Math.abs(washPigment(2) - 1) < 1e-6, 'once dry the wash settles at full strength');
});

test(`${ID}: pen strokes overshoot, taper and draw on without changing what is already drawn`, () => {
  const st = pen([[10, 40], [110, 40]], { w: 3, over: 6, seed: 9, gap: 0 });
  assert.ok(st.xs[0] < 10 && st.xs[st.n - 1] > 110, 'the line runs past both ends');
  assert.ok(st.wd[0] < st.wd[Math.floor(st.n / 2)], 'the stroke starts thin');
  const half = makeLayer(120, 80);
  inkStroke(half, st, { p: 0.5 });
  const done = makeLayer(120, 80);
  inkStroke(done, st, { p: 1 });
  for (let x = 2; x < 50; x++) for (let y = 30; y < 50; y++) {
    const i = y * 120 + x;
    assert.ok(Math.abs(half.ink[i] - done.ink[i]) < 1e-6, 'drawn part is identical mid-stroke and when finished');
  }
  let max = 0;
  for (const v of done.ink) max = Math.max(max, v);
  assert.ok(max <= 0.96 + 1e-6 && max > 0.9, 'fineliner coverage tops out at 96 %');
});

test(`${ID}: the still page does not boil; the figures do`, () => {
  const a = stateAt(220 / 24), b = stateAt(221 / 24), c = stateAt(223 / 24);
  assert.deepEqual(a.camera, c.camera, 'camera is parked on the whole page');
  const fa = studio.paint(a, W, H), fb = studio.paint(b, W, H), fc = studio.paint(c, W, H);
  for (const i of region(fa, a, [1400, 790, 1700, 880])) {
    assert.equal(fa[i], fc[i], 'boats and water stay put frame to frame');
  }
  const fisher = region(fa, a, [1080, 540, 1150, 650]);
  assert.ok(fisher.every((i) => fa[i] === fb[i]), 'same pose frame, same drawing');
  assert.ok(fisher.some((i) => fa[i] !== fc[i]), 'next pose frame re-draws the figure');
});

test(`${ID}: the whole page frays at the edges and leaves the lower-left margin for the pen`, () => {
  const st = stateAt(9.6);
  const full = frameAt(9.6);
  const top = [];
  for (let x = 0; x < W; x++) top.push(x * 4);
  assert.ok(top.filter((i) => washed(full, i) < 0.06).length / top.length > 0.9, 'the top row is bare paper');
  const margin = region(full, st, [90, 1085, 600, 1115]);
  assert.ok(margin.every((i) => washed(full, i) < 0.06), 'the lower-left margin under the note is unpainted');
  const before = stateAt(7.3);
  const sign = region(frameAt(7.3), before, TITLE_BOX);
  assert.ok(sign.every((i) => luma(frameAt(7.3), i) > 150), 'nothing written in the margin before the title');
  assert.ok(region(full, st, TITLE_BOX).some((i) => luma(full, i) < 120), 'title strokes are there after');
  assert.equal(GLYPHS['北'].length, 5);
  assert.equal(GLYPHS['冥'].length, 10);
});

test(`${ID}: colour spreads out from the spout`, () => {
  const st = stateAt(5.2);
  assert.ok(st.colourStarted);
  const f = frameAt(5.2);
  const near = region(f, st, [SPOUT.x - 120, SPOUT.y + 60, SPOUT.x + 120, SPOUT.y + 140]);
  const far = region(f, st, [PAGE_W - 360, 300, PAGE_W - 200, 380]);
  const tinted = (list) => list.filter((i) => washed(f, i) > 0.1).length / Math.max(1, list.length);
  assert.ok(tinted(near) > 0.6, 'the sea under the spout is coloured');
  assert.ok(far.length === 0 || tinted(far) < 0.2, 'the far town is still ink only');
});

test(`${ID}: paint is deterministic`, () => {
  const st = stateAt(6.4);
  assert.deepEqual(studio.paint(st, W, H), studio.paint(st, W, H));
});

test(`${ID}: the pixel filter turns any frame into pen and wash`, () => {
  const w = 96, h = 54;
  const src = new Uint8ClampedArray(w * h * 4);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) {
    const inside = (x - 48) ** 2 + (y - 27) ** 2 < 300;
    src[i] = inside ? 40 : 90; src[i + 1] = inside ? 120 : 160; src[i + 2] = inside ? 200 : 90; src[i + 3] = 255;
  }
  const h0 = compMod.create({}, {});
  h0.apply(0, 0);
  const early = h0.object.process(src, [w, h]);
  assert.ok(share(early, (a, i) => chroma(a, i) > 40) === 0, 'before colour arrives the filter returns ink on paper');
  assert.ok(share(early, (a, i) => luma(a, i) < 140) > 0.01, 'edges become pen lines');
  h0.apply(230, 0);
  const late = h0.object.process(src, [w, h]);
  assert.ok(share(late, (a, i) => chroma(a, i) > 40) > 0.3, 'later the source colours arrive as wash');
});
