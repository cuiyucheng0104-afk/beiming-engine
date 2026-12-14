// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 hologram-hud 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/hologram-hud/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/cyan-projection-readout comp: a translucent cyan projection over a harbour projector table.
// Layers, back to front: tinted stage + fading dot grid -> (light layer: table rings, beam, Fresnel faces with a
// scrolling interlace, depth-faded wire lines, scan disc) -> two low-resolution bloom passes -> the sharp light
// layer -> HUD (corner brackets, rulers, status, lock boxes, leaders, read-out plates, dock rail, title) ->
// vignette -> at most one 3-frame glitch. process(rgba) turns any frame into the same projected-light look.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { TAU, clamp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  CARD_ID, LAYOUT, PARAMS_SPEC, cameraAt, evaluate, fogOf, partScreenBox, posePiece, vessel, viewOf,
} from './evaluate.mjs';

// ---------------------------------------------------------------------------------------------------------------
// Faces. Glyphs set with fillText must exist in the repo subsets (selftest checks); everything else on screen
// (status, telemetry, tags, codes) is drawn with the stroke face below, so no glyph can fall back to a system font.

export const FACES = Object.freeze({
  label: Object.freeze({ family: 'NotoSansSC', weight: 500 }),
  value: Object.freeze({ family: 'Barlow', weight: 300 }),
  unit: Object.freeze({ family: 'Barlow', weight: 400 }),
  title: Object.freeze({ family: 'MaShanZheng', weight: 400 }),
});

/** The only place that sets subset-font text. `cell` > 0 centres every glyph in a fixed cell (rolls never jitter). */
function letter(g, face, px, text, x, y, { track = 0, cell = 0 } = {}) {
  const fc = FACES[face];
  g.font = `${fc.weight} ${px}px ${fc.family}`;
  let cx = x;
  for (const ch of text) {
    const w = g.measureText(ch).width;
    g.fillText(ch, cell ? cx + (cell - w) / 2 : cx, y);
    cx += (cell || w) + track;
  }
  return cx - x - (text.length ? track : 0);
}

function letterWidth(g, face, px, text, track = 0) {
  const fc = FACES[face];
  g.font = `${fc.weight} ${px}px ${fc.family}`;
  let w = 0;
  for (const ch of text) w += g.measureText(ch).width + track;
  return w - (text.length ? track : 0);
}

// Stroke face: 4x6 grid, polylines separated by '|'. Monospaced; the decimal point is a small square.
const STROKE_SRC = {
  A: '0 6 0 2 2 0 4 2 4 6|0 4 4 4', B: '0 0 0 6 3 6 4 5 4 4 3 3 0 3|0 0 3 0 4 1 4 2 3 3', C: '4 0 1 0 0 1 0 5 1 6 4 6',
  D: '0 0 0 6 3 6 4 5 4 1 3 0 0 0', E: '4 0 0 0 0 6 4 6|0 3 3 3', F: '4 0 0 0 0 6|0 3 3 3',
  G: '4 1 3 0 1 0 0 1 0 5 1 6 4 6 4 3 2 3', H: '0 0 0 6|4 0 4 6|0 3 4 3', I: '1 0 3 0|2 0 2 6|1 6 3 6',
  J: '4 0 4 5 3 6 1 6 0 5', K: '0 0 0 6|4 0 0 4|1 3 4 6', L: '0 0 0 6 4 6', M: '0 6 0 0 2 3 4 0 4 6',
  N: '0 6 0 0 4 6 4 0', O: '1 0 3 0 4 1 4 5 3 6 1 6 0 5 0 1 1 0', P: '0 6 0 0 3 0 4 1 4 2 3 3 0 3',
  Q: '1 0 3 0 4 1 4 5 3 6 1 6 0 5 0 1 1 0|2 4 4 6', R: '0 6 0 0 3 0 4 1 4 2 3 3 0 3|2 3 4 6',
  S: '4 1 3 0 1 0 0 1 0 2 1 3 3 3 4 4 4 5 3 6 1 6 0 5', T: '0 0 4 0|2 0 2 6', U: '0 0 0 5 1 6 3 6 4 5 4 0',
  V: '0 0 2 6 4 0', W: '0 0 1 6 2 3 3 6 4 0', X: '0 0 4 6|4 0 0 6', Y: '0 0 2 3 4 0|2 3 2 6', Z: '0 0 4 0 0 6 4 6',
  0: '1 0 3 0 4 1 4 5 3 6 1 6 0 5 0 1 1 0|4 1 0 5', 1: '1 1 2 0 2 6|1 6 3 6', 2: '0 1 1 0 3 0 4 1 4 2 0 6 4 6',
  3: '0 0 4 0 2 2 3 2 4 3 4 5 3 6 1 6 0 5', 4: '3 6 3 0 0 4 4 4', 5: '4 0 0 0 0 3 3 3 4 4 4 5 3 6 0 6',
  6: '3 0 1 0 0 1 0 5 1 6 3 6 4 5 4 4 3 3 0 3', 7: '0 0 4 0 1 6',
  8: '1 0 3 0 4 1 4 2 3 3 1 3 0 4 0 5 1 6 3 6 4 5 4 4 3 3|1 3 0 2 0 1 1 0', 9: '4 3 1 3 0 2 0 1 1 0 3 0 4 1 4 5 3 6 1 6',
  '.': '1.6 5.3 2.4 5.3 2.4 6 1.6 6 1.6 5.3', '·': '1.6 2.6 2.4 2.6 2.4 3.4 1.6 3.4 1.6 2.6',
  ':': '1.6 1.2 2.4 1.2 2.4 2 1.6 2 1.6 1.2|1.6 4.2 2.4 4.2 2.4 5 1.6 5 1.6 4.2',
  '/': '3.5 0 0.5 6', '-': '1 3 3 3', '%': '0 6 4 0|0 0 1 0 1 1 0 1 0 0|3 5 4 5 4 6 3 6 3 5', ' ': '',
};
export const STROKE = new Map(Object.entries(STROKE_SRC).map(([ch, src]) => [
  ch,
  Object.freeze(src ? src.split('|').map((poly) => Object.freeze(poly.trim().split(/\s+/).map(Number))) : []),
]));
const STROKE_ADV = 6;

function strokeWidth(text, cap, track = 0) {
  const n = [...text].length;
  return n ? n * (STROKE_ADV * cap) / 6 + (n - 1) * track - (2 * cap) / 6 : 0;
}

/** Stroke-face text with baseline at y. Returns drawn width. */
function strokeText(g, text, x, y, cap, { track = 0, align = 'left' } = {}) {
  const u = cap / 6;
  const w = strokeWidth(text, cap, track);
  let cx = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
  g.beginPath();
  for (const ch of text) {
    for (const poly of STROKE.get(ch) ?? []) {
      g.moveTo(cx + poly[0] * u, y - cap + poly[1] * u);
      for (let i = 2; i < poly.length; i += 2) g.lineTo(cx + poly[i] * u, y - cap + poly[i + 1] * u);
    }
    cx += STROKE_ADV * u + track;
  }
  g.stroke();
  return w;
}

// ---------------------------------------------------------------------------------------------------------------
// Colour: one cold hue carries every line, fill and HUD element in alpha levels; near-white of the hue is heat;
// the lock colour is reserved for values at the frame they become true.

export function paletteOf(params) {
  const h = parseHexColor(params.holoColor);
  const lock = parseHexColor(params.lockColor);
  const mix = (c, k, base = 255) => c.map((v) => Math.round(v + (base - v) * k));
  return {
    h,
    lock,
    hot: mix(h, 0.82),
    stage: h.map((v) => Math.round(1 + v * 0.026)),
    lift: h.map((v) => Math.round(v * 0.1)),
    plate: h.map((v) => Math.round(1 + v * 0.018)),
  };
}
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${clamp(a, 0, 1).toFixed(4)})`;

// ---------------------------------------------------------------------------------------------------------------
// Canvas pool.

function makeCanvas(ctx2d, w, h) {
  const doc = ctx2d?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  throw new Error(`${CARD_ID}: renderCanvas needs a host that can create canvases`);
}

function layersFor(pool, ctx2d, W, H) {
  const key = `${W}x${H}`;
  if (pool.key !== key) {
    const mk = (w, h) => {
      const c = makeCanvas(ctx2d, Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
      return { c, g: c.getContext('2d') };
    };
    pool.key = key;
    pool.light = mk(W, H);
    pool.faces = mk(W, H);
    pool.scratch = mk(W, H);
    pool.q1 = mk(W / 4, H / 4);
    pool.q2 = mk(W / 4, H / 4);
    pool.e1 = mk(W / 8, H / 8);
    pool.e2 = mk(W / 8, H / 8);
  }
  return pool;
}

// ---------------------------------------------------------------------------------------------------------------
// Stage.

function drawStage(g, st, P, W, H) {
  g.fillStyle = rgba(P.stage, 1);
  g.fillRect(0, 0, W, H);
  const cx = st.cam.cx * W;
  const cy = st.cam.cy * H;
  const lift = g.createRadialGradient(cx, cy, 0, cx, cy, 0.42 * W);
  lift.addColorStop(0, rgba(P.lift, 0.95));
  lift.addColorStop(1, rgba(P.lift, 0));
  g.fillStyle = lift;
  g.fillRect(0, 0, W, H);
  // Dot grid: slow parallax (a fifth of the camera's own pan), fading out from the centre.
  const step = 32 * (W / LAYOUT.W);
  const pan = st.cam.yaw * 300 + st.cam.cx * W;
  const ox = ((((-pan * 0.2) % step) + step) % step);
  const oy = ((((st.cam.pitch * 260 * 0.2) % step) + step) % step);
  const rMax = 0.62 * Math.hypot(W, H);
  const bins = [[], [], [], []];
  for (let y = oy; y < H; y += step) {
    for (let x = ox; x < W; x += step) {
      const k = 1 - Math.hypot(x - W / 2, y - H / 2) / rMax;
      if (k <= 0.05) continue;
      bins[Math.min(3, Math.floor(k * 4))].push(x, y);
    }
  }
  bins.forEach((pts, b) => {
    g.fillStyle = rgba(P.h, 0.05 + b * 0.05);
    for (let i = 0; i < pts.length; i += 2) g.fillRect(pts[i] - 0.7, pts[i + 1] - 0.7, 1.4, 1.4);
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Light layer: table, beam, faces, wire, scan disc.

function ringPoints(view, r, y, n, rot = 0) {
  const out = [];
  const p = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const a = rot + (i / n) * TAU;
    if (!view.project(Math.cos(a) * r, y, Math.sin(a) * r, p)) return null;
    out.push([p[0], p[1]]);
  }
  return out;
}

function polyPath(g, pts, close = true) {
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  if (close) g.closePath();
}

function drawTable(s, view, P, st) {
  const floor = ringPoints(view, 1.62, 0, 96);
  if (!floor) return;
  s.fillStyle = rgba(P.h, 0.035);
  s.beginPath();
  polyPath(s, floor);
  s.fill();
  s.lineWidth = 1.1;
  for (const [r, a, dashed] of [[0.5, 0.22, false], [0.82, 0.7, false], [0.88, 0.4, true], [1.18, 0.3, false], [1.62, 0.18, false]]) {
    const pts = ringPoints(view, r, 0, 128, st.padAngle);
    if (!pts) continue;
    s.strokeStyle = rgba(P.h, a);
    s.beginPath();
    if (dashed) {
      for (let i = 0; i < pts.length; i += 2) {
        const b = pts[(i + 1) % pts.length];
        s.moveTo(pts[i][0], pts[i][1]);
        s.lineTo(b[0], b[1]);
      }
    } else polyPath(s, pts);
    s.stroke();
  }
  // Graduations and spokes turn with the table.
  const p = [0, 0, 0];
  const q = [0, 0, 0];
  s.strokeStyle = rgba(P.h, 0.42);
  s.beginPath();
  for (let i = 0; i < 96; i++) {
    const a = st.padAngle + (i / 96) * TAU;
    const r1 = i % 8 === 0 ? 1.31 : 1.24;
    if (view.project(Math.cos(a) * 1.18, 0, Math.sin(a) * 1.18, p) && view.project(Math.cos(a) * r1, 0, Math.sin(a) * r1, q)) {
      s.moveTo(p[0], p[1]);
      s.lineTo(q[0], q[1]);
    }
  }
  s.stroke();
  s.strokeStyle = rgba(P.h, 0.07);
  s.beginPath();
  for (let i = 0; i < 18; i++) {
    const a = -0.5 * st.padAngle + (i / 18) * TAU;
    if (view.project(Math.cos(a) * 0.5, 0, Math.sin(a) * 0.5, p) && view.project(Math.cos(a) * 1.62, 0, Math.sin(a) * 1.62, q)) {
      s.moveTo(p[0], p[1]);
      s.lineTo(q[0], q[1]);
    }
  }
  s.stroke();
}

function hull2d(points) {
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [];
  for (const p of pts) {
    while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop();
    lo.push(p);
  }
  const up = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop();
    up.push(p);
  }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

function drawBeam(s, view, P, st) {
  if (st.beam <= 0) return;
  const bot = ringPoints(view, 1.05, 0.01, 48);
  const top = ringPoints(view, 1.32, 1.6, 48);
  if (!bot || !top) return;
  // One closed outline around both rims (a single path) so the cone never shows seams or dark wedges.
  const outline = hull2d(bot.concat(top));
  const yb = Math.max(...bot.map((p) => p[1]));
  const yt = Math.min(...top.map((p) => p[1]));
  const grad = s.createLinearGradient(0, yb, 0, yt);
  grad.addColorStop(0, rgba(P.h, 0.1 * st.beam));
  grad.addColorStop(1, rgba(P.h, 0));
  s.fillStyle = grad;
  s.beginPath();
  polyPath(s, outline);
  s.fill();
  s.strokeStyle = rgba(P.h, 0.045 * st.beam);
  s.lineWidth = 1;
  s.beginPath();
  for (let i = 0; i < 48; i += 2) {
    s.moveTo(bot[i][0], bot[i][1]);
    s.lineTo(top[i][0], top[i][1]);
  }
  s.stroke();
  const p = [0, 0, 0];
  s.fillStyle = rgba(P.hot, 0.5 * st.beam);
  for (let i = 0; i < 64; i++) {
    const a = hash1d(i, 3) * TAU;
    const r = Math.sqrt(hash1d(i, 4)) * 1.1;
    const y = (hash1d(i, 5) * 1.5 + st.t * (0.05 + 0.08 * hash1d(i, 6))) % 1.5;
    if (view.project(Math.cos(a) * r, y, Math.sin(a) * r, p)) s.fillRect(p[0] - 0.8, p[1] - 0.8, 1.6, 1.6);
  }
}

function drawFaces(fl, st, view, P, frame) {
  const { g, c } = fl;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.clearRect(0, 0, c.width, c.height);
  if (st.solid <= 0) return false;
  const far = st.params.farFade;
  const bins = Array.from({ length: 10 }, () => []);
  const pr = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const part of vessel().parts) {
    for (const pc of part.pieces) {
      if (pc.internal || pc.q.length === 0) continue;
      const v = posePiece(part, pc, st);
      for (let i = 0; i < pc.q.length; i += 4) {
        const ids = [pc.q[i], pc.q[i + 1], pc.q[i + 2], pc.q[i + 3]];
        let ok = true;
        for (let k = 0; k < 4; k++) ok = ok && view.project(v[ids[k] * 3], v[ids[k] * 3 + 1], v[ids[k] * 3 + 2], pr[k]);
        if (!ok) continue;
        const A = ids[0] * 3;
        const B = ids[1] * 3;
        const C = ids[2] * 3;
        const D = ids[3] * 3;
        const d1 = [v[C] - v[A], v[C + 1] - v[A + 1], v[C + 2] - v[A + 2]];
        const d2 = [v[D] - v[B], v[D + 1] - v[B + 1], v[D + 2] - v[B + 2]];
        const n = [d1[1] * d2[2] - d1[2] * d2[1], d1[2] * d2[0] - d1[0] * d2[2], d1[0] * d2[1] - d1[1] * d2[0]];
        const nl = Math.hypot(n[0], n[1], n[2]);
        if (nl < 1e-9) continue;
        const mx = (v[A] + v[C]) / 2;
        const my = (v[A + 1] + v[C + 1]) / 2;
        const mz = (v[A + 2] + v[C + 2]) / 2;
        const e = [view.eye[0] - mx, view.eye[1] - my, view.eye[2] - mz];
        const el = Math.hypot(e[0], e[1], e[2]);
        const facing = Math.abs((n[0] * e[0] + n[1] * e[1] + n[2] * e[2]) / (nl * el));
        // Fresnel in view space: faces seen edge-on glow, faces seen square-on stay nearly clear.
        const fres = (1 - facing) ** 1.7;
        const depth = (pr[0][2] + pr[2][2]) / 2;
        const a = st.solid * (0.05 + 0.32 * fres) * fogOf(depth, view.dist, far);
        const b = Math.min(9, Math.round(a * 30));
        if (b <= 0) continue;
        bins[b].push([pr[0][0], pr[0][1], pr[1][0], pr[1][1], pr[2][0], pr[2][1], pr[3][0], pr[3][1]]);
      }
    }
  }
  g.globalCompositeOperation = 'lighter';
  bins.forEach((quads, b) => {
    if (!quads.length) return;
    g.fillStyle = rgba(P.h, b / 30);
    g.beginPath();
    for (const qd of quads) {
      g.moveTo(qd[0], qd[1]);
      g.lineTo(qd[2], qd[3]);
      g.lineTo(qd[4], qd[5]);
      g.lineTo(qd[6], qd[7]);
      g.closePath();
    }
    g.fill();
  });
  // Interlace: two full rows, two dimmed rows, scrolling one row per frame (offset taken modulo the period).
  g.globalCompositeOperation = 'destination-out';
  g.fillStyle = `rgba(0,0,0,${st.params.interlace})`;
  const off = ((frame % 4) + 4) % 4;
  for (let y = off - 4; y < c.height; y += 4) g.fillRect(0, y + 2, c.width, 2);
  g.globalCompositeOperation = 'source-over';
  return true;
}

function drawWire(s, st, view, P, alphaMul) {
  const far = st.params.farFade;
  const bins = new Map();
  const add = (key, x0, y0, x1, y1) => {
    let arr = bins.get(key);
    if (!arr) bins.set(key, (arr = []));
    arr.push(x0, y0, x1, y1);
  };
  const pa = [0, 0, 0];
  const pb = [0, 0, 0];
  const scanY = st.scan ? st.scan.y : Infinity;
  const band = st.scan ? st.scan.band : 0;
  for (const part of vessel().parts) {
    const open = st.open[part.id] ?? 0;
    // One part at a time: while a part is targeted, everything else drops to about a quarter.
    const dim = st.focus && st.focus !== part.id ? 0.26 : 1;
    const pinged = st.partFlash === part.id;
    for (const pc of part.pieces) {
      let pieceA = dim * alphaMul;
      let hotPiece = false;
      if (pc.internal) {
        if (open <= 0.02) continue;
        pieceA *= open;
        hotPiece = pc.hot && open > 0.3;
      } else if (pinged) hotPiece = true;
      const v = posePiece(part, pc, st);
      for (let i = 0; i < pc.e.length; i += 2) {
        const a = pc.e[i] * 3;
        const b = pc.e[i + 1] * 3;
        let ax = v[a];
        let ay = v[a + 1];
        let az = v[a + 2];
        let bx = v[b];
        let by = v[b + 1];
        let bz = v[b + 2];
        if (ay > scanY && by > scanY) continue;
        if (ay > scanY || by > scanY) {
          const k = (scanY - ay) / (by - ay);
          const cx = ax + (bx - ax) * k;
          const cz = az + (bz - az) * k;
          if (ay > scanY) {
            ax = cx;
            ay = scanY;
            az = cz;
          } else {
            bx = cx;
            by = scanY;
            bz = cz;
          }
        }
        if (!view.project(ax, ay, az, pa) || !view.project(bx, by, bz, pb)) continue;
        const top = Math.max(ay, by);
        let hot = hotPiece || (st.scan && top > scanY - band);
        if (st.wave && Math.abs((ay + by) / 2 - st.wave.y) < st.wave.w) hot = true;
        const alpha = pieceA * fogOf((pa[2] + pb[2]) / 2, view.dist, far);
        const level = Math.max(1, Math.min(8, Math.round(alpha * 8)));
        add(hot ? 100 + level : level, pa[0], pa[1], pb[0], pb[1]);
      }
    }
  }
  s.lineCap = 'round';
  for (const [key, segs] of bins) {
    const hot = key >= 100;
    const level = hot ? key - 100 : key;
    s.strokeStyle = rgba(hot ? P.hot : P.h, (level / 8) * (hot ? 0.95 : 0.88));
    s.lineWidth = (hot ? 1.6 : 1.15) * st.lineGain;
    s.beginPath();
    for (let i = 0; i < segs.length; i += 4) {
      s.moveTo(segs[i], segs[i + 1]);
      s.lineTo(segs[i + 2], segs[i + 3]);
    }
    s.stroke();
  }
}

function drawScanDisc(s, view, P, st) {
  if (!st.scan || st.scan.p <= 0 || st.scan.p >= 1) return;
  const y = st.scan.y;
  const rim = ringPoints(view, 1.28, y, 96);
  if (!rim) return;
  s.fillStyle = rgba(P.h, 0.055);
  s.beginPath();
  polyPath(s, rim);
  s.fill();
  s.strokeStyle = rgba(P.hot, 0.75);
  s.lineWidth = 1.5;
  s.beginPath();
  polyPath(s, rim);
  s.stroke();
  const inner = ringPoints(view, 1.0, y, 96, st.padAngle * 3);
  s.strokeStyle = rgba(P.h, 0.35);
  s.lineWidth = 1;
  s.beginPath();
  for (let i = 0; i < inner.length; i += 3) {
    s.moveTo(inner[i][0], inner[i][1]);
    s.lineTo(inner[(i + 1) % inner.length][0], inner[(i + 1) % inner.length][1]);
  }
  s.stroke();
  const p = [0, 0, 0];
  const q = [0, 0, 0];
  s.strokeStyle = rgba(P.h, 0.5);
  s.beginPath();
  for (let i = 0; i < 60; i++) {
    const a = -st.padAngle * 2 + (i / 60) * TAU;
    const r1 = i % 5 === 0 ? 1.38 : 1.33;
    if (view.project(Math.cos(a) * 1.28, y, Math.sin(a) * 1.28, p) && view.project(Math.cos(a) * r1, y, Math.sin(a) * r1, q)) {
      s.moveTo(p[0], p[1]);
      s.lineTo(q[0], q[1]);
    }
  }
  s.stroke();
}

function bloom(g, L, pool, glow, W, H) {
  const { q1, q2, e1, e2 } = pool;
  for (const t of [q1, q2, e1, e2]) {
    t.g.setTransform(1, 0, 0, 1, 0, 0);
    t.g.globalCompositeOperation = 'source-over';
    t.g.filter = 'none';
    t.g.clearRect(0, 0, t.c.width, t.c.height);
    t.g.imageSmoothingEnabled = true;
  }
  q1.g.drawImage(L, 0, 0, q1.c.width, q1.c.height);
  q2.g.filter = 'blur(2px)';
  q2.g.drawImage(q1.c, 0, 0);
  q2.g.filter = 'none';
  e1.g.drawImage(q1.c, 0, 0, e1.c.width, e1.c.height);
  e2.g.filter = 'blur(3px)';
  e2.g.drawImage(e1.c, 0, 0);
  e2.g.filter = 'none';
  g.save();
  g.globalCompositeOperation = 'lighter';
  g.imageSmoothingEnabled = true;
  g.globalAlpha = clamp(0.9 * glow, 0, 1);
  g.drawImage(q2.c, 0, 0, W, H);
  g.globalAlpha = clamp(0.75 * glow, 0, 1);
  g.drawImage(e2.c, 0, 0, W, H);
  if (glow > 1.1) {
    g.globalAlpha = clamp(glow - 1.1, 0, 1);
    g.drawImage(e2.c, 0, 0, W, H);
  }
  g.globalAlpha = 1;
  g.drawImage(L, 0, 0);
  g.restore();
}

// ---------------------------------------------------------------------------------------------------------------
// HUD (reference 1280x720 coordinates, always sharp).

function plate(g, P, x, y, w, h, a) {
  g.fillStyle = rgba(P.plate, 0.74 * a);
  g.fillRect(x, y, w, h);
  g.strokeStyle = rgba(P.h, 0.26 * a);
  g.lineWidth = 1;
  g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  g.strokeStyle = rgba(P.h, 0.85 * a);
  g.lineWidth = 1.3;
  const k = 8;
  g.beginPath();
  for (const [cx, cy, dx, dy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]]) {
    g.moveTo(cx + dx * k, cy);
    g.lineTo(cx, cy);
    g.lineTo(cx, cy + dy * k);
  }
  g.stroke();
}

function drawFurniture(g, st, P) {
  const { W, H, inset } = LAYOUT;
  const arm = 30;
  g.strokeStyle = rgba(P.h, 0.55);
  g.lineWidth = 1.2;
  g.beginPath();
  for (const [x, y, dx, dy] of [[inset, inset, 1, 1], [W - inset, inset, -1, 1], [inset, H - inset, 1, -1], [W - inset, H - inset, -1, -1]]) {
    g.moveTo(x + dx * arm, y);
    g.lineTo(x, y);
    g.lineTo(x, y + dy * arm);
  }
  g.stroke();
  // Edge rulers parallax faster than the dot grid (they sit nearest the lens).
  const step = 16;
  const shift = st.cam.pitch * 520 + st.cam.yaw * 90;
  g.strokeStyle = rgba(P.h, 0.3);
  g.lineWidth = 1;
  g.beginPath();
  for (const side of [0, 1]) {
    const x = side ? W - 40 : 40;
    const dir = side ? -1 : 1;
    const off = ((shift % step) + step) % step;
    for (let y = 118 + off, i = Math.floor(shift / step); y < 602; y += step, i++) {
      const len = ((i % 5) + 5) % 5 === 0 ? 10 : 5;
      g.moveTo(x, y);
      g.lineTo(x + dir * len, y);
    }
  }
  g.stroke();
  g.lineWidth = 1.15;
  g.strokeStyle = rgba(P.h, 0.82);
  strokeText(g, st.hud.head, inset + 18, 50, 11, { track: 2 });
  g.strokeStyle = rgba(P.h, 0.6);
  strokeText(g, st.hud.foot, inset + 18, H - 40, 10, { track: 2 });
  strokeText(g, st.hud.cam, W - inset - 18, H - 40, 10, { track: 2, align: 'right' });
  drawStatus(g, st, P, W - inset - 18, 50);
}

function drawStatus(g, st, P, right, base) {
  const cap = 11;
  const segs = st.hud.status.filter(([, text]) => text.length);
  const widths = segs.map(([face, text]) => (face === 'mono' ? strokeWidth(text, cap, 2) + 4 : letterWidth(g, 'label', 15, text, 2) + 4));
  let x = right - widths.reduce((a, b) => a + b, 0);
  segs.forEach(([face, text], i) => {
    if (face === 'mono') {
      g.strokeStyle = rgba(P.h, 0.85);
      g.lineWidth = 1.15;
      strokeText(g, text, x, base, cap, { track: 2 });
    } else {
      g.fillStyle = rgba(P.hot, 0.9);
      letter(g, 'label', 15, text, x, base + 1, { track: 2 });
    }
    x += widths[i];
  });
}

const toRef = (p, W, H) => [(p[0] * LAYOUT.W) / W, (p[1] * LAYOUT.H) / H];

function anchorOnScreen(partId, st, W, H) {
  const part = vessel().byId[partId];
  const view = viewOf(st.cam, W, H);
  const p = [0, 0, 0];
  if (!view.project(part.anchor[0], part.anchor[1], part.anchor[2], p)) return null;
  return toRef(p, W, H);
}

function drawLockBox(g, st, P, box, W, H) {
  const bb = partScreenBox(box.part, st.cam, W, H);
  if (!Number.isFinite(bb.x0)) return;
  const [x0, y0] = toRef([bb.x0, bb.y0], W, H);
  const [x1, y1] = toRef([bb.x1, bb.y1], W, H);
  const pad = 10;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const hw = ((x1 - x0) / 2 + pad) * box.scale;
  const hh = ((y1 - y0) / 2 + pad) * box.scale;
  const arm = Math.min(34, 0.24 * Math.min(hw, hh) * 2);
  g.save();
  g.translate(cx, cy);
  g.rotate(box.rot);
  g.strokeStyle = box.flash ? rgba(P.hot, 1) : rgba(P.h, box.alpha);
  g.lineWidth = box.flash ? 2.4 : 1.6;
  g.beginPath();
  for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    g.moveTo(sx * hw, sy * hh + -sy * arm);
    g.lineTo(sx * hw, sy * hh);
    g.lineTo(sx * hw + -sx * arm, sy * hh);
  }
  for (const [sx, sy] of [[0, -1], [0, 1]]) {
    g.moveTo(0, sy * hh);
    g.lineTo(0, sy * (hh - 7));
  }
  for (const [sx] of [[-1], [1]]) {
    g.moveTo(sx * hw, 0);
    g.lineTo(sx * (hw - 7), 0);
  }
  g.stroke();
  g.restore();
  if (box.scale < 1.05) {
    const tw = strokeWidth(box.tag, 9, 1.5) + 14;
    const tx = cx - hw;
    const ty = cy - hh - 22;
    g.fillStyle = box.flash ? rgba(P.hot, 1) : rgba(P.h, 0.88 * box.alpha);
    g.fillRect(tx, ty, tw, 17);
    g.strokeStyle = rgba(P.plate, 1);
    g.lineWidth = 1.2;
    strokeText(g, box.tag, tx + 7, ty + 13, 9, { track: 1.5 });
  }
}

function drawLeader(g, st, P, card, W, H) {
  const A = anchorOnScreen(card.part, st, W, H);
  if (!A || card.leader <= 0) return;
  const a = card.fade;
  const { x, y } = LAYOUT.card;
  const T = [x, y + 46];
  const E = [x - 70, y + 46];
  const segs = [[A, E], [E, T]];
  const lens = segs.map(([p, q]) => Math.hypot(q[0] - p[0], q[1] - p[1]));
  let left = card.leader * (lens[0] + lens[1]);
  g.strokeStyle = rgba(P.h, 0.9 * a);
  g.lineWidth = 1.2;
  g.beginPath();
  g.moveTo(A[0], A[1]);
  segs.forEach(([p, q], i) => {
    if (left <= 0) return;
    const k = Math.min(1, left / Math.max(1e-6, lens[i]));
    g.lineTo(p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k);
    left -= lens[i];
  });
  g.stroke();
  g.beginPath();
  g.arc(A[0], A[1], 5, 0, TAU);
  g.stroke();
  const pulse = (st.t * 1.6) % 1;
  g.strokeStyle = rgba(P.h, 0.7 * (1 - pulse) * a);
  g.beginPath();
  g.arc(A[0], A[1], 5 + 12 * pulse, 0, TAU);
  g.stroke();
  g.fillStyle = rgba(P.hot, a);
  g.fillRect(A[0] - 1.5, A[1] - 1.5, 3, 3);
}

function valueColour(P, ink, flash, locked) {
  if (flash) return rgba(P.hot, 1);
  if (ink === 'lock') return rgba(P.lock, 1);
  return locked ? rgba(P.hot, 0.92) : rgba(P.h, 0.55);
}

function drawCard(g, st, P, card) {
  const { x, y, w, h } = LAYOUT.card;
  const a = card.reveal * card.fade;
  if (a <= 0.01) return;
  plate(g, P, x, y, w * (0.25 + 0.75 * card.reveal), h, a);
  g.save();
  g.globalAlpha = a;
  g.strokeStyle = rgba(P.h, 0.35);
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(x + 18, y + 20);
  g.lineTo(x + w - 18, y + 20);
  g.stroke();
  g.fillStyle = rgba(P.hot, 0.95);
  g.fillRect(x + 18, y + 18.5, 28, 3);
  g.strokeStyle = rgba(P.h, 0.85);
  g.lineWidth = 1.2;
  strokeText(g, card.idx, x + 20, y + 54, 11, { track: 2 });
  g.fillStyle = rgba(P.hot, 0.95);
  letter(g, 'label', 24, card.label, x + 56, y + 56, { track: 6 });
  if (card.chars) {
    g.font = `${FACES.value.weight} 92px ${FACES.value.family}`;
    const cell = g.measureText('0').width * 1.02;
    let cx = x + 16;
    for (const c of card.chars) {
      g.fillStyle = valueColour(P, card.ink, card.flash, c.locked);
      letter(g, 'value', 92, c.ch, cx, y + 142, { cell });
      cx += cell;
    }
    g.fillStyle = valueColour(P, card.ink, card.flash, card.ink === 'lock');
    letter(g, 'unit', 28, card.unit, cx + 8, y + 142);
  }
  g.strokeStyle = rgba(P.h, 0.4);
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(x + 18, y + 156);
  g.lineTo(x + w - 18, y + 156);
  g.stroke();
  g.strokeStyle = rgba(P.h, 0.75);
  g.lineWidth = 1.1;
  strokeText(g, card.detail, x + 20, y + 175, 10, { track: 2 });
  g.restore();
}

function drawChip(g, st, P, chip) {
  const { x, y, w, h, step } = LAYOUT.rail;
  const cx = x + (1 - chip.slide) * 30;
  const cy = y + chip.slot * step;
  const a = chip.slide;
  plate(g, P, cx, cy, w, h, a);
  g.save();
  g.globalAlpha = a;
  g.fillStyle = rgba(P.hot, 0.9);
  g.fillRect(cx, cy + 12, 3, h - 24);
  g.strokeStyle = rgba(P.h, 0.85);
  g.lineWidth = 1.1;
  strokeText(g, chip.idx, cx + 14, cy + 36, 10, { track: 2 });
  g.fillStyle = rgba(P.hot, 0.92);
  letter(g, 'label', 18, chip.label, cx + 44, cy + 38, { track: 3 });
  const uw = letterWidth(g, 'unit', 16, chip.unit);
  g.fillStyle = rgba(P.lock, 1);
  letter(g, 'unit', 16, chip.unit, cx + w - 14 - uw, cy + 44);
  const vw = letterWidth(g, 'value', 36, chip.value);
  letter(g, 'value', 36, chip.value, cx + w - 20 - uw - vw, cy + 44);
  g.restore();
}

function drawMarkers(g, st, P, W, H) {
  if (!st.markers) return;
  const k = st.markers.k;
  for (const m of st.markers.parts) {
    const A = anchorOnScreen(m.part, st, W, H);
    if (!A) continue;
    g.strokeStyle = rgba(P.hot, 0.9 * k);
    g.lineWidth = 1.3;
    g.beginPath();
    g.arc(A[0], A[1], 7 * k, 0, TAU);
    g.stroke();
    g.strokeStyle = rgba(P.h, 0.5 * k);
    g.beginPath();
    for (let i = 0; i < 12; i += 2) g.arc(A[0], A[1], 13, (i / 12) * TAU + st.t, ((i + 1) / 12) * TAU + st.t);
    g.stroke();
    plate(g, P, A[0] + 18, A[1] - 26, 34, 20, k);
    g.strokeStyle = rgba(P.hot, k);
    g.lineWidth = 1.2;
    strokeText(g, m.idx, A[0] + 35, A[1] - 11, 10, { track: 2, align: 'center' });
  }
}

function drawTitle(g, st, P) {
  if (!st.title) return;
  const { x, y } = LAYOUT.title;
  const a = st.title.reveal;
  st.title.chars.forEach((c, i) => {
    const cx = x + 6 + i * 128;
    if (c.locked) {
      g.fillStyle = rgba(P.hot, 0.96 * a);
      letter(g, 'title', 124, c.ch, cx, y + 124);
    } else {
      g.strokeStyle = rgba(P.h, 0.7 * a);
      g.lineWidth = 2.2;
      strokeText(g, c.ch, cx + 22, y + 112, 84);
    }
  });
  g.strokeStyle = rgba(P.h, 0.6 * a);
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(x + 8, y + 150);
  g.lineTo(x + 8 + 330 * a, y + 150);
  g.stroke();
  g.strokeStyle = rgba(P.h, 0.85 * a);
  g.lineWidth = 1.15;
  strokeText(g, st.title.code, x + 8, y + 176, 11, { track: 2 });
}

function vignette(g, W, H) {
  const r = Math.hypot(W, H) / 2;
  const grad = g.createRadialGradient(W / 2, H / 2, 0.38 * r, W / 2, H / 2, r);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, 'rgba(0,0,0,0.62)');
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);
}

function glitch(g, pool, st, P, W, H) {
  const { c, g: sg } = pool.scratch;
  sg.setTransform(1, 0, 0, 1, 0, 0);
  sg.globalCompositeOperation = 'copy';
  sg.drawImage(g.canvas, 0, 0);
  sg.globalCompositeOperation = 'source-over';
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  for (let b = 0; b < 9; b++) {
    const y = Math.floor(hash2d(st.glitch, b, 71) * H);
    const h = Math.max(4, Math.floor(hash2d(st.glitch, b, 72) * 46));
    const dx = Math.round((hash2d(st.glitch, b, 73) - 0.5) * 90);
    g.drawImage(c, 0, y, W, h, dx, y, W, h);
  }
  g.globalCompositeOperation = 'lighter';
  g.globalAlpha = 0.22;
  g.drawImage(c, 7, 0);
  g.fillStyle = rgba(P.hot, 0.06);
  g.fillRect(0, 0, W, H);
  g.restore();
}

/** Draw one full frame. */
export function renderFrame(g, pool, st, W, H) {
  const P = paletteOf(st.params);
  layersFor(pool, g, W, H);
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.globalAlpha = 1;
  drawStage(g, st, P, W, H);

  const { g: s, c: L } = pool.light;
  s.setTransform(1, 0, 0, 1, 0, 0);
  s.globalCompositeOperation = 'source-over';
  s.clearRect(0, 0, W, H);
  s.globalCompositeOperation = 'lighter';
  const view = viewOf(st.cam, W, H);
  drawTable(s, view, P, st);
  drawBeam(s, view, P, st);
  if (drawFaces(pool.faces, st, view, P, st.frame)) s.drawImage(pool.faces.c, 0, 0);
  // Real motion blur only inside the whip: the wire is laid down at several shutter times.
  const n = st.shutter.length;
  for (const ts of st.shutter) drawWire(s, st, n > 1 ? viewOf(cameraAt(ts), W, H) : view, P, 1 / n);
  drawScanDisc(s, view, P, st);
  s.globalCompositeOperation = 'source-over';
  bloom(g, L, pool, st.params.glow, W, H);

  g.setTransform(W / LAYOUT.W, 0, 0, H / LAYOUT.H, 0, 0);
  g.textBaseline = 'alphabetic';
  g.lineCap = 'butt';
  g.lineJoin = 'miter';
  drawFurniture(g, st, P);
  for (const box of st.boxes) drawLockBox(g, st, P, box, W, H);
  for (const card of st.cards) drawLeader(g, st, P, card, W, H);
  for (const card of st.cards) drawCard(g, st, P, card);
  for (const chip of st.chips) drawChip(g, st, P, chip);
  drawMarkers(g, st, P, W, H);
  drawTitle(g, st, P);
  g.setTransform(1, 0, 0, 1, 0, 0);
  vignette(g, W, H);
  if (st.glitch) glitch(g, pool, st, P, W, H);
  g.restore();
}

// ---------------------------------------------------------------------------------------------------------------
// Pixel filter: any frame -> edges as projected light lines, flat areas as faint fill, interlaced and bloomed.

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const inv = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    let acc = 0;
    const row = y * w;
    for (let x = -r; x <= r; x++) acc += src[row + clamp(x, 0, w - 1)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc * inv;
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[clamp(y, 0, h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc * inv;
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

export function projectPixels(rgba, w, h, params, frame) {
  const P = paletteOf(params);
  const L = new Float32Array(w * h);
  for (let i = 0, p = 0; p < w * h; i += 4, p++) L[p] = (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
  const E = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gx = L[y * w + Math.min(w - 1, x + 1)] - L[y * w + Math.max(0, x - 1)];
      const gy = L[Math.min(h - 1, y + 1) * w + x] - L[Math.max(0, y - 1) * w + x];
      E[y * w + x] = Math.min(1.4, 0.22 * L[y * w + x] + 2.2 * Math.hypot(gx, gy));
    }
  }
  const r = Math.max(1, Math.round(Math.min(w, h) / 90));
  const B = boxBlur(boxBlur(E, w, h, r), w, h, r * 2);
  const scanRow = ((frame * 9) % (h + 40)) - 20;
  const out = new Uint8ClampedArray(rgba.length);
  const rMax = Math.hypot(w, h) / 2;
  for (let y = 0; y < h; y++) {
    const row = ((y + frame) % 4 + 4) % 4 < 2 ? 1 : 1 - params.interlace * 0.6;
    const band = Math.max(0, 1 - Math.abs(y - scanRow) / 3) * 0.35;
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const e = E[p] * row + 0.6 * params.glow * B[p] + band * (0.3 + E[p]);
      const heat = smoothstep(0.8, 1.35, e);
      const lit = Math.min(1, e);
      const vig = 1 - 0.55 * smoothstep(0.45, 1, Math.hypot(x - w / 2, y - h / 2) / rMax);
      const i = p * 4;
      for (let k = 0; k < 3; k++) out[i + k] = (P.stage[k] + P.h[k] * lit * 0.95 + (P.hot[k] - P.h[k]) * heat) * vig;
      out[i + 3] = 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const pool = {};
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
        renderFrame(ctx2d, pool, st, W, H);
      },
      process(rgba, size) {
        if (!state) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
        const [w, h] = checkRgba(rgba, size, CARD_ID);
        return projectPixels(rgba, w, h, params, state.frame);
      },
    },
    dispose() {
      state = null;
    },
  };
}
