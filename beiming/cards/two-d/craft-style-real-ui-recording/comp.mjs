// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 living-screencast 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/living-screencast/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/real-ui-recording comp side: Canvas2D renderer for the 10 s screen-recording film of a redrawn sea-chart app, and
// a pure-JS filter that drops any RGBA frame into a desktop window with a pixel Kun standing on its title bar.
// Two resolutions on purpose: the world (wallpaper, menu bar, window, chart) is vector and anti-aliased at any zoom;
// the Kun, its props and the wipe blocks are filled cell by cell on the screen's integer pixel grid.
// Pass order: world (light, or light + night inside the growing circle) -> rack focus on the pane not being read ->
// pixel layer (icon sprite, Kun, props) -> cursor -> whip smear -> information layers (spot, chapter, tag, keys,
// caption, wipe) -> fade and dim.
// Pure isomorphic ES module: no host imports, no clocks, no global randomness.

import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeOutCubic, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { mixRgb, parseHexColor } from '../../_style-lib/raster.mjs';
import {
  CHOSEN, COAST, HUD, ISLAND, KUN_COLS, KUN_ROWS, LETTERING, PORT, PX_PER_KM, ROUTES, SCREEN, SEARCH_TEXT_X, UI,
  WIPE_COLS, WIPE_ROWS, evaluate, kunCells, kunGrid, wipeCell,
} from './evaluate.mjs';

// Faces: every one is a repo font subset.
export const FACES = Object.freeze({
  ui: { family: 'NotoSansSC', weight: 500 },
  uiLight: { family: 'NotoSansSC', weight: 400 },
  uiBold: { family: 'NotoSansSC', weight: 700 },
  fig: { family: 'Barlow', weight: 500 },
  figLight: { family: 'Barlow', weight: 400 },
  brush: { family: 'MaShanZheng', weight: 400 },
});

const DAY = Object.freeze({
  wallA: [186, 214, 221], wallB: [236, 224, 205], wallC: [247, 238, 226],
  menu: [252, 252, 252], menuA: 0.76, menuInk: [28, 30, 34],
  win: [251, 251, 249], tool: [242, 242, 239], side: [246, 245, 242], hair: [221, 219, 214],
  ink: [30, 32, 36], sub: [117, 120, 127], faint: [192, 193, 197],
  field: [255, 255, 255], fieldHair: [207, 205, 199], card: [255, 255, 255],
  sea: [229, 238, 243], seaDeep: [211, 227, 236], land: [241, 236, 225], coast: [184, 174, 156], contour: [199, 217, 227], grid: [217, 227, 233],
  candidate: [140, 151, 164], shadow: [16, 28, 40], shadowA: 0.26,
  frost: [255, 255, 255], frostA: 0.84, frostInk: [30, 32, 36],
});
const NIGHT = Object.freeze({
  wallA: [20, 28, 42], wallB: [9, 11, 19], wallC: [34, 46, 70],
  menu: [22, 24, 28], menuA: 0.78, menuInk: [226, 228, 232],
  win: [27, 29, 33], tool: [35, 37, 42], side: [31, 33, 37], hair: [52, 55, 61],
  ink: [230, 232, 236], sub: [146, 150, 158], faint: [74, 77, 84],
  field: [43, 45, 51], fieldHair: [62, 65, 72], card: [40, 43, 49],
  sea: [13, 27, 41], seaDeep: [8, 17, 29], land: [33, 37, 44], coast: [72, 81, 94], contour: [25, 44, 60], grid: [21, 36, 50],
  candidate: [86, 100, 116], shadow: [0, 0, 0], shadowA: 0.5,
  frost: [32, 34, 39], frostA: 0.84, frostInk: [232, 234, 238],
});
const TRAFFIC = Object.freeze([[237, 94, 87], [245, 190, 79], [98, 197, 84]]);
const SUN = [244, 190, 70];
const BELLY = [255, 236, 218];
const EYE = [28, 22, 24];
const WATER = [150, 214, 240];
const CHECK_GREEN = [52, 168, 96];

const css = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

function newCanvas(host, w, h) {
  const doc = host?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  throw new Error(`${card.id}: no canvas available for offscreen layers`);
}

function roundRect(g, x0, y0, x1, y1, r) {
  const rad = Math.max(0, Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2));
  g.beginPath();
  g.moveTo(x0 + rad, y0);
  g.arcTo(x1, y0, x1, y1, rad);
  g.arcTo(x1, y1, x0, y1, rad);
  g.arcTo(x0, y1, x0, y0, rad);
  g.arcTo(x0, y0, x1, y0, rad);
  g.closePath();
}

function polyPath(g, pts) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
}

/** Smooth path through points by midpoint quadratics (coastlines and contours). */
function softPath(g, pts) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
    g.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
  }
  const last = pts[pts.length - 1];
  g.lineTo(last[0], last[1]);
}

function cutPoly(pts, q) {
  if (q >= 1) return pts;
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const goal = total * clamp(q, 0, 1);
  const out = [pts[0]];
  let run = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (run + seg >= goal) {
      const k = seg > 0 ? (goal - run) / seg : 0;
      out.push([lerp(pts[i - 1][0], pts[i][0], k), lerp(pts[i - 1][1], pts[i][1], k)]);
      return out;
    }
    out.push(pts[i]);
    run += seg;
  }
  return out;
}

// ---------------------------------------------------------------- lettering (the only place text is set)

function setFace(g, key, px) {
  const spec = LETTERING[key];
  if (!spec) throw new Error(`${card.id}: no lettering entry ${key}`);
  const face = FACES[spec.face];
  g.font = `${face.weight} ${px}px "${face.family}"`;
  return spec;
}

/** Set a LETTERING entry (optionally only its first `count` glyphs). Returns the drawn run's width. */
function letter(g, key, x, y, px, { color = [0, 0, 0], alpha = 1, align = 'left', count = Infinity } = {}) {
  const spec = setFace(g, key, px);
  const text = count >= spec.text.length ? spec.text : [...spec.text].slice(0, Math.max(0, count)).join('');
  g.textAlign = align;
  g.textBaseline = 'alphabetic';
  g.fillStyle = css(color, alpha);
  if (text) g.fillText(text, x, y);
  return text ? g.measureText(text).width : 0;
}

function widthOf(g, key, px) {
  const spec = setFace(g, key, px);
  return g.measureText(spec.text).width;
}

function inkAscent(g, key, px) {
  const spec = setFace(g, key, px);
  const m = g.measureText(spec.text);
  return Number.isFinite(m.actualBoundingBoxAscent) && m.actualBoundingBoxAscent > 0 ? m.actualBoundingBoxAscent : px * 0.8;
}

// ---------------------------------------------------------------- small vector icons (drawn, not typed)

function magnifier(g, x, y, color) {
  g.strokeStyle = css(color);
  g.lineWidth = 1.6;
  g.beginPath();
  g.arc(x, y, 5.2, 0, TAU);
  g.stroke();
  g.beginPath();
  g.moveTo(x + 3.8, y + 3.8);
  g.lineTo(x + 7.6, y + 7.6);
  g.stroke();
}

function moon(g, cx, cy, ink, bg) {
  g.fillStyle = css(ink);
  g.beginPath();
  g.arc(cx, cy, 6.2, 0, TAU);
  g.fill();
  g.fillStyle = css(bg);
  g.beginPath();
  g.arc(cx + 3.4, cy - 2.6, 5.4, 0, TAU);
  g.fill();
}

function sun(g, cx, cy) {
  g.fillStyle = css(SUN);
  g.strokeStyle = css(SUN);
  g.lineWidth = 1.6;
  g.beginPath();
  g.arc(cx, cy, 4.2, 0, TAU);
  g.fill();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    g.beginPath();
    g.moveTo(cx + Math.cos(a) * 6.6, cy + Math.sin(a) * 6.6);
    g.lineTo(cx + Math.cos(a) * 9, cy + Math.sin(a) * 9);
    g.stroke();
  }
}

function clockIcon(g, cx, cy, color) {
  g.strokeStyle = css(color);
  g.lineWidth = 1.6;
  g.beginPath();
  g.arc(cx, cy, 6.5, 0, TAU);
  g.stroke();
  g.beginPath();
  g.moveTo(cx, cy - 3.8);
  g.lineTo(cx, cy);
  g.lineTo(cx + 2.8, cy + 1.6);
  g.stroke();
}

function boatIcon(g, cx, cy, color) {
  g.fillStyle = css(color);
  g.beginPath();
  g.moveTo(cx - 11, cy + 2);
  g.lineTo(cx + 11, cy + 2);
  g.lineTo(cx + 7, cy + 7);
  g.lineTo(cx - 7, cy + 7);
  g.closePath();
  g.fill();
  g.beginPath();
  g.moveTo(cx - 1, cy - 8);
  g.lineTo(cx - 1, cy + 1);
  g.lineTo(cx - 8, cy + 1);
  g.closePath();
  g.globalAlpha *= 0.75;
  g.fill();
  g.globalAlpha /= 0.75;
}

// ---------------------------------------------------------------- the world: desktop, menu bar, window, app

function drawDesktop(g, T, accent) {
  const grd = g.createLinearGradient(0, 0, SCREEN[0], SCREEN[1]);
  grd.addColorStop(0, css(T.wallA));
  grd.addColorStop(1, css(T.wallB));
  g.fillStyle = grd;
  g.fillRect(0, 0, SCREEN[0], SCREEN[1]);
  for (const [x, y, r, c, a] of [[260, 640, 460, T.wallC, 0.6], [1140, 110, 380, mixRgb(T.wallC, accent, 0.25), 0.4]]) {
    const rg = g.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, css(c, a));
    rg.addColorStop(1, css(c, 0));
    g.fillStyle = rg;
    g.fillRect(0, 0, SCREEN[0], SCREEN[1]);
  }
  const M = UI.menuBar;
  g.fillStyle = css(T.menu, T.menuA);
  g.fillRect(M.x0, M.y0, M.x1 - M.x0, M.y1 - M.y0);
  g.fillStyle = css(T.menuInk, 0.08);
  g.fillRect(M.x0, M.y1 - 0.5, M.x1 - M.x0, 0.5);
  letter(g, 'menuApp', 16, 18, 16, { color: T.menuInk });
  [['menu1', 62], ['menu2', 102], ['menu3', 142], ['menu4', 182]].forEach(([k, x]) => letter(g, k, x, 17, 13, { color: T.menuInk }));
  letter(g, 'clock', 1262, 17, 13, { color: T.menuInk, align: 'right' });
  // battery and signal, drawn
  g.strokeStyle = css(T.menuInk, 0.85);
  g.lineWidth = 1.1;
  roundRect(g, 1196, 7.5, 1218, 16.5, 2.4);
  g.stroke();
  g.fillStyle = css(T.menuInk, 0.85);
  g.fillRect(1198, 9.5, 15, 5);
  g.fillRect(1219, 10.5, 1.6, 3);
  for (let i = 0; i < 3; i++) {
    g.beginPath();
    g.arc(1176, 17, 3 + i * 3.4, -2.35, -0.79);
    g.stroke();
  }
}

function drawChart(g, T, st, accent, kunRgb) {
  const C = UI.chart, ui = st.ui;
  g.save();
  g.beginPath();
  g.rect(C.x0, C.y0, C.x1 - C.x0, C.y1 - C.y0);
  g.clip();
  const sea = g.createLinearGradient(C.x0, C.y1, C.x1, C.y0);
  sea.addColorStop(0, css(T.seaDeep));
  sea.addColorStop(1, css(T.sea));
  g.fillStyle = sea;
  g.fillRect(C.x0, C.y0, C.x1 - C.x0, C.y1 - C.y0);
  g.strokeStyle = css(T.grid);
  g.lineWidth = 1;
  for (let x = 384; x < C.x1; x += 110) { g.beginPath(); g.moveTo(x, C.y0); g.lineTo(x, C.y1); g.stroke(); }
  for (let y = 152; y < C.y1; y += 110) { g.beginPath(); g.moveTo(C.x0, y); g.lineTo(C.x1, y); g.stroke(); }
  // depth contours follow the coast out to sea
  g.strokeStyle = css(T.contour);
  for (const d of [26, 62, 108, 166]) {
    g.lineWidth = d < 70 ? 1.4 : 1;
    softPath(g, COAST.map(([x, y]) => [x - d * 0.42, y + d]));
    g.stroke();
  }
  // land, coast and the river behind the port
  g.beginPath();
  g.moveTo(COAST[0][0], COAST[0][1]);
  softPath(g, COAST);
  g.lineTo(C.x1 + 2, C.y0 - 2);
  g.lineTo(COAST[0][0], C.y0 - 2);
  g.closePath();
  g.fillStyle = css(T.land);
  g.fill();
  g.strokeStyle = css(T.coast);
  g.lineWidth = 1.4;
  softPath(g, COAST);
  g.stroke();
  g.strokeStyle = css(T.sea);
  g.lineWidth = 7;
  softPath(g, [[PORT[0] + 4, PORT[1] - 2], [1040, 196], [1088, 158], [1104, 118], [1132, 98]]);
  g.stroke();
  g.strokeStyle = css(T.coast, 0.6);
  g.lineWidth = 1;
  g.stroke();
  g.beginPath();
  g.ellipse(ISLAND.x, ISLAND.y, ISLAND.rx + 16, ISLAND.ry + 11, -0.12, 0, TAU);
  g.strokeStyle = css(T.contour);
  g.stroke();
  g.beginPath();
  g.ellipse(ISLAND.x, ISLAND.y, ISLAND.rx, ISLAND.ry, -0.12, 0, TAU);
  g.fillStyle = css(T.land);
  g.fill();
  g.strokeStyle = css(T.coast);
  g.lineWidth = 1.3;
  g.stroke();
  for (const [k, x, y] of [['depth1', 612, 302], ['depth2', 742, 630], ['depth3', 1100, 604]]) letter(g, k, x, y, 11, { color: T.sub, alpha: 0.85 });
  // scale bar: the same PX_PER_KM the route figures are measured with
  const sx = 372, sy = 650, sl = 5 * PX_PER_KM;
  g.strokeStyle = css(T.ink, 0.75);
  g.lineWidth = 1.4;
  g.beginPath();
  g.moveTo(sx, sy - 5); g.lineTo(sx, sy); g.lineTo(sx + sl, sy); g.lineTo(sx + sl, sy - 5);
  g.stroke();
  letter(g, 'scale', sx + sl / 2, sy - 6, 11, { color: T.ink, alpha: 0.75, align: 'center' });

  // candidate routes, then the chosen one drawn on top
  if (ui.results > 0) {
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (const r of ROUTES) {
      const dim = ui.selected >= 0 && r !== CHOSEN ? 0.35 : 1;
      const hot = ui.readingRow === r.row;
      g.setLineDash([7, 6]);
      g.lineWidth = hot ? 3 : 2;
      g.strokeStyle = hot ? css(accent, 0.8 * ui.results) : css(T.candidate, 0.8 * ui.results * dim);
      polyPath(g, r.pts);
      g.stroke();
    }
    g.setLineDash([]);
    if (ui.routeDraw > 0) {
      const pts = cutPoly(CHOSEN.pts, ui.routeDraw);
      if (ui.night) {
        g.shadowColor = css(accent, 0.8);
        g.shadowBlur = 14;
      }
      g.strokeStyle = ui.night ? css(accent, 0.35) : css(T.win, 0.9);
      g.lineWidth = 9;
      polyPath(g, pts);
      g.stroke();
      g.shadowBlur = 0;
      g.strokeStyle = css(accent);
      g.lineWidth = 4;
      polyPath(g, pts);
      g.stroke();
    }
  }
  // port pin and name
  g.fillStyle = css(accent);
  g.beginPath();
  g.arc(PORT[0], PORT[1] - 18, 7.5, 0, TAU);
  g.fill();
  g.beginPath();
  g.moveTo(PORT[0] - 5.5, PORT[1] - 14);
  g.lineTo(PORT[0], PORT[1]);
  g.lineTo(PORT[0] + 5.5, PORT[1] - 14);
  g.fill();
  g.fillStyle = css(T.card);
  g.beginPath();
  g.arc(PORT[0], PORT[1] - 18, 2.8, 0, TAU);
  g.fill();
  letter(g, 'port', PORT[0] - 14, PORT[1] - 13, 13, { color: T.ink, align: 'right' });

  // boat marker (a moving floor for the Kun)
  const B = st.els.boat;
  if (B) {
    g.save();
    g.globalAlpha = ui.results;
    if (ui.night) {
      const glow = g.createRadialGradient(B.tipX, B.tipY, 0, B.tipX, B.tipY, 46);
      glow.addColorStop(0, css(accent, 0.45));
      glow.addColorStop(1, css(accent, 0));
      g.fillStyle = glow;
      g.fillRect(B.tipX - 46, B.tipY - 46, 92, 92);
    }
    const pulse = (st.t * 1.3) % 1;
    g.strokeStyle = css(accent, 0.5 * (1 - pulse));
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(B.tipX, B.tipY, 5 + pulse * 14, 0, TAU);
    g.stroke();
    g.fillStyle = css(accent);
    g.beginPath();
    g.arc(B.tipX, B.tipY, 4, 0, TAU);
    g.fill();
    g.shadowColor = css(T.shadow, T.shadowA);
    g.shadowBlur = 8;
    g.shadowOffsetY = 2;
    roundRect(g, B.x0, B.y0, B.x1, B.y1, B.r);
    g.fillStyle = css(T.card);
    g.fill();
    g.shadowColor = 'rgba(0,0,0,0)';
    g.beginPath();
    g.moveTo(B.tipX - 6, B.y1 - 0.5);
    g.lineTo(B.tipX, B.tipY - 7);
    g.lineTo(B.tipX + 6, B.y1 - 0.5);
    g.fill();
    boatIcon(g, (B.x0 + B.x1) / 2, (B.y0 + B.y1) / 2 - 1, accent);
    g.restore();
  }

  // ETA badge and the reminder button
  if (ui.badge > 0) {
    const Bd = UI.badge, Rm = UI.remind;
    const s = lerp(0.86, 1, ui.badge);
    g.save();
    g.globalAlpha = ui.badge;
    const bx = (Bd.x0 + Bd.x1) / 2, by = (Bd.y0 + Bd.y1) / 2;
    g.translate(bx, by);
    g.scale(s, s);
    g.translate(-bx, -by);
    g.shadowColor = css(T.shadow, T.shadowA);
    g.shadowBlur = 10;
    g.shadowOffsetY = 3;
    roundRect(g, Bd.x0, Bd.y0, Bd.x1, Bd.y1, Bd.r);
    g.fillStyle = css(T.card);
    g.fill();
    g.shadowColor = 'rgba(0,0,0,0)';
    g.strokeStyle = css(accent, 0.55);
    g.lineWidth = 1.2;
    g.stroke();
    clockIcon(g, Bd.x0 + 17, by, accent);
    letter(g, ui.etaKey, Bd.x0 + 31, by + 5.5, 15, { color: T.ink });
    const press = ui.remindPress ? 0.94 : 1;
    const rx = (Rm.x0 + Rm.x1) / 2, ry = (Rm.y0 + Rm.y1) / 2;
    g.translate(rx, ry);
    g.scale(press, press);
    g.translate(-rx, -ry);
    roundRect(g, Rm.x0, Rm.y0, Rm.x1, Rm.y1, Rm.r);
    g.fillStyle = ui.remindOn ? css(accent) : css(T.card);
    g.fill();
    if (!ui.remindOn) {
      g.strokeStyle = css(T.fieldHair);
      g.lineWidth = 1;
      g.stroke();
    }
    letter(g, ui.remindOn ? 'remindOn' : 'remindOff', rx, ry + 4.6, 13, { color: ui.remindOn ? [255, 255, 255] : T.ink, align: 'center' });
    g.restore();
  }

  // map controls: zoom in / out and the day-night switch the Kun stomps
  const Zi = UI.zoomIn, Zo = UI.zoomOut, Tg = UI.toggle;
  g.save();
  g.shadowColor = css(T.shadow, T.shadowA * 0.8);
  g.shadowBlur = 8;
  g.shadowOffsetY = 2;
  roundRect(g, Zi.x0, Zi.y0, Zo.x1, Zo.y1, 8);
  g.fillStyle = css(T.card);
  g.fill();
  const tp = ui.togglePress ? 0.88 : 1;
  const tcx = (Tg.x0 + Tg.x1) / 2, tcy = (Tg.y0 + Tg.y1) / 2;
  g.translate(tcx, tcy);
  g.scale(1, tp);
  g.translate(-tcx, -tcy);
  roundRect(g, Tg.x0, Tg.y0, Tg.x1, Tg.y1, Tg.r);
  g.fill();
  g.restore();
  g.strokeStyle = css(T.hair);
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(Zi.x0 + 5, Zi.y1); g.lineTo(Zi.x1 - 5, Zi.y1);
  g.stroke();
  g.strokeStyle = css(T.ink, 0.8);
  g.lineWidth = 1.7;
  const zx = (Zi.x0 + Zi.x1) / 2;
  g.beginPath();
  g.moveTo(zx - 5, (Zi.y0 + Zi.y1) / 2); g.lineTo(zx + 5, (Zi.y0 + Zi.y1) / 2);
  g.moveTo(zx, (Zi.y0 + Zi.y1) / 2 - 5); g.lineTo(zx, (Zi.y0 + Zi.y1) / 2 + 5);
  g.moveTo(zx - 5, (Zo.y0 + Zo.y1) / 2); g.lineTo(zx + 5, (Zo.y0 + Zo.y1) / 2);
  g.stroke();
  if (ui.night) sun(g, tcx, tcy);
  else moon(g, tcx, tcy, T.ink, T.card);

  // empty state: icon tile (the Kun's origin), brush title, subtitle
  if (ui.emptyState > 0) {
    const e = ui.emptyState;
    g.fillStyle = css(T.win, 0.9 * e);
    g.fillRect(C.x0, C.y0, C.x1 - C.x0, C.y1 - C.y0);
    g.save();
    g.globalAlpha = e;
    const I = UI.icon;
    g.shadowColor = css(T.shadow, 0.16);
    g.shadowBlur = 16;
    g.shadowOffsetY = 5;
    roundRect(g, I.x0, I.y0, I.x1, I.y1, I.r);
    g.fillStyle = css(T.card);
    g.fill();
    g.shadowColor = 'rgba(0,0,0,0)';
    g.strokeStyle = css(T.hair);
    g.lineWidth = 1;
    g.stroke();
    if (!ui.iconFilled) {
      // what the Kun left behind: a dashed outline of its own cells
      const c = 3, ox = (I.x0 + I.x1) / 2 - (KUN_COLS * c) / 2, oy = I.y0 + 49.5 - KUN_ROWS * c;
      g.fillStyle = css(T.faint, 0.35);
      for (const [cx, cy] of kunGrid({})) g.fillRect(ox + cx * c, oy + cy * c, c, c);
      g.setLineDash([3, 3]);
      g.strokeStyle = css(mixRgb(T.faint, kunRgb, 0.35), 0.9);
      roundRect(g, I.x0 + 6, I.y0 + 6, I.x1 - 6, I.y1 - 6, 11);
      g.stroke();
      g.setLineDash([]);
    }
    const H = UI.heading;
    const asc = inkAscent(g, 'heading', 120);
    letter(g, 'heading', (H.x0 + H.x1) / 2, H.y0 + asc, 120, { color: T.ink });
    letter(g, 'headingSub', (H.x0 + H.x1) / 2, H.y1 + 50, 18, { color: T.sub, align: 'center' });
    g.restore();
  }
  g.restore();
}

function drawSidebar(g, T, st, accent) {
  const S = UI.sidebar, ui = st.ui;
  g.fillStyle = css(T.side);
  g.fillRect(S.x0, S.y0, S.x1 - S.x0, S.y1 - S.y0);
  g.fillStyle = css(T.hair);
  g.fillRect(S.x1 - 0.5, S.y0, 1, S.y1 - S.y0);
  letter(g, 'sideHeader', 84, 128, 12, { color: T.sub });
  if (ui.results < 1) {
    g.fillStyle = css(T.faint, 0.35 * (1 - ui.results));
    for (let i = 0; i < 3; i++) {
      roundRect(g, 84, 148 + i * 104, 210 - i * 26, 160 + i * 104, 6);
      g.fill();
      roundRect(g, 84, 172 + i * 104, 290, 178 + i * 104, 3);
      g.fill();
    }
  }
  const maxKm = Math.max(...ROUTES.map((r) => r.km));
  ROUTES.forEach((r, i) => {
    const R = st.els[`row${i}`];
    if (!R) return;
    const sel = ui.selected === i;
    g.save();
    g.globalAlpha = R.k;
    roundRect(g, R.x0, R.y0, R.x1, R.y1, R.r);
    g.fillStyle = sel ? css(mixRgb(T.card, accent, 0.1)) : css(T.card);
    g.fill();
    g.strokeStyle = sel ? css(accent, 0.9) : css(T.hair);
    g.lineWidth = sel ? 1.6 : 1;
    g.stroke();
    const q = ui.rowsRead[i];
    if (q > 0 && q < 1) {
      g.save();
      roundRect(g, R.x0, R.y0, R.x1, R.y1, R.r);
      g.clip();
      const xq = lerp(R.x0, R.x1, q);
      g.fillStyle = css(accent, 0.1);
      g.fillRect(R.x0, R.y0, xq - R.x0, R.y1 - R.y0);
      g.fillStyle = css(accent, 0.55);
      g.fillRect(xq - 1, R.y0, 2, R.y1 - R.y0);
      g.restore();
    }
    const tone = sel ? accent : T.candidate;
    roundRect(g, R.x0 + 10, R.y0 + 15, R.x0 + 14, R.y0 + 43, 2);
    g.fillStyle = css(tone);
    g.fill();
    letter(g, `row${i}Km`, R.x0 + 22, R.y0 + 37, 22, { color: T.ink });
    letter(g, `row${i}Eta`, R.x0 + 104, R.y0 + 35, 12, { color: T.sub });
    g.strokeStyle = css(T.hair);
    g.lineWidth = 1;
    g.beginPath();
    g.arc(R.x1 - 22, R.y0 + 29, 10, 0, TAU);
    g.stroke();
    letter(g, `row${i}No`, R.x1 - 22, R.y0 + 33.5, 12, { color: T.sub, align: 'center' });
    // distance strip: graphic only, so a Kun standing on the next row covers no text
    const y = R.y0 + 70, x0 = R.x0 + 22, x1 = R.x1 - 18;
    roundRect(g, x0, y - 2, x1, y + 2, 2);
    g.fillStyle = css(T.faint, 0.5);
    g.fill();
    roundRect(g, x0, y - 2, lerp(x0, x1, r.km / maxKm), y + 2, 2);
    g.fillStyle = css(tone, 0.85);
    g.fill();
    g.beginPath();
    g.arc(lerp(x0, x1, r.km / maxKm), y, 4, 0, TAU);
    g.fill();
    g.restore();
  });
}

function drawToolbar(g, T, st, accent) {
  const B = UI.toolbar, ui = st.ui;
  g.fillStyle = css(T.tool);
  g.fillRect(B.x0, B.y0, B.x1 - B.x0, B.y1 - B.y0);
  g.fillStyle = css(T.hair);
  g.fillRect(B.x0, B.y1 - 0.5, B.x1 - B.x0, 1);
  TRAFFIC.forEach((c, i) => {
    g.fillStyle = css(c);
    g.beginPath();
    g.arc(86 + i * 20, 76, 6, 0, TAU);
    g.fill();
  });
  letter(g, 'appTitle', 150, 81, 14, { color: T.ink });
  const F = UI.search;
  if (ui.focused) {
    roundRect(g, F.x0 - 3, F.y0 - 3, F.x1 + 3, F.y1 + 3, F.r + 3);
    g.fillStyle = css(accent, 0.22);
    g.fill();
  }
  roundRect(g, F.x0, F.y0, F.x1, F.y1, F.r);
  g.fillStyle = css(T.field);
  g.fill();
  g.strokeStyle = ui.focused ? css(accent) : css(T.fieldHair);
  g.lineWidth = ui.focused ? 1.6 : 1;
  g.stroke();
  magnifier(g, F.x0 + 18, (F.y0 + F.y1) / 2 - 1, T.sub);
  let caretX = SEARCH_TEXT_X;
  if (ui.typed > 0) caretX += letter(g, 'query', SEARCH_TEXT_X, 82, 15, { color: T.ink, count: ui.typed });
  else letter(g, 'searchHint', SEARCH_TEXT_X, 81, 14, { color: T.faint });
  if (ui.caretOn) {
    g.fillStyle = css(accent);
    g.fillRect(caretX + 1, F.y0 + 5, 1.6, F.y1 - F.y0 - 10);
  }
}

function drawStatus(g, T, st) {
  const S = UI.status;
  g.fillStyle = css(T.tool);
  g.fillRect(S.x0, S.y0, S.x1 - S.x0, S.y1 - S.y0);
  g.fillStyle = css(T.hair);
  g.fillRect(S.x0, S.y0, S.x1 - S.x0, 1);
  if (st.ui.status) {
    const w = letter(g, st.ui.status, 84, 690, 12, { color: T.sub });
    if (st.ui.status === 'statusRead') {
      g.strokeStyle = css(T.sub);
      g.lineWidth = 1.5;
      g.beginPath();
      const a = st.t * 9;
      g.arc(84 + w + 12, 686, 4.5, a, a + 4.2);
      g.stroke();
    }
  }
}

function drawWorld(g, size, st, T, accent, kunRgb) {
  const cam = st.cam, k = size[0] / SCREEN[0], z = cam.z * k;
  g.setTransform(z, 0, 0, z, size[0] / 2 - cam.x * z, size[1] / 2 - cam.y * z);
  drawDesktop(g, T, accent);
  const W = UI.window;
  g.save();
  g.shadowColor = css(T.shadow, T.shadowA);
  g.shadowBlur = 46 * z;
  g.shadowOffsetY = 18 * z;
  roundRect(g, W.x0, W.y0, W.x1, W.y1, W.r);
  g.fillStyle = css(T.win);
  g.fill();
  g.restore();
  g.save();
  roundRect(g, W.x0, W.y0, W.x1, W.y1, W.r);
  g.clip();
  drawChart(g, T, st, accent, kunRgb);
  drawSidebar(g, T, st, accent);
  drawToolbar(g, T, st, accent);
  drawStatus(g, T, st);
  g.restore();
  roundRect(g, W.x0 + 0.5, W.y0 + 0.5, W.x1 - 0.5, W.y1 - 0.5, W.r);
  g.strokeStyle = css(T.ink, 0.12);
  g.lineWidth = 1;
  g.stroke();
  // rack focus: the pane nobody is reading goes soft; the list being read stays sharp
  if (st.rack > 0.01 && 'filter' in g) {
    const C = UI.chart;
    const x0 = Math.max(0, (C.x0 - cam.x) * z + size[0] / 2), y0 = Math.max(0, (C.y0 - cam.y) * z + size[1] / 2);
    const x1 = Math.min(size[0], (C.x1 - cam.x) * z + size[0] / 2), y1 = Math.min(size[1], (C.y1 - cam.y) * z + size[1] / 2);
    if (x1 > x0 && y1 > y0) {
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.beginPath();
      g.rect(x0, y0, x1 - x0, y1 - y0);
      g.clip();
      g.filter = `blur(${(st.rack * 4.5 * k).toFixed(2)}px)`;
      g.drawImage(g.canvas, 0, 0);
      g.filter = 'none';
      g.restore();
    }
  }
  g.setTransform(1, 0, 0, 1, 0, 0);
}

// ---------------------------------------------------------------- pixel layer

function kunPalette(kunRgb) {
  return { b: kunRgb, s: mixRgb(kunRgb, [0, 0, 0], 0.3), c: BELLY, e: EYE, w: WATER };
}

function fillCells(g, cells, pal, alpha = 1) {
  g.globalAlpha = alpha;
  for (const c of cells) {
    g.fillStyle = css(pal[c.kind] ?? pal.b);
    g.fillRect(c.x, c.y, c.w, c.h);
  }
  g.globalAlpha = 1;
}

const toScreen = (x, y, cam, size) => {
  const z = cam.z * (size[0] / SCREEN[0]);
  return [(x - cam.x) * z + size[0] / 2, (y - cam.y) * z + size[1] / 2, z];
};

function pixelArt(g, rows, x, y, cell, colors, alpha = 1) {
  g.globalAlpha = alpha;
  rows.forEach((row, r) => [...row].forEach((ch, c) => {
    if (!colors[ch]) return;
    g.fillStyle = css(colors[ch]);
    g.fillRect(Math.round(x) + c * cell, Math.round(y) + r * cell, cell, cell);
  }));
  g.globalAlpha = 1;
}

const SPARK = ['..y..', '..y..', 'yy.yy', '..y..', '..y..'];
const BANG = ['.kk.', '.kk.', '.kk.', '.kk.', '....', '.kk.'];
const TICK = ['.....g', '....gg', 'g..gg.', 'gggg..', '.gg...'];
const ZEE = ['wwww', '..w.', '.w..', 'wwww'];

function drawProps(g, st, size, kunRgb) {
  const { cam } = st;
  const base = Math.max(1, Math.round(st.kun.cell * cam.z * (size[0] / SCREEN[0]) * 0.75));
  for (const pr of st.props) {
    const [sx, sy] = toScreen(pr.x, pr.y, cam, size);
    if (pr.kind === 'dust') {
      const e = easeOutCubic(pr.k);
      for (let i = 0; i < 6; i++) {
        const side = i % 2 ? 1 : -1, n = (i >> 1) + 1;
        const d = side * (14 + n * 13 + ((pr.seed * 5 + i * 11) % 7)) * e * cam.z;
        const lift = (6 + n * 4) * Math.sin(Math.PI * pr.k) * cam.z;
        const sz = Math.max(1, Math.round(base * (1 - pr.k * 0.6)));
        g.fillStyle = css([206, 200, 188], 1 - pr.k);
        g.fillRect(Math.round(sx + d - sz / 2), Math.round(sy - lift - sz), sz, sz);
      }
    } else if (pr.kind === 'sparks') {
      for (let i = 0; i < pr.n; i++) {
        const a = (i / pr.n) * TAU + 0.4;
        const r = (24 + pr.k * 54) * cam.z;
        pixelArt(g, SPARK, sx + Math.cos(a) * r - 2.5 * base, sy + Math.sin(a) * r * 0.7 - 2.5 * base, Math.max(1, Math.round(base * 0.8)),
          { y: i % 2 ? SUN : kunRgb }, 1 - pr.k);
      }
    } else if (pr.kind === 'bang') {
      pixelArt(g, BANG, sx, sy - pr.k * 8, base, { k: EYE }, 1 - smoothstep(0.7, 1, pr.k));
    } else if (pr.kind === 'check') {
      pixelArt(g, TICK, sx, sy - pr.k * 10 * cam.z, base, { g: CHECK_GREEN }, 1 - smoothstep(0.7, 1, pr.k));
    } else if (pr.kind === 'zee') {
      pixelArt(g, ZEE, sx, sy, Math.max(1, Math.round(base * 0.8)), { w: [236, 240, 248] }, Math.sin(Math.PI * pr.k));
    }
  }
}

function drawPixelLayer(g, st, size, kunRgb) {
  const { cam, kun, ui } = st;
  const pal = kunPalette(kunRgb);
  // the app icon's own sprite, before the Kun climbs out of it
  if (ui.iconFilled && ui.emptyState > 0) {
    const icon = { shown: true, x: (UI.icon.x0 + UI.icon.x1) / 2, y: UI.icon.y0 + 49.5, cell: kun.cell, scale: 0.5, flip: false, sq: 0, eyes: 'n', tail: 'rest' };
    fillCells(g, kunCells(icon, cam, size), pal, ui.emptyState);
  }
  if (!kun.shown) return;
  const cells = kunCells(kun, cam, size);
  if (kun.on && cells.length) {
    const [fx, fy, z] = toScreen(kun.x, kun.y, cam, size);
    g.fillStyle = 'rgba(10,16,24,0.16)';
    g.beginPath();
    g.ellipse(fx, fy, kun.cell * 6.5 * z, Math.max(1, kun.cell * 0.6 * z), 0, 0, TAU);
    g.fill();
  }
  fillCells(g, cells, pal);
  drawProps(g, st, size, kunRgb);
}

const ARROW = Object.freeze([[0, 0], [0, 17.5], [4.3, 13.6], [7.3, 20.2], [10.2, 19], [7.2, 12.5], [12.6, 12.5]]);

function drawCursor(g, st, size) {
  const c = st.cursor;
  if (c.op <= 0.01) return;
  const [sx, sy] = toScreen(c.x, c.y, st.cam, size);
  const k = size[0] / SCREEN[0];
  if (c.ring > 0) {
    g.strokeStyle = `rgba(20,22,28,${(0.5 * (1 - c.ring) * c.op).toFixed(3)})`;
    g.lineWidth = 2.4 * k;
    g.beginPath();
    g.arc(sx, sy, (8 + 26 * easeOutCubic(c.ring)) * k, 0, TAU);
    g.stroke();
  }
  const s = 1.5 * k * (c.press ? 0.84 : 1);
  g.save();
  g.globalAlpha = c.op;
  g.translate(sx, sy);
  g.scale(s, s);
  g.shadowColor = 'rgba(0,0,0,0.3)';
  g.shadowBlur = 4 * s;
  g.shadowOffsetY = 1.5 * s;
  polyPath(g, ARROW);
  g.closePath();
  g.fillStyle = '#000';
  g.fill();
  g.shadowColor = 'rgba(0,0,0,0)';
  g.lineJoin = 'round';
  g.lineWidth = 1.4;
  g.strokeStyle = '#fff';
  g.stroke();
  g.restore();
}

// ---------------------------------------------------------------- information layers (screen space)

function frosted(g, x0, y0, x1, y1, r, T, alpha) {
  g.save();
  g.globalAlpha = alpha;
  g.shadowColor = 'rgba(10,16,24,0.18)';
  g.shadowBlur = 14;
  g.shadowOffsetY = 3;
  roundRect(g, x0, y0, x1, y1, r);
  g.fillStyle = css(T.frost, T.frostA);
  g.fill();
  g.shadowColor = 'rgba(0,0,0,0)';
  g.strokeStyle = css(T.frostInk, 0.08);
  g.lineWidth = 1;
  g.stroke();
  g.restore();
}

function drawHud(g, st, size, accentDay, accentNight, kunRgb) {
  const h = st.hud, k = size[0] / SCREEN[0];
  // a pill takes the theme of the screen under it, so it turns when the night circle reaches it
  const [ncx, ncy, nz] = toScreen(st.theme.center[0], st.theme.center[1], st.cam, SCREEN);
  const nightAt = (x, y) => Math.hypot(x - ncx, y - ncy) < st.theme.radius * nz;
  g.save();
  g.scale(k, k);
  if (h.spot) {
    const [cx, cy, z] = toScreen((h.spot.rect.x0 + h.spot.rect.x1) / 2, (h.spot.rect.y0 + h.spot.rect.y1) / 2, st.cam, SCREEN);
    const rw = ((h.spot.rect.x1 - h.spot.rect.x0) / 2) * z * 1.25 + 30;
    const rh = ((h.spot.rect.y1 - h.spot.rect.y0) / 2) * z * 1.25 + 120;
    g.save();
    g.translate(cx, cy);
    g.scale(1, rh / rw);
    const vg = g.createRadialGradient(0, 0, rw * 0.7, 0, 0, rw * 2.1);
    vg.addColorStop(0, 'rgba(12,16,22,0)');
    vg.addColorStop(1, `rgba(12,16,22,${(0.62 * h.spot.op).toFixed(3)})`);
    g.fillStyle = vg;
    g.fillRect(-cx - 10, (-cy - 10) * (rw / rh), SCREEN[0] + 20, (SCREEN[1] + 20) * (rw / rh));
    g.restore();
  }
  if (h.chapter && !h.wipe) {
    const C = HUD.chapter, op = h.chapter.op;
    const nameW = widthOf(g, h.chapter.name, 15);
    const x1 = C.x0 + 52 + nameW + 14;
    const night = nightAt((C.x0 + x1) / 2, (C.y0 + C.y1) / 2), T = night ? NIGHT : DAY;
    frosted(g, C.x0, C.y0, x1, C.y1, 10, T, op);
    roundRect(g, C.x0 + 8, C.y0 + 7, C.x0 + 42, C.y1 - 7, 6);
    g.fillStyle = css(night ? accentNight : accentDay, op);
    g.fill();
    letter(g, h.chapter.no, C.x0 + 25, C.y0 + 23.5, 13, { color: [255, 255, 255], alpha: op, align: 'center' });
    letter(g, h.chapter.name, C.x0 + 52, C.y0 + 24, 15, { color: T.frostInk, alpha: op });
  }
  if (h.tag) {
    const G = HUD.tag, op = h.tag.op;
    frosted(g, G.x0, G.y0, G.x1, G.y1, 10, NIGHT, op);
    g.save();
    g.globalAlpha = op;
    g.fillStyle = '#fff';
    g.strokeStyle = '#fff';
    g.lineWidth = 1.4;
    for (const dx of [0, 11]) {
      g.beginPath();
      g.moveTo(G.x0 + 14 + dx, G.y0 + 10);
      g.lineTo(G.x0 + 24 + dx, G.y0 + 17);
      g.lineTo(G.x0 + 14 + dx, G.y0 + 24);
      g.closePath();
      if (h.tag.blink) g.fill();
      else g.stroke();
    }
    letter(g, 'tagRate', G.x0 + 48, G.y0 + 24, 17, { color: [255, 255, 255], alpha: op });
    g.lineWidth = 1.8;
    g.beginPath();
    g.moveTo(G.x0 + 60, G.y0 + 13); g.lineTo(G.x0 + 68, G.y0 + 21);
    g.moveTo(G.x0 + 68, G.y0 + 13); g.lineTo(G.x0 + 60, G.y0 + 21);
    g.stroke();
    g.restore();
  }
  if (h.keys) {
    const K = HUD.keys, op = h.keys.op;
    frosted(g, K.x0, K.y0, K.x1, K.y1, 12, NIGHT, op);
    const dn = h.keys.down ? 2 : 0;
    g.save();
    g.globalAlpha = op;
    roundRect(g, K.x0 + 8, K.y0 + 6 + dn, K.x0 + 42, K.y1 - 6 + dn, 7);
    g.fillStyle = h.keys.down ? 'rgb(210,212,218)' : 'rgb(246,246,248)';
    g.fill();
    if (!h.keys.down) {
      g.fillStyle = 'rgba(0,0,0,0.25)';
      g.fillRect(K.x0 + 12, K.y1 - 6, 26, 2);
    }
    const kx = K.x0 + 25, ky = (K.y0 + K.y1) / 2 + dn;
    g.strokeStyle = 'rgb(30,32,36)';
    g.lineWidth = 1.9;
    g.lineJoin = 'round';
    g.beginPath();
    g.moveTo(kx + 7, ky - 8); g.lineTo(kx + 7, ky + 3); g.lineTo(kx - 7, ky + 3);
    g.moveTo(kx - 3, ky - 1); g.lineTo(kx - 7, ky + 3); g.lineTo(kx - 3, ky + 7);
    g.stroke();
    g.restore();
    letter(g, h.keys.key, K.x0 + 54, K.y0 + 28, 16, { color: [255, 255, 255], alpha: op });
  }
  if (h.caption) {
    const C = HUD.caption, op = h.caption.op;
    const w = widthOf(g, h.caption.key, 18);
    const cx = (C.x0 + C.x1) / 2, half = Math.min((C.x1 - C.x0) / 2, w / 2 + 22);
    const lift = (1 - op) * 8;
    const T = nightAt(cx, (C.y0 + C.y1) / 2) ? NIGHT : DAY;
    frosted(g, cx - half, C.y0 + lift, cx + half, C.y1 + lift, 20, T, op);
    letter(g, h.caption.key, cx, C.y0 + 27 + lift, 18, { color: T.frostInk, alpha: op, align: 'center' });
  }
  if (h.wipe) drawWipe(g, h.wipe, st, kunRgb);
  g.restore();
}

function drawWipe(g, W, st, kunRgb) {
  const cell = SCREEN[0] / WIPE_COLS;
  const shades = [kunRgb, mixRgb(kunRgb, [0, 0, 0], 0.12), mixRgb(kunRgb, [255, 255, 255], 0.14)];
  for (let r = 0; r < WIPE_ROWS; r++) {
    for (let c = 0; c < WIPE_COLS; c++) {
      const k = wipeCell(W.p, c, r);
      if (k <= 0) continue;
      const s = Math.round(cell * k);
      g.fillStyle = css(shades[(((c * 7) ^ (r * 13)) + c * r) % 3]);
      g.fillRect(Math.round(c * cell + (cell - s) / 2), Math.round(r * cell + (cell - s) / 2), s, s);
    }
  }
  const lo = clamp(Math.min((W.p - 0.3) / 0.1, (0.8 - W.p) / 0.1), 0, 1);
  if (lo > 0) {
    letter(g, W.no, 640, 356 + (1 - lo) * 14, 76, { color: [255, 255, 255], alpha: lo, align: 'center' });
    letter(g, W.name, 640, 418 + (1 - lo) * 14, 42, { color: [255, 255, 255], alpha: lo, align: 'center' });
    const runner = { shown: true, x: 300 + W.p * 680, y: 520, cell: 5, scale: 1, flip: false, sq: 0, eyes: 'happy', tail: Math.floor(st.t * 12) % 2 ? 'flick' : 'rest' };
    fillCells(g, kunCells(runner, { x: 640, y: 360, z: 1 }, SCREEN), { b: [255, 246, 236], s: [244, 222, 206], c: [255, 255, 255], e: mixRgb(kunRgb, [0, 0, 0], 0.4), w: WATER }, lo);
  }
}

// ---------------------------------------------------------------- the card

export function create(ctx, params = {}) {
  const p = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  let night = null;
  let snap = null;

  function ensure(g, size) {
    const [w, h] = size;
    if (!night || night.width !== w || night.height !== h) {
      night = newCanvas(g, w, h);
      snap = newCanvas(g, w, h);
    }
  }

  function renderCanvas(g, size, externalState = null) {
    const st = externalState ?? evaluate(ctx, p, frame ?? 0, sub).styleState;
    const [w, h] = size;
    const accent = parseHexColor(p.accentColor, [29, 111, 168]);
    const accentNight = mixRgb(accent, [255, 255, 255], 0.38);
    const kunRgb = parseHexColor(p.kunColor, [232, 69, 44]);
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    const dark = st.theme.dark;
    drawWorld(g, size, st, dark >= 1 ? NIGHT : DAY, dark >= 1 ? accentNight : accent, kunRgb);
    if (dark > 0 && dark < 1) {
      ensure(g, size);
      const n = night.getContext('2d');
      n.setTransform(1, 0, 0, 1, 0, 0);
      drawWorld(n, size, st, NIGHT, accentNight, kunRgb);
      const [cx, cy, z] = toScreen(st.theme.center[0], st.theme.center[1], st.cam, size);
      g.save();
      g.beginPath();
      g.arc(cx, cy, st.theme.radius * z, 0, TAU);
      g.clip();
      g.drawImage(night, 0, 0);
      g.restore();
    }
    drawPixelLayer(g, st, size, kunRgb);
    drawCursor(g, st, size);
    // whip smear: equal-weight average of shifted copies along the camera's screen motion
    const sm = st.smear;
    if (sm.len > 0.5) {
      ensure(g, size);
      const s2 = snap.getContext('2d');
      s2.setTransform(1, 0, 0, 1, 0, 0);
      s2.clearRect(0, 0, w, h);
      s2.drawImage(g.canvas, 0, 0);
      const taps = 9, L = sm.len * (w / SCREEN[0]);
      for (let i = 0; i < taps; i++) {
        const o = (i / (taps - 1) - 0.5) * L;
        g.globalAlpha = 1 / (i + 1);
        g.drawImage(snap, -sm.dx * o, -sm.dy * o);
      }
      g.globalAlpha = 1;
    }
    drawHud(g, st, size, accent, accentNight, kunRgb);
    if (st.hud.dim > 0) {
      g.fillStyle = `rgba(4,6,10,${st.hud.dim.toFixed(3)})`;
      g.fillRect(0, 0, w, h);
    }
    if (st.hud.fade > 0) {
      g.fillStyle = `rgba(0,0,0,${st.hud.fade.toFixed(3)})`;
      g.fillRect(0, 0, w, h);
    }
    g.restore();
  }

  /** Drop any frame into a desktop window (wallpaper, shadow, title bar) with a pixel Kun pacing its top edge. */
  function process(rgbaIn, size) {
    const [w, h] = checkRgba(rgbaIn, size, card.id);
    if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
    const out = new Uint8ClampedArray(rgbaIn.length);
    const accent = parseHexColor(p.accentColor, [29, 111, 168]);
    const kunRgb = parseHexColor(p.kunColor, [232, 69, 44]);
    const wallA = mixRgb(DAY.wallA, accent, 0.12), wallB = DAY.wallB;
    const wx0 = Math.round(w * 0.08), wx1 = w - wx0, wy0 = Math.round(h * 0.17), wy1 = h - Math.round(h * 0.07);
    const bar = Math.max(2, Math.round(h * 0.06));
    const rc = Math.max(1, Math.round(Math.min(w, h) * 0.03));
    const soft = Math.max(2, Math.min(w, h) * 0.05), drop = Math.max(1, h * 0.02);
    const cx0 = wx0, cx1 = wx1, cy0 = wy0 + bar, cy1 = wy1;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4) {
        const ix = Math.max(0, wx0 + rc - x, x - (wx1 - 1 - rc)), iy = Math.max(0, wy0 + rc - y, y - (wy1 - 1 - rc));
        const inside = x >= wx0 && x < wx1 && y >= wy0 && y < wy1 && Math.hypot(ix, iy) <= rc;
        let r, g, b;
        if (!inside) {
          const q = (x / w + y / h) / 2;
          [r, g, b] = mixRgb(wallA, wallB, q);
          const dx = Math.max(wx0 - x, 0, x - wx1), dy = Math.max(wy0 + drop - y, 0, y - (wy1 + drop));
          const shade = 1 - 0.3 * (1 - smoothstep(0, soft, Math.hypot(dx, dy)));
          r *= shade; g *= shade; b *= shade;
        } else if (y < cy0) {
          [r, g, b] = DAY.tool;
          const dotY = wy0 + bar / 2;
          for (let k = 0; k < 3; k++) {
            const dotX = wx0 + bar * (0.7 + k * 0.6);
            if (Math.hypot(x + 0.5 - dotX, y + 0.5 - dotY) < Math.max(0.8, bar * 0.18)) [r, g, b] = TRAFFIC[k];
          }
        } else {
          const ux = Math.min(w - 1, Math.floor(((x - cx0) / (cx1 - cx0)) * w));
          const uy = Math.min(h - 1, Math.floor(((y - cy0) / (cy1 - cy0)) * h));
          const j = (uy * w + ux) * 4;
          r = rgbaIn[j]; g = rgbaIn[j + 1]; b = rgbaIn[j + 2];
        }
        out[i] = r;
        out[i + 1] = g;
        out[i + 2] = b;
        out[i + 3] = rgbaIn[i + 3];
      }
    }
    // the Kun paces the title bar's top edge, cell size from spritePx at this resolution
    const cell = Math.max(1, Math.round((p.spritePx * w) / SCREEN[0]));
    const lane = Math.max(1, wx1 - wx0 - KUN_COLS * cell);
    const f = frame | 0;
    const walked = (f * cell) / 3;
    const leg = Math.floor(walked / lane);
    const along = walked % lane;
    const flip = leg % 2 === 1;
    const left = wx0 + Math.round(flip ? lane - along : along);
    const beatPhase = (((f / 30) % (60 / 96)) + 60 / 96) % (60 / 96);
    const sq = beatPhase < 0.14 ? p.breathAmp * Math.sin((beatPhase / 0.14) * Math.PI) : 0;
    const chh = Math.max(1, Math.round(cell * (1 - sq)));
    const pal = kunPalette(kunRgb);
    for (const [c, r, kind] of kunGrid({ tail: Math.floor(f / 3) % 2 ? 'flick' : 'rest', eyes: f % 47 < 2 ? 'blink' : 'n' })) {
      const col = pal[kind] ?? pal.b;
      const px0 = left + (flip ? KUN_COLS - 1 - c : c) * cell, py0 = wy0 - (KUN_ROWS - r) * chh;
      for (let yy = Math.max(0, py0); yy < Math.min(h, py0 + chh); yy++) {
        for (let xx = Math.max(0, px0); xx < Math.min(w, px0 + cell); xx++) {
          const o = (yy * w + xx) * 4;
          out[o] = col[0];
          out[o + 1] = col[1];
          out[o + 2] = col[2];
        }
      }
    }
    return out;
  }

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas,
      process,
    },
    dispose() {
      night = null;
      snap = null;
    },
  };
}
