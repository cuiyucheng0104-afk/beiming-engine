// Shared style-card contract helpers: param resolution, RGBA checks, 3-act timing, typography badges.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { clamp, easeInOutCubic, smoothstep } from './noise.mjs';

const TEXTUAL_TYPES = new Set(['string', 'text', 'color', 'asset']);

function deepClone(v) {
  if (Array.isArray(v)) return v.map(deepClone);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, val]) => [k, deepClone(val)]));
  }
  return v;
}

function badArg(message) {
  return Object.assign(new Error(message), { code: 'usage.bad-argument' });
}

/**
 * Validate and resolve card params against a card.params schema (or whole card object).
 * Rejects unknown keys, wrong types, non-finite numbers, and out-of-range values.
 */
export function resolveStyleParams(cardOrParams, given = {}) {
  const spec = cardOrParams?.params && typeof cardOrParams.params === 'object'
    ? cardOrParams.params
    : (cardOrParams ?? {});
  const cardLabel = cardOrParams?.id ?? 'style-card';
  if (given !== null && given !== undefined && (typeof given !== 'object' || Array.isArray(given))) {
    throw badArg(`${cardLabel}: params must be a plain object`);
  }
  const src = given ?? {};
  const unknown = Object.keys(src).filter((k) => !Object.hasOwn(spec, k));
  if (unknown.length) {
    throw badArg(`${cardLabel}: unknown parameter(s): ${unknown.join(', ')}`);
  }
  const out = {};
  for (const [name, p] of Object.entries(spec)) {
    const has = Object.hasOwn(src, name) && src[name] !== undefined;
    const v = has ? src[name] : p.default;
    if (p.type === 'number') {
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw badArg(`${cardLabel}: parameter ${name} must be a finite number`);
      }
    } else if (p.type === 'integer') {
      if (typeof v !== 'number' || !Number.isInteger(v)) {
        throw badArg(`${cardLabel}: parameter ${name} must be an integer`);
      }
    } else if (p.type === 'boolean') {
      if (typeof v !== 'boolean') {
        throw badArg(`${cardLabel}: parameter ${name} must be a boolean`);
      }
    } else if (TEXTUAL_TYPES.has(p.type)) {
      if (typeof v !== 'string') {
        throw badArg(`${cardLabel}: parameter ${name} must be a string`);
      }
      if (p.type === 'color' && v.trim().length === 0) {
        throw badArg(`${cardLabel}: color parameter ${name} cannot be empty`);
      }
    }
    if (Array.isArray(p.range) && (p.type === 'number' || p.type === 'integer')) {
      const [lo, hi] = p.range;
      if (v < lo || v > hi) {
        throw badArg(`${cardLabel}: parameter ${name}=${v} is outside [${lo}, ${hi}]`);
      }
    }
    out[name] = deepClone(v);
  }
  return out;
}

/** Validate an 8-bit RGBA pixel buffer and [width, height] pair. */
export function checkRgba(rgba, size, label = 'style-card') {
  if (!Array.isArray(size) || size.length !== 2) {
    throw new RangeError(`${label}: size must be [width, height]`);
  }
  const [w, h] = size;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) {
    throw new RangeError(`${label}: invalid dimensions [${w}, ${h}]`);
  }
  const expected = w * h * 4;
  if (!rgba || typeof rgba.length !== 'number' || rgba.length !== expected) {
    throw new RangeError(`${label}: expected ${expected} RGBA bytes for ${w}x${h}, got ${rgba?.length}`);
  }
  return [w, h];
}

/** Build standardized immutable metadata summary for a style card. */
export function buildStyleCardMeta(card, extras = {}) {
  return Object.freeze({
    id: card.id,
    version: card.version,
    kind: card.kind,
    title: card.title,
    provenance: card.provenance?.note ?? '',
    ...extras,
  });
}

/**
 * Standard 3-act choreography helper for 10.0s films:
 * Act 1 (setup): 0.0 - 3.3s
 * Act 2 (peak):  3.3 - 7.0s
 * Act 3 (hero):  7.0 - 10.0s
 */
export function stageOf(tSec, duration = 10) {
  const dur = Math.max(0.001, duration);
  const t = clamp(Number.isFinite(tSec) ? tSec : 0, 0, dur);
  const u = t / dur;
  const t1 = dur * 0.33;
  const t2 = dur * 0.70;
  let act;
  let name;
  let local;
  if (t < t1) {
    act = 1;
    name = 'setup';
    local = t / t1;
  } else if (t < t2) {
    act = 2;
    name = 'peak';
    local = (t - t1) / (t2 - t1);
  } else {
    act = 3;
    name = 'hero';
    local = (t - t2) / Math.max(0.001, dur - t2);
  }
  const trans = dur * 0.04;
  const act2In = smoothstep(t1 - trans, t1 + trans, t);
  const act3In = smoothstep(t2 - trans, t2 + trans, t);
  return {
    t,
    u,
    act,
    name,
    local: clamp(local, 0, 1),
    eased: easeInOutCubic(local),
    setupP: clamp(t / t1, 0, 1),
    peakP: clamp((t - t1) / (t2 - t1), 0, 1),
    heroP: clamp((t - t2) / Math.max(0.001, dur - t2), 0, 1),
    act1: 1 - act2In,
    act2: act2In * (1 - act3In),
    act3: act3In,
    titleAlpha: smoothstep(t2, t2 + dur * 0.08, t),
  };
}

/** Convert integer frame index + fps to normalized 10s timing bundle. */
export function frameToTime(frame, fps = 30, duration = 10) {
  const f = Number.isFinite(frame) ? frame : 0;
  const rate = Math.max(1, fps);
  const t = f / rate;
  const stage = stageOf(t, duration);
  return { frame: f, fps: rate, t, u: stage.u, stage };
}

/** Draw a crisp, non-overlapping bilingual/CJK title plaque with safe padding. */
export function drawCjkTitleBadge(ctx, size, opts = {}) {
  const [w, h] = size;
  const {
    title = '',
    subtitle = '',
    tag = '',
    fg = '#181818',
    bg = 'rgba(248, 245, 238, 0.90)',
    border = 'rgba(24, 24, 24, 0.25)',
    accent = '#c83e2b',
    x = Math.round(w * 0.05),
    y = Math.round(h * 0.77),
    alpha = 1,
    align = 'left',
  } = opts;
  if (alpha <= 0.01 || (!title && !subtitle)) return;
  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  const padX = Math.round(w * 0.02);
  const padY = Math.round(h * 0.018);
  const titlePx = Math.max(24, Math.round(h * 0.052));
  const subPx = Math.max(14, Math.round(h * 0.025));
  const tagPx = Math.max(12, Math.round(h * 0.02));
  const titleFont = `700 ${titlePx}px "NotoSansSC", sans-serif`;
  const subFont = `500 ${subPx}px "Barlow", "NotoSansSC", sans-serif`;
  const tagFont = `500 ${tagPx}px "Barlow", "NotoSansSC", sans-serif`;

  ctx.font = titleFont;
  const tw = title ? ctx.measureText(title).width : 0;
  ctx.font = subFont;
  const sw = subtitle ? ctx.measureText(subtitle).width : 0;
  ctx.font = tagFont;
  const gw = tag ? ctx.measureText(tag).width : 0;

  const contentW = Math.min(w * 0.86, Math.max(tw, sw, gw));
  const boxW = contentW + padX * 2 + 10;
  const boxH = padY * 2 + (tag ? tagPx + 8 : 0) + (title ? titlePx + 6 : 0) + (subtitle ? subPx + 4 : 0);
  const bx = align === 'right' ? w - x - boxW : align === 'center' ? (w - boxW) * 0.5 : x;
  const by = clamp(y, 16, h - boxH - 16);

  ctx.fillStyle = bg;
  ctx.fillRect(bx, by, boxW, boxH);
  ctx.strokeStyle = border;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(bx, by, boxW, boxH);
  ctx.fillStyle = accent;
  ctx.fillRect(bx, by, 5, boxH);

  let cy = by + padY;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  if (tag) {
    ctx.font = tagFont;
    ctx.fillStyle = accent;
    ctx.fillText(tag, bx + padX + 6, cy);
    cy += tagPx + 8;
  }
  if (title) {
    ctx.font = titleFont;
    ctx.fillStyle = fg;
    ctx.fillText(title, bx + padX + 6, cy);
    cy += titlePx + 6;
  }
  if (subtitle) {
    ctx.font = subFont;
    ctx.fillStyle = fg;
    ctx.globalAlpha = clamp(alpha * 0.82, 0, 1);
    ctx.fillText(subtitle, bx + padX + 6, cy);
  }
  ctx.restore();
}
