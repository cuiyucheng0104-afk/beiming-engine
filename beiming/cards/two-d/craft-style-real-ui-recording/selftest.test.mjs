import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { spritePx: 8, whipBlur: 0.5, breathAmp: 0.15, kunColor: '#b5332a', accentColor: '#2a7f62' },
  invalidParams: { spritePx: 40 },
  frames: [0, 96, 192],
});

const ctx = makeTestCtx(4407, 'real-ui-recording');
const FPS = evalMod.NATIVE_FPS;
const N = evalMod.DURATION_SEC * FPS;
const STATES = Array.from({ length: N }, (_, f) => evalMod.evaluate(ctx, {}, f, 0).styleState);
const at = (sec) => STATES[Math.min(N - 1, Math.round(sec * FPS))];
const overlaps = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

function kunBox(s) {
  const cells = evalMod.kunCells(s.kun, s.cam);
  if (!cells.length) return null;
  return {
    x0: Math.min(...cells.map((c) => c.x)),
    y0: Math.min(...cells.map((c) => c.y)),
    x1: Math.max(...cells.map((c) => c.x + c.w)),
    y1: Math.max(...cells.map((c) => c.y + c.h)),
  };
}

test('real-ui-recording: every string on screen is covered by the repo font subset its face uses', () => {
  const files = { NotoSansSC: 'NotoSansSC-var.woff2', MaShanZheng: 'MaShanZheng-400.woff2', Barlow: 'Barlow-500.woff2' };
  const cmaps = Object.fromEntries(Object.entries(files).map(([family, file]) => [
    family, fontInfo(readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap,
  ]));
  for (const [key, spec] of Object.entries(evalMod.LETTERING)) {
    const face = compMod.FACES[spec.face];
    assert.ok(face, `${key}: unknown face ${spec.face}`);
    if (face.family === 'Barlow') assert.ok([300, 400, 500].includes(face.weight), `Barlow ${face.weight} has no subset file`);
    for (const ch of spec.text) {
      assert.ok(cmaps[face.family].has(ch.codePointAt(0)),
        `${key}: "${ch}" is not in fonts/${files[face.family]}; reword with covered characters or draw the glyph in code`);
    }
  }
  for (const s of STATES) assert.ok(evalMod.LETTERING[s.ui.etaKey], `badge text ${s.ui.etaKey} has no lettering entry`);
});

test('real-ui-recording: text is only set through the lettering table (no free strings, no fallback faces)', () => {
  const src = readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  assert.equal((src.match(/\.fillText\(/g) ?? []).length, 1, 'only letter() may call fillText; add a LETTERING entry instead');
  assert.ok(!/\.strokeText\(/.test(src), 'no strokeText: set text through letter()');
  assert.ok(!/sans-serif|\bserif\b|monospace|system-ui/.test(src), 'no generic font fallbacks: a missing glyph must fail the coverage test');
});

test('real-ui-recording: gravity is the top edge of a live UI element (stand, walk, ride), and the Kun is airborne only in jumps', () => {
  let grounded = 0;
  for (const s of STATES) {
    const k = s.kun;
    if (!k.shown || k.mode === 'emerge') continue;
    if (k.mode === 'jump') {
      assert.ok(evalMod.JUMPS.some((j) => s.t >= j.t0 && s.t < j.t1), `frame ${s.frame}: airborne outside a jump`);
      continue;
    }
    const el = evalMod.elementsAt(s.t)[k.on];
    assert.ok(el, `frame ${s.frame}: stands on "${k.on}", which is not in this frame's layout`);
    assert.equal(k.y, el.y0, `frame ${s.frame}: feet at ${k.y}, top edge of ${k.on} at ${el.y0}`);
    assert.ok(k.x >= el.x0 - k.cell / 2 && k.x <= el.x1 + k.cell / 2, `frame ${s.frame}: feet off the end of ${k.on}`);
    grounded++;
  }
  assert.ok(grounded > N * 0.6, `the Kun should mostly be standing on UI (${grounded} of ${N} frames)`);
});

test('real-ui-recording: the Kun is drawn on whole screen pixels, one cell size per frame, and steps on a half-cell grid', () => {
  for (const s of STATES) {
    const cells = evalMod.kunCells(s.kun, s.cam);
    if (!cells.length) continue;
    for (const c of cells) {
      assert.ok([c.x, c.y, c.w, c.h].every(Number.isInteger), `frame ${s.frame}: sprite cell off the pixel grid`);
      assert.equal(c.w, cells[0].w);
      assert.equal(c.h, cells[0].h);
    }
    if (s.kun.mode !== 'emerge') {
      const half = s.kun.cell / 2;
      assert.ok(Math.abs(s.kun.x / half - Math.round(s.kun.x / half)) < 1e-9, `frame ${s.frame}: x not snapped to half cells`);
    }
  }
  const zoomed = at(6.6);
  assert.ok(evalMod.kunCells(zoomed.kun, zoomed.cam)[0].w >= 13, 'the sprite scales with the camera (chunky when pushed in)');
});

test('real-ui-recording: the camera never zooms below 1 or shows past the monitor; it cuts once, under the wipe', () => {
  const [W, H] = evalMod.SCREEN;
  let jumps = 0;
  for (let i = 0; i < N; i++) {
    const { cam } = STATES[i];
    assert.ok(cam.z >= 1, `frame ${i}: zoom ${cam.z}`);
    assert.ok(cam.view.x0 >= -1e-6 && cam.view.y0 >= -1e-6 && cam.view.x1 <= W + 1e-6 && cam.view.y1 <= H + 1e-6, `frame ${i}: view leaves the screen`);
    if (i > 0) {
      const a = STATES[i - 1].cam;
      if (Math.hypot(cam.x - a.x, cam.y - a.y) * cam.z > 400 || Math.abs(Math.log(cam.z / a.z)) > 0.25) {
        jumps++;
        const w = STATES[i].hud.wipe;
        assert.ok(w, `frame ${i}: camera jumps outside the wipe`);
        for (let r = 0; r < evalMod.WIPE_ROWS; r++) {
          for (let c = 0; c < evalMod.WIPE_COLS; c++) assert.equal(evalMod.wipeCell(w.p, c, r), 1, `frame ${i}: block ${c},${r} open at the cut`);
        }
      }
    }
  }
  assert.equal(jumps, 1, 'exactly one cut');
});

test('real-ui-recording: motion blur only on the whip; pushes, pulls and drifts stay sharp', () => {
  const [w0, w1] = evalMod.CUES.whip;
  let peak = 0;
  for (const s of STATES) {
    if (s.smear.len > 0) assert.ok(s.t >= w0 && s.t <= w1 + 1 / FPS, `frame ${s.frame}: smear ${s.smear.len.toFixed(1)} outside the whip`);
    if (s.t >= w0 && s.t <= w1) peak = Math.max(peak, s.smear.len);
  }
  assert.ok(peak >= 20, `the whip must smear (peak ${peak.toFixed(1)} px)`);
  const soft = evalMod.evaluate(ctx, { whipBlur: 0.5 }, Math.round(5.18 * FPS), 0).styleState.smear.len;
  assert.ok(soft < at(5.18).smear.len, 'whipBlur scales the smear');
});

test('real-ui-recording: information layers are never covered by the Kun, and captions never sit under it', () => {
  for (const s of STATES) {
    const b = kunBox(s);
    if (!b) continue;
    if (s.hud.caption && s.hud.caption.op > 0.01) assert.ok(!overlaps(b, evalMod.HUD.caption), `frame ${s.frame}: Kun under the caption`);
    if (s.hud.chapter && s.hud.chapter.op > 0.01) assert.ok(!overlaps(b, evalMod.HUD.chapter), `frame ${s.frame}: Kun over the chapter pill`);
    if (s.hud.tag) assert.ok(!overlaps(b, evalMod.HUD.tag), `frame ${s.frame}: Kun over the time-lapse tag`);
  }
});

test('real-ui-recording: the cursor (the user) eases between targets and never teleports while visible', () => {
  let prev = null;
  for (const s of STATES) {
    const c = s.cursor;
    if (c.op <= 0) { prev = null; continue; }
    const z = s.cam.z, sx = (c.x - s.cam.x) * z + 640, sy = (c.y - s.cam.y) * z + 360;
    if (prev) assert.ok(Math.hypot(sx - prev[0], sy - prev[1]) <= 160, `frame ${s.frame}: cursor jumps ${Math.hypot(sx - prev[0], sy - prev[1]).toFixed(0)} px`);
    prev = [sx, sy];
  }
});

test('real-ui-recording: cause and effect lands on the frame of the action', () => {
  const { CUES, UI } = evalMod;
  const fClick = Math.ceil(CUES.cursorClick2 * FPS);
  assert.equal(STATES[fClick - 1].ui.remindOn, false);
  assert.equal(STATES[fClick].ui.remindOn, true, 'the reminder turns on with the click');
  const c = STATES[fClick].cursor;
  assert.ok(c.x > UI.remind.x0 && c.x < UI.remind.x1 && c.y > UI.remind.y0 && c.y < UI.remind.y1, 'the click lands inside the button');
  const fSearch = Math.ceil(CUES.cursorClick1 * FPS);
  assert.equal(STATES[fSearch - 1].ui.focused, false);
  assert.equal(STATES[fSearch].ui.focused, true, 'the search field focuses on the click');
  const fStomp = Math.ceil(CUES.stomp * FPS);
  assert.equal(STATES[fStomp - 1].theme.dark, 0);
  assert.equal(STATES[fStomp].kun.on, 'toggle', 'the Kun is standing on the night switch when night begins');
  assert.equal(STATES[fStomp].ui.night, true);
  for (const s of STATES) {
    if (s.kun.mode === 'walk' && s.kun.read) assert.equal(s.ui.readingRow, Number(s.kun.on.slice(3)), `frame ${s.frame}: the row being read is the row under the Kun`);
  }
  assert.equal(at(CUES.select + 0.05).ui.selected, evalMod.CHOSEN.row);
  assert.equal(at(CUES.enter - 0.05).ui.typed, 3, 'the whole query is typed before Enter');
});

test('real-ui-recording: night spreads from the switch it was stomped on until the whole screen is dark', () => {
  let r = -1;
  for (const s of STATES) {
    assert.ok(s.theme.radius >= r - 1e-9, `frame ${s.frame}: night circle shrinks`);
    r = s.theme.radius;
  }
  const [cx, cy] = at(9).theme.center;
  assert.ok(cx > evalMod.UI.toggle.x0 && cx < evalMod.UI.toggle.x1 && cy > evalMod.UI.toggle.y0 && cy < evalMod.UI.toggle.y1);
  for (const sec of [9, 9.5, 9.95]) {
    const s = at(sec), v = s.cam.view;
    for (const [x, y] of [[v.x0, v.y0], [v.x1, v.y0], [v.x0, v.y1], [v.x1, v.y1]]) {
      assert.ok(Math.hypot(x - cx, y - cy) <= s.theme.radius, `at ${sec}s a corner of the view is still in daylight`);
    }
  }
});

test('real-ui-recording: route figures are measured on one chart scale; the Kun picks the shortest; the badge counts down by distance', () => {
  for (const r of evalMod.ROUTES) {
    assert.equal(r.km, Math.round(evalMod.polyLength(r.pts) / evalMod.PX_PER_KM));
    assert.equal(r.minutes, Math.round((r.km / evalMod.SPEED_KMH) * 60));
    assert.equal(evalMod.LETTERING[`row${r.row}Km`].text, `${r.km}km`);
  }
  assert.ok(evalMod.ROUTES.every((r) => r.lenPx >= evalMod.CHOSEN.lenPx));
  assert.equal(new Set(evalMod.ROUTES.map((r) => r.km)).size, 3, 'three distinct distances');
  let m = Infinity;
  for (const s of STATES) {
    assert.ok(s.ui.minutes <= m, `frame ${s.frame}: minutes go up`);
    m = s.ui.minutes;
  }
  assert.equal(at(7).ui.minutes, evalMod.CHOSEN.minutes);
  assert.ok(at(9.95).ui.minutes < evalMod.CHOSEN.minutes, 'the boat sails home at the end');
});

test('real-ui-recording: jumps peak exactly the asked height above the higher end, and land on the beat where scored', () => {
  for (const [ay, by, h] of [[63, 425, 20], [262, 616, 24], [140, 63, 0], [300, 300, 30]]) {
    const c = evalMod.arcDepth(ay, by, h);
    let top = Infinity;
    for (let i = 0; i <= 2000; i++) {
      const k = i / 2000;
      top = Math.min(top, ay + (by - ay) * k - 4 * c * k * (1 - k));
    }
    assert.ok(Math.abs(top - (Math.min(ay, by) - h)) < 0.05, `apex ${top.toFixed(2)} for ${ay}->${by} h=${h}`);
  }
  for (const land of [1.25, 6.25, evalMod.CUES.stomp]) {
    assert.ok(evalMod.JUMPS.some((j) => Math.abs(j.t1 - land) < 1e-9), `a jump lands at ${land}s`);
    assert.ok(Math.abs(land / evalMod.BEAT - Math.round(land / evalMod.BEAT)) < 1e-9 || Math.abs((land / evalMod.BEAT) * 2 - Math.round((land / evalMod.BEAT) * 2)) < 1e-9, `${land}s sits on the beat grid`);
  }
});

test('real-ui-recording: the window filter keeps the picture, frames it on wallpaper and puts a crisp Kun on the title bar', () => {
  const W = 320, H = 180;
  const grey = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < grey.length; i += 4) { grey[i] = 90; grey[i + 1] = 100; grey[i + 2] = 110; grey[i + 3] = 255; }
  const h = compMod.create(ctx, {});
  h.apply(10, 0);
  const out = h.object.process(grey, [W, H]);
  const px = (x, y) => Array.from(out.slice((y * W + x) * 4, (y * W + x) * 4 + 3));
  assert.deepEqual(px(W >> 1, Math.round(H * 0.6)), [90, 100, 110], 'the picture survives inside the window');
  assert.notDeepEqual(px(2, 2), [90, 100, 110], 'wallpaper around the window');
  const kun = parseHexColor('#e8452c');
  const top = Math.round(H * 0.17);
  let hits = 0;
  for (let y = 0; y < top; y++) for (let x = 0; x < W; x++) if (px(x, y).every((v, i) => v === kun[i])) hits++;
  assert.ok(hits >= 20, `the Kun stands above the title bar in its exact colour (${hits} px)`);
  h.dispose();
});
