// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 impasto 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/impasto/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 刮刀厚涂：整幅画由一刀一刀的厚颜料堆成，再用一束斜光扫过颜料的起伏。
// 做法：先画一张按明度规划好的平面参考稿，每个形状一组 → 由粗到细摆刀，刀的落脚范围不许越组
//       → 每一刀落到画布上，记下颜色、拖进来的第二种颜色、颜料厚度和它从灰变彩的时刻
//       → 静态画面只摆一次刀并缓存；鲲、船、渔人、金色倒影、水花、标题每帧按固定种子重建
//       → 由厚度求法线打光 → 每个像素按盖在最上面那一刀的时刻从灰刮成彩 → 暗角。
// 全程纯 JS 逐像素，不用字体、不用 WebGL；屏上的字是沿笔画骨架刮上去的刀。
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  BOAT_HOME, CARD_ID, HORIZON_Y, KUN_HOME, PARAMS_SPEC, PLATE_H, PLATE_W, SUN, BEATS, colourTimeAt, evaluate,
} from './evaluate.mjs';

/** 画布像素 / 设计单位：比输出略密，推镜到 1.22 倍时仍不放大颜料。 */
export const PLATE_SCALE = 1.25;
export const BLADE = 0;
export const DAB = 1;
const ALWAYS = -1e9; // 一直是彩色
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const mixc = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const hump = (x, a, b) => (x <= a || x >= b ? 0 : Math.sin((Math.PI * (x - a)) / (b - a)));

// ───────────────────────── 噪声：256 格点表 + 平滑插值 ─────────────────────────
let LAT = null;
function lattice() {
  if (!LAT) {
    LAT = new Float32Array(256 * 256);
    for (let i = 0; i < LAT.length; i++) LAT[i] = hash2d(i & 255, i >> 8, 0x51ab);
  }
  return LAT;
}
/** 平滑值噪声，[0, 1]。 */
function nz(x, y) {
  const T = LAT ?? lattice();
  const xi = Math.floor(x), yi = Math.floor(y);
  let fx = x - xi, fy = y - yi;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const x0 = xi & 255, x1 = (x0 + 1) & 255, r0 = (yi & 255) << 8, r1 = ((yi + 1) & 255) << 8;
  const a = T[r0 | x0], b = T[r0 | x1], c = T[r1 | x0], d = T[r1 | x1];
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
/** 带种子的确定性随机序列。 */
function seq(seed) {
  let n = 0;
  return () => hash1d(n++, seed);
}

// ───────────────────────── 画布：颜色（预乘）、厚度、光泽、变彩时刻 ─────────────────────────
function makeSurface(w, h, scale, ox, oy, { opaque = false, height = null, paint = false } = {}) {
  const n = w * h;
  return {
    w, h, scale, ox, oy,
    r: new Float32Array(n), g: new Float32Array(n), b: new Float32Array(n),
    a: opaque ? null : new Float32Array(n),
    hgt: height ?? new Float32Array(n),
    gloss: new Float32Array(n),
    rev: new Float32Array(n),
    paint: paint ? new Float32Array(n) : null,
    box: [Infinity, Infinity, -Infinity, -Infinity],
  };
}
function growBox(S, x0, y0, x1, y1) {
  const b = S.box;
  if (x0 < b[0]) b[0] = x0;
  if (y0 < b[1]) b[1] = y0;
  if (x1 > b[2]) b[2] = x1;
  if (y1 > b[3]) b[3] = y1;
}
/** 一层颜料盖上去：颜色与厚度按覆盖度覆盖，覆盖过半的地方改记这一刀的变彩时刻。 */
function deposit(S, i, a, cr, cg, cb, hs, gl, rv) {
  const k = 1 - a;
  S.r[i] = S.r[i] * k + cr * a;
  S.g[i] = S.g[i] * k + cg * a;
  S.b[i] = S.b[i] * k + cb * a;
  S.hgt[i] = S.hgt[i] * k + hs * a;
  S.gloss[i] = S.gloss[i] * k + gl * a;
  if (S.a) {
    if (a > 0.3 || S.a[i] < 0.05) S.rev[i] = rv;
    S.a[i] = S.a[i] * k + a;
  } else if (a > 0.45) S.rev[i] = rv;
  if (S.paint && a > S.paint[i]) S.paint[i] = a;
}

// ───────────────────────── 一刀颜料 ─────────────────────────
/**
 * 把一刀落到画布上。刀的厚度场先算出来，覆盖度由厚度决定：
 * 颜料多的地方满盖，颜料快用完时只剩刀口划痕凸起处，于是拖出断续的干笔。
 * 压刀的一侧颜料被挤成一道脊，落刀处堆一点，起刀处留一道唇。
 * k: { x, y, ang, len, wid（设计单位）, c1, c2, seed, kind, skew, run, thick, gloss, rev, sweep, app, appDur, alpha }
 * t: 当前秒数（有 app 的刀按刮的进度逐段出现）；clipY(xd) 返回该列水线（设计单位），水线以下不画。
 */
export function layStroke(S, k, t = Infinity, clipY = null) {
  if (k.app !== undefined && t < k.app) return;
  const sc = S.scale;
  const X = (k.x - S.ox) * sc, Y = (k.y - S.oy) * sc;
  const L = Math.max(1.4, k.len * sc), Wd = Math.max(1.1, k.wid * sc), hw = Wd * 0.5;
  const ca = Math.cos(k.ang), sa = Math.sin(k.ang);
  const ex = L * 0.5 + Wd * 0.35 + 2, ey = hw * 1.3 + 2;
  const bx = Math.abs(ca) * ex + Math.abs(sa) * ey, by = Math.abs(sa) * ex + Math.abs(ca) * ey;
  const x0 = Math.max(0, Math.floor(X - bx)), x1 = Math.min(S.w - 1, Math.ceil(X + bx));
  const y0 = Math.max(0, Math.floor(Y - by)), y1 = Math.min(S.h - 1, Math.ceil(Y + by));
  if (x0 > x1 || y0 > y1) return;
  growBox(S, x0, y0, x1, y1);
  const front = k.app === undefined ? 9 : clamp01((t - k.app) / (k.appDur ?? 0.12)) * 1.12;
  const sd = k.seed | 0;
  const s1 = hash1d(sd, 1) * 200, s2 = hash1d(sd, 2) * 200, s3 = hash1d(sd, 3) * 200, s4 = hash1d(sd, 4) * 200;
  const tilt = hash1d(sd, 5) < 0.5 ? -1 : 1; // 刀往哪边压
  const carry = 0.76 + 0.42 * hash1d(sd, 6); // 颜料撑到哪里
  const run = k.run ?? 0.5, thick = k.thick ?? 1, alpha = k.alpha ?? 1, skew = k.skew ?? 0;
  const gl = k.gloss ?? 0.3, sweep = k.sweep ?? 0, rv0 = k.rev ?? ALWAYS;
  const [r1, g1, b1] = k.c1;
  const c2 = k.c2 ?? k.c1;
  const dr = c2[0] - r1, dg = c2[1] - g1, db = c2[2] - b1;
  const dab = k.kind === DAB;
  const mn = Math.min(L, Wd) * 0.5;
  for (let py = y0; py <= y1; py++) {
    const yd = (py + 0.5) / sc + S.oy;
    for (let px = x0; px <= x1; px++) {
      let clip = 1;
      if (clipY) {
        clip = clamp01((clipY((px + 0.5) / sc + S.ox) - yd) * sc + 0.5);
        if (clip <= 0) continue;
      }
      const dx = px + 0.5 - X, dy = py + 0.5 - Y;
      const along = dx * ca + dy * sa, across = dy * ca - dx * sa;
      const v = across / hw, av = v < 0 ? -v : v;
      if (av > 1.3) continue;
      const u = along / L + 0.5;
      let cov, mix, thk;
      if (dab) {
        const qx = along / (L * 0.5), qy = v;
        const rr = Math.sqrt(qx * qx + qy * qy);
        if (rr > 1.3) continue;
        const wob = (nz(Math.atan2(qy, qx) * 1.6 + s1, s2) - 0.5) * 0.22;
        cov = clamp01((1 + wob - rr) * mn / 1.1 + 0.5);
        if (cov <= 0) continue;
        const gr = nz(dx / 3.2 + s3, dy / 3.2 + s4);
        mix = smoothstep(0.2, 0.9, (1 - rr) * 0.6 + gr * 0.5);
        const rim = rr - 0.74;
        thk = 0.6 + 0.42 * Math.exp(-(rim * rim) / 0.024) + (gr - 0.5) * 0.3 - 0.14 * rr * rr;
      } else {
        const us = u + skew * v * (hw / L); // 刀头是斜的
        if (us < -0.06 || us > 1.08) continue;
        const sl = us * L;
        const rimEdge = 1 + (nz(sl / 16 + s1, s2) - 0.5) * 0.16 + (nz(sl / 5 + s3, s2 + 17) - 0.5) * 0.05;
        const inside = clamp01((rimEdge - av) * hw / 1.1 + 0.5) * clamp01(sl / 1.1 + 0.5) * clamp01((L - sl) / 1.1 + 0.5);
        if (inside <= 0) continue;
        const stri = nz(v * Wd / 10 + s4, sl / 140 + s1); // 刀口的划痕，顺着刀走
        const nick = nz(v * Wd / 2.5 + s2, sl / 40 + s3);
        const load = 1.05 - 0.3 * us + 0.25 * hump(us, -0.02, 0.07) - run * 1.05 * smoothstep(carry - 0.25, carry + 0.18, us);
        const side = v * tilt;
        const edgeGap = av - rimEdge + 0.07;
        const press = 0.78 + 0.42 * smoothstep(-0.3, 0.95, side) + (side > 0 ? 0.32 * Math.exp(-(edgeGap * edgeGap) / 0.0025) : 0);
        thk = (load > 0 ? load : 0) * press * (0.72 + 0.3 * (stri - 0.5) + 0.1 * (nick - 0.5)) + 0.3 * hump(us, 0.88, 1.0);
        const dry = (load > 0 ? load : 0) * (0.62 + 0.75 * (stri - 0.5) + 0.3 * (nick - 0.5));
        cov = inside * clamp01((dry - 0.1) / 0.14);
        mix = smoothstep(0.3, 0.92, us * 0.55 + stri * 0.6);
      }
      thk += 0.16 * (nz(dx / 1.3 + s1, dy / 1.3 + s3) - 0.5); // 颜料表面的细颗粒，斜光下才显
      if (front < 9) cov *= clamp01((front - u) / 0.06);
      const a = cov * alpha * clip;
      if (a < 0.004) continue;
      deposit(S, py * S.w + px, a, r1 + dr * mix, g1 + dg * mix, b1 + db * mix, thk * thick, gl, rv0 + clamp01(u) * sweep);
    }
  }
}

// ───────────────────────── 参考稿与摆刀 ─────────────────────────
/** 在一块区域上按设计坐标逐像素求参考稿：每个像素属于哪一组、什么颜色。 */
function paintRef(w, h, scale, ox, oy, fn) {
  const grp = new Uint8Array(w * h), col = new Float32Array(w * h * 3), c = [0, 0, 0];
  for (let py = 0, i = 0; py < h; py++) {
    const y = oy + (py + 0.5) / scale;
    for (let px = 0; px < w; px++, i++) {
      const g = fn(ox + (px + 0.5) / scale, y, c);
      grp[i] = g;
      if (g) { col[i * 3] = c[0]; col[i * 3 + 1] = c[1]; col[i * 3 + 2] = c[2]; }
    }
  }
  return { w, h, scale, ox, oy, grp, col };
}
/** 画幅外按最近的边算，免得靠边的刀被当成越组而只剩小刀。 */
function refGroup(ref, x, y) {
  const px = Math.min(ref.w - 1, Math.max(0, Math.floor((x - ref.ox) * ref.scale)));
  const py = Math.min(ref.h - 1, Math.max(0, Math.floor((y - ref.oy) * ref.scale)));
  return ref.grp[py * ref.w + px];
}
/** 一组之内的平均色（不吃隔壁形状的颜色）。 */
function groupMean(ref, x, y, rad, g) {
  let r = 0, gg = 0, b = 0, n = 0;
  const st = Math.max(0.5, rad / 2);
  for (let j = -2; j <= 2; j++) {
    for (let i = -2; i <= 2; i++) {
      const px = Math.floor((x + i * st - ref.ox) * ref.scale), py = Math.floor((y + j * st - ref.oy) * ref.scale);
      if (px < 0 || py < 0 || px >= ref.w || py >= ref.h) continue;
      const q = py * ref.w + px;
      if (ref.grp[q] !== g) continue;
      r += ref.col[q * 3]; gg += ref.col[q * 3 + 1]; b += ref.col[q * 3 + 2]; n++;
    }
  }
  if (!n) return null;
  return [r / n, gg / n, b / n];
}
/** 刀的落脚点（沿刀、横刀两个方向的比例），全部要落在本组里。 */
/** 拖进来的第二种颜色往暖或往冷偏一点，平面里才有碎色。 */
const WARM_DRAG = Object.freeze([0.08, 0.02, -0.06]);
const COOL_DRAG = Object.freeze([-0.06, 0.0, 0.08]);
const FOOTPRINT = Object.freeze([
  [0.47, 0.44], [0.47, -0.44], [-0.47, 0.44], [-0.47, -0.44], [0.24, 0.46], [-0.24, 0.46],
  [0.24, -0.46], [-0.24, -0.46], [0.5, 0], [-0.5, 0],
]);

/**
 * 由粗到细摆刀。每一档半径先给「这一档正合适」的形状铺底，更细的档只补在形状边上；
 * 刀先按规则定方向和大小，落脚越组就缩，缩不进去就丢（最细一档保底）。
 */
function planBlades(ref, rules, radii, seed, scale) {
  const rnd = seq(seed);
  const out = [];
  const x0 = ref.ox, y0 = ref.oy, x1 = ref.ox + ref.w / ref.scale, y1 = ref.oy + ref.h / ref.scale;
  radii.forEach((R0, lvl) => {
    const R = R0 * scale, step = R * 0.85, last = lvl === radii.length - 1;
    const spots = [];
    for (let gy = y0; gy < y1; gy += step) {
      for (let gx = x0; gx < x1; gx += step) {
        const cx = gx + step * (0.2 + 0.6 * rnd()), cy = gy + step * (0.2 + 0.6 * rnd());
        const g = refGroup(ref, cx, cy);
        if (!g) continue;
        const mr = rules[g].maxR(cx, cy) * scale;
        if (R > mr * 1.35 && !last) continue;
        const base = lvl === 0 || radii[lvl - 1] * scale > mr * 1.35;
        if (!base) {
          const d = R * 1.15;
          let edge = false;
          for (let j = 0; j < 8 && !edge; j++) {
            if (refGroup(ref, cx + Math.cos(j * 0.785398) * d, cy + Math.sin(j * 0.785398) * d) !== g) edge = true;
          }
          if (!edge) continue;
        }
        spots.push([cx, cy, g]);
      }
    }
    for (let i = spots.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const tmp = spots[i]; spots[i] = spots[j]; spots[j] = tmp;
    }
    for (const [cx, cy, g] of spots) {
      const rule = rules[g];
      const r = Math.min(R, rule.maxR(cx, cy) * scale) * (0.82 + 0.36 * rnd());
      const ang = rule.dir(cx, cy) + (rnd() - 0.5) * 2 * rule.jit;
      const kind = rule.kind ?? BLADE;
      let len = r * (kind === DAB ? 1.25 : 1.8 + 1.2 * rnd());
      let wid = r * (kind === DAB ? 1.05 : 1.0 + 0.4 * rnd());
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const fits = () => FOOTPRINT.every(([p, q]) => refGroup(ref, cx + ca * p * len - sa * q * wid, cy + sa * p * len + ca * q * wid) === g);
      let ok = fits();
      // 缩到刀口仍有一点宽度为止；还越组就不下这一刀，形状边缘交给底色。
      for (let tries = 0; !ok && tries < (last ? 10 : 6) && wid > 0.9; tries++) {
        if (len > wid * 1.25) len *= 0.74;
        else wid *= 0.8;
        ok = fits();
      }
      if (!ok) continue;
      const probe = Math.max(0.8, Math.min(len, wid) * 0.35);
      const pick = (rnd() - 0.5) * 1.4 * r; // 颜色从同一形状里稍远一点的地方挑，相邻色调才会互相掺
      const c1 = groupMean(ref, cx - sa * pick, cy + ca * pick, probe, g) ?? groupMean(ref, cx, cy, probe, g);
      if (!c1) continue;
      const c2 = groupMean(ref, cx + ca * len * 0.42, cy + sa * len * 0.42, probe, g) ?? c1;
      const val = 1 + (rnd() - 0.5) * 0.13; // 每刀明度 ±6.5%
      const tint = [(rnd() - 0.5) * 0.04, (rnd() - 0.5) * 0.04, (rnd() - 0.5) * 0.04];
      const val2 = val + (rnd() - 0.5) * 0.05;
      const drag = (rnd() < 0.5 ? WARM_DRAG : COOL_DRAG).map((d) => d * (rule.broken ?? 1));
      out.push({
        x: cx, y: cy, ang, len, wid,
        c1: c1.map((c, i) => clamp01(c * val + tint[i])),
        c2: c2.map((c, i) => clamp01(c * val2 + tint[i] + drag[i])),
        seed: Math.floor(rnd() * 1e6), kind,
        skew: kind === DAB ? 0 : (rnd() - 0.5) * 1.0,
        run: rule.run, thick: rule.thick * (0.85 + 0.3 * rnd()) * (1 - 0.06 * lvl), gloss: rule.gloss,
        group: g, level: lvl,
      });
    }
  });
  return out;
}
/** 薄底色：模糊一点的参考稿先铺满形状内部，刀缝里不露画布线。erode 收进一像素，让边缘交给刀。 */
function underpaint(S, ref, revAt, glossOf, erode = false) {
  const { w, h } = ref;
  const tmp = new Float32Array(w * h * 3), out = new Float32Array(w * h * 3);
  const R = 2;
  for (const [src, dst, horiz] of [[ref.col, tmp, true], [tmp, out, false]]) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let r = 0, g = 0, b = 0, n = 0;
        for (let d = -R; d <= R; d++) {
          const xx = horiz ? x + d : x, yy = horiz ? y : y + d;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const q = yy * w + xx;
          if (ref.grp[q] !== ref.grp[y * w + x]) continue;
          r += src[q * 3]; g += src[q * 3 + 1]; b += src[q * 3 + 2]; n++;
        }
        const i = (y * w + x) * 3;
        dst[i] = r / n; dst[i + 1] = g / n; dst[i + 2] = b / n;
      }
    }
  }
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const g = ref.grp[i];
      if (!g) continue;
      if (erode && (x === 0 || y === 0 || x === w - 1 || y === h - 1 || !ref.grp[i - 1] || !ref.grp[i + 1] || !ref.grp[i - w] || !ref.grp[i + w])) continue;
      const xd = ref.ox + (x + 0.5) / ref.scale, yd = ref.oy + (y + 0.5) / ref.scale;
      deposit(S, i, 1, out[i * 3], out[i * 3 + 1], out[i * 3 + 2], 0.1 + 0.05 * nz(x / 2.3, y / 2.3), glossOf(g) * 0.5, revAt(xd, yd, g));
    }
  }
}

// ───────────────────────── 静态画面：拂晓的北冥海 ─────────────────────────
export const SCENE_GROUPS = Object.freeze({ SKY: 1, CLOUD_HIGH: 2, CLOUD_MID: 3, CLOUD_LOW: 4, SUN: 5, ISLE: 6, SEA: 7 });
const G = SCENE_GROUPS;
const SKY_STOPS = [
  [0, [0.16, 0.17, 0.37]], [0.42, [0.35, 0.31, 0.55]], [0.72, [0.79, 0.49, 0.5]], [0.9, [0.95, 0.62, 0.44]], [1, [0.97, 0.76, 0.52]],
];
const SEA_STOPS = [
  [0, [0.62, 0.55, 0.62]], [0.08, [0.4, 0.43, 0.58]], [0.3, [0.22, 0.34, 0.5]], [1, [0.07, 0.15, 0.26]],
];
function ramp(stops, t) {
  if (t <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) return mixc(stops[i - 1][1], stops[i][1], (t - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]));
  }
  return stops[stops.length - 1][1];
}
const CLOUDS = Object.freeze([
  { x: 820, y: 118, a: 280, b: 22, g: G.CLOUD_HIGH, lit: 0.45 },
  { x: 1085, y: 248, a: 190, b: 18, g: G.CLOUD_MID, lit: 0.9 },
  { x: 520, y: 312, a: 300, b: 15, g: G.CLOUD_LOW, lit: 1 },
]);
const hill = (x, c, w) => { const q = (x - c) / w; return q * q < 1 ? Math.pow(1 - q * q, 0.8) : 0; };
function isleTop(x) {
  return HORIZON_Y - (38 * hill(x, 70, 120) + 26 * hill(x, 205, 80) + 12 * hill(x, 300, 55) + 15 * hill(x, 1195, 70));
}
const SUN_CORE = [1.0, 0.97, 0.78], SUN_RIM = [1.0, 0.7, 0.24];

export function sceneAt(x, y, c) {
  const sx = x - SUN.x, sy = y - SUN.y;
  if (y <= HORIZON_Y + 0.5 && sx * sx + sy * sy < SUN.r * SUN.r) {
    const k = Math.pow(Math.sqrt(sx * sx + sy * sy) / SUN.r, 2.2);
    const s = mixc(SUN_CORE, SUN_RIM, k);
    c[0] = s[0]; c[1] = s[1]; c[2] = s[2];
    return G.SUN;
  }
  if (y <= HORIZON_Y) {
    const top = isleTop(x);
    if (y >= top && top < HORIZON_Y - 0.5) {
      const slope = isleTop(x + 2) - isleTop(x - 2); // > 0：朝右下的坡，迎着太阳
      const lit = smoothstep(0, 1.6, slope) * 0.8 + 0.2 * (1 - (y - top) / Math.max(1, HORIZON_Y - top));
      const s = mixc([0.25, 0.22, 0.37], [0.47, 0.33, 0.43], clamp01(lit));
      c[0] = s[0]; c[1] = s[1]; c[2] = s[2];
      return G.ISLE;
    }
    for (let i = 0; i < CLOUDS.length; i++) {
      const cl = CLOUDS[i];
      const bb = cl.b * (1 + 0.35 * Math.sin(x / 63 + i));
      const qx = (x - cl.x) / cl.a, qy = (y - cl.y - 5 * Math.sin(x / 41 + i * 2)) / bb;
      if (qx * qx + qy * qy < 1) {
        const under = smoothstep(-0.45, 0.7, qy) * cl.lit * (0.6 + 0.4 * Math.exp(-Math.pow((x - SUN.x) / 420, 2)));
        const s = mixc([0.4, 0.36, 0.58], [0.96, 0.6, 0.46], under);
        c[0] = s[0]; c[1] = s[1]; c[2] = s[2];
        return cl.g;
      }
    }
    const s = ramp(SKY_STOPS, y / HORIZON_Y);
    const glow = Math.exp(-(sx * sx) / (260 * 260) - (sy * sy) / (140 * 140));
    c[0] = clamp01(s[0] + 0.15 * glow); c[1] = clamp01(s[1] + 0.08 * glow); c[2] = clamp01(s[2] - 0.02 * glow);
    return G.SKY;
  }
  const d = (y - HORIZON_Y) / (PLATE_H - HORIZON_Y);
  const s = ramp(SEA_STOPS, d);
  const wq = (x - SUN.x) / (40 + 220 * d);
  const warm = Math.exp(-wq * wq) * Math.pow(1 - d, 1.5);
  const swell = (nz(x / 90 + 3.1, y / 9 + 7.7) - 0.5) * 0.06;
  c[0] = clamp01(s[0] + 0.3 * warm + swell); c[1] = clamp01(s[1] + 0.18 * warm + swell); c[2] = clamp01(s[2] + 0.02 * warm + swell);
  return G.SEA;
}
const SCENE_RULES = Object.freeze({
  [G.SKY]: { maxR: () => 20, dir: () => 0, jit: 0.24, run: 0.7, thick: 0.9, gloss: 0.15 },
  [G.CLOUD_HIGH]: { maxR: () => 13, dir: (x) => 0.05 * Math.sin(x / 60), jit: 0.14, run: 0.5, thick: 1.05, gloss: 0.2 },
  [G.CLOUD_MID]: { maxR: () => 12, dir: (x) => 0.05 * Math.sin(x / 50), jit: 0.14, run: 0.5, thick: 1.05, gloss: 0.2 },
  [G.CLOUD_LOW]: { maxR: () => 9, dir: () => 0, jit: 0.1, run: 0.5, thick: 1.05, gloss: 0.2 },
  [G.SUN]: { maxR: () => 10, dir: (x, y) => 0.35 * Math.atan2(y - SUN.y, x - SUN.x) + Math.PI * 0.35, jit: 0.3, run: 0.15, thick: 1.3, gloss: 0.35, broken: 0.4 },
  [G.ISLE]: { maxR: () => 6, dir: (x) => (isleTop(x + 3) - isleTop(x - 3) > 0 ? 0.45 : -0.45), jit: 0.3, run: 0.6, thick: 1.0, gloss: 0.1 },
  [G.SEA]: { maxR: (x, y) => 3.6 + 15 * Math.pow(clamp01((y - HORIZON_Y) / (PLATE_H - HORIZON_Y)), 1.1), dir: () => 0, jit: 0.1, run: 0.55, thick: 0.95, gloss: 1 },
});
/** 太阳先于一切被刮成金色；其余每一刀等彩色从鲲那里扩散过来。 */
const SUN_REV = Object.freeze([BEATS.sunLay[0], BEATS.sunLay[1] - 0.2]);
function sceneRevAt(x, y, g, jitter = 0) {
  return g === G.SUN ? SUN_REV[0] + jitter * (SUN_REV[1] - SUN_REV[0]) : colourTimeAt(x, y) + jitter * 0.12;
}

// ───────────────────────── 会动的东西：鲲、船、渔人（各自一张小画布，按固定种子摆好刀） ─────────────────────────
const KB = Object.freeze({ cx: -10, cy: 26, a: 272, b: 114 });
/** 鲲背在本地横坐标 lx 处的最高点（本地 y，向下为正，水线为 0）；不在身上返回 Infinity。 */
export function kunTop(lx) {
  const q = (lx - KB.cx) / KB.a;
  return q * q >= 1 ? Infinity : KB.cy - KB.b * Math.sqrt(1 - q * q);
}
const finHeight = (x) => (x < -110 || x > 150 ? 0 : 36 * Math.pow(Math.sin((Math.PI * (x + 110)) / 260), 0.8) * (0.8 + 0.2 * Math.abs(Math.sin(x / 8.5))));
const KUN_TAIL = Object.freeze([[214, -2], [236, -34], [304, -126], [296, -62], [338, -28], [252, 22]]);
const KUN_EYE = Object.freeze({ x: -206, y: -24, r: 12, pupil: 5.6 });
function inPoly(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const set3 = (c, s) => { c[0] = s[0]; c[1] = s[1]; c[2] = s[2]; };
const KG = Object.freeze({ BODY: 1, FIN: 2, TAIL: 3, EYE: 4, PUPIL: 5, GILL: 6, MOUTH: 7 });
function kunAt(x, y, c) {
  const ex = x - KUN_EYE.x, ey = y - KUN_EYE.y, e2 = ex * ex + ey * ey;
  if (e2 < KUN_EYE.pupil * KUN_EYE.pupil) { set3(c, [0.05, 0.06, 0.1]); return KG.PUPIL; }
  if (e2 < KUN_EYE.r * KUN_EYE.r) { set3(c, mixc([1.0, 0.84, 0.36], [0.9, 0.58, 0.18], Math.sqrt(e2) / KUN_EYE.r)); return KG.EYE; }
  const top = kunTop(x);
  const mq = (x + 254) / 30;
  if (mq > -0.5 && mq < 0.5 && Math.abs(y - (6 - 4 * (mq + 0.5))) < 1.6) { set3(c, [0.05, 0.14, 0.18]); return KG.MOUTH; }
  if (y >= top) {
    const gd = Math.hypot(x + 120, y - 8) - 66;
    if (Math.abs(gd) < 3.2 && x < -150 && y < 34) { set3(c, [0.05, 0.17, 0.22]); return KG.GILL; }
    // 太阳在鲲身后：身子是冷的青，背脊顺着太阳那一侧镶一道暖边
    const depth = clamp01((y + 88) / 118);
    const s = mixc([0.1, 0.3, 0.35], [0.13, 0.36, 0.4], depth);
    const rim = smoothstep(11, 2, y - top) * smoothstep(-180, 90, x);
    set3(c, mixc(s, [0.92, 0.66, 0.36], rim * 0.75));
    return KG.BODY;
  }
  const fh = finHeight(x);
  if (fh > 0 && y >= top - fh && Number.isFinite(top)) {
    const k = clamp01((top - y) / fh);
    set3(c, mixc([0.11, 0.21, 0.35], [0.3, 0.44, 0.56], k));
    return KG.FIN;
  }
  if (inPoly(KUN_TAIL, x, y)) {
    const k = clamp01(Math.hypot(x - 225, y) / 120);
    set3(c, mixc([0.11, 0.26, 0.34], [0.36, 0.55, 0.55], k));
    return KG.TAIL;
  }
  return 0;
}
const KUN_RULES = Object.freeze({
  [KG.BODY]: {
    maxR: () => 18,
    dir: (x, y) => Math.atan2((x - KB.cx) / (KB.a * KB.a), -(y - KB.cy) / (KB.b * KB.b)), // 顺着身体的轮廓绕
    jit: 0.18, run: 0.25, thick: 1.1, gloss: 0.9,
  },
  [KG.FIN]: { maxR: () => 5, dir: () => -1.3, jit: 0.15, run: 0.1, thick: 1.15, gloss: 0.7 },
  [KG.TAIL]: { maxR: () => 8, dir: (x, y) => Math.atan2(y, x - 225), jit: 0.12, run: 0.15, thick: 1.15, gloss: 0.8 },
  [KG.EYE]: { maxR: () => 3.5, dir: (x, y) => Math.atan2(y - KUN_EYE.y, x - KUN_EYE.x) + Math.PI / 2, jit: 0.2, kind: DAB, run: 0, thick: 1.3, gloss: 1 },
  [KG.PUPIL]: { maxR: () => 3, dir: () => 0, jit: 0.2, kind: DAB, run: 0, thick: 1.3, gloss: 1 },
  [KG.GILL]: { maxR: () => 2.4, dir: (x, y) => Math.atan2(y - 8, x + 120) + Math.PI / 2, jit: 0.05, run: 0, thick: 1.2, gloss: 0.8 },
  [KG.MOUTH]: { maxR: () => 1.8, dir: () => -0.13, jit: 0.05, run: 0, thick: 1.2, gloss: 0.8 },
});
/** 鱼鳞：鲲身上几排斜着的厚点，一眼读成鱼而不是鲸。 */
function kunScaleDabs() {
  const rnd = seq(0x5ca1e);
  const out = [];
  for (let row = 0; row < 4; row++) {
    for (let x = -170 + (row % 2) * 11; x < 205; x += 22) {
      const y = kunTop(x) + 19 + row * 14;
      if (!Number.isFinite(y) || y > 16 || x < -150) continue;
      out.push({
        x: x + (rnd() - 0.5) * 4, y: y + (rnd() - 0.5) * 3, ang: 1.15 + (rnd() - 0.5) * 0.35, len: 10 + rnd() * 3, wid: 4.2,
        c1: [0.33, 0.6, 0.54], c2: [0.2, 0.45, 0.46], seed: Math.floor(rnd() * 1e6), kind: BLADE, skew: 0.6, run: 0.2, thick: 1.3, gloss: 1,
      });
    }
  }
  out.push({ x: KUN_EYE.x - 3, y: KUN_EYE.y - 4, ang: 0, len: 4.2, wid: 3.6, c1: [0.99, 0.97, 0.9], seed: 77, kind: DAB, run: 0, thick: 1.5, gloss: 1 });
  return out;
}

const BG = Object.freeze({ RAIL: 1, HULL: 2, MAST: 3, SAIL: 4 });
const HULL = Object.freeze([[-96, -36], [-74, -21], [72, -21], [98, -38], [82, 6], [-78, 8]]);
const RAIL = Object.freeze([[-96, -36], [-74, -21], [72, -21], [98, -38], [93, -29], [70, -14], [-72, -14], [-91, -27]]);
const SAIL = Object.freeze([[23, -144], [80, -122], [74, -50], [23, -42]]);
function boatAt(x, y, c) {
  if (inPoly(SAIL, x, y)) {
    const batten = ((y + 144) % 24) < 2.6;
    set3(c, batten ? [0.66, 0.5, 0.34] : mixc([0.93, 0.82, 0.6], [0.8, 0.62, 0.42], clamp01((x - 23) / 57)));
    return BG.SAIL;
  }
  if (x >= 17 && x <= 22 && y >= -150 && y <= -20) { set3(c, [0.28, 0.18, 0.12]); return BG.MAST; }
  if (inPoly(RAIL, x, y)) { set3(c, mixc([0.88, 0.6, 0.3], [0.7, 0.42, 0.2], clamp01((y + 36) / 22))); return BG.RAIL; }
  if (inPoly(HULL, x, y)) { set3(c, mixc([0.52, 0.2, 0.13], [0.3, 0.12, 0.1], clamp01((y + 14) / 22))); return BG.HULL; }
  return 0;
}
const BOAT_RULES = Object.freeze({
  [BG.HULL]: { maxR: () => 7, dir: () => 0, jit: 0.12, run: 0.2, thick: 1.05, gloss: 0.6 },
  [BG.RAIL]: { maxR: () => 3, dir: (x) => (x < -74 ? 0.6 : x > 72 ? -0.6 : 0), jit: 0.08, run: 0.1, thick: 1.15, gloss: 0.6 },
  [BG.MAST]: { maxR: () => 2.2, dir: () => -Math.PI / 2, jit: 0.04, run: 0.1, thick: 1.1, gloss: 0.4 },
  [BG.SAIL]: { maxR: () => 6, dir: () => -Math.PI / 2 + 0.12, jit: 0.12, run: 0.3, thick: 1.0, gloss: 0.2 },
});

const FG = Object.freeze({ HAT: 1, HEAD: 2, COAT: 3 });
const COAT = Object.freeze([[-10, -56], [10, -56], [17, 0], [-17, 0]]);
const HAT = Object.freeze([[-21, -65], [21, -65], [0, -83]]);
function fisherAt(x, y, c) {
  if (inPoly(HAT, x, y)) { set3(c, mixc([0.94, 0.78, 0.42], [0.66, 0.48, 0.24], clamp01((y + 72) / 7))); return FG.HAT; }
  if (Math.hypot(x, y + 62) < 8.5) { set3(c, [0.88, 0.63, 0.47]); return FG.HEAD; }
  if (inPoly(COAT, x, y)) { set3(c, mixc([0.15, 0.2, 0.38], [0.36, 0.44, 0.62], smoothstep(-4, 14, x))); return FG.COAT; }
  return 0;
}
const FISHER_RULES = Object.freeze({
  [FG.COAT]: { maxR: () => 4.5, dir: () => -Math.PI / 2, jit: 0.15, run: 0.1, thick: 1.1, gloss: 0.3 },
  [FG.HEAD]: { maxR: () => 3, dir: () => 0, jit: 0.3, kind: DAB, run: 0, thick: 1.2, gloss: 0.3 },
  [FG.HAT]: { maxR: () => 3.5, dir: (x, y) => Math.atan2(y + 83, x), jit: 0.1, run: 0.15, thick: 1.15, gloss: 0.2 },
});
const COAT_LIT = [0.34, 0.42, 0.6];
const SKIN = [0.9, 0.66, 0.5];

/** 一张小画布：参考稿 → 薄底色 → 摆刀 → 额外的刀；颜色预乘，带透明。 */
function buildSprite(bounds, fn, rules, radii, seed, scale, extra = []) {
  const [lx0, ly0, lx1, ly1] = bounds;
  const w = Math.ceil((lx1 - lx0) * PLATE_SCALE), h = Math.ceil((ly1 - ly0) * PLATE_SCALE);
  const ref = paintRef(w, h, PLATE_SCALE, lx0, ly0, fn);
  const S = makeSurface(w, h, PLATE_SCALE, lx0, ly0);
  const rnd = seq(seed ^ 0x77);
  underpaint(S, ref, () => 0, (g) => rules[g].gloss, true);
  const blades = planBlades(ref, rules, radii, seed, scale);
  for (const k of blades) {
    k.rev = rnd() * 0.12;
    k.sweep = 0.2;
    layStroke(S, k);
  }
  for (const k of extra) layStroke(S, k);
  return { S, blades, grp: ref.grp };
}

// ───────────────────────── 金色倒影、标题：按时刻一刀一刀铺上去 ─────────────────────────
/** 太阳的倒影：一叠横向的短刀，越近越宽越大、断断续续，从地平线往近处铺。 */
export const GOLD_PATH = (() => {
  const rnd = seq(0x60ad);
  const out = [];
  const rows = 34;
  for (let j = 0; j <= rows; j++) {
    const q = Math.pow(j / rows, 1.3);
    const y = HORIZON_Y + 6 + q * 305;
    const spread = 10 + q * 120;
    const count = 1 + Math.floor(rnd() * 2 + q * 2.6);
    for (let m = 0; m < count; m++) {
      const h = rnd();
      out.push({
        x: SUN.x + (rnd() - 0.5) * 2 * spread, y: y + (rnd() - 0.5) * 4, ang: (rnd() - 0.5) * 0.07,
        len: 9 + q * 34 + h * 10, wid: 2.6 + q * 6 + rnd() * 1.5,
        c1: mixc([1.0, 0.8, 0.4], [0.97, 0.52, 0.28], rnd() * 0.8), c2: mixc([1.0, 0.9, 0.62], [1.0, 0.72, 0.4], rnd()),
        seed: Math.floor(rnd() * 1e6), kind: BLADE, skew: (rnd() - 0.5) * 0.8, run: 0.45, thick: 1.15, gloss: 0.9,
        app: BEATS.goldPath[0] + q * (BEATS.goldPath[1] - BEATS.goldPath[0] - 0.15) + rnd() * 0.08, appDur: 0.12,
      });
    }
  }
  return Object.freeze(out);
})();

/** 北、冥两字的笔画骨架（100 × 100 格），按笔顺。 */
export const TITLE_GLYPHS = Object.freeze({
  北: [
    [[37, 8], [37, 80]],
    [[12, 40], [37, 40]],
    [[10, 86], [37, 70]],
    [[88, 24], [63, 40]],
    [[63, 6], [63, 76], [67, 87], [90, 87], [93, 74]],
  ],
  冥: [
    [[16, 12], [21, 23]],
    [[11, 26], [89, 26], [86, 35]],
    [[29, 35], [29, 60]],
    [[29, 35], [71, 35], [71, 60]],
    [[29, 47], [71, 47]],
    [[29, 60], [71, 60]],
    [[47, 64], [53, 70]],
    [[10, 75], [90, 75]],
    [[39, 79], [22, 96]],
    [[61, 79], [78, 95]],
  ],
});
const TITLE_PLACE = Object.freeze([['北', 118, 150], ['冥', 256, 150]]);
const GLYPH_SCALE = 1.22;
/** 标题的每一刀：沿笔画骨架等距落刀，按笔顺和笔画长短分配刮写时刻。 */
export const TITLE_BLADES = (() => {
  const strokes = [];
  for (const [ch, ox, oy] of TITLE_PLACE) {
    for (const pts of TITLE_GLYPHS[ch]) strokes.push(pts.map(([x, y]) => [ox + x * GLYPH_SCALE, oy + y * GLYPH_SCALE]));
  }
  const lens = strokes.map((p) => p.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0));
  const total = lens.reduce((a, b) => a + b, 0);
  const [t0, t1] = BEATS.title;
  const gap = ((t1 - t0) * 0.15) / strokes.length;
  const rnd = seq(0x717e);
  const out = [];
  let clock = t0;
  strokes.forEach((pts, si) => {
    const dur = ((t1 - t0) * 0.85 * lens[si]) / total;
    const n = lens[si] < 16 ? 1 : Math.ceil(lens[si] / 12);
    const step = lens[si] / n;
    for (let j = 0; j < n; j++) {
      // 沿折线找第 j 段中点与切线
      let s = (j + 0.5) * step, seg = 0;
      while (seg < pts.length - 2 && s > Math.hypot(pts[seg + 1][0] - pts[seg][0], pts[seg + 1][1] - pts[seg][1])) {
        s -= Math.hypot(pts[seg + 1][0] - pts[seg][0], pts[seg + 1][1] - pts[seg][1]);
        seg++;
      }
      const [ax, ay] = pts[seg], [bx, by] = pts[seg + 1];
      const sl = Math.hypot(bx - ax, by - ay) || 1;
      const k = Math.min(1, s / sl);
      out.push({
        x: ax + (bx - ax) * k, y: ay + (by - ay) * k, ang: Math.atan2(by - ay, bx - ax) + (rnd() - 0.5) * 0.12,
        len: n === 1 ? lens[si] + 9 : step * 1.7, wid: n === 1 ? 12 : 13,
        c1: mixc([0.98, 0.93, 0.8], [1.0, 0.88, 0.62], rnd() * 0.5), c2: [1.0, 0.82, 0.5],
        seed: Math.floor(rnd() * 1e6), kind: BLADE, skew: (rnd() - 0.5) * 0.6, run: 0.15, thick: 1.45, gloss: 0.6,
        app: clock + (j / n) * dur, appDur: Math.max(0.05, (dur / n) * 1.4), stroke: si,
      });
    }
    clock += dur + gap;
  });
  return Object.freeze(out);
})();

// ───────────────────────── 静态画面与小画布的缓存（只跟刀的大小有关） ─────────────────────────
const PLATES = new Map();
/** 拂晓北冥海的整幅静态画面（按 strokeScale 缓存），以及鲲、船、渔人三张小画布。 */
export function plateFor(strokeScale = 1) {
  const key = String(strokeScale);
  if (PLATES.has(key)) return PLATES.get(key);
  const w = Math.round(PLATE_W * PLATE_SCALE), h = Math.round(PLATE_H * PLATE_SCALE);
  const ref = paintRef(w, h, PLATE_SCALE, 0, 0, sceneAt);
  const S = makeSurface(w, h, PLATE_SCALE, 0, 0, { opaque: true, paint: true });
  underpaint(S, ref, (x, y, g) => sceneRevAt(x, y, g), (g) => SCENE_RULES[g].gloss);
  const blades = planBlades(ref, SCENE_RULES, [20, 11, 6, 3.4], 0x9a1e, strokeScale);
  for (const k of blades) {
    k.rev = sceneRevAt(k.x, k.y, k.group, hash1d(k.seed, 9));
    k.sweep = 0.2;
    layStroke(S, k);
  }
  const plate = {
    S, blades, grp: ref.grp,
    kun: buildSprite([-300, -140, 345, 150], kunAt, KUN_RULES, [18, 9, 4.5, 2.4], 0x6b0, strokeScale, kunScaleDabs()),
    boat: buildSprite([-104, -158, 106, 14], boatAt, BOAT_RULES, [7, 3.5, 1.8], 0xb0a7, strokeScale),
    fisher: buildSprite([-24, -88, 24, 2], fisherAt, FISHER_RULES, [4.5, 2.2, 1.3], 0xf15, strokeScale),
  };
  PLATES.set(key, plate);
  return plate;
}

// ───────────────────────── 厚度 → 法线与凹凸 ─────────────────────────
function relief(hgt, w, h, gx, gy, cav, box) {
  const x0 = Math.max(0, box[0]), y0 = Math.max(0, box[1]), x1 = Math.min(w - 1, box[2]), y1 = Math.min(h - 1, box[3]);
  for (let y = y0; y <= y1; y++) {
    const row = y * w;
    const um = Math.max(0, y - 1) * w, dm = Math.min(h - 1, y + 1) * w;
    const u3 = Math.max(0, y - 3) * w, d3 = Math.min(h - 1, y + 3) * w;
    for (let x = x0; x <= x1; x++) {
      const lm = Math.max(0, x - 1), rm = Math.min(w - 1, x + 1), l3 = Math.max(0, x - 3), r3 = Math.min(w - 1, x + 3);
      const i = row + x, c = hgt[i];
      gx[i] = 0.36 * (hgt[row + rm] - hgt[row + lm]) + 0.05 * (hgt[row + r3] - hgt[row + l3]);
      gy[i] = 0.36 * (hgt[dm + x] - hgt[um + x]) + 0.05 * (hgt[d3 + x] - hgt[u3 + x]);
      cav[i] = c - 0.25 * (hgt[row + l3] + hgt[row + r3] + hgt[u3 + x] + hgt[d3 + x]);
    }
  }
}

/** 灰的那一版：同一刀颜料的明度，略偏冷，留一点原色。 */
export function greyOf(r, g, b, residue, out) {
  const l = 0.06 + 0.9 * (0.2126 * r + 0.7152 * g + 0.0722 * b);
  const gr = l * 0.95, gg = l * 0.985, gb = l * 1.05;
  out[0] = gr + (r - gr) * residue;
  out[1] = gg + (g - gg) * residue;
  out[2] = gb + (b - gb) * residue;
  return out;
}

/**
 * 打光与上屏：按镜头把屏幕像素映回画布，取颜色（未到变彩时刻就取灰版）、叠上每帧的动层，
 * 用厚度的梯度做法线打斜光，凹处压暗、刚刮上去的湿颜料多一点高光，薄处透一点画布，最后暗角。
 */
function shade(out, W, H, view, P, t, light, S, gx, gy, cav, D) {
  const pw = S.w, ph = S.h, ps = S.scale;
  const Sc = (view.zoom * W) / view.designW;
  const colI = new Int32Array(W), colF = new Float32Array(W), rowI = new Int32Array(H), rowF = new Float32Array(H);
  for (let x = 0; x < W; x++) {
    const p = Math.min(pw - 1.001, Math.max(0, ((x + 0.5 - W / 2) / Sc + view.cx) * ps - 0.5));
    colI[x] = Math.floor(p); colF[x] = p - colI[x];
  }
  for (let y = 0; y < H; y++) {
    const p = Math.min(ph - 1.001, Math.max(0, ((y + 0.5 - H / 2) / Sc + view.cy) * ps - 0.5));
    rowI[y] = Math.floor(p); rowF[y] = p - rowI[y];
  }
  const [Lx, Ly, Lz] = light.dir;
  const rake = light.rake;
  const nk = 2.0 * P.relief * (1 + 0.6 * rake);
  const amb = 0.74, dif = 0.32 + 0.4 * rake;
  const flat = amb + dif * Lz;
  const spk = 0.2 * (1 + 0.8 * rake);
  const canvas = parseHexColor(P.canvasColor, [109, 95, 76]).map((v) => v / 255);
  const res = P.greyResidue;
  const g3 = [0, 0, 0];
  const aspect = W / H;
  for (let y = 0; y < H; y++) {
    const y0 = rowI[y], fy = rowF[y], vy = (y + 0.5) / H - 0.5;
    for (let x = 0; x < W; x++) {
      const x0 = colI[x], fx = colF[x];
      const i00 = y0 * pw + x0, i10 = i00 + 1, i01 = i00 + pw, i11 = i01 + 1;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      const ni = fx < 0.5 ? (fy < 0.5 ? i00 : i01) : (fy < 0.5 ? i10 : i11);
      let r = S.r[i00] * w00 + S.r[i10] * w10 + S.r[i01] * w01 + S.r[i11] * w11;
      let g = S.g[i00] * w00 + S.g[i10] * w10 + S.g[i01] * w01 + S.g[i11] * w11;
      let b = S.b[i00] * w00 + S.b[i10] * w10 + S.b[i01] * w01 + S.b[i11] * w11;
      const rv = S.rev[ni];
      let wet = S.gloss[ni];
      if (t < rv) {
        greyOf(r, g, b, res, g3);
        r = g3[0]; g = g3[1]; b = g3[2];
      } else if (t - rv < 1.2) wet += 0.9 * Math.exp(-(t - rv) / 0.28); // 刚刮上去的颜料还湿
      if (S.paint) {
        const pc = S.paint[ni];
        if (pc < 0.5) {
          const px = x0 + fx, py = y0 + fy;
          const weave = 0.55 + 0.45 * Math.sin(px * 1.9) * Math.sin(py * 1.9);
          const k = (0.5 - pc) * 0.44;
          r += (canvas[0] * weave - r) * k; g += (canvas[1] * weave - g) * k; b += (canvas[2] * weave - b) * k;
        }
      }
      if (D) {
        const da = D.a[i00] * w00 + D.a[i10] * w10 + D.a[i01] * w01 + D.a[i11] * w11;
        if (da > 0.003) {
          let dr = D.r[i00] * w00 + D.r[i10] * w10 + D.r[i01] * w01 + D.r[i11] * w11;
          let dg = D.g[i00] * w00 + D.g[i10] * w10 + D.g[i01] * w01 + D.g[i11] * w11;
          let db = D.b[i00] * w00 + D.b[i10] * w10 + D.b[i01] * w01 + D.b[i11] * w11;
          const dgl = D.gloss[i00] * w00 + D.gloss[i10] * w10 + D.gloss[i01] * w01 + D.gloss[i11] * w11;
          if (t < D.rev[ni]) {
            greyOf(dr / da, dg / da, db / da, res, g3);
            dr = g3[0] * da; dg = g3[1] * da; db = g3[2] * da;
          }
          r = r * (1 - da) + dr; g = g * (1 - da) + dg; b = b * (1 - da) + db;
          wet = wet * (1 - da) + dgl;
        }
      }
      const nx = -(gx[i00] * w00 + gx[i10] * w10 + gx[i01] * w01 + gx[i11] * w11) * nk;
      const ny = -(gy[i00] * w00 + gy[i10] * w10 + gy[i01] * w01 + gy[i11] * w11) * nk;
      const cv = cav[i00] * w00 + cav[i10] * w10 + cav[i01] * w01 + cav[i11] * w11;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      const ndl = Math.max(0, (nx * Lx + ny * Ly + Lz) * inv);
      const lit = (amb + dif * ndl) / flat;
      const ao = Math.min(1.08, Math.max(0.66, 1 + cv * 1.0 * P.relief));
      const rz = 2 * ndl * inv - Lz;
      const sp = rz > 0 ? Math.pow(rz, 24) * spk * (0.3 + wet) : 0;
      const vx = ((x + 0.5) / W - 0.5) * aspect;
      const vig = 1 - 0.24 * smoothstep(0.1, 0.75, vx * vx + vy * vy * 1.4);
      const o = (y * W + x) * 4;
      out[o] = Math.round(clamp01((r * lit * ao + sp) * vig) * 255);
      out[o + 1] = Math.round(clamp01((g * lit * ao + sp * 0.95) * vig) * 255);
      out[o + 2] = Math.round(clamp01((b * lit * ao + sp * 0.86) * vig) * 255);
      out[o + 3] = 255;
    }
  }
}

// ───────────────────────── 每帧的动层 ─────────────────────────
/** 小画布贴到动层上：平移（亚像素双线性）、可选水线裁切、变彩时刻按画面位置求。 */
function blit(D, sp, ax, ay, { clipY = null, always = false, alpha = 1 } = {}) {
  const S = sp.S, sc = D.scale;
  const px0 = Math.max(0, Math.floor((ax + S.ox) * sc)), py0 = Math.max(0, Math.floor((ay + S.oy) * sc));
  const px1 = Math.min(D.w - 1, Math.ceil((ax + S.ox + S.w / sc) * sc)), py1 = Math.min(D.h - 1, Math.ceil((ay + S.oy + S.h / sc) * sc));
  if (px0 > px1 || py0 > py1) return;
  growBox(D, px0, py0, px1, py1);
  const sw = S.w;
  for (let py = py0; py <= py1; py++) {
    const yd = (py + 0.5) / sc;
    const sy = (yd - ay - S.oy) * sc - 0.5;
    if (sy < 0 || sy >= S.h - 1) continue;
    const iy = Math.floor(sy), fy = sy - iy;
    for (let px = px0; px <= px1; px++) {
      const xd = (px + 0.5) / sc;
      let clip = 1;
      if (clipY) {
        clip = clamp01((clipY(xd) - yd) * sc + 0.5);
        if (clip <= 0) continue;
      }
      const sx = (xd - ax - S.ox) * sc - 0.5;
      if (sx < 0 || sx >= sw - 1) continue;
      const ix = Math.floor(sx), fx = sx - ix;
      const j00 = iy * sw + ix, j10 = j00 + 1, j01 = j00 + sw, j11 = j01 + 1;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      const k = clip * alpha;
      const a = (S.a[j00] * w00 + S.a[j10] * w10 + S.a[j01] * w01 + S.a[j11] * w11) * k;
      if (a < 0.004) continue;
      const i = py * D.w + px, q = 1 - a;
      D.r[i] = D.r[i] * q + (S.r[j00] * w00 + S.r[j10] * w10 + S.r[j01] * w01 + S.r[j11] * w11) * k;
      D.g[i] = D.g[i] * q + (S.g[j00] * w00 + S.g[j10] * w10 + S.g[j01] * w01 + S.g[j11] * w11) * k;
      D.b[i] = D.b[i] * q + (S.b[j00] * w00 + S.b[j10] * w10 + S.b[j01] * w01 + S.b[j11] * w11) * k;
      D.hgt[i] = D.hgt[i] * q + (S.hgt[j00] * w00 + S.hgt[j10] * w10 + S.hgt[j01] * w01 + S.hgt[j11] * w11) * k;
      D.gloss[i] = D.gloss[i] * q + (S.gloss[j00] * w00 + S.gloss[j10] * w10 + S.gloss[j01] * w01 + S.gloss[j11] * w11) * k;
      if (a > 0.3 || D.a[i] < 0.05) {
        const nj = fx < 0.5 ? (fy < 0.5 ? j00 : j01) : (fy < 0.5 ? j10 : j11);
        D.rev[i] = always ? ALWAYS : colourTimeAt(xd, yd) + S.rev[nj];
      }
      D.a[i] = D.a[i] * q + a;
    }
  }
}
const KUN_WATER = (x) => KUN_HOME.y + 1.4 * Math.sin(x / 13);

const KUN_REFLECT = (() => {
  const rnd = seq(0x4ef1);
  const out = [];
  for (let i = 0; i < 44; i++) {
    out.push({ lx: -262 + rnd() * 520, dy: 4 + Math.pow(rnd(), 1.4) * 26, len: 16 + rnd() * 20, wid: 3 + rnd() * 2.2, seed: Math.floor(rnd() * 1e6), mix: rnd() });
  }
  return out;
})();
const KUN_FOAM = (() => {
  const rnd = seq(0xf0a);
  const out = [];
  for (let i = 0; i < 30; i++) out.push({ lx: -280 + rnd() * 590, dy: -2 + rnd() * 7, len: 10 + rnd() * 22, wid: 3.5 + rnd() * 3, seed: Math.floor(rnd() * 1e6), sun: rnd() });
  return out;
})();
const SPLASH = (() => {
  const rnd = seq(0x5b1a);
  const out = [];
  for (let i = 0; i < 46; i++) {
    out.push({
      t0: BEATS.splash[0] + rnd() * 0.35, lx: -200 + rnd() * 420, vx: (rnd() - 0.5) * 140, vy: -(150 + rnd() * 170),
      size: 3.5 + rnd() * 3.5, seed: Math.floor(rnd() * 1e6), sun: rnd(),
    });
  }
  return out;
})();
const BOAT_REFLECT = (() => {
  const rnd = seq(0xb7e1);
  const out = [];
  for (let i = 0; i < 18; i++) out.push({ lx: -80 + rnd() * 165, dy: 7 + Math.pow(rnd(), 1.3) * 22, len: 12 + rnd() * 18, wid: 3 + rnd() * 2, seed: Math.floor(rnd() * 1e6), mast: false });
  for (let i = 0; i < 9; i++) out.push({ lx: 19.5 + (rnd() - 0.5) * 6, dy: 12 + i * 9 + rnd() * 4, len: 7 + rnd() * 6, wid: 2.4 + rnd(), seed: Math.floor(rnd() * 1e6), mast: true });
  return out;
})();

/** 本帧所有会动的东西画进动层（厚度直接写进工作厚度图）。 */
function drawMoving(D, plate, st) {
  const t = st.t;
  for (const k of GOLD_PATH) layStroke(D, k, t);

  // 鲲出水前，水面一圈圈鼓起（随海面一起等彩色）
  for (let ring = 0; ring < 3; ring++) {
    const age = t - (BEATS.swell[0] + ring * 0.42);
    if (age < 0 || age > 1.6) continue;
    const a = 30 + age * 150, b = a * 0.2, fade = 1 - age / 1.6;
    for (let j = 0; j < 18; j++) {
      const th = (j / 18) * Math.PI * 2 + hash1d(j + ring * 31, 3) * 0.25;
      const x = KUN_HOME.x + Math.cos(th) * a, y = KUN_HOME.y - 8 + Math.sin(th) * b;
      layStroke(D, {
        x, y, ang: Math.atan2(b * Math.cos(th), -a * Math.sin(th)), len: 14, wid: 3.5, c1: [0.7, 0.74, 0.82], c2: [0.86, 0.88, 0.9],
        seed: j * 13 + ring, kind: BLADE, run: 0.3, thick: 0.9, gloss: 1, alpha: fade, rev: colourTimeAt(x, y), sweep: 0.1,
      });
    }
  }

  // 鲲：先画水里的倒影，再画出水的身子（水线以下裁掉），水线上一圈白沫
  const kx = KUN_HOME.x + st.kun.dx, ky = KUN_HOME.y + st.kun.dy;
  const emerged = (lx) => kunTop(lx) + st.kun.dy; // < 0 表示这一列已经露出水面
  for (const r of KUN_REFLECT) {
    const show = smoothstep(-3, -16, emerged(r.lx));
    if (show <= 0) continue;
    layStroke(D, {
      x: kx + r.lx, y: KUN_HOME.y + r.dy, ang: 0, len: r.len, wid: r.wid, c1: mixc([0.06, 0.19, 0.23], [0.12, 0.3, 0.34], r.mix), c2: [0.1, 0.25, 0.3],
      seed: r.seed, kind: BLADE, run: 0.6, thick: 0.85, gloss: 1, alpha: 0.85 * show,
    });
  }
  if (st.kun.rise > 0) blit(D, plate.kun, kx, ky, { clipY: KUN_WATER, always: true });
  for (const f of KUN_FOAM) {
    const show = smoothstep(2, -8, emerged(f.lx));
    if (show <= 0) continue;
    layStroke(D, {
      x: kx + f.lx, y: KUN_HOME.y + f.dy, ang: (hash1d(f.seed, 1) - 0.5) * 0.1, len: f.len * show, wid: f.wid,
      c1: mixc([0.9, 0.92, 0.9], [1.0, 0.88, 0.66], f.sun * 0.7), c2: [0.98, 0.97, 0.92], seed: f.seed, kind: BLADE, run: 0.35, thick: 1.15, gloss: 1,
    });
  }
  for (const s of SPLASH) {
    const age = t - s.t0;
    if (age < 0 || age > 1.4) continue;
    const x0 = kx + s.lx, y0 = Math.min(KUN_HOME.y - 2, ky + kunTop(s.lx));
    const x = x0 + s.vx * age, vy = s.vy + 560 * age, y = y0 + s.vy * age + 280 * age * age;
    if (y > KUN_HOME.y + 2) continue;
    layStroke(D, {
      x, y, ang: Math.atan2(vy, s.vx), len: s.size * 2.2, wid: s.size, c1: mixc([0.93, 0.94, 0.9], [1.0, 0.86, 0.58], s.sun * 0.8), c2: [1, 0.98, 0.92],
      seed: s.seed, kind: DAB, run: 0, thick: 1.1, gloss: 1,
    });
  }

  // 船、渔人和船的倒影（彩色扩散到这里之前是灰的）
  const bx = BOAT_HOME.x + st.boat.dx, by = BOAT_HOME.y + st.boat.dy;
  for (const r of BOAT_REFLECT) {
    const x = bx + r.lx, y = BOAT_HOME.y + r.dy;
    layStroke(D, {
      x, y, ang: (hash1d(r.seed, 2) - 0.5) * 0.06, len: r.len, wid: r.wid, c1: r.mast ? [0.15, 0.11, 0.1] : [0.22, 0.1, 0.1], c2: [0.14, 0.12, 0.16],
      seed: r.seed, kind: BLADE, run: 0.5, thick: 0.85, gloss: 1, alpha: 0.8, rev: colourTimeAt(x, y), sweep: 0.15,
    });
  }
  const fx = bx - 38, fy = by - 15 + st.fisher.dip;
  blit(D, plate.fisher, fx, fy);
  const th = (st.fisher.armDeg * Math.PI) / 180, el = th + (st.fisher.elbowDeg * Math.PI) / 180;
  const shx = fx + 7, shy = fy - 51;
  const ex = shx + Math.sin(th) * 17, ey = shy + Math.cos(th) * 17;
  const hx = ex + Math.sin(el) * 15, hy = ey + Math.cos(el) * 15;
  const armRev = colourTimeAt(fx, fy);
  layStroke(D, { x: (shx + ex) / 2, y: (shy + ey) / 2, ang: Math.atan2(ey - shy, ex - shx), len: 21, wid: 6.5, c1: COAT_LIT, c2: [0.2, 0.26, 0.44], seed: 401, kind: BLADE, run: 0, thick: 1.15, gloss: 0.3, rev: armRev, sweep: 0.1 });
  layStroke(D, { x: (ex + hx) / 2, y: (ey + hy) / 2, ang: Math.atan2(hy - ey, hx - ex), len: 18, wid: 5.6, c1: COAT_LIT, c2: [0.2, 0.26, 0.44], seed: 402, kind: BLADE, run: 0, thick: 1.15, gloss: 0.3, rev: armRev, sweep: 0.1 });
  layStroke(D, { x: hx, y: hy, ang: el, len: 6.5, wid: 5.5, c1: SKIN, seed: 403, kind: DAB, run: 0, thick: 1.2, gloss: 0.3, rev: armRev, sweep: 0.05 });
  blit(D, plate.boat, bx, by, { clipY: () => by + 5 });

  for (const k of TITLE_BLADES) layStroke(D, k, t);
}

// ───────────────────────── 渲染器 ─────────────────────────
/** 一个渲染器：静态画面与小画布共用缓存，动层与工作厚度图各自持有。 */
export function makeRenderer(P) {
  const plate = plateFor(P.strokeScale);
  const S = plate.S;
  const n = S.w * S.h;
  const hW = new Float32Array(S.hgt);
  const D = makeSurface(S.w, S.h, S.scale, 0, 0, { height: hW });
  const gx = new Float32Array(n), gy = new Float32Array(n), cav = new Float32Array(n);
  relief(hW, S.w, S.h, gx, gy, cav, [0, 0, S.w - 1, S.h - 1]);
  let prev = null;
  const outs = new Map();
  return {
    plate,
    render(st, W, H) {
      if (prev) {
        for (let y = Math.max(0, prev[1]); y <= Math.min(S.h - 1, prev[3]); y++) {
          const i0 = y * S.w + Math.max(0, prev[0]), i1 = y * S.w + Math.min(S.w - 1, prev[2]) + 1;
          hW.set(S.hgt.subarray(i0, i1), i0);
          D.a.fill(0, i0, i1); D.r.fill(0, i0, i1); D.g.fill(0, i0, i1); D.b.fill(0, i0, i1); D.gloss.fill(0, i0, i1);
        }
      }
      D.box = [Infinity, Infinity, -Infinity, -Infinity];
      drawMoving(D, plate, st);
      const cur = D.box[0] <= D.box[2] ? D.box.slice() : null;
      const both = [cur, prev].filter(Boolean);
      if (both.length) {
        const u = [Math.min(...both.map((b) => b[0])) - 4, Math.min(...both.map((b) => b[1])) - 4, Math.max(...both.map((b) => b[2])) + 4, Math.max(...both.map((b) => b[3])) + 4];
        relief(hW, S.w, S.h, gx, gy, cav, u);
      }
      prev = cur;
      const key = `${W}x${H}`;
      if (!outs.has(key)) outs.set(key, new Uint8ClampedArray(W * H * 4));
      const out = outs.get(key);
      const view = { cx: st.camera.cx, cy: st.camera.cy, zoom: st.camera.zoom, designW: PLATE_W };
      shade(out, W, H, view, P, st.t, st.light, S, gx, gy, cav, D);
      return out;
    },
  };
}

// ───────────────────────── 像素滤镜：任意画面 → 刮刀厚涂 ─────────────────────────
/** 把输入当参考稿：按明度分成四组让刀不越过大的明暗边，刀沿明暗边走，平处横着刮；再打同一束光。 */
export function knifeFilter(rgba, w, h, st) {
  const P = st.params;
  const lum = new Float32Array(w * h);
  const ref = { w, h, scale: 1, ox: 0, oy: 0, grp: new Uint8Array(w * h), col: new Float32Array(w * h * 3) };
  for (let i = 0; i < w * h; i++) {
    const r = rgba[i * 4] / 255, g = rgba[i * 4 + 1] / 255, b = rgba[i * 4 + 2] / 255;
    ref.col[i * 3] = r; ref.col[i * 3 + 1] = g; ref.col[i * 3 + 2] = b;
    lum[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    ref.grp[i] = 1 + Math.min(3, Math.floor(lum[i] * 4));
  }
  const R = Math.max(2.2, Math.min(w, h) * 0.03);
  const edgeDir = (x, y) => {
    const px = Math.min(w - 2, Math.max(1, Math.floor(x))), py = Math.min(h - 2, Math.max(1, Math.floor(y)));
    const i = py * w + px;
    const ex = lum[i + 1] - lum[i - 1], ey = lum[i + w] - lum[i - w];
    return ex * ex + ey * ey > 0.0016 ? Math.atan2(ey, ex) + Math.PI / 2 : 0;
  };
  const rule = { maxR: () => R, dir: edgeDir, jit: 0.22, run: 0.5, thick: 1, gloss: 0.35 };
  const rules = { 1: rule, 2: rule, 3: rule, 4: rule };
  const S = makeSurface(w, h, 1, 0, 0, { opaque: true, paint: true });
  for (let i = 0; i < w * h; i++) deposit(S, i, 1, ref.col[i * 3], ref.col[i * 3 + 1], ref.col[i * 3 + 2], 0.1, 0.2, ALWAYS);
  S.paint.fill(0);
  for (const k of planBlades(ref, rules, [R, R * 0.55], 0xf11e, P.strokeScale)) layStroke(S, k);
  const n = w * h, gx = new Float32Array(n), gy = new Float32Array(n), cav = new Float32Array(n);
  relief(S.hgt, w, h, gx, gy, cav, [0, 0, w - 1, h - 1]);
  const out = new Uint8ClampedArray(rgba.length);
  shade(out, w, h, { cx: w / 2, cy: h / 2, zoom: 1, designW: w }, P, st.t, st.light, S, gx, gy, cav, null);
  for (let i = 3; i < out.length; i += 4) out[i] = rgba[i];
  return out;
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let lastState = null;
  const renderers = new Map();
  const rendererFor = (P) => {
    const k = JSON.stringify(P);
    if (!renderers.has(k)) renderers.set(k, makeRenderer(P));
    return renderers.get(k);
  };
  return {
    apply(frame, dt = 0) {
      lastState = evaluate(ctx, params, frame, dt).styleState;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
        const bytes = rendererFor(st.params ?? params).render(st, W, H);
        const img = ctx2d.createImageData(W, H);
        img.data.set(bytes);
        ctx2d.putImageData(img, 0, 0);
      },
      process(rgba, size) {
        if (!lastState) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
        const [w, h] = checkRgba(rgba, size, CARD_ID);
        return knifeFilter(rgba, w, h, lastState);
      },
    },
    dispose() {
      lastState = null;
      renderers.clear();
    },
  };
}
