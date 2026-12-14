import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import card from './card.json' with { type: 'json' };
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { holoColor: '#5AA8FF', lockColor: '#FF7A3D', glow: 1.4, farFade: 0.5, interlace: 0.3 },
  invalidParams: { glow: 5 },
  frames: [19, 139, 221],
});

const { BEAT, BAR, LAYOUT, TL, TOTAL_FRAMES, evaluate, vessel } = evalMod;
const ID = 'cyan-projection-readout';
const ctx = makeTestCtx(5521, ID);
const at = (f, params = {}) => evaluate(ctx, params, f, 0).styleState;
const ALL = Array.from({ length: TOTAL_FRAMES }, (_, f) => at(f));

test(`${ID}: PARAMS_SPEC mirrors card.json`, () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test(`${ID}: every glyph on screen is in a repo font subset or in the card's own stroke face`, () => {
  const files = { NotoSansSC: 'NotoSansSC-var.woff2', Barlow: 'Barlow-300.woff2', MaShanZheng: 'MaShanZheng-400.woff2' };
  const cmaps = Object.fromEntries(Object.entries(files).map(([fam, file]) => [
    fam, fontInfo(readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap,
  ]));
  const barlow400 = fontInfo(readFileSync(new URL('../../../../fonts/Barlow-400.woff2', import.meta.url))).cmap;
  for (const [face, text] of evalMod.lettering()) {
    const fc = compMod.FACES[face];
    assert.ok(fc, `unknown face ${face}`);
    const cmap = fc.family === 'Barlow' && fc.weight === 400 ? barlow400 : cmaps[fc.family];
    for (const ch of text) {
      assert.ok(cmap.has(ch.codePointAt(0)), `"${ch}" (${face}) is not in fonts/${files[fc.family]}; reword or draw it with the stroke face`);
    }
  }
  const mono = new Set();
  for (const st of ALL) {
    for (const s of [st.hud.head, st.hud.foot, st.hud.cam]) mono.add(s);
    for (const [face, s] of st.hud.status) if (face === 'mono') mono.add(s);
    for (const b of st.boxes) mono.add(b.tag);
    for (const c of st.cards) mono.add(c.idx).add(c.detail);
    for (const c of st.chips) mono.add(c.idx);
    if (st.title) {
      mono.add(st.title.code);
      for (const c of st.title.chars) if (!c.locked) mono.add(c.ch);
    }
    if (st.markers) for (const m of st.markers.parts) mono.add(m.idx);
  }
  for (const s of mono) for (const ch of s) assert.ok(compMod.STROKE.has(ch), `stroke face has no "${ch}" (in "${s}")`);
  const src = readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  assert.equal((src.match(/\.fillText\(/g) ?? []).length, 1, 'only letter() may call fillText');
  assert.ok(!/\.strokeText\(/.test(src), 'no canvas strokeText: interface text goes through the stroke face');
  assert.ok(!/sans-serif|\bserif\b|monospace|system-ui/.test(src), 'no generic font fallback');
});

test(`${ID}: locks, value locks, ignition and title land on the 120 BPM beat grid`, () => {
  assert.equal(BEAT, evalMod.NATIVE_FPS / 2);
  assert.equal(TL.calls[0].lock % BAR, 0, 'first lock is a downbeat');
  for (const c of TL.calls) {
    assert.equal(c.lock % BEAT, 0, `${c.part} lock`);
    assert.equal(c.valueLock % BEAT, 0, `${c.part} value lock`);
    assert.ok(TL.whip[0] < TL.calls[1].lock && TL.calls[1].lock - TL.whip[0] >= 8, 'the whip starts before the next lock');
  }
  assert.equal(TL.ignite % BEAT, 0);
  assert.equal(TL.title.lock % BEAT, 0);
});

test(`${ID}: lock box starts 1.9x, turned 45 degrees and faint, snaps to fit in ~0.2 s, flashes exactly 3 frames`, () => {
  assert.ok(TL.snap / evalMod.NATIVE_FPS <= 0.25);
  for (const c of TL.calls) {
    const start = ALL[c.lock - TL.snap].boxes.find((b) => b.part === c.part);
    assert.equal(start.scale, 1.9);
    assert.ok(Math.abs(start.rot - Math.PI / 4) < 1e-4);
    assert.ok(Math.abs(start.alpha - 0.3) < 1e-4);
    const landed = ALL[c.lock].boxes.find((b) => b.part === c.part);
    assert.equal(landed.scale, 1);
    assert.equal(landed.rot, 0);
    const flashes = ALL.filter((st) => st.boxes.some((b) => b.part === c.part && b.flash)).map((st) => st.frame);
    assert.deepEqual(flashes, [c.lock, c.lock + 1, c.lock + 2]);
  }
});

test(`${ID}: read-outs lock right to left; the lock colour only ever marks a fully locked, true value`, () => {
  for (const c of TL.calls) {
    let prev = -1;
    for (let f = c.roll[0]; f < c.dock[1]; f++) {
      const cs = ALL[f].cards.find((k) => k.part === c.part);
      if (!cs) continue;
      const mask = cs.chars.map((ch) => ch.locked);
      const n = mask.filter(Boolean).length;
      assert.ok(mask.every((m, i) => !m || mask.slice(i).every(Boolean)), `locked characters must form a right-hand suffix at f${f}`);
      assert.ok(n >= prev, 'locked count never goes back');
      prev = n;
      if (cs.ink === 'lock') {
        assert.ok(f >= c.valueLock);
        assert.equal(cs.chars.map((ch) => ch.ch).join(''), c.value);
      } else assert.ok(f < c.valueLock);
      assert.equal(cs.flash, f === c.valueLock, 'one white frame exactly on the lock');
    }
  }
  for (const st of ALL) {
    for (const chip of st.chips) {
      const call = TL.calls.find((c) => c.idx === chip.idx);
      assert.equal(chip.value, call.value);
      assert.ok(st.frame >= call.valueLock);
    }
  }
});

test(`${ID}: a shell slides along its own axis, the contents stay put and only show while opened`, () => {
  const m = vessel();
  for (const part of m.parts) {
    for (const pc of part.pieces) {
      const len = Math.hypot(...pc.explode);
      if (pc.internal) assert.equal(len, 0, `${pc.id}: contents must stay in place`);
      if (len > 0) {
        assert.ok(pc.axis, `${pc.id}: a sliding shell needs its axis`);
        const d = pc.axis.d;
        const cr = [pc.explode[1] * d[2] - pc.explode[2] * d[1], pc.explode[2] * d[0] - pc.explode[0] * d[2], pc.explode[0] * d[1] - pc.explode[1] * d[0]];
        assert.ok(Math.hypot(...cr) < 1e-9, `${pc.id}: explode must run along its own axis`);
      }
    }
  }
  for (const c of TL.calls) {
    const mid = Math.round((c.open[1] + c.close[0]) / 2);
    const part = m.byId[c.part];
    assert.ok(ALL[mid].open[c.part] > 0.99, `${c.part} fully open mid-hold`);
    assert.equal(ALL[c.open[0] - 1].open[c.part], 0);
    for (const pc of part.pieces.filter((p) => p.internal)) {
      assert.deepEqual([...evalMod.posePiece(part, pc, ALL[mid])], [...pc.v], `${pc.id} must not move`);
    }
    const closed = evalMod.visibleScreenPoints(ALL[c.open[0] - 1], 1280, 720).length;
    const opened = evalMod.visibleScreenPoints(ALL[mid], 1280, 720).length;
    assert.ok(opened > closed, `${c.part}: internal pieces appear only when opened`);
  }
});

test(`${ID}: every piece physically touches another piece (no floating parts)`, () => {
  const pieces = vessel().parts.flatMap((p) => p.pieces);
  const boxes = pieces.map((pc) => {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pc.v.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], pc.v[i + k]);
        hi[k] = Math.max(hi[k], pc.v[i + k]);
      }
    }
    return { lo, hi };
  });
  const touch = (a, b) => [0, 1, 2].every((k) => a.lo[k] <= b.hi[k] + 0.01 && b.lo[k] <= a.hi[k] + 0.01);
  const seen = new Set([0]);
  const stack = [0];
  while (stack.length) {
    const i = stack.pop();
    boxes.forEach((b, j) => {
      if (!seen.has(j) && touch(boxes[i], b)) {
        seen.add(j);
        stack.push(j);
      }
    });
  }
  const loose = pieces.filter((_, i) => !seen.has(i)).map((p) => p.id);
  assert.deepEqual(loose, [], `floating pieces: ${loose.join(', ')}`);
});

test(`${ID}: text plates never sit on the wireframe, frame by frame`, () => {
  for (const st of ALL) {
    const pts = evalMod.visibleScreenPoints(st, LAYOUT.W, LAYOUT.H);
    for (const r of evalMod.plateRects(st)) {
      for (let i = 0; i < pts.length; i += 2) {
        const inside = pts[i] > r.x && pts[i] < r.x + r.w && pts[i + 1] > r.y && pts[i + 1] < r.y + r.h;
        assert.ok(!inside, `f${st.frame}: wireframe point under the ${r.kind} plate`);
      }
    }
  }
});

test(`${ID}: the subject fills at least a third of the frame height at every key moment`, () => {
  const keys = [...TL.calls.flatMap((c) => [c.lock, c.valueLock]), TL.ignite, TL.title.lock, TOTAL_FRAMES - 1];
  for (const f of keys) {
    const pts = evalMod.visibleScreenPoints(ALL[f], LAYOUT.W, LAYOUT.H);
    let y0 = Infinity;
    let y1 = -Infinity;
    for (let i = 1; i < pts.length; i += 2) {
      y0 = Math.min(y0, pts[i]);
      y1 = Math.max(y1, pts[i]);
    }
    assert.ok(y1 - y0 >= LAYOUT.H / 3, `f${f}: subject only ${Math.round(y1 - y0)} px tall`);
  }
});

test(`${ID}: depth fade runs from full strength at the near side to farFade at the far side`, () => {
  const far = card.params.farFade.default;
  const d = 3;
  assert.equal(evalMod.fogOf(d - 1.2, d, far), 1);
  assert.ok(Math.abs(evalMod.fogOf(d + 1.2, d, far) - far) < 1e-9);
  let prev = 2;
  for (let z = d - 1.5; z <= d + 1.5; z += 0.05) {
    const v = evalMod.fogOf(z, d, far);
    assert.ok(v <= prev + 1e-12);
    prev = v;
  }
});

test(`${ID}: one ignition, one 3-frame glitch, solid faces only after it`, () => {
  const glitchFrames = ALL.filter((st) => st.glitch).map((st) => st.frame);
  assert.deepEqual(glitchFrames, [TL.ignite, TL.ignite + 1, TL.ignite + 2]);
  assert.ok(ALL.slice(0, TL.ignite).every((st) => st.solid === 0));
  assert.equal(ALL[TL.solidIn[1]].solid, 1);
  assert.ok(ALL.filter((st) => st.shutter.length > 1).every((st) => st.frame > TL.whip[0] && st.frame < TL.whip[1]), 'motion blur only inside the whip');
});

test(`${ID}: pixel filter keeps one cold hue (no lock colour), and its interlace scrolls one row per frame`, () => {
  const w = 96;
  const h = 48;
  const img = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const v = x > 30 && x < 66 && y > 12 && y < 36 ? 220 : 60;
      img[i] = v;
      img[i + 1] = v * 0.7;
      img[i + 2] = v * 0.3;
      img[i + 3] = 255;
    }
  }
  const params = evaluate(ctx, {}, 0, 0).styleState.params;
  const out = compMod.projectPixels(img, w, h, params, 5);
  for (let i = 0; i < out.length; i += 4) {
    assert.ok(out[i + 2] >= out[i] && out[i + 1] >= out[i], `pixel ${i / 4} left the cold hue: ${out[i]},${out[i + 1]},${out[i + 2]}`);
  }
  const rowSum = (o, y) => {
    let s = 0;
    for (let x = 0; x < 20; x++) s += o[(y * w + x) * 4 + 1];
    return s;
  };
  const a = compMod.projectPixels(img, w, h, params, 0);
  const b = compMod.projectPixels(img, w, h, params, 1);
  assert.notEqual(rowSum(a, 4), rowSum(a, 6), 'bright and dim rows alternate');
  assert.notDeepEqual([rowSum(a, 4), rowSum(a, 5), rowSum(a, 6)], [rowSum(b, 4), rowSum(b, 5), rowSum(b, 6)], 'interlace scrolls with the frame');
});
