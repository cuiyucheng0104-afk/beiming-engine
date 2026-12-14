// 来源：本文件参考 肖雄 sy-style-100 固定快照里 06-morph 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/06-morph/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/dust-cloud-reshape compositing side. renderCanvas paints the night-sea ground, projects the whole dust pool
// through a slowly orbiting perspective camera (out-of-focus grains open into soft discs) and sets the caption;
// process(rgba) adds the two-width glow, darkens the corners and fades the film in. process also works alone on
// any frame.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4 } from '../../_style-lib/math3d.mjs';
import { clamp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { dustAt, dustPool, evaluate, SHAPE_ORDER } from './evaluate.mjs';

// Every character that can reach the screen, grouped by the repo font subset that must carry it.
export const SCREEN_TEXT = Object.freeze({
  sans: Object.freeze(['远航']),
  latin: Object.freeze([' · 45000 km']),
});

export const GROUND = Object.freeze({ core: '#0D1A31', mid: '#070D1C', rim: '#020409' });
const CAPTION_RGB = [255, 231, 186];

const WHITE = [255, 255, 255];
const DEEP_SEA = [38, 70, 186];
const PERIWINKLE = [124, 150, 255];
const CORAL = [255, 106, 86];
const EMBER = [255, 142, 62];
const CINNABAR = [238, 82, 58];

const mixRgb = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];

/**
 * Two-colour ramp for every state of the pool, read along the shape from left to right. The first three states
 * are built from the sea colour and the last three from the sky colour: the film travels from cold water to warm air
 * at the moment the kun becomes the peng.
 */
export function shapePalette(seaColor, skyColor) {
  const sea = parseHexColor(seaColor, [70, 210, 216]);
  const sky = parseHexColor(skyColor, [255, 190, 85]);
  return Object.freeze({
    whirlpool: [mixRgb(sea, WHITE, 0.35), mixRgb(sea, DEEP_SEA, 0.55)],
    kun: [sea, mixRgb(sea, PERIWINKLE, 0.55)],
    wave: [mixRgb(sea, WHITE, 0.2), mixRgb(sea, PERIWINKLE, 0.35)],
    peng: [sky, mixRgb(sky, CORAL, 0.55)],
    compass: [mixRgb(sky, WHITE, 0.25), mixRgb(sky, EMBER, 0.4)],
    glyph: [mixRgb(sky, CINNABAR, 0.4), mixRgb(sky, WHITE, 0.45)],
  });
}

const CORE_PX = 0.95; // in-focus grain radius at 720 lines, before the per-grain size factor
const DEPTH_OF_FIELD = 2.4; // world units from the focus plane to full defocus
const DEFOCUS_GROWTH = 3.4; // a fully defocused grain is this many times wider

function rampInto(pair, key, out, k) {
  const a = pair[0], b = pair[1];
  out[0] += (a[0] + (b[0] - a[0]) * key) * k;
  out[1] += (a[1] + (b[1] - a[1]) * key) * k;
  out[2] += (a[2] + (b[2] - a[2]) * key) * k;
}

function paintGround(ctx2d, W, H) {
  const g = ctx2d.createRadialGradient(W * 0.5, H * 0.46, H * 0.08, W * 0.5, H * 0.5, W * 0.62);
  g.addColorStop(0, GROUND.core);
  g.addColorStop(0.55, GROUND.mid);
  g.addColorStop(1, GROUND.rim);
  ctx2d.fillStyle = g;
  ctx2d.fillRect(0, 0, W, H);
}

function paintDust(ctx2d, W, H, st, params, palette) {
  const pool = dustPool(params.dustCount);
  const cam = st.camera;
  const m = mat4.mul(mat4.perspective(cam.fovDeg, W / H, 0.1, 100), mat4.lookAt(cam.eye, cam.target));
  const unit = H / 720;
  const g = new Float64Array(8);
  const rgb = [0, 0, 0];
  const t = st.t;
  ctx2d.save();
  ctx2d.globalCompositeOperation = 'lighter';
  for (let i = 0; i < pool.n; i++) {
    dustAt(pool, i, t, params, g);
    const x = g[0], y = g[1], z = g[2];
    const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (cw < 0.5) continue;
    const sx = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / cw * 0.5 + 0.5) * W;
    const sy = (0.5 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / cw * 0.5) * H;
    const coc = Math.min(1, Math.abs(cw - cam.dist) / DEPTH_OF_FIELD) * g[5];
    const base = CORE_PX * unit * pool.size[i] * (cam.dist / cw);
    let r = base * (1 + DEFOCUS_GROWTH * coc);
    if (sx < -r || sy < -r || sx > W + r || sy > H + r) continue;
    const twinkle = 0.6 + 0.4 * Math.sin(2.7 * t + 4.3 * pool.phase[i]);
    let alpha = twinkle * (1 - 0.6 * coc) * Math.max(0.28, (base / r) ** 0.9);
    if (r < 0.75) {
      alpha *= (r / 0.75) ** 2;
      r = 0.75;
    }

    rgb[0] = 0; rgb[1] = 0; rgb[2] = 0;
    const k = g[3], u = g[4];
    if (k < 0) {
      rampInto(palette.whirlpool, g[6], rgb, 1);
    } else {
      rampInto(k === 0 ? palette.whirlpool : palette[SHAPE_ORDER[k - 1]], g[6], rgb, 1 - u);
      rampInto(palette[SHAPE_ORDER[k]], g[7], rgb, u);
    }
    const lift = Math.max(0, pool.tint[i]) * 0.5; // a few grains run whiter, like sparks
    ctx2d.globalAlpha = clamp(alpha, 0, 1);
    ctx2d.fillStyle = `rgb(${Math.round(rgb[0] + (255 - rgb[0]) * lift)},${Math.round(rgb[1] + (255 - rgb[1]) * lift)},${Math.round(rgb[2] + (255 - rgb[2]) * lift)})`;
    ctx2d.beginPath();
    ctx2d.arc(sx, sy, r, 0, TAU);
    ctx2d.fill();
  }
  ctx2d.restore();
}

/** Caption under the title, tracked wide, glyph by glyph so the spacing does not depend on canvas letterSpacing. */
function paintCaption(ctx2d, W, H, st) {
  const a = st.captionAlpha;
  if (a <= 0.003) return;
  const unit = H / 720;
  const px = Math.round(21 * unit);
  const runs = [
    { text: SCREEN_TEXT.sans[0], font: `300 ${px}px "NotoSansSC"` },
    { text: SCREEN_TEXT.latin[0], font: `300 ${px}px "Barlow"` },
  ];
  const track = px * 0.42;
  const glyphs = [];
  let total = 0;
  for (const run of runs) {
    ctx2d.font = run.font;
    for (const ch of run.text) {
      const w = ctx2d.measureText(ch).width;
      glyphs.push({ ch, font: run.font, w });
      total += w + track;
    }
  }
  total -= track;
  ctx2d.save();
  ctx2d.globalAlpha = clamp(a, 0, 1) * 0.92;
  ctx2d.fillStyle = `rgb(${CAPTION_RGB.join(',')})`;
  ctx2d.textAlign = 'left';
  ctx2d.textBaseline = 'middle';
  let x = W / 2 - total / 2;
  const y = H * 0.845 + (1 - a) * 6 * unit;
  for (const gl of glyphs) {
    ctx2d.font = gl.font;
    ctx2d.fillText(gl.ch, x, y);
    x += gl.w + track;
  }
  ctx2d.restore();
}

// ---------------------------------------------------------------- pixel side: glow, corners, fade-in

const GLOW_FLOOR = 0.1; // luma below this never blooms, so the night ground is not lifted into haze

function boxPass(src, dst, w, h, r, horizontal) {
  const lines = horizontal ? h : w, len = horizontal ? w : h;
  const step = horizontal ? 3 : w * 3, lineStep = horizontal ? w * 3 : 3;
  const norm = 1 / (2 * r + 1);
  for (let l = 0; l < lines; l++) {
    const base = l * lineStep;
    for (let c = 0; c < 3; c++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += src[base + clamp(k, 0, len - 1) * step + c];
      for (let i = 0; i < len; i++) {
        dst[base + i * step + c] = acc * norm;
        const add = Math.min(len - 1, i + r + 1), sub = Math.max(0, i - r);
        acc += src[base + add * step + c] - src[base + sub * step + c];
      }
    }
  }
}

/** Three box passes each way: close enough to a Gaussian, linear time in the radius. */
function softBlur(buf, w, h, r) {
  let a = Float32Array.from(buf);
  let b = new Float32Array(buf.length);
  for (let n = 0; n < 3; n++) {
    boxPass(a, b, w, h, r, true);
    boxPass(b, a, w, h, r, false);
  }
  return a;
}

function sampleHalf(buf, hw, hh, fx, fy, c) {
  const x = clamp(fx, 0, hw - 1), y = clamp(fy, 0, hh - 1);
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(hw - 1, x0 + 1), y1 = Math.min(hh - 1, y0 + 1);
  const ax = x - x0, ay = y - y0;
  const top = buf[(y0 * hw + x0) * 3 + c] * (1 - ax) + buf[(y0 * hw + x1) * 3 + c] * ax;
  const bot = buf[(y1 * hw + x0) * 3 + c] * (1 - ax) + buf[(y1 * hw + x1) * 3 + c] * ax;
  return top * (1 - ay) + bot * ay;
}

/** Glow (a wide and a tight halo from the bright part only), soft highlight shoulder, corner darkening, fade-in. */
export function glowGrade(rgba, w, h, st, params) {
  const hw = Math.max(1, w >> 1), hh = Math.max(1, h >> 1);
  const bright = new Float32Array(hw * hh * 3);
  for (let y = 0; y < hh; y++) {
    for (let x = 0; x < hw; x++) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let dy = 0; dy < 2; dy++) {
        const yy = Math.min(h - 1, y * 2 + dy);
        for (let dx = 0; dx < 2; dx++) {
          const o = (yy * w + Math.min(w - 1, x * 2 + dx)) * 4;
          r += rgba[o]; g += rgba[o + 1]; b += rgba[o + 2]; n++;
        }
      }
      r /= n * 255; g /= n * 255; b /= n * 255;
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const keep = luma > GLOW_FLOOR ? (luma - GLOW_FLOOR) / luma : 0;
      const o = (y * hw + x) * 3;
      bright[o] = r * keep; bright[o + 1] = g * keep; bright[o + 2] = b * keep;
    }
  }
  const scale = h / 720;
  const wide = softBlur(bright, hw, hh, Math.max(1, Math.round(5 * scale)));
  const tight = softBlur(bright, hw, hh, Math.max(1, Math.round(1 * scale)));
  const kick = 1 + 0.5 * (st.flash ?? 0);
  const gWide = 0.9 * params.glow * kick;
  const gTight = 0.7 * params.glow * kick;
  const fade = st.fadeIn ?? 1;
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < h; y++) {
    const fy = (y + 0.5) / 2 - 0.5;
    const ny = ((y + 0.5) / h - 0.5) * 2;
    for (let x = 0; x < w; x++) {
      const fx = (x + 0.5) / 2 - 0.5;
      const nx = ((x + 0.5) / w - 0.5) * 2;
      const corner = 1 - 0.55 * smoothstep(0.35, 1.0, Math.hypot(nx, ny) / Math.SQRT2);
      const o = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        let v = rgba[o + c] / 255
          + gWide * sampleHalf(wide, hw, hh, fx, fy, c)
          + gTight * sampleHalf(tight, hw, hh, fx, fy, c);
        if (v > 0.75) v = 0.75 + 0.25 * (1 - Math.exp(-(v - 0.75) / 0.25));
        out[o + c] = Math.round(v * corner * fade * 255);
      }
      out[o + 3] = rgba[o + 3];
    }
  }
  return out;
}

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  const palette = shapePalette(resolved.seaColor, resolved.skyColor);
  let state = null;
  return {
    apply(f, dt = 0) {
      state = evaluate(ctx, resolved, f, dt).styleState;
    },
    object: {
      applyPostToCanvas: true,
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? state ?? evaluate(ctx, resolved, 0, 0).styleState;
        paintGround(ctx2d, W, H);
        paintDust(ctx2d, W, H, st, resolved, palette);
        paintCaption(ctx2d, W, H, st);
      },
      process(rgba, size) {
        if (!state) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const [w, h] = checkRgba(rgba, size, card.id);
        return glowGrade(rgba, w, h, state, resolved);
      },
    },
    dispose() {
      state = null;
    },
  };
}

