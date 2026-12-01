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
  // 用物体坐标的网格不预乘缩放：顶点是 Blender 物体空间换成 Y 朝上（(x, y, z) → (x, z, -y)），缩放留在实例矩阵里
  const glb = await readFile(join(outDir, 'geometry.glb'));
  const doc = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
  const body = 20 + glb.readUInt32LE(12) + 8;
  const mesh = pack.geometry.meshes.findIndex((m) => m.name.includes('-wood_mesh-'));
  const view = doc.bufferViews[doc.accessors[doc.meshes[mesh].primitives[0].attributes.POSITION].bufferView];
  const got = new Set();
  for (let i = 0; i < view.byteLength; i += 12) got.add([0, 4, 8].map((o) => Math.round(glb.readFloatLE(body + view.byteOffset + i + o) * 1e4) / 1e4).join(','));
  const want = new Set();
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) want.add([x + 0.25, z + 0.75, -(y + 0.5)].map((v) => Math.round(v * 1e4) / 1e4 + 0).join(','));
  assert.deepEqual([...got].sort(), [...want].sort());
  const row = pack.instances.names.indexOf('wood');
  const mats = await readFile(join(outDir, pack.frames.instances.file));
  const norms = [0, 1, 2].map((c) => Math.hypot(...[0, 1, 2].map((r) => mats.readFloatLE(4 * (16 * row + 4 * c + r)))));
  assert.deepEqual(norms.map((n) => Math.round(n * 1e5) / 1e5), [2, 0.5, 1.5]);
  assert.ok(grain.graph.nodes.some((n) => n.type === 'mapping' && n.inputs.rotation[0] === Math.PI / 2));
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
