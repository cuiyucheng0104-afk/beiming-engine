// 磨砂渐变珠自测：卡的通用契约，加这种画面自己的几条关键性质——
// 字只用仓库字体子集、平滑并集长液桥、透镜放大、边缘红蓝分离、磨砂压反差、左上主高光、投影朝下、
// 故事节点和全片逐帧连续。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { fieldDistance, glassPass, paintBackdrop, paintOverlay } = compMod;
const { BEATS, LAYOUT, KUN_STARS, NATIVE_FPS, evaluate, shapesAt } = evalMod;
const ID = evalMod.CARD_ID;
const frameOf = (t) => Math.round(t * NATIVE_FPS);
const stateAt = (t, params = {}) => evaluate(makeTestCtx(), params, frameOf(t), 0).styleState;
const LOOK = stateAt(0).params;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { frost: 0.2, refraction: 1.6, dispersion: 1.8, rimLight: 1.4, meltRadius: 12, warmGlow: '#FFB070', coolGlow: '#2AD0FF' },
  invalidParams: { frost: 3 },
  frames: [30, 150, 260],
});

// ---------- 字体 ----------

function recordingContext() {
  const state = { font: '10px sans-serif' };
  const texts = [];
  const grad = () => ({ addColorStop() {} });
  const target = {
    texts,
    fillText(s) { texts.push({ s: String(s), font: state.font }); },
    strokeText(s) { texts.push({ s: String(s), font: state.font }); },
    measureText(s) { return { width: String(s).length * 12 }; },
    createLinearGradient: grad,
    createRadialGradient: grad,
  };
  return new Proxy(target, {
    get(t, key) {
      if (key in t) return t[key];
      if (key in state) return state[key];
      return () => {};
    },
    set(_t, key, value) {
      state[key] = value;
      return true;
    },
  });
}

const FONT_FILES = {
  NotoSansSC: { any: 'NotoSansSC-var.woff2' },
  MaShanZheng: { 400: 'MaShanZheng-400.woff2' },
  Barlow: { 300: 'Barlow-300.woff2', 400: 'Barlow-400.woff2', 500: 'Barlow-500.woff2' },
};
const cover = new Map();
const coverageOf = (file) => {
  if (!cover.has(file)) cover.set(file, fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap);
  return cover.get(file);
};

test(`${ID}: every glyph the film draws is in the repo font subsets, one family per font, no fallback`, () => {
  const logged = [];
  for (const t of [0.5, 2.2, 5.0, 7.8, 8.2, 9.0, 9.6]) {
    const c = recordingContext();
    const st = stateAt(t);
    paintBackdrop(c, 1280, 720, st);
    paintOverlay(c, 1280, 720, st);
    logged.push(...c.texts);
  }
  const drawn = logged.map(({ s }) => s).join('');
  for (const line of [evalMod.BIG_TITLE, evalMod.CAPTION_TEXT, ...Object.values(evalMod.PANEL_TEXT), '23', '0']) {
    for (const ch of line) assert.ok(drawn.includes(ch), `"${ch}" of "${line}" was never drawn`);
  }
  for (const { s, font } of logged) {
    const m = /^(\d{3}) [\d.]+px "(NotoSansSC|Barlow|MaShanZheng)"$/.exec(font);
    assert.ok(m, `font "${font}" must name exactly one repo family with an explicit weight`);
    const file = FONT_FILES[m[2]].any ?? FONT_FILES[m[2]][m[1]];
    assert.ok(file, `${m[2]} has no subset at weight ${m[1]}`);
    for (const ch of s) assert.ok(coverageOf(file).has(ch.codePointAt(0)), `"${ch}" (in "${s}") is missing from ${file}`);
  }
});

// ---------- 玻璃的几何与着色 ----------

const W = 320;
const H = 180;
const S = W / 1280; // 设计坐标到测试画幅
const bead = (x, y, r, extra = {}) => ({ id: 't', x, y, hw: r, hh: r, corner: r, melt: 44, frost: 0, bevel: 22, lens: 0, ...extra });
const px = (buf, x, y) => [buf[(y * W + x) * 4], buf[(y * W + x) * 4 + 1], buf[(y * W + x) * 4 + 2]];
const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
function image(fn) {
  const buf = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = fn(x, y);
      const i = (y * W + x) * 4;
      buf[i] = v[0];
      buf[i + 1] = v[1];
      buf[i + 2] = v[2];
      buf[i + 3] = 255;
    }
  }
  return buf;
}

test(`${ID}: smooth union grows a liquid bridge between near beads; a hard union does not`, () => {
  const a = bead(600, 360, 34);
  const b = bead(680, 360, 34);
  assert.ok(fieldDistance([a, b], 640, 360) < 0, 'melted pair must be joined at the midpoint');
  assert.ok(fieldDistance([a, { ...b, melt: 0 }], 640, 360) > 0, 'hard union must leave a gap');
  // 第二幕中间两颗浮球挤到一起时真的融成一颗；分开后又断开
  const mid = (t) => {
    const sh = shapesAt(t, 44).filter((s) => s.id === 'float1' || s.id === 'float3');
    return fieldDistance(sh, (sh[0].x + sh[1].x) / 2, (sh[0].y + sh[1].y) / 2);
  };
  assert.ok(mid(5.0) < 0, 'squeezed floats fuse');
  assert.ok(mid(3.0) > 0 && mid(7.0) > 0, 'floats are apart before and after');
});

test(`${ID}: the clear lens bead magnifies what is under its centre`, () => {
  const cx = 640;
  const edgeX = cx + 40; // 设计坐标里的一道黑白分界
  const src = image((x) => ((x + 0.5) / S < edgeX ? [20, 20, 20] : [235, 235, 235]));
  const lens = bead(cx, 360, 104, { lens: 1, bevel: 28 });
  const out = glassPass(src, W, H, [lens], { ...LOOK, frost: 0 }, 0);
  const row = Math.round(360 * S);
  let cross = -1;
  for (let x = Math.round(cx * S); x < W; x++) {
    if (luma(px(out, x, row)) > 128) {
      cross = x;
      break;
    }
  }
  const crossDesign = cross / S - cx;
  assert.ok(crossDesign > 40 * 1.4, `edge 40 px from centre must appear at least 1.4x farther, got ${crossDesign.toFixed(1)}`);
  const bare = glassPass(src, W, H, [], LOOK, 0);
  assert.ok(luma(px(bare, Math.round((cx + 50) * S), row)) > 128, 'without glass the edge stays put');
});

test(`${ID}: rims split red and blue, only when dispersion is on`, () => {
  // 竖条纹背景上一颗清透珠，看右侧斜面里红蓝通道的差
  const src = image((x) => ((x >> 2) & 1 ? [230, 230, 230] : [25, 25, 25]));
  const one = bead(640, 360, 120, { frost: 0 });
  const spread = (disp) => {
    const out = glassPass(src, W, H, [one], { ...LOOK, frost: 0, dispersion: disp, rimLight: 0 }, 0);
    let sum = 0;
    const row = Math.round(360 * S);
    for (let x = Math.round((640 + 100) * S); x < Math.round((640 + 118) * S); x++) {
      const [r, , b] = px(out, x, row);
      sum += Math.abs(r - b);
    }
    return sum;
  };
  assert.ok(spread(0) <= 8, `no dispersion keeps channels together (${spread(0)})`);
  assert.ok(spread(2) > spread(0) + 60, `dispersion must split channels at the rim (${spread(2)})`);
});

test(`${ID}: frost flattens fine detail under the panel; the clear lens keeps it`, () => {
  const src = image((x, y) => (((x >> 1) + (y >> 1)) & 1 ? [210, 210, 210] : [40, 40, 40]));
  const contrast = (shape, look) => {
    const out = glassPass(src, W, H, [shape], look, 0);
    const vals = [];
    for (let y = Math.round(shape.y * S) - 6; y < Math.round(shape.y * S) + 6; y++) {
      for (let x = Math.round(shape.x * S) - 10; x < Math.round(shape.x * S) + 10; x++) vals.push(luma(px(out, x, y)));
    }
    const m = vals.reduce((a, b) => a + b, 0) / vals.length;
    return Math.sqrt(vals.reduce((a, b) => a + (b - m) ** 2, 0) / vals.length);
  };
  const plain = contrast(bead(640, 360, 0.02), LOOK); // 形体太小，被忽略：原图反差
  const panel = { id: 'p', x: 640, y: 360, hw: 280, hh: 62, corner: 40, melt: 40, frost: 1, bevel: 24, lens: 0 };
  const frosted = contrast(panel, { ...LOOK, frost: 1 });
  const lens = contrast(bead(640, 360, 104, { lens: 1, frost: 0 }), LOOK);
  assert.ok(frosted < 0.4 * plain, `frosted panel contrast ${frosted.toFixed(1)} vs bare ${plain.toFixed(1)}`);
  assert.ok(lens > 0.6 * plain, `clear lens contrast ${lens.toFixed(1)} vs bare ${plain.toFixed(1)}`);
});

test(`${ID}: key light sits on the upper-left rim; the drop shadow falls below, never above`, () => {
  const src = image(() => [90, 90, 110]);
  const b = bead(640, 360, 120, { frost: 0 });
  const out = glassPass(src, W, H, [b], LOOK, 0);
  const at = (ang, rDesign) => {
    const x = Math.round((640 + Math.cos(ang) * rDesign) * S);
    const y = Math.round((360 + Math.sin(ang) * rDesign) * S);
    return luma(px(out, x, y));
  };
  // 在轮廓里侧一像素那一圈上比较：左上（-126°）对右下（54°）
  let best = 0;
  for (let r = 112; r <= 120; r += 0.5) best = Math.max(best, at((-126 * Math.PI) / 180, r) - at((54 * Math.PI) / 180, r));
  assert.ok(best > 25, `upper-left rim must out-shine lower-right (best delta ${best.toFixed(1)})`);
  const below = luma(px(out, Math.round(640 * S), Math.round((360 + 120 + 8) * S)));
  const above = luma(px(out, Math.round(640 * S), Math.round((360 - 120 - 16) * S)));
  const far = luma(px(out, 4, 4));
  assert.ok(below < far - 4, `shadow below the bead (${below.toFixed(1)} vs ${far.toFixed(1)})`);
  assert.ok(Math.abs(above - far) < 2, `no shadow above the bead (${above.toFixed(1)} vs ${far.toFixed(1)})`);
});

// ---------- 故事与节奏 ----------

test(`${ID}: story beats — three drops melt into the panel, floats rise, the lens finds the kun stars, the bead brings the count home`, () => {
  const ids = (t) => stateAt(t).shapes.map((s) => s.id);
  assert.deepEqual(ids(0.9).filter((i) => i.startsWith('drop')), ['drop0', 'drop1', 'drop2']);
  const s2 = stateAt(2.6);
  assert.ok(!s2.shapes.some((s) => s.id.startsWith('drop')), 'drops are gone into the panel');
  assert.ok(s2.panel.contentAlpha > 0.99 && Math.abs(s2.panel.hw - LAYOUT.panel.hw) < 8);
  assert.equal(stateAt(3.2).shapes.filter((s) => s.id.startsWith('float') || s.id === 'lens').length, 5);
  const s5 = stateAt(6.1);
  const lens = s5.shapes.find((s) => s.id === 'lens');
  assert.equal(lens.lens, 1);
  assert.ok(lens.hw >= 100 && lens.frost === 0, 'big clear lens');
  const kx = KUN_STARS.reduce((a, p) => a + p[0], 0) / KUN_STARS.length;
  const ky = KUN_STARS.reduce((a, p) => a + p[1], 0) / KUN_STARS.length;
  assert.ok(Math.hypot(lens.x - kx, lens.y - ky) < 40, 'lens hovers over the kun stars');
  assert.ok(s5.backdrop.kunGlow > 0.9, 'kun stars light up under the lens');
  const end = stateAt(9.6);
  assert.equal(end.panel.km, 0);
  assert.equal(end.panel.swap, 1);
  assert.ok(end.backdrop.captionAlpha > 0.99);
  assert.equal(stateAt(7.5).panel.km, evalMod.START_KM);
  const slide = stateAt(8.1).shapes.find((s) => s.id === 'lens');
  assert.ok(slide.hw > 1.4 * slide.hh, 'the sliding bead stretches along its motion');
  const rest = end.shapes.find((s) => s.id === 'lens');
  assert.ok(rest.hw / rest.hh < 1.05, 'and rounds up again when it stops');
});

test(`${ID}: no hard cuts — every shape moves and resizes continuously frame to frame`, () => {
  let prev = null;
  for (let f = 0; f <= 300; f++) {
    const cur = new Map(stateAt(f / NATIVE_FPS).shapes.map((s) => [s.id, s]));
    if (prev) {
      for (const [id, s] of cur) {
        const p = prev.get(id);
        if (!p) {
          const hidden = s.y + s.hh < 0 || s.y - s.hh > 720 || fieldDistance([...prev.values()], s.x, s.y) < -s.hw * 0.5;
          assert.ok(s.hw < 12 || hidden, `${id} pops into view at frame ${f}`);
          continue;
        }
        assert.ok(Math.hypot(s.x - p.x, s.y - p.y) < 60, `${id} jumps at frame ${f}`);
        assert.ok(Math.abs(s.hw - p.hw) < 60 && Math.abs(s.hh - p.hh) < 60, `${id} pops in size at frame ${f}`);
      }
      for (const [id, p] of prev) {
        if (!cur.has(id)) assert.ok(p.hw < 2.5, `${id} vanishes while still ${p.hw.toFixed(1)} px at frame ${f}`);
      }
    }
    prev = cur;
  }
  assert.ok(BEATS.drops.every((t) => t < BEATS.meld));
});
