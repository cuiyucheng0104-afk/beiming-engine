import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { CAPTION_BG, INK, INK_SOFT, PAPER_SOFT, PAPER_W, archive, marksFor, paintPicture, platePositiveAt, shadeWorld, textRuns, viewOf } = compMod;
const { BEAT, CUE, DESK, ITEM, NATIVE_FPS, SETTLE_SEC, SOUNDER, cameraAt, evaluate, rowOfDepth, texelToWorld } = evalMod;
const ID = evalMod.CARD_ID;
const FRAMES = Math.round(evalMod.DURATION_SEC * NATIVE_FPS);
const at = (frame, params = {}, dt = 0) => evaluate(makeTestCtx(), params, frame, dt).styleState;
const luma = (p, i) => 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2];
const pixel = (px, W, x, y) => (Math.round(y) * W + Math.round(x)) * 4;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { signalColor: '#2AA3F2', loupeMag: 3.4, lensDistortion: 0.3, tableGlow: 0.84, grain: 0.045 },
  invalidParams: { loupeMag: 9 },
  frames: [30, 96, 200],
});

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

// Character map of a repo WOFF2 subset (tables are brotli-compressed together; cmap is never transformed).
const TAGS = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill'];
function charsOf(file) {
  const buf = fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url));
  const base128 = (cur) => {
    let v = 0;
    for (let i = 0; i < 5; i++) {
      const b = buf[cur.p++];
      v = v * 128 + (b & 127);
      if (!(b & 128)) return v;
    }
    throw new Error('bad UIntBase128');
  };
  const cur = { p: 48 };
  const tables = [];
  for (let i = 0, n = buf.readUInt16BE(12); i < n; i++) {
    const flags = buf[cur.p++];
    let tag = TAGS[flags & 63];
    if ((flags & 63) === 63) {
      tag = buf.toString('latin1', cur.p, cur.p + 4);
      cur.p += 4;
    }
    let len = base128(cur);
    const version = flags >> 6;
    if ((tag === 'glyf' || tag === 'loca') ? version === 0 : version !== 0) len = base128(cur);
    tables.push({ tag, len });
  }
  const data = zlib.brotliDecompressSync(buf.subarray(cur.p, cur.p + buf.readUInt32BE(20)));
  let off = 0;
  let cm = null;
  for (const t of tables) {
    if (t.tag === 'cmap') cm = data.subarray(off, off + t.len);
    off += t.len;
  }
  const chars = new Set();
  for (let i = 0, n = cm.readUInt16BE(2); i < n; i++) {
    const so = cm.readUInt32BE(8 + i * 8);
    const format = cm.readUInt16BE(so);
    if (format === 4) {
      const seg2 = cm.readUInt16BE(so + 6);
      const ends = so + 14;
      const starts = ends + seg2 + 2;
      const deltas = starts + seg2;
      const ranges = deltas + seg2;
      for (let s = 0; s < seg2 / 2; s++) {
        const end = cm.readUInt16BE(ends + 2 * s);
        const start = cm.readUInt16BE(starts + 2 * s);
        const delta = cm.readInt16BE(deltas + 2 * s);
        const ro = cm.readUInt16BE(ranges + 2 * s);
        for (let c = start; c <= end && c !== 0xffff; c++) {
          let g = ro === 0 ? (c + delta) & 0xffff : cm.readUInt16BE(ranges + 2 * s + ro + 2 * (c - start));
          if (ro !== 0 && g) g = (g + delta) & 0xffff;
          if (g) chars.add(String.fromCodePoint(c));
        }
      }
    } else if (format === 12) {
      for (let k = 0, ng = cm.readUInt32BE(so + 12); k < ng; k++) {
        for (let c = cm.readUInt32BE(so + 16 + k * 12); c <= cm.readUInt32BE(so + 20 + k * 12); c++) chars.add(String.fromCodePoint(c));
      }
    }
  }
  return chars;
}

test(`${ID}: every on-screen character exists in the repo font subset its run is set in`, () => {
  const files = { sc: () => 'NotoSansSC-var.woff2', title: () => 'MaShanZheng-400.woff2', num: (w) => `Barlow-${w}.woff2` };
  const cache = new Map();
  const has = (file, ch) => {
    if (!cache.has(file)) cache.set(file, charsOf(file));
    return cache.get(file).has(ch);
  };
  let checked = 0;
  for (let f = 0; f < FRAMES; f += 2) {
    for (const r of textRuns(marksFor(at(f), 1280, 720))) {
      const file = files[r.f](r.w);
      for (const ch of r.t) {
        if (ch === ' ') continue;
        assert.ok(has(file, ch), `"${ch}" in "${r.t}" (frame ${f}) is missing from fonts/${file}; only glyphs from the repo subsets may appear`);
        checked++;
      }
    }
  }
  assert.ok(checked > 500, `expected a real amount of on-screen text, checked ${checked}`);
});

test(`${ID}: the lit table is cool near-white, the desk around it is dark`, () => {
  const W = 320;
  const H = 180;
  const st = at(Math.round(9.2 * NATIVE_FPS));
  const px = paintPicture(st, W, H);
  const { w2s } = viewOf(st, W, H);
  const [tx, ty] = w2s(0, 100);
  const i = pixel(px, W, tx, ty);
  assert.ok(luma(px, i) > 185, `bare table luma ${luma(px, i)}`);
  assert.ok(px[i + 2] > px[i], `table must lean cool: rgb ${px[i]},${px[i + 1]},${px[i + 2]}`);
  const [dx, dy] = w2s(DESK.x1 + 600, 0);
  assert.ok(dx < W && dy > 0 && dy < H, 'desk sample in frame');
  assert.ok(luma(px, pixel(px, W, dx, dy)) < 30, 'desk must stay dark');
  // Lamp starts dark and flickers before it steadies.
  assert.ok(at(0).lamp === 0 && at(Math.round(0.37 * NATIVE_FPS)).lamp > 0.5 && at(Math.round(0.8 * NATIVE_FPS)).lamp === 1);
});

test(`${ID}: a glass negative passes light by density and turns positive when developed`, () => {
  const bright = [1090, 400]; // sky near the sun
  const dark = [800, 880]; // the shape under the water
  assert.ok(platePositiveAt(...bright) > platePositiveAt(...dark) + 0.25, 'photograph needs real contrast');
  const look = { lamp: 1, glow: 0.96, interior: false, develop: 0, photo: null, band: null, lod: 0, ppt: 1, t: 0, enter: 0, focusU: 0, focusV: 0 };
  const lum = (uv, develop) => {
    const o = [0, 0, 0];
    shadeWorld(...texelToWorld(ITEM.plate, ...uv), { ...look, develop }, o);
    return 0.2126 * o[0] + 0.7152 * o[1] + 0.0722 * o[2];
  };
  assert.ok(lum(bright, 0) + 0.2 < lum(dark, 0), 'negative: bright sky is dense, the dark shape lets light through');
  assert.ok(lum(bright, 1) > lum(dark, 1) + 0.2, 'developed: the photograph reads positive');
});

test(`${ID}: inside the set-down magnifier the hull goes from negative to positive as the front crosses it`, () => {
  const W = 640;
  const H = 360;
  const hull = [600, 492];
  const sample = (t) => {
    const st = at(Math.round(t * NATIVE_FPS));
    const { lens } = viewOf(st, W, H);
    const [x, y] = lens.in2s(...texelToWorld(ITEM.plate, ...hull));
    assert.ok(Math.hypot(x - lens.x, y - lens.y) < 0.8 * lens.R, 'hull sample sits inside the glass');
    const px = paintPicture(st, W, H);
    return luma(px, pixel(px, W, x, y));
  };
  const before = sample(CUE.drop1 + 0.1);
  const after = sample(CUE.develop[1] + 0.1);
  assert.ok(before > 120 && after < 90, `hull luma negative ${before} -> developed ${after}`);
});

test(`${ID}: the view through the glass is magnified by exactly loupeMag once the magnifier is down`, () => {
  for (const loupeMag of [2.5, 3.4]) {
    const st = at(Math.round(2.0 * NATIVE_FPS), { loupeMag });
    const v = viewOf(st, 1280, 720);
    assert.ok(Math.abs(st.loupe.air - 1) < 1e-9 && st.loupe.alpha === 1);
    assert.ok(Math.abs(v.lens.S / v.zs - loupeMag) < 1e-9, `magnification ${v.lens.S / v.zs} vs ${loupeMag}`);
  }
});

test(`${ID}: no visible view magnifies the archive maps past about two screen pixels per texel`, () => {
  // Past ~2 px per texel the procedural archive goes soft; the film's tightest views stay under that at 1280 x 720.
  const W = 1280;
  const H = 720;
  for (let f = 0; f < FRAMES; f++) {
    const v = viewOf(at(f), W, H);
    if (v.lens) assert.ok(v.lens.S <= 2, `frame ${f}: ${v.lens.S.toFixed(2)} px/texel inside the glass`);
    const covered = v.lens && v.lens.R > Math.hypot(W, H) / 2;
    if (!covered) assert.ok(v.zs <= 2.25, `frame ${f}: ${v.zs.toFixed(2)} px/texel on the open table`);
  }
});

test(`${ID}: the magnifier is set down, not slid: ${SETTLE_SEC} s ease-out from 1.35x in the air, fixed in place`, () => {
  const land = Math.round(CUE.drop1 * NATIVE_FPS);
  const air = at(land - Math.round(SETTLE_SEC * NATIVE_FPS)).loupe;
  const down = at(land).loupe;
  assert.equal(air.on, false, 'invisible before the drop starts');
  const mid = at(land - 5).loupe;
  assert.ok(mid.air > 1 && mid.air < 1.35 && mid.alpha > 0 && mid.alpha < 1);
  assert.equal(down.air, 1);
  assert.equal(down.alpha, 1);
  const first = at(land - Math.round(SETTLE_SEC * NATIVE_FPS), {}, 0.45).loupe;
  assert.ok(Math.abs(first.air - (1 + evalMod.AIR_SCALE)) < 0.02, `air scale at touch-off ${first.air}`);
  for (let f = land - 8; f < land + 50; f++) {
    const l = at(f).loupe;
    if (l.on) assert.deepEqual([l.wx, l.wy], [down.wx, down.wy], 'magnifier position never slides');
  }
});

test(`${ID}: one continuous camera — no cuts, glides ease in and out`, () => {
  let maxLog = 0;
  let maxPx = 0;
  let prev = cameraAt(0);
  for (let f = 1; f <= FRAMES; f++) {
    const c = cameraAt(f / NATIVE_FPS);
    maxLog = Math.max(maxLog, Math.abs(Math.log(c.z / prev.z)));
    maxPx = Math.max(maxPx, Math.hypot(c.x - prev.x, c.y - prev.y) * Math.max(c.z, prev.z));
    prev = c;
  }
  // A cut would jump by > 0.5 in one frame; the fastest glide (out of the photograph) peaks near 0.12.
  assert.ok(maxLog < 0.15, `zoom step per frame ${maxLog}`);
  assert.ok(maxPx < 80, `centre step per frame ${maxPx} px`);
  // Every push and pull starts and lands softly: zoom is flat at keys where it turns round or holds.
  const keys = evalMod.CAMERA_KEYS;
  let flat = 0;
  for (let i = 1; i < keys.length - 1; i++) {
    const before = keys[i][2] - keys[i - 1][2];
    const after = keys[i + 1][2] - keys[i][2];
    if (before * after > 0) continue;
    const a = cameraAt(keys[i][0] - 1e-3);
    const b = cameraAt(keys[i][0] + 1e-3);
    assert.ok(Math.abs(Math.log(a.z / b.z)) < 1e-4, `zoom is flat through key ${keys[i][0]}`);
    flat++;
  }
  assert.ok(flat >= 4, `expected several holds and turns, found ${flat}`);
});

test(`${ID}: the camera reads into the photograph — the rim leaves the frame, then comes back`, () => {
  const W = 1280;
  const H = 720;
  const inside = viewOf(at(Math.round(4.0 * NATIVE_FPS)), W, H).lens;
  assert.ok(inside.R > Math.hypot(W, H) / 2, 'rim beyond the frame corners');
  assert.ok(at(Math.round(4.0 * NATIVE_FPS)).loupe.photo.enter > 0.99);
  const after = viewOf(at(Math.round(9.2 * NATIVE_FPS)), W, H).lens;
  assert.ok(after.R < H / 3, 'pulled back over the whole table');
});

test(`${ID}: readings sit on caption plates clear of the bottom subtitle band, in the signal colour or neutrals only`, () => {
  const W = 1280;
  const H = 720;
  const sig = evalMod.PARAMS_SPEC.signalColor.default;
  const allowed = new Set([sig, INK, INK_SOFT, PAPER_W, PAPER_SOFT, CAPTION_BG]);
  let cards = 0;
  for (let f = 0; f < FRAMES; f += 3) {
    const walk = (m) => {
      if (m.k === 'group') return m.items.forEach(walk);
      for (const key of ['c', 'edge']) if (m[key]) assert.ok(allowed.has(m[key]), `colour ${m[key]}`);
      for (const r of m.runs ?? []) assert.ok(allowed.has(r.c), `text colour ${r.c}`);
      if (m.k === 'card') {
        cards++;
        for (const row of m.rows) for (const r of row.runs) assert.ok(allowed.has(r.c));
        const h = m.rows.reduce((a, row) => a + Math.max(...row.runs.map((r) => r.px)) * 1.18, 0) + 2 * m.pad[1];
        assert.ok(m.y + h < H * 0.87, `caption plate bottom ${m.y + h} enters the subtitle band (frame ${f})`);
      }
    };
    marksFor(at(f), W, H).forEach(walk);
  }
  assert.ok(cards > 30);
});

test(`${ID}: the depth gauge stops on the echo the record actually shows`, () => {
  const end = at(Math.round(CUE.gauge[1] * NATIVE_FPS)).reveal;
  assert.equal(end.gaugeDepth, SOUNDER.echo.depthM);
  assert.ok(end.gaugeLanded);
  const ink = archive().sounder.ink.levels[0];
  const row = Math.round(rowOfDepth(SOUNDER.echo.depthM));
  const val = (v) => ink.d[v * ink.w + SOUNDER.gaugeX];
  assert.ok(val(row) > 0.6, `echo ink at the gauge tip ${val(row)}`);
  assert.ok(val(row - 24) < 0.4, 'clear paper above the echo');
  const reading = textRuns(marksFor(at(Math.round(7.8 * NATIVE_FPS)), 1280, 720)).map((r) => r.t);
  assert.ok(reading.includes(`${SOUNDER.echo.depthM} m`));
});

test(`${ID}: 24 fps at 90 BPM — every cue on the half-beat grid`, () => {
  assert.equal(Math.round(BEAT * NATIVE_FPS * 1e9) / 1e9, 16);
  const cues = Object.values(CUE).flat();
  for (const c of cues) {
    const halfBeats = (c * NATIVE_FPS) / 8;
    assert.ok(Math.abs(halfBeats - Math.round(halfBeats)) < 1e-9, `cue ${c}s is off the half-beat grid`);
  }
});

test(`${ID}: the picture is near-achromatic; colour is reserved for the signal marks`, () => {
  const W = 320;
  const H = 180;
  for (const t of [0.8, 4.0, 7.6, 9.2]) {
    const px = paintPicture(at(Math.round(t * NATIVE_FPS)), W, H);
    const chroma = [];
    for (let i = 0; i < px.length; i += 4) chroma.push(Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]));
    chroma.sort((a, b) => a - b);
    const p99 = chroma[Math.floor(chroma.length * 0.99)];
    assert.ok(p99 < 45, `t=${t}: 99th percentile chroma ${p99}`);
  }
});
