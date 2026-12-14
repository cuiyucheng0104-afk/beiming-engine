import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const E = evalMod;
const ID = E.CARD_ID;
const at = (t, params = {}) => E.evaluate(makeTestCtx(), params, Math.round(t * E.NATIVE_FPS), 0).styleState;
const luma = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { paperTint: '#EFE8D8', memoryLead: '#24507A', recordLead: '#8E2232', rampSpanKm: 240, dotRadius: 8, paperGrain: 0.9 },
  invalidParams: { paperGrain: 3 },
  frames: [12, 139, 218],
});

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(E.PARAMS_SPEC, card.params);
});

test(`${ID}: every typeset string is in the repo font subset of its face, set through one function, no fallback`, () => {
  const files = { NotoSansSC: 'NotoSansSC-var.woff2', MaShanZheng: 'MaShanZheng-400.woff2', Barlow: 'Barlow-400.woff2' };
  const cmaps = Object.fromEntries(Object.entries(files).map(([family, file]) => [
    family, fontInfo(readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap,
  ]));
  for (const [faceKey, text] of E.allTypesetStrings()) {
    const face = compMod.FACES[faceKey];
    assert.ok(face, `unknown face ${faceKey}`);
    if (face.family === 'Barlow') assert.ok([300, 400, 500].includes(face.weight), `Barlow ${face.weight} has no subset file`);
    for (const ch of text) {
      assert.ok(cmaps[face.family].has(ch.codePointAt(0)),
        `"${ch}" in "${text}" is not in fonts/${files[face.family]}: reword with covered characters or draw it as a hand glyph`);
    }
  }
  const src = readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  assert.equal((src.match(/\.fillText\(/g) ?? []).length, 1, 'only letter() may call fillText');
  assert.ok(!/\.strokeText\(/.test(src));
  assert.ok(!/sans-serif|\bserif\b|monospace|system-ui|cursive/.test(src), 'no generic font fallbacks');
});

test(`${ID}: handwriting is drawn in code — every note character and doodle has single-stroke geometry`, () => {
  for (const n of E.NOTES) {
    for (const ch of n.text) assert.ok(E.HAND_GLYPHS[ch], `no hand glyph for ${ch}`);
    assert.ok(E.DOODLES[n.doodle], `no doodle ${n.doodle}`);
    const g = E.noteGeometry(n, 6.5);
    for (const s of g.strokes) for (const [x, y] of s) assert.ok(Number.isFinite(x) && Number.isFinite(y));
  }
  assert.ok(E.HAND_GLYPHS['?']);
  assert.throws(() => E.layoutHand('A', null, 20, 'x'), RangeError, 'a character without a hand glyph must fail, not fall back');
});

test(`${ID}: the data's rhythm divides the beat (12, 6, 3, 2 frames at 120 BPM) and never changes tempo`, () => {
  assert.equal(E.FRAMES_PER_BEAT, 12);
  E.MARK_BEATS.forEach((k) => assert.ok(Math.abs(k * E.FRAMES_PER_BEAT - Math.round(k * E.FRAMES_PER_BEAT)) < 1e-9, `beat ${k} is not on a whole frame`));
  const pauses = E.NOTES.map((n) => n.window);
  const gaps = [];
  for (let i = 1; i < E.LEAP_DAY - 1; i++) {
    const [a, b] = [E.MARK_TIMES[i - 1], E.MARK_TIMES[i]];
    if (pauses.some(([w0, w1]) => w0 < b && w1 > a)) continue; // the pencil stops to write a note
    gaps.push(E.MARK_FRAMES[i] - E.MARK_FRAMES[i - 1]);
  }
  for (const g of gaps) assert.ok([12, 6, 3, 2].includes(g), `gap ${g} frames is not a division of the beat`);
  for (let i = 1; i < gaps.length; i++) assert.ok(gaps[i] <= gaps[i - 1], 'subdivision only gets finer as the data densifies');
  assert.deepEqual([...new Set(gaps)], [12, 6, 3, 2]);
  assert.equal(E.MARK_FRAMES.length, E.VOYAGE_KM.length);
});

test(`${ID}: colour encodes one thing — the value — on a ramp centred on the first week, symmetric in lightness`, () => {
  const st = at(9.1);
  for (const m of st.marks) assert.deepEqual(m.color, E.valueColor(m.v, st.params.rampSpanKm));
  assert.equal(E.RAMP_CENTER_KM, E.VOYAGE_KM.slice(0, 7).reduce((a, b) => a + b) / 7);
  const centre = E.rampColor(0);
  assert.ok(luma(centre) > 0.9 && Math.max(...centre) - Math.min(...centre) < 16, 'the reference value is paper-pale');
  for (const u of [0.18, 0.42, 0.7, 1]) {
    const [cool, warm] = [E.rampColor(-u), E.rampColor(u)];
    assert.ok(cool[2] > cool[0] && warm[0] > warm[2], `u=${u}: below is cool, above is warm`);
    assert.ok(Math.abs(luma(cool) - luma(warm)) < 0.06, `u=${u}: honest ramp, both sides equally light`);
  }
  const storm = st.marks[E.STORM_DAY - 1].color;
  const leap = st.marks[E.LEAP_DAY - 1].color;
  assert.ok(storm[2] > storm[0] && leap[0] > leap[2] * 1.5);
  const wide = at(9.1, { rampSpanKm: 400 }).marks[E.STORM_DAY - 1].color;
  assert.ok(luma(wide) > luma(storm), 'a wider span keeps small changes pale instead of stretching them');
});

test(`${ID}: notes are pinned in data space, never sit on a data mark, and their rings are left open`, () => {
  for (const vmax of [E.VMAX_START, E.RATCHET.at(-1).to]) {
    for (const n of E.NOTES) {
      if (n.day === E.LEAP_DAY && vmax === E.VMAX_START) continue; // written only after the rescale
      const g = E.noteGeometry(n, 6.5);
      const [mx, my] = E.markPos(n.day - 1, vmax);
      const b = { x0: mx + g.box.x0, x1: mx + g.box.x1, y0: my + g.box.y0, y1: my + g.box.y1 };
      assert.ok(b.x0 > E.PLOT.left && b.x1 < E.PLOT.right && b.y0 > E.PLOT.top && b.y1 < E.PLOT.bot, `note ${n.id} inside the plot at vmax ${vmax}`);
      for (let i = 0; i < E.VOYAGE_KM.length; i++) {
        const [px, py] = E.markPos(i, vmax);
        const d = Math.hypot(px - clampTo(px, b.x0, b.x1), py - clampTo(py, b.y0, b.y1));
        assert.ok(d > 6.5 + 2, `note ${n.id} touches day ${i + 1} at vmax ${vmax}`);
      }
      const ring = g.strokes[0];
      const gap = Math.hypot(ring[0][0] - ring.at(-1)[0], ring[0][1] - ring.at(-1)[1]);
      assert.ok(E.RING_SWEEP_DEG < 360 && gap > 6.5, `ring of note ${n.id} must stay open`);
    }
  }
  // the same note sits at the same offset from its mark before and after the rescale
  const before = at(7.6);
  const after = at(8.6);
  const B = before.marks[E.STORM_DAY - 1];
  const A2 = after.marks[E.STORM_DAY - 1];
  assert.notEqual(B.y, A2.y, 'the rescale moved the mark');
  assert.equal(before.notes.B, 1);
  const g = E.noteGeometry(E.NOTES[1], 6.5);
  const corner = (m) => [m.x + g.box.x0, m.y + g.box.y0];
  assert.deepEqual([corner(A2)[0] - corner(B)[0], corner(A2)[1] - corner(B)[1]], [A2.x - B.x, A2.y - B.y], 'the note rides with its mark');
});
const clampTo = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

test(`${ID}: the leap pierces the frame, holds half a beat, then the scale ratchets in steps and never extrapolates`, () => {
  const T = E.TIMING.breakAt;
  const pierced = at(T);
  const leap = pierced.marks[E.LEAP_DAY - 1];
  assert.ok(leap.landed && leap.y < E.PLOT.top - 100, 'the leap lands far above the top of the plot');
  assert.ok(E.RATCHET[0].t - T >= E.BEAT_SEC / 2 - 1e-9, 'pierced state held at least half a beat');
  assert.equal(at(E.RATCHET[0].t - 0.01).vmax, E.VMAX_START);
  const plateaus = new Set();
  for (let f = Math.round(T * 24); f <= Math.round(8.2 * 24); f++) plateaus.add(Math.round(at(f / 24).vmax));
  for (const r of E.RATCHET) assert.ok(plateaus.has(r.to), `step to ${r.to} must be a held plateau`);
  const top = E.RATCHET.at(-1).to;
  const max = Math.max(...E.VOYAGE_KM);
  assert.ok(top >= max && top - max < 100, 'scale fits the real record and no more');
  const settled = at(8.4);
  for (const m of settled.marks) assert.ok(m.y >= E.PLOT.top && m.y <= E.PLOT.bot);
  assert.ok(settled.pierced, 'the tear stays as a scar');
  const cam = at(T + 2 / 24).cam;
  assert.ok(cam.zoom > at(T - 2 / 24).cam.zoom * 1.1, 'punch-in within two frames');
  assert.ok(Math.hypot(cam.sx, cam.sy) > 1, 'decaying shake on the break');
});

test(`${ID}: ripples only when marks arrive at least 0.1 s apart; the pencil turns to its red end only after the pierce`, () => {
  const st = at(9.1);
  for (let i = 1; i < st.marks.length; i++) {
    const gap = E.MARK_TIMES[i] - E.MARK_TIMES[i - 1];
    assert.equal(st.marks[i].ripple, gap >= E.RIPPLE_MIN_GAP, `day ${i + 1}`);
  }
  assert.equal(st.marks[25].ripple, false, 'sextuplet passage is too dense for ripples');
  assert.equal(st.marks[12].ripple, true);
  assert.equal(at(E.TIMING.breakAt - 0.05).pencil.flip, 0, 'blue lead for the memories before the leap');
  assert.ok(E.TIMING.flipRed[0] >= E.TIMING.breakAt, 'the change of lead marks the turn, after the pierce');
  assert.equal(at((E.TIMING.noteD[0] + E.TIMING.noteD[1]) / 2).pencil.flip, 1, 'the record note is written in red');
  assert.equal(E.NOTES.find((n) => n.day === E.LEAP_DAY).lead, 'record');
  assert.ok(E.NOTES.filter((n) => n.day !== E.LEAP_DAY).every((n) => n.lead === 'memory'));
  const lifted = at(E.TIMING.breakAt + 0.2).pencil.lift;
  assert.ok(lifted > 1, 'the pencil flinches off the paper');
});

test(`${ID}: tracking keeps the newest mark near 60 % of the width, then the poster frame shows the whole sheet`, () => {
  for (let t = 6.5; t <= 7.4; t += 0.1) {
    const st = at(t);
    const m = st.marks[st.landedCount - 1];
    const x = E.worldToScreen(st.cam, m.x, m.y)[0] / E.SCREEN.w;
    assert.ok(x > 0.52 && x < 0.68, `t=${t.toFixed(1)} newest mark at ${x.toFixed(2)}`);
  }
  const st = at(9.1);
  const inside = ([x, y]) => x > 20 && x < E.SCREEN.w - 20 && y > 20 && y < E.SCREEN.captionTop;
  for (const m of st.marks) assert.ok(inside(E.worldToScreen(st.cam, m.x, m.y)), `day ${m.day} in the poster`);
  assert.ok(inside(E.worldToScreen(st.cam, E.TITLE_AT.x, E.TITLE_AT.y - 45)), 'headline in the poster');
  assert.ok(inside(E.worldToScreen(st.cam, E.CELL.x1, E.PLOT.top)) && inside(E.worldToScreen(st.cam, E.CELL.x1, E.PLOT.bot)));
  assert.ok(Object.values(st.notes).every((p) => p === 1) && st.endCell === 1 && !st.pencil.visible);
  assert.equal(st.caption.kicker, 'km · 1…32');
  assert.ok(at(0.3).cam.zoom > 2.5, 'cold open is an extreme close-up on the first mark');
});

test(`${ID}: paper fibre is anchored in world space and is the only thing process() adds`, () => {
  const W = 160;
  const H = 90;
  const src = new Uint8ClampedArray(W * H * 4).fill(200);
  const params = at(0).params;
  const camA = { x: 0, y: 0, zoom: 1, roll: 0, sx: 0, sy: 0 };
  const camB = { ...camA, x: 7 * (E.SCREEN.w / W) };
  const a = compMod.paperPass(src, W, H, camA, params, { vignette: 0 });
  const b = compMod.paperPass(src, W, H, camB, params, { vignette: 0 });
  let maxd = 0;
  let varied = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W - 7; x++) {
      maxd = Math.max(maxd, Math.abs(b[(y * W + x) * 4] - a[(y * W + x + 7) * 4]));
      if (a[(y * W + x) * 4] !== 200) varied++;
    }
  }
  assert.ok(maxd <= 1, `panning the camera slides the paper with the sheet (max diff ${maxd})`);
  assert.ok(varied > W * H * 0.3, 'the paper has visible tooth');
  const flat = compMod.paperPass(src, W, H, camA, { ...params, paperGrain: 0 }, { vignette: 0 });
  assert.deepEqual(flat, src);
});
