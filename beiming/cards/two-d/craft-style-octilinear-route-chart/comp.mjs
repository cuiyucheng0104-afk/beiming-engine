// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 transit-map 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/transit-map/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/octilinear-route-chart · comp half.
// The chart is inked onto a sheet-space texture (paper, water, routes, stations, names), the table gets its own
// low-resolution texture, and both are laid onto the screen through the pinhole camera strip by strip: every screen
// row of a tilted plane sits at one depth, so each thin strip is an exact affine map. Depth of field is a per-row
// blend of a few blurred copies, then sheen, vignette, grain and the screen-space drum counter go on top.
// process() is a separate pixel filter that reprints any frame in the chart's palette with ink edges and a pen glow.
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { mixRgb, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import {
  CARTOUCHE, COUNTER, DURATION, FORMS, FRAME_H, GLYPH_PITCH, GLYPHS, ISLE, KM_PER_G, MARK, RIVER, SEA, SHEET, START_DOT,
  cameraRig, counterRect, evaluate, labelBox, layoutFor, pointAt, slicePath, toSheet,
} from './evaluate.mjs';

export const PALETTE = Object.freeze({
  paper: '#F2ECDF',
  paperShade: '#DDD2BC',
  ink: '#29251F',
  inkSoft: '#6B6256',
  water: '#B3D7EB',
  waterEdge: '#7CB0D4',
  waterText: '#6A9FC6',
  table: '#2E2219',
  tableLight: '#4D3828',
  tableDeep: '#110C08',
  plate: '#EEE6D4',
  drum: '#1F1B17',
  drumDigit: '#F5EFE1',
});

/** Exactly the characters the repository's font subsets carry; anything else must not be set in type. */
export const FONT_SUBSETS = Object.freeze({
  NotoSansSC: '05:54 远洋聘书·回复截止06:00 识别中…未能识别 导航·吴淞口23km AI眼镜·品牌短片·概念样片 提醒距还有分钟已发送0123456789%',
  Barlow: '0123456789:·…%. kmAIKM',
  MaShanZheng: '北冥',
});

export function fontCovers(family, text) {
  const set = FONT_SUBSETS[family];
  return Boolean(set) && [...text].every((ch) => set.includes(ch));
}

function setType(g, family, weight, px, text) {
  if (!fontCovers(family, text)) throw new Error(`${card.id}: "${text}" has characters missing from the ${family} subset`);
  g.font = `${weight} ${px.toFixed(2)}px "${family}"`;
}

/* ------------------------------------------------------------------ canvas helpers */

function makeLayer(g, w, h) {
  const doc = g?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  throw new Error(`${card.id}: no offscreen canvas available`);
}

function polyPath(g, pts, close = false) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  if (close) g.closePath();
}

function rgba(hex, a) {
  const [r, gg, b] = parseHexColor(hex);
  return `rgba(${r},${gg},${b},${a})`;
}

/** A tileable grey noise tile used for paper tooth and film grain. */
function noiseTile(g, size, seed, octave) {
  const c = makeLayer(g, size, size);
  const x = c.getContext('2d');
  const img = x.createImageData(size, size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const fine = hash2d(i, j, seed);
      const soft = valueNoise2d((i % size) / octave, (j % size) / octave, seed + 7);
      const v = Math.round(255 * clamp(0.55 * fine + 0.45 * soft, 0, 1));
      const p = (j * size + i) * 4;
      img.data[p] = v;
      img.data[p + 1] = v;
      img.data[p + 2] = v;
      img.data[p + 3] = 255;
    }
  }
  x.putImageData(img, 0, 0);
  return c;
}

/* ------------------------------------------------------------------ stroke type for station names */

function drawName(g, text, x0, y0, em, color, alpha) {
  const k = em / 12;
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  // paper halo first so a name always reads over whatever it sits on
  g.globalAlpha = alpha;
  g.strokeStyle = PALETTE.paper;
  g.lineWidth = 3.8;
  for (let pass = 0; pass < 2; pass++) {
    let cx = x0;
    for (const ch of text) {
      const strokes = GLYPHS[ch];
      if (!strokes) throw new Error(`${card.id}: no stroke glyph for "${ch}"`);
      g.save();
      g.translate(cx, y0);
      g.scale(k, k);
      for (const s of strokes) {
        g.beginPath();
        g.moveTo(s[0], s[1]);
        for (let i = 2; i < s.length; i += 2) g.lineTo(s[i], s[i + 1]);
        g.stroke();
      }
      g.restore();
      cx += em * GLYPH_PITCH;
    }
    g.strokeStyle = color;
    g.lineWidth = 1.45;
  }
  g.restore();
}

/* ------------------------------------------------------------------ static layers */

function sheetGeometry(H) {
  const sw = SHEET.x1 - SHEET.x0;
  const k = Math.max(2, Math.min(84 * (H / FRAME_H), 4096 / sw));
  return { k, w: Math.ceil(sw * k), h: Math.ceil((SHEET.y1 - SHEET.y0) * k), ox: SHEET.x0, oy: SHEET.y0 };
}

const TABLE_PAD = Object.freeze({ x: 16, y: 13 });
function tableGeometry(H) {
  const k = Math.max(1, 12 * (H / FRAME_H));
  const x0 = SHEET.x0 - TABLE_PAD.x;
  const y0 = SHEET.y0 - TABLE_PAD.y;
  const w = SHEET.x1 - SHEET.x0 + 2 * TABLE_PAD.x;
  const h = SHEET.y1 - SHEET.y0 + 2 * TABLE_PAD.y;
  return { k, w: Math.ceil(w * k), h: Math.ceil(h * k), ox: x0, oy: y0 };
}

function toG(x, geo) {
  x.setTransform(geo.k, 0, 0, geo.k, -geo.ox * geo.k, -geo.oy * geo.k);
}

function seaClip(x) {
  x.beginPath();
  for (const poly of [SEA, ISLE]) {
    x.moveTo(poly[0][0], poly[0][1]);
    for (let i = 1; i < poly.length; i++) x.lineTo(poly[i][0], poly[i][1]);
    x.closePath();
  }
  x.clip('evenodd');
}

function buildSheetBase(g, geo) {
  const c = makeLayer(g, geo.w, geo.h);
  const x = c.getContext('2d');
  toG(x, geo);
  const { x0, y0, x1, y1 } = SHEET;
  x.fillStyle = PALETTE.paper;
  x.fillRect(x0, y0, x1 - x0, y1 - y0);

  // paper fibres: short faint arcs
  x.lineCap = 'round';
  for (let i = 0; i < 900; i++) {
    const px = lerp(x0, x1, hash1d(i, 11));
    const py = lerp(y0, y1, hash1d(i, 12));
    const ang = hash1d(i, 13) * TAU;
    const len = 0.15 + 0.5 * hash1d(i, 14);
    x.strokeStyle = rgba(hash1d(i, 15) > 0.5 ? PALETTE.paperShade : '#FFFFFF', 0.22 + 0.25 * hash1d(i, 16));
    x.lineWidth = 0.012 + 0.02 * hash1d(i, 17);
    x.beginPath();
    x.moveTo(px, py);
    x.quadraticCurveTo(px + Math.cos(ang + 0.6) * len * 0.5, py + Math.sin(ang + 0.6) * len * 0.5, px + Math.cos(ang) * len, py + Math.sin(ang) * len);
    x.stroke();
  }

  // water: land-side edge, flat fill, one offshore contour
  x.save();
  x.beginPath();
  x.rect(x0, y0, x1 - x0, y1 - y0);
  x.clip();
  x.lineJoin = 'round';
  x.strokeStyle = PALETTE.waterEdge;
  x.lineWidth = 0.14;
  polyPath(x, SEA, true);
  x.stroke();
  x.save();
  x.beginPath();
  x.rect(x0 - 5, y0 - 5, x1 - x0 + 10, y1 - y0 + 10);
  for (let i = 0; i < SEA.length; i++) (i ? x.lineTo : x.moveTo).call(x, SEA[i][0], SEA[i][1]);
  x.closePath();
  x.clip('evenodd');
  x.lineCap = 'butt';
  x.lineWidth = RIVER.w + 0.14;
  polyPath(x, RIVER.pts);
  x.stroke();
  x.restore();
  x.fillStyle = PALETTE.water;
  polyPath(x, SEA, true);
  x.fill();
  x.strokeStyle = PALETTE.water;
  x.lineCap = 'butt';
  x.lineWidth = RIVER.w;
  polyPath(x, RIVER.pts);
  x.stroke();
  x.fillStyle = PALETTE.paper;
  polyPath(x, ISLE, true);
  x.fill();
  x.save();
  polyPath(x, ISLE, true);
  x.clip();
  x.strokeStyle = PALETTE.waterEdge;
  x.lineWidth = 0.14;
  polyPath(x, ISLE, true);
  x.stroke();
  x.restore();
  x.save();
  seaClip(x);
  for (const [w, col] of [[0.8, rgba(PALETTE.waterEdge, 0.45)], [0.74, PALETTE.water]]) {
    x.strokeStyle = col;
    x.lineWidth = w;
    polyPath(x, SEA, true);
    x.stroke();
    polyPath(x, ISLE, true);
    x.stroke();
  }
  x.restore();

  // the sea's own name, printed in the water
  x.fillStyle = rgba(PALETTE.waterText, 0.85);
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  setType(x, 'MaShanZheng', 400, 1.9, '北冥');
  x.fillText('北', 2.4, 13.0);
  x.fillText('冥', 4.6, 13.0);
  x.restore();

  // raking light from the north-west across the sheet
  const lg = x.createLinearGradient(x0, y0, x1, y1);
  lg.addColorStop(0, 'rgba(255,252,242,0.16)');
  lg.addColorStop(0.55, 'rgba(255,252,242,0)');
  lg.addColorStop(1, 'rgba(70,52,30,0.12)');
  x.fillStyle = lg;
  x.fillRect(x0, y0, x1 - x0, y1 - y0);
  // paper thickness: lit north/west edges, shaded south/east edges
  x.lineWidth = 0.05;
  x.strokeStyle = 'rgba(255,255,250,0.8)';
  polyPath(x, [[x0, y1], [x0, y0], [x1, y0]]);
  x.stroke();
  x.strokeStyle = 'rgba(120,100,76,0.7)';
  polyPath(x, [[x1, y0], [x1, y1], [x0, y1]]);
  x.stroke();
  return c;
}

function buildTable(g, geo) {
  const c = makeLayer(g, geo.w, geo.h);
  const x = c.getContext('2d');
  toG(x, geo);
  const X0 = geo.ox;
  const Y0 = geo.oy;
  const X1 = X0 + geo.w / geo.k;
  const Y1 = Y0 + geo.h / geo.k;
  x.fillStyle = PALETTE.table;
  x.fillRect(X0, Y0, X1 - X0, Y1 - Y0);
  // long soft grain running east-west
  x.lineCap = 'round';
  for (let i = 0; i < 240; i++) {
    const y = lerp(Y0, Y1, hash1d(i, 31));
    const amp = 0.2 + 0.5 * hash1d(i, 32);
    x.strokeStyle = rgba(hash1d(i, 33) > 0.45 ? PALETTE.tableLight : PALETTE.tableDeep, 0.18 + 0.3 * hash1d(i, 34));
    x.lineWidth = 0.05 + 0.18 * hash1d(i, 35);
    x.beginPath();
    for (let s = 0; s <= 40; s++) {
      const px = lerp(X0, X1, s / 40);
      const py = y + amp * Math.sin(px * 0.21 + i) + 0.3 * (valueNoise2d(px * 0.15, i * 0.7, 5) - 0.5);
      if (s) x.lineTo(px, py);
      else x.moveTo(px, py);
    }
    x.stroke();
  }
  const cx = (SHEET.x0 + SHEET.x1) / 2;
  const cy = (SHEET.y0 + SHEET.y1) / 2;
  const pool = x.createRadialGradient(cx - 6, cy - 6, 4, cx, cy, 34);
  pool.addColorStop(0, 'rgba(255,214,160,0.14)');
  pool.addColorStop(0.45, 'rgba(0,0,0,0)');
  pool.addColorStop(1, rgba(PALETTE.tableDeep, 0.92));
  x.fillStyle = pool;
  x.fillRect(X0, Y0, X1 - X0, Y1 - Y0);
  // contact shadow of the sheet, cast to the south-east
  x.save();
  x.filter = `blur(${(0.32 * geo.k).toFixed(2)}px)`;
  x.fillStyle = 'rgba(0,0,0,0.62)';
  x.fillRect(SHEET.x0 + 0.16, SHEET.y0 + 0.24, SHEET.x1 - SHEET.x0, SHEET.y1 - SHEET.y0);
  x.restore();
  return c;
}

function layersFor(g, W, H, cache) {
  const key = `${W}x${H}`;
  if (cache.key === key) return cache.layers;
  const sheet = sheetGeometry(H);
  const table = tableGeometry(H);
  const layers = {
    sheet,
    table,
    base: buildSheetBase(g, sheet),
    tableTex: buildTable(g, table),
    tex: makeLayer(g, sheet.w, sheet.h),
    screen: makeLayer(g, W, H),
    blur: [1, 2, 3, 4].map(() => makeLayer(g, W, H)),
    tooth: noiseTile(g, 192, 41, 9),
    grain: noiseTile(g, 160, 77, 1.5),
  };
  cache.key = key;
  cache.layers = layers;
  return layers;
}

/* ------------------------------------------------------------------ the inked chart for one frame */

function strokeRange(x, m, a, b) {
  if (b - a < 1e-4) return;
  polyPath(x, slicePath(m, a, b));
  x.stroke();
}

function openRanges(len, tunnels, head) {
  const out = [];
  let s = 0;
  for (const [a, b] of tunnels) {
    if (a > s) out.push([s, Math.min(a, head)]);
    s = b;
  }
  out.push([s, head]);
  return out.filter(([a, b]) => b > a);
}

function drawLines(x, layout, st, weight) {
  x.lineCap = 'round';
  x.lineJoin = 'round';
  // the ferry: an erased paper lane through the water, then a thin thread
  for (const ln of layout.lines) {
    if (ln.form !== 'ferry') continue;
    const h = st.drawn[ln.id];
    if (h <= 0) continue;
    x.strokeStyle = PALETTE.paper;
    x.lineWidth = FORMS.ferry.lane;
    strokeRange(x, ln.m, 0, h);
    x.strokeStyle = ln.color;
    x.lineWidth = ln.lw * weight;
    x.setLineDash([0.36, 0.18]);
    strokeRange(x, ln.m, 0, h);
    x.setLineDash([]);
  }
  for (const ln of layout.lines) {
    if (ln.form === 'ferry') continue;
    const h = st.drawn[ln.id];
    if (h <= 0) continue;
    const lw = ln.lw * weight;
    for (const [a, b] of ln.tunnels) {
      if (h <= a) continue;
      const e = Math.min(h, b);
      x.lineCap = 'butt';
      x.strokeStyle = PALETTE.ink;
      x.lineWidth = lw + 0.1;
      strokeRange(x, ln.m, a, e);
      x.strokeStyle = PALETTE.water;
      x.lineWidth = lw + 0.03;
      strokeRange(x, ln.m, a, e);
      x.strokeStyle = ln.color;
      x.lineWidth = lw * 0.72;
      x.setLineDash([0.24, 0.16]);
      strokeRange(x, ln.m, a, e);
      x.setLineDash([]);
    }
    x.lineCap = 'round';
    x.strokeStyle = ln.color;
    x.lineWidth = lw;
    for (const [a, b] of openRanges(ln.m.len, ln.tunnels, h)) strokeRange(x, ln.m, a, b);
    if (st.tickAlpha > 0.01) {
      x.globalAlpha = st.tickAlpha;
      for (let i = 0; i < ln.ticks.length; i++) {
        if (st.t < ln.tickT[i]) continue;
        const [px, py] = pointAt(ln.m, ln.ticks[i]);
        disc(x, px, py, lw * 0.3, '#FFFFFF');
      }
      x.globalAlpha = 1;
    }
  }
}

function disc(x, px, py, r, fill) {
  x.fillStyle = fill;
  x.beginPath();
  x.arc(px, py, Math.max(0, r), 0, TAU);
  x.fill();
}

function ring(x, px, py, r, w, color) {
  x.strokeStyle = color;
  x.lineWidth = w;
  x.beginPath();
  x.arc(px, py, Math.max(0, r), 0, TAU);
  x.stroke();
}

function drawStations(x, layout, st, weight) {
  for (const s of Object.values(layout.stations)) {
    const v = st.stations[s.id];
    const first = layout.byId[[...s.lines].sort((a, b) => a.arrive - b.arrive)[0].line];
    if (s.id === START_DOT.station && v.pop === 0 && st.startDot > 0) {
      const beat = 0.5 + 0.5 * Math.sin(st.t * 7);
      disc(x, s.x, s.y, MARK.stop * 1.2, first.color);
      x.globalAlpha = st.startDot * (1 - beat);
      ring(x, s.x, s.y, MARK.stop * 1.4 + 0.4 * beat, 0.05, first.color);
      x.globalAlpha = 1;
    }
    if (v.pop <= 0) continue;
    if (v.ring > 0) {
      x.globalAlpha = (1 - v.ring) * 0.9;
      ring(x, s.x, s.y, MARK.stop + 0.42 * v.ring, 0.05, first.color);
      x.globalAlpha = 1;
    }
    const isIchg = v.ichg > 0;
    if (s.drop && isIchg) {
      drawHubDrop(x, layout, s, v, st);
      continue;
    }
    if (isIchg) {
      const k = popOf(v.ichgAge) * (s.tier <= 2 ? st.growth : Math.min(st.growth, 1.3));
      disc(x, s.x, s.y, MARK.ichg * k, '#FFFFFF');
      ring(x, s.x, s.y, MARK.ichg * k - 0.035, 0.07 * weight, PALETTE.ink);
      continue;
    }
    const minor = s.tier >= 4 ? st.minorAlpha : 1;
    if (minor <= 0.01) continue;
    const k = v.pop * (s.tier <= 2 ? st.growth : 1);
    const thin = first.form !== 'rail';
    x.globalAlpha = minor;
    const r = thin ? MARK.thinStop : MARK.stop;
    disc(x, s.x, s.y, r * k, first.color);
    disc(x, s.x, s.y, r * 0.56 * k, '#FFFFFF');
    x.globalAlpha = 1;
  }
}

function popOf(age) {
  if (age < 0) return 0;
  if (age > 0.28) return 1;
  const u = age / 0.28;
  return 0.6 + 0.4 * u + 0.5 * Math.sin(Math.PI * u) * (1 - u);
}

/** The interchange disc falls onto the paper: shadow tightens, it lands, two shock rings in the meeting colours. */
function drawHubDrop(x, layout, s, v, st) {
  const age = v.ichgAge;
  const fall = clamp(age / 0.34, 0, 1);
  const height = (1 - fall) * (1 - fall);
  const R = MARK.hub * st.growth;
  const scale = 1 + 0.7 * height - (fall >= 1 ? 0.12 * Math.exp(-(age - 0.34) * 14) * Math.sin((age - 0.34) * 40) : 0);
  const sh = x.createRadialGradient(s.x + 0.5 * height, s.y + 0.7 * height, 0, s.x + 0.5 * height, s.y + 0.7 * height, R * (1.3 + 1.6 * height));
  sh.addColorStop(0, `rgba(30,22,14,${0.45 * (1 - 0.6 * height)})`);
  sh.addColorStop(1, 'rgba(30,22,14,0)');
  x.fillStyle = sh;
  x.beginPath();
  x.arc(s.x + 0.5 * height, s.y + 0.7 * height, R * (1.3 + 1.6 * height), 0, TAU);
  x.fill();
  if (fall >= 1) {
    const meet = s.lines.filter((q) => q.arrive <= st.t).sort((a, b) => a.arrive - b.arrive).slice(0, 2);
    meet.forEach((q, i) => {
      const u = clamp((age - 0.34 - i * 0.09) / 0.75, 0, 1);
      if (u <= 0 || u >= 1) return;
      x.globalAlpha = (1 - u) * 0.95;
      ring(x, s.x, s.y, R + 1.1 * Math.sqrt(u), 0.06 * (1 - 0.5 * u), layout.byId[q.line].color);
    });
    x.globalAlpha = 1;
  }
  const lift = -0.35 * height;
  disc(x, s.x, s.y + lift, R * scale, '#FFFFFF');
  ring(x, s.x, s.y + lift, R * scale - 0.045, 0.09, PALETTE.ink);
}

function drawLabels(x, layout, st) {
  for (const lb of Object.values(layout.labels)) {
    const v = st.labels[lb.id];
    if (!v || v.alpha <= 0.01) continue;
    const b = labelBox(lb, v.scale);
    drawName(x, lb.text, b.x0, b.y0, lb.em * v.scale, PALETTE.ink, v.alpha);
  }
}

function drawTips(x, layout, st) {
  for (const tip of st.tips) {
    if (tip.glow <= 0.01) continue;
    const ln = layout.byId[tip.line];
    const [px, py] = pointAt(ln.m, tip.s);
    const halo = x.createRadialGradient(px, py, 0, px, py, MARK.halo);
    halo.addColorStop(0, rgba(ln.color, 0.5 * tip.glow));
    halo.addColorStop(0.35, rgba(ln.color, 0.16 * tip.glow));
    halo.addColorStop(1, rgba(ln.color, 0));
    x.fillStyle = halo;
    x.beginPath();
    x.arc(px, py, MARK.halo, 0, TAU);
    x.fill();
    x.globalAlpha = tip.glow;
    disc(x, px, py, MARK.tip, '#FFFFFF');
    ring(x, px, py, MARK.tip, 0.07, ln.color);
    x.globalAlpha = 1;
  }
}

function drawTrains(x, layout, st) {
  if (st.trains <= 0.01) return;
  for (const ln of layout.lines) {
    if (ln.form !== 'rail' || st.t < ln.doneT) continue;
    for (let k = 0; k < 2; k++) {
      const dir = k ? -1 : 1;
      const run = (st.t - 7.35) * 2 + hash1d(ln.id.charCodeAt(1) * 3 + k, 9) * ln.m.len;
      let s = ((run % ln.m.len) + ln.m.len) % ln.m.len;
      if (dir < 0) s = ln.m.len - s;
      const [px, py, ux, uy] = pointAt(ln.m, s);
      x.save();
      x.globalAlpha = st.trains;
      x.translate(px, py);
      x.rotate(Math.atan2(uy, ux));
      // a white car with an ink rim and two windows in the line's colour
      x.fillStyle = '#FFFFFF';
      x.strokeStyle = PALETTE.ink;
      x.lineWidth = 0.045;
      x.beginPath();
      x.roundRect(-0.27, -0.1, 0.54, 0.2, 0.1);
      x.fill();
      x.stroke();
      disc(x, -0.1, 0, 0.045, ln.color);
      disc(x, 0.1, 0, 0.045, ln.color);
      x.restore();
    }
  }
}

function drawCartouche(x, st) {
  const { x0, y0, x1, y1 } = CARTOUCHE;
  const T = st.title;
  if (T.bar <= 0) return;
  x.save();
  x.beginPath();
  x.rect(x0 - 0.2, y0 - 0.2, (x1 - x0 + 0.4) * T.bar, y1 - y0 + 0.4);
  x.clip();
  x.fillStyle = rgba(PALETTE.paper, 0.96);
  x.fillRect(x0, y0, x1 - x0, y1 - y0);
  x.strokeStyle = PALETTE.ink;
  x.lineWidth = 0.09;
  x.strokeRect(x0, y0, x1 - x0, y1 - y0);
  x.lineWidth = 0.03;
  x.strokeRect(x0 + 0.16, y0 + 0.16, x1 - x0 - 0.32, y1 - y0 - 0.32);
  x.beginPath();
  x.moveTo(x0 + 3.55, y0 + 0.45);
  x.lineTo(x0 + 3.55, y1 - 0.45);
  x.stroke();
  x.restore();

  x.save();
  x.textBaseline = 'middle';
  x.fillStyle = PALETTE.ink;
  x.globalAlpha = T.name;
  setType(x, 'MaShanZheng', 400, 1.85, '北冥');
  x.fillText('北冥', x0 + 0.42, (y0 + y1) / 2 + 0.06);
  x.globalAlpha = T.sub;
  setType(x, 'NotoSansSC', 600, 0.86, '远洋导航');
  x.fillText('远洋导航', x0 + 3.95, y0 + 1.05);
  // a printed scale: one kilometre
  x.globalAlpha = T.scale;
  const bx = x0 + 3.95;
  const by = y1 - 0.85;
  const one = 1 / KM_PER_G;
  x.lineWidth = 0.05;
  x.strokeStyle = PALETTE.ink;
  x.fillStyle = PALETTE.ink;
  x.strokeRect(bx, by - 0.08, one * 2, 0.16);
  x.fillRect(bx, by - 0.08, one, 0.16);
  setType(x, 'Barlow', 500, 0.42, '0 1 2 km');
  x.fillText('0', bx - 0.05, by + 0.42);
  x.fillText('1', bx + one - 0.1, by + 0.42);
  x.fillText('2 km', bx + 2 * one - 0.1, by + 0.42);
  x.restore();
}

function inkChart(layers, layout, st) {
  const { sheet, base, tex, tooth } = layers;
  const x = tex.getContext('2d');
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.globalCompositeOperation = 'source-over';
  x.globalAlpha = 1;
  x.drawImage(base, 0, 0);
  toG(x, sheet);
  x.save();
  x.beginPath();
  x.rect(SHEET.x0, SHEET.y0, SHEET.x1 - SHEET.x0, SHEET.y1 - SHEET.y0);
  x.clip();
  const weight = st.params.lineWeight;
  drawLines(x, layout, st, weight);
  drawStations(x, layout, st, weight);
  drawLabels(x, layout, st);
  drawTrains(x, layout, st);
  drawCartouche(x, st);
  drawTips(x, layout, st);
  x.restore();
  // paper tooth bites into paper and ink alike
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.globalCompositeOperation = 'multiply';
  x.globalAlpha = 0.1;
  x.fillStyle = x.createPattern(tooth, 'repeat');
  x.fillRect(0, 0, sheet.w, sheet.h);
  x.globalCompositeOperation = 'source-over';
  x.globalAlpha = 1;
}

/* ------------------------------------------------------------------ camera: plane to screen, depth of field */

/** Affine map (canvas setTransform order) that is exact on the strip's top row, from sheet G to screen px. */
export function stripAffine(rig, W, y0, y1) {
  const A = toSheet(rig, 0, y0);
  const B = toSheet(rig, W, y0);
  const C = toSheet(rig, 0, y1);
  if (!A || !B || !C) return null;
  const ux = B[0] - A[0];
  const uy = B[1] - A[1];
  const vx = C[0] - A[0];
  const vy = C[1] - A[1];
  const det = ux * vy - vx * uy;
  if (Math.abs(det) < 1e-12) return null;
  const sh = y1 - y0;
  const a = (W * vy) / det;
  const c = (-W * vx) / det;
  const b = (-sh * uy) / det;
  const d = (sh * ux) / det;
  return [a, b, c, d, -(a * A[0] + c * A[1]), y0 - (b * A[0] + d * A[1])];
}

function layPlanes(s, W, H, rig, planes) {
  s.setTransform(1, 0, 0, 1, 0, 0);
  s.fillStyle = PALETTE.tableDeep;
  s.fillRect(0, 0, W, H);
  s.imageSmoothingEnabled = true;
  s.imageSmoothingQuality = 'high';
  const hs = Math.max(2, Math.round((3 * H) / FRAME_H));
  for (let y0 = 0; y0 < H; y0 += hs) {
    const y1 = Math.min(H, y0 + hs);
    const m = stripAffine(rig, W, y0, y1);
    if (!m) continue;
    s.save();
    s.beginPath();
    s.rect(0, y0, W, y1 - y0);
    s.clip();
    for (const p of planes) {
      s.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
      s.transform(1 / p.geo.k, 0, 0, 1 / p.geo.k, p.geo.ox, p.geo.oy);
      s.drawImage(p.canvas, 0, 0);
    }
    s.restore();
  }
}

/** Blur in px of a screen row: aperture x |depth - focus| / depth, capped. */
export function rowBlur(rig, cam, H, y) {
  const hit = toSheet(rig, rig.W / 2, y);
  if (!hit) return 0;
  const d = hit[2];
  return Math.min((16 * H) / FRAME_H, ((cam.ap * H) / 1080) * (Math.abs(d - rig.D) / d));
}

const BLUR_STEPS = [0, 1.2, 2.8, 5.6, 11];

function depthOfField(g, layers, W, H, rig, cam) {
  const k = H / FRAME_H;
  g.drawImage(layers.screen, 0, 0);
  const hs = Math.max(2, Math.round(4 * k));
  const rows = [];
  let peak = 0;
  for (let y0 = 0; y0 < H; y0 += hs) {
    const b = rowBlur(rig, cam, H, Math.min(H - 1, y0 + hs / 2));
    rows.push([y0, Math.min(hs, H - y0), b]);
    peak = Math.max(peak, b);
  }
  const radii = BLUR_STEPS.map((r) => r * k);
  for (let i = 1; i < radii.length; i++) {
    if (radii[i - 1] > peak) break;
    const x = layers.blur[i - 1].getContext('2d');
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, W, H);
    x.filter = `blur(${radii[i].toFixed(2)}px)`;
    x.drawImage(layers.screen, 0, 0);
    x.filter = 'none';
  }
  const src = (i) => (i === 0 ? layers.screen : layers.blur[i - 1]);
  for (const [y0, h, b] of rows) {
    let i = 0;
    while (i < radii.length - 2 && b > radii[i + 1]) i++;
    const f = clamp((b - radii[i]) / (radii[i + 1] - radii[i]), 0, 1);
    if (i > 0) g.drawImage(src(i), 0, y0, W, h, 0, y0, W, h);
    if (f > 0.02) {
      g.globalAlpha = f;
      g.drawImage(src(i + 1), 0, y0, W, h, 0, y0, W, h);
      g.globalAlpha = 1;
    }
  }
}

/* ------------------------------------------------------------------ screen-space finish */

function finish(g, layers, W, H, st) {
  const cam = st.cam;
  const sheen = smoothstep(28, 56, cam.tilt);
  if (sheen > 0.01) {
    const sg = g.createLinearGradient(0, 0, 0, H * 0.55);
    sg.addColorStop(0, `rgba(255,246,228,${0.16 * sheen})`);
    sg.addColorStop(1, 'rgba(255,246,228,0)');
    g.globalCompositeOperation = 'screen';
    g.fillStyle = sg;
    g.fillRect(0, 0, W, H * 0.55);
    g.globalCompositeOperation = 'source-over';
  }
  const vg = g.createRadialGradient(W / 2, H * 0.52, Math.min(W, H) * 0.38, W / 2, H * 0.52, Math.hypot(W, H) * 0.62);
  vg.addColorStop(0, 'rgba(14,9,5,0)');
  vg.addColorStop(1, 'rgba(14,9,5,0.42)');
  g.fillStyle = vg;
  g.fillRect(0, 0, W, H);
  const pat = g.createPattern(layers.grain, 'repeat');
  const ox = Math.floor(hash1d(st.frame, 3) * 160);
  const oy = Math.floor(hash1d(st.frame, 4) * 160);
  g.save();
  g.translate(-ox, -oy);
  g.globalCompositeOperation = 'overlay';
  g.globalAlpha = 0.09;
  g.fillStyle = pat;
  g.fillRect(ox, oy, W, H);
  g.restore();
}

function drawDrum(g, x, y, w, h, pos, speed, dim) {
  g.save();
  g.beginPath();
  g.roundRect(x, y, w, h, h * 0.12);
  g.fillStyle = PALETTE.drum;
  g.fill();
  g.clip();
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  setType(g, 'Barlow', 500, h * 0.74, '0123456789');
  const base = Math.floor(pos);
  const frac = pos - base;
  const smear = clamp(Math.abs(speed) / 14, 0, 1);
  const copies = smear > 0.05 ? 5 : 1;
  for (let c = 0; c < copies; c++) {
    const jitter = copies > 1 ? (c / (copies - 1) - 0.5) * smear * 0.9 : 0;
    g.globalAlpha = (copies > 1 ? 1.6 / copies : 1) * (dim ? 0.32 : 1);
    for (let k = -1; k <= 1; k++) {
      const digit = (((base + k) % 10) + 10) % 10;
      const cy = y + h / 2 - (k - frac + jitter) * h;
      g.fillStyle = PALETTE.drumDigit;
      g.fillText(String(digit), x + w / 2, cy + h * 0.03);
    }
  }
  g.globalAlpha = 1;
  // drum curvature: dark top and bottom, a soft highlight band
  const cg = g.createLinearGradient(0, y, 0, y + h);
  cg.addColorStop(0, 'rgba(0,0,0,0.75)');
  cg.addColorStop(0.3, 'rgba(0,0,0,0)');
  cg.addColorStop(0.46, 'rgba(255,255,255,0.08)');
  cg.addColorStop(0.7, 'rgba(0,0,0,0)');
  cg.addColorStop(1, 'rgba(0,0,0,0.75)');
  g.fillStyle = cg;
  g.fillRect(x, y, w, h);
  g.restore();
}

function drawCounter(g, W, H, st) {
  const a = st.counterIn;
  if (a <= 0.01) return;
  const R = counterRect(H);
  const k = H / FRAME_H;
  g.save();
  g.globalAlpha = a;
  g.shadowColor = 'rgba(0,0,0,0.45)';
  g.shadowBlur = 14 * k;
  g.shadowOffsetY = 4 * k;
  g.beginPath();
  g.roundRect(R.x0, R.y0, R.x1 - R.x0, R.y1 - R.y0, 6 * k);
  g.fillStyle = PALETTE.plate;
  g.fill();
  g.shadowColor = 'rgba(0,0,0,0)';
  g.strokeStyle = PALETTE.ink;
  g.lineWidth = 1.5 * k;
  g.stroke();
  g.beginPath();
  g.roundRect(R.x0 + 4 * k, R.y0 + 4 * k, R.x1 - R.x0 - 8 * k, R.y1 - R.y0 - 8 * k, 4 * k);
  g.lineWidth = 0.7 * k;
  g.stroke();
  const rowH = (R.y1 - R.y0 - 20 * k) / 2;
  COUNTER.forEach((row, ri) => {
    const cs = st.counter[ri];
    const y = R.y0 + 10 * k + ri * rowH;
    g.fillStyle = PALETTE.ink;
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    setType(g, 'NotoSansSC', 600, 17 * k, row.label);
    g.fillText(row.label, R.x0 + 16 * k, y + rowH / 2);
    const dw = 30 * k;
    const dh = rowH - 12 * k;
    let x = R.x0 + 98 * k;
    const n = row.ints + row.decs;
    const lead = cs.spinning ? -1 : cs.pos.findIndex((p, i) => i >= row.ints - 1 || Math.round(p) % 10 !== 0);
    for (let i = 0; i < n; i++) {
      if (i === row.ints) {
        g.fillStyle = PALETTE.ink;
        g.beginPath();
        g.arc(x + 3 * k, y + rowH / 2 + dh * 0.32, 2.2 * k, 0, TAU);
        g.fill();
        x += 8 * k;
      }
      drawDrum(g, x, y + 6 * k, dw, dh, cs.pos[i], cs.speed[i], !cs.spinning && i < lead);
      x += dw + 3 * k;
    }
    g.fillStyle = PALETTE.ink;
    g.textAlign = 'left';
    if (/^[0-9a-zA-Z :.%]+$/.test(row.unit)) setType(g, 'Barlow', 500, 19 * k, row.unit);
    else setType(g, 'NotoSansSC', 500, 16 * k, row.unit);
    g.fillText(row.unit, x + 5 * k, y + rowH / 2 + 1 * k);
  });
  g.restore();
}

/* ------------------------------------------------------------------ frame */

export function renderRouteFrame(g, size, state, cache) {
  const [W, H] = size;
  const layers = layersFor(g, W, H, cache);
  const layout = layoutFor(state.params.accentColor);
  inkChart(layers, layout, state);
  const rig = cameraRig(state.cam, W, H);
  const s = layers.screen.getContext('2d');
  layPlanes(s, W, H, rig, [
    { canvas: layers.tableTex, geo: layers.table },
    { canvas: layers.tex, geo: layers.sheet },
  ]);
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  depthOfField(g, layers, W, H, rig, state.cam);
  finish(g, layers, W, H, state);
  drawCounter(g, W, H, state);
  g.restore();
}

/* ------------------------------------------------------------------ pixel filter */

const FILTER_TONES = Object.freeze({
  paper: parseHexColor(PALETTE.paper),
  water: parseHexColor(PALETTE.water),
  shade: parseHexColor(PALETTE.paperShade),
  ink: parseHexColor(PALETTE.ink),
});

/** Reprint any frame as a route chart: paper / water / accent / ink tiers, ink edges, a pen glow sliding on a 45-degree path. */
export function reprintAsChart(rgbaIn, w, h, t, resolved) {
  const out = new Uint8ClampedArray(rgbaIn.length);
  const lum = new Float32Array(w * h);
  for (let i = 0, p = 0; p < lum.length; i += 4, p++) lum[p] = rgbLuma(rgbaIn[i], rgbaIn[i + 1], rgbaIn[i + 2]);
  const accent = parseHexColor(resolved.accentColor, [216, 53, 43]);
  const edgeAt = 0.3 / resolved.lineWeight;
  const u = clamp(t / DURATION, 0, 1);
  const tipX = lerp(0.12, 0.88, u) * w;
  const tipY = lerp(0.12, 0.88, u) * h;
  const reach = Math.max(2, Math.min(w, h) * 0.12);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const l = lum[p];
      const gx = lum[y * w + Math.min(w - 1, x + 1)] - lum[y * w + Math.max(0, x - 1)];
      const gy = lum[Math.min(h - 1, y + 1) * w + x] - lum[Math.max(0, y - 1) * w + x];
      let c;
      if (l > 0.74) c = FILTER_TONES.paper;
      else if (l > 0.52) c = FILTER_TONES.water;
      else if (l > 0.3) c = accent;
      else c = FILTER_TONES.shade;
      if (Math.abs(gx) + Math.abs(gy) > edgeAt) c = mixRgb(c, FILTER_TONES.ink, 0.9);
      const glow = 0.55 * Math.exp(-Math.hypot(x - tipX, y - tipY) / reach);
      const i = p * 4;
      out[i] = lerp(c[0], accent[0], glow);
      out[i + 1] = lerp(c[1], accent[1], glow);
      out[i + 2] = lerp(c[2], accent[2], glow);
      out[i + 3] = rgbaIn[i + 3];
    }
  }
  return out;
}

/* ------------------------------------------------------------------ card entry */

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  const cache = {};
  let frame = null;
  let sub = 0;
  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      applyPostToCanvas: false,
      process(rgbaIn, size) {
        const [w, h] = checkRgba(rgbaIn, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const { styleState } = evaluate(ctx, resolved, frame, sub);
        return reprintAsChart(rgbaIn, w, h, styleState.t, resolved);
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const state = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        renderRouteFrame(ctx2d, size, state, cache);
      },
    },
    dispose() {
      cache.key = null;
      cache.layers = null;
    },
  };
}
