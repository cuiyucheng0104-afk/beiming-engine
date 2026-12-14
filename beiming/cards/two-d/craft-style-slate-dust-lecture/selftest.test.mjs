import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { bakeEraser, bakeStroke, halfWidthAt, makeFrameRenderer } = compMod;
const { BOARD, ERASER, GLYPHS, LESSON, STANDARD_STROKES, cameraAt, evaluate, lessonPlan } = evalMod;
const ID = evalMod.CARD_ID;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { slateTint: '#1b2a33', accentChalk: '#e8705a', chalkLoad: 1.25, grainBite: 0.85, eraseHaze: 0.2 },
  invalidParams: { grainBite: 3 },
  frames: [15, 140, 273],
});

const defaults = evaluate({}, {}, 0, 0).styleState.params;
const { strokes } = lessonPlan();
const luma = (p, i) => 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2];
const bbox = (list) => {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const st of list) for (const [x, y] of st.pts) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
  return b;
};
const viewOf = (cam, W = 1280, H = 720) => {
  const s = cam.s * (W / evalMod.FRAME_W);
  return [cam.cx - W / 2 / s, cam.cy - H / 2 / s, cam.cx + W / 2 / s, cam.cy + H / 2 / s];
};
const inside = (box, view) => box[0] >= view[0] && box[1] >= view[1] && box[2] <= view[2] && box[3] <= view[3];

const renderer = makeFrameRenderer(defaults);
const W = 640;
const H = 360;
const frameAt = (t, cam = cameraAt(t)) => ({ cam, rgba: renderer.render(t, cam, W, H, Math.round(t * 30)) });
const toScreen = (cam, wx, wy) => {
  const s = cam.s * (W / evalMod.FRAME_W);
  return [Math.round((wx - cam.cx) * s + W / 2), Math.round((wy - cam.cy) * s + H / 2)];
};
function regionStats(rgba, cam, box) {
  const [x0, y0] = toScreen(cam, box[0], box[1]);
  const [x1, y1] = toScreen(cam, box[2], box[3]);
  let sum = 0, max = 0, n = 0;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const v = luma(rgba, (y * W + x) * 4);
    sum += v; n++; if (v > max) max = v;
  }
  return { mean: sum / n, max };
}

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test(`${ID}: every character is a hand-authored skeleton in standard stroke count, and no font is ever used`, () => {
  for (const [ch, n] of Object.entries(STANDARD_STROKES)) assert.equal(GLYPHS[ch].length, n, `${ch} must have ${n} strokes`);
  const written = new Set();
  for (const b of LESSON) {
    if (b.text) for (const ch of b.text) written.add(ch);
    if (b.items) for (const [txt] of b.items) for (const ch of txt) written.add(ch);
  }
  for (const ch of written) {
    assert.ok(GLYPHS[ch], `"${ch}" has no skeleton`);
    if (/\p{Script=Han}/u.test(ch)) assert.ok(STANDARD_STROKES[ch], `"${ch}" needs a checked stroke count`);
  }
  for (const f of ['evaluate.mjs', 'comp.mjs']) {
    const src = fs.readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');
    assert.equal(/fillText|measureText|\.font\s*=|FontFace/.test(src), false, `${f} must not draw text with a font`);
  }
  const calls = [];
  const ctx2d = new Proxy({}, {
    get: (_, k) => (k === 'createImageData'
      ? (w, h) => { calls.push(k); return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; }
      : (...a) => { calls.push(k); return a; }),
  });
  const h = compMod.create(makeTestCtx(), {});
  h.apply(273, 0);
  h.object.renderCanvas(ctx2d, [160, 90]);
  assert.deepEqual(calls, ['createImageData', 'putImageData'], 'the frame is written as pixels only');
  h.dispose();
});

test(`${ID}: one hand — strokes never overlap in time, big characters are not written faster than a hand`, () => {
  for (let i = 1; i < strokes.length; i++) {
    assert.ok(strokes[i].t0 >= strokes[i - 1].t1 - 1e-9, `stroke ${i} starts before stroke ${i - 1} lifts`);
    assert.ok(strokes[i].t1 > strokes[i].t0);
  }
  for (const b of LESSON.filter((x) => x.kind === 'text' && x.t[0] >= 0)) {
    const own = strokes.filter((s) => s.block === b.id);
    const pace = (b.t[1] - b.t[0]) / own.length;
    const floor = b.size >= 120 ? 0.06 : 0.035;
    assert.ok(pace >= floor, `${b.id}: ${pace.toFixed(3)} s per stroke is faster than a hand (${floor})`);
  }
  const t0 = strokes.find((s) => s.block === 'title').t0;
  assert.ok(t0 < 0.5, 'the board is not left empty at the start');
});

test(`${ID}: accent chalk only marks the tracked tide, pale chalk only the pupil's hand`, () => {
  for (const st of strokes) {
    if (st.ink === 'accent') assert.equal(st.role, 'tide', `${st.block} uses accent chalk but is not the tracked component`);
    if (st.role === 'tide') assert.equal(st.ink, 'accent');
    if (st.ink === 'pale') assert.equal(st.hand, 'pupil');
    if (st.hand === 'teacher') assert.notEqual(st.ink, 'pale');
  }
  const forms = new Set(strokes.filter((s) => s.role === 'tide').map((s) => s.block));
  assert.ok(forms.size >= 3, 'the tide keeps its colour across several forms');
});

test(`${ID}: write, wipe once, rewrite in the same place from the same camera`, () => {
  const wiped = strokes.filter((s) => s.wipe);
  assert.deepEqual([...new Set(wiped.map((s) => s.block))], ['claim', 'doubt']);
  assert.deepEqual([...new Set(wiped.filter((s) => s.block === 'claim').map((s) => s.ch))], ['一', '次']);
  const fix = strokes.filter((s) => s.block === 'fix');
  const wb = bbox(wiped.filter((s) => s.block === 'claim'));
  const fb = bbox(fix);
  const ix = Math.max(0, Math.min(wb[2], fb[2]) - Math.max(wb[0], fb[0])) * Math.max(0, Math.min(wb[3], fb[3]) - Math.max(wb[1], fb[1]));
  const area = (b) => (b[2] - b[0]) * (b[3] - b[1]);
  assert.ok(ix / Math.min(area(wb), area(fb)) > 0.7, 'the correction is written where the claim was');
  assert.ok(Math.max(...wiped.map((s) => s.t1)) <= ERASER.t[0], 'the eraser waits for the question to be finished');
  assert.ok(Math.min(...fix.map((s) => s.t0)) >= ERASER.t[1], 'the rewrite waits for the eraser');
  const cams = [ERASER.t[0] - 0.3, ERASER.t[0], ERASER.t[1], Math.max(...fix.map((s) => s.t1))].map(cameraAt);
  for (const c of cams) assert.deepEqual([c.cx, c.cy, c.s], [cams[0].cx, cams[0].cy, cams[0].s], 'locked frame through the judgement');

  const map = bakeEraser();
  const lifted = (wx, wy) => {
    const px = wx - map.x0, py = wy - map.y0;
    if (px < 0 || py < 0 || px >= map.W || py >= map.H) return 0;
    return map.ew[py * map.W + px] * (map.eu[py * map.W + px] <= 1 ? 1 : 0);
  };
  for (const st of strokes) {
    const sp = bakeStroke(st, defaults);
    let touched = 0, inked = 0, weakest = 1;
    for (let k = 0; k < sp.alpha.length; k++) {
      if (sp.alpha[k] < 26) continue;
      inked++;
      const e = lifted(sp.x0 + (k % sp.W), sp.y0 + Math.floor(k / sp.W));
      if (e > 0) touched++;
      weakest = Math.min(weakest, e);
    }
    if (st.wipe) assert.ok(weakest > 0.97, `${st.block}/${st.ch} not fully lifted (${weakest})`);
    else if (st.t0 < ERASER.t[0]) assert.equal(touched, 0, `eraser touches ${st.block}/${st.ch ?? st.index} (${touched}/${inked})`);
  }
});

test(`${ID}: the hand's habits — rising horizontals, pressed starts, pointed 撇, spread 捺 feet`, () => {
  const heng = strokes.filter((s) => s.kind === 'h' && s.ch && /\p{Script=Han}/u.test(s.ch));
  assert.ok(heng.length > 10);
  const at = (st, f) => st.pts[Math.round(f * (st.pts.length - 1))];
  const rises = heng.map((st) => {
    const a = at(st, 0.1), b = at(st, 0.9); // skip the pressed entry tick; hand wobble makes single strokes noisy
    return { st, deg: (Math.atan2(a[1] - b[1], b[0] - a[0]) * 180) / Math.PI };
  });
  for (const { st, deg } of rises) {
    assert.ok(deg > 0 && deg < 8, `横 in ${st.ch} must rise to the right, not fall or climb steeply (${deg.toFixed(2)}°)`);
  }
  const mean = rises.reduce((a, r) => a + r.deg, 0) / rises.length;
  assert.ok(mean > 1.5 && mean < 3.5, `horizontals rise about 2–3° on average (${mean.toFixed(2)}°)`);
  for (const st of strokes.filter((s) => s.kind === 'p' && s.size >= 120)) {
    assert.ok(halfWidthAt(st, st.len) < 0.4 * halfWidthAt(st, 0), `撇 in ${st.ch} must end in a point`);
  }
  for (const st of strokes.filter((s) => s.kind === 'n')) {
    const foot = Math.max(...[0.7, 0.75, 0.8, 0.85].map((u) => halfWidthAt(st, u * st.len)));
    assert.ok(foot > 1.25 * halfWidthAt(st, 0.1 * st.len), `捺 in ${st.ch} must spread into a foot`);
  }
  const small = strokes.find((s) => s.block === 'hours');
  const big = strokes.find((s) => s.block === 'title');
  assert.ok(small.hw / small.size > 1.4 * (big.hw / big.size), 'small writing gets relatively heavier chalk');
  assert.ok(small.hw * 2 * 0.5 >= 3, 'no stroke thinner than 3 px in the widest shot');
});

test(`${ID}: the slate grain bites the chalk — more bite, more broken strokes`, () => {
  const title = strokes.filter((s) => s.block === 'title').slice(0, 8);
  const spread = (bite) => {
    let n = 0, broken = 0;
    for (const st of title) {
      const sp = bakeStroke(st, { ...defaults, grainBite: bite });
      for (const a of sp.alpha) if (a > 0) { n++; if (a > 25 && a < 200) broken++; }
    }
    return broken / n;
  };
  const soft = spread(0);
  const hard = spread(1);
  assert.ok(hard > soft * 1.2, `grain bite must break the chalk (${soft.toFixed(3)} → ${hard.toFixed(3)})`);
  assert.ok(spread(defaults.grainBite) > 0.12, 'default chalk shows partial grains, not a flat fill');
});

test(`${ID}: flat-on camera — close shots stay on slate and frame, the poster frame shows the whole wall unit`, () => {
  const outer = [-BOARD.frame, -BOARD.frame, BOARD.slate[2] + BOARD.frame, BOARD.ledge[2]];
  for (let t = 0; t <= 1.75; t += 0.25) {
    const v = viewOf(cameraAt(t));
    assert.ok(v[0] >= outer[0] && v[1] >= outer[1] && v[2] <= outer[2], `close shot at ${t}s shows the wall`);
  }
  for (const k of evalMod.CAMERA_KEYS) assert.deepEqual(Object.keys(k).sort(), ['cx', 'cy', 's', 't'], 'no tilt or rotation keys');
  const poster = viewOf(cameraAt(9.1));
  assert.ok(inside(outer, poster), 'the summary frame holds board, frame and tray');
  assert.ok(poster[0] < outer[0] - 60 && poster[3] > outer[3] + 60, 'and enough wall to read as a classroom');
  for (const id of ['claim', 'fix', 'doubt', 'pullName', 'moonName', 'title']) {
    const own = strokes.filter((s) => s.block === id);
    const box = bbox(own);
    for (let t = Math.max(...own.map((s) => s.t1)); t <= 10; t += 0.2) {
      if (own.some((s) => s.wipe) && t > ERASER.t[0]) break;
      assert.ok(inside(box, viewOf(cameraAt(t))), `${id} is cut by the frame edge at ${t.toFixed(1)}s`);
    }
  }
  let dark = 0, worst = 0;
  for (let f = 0; f < 300; f++) {
    const t = f / 30, v = viewOf(cameraAt(t));
    const seen = strokes.some((s) => s.t0 <= t && (() => { const b = bbox([s]); return b[2] > v[0] && b[0] < v[2] && b[3] > v[1] && b[1] < v[3]; })());
    dark = seen ? 0 : dark + 1;
    worst = Math.max(worst, dark);
  }
  assert.ok(worst / 30 < 0.5, `board looks empty for ${(worst / 30).toFixed(2)}s`);
});

test(`${ID}: rendered frames — dark green slate, chalk only white / accent / pale, the wipe leaves only a thin haze`, () => {
  const { cam, rgba } = frameAt(9.1);
  const slate = regionStats(rgba, cam, [1000, 170, 1450, 330]);
  assert.ok(slate.mean < 60 && slate.max < 90, `empty slate must stay dark (${slate.mean.toFixed(1)})`);
  const [sx, sy] = toScreen(cam, 1200, 250);
  const i = (sy * W + sx) * 4;
  assert.ok(rgba[i + 1] > rgba[i] && rgba[i + 1] >= rgba[i + 2], 'slate is green');
  let bright = 0;
  for (let p = 0; p < rgba.length; p += 4) {
    if (luma(rgba, p) < 150) continue;
    const [r, g, b] = [rgba[p], rgba[p + 1], rgba[p + 2]];
    if (Math.max(r, g, b) - Math.min(r, g, b) < 40) continue; // white chalk / wall
    bright++;
    assert.ok(r >= g && g >= b - 4, `bright pixel ${r},${g},${b} is neither white, accent nor pale chalk`);
  }
  assert.ok(bright > 50, 'the accent tide is visible in the summary frame');
  const title = regionStats(rgba, cam, [140, 100, 570, 290]);
  assert.ok(title.max > 200, 'title chalk reads bright');

  const box = [584, 826, 980, 936];
  const before = frameAt(3.0, cameraAt(ERASER.t[1]));
  const written = frameAt(ERASER.t[0] - 0.05, cameraAt(ERASER.t[1]));
  const after = frameAt(ERASER.t[1] + 0.03);
  const b0 = regionStats(before.rgba, before.cam, box);
  const b1 = regionStats(written.rgba, written.cam, box);
  const b2 = regionStats(after.rgba, after.cam, box);
  assert.ok(b1.max > 180 && b1.mean > b0.mean + 8, 'the claim and the question are on the board before the wipe');
  assert.ok(b2.max < b0.max + 30, `nothing legible survives the wipe (max ${b2.max.toFixed(0)} vs ${b0.max.toFixed(0)})`);
  const haze = b2.mean - b0.mean;
  assert.ok(haze > 0.2 && haze < 8, `the felt leaves a very thin, even haze (${haze.toFixed(2)} levels)`);
});

test(`${ID}: process() turns any frame into chalk on the slate, revealed as the lesson goes on`, () => {
  const w = 96;
  const h = 54;
  const src = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = (y * w + x) * 4;
    const ring = Math.abs(Math.hypot(x - 48, y - 27) - 16) < 2.5;
    src.set(ring ? [250, 250, 250, 255] : [90, 70, 60, 255], p);
  }
  const handle = compMod.create(makeTestCtx(), {});
  const chalkCount = (f) => {
    handle.apply(f, 0);
    const out = handle.object.process(src, [w, h]);
    let n = 0, green = 0;
    for (let p = 0; p < out.length; p += 4) {
      if (luma(out, p) > 120) n++;
      else if (out[p + 1] > out[p] && luma(out, p) < 60) green++;
    }
    return { n, green };
  };
  const early = chalkCount(15);
  const late = chalkCount(273);
  assert.ok(late.n > early.n + 40, `chalk is revealed over time (${early.n} → ${late.n})`);
  assert.ok(late.green > w * h * 0.6, 'everything that is not chalk becomes dark green slate');
  handle.dispose();
});
