import test from 'node:test';
import assert from 'node:assert/strict';
import { hashMesh, makeMesh } from '../../engine/form/bvh.js';
import { crossField } from '../../engine/form/retopo.js';

const DEG = Math.PI / 180;
const triple = (array, i) => [array[3 * i], array[3 * i + 1], array[3 * i + 2]];
const sub = (a, b) => a.map((x, i) => x - b[i]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = a => { const size = Math.hypot(...a); return size ? a.map(x => x / size) : a; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function splitCell(tris, a, b, c, d, parity) {
  if (parity % 2 === 0) tris.push(a, b, c, a, c, d);
  else tris.push(a, b, d, b, c, d);
}

function plane(n, rotDeg = 0) {
  const verts = [], tris = [], cos = Math.cos(rotDeg * DEG), sin = Math.sin(rotDeg * DEG);
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
    const x = i / n - 0.5, z = j / n - 0.5;
    verts.push(cos * x + sin * z, 0, -sin * x + cos * z);
  }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = j * (n + 1) + i, b = a + 1, d = a + n + 1, c = d + 1;
    if ((i + j) % 2 === 0) tris.push(a, d, c, a, c, b);
    else tris.push(a, d, b, b, d, c);
  }
  return makeMesh({ verts, tris });
}

function cylinder(seg = 24, rings = 8, r = 0.5, h = 2) {
  const verts = [], tris = [];
  for (let j = 0; j <= rings; j++) for (let i = 0; i < seg; i++) {
    const phi = 2 * Math.PI * i / seg;
    verts.push(r * Math.cos(phi), h * j / rings - h / 2, -r * Math.sin(phi));
  }
  for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) {
    const a = j * seg + i, b = j * seg + (i + 1) % seg;
    splitCell(tris, a, b, b + seg, a + seg, i + j);
  }
  return makeMesh({ verts, tris });
}

function torus(nu = 48, nv = 24, R = 1, r = 0.35) {
  const verts = [], tris = [];
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const u = 2 * Math.PI * i / nu, v = 2 * Math.PI * j / nv, rho = R + r * Math.cos(v);
    verts.push(rho * Math.cos(u), r * Math.sin(v), -rho * Math.sin(u));
    const row = j * nu, next = ((j + 1) % nv) * nu, right = (i + 1) % nu;
    splitCell(tris, row + i, row + right, next + right, next + i, i + j);
  }
  return makeMesh({ verts, tris });
}

function icosphere(level) {
  const t = (1 + Math.sqrt(5)) / 2;
  const points = [[-1,t,0], [1,t,0], [-1,-t,0], [1,-t,0], [0,-1,t], [0,1,t],
    [0,-1,-t], [0,1,-t], [t,0,-1], [t,0,1], [-t,0,-1], [-t,0,1]].map(unit);
  let faces = [[0,11,5], [0,5,1], [0,1,7], [0,7,10], [0,10,11], [1,5,9], [5,11,4], [11,10,2], [10,7,6], [7,1,8],
    [3,9,4], [3,4,2], [3,2,6], [3,6,8], [3,8,9], [4,9,5], [2,4,11], [6,2,10], [8,6,7], [9,8,1]];
  for (let step = 0; step < level; step++) {
    const shared = new Map(), next = [];
    function midpoint(a, b) {
      const key = Math.min(a, b) + '/' + Math.max(a, b);
      if (!shared.has(key)) {
        shared.set(key, points.length);
        points.push(unit(points[a].map((x, k) => x + points[b][k])));
      }
      return shared.get(key);
    }
    for (const [a, b, c] of faces) {
      const ab = midpoint(a, b), bc = midpoint(b, c), ca = midpoint(c, a);
      next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    faces = next;
  }
  return makeMesh({ verts: points.flat(), tris: faces.flat() });
}

function voxels(cells, n) {
  const verts = [], tris = [], shared = new Map(), occupied = new Set(cells.map(c => c.join('/')));
  function vertex(q) {
    const key = q.join('/');
    if (!shared.has(key)) {
      shared.set(key, verts.length / 3);
      verts.push(...q.map(x => x / n));
    }
    return shared.get(key);
  }
  for (const cell of cells) for (let axis = 0; axis < 3; axis++) for (const sign of [-1, 1]) {
    const neighbor = [...cell];
    neighbor[axis] += sign;
    if (occupied.has(neighbor.join('/'))) continue;
    const u = (axis + 1) % 3, w = (axis + 2) % 3, origin = cell.map(x => x * n);
    if (sign > 0) origin[axis] += n;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const [a, b, c, d] = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([di, dj]) => {
        const q = [...origin];
        q[u] += i + di;
        q[w] += j + dj;
        return vertex(q);
      });
      if (sign > 0) splitCell(tris, a, b, c, d, i + j);
      else splitCell(tris, a, d, c, b, i + j);
    }
  }
  return makeMesh({ verts, tris });
}

function bent() {
  const mesh = plane(8);
  for (let h = 0; h < mesh.verts.length; h += 3) {
    const x = mesh.verts[h];
    if (x <= 0) continue;
    mesh.verts[h] = x * Math.cos(20 * DEG);
    mesh.verts[h + 1] = x * Math.sin(20 * DEG);
  }
  return mesh;
}

function facePoints(mesh, t) {
  return triple(mesh.tris, t).map(v => triple(mesh.verts, v));
}

function faceNormal([a, b, c]) {
  return unit(cross(sub(b, a), sub(c, a)));
}

function checkedField(mesh, options) {
  const hash = hashMesh(mesh), result = crossField(mesh, options);
  assert.equal(hashMesh(mesh), hash);
  const repeat = crossField(mesh, options);
  assert.equal(hashMesh(mesh), hash);
  const { dirs, locked, meanDevDeg } = result;
  assert.deepEqual(Object.keys(result).sort(), ['dirs', 'locked', 'meanDevDeg']);
  assert.ok(dirs instanceof Float64Array && locked instanceof Uint8Array);
  assert.equal(dirs.length, mesh.tris.length);
  assert.equal(locked.length, mesh.tris.length / 3);
  assert.notEqual(dirs.buffer, repeat.dirs.buffer);
  assert.notEqual(locked.buffer, repeat.locked.buffer);
  assert.ok(dirs.every((x, i) => Object.is(x, repeat.dirs[i])));
  assert.deepEqual(locked, repeat.locked);
  assert.equal(meanDevDeg, repeat.meanDevDeg);
  assert.ok(meanDevDeg >= 0 && meanDevDeg <= 45);
  for (let t = 0; t < locked.length; t++) {
    const u = triple(dirs, t), n = faceNormal(facePoints(mesh, t));
    assert.ok(Math.abs(Math.hypot(...u) - 1) <= 1e-12);
    assert.ok(Math.abs(dot(u, n)) <= 1e-12);
  }
  return result;
}

const lockCount = field => field.locked.filter(x => x === 1).length;
const report = (t, field, metrics = {}) => t.diagnostic(JSON.stringify({
  ...metrics, locked: lockCount(field), meanDevDeg: field.meanDevDeg,
}));

function deviations(mesh, field, reference) {
  let max = 0, sum = 0;
  for (let t = 0; t < field.locked.length; t++) {
    const points = facePoints(mesh, t), n = faceNormal(points), a = reference(points, n);
    const height = dot(a, n), tangent = unit(a.map((x, k) => x - height * n[k]));
    const x = Math.abs(dot(triple(field.dirs, t), tangent)), y = Math.sqrt(Math.max(0, 1 - x * x));
    const dev = Math.min(Math.acos(Math.min(1, x)), Math.acos(Math.min(1, y))) / DEG;
    max = Math.max(max, dev);
    sum += dev;
  }
  return { max, mean: sum / field.locked.length };
}

test('旋转平面的开口方向传播至所有面，零轮平滑也对齐', t => {
  const mesh = plane(12, 30), reference = () => [Math.cos(30 * DEG), 0, -Math.sin(30 * DEG)];
  for (const options of [{ iters: 0 }, undefined]) {
    const f = checkedField(mesh, options), dev = deviations(mesh, f, reference);
    assert.ok(dev.max <= 1e-3);
    assert.equal(lockCount(f), 48);
    assert.ok(f.meanDevDeg < 1e-3);
    report(t, f, { iters: options?.iters ?? 8, ...dev });
  }
});

test('开口圆柱的十字沿轴线和圆周', t => {
  const mesh = cylinder(), f = checkedField(mesh), dev = deviations(mesh, f, () => [0, 1, 0]);
  assert.ok(dev.max <= 1e-3);
  assert.equal(lockCount(f), 48);
  report(t, f, dev);
});

test('闭合圆环没有锁定面，十字沿主曲率方向', t => {
  const mesh = torus(), f = checkedField(mesh);
  const dev = deviations(mesh, f, ([a, b, c]) => unit([-(a[2] + b[2] + c[2]) / 3, 0, (a[0] + b[0] + c[0]) / 3]));
  assert.ok(dev.max <= 1 && dev.mean <= 0.5);
  assert.ok(f.locked.every(x => x === 0));
  report(t, f, dev);
});

test('立方体每个锁定面的方向平行于该面的一条棱', t => {
  const mesh = voxels([[0, 0, 0]], 4), f = checkedField(mesh);
  assert.equal(lockCount(f), 96);
  assert.ok(f.meanDevDeg <= 1e-9);
  for (let i = 0; i < f.locked.length; i++) {
    if (!f.locked[i]) continue;
    const points = facePoints(mesh, i), u = triple(f.dirs, i);
    assert.ok(u.some(x => Math.abs(x) >= 1 - 1e-12));
    assert.ok(points.some((a, j) => {
      const b = points[(j + 1) % 3];
      const boundaryPlanes = a.filter((x, k) => (x === 0 || x === 1) && x === b[k]).length;
      return boundaryPlanes === 2 && Math.abs(dot(u, unit(sub(b, a)))) >= 1 - 1e-12;
    }));
  }
  const dev = deviations(mesh, f, (_, n) => n[0] ? [0, 0, 1] : [1, 0, 0]);
  report(t, f, dev);
});

test('折痕角决定折线上十六个面的锁定状态', t => {
  const mesh = bent(), alongFold = [];
  for (let i = 0; i < mesh.tris.length / 3; i++) {
    const points = facePoints(mesh, i);
    if (points.some((p, j) => p[0] === 0 && points[(j + 1) % 3][0] === 0)) alongFold.push(i);
  }
  assert.equal(alongFold.length, 16);
  for (const creaseDeg of [30, 10]) {
    const f = checkedField(mesh, { creaseDeg }), sharp = creaseDeg === 10;
    assert.equal(lockCount(f), sharp ? 48 : 32);
    for (const i of alongFold) {
      assert.equal(f.locked[i], sharp ? 1 : 0);
      if (sharp) assert.ok(Math.abs(f.dirs[3 * i + 2]) >= 1 - 1e-12);
    }
    report(t, f, { creaseDeg, ...deviations(mesh, f, () => [0, 0, 1]) });
  }
});

test('细分球和凹体素块的逐面方向是确定的单位切向量', t => {
  const sphere = checkedField(icosphere(3));
  const mesh = voxels([[0,0,0], [1,0,0], [0,1,0]], 3), block = checkedField(mesh);
  report(t, sphere, { shape: '球' });
  report(t, block, { shape: '凹块', ...deviations(mesh, block, (_, n) => n[0] ? [0, 0, 1] : [1, 0, 0]) });
});

test('空网格与退化面分别返回空场与最长边方向', t => {
  assert.deepEqual(checkedField(makeMesh({ verts: [], tris: [] })),
    { dirs: new Float64Array(), locked: new Uint8Array(), meanDevDeg: 0 });
  const f = checkedField(makeMesh({ verts: [0,0,0, 1,0,0, 2,0,0, 1,0,-1], tris: [0,1,2, 0,3,1, 1,3,2] }));
  assert.deepEqual([...f.locked], [2, 1, 1]);
  assert.deepEqual(triple(f.dirs, 0), [-1, 0, 0]);
  const point = checkedField(makeMesh({ verts: [1,2,3], tris: [0,0,0] }));
  assert.deepEqual([...point.locked], [2]);
  assert.deepEqual([...point.dirs], [1, 0, 0]);
  report(t, f);
});

test('材质与部件分界均锁住边两侧的面', t => {
  const base = plane(8), boundary = [];
  const labels = Uint16Array.from({ length: base.tris.length / 3 }, (_, t) => {
    const points = facePoints(base, t);
    if (points.filter(([x]) => x === 0).length === 2) boundary.push(t);
    return points.some(([x]) => x > 0) ? 1 : 0;
  });
  assert.equal(boundary.length, 16);
  for (const key of ['triMat', 'triPart']) {
    const f = checkedField(makeMesh({ ...base, [key]: labels }));
    assert.equal(lockCount(f), 48);
    for (const t of boundary) {
      assert.equal(f.locked[t], 1);
      assert.equal(Math.abs(f.dirs[3 * t + 2]), 1);
    }
    report(t, f, { channel: key, ...deviations(base, f, () => [0, 0, 1]) });
  }
});

test('同向边与非流形边各自锁定所有关联面', () => {
  const verts = [0,0,0, 4,0,0, 2,0,1, 2,0,2, 2,0,-1];
  for (const tris of [[0,1,2, 0,1,3], [0,1,2, 0,1,3, 1,0,4]]) {
    const f = checkedField(makeMesh({ verts, tris }));
    assert.ok(f.locked.every(x => x === 1));
    for (let t = 0; t < f.locked.length; t++) assert.equal(f.dirs[3 * t], t === 2 ? -1 : 1);
    assert.equal(f.meanDevDeg, 0);
  }
});

test('没有曲率种子的独立球壳从各自首面的世界轴投影起步', () => {
  const shell = icosphere(0), verts = [...shell.verts, ...shell.verts.map((x, k) => k % 3 === 0 ? x + 4 : x)];
  const faces = Array.from({ length: shell.tris.length / 3 }, (_, t) => triple(shell.tris, t));
  const first = faces.findIndex((_, t) => Math.abs(faceNormal(facePoints(shell, t))[0]) > 0.9);
  assert.ok(first > 0);
  const second = [...faces.slice(first), ...faces.slice(0, first)].flat().map(v => v + shell.verts.length / 3);
  const mesh = makeMesh({ verts, tris: [...shell.tris, ...second] }), f = checkedField(mesh, { creaseDeg: 89, iters: 0 });
  assert.ok(f.locked.every(x => x === 0));
  for (const [t, axis] of [[0, [1, 0, 0]], [faces.length, [0, 0, 1]]]) {
    const n = faceNormal(facePoints(mesh, t)), expected = unit(sub(axis, n.map(x => x * dot(axis, n))));
    assert.ok(Math.hypot(...sub(triple(f.dirs, t), expected)) <= 1e-12);
  }
});

test('曲率种子的一轮平滑与遍历面号的先后无关', () => {
  const mesh = torus(), count = mesh.tris.length / 3;
  const reversed = Uint32Array.from(mesh.tris, (_, h) => mesh.tris[3 * (count - 1 - Math.floor(h / 3)) + h % 3]);
  const forward = crossField(mesh, { iters: 1 }), backward = crossField({ ...mesh, tris: reversed }, { iters: 1 });
  for (let t = 0; t < count; t++) {
    const a = triple(forward.dirs, t), b = triple(backward.dirs, count - 1 - t);
    const cosine = Math.abs(dot(a, b));
    assert.ok(Math.min(cosine, Math.abs(1 - cosine)) <= 1e-12);
  }
});

test('折痕角与迭代次数超出范围时返回对应错误', () => {
  const mesh = plane(1);
  for (const creaseDeg of [4, 90, NaN]) assert.throws(() => crossField(mesh, { creaseDeg }),
    { name: 'RangeError', message: 'creaseDeg 必须在 5 到 89 度之间' });
  for (const iters of [-1, 65, 1.5]) assert.throws(() => crossField(mesh, { iters }),
    { name: 'RangeError', message: 'iters 必须是 0 到 64 的整数' });
});
