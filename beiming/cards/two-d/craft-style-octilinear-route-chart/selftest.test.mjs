import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { FONT_SUBSETS, fontCovers, stripAffine } = compMod;
const {
  CARTOUCHE, COUNTER, COUNTER_HOLD, DURATION, FPS, FRAME_H, FRAME_W, GLYPHS, GROW_MAX, ISLE, LAYOUT, MAX_TILT, RIVER, SEA, SHEET,
  cameraAt, cameraRig, counterRect, counterRow, drawnLength, evaluate, inWater, isOctilinearRun, labelBox, missingGlyphs, phaseHead,
  pointAt, polyDist, riverCrossingTime, toScreen, toSheet,
} = evalMod;
const ID = 'two-d.craft-style-octilinear-route-chart';
const FRAMES = Math.round(DURATION * FPS);

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { tiltGain: 0.6, apertureGain: 1.4, lineWeight: 1.5, accentColor: '#2266CC' },
  invalidParams: { tiltGain: 5 },
  frames: [24, 140, 280],
});

const stateAt = (f) => evaluate(makeTestCtx(), {}, f, 0).styleState;
const readSeconds = (text) => {
  const cjk = [...text].filter((ch) => /[㐀-鿿]/.test(ch)).length;
  return cjk / 4.5 + ([...text].length - cjk) / 15 + 1.5;
};

test(`${ID}: routes, coast, isle and river run only at 0/45/90 degrees and every corner is filleted`, () => {
  for (const ln of LAYOUT.lines) {
    for (let i = 1; i < ln.raw.length; i++) assert.ok(isOctilinearRun(ln.raw[i - 1], ln.raw[i]), `${ln.id} leg ${i} is off the grid`);
    let worst = 0;
    for (let i = 1; i < ln.m.pts.length - 1; i++) {
      const [a, b, c] = [ln.m.pts[i - 1], ln.m.pts[i], ln.m.pts[i + 1]];
      const t1 = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const t2 = Math.atan2(c[1] - b[1], c[0] - b[0]);
      worst = Math.max(worst, Math.abs(Math.atan2(Math.sin(t2 - t1), Math.cos(t2 - t1))));
    }
    assert.ok(worst < (16 * Math.PI) / 180, `${ln.id} keeps a sharp corner (${((worst * 180) / Math.PI).toFixed(1)} deg)`);
  }
  for (const poly of [SEA, ISLE]) for (let i = 0; i < poly.length; i++) assert.ok(isOctilinearRun(poly[i], poly[(i + 1) % poly.length]));
  for (let i = 1; i < RIVER.pts.length; i++) assert.ok(isOctilinearRun(RIVER.pts[i - 1], RIVER.pts[i]));
});

test(`${ID}: a line under water is drawn as a tunnel, and the ferry touches at most half a grid step of land at each end`, () => {
  for (const ln of LAYOUT.lines) {
    if (ln.form === 'ferry') continue;
    for (let s = 0; s <= ln.m.len; s += 0.05) {
      const [x, y] = pointAt(ln.m, s);
      if (polyDist(x, y, RIVER.pts) < RIVER.w / 2 - 0.02) assert.ok(ln.tunnels.some(([a, b]) => s >= a && s <= b), `${ln.id} crosses the river at ${s.toFixed(2)} without a tunnel`);
      if (polyDist(x, y, RIVER.pts) >= RIVER.w / 2) assert.ok(!inWater(x, y), `${ln.id} runs through open sea at ${s.toFixed(2)}`);
    }
  }
  const ferry = LAYOUT.byId.F;
  const wet = [];
  for (let s = 0; s <= ferry.m.len + 1e-9; s += 0.02) wet.push([s, inWater(...pointAt(ferry.m, s).slice(0, 2))]);
  const firstWet = wet.find(([, w]) => w)[0];
  const lastWet = [...wet].reverse().find(([, w]) => w)[0];
  assert.ok(firstWet <= 0.5 && ferry.m.len - lastWet <= 0.5, `ferry land ${firstWet.toFixed(2)} / ${(ferry.m.len - lastWet).toFixed(2)} G`);
  assert.ok(wet.filter(([s]) => s > firstWet && s < lastWet).every(([, w]) => w), 'the ferry leaves the water mid-crossing');
});

test(`${ID}: every station name has stroke glyphs, names never overlap each other or the cartouche, and stay on the sheet`, () => {
  const boxes = [];
  for (const lb of Object.values(LAYOUT.labels)) {
    assert.deepEqual(missingGlyphs(lb.text), [], `no glyph for ${lb.text}`);
    const b = labelBox(lb, lb.tier <= 2 ? GROW_MAX : 1);
    assert.ok(b.x0 > SHEET.x0 && b.x1 < SHEET.x1 && b.y0 > SHEET.y0 && b.y1 < SHEET.y1, `${lb.text} leaves the sheet`);
    const c = CARTOUCHE;
    assert.ok(b.x1 < c.x0 || b.x0 > c.x1 || b.y1 < c.y0 || b.y0 > c.y1, `${lb.text} runs under the cartouche`);
    for (const o of boxes) assert.ok(b.x1 < o.x0 || b.x0 > o.x1 || b.y1 < o.y0 || b.y0 > o.y1, `${lb.text} overlaps ${o.text}`);
    boxes.push({ ...b, text: lb.text });
  }
  assert.ok(boxes.length >= 20, 'the chart should carry a full set of names');
  for (const [ch, strokes] of Object.entries(GLYPHS)) for (const s of strokes) assert.ok(s.length >= 4 && s.length % 2 === 0, `glyph ${ch} has a broken stroke`);
});

test(`${ID}: pen tips only move forward and a stop appears only after a tip has reached it`, () => {
  const prev = {};
  for (let f = 0; f < FRAMES; f++) {
    const st = stateAt(f);
    for (const ln of LAYOUT.lines) {
      const h = st.drawn[ln.id];
      assert.ok(h >= (prev[ln.id] ?? 0) - 1e-9, `${ln.id} retreats at frame ${f}`);
      prev[ln.id] = h;
    }
    for (const s of Object.values(LAYOUT.stations)) {
      if (st.stations[s.id].pop <= 0) continue;
      assert.ok(s.lines.some((q) => st.drawn[q.line] >= q.s - 1e-6), `${s.id} lit before any tip reached it (frame ${f})`);
    }
  }
  for (const pf of LAYOUT.profiles) {
    let last = -Infinity;
    for (let t = pf.t0; t <= pf.t1; t += 0.01) {
      const d = (phaseHead(pf, t) - pf.s0) * pf.dir;
      assert.ok(d >= last - 1e-9);
      last = d;
    }
  }
});

test(`${ID}: the fish-market interchange falls only when the second line actually arrives`, () => {
  const hub = LAYOUT.stations.yushi;
  const arrivals = hub.lines.map((q) => q.arrive).sort((a, b) => a - b);
  assert.equal(hub.ichgT, arrivals[1]);
  assert.ok(hub.drop);
  const before = evaluate(makeTestCtx(), {}, (hub.ichgT - 0.05) * FPS, 0).styleState.stations.yushi;
  const after = evaluate(makeTestCtx(), {}, (hub.ichgT + 0.05) * FPS, 0).styleState.stations.yushi;
  assert.ok(before.pop > 0 && before.ichg === 0, 'the hub should be a plain stop of the first line before the second arrives');
  assert.equal(after.ichg, 1);
  for (const q of [...hub.lines].sort((a, b) => a.arrive - b.arrive).slice(0, 2)) assert.ok(drawnLength(LAYOUT, q.line, hub.ichgT + 0.01) >= q.s - 1e-6);
});

test(`${ID}: the counter rests only on its listed values, each long enough to read`, () => {
  for (const row of COUNTER) {
    const values = row.lands.map(([, v]) => v);
    let restStart = null;
    let restValue;
    for (let f = 0; f <= FRAMES; f++) {
      const t = f / FPS;
      const r = counterRow(row, t);
      if (r.spinning) {
        if (restStart !== null && restValue !== null) assert.ok(t - restStart >= COUNTER_HOLD - 1 / FPS, `${row.id} rested ${(t - restStart).toFixed(2)} s on ${restValue}`);
        restStart = null;
        continue;
      }
      if (r.value !== null) assert.ok(values.includes(r.value), `${row.id} shows ${r.value} at rest`);
      if (restStart === null) {
        restStart = t;
        restValue = r.value;
      }
    }
    assert.ok(DURATION - restStart >= COUNTER_HOLD, 'last value must hold to the end');
    assert.ok(row.lands.every(([t], i) => i === 0 || t - row.lands[i - 1][0] >= COUNTER_HOLD));
  }
});

test(`${ID}: the camera tilts but never past its limit, drops low at the river, and the strip map is exact on its rows`, () => {
  for (let f = 0; f < FRAMES; f++) {
    const cam = cameraAt(f / FPS);
    assert.ok(cam.tilt > 0 && cam.tilt <= MAX_TILT, `tilt ${cam.tilt} at frame ${f}`);
  }
  const tr = riverCrossingTime();
  assert.ok(cameraAt(tr).tilt > 45, 'the camera should drop low while the route goes under the river');
  assert.ok(cameraAt(tr).tilt > cameraAt(tr - 0.9).tilt + 15);
  const rig = cameraRig(cameraAt(4.9), FRAME_W, FRAME_H);
  for (const y of [40, 360, 700]) {
    const m = stripAffine(rig, FRAME_W, y, y + 3);
    for (const sx of [0, 640, 1280]) {
      const [gx, gy] = toSheet(rig, sx, y);
      const px = m[0] * gx + m[2] * gy + m[4];
      const py = m[1] * gx + m[3] * gy + m[5];
      assert.ok(Math.abs(px - sx) < 0.05 && Math.abs(py - y) < 0.05, `strip map off by ${px - sx}, ${py - y}`);
      const back = toScreen(rig, gx, gy);
      assert.ok(Math.abs(back[0] - sx) < 1e-6 && Math.abs(back[1] - y) < 1e-6);
    }
  }
});

test(`${ID}: the title stays readable at the start, and the last frame holds the whole network, a sheet corner and the cartouche clear of the counter`, () => {
  const fully = (rig, pts) => pts.every(([x, y]) => {
    const p = toScreen(rig, x, y);
    return p && p[0] >= 0 && p[0] <= FRAME_W && p[1] >= 0 && p[1] <= FRAME_H;
  });
  const c = CARTOUCHE;
  const corners = [[c.x0, c.y0], [c.x1, c.y0], [c.x1, c.y1], [c.x0, c.y1]];
  let readable = null;
  let gone = null;
  for (let f = 0; f < FRAMES && gone === null; f++) {
    const st = stateAt(f);
    const inFrame = fully(cameraRig(st.cam, FRAME_W, FRAME_H), corners);
    if (readable === null && st.title.name >= 0.5 && inFrame) readable = st.t;
    if (readable !== null && !inFrame) gone = st.t;
  }
  assert.ok(gone - readable >= readSeconds('北冥远洋导航'), `title readable for ${(gone - readable).toFixed(2)} s`);

  const last = stateAt(FRAMES - 1);
  const rig = cameraRig(last.cam, FRAME_W, FRAME_H);
  const box = counterRect(FRAME_H);
  for (const ln of LAYOUT.lines) {
    assert.ok(last.drawn[ln.id] >= ln.m.len - 1e-6, `${ln.id} unfinished at the end`);
    for (let s = 0; s <= ln.m.len; s += 0.1) {
      const p = toScreen(rig, ...pointAt(ln.m, s).slice(0, 2));
      assert.ok(p[0] > 0 && p[0] < FRAME_W && p[1] > 0 && p[1] < FRAME_H, `${ln.id} leaves the last frame`);
      assert.ok(!(p[0] < box.x1 + 8 && p[1] < box.y1 + 8), `${ln.id} runs under the counter`);
    }
  }
  assert.ok(fully(rig, corners), 'the end cartouche must be in the last frame');
  const sheetCorners = [[SHEET.x0, SHEET.y0], [SHEET.x1, SHEET.y0], [SHEET.x1, SHEET.y1], [SHEET.x0, SHEET.y1]];
  assert.ok(sheetCorners.some((pt) => fully(rig, [pt])), 'no sheet corner shows at the end');
});

test(`${ID}: names thin out with distance; the hub and the route's own stops never vanish once printed`, () => {
  const close = stateAt(Math.round(4.9 * FPS));
  const wide = stateAt(FRAMES - 1);
  assert.ok(close.cam.zoom > 60 && wide.cam.zoom < 40);
  for (const lb of Object.values(LAYOUT.labels)) {
    if (lb.tier === 3) assert.ok(wide.labels[lb.id].alpha < 0.05, `${lb.text} should fade when pulled out`);
    else assert.ok(wide.labels[lb.id].alpha > 0.95, `${lb.text} should stay at the end`);
  }
  assert.ok(wide.labels.yushi.scale > close.labels.yushi.scale, 'hub names grow as the camera pulls out');
  for (let f = Math.ceil(LAYOUT.stations.yushi.lightT * FPS) + 12; f < FRAMES; f += 5) assert.ok(stateAt(f).labels.yushi.alpha > 0.95);
});

function makeMockCanvas(w, h, log) {
  const canvas = { width: w, height: h, ownerDocument: { createElement: () => makeMockCanvas(1, 1, log) } };
  canvas.getContext = () => mockContext(canvas, log);
  return canvas;
}

function mockContext(canvas, log) {
  const target = { canvas };
  return new Proxy(target, {
    get(obj, key) {
      if (key in obj) return obj[key];
      if (key === 'createLinearGradient' || key === 'createRadialGradient') return () => ({ addColorStop() {} });
      if (key === 'createPattern') return () => ({});
      if (key === 'createImageData') return (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
      if (key === 'fillText' || key === 'strokeText') return (text) => log.texts.push([obj.font, String(text)]);
      return () => {
        log.calls[key] = (log.calls[key] ?? 0) + 1;
      };
    },
    set(obj, key, value) {
      obj[key] = value;
      return true;
    },
  });
}

test(`${ID}: every typeset string uses only characters of the repository font subsets`, () => {
  const log = { calls: {}, texts: [] };
  const canvas = makeMockCanvas(320, 180, log);
  const handle = compMod.create(makeTestCtx(), {});
  for (const f of [0, 20, 75, 140, 200, 250, 299]) {
    handle.apply(f, 0);
    handle.object.renderCanvas(canvas.getContext('2d'), [320, 180]);
  }
  handle.dispose();
  assert.ok(log.texts.length > 20, 'expected typeset text in the cartouche and the counter');
  for (const [font, text] of log.texts) {
    const family = /"([^"]+)"/.exec(font ?? '')?.[1];
    assert.ok(family && FONT_SUBSETS[family], `text "${text}" set without a repository font (${font})`);
    assert.ok(fontCovers(family, text), `"${text}" has characters outside the ${family} subset`);
  }
  assert.ok((log.calls.drawImage ?? 0) > 100, 'the chart is laid onto the screen strip by strip');
  assert.equal(fontCovers('NotoSansSC', '鲲'), false);
});
