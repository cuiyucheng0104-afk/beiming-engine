// bm/phosphor-glyph-grid data evaluator: one integer-frame clock drives the typed log, the glyph flight that
// builds the character image, the push-in "zoom into a glyph", clear-screen redraw, status band and power cycle.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInCubic, easeInOutCubic, easeOutCubic, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'post.craft-style-phosphor-glyph-grid';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  phosphorColor: { type: 'color', unit: 'none', space: 'display', default: '#FFB13D', coupling: 'view-transform' },
  accentColor: { type: 'color', unit: 'none', space: 'display', default: '#8FD3FF', coupling: 'view-transform' },
  glow: { type: 'number', unit: 'none', range: [0.3, 1.6], default: 1, coupling: 'none' },
  scanline: { type: 'number', unit: 'none', range: [0, 0.85], default: 0.5, coupling: 'none' },
  curvature: { type: 'number', unit: 'none', range: [0, 0.12], default: 0.05, coupling: 'none' },
  afterglowSec: { type: 'number', unit: 's', range: [0.02, 0.4], default: 0.09, coupling: 'none' },
});

// Reference frame 1280x720. The three grids nest (8 | 16 | 64 px wide), so text, image and title share grid lines.
export const REF = Object.freeze({ w: 1280, h: 720 });
export const GRID = Object.freeze({
  grain: Object.freeze({ w: 8, h: 16, font: 's' }), // 160 cols: image grain, one font dot = one pixel
  text: Object.freeze({ w: 16, h: 32, font: 's' }), // 80 cols: terminal text, 2 px dots
  title: Object.freeze({ w: 64, h: 128, font: 'L' }), // 20 cols: title, large font with 4 px dots
  band: Object.freeze({ w: 20, h: 40, font: 's' }), // status band: one size above body text, never zoomed
  nested: Object.freeze({ w: 0.5, h: 1, font: 's' }), // the screen inside the eye glyph's counter (grain px)
});
export const LAYOUT = Object.freeze({ sceneBottom: 632, bandTop: 648, bandTextY: 656, bandCol0: 3 });

export const TIMING = Object.freeze({
  powerOn: [0, 0.42],
  formStart: 3.4,
  flight: 0.45,
  formSpan: 1.55,
  zoom: [6.25, 7.1],
  zoomMax: 90,
  clear: 7.75,
  redraw: 8.1,
  repaint: 0.3,
  powerOff: [9.55, 10],
  blinkPeriod: 0.5,
  blinkOn: 0.3,
});

/** Full-width (two-cell) glyphs: CJK ideographs. */
export function isWide(ch) {
  return ch.codePointAt(0) >= 0x2e80;
}

/** Advance of a string in grid cells. */
export function cellsOf(text) {
  let n = 0;
  for (const ch of text) n += isWide(ch) ? 2 : 1;
  return n;
}

function machine(text, t0, rate = 0.03) {
  return [...text].map((_, i) => t0 + i * rate);
}

function line(id, grid, row, col, text, keys, cursorFrom, font = GRID[grid]?.font ?? 's') {
  const chars = [...text];
  if (chars.length !== keys.length) throw new Error(`${CARD_ID}: script line ${id} has ${chars.length} chars, ${keys.length} keys`);
  return Object.freeze({ id, grid, row, col, text, keys: Object.freeze(keys), cursorFrom, font });
}

// The film: a night-shift sonar terminal off the river mouth hears something it cannot name.
// Machine output is fast and even, emphasis is one glyph per beat, the human types unevenly.
export const SCRIPT = Object.freeze({
  page1: Object.freeze([
    line('cmd', 'text', 1, 2, '% AI 识别', [0.46, 0.46, 0.8, 0.95, 1.22, 1.49, 1.63], 0.46),
    line('nav', 'text', 2, 2, '05:54 导航·吴淞口 23 km', machine('05:54 导航·吴淞口 23 km', 1.92), 1.86),
    line('scan', 'text', 3, 2, '05:54 识别中…', [...machine('05:54 ', 2.52), 2.8, 3.0, 3.2, 3.46], 2.46),
    line('fail', 'text', 4, 2, '05:55 未能识别', [...machine('05:55 ', 5.2), 5.38, 5.55, 5.72, 5.89], 5.14),
  ]),
  // Inside the eye glyph at full zoom: a smaller screen, in nested cells of 1/zoomMax size.
  nested: Object.freeze([
    line('n1', 'nested', 1, 1, '% 北冥', [7.08, 7.08, 7.24, 7.4], 7.08, 'L'),
    line('n2', 'nested', 3, 1, '06:00', machine('06:00', 7.5), 7.48),
  ]),
  page2: Object.freeze([
    line('title', 'title', 0, 1, '% 北冥', [8.2, 8.2, 8.48, 8.74], 8.2),
  ]),
  band: Object.freeze([
    Object.freeze({ from: 0.55, to: 5.3, words: Object.freeze([['识别中', 0.62]]), progress: true }),
    Object.freeze({ from: 5.3, to: 8.1, words: Object.freeze([['未能识别', 5.38], ['·', 5.95], ['距吴淞口', 6.05], ['23 KM', 6.32]]) }),
    Object.freeze({ from: 8.1, to: 99, words: Object.freeze([['已发送', 8.2], ['·', 8.5], ['06:00', 8.62]]) }),
  ]),
  bandLabel: ' AI ',
  bandPrompt: '%',
});

/** Every [font, string] the card can put on screen (selftest checks each glyph exists in that font's subset). */
export function scriptStrings() {
  const out = [];
  for (const l of [...SCRIPT.page1, ...SCRIPT.nested, ...SCRIPT.page2]) out.push([l.font, l.text]);
  for (const b of SCRIPT.band) for (const [w] of b.words) out.push(['s', w]);
  out.push(['s', SCRIPT.bandLabel], ['s', SCRIPT.bandPrompt], ['s', '0123456789%I·']);
  return out;
}

// Ink ladder measured from the dot-matrix font (lit dots per 8x16 cell): dots -> plain glyphs -> wide/bold glyphs.
export const DENSITY_LADDER = Object.freeze([
  Object.freeze({ min: 0.1, tier: 'dot', chars: '.', bold: false, energy: 0.36 }),
  Object.freeze({ min: 0.2, tier: 'dot', chars: '·', bold: false, energy: 0.4 }),
  Object.freeze({ min: 0.3, tier: 'dot', chars: ':', bold: false, energy: 0.44 }),
  Object.freeze({ min: 0.4, tier: 'normal', chars: 'I17', bold: false, energy: 0.5 }),
  Object.freeze({ min: 0.5, tier: 'normal', chars: 'A42', bold: false, energy: 0.55 }),
  Object.freeze({ min: 0.6, tier: 'normal', chars: '35km', bold: false, energy: 0.6 }),
  Object.freeze({ min: 0.7, tier: 'bold', chars: '69K', bold: true, energy: 0.68 }),
  Object.freeze({ min: 0.82, tier: 'bold', chars: 'M8', bold: true, energy: 0.74 }),
]);
const RIM_CHARS = 'M8K';

/** Pick a glyph for a brightness level; null means the cell stays empty (black). */
export function glyphForLevel(level, salt, { rim = false, far = 0 } = {}) {
  if (rim) {
    const ch = RIM_CHARS[Math.floor(salt * RIM_CHARS.length) % RIM_CHARS.length];
    return { ch, bold: far < 0.6, tier: 'rim', energy: 1.12 - 0.4 * far };
  }
  let step = null;
  for (const s of DENSITY_LADDER) if (level >= s.min) step = s;
  if (!step) return null;
  if (step.tier === 'bold' && far > 0.5) step = DENSITY_LADDER[5];
  const ch = step.chars[Math.floor(salt * step.chars.length) % step.chars.length];
  return { ch, bold: step.bold, tier: step.tier, energy: step.energy };
}

// ---- The character image: a giant whale-like fish (kun) rising past the hull, head near, tail far. ----
const FISH = Object.freeze({ nose: [450, 505], tail: [1090, 395], hMax: 118 });
const AX = (() => {
  const dx = FISH.tail[0] - FISH.nose[0];
  const dy = FISH.tail[1] - FISH.nose[1];
  const len = Math.hypot(dx, dy);
  const a = [dx / len, dy / len];
  return { len, a, n: [a[1], -a[0]] }; // n points dorsal (screen-up)
})();

function bodyHalf(u) {
  if (u < 0 || u > 1) return 0;
  if (u < 0.28) return FISH.hMax * Math.sqrt(Math.max(0, 1 - ((0.28 - u) / 0.28) ** 2));
  return FISH.hMax * (0.13 + 0.87 * Math.cos((Math.PI / 2) * ((u - 0.28) / 0.72)) ** 1.25);
}

function capsule(px, py, a, b, r0, r1) {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const s = clamp(((px - a[0]) * vx + (py - a[1]) * vy) / (vx * vx + vy * vy), 0, 1);
  const d = Math.hypot(px - (a[0] + vx * s), py - (a[1] + vy * s));
  return d < r0 + (r1 - r0) * s;
}

function along(u, v) {
  return [FISH.nose[0] + AX.a[0] * u * AX.len + AX.n[0] * v, FISH.nose[1] + AX.a[1] * u * AX.len + AX.n[1] * v];
}

const TAIL = along(1, 0);
const FLUKE_UP = along(1.15, 96);
const FLUKE_DOWN = along(1.15, -88);
const FIN0 = along(0.3, -0.55 * FISH.hMax);
const FIN1 = [FIN0[0] + AX.a[0] * 90 - AX.n[0] * 85, FIN0[1] + AX.a[1] * 90 - AX.n[1] * 85];
const DORSAL0 = along(0.62, bodyHalf(0.62) * 0.8);
const DORSAL1 = along(0.7, bodyHalf(0.62) * 0.8 + 42);
export const EYE_CELL = Object.freeze({ col: 65, row: 29 });

function sampleFish(x, y) {
  const dx = x - FISH.nose[0];
  const dy = y - FISH.nose[1];
  const u = (dx * AX.a[0] + dy * AX.a[1]) / AX.len;
  const v = dx * AX.n[0] + dy * AX.n[1];
  const h = bodyHalf(u);
  const hu = h * 0.82;
  const hl = h;
  if (u >= 0 && u <= 1 && v < hu && v > -hl) {
    const nvRaw = v > 0 ? v / hu : v / hl;
    const capT = u < 0.28 ? (0.28 - u) / 0.28 : 0;
    const nu = -capT * 0.85;
    const k = Math.sqrt(Math.max(0, 1 - nu * nu));
    const nv = nvRaw * k;
    const nz = Math.sqrt(Math.max(0, 1 - nvRaw * nvRaw)) * k;
    const lit = Math.max(0, -0.45 * nu + 0.7 * nv + 0.55 * nz);
    const mouthV = -FISH.hMax * (0.16 + 0.14 * clamp(u / 0.2, 0, 1));
    const groove = (u > 0.01 && u < 0.21 && Math.abs(v - mouthV) < 7)
      || (u > 0.06 && u < 0.42 && v < -0.45 * hl && (Math.abs(v + hl - 22) < 5 || Math.abs(v + hl - 46) < 5));
    return { inside: true, u, shade: 0.1 + 0.74 * lit, groove };
  }
  if (capsule(x, y, TAIL, FLUKE_UP, 17, 4) || capsule(x, y, TAIL, FLUKE_DOWN, 17, 4)) return { inside: true, u: Math.max(u, 1), shade: 0.55, groove: false };
  if (capsule(x, y, FIN0, FIN1, 20, 5)) return { inside: true, u, shade: 0.42, groove: false };
  if (capsule(x, y, DORSAL0, DORSAL1, 12, 3)) return { inside: true, u, shade: 0.62, groove: false };
  return { inside: false, u, shade: 0, groove: false };
}

let fishMemo = null;
/** Static cell list of the character image (grain grid). Pure and memoized; independent of params. */
export function fishCells() {
  if (fishMemo) return fishMemo;
  const { w: gw, h: gh } = GRID.grain;
  const cols = REF.w / gw;
  const rows = Math.floor(LAYOUT.sceneBottom / gh);
  const inside = new Map();
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const s = sampleFish(c * gw + gw / 2, r * gh + gh / 2);
      if (s.inside) inside.set(r * cols + c, s);
    }
  }
  const out = [];
  for (const [key, s] of inside) {
    const c = key % cols;
    const r = (key - c) / cols;
    const isEye = c === EYE_CELL.col && r === EYE_CELL.row;
    if (!isEye && Math.abs(r - EYE_CELL.row) <= 1 && Math.abs(c - EYE_CELL.col) <= 1) continue; // dark socket around the eye
    let rim = false;
    for (let dr = -1; dr <= 1 && !rim; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if ((dr || dc) && !inside.has((r + dr) * cols + c + dc)) { rim = true; break; }
      }
    }
    const far = smoothstep(0.45, 1.15, s.u);
    const salt = hash2d(c, r, 31);
    const order = clamp(0.82 * clamp(s.u, 0, 1.2) / 1.2 + 0.18 * hash2d(c, r, 5), 0, 1);
    let g;
    if (isEye) {
      g = { ch: '0', bold: false, tier: 'eye', energy: 0.95 };
    } else if (s.groove && !rim) {
      g = { ch: '.', bold: false, tier: 'dot', energy: 0.26 };
    } else {
      if (hash2d(c, r, 17) < (rim ? 0.3 : 0.6) * far * far) continue; // far side: thinner and sparser
      const level = s.shade * (1 - 0.38 * far) + 0.05 * (1 - far) + (hash2d(c, r, 23) - 0.5) * 0.08;
      g = glyphForLevel(level, salt, { rim, far });
      if (!g) continue;
    }
    out.push(Object.freeze({ col: c, row: r, ...g, cold: isEye, rim, far, order }));
  }
  out.sort((a, b) => a.row - b.row || a.col - b.col);
  fishMemo = Object.freeze(out);
  return fishMemo;
}

let starMemo = null;
/** A few isolated far-field specks: they only tell the viewer the space is large. */
export function starCells() {
  if (starMemo) return starMemo;
  const near = new Set();
  for (const f of fishCells()) {
    for (let dr = -2; dr <= 2; dr++) for (let dc = -4; dc <= 4; dc++) near.add(`${f.col + dc},${f.row + dr}`);
  }
  const out = [];
  for (let k = 0; k < 4000 && out.length < 40; k++) {
    const col = 1 + Math.floor(hash1d(k, 101) * 157);
    const row = 1 + Math.floor(hash1d(k, 202) * 37);
    if (near.has(`${col},${row}`) || (col < 66 && row < 13)) continue;
    if (out.some((s) => Math.abs(s.col - col) < 4 && Math.abs(s.row - row) < 2)) continue;
    const ch = '.·.·:'[Math.floor(hash1d(k, 303) * 5)];
    out.push(Object.freeze({ col, row, ch, energy: 0.22 + 0.25 * hash1d(k, 404) }));
  }
  starMemo = Object.freeze(out);
  return starMemo;
}

/** Where a fish glyph is at time t during the "words become image" flight (null before it is emitted). */
export function flightOf(cell, t) {
  const land = TIMING.formStart + TIMING.flight + cell.order * TIMING.formSpan;
  const start = land - TIMING.flight;
  if (t < start) return null;
  const tx = cell.col * GRID.grain.w;
  const ty = cell.row * GRID.grain.h;
  if (t >= land) return { landed: true, x: tx, y: ty, flash: Math.exp(-(t - land) / 0.07), land };
  // Staggered emission points spread over the log block, so paths never pile into one bright band.
  const ox = 40 + hash2d(cell.col, cell.row, 11) * 340;
  const oy = 40 + hash2d(cell.col, cell.row, 12) * 86;
  const arc = (hash2d(cell.col, cell.row, 13) - 0.5) * 140;
  const at = (tt) => {
    const e = easeInOutCubic(clamp((tt - start) / TIMING.flight, 0, 1));
    const bend = Math.sin(Math.PI * e) * arc;
    return [ox + (tx - ox) * e - 0.17 * bend, oy + (ty - oy) * e + bend];
  };
  return { landed: false, x: at(t)[0], y: at(t)[1], ghosts: [at(t - 0.035), at(t - 0.07)], land };
}

function typed(l, t) {
  let shown = 0;
  while (shown < l.keys.length && l.keys[shown] <= t) shown++;
  return { id: l.id, grid: l.grid, font: l.font, row: l.row, col: l.col, text: l.text, shown, lastKey: shown ? l.keys[shown - 1] : null };
}

function cursorFor(lines, t, tau) {
  let best = null;
  for (const l of lines) if (l.cursorFrom <= t && (!best || l.cursorFrom >= best.cursorFrom)) best = l;
  if (!best) return null;
  const tl = typed(best, t);
  const col = best.col + cellsOf([...best.text].slice(0, tl.shown).join(''));
  const phase = ((t % TIMING.blinkPeriod) + TIMING.blinkPeriod) % TIMING.blinkPeriod;
  const busy = tl.lastKey !== null && t - tl.lastKey < 0.35;
  // Fixed blink beat; the off half decays with the phosphor afterglow instead of snapping to black.
  const level = busy || phase < TIMING.blinkOn ? 1 : Math.exp(-(phase - TIMING.blinkOn) / tau);
  return { grid: best.grid, row: best.row, col, level: Number(level.toFixed(4)) };
}

function powerState(t) {
  const [on0, on1] = TIMING.powerOn;
  const [off0] = TIMING.powerOff;
  if (t >= on1 && t < off0) return { sx: 1, sy: 1, boost: 1, line: 0, dot: 0 };
  if (t < on1) {
    if (t < on0 + 0.1) return { sx: 0, sy: 0, boost: 1, line: 0, dot: easeOutCubic(clamp(t / 0.1, 0, 1)) };
    if (t < on0 + 0.2) return { sx: easeOutCubic((t - 0.1) / 0.1), sy: 0, boost: 1, line: 1, dot: 0 };
    const sy = easeOutCubic((t - 0.2) / (on1 - 0.2));
    return { sx: 1, sy, boost: 1 + 0.6 * (1 - sy), line: 1 - sy, dot: 0 };
  }
  if (t < off0 + 0.2) {
    const sy = 1 - easeInCubic((t - off0) / 0.2);
    return { sx: 1, sy, boost: 1 + 0.9 * (1 - sy), line: 1 - sy, dot: 0 };
  }
  if (t < off0 + 0.33) return { sx: 1 - easeInCubic((t - off0 - 0.2) / 0.13), sy: 0, boost: 1.9, line: 1, dot: 0 };
  return { sx: 0, sy: 0, boost: 1, line: 0, dot: Math.exp(-(t - off0 - 0.33) / 0.05) };
}

function zoomAt(t) {
  const [z0, z1] = TIMING.zoom;
  if (t >= TIMING.redraw) return 1;
  if (t <= z0) return 1;
  if (t >= z1) return TIMING.zoomMax;
  return TIMING.zoomMax ** easeInOutCubic((t - z0) / (z1 - z0));
}

function bandState(t, tau) {
  const phases = [];
  for (const b of SCRIPT.band) {
    if (t < b.from) continue;
    const fade = t < b.to ? 1 : Math.exp(-(t - b.to) / tau);
    if (fade < 0.02) continue;
    const words = b.words.filter(([, at]) => at <= t).map(([w, at]) => ({ text: w, at }));
    let progress = null;
    if (b.progress && t >= 0.7) {
      progress = 0.92 * easeOutCubic(clamp((t - 0.7) / 2.7, 0, 1)) + 0.07 * smoothstep(3.4, 5.1, t);
      progress = Number(progress.toFixed(4));
    }
    phases.push({ from: b.from, fade: Number(fade.toFixed(4)), words, progress });
  }
  return { label: SCRIPT.bandLabel, prompt: SCRIPT.bandPrompt, phases };
}

/** Deterministic per-frame state; any frame can be evaluated alone and out of order. */
export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = timing.t;
  const tau = params.afterglowSec;
  const page1Fade = t < TIMING.clear ? 1 : Math.exp(-(t - TIMING.clear) / tau);
  // Push-in target: the centre of the eye glyph's counter ("0" dot rows 4-9), where the nested screen lives.
  const eye = { x: EYE_CELL.col * GRID.grain.w + GRID.grain.w / 2, y: EYE_CELL.row * GRID.grain.h + 7 };
  const z = zoomAt(t);
  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      actName: timing.stage.name,
      params,
      power: powerState(t),
      zoom: { z: Number(z.toFixed(5)), ex: eye.x, ey: eye.y },
      // Clear-and-redraw: the old page decays on afterglow, the screen is blank, then the new page is drawn.
      page1: page1Fade > 0.004 && t < TIMING.redraw
        ? {
            fade: Number(page1Fade.toFixed(5)),
            lines: SCRIPT.page1.map((l) => typed(l, t)).filter((l) => l.shown > 0),
            cursor: t < TIMING.clear ? cursorFor(SCRIPT.page1, t, tau) : null,
            nested: z > 8 && t < TIMING.clear + 0.5
              ? { lines: SCRIPT.nested.map((l) => typed(l, t)).filter((l) => l.shown > 0), cursor: cursorFor(SCRIPT.nested, t, tau) }
              : null,
            form: t >= TIMING.formStart,
          }
        : null,
      page2: t >= TIMING.redraw
        ? { lines: SCRIPT.page2.map((l) => typed(l, t)).filter((l) => l.shown > 0), cursor: cursorFor(SCRIPT.page2, t, tau), repaintFrom: TIMING.redraw }
        : null,
      band: t >= SCRIPT.band[0].from ? bandState(t, tau) : null,
      flicker: Number((0.011 * Math.sin(t * Math.PI * 2 * 5.3) + 0.014 * (hash1d(f, 77) - 0.5)).toFixed(5)),
    },
  };
}
