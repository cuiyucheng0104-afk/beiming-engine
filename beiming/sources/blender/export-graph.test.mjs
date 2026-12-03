// 场景包导出的材质节点图（graph）：真 Blender 建材质 → 导出 → 契约校验 → 核心读入。找不到 Blender 就跳过。
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
    attr = m.node_tree.nodes.new('ShaderNodeAttribute')
    attr.attribute_name = 'a'
    m.node_tree.links.new(attr.outputs['Fac'], bsdf.inputs['Roughness'])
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
      (e) => e.code === 'contract.unsupported-input' && /材质 waves 的节点 Attribute：attribute 登记为不支持/.test(e.message));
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

test('节点图导出：自发光材质与物体坐标节点图可正常导出（保持实例矩阵不摊平）', { skip: SKIP, timeout: 60000 }, () => {
  const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(HERE)})
import bpy, export_pack
${MATERIALS}
defaults = export_pack.principled_defaults()
m, bsdf = grain_material(bpy)
bsdf.inputs['Emission Strength'].default_value = 2.0
entry, unexp = export_pack.material_entry(m, defaults)
print('GRAPHJSON' + json.dumps([entry, unexp], ensure_ascii=False))
`;
  const r = spawnSync(BLENDER, ['-b', '--factory-startup', '--python-exit-code', '1', '--python-expr', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const [entry, unexp] = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('GRAPHJSON')).slice(9));
  assert.equal(entry.closure, 'surface');
  assert.equal(entry.params.emissionStrength, 2);
  assert.ok(entry.graph.nodes.some((n) => n.type === 'texture_coordinate'));
  assert.deepEqual(unexp, {});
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
  // 法线：平面上两边几乎相同（约 0.001）；统一 BOX 1.0px 滤波后 c/c0 实测约 0.007–0.009（凹凸偏转斜率收敛至 1.00 ± 0.02），
  // bevel_bump / bump_chain 约 0.008–0.011；常数法线 g 因背向拉回约 0.04；轴换错或凹凸方向反了差 0.5 以上
  const NORMAL = { c: 0.02, c0: 0.02, bevel_bump: 0.02, bump_chain: 0.02, g: 0.05 };
  // 光泽通道（高光等级、各向异性、切线）：glossyColor 实测 0.00013–0.00032，glossyDirect 实测 0.0016–0.0027；
  // 负对照（高光等级改回 0.5 使 glossyColor 差 0.028–0.045；关各向异性/去旋转/切线轴 X→Z 使 glossyDirect 差 0.076–0.166）
  const GLOSSY_COLOR = 0.005;
  const GLOSSY_DIRECT = 0.015;
  const NEG_SPEC = { n1_spec_hi: 'spec05', n1_spec_lo: 'spec05', n1_spec_link: 'spec05' };
  const NEG_DIR = { n1_aniso_metal: ['iso'], n1_aniso_diel: ['rot0', 'iso'], n1_tan_x: ['axisZ'], n1_tan_degen_yz: ['rot25', 'iso'], n1_tan_degen_yz_sx10: ['rot25', 'iso'] };
  const REFLECT_BUMP = new Set(['mirror_bump', 'glossy_bump_fg0', 'glossy_bump_fg', 'dielectric_bump_fg']);
  const SKIP_NORMAL_MIRROR = new Set(['mirror_bump', 'glossy_bump_fg0', 'glossy_bump_fg']);
  const maxMeanDiff = (ch) => Math.max(...ch.cycles.map((v, idx) => Math.abs(v - ch.core[idx])));
  for (const row of results) {
    const isDegen = row.case === 'n1_tan_degen_yz' || row.case === 'n1_tan_degen_yz_sx10';
    t.diagnostic(`${row.case}：${JSON.stringify(row.export ?? {
      color: row.color,
      normal: row.normal,
      ...(row.bumpSlope ? { bumpSlope: row.bumpSlope } : {}),
      ...(row.case.startsWith('n1_') || REFLECT_BUMP.has(row.case) ? {
        glossyColor: row.glossyColor,
        glossyDirect: row.glossyDirect,
        ...(REFLECT_BUMP.has(row.case) ? { glossyIndirect: row.glossyIndirect } : {}),
      } : {}),
      ...(row.negatives ? { negatives: row.negatives } : {}),
      ...(isDegen ? { coreGlossyDirectFinite: row.coreGlossyDirectFinite, coreGlossyDirectZeroFrac: row.coreGlossyDirectZeroFrac, ...(row.zeroTangent ? { zeroTangent: row.zeroTangent } : {}) } : {}),
    })}`);
    if (row.case === 'f') {
      assert.equal(row.export?.code, 'contract.unsupported-input', 'f：悬空的转接点接噪声的向量必须报不支持');
      assert.ok(Math.max(...row.cyclesColorStd) > 0.01, 'f：Cycles 用生成坐标，表面上的颜色有变化');
      continue;
    }
    if (row.case === 'n1_tan_uv') {
      assert.equal(row.export?.code, 'contract.unsupported-input', 'n1_tan_uv：UV_MAP 切线节点必须报不支持');
      assert.match(row.export?.message ?? '', /directionType uv_map/);
      continue;
    }
    assert.equal(row.export, undefined, `${row.case} 应能导出：${row.export?.message}`);
    assert.ok(row.pixels > 300, `${row.case} 的取样像素太少`);
    assert.ok(row.color.meanAbs < COLOR, `${row.case} 的颜色差 ${row.color.meanAbs}`);
    // 光滑金属镜面反射用例中 Cycles 的 Denoising Normal 会穿透镜面记被反射体法线，核心记首跳表面法线，改为在 glossyIndirect 上对拍反射凹凸
    if (!SKIP_NORMAL_MIRROR.has(row.case)) {
      assert.ok(row.normal.meanAbs < (NORMAL[row.case] ?? 0.01), `${row.case} 的法线差 ${row.normal.meanAbs}`);
    }
    if (row.case === 'c0' || row.case === 'c') {
      assert.ok(row.bumpSlope, `${row.case} 应输出凹凸偏转斜率`);
      for (const k of ['all', 'center', 'edge', 'rmsRatio']) {
        assert.ok(Math.abs(row.bumpSlope[k] - 1.0) <= 0.02, `${row.case} 凹凸偏转 ${k}=${row.bumpSlope[k]} 超出 1.00 ± 0.02`);
      }
    }
    if (row.case === 'ramp4' || row.case === 'ramp8') {
      assert.ok(row.color.meanAbs < 0.005, `${row.case} 多色标渐变颜色差 ${row.color.meanAbs}`);
      assert.ok(row.negatives.dropMid.color.meanAbs > 0.03, `${row.case} 去掉中间色标负对照应显著偏离：${row.negatives.dropMid.color.meanAbs}`);
    }
    if (row.case === 'bevel_bump') {
      assert.ok(row.negatives.dropBevel.normal.meanAbs > 0.012, `bevel_bump 去掉 Bevel 负对照应偏离：${row.negatives.dropBevel.normal.meanAbs}`);
      assert.ok(row.negatives.bevelOnly.normal.meanAbs > 0.08, `bevel_bump 去掉 Bump 负对照应显著偏离：${row.negatives.bevelOnly.normal.meanAbs}`);
    }
    if (row.case === 'bump_chain') {
      assert.ok(row.negatives.dropFirst.normal.meanAbs > 0.08, `bump_chain 去掉首级 Bump 负对照应显著偏离：${row.negatives.dropFirst.normal.meanAbs}`);
    }
    if (row.case === 'mirror_bump') {
      assert.ok(row.glossyIndirect.meanAbs < 0.03, `mirror_bump 反射凹凸 glossyIndirect 差 ${row.glossyIndirect.meanAbs}`);
      assert.ok(maxMeanDiff(row.glossyIndirect) < 0.01, `mirror_bump 反射均值差 ${maxMeanDiff(row.glossyIndirect)}`);
      assert.ok(row.negatives.flatTarget.glossyIndirect.meanAbs > 0.08, `mirror_bump 去掉目标凹凸负对照应显著偏离：${row.negatives.flatTarget.glossyIndirect.meanAbs}`);
    }
    if (row.case === 'glossy_bump_fg0') {
      assert.ok(row.glossyDirect.meanAbs < 0.005, `glossy_bump_fg0 直接光泽差 ${row.glossyDirect.meanAbs}`);
      assert.ok(maxMeanDiff(row.glossyIndirect) < 0.035, `glossy_bump_fg0 默认关滤光泽反射均值差 ${maxMeanDiff(row.glossyIndirect)}`);
      assert.ok(maxMeanDiff(row.negatives.flatTarget.glossyIndirect) > 0.05,
        `glossy_bump_fg0 去掉目标凹凸均值差应显著偏离：${maxMeanDiff(row.negatives.flatTarget.glossyIndirect)}`);
      assert.ok(row.vsFg1CoreMeanAbs > 0.05, `glossy_bump_fg0（filter_glossy=0）与 filter_glossy=1 应有明确区分：${row.vsFg1CoreMeanAbs}`);
    }
    if (row.case === 'glossy_bump_fg') {
      assert.ok(row.glossyDirect.meanAbs < 0.005, `glossy_bump_fg 直接光泽差 ${row.glossyDirect.meanAbs}`);
      assert.ok(row.glossyIndirect.meanAbs < 0.09, `glossy_bump_fg 粗糙反射凹凸差 ${row.glossyIndirect.meanAbs}`);
      assert.ok(maxMeanDiff(row.glossyIndirect) < 0.015, `glossy_bump_fg 粗糙反射均值差 ${maxMeanDiff(row.glossyIndirect)}`);
      assert.ok(row.negatives.flatTarget.glossyIndirect.meanAbs > row.glossyIndirect.meanAbs + 0.02,
        `glossy_bump_fg 去掉目标凹凸负对照应显著偏离：${row.negatives.flatTarget.glossyIndirect.meanAbs} vs ${row.glossyIndirect.meanAbs}`);
      assert.ok(maxMeanDiff(row.negatives.flatTarget.glossyIndirect) > 0.03,
        `glossy_bump_fg 去掉目标凹凸均值差应显著偏离：${maxMeanDiff(row.negatives.flatTarget.glossyIndirect)}`);
    }
    if (row.case === 'dielectric_bump_fg') {
      assert.ok(row.glossyColor.meanAbs < GLOSSY_COLOR, `dielectric_bump_fg 光泽颜色差 ${row.glossyColor.meanAbs}`);
      assert.ok(row.glossyDirect.meanAbs < 0.01, `dielectric_bump_fg 直接光泽差 ${row.glossyDirect.meanAbs}`);
      assert.ok(row.glossyIndirect.meanAbs < 0.14, `dielectric_bump_fg 混合电介质反射凹凸差 ${row.glossyIndirect.meanAbs}`);
      assert.ok(maxMeanDiff(row.glossyIndirect) < 0.015, `dielectric_bump_fg 混合电介质反射均值差 ${maxMeanDiff(row.glossyIndirect)}`);
      assert.ok(maxMeanDiff(row.negatives.flatTarget.glossyIndirect) > 0.025,
        `dielectric_bump_fg 去掉目标凹凸均值差应显著偏离：${maxMeanDiff(row.negatives.flatTarget.glossyIndirect)}`);
    }
    if (row.case.startsWith('n1_')) {
      assert.ok(row.glossyColor.meanAbs < GLOSSY_COLOR, `${row.case} 的光泽颜色差 ${row.glossyColor.meanAbs}`);
      assert.ok(row.glossyDirect.meanAbs < GLOSSY_DIRECT, `${row.case} 的光泽直接光差 ${row.glossyDirect.meanAbs}`);
      if (isDegen) {
        assert.equal(row.coreGlossyDirectFinite, true, `${row.case} 核心光泽直接光不得含 NaN/Inf`);
        assert.equal(row.coreGlossyDirectZeroFrac, 0, `${row.case} 不得出现置黑像素：zeroFrac=${row.coreGlossyDirectZeroFrac}`);
      }
      if (row.zeroTangent) {
        assert.equal(row.zeroTangent.finite, true, 'n1_tan_degen_yz 零切线不得含 NaN/Inf');
        assert.equal(row.zeroTangent.zeroFrac, 0, `n1_tan_degen_yz 零切线不得置黑：zeroFrac=${row.zeroTangent.zeroFrac}`);
        assert.ok(row.zeroTangent.glossyColor.meanAbs < GLOSSY_COLOR, `n1_tan_degen_yz 零切线光泽颜色差 ${row.zeroTangent.glossyColor.meanAbs}`);
        assert.ok(row.zeroTangent.glossyDirect.meanAbs < GLOSSY_DIRECT, `n1_tan_degen_yz 零切线光泽直接光差 ${row.zeroTangent.glossyDirect.meanAbs}`);
      }
      if (row.case in NEG_SPEC) {
        const neg = row.negatives[NEG_SPEC[row.case]];
        assert.ok(neg.glossyColor.meanAbs > 0.02, `${row.case} 负对照应使光泽颜色显著偏离：${neg.glossyColor.meanAbs}`);
      }
      for (const nk of NEG_DIR[row.case] ?? []) {
        const neg = row.negatives[nk];
        assert.ok(neg.glossyDirect.meanAbs > 0.05, `${row.case} 负对照 ${nk} 应使光泽直接光显著偏离：${neg.glossyDirect.meanAbs}`);
      }
    }
  }
  assert.deepEqual(results.map((x) => x.case).sort(), [
    'a1', 'a2', 'b', 'b0', 'bc', 'bevel_bump', 'bump_chain', 'c', 'c0', 'cal', 'd1', 'd2', 'd3', 'dielectric_bump_fg', 'e', 'f', 'g',
    'glossy_bump_fg', 'glossy_bump_fg0', 'h', 'i', 'j', 'k', 'l', 'm', 'mirror_bump',
    'n1_aniso_diel', 'n1_aniso_metal', 'n1_spec_hi', 'n1_spec_link', 'n1_spec_lo', 'n1_tan_degen_yz', 'n1_tan_degen_yz_sx10', 'n1_tan_uv', 'n1_tan_x',
    'ramp4', 'ramp8',
  ]);
});

const DEFAULT_PRINCIPLED_ENTRY = `import bpy


def build(ctx):
    scene = bpy.context.scene
    bpy.ops.object.camera_add(location=(0, -6, 2))
    scene.camera = bpy.context.object
    bpy.ops.mesh.primitive_cube_add(location=(0, 0, 1))
    cube = bpy.context.object
    m = bpy.data.materials.new('default_principled')
    m.use_nodes = True
    cube.data.materials.append(m)
    bpy.ops.object.light_add(type='POINT', location=(2, -2, 4))
    lamp = bpy.context.object
    lamp.name = 'fill'
    lamp.data.energy = 100.0
    return {'entities': [{'name': 'cube', 'class': 'part', 'objects': [cube]}]}
`;

const SUPPORTED_VALUES_ENTRY = `import bpy


def build(ctx):
    scene = bpy.context.scene
    bpy.ops.object.camera_add(location=(0, -6, 2))
    scene.camera = bpy.context.object
    bpy.ops.mesh.primitive_cube_add(location=(0, 0, 1))
    cube = bpy.context.object
    m = bpy.data.materials.new('supported_mat')
    m.use_nodes = True
    t = m.node_tree
    bsdf = next(n for n in t.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Base Color'].default_value = (0.2, 0.4, 0.6, 1.0)
    bsdf.inputs['Metallic'].default_value = 0.75
    bsdf.inputs['Roughness'].default_value = 0.25
    bsdf.inputs['Emission Color'].default_value = (0.9, 0.3, 0.1, 1.0)
    bsdf.inputs['Emission Strength'].default_value = 3.0
    bevel = t.nodes.new('ShaderNodeBevel')
    t.links.new(bevel.outputs['Normal'], bsdf.inputs['Normal'])
    cube.data.materials.append(m)
    return {'entities': [{'name': 'cube', 'class': 'part', 'objects': [cube]}]}
`;

const IGNORED_VALUE_ENTRY = `import bpy


def build(ctx):
    scene = bpy.context.scene
    bpy.ops.object.camera_add(location=(0, -6, 2))
    scene.camera = bpy.context.object
    bpy.ops.mesh.primitive_cube_add(location=(0, 0, 1))
    cube = bpy.context.object
    m = bpy.data.materials.new('coat_bad')
    m.use_nodes = True
    bsdf = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Coat Weight'].default_value = 0.5
    cube.data.materials.append(m)
    return {'entities': [{'name': 'cube', 'class': 'part', 'objects': [cube]}]}
`;

const IGNORED_LINK_ENTRY = `import bpy


def build(ctx):
    scene = bpy.context.scene
    bpy.ops.object.camera_add(location=(0, -6, 2))
    scene.camera = bpy.context.object
    bpy.ops.mesh.primitive_cube_add(location=(0, 0, 1))
    cube = bpy.context.object
    m = bpy.data.materials.new('coat_link')
    m.use_nodes = True
    t = m.node_tree
    bsdf = next(n for n in t.nodes if n.type == 'BSDF_PRINCIPLED')
    cam = t.nodes.new('ShaderNodeCameraData')
    t.links.new(cam.outputs['View Distance'], bsdf.inputs['Coat Weight'])
    cube.data.materials.append(m)
    return {'entities': [{'name': 'cube', 'class': 'part', 'objects': [cube]}]}
`;

const EMISSION_LINK_ENTRY = `import bpy


def build(ctx):
    scene = bpy.context.scene
    bpy.ops.object.camera_add(location=(0, -6, 2))
    scene.camera = bpy.context.object
    bpy.ops.mesh.primitive_cube_add(location=(0, 0, 1))
    cube = bpy.context.object
    m = bpy.data.materials.new('em_link')
    m.use_nodes = True
    t = m.node_tree
    bsdf = next(n for n in t.nodes if n.type == 'BSDF_PRINCIPLED')
    cam = t.nodes.new('ShaderNodeCameraData')
    t.links.new(cam.outputs['View Distance'], bsdf.inputs['Emission Color'])
    # 强度为 0 时 Cycles 不发光，颜色连什么都不影响画面；开着自发光时连线才算不支持
    bsdf.inputs['Emission Strength'].default_value = 2.0
    cube.data.materials.append(m)
    return {'entities': [{'name': 'cube', 'class': 'part', 'objects': [cube]}]}
`;

// 4.5 存的全默认材质追加进 5.2.3 后，旧节点保留 Subsurface Scale = 0.05（新节点默认 0.005）。
// 本机没有 4.5，用脚本把这个输入设成旧默认值来模拟；次表面权重是 0，导出结果必须和全默认材质逐字节相同（只有记脚本哈希的 source.sha256 不同）
const LEGACY_SUBSURFACE_ENTRY = DEFAULT_PRINCIPLED_ENTRY.replace(
  "    m.use_nodes = True\n",
  "    m.use_nodes = True\n    next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED').inputs['Subsurface Scale'].default_value = 0.05\n",
);

const DEFAULT_PRINCIPLED_FILES = ['frames/camera.f32', 'frames/instances.f32', 'frames/lights.f32', 'geometry.glb', 'instances.u32', 'pack.json'];
// 改动前对 DEFAULT_PRINCIPLED_ENTRY（全默认未连线 Principled BSDF）的六文件基线摘要（Blender 5.2.3 精确摘要与版本号归一化摘要）。
const DEFAULT_PRINCIPLED_DIGEST_523 = 'sha256:0554ac8432cf8a3c85ec5096073f2a6f9264f506ae10596d7e34698da383af66';
const DEFAULT_PRINCIPLED_DIGEST_NORMALIZED = 'sha256:2b9e6182d702ec4c9cda8a4fdb361d304ab49b69d8177857dbf71cd1957c4285';

// sourceSha：source.sha256 记的是建场景脚本本身的哈希，脚本不同它必然不同，比较材质效果时把它也归一
async function normalizedPackDigest(dir, { sourceSha = false } = {}) {
  const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const lines = [];
  for (const name of DEFAULT_PRINCIPLED_FILES) {
    let bytes = await readFile(join(dir, name));
    if (name === 'pack.json') {
      let text = bytes.toString('utf8').replace(/"blender": "[^"]+"/, '"blender": "0.0.0"');
      if (sourceSha) text = text.replace(/("source": \{[^}]*"sha256": ")[0-9a-f]{64}"/, (_, head) => `${head}${'0'.repeat(64)}"`);
      bytes = Buffer.from(text, 'utf8');
    }
    lines.push(`${sha(bytes)}  ${name}\n`);
  }
  return `sha256:${sha(lines.join(''))}`;
}

test('Principled BSDF 材质输入：全默认导出与改前逐字节相同，核心认的输入改值不报，被忽略输入改值或连线报不支持', { skip: SKIP, timeout: 120000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'beiming-pack-principled-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'default.py'), DEFAULT_PRINCIPLED_ENTRY);
  await writeFile(join(root, 'supported.py'), SUPPORTED_VALUES_ENTRY);
  await writeFile(join(root, 'ignored-value.py'), IGNORED_VALUE_ENTRY);
  await writeFile(join(root, 'ignored-link.py'), IGNORED_LINK_ENTRY);
  await writeFile(join(root, 'emission-link.py'), EMISSION_LINK_ENTRY);
  await writeFile(join(root, 'legacy.py'), LEGACY_SUBSURFACE_ENTRY);
  const src = await startSource({ blenderBin: BLENDER, device: 'cpu', limitMs: 60000 });
  try {
    const open = (id, entry) => src.open(
      { film: 'defmat', output: { size: [160, 90], fps: '24/1' }, shot: { id, in: 0, out: 1, source: 'blender', host: 'cycles', mode: 'build-script', entry, colorRef: 'scene', seed: 1 } },
      { lock: null, tier: 'final', filmDir: root, workspace: root },
    );

    const defSession = await open('defmat', 'default.py');
    const opts = { frames: [0], packId: 'pack:defmat@1', label: 'defmat' };
    const pass1 = await defSession.exportScenePack({ ...opts, outDir: join(root, 'def-1') });
    const pass2 = await defSession.exportScenePack({ ...opts, outDir: join(root, 'def-2') });
    const defVerified = await verifyScenePackDir(pass1.outDir, { blenderStats: pass1.stats, secondPassDir: pass2.outDir });
    assert.deepEqual(defVerified.pack.ext['blender.unexported'], {});
    assert.equal(await normalizedPackDigest(pass1.outDir), DEFAULT_PRINCIPLED_DIGEST_NORMALIZED);
    if (defVerified.pack.source.blender === '5.2.3') {
      assert.equal(pass1.digest, DEFAULT_PRINCIPLED_DIGEST_523);
    }
    await defSession.close();

    assert.notEqual(LEGACY_SUBSURFACE_ENTRY, DEFAULT_PRINCIPLED_ENTRY);
    const legacySession = await open('defmat', 'legacy.py');
    const legacy = await legacySession.exportScenePack({ ...opts, outDir: join(root, 'legacy') });
    assert.equal(await normalizedPackDigest(legacy.outDir, { sourceSha: true }), await normalizedPackDigest(pass1.outDir, { sourceSha: true }));
    await legacySession.close();

    const supSession = await open('supmat', 'supported.py');
    const sup = await supSession.exportScenePack({ frames: [0], packId: 'pack:supmat@1', label: 'supmat', outDir: join(root, 'sup') });
    const supVerified = await verifyScenePackDir(sup.outDir, { blenderStats: sup.stats });
    const supMat = supVerified.pack.materials.find((m) => m.name === 'supported_mat');
    assert.equal(supMat.params.metallic, 0.75);
    assert.equal(supMat.params.roughness, 0.25);
    assert.equal(supMat.params.emissionStrength, 3);
    assert.equal(supMat.params.emissionColor.length, 3);
    assert.deepEqual(supMat.pattern.map((n) => n.node), ['bevel']);
    assert.deepEqual(supVerified.pack.ext['blender.unexported'], {});
    await supSession.close();

    const badVal = await open('badval', 'ignored-value.py');
    await assert.rejects(
      badVal.exportScenePack({ frames: [0], packId: 'pack:badval@1', label: 'badval', outDir: join(root, 'badval') }),
      (e) => e.code === 'contract.unsupported-input' && /coat_bad/.test(e.message) && /Coat Weight/.test(e.message),
    );
    await badVal.close();

    const badLink = await open('badlink', 'ignored-link.py');
    await assert.rejects(
      badLink.exportScenePack({ frames: [0], packId: 'pack:badlink@1', label: 'badlink', outDir: join(root, 'badlink') }),
      (e) => e.code === 'contract.unsupported-input' && /coat_link/.test(e.message) && /Coat Weight/.test(e.message),
    );
    await badLink.close();

    const emLinkSession = await open('emlink', 'emission-link.py');
    const emLink = await emLinkSession.exportScenePack({ frames: [0], packId: 'pack:emlink@1', label: 'emlink', outDir: join(root, 'emlink') });
    const emLinkVerified = await verifyScenePackDir(emLink.outDir, { blenderStats: emLink.stats });
    const emLinkMat = emLinkVerified.pack.materials.find((m) => m.name === 'em_link');
    assert.equal(emLinkMat.params.emissionStrength, 2);
    assert.ok(emLinkMat.graph?.outputs?.emissionColor);
    await emLinkSession.close();
  } finally {
    await src.stop();
  }
});

test('Principled BSDF 材质输入：全部忽略输入按 Blender 节点默认值逐项核对，改值或连线（含节点图与固定链）均报不支持', { skip: SKIP, timeout: 60000 }, () => {
  const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(HERE)})
import bpy, export_pack
${MATERIALS}

defaults = export_pack.principled_defaults()
probe = bpy.data.materials.new('probe_defaults')
probe.use_nodes = True
probe_bsdf = next(n for n in probe.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
fresh_defaults = {s.identifier: export_pack.constant(s) for s in probe_bsdf.inputs if hasattr(s, 'default_value')}
assert defaults == fresh_defaults, 'principled_defaults 必须与新建 Principled BSDF 节点的默认值一致'

recognized = set(export_pack.NODE_GRAPH.PRINCIPLED) | {'Thin Wall'}
assert recognized == {'Base Color', 'Metallic', 'Roughness', 'Normal', 'IOR', 'Transmission Weight', 'Specular Tint', 'Thin Wall', 'Subsurface Weight', 'Subsurface Radius', 'Subsurface Scale', 'Subsurface IOR', 'Subsurface Anisotropy', 'Specular IOR Level', 'Anisotropic', 'Anisotropic Rotation', 'Tangent', 'Emission Color', 'Emission Strength'}
assert (set(export_pack.NODE_GRAPH.PRINCIPLED.values()) | set(export_pack.NODE_GRAPH.GLASS.values()) | set(export_pack.NODE_GRAPH.REFRACTION.values()) | set(export_pack.NODE_GRAPH.SUBSURFACE.values()) | set(export_pack.NODE_GRAPH.TRANSLUCENT.values()) | set(export_pack.NODE_GRAPH.EMISSION.values()) | set(export_pack.NODE_GRAPH.TRANSPARENT.values()) | {'surface'}) == set(export_pack.CAPS['outputs'])

def mutate(socket):
    v = export_pack.constant(socket)
    if socket.type == 'BOOLEAN':
        socket.default_value = not v
    elif socket.type == 'RGBA':
        socket.default_value = (0.5 if v[0] >= 0.8 else 0.9, v[1], v[2], v[3])
    elif socket.type == 'VECTOR':
        socket.default_value = (v[0] - 0.25 if v[0] >= 0.5 else v[0] + 0.25, v[1], v[2])
    else:
        socket.default_value = v - 0.1 if v >= 0.5 else v + 0.1
    assert export_pack.constant(socket) != v, f'{socket.identifier} 改值后被钳回默认值'

def try_entry(m):
    try:
        export_pack.material_entry(m, defaults)
        return None
    except export_pack.GraphError as e:
        return [e.code, str(e)]

checked_values = {}
for s in probe_bsdf.inputs:
    if s.identifier in recognized or not s.enabled:
        continue
    m = bpy.data.materials.new(f'mat_{s.identifier}')
    m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    assert try_entry(m) is None, f'{s.identifier} 默认值不应报错'
    # 从属输入只在控制它的权重不为零时才影响画面，先把权重打开
    for g in export_pack.PRINCIPLED_GATES.get(s.identifier, ()):
        b.inputs[g].default_value = 500.0 if g == 'Thin Film Thickness' else 0.5
    mutate(b.inputs[s.identifier])
    if s.identifier == 'Thin Film Thickness':
        # 0.1 纳米以内 Cycles 不启用薄膜，改到阈值以外才算改动
        b.inputs[s.identifier].default_value = 500.0
    checked_values[s.identifier] = [m.name, try_entry(m)]

# 切到 RANDOM_WALK_SKIN 后启用的 Subsurface IOR 已由 N2b 支持，改值应正常导出（不报错）
skin = bpy.data.materials.new('skin_ior')
skin.use_nodes = True
skin_bsdf = next(n for n in skin.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
skin_bsdf.subsurface_method = 'RANDOM_WALK_SKIN'
assert skin_bsdf.inputs['Subsurface IOR'].enabled
assert try_entry(skin) is None
skin_bsdf.inputs['Subsurface Weight'].default_value = 0.5
mutate(skin_bsdf.inputs['Subsurface IOR'])
assert try_entry(skin) is None, 'N2b 支持 Subsurface IOR，不应再报错'

# 带节点图（graph）和带固定链（pattern）的材质改了被忽略的值也必须报不支持
gmat, gbsdf = grain_material(bpy)
gmat.name = 'grain_coat'
gbsdf.inputs['Coat Weight'].default_value = 0.25
graph_ignored_val = try_entry(gmat)

imat = ink_material(bpy)
imat.name = 'ink_sheen'
ibsdf = next(n for n in imat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
ibsdf.inputs['Sheen Weight'].default_value = 0.2
pattern_ignored_val = try_entry(imat)

# 给被忽略输入和自发光强度连线（纯材质与带节点图两种路径）
lmat = bpy.data.materials.new('link_alpha')
lmat.use_nodes = True
lt = lmat.node_tree
lbsdf = next(n for n in lt.nodes if n.type == 'BSDF_PRINCIPLED')
lcam = lt.nodes.new('ShaderNodeCameraData')
lt.links.new(lcam.outputs['View Distance'], lbsdf.inputs['Alpha'])
plain_ignored_link = try_entry(lmat)

lgmat, lgbsdf = grain_material(bpy)
lgmat.name = 'grain_alpha'
lgcam = lgmat.node_tree.nodes.new('ShaderNodeCameraData')
lgmat.node_tree.links.new(lgcam.outputs['View Distance'], lgbsdf.inputs['Alpha'])
graph_ignored_link = try_entry(lgmat)

esmat = bpy.data.materials.new('link_em_strength')
esmat.use_nodes = True
est = esmat.node_tree
esbsdf = next(n for n in est.nodes if n.type == 'BSDF_PRINCIPLED')
esbsdf.inputs['Emission Color'].default_value = (0.8, 0.2, 0.1, 1.0)
escam = est.nodes.new('ShaderNodeCameraData')
est.links.new(escam.outputs['View Distance'], esbsdf.inputs['Emission Strength'])
emission_strength_link = export_pack.material_entry(esmat, defaults)[0]

print('PRINCIPLEDJSON' + json.dumps({
    'checkedValues': checked_values,
    'graphIgnoredVal': graph_ignored_val,
    'patternIgnoredVal': pattern_ignored_val,
    'plainIgnoredLink': plain_ignored_link,
    'graphIgnoredLink': graph_ignored_link,
    'emissionStrengthLink': emission_strength_link,
}, ensure_ascii=False))
`;
  const r = spawnSync(BLENDER, ['-b', '-noaudio', '--factory-startup', '--python-exit-code', '1', '--python-expr', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const data = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('PRINCIPLEDJSON')).slice(14));
  const entries = Object.entries(data.checkedValues);
  assert.ok(entries.length >= 12, `应覆盖全部启用的忽略输入，实际 ${entries.length}`);
  for (const [inputName, [matName, err]] of entries) {
    assert.ok(Array.isArray(err), `修改 ${inputName} 必须报错，实际通过了`);
    assert.equal(err[0], 'contract.unsupported-input', inputName);
    assert.ok(err[1].includes(matName) && err[1].includes(inputName), `${inputName}: ${err[1]}`);
  }
  assert.equal(data.graphIgnoredVal?.[0], 'contract.unsupported-input');
  assert.ok(data.graphIgnoredVal?.[1].includes('grain_coat') && data.graphIgnoredVal?.[1].includes('Coat Weight'));
  assert.equal(data.patternIgnoredVal?.[0], 'contract.unsupported-input');
  assert.ok(data.patternIgnoredVal?.[1].includes('ink_sheen') && data.patternIgnoredVal?.[1].includes('Sheen Weight'));
  assert.equal(data.plainIgnoredLink?.[0], 'contract.unsupported-input');
  assert.ok(data.plainIgnoredLink?.[1].includes('link_alpha') && data.plainIgnoredLink?.[1].includes('Alpha'));
  assert.equal(data.graphIgnoredLink?.[0], 'contract.unsupported-input');
  assert.ok(data.graphIgnoredLink?.[1].includes('grain_alpha') && data.graphIgnoredLink?.[1].includes('Alpha'));
  assert.equal(data.emissionStrengthLink?.closure, 'surface');
  assert.ok(data.emissionStrengthLink?.graph?.outputs?.emissionStrength);
  assert.ok(Math.abs(data.emissionStrengthLink?.params?.emissionColor?.[0] - 0.8) < 1e-5);
});

test('Principled BSDF 材质输入：单精度误差与权重为零的从属输入不报，权重非零或连了线时照报', { skip: SKIP, timeout: 60000 }, () => {
  const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(HERE)})
import bpy, numpy as np, export_pack

defaults = export_pack.principled_defaults()

def fresh(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    return m, next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')

def try_entry(m):
    try:
        export_pack.material_entry(m, defaults)
        return None
    except export_pack.GraphError as e:
        return [e.code, str(e)]

def ulp_up(x):
    return float(np.nextafter(np.float32(x), np.float32(np.inf)))

out = {}

# 差一个单精度步长：不受权重控制的忽略输入（标量）
m, b = fresh('ulp')
b.inputs['Diffuse Roughness'].default_value = ulp_up(b.inputs['Diffuse Roughness'].default_value)
b.inputs['Alpha'].default_value = float(np.nextafter(np.float32(b.inputs['Alpha'].default_value), np.float32(0)))
assert export_pack.constant(b.inputs['Diffuse Roughness']) != defaults['Diffuse Roughness']
out['ulp'] = try_entry(m)
# 审查给的例子：单精度算 0.1 × 0.3 当清漆粗糙度，和默认 0.03 只差一个步长；打开清漆后也不该报
m, b = fresh('ulp_coat')
b.inputs['Coat Weight'].default_value = 0.0
b.inputs['Coat Roughness'].default_value = float(np.float32(0.1) * np.float32(0.3))
out['ulpCoatRoughness'] = [export_pack.constant(b.inputs['Coat Roughness']) != defaults['Coat Roughness'],
                           export_pack.same_value(defaults['Coat Roughness'], export_pack.constant(b.inputs['Coat Roughness']))]
out['ulpCoatZero'] = try_entry(m)

# 权重为零：从属输入取任意值都不报
m, b = fresh('gated_any')
b.subsurface_method = 'RANDOM_WALK_SKIN'
for s in b.inputs:
    if s.identifier not in export_pack.PRINCIPLED_GATES or not s.enabled:
        continue
    if s.type == 'BOOLEAN':
        s.default_value = True
    elif s.type in ('RGBA', 'VECTOR'):
        s.default_value = [0.37] * len(s.default_value)
    else:
        s.default_value = 7.25
out['gatedZero'] = try_entry(m)
out['gatedZeroUnexported'] = export_pack.material_entry(m, defaults)[1]

# 4.5 的旧默认值（模拟）：Subsurface Scale = 0.05，次表面权重 0
m, b = fresh('legacy_45')
b.inputs['Subsurface Scale'].default_value = 0.05
out['legacy'] = try_entry(m)

# 同一个从属输入，权重非零时改值会报（错误里写出从属输入名）；N2b 支持的次表面输入在权重非零时正常导出
m, b = fresh('coat_on')
b.inputs['Coat Weight'].default_value = 0.5
b.inputs['Coat Roughness'].default_value = 0.2
out['weightOn'] = try_entry(m)
m, b = fresh('sheen_on')
b.inputs['Sheen Weight'].default_value = 0.5
b.inputs['Sheen Roughness'].default_value = 0.2
out['sheenWeightOn'] = try_entry(m)
m, b = fresh('sss_on')
b.inputs['Subsurface Weight'].default_value = 0.5
b.inputs['Subsurface Scale'].default_value = 0.05
out['sssWeightOn'] = try_entry(m)

# 权重连了线：按可能不为零处理，从属输入改值照报
m, b = fresh('coat_linked')
cam = m.node_tree.nodes.new('ShaderNodeCameraData')
m.node_tree.links.new(cam.outputs['View Distance'], b.inputs['Coat Weight'])
b.inputs['Coat Roughness'].default_value = 0.2
out['weightLinked'] = try_entry(m)

# 自发光强度为 0 时颜色连线不影响画面，不报
m, b = fresh('em_off_link')
cam = m.node_tree.nodes.new('ShaderNodeCameraData')
m.node_tree.links.new(cam.outputs['View Distance'], b.inputs['Emission Color'])
out['emissionOffLink'] = try_entry(m)

print('GATEJSON' + json.dumps(out, ensure_ascii=False))
`;
  const r = spawnSync(BLENDER, ['-b', '-noaudio', '--factory-startup', '--python-exit-code', '1', '--python-expr', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const data = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('GATEJSON')).slice(8));
  assert.equal(data.ulp, null);
  assert.deepEqual(data.ulpCoatRoughness, [true, true]);
  assert.equal(data.ulpCoatZero, null);
  assert.equal(data.gatedZero, null);
  // 自发光颜色是核心认的输入，强度为 0 时照旧只记进 unexported（与改前一致），不报错
  assert.deepEqual(Object.keys(data.gatedZeroUnexported), ['Emission Color']);
  assert.equal(data.legacy, null);
  for (const [key, mat, input] of [['weightOn', 'coat_on', 'Coat Roughness'], ['sheenWeightOn', 'sheen_on', 'Sheen Roughness'], ['weightLinked', 'coat_linked', 'Coat Roughness']]) {
    assert.equal(data[key]?.[0], 'contract.unsupported-input', key);
    assert.ok(data[key][1].includes(mat) && data[key][1].includes(input), `${key}: ${data[key][1]}`);
  }
  assert.equal(data.sssWeightOn, null);
  assert.ok(data.weightLinked[1].includes('Coat Weight'));
  assert.equal(data.emissionOffLink, null);
});

// 核心认的输入（底色、金属度、粗糙度、法线、自发光）原值导出，不经过容差：几组非默认值，含微小强度配大颜色、
// 只差一个单精度步长的颜色，导出结果必须与加入不支持输入检查之前的导出器逐字节相同
const SUPPORTED_INPUTS_PY = (dir) => `
import hashlib, json, sys
sys.path.insert(0, ${JSON.stringify(dir)})
import bpy, numpy as np, export_pack

defaults = export_pack.principled_defaults()

def fresh(name, values):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    t = m.node_tree
    b = next(n for n in t.nodes if n.type == 'BSDF_PRINCIPLED')
    for k, v in values.items():
        b.inputs[k].default_value = v
    return m, t, b

def down(x):
    return float(np.nextafter(np.float32(x), np.float32(0)))

cases = [
    ('tiny_strength', {'Emission Strength': 4e-7, 'Emission Color': (1e7, 0, 0, 1)}),
    ('ulp_emission', {'Emission Strength': 2.0, 'Emission Color': (down(1.0), 1.0, 1.0, 1.0)}),
    ('ulp_alpha_emission', {'Emission Strength': 1.5, 'Emission Color': (0.25, 0.5, 0.75, down(1.0))}),
    ('dark_emission', {'Emission Strength': 0.0, 'Emission Color': (0.1, 0.2, 0.3, 1.0)}),
    ('ulp_base', {'Base Color': (down(0.8), 0.8, 0.8, 1.0), 'Metallic': 1e-7, 'Roughness': down(0.5)}),
    ('plain', {'Base Color': (0.2, 0.4, 0.6, 1.0), 'Metallic': 0.75, 'Roughness': 0.25, 'Emission Strength': 3.0}),
]
out = []
for name, values in cases:
    m, t, b = fresh(name, values)
    out.append([name, export_pack.material_entry(m, defaults)])
m, t, b = fresh('bevel_emission', {'Emission Strength': 4e-7, 'Emission Color': (0.5, 0.25, 0.125, 1.0)})
t.links.new(t.nodes.new('ShaderNodeBevel').outputs['Normal'], b.inputs['Normal'])
out.append(['bevel_emission', export_pack.material_entry(m, defaults)])
text = json.dumps(out, sort_keys=True)
print('SUPJSON' + json.dumps({'sha': hashlib.sha256(text.encode()).hexdigest(), 'out': out}))
`;
// 加入不支持输入检查之前（87bc7864）与加入时（dbb8191a）的导出器在 Blender 5.2.3 上跑出的同一组结果
const SUPPORTED_INPUTS_SHA = '477c5e5873b70730c26b6d2979093d8f48bc077c62328cc61e0d536a12f73cda';

test('Principled BSDF 材质输入：核心认的输入原值导出，与加入不支持输入检查之前逐字节相同', { skip: SKIP, timeout: 60000 }, () => {
  const r = spawnSync(BLENDER, ['-b', '-noaudio', '--factory-startup', '--python-exit-code', '1', '--python-expr', SUPPORTED_INPUTS_PY(HERE)], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const data = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('SUPJSON')).slice(7));
  const tiny = Object.fromEntries(data.out)['tiny_strength'][0].params;
  // Cycles 的发光是颜色 × 强度 ≈ (4, 0, 0)：强度与颜色都要原样写进场景包
  assert.equal(Math.fround(tiny.emissionStrength), Math.fround(4e-7));
  assert.deepEqual(tiny.emissionColor, [1e7, 0, 0]);
  assert.equal(data.sha, SUPPORTED_INPUTS_SHA, JSON.stringify(data.out));
});

test('Principled BSDF 材质输入：薄膜厚度 0.1 纳米以内不启用薄膜、只读 RGB 的颜色不比第 4 个分量', { skip: SKIP, timeout: 60000 }, () => {
  const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(HERE)})
import bpy, numpy as np, export_pack

defaults = export_pack.principled_defaults()

def entry(name, values):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    for k, v in values.items():
        b.inputs[k].default_value = v
    try:
        export_pack.material_entry(m, defaults)
        return None
    except export_pack.GraphError as e:
        return [e.code, str(e)]

f32_cutoff = float(np.float32(0.1))
above = float(np.nextafter(np.float32(0.1), np.float32(1)))
print('TFJSON' + json.dumps({
    'filmAtCutoff': entry('film_cut', {'Thin Film Thickness': f32_cutoff, 'Thin Film IOR': 2.0}),
    'filmNegative': entry('film_neg', {'Thin Film Thickness': -3.0, 'Thin Film IOR': 2.0}),
    'filmAbove': entry('film_above', {'Thin Film Thickness': above, 'Thin Film IOR': 2.0}),
    'specAlpha': entry('spec_alpha', {'Specular Tint': (1.0, 1.0, 1.0, 0.3)}),
    'specRed': entry('spec_red', {'Specular Tint': (0.7, 1.0, 1.0, 1.0)}),
    'specRedParams': (lambda: (
        m := bpy.data.materials.new('spec_red_p'),
        setattr(m, 'use_nodes', True),
        b := next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'),
        setattr(b.inputs['Specular Tint'], 'default_value', (0.7, 1.0, 1.0, 1.0)),
        export_pack.material_entry(m, defaults)[0]['params'],
    )[-1])(),
    'coatAlpha': entry('coat_alpha', {'Coat Weight': 0.5, 'Coat Tint': (1.0, 1.0, 1.0, 0.3)}),
    'coatGreen': entry('coat_green', {'Coat Weight': 0.5, 'Coat Tint': (1.0, 0.6, 1.0, 1.0)}),
    'sheenAlpha': entry('sheen_alpha', {'Sheen Weight': 0.5, 'Sheen Tint': (1.0, 1.0, 1.0, 0.3)}),
    'sheenBlue': entry('sheen_blue', {'Sheen Weight': 0.5, 'Sheen Tint': (1.0, 1.0, 0.2, 1.0)}),
}, ensure_ascii=False))
`;
  const r = spawnSync(BLENDER, ['-b', '-noaudio', '--factory-startup', '--python-exit-code', '1', '--python-expr', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const data = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('TFJSON')).slice(6));
  assert.equal(data.filmAtCutoff, null);
  assert.equal(data.filmNegative, null);
  assert.equal(data.filmAbove?.[0], 'contract.unsupported-input');
  assert.ok(data.filmAbove[1].includes('Thin Film Thickness') && data.filmAbove[1].includes('Thin Film IOR'), data.filmAbove[1]);
  assert.equal(data.specAlpha, null);
  assert.equal(data.specRed, null);
  assert.ok(Math.abs(data.specRedParams.specularTint[0] - 0.7) < 1e-6);
  // 权重打开本身就报；只改第 4 个分量的颜色不能出现在报错里，改了 RGB 的要出现
  for (const [key, input, listed] of [['coatAlpha', 'Coat Tint', false], ['coatGreen', 'Coat Tint', true], ['sheenAlpha', 'Sheen Tint', false], ['sheenBlue', 'Sheen Tint', true]]) {
    assert.equal(data[key]?.[0], 'contract.unsupported-input', key);
    assert.equal(data[key][1].includes(input), listed, `${key}: ${data[key][1]}`);
  }
});

const SPEC_ANISO_TAN_ENTRY = `import bpy, numpy as np


def build(ctx):
    scene = bpy.context.scene
    bpy.ops.object.camera_add(location=(0, -8, 2))
    scene.camera = bpy.context.object
    bpy.ops.object.light_add(type='POINT', location=(2, -4, 4))
    bpy.context.object.data.energy = 200.0
    entities = []

    def add_cube(name, loc, mat, scale=(1, 1, 1), asym=False):
        bpy.ops.mesh.primitive_cube_add(location=loc)
        obj = bpy.context.object
        obj.name = name
        obj.scale = scale
        if asym:
            for v in obj.data.vertices:
                v.co = (v.co.x * 1.5 + 0.3, v.co.y * 0.5 - 0.2, v.co.z * 2.0 + 0.4)
            obj.data.update()
        obj.data.materials.append(mat)
        entities.append({'name': name, 'class': 'part', 'objects': [obj]})
        return obj

    def new_mat(name):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        return m, m.node_tree, next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')

    m1, _, b1 = new_mat('spec_over')
    b1.inputs['Specular IOR Level'].default_value = 1.25
    add_cube('c1', (-6, 0, 1), m1)

    m2, _, b2 = new_mat('spec_zero')
    b2.inputs['Specular IOR Level'].default_value = 0.0
    add_cube('c2', (-4, 0, 1), m2)

    m3, t3, b3 = new_mat('spec_linked')
    co3 = t3.nodes.new('ShaderNodeTexCoord')
    nz3 = t3.nodes.new('ShaderNodeTexNoise')
    t3.links.new(co3.outputs['Object'], nz3.inputs['Vector'])
    t3.links.new(nz3.outputs['Fac'], b3.inputs['Specular IOR Level'])
    add_cube('c3', (-2, 0, 1), m3)

    m4, _, b4 = new_mat('aniso_default')
    b4.inputs['Metallic'].default_value = 1.0
    b4.inputs['Anisotropic'].default_value = 0.8
    b4.inputs['Anisotropic Rotation'].default_value = 0.25
    add_cube('c4', (0, 0, 1), m4, scale=(1.6, 0.8, 1.2), asym=True)

    m5, t5, b5 = new_mat('aniso_tanx')
    co5 = t5.nodes.new('ShaderNodeTexCoord')
    nz5 = t5.nodes.new('ShaderNodeTexNoise')
    tn5 = t5.nodes.new('ShaderNodeTangent')
    tn5.direction_type = 'RADIAL'
    tn5.axis = 'X'
    t5.links.new(co5.outputs['Object'], nz5.inputs['Vector'])
    t5.links.new(nz5.outputs['Fac'], b5.inputs['Anisotropic'])
    t5.links.new(tn5.outputs['Tangent'], b5.inputs['Tangent'])
    b5.inputs['Anisotropic Rotation'].default_value = 0.25
    add_cube('c5', (2, 0, 1), m5)

    m6, t6, b6 = new_mat('bevel_aniso')
    bv6 = t6.nodes.new('ShaderNodeBevel')
    t6.links.new(bv6.outputs['Normal'], b6.inputs['Normal'])
    b6.inputs['Anisotropic'].default_value = 0.6
    add_cube('c6', (4, 0, 1), m6)

    m7, t7, b7 = new_mat('aniso_off')
    b7.inputs['Anisotropic'].default_value = float(np.nextafter(np.float32(1e-5), np.float32(0)))
    b7.inputs['Anisotropic Rotation'].default_value = 0.7
    uv7 = t7.nodes.new('ShaderNodeTangent')
    uv7.direction_type = 'UV_MAP'
    t7.links.new(uv7.outputs['Tangent'], b7.inputs['Tangent'])
    add_cube('c7', (6, 0, 1), m7)

    return {'entities': entities}
`;

test('高光等级、各向异性与切线：真 Blender 导出、契约校验与核心 pack-info 读入', { skip: SKIP, timeout: 120000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'beiming-pack-aniso-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'scene.py'), SPEC_ANISO_TAN_ENTRY);
  const src = await startSource({ blenderBin: BLENDER, device: 'cpu', limitMs: 60000 });
  let pack, outDir;
  try {
    const shot = { id: 'aniso', in: 0, out: 1, source: 'blender', host: 'cycles', mode: 'build-script', entry: 'scene.py', colorRef: 'scene', seed: 1 };
    const session = await src.open({ film: 'aniso', output: { size: [160, 90], fps: '24/1' }, shot }, { lock: null, tier: 'final', filmDir: root, workspace: root });
    const opts = { frames: [0], packId: 'pack:aniso@1', label: 'aniso' };
    const a = await session.exportScenePack({ ...opts, outDir: join(root, 'pass1') });
    const b = await session.exportScenePack({ ...opts, outDir: join(root, 'pass2') });
    ({ pack } = await verifyScenePackDir(a.outDir, { blenderStats: a.stats, secondPassDir: b.outDir }));
    outDir = a.outDir;
    await session.close();
  } finally {
    await src.stop();
  }

  assert.deepEqual(pack.ext['blender.unexported'], {});
  const byName = Object.fromEntries(pack.materials.map((m) => [m.name, m]));
  assert.equal(byName.spec_over.params.specularIorLevel, 1.25);
  assert.equal(byName.spec_over.graph, undefined);
  assert.equal(byName.spec_zero.params.specularIorLevel, 0);
  assert.equal(byName.spec_zero.graph, undefined);
  assert.equal(byName.spec_linked.params.specularIorLevel, undefined);
  assert.ok(byName.spec_linked.graph.outputs.specularIorLevel);

  assert.equal(Math.fround(byName.aniso_default.params.anisotropic), Math.fround(0.8));
  assert.equal(byName.aniso_default.params.anisotropicRotation, 0.25);
  assert.deepEqual(byName.aniso_default.graph.outputs, { tangent: { node: 'Default Tangent#tangent', output: 'tangent' } });
  const adNodes = Object.fromEntries(byName.aniso_default.graph.nodes.map((n) => [n.id, n]));
  assert.equal(adNodes['Default Tangent#tangent'].axis, 'z');
  const s3 = Math.cbrt(1.6 * 0.8 * 1.2);
  assert.ok(Math.abs(adNodes['Generated#blender-axes'].inputs.scale[0] - 1 / s3) < 1e-6);
  // 网格顶点经 (x*1.5+0.3, y*0.5-0.2, z*2+0.4) 存入单精度后，自动纹理空间按单精度包围盒中点与半尺寸算
  const f32 = Math.fround;
  const bounds = [[-1.2, 1.8], [-0.7, 0.3], [-1.6, 2.4]].map(([lo, hi]) => [f32(0.5 * f32(f32(lo) + f32(hi))), f32(0.5 * f32(f32(hi) - f32(lo)))]);
  const wantScale = bounds.map(([, sz]) => f32(0.5 / sz));
  const wantLoc = bounds.map(([loc], i) => f32(-f32(f32(loc * wantScale[i]) - 0.5)));
  assert.deepEqual(adNodes['Generated#texspace'].inputs.scale, wantScale);
  assert.deepEqual(adNodes['Generated#texspace'].inputs.location, wantLoc);

  assert.equal(byName.aniso_tanx.params.anisotropic, undefined);
  assert.equal(byName.aniso_tanx.params.anisotropicRotation, 0.25);
  assert.deepEqual(Object.keys(byName.aniso_tanx.graph.outputs).sort(), ['anisotropic', 'tangent']);
  assert.equal(byName.aniso_tanx.graph.nodes.find((n) => n.type === 'tangent').axis, 'x');

  assert.equal(byName.bevel_aniso.pattern, undefined, '固定链配各向异性改写成 graph，不与 pattern 并存');
  assert.deepEqual(Object.keys(byName.bevel_aniso.graph.outputs).sort(), ['normal', 'tangent']);

  assert.equal(byName.aniso_off.graph, undefined);
  assert.equal(byName.aniso_off.params.anisotropic, undefined);
  assert.equal(byName.aniso_off.params.anisotropicRotation, undefined);

  const bin = coreRenderer();
  if (bin.skip) {
    t.diagnostic(`核心读入没跑：${bin.skip}`);
    return;
  }
  const info = spawnSync(bin, ['pack-info', outDir, '--width', '160', '--height', '90', '--presets', PRESETS], { encoding: 'utf8' });
  assert.equal(info.status, 0, info.stderr);
  // 负对照：去掉各向异性材质的 tangent 输出，核心必须拒收
  const tampered = join(root, 'tampered-no-tan');
  await cp(outDir, tampered, { recursive: true });
  const json = JSON.parse(await readFile(join(tampered, 'pack.json'), 'utf8'));
  delete json.materials.find((m) => m.name === 'aniso_default').graph;
  await writeFile(join(tampered, 'pack.json'), `${JSON.stringify(json, null, 1)}\n`);
  const rejected = spawnSync(bin, ['pack-info', tampered, '--width', '160', '--height', '90', '--presets', PRESETS], { encoding: 'utf8' });
  assert.notEqual(rejected.status, 0);
  assert.equal(JSON.parse(rejected.stderr.trim().split('\n').at(-1)).error.code, 'contract.unsupported-input');
});

test('高光等级、各向异性与切线：真 Blender 不支持情形（UV_MAP、纹理空间不同、修改器、形状键、texco_mesh、发光+各向异性、越界）均明确拒收', { skip: SKIP, timeout: 60000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'beiming-pack-aniso-bad-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const code = `
import contextlib, json, sys
sys.path.insert(0, ${JSON.stringify(HERE)})
import bpy, export_pack

@contextlib.contextmanager
def pose(_f):
    yield

def run_scene(tag, setup):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    scene.collection.objects.link(cam)
    cam.location = (0, -6, 0)
    cam.rotation_euler = (1.5707963, 0, 0)
    scene.camera = cam
    entities = setup(scene)
    job = {'outDir': ${JSON.stringify(root)} + '/' + tag, 'frames': [0], 'packId': 'pack:bad@1', 'label': tag, 'sourceSha256': '0' * 64}
    try:
        export_pack.export_scene_pack(scene, entities, job, pose)
        return None
    except export_pack.GraphError as e:
        return ['graph', e.code, str(e)]
    except ValueError as e:
        return ['value', str(e)]

def add_box(scene, name, mat, shift=(0, 0, 0)):
    mesh = bpy.data.meshes.new(name)
    v = [(x + shift[0], y + shift[1], z + shift[2]) for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)]
    faces = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    mesh.from_pydata(v, [], faces)
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    return obj

def mat(name, aniso=0.8):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    b.inputs['Anisotropic'].default_value = aniso
    return m, m.node_tree, b

def s_uv(scene):
    m, t, b = mat('uv')
    tn = t.nodes.new('ShaderNodeTangent'); tn.direction_type = 'UV_MAP'
    t.links.new(tn.outputs['Tangent'], b.inputs['Tangent'])
    o = add_box(scene, 'a', m)
    return [{'name': 'a', 'id': 1, 'class': 'part', '_roots': [o.name]}]

def s_diff_texspace(scene, aniso=0.8):
    m, _, _ = mat('shared', aniso=aniso)
    a = add_box(scene, 'a', m, (0, 0, 0))
    b = add_box(scene, 'b', m, (3, 0, 0))
    return [{'name': 'a', 'id': 1, 'class': 'part', '_roots': [a.name]}, {'name': 'b', 'id': 2, 'class': 'part', '_roots': [b.name]}]

def s_modifier(scene, aniso=0.8):
    m, _, _ = mat('mod', aniso=aniso)
    o = add_box(scene, 'a', m)
    o.modifiers.new('solid', 'SOLIDIFY')
    return [{'name': 'a', 'id': 1, 'class': 'part', '_roots': [o.name]}]

def s_shapekey(scene, aniso=0.8):
    m, _, _ = mat('sk', aniso=aniso)
    o = add_box(scene, 'a', m)
    o.shape_key_add(name='Basis')
    return [{'name': 'a', 'id': 1, 'class': 'part', '_roots': [o.name]}]

def s_texco_mesh(scene, aniso=0.8):
    m, _, _ = mat('tc', aniso=aniso)
    o = add_box(scene, 'a', m)
    ref = bpy.data.meshes.new('ref')
    o.data.texco_mesh = ref
    return [{'name': 'a', 'id': 1, 'class': 'part', '_roots': [o.name]}]

def s_emissive(scene):
    m, _, b = mat('em', aniso=0.8)
    b.inputs['Emission Strength'].default_value = 2.0
    o = add_box(scene, 'a', m)
    return [{'name': 'a', 'id': 1, 'class': 'part', '_roots': [o.name]}]

def s_neg_spec(scene):
    m, _, b = mat('ns', aniso=0.0)
    b.inputs['Specular IOR Level'].default_value = -0.1
    o = add_box(scene, 'a', m)
    return [{'name': 'a', 'id': 1, 'class': 'part', '_roots': [o.name]}]

def s_aniso_hi(scene):
    m, _, _ = mat('ah', aniso=1.5)
    o = add_box(scene, 'a', m)
    return [{'name': 'a', 'id': 1, 'class': 'part', '_roots': [o.name]}]

def s_rot_hi(scene):
    m, _, b = mat('rh', aniso=0.8)
    b.inputs['Anisotropic Rotation'].default_value = 1.5
    o = add_box(scene, 'a', m)
    return [{'name': 'a', 'id': 1, 'class': 'part', '_roots': [o.name]}]

print('ANISOBAD' + json.dumps({
    'uv': run_scene('uv', s_uv),
    'diffTex': run_scene('diffTex', lambda s: s_diff_texspace(s, 0.8)),
    'diffTexPlainOk': run_scene('diffTexOk', lambda s: s_diff_texspace(s, 0.0)),
    'modifier': run_scene('mod', lambda s: s_modifier(s, 0.8)),
    'modifierPlainOk': run_scene('modOk', lambda s: s_modifier(s, 0.0)),
    'shapekey': run_scene('sk', lambda s: s_shapekey(s, 0.8)),
    'shapekeyPlainOk': run_scene('skOk', lambda s: s_shapekey(s, 0.0)),
    'texcoMesh': run_scene('tc', lambda s: s_texco_mesh(s, 0.8)),
    'texcoMeshPlainOk': run_scene('tcOk', lambda s: s_texco_mesh(s, 0.0)),
    'emissive': run_scene('em', s_emissive),
    'negSpec': run_scene('ns', s_neg_spec),
    'anisoHi': run_scene('ah', s_aniso_hi),
    'rotHi': run_scene('rh', s_rot_hi),
}, ensure_ascii=False))
`;
  const r = spawnSync(BLENDER, ['-b', '-noaudio', '--factory-startup', '--python-exit-code', '1', '--python-expr', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const data = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('ANISOBAD')).slice(8));
  for (const ok of ['diffTexPlainOk', 'modifierPlainOk', 'shapekeyPlainOk', 'texcoMeshPlainOk', 'emissive']) {
    assert.equal(data[ok], null, `${ok} 应照常导出：${JSON.stringify(data[ok])}`);
  }
  for (const [key, pattern] of [
    ['uv', /directionType uv_map 登记为不支持/],
    ['diffTex', /纹理空间不同的网格/],
    ['modifier', /带修改器或形状键/],
    ['shapekey', /带修改器或形状键/],
    ['texcoMesh', /texco_mesh/],
  ]) {
    assert.equal(data[key]?.[0], 'graph', `${key}: ${JSON.stringify(data[key])}`);
    assert.equal(data[key]?.[1], 'contract.unsupported-input', key);
    assert.match(data[key]?.[2], pattern, key);
  }
  assert.equal(data.negSpec?.[0], 'value');
  assert.equal(data.anisoHi?.[0], 'value');
  assert.equal(data.rotHi?.[0], 'value');
});

test('逐帧纹理空间变化与单次散射 GGX 分布：均在导出时明确拒收，不静默沿用首帧或改分布', { skip: SKIP, timeout: 60000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'beiming-pack-texspace-ggx-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const code = `
import contextlib, json, sys
sys.path.insert(0, ${JSON.stringify(HERE)})
import bpy, export_pack

def setup_box(aniso=0.8, dist='MULTI_GGX'):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    scene.collection.objects.link(cam)
    cam.location = (0, -6, 0)
    cam.rotation_euler = (1.5707963, 0, 0)
    scene.camera = cam
    m = bpy.data.materials.new('mat')
    m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    b.distribution = dist
    b.inputs['Anisotropic'].default_value = aniso
    mesh = bpy.data.meshes.new('box')
    v = [(x, y, z) for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)]
    faces = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    mesh.from_pydata(v, [], faces)
    mesh.materials.append(m)
    mesh.use_auto_texspace = False
    mesh.texspace_location = (0.0, 0.0, 0.0)
    mesh.texspace_size = (1.0, 1.0, 1.0)
    obj = bpy.data.objects.new('box', mesh)
    scene.collection.objects.link(obj)
    return scene, obj, [{'name': 'box', 'id': 1, 'class': 'part', '_roots': [obj.name]}]

def run_multi(tag, aniso, on_frame, dist='MULTI_GGX', frames=(0, 1)):
    scene, obj, entities = setup_box(aniso=aniso, dist=dist)
    @contextlib.contextmanager
    def pose(f):
        on_frame(obj, f)
        scene.frame_set(f)
        yield
    job = {'outDir': ${JSON.stringify(root)} + '/' + tag, 'frames': list(frames), 'packId': 'pack:ts@1', 'label': tag, 'sourceSha256': '0' * 64}
    try:
        export_pack.export_scene_pack(scene, entities, job, pose)
        return None
    except export_pack.GraphError as e:
        return ['graph', e.code, str(e)]
    except ValueError as e:
        return ['value', str(e)]

def chg_loc(obj, f):
    obj.data.texspace_location = (0.25 if f else 0.0, 0.0, 0.0)
    obj.data.update()

def chg_size(obj, f):
    obj.data.texspace_size = (2.0 if f else 1.0, 1.0, 1.0)
    obj.data.update()

def chg_ref(obj, f):
    if f and obj.data.texco_mesh is None:
        obj.data.texco_mesh = bpy.data.meshes.new('ref_f1')
    elif not f:
        obj.data.texco_mesh = None
    obj.data.update()

def noop(obj, f):
    pass

def swap_datablock_aniso():
    scene, obj, entities = setup_box(aniso=0.0)
    mesh0 = obj.data
    m_aniso = bpy.data.materials.new('brushed')
    m_aniso.use_nodes = True
    b_aniso = next(n for n in m_aniso.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    b_aniso.inputs['Anisotropic'].default_value = 0.8
    mesh1 = mesh0.copy()
    mesh1.materials[0] = m_aniso
    mesh1.use_auto_texspace = False
    mesh1.texspace_location = (0.25, 0.0, 0.0)
    @contextlib.contextmanager
    def pose(f):
        obj.data = mesh1 if f else mesh0
        scene.frame_set(f)
        yield
    job = {'outDir': ${JSON.stringify(root)} + '/swap_db', 'frames': [0, 1], 'packId': 'pack:ts@1', 'label': 'swap_db', 'sourceSha256': '0' * 64}
    try:
        export_pack.export_scene_pack(scene, entities, job, pose)
        return None
    except export_pack.GraphError as e:
        return ['graph', e.code, str(e)]
    except ValueError as e:
        return ['value', str(e)]

def swap_slot_mat():
    scene, obj, entities = setup_box(aniso=0.0)
    mat0 = obj.data.materials[0]
    mat1 = bpy.data.materials.new('mat1')
    mat1.use_nodes = True
    b1 = next(n for n in mat1.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    b1.inputs['Anisotropic'].default_value = 0.8
    @contextlib.contextmanager
    def pose(f):
        obj.material_slots[0].material = mat1 if f else mat0
        scene.frame_set(f)
        yield
    job = {'outDir': ${JSON.stringify(root)} + '/swap_slot', 'frames': [0, 1], 'packId': 'pack:ts@1', 'label': 'swap_slot', 'sourceSha256': '0' * 64}
    try:
        export_pack.export_scene_pack(scene, entities, job, pose)
        return None
    except export_pack.GraphError as e:
        return ['graph', e.code, str(e)]
    except ValueError as e:
        return ['value', str(e)]

def spec_2e38():
    scene, obj, entities = setup_box(aniso=0.0)
    b = next(n for n in obj.data.materials[0].node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    b.inputs['Specular IOR Level'].default_value = 2e38
    @contextlib.contextmanager
    def pose(f):
        yield
    job = {'outDir': ${JSON.stringify(root)} + '/spec_2e38', 'frames': [0], 'packId': 'pack:ts@1', 'label': 'spec_2e38', 'sourceSha256': '0' * 64}
    try:
        export_pack.export_scene_pack(scene, entities, job, pose)
        return None
    except ValueError as e:
        return ['value', str(e)]

print('TSGGX' + json.dumps({
    'locChangeAniso': run_multi('loc_aniso', 0.8, chg_loc),
    'sizeChangeAniso': run_multi('size_aniso', 0.8, chg_size),
    'refChangeAniso': run_multi('ref_aniso', 0.8, chg_ref),
    'swapDatablockAniso': swap_datablock_aniso(),
    'swapSlotMat': swap_slot_mat(),
    'spec2e38': spec_2e38(),
    'staticAnisoOk': run_multi('static_aniso', 0.8, noop),
    'locChangePlainOk': run_multi('loc_plain', 0.0, chg_loc),
    'ggxIso': run_multi('ggx_iso', 0.0, noop, dist='GGX', frames=(0,)),
    'ggxAniso': run_multi('ggx_aniso', 0.8, noop, dist='GGX', frames=(0,)),
}, ensure_ascii=False))
`;
  const r = spawnSync(BLENDER, ['-b', '-noaudio', '--factory-startup', '--python-exit-code', '1', '--python-expr', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const data = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('TSGGX')).slice(5));
  assert.equal(data.staticAnisoOk, null, `静止纹理空间多帧各向异性应通过：${JSON.stringify(data.staticAnisoOk)}`);
  assert.equal(data.locChangePlainOk, null, `无各向异性材质不受纹理空间变化影响：${JSON.stringify(data.locChangePlainOk)}`);
  assert.equal(data.locChangeAniso?.[0], 'value', `逐帧改 texspace_location 应报错：${JSON.stringify(data.locChangeAniso)}`);
  assert.match(data.locChangeAniso[1], /第 1 帧材质变化/);
  assert.equal(data.sizeChangeAniso?.[0], 'value', `逐帧改 texspace_size 应报错：${JSON.stringify(data.sizeChangeAniso)}`);
  assert.match(data.sizeChangeAniso[1], /第 1 帧材质变化/);
  assert.equal(data.refChangeAniso?.[0], 'graph', `第 1 帧设 texco_mesh 应报不支持：${JSON.stringify(data.refChangeAniso)}`);
  assert.equal(data.refChangeAniso[1], 'contract.unsupported-input');
  assert.equal(data.swapDatablockAniso?.[0], 'value', `逐帧替换网格数据块换材质应报错：${JSON.stringify(data.swapDatablockAniso)}`);
  assert.match(data.swapDatablockAniso[1], /第 1 帧材质绑定变化/);
  assert.equal(data.swapSlotMat?.[0], 'value', `逐帧改材质槽位应报错：${JSON.stringify(data.swapSlotMat)}`);
  assert.match(data.swapSlotMat[1], /第 1 帧材质绑定变化/);
  assert.equal(data.spec2e38?.[0], 'value', `高光等级 2e38 应报错：${JSON.stringify(data.spec2e38)}`);
  for (const k of ['ggxIso', 'ggxAniso']) {
    assert.equal(data[k]?.[0], 'graph', `${k} 单次散射 GGX 应报不支持：${JSON.stringify(data[k])}`);
    assert.equal(data[k][1], 'contract.unsupported-input', k);
    assert.match(data[k][2], /distribution.*GGX/, k);
  }
});

test('N2a 导出与拒收边界：Principled 透射/薄壁/IOR/SpecularTint、独立 Glass/Refraction BSDF 与显式拒收', { skip: SKIP, timeout: 60000 }, () => {
  const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(HERE)})
import bpy, numpy as np, export_pack

defaults = export_pack.principled_defaults()

def try_entry(m):
    try:
        return ['ok', export_pack.material_entry(m, defaults)[0]]
    except export_pack.GraphError as e:
        return ['err', e.code, str(e)]

def new_surf(name, node_cls):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    t = m.node_tree
    out = next(n for n in t.nodes if n.type == 'OUTPUT_MATERIAL')
    for n in list(t.nodes):
        if n != out:
            t.nodes.remove(n)
    sh = t.nodes.new(node_cls)
    t.links.new(sh.outputs[0], out.inputs['Surface'])
    return m, t, sh

out = {}
# 1. Principled 透射 + 薄壁 + IOR + Specular Tint
m, t, b = new_surf('p_thin', 'ShaderNodeBsdfPrincipled')
b.inputs['IOR'].default_value = 1.65
b.inputs['Transmission Weight'].default_value = 0.8
b.inputs['Thin Wall'].default_value = True
b.inputs['Specular Tint'].default_value = (0.8, 0.9, 1.0, 0.25)
out['pThin'] = try_entry(m)

# 2. Principled 透射权重 0 但 Thin Wall=True：门控关闭，不导出 thinWall 且不报错
m, t, b = new_surf('p_thin_gated', 'ShaderNodeBsdfPrincipled')
b.inputs['Thin Wall'].default_value = True
out['pThinGated'] = try_entry(m)

# 3. Principled Thin Wall 连线（透射开）→ 拒收
m, t, b = new_surf('p_thin_link', 'ShaderNodeBsdfPrincipled')
b.inputs['Transmission Weight'].default_value = 0.5
cam = t.nodes.new('ShaderNodeCameraData')
t.links.new(cam.outputs['View Distance'], b.inputs['Thin Wall'])
out['pThinLink'] = try_entry(m)

# 4. Glass BSDF MULTI_GGX / GGX / BECKMANN / 薄膜 > 0.1 / 节点图
m, t, g = new_surf('glass_multi', 'ShaderNodeBsdfGlass')
g.distribution = 'MULTI_GGX'
g.inputs['Color'].default_value = (0.9, 0.95, 1.0, 1.0)
g.inputs['Roughness'].default_value = 0.2
g.inputs['IOR'].default_value = 1.52
out['glassMulti'] = try_entry(m)

m, t, g = new_surf('glass_ggx', 'ShaderNodeBsdfGlass')
g.distribution = 'GGX'
g.inputs['Thin Film Thickness'].default_value = float(np.float32(0.1))
out['glassGgx'] = try_entry(m)

m, t, g = new_surf('glass_beckmann', 'ShaderNodeBsdfGlass')
g.distribution = 'BECKMANN'
out['glassBeckmann'] = try_entry(m)

m, t, g = new_surf('glass_film', 'ShaderNodeBsdfGlass')
g.inputs['Thin Film Thickness'].default_value = 500.0
out['glassFilm'] = try_entry(m)

m, t, g = new_surf('glass_graph', 'ShaderNodeBsdfGlass')
cam = t.nodes.new('ShaderNodeCameraData')
t.links.new(cam.outputs['View Distance'], g.inputs['Roughness'])
out['glassGraph'] = try_entry(m)

# 5. Refraction BSDF：默认 BECKMANN 必须拒收，切到 GGX 正常导出
m, t, rf = new_surf('refr_default', 'ShaderNodeBsdfRefraction')
out['refrDefault'] = try_entry(m)

m, t, rf = new_surf('refr_ggx', 'ShaderNodeBsdfRefraction')
rf.distribution = 'GGX'
rf.inputs['Color'].default_value = (0.85, 0.95, 1.0, 1.0)
rf.inputs['Roughness'].default_value = 0.15
rf.inputs['IOR'].default_value = 1.45
out['refrGgx'] = try_entry(m)

# 6. Mix Shader / Add Shader 悬空口已作为 closure: "graph" 导出；不支持的着色器（Sheen BSDF）显式拒收
for key, cls in (('mixShader', 'ShaderNodeMixShader'), ('addShader', 'ShaderNodeAddShader'), ('sheenShader', 'ShaderNodeBsdfSheen')):
    m, t, sh = new_surf(key, cls)
    out[key] = try_entry(m)

print('N2AJSON' + json.dumps(out, ensure_ascii=False))
`;
  const r = spawnSync(BLENDER, ['-b', '-noaudio', '--factory-startup', '--python-exit-code', '1', '--python-expr', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const d = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('N2AJSON')).slice(7));
  assert.equal(d.pThin[0], 'ok');
  assert.equal(d.pThin[1].closure, 'surface');
  assert.ok(Math.abs(d.pThin[1].params.ior - 1.65) < 1e-5);
  assert.ok(Math.abs(d.pThin[1].params.transmissionWeight - 0.8) < 1e-5);
  assert.equal(d.pThin[1].params.thinWall, true);
  assert.ok(Math.abs(d.pThin[1].params.specularTint[0] - 0.8) < 1e-5);
  assert.equal(d.pThinGated[0], 'ok');
  assert.equal('thinWall' in d.pThinGated[1].params, false);
  assert.equal(d.pThinLink[0], 'err');
  assert.equal(d.pThinLink[1], 'contract.unsupported-input');
  assert.equal(d.glassMulti[0], 'ok');
  assert.equal(d.glassMulti[1].closure, 'glass');
  assert.equal(d.glassMulti[1].params.distribution, 'multi_ggx');
  assert.equal(d.glassGgx[0], 'ok');
  assert.equal(d.glassGgx[1].params.distribution, 'ggx');
  assert.equal(d.glassGraph[0], 'ok');
  assert.ok(d.glassGraph[1].graph?.outputs?.roughness);
  assert.equal(d.refrGgx[0], 'ok');
  assert.equal(d.refrGgx[1].closure, 'refraction');
  assert.equal(d.refrGgx[1].params.distribution, 'ggx');
  assert.equal(d.mixShader[0], 'ok');
  assert.equal(d.mixShader[1].closure, 'graph');
  assert.equal(d.addShader[0], 'ok');
  assert.equal(d.addShader[1].closure, 'graph');
  for (const k of ['glassBeckmann', 'glassFilm', 'refrDefault', 'sheenShader']) {
    assert.equal(d[k][0], 'err', `${k} 应被拒收`);
    assert.equal(d[k][1], 'contract.unsupported-input', `${k}: ${d[k]}`);
  }
});

test('N2b 导出与拒收边界：Principled 次表面/薄壁/3种模式/节点图、独立 Subsurface Scattering / Translucent BSDF 与显式拒收', { skip: SKIP, timeout: 60000 }, () => {
  const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(HERE)})
import bpy, export_pack

defaults = export_pack.principled_defaults()

def try_entry(m):
    try:
        return ['ok', export_pack.material_entry(m, defaults)[0]]
    except export_pack.GraphError as e:
        return ['err', e.code, str(e)]

def new_surf(name, node_cls):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    t = m.node_tree
    out = next(n for n in t.nodes if n.type == 'OUTPUT_MATERIAL')
    for n in list(t.nodes):
        if n != out:
            t.nodes.remove(n)
    sh = t.nodes.new(node_cls)
    t.links.new(sh.outputs[0], out.inputs['Surface'])
    return m, t, sh

out = {}
# 1. Principled Random Walk / Skin / Burley（含停用 Subsurface IOR 保留旧值时的默认回落验证）
for key, meth in (('pRw', 'RANDOM_WALK'), ('pSkin', 'RANDOM_WALK_SKIN'), ('pBurley', 'BURLEY')):
    m, t, b = new_surf(key, 'ShaderNodeBsdfPrincipled')
    # 先切到 RANDOM_WALK_SKIN 写入非默认 Subsurface IOR=1.66，再切回目标模式；RANDOM_WALK / BURLEY 下该插口被停用但保留旧值，导出器必须忽略
    b.subsurface_method = 'RANDOM_WALK_SKIN'
    b.inputs['Subsurface IOR'].default_value = 1.66
    b.subsurface_method = meth
    b.inputs['Subsurface Weight'].default_value = 0.75
    b.inputs['Subsurface Radius'].default_value = (1.0, 0.3, 0.15)
    b.inputs['Subsurface Scale'].default_value = 0.04
    if meth == 'RANDOM_WALK_SKIN':
        b.inputs['Subsurface IOR'].default_value = 1.38
    b.inputs['Subsurface Anisotropy'].default_value = 0.25
    out[key] = try_entry(m)

# 2. Principled 薄壁次表面（Thin Wall = True 且 Subsurface Weight > 0）
m, t, b = new_surf('pThinSss', 'ShaderNodeBsdfPrincipled')
b.inputs['Subsurface Weight'].default_value = 0.9
b.inputs['Subsurface Anisotropy'].default_value = 0.4
b.inputs['Thin Wall'].default_value = True
out['pThinSss'] = try_entry(m)

# 3. Principled 次表面节点图驱动 Scale + Radius
m, t, b = new_surf('pGraphSss', 'ShaderNodeBsdfPrincipled')
b.inputs['Subsurface Weight'].default_value = 0.6
cam = t.nodes.new('ShaderNodeCameraData')
t.links.new(cam.outputs['View Distance'], b.inputs['Subsurface Scale'])
out['pGraphSss'] = try_entry(m)

# 4. 独立 Subsurface Scattering（RANDOM_WALK / RANDOM_WALK_SKIN / BURLEY）与不支持模式（RANDOM_WALK_LEGACY）
# 先在 RANDOM_WALK 下写入非默认 IOR=1.42 / Roughness=0.6 / Anisotropy=0.3，再切到 SKIN / BURLEY，使停用插口保留旧值
disabled_retained = {}
for key, falloff in (('ssRw', 'RANDOM_WALK'), ('ssSkin', 'RANDOM_WALK_SKIN'), ('ssBurley', 'BURLEY'), ('ssLegacy', 'RANDOM_WALK_LEGACY')):
    m, t, s = new_surf(key, 'ShaderNodeSubsurfaceScattering')
    s.falloff = 'RANDOM_WALK'
    s.inputs['Color'].default_value = (0.9, 0.4, 0.2, 1.0)
    s.inputs['Scale'].default_value = 0.03
    s.inputs['Radius'].default_value = (1.0, 0.25, 0.1)
    s.inputs['IOR'].default_value = 1.42
    s.inputs['Roughness'].default_value = 0.6
    s.inputs['Anisotropy'].default_value = 0.3
    s.falloff = falloff
    disabled_retained[key] = {x.identifier: [bool(x.enabled), float(x.default_value)] for x in s.inputs if x.identifier in ('IOR', 'Roughness', 'Anisotropy')}
    out[key] = try_entry(m)
out['disabledRetained'] = disabled_retained

# 4b. 假插口回归：模拟 'Roughness' in shader.inputs 为 True 但 enabled=False 保留旧值 0.6 的场景
class _FakeSock:
    def __init__(self, ident, val, enabled=True):
        self.identifier = ident
        self.name = ident
        self.default_value = val
        self.enabled = enabled
        self.is_linked = False
class _FakeInputs(dict):
    def __iter__(self):
        return iter(self.values())
class _FakeShader:
    def __init__(self, falloff, socks):
        self.falloff = falloff
        self.inputs = _FakeInputs((s.identifier, s) for s in socks)
class _FakeMat:
    name = 'fakeDisabledSss'
fake_burley = _FakeShader('BURLEY', [
    _FakeSock('Color', (0.8, 0.4, 0.2, 1.0), True),
    _FakeSock('Radius', (1.0, 0.2, 0.1), True),
    _FakeSock('Scale', 0.02, True),
    _FakeSock('IOR', 1.77, False),
    _FakeSock('Roughness', 0.6, False),
    _FakeSock('Anisotropy', 0.45, False),
])
out['fakeBurleyDisabled'] = ['ok', export_pack._subsurface_entry(_FakeMat(), fake_burley, (1.0,), export_pack.DEFAULT_TEXSPACES)[0]]

# 5. 独立 Translucent BSDF（含节点图驱动 Color）
m, t, tr = new_surf('transl', 'ShaderNodeBsdfTranslucent')
tr.inputs['Color'].default_value = (0.2, 0.85, 0.15, 1.0)
out['transl'] = try_entry(m)

m, t, tr = new_surf('translGraph', 'ShaderNodeBsdfTranslucent')
ramp = t.nodes.new('ShaderNodeValToRGB')
t.links.new(ramp.outputs['Color'], tr.inputs['Color'])
out['translGraph'] = try_entry(m)

# 6. Principled 不支持模式 RANDOM_WALK_LEGACY（当 Subsurface Weight > 0 时必须拒收）
m, t, b = new_surf('pLegacy', 'ShaderNodeBsdfPrincipled')
b.subsurface_method = 'RANDOM_WALK_LEGACY'
b.inputs['Subsurface Weight'].default_value = 0.5
out['pLegacy'] = try_entry(m)

# 7. 多材质槽实体 SSS 跨槽边界校验（export_pack.collect）：单槽 SSS、多槽非 SSS、多槽薄壁 SSS 放行；多槽含实体 SSS（含双槽同材质）显式拒收
from contextlib import contextmanager
@contextmanager
def _noop_pose(_frame):
    yield

def _try_collect(tag, slot_mats):
    scene = bpy.data.scenes.new(f'sc_{tag}')
    scene.world = bpy.data.worlds[0]
    bpy.context.window.scene = scene
    cam_data = bpy.data.cameras.new(f'cam_{tag}')
    cam = bpy.data.objects.new(f'cam_{tag}', cam_data)
    scene.collection.objects.link(cam)
    cam.location = (0, -4, 0)
    scene.camera = cam
    mesh = bpy.data.meshes.new(f'mesh_{tag}')
    verts = [(-1,-1,0), (1,-1,0), (1,1,0), (-1,1,0), (-1,-1,0.1), (1,-1,0.1), (1,1,0.1), (-1,1,0.1)]
    faces = [(0,1,2,3), (4,5,6,7)]
    mesh.from_pydata(verts, [], faces)
    for mat in slot_mats:
        mesh.materials.append(mat)
    if len(slot_mats) > 1:
        mesh.polygons[0].material_index = 0
        mesh.polygons[1].material_index = 1
    obj = bpy.data.objects.new(f'obj_{tag}', mesh)
    scene.collection.objects.link(obj)
    entities = [{'name': obj.name, 'class': 'part', 'id': 1, '_roots': [obj.name]}]
    job = {'frames': [1], 'packId': f'pack:n2b-{tag}@1', 'sourceSha256': '0'*64, 'label': tag}
    try:
        export_pack.collect(scene, entities, job, _noop_pose)
        return ['ok']
    except export_pack.GraphError as e:
        return ['err', e.code, str(e)]

mat_diff = bpy.data.materials.new('slotDiff')
mat_diff.use_nodes = True
mat_sss_rw = bpy.data.materials['pRw']
mat_sss_thin = bpy.data.materials['pThinSss']
mat_sss_node = bpy.data.materials['ssRw']
mat_sss_graph, t_g, b_g = new_surf('slotGraphSss', 'ShaderNodeBsdfPrincipled')
cam_g = t_g.nodes.new('ShaderNodeCameraData')
t_g.links.new(cam_g.outputs['View Distance'], b_g.inputs['Subsurface Weight'])

out['slotSingleSss'] = _try_collect('single_sss', [mat_sss_rw])
out['slotMultiDiff'] = _try_collect('multi_diff', [mat_diff, mat_diff])
out['slotMultiThin'] = _try_collect('multi_thin', [mat_sss_thin, mat_diff])
out['slotMultiSameSss'] = _try_collect('multi_same_sss', [mat_sss_rw, mat_sss_rw])
out['slotMultiMixedSss'] = _try_collect('multi_mixed_sss', [mat_diff, mat_sss_node])
out['slotMultiGraphSss'] = _try_collect('multi_graph_sss', [mat_diff, mat_sss_graph])

print('N2BJSON' + json.dumps(out, ensure_ascii=False))
`;
  const r = spawnSync(BLENDER, ['-b', '-noaudio', '--factory-startup', '--python-exit-code', '1', '--python-expr', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const d = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('N2BJSON')).slice(7));
  for (const [k, wantMeth] of [['pRw', 'random_walk'], ['pSkin', 'random_walk_skin'], ['pBurley', 'burley']]) {
    assert.equal(d[k][0], 'ok', `${k}: ${JSON.stringify(d[k])}`);
    assert.equal(d[k][1].closure, 'surface');
    assert.equal(d[k][1].params.subsurfaceMethod, wantMeth);
    assert.ok(Math.abs(d[k][1].params.subsurfaceWeight - 0.75) < 1e-5);
    assert.ok(Math.abs(d[k][1].params.subsurfaceScale - 0.04) < 1e-5);
  }
  assert.ok(Math.abs(d.pSkin[1].params.subsurfaceIor - 1.38) < 1e-5);
  assert.equal(d.pRw[1].params.subsurfaceIor, undefined, 'RANDOM_WALK 停用的 Subsurface IOR 旧值 1.66 不得导出');
  assert.equal(d.pBurley[1].params.subsurfaceIor, undefined, 'BURLEY 停用的 Subsurface IOR 旧值 1.66 不得导出');
  assert.equal(d.pThinSss[0], 'ok');
  assert.equal(d.pThinSss[1].params.thinWall, true);
  assert.ok(Math.abs(d.pThinSss[1].params.subsurfaceWeight - 0.9) < 1e-5);
  assert.equal(d.pGraphSss[0], 'ok');
  assert.ok(d.pGraphSss[1].graph?.outputs?.subsurfaceScale);
  // 确认真 Blender 5.2.3 下停用插口确实保留了旧值 0.6/1.42/0.3，而导出器严格回落契约默认值
  assert.equal(d.disabledRetained.ssSkin.Roughness[0], false);
  assert.ok(Math.abs(d.disabledRetained.ssSkin.Roughness[1] - 0.6) < 1e-5);
  assert.equal(d.disabledRetained.ssBurley.IOR[0], false);
  assert.equal(d.disabledRetained.ssBurley.Roughness[0], false);
  assert.equal(d.disabledRetained.ssBurley.Anisotropy[0], false);
  for (const [k, wantMeth, wantIor, wantRough, wantAniso] of [
    ['ssRw', 'random_walk', 1.42, 0.6, 0.3],
    ['ssSkin', 'random_walk_skin', 1.42, 1.0, 0.3],
    ['ssBurley', 'burley', 1.4, 1.0, 0.0],
    ['fakeBurleyDisabled', 'burley', 1.4, 1.0, 0.0],
  ]) {
    assert.equal(d[k][0], 'ok', `${k}: ${JSON.stringify(d[k])}`);
    assert.equal(d[k][1].closure, 'subsurface_scattering');
    assert.equal(d[k][1].params.subsurfaceMethod, wantMeth);
    assert.ok(Math.abs(d[k][1].params.subsurfaceIor - wantIor) < 1e-5, `${k} ior=${d[k][1].params.subsurfaceIor} want=${wantIor}`);
    assert.ok(Math.abs(d[k][1].params.roughness - wantRough) < 1e-5, `${k} rough=${d[k][1].params.roughness} want=${wantRough}`);
    assert.ok(Math.abs(d[k][1].params.subsurfaceAnisotropy - wantAniso) < 1e-5, `${k} aniso=${d[k][1].params.subsurfaceAnisotropy} want=${wantAniso}`);
  }
  assert.equal(d.transl[0], 'ok');
  assert.equal(d.transl[1].closure, 'translucent');
  assert.ok(Math.abs(d.transl[1].params.color[1] - 0.85) < 1e-5);
  assert.equal(d.translGraph[0], 'ok');
  assert.ok(d.translGraph[1].graph?.outputs?.color);
  for (const k of ['ssLegacy', 'pLegacy']) {
    assert.equal(d[k][0], 'err', `${k} 应被拒收`);
    assert.equal(d[k][1], 'contract.unsupported-input', `${k}: ${d[k]}`);
  }
  for (const k of ['slotSingleSss', 'slotMultiDiff', 'slotMultiThin']) {
    assert.equal(d[k][0], 'ok', `${k} 应放行：${JSON.stringify(d[k])}`);
  }
  for (const k of ['slotMultiSameSss', 'slotMultiMixedSss', 'slotMultiGraphSss']) {
    assert.equal(d[k][0], 'err', `${k} 多材质槽实体 SSS 必须拒收`);
    assert.equal(d[k][1], 'contract.unsupported-input', `${k}: ${JSON.stringify(d[k])}`);
  }
});

test('均质体积导出：volume_absorption/volume_scatter/principled_volume/volume_only/world.volume 正确导出，非均质/开放网格/黑体/非HG相位/混合体积/VDB/多槽体积显式拒收', { skip: SKIP, timeout: 60000 }, () => {
  const code = `
import json, sys
from contextlib import contextmanager
sys.path.insert(0, ${JSON.stringify(HERE)})
import bpy, export_pack

defaults = export_pack.principled_defaults()
out = {}

def new_vol_mat(name, surf_type=None, vol_type=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    t = m.node_tree
    t.nodes.clear()
    mo = t.nodes.new('ShaderNodeOutputMaterial')
    sn = None
    if surf_type is not None:
        sn = t.nodes.new(surf_type)
        t.links.new(sn.outputs[0], mo.inputs['Surface'])
    vn = None
    if vol_type is not None:
        vn = t.nodes.new(vol_type)
        t.links.new(vn.outputs[0], mo.inputs['Volume'])
    return m, t, mo, sn, vn

def try_entry(m):
    try:
        return ['ok', export_pack.material_entry(m, defaults)[0]]
    except export_pack.GraphError as e:
        return ['err', e.code, str(e)]

# 1. 吸收玻璃（Glass + Volume Absorption）
m, t, mo, sn, vn = new_vol_mat('glassAbs', 'ShaderNodeBsdfGlass', 'ShaderNodeVolumeAbsorption')
vn.inputs['Color'].default_value = (0.2, 0.85, 0.65, 1.0)
vn.inputs['Density'].default_value = 2.5
out['glassAbs'] = try_entry(m)

# 2. 纯体散射（仅连 Volume，Surface 悬空 -> closure='volume_only'）
m, t, mo, sn, vn = new_vol_mat('volSc', None, 'ShaderNodeVolumeScatter')
vn.inputs['Color'].default_value = (0.8, 0.7, 0.6, 1.0)
vn.inputs['Density'].default_value = 1.5
vn.inputs['Anisotropy'].default_value = 0.45
out['volSc'] = try_entry(m)

# 3. 原理化均质体积（含自发光，blackbody=0）
m, t, mo, sn, vn = new_vol_mat('volPrinc', None, 'ShaderNodeVolumePrincipled')
vn.inputs['Color'].default_value = (0.6, 0.7, 0.8, 1.0)
vn.inputs['Density'].default_value = 1.2
vn.inputs['Anisotropy'].default_value = -0.3
vn.inputs['Absorption Color'].default_value = (0.1, 0.3, 0.5, 1.0)
vn.inputs['Emission Strength'].default_value = 2.0
vn.inputs['Emission Color'].default_value = (1.0, 0.5, 0.1, 1.0)
vn.inputs['Blackbody Intensity'].default_value = 0.0
out['volPrinc'] = try_entry(m)

# 4. 拒收：非均质（噪声连入 Density）
m, t, mo, sn, vn = new_vol_mat('volHetero', None, 'ShaderNodeVolumeScatter')
nz = t.nodes.new('ShaderNodeTexNoise')
t.links.new(nz.outputs['Fac'], vn.inputs['Density'])
out['volHetero'] = try_entry(m)

# 5. 拒收：Principled Volume 黑体辐射（Blackbody Intensity > 0）
m, t, mo, sn, vn = new_vol_mat('volBlackbody', None, 'ShaderNodeVolumePrincipled')
vn.inputs['Blackbody Intensity'].default_value = 0.5
out['volBlackbody'] = try_entry(m)

# 6. 拒收：Volume Scatter 非 HG 相位函数
m, t, mo, sn, vn = new_vol_mat('volNonHg', None, 'ShaderNodeVolumeScatter')
if hasattr(vn, 'phase'):
    vn.phase = 'RAYLEIGH'
    out['volNonHg'] = try_entry(m)
else:
    out['volNonHg'] = ['err', 'contract.unsupported-input', 'no phase attr']

# 7. 拒收：Volume Mix Shader
m, t, mo, sn, vn = new_vol_mat('volMix', None, None)
mx = t.nodes.new('ShaderNodeMixShader')
va = t.nodes.new('ShaderNodeVolumeAbsorption')
vs = t.nodes.new('ShaderNodeVolumeScatter')
t.links.new(va.outputs[0], mx.inputs[1])
t.links.new(vs.outputs[0], mx.inputs[2])
t.links.new(mx.outputs[0], mo.inputs['Volume'])
out['volMix'] = try_entry(m)

# 8. collect 级别校验：闭合立方体体积放行 + world.volume 导出 + 开放网格/多槽体积/VDB 显式拒收
@contextmanager
def _noop_pose(_frame):
    yield

def _collect_mesh(tag, verts, faces, mats, world_vol=False, scale=(1.0, 1.0, 1.0)):
    scene = bpy.data.scenes.new(f'sc_vol_{tag}')
    w = bpy.data.worlds.new(f'w_vol_{tag}')
    w.use_nodes = True
    if world_vol:
        wt = w.node_tree
        wo = next(n for n in wt.nodes if n.type == 'OUTPUT_WORLD')
        ws = wt.nodes.new('ShaderNodeVolumeScatter')
        ws.inputs['Color'].default_value = (0.7, 0.8, 0.9, 1.0)
        ws.inputs['Density'].default_value = 0.08
        ws.inputs['Anisotropy'].default_value = 0.2
        wt.links.new(ws.outputs[0], wo.inputs['Volume'])
    scene.world = w
    bpy.context.window.scene = scene
    cam_data = bpy.data.cameras.new(f'cam_{tag}')
    cam = bpy.data.objects.new(f'cam_{tag}', cam_data)
    scene.collection.objects.link(cam)
    cam.location = (0, -4, 0)
    scene.camera = cam
    mesh = bpy.data.meshes.new(f'mesh_{tag}')
    mesh.from_pydata(verts, [], faces)
    for mat in mats:
        mesh.materials.append(mat)
    if len(mats) > 1 and len(mesh.polygons) > 1:
        mesh.polygons[0].material_index = 0
        mesh.polygons[1].material_index = 1
    obj = bpy.data.objects.new(f'obj_{tag}', mesh)
    obj.scale = scale
    scene.collection.objects.link(obj)
    entities = [{'name': obj.name, 'class': 'part', 'id': 1, '_roots': [obj.name]}]
    job = {'frames': [1], 'packId': f'pack:vol-{tag}@1', 'sourceSha256': '0'*64, 'label': tag}
    try:
        c = export_pack.collect(scene, entities, job, _noop_pose)
        return ['ok', c[0]['world']]
    except export_pack.GraphError as e:
        return ['err', e.code, str(e)]

cube_v = [(-1,-1,-1),(1,-1,-1),(1,1,-1),(-1,1,-1),(-1,-1,1),(1,-1,1),(1,1,1),(-1,1,1)]
cube_f = [(0,3,2,1),(4,5,6,7),(0,1,5,4),(2,3,7,6),(1,2,6,5),(3,0,4,7)]
cube_flipped_f = [(0,1,2,3),(4,5,6,7),(0,1,5,4),(2,3,7,6),(1,2,6,5),(3,0,4,7)]
cube_all_flipped_f = [tuple(reversed(f)) for f in cube_f]
inner_v = [(x * 0.5, y * 0.5, z * 0.5) for (x, y, z) in cube_v]
hollow_v = cube_v + inner_v
hollow_valid_f = cube_f + [tuple(i + 8 for i in reversed(f)) for f in cube_f]
hollow_bad_cavity_f = cube_f + [tuple(i + 8 for i in f) for f in cube_f]
tiny_cube_v = [(x * 1e-7, y * 1e-7, z * 1e-7) for (x, y, z) in cube_v]
zero_area_v = [(0,0,0),(1,0,0),(0,1,0),(0,0,0)]
zero_area_f = [(0,2,1),(0,1,3),(1,2,3),(2,0,3)]
plane_v = [(-1,-1,0),(1,-1,0),(1,1,0),(-1,1,0)]
plane_f = [(0,1,2,3)]
mat_plain = bpy.data.materials.new('volPlain')
mat_plain.use_nodes = True

out['closedVolAndWorld'] = _collect_mesh('closed', cube_v, cube_f, [bpy.data.materials['volSc']], world_vol=True)
out['hollowValidVol'] = _collect_mesh('hollow_ok', hollow_v, hollow_valid_f, [bpy.data.materials['volSc']])
out['mirroredOutwardVol'] = _collect_mesh('mirror_ok', cube_v, cube_f, [bpy.data.materials['volSc']], scale=(-1.0, 1.0, 1.0))
out['tinyScaledUpVol'] = _collect_mesh('tiny_ok', tiny_cube_v, cube_f, [bpy.data.materials['volSc']], scale=(1e7, 1e7, 1e7))
out['openVolMesh'] = _collect_mesh('open', plane_v, plane_f, [bpy.data.materials['volSc']])
out['flippedVolMesh'] = _collect_mesh('flipped', cube_v, cube_flipped_f, [bpy.data.materials['volSc']])
out['allFlippedVolMesh'] = _collect_mesh('all_flipped', cube_v, cube_all_flipped_f, [bpy.data.materials['volSc']])
out['mirroredInwardVol'] = _collect_mesh('mirror_bad', cube_v, cube_all_flipped_f, [bpy.data.materials['volSc']], scale=(-1.0, 1.0, 1.0))
out['hollowBadCavityVol'] = _collect_mesh('hollow_bad', hollow_v, hollow_bad_cavity_f, [bpy.data.materials['volSc']])
out['zeroAreaVolMesh'] = _collect_mesh('zeroarea', zero_area_v, zero_area_f, [bpy.data.materials['volSc']])
out['multiSlotVol'] = _collect_mesh('multislot', cube_v, cube_f, [mat_plain, bpy.data.materials['volSc']])

# 9. Blender VOLUME 对象拒收：首帧可见 + 两帧动画首帧隐藏次帧显现
def _collect_with_vdb(tag, frames, hide_by_frame):
    scene = bpy.data.scenes.new(f'sc_vdb_{tag}')
    w = bpy.data.worlds.new(f'w_vdb_{tag}')
    w.use_nodes = True
    scene.world = w
    bpy.context.window.scene = scene
    cam_data = bpy.data.cameras.new(f'cam_vdb_{tag}')
    cam = bpy.data.objects.new(f'cam_vdb_{tag}', cam_data)
    scene.collection.objects.link(cam)
    cam.location = (0, -4, 0)
    scene.camera = cam
    mesh = bpy.data.meshes.new(f'mesh_vdb_{tag}')
    mesh.from_pydata(cube_v, [], cube_f)
    mesh.materials.append(mat_plain)
    obj = bpy.data.objects.new(f'obj_vdb_{tag}', mesh)
    scene.collection.objects.link(obj)
    vol_data = bpy.data.volumes.new(f'vdb_data_{tag}')
    vol_obj = bpy.data.objects.new(f'vdb_obj_{tag}', vol_data)
    scene.collection.objects.link(vol_obj)
    for fr, hidden in hide_by_frame.items():
        vol_obj.hide_render = hidden
        vol_obj.keyframe_insert('hide_render', frame=fr)
    @contextmanager
    def _frame_pose(frame):
        scene.frame_set(frame)
        yield
    entities = [{'name': obj.name, 'class': 'part', 'id': 1, '_roots': [obj.name]}]
    job = {'frames': frames, 'packId': f'pack:vdb-{tag}@1', 'sourceSha256': '0'*64, 'label': tag}
    try:
        export_pack.collect(scene, entities, job, _frame_pose)
        return ['ok']
    except export_pack.GraphError as e:
        return ['err', e.code, str(e)]

out['frame0Vdb'] = _collect_with_vdb('f0', [1], {1: False})
out['lateVdb'] = _collect_with_vdb('late', [1, 2], {1: True, 2: False})

print('VOLJSON' + json.dumps(out, ensure_ascii=False))
`;
  const r = spawnSync(BLENDER, ['-b', '-noaudio', '--factory-startup', '--python-exit-code', '1', '--python-expr', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const d = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('VOLJSON')).slice(7));
  assert.equal(d.glassAbs[0], 'ok', JSON.stringify(d.glassAbs));
  assert.equal(d.glassAbs[1].closure, 'glass');
  assert.equal(d.glassAbs[1].volume.kind, 'absorption');
  assert.equal(d.glassAbs[1].volume.homogeneous, true);
  assert.ok(Math.abs(d.glassAbs[1].volume.density - 2.5) < 1e-5);
  assert.equal(d.volSc[0], 'ok', JSON.stringify(d.volSc));
  assert.equal(d.volSc[1].closure, 'volume_only');
  assert.equal(d.volSc[1].volume.kind, 'scatter');
  assert.ok(Math.abs(d.volSc[1].volume.anisotropy - 0.45) < 1e-5);
  assert.equal(d.volPrinc[0], 'ok', JSON.stringify(d.volPrinc));
  assert.equal(d.volPrinc[1].closure, 'volume_only');
  assert.equal(d.volPrinc[1].volume.kind, 'principled');
  assert.ok(Math.abs(d.volPrinc[1].volume.emissionStrength - 2.0) < 1e-5);
  assert.equal(d.closedVolAndWorld[0], 'ok', JSON.stringify(d.closedVolAndWorld));
  assert.equal(d.closedVolAndWorld[1].volume.kind, 'scatter');
  assert.ok(Math.abs(d.closedVolAndWorld[1].volume.density - 0.08) < 1e-5);
  for (const k of ['hollowValidVol', 'mirroredOutwardVol', 'tinyScaledUpVol']) {
    assert.equal(d[k][0], 'ok', `${k} 合法体积网格应放行：${JSON.stringify(d[k])}`);
  }
  for (const k of ['volHetero', 'volBlackbody', 'volNonHg', 'volMix', 'openVolMesh', 'flippedVolMesh', 'allFlippedVolMesh', 'mirroredInwardVol', 'hollowBadCavityVol', 'zeroAreaVolMesh', 'multiSlotVol', 'frame0Vdb', 'lateVdb']) {
    assert.equal(d[k][0], 'err', `${k} 必须被显式拒收`);
    assert.equal(d[k][1], 'contract.unsupported-input', `${k}: ${JSON.stringify(d[k])}`);
  }
  assert.match(d.lateVdb[2], /第 2 帧/, `次帧显现 VDB 报错应带帧号：${d.lateVdb[2]}`);
  assert.match(d.flippedVolMesh[2], /绕序/, `单面翻面立方体应报绕序冲突：${d.flippedVolMesh[2]}`);
  assert.match(d.allFlippedVolMesh[2], /朝向错误|整壳反向/, `整壳反向立方体应报朝向错误：${d.allFlippedVolMesh[2]}`);
  assert.match(d.mirroredInwardVol[2], /朝向错误|整壳反向/, `镜像整壳反向立方体应报朝向错误：${d.mirroredInwardVol[2]}`);
  assert.match(d.hollowBadCavityVol[2], /内腔壳/, `错误内腔朝向应报内腔壳朝向错误：${d.hollowBadCavityVol[2]}`);
  assert.match(d.zeroAreaVolMesh[2], /零面积/, `零面积网格应报零面积退化：${d.zeroAreaVolMesh[2]}`);
});

test('自发光、透明与多闭包组合图导出：覆盖独立节点、Add/Mix 组合树、悬空口与节点组展开，并通过契约与核心校验', { skip: SKIP, timeout: 120000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'beiming-pack-closure-graph-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const code = `
import contextlib, json, sys
sys.path.insert(0, ${JSON.stringify(HERE)})
import bpy, export_pack

scene = bpy.context.scene
for o in list(scene.objects):
    bpy.data.objects.remove(o, do_unlink=True)
bpy.ops.object.camera_add(location=(0, -6, 2))
scene.camera = bpy.context.object

def make_cube(name, loc, mat):
    bpy.ops.mesh.primitive_cube_add(location=loc)
    o = bpy.context.object
    o.name = name
    o.data.materials.append(mat)
    return o

# 1. 独立 Emission（节点图驱动颜色与强度）
m_em = bpy.data.materials.new('mat_emit')
m_em.use_nodes = True
t = m_em.node_tree
t.nodes.clear()
out_em = t.nodes.new('ShaderNodeOutputMaterial')
em = t.nodes.new('ShaderNodeEmission')
co = t.nodes.new('ShaderNodeTexCoord')
nz = t.nodes.new('ShaderNodeTexNoise')
ramp = t.nodes.new('ShaderNodeValToRGB')
t.links.new(co.outputs['Object'], nz.inputs['Vector'])
t.links.new(nz.outputs['Fac'], ramp.inputs['Fac'])
t.links.new(ramp.outputs['Color'], em.inputs['Color'])
em.inputs['Strength'].default_value = 3.5
t.links.new(em.outputs['Emission'], out_em.inputs['Surface'])

# 2. 独立 Transparent BSDF
m_tr = bpy.data.materials.new('mat_trans')
m_tr.use_nodes = True
t = m_tr.node_tree
t.nodes.clear()
out_tr = t.nodes.new('ShaderNodeOutputMaterial')
tr = t.nodes.new('ShaderNodeBsdfTransparent')
tr.inputs['Color'].default_value = (0.8, 0.4, 0.2, 1.0)
t.links.new(tr.outputs['BSDF'], out_tr.inputs['Surface'])

# 3. closure: "graph" — Add(Emission, Transparent)
m_add = bpy.data.materials.new('mat_add_em_tr')
m_add.use_nodes = True
t = m_add.node_tree
t.nodes.clear()
out_a = t.nodes.new('ShaderNodeOutputMaterial')
add_s = t.nodes.new('ShaderNodeAddShader')
em_a = t.nodes.new('ShaderNodeEmission')
em_a.inputs['Color'].default_value = (1.0, 0.5, 0.2, 1.0)
em_a.inputs['Strength'].default_value = 2.0
tr_a = t.nodes.new('ShaderNodeBsdfTransparent')
tr_a.inputs['Color'].default_value = (0.5, 0.5, 0.5, 1.0)
t.links.new(em_a.outputs['Emission'], add_s.inputs[0])
t.links.new(tr_a.outputs['BSDF'], add_s.inputs[1])
t.links.new(add_s.outputs['Shader'], out_a.inputs['Surface'])

# 4. closure: "graph" — Mix(Principled, dangling)
m_mix = bpy.data.materials.new('mat_mix_dangle')
m_mix.use_nodes = True
t = m_mix.node_tree
t.nodes.clear()
out_m = t.nodes.new('ShaderNodeOutputMaterial')
mx = t.nodes.new('ShaderNodeMixShader')
mx.inputs['Fac'].default_value = 0.4
pr = t.nodes.new('ShaderNodeBsdfPrincipled')
pr.inputs['Base Color'].default_value = (0.3, 0.6, 0.9, 1.0)
t.links.new(pr.outputs['BSDF'], mx.inputs[1])
t.links.new(mx.outputs['Shader'], out_m.inputs['Surface'])

# 5. closure: "graph" — 经 ShaderNodeGroup 包装的 Mix(Glass, Transparent)
grp_tree = bpy.data.node_groups.new('GlassMixGroup', 'ShaderNodeTree')
grp_tree.interface.new_socket(name='Shader', in_out='OUTPUT', socket_type='NodeSocketShader')
g_out = grp_tree.nodes.new('NodeGroupOutput')
g_mx = grp_tree.nodes.new('ShaderNodeMixShader')
g_gl = grp_tree.nodes.new('ShaderNodeBsdfGlass')
g_tr = grp_tree.nodes.new('ShaderNodeBsdfTransparent')
grp_tree.links.new(g_gl.outputs['BSDF'], g_mx.inputs[1])
grp_tree.links.new(g_tr.outputs['BSDF'], g_mx.inputs[2])
grp_tree.links.new(g_mx.outputs['Shader'], g_out.inputs['Shader'])

m_grp = bpy.data.materials.new('mat_group_closure')
m_grp.use_nodes = True
t = m_grp.node_tree
t.nodes.clear()
out_g = t.nodes.new('ShaderNodeOutputMaterial')
g_node = t.nodes.new('ShaderNodeGroup')
g_node.node_tree = grp_tree
t.links.new(g_node.outputs['Shader'], out_g.inputs['Surface'])

objs = [
    make_cube('c_em', (-4, 0, 1), m_em),
    make_cube('c_tr', (-2, 0, 1), m_tr),
    make_cube('c_add', (0, 0, 1), m_add),
    make_cube('c_mix', (2, 0, 1), m_mix),
    make_cube('c_grp', (4, 0, 1), m_grp),
]
@contextlib.contextmanager
def pose(_f):
    yield
entities = [{'name': o.name, 'id': i + 1, 'class': 'part', '_roots': [o.name]} for i, o in enumerate(objs)]
job = {'outDir': ${JSON.stringify(join(root, 'pack'))}, 'frames': [0], 'packId': 'pack:cg@1', 'label': 'cg', 'sourceSha256': '0' * 64}
res = export_pack.export_scene_pack(scene, entities, job, pose)
print('CGPACK' + json.dumps(res['stats'], ensure_ascii=False))
`;
  const r = spawnSync(BLENDER, ['-b', '-noaudio', '--factory-startup', '--python-exit-code', '1', '--python-expr', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const stats = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('CGPACK')).slice(6));
  const { pack } = await verifyScenePackDir(join(root, 'pack'), { blenderStats: stats });
  const byName = Object.fromEntries(pack.materials.map((m) => [m.name, m]));
  assert.equal(byName.mat_emit.closure, 'emission');
  assert.equal(byName.mat_emit.params.strength, 3.5);
  assert.ok(byName.mat_emit.graph?.outputs?.color);
  assert.equal(byName.mat_trans.closure, 'transparent');
  assert.deepEqual(byName.mat_trans.params.color.map((x) => Math.round(x * 10) / 10), [0.8, 0.4, 0.2]);
  assert.equal(byName.mat_add_em_tr.closure, 'graph');
  assert.deepEqual(byName.mat_add_em_tr.params, {});
  assert.ok(byName.mat_add_em_tr.graph.outputs.surface);
  assert.equal(byName.mat_mix_dangle.closure, 'graph');
  const mxNode = byName.mat_mix_dangle.graph.nodes.find((n) => n.type === 'mix_closure');
  assert.ok(mxNode.inputs.shader1);
  assert.equal(mxNode.inputs.shader2, undefined);
  assert.equal(byName.mat_group_closure.closure, 'graph');
  assert.ok(byName.mat_group_closure.graph.nodes.some((n) => n.type === 'glass_bsdf'));

  const bin = coreRenderer();
  if (!bin.skip) {
    const info = spawnSync(bin, ['pack-info', join(root, 'pack'), '--width', '64', '--height', '64', '--presets', PRESETS], { encoding: 'utf8' });
    assert.equal(info.status, 0, info.stderr);
  }
});
