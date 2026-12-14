import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { BLADE, GOLD_PATH, PLATE_SCALE, SCENE_GROUPS: G, TITLE_BLADES, TITLE_GLYPHS, makeRenderer, plateFor } = compMod;
const { BEATS, CARD_ID: ID, NATIVE_FPS, PLATE_H, PLATE_W, cameraAt, evaluate } = evalMod;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { canvasColor: '#3a3a52', strokeScale: 1.3, relief: 1.6, lightAzimuthDeg: 40, greyResidue: 0.2 },
  invalidParams: { relief: 9 },
  frames: [12, 120, 200],
});

const W = 640;
const H = 360;
const stateAt = (sec, params = {}) => evaluate({}, params, Math.round(sec * NATIVE_FPS), 0).styleState;
const defaults = stateAt(0).params;
const renderer = makeRenderer(defaults);
const shot = (st, r = renderer) => ({ st, rgba: r.render(st, W, H).slice() });

/** 设计坐标矩形 → 本帧屏幕像素，逐像素回调。 */
function eachPixel({ st, rgba }, [x0, y0, x1, y1], fn) {
  const S = (st.camera.zoom * W) / PLATE_W;
  const sx = (x) => Math.round((x - st.camera.cx) * S + W / 2), sy = (y) => Math.round((y - st.camera.cy) * S + H / 2);
  const cx = (v) => Math.min(W - 1, Math.max(0, v)), cy = (v) => Math.min(H - 1, Math.max(0, v));
  for (let y = cy(sy(y0)); y <= cy(sy(y1)); y++) for (let x = cx(sx(x0)); x <= cx(sx(x1)); x++) fn(rgba, (y * W + x) * 4, x, y);
}
function regionStats(frame, rect) {
  let n = 0, chroma = 0, luma = 0;
  eachPixel(frame, rect, (p, i) => {
    chroma += Math.max(p[i], p[i + 1], p[i + 2]) - Math.min(p[i], p[i + 1], p[i + 2]);
    luma += 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2];
    n++;
  });
  return { chroma: chroma / n, luma: luma / n };
}
/** 高频纹理能量：亮度减去 3×3 均值后的均方根，衡量颜料起伏被光打出来多少。 */
function textureEnergy({ rgba }, [x0, y0, x1, y1]) {
  const L = (x, y) => { const i = (y * W + x) * 4; return 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]; };
  let s = 0, n = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      let m = 0;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) m += L(x + i, y + j);
      const d = L(x, y) - m / 9;
      s += d * d; n++;
    }
  }
  return Math.sqrt(s / n);
}

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test(`${ID}: static paint never boils — same camera and light, later time, identical pixels`, () => {
  const a = stateAt(1.0);
  const b = { ...stateAt(2.0), camera: a.camera, light: a.light };
  const fa = shot(a), fb = shot(b);
  let diff = 0, gold = 0;
  eachPixel(fa, [100, 60, 560, 300], (p, i) => { diff = Math.max(diff, Math.abs(p[i] - fb.rgba[i]), Math.abs(p[i + 2] - fb.rgba[i + 2])); });
  assert.equal(diff, 0, 'the sky away from moving things is pixel-identical');
  eachPixel(fa, [860, 440, 940, 470], (p, i) => { gold += Math.abs(p[i] - fb.rgba[i]); });
  assert.ok(gold > 0, 'while the gold reflection is being laid in, those pixels do change');
});

test(`${ID}: knife strokes are longer than wide, and almost all stay inside their shape group`, () => {
  const { blades, grp } = plateFor(1);
  const knives = blades.filter((k) => k.kind === BLADE);
  const ratios = knives.map((k) => k.len / k.wid).sort((a, b) => a - b);
  assert.ok(ratios.at(-1) <= 3.05, `no knife longer than about three widths (${ratios.at(-1).toFixed(2)})`);
  assert.ok(ratios.filter((r) => r >= 1.2).length / ratios.length > 0.85, 'most knives are clearly elongated');
  const med = ratios[Math.floor(ratios.length / 2)];
  assert.ok(med > 1.6 && med < 2.6, `median length/width ${med.toFixed(2)}`);
  const pw = Math.round(PLATE_W * PLATE_SCALE), ph = Math.round(PLATE_H * PLATE_SCALE);
  const at = (x, y) => grp[Math.min(ph - 1, Math.max(0, Math.floor(y * PLATE_SCALE))) * pw + Math.min(pw - 1, Math.max(0, Math.floor(x * PLATE_SCALE)))];
  let bad = 0;
  for (const k of blades) {
    const ca = Math.cos(k.ang), sa = Math.sin(k.ang);
    for (const [p, q] of [[0.45, 0.42], [-0.45, -0.42], [0.45, -0.42], [-0.45, 0.42]]) {
      if (at(k.x + ca * p * k.len - sa * q * k.wid, k.y + sa * p * k.len + ca * q * k.wid) !== k.group) { bad++; break; }
    }
  }
  assert.ok(bad / blades.length < 0.01, `strokes never cross shape groups (${bad} of ${blades.length})`);
});

test(`${ID}: coarse to fine — big planes in the sky and near sea, small knives at the horizon and edges`, () => {
  const { blades } = plateFor(1);
  const mean = (list) => list.reduce((s, k) => s + k.wid, 0) / list.length;
  const sky = mean(blades.filter((k) => k.group === G.SKY && k.level === 0));
  const isle = mean(blades.filter((k) => k.group === G.ISLE));
  const nearSea = mean(blades.filter((k) => k.group === G.SEA && k.y > 650));
  const farSea = mean(blades.filter((k) => k.group === G.SEA && k.y < 410));
  assert.ok(sky > 3 * isle, `sky planes (${sky.toFixed(1)}) dwarf island strokes (${isle.toFixed(1)})`);
  assert.ok(nearSea > 3 * farSea, `near sea (${nearSea.toFixed(1)}) is laid with bigger knives than the horizon (${farSea.toFixed(1)})`);
});

test(`${ID}: light rakes the paint height — relief 0 goes flat, the grazing peak lifts every ridge`, () => {
  const late = stateAt(9.5);
  const flatR = makeRenderer({ ...defaults, relief: 0 });
  const box = [40, 260, 300, 340];
  const withPaint = textureEnergy(shot(late), box);
  const flat = textureEnergy(shot(late, flatR), box);
  assert.ok(withPaint > flat * 1.3, `relief shows in the light (${withPaint.toFixed(2)} vs flat ${flat.toFixed(2)})`);
  const peak = stateAt(7.0);
  assert.ok(peak.light.rake > 0.9 && peak.light.dir[2] < 0.3, 'at the peak the light is nearly grazing');
  const raked = textureEnergy(shot({ ...late, light: peak.light }), box);
  assert.ok(raked > withPaint * 1.15, `grazing light shows more ridge (${raked.toFixed(2)} vs ${withPaint.toFixed(2)})`);
});

test(`${ID}: a grey sea with one golden sun, then colour re-laid stroke by stroke from the kun outward`, () => {
  const SEA = [200, 610, 560, 680];
  const SUN_BOX = [884, 366, 920, 386];
  const early = shot(stateAt(1.6));
  const sea0 = regionStats(early, SEA), sun0 = regionStats(early, SUN_BOX);
  assert.ok(sea0.chroma < 14, `the sea starts grey (chroma ${sea0.chroma.toFixed(1)})`);
  assert.ok(sun0.chroma > 60, `the sun is already gold (chroma ${sun0.chroma.toFixed(1)})`);
  const late = shot(stateAt(9.1));
  assert.ok(regionStats(late, SEA).chroma > 25, 'after the wave the sea is in colour');
  assert.ok(regionStats(late, [480, 150, 800, 200]).chroma > 25, 'and so is the sky');
  const mid = stateAt(5.6);
  const near = evalMod.colourTimeAt(760, 520), far = evalMod.colourTimeAt(60, 60);
  assert.ok(near < mid.t && far > mid.t, 'mid-wave: near the kun is colour, the far corner is still grey');
  const noResidue = makeRenderer({ ...defaults, greyResidue: 0 });
  assert.ok(regionStats(shot(stateAt(1.6), noResidue), SEA).chroma < sea0.chroma, 'greyResidue sets how much colour the grey keeps');
});

test(`${ID}: the sun's reflection is a stack of short horizontal knife marks laid from the horizon toward us`, () => {
  assert.ok(GOLD_PATH.length > 40);
  for (const k of GOLD_PATH) {
    assert.ok(Math.abs(k.ang) < 0.05, 'horizontal');
    assert.ok(k.len > k.wid * 1.5, 'short dabs longer than wide');
  }
  const far = GOLD_PATH.filter((k) => k.y < 450).map((k) => k.app);
  const near = GOLD_PATH.filter((k) => k.y > 650).map((k) => k.app);
  assert.ok(Math.max(...far) < Math.min(...near), 'laid from the horizon down');
  const wFar = GOLD_PATH.filter((k) => k.y < 450).reduce((s, k) => s + k.wid, 0) / far.length;
  const wNear = GOLD_PATH.filter((k) => k.y > 650).reduce((s, k) => s + k.wid, 0) / near.length;
  assert.ok(wNear > wFar * 2, 'wider marks nearer the viewer');
});

test(`${ID}: the camera never leaves the painted plate; everything moves on ones`, () => {
  for (let f = 0; f < 10 * NATIVE_FPS; f++) {
    const c = cameraAt(f / NATIVE_FPS);
    const hw = PLATE_W / 2 / c.zoom, hh = PLATE_H / 2 / c.zoom;
    assert.ok(c.cx - hw >= 0 && c.cx + hw <= PLATE_W && c.cy - hh >= 0 && c.cy + hh <= PLATE_H, `frame ${f} shows outside the plate`);
  }
  const a = stateAt(200 / 24), b = evaluate({}, {}, 201, 0).styleState;
  assert.notDeepEqual(a.camera, b.camera, 'the push is smooth at 24 fps');
  assert.notDeepEqual(a.title, b.title, 'the title is laid every frame');
});

test(`${ID}: the title is knifed in stroke by stroke along glyph skeletons, with no font at all`, () => {
  assert.equal(TITLE_GLYPHS['北'].length, 5);
  assert.equal(TITLE_GLYPHS['冥'].length, 10);
  const firsts = [];
  for (const k of TITLE_BLADES) if (firsts[k.stroke] === undefined) firsts[k.stroke] = k.app;
  assert.equal(firsts.length, 15);
  for (let i = 1; i < 15; i++) assert.ok(firsts[i] > firsts[i - 1], 'strokes follow the writing order');
  assert.ok(Math.min(...TITLE_BLADES.map((k) => k.app)) >= BEATS.title[0]);
  assert.ok(Math.max(...TITLE_BLADES.map((k) => k.app + k.appDur)) <= BEATS.title[1] + 0.1);
  for (const f of ['evaluate.mjs', 'comp.mjs']) {
    const src = fs.readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');
    assert.equal(/fillText|strokeText|measureText|\.font\s*=|FontFace/.test(src), false, `${f} must not draw text with a font`);
  }
  const calls = [];
  const ctx2d = new Proxy({}, {
    get: (_, k) => (k === 'createImageData'
      ? (w, h) => { calls.push(k); return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; }
      : (...a) => { calls.push(k); return a; }),
  });
  const h = compMod.create(makeTestCtx(), {});
  h.apply(220, 0);
  h.object.renderCanvas(ctx2d, [160, 90]);
  assert.deepEqual(calls, ['createImageData', 'putImageData'], 'the picture is written as pixels only');
  h.dispose();
});

test(`${ID}: process() turns flat colour into lit knife planes without losing the colour`, () => {
  const w = 120, h = 68;
  const src = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) src.set(x < 60 ? [214, 120, 70, 255] : [40, 70, 130, 255], (y * w + x) * 4);
  const handle = compMod.create(makeTestCtx(), {});
  handle.apply(30, 0);
  const out = handle.object.process(src, [w, h]);
  handle.dispose();
  let s = 0, s2 = 0, n = 0, dr = 0;
  for (let y = 10; y < 58; y++) {
    for (let x = 8; x < 50; x++) {
      const i = (y * w + x) * 4;
      const l = 0.2126 * out[i] + 0.7152 * out[i + 1] + 0.0722 * out[i + 2];
      s += l; s2 += l * l; n++;
      dr += out[i] - 214;
    }
  }
  const sd = Math.sqrt(s2 / n - (s / n) ** 2);
  assert.ok(sd > 2, `a flat field gains knife relief (luma sd ${sd.toFixed(2)})`);
  assert.ok(Math.abs(dr / n) < 30, 'the colour of the field is kept');
});
