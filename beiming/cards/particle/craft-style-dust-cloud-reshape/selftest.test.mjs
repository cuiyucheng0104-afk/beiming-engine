import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'particle.craft-style-dust-cloud-reshape';
const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
const FPS = evalMod.NATIVE_FPS;
const DEFAULTS = resolveStyleParams(card, {});
const { SHAPE_ORDER, SHAPE_ONSETS, TRAVEL, START_JITTER, BEAT, CUE } = evalMod;
const doneAt = (k, p = DEFAULTS) => SHAPE_ONSETS[k] + p.staggerSec + TRAVEL + START_JITTER;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { dustCount: 4000, swirl: 0.8, staggerSec: 0.2, glow: 1.4, seaColor: '#2FA8FF', skyColor: '#FF8A4A' },
  invalidParams: { staggerSec: 0.9 },
  frames: [6, 105, 240],
});

const N = 3000; // a smaller pool keeps the per-grain checks quick; the sampler is the same for every size
const pool = evalMod.dustPool(N);
const g = new Float64Array(8);
const posed = new Float64Array(3);

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

test(`${ID}: the pool never gains or loses a grain and every grain is always somewhere finite`, () => {
  const ctx = makeTestCtx();
  const counts = new Set();
  for (let f = 0; f < FPS * evalMod.DURATION_SEC; f += 7) {
    counts.add(evalMod.evaluate(ctx, {}, f, 0).styleState.dustCount);
    let alive = 0;
    for (let i = 0; i < N; i++) {
      evalMod.dustAt(pool, i, f / FPS, DEFAULTS, g);
      if (Number.isFinite(g[0]) && Number.isFinite(g[1]) && Number.isFinite(g[2])) alive++;
    }
    assert.equal(alive, N, `frame ${f}`);
  }
  assert.deepEqual([...counts], [DEFAULTS.dustCount]);
});

test(`${ID}: every target lies inside its shape and about a third sit on the inner outline band`, () => {
  for (const name of SHAPE_ORDER) {
    const tg = pool.targets[name];
    let edges = 0;
    for (let i = 0; i < N; i++) {
      const d = evalMod.shapeField(name, tg.xs[i], tg.ys[i]);
      assert.ok(d < 0, `${name} grain ${i} is outside its shape (${d.toFixed(3)})`);
      if (tg.edge[i]) {
        edges++;
        assert.ok(d > -evalMod.EDGE_BAND, `${name} outline grain ${i} is too deep`);
      }
    }
    const share = edges / N;
    assert.ok(Math.abs(share - evalMod.EDGE_SHARE) < 0.03, `${name} outline share ${share.toFixed(3)}`);
  }
});

test(`${ID}: the title is legible: strokes are solid and the counters inside 冥 stay open`, () => {
  const { size, gap, y } = evalMod.GLYPH_BOX;
  const half = (size + gap) / 2;
  const at = (side, ux, uy) => evalMod.shapeField('glyph', side * half + (ux - 0.5) * size, y + (uy - 0.5) * size);
  assert.ok(at(-1, 0.37, 0.5) < 0, '北: main vertical stroke is solid');
  assert.ok(at(1, 0.5, 0.27) < 0, '冥: bottom horizontal is solid');
  assert.ok(at(1, 0.5, 0.71) > 0.05, '冥: upper counter of the sun box is open');
  assert.ok(at(1, 0.5, 0.56) > 0.05, '冥: lower counter of the sun box is open');
  assert.ok(at(1, 0.5, 0.87) > 0.05, '冥: gap under the roof is open');
  assert.ok(at(-1, 0.5, 0.5) > 0.05, '北: the two halves stay apart');
});

test(`${ID}: reshapes start on the 120 BPM beat grid, on whole frames, three beats apart, with no teleport`, () => {
  assert.equal(BEAT, 0.5);
  for (const [name, t] of Object.entries(CUE)) {
    assert.ok(Math.abs(t / BEAT - Math.round(t / BEAT)) < 1e-9, `${name} at ${t}s is off the beat grid`);
    assert.ok(Math.abs(t * FPS - Math.round(t * FPS)) < 1e-9, `${name} is not a whole frame`);
  }
  for (let k = 1; k < SHAPE_ONSETS.length; k++) {
    assert.equal(SHAPE_ONSETS[k] - SHAPE_ONSETS[k - 1], 3 * BEAT);
  }
  const worst = card.params.staggerSec.range[1] + TRAVEL + START_JITTER;
  assert.ok(worst <= 3 * BEAT + 1e-9, 'the slowest grain must land before its next take-off');
  // continuity across every take-off and landing, at the widest allowed stagger
  const p = { ...DEFAULTS, staggerSec: card.params.staggerSec.range[1] };
  const a = new Float64Array(8);
  for (let i = 0; i < N; i += 13) {
    for (let k = 0; k < SHAPE_ORDER.length; k++) {
      const t0 = evalMod.flightStart(pool, i, k, p.staggerSec);
      for (const edge of [t0, t0 + TRAVEL]) {
        evalMod.dustAt(pool, i, edge - 1e-6, p, a);
        evalMod.dustAt(pool, i, edge + 1e-6, p, g);
        const jump = Math.hypot(a[0] - g[0], a[1] - g[1], a[2] - g[2]);
        assert.ok(jump < 1e-3, `grain ${i} jumps ${jump.toFixed(4)} at ${edge.toFixed(3)}s`);
      }
    }
  }
});

test(`${ID}: take-off sweeps left to right across the destination shape`, () => {
  for (let k = 0; k < SHAPE_ORDER.length; k++) {
    const t = SHAPE_ONSETS[k] + 0.3;
    const tg = pool.targets[SHAPE_ORDER[k]];
    let left = 0, nl = 0, right = 0, nr = 0;
    for (let i = 0; i < N; i++) {
      evalMod.dustAt(pool, i, t, DEFAULTS, g);
      const u = g[3] === k ? g[4] : 0;
      if (tg.qs[i] < 1 / 3) { left += u; nl++; } else if (tg.qs[i] > 2 / 3) { right += u; nr++; }
    }
    assert.ok(left / nl > right / nr + 0.02, `${SHAPE_ORDER[k]}: left ${left / nl} vs right ${right / nr}`);
    let landed = 0;
    for (let i = 0; i < N; i++) {
      evalMod.dustAt(pool, i, doneAt(k), DEFAULTS, g);
      if (g[3] === k && g[4] === 1) landed++;
    }
    assert.equal(landed, N, `${SHAPE_ORDER[k]}: every grain has landed by ${doneAt(k)}s`);
  }
});

test(`${ID}: flights bend through the gust and the gust vanishes at both ends of a flight`, () => {
  const still = { ...DEFAULTS, swirl: 0 };
  const a = new Float64Array(8);
  const tMid = SHAPE_ONSETS[2] + 0.2 + TRAVEL / 2;
  const bends = [];
  for (let i = 0; i < N; i += 3) {
    evalMod.dustAt(pool, i, tMid, DEFAULTS, g);
    evalMod.dustAt(pool, i, tMid, still, a);
    if (g[4] > 0.2 && g[4] < 0.8) bends.push(Math.hypot(g[0] - a[0], g[1] - a[1], g[2] - a[2]));
  }
  assert.ok(bends.length > N / 10, 'enough grains are mid-flight');
  assert.ok(median(bends) > 0.12, `mid-flight paths bend (median ${median(bends).toFixed(3)})`);
  for (const t of [doneAt(1) + 0.01, SHAPE_ONSETS[3] - 0.01]) {
    for (let i = 0; i < N; i += 11) {
      evalMod.dustAt(pool, i, t, DEFAULTS, g);
      evalMod.dustAt(pool, i, t, still, a);
      assert.ok(Math.hypot(g[0] - a[0], g[1] - a[1], g[2] - a[2]) < 1e-9, `grain ${i} still pushed by the gust at rest`);
    }
  }
});

test(`${ID}: once a shape completes, grains sit on their targets (only the landing spring is left)`, () => {
  for (let k = 0; k < SHAPE_ORDER.length - 1; k++) {
    const name = SHAPE_ORDER[k];
    const t = doneAt(k);
    const tg = pool.targets[name];
    const off = [];
    for (let i = 0; i < N; i++) {
      evalMod.dustAt(pool, i, t, DEFAULTS, g);
      evalMod.poseShape(name, tg.xs[i], tg.ys[i], tg.zs[i], t, posed);
      off.push(Math.hypot(g[0] - posed[0], g[1] - posed[1], g[2] - posed[2]));
    }
    assert.ok(median(off) < 0.06, `${name}: median offset ${median(off).toFixed(3)}`);
    assert.ok(Math.max(...off) < 0.3, `${name}: worst offset ${Math.max(...off).toFixed(3)}`);
  }
});

function hueOf([r, g2, b]) {
  const max = Math.max(r, g2, b), min = Math.min(r, g2, b), d = max - min;
  if (d === 0) return 0;
  let h;
  if (max === r) h = ((g2 - b) / d) % 6;
  else if (max === g2) h = (b - r) / d + 2;
  else h = (r - g2) / d + 4;
  return (h * 60 + 360) % 360;
}

test(`${ID}: the colour journey runs from cold water to warm air exactly when the kun turns into the peng`, () => {
  const pal = compMod.shapePalette(DEFAULTS.seaColor, DEFAULTS.skyColor);
  const mid = (name) => pal[name][0].map((v, c) => (v + pal[name][1][c]) / 2);
  for (const name of ['whirlpool', 'kun', 'wave']) {
    const h = hueOf(mid(name));
    assert.ok(h > 170 && h < 235, `${name} should be sea-cold, hue ${h.toFixed(0)}`);
  }
  for (const name of ['peng', 'compass', 'glyph']) {
    const h = hueOf(mid(name));
    assert.ok(h > 12 && h < 50, `${name} should be sky-warm, hue ${h.toFixed(0)}`);
  }
});

test(`${ID}: glow spreads light around bright grains but never lifts the dark ground`, () => {
  const W = 160, H = 90;
  const handle = compMod.create(makeTestCtx(), {});
  handle.apply(Math.round(5 * FPS), 0);
  const src = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    src[i * 4] = 14; src[i * 4 + 1] = 22; src[i * 4 + 2] = 40; src[i * 4 + 3] = 255;
  }
  for (let y = 44; y < 47; y++) for (let x = 79; x < 82; x++) src.set([255, 240, 210, 255], (y * W + x) * 4);
  const out = handle.object.process(src, [W, H]);
  const px = (x, y) => out[(y * W + x) * 4 + 1];
  assert.ok(px(86, 45) > 22 + 6, `halo reaches beyond the grain (${px(86, 45)})`);
  assert.ok(px(80, 5) <= 22 && px(150, 45) <= 22, 'far ground is not brightened');
  const early = compMod.create(makeTestCtx(), {});
  early.apply(0, 0);
  assert.ok(early.object.process(src, [W, H]).every((v, i) => i % 4 === 3 || v === 0), 'the film opens from black');
});

test(`${ID}: every on-screen character exists in the repo font subsets`, () => {
  const cmap = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const has = (set, ch) => (set.has ? set.has(ch.codePointAt(0)) : ch.codePointAt(0) in set);
  const sans = cmap('NotoSansSC-var.woff2');
  for (const s of compMod.SCREEN_TEXT.sans) for (const ch of s) assert.ok(has(sans, ch), `NotoSansSC lacks "${ch}"`);
  const latin = cmap('Barlow-300.woff2');
  for (const s of compMod.SCREEN_TEXT.latin) for (const ch of s) assert.ok(has(latin, ch), `Barlow 300 lacks "${ch}"`);
});
