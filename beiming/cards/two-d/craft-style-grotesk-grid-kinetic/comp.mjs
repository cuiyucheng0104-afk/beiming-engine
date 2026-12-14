// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 swiss-motion 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/swiss-motion/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/grotesk-grid-kinetic comp side: draws the 10 s spread film from evaluate()'s state on Canvas 2D,
// plus a pixel filter that prints any frame onto the same page: paper, ink, two greys, one signal colour, column rules.
// Latin capitals are drawn in code (monoline grotesk on a cap-height box) because the repo font subsets only carry
// digits and a few letters; digits use the Barlow subset, the two readout phrases the Noto Sans SC subset.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { lerp } from '../../_style-lib/noise.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC, SHEET, STAGE } from './evaluate.mjs';

const PAPER = '#fcfbf8';
const PAGE_RULE = '#cfccc4';
const SHEET_RULE = '#e5e3dd';
const SECOND_VOICE = '#cbc8c0';
const MUTED = '#8a877f';

// ---------------------------------------------------------------- what each font file can actually draw
export const FONT_SUBSETS = Object.freeze({
  Barlow: '0123456789:·….% kmAIKM',
  NotoSansSC: '05:54 远洋聘书·回复截止06:00 识别中…未能识别 导航·吴淞口23km AI眼镜·品牌短片·概念样片 提醒距还有分钟已发送0123456789%',
});
const BARLOW_CAP = 0.7; // Barlow cap/figure height per em

// ---------------------------------------------------------------- code-drawn capitals
// Units: cap height 1, origin at the cap line, y grows down to the baseline at 1. Each letter is stroked with
// weight `s` and clipped to [0, w] x [0, 1], so diagonals end flat on the cap line and baseline.
const BOWL = 0.26;

function seg(g, x0, y0, x1, y1, ext0 = 0, ext1 = 0) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  g.moveTo(x0 - dx * ext0, y0 - dy * ext0);
  g.lineTo(x1 + dx * ext1, y1 + dy * ext1);
}
const slantHalf = (s, run) => (s / 2) * Math.sqrt(1 + run * run); // horizontal half-width of a stroke crossing one cap height

function bowl(g, x0, y0, x1, y1, r0) {
  const r = Math.min(r0, (x1 - x0) / 2, (y1 - y0) / 2);
  g.moveTo(x0, y0);
  g.arcTo(x1, y0, x1, y1, r);
  g.arcTo(x1, y1, x0, y1, r);
  g.lineTo(x0, y1);
}

export const LETTERS = Object.freeze({
  A: { w: 0.74, ink(g, s, w) {
    const foot = slantHalf(s, w / 2);
    seg(g, w / 2, 0, foot, 1, 0.3, 0.3);
    seg(g, w / 2, 0, w - foot, 1, 0.3, 0.3);
    const yb = 0.7;
    const xl = lerp(w / 2, foot, yb);
    seg(g, xl, yb, w - xl, yb);
  } },
  B: { w: 0.64, ink(g, s, w) {
    const h = s / 2;
    seg(g, h, 0, h, 1);
    bowl(g, h, h, w - h - 0.05, 0.48, BOWL * 0.8);
    bowl(g, h, 0.48, w - h, 1 - h, BOWL);
  } },
  D: { w: 0.7, ink(g, s, w) {
    const h = s / 2;
    seg(g, h, 0, h, 1);
    bowl(g, h, h, w - h, 1 - h, 0.34);
  } },
  E: { w: 0.56, ink(g, s, w) {
    const h = s / 2;
    seg(g, h, 0, h, 1);
    seg(g, 0, h, w, h);
    seg(g, 0, 0.5, w - 0.05, 0.5);
    seg(g, 0, 1 - h, w, 1 - h);
  } },
  G: { w: 0.72, ink(g, s, w) {
    const h = s / 2;
    const r = Math.min(BOWL, (w - s) / 2);
    g.moveTo(w - h, 0.32);
    g.arcTo(w - h, h, h, h, r);
    g.arcTo(h, h, h, 1 - h, r);
    g.arcTo(h, 1 - h, w - h, 1 - h, r);
    g.arcTo(w - h, 1 - h, w - h, 0.5, r);
    g.lineTo(w - h, 0.5);
    seg(g, w, 0.5 + h, w * 0.42, 0.5 + h);
  } },
  I: { w: 0.2, ink(g, s) { seg(g, s / 2, 0, s / 2, 1); } },
  K: { w: 0.68, ink(g, s, w) {
    const h = s / 2;
    seg(g, h, 0, h, 1);
    const tip = w - slantHalf(s, 0.6);
    // the arm starts buried in the stem; the leg starts on the arm's centre line, so its butt end stays inside the arm
    seg(g, s * 0.8, 0.68, tip, 0, 0.25, 0.5);
    const jx = lerp(s * 0.8, tip, 0.4);
    const jy = lerp(0.68, 0, 0.4);
    seg(g, jx, jy, w - slantHalf(s, 0.4), 1, 0, 0.5);
  } },
  L: { w: 0.54, ink(g, s, w) {
    const h = s / 2;
    seg(g, h, 0, h, 1);
    seg(g, 0, 1 - h, w, 1 - h);
  } },
  M: { w: 0.9, ink(g, s, w) {
    const h = s / 2;
    seg(g, h, 0, h, 1);
    seg(g, w - h, 0, w - h, 1);
    g.moveTo(h - (w / 2 - h) * 0.3, -0.74 * 0.3);
    g.lineTo(w / 2, 0.74);
    g.lineTo(w - h + (w / 2 - h) * 0.3, -0.74 * 0.3);
  } },
  N: { w: 0.72, ink(g, s, w) {
    const h = s / 2;
    seg(g, h, 0, h, 1);
    seg(g, w - h, 0, w - h, 1);
    seg(g, h, 0, w - h, 1, 0.3, 0.3);
  } },
  P: { w: 0.64, ink(g, s, w) {
    const h = s / 2;
    seg(g, h, 0, h, 1);
    bowl(g, h, h, w - h, 0.56, BOWL);
  } },
  R: { w: 0.66, ink(g, s, w) {
    const h = s / 2;
    seg(g, h, 0, h, 1);
    bowl(g, h, h, w - h, 0.54, BOWL);
    seg(g, w * 0.4, 0.54, w - slantHalf(s, 0.45), 1, 0, 0.4);
  } },
  U: { w: 0.7, ink(g, s, w) {
    const h = s / 2;
    const r = Math.min(BOWL, (w - s) / 2);
    g.moveTo(h, 0);
    g.arcTo(h, 1 - h, w - h, 1 - h, r);
    g.arcTo(w - h, 1 - h, w - h, 0, r);
    g.lineTo(w - h, 0);
  } },
  '/': { w: 0.42, ink(g, s, w) { seg(g, slantHalf(s, w), 1, w - slantHalf(s, w), 0, 0.3, 0.3); } },
});

/** Which drawing path a character takes; throws on anything that would fall back to a system font. */
export function glyphRoute(ch) {
  if (ch === ' ') return 'space';
  if (Object.hasOwn(LETTERS, ch)) return 'code';
  if (FONT_SUBSETS.Barlow.includes(ch)) return 'barlow';
  throw new RangeError(`${CARD_ID}: no glyph for "${ch}" in the code letters or the Barlow subset`);
}

const barlowFont = (cap) => `500 ${(cap / BARLOW_CAP).toFixed(2)}px "Barlow"`;

/** Lay a mixed line (code capitals + Barlow figures) flush left from x on `base`; returns its advance. */
function typeset(g, text, x, base, cap, { weight = 0.18, track = 0.02, color = '#000', dry = false } = {}) {
  let pen = x;
  for (const ch of text) {
    const route = glyphRoute(ch);
    if (route === 'space') {
      pen += cap * 0.34;
    } else if (route === 'code') {
      const L = LETTERS[ch];
      if (!dry) {
        g.save();
        g.translate(pen, base - cap);
        g.scale(cap, cap);
        g.beginPath();
        g.rect(0, 0, L.w, 1);
        g.clip();
        g.beginPath();
        L.ink(g, weight, L.w);
        g.lineWidth = weight;
        g.lineCap = 'butt';
        g.lineJoin = 'miter';
        g.miterLimit = 4;
        g.strokeStyle = color;
        g.stroke();
        g.restore();
      }
      pen += (L.w + 0.11 + track) * cap;
    } else {
      g.font = barlowFont(cap);
      const adv = g.measureText(ch).width;
      if (!dry) {
        g.fillStyle = color;
        g.textBaseline = 'alphabetic';
        g.textAlign = 'left';
        g.fillText(ch, pen, base);
      }
      pen += adv + track * cap;
    }
  }
  return pen - x;
}

/** Clip-reveal: the line rises out of a slot below its baseline (p 0→1) and leaves upward (q 0→1). */
function slotLine(g, text, x, base, cap, p, q, style) {
  if (p <= 0 || q >= 1) return;
  const pad = Math.max(3, cap * 0.3);
  const travel = cap + pad * 2;
  g.save();
  g.beginPath();
  g.rect(x - pad, base - cap - pad, 4000, cap + pad * 2);
  g.clip();
  typeset(g, text, x, base + (1 - p) * travel - q * travel, cap, style);
  g.restore();
}

function hanziLine(g, text, x, base, px, p, color) {
  if (p <= 0 || !text) return;
  for (const ch of text) {
    if (!FONT_SUBSETS.NotoSansSC.includes(ch)) throw new RangeError(`${CARD_ID}: "${ch}" is not in the Noto Sans SC subset`);
  }
  g.save();
  g.beginPath();
  g.rect(x - 4, base - px - 4, 400, px + 8);
  g.clip();
  g.font = `500 ${px}px "NotoSansSC"`;
  g.fillStyle = color;
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  g.fillText(text, x, base + (1 - p) * (px + 8));
  g.restore();
}

function roundedBlock(g, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  g.beginPath();
  if (rr <= 0.01) {
    g.rect(x, y, w, h);
    return;
  }
  g.moveTo(x + rr, y);
  g.arcTo(x + w, y, x + w, y + h, rr);
  g.arcTo(x + w, y + h, x, y + h, rr);
  g.arcTo(x, y + h, x, y, rr);
  g.arcTo(x, y, x + w, y, rr);
  g.closePath();
}

// ---------------------------------------------------------------- the left page: programme
const HEAD_CAP = 118;
const HEAD_BASE = 202;
const NUMERAL_PX = 560;
const SMALL_CAP = 10;

function drawProgramme(g, st, ink) {
  const { page, col, gutter } = st.grid;
  const colX = (i) => STAGE.margin + i * (col + gutter);
  const pageW = page.x1 - page.x0;
  g.fillStyle = ink;

  // caption row: 1 px rule, three flush-left notes on columns 1, 3, 5
  const [ra, rz] = st.caption.rule;
  if (rz > ra) g.fillRect(page.x0 + pageW * ra, STAGE.top, pageW * (rz - ra), 1);
  const small = { weight: 0.16, track: 0.06, color: ink };
  const cb = STAGE.top + 18;
  slotLine(g, 'BEIMING', colX(0), cb, SMALL_CAP, st.caption.inP, st.caption.outQ, small);
  slotLine(g, st.caption.counter, colX(2), cb, SMALL_CAP, st.caption.inP, st.caption.outQ, small);
  slotLine(g, st.caption.barTag, colX(4), cb, SMALL_CAP, st.caption.inP, st.caption.outQ, small);

  // headline word
  slotLine(g, st.head.text, page.x0, HEAD_BASE, HEAD_CAP, st.head.inP, st.head.outQ,
    { weight: 0.19, track: -0.02, color: ink });
  if (st.endRule > 0) g.fillRect(page.x0, HEAD_BASE + 24, pageW * st.endRule, 3);

  // giant numeral: optically flush left, climbs in four eased steps, deleted by a knife cut
  const n = st.numeral;
  if (n.climb > 0 && n.outQ < 1 && n.collapse < 1) {
    g.save();
    g.font = `500 ${NUMERAL_PX}px "Barlow"`;
    const m = g.measureText(n.glyph);
    const lw = NUMERAL_PX * 0.03;
    const asc = m.actualBoundingBoxAscent || NUMERAL_PX * BARLOW_CAP;
    const desc = Math.max(0, m.actualBoundingBoxDescent ?? 0);
    const inkW = (m.actualBoundingBoxRight ?? m.width) + (m.actualBoundingBoxLeft ?? 0);
    const x = page.x0 + (m.actualBoundingBoxLeft ?? 0) + lw / 2;
    const base = STAGE.bottom - lw / 2 - desc;
    const mid = base - asc / 2;
    const travel = asc + lw + 12;
    g.beginPath();
    g.rect(page.x0 - 40, base - asc - lw - 4, inkW + lw + 80, asc + desc + lw * 1.5 + 6);
    g.clip();
    if (n.knife > 0) g.fillRect(page.x0 - 12, mid - 1, (inkW + lw + 24) * n.knife, 2);
    g.translate(0, mid + (1 - n.climb) * travel - n.outQ * travel);
    g.scale(1, Math.max(0.001, 1 - n.collapse));
    g.translate(0, -mid);
    g.fillStyle = ink;
    g.strokeStyle = ink;
    g.lineWidth = lw;
    g.lineJoin = 'miter';
    g.miterLimit = 2;
    g.textBaseline = 'alphabetic';
    g.textAlign = 'left';
    g.fillText(n.glyph, x, base);
    g.strokeText(n.glyph, x, base);
    g.restore();
  }

  // technical notes at the foot of column 5
  const nx = colX(4);
  const [na, nz] = st.noteRule;
  if (nz > na) g.fillRect(nx + (page.x1 - nx) * na, STAGE.bottom - 62, (page.x1 - nx) * (nz - na), 1);
  slotLine(g, st.notes[0].text, nx, STAGE.bottom - 40, SMALL_CAP, st.notes[0].inP, st.notes[0].outQ, small);
  slotLine(g, st.notes[1].text, nx, STAGE.bottom - 20, SMALL_CAP, st.notes[1].inP, st.notes[1].outQ, small);
}

// ---------------------------------------------------------------- the right page: the chart sheet
function drawSheet(g, st, p) {
  const { sheet, monthW, rowH } = st.grid;
  const { inset, trim } = SHEET;
  g.save();
  g.translate(sheet.x, sheet.y);

  // paper arrives by a vertical wipe from the foot
  if (st.sheet.wipe > 0) {
    g.fillStyle = PAPER;
    g.fillRect(0, sheet.h * (1 - st.sheet.wipe), sheet.w, sheet.h * st.sheet.wipe);
  }
  g.save();
  g.beginPath();
  g.rect(0, 0, sheet.w, sheet.h);
  g.clip();

  if (st.sheet.hair > 0) {
    g.fillStyle = SHEET_RULE;
    const innerH = sheet.h - 2 * inset;
    const innerW = sheet.w - 2 * inset;
    for (let m = 0; m <= SHEET.months; m++) g.fillRect(inset + m * monthW, inset, 1, innerH * st.sheet.hair);
    for (let r = 0; r <= SHEET.rows; r++) g.fillRect(inset, inset + r * rowH, innerW * st.sheet.hair, 1);
  }

  // second voice under, ink over; each bar is one rect so turned or scaled bars show no seams
  for (const tone of [0, 1]) {
    g.fillStyle = tone ? p.inkColor : SECOND_VOICE;
    for (const bar of st.bars) {
      if (bar.tone !== tone || bar.grow <= 0) continue;
      g.fillRect(inset + bar.month * monthW + trim / 2, inset + bar.row * rowH, monthW - trim, bar.span * rowH * bar.grow);
    }
  }

  // the one red thing
  const h = st.hero;
  if (h.appear > 0) {
    const top = h.cy - h.h / 2;
    const shown = h.h * h.appear;
    g.fillStyle = p.signalColor;
    roundedBlock(g, h.cx - h.w / 2, top + h.h - shown, h.w, shown, h.radius);
    g.fill();
  }

  // sheet headline overprints the red disc; it re-flows from one small line to two big ones
  const k = st.sheet.headMorph;
  const cap = lerp(26, 72, k);
  const headStyle = { weight: 0.2, track: -0.02, color: p.inkColor };
  const beiW = typeset(g, 'BEI', 0, 0, 26, { ...headStyle, dry: true });
  slotLine(g, 'BEI', inset, lerp(inset + 26, inset + 72, k), cap, st.sheet.headIn, 0, headStyle);
  slotLine(g, 'MING', lerp(inset + beiW, inset, k), lerp(inset + 26, inset + 72 + 84, k), cap, st.sheet.headIn, 0, headStyle);

  const info = '3000 · 90000 · 6';
  const infoW = typeset(g, info, 0, 0, 8.4, { track: 0.04, dry: true });
  slotLine(g, info, sheet.w - inset - infoW, sheet.h - 10, 8.4, st.sheet.infoIn, 0, { track: 0.04, color: p.inkColor });
  g.restore();

  // coordinate readout rides beside the red module, outside the sheet clip
  const ro = st.readout;
  if (ro.inP > 0 && ro.outQ < 1) {
    const rx = h.cx + h.w / 2 + 10;
    const ry = h.cy - h.h / 2;
    slotLine(g, ro.coords, rx, ry + 10, 8.4, ro.inP, ro.outQ, { track: 0.04, color: ro.alarm ? p.signalColor : p.inkColor });
    if (ro.outQ <= 0) hanziLine(g, ro.note, rx, ry + 30, 14, ro.noteP, ro.alarm ? p.signalColor : MUTED);
  }
  g.restore();
}

// ---------------------------------------------------------------- frame grid (world space)
function drawFrameGrid(g, st) {
  const top = lerp(STAGE.top, -1500, st.extend);
  const bottom = lerp(STAGE.bottom, 2220, st.extend);
  g.fillStyle = PAGE_RULE;
  for (const line of st.frameLines) {
    if (line.reach <= 0) continue;
    const y0 = lerp(st.heroWorldY, top, line.reach);
    const y1 = lerp(st.heroWorldY, bottom, line.reach);
    g.fillRect(Math.round(line.x), y0, 1, y1 - y0);
  }
  if (st.rowExtend > 0) {
    const { sheet, rowH } = st.grid;
    const reach = 2400 * st.rowExtend;
    for (let r = 0; r <= SHEET.rows; r++) {
      const y = sheet.y + SHEET.inset + r * rowH;
      g.fillRect(sheet.x - reach, y, reach, 1);
      g.fillRect(sheet.x + sheet.w, y, reach, 1);
    }
  }
}

function toScreen(cam, wx, wy) {
  const dx = wx - cam.fx;
  const dy = wy - cam.fy;
  const c = Math.cos(cam.rot);
  const s = Math.sin(cam.rot);
  return [STAGE.w / 2 + dx * c - dy * s, STAGE.h / 2 + dx * s + dy * c];
}

// after the quarter turn the sheet's rows read left to right as altitude, from the module's start to the disc
function drawAltitude(g, st, p) {
  const L = st.labels;
  if (L.inP <= 0 || L.outQ >= 1) return;
  const { sheet } = st.grid;
  const at = (v) => toScreen(st.cam, sheet.x, sheet.y + lerp(L.from[1], L.to[1], v / 90000));
  const [x0, yEdge] = at(0);
  const [x1] = at(90000);
  const ruleY = yEdge - 14;
  g.fillStyle = p.inkColor;
  if (L.outQ <= 0) g.fillRect(x0, ruleY - 1, (x1 - x0) * L.rule, 2);
  for (const v of [0, 30000, 60000, 90000]) {
    const [x] = at(v);
    if (L.outQ <= 0 && L.rule * (x1 - x0) >= x - x0 - 0.5) g.fillRect(Math.round(x), ruleY, 1, 8);
    slotLine(g, v === 90000 ? '90000 LI' : String(v), x, ruleY - 10, 8.4, L.inP, L.outQ, { track: 0.04, color: p.inkColor });
  }
}

// ---------------------------------------------------------------- print filter
function hueDeg(r, g, b) {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  if (mx === mn) return 0;
  const d = mx - mn;
  let hh;
  if (mx === r) hh = ((g - b) / d) % 6;
  else if (mx === g) hh = (b - r) / d + 2;
  else hh = (r - g) / d + 4;
  return (hh * 60 + 360) % 360;
}

/** Print any frame onto the page: luma bands to paper/page/grey/ink, near-signal hues to the one signal colour, column rules on light ground. */
function printOnGrid(rgba, size, st) {
  const [w, h] = size;
  const p = st.params;
  const sig = parseHexColor(p.signalColor);
  const ink = parseHexColor(p.inkColor);
  const page = parseHexColor(p.pageColor);
  const paper = parseHexColor(PAPER);
  const grey = parseHexColor(SECOND_VOICE);
  const rule = parseHexColor(PAGE_RULE);
  const sigHue = hueDeg(...sig);
  const out = new Uint8ClampedArray(rgba.length);
  const isLight = new Uint8Array(w * h);
  for (let i = 0, px = 0; i < rgba.length; i += 4, px++) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    const mx = Math.max(r, g, b);
    const sat = mx > 0 ? (mx - Math.min(r, g, b)) / mx : 0;
    const dh = Math.abs(hueDeg(r, g, b) - sigHue);
    let c;
    if (sat > 0.42 && mx > 90 && Math.min(dh, 360 - dh) < 45) c = sig;
    else {
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (y < 64) c = ink;
      else if (y < 150) c = grey;
      else if (y < 228) { c = page; isLight[px] = 1; } else { c = paper; isLight[px] = 1; }
    }
    out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2]; out[i + 3] = 255;
  }
  const reach = st.frameLines.reduce((acc, l) => acc + l.reach, 0) / Math.max(1, st.frameLines.length);
  if (reach > 0) {
    const sx = w / STAGE.w;
    const cy = (st.heroWorldY / STAGE.h) * h;
    const y0 = Math.max(0, Math.floor(cy - reach * cy));
    const y1 = Math.min(h - 1, Math.ceil(cy + reach * (h - cy)));
    for (const line of st.frameLines) {
      const x = Math.min(w - 1, Math.max(0, Math.round(line.x * sx)));
      for (let y = y0; y <= y1; y++) {
        const px = y * w + x;
        if (!isLight[px]) continue;
        out[px * 4] = rule[0]; out[px * 4 + 1] = rule[1]; out[px * 4 + 2] = rule[2];
      }
    }
  }
  return out;
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;

  function renderCanvas(g, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    g.save();
    g.scale(W / STAGE.w, H / STAGE.h);
    g.fillStyle = p.pageColor;
    g.fillRect(0, 0, STAGE.w, STAGE.h);

    g.save();
    g.translate(STAGE.w / 2, STAGE.h / 2);
    g.rotate(st.cam.rot);
    g.translate(-st.cam.fx, -st.cam.fy);
    drawFrameGrid(g, st);
    drawSheet(g, st, p);
    drawProgramme(g, st, p.inkColor);
    g.restore();

    drawAltitude(g, st, p);
    g.restore();
  }

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const dims = checkRgba(rgba, size, CARD_ID);
    return printOnGrid(rgba, dims, lastState);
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
      lastState = null;
      applied = false;
    },
  };
}

