import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'shading.craft-style-backlit-cutout-box';
const FPS = evalMod.NATIVE_FPS;
const LAST = FPS * evalMod.DURATION_SEC - 1;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: {
    stackTint: '#3E7A6A', lampColor: '#FF8A3C', accentColor: '#2A6A9A',
    layerStagger: 0.6, backlightRadius: 0.3, shadowSoftness: 2, paperGrain: 0.12,
  },
  invalidParams: { layerStagger: 5 },
  frames: [0, 96, 192],
});

const at = (f, params = {}) => evalMod.evaluate(makeTestCtx(), params, f, 0).styleState;
const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const paperSheets = evalMod.SHEETS.filter((s) => s.tone >= 0 && s.id !== 'seal');

test(`${ID}: the value ladder darkens and the translucency drops from back to front, for any stack tint`, () => {
  for (const tint of ['#4A64A6', '#7A3E2A', '#2F6B52', '#9A86C8']) {
    const { tones } = evalMod.paperLadder(tint);
    for (let k = 1; k < tones.length; k++) assert.ok(luma(tones[k]) < luma(tones[k - 1]), `${tint}: tone ${k} is darker than tone ${k - 1}`);
    assert.ok(luma(tones[tones.length - 1]) < 30, `${tint}: the front sheet is near black`);
  }
  // 按 z 从后往前：透光率不增，「固有色 × (弱正面光 + 透光)」这一可见明度也不增。
  const { tones } = evalMod.paperLadder('#4A64A6');
  for (let i = 1; i < paperSheets.length; i++) {
    const a = paperSheets[i - 1];
    const b = paperSheets[i];
    assert.ok(b.z >= a.z, 'sheets are listed back to front');
    assert.ok(b.trans <= a.trans, `${b.id} lets through no more light than ${a.id}`);
    const va = luma(tones[a.tone]) * (0.13 + a.trans * 1.3);
    const vb = luma(tones[b.tone]) * (0.13 + b.trans * 1.3);
    assert.ok(vb <= va + 1e-9, `${b.id} reads no brighter than ${a.id}`);
  }
  assert.ok(paperSheets[0].trans >= 0.8 && paperSheets[paperSheets.length - 1].trans <= 0.06);
  // 每层都在盒腔之内，不会从盒框里戳出来。
  for (const s of evalMod.SHEETS) assert.ok(s.z < 0 && s.z >= -evalMod.CAVITY.depth);
});

test(`${ID}: the lamp lights the source, then each sheet back to front, then windows, then the kun's back, and nothing goes out`, () => {
  for (const stagger of [0.15, 0.3, 0.6]) {
    const params = { layerStagger: stagger };
    const onsets = Array.from({ length: evalMod.TONE_COUNT }, (_, k) => evalMod.sheetOnAt(k, stagger));
    assert.ok(onsets[0] > evalMod.LAMP.switchAt, 'the source comes first');
    for (let k = 1; k < onsets.length; k++) assert.ok(Math.abs(onsets[k] - onsets[k - 1] - stagger) < 1e-9, `tone ${k} lights ${stagger}s after tone ${k - 1}`);
    const firstWindow = Math.min(...evalMod.WINDOWS.map((w) => evalMod.windowOnAt(w.order, stagger)));
    assert.ok(firstWindow > onsets[5], 'windows light after the harbour sheet starts glowing');

    let prev = at(0, params);
    assert.equal(prev.light.source, 0, 'the box starts dark');
    for (let f = 1; f <= LAST; f++) {
      const cur = at(f, params);
      assert.ok(cur.light.source >= prev.light.source);
      cur.light.tones.forEach((v, k) => assert.ok(v >= prev.light.tones[k], `tone ${k} never dims (frame ${f})`));
      cur.light.windows.forEach((v, k) => assert.ok(v >= prev.light.windows[k], `window ${k} never goes out (frame ${f})`));
      cur.kun.spots.forEach((v, k) => assert.ok(v >= prev.kun.spots[k], `kun spot ${k} never goes out (frame ${f})`));
      assert.ok(cur.light.beacon >= prev.light.beacon);
      prev = cur;
    }
  }
  const end = at(LAST);
  assert.ok(end.light.tones.every((v) => v === 1) && end.light.windows.every((v) => v === 1) && end.kun.spots.every((v) => v === 1));
  assert.ok(evalMod.KUN.spotsFrom > Math.max(...evalMod.WINDOWS.map((w) => evalMod.windowOnAt(w.order, 0.3))), 'the kun lights after the town');
  for (let t = 0; t <= 10; t += 0.011) assert.ok(Math.abs(evalMod.flicker(t) - 1) <= 0.05 + 1e-12);
});

/** 屏幕在盒口平面与背板平面上看到的范围。 */
function viewAt(cam, z, W = 1280, H = 720) {
  const s = evalMod.sheetScale(cam, z, H);
  return { x0: cam.x - W / 2 / s, x1: cam.x + W / 2 / s, y0: cam.y - H / 2 / s, y1: cam.y + H / 2 / s };
}

test(`${ID}: the box frame is fully in frame or fully out while the camera holds, and only crosses the edge in the push`, () => {
  const { halfW, halfH, depth } = evalMod.CAVITY;
  const ox = halfW + evalMod.FRAME_RIM;
  const oy = halfH + evalMod.FRAME_RIM;
  const pushFrom = evalMod.CAMERA_KEYS[1][0];
  const pushTo = evalMod.CAMERA_KEYS[2][0];
  for (let f = 0; f <= LAST; f++) {
    const t = f / FPS;
    const { cam } = at(f);
    const front = viewAt(cam, 0);
    const back = viewAt(cam, -depth);
    const fullyIn = front.x0 < -ox && front.x1 > ox && front.y0 < -oy && front.y1 > oy;
    const fullyOut = back.x0 > -halfW && back.x1 < halfW && back.y0 > -halfH && back.y1 < halfH;
    if (t <= pushFrom) assert.ok(fullyIn, `frame ${f}: the whole lamp is on screen before the push`);
    if (t >= pushTo) assert.ok(fullyOut, `frame ${f}: inside the box no edge or lining shows`);
    if (!fullyIn && !fullyOut) assert.ok(t > pushFrom && t < pushTo, `frame ${f}: half a frame only while moving`);
  }
  for (let t = 0; t <= 10; t += 0.007) {
    const [dx, dy] = evalMod.handDrift(t);
    assert.ok(Math.abs(dx) <= 0.0006 && Math.abs(dy) <= 0.0006, 'hand-held drift stays under 0.6 mm');
  }
});

test(`${ID}: kun and peng move like paper on a stick, and the wings turn about one fixed shoulder`, () => {
  const L = evalMod.PENG.wingLen;
  const [sx, sy] = evalMod.PENG.shoulder;
  for (let f = Math.round(evalMod.PENG.emergeAt * FPS); f <= LAST; f += 2) {
    const { peng } = at(f);
    for (const a of peng.wings) {
      // 翅根和翅尖都在纸上：翅膀绕肩点转，不脱节、不伸缩。
      assert.ok(compMod.pengSd(sx, sy, peng.wings) < 0, `frame ${f}: the shoulder joint is paper`);
      const tip = compMod.pengSd(sx + Math.cos(a) * 0.85 * L, sy + Math.sin(a) * 0.85 * L, peng.wings);
      assert.ok(tip < 0, `frame ${f}: the wing reaches ${L}m from the shoulder`);
    }
  }
  // 姿态只有平移和转角；形状函数与时间无关，所以只要这三个量连续，纸片就是刚体运动。
  let prev = at(0).kun;
  for (let f = 1; f <= LAST; f++) {
    const k = at(f).kun;
    assert.deepEqual(Object.keys(k).filter((n) => !['eye', 'spots'].includes(n)).sort(), ['rot', 'x', 'y']);
    assert.ok(Math.abs(k.x - prev.x) < 0.002 && Math.abs(k.y - prev.y) < 0.008 && Math.abs(k.rot - prev.rot) < 0.01, `frame ${f}: the kun glides`);
    prev = k;
  }
  // 鹏在 arriveAt 时挡在月亮前。
  const s = at(Math.round(evalMod.PENG.arriveAt * FPS));
  const pz = evalMod.sheetById('peng').z;
  const mz = evalMod.sheetById('sky').z;
  const pb = evalMod.toScreen(s.cam, s.peng.x, s.peng.y, pz, 1280, 720);
  const mb = evalMod.toScreen(s.cam, evalMod.MOON.x, evalMod.MOON.y, mz, 1280, 720);
  const moonPx = evalMod.MOON.r * evalMod.sheetScale(s.cam, mz, 720);
  assert.ok(Math.hypot(pb[0] - mb[0], pb[1] - mb[1]) < moonPx * 1.5, 'the peng crosses the moon');
});

test(`${ID}: no light sits on the title strip, and the strip stays clear of the frame edges`, () => {
  const W = 1280;
  const H = 720;
  const tz = evalMod.sheetById('title').z;
  for (let f = Math.round(evalMod.TITLE.unrollFrom * FPS); f <= LAST; f++) {
    const s = at(f);
    const [ax, ay] = evalMod.toScreen(s.cam, evalMod.TITLE.x0, evalMod.TITLE.y + evalMod.TITLE.half, tz, W, H);
    const [bx, by] = evalMod.toScreen(s.cam, evalMod.TITLE.x0 + evalMod.TITLE.width, evalMod.TITLE.y - evalMod.TITLE.half, tz, W, H);
    assert.ok(ax > 40 && bx < W - 40 && ay > 40 && by < H - 24, `frame ${f}: the strip sits inside the picture`);
    const lights = [
      ...evalMod.WINDOWS.map((w) => [w.x, w.y, evalMod.sheetById('harbor').z]),
      [evalMod.LIGHTHOUSE.x, evalMod.LIGHTHOUSE.glass.y1, evalMod.sheetById('harbor').z],
      [evalMod.MOON.x, evalMod.MOON.y, evalMod.sheetById('sky').z],
      [s.peng.x, s.peng.y, evalMod.sheetById('peng').z],
    ];
    for (const [x, y, z] of lights) {
      const [px, py] = evalMod.toScreen(s.cam, x, y, z, W, H);
      const dx = Math.max(ax - px, 0, px - bx);
      const dy = Math.max(ay - py, 0, py - by);
      assert.ok(Math.hypot(dx, dy) > 36, `frame ${f}: a light at (${px.toFixed(0)}, ${py.toFixed(0)}) keeps off the strip`);
    }
  }
});

test(`${ID}: shadows shift further and soften with the gap to the sheet behind`, () => {
  let prev = compMod.shadowOffset(0.004);
  for (let gap = 0.006; gap <= 0.03; gap += 0.002) {
    const s = compMod.shadowOffset(gap);
    assert.ok(s.dx > prev.dx && s.dy < prev.dy && s.soft > prev.soft);
    prev = s;
  }
  assert.ok(compMod.shadowOffset(0.01, 2).soft > compMod.shadowOffset(0.01, 1).soft);
});

test(`${ID}: a rendered frame is dark before the switch and lit after, with warm windows, a bright top rim and a dark front`, () => {
  const W = 640;
  const H = 360;
  const stats = (px) => {
    let sum = 0;
    let warm = 0;
    for (let i = 0; i < px.length; i += 4) {
      sum += luma([px[i], px[i + 1], px[i + 2]]);
      if (px[i] > 170 && px[i] > px[i + 2] + 60) warm++;
    }
    return { mean: sum / (W * H), warm };
  };
  const dark = stats(compMod.renderFrame(at(6), W, H));
  const s = at(180);
  const lit = compMod.renderFrame(s, W, H);
  const litStats = stats(lit);
  assert.ok(dark.mean < 25 && dark.warm === 0, `before the switch: mean ${dark.mean.toFixed(1)}, warm ${dark.warm}`);
  assert.ok(litStats.mean > dark.mean * 2.5 && litStats.warm > 150, `after: mean ${litStats.mean.toFixed(1)}, warm ${litStats.warm}`);

  const L = (x, y) => luma([lit[(y * W + x) * 4], lit[(y * W + x) * 4 + 1], lit[(y * W + x) * 4 + 2]]);
  const rowMean = (y0, y1) => {
    let sum = 0;
    for (let y = y0; y < y1; y++) for (let x = 0; x < W; x++) sum += L(x, y);
    return sum / ((y1 - y0) * W);
  };
  assert.ok(rowMean(H - 24, H) < rowMean(Math.round(H * 0.3), Math.round(H * 0.42)) * 0.5, 'the front band is far darker than the far peaks');

  // 远山剪影边往下 1–2 像素是受光的纸边，比往下 7 像素的纸面亮。
  const zP = evalMod.sheetById('peaks').z;
  for (const x of [-0.2, -0.1, 0.006, 0.05, 0.15]) {
    const [cx, edgeY] = evalMod.toScreen(s.cam, x, compMod.peaksHeight(x), zP, W, H);
    const col = Math.round(cx);
    const y0 = Math.round(edgeY);
    const rim = Math.max(L(col, y0), L(col, y0 + 1), L(col, y0 + 2));
    const inside = L(col, y0 + 7);
    assert.ok(rim > inside + 8, `x=${x}: rim ${rim.toFixed(1)} vs inside ${inside.toFixed(1)}`);
  }
});

test(`${ID}: process() turns any picture into a lit stack: shadows under front shapes, warm light in the brightest holes`, () => {
  const W = 96;
  const H = 64;
  const img = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      let v = 200;
      if (x >= 20 && x < 44 && y >= 10 && y < 30) v = 20;
      if (x >= 60 && x < 72 && y >= 40 && y < 52) v = 255;
      img.set([v, v, v, 255], i);
    }
  }
  const h = compMod.create(makeTestCtx(), {});
  h.apply(150, 0);
  const out = h.object.process(img, [W, H]);
  const L = (x, y) => luma([out[(y * W + x) * 4], out[(y * W + x) * 4 + 1], out[(y * W + x) * 4 + 2]]);
  assert.ok(L(34, 31) < L(34, 45) - 3, `shadow below the dark square: ${L(34, 31).toFixed(1)} vs ${L(34, 45).toFixed(1)}`);
  const i = (46 * W + 66) * 4;
  assert.ok(out[i] > out[i + 2] + 40, 'the brightest hole glows warm');
  assert.ok(L(30, 20) < L(80, 20), 'dark input becomes a front (dark) sheet');
});

test(`${ID}: on-screen text only uses glyphs present in the repo font subsets`, () => {
  const mashan = fontInfo(fs.readFileSync(new URL('../../../../fonts/MaShanZheng-400.woff2', import.meta.url))).cmap;
  for (const ch of compMod.SCREEN_TEXT.title) assert.ok(mashan.has(ch.codePointAt(0)), `title glyph ${ch} missing in MaShanZheng subset`);
  const src = fs.readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  const fonts = [...src.matchAll(/(\d{3}) \d+px "([A-Za-z]+)"/g)].map((m) => m[2]);
  assert.deepEqual([...new Set(fonts)], ['MaShanZheng'], 'canvas text uses only the MaShanZheng subset, no system fallback');
});
