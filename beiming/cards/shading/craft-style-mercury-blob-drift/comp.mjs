// 来源：本文件参考 肖雄 sy-style-100 固定快照里 14-liquid 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/14-liquid/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/mercury-blob-drift comp implementation:
// Pure-JS 3D SDF raymarched liquid-mercury studio renderer (Canvas2D blit) + metallic reflection pixel filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { vec3 } from '../../_style-lib/math3d.mjs';
import { clamp, lerp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { evaluate } from './evaluate.mjs';

// Internal 16:9 raymarch resolution (high-precision upscaled onto 1280x720 before crisp native title overlay).
const RAY_W = 576;
const RAY_H = 324;
const BLOOM_W = 144;
const BLOOM_H = 81;
const FOV_Z = 2.85;

// Custom minimalist geometric vector glyphs for "MERCURY DRIFT" (100% font-independent, zero fallback).
const VECTOR_GLYPHS = Object.freeze({
  M: [[[0, 1], [0, 0], [0.5, 0.56], [1, 0], [1, 1]]],
  E: [[[0.92, 0], [0.08, 0], [0.08, 1], [0.92, 1]], [[0.08, 0.5], [0.76, 0.5]]],
  R: [[[0.1, 1], [0.1, 0], [0.68, 0], [0.88, 0.14], [0.88, 0.38], [0.68, 0.52], [0.1, 0.52]], [[0.54, 0.52], [0.92, 1]]],
  C: [[[0.92, 0.18], [0.72, 0], [0.28, 0], [0.08, 0.22], [0.08, 0.78], [0.28, 1], [0.72, 1], [0.92, 0.82]]],
  U: [[[0.08, 0], [0.08, 0.76], [0.28, 1], [0.72, 1], [0.92, 0.76], [0.92, 0]]],
  Y: [[[0.06, 0], [0.5, 0.5], [0.94, 0]], [[0.5, 0.5], [0.5, 1]]],
  D: [[[0.1, 0], [0.1, 1], [0.62, 1], [0.90, 0.76], [0.90, 0.24], [0.62, 0], [0.1, 0]]],
  I: [[[0.5, 0], [0.5, 1]]],
  F: [[[0.90, 0], [0.1, 0], [0.1, 1]], [[0.1, 0.5], [0.74, 0.5]]],
  T: [[[0.04, 0], [0.96, 0]], [[0.5, 0], [0.5, 1]]],
});

function buildBasis(cx, cy, cz, ux, uy, uz) {
  const c = vec3.norm([cx, cy, cz]);
  const u = vec3.norm(vec3.cross([ux, uy, uz], c));
  const v = vec3.cross(c, u);
  return { cx: c[0], cy: c[1], cz: c[2], ux: u[0], uy: u[1], uz: u[2], vx: v[0], vy: v[1], vz: v[2] };
}

function buildStudioRig(state, coolRgb, roseRgb) {
  const cool = [coolRgb[0] / 255, coolRgb[1] / 255, coolRgb[2] / 255];
  const rose = [roseRgb[0] / 255, roseRgb[1] / 255, roseRgb[2] / 255];
  const sweepDir = [Math.sin(state.sweepAzimuth), 0.16, Math.cos(state.sweepAzimuth)];
  const backDir = vec3.norm([0, 0.24, -1]);
  const shadowL = vec3.norm([0, 1, 0.42]);

  return {
    topBox: buildBasis(0, 1, 0.36, 0, 0, 1),
    leftStrip: buildBasis(-0.88, 0.28, 0.44, 0, 1, 0),
    rightStrip: buildBasis(0.90, 0.24, 0.22, 0, 1, 0),
    frontBounce: buildBasis(-0.12, 0.32, 1.0, 0, 1, 0),
    sweepBar: buildBasis(sweepDir[0], sweepDir[1], sweepDir[2], 0, 1, 0),
    cool,
    rose,
    backDir,
    shadowL,
    sweepStrength: state.sweepStrength,
  };
}

function rectSoftbox(rx, ry, rz, b, hsX, hsY, soft) {
  const cz = rx * b.cx + ry * b.cy + rz * b.cz;
  if (cz <= 0.001) return 0;
  const invCz = 1 / cz;
  const qx = Math.abs((rx * b.ux + ry * b.uy + rz * b.uz) * invCz);
  const qy = Math.abs((rx * b.vx + ry * b.vy + rz * b.vz) * invCz);
  if (qx >= hsX + soft || qy >= hsY + soft) return 0;
  const ex = smoothstep(hsX + soft, hsX - soft, qx);
  const ey = smoothstep(hsY + soft, hsY - soft, qy);
  return ex * ey;
}

/** Studio softbox environment: warm overhead softbox, left cool & right rose strip lights, frontal bounce, sweep bar. */
function evalStudioEnv(rx, ry, rz, rig, out, off, aaPad = 0) {
  const skyT = smoothstep(-0.24, 0.82, ry);
  let r = lerp(0.0032, 0.011, skyT);
  let g = lerp(0.0032, 0.011, skyT);
  let b = lerp(0.0055, 0.019, skyT);

  const wTop = 3.10 * rectSoftbox(rx, ry, rz, rig.topBox, 0.80, 0.38, 0.20 + aaPad);
  if (wTop > 0) {
    r += 1.00 * wTop;
    g += 0.97 * wTop;
    b += 0.91 * wTop;
  }

  const wLeft = 2.95 * rectSoftbox(rx, ry, rz, rig.leftStrip, 0.090, 0.80, 0.072 + aaPad);
  if (wLeft > 0) {
    r += rig.cool[0] * wLeft;
    g += rig.cool[1] * wLeft;
    b += rig.cool[2] * wLeft;
  }

  const wRight = 2.65 * rectSoftbox(rx, ry, rz, rig.rightStrip, 0.080, 0.72, 0.072 + aaPad);
  if (wRight > 0) {
    r += rig.rose[0] * wRight;
    g += rig.rose[1] * wRight;
    b += rig.rose[2] * wRight;
  }

  // Neutral-silver graded frontal bounce fill to keep liquid metal crisp and gleaming.
  const fb = rig.frontBounce;
  const fcz = rx * fb.cx + ry * fb.cy + rz * fb.cz;
  if (fcz > 0.001) {
    const invF = 1 / fcz;
    const qx = Math.abs((rx * fb.ux + ry * fb.uy + rz * fb.uz) * invF);
    const qyRaw = (rx * fb.vx + ry * fb.vy + rz * fb.vz) * invF;
    const qy = Math.abs(qyRaw);
    const pad = 0.14 + aaPad;
    if (qx < 0.50 + pad && qy < 0.36 + pad) {
      const e = smoothstep(0.50 + pad, 0.50 - pad, qx) * smoothstep(0.36 + pad, 0.36 - pad, qy);
      const grad = 0.05 + 0.95 * smoothstep(-0.30, 0.42, qyRaw);
      const wF = 0.82 * e * grad;
      r += 0.96 * wF;
      g += 0.95 * wF;
      b += 0.98 * wF;
    }
  }

  // Subtle cool-indigo backlight rim (kept restrained so silver chrome doesn't wash purple).
  const backDot = rx * rig.backDir[0] + ry * rig.backDir[1] + rz * rig.backDir[2];
  if (backDot > 0.32) {
    const wB = 0.34 * smoothstep(0.32, 1.0, backDot);
    r += 0.34 * wB;
    g += 0.30 * wB;
    b += 0.82 * wB;
  }

  // Sweeping studio strip bar during Act 3.
  if (rig.sweepStrength > 0.01) {
    const wS = rig.sweepStrength * rectSoftbox(rx, ry, rz, rig.sweepBar, 0.052, 1.28, 0.044 + aaPad * 0.6);
    if (wS > 0) {
      r += 1.00 * wS;
      g += 0.98 * wS;
      b += 0.95 * wS;
    }
  }

  out[off] = r;
  out[off + 1] = g;
  out[off + 2] = b;
}

/** Smooth polynomial minimum for surface-tension liquid merging. */
function smin(a, b, k) {
  const diff = a - b;
  const h = k - (diff < 0 ? -diff : diff);
  if (h <= 0) return a < b ? a : b;
  const t = h / k;
  return (a < b ? a : b) - 0.25 * t * t * k;
}

/** Pack per-frame SDF primitives into flat typed arrays for zero-allocation hot loops. */
function packSceneData(state) {
  const blobs = state.blobs;
  const nBlobs = blobs.length;
  // Stride 12: x, y, z, invRx, invRy, invRz, invRx2, invRy2, invRz2, maxR, amp, phase
  const blobArr = new Float64Array(nBlobs * 12);
  for (let i = 0; i < nBlobs; i++) {
    const b = blobs[i];
    const rx = Math.max(0.008, b.rx);
    const ry = Math.max(0.008, b.ry);
    const rz = Math.max(0.008, b.rz);
    const o = i * 12;
    blobArr[o] = b.x;
    blobArr[o + 1] = b.y;
    blobArr[o + 2] = b.z;
    blobArr[o + 3] = 1 / rx;
    blobArr[o + 4] = 1 / ry;
    blobArr[o + 5] = 1 / rz;
    blobArr[o + 6] = 1 / (rx * rx);
    blobArr[o + 7] = 1 / (ry * ry);
    blobArr[o + 8] = 1 / (rz * rz);
    blobArr[o + 9] = Math.max(rx, ry, rz);
    blobArr[o + 10] = b.rippleAmp;
    blobArr[o + 11] = b.ripplePhase;
  }

  const sats = state.satellites;
  const nSats = sats.length;
  const satArr = new Float64Array(nSats * 4);
  for (let i = 0; i < nSats; i++) {
    const o = i * 4;
    satArr[o] = sats[i].x;
    satArr[o + 1] = sats[i].y;
    satArr[o + 2] = sats[i].z;
    satArr[o + 3] = sats[i].r;
  }

  // Precompute astrolabe rotation trigonometric constants.
  const ast = state.astrolabe;
  const cy = Math.cos(-ast.yaw), sy = Math.sin(-ast.yaw);
  const cp = Math.cos(ast.pitch), sp = Math.sin(ast.pitch);
  const cs = Math.cos(ast.innerSpin), ss = Math.sin(ast.innerSpin);
  // Fixed 56° meridian tilt around X for the intersecting inner astrolabe ring.
  const ct = Math.cos(0.98), st = Math.sin(0.98);

  const morphing = ast.morph > 0.001 && ast.morph < 0.999;
  const conservative = morphing || state.column.active;

  return {
    blobArr,
    nBlobs,
    satArr,
    nSats,
    kBlend: state.params.mergeTension,
    crown: state.crown,
    column: state.column,
    ast,
    cy, sy, cp, sp, cs, ss, ct, st,
    bMin: state.bounds.min,
    bMax: state.bounds.max,
    stepScale: morphing ? 0.56 : conservative ? 0.62 : 0.78,
  };
}

function evalAstrolabeSDF(px, py, pz, sc) {
  const ast = sc.ast;
  const dx = px;
  const dy = py - ast.y;
  const dz = pz;

  // Rotate into astrolabe local coordinates: first rotY(-yaw), then rotX(pitch).
  const x1 = dx * sc.cy - dz * sc.sy;
  const z1 = dx * sc.sy + dz * sc.cy;
  const y2 = dy * sc.cp + z1 * sc.sp;
  const z2 = -dy * sc.sp + z1 * sc.cp;

  // Outer sculpted liquid-chrome ring standing upright in the XY plane (torus around Z).
  const rXY = Math.hypot(x1, y2);
  const dOuter = Math.hypot(rXY - ast.outerR, z2) - ast.outerTube;

  // Counter-tilted slim meridian ring spinning inside the outer ring.
  const mx = x1 * sc.cs - z2 * sc.ss;
  const mz = x1 * sc.ss + z2 * sc.cs;
  const my = y2 * sc.ct + mz * sc.st;
  const mz2 = -y2 * sc.st + mz * sc.ct;
  const rInner = Math.hypot(mx, my);
  const dInner = Math.hypot(rInner - ast.innerR, mz2) - ast.innerTube;

  // Smooth surface-tension weld where the meridian ring joins the outer ring.
  const dRings = smin(dOuter, dInner, 0.11);

  // Suspended mercury core pearl hovering inside the ring center.
  const dCore = Math.hypot(x1, y2, z2) - ast.coreR;
  return dRings < dCore ? dRings : dCore;
}

/** Unified liquid-mercury signed distance field (exact bounding-sphere skips for speed). */
function evalMercurySDF(px, py, pz, sc) {
  let d = 1e3;
  const k = sc.kBlend;

  // Skip pre-morph masses completely once fully cast into the floating astrolabe.
  if (sc.ast.morph < 0.999) {
    const ba = sc.blobArr;
    for (let i = 0, o = 0; i < sc.nBlobs; i++, o += 12) {
      const qx = px - ba[o];
      const qy = py - ba[o + 1];
      const qz = pz - ba[o + 2];
      const maxR = ba[o + 9];
      const amp = ba[o + 10];
      const distSq = qx * qx + qy * qy + qz * qz;
      const cull = d + k + maxR + amp + 0.05;
      if (cull > 0 && distSq > cull * cull) continue;

      const k0 = Math.hypot(qx * ba[o + 3], qy * ba[o + 4], qz * ba[o + 5]);
      const k1 = Math.hypot(qx * ba[o + 6], qy * ba[o + 7], qz * ba[o + 8]);
      let e = (k1 > 1e-6 ? (k0 * (k0 - 1)) / k1 : -maxR) * 0.84;
      if (amp > 0) {
        const rho = Math.hypot(qx, qz);
        if (rho < 1.35) {
          e -= amp * Math.sin(rho * 18.5 - ba[o + 11]) * smoothstep(1.32, 0.06, rho);
        }
      }
      d = smin(d, e, k);
    }

    if (sc.crown.active) {
      const cx = px - sc.crown.x;
      const cz = pz - sc.crown.z;
      const rXZ = Math.hypot(cx, cz);
      if (rXZ < sc.crown.radius + 0.35 && py < sc.crown.height + 0.35 && py > -0.25) {
        const theta = Math.atan2(cz, cx);
        const top = sc.crown.height * (0.74 + 0.26 * Math.cos(sc.crown.lobes * theta));
        const taper = 1.14 - 0.72 * clamp(py / Math.max(top, 1e-3), 0, 1);
        const wall = Math.abs(rXZ - sc.crown.radius) - sc.crown.wall * taper;
        const dc = Math.max(Math.max(wall, py - top), -py - 0.04) * 0.82;
        d = smin(d, dc, 0.085);
      }
    }

    if (sc.column.active) {
      const col = sc.column;
      const span = Math.max(col.height - col.baseY, 1e-3);
      const s = clamp((py - col.baseY) / span, 0, 1);
      const s2 = s * s;
      const qx = px - col.swayX * s2;
      const qz = pz - col.swayZ * s2;
      const cy = clamp(py, col.baseY, col.height);
      const rad = col.radius * (1 - 0.22 * s);
      let dCol = Math.hypot(qx, py - cy, qz) - rad;

      // Twin counter-twisting helical chrome tendrils braiding up the rising column (smooth scaled distance).
      if (col.tendrilOffset > 0.005) {
        const ang = s * col.helixTwist;
        const tR = col.tendrilOffset * Math.sin(Math.PI * s);
        const tx = Math.cos(ang) * tR;
        const tz = Math.sin(ang) * tR;
        const dT1 = (Math.hypot(qx - tx, py - cy, qz - tz) - col.tendrilRadius) * 0.78;
        const dT2 = (Math.hypot(qx + tx, py - cy, qz + tz) - col.tendrilRadius) * 0.78;
        dCol = smin(dCol, dT1 < dT2 ? dT1 : dT2, 0.16);
      }
      d = smin(d, dCol, col.blendK);
    }
  }

  if (sc.ast.morph > 0.001) {
    const dAst = evalAstrolabeSDF(px, py, pz, sc);
    d = sc.ast.morph >= 0.999 ? dAst : lerp(d, dAst, sc.ast.morph);
  }

  // Orbiting mercury satellite droplets blending smoothly via surface tension when near the ring.
  const sa = sc.satArr;
  for (let i = 0, o = 0; i < sc.nSats; i++, o += 4) {
    const ds = Math.hypot(px - sa[o], py - sa[o + 1], pz - sa[o + 2]) - sa[o + 3];
    d = smin(d, ds, 0.28);
  }

  return d;
}

function intersectAABB(ox, oy, oz, dx, dy, dz, bMin, bMax, outT) {
  const ix = Math.abs(dx) > 1e-8 ? 1 / dx : 1e8;
  const iy = Math.abs(dy) > 1e-8 ? 1 / dy : 1e8;
  const iz = Math.abs(dz) > 1e-8 ? 1 / dz : 1e8;

  let t0x = (bMin[0] - ox) * ix;
  let t1x = (bMax[0] - ox) * ix;
  if (t0x > t1x) { const tmp = t0x; t0x = t1x; t1x = tmp; }

  let t0y = (bMin[1] - oy) * iy;
  let t1y = (bMax[1] - oy) * iy;
  if (t0y > t1y) { const tmp = t0y; t0y = t1y; t1y = tmp; }

  let t0z = (bMin[2] - oz) * iz;
  let t1z = (bMax[2] - oz) * iz;
  if (t0z > t1z) { const tmp = t0z; t0z = t1z; t1z = tmp; }

  const tNear = Math.max(t0x, t0y, t0z);
  const tFar = Math.min(t1x, t1y, t1z);
  if (tFar < Math.max(tNear, 0)) return false;
  outT[0] = tNear > 0 ? tNear : 0;
  outT[1] = tFar;
  return true;
}

function marchMercury(ox, oy, oz, dx, dy, dz, sc, maxSteps, tmpBox, minStart = 0) {
  if (!intersectAABB(ox, oy, oz, dx, dy, dz, sc.bMin, sc.bMax, tmpBox)) return -1;
  let t = tmpBox[0] > minStart ? tmpBox[0] : minStart;
  let tPrev = t;
  const tMax = tmpBox[1];
  if (t > tMax) return -1;
  const stepScale = sc.stepScale;

  for (let i = 0; i < maxSteps; i++) {
    const h = evalMercurySDF(ox + dx * t, oy + dy * t, oz + dz * t, sc);
    const eps = 0.0007 + 0.0006 * t;
    if (h < eps) {
      if (minStart > 0 && i === 0 && h < 0) {
        // Skip grazing self-intersection right at secondary bounce origin.
        t += 0.018;
        tPrev = t;
        continue;
      }
      // Bracketed bisection refinement eliminates any overshoot pits on rippled/helical skirts.
      if (h < 0 && t > tPrev) {
        let lo = tPrev;
        let hi = t;
        for (let b = 0; b < 3; b++) {
          const mid = 0.5 * (lo + hi);
          const hm = evalMercurySDF(ox + dx * mid, oy + dy * mid, oz + dz * mid, sc);
          if (hm < 0) hi = mid;
          else lo = mid;
        }
        return 0.5 * (lo + hi);
      }
      return t;
    }
    tPrev = t;
    t += h * stepScale;
    if (t > tMax) return -1;
  }
  return -1;
}

function evalNormal(px, py, pz, sc, outN) {
  const e = 0.0014;
  const h1 = evalMercurySDF(px + e, py - e, pz - e, sc);
  const h2 = evalMercurySDF(px - e, py - e, pz + e, sc);
  const h3 = evalMercurySDF(px - e, py + e, pz - e, sc);
  const h4 = evalMercurySDF(px + e, py + e, pz + e, sc);
  const nx = h1 - h2 - h3 + h4;
  const ny = -h1 - h2 + h3 + h4;
  const nz = -h1 + h2 - h3 + h4;
  const inv = 1 / Math.max(1e-9, Math.hypot(nx, ny, nz));
  outN[0] = nx * inv;
  outN[1] = ny * inv;
  outN[2] = nz * inv;
}

function evalFloorShadow(px, pz, sc, rig) {
  const lx = rig.shadowL[0], ly = rig.shadowL[1], lz = rig.shadowL[2];
  let s = clamp(evalMercurySDF(px + lx * 0.06, ly * 0.06, pz + lz * 0.06, sc) / 0.055, 0, 1);
  s *= clamp(0.24 + 0.76 * (evalMercurySDF(px + lx * 0.28, ly * 0.28, pz + lz * 0.28, sc) / 0.25), 0, 1);
  s *= clamp(0.46 + 0.54 * (evalMercurySDF(px + lx * 0.74, ly * 0.74, pz + lz * 0.74, sc) / 0.68), 0, 1);
  return s;
}

function evalFloorBase(px, pz, out, off) {
  const r2 = px * px + pz * pz;
  // Subtle organic dark-slate table grain (prevents sterile CG flatness).
  const mot = 0.85 + 0.15 * (
    0.52 * Math.sin(px * 2.1 + Math.cos(pz * 1.9)) * Math.cos(pz * 2.3)
    + 0.48 * Math.sin(px * 4.7 - pz * 3.8)
  );
  const spotCore = Math.exp(-r2 * 0.42);
  const spotWide = Math.exp(-r2 * 0.095);
  out[off] = (0.0032 + 0.022 * spotCore + 0.006 * spotWide) * mot;
  out[off + 1] = (0.0032 + 0.021 * spotCore + 0.004 * spotWide) * mot;
  out[off + 2] = (0.0048 + 0.028 * spotCore + 0.013 * spotWide) * mot;
}

function evalBackdrop(rdx, rdy, rdz, camDirXZ, out, off) {
  const gy = smoothstep(-0.10, 0.58, rdy);
  let r = lerp(0.0024, 0.0058, gy);
  let g = lerp(0.0026, 0.0056, gy);
  let b = lerp(0.0042, 0.0110, gy);
  const dx = rdx - camDirXZ[0];
  const dz = rdz - camDirXZ[1];
  const halo = Math.exp(-(dx * dx + dz * dz) / 0.30) * smoothstep(-0.10, 0.30, rdy);
  out[off] = r + 0.011 * halo;
  out[off + 1] = g + 0.008 * halo;
  out[off + 2] = b + 0.022 * halo;
}

function shadeMercurySurface(px, py, pz, rdx, rdy, rdz, nx, ny, nz, sc, rig, pearlLevel, tSec, allowBounce, scratch, out, off) {
  const ndotv = -(rdx * nx + rdy * ny + rdz * nz);
  const cosT = ndotv > 0 ? ndotv : 0;
  const rx = rdx + 2 * ndotv * nx;
  const ry = rdy + 2 * ndotv * ny;
  const rz = rdz + 2 * ndotv * nz;

  // Grazing thin-film pearlescence: silky harmonic thickness field -> pearl-aqua/silver/rose interference.
  let tintR = 1, tintG = 1, tintB = 1;
  if (pearlLevel > 0.005) {
    const flow = 0.5 + 0.28 * Math.sin(px * 2.3 + py * 1.8 + tSec * 0.42) + 0.22 * Math.cos(pz * 2.5 - py * 2.1);
    const phase = flow * 0.95 + cosT * 0.58 + 0.08;
    const irR = 0.52 + 0.48 * Math.cos(6.2831853 * (phase + 0.08));
    const irG = 0.54 + 0.46 * Math.cos(6.2831853 * (phase + 0.36));
    const irB = 0.56 + 0.44 * Math.cos(6.2831853 * (phase + 0.68));
    const w = pearlLevel * (0.12 + 0.88 * Math.pow(1 - cosT, 1.45));
    tintR = lerp(1, irR * 1.22, w);
    tintG = lerp(1, irG * 1.22, w);
    tintB = lerp(1, irB * 1.22, w);
  }

  // Polished liquid-mercury Schlick Fresnel (warm platinum-silver base) + grazing specular AA pad.
  const f1 = 1 - cosT;
  const f5 = f1 * f1 * f1 * f1 * f1;
  const aaPad = 0.16 * f1 * f1;
  const f0R = clamp(0.972 * tintR, 0, 1);
  const f0G = clamp(0.960 * tintG, 0, 1);
  const f0B = clamp(0.942 * tintB, 0, 1);
  const frR = f0R + (1 - f0R) * f5;
  const frG = f0G + (1 - f0G) * f5;
  const frB = f0B + (1 - f0B) * f5;

  let reflR = 0, reflG = 0, reflB = 0;
  let t2 = -1;
  if (allowBounce) {
    t2 = marchMercury(px + nx * 0.028, py + ny * 0.028, pz + nz * 0.028, rx, ry, rz, sc, 30, scratch.box2, 0.032);
  }

  if (t2 > 0.032) {
    const p2x = px + nx * 0.028 + rx * t2;
    const p2y = py + ny * 0.028 + ry * t2;
    const p2z = pz + nz * 0.028 + rz * t2;
    evalNormal(p2x, p2y, p2z, sc, scratch.n2);
    const n2x = scratch.n2[0], n2y = scratch.n2[1], n2z = scratch.n2[2];
    const dot2 = -(rx * n2x + ry * n2y + rz * n2z);
    const r2x = rx + 2 * dot2 * n2x;
    const r2y = ry + 2 * dot2 * n2y;
    const r2z = rz + 2 * dot2 * n2z;
    if (r2y < 0) {
      const tf2 = -p2y / Math.min(r2y, -0.025);
      const fx = p2x + r2x * tf2;
      const fz = p2z + r2z * tf2;
      evalFloorBase(fx, fz, scratch.tmpC, 0);
      const sh2 = lerp(0.35, 1.0, evalFloorShadow(fx, fz, sc, rig));
      const mist = Math.exp(-tf2 * 1.15);
      reflR = (scratch.tmpC[0] * sh2 * 1.65 + 0.052 * mist) * 0.94;
      reflG = (scratch.tmpC[1] * sh2 * 1.65 + 0.048 * mist) * 0.93;
      reflB = (scratch.tmpC[2] * sh2 * 1.65 + 0.064 * mist) * 0.91;
    } else {
      evalStudioEnv(r2x, r2y, r2z, rig, scratch.tmpC, 0, aaPad + 0.08);
      reflR = scratch.tmpC[0] * 0.94;
      reflG = scratch.tmpC[1] * 0.93;
      reflB = scratch.tmpC[2] * 0.91;
    }
  } else {
    evalStudioEnv(rx, ry, rz, rig, scratch.envC, 0, aaPad);
    if (ry < 0.06) {
      const ryClamped = ry < -0.022 ? ry : -0.022;
      const tf = -py / ryClamped;
      const fx = px + rx * tf;
      const fz = pz + rz * tf;
      evalFloorBase(fx, fz, scratch.tmpC, 0);
      const sh = lerp(0.35, 1.0, evalFloorShadow(fx, fz, sc, rig));
      const mist = Math.exp(-tf * 1.15);
      const flR = scratch.tmpC[0] * sh * 1.65 + 0.052 * mist;
      const flG = scratch.tmpC[1] * sh * 1.65 + 0.048 * mist;
      const flB = scratch.tmpC[2] * sh * 1.65 + 0.064 * mist;
      const mixEnv = smoothstep(-0.12, 0.06, ry);
      reflR = lerp(flR, scratch.envC[0], mixEnv);
      reflG = lerp(flG, scratch.envC[1], mixEnv);
      reflB = lerp(flB, scratch.envC[2], mixEnv);
    } else {
      reflR = scratch.envC[0];
      reflG = scratch.envC[1];
      reflB = scratch.envC[2];
    }
  }

  // Soft crevice ambient occlusion between merging mercury droplets.
  const ao = clamp(0.46 + 0.54 * (evalMercurySDF(px + nx * 0.14, py + ny * 0.14, pz + nz * 0.14, sc) / 0.14), 0.15, 1.0);
  out[off] = reflR * frR * ao;
  out[off + 1] = reflG * frG * ao;
  out[off + 2] = reflB * frB * ao;
}

/** Fast 5-tap separable Gaussian blur over an RGB Float32Array. */
function blurRgb5(src, dst, w, h, horizontal, step = 1) {
  const w0 = 0.22702703;
  const w1 = 0.31621622;
  const w2 = 0.07027027;
  if (horizontal) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const xm1 = Math.max(0, x - step);
        const xp1 = Math.min(w - 1, x + step);
        const xm2 = Math.max(0, x - step * 2);
        const xp2 = Math.min(w - 1, x + step * 2);
        const o = (row + x) * 3;
        const i1 = (row + xm1) * 3;
        const i2 = (row + xp1) * 3;
        const i3 = (row + xm2) * 3;
        const i4 = (row + xp2) * 3;
        dst[o] = src[o] * w0 + (src[i1] + src[i2]) * w1 + (src[i3] + src[i4]) * w2;
        dst[o + 1] = src[o + 1] * w0 + (src[i1 + 1] + src[i2 + 1]) * w1 + (src[i3 + 1] + src[i4 + 1]) * w2;
        dst[o + 2] = src[o + 2] * w0 + (src[i1 + 2] + src[i2 + 2]) * w1 + (src[i3 + 2] + src[i4 + 2]) * w2;
      }
    }
  } else {
    for (let y = 0; y < h; y++) {
      const ym1 = Math.max(0, y - step) * w;
      const yp1 = Math.min(h - 1, y + step) * w;
      const ym2 = Math.max(0, y - step * 2) * w;
      const yp2 = Math.min(h - 1, y + step * 2) * w;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const o = (row + x) * 3;
        const i1 = (ym1 + x) * 3;
        const i2 = (yp1 + x) * 3;
        const i3 = (ym2 + x) * 3;
        const i4 = (yp2 + x) * 3;
        dst[o] = src[o] * w0 + (src[i1] + src[i2]) * w1 + (src[i3] + src[i4]) * w2;
        dst[o + 1] = src[o + 1] * w0 + (src[i1 + 1] + src[i2 + 1]) * w1 + (src[i3 + 1] + src[i4 + 1]) * w2;
        dst[o + 2] = src[o + 2] * w0 + (src[i1 + 2] + src[i2 + 2]) * w1 + (src[i3 + 2] + src[i4 + 2]) * w2;
      }
    }
  }
}

function acesTone(x) {
  const v = x > 0 ? x : 0;
  return clamp((v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14), 0, 1);
}

function drawVectorWord(ctx, word, startX, y, charW, charH, gap, strokeWidth, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = strokeWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  let cursor = startX;
  for (let i = 0; i < word.length; i++) {
    const ch = word[i];
    if (ch === ' ') {
      cursor += charW * 0.72 + gap;
      continue;
    }
    const strokes = VECTOR_GLYPHS[ch];
    if (strokes) {
      const wScale = ch === 'I' ? charW * 0.45 : charW;
      ctx.beginPath();
      for (let s = 0; s < strokes.length; s++) {
        const poly = strokes[s];
        ctx.moveTo(cursor + poly[0][0] * wScale, y + poly[0][1] * charH);
        for (let p = 1; p < poly.length; p++) {
          ctx.lineTo(cursor + poly[p][0] * wScale, y + poly[p][1] * charH);
        }
      }
      ctx.stroke();
      cursor += wScale + gap;
    } else {
      cursor += charW + gap;
    }
  }
  ctx.restore();
  return cursor;
}

function measureVectorWord(word, charW, gap) {
  let w = 0;
  for (let i = 0; i < word.length; i++) {
    const ch = word[i];
    if (ch === ' ') w += charW * 0.72 + gap;
    else w += (ch === 'I' ? charW * 0.45 : charW) + gap;
  }
  return Math.max(0, w - gap);
}

/** Minimal gallery bottom caption using ONLY warehouse font subsets + vector geometric glyphs (zero system fallback). */
function drawStudioCaption(ctx, w, h, state) {
  const alpha = state.titleAlpha;
  if (alpha <= 0.01) return;

  ctx.save();
  const slideY = (1 - alpha) * 14;
  const yCenter = Math.round(h * 0.924 + slideY);
  const charH = Math.round(h * 0.028);
  const charW = Math.round(charH * 0.74);
  const gap = Math.round(lerp(charW * 0.80, charW * 0.60, alpha));

  const leftWord = 'MERCURY';
  const rightWord = 'DRIFT';
  const leftW = measureVectorWord(leftWord, charW, gap);
  const rightW = measureVectorWord(rightWord, charW, gap);
  const spaceBetween = Math.round(charW * 1.45);
  const emblemW = 78;
  const tagW = 68;
  const dividerGap = 24;

  const totalW = emblemW + dividerGap + leftW + spaceBetween + rightW + dividerGap + tagW;
  let x = Math.round((w - totalW) * 0.5);

  ctx.globalAlpha = alpha;

  // 1. Beiming brushstroke seal using exact 2-glyph MaShanZheng subset ("北冥").
  ctx.font = '400 32px "MaShanZheng"';
  ctx.fillStyle = 'rgba(236, 240, 255, 0.88)';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('北冥', x, yCenter + 1);
  x += emblemW;

  // Vertical hairline divider.
  ctx.strokeStyle = 'rgba(204, 214, 246, 0.36)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + dividerGap * 0.35, yCenter - charH * 0.52);
  ctx.lineTo(x + dividerGap * 0.35, yCenter + charH * 0.52);
  ctx.stroke();
  x += dividerGap;

  // 2. Crisp custom geometric vector title: light "MERCURY" + luminous bold "DRIFT".
  const yTop = yCenter - charH * 0.5;
  drawVectorWord(ctx, leftWord, x, yTop, charW, charH, gap, 1.55, 'rgba(226, 232, 252, 0.80)');
  x += leftW + spaceBetween;

  ctx.save();
  ctx.shadowColor = 'rgba(186, 214, 255, 0.55)';
  ctx.shadowBlur = 10;
  drawVectorWord(ctx, rightWord, x, yTop, charW, charH, gap, 2.85, 'rgba(255, 255, 255, 0.96)');
  ctx.restore();
  x += rightW;

  // Right vertical hairline divider.
  ctx.strokeStyle = 'rgba(204, 214, 246, 0.36)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + dividerGap * 0.5, yCenter - charH * 0.52);
  ctx.lineTo(x + dividerGap * 0.5, yCenter + charH * 0.52);
  ctx.stroke();
  x += dividerGap;

  // 3. Minimal numeric index strictly within Barlow subset ("01·30").
  ctx.font = '300 17px "Barlow"';
  ctx.fillStyle = 'rgba(218, 228, 250, 0.78)';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('01·30', x, yCenter + 1);

  ctx.restore();
}

function makeOffscreen(ctx2d, w, h) {
  const doc = ctx2d?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') {
    return new globalThis.OffscreenCanvas(w, h);
  }
  return null;
}

export function create(ctx = {}, givenParams = {}) {
  const resolved = resolveStyleParams(card, givenParams);
  let frame = null;
  let sub = 0;

  // Persistent scratch & render buffers reused across frames (zero per-frame GC spikes).
  let workCanvas = null;
  let workCtx = null;
  let workImg = null;
  const hdrBuf = new Float32Array(RAY_W * RAY_H * 3);
  const dofTmp = new Float32Array(RAY_W * RAY_H * 3);
  const dofBuf = new Float32Array(RAY_W * RAY_H * 3);
  const depthBuf = new Float32Array(RAY_W * RAY_H);
  const bloomA = new Float32Array(BLOOM_W * BLOOM_H * 3);
  const bloomB = new Float32Array(BLOOM_W * BLOOM_H * 3);
  const bloomWide = new Float32Array(BLOOM_W * BLOOM_H * 3);
  const scratch = {
    box1: new Float64Array(2),
    box2: new Float64Array(2),
    n1: new Float64Array(3),
    n2: new Float64Array(3),
    tmpC: new Float64Array(3),
    envC: new Float64Array(3),
    colC: new Float64Array(3),
  };

  function ensureWorkCanvas(ctx2d) {
    if (workCanvas) return true;
    workCanvas = makeOffscreen(ctx2d, RAY_W, RAY_H);
    if (!workCanvas) return false;
    workCtx = workCanvas.getContext('2d');
    workImg = workCtx.createImageData(RAY_W, RAY_H);
    return true;
  }

  function renderStudioRaymarch(state) {
    const p = state.params;
    const coolRgb = parseHexColor(p.coolStripColor, [154, 200, 255]);
    const roseRgb = parseHexColor(p.roseStripColor, [238, 104, 218]);
    const rig = buildStudioRig(state, coolRgb, roseRgb);
    const sc = packSceneData(state);

    const ro = state.camera.pos;
    const ta = state.camera.aim;
    const rox = ro[0], roy = ro[1], roz = ro[2];
    const camW = vec3.norm([ta[0] - rox, ta[1] - roy, ta[2] - roz]);
    const camU = vec3.norm(vec3.cross(camW, [0, 1, 0]));
    const camV = vec3.cross(camU, camW);

    const xzLen = Math.max(1e-6, Math.hypot(rox, roz));
    const camDirXZ = [-rox / xzLen, -roz / xzLen];

    const fade = state.fadeIn;
    const deckReflect = p.deckReflect;
    const invH = 1 / RAY_H;

    // 1. Raymarch HDR linear radiance + depth buffer.
    for (let y = 0; y < RAY_H; y++) {
      // Flip Y so y=0 is top of image (positive world up).
      const uvY = 1 - ((y + 0.5) * 2) * invH;
      const row = y * RAY_W;
      for (let x = 0; x < RAY_W; x++) {
        const uvX = ((x + 0.5) * 2 - RAY_W) * invH;
        const dxRaw = camU[0] * uvX + camV[0] * uvY + camW[0] * FOV_Z;
        const dyRaw = camU[1] * uvX + camV[1] * uvY + camW[1] * FOV_Z;
        const dzRaw = camU[2] * uvX + camV[2] * uvY + camW[2] * FOV_Z;
        const invL = 1 / Math.hypot(dxRaw, dyRaw, dzRaw);
        const rdx = dxRaw * invL;
        const rdy = dyRaw * invL;
        const rdz = dzRaw * invL;

        const tHit = marchMercury(rox, roy, roz, rdx, rdy, rdz, sc, 76, scratch.box1);
        const tFloor = rdy < -1e-4 ? -roy / rdy : 1e9;
        const pIdx = row + x;
        const o3 = pIdx * 3;

        if (tHit > 0 && tHit < tFloor) {
          const hx = rox + rdx * tHit;
          const hy = roy + rdy * tHit;
          const hz = roz + rdz * tHit;
          evalNormal(hx, hy, hz, sc, scratch.n1);
          shadeMercurySurface(
            hx, hy, hz, rdx, rdy, rdz,
            scratch.n1[0], scratch.n1[1], scratch.n1[2],
            sc, rig, state.pearlLevel, state.t, true, scratch, hdrBuf, o3,
          );
          depthBuf[pIdx] = tHit;
        } else if (tFloor < 1e8) {
          const fx = rox + rdx * tFloor;
          const fz = roz + rdz * tFloor;
          depthBuf[pIdx] = tFloor;
          const sh = evalFloorShadow(fx, fz, sc, rig);
          evalFloorBase(fx, fz, scratch.colC, 0);
          const shMul = lerp(0.18, 1.0, sh);
          let r = scratch.colC[0] * shMul;
          let g = scratch.colC[1] * shMul;
          let b = scratch.colC[2] * shMul;

          // Floor Fresnel mirror reflection of liquid mercury above.
          const rrx = rdx, rry = -rdy, rrz = rdz;
          const tr = marchMercury(fx, 0.002, fz, rrx, rry, rrz, sc, 44, scratch.box1);
          const f1 = 1 - clamp(-rdy, 0, 1);
          const fres = 0.08 + 0.92 * f1 * f1 * f1 * f1 * f1;
          if (tr > 0) {
            const qx = fx + rrx * tr;
            const qy = 0.002 + rry * tr;
            const qz = fz + rrz * tr;
            evalNormal(qx, qy, qz, sc, scratch.n1);
            shadeMercurySurface(
              qx, qy, qz, rrx, rry, rrz,
              scratch.n1[0], scratch.n1[1], scratch.n1[2],
              sc, rig, state.pearlLevel, state.t, false, scratch, scratch.tmpC, 0,
            );
            const rGain = lerp(0.36, 0.74, fres) * deckReflect * Math.exp(-tr * 0.82);
            r += scratch.tmpC[0] * rGain;
            g += scratch.tmpC[1] * rGain;
            b += scratch.tmpC[2] * rGain;
          } else {
            evalStudioEnv(rrx, rry, rrz, rig, scratch.tmpC, 0);
            const envDeck = 0.024 * deckReflect;
            r += scratch.tmpC[0] * envDeck;
            g += scratch.tmpC[1] * envDeck;
            b += scratch.tmpC[2] * envDeck;
          }

          evalBackdrop(rdx, rdy, rdz, camDirXZ, scratch.tmpC, 0);
          const distFade = smoothstep(3.1, 8.8, Math.hypot(fx, fz));
          hdrBuf[o3] = lerp(r, scratch.tmpC[0], distFade);
          hdrBuf[o3 + 1] = lerp(g, scratch.tmpC[1], distFade);
          hdrBuf[o3 + 2] = lerp(b, scratch.tmpC[2], distFade);
        } else {
          evalBackdrop(rdx, rdy, rdz, camDirXZ, hdrBuf, o3);
          depthBuf[pIdx] = 40;
        }

        if (fade < 0.999) {
          hdrBuf[o3] *= fade;
          hdrBuf[o3 + 1] *= fade;
          hdrBuf[o3 + 2] *= fade;
        }
      }
    }

    // 2. Fast optical depth-of-field blend (keeps hero chrome razor-crisp while softening near/far floor).
    blurRgb5(hdrBuf, dofTmp, RAY_W, RAY_H, true, 2);
    blurRgb5(dofTmp, dofBuf, RAY_W, RAY_H, false, 2);
    const invFocus = 1 / Math.max(0.4, state.camera.focusDist);
    const blurScale = state.camera.blurStrength;
    for (let pIdx = 0, o3 = 0; pIdx < RAY_W * RAY_H; pIdx++, o3 += 3) {
      const z = depthBuf[pIdx];
      const coc = clamp(Math.abs(invFocus - 1 / Math.max(z, 0.3)) * 5.2 * blurScale, 0, 0.82);
      if (coc > 0.04) {
        hdrBuf[o3] = lerp(hdrBuf[o3], dofBuf[o3], coc);
        hdrBuf[o3 + 1] = lerp(hdrBuf[o3 + 1], dofBuf[o3 + 1], coc);
        hdrBuf[o3 + 2] = lerp(hdrBuf[o3 + 2], dofBuf[o3 + 2], coc);
      }
    }

    // 3. Two-tier HDR specular bloom extraction & separable Gaussian glow.
    const bloomGain = p.bloomGain;
    if (bloomGain > 0.005) {
      const th = 1.28;
      for (let by = 0; by < BLOOM_H; by++) {
        const sy0 = Math.min(RAY_H - 1, Math.floor((by / BLOOM_H) * RAY_H));
        const sy1 = Math.min(RAY_H - 1, sy0 + 2);
        for (let bx = 0; bx < BLOOM_W; bx++) {
          const sx0 = Math.min(RAY_W - 1, Math.floor((bx / BLOOM_W) * RAY_W));
          const sx1 = Math.min(RAY_W - 1, sx0 + 2);
          const i0 = (sy0 * RAY_W + sx0) * 3;
          const i1 = (sy0 * RAY_W + sx1) * 3;
          const i2 = (sy1 * RAY_W + sx0) * 3;
          const i3 = (sy1 * RAY_W + sx1) * 3;
          const r = 0.25 * (hdrBuf[i0] + hdrBuf[i1] + hdrBuf[i2] + hdrBuf[i3]);
          const g = 0.25 * (hdrBuf[i0 + 1] + hdrBuf[i1 + 1] + hdrBuf[i2 + 1] + hdrBuf[i3 + 1]);
          const b = 0.25 * (hdrBuf[i0 + 2] + hdrBuf[i1 + 2] + hdrBuf[i2 + 2] + hdrBuf[i3 + 2]);
          const peak = Math.max(r, g, b);
          const keep = smoothstep(th, th * 2.0 + 0.45, peak) * Math.min(peak, 7.5) / Math.max(peak, 1e-3);
          const bo = (by * BLOOM_W + bx) * 3;
          bloomA[bo] = r * keep;
          bloomA[bo + 1] = g * keep;
          bloomA[bo + 2] = b * keep;
        }
      }
      blurRgb5(bloomA, bloomB, BLOOM_W, BLOOM_H, true, 1);
      blurRgb5(bloomB, bloomA, BLOOM_W, BLOOM_H, false, 1);
      blurRgb5(bloomA, bloomB, BLOOM_W, BLOOM_H, true, 2);
      blurRgb5(bloomB, bloomWide, BLOOM_W, BLOOM_H, false, 2);
    }

    // 4. Composite HDR + chromatic fringe + bloom -> ACES filmic tonemap -> gamma -> vignette & micro-grain.
    const out = workImg.data;
    const expo = 1.14;
    const invGamma = 1 / 2.2;
    const grainSeed = Math.imul(state.frame | 0, 97) + 19;
    const scaleBX = (BLOOM_W - 1) / Math.max(1, RAY_W - 1);
    const scaleBY = (BLOOM_H - 1) / Math.max(1, RAY_H - 1);

    for (let y = 0; y < RAY_H; y++) {
      const ny = y / RAY_H - 0.5;
      const byf = y * scaleBY;
      const by0 = Math.floor(byf);
      const by1 = Math.min(BLOOM_H - 1, by0 + 1);
      const fy = byf - by0;
      const row = y * RAY_W;

      for (let x = 0; x < RAY_W; x++) {
        const nx = x / RAY_W - 0.5;
        const pIdx = row + x;
        const o3 = pIdx * 3;

        // Subtle optical lateral chromatic dispersion near frame corners.
        const caShift = nx * 1.15;
        const xr = clamp(Math.round(x - caShift), 0, RAY_W - 1);
        const xb = clamp(Math.round(x + caShift), 0, RAY_W - 1);
        let r = hdrBuf[(row + xr) * 3];
        let g = hdrBuf[o3 + 1];
        let b = hdrBuf[(row + xb) * 3 + 2];

        if (bloomGain > 0.005) {
          const bxf = x * scaleBX;
          const bx0 = Math.floor(bxf);
          const bx1 = Math.min(BLOOM_W - 1, bx0 + 1);
          const fx = bxf - bx0;
          const b00 = (by0 * BLOOM_W + bx0) * 3;
          const b10 = (by0 * BLOOM_W + bx1) * 3;
          const b01 = (by1 * BLOOM_W + bx0) * 3;
          const b11 = (by1 * BLOOM_W + bx1) * 3;
          const w00 = (1 - fx) * (1 - fy);
          const w10 = fx * (1 - fy);
          const w01 = (1 - fx) * fy;
          const w11 = fx * fy;

          const blR = (bloomA[b00] * w00 + bloomA[b10] * w10 + bloomA[b01] * w01 + bloomA[b11] * w11) * 0.55
            + (bloomWide[b00] * w00 + bloomWide[b10] * w10 + bloomWide[b01] * w01 + bloomWide[b11] * w11) * 0.85;
          const blG = (bloomA[b00 + 1] * w00 + bloomA[b10 + 1] * w10 + bloomA[b01 + 1] * w01 + bloomA[b11 + 1] * w11) * 0.55
            + (bloomWide[b00 + 1] * w00 + bloomWide[b10 + 1] * w10 + bloomWide[b01 + 1] * w01 + bloomWide[b11 + 1] * w11) * 0.85;
          const blB = (bloomA[b00 + 2] * w00 + bloomA[b10 + 2] * w10 + bloomA[b01 + 2] * w01 + bloomA[b11 + 2] * w11) * 0.55
            + (bloomWide[b00 + 2] * w00 + bloomWide[b10 + 2] * w10 + bloomWide[b01 + 2] * w01 + bloomWide[b11 + 2] * w11) * 0.85;

          r += blR * bloomGain;
          g += blG * bloomGain;
          b += blB * bloomGain;
        }

        // Exposure -> ACES filmic -> sRGB display curve -> slight contrast/saturation polish.
        r = Math.pow(acesTone(r * expo), invGamma);
        g = Math.pow(acesTone(g * expo), invGamma);
        b = Math.pow(acesTone(b * expo), invGamma);

        r = (r - 0.5) * 1.05 + 0.5;
        g = (g - 0.5) * 1.05 + 0.5;
        b = (b - 0.5) * 1.05 + 0.5;
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = lerp(luma, r, 1.06);
        g = lerp(luma, g, 1.06);
        b = lerp(luma, b, 1.06);

        const vig = 1 - 0.40 * smoothstep(0.32, 1.04, Math.hypot(nx * 1.32, ny));
        const grain = (hash2d(x, y, grainSeed) - 0.5) * 0.022;
        const oi = pIdx * 4;
        out[oi] = Math.round(clamp(r * vig + grain, 0, 1) * 255);
        out[oi + 1] = Math.round(clamp(g * vig + grain, 0, 1) * 255);
        out[oi + 2] = Math.round(clamp(b * vig + grain, 0, 1) * 255);
        out[oi + 3] = 255;
      }
    }

    workCtx.putImageData(workImg, 0, 0);
  }

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      applyPostToCanvas: false,
      /** Pure-JS liquid-chrome studio reflection & floor-mirror filter on arbitrary RGBA buffers. */
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const { styleState } = evaluate(ctx, resolved, frame, sub);
        const coolRgb = parseHexColor(resolved.coolStripColor, [154, 200, 255]);
        const roseRgb = parseHexColor(resolved.roseStripColor, [238, 104, 218]);
        const rig = buildStudioRig(styleState, coolRgb, roseRgb);

        // Build smooth liquid heightfield from input luminance + subtle surface-tension wave.
        const total = w * h;
        const height = new Float32Array(total);
        const tension = resolved.mergeTension;
        const t = styleState.t;
        for (let y = 0, p = 0, i = 0; y < h; y++) {
          const ny = y / Math.max(1, h - 1);
          for (let x = 0; x < w; x++, p++, i += 4) {
            const nx = x / Math.max(1, w - 1);
            const base = rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]);
            const wave = 0.09 * Math.sin(nx * 10.5 + t * 2.1) * Math.cos(ny * 8.4 - t * 1.6);
            height[p] = base * (0.82 + tension * 0.48) + wave;
          }
        }

        const horizon = Math.floor(h * 0.72);
        const out = new Uint8ClampedArray(rgba.length);
        const envTmp = new Float64Array(3);
        const slopeScale = 2.6 + tension * 2.2;
        const pearl = styleState.pearlLevel;
        const bloomBoost = 1 + resolved.bloomGain * 0.65;

        for (let y = 0; y < horizon; y++) {
          const ym = Math.max(0, y - 1) * w;
          const yp = Math.min(horizon - 1, y + 1) * w;
          const row = y * w;
          for (let x = 0; x < w; x++) {
            const xm = Math.max(0, x - 1);
            const xp = Math.min(w - 1, x + 1);
            const gx = (height[row + xp] - height[row + xm]) * slopeScale;
            const gy = (height[yp + x] - height[ym + x]) * slopeScale;
            const invN = 1 / Math.hypot(gx, gy, 1);
            const nx = -gx * invN;
            const ny = gy * invN;
            const nz = invN;

            // Reflect view direction (0, 0, -1) across estimated metallic normal.
            const cosT = clamp(nz, 0, 1);
            const rx = 2 * cosT * nx;
            const ry = 2 * cosT * ny;
            const rz = 2 * cosT * nz - 1;
            evalStudioEnv(rx, ry, rz, rig, envTmp, 0);

            const phase = height[row + x] * 1.4 + cosT * 0.6 + t * 0.14;
            const irW = pearl * (0.25 + 0.75 * (1 - cosT));
            const irR = lerp(1, (0.5 + 0.5 * Math.cos(6.2831853 * phase)) * 1.25, irW);
            const irG = lerp(1, (0.5 + 0.5 * Math.cos(6.2831853 * (phase + 0.333))) * 1.25, irW);
            const irB = lerp(1, (0.5 + 0.5 * Math.cos(6.2831853 * (phase + 0.667))) * 1.25, irW);

            const i = (row + x) * 4;
            const mask = smoothstep(0.10, 0.45, rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]));
            const rLin = lerp(0.014, envTmp[0] * irR * bloomBoost, mask);
            const gLin = lerp(0.014, envTmp[1] * irG * bloomBoost, mask);
            const bLin = lerp(0.022, envTmp[2] * irB * bloomBoost, mask);

            out[i] = Math.round(Math.pow(acesTone(rLin), 1 / 2.2) * 255);
            out[i + 1] = Math.round(Math.pow(acesTone(gLin), 1 / 2.2) * 255);
            out[i + 2] = Math.round(Math.pow(acesTone(bLin), 1 / 2.2) * 255);
            out[i + 3] = rgba[i + 3];
          }
        }

        // Lower studio deck with Fresnel-weighted mirror reflection.
        const deckR = resolved.deckReflect;
        for (let y = horizon; y < h; y++) {
          const v = (y - horizon) / Math.max(1, h - horizon);
          const srcY = clamp(horizon - 1 - Math.round((y - horizon) * 1.5), 0, horizon - 1);
          const atten = clamp((1 - v * 0.62) * deckR, 0.08, 0.92);
          for (let x = 0; x < w; x++) {
            const si = (srcY * w + x) * 4;
            const oi = (y * w + x) * 4;
            out[oi] = Math.round(lerp(7, out[si], atten));
            out[oi + 1] = Math.round(lerp(8, out[si + 1], atten));
            out[oi + 2] = Math.round(lerp(13, out[si + 2], atten));
            out[oi + 3] = rgba[oi + 3];
          }
        }
        return out;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [w, h] = size;
        const state = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        if (!ensureWorkCanvas(ctx2d)) return;

        renderStudioRaymarch(state);

        ctx2d.save();
        ctx2d.imageSmoothingEnabled = true;
        ctx2d.imageSmoothingQuality = 'high';
        ctx2d.drawImage(workCanvas, 0, 0, w, h);
        ctx2d.restore();

        drawStudioCaption(ctx2d, w, h, state);
      },
    },
    dispose() {
      workCanvas = null;
      workCtx = null;
      workImg = null;
    },
  };
}
