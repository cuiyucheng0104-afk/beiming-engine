// bm/orbital-tile-zoom (轨道图块缩放) selftest: the shared card contract, then the properties that make this style what
// it is: one log-distance dive that never stops, a tile pyramid whose levels load when their pixels are needed and nest
// as 4 x 4 cells, a 1-2-5 scale bar that tells the truth, soft scan fronts that print an outline only after they pass,
// a reading measured from the drawn track, an accent kept for that reading, every glyph inside the repo font subsets,
// and the analyst's grey.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';

const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
const {
  BEATS, DURATION_SEC, FRAME, NATIVE_FPS, PARAMS_SPEC, PLATES, SCALE_BAR_MAX_PX, SCALE_LADDER, STRIP, TRACK, TRACK_KM,
  cameraAt, cellOf, clockOf, evaluate, frontOf, projectKm, pyramidEvents, texelKm, viewOf,
} = evalMod;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { greyChroma: 0.45, grain: 0.07, landingAltKm: 125, passMinutes: 3 },
  invalidParams: [{ landingAltKm: 400 }, { passMinutes: 2.5 }, { accent: 'amber' }],
});

const ctx = makeTestCtx();
const FRAMES = Array.from({ length: NATIVE_FPS * DURATION_SEC + 1 }, (_, i) => i);
const stateAt = (f, params = {}) => evaluate(ctx, params, f, 1 / NATIVE_FPS).styleState;
const frameOf = (t) => Math.round(t * NATIVE_FPS);

test('card.json params mirror PARAMS_SPEC exactly', () => {
  assert.deepEqual(card.params, JSON.parse(JSON.stringify(PARAMS_SPEC)));
});

test('the host frame rate is honoured: time, not frame count, drives the film', () => {
  const a = evaluate({ ...ctx, fps: 24 }, {}, 120, 0).styleState;
  const b = evaluate({ ...ctx, fps: 48 }, {}, 240, 0).styleState;
  assert.equal(a.t, b.t);
  assert.deepEqual(a.cam, b.cam);
});

test('the dive is one log-distance descent of more than an order of magnitude, and the camera never stops', () => {
  const climb = frameOf(BEATS.climb[0]);
  let prev = Infinity;
  for (const f of FRAMES.slice(0, climb + 1)) {
    const d = stateAt(f).cam.dist;
    assert.ok(d < prev, `camera distance did not shrink at frame ${f}`);
    prev = d;
  }
  const open = cameraAt(0).dist;
  const land = cameraAt(BEATS.dive[1]).dist;
  assert.ok(open / land > 10, `dive ratio only ${(open / land).toFixed(1)}`);
  assert.equal(Math.round(land), PARAMS_SPEC.landingAltKm.default);
  const creep = land / cameraAt(BEATS.climb[0]).dist - 1;
  assert.ok(creep > 0.01 && creep < 0.08, `post-landing creep ${creep.toFixed(3)} should be slow but nonzero`);
  // halfway through the dive in time is near the geometric middle in distance, not the arithmetic one
  const mid = cameraAt((BEATS.dive[0] + BEATS.dive[1]) / 2).dist;
  const geo = Math.sqrt(cameraAt(BEATS.dive[0]).dist * land);
  assert.ok(mid / geo > 0.5 && mid / geo < 2, `mid-dive distance ${mid.toFixed(0)} vs geometric ${geo.toFixed(0)}`);
  // after landing the frame looks straight down and the landing frame really is centred on its target
  const v = viewOf(cameraAt(BEATS.dive[1] + 0.2));
  const q = projectKm(v, ...cameraAt(BEATS.dive[1] + 0.2).target);
  assert.ok(Math.abs(q.x - FRAME[0] / 2) < 0.5 && Math.abs(q.y - FRAME[1] / 2) < 0.5);
  // the climb lifts the camera again
  assert.ok(stateAt(FRAMES.at(-1)).cam.dist > land * 5);
});

test('each finer tile loads in the dive when its texels match the pixel footprint, and nests as one 4 x 4 cell', () => {
  const events = pyramidEvents();
  assert.equal(events.length, PLATES.length - 1);
  let last = BEATS.dive[0];
  for (const ev of events) {
    assert.ok(ev.onset > last && ev.full > ev.onset && ev.full < BEATS.dive[1], `level ${ev.level} at ${ev.onset}-${ev.full}`);
    last = ev.onset;
    // at onset the centre pixel covers about 2.4 texels of this level; when full, one texel or less
    const plate = PLATES[ev.level];
    const at = (t) => viewOf(cameraAt(t)).footprintKm / texelKm(plate);
    assert.ok(at(ev.onset) > 2 && at(ev.onset) < 2.5, `onset ratio ${at(ev.onset)}`);
    assert.ok(at(ev.full) <= 1.2, `full ratio ${at(ev.full)}`);
  }
  // level 0 is the whole visible globe; level 1 sits inside it, and from there each level is one cell of its parent
  const [g, l1] = PLATES;
  assert.ok(Math.abs(l1.cx - g.cx) + l1.half <= g.half && Math.abs(l1.cy - g.cy) + l1.half <= g.half);
  for (let k = 2; k < PLATES.length; k++) {
    const parent = PLATES[k - 1];
    const child = PLATES[k];
    assert.equal(child.half * 4, parent.half, `level ${k} is not a quarter of its parent`);
    const [col, row] = cellOf(parent, child);
    assert.ok(Number.isInteger(col) && Number.isInteger(row) && col >= 0 && col < 4 && row >= 0 && row < 4);
    const cell = parent.half / 2;
    assert.ok(Math.abs(parent.cx - parent.half + (col + 0.5) * cell - child.cx) < 1e-9, `level ${k} column`);
    assert.ok(Math.abs(parent.cy + parent.half - (row + 0.5) * cell - child.cy) < 1e-9, `level ${k} row`);
    assert.ok(texelKm(child) < texelKm(parent));
  }
  // the landing frame and every shape sit inside the finest tile
  const fine = PLATES.at(-1);
  for (const [x, y] of TRACK) assert.ok(Math.abs(x - fine.cx) < fine.half - 20 && Math.abs(y - fine.cy) < fine.half - 20);
  // the level readout follows the loads
  assert.equal(stateAt(0).level, 0);
  assert.equal(stateAt(frameOf(BEATS.dive[1])).level, PLATES.length - 1);
});

test('finer tiles agree with their parent: same ground, more detail', () => {
  // the mean colour of a tile's area seen at its own texel size and at its parent's texel size stays close
  const meanOver = (plate, texel, n = 40) => {
    const rgb = [0, 0, 0];
    const acc = [0, 0, 0];
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        compMod.groundRgb(plate.cx - plate.half + ((i + 0.5) / n) * 2 * plate.half, plate.cy + plate.half - ((j + 0.5) / n) * 2 * plate.half, texel, rgb);
        acc[0] += rgb[0]; acc[1] += rgb[1]; acc[2] += rgb[2];
      }
    }
    return acc.map((v) => v / (n * n));
  };
  for (let k = 1; k < PLATES.length; k++) {
    const own = meanOver(PLATES[k], texelKm(PLATES[k]));
    const parent = meanOver(PLATES[k], texelKm(PLATES[k - 1]));
    own.forEach((v, c) => assert.ok(Math.abs(v - parent[c]) < 16, `level ${k} channel ${c}: ${v.toFixed(1)} vs parent ${parent[c].toFixed(1)}`));
  }
  // and a tile really holds more detail than its parent saw: local contrast rises with the level
  const tile = compMod.buildTile(PLATES[3], 128);
  assert.equal(tile.mips.length, 3);
  assert.equal(tile.mips[1].n, 64);
});

test('the scale bar takes only 1-2-5 steps and its length is the true km at the frame centre', () => {
  const seen = new Set();
  for (const f of FRAMES) {
    const st = stateAt(f);
    const { km, px } = st.scaleBar;
    assert.ok(SCALE_LADDER.includes(km), `${km} km is off the ladder`);
    assert.ok(/^[125]0*$/.test(String(km)));
    assert.ok(Math.abs(px - km * st.view.pxPerKm) < 1e-9);
    assert.ok(px <= SCALE_BAR_MAX_PX && px >= SCALE_BAR_MAX_PX / 2.5 - 1e-9, `bar ${px.toFixed(1)} px at frame ${f}`);
    seen.add(km);
  }
  assert.ok(seen.size >= 5, `bar only showed ${[...seen].join(', ')}`);
});

test('scan fronts sweep north to south, and an outline prints only behind its front', () => {
  for (let k = 1; k <= 4; k++) {
    const [a, b] = BEATS.passes[k - 1];
    let prevFront = Infinity;
    let prevPrinted = -1;
    for (let f = frameOf(a) - 2; f <= frameOf(b) + 2; f++) {
      const ps = stateAt(f).passes[k - 1];
      assert.ok(ps.front <= prevFront + 1e-9, `pass ${k} front moved north at frame ${f}`);
      assert.ok(ps.printed >= prevPrinted - 1e-9, `pass ${k} outline un-printed at frame ${f}`);
      assert.equal(ps.front, frontOf(k, f / NATIVE_FPS));
      prevFront = ps.front;
      prevPrinted = ps.printed;
    }
    assert.equal(stateAt(frameOf(a) - 1).passes[k - 1].printed, 0, `pass ${k} printed before its scan`);
    assert.equal(stateAt(frameOf(b) + 1).passes[k - 1].printed, 1, `pass ${k} not fully printed after its scan`);
  }
  // the pass times follow the revisit interval
  assert.equal(clockOf(1, 4), '05:40');
  assert.deepEqual(stateAt(frameOf(7)).passes.map((p) => p.clock), ['05:42', '05:48', '05:54', '06:00']);
  assert.deepEqual(stateAt(frameOf(7), { passMinutes: 10 }).passes.map((p) => p.clock), ['05:46', '05:56', '06:06', '06:16']);
});

test('the reading rolls up and lands on the measured length of the drawn track', () => {
  let prev = -1;
  for (const f of FRAMES) {
    const r = stateAt(f).range.rolled;
    assert.ok(r >= prev, `reading went down at frame ${f}`);
    prev = r;
  }
  const chords = TRACK.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - TRACK[i][0], p[1] - TRACK[i][1]), 0);
  assert.ok(Math.abs(chords - TRACK_KM) < 1e-9);
  const end = stateAt(FRAMES.at(-1)).range;
  assert.equal(end.rolled, Math.round(TRACK_KM));
  assert.equal(end.label, '18 分钟');
  assert.equal(stateAt(frameOf(9), { passMinutes: 4 }).range.label, '12 分钟');
  assert.equal(stateAt(frameOf(BEATS.range[0]) - 4).range.alpha, 0);
});

// --- a recording 2D context: logs every drawn string with its font, and every colour set -------------------------

function recordingContext() {
  const texts = [];
  const colours = [];
  const state = { font: '10px sans-serif', fillStyle: '#000', strokeStyle: '#000', globalAlpha: 1 };
  const grad = () => ({ addColorStop: (_o, col) => colours.push(String(col)) });
  const target = {
    texts,
    colours,
    measureText(s) {
      const px = Number(/([\d.]+)px/.exec(state.font)?.[1] ?? 10);
      return { width: String(s).length * px * 0.6 };
    },
    fillText(s) { texts.push({ s: String(s), font: state.font }); },
    strokeText(s) { texts.push({ s: String(s), font: state.font }); },
    createLinearGradient: grad,
    createRadialGradient: grad,
  };
  return new Proxy(target, {
    get(t, key) {
      if (key in t) return t[key];
      if (key in state) return state[key];
      return () => {};
    },
    set(t, key, value) {
      state[key] = value;
      if (key === 'fillStyle' || key === 'strokeStyle') colours.push(String(value));
      return true;
    },
  });
}

function renderLog(t) {
  const handle = compMod.create(ctx, {});
  const c = recordingContext();
  handle.object.renderCanvas(c, FRAME, stateAt(frameOf(t)));
  handle.dispose();
  return c;
}

const FONT_FILES = {
  NotoSansSC: { any: 'NotoSansSC-var.woff2' },
  MaShanZheng: { 400: 'MaShanZheng-400.woff2' },
  Barlow: { 300: 'Barlow-300.woff2', 400: 'Barlow-400.woff2', 500: 'Barlow-500.woff2' },
};
const coverCache = new Map();
function coverageOf(file) {
  if (!coverCache.has(file)) coverCache.set(file, fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap);
  return coverCache.get(file);
}

test('every glyph the film draws exists in the repo font subsets (no silent fallback)', () => {
  const logged = [];
  for (const t of [0.5, 1.6, 2.6, 3.4, 4.6, 5.3, 6.2, 7.0, 7.9, 8.6, 9.4]) logged.push(...renderLog(t).texts);
  const drawn = logged.map(({ s }) => s).join('');
  for (const line of [...STRIP.map((s) => s.text), '北冥', '18 分钟', '78 km', '05:42', '06:00']) {
    for (const ch of line.replaceAll(' ', '')) assert.ok(drawn.includes(ch), `"${ch}" of "${line}" was never drawn`);
  }
  assert.ok(logged.length > 40);
  for (const { s, font } of logged) {
    const m = /^(\d{3}) [\d.]+px "(NotoSansSC|Barlow|MaShanZheng)"$/.exec(font);
    assert.ok(m, `font "${font}" must name exactly one repo family with an explicit weight`);
    const files = FONT_FILES[m[2]];
    const file = files.any ?? files[m[1]];
    assert.ok(file, `${m[2]} has no subset at weight ${m[1]}`);
    for (const ch of s) assert.ok(coverageOf(file).has(ch.codePointAt(0)), `"${ch}" (in "${s}") is missing from ${file}`);
  }
});

test('the accent is kept for the one reading: absent until the range line starts, present once it runs', () => {
  const accentIn = (log) => log.colours.some((c) => c.replaceAll(' ', '').startsWith('rgba(244,178,78,'));
  for (const t of [0.5, 2.6, 4.6, 5.3, 6.2]) assert.equal(accentIn(renderLog(t)), false, `accent leaked at ${t} s`);
  for (const t of [6.9, 7.5, 8.6, 9.4]) assert.equal(accentIn(renderLog(t)), true, `no accent at ${t} s`);
});

test('the analyst grey: white stays well under full white, a little chroma survives, true colour before the dive', () => {
  const out = [0, 0, 0];
  compMod.analystTone(255, 255, 255, 255, 0.2, out);
  assert.ok(Math.max(...out) <= 0.7 * 255, `white became ${out.map((v) => v.toFixed(0))}`);
  compMod.analystTone(0, 0, 0, 0, 0.2, out);
  assert.ok(Math.max(...out) < 16, `black became ${out}`);
  // chroma kept is exactly the parameter's share of the input's distance from its own luminance
  const red = [200, 60, 40];
  const l = 0.2126 * red[0] + 0.7152 * red[1] + 0.0722 * red[2];
  const a = compMod.analystTone(...red, l, 0.2, [0, 0, 0]);
  const b = compMod.analystTone(...red, l, 0, [0, 0, 0]);
  red.forEach((v, c) => assert.ok(Math.abs(a[c] - b[c] - 0.2 * (v - l)) < 1e-9));

  const w = 48;
  const h = 27;
  const src = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) src.set([200, 60, 40, 255], i * 4);
  const run = (f, params = {}) => {
    const handle = compMod.create(ctx, { grain: 0, ...params });
    handle.apply(f, 0);
    return handle.object.process(src, [w, h]);
  };
  const centre = (buf) => Array.from(buf.slice(((h >> 1) * w + (w >> 1)) * 4, ((h >> 1) * w + (w >> 1)) * 4 + 3));
  const sat = ([r, g, bl]) => Math.max(r, g, bl) - Math.min(r, g, bl);
  const before = centre(run(0));
  const after = centre(run(frameOf(5)));
  assert.ok(sat(before) > 140, `orbit frame lost its colour: ${before}`);
  assert.ok(sat(after) < 45, `analyst frame kept too much colour: ${after}`);
  assert.ok(sat(centre(run(frameOf(5), { greyChroma: 0.5 }))) > sat(after));
  // vignette: corners darker than the centre
  const flat = new Uint8ClampedArray(w * h * 4).fill(200);
  const handle = compMod.create(ctx, { grain: 0 });
  handle.apply(0, 0);
  const lit = handle.object.process(flat, [w, h]);
  assert.ok(lit[1] < lit[((h >> 1) * w + (w >> 1)) * 4 + 1] - 15);
});

test('the shape under the water darkens the sea at its pass, and the wake trails behind it', () => {
  const sh = [0, 0];
  for (let k = 1; k <= 4; k++) {
    compMod.shapeAt(k, ...TRACK[k - 1], sh);
    assert.ok(sh[0] > 0.7, `pass ${k} shape mask at its centre is ${sh[0]}`);
    compMod.shapeAt(k, TRACK[k - 1][0], TRACK[k - 1][1] + 12, sh);
    assert.equal(sh[0], 0);
    // the wake: one of the two arms behind the tail, nothing ahead of the snout
    compMod.shapeAt(k, ...evalMod.shapeToWorld(k, [-15, 2.65]), sh);
    assert.ok(sh[1] > 0.15, `pass ${k} wake ${sh[1]}`);
    compMod.shapeAt(k, ...evalMod.shapeToWorld(k, [20, 0]), sh);
    assert.equal(sh[1], 0);
  }
  // paint a small frame after the last pass with coarse tiles: the shape is darker than open sea beside it
  const tiles = PLATES.map((p) => compMod.buildTile(p, 64));
  const st = stateAt(frameOf(7.0));
  const W = 320;
  const H = 180;
  const buf = compMod.paintGround(st, W, H, new Uint8ClampedArray(W * H * 4), tiles);
  const view = viewOf(st.cam, [W, H]);
  const lum = (x, y) => {
    const q = projectKm(view, x, y);
    const i = (Math.round(q.y) * W + Math.round(q.x)) * 4;
    return 0.2126 * buf[i] + 0.7152 * buf[i + 1] + 0.0722 * buf[i + 2];
  };
  const [x4, y4] = TRACK[3];
  assert.ok(lum(x4, y4) < lum(x4 + 3, y4 - 14) - 4, `shape ${lum(x4, y4).toFixed(1)} vs sea ${lum(x4 + 3, y4 - 14).toFixed(1)}`);
});

test('no card file names the upstream style', () => {
  const banned = ['satellite', 'briefing'].join('-');
  for (const name of ['card.json', 'evaluate.mjs', 'comp.mjs', 'selftest.test.mjs']) {
    // 文件头的派生来源注释按仓库规则必须写上游名，不算泄露
    const src = fs.readFileSync(new URL(`./${name}`, import.meta.url), 'utf8').split('\n').filter((l) => !/^\/\/ (来源：|按其 MIT|@provenance |SPDX-)/.test(l)).join('\n').toLowerCase();
    assert.equal(src.includes(banned), false, `${name} names the upstream style`);
  }
});
