import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { inkSprite, makeBoardRenderer, sheenAt, shutterCameras, wipeField, wipedAmount } = compMod;
const { CAMERA_KEYS, GLYPHS, LESSON, PENS, STANDARD_STROKES, SURFACE, WIPE, cameraAt, evaluate, handProgress, lessonPlan } = evalMod;
const ID = evalMod.CARD_ID;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { accentInk: '#2e8b57', inkLoad: 1.2, dryness: 0.9, sheen: 0.25, ghostLevel: 0.15 },
  invalidParams: { dryness: 4 },
  frames: [12, 110, 200],
});

const defaults = evaluate({}, {}, 0, 0).styleState.params;
const { strokes } = lessonPlan();
const W = 640;
const H = 360;
const viewOf = (cam, w = 1280, h = 720) => {
  const s = cam.s * (w / evalMod.FRAME_W);
  return [cam.cx - w / 2 / s, cam.cy - h / 2 / s, cam.cx + w / 2 / s, cam.cy + h / 2 / s];
};
const bbox = (list) => {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const st of list) {
    for (const [x, y] of st.pts) {
      b[0] = Math.min(b[0], x - st.hw); b[1] = Math.min(b[1], y - st.hw);
      b[2] = Math.max(b[2], x + st.hw); b[3] = Math.max(b[3], y + st.hw);
    }
  }
  return b;
};
const luma = (p, i) => 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2];

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test(`${ID}: every written character is a hand-authored skeleton in standard stroke count; no font is used`, () => {
  for (const [ch, n] of Object.entries(STANDARD_STROKES)) assert.equal(GLYPHS[ch].length, n, `${ch} must have ${n} strokes`);
  for (const b of LESSON.filter((x) => x.kind === 'text')) {
    for (const ch of b.text) {
      assert.ok(GLYPHS[ch], `"${ch}" has no skeleton`);
      if (/\p{Script=Han}/u.test(ch)) assert.ok(STANDARD_STROKES[ch], `"${ch}" needs a checked stroke count`);
    }
  }
  for (const f of ['evaluate.mjs', 'comp.mjs']) {
    const src = fs.readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');
    assert.equal(/fillText|strokeText|measureText|\.font\s*=|FontFace/.test(src), false, `${f} must not draw text with a font`);
  }
});

test(`${ID}: hand speed — slow landing, fast middle, slow lift; one pen writes at a time and finishes on its deadline`, () => {
  const v = (u) => (handProgress(u + 1e-3) - handProgress(u)) / 1e-3;
  assert.equal(handProgress(0), 0);
  assert.ok(Math.abs(handProgress(1) - 1) < 1e-12);
  assert.ok(v(0.5) > 5 * v(0.01) && v(0.5) > 5 * v(0.985), 'the nib lands and lifts slowly');
  for (let i = 1; i < strokes.length; i++) {
    assert.ok(strokes[i].t0 >= strokes[i - 1].t1 - 1e-9, `stroke ${i} starts before stroke ${i - 1} lifts`);
  }
  for (const b of LESSON) {
    const own = strokes.filter((s) => s.block === b.id);
    assert.ok(own.length > 0, `${b.id} has strokes`);
    assert.ok(Math.abs(own.at(-1).t1 - b.t[1]) < 1e-9, `${b.id} finishes on its deadline`);
    if (b.kind === 'text') {
      const pace = (b.t[1] - b.t[0]) / own.length;
      const floor = b.size >= 200 ? 0.07 : 0.035;
      assert.ok(pace >= floor, `${b.id}: ${pace.toFixed(3)} s per stroke loses the stroke order (${floor})`);
    }
  }
  assert.ok(strokes[0].t0 < 0.3, 'the board is not left empty at the start');
});

test(`${ID}: three inks with fixed meanings — one accent per region, blue only for signals`, () => {
  const inks = new Set(strokes.map((s) => s.pen));
  assert.deepEqual([...inks].sort(), ['accent', 'dark', 'signal']);
  const regions = new Map();
  for (const st of strokes) {
    if (st.pen === 'accent') assert.equal(st.role, 'hero', `${st.block} uses the accent but is not the hero`);
    if (st.role === 'hero') assert.equal(st.pen, 'accent');
    if (st.pen === 'signal') assert.equal(st.role, 'signal', `${st.block} uses blue but is not a signal`);
    if (st.pen === 'accent') {
      if (!regions.has(st.region)) regions.set(st.region, new Set());
      regions.get(st.region).add(st.block);
    }
  }
  assert.deepEqual([...regions.keys()].sort(), ['diagram', 'sum', 'title'], 'each region has its accent');
  assert.deepEqual([...regions.get('sum')].sort(), ['answer', 'ring'], 'in the sum, only the answer and its ring are accent');
  assert.equal(regions.get('diagram').size, 1);
});

test(`${ID}: floating markers — nib on the line while writing, lift grows with the hop, long gaps park in the tray`, () => {
  const plan = lessonPlan();
  for (const pen of PENS) {
    const own = plan.byPen[pen.id];
    for (const st of own.filter((_, i) => i % 3 === 0)) {
      const tm = (st.t0 + st.t1) / 2;
      const pose = evalMod.penPose(pen, tm, plan);
      const want = evalMod.pointAtArc(st, st.len * handProgress(0.5));
      assert.ok(Math.hypot(pose.x - want[0], pose.y - want[1]) < 1e-6 && pose.lift === 0, `${pen.id} nib is on its stroke`);
    }
    let shortLift = null, longLift = null, parked = 0;
    for (let i = 1; i < own.length; i++) {
      const gap = own[i].t0 - own[i - 1].t1;
      const mid = evalMod.penPose(pen, own[i - 1].t1 + gap / 2, plan);
      const dist = Math.hypot(own[i].pts[0][0] - own[i - 1].pts.at(-1)[0], own[i].pts[0][1] - own[i - 1].pts.at(-1)[1]);
      if (gap > 1.2) {
        assert.ok(mid.inTray, `${pen.id} parks during a ${gap.toFixed(2)} s pause`);
        parked++;
      } else if (gap > 1e-3 && gap < 0.3) {
        assert.ok(mid.lift > 0 && mid.lift <= 0.5 + 1e-9, `${pen.id} hops with a small lift`);
        if (dist < 30) shortLift = Math.max(shortLift ?? 0, mid.lift);
        if (dist > 150) longLift = Math.max(longLift ?? 0, mid.lift);
      }
    }
    if (shortLift !== null && longLift !== null) assert.ok(longLift > shortLift, `${pen.id}: longer hops lift higher`);
    assert.ok(parked >= 1 || own.at(-1).t1 - own[0].t0 < 4, `${pen.id} goes back to the tray between phrases`);
    const end = evalMod.penPose(pen, 9.9, plan);
    assert.ok(end.inTray && end.y === pen.tray[1], `${pen.id} ends in the tray`);
  }
});

test(`${ID}: the felt eraser lifts exactly the wrong half, leaves a ghost, and the fix is written in its place`, () => {
  const field = wipeField();
  const lifted = (sp, k) => wipedAmount(field, sp.x0 + (k % sp.W), sp.y0 + Math.floor(k / sp.W), 1);
  for (const st of strokes) {
    if (st.t0 > WIPE.t[0]) continue;
    const sp = inkSprite(st, defaults);
    let weakest = 1, touched = 0;
    for (let k = 0; k < sp.alpha.length; k++) {
      if (sp.alpha[k] < 20) continue;
      const e = lifted(sp, k);
      weakest = Math.min(weakest, e);
      if (e > 0) touched++;
    }
    if (st.wipe) assert.ok(weakest > 0.97, `${st.block}/${st.ch} is not fully lifted (${weakest.toFixed(3)})`);
    else assert.equal(touched, 0, `the eraser touches ${st.block}/${st.ch ?? st.index}`);
  }
  assert.ok(WIPE.ghost > 0.05 && WIPE.ghost <= 0.12, 'a ghost of the wiped ink always remains');
  const wiped = strokes.filter((s) => s.wipe);
  assert.ok(Math.max(...wiped.map((s) => s.t1)) <= WIPE.t[0], 'the eraser waits for the sum to be finished');
  const fix = strokes.filter((s) => ['half', 'equals', 'answer'].includes(s.block));
  assert.ok(Math.min(...fix.map((s) => s.t0)) >= WIPE.t[1], 'the rewrite waits for the eraser');
  const wb = bbox(wiped), fb = bbox(fix);
  const ix = Math.max(0, Math.min(wb[2], fb[2]) - Math.max(wb[0], fb[0])) * Math.max(0, Math.min(wb[3], fb[3]) - Math.max(wb[1], fb[1]));
  assert.ok(ix / ((wb[2] - wb[0]) * (wb[3] - wb[1])) > 0.8, 'the fix covers the place of the wrong half');
  // constant speed along the path
  const p = lessonPlan().wipePath;
  const at = (t) => evalMod.eraserPose(t, lessonPlan());
  const d1 = Math.hypot(at(7.7).x - at(7.66).x, at(7.7).y - at(7.66).y);
  const d2 = Math.hypot(at(7.9).x - at(7.86).x, at(7.9).y - at(7.86).y);
  assert.ok(Math.abs(d1 - d2) / Math.max(d1, d2) < 0.25 && p.len > 300, 'the eraser moves at an even speed');
});

test(`${ID}: one board, one camera — zoom eased in 1/s, finished labels fully in or fully out of every held shot`, () => {
  for (const k of CAMERA_KEYS) assert.deepEqual(Object.keys(k).sort(), ['cx', 'cy', 's', 't'], 'no cuts or extra keys');
  const a = CAMERA_KEYS[9], b = CAMERA_KEYS[10];
  const mid = cameraAt((a.t + b.t) / 2);
  assert.ok(Math.abs(1 / mid.s - (1 / a.s + 1 / b.s) / 2) < 1e-6, 'the pull-back interpolates 1/s');
  const labels = LESSON.filter((x) => x.kind === 'text' && !x.wipe).map((x) => x.id);
  const holds = [1.0, 4.6, 6.25, 7.3, 8.3, 9.6];
  for (const t of holds) {
    const v = viewOf(cameraAt(t));
    for (const id of labels) {
      const own = strokes.filter((s) => s.block === id && s.t0 <= t);
      if (!own.length) continue;
      const box = bbox(own);
      const inside = box[0] >= v[0] && box[1] >= v[1] && box[2] <= v[2] && box[3] <= v[3];
      const outside = box[2] <= v[0] || box[0] >= v[2] || box[3] <= v[1] || box[1] >= v[3];
      assert.ok(inside || outside, `${id} is cut by the frame edge at ${t}s`);
    }
  }
  const wide = viewOf(cameraAt(9.6));
  const unit = [SURFACE.board[0] - SURFACE.rim, SURFACE.board[1] - SURFACE.rim, SURFACE.board[2] + SURFACE.rim, SURFACE.tray[2]];
  assert.ok(wide[0] < unit[0] && wide[1] < unit[1] && wide[2] > unit[2] && wide[3] > unit[3], 'the ending shows the whole board on the wall');
  for (let t = 0; t < 10; t += 0.25) {
    const v = viewOf(cameraAt(t));
    assert.ok(v[0] >= SURFACE.raster[0] && v[1] >= SURFACE.raster[1] && v[2] <= SURFACE.raster[2] && v[3] <= SURFACE.raster[3], `view at ${t}s leaves the painted wall`);
  }
});

test(`${ID}: gloss sheen drifts at about 0.35x the board's screen motion; fast moves take sub-frames ≤ 3 px apart`, () => {
  const s = 1;
  const camA = { cx: 1600, cy: 900, s }, camB = { cx: 1700, cy: 900, s };
  const peak = (cam) => {
    let best = -1, bx = 0;
    for (let x = 0; x < 2600; x += 1) {
      const v = sheenAt(x, 900, cam, 1);
      if (v > best) { best = v; bx = x; }
    }
    return (bx - cam.cx) * s; // screen x relative to centre
  };
  const boardShift = -100 * s;
  const ratio = (peak(camB) - peak(camA)) / boardShift;
  assert.ok(Math.abs(ratio - 0.35) < 0.03, `sheen moves ${ratio.toFixed(3)}x the board`);
  const whip = shutterCameras(6.53, 24, 1280, 720);
  assert.ok(whip.length >= 20, `the whip is averaged over many sub-frames (${whip.length})`);
  for (let i = 1; i < whip.length; i++) {
    const step = Math.abs(whip[i].cx - whip[i - 1].cx) * whip[i].s;
    assert.ok(step <= 3.2, `sub-frames ${step.toFixed(2)} px apart strobe`);
  }
  assert.equal(shutterCameras(7.3, 24, 1280, 720).length, 1, 'a held shot is one sample');
});

test(`${ID}: rendered frames — warm white gloss, marker ink multiplies where strokes cross, ghosts stay faint`, () => {
  const r = makeBoardRenderer(defaults);
  const cam = cameraAt(9.6);
  const out = r.render(9.6, W, H, { cams: [cam] });
  const s = cam.s * (W / evalMod.FRAME_W);
  const px = (wx, wy) => {
    const x = Math.round((wx - cam.cx) * s + W / 2), y = Math.round((wy - cam.cy) * s + H / 2);
    const i = (y * W + x) * 4;
    return [out[i], out[i + 1], out[i + 2]];
  };
  const empty = px(560, 1500);
  assert.ok(luma(empty, 0) > 215 && empty[0] >= empty[2], `empty board is warm white (${empty})`);
  const wall = px(-200, 900);
  assert.ok(luma(wall, 0) < luma(empty, 0) - 20, 'the wall is darker than the board');

  // multiply: where two strokes of the title cross, the ink is darker than one stroke can ever be
  const corner = strokes.filter((st) => st.block === 'title' && st.glyph === 0 && (st.index === 3 || st.index === 4));
  const box = bbox([{ ...corner[1], pts: [corner[1].pts[0]] }]);
  const bw = Math.ceil(box[2] - box[0]), bh = Math.ceil(box[3] - box[1]);
  const buf = new Float32Array(bw * bh * 3).fill(248);
  r.layInk(9.9, buf, Math.floor(box[0]), Math.floor(box[1]), bw, bh);
  let darkest = 255;
  for (let k = 0; k < bw * bh; k++) darkest = Math.min(darkest, buf[k * 3]);
  let maxA = 0;
  for (const st of corner) for (const a of inkSprite(st, defaults).alpha) maxA = Math.max(maxA, a);
  const single = 248 * (1 - (maxA / 255) * (1 - evalMod.DARK_INK[0] / 255));
  assert.ok(darkest < 0.8 * single, `crossing ${darkest.toFixed(1)} must be darker than one stroke ${single.toFixed(1)}`);

  // ghosts of old lessons: present but faint
  const plain = { ...defaults, ghostLevel: 0 };
  const g0 = makeBoardRenderer(plain).render(1.0, W, H, { cams: [cameraAt(1.0)] });
  const g1 = makeBoardRenderer(defaults).render(1.0, W, H, { cams: [cameraAt(1.0)] });
  let maxDrop = 0, changed = 0;
  for (let i = 0; i < g0.length; i += 4) {
    const d = luma(g0, i) - luma(g1, i);
    if (d > 3) changed++;
    maxDrop = Math.max(maxDrop, d);
  }
  assert.ok(changed > 200, 'old-lesson ghosts are on the board');
  assert.ok(maxDrop < 0.2 * 250, `ghosts stay faint (darkest drop ${maxDrop.toFixed(1)})`);
});

test(`${ID}: props are vector paths on top of pixel-written board; the magnet ends on the hero`, () => {
  const calls = [];
  const grad = { addColorStop() {} };
  const ctx2d = new Proxy({}, {
    get: (_, k) => {
      if (k === 'createImageData') return (w, h) => { calls.push(k); return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; };
      if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => grad;
      return (...a) => { calls.push(k); return a; };
    },
    set: () => true,
  });
  const h = compMod.create(makeTestCtx(), {});
  h.apply(Math.round(9.3 * 24), 0);
  h.object.renderCanvas(ctx2d, [160, 90]);
  assert.equal(calls[0], 'createImageData');
  assert.equal(calls[1], 'putImageData');
  assert.ok(calls.filter((c) => c === 'fill').length >= 10, 'markers, eraser and magnet are drawn as shapes');
  h.dispose();
  const end = evaluate({}, {}, 239, 0).styleState.magnet;
  const kun = bbox(strokes.filter((s) => s.block === 'kun'));
  assert.ok(end.x > kun[0] && end.x < kun[2] && end.y > kun[1] && end.y < kun[3] && end.lift === 0, 'the magnet rests on the kun');
});

test(`${ID}: process() turns any frame into marker ink on the board, written on as the lesson goes`, () => {
  const w = 96, h = 54;
  const src = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const ring = Math.abs(Math.hypot(x - 48, y - 27) - 16) < 2.5;
      src.set(ring ? [30, 30, 30, 255] : [235, 230, 220, 255], p);
    }
  }
  const handle = compMod.create(makeTestCtx(), {});
  const inked = (f) => {
    handle.apply(f, 0);
    const out = handle.object.process(src, [w, h]);
    let n = 0, light = 0;
    for (let p = 0; p < out.length; p += 4) {
      if (luma(out, p) < 120) n++;
      else if (luma(out, p) > 220) light++;
    }
    return { n, light };
  };
  const early = inked(12);
  const late = inked(230);
  assert.ok(late.n > early.n + 40, `ink is written on over time (${early.n} → ${late.n})`);
  assert.ok(late.light > w * h * 0.6, 'everything that is not ink stays glossy white board');
  handle.dispose();
});
