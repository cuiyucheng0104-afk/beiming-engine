import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const {
  CRUISE_RATE, DESIGN_H, DESIGN_W, DIVE, HANDOVER_FRAMES, INKS, LAYER_DEPTH, NATIVE_FPS, PARAMS_SPEC, TOTAL_FRAMES, WORLDS,
  evaluate, layerScale, toScreen,
} = evalMod;
const ID = evalMod.CARD_ID;
const S = (f, params = {}) => evaluate(makeTestCtx(), params, f, 0).styleState;
const ALL = Array.from({ length: TOTAL_FRAMES }, (_, f) => S(f));
const camera = (st) => ({ level: st.level, local: st.local, zoom: st.zoom, focus: st.focus });

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { parallax: 0.4, roundness: 1.4, shadowAlpha: 0.3, flatten: 0.5, accentColor: '#3A7BD5' },
  frames: [0, 96, 192],
});

/** A Canvas2D stand-in that records every call, the path each fill consumes, and every property written. */
function recorder() {
  const log = [];
  const written = new Set();
  const state = { font: '10px sans-serif', fillStyle: '#000000', globalAlpha: 1, textAlign: 'start', textBaseline: 'alphabetic' };
  const PATH_OPS = new Set(['arc', 'arcTo', 'roundRect', 'rect', 'ellipse', 'bezierCurveTo', 'quadraticCurveTo', 'moveTo', 'lineTo', 'closePath']);
  let path = [];
  const g = new Proxy({}, {
    get(_, key) {
      if (key in state) return state[key];
      return (...args) => {
        if (key === 'beginPath') path = [];
        else if (PATH_OPS.has(key)) path.push({ op: key, args });
        log.push({ op: key, args, font: state.font, fill: state.fillStyle, path: key === 'fill' ? path.slice() : undefined });
      };
    },
    set(_, key, v) {
      state[key] = v;
      written.add(key);
      return true;
    },
  });
  return { g, log, written };
}

test(`${ID}: PARAMS_SPEC equals card.json; 30 fps, 300 frames`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(PARAMS_SPEC, card.params);
  assert.equal(NATIVE_FPS, 30);
  assert.equal(TOTAL_FRAMES, 300);
});

test(`${ID}: one continuous dive — depth never goes back, never jumps, cruises at one speed, and closes the loop`, () => {
  const step = CRUISE_RATE / NATIVE_FPS;
  for (let f = 1; f < TOTAL_FRAMES; f++) {
    const d = ALL[f].depth - ALL[f - 1].depth;
    assert.ok(d >= -1e-12, `depth goes back at frame ${f}`);
    assert.ok(d <= step + 1e-9, `depth jumps at frame ${f} (${d} > ${step})`);
    const t = f / NATIVE_FPS;
    if (t - 1 / NATIVE_FPS > DIVE.start + DIVE.rampIn && t < DIVE.end - DIVE.rampOut) {
      assert.ok(Math.abs(d - step) < 1e-9, `the cruise holds one speed (frame ${f})`);
    }
  }
  // hand-overs run through the four worlds in order and end on the first world again
  assert.deepEqual(HANDOVER_FRAMES.map((f) => ALL[f].level), [1, 2, 3, 0]);
  assert.equal(HANDOVER_FRAMES.at(-1), Math.round(DIVE.end * NATIVE_FPS));
  [0, ...HANDOVER_FRAMES].reduce((a, b) => {
    assert.ok(b - a >= NATIVE_FPS, `every world stays on screen at least a second (${a} → ${b})`);
    return b;
  });
  // the take ends on exactly the camera it began with
  for (let f = HANDOVER_FRAMES.at(-1); f < TOTAL_FRAMES; f++) assert.deepEqual(camera(ALL[f]), camera(ALL[0]), `frame ${f}`);
  assert.deepEqual(camera(ALL[0]), { level: 0, local: 0, zoom: 1, focus: [...WORLDS[0].focus] });
});

test(`${ID}: every portal holds a whole 16:9 world and fills the screen exactly when the camera reaches it`, () => {
  WORLDS.forEach((w, level) => {
    const P = w.portal;
    assert.ok(Math.abs(P.h / P.w - DESIGN_H / DESIGN_W) < 1e-12, `${w.key} portal is 16:9`);
    if (P.shape === 'circle') {
      assert.ok(Math.abs(Math.hypot(P.w, P.h) / 2 - P.r) < 1e-9, `${w.key}: the frame's corners sit on the rim`);
    } else {
      assert.ok(P.radius > 0, `${w.key}: frame portals have rounded corners`);
    }
    const [x0, y0] = toScreen(level, w.lnDepth, P.x, P.y);
    const [x1, y1] = toScreen(level, w.lnDepth, P.x + P.w, P.y + P.h);
    for (const [got, want] of [[x0, 0], [y0, 0], [x1, DESIGN_W], [y1, DESIGN_H]]) assert.ok(Math.abs(got - want) < 1e-6, `${w.key}: ${got} vs ${want}`);
    assert.deepEqual(toScreen(level, 0, 123, 456), [123, 456], 'a world at rest is drawn 1:1');
  });
});

test(`${ID}: parallax only lags far layers — no scaling at rest, never shrinks on screen, so no edge ever shows`, () => {
  const maxP = PARAMS_SPEC.parallax.range[1];
  for (const [world, depths] of Object.entries(LAYER_DEPTH)) {
    for (const [name, d] of Object.entries(depths)) {
      assert.ok(d > 0 && d * maxP < 1, `${world}.${name}`);
      assert.equal(layerScale(1, d, maxP), 1);
      for (let z = 1; z <= 13; z += 0.25) {
        const q = layerScale(z, d, maxP);
        assert.ok(q <= 1 && q * z >= 1 - 1e-12, `${world}.${name} at zoom ${z}`);
      }
    }
  }
  const order = Object.values(LAYER_DEPTH.harbour);
  for (let i = 1; i < order.length; i++) assert.ok(order[i] < order[i - 1], 'layers listed far to near lag less and less');
});

test(`${ID}: portal furniture melts only on the way through: veil 1 until halfway, gone by nine tenths`, () => {
  for (const st of ALL) {
    if (st.prog <= 0.5) assert.equal(st.veil, 1);
    if (st.prog >= 0.9) assert.equal(st.veil, 0);
  }
  assert.ok(ALL.some((st) => st.veil > 0 && st.veil < 1), 'some frames are mid-melt');
});

test(`${ID}: fills only — no outlines, gradients, blur or bitmaps; rounded corners; solid strips only as full-width bands; a small ink set`, () => {
  const banned = ['stroke', 'strokeRect', 'strokeText', 'rect', 'createLinearGradient', 'createRadialGradient', 'createConicGradient',
    'createPattern', 'drawImage', 'putImageData'];
  const frames = [...Array.from({ length: 60 }, (_, i) => i * 5), ...HANDOVER_FRAMES.map((f) => f - 1), TOTAL_FRAMES - 1];
  let maxInks = 0;
  for (const f of frames) {
    const { g, log, written } = recorder();
    compMod.paintFrame(g, [DESIGN_W, DESIGN_H], ALL[f]);
    for (const k of ['shadowBlur', 'filter', 'strokeStyle', 'lineWidth']) assert.ok(!written.has(k), `${k} set at frame ${f}`);
    const inks = new Set();
    let fills = 0;
    for (const call of log) {
      assert.ok(!banned.includes(call.op), `${call.op} at frame ${f}`);
      if (call.op === 'fillRect') assert.ok(call.args[2] >= DESIGN_W, `fillRect is only a full-width background band (frame ${f})`);
      if (call.op !== 'fill') continue;
      fills++;
      // a fill is one flat colour: an ink, or an ink laid translucently (shadow, glare, beam, melting furniture)
      const m = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(call.fill);
      if (m) {
        const a = Number(m[4]);
        assert.ok(a >= 0 && a <= 1, `alpha ${a} (frame ${f})`);
        if (a === 1) inks.add(m.slice(1, 4).join(','));
      } else {
        assert.match(call.fill, /^#[0-9A-F]{6}$/i, `fill ${call.fill} is a flat ink`);
        inks.add(parseHexColor(call.fill).join(','));
      }
      for (const seg of call.path.filter((s) => s.op === 'roundRect')) {
        const [, , w, h, r] = seg.args;
        assert.ok(r >= 0.12 * Math.min(w, h) - 1e-9, `rounded rect ${w}x${h} r=${r} is too square (frame ${f})`);
      }
    }
    assert.ok(fills > 100, `frame ${f} is built from many filled shapes`);
    maxInks = Math.max(maxInks, inks.size);
  }
  // each world keeps to a short ink list; a frame shows at most four worlds at once
  for (const [world, inks] of Object.entries(INKS)) assert.ok(Object.keys(inks).length <= 24, `${world} uses too many inks`);
  assert.ok(maxInks <= 4 * 24, `at most 96 flat inks in a frame (got ${maxInks})`);
});

test(`${ID}: halo discs step brighter toward the light, one tint at a time`, () => {
  for (const [base, light] of [[INKS.spyglass.sky, INKS.spyglass.sun], [INKS.kun.sky3, INKS.kun.moon]]) {
    const steps = compMod.haloSteps(base, light, 4);
    const lum = [base, ...steps, light].map((c) => rgbLuma(...parseHexColor(c)));
    for (let i = 1; i < lum.length; i++) assert.ok(lum[i] > lum[i - 1], `${steps} is not monotone`);
  }
});

test(`${ID}: every glyph comes from a repo font subset, one family per font, title and seal on screen at the end`, () => {
  const files = { NotoSansSC: 'NotoSansSC-var.woff2', MaShanZheng: 'MaShanZheng-400.woff2' };
  const cover = {};
  for (const [family, n] of Object.entries(files)) cover[family] = fontInfo(fs.readFileSync(new URL(`../../../../fonts/${n}`, import.meta.url))).cmap;
  const seen = new Set();
  for (let f = 0; f < TOTAL_FRAMES; f += 3) {
    const { g, log } = recorder();
    compMod.paintFrame(g, [DESIGN_W, DESIGN_H], ALL[f]);
    for (const call of log) {
      if (call.op !== 'fillText') continue;
      assert.ok(f / NATIVE_FPS >= evalMod.TITLE.plate, `text only after the loop closes (frame ${f})`);
      const m = /^(\d{3}) \d+px "([^"]+)"$/.exec(call.font);
      assert.ok(m, `font "${call.font}" must name exactly one family and no fallback`);
      assert.ok(cover[m[2]], `family ${m[2]} is not a repo subset`);
      for (const ch of String(call.args[0])) {
        assert.ok(cover[m[2]].has(ch.codePointAt(0)), `"${ch}" is not in the ${m[2]} subset (frame ${f})`);
        seen.add(ch);
      }
    }
  }
  for (const ch of '远航北冥') assert.ok(seen.has(ch), `expected "${ch}" on screen`);
});

test(`${ID}: paintFrame is a pure function of the state it is given`, () => {
  const draw = (f) => {
    const { g, log } = recorder();
    compMod.paintFrame(g, [640, 360], ALL[f]);
    return JSON.stringify(log);
  };
  for (const f of [0, 61, 140, 227, 280]) assert.equal(draw(f), draw(f));
  const h = compMod.create(makeTestCtx(), {});
  const viaHandle = (applied) => {
    const { g, log } = recorder();
    h.apply(applied, 0);
    h.object.renderCanvas(g, [640, 360], ALL[140]);
    return JSON.stringify(log);
  };
  assert.equal(viaHandle(0), viaHandle(299), 'renderCanvas ignores whatever frame was applied before');
});

test(`${ID}: the flattening pass pulls every pixel onto the inks of the world on screen`, () => {
  const [w, h] = [96, 54];
  const img = makeTestPatternRgba(w, h);
  const run = (frame) => {
    const hd = compMod.create(makeTestCtx(), { flatten: 1 });
    hd.apply(frame, 0);
    return { out: hd.object.process(img, [w, h]), palette: S(frame).palette };
  };
  for (const frame of [0, 96, 150, 192]) {
    const { out, palette } = run(frame);
    const inks = new Set(palette.map((c) => parseHexColor(c).join(',')));
    for (let i = 0; i < out.length; i += 4) assert.ok(inks.has(`${out[i]},${out[i + 1]},${out[i + 2]}`), `pixel ${i / 4} off-palette at frame ${frame}`);
  }
  assert.notDeepEqual(run(0).out, run(96).out, 'a new world brings its own inks');
  const none = compMod.create(makeTestCtx(), { flatten: 0 });
  none.apply(0, 0);
  assert.deepEqual(none.object.process(img, [w, h]), img, 'flatten 0 leaves the frame alone');
});
