// Deterministic noise, flow fields, paper grain, easing curves, and cadence helpers.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { hash2d, hash3d } from './prng.mjs';

export const TAU = Math.PI * 2;

export function clamp(v, lo = 0, hi = 1) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function invLerp(a, b, v) {
  return a === b ? 0 : (v - a) / (b - a);
}

export function remap(v, a0, a1, b0, b1, doClamp = true) {
  const t = invLerp(a0, a1, v);
  return lerp(b0, b1, doClamp ? clamp(t, 0, 1) : t);
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp(invLerp(edge0, edge1, x), 0, 1);
  return t * t * (3 - 2 * t);
}

export function smootherstep(edge0, edge1, x) {
  const t = clamp(invLerp(edge0, edge1, x), 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

export function easeInQuad(t) {
  const x = clamp(t, 0, 1);
  return x * x;
}

export function easeOutQuad(t) {
  const x = clamp(t, 0, 1);
  return 1 - (1 - x) * (1 - x);
}

export function easeInOutQuad(t) {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 2 * x * x : 1 - 2 * (1 - x) * (1 - x);
}

export function easeInCubic(t) {
  const x = clamp(t, 0, 1);
  return x * x * x;
}

export function easeOutCubic(t) {
  const x = 1 - clamp(t, 0, 1);
  return 1 - x * x * x;
}

export function easeInOutCubic(t) {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export function easeOutBack(t, overshoot = 1.70158) {
  const x = clamp(t, 0, 1) - 1;
  return 1 + (overshoot + 1) * x * x * x + overshoot * x * x;
}

export function easeOutExpo(t) {
  const x = clamp(t, 0, 1);
  return x >= 1 ? 1 : 1 - Math.pow(2, -10 * x);
}

export function easeInOutSine(t) {
  return 0.5 - 0.5 * Math.cos(Math.PI * clamp(t, 0, 1));
}

export function easeOutElastic(t) {
  const x = clamp(t, 0, 1);
  if (x === 0 || x === 1) return x;
  return Math.pow(2, -10 * x) * Math.sin((x * 10 - 0.75) * (TAU / 3)) + 1;
}

/** Quantize frame index for 1-on-2 / 1-on-3 animation cadence. */
export function quantizeFrame(f, step = 2) {
  const s = Math.max(1, Math.round(step));
  return Math.floor(f / s) * s;
}

/** Discrete cadence step index (useful for boil cycle seeds). */
export function cadenceIndex(f, step = 2) {
  const s = Math.max(1, Math.round(step));
  return Math.floor(f / s);
}

/** Smooth 2D value noise in [0, 1]. */
export function valueNoise2d(x, y, seed = 0) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const n00 = hash2d(xi, yi, seed);
  const n10 = hash2d(xi + 1, yi, seed);
  const n01 = hash2d(xi, yi + 1, seed);
  const n11 = hash2d(xi + 1, yi + 1, seed);
  return lerp(lerp(n00, n10, u), lerp(n01, n11, u), v);
}

/** Smooth 3D value noise in [0, 1]. */
export function valueNoise3d(x, y, z, seed = 0) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const xf = x - xi;
  const yf = y - yi;
  const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const w = zf * zf * (3 - 2 * zf);
  const c000 = hash3d(xi, yi, zi, seed);
  const c100 = hash3d(xi + 1, yi, zi, seed);
  const c010 = hash3d(xi, yi + 1, zi, seed);
  const c110 = hash3d(xi + 1, yi + 1, zi, seed);
  const c001 = hash3d(xi, yi, zi + 1, seed);
  const c101 = hash3d(xi + 1, yi, zi + 1, seed);
  const c011 = hash3d(xi, yi + 1, zi + 1, seed);
  const c111 = hash3d(xi + 1, yi + 1, zi + 1, seed);
  const x00 = lerp(c000, c100, u);
  const x10 = lerp(c010, c110, u);
  const x01 = lerp(c001, c101, u);
  const x11 = lerp(c011, c111, u);
  return lerp(lerp(x00, x10, v), lerp(x01, x11, v), w);
}

/** 2D fractal Brownian motion in [0, 1]. */
export function fbm2d(x, y, { octaves = 4, lacunarity = 2, gain = 0.5, seed = 0 } = {}) {
  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise2d(x * freq, y * freq, seed + o * 1013);
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return norm > 0 ? sum / norm : 0;
}

/** 3D fractal Brownian motion in [0, 1]. */
export function fbm3d(x, y, z, { octaves = 3, lacunarity = 2, gain = 0.5, seed = 0 } = {}) {
  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise3d(x * freq, y * freq, z * freq, seed + o * 1013);
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return norm > 0 ? sum / norm : 0;
}

/** Divergence-free 2D curl vector from fBm scalar potential. */
export function curl2d(x, y, { scale = 1, eps = 0.015, seed = 0, octaves = 3 } = {}) {
  const sx = x * scale;
  const sy = y * scale;
  const opts = { octaves, seed };
  const nY1 = fbm2d(sx, sy + eps, opts);
  const nY0 = fbm2d(sx, sy - eps, opts);
  const nX1 = fbm2d(sx + eps, sy, opts);
  const nX0 = fbm2d(sx - eps, sy, opts);
  const inv = 0.5 / eps;
  return [(nY1 - nY0) * inv, -(nX1 - nX0) * inv];
}

/** Time-evolving 2D normalized flow-field vector [vx, vy]. */
export function flowVector2d(x, y, t = 0, { scale = 1, seed = 0, octaves = 3 } = {}) {
  const angle = fbm3d(x * scale, y * scale, t, { octaves, seed }) * TAU * 2;
  return [Math.cos(angle), Math.sin(angle)];
}

/** Cold-pressed paper tooth plus subtle directional fiber noise in [-1, 1]. */
export function paperGrain(x, y, { scale = 0.12, fiber = 0.35, seed = 17 } = {}) {
  const tooth = (valueNoise2d(x * scale, y * scale, seed) - 0.5) * 2;
  const fine = (hash2d(Math.floor(x), Math.floor(y), seed + 97) - 0.5) * 2;
  const hFiber = (valueNoise2d(x * scale * 0.18, y * scale * 2.1, seed + 311) - 0.5) * 2;
  const vFiber = (valueNoise2d(x * scale * 2.1, y * scale * 0.18, seed + 619) - 0.5) * 2;
  const fibers = 0.6 * hFiber + 0.4 * vFiber;
  return clamp(tooth * 0.55 + fine * 0.25 + fibers * fiber, -1, 1);
}
