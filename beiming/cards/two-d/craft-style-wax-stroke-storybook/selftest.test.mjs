import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { CRAYON_BOX, TITLE_GLYPHS, WASH_TINT, makeRenderer, pageMaps, scene, waxCoverage } = compMod;
const { CARD_ID: ID, NATIVE_FPS, PAGE_W, evaluate } = evalMod;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { paperColor: '#efe6d2', outlineColor: '#3a2448', waxBite: 1.6, washStrength: 0.6, waxResist: 0.5, boilAmp: 1.6, drawStep: 3 },
  invalidParams: { drawStep: 9 },
  frames: [12, 108, 218],
});

const stateAt = (sec, params = {}) => evaluate({}, params, Math.round(sec * NATIVE_FPS), 0).styleState;
const W = 640;
const H = 360;
const renderer = makeRenderer(stateAt(0).params);
const frames = new Map();
const frameAt = (sec) => {
  if (!frames.has(sec)) {
    const st = stateAt(sec);
    frames.set(sec, { st, rgba: renderer.render(st, W, H).slice() });
  }
  return frames.get(sec);
};
/** 纸面矩形内的平均颜色（按该帧镜头换到屏幕）。 */
function regionMean({ st, rgba }, [x0, y0, x1, y1]) {
  const S = (st.camera.s * W) / PAGE_W;
  const toX = (x) => Math.round((x - st.camera.cx) * S + W / 2);
  const toY = (y) => Math.round((y - st.camera.cy) * S + H / 2);
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = toY(y0); y <= toY(y1); y++) {
    for (let x = toX(x0); x <= toX(x1); x++) {
      const i = (y * W + x) * 4;
      sum[0] += rgba[i]; sum[1] += rgba[i + 1]; sum[2] += rgba[i + 2]; n++;
    }
  }
  const [r, g, b] = sum.map((v) => v / n);
  return { r, g, b, luma: 0.2126 * r + 0.7152 * g + 0.0722 * b };
}
const KUN_INSIDE = [560, 500, 760, 590];
const SEA_ABOVE = [560, 405, 760, 440];
const SEA_BELOW = [560, 654, 760, 668];
const OPEN_SEA = [1170, 590, 1260, 640];
const SKY = [330, 200, 440, 290];
const HULL = [460, 330, 640, 362];

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test(`${ID}: drawn things hold on twos while the camera and the wet brush run every frame`, () => {
  const a = evaluate({}, {}, 200, 0).styleState;
  const b = evaluate({}, {}, 201, 0).styleState;
  assert.equal(a.heldFrame, b.heldFrame);
  assert.equal(a.boilStep, b.boilStep);
  assert.deepEqual(a.draw, b.draw, 'lines, colouring and lettering step at 12 fps');
  assert.notDeepEqual(a.camera, b.camera, 'the push-in is smooth at 24 fps');
  const w0 = evaluate({}, {}, 100, 0).styleState;
  const w1 = evaluate({}, {}, 101, 0).styleState;
  assert.deepEqual(w0.draw, w1.draw);
  assert.ok(w1.wash[0].head > w0.wash[0].head, 'the brush head moves every frame');
  const ones = evaluate({}, { drawStep: 1 }, 201, 0).styleState;
  assert.notEqual(ones.heldFrame, a.heldFrame, 'drawStep 1 draws on ones');
});

test(`${ID}: wax sticks to the paper peaks — more pressure, more tooth; more bite, more cover`, () => {
  const { tooth } = pageMaps();
  const share = (a, bite) => {
    let n = 0;
    for (let i = 0; i < tooth.length; i += 7) if (waxCoverage(a, tooth[i], bite) > 0.5) n++;
    return n / Math.ceil(tooth.length / 7);
  };
  const light = share(0.3, 1.2), mid = share(0.6, 1.2), heavy = share(0.95, 1.2);
  assert.ok(light > 0.03 && light < 0.6, `light pressure leaves speckles on the peaks (${light.toFixed(3)})`);
  assert.ok(mid > light + 0.15 && heavy > mid, `coverage grows with pressure (${light.toFixed(2)} → ${mid.toFixed(2)} → ${heavy.toFixed(2)})`);
  assert.ok(heavy > 0.9, `heavy pressure almost fills the tooth (${heavy.toFixed(3)})`);
  assert.ok(share(0.5, 1.6) > share(0.5, 0.8) + 0.2, 'waxBite pushes the same pressure deeper into the tooth');
});

test(`${ID}: white wax hides the kun in plain sight until the wash pushes off it`, () => {
  const before = frameAt(3.0);
  const after = frameAt(9.1);
  // 参照取鲲身正上方与正下方的海面平均，暗角影响大致相抵。
  const ref = (f) => {
    const a = regionMean(f, SEA_ABOVE), b = regionMean(f, SEA_BELOW);
    return { r: (a.r + b.r) / 2, b: (a.b + b.b) / 2, luma: (a.luma + b.luma) / 2 };
  };
  const kb = regionMean(before, KUN_INSIDE), sb = ref(before);
  const ka = regionMean(after, KUN_INSIDE), sa = ref(after);
  assert.ok(Math.abs(kb.luma - sb.luma) < 12, `before the wash the kun is near-invisible (${kb.luma.toFixed(1)} vs ${sb.luma.toFixed(1)})`);
  assert.ok(ka.luma - sa.luma > 40, `after the wash the kun reads pale against the sea (${ka.luma.toFixed(1)} vs ${sa.luma.toFixed(1)})`);
  assert.ok(sa.b - sa.r > 25, 'the wash is the sea-blue tube');
});

test(`${ID}: the wash stays on the sea; the boat is composited after it on kept-white paper`, () => {
  const after = frameAt(9.1);
  const sky = regionMean(after, SKY);
  assert.ok(sky.r - sky.b > 10 && sky.luma > 200, `sky stays warm bare paper (${sky.r.toFixed(0)},${sky.g.toFixed(0)},${sky.b.toFixed(0)})`);
  const hull = regionMean(after, HULL);
  assert.ok(hull.r - hull.b > 60, `hull keeps its coral crayon, untouched by the wash (${hull.r.toFixed(0)},${hull.g.toFixed(0)},${hull.b.toFixed(0)})`);
  const mid = frameAt(4.0);
  assert.ok(regionMean(mid, OPEN_SEA).b - regionMean(mid, OPEN_SEA).r < 0, 'the lower sea is still dry while the first band crosses');
});

test(`${ID}: outlines are a dark indigo crayon, never black`, () => {
  const { rgba } = frameAt(9.1);
  let dark = 0, indigo = 0, minLuma = 255;
  for (let i = 0; i < rgba.length; i += 4) {
    const l = 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
    if (l < minLuma) minLuma = l;
    if (l < 50) {
      dark++;
      if (rgba[i + 2] > rgba[i] + 8) indigo++;
    }
  }
  assert.ok(dark > 200, 'the title and outlines are on the page');
  // 棕色笔压在深蓝轮廓上的交叠处可以是暗中性色，但最暗的那批像素大多得是靛蓝
  assert.ok(indigo / dark > 0.85, `darkest pixels lean indigo (${indigo}/${dark})`);
  assert.ok(minLuma > 18, `no pure black (${minLuma.toFixed(1)})`);
});

test(`${ID}: a small crayon box, one watercolour, and lettering drawn as crayon strokes without fonts`, () => {
  assert.ok(Object.keys(CRAYON_BOX).length + 1 <= 12, 'at most twelve crayons including the outline');
  assert.equal(WASH_TINT.length, 3, 'exactly one watercolour tube');
  assert.equal(TITLE_GLYPHS['北'].length, 5);
  assert.equal(TITLE_GLYPHS['冥'].length, 10);
  assert.equal(scene().title.length, 15);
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
  assert.deepEqual(calls, ['createImageData', 'putImageData'], 'the page is written as pixels only');
  h.dispose();
});

test(`${ID}: the title is written stroke by stroke and the boil calms once the story settles`, () => {
  assert.equal(stateAt(7.3).draw.title, 0);
  const mid = stateAt(8.2).draw.title;
  assert.ok(mid > 0.3 && mid < 0.7, 'halfway through the title at 8.2 s');
  assert.equal(stateAt(9.1).draw.title, 1);
  assert.equal(stateAt(2).boil, 1);
  assert.equal(stateAt(9.5).boil, 0.5);
  assert.ok(!stateAt(6.6).eyeOpen && stateAt(6.9).eyeOpen, 'the kun opens its eye by substitution, not a fade');
});

test(`${ID}: paper tooth is anchored to the page and pans with the camera`, () => {
  const st = stateAt(0.1);
  const r = makeRenderer(st.params);
  const a = r.render(st, W, H).slice();
  const shifted = { ...st, camera: { ...st.camera, cx: st.camera.cx + 16 } }; // 16 页面像素 = 屏幕 8 像素
  const b = r.render(shifted, W, H);
  let sum = 0, n = 0, max = 0;
  for (let y = 120; y < 240; y++) {
    for (let x = 200; x < 440; x++) {
      const ia = (y * W + x) * 4, ib = (y * W + x - 8) * 4;
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(a[ia + c] - b[ib + c]);
        sum += d; n++; if (d > max) max = d;
      }
    }
  }
  assert.ok(sum / n < 1.2 && max <= 8, `the grain moves with the page (mean ${(sum / n).toFixed(2)}, max ${max})`);
});

test(`${ID}: process() turns any frame into crayon on toothy paper`, () => {
  const w = 96;
  const h = 54;
  const src = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) src.set(x < 48 ? [255, 255, 255, 255] : [40, 60, 140, 255], (y * w + x) * 4);
  const handle = compMod.create(makeTestCtx(), {});
  handle.apply(30, 0);
  const out = handle.object.process(src, [w, h]);
  const paper = [0xef, 0xe8, 0xd8];
  let white = 0, onPaper = 0, inked = 0, bare = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const near = Math.abs(out[i] - paper[0]) + Math.abs(out[i + 1] - paper[1]) + Math.abs(out[i + 2] - paper[2]) < 36;
      if (x < 48) { white++; if (near) onPaper++; } else if (near) bare++; else inked++;
    }
  }
  assert.ok(onPaper / white > 0.95, 'white becomes bare warm paper');
  assert.ok(inked > bare && bare > 0, `dark areas take wax but the tooth still shows through (${inked} inked, ${bare} bare)`);
  handle.dispose();
});
