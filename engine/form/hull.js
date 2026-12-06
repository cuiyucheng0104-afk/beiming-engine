// 北冥引擎 · 碰撞凸包：在右手米制坐标里构壳、切分并查询三角网格。
//   computeConvexHull(points, { maxVerts })：摊平的 xyz 点列 → 限顶点数的闭合外向网格，退化时返回 null。
//   hullPlanes(hull)：凸包 → 每面四个数的单位外法线与平面偏移。
//   candidateAxes(mesh)：三角网格 → 世界轴和按面积加权的主轴方向列表。
//   splitTrisByPlane(mesh, normal, d)：按法线和偏移裁剪 → 保留面标签的 { front, back }，切面敞开。
//   decomposeConvexHulls(mesh, { maxHulls, maxVertsPerHull, concavity, name })：网格与预算 → 凸包、名字、凹度和总体积。
//   decomposeConvexHullsPerPart(mesh, opts)：按部件体积分配同一预算（每件至少一个，部件比预算多时按部件数给），返回同样的分解结果。
//   hullSignedDistancePoint(hull, p)：凸包与 xyz 点 → 表面有向欧氏距离，内部为负。
//   hullPairIntersects(a, b)：两个凸包 → 内部是否重叠。
//   hullRayIntersect(hull, origin, dir, { tMin, tMax })：射线与参数范围 → { tEnter, tExit } 或 null。
import { clamp, DEG } from '../core/math.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = a => Math.hypot(...a);
const unit = a => { const n = length(a); return a.map(x => x / n); };
const vertex = (verts, id) => [verts[3 * id], verts[3 * id + 1], verts[3 * id + 2]];
const normalOf = (a, b, c) => cross(sub(b, a), sub(c, a));
// 三维点积、叉积、归一化累积数次舍入，容差随几何尺度缩放。
const roundoff = 32 * Number.EPSILON;
const world = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

function pointsOf(verts) {
  if (verts.length % 3) throw new RangeError('坐标必须为完整的 xyz 三元组');
  return Array.from({ length: verts.length / 3 }, (_, i) => vertex(verts, i));
}

function bounds(points) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of points) for (let i = 0; i < 3; i++) {
    if (!Number.isFinite(p[i])) throw new RangeError('凸包坐标必须有限');
    lo[i] = Math.min(lo[i], p[i]);
    hi[i] = Math.max(hi[i], p[i]);
  }
  return { lo, hi };
}

function farthest(points, score, threshold) {
  let id = -1;
  for (let i = 0; i < points.length; i++) {
    const value = score(points[i]);
    if (value > threshold) { threshold = value; id = i; }
  }
  return id;
}

function makeFace(points, a, b, c) {
  return { ids: [a, b, c], normal: unit(normalOf(points[a], points[b], points[c])) };
}

function segmentDistanceSq(p, a, b) {
  const ab = sub(b, a), ap = sub(p, a);
  const t = clamp(dot(ap, ab) / dot(ab, ab));
  return (ap[0] - t * ab[0]) ** 2 + (ap[1] - t * ab[1]) ** 2 + (ap[2] - t * ab[2]) ** 2;
}

function triangleDistanceSq(p, a, b, c, n, height) {
  // 投影越过哪条边，就在那条闭线段上找最近点，端点也包含在内。
  let best = Infinity;
  for (const [u, v] of [[a, b], [b, c], [c, a]]) {
    if (dot(cross(sub(v, u), sub(p, u)), n) < 0) best = Math.min(best, segmentDistanceSq(p, u, v));
  }
  return best === Infinity ? height * height : best;
}

function outsideDistanceSq(p, points, faces, tol) {
  let nearest = Infinity;
  for (const { ids: [i, j, k], normal } of faces) {
    const h = dot(normal, sub(p, points[i]));
    if (h > tol) nearest = Math.min(nearest, triangleDistanceSq(p, points[i], points[j], points[k], normal, h));
  }
  return nearest === Infinity ? 0 : nearest;
}

// 同一支承平面上只留下二维凸包的角，避免面内点或棱上点占用预算。
function mergeFlatFaces(points, faces, tol) {
  const groups = [];
  for (const face of faces) {
    const group = groups.find(g => length(sub(g.normal, face.normal)) <= roundoff &&
      Math.abs(dot(g.normal, sub(points[face.ids[0]], points[g.ids[0]]))) <= tol);
    if (group) group.ids.push(...face.ids);
    else groups.push({ normal: face.normal, ids: face.ids.slice() });
  }
  const result = [];
  for (const { normal, ids } of groups) {
    if (ids.length === 3) { result.push({ normal, ids }); continue; }
    const drop = normal.map(Math.abs).indexOf(Math.max(...normal.map(Math.abs)));
    const x = (drop + 1) % 3, y = (drop + 2) % 3;
    const sorted = [...new Set(ids)].sort((a, b) => points[a][x] - points[b][x] || points[a][y] - points[b][y] || a - b);
    const chain = order => {
      const out = [];
      for (const i of order) {
        while (out.length >= 2) {
          const a = points[out.at(-2)], b = points[out.at(-1)], p = points[i];
          const dx = b[x] - a[x], dy = b[y] - a[y];
          if (dx * (p[y] - a[y]) - dy * (p[x] - a[x]) > tol * Math.hypot(dx, dy)) break;
          out.pop();
        }
        out.push(i);
      }
      out.pop();
      return out;
    };
    const corners = chain(sorted).concat(chain(sorted.reverse()));
    if (normal[drop] < 0) corners.reverse();
    for (let i = 2; i < corners.length; i++) result.push(makeFace(points, corners[0], corners[i - 1], corners[i]));
  }
  return result;
}

export function computeConvexHull(points, { maxVerts = 64 } = {}) {
  const input = pointsOf(points);
  if (input.length < 4) return null;
  const { lo, hi } = bounds(input), diagonal = length(sub(hi, lo));
  if (!diagonal) return null;
  const grid = diagonal * 1e-9, tol = diagonal * roundoff;
  const seen = new Set();
  const pts = input.filter(p => {
    const key = p.map((v, i) => Math.round((v - lo[i]) / grid)).join(',');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (pts.length < 4) return null;
  const center = lo.map((v, i) => v + (hi[i] - v) / 2);
  const a = farthest(pts, p => length(sub(p, center)), -1);
  const b = farthest(pts, p => length(sub(p, pts[a])), tol);
  const ab = unit(sub(pts[b], pts[a]));
  const c = farthest(pts, p => length(cross(ab, sub(p, pts[a]))), tol);
  if (c < 0) return null;
  const n = unit(normalOf(pts[a], pts[b], pts[c]));
  const d = farthest(pts, p => Math.abs(dot(n, sub(p, pts[a]))), tol);
  if (d < 0) return null;
  let faces = [[a, b, c, d], [a, d, b, c], [b, d, c, a], [c, d, a, b]].map(([i, j, k, opposite]) => {
    const f = makeFace(pts, i, j, k);
    return dot(f.normal, sub(pts[opposite], pts[i])) > 0 ? makeFace(pts, i, k, j) : f;
  });
  const limit = clamp(Math.floor(maxVerts), 4, 256);
  const used = () => new Set(faces.flatMap(f => f.ids));
  // 扩壳只会减小外点距离；已知上界低于本轮最优时无需再测面。
  const upper = new Float64Array(pts.length).fill(Infinity);
  for (;;) {
    if (used().size >= limit) {
      faces = mergeFlatFaces(pts, faces, tol);
      if (used().size >= limit) break;
    }
    let eye = -1, best = 0;
    for (let i = 0; i < pts.length; i++) {
      if (upper[i] <= best) continue;
      upper[i] = outsideDistanceSq(pts[i], pts, faces, tol);
      if (upper[i] > best) { best = upper[i]; eye = i; }
    }
    if (eye < 0) break;
    upper[eye] = 0;
    const horizon = new Map();
    faces = faces.filter(({ ids, normal }) => {
      if (dot(normal, sub(pts[eye], pts[ids[0]])) <= tol) return true;
      for (let e = 0; e < 3; e++) {
        const i = ids[e], j = ids[(e + 1) % 3];
        if (!horizon.delete(j + ',' + i)) horizon.set(i + ',' + j, [i, j]);
      }
      return false;
    });
    for (const [i, j] of horizon.values()) faces.push(makeFace(pts, i, j, eye));
  }
  faces = mergeFlatFaces(pts, faces, tol);
  const ids = [...used()].sort((i, j) => i - j);
  const index = new Map(ids.map((id, i) => [id, i]));
  return { verts: Float64Array.from(ids.flatMap(id => pts[id])), tris: Uint32Array.from(faces.flatMap(f => f.ids.map(id => index.get(id)))) };
}

function forTriangles(mesh, visit) {
  const points = pointsOf(mesh.verts);
  for (let i = 0; i < mesh.tris.length; i += 3) visit(points[mesh.tris[i]], points[mesh.tris[i + 1]], points[mesh.tris[i + 2]], i / 3);
}

export function hullPlanes(hull) {
  const planes = new Float64Array(hull.tris.length / 3 * 4);
  forTriangles(hull, (a, b, c, i) => {
    const n = unit(normalOf(a, b, c));
    planes.set([...n, dot(n, a)], 4 * i);
  });
  return planes;
}

export function hullSignedDistancePoint(hull, p) {
  let maxHeight = -Infinity, nearest = Infinity;
  forTriangles(hull, (a, b, c) => {
    const n = unit(normalOf(a, b, c)), h = dot(n, sub(p, a));
    maxHeight = Math.max(maxHeight, h);
    if (h > 0) nearest = Math.min(nearest, triangleDistanceSq(p, a, b, c, n, h));
  });
  return maxHeight <= 0 ? maxHeight : Math.sqrt(nearest);
}

export function candidateAxes(mesh) {
  const axes = world.map(axis => axis.slice());
  const base = vertex(mesh.verts, mesh.tris[0]);
  const weights = new Float64Array(mesh.verts.length / 3);
  forTriangles(mesh, (a, b, c, i) => {
    const area2 = length(normalOf(a, b, c));
    for (let j = 0; j < 3; j++) weights[mesh.tris[3 * i + j]] += area2;
  });
  const total = weights.reduce((a, b) => a + b, 0);
  if (!total) return axes;
  const pts = pointsOf(mesh.verts).map(p => sub(p, base));
  const mean = world.map((_, j) => pts.reduce((sum, p, i) => sum + weights[i] * p[j], 0) / total);
  const cov = world.map(() => [0, 0, 0]);
  for (let i = 0; i < pts.length; i++) {
    const q = sub(pts[i], mean);
    for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) cov[j][k] += weights[i] * q[j] * q[k];
  }
  const bilinear = (a, b) => dot(a, cov.map(row => dot(row, b)));
  const basis = world.map(axis => axis.slice());
  // 每次平面旋转消去一个协方差交叉项；三阶矩阵按每对方向循环至双精度。
  const tol = roundoff * (cov[0][0] + cov[1][1] + cov[2][2]);
  for (let sweep = 0; sweep < 32; sweep++) {
    let changed = false;
    for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
      const a = basis[i], b = basis[j], ab = bilinear(a, b);
      if (Math.abs(ab) <= tol) continue;
      const angle = Math.atan2(2 * ab, bilinear(a, a) - bilinear(b, b)) / 2;
      const c = Math.cos(angle), s = Math.sin(angle);
      basis[i] = a.map((v, k) => c * v + s * b[k]);
      basis[j] = b.map((v, k) => c * v - s * a[k]);
      changed = true;
    }
    if (!changed) break;
  }
  for (const v of basis) {
    const abs = v.map(Math.abs);
    const n = v[abs.indexOf(Math.max(...abs))] < 0 ? v.map(x => -x) : v;
    if (axes.every(axis => Math.abs(dot(axis, n)) <= Math.cos(8 * DEG))) axes.push(n);
  }
  return axes;
}

function meshBuilder(source) {
  const verts = [], tris = [], parts = [], mats = [], ids = new Map();
  const put = p => {
    const key = p.join(',');
    if (!ids.has(key)) { ids.set(key, verts.length / 3); verts.push(...p); }
    return ids.get(key);
  };
  return {
    add(a, b, c, face) {
      if (!length(normalOf(a, b, c))) return;
      tris.push(put(a), put(b), put(c));
      if (source.triPart) parts.push(source.triPart[face]);
      if (source.triMat) mats.push(source.triMat[face]);
    },
    finish() {
      const mesh = { verts: Float64Array.from(verts), tris: Uint32Array.from(tris) };
      if (source.triPart) mesh.triPart = Uint16Array.from(parts);
      if (source.triMat) mesh.triMat = Uint16Array.from(mats);
      if (source.partNames) mesh.partNames = source.partNames.slice();
      return mesh;
    },
  };
}

export function splitTrisByPlane(mesh, normal, d) {
  const front = meshBuilder(mesh), back = meshBuilder(mesh);
  const pts = pointsOf(mesh.verts), heights = pts.map(p => dot(normal, p) - d);
  for (let t = 0; t < mesh.tris.length; t += 3) {
    const ids = mesh.tris.subarray(t, t + 3);
    const [a, b, c] = Array.from(ids, i => pts[i]);
    if (ids.every(i => heights[i] === 0)) {
      // 平面上的原面只归入实体所在侧，保留面积且不把空侧的凸包撑大。
      (dot(normalOf(a, b, c), normal) > 0 ? back : front).add(a, b, c, t / 3);
      continue;
    }
    const pos = [], neg = [];
    for (let e = 0; e < 3; e++) {
      const i = ids[e], j = ids[(e + 1) % 3], h = heights[i], k = heights[j];
      if (h >= 0) pos.push(pts[i]);
      if (h <= 0) neg.push(pts[i]);
      if ((h > 0 && k < 0) || (h < 0 && k > 0)) {
        // 沿负侧到正侧求交，复制了缝线顶点的相邻面也会得到逐位相同的交点。
        const u = h < 0 ? i : j, v = h < 0 ? j : i, f = heights[u] / (heights[u] - heights[v]);
        const cut = pts[u].map((x, axis) => x + f * (pts[v][axis] - x));
        pos.push(cut);
        neg.push(cut);
      }
    }
    for (let j = 2; j < pos.length; j++) front.add(pos[0], pos[j - 1], pos[j], t / 3);
    for (let j = 2; j < neg.length; j++) back.add(neg[0], neg[j - 1], neg[j], t / 3);
  }
  return { front: front.finish(), back: back.finish() };
}

function volume(mesh, origin = vertex(mesh.verts, mesh.tris[0])) {
  let six = 0;
  forTriangles(mesh, (a, b, c) => { six += dot(sub(a, origin), cross(sub(b, origin), sub(c, origin))); });
  return Math.abs(six) / 6;
}

function isClosed(mesh) {
  const balance = new Map();
  const keys = pointsOf(mesh.verts).map(p => p.join(','));
  for (let i = 0; i < mesh.tris.length; i += 3) for (let e = 0; e < 3; e++) {
    const a = keys[mesh.tris[i + e]], b = keys[mesh.tris[i + (e + 1) % 3]];
    if (a === b) continue;
    const key = a < b ? a + ':' + b : b + ':' + a;
    balance.set(key, (balance.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  return [...balance.values()].every(v => v === 0);
}

function projection(points, axis, origin) {
  let lo = Infinity, hi = -Infinity;
  for (const p of points) {
    const v = axis[0] * (p[0] - origin[0]) + axis[1] * (p[1] - origin[1]) + axis[2] * (p[2] - origin[2]);
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}

function makePiece(mesh, maxVerts, origin) {
  const hull = computeConvexHull(mesh.verts, { maxVerts });
  if (!hull) return null;
  const size = volume(hull);
  return { mesh, hull, size, gap: size - volume(mesh, origin) };
}

function bestSplit(piece, maxVerts) {
  const pts = pointsOf(piece.mesh.verts);
  let best = null, size = piece.size;
  for (const axis of candidateAxes(piece.mesh)) {
    const [lo, hi] = projection(pts, axis, pts[0]);
    for (let k = 1; k <= 7; k++) {
      const shift = lo + (hi - lo) * k / 8;
      const origin = pts[0].map((x, i) => x + shift * axis[i]);
      const { front, back } = splitTrisByPlane(piece.mesh, axis, dot(axis, pts[0]) + shift);
      // 以切面为四面体参考原点，本次缺失的封口对体积估计贡献为零。
      const a = makePiece(front, maxVerts, origin), b = makePiece(back, maxVerts, origin);
      if (a && b && a.size + b.size < size) { best = [a, b]; size = a.size + b.size; }
    }
  }
  return best;
}

function volumeReference(mesh, singleVolume) {
  const closed = isClosed(mesh);
  const solid = closed ? volume(mesh) : volume(mesh, [0, 0, 0]);
  return { solid, denominator: closed && solid > 0 ? solid : singleVolume };
}

export function decomposeConvexHulls(mesh, { maxHulls = 8, maxVertsPerHull = 32, concavity = 0.05, name = 'mesh' } = {}) {
  // 只有被三角形引用的顶点属于这件实体。
  const builder = meshBuilder(mesh);
  forTriangles(mesh, (a, b, c, i) => builder.add(a, b, c, i));
  const root = makePiece(builder.finish(), maxVertsPerHull);
  if (!root) return { hulls: [], names: [], concavity: 0, hullVolume: 0 };
  const { solid, denominator } = volumeReference(root.mesh, root.size);
  const pieces = [root];
  let hullVolume = root.size;
  while (pieces.length < Math.floor(maxHulls) && (hullVolume - solid) / denominator > concavity) {
    let pick = -1;
    for (let i = 0; i < pieces.length; i++) {
      if (pieces[i].gap > -Infinity && (pick < 0 || pieces[i].gap > pieces[pick].gap)) pick = i;
    }
    if (pick < 0) break;
    const part = pieces[pick], pair = bestSplit(part, maxVertsPerHull);
    const gain = pair ? part.size - pair[0].size - pair[1].size : 0;
    if (gain < 0.005 * hullVolume) { part.gap = -Infinity; continue; }
    pieces.splice(pick, 1, ...pair);
    // 只接受总体积单调下降的切分，因此当前结果就是历轮最优。
    hullVolume = pieces.reduce((sum, p) => sum + p.size, 0);
  }
  return {
    hulls: pieces.map(p => p.hull), names: pieces.map((_, i) => 'UCX_' + name + '_' + String(i + 1).padStart(2, '0')),
    concavity: (hullVolume - solid) / denominator, hullVolume,
  };
}

export function decomposeConvexHullsPerPart(mesh, opts = {}) {
  if (!mesh.triPart) return decomposeConvexHulls(mesh, opts);
  const groups = new Map();
  forTriangles(mesh, (a, b, c, i) => {
    const id = mesh.triPart[i];
    if (!groups.has(id)) groups.set(id, meshBuilder(mesh));
    groups.get(id).add(a, b, c, i);
  });
  const parts = [];
  for (const id of [...groups.keys()].sort((a, b) => a - b)) {
    const part = groups.get(id).finish();
    const hull = computeConvexHull(part.verts, { maxVerts: opts.maxVertsPerHull });
    if (hull) parts.push({ id, mesh: part, size: volume(hull), count: 1 });
  }
  // 每件至少一个凸包：部件比预算多时按部件数给，不让多部件模型在默认预算下报错。
  let seats = Math.max(Math.floor(opts.maxHulls ?? 8), parts.length);
  let pool = parts.slice();
  while (pool.length) {
    const total = pool.reduce((sum, p) => sum + p.size, 0);
    for (const p of pool) p.quota = seats * p.size / total;
    const eligible = pool.filter(p => p.quota >= 1);
    if (eligible.length === pool.length) break;
    seats -= pool.length - eligible.length;
    pool = eligible;
  }
  for (const p of pool) { p.count = Math.floor(p.quota); seats -= p.count; }
  pool.sort((a, b) => (b.quota - b.count) - (a.quota - a.count) || a.id - b.id);
  for (let i = 0; i < seats && i < pool.length; i++) pool[i].count++;
  const hulls = [], names = [];
  let hullVolume = 0;
  for (const p of parts) {
    const result = decomposeConvexHulls(p.mesh, { ...opts, maxHulls: p.count, name: mesh.partNames?.[p.id] ?? 'part' + p.id });
    hulls.push(...result.hulls);
    names.push(...result.names);
    hullVolume += result.hullVolume;
  }
  const reference = volumeReference(mesh, 0);
  if (!reference.denominator && parts.length) {
    const points = parts.flatMap(p => Array.from(p.mesh.verts));
    const hull = computeConvexHull(points, { maxVerts: opts.maxVertsPerHull });
    if (hull) reference.denominator = volume(hull);
  }
  return { hulls, names, concavity: reference.denominator ? (hullVolume - reference.solid) / reference.denominator : 0, hullVolume };
}

function directions(mesh, points) {
  const edges = [], normals = [], seen = new Set();
  for (let t = 0; t < mesh.tris.length; t += 3) {
    const [i, j, k] = mesh.tris.subarray(t, t + 3);
    normals.push(unit(normalOf(points[i], points[j], points[k])));
    for (const [a, b] of [[i, j], [j, k], [k, i]]) {
      const key = Math.min(a, b) + ',' + Math.max(a, b);
      if (!seen.has(key)) { seen.add(key); edges.push(unit(sub(points[b], points[a]))); }
    }
  }
  return { edges, normals };
}

export function hullPairIntersects(a, b) {
  const pa = pointsOf(a.verts), pb = pointsOf(b.verts);
  const da = directions(a, pa), db = directions(b, pb);
  const separates = axis => {
    const [lo, hi] = projection(pa, axis, pa[0]), [low, high] = projection(pb, axis, pa[0]);
    const tol = roundoff * Math.max(hi - lo, high - low);
    return hi - low <= tol || high - lo <= tol;
  };
  if (da.normals.some(separates) || db.normals.some(separates)) return false;
  for (const u of da.edges) for (const v of db.edges) {
    const axis = cross(u, v);
    if (length(axis) > roundoff && separates(axis)) return false;
  }
  return true;
}

export function hullRayIntersect(hull, origin, dir, { tMin = 0, tMax = Infinity } = {}) {
  let tEnter = tMin, tExit = tMax;
  forTriangles(hull, (a, b, c) => {
    const n = normalOf(a, b, c), speed = dot(n, dir), distance = dot(n, sub(a, origin));
    if (speed === 0) { if (distance < 0) tEnter = Infinity; }
    else if (speed < 0) tEnter = Math.max(tEnter, distance / speed);
    else tExit = Math.min(tExit, distance / speed);
  });
  return tEnter <= tExit && tEnter !== Infinity ? { tEnter, tExit } : null;
}
