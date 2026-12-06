import test from 'node:test';
import assert from 'node:assert/strict';
import { mulberry } from '../../engine/core/math.js';
import {
  computeConvexHull, hullPlanes, candidateAxes, splitTrisByPlane, decomposeConvexHulls,
  decomposeConvexHullsPerPart, hullSignedDistancePoint, hullPairIntersects, hullRayIntersect,
} from '../../engine/form/hull.js';

const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const sub = (a, b) => a.map((x, i) => x - b[i]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const close = (a, b, eps = 1e-12) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);
const corners = [];
for (const x of [0, 1]) for (const y of [0, 1]) for (const z of [0, 1]) corners.push([x, y, z]);
const cube = () => computeConvexHull(corners.flat());
const points = mesh => Array.from({ length: mesh.verts.length / 3 }, (_, i) => Array.from(mesh.verts.subarray(3 * i, 3 * i + 3)));

function measures(mesh) {
  const pts = points(mesh);
  let area = 0, volume = 0;
  for (let t = 0; t < mesh.tris.length; t += 3) {
    const [a, b, c] = Array.from(mesh.tris.subarray(t, t + 3), i => pts[i]);
    const n = cross(sub(b, a), sub(c, a));
    area += Math.hypot(...n) / 2;
    volume += dot(a, n) / 6;
  }
  return { area, volume };
}

function closed(mesh) {
  const edges = new Map();
  for (let t = 0; t < mesh.tris.length; t += 3) for (let j = 0; j < 3; j++) {
    const a = mesh.tris[t + j], b = mesh.tris[t + (j + 1) % 3];
    assert.notEqual(a, b);
    const key = Math.min(a, b) + ',' + Math.max(a, b);
    if (!edges.has(key)) edges.set(key, []);
    edges.get(key).push(Math.sign(a - b));
  }
  for (const directions of edges.values()) assert.deepEqual(directions.sort(), [-1, 1]);
}

function planes(mesh) {
  const values = hullPlanes(mesh);
  return Array.from({ length: values.length / 4 }, (_, i) => Array.from(values.subarray(4 * i, 4 * i + 4)));
}

test('面内点、棱上点、重复点和内部点都不占立方体顶点预算', () => {
  const input = [[0.5, 0.5, 1], [0, 0, 0.5], [0, 0.5, 0], [0.5, 0.5, 0.5], ...corners, ...corners].flat();
  const hull = computeConvexHull(input, { maxVerts: 8 });
  assert.ok(hull.verts instanceof Float64Array && hull.tris instanceof Uint32Array);
  assert.equal(hull.verts.length, 24);
  close(measures(hull).volume, 1);
  closed(hull);
  for (const [x, y, z, d] of planes(hull)) {
    close(Math.hypot(x, y, z), 1);
    close(d - (x + y + z) / 2, 0.5);
  }
  assert.deepEqual(computeConvexHull(input, { maxVerts: 8 }), hull);
});

test('固定种子点云全部落在闭合凸包内，截断预算和退化输入可重复', () => {
  const next = mulberry(152);
  const input = Float64Array.from({ length: 600 * 3 }, () => next());
  const hull = computeConvexHull(input, { maxVerts: 256 });
  closed(hull);
  for (const [x, y, z, d] of planes(hull)) for (let i = 0; i < input.length; i += 3) {
    assert.ok(x * input[i] + y * input[i + 1] + z * input[i + 2] <= d + 1e-9);
  }
  const small = computeConvexHull(input, { maxVerts: 12 });
  assert.equal(small.verts.length / 3, 12);
  closed(small);
  assert.deepEqual(computeConvexHull(input, { maxVerts: 12 }), small);
  assert.equal(computeConvexHull(input, { maxVerts: 1 }).verts.length / 3, 4);
  assert.deepEqual(computeConvexHull(input, { maxVerts: 1000 }), hull);
  assert.equal(computeConvexHull(corners.slice(0, 3).flat()), null);
  assert.equal(computeConvexHull(corners.map(([x, y]) => [x, y, 2 * x - y]).flat()), null);
  assert.equal(computeConvexHull([0, 1, 2, 3].flatMap(x => [x, 2 * x, -x])), null);
});

test('包内和面、棱、角外的欧氏距离以及裁过半空间的射线区间', () => {
  const h = cube();
  for (const [p, distance] of [
    [[0.5, 0.25, 0.5], -0.25], [[1, 0.3, 0.5], 0], [[2, 0.3, 0.5], 1],
    [[2, 2, 0.5], Math.sqrt(2)], [[2, 2, 2], Math.sqrt(3)],
  ]) close(hullSignedDistancePoint(h, p), distance);
  assert.deepEqual(hullRayIntersect(h, [-1, 0.5, 0.5], [2, 0, 0]), { tEnter: 0.5, tExit: 1 });
  assert.deepEqual(hullRayIntersect(h, [-1, 0, 0.5], [1, 1, 0]), { tEnter: 1, tExit: 1 });
  assert.equal(hullRayIntersect(h, [2, 0, 0.5], [0, 1, 0]), null);
  assert.deepEqual(hullRayIntersect(h, [0.5, 0.5, 0.5], [0, 1, 0]), { tEnter: 0, tExit: 0.5 });
  assert.deepEqual(hullRayIntersect(h, [-1, 0.5, 0.5], [1, 0, 0], { tMin: 1.25, tMax: 1.75 }), { tEnter: 1.25, tExit: 1.75 });
  assert.equal(hullRayIntersect(h, [-1, 0.5, 0.5], [1, 0, 0], { tMax: 0.9 }), null);
});

test('相交、分开、贴面，以及面法线投影全部重叠的错位长条', () => {
  const h = cube();
  const shifted = x => computeConvexHull(corners.flatMap(([a, b, c]) => [a + x, b, c]));
  assert.equal(hullPairIntersects(h, shifted(0.9)), true);
  assert.equal(hullPairIntersects(h, shifted(1)), false);
  assert.equal(hullPairIntersects(h, shifted(2)), false);
  const r = Math.SQRT1_2, v = [r, 0.5, 0.5], w = [0, -r, r], s = cross(w, v);
  const basis = [v, s.map((x, i) => r * (x + w[i])), w.map((x, i) => r * (x - s[i]))];
  const rods = corners.map(([x, y, z]) => [(x - 0.5) * 10, (y - 0.5) * 0.2, (z - 0.5) * 0.2]);
  const a = computeConvexHull(rods.flat());
  const bar = gap => computeConvexHull(rods.flatMap(p => w.map((k, j) => gap * k + p.reduce((sum, x, i) => sum + x * basis[i][j], 0))));
  const b = bar(0.3);
  for (const n of [...planes(a), ...planes(b)].map(f => f.slice(0, 3))) {
    const u = points(a).map(p => dot(n, p)), v = points(b).map(p => dot(n, p));
    assert.ok(Math.min(Math.max(...u), Math.max(...v)) > Math.max(Math.min(...u), Math.min(...v)));
  }
  assert.equal(hullPairIntersects(a, b), false);
  assert.equal(hullPairIntersects(b, a), false);
  assert.equal(hullPairIntersects(a, bar(0.27)), true);
});

test('倾斜矩形的面积加权主轴有固定符号，平行方向只收录一次', () => {
  const c = Math.sqrt(3) / 2, s = 0.5;
  const xy = [[-3, -1], [3, -1], [3, 1], [-3, 1], [0, 0]];
  const mesh = { verts: Float64Array.from(xy.flatMap(([x, y]) => [c * x - s * y, s * x + c * y, 0])),
    tris: Uint32Array.of(0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4) };
  const axes = candidateAxes(mesh);
  assert.equal(axes.length, 5);
  for (const v of [[c, s, 0], [-s, c, 0]]) assert.ok(axes.some(n => Math.abs(dot(n, v) - 1) < 1e-12));
});

test('平面裁剪保持面积、半空间和逐面的部件及材质', () => {
  const mesh = cube();
  mesh.triPart = Uint16Array.from(mesh.tris.filter((_, i) => i % 3 === 0), (_, i) => i);
  mesh.triMat = mesh.triPart.map(i => i + 10);
  mesh.partNames = Array.from(mesh.triPart, i => 'piece' + i);
  for (const [normal, d] of [[[1, 0.5, -0.25], 0.6], [[1, 0, 0], 1]]) {
    const { front, back } = splitTrisByPlane(mesh, normal, d);
    close(measures(front).area + measures(back).area, 6);
    const labels = new Set();
    for (const [piece, sign] of [[front, 1], [back, -1]]) {
      for (const p of points(piece)) assert.ok(sign * (dot(normal, p) - d) >= -1e-12);
      assert.deepEqual(piece.partNames, mesh.partNames);
      assert.equal(piece.triPart.length, piece.tris.length / 3);
      for (let i = 0; i < piece.triPart.length; i++) {
        labels.add(piece.triPart[i]);
        assert.equal(piece.triMat[i], piece.triPart[i] + 10);
      }
    }
    assert.deepEqual([...labels].sort((a, b) => a - b), Array.from(mesh.triPart));
  }
});

function elbow() {
  const xy = [[0, 0], [4, 0], [4, 1], [1, 1], [1, 4], [0, 4]];
  const verts = Float64Array.from([0, 1].flatMap(z => xy.flatMap(([x, y]) => [x, y, z])));
  const tris = [];
  for (const [a, b, c] of [[0, 1, 2], [0, 2, 3], [0, 3, 5], [3, 4, 5]]) tris.push(a, c, b, a + 6, b + 6, c + 6);
  for (let a = 0; a < 6; a++) {
    const b = (a + 1) % 6;
    tris.push(a, b, b + 6, a, b + 6, a + 6);
  }
  return { verts, tris: Uint32Array.from(tris) };
}

test('闭合直角体的最佳二分与单包体积，凸件停止切分', () => {
  const mesh = elbow();
  closed(mesh);
  close(measures(mesh).volume, 7);
  const single = decomposeConvexHulls(mesh, { maxHulls: 1 });
  assert.deepEqual(single.names, ['UCX_mesh_01']);
  assert.ok(single.concavity > 0.2);
  close(single.hullVolume, 11.5);
  const pair = decomposeConvexHulls(mesh, { maxHulls: 2 });
  assert.deepEqual(pair.names, ['UCX_mesh_01', 'UCX_mesh_02']);
  assert.ok(pair.concavity < 0.02);
  close(pair.hullVolume, 7);
  for (const h of pair.hulls) closed(h);
  assert.deepEqual(decomposeConvexHulls(mesh, { maxHulls: 2 }), pair);
  assert.deepEqual(decomposeConvexHullsPerPart(mesh, { maxHulls: 2 }), pair);
  assert.equal(decomposeConvexHulls(cube()).hulls.length, 1);
});

test('开放网格用整件凸包归一凹度；各部件至少一包，余量按体积分', () => {
  const h = cube();
  const open = { ...h, tris: h.tris.slice(0, -3) };
  const single = decomposeConvexHulls(open, { maxHulls: 1 });
  close(single.concavity, (single.hullVolume - Math.abs(measures(open).volume)) / single.hullVolume);
  const a = elbow();
  const b = a.verts.map((v, i) => 2 * v + (i % 3 === 0 ? 10 : 0));
  const mesh = { verts: Float64Array.of(...a.verts, ...b), tris: Uint32Array.of(...a.tris, ...a.tris.map(i => i + a.verts.length / 3)),
    triPart: Uint16Array.from({ length: 2 * a.tris.length / 3 }, (_, i) => Number(i >= a.tris.length / 3)), partNames: ['small', 'large'] };
  const result = decomposeConvexHullsPerPart(mesh, { maxHulls: 3 });
  assert.deepEqual(result.names, ['UCX_small_01', 'UCX_large_01', 'UCX_large_02']);
  close(result.hullVolume, 11.5 + 8 * 7);
  close(result.concavity, (result.hullVolume - 63) / 63);
  assert.deepEqual(decomposeConvexHullsPerPart(mesh, { maxHulls: 1 }).names, ['UCX_small_01', 'UCX_large_01']);
});
