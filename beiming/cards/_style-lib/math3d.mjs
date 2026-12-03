// Lightweight pure-JS 3D math, projections, procedural meshes, and Canvas2D/luma rasterizers.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { clamp, TAU } from './noise.mjs';

export const vec3 = Object.freeze({
  create: (x = 0, y = 0, z = 0) => [x, y, z],
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  negate: (a) => [-a[0], -a[1], -a[2]],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  dist: (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
  norm(a) {
    const l = Math.hypot(a[0], a[1], a[2]);
    return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
  },
  lerp: (a, b, t) => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ],
});

/** Column-major 4x4 matrix operations (Float64Array(16)). */
export const mat4 = Object.freeze({
  identity() {
    const m = new Float64Array(16);
    m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1;
    return m;
  },
  mul(a, b) {
    const out = new Float64Array(16);
    for (let col = 0; col < 4; col++) {
      const b0 = b[col * 4], b1 = b[col * 4 + 1], b2 = b[col * 4 + 2], b3 = b[col * 4 + 3];
      out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
      out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
      out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return out;
  },
  translate(x, y, z) {
    const m = mat4.identity();
    m[12] = x; m[13] = y; m[14] = z;
    return m;
  },
  scale(sx, sy = sx, sz = sx) {
    const m = mat4.identity();
    m[0] = sx; m[5] = sy; m[10] = sz;
    return m;
  },
  rotateX(rad) {
    const m = mat4.identity();
    const c = Math.cos(rad), s = Math.sin(rad);
    m[5] = c; m[6] = s; m[9] = -s; m[10] = c;
    return m;
  },
  rotateY(rad) {
    const m = mat4.identity();
    const c = Math.cos(rad), s = Math.sin(rad);
    m[0] = c; m[2] = -s; m[8] = s; m[10] = c;
    return m;
  },
  rotateZ(rad) {
    const m = mat4.identity();
    const c = Math.cos(rad), s = Math.sin(rad);
    m[0] = c; m[1] = s; m[4] = -s; m[5] = c;
    return m;
  },
  lookAt(eye, target, up = [0, 1, 0]) {
    const z = vec3.norm(vec3.sub(eye, target));
    const x = vec3.norm(vec3.cross(up, z));
    const y = vec3.cross(z, x);
    const m = mat4.identity();
    m[0] = x[0]; m[4] = x[1]; m[8] = x[2]; m[12] = -vec3.dot(x, eye);
    m[1] = y[0]; m[5] = y[1]; m[9] = y[2]; m[13] = -vec3.dot(y, eye);
    m[2] = z[0]; m[6] = z[1]; m[10] = z[2]; m[14] = -vec3.dot(z, eye);
    return m;
  },
  perspective(fovDeg, aspect, near = 0.1, far = 100) {
    const f = 1 / Math.tan((fovDeg * Math.PI) / 360);
    const nf = 1 / (near - far);
    const m = new Float64Array(16);
    m[0] = f / aspect;
    m[5] = f;
    m[10] = (far + near) * nf;
    m[11] = -1;
    m[14] = 2 * far * near * nf;
    return m;
  },
  ortho(left, right, bottom, top, near = -100, far = 100) {
    const m = new Float64Array(16);
    const rl = 1 / (right - left);
    const tb = 1 / (top - bottom);
    const fn = 1 / (far - near);
    m[0] = 2 * rl;
    m[5] = 2 * tb;
    m[10] = -2 * fn;
    m[12] = -(right + left) * rl;
    m[13] = -(top + bottom) * tb;
    m[14] = -(far + near) * fn;
    m[15] = 1;
    return m;
  },
  transformPoint(m, p) {
    const x = p[0], y = p[1], z = p[2];
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    const inv = Math.abs(w) > 1e-9 ? 1 / w : 1;
    return [
      (m[0] * x + m[4] * y + m[8] * z + m[12]) * inv,
      (m[1] * x + m[5] * y + m[9] * z + m[13]) * inv,
      (m[2] * x + m[6] * y + m[10] * z + m[14]) * inv,
    ];
  },
  transformDir(m, d) {
    const x = d[0], y = d[1], z = d[2];
    return vec3.norm([
      m[0] * x + m[4] * y + m[8] * z,
      m[1] * x + m[5] * y + m[9] * z,
      m[2] * x + m[6] * y + m[10] * z,
    ]);
  },
});

/** Project a 3D point via a view-projection matrix to pixel coordinates. */
export function projectPerspective(pt, mvp, width, height) {
  const x = pt[0], y = pt[1], z = pt[2];
  const cx = mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12];
  const cy = mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13];
  const cz = mvp[2] * x + mvp[6] * y + mvp[10] * z + mvp[14];
  const cw = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
  if (cw <= 1e-5) return { x: 0, y: 0, z: 2, w: cw, visible: false };
  const inv = 1 / cw;
  const ndcX = cx * inv;
  const ndcY = cy * inv;
  const ndcZ = cz * inv;
  return {
    x: (ndcX * 0.5 + 0.5) * width,
    y: (0.5 - ndcY * 0.5) * height,
    z: ndcZ,
    w: cw,
    visible: ndcZ >= -1.2 && ndcZ <= 1.2,
  };
}

/** True isometric / axonometric projection into 2D screen space. */
export function projectIsometric(pt, { cx = 0, cy = 0, scale = 1, pitchDeg = 35.264, yawDeg = 45 } = {}) {
  const yr = (yawDeg * Math.PI) / 180;
  const pr = (pitchDeg * Math.PI) / 180;
  const cyaw = Math.cos(yr), syaw = Math.sin(yr);
  const cp = Math.cos(pr), sp = Math.sin(pr);
  const rx = pt[0] * cyaw - pt[2] * syaw;
  const rz = pt[0] * syaw + pt[2] * cyaw;
  const ry = pt[1] * cp - rz * sp;
  const depth = pt[1] * sp + rz * cp;
  return { x: cx + rx * scale, y: cy - ry * scale, z: -depth, w: 1, visible: true };
}

export function faceNormal(v0, v1, v2) {
  return vec3.norm(vec3.cross(vec3.sub(v1, v0), vec3.sub(v2, v0)));
}

export function faceCentroid(verts, face) {
  let sx = 0, sy = 0, sz = 0;
  for (let i = 0; i < face.length; i++) {
    const v = verts[face[i]];
    sx += v[0]; sy += v[1]; sz += v[2];
  }
  const inv = 1 / Math.max(1, face.length);
  return [sx * inv, sy * inv, sz * inv];
}

export function shadeFace(normal, lightDir = [0.45, 0.72, 0.52], { ambient = 0.22, diffuse = 0.78 } = {}) {
  const l = vec3.norm(lightDir);
  const ndl = Math.max(0, vec3.dot(normal, l));
  return clamp(ambient + diffuse * ndl, 0, 1);
}

/** Extract unique undirected edges from a face list. */
export function extractEdges(faces) {
  const seen = new Set();
  const edges = [];
  for (const f of faces) {
    for (let i = 0; i < f.length; i++) {
      const a = f[i];
      const b = f[(i + 1) % f.length];
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const key = `${lo}:${hi}`;
      if (!seen.has(key)) {
        seen.add(key);
        edges.push([lo, hi]);
      }
    }
  }
  return edges;
}

export function transformMesh(mesh, mat) {
  return {
    verts: mesh.verts.map((v) => mat4.transformPoint(mat, v)),
    faces: mesh.faces,
    edges: mesh.edges,
    faceTags: mesh.faceTags,
  };
}

/**
 * Project, cull, shade, and back-to-front depth-sort mesh faces.
 * Ready for Canvas2D drawing or software luma rasterization.
 */
export function prepareFaces(mesh, mvp, modelMat, width, height, opts = {}) {
  const {
    lightDir = [0.45, 0.72, 0.52],
    ambient = 0.22,
    diffuse = 0.78,
    cullBackface = true,
    mode = 'perspective',
    isoOpts = null,
  } = opts;
  const worldVerts = modelMat ? mesh.verts.map((v) => mat4.transformPoint(modelMat, v)) : mesh.verts;
  const projVerts = worldVerts.map((v) => (
    mode === 'isometric'
      ? projectIsometric(v, isoOpts ?? { cx: width * 0.5, cy: height * 0.5, scale: Math.min(width, height) * 0.22 })
      : projectPerspective(v, mvp, width, height)
  ));
  const out = [];
  for (let fi = 0; fi < mesh.faces.length; fi++) {
    const face = mesh.faces[fi];
    if (face.length < 3) continue;
    const pts = [];
    let ok = true;
    let zSum = 0;
    for (let k = 0; k < face.length; k++) {
      const p = projVerts[face[k]];
      if (!p.visible) { ok = false; break; }
      pts.push(p);
      zSum += p.z;
    }
    if (!ok) continue;
    const cross2d = (pts[1].x - pts[0].x) * (pts[2].y - pts[0].y)
      - (pts[1].y - pts[0].y) * (pts[2].x - pts[0].x);
    if (cullBackface && cross2d >= 0) continue;
    const normal = faceNormal(worldVerts[face[0]], worldVerts[face[1]], worldVerts[face[2]]);
    const shade = shadeFace(normal, lightDir, { ambient, diffuse });
    out.push({
      pts,
      z: zSum / face.length,
      normal,
      shade,
      faceIndex: fi,
      tag: mesh.faceTags ? mesh.faceTags[fi] : null,
    });
  }
  out.sort((a, b) => b.z - a.z);
  return out;
}

/** Draw sorted projected faces onto Canvas2D. */
export function renderMeshCanvas2d(ctx, faces, { fill = null, stroke = null, lineWidth = 1 } = {}) {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    const pts = f.pts;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x, pts[k].y);
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = typeof fill === 'function' ? fill(f, i) : fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = typeof stroke === 'function' ? stroke(f, i) : stroke;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** Fast Z-buffered software scanline rasterizer producing Float32Array(w*h) luminance [0, 1]. */
export function rasterizeFacesToLuma(faces, w, h, { bg = 0, shadeFn = null } = {}) {
  const luma = new Float32Array(w * h);
  luma.fill(bg);
  const zbuf = new Float32Array(w * h);
  zbuf.fill(Infinity);
  for (let fi = 0; fi < faces.length; fi++) {
    const face = faces[fi];
    const pts = face.pts;
    const val = shadeFn ? shadeFn(face, fi) : face.shade;
    const p0 = pts[0];
    for (let t = 1; t < pts.length - 1; t++) {
      const p1 = pts[t];
      const p2 = pts[t + 1];
      const minX = Math.max(0, Math.floor(Math.min(p0.x, p1.x, p2.x)));
      const maxX = Math.min(w - 1, Math.ceil(Math.max(p0.x, p1.x, p2.x)));
      const minY = Math.max(0, Math.floor(Math.min(p0.y, p1.y, p2.y)));
      const maxY = Math.min(h - 1, Math.ceil(Math.max(p0.y, p1.y, p2.y)));
      const area = (p1.x - p0.x) * (p2.y - p0.y) - (p1.y - p0.y) * (p2.x - p0.x);
      if (Math.abs(area) < 1e-6) continue;
      const invArea = 1 / area;
      for (let y = minY; y <= maxY; y++) {
        const py = y + 0.5;
        const row = y * w;
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5;
          const w0 = ((p1.x - px) * (p2.y - py) - (p1.y - py) * (p2.x - px)) * invArea;
          const w1 = ((p2.x - px) * (p0.y - py) - (p2.y - py) * (p0.x - px)) * invArea;
          const w2 = 1 - w0 - w1;
          if (w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4) {
            const z = w0 * p0.z + w1 * p1.z + w2 * p2.z;
            const idx = row + x;
            if (z < zbuf[idx]) {
              zbuf[idx] = z;
              luma[idx] = val;
            }
          }
        }
      }
    }
  }
  return luma;
}

/** Procedural CCW box centered at origin. */
export function makeBox(sx = 1, sy = 1, sz = 1) {
  const hx = sx * 0.5, hy = sy * 0.5, hz = sz * 0.5;
  const verts = [
    [-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz],
    [-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz],
  ];
  const faces = [
    [0, 1, 2, 3], [5, 4, 7, 6], [3, 2, 6, 7],
    [4, 5, 1, 0], [1, 5, 6, 2], [4, 0, 3, 7],
  ];
  return { verts, faces, edges: extractEdges(faces) };
}

/** Procedural CCW cylinder or frustum along Y axis. */
export function makeCylinder(rTop = 0.5, rBot = 0.5, height = 1, segs = 16, caps = true) {
  const n = Math.max(3, Math.round(segs));
  const hy = height * 0.5;
  const verts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    const ca = Math.cos(a), sa = Math.sin(a);
    verts.push([ca * rBot, -hy, sa * rBot]);
    verts.push([ca * rTop, hy, sa * rTop]);
  }
  const faces = [];
  for (let i = 0; i < n; i++) {
    const i0 = i * 2;
    const j0 = ((i + 1) % n) * 2;
    faces.push([i0, i0 + 1, j0 + 1, j0]);
  }
  if (caps) {
    const topCenter = verts.length;
    verts.push([0, hy, 0]);
    const botCenter = verts.length;
    verts.push([0, -hy, 0]);
    for (let i = 0; i < n; i++) {
      const i0 = i * 2;
      const j0 = ((i + 1) % n) * 2;
      if (rTop > 1e-6) faces.push([topCenter, j0 + 1, i0 + 1]);
      if (rBot > 1e-6) faces.push([botCenter, i0, j0]);
    }
  }
  return { verts, faces, edges: extractEdges(faces) };
}

/** Procedural regular N-sided prism along Y axis. */
export function makePrism(sides = 6, radius = 0.5, height = 1) {
  return makeCylinder(radius, radius, height, Math.max(3, Math.round(sides)), true);
}

/** Procedural UV sphere centered at origin. */
export function makeSphere(radius = 1, segsU = 16, segsV = 10) {
  const uN = Math.max(6, Math.round(segsU));
  const vN = Math.max(4, Math.round(segsV));
  const verts = [];
  for (let iv = 0; iv <= vN; iv++) {
    const phi = (iv / vN) * Math.PI;
    const sp = Math.sin(phi), cp = Math.cos(phi);
    for (let iu = 0; iu < uN; iu++) {
      const th = (iu / uN) * TAU;
      verts.push([radius * sp * Math.cos(th), radius * cp, radius * sp * Math.sin(th)]);
    }
  }
  const faces = [];
  for (let iv = 0; iv < vN; iv++) {
    for (let iu = 0; iu < uN; iu++) {
      const nextU = (iu + 1) % uN;
      const a = iv * uN + iu;
      const b = iv * uN + nextU;
      const c = (iv + 1) * uN + nextU;
      const d = (iv + 1) * uN + iu;
      if (iv === 0) faces.push([a, c, d]);
      else if (iv === vN - 1) faces.push([a, b, d]);
      else faces.push([a, b, c, d]);
    }
  }
  return { verts, faces, edges: extractEdges(faces) };
}

/** Procedural icosahedron with optional geodesic subdivision (0, 1, or 2). */
export function makeIcosahedron(radius = 1, subdivisions = 0) {
  const t = (1 + Math.sqrt(5)) * 0.5;
  let verts = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ].map((v) => vec3.scale(vec3.norm(v), radius));
  let faces = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  const steps = clamp(Math.round(subdivisions), 0, 2);
  for (let s = 0; s < steps; s++) {
    const midCache = new Map();
    const midOf = (a, b) => {
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (midCache.has(key)) return midCache.get(key);
      const m = vec3.scale(vec3.norm(vec3.lerp(verts[a], verts[b], 0.5)), radius);
      const idx = verts.length;
      verts.push(m);
      midCache.set(key, idx);
      return idx;
    };
    const nextFaces = [];
    for (const [a, b, c] of faces) {
      const ab = midOf(a, b), bc = midOf(b, c), ca = midOf(c, a);
      nextFaces.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    faces = nextFaces;
  }
  return { verts, faces, edges: extractEdges(faces) };
}

/** Procedural heightfield terrain grid in XZ plane with optional heightFn(x, z). */
export function makeTerrainGrid(nx = 16, nz = 16, sizeX = 4, sizeZ = 4, heightFn = null) {
  const gx = Math.max(2, Math.round(nx));
  const gz = Math.max(2, Math.round(nz));
  const verts = [];
  for (let iz = 0; iz <= gz; iz++) {
    const vz = (iz / gz - 0.5) * sizeZ;
    for (let ix = 0; ix <= gx; ix++) {
      const vx = (ix / gx - 0.5) * sizeX;
      const vy = typeof heightFn === 'function' ? heightFn(vx, vz, ix / gx, iz / gz) : 0;
      verts.push([vx, vy, vz]);
    }
  }
  const faces = [];
  const row = gx + 1;
  for (let iz = 0; iz < gz; iz++) {
    for (let ix = 0; ix < gx; ix++) {
      const a = iz * row + ix;
      const b = a + 1;
      const c = a + row + 1;
      const d = a + row;
      faces.push([a, d, c, b]);
    }
  }
  return { verts, faces, edges: extractEdges(faces) };
}
