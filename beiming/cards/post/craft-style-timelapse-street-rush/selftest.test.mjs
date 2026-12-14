import assert from 'node:assert/strict';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';

const {
  CUT_SHEET, FRAMES_PER_BEAT, BEATS_PER_BAR, MOSAIC_STAGES, SCREEN_TEXT, FONT_CHARSETS,
  beatFrame, evaluate, retimedSeconds, speedAt,
} = evalMod;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { shutter: 0.9, grain: 0.07, bloomNight: 0.35, printWarmth: 0.95, matteAspect: 2.2 },
  invalidParams: { matteAspect: 3.0 },
  frames: [24, 96, 192],
});

const ctx = makeTestCtx(5101, 'timelapse-street-rush');
const at = (f, p = {}) => evaluate(ctx, p, f, 0).styleState;

test('timelapse-street-rush: params spec mirrors card.json and the tempo gives whole-frame beats', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  assert.equal(FRAMES_PER_BEAT, 15);
  assert.equal(beatFrame(CUT_SHEET.at(-1).to), evalMod.NATIVE_FPS * evalMod.DURATION_SEC, 'cut sheet must fill 10 s exactly');
});

test('timelapse-street-rush: every cut lands on the half-beat grid and the hard stop sits on a bar line', () => {
  for (let i = 0; i < CUT_SHEET.length; i++) {
    const s = CUT_SHEET[i];
    if (i > 0) assert.equal(s.from, CUT_SHEET[i - 1].to, `${s.id} must start where the previous shot ends`);
    if (s.kind === 'clock' && s.fadeFrames) continue; // the coda fades up from black after the stop
    assert.equal(Number.isInteger(s.from * 2), true, `${s.id} starts off the half-beat grid`);
  }
  const stop = CUT_SHEET.find((s) => s.kind === 'black');
  assert.equal(stop.from % BEATS_PER_BAR, 0, 'hard stop must fall on a bar line');
  for (let f = beatFrame(stop.from); f < beatFrame(stop.to); f++) assert.equal(at(f).hardStop, true);
  assert.equal(at(beatFrame(stop.from) - 1).hardStop, false);
  // cut density rises: morning shots are shorter than the opening ones
  const len = (id) => { const s = CUT_SHEET.find((c) => c.id === id); return s.to - s.from; };
  assert.ok(len('wakeAerial') < len('sunDisc') && len('sunDisc') < len('dawnClock'));
});

test('timelapse-street-rush: the brake ramps 2.2x down to 0.3x, the day ring freezes and dims', () => {
  const brake = CUT_SHEET.find((s) => s.kind === 'brake');
  assert.ok(Math.abs(speedAt(brake.ramp, 0) - 2.2) < 1e-9);
  assert.ok(speedAt(brake.ramp, 0.56) <= 0.3 + 1e-9);
  assert.ok(retimedSeconds(brake.ramp, 1.0) > retimedSeconds(brake.ramp, 0.6));
  const f0 = beatFrame(brake.from);
  const a = at(f0 + 2);
  const b = at(f0 + 25);
  assert.equal(a.ring.frozen, true);
  assert.equal(a.ring.hour, b.ring.hour, 'ring must not move during the brake');
  assert.ok(a.ring.alpha < 0.5);
  // slow motion: late in the brake the source clock advances far less per frame than at its start
  const step = (f) => at(f + 1).view.srcSec - at(f).view.srcSec;
  assert.ok(step(f0 + 25) < step(f0) * 0.25);
});

test('timelapse-street-rush: the rewind spins the ring backwards and replays shots in reverse', () => {
  const rw = CUT_SHEET.find((s) => s.kind === 'rewind');
  const f0 = beatFrame(rw.from);
  const hours = [];
  for (let f = f0; f < beatFrame(rw.to); f++) {
    const s = at(f);
    assert.equal(s.ring.reverse, true);
    assert.ok(s.view.rewindOf, 'rewind frames must reference an earlier shot');
    hours.push(s.ring.hour);
  }
  for (let i = 1; i < hours.length; i++) assert.ok(hours[i] < hours[i - 1]);
  const order = [...new Set(Array.from({ length: 15 }, (_, k) => at(f0 + k).view.rewindOf))];
  const firstSeen = order.map((id) => CUT_SHEET.findIndex((s) => s.id === id));
  for (let i = 1; i < firstSeen.length; i++) assert.ok(firstSeen[i] < firstSeen[i - 1], 'reel must run back through the film');
});

test('timelapse-street-rush: mosaic grows 2 -> 4 -> 9 -> 16 cells and re-cuts on every sixteenth of the last beat', () => {
  const counts = MOSAIC_STAGES.map((st) => at(beatFrame(st.beat) + 1).view.cellCount);
  assert.deepEqual(counts, [2, 4, 9, 16]);
  const sixteenth = FRAMES_PER_BEAT / 4;
  const f = beatFrame(evalMod.MOSAIC_RECUT_FROM_BEAT);
  const r0 = at(f + 1).view.layers[1].recut;
  const r1 = at(Math.ceil(f + sixteenth) + 1).view.layers[1].recut;
  assert.equal(r1, r0 + 1);
  // new cells light up scattered, never all at once
  const lit = at(beatFrame(MOSAIC_STAGES[2].beat) + 1).view.layers[1].cells.filter((c) => c.lit).length;
  assert.ok(lit > 0 && lit < 9);
});

test('timelapse-street-rush: the count locks one digit per sixteenth', () => {
  const st = evalMod.countState(0);
  assert.equal(st.total, 4);
  st.lockFrames.forEach((lf, k) => assert.equal(lf, beatFrame(evalMod.COUNT_LOCK_BEAT + k / 4)));
  assert.equal(evalMod.countState(st.lockFrames.at(-1)).shown, SCREEN_TEXT.countDigits.text);
  assert.equal(evalMod.countState(st.lockFrames[0] - 1).locked, 0);
});

test('timelapse-street-rush: light-river window grows with the shutter and night uses the full shutter', () => {
  const f = beatFrame(3); // dawn clock, still night
  const wide = at(f, { shutter: 0.9 }).view.window;
  const narrow = at(f, { shutter: 0.2 }).view.window;
  assert.ok(wide > narrow && narrow > 0);
  const noon = at(beatFrame(9));
  const noonFull = at(beatFrame(9), { shutter: 1 });
  assert.ok(noon.view.window < noonFull.view.window * 0.6, 'daytime clouds keep the partial shutter');
});

test('timelapse-street-rush: every on-screen glyph exists in its font subset or in the drawn glyph tables', () => {
  for (const [name, run] of Object.entries(SCREEN_TEXT)) {
    for (const ch of run.text) {
      if (run.font === 'caps') assert.ok(compMod.WIDE_CAPS[ch], `${name}: no drawn capital "${ch}"`);
      else if (run.font === 'drawnHan') assert.ok(compMod.DRAWN_HAN[ch], `${name}: no drawn Han "${ch}"`);
      else assert.ok(FONT_CHARSETS[run.font].includes(ch), `${name}: "${ch}" is not in the ${run.font} subset`);
    }
  }
  // rolling digits of the count stay inside the digit subset too
  for (let f = 120; f < 150; f++) for (const ch of evalMod.countState(f).shown) assert.ok(FONT_CHARSETS.digits.includes(ch));
});

test('timelapse-street-rush: print grade keeps black matte bars, warms highlights and mutes chroma', () => {
  const h = compMod.create(ctx, {});
  h.apply(96, 0);
  const W = 64;
  const H = 40;
  const img = makeTestPatternRgba(W, H);
  const out = h.object.process(img, [W, H]);
  const bar = compMod.matteBarPx(W, H, 1.85);
  assert.ok(bar >= 1);
  for (let x = 0; x < W; x++) {
    const iTop = x * 4;
    const iBot = ((H - 1) * W + x) * 4;
    assert.equal(out[iTop] + out[iTop + 1] + out[iTop + 2], 0);
    assert.equal(out[iBot] + out[iBot + 1] + out[iBot + 2], 0);
  }
  // a neutral bright grey goes warm (R above B); a neutral dark grey keeps lifted blacks
  const grey = new Uint8ClampedArray(W * H * 4).fill(220);
  const g2 = h.object.process(grey, [W, H]);
  let rs = 0, bs = 0;
  const mid = (Math.floor(H / 2) * W) * 4;
  for (let i = mid; i < mid + W * 4; i += 4) { rs += g2[i]; bs += g2[i + 2]; }
  assert.ok(rs > bs, 'highlights must lean warm');
  const black = new Uint8ClampedArray(W * H * 4);
  for (let i = 3; i < black.length; i += 4) black[i] = 255;
  const g3 = h.object.process(black, [W, H]);
  assert.ok(g3[mid + 4 * 32] > 0, 'blacks are lifted inside the picture');
  h.dispose();
  // hard stop frames stay pure black
  const hs = compMod.create(ctx, {});
  hs.apply(beatFrame(16) + 2, 0);
  const g4 = hs.object.process(new Uint8ClampedArray(W * H * 4).fill(200), [W, H]);
  assert.equal(g4[mid] + g4[mid + 1] + g4[mid + 2], 0);
});
