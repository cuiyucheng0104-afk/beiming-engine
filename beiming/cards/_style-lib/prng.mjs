// Deterministic PRNG and coordinate hash primitives for pure-code style cards.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

const U32_SCALE = 1 / 4294967296;

/** Hash an arbitrary string into a 32-bit unsigned integer (FNV-1a mixed). */
export function hashString(str) {
  const s = String(str ?? '');
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 3266489909) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** Integer avalanche mixer returning 32-bit unsigned integer. */
export function mix32(v) {
  let x = v | 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

/** Deterministic 1D hash in [0, 1). */
export function hash1d(n, seed = 0) {
  const s = typeof seed === 'string' ? hashString(seed) : (seed | 0);
  const h = mix32(Math.imul(n | 0, 0x27d4eb2d) ^ Math.imul(s + 0x9e3779b9, 0x165667b1));
  return h * U32_SCALE;
}

/** Deterministic 2D integer-lattice hash in [0, 1). */
export function hash2d(x, y, seed = 0) {
  const s = typeof seed === 'string' ? hashString(seed) : (seed | 0);
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s, 1442695041);
  h = mix32(h);
  return h * U32_SCALE;
}

/** Deterministic 3D integer-lattice hash in [0, 1). */
export function hash3d(x, y, z, seed = 0) {
  const s = typeof seed === 'string' ? hashString(seed) : (seed | 0);
  let h = Math.imul(x | 0, 374761393)
    ^ Math.imul(y | 0, 668265263)
    ^ Math.imul(z | 0, 2147483647)
    ^ Math.imul(s, 1442695041);
  h = mix32(h);
  return h * U32_SCALE;
}

function cyrb128(str) {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return [(h1 ^ h2 ^ h3 ^ h4) >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0];
}

function wrapStream(nextFn, u32Fn, seedLabel) {
  const next = () => nextFn();
  const u32 = u32Fn ?? (() => Math.floor(next() * 4294967296) >>> 0);
  const range = (lo, hi) => lo + (hi - lo) * next();
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = (arr) => arr[Math.floor(next() * arr.length)];
  const chance = (p) => next() < p;
  const gaussian = () => {
    const u1 = Math.max(1e-7, next());
    const u2 = next();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(6.283185307179586 * u2);
  };
  const fork = (tag) => makeRng(`${seedLabel}/${tag}`);
  return Object.freeze({ seed: seedLabel, next, u32, range, int, pick, chance, gaussian, fork });
}

/** Create a deterministic xoshiro128** PRNG stream seeded from any string or number. */
export function makeRng(seedStr = 'beiming-style') {
  const label = String(seedStr);
  let [s0, s1, s2, s3] = cyrb128(label);
  if ((s0 | s1 | s2 | s3) === 0) s0 = 0x9e3779b9;
  const u32 = () => {
    const r = Math.imul(s1, 5);
    const result = Math.imul((r << 7) | (r >>> 25), 9) >>> 0;
    const t = s1 << 9;
    s2 ^= s0;
    s3 ^= s1;
    s1 ^= s2;
    s0 ^= s3;
    s2 ^= t;
    s3 = (s3 << 11) | (s3 >>> 21);
    return result;
  };
  return wrapStream(() => u32() * U32_SCALE, u32, label);
}

/**
 * Normalize Beiming's ctx.rng(name) or missing ctx into a uniform stream factory.
 * Returns a function rngFor(name) yielding a deterministic wrapped PRNG stream.
 */
export function normalizeCtxRng(ctx, fallbackSeed = 'style') {
  const hostRng = typeof ctx?.rng === 'function' ? ctx.rng.bind(ctx) : null;
  return (name = 'main') => {
    const clean = String(name).trim().replace(/\s+/g, '-') || 'main';
    const arg = clean.includes('/') ? clean : `style/${clean}`;
    if (hostRng) {
      const s = hostRng(arg);
      if (s && typeof s.next === 'function') {
        return wrapStream(() => s.next(), typeof s.u32 === 'function' ? () => s.u32() : null, `${fallbackSeed}:${arg}`);
      }
    }
    return makeRng(`${fallbackSeed}:${arg}`);
  };
}
