// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 circuit-board 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/circuit-board/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/trace-solder-pcb · data half.
// The board is laid out once in millimetres (y down); evaluate() turns a frame into a plain styleState:
// camera, plotting progress of every silk label, and where the light is on the copper.
// Film: 鲲歌 — a kun sings in the sea, a row of hydrophone pads on the coast hears it, an amplifier
// sends one pulse down 40 km of cable, and the harbour lighthouse lights. Pure isomorphic ES module.
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeInOutSine, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const FPS = 30;
export const DURATION = 10;
export const FRAME_W = 1280;
export const FRAME_H = 720;

/* ------------------------------------------------------------------ polyline toolkit */

/** Cumulative arc length of a polyline [[x, y], ...]. */
export function measure(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  return { pts, cum, len: cum[cum.length - 1] };
}

/** Point and unit direction at arc length s: [x, y, ux, uy]. */
export function pointAt(m, s) {
  const d = clamp(s, 0, m.len);
  let i = 1;
  while (i < m.cum.length - 1 && m.cum[i] < d) i++;
  const a = m.pts[i - 1];
  const b = m.pts[i];
  const seg = m.cum[i] - m.cum[i - 1] || 1;
  const k = (d - m.cum[i - 1]) / seg;
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, (b[0] - a[0]) / seg, (b[1] - a[1]) / seg];
}

/** The piece of a measured polyline between arc lengths s0 and s1. */
export function subPath(m, s0, s1) {
  const a = clamp(Math.min(s0, s1), 0, m.len);
  const b = clamp(Math.max(s0, s1), 0, m.len);
  const out = [pointAt(m, a).slice(0, 2)];
  for (let i = 1; i < m.pts.length - 1; i++) {
    if (m.cum[i] > a && m.cum[i] < b) out.push(m.pts[i]);
  }
  out.push(pointAt(m, b).slice(0, 2));
  return out;
}

function dropRepeats(pts) {
  return pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 1e-9);
}

function segDist(px, py, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy || 1;
  const k = clamp(((px - a[0]) * dx + (py - a[1]) * dy) / l2, 0, 1);
  return Math.hypot(px - (a[0] + dx * k), py - (a[1] + dy * k));
}

function polyDist(px, py, pts) {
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

/* ------------------------------------------------------------------ silk text metrics */

export function isHanzi(ch) {
  const c = ch.codePointAt(0);
  return c >= 0x3400 && c <= 0x9fff;
}

/** Advance of one glyph at cap height `cap` (Latin cell 6×10 + gap 2.4; hanzi box 12×12 + gap 1.2). */
export function glyphAdvance(ch, cap) {
  if (ch === ' ') return cap * 0.6;
  return isHanzi(ch) ? cap * 1.1 : cap * 0.84;
}

export function textWidth(text, cap) {
  let w = 0;
  let lastGap = 0;
  for (const ch of text) {
    w += glyphAdvance(ch, cap);
    lastGap = ch === ' ' ? 0 : isHanzi(ch) ? cap * 0.1 : cap * 0.24;
  }
  return Math.max(0, w - lastGap);
}

export function labelBox(label) {
  const w = textWidth(label.text, label.cap);
  const x0 = label.align === 'center' ? label.x - w / 2 : label.align === 'right' ? label.x - w : label.x;
  return { x0, y0: label.y, x1: x0 + w, y1: label.y + label.cap };
}

/* ------------------------------------------------------------------ the board (mm) */

const BOARD = Object.freeze({ x0: 0, y0: 0, x1: 360, y1: 200, r: 5, inset: 1.4 });
const SEA = [[-6, -6], [96, -6], [96, 40], [120, 64], [120, 150], [100, 170], [100, 206], [-6, 206]];
const BAY = [[318, 206], [318, 182], [334, 166], [366, 166], [366, 206]];
const KUN_AT = [30, 109];
const LAMP = Object.freeze({ x: 304, y: 142, r: 6 });

// Octilinear kun outline (local mm, nose to the right), eye, mouth, flipper, throat groove.
const KUN_LOCAL = [
  [[0, -7], [5, -2], [10, -2], [16, -8], [44, -8], [50, -2], [50, 2], [46, 6], [20, 6], [16, 2], [5, 2], [0, 7], [0, 2], [2, 0], [0, -2], [0, -7]],
  [[43, -4], [44, -5], [45, -4], [44, -3], [43, -4]],
  [[50, 1], [41, 1], [39, 3]],
  [[30, 6], [26, 10], [22, 10], [24, 8]],
  [[24, 3.5], [40, 3.5]],
];

/** Split a polyline into the pieces that lie outside the horizontal band y0..y1. */
function outsideBand(pts, y0, y1) {
  const pieces = [];
  let cur = [];
  const out = (y) => y <= y0 || y >= y1;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (i > 0) {
      const a = pts[i - 1];
      for (const yc of [y0, y1]) {
        if ((a[1] - yc) * (p[1] - yc) < 0) {
          const k = (yc - a[1]) / (p[1] - a[1]);
          const q = [a[0] + (p[0] - a[0]) * k, yc];
          if (cur.length) {
            cur.push(q);
            pieces.push(cur);
            cur = [];
          } else cur = [q];
        }
      }
    }
    if (out(p[1])) cur.push(p);
  }
  if (cur.length > 1) pieces.push(cur);
  return pieces.filter((c) => c.length > 1);
}

/** Sea-floor depth contour d mm off the coast (the coast offset toward open water, kept octilinear). */
function depthContour(d) {
  const e = d * (Math.SQRT2 - 1);
  return [[96 - d, -6], [96 - d, 40 + e], [120 - d, 64 + e], [120 - d, 150 - e], [100 - d, 170 - e], [100 - d, 206]];
}

function placeStrokes(strokes, [ox, oy], k = 1) {
  return strokes.map((s) => s.map(([x, y]) => [ox + x * k, oy + y * k]));
}

const PAD_ROW_X = 121.5;
const padRowY = (i) => 110 + (i - 3) * 4.6;
const pinY = (i) => 110 + (i - 3) * 3.0;
const laneStartY = (i) => 110 + (i - 3) * 0.9;

function buildLayout() {
  const pads = [];
  const traces = [];
  const lanes = [];

  // H1: seven sensing pads standing on the coastline.
  for (let i = 0; i < 7; i++) pads.push({ id: `H1.${i}`, x: PAD_ROW_X, y: padRowY(i), shape: 'rect', w: 3.4, h: 2.8 });
  // U1: seven inputs on the left, VCC / OUT / GND on the right.
  for (let i = 0; i < 7; i++) pads.push({ id: `U1.in${i}`, x: 151, y: pinY(i), shape: 'rect', w: 2.6, h: 1.3 });
  pads.push({ id: 'U1.vcc', x: 173, y: 101, shape: 'rect', w: 2.6, h: 1.3 });
  pads.push({ id: 'U1.out', x: 173, y: 110, shape: 'rect', w: 2.6, h: 1.3 });
  pads.push({ id: 'U1.gnd', x: 173, y: 119, shape: 'rect', w: 2.6, h: 1.3 });
  // J1 supply header (square pin 1).
  pads.push({ id: 'J1.1', x: 182, y: 24, shape: 'square', w: 2.4, h: 2.4, hole: 0.55 });
  pads.push({ id: 'J1.2', x: 190, y: 24, shape: 'round', r: 1.25, hole: 0.55 });
  // D1 lighthouse lamp: one lens pad and a ring of eight emitter pads (none on the incoming route).
  pads.push({ id: 'D1.lens', x: LAMP.x, y: LAMP.y, shape: 'round', r: LAMP.r });
  for (let k = 0; k < 8; k++) {
    const a = ((22.5 + k * 45) * Math.PI) / 180;
    pads.push({ id: `D1.e${k}`, x: LAMP.x + Math.cos(a) * 9.6, y: LAMP.y + Math.sin(a) * 9.6, shape: 'round', r: 1.2 });
  }

  for (let i = 0; i < 7; i++) {
    const d = pinY(i) - padRowY(i);
    traces.push({
      id: `bus${i}`, kind: 'bus', w: 1.1, clr: 1.0,
      pts: dropRepeats([[PAD_ROW_X, padRowY(i)], [134, padRowY(i)], [134 + Math.abs(d), pinY(i)], [151, pinY(i)]]),
    });
    const span = padRowY(i) - laneStartY(i);
    lanes.push(dropRepeats([[83, laneStartY(i)], [83 + Math.abs(span), padRowY(i)], [120.5, padRowY(i)]]));
  }
  traces.push({ id: 'main', kind: 'main', w: 3.0, clr: 1.5,
    pts: [[173, 110], [204, 110], [228, 86], [264, 86], [290, 112], [290, 128], [301, 139]] });
  traces.push({ id: 'vcc', kind: 'supply', w: 1.0, clr: 0.8, pts: [[173, 101], [178, 101], [182, 97], [182, 24]] });
  traces.push({ id: 'gnd-u1', kind: 'supply', w: 1.0, clr: 0.8, pts: [[173, 119], [180, 119], [186, 125], [186, 160]] });
  traces.push({ id: 'gnd-j1', kind: 'supply', w: 1.0, clr: 0.8, pts: [[190, 24], [190, 34]] });
  traces.push({ id: 'gnd-d1', kind: 'supply', w: 1.0, clr: 0.8, pts: [[307.5, 145.5], [316, 154]] });
  for (const tr of traces) tr.m = measure(tr.pts);

  const labels = [
    { id: 'kun', text: 'KUN', x: 55, y: 91.5, cap: 6, align: 'center', win: [0.7, 1.0] },
    { id: 'h1', text: 'H1', x: PAD_ROW_X, y: 87.5, cap: 4, align: 'center', win: [0.9, 1.1] },
    { id: 'sonar', text: 'SONAR', x: PAD_ROW_X, y: 128.5, cap: 3.6, align: 'center', win: [1.0, 1.3] },
    { id: 'u1', text: 'U1', x: 153, y: 91.5, cap: 4, align: 'left', win: [1.75, 2.0] },
    { id: 'amp', text: 'AMP', x: 162, y: 126, cap: 3.8, align: 'center', win: [1.95, 2.35] },
    { id: 'km', text: '40 KM', x: 244, y: 92, cap: 4, align: 'center', win: [4.35, 4.75] },
    { id: 'd1', text: 'D1', x: 320, y: 130, cap: 4.4, align: 'left', win: [6.25, 6.45] },
    { id: 'lighthouse', text: 'LIGHTHOUSE', x: 320, y: 137.5, cap: 3.8, align: 'left', win: [6.35, 6.8] },
    { id: 'j1', text: 'J1', x: 186, y: 14.8, cap: 3.8, align: 'center', win: [7.0, 7.3] },
    { id: 'v33', text: '3V3', x: 195, y: 22.2, cap: 3.2, align: 'left', win: [7.1, 7.4] },
    { id: 'title', text: '北冥', x: 268, y: 18, cap: 22, align: 'left', win: [7.0, 7.6] },
    { id: 'subtitle', text: 'SEABED LINK', x: 269, y: 44, cap: 4, align: 'left', win: [7.25, 7.7] },
    { id: 'rev', text: 'REV A', x: 268, y: 56.5, cap: 2.6, align: 'left', win: [7.6, 7.85] },
    { id: 'sheet', text: 'SHEET 1 OF 1', x: 348, y: 56.5, cap: 2.6, align: 'right', win: [7.7, 8.0] },
    { id: 'depth20', text: '20 M', x: 78.6, y: 14, cap: 2.2, align: 'right', win: [7.4, 7.7] },
    { id: 'depth50', text: '50 M', x: 54.6, y: 14, cap: 2.2, align: 'right', win: [7.5, 7.8] },
  ];
  for (const l of labels) l.box = labelBox(l);

  const kun = placeStrokes(KUN_LOCAL, KUN_AT);
  // Silk that is on the board from the first frame (component outlines, symbols, title block frame).
  const silk = [
    { id: 'u1-body', strokes: [[[153, 97], [171, 97], [171, 123], [153, 123], [153, 97]]] },
    { id: 'u1-sym', strokes: [
      [[157, 103], [157, 117], [164, 110], [157, 103]],
      [[154.6, 110], [157, 110]], [[164, 110], [169.4, 110]],
      [[158.4, 106], [159.6, 106]], [[159, 105.4], [159, 106.6]], [[158.4, 114], [159.6, 114]],
    ] },
    { id: 'u1-pin1', dots: [[155, 99.2, 0.45]] },
    { id: 'j1-body', strokes: [[[178.6, 20.6], [193.4, 20.6], [193.4, 27.4], [178.6, 27.4], [178.6, 20.6]]] },
    { id: 'gnd', strokes: [[[182, 160], [190, 160]], [[183.5, 162], [188.5, 162]], [[185, 164], [187, 164]]] },
    { id: 'd1-ring', circles: [[LAMP.x, LAMP.y, 13]] },
    { id: 'd1-rays', strokes: [
      [[294, 152], [290, 156]], [[290, 156], [290, 154]], [[290, 156], [292, 156]],
      [[298, 154], [294, 158]], [[294, 158], [294, 156]], [[294, 158], [296, 158]],
    ] },
    { id: 'km-frame', strokes: [[[235.4, 90.4], [252.6, 90.4], [252.6, 97.2], [235.4, 97.2], [235.4, 90.4]], [[244, 90.4], [244, 88.9]]] },
    { id: 'depth', dash: [2.4, 1.8], alpha: 0.5, strokes: [16, 40].flatMap((d) => outsideBand(depthContour(d), 84, 136)) },
    { id: 'title-frame', strokes: [
      [[264, 14], [352, 14], [352, 66], [264, 66], [264, 14]],
      [[264, 52], [352, 52]], [[300, 52], [300, 66]],
    ] },
  ];
  // The kun again as the title-block mark, plotted with the title.
  const mark = placeStrokes(KUN_LOCAL, [322, 33], 0.52);

  const holes = [[8, 8, 3.2], [352, 8, 3.2], [8, 192, 3.2], [352, 192, 3.2]];
  const fids = [[140, 10], [246, 190]];

  /* keep-outs for stitching vias and fences */
  const rects = [
    [148, 93, 177, 127], [261, 11, 355, 69], [176, 18, 197, 30], [230, 88, 255, 99], [180, 157, 192, 167],
    ...labels.map((l) => [l.box.x0 - 1.6, l.box.y0 - 1.6, l.box.x1 + 1.6, l.box.y1 + 1.6]),
  ];
  const blocked = (x, y, margin) => {
    if (x < BOARD.x0 + 5 || y < BOARD.y0 + 5 || x > BOARD.x1 - 5 || y > BOARD.y1 - 5) return true;
    for (const tr of traces) if (polyDist(x, y, tr.pts) < tr.w / 2 + tr.clr + margin) return true;
    for (const p of pads) {
      const rad = p.shape === 'round' ? p.r : Math.hypot(p.w, p.h) / 2;
      if (Math.hypot(x - p.x, y - p.y) < rad + 1.2 + margin) return true;
    }
    for (const [hx, hy, hr] of holes) if (Math.hypot(x - hx, y - hy) < hr + 3 + margin) return true;
    for (const [fx, fy] of fids) if (Math.hypot(x - fx, y - fy) < 4 + margin) return true;
    if (Math.hypot(x - LAMP.x, y - LAMP.y) < 14 + margin) return true;
    for (const [a, b, c, d] of rects) if (x > a - margin && x < c + margin && y > b - margin && y < d + margin) return true;
    return false;
  };
  const inWater = (x, y, margin) => insidePolygon(x, y, SEA) || insidePolygon(x, y, BAY)
    || polyDist(x, y, [...SEA, SEA[0]]) < margin || polyDist(x, y, [...BAY, BAY[0]]) < margin;

  const vias = [];
  // Fence: one row of vias walking every coastline 3.2 mm inside the copper.
  const coasts = [SEA.slice(1, 7), BAY.slice(0, 4)];
  for (const coast of coasts) {
    const cm = measure(coast);
    for (let s = 1.8; s < cm.len; s += 3.6) {
      const [x, y, ux, uy] = pointAt(cm, s);
      for (const sgn of [1, -1]) {
        const vx = x - uy * 3.2 * sgn;
        const vy = y + ux * 3.2 * sgn;
        if (!inWater(vx, vy, 2.4) && !blocked(vx, vy, 0.4)) vias.push([vx, vy, 0.55, 0.26, 1]);
      }
    }
  }
  // Stitching: a regular grid across the pour.
  for (let gy = 6; gy < BOARD.y1; gy += 9) {
    for (let gx = 6; gx < BOARD.x1; gx += 9) {
      if (inWater(gx, gy, 4.5) || blocked(gx, gy, 1.6)) continue;
      if (vias.some((v) => Math.hypot(v[0] - gx, v[1] - gy) < 3.2)) continue;
      vias.push([gx, gy, 0.62, 0.3, 0]);
    }
  }
  vias.push([190, 34, 0.9, 0.42, 2], [316, 154, 0.9, 0.42, 2]);

  return Object.freeze({
    board: BOARD, sea: SEA, bay: BAY, pads, traces, lanes: lanes.map(measure), labels, kun, mark, silk,
    holes, fids, vias, lamp: LAMP,
    main: traces.find((tr) => tr.id === 'main'),
  });
}

export const LAYOUT = buildLayout();

/* ------------------------------------------------------------------ timeline */

const LANE_BASE_SPEED = 44;
const SONG_START = 0.45;
const HEAD_T0 = 3.5;
const HEAD_T1 = 6.2;

/** Speed of the sound lane i (mm/s): the middle of the stream runs fastest. */
export function laneSpeed(i) {
  return LANE_BASE_SPEED * (1 - 0.2 * Math.abs(i - 3) / 3);
}

/** Time the song's front reaches H1 pad i. */
export function padArrival(i) {
  return SONG_START + LAYOUT.lanes[i].len / laneSpeed(i);
}

/** Arc length of the current's head along the main route. */
export function headAt(t) {
  return LAYOUT.main.m.len * easeInOutCubic(clamp((t - HEAD_T0) / (HEAD_T1 - HEAD_T0), 0, 1));
}

function clampView(c) {
  const hw = FRAME_W / 2 / c.z + 4;
  const hh = FRAME_H / 2 / c.z + 4;
  const { x0, y0, x1, y1 } = LAYOUT.board;
  return {
    x: hw * 2 >= x1 - x0 ? (x0 + x1) / 2 : clamp(c.x, x0 + hw, x1 - hw),
    y: hh * 2 >= y1 - y0 ? (y0 + y1) / 2 : clamp(c.y, y0 + hh, y1 - hh),
    z: c.z,
    rot: c.rot ?? 0,
  };
}

function mixCam(a, b, k) {
  return {
    x: lerp(a.x, b.x, k),
    y: lerp(a.y, b.y, k),
    z: Math.exp(lerp(Math.log(a.z), Math.log(b.z), k)),
    rot: lerp(a.rot ?? 0, b.rot ?? 0, k),
  };
}

/** Zoom between two cameras about their common fixed point, so the view only grows or shrinks. */
function zoomAbout(a, b, k) {
  const z = Math.exp(lerp(Math.log(a.z), Math.log(b.z), k));
  if (Math.abs(a.z - b.z) < 1e-6) return mixCam(a, b, k);
  const ax = (a.x * a.z - b.x * b.z) / (a.z - b.z);
  const ay = (a.y * a.z - b.y * b.z) / (a.z - b.z);
  return { x: ax - ((ax - a.x) * a.z) / z, y: ay - ((ay - a.y) * a.z) / z, z, rot: lerp(a.rot ?? 0, b.rot ?? 0, k) };
}

const OPEN_A = { x: 104, y: 108, z: 7.2, rot: 0 };
const OPEN_B = { x: 112, y: 109, z: 8.0, rot: 0 };
const HOLD_D1 = clampView({ x: 283, y: 126, z: 8.8, rot: 0 });
const WHOLE = { x: 180, y: 100, z: 3.3, rot: 0 };

/** Camera locked to the current's head: head on the left third, rising while it travels. */
function rideCam(t) {
  const u = clamp((t - HEAD_T0) / (HEAD_T1 - HEAD_T0), 0, 1);
  const [hx, hy] = pointAt(LAYOUT.main.m, headAt(t));
  const z = lerp(8.0, 6.4, smoothstep(0, 0.7, u));
  const lead = (FRAME_W / 6 / z) * (1 - 1.2 * smoothstep(0.55, 1, u));
  return clampView({ x: hx + lead, y: hy + 4, z, rot: 0 });
}

/** Camera in base-frame units (pixels per mm at 1280 px width). */
export function cameraAt(t) {
  if (t < 2.8) return clampView(mixCam(OPEN_A, OPEN_B, easeInOutSine(clamp(t / 2.8, 0, 1))));
  if (t < HEAD_T0) return mixCam(clampView(OPEN_B), rideCam(HEAD_T0), easeInOutCubic((t - 2.8) / (HEAD_T0 - 2.8)));
  if (t < HEAD_T1) return rideCam(t);
  if (t < 6.9) return mixCam(rideCam(HEAD_T1), HOLD_D1, easeOutCubic(clamp((t - HEAD_T1) / 0.35, 0, 1)));
  if (t < 7.9) return zoomAbout(HOLD_D1, WHOLE, easeInOutCubic((t - 6.9) / 1.0));
  const k = easeInOutSine(clamp((t - 7.9) / 2.1, 0, 1));
  return { x: WHOLE.x, y: WHOLE.y, z: WHOLE.z * (1 + 0.018 * k), rot: 0.011 * k };
}

/** Depth-of-field strength by shot: strong in the opening macro, off for the reading shots. */
function dofAt(t) {
  if (t < 3.2) return 1;
  if (t < HEAD_T1) return lerp(1, 0.55, smoothstep(3.2, 3.9, t));
  if (t < 6.9) return lerp(0.55, 0.3, smoothstep(HEAD_T1, HEAD_T1 + 0.3, t));
  return lerp(0.3, 0, smoothstep(6.9, 7.4, t));
}

function flashEnvelope(age, len) {
  if (age < 0 || age > len) return 0;
  const k = age / len;
  return Math.min(1, k * 8) * Math.exp(-k * 4);
}

/** Pure data evaluation of one frame. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, FPS, DURATION);

  const labels = {};
  for (const l of LAYOUT.labels) labels[l.id] = clamp((t - l.win[0]) / (l.win[1] - l.win[0]), 0, 1);

  const padT = LAYOUT.lanes.map((_, i) => padArrival(i));
  const head = headAt(t);
  const arrived = t >= HEAD_T1;

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/trace-solder-pcb', fps: FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      glowGain: p.glowGain,
      traceScale: p.traceScale,
      currentColor: p.currentColor,
      cam: cameraAt(t),
      dof: dofAt(t) * p.depthOfField,
      kunPlot: clamp((t - 0.05) / 0.9, 0, 1),
      markPlot: clamp((t - 7.3) / 0.5, 0, 1),
      labels,
      songOn: smoothstep(SONG_START - 0.1, SONG_START + 0.2, t),
      laneFront: LAYOUT.lanes.map((m, i) => clamp((t - SONG_START) * laneSpeed(i), 0, m.len)),
      laneSpeed: LAYOUT.lanes.map((_, i) => laneSpeed(i)),
      padArrival: padT,
      padLit: padT.map((ta) => smoothstep(ta, ta + 0.12, t)),
      padFlash: padT.map((ta) => flashEnvelope(t - ta, 0.5)),
      busAmp: padT.map((ta) => smoothstep(ta + 0.05, ta + 0.45, t)),
      ampGlow: smoothstep(2.9, 3.4, t),
      head,
      headLen: LAYOUT.main.m.len,
      headActive: t >= HEAD_T0 && !arrived ? 1 : 0,
      streamOn: smoothstep(HEAD_T0 - 0.05, HEAD_T0 + 0.1, t),
      arrived: arrived ? 1 : 0,
      lampFlash: flashEnvelope(t - HEAD_T1, 0.7),
      lampGlow: smoothstep(HEAD_T1, HEAD_T1 + 0.35, t),
    },
  };
}
