import test from 'node:test';
import assert from 'node:assert/strict';
import { hashMesh, makeMesh } from '../../engine/form/bvh.js';
import { atlasMetrics, auditUvHealth, partitionAuthoredCharts, unwrapPreservingSeams } from '../../engine/form/uv.js';

const sq = (x,y,s) => [x,y, x+s,y, x+s,y+s, x,y+s];
const quad = (z,uvs,part = 0) => ({ verts: [0,0,z, 1,0,z, 1,1,z, 0,1,z], tris: [0,1,2, 0,2,3], uvs, part });
function merge(list) {
  const verts = [], tris = [], uvs = [], triPart = [];
  for (const shape of list) {
    const base = verts.length/3;
    verts.push(...shape.verts); uvs.push(...shape.uvs);
    tris.push(...shape.tris.map(i => i+base));
    for (let t = 0; t < shape.tris.length/3; t++) triPart.push(shape.part ?? 0);
  }
  return makeMesh({ verts, tris, uvs, triPart });
}

const diag = () => makeMesh({ verts: [0,0,0, 1,0,0, 1,1,0, 0,0,2, 1,1,2, 0,1,2],
  tris: [0,1,2, 3,4,5], uvs: [0,0, 1,0, 1,1, 0,0, 1,1, 0,1] });
const sliver = () => makeMesh({ verts: [0,0,0, 1,0,0, 1,1,0, 0,1,0, 1.1,0.5,0],
  tris: [0,1,2, 0,2,3, 1,4,2], uvs: [0.1,0.1, 0.5,0.1, 0.5,0.5, 0.1,0.5, 0.9,0.3] });

function bars(w) {
  const verts = [], uvs = [], tris = [];
  for (const [i,[dx,dy]] of [[1,0],[0,1],[Math.SQRT1_2,Math.SQRT1_2]].entries()) {
    const n = verts.length/3;
    for (const [along,across] of [[-1,-1],[1,-1],[1,1],[-1,1]]) {
      const u = 0.5+along*dx*0.9/2-across*dy*w/2, v = 0.5+along*dy*0.9/2+across*dx*w/2;
      verts.push(u,v,3*i); uvs.push(u,v);
    }
    tris.push(n,n+1,n+2,n,n+2,n+3);
  }
  return makeMesh({ verts, tris, uvs });
}

function cubeFaces(center,size) {
  const verts = [], tris = [], uvs = [];
  for (const face of [
    [[1,-1,-1],[1,1,-1],[1,1,1],[1,-1,1]], [[-1,-1,1],[-1,1,1],[-1,1,-1],[-1,-1,-1]],
    [[-1,1,-1],[-1,1,1],[1,1,1],[1,1,-1]], [[-1,-1,1],[-1,-1,-1],[1,-1,-1],[1,-1,1]],
    [[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]], [[1,-1,-1],[-1,-1,-1],[-1,1,-1],[1,1,-1]],
  ]) {
    const n = verts.length/3;
    for (const p of face) verts.push(...p.map((x,i) => center[i]+x*size/2));
    tris.push(n,n+1,n+2,n,n+2,n+3); uvs.push(...sq(0,0,1));
  }
  return { verts, tris, uvs };
}

const plate = { verts: [0,0,0, 1,0,0, 1,1,0, 0,1,0, 1,0,0, 2,0,0, 2,1,0, 1,1,0],
  tris: [0,1,2, 0,2,3, 4,5,6, 4,6,7], uvs: [...sq(0.05,0.05,0.4),...sq(0.55,0.05,0.4)], part: 0 };
const mixed = () => merge([plate,{ ...cubeFaces([0,0,3],1), part: 1 }]);
const stacked = (part = 0) => merge([quad(0,sq(0.1,0.1,0.8)),quad(1,sq(0.1,0.1,0.8),part)]);
const empty = () => makeMesh({ verts: [0,0,0], tris: [] });
const triangle = { verts: [0,0,0, 1,0,0, 0,1,0], tris: [0,1,2] };
const missing = { missing: true, degenerate: 1, outside: 0, overlap: 0, healthy: false, problems: ['没有贴图坐标'] };
const rangeError = (fn,message) => assert.throws(fn,{ name: 'RangeError', message });
const close = (x,y,eps) => assert.ok(Math.abs(x-y) < eps,`${x} 与 ${y} 相差至少 ${eps}`);

test('体检识别健康、缺失、零世界面积和常量 UV，忽略未引用的顶点', () => {
  const healthy = merge([quad(0,sq(0.05,0.05,0.4)),quad(1,sq(0.55,0.05,0.4))]);
  assert.deepStrictEqual(auditUvHealth(healthy),{ missing: false, degenerate: 0, outside: 0, overlap: 0, healthy: true, problems: [] });
  for (const m of [makeMesh(triangle),makeMesh({ ...triangle, uvs: Array(6).fill(0.3) }),empty(),
    makeMesh({ verts: Array(9).fill(0), tris: triangle.tris, uvs: [0,0,1,0,0,1] }),
    makeMesh({ verts: [...triangle.verts,1,1,0], tris: triangle.tris, uvs: [0,0,0,0,0,0,1,1] })]) {
    assert.deepStrictEqual(auditUvHealth(m),missing);
  }
});

test('体检按世界面积计退化与出界，按严格内部格心计重叠', () => {
  const stackedHealth = auditUvHealth(stacked());
  assert.equal(stackedHealth.overlap,1);
  assert.deepEqual(stackedHealth.problems,['被两个以上三角形同时占用的格子占 100.0%']);
  const outside = auditUvHealth(merge([quad(0,sq(0,0,2)),quad(1,sq(0.55,0.05,0.4))]));
  assert.equal(outside.outside,0.5); assert.equal(outside.overlap,0);
  assert.deepEqual(outside.problems,['贴图坐标超出单位方格的表面占 50.0%']);
  const degenerate = auditUvHealth(merge([quad(0,[0.1,0.1, 0.9,0.1, 0.9,0.9, 0.9,0.9])]));
  assert.equal(degenerate.degenerate,0.5);
  assert.deepEqual(degenerate.problems,['贴图坐标退化的表面占 50.0%']);
  assert.equal(auditUvHealth(diag()).overlap,0);
  assert.equal(auditUvHealth(diag(),{ grid: 1 }).overlap,0);
  for (const grid of [0,1.5,4097]) rangeError(() => auditUvHealth(diag(),{ grid }),'无效的检查格数');
});

function partition(mesh,bits,opts) {
  const result = partitionAuthoredCharts(mesh,opts);
  assert.deepStrictEqual(result.pinned,Uint8Array.from(bits,Number));
  assert.ok(result.chartOf instanceof Uint32Array);
  return result;
}

test('互补三角形都留，同部件全叠时让小片、等面积让后片，跨部件各自保留', () => {
  const d = partition(diag(),'11');
  assert.deepEqual([d.charts,d.preservedCharts,d.unwrappedCharts,d.preservedSurface],[2,2,0,1]);
  const s = partition(stacked(),'1100');
  assert.deepEqual(s.chartOf,Uint32Array.of(0,0,1,1));
  assert.deepEqual([s.preservedCharts,s.unwrappedCharts,s.preservedSurface],[1,1,0.5]);
  const small = quad(0,sq(0.1,0.1,0.8));
  small.verts = small.verts.map(x => x/2);
  assert.equal(partition(merge([small,quad(1,small.uvs)]),'0011').preservedSurface,0.8);
  assert.equal(partition(stacked(1),'1111').preservedCharts,2);
});

test('各向异性先按面封顶，再按世界面积加权', () => {
  const stretched = merge([quad(0,[0.1,0.1, 0.9,0.1, 0.9,0.3, 0.1,0.3])]);
  assert.equal(partition(stretched,'00').unwrappedCharts,1);
  partition(stretched,'11',{ maxAnisotropy: 5 });
  partition(sliver(),'111');
  partition(sliver(),'000',{ maxAnisotropy: 1.42 });
  partition(sliver(),'111',{ maxAnisotropy: 1.43 });
  const thin = sliver();
  thin.verts[12] = 1.001;
  partition(thin,'111',{ maxAnisotropy: 1.03 });
  partition(thin,'000',{ maxAnisotropy: 1.02 });
});

test('分区排除出界、退化、正反混合和自叠，零世界面积的片不计重展', () => {
  const flipped = makeMesh({ ...quad(0,[0.1,0.1, 0.5,0.1, 0.5,0.5, 0.6,0.3]) });
  assert.equal(partition(flipped,'00').unwrappedCharts,1);
  const invalid = merge([quad(0,sq(0,0,2)),quad(1,sq(0,0,0))]);
  assert.equal(partition(invalid,'0000').unwrappedCharts,2);
  const zero = partition(makeMesh({ verts: Array(9).fill(0), tris: triangle.tris, uvs: [0,0,1,0,0,1] }),'0');
  assert.equal(zero.unwrappedCharts,0); assert.equal(zero.preservedSurface,0);
  const m = partition(mixed(),'1111'+'0'.repeat(12));
  assert.deepEqual([m.charts,m.preservedCharts,m.unwrappedCharts,m.preservedSurface],[3,2,1,0.25]);
});

test('三片同格时每片只计一次，让出一片后重算', () => {
  assert.equal(partition(bars(0.008),'111111',{ grid: 1024 }).preservedCharts,3);
  assert.equal(partition(bars(0.01),'111100',{ grid: 1024 }).preservedCharts,2);
});

test('共角分片按位置和 UV 取整，负半格取整到零', () => {
  function touching(x,u) {
    return makeMesh({ verts: [0,0,0, 1,0,0, 0,1,0, x,0,0, -1,0,0, 0,-1,0], tris: [0,1,2,3,4,5],
      uvs: [0.5,0.5, 1,0.5, 0.5,1, u,0.5, 0,0.5, 0.5,0] });
  }
  assert.equal(partition(touching(-0.0005,0.500004),'11').charts,1);
  assert.equal(partition(touching(-0.000501,0.500004),'11').charts,2);
  assert.equal(partition(touching(-0.0005,0.500006),'11').charts,2);
});

test('分区校验贴图、各向异性上限与检查格数', () => {
  rangeError(() => partitionAuthoredCharts(makeMesh(triangle)),'需要贴图坐标');
  for (const maxAnisotropy of [0.5,51,NaN]) {
    rangeError(() => partitionAuthoredCharts(diag(),{ maxAnisotropy }),'无效的各向异性上限');
  }
  rangeError(() => partitionAuthoredCharts(diag(),{ grid: 0 }),'无效的检查格数');
});

function edge(mesh,t,k,channel,size) {
  const a = mesh.tris[3*t+k], b = mesh.tris[3*t+(k+1)%3];
  return Array.from({ length: size },(_,i) => mesh[channel][size*b+i]-mesh[channel][size*a+i]);
}

test('手工板保缝、叠成立方体的六面重展，八片统一密度', () => {
  const input = mixed(), audit = auditUvHealth(input);
  assert.equal(audit.overlap,1); assert.equal(audit.healthy,false);
  const { mesh, pinned, islands, preservedCharts, unwrappedCharts, preservedSurface, gain, coverage } = unwrapPreservingSeams(input);
  assert.deepEqual([islands,preservedCharts,unwrappedCharts,preservedSurface,gain,coverage],[8,2,1,0.25,0.328125,0.861328125]);
  assert.deepEqual(pinned,Uint8Array.from('1111'+'0'.repeat(12),Number));
  assert.equal(mesh.verts.length/3,32); assert.equal(mesh.tris.length/3,16);
  const { overlap, flipped, outOfRange, texelCv } = atlasMetrics(mesh);
  assert.deepEqual([overlap,flipped,outOfRange],[0,0,0]); assert.ok(texelCv < 1e-6);
  for (let t = 0; t < 16; t++) {
    const [x,y,z] = edge(input,t,0,'verts',3), [u,v,w] = edge(input,t,1,'verts',3);
    const nx = y*w-z*v, ny = z*u-x*w, nz = x*v-y*u;
    const world = Math.sqrt(nx*nx+ny*ny+nz*nz)/2;
    const [a,b] = edge(mesh,t,0,'uvs',2), [c,d] = edge(mesh,t,1,'uvs',2);
    close(Math.abs(a*d-b*c)/2/world/(gain*gain),1,1e-6);
    if (t < 4) for (let k = 0; k < 3; k++) {
      const [du,dv] = edge(mesh,t,k,'uvs',2), [su,sv] = edge(input,t,k,'uvs',2);
      close(Math.sqrt((du*du+dv*dv)/(su*su+sv*sv)),0.8203125,1e-6);
    }
  }
});

test('无 UV 的立方体重展六面，全健康的板和互补三角形直接重排', () => {
  const { verts, tris } = cubeFaces([0,0,3],1);
  const cube = unwrapPreservingSeams(makeMesh({ verts, tris }));
  assert.deepEqual([cube.islands,cube.preservedCharts,cube.unwrappedCharts,cube.preservedSurface],[6,0,0,0]);
  assert.deepEqual(cube.pinned,new Uint8Array(12));
  const metrics = atlasMetrics(cube.mesh);
  assert.equal(metrics.overlap,0); assert.equal(metrics.flipped,0); close(cube.coverage,0.646,0.001);
  const p = unwrapPreservingSeams(merge([plate]));
  assert.deepEqual([p.islands,p.preservedCharts,p.unwrappedCharts,p.mesh.verts.length/3,p.gain],[2,2,0,8,0.494140625]);
  close(p.coverage,0.48834991455078125,1e-9);
  const d = unwrapPreservingSeams(diag());
  assert.deepEqual([d.islands,d.preservedCharts,atlasMetrics(d.mesh).overlap],[2,2,0]);
  close(d.coverage,0.48834991455078125/2,1e-9);
});

test('不同部件共用的顶点按片拆开，保留通道和面序，丢弃未引用顶点', () => {
  const q = quad(0,sq(0,0,1));
  const m = makeMesh({ ...q, verts: [...q.verts,9,9,9], uvs: [...q.uvs,9,9], colors: Array.from({ length: 15 },(_,i) => i),
    triPart: [1,0], triMat: [7,9], partNames: ['甲','乙'] });
  const { mesh, pinned } = unwrapPreservingSeams(m);
  assert.deepEqual(pinned,Uint8Array.of(1,1));
  assert.deepEqual(mesh.tris,Uint32Array.of(0,1,2,3,4,5));
  for (const key of ['triPart','triMat','partNames']) {
    assert.deepEqual(mesh[key],m[key]); assert.notEqual(mesh[key],m[key]);
  }
  for (const key of ['colors','verts']) {
    assert.deepEqual([...mesh[key]],[...m.tris].flatMap(i => [...m[key].subarray(3*i,3*i+3)]));
  }
});

test('顺时针手工片可保留，装箱转九十度仍保持原绕向', () => {
  function rectangle(w,h,part) {
    const q = quad(part,[0,0, 0,h, w,h, w,0],part);
    q.verts = [0,0,part, h,0,part, h,w,part, 0,w,part];
    return q;
  }
  const a = rectangle(0.75,0.375,0), b = rectangle(0.375,0.75,1), m = merge([a,b]);
  assert.ok(auditUvHealth(m).overlap > 0);
  const fixed = unwrapPreservingSeams(m,{ rotate: false }), turned = unwrapPreservingSeams(m);
  assert.ok(turned.gain > fixed.gain);
  assert.equal(turned.preservedCharts,2);
  const metrics = atlasMetrics(turned.mesh);
  assert.deepEqual([metrics.overlap,metrics.outOfRange],[0,0]);
  for (let t = 0; t < 4; t++) {
    const [x,y] = edge(turned.mesh,t,0,'uvs',2), [u,v] = edge(turned.mesh,t,1,'uvs',2);
    assert.ok(x*v-y*u < 0);
  }
});

test('重展校验装箱参数，间距过大时向上传递错误', () => {
  rangeError(() => unwrapPreservingSeams(empty()),'网格没有三角形');
  rangeError(() => unwrapPreservingSeams(empty(),{ resolution: 0 }),'无效的分辨率或间距');
  rangeError(() => unwrapPreservingSeams(empty(),{ rule: 'x' }),'未知的装箱规则');
  for (const m of [diag(),mixed()]) {
    rangeError(() => unwrapPreservingSeams(m,{ padding: 600 }),'给定间距和分辨率无法容纳所有片');
  }
});

test('三个入口均保持输入不变，重复重展的哈希和保留标记逐项相同', () => {
  const m = mixed();
  m.colors = Float32Array.from(m.verts,(_,i) => i);
  m.triMat = Uint16Array.from(m.triPart);
  m.partNames = ['板','立方体'];
  const original = hashMesh(m);
  auditUvHealth(m); assert.equal(hashMesh(m),original);
  partitionAuthoredCharts(m); assert.equal(hashMesh(m),original);
  const first = unwrapPreservingSeams(m), second = unwrapPreservingSeams(m);
  assert.equal(hashMesh(m),original);
  assert.equal(hashMesh(first.mesh),hashMesh(second.mesh)); assert.deepEqual(first.pinned,second.pinned);
  for (let h = 0; h < m.tris.length; h++) {
    const from = m.tris[h], to = first.mesh.tris[h];
    assert.deepEqual(first.mesh.colors.subarray(3*to,3*to+3),m.colors.subarray(3*from,3*from+3));
  }
});
