import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { brotliDecompressSync } from 'node:zlib';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const card = JSON.parse(readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
const FPS = evalMod.NATIVE_FPS;
const TOTAL = FPS * evalMod.DURATION_SEC;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { holdFrames: 3, placementJitter: 0.008, flickerAmp: 0.06, squashDepth: 0.25, stretchDepth: 0.2, focusDepth: 1.6, grainAmount: 0.08, vignette: 0.45, clayColor: '#4F9AD8' },
  invalidParams: { holdFrames: 9 },
  frames: [19, 139, 221],
});

const at = (f, params = {}) => evalMod.evaluate(makeTestCtx(), params, f, 0).styleState;
const states = Array.from({ length: TOTAL }, (_, f) => at(f));

test('shading.craft-style-plasticine-stopframe: PARAMS_SPEC equals card params', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test('plasticine: 12 drawings per second, nothing changes inside a drawing', () => {
  for (let f = 0; f + 1 < TOTAL; f += 2) {
    const a = { ...states[f], frame: 0, t: 0, u: 0 };
    const b = { ...states[f + 1], frame: 0, t: 0, u: 0 };
    assert.deepEqual(a, b, `frames ${f} and ${f + 1} must be the same drawing`);
  }
  assert.notEqual(states[40].flicker, states[42].flicker, 'each new drawing re-rolls the flicker');
  assert.notEqual(states[40].grainSeed, states[42].grainSeed, 'each new drawing re-rolls the grain');
});

test('plasticine: squash before take-off, stretch in the air, squash on landing', () => {
  const antic = states.filter((s) => s.kun.phase === 'antic');
  const air = states.filter((s) => s.kun.phase === 'air');
  assert.ok(Math.min(...antic.map((s) => s.kun.sy)) <= 0.851, 'anticipation squashes about 15%');
  assert.ok(Math.min(...antic.map((s) => s.kun.sy)) >= 0.849);
  assert.ok(air.every((s) => s.kun.sy > 1.07 && s.kun.sy <= 1.1 + 1e-9), 'airborne drawings stretch up to 10%');
  for (let f = 1; f < TOTAL; f++) {
    if (states[f - 1].kun.phase === 'air' && states[f].kun.phase === 'land') {
      assert.ok(states[f].kun.sy < 0.9, `touchdown drawing at frame ${f} must be squashed`);
    }
  }
  const lands = states.filter((s, f) => f > 0 && states[f - 1].kun.phase === 'air' && s.kun.phase === 'land');
  assert.equal(lands.length, 2, 'two hops, two squashed touchdowns');
  for (const s of [...antic, ...air]) {
    assert.ok(Math.abs(s.kun.sx * s.kun.sy - 1) < 0.08, 'squash and stretch roughly keep volume');
  }
});

test('plasticine: blinks last one or two drawings', () => {
  const runs = [];
  let run = 0;
  for (let f = 0; f < TOTAL; f += 2) {
    if (states[f].kun.blink) run++;
    else if (run) {
      runs.push(run);
      run = 0;
    }
  }
  if (run) runs.push(run);
  assert.ok(runs.length >= 2, 'at least two blinks');
  assert.ok(runs.every((n) => n >= 1 && n <= 2), `blink runs ${runs}`);
});

test('plasticine: hand-placement jitter only on moved drawings, bounded by placementJitter; flicker within ±3%', () => {
  const limit = 0.004 * evalMod.DESIGN_W + 1e-9;
  let moved = 0;
  for (const s of states) {
    assert.ok(Math.abs(s.flicker - 1) <= 0.03 + 1e-12, 'flicker within ±3%');
    if (s.kun.inBoat) continue;
    const j = Math.hypot(s.kun.jx, s.kun.jy);
    assert.ok(j <= limit, `jitter ${j} over limit`);
    if (s.kun.moving) {
      moved++;
      assert.ok(j > 0.5 * limit, 'a moved drawing gets a visible nudge');
    } else {
      assert.equal(j, 0, 'still drawings must not jitter');
    }
  }
  assert.ok(moved > 10);
  assert.equal(at(10).kun.moving, false, 'the opening stand is perfectly still');
  assert.equal(at(239).boat.angle, 0, 'boat rock settles to exactly still');
});

test('plasticine: hero stands 1/3 to 1/2 of frame height; camera only pushes in slowly', () => {
  for (const s of states) {
    if (s.kun.phase !== 'stand') continue;
    const h = (evalMod.KUN_STAND_HEIGHT * s.kun.sy * s.camera.push) / evalMod.DESIGN_H;
    assert.ok(h >= 1 / 3 && h <= 1 / 2, `hero height ratio ${h}`);
  }
  for (let f = 1; f < TOTAL; f++) assert.ok(states[f].camera.push >= states[f - 1].camera.push, 'push never pulls back');
  assert.ok(states[TOTAL - 1].camera.push <= 1.08);
});

// Pixel-level look checks on a small render (grain and flicker off so sharpness is the lens, not the noise).
const W = 320;
const H = 180;
const clean = { grainAmount: 0, flickerAmp: 0 };
const luma = (px, x, y) => {
  const i = (y * W + x) * 4;
  return 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
};
const region = (px, x0, y0, x1, y1, fn) => {
  let s = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    s += fn(px, x, y);
    n++;
  }
  return s / n;
};
const lap = (px, x, y) => Math.abs(4 * luma(px, x, y) - luma(px, x - 1, y) - luma(px, x + 1, y) - luma(px, x, y - 1) - luma(px, x, y + 1));
const warmth = (px, x, y) => px[(y * W + x) * 4] - px[(y * W + x) * 4 + 2];

test('plasticine: same drawing renders identical pixels, next drawing differs', () => {
  const a = compMod.renderFrameRgba(at(40), [W, H]);
  const b = compMod.renderFrameRgba(at(41), [W, H]);
  const c = compMod.renderFrameRgba(at(42), [W, H]);
  assert.deepEqual(a, b);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - c[i]);
  assert.ok(diff / a.length > 0.5, 'consecutive drawings differ (boil, flicker, grain)');
});

test('plasticine: hero sharpest, backdrop and front lip soft; dark corners; warm front, cool back', () => {
  const st = at(19, clean);
  const px = compMod.renderFrameRgba(st, [W, H]);
  const kx = Math.round(st.kun.x / 4);
  const ky = Math.round(st.kun.y / 4);
  const hero = region(px, kx - 14, ky - 60, kx + 14, ky - 4, lap);
  const back = region(px, 20, 20, 110, 70, lap);
  const lip = region(px, 60, 137, 140, 146, lap);
  assert.ok(hero > 3 * back, `hero ${hero} vs backdrop ${back}`);
  assert.ok(hero > 2 * lip, `hero ${hero} vs front lip ${lip}`);

  const lumaCorners = [[0, 0], [W - 16, 0], [0, H - 16], [W - 16, H - 16]].map(([x, y]) => region(px, x, y, x + 16, y + 16, luma));
  const center = region(px, W / 2 - 20, H / 2 - 20, W / 2 + 20, H / 2 + 10, luma);
  assert.ok(Math.max(...lumaCorners) < center, `corners ${lumaCorners} vs center ${center}`);

  const backWarm = region(px, 0, 0, W, 60, warmth);
  const frontWarm = region(px, 0, 150, W, H, warmth);
  const heroWarm = region(px, kx - 14, ky - 60, kx + 14, ky - 4, warmth);
  assert.ok(backWarm < 0, 'backdrop leans cool');
  assert.ok(frontWarm > 15 && heroWarm > 40, 'foreground and hero lean warm');
});

test('plasticine: visible colour-block seam, cool shadow side with a warm back-rim ring, mid pieces crisper than the far backdrop', () => {
  const w = 640;
  const h = 360;
  const st = at(19, clean);
  const px = compMod.renderFrameRgba(st, [w, h]);
  const k = w / evalMod.DESIGN_W;
  const S = evalMod.KUN_SCALE;
  const P = (x, y) => {
    const i = (Math.round(y) * w + Math.round(x)) * 4;
    return [px[i], px[i + 1], px[i + 2]];
  };
  const Y = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

  // Seam: scanning from body into the belly, the joint dips well below the body itself.
  const sy = (st.kun.y - 76 * S) * k;
  const sx = (st.kun.x - 18 * S) * k;
  const scan = Array.from({ length: 17 }, (_, i) => Y(P(sx - 8 + i, sy)));
  assert.ok(Math.min(...scan) < 0.9 * scan[0], `seam dip ${Math.min(...scan)} vs body ${scan[0]}`);

  // Head, right side (away from the key): find the silhouette against the pale backdrop.
  const hy = (st.kun.y - 172 * S) * k;
  let edge = Math.round((st.kun.x + 10 * S) * k);
  while (P(edge + 1, hy)[2] < 200) edge++;
  const rimPx = P(edge - 1, hy);
  const shadePx = P(edge - 5, hy);
  const litPx = P((st.kun.x - 30 * S) * k, hy);
  assert.ok(Y(rimPx) > Y(shadePx) + 8, `warm rim ${rimPx} vs shade ${shadePx}`);
  assert.ok(rimPx[0] > rimPx[2] + 60, 'the rim ring is warm');
  assert.ok(shadePx[2] / shadePx[0] > litPx[2] / litPx[0] + 0.1, `shade ${shadePx} must lean cooler than lit side ${litPx}`);

  // Mid-ground seaweed keeps a readable edge; the far backdrop is fully melted.
  const lapW = (x, y) => Math.abs(4 * Y(P(x, y)) - Y(P(x - 1, y)) - Y(P(x + 1, y)) - Y(P(x, y - 1)) - Y(P(x, y + 1)));
  const avg = (x0, y0, x1, y1) => {
    let s = 0;
    let n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      s += lapW(x, y);
      n++;
    }
    return s / n;
  };
  const mid = avg(Math.round(205 * k), Math.round(330 * k), Math.round(275 * k), Math.round(480 * k));
  const far = avg(Math.round(60 * k), Math.round(300 * k), Math.round(200 * k), Math.round(420 * k));
  assert.ok(mid > 2.5 * far, `mid ${mid} vs far ${far}`);
});

// Reads the cmap of a woff2 font so the title is guaranteed to render with the bundled subset.
function woff2Codepoints(buf) {
  const TAGS = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill'];
  const o = { p: 48 };
  const u128 = () => {
    let r = 0;
    for (let i = 0; i < 5; i++) {
      const b = buf[o.p++];
      r = r * 128 + (b & 0x7f);
      if (!(b & 0x80)) return r;
    }
    throw new Error('bad UIntBase128');
  };
  const tables = [];
  for (let i = 0; i < buf.readUInt16BE(12); i++) {
    const flags = buf[o.p++];
    let tag = TAGS[flags & 63];
    if ((flags & 63) === 63) {
      tag = buf.toString('latin1', o.p, o.p + 4);
      o.p += 4;
    }
    const orig = u128();
    const xf = (flags >> 6) & 3;
    const glyfLike = tag === 'glyf' || tag === 'loca';
    const len = (glyfLike && xf === 0) || (!glyfLike && xf !== 0) ? u128() : orig;
    tables.push({ tag, len });
  }
  const data = brotliDecompressSync(buf.subarray(o.p, o.p + buf.readUInt32BE(20)));
  let off = 0;
  let cm = null;
  for (const t of tables) {
    if (t.tag === 'cmap') cm = data.subarray(off, off + t.len);
    off += t.len;
  }
  const cps = new Set();
  for (let i = 0; i < cm.readUInt16BE(2); i++) {
    const so = cm.readUInt32BE(8 + i * 8);
    const fmt = cm.readUInt16BE(so);
    if (fmt === 4) {
      const seg = cm.readUInt16BE(so + 6) / 2;
      for (let s = 0; s < seg; s++) {
        const end = cm.readUInt16BE(so + 14 + s * 2);
        for (let k = cm.readUInt16BE(so + 16 + seg * 2 + s * 2); k <= end && k !== 0xffff; k++) cps.add(k);
      }
    } else if (fmt === 12) {
      for (let g = 0; g < cm.readUInt32BE(so + 12); g++) {
        for (let k = cm.readUInt32BE(so + 16 + g * 12); k <= cm.readUInt32BE(so + 20 + g * 12); k++) cps.add(k);
      }
    }
  }
  return cps;
}

test('plasticine: flat bold title uses only glyphs present in the bundled NotoSansSC subset', () => {
  assert.equal(compMod.TITLE_FONT_FAMILY, 'NotoSansSC');
  const cps = woff2Codepoints(readFileSync(new URL('../../../../fonts/NotoSansSC-var.woff2', import.meta.url)));
  const text = at(TOTAL - 1).title.text;
  assert.ok(text.length >= 2);
  for (const ch of text) assert.ok(cps.has(ch.codePointAt(0)), `glyph ${ch} missing from NotoSansSC subset`);
  assert.equal(at(100).title.scale, 0, 'title hidden before the landing in the boat');
  assert.equal(at(TOTAL - 1).title.scale, 1, 'title settles at full size');
});
