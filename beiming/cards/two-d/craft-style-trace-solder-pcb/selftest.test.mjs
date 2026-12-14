import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { GLYPHS, compileLabel, missingGlyphs } = compMod;
const { DURATION, FPS, FRAME_H, FRAME_W, LAYOUT, cameraAt, isHanzi, padArrival } = evalMod;
const ID = 'two-d.craft-style-trace-solder-pcb';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { glowGain: 1.45, traceScale: 1.4, currentColor: '#9FD7FF', depthOfField: 0.1 },
  invalidParams: { glowGain: 9 },
  frames: [18, 132, 273],
});

function isOctilinear(pts) {
  for (let i = 1; i < pts.length; i++) {
    const dx = Math.abs(pts[i][0] - pts[i - 1][0]);
    const dy = Math.abs(pts[i][1] - pts[i - 1][1]);
    if (!(dx < 1e-6 || dy < 1e-6 || Math.abs(dx - dy) < 1e-6)) return false;
  }
  return true;
}

test(`${ID}: copper, kun silk and every glyph run only at 0/45/90 degrees`, () => {
  for (const [ch, strokes] of Object.entries(GLYPHS)) {
    for (const flat of strokes) {
      const pts = [];
      for (let i = 0; i < flat.length; i += 2) pts.push([flat[i], flat[i + 1]]);
      assert.ok(isOctilinear(pts), `glyph ${ch} has an off-grid run`);
    }
  }
  for (const tr of LAYOUT.traces) assert.ok(isOctilinear(tr.pts), `trace ${tr.id} is not octilinear`);
  for (const s of [...LAYOUT.kun, ...LAYOUT.mark]) assert.ok(isOctilinear(s), 'kun outline is not octilinear');
  for (const item of LAYOUT.silk) for (const s of item.strokes ?? []) assert.ok(isOctilinear(s), `silk ${item.id} is not octilinear`);
  for (const lane of LAYOUT.lanes) assert.ok(isOctilinear(lane.pts));
});

test(`${ID}: every silk label is drawable by the routed font`, () => {
  for (const l of LAYOUT.labels) {
    assert.deepEqual(missingGlyphs(l.text), [], `label ${l.id} needs glyphs`);
    assert.ok(compileLabel(l).strokes.length > 0);
  }
});

function screenBox(box, cam) {
  const cs = Math.cos(cam.rot) * cam.z;
  const sn = Math.sin(cam.rot) * cam.z;
  const ex = FRAME_W / 2 - (cs * cam.x - sn * cam.y);
  const ey = FRAME_H / 2 - (sn * cam.x + cs * cam.y);
  const xs = [];
  const ys = [];
  for (const [x, y] of [[box.x0, box.y0], [box.x1, box.y0], [box.x0, box.y1], [box.x1, box.y1]]) {
    xs.push(cs * x - sn * y + ex);
    ys.push(sn * x + cs * y + ey);
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

test(`${ID}: each readable label stays fully in frame for its reading time once plotted`, () => {
  const total = Math.round(DURATION * FPS);
  const ctx = makeTestCtx();
  const margin = 6;
  for (const l of LAYOUT.labels) {
    const chars = [...l.text].filter((c) => c !== ' ');
    const need = Math.ceil((1.5 + chars.filter((c) => !isHanzi(c)).length / 15 + chars.filter(isHanzi).length / 4.5) * FPS);
    let start = -1;
    let run = 0;
    let reported = false;
    for (let f = 0; f < total; f++) {
      const s = evalMod.evaluate(ctx, {}, f, 0).styleState;
      const cam = cameraAt(s.t);
      if (s.labels[l.id] < 1) continue;
      if (l.cap * cam.z < 9) {
        // under ~9 px tall a label is micro texture, not something to read
        if (start >= 0) break;
        continue;
      }
      reported = true;
      const [x0, y0, x1, y1] = screenBox(l.box, cam);
      const inside = x0 >= margin && y0 >= margin && x1 <= FRAME_W - margin && y1 <= FRAME_H - margin;
      if (start < 0) {
        if (inside) {
          start = f;
          run = 1;
        }
      } else if (inside) run++;
      else break;
    }
    if (!reported) continue;
    assert.ok(start >= 0, `label ${l.id} is never fully in frame after plotting`);
    assert.ok(run >= need, `label ${l.id} readable for ${run} frames, needs ${need}`);
  }
});

test(`${ID}: song reaches the middle pad first, current head runs one way and lights the lamp after it arrives`, () => {
  const t = [0, 1, 2, 3, 4, 5, 6].map(padArrival);
  assert.ok(t[3] < t[2] && t[2] < t[1] && t[1] < t[0], 'middle of the stream arrives first');
  assert.ok(Math.abs(t[0] - t[6]) < 1e-9 && Math.abs(t[1] - t[5]) < 1e-9);
  const ctx = makeTestCtx();
  let lastHead = -1;
  let arrivalFrame = -1;
  for (let f = 0; f < DURATION * FPS; f++) {
    const s = evalMod.evaluate(ctx, {}, f, 0).styleState;
    assert.ok(s.head >= lastHead - 1e-9, 'head never moves backwards');
    lastHead = s.head;
    if (arrivalFrame < 0 && s.arrived) arrivalFrame = f;
    if (!s.arrived) {
      assert.equal(s.lampFlash, 0, 'lamp stays dark before the head arrives');
      assert.equal(s.labels.title, 0, 'title block waits for the arrival');
    }
  }
  assert.ok(arrivalFrame > 0 && arrivalFrame < 7 * FPS);
  assert.ok(Math.abs(lastHead - LAYOUT.main.m.len) < 1e-6);
  const after = evalMod.evaluate(ctx, {}, arrivalFrame + 3, 0).styleState;
  assert.ok(after.lampFlash > 0.3 && after.lampGlow > 0);
});

test(`${ID}: camera keeps the board edge out of frame until the whole board is the subject`, () => {
  const { x0, y0, x1, y1 } = LAYOUT.board;
  for (let f = 0; f < 6.9 * FPS; f++) {
    const cam = cameraAt(f / FPS);
    const hw = FRAME_W / 2 / cam.z;
    const hh = FRAME_H / 2 / cam.z;
    assert.ok(cam.x - hw >= x0 && cam.x + hw <= x1 && cam.y - hh >= y0 && cam.y + hh <= y1, `edge visible at frame ${f}`);
  }
  const end = cameraAt(9.5);
  assert.ok(end.x - FRAME_W / 2 / end.z < x0 && end.x + FRAME_W / 2 / end.z > x1, 'final shot shows the whole board');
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
      return () => {
        log.calls[key] = (log.calls[key] ?? 0) + 1;
      };
    },
    set(obj, key, value) {
      if (key === 'font') log.fontSets++;
      obj[key] = value;
      return true;
    },
  });
}

test(`${ID}: renderCanvas draws every act with stroked lettering only (no font, no fillText)`, () => {
  const log = { calls: {}, fontSets: 0 };
  const canvas = makeMockCanvas(320, 180, log);
  const ctx2d = canvas.getContext('2d');
  const ctx = makeTestCtx();
  const handle = compMod.create(ctx, {});
  for (const f of [0, 45, 120, 190, 240, 299]) {
    handle.apply(f, 0);
    handle.object.renderCanvas(ctx2d, [320, 180]);
  }
  handle.dispose();
  assert.equal(log.calls.fillText ?? 0, 0);
  assert.equal(log.calls.strokeText ?? 0, 0);
  assert.equal(log.fontSets, 0);
  assert.ok((log.calls.stroke ?? 0) > 500, 'silk, traces and light are stroked');
  assert.ok((log.calls.drawImage ?? 0) > 20, 'layers are composited');
});

test(`${ID}: pixel filter reads luminance as laminate / pour / rim / gold`, () => {
  const ctx = makeTestCtx();
  const handle = compMod.create(ctx, { glowGain: 0.3 });
  handle.apply(0, 0);
  const flat = (v) => {
    const buf = new Uint8ClampedArray(8 * 8 * 4);
    for (let i = 0; i < buf.length; i += 4) buf.set([v, v, v, 255], i);
    return handle.object.process(buf, [8, 8]);
  };
  const dark = flat(30);
  const mid = flat(120);
  const bright = flat(250);
  const at = (b) => [b[4 * 27], b[4 * 27 + 1], b[4 * 27 + 2]];
  const [dr, dg, db] = at(dark);
  const [mr, mg, mb] = at(mid);
  const [br, , bb] = at(bright);
  assert.ok(dg > dr && dg > db && dg < 40, 'dark reads as bare laminate');
  assert.ok(mg > mr && mg > mb && mg > dg, 'mid grey reads as green pour');
  assert.ok(br > bb + 60, 'highlights read as gold');
});
