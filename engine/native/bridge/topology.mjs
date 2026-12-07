// 北冥引擎 · 网格拓扑、自交与碰撞凸包的只读统计。坐标已变换到世界空间，单位为米。
//   topologyMetrics({ positions, indices }) → { valIrr, sl1k, zfPct, triQuality: { min, mean, sliverPct } }
//   countPiercingPairs({ positions, indices, triInstance }) → { total, within, cross }，triInstance 每面一个实例号。
//   checkHull({ name, positions, indices, maxVerts }) → { verts, faces, volume }，形状不合规时抛出原因。
//   positions 为 Float64Array，每顶点三个分量；indices 与 triInstance 为 Uint32Array，每面三个顶点号。

const point = (p, i) => [p[3 * i], p[3 * i + 1], p[3 * i + 2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = a => Math.hypot(a[0], a[1], a[2]);

function edgeCounts(indices) {
  const edges = new Map();
  for (let f = 0; f < indices.length; f += 3) {
    for (let k = 0; k < 3; k++) {
      const a = indices[f + k], b = indices[f + (k + 1) % 3];
      const lo = Math.min(a, b), hi = Math.max(a, b);
      const key = `${lo},${hi}`;
      let edge = edges.get(key);
      if (!edge) {
        edge = { lo, hi, forward: 0, reverse: 0 };
        edges.set(key, edge);
      }
      if (a === lo) edge.forward++;
      else edge.reverse++;
    }
  }
  return edges;
}

function countSmallLoops(boundary) {
  const seen = new Set();
  let loops = 0;
  for (const start of boundary.keys()) {
    if (seen.has(start)) continue;
    const stack = [start];
    seen.add(start);
    let size = 0, closed = true;
    while (stack.length) {
      const neighbors = boundary.get(stack.pop());
      size++;
      if (neighbors.length !== 2) closed = false;
      for (const next of neighbors) if (!seen.has(next)) {
        seen.add(next);
        stack.push(next);
      }
    }
    if (closed && size >= 3 && size <= 8) loops++;
  }
  return loops;
}

export function topologyMetrics({ positions, indices }) {
  const faces = indices.length / 3;
  if (!faces) return { valIrr: 0, sl1k: 0, zfPct: 0, triQuality: { min: 1, mean: 1, sliverPct: 0 } };
  const degree = new Map(), boundary = new Map();
  for (const i of indices) degree.set(i, 0);
  function connect(a, b) {
    if (!boundary.has(a)) boundary.set(a, []);
    boundary.get(a).push(b);
  }
  for (const { lo, hi, forward, reverse } of edgeCounts(indices).values()) {
    if (lo === hi) continue;
    degree.set(lo, degree.get(lo) + 1);
    degree.set(hi, degree.get(hi) + 1);
    if (forward + reverse === 1) { connect(lo, hi); connect(hi, lo); }
  }
  let irregular = 0;
  for (const d of degree.values()) if (Math.abs(d - 6) >= 2) irregular++;

  let zero = 0, slivers = 0, sum = 0, min = 1;
  for (let i = 0; i < indices.length; i += 3) {
    const a = point(positions, indices[i]), b = point(positions, indices[i + 1]), c = point(positions, indices[i + 2]);
    const ab = sub(b, a), ac = sub(c, a), bc = sub(c, b);
    const area = length(cross(ab, ac)) / 2;
    const sides = dot(ab, ab) + dot(ac, ac) + dot(bc, bc);
    let q = 0;
    if (area < 1e-12) zero++;
    else if (sides > 1e-20) q = Math.min(1, 4 * Math.sqrt(3) * area / sides);
    min = Math.min(min, q);
    sum += q;
    if (q < 0.30) slivers++;
  }
  return { valIrr: irregular / degree.size, sl1k: 1000 * countSmallLoops(boundary) / faces, zfPct: 100 * zero / faces,
    triQuality: { min, mean: sum / faces, sliverPct: 100 * slivers / faces } };
}

function triangle(positions, indices, f) {
  const a = point(positions, indices[f]), b = point(positions, indices[f + 1]), c = point(positions, indices[f + 2]);
  const ab = sub(b, a), ac = sub(c, a), normal = cross(ab, ac);
  return { a, b, c, ab, ac, normal, normalLength: length(normal) };
}

function oneSide(t, plane) {
  const dist = p => dot(sub(p, plane.a), plane.normal);
  const a = dist(t.a), b = dist(t.b), c = dist(t.c), tol = 1e-8 * plane.normalLength;
  return Math.min(a, b, c) > tol || Math.max(a, b, c) < -tol;
}

function edgePierces(p, q, face) {
  const direction = sub(q, p), h = cross(direction, face.ac);
  const det = dot(face.ab, h);
  if (Math.abs(det) < 1e-12) return false;
  const offset = sub(p, face.a), u = dot(offset, h) / det;
  if (u <= 1e-6) return false;
  const k = cross(offset, face.ab), v = dot(direction, k) / det;
  if (v <= 1e-6 || u + v >= 1 - 1e-6) return false;
  const t = dot(face.ac, k) / det;
  return t >= 1e-6 && t <= 1 - 1e-6;
}

function piercing(positions, indices, i, j) {
  for (let k = 0; k < 3; k++) {
    const v = indices[i + k];
    if (v === indices[j] || v === indices[j + 1] || v === indices[j + 2]) return false;
  }
  const a = triangle(positions, indices, i), b = triangle(positions, indices, j);
  if (a.normalLength < 1e-14 || b.normalLength < 1e-14 || oneSide(a, b) || oneSide(b, a)) return false;
  return edgePierces(a.a, a.b, b) || edgePierces(a.b, a.c, b) || edgePierces(a.c, a.a, b)
    || edgePierces(b.a, b.b, a) || edgePierces(b.b, b.c, a) || edgePierces(b.c, b.a, a);
}

export function countPiercingPairs({ positions, indices, triInstance }) {
  const faces = indices.length / 3, order = new Uint32Array(faces);
  const boxes = new Float64Array(6 * faces);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let f = 0; f < faces; f++) {
    order[f] = f;
    for (let k = 0; k < 3; k++) {
      const a = positions[3 * indices[3 * f] + k], b = positions[3 * indices[3 * f + 1] + k], c = positions[3 * indices[3 * f + 2] + k];
      const min = Math.min(a, b, c), max = Math.max(a, b, c);
      boxes[6 * f + k] = min;
      boxes[6 * f + 3 + k] = max;
      lo[k] = Math.min(lo[k], min);
      hi[k] = Math.max(hi[k], max);
    }
  }
  const spans = sub(hi, lo), axis = spans.indexOf(Math.max(...spans));
  order.sort((a, b) => boxes[6 * a + axis] - boxes[6 * b + axis] || a - b);
  // 按扫描顺序连续存放包围盒，内层扫描只访问当前轴上仍有重叠的区间。
  const sorted = new Float64Array(boxes.length);
  for (let i = 0; i < faces; i++) for (let k = 0; k < 3; k++) {
    const src = 6 * order[i] + (axis + k) % 3;
    sorted[6 * i + k] = boxes[src];
    sorted[6 * i + k + 3] = boxes[src + 3];
  }
  let within = 0, crossCount = 0;
  for (let i = 0; i < sorted.length; i += 6) {
    const f = order[i / 6];
    for (let j = i + 6; j < sorted.length && sorted[j] <= sorted[i + 3]; j += 6) {
      if (sorted[j + 1] > sorted[i + 4] || sorted[j + 4] < sorted[i + 1]
        || sorted[j + 2] > sorted[i + 5] || sorted[j + 5] < sorted[i + 2]) continue;
      const g = order[j / 6];
      if (piercing(positions, indices, 3 * f, 3 * g)) {
        if (triInstance[f] === triInstance[g]) within++;
        else crossCount++;
      }
    }
  }
  return { total: within + crossCount, within, cross: crossCount };
}

export function checkHull({ positions, indices, maxVerts = 256 }) {
  let bad = 0;
  for (const edge of edgeCounts(indices).values()) if (edge.forward !== 1 || edge.reverse !== 1) bad++;
  if (bad) throw new Error(`不封闭（${bad} 条边不是一正一反）`);
  const used = new Set(indices), verts = used.size, faces = indices.length / 3;
  if (verts < 4 || verts > maxVerts) throw new Error(`顶点 ${verts} 个，超出 4~${maxVerts}`);
  // 在凸包附近选原点，避免远离世界原点的小凸包在有向体积求和时丢失精度。
  const origin = point(positions, indices[0]), planes = [];
  let sixVolume = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const t = triangle(positions, indices, i);
    sixVolume += dot(sub(t.a, origin), t.normal);
    planes.push(t);
  }
  if (!(sixVolume > 0)) throw new Error('法线朝内或体积为零');
  const lo = [...origin], hi = [...origin];
  for (const v of used) for (let k = 0; k < 3; k++) {
    lo[k] = Math.min(lo[k], positions[3 * v + k]);
    hi[k] = Math.max(hi[k], positions[3 * v + k]);
  }
  const tol = Math.max(1e-6 * length(sub(hi, lo)), 1e-9);
  for (const [f, plane] of planes.entries()) {
    if (plane.normalLength < 1e-14) continue;
    for (const v of used) {
      const d = dot(sub(point(positions, v), plane.a), plane.normal) / plane.normalLength;
      if (d > tol) throw new Error(`不凸（顶点 ${v} 在面 ${f} 外 ${d} 米）`);
    }
  }
  return { verts, faces, volume: sixVolume / 6 };
}
