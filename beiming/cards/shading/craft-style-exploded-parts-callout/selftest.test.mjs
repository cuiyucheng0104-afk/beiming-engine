import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import card from './card.json' with { type: 'json' };
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'exploded-parts-callout';
const FPS = evalMod.NATIVE_FPS;
const LAST = Math.round(evalMod.DURATION_SEC * FPS) - 1;
const defaults = Object.fromEntries(Object.entries(card.params).map(([k, p]) => [k, p.default]));
const at = (f, params = defaults) => evalMod.evaluate(makeTestCtx(5310, ID), params, f, 0).styleState;
const atSec = (s, params) => at(Math.round(s * FPS), params);

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { accentColor: '#3A8CF0', explodeGap: 1.3, liftStagger: 0.25, cardGlow: 0.4 },
  frames: [0, 96, 192],
});

/** 某层合拢时的包围范围加上当前升起量。 */
function span(st, id) {
  const [lo, hi] = evalMod.LAYER_SPAN[id];
  const lift = id === 'screws' ? Math.min(...st.lifts.screws) : st.lifts[id];
  return [lo + lift, hi + lift];
}

test(`${ID}: layers leave top first, sit closed before the hit, and hang with even gaps once apart`, () => {
  const order = ['cover', 'needle', 'card', 'bowl'];
  const sched = evalMod.liftSchedule(defaults.liftStagger);
  for (let i = 1; i < order.length; i++) assert.ok(sched[order[i]] > sched[order[i - 1]], `${order[i]} leaves after ${order[i - 1]}`);
  assert.equal(sched.base, Infinity, 'the base never leaves the floor');
  for (const s of [0, 1.5, evalMod.CUE.lift - 0.05]) {
    const st = atSec(s);
    for (const id of order) assert.equal(st.lifts[id], 0, `${id} closed at ${s}s`);
    assert.ok(st.lifts.screws.every((v) => v === 0), `screws seated at ${s}s`);
  }
  const apart = atSec(6.2);
  const stack = ['base', 'bowl', 'card', 'needle', 'cover', 'screws'];
  const gaps = [];
  let ceiling = span(apart, 'base')[1];
  for (const id of stack.slice(1)) {
    const [lo, hi] = span(apart, id);
    gaps.push(lo - ceiling);
    ceiling = Math.max(ceiling, hi);
  }
  for (const g of gaps) assert.ok(Math.abs(g - evalMod.LAYER_GAP_MM) < 2.5, `gap ${g.toFixed(2)} mm near ${evalMod.LAYER_GAP_MM}`);
  assert.ok(Math.max(...gaps) / Math.min(...gaps) < 1.4, 'gaps read as even');
});

test(`${ID}: the lift curve starts and lands smoothly, and the screws rise as a wave`, () => {
  assert.equal(evalMod.liftEase(0), 0);
  assert.ok(Math.abs(evalMod.liftEase(1) - 1) < 1e-12);
  assert.ok(evalMod.liftEase(0.04) < 0.01, 'smooth start');
  assert.ok(1 - evalMod.liftEase(0.9) < 0.03, 'long settle');
  for (let u = 0.01; u <= 1; u += 0.01) assert.ok(evalMod.liftEase(u) >= evalMod.liftEase(u - 0.01) - 1e-12, 'monotone');
  const st = atSec(evalMod.CUE.lift + 0.12);
  const order = evalMod.screwOrder();
  for (let i = 1; i < order.length; i++) {
    assert.ok(st.lifts.screws[order[i]] <= st.lifts.screws[order[i - 1]], 'later screws trail the earlier ones');
  }
});

test(`${ID}: camera rail never overshoots a key`, () => {
  const rail = evalMod.RAIL;
  for (let c = 0; c < rail[0].length - 1; c++) {
    for (let i = 0; i < rail.length - 1; i++) {
      const a = rail[i][c + 1];
      const b = rail[i + 1][c + 1];
      for (let k = 0; k <= 40; k++) {
        const t = rail[i][0] + ((rail[i + 1][0] - rail[i][0]) * k) / 40;
        const v = evalMod.railValue(t, c);
        assert.ok(v >= Math.min(a, b) - 1e-9 && v <= Math.max(a, b) + 1e-9, `component ${c} stays between keys ${i} and ${i + 1}`);
      }
    }
  }
});

test(`${ID}: callouts sit in one fixed column, stay whole in frame, keep their spacing, and wait for their layer`, () => {
  const [W, H] = [1280, 720];
  const col = Math.round(evalMod.CALLOUT_COLUMN_X * W);
  const sched = evalMod.liftSchedule(defaults.liftStagger);
  for (let f = 0; f <= LAST; f += 4) {
    const st = at(f);
    const items = evalMod.placeCallouts(st, W, H);
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      assert.equal(it.x, col, 'column x never moves');
      if (it.leader > 0) {
        assert.ok(it.id === 'base' || st.t >= sched[it.id], `${it.id} label waits for its layer`);
        const [x0, y0, x1, y1] = it.box;
        assert.ok(x0 >= 0 && y0 >= 0 && x1 <= W && y1 <= H, `${it.id} label inside the frame at ${st.t.toFixed(2)}s`);
        assert.ok(it.ax >= 0 && it.ax <= W && it.ay >= 0 && it.ay <= H, `${it.id} anchor on screen`);
        assert.ok(it.ax < col - 30, `${it.id} anchor left of the column`);
      }
      if (i > 0) assert.ok(it.y - items[i - 1].y >= evalMod.CALLOUT_MIN_GAP * H - 1e-6, 'labels keep their spacing');
    }
  }
  const end = at(LAST);
  assert.ok(end.callouts.every((c) => c.leader === 1 && c.text === 1), 'every part is labelled in the closing sheet');
});

test(`${ID}: every number on screen comes from the model`, () => {
  const M = evalMod.MODEL;
  const nums = (s) => (s.match(/[0-9]+(\.[0-9]+)?/g) ?? []).map(Number);
  const want = {
    cover: [2 * M.bezel.r],
    needle: [2 * M.needle.halfL, 2 * M.needle.halfW],
    card: [2 * M.card.r],
    bowl: [2 * M.bowl.r, M.bowl.top - M.bowl.bottom],
    base: [2 * M.base.r, M.base.h],
  };
  for (const layer of evalMod.STACK) assert.deepEqual(nums(layer.spec), want[layer.id], `${layer.id} spec`);
  const early = atSec(2.0).dims;
  assert.deepEqual(early.map((d) => nums(d.text)[0]), [2 * M.base.r, M.bezel.top]);
  assert.deepEqual(atSec(evalMod.CUE.lift).dims, [], 'dimension lines are gone before the parts move');
  // 尺寸线两端的世界距离等于它写的数
  const w = early.find((d) => d.id === 'width');
  assert.ok(Math.abs(Math.hypot(w.a[0] - w.b[0], w.a[2] - w.b[2]) - 2 * M.base.r) < 1e-9);
  const hgt = early.find((d) => d.id === 'height');
  assert.ok(Math.abs(hgt.b[1] - hgt.a[1] - M.bezel.top) < 1e-9);
});

test(`${ID}: the needle settles north before the parts move; the card lights up only after the studio dims`, () => {
  assert.ok(Math.abs(evalMod.needleHeading(0) - evalMod.NORTH_ANGLE) > 0.3, 'starts swung off north');
  assert.ok(Math.abs(evalMod.needleHeading(evalMod.CUE.lift) - evalMod.NORTH_ANGLE) < 0.03, 'settled by the lift');
  assert.equal(atSec(5.9).lights.lume, 0);
  assert.ok(Math.abs(atSec(7).lights.lume - defaults.cardGlow) < 1e-9);
  assert.ok(atSec(7).lights.key < atSec(5).lights.key, 'key light dims for the glow');
});

test(`${ID}: dark ground, brighter product, and the accent lands only on the needle's north half`, () => {
  const [W, H] = [320, 180];
  const st = atSec(5.8);
  const img = compMod.renderScene(st, W, H).slice();
  const lum = (i) => 0.2126 * img[i] + 0.7152 * img[i + 1] + 0.0722 * img[i + 2];
  let corner = 0;
  let cn = 0;
  for (const [x0, y0] of [[0, 0], [W - 20, 0], [0, H - 20], [W - 20, H - 20]]) {
    for (let y = y0; y < y0 + 20; y++) for (let x = x0; x < x0 + 20; x++) { corner += lum((y * W + x) * 4); cn++; }
  }
  let maxProduct = 0;
  for (let y = 0; y < H; y++) for (let x = Math.round(W * 0.2); x < Math.round(W * 0.55); x++) maxProduct = Math.max(maxProduct, lum((y * W + x) * 4));
  assert.ok(corner / cn < 40, `ground stays dark (${(corner / cn).toFixed(1)})`);
  assert.ok(maxProduct > 180, 'product carries the brightest values');

  const blue = compMod.renderScene(atSec(5.8, { ...defaults, accentColor: '#2F7BFF' }), W, H);
  const view = evalMod.makeView(st.camera, W, H);
  const N = evalMod.MODEL.needle;
  const h = st.needle.heading;
  const xs = [];
  const ys = [];
  for (const u of [-N.halfL, N.halfL]) {
    for (const v of [-N.halfW, N.halfW]) {
      for (const y of [N.y, N.y + N.capH]) {
        const p = view.project([u * Math.cos(h) - v * Math.sin(h), y + st.lifts.needle, u * Math.sin(h) + v * Math.cos(h)]);
        xs.push(p.x); ys.push(p.y);
      }
    }
  }
  const pad = 14;
  let changed = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (img[i] === blue[i] && img[i + 1] === blue[i + 1] && img[i + 2] === blue[i + 2]) continue;
      changed++;
      assert.ok(x >= Math.min(...xs) - pad && x <= Math.max(...xs) + pad && y >= Math.min(...ys) - pad && y <= Math.max(...ys) + pad,
        `accent change at (${x}, ${y}) lies on the needle`);
    }
  }
  assert.ok(changed > 20, 'the needle actually carries the accent');
});

test(`${ID}: the scene renderer is deterministic across out-of-order frames`, () => {
  const [W, H] = [96, 54];
  const a = compMod.renderScene(atSec(9.1), W, H).slice();
  compMod.renderScene(atSec(0.8), W, H);
  const b = compMod.renderScene(atSec(9.1), W, H).slice();
  assert.deepEqual(a, b);
});

test(`${ID}: on-screen text only uses glyphs from the repo font subsets or the card's own stroke glyphs`, () => {
  const cmap = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const brush = cmap('MaShanZheng-400.woff2');
  const sans = cmap('NotoSansSC-var.woff2');
  const latin = ['Barlow-400.woff2', 'Barlow-500.woff2'].map(cmap);
  const has = (set, ch) => set.has(ch.codePointAt(0));
  const end = at(LAST);
  for (const ch of end.title.brush) assert.ok(has(brush, ch), `brush glyph ${ch}`);
  for (const ch of end.title.line) assert.ok(has(sans, ch), `sans glyph ${ch}`);
  for (const layer of evalMod.STACK) {
    for (const ch of layer.name) assert.ok(compMod.PART_GLYPHS[ch], `stroke glyph ${ch}`);
    for (const ch of layer.spec) assert.ok(compMod.PART_GLYPHS[ch] || latin.every((L) => has(L, ch)), `spec glyph ${ch}`);
  }
  const texts = [...atSec(2).dims].map((d) => d.text).concat(end.callouts.map((c) => c.index));
  for (const s of texts) for (const ch of s) assert.ok(latin.every((L) => has(L, ch)), `latin glyph ${ch}`);
  for (const s of compMod.SCREEN_TEXT.brush) for (const ch of s) assert.ok(has(brush, ch));
  for (const s of compMod.SCREEN_TEXT.sans) for (const ch of s) assert.ok(has(sans, ch));
  for (const s of compMod.SCREEN_TEXT.latin) for (const ch of s) assert.ok(latin.every((L) => has(L, ch)), `latin list glyph ${ch}`);
});
