import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { faceNormal, mat4, projectPerspective, vec3 } from '../../_style-lib/math3d.mjs';
import { clamp, lerp, TAU } from '../../_style-lib/noise.mjs';
import { mixRgb, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { evaluate, sampleReliefElevation } from './evaluate.mjs';

const GRID_X = 38;
const GRID_Z = 28;
const SIZE_X = 6.4;
const SIZE_Z = 4.6;

/** Natural hypsometric land palette (desaturated warm earth tones) + bathymetric blue sea. */
function colorForElevation(elev, seaRgb) {
  if (elev < 0) {
    const depth = clamp(-elev / 0.58, 0, 1);
    const shallow = [68, 152, 166];
    const deep = [Math.round(seaRgb[0] * 0.48), Math.round(seaRgb[1] * 0.54), Math.round(seaRgb[2] * 0.68)];
    return mixRgb(shallow, deep, depth);
  }
  const stops = [
    [0.00, [136, 152, 114]],
    [0.24, [168, 154, 118]],
    [0.52, [158, 126, 98]],
    [0.78, [138, 122, 114]],
    [0.95, [224, 228, 234]],
    [1.15, [244, 247, 250]],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [e0, c0] = stops[i];
    const [e1, c1] = stops[i + 1];
    if (elev <= e1) return mixRgb(c0, c1, (elev - e0) / Math.max(1e-5, e1 - e0));
  }
  return [244, 247, 250];
}

/** Baked low-angle sunlight ray-march self-shadow along the heightfield (zero shadow-map shimmer!). */
function bakedSunShadow(x, z, elev, lightDir, scaleY) {
  if (elev < 0) return 1.0;
  const h0 = elev * scaleY;
  const step = 0.24;
  for (let k = 1; k <= 6; k++) {
    const sx = x + lightDir[0] * step * k;
    const sz = z + lightDir[2] * step * k;
    if (Math.abs(sx) > SIZE_X * 0.5 || Math.abs(sz) > SIZE_Z * 0.5) break;
    const rayH = h0 + lightDir[1] * step * k;
    const sampleH = Math.max(0, sampleReliefElevation(sx, sz)) * scaleY;
    if (sampleH > rayH + 0.04) return 0.46;
  }
  return 1.0;
}

function drawElevatedArc(ctx, vp, W, H, pA, pB, peakY, drawP, pulseU, colorHex, scaleY) {
  if (drawP <= 0.02) return;
  const steps = 32;
  const maxIdx = Math.max(2, Math.floor(steps * drawP));
  const yA = Math.max(0, sampleReliefElevation(pA[0], pA[1])) * scaleY;
  const yB = Math.max(0, sampleReliefElevation(pB[0], pB[1])) * scaleY;
  const pts = [];
  for (let i = 0; i <= maxIdx; i++) {
    const u = i / steps;
    const x = lerp(pA[0], pB[0], u);
    const z = lerp(pA[1], pB[1], u);
    const y = lerp(yA, yB, u) + Math.sin(u * Math.PI) * peakY;
    const pr = projectPerspective([x, y, z], vp, W, H);
    if (pr.visible) pts.push(pr);
  }
  if (pts.length < 2) return;

  const rgb = parseHexColor(colorHex, [244, 166, 54]);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Dark contrasting under-stroke so bright arcs never wash out against snow peaks.
  ctx.strokeStyle = 'rgba(12, 16, 24, 0.55)';
  ctx.lineWidth = 6.0;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();

  // Soft additive-feel outer glow ribbon.
  ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.38)`;
  ctx.lineWidth = 8.5;
  ctx.stroke();

  // Crisp glowing data core ribbon (minimum screen pixel width preserved!).
  ctx.strokeStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
  ctx.lineWidth = 2.6;
  ctx.stroke();

  // Traveling luminous pulse packet along the ignited arc.
  const pu = clamp(pulseU, 0, 1) * (pts.length - 1);
  const idx = Math.floor(pu);
  const frac = pu - idx;
  const a = pts[idx];
  const b = pts[Math.min(pts.length - 1, idx + 1)];
  const px = lerp(a.x, b.x, frac);
  const py = lerp(a.y, b.y, frac);
  ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.35)`;
  ctx.beginPath();
  ctx.arc(px, py, 9, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#FFFDF5';
  ctx.beginPath();
  ctx.arc(px, py, 3.8, 0, TAU);
  ctx.fill();

  // Anchor station pins.
  for (const endPt of [pts[0], pts[pts.length - 1]]) {
    ctx.fillStyle = '#FFFDF5';
    ctx.beginPath();
    ctx.arc(endPt.x, endPt.y, 4.2, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.restore();
}

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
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
        const p = styleState.params;
        const arcRgb = parseHexColor(p.arcColor, [244, 166, 54]);
        const seaRgb = parseHexColor(p.seaColor, [28, 94, 122]);
        const azRad = (p.sunAzimuthDeg * Math.PI) / 180;
        const lx = Math.cos(azRad);
        const ly = Math.sin(azRad);

        const lum = new Float32Array(w * h);
        for (let k = 0, i = 0; k < lum.length; k++, i += 4) {
          lum[k] = rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]);
        }

        const out = new Uint8ClampedArray(rgba.length);
        const pulseX = styleState.pulseU * w;
        for (let y = 0; y < h; y++) {
          const y0 = Math.max(0, y - 1) * w;
          const y1 = y * w;
          const y2 = Math.min(h - 1, y + 1) * w;
          for (let x = 0; x < w; x++) {
            const x0 = Math.max(0, x - 1);
            const x2 = Math.min(w - 1, x + 1);
            const gx = (lum[y1 + x2] - lum[y1 + x0]) * p.reliefScale;
            const gy = (lum[y2 + x] - lum[y0 + x]) * p.reliefScale;
            const hill = clamp(0.65 + (gx * lx + gy * ly) * p.shadowStrength * 2.2, 0.25, 1.35);
            const i = (y1 + x) * 4;
            const l = lum[y1 + x];
            let r = rgba[i] * hill;
            let g = rgba[i + 1] * hill;
            let b = rgba[i + 2] * hill;
            if (l < 0.34) {
              const seaMix = clamp((0.34 - l) * 2.0, 0, 0.72);
              r = lerp(r, seaRgb[0], seaMix);
              g = lerp(g, seaRgb[1], seaMix);
              b = lerp(b, seaRgb[2], seaMix);
            }
            // Subtle traveling data-arc pulse highlight band.
            const distArc = Math.abs(x - pulseX);
            if (distArc < 3.5 && Math.abs(y - h * 0.5) < h * 0.25) {
              const boost = (1 - distArc / 3.5) * 0.45;
              r = lerp(r, arcRgb[0], boost);
              g = lerp(g, arcRgb[1], boost);
              b = lerp(b, arcRgb[2], boost);
            }
            out[i] = clamp(Math.round(r), 0, 255);
            out[i + 1] = clamp(Math.round(g), 0, 255);
            out[i + 2] = clamp(Math.round(b), 0, 255);
            out[i + 3] = rgba[i + 3];
          }
        }
        return out;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const p = st.params ?? resolved;
        const seaRgb = parseHexColor(p.seaColor, [28, 94, 122]);
        const scaleY = 0.44 * p.reliefScale;

        // 1. Deep cartographic slate-navy studio backdrop with subtle atmospheric horizon glow.
        const bg = ctx2d.createLinearGradient(0, 0, 0, H);
        bg.addColorStop(0, '#0C1520');
        bg.addColorStop(0.55, '#132132');
        bg.addColorStop(1, '#0A1019');
        ctx2d.fillStyle = bg;
        ctx2d.fillRect(0, 0, W, H);

        // Subtle cartographic graticule lines in backdrop.
        ctx2d.save();
        ctx2d.strokeStyle = 'rgba(130, 168, 200, 0.08)';
        ctx2d.lineWidth = 1;
        for (let x = 80; x < W; x += 80) {
          ctx2d.beginPath(); ctx2d.moveTo(x, 0); ctx2d.lineTo(x, H); ctx2d.stroke();
        }
        for (let y = 80; y < H; y += 80) {
          ctx2d.beginPath(); ctx2d.moveTo(0, y); ctx2d.lineTo(W, y); ctx2d.stroke();
        }
        ctx2d.restore();

        // 2. Build 3D perspective camera.
        const view = mat4.lookAt(st.camEye, st.camTarget, [0, 1, 0]);
        const proj = mat4.perspective(35, W / H, 0.2, 80);
        const vp = mat4.mul(proj, view);
        const light = vec3.norm(st.lightDir);

        // Precompute terrain grid vertices & elevations.
        const row = GRID_X + 1;
        const verts = new Array(row * (GRID_Z + 1));
        const elevs = new Float32Array(row * (GRID_Z + 1));
        const projs = new Array(row * (GRID_Z + 1));
        for (let iz = 0; iz <= GRID_Z; iz++) {
          const vz = (iz / GRID_Z - 0.5) * SIZE_Z;
          for (let ix = 0; ix <= GRID_X; ix++) {
            const vx = (ix / GRID_X - 0.5) * SIZE_X;
            const e = sampleReliefElevation(vx, vz);
            const vy = e >= 0 ? e * scaleY : -0.02; // Flat ocean surface over submerged bathymetry!
            const idx = iz * row + ix;
            elevs[idx] = e;
            verts[idx] = [vx, vy, vz];
            projs[idx] = projectPerspective(verts[idx], vp, W, H);
          }
        }

        // Collect terrain quads & painter-sort back-to-front.
        const quads = [];
        for (let iz = 0; iz < GRID_Z; iz++) {
          for (let ix = 0; ix < GRID_X; ix++) {
            const a = iz * row + ix;
            const b = a + 1;
            const c = a + row + 1;
            const d = a + row;
            const pa = projs[a], pb = projs[b], pc = projs[c], pd = projs[d];
            if (!pa.visible || !pb.visible || !pc.visible || !pd.visible) continue;
            const avgElev = (elevs[a] + elevs[b] + elevs[c] + elevs[d]) * 0.25;
            const n = faceNormal(verts[a], verts[d], verts[c]);
            const ndl = Math.max(0, vec3.dot(n, light));
            const cx = (verts[a][0] + verts[c][0]) * 0.5;
            const cz = (verts[a][2] + verts[c][2]) * 0.5;
            const shadow = bakedSunShadow(cx, cz, avgElev, light, scaleY);
            const shade = clamp(0.32 + ndl * 0.72 * lerp(1, shadow, p.shadowStrength), 0.22, 1.15);
            const baseRgb = colorForElevation(avgElev, seaRgb);
            quads.push({
              pts: [pa, pb, pc, pd],
              z: (pa.z + pb.z + pc.z + pd.z) * 0.25,
              rgb: [
                clamp(Math.round(baseRgb[0] * shade), 0, 255),
                clamp(Math.round(baseRgb[1] * shade), 0, 255),
                clamp(Math.round(baseRgb[2] * shade), 0, 255),
              ],
              elev: avgElev,
            });
          }
        }
        quads.sort((a, b) => b.z - a.z);

        // Draw terrain quads + subtle bathymetric/elevation contour lines.
        ctx2d.save();
        for (const q of quads) {
          ctx2d.fillStyle = `rgb(${q.rgb[0]},${q.rgb[1]},${q.rgb[2]})`;
          ctx2d.beginPath();
          ctx2d.moveTo(q.pts[0].x, q.pts[0].y);
          ctx2d.lineTo(q.pts[1].x, q.pts[1].y);
          ctx2d.lineTo(q.pts[2].x, q.pts[2].y);
          ctx2d.lineTo(q.pts[3].x, q.pts[3].y);
          ctx2d.closePath();
          ctx2d.fill();
          if (q.elev < -0.02 && Math.abs((q.elev * 10) % 1) < 0.14) {
            ctx2d.strokeStyle = 'rgba(130, 212, 224, 0.22)';
            ctx2d.lineWidth = 0.75;
            ctx2d.stroke();
          }
        }
        ctx2d.restore();

        // 3. Exposed geological cross-section cutaway skirts along front-south & front-east edges!
        const baseY = -0.82 * st.strataReveal;
        const strataLayers = [
          { f0: 0.0, f1: 0.28, col: '#5C4B3E' },
          { f0: 0.28, f1: 0.62, col: '#473D38' },
          { f0: 0.62, f1: 1.0, col: '#2D3038' },
        ];
        // Front south skirt (iz = GRID_Z).
        for (let ix = 0; ix < GRID_X; ix++) {
          const v0 = verts[GRID_Z * row + ix];
          const v1 = verts[GRID_Z * row + ix + 1];
          for (const lay of strataLayers) {
            const top0 = lerp(v0[1], baseY, lay.f0);
            const bot0 = lerp(v0[1], baseY, lay.f1);
            const top1 = lerp(v1[1], baseY, lay.f0);
            const bot1 = lerp(v1[1], baseY, lay.f1);
            const p0 = projectPerspective([v0[0], top0, v0[2]], vp, W, H);
            const p1 = projectPerspective([v1[0], top1, v1[2]], vp, W, H);
            const p2 = projectPerspective([v1[0], bot1, v1[2]], vp, W, H);
            const p3 = projectPerspective([v0[0], bot0, v0[2]], vp, W, H);
            if (!p0.visible || !p1.visible || !p2.visible || !p3.visible) continue;
            ctx2d.fillStyle = lay.col;
            ctx2d.beginPath();
            ctx2d.moveTo(p0.x, p0.y);
            ctx2d.lineTo(p1.x, p1.y);
            ctx2d.lineTo(p2.x, p2.y);
            ctx2d.lineTo(p3.x, p3.y);
            ctx2d.closePath();
            ctx2d.fill();
          }
        }
        // Front east skirt (ix = GRID_X).
        for (let iz = 0; iz < GRID_Z; iz++) {
          const v0 = verts[iz * row + GRID_X];
          const v1 = verts[(iz + 1) * row + GRID_X];
          for (const lay of strataLayers) {
            const top0 = lerp(v0[1], baseY, lay.f0);
            const bot0 = lerp(v0[1], baseY, lay.f1);
            const top1 = lerp(v1[1], baseY, lay.f0);
            const bot1 = lerp(v1[1], baseY, lay.f1);
            const p0 = projectPerspective([v0[0], top0, v0[2]], vp, W, H);
            const p1 = projectPerspective([v1[0], top1, v1[2]], vp, W, H);
            const p2 = projectPerspective([v1[0], bot1, v1[2]], vp, W, H);
            const p3 = projectPerspective([v0[0], bot0, v0[2]], vp, W, H);
            if (!p0.visible || !p1.visible || !p2.visible || !p3.visible) continue;
            ctx2d.fillStyle = lay.f0 === 0 ? '#4B3E34' : lay.f0 < 0.5 ? '#39322E' : '#23262E';
            ctx2d.beginPath();
            ctx2d.moveTo(p0.x, p0.y);
            ctx2d.lineTo(p1.x, p1.y);
            ctx2d.lineTo(p2.x, p2.y);
            ctx2d.lineTo(p3.x, p3.y);
            ctx2d.closePath();
            ctx2d.fill();
          }
        }

        // 4. Glowing elevated data arcs connecting mountain passes & basins!
        drawElevatedArc(ctx2d, vp, W, H, [-2.0, 0.65], [1.6, 0.35], 1.15, st.arc1Draw, st.pulseU, p.arcColor, scaleY);
        drawElevatedArc(ctx2d, vp, W, H, [-1.4, -1.25], [1.6, 0.35], 0.95, st.arc2Draw, (st.pulseU + 0.36) % 1, p.arcColor, scaleY);
        drawElevatedArc(ctx2d, vp, W, H, [1.6, 0.35], [2.4, 1.75], 0.72, st.arc3Draw, (st.pulseU + 0.68) % 1, '#44D4C8', scaleY);

        // 5. Crisp cartographic CJK labels projected to 3D landmarks (zero overlap!).
        if (st.labelReveal > 0.04) {
          const landmarks = [
            { pt: [-0.8, 0.72], text: '喜马拉雅主脊', sub: 'ELEV 6,800m+', dx: -16, dy: -36 },
            { pt: [-0.5, -1.35], text: '昆仑山脉', sub: 'NORTH RIM', dx: 12, dy: -28 },
            { pt: [1.65, 0.30], text: '雅鲁藏布大峡谷', sub: 'GORGE CORRIDOR', dx: 14, dy: -34 },
            { pt: [2.25, 1.75], text: '边缘海盆', sub: 'BATHYMETRY', dx: 14, dy: -16 },
          ];
          ctx2d.save();
          ctx2d.globalAlpha = st.labelReveal;
          for (const lm of landmarks) {
            const e = sampleReliefElevation(lm.pt[0], lm.pt[1]);
            const pr = projectPerspective([lm.pt[0], Math.max(0, e) * scaleY + 0.14, lm.pt[1]], vp, W, H);
            if (!pr.visible) continue;
            const lx = clamp(pr.x + lm.dx, 56, W - 210);
            const ly = clamp(pr.y + lm.dy, 48, H - 150);
            ctx2d.strokeStyle = 'rgba(244, 248, 255, 0.65)';
            ctx2d.lineWidth = 1.2;
            ctx2d.beginPath();
            ctx2d.moveTo(pr.x, pr.y);
            ctx2d.lineTo(lx, ly + 18);
            ctx2d.stroke();
            ctx2d.fillStyle = 'rgba(10, 18, 28, 0.78)';
            ctx2d.fillRect(lx, ly, 168, 38);
            ctx2d.fillStyle = '#F4A636';
            ctx2d.fillRect(lx, ly, 3, 38);
            ctx2d.fillStyle = '#F4F7FA';
            ctx2d.font = '600 16px "NotoSansSC", sans-serif';
            ctx2d.textAlign = 'left';
            ctx2d.textBaseline = 'top';
            ctx2d.fillText(lm.text, lx + 10, ly + 4);
            ctx2d.fillStyle = '#9BB4CC';
            ctx2d.font = '500 11px "Barlow", sans-serif';
            ctx2d.fillText(lm.sub, lx + 10, ly + 22);
          }
          ctx2d.restore();
        }

        // 6. Top-right elevation & exaggeration legend + Lower-left cartographic title card.
        ctx2d.save();
        ctx2d.fillStyle = 'rgba(10, 18, 28, 0.80)';
        ctx2d.fillRect(W - 252, 26, 218, 66);
        ctx2d.strokeStyle = 'rgba(155, 180, 204, 0.30)';
        ctx2d.lineWidth = 1;
        ctx2d.strokeRect(W - 252, 26, 218, 66);
        ctx2d.fillStyle = '#F4A636';
        ctx2d.font = '600 12px "Barlow", sans-serif';
        ctx2d.textAlign = 'left';
        ctx2d.textBaseline = 'top';
        ctx2d.fillText(`VERTICAL EXAGGERATION  ${p.reliefScale.toFixed(1)}×`, W - 238, 38);
        ctx2d.fillStyle = '#CBD8E6';
        ctx2d.font = '500 12px "Barlow", "NotoSansSC", sans-serif';
        ctx2d.fillText(`太阳方位 ${Math.round(p.sunAzimuthDeg)}°  |  剖面深度 60 km`, W - 238, 60);

        // Lower-left title card with amber vertical accent bar.
        const tx = 44;
        const ty = H - 122;
        ctx2d.fillStyle = 'rgba(10, 18, 28, 0.86)';
        ctx2d.fillRect(tx, ty, 470, 92);
        ctx2d.fillStyle = p.arcColor;
        ctx2d.fillRect(tx, ty, 5, 92);
        ctx2d.fillStyle = '#F4F7FA';
        ctx2d.font = '700 34px "NotoSansSC", sans-serif';
        ctx2d.fillText('青藏隆起 · 三倍浮雕地层图', tx + 22, ty + 12);
        ctx2d.fillStyle = '#9EB4C8';
        ctx2d.font = '500 13px "Barlow", sans-serif';
        ctx2d.fillText('RELIEF DATA ATLAS  |  BAKED HILLSHADE & CRUSTAL CUTAWAY  |  24 FPS', tx + 22, ty + 58);

        // Bottom-right tiny compliance/metadata line.
        ctx2d.textAlign = 'right';
        ctx2d.fillStyle = 'rgba(170, 192, 214, 0.65)';
        ctx2d.font = '400 11px "Barlow", sans-serif';
        ctx2d.fillText('SYNTHETIC PROCEDURAL DEM  ·  SCHEMATIC GEOLOGY  ·  NOT FOR NAVIGATION', W - 36, H - 28);
        ctx2d.restore();
      },
    },
    dispose() {},
  };
}
