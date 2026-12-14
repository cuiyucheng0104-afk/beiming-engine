import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import card from './card.json' with { type: 'json' };
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'camera.craft-style-scroll-sheet-pan';
const FPS = evalMod.NATIVE_FPS;
const LAST = FPS * evalMod.DURATION_SEC - 1;
const ctx = makeTestCtx(7301, 'scroll-sheet-pan');
const at = (f, params = {}) => evalMod.evaluate(ctx, params, f, 0).styleState;
const luma = (b, o) => 0.2126 * b[o] + 0.7152 * b[o + 1] + 0.0722 * b[o + 2];

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { cutPitch: 7, flickerHz: 8, redMinPx: 5.5, paperColor: '#f4ecd8' },
  invalidParams: { flickerHz: 30 },
  frames: [24, 150, 270],
});

function field(st, W, H) {
  const out = new Uint8ClampedArray(W * H * 4);
  const layers = new Uint8Array(W * H);
  compMod.renderField(st, W, H, out, { layers });
  return { out, layers };
}

test(`${ID}: PARAMS_SPEC matches card.json`, () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test(`${ID}: one take: a single cut hidden in full paper, every other frame the camera keeps moving without jumps`, () => {
  let cuts = 0;
  let prev = at(0);
  for (let f = 1; f <= LAST; f++) {
    const st = at(f);
    const a = prev.camera, b = st.camera;
    const move = Math.hypot(b.pos[0] - a.pos[0], b.pos[1] - a.pos[1], b.pos[2] - a.pos[2]);
    const turn = Math.hypot(b.yaw - a.yaw, b.pitch - a.pitch) * 180 / Math.PI;
    if (a.take !== b.take) {
      cuts++;
      assert.ok(prev.whiteout > 0.95 && st.whiteout > 0.95, `cut at frame ${f} must sit inside full paper`);
    } else {
      assert.ok(move > 1e-4, `frame ${f}: the camera must move on every frame`);
      assert.ok(move < 0.6, `frame ${f}: camera jumps ${move.toFixed(3)} m`);
      assert.ok(turn < 1.2, `frame ${f}: view turns ${turn.toFixed(2)} deg in one frame`);
    }
    prev = st;
  }
  assert.equal(cuts, 1, 'exactly one designed cut');
});

test(`${ID}: the pass through the steam keeps the frame white for under half a second`, () => {
  let white = 0;
  for (let f = 0; f <= LAST; f++) {
    const w = at(f).whiteout;
    if (w > 0.5) white++;
    if (f / FPS < 5.5 || f / FPS > 6.7) assert.equal(w, 0, `no paper outside the steam at frame ${f}`);
  }
  assert.ok(white > 0 && white / FPS < 0.5, `full paper lasts ${(white / FPS).toFixed(2)} s`);
});

test(`${ID}: the sheet breathes at flickerHz whatever the output rate`, () => {
  for (const hz of [12, 8]) {
    const seen = new Set();
    for (let f = 30; f < 60; f++) seen.add(at(f, { flickerHz: hz }).printIdx);
    assert.equal(seen.size, hz, `${hz} Hz breath gives ${seen.size} steps per second`);
  }
});

test(`${ID}: sky cuts live in direction space: moving the camera without turning it leaves the sky untouched`, () => {
  const W = 96, H = 54;
  const st = at(270);
  const moved = { ...st, camera: { ...st.camera, pos: [st.camera.pos[0] + 7.3, st.camera.pos[1] + 0.4, st.camera.pos[2] - 3.1] } };
  const a = field(st, W, H), b = field(moved, W, H);
  let n = 0;
  for (let i = 0; i < W * H; i++) {
    if (a.layers[i] !== compMod.LAYER.sky || b.layers[i] !== compMod.LAYER.sky) continue;
    n++;
    for (let c = 0; c < 3; c++) assert.equal(a.out[i * 4 + c], b.out[i * 4 + c], `sky pixel ${i} changed with camera translation`);
  }
  assert.ok(n > W * H * 0.15, `enough shared sky to compare (${n})`);
});

test(`${ID}: sea cuts are anchored to the world: the same camera turn shows them, a sideways step moves them`, () => {
  const W = 320, H = 180;
  const st = at(120);
  const moved = { ...st, camera: { ...st.camera, pos: [st.camera.pos[0] + 0.37, st.camera.pos[1], st.camera.pos[2]] } };
  const a = field(st, W, H), b = field(moved, W, H);
  let seaDiff = 0;
  for (let i = 0; i < W * H; i++) {
    if (a.layers[i] === compMod.LAYER.sea && b.layers[i] === compMod.LAYER.sea && a.out[i * 4] !== b.out[i * 4]) seaDiff++;
  }
  assert.ok(seaDiff > W * H * 0.02, `sea cuts must slide with a camera step (${seaDiff} px changed)`);
});

test(`${ID}: grey only as density of cuts, never a grey fill; ink and paper share the poster frame`, () => {
  const W = 640, H = 360;
  for (const sec of [0.8, 4.0, 9.1]) {
    const st = at(Math.round(sec * FPS));
    const pal = { ink: [23, 23, 27], paper: [236, 227, 203] };
    const inkL = luma(pal.ink, 0), papL = luma(pal.paper, 0);
    const { out } = field(st, W, H);
    let flatGrey = 0, paper = 0;
    for (let by = 0; by + 8 <= H; by += 8) {
      for (let bx = 0; bx + 8 <= W; bx += 8) {
        let mid = 0;
        for (let y = by; y < by + 8; y++) for (let x = bx; x < bx + 8; x++) {
          const q = (luma(out, (y * W + x) * 4) - inkL) / (papL - inkL);
          if (q > 0.3 && q < 0.7) mid++;
        }
        if (mid === 64) flatGrey++;
      }
    }
    for (let i = 0; i < W * H; i++) paper += Math.min(1, Math.max(0, (luma(out, i * 4) - inkL) / (papL - inkL)));
    assert.equal(flatGrey, 0, `${sec}s: ${flatGrey} blocks are a flat grey fill`);
    if (sec === 9.1) {
      const share = paper / (W * H);
      assert.ok(share > 0.25 && share < 0.65, `poster paper share ${share.toFixed(3)}`);
    }
  }
});

test(`${ID}: the single red belongs to the lamp: only its reflection carries red in the world, and the lamp never shrinks below redMinPx`, () => {
  const W = 320, H = 180;
  for (const sec of [0.8, 4.0, 9.1]) {
    const st = at(Math.round(sec * FPS));
    const { out } = field(st, W, H);
    const view = evalMod.makeView(st.camera, W, H);
    const lampX = view.project([st.boat.x + 2.75, 0, evalMod.BOAT.z]).x;
    let red = 0;
    for (let i = 0; i < W * H; i++) {
      const r = out[i * 4], g = out[i * 4 + 1], b = out[i * 4 + 2];
      if (r > 120 && r > g * 2 && r > b * 2) {
        red++;
        assert.ok(Math.abs((i % W) + 0.5 - lampX) < 6, `${sec}s: red pixel far from the lamp column`);
      }
    }
    assert.ok(red > 0, `${sec}s: the lamp's reflection shows`);
  }
  for (let f = 0; f <= LAST; f += 5) {
    const st = at(f);
    const p = evalMod.makeView(st.camera, 1280, 720).project([st.boat.x + 2.78, evalMod.BOAT.lampY, evalMod.BOAT.z]);
    if (!p) continue;
    assert.ok(compMod.lampRadiusPx(p.scale, 720, st.params.redMinPx) >= st.params.redMinPx, `frame ${f}: lamp below minimum size`);
  }
});

test(`${ID}: every held frame shows at least three depth layers`, () => {
  const W = 160, H = 90;
  for (const sec of [0.8, 2.2, 4.0, 5.2, 7.6, 9.2]) {
    const { layers } = field(at(Math.round(sec * FPS)), W, H);
    const count = new Map();
    for (const l of layers) {
      const k = l === compMod.LAYER.plate ? compMod.LAYER.sky : l;
      count.set(k, (count.get(k) ?? 0) + 1);
    }
    const big = [...count.values()].filter((n) => n / (W * H) >= 0.03).length;
    assert.ok(big >= 3, `${sec}s: only ${big} layers cover 3% of the frame`);
  }
});

test(`${ID}: the sky plate is cut, then the view locks for the reading time, fully in frame with a margin`, () => {
  const done = evalMod.BEATS.plate[1];
  const need = Math.max(1.8, evalMod.PLATE_TEXT.length / 4.5 + 1.5);
  const f0 = Math.ceil(done * FPS);
  const ref = at(f0).camera;
  for (let f = f0; f <= LAST; f++) {
    const st = at(f);
    assert.equal(st.plate.amt, 1);
    assert.ok(Math.abs(st.camera.yaw - ref.yaw) < 1e-9 && Math.abs(st.camera.pitch - ref.pitch) < 1e-9, `frame ${f}: view turns during the read`);
    const v = evalMod.makeView(st.camera, 1280, 720);
    for (const [az, el] of [[evalMod.PLATE.az0, evalMod.PLATE.el0], [evalMod.PLATE.az1, evalMod.PLATE.el1]]) {
      const q = v.projectDir(az, el);
      assert.ok(q.x > 64 && q.x < 1216 && q.y > 36 && q.y < 684, `frame ${f}: plate corner outside the 5% margin`);
    }
    const h = v.projectDir(evalMod.PLATE.az0, evalMod.PLATE.el0).y - v.projectDir(evalMod.PLATE.az0, evalMod.PLATE.el1).y;
    assert.ok(h * 0.8 >= 19, `frame ${f}: plate type only ${(h * 0.8).toFixed(1)} px tall`);
  }
  assert.ok((LAST + 1 - f0) / FPS >= need, `read hold ${((LAST + 1 - f0) / FPS).toFixed(2)} s < ${need.toFixed(2)} s`);
});

test(`${ID}: every knife cut enters blunt and leaves on a point`, () => {
  assert.ok(compMod.knifeProfile(0.01) >= 0.55, 'blunt entry');
  assert.ok(compMod.knifeProfile(0.5) === 1 || compMod.knifeProfile(0.3) === 1, 'full width in the body');
  assert.ok(compMod.knifeProfile(0.99) < 0.05, 'tapered exit');
});

test(`${ID}: on-screen text only uses glyphs present in the repo font subsets`, () => {
  const cps = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const brush = cps('MaShanZheng-400.woff2');
  for (const s of compMod.SCREEN_TEXT.brush) for (const ch of s) assert.ok(brush.has(ch.codePointAt(0)), `brush glyph ${ch}`);
  assert.equal(compMod.SCREEN_TEXT.sans.length + compMod.SCREEN_TEXT.latin.length, 0);
  const src = fs.readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  for (const bad of ['createRadialGradient', 'createLinearGradient', 'shadowBlur', '.filter =']) {
    assert.ok(!src.includes(bad), `comp.mjs uses ${bad}: tone must be cut, not shaded`);
  }
});

test(`${ID}: the filter turns any picture into ink and paper cuts, keeping one red`, () => {
  const W = 256, H = 144;
  const h = compMod.create(ctx, {});
  h.apply(150, 0);
  const out = h.object.process(makeTestPatternRgba(W, H), [W, H]);
  h.dispose();
  let red = 0, flatGrey = 0;
  for (let i = 0; i < W * H; i++) {
    const r = out[i * 4], g = out[i * 4 + 1], b = out[i * 4 + 2];
    if (r > 120 && r > g * 2 && r > b * 2) red++;
  }
  for (let by = 0; by + 8 <= H; by += 8) {
    for (let bx = 0; bx + 8 <= W; bx += 8) {
      let mid = 0;
      for (let y = by; y < by + 8; y++) for (let x = bx; x < bx + 8; x++) {
        const L = luma(out, (y * W + x) * 4);
        if (L > 90 && L < 160) mid++;
      }
      if (mid === 64) flatGrey++;
    }
  }
  assert.ok(red > 40, 'the red disc survives as the single accent');
  assert.equal(flatGrey, 0, 'no flat grey blocks');
});
