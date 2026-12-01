// 场景包导出的材质节点图（graph）：真 Blender 建材质 → 导出 → 契约校验 → 核心读入。找不到 Blender 就跳过。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PRESETS } from '../core/chassis/build.mjs';
import { findRenderer } from '../core/source.mjs';
import { verifyScenePackDir } from './export-pack.mjs';
import { findBlender, startSource } from './host.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const BLENDER = process.env.BLENDER_BIN || findBlender();
const SKIP = !BLENDER && '本机没有 Blender';

// 物体坐标 → Mapping → 噪声 → 色带 → 底色，噪声 → 凹凸 → 法线；另一个物体用旧的「倒角加勾线」链
const MATERIALS = `
def grain_material(bpy):
    m = bpy.data.materials.new('grain')
    m.use_nodes = True
    t = m.node_tree
    bsdf = next(n for n in t.nodes if n.type == 'BSDF_PRINCIPLED')
    co = t.nodes.new('ShaderNodeTexCoord')
    mp = t.nodes.new('ShaderNodeMapping')
    mp.inputs['Scale'].default_value = (2, 2, 2)
    nz = t.nodes.new('ShaderNodeTexNoise')
    nz.inputs['Scale'].default_value = 12
    ramp = t.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].color = (0.2, 0.1, 0.05, 1)
    ramp.color_ramp.elements[1].color = (0.8, 0.6, 0.4, 1)
    bump = t.nodes.new('ShaderNodeBump')
    bump.inputs['Strength'].default_value = 0.4
    t.links.new(co.outputs['Object'], mp.inputs['Vector'])
    t.links.new(mp.outputs['Vector'], nz.inputs['Vector'])
    t.links.new(nz.outputs['Fac'], ramp.inputs['Fac'])
    t.links.new(ramp.outputs['Color'], bsdf.inputs['Base Color'])
    t.links.new(nz.outputs['Fac'], bump.inputs['Height'])
    t.links.new(bump.outputs['Normal'], bsdf.inputs['Normal'])
    return m, bsdf


def ink_material(bpy):
    m = bpy.data.materials.new('ink')
    m.use_nodes = True
    t = m.node_tree
    bsdf = next(n for n in t.nodes if n.type == 'BSDF_PRINCIPLED')
    bevel = t.nodes.new('ShaderNodeBevel')
    ao = t.nodes.new('ShaderNodeAmbientOcclusion')
    step = t.nodes.new('ShaderNodeMapRange')
    step.interpolation_type = 'SMOOTHSTEP'
    mix = t.nodes.new('ShaderNodeMixRGB')
    t.links.new(bevel.outputs['Normal'], bsdf.inputs['Normal'])
    t.links.new(ao.outputs['AO'], step.inputs[0])
    t.links.new(step.outputs[0], mix.inputs[0])
    t.links.new(mix.outputs[0], bsdf.inputs['Base Color'])
    return m
`;

const ENTRY = `
import bpy
${MATERIALS}

def build(ctx):
    scene = bpy.context.scene
    bpy.ops.object.camera_add(location=(0, -6, 2))
    scene.camera = bpy.context.object
    bpy.ops.mesh.primitive_cube_add(location=(-1.5, 0, 1), rotation=(0.3, 0, 0.7))
    wood = bpy.context.object
    wood.scale = (2, 1.5, 0.5)
    wood.data.name = 'wood_mesh'
    # 网格不对称地挪开，物体坐标的轴换错了在顶点上看得出来
    for v in wood.data.vertices:
        v.co = (v.co.x + 0.25, v.co.y + 0.5, v.co.z + 0.75)
    wood.data.materials.append(grain_material(bpy)[0])
    bpy.ops.mesh.primitive_cube_add(location=(1.5, 0, 1))
    ink = bpy.context.object
    ink.data.materials.append(ink_material(bpy))
    bpy.ops.object.light_add(type='POINT', location=(0, -3, 4))
    bpy.context.object.data.energy = 200.0
    return {'entities': [{'name': 'wood', 'class': 'part', 'objects': [wood]}, {'name': 'ink', 'class': 'part', 'objects': [ink]}]}
`;

const UNSUPPORTED_ENTRY = `
import bpy


def build(ctx):
    scene = bpy.context.scene
    bpy.ops.object.camera_add(location=(0, -6, 2))
    scene.camera = bpy.context.object
    bpy.ops.mesh.primitive_cube_add(location=(0, 0, 1))
    cube = bpy.context.object
    m = bpy.data.materials.new('waves')
    m.use_nodes = True
    bsdf = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    wave = m.node_tree.nodes.new('ShaderNodeTexWave')
    m.node_tree.links.new(wave.outputs['Fac'], bsdf.inputs['Roughness'])
    cube.data.materials.append(m)
    return {'entities': [{'name': 'cube', 'class': 'part', 'objects': [cube]}]}
`;

function coreRenderer() {
  try {
    return findRenderer();
  } catch (e) {
    return { skip: `${e.message}` };
  }
}

test('节点图导出：噪声、色带、凹凸写成 graph，旧链照旧写 pattern；契约校验通过，核心读得进', { skip: SKIP, timeout: 120000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'beiming-pack-graph-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'graph.py'), ENTRY);
  await writeFile(join(root, 'waves.py'), UNSUPPORTED_ENTRY);
  const src = await startSource({ blenderBin: BLENDER, device: 'cpu', limitMs: 60000 });
  let pack, outDir;
  try {
    const shot = { id: 'graph', in: 0, out: 1, source: 'blender', host: 'cycles', mode: 'build-script', entry: 'graph.py', colorRef: 'scene', seed: 1 };
    const session = await src.open({ film: 'graph', output: { size: [160, 90], fps: '24/1' }, shot }, { lock: null, tier: 'final', filmDir: root, workspace: root });
    const opts = { frames: [0], packId: 'pack:graph@1', label: 'graph' };
    const a = await session.exportScenePack({ ...opts, outDir: join(root, 'pass1') });
    const b = await session.exportScenePack({ ...opts, outDir: join(root, 'pass2') });
    ({ pack } = await verifyScenePackDir(a.outDir, { blenderStats: a.stats, secondPassDir: b.outDir }));
    outDir = a.outDir;
    await session.close();

    const waves = { ...shot, id: 'waves', entry: 'waves.py' };
    const bad = await src.open({ film: 'graph', output: { size: [160, 90], fps: '24/1' }, shot: waves }, { lock: null, tier: 'final', filmDir: root, workspace: root });
    await assert.rejects(bad.exportScenePack({ frames: [0], outDir: join(root, 'waves') }),
      (e) => e.code === 'contract.unsupported-input' && /材质 waves 的节点 Wave Texture：wave_texture 登记为不支持/.test(e.message));
    await bad.close();
  } finally {
    await src.stop();
  }

  const grain = pack.materials.find((m) => m.name === 'grain'), ink = pack.materials.find((m) => m.name === 'ink');
  assert.equal(ink.graph, undefined);
  assert.deepEqual(ink.pattern.map((n) => n.node), ['bevel', 'ao', 'smoothstep', 'mix']);
  assert.equal(grain.pattern, undefined);
  assert.deepEqual(grain.graph.nodes.map((n) => n.type).sort(), ['bump', 'mapping', 'mapping', 'noise_texture', 'rgb_ramp', 'texture_coordinate']);
  assert.deepEqual(Object.keys(grain.graph.outputs).sort(), ['baseColor', 'normal']);
  // 网格照旧预乘缩放的立方根 s，顶点是 s·(Blender 物体空间换成 Y 朝上)；物体坐标的补偿 Mapping 乘 1/s 再换轴
  const s3 = Math.cbrt(2 * 1.5 * 0.5);
  const glb = await readFile(join(outDir, 'geometry.glb'));
  const doc = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
  const body = 20 + glb.readUInt32LE(12) + 8;
  const mesh = pack.geometry.meshes.findIndex((m) => m.name.includes('-wood_mesh-'));
  const view = doc.bufferViews[doc.accessors[doc.meshes[mesh].primitives[0].attributes.POSITION].bufferView];
  const round = (v) => Math.round(v * 1e3) / 1e3 + 0;
  const got = new Set();
  for (let i = 0; i < view.byteLength; i += 12) got.add([0, 4, 8].map((o) => round(glb.readFloatLE(body + view.byteOffset + i + o))).join(','));
  const want = new Set();
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) want.add([x + 0.25, z + 0.75, -(y + 0.5)].map((v) => round(v * s3)).join(','));
  assert.deepEqual([...got].sort(), [...want].sort());
  const axes = grain.graph.nodes.find((n) => n.id.endsWith('#blender-axes'));
  assert.equal(axes.inputs.rotation[0], Math.PI / 2);
  assert.ok(Math.abs(axes.inputs.scale[0] - 1 / s3) < 1e-6);
  const ramp = grain.graph.nodes.find((n) => n.type === 'rgb_ramp');
  assert.deepEqual(ramp.elements.map((e) => e.color.length), [3, 3]);
  assert.equal(grain.graph.nodes.find((n) => n.type === 'noise_texture').inputs.scale, 12);

  const bin = coreRenderer();
  if (bin.skip) {
    t.diagnostic(`核心读入没跑：${bin.skip}`);
    return;
  }
  const info = spawnSync(bin, ['pack-info', outDir, '--width', '160', '--height', '90', '--presets', PRESETS], { encoding: 'utf8' });
  assert.equal(info.status, 0, info.stderr);
  // 负对照：同一个包把噪声换成能力表外的类型，核心必须拒收，说明上面确实读到了 graph
  const tampered = join(root, 'tampered');
  await cp(outDir, tampered, { recursive: true });
  const json = JSON.parse(await readFile(join(tampered, 'pack.json'), 'utf8'));
  json.materials.find((m) => m.name === 'grain').graph.nodes.find((n) => n.type === 'noise_texture').type = 'no_such_node';
  await writeFile(join(tampered, 'pack.json'), `${JSON.stringify(json, null, 1)}\n`);
  const rejected = spawnSync(bin, ['pack-info', tampered, '--width', '160', '--height', '90', '--presets', PRESETS], { encoding: 'utf8' });
  assert.notEqual(rejected.status, 0);
  assert.equal(JSON.parse(rejected.stderr.trim().split('\n').at(-1)).error.code, 'contract.unknown-node');
});

test('节点图导出：自发光材质用了物体坐标时报不支持', { skip: SKIP, timeout: 60000 }, () => {
  const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(HERE)})
import bpy, export_pack
${MATERIALS}
defaults = export_pack.principled_defaults()
m, bsdf = grain_material(bpy)
bsdf.inputs['Emission Strength'].default_value = 2.0
try:
    export_pack.material_entry(m, defaults)
    out = None
except export_pack.GraphError as e:
    out = [e.code, str(e)]
print('GRAPHJSON' + json.dumps(out, ensure_ascii=False))
`;
  const r = spawnSync(BLENDER, ['-b', '--factory-startup', '--python-exit-code', '1', '--python-expr', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const [errCode, message] = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('GRAPHJSON')).slice(9));
  assert.equal(errCode, 'contract.unsupported-input');
  assert.match(message, /grain 是自发光材质，节点图又用了物体坐标/);
});

test('节点图导出：两个物体共用一个网格、其中一个用物体坐标材质时，几何与实例矩阵和都用普通材质时逐字节相同', { skip: SKIP, timeout: 60000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'beiming-pack-shared-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const code = `
import contextlib, json, sys
sys.path.insert(0, ${JSON.stringify(HERE)})
import bpy, export_pack
${MATERIALS}
scene = bpy.context.scene
for o in list(scene.objects):
    bpy.data.objects.remove(o, do_unlink=True)
bpy.ops.object.camera_add(location=(0, -8, 2))
scene.camera = bpy.context.object
bpy.ops.mesh.primitive_cube_add(location=(-2, 0, 1), rotation=(0.2, 0, 0.4))
a = bpy.context.object
a.scale = (1.5, 0.8, 1.2)
b = bpy.data.objects.new('b', a.data)
scene.collection.objects.link(b)
b.location, b.scale = (2, 0, 1), (0.5, 2.0, 1.0)
plain = bpy.data.materials.new('shiny')
a.data.materials.append(None)
for obj in (a, b):
    obj.material_slots[0].link = 'OBJECT'
b.material_slots[0].material = plain
@contextlib.contextmanager
def pose(_f):
    yield
entities = [{'name': 'a', 'id': 1, 'class': 'part', '_roots': [a.name]}, {'name': 'b', 'id': 2, 'class': 'part', '_roots': [b.name]}]
job = lambda d: {'outDir': ${JSON.stringify(root)} + '/' + d, 'frames': [0], 'packId': 'pack:shared@1', 'label': 'shared', 'sourceSha256': '0' * 64}
other = bpy.data.materials.new('grain')
a.material_slots[0].material = other
export_pack.export_scene_pack(scene, entities, job('plain'), pose)
grain, _ = grain_material(bpy)
other.name = 'unused'
grain.name = 'grain'
a.material_slots[0].material = grain
export_pack.export_scene_pack(scene, entities, job('graph'), pose)
print('SHAREDOK')
`;
  const r = spawnSync(BLENDER, ['-b', '--factory-startup', '--python-exit-code', '1', '--python-expr', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const [plain, graph] = await Promise.all(['plain', 'graph'].map(async (d) => JSON.parse(await readFile(join(root, d, 'pack.json'), 'utf8'))));
  assert.ok(graph.materials.find((m) => m.name === 'grain').graph);
  assert.equal(plain.geometry.meshes.length, 1, '两个物体共用一个网格');
  for (const file of ['geometry.glb', 'instances.u32', 'frames/instances.f32']) {
    assert.ok((await readFile(join(root, 'plain', file))).equals(await readFile(join(root, 'graph', file))), `${file} 应逐字节相同`);
  }
});

test('实渲对照：Cycles 与核心对同一棵节点树渲出的漫反射颜色和法线一致', { skip: SKIP, timeout: 600000 }, async (t) => {
  const bin = coreRenderer();
  if (bin.skip) return t.skip(`没有编好的核心渲染程序：${bin.skip}`);
  const root = await mkdtemp(join(tmpdir(), 'beiming-parity-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = JSON.stringify({ core: bin, presets: PRESETS, out: root });
  const r = spawnSync(BLENDER, ['-b', '--factory-startup', '--python-exit-code', '1', '--python', join(HERE, 'cycles_parity.py'), '--', config],
    { encoding: 'utf8', maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, r.stderr.slice(-4000));
  const results = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('PARITY')).slice(6));
  // 门：漫反射颜色逐像素平均差。核心与 Cycles 在平涂材质上就差约 0.003（cal），错一处（例如组接口取了亮度）差 0.3 以上
  const COLOR = 0.015;
  // 法线：平面上两边几乎相同（约 0.001）；凹凸与常数法线上 Cycles 会把背离视线的法线拉回来、核心的凹凸偏导用光线锥估，
  // 两样都在核心一侧，量得 0.02 到 0.04；轴换错或凹凸方向反了差 0.5 以上
  const NORMAL = { c: 0.04, c0: 0.04, g: 0.05 };
  for (const row of results) {
    t.diagnostic(`${row.case}：${JSON.stringify(row.export ?? { color: row.color, normal: row.normal })}`);
    if (row.case === 'f') {
      assert.equal(row.export?.code, 'contract.unsupported-input', 'f：悬空的转接点接噪声的向量必须报不支持');
      assert.ok(Math.max(...row.cyclesColorStd) > 0.01, 'f：Cycles 用生成坐标，表面上的颜色有变化');
      continue;
    }
    assert.equal(row.export, undefined, `${row.case} 应能导出：${row.export?.message}`);
    assert.ok(row.pixels > 300, `${row.case} 的取样像素太少`);
    assert.ok(row.color.meanAbs < COLOR, `${row.case} 的颜色差 ${row.color.meanAbs}`);
    assert.ok(row.normal.meanAbs < (NORMAL[row.case] ?? 0.01), `${row.case} 的法线差 ${row.normal.meanAbs}`);
  }
  assert.deepEqual(results.map((x) => x.case).sort(), ['a1', 'a2', 'b', 'b0', 'c', 'c0', 'cal', 'd1', 'd2', 'd3', 'e', 'f', 'g', 'h']);
});
