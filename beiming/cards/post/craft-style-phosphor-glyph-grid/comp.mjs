// bm/phosphor-glyph-grid comp: a dot-matrix glyph framebuffer (every lit point is a real character on the grid)
// pushed through one phosphor screen pass: brightness-weighted bloom, curved glass, thin scanlines, dark edges,
// flicker and grain. renderCanvas draws the 10s film; process(rgba) turns any frame into the same screen.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { hash2d, hash3d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  CARD_ID, EYE_CELL, GRID, LAYOUT, PARAMS_SPEC, REF, TIMING,
  evaluate, fishCells, flightOf, glyphForLevel, isWide, starCells,
} from './evaluate.mjs';

// Dot-matrix font sampled once from the repo's own font subsets in fonts/ (Barlow 500: digits, A I K M k m and
// punctuation; Noto Sans SC 500: the ideographs; Ma Shan Zheng: the two title ideographs), area-averaged and
// thresholded to 8x16 / 16x16 dots (large title font 16x32 / 32x32). Hex rows, leftmost dot = most significant bit.
const FONT_HEX = Object.freeze({
  s: {
    "0": '00003c66424242424242663c00000000',
    "1": '00001c3c0c0c0c0c0c0c0c0c00000000',
    "2": '00003c6646060c0c1830607e00000000',
    "3": '00007e0e0c181c060266663c00000000',
    "4": '00001810303066667e06060600000000',
    "5": '00007e6040407c660646663c00000000',
    "6": '00003c6646407c666266663c00000000',
    "7": '00007e4606040c0c1818103000000000',
    "8": '00003c6666663c666666663c00000000',
    "9": '00003c666666663e0262663c00000000',
    ":": '00000000001818000000181800000000',
    ".": '00000000000000000000181800000000',
    "·": '00000000000000181800000000000000',
    "…": '000000000000000000005a5a00000000',
    "%": '0000645458680810160a2a2600000000',
    "k": '00006060606c78786c6c646600000000',
    "m": '00000000007e5a5a5a5a5a5a00000000',
    "A": '00001818183c2424247e424200000000',
    "I": '00001818181818181818181800000000',
    "K": '0000464c48587078484c464200000000',
    "M": '00004266667e5a424242424200000000',
  },
  w: {
    "远": '0000000033fc3800000007fe77fc79b019b019b01b361e1e3c006ffe43fe0000',
    "洋": '0000210c3998199803fe6060706013fc006018601ffe37fe3060606000600000',
    "聘": '00003e307ffc25b435fc3db425fc34fc3ffe27fe26fc7efc7404043c04380000',
    "书": '00000300031c1ffe3ff80318031803187ffe030603060304033c033803000000',
    "回": '00003ffc3ffc2004200427e426642464246427e427e42004200c3ffc20040000',
    "复": '00000c001ffc3ffc7ff83ff81ff818181ff806001ff83e3003e03ffe781e0000',
    "截": '00000c683fec3f643ffc7ffe16603fac3fac7fb836383fb236323ffe10cc0000',
    "止": '0000008000800080188018c018fc18c0188018801880188018c07ffe00000000',
    "识": '0000000031fc19fc018c018c798c19fc19fc180018881f8c1d8c330603040000',
    "别": '000000063f06313631363f363f360c363fb63fb609b619861906371e271c0000',
    "中": '00000180018001803ffc218c21842184318c3ffc318c01800180018001800000',
    "未": '0000018001801ffc3ffc018001807ffe3ffc03c00ff01db8399c618601800000',
    "能": '000018c036cc36f87fe001c63e7e3e7c36c03ecc22f83ec022c626fe2e7c0000',
    "导": '00001ff83ff830183ff830003c0c1ffc00307ffe3ffc0c300630007001e00000',
    "航": '0000086018303ffe37fe3e002ef87ec87ec83ec82ec82ec8268a678e4f0e0000',
    "吴": '00001ff81ff8101818181ff800003ffc1ffc01807ffe03c006603c3c701c0000',
    "淞": '00002228322c126c0fe44fe677d6175007b00e301a2c326c226c627e22460000',
    "口": '000000001ff83ffc300c300c300c300c300c300c300c300c3ffc300c300c0000',
    "眼": '000000007dfc6d0c6dfc7dfc6d0c6dfc7dfc6d246d3c7d18791843ee03040000',
    "镜": '000010303dfe3ccc60d87dfe3cfc19fc7dfc7d8419fc18581eda399e130e0000',
    "品": '00000ff00ff0081008100ff00ff000003e7c7efe62c662c666c67efe22c40000',
    "牌": '00002c202dfc2dfe2db63ffe31b621fe3cf83cd825d827fe6418641844180000',
    "短": '0000300031fe3e0078fc68fc18847e8418fc18cc1ccc16c8365861fe01fe0000',
    "片": '000008601860186018601ffe180018001ff01ff8181818183018301820180000',
    "概": '0000100013fe12c87ff83fe83ae83ffe3e18329872d853f8166a106e104e0000',
    "念": '0000018003c00e703dbc708e1ff01ff0006003603d883c8c6c166ff607e00000',
    "样": '0000198c188c18dc7ffe183018303dfc3c3038207bfe59fe1820182018200000',
    "提": '000011fc13fc13fc7ffc33fc11fc13fe3ffe7160117c136013e076fe743e0000',
    "醒": '00003e7c7ffc14c43efc7ec47efc7ed076fc63fc7fb07efc62307ffe43fe0000',
    "距": '00003c003efe268026803efc3cfc08842e842efc28fc2b803f8078fe00000000',
    "还": '0000200037fe1bfc006000e079f87bfc1f6e1e641860186038406ffe43fe0000',
    "有": '0000030003007ffe06000e000ff81c083ff82ff80c180ff80c080c380c380000',
    "分": '0000042006300c301818380c7ffe3ffc03180218061806180c1038f030f00000',
    "钟": '0000103018303e3061fe3ffe3fb619b63fb63ffe19b618301e301c3010300000',
    "已": '000000007ff800180018301830183ff83018300030043006300c3ffc0ff00000',
    "发": '00000990199819883ffe3ffe030007f807f80f181db038e071f027be0e0e0000',
    "送": '0000210c3198199803fc006078601ffe187018f019d81b8c3a006ffe43fe0000',
  },
  ls: {
    "%": '00000000000000001c103e3022206220626022403ec01cc000800180018001000338027c0244064604460c440c7c083800000000000000000000000000000000',
  },
  lw: {
    "北": '00000000000000000000000000000000000000000000e0000020e0000030e2000030c3000030c7800030c7000370ce0003e0de0003e4dc0000fcf8000078f0000070e00000e0c00001e1c00003e3c00807e4c0081f60c0083e60e01c3ce0fcfc18607ffc00603ff800001ff8000003e000000000000000000000000000000000',
    "冥": '000000000000000000000000001ffe0001ffffc001c003e0030003e00307f7c0071ffc0007183c000613bc00061fbc00001f3c0000183c00001ff800001ff800001e300000070000000780000007ff00007fff8000f9030000080000000c3800001e3c00003c1f0000700f0000c0070001800300000000000000000000000000',
  },
});
const FONT_DIMS = Object.freeze({ s: [8, 16], w: [16, 16], ls: [16, 32], lw: [32, 32] });

function satOf(bits, w, h) {
  const w1 = w + 1;
  const s = new Float32Array(w1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let run = 0;
    for (let x = 0; x < w; x++) {
      run += bits[y * w + x];
      s[(y + 1) * w1 + x + 1] = s[y * w1 + x + 1] + run;
    }
  }
  return s;
}

function buildGlyph(hex, w, h) {
  const per = w / 4;
  const bits = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = parseInt(hex.slice(y * per, y * per + per), 16);
    for (let x = 0; x < w; x++) bits[y * w + x] = (row >>> (w - 1 - x)) & 1;
  }
  // Terminal bold = double strike one dot to the right.
  const bold = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) bold[i] = bits[i] | (i % w > 0 ? bits[i - 1] : 0);
  let ink = 0;
  for (const b of bits) ink += b;
  return Object.freeze({ w, h, bits, bold, sat: satOf(bits, w, h), satBold: satOf(bold, w, h), ink });
}

/** Glyph tables: `s` = body font (8x16 half width, 16x16 ideographs), `L` = large title font. */
export const FONT = (() => {
  const mk = (sets) => {
    const m = new Map();
    for (const k of sets) for (const [ch, hex] of Object.entries(FONT_HEX[k])) m.set(ch, buildGlyph(hex, ...FONT_DIMS[k]));
    return m;
  };
  return Object.freeze({ s: mk(['s', 'w']), L: mk(['ls', 'lw']) });
})();

function glyph(font, ch) {
  const g = FONT[font].get(ch);
  if (!g) throw new Error(`${CARD_ID}: glyph ${JSON.stringify(ch)} is not in the repo font subsets`);
  return g;
}

// ---------------------------------------------------------------- framebuffer rasterizer

// Bilinear read of the integral image: exact box integral for a piecewise-constant dot bitmap.
function satAt(sat, w, h, u, v) {
  const uu = u <= 0 ? 0 : u >= w ? w : u;
  const vv = v <= 0 ? 0 : v >= h ? h : v;
  const x0 = uu >= w ? w - 1 : uu | 0;
  const y0 = vv >= h ? h - 1 : vv | 0;
  const fx = uu - x0;
  const fy = vv - y0;
  const w1 = w + 1;
  const i = y0 * w1 + x0;
  const a = sat[i] + (sat[i + 1] - sat[i]) * fx;
  const b = sat[i + w1] + (sat[i + w1 + 1] - sat[i + w1]) * fx;
  return a + (b - a) * fy;
}

/** Add one glyph (box-filtered at any scale) into an energy layer. Negative energy carves (reverse video). */
function stamp(layer, g, bold, x0, y0, cw, ch, energy) {
  if (!energy) return;
  const { buf, W, clipY } = layer;
  const ix0 = Math.max(0, Math.floor(x0));
  const ix1 = Math.min(W, Math.ceil(x0 + cw));
  const iy0 = Math.max(0, Math.floor(y0));
  const iy1 = Math.min(clipY, Math.ceil(y0 + ch));
  if (ix0 >= ix1 || iy0 >= iy1) return;
  const { w, h } = g;
  if (cw === w && ch === h && x0 === Math.floor(x0) && y0 === Math.floor(y0)) {
    const bits = bold ? g.bold : g.bits;
    for (let y = iy0; y < iy1; y++) {
      const row = (y - y0) * w - x0;
      for (let x = ix0; x < ix1; x++) if (bits[row + x]) buf[y * W + x] += energy;
    }
    return;
  }
  const sat = bold ? g.satBold : g.sat;
  const sx = w / cw;
  const sy = h / ch;
  const norm = energy / (sx * sy);
  for (let y = iy0; y < iy1; y++) {
    const v0 = (y - y0) * sy;
    const v1 = v0 + sy;
    for (let x = ix0; x < ix1; x++) {
      const u0 = (x - x0) * sx;
      const u1 = u0 + sx;
      const cov = satAt(sat, w, h, u1, v1) - satAt(sat, w, h, u0, v1) - satAt(sat, w, h, u1, v0) + satAt(sat, w, h, u0, v0);
      if (cov > 1e-6) buf[y * W + x] += cov * norm;
    }
  }
}

/** Solid cell (cursor block, reverse-video label) with exact pixel coverage at the edges. */
function stampRect(layer, x0, y0, cw, ch, energy) {
  const { buf, W, clipY } = layer;
  const ix0 = Math.max(0, Math.floor(x0));
  const ix1 = Math.min(W, Math.ceil(x0 + cw));
  const iy0 = Math.max(0, Math.floor(y0));
  const iy1 = Math.min(clipY, Math.ceil(y0 + ch));
  for (let y = iy0; y < iy1; y++) {
    const cy = Math.min(y + 1, y0 + ch) - Math.max(y, y0);
    for (let x = ix0; x < ix1; x++) {
      const cx = Math.min(x + 1, x0 + cw) - Math.max(x, x0);
      buf[y * W + x] += energy * cx * cy;
    }
  }
}

/** Typed string on a grid: one cell per half-width glyph, two per ideograph. */
function drawString(layer, text, shown, font, x0, y0, cellW, cellH, energyOf) {
  let c = 0;
  let i = 0;
  for (const ch of text) {
    if (i >= shown) break;
    const adv = isWide(ch) ? 2 : 1;
    if (ch !== ' ') stamp(layer, glyph(font, ch), false, x0 + c * cellW, y0, adv * cellW, cellH, energyOf(i, ch));
    c += adv;
    i++;
  }
}

function cursorBlock(layer, x0, y0, cellW, cellH, energy) {
  // Block cursor fills the cell below the top two font dots, like a hardware text-mode cursor.
  stampRect(layer, x0, y0 + cellH * (2 / 16), cellW, cellH * (14 / 16), energy);
}

function newLayer(W, H) {
  return { buf: new Float32Array(W * H), W, H, clipY: H };
}

const TIMESTAMP = /^\d\d:\d\d /;

/** Compose the frame's phosphor excitation (amber energy + the one cold object) at size W x H. */
export function composeFrame(st, W, H) {
  const sc = Math.min(W / REF.w, H / REF.h);
  const OX = (W - REF.w * sc) / 2;
  const OY = (H - REF.h * sc) / 2;
  const t = st.t;
  const amber = newLayer(W, H);
  let cold = null;
  const sceneClip = Math.min(H, Math.round(OY + LAYOUT.sceneBottom * sc));
  const layerOf = (isCold) => {
    if (!isCold) return amber;
    cold ??= newLayer(W, H);
    cold.clipY = amber.clipY;
    return cold;
  };
  const flash = (at) => 1 + 0.6 * Math.exp(-Math.max(0, t - at) / 0.06);
  const textEnergy = (l, fade) => (i, ch) => {
    let e = TIMESTAMP.test(l.text) && i < 6 ? 0.6 : ch === '%' ? 0.72 : 0.95;
    if (i === l.shown - 1) e *= flash(l.lastKey);
    return e * fade;
  };
  const { w: gw, h: gh } = GRID.grain;

  const drawStars = (map, s, fade) => {
    for (const p of starCells()) {
      const [X, Y] = map(p.col * gw, p.row * gh);
      stamp(amber, glyph('s', p.ch), false, X, Y, gw * s, gh * s, p.energy * fade);
    }
  };

  // Page 1: the log, the flight that builds the image, the push-in, the screen inside the eye.
  if (st.page1) {
    const { z, ex, ey } = st.zoom;
    const s = z * sc;
    const fade = st.page1.fade;
    const map = (x, y) => [OX + (ex + (x - ex) * z) * sc, OY + (ey + (y - ey) * z) * sc];
    amber.clipY = sceneClip;
    drawStars(map, s, fade);
    if (st.page1.form) {
      for (const cell of fishCells()) {
        const fl = flightOf(cell, t);
        if (!fl) continue;
        const layer = layerOf(cell.cold);
        const g = glyph('s', cell.ch);
        if (fl.landed) {
          const [X, Y] = map(fl.x, fl.y);
          stamp(layer, g, cell.bold, X, Y, gw * s, gh * s, cell.energy * fade * (1 + 1.2 * fl.flash));
        } else {
          // In flight: the only sub-cell motion allowed, with a faint two-step ghost trail.
          const e = (cell.cold ? 0.9 : 0.55) * fade;
          const trail = [[fl.x, fl.y, 1], [fl.ghosts[0][0], fl.ghosts[0][1], 0.42], [fl.ghosts[1][0], fl.ghosts[1][1], 0.18]];
          for (const [x, y, k] of trail) {
            const [X, Y] = map(x, y);
            stamp(layer, g, false, X, Y, gw * s, gh * s, e * k);
          }
        }
      }
    }
    for (const l of st.page1.lines) {
      const gr = GRID[l.grid];
      const [X, Y] = map(l.col * gr.w, l.row * gr.h);
      drawString(amber, l.text, l.shown, l.font, X, Y, gr.w * s, gr.h * s, textEnergy(l, fade));
    }
    const cur = st.page1.cursor;
    if (cur && cur.level > 0.01) {
      const gr = GRID[cur.grid];
      const [X, Y] = map(cur.col * gr.w, cur.row * gr.h);
      cursorBlock(amber, X, Y, gr.w * s, gr.h * s, 0.9 * cur.level * fade);
    }
    if (st.page1.nested) {
      // A smaller screen inside the counter of the eye glyph "0" (dot columns 2-5, rows 4-9).
      const { w: nw, h: nh } = GRID.nested;
      const hx = EYE_CELL.col * gw + 2;
      const hy = EYE_CELL.row * gh + 4;
      const coldLayer = layerOf(true);
      for (const l of st.page1.nested.lines) {
        const [X, Y] = map(hx + l.col * nw, hy + l.row * nh);
        drawString(coldLayer, l.text, l.shown, l.font, X, Y, nw * s, nh * s, textEnergy(l, 0.85 * fade));
      }
      const nc = st.page1.nested.cursor;
      if (nc && nc.level > 0.01) {
        const [X, Y] = map(hx + nc.col * nw, hy + nc.row * nh);
        cursorBlock(coldLayer, X, Y, nw * s, nh * s, 0.8 * nc.level * fade);
      }
    }
  }

  // Page 2: clear-screen redraw, image repainted top to bottom, title typed as a command.
  if (st.page2) {
    const map = (x, y) => [OX + x * sc, OY + y * sc];
    amber.clipY = sceneClip;
    drawStars(map, sc, 1);
    const cells = fishCells();
    const r0 = cells[0].row;
    const r1 = cells[cells.length - 1].row;
    for (const cell of cells) {
      const at = st.page2.repaintFrom + TIMING.repaint * ((cell.row - r0) / Math.max(1, r1 - r0));
      if (t < at) continue;
      const [X, Y] = map(cell.col * gw, cell.row * gh);
      stamp(layerOf(cell.cold), glyph('s', cell.ch), cell.bold, X, Y, gw * sc, gh * sc, cell.energy * (1 + 1.2 * Math.exp(-(t - at) / 0.07)));
    }
    for (const l of st.page2.lines) {
      const gr = GRID[l.grid];
      const [X, Y] = map(l.col * gr.w, l.row * gr.h + GRID.text.h * 2);
      drawString(amber, l.text, l.shown, l.font, X, Y, gr.w * sc, gr.h * sc, (i, ch) => (ch === '%' ? 0.8 : 1.08) * (i === l.shown - 1 ? flash(l.lastKey) : 1));
    }
    const cur = st.page2.cursor;
    if (cur && cur.level > 0.01) {
      const gr = GRID[cur.grid];
      const [X, Y] = map(cur.col * gr.w, cur.row * gr.h + GRID.text.h * 2);
      cursorBlock(amber, X, Y, gr.w * sc, gr.h * sc, 0.85 * cur.level);
    }
  }

  // Status band: pinned to the bottom, never zoomed, one font size above the body text.
  if (st.band) {
    amber.clipY = H;
    const b = GRID.band;
    const y = OY + LAYOUT.bandTextY * sc;
    const colX = (c) => OX + c * b.w * sc;
    const dot = glyph('s', '·');
    for (let x = 24; x < REF.w - 24; x += 16) stamp(amber, dot, false, OX + x * sc, OY + LAYOUT.sceneBottom * sc, gw * sc, gh * sc, 0.26);
    const c0 = LAYOUT.bandCol0;
    let c = c0;
    // Reverse-video label: a dimmer solid block so its bloom does not fill the carved bold letters back in.
    for (const ch of st.band.label) {
      stampRect(amber, colX(c), y, b.w * sc, b.h * sc, 0.56);
      if (ch !== ' ') stamp(amber, glyph('s', ch), true, colX(c), y, b.w * sc, b.h * sc, -0.56);
      c++;
    }
    stamp(amber, glyph('s', st.band.prompt), false, colX(c + 1), y, b.w * sc, b.h * sc, 0.88);
    for (const ph of st.band.phases) {
      let wc = c + 3;
      for (const word of ph.words) {
        drawString(amber, word.text, Infinity, 's', colX(wc), y, b.w * sc, b.h * sc, () => 0.95 * ph.fade * flash(word.at));
        wc += [...word.text].reduce((n, ch) => n + (isWide(ch) ? 2 : 1), 0) + 1;
      }
      if (ph.progress !== null) {
        const filled = Math.floor(ph.progress * 10 + 1e-6);
        for (let k = 0; k < 10; k++) {
          const ch = k < filled ? 'I' : '·';
          stamp(amber, glyph('s', ch), k < filled, colX(wc + k), y, b.w * sc, b.h * sc, (k < filled ? 0.9 : 0.35) * ph.fade);
        }
        drawString(amber, `${Math.floor(ph.progress * 100)}%`, Infinity, 's', colX(wc + 11), y, b.w * sc, b.h * sc, () => 0.8 * ph.fade);
      }
    }
  }

  const p = st.power;
  return {
    amber: applyPower(amber.buf, W, H, p, sc, true),
    cold: cold ? applyPower(cold.buf, W, H, p, sc, false) : null,
  };
}

/** Power on / off: the raster opens from a dot to a line to the full screen, and collapses back. */
function applyPower(buf, W, H, p, sc, withBeam) {
  if (p.sx >= 1 && p.sy >= 1 && !p.line && !p.dot) return buf;
  const out = new Float32Array(W * H);
  const cx = W / 2;
  const cy = H / 2;
  if (p.sx > 0.002 && p.sy > 0.002) {
    for (let y = 0; y < H; y++) {
      const syr = Math.round(cy + (y + 0.5 - cy) / p.sy - 0.5);
      if (syr < 0 || syr >= H) continue;
      for (let x = 0; x < W; x++) {
        const sxr = Math.round(cx + (x + 0.5 - cx) / p.sx - 0.5);
        if (sxr >= 0 && sxr < W) out[y * W + x] = buf[syr * W + sxr] * p.boost;
      }
    }
  }
  if (!withBeam) return out;
  if (p.line > 0 && p.sx > 0) {
    const halfW = p.sx * W * 0.5;
    const thick = Math.max(1.2 * sc, p.sy * H * 0.5);
    const yr = Math.ceil(thick * 3);
    for (let y = Math.max(0, Math.floor(cy - yr)); y < Math.min(H, Math.ceil(cy + yr)); y++) {
      const wy = Math.exp(-(((y + 0.5 - cy) / thick) ** 2));
      for (let x = 0; x < W; x++) {
        const wx = Math.min(1, Math.max(0, (halfW - Math.abs(x + 0.5 - cx)) / (3 * sc)));
        out[y * W + x] += 1.3 * p.line * wy * wx;
      }
    }
  }
  if (p.dot > 0) {
    const sig = (2 + 5 * p.dot) * sc;
    const r = Math.ceil(sig * 4);
    for (let y = Math.max(0, Math.floor(cy - r)); y < Math.min(H, Math.ceil(cy + r)); y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x < Math.min(W, Math.ceil(cx + r)); x++) {
        const d2 = (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2;
        out[y * W + x] += 1.8 * p.dot * Math.exp(-d2 / (2 * sig * sig));
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- phosphor screen physics

const LUT_N = 1024;
const LUT_MAX = 2.4;
const lutCache = new Map();

function lutFrom(stops) {
  const lut = new Uint8Array(LUT_N * 3);
  for (let i = 0; i < LUT_N; i++) {
    const e = (i / (LUT_N - 1)) * LUT_MAX;
    let k = 0;
    while (k < stops.length - 2 && e > stops[k + 1][0]) k++;
    const [e0, c0] = stops[k];
    const [e1, c1] = stops[k + 1];
    const f = Math.min(1, Math.max(0, (e - e0) / (e1 - e0)));
    for (let ch = 0; ch < 3; ch++) lut[i * 3 + ch] = Math.round(c0[ch] + (c1[ch] - c0[ch]) * f);
  }
  return lut;
}

const toWhite = (c, k) => c.map((v) => v + (255 - v) * k);

/** One phosphor, many brightnesses: glass -> deep orange -> amber -> cream. */
function amberLut(color) {
  const key = `a|${color}`;
  if (!lutCache.has(key)) {
    const P = parseHexColor(color, [255, 177, 61]);
    lutCache.set(key, lutFrom([
      [0, [6, 4, 3]],
      [0.05, [16, 8, 4]],
      [0.15, [P[0] * 0.24, P[1] * 0.11, P[2] * 0.05]],
      [0.35, [P[0] * 0.66, P[1] * 0.36, P[2] * 0.13]],
      [0.65, P],
      [1, toWhite(P, 0.42)],
      [1.45, toWhite(P, 0.78)],
      [LUT_MAX, toWhite(P, 0.94)],
    ]));
  }
  return lutCache.get(key);
}

function coldLut(color) {
  const key = `c|${color}`;
  if (!lutCache.has(key)) {
    const A = parseHexColor(color, [191, 228, 255]);
    lutCache.set(key, lutFrom([
      [0, [0, 0, 0]],
      [0.3, [A[0] * 0.1, A[1] * 0.2, A[2] * 0.36]],
      [0.9, A],
      [1.6, toWhite(A, 0.35)],
      [LUT_MAX, toWhite(A, 0.7)],
    ]));
  }
  return lutCache.get(key);
}

function boxH(src, dst, w, h, r) {
  const inv = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += src[row + (k < 0 ? 0 : k >= w ? w - 1 : k)];
    for (let x = 0; x < w; x++) {
      dst[row + x] = acc * inv;
      const add = x + r + 1;
      const sub = x - r;
      acc += src[row + (add >= w ? w - 1 : add)] - src[row + (sub < 0 ? 0 : sub)];
    }
  }
}

function boxV(src, dst, w, h, r) {
  const inv = 1 / (2 * r + 1);
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += src[(k < 0 ? 0 : k >= h ? h - 1 : k) * w + x];
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = acc * inv;
      const add = y + r + 1;
      const sub = y - r;
      acc += src[(add >= h ? h - 1 : add) * w + x] - src[(sub < 0 ? 0 : sub) * w + x];
    }
  }
}

// Three box passes ~ a Gaussian.
function blur3(a, w, h, r) {
  const tmp = new Float32Array(a.length);
  for (let k = 0; k < 3; k++) {
    boxH(a, tmp, w, h, r);
    boxV(tmp, a, w, h, r);
  }
  return a;
}

function half(src, w, h) {
  const w2 = Math.ceil(w / 2);
  const h2 = Math.ceil(h / 2);
  const out = new Float32Array(w2 * h2);
  for (let y = 0; y < h2; y++) {
    const ya = 2 * y;
    const yb = Math.min(h - 1, ya + 1);
    for (let x = 0; x < w2; x++) {
      const xa = 2 * x;
      const xb = Math.min(w - 1, xa + 1);
      out[y * w2 + x] = 0.25 * (src[ya * w + xa] + src[ya * w + xb] + src[yb * w + xa] + src[yb * w + xb]);
    }
  }
  return { buf: out, w: w2, h: h2 };
}

/** Bloom fed above a knee, so only bright glyphs spill wide; three scales cover grain, text and title cells. */
function bloomStack(E, W, H, sc, glow) {
  const n = W * H;
  const S = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const e = E[i] > 0.25 ? E[i] - 0.25 : 0;
    S[i] = e * (e < 1.35 ? e + 0.25 : 1.6);
  }
  const d2 = half(S, W, H);
  const d4 = half(d2.buf, d2.w, d2.h);
  blur3(S, W, H, Math.max(1, Math.round(2 * sc)));
  blur3(d2.buf, d2.w, d2.h, Math.max(1, Math.round(3 * sc)));
  blur3(d4.buf, d4.w, d4.h, Math.max(1, Math.round(4 * sc)));
  const e1 = new Float32Array(n);
  for (let i = 0; i < n; i++) e1[i] = (E[i] > 0 ? E[i] : 0) + glow * 0.7 * S[i];
  return { e1, d2, d4 };
}

function bil(buf, w, h, x, y) {
  const xx = x < 0 ? 0 : x > w - 1 ? w - 1 : x;
  const yy = y < 0 ? 0 : y > h - 1 ? h - 1 : y;
  const x0 = xx | 0;
  const y0 = yy | 0;
  const x1 = x0 + 1 < w ? x0 + 1 : x0;
  const y1 = y0 + 1 < h ? y0 + 1 : y0;
  const fx = xx - x0;
  const fy = yy - y0;
  const a = buf[y0 * w + x0] + (buf[y0 * w + x1] - buf[y0 * w + x0]) * fx;
  const b = buf[y1 * w + x0] + (buf[y1 * w + x1] - buf[y1 * w + x0]) * fx;
  return a + (b - a) * fy;
}

function sampleBloom(B, g, xs, ys) {
  return bil(B.e1, B.W, B.H, xs, ys)
    + g * (0.8 * bil(B.d2.buf, B.d2.w, B.d2.h, (xs + 0.5) / 2 - 0.5, (ys + 0.5) / 2 - 0.5)
      + 1.5 * bil(B.d4.buf, B.d4.w, B.d4.h, (xs + 0.5) / 4 - 0.5, (ys + 0.5) / 4 - 0.5));
}

const GAP_LUT = (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) lut[i] = (0.5 + 0.5 * Math.cos((2 * Math.PI * i) / 256)) ** 4;
  return lut;
})();

/**
 * The screen layer over everything: bloom, barrel-curved glass with round corners, thin scanlines (pressed down
 * where bright, visible where dark), darker edges, flicker, grain and a faint corner reflection. Output RGBA.
 */
export function phosphorScreen(amberE, coldE, W, H, params, info = {}) {
  const sc = Math.min(W / REF.w, H / REF.h);
  const g = params.glow;
  const A = { ...bloomStack(amberE, W, H, sc, g), W, H };
  const C = coldE ? { ...bloomStack(coldE, W, H, sc, g), W, H } : null;
  const la = amberLut(params.phosphorColor);
  const lc = coldLut(params.accentColor);
  const out = new Uint8ClampedArray(W * H * 4);
  const hw = W / 2;
  const hh = H / 2;
  const k = params.curvature;
  const R = Math.max(2, 30 * sc);
  const edgeW = Math.max(2, 60 * sc);
  const period = Math.max(2, 6 * sc);
  const depth = params.scanline;
  const flick = 1 + (info.flicker ?? 0);
  const frame = info.frame ?? 0;
  const lutScale = (LUT_N - 1) / LUT_MAX;
  // Corner reflection: a faint warm smear in the top-left of the glass (screen space, not warped).
  const rcx = 0.17 * W;
  const rcy = 0.15 * H;
  const rca = Math.cos(-0.45);
  const rsa = Math.sin(-0.45);
  const ra = 0.15 * W;
  const rb = 0.05 * H;
  for (let y = 0; y < H; y++) {
    const q = (y + 0.5 - hh) / hh;
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      const p = (x + 0.5 - hw) / hw;
      const ps = p * (1 + k * q * q);
      const qs = q * (1 + k * p * p);
      const ax = Math.abs(ps) * hw - (hw - R);
      const ay = Math.abs(qs) * hh - (hh - R);
      const d = (ax > 0 || ay > 0 ? Math.hypot(ax > 0 ? ax : 0, ay > 0 ? ay : 0) : Math.max(ax, ay)) - R;
      const cover = d < -0.6 ? 1 : d > 0.6 ? 0 : 0.5 - d / 1.2;
      out[o + 3] = 255;
      if (cover <= 0) {
        out[o] = 3; out[o + 1] = 2; out[o + 2] = 2;
        continue;
      }
      const xs = hw + ps * hw - 0.5;
      const ys = hh + qs * hh - 0.5;
      const a = Math.max(0, sampleBloom(A, g, xs, ys)); // box-blur residue can dip to -1e-17; sqrt below needs >= 0
      const L = a < 1 ? a : 1;
      const ph = (ys + 0.5) / period;
      const gap = GAP_LUT[((ph - Math.floor(ph)) * 256) | 0];
      const scan = 1 - depth * gap * (1 - Math.sqrt(L));
      const e = -d >= edgeW ? 1 : (-d / edgeW) * (-d / edgeW) * (3 - 2 * (-d / edgeW));
      const vig = (1 - 0.2 * (p * p + q * q)) * (0.42 + 0.58 * e) * scan * flick;
      let F = (0.05 + a) * vig + (hash3d(x, y, frame, 9) - 0.5) * 0.03;
      F = F < 0 ? 0 : F;
      const ia = Math.min(LUT_N - 1, (F * lutScale) | 0) * 3;
      let r = la[ia];
      let gg = la[ia + 1];
      let b = la[ia + 2];
      if (C) {
        const Fc = Math.max(0, sampleBloom(C, g, xs, ys)) * vig;
        if (Fc > 0.002) {
          const ic = Math.min(LUT_N - 1, (Fc * lutScale) | 0) * 3;
          r += lc[ic]; gg += lc[ic + 1]; b += lc[ic + 2];
        }
      }
      const dx = x - rcx;
      const dy = y - rcy;
      const ru = (dx * rca - dy * rsa) / ra;
      const rv = (dx * rsa + dy * rca) / rb;
      const rr = ru * ru + rv * rv;
      if (rr < 9) {
        const m = 0.05 * Math.exp(-rr);
        r += m * 150; gg += m * 136; b += m * 120;
      }
      out[o] = 3 + (r - 3) * cover;
      out[o + 1] = 2 + (gg - 2) * cover;
      out[o + 2] = 2 + (b - 2) * cover;
    }
  }
  return out;
}

/** Any frame -> glyph grid: per-cell brightness picks a glyph off the ink ladder; brighter edge cells get the rim. */
function glyphify(rgba, w, h) {
  const cw = Math.max(4, Math.round(w / 160));
  const ch = cw * 2;
  const cols = Math.ceil(w / cw);
  const rows = Math.ceil(h / ch);
  const sum = new Float32Array(cols * rows);
  const cnt = new Float32Array(cols * rows);
  for (let y = 0; y < h; y++) {
    const r = (y / ch) | 0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const c = r * cols + ((x / cw) | 0);
      sum[c] += (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
      cnt[c] += 1;
    }
  }
  const lum = sum.map((s, i) => s / Math.max(1, cnt[i]));
  const layer = newLayer(w, h);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const L = lum[r * cols + c];
      let nmin = L;
      if (c > 0) nmin = Math.min(nmin, lum[r * cols + c - 1]);
      if (c < cols - 1) nmin = Math.min(nmin, lum[r * cols + c + 1]);
      if (r > 0) nmin = Math.min(nmin, lum[(r - 1) * cols + c]);
      if (r < rows - 1) nmin = Math.min(nmin, lum[(r + 1) * cols + c]);
      const gl = glyphForLevel(L, hash2d(c, r, 31), { rim: L > 0.3 && L - nmin > 0.22 });
      if (gl) stamp(layer, glyph('s', gl.ch), gl.bold, c * cw, r * ch, cw, ch, gl.energy);
    }
  }
  return layer.buf;
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let state = null;
  return {
    apply(frame, dt = 0) {
      state = evaluate(ctx, params, frame, dt).styleState;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? state ?? evaluate(ctx, params, 0, 0).styleState;
        const { amber, cold } = composeFrame(st, W, H);
        const img = ctx2d.createImageData(W, H);
        img.data.set(phosphorScreen(amber, cold, W, H, st.params ?? params, st));
        ctx2d.putImageData(img, 0, 0);
      },
      process(rgba, size) {
        if (!state) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
        const [w, h] = checkRgba(rgba, size, CARD_ID);
        return phosphorScreen(glyphify(rgba, w, h), null, w, h, params, state);
      },
    },
    dispose() {
      state = null;
    },
  };
}
