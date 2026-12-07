import test from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera, Vector3 } from 'three';
import { makeMesh, mergeMeshes, buildBvh, hashMesh } from '../../engine/form/bvh.js';
import { aimCamera } from '../../engine/stage/camera.js';
import { shotTable } from '../../engine/stage/film.js';
import { sampleShotViews, probeViewsCpu, orderAutoregressiveViews, computeBudgetAdvice } from '../../engine/stage/view-plan.js';

const range = (start, n) => Array.from({ length: n }, (_, i) => start+i);
const view = (position = [0, 0, 0], dir = [0, 0, -1], extras = {}) =>
  ({ position, dir, tanHalf: 1, aspect: 1, near: 0.05, far: 2000, ...extras });
const close = (a, b, eps) => assert.ok(Math.abs(a-b) < eps, `${a} 与 ${b} 的差应小于 ${eps}`);

function grid(origin, across, up, nx = 1, ny = 1) {
  const verts = [], tris = [];
  for (let y = 0; y <= ny; y++) for (let x = 0; x <= nx; x++) {
    for (let i = 0; i < 3; i++) verts.push(origin[i] + x*across[i]/nx + y*up[i]/ny);
    if (x === nx || y === ny) continue;
    const a = y*(nx+1)+x, b = a+1, c = a+nx+1;
    tris.push(a, b, c, b, c+1, c);
  }
  return makeMesh({ verts, tris });
}

function box([x, y, z], w, h, d, nx, ny, nz) {
  return mergeMeshes([
    grid([x,y,z], [w,0,0], [0,0,d], nx,nz), grid([x,y+h,z], [w,0,0], [0,0,d], nx,nz),
    grid([x,y,z], [w,0,0], [0,h,0], nx,ny), grid([x,y,z+d], [w,0,0], [0,h,0], nx,ny),
    grid([x,y,z], [0,0,d], [0,h,0], nz,ny), grid([x+w,y,z], [0,0,d], [0,h,0], nz,ny),
  ]);
}

function triangle(x = 0) {
  return makeMesh({ verts: [x,0,0, x+1,0,0, x,1,0], tris: [0,1,2] });
}

test('三角形分成九个有效格，格中心在画面内，下一面从第十八号开始', () => {
  const v = view([0.3, 0.3, 2], [0,0,-1], { tanHalf: 0.5 });
  const mesh = triangle(), opts = { cellSize: 0.25, probeSize: 64 };
  const [list] = probeViewsCpu(mesh, [v], opts);
  const k = Math.ceil(Math.sqrt(0.5)/opts.cellSize), cellCount = 2*k*k;
  assert.equal(k, 3);
  assert.equal(cellCount, 18);
  assert.equal(list.cells.length, 9);
  assert.ok(list.empty > 0 && list.empty < 1);
  assert.equal(list.patches, 1);
  assert.ok(list.largest > 0);
  assert.equal('bucket' in list, false);
  assert.ok(list.cells instanceof Uint32Array);
  assert.ok(list.clarity instanceof Float32Array);
  assert.equal(list.clarity.length, list.cells.length);
  let prev = -1;
  for (const cell of list.cells) {
    const p = cell >> 1, i = Math.floor(p/k), j = p%k, upper = cell & 1;
    assert.ok(prev < cell && cell < cellCount && i+j+upper < k);
    prev = cell;
    const offset = upper ? 2/3 : 1/3, x = (i+offset)/k, y = (j+offset)/k;
    const depth = v.position[2];
    assert.ok(Math.abs((x-v.position[0])/(depth*v.tanHalf*v.aspect)) < 1);
    assert.ok(Math.abs((y-v.position[1])/(depth*v.tanHalf)) < 1);
  }
  const [shifted] = probeViewsCpu(mergeMeshes([mesh, triangle(2)]), [{ ...v, position: [2.3,0.3,2] }], opts);
  assert.deepEqual(shifted.cells, list.cells.map(id => id + cellCount));
});

function shot(camera, update = () => {}) {
  return { scene: {}, camera, update, look() {} };
}
function applyView(cam, v) {
  aimCamera(cam, new Vector3(...v.position), v.yaw, v.pitch);
  cam.fov = v.fov; cam.aspect = v.aspect; cam.near = v.near; cam.far = v.far;
  cam.updateProjectionMatrix();
}

test('九个偏航俯仰组合从镜头采得后能还原相机视线和透视', () => {
  for (const yaw of [0, 1.2, -2.5]) for (const pitch of [0, 0.4, -1.2]) {
    const cam = new PerspectiveCamera(53, 1.6, 0.3, 50);
    aimCamera(cam, new Vector3(2,3,4), yaw, pitch, 0.3);
    const [v] = sampleShotViews(shotTable([{ in: 0, shot: shot(cam) }], { fps: 24, dur: 1 }), { samplesPerShot: 1 });
    const out = new PerspectiveCamera();
    applyView(out, v);
    const actual = new Vector3().setFromMatrixColumn(out.matrixWorld, 2).negate();
    const expected = new Vector3(-Math.sin(yaw)*Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw)*Math.cos(pitch));
    assert.ok(actual.distanceTo(new Vector3(...v.dir)) < 1e-12);
    assert.ok(actual.distanceTo(expected) < 1e-12);
    assert.ok(v.position instanceof Float64Array && v.dir instanceof Float64Array);
    assert.deepEqual([...v.position], [2,3,4]);
    close(v.fov, 2*Math.atan(v.tanHalf)*180/Math.PI, 1e-12);
    assert.deepEqual([out.aspect, out.near, out.far], [1.6, 0.3, 50]);
    if (yaw === 0 && pitch === 0) assert.ok(actual.distanceTo(new Vector3(0,0,-1)) < 1e-12);
  }
});

test('墙面清晰度随焦距和距离变化，正中射线给出最大值', () => {
  const wall = grid([-2,-2,-2], [4,0,0], [0,4,0], 16,16);
  // 奇数分辨率使三个机位都有一条严格沿光轴的射线。
  const [wide, narrow, far] = probeViewsCpu(wall, [view(), view(undefined, undefined, { tanHalf: 0.5 }), view([0,0,6])],
    { probeSize: 49 });
  const peak = list => Math.max(...list.clarity);
  assert.equal(wide.empty, 0);
  assert.equal(wide.patches, 1);
  assert.equal(wide.largest, 1);
  assert.ok(peak(wide) >= 0.49 && peak(wide) <= 0.5+1e-6);
  close(peak(narrow), peak(wide)*2, 1e-6);
  assert.ok(peak(far) >= 0.12 && peak(far) <= 0.125);
});

test('房间八个机位在共享、逐面拆开、反序编号及重复探测时逐位一致', () => {
  const room = box([-3,0,-3], 6,3,6, 12,6,12);
  const vs = room.verts, n = vs.length/3;
  const split = makeMesh({ verts: Array.from(room.tris).flatMap(i => Array.from(vs.subarray(3*i, 3*i+3))),
    tris: range(0, room.tris.length), triPart: room.triPart });
  const reverse = makeMesh({ verts: vs.map((_, i) => vs[3*(n-1-Math.floor(i/3))+i%3]),
    tris: room.tris.map(i => n-1-i), triPart: room.triPart });
  const views = range(0,8).map(i => view([0.137,1.65,0.291], [Math.sin(i*Math.PI/4),0,-Math.cos(i*Math.PI/4)]));
  const opts = { buckets: true, probeSize: 35 }, ref = probeViewsCpu(room, views, opts);
  for (const list of ref) {
    assert.ok(list.cells.length > 0 && list.patches > 0 && list.largest > 0);
    assert.equal(list.empty, 0);
    assert.ok(list.bucket instanceof Uint16Array);
  }
  for (const mesh of [split, reverse, room]) assert.deepEqual(probeViewsCpu(mesh, views, opts), ref);
});

test('上半画面是天空，下半是零号地面，封顶部件的朝下面与天空仍可区分', () => {
  const floor = grid([-100,0,-100], [200,0,0], [0,0,200]);
  const opts = { buckets: true, probeSize: 32 };
  const [ground] = probeViewsCpu(floor, [view([0,1,0])], opts);
  assert.equal(ground.empty, 0.5);
  // 地平线下的前三行逐行距离比超过 1.3，其余十三行连在一起。
  assert.equal(ground.patches, 4);
  assert.equal(ground.largest, 13/32);
  assert.deepEqual(ground.bucket.slice(0,512), new Uint16Array(512).fill(0xffff));
  assert.deepEqual(ground.bucket.slice(512), new Uint16Array(512));
  const roof = makeMesh({ ...floor, triPart: [20000,20000] });
  const [below] = probeViewsCpu(roof, [view([0,-1,0], [0,1,0])], opts);
  assert.deepEqual(below.bucket, new Uint16Array(1024).fill((16383 << 2) | 2));
});

test('四邻域面块区分部件与深度突变，同面反绕序仍能合并，微小块只计命中', () => {
  const left = grid([-2,-2,-2], [2,0,0], [0,4,0]);
  const right = grid([0,-2,-2], [2,0,0], [0,4,0]);
  const far = grid([0,-4,-4], [4,0,0], [0,8,0]);
  const check = (mesh, size = 40) => probeViewsCpu(mesh, [view()], { probeSize: size })[0];
  const both = mergeMeshes([left, right]);
  assert.equal(check(both).patches, 2);
  assert.equal(check(both).largest, 0.5);
  const reverse = makeMesh({ verts: both.verts, tris: both.tris.map((v,i) =>
    i >= left.tris.length && i%3 !== 0 ? both.tris[i + (i%3 === 1 ? 1 : -1)] : v) });
  assert.equal(check(reverse).largest, 1);
  const split = mergeMeshes([left, far]);
  assert.equal(check(makeMesh({ verts: split.verts, tris: split.tris })).patches, 2);
  const tiny = check(grid([-0.01,-0.01,-2], [0.02,0,0], [0,0.02,0]), 41);
  assert.equal(tiny.empty, 1680/1681);
  assert.equal(tiny.patches, 0);
  assert.equal(tiny.largest, 0);
});

function ringPoses(n) {
  return range(0,n).map(i => {
    const a = i*2*Math.PI/n, x = Math.cos(a), z = Math.sin(a);
    return { position: [5*x,0,5*z], dir: [-x,0,-z] };
  });
}
const cellLists = rows => rows.map(row => ({ cells: Uint32Array.from(row).sort() }));

test('环形机位从首个双侧共享视角开画，并行波按顺序位置索引', () => {
  const lists = cellLists(range(0,6).map(i => range(10*i,15))), poses = ringPoses(6), chosen = range(0,6);
  for (const parallel of [1,2]) {
    const r = orderAutoregressiveViews(lists, poses, chosen, { parallel });
    assert.deepEqual(r, orderAutoregressiveViews(lists, poses, chosen, { parallel }));
    assert.deepEqual(r.chosen, Uint32Array.from(chosen));
    assert.deepEqual(r.order.slice().sort(), r.chosen);
    assert.equal(r.hero, 1);
    assert.equal(r.order[0], r.hero);
    assert.equal(r.swaps, 0);
    assert.equal(r.weak.length, 0);
    assert.equal(r.parent[0], -1);
    assert.equal(r.context[0], 0);
    assert.equal(r.affinity[0], 1);
    const seen = new Set();
    for (const [i,id] of r.order.entries()) {
      const cells = lists[id].cells;
      assert.equal(r.context[i], cells.filter(cell => seen.has(cell)).length/cells.length);
      if (i) {
        assert.ok(r.order.subarray(0,i).includes(r.parent[i]));
        assert.ok(r.affinity[i] >= 0 && r.affinity[i] <= 1);
      }
      for (const cell of cells) seen.add(cell);
    }
    assert.deepEqual(r.waves[0], [0]);
    assert.deepEqual(r.waves.flat().sort((a,b) => a-b), chosen);
    if (parallel === 1) assert.deepEqual(r.waves, chosen.map(i => [i]));
    for (const wave of r.waves) {
      assert.ok(wave.length <= parallel);
      if (wave.length < 2) continue;
      const [a,b] = wave.map(i => lists[r.order[i]].cells);
      assert.ok(b.filter(c => a.includes(c)).length/b.length <= 0.02);
    }
  }
});

test('补桥替换第零位的孤立机位，首张由覆盖得分决定', () => {
  const a = range(0,15), b = range(30,20), c = range(42,20), d = range(54,20);
  const lists = cellLists([a,b,c,d,[...a,...b.slice(0,6)]]), chosen = new Uint32Array([0,1,2,3]);
  const r = orderAutoregressiveViews(lists, ringPoses(5), chosen);
  assert.equal(r.hero, 2);
  assert.equal(r.swaps, 1);
  assert.deepEqual(r.chosen, new Uint32Array([4,1,2,3]));
  assert.ok(r.context[r.order.indexOf(4)] > 0);
  assert.deepEqual([...chosen], [0,1,2,3]);
});

test('保护第二位首张，保留孤立视角独有格的候选补桥', () => {
  const s = range(0,16), h = range(20,40), e1 = [...s,...h.slice(0,8)], e2 = [...h.slice(0,30),...range(80,10)];
  const r = orderAutoregressiveViews(cellLists([s,h,e1,e2]), ringPoses(4), [0,1]);
  assert.equal(r.hero, 1);
  assert.deepEqual([...r.chosen], [2,1]);
  assert.deepEqual([...r.order], [1,2]);
  assert.equal(r.swaps, 1);
  assert.equal(r.context[1], 8/24);
});

test('已有颜色能启动并行首波，空选择、弱借色和平手机位均有确定结果', () => {
  const lists = cellLists([range(0,20),range(20,20),range(40,20)]);
  const poses = Array.from({ length: 3 }, () => view());
  const painted = new Uint8Array(60).fill(1), chosen = [0,1,2];
  const r = orderAutoregressiveViews(lists, poses, chosen, { painted, parallel: 3 });
  assert.deepEqual(r.waves, [[0,1,2]]);
  assert.deepEqual([...r.context], [0,1,1]);
  assert.deepEqual([...r.parent], [-1,0,0]);
  assert.deepEqual([...r.affinity], [1,1,1]);
  const sparse = new Uint8Array(22);
  sparse[20] = 1; sparse[21] = 1;
  const partial = orderAutoregressiveViews(lists, poses, chosen, { painted: sparse });
  assert.deepEqual([...partial.context], [0,0.1,0]);
  assert.deepEqual([...partial.weak], [2]);
  assert.equal(sparse.reduce((a,b) => a+b), 2);
  const empty = orderAutoregressiveViews(lists, poses, []);
  assert.equal(empty.hero, -1);
  assert.deepEqual(empty.waves, []);
  for (const name of ['chosen','order','parent','context','affinity','weak']) assert.equal(empty[name].length, 0);
  assert.throws(() => orderAutoregressiveViews(lists, [], []), RangeError);
  for (const ids of [[0,0], [-1], [3], [0.5]]) assert.throws(() => orderAutoregressiveViews(lists, poses, ids), RangeError);
});

test('机位距离和注视点相近度按原始包围盒计算，首张同位背向也受方向门限制', () => {
  const poses = [view(), view([0,0,0],[0,0,1]), view([2,0,0])];
  const lists = cellLists([range(0,20),range(0,10),range(0,10)]);
  const r = orderAutoregressiveViews(lists, poses, [0,1,2]);
  const scale = 2*1.4, s = Math.max(1,0.35*scale), look = 1.5;
  const pos = 1/(1+2/s+(2/s)*(2/s)/2), y = 2/(1.15*s), conv = 1/(1+y+y*y/2);
  const back = 2*look/(1.15*s), backConv = 1/(1+back+back*back/2);
  assert.deepEqual([...r.order], [0,2,1]);
  assert.deepEqual([...r.parent], [-1,0,0]);
  close(r.affinity[1], 0.40*pos+0.35+0.25*conv, 1e-15);
  close(r.affinity[2], 0.40*(0.2+0.8*backConv)+0.25*backConv, 1e-15);
});

test('镜头表按全片帧调用 update，居中取整，静止与变焦按真实机位取样', () => {
  const fps = 24, cam = new PerspectiveCamera(50, 1.5, 0.1, 250);
  const still = new PerspectiveCamera(30, 1, 0.05, 200);
  still.zoom = 2;
  const calls = [], track = (t,f,ctx) => { assert.equal(t, f/fps); calls.push([f, ctx.shotId]); };
  const shots = [
    { id: 'moving', in: 0, out: 48, shot: shot(cam, (t,f,ctx) => {
      track(t,f,ctx); cam.position.set(4*ctx.localFrame/47,1.6,10);
    }) },
    { id: 'still', in: 48, out: 96, shot: shot(still, track) },
  ];
  const table = shotTable(shots, { fps, dur: 4 });
  for (const entry of table.list) Object.freeze(entry);
  Object.freeze(table.list);
  const sampled = sampleShotViews(Object.freeze(table));
  assert.deepEqual(calls, [[0,'moving'],[23,'moving'],[47,'moving'],[48,'still'],[71,'still'],[95,'still']]);
  assert.deepEqual(sampled.map(v => v.shot), [
    { id: 'moving', frame: 0 }, { id: 'moving', frame: 23 }, { id: 'moving', frame: 47 }, { id: 'still', frame: 48 },
  ]);
  assert.deepEqual(sampled.map(v => v.position[0]), [0,4*23/47,4,0]);
  assert.deepEqual(sampled.map(v => v.id), [0,1,2,3]);
  for (const v of sampled) {
    assert.equal(v.kind, 'shot');
    assert.ok(new Vector3(...v.dir).distanceTo(new Vector3(0,0,-1)) < 1e-12);
  }
  close(sampled[3].tanHalf, Math.tan(15*Math.PI/180)/2, 1e-15);
  assert.throws(() => sampleShotViews(shotTable([{ in: 0, shot: shots[0].shot }], { fps })),
    { name: 'RangeError', message: /dur/ });
  calls.length = 0;
  sampleShotViews(shotTable([{ id: 'short', in: 0, shot: shot(cam, track) }], { fps, dur: 2/fps }), { samplesPerShot: 64 });
  assert.deepEqual(calls, [[0,'short'],[1,'short']]);
});

test('安全整数帧区间等距取整，非法镜头在推进首帧前报错', () => {
  const frames = [], cam = new PerspectiveCamera();
  const total = Number.MAX_SAFE_INTEGER;
  const table = shotTable([{ in: 0, shot: shot(cam, (_t,f) => frames.push(f)) }], { fps: 1, dur: total });
  sampleShotViews(table, { samplesPerShot: 64 });
  assert.deepEqual(frames, range(0,64).map(s => Number(BigInt(s)*BigInt(total-1)/63n)));
  frames.length = 0;
  const invalid = shotTable([
    { in: 0, shot: table.list[0].shot }, { in: 1, shot: shot({ matrixWorld: { elements: [1] } }) },
  ], { fps: 24, dur: 1 });
  assert.throws(() => sampleShotViews(invalid), { name: 'RangeError', message: /matrixWorld.elements/ });
  assert.deepEqual(frames, []);
});

test('预算建议的张数、末段收益和密度瓶颈遵循各自的阈值', () => {
  const args = { marginal: [0.2,0.1,0.05,0.012,0.007,0.005], coverage: 0.85, medianRatio: 0.5 };
  assert.deepEqual(computeBudgetAdvice(args), { views: 4, moreViewsHelp: false, limit: 'views', tailViews: 3 });
  const advice = extra => computeBudgetAdvice({ ...args, ...extra });
  assert.equal(advice({ medianRatio: 1.2 }).limit, 'layout');
  assert.equal(advice({ medianRatio: 0.8 }).limit, 'balanced');
  assert.deepEqual(advice({ marginal: [] }), { views: 0, moreViewsHelp: false, limit: 'views', tailViews: 0 });
  assert.equal(advice({ marginal: [0.3,0.02], coverage: 0.5 }).moreViewsHelp, true);
  assert.equal(advice({ marginal: [0.007] }).views, 1);
  assert.deepEqual(advice({ marginal: [0.015,0.008,0.01], coverage: 0.9, medianRatio: 0.65 }),
    { views: 3, moreViewsHelp: false, limit: 'balanced', tailViews: 2 });
  for (const extra of [{ marginal: [-1] }, { marginal: [NaN] }, { medianRatio: -1 }, { coverage: 1.5 }]) {
    assert.throws(() => advice(extra), RangeError);
  }
  assert.throws(() => advice({ marginal: null }), TypeError);
});

test('空网格、裁面、分辨率、可选加速结构和入参只读', () => {
  const empty = makeMesh({ verts: [], tris: [] }), mesh = triangle();
  const views = [view([0.2,0.25,1]), view([0.2,0.25,1], [0,0,-1], { aspect: 2, far: 0.5 })];
  const original = structuredClone(views), hash = hashMesh(mesh), bvh = buildBvh(mesh);
  const got = probeViewsCpu(empty, views, { buckets: true, probeSize: 9 });
  for (const [i,list] of got.entries()) {
    assert.deepEqual(list, { cells: new Uint32Array(), clarity: new Float32Array(), empty: 1, patches: 0, largest: 0,
      bucket: new Uint16Array(i ? 45 : 81).fill(0xffff) });
  }
  const ref = probeViewsCpu(mesh, views);
  assert.deepEqual(ref, probeViewsCpu(mesh, views, { bvh }));
  assert.ok(ref[0].cells.length > 0);
  assert.equal(ref[1].empty, 1);
  assert.equal(hashMesh(mesh), hash);
  assert.deepEqual(views, original);
  assert.throws(() => probeViewsCpu(empty, views, { bvh }), RangeError);
  for (const extra of [{ dir: [0,0,-2] }, { dir: [0,0] }, { tanHalf: 0 }, { near: 2, far: 2 }, { aspect: Infinity }]) {
    assert.throws(() => probeViewsCpu(mesh, [{ ...views[0], ...extra }]), RangeError);
  }
  for (const opts of [{ probeSize: 0 }, { probeSize: 513 }, { cellSize: NaN }, { cellSize: -1 }]) {
    assert.throws(() => probeViewsCpu(mesh, views, opts), RangeError);
  }
  assert.throws(() => probeViewsCpu(mesh, {}), TypeError);
  assert.throws(() => probeViewsCpu(mesh, [view('xyz')]), TypeError);
});
