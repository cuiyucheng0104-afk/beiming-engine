import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mulberry } from '../../engine/core/math.js';
import {
  makeMesh, fromGeometry, toGeometry, mergeMeshes, meshBounds, buildAdjacency, meshStats, hashMesh,
  buildBvh, raycast, occluded, closestPtOnTri, closestPoint, selfIntersectingTris, countSelfIntersections,
} from '../../engine/form/bvh.js';

function cube(open = false) {
  const verts = [0,0,0, 1,0,0, 1,1,0, 0,1,0, 0,0,1, 1,0,1, 1,1,1, 0,1,1];
  const tris = [0,2,1, 0,3,2, 4,5,6, 4,6,7, 0,4,7, 0,7,3, 1,2,6, 1,6,5, 0,1,5, 0,5,4, 3,7,6, 3,6,2];
  return makeMesh({ verts, tris: open ? tris.slice(0, -6) : tris });
}

function translate(mesh, d) {
  return makeMesh({ ...mesh, verts: mesh.verts.map((x, i) => x + d[i % 3]) });
}

function torus(rows, cols) {
  const verts = [], tris = [];
  for (let i = 0; i < rows; i++) {
    const u = 2 * Math.PI * i / rows;
    for (let j = 0; j < cols; j++) {
      const v = 2 * Math.PI * j / cols, r = 2 + Math.cos(v) / 2;
      verts.push(r * Math.cos(u), Math.sin(v) / 2, r * Math.sin(u));
      const a = i * cols + j, b = i * cols + (j + 1) % cols;
      const c = (i + 1) % rows * cols + j, d = (i + 1) % rows * cols + (j + 1) % cols;
      tris.push(a, b, c, b, d, c);
    }
  }
  return makeMesh({ verts, tris });
}

function sphere(levels) {
  const points = [[1,0,0], [0,0,1], [-1,0,0], [0,0,-1], [0,1,0], [0,-1,0]];
  let faces = [];
  for (let i = 0; i < 4; i++) faces.push([i, (i + 1) % 4, 4], [(i + 1) % 4, i, 5]);
  for (let level = 0; level < levels; level++) {
    const n = points.length, mids = new Map();
    function middle(a, b) {
      const key = Math.min(a, b) * n + Math.max(a, b);
      if (mids.has(key)) return mids.get(key);
      const p = points[a].map((x, k) => x + points[b][k]), len = Math.hypot(...p);
      const i = points.push(p.map(x => x / len)) - 1;
      mids.set(key, i);
      return i;
    }
    faces = faces.flatMap(([a, b, c]) => {
      const x = middle(a, b), y = middle(b, c), z = middle(c, a);
      return [[a,x,z], [b,y,x], [c,z,y], [x,y,z]];
    });
  }
  return makeMesh({ verts: points.flat(), tris: faces.flat() });
}

const single = () => makeMesh({ verts: [0,0,0, 1,0,0, 0,1,0], tris: [0,1,2] });
const add = (a, b) => a.map((v, k) => v + b[k]);
const sub = (a, b) => a.map((v, k) => v - b[k]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

test('网格类型、长度、有限数与索引在转换前后均受校验', () => {
  const mesh = single();
  assert.ok(mesh.verts instanceof Float64Array && mesh.tris instanceof Uint32Array);
  assert.equal(makeMesh(mesh).verts, mesh.verts);
  assert.equal(makeMesh(mesh).tris, mesh.tris);
  for (const [key, bad] of [['verts', [0, 1]], ['verts', [NaN, 0, 0]], ['tris', [0,1,3]],
    ['tris', [-1,0,1]], ['tris', [0,1,1.5]], ['tris', [0,1,2 ** 32]], ['tris', [1,0]],
    ['uvs', []], ['colors', Array(9).fill(1e100)], ['triMat', [65536]], ['triPart', [Infinity]],
    ['partNames', [undefined]]]) {
    assert.throws(() => makeMesh({ ...mesh, [key]: bad }), e =>
      (e instanceof TypeError || e instanceof RangeError) && e.message.includes(key));
  }
  assert.throws(() => makeMesh({}), /verts/);
  assert.throws(() => makeMesh({ verts: [] }), /tris/);
});

test('读几何属性、材质与部件，拼接索引及共有通道', () => {
  const attrs = { position: { array: single().verts }, uv: { array: [0,0, 1,0, 0,1] },
    color: { array: [1,0,0,1, 0,1,0,1, 0,0,1,1], itemSize: 4 } };
  const m = fromGeometry({ attributes: attrs }, { part: 0, mat: 6, partName: '壳' });
  assert.deepEqual(m.colors, new Float32Array([1,0,0, 0,1,0, 0,0,1]));
  assert.deepEqual(m.uvs, Float32Array.from(attrs.uv.array));
  assert.deepEqual(m.tris, new Uint32Array([0,1,2]));
  assert.deepEqual(m.triPart, new Uint16Array([0]));
  assert.deepEqual(m.triMat, new Uint16Array([6]));
  assert.equal(fromGeometry({ attributes: attrs }, { part: 3, partName: '柄' }).partNames[3], '柄');
  const both = mergeMeshes([m, m], { partNames: ['上', '下'] });
  assert.deepEqual(both.partNames, ['上', '下']);
  assert.deepEqual(both.triPart, new Uint16Array([0, 1]));
  assert.deepEqual(both.triMat, new Uint16Array([6, 6]));
  assert.deepEqual(both.colors, Float32Array.from([...m.colors, ...m.colors]));
  assert.deepEqual(both.uvs, Float32Array.from([...m.uvs, ...m.uvs]));
  assert.deepEqual(both.tris, new Uint32Array([0,1,2, 3,4,5]));
  const mixed = mergeMeshes([m, single()]);
  assert.deepEqual(mixed.partNames, ['壳', 'part1']);
  for (const field of ['uvs', 'colors', 'triMat']) assert.ok(!(field in mixed));
});

test('缓冲几何往返保持属性和单精度位置', async () => {
  const library = await import('three');
  const m = makeMesh({ ...translate(single(), [Math.PI, -1 / 3, 1e-10]),
    uvs: [0,0, 1,0, 0,1], colors: Array(9).fill(0.25) });
  const geo = toGeometry(m, library);
  assert.ok(geo instanceof library.BufferGeometry);
  assert.ok(geo.attributes.position.array instanceof Float32Array);
  assert.ok(geo.index.array instanceof Uint32Array);
  const back = fromGeometry(geo);
  assert.deepEqual(back.verts, m.verts.map(Math.fround));
  for (const key of ['tris', 'uvs', 'colors']) assert.deepEqual(back[key], m[key]);
});

test('交错布局的位置与贴图坐标、归一化整数的颜色按换算后的值读出', async () => {
  const { BufferGeometry, BufferAttribute, InterleavedBuffer, InterleavedBufferAttribute } = await import('three');
  // 每个顶点五个数：位置 xyz 后面跟着贴图坐标 uv。
  const packed = new InterleavedBuffer(new Float32Array([0,0,0, 0,0,  2,0,0, 1,0,  0,3,0, 0,1,  0,0,4, 0.5,0.5]), 5);
  const geo = new BufferGeometry();
  geo.setAttribute('position', new InterleavedBufferAttribute(packed, 3, 0));
  geo.setAttribute('uv', new InterleavedBufferAttribute(packed, 2, 3));
  geo.setAttribute('color', new BufferAttribute(new Uint8Array([255,0,0,255, 0,255,0,255, 0,0,255,255, 51,102,204,0]), 4, true));
  geo.setIndex([0,2,1, 0,1,3]);
  const m = fromGeometry(geo);
  assert.deepEqual(m.verts, new Float64Array([0,0,0, 2,0,0, 0,3,0, 0,0,4]));
  assert.deepEqual(m.uvs, new Float32Array([0,0, 1,0, 0,1, 0.5,0.5]));
  assert.deepEqual(m.colors, new Float32Array([1,0,0, 0,1,0, 0,0,1, 0.2,0.4,0.8]));
  assert.deepEqual(m.tris, new Uint32Array([0,2,1, 0,1,3]));
  // 归一化的短整数位置（量化过的模型）同样换算成浮点。
  const quantized = new BufferGeometry();
  quantized.setAttribute('position', new BufferAttribute(new Int16Array([0,0,0, 32767,0,0, 0,-32767,0]), 3, true));
  assert.deepEqual(fromGeometry(quantized).verts, new Float64Array([0,0,0, 1,0,0, 0,-1,0]));
});

test('盒子面积、体积、水密性以及按最小面号排列的边连通块', () => {
  const c = cube(), s = meshStats(c), adj = buildAdjacency(c);
  assert.deepEqual(s, { nVerts: 8, nTris: 12, area: 6, volume: 1, bounds: meshBounds(c),
    boundaryEdges: 0, nonManifoldEdges: 0, windingConflicts: 0, components: 1, watertight: true });
  assert.deepEqual(s.bounds, { min: [0,0,0], max: [1,1,1], center: [.5,.5,.5], size: [1,1,1], diag: Math.sqrt(3) });
  assert.equal(adj.edgeCount, 18);
  for (let h = 0; h < adj.triNbr.length; h++) {
    const t = adj.triNbr[h];
    assert.ok(t >= 0 && adj.triNbr.subarray(3 * t, 3 * t + 3).includes(Math.floor(h / 3)));
  }
  assert.equal(meshStats(cube(true)).boundaryEdges, 4);
  assert.equal(meshStats(cube(true)).watertight, false);
  const two = mergeMeshes([c, translate(c, [3,0,0])]);
  assert.equal(meshStats(two).components, 2);
  assert.deepEqual(buildAdjacency(two).triComp, new Uint32Array(24).fill(1, 12));
  [c.tris[0], c.tris[1]] = [c.tris[1], c.tris[0]];
  assert.equal(meshStats(c).windingConflicts, 3);
  assert.equal(meshStats(c).watertight, false);
});

test('三个面共享的边具有非流形标记，三个面仍然连通', () => {
  const adj = buildAdjacency(makeMesh({ verts: [0,0,0, 1,0,0, 0,1,0, 0,0,1, 0,-1,0],
    tris: [0,1,2, 1,0,3, 0,1,4] }));
  assert.equal(adj.nonManifoldEdges, 1);
  assert.equal(adj.boundaryEdges, 6);
  assert.equal(adj.windingConflicts, 0);
  assert.equal(adj.components, 1);
  assert.deepEqual(adj.triNbr, new Int32Array([-2,-1,-1, -2,-1,-1, -2,-1,-1]));
});

// 独立暴力参考：用平面方程求射线参数，用二阶内积矩阵判定投影是否在面内。
// 外部点直接比较三条线段的距离，不复用被测模块的区域划分或求交函数。
function referenceFaces(mesh) {
  return Array.from({ length: mesh.tris.length / 3 }, (_, i) => {
    const [a, b, c] = [0,1,2].map(k => {
      const start = 3 * mesh.tris[3 * i + k];
      return Array.from(mesh.verts.subarray(start, start + 3));
    });
    const e = sub(b, a), f = sub(c, a), g = sub(c, b);
    const ee = dot(e, e), ef = dot(e, f), ff = dot(f, f);
    const normal = [e[1]*f[2] - e[2]*f[1], e[2]*f[0] - e[0]*f[2], e[0]*f[1] - e[1]*f[0]];
    return { a, b, e, f, g, ee, ef, ff, gg: dot(g, g), det: ee*ff - ef*ef, normal, normSq: dot(normal, normal) };
  });
}

function projectedInside(face, x, y, z) {
  const { e, f, ee, ef, ff, det } = face;
  const de = x*e[0] + y*e[1] + z*e[2], df = x*f[0] + y*f[1] + z*f[2];
  const u = de*ff - df*ef, v = df*ee - de*ef;
  return u >= 0 && v >= 0 && u + v <= det;
}

function bruteRay(faces, p, dir) {
  let t = Infinity;
  for (const face of faces) {
    const { a, normal } = face, den = dot(normal, dir);
    if (!den) continue;
    const x = p[0] - a[0], y = p[1] - a[1], z = p[2] - a[2];
    const s = -(x*normal[0] + y*normal[1] + z*normal[2]) / den;
    if (s >= 0 && s < t && projectedInside(face, x + s*dir[0], y + s*dir[1], z + s*dir[2])) t = s;
  }
  return t;
}

function segSq(x, y, z, e, den) {
  const s = Math.max(0, Math.min(1, (x*e[0] + y*e[1] + z*e[2]) / den));
  return (x-s*e[0])**2 + (y-s*e[1])**2 + (z-s*e[2])**2;
}

function bruteDist(faces, p) {
  let sq = Infinity;
  for (const face of faces) {
    const { a, b, e, f, g, ee, ff, gg, normal, normSq } = face;
    const x = p[0] - a[0], y = p[1] - a[1], z = p[2] - a[2];
    if (projectedInside(face, x, y, z)) {
      sq = Math.min(sq, (x*normal[0] + y*normal[1] + z*normal[2])**2 / normSq);
    } else {
      sq = Math.min(sq, segSq(x,y,z,e,ee), segSq(x,y,z,f,ff), segSq(p[0]-b[0],p[1]-b[1],p[2]-b[2],g,gg));
    }
  }
  return Math.sqrt(sq);
}

function vector(r, scale) {
  return Array.from({ length: 3 }, () => (2*r() - 1) * scale);
}

test('5120 面圆环上的 2000 条射线和 2000 个最近点逐一对照暴力参考', () => {
  const mesh = torus(64, 40), bvh = buildBvh(mesh), faces = referenceFaces(mesh), r = mulberry(1701);
  let hits = 0;
  for (let i = 0; i < 2000; i++) {
    const p = vector(r, 3), dir = i % 2 ? vector(r, 2) : sub([2,0,0], p);
    const t = bruteRay(faces, p, dir), hit = raycast(bvh, p, dir);
    assert.equal(hit !== null, Number.isFinite(t));
    if (hit) { hits++; assert.ok(Math.abs(hit.t - t) < 1e-9 * Math.abs(t)); }
    assert.equal(occluded(bvh, p, dir), Number.isFinite(t));
    const tMax = r();
    assert.equal(occluded(bvh, p, dir, { tMax }), t <= tMax);
    const query = vector(r, 3), dist = bruteDist(faces, query);
    const nearest = closestPoint(bvh, query);
    assert.ok(Math.abs(nearest.dist - dist) < 1e-9 * dist);
    assert.ok(Math.abs(Math.hypot(...sub(query, nearest.point)) - dist) < 1e-9 * dist);
  }
  assert.ok(hits > 0 && hits < 2000);
});

test('平移五万米后，两种节点坐标模式都与原始查询一致', () => {
  const mesh = torus(24, 16), d = [50000,-30000,12000], moved = translate(mesh, d);
  const base = buildBvh(mesh), trees = [true, false].map(originShift => buildBvh(moved, { originShift }));
  assert.deepEqual(trees[0].shift, meshBounds(moved).center);
  assert.deepEqual(trees[1].shift, [0,0,0]);
  const r = mulberry(902);
  for (let i = 0; i < 200; i++) {
    const p = vector(r, 3), dir = i % 2 ? vector(r, 1) : sub([2,0,0], p), q = add(p, d);
    const hit = raycast(base, p, dir), nearest = closestPoint(base, p);
    for (const tree of trees) {
      const movedHit = raycast(tree, q, dir);
      assert.equal(Boolean(hit), Boolean(movedHit));
      if (hit) assert.ok(Math.abs(hit.t - movedHit.t) < 1e-7);
      assert.ok(Math.abs(nearest.dist - closestPoint(tree, q).dist) < 1e-7);
    }
  }
});

test('干净细分球、面贴面和穿插盒子的成对统计、部件与截断', () => {
  const clean = buildBvh(sphere(3));
  assert.deepEqual(countSelfIntersections(clean), { total: 0, within: 0, cross: 0 });
  const c = cube();
  for (const offset of [[1,0,0], [1,1,0], [1,1,1]]) {
    const touching = buildBvh(mergeMeshes([c, translate(c, offset)]));
    assert.equal(selfIntersectingTris(touching).pairs.length, 0);
  }
  const mesh = mergeMeshes([c, translate(c, [.31,.43,.57])]);
  const tree = buildBvh(mesh), result = selfIntersectingTris(tree);
  assert.equal(result.within, 0);
  assert.ok(result.cross > 0);
  assert.equal(result.pairs.length, 2 * result.cross);
  assert.equal(result.truncated, false);
  const flags = new Uint8Array(24);
  let prev = -1;
  for (let k = 0; k < result.pairs.length; k += 2) {
    const i = result.pairs[k], j = result.pairs[k + 1];
    assert.ok(i < 12 && j >= 12 && j < 24 && 24*i + j > prev);
    prev = 24*i + j;
    flags[i] = flags[j] = 1;
  }
  assert.deepEqual(result.flags, flags);
  assert.deepEqual(countSelfIntersections(tree), { total: result.cross, within: 0, cross: result.cross });
  for (const maxPairs of [0, 1, result.cross]) {
    const limited = selfIntersectingTris(tree, { maxPairs });
    assert.equal(limited.truncated, maxPairs < result.cross);
    assert.deepEqual(limited.pairs, result.pairs.slice(0, 2 * maxPairs));
    assert.equal(limited.cross, maxPairs);
  }
  const onePart = buildBvh(makeMesh({ verts: mesh.verts, tris: mesh.tris }));
  assert.deepEqual(countSelfIntersections(onePart), { total: result.cross, within: result.cross, cross: 0 });
  assert.deepEqual(selfIntersectingTris(onePart).pairs, result.pairs);
});

test('交线长度按空间距离计，共面、共顶点号与仅落在边上的交线不计', () => {
  const verts = [0,0,0, 2,0,0, 0,2,0, .5,.25,-1, .5,.25,1, .5,1.25,0];
  const mesh = makeMesh({ verts, tris: [0,1,2, 3,4,5] });
  const bvh = buildBvh(mesh), diag = bvh.bounds.diag;
  assert.deepEqual(selfIntersectingTris(bvh, { eps: .99 / diag }).pairs, new Uint32Array([0,1]));
  assert.equal(countSelfIntersections(bvh, { eps: 1.01 / diag }).total, 0);
  for (const other of [
    [.5,.25,0, .75,.25,0, .5,.5,0],
    [.5,.25,0, .5,1.25,0, .5,.25,1],
    [.5,.25,0, .5,1.25,1, .5,.25,1],
  ]) {
    const tree = buildBvh(makeMesh({ verts: [...verts.slice(0, 9), ...other], tris: mesh.tris }));
    assert.equal(countSelfIntersections(tree, { eps: 0 }).total, 0);
  }
  const shared = buildBvh(makeMesh({ verts, tris: [0,1,2, 0,3,4] }));
  assert.equal(countSelfIntersections(shared).total, 0);
});

test('摘要使用通道视图的原始字节并区分可选通道', () => {
  const m = single(), copy = makeMesh({ verts: [...m.verts], tris: [...m.tris] }), hash = hashMesh(m);
  assert.match(hash, /^[0-9a-f]{16}$/);
  assert.equal(hash, hashMesh(copy));
  const padded = new Float64Array(m.verts.length + 2).fill(123);
  padded.set(m.verts, 1);
  assert.equal(hashMesh({ ...m, verts: padded.subarray(1, -1) }), hash);
  copy.verts[0] += .01;
  assert.notEqual(hashMesh(copy), hash);
  const different = [m, { ...m, triMat: [0] }, { ...m, triPart: [0] }, { ...m, partNames: [] },
    { ...m, partNames: ['壳'] }, { ...m, colors: Array(9).fill(0) }, { ...m, uvs: Array(6).fill(0) }];
  assert.equal(new Set(different.map(v => hashMesh(makeMesh(v)))).size, different.length);
});

test('两万面四叉层次的数组确定、叶容量受限且每个盒子包住子树', () => {
  const source = readFileSync(new URL('../../engine/form/bvh.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from\s*['"]three['"]/);
  const mesh = translate(torus(100, 100), [50000,-30000,12000]), b = buildBvh(mesh), repeat = buildBvh(mesh);
  assert.equal(b.mesh, mesh);
  assert.ok(b.nodeCount < 20000 * .65);
  assert.ok(b._childCount.includes(4));
  for (const key of ['triOrder', ...Object.keys(b).filter(k => k.startsWith('_'))]) {
    assert.ok(ArrayBuffer.isView(b[key]));
    assert.deepEqual(Buffer.from(b[key].buffer, b[key].byteOffset, b[key].byteLength),
      Buffer.from(repeat[key].buffer, repeat[key].byteOffset, repeat[key].byteLength));
  }
  assert.deepEqual(b.triOrder.slice().sort(), Uint32Array.from({ length: 20000 }, (_, i) => i));
  function check(node) {
    const f = b._first[node], children = b._childCount[node], n = b._leafSize[node];
    if (children) {
      assert.ok(children >= 2 && children <= 4);
      for (let j = f; j < f + children; j++) {
        for (let k = 0; k < 3; k++) {
          assert.ok(b._boxes[6*j + k] >= b._boxes[6*node + k]);
          assert.ok(b._boxes[6*j + k + 3] <= b._boxes[6*node + k + 3]);
        }
        check(j);
      }
    } else {
      assert.ok(n >= 1 && n <= 4);
      for (let j = f; j < f + n; j++) {
        for (let corner = 0; corner < 3; corner++) {
          const start = 3 * mesh.tris[3*b.triOrder[j] + corner];
          for (let k = 0; k < 3; k++) {
            const x = mesh.verts[start + k];
            assert.ok(b._boxes[6*node + k] + b.shift[k] <= x && x <= b._boxes[6*node + k + 3] + b.shift[k]);
          }
        }
      }
    }
  }
  check(0);
});

test('空网格和无面的顶点集都可建树，范围外返回空结果', () => {
  for (const verts of [[], [5,6,7]]) {
    const mesh = makeMesh({ verts, tris: [] }), b = buildBvh(mesh);
    assert.equal(b.nodeCount, 0);
    assert.equal(meshStats(mesh).watertight, false);
    assert.equal(meshStats(mesh).components, 0);
    assert.deepEqual(meshBounds(mesh).center, verts.length ? verts : [0,0,0]);
    assert.equal(meshBounds(mesh).diag, 0);
    assert.equal(raycast(b, [0,0,0], [1,0,0]), null);
    assert.equal(occluded(b, [0,0,0], [1,0,0]), false);
    assert.equal(closestPoint(b, [0,0,0]), null);
    assert.deepEqual(selfIntersectingTris(b), { pairs: new Uint32Array(), within: 0, cross: 0,
      flags: new Uint8Array(), truncated: false });
  }
});

test('单面正反向、非单位方向、闭区间和等距时的面号', () => {
  const mesh = single(), b = buildBvh(mesh);
  assert.equal(b.nodeCount, 1);
  const p = [.25,.25,1], forward = [0,0,-2], reverse = [0,0,2];
  assert.deepEqual(raycast(b, p, forward, { tMin: .5, tMax: .5, backfaces: false }),
    { tri: 0, t: .5, u: .25, v: .25, backface: false });
  assert.equal(raycast(b, [.25,.25,-1], reverse).backface, true);
  assert.equal(raycast(b, [.25,.25,-1], reverse, { backfaces: false }), null);
  assert.equal(raycast(b, p, forward, { tMin: .51 }), null);
  assert.equal(raycast(b, p, [0,0,0]), null);
  assert.equal(occluded(b, p, forward, { tMax: .49 }), false);
  assert.equal(occluded(b, p, forward, { tMin: .5, tMax: .5 }), true);
  assert.deepEqual(closestPoint(b, p, { maxDist: 1 }), { dist: 1, point: [.25,.25,0], tri: 0, bary: [.5,.25,.25] });
  assert.equal(closestPoint(b, p, { maxDist: .9 }), null);
  const duplicates = buildBvh(makeMesh({ verts: mesh.verts, tris: Array.from({ length: 60 }, (_, i) => i % 3) }),
    { bins: 2, maxLeaf: 1 });
  assert.equal(raycast(duplicates, p, forward).tri, 0);
  assert.equal(closestPoint(duplicates, p).tri, 0);
  assert.ok(duplicates._leafSize.every(n => n <= 1));
});

test('最近点覆盖三个顶点、三条边、面内以及退化的线段和点', () => {
  const a = [0,0,0], b = [1,0,0], c = [0,1,0], out = new Float64Array(3);
  for (const [query, point] of [
    [[-1,-1,1], a], [[2,-1,1], b], [[-1,2,1], c], [[.5,-1,1], [.5,0,0]],
    [[-1,.5,1], [0,.5,0]], [[1,1,1], [.5,.5,0]], [[.25,.25,1], [.25,.25,0]],
  ]) {
    assert.equal(closestPtOnTri(query, a, b, c, out), out);
    assert.deepEqual([...out], point);
  }
  assert.deepEqual(closestPtOnTri([.5,1,0], a, b, [2,0,0]), [.5,0,0]);
  assert.deepEqual(closestPtOnTri([1,2,3], b, b, b), b);
});

test('闭球半径可复用返回距离，零半径可命中三角形表面', () => {
  const b = buildBvh(single()), p = [2,3,4], nearest = closestPoint(b, p);
  assert.deepEqual(closestPoint(b, p, { maxDist: nearest.dist }), nearest);
  for (const q of [[.3,.2,0], [.17,0,0], [0,.31,0], [0,1,0]]) {
    const hit = closestPoint(b, q, { maxDist: 0 });
    assert.deepEqual(hit.point, q);
    assert.equal(hit.dist, 0);
  }
  const distant = raycast(b, [1e16,1e16,1e16], [-1,-1,-1]);
  assert.equal(distant.t, 1e16);
  assert.equal(Math.abs(distant.u) + Math.abs(distant.v), 0);
});
