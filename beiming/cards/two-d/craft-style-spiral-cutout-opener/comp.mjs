// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 spy-titles 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/spy-titles/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/spiral-cutout-opener comp: four flat inks on paper, scissor-cut pieces (edge cut once in the piece's own
// space and cached, so a moving cutout keeps its edge), cut gaps in the ground ink, small paper shadows,
// merged silhouette puppets with joint slits, code-cut letters and title strokes, rotating spirals,
// strip splits along one 30° diagonal, and a paper/grain finish. process() pushes any frame onto the same paper.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d, hashString } from '../../_style-lib/prng.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import {
  CARD_ID, CREDIT, CREDIT_GLYPHS, SCREEN_TEXT, DIAGONAL_RAD, evaluate, FISH_SLOT, PARAMS_SPEC, REF_H, REF_W,
  skeleton, poseValues, TITLE_BOX, titleGlyphToScreen,
} from './evaluate.mjs';

const DIAG = [Math.cos(DIAGONAL_RAD), -Math.sin(DIAGONAL_RAD)];
const DIAG_N = [Math.sin(DIAGONAL_RAD), Math.cos(DIAGONAL_RAD)];
const SHADOW_INK = 'rgba(16, 10, 6, 0.3)';

// ---------------------------------------------------------------- colour ----------
const css = (c) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
const scaleRgb = (c, k) => c.map((v) => clamp(Math.round(v * k), 0, 255));
const blendRgb = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

/** Four inks plus their darker "shadow paper" variants (depth only, never a fifth hue). */
export function inkSet(params) {
  const ink = parseHexColor(params.inkColor);
  const paper = parseHexColor(params.paperColor);
  const hot = parseHexColor(params.hotColor);
  const gold = parseHexColor(params.goldColor);
  const rgb = {
    ink, paper, hot, gold,
    hotDeep: scaleRgb(hot, 0.76),
    paperDeep: scaleRgb(paper, 0.88),
    goldDeep: scaleRgb(gold, 0.8),
  };
  return { rgb, css: Object.fromEntries(Object.entries(rgb).map(([k, v]) => [k, css(v)])) };
}

// ---------------------------------------------------------------- scissor edge ----------
function ridge(x, seed) {
  const i = Math.floor(x);
  const f = x - i;
  const w = f * f * (3 - 2 * f);
  return lerp(hash1d(i, seed), hash1d(i + 1, seed), w) * 2 - 1;
}

/**
 * Re-cut a contour as if by scissors: walk it, drop a vertex every `step` px and push it along the
 * edge normal by slow 1D noise plus an occasional small nick. Corners keep most of their position.
 */
export function scissorEdge(points, { seed = 1, amp = 1.5, step = 9, closed = true } = {}) {
  const n = points.length;
  if (n < 2 || amp <= 0) return points.map((p) => [p[0], p[1]]);
  const out = [];
  let walked = 0;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[(i + 1) % n];
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 1e-6) continue;
    const nx = (by - ay) / len;
    const ny = -(bx - ax) / len;
    const slices = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k < slices; k++) {
      const u = k / slices;
      const s = walked + u * len;
      const keep = k === 0 ? 0.2 : 1;
      let off = (ridge(s / (step * 2.6), seed) * 0.72 + ridge(s / (step * 0.62), seed + 37) * 0.28) * amp * keep;
      if (k > 0 && hash1d(Math.floor(s / (step * 3.4)), seed + 101) > 0.968) off -= amp * 1.5;
      out.push([ax + (bx - ax) * u + nx * off, ay + (by - ay) * u + ny * off]);
    }
    walked += len;
  }
  if (!closed) out.push([points[n - 1][0], points[n - 1][1]]);
  return out;
}

// ---------------------------------------------------------------- outlines ----------
const rectPts = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
function arcPts(cx, cy, r, a0, a1, count) {
  const pts = [];
  for (let i = 0; i <= count; i++) {
    const a = a0 + ((a1 - a0) * i) / count;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return pts;
}
const discPts = (cx, cy, r) => arcPts(cx, cy, r, 0, TAU, Math.max(20, Math.round(r * 0.5))).slice(0, -1);

/** Tapered limb from its joint (origin) down +y, rounded at both ends. */
function limbPts(len, w0, w1) {
  const a = w0 / 2;
  const b = w1 / 2;
  const pts = [];
  for (let i = 0; i <= 6; i++) { const q = (Math.PI * i) / 6; pts.push([a * Math.cos(q), -a * Math.sin(q) * 0.8]); }
  for (let i = 0; i <= 6; i++) { const q = Math.PI + (Math.PI * i) / 6; pts.push([b * Math.cos(q), len - b * Math.sin(q) * 0.9]); }
  return pts;
}

/** One arm of an Archimedean spiral band, tapering to a point at the eye. */
function spiralArmPts(R, arms, armIndex, turns, fill) {
  const total = turns * TAU;
  const r0 = R * 0.05;
  const pitch = (R * 0.93 - r0) / total;
  const half = (pitch * TAU / arms) * fill * 0.5;
  const off = (armIndex * TAU) / arms;
  const outer = [];
  const inner = [];
  const steps = Math.ceil(total / 0.05);
  for (let i = 0; i <= steps; i++) {
    const th = (total * i) / steps;
    const r = r0 + pitch * th;
    const w = half * smoothstep(0, 2.4, th);
    const c = Math.cos(th + off);
    const s = Math.sin(th + off);
    outer.push([c * (r + w), s * (r + w)]);
    inner.push([c * (r - w), s * (r - w)]);
  }
  return outer.concat(inner.reverse());
}

// Code-cut credit letters, 100 units tall, y down. One outline plus optional counters per letter.
function letterOutlines(ch) {
  switch (ch) {
    case 'T': return [[[0, 0], [60, 0], [60, 17], [41, 17], [41, 100], [19, 100], [19, 17], [0, 17]]];
    case 'H': return [[[0, 0], [22, 0], [22, 42], [38, 42], [38, 0], [60, 0], [60, 100], [38, 100], [38, 58], [22, 58], [22, 100], [0, 100]]];
    case 'E': return [[[0, 0], [56, 0], [56, 17], [22, 17], [22, 41], [50, 41], [50, 57], [22, 57], [22, 83], [56, 83], [56, 100], [0, 100]]];
    case 'P': return [
      [[0, 0], [32, 0], ...arcPts(32, 29, 29, -Math.PI / 2, Math.PI / 2, 12).slice(1), [22, 58], [22, 100], [0, 100]],
      [[22, 16], [31, 16], ...arcPts(31, 29, 13, -Math.PI / 2, Math.PI / 2, 8).slice(1), [22, 42]],
    ];
    case 'I': return [rectPts(0, 0, 22, 100)];
    case 'L': return [[[0, 0], [22, 0], [22, 83], [50, 83], [50, 100], [0, 100]]];
    case 'O': return [discPts(50, 50, 50), discPts(50, 50, 28)];
    default: throw new RangeError(`${CARD_ID}: no cut letter for ${ch}`);
  }
}

// 北冥 as geometric cut strokes in a 100-unit box (uneven weights, straight cuts).
const TITLE_STROKES = Object.freeze({
  'bei-stem-l': [[[30, 6], [43, 4], [43, 96], [30, 96]]],
  'bei-bar-l': [[[8, 38], [30, 38], [30, 48], [10, 49]]],
  'bei-rise-l': [[[6, 80], [30, 66], [30, 78], [9, 90]]],
  'bei-hook-r': [[[58, 6], [71, 6], [71, 84], [86, 84], [87, 72], [96, 66], [96, 96], [58, 96]]],
  'bei-tick-r': [[[71, 45], [92, 31], [96, 39], [71, 56]]],
  'ming-roof': [[[8, 6], [92, 6], [92, 24], [83, 24], [83, 15], [17, 15], [17, 24], [8, 24]]],
  'ming-sun': [rectPts(30, 25, 40, 31), rectPts(38, 32, 24, 6), rectPts(38, 44, 24, 6)],
  'ming-dot': [[[45, 58.5], [55, 60.5], [53, 65.5], [44, 64]]],
  'ming-beam': [[[6, 67.5], [94, 66.5], [94, 74.5], [6, 75.5]]],
  'ming-leg-l': [[[36, 77], [47, 77], [21, 98], [8, 98]]],
});

/** The little golden Kun, 40 units nose to tail, facing +x; the tail swings about its root. */
function fishOutline(tail) {
  const c = Math.cos(tail);
  const s = Math.sin(tail);
  const swing = ([x, y]) => [-15 + (x + 15) * c - y * s, (x + 15) * s + y * c];
  return [
    [20, 0], [17, -3.5], [11, -6.8], [6, -7.6], [3, -13], [-2, -7.6], [-9, -5.6], [-15, -2.4],
    swing([-24, -9.5]), swing([-20.5, 0]), swing([-24, 9.5]),
    [-15, 2.4], [-9, 5.4], [-1, 7], [8, 6.8], [15, 4], [18.5, 1.6],
  ];
}

// ---------------------------------------------------------------- figure pieces (rig units) ----------
const CAPE = Object.freeze((() => {
  const pts = [[-9, -48], [-2, -51.5], [7, -48.5], [12, -40], [15, -24], [19, -6], [23, 9]];
  const teeth = 10;
  for (let i = 1; i < teeth; i++) {
    const x = 23 - (47 * i) / teeth;
    pts.push([x, i % 2 ? 16 : 8.5]);
  }
  pts.push([-24, 9], [-19, -8], [-14, -30], [-12, -42]);
  return pts;
})());
const HEAD = Object.freeze([[-9, -2], [-10, -9], [-6, -14], [1, -15], [7, -12], [9, -6], [13.5, -3], [10, -0.5], [9.5, 3.5], [6, 8], [0, 9.5], [-6, 7]]);
const HAT = Object.freeze([[-31, -3], [-1, -23], [31, -3], [27, -1.6], [0, -4.5], [-27, -1.6]]);
const HAND = Object.freeze([[-2.6, -1], [2.6, -1], [2.2, 7], [0.4, 11], [-1.6, 6]]);
const FOOT = Object.freeze([[-3, -3.5], [3, -4], [14, -1.2], [15.5, 1], [-3, 2]]);

// ---------------------------------------------------------------- the card ----------
function makeSurface(w, h) {
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  throw new Error(`${CARD_ID}: renderCanvas needs OffscreenCanvas for the silhouette layer`);
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const palette = inkSet(params);
  const C = palette.css;
  const edgeCache = new Map();
  let lastState = null;
  let applied = false;
  let sheets = null;
  let layers = null;
  let mottleField = null;
  let look = { ground: C.ink };

  // A shape is cut once in its own space and cached; afterwards it is only moved, turned and scaled.
  const cutOnce = (key, build, amp = params.scissorPx, step = 9, seedKey = key) => {
    const k = `${key}|${amp}|${step}`;
    let v = edgeCache.get(k);
    if (!v) {
      const seed = hashString(seedKey) % 100000;
      v = build().map((contour, i) => scissorEdge(contour, { seed: seed + i * 17, amp, step }));
      edgeCache.set(k, v);
    }
    return v;
  };

  const unitScale = (g) => {
    const m = g.getTransform();
    return Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) || 1;
  };

  function trace(g, contours) {
    g.beginPath();
    for (const c of contours) {
      g.moveTo(c[0][0], c[0][1]);
      for (let i = 1; i < c.length; i++) g.lineTo(c[i][0], c[i][1]);
      g.closePath();
    }
  }

  /** Paste one paper piece: a cut gap in the ground ink around it, then the piece with a small paper shadow. */
  function paste(g, contours, fill, { gap = params.cutGapPx, shadow = true, keyline = 0, keylineCol = C.ink } = {}) {
    const sc = unitScale(g);
    trace(g, contours);
    g.lineJoin = 'round';
    if (gap > 0) {
      g.lineWidth = (2 * (gap + keyline)) / sc;
      g.strokeStyle = look.ground;
      g.stroke();
    }
    if (keyline > 0) {
      g.save();
      if (shadow) Object.assign(g, { shadowColor: SHADOW_INK, shadowBlur: 4, shadowOffsetX: 2, shadowOffsetY: 3 });
      g.lineWidth = (2 * keyline) / sc;
      g.strokeStyle = keylineCol;
      g.stroke();
      g.restore();
      g.fillStyle = fill;
      g.fill('evenodd');
      return;
    }
    if (shadow) {
      g.save();
      Object.assign(g, { shadowColor: SHADOW_INK, shadowBlur: 4.5, shadowOffsetX: 2.2, shadowOffsetY: 3 });
      g.fillStyle = fill;
      g.fill('evenodd');
      g.restore();
    } else {
      g.fillStyle = fill;
      g.fill('evenodd');
    }
  }

  function groundFill(g, colour) {
    look = { ground: colour };
    g.fillStyle = colour;
    g.fillRect(-3000, -3000, 7280, 6720);
  }

  // ---------- silhouette layer: limbs merge into one outline, only joint slits stay, then one outline + one shadow ----------
  function ensureLayers(w, h) {
    if (!layers || layers.w !== w || layers.h !== h) {
      const a = makeSurface(w, h);
      const b = makeSurface(w, h);
      layers = { w, h, a, b, ga: a.getContext('2d', { willReadFrequently: true }), gb: b.getContext('2d', { willReadFrequently: true }) };
    }
    return layers;
  }

  function silhouette(main, anchor, radius, draw) {
    const W = main.canvas.width;
    const H = main.canvas.height;
    const { a, b, ga, gb } = ensureLayers(W, H);
    const m = main.getTransform();
    const px = m.a * anchor[0] + m.c * anchor[1] + m.e;
    const py = m.b * anchor[0] + m.d * anchor[1] + m.f;
    const rr = radius * unitScale(main);
    const x0 = clamp(Math.floor(px - rr - 8), 0, W);
    const y0 = clamp(Math.floor(py - rr - 8), 0, H);
    const x1 = clamp(Math.ceil(px + rr + 8), 0, W);
    const y1 = clamp(Math.ceil(py + rr + 8), 0, H);
    const bw = x1 - x0;
    const bh = y1 - y0;
    if (bw <= 0 || bh <= 0) return;
    ga.setTransform(1, 0, 0, 1, 0, 0);
    ga.globalCompositeOperation = 'source-over';
    ga.clearRect(x0, y0, bw, bh);
    ga.setTransform(m);
    draw(ga);
    ga.setTransform(1, 0, 0, 1, 0, 0);
    ga.globalCompositeOperation = 'source-over';
    gb.setTransform(1, 0, 0, 1, 0, 0);
    gb.globalCompositeOperation = 'source-over';
    gb.clearRect(x0, y0, bw, bh);
    gb.drawImage(a, x0, y0, bw, bh, x0, y0, bw, bh);
    gb.globalCompositeOperation = 'source-in';
    gb.fillStyle = look.ground;
    gb.fillRect(x0, y0, bw, bh);
    gb.globalCompositeOperation = 'source-over';
    main.save();
    main.setTransform(1, 0, 0, 1, 0, 0);
    const gap = params.cutGapPx;
    if (gap > 0) {
      for (let i = 0; i < 10; i++) {
        const q = (i / 10) * TAU;
        main.drawImage(b, x0, y0, bw, bh, x0 + Math.cos(q) * gap, y0 + Math.sin(q) * gap, bw, bh);
      }
    }
    Object.assign(main, { shadowColor: 'rgba(16, 10, 6, 0.32)', shadowBlur: 5, shadowOffsetX: 2.6, shadowOffsetY: 3.4 });
    main.drawImage(a, x0, y0, bw, bh, x0, y0, bw, bh);
    main.restore();
  }

  function slit(g, at, along, len, widthPx = 1.5) {
    const sc = unitScale(g);
    g.save();
    g.translate(at[0], at[1]);
    g.rotate(along);
    g.globalCompositeOperation = 'destination-out';
    g.fillStyle = '#000';
    g.fillRect(-len / 2, -widthPx / 2 / sc, len, widthPx / sc);
    g.restore();
  }

  function bone(g, from, to, key, w0, w1, fill) {
    const len = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const ang = Math.atan2(to[1] - from[1], to[0] - from[0]) - Math.PI / 2;
    g.save();
    g.translate(from[0], from[1]);
    g.rotate(ang);
    trace(g, cutOnce(`${key}-${len.toFixed(1)}`, () => [limbPts(len, w0, w1)], params.scissorPx * 0.55, 6));
    g.fillStyle = fill;
    g.fill();
    g.restore();
  }

  function tipAt(g, at, ang, pts, key, fill) {
    g.save();
    g.translate(at[0], at[1]);
    g.rotate(ang);
    trace(g, cutOnce(key, () => [pts], params.scissorPx * 0.4, 5));
    g.fillStyle = fill;
    g.fill();
    g.restore();
  }

  function scarf(g, pose, neck) {
    const fly = clamp(pose.scarf, -1, 1.2);
    const n = 9;
    const len = 30 + Math.abs(fly) * 14;
    let x = neck[0] + 4;
    let y = neck[1] + 3;
    const left = [];
    const right = [];
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const base = lerp(0.1, 1.38, clamp(fly, 0, 1.2)) * (fly < 0 ? -1 : 1) + (fly < 0 ? 0.2 : 0);
      const a = base + Math.sin(pose.scarfPhase + u * 5.2) * (0.12 + Math.abs(fly) * 0.42) * u;
      const dx = -Math.sin(a);
      const dy = Math.cos(a);
      if (i > 0) { x += (dx * len) / n; y += (dy * len) / n; }
      const w = (4.2 - 2.4 * u) * (1 + 0.14 * Math.sin(pose.scarfPhase * 1.4 + u * 6));
      left.push([x + dy * w, y - dx * w]);
      right.push([x - dy * w, y + dx * w]);
    }
    trace(g, [left.concat(right.reverse())]);
    g.fillStyle = C.hot;
    g.fill();
    trace(g, [[[neck[0] + 1, neck[1] - 1], [neck[0] + 8, neck[1] - 2], [neck[0] + 7, neck[1] + 6], [neck[0] + 1, neck[1] + 5]]]);
    g.fill();
  }

  /** The harbour pilot in profile: conical straw hat, straw cape with a fringed hem, one red scarf. */
  function pilot(main, fig) {
    if (!fig) return;
    const pose = poseValues(fig.pose, fig.phase);
    const sk = skeleton(pose);
    const anchor = [fig.x, fig.y - 72 * fig.s];
    silhouette(main, anchor, 125 * fig.s, (g) => {
      g.translate(fig.x, fig.y);
      g.scale(fig.s * fig.facing, fig.s);
      const ink = C.ink;
      const foreAng = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.PI / 2;
      // far limbs
      bone(g, sk.shoulder, sk.elbowB, 'arm-u', 7, 5.6, ink);
      bone(g, sk.elbowB, sk.wristB, 'arm-f', 5.6, 4.2, ink);
      tipAt(g, sk.wristB, foreAng(sk.elbowB, sk.wristB), HAND, 'hand', ink);
      bone(g, sk.hip, sk.kneeB, 'leg-u', 9.5, 7, ink);
      bone(g, sk.kneeB, sk.ankleB, 'leg-l', 7, 5, ink);
      tipAt(g, sk.ankleB, pose.footB, FOOT, 'foot', ink);
      // cape over the torso, leaning with it
      g.save();
      g.translate(sk.hip[0], sk.hip[1]);
      g.rotate(pose.lean);
      trace(g, cutOnce('cape', () => [CAPE], params.scissorPx * 0.6, 6));
      g.fillStyle = ink;
      g.fill();
      g.restore();
      // head + hat
      g.save();
      g.translate(sk.head[0], sk.head[1]);
      g.rotate(pose.lean * 0.45);
      trace(g, cutOnce('head', () => [HEAD], params.scissorPx * 0.35, 5));
      g.fillStyle = ink; // the layer keeps the scarf's red from the previous frame otherwise
      g.fill();
      trace(g, cutOnce('hat', () => [HAT], params.scissorPx * 0.55, 6));
      g.fill();
      g.restore();
      // near limbs
      bone(g, sk.hip, sk.kneeF, 'leg-u', 9.5, 7, ink);
      bone(g, sk.kneeF, sk.ankleF, 'leg-l', 7, 5, ink);
      tipAt(g, sk.ankleF, pose.footF, FOOT, 'foot', ink);
      bone(g, sk.shoulder, sk.elbowF, 'arm-u', 7, 5.6, ink);
      bone(g, sk.elbowF, sk.wristF, 'arm-f', 5.6, 4.2, ink);
      tipAt(g, sk.wristF, foreAng(sk.elbowF, sk.wristF), HAND, 'hand', ink);
      // joint slits (the only cuts inside the outline) + one straw row across the cape + hat band
      const across = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2;
      slit(g, sk.shoulder, across(sk.shoulder, sk.elbowF), 9);
      slit(g, sk.elbowF, across(sk.elbowF, sk.wristF), 7);
      slit(g, sk.kneeF, across(sk.kneeF, sk.ankleF), 9);
      slit(g, sk.kneeB, across(sk.kneeB, sk.ankleB), 8);
      g.save();
      g.translate(sk.hip[0], sk.hip[1]);
      g.rotate(pose.lean);
      slit(g, [0, 8], 0.18, 22);
      for (let i = 0; i < 5; i++) slit(g, [-14 + i * 6.5, -20 + (i % 2) * 2.5], (i % 2 ? -0.5 : 0.5), 7.5, 1.2);
      g.restore();
      g.save();
      g.translate(sk.head[0], sk.head[1]);
      g.rotate(pose.lean * 0.45);
      slit(g, [0, -5.5], 0, 26, 1.3);
      g.restore();
      // the one colour accent, streaming back when he runs
      scarf(g, pose, sk.neck);
    });
  }

  function fish(g, f, held) {
    if (!f?.visible) return;
    const tail = Math.round(Math.sin(held * 0.9) * 35) / 100;
    g.save();
    g.translate(f.x, f.y);
    g.rotate(f.angle);
    if (Math.cos(f.angle) < 0) g.scale(1, -1); // keep the dorsal fin up whichever way it swims
    g.scale(f.s, f.s);
    const body = cutOnce(`fish-${f.landed ? 'still' : tail}`, () => [fishOutline(f.landed ? 0.08 : tail)], params.scissorPx * 0.45, 4, 'fish');
    paste(g, body, C.gold, { keyline: 1.8 }); // ink backing so the prize reads on any ground
    g.fillStyle = C.ink;
    g.beginPath();
    g.arc(12, -2, 1.7, 0, TAU);
    g.fill();
    g.lineWidth = 1.1;
    g.strokeStyle = C.ink;
    g.beginPath();
    g.arc(4, 0, 5.2, -0.9, 0.9);
    g.stroke();
    g.restore();
  }

  function spiral(g, sp, fill, key, { turns = 2.3, coverage = 0.56, shadow = true, refR = sp.r } = {}) {
    g.save();
    g.translate(sp.cx, sp.cy);
    g.rotate(sp.angle);
    g.scale(sp.r / refR, sp.r / refR);
    for (let k = 0; k < sp.arms; k++) {
      const arm = cutOnce(`${key}-${k}`, () => [spiralArmPts(refR, sp.arms, k, turns, coverage)], params.scissorPx * 1.1, 9);
      paste(g, arm, fill, { shadow });
    }
    g.restore();
  }

  /** A disc cut once at its nominal radius r0, then only moved and scaled to r. */
  function pasteDisc(g, key, cx, cy, r, r0, fill, opts = {}, ampK = 1.2, step = 9) {
    g.save();
    g.translate(cx, cy);
    g.scale(r / r0, r / r0);
    paste(g, cutOnce(key, () => [discPts(0, 0, r0)], params.scissorPx * ampK, step), fill, opts);
    g.restore();
  }

  function withCamera(g, cam, draw, depth = 1) {
    const z = 1 + (cam.zoom - 1) * depth;
    const cx = REF_W / 2 + (cam.cx - REF_W / 2) * depth;
    const cy = REF_H / 2 + (cam.cy - REF_H / 2) * depth;
    g.save();
    g.translate(REF_W / 2, REF_H / 2);
    g.scale(z, z);
    g.translate(-cx, -cy);
    draw();
    g.restore();
  }

  // ---------------------------------------------------------------- scenes ----------
  function drawWhirlOpen(g, st) {
    groundFill(g, C.ink);
    spiral(g, st.spiral, C.paper, 'open-spiral', { turns: 2.4, coverage: 0.5 });
    paste(g, cutOnce('open-eye', () => [discPts(st.spiral.cx, st.spiral.cy, 15)]), C.hot);
    fish(g, st.fish, st.heldFrame);
    // opening credit on a cut paper strip, slid in and stopped dead on the beat
    if (st.creditSlide > 0) {
      g.save();
      g.translate(lerp(-330, 92, st.creditSlide), 606);
      g.rotate(-0.026);
      paste(g, cutOnce('credit-strip', () => [[[0, 4], [214, 0], [207, 25], [215, 50], [3, 48], [-5, 24]]], params.scissorPx, 7), C.paper);
      g.fillStyle = C.ink;
      g.beginPath();
      g.arc(26, 25, 8, 0, TAU);
      g.fill();
      g.fillStyle = C.paper;
      g.beginPath();
      g.arc(26, 25, 3.2, 0, TAU);
      g.fill();
      g.font = '500 30px "NotoSansSC"';
      g.textBaseline = 'middle';
      g.fillStyle = C.ink;
      g.fillText(SCREEN_TEXT.badge, 46, 26);
      g.restore();
    }
    if (st.cutLine > 0) {
      const c = [REF_W / 2, REF_H / 2];
      const p0 = [c[0] - DIAG[0] * 820, c[1] - DIAG[1] * 820];
      const L = 1640 * st.cutLine;
      const p1 = [p0[0] + DIAG[0] * L, p0[1] + DIAG[1] * L];
      const h = 3.2;
      paste(g, [[[p0[0] + DIAG_N[0] * h, p0[1] + DIAG_N[1] * h], [p1[0] + DIAG_N[0] * h, p1[1] + DIAG_N[1] * h], [p1[0] - DIAG_N[0] * h, p1[1] - DIAG_N[1] * h], [p0[0] - DIAG_N[0] * h, p0[1] - DIAG_N[1] * h]]], C.hot, { gap: 0 });
    }
  }

  function crane(g, x, base, h, boomLeft) {
    const pieces = [
      rectPts(x - 26, base - h, 8, h),
      rectPts(x + 18, base - h, 8, h),
      rectPts(x - 30, base - h - 10, 60, 12),
      [[x - 22, base - h * 0.55], [x + 22, base - h * 0.85], [x + 22, base - h * 0.78], [x - 22, base - h * 0.48]],
      boomLeft ? rectPts(x - 170, base - h - 2, 200, 9) : rectPts(x - 30, base - h - 2, 200, 9),
      rectPts(boomLeft ? x - 140 : x + 140, base - h + 7, 2.5, h * 0.35),
    ];
    pieces.forEach((p, i) => paste(g, cutOnce(`crane-${x}-${i}`, () => [p], params.scissorPx * 0.8), C.hotDeep, { shadow: false, gap: params.cutGapPx * 0.7 }));
  }

  function drawHarbour(g, st) {
    groundFill(g, C.hot);
    const cam = st.camera;
    withCamera(g, cam, () => {
      crane(g, 180, 470, 300, false);
      crane(g, 640, 470, 250, true);
      crane(g, 1150, 470, 330, true);
      paste(g, cutOnce('lighthouse', () => [[[860, 470], [880, 236], [906, 236], [926, 470]]]), C.hotDeep, { shadow: false });
      paste(g, cutOnce('lamp', () => [rectPts(874, 214, 38, 24)]), C.hotDeep, { shadow: false });
    }, 0.45);
    withCamera(g, cam, () => {
      CREDIT_GLYPHS.forEach((gl) => {
        const contours = cutOnce(`credit-${gl.index}`, () => {
          const u = CREDIT.unitPx;
          const tilt = (hash1d(gl.index, 61) - 0.5) * 0.028;
          const drop = (hash1d(gl.index, 67) - 0.5) * 3;
          const cx = (gl.x0 + gl.x1) / 2;
          const cy = CREDIT.capTop + 50 * u;
          return letterOutlines(gl.ch).map((c) => c.map(([x, y]) => {
            const lx = gl.x0 + x * u - cx;
            const ly = CREDIT.capTop + y * u - cy;
            return [cx + lx * Math.cos(tilt) - ly * Math.sin(tilt), cy + drop + lx * Math.sin(tilt) + ly * Math.cos(tilt)];
          }));
        }, params.scissorPx * 1.3, 9);
        paste(g, contours, C.ink);
      });
      fish(g, st.fish, st.heldFrame);
      pilot(g, st.fisher);
      paste(g, cutOnce('sea', () => [[[-600, CREDIT.seaTop], [2600, CREDIT.seaTop + 4], [2600, 1500], [-600, 1500]]]), C.ink);
      const period = 36;
      const scroll = st.waveScroll % period;
      g.save();
      g.translate(-scroll, 0);
      const crest = cutOnce('crest', () => {
        const top = [];
        for (let x = -640; x <= 2640; x += period) {
          top.push([x, CREDIT.seaTop + 12]);
          top.push(...arcPts(x + period / 2, CREDIT.seaTop + 12, period / 2, Math.PI, TAU, 6).slice(1));
        }
        return [top.concat([[2640, CREDIT.seaTop + 20], [-640, CREDIT.seaTop + 20]])];
      }, params.scissorPx * 0.6, 7);
      paste(g, crest, C.paper, { shadow: false });
      g.restore();
      g.save();
      g.translate(scroll * 0.6 - 18, 0);
      for (let i = 0; i < 26; i++) {
        const x = -600 + i * 130 + (i % 3) * 22;
        paste(g, cutOnce(`dash-${i}`, () => [rectPts(x, CREDIT.seaTop + 52 + (i % 2) * 34, 64 - (i % 3) * 12, 5)], params.scissorPx * 0.5, 6), C.paper, { shadow: false });
      }
      g.restore();
    });
  }

  function drawWhirlpool(g, st) {
    groundFill(g, C.paper);
    const c = st.circle;
    pasteDisc(g, 'pool-disc', c.cx, c.cy, c.r, 230, C.ink);
    spiral(g, { ...st.spiral, r: c.r * 0.97 }, C.paper, 'pool-spiral', { turns: 1.6, coverage: 0.42, shadow: false, refR: 223 });
    fish(g, st.fish, st.heldFrame);
  }

  function drawKunEye(g, st) {
    groundFill(g, C.gold);
    const c = st.circle;
    paste(g, cutOnce('kun-head', () => [[
      [1500, -80], [700, -60], [430, -20], [255, 55], [128, 185], [64, 330], [74, 440], [136, 570], [262, 694], [430, 790], [1500, 820],
    ]], params.scissorPx * 1.6, 11), C.ink);
    g.save();
    g.lineCap = 'round';
    g.strokeStyle = C.gold;
    g.lineWidth = 6;
    g.beginPath();
    g.moveTo(80, 462);
    g.quadraticCurveTo(200, 520, 330, 508);
    g.stroke();
    for (let i = 0; i < 3; i++) {
      g.lineWidth = 7 - i;
      g.beginPath();
      g.arc(760 + i * 70, 380, 420 - i * 30, -0.62, 0.62);
      g.stroke();
    }
    g.restore();
    pasteDisc(g, 'eye', c.cx, c.cy, c.r, 250, C.paper);
    const pr = st.pupil.r * c.r;
    const px = c.cx + st.pupil.dx * c.r;
    pasteDisc(g, 'pupil', px, c.cy, pr, 100, C.ink, { shadow: false }, 1);
    pasteDisc(g, 'glint', px - pr * 0.42, c.cy - pr * 0.45, Math.max(6, pr * 0.2), 20, C.paper, { shadow: false }, 0.6);
    fish(g, st.fish, st.heldFrame);
  }

  function drawMoon(g, st) {
    groundFill(g, C.ink);
    const c = st.circle;
    pasteDisc(g, 'moon', c.cx, c.cy, c.r, 262, C.paper, {}, 1.4, 10);
    [[-0.42, -0.3, 0.16], [0.35, 0.28, 0.12], [0.2, -0.52, 0.07]].forEach(([dx, dy, rr], i) => {
      pasteDisc(g, `crater-${i}`, c.cx + dx * c.r, c.cy + dy * c.r, rr * c.r, rr * 262, C.paperDeep, { shadow: false, gap: 0 }, 1);
    });
    if (st.fish?.held) {
      pilot(g, st.fisher);
      fish(g, st.fish, st.heldFrame);
    } else {
      fish(g, st.fish, st.heldFrame);
      pilot(g, st.fisher);
    }
  }

  function titlePiece(g, piece) {
    const contours = cutOnce(`title-${piece.id}`, () => TITLE_STROKES[piece.id].map((c) => c.map((p) => titleGlyphToScreen(piece.glyph, p))), params.scissorPx * 1.2, 8);
    const pts = contours[0];
    let mx = 0;
    let my = 0;
    for (const p of pts) { mx += p[0]; my += p[1]; }
    mx /= pts.length;
    my /= pts.length;
    g.save();
    g.translate(piece.offset[0] + mx, piece.offset[1] + my);
    g.scale(piece.slap, piece.slap);
    g.translate(-mx, -my);
    paste(g, contours, C.ink);
    g.restore();
  }

  function drawTitle(g, st) {
    groundFill(g, C.paper);
    withCamera(g, st.camera, () => {
      spiral(g, st.spiral, C.paperDeep, 'title-spiral', { turns: 2.1, coverage: 0.38, shadow: false });
      if (st.seam > 0) {
        const c = [REF_W / 2, 372];
        const p0 = [c[0] - DIAG[0] * 900, c[1] - DIAG[1] * 900];
        const L = 1800 * st.seam;
        const p1 = [p0[0] + DIAG[0] * L, p0[1] + DIAG[1] * L];
        const h = 27;
        paste(g, [[[p0[0] + DIAG_N[0] * h, p0[1] + DIAG_N[1] * h], [p1[0] + DIAG_N[0] * h, p1[1] + DIAG_N[1] * h], [p1[0] - DIAG_N[0] * h, p1[1] - DIAG_N[1] * h], [p0[0] - DIAG_N[0] * h, p0[1] - DIAG_N[1] * h]]], C.hot, { shadow: false });
      }
      for (const piece of st.pieces) if (piece.visible) titlePiece(g, piece);
      pilot(g, st.fisher);
      if (st.fish?.visible) {
        const f = st.fish.landed ? { ...st.fish, s: st.fish.s * st.fishSlap } : st.fish;
        fish(g, f, st.heldFrame);
      }
    });
  }

  const SCENES = { 'whirl-open': drawWhirlOpen, harbour: drawHarbour, whirlpool: drawWhirlpool, 'kun-eye': drawKunEye, 'moon-catch': drawMoon, title: drawTitle };

  function drawScene(g, st) {
    SCENES[st.shot](g, st);
  }

  /** The outgoing picture leaves in strips parallel to the diagonal, alternately up-right and down-left. */
  function drawStrips(g, tr) {
    const c = [REF_W / 2, REF_H / 2];
    const step = 1280 / tr.strips;
    const HALF = 760; // just covers the frame along the diagonal, so a strip starts uncovering at once
    for (let i = 0; i < tr.strips; i++) {
      const qa = -640 + i * step;
      const qb = qa + step;
      const sign = i % 2 === 0 ? -1 : 1;
      const travel = tr.travel * (1 + i * 0.1) * sign;
      const band = [
        [c[0] + DIAG_N[0] * qa - DIAG[0] * HALF, c[1] + DIAG_N[1] * qa - DIAG[1] * HALF],
        [c[0] + DIAG_N[0] * qa + DIAG[0] * HALF, c[1] + DIAG_N[1] * qa + DIAG[1] * HALF],
        [c[0] + DIAG_N[0] * qb + DIAG[0] * HALF, c[1] + DIAG_N[1] * qb + DIAG[1] * HALF],
        [c[0] + DIAG_N[0] * qb - DIAG[0] * HALF, c[1] + DIAG_N[1] * qb - DIAG[1] * HALF],
      ];
      g.save();
      g.translate(DIAG[0] * travel, DIAG[1] * travel);
      g.save();
      g.translate(2.5, 3.5);
      trace(g, [band]);
      g.fillStyle = SHADOW_INK;
      g.fill();
      g.restore();
      trace(g, [band]);
      g.clip();
      drawScene(g, tr.from);
      g.restore();
    }
  }

  // ---------------------------------------------------------------- paper finish ----------
  function buildSheets(W, H) {
    const tex = makeSurface(W, H);
    const tg = tex.getContext('2d', { willReadFrequently: true });
    const img = tg.createImageData(W, H);
    const d = img.data;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const m = valueNoise2d(x / 9, y / 9, 811) * 0.62 + valueNoise2d(x / 41, y / 41, 812) * 0.38;
        const v = 255 - (m * 15 + hash2d(x, y, 813) * 8);
        const i = (y * W + x) * 4;
        d[i] = v; d[i + 1] = v - 1.5; d[i + 2] = v - 5; d[i + 3] = 255;
      }
    }
    tg.putImageData(img, 0, 0);
    tg.strokeStyle = 'rgba(94, 76, 50, 0.055)';
    tg.lineWidth = 1;
    for (let i = 0; i < 2000; i++) {
      const x = hash1d(i, 821) * W;
      const y = hash1d(i, 822) * H;
      const a = hash1d(i, 823) * TAU;
      const l = 5 + hash1d(i, 824) * 18;
      tg.beginPath();
      tg.moveTo(x, y);
      tg.quadraticCurveTo(x + Math.cos(a + 0.7) * l * 0.5, y + Math.sin(a + 0.7) * l * 0.5, x + Math.cos(a) * l, y + Math.sin(a) * l);
      tg.stroke();
    }
    const speck = makeSurface(W, H);
    const sg = speck.getContext('2d', { willReadFrequently: true });
    sg.fillStyle = '#000';
    sg.fillRect(0, 0, W, H);
    for (let i = 0; i < 6000; i++) {
      const r = hash1d(i, 831) < 0.9 ? 0.5 + hash1d(i, 832) * 0.8 : 1.3 + hash1d(i, 833) * 1.3;
      sg.fillStyle = `rgba(126, 114, 94, ${0.25 + hash1d(i, 834) * 0.5})`;
      sg.beginPath();
      sg.arc(hash1d(i, 835) * W, hash1d(i, 836) * H, r, 0, TAU);
      sg.fill();
    }
    for (let y = 0; y < H; y += 3) {
      sg.fillStyle = `rgba(88, 78, 62, ${ridge(y / 41, 837) * 0.025 + 0.025})`;
      sg.fillRect(0, y, W, 3);
    }
    const grains = [0, 1, 2].map((k) => {
      const c = makeSurface(W, H);
      const cg = c.getContext('2d', { willReadFrequently: true });
      const gi = cg.createImageData(W, H);
      const gd = gi.data;
      for (let i = 0, p = 0; p < W * H; p++, i += 4) {
        const v = 128 + (hash2d(p % W, Math.floor(p / W), 840 + k) - 0.5) * 46;
        gd[i] = v; gd[i + 1] = v; gd[i + 2] = v; gd[i + 3] = 255;
      }
      cg.putImageData(gi, 0, 0);
      return c;
    });
    return { W, H, tex, speck, grains };
  }

  function paperFinish(g, st) {
    const W = g.canvas.width;
    const H = g.canvas.height;
    if (!sheets || sheets.W !== W || sheets.H !== H) sheets = buildSheets(W, H);
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'multiply';
    g.drawImage(sheets.tex, 0, 0);
    g.globalCompositeOperation = 'screen';
    g.globalAlpha = 0.5;
    g.drawImage(sheets.speck, 0, 0);
    g.globalCompositeOperation = 'overlay';
    g.globalAlpha = 0.32;
    g.drawImage(sheets.grains[st.cadenceStep % 3], 0, 0);
    g.restore();
  }

  // ---------------------------------------------------------------- host API ----------
  function renderCanvas(ctx2d, size, state) {
    const st = state?.cardId === CARD_ID ? state : lastState;
    if (!st) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before renderCanvas()`);
    const [W, H] = size;
    const k = Math.min(W / REF_W, H / REF_H);
    ctx2d.save();
    ctx2d.fillStyle = C.ink;
    ctx2d.fillRect(0, 0, W, H);
    ctx2d.translate((W - REF_W * k) / 2, (H - REF_H * k) / 2);
    ctx2d.scale(k, k);
    ctx2d.beginPath();
    ctx2d.rect(0, 0, REF_W, REF_H);
    ctx2d.clip();
    drawScene(ctx2d, st);
    if (st.transition) drawStrips(ctx2d, st.transition);
    ctx2d.restore();
    paperFinish(ctx2d, st);
  }

  /** Push any frame onto the same four inks + paper: nearest-ink quantise, paper mottling, ink voids, grain on twos. */
  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const R = palette.rgb;
    const inks = [R.ink, R.paper, R.hot, R.gold, R.hotDeep, R.paperDeep];
    if (!mottleField || mottleField.w !== w || mottleField.h !== h) {
      const f = new Float32Array(w * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          f[y * w + x] = valueNoise2d(x / 9, y / 9, 811) * 0.62 + valueNoise2d(x / 41, y / 41, 812) * 0.38;
        }
      }
      mottleField = { w, h, f };
    }
    const grainSeed = 900 + st.cadenceStep; // a fresh grain per held drawing
    const out = new Uint8ClampedArray(rgba.length);
    for (let y = 0, p = 0; y < h; y++) {
      for (let x = 0; x < w; x++, p++) {
        const i = p * 4;
        const r = rgba[i];
        const g = rgba[i + 1];
        const b = rgba[i + 2];
        let best = inks[0];
        let bestD = Infinity;
        for (const c of inks) {
          const dr = r - c[0];
          const dg = g - c[1];
          const db = b - c[2];
          const dd = 0.3 * dr * dr + 0.59 * dg * dg + 0.11 * db * db;
          if (dd < bestD) { bestD = dd; best = c; }
        }
        const paperMul = 1 - (mottleField.f[p] * 0.06 + hash2d(x, y, 813) * 0.03);
        let c = best.map((v) => v * paperMul);
        if (rgbLuma(best[0], best[1], best[2]) < 0.3 && hash2d(x, y, 830) > 0.993) c = blendRgb(c, R.paper, 0.4);
        const grain = (hash2d(x, y, grainSeed) - 0.5) * 12;
        out[i] = c[0] + grain;
        out[i + 1] = c[1] + grain;
        out[i + 2] = c[2] + grain;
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
    dispose() {
      edgeCache.clear();
      sheets = null;
      layers = null;
      mottleField = null;
    },
  };
}

export { FISH_SLOT, TITLE_BOX, TITLE_STROKES, letterOutlines, fishOutline };
