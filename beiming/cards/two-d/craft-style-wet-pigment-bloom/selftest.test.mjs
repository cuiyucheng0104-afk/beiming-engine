import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { BOAT_AT, GLYPH_SETS, NOTES, SAIL_BOX, absorbOf, layStroke, layWash, makeDesk, makeStudio, pigmentFilter, prepStroke, prepWash } = compMod;
const { CARD_ID: ID, DROP, HORIZON_Y, NATIVE_FPS, VIEW_W, evaluate } = evalMod;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { paperTint: '#f3ecdc', accentPigment: '#b83a2a', pigmentLoad: 1.25, dryBrush: 0.85, edgePool: 1.3, granulation: 0.9 },
  invalidParams: { edgePool: 5 },
  frames: [30, 240, 480],
});

const stateAt = (sec, params = {}) => evaluate({}, params, Math.round(sec * NATIVE_FPS), 0).styleState;
const W = 640;
const H = 360;
const studio = makeStudio(stateAt(0).params);
const frames = new Map();
const frameAt = (sec) => {
  if (!frames.has(sec)) frames.set(sec, { st: stateAt(sec), rgba: studio.paint(stateAt(sec), W, H).slice() });
  return frames.get(sec);
};
const luma = (a, i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
/** 纸面坐标 → 这一帧的屏幕像素。 */
const toScreen = (st, x, y) => {
  const S = (st.camera.s * W) / VIEW_W;
  return [(x - st.camera.cx) * S + W / 2, (y - st.camera.cy) * S + H / 2];
};
function meanLuma(rgba, st, [x0, y0, x1, y1]) {
  const [a, b] = toScreen(st, x0, y0), [c, d] = toScreen(st, x1, y1);
  let sum = 0, n = 0;
  for (let y = Math.round(b); y <= Math.round(d); y++) for (let x = Math.round(a); x <= Math.round(c); x++) { sum += luma(rgba, (y * W + x) * 4); n++; }
  return sum / n;
}
/** 同一镜头下什么都还没画的纸。 */
function barePaper(st) {
  const paint = Object.fromEntries(Object.keys(st.paint).map((k) => [k, 0]));
  return studio.paint({ ...st, paint, bloom: { radius: 0, marks: [] }, rings: st.rings.map(() => -1) }, W, H).slice();
}
const isVermilion = (a, i) => a[i] > 120 && a[i] - a[i + 1] > 50 && a[i] - a[i + 2] > 50;
const deskOd = (desk, i) => desk.r[i] + desk.g[i] + desk.b[i];
const BLUE = absorbOf('#2f5c80');
const XF = { k: 1, ox: 0, oy: 0 };

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test(`${ID}: 60 fps on ones — bloom, camera and brush all move every single frame`, () => {
  assert.equal(NATIVE_FPS, 60);
  const a = evaluate({}, {}, 60, 0).styleState, b = evaluate({}, {}, 61, 0).styleState;
  assert.notEqual(a.bloom.radius, b.bloom.radius, 'the bloom spreads every frame');
  const c = evaluate({}, {}, 130, 0).styleState, d = evaluate({}, {}, 131, 0).styleState;
  assert.notDeepEqual(c.camera, d.camera, 'the pull-back is smooth at 60 fps');
  assert.notEqual(c.paint.skyWarm, d.paint.skyWarm, 'the wash front travels every frame');
  const e = evaluate({}, {}, 400, 0).styleState, f = evaluate({}, {}, 401, 0).styleState;
  assert.notEqual(e.boat.dy, f.boat.dy, 'the boat bobs every frame');
});

test(`${ID}: finished paint never boils — with camera, boat and ripples held, two late frames are identical`, () => {
  const a = stateAt(9.0), b = stateAt(9.6);
  for (const v of Object.values(a.paint)) assert.equal(v, 1, 'everything is painted by 9 s');
  const held = { ...b, camera: a.camera, boat: a.boat, rings: a.rings };
  const pa = studio.paint(a, W, H).slice(), pb = studio.paint(held, W, H).slice();
  assert.deepEqual(pb, pa);
});

test(`${ID}: transparent pigment — crossing strokes are darker than either alone, never pure black`, () => {
  const mk = (path) => prepStroke({ path, width: 20, pigment: 'seaBlue', density: 0.6, dry: 0, profile: 'even', seed: 5 });
  const h = mk([[20, 100], [180, 100]]), v = mk([[100, 20], [100, 180]]);
  const only = (strokes) => {
    const desk = makeDesk(200, 200);
    for (const s of strokes) layStroke(desk, XF, s, { kv: BLUE, gran: 0 });
    return deskOd(desk, 100 * 200 + 100);
  };
  const one = only([h]), other = only([v]), both = only([h, v]);
  assert.ok(both > one * 1.8 && both > other * 1.8, `overlap adds density (${one.toFixed(2)}, ${other.toFixed(2)} → ${both.toFixed(2)})`);
  // 同一笔自己拐回来不叠深。
  const loop = only([mk([[40, 100], [160, 100], [160, 101], [40, 101]])]);
  assert.ok(loop < one * 1.2, `a stroke does not darken itself (${loop.toFixed(2)} vs ${one.toFixed(2)})`);
  let minL = 255;
  const { rgba } = frameAt(9.0);
  for (let i = 0; i < rgba.length; i += 4) minL = Math.min(minL, luma(rgba, i));
  assert.ok(minL > 12, `darkest pigment is still not black (${minL.toFixed(1)})`);
});

test(`${ID}: paper is the white — no pixel is lighter than the bare paper under it, and a paper-light band holds the horizon`, () => {
  const { st, rgba } = frameAt(9.0);
  const bare = barePaper(st);
  let worst = 0;
  for (let i = 0; i < rgba.length; i += 4) for (let c = 0; c < 3; c++) worst = Math.max(worst, rgba[i + c] - bare[i + c]);
  assert.ok(worst <= 1, `paint only darkens paper (max lift ${worst})`);
  const band = meanLuma(rgba, st, [260, 321, 620, 326]);
  const bandBare = meanLuma(bare, st, [260, 321, 620, 326]);
  assert.ok(band > 0.93 * bandBare, `the glow above the horizon is unpainted paper (${band.toFixed(1)} vs ${bandBare.toFixed(1)})`);
  const sky = meanLuma(rgba, st, [260, 240, 620, 290]);
  assert.ok(sky < band - 6, 'the warm wash above it is visibly painted');
});

test(`${ID}: a wash pools darker along its drying edge than in its middle`, () => {
  const M = prepWash({ poly: [[50, 50], [250, 50], [250, 150], [50, 150]], pigment: 'seaBlue', density: 0.4, jitter: 0, poolRadius: 5, seed: 3 });
  const desk = makeDesk(300, 200);
  layWash(desk, XF, M, { kv: BLUE, gran: 0, pool: 0.8 });
  const mid = deskOd(desk, 100 * 300 + 150), rim = deskOd(desk, 100 * 300 + 51);
  assert.ok(rim > mid * 1.4, `edge ${rim.toFixed(3)} vs middle ${mid.toFixed(3)}`);
  const none = makeDesk(300, 200);
  layWash(none, XF, M, { kv: BLUE, gran: 0, pool: 0 });
  assert.ok(Math.abs(deskOd(none, 100 * 300 + 51) - deskOd(none, 100 * 300 + 150)) < 0.05, 'edgePool 0 gives a flat wash');
});

function strokeGaps(dry) {
  const P = prepStroke({ path: [[20, 50], [420, 50]], width: 24, pigment: 'seaBlue', density: 0.6, dry, profile: 'even', seed: 9 });
  const desk = makeDesk(440, 100);
  layStroke(desk, XF, P, { kv: [1, 0, 0], gran: 0, pool: 0 });
  const frac = (xa, xb) => {
    let gap = 0, n = 0;
    for (let y = 44; y <= 56; y++) for (let x = xa; x < xb; x++) { n++; if (desk.r[y * 440 + x] < 0.35 * 0.6) gap++; }
    return gap / n;
  };
  return { all: frac(30, 410), head: frac(30, 150), tail: frac(290, 410) };
}
test(`${ID}: dry brush leaves flying white between bristles, more toward the tail; a wet brush barely does`, () => {
  const dry = strokeGaps(0.8), wet = strokeGaps(0);
  assert.ok(dry.all > 0.15, `dry stroke shows paper (${dry.all.toFixed(3)})`);
  assert.ok(wet.all < 0.02, `wet stroke is solid (${wet.all.toFixed(3)})`);
  assert.ok(dry.tail > dry.head, `paint runs out along the stroke (${dry.head.toFixed(3)} → ${dry.tail.toFixed(3)})`);
});

test(`${ID}: a stroke painted halfway equals the finished stroke over the part already painted`, () => {
  const P = prepStroke({ path: [[20, 50], [220, 60], [420, 50]], width: 18, pigment: 'seaBlue', density: 0.6, dry: 0.7, profile: 'load', seed: 12 });
  const half = makeDesk(440, 110), full = makeDesk(440, 110);
  layStroke(half, XF, P, { kv: BLUE, done: 0.5 });
  layStroke(full, XF, P, { kv: BLUE, done: 1 });
  let painted = 0;
  for (let y = 0; y < 110; y++) {
    for (let x = 0; x < 190; x++) {
      const i = y * 440 + x;
      assert.equal(half.r[i], full.r[i], `pixel ${x},${y} changed after being painted`);
      if (full.r[i] > 0) painted++;
    }
  }
  assert.ok(painted > 1500, 'the compared region really holds paint');
  assert.equal(half.r[55 * 440 + 400], 0, 'the unpainted tail is still bare');
});

test(`${ID}: depth by layers — the far isles are lighter than the near isles`, () => {
  const { st, rgba } = frameAt(9.0);
  const far = meanLuma(rgba, st, [1040, 270, 1080, 284]);
  const near = meanLuma(rgba, st, [1300, 300, 1340, 312]);
  assert.ok(far > near + 8, `far ${far.toFixed(1)} vs near ${near.toFixed(1)}`);
});

test(`${ID}: the opening drop blooms — darker rim at the front than near where it landed, bare paper beyond`, () => {
  const { st, rgba } = frameAt(0.8);
  const [cx, cy] = toScreen(st, DROP.x, DROP.y);
  const row = Math.round(cy);
  const S = (st.camera.s * W) / VIEW_W;
  const reach = st.bloom.radius * S;
  const at = (dx) => luma(rgba, (row * W + Math.round(cx + dx)) * 4);
  let darkest = 255;
  for (let dx = Math.round(reach * 0.6); dx < reach * 1.25; dx++) darkest = Math.min(darkest, at(dx));
  assert.ok(darkest < at(0) - 8, `pigment pooled at the front (${darkest.toFixed(1)} vs ${at(0).toFixed(1)} at the drop)`);
  assert.ok(at(Math.round(reach * 1.6)) > at(0) + 15, 'beyond the front the paper is still bare');
  const early = frameAt(0.2);
  let painted = 0;
  for (let i = 0; i < early.rgba.length; i += 4) if (luma(early.rgba, i) < 170) painted++;
  assert.equal(painted, 0, 'before the drop lands the page is blank');
});

test(`${ID}: vermilion is reserved for the sail alone, and appears only once the sail is painted`, () => {
  const { st, rgba } = frameAt(9.0);
  const [sx0, sy0] = toScreen(st, BOAT_AT.x + SAIL_BOX.x0 - 6, BOAT_AT.y + SAIL_BOX.y0 - 6);
  const [sx1, sy1] = toScreen(st, BOAT_AT.x + SAIL_BOX.x1 + 6, BOAT_AT.y + SAIL_BOX.y1 + 6);
  let red = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!isVermilion(rgba, (y * W + x) * 4)) continue;
      red++;
      assert.ok(x >= sx0 && x <= sx1 && y >= sy0 && y <= sy1, `stray vermilion at ${x},${y}`);
    }
  }
  assert.ok(red > 300 && red < 0.03 * W * H, `the sail is the one accent (${red} px)`);
  const before = frameAt(4.3).rgba;
  for (let i = 0; i < before.length; i += 4) assert.ok(!isVermilion(before, i), 'no vermilion before the sail');
});

test(`${ID}: on-screen words use only glyphs inside the repo's three font subsets`, () => {
  for (const note of NOTES) {
    assert.ok(note.key in evaluate({}, {}, 0, 0).styleState.paint, `${note.key} has a painting cue`);
    for (const part of note.parts) {
      const allowed = GLYPH_SETS[part.family];
      assert.ok(allowed, `unknown family ${part.family}`);
      for (const ch of part.text) assert.ok(allowed.includes(ch), `"${ch}" is not in the ${part.family} subset`);
    }
  }
  const src = fs.readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  assert.equal(/sans-serif|monospace|\bserif\b/.test(src), false, 'no generic fallback family is ever requested');
});

test(`${ID}: the pixel filter paints below paper in banded values, and bleeds less as the paper dries`, () => {
  const w = 96, h = 54;
  const img = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4, on = x >= 48;
      img[o] = on ? 40 : 230; img[o + 1] = on ? 70 : 225; img[o + 2] = on ? 110 : 210; img[o + 3] = 255;
    }
  }
  const sharp = (out) => {
    let g = 0;
    for (let y = 10; y < 44; y++) { const i = (y * w + 47) * 4, j = (y * w + 48) * 4; g += Math.abs(luma(out, i) - luma(out, j)); }
    return g;
  };
  const wet = pigmentFilter(img, w, h, stateAt(0.5)), dry = pigmentFilter(img, w, h, stateAt(9.5));
  assert.ok(sharp(dry) > sharp(wet) * 1.2, `drier paper keeps a crisper edge (${sharp(wet).toFixed(0)} → ${sharp(dry).toFixed(0)})`);
  const paper = [0xef, 0xe6, 0xd3];
  for (let i = 0; i < dry.length; i += 4) for (let c = 0; c < 3; c++) assert.ok(dry[i + c] <= paper[c] * 1.08 + 1, 'filter output never outshines the paper');
  assert.ok(luma(dry, (27 * w + 80) * 4) < luma(dry, (27 * w + 15) * 4) - 60, 'dark areas become dense pigment');
});

test(`${ID}: the boat sits on the water and the sea reaches the horizon`, () => {
  const { st } = frameAt(9.0);
  assert.ok(BOAT_AT.y > HORIZON_Y + 100, 'the boat floats in the sea, below the horizon');
  assert.ok(st.bloom.radius > 600, 'the bloom has spread over the whole sea');
});
