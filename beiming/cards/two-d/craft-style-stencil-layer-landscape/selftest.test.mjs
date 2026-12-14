import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const E = evalMod;
const C = compMod;
const ID = E.CARD_ID;
const FPS = E.NATIVE_FPS;
const TOTAL = E.DURATION_SEC * FPS;
const st = (f, params = {}) => E.evaluate(makeTestCtx(), params, f, 0).styleState;
const at = (t, params = {}) => st(Math.round(t * FPS), params);
const defaults = Object.fromEntries(Object.entries(E.PARAMS_SPEC).map(([k, p]) => [k, p.default]));
const lumaHex = (hex) => rgbLuma(...parseHexColor(hex));

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { registerPx: 5, looseDriftPx: 40, bandSteps: 9, textureAmount: 1.8, sunInk: '#C8402A' },
  invalidParams: { bandSteps: 2.5 },
  frames: [0, 96, 192],
});

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(E.PARAMS_SPEC, card.params);
});

// ---------- 字 ----------

const FONT_FILES = { MaShanZheng: 'MaShanZheng-400.woff2', NotoSansSC: 'NotoSansSC-var.woff2', Barlow: 'Barlow-500.woff2' };
const CMAPS = Object.fromEntries(Object.entries(FONT_FILES).map(([family, file]) => [
  family, fontInfo(readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap,
]));

test(`${ID}: every scripted string is inside the repo font subset of its face`, () => {
  for (const [face, text] of E.scriptStrings()) {
    const fam = C.FACES[face]?.family;
    assert.ok(fam && CMAPS[fam], `unknown face ${face}`);
    for (const ch of text) {
      assert.ok(CMAPS[fam].has(ch.codePointAt(0)), `"${ch}" in "${text}" is not in fonts/${FONT_FILES[fam]}: reword or draw it in code`);
    }
  }
});

/** 只记录写字调用的假画布，其余绘图调用空转；读像素返回全零。 */
function recordingCtx(log) {
  const store = { font: '10px x' };
  const base = {
    measureText(text) {
      const m = /(\d+)px/.exec(store.font);
      return { width: Array.from(String(text)).length * (m ? Number(m[1]) : 10) };
    },
    fillText(text) { log.push([store.font, String(text)]); },
    strokeText(text) { log.push([store.font, String(text)]); },
    getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  };
  return new Proxy(base, {
    get: (target, prop) => (prop in target ? target[prop] : prop in store ? store[prop] : () => {}),
    set: (target, prop, value) => { store[prop] = value; return true; },
  });
}

test(`${ID}: everything typeset over the film names exactly one repo family and stays inside its subset`, () => {
  const log = [];
  const h = C.create(makeTestCtx(), {});
  for (let f = 0; f < TOTAL; f += 6) {
    h.apply(f, 0);
    h.object.renderCanvas(recordingCtx(log), [160, 90], st(f));
  }
  h.dispose();
  const drawn = log.map(([, t]) => t).join('');
  for (const [, want] of E.scriptStrings()) {
    for (const ch of want) assert.ok(drawn.includes(ch), `"${ch}" of "${want}" never reached the screen`);
  }
  for (const [font, text] of log) {
    const fam = /"([^"]+)"/.exec(font)?.[1];
    assert.ok(fam && !font.includes(','), `font "${font}" must name one repo family with no fallback stack`);
    assert.ok(CMAPS[fam], `family ${fam} is not a repo subset`);
    for (const ch of text) assert.ok(CMAPS[fam].has(ch.codePointAt(0)), `"${ch}" drawn with ${fam} is outside its subset`);
  }
});

// ---------- 一刮一色 ----------

test(`${ID}: one ink per beat: every pull starts on a beat or half beat and is done inside one beat`, () => {
  const half = E.BEAT_SEC / 2;
  for (const pl of E.PLATES) {
    if (pl.at === null) continue;
    assert.ok(Math.abs(pl.at / half - Math.round(pl.at / half)) < 1e-9, `${pl.key} starts off the beat grid at ${pl.at}s`);
    assert.ok((pl.dur ?? E.PULL_SEC) <= E.BEAT_SEC, `${pl.key} pull outlasts a beat`);
  }
  const starts = E.PLATES.filter((pl) => pl.at !== null && pl.at < E.LOOSE.from).map((pl) => pl.at);
  assert.equal(new Set(starts).size, starts.length, 'never two inks in one pull before the turn');
  const accent = E.PLATES.find((pl) => pl.role === 'accent');
  const lastMain = Math.max(...E.PLATES.filter((pl) => pl.at !== null && pl.at < accent.at).map((pl) => pl.at));
  assert.equal(accent.at - lastMain, E.BEAT_SEC / 2, 'the accent ink lands half a beat after the main ink before it');
});

test(`${ID}: pulls are linear and never fade: progress only rises, and only from 0 to 1`, () => {
  for (const q of [0.1, 0.25, 0.5, 0.9]) assert.ok(Math.abs(E.pullProgress(1, 1 + E.PULL_SEC * q) - q) < 1e-12, `pull is not linear at ${q}`);
  const prev = E.PLATES.map(() => 0);
  for (let f = 0; f < TOTAL; f++) {
    const s = st(f);
    s.night.forEach((ps, i) => {
      assert.ok(ps.p >= prev[i] - 1e-12, `plate ${ps.key} went backwards at frame ${f}`);
      prev[i] = ps.p;
    });
    for (const it of s.info) assert.ok(it.p >= 0 && it.p <= 1);
  }
  assert.ok(st(0).night.every((ps, i) => E.PLATES[i].at === null || ps.p < 0.2), 'the film opens on bare paper');
  assert.ok(at(3.8).night.every((ps, i) => E.PLATES[i].key === 'band' || ps.p === 1), 'the night print is complete before the turn');
});

test(`${ID}: info items print left to right on subdivisions of the beat, after the snap`, () => {
  let lastAt = E.SNAP_SEC, lastX = -1;
  for (const it of E.INFO_ITEMS) {
    assert.ok(it.at > lastAt - 1e-9, `${it.key} must follow the band and the item before it`);
    assert.ok(it.x >= lastX, `${it.key} must not print to the left of an earlier item`);
    assert.ok(Math.abs((it.at / (E.BEAT_SEC / 4)) % 1) < 1e-9, `${it.key} must land on an eighth-note subdivision`);
    lastAt = it.at; lastX = it.x;
  }
  // reading rule: chars/12 + 1 s (at least 1.5 s) after the last item lands
  const strings = E.INFO_ITEMS.filter((it) => it.text).map((it) => ({ end: it.at + E.INFO_PULL_SEC, n: [...(it.text + (it.unit ?? ''))].length }));
  for (const s of strings) assert.ok(E.DURATION_SEC - s.end >= Math.max(1.5, s.n / 12 + 1), 'info must stay readable to the end');
  const titleEnd = E.TITLE.at + E.PULL_SEC;
  assert.ok(E.DURATION_SEC - titleEnd >= Math.max(1.5, [...E.TITLE.text].length / 12 + 1), 'the title must hold long enough');
});

// ---------- 套准 ----------

test(`${ID}: registration slips a pixel or two, floats by depth while loose, snaps to zero on the downbeat`, () => {
  const s = at(3.9);
  for (const ps of s.night) {
    const m = Math.hypot(...ps.off);
    assert.ok(m <= defaults.registerPx + 1e-9, `${ps.key} slips more than registerPx`);
  }
  assert.ok(s.night.filter((ps) => Math.hypot(...ps.off) > 0.5).length >= 6, 'most plates are visibly off register');
  const loose = at(5.6);
  const drift = (key) => {
    const i = E.PLATES.findIndex((pl) => pl.key === key);
    return Math.hypot(loose.night[i].off[0] - s.night[i].off[0], loose.night[i].off[1] - s.night[i].off[1]);
  };
  assert.ok(drift('shore') > drift('ridge') && drift('ridge') > drift('skyLow'), 'nearer plates float farther');
  assert.ok(drift('shore') > 10, 'the loose stack shows real paper gaps');
  assert.equal(st(E.SNAP_SEC * FPS - 1).snapped, false);
  const snap = st(E.SNAP_SEC * FPS);
  assert.equal(snap.looseness, 0);
  assert.ok(snap.night.every((ps) => ps.off[0] === 0 && ps.off[1] === 0), 'one hit puts every plate in perfect register');
  assert.notDeepEqual(snap.jolt, [0, 0], 'the snap jolts the sheet on its frame');
  assert.deepEqual(st(E.SNAP_SEC * FPS + 4).jolt, [0, 0]);
  assert.ok(at(7.2).night.every((ps) => ps.off[0] === 0 && ps.off[1] === 0), 'register holds until the re-ink');
  assert.ok(at(9).dawn.some((ps) => Math.hypot(...ps.off) > 0.3), 'the dawn run is a fresh pull with its own small slip');
  assert.ok(at(5.6, { looseDriftPx: 0 }).night.every((ps, i) => Math.hypot(ps.off[0] - s.night[i].off[0], ps.off[1] - s.night[i].off[1]) < 1e-9),
    'looseDriftPx 0 turns the float off');
});

test(`${ID}: the camera stays inside the print and the Kun rises only after the night print is done`, () => {
  for (let f = 0; f < TOTAL; f++) {
    const { cx, cy, s } = st(f).camera;
    assert.ok(s >= 1 - 1e-9, `frame ${f} zooms out past the print`);
    assert.ok(cx - E.ART_W / 2 / s >= -1e-6 && cx + E.ART_W / 2 / s <= E.ART_W + 1e-6, `frame ${f} leaves the print sideways`);
    assert.ok(cy - E.ART_H / 2 / s >= -1e-6 && cy + E.ART_H / 2 / s <= E.ART_H + 1e-6, `frame ${f} leaves the print vertically`);
  }
  assert.equal(at(3.9).kunRise, 0);
  assert.ok(at(5.0).kunRise > 0.5 && at(9).kunRise === 1);
  // the push keeps the whole band in frame with side margins of at least 5 %
  const cam = E.cameraAt(7.1);
  const left = cam.cx - E.ART_W / 2 / cam.s, right = cam.cx + E.ART_W / 2 / cam.s, viewW = E.ART_W / cam.s;
  assert.ok(E.BAND.x - left >= 0.05 * viewW - 1e-6 && right - (E.BAND.x + E.BAND.w) >= 0.05 * viewW - 1e-6, 'band close-up keeps 5 % side margins');
  assert.ok(E.BAND.w / E.BAND.h > 3.5 && E.BAND.w / E.BAND.h < 4.5, 'the info band is about 4:1, not a sliver');
});

test(`${ID}: one diagonal pull re-inks the same stencils for dawn; the run switches only behind the blade`, () => {
  assert.equal(at(7.25).run, 'night');
  assert.equal(at(7.25).sweep.p, 0);
  const lastInfo = Math.max(...E.INFO_ITEMS.map((it) => it.at + E.INFO_PULL_SEC));
  assert.ok(lastInfo < E.SWEEP.at, 'the band is fully printed in night inks before the re-ink');
  assert.ok(Math.abs(E.SWEEP.at + E.SWEEP.dur / 2 - 7.5) < 1e-9, 'the blade crosses mid-sheet on the beat');
  const mid = at(E.SWEEP.at + E.SWEEP.dur / 2);
  assert.ok(mid.sweep.p > 0.3 && mid.sweep.p < 0.7);
  assert.equal(at(9).run, 'dawn');
  assert.equal(at(9).sweep.p, 1);
  assert.equal(at(7.9).title.p, 0, 'the title waits for the dawn inks');
  assert.equal(at(9).title.p, 1);
});

// ---------- 色彩 ----------

test(`${ID}: values step from far (light) to near (dark), the paper is the brightest colour, text inks are chosen by contrast`, () => {
  for (const run of ['night', 'dawn']) {
    const inks = E.inksFor(run, defaults);
    assert.ok(lumaHex(inks.far) > lumaHex(inks.mid) && lumaHex(inks.mid) > lumaHex(inks.near), `${run}: far > mid > near`);
    for (const [role, hex] of Object.entries(inks)) {
      if (role !== 'paper') assert.ok(lumaHex(inks.paper) > lumaHex(hex), `${run}: paper must outshine ${role}`);
    }
    const roles = Object.keys(inks).filter((r) => r !== 'paper');
    assert.ok(roles.length <= 7, `${run}: at most six inks plus a lit-face ink`);
    const label = E.pickTextInk(inks.near, [inks.paper, inks.lit, inks.accent], inks.paper);
    assert.ok(E.contrastRatio(label, inks.near) >= 4.5, `${run}: band labels must read`);
    const key = E.pickTextInk(inks.near, [inks.paper, inks.lit, inks.accent], inks.accent);
    assert.ok(E.contrastRatio(key, inks.near) >= 3, `${run}: the key number must read`);
  }
  const dawn = E.inksFor('dawn', defaults);
  const title = E.pickTextInk(dawn.sky2, [dawn.near, dawn.accent, dawn.paper]);
  assert.ok(E.contrastRatio(title, dawn.sky2) >= 3, 'the title must stand off the sky');
  assert.equal(E.pickTextInk('#FFFFFF', ['#FFFFFF', '#000000']), '#000000', 'a fixed key never wins over contrast');
});

test(`${ID}: stepped bands thin out instead of fading`, () => {
  for (const n of [3, 6, 10]) {
    const down = C.stepStripes(100, 300, n, 'down');
    const up = C.stepStripes(100, 300, n, 'up');
    assert.equal(down.length, n);
    for (let i = 1; i < n; i++) {
      assert.ok(down[i][1] - down[i][0] < down[i - 1][1] - down[i - 1][0], 'sky stripes get thinner going down');
      assert.ok(up[i][1] - up[i][0] > up[i - 1][1] - up[i - 1][0], 'sea stripes get thicker going down');
      assert.ok(down[i][0] >= down[i - 1][1], 'stripes never overlap');
    }
    assert.ok(down[0][0] === 100 && up[n - 1][1] === 300, 'bands start and end on their bounds');
  }
});

// ---------- 像素滤镜 ----------

const TEX0 = C.printTextures(0);

function printOf(img, w, h, over = {}) {
  return C.screenPrint(img, w, h, { inks: E.inksFor('dawn', defaults), offsets: {}, bandSteps: 6, tex: TEX0, ...over });
}
/** Flat inks and paper, plus each ink with its light and dark thickness rim. */
function palette(run = 'dawn') {
  const inks = Object.values(E.inksFor(run, defaults)).map(parseHexColor);
  return inks.flatMap((c) => [c, c.map((v) => v + (255 - v) * 0.18), c.map((v) => v * 0.86)]);
}
function nearest(px, o, pal) {
  let best = Infinity;
  for (const c of pal) best = Math.min(best, Math.abs(px[o] - c[0]) + Math.abs(px[o + 1] - c[1]) + Math.abs(px[o + 2] - c[2]));
  return best;
}

test(`${ID}: the filter prints only flat inks and paper; a smooth ramp becomes stripes, not a gradient`, () => {
  const W = 200, H = 120;
  const ramp = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = Math.round((x / (W - 1)) * 255), o = (y * W + x) * 4;
    ramp[o] = v; ramp[o + 1] = v; ramp[o + 2] = v; ramp[o + 3] = 255;
  }
  const out = printOf(ramp, W, H);
  const pal = palette();
  let flat = 0;
  for (let o = 0; o < out.length; o += 4) if (nearest(out, o, pal) <= 3) flat++;
  assert.ok(flat / (W * H) > 0.9, `flat inks only (rims aside): ${(flat / (W * H)).toFixed(3)}`);
  // inside a transition some columns hold two inks alternating by row (stripes), not one in-between colour
  let striped = 0;
  for (let x = 0; x < W; x++) {
    const seen = new Set();
    for (let y = 0; y < H; y++) { const o = (y * W + x) * 4; seen.add(`${out[o]},${out[o + 1]},${out[o + 2]}`); }
    if (seen.size >= 2) striped++;
  }
  assert.ok(striped > W * 0.15, `tones between inks become stepped stripes (${striped} striped columns)`);
  const textured = printOf(ramp, W, H, { tex: C.printTextures(1) });
  assert.notDeepEqual(textured, out, 'texture amount must change the print');
});

test(`${ID}: misregistered plates leave other inks along an edge; perfect register leaves only the two`, () => {
  const W = 160, H = 90;
  const img = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = x < W / 2 ? 0 : 255, o = (y * W + x) * 4;
    img[o] = v; img[o + 1] = v; img[o + 2] = v; img[o + 3] = 255;
  }
  const inks = E.inksFor('dawn', defaults);
  const two = [parseHexColor(inks.near), parseHexColor(inks.paper)];
  const fringe = (offsets) => {
    const out = printOf(img, W, H, { offsets });
    let n = 0;
    for (let y = 0; y < H; y++) for (let x = W / 2 - 12; x < W / 2 + 12; x++) if (nearest(out, (y * W + x) * 4, two) > 40) n++;
    return n;
  };
  assert.equal(fringe({}), 0, 'in register: only the darkest ink meets the paper');
  // offsets are in 720-line design px: at 90 lines these slip the plates by 1–3 px
  const slipped = { lit: [-16, 0], sky1: [16, 0], far: [24, 0], sky2: [-8, 0], mid: [16, 0], near: [-8, 0] };
  assert.ok(fringe(slipped) > H * 2, 'out of register: lighter inks show as slivers beside the edge');
});

test(`${ID}: pinholes show only on ink, and the accent prints last over everything`, () => {
  const W = 256, H = 144;
  const out = C.screenPrint(makeTestPatternRgba(W, H), W, H, {
    inks: E.inksFor('night', defaults), offsets: {}, bandSteps: 6, tex: C.printTextures(2),
  });
  const accent = parseHexColor(defaults.moonInk);
  let acc = 0;
  for (let o = 0; o < out.length; o += 4) if (Math.abs(out[o] - accent[0]) + Math.abs(out[o + 1] - accent[1]) + Math.abs(out[o + 2] - accent[2]) < 60) acc++;
  assert.ok(acc > 100, 'the warm disc of the pattern comes out in the accent ink');
  const tex = C.printTextures(2);
  const paper = parseHexColor(defaults.paperColor);
  const blank = new Uint8ClampedArray(W * H * 4).fill(255);
  const bare = C.screenPrint(blank, W, H, { inks: E.inksFor('night', defaults), offsets: {}, bandSteps: 6, tex });
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4;
    assert.ok(Math.abs(bare[o] - paper[0]) <= 15 && Math.abs(bare[o + 2] - paper[2]) <= 15, 'white input stays paper, fibre only');
  }
  let pins = 0;
  for (let i = 0; i < tex.pin.length; i++) pins += tex.pin[i];
  assert.ok(pins > 0 && pins / tex.pin.length < 0.01, 'pinholes are sparse');
});

test(`${ID}: process() follows the run: night inks before the re-ink, dawn inks after`, () => {
  const W = 64, H = 36;
  const h = C.create(makeTestCtx(), {});
  const img = makeTestPatternRgba(W, H);
  h.apply(Math.round(5 * FPS), 0);
  const night = h.object.process(img, [W, H]);
  h.apply(Math.round(9 * FPS), 0);
  const dawn = h.object.process(img, [W, H]);
  h.dispose();
  const mean = (px) => { let s = 0; for (let o = 0; o < px.length; o += 4) s += px[o] - px[o + 2]; return s / (W * H); };
  assert.ok(mean(dawn) > mean(night) + 20, 'dawn prints warm, night prints cool');
});
