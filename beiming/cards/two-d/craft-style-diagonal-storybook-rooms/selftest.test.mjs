import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { rgbLuma } from '../../_style-lib/raster.mjs';

const luma = (c) => rgbLuma(c[0], c[1], c[2]);
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { TYPE_GLYPHS, buildPage, glyphPolys, lidCorners, makePalette, makeView, phraseWorldBox, screenOf, tri } = compMod;
const {
  CRATE, FILL_ORDER, LINE_X, NATIVE_FPS, OLD_SLOTS, PARAMS_SPEC, PHRASES, ROW_OFFSET, SHED, SLOT_COLS,
  SPOTS_Z, STYLE_ID, crateAt, evaluate, fisherAt, lidAt, rollPath,
} = evalMod;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { paperColor: '#ece0c8', accentColor: '#b83a28', subjectColor: '#3a4f5e', umberDepth: 0.5, charStep: 0.2, hopSec: 0.5 },
  invalidParams: { hopSec: 5 },
  frames: [15, 140, 260],
});

const FRAMES = 300;
const W = 1280;
const H = 720;
const stateAt = (f, params = {}) => evaluate({}, params, f, 0).styleState;
const dist3 = (a, b) => Math.hypot(a.x - b.x, a.h - b.h, a.z - b.z);

test('card.json 与求值模块同一份参数表，30 帧原生', () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(PARAMS_SPEC, card.params);
  assert.equal(STYLE_ID, 'bm/diagonal-storybook-rooms');
  assert.equal(NATIVE_FPS, 30);
  assert.equal(card.provenance.note, 'routes/directing/craft/styles/sketch-and-illustration.md#diagonal-storybook-rooms');
});

test('镜头只平移和缩放：每帧都是同一个真等距角度', () => {
  const unit = ([x, y]) => [x / Math.hypot(x, y), y / Math.hypot(x, y)];
  const ref = makeView(stateAt(0).camera, W, H);
  for (let f = 0; f < FRAMES; f += 7) {
    const V = makeView(stateAt(f).camera, W, H);
    for (const ax of ['ex', 'eh', 'ez']) {
      const [a, b] = [unit(V[ax]), unit(ref[ax])];
      assert.ok(Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9, `frame ${f} ${ax} rotated`);
    }
    // 真等距：两条地面轴等长、各偏水平 30 度，竖直轴朝正上。
    assert.ok(Math.abs(Math.hypot(...V.ex) - Math.hypot(...V.ez)) < 1e-9);
    assert.ok(Math.abs(Math.atan2(V.ex[1], V.ex[0]) - Math.PI / 6) < 1e-4);
    assert.ok(Math.abs(Math.atan2(V.ez[1], V.ez[0]) - (5 * Math.PI) / 6) < 1e-4);
    assert.ok(Math.abs(V.eh[0]) < 1e-9 && V.eh[1] < 0);
  }
});

test('三档平涂：亮面 > 本色 > 暗面，暗面往暖棕压而不是往灰紫', () => {
  const pal = makePalette(stateAt(0).params);
  assert.ok(pal.umber[0] > pal.umber[1] && pal.umber[1] > pal.umber[2], 'the shade target is a warm brown');
  for (const T of [pal.t.subject, pal.t.wall, pal.t.marking, pal.t.paper, pal.t.straw, ...pal.tops]) {
    assert.ok(luma(T.top) > luma(T.side) && luma(T.side) > luma(T.shade));
    assert.deepEqual(T.shade, tri(T.side, pal).shade);
    for (let c = 0; c < 3; c++) {
      const expect = (T.side[c] + (pal.umber[c] - T.side[c]) * pal.umberDepth) * (1 - compMod.SHADE_DIM * pal.umberDepth);
      assert.ok(Math.abs(T.shade[c] - expect) <= 1.5, 'shade is the base colour pressed toward umber');
    }
  }
  // 冷色主题的暗面会变暖，不会变紫。
  const S = pal.t.subject;
  assert.ok(S.shade[0] - S.shade[2] > S.side[0] - S.side[2]);
});

test('强调色只出现在站位格、箭头和规则里的那一个字上', () => {
  const allowed = new Set(['spot', 'arrow', 'rule-accent']);
  for (let f = 0; f < FRAMES; f += 5) {
    const st = stateAt(f);
    const pal = makePalette(st.params);
    for (const it of buildPage(st, W, H)) {
      if (allowed.has(it.tag)) continue;
      const d = Math.hypot(it.rgb[0] - pal.accent[0], it.rgb[1] - pal.accent[1], it.rgb[2] - pal.accent[2]);
      assert.ok(d > 40, `frame ${f}: ${it.tag} item uses a near-accent colour ${it.rgb}`);
    }
  }
  const accentChars = PHRASES.rule.chars.filter((c) => c[2]).length + PHRASES.title.chars.filter((c) => c[2]).length;
  assert.equal(accentChars, 1, 'one accent character in the whole page');
});

test('人：最远的先走，站位格从远到近点亮；步速不超 3 米每秒，彼此不挤', () => {
  const firstMove = SPOTS_Z.map((_, j) => {
    for (let f = 1; f < FRAMES; f++) if (fisherAt(j, f / 30).z !== fisherAt(j, 0).z) return f;
    return Infinity;
  });
  for (let j = 0; j < SPOTS_Z.length - 1; j++) assert.ok(firstMove[j + 1] < firstMove[j], `fisher ${j + 1} should leave before ${j}`);
  const litAt = SPOTS_Z.map((_, j) => {
    for (let f = 0; f < FRAMES; f++) if (stateAt(f).spots[j].lit > 0) return f;
    return Infinity;
  });
  for (let j = 0; j < SPOTS_Z.length - 1; j++) assert.ok(litAt[j + 1] < litAt[j], 'spots light from far to near');
  let vmax = 0;
  for (let f = 1; f < FRAMES; f++) {
    for (let j = 0; j < SPOTS_Z.length; j++) {
      const v = Math.abs(fisherAt(j, f / 30).z - fisherAt(j, (f - 1) / 30).z) * 30;
      vmax = Math.max(vmax, v);
      if (j < SPOTS_Z.length - 1) assert.ok(fisherAt(j, f / 30).z - fisherAt(j + 1, f / 30).z >= 0.5, `fishers ${j}/${j + 1} too close at ${f}`);
    }
  }
  assert.ok(vmax <= 3 && vmax >= 1.2, `walk peak ${vmax.toFixed(2)} m/s`);
  for (let j = 0; j < SPOTS_Z.length; j++) assert.ok(Math.abs(fisherAt(j, 10).z - SPOTS_Z[j]) < 1e-9, 'everyone ends on their spot');
});

test('箱子一手传一手，每帧移动不超过 0.2 米，十秒内全部归位', () => {
  const hop = stateAt(0).params.hopSec;
  for (let n = 0; n < FILL_ORDER.length; n++) {
    for (let f = 1; f < FRAMES; f++) {
      const d = dist3(crateAt(n, f / 30, hop), crateAt(n, (f - 1) / 30, hop));
      assert.ok(d <= 0.2, `crate ${n} jumps ${d.toFixed(3)} m at frame ${f}`);
    }
    assert.equal(crateAt(n, (FRAMES - 1) / 30, hop).phase, 'placed');
  }
});

test('织格：新箱和旧箱在每一列上下错开，滚动路线不穿过已占的格', () => {
  const key = ([c, r]) => `${c}/${r}`;
  const old = new Set(OLD_SLOTS.map(key));
  for (const s of FILL_ORDER) assert.ok(!old.has(key(s)), `slot ${key(s)} already taken`);
  const cols = new Map();
  for (const [c, r] of [...OLD_SLOTS, ...FILL_ORDER]) cols.set(c, [...(cols.get(c) ?? []), r]);
  for (const rows of cols.values()) assert.deepEqual([...rows].sort(), [-1, 1]);
  // 相邻列的新箱在相反一排：棋盘格。
  for (let i = 1; i < FILL_ORDER.length; i++) assert.equal(FILL_ORDER[i][1], -FILL_ORDER[i - 1][1]);
  const centre = ([c, r]) => [SLOT_COLS[c], SHED.laneZ + r * ROW_OFFSET];
  FILL_ORDER.forEach((own, n) => {
    const busy = [...OLD_SLOTS, ...FILL_ORDER.slice(0, n)].map(centre);
    const pts = rollPath(n);
    for (let i = 1; i < pts.length; i++) {
      for (let k = 0; k <= 40; k++) {
        const x = pts[i - 1][0] + ((pts[i][0] - pts[i - 1][0]) * k) / 40;
        const z = pts[i - 1][1] + ((pts[i][1] - pts[i - 1][1]) * k) / 40;
        for (const [bx, bz] of busy) assert.ok(Math.abs(x - bx) >= CRATE.sx || Math.abs(z - bz) >= CRATE.sz, `crate ${n} rolls through a filled slot`);
      }
    }
    assert.deepEqual(pts[pts.length - 1], centre(own));
  });
  assert.ok(SHED.doorX[0] < LINE_X && LINE_X < SHED.doorX[1], 'the line enters through the door gap');
});

test('棚顶盖板绕远边翻过去以后纸面朝上，然后滑走淡出', () => {
  const closed = lidCorners(lidAt(0));
  assert.ok(closed['010'][1] > closed['000'][1], 'closed: top above bottom');
  const flipped = lidAt(evalMod.CUES.lidFlip[1]);
  assert.ok(Math.abs(flipped.angle - Math.PI) < 1e-9);
  const v = lidCorners(flipped);
  assert.ok(v['000'][1] > v['010'][1], 'after the flip the paper side faces up');
  assert.ok(v['000'][0] < SHED.x0, 'it lands on the far side, away from the camera');
  assert.equal(lidAt(10).alpha, 0);
});

test('地上的字按 charStep 一个接一个落下，在安全边距内停够读字时间', () => {
  for (const step of [0.14, 0.2]) {
    const st = (f) => stateAt(f, { charStep: step });
    const firstLanding = PHRASES.rule.chars.map((_, i) => {
      for (let f = 0; f < FRAMES; f++) if (st(f).rule.land[i] > 0) return f / 30;
      return Infinity;
    });
    for (let i = 1; i < firstLanding.length; i++) assert.ok(Math.abs(firstLanding[i] - firstLanding[i - 1] - step) <= 1 / 30 + 1e-9);
  }
  for (const key of ['title', 'rule']) {
    const box = phraseWorldBox(key);
    const corners = [[box.x0, box.z0], [box.x0, box.z1], [box.x1, box.z0], [box.x1, box.z1]];
    let run = 0;
    let best = 0;
    for (let f = 0; f < FRAMES; f++) {
      const s = stateAt(f);
      const ph = s[key];
      const ok = ph.land.every((p) => p >= 1) && ph.fade >= 1 && corners.every(([x, z]) => {
        const [sx, sy] = screenOf(s, W, H, x, 0, z);
        return sx >= 0.05 * W && sx <= 0.95 * W && sy >= 0.05 * H && sy <= 0.95 * H;
      });
      run = ok ? run + 1 : 0;
      best = Math.max(best, run);
    }
    const need = PHRASES[key].chars.length / 4.5 + 1.5;
    assert.ok(best / 30 >= need, `${key} readable for ${(best / 30).toFixed(2)} s, needs ${need.toFixed(2)} s`);
  }
});

test('字是卡里画好的衬线笔画：笔数正确，不用字体', () => {
  const strokes = { 北: 5, 冥: 10, 只: 5, 传: 6, 不: 4, 走: 7 };
  for (const [ch, n] of Object.entries(strokes)) {
    assert.equal(TYPE_GLYPHS[ch].length, n, `${ch} stroke count`);
    for (const poly of glyphPolys(ch)) for (const [u, v] of poly) assert.ok(u > -0.5 && u < 10.6 && v > -0.5 && v < 10.6);
  }
  for (const key of Object.keys(PHRASES)) for (const [ch] of PHRASES[key].chars) assert.ok(TYPE_GLYPHS[ch], `${ch} has no drawn glyph`);
  for (const f of ['comp.mjs', 'evaluate.mjs']) {
    const src = fs.readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');
    assert.equal(/fillText|strokeText|\.font\b|FontFace/.test(src), false, `${f} must not use fonts`);
  }
});

test('画单从远到近：海和地面先画，棚顶盖板最后画，人按落地位置排', () => {
  const st = stateAt(Math.round(3.6 * 30));
  const list = buildPage(st, W, H);
  assert.equal(list[0].tag, 'sea');
  const lastLid = list.map((it) => it.tag).lastIndexOf('lid');
  assert.equal(lastLid, list.length - 1, 'lid is painted last while it flips');
  const firstPerson = list.findIndex((it) => it.tag === 'person');
  const lastGround = list.map((it) => it.tag).lastIndexOf('ground');
  assert.ok(lastGround < firstPerson, 'people stand on top of the floor');
  // 渔人在一条线上，越近（z 越大）越后画。
  const order = [...st.fishers].sort((a, b) => a.x + a.z - (b.x + b.z)).map((f) => f.j);
  assert.deepEqual(order, [4, 3, 2, 1, 0]);
});

test('像素滤镜把任意画面收成几档平涂色', () => {
  const h = compMod.create({}, {});
  h.apply(150, 0);
  const img = makeTestPatternRgba(96, 54);
  const out = h.object.process(img, [96, 54]);
  const colours = (buf) => {
    const s = new Set();
    for (let i = 0; i < buf.length; i += 4) s.add((buf[i] << 16) | (buf[i + 1] << 8) | buf[i + 2]);
    return s.size;
  };
  assert.ok(colours(img) > 200);
  assert.ok(colours(out) <= 72, `filter left ${colours(out)} colours`);
  assert.equal(h.object.applyPostToCanvas, false, 'renderCanvas already paints the page; the host must not filter it again');
});
