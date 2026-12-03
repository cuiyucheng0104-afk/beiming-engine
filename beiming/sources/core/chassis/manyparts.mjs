#!/usr/bin/env node
// 北冥 · 大规模实例化场景包的生成器（测试用，按需生成，不进仓库）：确定地写出一个场景包（scene-pack/0.1），几何全是程序生成的
// 环面，材质、灯、相机都是这里自己定的，不含任何外来素材。量两级结构（每个网格一个 BLAS、一个 TLAS 放实例）的显存与
// 出图时用：规模照 FULL，373 行实例（其中 146 行镜像，与原件共用网格）、181 个网格、去重 6,676,310 个三角形、按实例计
// 15,951,312 个。每个网格的使用次数分四档（只用一次、两次、四次、二十四次），镜像行都落在用了不止一次的网格上。
//   node beiming/sources/core/chassis/manyparts.mjs <输出目录> [--scale <0 到 1>]
// --scale 按比例缩小每个网格的三角形数（至少 2 个），实例与镜像的行数不变，给测试用；缺省 1 是完整规模（几何文件约 160 MB）。
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { defineCommand, isMain, runCli, usageError } from '../../../kernel/cli.mjs';

export const FULL = { rows: 373, mirrored: 146, meshes: 181, unique: 6676310, instanced: 15951312 };
/** 四档：网格数、每个网格用几次（其中几次镜像）、这一档的去重三角形数。四档的和正好是 FULL */
export const TIERS = [
  { meshes: 69, uses: 1, mirrors: 0, tris: 2050760 },
  { meshes: 82, uses: 2, mirrors: 1, tris: 2350824 },
  { meshes: 29, uses: 4, mirrors: 2, tris: 2269726 },
  { meshes: 1, uses: 24, mirrors: 6, tris: 5000 },
];

/** 每个网格的三角形数、使用次数与其中镜像的次数；scale < 1 时按比例缩小三角形数 */
export function plan(scale = 1) {
  const out = [];
  for (const t of TIERS) {
    // 这一档里各网格的大小不一：权重 1 到 11 轮着取，最后一个补齐余数，这一档的和恰好是 t.tris
    const w = Array.from({ length: t.meshes }, (_, k) => 1 + ((k * 7) % 11));
    const sum = w.reduce((a, b) => a + b, 0);
    let left = t.tris;
    w.forEach((x, k) => {
      const n = k === t.meshes - 1 ? left : Math.floor((t.tris * x) / sum);
      left -= n;
      out.push({ tris: scale === 1 ? n : Math.max(2, Math.round(n * scale)), uses: t.uses, mirrors: t.mirrors });
    });
  }
  return out;
}

/** 列主序矩阵：先缩放 s，再绕 x 转 a、绕 y 转 b，再平移到 (x, y, z) */
function place(s, a, b, x, y, z) {
  const [ca, sa, cb, sb] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)];
  // R = Ry(b) · Rx(a)，列向量
  const r = [[cb, 0, -sb], [sb * sa, ca, cb * sa], [sb * ca, -sa, cb * ca]];
  return [r[0][0] * s, r[0][1] * s, r[0][2] * s, 0, r[1][0] * s, r[1][1] * s, r[1][2] * s, 0, r[2][0] * s, r[2][1] * s, r[2][2] * s, 0, x, y, z, 1];
}

/** 相机或灯的矩阵：在 eye，局部 -z 朝 target（场景包里相机与面光都沿局部 -z 看、发光） */
function lookAt(eye, target) {
  const sub = (a, b) => a.map((v, i) => v - b[i]);
  const norm = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const z = norm(sub(eye, target));
  const x = norm(cross(Math.abs(z[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0], z));
  const y = cross(z, x);
  return [...x, 0, ...y, 0, ...z, 0, ...eye, 1];
}

/** 一个环面网格，正好 tris 个三角形：nu × nv 的格子按行铺 floor(tris / 2) 个四边形，奇数时多一个三角形；法线是解析的 */
function torus(tris, k) {
  const quads = tris >> 1;
  const nv = Math.max(3, Math.round(Math.sqrt(quads / 4)));
  const nu = Math.ceil((quads + 1) / nv);
  const R = 0.35 + 0.04 * (k % 5), r = R * (0.2 + 0.05 * (k % 4));
  const pos = new Float32Array((nu + 1) * (nv + 1) * 3), nrm = new Float32Array(pos.length);
  for (let i = 0, o = 0; i <= nu; i++) {
    const th = (2 * Math.PI * i) / nu;
    for (let j = 0; j <= nv; j++, o += 3) {
      const ph = (2 * Math.PI * j) / nv;
      const n = [Math.cos(ph) * Math.cos(th), Math.sin(ph), Math.cos(ph) * Math.sin(th)];
      pos.set([(R + r * Math.cos(ph)) * Math.cos(th), r * Math.sin(ph), (R + r * Math.cos(ph)) * Math.sin(th)], o);
      nrm.set(n, o);
    }
  }
  const idx = new Uint32Array(tris * 3);
  const at = (i, j) => i * (nv + 1) + j;
  let o = 0;
  for (let q = 0; o < idx.length; q++) {
    const [i, j] = [Math.floor(q / nv), q % nv];
    const [a, b, c, d] = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
    idx.set([a, c, b], o);
    o += 3;
    if (o < idx.length) { idx.set([a, d, c], o); o += 3; }
  }
  return { pos, nrm, idx };
}

const MATERIALS = [
  ...[[0.9, 0.9, 0.92, 0.18], [0.95, 0.7, 0.4, 0.3], [0.6, 0.62, 0.65, 0.4], [0.8, 0.8, 0.82, 0.08]].map(([r, g, b, rough], k) => ({ name: `metal_${k}`, closure: 'surface', params: { baseColor: [r, g, b], metallic: 1, roughness: rough } })),
  ...[[0.8, 0.1, 0.08], [0.05, 0.05, 0.06], [0.9, 0.9, 0.88], [0.1, 0.25, 0.7], [0.3, 0.3, 0.3]].map(([r, g, b], k) => ({ name: `plastic_${k}`, closure: 'surface', params: { baseColor: [r, g, b], metallic: 0, roughness: 0.35 + 0.1 * k } })),
  { name: 'lamp', closure: 'surface', params: { baseColor: [0, 0, 0], metallic: 0, roughness: 0.5, emissionColor: [1, 0.55, 0.2], emissionStrength: 12 } },
];
const LAMP = MATERIALS.length - 1;
const LIGHTS = [
  { name: 'key', type: 'area-rect', size: [4, 3], watts: 3000, color: [1, 0.96, 0.9], visibleToCamera: false, group: 'key', at: [6, 14, 14] },
  { name: 'fill', type: 'area-rect', size: [6, 4], watts: 1200, color: [0.85, 0.9, 1], visibleToCamera: false, group: 'fill', at: [-14, 8, 12] },
  { name: 'rim_l', type: 'area-rect', size: [3, 3], watts: 900, color: [1, 1, 1], visibleToCamera: false, group: 'rim-l', at: [-12, 6, -8] },
  { name: 'rim_r', type: 'area-rect', size: [3, 3], watts: 900, color: [1, 1, 1], visibleToCamera: false, group: 'rim-r', at: [12, 6, -8] },
  { name: 'top', type: 'area-rect', size: [8, 8], watts: 1500, color: [1, 1, 1], visibleToCamera: false, group: 'top', at: [0, 20, 6] },
  { name: 'bulb', type: 'point', watts: 200, color: [1, 0.9, 0.8], visibleToCamera: false, group: 'top', at: [0, 3, 6] },
];
const CENTER = [0, 0, 6];

/** 写出包，返回 { meshes, rows, mirrored, unique, instanced, files }（files 是 [{ path, bytes }]） */
export function writeManyParts(dir, { scale = 1 } = {}) {
  // 只写进新目录或空目录：目录里原有的东西不删、不覆盖
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw usageError('not-empty', `${dir} 不是空目录`, '换一个新目录或空目录');
  const meshes = plan(scale);
  // 网格：几何文件里一个网格一个三角形图元（POSITION、NORMAL、32 位下标），按次序摊进同一块二进制
  const geo = meshes.map((m, k) => torus(m.tris, k));
  const views = [], accessors = [], gltfMeshes = [];
  let bytes = 0;
  for (const g of geo) bytes += g.pos.byteLength + g.nrm.byteLength + g.idx.byteLength;
  const bin = Buffer.alloc(bytes);
  let off = 0;
  const view = (arr) => {
    Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength).copy(bin, off);
    views.push({ buffer: 0, byteOffset: off, byteLength: arr.byteLength });
    off += arr.byteLength;
    return views.length - 1;
  };
  geo.forEach((g, k) => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < g.pos.length; i++) { const c = i % 3; lo[c] = Math.min(lo[c], g.pos[i]); hi[c] = Math.max(hi[c], g.pos[i]); }
    const n = g.pos.length / 3;
    accessors.push({ bufferView: view(g.pos), componentType: 5126, count: n, type: 'VEC3', min: lo, max: hi });
    accessors.push({ bufferView: view(g.nrm), componentType: 5126, count: n, type: 'VEC3' });
    accessors.push({ bufferView: view(g.idx), componentType: 5125, count: g.idx.length, type: 'SCALAR' });
    gltfMeshes.push({ name: `mesh_${k}`, primitives: [{ attributes: { POSITION: 3 * k, NORMAL: 3 * k + 1 }, indices: 3 * k + 2, mode: 4 }] });
  });
  const pad4 = (b, fill) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4), fill)]) : b);
  const json = pad4(Buffer.from(JSON.stringify({ asset: { version: '2.0', generator: 'beiming chassis manyparts' }, buffers: [{ byteLength: bin.length }], bufferViews: views, accessors, meshes: gltfMeshes })), 0x20);
  const head = Buffer.alloc(12);
  head.write('glTF', 0, 'latin1');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  const chunk = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32LE(data.length, 0); h.write(type, 4, 'latin1'); return [h, data]; };

  // 实例：网格逐个排开，原件在 x > 0 一侧的格子上，镜像件是原件对 x = 0 平面的镜像（矩阵 x 轴取反，第四列标 1）
  const rows = [], mats = [];
  let slot = 0;
  meshes.forEach((m, k) => {
    const mat = k === meshes.length - 1 ? LAMP : k % (MATERIALS.length - 1);
    for (let u = 0; u < m.uses - m.mirrors; u++) {
      const s = slot++;
      const [col, row] = [s % 16, Math.floor(s / 16)];
      const m4 = place(0.8 + 0.1 * (k % 3), 0.3 * ((s % 5) - 2), 0.7 * s, 0.9 + 1.2 * col, 0.35, -6 + 1.2 * row);
      rows.push([k, mat, rows.length + 1, 0]);
      mats.push(m4);
      if (u < m.mirrors) {
        rows.push([k, mat, rows.length + 1, 1]);
        mats.push(m4.map((v, i) => (i % 4 === 0 && i < 16 ? -v : v)));
      }
    }
  });
  const names = rows.map((_, i) => `part_${i + 1}`);
  const f32 = (a) => Buffer.from(new Float32Array(a).buffer);
  const u32 = (a) => Buffer.from(new Uint32Array(a).buffer);
  const camera = [...lookAt([0, 22, 34], CENTER), 0.62];
  const lights = LIGHTS.flatMap((l) => [...lookAt(l.at, CENTER), l.watts]);
  const manifest = {
    format: 'scene-pack/0.1',
    id: 'pack:chassis-manyparts@1',
    units: { meter: 1, up: 'Y', hand: 'right' },
    geometry: { file: 'geometry.glb', meshes: meshes.map((m, k) => ({ name: `mesh_${k}`, tris: m.tris, attrs: ['position', 'cornerNormal'] })) },
    instances: { file: 'instances.u32', shape: [rows.length, 4], names, class: names.map(() => 'part') },
    materials: MATERIALS,
    lights: LIGHTS.map(({ at, ...l }) => l),
    world: { color: [0.02, 0.022, 0.026], visibleToCamera: true },
    camera: { type: 'persp', near: 0.05, far: 200 },
    frames: {
      count: 1,
      instances: { file: 'frames/instances.f32', shape: [1, rows.length, 16], fields: ['mat16'] },
      camera: { file: 'frames/camera.f32', shape: [1, 17], fields: ['mat16', 'fovY'] },
      lights: { file: 'frames/lights.f32', shape: [1, LIGHTS.length, 17], fields: ['mat16', 'watts'] },
    },
    source: { exporter: 'chassis/manyparts@0.1', blender: '5.2.3', sha256: '0'.repeat(64) },
  };
  const files = [
    ['pack.json', [Buffer.from(`${JSON.stringify(manifest, null, 1)}\n`)]],
    ['geometry.glb', [head, ...chunk('JSON', json), ...chunk('BIN\0', bin)]],
    ['instances.u32', [u32(rows.flat())]],
    ['frames/instances.f32', [f32(mats.flat())]],
    ['frames/camera.f32', [f32(camera)]],
    ['frames/lights.f32', [f32(lights)]],
  ];
  for (const [p, parts] of files) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    const fd = fs.openSync(path.join(dir, p), 'w');
    for (const b of parts) fs.writeSync(fd, b);
    fs.closeSync(fd);
  }
  const unique = meshes.reduce((a, m) => a + m.tris, 0);
  const instanced = rows.reduce((a, r) => a + meshes[r[0]].tris, 0);
  return { meshes: meshes.length, rows: rows.length, mirrored: rows.filter((r) => r[3]).length, unique, instanced, files: files.map(([p, parts]) => ({ path: p, bytes: parts.reduce((a, b) => a + b.length, 0) })) };
}

export const command = defineCommand({
  name: 'core-manyparts',
  summary: '写出一个大规模实例化的场景包（程序生成的几何，测试用）',
  usage: ['node beiming/sources/core/chassis/manyparts.mjs <输出目录> [--scale <0 到 1>]'],
  positionals: [{ name: 'dir', label: '<输出目录>', describe: '写到这里（新目录或空目录）', required: true }],
  options: { scale: { type: 'number', arg: '<比例>', describe: '每个网格的三角形数乘这个比例（至少 2 个），缺省 1' } },
  exitCodes: { 0: '写好了', 2: '用法错误，或输出目录不空' },
  async run(ctx) {
    const dir = ctx.args.dir;
    const scale = ctx.opts.scale ?? 1;
    if (!(scale > 0 && scale <= 1)) throw usageError('bad-scale', '--scale 要在 0 到 1 之间（不含 0）');
    const r = writeManyParts(path.resolve(dir), { scale });
    ctx.out(`${dir}：${r.meshes} 个网格、${r.rows} 行实例（${r.mirrored} 行镜像），去重 ${r.unique} 个三角形，按实例计 ${r.instanced} 个`);
    return { data: r };
  },
});

if (isMain(import.meta.url)) await runCli(command);
