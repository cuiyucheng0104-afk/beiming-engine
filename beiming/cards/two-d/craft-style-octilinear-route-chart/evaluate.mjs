// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 transit-map 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/transit-map/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/octilinear-route-chart · data half.
// A schematic route chart of a harbour town on the North Sea, printed on a sheet that lies on a dark table.
// Everything on the sheet is measured in grid steps (G): routes run only at 0 / 45 / 90 degrees, every corner
// takes one fillet radius, and a line exists exactly as far as its pen tip has travelled.
// evaluate() turns a frame into a plain styleState: the perspective camera over the sheet, how far every line is
// drawn, station pops and interchanges, which names show, and the two-row drum counter.
// Film 「远洋」: the red route is drawn from 东门 under the river to the fish market, the green line arrives and
// the interchange falls onto 鱼市, the town's other lines burst out while a ferry crosses to the far-sea isle,
// then the camera rises until the whole chart and the table edge show. Pure isomorphic ES module.
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeInOutSine, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const FPS = 30;
export const DURATION = 10;
export const FRAME_W = 1280;
export const FRAME_H = 720;
export const DEG = Math.PI / 180;
/** Pinhole lens: 32 degree vertical field; focal length in px for a 720-px-tall frame. */
export const FOCAL_720 = 360 / Math.tan(16 * DEG);
export const MAX_TILT = 64;

/* ------------------------------------------------------------------ the sheet and its geography (G, y down) */

export const SHEET = Object.freeze({ x0: -1.5, y0: -4, x1: 33.5, y1: 21.5 });
/** The North Sea fills the west; its coast steps only at 0/45/90 degrees. */
export const SEA = Object.freeze([[9, -6], [9, 5], [11, 7], [11, 13], [8, 16], [-4, 16], [-4, -6]]);
/** The far-sea isle (land inside the water). */
export const ISLE = Object.freeze([[2.5, 4], [5.5, 4], [6.5, 5], [6.5, 7.5], [5.5, 8.5], [2.5, 8.5], [1.5, 7.5], [1.5, 5]]);
/** The river: a band flowing west into the sea. */
export const RIVER = Object.freeze({ pts: [[35, 10.5], [26, 10.5], [24.5, 9], [17, 9], [15.5, 10.5], [10.4, 10.5]], w: 0.95 });
/** The title cartouche in the north-east margin of the sheet. */
export const CARTOUCHE = Object.freeze({ x0: 22.6, y0: -3.5, x1: 31.6, y1: -0.5 });
/** Map scale used by the counter and the printed scale bar. */
export const KM_PER_G = 0.9;

/* ------------------------------------------------------------------ hand-built stroke type for station names */

// One 12 x 12 box per character, y down; each stroke is a flat list x0, y0, x1, y1, ... drawn monoline with round ends.
export const GLYPHS = Object.freeze({
  东: [[1.2, 2.8, 10.8, 2.8], [5.6, 0.6, 2.6, 6.4, 10.2, 6.4], [6.6, 3.2, 6.6, 10.6, 5.4, 11.6, 4.4, 11.0], [3.8, 8.2, 2.0, 10.6], [8.6, 8.2, 10.6, 10.6]],
  门: [[2.0, 0.8, 3.2, 2.4], [1.8, 3.4, 1.8, 11.6], [4.4, 1.8, 10.2, 1.8, 10.2, 10.6, 9.0, 11.6, 7.8, 11.0]],
  中: [[1.8, 3.4, 1.8, 8.8], [1.8, 3.4, 10.2, 3.4, 10.2, 8.8], [1.8, 8.2, 10.2, 8.2], [6.0, 0.6, 6.0, 11.6]],
  川: [[2.8, 1.2, 2.8, 6.8, 1.0, 11.2], [6.0, 1.8, 6.0, 10.2], [9.8, 0.8, 9.8, 11.6]],
  鱼: [[4.8, 0.6, 2.2, 3.6], [4.2, 1.8, 8.2, 1.8, 6.4, 3.8], [2.4, 3.8, 2.4, 8.6], [2.4, 3.8, 9.6, 3.8, 9.6, 8.6], [2.4, 6.2, 9.6, 6.2], [6.0, 3.8, 6.0, 8.4], [2.4, 8.4, 9.6, 8.4], [0.8, 10.8, 11.2, 10.8]],
  市: [[6.0, 0.4, 6.0, 2.4], [1.0, 2.8, 11.0, 2.8], [2.6, 5.2, 2.6, 10.4], [2.6, 5.2, 9.4, 5.2, 9.4, 9.8, 8.4, 10.6], [6.0, 2.8, 6.0, 11.6]],
  灯: [[1.2, 4.4, 2.0, 6.2], [4.8, 3.8, 4.0, 5.8], [3.0, 0.8, 3.0, 6.6, 0.8, 11.2], [3.0, 6.6, 5.2, 10.8], [6.2, 1.8, 11.4, 1.8], [9.0, 1.8, 9.0, 10.6, 7.9, 11.6, 7.0, 11.0]],
  台: [[6.0, 0.6, 2.8, 5.0, 9.6, 4.6], [8.2, 2.8, 10.2, 5.4], [2.6, 6.8, 2.6, 11.6], [2.6, 6.8, 9.4, 6.8, 9.4, 11.6], [2.6, 11.0, 9.4, 11.0]],
  远: [[4.8, 1.4, 10.6, 1.4], [3.8, 4.4, 11.4, 4.4], [6.4, 4.4, 6.0, 7.0, 4.4, 8.8], [8.6, 4.4, 8.6, 7.6, 9.2, 8.4, 11.2, 8.4, 11.2, 7.2],
    [1.2, 0.8, 2.4, 2.2], [0.6, 4.2, 2.6, 4.2, 2.6, 8.6, 1.0, 10.0], [2.0, 9.2, 3.8, 10.6, 11.6, 10.8]],
  洋: [[1.0, 1.2, 2.2, 2.6], [0.6, 4.6, 1.8, 5.8], [0.6, 11.0, 2.6, 7.4], [5.4, 0.4, 6.2, 1.8], [10.2, 0.4, 9.2, 1.8],
    [4.0, 2.8, 11.4, 2.8], [4.4, 5.6, 11.0, 5.6], [3.6, 8.4, 11.8, 8.4], [7.6, 2.8, 7.6, 11.6]],
  北: [[4.4, 0.6, 4.4, 11.4], [1.0, 4.8, 4.4, 4.8], [0.8, 10.4, 4.4, 8.2], [10.8, 3.2, 7.6, 5.6], [7.6, 0.6, 7.6, 10.0, 8.6, 11.0, 11.0, 11.0, 11.0, 9.2]],
  白: [[6.6, 0.3, 5.4, 2.4], [2.2, 2.6, 2.2, 11.6], [2.2, 2.6, 9.8, 2.6, 9.8, 11.6], [2.2, 7.0, 9.8, 7.0], [2.2, 11.0, 9.8, 11.0]],
  石: [[1.0, 1.8, 11.0, 1.8], [5.4, 1.8, 1.0, 8.4], [3.6, 6.2, 3.6, 11.6], [3.6, 6.2, 10.2, 6.2, 10.2, 11.6], [3.6, 11.0, 10.2, 11.0]],
  西: [[1.0, 1.6, 11.0, 1.6], [2.0, 4.2, 2.0, 11.4], [2.0, 4.2, 10.0, 4.2, 10.0, 11.4], [2.0, 10.8, 10.0, 10.8], [4.8, 1.6, 4.8, 6.6, 3.4, 8.2], [7.2, 1.6, 7.2, 7.6, 8.8, 7.6]],
  口: [[2.0, 2.4, 2.0, 10.6], [2.0, 2.4, 10.0, 2.4, 10.0, 10.6], [2.0, 10.0, 10.0, 10.0]],
  山: [[6.0, 0.8, 6.0, 10.6], [1.6, 4.0, 1.6, 10.6, 10.4, 10.6, 10.4, 4.0]],
});

/** Characters of `text` the stroke type cannot draw. */
export function missingGlyphs(text) {
  return [...new Set([...text].filter((ch) => !GLYPHS[ch]))];
}

export const GLYPH_PITCH = 1.07;
export function nameWidth(text, em) {
  const n = [...text].length;
  return Math.max(0, n * em * GLYPH_PITCH - em * (GLYPH_PITCH - 1));
}

/* ------------------------------------------------------------------ polyline toolkit */

export function measure(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { pts, cum, len: cum[cum.length - 1] };
}

function segIndex(m, s) {
  let lo = 0;
  let hi = m.cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (m.cum[mid] < s) lo = mid;
    else hi = mid;
  }
  return hi;
}

/** Point and unit tangent at arc length s: [x, y, ux, uy]. */
export function pointAt(m, s) {
  const d = clamp(s, 0, m.len);
  const i = Math.max(1, segIndex(m, d));
  const a = m.pts[i - 1];
  const b = m.pts[i];
  const l = m.cum[i] - m.cum[i - 1] || 1;
  const k = (d - m.cum[i - 1]) / l;
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, (b[0] - a[0]) / l, (b[1] - a[1]) / l];
}

/** The polyline between arc lengths a and b. */
export function slicePath(m, a, b) {
  const s0 = clamp(Math.min(a, b), 0, m.len);
  const s1 = clamp(Math.max(a, b), 0, m.len);
  const out = [pointAt(m, s0).slice(0, 2)];
  for (let i = 1; i < m.pts.length - 1; i++) if (m.cum[i] > s0 && m.cum[i] < s1) out.push(m.pts[i]);
  out.push(pointAt(m, s1).slice(0, 2));
  return out;
}

function segDist(px, py, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy || 1;
  const k = clamp(((px - a[0]) * dx + (py - a[1]) * dy) / l2, 0, 1);
  return Math.hypot(px - a[0] - dx * k, py - a[1] - dy * k);
}

export function polyDist(px, py, pts) {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) best = Math.min(best, segDist(px, py, pts[i - 1], pts[i]));
  return best;
}

export function insidePolygon(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Arc length of the point on m nearest to (x, y). */
function nearestS(m, x, y) {
  let best = Infinity;
  let bs = 0;
  for (let i = 1; i < m.pts.length; i++) {
    const a = m.pts[i - 1];
    const b = m.pts[i];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy || 1;
    const k = clamp(((x - a[0]) * dx + (y - a[1]) * dy) / l2, 0, 1);
    const d = Math.hypot(x - a[0] - dx * k, y - a[1] - dy * k);
    if (d < best) {
      best = d;
      bs = m.cum[i - 1] + k * (m.cum[i] - m.cum[i - 1]);
    }
  }
  return bs;
}

/** Is a segment horizontal, vertical or at 45 degrees? */
export function isOctilinearRun(a, b) {
  const dx = Math.abs(b[0] - a[0]);
  const dy = Math.abs(b[1] - a[1]);
  return dx < 1e-9 || dy < 1e-9 || Math.abs(dx - dy) < 1e-9;
}

/** Join two points with at most one bend: straight then diagonal, or diagonal first when asked. */
export function octilinearJoin(a, b, diagonalFirst = false) {
  if (isOctilinearRun(a, b)) return [b];
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const m = Math.min(Math.abs(dx), Math.abs(dy));
  const diag = [Math.sign(dx) * m, Math.sign(dy) * m];
  const bend = diagonalFirst ? [a[0] + diag[0], a[1] + diag[1]] : [b[0] - diag[0], b[1] - diag[1]];
  return [bend, b];
}

/** Replace every corner by a circular fillet of radius r (shortened where the legs are short). */
export function filletCorners(pts, r) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const a = pts[i - 1];
    const b = pts[i + 1];
    const la = Math.hypot(p[0] - a[0], p[1] - a[1]);
    const lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
    const ix = (p[0] - a[0]) / la;
    const iy = (p[1] - a[1]) / la;
    const ox = (b[0] - p[0]) / lb;
    const oy = (b[1] - p[1]) / lb;
    const turn = Math.acos(clamp(ix * ox + iy * oy, -1, 1));
    if (turn < 1e-6) {
      out.push(p);
      continue;
    }
    const reach = Math.min(r * Math.tan(turn / 2), la * 0.45, lb * 0.45);
    const rr = reach / Math.tan(turn / 2);
    const enter = [p[0] - ix * reach, p[1] - iy * reach];
    const side = ix * oy - iy * ox > 0 ? 1 : -1;
    const cx = enter[0] - iy * rr * side;
    const cy = enter[1] + ix * rr * side;
    const a0 = Math.atan2(enter[1] - cy, enter[0] - cx);
    const steps = Math.max(3, Math.round(turn / (Math.PI / 24)));
    for (let k = 0; k <= steps; k++) {
      const ang = a0 + side * turn * (k / steps);
      out.push([cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/* ------------------------------------------------------------------ the network */

// tier 1: hub (name at every scale), 2: route stop or interchange, 3: named stop, 4: unnamed stop.
const STATIONS = {
  dongmen: { x: 29, y: 5, name: '东门', tier: 2 },
  dongchuan: { x: 27, y: 5, name: '东川', tier: 2 },
  zhongchuan: { x: 24.5, y: 5, name: '中川', tier: 2 },
  zhongmen: { x: 22, y: 7.5, name: '中门', tier: 2 },
  yushi: { x: 18, y: 11.5, name: '鱼市', tier: 1 },
  xishi: { x: 14.6, y: 11.5, name: '西市', tier: 3 },
  dengtai: { x: 11.3, y: 11.5, name: '灯台', tier: 2 },
  yuanyang: { x: 6.2, y: 6.4, name: '远洋', tier: 1 },
  beimen: { x: 18, y: 0.5, name: '北门', tier: 2 },
  beishi: { x: 18, y: 3, name: '北市', tier: 2 },
  zhongshi: { x: 18, y: 6.4, name: '中市', tier: 3 },
  shimen: { x: 19, y: 16.5, name: '石门', tier: 2 },
  baishi: { x: 20, y: 17.5, name: '白石', tier: 3 },
  xikou: { x: 12, y: 5.5, name: '西口', tier: 3 },
  shanmen: { x: 14.6, y: 8.1, name: '山门', tier: 3 },
  dongshan: { x: 29.5, y: 14, name: '东山', tier: 3 },
  dongtai: { x: 27, y: 7.5, name: '东台', tier: 2 },
  baishan: { x: 27, y: 14, name: '白山', tier: 2 },
  zhongshan: { x: 22, y: 14, name: '中山', tier: 2 },
  ximen: { x: 12.5, y: 3, name: '西门', tier: 3 },
  beitai: { x: 15.2, y: 3, name: '北台', tier: 3 },
  baimen: { x: 22, y: 3, name: '白门', tier: 2 },
  chuankou: { x: 28, y: 8.5, name: '川口', tier: 3 },
  beikou: { x: 27, y: 0.5, name: '北口', tier: 2 },
  s5a: { x: 27, y: 11.9, tier: 4 },
  shanchuan: { x: 26.5, y: 16.5, name: '山口', tier: 2 },
  shichuan: { x: 25, y: 18, name: '石川', tier: 3 },
  beichuan: { x: 12, y: -2, name: '北川', tier: 3 },
  beishan: { x: 22, y: 0.5, name: '北山', tier: 2 },
  shishan: { x: 31, y: 0.5, name: '石山', tier: 3 },
  xishan: { x: 2.5, y: 18.5, name: '西山', tier: 3 },
  shitai: { x: 8.6, y: 18.5, name: '石台', tier: 3 },
  baichuan: { x: 15.2, y: 16.5, name: '白川', tier: 3 },
  taishan: { x: 30.5, y: 16.5, name: '台山', tier: 3 },
  yushan: { x: 22, y: 19.5, name: '鱼山', tier: 3 },
};

// Lines are listed in drawing order. Route items: a station id or a bare bend point [x, y].
const LINE_DEFS = [
  { id: 'L7', num: '7', color: '#8C8332', form: 'rail', route: ['beichuan', [15.5, -2], 'beimen', 'beishan', 'beikou', 'shishan'] },
  { id: 'L6', num: '6', color: '#D9488F', form: 'rail', route: ['xishan', 'shitai', [13, 18.5], 'baichuan', 'shimen', 'zhongshan', 'shanchuan', 'taishan'] },
  { id: 'L8', num: '8', color: '#33AFC8', form: 'rail', route: ['beishan', 'baimen', 'zhongmen', 'zhongshan', 'yushan'] },
  { id: 'L3', num: '3', color: '#E5AD24', form: 'rail', route: ['ximen', 'beitai', 'beishi', 'baimen', [22.5, 3], 'zhongchuan', 'dongtai', 'chuankou'] },
  { id: 'L4', num: '4', color: '#7B4FA6', form: 'rail', route: ['dongshan', 'baishan', 'zhongshan', [20.5, 14], 'yushi', 'shanmen', 'xikou'] },
  { id: 'L5', num: '5', color: '#2B7FC3', form: 'thin', route: ['beikou', 'dongchuan', 'dongtai', 's5a', 'baishan', [27, 16], 'shanchuan', 'shichuan'] },
  { id: 'L2', num: '2', color: '#2E9C58', form: 'rail', route: ['beimen', 'beishi', 'zhongshi', 'yushi', [18, 15.5], 'shimen', 'baishi'] },
  { id: 'L1', num: '1', color: 'accent', form: 'rail', route: ['dongmen', 'dongchuan', 'zhongchuan', 'zhongmen', 'yushi', 'xishi', 'dengtai'] },
  { id: 'F', num: '9', color: '#E07A2C', form: 'ferry', route: ['dengtai', 'yuanyang'] },
];

// Sizes in G. They are tuned against a stop spacing of roughly 1.2 to 2 G: a rail line is about a seventh of that.
export const FORMS = Object.freeze({
  rail: { lw: 0.22, fillet: 0.5, minor: true },
  thin: { lw: 0.11, fillet: 0.42, minor: false },
  ferry: { lw: 0.12, fillet: 0.4, minor: false, lane: 0.4 },
});
export const MARK = Object.freeze({ stop: 0.16, thinStop: 0.11, ichg: 0.21, hub: 0.3, tip: 0.16, halo: 1.1, minorGap: 1.25 });

/** Pen phases: a tip draws one line from station `from` to station `to` between t0 and t1 (seconds). */
export const PHASES = Object.freeze([
  { line: 'L1', from: 'dongmen', to: 'yushi', t0: 1.55, t1: 4.55 },
  { line: 'L2', from: 'beimen', to: 'yushi', t0: 2.35, t1: 4.3 },
  { line: 'L4', from: 'dongshan', to: 'xikou', t0: 5.25, t1: 7.15 },
  { line: 'L1', from: 'yushi', to: 'dengtai', t0: 5.3, t1: 6.2 },
  { line: 'L3', from: 'ximen', to: 'chuankou', t0: 5.35, t1: 7.05 },
  { line: 'L2', from: 'yushi', to: 'baishi', t0: 5.45, t1: 6.35 },
  { line: 'L7', from: 'beichuan', to: 'shishan', t0: 5.4, t1: 7.1 },
  { line: 'L6', from: 'xishan', to: 'taishan', t0: 5.5, t1: 7.25 },
  { line: 'L5', from: 'beikou', to: 'shichuan', t0: 5.55, t1: 7.1 },
  { line: 'L8', from: 'beishan', to: 'yushan', t0: 5.6, t1: 7.0 },
  { line: 'F', from: 'dengtai', to: 'yuanyang', t0: 6.3, t1: 7.3 },
]);

/** Interchanges that fall onto the paper instead of popping. */
export const DROPS = Object.freeze({ yushi: true });
export const ROUTE_STATIONS = Object.freeze(['dongmen', 'yushi', 'dengtai', 'yuanyang']);
export const START_DOT = Object.freeze({ station: 'dongmen', t0: 0.2 });

function buildLines(accentHex) {
  const lines = [];
  for (const def of LINE_DEFS) {
    const form = FORMS[def.form];
    const anchors = [];
    for (const item of def.route) {
      const p = typeof item === 'string' ? [STATIONS[item].x, STATIONS[item].y] : item;
      if (!anchors.length) anchors.push(p);
      else anchors.push(...octilinearJoin(anchors[anchors.length - 1], p));
    }
    const m = measure(filletCorners(anchors, form.fillet));
    const stops = def.route.filter((it) => typeof it === 'string').map((id) => ({ id, s: nearestS(m, STATIONS[id].x, STATIONS[id].y) }));
    lines.push({ ...def, color: def.color === 'accent' ? accentHex : def.color, form: def.form, lw: form.lw, raw: anchors, m, stops });
  }
  return lines;
}

function tunnelsOf(line) {
  if (line.form === 'ferry') return [];
  const out = [];
  const reach = RIVER.w / 2 + 0.06;
  let open = -1;
  const step = 0.04;
  for (let s = 0; s <= line.m.len + step; s += step) {
    const [x, y] = pointAt(line.m, s);
    const inside = s <= line.m.len && polyDist(x, y, RIVER.pts) < reach;
    if (inside && open < 0) open = s;
    if (!inside && open >= 0) {
      out.push([open, Math.min(s, line.m.len)]);
      open = -1;
    }
  }
  return out;
}

/** Small unnamed stops spread between named stations (kept off tunnels and away from every station). */
function minorStopsOf(line) {
  if (!FORMS[line.form].minor) return [];
  const out = [];
  const sorted = [...line.stops].sort((a, b) => a.s - b.s);
  for (let i = 1; i < sorted.length; i++) {
    const gap = sorted[i].s - sorted[i - 1].s;
    const n = Math.round(gap / MARK.minorGap);
    for (let k = 1; k < n; k++) {
      const s = sorted[i - 1].s + (gap * k) / n;
      if (line.tunnels.some(([a, b]) => s > a - 0.45 && s < b + 0.45)) continue;
      const [x, y] = pointAt(line.m, s);
      if (Object.values(STATIONS).some((st) => Math.hypot(st.x - x, st.y - y) < 0.6)) continue;
      out.push(s);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ pen speed: slow on stations, never stopped */

function buildProfile(line, ph) {
  const s0 = line.stops.find((q) => q.id === ph.from).s;
  const s1 = line.stops.find((q) => q.id === ph.to).s;
  const dir = Math.sign(s1 - s0) || 1;
  const len = Math.abs(s1 - s0);
  const marks = line.stops.map((q) => Math.abs(q.s - s0)).filter((d) => d > 0.05 && d < len - 0.05);
  const N = 240;
  const cumT = [0];
  for (let i = 1; i <= N; i++) {
    const d = (len * (i - 0.5)) / N;
    let v = 1;
    for (const mk of marks) v -= 0.42 * Math.exp(-(((d - mk) / 0.45) ** 2));
    v *= 0.35 + 0.65 * Math.min(smoothstep(0, 1.1, d), smoothstep(0, 0.9, len - d));
    cumT.push(cumT[i - 1] + len / N / Math.max(0.12, v));
  }
  const total = cumT[N];
  return { ...ph, s0, s1, dir, len, N, cumT: cumT.map((v) => v / total) };
}

/** Arc length reached by a phase at time t (monotone in t). */
export function phaseHead(pf, t) {
  if (t <= pf.t0) return pf.s0;
  if (t >= pf.t1) return pf.s1;
  const u = (t - pf.t0) / (pf.t1 - pf.t0);
  let lo = 0;
  let hi = pf.N;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pf.cumT[mid] < u) lo = mid;
    else hi = mid;
  }
  const k = (u - pf.cumT[lo]) / (pf.cumT[hi] - pf.cumT[lo] || 1);
  return pf.s0 + pf.dir * ((lo + k) / pf.N) * pf.len;
}

/** Time at which a phase's tip reaches arc length s, or Infinity when it never does. */
function phaseArrival(pf, s) {
  const d = (s - pf.s0) * pf.dir;
  if (d < -1e-6 || d > pf.len + 1e-6) return Infinity;
  const x = clamp(d / pf.len, 0, 1) * pf.N;
  const i = Math.min(pf.N - 1, Math.floor(x));
  const u = lerp(pf.cumT[i], pf.cumT[i + 1], x - i);
  return pf.t0 + u * (pf.t1 - pf.t0);
}

/* ------------------------------------------------------------------ labels: placed once against the finished map */

const LABEL_EM = { 1: 0.62, 2: 0.52, 3: 0.46 };
/** Route and hub names grow up to this factor when the camera pulls out; they are placed at that size. */
export const GROW_MAX = 1.45;
const SIDES = [
  ['e', 1, 0, 0, 0.5, 0], ['w', -1, 0, 1, 0.5, 0.3], ['ne', 0.75, -0.75, 0, 1, 0.6], ['se', 0.75, 0.75, 0, 0, 0.6],
  ['n', 0, -1, 0.5, 1, 0.9], ['s', 0, 1, 0.5, 0, 0.9], ['nw', -0.75, -0.75, 1, 1, 1.2], ['sw', -0.75, 0.75, 1, 0, 1.2],
];

export function inWater(x, y) {
  if (polyDist(x, y, RIVER.pts) < RIVER.w / 2) return true;
  return insidePolygon(x, y, SEA) && !insidePolygon(x, y, ISLE);
}

/** Box of a placed label at a given scale (grows away from its station). */
export function labelBox(lb, scale = 1) {
  const w = lb.w * scale;
  const h = lb.h * scale;
  const x0 = lb.ax - lb.alignX * w;
  const y0 = lb.ay - lb.alignY * h;
  return { x0, y0, x1: x0 + w, y1: y0 + h };
}

function placeLabels(lines, markerR) {
  const samples = [];
  for (const ln of lines) for (let s = 0; s <= ln.m.len; s += 0.07) samples.push(pointAt(ln.m, s));
  const named = Object.entries(STATIONS).filter(([, st]) => st.name).sort((a, b) => a[1].tier - b[1].tier);
  const placed = [];
  const out = {};
  for (const [id, st] of named) {
    const em = LABEL_EM[st.tier];
    const grow = st.tier <= 2 ? GROW_MAX : 1;
    const w = nameWidth(st.name, em);
    const h = em;
    const gap = markerR(id) + 0.2;
    let best = null;
    for (const [side, dx, dy, alignX, alignY, pref] of SIDES) {
      const lb = { ax: st.x + dx * gap, ay: st.y + dy * gap, alignX, alignY, w, h };
      const b = labelBox(lb, grow);
      const pad = 0.1;
      let cost = pref;
      for (const [x, y] of samples) if (x > b.x0 - pad && x < b.x1 + pad && y > b.y0 - pad && y < b.y1 + pad) cost += 1;
      for (const [oid, o] of Object.entries(STATIONS)) {
        if (oid === id) continue;
        if (o.x > b.x0 - 0.3 && o.x < b.x1 + 0.3 && o.y > b.y0 - 0.3 && o.y < b.y1 + 0.3) cost += 6;
      }
      for (let gx = 0; gx <= 4; gx++) for (let gy = 0; gy <= 2; gy++) if (inWater(lerp(b.x0, b.x1, gx / 4), lerp(b.y0, b.y1, gy / 2))) cost += 0.7;
      for (const p of placed) {
        const ox = Math.min(b.x1, p.x1) - Math.max(b.x0, p.x0);
        const oy = Math.min(b.y1, p.y1) - Math.max(b.y0, p.y0);
        if (ox > -0.15 && oy > -0.15) cost += 40;
      }
      if (b.x0 < SHEET.x0 + 0.3 || b.x1 > SHEET.x1 - 0.3 || b.y0 < SHEET.y0 + 0.3 || b.y1 > SHEET.y1 - 0.3) cost += 100;
      const c = CARTOUCHE;
      if (b.x1 > c.x0 - 0.2 && b.x0 < c.x1 + 0.2 && b.y1 > c.y0 - 0.2 && b.y0 < c.y1 + 0.2) cost += 100;
      if (best === null || cost < best.cost) best = { cost, side, lb, b };
    }
    placed.push(best.b);
    out[id] = { id, text: st.name, tier: st.tier, em, side: best.side, ...best.lb };
  }
  return out;
}

/* ------------------------------------------------------------------ layout (built once) */

function markerRadius(stations, id) {
  const st = stations[id];
  if (DROPS[id]) return MARK.hub;
  return st.lines.length > 1 ? MARK.ichg : MARK.stop;
}

function buildLayout(accentHex) {
  const lines = buildLines(accentHex);
  for (const ln of lines) {
    ln.tunnels = tunnelsOf(ln);
    ln.ticks = minorStopsOf(ln);
  }
  const byId = Object.fromEntries(lines.map((l) => [l.id, l]));
  const profiles = PHASES.map((ph) => buildProfile(byId[ph.line], ph));

  const stations = {};
  for (const [id, st] of Object.entries(STATIONS)) {
    const on = [];
    for (const ln of lines) {
      const q = ln.stops.find((x) => x.id === id);
      if (!q) continue;
      let arr = Infinity;
      for (const pf of profiles) if (pf.line === ln.id) arr = Math.min(arr, phaseArrival(pf, q.s));
      on.push({ line: ln.id, s: q.s, arrive: arr });
    }
    const times = on.map((q) => q.arrive).sort((a, b) => a - b);
    stations[id] = { id, ...st, lines: on, lightT: times[0] ?? Infinity, ichgT: times.length > 1 ? times[1] : Infinity, drop: Boolean(DROPS[id]) };
  }
  for (const ln of lines) {
    ln.tickT = ln.ticks.map((s) => {
      let arr = Infinity;
      for (const pf of profiles) if (pf.line === ln.id) arr = Math.min(arr, phaseArrival(pf, s));
      return arr;
    });
    ln.doneT = Math.max(...profiles.filter((pf) => pf.line === ln.id).map((pf) => pf.t1));
  }
  const labels = placeLabels(lines, (id) => markerRadius(stations, id));
  for (const id of Object.keys(stations)) stations[id].r = markerRadius(stations, id);
  return Object.freeze({ lines, byId, profiles, stations, labels });
}

const LAYOUTS = new Map();
/** The layout depends only on the accent colour (line identity), never on time. */
export function layoutFor(accentHex = card.params.accentColor.default) {
  if (!LAYOUTS.has(accentHex)) LAYOUTS.set(accentHex, buildLayout(accentHex));
  return LAYOUTS.get(accentHex);
}
export const LAYOUT = layoutFor();

/** Arc length drawn on a line at time t: phases of one line are contiguous from its start. */
export function drawnLength(layout, lineId, t) {
  let head = 0;
  for (const pf of layout.profiles) if (pf.line === lineId && t >= pf.t0) head = Math.max(head, phaseHead(pf, t));
  return head;
}

/* ------------------------------------------------------------------ the route odometer */

export const COUNTER = Object.freeze([
  { id: 'km', label: '距远洋', unit: 'km', ints: 2, decs: 1, lands: [[0.85, 24.8], [4.75, 12.5], [7.35, 0]] },
  { id: 'min', label: '还有', unit: '分钟', ints: 2, decs: 0, lands: [[0.95, 46], [4.85, 27], [7.45, 0]] },
]);
export const COUNTER_HOLD = 1.8;

export function drumDigits(value, ints, decs) {
  const n = Math.round(value * 10 ** decs);
  const out = [];
  for (let i = ints + decs - 1; i >= 0; i--) out.push(Math.floor(n / 10 ** i) % 10);
  return out;
}

/** Spin windows of one counter row: [startSpin, land, value, previousValue]. */
export function spinWindows(row) {
  const out = [];
  for (let i = 0; i < row.lands.length; i++) {
    const [tl, v] = row.lands[i];
    const prev = i === 0 ? null : row.lands[i - 1];
    const ts = prev ? Math.max(prev[0] + COUNTER_HOLD, tl - 2.2) : 0;
    out.push([ts, tl, v, prev ? prev[1] : 88.8]);
  }
  return out;
}

/** Drum positions (in digit steps) and speeds of one row at time t; drums land only on listed values. */
export function counterRow(row, t) {
  const n = row.ints + row.decs;
  const wins = spinWindows(row);
  let shown = null;
  let spin = null;
  for (const w of wins) {
    if (t < w[0]) break;
    if (t < w[1]) {
      spin = w;
      break;
    }
    shown = w[2];
  }
  if (!spin) {
    const digits = shown === null ? drumDigits(0, row.ints, row.decs) : drumDigits(shown, row.ints, row.decs);
    return { spinning: false, value: shown, pos: digits, speed: new Array(n).fill(0) };
  }
  const [ts, tl, v, pv] = spin;
  const to = drumDigits(v, row.ints, row.decs);
  const from = drumDigits(pv, row.ints, row.decs);
  const u = clamp((t - ts) / (tl - ts), 0, 1);
  const pos = [];
  const speed = [];
  for (let i = 0; i < n; i++) {
    const turns = 1 + i;
    const amount = 10 * turns + ((((from[i] - to[i]) % 10) + 10) % 10);
    const e = easeInOutCubic(u);
    pos.push(to[i] + amount * (1 - e));
    const du = 1e-3;
    const e2 = easeInOutCubic(clamp(u + du, 0, 1));
    speed.push((amount * (e2 - e)) / du / (tl - ts));
  }
  return { spinning: true, value: null, pos, speed };
}

/* ------------------------------------------------------------------ camera: a pinhole over the sheet */

const POSE = {
  open0: { ax: 27.2, ay: 1.2, tilt: 38, head: -10, zoom: 64, ap: 10 },
  open1: { ax: 27.5, ay: 1.9, tilt: 34, head: -7, zoom: 69, ap: 12 },
  hub: { ax: 18.6, ay: 10.3, tilt: 33, head: -5, zoom: 80, ap: 12 },
  wide: { ax: 17.3, ay: 8.6, tilt: 16, head: 0, zoom: 34, ap: 6 },
  rise: { ax: 16.4, ay: 9.6, tilt: 33, head: -5, zoom: 30.5, ap: 12 },
};

function mixPose(a, b, k) {
  return {
    ax: lerp(a.ax, b.ax, k),
    ay: lerp(a.ay, b.ay, k),
    tilt: lerp(a.tilt, b.tilt, k),
    head: lerp(a.head, b.head, k),
    zoom: Math.exp(lerp(Math.log(a.zoom), Math.log(b.zoom), k)),
    ap: lerp(a.ap, b.ap, k),
  };
}

const RIDE_LEAD = 1.7;
function ridePose(t) {
  const L1 = LAYOUT.byId.L1;
  const head = drawnLength(LAYOUT, 'L1', t);
  const [ax, ay] = pointAt(L1.m, head + RIDE_LEAD);
  const riverS = L1.tunnels.length ? (L1.tunnels[0][0] + L1.tunnels[0][1]) / 2 : 0;
  const tr = LAYOUT.profiles.filter((pf) => pf.line === 'L1').reduce((acc, pf) => Math.min(acc, phaseArrival(pf, riverS)), Infinity);
  const dip = Number.isFinite(tr) ? smoothstep(tr - 0.6, tr - 0.1, t) * (1 - smoothstep(tr + 0.15, tr + 0.65, t)) : 0;
  return { ax, ay, tilt: 27 + 27 * dip, head: -4, zoom: 72 + 10 * dip, ap: 14 + 12 * dip };
}

/** Time at which the red tip is under the river (the low drop). */
export function riverCrossingTime() {
  const L1 = LAYOUT.byId.L1;
  const riverS = (L1.tunnels[0][0] + L1.tunnels[0][1]) / 2;
  return LAYOUT.profiles.filter((pf) => pf.line === 'L1').reduce((acc, pf) => Math.min(acc, phaseArrival(pf, riverS)), Infinity);
}

/** Camera pose at time t: aim point on the sheet (G), tilt from straight down, heading, px per G at the aim (720p), aperture (px blur at 1080p). */
export function cameraAt(t, p = {}) {
  let c;
  if (t < 2.75) c = mixPose(POSE.open0, POSE.open1, easeInOutSine(clamp(t / 2.75, 0, 1)));
  else if (t < 3.3) c = mixPose(POSE.open1, ridePose(t), easeInOutCubic((t - 2.75) / 0.55));
  else if (t < 4.35) c = ridePose(t);
  else if (t < 4.9) c = mixPose(ridePose(t), POSE.hub, easeInOutCubic((t - 4.35) / 0.55));
  else if (t < 5.2) c = { ...POSE.hub };
  else if (t < 7.3) c = mixPose(POSE.hub, POSE.wide, easeInOutCubic((t - 5.2) / 2.1));
  else if (t < 8.5) c = mixPose(POSE.wide, POSE.rise, easeInOutCubic((t - 7.3) / 1.2));
  else {
    const k = easeInOutSine(clamp((t - 8.5) / 1.5, 0, 1));
    c = { ...POSE.rise, head: lerp(POSE.rise.head, -2.5, k), zoom: POSE.rise.zoom * (1 + 0.02 * k) };
  }
  const tiltGain = p.tiltGain ?? 1;
  const apGain = p.apertureGain ?? 1;
  return { ...c, tilt: Math.min(MAX_TILT, c.tilt * tiltGain), ap: c.ap * apGain };
}

/** Camera basis for a frame of size W x H: position, right / up / forward vectors and focal length in px. */
export function cameraRig(cam, W = FRAME_W, H = FRAME_H) {
  const th = cam.tilt * DEG;
  const ph = cam.head * DEG;
  const hx = Math.sin(ph);
  const hy = -Math.cos(ph);
  const D = FOCAL_720 / cam.zoom;
  const R = [Math.cos(ph), Math.sin(ph), 0];
  const F = [hx * Math.sin(th), hy * Math.sin(th), -Math.cos(th)];
  const U = [F[1] * R[2] - F[2] * R[1], F[2] * R[0] - F[0] * R[2], F[0] * R[1] - F[1] * R[0]];
  const P = [cam.ax - F[0] * D, cam.ay - F[1] * D, -F[2] * D];
  return { P, R, U, F, D, W, H, f: H / 2 / Math.tan(16 * DEG) };
}

/** Sheet point (z = 0) to screen: [sx, sy, depth], or null behind the lens. */
export function toScreen(rig, x, y) {
  const dx = x - rig.P[0];
  const dy = y - rig.P[1];
  const dz = -rig.P[2];
  const zc = dx * rig.F[0] + dy * rig.F[1] + dz * rig.F[2];
  if (zc <= 1e-6) return null;
  const xc = dx * rig.R[0] + dy * rig.R[1] + dz * rig.R[2];
  const yc = dx * rig.U[0] + dy * rig.U[1] + dz * rig.U[2];
  return [rig.W / 2 + (rig.f * xc) / zc, rig.H / 2 - (rig.f * yc) / zc, zc];
}

/** Screen pixel to the sheet plane: [x, y, depth], or null when the ray misses it. */
export function toSheet(rig, sx, sy) {
  const a = (sx - rig.W / 2) / rig.f;
  const b = (sy - rig.H / 2) / rig.f;
  const d = [rig.F[0] + a * rig.R[0] - b * rig.U[0], rig.F[1] + a * rig.R[1] - b * rig.U[1], rig.F[2] + a * rig.R[2] - b * rig.U[2]];
  if (d[2] >= -1e-6) return null;
  const s = -rig.P[2] / d[2];
  return [rig.P[0] + s * d[0], rig.P[1] + s * d[1], s];
}

/** Screen rectangle of the drum counter (720p units, scaled to H). */
export function counterRect(H = FRAME_H) {
  const k = H / FRAME_H;
  return { x0: 18 * k, y0: 18 * k, x1: 288 * k, y1: 156 * k };
}

/* ------------------------------------------------------------------ evaluate */

function popScale(age) {
  if (age < 0) return 0;
  if (age > 0.28) return 1;
  const u = age / 0.28;
  return 0.6 + 0.4 * u + 0.5 * Math.sin(Math.PI * u) * (1 - u);
}

/** Pure data evaluation of one frame. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, FPS, DURATION);
  const layout = layoutFor(p.accentColor);
  const cam = cameraAt(t, p);

  const drawn = {};
  for (const ln of layout.lines) drawn[ln.id] = drawnLength(layout, ln.id, t);
  const tips = layout.profiles
    .filter((pf) => t >= pf.t0 - 0.12 && t <= pf.t1 + 0.25)
    .map((pf) => ({ line: pf.line, s: phaseHead(pf, t), glow: smoothstep(pf.t0 - 0.12, pf.t0 + 0.05, t) * (1 - smoothstep(pf.t1, pf.t1 + 0.25, t)) }));

  const zoom = cam.zoom;
  const lodNamed = smoothstep(40, 52, zoom);
  const lodRoute = smoothstep(21, 29, zoom);
  const late = smoothstep(7.4, 7.9, t);
  const growth = clamp(Math.pow(70 / zoom, 0.6), 1, GROW_MAX);
  const stations = {};
  const labels = {};
  for (const st of Object.values(layout.stations)) {
    const age = t - st.lightT;
    const ichgAge = t - st.ichgT;
    stations[st.id] = {
      pop: popScale(age),
      ring: age >= 0 && age < 0.6 ? age / 0.6 : 0,
      ichg: ichgAge >= 0 ? 1 : 0,
      ichgAge: ichgAge >= 0 ? ichgAge : -1,
    };
    const lb = layout.labels[st.id];
    if (lb) {
      const printed = smoothstep(st.lightT + 0.05, st.lightT + 0.35, t);
      const route = ROUTE_STATIONS.includes(st.id);
      let lod = st.tier === 1 ? 1 : st.tier === 2 ? lodRoute : lodNamed;
      if (route) lod = Math.max(lod, late);
      labels[st.id] = { alpha: printed * lod, scale: st.tier <= 2 ? growth : 1 };
    }
  }

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/octilinear-route-chart', fps: FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      cam,
      drawn,
      tips,
      stations,
      labels,
      tickAlpha: smoothstep(22, 32, zoom),
      minorAlpha: smoothstep(22, 32, zoom),
      growth,
      startDot: t >= START_DOT.t0 ? smoothstep(START_DOT.t0, START_DOT.t0 + 0.25, t) : 0,
      title: {
        bar: smoothstep(-0.05, 0.25, t),
        name: smoothstep(0, 0.2, t),
        sub: smoothstep(0.05, 0.3, t),
        scale: smoothstep(0.3, 0.6, t),
      },
      counter: COUNTER.map((row) => counterRow(row, t)),
      counterIn: smoothstep(0, 0.35, t),
      trains: smoothstep(7.35, 7.85, t),
      destination: smoothstep(7.3, 7.6, t),
    },
  };
}
