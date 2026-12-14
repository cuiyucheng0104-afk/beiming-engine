// 来源：本文件参考 肖雄 sy-style-100 固定快照里 13-pixel 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/13-pixel/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/coarse-tile-sprites comp implementation:
// 100% pure-code 10s pixel-art film "北冥观潮 · 归灯塔" on a 320x180 indexed-palette grid
// (nearest-neighbor 4x upscale to 1280x720) + coarse-tile indexed-palette Bayer pixelizer.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeOutBack, lerp } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { BAYER_4X4, mixRgb, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import {
  ARCH_BRIDGE,
  BAY_INLET,
  bridgeDeckY,
  CAPE_START_X,
  CAPE_Y,
  CARD_ID,
  evaluate,
  groundHeightAt,
  LOGIC_H,
  LOGIC_W,
  PARAMS_SPEC,
  PEARL_POS,
  QUAY_Y,
  SKIFF_CENTERS,
  skiffBobAt,
  TOWER_CENTER_X,
} from './evaluate.mjs';

// 12 color-shifted indexed palette ramps (stride = 8 slots -> packed uint8 code)
const R_NIGHT = 0;
const R_TWILIGHT = 1;
const R_HORIZON = 2;
const R_MOSS = 3;
const R_TIDE = 4;
const R_TIMBER = 5;
const R_STONE = 6;
const R_CRIMSON = 7;
const R_BAMBOO = 8;
const R_LANTERN = 9;
const R_TUNIC = 10;
const R_WHITE = 11;
const RAMP_COUNT = 12;

// Depth layer registry for selective palette-index ramp bumping
const LAYER_SKY = 0;
const LAYER_FAR = 1;
const LAYER_BAY = 2;
const LAYER_SLUICE = 3;
const LAYER_GANTRY = 4;
const LAYER_STAGE = 5;
const LAYER_SPRITE = 6;
const LAYER_FG = 7;
const LAYER_HUD = 9;

// Compact 5x7 pixel font for HUD counts, "+1", and banner caption
const GLYPH_5X7 = Object.freeze({
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  x: ['00000', '00000', '10001', '01010', '00100', '01010', '10001'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
});

// Hand-crafted 16x16 coarse-pixel CJK glyphs for "北冥归灯"
const GLYPH_CJK_16 = Object.freeze({
  北: [
    '0000011001100000',
    '0000011001100000',
    '0000011001100010',
    '0000011001100110',
    '0111111001101100',
    '0111111001111000',
    '0000011001110000',
    '0000011001100000',
    '0000011001100000',
    '0000111001100000',
    '0011111001100011',
    '1111011001100011',
    '1100011001100011',
    '0000011001111111',
    '0000011000111110',
    '0000011000000000',
  ],
  冥: [
    '0111111111111110',
    '0111111111111110',
    '0110000000000110',
    '0110111111110110',
    '0000110000110000',
    '0000111111110000',
    '0000110000110000',
    '0000111111110000',
    '0000000110000000',
    '0000000110000000',
    '1111111111111111',
    '1111111111111111',
    '0000110000110000',
    '0001100000011000',
    '0011000000001100',
    '0110000000000110',
  ],
  归: [
    '0000110000000000',
    '0000110011111110',
    '0000110011111110',
    '0110110000000110',
    '0110110000000110',
    '0110110000000110',
    '0110110011111110',
    '0110110011111110',
    '0110110000000110',
    '0110110000000110',
    '0110110000000110',
    '0000110000000110',
    '0001100011111110',
    '0001100011111110',
    '0011000000000000',
    '0110000000000000',
  ],
  灯: [
    '0001100000000000',
    '0001100111111111',
    '0001100111111111',
    '0001101000011000',
    '1101111000011000',
    '1101110000011000',
    '1101100000011000',
    '1101100000011000',
    '0001100000011000',
    '0001110000011000',
    '0011111000011000',
    '0011011000011000',
    '0110001100011000',
    '0110000011011000',
    '1100000001111000',
    '1000000000110000',
  ],
});

// Beiming dusk sky bands (deeper pelagic indigo -> violet dusk -> glowing amber-coral horizon)
const SKY_BANDS = Object.freeze([
  [0, R_NIGHT, 0],
  [22, R_NIGHT, 1],
  [44, R_NIGHT, 2],
  [62, R_NIGHT, 3],
  [76, R_TWILIGHT, 2],
  [90, R_TWILIGHT, 3],
  [101, R_HORIZON, 2],
  [111, R_HORIZON, 3],
  [121, R_HORIZON, 4],
  [180, R_HORIZON, 4],
]);

// Big Dipper (Beidou) celestial constellation perched in upper-left/mid sky clear of banner caption
const BEIDOU_STARS = Object.freeze([
  [104, 15], [120, 13], [134, 18], [148, 22],
  [150, 31], [166, 32], [168, 21],
]);

// Distant whale-back sea islands (Kun-spine ridges)
const SEA_ISLES = Object.freeze([
  [36, 36, 48],
  [132, 48, 72],
  [234, 34, 54],
  [338, 52, 82],
  [444, 38, 56],
]);

// Moored / sailing distant Beiming junk boats
const DISTANT_JUNKS = Object.freeze([
  { wx: 62, scale: 1.0, speed: 1.4, phase: 0.4 },
  { wx: 184, scale: 0.85, speed: -1.1, phase: 1.9 },
  { wx: 312, scale: 1.05, speed: 1.2, phase: 3.1 },
  { wx: 446, scale: 0.9, speed: -0.9, phase: 4.6 },
]);

// Tall harbor timber lantern gantries & tiled eaves posts (replaces forest trees completely)
const HARBOR_GANTRIES = Object.freeze([88, 316, 548, 782]);

// Floating sea-fireflies above harbor waters
const SEA_FIREFLIES = Object.freeze(
  Array.from({ length: 14 }, (_, idx) => ({
    wx: 48 + idx * 66 + hash1d(idx * 17 + 3, 'fly-x') * 34,
    wy: 96 + hash1d(idx * 29 + 5, 'fly-y') * 34,
    phase: hash1d(idx * 41 + 11, 'fly-p') * Math.PI * 2,
  })),
);

function packRgba32(rgb) {
  return (0xff000000 | ((rgb[2] & 255) << 16) | ((rgb[1] & 255) << 8) | (rgb[0] & 255)) >>> 0;
}

function makeShiftedRamp6(baseHex, deepShadow, brightTip) {
  const mid = parseHexColor(baseHex, [220, 76, 63]);
  return [
    mixRgb(deepShadow, mid, 0.24),
    mixRgb(deepShadow, mid, 0.50),
    mixRgb(deepShadow, mid, 0.78),
    mid,
    mixRgb(mid, brightTip, 0.42),
    mixRgb(mid, brightTip, 0.76),
  ];
}

function makeShiftedRamp7(baseHex, abyssRgb, foamRgb) {
  const mid = parseHexColor(baseHex, [52, 178, 172]);
  return [
    mixRgb(abyssRgb, mid, 0.14),
    mixRgb(abyssRgb, mid, 0.30),
    mixRgb(abyssRgb, mid, 0.52),
    mixRgb(abyssRgb, mid, 0.78),
    mid,
    mixRgb(mid, foamRgb, 0.46),
    mixRgb(mid, foamRgb, 0.80),
  ];
}

export function buildPaletteBank(accentHue = '#dc4c3f', waterColor = '#34b2ac') {
  const ramps = [
    // 0: Deep Beiming night blue
    [[7, 9, 26], [13, 17, 45], [21, 27, 70], [32, 42, 98], [46, 60, 128], [68, 86, 156]],
    // 1: Dusk plum-violet
    [[26, 18, 48], [48, 29, 74], [76, 43, 100], [114, 58, 124], [158, 82, 140], [204, 118, 154]],
    // 2: Sea-horizon ember orange
    [[74, 29, 44], [134, 52, 56], [194, 88, 60], [238, 138, 76], [252, 188, 104], [255, 228, 162]],
    // 3: Seaweed / coastal lichen green
    [[9, 32, 28], [16, 52, 40], [26, 78, 54], [40, 108, 66], [66, 146, 78], [112, 186, 86], [172, 224, 112]],
    // 4: Dynamic Beiming tide & waterfall cyan-teal
    makeShiftedRamp7(waterColor, [7, 24, 38], [220, 250, 244]),
    // 5: Weathered ship & pier timber
    [[24, 14, 12], [44, 26, 19], [72, 42, 29], [108, 65, 41], [148, 95, 58], [196, 142, 88]],
    // 6: Seawall blue-gray granite
    [[19, 22, 35], [35, 41, 62], [56, 65, 92], [86, 98, 126], [128, 140, 166], [182, 192, 212]],
    // 7: Dynamic crimson cape & harbor lantern accent
    makeShiftedRamp6(accentHue, [38, 10, 24], [255, 198, 174]),
    // 8: Woven bamboo hat & warm skin
    [[96, 62, 42], [146, 98, 66], [196, 144, 102], [232, 188, 142], [250, 226, 194]],
    // 9: Warm lantern gold
    [[58, 38, 8], [122, 86, 14], [192, 142, 24], [242, 201, 74], [255, 239, 154], [255, 252, 226]],
    // 10: Sea-mist indigo-teal tunic
    [[14, 28, 42], [24, 52, 74], [38, 84, 110], [58, 124, 150], [98, 168, 190], [164, 218, 232]],
    // 11: Frost & pure highlight white
    [[232, 242, 248], [255, 255, 255]],
  ];

  const rampLens = new Uint8Array(RAMP_COUNT);
  const rgba32 = new Uint32Array(RAMP_COUNT * 8);
  const rgbList = [];
  const codeList = [];

  for (let r = 0; r < RAMP_COUNT; r++) {
    const rp = ramps[r];
    rampLens[r] = rp.length;
    for (let s = 0; s < 8; s++) {
      const rgb = rp[Math.min(rp.length - 1, s)];
      rgba32[(r << 3) | s] = packRgba32(rgb);
    }
    for (let s = 0; s < rp.length; s++) {
      rgbList.push(rp[s]);
      codeList.push((r << 3) | s);
    }
  }

  return {
    ramps,
    rampLens,
    rgba32,
    rgbList,
    codeList,
    code(ramp, step) {
      const lim = rampLens[ramp] - 1;
      const clamped = step < 0 ? 0 : step > lim ? lim : step | 0;
      return (ramp << 3) | clamped;
    },
  };
}

function smoothNoise1d(x, seed = 13) {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return lerp(hash1d(i, seed), hash1d(i + 1, seed), u);
}

class PixelSurface {
  constructor(w, h, palette, ditherStrength) {
    this.w = w;
    this.h = h;
    this.pal = palette;
    this.dither = clamp(ditherStrength, 0, 1);
    this.idx = new Uint8Array(w * h);
    this.layer = new Uint8Array(w * h);
  }

  c(ramp, step) {
    return this.pal.code(ramp, step);
  }

  bay(x, y) {
    const raw = BAYER_4X4[((y & 3) << 2) | (x & 3)];
    return lerp(0.5, raw, this.dither);
  }

  plot(x, y, code, layer) {
    const ix = x | 0;
    const iy = y | 0;
    if (ix < 0 || iy < 0 || ix >= this.w || iy >= this.h) return;
    const pos = iy * this.w + ix;
    this.idx[pos] = code;
    this.layer[pos] = layer;
  }

  elevate(x, y, delta, minLayer) {
    const ix = x | 0;
    const iy = y | 0;
    if (ix < 0 || iy < 0 || ix >= this.w || iy >= this.h) return;
    const pos = iy * this.w + ix;
    if (this.layer[pos] < minLayer) return;
    const cur = this.idx[pos];
    const ramp = cur >> 3;
    const step = (cur & 7) + delta;
    this.idx[pos] = this.pal.code(ramp, step);
  }

  drawAsciiText(str, x, y, fillCode, scale = 1, outlineCode = null) {
    const outCol = outlineCode ?? this.c(R_NIGHT, 0);
    const chars = [...str];
    const stamp = (ox, oy, col) => {
      for (let k = 0; k < chars.length; k++) {
        const g = GLYPH_5X7[chars[k]] ?? GLYPH_5X7[' '];
        for (let row = 0; row < 7; row++) {
          const line = g[row];
          for (let colIdx = 0; colIdx < 5; colIdx++) {
            if (line[colIdx] !== '1') continue;
            for (let sy = 0; sy < scale; sy++) {
              for (let sx = 0; sx < scale; sx++) {
                this.plot(x + ox + (k * 6 + colIdx) * scale + sx, y + oy + row * scale + sy, col, LAYER_HUD);
              }
            }
          }
        }
      }
    };
    const offsets = [[-1, 0], [1, 0], [0, -1], [0, 1], [1, 1], [2, 2]];
    for (let i = 0; i < offsets.length; i++) {
      stamp(offsets[i][0], offsets[i][1], outCol);
    }
    stamp(0, 0, fillCode);
  }

  drawCjkChar16(ch, x, y, fillCode, hiCode, outlineCode) {
    const grid = GLYPH_CJK_16[ch];
    if (!grid) return;
    const outCol = outlineCode ?? this.c(R_NIGHT, 0);
    const stamp = (ox, oy, col, useHighlight) => {
      for (let row = 0; row < 16; row++) {
        const line = grid[row];
        for (let colIdx = 0; colIdx < 16; colIdx++) {
          if (line[colIdx] !== '1') continue;
          const pick = useHighlight && row < 4 ? hiCode : col;
          this.plot(x + ox + colIdx, y + oy + row, pick, LAYER_HUD);
        }
      }
    };
    const offsets = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1], [2, 2]];
    for (let i = 0; i < offsets.length; i++) {
      stamp(offsets[i][0], offsets[i][1], outCol, false);
    }
    stamp(0, 0, fillCode, true);
  }

  writeRgba32(u32Out) {
    const tbl = this.pal.rgba32;
    const buf = this.idx;
    for (let i = 0; i < buf.length; i++) {
      u32Out[i] = tbl[buf[i]];
    }
  }
}

/* ==================== Layer 0: Dithered Night-Sea Sky, Unobstructed Moon & Beidou Stars ==================== */
function paintNightSeaSky(sf, t) {
  const W = sf.w;
  const H = sf.h;
  for (let y = 0; y < H; y++) {
    let seg = 0;
    while (seg < SKY_BANDS.length - 2 && y >= SKY_BANDS[seg + 1][0]) seg++;
    const a = SKY_BANDS[seg];
    const b = SKY_BANDS[seg + 1];
    const frac = (y - a[0]) / Math.max(1, b[0] - a[0]);
    const cA = sf.c(a[1], a[2]);
    const cB = sf.c(b[1], b[2]);
    for (let x = 0; x < W; x++) {
      const pick = sf.bay(x, y) < frac ? cB : cA;
      const pos = y * W + x;
      sf.idx[pos] = pick;
      sf.layer[pos] = LAYER_SKY;
    }
  }

  // Luminous full moon placed in clear upper-left sky (never obscured by harbor gantries!)
  const moonX = 68;
  const moonY = 30;
  for (let dy = -17; dy <= 17; dy++) {
    for (let dx = -17; dx <= 17; dx++) {
      const dist = Math.hypot(dx, dy);
      if (dist <= 9.2) {
        const mare = Math.hypot(dx + 2.6, dy - 1.9) < 2.4
          || Math.hypot(dx - 2.8, dy + 2.5) < 1.8
          || Math.hypot(dx - 3.2, dy - 3.1) < 1.3;
        const col = mare
          ? sf.c(R_LANTERN, 4)
          : (dx + dy < -4.8 ? sf.c(R_WHITE, 1) : sf.c(R_LANTERN, 5));
        sf.plot(moonX + dx, moonY + dy, col, LAYER_SKY);
      } else if (dist < 15.5 && sf.bay(moonX + dx, moonY + dy) < (15.5 - dist) / 6.5) {
        sf.elevate(moonX + dx, moonY + dy, 1, LAYER_SKY);
      }
    }
  }

  // Background starfield (keep upper banner caption band free of distracting bright cross glints)
  for (let i = 0; i < 105; i++) {
    const sx = Math.floor(hash1d(i * 11 + 1, 'star-x') * W);
    const sy = Math.floor(Math.pow(hash1d(i * 19 + 3, 'star-y'), 1.55) * 86);
    if (Math.hypot(sx - moonX, sy - moonY) < 17) continue;
    if (sx >= 112 && sx <= 198 && sy >= 38 && sy <= 52) continue;
    const cycle = (hash1d(i * 23 + 7, 'star-p') + t * (0.55 + hash1d(i, 'star-s') * 1.25)) % 1;
    if (cycle > 0.87) continue;
    const isCross = hash1d(i * 31 + 5, 'star-b') > 0.90;
    const coreCol = hash1d(i * 37 + 9, 'star-c') > 0.48 ? sf.c(R_WHITE, 1) : sf.c(R_TIDE, 6);
    sf.plot(sx, sy, coreCol, LAYER_SKY);
    if (isCross && cycle < 0.48) {
      const armCol = sf.c(R_TIDE, 5);
      sf.plot(sx - 1, sy, armCol, LAYER_SKY);
      sf.plot(sx + 1, sy, armCol, LAYER_SKY);
      sf.plot(sx, sy - 1, armCol, LAYER_SKY);
      sf.plot(sx, sy + 1, armCol, LAYER_SKY);
    }
  }

  // Beiming signature Big Dipper (Beidou) bright constellation with twinkling cross glints
  for (let i = 0; i < BEIDOU_STARS.length; i++) {
    const [bx, by] = BEIDOU_STARS[i];
    const pulse = (Math.sin(t * 2.4 + i * 0.9) + 1) * 0.5;
    sf.plot(bx, by, sf.c(R_WHITE, 1), LAYER_SKY);
    if (pulse > 0.35) {
      const glow = pulse > 0.72 ? sf.c(R_TIDE, 6) : sf.c(R_TIDE, 4);
      sf.plot(bx - 1, by, glow, LAYER_SKY);
      sf.plot(bx + 1, by, glow, LAYER_SKY);
      sf.plot(bx, by - 1, glow, LAYER_SKY);
      sf.plot(bx, by + 1, glow, LAYER_SKY);
    }
  }
}

/* ==================== Layer 1: Distant Kun-Spine Sea Islands (Parallax 0.14) ==================== */
function paintSeaIsles(sf, camX) {
  const off = camX * 0.14;
  for (let x = 0; x < sf.w; x++) {
    const wx = x + off;
    let maxH = 0;
    let litLeft = false;
    let mistCap = -1;
    for (let i = 0; i < SEA_ISLES.length; i++) {
      const [cx, h, span] = SEA_ISLES[i];
      const dx = wx - cx;
      if (Math.abs(dx) >= span) continue;
      // Smooth whale-back ridge profile (Kun-spine silhouette)
      const u = dx / span;
      const arch = Math.cos(u * Math.PI * 0.5);
      const ridge = h * Math.pow(arch, 1.35) + (smoothNoise1d(wx * 0.22 + cx, 23) - 0.5) * 3.0;
      if (ridge > maxH) {
        maxH = ridge;
        litLeft = dx < 0; // Moon is in upper-left sky -> left slopes catch moonlight
        mistCap = h > 42 ? ridge - (h - 9) : -1;
      }
    }
    if (maxH <= 1) continue;
    const topY = Math.round(122 - maxH);
    for (let y = Math.max(0, topY); y < 126; y++) {
      let col = sf.c(R_TWILIGHT, 1);
      if (litLeft && y - topY < 3 + Math.floor(smoothNoise1d(wx * 0.4, 31) * 2)) {
        col = sf.c(R_TWILIGHT, 2);
      }
      // Subtle moonlit violet mist rim along high island crests (keeps lighthouse core as brightest white anchor)
      if (mistCap > 0 && y - topY < mistCap * 0.55 && sf.bay(x, y) < 0.72 - ((y - topY) / (mistCap + 1)) * 0.5) {
        col = litLeft ? sf.c(R_TWILIGHT, 3) : sf.c(R_TWILIGHT, 2);
      }
      if (y > 115 && sf.bay(x, y) < (y - 115) / 10) {
        col = sf.c(R_TWILIGHT, 0);
      }
      sf.plot(x, y, col, LAYER_FAR);
    }
  }
}

/* ==================== Layer 2: Distant Night Ocean & Sailing Beiming Junks (Parallax 0.30) ==================== */
function paintDistantHarborSea(sf, camX, t) {
  const off = camX * 0.30;
  const seaTop = 122;

  // Vast Beiming night ocean band with moonlit glitter path beneath moonX=68
  for (let y = seaTop; y < sf.h; y++) {
    const dy = y - seaTop;
    for (let x = 0; x < sf.w; x++) {
      const wx = x + off;
      const baseCol = dy < 4 ? sf.c(R_NIGHT, 2) : (dy < 12 ? sf.c(R_NIGHT, 1) : sf.c(R_TIDE, 0));
      let col = baseCol;
      // Moon shimmer column on the open sea
      const moonSpread = 14 + dy * 0.7;
      const dxMoon = Math.abs(x - 68);
      if (dxMoon < moonSpread && dy < 22) {
        const wave = Math.sin(wx * 0.25 + dy * 1.4 - t * 3.5);
        if (wave > 0.55 && sf.bay(x, y) < (1 - dxMoon / moonSpread) * 0.85) {
          col = dy < 7 ? sf.c(R_LANTERN, 4) : sf.c(R_TIDE, 4);
        }
      } else if (dy > 2 && dy < 18 && ((Math.floor(wx * 0.14 + dy * 0.9 - t * 2.1) % 7) + 7) % 7 === 0) {
        if (hash2d(Math.floor(wx / 4), y, 37) > 0.65) col = sf.c(R_NIGHT, 3);
      }
      sf.plot(x, y, col, LAYER_BAY);
    }
  }

  // Distant sailing Beiming junk ships with battened lug sails, warm stern lamps, and water reflections
  for (let j = 0; j < DISTANT_JUNKS.length; j++) {
    const ship = DISTANT_JUNKS[j];
    const sx = Math.round(ship.wx + ship.speed * t - off);
    if (sx < -26 || sx > sf.w + 26) continue;
    const bob = Math.round(Math.sin(t * 2.2 + ship.phase) * 0.9);
    const waterLine = seaTop + 3 + (j % 2) * 3 + bob;
    const dir = ship.speed >= 0 ? 1 : -1;
    const s = ship.scale;

    // Curved upturned hull silhouette
    const hullLen = Math.round(13 * s);
    for (let dx = -hullLen; dx <= hullLen; dx++) {
      const lift = Math.abs(dx) > hullLen - 3 ? -1 : 0;
      const bowLift = dx * dir > hullLen - 2 ? -2 : lift;
      sf.plot(sx + dx, waterLine + bowLift, sf.c(R_NIGHT, 0), LAYER_BAY);
      sf.plot(sx + dx, waterLine + 1 + lift, sf.c(R_NIGHT, 1), LAYER_BAY);
      sf.plot(sx + dx, waterLine + 2, sf.c(R_NIGHT, 0), LAYER_BAY);
    }
    // Main mast + stepped Chinese battened lug sail
    const sailH = Math.round(18 * s);
    const sailW = Math.round(9 * s);
    for (let ry = 0; ry < sailH; ry++) {
      sf.plot(sx, waterLine - ry, sf.c(R_NIGHT, 0), LAYER_BAY);
      if (ry >= 3 && ry <= sailH - 2) {
        const wSpan = Math.round(sailW * (1 - ((ry - 3) / sailH) * 0.35));
        const isBatten = ry % 4 === 0;
        for (let dx = -Math.floor(wSpan * 0.4); dx <= Math.ceil(wSpan * 0.7); dx++) {
          const px = sx + dx * dir;
          const col = isBatten ? sf.c(R_NIGHT, 0) : (dx * dir < 0 ? sf.c(R_TWILIGHT, 2) : sf.c(R_NIGHT, 2));
          sf.plot(px, waterLine - ry, col, LAYER_BAY);
        }
      }
    }
    // Stern warm paper lamp & shimmering amber reflection below hull
    const lampX = sx - dir * (hullLen - 2);
    const lampY = waterLine - 3;
    sf.plot(lampX, lampY, sf.c(R_LANTERN, 5), LAYER_BAY);
    sf.plot(lampX, lampY + 1, sf.c(R_CRIMSON, 4), LAYER_BAY);
    for (let ry = 3; ry <= 9; ry += 2) {
      const jit = Math.round(Math.sin(t * 4.5 + ry + j) * 1.2);
      sf.plot(lampX + jit, waterLine + ry, ry < 6 ? sf.c(R_LANTERN, 4) : sf.c(R_HORIZON, 3), LAYER_BAY);
    }
  }
}

/* ==================== Layer 3: Twin-Arch Stone Sea-Sluice Wall & Cycling Tide Falls (Parallax 0.56) ==================== */
function paintTideSluiceWall(sf, camX, t) {
  const off = camX * 0.56;
  const wallL = 336;
  const wallR = 492;
  const arch1 = [368, 392];
  const arch2 = [428, 452];

  for (let x = 0; x < sf.w; x++) {
    const wx = x + off;
    if (wx < wallL || wx > wallR) continue;
    const edgeDist = Math.min(wx - wallL, wallR - wx);
    // Stepped ancient coastal seawall battlements along the top
    const crenel = Math.floor(wx / 10) % 2 === 0 ? 0 : 4;
    const towerBoost = edgeDist < 18 ? -10 : 0;
    const topY = 54 + crenel + towerBoost;

    // Check whether pixel is inside either twin arched sluice opening
    let inArch = false;
    let archEdge = false;
    let archTopY = 999;
    for (const [aL, aR] of [arch1, arch2]) {
      if (wx >= aL && wx < aR) {
        const mid = (aL + aR) * 0.5;
        const half = (aR - aL) * 0.5;
        const norm = (wx - mid) / half;
        archTopY = Math.round(80 - Math.sqrt(Math.max(0, 1 - norm * norm)) * 11);
        inArch = true;
        archEdge = wx === aL || wx === aR - 1;
      }
    }

    for (let y = Math.max(0, topY); y < 140; y++) {
      // Palette-cycled foaming tidal sluice waterfall pouring out of each stone arch
      if (inArch && y >= archTopY + 2) {
        const flow = y * 0.55 - t * 28 + smoothNoise1d(wx * 0.6, 53) * 5 + (wx % 3) * 1.2;
        const band = ((Math.floor(flow) % 5) + 5) % 5;
        const levels = [3, 4, 5, 4, 6];
        let col = sf.c(R_TIDE, levels[band]);
        if (archEdge || y < archTopY + 4) col = sf.c(R_TIDE, 2);
        if (y > 126 && hash2d(Math.floor(wx + t * 14), y, 59) > 0.42) col = sf.c(R_WHITE, 1);
        sf.plot(x, y, col, LAYER_SLUICE);
        continue;
      }
      // Stone voussoir arch ring border
      if (inArch && y >= archTopY && y < archTopY + 2) {
        sf.plot(x, y, sf.c(R_STONE, 0), LAYER_SLUICE);
        continue;
      }

      // Procedural Voronoi cyclopean seawall stone blocks with directional moonlight bevel
      const gx = wx / 13.0 + Math.floor(y / 8) * 0.42;
      const gy = y / 7.5;
      const ix = Math.floor(gx);
      const iy = Math.floor(gy);
      let d1 = 9;
      let d2 = 9;
      let rx = 0;
      let ry = 0;
      for (let ny = -1; ny <= 1; ny++) {
        for (let nx = -1; nx <= 1; nx++) {
          const cx = ix + nx + hash2d(ix + nx, iy + ny, 61) * 0.85;
          const cy = iy + ny + hash2d(iy + ny + 17, ix + nx, 67) * 0.85;
          const d = Math.hypot(gx - cx, (gy - cy) * 1.15);
          if (d < d1) {
            d2 = d1;
            d1 = d;
            rx = gx - cx;
            ry = gy - cy;
          } else if (d < d2) {
            d2 = d;
          }
        }
      }
      const seam = d2 - d1;
      let col;
      if (seam < 0.095) {
        col = sf.c(R_STONE, 0);
      } else {
        const lit = -rx * 0.52 - ry * 0.88; // Lit from upper-left moon
        col = lit > 0.24 ? sf.c(R_STONE, 3) : (lit > -0.14 ? sf.c(R_STONE, 2) : sf.c(R_STONE, 1));
      }
      // Top cornice highlight & hanging sea-moss patches
      if (y === topY) col = sf.c(R_STONE, 4);
      else if (y === topY + 1) col = sf.c(R_STONE, 3);
      else if (y < topY + 5 && hash2d(wx, y, 71) > 0.65) col = sf.c(R_MOSS, 3);
      else if (smoothNoise1d(wx * 0.3 + y * 0.1, 73) > 0.80 && y < topY + 26 && seam > 0.095) {
        col = sf.c(R_MOSS, 2);
      }
      if (y > 120 && sf.bay(x, y) < (y - 120) / 20) col = sf.c(R_STONE, 0);
      sf.plot(x, y, col, LAYER_SLUICE);
    }
  }

  // Twin rising sea-mist clouds beneath the two tide sluices
  for (const [aL, aR] of [arch1, arch2]) {
    for (let i = 0; i < 20; i++) {
      const life = (hash1d(i * 11 + aL, 'sluice-m') + t * (0.38 + hash1d(i + aL, 'sluice-s') * 0.30)) % 1;
      const mx = Math.round(aL - 6 + hash1d(i * 17 + aR, 'sluice-x') * (aR - aL + 12) - off);
      const my = Math.round(136 - life * 26);
      if (sf.bay(mx, my) < 0.80 - life * 0.72) {
        sf.plot(mx, my, life < 0.42 ? sf.c(R_TIDE, 6) : sf.c(R_TIDE, 5), LAYER_SLUICE);
      }
    }
  }
}

/* ==================== Layer 4: Beiming Harbor Timber Gantries, Tiled Eaves & Pennants (Parallax 0.80) ==================== */
function paintHarborGantries(sf, camX, t) {
  const off = camX * 0.80;
  const lampPoints = [];

  for (let idx = 0; idx < HARBOR_GANTRIES.length; idx++) {
    const gx = Math.round(HARBOR_GANTRIES[idx] - off);
    if (gx < -48 || gx > sf.w + 48) continue;
    const side = idx % 2 === 0 ? 1 : -1;

    // Tall timber pier column with iron collars & granite base plinth (leaves top y=0..18 clear for HUD!)
    const halfW = 5;
    for (let y = 26; y < 146; y++) {
      const flare = y > 130 ? Math.floor((y - 130) * 0.45) : 0;
      const isIron = (y >= 54 && y <= 56) || (y >= 102 && y <= 104);
      for (let dx = -halfW - flare; dx <= halfW + flare; dx++) {
        const u = (dx + halfW + flare) / Math.max(1, (halfW + flare) * 2);
        let col;
        if (y > 133) {
          col = u < 0.3 ? sf.c(R_STONE, 3) : (u > 0.75 ? sf.c(R_STONE, 0) : sf.c(R_STONE, 1));
        } else if (isIron) {
          col = u < 0.32 ? sf.c(R_STONE, 3) : sf.c(R_STONE, 0);
        } else {
          col = u < 0.28 ? sf.c(R_TIMBER, 2) : (u > 0.80 ? sf.c(R_TIMBER, 0) : sf.c(R_TIMBER, 1));
          if (hash2d(HARBOR_GANTRIES[idx] + dx, Math.floor(y / 6), 83) > 0.80 && u > 0.2 && u < 0.75) {
            col = sf.c(R_TIMBER, 0);
          }
        }
        sf.plot(gx + dx, y, col, LAYER_GANTRY);
      }
    }

    // Upturned tiled harbor shelter eave roof positioned cleanly below HUD band (y = 18..27)
    sf.plot(gx, 16, sf.c(R_LANTERN, 3), LAYER_GANTRY);
    sf.plot(gx, 17, sf.c(R_STONE, 4), LAYER_GANTRY);
    for (let row = 0; row < 9; row++) {
      const span = 8 + row * 2;
      const y = 18 + row;
      for (let dx = -span; dx <= span; dx++) {
        const up = row >= 6 && Math.abs(dx) >= span - 3 ? -(Math.abs(dx) - (span - 3)) : 0;
        const rib = (dx + span) % 4 === 0;
        let col = row === 0 ? sf.c(R_STONE, 4) : (rib ? sf.c(R_STONE, 1) : sf.c(R_STONE, 2));
        if (row === 8) col = sf.c(R_TIMBER, 1);
        sf.plot(gx + dx, y + up, col, LAYER_GANTRY);
      }
    }

    // Extended wooden harbor crane arm + fluttering crimson banner + hanging paper lantern
    const armY = 34;
    for (let bx = 0; bx <= 26; bx++) {
      const px = gx + side * bx;
      sf.plot(px, armY, sf.c(R_TIMBER, 3), LAYER_GANTRY);
      sf.plot(px, armY + 1, sf.c(R_TIMBER, 2), LAYER_GANTRY);
      sf.plot(px, armY + 2, sf.c(R_TIMBER, 0), LAYER_GANTRY);
      if (bx > 5 && bx < 16) sf.plot(px, armY + (16 - bx), sf.c(R_TIMBER, 1), LAYER_GANTRY);
    }

    // Fluttering harbor wind-pennant on the opposite short bracket
    for (let py = 0; py < 12; py++) {
      const wave = Math.round(Math.sin(t * 4.5 + py * 0.45 + idx) * 1.4);
      const pw = Math.max(1, 5 - Math.floor(py / 3));
      for (let k = 0; k < pw; k++) {
        sf.plot(gx - side * (9 + k) + wave, armY + 2 + py, k === 0 ? sf.c(R_CRIMSON, 4) : sf.c(R_CRIMSON, 3), LAYER_GANTRY);
      }
    }

    // Hanging crimson-and-gold harbor lantern swaying gently
    const sway = Math.round(Math.sin(t * 2.0 + idx * 1.7) * 1.3);
    const lx = gx + side * 21 + sway;
    const ly = armY + 7;
    for (let ry = armY + 2; ry < ly; ry++) {
      sf.plot(gx + side * 21, ry, sf.c(R_TIMBER, 0), LAYER_GANTRY);
    }
    sf.plot(lx, ly, sf.c(R_STONE, 1), LAYER_GANTRY);
    sf.plot(lx + 1, ly, sf.c(R_STONE, 1), LAYER_GANTRY);
    for (let dy = 1; dy <= 5; dy++) {
      const hot = dy >= 2 && dy <= 4;
      sf.plot(lx - 1, ly + dy, sf.c(R_CRIMSON, 1), LAYER_GANTRY);
      sf.plot(lx, ly + dy, hot ? sf.c(R_LANTERN, 5) : sf.c(R_CRIMSON, 4), LAYER_GANTRY);
      sf.plot(lx + 1, ly + dy, hot ? sf.c(R_LANTERN, 4) : sf.c(R_CRIMSON, 3), LAYER_GANTRY);
      sf.plot(lx + 2, ly + dy, sf.c(R_CRIMSON, 1), LAYER_GANTRY);
    }
    sf.plot(lx, ly + 6, sf.c(R_STONE, 1), LAYER_GANTRY);
    sf.plot(lx + 1, ly + 6, sf.c(R_STONE, 1), LAYER_GANTRY);
    sf.plot(lx, ly + 7, sf.c(R_CRIMSON, 3), LAYER_GANTRY);
    sf.plot(lx + 1, ly + 8, sf.c(R_CRIMSON, 2), LAYER_GANTRY);
    lampPoints.push([lx + 0.5, ly + 3]);
  }

  return lampPoints;
}

/* ==================== Layer 5: Granite Stone Quay, Bobbing Skiffs, Arched Stone Bridge & Beacon Lighthouse ==================== */
function paintQuaySkiffsAndLighthouse(sf, camX, t, st) {
  for (let x = 0; x < sf.w; x++) {
    const wx = x + camX;
    const topY = groundHeightAt(wx);

    if (topY < 999) {
      // Beiming granite masonry stone quay (distinct from forest dirt/grass!)
      for (let y = topY - 1; y < sf.h; y++) {
        const d = y - topY;
        let col;
        if (d < 0) {
          // Sparse coastal lichen tufts & tiny pebbles on top edge
          if (hash2d(wx, 11, 107) > 0.78) col = sf.c(R_MOSS, 5);
          else continue;
        } else if (d === 0) {
          // Moonlit granite coping slab top lip
          col = (wx % 12 === 0) ? sf.c(R_STONE, 2) : sf.c(R_STONE, 5);
        } else if (d < 3) {
          col = (wx % 12 === 0) ? sf.c(R_STONE, 1) : sf.c(R_STONE, 4);
        } else if (d === 3) {
          col = sf.c(R_STONE, 1);
        } else {
          // Running-bond seawall granite courses with warm weathered mortar & mossy patches
          const course = Math.floor((d - 4) / 6);
          const stagger = (course & 1) * 6;
          const bx = (((wx + stagger) % 12) + 12) % 12;
          const by = (d - 4) % 6;
          const brickTone = hash2d(Math.floor((wx + stagger) / 12), course, 113);
          if (bx === 0 || by === 0) {
            col = sf.c(R_STONE, 0);
          } else if (by === 1) {
            col = brickTone > 0.65 ? sf.c(R_STONE, 3) : sf.c(R_STONE, 2);
          } else {
            col = brickTone > 0.80
              ? sf.c(R_TIMBER, 2)
              : (brickTone < 0.22 ? sf.c(R_STONE, 1) : sf.c(R_STONE, 2));
          }
          // Damp sea-moss creeping up stone seams
          if (d < 10 && hash2d(wx, y, 127) > 0.88) col = sf.c(R_MOSS, 3);
          if (d > 16 && sf.bay(x, y) < (d - 16) / 16) col = sf.c(R_STONE, 0);
        }
        sf.plot(x, y, col, LAYER_STAGE);
      }

      // Two granite steps climbing to the lighthouse cape terrace
      if (wx >= CAPE_START_X - 6 && wx < CAPE_START_X) {
        const stepY = wx < CAPE_START_X - 3 ? QUAY_Y - 3 : QUAY_Y - 6;
        for (let y = stepY; y < QUAY_Y; y++) {
          sf.plot(x, y, y === stepY ? sf.c(R_STONE, 5) : sf.c(R_STONE, 3), LAYER_STAGE);
        }
      }
      // Stone quay safety bollards every 76px on flat quay
      if (wx > 60 && wx < 210 && (wx % 76 === 0 || wx % 76 === 1 || wx % 76 === 2)) {
        for (let y = topY - 5; y < topY; y++) {
          const isRim = wx % 76 === 0;
          sf.plot(x, y, y === topY - 5 ? sf.c(R_STONE, 4) : (isRim ? sf.c(R_STONE, 3) : sf.c(R_STONE, 1)), LAYER_STAGE);
        }
      }
    } else {
      // Harbor inlet water with cycling cyan-teal swells & sparkling foam crests
      const waterY = 152;
      for (let y = QUAY_Y + 1; y < sf.h; y++) {
        let col;
        if (y < waterY) {
          col = sf.c(R_NIGHT, 1);
        } else {
          const rip = ((Math.floor(wx * 0.16 + y * 0.85 - t * 3.8) % 6) + 6) % 6;
          if (rip === 0 && hash2d(Math.floor(wx / 3), y, 131) > 0.28) {
            col = sf.c(R_TIDE, 5);
          } else if (y === waterY) {
            col = sf.c(R_TIDE, 4);
          } else {
            col = sf.c(R_TIDE, 1 + (y - waterY < 5 ? 1 : 0));
          }
          if (hash2d(wx, Math.floor(y + t * 4.4), 137) > 0.982) col = sf.c(R_TIDE, 6);
        }
        sf.plot(x, y, col, LAYER_STAGE);
      }
    }
  }

  // Harbor stone tide-marker stele with glowing bronze direction lamp at wx = 128
  const steleX = 128 - camX;
  if (steleX > -18 && steleX < sf.w + 18) {
    for (let y = QUAY_Y - 22; y < QUAY_Y; y++) {
      for (let dx = -4; dx <= 4; dx++) {
        if (y === QUAY_Y - 22 && Math.abs(dx) > 2) continue;
        let col = dx === -4 ? sf.c(R_STONE, 4) : (dx === 4 ? sf.c(R_STONE, 1) : sf.c(R_STONE, 2));
        if (y === QUAY_Y - 22 || y === QUAY_Y - 21) col = sf.c(R_STONE, 5);
        // Glowing cyan tide graduation ticks carved into the stele face
        if (dx >= -1 && dx <= 1 && (y === QUAY_Y - 16 || y === QUAY_Y - 12 || y === QUAY_Y - 8)) {
          col = sf.c(R_TIDE, 5);
        }
        sf.plot(steleX + dx, y, col, LAYER_STAGE);
      }
    }
    // Small roofed stone cap lantern on top
    sf.plot(steleX, QUAY_Y - 24, sf.c(R_LANTERN, 5), LAYER_STAGE);
    sf.plot(steleX - 1, QUAY_Y - 23, sf.c(R_LANTERN, 4), LAYER_STAGE);
    sf.plot(steleX + 1, QUAY_Y - 23, sf.c(R_LANTERN, 4), LAYER_STAGE);
  }

  // Two bobbing wooden Beiming harbor skiffs floating inside the bay inlet (stepping stones!)
  for (let i = 0; i < SKIFF_CENTERS.length; i++) {
    const scx = SKIFF_CENTERS[i] - camX;
    if (scx < -30 || scx > sf.w + 30) continue;
    const deckY = QUAY_Y + 4 + skiffBobAt(t, i);
    // Boat hull (curved upturned prow & stern)
    for (let dx = -19; dx <= 19; dx++) {
      const adx = Math.abs(dx);
      const sheer = adx > 14 ? Math.floor((adx - 14) * 0.8) : 0;
      const topHull = deckY - sheer;
      const botHull = deckY + 6 - (adx > 12 ? Math.floor((adx - 12) * 0.7) : 0);
      for (let y = topHull; y <= botHull; y++) {
        let col = sf.c(R_TIMBER, 2);
        if (y === topHull) col = sf.c(R_TIMBER, 5);
        else if (y === topHull + 1) col = sf.c(R_CRIMSON, 3); // red painted harbor gunwale stripe
        else if (y === botHull) col = sf.c(R_TIMBER, 0);
        else if ((dx + 20) % 6 === 0) col = sf.c(R_TIMBER, 1);
        sf.plot(scx + dx, y, col, LAYER_STAGE);
      }
    }
    // Waterline foam under skiff
    for (let dx = -14; dx <= 14; dx++) {
      if ((dx + Math.floor(t * 6)) % 4 !== 0) {
        sf.plot(scx + dx, deckY + 7, sf.c(R_TIDE, 5), LAYER_STAGE);
      }
    }
    // Small bow bamboo post + tiny warm bow lantern
    for (let y = deckY - 10; y < deckY - 3; y++) sf.plot(scx + 15, y, sf.c(R_TIMBER, 3), LAYER_STAGE);
    sf.plot(scx + 15, deckY - 11, sf.c(R_LANTERN, 5), LAYER_STAGE);
    sf.plot(scx + 14, deckY - 11, sf.c(R_CRIMSON, 4), LAYER_STAGE);
  }

  // Arched granite tide-bridge spanning the eastern canal (replaces forest rope bridge)
  for (let wx = ARCH_BRIDGE[0] - 4; wx < ARCH_BRIDGE[1] + 4; wx++) {
    const sx = wx - camX;
    if (sx < -4 || sx > sf.w + 4) continue;
    if (wx >= ARCH_BRIDGE[0] && wx < ARCH_BRIDGE[1]) {
      const u = (wx - ARCH_BRIDGE[0]) / (ARCH_BRIDGE[1] - ARCH_BRIDGE[0]);
      const deckY = bridgeDeckY(wx);
      const archUnderY = QUAY_Y + 9 - Math.round(Math.sin(u * Math.PI) * 14);
      // Stone arch spandrel & carved masonry voussoirs
      for (let y = deckY; y <= archUnderY; y++) {
        let col = sf.c(R_STONE, 2);
        if (y === deckY) col = sf.c(R_STONE, 5);
        else if (y === deckY + 1) col = sf.c(R_STONE, 4);
        else if (y === archUnderY) col = sf.c(R_STONE, 0);
        else if ((wx - ARCH_BRIDGE[0]) % 7 === 0) col = sf.c(R_STONE, 1);
        sf.plot(sx, y, col, LAYER_STAGE);
      }
      // Carved stone balustrade rail & posts
      const railY = deckY - 6;
      sf.plot(sx, railY, sf.c(R_STONE, 4), LAYER_STAGE);
      sf.plot(sx, railY + 1, sf.c(R_STONE, 2), LAYER_STAGE);
      if ((wx - ARCH_BRIDGE[0]) % 14 === 0) {
        for (let ry = railY - 1; ry < deckY; ry++) {
          sf.plot(sx, ry, sf.c(R_STONE, 4), LAYER_STAGE);
          sf.plot(sx + 1, ry, sf.c(R_STONE, 2), LAYER_STAGE);
        }
        sf.plot(sx, railY - 2, sf.c(R_STONE, 5), LAYER_STAGE);
      }
    }
  }

  // Monumental Beiming Hexagonal Granite Harbor Lighthouse at TOWER_CENTER_X = 856
  const tx = TOWER_CENTER_X - camX;
  const baseY = CAPE_Y;
  if (tx > -64 && tx < sf.w + 64) {
    // 1. Stepped granite foundation plinth
    for (let y = baseY - 6; y < baseY; y++) {
      const half = 25 + Math.floor((y - (baseY - 6)) * 0.8);
      for (let dx = -half; dx <= half; dx++) {
        const col = y === baseY - 6 ? sf.c(R_STONE, 5) : (dx < -half + 4 ? sf.c(R_STONE, 4) : (dx > half - 4 ? sf.c(R_STONE, 1) : sf.c(R_STONE, 2)));
        sf.plot(tx + dx, y, col, LAYER_STAGE);
      }
    }

    // 2. Tapered granite lighthouse shaft with glowing cyan tide-rune strips & arched doorway
    for (let y = baseY - 48; y < baseY - 6; y++) {
      const hFrac = (baseY - 6 - y) / 42;
      const half = Math.round(lerp(20, 14, hFrac));
      for (let dx = -half; dx <= half; dx++) {
        const u = (dx + half) / Math.max(1, half * 2);
        let col = u < 0.25 ? sf.c(R_STONE, 4) : (u > 0.78 ? sf.c(R_STONE, 1) : sf.c(R_STONE, 3));
        if ((y - baseY) % 6 === 0) col = sf.c(R_STONE, 2);
        if (dx === -half || dx === half) col = sf.c(R_STONE, 0);
        // Twin vertical cyan tide-rune inlays lighting up progressively when tower ignites
        if ((Math.abs(dx) === half - 4 || Math.abs(dx) === half - 3) && y < baseY - 12 && y > baseY - 44 && (y % 5) < 3) {
          const tierLit = st.towerLit && hFrac <= st.towerPower * 1.15;
          col = tierLit ? sf.c(R_TIDE, 6) : sf.c(R_TIDE, 1);
        }
        sf.plot(tx + dx, y, col, LAYER_STAGE);
      }
    }

    // Arched brass-bound entrance doorway at base of lighthouse
    const doorTop = baseY - 26;
    const openPx = Math.round(st.gateOpen * 20);
    for (let y = doorTop; y < baseY - 6; y++) {
      for (let dx = -7; dx <= 7; dx++) {
        if (y < doorTop + 3 && Math.abs(dx) > 5 + (y - doorTop)) continue;
        const shifted = y + openPx;
        if (shifted < baseY - 6) {
          const col = (dx + 8) % 5 === 0 ? sf.c(R_TIMBER, 0) : sf.c(R_TIMBER, 2);
          sf.plot(tx + dx, y, col, LAYER_STAGE);
        } else {
          const edge = Math.abs(dx) / 7;
          const col = edge < 0.5 || sf.bay(tx + dx, y) > edge ? sf.c(R_WHITE, 1) : sf.c(R_LANTERN, 5);
          sf.plot(tx + dx, y, col, LAYER_STAGE);
        }
      }
    }

    // 3. Overhanging observation gallery balcony & red railing
    for (let y = baseY - 52; y < baseY - 47; y++) {
      const half = y === baseY - 52 ? 21 : 18;
      for (let dx = -half; dx <= half; dx++) {
        const col = y === baseY - 52 ? sf.c(R_CRIMSON, 4) : (y === baseY - 51 ? sf.c(R_STONE, 5) : sf.c(R_STONE, 2));
        sf.plot(tx + dx, y, col, LAYER_STAGE);
      }
    }

    // 4. Glass lantern brazier chamber (ignites into dazzling white-gold beacon core!)
    for (let y = baseY - 64; y < baseY - 52; y++) {
      for (let dx = -11; dx <= 11; dx++) {
        const isMullion = dx === -11 || dx === 11 || dx === -4 || dx === 4;
        let col;
        if (isMullion) {
          col = sf.c(R_STONE, 1);
        } else if (st.towerLit) {
          const dist = Math.hypot(dx * 0.85, (y - (baseY - 58)) * 1.1);
          col = dist < 4.5 ? sf.c(R_WHITE, 1) : (dist < 8 ? sf.c(R_LANTERN, 5) : sf.c(R_LANTERN, 4));
        } else {
          col = Math.abs(dx) < 3 ? sf.c(R_LANTERN, 1) : sf.c(R_TIDE, 1);
        }
        sf.plot(tx + dx, y, col, LAYER_STAGE);
      }
    }

    // 5. Upturned Beiming pagoda-style hexagonal roof & bronze spire finial
    for (let row = 0; row < 10; row++) {
      const half = 18 - Math.floor(row * 1.7);
      const y = baseY - 65 - row;
      for (let dx = -half; dx <= half; dx++) {
        const lift = row <= 1 && Math.abs(dx) >= half - 3 ? -1 : 0;
        const col = row >= 8
          ? sf.c(R_LANTERN, 4)
          : (dx < -2 ? sf.c(R_STONE, 4) : (dx > 4 ? sf.c(R_STONE, 1) : sf.c(R_STONE, 3)));
        sf.plot(tx + dx, y + lift, col, LAYER_STAGE);
      }
    }
    for (let s = 0; s < 5; s++) {
      sf.plot(tx, baseY - 75 - s, s === 4 && st.towerLit ? sf.c(R_WHITE, 1) : sf.c(R_LANTERN, 4), LAYER_STAGE);
    }
  }
}

/* ==================== Layer 6: Bamboo-Hat Lantern Fisher Hero, Sea-Pearl & Igniting Spark ==================== */
const SPRITE_W = 26;
const SPRITE_H = 28;
const SPRITE_SCRATCH = new Uint8Array(SPRITE_W * SPRITE_H);
const SPRITE_OUTLINED = new Uint8Array(SPRITE_W * SPRITE_H);

function composeFisherSprite(sf, strideFrame, airborne, raiseLantern) {
  SPRITE_SCRATCH.fill(0);
  const putPx = (x, y, code) => {
    const ix = x | 0;
    const iy = y | 0;
    if (ix >= 0 && iy >= 0 && ix < SPRITE_W && iy < SPRITE_H) {
      SPRITE_SCRATCH[iy * SPRITE_W + ix] = code + 1;
    }
  };

  const ph = (strideFrame / 6) * Math.PI * 2;
  const bob = airborne ? 0 : (Math.sin(ph * 2) > 0 ? -1 : 0);

  // Legs & harbor boots
  const legTargets = airborne
    ? [[-2, -2], [3, -1]]
    : [
      [Math.round(Math.cos(ph) * 3.2), -Math.round(Math.max(0, Math.sin(ph)) * 2.2)],
      [Math.round(Math.cos(ph + Math.PI) * 3.2), -Math.round(Math.max(0, Math.sin(ph + Math.PI)) * 2.2)],
    ];
  for (let i = 0; i < 2; i++) {
    const [fx, fy] = legTargets[i];
    const hx = 11 + i * 2;
    const hy = 20 + bob;
    const ex = hx + fx;
    const ey = 26 + fy;
    for (let k = 0; k <= 4; k++) {
      const lx = Math.round(lerp(hx, ex, k / 4));
      const ly = Math.round(lerp(hy, ey, k / 4));
      putPx(lx, ly, k > 2 ? sf.c(R_TIMBER, 1) : sf.c(R_TUNIC, 2));
      putPx(lx + 1, ly, k > 2 ? sf.c(R_TIMBER, 2) : sf.c(R_TUNIC, 3));
    }
  }

  // Sea-mist indigo-teal tunic
  for (let y = 14; y < 22; y++) {
    const halfW = 3 + Math.floor((y - 14) * 0.42);
    for (let x = 12 - halfW; x <= 12 + halfW; x++) {
      const col = x > 12 + halfW - 2
        ? sf.c(R_TUNIC, 4)
        : (x < 12 - halfW + 2 ? sf.c(R_TUNIC, 2) : sf.c(R_TUNIC, 3));
      putPx(x, y + bob, col);
    }
  }

  // Vivid crimson shoulder cape & fluttering wind ribbons
  for (let y = 13; y <= 18; y++) {
    for (let x = 6; x <= 15; x++) {
      if (y === 13 || (x < 11 && y < 18)) {
        const col = y === 13 ? sf.c(R_CRIMSON, 4) : (x < 8 ? sf.c(R_CRIMSON, 2) : sf.c(R_CRIMSON, 3));
        putPx(x, y + bob, col);
      }
    }
  }
  const flutter = Math.round(Math.sin(ph * 2 + 1.1));
  putPx(5, 14 + bob + flutter, sf.c(R_CRIMSON, 4));
  putPx(4, 15 + bob + flutter, sf.c(R_CRIMSON, 4));
  putPx(3, 15 + bob + flutter, sf.c(R_CRIMSON, 3));
  putPx(2, 16 + bob + flutter, sf.c(R_CRIMSON, 2));
  putPx(5, 16 + bob - flutter, sf.c(R_CRIMSON, 3));
  putPx(4, 17 + bob - flutter, sf.c(R_CRIMSON, 2));

  // Face tucked beneath the wide bamboo hat
  for (let y = 8; y < 14; y++) {
    for (let x = 10; x < 17; x++) {
      const d = Math.hypot(x - 13.4, y - 10.6);
      if (d < 3.4) {
        putPx(x, y + bob, x < 12 ? sf.c(R_BAMBOO, 2) : sf.c(R_BAMBOO, 3));
      }
    }
  }
  putPx(14, 10 + bob, sf.c(R_NIGHT, 0));
  putPx(14, 11 + bob, sf.c(R_NIGHT, 0));
  putPx(16, 10 + bob, sf.c(R_NIGHT, 0));
  putPx(16, 11 + bob, sf.c(R_NIGHT, 0));
  putPx(15, 12 + bob, sf.c(R_CRIMSON, 4));

  // Signature wide-brimmed conical Beiming bamboo hat
  for (let row = 0; row < 6; row++) {
    const half = 1 + Math.round(row * 1.48);
    const y = 3 + row + bob;
    for (let dx = -half; dx <= half; dx++) {
      const col = row === 5
        ? sf.c(R_BAMBOO, 0)
        : (dx < -1 ? sf.c(R_BAMBOO, 4) : (dx < 2 ? sf.c(R_BAMBOO, 3) : sf.c(R_BAMBOO, 1)));
      putPx(12 + dx, y, col);
    }
  }
  putPx(12, 2 + bob, sf.c(R_CRIMSON, 4));

  // Forward arm & bamboo lantern pole (raises lantern triumphantly when igniting tower)
  const swing = raiseLantern ? -4 : (airborne ? -2 : Math.round(Math.sin(ph)));
  putPx(15, 15 + bob + (raiseLantern ? -1 : 0), sf.c(R_TUNIC, 3));
  putPx(16, 15 + bob + (raiseLantern ? -2 : 0), sf.c(R_BAMBOO, 3));
  putPx(17, 14 + bob + swing, sf.c(R_TIMBER, 4));
  putPx(18, 14 + bob + swing, sf.c(R_TIMBER, 4));
  putPx(19, 15 + bob + swing, sf.c(R_TIMBER, 3));

  const lx = 20;
  const ly = 16 + bob + swing;
  putPx(lx, ly, sf.c(R_STONE, 1));
  putPx(lx + 1, ly, sf.c(R_STONE, 1));
  for (let dy = 1; dy <= 3; dy++) {
    putPx(lx - 1, ly + dy, sf.c(R_STONE, 1));
    putPx(lx, ly + dy, sf.c(R_WHITE, 1));
    putPx(lx + 1, ly + dy, sf.c(R_LANTERN, 5));
    putPx(lx + 2, ly + dy, sf.c(R_STONE, 1));
  }
  putPx(lx, ly + 4, sf.c(R_STONE, 1));
  putPx(lx + 1, ly + 4, sf.c(R_STONE, 1));

  // Auto 1px dark silhouette outline
  SPRITE_OUTLINED.set(SPRITE_SCRATCH);
  const outlineCode = sf.c(R_NIGHT, 0) + 1;
  for (let y = 0; y < SPRITE_H; y++) {
    const rowOff = y * SPRITE_W;
    for (let x = 0; x < SPRITE_W; x++) {
      if (SPRITE_SCRATCH[rowOff + x]) continue;
      const touch = (x > 0 && SPRITE_SCRATCH[rowOff + x - 1])
        || (x < SPRITE_W - 1 && SPRITE_SCRATCH[rowOff + x + 1])
        || (y > 0 && SPRITE_SCRATCH[rowOff - SPRITE_W + x])
        || (y < SPRITE_H - 1 && SPRITE_SCRATCH[rowOff + SPRITE_W + x]);
      if (touch) SPRITE_OUTLINED[rowOff + x] = outlineCode;
    }
  }
  return { px: SPRITE_OUTLINED, lanternLocal: [lx + 0.5, ly + 2] };
}

function paintSeaPearl(sf, camX, t, collected) {
  if (collected) return;
  const px = Math.round(PEARL_POS[0] - camX);
  const py = Math.round(PEARL_POS[1] + Math.sin(t * 4.2) * 1.8);
  const rows = [[0, 0], [-1, 1], [-2, 2], [-3, 3], [-3, 3], [-2, 2], [-1, 1], [0, 0]];
  for (let j = 0; j < rows.length; j++) {
    const [a, b] = rows[j];
    for (let i = a - 1; i <= b + 1; i++) sf.plot(px + i, py + j, sf.c(R_NIGHT, 0), LAYER_SPRITE);
  }
  for (let j = 0; j < rows.length; j++) {
    const [a, b] = rows[j];
    for (let i = a; i <= b; i++) {
      const col = i < 0 ? sf.c(R_TIDE, 6) : (i === 0 ? sf.c(R_TIDE, 5) : sf.c(R_TIDE, 3));
      sf.plot(px + i, py + j, col, LAYER_SPRITE);
    }
  }
  sf.plot(px - 1, py + 2, sf.c(R_WHITE, 1), LAYER_SPRITE);
  if ((t * 3.2) % 1 < 0.52) {
    sf.plot(px + 3, py - 2, sf.c(R_WHITE, 1), LAYER_SPRITE);
    sf.plot(px + 3, py - 3, sf.c(R_TIDE, 6), LAYER_SPRITE);
    sf.plot(px + 3, py - 1, sf.c(R_TIDE, 6), LAYER_SPRITE);
    sf.plot(px + 2, py - 2, sf.c(R_TIDE, 6), LAYER_SPRITE);
    sf.plot(px + 4, py - 2, sf.c(R_TIDE, 6), LAYER_SPRITE);
  }
}

function paintActionParticles(sf, st) {
  // Landing dust & skiff water-spray splashes
  for (let j = 0; j < st.landingEvents.length; j++) {
    const ev = st.landingEvents[j];
    if (ev.age <= 0 || ev.age >= 0.44) continue;
    for (let i = 0; i < 8; i++) {
      const ang = Math.PI + (i / 7) * Math.PI;
      const dist = ev.age * 42;
      const px = ev.worldX - st.camX + Math.cos(ang) * dist * 0.9;
      const py = ev.baseY - 1 - Math.abs(Math.sin(ang)) * dist * (ev.splash ? 0.45 : 0.28) - ev.age * 7;
      if (sf.bay(i, 3) < 1 - ev.age / 0.44) {
        const col = ev.splash
          ? (ev.age < 0.2 ? sf.c(R_WHITE, 1) : sf.c(R_TIDE, 5))
          : (ev.age < 0.2 ? sf.c(R_STONE, 5) : sf.c(R_STONE, 4));
        sf.plot(px, py, col, LAYER_SPRITE);
      }
    }
  }

  // Sea-pearl radial burst + "+1"
  if (st.pearlAge > 0 && st.pearlAge < 0.78) {
    const u = st.pearlAge;
    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * Math.PI * 2;
      const r = 5 + u * 48;
      if (u < 0.52 || i % 3 === 0) {
        const px = PEARL_POS[0] - st.camX + Math.cos(ang) * r;
        const py = PEARL_POS[1] + 3 + Math.sin(ang) * r * 0.82;
        sf.plot(px, py, i % 2 === 0 ? sf.c(R_LANTERN, 5) : sf.c(R_WHITE, 1), LAYER_SPRITE);
      }
    }
  }
  if (st.pearlAge > 0 && st.pearlAge < 0.92) {
    sf.drawAsciiText('+1', Math.round(PEARL_POS[0] - st.camX - 5), Math.round(PEARL_POS[1] - 12 - st.pearlAge * 15), sf.c(R_LANTERN, 5), 1);
  }

  // Flying golden spark arcing up into the lighthouse lantern chamber + trailing embers
  if (st.sparkActive) {
    const sx = Math.round(st.sparkX - st.camX);
    const sy = Math.round(st.sparkY);
    for (let k = 4; k >= 1; k--) {
      const tp = clamp(st.sparkP - k * 0.045, 0, 1);
      const fromX = TOWER_CENTER_X - 40 + 10;
      const fromY = CAPE_Y - 14;
      const tx = Math.round(fromX + (TOWER_CENTER_X - fromX) * tp - st.camX);
      const ty = Math.round(fromY + (CAPE_Y - 58 - fromY) * tp - Math.sin(tp * Math.PI) * 24);
      sf.plot(tx, ty, k < 3 ? sf.c(R_LANTERN, 4) : sf.c(R_HORIZON, 3), LAYER_SPRITE);
    }
    sf.plot(sx, sy, sf.c(R_WHITE, 1), LAYER_SPRITE);
    sf.plot(sx - 1, sy, sf.c(R_LANTERN, 5), LAYER_SPRITE);
    sf.plot(sx + 1, sy, sf.c(R_LANTERN, 5), LAYER_SPRITE);
    sf.plot(sx, sy - 1, sf.c(R_LANTERN, 5), LAYER_SPRITE);
    sf.plot(sx, sy + 1, sf.c(R_LANTERN, 5), LAYER_SPRITE);
  }
}

/* ==================== Layer 7: Foreground Dark Reef Rocks, Mooring Bollards & Sea-Reeds (Parallax 1.26) ==================== */
function paintForegroundHarborEdge(sf, camX, t) {
  const off = camX * 1.26;
  const darkCol = sf.c(R_NIGHT, 0);
  const rimCol = sf.c(R_STONE, 1);

  for (let x = 0; x < sf.w; x++) {
    const wx = x + off;
    const h = Math.round(5 + smoothNoise1d(wx * 0.075, 149) * 6 + (hash1d(Math.floor(wx / 3), 151) > 0.65 ? 3 : 0));
    for (let y = sf.h - h; y < sf.h; y++) {
      sf.plot(x, y, y === sf.h - h ? rimCol : darkCol, LAYER_FG);
    }
  }

  // Mooring wooden pilings & swaying harbor sea-reeds zipping past the bottom edge
  const k0 = Math.floor(off / 150) - 1;
  const k1 = Math.floor((off + sf.w) / 150) + 2;
  for (let k = k0; k < k1; k++) {
    const bx = Math.round(k * 150 + 38 + hash1d(k, 'fg-post') * 54 - off);
    if (k % 2 === 0) {
      // Twin dark mooring pilings with coiled rope silhouette
      for (let y = sf.h - 22; y < sf.h; y++) {
        for (let dx = -3; dx <= 3; dx++) sf.plot(bx + dx, y, darkCol, LAYER_FG);
      }
      for (let y = sf.h - 16; y < sf.h; y++) {
        for (let dx = 5; dx <= 10; dx++) sf.plot(bx + dx, y, darkCol, LAYER_FG);
      }
      // Hanging rope swag
      for (let rx = 2; rx <= 18; rx++) {
        const ry = sf.h - 14 + Math.round(Math.sin((rx / 18) * Math.PI) * 6);
        sf.plot(bx + rx, ry, darkCol, LAYER_FG);
      }
    } else {
      // Wind-swept sea reed blades
      for (let f = 0; f < 6; f++) {
        const ang = -Math.PI / 2 + (f - 2.5) * 0.30 + Math.sin(t * 1.8 + f) * 0.05;
        const len = 17 + (3 - Math.abs(f - 2.5)) * 4;
        for (let s = 0; s < len; s++) {
          const px = bx + Math.cos(ang) * s;
          const py = sf.h - 2 + Math.sin(ang) * s;
          sf.plot(px, py, darkCol, LAYER_FG);
        }
      }
    }
  }
}

/* ==================== Layer 8: Palette-Index Bayer-Dithered Lighting & Twin Lighthouse Beams ==================== */
function applyDitherLighting(sf, st, lanternPos, pierLamps) {
  const [lx, ly] = lanternPos;
  const rOuter = st.params.lanternRadius;
  const rInner = rOuter * 0.42;
  const span = Math.max(4, rOuter - rInner);

  // Hero warm lantern pool (ramp-bumping gantry columns, stone quay, skiffs & hero — never sky)
  const yMin = Math.max(0, Math.floor(ly - rOuter));
  const yMax = Math.min(sf.h - 1, Math.ceil(ly + rOuter));
  const xMin = Math.max(0, Math.floor(lx - rOuter));
  const xMax = Math.min(sf.w - 1, Math.ceil(lx + rOuter));
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      const pos = y * sf.w + x;
      if (sf.layer[pos] < LAYER_GANTRY) continue;
      const d = Math.hypot(x - lx, (y - ly) * 1.15);
      let boost = 0;
      if (d < rInner) boost = 2;
      else if (d < rOuter && sf.bay(x, y) < ((rOuter - d) / span) * 1.08) boost = 1;
      if (boost > 0) {
        sf.elevate(x, y, sf.layer[pos] === LAYER_GANTRY ? 1 : boost, LAYER_GANTRY);
      }
    }
  }
  for (let dy = -5; dy <= 5; dy++) {
    for (let dx = -5; dx <= 5; dx++) {
      const d = Math.hypot(dx, dy);
      if (d > 1.5 && d < 5.2 && sf.bay((lx + dx) | 0, (ly + dy) | 0) < (5.2 - d) / 4.0) {
        sf.elevate(lx + dx, ly + dy, 1, LAYER_SKY);
      }
    }
  }

  // Hanging gantry lanterns gentle dithered warm halos
  for (let p = 0; p < pierLamps.length; p++) {
    const [px, py] = pierLamps[p];
    for (let dy = -11; dy <= 11; dy++) {
      for (let dx = -11; dx <= 11; dx++) {
        const d = Math.hypot(dx, dy);
        if (d > 2 && d < 11 && sf.bay((px + dx) | 0, (py + dy) | 0) < (11 - d) / 9.5) {
          sf.elevate(px + dx, py + dy, 1, LAYER_GANTRY);
        }
      }
    }
  }

  // Harbor sea-fireflies
  for (let i = 0; i < SEA_FIREFLIES.length; i++) {
    const f = SEA_FIREFLIES[i];
    const fx = f.wx + Math.sin(st.t * 1.35 + f.phase) * 9 - st.camX;
    const fy = f.wy + Math.sin(st.t * 1.95 + f.phase * 2) * 5;
    if (fx < -6 || fx > sf.w + 6) continue;
    const pulse = (Math.sin(st.t * 3.1 + f.phase * 3) + 1) * 0.5;
    if (pulse < 0.24) continue;
    sf.plot(fx, fy, sf.c(R_LANTERN, 5), LAYER_SPRITE);
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const d = Math.hypot(dx, dy);
        if (d > 0.5 && d < 3.6 && sf.bay((fx + dx) | 0, (fy + dy) | 0) < ((3.6 - d) / 3.1) * pulse) {
          sf.elevate(fx + dx, fy + dy, 1, LAYER_SKY);
        }
      }
    }
  }

  // Spark flying glow halo
  if (st.sparkActive) {
    const sx = st.sparkX - st.camX;
    const sy = st.sparkY;
    for (let dy = -9; dy <= 9; dy++) {
      for (let dx = -9; dx <= 9; dx++) {
        const d = Math.hypot(dx, dy);
        if (d > 1.5 && d < 9 && sf.bay((sx + dx) | 0, (sy + dy) | 0) < (9 - d) / 7.5) {
          sf.elevate(sx + dx, sy + dy, 1, LAYER_SKY);
        }
      }
    }
  }

  // Monumental twin rotating Bayer-dithered golden searchlight beams from the ignited Beiming Lighthouse!
  if (st.towerPower > 0.01) {
    const bx = TOWER_CENTER_X - st.camX;
    const by = CAPE_Y - 58;
    const baseTilt = -0.14 + Math.sin(st.beamSweep) * 0.14;
    const angles = [Math.PI - baseTilt, baseTilt];

    for (let y = 14; y < sf.h - 6; y++) {
      for (let x = 0; x < sf.w; x++) {
        const dx = x - bx;
        const dy = y - by;
        const dist = Math.hypot(dx, dy);
        if (dist < 7 || dist > 235) continue;
        const pos = y * sf.w + x;
        const lyr = sf.layer[pos];
        // Circular warm golden beacon lantern aura
        if (dist < 28 && sf.bay(x, y) < (1 - dist / 28) * st.towerPower * 0.95) {
          if (lyr <= LAYER_BAY && dist < 19 && sf.bay(x, y) < (1 - dist / 19) * st.towerPower * 0.72) {
            sf.plot(x, y, dist < 13 ? sf.c(R_LANTERN, 4) : sf.c(R_LANTERN, 3), lyr);
          } else {
            sf.elevate(x, y, dist < 15 ? 2 : 1, LAYER_SKY);
          }
          continue;
        }
        const ang = Math.atan2(dy, dx);
        for (let b = 0; b < angles.length; b++) {
          const diff = Math.abs(Math.atan2(Math.sin(ang - angles[b]), Math.cos(ang - angles[b])));
          const halfSpread = 0.085 + (dist / 240) * 0.135;
          if (diff < halfSpread) {
            const strength = (1 - diff / halfSpread) * (1 - dist / 245) * st.towerPower;
            const bayV = sf.bay(x, y);
            if (lyr <= LAYER_BAY && bayV < strength * 0.62) {
              sf.plot(x, y, strength > 0.56 ? sf.c(R_LANTERN, 4) : sf.c(R_LANTERN, 3), lyr);
            } else if (bayV < strength * 0.94) {
              sf.elevate(x, y, strength > 0.52 ? 2 : 1, LAYER_SKY);
            }
          }
        }
      }
    }
  }
}

/* ==================== Layer 9: Retro Pixel HUD & "北冥归灯" Milestone Banner ==================== */
const HEART_LAMP_MASK = Object.freeze([
  '0011100',
  '0111110',
  '1111111',
  '1111111',
  '0111110',
  '0011100',
  '0001000',
]);

function paintPixelHudAndBanner(sf, st) {
  // Top-left: three crimson harbor-lantern life emblems
  for (let k = 0; k < 3; k++) {
    const bx = 7 + k * 11;
    const by = 6;
    const inside = (yy, xx) => yy >= 0 && yy < 7 && xx >= 0 && xx < 7 && HEART_LAMP_MASK[yy][xx] === '1';
    for (let y = -1; y <= 7; y++) {
      for (let x = -1; x <= 7; x++) {
        if (inside(y, x)) {
          let col = sf.c(R_CRIMSON, 4);
          if (y === 0) col = sf.c(R_LANTERN, 4);
          else if (y === 2 && x === 2) col = sf.c(R_WHITE, 1);
          else if (x >= 4 || y >= 4) col = sf.c(R_CRIMSON, 2);
          sf.plot(bx + x, by + y, col, LAYER_HUD);
        } else if (inside(y + 1, x) || inside(y - 1, x) || inside(y, x + 1) || inside(y, x - 1)) {
          sf.plot(bx + x, by + y, sf.c(R_NIGHT, 0), LAYER_HUD);
        }
      }
    }
  }

  // Top-right: sea-pearl icon + count ("x02" -> "x03")
  const gx = sf.w - 44;
  const gy = 7;
  const miniPearl = [[0, 0], [-1, 1], [-2, 2], [-2, 2], [-1, 1], [0, 0]];
  for (let j = 0; j < miniPearl.length; j++) {
    const [a, b] = miniPearl[j];
    for (let i = a - 1; i <= b + 1; i++) sf.plot(gx + i, gy + j, sf.c(R_NIGHT, 0), LAYER_HUD);
  }
  for (let j = 0; j < miniPearl.length; j++) {
    const [a, b] = miniPearl[j];
    for (let i = a; i <= b; i++) sf.plot(gx + i, gy + j, i < 0 ? sf.c(R_TIDE, 6) : sf.c(R_TIDE, 4), LAYER_HUD);
  }
  const countStr = 'x' + String(st.pearlCount).padStart(2, '0');
  sf.drawAsciiText(countStr, gx + 6, gy - 1, st.hudFlash ? sf.c(R_LANTERN, 5) : sf.c(R_WHITE, 1), 1);

  // Act 3 Hero Pixel Banner: "北冥归灯" + "BEACON LIT!" + 3 golden stars (centered cleanly left of lighthouse spire)
  if (!st.bannerVisible) return;
  const u = st.bannerElapsed;
  const titleChars = ['北', '冥', '归', '灯'];
  const charStep = 23;
  const titleW = (titleChars.length - 1) * charStep + 16;
  const anchorCenter = 152;
  const startX = Math.round(anchorCenter - titleW * 0.5);

  for (let i = 0; i < titleChars.length; i++) {
    const v = clamp((u - i * 0.06) / 0.24, 0, 1);
    if (v <= 0) continue;
    const cy = Math.round(20 - (1 - easeOutBack(v)) * 18);
    const shimmer = (Math.floor(st.t * 8) + i) % 5 === 0;
    const mainCol = shimmer ? sf.c(R_WHITE, 1) : sf.c(R_LANTERN, 4);
    sf.drawCjkChar16(titleChars[i], startX + i * charStep, cy, mainCol, sf.c(R_WHITE, 1), sf.c(R_NIGHT, 0));
  }

  if (u > 0.24) {
    const sub = 'BEACON LIT!';
    const subW = sub.length * 6;
    const sx = Math.round(anchorCenter - subW * 0.5);
    const sv = clamp((u - 0.24) / 0.20, 0, 1);
    const sy = Math.round(42 + (1 - easeOutBack(sv)) * 8);
    sf.drawAsciiText(sub, sx, sy, sf.c(R_LANTERN, 5), 1, sf.c(R_NIGHT, 0));
  }

  // Three golden pixel stars popping in beneath banner
  for (let k = 0; k < 3; k++) {
    const sc = st.starScales[k];
    if (sc <= 0.02) continue;
    const sx = anchorCenter - 22 + k * 22;
    const sy = 60 - (k === 1 ? 3 : 0);
    const r = 5.4 * sc;
    for (let dy = -7; dy <= 7; dy++) {
      for (let dx = -7; dx <= 7; dx++) {
        const ang = Math.atan2(dy, dx);
        const dist = Math.hypot(dx, dy);
        const starR = r * (0.54 + 0.46 * Math.cos(ang * 5 + Math.PI * 0.5));
        if (dist < starR + 0.9) {
          const col = dist < starR - 0.45
            ? (dx + dy < 0 ? sf.c(R_LANTERN, 5) : sf.c(R_LANTERN, 3))
            : sf.c(R_NIGHT, 0);
          sf.plot(sx + dx, sy + dy, col, LAYER_HUD);
        }
      }
    }
  }
}

let WORK_CANVAS = null;
function ensureWorkCanvas(w, h) {
  const doc = globalThis.document;
  if (!doc) return null;
  if (!WORK_CANVAS) WORK_CANVAS = doc.createElement('canvas');
  if (WORK_CANVAS.width !== w || WORK_CANVAS.height !== h) {
    WORK_CANVAS.width = w;
    WORK_CANVAS.height = h;
  }
  return WORK_CANVAS;
}

function nearestPaletteCode(r, g, b, bank) {
  const list = bank.rgbList;
  const codes = bank.codeList;
  let bestIdx = 0;
  let bestD = Infinity;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const dr = r - p[0];
    const dg = g - p[1];
    const db = b - p[2];
    const d = dr * dr * 0.30 + dg * dg * 0.59 + db * db * 0.11;
    if (d < bestD) {
      bestD = d;
      bestIdx = i;
    }
  }
  return codes[bestIdx];
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;

  function renderCanvas(ctx2d, size, externalState = null) {
    const [outW, outH] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const bank = buildPaletteBank(p.accentHue, p.waterColor);
    const sf = new PixelSurface(LOGIC_W, LOGIC_H, bank, p.ditherStrength);

    // 10-layer deterministic Beiming harbor pixel pipeline
    paintNightSeaSky(sf, st.t);
    paintSeaIsles(sf, st.camX);
    paintDistantHarborSea(sf, st.camX, st.t);
    paintTideSluiceWall(sf, st.camX, st.t);
    const pierLamps = paintHarborGantries(sf, st.camX, st.t);
    paintQuaySkiffsAndLighthouse(sf, st.camX, st.t, st);
    paintSeaPearl(sf, st.camX, st.t, st.pearlCollected);

    const raiseLantern = st.sparkActive || st.towerLit;
    const hero = composeFisherSprite(sf, st.strideFrame, st.airborne, raiseLantern);
    for (let y = 0; y < SPRITE_H; y++) {
      for (let x = 0; x < SPRITE_W; x++) {
        const v = hero.px[y * SPRITE_W + x];
        if (v) sf.plot(st.heroScreenX + x - 12, st.heroScreenY + y - 27, v - 1, LAYER_SPRITE);
      }
    }
    const lanternWorldPos = [
      st.heroScreenX + hero.lanternLocal[0] - 12,
      st.heroScreenY + hero.lanternLocal[1] - 27,
    ];

    paintActionParticles(sf, st);
    paintForegroundHarborEdge(sf, st.camX, st.t);
    applyDitherLighting(sf, st, lanternWorldPos, pierLamps);
    paintPixelHudAndBanner(sf, st);

    // Crisp nearest-neighbor integer upscale to output frame
    if (p.pixelSize === 4) {
      const work = ensureWorkCanvas(LOGIC_W, LOGIC_H);
      if (!work) return;
      const wctx = work.getContext('2d');
      const img = wctx.createImageData(LOGIC_W, LOGIC_H);
      sf.writeRgba32(new Uint32Array(img.data.buffer));
      wctx.putImageData(img, 0, 0);
      ctx2d.save();
      ctx2d.imageSmoothingEnabled = false;
      ctx2d.drawImage(work, 0, 0, outW, outH);
      ctx2d.restore();
      return;
    }

    const drawW = Math.max(80, Math.round(outW / p.pixelSize));
    const drawH = Math.max(45, Math.round(outH / p.pixelSize));
    const work = ensureWorkCanvas(drawW, drawH);
    if (!work) return;
    const wctx = work.getContext('2d');
    const img = wctx.createImageData(drawW, drawH);
    const dst32 = new Uint32Array(img.data.buffer);
    for (let y = 0; y < drawH; y++) {
      const sy = Math.min(LOGIC_H - 1, Math.floor((y * LOGIC_H) / drawH));
      for (let x = 0; x < drawW; x++) {
        const sx = Math.min(LOGIC_W - 1, Math.floor((x * LOGIC_W) / drawW));
        dst32[y * drawW + x] = bank.rgba32[sf.idx[sy * LOGIC_W + sx]];
      }
    }
    wctx.putImageData(img, 0, 0);
    ctx2d.save();
    ctx2d.imageSmoothingEnabled = false;
    ctx2d.drawImage(work, 0, 0, outW, outH);
    ctx2d.restore();
  }

  /** Pure-JS indexed-palette coarse-tile pixelizer + 1px dark outline + dithered lantern ramp bump. */
  function process(rgba, size) {
    if (!applied) {
      throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    }
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    const bank = buildPaletteBank(p.accentHue, p.waterColor);

    const step = Math.max(1, Math.min(p.pixelSize, Math.max(1, Math.floor(Math.min(w, h) / 4))));
    const gw = Math.max(1, Math.ceil(w / step));
    const gh = Math.max(1, Math.ceil(h / step));
    const gridCodes = new Uint8Array(gw * gh);
    const gridLuma = new Float32Array(gw * gh);

    const ditherAmp = 28 * p.ditherStrength;
    for (let gy = 0; gy < gh; gy++) {
      const sy = Math.min(h - 1, gy * step + (step >> 1));
      const bRow = (gy & 3) << 2;
      for (let gx = 0; gx < gw; gx++) {
        const sx = Math.min(w - 1, gx * step + (step >> 1));
        const si = (sy * w + sx) * 4;
        const bBias = (BAYER_4X4[bRow | (gx & 3)] - 0.5) * ditherAmp;
        const r = clamp(rgba[si] + bBias, 0, 255);
        const g = clamp(rgba[si + 1] + bBias, 0, 255);
        const b = clamp(rgba[si + 2] + bBias, 0, 255);
        const code = nearestPaletteCode(r, g, b, bank);
        const gi = gy * gw + gx;
        gridCodes[gi] = code;
        gridLuma[gi] = rgbLuma(rgba[si], rgba[si + 1], rgba[si + 2]);
      }
    }

    const lx = st.lanternNormX * gw;
    const ly = st.lanternNormY * gh;
    const radGrid = Math.max(2, (p.lanternRadius / LOGIC_W) * gw * 2.1);
    const innerR = radGrid * 0.45;
    for (let gy = 0; gy < gh; gy++) {
      const bRow = (gy & 3) << 2;
      for (let gx = 0; gx < gw; gx++) {
        const d = Math.hypot(gx - lx, gy - ly);
        if (d > radGrid) continue;
        const gi = gy * gw + gx;
        const cur = gridCodes[gi];
        const ramp = cur >> 3;
        const lv = cur & 7;
        const bayVal = lerp(0.5, BAYER_4X4[bRow | (gx & 3)], p.ditherStrength);
        if (d < innerR) {
          gridCodes[gi] = bank.code(ramp, lv + 2);
        } else if (bayVal < (radGrid - d) / Math.max(0.5, radGrid - innerR)) {
          gridCodes[gi] = bank.code(ramp, lv + 1);
        }
      }
    }

    const finalCodes = new Uint8Array(gridCodes);
    const darkOutline = bank.code(R_NIGHT, 0);
    for (let gy = 0; gy < gh - 1; gy++) {
      for (let gx = 0; gx < gw - 1; gx++) {
        const gi = gy * gw + gx;
        const diff = Math.max(
          Math.abs(gridLuma[gi] - gridLuma[gi + 1]),
          Math.abs(gridLuma[gi] - gridLuma[gi + gw]),
        );
        if (diff > 0.34 && gridLuma[gi] < 0.45) {
          finalCodes[gi] = darkOutline;
        }
      }
    }

    const out = new Uint8ClampedArray(rgba.length);
    for (let y = 0; y < h; y++) {
      const gy = Math.min(gh - 1, Math.floor(y / step));
      const gRow = gy * gw;
      for (let x = 0; x < w; x++) {
        const gx = Math.min(gw - 1, Math.floor(x / step));
        const code = finalCodes[gRow + gx];
        const col = bank.ramps[code >> 3][Math.min(bank.rampLens[code >> 3] - 1, code & 7)];
        const i = (y * w + x) * 4;
        out[i] = col[0];
        out[i + 1] = col[1];
        out[i + 2] = col[2];
        out[i + 3] = rgba[i + 3];
      }
    }
    return out;
  }

  return {
    apply(frame, dt = 0) {
      lastState = evaluate(ctx, params, frame, dt).styleState;
      applied = true;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas,
      process,
    },
    dispose() {},
  };
}
