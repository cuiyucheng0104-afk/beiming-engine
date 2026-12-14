// bm/plasticine-stopframe comp implementation:
// 100% pure-JS per-pixel clay renderer for the 10s film "远洋奇航" + a stop-frame macro lens pixel filter.
// Clay pieces are screen-space lumps (ellipses / rolled capsules / pressed convex sheets) inflated into
// rounded volumes, lit by a warm wrap key, cool fill and warm back rim; fingerprints, pits, seams and
// contact occlusion are local; depth of field is layered (analytic backdrop, blurred mid/front layers,
// depth-weighted blur on the clay plate) so only the hero plane stays sharp.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, fbm2d, lerp, smoothstep, valueNoise2d, valueNoise3d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { CARD_ID, DESIGN_H, DESIGN_W, evaluate, KUN_SCALE, PARAMS_SPEC, SET } from './evaluate.mjs';

export const TITLE_FONT_FAMILY = 'NotoSansSC';

const rgb = (r, g, b) => [r, g, b];
// Display-space albedos (0..1); lighting squares them into linear and takes the root back.
const PAL = {
  sand: rgb(0.86, 0.69, 0.47), caramel: rgb(0.68, 0.47, 0.29), sandCream: rgb(0.95, 0.85, 0.66),
  belly: rgb(0.97, 0.86, 0.66), fin: rgb(0.89, 0.33, 0.25), eye: rgb(0.05, 0.045, 0.05), mouth: rgb(0.32, 0.09, 0.07),
  pebble: rgb(0.64, 0.57, 0.52), hull: rgb(0.79, 0.21, 0.17), rim: rgb(0.96, 0.88, 0.70), mast: rgb(0.54, 0.34, 0.20),
  sail: rgb(0.95, 0.91, 0.81), pearl: rgb(0.93, 0.90, 0.85), flag: rgb(0.93, 0.70, 0.22),
  weed: rgb(0.50, 0.62, 0.47), weed2: rgb(0.42, 0.60, 0.58), stone: rgb(0.63, 0.60, 0.65), stone2: rgb(0.70, 0.62, 0.57),
  coralStem: rgb(0.86, 0.76, 0.69), coralCap: rgb(0.82, 0.53, 0.49),
  fgPebble: rgb(0.68, 0.42, 0.25), fgLump: rgb(0.82, 0.58, 0.31),
  titleInk: '#2A1A12', titleRim: '#FBF1DE',
};

// Light rig in screen space (x right, y down, z toward the lens).
const KEY = norm3(-0.52, -0.64, 0.56);
const HALF = norm3(KEY[0], KEY[1], KEY[2] + 1);
const RIM = norm2(0.82, -0.57);
const KEY_COL = [1.0, 0.84, 0.64];
const FILL_SKY = [0.3, 0.4, 0.64];
const FILL_BOUNCE = [0.5, 0.36, 0.25];
const SSS_COL = [0.95, 0.24, 0.1];
const RIM_COL = [1.0, 0.64, 0.32];
const TOP_N = norm3(0, -0.994, 0.11);

function norm3(x, y, z) {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}
function norm2(x, y) {
  const l = Math.hypot(x, y) || 1;
  return [x / l, y / l];
}

// ---------------------------------------------------------------------------------------------
// Signed distance primitives (px). Each writes its outward gradient into G.
const G = { x: 0, y: -1 };

function sdEll(sh, x, y) {
  const dx = x - sh.x;
  const dy = y - sh.y;
  const lx = dx * sh.c + dy * sh.s;
  const ly = -dx * sh.s + dy * sh.c;
  const px = lx / sh.rx;
  const py = ly / sh.ry;
  const qx = px / sh.rx;
  const qy = py / sh.ry;
  const k0 = Math.sqrt(px * px + py * py);
  const k1 = Math.sqrt(qx * qx + qy * qy);
  if (k1 < 1e-9) {
    G.x = 0;
    G.y = -1;
    return -Math.min(sh.rx, sh.ry);
  }
  const gx = qx / k1;
  const gy = qy / k1;
  G.x = gx * sh.c - gy * sh.s;
  G.y = gx * sh.s + gy * sh.c;
  let d = (k0 * (k0 - 1)) / k1;
  if (sh.top !== undefined) {
    // Bowl: ellipse cut flat at `top`, corners rounded by a smooth max.
    const dt = sh.top - y;
    const k = sh.cut;
    const h = clamp(0.5 + (0.5 * (dt - d)) / k, 0, 1);
    d = d + (dt - d) * h + k * h * (1 - h);
    G.x = G.x * (1 - h);
    G.y = G.y + (-1 - G.y) * h;
  }
  return d;
}

function sdCap(sh, x, y) {
  const pax = x - sh.ax;
  const pay = y - sh.ay;
  const h = clamp((pax * sh.bax + pay * sh.bay) * sh.inv, 0, 1);
  const dx = pax - sh.bax * h;
  const dy = pay - sh.bay * h;
  const d = Math.sqrt(dx * dx + dy * dy) || 1e-6;
  G.x = dx / d;
  G.y = dy / d;
  return d - (sh.ra + (sh.rb - sh.ra) * h);
}

function sdPoly(sh, x, y) {
  let d = -1e9;
  let gx = 0;
  let gy = 0;
  for (const e of sh.edges) {
    const di = e.nx * x + e.ny * y - e.c;
    const h = clamp(0.5 + (0.5 * (di - d)) / sh.k, 0, 1);
    d = d + (di - d) * h + sh.k * h * (1 - h);
    gx += (e.nx - gx) * h;
    gy += (e.ny - gy) * h;
  }
  const l = Math.hypot(gx, gy) || 1;
  G.x = gx / l;
  G.y = gy / l;
  return d;
}

function E(x, y, rx, ry, rot = 0, extra = null) {
  return { fn: sdEll, x, y, rx: Math.max(0.5, rx), ry: Math.max(0.5, ry), c: Math.cos(rot), s: Math.sin(rot), ...extra,
    box: [x - Math.max(rx, ry), y - Math.max(rx, ry), x + Math.max(rx, ry), y + Math.max(rx, ry)] };
}
function C(ax, ay, bx, by, ra, rb = ra) {
  const bax = bx - ax;
  const bay = by - ay;
  const r = Math.max(ra, rb);
  return { fn: sdCap, ax, ay, bax, bay, inv: 1 / Math.max(1e-6, bax * bax + bay * bay), ra, rb,
    box: [Math.min(ax, bx) - r, Math.min(ay, by) - r, Math.max(ax, bx) + r, Math.max(ay, by) + r] };
}
function Pg(pts, k) {
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const edges = pts.map((a, i) => {
    const b = pts[(i + 1) % pts.length];
    let [nx, ny] = norm2(b[1] - a[1], -(b[0] - a[0]));
    if (nx * (cx - a[0]) + ny * (cy - a[1]) > 0) {
      nx = -nx;
      ny = -ny;
    }
    return { nx, ny, c: nx * a[0] + ny * a[1] };
  });
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { fn: sdPoly, edges, k, box: [Math.min(...xs) - k, Math.min(...ys) - k, Math.max(...xs) + k, Math.max(...ys) + k] };
}

/**
 * A part is one piece of clay: shapes smooth-unioned (blend px), inflated with a rounded profile of radius R.
 * mode: 'clay' own volume, 'patch' pressed flat sheet following the volume below, 'bead' glossy sphere,
 * 'groove' carved line, 'smear' faint thumb-smoothing mark.
 */
function part(shapes, mat, R, mode = 'clay', extra = null) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const sh of shapes) {
    box[0] = Math.min(box[0], sh.box[0]);
    box[1] = Math.min(box[1], sh.box[1]);
    box[2] = Math.max(box[2], sh.box[2]);
    box[3] = Math.max(box[3], sh.box[3]);
  }
  const pad = 8;
  return { shapes, mat, R: Math.max(0.5, R), mode, blend: 6, seam: mode === 'clay' || mode === 'patch', ao: mode !== 'bead' && mode !== 'smear',
    x0: box[0] - pad, y0: box[1] - pad, x1: box[2] + pad, y1: box[3] + pad, ...extra };
}

function partSd(p, x, y) {
  let d = 1e9;
  let gx = 0;
  let gy = -1;
  for (const sh of p.shapes) {
    const di = sh.fn(sh, x, y);
    if (d >= 1e8) {
      d = di;
      gx = G.x;
      gy = G.y;
      continue;
    }
    const k = p.blend;
    const h = clamp(0.5 + (0.5 * (d - di)) / k, 0, 1);
    d = d + (di - d) * h - k * h * (1 - h);
    gx += (G.x - gx) * h;
    gy += (G.y - gy) * h;
  }
  const l = Math.hypot(gx, gy) || 1;
  G.x = gx / l;
  G.y = gy / l;
  return d;
}

// ---------------------------------------------------------------------------------------------
// Lighting

const OUT = [0, 0, 0];

/** Linear-space clay shading: wide soft wrap key, warm-red terminator, cool sky fill, warm back rim, broad weak sheen. */
function shade(ar, ag, ab, nx, ny, nz, keyVis, fillVis, gloss, rimK = 1, coolK = 1) {
  const ndl = nx * KEY[0] + ny * KEY[1] + nz * KEY[2];
  let diff = clamp((ndl + 0.5) / 1.5, 0, 1);
  diff = diff * Math.sqrt(diff) * keyVis;
  const term = Math.exp(-(((ndl - 0.02) / 0.2) ** 2)) * keyVis;
  const up = clamp(0.62 - 0.55 * ny, 0, 1);
  const fr = (FILL_BOUNCE[0] + (FILL_SKY[0] - FILL_BOUNCE[0]) * up) * fillVis;
  const fg = (FILL_BOUNCE[1] + (FILL_SKY[1] - FILL_BOUNCE[1]) * up) * fillVis;
  const fb = (FILL_BOUNCE[2] + (FILL_SKY[2] - FILL_BOUNCE[2]) * up) * fillVis;
  const edge = clamp(1 - nz, 0, 1);
  // Warm back rim ringing the top and right of the silhouette, strongest toward the upper right.
  const rim = smoothstep(0.55, 0.95, edge) * clamp(0.25 + 0.75 * (nx * RIM[0] + ny * RIM[1]), 0, 1) * 1.2 * rimK;
  // Matte clay still reflects a little cool sky where the key does not reach: shadow sides read cool.
  const cool = (1 - diff) ** 2 * (0.06 + 0.12 * edge) * fillVis * coolK;
  const sss = term * 0.55;
  const nh = clamp(nx * HALF[0] + ny * HALF[1] + nz * HALF[2], 0, 1);
  let sheen = Math.pow(nh, 6) * 0.07 * keyVis;
  let r = ar * (KEY_COL[0] * diff + fr) + (0.65 * ar + 0.35) * SSS_COL[0] * sss + RIM_COL[0] * rim * (0.4 + ar) + cool * 0.5;
  let g = ag * (KEY_COL[1] * diff + fg) + (0.65 * ag + 0.35) * SSS_COL[1] * sss + RIM_COL[1] * rim * (0.4 + ag) + cool * 0.66;
  let b = ab * (KEY_COL[2] * diff + fb) + (0.65 * ab + 0.35) * SSS_COL[2] * sss + RIM_COL[2] * rim * (0.4 + ab) + cool;
  if (gloss) {
    // Only deliberately polished beads get a small, hard highlight plus a faint cool sky reflection.
    sheen = Math.pow(nh, 140) * 2.4 * keyVis + Math.pow(nh, 18) * 0.12;
    const env = 0.1 * (0.4 + 0.6 * up) * edge;
    r += env * 0.62;
    g += env * 0.72;
    b += env * 0.9;
  }
  OUT[0] = r + KEY_COL[0] * sheen;
  OUT[1] = g + KEY_COL[1] * sheen;
  OUT[2] = b + KEY_COL[2] * sheen;
}

/** Shadow ellipses live on the ground plane: x in px, depth stretched by the plate aspect (pz). */
function shadowVis(list, recv, x, y) {
  let key = 1;
  let fill = 1;
  for (const s of list) {
    if (s.recv !== recv) continue;
    const dx = x - s.x;
    const dz = (y - s.y) * s.pz;
    if (Math.abs(dx) > s.reach || Math.abs(dz) > s.reach) continue;
    const lx = dx * s.c + dz * s.s;
    const lz = -dx * s.s + dz * s.c;
    const d = (Math.sqrt((lx / s.a) ** 2 + (lz / s.b) ** 2) - 1) * Math.min(s.a, s.b);
    const cov = 1 - smoothstep(-s.pen, s.pen, d);
    key *= 1 - s.str * cov;
    fill *= 1 - s.ao * cov;
  }
  SV.key = key;
  SV.fill = fill;
}
const SV = { key: 1, fill: 1 };

// ---------------------------------------------------------------------------------------------
// Targets: the scene buffer S (display RGB) or a premultiplied RGBA layer.

function makeLayer(W, H, x0, y0, x1, y1) {
  const lx0 = clamp(Math.floor(x0), 0, W - 1);
  const ly0 = clamp(Math.floor(y0), 0, H - 1);
  const lx1 = clamp(Math.ceil(x1), 0, W - 1);
  const ly1 = clamp(Math.ceil(y1), 0, H - 1);
  const w = Math.max(1, lx1 - lx0 + 1);
  const h = Math.max(1, ly1 - ly0 + 1);
  return { x0: lx0, y0: ly0, w, h, d: new Float32Array(w * h * 4) };
}

function put(target, x, y, r, g, b, a) {
  if (target.S) {
    const i = (y * target.W + x) * 3;
    const S = target.S;
    S[i] = r + S[i] * (1 - a);
    S[i + 1] = g + S[i + 1] * (1 - a);
    S[i + 2] = b + S[i + 2] * (1 - a);
    return;
  }
  const L = target.L;
  const lx = x - L.x0;
  const ly = y - L.y0;
  if (lx < 0 || ly < 0 || lx >= L.w || ly >= L.h) return;
  const i = (ly * L.w + lx) * 4;
  const d = L.d;
  d[i] = r + d[i] * (1 - a);
  d[i + 1] = g + d[i + 1] * (1 - a);
  d[i + 2] = b + d[i + 2] * (1 - a);
  d[i + 3] = a + d[i + 3] * (1 - a);
}

function boxPass(src, dst, w, h, r, horizontal) {
  const inv = 1 / (2 * r + 1);
  const n = horizontal ? w : h;
  const lines = horizontal ? h : w;
  const step = horizontal ? 4 : w * 4;
  for (let l = 0; l < lines; l++) {
    const base = horizontal ? l * w * 4 : l * 4;
    for (let c = 0; c < 4; c++) {
      let acc = 0;
      for (let i = 0; i <= Math.min(r, n - 1); i++) acc += src[base + i * step + c];
      for (let i = 0; i < n; i++) {
        dst[base + i * step + c] = acc * inv;
        const add = i + r + 1;
        const sub = i - r;
        if (add < n) acc += src[base + add * step + c];
        if (sub >= 0) acc -= src[base + sub * step + c];
      }
    }
  }
}

/** Approximate gaussian blur (three box passes each way) of a premultiplied layer; returns a new layer. */
function blurLayer(L, sigma) {
  const out = { ...L, d: new Float32Array(L.d) };
  if (sigma < 0.35) return out;
  const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2));
  const tmp = new Float32Array(L.d.length);
  for (let it = 0; it < 3; it++) {
    boxPass(out.d, tmp, L.w, L.h, r, true);
    boxPass(tmp, out.d, L.w, L.h, r, false);
  }
  return out;
}

function compositeLayer(S, W, L, cocFn = null, L1 = null, L2 = null, s1 = 1, s2 = 2) {
  for (let ly = 0; ly < L.h; ly++) {
    const y = ly + L.y0;
    for (let lx = 0; lx < L.w; lx++) {
      const x = lx + L.x0;
      const i = (ly * L.w + lx) * 4;
      let r = L.d[i];
      let g = L.d[i + 1];
      let b = L.d[i + 2];
      let a = L.d[i + 3];
      if (cocFn) {
        const c = cocFn(x, y);
        let A = L.d;
        let B = L1.d;
        let w = 0;
        if (c <= s1) {
          w = c / s1;
        } else {
          A = L1.d;
          B = L2.d;
          w = Math.min(1, (c - s1) / (s2 - s1));
        }
        r = A[i] + (B[i] - A[i]) * w;
        g = A[i + 1] + (B[i + 1] - A[i + 1]) * w;
        b = A[i + 2] + (B[i + 2] - A[i + 2]) * w;
        a = A[i + 3] + (B[i + 3] - A[i + 3]) * w;
      }
      if (a <= 0.0005) continue;
      a = Math.min(1, a);
      const j = (y * W + x) * 3;
      S[j] = r + S[j] * (1 - a);
      S[j + 1] = g + S[j + 1] * (1 - a);
      S[j + 2] = b + S[j + 2] * (1 - a);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Clay object renderer

const SEAM_DARK = 0.58;
const AO_DARK = 0.42;

/** Fingerprint: partial whorl of fine ridges inside a small soft-edged pad (object-local px). */
function printAt(pr, lx, ly, out) {
  const dx = lx - pr.x;
  const dy = ly - pr.y;
  const d2 = dx * dx + dy * dy;
  if (d2 >= pr.r * pr.r) return false;
  const d = Math.sqrt(d2) || 1e-6;
  const u = dx * pr.c + dy * pr.s;
  const v = (-dx * pr.s + dy * pr.c) * 1.32;
  const rr = Math.sqrt(u * u + v * v) + 1.6 * Math.sin(Math.atan2(v, u) + pr.phase);
  const ridge = Math.sin((rr / pr.period) * Math.PI * 2);
  const cut = smoothstep(-0.35, 0.45, (u * pr.cutX + v * pr.cutY) / pr.r);
  const m = (1 - smoothstep(pr.r * 0.45, pr.r, d)) * cut * pr.str;
  out[0] = (dx / d) * ridge * m * 0.8;
  out[1] = (dy / d) * ridge * m * 0.8;
  out[2] = m * (0.5 + 0.5 * ridge);
  return m > 0.002;
}
const PRINT = [0, 0, 0];

function renderObject(obj, target, W, H, shadows) {
  if (!obj.parts.length) return;
  let bx0 = Infinity;
  let by0 = Infinity;
  let bx1 = -Infinity;
  let by1 = -Infinity;
  for (const p of obj.parts) {
    bx0 = Math.min(bx0, p.x0);
    by0 = Math.min(by0, p.y0);
    bx1 = Math.max(bx1, p.x1);
    by1 = Math.max(by1, p.y1);
  }
  const x0 = clamp(Math.floor(bx0), 0, W - 1);
  const x1 = clamp(Math.ceil(bx1), 0, W - 1);
  const y0 = clamp(Math.floor(by0), 0, H - 1);
  const y1 = clamp(Math.ceil(by1), 0, H - 1);
  if (bx1 < 0 || by1 < 0 || bx0 >= W || by0 >= H) return;
  const s = obj.s;
  const seamW = 2.3 * s;
  const aoW = 2.8 * s;
  const z = obj.z;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const lx = (x - obj.ox) / s;
      const ly = (y - obj.oy) / s;
      let wob = 0;
      let wobDone = false;
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;
      let nX = 0;
      let nY = 0;
      let nZ = 1;
      for (const p of obj.parts) {
        if (x < p.x0 || x > p.x1 || y < p.y0 || y > p.y1) continue;
        let sd = partSd(p, x, y);
        const gx = G.x;
        const gy = G.y;
        if (p.mode === 'clay' || p.mode === 'patch') {
          if (!wobDone) {
            // Hand-made outline: low-frequency bulges and dents, re-sculpted per drawing on touched pieces.
            wob = obj.wob > 0
              ? ((valueNoise3d(lx * 0.045, ly * 0.045, z * 0.73 + obj.seed) - 0.5) * 2 + (valueNoise3d(lx * 0.02, ly * 0.02, z * 0.2 + obj.seed + 5) - 0.5) * 2.6) * obj.wob * s
              : 0;
            wobDone = true;
          }
          sd += wob * (p.mode === 'patch' ? 0.6 : 1);
        }
        if (sd > 0.5) {
          if (p.ao && accA > 0 && sd < aoW * 3) {
            const f = 1 - AO_DARK * Math.exp(-sd / aoW) * (p.aoK ?? 1);
            accR *= f;
            accG *= f;
            accB *= f;
          }
          continue;
        }
        const alpha = clamp(0.5 - sd, 0, 1);
        let ar = p.mat[0];
        let ag = p.mat[1];
        let ab = p.mat[2];
        let nx;
        let ny;
        let nz;
        let gloss = false;
        if (p.mode === 'bead') {
          const sh = p.shapes[0];
          const ux = (x - sh.x) / sh.rx;
          const uy = (y - sh.y) / sh.ry;
          const q = clamp(1 - ux * ux - uy * uy, 0, 1);
          nx = ux;
          ny = uy;
          nz = Math.sqrt(q);
          gloss = true;
        } else if (p.mode === 'groove' || p.mode === 'smear') {
          const depth = p.mode === 'groove' ? 0.75 : 0.28;
          nx = nX - gx * depth;
          ny = nY - gy * depth;
          nz = nZ;
          const keep = p.mode === 'groove' ? 0.42 : 0.9;
          const tint = p.mode === 'groove' ? p.mat : [accR, accG, accB];
          if (accA > 0) {
            ar = lerp(tint[0], accR / accA, keep);
            ag = lerp(tint[1], accG / accA, keep);
            ab = lerp(tint[2], accB / accA, keep);
          }
          // Groove/smear shade is applied to the already lit surface colour (display space).
          const l = 1 / (Math.hypot(nx, ny, nz) || 1);
          const lit = clamp(0.55 + 0.9 * ((nx * KEY[0] + ny * KEY[1]) * l), 0.25, 1.25);
          const k = p.mode === 'groove' ? 0.55 : 1;
          const cr = ar * lit * k;
          const cg = ag * lit * k;
          const cb = ab * lit * k;
          const a = alpha * (p.mode === 'groove' ? 1 : 0.55);
          accR = cr * a + accR * (1 - a);
          accG = cg * a + accG * (1 - a);
          accB = cb * a + accB * (1 - a);
          accA = a + accA * (1 - a);
          continue;
        } else {
          const q = -sd;
          const t = q >= p.R ? 0 : Math.min(1, 1 - q / p.R);
          const tn = Math.sqrt(Math.max(0, 1 - t * t));
          if (p.mode === 'patch' && accA > 0) {
            nx = nX + t * gx * 0.9;
            ny = nY + t * gy * 0.9;
            nz = nZ;
          } else {
            nx = t * gx;
            ny = t * gy;
            nz = tn;
          }
          // Gentle uneven surface: never mirror-smooth, never even noise.
          if (obj.bump > 0) {
            // Broad thumb dents keep their place (slow drift per drawing); finer unevenness re-rolls each drawing.
            nx += (valueNoise3d(lx * 0.028, ly * 0.028, z * 0.12 + 3 + obj.seed) - 0.5) * obj.bump * 2.2;
            ny += (valueNoise3d(lx * 0.028, ly * 0.028, z * 0.12 + 7 + obj.seed) - 0.5) * obj.bump * 2.2;
            nx += (valueNoise3d(lx * 0.07, ly * 0.07, z * 0.61 + 11 + obj.seed) - 0.5) * obj.bump;
            ny += (valueNoise3d(lx * 0.07, ly * 0.07, z * 0.61 + 29 + obj.seed) - 0.5) * obj.bump;
          }
          for (const pr of obj.prints) {
            if (printAt(pr, lx, ly, PRINT)) {
              nx += PRINT[0];
              ny += PRINT[1];
              const dark = 1 - 0.15 * PRINT[2];
              ar *= dark;
              ag *= dark;
              ab *= dark;
            }
          }
          if (obj.pits > 0) {
            const cx = Math.floor(lx / 4);
            const cy = Math.floor(ly / 4);
            const hp = hash2d(cx, cy, obj.pitSeed);
            if (hp < obj.pits) {
              const px = (cx + 0.5 + (hash2d(cx, cy, obj.pitSeed + 5) - 0.5)) * 4;
              const py = (cy + 0.5 + (hash2d(cx, cy, obj.pitSeed + 9) - 0.5)) * 4;
              const dd = Math.hypot(lx - px, ly - py);
              const pr = 1.0 + (hp / obj.pits) * 0.7;
              if (dd < pr) {
                const f = 0.6 + 0.4 * (dd / pr);
                ar *= f;
                ag *= f;
                ab *= f;
                nx -= ((lx - px) / (dd || 1)) * 0.5;
                ny -= ((ly - py) / (dd || 1)) * 0.5;
              }
            }
          }
        }
        const l = 1 / (Math.hypot(nx, ny, nz) || 1);
        nx *= l;
        ny *= l;
        nz *= l;
        let keyVis = 1;
        let fillVis = 1;
        if (p.recv && ny < -0.35) {
          shadowVis(shadows, p.recv, x, y);
          const w = smoothstep(-0.35, -0.75, ny);
          keyVis = lerp(1, SV.key, w);
          fillVis = lerp(1, SV.fill, w);
        }
        shade(ar * ar, ag * ag, ab * ab, nx, ny, nz, keyVis, fillVis, gloss);
        let cr = Math.sqrt(Math.max(0, OUT[0]));
        let cg = Math.sqrt(Math.max(0, OUT[1]));
        let cb = Math.sqrt(Math.max(0, OUT[2]));
        if (p.seam && accA > 0.3 && sd > -seamW * 2) {
          // Shallow dark seam where one colour block is pressed onto another.
          const f = 1 - SEAM_DARK * (1 - smoothstep(-seamW * 1.6, -seamW * 0.2, -sd - seamW)) * (p.seamK ?? 1);
          cr *= f;
          cg *= f;
          cb *= f;
        }
        accR = cr * alpha + accR * (1 - alpha);
        accG = cg * alpha + accG * (1 - alpha);
        accB = cb * alpha + accB * (1 - alpha);
        accA = alpha + accA * (1 - alpha);
        if (alpha > 0.5) {
          nX = nx;
          nY = ny;
          nZ = nz;
        }
      }
      if (accA > 0.002) put(target, x, y, accR, accG, accB, Math.min(1, accA));
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Scene building (design px -> screen via a per-layer dolly transform)

function makeTf(cam, k, ox, oy, factor) {
  const s = 1 + (cam.push - 1) * factor;
  return {
    s: s * k,
    x: (X) => (cam.cx + (X - cam.cx) * s) * k + ox,
    y: (Y) => (cam.cy + (Y - cam.cy) * s) * k + oy,
  };
}

function makePrint(x, y, r, ang, seed, str = 1.4) {
  const cutAng = ang + 1.2 + hash1d(seed, 5) * 2;
  return { x, y, r, c: Math.cos(ang), s: Math.sin(ang), phase: hash1d(seed, 7) * 6.283, period: 3.8, cutX: Math.cos(cutAng), cutY: Math.sin(cutAng), str };
}

function mixRgb(a, b, t) {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

function buildKun(st, tf, body) {
  const k = st.kun;
  const fx = k.x + k.jx;
  const fy = k.y + k.jy;
  const cl = Math.cos(k.lean);
  const sl = Math.sin(k.lean);
  const P = (lx, ly) => {
    const ax = lx * k.sx * KUN_SCALE;
    const ay = ly * k.sy * KUN_SCALE;
    return [tf.x(fx + ax * cl - ay * sl), tf.y(fy + ax * sl + ay * cl)];
  };
  const S = tf.s * KUN_SCALE;
  const m = Math.sqrt(k.sx * k.sy) * S;
  const ell = (lx, ly, rx, ry, rot = 0) => {
    const [x, y] = P(lx, ly);
    return E(x, y, rx * k.sx * S, ry * k.sy * S, k.lean + rot);
  };
  const cap = (ax, ay, bx, by, ra, rb = ra) => {
    const a = P(ax, ay);
    const b = P(bx, by);
    return C(a[0], a[1], b[0], b[1], ra * m, rb * m);
  };
  const poly = (pts, rk) => Pg(pts.map(([lx, ly]) => P(lx, ly)), rk * m);
  const feet = mixRgb(body, [0.35, 0.12, 0.04], 0.22);
  const shoulder = [58, -116];
  const hand = [shoulder[0] + Math.cos(k.arm) * 50, shoulder[1] + Math.sin(k.arm) * 50];
  const fShoulder = [-46, -118];
  const fHand = [fShoulder[0] + Math.cos(k.farArm) * 42, fShoulder[1] + Math.sin(k.farArm) * 42];
  const [ex, ey] = k.eye;
  const parts = [
    part([poly([[-56, -102], [-116, -142], [-134, -92], [-122, -44], [-58, -60]], 12)], PAL.fin, 16 * m),
    part([cap(fShoulder[0], fShoulder[1], fHand[0], fHand[1], 15, 13)], body, 14 * m),
    { ...part([ell(0, -86, 76, 86), ell(10, -180, 64, 60)], body, 60 * m), blend: 26 * m },
    part([ell(22, -76, 40, 50)], PAL.belly, 6 * m, 'patch'),
    part([cap(40, -112, 30, -100, 1.6), cap(53, -108, 50, -95, 1.5), cap(35, -130, 24, -134, 1.5)], body, 2, 'smear'),
    part([poly([[-24, -226], [-50, -266], [-10, -262], [20, -238]], 10)], PAL.fin, 12 * m),
    part([ell(-28, -10, 31, 14), ell(36, -10, 31, 14)], feet, 13 * m),
    part([cap(shoulder[0], shoulder[1], hand[0], hand[1], 16, 14)], body, 15 * m),
  ];
  if (k.blink) {
    parts.push(part([cap(22, -189, 38, -187, 2.4), cap(53, -185, 67, -183, 2.2)], PAL.eye, 2, 'groove'));
  } else {
    const e1 = P(30 + ex, -190 + ey);
    const e2 = P(60 + ex * 0.8, -186 + ey);
    parts.push(part([E(e1[0], e1[1], 8.5 * m, 8.5 * m)], PAL.eye, 8, 'bead'));
    parts.push(part([E(e2[0], e2[1], 7.5 * m, 7.5 * m)], PAL.eye, 8, 'bead'));
  }
  if (k.mouthO) {
    parts.push(part([ell(50, -158, 6, 7)], PAL.mouth, 2, 'groove'));
  } else {
    parts.push(part([cap(38, -161, 48, -155, 2.2), cap(48, -155, 60, -158, 2.2)], PAL.mouth, 2, 'groove'));
  }
  // Fingerprint pads re-pressed every drawing: positions and whorl phase shift slightly.
  const d = st.boilZ;
  const jit = (i, a) => (hash1d(d * 7 + i, 41 + a) - 0.5) * 6;
  const prints = [
    makePrint(-38 + jit(0, 0), -58 + jit(0, 1), 27, 0.6 + jit(0, 2) * 0.05, d * 3 + 1),
    makePrint(-20 + jit(1, 0), -210 + jit(1, 1), 22, 2.1 + jit(1, 2) * 0.05, d * 3 + 2),
    makePrint(54 + jit(2, 0), -34 + jit(2, 1), 20, -0.9 + jit(2, 2) * 0.05, d * 3 + 3, 1.2),
  ].map((pr) => ({ ...pr, x: pr.x * k.sx, y: pr.y * k.sy }));
  const [ox, oy] = P(0, 0);
  return { parts, ox, oy, s: S, z: d, seed: 3.7, wob: 2.6, bump: 0.26, prints, pits: 0.045, pitSeed: 911 };
}

function buildBoat(st, tf) {
  const b = st.boat;
  const ca = Math.cos(b.angle);
  const sa = Math.sin(b.angle);
  const { pivotX, pivotY } = SET.boat;
  const P = (x, y) => {
    const dx = x - pivotX;
    const dy = y - pivotY;
    return [tf.x(pivotX + dx * ca - dy * sa + b.jx), tf.y(pivotY + dx * sa + dy * ca + b.dy + b.jy)];
  };
  const S = tf.s;
  const ell = (x, y, rx, ry, extra = null) => {
    const [px, py] = P(x, y);
    return E(px, py, rx * S, ry * S, b.angle, extra);
  };
  const cap = (ax, ay, bx, by, ra, rb = ra) => {
    const a = P(ax, ay);
    const c = P(bx, by);
    return C(a[0], a[1], c[0], c[1], ra * S, rb * S);
  };
  const poly = (pts, rk) => Pg(pts.map(([x, y]) => P(x, y)), rk * S);
  const bt = SET.boat;
  const hullTop = P(bt.x, bt.top)[1];
  const hull = ell(bt.x, bt.y, bt.rx, bt.ry, { top: hullTop, cut: 7 * S });
  const [ox, oy] = P(bt.x, bt.y);
  const back = {
    parts: [
      part([cap(850, 470, 850, 198, 6.5, 5.5)], PAL.mast, 6 * S),
      part([poly([[862, 216], [864, 410], [974, 400]], 10)], PAL.sail, 7 * S),
      part([poly([[856, 206], [902, 196], [856, 184]], 6)], PAL.flag, 5 * S),
      part([E(...P(850, 186), 10 * S, 10 * S)], PAL.pearl, 10, 'bead'),
    ],
    ox, oy, s: S, z: 0, seed: 1.3, wob: 1.4, bump: 0.2,
    prints: [makePrint(930 - bt.x, 330 - bt.y, 22, 1.1, 71, 1.1)], pits: 0.03, pitSeed: 313,
  };
  const front = {
    parts: [
      part([hull], PAL.hull, 44 * S),
      { ...part([cap(668, 444, 820, 452, 9.5), cap(820, 452, 972, 444, 9.5)], PAL.rim, 9.5 * S), blend: 10 * S },
      part([ell(752, 488, 9, 9), ell(820, 492, 9, 9), ell(888, 488, 9, 9)], PAL.rim, 4 * S, 'patch'),
    ],
    ox, oy, s: S, z: 0, seed: 2.9, wob: 2.2, bump: 0.24,
    prints: [makePrint(-96, 30, 26, 0.4, 81), makePrint(70, 16, 21, 2.4, 82, 1.1)], pits: 0.04, pitSeed: 517,
  };
  return { back, front };
}

function buildPebble(tf) {
  const pb = SET.pebble;
  const x = tf.x(pb.x);
  const y = tf.y(pb.y);
  return {
    parts: [part([E(x, y, pb.rx * tf.s, pb.ry * tf.s, -0.03)], PAL.pebble, 27 * tf.s, 'clay', { recv: 'pebble' })],
    ox: x, oy: y, s: tf.s, z: 0, seed: 5.1, wob: 2.0, bump: 0.2,
    prints: [makePrint(-26, -6, 20, 0.9, 91, 1.2)], pits: 0.05, pitSeed: 77,
  };
}

function buildMidPieces(tf) {
  const S = tf.s;
  const cap = (ax, ay, bx, by, ra, rb = ra) => C(tf.x(ax), tf.y(ay), tf.x(bx), tf.y(by), ra * S, rb * S);
  const ell = (x, y, rx, ry, rot = 0) => E(tf.x(x), tf.y(y), rx * S, ry * S, rot);
  const obj = (parts, ax, ay, seed, prints = []) => ({ parts, ox: tf.x(ax), oy: tf.y(ay), s: S, z: 0, seed, wob: 1.2, bump: 0.12, prints, pits: 0.04, pitSeed: 50 + seed });
  return [
    obj([
      { ...part([cap(232, 488, 222, 430, 15, 13), cap(222, 430, 240, 372, 13, 11), cap(240, 372, 226, 318, 11, 7)], PAL.weed, 12 * S), blend: 8 * S },
      part([cap(226, 440, 262, 402, 9, 6)], PAL.weed, 8 * S),
    ], 232, 488, 21, [makePrint(-8, -70, 14, 0.3, 23)]),
    obj([part([ell(330, 462, 46, 21)], PAL.stone, 18 * S)], 330, 462, 22),
    obj([part([ell(380, 466, 28, 14, 0.08)], PAL.stone2, 12 * S)], 380, 466, 23),
    obj([
      part([cap(1004, 478, 1002, 430, 12, 10)], PAL.coralStem, 11 * S),
      part([ell(1002, 420, 42, 23)], PAL.coralCap, 20 * S),
    ], 1002, 470, 24, [makePrint(-14, -52, 12, 1.4, 26, 0.8)]),
    obj([
      { ...part([cap(1062, 488, 1070, 438, 13, 11), cap(1070, 438, 1056, 388, 11, 7)], PAL.weed2, 11 * S), blend: 8 * S },
    ], 1062, 488, 25),
  ];
}

function buildForeground(tf) {
  const S = tf.s;
  return [
    { parts: [part([E(tf.x(70), tf.y(742), 210 * S, 118 * S, 0.1)], PAL.fgPebble, 90 * S)],
      ox: tf.x(70), oy: tf.y(742), s: S, z: 0, seed: 7, wob: 2, bump: 0.12, prints: [], pits: 0, pitSeed: 1 },
    { parts: [part([E(tf.x(1236), tf.y(752), 130 * S, 82 * S, -0.15)], PAL.fgLump, 60 * S)],
      ox: tf.x(1236), oy: tf.y(752), s: S, z: 0, seed: 8, wob: 2, bump: 0.12, prints: [], pits: 0, pitSeed: 2 },
  ];
}

/** Ground-plane shadows: soft (penumbra ~ 1/10 object width) key shadows plus narrow dark contact occlusion. */
function buildShadows(st, tf, plateGeo) {
  const pz = plateGeo.rx / plateGeo.ry;
  const S = tf.s;
  // Key light horizontal travel on the ground: to the right and away from camera.
  const dirX = 0.67;
  const dirZ = -0.74;
  const rot = Math.atan2(dirZ, dirX);
  const list = [];
  const add = (gx, gy, w, h, alt, recv = 'plate', contact = true, strength = 0.88) => {
    const lift = Math.max(0, alt);
    const L = (h * 0.84) / 2;
    const off = L + lift * 0.84;
    const cx = tf.x(gx) + dirX * off * S;
    const cy = tf.y(gy) + (dirZ * off * S) / pz;
    const fade = 1 / (1 + lift / 140);
    list.push({ recv, x: cx, y: cy, pz, a: (L + w * 0.32) * S, b: w * 0.5 * S, c: Math.cos(rot), s: Math.sin(rot),
      pen: (w * 0.1 + lift * 0.06) * S, str: strength * fade, ao: 0.22 * fade, reach: (L + w + lift) * S * 1.6 });
    if (contact && lift < 6) {
      // Narrow dark contact band: peeks out a few px in front of the base.
      list.push({ recv, x: tf.x(gx), y: tf.y(gy) + 2.5 * S, pz, a: w * 0.5 * S, b: w * 0.42 * S, c: 1, s: 0,
        pen: 3 * S, str: 0.62, ao: 0.72, reach: w * S * 1.2 });
    }
  };
  const k = st.kun;
  const plateFeetY = SET.sandFeet.y;
  if (!k.inBoat) {
    const alt = plateFeetY - k.y;
    add(k.x + k.jx, plateFeetY, 150 * KUN_SCALE, 245 * KUN_SCALE * k.sy, alt, 'plate', alt < 6);
    if (k.surface === 'pebble') {
      const altP = SET.pebbleFeet.y - k.y;
      if (altP < 40) {
        list.push({ recv: 'pebble', x: tf.x(k.x + k.jx), y: tf.y(SET.pebbleFeet.y - 1), pz: 3, a: 70 * S, b: 40 * S, c: 1, s: 0,
          pen: (4 + altP * 0.3) * S, str: 0.6 / (1 + altP / 20), ao: 0.45 / (1 + altP / 10), reach: 120 * S });
      }
    }
  }
  add(SET.pebble.x, SET.pebble.y + SET.pebble.ry - 4, 132, 56, 0);
  add(SET.boat.x, SET.boat.y + SET.boat.ry - 8, 300, 82, 0);
  add(905, 516, 110, 300, 40, 'plate', false, 0.42);
  for (const [x, y, w, h] of [[232, 488, 40, 170], [330, 477, 92, 42], [380, 478, 56, 28], [1003, 478, 84, 80], [1062, 488, 30, 100]]) {
    add(x, y, w, h, 0, 'plate', true, 0.6);
  }
  return list;
}

function plateGeometry(tf) {
  const p = SET.plate;
  return { cx: tf.x(p.cx), cy: tf.y(p.cy), rx: p.rx * tf.s, ry: p.ry * tf.s, thick: p.thick * tf.s, lip: p.lip * tf.s, s: tf.s };
}

/** Sand-clay plate: thick, rolled rim, unevenly kneaded light/dark patches, prints, pits and received shadows. */
function renderPlate(L, W, H, geo, shadows, tf) {
  const { cx, cy, rx, ry, thick, lip, s } = geo;
  const top = E(cx, cy, rx, ry);
  const bot = E(cx, cy + thick, rx * 0.99, ry);
  const pz = rx / ry;
  const prints = [
    makePrint(-150, 28, 22, 0.4, 301), makePrint(240, 34, 20, 2.0, 302, 0.8),
    makePrint(-310, 60, 18, 1.2, 303, 0.8), makePrint(60, 70, 20, 2.8, 304, 0.7),
  ];
  const y0 = Math.max(0, Math.floor(cy - ry - 6));
  const y1 = Math.min(H - 1, Math.ceil(cy + ry + thick + 6));
  const x0 = Math.max(0, Math.floor(cx - rx - 6));
  const x1 = Math.min(W - 1, Math.ceil(cx + rx + 6));
  const target = { L };
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const u = dx / rx;
      if (Math.abs(u) > 1.03) continue;
      const lx = dx / s;
      const ly = (y - cy) / s;
      const dTop = sdEll(top, x, y);
      const dBot = sdEll(bot, x, y);
      const rdx = Math.abs(dx) - rx;
      const rdy = Math.max(cy - y, y - (cy + thick));
      const dRect = Math.min(Math.max(rdx, rdy), 0) + Math.hypot(Math.max(rdx, 0), Math.max(rdy, 0));
      let sd = Math.min(dTop, dBot, dRect);
      sd += (valueNoise2d(lx * 0.03, ly * 0.05, 4) - 0.5) * 3.2 * s;
      if (sd > 0.5) continue;
      const alpha = clamp(0.5 - sd, 0, 1);
      const f = Math.sqrt(Math.max(0, 1 - u * u));
      const yF = cy + ry * f;
      const v = (y - yF) / lip;
      let nx;
      let ny;
      let nz;
      let onTop = false;
      const wn = clamp(u * 0.92, -0.97, 0.97);
      const wallN = [wn, 0.06, Math.sqrt(1 - wn * wn)];
      if (v < -1) {
        [nx, ny, nz] = TOP_N;
        onTop = true;
        if (dTop > -lip * 0.8 && y < cy) {
          // Back rim rolls away from the lens.
          const w = smoothstep(-lip * 0.8, 0, dTop);
          ny -= w * 0.1;
          nz -= w * 0.25;
        }
      } else if (v < 1) {
        const a = ((v + 1) / 2) * Math.PI * 0.5;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        nx = TOP_N[0] * ca + wallN[0] * sa;
        ny = TOP_N[1] * ca + wallN[1] * sa;
        nz = TOP_N[2] * ca + wallN[2] * sa;
        onTop = v < 0;
      } else {
        [nx, ny, nz] = wallN;
        const yB = yF + thick;
        const under = smoothstep(yB - 12 * s, yB + 2 * s, y);
        ny += under * 0.9;
        nz -= under * 0.4;
      }
      // Plane coordinates: the top surface is foreshortened by the low camera.
      const ppx = lx;
      const ppz = onTop ? ly * pz * 0.5 : ly * 1.2 + 400;
      const warp = fbm2d(ppx * 0.004 + 3.1, ppz * 0.004, { octaves: 2, seed: 77 });
      const band = Math.sin(ppx * 0.011 + ppz * 0.004 + warp * 9.0);
      let alb = mixRgb(PAL.sand, PAL.caramel, smoothstep(0.35, 0.95, band) * 0.55);
      alb = mixRgb(alb, PAL.sandCream, smoothstep(-0.55, -0.95, band) * 0.5);
      const blot = valueNoise2d(ppx * 0.012, ppz * 0.012, 131);
      alb = mixRgb(alb, PAL.caramel, smoothstep(0.62, 0.78, blot) * 0.3);
      nx += (valueNoise2d(ppx * 0.05, ppz * 0.05, 7) - 0.5) * 0.14;
      ny += (valueNoise2d(ppx * 0.05, ppz * 0.05, 9) - 0.5) * 0.14;
      for (const pr of prints) {
        if (printAt(pr, lx, ly * (onTop ? 2.2 : 1), PRINT)) {
          nx += PRINT[0];
          ny += PRINT[1] * 0.5;
          const dark = 1 - 0.07 * PRINT[2];
          alb = [alb[0] * dark, alb[1] * dark, alb[2] * dark];
        }
      }
      const pcx = Math.floor(ppx / 3);
      const pcy = Math.floor((onTop ? ppz * 0.25 : ppz) / 3);
      const hp = hash2d(pcx, pcy, 4242);
      if (hp < 0.035) {
        const qx = (pcx + 0.5) * 3;
        const qz = (pcy + 0.5) * 3;
        const dd = Math.hypot(ppx - qx, (onTop ? ppz * 0.25 : ppz) - qz);
        if (dd < 1.1) {
          const k = 0.75 + 0.25 * dd;
          alb = [alb[0] * k, alb[1] * k, alb[2] * k];
        }
      }
      const l = 1 / (Math.hypot(nx, ny, nz) || 1);
      nx *= l;
      ny *= l;
      nz *= l;
      let keyVis = 1;
      let fillVis = 1;
      if (onTop) {
        shadowVis(shadows, 'plate', x, y);
        keyVis = SV.key;
        fillVis = SV.fill;
      }
      shade(alb[0] * alb[0], alb[1] * alb[1], alb[2] * alb[2], nx, ny, nz, keyVis, fillVis, false, 0.5, 0.3);
      const r = Math.sqrt(Math.max(0, OUT[0]));
      const g = Math.sqrt(Math.max(0, OUT[1]));
      const b = Math.sqrt(Math.max(0, OUT[2]));
      put(target, x, y, r * alpha, g * alpha, b * alpha, alpha);
    }
  }
}

/** Circle of confusion (px) across the plate: sharp on the hero line, soft behind, strongly soft at the front lip. */
function makePlateCoc(geo, zFocus, gain) {
  const { cx, cy, rx, ry, thick } = geo;
  return (x, y) => {
    const u = clamp((x - cx) / rx, -1, 1);
    const f = Math.sqrt(1 - u * u);
    const yF = cy + ry * f;
    const zf = y <= yF ? (y - cy) / ry : f + ((y - yF) / thick) * 0.25;
    const dz = zf - zFocus;
    const band = 0.12;
    const c = dz > 0 ? Math.max(0, dz - band) * 14 : Math.max(0, -dz - band) * 3.6;
    return c * gain;
  };
}

// ---------------------------------------------------------------------------------------------
// Backdrop: fully defocused, cool and pale; bright centre; warm-dark table edge below.

const BOKEH = [
  [120, 90, 56, 1, 0.3], [262, 206, 38, 0, 0.24], [420, 66, 70, 0, 0.2], [566, 176, 32, 1, 0.24],
  [770, 58, 46, 0, 0.2], [884, 236, 60, 1, 0.16], [1182, 106, 58, 0, 0.24], [1236, 268, 36, 1, 0.26],
  [332, 302, 30, 0, 0.22], [988, 318, 44, 1, 0.16], [58, 330, 50, 0, 0.18], [1094, 204, 28, 1, 0.28],
  [640, 300, 52, 1, 0.13],
];
const BOKEH_COL = [[0.86, 0.94, 1.0], [1.0, 0.95, 0.84]];

function renderBackdrop(S, W, H, cam, k, ox, oy) {
  const sBg = 1 + (cam.push - 1) * 0.35;
  for (let y = 0; y < H; y++) {
    const Y = cam.cy + ((y + 0.5 - oy) / k - cam.cy) / sBg;
    for (let x = 0; x < W; x++) {
      const X = cam.cx + ((x + 0.5 - ox) / k - cam.cx) / sBg;
      const sky = smoothstep(0, 340, Y);
      let r = lerp(0.66, 0.85, sky);
      let g = lerp(0.74, 0.87, sky);
      let b = lerp(0.83, 0.88, sky);
      const horizon = 368 - 22 * (0.5 + 0.5 * Math.cos(((X - 120) / 210) * Math.PI));
      const sea = smoothstep(horizon - 34, horizon + 34, Y);
      const deep = smoothstep(390, 540, Y);
      r = lerp(r, lerp(0.57, 0.48, deep), sea);
      g = lerp(g, lerp(0.7, 0.62, deep), sea);
      b = lerp(b, lerp(0.75, 0.69, deep), sea);
      const ice = 1 - smoothstep(0.5, 1.3, ((X - 170) / 175) ** 2 + ((Y - 350) / 100) ** 2);
      r = lerp(r, 0.86, ice * 0.8);
      g = lerp(g, 0.91, ice * 0.8);
      b = lerp(b, 0.93, ice * 0.8);
      const rock = 1 - smoothstep(0.5, 1.4, ((X - 1130) / 200) ** 2 + ((Y - 378) / 82) ** 2);
      r = lerp(r, 0.6, rock * 0.55);
      g = lerp(g, 0.62, rock * 0.55);
      b = lerp(b, 0.71, rock * 0.55);
      const moon = 1 - smoothstep(52, 80, Math.hypot(X - 1010, Y - 150));
      r = lerp(r, 0.95, moon * 0.75);
      g = lerp(g, 0.94, moon * 0.75);
      b = lerp(b, 0.88, moon * 0.75);
      const glow = Math.exp(-(((X - 690) / 430) ** 2) - ((Y - 300) / 250) ** 2);
      r += 0.1 * glow;
      g += 0.09 * glow;
      b += 0.06 * glow;
      for (const [bx, by, br, warm, ba] of BOKEH) {
        const dd = Math.hypot(X - bx, Y - by);
        if (dd > br + 6) continue;
        const a = ba * (1 - smoothstep(br * 0.84, br + 4, dd)) * (0.82 + 0.18 * smoothstep(br * 0.5, br * 0.92, dd));
        const c = BOKEH_COL[warm];
        r = 1 - (1 - r) * (1 - c[0] * a);
        g = 1 - (1 - g) * (1 - c[1] * a);
        b = 1 - (1 - b) * (1 - c[2] * a);
      }
      const table = smoothstep(530, 572, Y);
      if (table > 0) {
        const tt = smoothstep(560, 720, Y);
        const hi = Math.exp(-(((Y - 600) / 30) ** 2)) * 0.05;
        r = lerp(r, lerp(0.44, 0.25, tt) + hi, table);
        g = lerp(g, lerp(0.31, 0.16, tt) + hi * 0.8, table);
        b = lerp(b, lerp(0.22, 0.11, tt) + hi * 0.6, table);
      }
      const i = (y * W + x) * 3;
      S[i] = r;
      S[i + 1] = g;
      S[i + 2] = b;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Lens pass: warm highlight bloom, warm/cool split, warm-brown vignette, per-drawing flicker and grain.

/** Shared macro-lens finish on a display-space RGB float buffer; returns RGBA bytes (alpha from `alphaSrc` or opaque). */
export function lensPass(S, W, H, st, alphaSrc = null) {
  const p = st.params;
  const out = new Uint8ClampedArray(W * H * 4);
  const bw = Math.max(1, Math.ceil(W / 4));
  const bh = Math.max(1, Math.ceil(H / 4));
  const bl = { x0: 0, y0: 0, w: bw, h: bh, d: new Float32Array(bw * bh * 4) };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      const lum = 0.2126 * S[i] + 0.7152 * S[i + 1] + 0.0722 * S[i + 2];
      const w = smoothstep(0.7, 1.0, lum) / 16;
      if (w <= 0) continue;
      const j = ((y >> 2) * bw + (x >> 2)) * 4;
      bl.d[j] += S[i] * w;
      bl.d[j + 1] += S[i + 1] * w;
      bl.d[j + 2] += S[i + 2] * w;
    }
  }
  const bloom = blurLayer(bl, 3).d;
  const fl = st.flicker;
  const seed = st.grainSeed;
  const vig = p.vignette;
  const grain = p.grainAmount;
  for (let y = 0; y < H; y++) {
    const fy = clamp((y + 0.5) / 4 - 0.5, 0, bh - 1);
    const by0 = Math.floor(fy);
    const by1 = Math.min(bh - 1, by0 + 1);
    const ty = fy - by0;
    const vy = ((y + 0.5) / H) * 2 - 1;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      const fx = clamp((x + 0.5) / 4 - 0.5, 0, bw - 1);
      const bx0 = Math.floor(fx);
      const bx1 = Math.min(bw - 1, bx0 + 1);
      const tx = fx - bx0;
      const a00 = (by0 * bw + bx0) * 4;
      const a10 = (by0 * bw + bx1) * 4;
      const a01 = (by1 * bw + bx0) * 4;
      const a11 = (by1 * bw + bx1) * 4;
      const bil = (c) => lerp(lerp(bloom[a00 + c], bloom[a10 + c], tx), lerp(bloom[a01 + c], bloom[a11 + c], tx), ty);
      let r = S[i] + bil(0) * 0.42;
      let g = S[i + 1] + bil(1) * 0.36;
      let b = S[i + 2] + bil(2) * 0.26;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const hi = smoothstep(0.55, 0.95, lum);
      const lo = 1 - smoothstep(0.1, 0.42, lum);
      r += 0.03 * hi - 0.008 * lo;
      g += 0.008 * hi;
      b += -0.03 * hi + 0.016 * lo;
      const vx = ((x + 0.5) / W) * 2 - 1;
      const v = vig * smoothstep(0.2, 1.85, vx * vx * 0.85 + vy * vy);
      r *= 1 - v * 0.4;
      g *= 1 - v * 0.55;
      b *= 1 - v * 0.64;
      r *= fl;
      g *= fl;
      b *= fl;
      const n = (hash2d(x, y, seed) - 0.5) + 0.6 * (hash2d(x >> 1, y >> 1, seed + 97) - 0.5);
      const amp = grain * (0.55 + 0.45 * (1 - Math.abs(2 * lum - 1)));
      r += n * amp;
      g += n * amp * 0.96;
      b += n * amp * 0.92;
      const o = (y * W + x) * 4;
      out[o] = Math.round(shoulder(r) * 255);
      out[o + 1] = Math.round(shoulder(g) * 255);
      out[o + 2] = Math.round(shoulder(b) * 255);
      out[o + 3] = alphaSrc ? alphaSrc[o + 3] : 255;
    }
  }
  return out;
}

function shoulder(c) {
  if (c <= 0.84) return c;
  return 0.84 + (c - 0.84) / (1 + (c - 0.84) * 6);
}

// ---------------------------------------------------------------------------------------------
// Whole frame

/** Render one stop-frame drawing to RGBA bytes in pure JS (no canvas); the on-screen title is added by renderCanvas. */
export function renderFrameRgba(st, size) {
  const [W, H] = size;
  const k = Math.min(W / DESIGN_W, H / DESIGN_H);
  const ox = (W - DESIGN_W * k) / 2;
  const oy = (H - DESIGN_H * k) / 2;
  const p = st.params;
  const cam = st.camera;
  const S = new Float32Array(W * H * 3);
  renderBackdrop(S, W, H, cam, k, ox, oy);

  const tfHero = makeTf(cam, k, ox, oy, 1);
  const tfMid = makeTf(cam, k, ox, oy, 0.9);
  const tfFg = makeTf(cam, k, ox, oy, 1.35);
  const geo = plateGeometry(tfHero);
  const shadows = buildShadows(st, tfHero, geo);
  const focus = p.focusDepth;

  // Plate with depth-weighted blur.
  const pad = 30 * k;
  const plateL = makeLayer(W, H, geo.cx - geo.rx - pad, geo.cy - geo.ry - pad, geo.cx + geo.rx + pad, geo.cy + geo.ry + geo.thick + pad);
  renderPlate(plateL, W, H, geo, shadows, tfHero);
  const s1 = 2.6 * k * focus;
  const s2 = 9 * k * focus;
  if (s2 > 0.35) {
    const zFocus = (SET.sandFeet.y - SET.plate.cy) / SET.plate.ry;
    const coc = makePlateCoc(geo, zFocus, k * focus);
    compositeLayer(S, W, plateL, coc, blurLayer(plateL, s1), blurLayer(plateL, s2), s1, s2);
  } else {
    compositeLayer(S, W, plateL);
  }

  // Mid pieces stand just behind the hero line: a short focus throw already softens them.
  const mids = buildMidPieces(tfMid);
  const midL = makeLayer(W, H, tfMid.x(150), tfMid.y(260), tfMid.x(1140), tfMid.y(520));
  for (const o of mids) renderObject(o, { L: midL }, W, H, shadows);
  compositeLayer(S, W, blurLayer(midL, 1.3 * k * focus));

  // Hero plane: sharp.
  const sceneT = { S, W };
  const boat = buildBoat(st, tfHero);
  renderObject(buildPebble(tfHero), sceneT, W, H, shadows);
  renderObject(boat.back, sceneT, W, H, shadows);
  renderObject(buildKun(st, tfHero, parseHexColor(p.clayColor).map((c) => c / 255)), sceneT, W, H, shadows);
  renderObject(boat.front, sceneT, W, H, shadows);

  // Foreground lumps right at the lens: very soft.
  const fgL = makeLayer(W, H, 0, tfFg.y(560), W - 1, H - 1);
  for (const o of buildForeground(tfFg)) renderObject(o, { L: fgL }, W, H, shadows);
  compositeLayer(S, W, blurLayer(fgL, 13 * k * focus));

  return lensPass(S, W, H, st);
}

function drawTitle(ctx2d, W, H, st) {
  const sc = st.title?.scale ?? 0;
  if (sc <= 0.01) return;
  const k = Math.min(W / DESIGN_W, H / DESIGN_H);
  const ox = (W - DESIGN_W * k) / 2;
  const oy = (H - DESIGN_H * k) / 2;
  const fs = Math.round(88 * k);
  ctx2d.save();
  ctx2d.font = `900 ${fs}px "${TITLE_FONT_FAMILY}", sans-serif`;
  const tw = ctx2d.measureText(st.title.text).width;
  ctx2d.translate(ox + 96 * k + tw / 2, oy + 66 * k + fs / 2);
  ctx2d.scale(sc, sc);
  ctx2d.textAlign = 'center';
  ctx2d.textBaseline = 'middle';
  ctx2d.lineJoin = 'round';
  ctx2d.lineWidth = Math.max(2, 15 * k);
  ctx2d.strokeStyle = PAL.titleRim;
  ctx2d.strokeText(st.title.text, 0, 0);
  ctx2d.fillStyle = PAL.titleInk;
  ctx2d.fillText(st.title.text, 0, 0);
  ctx2d.restore();
}

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, params);
  let frame = null;
  let sub = 0;
  let cacheKey = '';
  let cacheBytes = null;

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      applyPostToCanvas: false,
      /** Stop-frame macro lens filter for any RGBA frame: warm bloom, warm/cool split, warm vignette, per-drawing flicker + grain. */
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, CARD_ID);
        if (frame === null) throw new Error(`${CARD_ID}: call apply(f, dt) before process()`);
        const { styleState } = evaluate(ctx, resolved, frame, sub);
        const S = new Float32Array(w * h * 3);
        for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
          S[j] = rgba[i] / 255;
          S[j + 1] = rgba[i + 1] / 255;
          S[j + 2] = rgba[i + 2] / 255;
        }
        return lensPass(S, w, h, styleState, rgba);
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        // Inside a held drawing nothing changes, so the second frame reuses the first one's pixels.
        const key = `${W}x${H}|${st.drawing}|${JSON.stringify(st.params)}`;
        if (key !== cacheKey || !cacheBytes) {
          cacheBytes = renderFrameRgba(st, [W, H]);
          cacheKey = key;
        }
        const img = ctx2d.createImageData(W, H);
        img.data.set(cacheBytes);
        ctx2d.putImageData(img, 0, 0);
        drawTitle(ctx2d, W, H, st);
      },
    },
    dispose() {
      cacheBytes = null;
    },
  };
}
