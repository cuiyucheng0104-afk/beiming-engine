import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'shading.craft-style-leaded-pane-jewel';
const FPS = evalMod.NATIVE_FPS;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: {
    groundColor: '#3A2F8A', hotColor: '#C2552A', leadWidth: 1.8, sunGain: 1.5,
    figureStepFps: 12, shaftStrength: 1.6, weathering: 0.3,
  },
  invalidParams: { leadWidth: 9 },
  frames: [0, 96, 192],
});

const at = (f, params = {}) => evalMod.evaluate(makeTestCtx(), params, f, 0).styleState;
const atT = (t, params = {}) => at(Math.round(t * FPS), params);
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

test(`${ID}: a lead only shows where the front-most piece has an edge; leads of pieces hidden behind never show through`, () => {
  const st = atT(2.0);
  const scenes = compMod.buildPanes(st);
  const scene = scenes[0];
  const bare = { pieces: [], quarry: scene.quarry };
  const lw = st.params.leadWidth;
  const body = st.figures.one.pieces[evalMod.creatureIndex('body')];
  const c = Math.cos(body.rot);
  const s = Math.sin(body.rot);
  // 在鲲身片里取点：凡是离身片和压在它前面各片的边都还有距离的点，底下菱格的铅条再密也一条看不见。
  // 左窗里会动的青色片只有鲲身一片。
  const bodyPiece = scene.pieces.find((pc) => pc.moving && pc.glass === compMod.GLASS.teal);
  let checked = 0;
  let latticeUnder = 0;
  for (let lx = -12; lx <= 4; lx += 0.5) {
    for (let ly = -8; ly <= 8; ly += 0.5) {
      const u = body.cx + body.scale * (c * lx - s * ly);
      const v = body.cy + body.scale * (s * lx + c * ly);
      const depth = -compMod.lancetSd(u, v);
      let clear = true;
      let owner = null;
      for (const pc of scene.pieces) {
        const d = pc.sd(u, v);
        if (Math.abs(d) - pc.lead < 0.4) clear = false;
        if (d < 0) { owner = pc; break; }
      }
      if (owner !== bodyPiece || !clear) continue;
      checked++;
      if (compMod.paneHit(bare, u, v, depth, lw, 0.1) < 0) latticeUnder++;
      const leadFull = compMod.paneHit(scene, u, v, depth, lw, 0.1);
      assert.ok(leadFull > 0, `no lead inside the kun body at local (${lx}, ${ly}): ${leadFull.toFixed(2)}`);
    }
  }
  assert.ok(checked > 40, `enough clear body samples (${checked})`);
  assert.ok(latticeUnder > checked * 0.08, `the quarry lattice would have leads under the body (${latticeUnder}/${checked})`);

  // 从鲲身中心往外走到背景：一路上必须跨过一条铅条（身片的外轮廓）。
  let crossed = false;
  for (let k = 0; k <= 60; k++) {
    const ly = -k * 0.25;
    const u = body.cx + body.scale * (-s * ly);
    const v = body.cy + body.scale * (c * ly);
    if (compMod.paneHit(scene, u, v, -compMod.lancetSd(u, v), lw, 0.1) < 0) crossed = true;
  }
  assert.ok(crossed, 'walking out of the body crosses its outline lead');
});

test(`${ID}: only the pane in the sun band glows in jewel colour; the others stay faintly readable`, () => {
  const W = 640;
  const H = 360;
  for (const [t, lit] of [[2.0, 0], [5.4, 1], [9.1, 2]]) {
    const st = atT(t);
    assert.ok(st.cover[lit] > 0.9, `t=${t}: pane ${lit} is in the band (${st.cover[lit].toFixed(2)})`);
    for (let i = 0; i < 3; i++) if (i !== lit) assert.ok(st.cover[i] < 0.05, `t=${t}: pane ${i} is out of the band`);
  }
  // 远景：三扇窗都在画面里，量各窗窗心一块的平均亮度。
  const st = atT(9.1);
  const px = compMod.renderFrame(st, W, H);
  const sPix = (st.cam.s * H) / 720;
  const meanIn = (i) => {
    let sum = 0;
    let n = 0;
    let deep = 0;
    for (let v = -100; v <= 60; v += 2) {
      for (let u = -36; u <= 36; u += 2) {
        const x = Math.round((evalMod.PANE_X[i] + u - st.cam.x) * sPix + W / 2);
        const y = Math.round((v - st.cam.y) * sPix + H / 2);
        const o = (y * W + x) * 4;
        sum += luma(px[o], px[o + 1], px[o + 2]);
        if (px[o + 2] > px[o] + 30 && px[o + 2] > px[o + 1] + 20) deep++;
        n++;
      }
    }
    return { mean: sum / n, deep: deep / n };
  };
  const lit = meanIn(2);
  const unlit = meanIn(0);
  assert.ok(lit.mean > unlit.mean * 2.5, `lit pane ${lit.mean.toFixed(1)} vs unlit ${unlit.mean.toFixed(1)}`);
  assert.ok(unlit.mean > 6, `the unlit pane is still faintly there (${unlit.mean.toFixed(1)})`);
  assert.ok(lit.deep > 0.3, `the lit pane keeps a saturated blue ground (${(lit.deep * 100).toFixed(0)}% of samples)`);
  // 石墙远处比亮窗暗得多。
  const o = (8 * W + 8) * 4;
  assert.ok(luma(px[o], px[o + 1], px[o + 2]) < lit.mean * 0.25, 'the corner stone stays dark');
});

test(`${ID}: the tone map keeps the hue of saturated glass and only bleaches the very brightest sun`, () => {
  const [r, g, b] = compMod.toneMap(0.08, 0.16, 2.0);
  assert.ok(b < 1 && b > 0.8, `deep blue stays below white (${b.toFixed(3)})`);
  assert.ok(Math.abs(r / b - 0.04) < 0.01 && Math.abs(g / b - 0.08) < 0.01, 'channel ratios are kept');
  const hot = compMod.toneMap(12, 9, 4);
  assert.ok(hot[2] > 0.9, `the sun disc goes to white (${hot.map((v) => v.toFixed(2)).join(', ')})`);
  for (let m = 0.1; m < 20; m *= 1.3) {
    const a = compMod.toneMap(m, m, m)[0];
    const bb = compMod.toneMap(m * 1.3, m * 1.3, m * 1.3)[0];
    assert.ok(bb >= a && bb <= 1, 'monotone and bounded');
  }
});

test(`${ID}: figures step at the figure rate and freeze once the light has left; light and camera move every frame`, () => {
  const step = Math.round(FPS / evalMod.evaluate(makeTestCtx(), {}, 0, 0).styleState.params.figureStepFps);
  assert.equal(step, 3, '8 fps figures on a 24 fps film hold each pose 3 frames');
  const f0 = Math.ceil(1.0 * 8) * 3; // 1.0 s 处一个台阶的起点
  const a = at(f0);
  const b = at(f0 + 1);
  const c = at(f0 + step);
  assert.deepEqual(b.figures.one, a.figures.one, 'pose holds within a step');
  assert.notDeepEqual(c.figures.one, a.figures.one, 'pose changes on the next step');
  assert.notDeepEqual(b.cam, a.cam, 'camera moves on every frame');
  assert.notDeepEqual(b.sun, a.sun, 'light moves on every frame');

  // 左窗：光走以后冻住；右窗：光来以前停在开头。
  assert.deepEqual(atT(3.0).figures.one, atT(9.5).figures.one, 'pane I is frozen after the band leaves');
  assert.deepEqual(atT(1.0).figures.three, atT(7.4).figures.three, 'pane III holds its first pose until lit');
  assert.deepEqual(atT(0.2).figures.one, atT(0.6).figures.one, 'nothing moves before the first light');
});

test(`${ID}: re-leading slides three groups in order, one beat each, lands exactly on the peng, with a weld spark per group`, () => {
  const order = (t) => atT(t).figures.two.progress;
  const p1 = order(5.3);
  assert.ok(p1[0] > 0 && p1[0] < 1 && p1[1] === 0 && p1[2] === 0, `first beat: ${p1}`);
  const p2 = order(5.95);
  assert.ok(p2[0] === 1 && p2[1] > 0 && p2[1] < 1 && p2[2] === 0, `second beat: ${p2}`);
  const p3 = order(6.55);
  assert.ok(p3[0] === 1 && p3[1] === 1 && p3[2] > 0 && p3[2] < 1, `third beat: ${p3}`);
  for (const r of evalMod.RELEAD) assert.ok(Math.abs(r.to - r.from - evalMod.BEAT) < 1e-9, 'each group takes one beat');

  const done = atT(7.0).figures.two.pieces;
  const peng = evalMod.pengPieces(evalMod.PENG_REST, 0);
  for (let i = 0; i < peng.length; i++) {
    for (const k of ['cx', 'cy', 'rot', 'scale']) assert.ok(Math.abs(done[i][k] - peng[i][k]) < 1e-9, `${evalMod.CREATURE[i].id}.${k} lands exactly`);
  }
  // 焊花：每组到位那一帧起亮，WELD_LIFE 后灭。
  for (const w of evalMod.WELDS) {
    const before = at(Math.floor(w.t * FPS) - 1).welds.find((x) => x.t === w.t).glow;
    const on = at(Math.ceil(w.t * FPS)).welds.find((x) => x.t === w.t).glow;
    const after = at(Math.ceil((w.t + evalMod.WELD_LIFE) * FPS) + 1).welds.find((x) => x.t === w.t).glow;
    assert.ok(before === 0 && on > 0.5 && after === 0, `weld at ${w.t}: ${before} ${on} ${after}`);
  }
  // 裂纹：先白光沿线跑出，随后变成新铅条留下。
  const crack = atT(evalMod.CRACK.at + 0.1).crack;
  assert.ok(crack.reach > 0.3 && crack.reach < 1 && crack.glow > 0.4);
  const later = atT(6.0).crack;
  assert.ok(later.reach === 1 && later.glow === 0 && later.mend === 1);
});

test(`${ID}: the floor patch is the window turned upside down, and the low dusk sun throws it longer than noon`, () => {
  const noon = evalMod.sunAt(5.0);
  const dusk = evalMod.sunAt(9.1);
  const span = (sun) => {
    const top = compMod.windowToFloor(evalMod.PANE_X[1], evalMod.PANE_APEX, sun)[1];
    const bottom = compMod.windowToFloor(evalMod.PANE_X[1], evalMod.PANE.sill, sun)[1];
    return { top, bottom };
  };
  for (const sun of [noon, dusk]) {
    const { top, bottom } = span(sun);
    assert.ok(top > bottom && bottom > evalMod.FLOOR_Y, 'the window top lands further from the wall (lower on screen) than its sill');
    // 正反两个映射互逆。
    const [xw, yw] = compMod.floorToWindow(...compMod.windowToFloor(20, -40, sun), sun);
    assert.ok(Math.abs(xw - 20) < 1e-6 && Math.abs(yw + 40) < 1e-6, 'floor mapping round-trips');
  }
  const n = span(noon);
  const d = span(dusk);
  assert.ok(d.top - d.bottom > (n.top - n.bottom) * 1.5, `dusk patch ${(d.top - d.bottom).toFixed(1)} vs noon ${(n.top - n.bottom).toFixed(1)}`);
});

test(`${ID}: light shafts are empty at the glass, strongest partway, and fade toward the floor`, () => {
  assert.equal(compMod.shaftProfile(0), 0);
  const peak = compMod.shaftProfile(0.42);
  assert.ok(peak > 0.95);
  assert.ok(compMod.shaftProfile(0.1) < peak && compMod.shaftProfile(1) < peak * 0.6 && compMod.shaftProfile(1) > 0);
});

test(`${ID}: process() turns any picture into leaded glass: dark leads where colours meet, lit only where the band is`, () => {
  const W = 120;
  const H = 72;
  const img = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      img.set(x < 60 ? [40, 60, 170, 255] : [190, 30, 40, 255], i);
    }
  }
  const h = compMod.create(makeTestCtx(), {});
  h.apply(Math.round(5.0 * FPS), 0);
  const out = h.object.process(img, [W, H]);
  const L = (x, y) => luma(out[(y * W + x) * 4], out[(y * W + x) * 4 + 1], out[(y * W + x) * 4 + 2]);
  let seam = 0;
  let body = 0;
  for (let y = 10; y < H - 10; y++) {
    seam += Math.min(L(59, y), L(60, y));
    body += Math.max(L(50, y), L(52, y), L(54, y), L(66, y), L(68, y), L(70, y));
  }
  assert.ok(seam < body * 0.35, `the colour seam is a dark lead (${(seam / (H - 20)).toFixed(1)} vs ${(body / (H - 20)).toFixed(1)})`);
  const blue = (y) => out[(y * W + 52) * 4 + 2] - out[(y * W + 52) * 4];
  assert.ok([20, 30, 40].some((y) => blue(y) > 20), 'blue input stays blue glass');
  assert.equal(out[3], 255, 'alpha is passed through');
});

test(`${ID}: the wide closing shot holds all three windows, the rosette and the floor patch inside the frame`, () => {
  const st = atT(9.1);
  const halfW = 640 / st.cam.s;
  const halfH = 360 / st.cam.s;
  const inside = (x, y) => Math.abs(x - st.cam.x) < halfW && Math.abs(y - st.cam.y) < halfH;
  for (const x of evalMod.PANE_X) {
    assert.ok(inside(x - evalMod.PANE.half, evalMod.PANE_APEX) && inside(x + evalMod.PANE.half, evalMod.PANE.sill), `pane at ${x} in frame`);
  }
  assert.ok(inside(0, evalMod.ROSETTE.y - evalMod.ROSETTE.r), 'rosette in frame');
  const patchTop = compMod.windowToFloor(evalMod.PANE_X[2], evalMod.PANE_APEX, st.sun);
  const patchSill = compMod.windowToFloor(evalMod.PANE_X[2], evalMod.PANE.sill, st.sun);
  assert.ok(inside(...patchSill) && inside(...patchTop), 'the whole floor patch of the lit pane is visible');
  assert.ok(inside(evalMod.TITLE.cx, evalMod.TITLE.cy), 'the carved title is visible');
});

test(`${ID}: on-screen text only uses glyphs present in the repo font subsets`, () => {
  const mashan = fontInfo(fs.readFileSync(new URL('../../../../fonts/MaShanZheng-400.woff2', import.meta.url))).cmap;
  for (const ch of compMod.SCREEN_TEXT.title) assert.ok(mashan.has(ch.codePointAt(0)), `title glyph ${ch} missing in MaShanZheng subset`);
  const src = fs.readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  const fonts = [...src.matchAll(/(\d{3}) \d+px "([A-Za-z]+)"/g)].map((m) => m[2]);
  assert.deepEqual([...new Set(fonts)], ['MaShanZheng'], 'canvas text uses only the MaShanZheng subset, no system fallback');
});
