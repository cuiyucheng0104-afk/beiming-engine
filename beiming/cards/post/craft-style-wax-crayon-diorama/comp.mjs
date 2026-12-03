import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { makeBox, makeCylinder, makeTerrainGrid, mat4, prepareFaces, projectPerspective } from '../../_style-lib/math3d.mjs';
import { clamp, lerp, paperGrain as samplePaperGrain, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { applyPaperGrainVignette, applySobelInkEdges, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { evaluate, sampleTrackPoint, sampleTrackTangent } from './evaluate.mjs';

const PALETTE = {
  sky: '#78A8D0',
  skyLight: '#A8CBE4',
  hillNear: '#6DA35C',
  hillFar: '#8BB878',
  pine: '#3C7349',
  pineDark: '#2E5B3B',
  creek: '#4C8EC2',
  bridge: '#9A653E',
  cottageWall: '#F4ECDC',
  cottageOchre: '#E8B85C',
  cottageRoof: '#D94F3D',
  trainRed: '#D44234',
  trainYellow: '#EEBE44',
  trainBlue: '#3F72A8',
  trainGreen: '#5B9A62',
  wood: '#8A5A36',
};

function makeOffscreen(ctx, w, h) {
  const doc = ctx?.canvas?.ownerDocument;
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

/** Static coarse cream paper tooth pattern (fixed to screen, zero boiling!). */
function buildWaxPaperPattern(ctx, paperHex, tooth) {
  const tile = makeOffscreen(ctx, 192, 192);
  if (!tile) return null;
  const g = tile.getContext('2d');
  const img = g.createImageData(192, 192);
  const base = parseHexColor(paperHex, [246, 239, 226]);
  const amp = tooth * 54;
  for (let y = 0, i = 0; y < 192; y++) {
    for (let x = 0; x < 192; x++, i += 4) {
      const n = samplePaperGrain(x, y, { scale: 0.16, fiber: 0.46, seed: 211 });
      const dimple = (hash2d(x >> 1, y >> 1, 97) - 0.5) * 0.45;
      const d = (n + dimple) * amp;
      img.data[i] = clamp(Math.round(base[0] + d), 192, 255);
      img.data[i + 1] = clamp(Math.round(base[1] + d * 0.96), 186, 252);
      img.data[i + 2] = clamp(Math.round(base[2] + d * 0.90), 174, 244);
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return ctx.createPattern(tile, 'repeat');
}

/** Draw an object-anchored waxy crayon outline around a 2D polygon (slightly wavy, double-pass). */
function strokeCrayonPoly(ctx, pts, color, lineWidth, seed, jitterAmp = 1.6) {
  if (pts.length < 2) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let pass = 0; pass < 2; pass++) {
    ctx.lineWidth = lineWidth * (pass === 0 ? 1.0 : 0.62);
    ctx.globalAlpha = pass === 0 ? 0.88 : 0.45;
    ctx.beginPath();
    for (let i = 0; i <= pts.length; i++) {
      const p = pts[i % pts.length];
      const jx = (hash2d(i + pass * 19, seed, 41) - 0.5) * jitterAmp * 2;
      const jy = (hash2d(i + pass * 37, seed + 13, 73) - 0.5) * jitterAmp * 2;
      const x = p.x + jx;
      const y = p.y + jy;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/** Fill a 2D polygon with clipped object-anchored multi-pass wax crayon strokes + paper-tooth skips. */
function fillCrayonPoly(ctx, pts, fillHex, shade, opts = {}) {
  if (pts.length < 3) return;
  const {
    pressure = 1.0,
    seed = 1,
    angleDeg = -28,
    outlineColor = '#2A2640',
    outlineWidth = 2.4,
    leavePaperWhite = false,
  } = opts;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  if (maxX - minX < 2 || maxY - minY < 2) return;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();

  // Soft waxy under-rub so paper tooth peeks through naturally.
  if (leavePaperWhite) {
    ctx.fillStyle = '#F6EFE2';
    ctx.globalAlpha = 0.94;
    ctx.fill();
  } else {
    ctx.fillStyle = fillHex;
    ctx.globalAlpha = clamp(0.42 + pressure * 0.24, 0.32, 0.78);
    ctx.fill();

    // Object-anchored waxy diagonal hatch strokes clipped inside the face.
    ctx.save();
    ctx.clip();
    const rad = (angleDeg * Math.PI) / 180;
    const ca = Math.cos(rad);
    const sa = Math.sin(rad);
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const span = Math.hypot(maxX - minX, maxY - minY) * 0.58;
    const spacing = clamp(6.8 / Math.max(0.45, pressure), 3.6, 10.5);

    ctx.strokeStyle = fillHex;
    ctx.lineCap = 'round';
    let row = 0;
    for (let off = -span; off <= span; off += spacing) {
      row++;
      if (hash2d(row, seed, 17) < 0.12) continue; // deliberate crayon tooth skip
      const jitter = (hash2d(row, seed, 59) - 0.5) * spacing * 0.5;
      const ox = cx - sa * (off + jitter);
      const oy = cy + ca * (off + jitter);
      ctx.lineWidth = (2.1 + hash1d(row, seed + 11) * 1.9) * clamp(pressure, 0.65, 1.35);
      ctx.globalAlpha = clamp(0.38 + pressure * 0.25, 0.25, 0.78);
      const bend = (hash1d(row + 7, seed + 23) - 0.5) * 4.5;
      ctx.beginPath();
      ctx.moveTo(ox - ca * span, oy - sa * span);
      ctx.quadraticCurveTo(ox - sa * bend, oy + ca * bend, ox + ca * span, oy + sa * span);
      ctx.stroke();
    }

    // Secondary darker cross-rub on shaded faces (never muddies color, adds waxy depth).
    if (shade < 0.62) {
      const darkAlpha = clamp((0.66 - shade) * 0.55 * pressure, 0.08, 0.42);
      ctx.strokeStyle = outlineColor;
      ctx.globalAlpha = darkAlpha;
      const dStep = spacing * 1.45;
      for (let off = -span; off <= span; off += dStep) {
        const ox = cx + ca * off;
        const oy = cy + sa * off;
        ctx.lineWidth = 1.9;
        ctx.beginPath();
        ctx.moveTo(ox - sa * span, oy + ca * span);
        ctx.lineTo(ox + sa * span, oy - ca * span);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  if (outlineWidth > 0) {
    strokeCrayonPoly(ctx, pts, outlineColor, outlineWidth, seed, 1.35);
  }
  ctx.restore();
}

function terrainHeight(x, z) {
  const hillL = Math.exp(-((x + 4.4) * (x + 4.4) * 0.13 + (z + 2.1) * (z + 2.1) * 0.16)) * 1.95;
  const hillR = Math.exp(-((x - 4.2) * (x - 4.2) * 0.14 + (z + 2.4) * (z + 2.4) * 0.15)) * 2.15;
  const hillMid = Math.exp(-((x - 0.4) * (x - 0.4) * 0.09 + (z + 3.4) * (z + 3.4) * 0.18)) * 1.45;
  // Carve shallow creek valley down x ~ 0.1.
  const creekCenter = Math.sin(z * 0.42) * 0.45 + 0.12;
  const creekDist = Math.abs(x - creekCenter);
  const creekCut = Math.exp(-Math.pow(creekDist / 0.85, 2)) * 0.62;
  return Math.max(-0.48, hillL + hillR + hillMid - creekCut);
}

let STATIC_MESHES = null;
function getDioramaMeshes() {
  if (STATIC_MESHES) return STATIC_MESHES;
  const terrain = makeTerrainGrid(18, 12, 13.5, 9.2, (x, z) => terrainHeight(x, z));
  const box = makeBox(1, 1, 1);
  const cyl = makeCylinder(0.5, 0.5, 1, 10, true);
  const cone = makeCylinder(0.04, 0.55, 1, 8, true);

  // Simple pitched cottage roof prism.
  const roofVerts = [
    [-0.62, 0, 0.58], [0.62, 0, 0.58], [0, 0.55, 0.58],
    [-0.62, 0, -0.58], [0.62, 0, -0.58], [0, 0.55, -0.58],
  ];
  const roofFaces = [
    [0, 1, 2], [4, 3, 5],
    [1, 4, 5, 2], [3, 0, 2, 5],
    [3, 4, 1, 0],
  ];
  const roof = { verts: roofVerts, faces: roofFaces, edges: [] };

  STATIC_MESHES = { terrain, box, cyl, cone, roof };
  return STATIC_MESHES;
}

function drawSkyCrayon(ctx, W, H, st, outlineHex) {
  const skyH = Math.round(H * 0.46);
  const pressure = st.params.crayonPressure;
  const thin = st.skyThin;

  // Light diagonal cross-hatched sky blue wax strokes (leaving upper-left cleaner when title appears).
  ctx.save();
  ctx.lineCap = 'round';
  const step = 11;
  for (let y = 14; y < skyH; y += step) {
    const rowIdx = Math.floor(y / step);
    for (let seg = 0; seg < 7; seg++) {
      const x0 = (seg / 7) * W + (hash2d(rowIdx, seg, 101) - 0.5) * 42;
      const x1 = x0 + 165 + hash2d(seg, rowIdx, 131) * 70;
      const inTitleZone = x0 < W * 0.46 && y < H * 0.25;
      const localAlpha = (0.24 - (y / skyH) * 0.14) * clamp(pressure, 0.5, 1.3) * (inTitleZone ? (1 - thin * 0.92) : 1);
      if (localAlpha <= 0.015) continue;
      ctx.strokeStyle = rowIdx % 3 === 0 ? PALETTE.skyLight : PALETTE.sky;
      ctx.globalAlpha = localAlpha;
      ctx.lineWidth = 4.5 + hash1d(rowIdx * 11 + seg, 19) * 3.5;
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.quadraticCurveTo((x0 + x1) * 0.5, y - 4 + (hash1d(seg, rowIdx) - 0.5) * 5, x1, y - 6);
      ctx.stroke();
    }
  }

  // Paper-white puffy clouds with gentle dark-indigo crayon outlines (drifting very slightly in wind).
  const windDrift = Math.sin(st.windPhase * 0.35) * 14;
  const clouds = [
    [W * 0.62 + windDrift, H * 0.12, 82, 26, 401],
    [W * 0.84 + windDrift * 0.7, H * 0.17, 68, 22, 419],
    [W * 0.45 + windDrift * 0.5, H * 0.22, 54, 18, 433],
  ];
  for (const [cx, cy, rx, ry, seed] of clouds) {
    const pts = [];
    for (let k = 0; k < 14; k++) {
      const a = (k / 14) * TAU;
      const bump = 1 + 0.16 * Math.sin(a * 4 + seed) + 0.08 * Math.cos(a * 3);
      pts.push({ x: cx + Math.cos(a) * rx * bump, y: cy + Math.sin(a) * ry * bump });
    }
    fillCrayonPoly(ctx, pts, PALETTE.cottageWall, 0.9, {
      leavePaperWhite: true,
      outlineColor: outlineHex,
      outlineWidth: 2.0,
      seed,
    });
  }
  ctx.restore();
}

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  let cachedPaper = null;
  let cachedPaperKey = '';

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
        const p = styleState.params;
        const paperRgb = parseHexColor(p.paperColor, [246, 239, 226]);
        const outlineRgb = parseHexColor(p.outlineColor, [42, 38, 64]);

        // 1. Static coarse cream paper tooth + subtle warmth.
        const papered = applyPaperGrainVignette(rgba, [w, h], {
          grain: p.paperTooth * 0.85,
          fiber: p.paperTooth * 0.55,
          vignette: 0.09,
          warmth: 0.05,
          seed: 211,
          lockToPaper: true,
        });
        // 2. Dark indigo waxy contour edges (never pure black).
        const edged = applySobelInkEdges(papered, [w, h], {
          threshold: 0.16,
          ink: outlineRgb,
          strength: clamp(0.45 + p.crayonPressure * 0.32, 0.25, 0.9),
        });
        // 3. Directional waxy crayon stroke tooth + 1-on-2 cadence micro-boil.
        const out = new Uint8ClampedArray(rgba.length);
        const stepIdx = styleState.cadenceStepIdx % 3;
        const press = p.crayonPressure;
        for (let y = 0, i = 0; y < h; y++) {
          for (let x = 0; x < w; x++, i += 4) {
            const tooth = samplePaperGrain(x, y, { scale: 0.2, fiber: 0.4, seed: 211 });
            const strokeWave = Math.sin((x * 0.52 + y * 0.34) * (0.9 + press * 0.3) + tooth * 2.2 + stepIdx * 0.85);
            const lum = rgbLuma(edged[i], edged[i + 1], edged[i + 2]);
            const waxSkip = clamp((strokeWave * 0.5 + 0.5) * p.paperTooth * (1.25 - press * 0.35), 0, 0.55);
            // Keep highlights close to unpainted cream paper tooth.
            const paperPull = lum > 0.78 ? clamp(waxSkip + 0.22, 0, 0.72) : waxSkip;
            out[i] = Math.round(lerp(edged[i], paperRgb[0], paperPull));
            out[i + 1] = Math.round(lerp(edged[i + 1], paperRgb[1], paperPull));
            out[i + 2] = Math.round(lerp(edged[i + 2], paperRgb[2], paperPull));
            out[i + 3] = rgba[i + 3];
          }
        }
        return out;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const p = st.params ?? resolved;
        const outlineHex = p.outlineColor;

        // 1. Fixed rough cream drawing paper (never boils).
        const paperKey = `${p.paperColor}|${p.paperTooth.toFixed(2)}`;
        if (!cachedPaper || cachedPaperKey !== paperKey) {
          cachedPaper = buildWaxPaperPattern(ctx2d, p.paperColor, p.paperTooth);
          cachedPaperKey = paperKey;
        }
        ctx2d.fillStyle = cachedPaper ?? p.paperColor;
        ctx2d.fillRect(0, 0, W, H);

        // 2. Light crayon sky + paper-white clouds.
        drawSkyCrayon(ctx2d, W, H, st, outlineHex);

        // 3. Build 3D perspective camera matrix.
        const view = mat4.lookAt(st.camEye, st.camTarget, [0, 1, 0]);
        const proj = mat4.perspective(38, W / H, 0.2, 60);
        const vp = mat4.mul(proj, view);
        const lightDir = [0.42, 0.78, 0.46];
        const meshes = getDioramaMeshes();

        // Collect all 3D diorama faces for clean painter's depth sorting.
        const drawList = [];
        const pushMesh = (mesh, modelMat, colorFn, opts = {}) => {
          const faces = prepareFaces(mesh, vp, modelMat, W, H, {
            lightDir,
            ambient: 0.34,
            diffuse: 0.66,
            cullBackface: opts.cullBackface ?? true,
          });
          for (const f of faces) {
            drawList.push({
              pts: f.pts,
              z: f.z + (opts.zBias ?? 0),
              shade: f.shade,
              fill: typeof colorFn === 'function' ? colorFn(f) : colorFn,
              seed: (opts.seed ?? 10) + f.faceIndex * 7,
              angleDeg: opts.angleDeg ?? -26,
              outlineWidth: opts.outlineWidth ?? 2.1,
              leavePaperWhite: opts.leavePaperWhite ?? false,
            });
          }
        };

        // 3a. Rolling crayon hills & central creek terrain (no wireframe quad borders!).
        pushMesh(meshes.terrain, mat4.identity(), (f) => {
          const avgY = (f.pts[0].y + f.pts[1].y + f.pts[2].y) / 3;
          // Detect creek valley by face index column near center.
          const col = f.faceIndex % 18;
          if (col === 8 || col === 9) return PALETTE.creek;
          return avgY < H * 0.62 ? PALETTE.hillFar : PALETTE.hillNear;
        }, { seed: 100, angleDeg: -14, outlineWidth: 0, cullBackface: false, zBias: 0.04 });

        // 3b. Cozy red-roof cottages perched on left & right hillsides.
        const cottages = [
          { x: -3.6, z: -1.6, yaw: 0.32, wall: PALETTE.cottageWall, roof: PALETTE.cottageRoof, scale: 0.95, seed: 500 },
          { x: 3.3, z: -1.4, yaw: -0.45, wall: PALETTE.cottageOchre, roof: PALETTE.cottageRoof, scale: 1.05, seed: 560 },
          { x: 4.5, z: 0.3, yaw: -0.72, wall: PALETTE.cottageWall, roof: '#C8563E', scale: 0.82, seed: 620 },
        ];
        for (const c of cottages) {
          const gy = terrainHeight(c.x, c.z) + 0.35 * c.scale;
          const baseM = mat4.mul(
            mat4.mul(mat4.translate(c.x, gy, c.z), mat4.rotateY(c.yaw)),
            mat4.scale(1.1 * c.scale, 0.85 * c.scale, 0.95 * c.scale),
          );
          pushMesh(meshes.box, baseM, c.wall, {
            seed: c.seed,
            angleDeg: 82,
            outlineWidth: 2.3,
            leavePaperWhite: c.wall === PALETTE.cottageWall,
          });
          const roofM = mat4.mul(
            mat4.mul(mat4.translate(c.x, gy + 0.42 * c.scale, c.z), mat4.rotateY(c.yaw)),
            mat4.scale(1.12 * c.scale, 1.05 * c.scale, 1.05 * c.scale),
          );
          pushMesh(meshes.roof, roofM, c.roof, { seed: c.seed + 30, angleDeg: -35, outlineWidth: 2.5 });
        }

        // 3c. Swaying crayon pine trees.
        const trees = [
          [-4.9, -0.6, 1.15, 701], [-2.5, -2.5, 0.95, 721], [-1.7, 1.6, 0.88, 741],
          [1.9, -2.4, 1.10, 761], [2.4, 1.8, 0.92, 781], [5.1, -1.6, 1.05, 801],
          [-0.4, -2.9, 1.02, 821],
        ];
        for (const [tx, tz, sc, seed] of trees) {
          const gy = terrainHeight(tx, tz);
          const sway = Math.sin(st.windPhase + seed * 0.13) * 0.065;
          const trunkM = mat4.mul(
            mat4.translate(tx, gy + 0.22 * sc, tz),
            mat4.scale(0.18 * sc, 0.45 * sc, 0.18 * sc),
          );
          pushMesh(meshes.cyl, trunkM, PALETTE.wood, { seed, angleDeg: 86, outlineWidth: 1.8 });
          const crownM = mat4.mul(
            mat4.mul(mat4.translate(tx, gy + 0.88 * sc, tz), mat4.rotateZ(sway)),
            mat4.scale(0.86 * sc, 1.18 * sc, 0.86 * sc),
          );
          pushMesh(meshes.cone, crownM, seed % 40 === 1 ? PALETTE.pine : PALETTE.pineDark, {
            seed: seed + 12,
            angleDeg: -52,
            outlineWidth: 2.1,
          });
        }

        // 3d. Arched wooden bridge piers & deck over the creek.
        for (const bu of [0.38, 0.44, 0.50, 0.56, 0.62]) {
          const bp = sampleTrackPoint(bu);
          const pierH = Math.max(0.35, bp[1] - terrainHeight(bp[0], bp[2]) + 0.2);
          const pierM = mat4.mul(
            mat4.translate(bp[0], bp[1] - pierH * 0.52, bp[2]),
            mat4.scale(0.28, pierH, 0.68),
          );
          pushMesh(meshes.box, pierM, PALETTE.bridge, { seed: 900 + Math.round(bu * 100), angleDeg: 88, outlineWidth: 2.0 });
        }

        // 3e. Miniature toy train (red locomotive + chimney + yellow & blue carriages).
        const trainCars = [
          { du: 0, len: 1.05, h: 0.58, w: 0.56, col: PALETTE.trainRed, isLoco: true, seed: 1100 },
          { du: -0.105, len: 0.86, h: 0.48, w: 0.52, col: PALETTE.trainYellow, isLoco: false, seed: 1200 },
          { du: -0.198, len: 0.86, h: 0.48, w: 0.52, col: PALETTE.trainBlue, isLoco: false, seed: 1300 },
        ];
        for (const car of trainCars) {
          const cu = clamp(st.trainU + car.du, 0.02, 0.96);
          const pos = sampleTrackPoint(cu);
          const tan = sampleTrackTangent(cu);
          const yaw = Math.atan2(tan[0], tan[2]);
          const bodyM = mat4.mul(
            mat4.mul(mat4.translate(pos[0], pos[1] + car.h * 0.55, pos[2]), mat4.rotateY(yaw)),
            mat4.scale(car.w, car.h, car.len),
          );
          pushMesh(meshes.box, bodyM, car.col, { seed: car.seed, angleDeg: -22, outlineWidth: 2.6, zBias: -0.02 });
          if (car.isLoco) {
            const cabM = mat4.mul(
              mat4.mul(mat4.translate(pos[0] - tan[0] * 0.26, pos[1] + 0.78, pos[2] - tan[2] * 0.26), mat4.rotateY(yaw)),
              mat4.scale(0.58, 0.46, 0.46),
            );
            pushMesh(meshes.box, cabM, PALETTE.trainRed, { seed: 1140, angleDeg: 74, outlineWidth: 2.5, zBias: -0.03 });
            const stackM = mat4.mul(
              mat4.translate(pos[0] + tan[0] * 0.28, pos[1] + 0.86, pos[2] + tan[2] * 0.28),
              mat4.scale(0.18, 0.36, 0.18),
            );
            pushMesh(meshes.cyl, stackM, outlineHex, { seed: 1170, angleDeg: 90, outlineWidth: 2.1, zBias: -0.04 });
          }
        }

        // Painter's sort back-to-front and draw every face with waxy crayon shading.
        drawList.sort((a, b) => b.z - a.z);
        for (const item of drawList) {
          fillCrayonPoly(ctx2d, item.pts, item.fill, item.shade, {
            pressure: p.crayonPressure,
            seed: item.seed,
            angleDeg: item.angleDeg,
            outlineColor: outlineHex,
            outlineWidth: item.outlineWidth,
            leavePaperWhite: item.leavePaperWhite,
          });
        }

        // 4. Projected 3D railway track sleepers & twin rails drawn as thick crayon strokes.
        ctx2d.save();
        ctx2d.strokeStyle = outlineHex;
        ctx2d.lineCap = 'round';
        const railL = [];
        const railR = [];
        for (let k = 0; k <= 44; k++) {
          const s = k / 44;
          const pt = sampleTrackPoint(s);
          const tan = sampleTrackTangent(s);
          const nx = -tan[2];
          const nz = tan[0];
          const pL = projectPerspective([pt[0] + nx * 0.24, pt[1] + 0.04, pt[2] + nz * 0.24], vp, W, H);
          const pR = projectPerspective([pt[0] - nx * 0.24, pt[1] + 0.04, pt[2] - nz * 0.24], vp, W, H);
          if (pL.visible && pR.visible) {
            railL.push(pL);
            railR.push(pR);
            if (k % 2 === 0) {
              ctx2d.strokeStyle = PALETTE.wood;
              ctx2d.lineWidth = 3.2;
              ctx2d.beginPath();
              ctx2d.moveTo(pL.x, pL.y);
              ctx2d.lineTo(pR.x, pR.y);
              ctx2d.stroke();
            }
          }
        }
        for (const rail of [railL, railR]) {
          if (rail.length < 2) continue;
          ctx2d.strokeStyle = outlineHex;
          ctx2d.lineWidth = 2.4;
          ctx2d.beginPath();
          ctx2d.moveTo(rail[0].x, rail[0].y);
          for (let i = 1; i < rail.length; i++) ctx2d.lineTo(rail[i].x, rail[i].y);
          ctx2d.stroke();
        }
        ctx2d.restore();

        // 5. Paper-white puffing crayon steam rings rising from locomotive chimney.
        for (const puff of st.steamPuffs) {
          const sp = projectPerspective([puff.x, puff.y, puff.z], vp, W, H);
          if (!sp.visible || puff.alpha <= 0.05) continue;
          const rad = clamp((puff.radius * H) / Math.max(2, sp.w * 0.65), 8, 42);
          const pts = [];
          for (let k = 0; k < 10; k++) {
            const a = (k / 10) * TAU;
            const wobble = 1 + 0.14 * Math.sin(a * 3 + puff.seed);
            pts.push({ x: sp.x + Math.cos(a) * rad * wobble, y: sp.y + Math.sin(a) * rad * 0.78 * wobble });
          }
          ctx2d.save();
          ctx2d.globalAlpha = puff.alpha * 0.92;
          fillCrayonPoly(ctx2d, pts, PALETTE.cottageWall, 0.95, {
            leavePaperWhite: true,
            outlineColor: outlineHex,
            outlineWidth: 2.0,
            seed: puff.seed,
          });
          ctx2d.restore();
        }

        // 6. Handwritten crayon title directly on the thinned upper-left cream paper (zero box/border!).
        if (st.titleReveal > 0.02) {
          const titleStr = '蜡笔微缩 · 窗台小火车';
          const showChars = Math.max(1, Math.round(titleStr.length * st.titleReveal));
          ctx2d.save();
          ctx2d.fillStyle = outlineHex;
          ctx2d.textAlign = 'left';
          ctx2d.textBaseline = 'top';
          ctx2d.font = '400 50px "MaShanZheng", "NotoSansSC", sans-serif';
          ctx2d.fillText(titleStr.slice(0, showChars), 54, 42);

          if (st.subtitleReveal > 0.02) {
            const subStr = 'WAX CRAYON DIORAMA  ·  12 FPS HAND-DRAWN CADENCE';
            const subChars = Math.max(1, Math.round(subStr.length * st.subtitleReveal));
            ctx2d.font = '500 16px "Barlow", "NotoSansSC", sans-serif';
            ctx2d.globalAlpha = 0.82;
            ctx2d.fillText(subStr.slice(0, subChars), 58, 104);
          }
          ctx2d.restore();
        }
      },
    },
    dispose() {},
  };
}
