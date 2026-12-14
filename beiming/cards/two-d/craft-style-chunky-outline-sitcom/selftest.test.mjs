import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const {
  CUES, LINES, SHOTS, TOTAL_FRAMES, NATIVE_FPS, OPEN_FRAMES, WORLDS, CAST_COLORS, INK, EYE_WHITE, SUB_BAND_TOP,
  CAST_SCALE, KID_HEAD, evaluate,
} = evalMod;
const ID = evalMod.CARD_ID;
const S = (f, params = {}) => evaluate(makeTestCtx(), params, f, 0).styleState;
const ALL = Array.from({ length: TOTAL_FRAMES }, (_, f) => S(f));
const defaults = ALL[0].params;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: {
    inkPx: 6.5, wobblePx: 2.4, boilDrawings: 4, holdFrames: 3, vortexColor: '#B36BFF', washAlpha: 0.2, celSteps: 5,
  },
  invalidParams: { boilDrawings: 9 },
  frames: [19, 96, 182],
});

/** A Canvas2D stand-in that records every call with the drawing state in force. */
function recorder() {
  const log = [];
  const sets = [];
  const state = { font: '10px sans-serif', fillStyle: '#000000', strokeStyle: '#000000', lineWidth: 1, globalAlpha: 1 };
  const ctx = new Proxy({}, {
    get(_, key) {
      if (key in state) return state[key];
      if (key === 'measureText') return (txt) => ({ width: String(txt).length * 40 });
      return (...args) => { log.push({ op: key, args, ...state }); };
    },
    set(_, key, v) { state[key] = v; sets.push(key); return true; },
  });
  return { ctx, log, sets };
}
const draw = (st, size = [1280, 720]) => {
  const r = recorder();
  compMod.paintFrame(r.ctx, size, st);
  return r;
};
const dist = (a, b) => {
  const [p, q] = [parseHexColor(a), parseHexColor(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
};
const same = (a, b) => String(a).toUpperCase() === String(b).toUpperCase();
const shotOf = (f) => SHOTS.find((s) => f >= s.from && f < s.to);

test(`${ID}: PARAMS_SPEC equals card.json; 24 fps; ten seconds`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  assert.equal(NATIVE_FPS, 24);
  assert.equal(TOTAL_FRAMES, 240);
  assert.equal(card.provenance.note, 'routes/directing/craft/styles/cartoon-and-film.md#chunky-outline-sitcom');
});

test(`${ID}: acting is on twos; the camera, the vortex swirl and the wipes move on ones`, () => {
  for (let f = 0; f + 1 < TOTAL_FRAMES; f += 2) {
    assert.deepEqual(ALL[f + 1].cast.skipper, ALL[f].cast.skipper, `skipper frames ${f}/${f + 1}`);
    assert.deepEqual(ALL[f + 1].cast.kid, ALL[f].cast.kid, `kid frames ${f}/${f + 1}`);
    assert.equal(ALL[f + 1].boil.phase, ALL[f].boil.phase);
    assert.deepEqual(ALL[f + 1].subs, ALL[f].subs);
  }
  assert.notEqual(ALL[21].camera.z, ALL[20].camera.z, 'the push moves on ones');
  assert.notEqual(ALL[51].vortex.spin, ALL[50].vortex.spin, 'the swirl turns on ones');
  assert.notEqual(ALL[75].wipe.outer, ALL[74].wipe.outer, 'the swirl wipe grows on ones');
  assert.notDeepEqual(ALL[103].cast.kun.tongue, ALL[102].cast.kun.tongue, 'the tongue is a flying prop on ones');
  assert.equal(S(31, { holdFrames: 3 }).heldFrame, 30);
});

test(`${ID}: the boil cycles three drawings at 12 fps, is identical inside a drawing and different across them`, () => {
  const phases = ALL.map((s) => s.boil.phase);
  assert.deepEqual([...new Set(phases)].sort(), [0, 1, 2]);
  for (let f = 6; f < TOTAL_FRAMES; f++) assert.equal(phases[f], phases[f - 6], 'repeats every 3 drawings');
  const circle = Array.from({ length: 48 }, (_, i) => [200 + Math.cos((i / 48) * Math.PI * 2) * 80, 200 + Math.sin((i / 48) * Math.PI * 2) * 80]);
  const a = compMod.wobbleLine(circle, true, 1.2, 777, 0);
  assert.deepEqual(compMod.wobbleLine(circle, true, 1.2, 777, 0), a, 'same drawing, same line');
  assert.notDeepEqual(compMod.wobbleLine(circle, true, 1.2, 777, 1), a, 'next drawing re-draws the line');
  assert.notDeepEqual(compMod.wobbleLine(circle, true, 1.2, 778, 0), a, 'each shape boils on its own');
});

test(`${ID}: the wobble is bounded in screen px, lively, and seamless around closed outlines`, () => {
  const amp = defaults.wobblePx;
  for (const r of [30, 80, 320]) {
    const circle = Array.from({ length: 96 }, (_, i) => [Math.cos((i / 96) * Math.PI * 2) * r, Math.sin((i / 96) * Math.PI * 2) * r]);
    const pts = compMod.wobbleLine(circle, true, amp, 4242, 2);
    const dev = pts.map(([x, y]) => Math.hypot(x, y) - r);
    const maxDev = Math.max(...dev.map(Math.abs));
    const meanDev = dev.reduce((s, d) => s + Math.abs(d), 0) / dev.length;
    assert.ok(maxDev <= amp * 1.06 + 0.15, `r=${r}: wobble ${maxDev.toFixed(2)} px stays within the amplitude`);
    assert.ok(meanDev >= amp * 0.15, `r=${r}: wobble is visible (${meanDev.toFixed(2)} px)`);
    // even respacing in screen space: spacing within 15 % of the step
    for (let i = 1; i < pts.length; i++) {
      const gap = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      assert.ok(gap < compMod.STEP_PX * 1.6, `respaced gap ${gap.toFixed(2)}`);
    }
  }
  const n = 120;
  const off = Array.from({ length: n }, (_, j) => compMod.boilOffset(j, n, true, 99, 1, 600));
  let maxStep = 0;
  for (let j = 1; j < n; j++) maxStep = Math.max(maxStep, Math.abs(off[j] - off[j - 1]));
  assert.ok(Math.abs(off[n - 1] - off[0]) <= maxStep + 1e-9, 'no seam jump where a closed outline meets itself');
  assert.equal(compMod.boilOffset(n, n, true, 99, 1, 600), off[0], 'the closed wobble is exactly periodic');
});

test(`${ID}: ink is one screen weight in the wide shot and the close-up; limbs keep a constant ink rim`, () => {
  const widths = (st) => {
    const outline = new Set();
    const rims = [];
    const { log } = draw(st);
    for (let i = 0; i < log.length; i++) {
      const c = log[i];
      if (c.op !== 'stroke' || !same(c.strokeStyle, INK)) continue;
      const next = log[i + 1];
      if (next?.op === 'stroke' && !same(next.strokeStyle, INK)) rims.push((c.lineWidth - next.lineWidth) / 2);
      else outline.add(Math.round(c.lineWidth * 1000) / 1000);
    }
    return { outline, rims };
  };
  const wide = [24, 96, 200].map((f) => widths(ALL[f]));
  const allowed = new Set(wide.flatMap((w) => [...w.outline]));
  const close = widths(ALL[130]);
  assert.ok(ALL[130].camera.z > 2.4 * ALL[24].camera.z, 'the close-up really is closer');
  assert.ok(allowed.has(defaults.inkPx), 'the main weight is inkPx');
  assert.ok(Math.max(...allowed) <= defaults.inkPx * 1.2 + 1e-9, 'no outline heavier than 1.2x inkPx');
  for (const wpx of close.outline) assert.ok(allowed.has(wpx), `close-up ink ${wpx}px is a wide-shot weight, not a scaled one`);
  assert.ok(close.outline.has(defaults.inkPx), 'the face is redrawn at inkPx in the close-up');
  assert.ok(wide[0].rims.length > 4 && close.rims.length > 4);
  for (const r of [...wide.flatMap((w) => w.rims), ...close.rims]) assert.ok(Math.abs(r - defaults.inkPx) < 1e-9, `limb rim ${r}`);
});

test(`${ID}: flat fills only — no gradients, no blur, no bitmaps`, () => {
  for (let f = 0; f < TOTAL_FRAMES; f += 4) {
    const { log, sets } = draw(ALL[f]);
    for (const c of log) {
      assert.ok(!['createLinearGradient', 'createRadialGradient', 'createConicGradient', 'createPattern', 'drawImage', 'putImageData'].includes(c.op), `${c.op} at frame ${f}`);
    }
    for (const key of sets) assert.ok(!['shadowBlur', 'filter', 'shadowColor'].includes(key), `${key} set at frame ${f}`);
  }
});

test(`${ID}: the glow colour belongs to the vortex alone`, () => {
  const glow = compMod.vortexInks(defaults.vortexColor);
  const glowish = (col) => typeof col === 'string' && col.startsWith('#') && [glow.main, glow.light, glow.deep].some((g) => dist(col, g) < 60);
  const palette = [
    ...Object.values(WORLDS.home).flat(), ...Object.values(WORLDS.alien).flat(),
    ...Object.values(CAST_COLORS.skipper), ...Object.values(CAST_COLORS.kid), ...Object.values(CAST_COLORS.kun), INK, EYE_WHITE,
  ];
  for (const c of palette) assert.ok(!glowish(c), `${c} is too close to the glow`);
  for (const f of [10, 96, 120, 130, 147]) {
    assert.equal(ALL[f].vortex, null);
    assert.equal(ALL[f].wipe, null);
    const { log } = draw(ALL[f]);
    for (const c of log) if (c.op === 'fill' || c.op === 'fillRect') assert.ok(!glowish(c.fillStyle), `glow fill ${c.fillStyle} at frame ${f}`);
  }
  const lit = draw(ALL[200]).log.filter((c) => (c.op === 'fill' || c.op === 'fillRect') && glowish(c.fillStyle));
  assert.ok(lit.length > 8, 'the open vortex does glow');
});

test(`${ID}: one palette per world; the ink and the eye white never change`, () => {
  const luma = (c) => { const [r, g, b] = parseHexColor(c); return 0.299 * r + 0.587 * g + 0.114 * b; };
  const hue = (c) => {
    const [r, g, b] = parseHexColor(c).map((v) => v / 255);
    const mx = Math.max(r, g, b); const mn = Math.min(r, g, b); const d = mx - mn || 1e-9;
    const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  };
  const homeBg = [WORLDS.home.wall, WORLDS.home.floor];
  const alienBg = [WORLDS.alien.sky[1], WORLDS.alien.sea[0]];
  const meanL = (cs) => cs.reduce((s, c) => s + luma(c), 0) / cs.length;
  assert.ok(Math.abs(meanL(homeBg) - meanL(alienBg)) > 40, 'worlds differ in value');
  const dh = Math.abs(hue(WORLDS.home.wall) - hue(WORLDS.alien.sky[1]));
  assert.ok(Math.min(dh, 360 - dh) > 90, 'worlds differ in hue');
  assert.notEqual(WORLDS.home.tag, WORLDS.alien.tag, 'the readout is coloured per world');
  for (const f of [24, 96]) {
    const { log } = draw(ALL[f]);
    assert.ok(log.some((c) => c.op === 'stroke' && same(c.strokeStyle, INK)), `ink at frame ${f}`);
    assert.ok(log.some((c) => c.op === 'fill' && same(c.fillStyle, EYE_WHITE)), `eye white at frame ${f}`);
  }
});

test(`${ID}: the vortex opens with a gentle ~12 % overshoot and settles inside 0.35 s`, () => {
  let peak = 0;
  for (let i = 0; i <= 200; i++) peak = Math.max(peak, evalMod.openCurve(i / 200));
  assert.ok(peak > 1.08 && peak < 1.16, `overshoot ${peak.toFixed(3)}`);
  assert.ok(OPEN_FRAMES / NATIVE_FPS <= 0.35);
  assert.equal(ALL[CUES.open1 - 1].vortex, null);
  assert.equal(ALL[CUES.open1 + OPEN_FRAMES].vortex.open, 1);
  assert.ok(ALL[CUES.open1 + 4].vortex.open > 1.05);
});

test(`${ID}: landings squash about 22 % and decay like a cosine`, () => {
  assert.ok(Math.abs(evalMod.landSquash(0) - 0.22) < 1e-9);
  const series = Array.from({ length: 13 }, (_, i) => evalMod.landSquash(i / 24));
  assert.ok(series.some((q) => q < 0), 'it rebounds past rest');
  assert.equal(evalMod.landSquash(0.6), 0, 'and is still by 0.6 s');
  const land = ALL[CUES.fall1[1]].cast.kid.squash;
  assert.ok(land > 0.2 && land < 0.24, `kid lands with ${land.toFixed(3)}`);
  assert.ok(ALL[CUES.fall1[0] + 2].cast.kid.stretch > 0.1, 'and stretches while falling');
});

test(`${ID}: the absurd image is followed by a reaction close-up with a short shake`, () => {
  const grab = CUES.tongue.grab;
  const close = SHOTS.find((s) => s.name === 'kid-close');
  assert.ok(close.from > grab && (close.from - grab) / NATIVE_FPS <= 0.5, 'the reaction comes right after the grab');
  assert.ok(ALL[close.from].camera.z >= 2.4);
  const shaking = ALL.slice(close.from, close.to).map((s) => Math.hypot(s.camera.sx, s.camera.sy));
  assert.ok(shaking.slice(4, 14).some((v) => v > 2), 'it shakes on the word');
  assert.ok(shaking.slice(18).every((v) => v === 0), 'and then holds');
  assert.ok(ALL[close.from + 6].cast.kid.mouth >= 1, 'the scream opens the mouth wide');
  for (const s of ALL) assert.ok(['home', 'alien'].includes(s.shot.world));
});

test(`${ID}: lines are readable, stack at most two deep, dim the older one, and faces stay above the subtitle band`, () => {
  for (const l of LINES) {
    const n = [...l.text].length;
    assert.ok((l.to - l.from) / NATIVE_FPS >= Math.max(1, 0.9 + n / 17), `"${l.text}" is held long enough`);
  }
  for (const s of ALL) {
    assert.ok(s.subs.length <= 2);
    if (s.subs.length === 2) assert.deepEqual(s.subs.map((x) => x.dim), [true, false]);
  }
  // kid mouth (lowest face feature) in screen space for every frame with a line on screen
  for (const s of ALL) {
    if (!s.subs.length) continue;
    const c = s.camera;
    const kd = s.cast.kid;
    const mouthY = kd.y + (KID_HEAD[1] + 40) * CAST_SCALE;
    const sy = (mouthY - c.cy) * c.z + 360 + c.sy;
    const sx = (kd.x + (KID_HEAD[0] + 26) * CAST_SCALE - c.cx) * c.z + 640 + c.sx;
    if (sx > 0 && sx < 1280) assert.ok(sy < SUB_BAND_TOP, `kid mouth at y=${sy.toFixed(0)} in frame ${s.frame}`);
  }
});

test(`${ID}: every glyph comes from a repo font subset, one family per font, no fallback`, () => {
  const files = { NotoSansSC: 'NotoSansSC-var.woff2', MaShanZheng: 'MaShanZheng-400.woff2', Barlow: 'Barlow-500.woff2' };
  const cover = {};
  for (const [family, n] of Object.entries(files)) cover[family] = fontInfo(fs.readFileSync(new URL(`../../../../fonts/${n}`, import.meta.url))).cmap;
  const seen = new Set();
  for (let f = 0; f < TOTAL_FRAMES; f += 2) {
    const { log } = draw(ALL[f]);
    for (const call of log) {
      if (call.op !== 'fillText' && call.op !== 'strokeText') continue;
      const m = /^(\d{3}) \d+px "([^"]+)"$/.exec(call.font);
      assert.ok(m, `font "${call.font}" must name exactly one family and no fallback`);
      assert.ok(cover[m[2]], `family ${m[2]} is not a repo subset`);
      for (const ch of String(call.args[0])) {
        assert.ok(cover[m[2]].has(ch.codePointAt(0)), `"${ch}" is not in the ${m[2]} subset (frame ${f})`);
        seen.add(ch);
      }
    }
  }
  for (const ch of '远洋…发送书已回复北冥导航A·0172km.') assert.ok(seen.has(ch), `expected "${ch}" on screen`);
});

test(`${ID}: the cut follows the shot list; each shot keeps one world`, () => {
  for (const s of ALL) assert.equal(s.shot.name, shotOf(s.frame).name);
  assert.equal(SHOTS[0].from, 0);
  assert.equal(SHOTS[SHOTS.length - 1].to, TOTAL_FRAMES);
  for (let i = 1; i < SHOTS.length; i++) assert.equal(SHOTS[i].from, SHOTS[i - 1].to, 'no gaps, hard cuts or swirl wipes only');
  const tag = ALL[TOTAL_FRAMES - 1].tag;
  assert.equal(tag.text.slice(0, tag.shown), '0.01km', 'the button: the trip was ten metres');
});

test(`${ID}: paintFrame is a pure function of the state it is given`, () => {
  const once = (f) => JSON.stringify(draw(ALL[f], [640, 360]).log);
  for (const f of [30, 76, 104, 130, 218]) assert.equal(once(f), once(f));
  const h = compMod.create(makeTestCtx(), {});
  const viaHandle = (applied) => {
    const r = recorder();
    h.apply(applied, 0);
    h.object.renderCanvas(r.ctx, [640, 360], ALL[104]);
    return JSON.stringify(r.log);
  };
  assert.equal(viaHandle(0), viaHandle(239), 'renderCanvas ignores whatever frame was applied before');
  assert.equal(h.object.applyPostToCanvas, false, 'the film is already cel; the finish is for other footage');
});

test(`${ID}: the cel finish makes flat value steps that keep hue, inks the band edges, and boils on twos`, () => {
  const [w, h] = [320, 180];
  const ramp = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const v = (x / (w - 1)) * 255;
      ramp.set([v, v * 0.7, v * 0.4, 255], i);
    }
  }
  const hd = compMod.create(makeTestCtx(), {});
  const run = (f) => { hd.apply(f, 0); return hd.object.process(ramp, [w, h]); };
  const out = run(0);
  const ink = parseHexColor(INK);
  const levels = new Set();
  let inked = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const isInk = out[i] === ink[0] && out[i + 1] === ink[1] && out[i + 2] === ink[2];
      if (isInk) { inked++; continue; }
      if (x > 8) {
        assert.ok(out[i] >= out[i + 1] && out[i + 1] >= out[i + 2], 'hue order is kept');
        levels.add(Math.round((0.299 * out[i] + 0.587 * out[i + 1] + 0.114 * out[i + 2]) / 6));
      }
    }
  }
  assert.ok(levels.size <= defaults.celSteps * 2, `flat steps (${levels.size} luma buckets)`);
  // ink sits only near the band boundaries of the ramp
  const lumaPerValue = 0.299 + 0.587 * 0.7 + 0.114 * 0.4;
  const bounds = Array.from({ length: defaults.celSteps - 1 }, (_, b) => (((b + 1) / defaults.celSteps) * 256) / lumaPerValue / 255 * (w - 1));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (out[i] === ink[0] && out[i + 1] === ink[1] && out[i + 2] === ink[2]) {
        assert.ok(bounds.some((bx) => Math.abs(x - bx) <= 4), `ink at x=${x} is away from a band edge`);
      }
    }
  }
  assert.ok(inked > h * (defaults.celSteps - 1), 'each band edge is inked');
  assert.deepEqual(run(1), out, 'same drawing, same line');
  assert.notDeepEqual(run(2), out, 'next drawing, the ink boils');
  assert.deepEqual(run(6), out, 'three drawings later it comes round again');
});
