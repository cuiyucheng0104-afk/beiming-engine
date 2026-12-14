// 来源：本文件参考 肖雄 sy-style-100 固定快照里 20-blueprint 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/20-blueprint/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/navy-draft-callout comp implementation:
// 10s pure-code film "远洋导航镜 · 深蓝制图标注" (exploded navy blueprint -> mechanical assembly -> scanline reveal into dark studio product)
// + pure-JS pixel shader for blueprint edge-drafting & scanline studio conversion.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4, projectPerspective, vec3 } from '../../_style-lib/math3d.mjs';
import { clamp, easeOutCubic, fbm2d, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { mixRgb, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

// Strict glyph subsets present in repo fonts/*.woff2 (zero fallback to system fonts).
export const NOTO_ALLOWED = ' %0123456789:AIkm·…中乐书分别发口吴品回复奇导已念截提有未样概止洋淞片牌眼短聘能航识距还远送醒钟镜';
export const BARLOW_ALLOWED = ' %.0123456789:AIKMkm·…';

// All text rendered via repo subset fonts (verified in selftest against NOTO_ALLOWED / BARLOW_ALLOWED).
export const CALLOUT_LABELS = Object.freeze(['远镜片', '截口', '航钟', '回导', '分距', '识牌']);
export const SHEET_TITLE_ZH = '远洋导航镜 · 04';
export const HERO_TITLE_LINES = Object.freeze(['远洋镜', '导航钟']);

// Technical single-stroke ISO-3098 vector glyphs in unit cell [0..0.64] x [0..1] (y down).
const STROKE_GLYPHS = Object.freeze({
  A: [[[0.04, 1], [0.32, 0], [0.60, 1]], [[0.14, 0.66], [0.50, 0.66]]],
  B: [[[0.08, 1], [0.08, 0], [0.42, 0], [0.54, 0.12], [0.54, 0.36], [0.42, 0.48], [0.08, 0.48]], [[0.42, 0.48], [0.56, 0.60], [0.56, 0.86], [0.44, 1], [0.08, 1]]],
  C: [[[0.56, 0.20], [0.44, 0.02], [0.20, 0.02], [0.08, 0.18], [0.08, 0.82], [0.20, 0.98], [0.44, 0.98], [0.56, 0.80]]],
  D: [[[0.08, 1], [0.08, 0], [0.36, 0], [0.54, 0.18], [0.54, 0.82], [0.36, 1], [0.08, 1]]],
  E: [[[0.54, 0], [0.08, 0], [0.08, 1], [0.54, 1]], [[0.08, 0.48], [0.44, 0.48]]],
  F: [[[0.54, 0], [0.08, 0], [0.08, 1]], [[0.08, 0.48], [0.44, 0.48]]],
  G: [[[0.56, 0.18], [0.44, 0.02], [0.20, 0.02], [0.08, 0.18], [0.08, 0.82], [0.20, 0.98], [0.46, 0.98], [0.56, 0.84], [0.56, 0.54], [0.34, 0.54]]],
  H: [[[0.08, 0], [0.08, 1]], [[0.56, 0], [0.56, 1]], [[0.08, 0.48], [0.56, 0.48]]],
  I: [[[0.18, 0], [0.46, 0]], [[0.32, 0], [0.32, 1]], [[0.18, 1], [0.46, 1]]],
  J: [[[0.48, 0], [0.48, 0.82], [0.36, 0.98], [0.18, 0.98], [0.08, 0.84]]],
  K: [[[0.08, 0], [0.08, 1]], [[0.56, 0], [0.08, 0.54]], [[0.24, 0.36], [0.58, 1]]],
  L: [[[0.08, 0], [0.08, 1], [0.54, 1]]],
  M: [[[0.06, 1], [0.06, 0], [0.32, 0.56], [0.58, 0], [0.58, 1]]],
  N: [[[0.08, 1], [0.08, 0], [0.56, 1], [0.56, 0]]],
  O: [[[0.20, 0.02], [0.44, 0.02], [0.56, 0.18], [0.56, 0.82], [0.44, 0.98], [0.20, 0.98], [0.08, 0.82], [0.08, 0.18], [0.20, 0.02]]],
  P: [[[0.08, 1], [0.08, 0], [0.44, 0], [0.56, 0.14], [0.56, 0.40], [0.44, 0.54], [0.08, 0.54]]],
  R: [[[0.08, 1], [0.08, 0], [0.44, 0], [0.56, 0.14], [0.56, 0.38], [0.44, 0.52], [0.08, 0.52]], [[0.34, 0.52], [0.56, 1]]],
  S: [[[0.54, 0.16], [0.42, 0.02], [0.18, 0.02], [0.08, 0.16], [0.08, 0.36], [0.20, 0.46], [0.44, 0.54], [0.56, 0.66], [0.56, 0.84], [0.44, 0.98], [0.18, 0.98], [0.06, 0.84]]],
  T: [[[0.04, 0], [0.60, 0]], [[0.32, 0], [0.32, 1]]],
  U: [[[0.08, 0], [0.08, 0.82], [0.20, 0.98], [0.44, 0.98], [0.56, 0.82], [0.56, 0]]],
  V: [[[0.06, 0], [0.32, 1], [0.58, 0]]],
  W: [[[0.04, 0], [0.18, 1], [0.32, 0.42], [0.46, 1], [0.60, 0]]],
  X: [[[0.08, 0], [0.56, 1]], [[0.56, 0], [0.08, 1]]],
  Y: [[[0.06, 0], [0.32, 0.50], [0.58, 0]], [[0.32, 0.50], [0.32, 1]]],
  Z: [[[0.08, 0], [0.56, 0], [0.08, 1], [0.56, 1]]],
  '0': [[[0.20, 0.02], [0.44, 0.02], [0.56, 0.18], [0.56, 0.82], [0.44, 0.98], [0.20, 0.98], [0.08, 0.82], [0.08, 0.18], [0.20, 0.02]], [[0.14, 0.80], [0.50, 0.20]]],
  '1': [[[0.18, 0.22], [0.34, 0], [0.34, 1]], [[0.16, 1], [0.52, 1]]],
  '2': [[[0.08, 0.20], [0.20, 0.02], [0.44, 0.02], [0.56, 0.18], [0.56, 0.36], [0.08, 1], [0.56, 1]]],
  '3': [[[0.08, 0.16], [0.20, 0.02], [0.44, 0.02], [0.56, 0.16], [0.56, 0.36], [0.42, 0.48], [0.24, 0.48]], [[0.42, 0.48], [0.56, 0.62], [0.56, 0.84], [0.44, 0.98], [0.18, 0.98], [0.08, 0.84]]],
  '4': [[[0.46, 1], [0.46, 0], [0.06, 0.68], [0.58, 0.68]]],
  '5': [[[0.54, 0], [0.12, 0], [0.08, 0.44], [0.42, 0.44], [0.56, 0.58], [0.56, 0.84], [0.44, 0.98], [0.18, 0.98], [0.06, 0.84]]],
  '6': [[[0.52, 0.12], [0.40, 0.02], [0.20, 0.02], [0.08, 0.20], [0.08, 0.82], [0.20, 0.98], [0.44, 0.98], [0.56, 0.82], [0.56, 0.58], [0.44, 0.44], [0.08, 0.44]]],
  '7': [[[0.08, 0], [0.56, 0], [0.24, 1]]],
  '8': [[[0.20, 0.48], [0.08, 0.36], [0.08, 0.16], [0.20, 0.02], [0.44, 0.02], [0.56, 0.16], [0.56, 0.36], [0.44, 0.48], [0.20, 0.48], [0.08, 0.62], [0.08, 0.84], [0.20, 0.98], [0.44, 0.98], [0.56, 0.84], [0.56, 0.62], [0.44, 0.48]]],
  '9': [[[0.56, 0.54], [0.20, 0.54], [0.08, 0.40], [0.08, 0.16], [0.20, 0.02], [0.44, 0.02], [0.56, 0.18], [0.56, 0.80], [0.44, 0.98], [0.18, 0.98], [0.08, 0.88]]],
  'Ø': [[[0.20, 0.10], [0.44, 0.10], [0.56, 0.26], [0.56, 0.74], [0.44, 0.90], [0.20, 0.90], [0.08, 0.74], [0.08, 0.26], [0.20, 0.10]], [[0.06, 0.98], [0.58, 0.02]]],
  '.': [[[0.28, 0.92], [0.34, 0.92], [0.34, 0.98], [0.28, 0.98], [0.28, 0.92]]],
  ':': [[[0.28, 0.28], [0.34, 0.28], [0.34, 0.34], [0.28, 0.34], [0.28, 0.28]], [[0.28, 0.72], [0.34, 0.72], [0.34, 0.78], [0.28, 0.78], [0.28, 0.72]]],
  '-': [[[0.10, 0.50], [0.54, 0.50]]],
  '/': [[[0.10, 1], [0.54, 0]]],
  '·': [[[0.28, 0.46], [0.36, 0.46], [0.36, 0.54], [0.28, 0.54], [0.28, 0.46]]],
  ' ': [],
});

function measureDraftText(text, size, tracking = 0.22) {
  const step = size * (0.64 + tracking);
  return Math.max(0, text.length * step - size * tracking);
}

function drawDraftText(ctx, text, x, y, size, opts = {}) {
  const {
    color = '#eaf3ff',
    lineWidth = Math.max(1.0, size * 0.105),
    align = 'left',
    baseline = 'middle',
    tracking = 0.22,
  } = opts;
  const str = String(text).toUpperCase();
  const totalW = measureDraftText(str, size, tracking);
  let ox = x;
  if (align === 'center') ox = x - totalW * 0.5;
  else if (align === 'right') ox = x - totalW;
  let oy = y;
  if (baseline === 'middle') oy = y - size * 0.5;
  else if (baseline === 'bottom') oy = y - size;

  const step = size * (0.64 + tracking);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let i = 0; i < str.length; i++) {
    const strokes = STROKE_GLYPHS[str[i]];
    if (strokes) {
      const gx = ox + i * step;
      for (let s = 0; s < strokes.length; s++) {
        const pts = strokes[s];
        if (pts.length < 2) continue;
        ctx.moveTo(gx + pts[0][0] * size, oy + pts[0][1] * size);
        for (let k = 1; k < pts.length; k++) {
          ctx.lineTo(gx + pts[k][0] * size, oy + pts[k][1] * size);
        }
      }
    }
  }
  ctx.stroke();
  ctx.restore();
}

function drawSpacedNoto(ctx, text, x, y, px, weight, color, trackingEm = 0.16, align = 'left') {
  ctx.save();
  ctx.font = `${weight} ${px}px "NotoSansSC"`;
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const chars = [...text];
  const gap = px * trackingEm;
  const widths = chars.map((c) => ctx.measureText(c).width);
  const total = widths.reduce((a, b) => a + b, 0) + gap * Math.max(0, chars.length - 1);
  let cx = align === 'right' ? x - total : align === 'center' ? x - total * 0.5 : x;
  for (let i = 0; i < chars.length; i++) {
    ctx.fillText(chars[i], cx, y);
    cx += widths[i] + gap;
  }
  ctx.restore();
}

function rgbStr(c) {
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function rgbaStr(c, a) {
  return `rgba(${c[0]},${c[1]},${c[2]},${clamp(a, 0, 1).toFixed(3)})`;
}

// ---------- Studio Lighting Environment (Analytic Softbox Reflections) ----------

const KEY_DIR = vec3.norm([-0.68, 0.56, 0.48]);
const RIM_DIR = vec3.norm([0.84, 0.28, -0.44]);
const TOP_DIR = vec3.norm([0.08, 0.96, -0.26]);

function makeLightBasis(dir, upHint) {
  const u = vec3.norm(vec3.cross(upHint, dir));
  const v = vec3.cross(dir, u);
  return { d: dir, u, v };
}

const KEY_BASIS = makeLightBasis(KEY_DIR, [0, 1, 0]);
const RIM_BASIS = makeLightBasis(RIM_DIR, [0, 1, 0]);
const TOP_BASIS = makeLightBasis(TOP_DIR, [0, 0, 1]);

function rectLight(rx, ry, rz, basis, hsX, hsY, soft) {
  const czDot = rx * basis.d[0] + ry * basis.d[1] + rz * basis.d[2];
  if (czDot <= 0.02) return 0;
  const qx = Math.abs((rx * basis.u[0] + ry * basis.u[1] + rz * basis.u[2]) / czDot);
  const qy = Math.abs((rx * basis.v[0] + ry * basis.v[1] + rz * basis.v[2]) / czDot);
  return smoothstep(hsX + soft, hsX - soft, qx) * smoothstep(hsY + soft, hsY - soft, qy);
}

function sampleStudioEnv(rx, ry, rz, sweepAngle, sweepStrength) {
  const sky = smoothstep(-0.35, 0.85, ry);
  let r = lerp(0.010, 0.032, sky);
  let g = lerp(0.011, 0.035, sky);
  let b = lerp(0.015, 0.044, sky);

  // Key warm-white softbox (upper-left)
  const k = rectLight(rx, ry, rz, KEY_BASIS, 0.34, 0.52, 0.14);
  r += 3.25 * k;
  g += 3.16 * k;
  b += 3.04 * k;

  // Crisp right vertical rim strip light (cool steel-blue)
  const rim = rectLight(rx, ry, rz, RIM_BASIS, 0.055, 0.76, 0.045);
  r += 1.75 * rim;
  g += 2.10 * rim;
  b += 2.65 * rim;

  // Overhead soft diffuser
  const top = rectLight(rx, ry, rz, TOP_BASIS, 0.58, 0.25, 0.18);
  r += 1.35 * top;
  g += 1.24 * top;
  b += 1.12 * top;

  // Dynamic Act 3 vertical specular sweep bar
  if (sweepStrength > 0.02) {
    const sx = Math.sin(sweepAngle), sy = 0.20, sz = Math.cos(sweepAngle);
    const slen = Math.hypot(sx, sy, sz);
    const sd = [sx / slen, sy / slen, sz / slen];
    const swBasis = makeLightBasis(sd, [0, 1, 0]);
    const sw = rectLight(rx, ry, rz, swBasis, 0.032, 0.96, 0.028);
    r += sweepStrength * sw * 0.96;
    g += sweepStrength * sw * 1.01;
    b += sweepStrength * sw * 1.08;
  }
  return [r, g, b];
}

function acesToneChannel(x) {
  const v = Math.max(0, x);
  const m = (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14);
  return Math.round(clamp(Math.pow(clamp(m, 0, 1), 1 / 2.2), 0, 1) * 255);
}

function shadeStudioPoint(matType, worldPos, worldNormal, camEye, st, extra = {}) {
  const V = vec3.norm(vec3.sub(camEye, worldPos));
  const N = vec3.norm(worldNormal);
  const ndv = clamp(vec3.dot(N, V), 0.001, 1);
  const rx = 2 * ndv * N[0] - V[0];
  const ry = 2 * ndv * N[1] - V[1];
  const rz = 2 * ndv * N[2] - V[2];
  const env = sampleStudioEnv(rx, ry, rz, st.sweepAngle, st.sweepStrength);
  const ndl = clamp(vec3.dot(N, KEY_DIR), 0, 1);
  const fresnel = Math.pow(1 - ndv, 4.4);
  const ao = clamp(0.42 + 0.58 * smoothstep(-0.78, 1.80, worldPos[1]) + (extra.isRim ? 0.14 : 0), 0.34, 1.0);

  let r, g, b;

  if (matType === 'fresnel-glass') {
    // Deep smoked optical Fresnel glass: continuous curved softbox reflection with subtle precision prism grooves
    const prism = extra.prismMod ?? 1.0;
    const specScale = (0.30 + 0.70 * fresnel) * prism;
    const subtleCore = st.beaconGlow * Math.exp(-Math.pow((worldPos[1] - 1.72) / 0.30, 2)) * (0.16 + 0.40 * ndv);
    r = env[0] * specScale * 0.72 + 0.014 * ndl + subtleCore * 0.05;
    g = env[1] * specScale * 0.76 + 0.017 * ndl + subtleCore * 0.13;
    b = env[2] * specScale * 0.84 + 0.023 * ndl + subtleCore * 0.24;
    if (extra.prismEdge) {
      r += 0.010 * (0.3 + ndl) + env[0] * 0.06;
      g += 0.013 * (0.3 + ndl) + env[1] * 0.07;
      b += 0.018 * (0.3 + ndl) + env[2] * 0.09;
    }
  } else if (matType === 'chrome') {
    // High-contrast mirror chrome rings, aperture collar & central pedestal stem
    const refl = (0.98 + 0.14 * fresnel) * (0.52 + 0.48 * ao);
    r = env[0] * refl * 1.12 + 0.08 * ndl;
    g = env[1] * refl * 1.15 + 0.085 * ndl;
    b = env[2] * refl * 1.22 + 0.095 * ndl;
  } else if (matType === 'matte-body') {
    // Soft-touch dark matte charcoal anodized barrel
    const diff = ndl * 1.75 + 0.20 * ao;
    const spec = (0.025 + 0.34 * fresnel) * 0.55;
    r = 0.021 * diff + env[0] * spec * 0.85;
    g = 0.024 * diff + env[1] * spec * 0.90;
    b = 0.029 * diff + env[2] * spec * 1.00;
  } else if (matType === 'brushed-plate') {
    // Brushed satin silver-steel sighting bezel
    const brush = 0.88 + 0.12 * Math.sin(worldPos[0] * 170 + worldPos[1] * 18);
    r = env[0] * 0.66 * brush + 0.15 * ndl + 0.04;
    g = env[1] * 0.69 * brush + 0.16 * ndl + 0.045;
    b = env[2] * 0.74 * brush + 0.17 * ndl + 0.052;
  } else if (matType === 'knurled') {
    const kn = 0.76 + 0.24 * (extra.knurl ?? 0);
    const spec = lerp(0.055, 0.50, fresnel) * 0.50;
    r = 0.032 * (ndl * 1.9 + 0.28 * ao) * kn + env[0] * spec * kn;
    g = 0.036 * (ndl * 1.9 + 0.28 * ao) * kn + env[1] * spec * kn;
    b = 0.043 * (ndl * 1.9 + 0.28 * ao) * kn + env[2] * spec * kn;
  } else {
    // Satin dark cast gunmetal: crown dome, gimbal yoke, weighted base
    const spec = lerp(0.045, 0.48, fresnel) * 0.46;
    const diff = ndl * 1.85 + 0.25 * ao;
    r = 0.024 * diff + env[0] * spec * 0.88;
    g = 0.027 * diff + env[1] * spec * 0.92;
    b = 0.033 * diff + env[2] * spec * 1.02;
  }

  return [acesToneChannel(r), acesToneChannel(g), acesToneChannel(b)];
}

// ---------- Unified 3D Geometry Descriptions (Lathes + Boxes + Knurled Wheels) ----------

function buildLatheTopology(profile, segs, partId, matType, opts = {}) {
  const {
    creaseRings = new Set(),
    detailRings = new Set(),
    capTop = false,
    capBottom = false,
    axis = 'y',
    offset = [0, 0, 0],
    knurlFreq = 0,
    smoothStudio = axis === 'y',
  } = opts;
  const rings = profile.length;
  const verts = [];
  const faces = [];
  const edgeMap = new Map();

  const pushVert = (r, h, ang) => {
    const ca = Math.cos(ang), sa = Math.sin(ang);
    if (axis === 'x') return [h + offset[0], r * ca + offset[1], r * sa + offset[2]];
    return [r * ca + offset[0], h + offset[1], r * sa + offset[2]];
  };

  for (let ri = 0; ri < rings; ri++) {
    const [r, h] = profile[ri];
    for (let si = 0; si < segs; si++) {
      verts.push(pushVert(r, h, (si / segs) * TAU));
    }
  }

  const addEdge = (a, b, fi, kind) => {
    const lo = a < b ? a : b, hi = a < b ? b : a;
    const key = `${lo}:${hi}`;
    let e = edgeMap.get(key);
    if (!e) {
      e = { a: lo, b: hi, faces: [fi], kind };
      edgeMap.set(key, e);
    } else {
      e.faces.push(fi);
      if (kind === 'crease' || (kind === 'detail' && e.kind === 'smooth')) e.kind = kind;
    }
  };

  for (let ri = 0; ri < rings - 1; ri++) {
    const isCreaseTop = creaseRings.has(ri);
    const isCreaseBot = creaseRings.has(ri + 1);
    const isDetailTop = detailRings.has(ri);
    const isDetailBot = detailRings.has(ri + 1);
    for (let si = 0; si < segs; si++) {
      const sn = (si + 1) % segs;
      const a = ri * segs + si, b = ri * segs + sn;
      const c = (ri + 1) * segs + sn, d = (ri + 1) * segs + si;
      const fi = faces.length;
      const angMid = ((si + 0.5) / segs) * TAU;
      const quad = axis === 'x' ? [a, b, c, d] : [a, d, c, b];
      faces.push({
        idx: quad,
        matType,
        partId,
        isRim: Math.abs(profile[ri + 1][1] - profile[ri][1]) < 0.015,
        knurl: knurlFreq > 0 ? Math.sin(angMid * knurlFreq) : 0,
      });
      addEdge(a, b, fi, isCreaseTop ? 'crease' : isDetailTop ? 'detail' : 'smooth');
      addEdge(d, c, fi, isCreaseBot ? 'crease' : isDetailBot ? 'detail' : 'smooth');
      addEdge(a, d, fi, knurlFreq > 0 && si % 2 === 0 ? 'detail' : 'smooth');
      addEdge(b, c, fi, 'smooth');
    }
  }

  if (capBottom && profile[0][0] > 0.005) {
    const cIdx = verts.length;
    verts.push(axis === 'x' ? [profile[0][1] + offset[0], offset[1], offset[2]] : [offset[0], profile[0][1] + offset[1], offset[2]]);
    for (let si = 0; si < segs; si++) {
      const sn = (si + 1) % segs;
      const fi = faces.length;
      faces.push({ idx: axis === 'x' ? [cIdx, sn, si] : [cIdx, si, sn], matType, partId, isRim: true, knurl: 0 });
      addEdge(si, sn, fi, 'crease');
    }
  }
  if (capTop && profile[rings - 1][0] > 0.005) {
    const cIdx = verts.length;
    const last = rings - 1;
    verts.push(axis === 'x' ? [profile[last][1] + offset[0], offset[1], offset[2]] : [offset[0], profile[last][1] + offset[1], offset[2]]);
    for (let si = 0; si < segs; si++) {
      const sn = (si + 1) % segs;
      const a = last * segs + si, b = last * segs + sn;
      const fi = faces.length;
      faces.push({ idx: axis === 'x' ? [cIdx, a, b] : [cIdx, b, a], matType, partId, isRim: true, knurl: 0 });
      addEdge(a, b, fi, 'crease');
    }
  }

  return {
    kind: smoothStudio ? 'smooth-lathe' : 'mesh',
    partId,
    matType,
    profile,
    detailRings,
    capTop,
    capBottom,
    offset,
    verts,
    faces,
    edges: [...edgeMap.values()],
  };
}

function buildBoxTopology(cx, cy, cz, sx, sy, sz, partId, matType) {
  const hx = sx * 0.5, hy = sy * 0.5, hz = sz * 0.5;
  const verts = [
    [cx - hx, cy - hy, cz + hz], [cx + hx, cy - hy, cz + hz],
    [cx + hx, cy + hy, cz + hz], [cx - hx, cy + hy, cz + hz],
    [cx - hx, cy - hy, cz - hz], [cx + hx, cy - hy, cz - hz],
    [cx + hx, cy + hy, cz - hz], [cx - hx, cy + hy, cz - hz],
  ];
  const quads = [
    [0, 1, 2, 3], [5, 4, 7, 6], [3, 2, 6, 7],
    [4, 5, 1, 0], [1, 5, 6, 2], [4, 0, 3, 7],
  ];
  const faces = [];
  const edgeMap = new Map();
  for (let fi = 0; fi < quads.length; fi++) {
    const q = quads[fi];
    faces.push({ idx: q, matType, partId, isRim: fi === 2 || fi === 3, knurl: 0 });
    for (let k = 0; k < 4; k++) {
      const a = q[k], b = q[(k + 1) % 4];
      const lo = a < b ? a : b, hi = a < b ? b : a;
      const key = `${lo}:${hi}`;
      let e = edgeMap.get(key);
      if (!e) { e = { a: lo, b: hi, faces: [fi], kind: 'crease' }; edgeMap.set(key, e); }
      else e.faces.push(fi);
    }
  }
  return { kind: 'mesh', partId, matType, verts, faces, edges: [...edgeMap.values()] };
}

function buildBeaconParts(e) {
  const parts = [];
  const yHead = 0.92 * e;

  // 1a. Ventilator Dome Crown + Lightning Finial
  const crownProfile = [];
  crownProfile.push([0.422, 2.13 + yHead]);
  crownProfile.push([0.438, 2.165 + yHead]);
  for (let i = 1; i <= 7; i++) {
    const f = i / 7;
    const ang = f * Math.PI * 0.48;
    crownProfile.push([0.425 * Math.cos(ang), 2.165 + 0.255 * Math.sin(ang) + yHead]);
  }
  crownProfile.push([0.036, 2.425 + yHead]);
  crownProfile.push([0.015, 2.535 + yHead]);
  crownProfile.push([0.004, 2.545 + yHead]);
  parts.push(buildLatheTopology(crownProfile, 40, 1, 'satin-metal', {
    creaseRings: new Set([0, 1, 9]),
    capBottom: true,
    capTop: false,
  }));

  // 1b. Fresnel Cylindrical-Domed Optical Lens Hood (16 crisp concentric optical rings)
  const lensProfile = [];
  const lensDetail = new Set();
  const nLens = 16;
  for (let i = 0; i <= nLens; i++) {
    const f = i / nLens;
    const yy = lerp(1.25, 2.13, f) + yHead;
    let rr = 0.436;
    if (f > 0.84) {
      const tc = (f - 0.84) / 0.16;
      rr = lerp(0.436, 0.422, tc * tc);
    } else if (f < 0.08) {
      rr = lerp(0.398, 0.436, f / 0.08);
    } else {
      rr += (i % 2 === 0 ? 0.0055 : -0.003);
    }
    lensProfile.push([rr, yy]);
    if (i > 0 && i < nLens) lensDetail.add(i);
  }
  parts.push(buildLatheTopology(lensProfile, 44, 1, 'fresnel-glass', {
    creaseRings: new Set([0, nLens]),
    detailRings: lensDetail,
    capBottom: true,
    capTop: true,
  }));

  // 1c. Mid-Lens Polished Chrome Clamping Band
  const bandProfile = [
    [0.440, 1.652 + yHead],
    [0.474, 1.668 + yHead],
    [0.480, 1.700 + yHead],
    [0.474, 1.732 + yHead],
    [0.440, 1.748 + yHead],
  ];
  parts.push(buildLatheTopology(bandProfile, 44, 1, 'chrome', {
    creaseRings: new Set([0, 1, 3, 4]),
  }));

  // 2. Optical Collimator Aperture Collar Ring
  const yCol = 0.48 * e;
  const colProfile = [
    [0.398, 1.112 + yCol],
    [0.442, 1.140 + yCol],
    [0.448, 1.186 + yCol],
    [0.432, 1.228 + yCol],
    [0.382, 1.240 + yCol],
  ];
  parts.push(buildLatheTopology(colProfile, 44, 2, 'chrome', {
    creaseRings: new Set([0, 1, 3, 4]),
    capBottom: true,
    capTop: true,
  }));

  // 3a. Central Matte Anodized Chronometer Barrel
  const bodyProfile = [
    [0.342, 0.345],
    [0.388, 0.375],
    [0.395, 0.420],
    [0.395, 1.075],
    [0.388, 1.105],
    [0.352, 1.128],
  ];
  parts.push(buildLatheTopology(bodyProfile, 44, 3, 'matte-body', {
    creaseRings: new Set([0, 1, 4, 5]),
    capBottom: true,
    capTop: true,
  }));

  // 3b. Front Brushed Steel Chronometer Sighting Bezel
  parts.push(buildBoxTopology(0, 0.75, 0.398, 0.24, 0.34, 0.048, 3, 'brushed-plate'));

  // 4. U-Shaped Gimbal Yoke Cradle
  const yYoke = -0.28 * e;
  const armX = 0.565 + 0.35 * e;
  parts.push(buildBoxTopology(-armX, 0.77 + yYoke, 0, 0.086, 0.86, 0.155, 4, 'satin-metal'));
  parts.push(buildBoxTopology(armX, 0.77 + yYoke, 0, 0.086, 0.86, 0.155, 4, 'satin-metal'));
  parts.push(buildBoxTopology(0, 0.295 + yYoke, 0, (armX + 0.043) * 2, 0.092, 0.16, 4, 'satin-metal'));

  // 5. Left & Right Knurled Vernier Pitch Lock Knobs
  const knobDist = 0.69 + 0.85 * e;
  const knobY = 0.96;
  const knobProf = [
    [0.094, -0.052],
    [0.124, -0.040],
    [0.126, 0.040],
    [0.094, 0.052],
  ];
  parts.push(buildLatheTopology(knobProf, 26, 5, 'knurled', {
    axis: 'x', offset: [-knobDist, knobY, 0], creaseRings: new Set([0, 1, 2, 3]), capBottom: true, capTop: true, knurlFreq: 20, smoothStudio: false,
  }));
  parts.push(buildLatheTopology(knobProf, 26, 5, 'knurled', {
    axis: 'x', offset: [knobDist, knobY, 0], creaseRings: new Set([0, 1, 2, 3]), capBottom: true, capTop: true, knurlFreq: 20, smoothStudio: false,
  }));

  // 6a. Center Chrome Pedestal Column
  const yPole = -0.58 * e;
  const poleProfile = [
    [0.064, -0.55 + yPole],
    [0.055, -0.51 + yPole],
    [0.055, 0.24 + yPole],
    [0.072, 0.27 + yPole],
  ];
  parts.push(buildLatheTopology(poleProfile, 28, 6, 'chrome', {
    creaseRings: new Set([0, 3]),
    capBottom: true,
    capTop: true,
  }));

  // 6b. Weighted Stepped Compass Plinth Base
  const yBase = -0.96 * e;
  const baseProfile = [
    [0.545, -0.71 + yBase],
    [0.566, -0.688 + yBase],
    [0.566, -0.620 + yBase],
    [0.530, -0.594 + yBase],
    [0.456, -0.580 + yBase],
    [0.432, -0.545 + yBase],
  ];
  parts.push(buildLatheTopology(baseProfile, 48, 6, 'satin-metal', {
    creaseRings: new Set([0, 2, 3, 5]),
    detailRings: new Set([4]),
    capBottom: true,
    capTop: true,
  }));

  return parts;
}

// ---------- Offscreen Static Backdrop Caches ----------

function makeOffscreenCanvas(w, h) {
  if (typeof globalThis.document !== 'undefined' && typeof globalThis.document.createElement === 'function') {
    const cv = globalThis.document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    return cv;
  }
  if (typeof globalThis.OffscreenCanvas !== 'undefined') {
    return new globalThis.OffscreenCanvas(w, h);
  }
  return null;
}

function buildBlueprintBackdrop(w, h, navyHex) {
  const cv = makeOffscreenCanvas(w, h);
  if (!cv) return null;
  const c2 = cv.getContext('2d');
  const img = c2.createImageData(w, h);
  const data = img.data;
  const centerRgb = parseHexColor(navyHex, [16, 66, 150]);
  const edgeRgb = [
    Math.round(centerRgb[0] * 0.44),
    Math.round(centerRgb[1] * 0.50),
    Math.round(centerRgb[2] * 0.64),
  ];
  const minorStep = h / 54;
  const majorStep = h / 10.8;

  for (let y = 0; y < h; y++) {
    const ny = y / h;
    const dy = ny - 0.50;
    const minorY = Math.abs(((y / minorStep) % 1) - 0.5);
    const majorY = Math.abs(((y / majorStep) % 1) - 0.5);
    const mLineY = minorY > 0.460 ? smoothstep(0.460, 0.496, minorY) : 0;
    const MLineY = majorY > 0.484 ? smoothstep(0.484, 0.498, majorY) : 0;

    for (let x = 0; x < w; x++) {
      const nx = x / w;
      const dx = (nx - 0.50) * 1.36;
      const glow = smoothstep(1.22, 0.06, Math.hypot(dx, dy));

      let r = lerp(edgeRgb[0], centerRgb[0] * 1.24, glow);
      let g = lerp(edgeRgb[1], centerRgb[1] * 1.22, glow);
      let b = lerp(edgeRgb[2], centerRgb[2] * 1.15, glow);

      // Gentle cyanotype paper wash variation
      const wash = 0.94 + 0.08 * fbm2d(x * 0.016, y * 0.016, { octaves: 3, seed: 409 });
      r *= wash;
      g *= wash;
      b *= wash;

      // Delicate, understated engineering millimeter grid (never overpowering foreground linework)
      const minorX = Math.abs(((x / minorStep) % 1) - 0.5);
      const majorX = Math.abs(((x / majorStep) % 1) - 0.5);
      const mLineX = minorX > 0.460 ? smoothstep(0.460, 0.496, minorX) : 0;
      const MLineX = majorX > 0.484 ? smoothstep(0.484, 0.498, majorX) : 0;
      const gridBoost = Math.max(mLineX, mLineY) * 4.6 + Math.max(MLineX, MLineY) * 10.5;

      const vig = 1 - 0.25 * smoothstep(0.36, 1.06, Math.hypot((nx - 0.5) * 1.28, ny - 0.5));
      const idx = (y * w + x) * 4;
      data[idx] = clamp(Math.round((r + gridBoost * 0.52) * vig), 0, 255);
      data[idx + 1] = clamp(Math.round((g + gridBoost * 0.76) * vig), 0, 255);
      data[idx + 2] = clamp(Math.round((b + gridBoost * 1.12) * vig), 0, 255);
      data[idx + 3] = 255;
    }
  }
  c2.putImageData(img, 0, 0);
  return cv;
}

function buildStudioBackdrop(w, h) {
  const cv = makeOffscreenCanvas(w, h);
  if (!cv) return null;
  const c2 = cv.getContext('2d');
  const img = c2.createImageData(w, h);
  const data = img.data;
  const horizonY = h * 0.665;

  for (let y = 0; y < h; y++) {
    const ny = y / h;
    for (let x = 0; x < w; x++) {
      const nx = x / w;
      let r, g, b;
      if (y < horizonY) {
        const wallGrad = smoothstep(0.68, 0.0, ny);
        r = lerp(12, 26, wallGrad);
        g = lerp(14, 29, wallGrad);
        b = lerp(18, 37, wallGrad);
        const halo = Math.exp(-(Math.pow((nx - 0.60) / 0.34, 2) + Math.pow((ny - 0.36) / 0.42, 2)));
        r += 24 * halo;
        g += 28 * halo;
        b += 36 * halo;
      } else {
        const fy = (y - horizonY) / (h - horizonY);
        const pool = Math.exp(-(Math.pow((nx - 0.58) / 0.32, 2) + Math.pow((fy - 0.24) / 0.48, 2)));
        r = lerp(13, 7, fy) + 27 * pool;
        g = lerp(15, 8, fy) + 29 * pool;
        b = lerp(19, 11, fy) + 34 * pool;
      }
      const dither = (fbm2d(x * 0.35, y * 0.35, { octaves: 1, seed: 913 }) - 0.5) * 2.0;
      const vig = 1 - 0.32 * smoothstep(0.32, 1.05, Math.hypot((nx - 0.5) * 1.25, ny - 0.5));
      const idx = (y * w + x) * 4;
      data[idx] = clamp(Math.round((r + dither) * vig), 0, 255);
      data[idx + 1] = clamp(Math.round((g + dither) * vig), 0, 255);
      data[idx + 2] = clamp(Math.round((b + dither) * vig), 0, 255);
      data[idx + 3] = 255;
    }
  }
  c2.putImageData(img, 0, 0);
  return cv;
}

// ---------- Scene Preparation & Dual-Mode Renderers ----------

function prepareScene(parts, st, w, h) {
  const view = mat4.lookAt(st.camEye, st.camTarget, [0, 1, 0]);
  const proj = mat4.perspective(27.0, w / Math.max(1, h), 0.2, 60);
  const vp = mat4.mul(proj, view);
  const rotY = mat4.rotateY(st.productYaw);

  const preparedParts = [];
  for (let pi = 0; pi < parts.length; pi++) {
    const part = parts[pi];
    const worldVerts = part.verts.map((v) => mat4.transformPoint(rotY, v));
    const projVerts = worldVerts.map((v) => projectPerspective(v, vp, w, h));
    const faceInfos = new Array(part.faces.length);
    let distSum = 0;
    let visCount = 0;

    for (let fi = 0; fi < part.faces.length; fi++) {
      const f = part.faces[fi];
      const idx = f.idx;
      const v0 = worldVerts[idx[0]], v1 = worldVerts[idx[1]], v2 = worldVerts[idx[2]];
      const normal = vec3.norm(vec3.cross(vec3.sub(v1, v0), vec3.sub(v2, v0)));
      let cx = 0, cy = 0, cz = 0;
      const pts = [];
      let ok = true;
      for (let k = 0; k < idx.length; k++) {
        const wv = worldVerts[idx[k]];
        const pv = projVerts[idx[k]];
        if (!pv.visible) { ok = false; break; }
        cx += wv[0]; cy += wv[1]; cz += wv[2];
        pts.push(pv);
      }
      const invN = 1 / idx.length;
      const center = [cx * invN, cy * invN, cz * invN];
      const toCam = vec3.sub(st.camEye, center);
      const distSq = vec3.dot(toCam, toCam);
      const facing = ok && vec3.dot(normal, toCam) > 0;
      if (facing) {
        distSum += distSq;
        visCount++;
      }
      faceInfos[fi] = { face: f, pts, center, normal, facing, distSq };
    }

    preparedParts.push({
      part,
      worldVerts,
      projVerts,
      faceInfos,
      avgDistSq: visCount > 0 ? distSum / visCount : 1e6,
    });
  }

  return { vp, rotY, preparedParts };
}

function projectPoint(pt, rotY, vp, w, h) {
  return projectPerspective(mat4.transformPoint(rotY, pt), vp, w, h);
}

// Smooth analytic horizontal gradient ribbon renderer for Y-axis lathe surfaces in Studio mode.
// Eliminates polygonal faceting completely while sharing 100% identical 3D coordinates with blueprint wireframe.
function drawSmoothStudioLathe(ctx2d, pp, st, vp, rotY, w, h) {
  const part = pp.part;
  const profile = part.profile;
  const off = part.offset;
  // Camera direction in world XZ plane determines visible front 180-degree azimuth arc
  const camAz = Math.atan2(st.camEye[2], st.camEye[0]);
  // Determine right/left horizontal sweep direction matching camera perspective
  const aLeft = camAz - Math.PI * 0.52;
  const aRight = camAz + Math.PI * 0.52;
  const nArc = 26;
  const nStops = 16;

  // Draw bottom cap first if visible from below
  if (part.capBottom && profile[0][0] > 0.01 && st.camEye[1] < profile[0][1] + off[1]) {
    drawLatheCap(ctx2d, profile[0][0], profile[0][1] + off[1], -1, part.matType, st, vp, w, h);
  }

  // Order latitude rings from bottom to top or top to bottom depending on camera elevation
  const midY = 0.5 * (profile[0][1] + profile[profile.length - 1][1]) + off[1];
  const bands = [];
  for (let ri = 0; ri < profile.length - 1; ri++) bands.push(ri);
  if (st.camEye[1] > midY) {
    // Viewing from above: draw bottom bands first, upper bands overtop
    // (bands already ascending)
  } else {
    bands.reverse();
  }

  for (let bi = 0; bi < bands.length; bi++) {
    const ri = bands[bi];
    const [r0, y0raw] = profile[ri];
    const [r1, y1raw] = profile[ri + 1];
    const y0 = y0raw + off[1];
    const y1 = y1raw + off[1];
    const dr = r1 - r0;
    const dy = y1 - y0;
    const segLen = Math.hypot(dr, dy);
    if (segLen < 1e-5) continue;

    // Outward meridian normal component (nr horizontal radial, ny vertical)
    const nr = dy / segLen;
    const ny = -dr / segLen;
    const yMid = 0.5 * (y0 + y1);
    const rMid = 0.5 * (r0 + r1);

    // Project smooth front arc polygon for this latitude band
    const botPts = [];
    const topPts = [];
    for (let k = 0; k <= nArc; k++) {
      const f = k / nArc;
      const worldAng = lerp(aLeft, aRight, f);
      const ca = Math.cos(worldAng), sa = Math.sin(worldAng);
      botPts.push(projectPerspective([r0 * ca, y0, r0 * sa], vp, w, h));
      topPts.push(projectPerspective([r1 * ca, y1, r1 * sa], vp, w, h));
    }

    const pL = projectPerspective([rMid * Math.cos(aLeft), yMid, rMid * Math.sin(aLeft)], vp, w, h);
    const pR = projectPerspective([rMid * Math.cos(aRight), yMid, rMid * Math.sin(aRight)], vp, w, h);
    if (Math.hypot(pR.x - pL.x, pR.y - pL.y) < 0.8) continue;

    const grad = ctx2d.createLinearGradient(pL.x, pL.y, pR.x, pR.y);
    const isPrismRing = part.detailRings && part.detailRings.has(ri);
    const isRim = Math.abs(dy) < 0.015;
    for (let s = 0; s <= nStops; s++) {
      const u = s / nStops;
      const worldAng = lerp(aLeft, aRight, u);
      const ca = Math.cos(worldAng), sa = Math.sin(worldAng);
      const wp = [rMid * ca, yMid, rMid * sa];
      const wn = [nr * ca, ny, nr * sa];
      const col = shadeStudioPoint(part.matType, wp, wn, st.camEye, st, {
        isRim,
        prismMod: isPrismRing ? 1.06 : 0.97,
        prismEdge: part.matType === 'fresnel-glass' && (ri % 2 === 0),
      });
      grad.addColorStop(u, rgbStr(col));
    }

    ctx2d.fillStyle = grad;
    ctx2d.beginPath();
    ctx2d.moveTo(botPts[0].x, botPts[0].y);
    for (let k = 1; k <= nArc; k++) ctx2d.lineTo(botPts[k].x, botPts[k].y);
    for (let k = nArc; k >= 0; k--) ctx2d.lineTo(topPts[k].x, topPts[k].y);
    ctx2d.closePath();
    ctx2d.fill();

    // Subtle hairline Fresnel prism specular highlight along optical step edges
    if (part.matType === 'fresnel-glass' && isPrismRing) {
      ctx2d.strokeStyle = 'rgba(210, 230, 252, 0.22)';
      ctx2d.lineWidth = 0.75;
      ctx2d.beginPath();
      ctx2d.moveTo(topPts[0].x, topPts[0].y);
      for (let k = 1; k <= nArc; k++) ctx2d.lineTo(topPts[k].x, topPts[k].y);
      ctx2d.stroke();
    }
  }

  // Draw top cap if visible from above
  const last = profile.length - 1;
  if (part.capTop && profile[last][0] > 0.01 && st.camEye[1] > profile[last][1] + off[1]) {
    drawLatheCap(ctx2d, profile[last][0], profile[last][1] + off[1], 1, part.matType, st, vp, w, h);
  }
}

function drawLatheCap(ctx2d, radius, yWorld, dirY, matType, st, vp, w, h) {
  const n = 40;
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    pts.push(projectPerspective([radius * Math.cos(a), yWorld, radius * Math.sin(a)], vp, w, h));
  }
  const pL = projectPerspective([-radius, yWorld, 0], vp, w, h);
  const pR = projectPerspective([radius, yWorld, 0], vp, w, h);
  const cL = shadeStudioPoint(matType, [-radius * 0.5, yWorld, 0], [0, dirY, 0], st.camEye, st, { isRim: true });
  const cM = shadeStudioPoint(matType, [0, yWorld, 0], [0, dirY, 0], st.camEye, st, { isRim: true });
  const cR = shadeStudioPoint(matType, [radius * 0.5, yWorld, 0], [0, dirY, 0], st.camEye, st, { isRim: true });

  const grad = ctx2d.createLinearGradient(pL.x, pL.y, pR.x, pR.y);
  grad.addColorStop(0, rgbStr(cL));
  grad.addColorStop(0.5, rgbStr(cM));
  grad.addColorStop(1, rgbStr(cR));

  ctx2d.fillStyle = grad;
  ctx2d.beginPath();
  ctx2d.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < n; i++) ctx2d.lineTo(pts[i].x, pts[i].y);
  ctx2d.closePath();
  ctx2d.fill();

  // Crisp subtle specular rim bevel on top circular cap edge
  ctx2d.strokeStyle = matType === 'chrome' ? 'rgba(235, 244, 255, 0.52)' : 'rgba(180, 198, 222, 0.22)';
  ctx2d.lineWidth = 1.0;
  ctx2d.stroke();
}

function drawBlueprintScene(ctx2d, scene, st, w, h, navyRgb, glowRgb) {
  const lineGain = st.params.lineGain;
  const revY = st.revealWorldY;
  const frontActive = st.frontierActive;
  const sortedParts = [...scene.preparedParts].sort((a, b) => b.avgDistSq - a.avgDistSq);

  ctx2d.save();
  ctx2d.lineCap = 'round';
  ctx2d.lineJoin = 'round';

  for (let pi = 0; pi < sortedParts.length; pi++) {
    const pp = sortedParts[pi];
    // 1. Solid cyanotype occlusion fill with whisper of directional shading
    const frontFaces = pp.faceInfos.filter((f) => f.facing).sort((a, b) => b.distSq - a.distSq);
    for (let fi = 0; fi < frontFaces.length; fi++) {
      const f = frontFaces[fi];
      const rev = smoothstep(revY - 0.34, revY + 0.16, f.center[1]);
      if (rev < 0.02) continue;
      const ndl = 0.5 + 0.5 * vec3.dot(f.normal, KEY_DIR);
      const r = clamp(Math.round(navyRgb[0] * 0.96 + 15 * ndl), 0, 255);
      const g = clamp(Math.round(navyRgb[1] * 1.02 + 28 * ndl), 0, 255);
      const b = clamp(Math.round(navyRgb[2] * 1.06 + 48 * ndl), 0, 255);
      const pts = f.pts;
      ctx2d.fillStyle = rgbaStr([r, g, b], 0.95 * rev);
      ctx2d.beginPath();
      ctx2d.moveTo(pts[0].x, pts[0].y);
      for (let k = 1; k < pts.length; k++) ctx2d.lineTo(pts[k].x, pts[k].y);
      ctx2d.closePath();
      ctx2d.fill();
    }

    // 2. Crisp silhouette, crease, and Fresnel optical detail lines
    const edges = pp.part.edges;
    for (let ei = 0; ei < edges.length; ei++) {
      const e = edges[ei];
      const fA = pp.faceInfos[e.faces[0]];
      const fB = e.faces.length > 1 ? pp.faceInfos[e.faces[1]] : null;
      const aFront = fA && fA.facing;
      const bFront = fB && fB.facing;
      if (!aFront && !bFront) continue;

      const isSilhouette = (aFront && !bFront) || (!aFront && bFront);
      let isCrease = e.kind === 'crease';
      if (!isSilhouette && !isCrease && aFront && bFront) {
        if (vec3.dot(fA.normal, fB.normal) < 0.72) isCrease = true;
      }
      const isDetail = e.kind === 'detail';
      if (!isSilhouette && !isCrease && !isDetail) continue;

      const p0 = pp.projVerts[e.a], p1 = pp.projVerts[e.b];
      if (!p0.visible || !p1.visible) continue;
      const yMid = 0.5 * (pp.worldVerts[e.a][1] + pp.worldVerts[e.b][1]);
      const rev = smoothstep(revY - 0.28, revY + 0.14, yMid);
      const tip = frontActive * Math.exp(-Math.pow((yMid - revY) / 0.18, 2));
      const visAlpha = Math.max(0.11, rev);

      let baseWidth = isSilhouette ? 1.65 : isCrease ? 1.15 : 0.76;
      let alpha = isSilhouette ? 0.95 : isCrease ? 0.80 : 0.50;
      baseWidth *= lineGain;
      alpha *= visAlpha;

      if (tip > 0.08) {
        ctx2d.strokeStyle = rgbaStr(glowRgb, tip * 0.65);
        ctx2d.lineWidth = baseWidth * 3.4;
        ctx2d.beginPath();
        ctx2d.moveTo(p0.x, p0.y);
        ctx2d.lineTo(p1.x, p1.y);
        ctx2d.stroke();
      }

      const lineRgb = tip > 0.08 ? mixRgb([228, 240, 255], [255, 255, 255], tip) : [228, 240, 255];
      ctx2d.strokeStyle = rgbaStr(lineRgb, clamp(alpha + tip * 0.4, 0, 1));
      ctx2d.lineWidth = baseWidth;
      ctx2d.beginPath();
      ctx2d.moveTo(p0.x, p0.y);
      ctx2d.lineTo(p1.x, p1.y);
      ctx2d.stroke();
    }
  }

  // 3. Blueprint chronometer dial crosshair & base compass calibration ticks
  const dialRev = smoothstep(revY - 0.25, revY + 0.15, 0.75);
  if (dialRev > 0.05) {
    const dc = projectPoint([0, 0.75, 0.425], scene.rotY, scene.vp, w, h);
    const dr = projectPoint([0.070, 0.75, 0.425], scene.rotY, scene.vp, w, h);
    const du = projectPoint([0, 0.820, 0.425], scene.rotY, scene.vp, w, h);
    const radX = Math.hypot(dr.x - dc.x, dr.y - dc.y);
    const radY = Math.hypot(du.x - dc.x, du.y - dc.y);
    if (radX > 2 && radY > 2) {
      ctx2d.strokeStyle = rgbaStr([228, 240, 255], 0.80 * dialRev);
      ctx2d.lineWidth = 1.0 * lineGain;
      ctx2d.beginPath();
      ctx2d.ellipse(dc.x, dc.y, radX, radY, 0, 0, TAU);
      ctx2d.moveTo(dc.x - radX * 1.15, dc.y);
      ctx2d.lineTo(dc.x + radX * 1.15, dc.y);
      ctx2d.moveTo(dc.x, dc.y - radY * 1.15);
      ctx2d.lineTo(dc.x, dc.y + radY * 1.15);
      ctx2d.stroke();
    }
  }

  const yBaseTop = -0.545 - 0.96 * st.explodeAmount;
  const baseRev = smoothstep(revY - 0.25, revY + 0.15, yBaseTop);
  if (baseRev > 0.08) {
    ctx2d.strokeStyle = rgbaStr([216, 234, 255], 0.56 * baseRev);
    ctx2d.lineWidth = 0.9 * lineGain;
    ctx2d.beginPath();
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TAU;
      const ca = Math.cos(a), sa = Math.sin(a);
      const q0 = projectPoint([ca * 0.46, yBaseTop - 0.036, sa * 0.46], scene.rotY, scene.vp, w, h);
      const q1 = projectPoint([ca * 0.535, yBaseTop - 0.050, sa * 0.535], scene.rotY, scene.vp, w, h);
      ctx2d.moveTo(q0.x, q0.y);
      ctx2d.lineTo(q1.x, q1.y);
    }
    ctx2d.stroke();
  }

  ctx2d.restore();
}

function drawStudioScene(ctx2d, scene, st, w, h, glowRgb) {
  // 1. Studio floor shadow & vertical satin plinth reflection below base
  const floorY = -0.71 - 0.96 * Math.max(0, st.explodeAmount);
  const baseC = projectPoint([0, floorY, 0], scene.rotY, scene.vp, w, h);
  const baseR = projectPoint([0.58, floorY, 0], scene.rotY, scene.vp, w, h);
  const baseF = projectPoint([0, floorY, 0.58], scene.rotY, scene.vp, w, h);
  const rx = Math.max(12, Math.hypot(baseR.x - baseC.x, baseR.y - baseC.y));
  const ry = Math.max(6, Math.abs(baseF.y - baseC.y));

  ctx2d.save();
  // Soft directional studio key cast shadow
  const shGrad = ctx2d.createRadialGradient(baseC.x + rx * 0.72, baseC.y + ry * 0.18, rx * 0.1, baseC.x + rx * 0.78, baseC.y + ry * 0.24, rx * 2.35);
  shGrad.addColorStop(0, 'rgba(2, 3, 5, 0.84)');
  shGrad.addColorStop(0.55, 'rgba(2, 3, 5, 0.45)');
  shGrad.addColorStop(1, 'rgba(2, 3, 5, 0)');
  ctx2d.fillStyle = shGrad;
  ctx2d.beginPath();
  ctx2d.ellipse(baseC.x + rx * 0.76, baseC.y + ry * 0.22, rx * 2.25, ry * 1.45, -0.05, 0, TAU);
  ctx2d.fill();

  // Tight contact occlusion directly under weighted base
  const contactGrad = ctx2d.createRadialGradient(baseC.x, baseC.y + 3, rx * 0.22, baseC.x, baseC.y + 3, rx * 1.15);
  contactGrad.addColorStop(0, 'rgba(0, 0, 0, 0.95)');
  contactGrad.addColorStop(0.75, 'rgba(0, 0, 0, 0.58)');
  contactGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx2d.fillStyle = contactGrad;
  ctx2d.beginPath();
  ctx2d.ellipse(baseC.x, baseC.y + 3, rx * 1.15, ry * 1.05, 0, 0, TAU);
  ctx2d.fill();

  // Subtle mirror floor reflection of base + vertical stem
  const stemRefl = ctx2d.createLinearGradient(0, baseC.y + ry * 0.4, 0, baseC.y + ry * 4.4);
  stemRefl.addColorStop(0, 'rgba(135, 148, 168, 0.22)');
  stemRefl.addColorStop(0.35, 'rgba(90, 102, 122, 0.08)');
  stemRefl.addColorStop(1, 'rgba(30, 36, 48, 0)');
  ctx2d.fillStyle = stemRefl;
  ctx2d.fillRect(baseC.x - rx * 0.075, baseC.y + ry * 0.5, rx * 0.15, ry * 3.8);

  const baseRefl = ctx2d.createRadialGradient(baseC.x, baseC.y + ry * 0.8, rx * 0.1, baseC.x, baseC.y + ry * 1.05, rx * 1.05);
  baseRefl.addColorStop(0, 'rgba(95, 106, 124, 0.16)');
  baseRefl.addColorStop(0.7, 'rgba(60, 70, 86, 0.06)');
  baseRefl.addColorStop(1, 'rgba(20, 24, 32, 0)');
  ctx2d.fillStyle = baseRefl;
  ctx2d.beginPath();
  ctx2d.ellipse(baseC.x, baseC.y + ry * 0.95, rx * 1.02, ry * 0.85, 0, 0, TAU);
  ctx2d.fill();
  ctx2d.restore();

  // 2. Depth-sort parts cleanly: smooth analytic gradient ribbons for Y-lathes, faceted metallic shading for boxes/knurled knobs
  const sortedParts = [...scene.preparedParts].sort((a, b) => b.avgDistSq - a.avgDistSq);

  ctx2d.save();
  ctx2d.lineJoin = 'round';
  for (let pi = 0; pi < sortedParts.length; pi++) {
    const pp = sortedParts[pi];
    if (pp.part.kind === 'smooth-lathe') {
      drawSmoothStudioLathe(ctx2d, pp, st, scene.vp, scene.rotY, w, h);
    } else {
      const frontFaces = pp.faceInfos.filter((f) => f.facing).sort((a, b) => b.distSq - a.distSq);
      for (let fi = 0; fi < frontFaces.length; fi++) {
        const f = frontFaces[fi];
        const col = shadeStudioPoint(f.face.matType, f.center, f.normal, st.camEye, st, {
          isRim: f.face.isRim,
          knurl: f.face.knurl,
        });
        const fill = rgbStr(col);
        const pts = f.pts;
        ctx2d.fillStyle = fill;
        ctx2d.strokeStyle = fill;
        ctx2d.lineWidth = 0.65;
        ctx2d.beginPath();
        ctx2d.moveTo(pts[0].x, pts[0].y);
        for (let k = 1; k < pts.length; k++) ctx2d.lineTo(pts[k].x, pts[k].y);
        ctx2d.closePath();
        ctx2d.fill();
        ctx2d.stroke();
      }
      // Crisp metallic specular bevel catchlight on brushed sighting bezel
      if (pp.part.matType === 'brushed-plate') {
        const topF = pp.faceInfos.find((f) => f.facing && f.normal[1] > 0.5);
        if (topF) {
          ctx2d.strokeStyle = 'rgba(235, 244, 255, 0.45)';
          ctx2d.lineWidth = 1.0;
          ctx2d.beginPath();
          ctx2d.moveTo(topF.pts[0].x, topF.pts[0].y);
          ctx2d.lineTo(topF.pts[1].x, topF.pts[1].y);
          ctx2d.stroke();
        }
      }
    }
  }

  // 3. Subtle optical Fresnel internal beacon shimmer & curved glass softbox glint
  const lensCenter = projectPoint([0, 1.70 + 0.92 * st.explodeAmount, 0], scene.rotY, scene.vp, w, h);
  if (st.beaconGlow > 0.05 && lensCenter.visible) {
    ctx2d.globalCompositeOperation = 'lighter';
    const gRad = 46;
    const lg = ctx2d.createRadialGradient(lensCenter.x - 12, lensCenter.y - 6, 2, lensCenter.x, lensCenter.y, gRad);
    lg.addColorStop(0, rgbaStr(mixRgb(glowRgb, [255, 255, 255], 0.45), 0.14 * st.beaconGlow));
    lg.addColorStop(0.55, rgbaStr(glowRgb, 0.05 * st.beaconGlow));
    lg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx2d.fillStyle = lg;
    ctx2d.beginPath();
    ctx2d.arc(lensCenter.x, lensCenter.y, gRad, 0, TAU);
    ctx2d.fill();
    ctx2d.globalCompositeOperation = 'source-over';
  }

  // Front chronometer recessed dark sapphire dial + cardinal ticks + luminous ice-blue needle
  const dc = projectPoint([0, 0.75, 0.425], scene.rotY, scene.vp, w, h);
  const dr = projectPoint([0.068, 0.75, 0.425], scene.rotY, scene.vp, w, h);
  const du = projectPoint([0, 0.818, 0.425], scene.rotY, scene.vp, w, h);
  const dialRx = Math.hypot(dr.x - dc.x, dr.y - dc.y);
  const dialRy = Math.hypot(du.x - dc.x, du.y - dc.y);
  if (dialRx > 2 && dialRy > 2) {
    ctx2d.fillStyle = '#070d16';
    ctx2d.beginPath();
    ctx2d.ellipse(dc.x, dc.y, dialRx, dialRy, 0, 0, TAU);
    ctx2d.fill();
    ctx2d.strokeStyle = 'rgba(215, 232, 250, 0.70)';
    ctx2d.lineWidth = 1.05;
    ctx2d.stroke();
    // Four fine cardinal ticks
    ctx2d.strokeStyle = 'rgba(180, 210, 240, 0.55)';
    ctx2d.lineWidth = 0.9;
    ctx2d.beginPath();
    for (let tIdx = 0; tIdx < 4; tIdx++) {
      const a = tIdx * Math.PI * 0.5;
      ctx2d.moveTo(dc.x + Math.cos(a) * dialRx * 0.74, dc.y + Math.sin(a) * dialRy * 0.74);
      ctx2d.lineTo(dc.x + Math.cos(a) * dialRx * 0.94, dc.y + Math.sin(a) * dialRy * 0.94);
    }
    ctx2d.stroke();
    // Luminous navigational hand
    const handAng = -0.95 + st.t * 0.42;
    ctx2d.strokeStyle = rgbaStr(glowRgb, 0.94);
    ctx2d.lineWidth = 1.3;
    ctx2d.beginPath();
    ctx2d.moveTo(dc.x, dc.y);
    ctx2d.lineTo(dc.x + Math.cos(handAng) * dialRx * 0.74, dc.y + Math.sin(handAng) * dialRy * 0.74);
    ctx2d.stroke();
  }

  ctx2d.restore();
}

// ---------- 2D Technical Drafting Overlay ----------

const DRAFT_WHITE = '#eaf3ff';

function drawCenterAxis(ctx, a, b, alpha) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = clamp(alpha * 0.66, 0, 1);
  ctx.strokeStyle = DRAFT_WHITE;
  ctx.lineWidth = 1.0;
  ctx.setLineDash([22, 6, 3, 6]);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
  ctx.restore();
}

function drawDimensionLine(ctx, a, b, label, normalOffset, alpha, textShiftAlong = 0) {
  if (alpha <= 0.01) return;
  const dx = b.x - a.x, dy = b.y - a.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 4) return;
  const ux = dx / dist, uy = dy / dist;
  const nx = -uy, ny = ux;
  const A = { x: a.x + nx * normalOffset, y: a.y + ny * normalOffset };
  const B = { x: b.x + nx * normalOffset, y: b.y + ny * normalOffset };
  const M = { x: (A.x + B.x) * 0.5, y: (A.y + B.y) * 0.5 };
  const grow = easeOutCubic(alpha);

  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.strokeStyle = DRAFT_WHITE;
  ctx.fillStyle = DRAFT_WHITE;
  ctx.lineWidth = 1.15;
  ctx.setLineDash([]);

  const sign = normalOffset >= 0 ? 1 : -1;
  ctx.beginPath();
  ctx.moveTo(a.x + nx * (4 * sign), a.y + ny * (4 * sign));
  ctx.lineTo(a.x + nx * (normalOffset + 7 * sign), a.y + ny * (normalOffset + 7 * sign));
  ctx.moveTo(b.x + nx * (4 * sign), b.y + ny * (4 * sign));
  ctx.lineTo(b.x + nx * (normalOffset + 7 * sign), b.y + ny * (normalOffset + 7 * sign));
  ctx.moveTo(lerp(M.x, A.x, grow), lerp(M.y, A.y, grow));
  ctx.lineTo(lerp(M.x, B.x, grow), lerp(M.y, B.y, grow));
  ctx.stroke();

  if (grow > 0.94) {
    const drawHead = (tip, tail) => {
      const hx = (tail.x - tip.x) / dist, hy = (tail.y - tip.y) / dist;
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(tip.x + hx * 10.5 + hy * 3.3, tip.y + hy * 10.5 - hx * 3.3);
      ctx.lineTo(tip.x + hx * 10.5 - hy * 3.3, tip.y + hy * 10.5 + hx * 3.3);
      ctx.closePath();
      ctx.fill();
    };
    drawHead(A, B);
    drawHead(B, A);
  }

  ctx.save();
  ctx.translate(M.x + nx * (15 * sign) + ux * textShiftAlong, M.y + ny * (15 * sign) + uy * textShiftAlong);
  let ang = Math.atan2(dy, dx);
  if (ang > Math.PI * 0.5) ang -= Math.PI;
  if (ang < -Math.PI * 0.5) ang += Math.PI;
  ctx.rotate(ang);
  drawDraftText(ctx, label, 0, 0, 13.5, { color: DRAFT_WHITE, lineWidth: 1.3, align: 'center', baseline: 'middle', tracking: 0.24 });
  ctx.restore();
  ctx.restore();
}

function drawNumberedCallout(ctx, anchor, numStr, labelZh, side, row, progress, w, h) {
  if (progress <= 0.01) return;
  const bx = side < 0 ? w * 0.175 : w * 0.825;
  const by = h * 0.24 + row * (h * 0.108);
  const elbowX = bx + (side < 0 ? 44 : -44);
  const grow = easeOutCubic(clamp(progress * 1.28, 0, 1));

  ctx.save();
  ctx.globalAlpha = clamp(progress, 0, 1);
  ctx.strokeStyle = DRAFT_WHITE;
  ctx.fillStyle = DRAFT_WHITE;
  ctx.lineWidth = 1.1;

  ctx.beginPath();
  ctx.arc(anchor.x, anchor.y, 3.4, 0, TAU);
  ctx.fill();

  const mx = lerp(anchor.x, elbowX, grow);
  const my = lerp(anchor.y, by, grow);
  ctx.beginPath();
  ctx.moveTo(anchor.x, anchor.y);
  ctx.lineTo(mx, my);
  if (grow > 0.96) {
    ctx.lineTo(bx + (side < 0 ? 14.5 : -14.5), by);
  }
  ctx.stroke();

  if (grow > 0.92) {
    const badgeA = smoothstep(0.92, 1.0, grow);
    ctx.globalAlpha = clamp(progress * badgeA, 0, 1);
    ctx.beginPath();
    ctx.arc(bx, by, 14.5, 0, TAU);
    ctx.stroke();

    ctx.font = '500 15px "Barlow"';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(numStr, bx, by + 0.5);

    ctx.font = '500 18px "NotoSansSC"';
    ctx.textAlign = side < 0 ? 'right' : 'left';
    ctx.fillText(labelZh, bx + (side < 0 ? -24 : 24), by + 1);
  }
  ctx.restore();
}

function drawTitleBlock(ctx, alpha, w, h) {
  if (alpha <= 0.01) return;
  const bw = 348, bh = 90;
  const x = w - bw - 38;
  const y = h - bh - 34;

  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.strokeStyle = DRAFT_WHITE;
  ctx.fillStyle = DRAFT_WHITE;
  ctx.lineWidth = 1.2;

  ctx.strokeRect(x, y, bw, bh);
  ctx.beginPath();
  ctx.moveTo(x, y + 36);
  ctx.lineTo(x + bw, y + 36);
  ctx.moveTo(x, y + 63);
  ctx.lineTo(x + bw, y + 63);
  ctx.moveTo(x + 190, y + 36);
  ctx.lineTo(x + 190, y + bh);
  ctx.stroke();

  ctx.font = '500 18px "NotoSansSC"';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(SHEET_TITLE_ZH, x + 13, y + 19);

  const metaOpts = { color: DRAFT_WHITE, lineWidth: 1.1, align: 'left', baseline: 'middle', tracking: 0.20 };
  drawDraftText(ctx, 'DWG NO. BM-2026-04', x + 13, y + 49.5, 10.5, metaOpts);
  drawDraftText(ctx, 'SCALE 1 : 2', x + 202, y + 49.5, 10.5, metaOpts);
  drawDraftText(ctx, 'UNIT MM · PROJ 3D', x + 13, y + 76.5, 10.5, metaOpts);
  drawDraftText(ctx, 'DATE 2026.12.14', x + 202, y + 76.5, 10.5, metaOpts);

  ctx.restore();
}

function drawScanBeam(ctx, scanY, strength, w, glowRgb) {
  if (strength <= 0.005) return;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  const trailH = 56;
  const trailGrad = ctx.createLinearGradient(0, scanY, 0, scanY + trailH);
  trailGrad.addColorStop(0, rgbaStr(glowRgb, 0.58 * strength));
  trailGrad.addColorStop(0.28, rgbaStr(mixRgb(glowRgb, [42, 118, 255], 0.5), 0.24 * strength));
  trailGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = trailGrad;
  ctx.fillRect(0, scanY, w, trailH);

  const haloH = 18;
  const haloGrad = ctx.createLinearGradient(0, scanY - haloH, 0, scanY + haloH);
  haloGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
  haloGrad.addColorStop(0.5, rgbaStr(mixRgb(glowRgb, [222, 246, 255], 0.55), 0.88 * strength));
  haloGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = haloGrad;
  ctx.fillRect(0, scanY - haloH, w, haloH * 2);

  ctx.fillStyle = rgbaStr([244, 251, 255], 0.98 * strength);
  ctx.fillRect(0, scanY - 1.4, w, 2.8);
  ctx.restore();
}

function drawHeroCaption(ctx, alpha, w, h, glowRgb) {
  if (alpha <= 0.01) return;
  const x = Math.round(w * 0.10);
  const y0 = Math.round(h * 0.39) + (1 - alpha) * 14;

  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  drawSpacedNoto(ctx, HERO_TITLE_LINES[0], x, y0, 54, 200, '#f2f6fc', 0.16, 'left');
  drawSpacedNoto(ctx, HERO_TITLE_LINES[1], x, y0 + 70, 54, 200, '#f2f6fc', 0.16, 'left');

  ctx.fillStyle = rgbStr(glowRgb);
  ctx.fillRect(x, y0 + 118, 50, 2);

  drawDraftText(ctx, 'NAVY DRAFT CALLOUT · BM-04', x, y0 + 144, 11, {
    color: 'rgba(236, 244, 255, 0.56)',
    lineWidth: 1.05,
    align: 'left',
    baseline: 'middle',
    tracking: 0.54,
  });
  ctx.restore();
}

// ---------- Style Card Comp Factory ----------

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;

  let cacheKey = '';
  let bpBackdrop = null;
  let studioBackdrop = null;

  function ensureCaches(w, h, navyHex) {
    const key = `${w}x${h}:${navyHex}`;
    if (key === cacheKey && bpBackdrop && studioBackdrop) return;
    bpBackdrop = buildBlueprintBackdrop(w, h, navyHex);
    studioBackdrop = buildStudioBackdrop(w, h);
    cacheKey = key;
  }

  function renderCanvas(ctx2d, size, externalState = null) {
    const [w, h] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const navyRgb = parseHexColor(p.paperNavy, [16, 66, 150]);
    const glowRgb = parseHexColor(p.scanGlow, [124, 203, 255]);

    ensureCaches(w, h, p.paperNavy);

    const parts = buildBeaconParts(st.explodeAmount);
    const scene = prepareScene(parts, st, w, h);
    const scanY = st.scanLineY * h;
    const hasBlueprint = st.scanLineY < 1.02;
    const hasStudio = st.scanLineY > -0.02;

    if (hasStudio) {
      ctx2d.save();
      if (hasBlueprint) {
        ctx2d.beginPath();
        ctx2d.rect(0, 0, w, Math.max(0, scanY));
        ctx2d.clip();
      }
      if (studioBackdrop) ctx2d.drawImage(studioBackdrop, 0, 0);
      else { ctx2d.fillStyle = '#0e1117'; ctx2d.fillRect(0, 0, w, h); }
      drawStudioScene(ctx2d, scene, st, w, h, glowRgb);
      ctx2d.restore();
    }

    if (hasBlueprint) {
      ctx2d.save();
      if (hasStudio) {
        ctx2d.beginPath();
        ctx2d.rect(0, Math.max(0, scanY), w, h - Math.max(0, scanY));
        ctx2d.clip();
      }
      if (bpBackdrop) ctx2d.drawImage(bpBackdrop, 0, 0);
      else { ctx2d.fillStyle = p.paperNavy; ctx2d.fillRect(0, 0, w, h); }

      drawBlueprintScene(ctx2d, scene, st, w, h, navyRgb, glowRgb);

      const e = st.explodeAmount;
      const P = (x, y, z) => projectPoint([x, y, z], scene.rotY, scene.vp, w, h);

      drawCenterAxis(ctx2d, P(0, 2.74 + 0.96 * e, 0), P(0, -0.88 - 0.96 * e, 0), st.axisAlpha);

      // Six clean non-crossing world-projected callout anchors (left 1,2,3; right 5,4,6)
      const anchors = [
        [P(-0.28, 1.82 + 0.92 * e, 0.28), '1', CALLOUT_LABELS[0], -1, 0],
        [P(-0.38, 1.19 + 0.48 * e, 0.14), '2', CALLOUT_LABELS[1], -1, 1],
        [P(-0.34, 0.72, 0.18), '3', CALLOUT_LABELS[2], -1, 2],
        [P(0.57 + 0.35 * e, 0.56 - 0.28 * e, 0.08), '4', CALLOUT_LABELS[3], 1, 1],
        [P(0.76 + 0.85 * e, 1.02, 0.04), '5', CALLOUT_LABELS[4], 1, 0],
        [P(0.46, -0.64 - 0.96 * e, 0.24), '6', CALLOUT_LABELS[5], 1, 2],
      ];
      for (let i = 0; i < anchors.length; i++) {
        const [pt, num, lbl, side, row] = anchors[i];
        drawNumberedCallout(ctx2d, pt, num, lbl, side, row, st.calloutProgress[i], w, h);
      }

      // Diameter dimension cleanly above crown + right total height dimension (shifted clear of knob)
      if (st.explodedDimAlpha > 0.01) {
        drawDimensionLine(ctx2d, P(-0.436, 2.55 + 0.92 * e, 0), P(0.436, 2.55 + 0.92 * e, 0), 'Ø124', -24, st.explodedDimAlpha, 0);
        const hVal = e > 0.45 ? '480' : '310';
        drawDimensionLine(ctx2d, P(0.84, -0.71 - 0.96 * e, 0), P(0.84, 2.54 + 0.92 * e, 0), hVal, 56, st.explodedDimAlpha, 78);
      }

      if (st.assembledDimAlpha > 0.01) {
        drawDimensionLine(ctx2d, P(0.84, -0.71, 0), P(0.84, 2.54, 0), '310', 56, st.assembledDimAlpha, -46);
      }

      drawTitleBlock(ctx2d, st.titleBlockAlpha, w, h);
      ctx2d.restore();
    }

    if (st.scanActive > 0.005 && hasStudio && hasBlueprint) {
      drawScanBeam(ctx2d, scanY, st.scanActive, w, glowRgb);
    }

    drawHeroCaption(ctx2d, st.heroCaptionAlpha, w, h, glowRgb);

    if (st.fadeIn < 0.995) {
      ctx2d.save();
      ctx2d.fillStyle = `rgba(3, 12, 34, ${(1 - st.fadeIn).toFixed(3)})`;
      ctx2d.fillRect(0, 0, w, h);
      ctx2d.restore();
    }
  }

  function process(rgba, size) {
    if (!applied) {
      throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    }
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    const navyRgb = parseHexColor(p.paperNavy, [16, 66, 150]);
    const glowRgb = parseHexColor(p.scanGlow, [124, 203, 255]);

    const lum = new Float32Array(w * h);
    for (let k = 0, i = 0; k < lum.length; k++, i += 4) {
      lum[k] = rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]);
    }

    const out = new Uint8ClampedArray(rgba.length);
    const minorStep = Math.max(4, Math.round(h / 12));
    const majorStep = minorStep * 3;
    const scanPx = st.scanLineY >= 0 && st.scanLineY <= 1
      ? st.scanLineY * h
      : (st.act === 1 ? -10 : st.act === 3 ? h + 10 : st.u * h);
    const revealPx = clamp(st.revealProgress, 0, 1) * h;
    const gain = p.lineGain * (0.85 + 0.25 * p.explodeFactor);
    const sweepX = (0.5 + 0.42 * Math.sin(st.sweepAngle)) * w;

    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - 1) * w;
      const y1 = y * w;
      const y2 = Math.min(h - 1, y + 1) * w;
      const isMinorY = (y % minorStep) === 0;
      const isMajorY = (y % majorStep) === 0;
      const dyScan = y - scanPx;

      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - 1);
        const x2 = Math.min(w - 1, x + 1);
        const gx = -lum[y0 + x0] + lum[y0 + x2] - 2 * lum[y1 + x0] + 2 * lum[y1 + x2] - lum[y2 + x0] + lum[y2 + x2];
        const gy = -lum[y0 + x0] - 2 * lum[y0 + x] - lum[y0 + x2] + lum[y2 + x0] + 2 * lum[y2 + x] + lum[y2 + x2];
        const edgeMag = clamp(Math.hypot(gx, gy) * 0.95 * gain, 0, 1);
        const lVal = lum[y1 + x];
        const i = (y1 + x) * 4;

        let cr, cg, cb;
        if (y < scanPx) {
          const sweepBoost = st.sweepStrength * 0.14 * Math.exp(-Math.pow((x - sweepX) / Math.max(4, w * 0.12), 2));
          const contrastLum = clamp(Math.pow(lVal, 1.35) * 0.85 + sweepBoost, 0, 1);
          cr = lerp(12, rgba[i] * 0.95, contrastLum) + edgeMag * 36;
          cg = lerp(14, rgba[i + 1] * 0.96, contrastLum) + edgeMag * 42;
          cb = lerp(20, rgba[i + 2] * 1.04, contrastLum) + edgeMag * 56;
        } else {
          const grid = ((x % majorStep) === 0 || isMajorY) ? 14 : ((x % minorStep) === 0 || isMinorY) ? 6 : 0;
          const revMask = st.act === 1 ? (y <= revealPx ? 1.0 : 0.25) : 1.0;
          const baseR = navyRgb[0] * (0.76 + 0.28 * lVal) + grid * 0.52;
          const baseG = navyRgb[1] * (0.80 + 0.28 * lVal) + grid * 0.76;
          const baseB = navyRgb[2] * (0.86 + 0.24 * lVal) + grid * 1.12;
          const lineK = smoothstep(0.14, 0.55, edgeMag) * revMask;
          cr = lerp(baseR, 232, lineK);
          cg = lerp(baseG, 242, lineK);
          cb = lerp(baseB, 255, lineK);
          if (st.act === 1 && Math.abs(y - revealPx) < 2.2) {
            cr += glowRgb[0] * 0.45;
            cg += glowRgb[1] * 0.45;
            cb += glowRgb[2] * 0.45;
          }
        }

        if (scanPx >= 0 && scanPx <= h) {
          const beam = Math.exp(-Math.pow(dyScan / 2.2, 2));
          const trail = dyScan > 0 ? 0.35 * Math.exp(-dyScan / Math.max(3, h * 0.08)) : 0;
          const gK = beam + trail;
          if (gK > 0.01) {
            cr += glowRgb[0] * gK * 1.25;
            cg += glowRgb[1] * gK * 1.25;
            cb += glowRgb[2] * gK * 1.35;
          }
        }

        out[i] = clamp(Math.round(cr), 0, 255);
        out[i + 1] = clamp(Math.round(cg), 0, 255);
        out[i + 2] = clamp(Math.round(cb), 0, 255);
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
      applied = false;
      lastState = null;
      bpBackdrop = null;
      studioBackdrop = null;
      cacheKey = '';
    },
  };
}
