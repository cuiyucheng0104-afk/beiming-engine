import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import {
  faceNormal,
  makeBox,
  makeCylinder,
  makeIcosahedron,
  makePrism,
  makeTerrainGrid,
  mat4,
  projectPerspective,
  vec3,
} from '../../_style-lib/math3d.mjs';
import { clamp, TAU } from '../../_style-lib/noise.mjs';
import {
  applyBayerDither,
  applyErrorDiffusion,
  applyHalftoneScreentone,
  BAYER_8X8,
  parseHexColor,
} from '../../_style-lib/raster.mjs';
import { hash2d } from '../../_style-lib/prng.mjs';
import { evaluate } from './evaluate.mjs';

const STATIC_MESHES = (() => {
  const tower = makeCylinder(0.68, 1.18, 3.45, 8, true);
  const baseCliff = makeCylinder(1.85, 2.55, 1.25, 8, true);
  const gallery = makeCylinder(1.06, 0.88, 0.28, 8, true);
  const lantern = makeCylinder(0.56, 0.56, 0.82, 8, true);
  const roof = makeCylinder(0.06, 0.90, 0.72, 8, true);
  const beacon = makeIcosahedron(0.76, 0);
  const pillar = makePrism(4, 0.14, 1.15);
  const ringSeg = makeBox(0.28, 0.08, 0.14);
  const crag = makePrism(6, 0.68, 0.95);
  return { tower, baseCliff, gallery, lantern, roof, beacon, pillar, ringSeg, crag };
})();

let WORK_CANVAS = null;
let TEXT_CANVAS = null;

function ensureCanvases(rw, rh) {
  const doc = globalThis.document;
  if (!doc) return null;
  if (!WORK_CANVAS) WORK_CANVAS = doc.createElement('canvas');
  if (!TEXT_CANVAS) TEXT_CANVAS = doc.createElement('canvas');
  if (WORK_CANVAS.width !== rw || WORK_CANVAS.height !== rh) {
    WORK_CANVAS.width = rw;
    WORK_CANVAS.height = rh;
  }
  if (TEXT_CANVAS.width !== rw || TEXT_CANVAS.height !== rh) {
    TEXT_CANVAS.width = rw;
    TEXT_CANVAS.height = rh;
  }
  return { work: WORK_CANVAS, text: TEXT_CANVAS };
}

function rasterizeMesh(mesh, modelMat, vpMat, rw, rh, bufs, opts) {
  const { luma, zbuf, fid, objU, objV } = bufs;
  const { lightDir, key2Dir, idBase, ambient = 0.08, diffuse = 0.92, uvScale = 22, boost = 0 } = opts;
  const mvp = mat4.mul(vpMat, modelMat);
  const nVerts = mesh.verts.length;
  const world = new Array(nVerts);
  const proj = new Array(nVerts);
  for (let i = 0; i < nVerts; i++) {
    world[i] = mat4.transformPoint(modelMat, mesh.verts[i]);
    proj[i] = projectPerspective(mesh.verts[i], mvp, rw, rh);
  }

  for (let fi = 0; fi < mesh.faces.length; fi++) {
    const face = mesh.faces[fi];
    if (face.length < 3) continue;
    const p0 = proj[face[0]];
    if (!p0.visible) continue;
    const w0 = world[face[0]], w1 = world[face[1]], w2 = world[face[2]];
    const p1c = proj[face[1]], p2c = proj[face[2]];
    if (!p1c.visible || !p2c.visible) continue;
    const cross2d = (p1c.x - p0.x) * (p2c.y - p0.y) - (p1c.y - p0.y) * (p2c.x - p0.x);
    if (cross2d >= 0) continue;

    const n = faceNormal(w0, w1, w2);
    const ndl1 = Math.max(0, vec3.dot(n, lightDir));
    const ndl2 = Math.max(0, vec3.dot(n, key2Dir));
    const shade = clamp(ambient + diffuse * (ndl1 * 0.88 + ndl2 * 0.28) + boost, 0.03, 0.99);

    // Local tangent basis for true object-space anchored dither UV coordinates.
    const lv0 = mesh.verts[face[0]];
    const lv1 = mesh.verts[face[1]];
    const lv2 = mesh.verts[face[2]];
    const tAxis = vec3.norm(vec3.sub(lv1, lv0));
    const nLoc = faceNormal(lv0, lv1, lv2);
    const bAxis = vec3.cross(nLoc, tAxis);
    const u0 = vec3.dot(lv0, tAxis) * uvScale;
    const v0 = vec3.dot(lv0, bAxis) * uvScale;
    const faceTag = idBase + fi + 1;

    for (let k = 1; k < face.length - 1; k++) {
      const a = p0, b = proj[face[k]], c = proj[face[k + 1]];
      if (!b.visible || !c.visible) continue;
      const lvb = mesh.verts[face[k]], lvc = mesh.verts[face[k + 1]];
      const u1 = vec3.dot(lvb, tAxis) * uvScale, v1 = vec3.dot(lvb, bAxis) * uvScale;
      const u2 = vec3.dot(lvc, tAxis) * uvScale, v2 = vec3.dot(lvc, bAxis) * uvScale;

      const minX = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x)));
      const maxX = Math.min(rw - 1, Math.ceil(Math.max(a.x, b.x, c.x)));
      const minY = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y)));
      const maxY = Math.min(rh - 1, Math.ceil(Math.max(a.y, b.y, c.y)));
      const area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      if (Math.abs(area) < 1e-5) continue;
      const invA = 1 / area;

      for (let y = minY; y <= maxY; y++) {
        const py = y + 0.5;
        const row = y * rw;
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5;
          const ew0 = ((b.x - px) * (c.y - py) - (b.y - py) * (c.x - px)) * invA;
          const ew1 = ((c.x - px) * (a.y - py) - (c.y - py) * (a.x - px)) * invA;
          const ew2 = 1 - ew0 - ew1;
          if (ew0 >= -1e-4 && ew1 >= -1e-4 && ew2 >= -1e-4) {
            const z = ew0 * a.z + ew1 * b.z + ew2 * c.z;
            const idx = row + x;
            if (z < zbuf[idx]) {
              zbuf[idx] = z;
              luma[idx] = shade;
              fid[idx] = faceTag;
              objU[idx] = ew0 * u0 + ew1 * u1 + ew2 * u2;
              objV[idx] = ew0 * v0 + ew1 * v1 + ew2 * v2;
            }
          }
        }
      }
    }
  }
}

function paintSkyAndBeams(bufs, rw, rh, beaconScreen, state) {
  const { luma } = bufs;
  const bx = beaconScreen.x;
  const by = beaconScreen.y;
  const a1 = Math.sin(state.beaconAngle) * 0.42 - 0.14;
  const a2 = a1 + Math.PI;
  const horizonY = rh * 0.64;

  for (let y = 0; y < rh; y++) {
    const row = y * rw;
    const ny = y / rh;
    // Clean solid-obsidian night sky with crisp narrow horizon band for high graphic contrast.
    const mist = ny > 0.57 && ny < 0.72 ? Math.exp(-Math.pow((ny - 0.65) / 0.045, 2)) * 0.18 : 0;
    for (let x = 0; x < rw; x++) {
      let v = mist;
      // Twin rotating volumetric lighthouse light cones.
      const dx = x - bx, dy = y - by;
      const dist = Math.hypot(dx, dy);
      if (dist > 6 && dist < rw * 0.84) {
        const ang = Math.atan2(dy, dx);
        for (const ba of [a1, a2]) {
          let diff = Math.abs(Math.atan2(Math.sin(ang - ba), Math.cos(ang - ba)));
          const spread = 0.085 + (dist / rw) * 0.13;
          if (diff < spread) {
            const cone = (1 - diff / spread) * Math.exp(-dist / (rw * 0.48));
            v = Math.max(v, cone * 0.90);
          }
        }
      }
      // Crisp fixed celestial stars in dark upper night sky.
      if (y < horizonY * 0.76 && hash2d(x >> 1, y >> 1, 709) > 0.9978) {
        v = 0.96;
      }
      luma[row + x] = v;
    }
  }
}

function quantizeBilevelField(bufs, rw, rh, state, bias) {
  const { luma, zbuf, fid, objU, objV } = bufs;
  const total = rw * rh;
  const bits = new Uint8Array(total);
  const splitRow = Math.round(state.splitY * rh);

  // Optional Atkinson error-diffusion buffer when either half uses Atkinson.
  const needAtkinson = state.modeTop === 'atkinson' || state.modeBot === 'atkinson';
  let atkBits = null;
  if (needAtkinson) {
    const errBuf = new Float32Array(total);
    for (let i = 0; i < total; i++) errBuf[i] = clamp(luma[i] + bias, 0, 1);
    atkBits = new Uint8Array(total);
    for (let y = 0; y < rh; y++) {
      const row = y * rw;
      for (let x = 0; x < rw; x++) {
        const idx = row + x;
        const oldV = errBuf[idx];
        const q = oldV >= 0.5 ? 1 : 0;
        atkBits[idx] = q;
        const e = (oldV - q) * 0.125;
        if (x + 1 < rw) errBuf[idx + 1] += e;
        if (x + 2 < rw) errBuf[idx + 2] += e;
        if (y + 1 < rh) {
          if (x > 0) errBuf[idx + rw - 1] += e;
          errBuf[idx + rw] += e;
          if (x + 1 < rw) errBuf[idx + rw + 1] += e;
        }
        if (y + 2 < rh) errBuf[idx + rw * 2] += e;
      }
    }
  }

  const invCell = 1 / 5.4;
  const c45 = 0.70710678;

  for (let y = 0; y < rh; y++) {
    const row = y * rw;
    const mode = state.splitY > 0.005 ? (y < splitRow ? state.modeTop : state.modeBot) : state.modeTop;
    for (let x = 0; x < rw; x++) {
      const idx = row + x;
      const lum = clamp(luma[idx] + bias, 0, 1);
      let bit;
      if (mode === 'atkinson') {
        bit = atkBits[idx];
      } else if (mode === 'halftone45') {
        const u = (x * c45 - y * c45) * invCell;
        const v = (x * c45 + y * c45) * invCell;
        const du = u - Math.floor(u) - 0.5;
        const dv = v - Math.floor(v) - 0.5;
        const rDot = Math.sqrt(clamp(lum, 0, 1)) * 0.68;
        bit = Math.hypot(du, dv) < rDot ? 1 : 0;
      } else {
        // Object-space anchored Bayer 8x8 on 3D meshes; screen Bayer 8x8 on sky cones.
        const bx = fid[idx] > 0 ? (Math.floor(objU[idx]) & 7) : (x & 7);
        const by = fid[idx] > 0 ? (Math.floor(objV[idx]) & 7) : (y & 7);
        bit = lum > BAYER_8X8[by * 8 + bx] ? 1 : 0;
      }

      // Adaptive 1-internal-pixel silhouette/crease outline (white rim on dark faces, ink edge on bright faces!).
      if (fid[idx] > 0 && x + 1 < rw && y + 1 < rh) {
        const dz = Math.max(Math.abs(zbuf[idx] - zbuf[idx + 1]), Math.abs(zbuf[idx] - zbuf[idx + rw]));
        const df = fid[idx] !== fid[idx + 1] || fid[idx] !== fid[idx + rw];
        if (dz > 0.018 || df) {
          bit = luma[idx] >= 0.42 ? 0 : 1;
        }
      }

      // Fax dual-line inverted scan wipe bar right at transition boundary.
      if (state.splitY > 0.01 && state.splitY < 0.99 && Math.abs(y - splitRow) <= 1) {
        bit = 1 - bit;
      }
      bits[idx] = state.invertFlash ? 1 - bit : bit;
    }
  }

  // Strict power-of-2 nested block-resolve pass (16 -> 8 -> 4 -> 2 -> 1).
  const bs = state.resolveBlock;
  if (bs > 1) {
    for (let by = 0; by < rh; by += bs) {
      const sy = Math.min(rh - 1, by + (bs >> 1));
      for (let bx = 0; bx < rw; bx += bs) {
        const sx = Math.min(rw - 1, bx + (bs >> 1));
        const val = bits[sy * rw + sx];
        const ey = Math.min(rh, by + bs);
        const ex = Math.min(rw, bx + bs);
        for (let y = by; y < ey; y++) {
          const row = y * rw;
          for (let x = bx; x < ex; x++) bits[row + x] = val;
        }
      }
    }
  }
  return bits;
}

function stampBilevelTypography(bits, rw, rh, textCanvas, state) {
  const tctx = textCanvas.getContext('2d', { willReadFrequently: true });
  tctx.clearRect(0, 0, rw, rh);

  // Top-left compact 1-bit technical status plaque (active across all 3 acts).
  const tagW = 196, tagH = 26, tagX = 18, tagY = 16;
  tctx.fillStyle = '#000000';
  tctx.fillRect(tagX, tagY, tagW, tagH);
  tctx.strokeStyle = '#FFFFFF';
  tctx.lineWidth = 1.5;
  tctx.strokeRect(tagX + 0.5, tagY + 0.5, tagW - 1, tagH - 1);
  tctx.fillStyle = '#FFFFFF';
  tctx.font = '700 10px "Barlow", sans-serif';
  tctx.textBaseline = 'middle';
  tctx.fillText(state.modeLabel, tagX + 10, tagY + tagH * 0.52);

  // Act 3 Hero architectural 1-bit title plaque on left clear sky zone.
  if (state.titleWipe > 0.04) {
    const bx = 24, by = 186, bw = 224, bh = 132;
    const visW = Math.round(bw * state.titleWipe);
    tctx.save();
    tctx.beginPath();
    tctx.rect(bx, by, visW, bh);
    tctx.clip();

    tctx.fillStyle = '#000000';
    tctx.fillRect(bx, by, bw, bh);
    tctx.strokeStyle = '#FFFFFF';
    tctx.lineWidth = 2;
    tctx.strokeRect(bx + 1, by + 1, bw - 2, bh - 2);
    tctx.lineWidth = 1;
    tctx.strokeRect(bx + 5, by + 5, bw - 10, bh - 10);

    tctx.fillStyle = '#FFFFFF';
    tctx.textBaseline = 'top';
    tctx.font = '700 28px "NotoSansSC", sans-serif';
    tctx.fillText('棱镜灯塔', bx + 16, by + 18);
    tctx.font = '700 13px "NotoSansSC", sans-serif';
    tctx.fillText('双色三维点阵', bx + 16, by + 58);
    tctx.fillRect(bx + 16, by + 82, bw - 32, 1.5);
    tctx.font = '700 10px "Barlow", sans-serif';
    tctx.fillText('1-BIT DITHER 3D  ·  2-COLOR STRICT', bx + 16, by + 92);
    tctx.fillText('BAYER 8x8 / ATKINSON / 45° DOT', bx + 16, by + 108);
    tctx.restore();
  }

  // Composite textCanvas strictly into binary bits[] with ink-biased threshold (ZERO gray pixels!).
  const img = tctx.getImageData(0, 0, rw, rh).data;
  for (let p = 0, i = 0; p < bits.length; p++, i += 4) {
    if (img[i + 3] > 96) {
      const bit = img[i] > 118 ? 1 : 0;
      bits[p] = state.invertFlash ? 1 - bit : bit;
    }
  }
}

const VALID_MODES = new Set(['bayer8', 'atkinson', 'halftone45']);

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  if (!VALID_MODES.has(resolved.ditherMode)) {
    throw Object.assign(new Error(`${card.id}: ditherMode must be bayer8, atkinson, or halftone45`), {
      code: 'usage.bad-argument',
    });
  }
  let frame = null;
  let sub = 0;

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      applyPostToCanvas: false,
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const { styleState } = evaluate(ctx, resolved, frame, sub);
        const ink = parseHexColor(resolved.inkColor, [17, 19, 23]);
        const paper = parseHexColor(resolved.paperColor, [242, 239, 230]);
        const bias = resolved.contrastBias + 0.04 * Math.sin(styleState.t * 1.4);

        let out;
        if (resolved.ditherMode === 'atkinson') {
          out = applyErrorDiffusion(rgba, [w, h], {
            kernel: 'atkinson',
            dark: ink,
            light: paper,
            blockSize: resolved.pixelScale,
            threshold: clamp(0.5 - bias, 0.12, 0.88),
            invert: styleState.invertFlash,
          });
        } else if (resolved.ditherMode === 'halftone45') {
          out = applyHalftoneScreentone(rgba, [w, h], {
            cellSize: Math.max(3, resolved.pixelScale * 3),
            angleDeg: 45,
            ink,
            paper,
            contrast: clamp(1.15 + bias, 0.6, 2.0),
          });
        } else {
          out = applyBayerDither(rgba, [w, h], {
            matrix: 8,
            levels: 2,
            dark: ink,
            light: paper,
            blockSize: resolved.pixelScale,
            invert: styleState.invertFlash,
            bias,
          });
        }
        // Deterministic moving fax dual-line inversion bar strictly preserving the 2-color invariant!
        const barY = Math.round(styleState.processSplitY * (h - 1));
        for (let x = 0; x < w; x++) {
          const i = (barY * w + x) * 4;
          const isPaper = out[i] === paper[0] && out[i + 1] === paper[1] && out[i + 2] === paper[2];
          const flipped = isPaper ? ink : paper;
          out[i] = flipped[0];
          out[i + 1] = flipped[1];
          out[i + 2] = flipped[2];
        }
        return out;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [w, h] = size;
        const state = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const scale = Math.max(1, Math.round(resolved.pixelScale));
        const rw = Math.max(64, Math.floor(w / scale));
        const rh = Math.max(36, Math.floor(h / scale));
        const canvases = ensureCanvases(rw, rh);
        if (!canvases) return;

        const total = rw * rh;
        const bufs = {
          luma: new Float32Array(total),
          zbuf: new Float32Array(total).fill(Infinity),
          fid: new Int32Array(total),
          objU: new Float32Array(total),
          objV: new Float32Array(total),
        };

        // Camera matrices with generous headroom so the levitating prism & orbital rings sit cleanly in frame.
        const eye = [
          Math.sin(state.orbitYaw) * state.camDist + state.camShiftX,
          state.camElev,
          Math.cos(state.orbitYaw) * state.camDist,
        ];
        const target = [state.camShiftX, 1.72, 0];
        const view = mat4.lookAt(eye, target, [0, 1, 0]);
        const proj = mat4.perspective(44, rw / rh, 0.2, 60);
        const vp = mat4.mul(proj, view);

        const beaconWorld = [0, 2.75, 0];
        const beaconScreen = projectPerspective(beaconWorld, vp, rw, rh);
        paintSkyAndBeams(bufs, rw, rh, beaconScreen, state);

        const lightDir = vec3.norm([Math.cos(state.beaconAngle * 0.5), 0.72, Math.sin(state.beaconAngle * 0.5) + 0.45]);
        const key2Dir = vec3.norm([-0.65, 0.48, -0.55]);

        // Faceted animated sea grid (clean darker facets for high-contrast silhouette pop).
        const ocean = makeTerrainGrid(10, 8, 17, 13, (vx, vz) => (
          -2.20 + 0.15 * Math.sin(vx * 0.9 + state.t * 1.4) * Math.cos(vz * 0.8 - state.t * 1.1)
        ));
        rasterizeMesh(ocean, mat4.identity(), vp, rw, rh, bufs, { lightDir, key2Dir, idBase: 100, ambient: 0.02, diffuse: 0.48, uvScale: 7 });

        // Island cliff base & flanking basalt crags.
        rasterizeMesh(STATIC_MESHES.baseCliff, mat4.translate(0, -1.65, 0), vp, rw, rh, bufs, { lightDir, key2Dir, idBase: 400, uvScale: 16 });
        rasterizeMesh(STATIC_MESHES.crag, mat4.mul(mat4.translate(-1.55, -1.75, 0.9), mat4.rotateY(0.6)), vp, rw, rh, bufs, { lightDir, key2Dir, idBase: 480, uvScale: 16 });
        rasterizeMesh(STATIC_MESHES.crag, mat4.mul(mat4.translate(1.65, -1.85, -0.7), mat4.rotateY(1.9)), vp, rw, rh, bufs, { lightDir, key2Dir, idBase: 520, uvScale: 16 });

        // Main octagonal lighthouse shaft, gallery deck, lantern room & conical prism roof.
        rasterizeMesh(STATIC_MESHES.tower, mat4.translate(0, 0.40, 0), vp, rw, rh, bufs, { lightDir, key2Dir, idBase: 600, uvScale: 24 });
        rasterizeMesh(STATIC_MESHES.gallery, mat4.translate(0, 2.15, 0), vp, rw, rh, bufs, { lightDir, key2Dir, idBase: 660, uvScale: 26, boost: 0.08 });
        rasterizeMesh(STATIC_MESHES.lantern, mat4.translate(0, 2.68, 0), vp, rw, rh, bufs, { lightDir, key2Dir, idBase: 720, uvScale: 28, boost: 0.34 });
        rasterizeMesh(STATIC_MESHES.roof, mat4.translate(0, 3.42, 0), vp, rw, rh, bufs, { lightDir, key2Dir, idBase: 780, uvScale: 24 });

        // 4 outer architectural buttress fins around lighthouse base.
        for (let k = 0; k < 4; k++) {
          const a = (k / 4) * TAU + Math.PI / 4;
          const fm = mat4.mul(mat4.translate(Math.cos(a) * 1.12, -0.58, Math.sin(a) * 1.12), mat4.rotateY(-a));
          rasterizeMesh(STATIC_MESHES.pillar, fm, vp, rw, rh, bufs, { lightDir, key2Dir, idBase: 840 + k * 20, uvScale: 22 });
        }

        // Levitating rotating geodesic icosahedron prism beacon framed cleanly below top margin.
        const icoY = 4.32 + state.prismBob;
        const icoMat = mat4.mul(
          mat4.translate(0, icoY, 0),
          mat4.mul(mat4.rotateY(state.prismSpinY), mat4.rotateX(state.prismSpinX)),
        );
        rasterizeMesh(STATIC_MESHES.beacon, icoMat, vp, rw, rh, bufs, { lightDir, key2Dir, idBase: 1000, ambient: 0.16, diffuse: 0.84, uvScale: 28, boost: 0.18 });

        // Twin tilted orbital calibration rings encircling the prism beacon.
        for (let ring = 0; ring < 2; ring++) {
          const rRad = ring === 0 ? 1.48 : 1.92;
          const tiltM = ring === 0 ? mat4.rotateZ(0.42) : mat4.mul(mat4.rotateZ(-0.46), mat4.rotateX(0.32));
          const spinM = mat4.rotateY(state.t * (ring === 0 ? 0.65 : -0.48));
          const ringRoot = mat4.mul(mat4.translate(0, icoY, 0), mat4.mul(tiltM, spinM));
          for (let s = 0; s < 12; s++) {
            const ang = (s / 12) * TAU;
            const segM = mat4.mul(ringRoot, mat4.mul(mat4.rotateY(ang), mat4.translate(rRad, 0, 0)));
            rasterizeMesh(STATIC_MESHES.ringSeg, segM, vp, rw, rh, bufs, {
              lightDir, key2Dir, idBase: 1200 + ring * 200 + s * 12, ambient: 0.25, diffuse: 0.75, uvScale: 20, boost: 0.22,
            });
          }
        }

        // Quantize to STRICT 1-bit binary array + composite 1-bit typography cleanly inside it.
        const bits = quantizeBilevelField(bufs, rw, rh, state, resolved.contrastBias);
        stampBilevelTypography(bits, rw, rh, canvases.text, state);

        // Emit exact 2-color RGBA image at (rw, rh) and integer nearest-neighbor upscale to (w, h).
        const inkRgb = parseHexColor(resolved.inkColor, [17, 19, 23]);
        const papRgb = parseHexColor(resolved.paperColor, [242, 239, 230]);
        const wctx = canvases.work.getContext('2d');
        const imgData = wctx.createImageData(rw, rh);
        const out = imgData.data;
        for (let p = 0, i = 0; p < total; p++, i += 4) {
          const c = bits[p] ? papRgb : inkRgb;
          out[i] = c[0];
          out[i + 1] = c[1];
          out[i + 2] = c[2];
          out[i + 3] = 255;
        }
        wctx.putImageData(imgData, 0, 0);

        ctx2d.save();
        ctx2d.imageSmoothingEnabled = false;
        ctx2d.drawImage(canvases.work, 0, 0, w, h);
        ctx2d.restore();
      },
    },
    dispose() {},
  };
}
