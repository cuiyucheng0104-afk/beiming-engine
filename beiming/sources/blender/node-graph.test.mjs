// 材质节点树 → 场景包 graph（node_graph.py）的单元测试：用假节点对象驱动，不要 Blender。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const CAPS = JSON.parse(readFileSync(new URL('../core/node-caps.json', import.meta.url), 'utf8'));

const FAKES = `
import json, sys
sys.path.insert(0, ${JSON.stringify(HERE)})
import node_graph as ng
CAPS = ng.load_caps()

class Sockets(list):
    def __getitem__(self, key):
        return next(s for s in self if s.identifier == key) if isinstance(key, str) else list.__getitem__(self, key)

class Sock:
    def __init__(self, node, identifier, value=0.0, hide_value=False, type=None):
        self.node, self.identifier, self.name, self.default_value = node, identifier, identifier, value
        self.links, self.enabled, self.hide_value = [], True, hide_value
        self.type = type or (('RGBA' if 'Color' in identifier else 'VECTOR') if isinstance(value, list) else 'VALUE')
    @property
    def is_linked(self):
        return bool(self.links)

class Link:
    def __init__(self, a, b):
        self.from_node, self.from_socket, self.to_socket = a.node, a, b
        self.is_valid, self.is_muted = True, False

class Ramp:
    def __init__(self, elements, interpolation='LINEAR', color_mode='RGB'):
        self.elements, self.interpolation, self.color_mode = elements, interpolation, color_mode

class TexMapping:
    def __init__(self, translation=(0.0, 0.0, 0.0), rotation=(0.0, 0.0, 0.0), scale=(1.0, 1.0, 1.0), vector_type='POINT', axes=('X', 'Y', 'Z')):
        self.translation, self.rotation, self.scale, self.vector_type = translation, rotation, scale, vector_type
        self.mapping_x, self.mapping_y, self.mapping_z = axes

class El:
    def __init__(self, position, color):
        self.position, self.color = position, color

SPEC = {
    'ShaderNodeMath': (['Value', 'Value_001', 'Value_002'], ['Value'], dict(operation='ADD', use_clamp=False)),
    'ShaderNodeMapRange': (['Value', 'From Min', 'From Max', 'To Min', 'To Max', 'Steps'], ['Result'],
                           dict(data_type='FLOAT', interpolation_type='LINEAR', clamp=True)),
    'ShaderNodeMixRGB': (['Fac', 'Color1', 'Color2'], ['Color'], dict(blend_type='MIX', use_clamp=False)),
    'ShaderNodeAmbientOcclusion': (['Color', 'Distance', 'Normal'], ['Color', 'AO'], dict(samples=16, inside=False, only_local=False)),
    'ShaderNodeBevel': (['Radius', 'Normal'], ['Normal'], dict(samples=4)),
    'ShaderNodeMapping': (['Vector', 'Location', 'Rotation', 'Scale'], ['Vector'], dict(vector_type='POINT')),
    'ShaderNodeTexNoise': (['Vector', 'W', 'Scale', 'Detail', 'Roughness', 'Lacunarity', 'Offset', 'Gain', 'Distortion'], ['Fac', 'Color'],
                           dict(noise_dimensions='3D', noise_type='FBM', normalize=True)),
    'ShaderNodeTexCoord': ([], ['Generated', 'Normal', 'UV', 'Object'], dict(object=None, from_instancer=False)),
    'ShaderNodeBump': (['Strength', 'Distance', 'Filter Width', 'Height', 'Normal'], ['Normal'], dict(invert=False)),
    'ShaderNodeCameraData': ([], ['View Vector', 'View Z Depth', 'View Distance'], {}),
    'ShaderNodeValToRGB': (['Fac'], ['Color', 'Alpha'], {}),
    'ShaderNodeVectorMath': (['Vector', 'Vector_001', 'Vector_002', 'Scale'], ['Vector', 'Value'], dict(operation='MULTIPLY')),
    'ShaderNodeTexWave': (['Vector', 'Scale', 'Distortion', 'Detail', 'Detail Scale', 'Detail Roughness', 'Phase Offset'], [('Color', 'RGBA'), ('Fac', 'VALUE')],
                          dict(wave_type='BANDS', bands_direction='X', rings_direction='X', wave_profile='SIN')),
    'ShaderNodeTexVoronoi': (['Vector', 'W', 'Scale', 'Detail', 'Roughness', 'Lacunarity', 'Smoothness', 'Exponent', 'Randomness'],
                             [('Distance', 'VALUE'), ('Color', 'RGBA'), ('Position', 'VECTOR'), ('W', 'VALUE'), ('Radius', 'VALUE')],
                             dict(voronoi_dimensions='3D', feature='F1', distance='EUCLIDEAN', normalize=False)),
    'ShaderNodeLayerWeight': (['Blend', 'Normal'], [('Fresnel', 'VALUE'), ('Facing', 'VALUE')], {}),
    'ShaderNodeNewGeometry': ([], ['Position', 'Normal', 'Incoming', ('Backfacing', 'VALUE')], {}),
    'ShaderNodeAttribute': ([], [('Fac', 'VALUE')], dict(attribute_type='GEOMETRY', attribute_name='a')),
    'ShaderNodeMix': ([('Factor_Float', 'VALUE'), ('Factor_Vector', 'VECTOR'), ('A_Float', 'VALUE'), ('B_Float', 'VALUE'), ('A_Vector', 'VECTOR'),
                       ('B_Vector', 'VECTOR'), ('A_Color', 'RGBA'), ('B_Color', 'RGBA')],
                      [('Result_Float', 'VALUE'), ('Result_Vector', 'VECTOR'), ('Result_Color', 'RGBA'), ('Result_Rotation', 'ROTATION')],
                      dict(data_type='FLOAT', blend_type='MIX', clamp_factor=True, clamp_result=False, factor_mode='UNIFORM')),
    'ShaderNodeSeparateXYZ': (['Vector'], [('X', 'VALUE'), ('Y', 'VALUE'), ('Z', 'VALUE')], {}),
    'ShaderNodeCombineXYZ': ([('X', 'VALUE'), ('Y', 'VALUE'), ('Z', 'VALUE')], ['Vector'], {}),
    'ShaderNodeBsdfPrincipled': (['Base Color', 'Metallic', 'Roughness', 'Normal', 'Emission Color', 'Alpha'], [], {}),
    'NodeReroute': (['Input'], ['Output'], {}),
    'NodeGroupInput': ([], [], {}),
    'NodeGroupOutput': ([], [], dict(is_active_output=True)),
    'ShaderNodeGroup': ([], [], dict(node_tree=None)),
}
OUT_TYPES = {'Fac': 'VALUE', 'Value': 'VALUE', 'Result': 'VALUE', 'AO': 'VALUE', 'View Distance': 'VALUE', 'View Z Depth': 'VALUE',
             'Alpha': 'VALUE', 'Color': 'RGBA'}
VECTORS = {'Vector', 'Location', 'Rotation', 'Normal', 'Vector_001', 'Vector_002', 'Color', 'Color1', 'Color2', 'Base Color', 'Emission Color'}

class Node:
    count = 0
    def __init__(self, kind, name=None, ins=None, outs=None, rtype='VALUE', **options):
        # 组接口与转接点的插口：ins/outs 里写 (标识, 类型)，转接点用 rtype
        Node.count += 1
        spec_in, spec_out, defaults = SPEC[kind]
        self.bl_idname, self.name, self.mute, self.internal_links = kind, name or f'{kind}.{Node.count:03d}', False, []
        vec = lambda i: [0.5, 0.25, 0.125, 1.0] if i.startswith('Color') or i.endswith('Color') else [0.0, 0.0, 0.0]
        ident = lambda i: i if isinstance(i, str) else i[0]
        typed = lambda i: rtype if kind == 'NodeReroute' else (None if isinstance(i, str) else i[1])
        value = lambda i, t: (0.5 if t in (None, 'VALUE') else [0.5, 0.5, 0.5, 1.0]) if not isinstance(i, str) or kind == 'NodeReroute' else \
            (vec(i) if i in VECTORS and not (kind == 'ShaderNodeMapping' and i == 'Scale') else 0.5)
        self.inputs = Sockets(Sock(self, ident(i), value(i, typed(i)), hide_value=(kind, i) == ('ShaderNodeTexNoise', 'Vector'), type=typed(i))
                              for i in (ins or spec_in))
        if kind == 'ShaderNodeMapping':
            self.inputs['Scale'].default_value, self.inputs['Scale'].type = [1.0, 1.0, 1.0], 'VECTOR'
        self.outputs = Sockets(Sock(self, ident(o), type=typed(o) or OUT_TYPES.get(ident(o), 'VECTOR')) for o in (outs or spec_out))
        for k, v in {**defaults, **options}.items():
            setattr(self, k, v)
        if kind == 'ShaderNodeValToRGB' and 'color_ramp' not in options:
            self.color_ramp = Ramp([El(0.0, [0, 0, 0, 1]), El(1.0, [1, 0.5, 0.25, 1])])

def link(a, out, b, inp):
    s, t = a.outputs[out], b.inputs[inp]
    l = Link(s, t)
    s.links.append(l)
    t.links = [l]
    return l

class Tree:
    def __init__(self, nodes):
        self.nodes = nodes

def bsdf():
    return Node('ShaderNodeBsdfPrincipled', 'Principled BSDF')

def run(material, shader, caps=CAPS):
    try:
        graph, params, uses_object = ng.build_graph(material, shader, caps)
        return {'graph': graph, 'params': params, 'object': uses_object}
    except ng.GraphError as e:
        return {'code': e.code, 'message': str(e)}
`;

function python(body, prelude = '') {
  const r = spawnSync(PYTHON, ['-B', '-c', `${FAKES}\n${prelude}\nprint('RESULT' + json.dumps(${body}, ensure_ascii=False))`], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('RESULT')).slice(6));
}
// 纯标准库：照目录里其它测试的做法直接起 python3（Windows 上没有 python3 时用 python），都没有就跳过
const PYTHON = ['python3', 'python'].find((p) => spawnSync(p, ['-c', 'import sys; assert sys.version_info >= (3, 8)']).status === 0);
const NO_PY = !PYTHON && '本机没有 Python 3.8 以上';

test('能力表里每种已支持的节点都有输入、输出、选项的映射，名字与能力表一致', { skip: NO_PY }, () => {
  const tables = python(`{t: [sorted(ng.INPUTS[t].values()), sorted(ng.OUTPUTS[t].values()), sorted(ng.OPTIONS.get(t, {}))] for t in ng.INPUTS}`);
  const supported = Object.entries(CAPS.nodes).filter(([, e]) => e.status === 'supported');
  assert.deepEqual(Object.keys(tables).sort(), supported.map(([t]) => t).sort());
  for (const [type, entry] of supported) {
    assert.deepEqual(tables[type][0], Object.keys(entry.inputs).sort(), type);
    assert.deepEqual(tables[type][1], Object.keys(entry.outputs).sort(), type);
    assert.deepEqual(tables[type][2], Object.keys(entry.options ?? {}).sort(), type);
  }
});

test('一棵用到全部已支持节点的树：映射、常数输入、只写 RGB、没连到输出的节点不写', { skip: NO_PY }, () => {
  const r = python(`(lambda: (
    b := bsdf(),
    co := Node('ShaderNodeTexCoord', 'co'),
    mp := Node('ShaderNodeMapping', 'map'),
    nz := Node('ShaderNodeTexNoise', 'noise', noise_type='FBM'),
    rp := Node('ShaderNodeValToRGB', 'ramp'),
    ao := Node('ShaderNodeAmbientOcclusion', 'ao', samples=8, only_local=True),
    mr := Node('ShaderNodeMapRange', 'step', interpolation_type='SMOOTHSTEP', clamp=False),
    mx := Node('ShaderNodeMixRGB', 'mix'),
    vm := Node('ShaderNodeVectorMath', 'len', operation='LENGTH'),
    cam := Node('ShaderNodeCameraData', 'cam'),
    m := Node('ShaderNodeMath', 'r', operation='MULTIPLY_ADD', use_clamp=True),
    bv := Node('ShaderNodeBevel', 'bevel'),
    bp := Node('ShaderNodeBump', 'bump', invert=True),
    stray := Node('ShaderNodeTexNoise', 'stray'),
    link(co, 'Object', mp, 'Vector'), link(mp, 'Vector', nz, 'Vector'), link(nz, 'Fac', rp, 'Fac'),
    link(ao, 'AO', mr, 'Value'), link(mr, 'Result', mx, 'Fac'), link(rp, 'Color', mx, 'Color1'),
    link(mx, 'Color', b, 'Base Color'),
    link(co, 'Object', vm, 'Vector'), link(vm, 'Value', m, 'Value'), link(cam, 'View Distance', m, 'Value_001'),
    link(m, 'Value', b, 'Roughness'),
    link(nz, 'Fac', bp, 'Height'), link(bp, 'Normal', b, 'Normal'), link(co, 'Object', stray, 'Vector'),
    r := run('wood', b),
    b2 := bsdf(), link(bv, 'Normal', b2, 'Normal'), r2 := run('beveled', b2),
    b3 := bsdf(), co2 := Node('ShaderNodeTexCoord', 'co2'), sep := Node('ShaderNodeSeparateXYZ', 'sep'), comb := Node('ShaderNodeCombineXYZ', 'comb'),
    mf := Node('ShaderNodeMix', 'mf', clamp_factor=False), mv := Node('ShaderNodeMix', 'mv', data_type='VECTOR'),
    mc := Node('ShaderNodeMix', 'mc', data_type='RGBA', clamp_result=True),
    link(co2, 'Object', sep, 'Vector'), link(sep, 'X', mf, 'A_Float'), link(sep, 'Y', comb, 'X'), link(comb, 'Vector', mv, 'B_Vector'),
    link(mf, 'Result_Float', mv, 'Factor_Float'), link(mv, 'Result_Vector', mc, 'B_Color'), link(sep, 'Z', mc, 'Factor_Float'),
    link(mc, 'Result_Color', b3, 'Base Color'), link(mf, 'Result_Float', b3, 'Roughness'), r3 := run('mixes', b3),
    b4 := bsdf(), co4 := Node('ShaderNodeTexCoord', 'co4'), lw := Node('ShaderNodeLayerWeight', 'lw'),
    wv := Node('ShaderNodeTexWave', 'wave', bands_direction='Z'), vo := Node('ShaderNodeTexVoronoi', 'cells', distance='CHEBYCHEV'),
    m4 := Node('ShaderNodeMath', 'm4', operation='MULTIPLY_ADD'),
    [setattr(vo.inputs[k], 'enabled', False) for k in ('W', 'Smoothness', 'Exponent')],
    link(co4, 'Object', wv, 'Vector'), link(co4, 'Object', vo, 'Vector'), link(lw, 'Facing', m4, 'Value'), link(wv, 'Fac', m4, 'Value_001'),
    link(vo, 'Distance', m4, 'Value_002'), link(m4, 'Value', b4, 'Roughness'), link(vo, 'Color', b4, 'Base Color'), link(lw, 'Fresnel', b4, 'Metallic'),
    r4 := run('layered', b4),
    {**r, 'bevel': r2, 'mixes': r3, 'layered': r4})[-1])()`);
  const { graph } = r;
  assert.deepEqual(r.bevel.graph, { nodes: [{ id: 'bevel', type: 'bevel', samples: 4, inputs: { radius: 0.5 } }],
    outputs: { normal: { node: 'bevel', output: 'normal' } } });
  assert.ok(graph, JSON.stringify(r));
  const byId = Object.fromEntries(graph.nodes.map((n) => [n.id, n]));
  assert.deepEqual(Object.keys(byId).sort(), ['ao', 'bump', 'cam', 'co', 'co#blender-axes', 'len', 'map', 'mix', 'noise', 'r', 'ramp', 'step']);
  assert.deepEqual(new Set([...graph.nodes.map((n) => n.type), 'bevel', ...r.mixes.graph.nodes.map((n) => n.type), ...r.layered.graph.nodes.map((n) => n.type)]), new Set(Object.entries(CAPS.nodes).filter(([, e]) => e.status === 'supported').map(([t]) => t)));
  assert.deepEqual(graph.outputs, { baseColor: { node: 'mix', output: 'color' },
    roughness: { node: 'r', output: 'value' }, normal: { node: 'bump', output: 'normal' } });
  assert.equal(r.object, true);
  assert.deepEqual(byId.noise, { id: 'noise', type: 'noise_texture', dimensions: '3d', noiseType: 'fbm', normalize: true,
    inputs: { vector: { node: 'map', output: 'vector' }, scale: 0.5, detail: 0.5, roughness: 0.5, lacunarity: 0.5, distortion: 0.5 } });
  assert.deepEqual(byId.map, { id: 'map', type: 'mapping', vectorType: 'point',
    inputs: { vector: { node: 'co#blender-axes', output: 'vector' }, location: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } });
  assert.deepEqual(byId.ramp, { id: 'ramp', type: 'rgb_ramp', interpolation: 'linear', colorMode: 'rgb',
    elements: [{ position: 0, color: [0, 0, 0] }, { position: 1, color: [1, 0.5, 0.25] }], inputs: { fac: { node: 'noise', output: 'fac' } } });
  assert.deepEqual(byId.mix, { id: 'mix', type: 'mix', blend: 'mix', clamp: false,
    inputs: { fac: { node: 'step', output: 'result' }, color1: { node: 'ramp', output: 'color' }, color2: [0.5, 0.25, 0.125] } });
  assert.deepEqual(byId.step, { id: 'step', type: 'map_range', dataType: 'float', interpolation: 'smoothstep', clamp: false,
    inputs: { value: { node: 'ao', output: 'ao' }, fromMin: 0.5, fromMax: 0.5, toMin: 0.5, toMax: 0.5 } });
  assert.deepEqual(byId.ao, { id: 'ao', type: 'ambient_occlusion', samples: 8, inside: false, onlyLocal: true, inputs: { distance: 0.5 } });
  assert.deepEqual(byId.r, { id: 'r', type: 'math', operation: 'multiply_add', clamp: true,
    inputs: { a: { node: 'len', output: 'value' }, b: { node: 'cam', output: 'viewDistance' }, c: 0.5 } });
  assert.deepEqual(byId.len, { id: 'len', type: 'vector_math', operation: 'length', inputs: { a: { node: 'co#blender-axes', output: 'vector' }, b: [0, 0, 0] } });
  assert.deepEqual(byId.bump, { id: 'bump', type: 'bump', invert: true,
    inputs: { strength: 0.5, distance: 0.5, filterWidth: 0.5, height: { node: 'noise', output: 'fac' } } });
  assert.deepEqual(byId.co, { id: 'co', type: 'texture_coordinate', inputs: {} });
  assert.deepEqual(byId.cam, { id: 'cam', type: 'camera', inputs: {} });
  // 新版 Mix 按数据类型写成三种节点，插口标识去掉类型后缀；拆合向量逐个分量
  const mixes = Object.fromEntries(r.mixes.graph.nodes.map((n) => [n.id, n]));
  assert.deepEqual(Object.keys(mixes).sort(), ['co2', 'co2#blender-axes', 'comb', 'mc', 'mf', 'mv', 'sep']);
  assert.deepEqual(r.mixes.graph.outputs, { baseColor: { node: 'mc', output: 'result' }, roughness: { node: 'mf', output: 'result' } });
  assert.deepEqual(mixes.sep, { id: 'sep', type: 'separate_xyz', inputs: { vector: { node: 'co2#blender-axes', output: 'vector' } } });
  assert.deepEqual(mixes.comb, { id: 'comb', type: 'combine_xyz', inputs: { x: { node: 'sep', output: 'y' }, y: 0.5, z: 0.5 } });
  assert.deepEqual(mixes.mf, { id: 'mf', type: 'mix_float', clampFactor: false,
    inputs: { factor: 0.5, a: { node: 'sep', output: 'x' }, b: 0.5 } });
  assert.deepEqual(mixes.mv, { id: 'mv', type: 'mix_vector', factorMode: 'uniform', clampFactor: true,
    inputs: { factor: { node: 'mf', output: 'result' }, a: [0.5, 0.5, 0.5], b: { node: 'comb', output: 'vector' } } });
  assert.deepEqual(mixes.mc, { id: 'mc', type: 'mix_color', blendType: 'mix', clampFactor: true, clampResult: true,
    inputs: { factor: { node: 'sep', output: 'z' }, a: [0.5, 0.5, 0.5], b: { node: 'mv', output: 'result' } } });
  // 层权重的法线没接线：接一个几何法线节点（着色法线）；波纹、Voronoi 的选项与输入照能力表写，停用的插口不写
  const layered = Object.fromEntries(r.layered.graph.nodes.map((n) => [n.id, n]));
  assert.deepEqual(Object.keys(layered).sort(), ['Shading Normal#geometry', 'cells', 'co4', 'co4#blender-axes', 'lw', 'm4', 'wave']);
  assert.deepEqual(layered['Shading Normal#geometry'], { id: 'Shading Normal#geometry', type: 'geometry', inputs: {} });
  assert.deepEqual(layered.lw, { id: 'lw', type: 'layer_weight', inputs: { blend: 0.5, normal: { node: 'Shading Normal#geometry', output: 'normal' } } });
  assert.deepEqual(layered.wave, { id: 'wave', type: 'wave_texture', waveType: 'bands', bandsDirection: 'z', ringsDirection: 'x', waveProfile: 'sin',
    inputs: { vector: { node: 'co4#blender-axes', output: 'vector' }, scale: 0.5, distortion: 0.5, detail: 0.5, detailScale: 0.5, detailRoughness: 0.5, phaseOffset: 0.5 } });
  assert.deepEqual(layered.cells, { id: 'cells', type: 'voronoi_texture', dimensions: '3d', feature: 'f1', distance: 'chebychev', normalize: false,
    inputs: { vector: { node: 'co4#blender-axes', output: 'vector' }, scale: 0.5, detail: 0.5, roughness: 0.5, lacunarity: 0.5, randomness: 0.5 } });
  assert.deepEqual(r.layered.graph.outputs, { baseColor: { node: 'cells', output: 'color' }, metallic: { node: 'lw', output: 'fresnel' }, roughness: { node: 'm4', output: 'value' } });
});

test('转接点折叠；静音节点照直通规则；节点组（含嵌套）展开', { skip: NO_PY }, () => {
  const r = python(`(lambda: (
    b := bsdf(),
    nz := Node('ShaderNodeTexNoise', 'noise'), co := Node('ShaderNodeTexCoord', 'co'),
    r1 := Node('NodeReroute', 'r1', rtype='VECTOR'), r2 := Node('NodeReroute', 'r2'),
    muted := Node('ShaderNodeMath', 'muted'),
    link(co, 'Object', r1, 'Input'), link(r1, 'Output', nz, 'Vector'),
    link(nz, 'Fac', muted, 'Value'), link(muted, 'Value', r2, 'Input'), link(r2, 'Output', b, 'Roughness'),
    setattr(muted, 'mute', True), muted.internal_links.append(Link(muted.inputs['Value'], muted.outputs['Value'])),
    # 组：外面 Inner 组嵌在 Outer 组里；Outer 的第二个输入没接线，常数 0.75 传进去
    gin := Node('NodeGroupInput', 'in', outs=['Socket_0', 'Socket_1']), gout := Node('NodeGroupOutput', 'out', ins=['Socket_2']),
    iin := Node('NodeGroupInput', 'in', outs=['Socket_0']), iout := Node('NodeGroupOutput', 'out', ins=['Socket_1']),
    im := Node('ShaderNodeMath', 'Math', operation='MULTIPLY'),
    link(iin, 'Socket_0', im, 'Value'), link(im, 'Value', iout, 'Socket_1'),
    inner := Node('ShaderNodeGroup', 'Inner', ins=['Socket_0'], outs=['Socket_1'], node_tree=Tree([iin, im, iout])),
    om := Node('ShaderNodeMath', 'Math', operation='ADD'),
    link(gin, 'Socket_0', om, 'Value'), link(gin, 'Socket_1', om, 'Value_001'),
    link(om, 'Value', inner, 'Socket_0'), link(inner, 'Socket_1', gout, 'Socket_2'),
    outer := Node('ShaderNodeGroup', 'Outer', ins=['Socket_0', 'Socket_1'], outs=['Socket_2'], node_tree=Tree([gin, om, inner, gout])),
    setattr(outer.inputs['Socket_1'], 'default_value', 0.75),
    link(nz, 'Fac', outer, 'Socket_0'), link(outer, 'Socket_2', b, 'Metallic'),
    # 静音、直通的输入没接线：取那个输入上的常数，经转接点折叠成 params
    m2 := Node('ShaderNodeMath', 'm2'), setattr(m2, 'mute', True), m2.internal_links.append(Link(m2.inputs['Value'], m2.outputs['Value'])),
    setattr(m2.inputs['Value'], 'default_value', 0.3), link(m2, 'Value', b, 'Base Color'),
    run('grouped', b))[-1])()`);
  const ids = r.graph.nodes.map((n) => n.id).sort();
  assert.deepEqual(ids, ['Outer/Inner/Math', 'Outer/Math', 'co', 'co#blender-axes', 'noise']);
  assert.deepEqual(r.graph.outputs, { roughness: { node: 'noise', output: 'fac' }, metallic: { node: 'Outer/Inner/Math', output: 'value' } });
  const outerMath = r.graph.nodes.find((n) => n.id === 'Outer/Math');
  assert.deepEqual(outerMath.inputs, { a: { node: 'noise', output: 'fac' }, b: 0.75, c: 0.5 });
  assert.deepEqual(r.graph.nodes.find((n) => n.id === 'Outer/Inner/Math').inputs.a, { node: 'Outer/Math', output: 'value' });
  assert.deepEqual(r.graph.nodes.find((n) => n.id === 'noise').inputs.vector, { node: 'co#blender-axes', output: 'vector' });
  // 静音的 m2 直通的输入没接线：Cycles 把底色当没接线，取 Principled 自己的值，不写进 params
  assert.deepEqual(r.params, {});
});

test('全是常数的树不写 graph：组输出的常数照转换写进 params，悬空的转接点等于没接线', { skip: NO_PY }, () => {
  const r = python(`(lambda: (b := bsdf(), rr := Node('NodeReroute', 'r'), setattr(rr.inputs[0], 'default_value', 0.25),
    link(rr, 'Output', b, 'Roughness'),
    gout := Node('NodeGroupOutput', 'out', ins=[('Socket_0', 'VALUE')]), setattr(gout.inputs['Socket_0'], 'default_value', 0.5),
    g := Node('ShaderNodeGroup', 'G', outs=[('Socket_0', 'VALUE')], node_tree=Tree([gout])),
    link(g, 'Socket_0', b, 'Base Color'), run('flat', b))[-1])()`);
  assert.deepEqual(r, { graph: null, params: { baseColor: [0.5, 0.5, 0.5] }, object: false });
});

test('物体坐标先换回 Blender 的轴：Object 直连底色时经过绕 X 转 90 度的 Mapping', { skip: NO_PY }, () => {
  const r = python(`(lambda: (b := bsdf(), co := Node('ShaderNodeTexCoord', 'co'), link(co, 'Object', b, 'Base Color'), run('axes', b))[-1])()`);
  assert.deepEqual(r.graph.outputs, { baseColor: { node: 'co#blender-axes', output: 'vector' } });
  assert.deepEqual(r.graph.nodes.find((n) => n.id === 'co#blender-axes'), { id: 'co#blender-axes', type: 'mapping', vectorType: 'point',
    inputs: { vector: { node: 'co', output: 'object' }, location: [0, 0, 0], rotation: [Math.PI / 2, 0, 0], scale: [1, 1, 1] } });
  assert.equal(r.object, true);
});

test('组接口、转接点、静音直通不做类型转换：下游直接接源头（Cycles 展开节点树的做法，实渲对照 d1–d3）', { skip: NO_PY }, () => {
  const r = python(`(lambda: (
    b := bsdf(), ramp := Node('ShaderNodeValToRGB', 'ramp'), q := Node('ShaderNodeMath', 'q'),
    gin := Node('NodeGroupInput', 'in', outs=[('Socket_0', 'VALUE')]), gout := Node('NodeGroupOutput', 'out', ins=[('Socket_1', 'VALUE')]),
    link(gin, 'Socket_0', gout, 'Socket_1'),
    g := Node('ShaderNodeGroup', 'Gray', ins=[('Socket_0', 'VALUE')], outs=[('Socket_1', 'VALUE')], node_tree=Tree([gin, gout])),
    link(ramp, 'Color', g, 'Socket_0'), link(g, 'Socket_1', b, 'Base Color'),
    rv := Node('NodeReroute', 'rv', rtype='VALUE'), link(ramp, 'Color', rv, 'Input'), link(rv, 'Output', q, 'Value'),
    m := Node('ShaderNodeMath', 'muted'), setattr(m, 'mute', True), m.internal_links.append(Link(m.inputs['Value'], m.outputs['Value'])),
    link(ramp, 'Color', m, 'Value'), link(m, 'Value', b, 'Metallic'), link(q, 'Value', b, 'Roughness'),
    # 常数照源头插口的类型换：组输出的浮点 0.25 接到底色上是三个 0.25
    gout2 := Node('NodeGroupOutput', 'out', ins=[('Socket_0', 'VALUE')]), setattr(gout2.inputs['Socket_0'], 'default_value', 0.25),
    run('convert', b))[-1])()`);
  assert.deepEqual(r.graph.outputs, { baseColor: { node: 'ramp', output: 'color' }, metallic: { node: 'ramp', output: 'color' },
    roughness: { node: 'q', output: 'value' } });
  assert.deepEqual(r.graph.nodes.find((n) => n.id === 'q').inputs.a, { node: 'ramp', output: 'color' });
  assert.deepEqual(r.graph.nodes.map((n) => n.id).sort(), ['q', 'ramp']);
});

test('物体坐标的补偿：Mapping 同时换轴并除掉预乘进顶点的缩放；缩放不同的网格共用材质时报不支持', { skip: NO_PY }, () => {
  const r = python(`(lambda: (b := bsdf(), co := Node('ShaderNodeTexCoord', 'co'), link(co, 'Object', b, 'Base Color'),
    {'one': run_scaled('s', b, (2.0,)), 'two': run_scaled('s', b, (1.0, 2.0))})[-1])()`,
  `def run_scaled(material, shader, scales):
    try:
        return ng.build_graph(material, shader, CAPS, scales)[0]
    except ng.GraphError as e:
        return {'code': e.code, 'message': str(e)}`);
  assert.deepEqual(r.one.nodes.find((n) => n.id === 'co#blender-axes').inputs.scale, [0.5, 0.5, 0.5]);
  assert.equal(r.two.code, 'contract.unsupported-input');
  assert.match(r.two.message, /材质 s 的节点 co：材质用在预乘缩放不同的网格上（\[1\.0, 2\.0\]），一个 Mapping 补不回物体坐标/);
});

test('法线的坐标系：倒角、凹凸的法线直接接 Normal；Blender 轴上的向量接 Normal 时补换轴；倒角、凹凸的法线接别处报不支持', { skip: NO_PY }, () => {
  const r = python(`(lambda: (
    b := bsdf(), co := Node('ShaderNodeTexCoord', 'co'), link(co, 'Object', b, 'Normal'), linked := run('n', b),
    b2 := bsdf(), bp := Node('ShaderNodeBump', 'bump'), m := Node('ShaderNodeMath', 'm'),
    link(bp, 'Normal', m, 'Value'), link(m, 'Value', b2, 'Roughness'), misused := run('n', b2),
    {'linked': linked, 'misused': misused})[-1])()`);
  assert.deepEqual(r.linked.graph.outputs.normal, { node: 'Principled Normal#core-axes', output: 'vector' });
  assert.deepEqual(r.linked.graph.nodes.find((n) => n.id === 'Principled Normal#core-axes').inputs,
    { vector: { node: 'co#blender-axes', output: 'vector' }, location: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], scale: [1, 1, 1] });
  assert.equal(r.misused.code, 'contract.unsupported-input');
  assert.match(r.misused.message, /节点 m：bump 算出的法线在核心的世界坐标里，只能接原理化 BSDF 的 Normal/);
});

test('悬空的转接点接到噪声的向量：Blender 取生成坐标，报不支持', { skip: NO_PY }, () => {
  const r = python(`(lambda: (b := bsdf(), rr := Node('NodeReroute', 'rr', rtype='VECTOR'), nz := Node('ShaderNodeTexNoise', 'noise'),
    link(rr, 'Output', nz, 'Vector'), link(nz, 'Fac', b, 'Roughness'), run('f', b))[-1])()`);
  assert.equal(r.code, 'contract.unsupported-input');
  assert.match(r.message, /节点 noise：向量输入没接线时 Blender 取生成坐标/);
});

test('静音节点直通的输入悬空：下游当没接线，取下游输入自己的值', { skip: NO_PY }, () => {
  const r = python(`(lambda: (
    b := bsdf(), q := Node('ShaderNodeMath', 'quiet'), setattr(q, 'mute', True), q.internal_links.append(Link(q.inputs['Value'], q.outputs['Value'])),
    setattr(q.inputs['Value'], 'default_value', 0.9), link(q, 'Value', b, 'Roughness'),
    q2 := Node('ShaderNodeMath', 'quiet2'), setattr(q2, 'mute', True), q2.internal_links.append(Link(q2.inputs['Value'], q2.outputs['Value'])),
    setattr(q2.inputs['Value'], 'default_value', 0.9), m := Node('ShaderNodeMath', 'm'), setattr(m.inputs['Value'], 'default_value', 0.125),
    link(q2, 'Value', m, 'Value'), link(m, 'Value', b, 'Metallic'),
    run('muted', b))[-1])()`);
  assert.deepEqual(r.params, {});
  assert.deepEqual(r.graph.nodes.find((n) => n.id === 'm').inputs.a, 0.125);
});

test('经节点组直通到常数的法线照实写出，不悄悄换成着色法线', { skip: NO_PY }, () => {
  const r = python(`(lambda: (
    b := bsdf(), gout := Node('NodeGroupOutput', 'out', ins=[('Socket_0', 'VECTOR')]), setattr(gout.inputs['Socket_0'], 'default_value', [0.0, 0.0, 1.0]),
    g := Node('ShaderNodeGroup', 'N', outs=[('Socket_0', 'VECTOR')], node_tree=Tree([gout])), link(g, 'Socket_0', b, 'Normal'),
    run('flatnormal', b))[-1])()`);
  // Blender 世界的 +Z 是北冥的 +Y
  assert.deepEqual(r.graph, { nodes: [{ id: 'Principled Normal#constant', type: 'vector_math', operation: 'multiply', inputs: { a: [0, 1, 0], b: [1, 1, 1] } }],
    outputs: { normal: { node: 'Principled Normal#constant', output: 'vector' } } });
});

test('Mix 换了数据类型：停用插口上留着的连线照 Cycles 跳过，不报错也不写进图', { skip: NO_PY }, () => {
  const r = python(`(lambda: (
    b := bsdf(), cam := Node('ShaderNodeCameraData', 'cam'), mx := Node('ShaderNodeMix', 'sw', data_type='FLOAT'),
    [setattr(s, 'enabled', False) for s in [*mx.inputs, *mx.outputs] if not s.identifier.endswith('_Float')],
    link(cam, 'View Distance', mx, 'A_Color'), link(mx, 'Result_Float', b, 'Roughness'), link(mx, 'Result_Color', b, 'Base Color'),
    run('m', b))[-1])()`);
  assert.deepEqual(r.graph, { nodes: [{ id: 'sw', type: 'mix_float', clampFactor: true, inputs: { factor: 0.5, a: 0.5, b: 0.5 } }],
    outputs: { roughness: { node: 'sw', output: 'result' } } });
  // 底色上留着的连线来自停用的输出口：当作没接线，不进 params（导出器照常取插口自己的常数）
  assert.deepEqual(r.params, {});
  // 停用、却是能力表要的输入（长度运算用不到的第二个向量）：连线跳过，照样写插口上的常数
  const v = python(`(lambda: (
    b := bsdf(), cam := Node('ShaderNodeCameraData', 'cam'), vm := Node('ShaderNodeVectorMath', 'len', operation='LENGTH'),
    setattr(vm.inputs['Vector_001'], 'enabled', False), link(cam, 'View Distance', vm, 'Vector_001'), link(vm, 'Value', b, 'Roughness'),
    run('m', b))[-1])()`);
  assert.deepEqual(v.graph?.nodes, [{ id: 'len', type: 'vector_math', operation: 'length', inputs: { a: [0, 0, 0], b: [0, 0, 0] } }]);
});

test('层权重的法线：凹凸、几何法线直接接；Blender 轴上的向量补换轴；常数换到 Y 朝上；悬空时接几何法线', { skip: NO_PY }, () => {
  const r = python(`(lambda: (
    b := bsdf(), bp := Node('ShaderNodeBump', 'bump'), lw := Node('ShaderNodeLayerWeight', 'lw'),
    link(bp, 'Normal', lw, 'Normal'), link(lw, 'Fresnel', b, 'Roughness'), r1 := run('m', b),
    b2 := bsdf(), co := Node('ShaderNodeTexCoord', 'co'), lw2 := Node('ShaderNodeLayerWeight', 'lw2'),
    link(co, 'Object', lw2, 'Normal'), link(lw2, 'Facing', b2, 'Roughness'), r2 := run('m', b2),
    b3 := bsdf(), rr := Node('NodeReroute', 'rr', rtype='VECTOR'), lw3 := Node('ShaderNodeLayerWeight', 'lw3'),
    link(rr, 'Output', lw3, 'Normal'), link(lw3, 'Facing', b3, 'Roughness'), r3 := run('m', b3),
    {'bump': r1, 'object': r2, 'dangling': r3})[-1])()`);
  const byId = (g) => Object.fromEntries(g.nodes.map((n) => [n.id, n]));
  assert.deepEqual(byId(r.bump.graph).lw.inputs.normal, { node: 'bump', output: 'normal' });
  const o = byId(r.object.graph);
  assert.deepEqual(o.lw2.inputs.normal, { node: 'lw2 Normal#core-axes', output: 'vector' });
  assert.deepEqual(o['lw2 Normal#core-axes'].inputs.vector, { node: 'co#blender-axes', output: 'vector' });
  assert.deepEqual(o['lw2 Normal#core-axes'].inputs.rotation, [-Math.PI / 2, 0, 0]);
  assert.deepEqual(byId(r.dangling.graph).lw3.inputs.normal, { node: 'Shading Normal#geometry', output: 'normal' });
});

test('纹理节点自带的映射：默认不补节点；平移旋转缩放补一个 Mapping 接在坐标前（VECTOR 不平移）；逆变换、法线、轴向重映射报不支持', { skip: NO_PY }, () => {
  const r = python('{name: f() for name, f in CASES.items()}', `
def tex(kind, out, mapping):
    b = bsdf(); co = Node('ShaderNodeTexCoord', 'co'); n = Node(kind, 'tex')
    if mapping is not None:
        n.texture_mapping = mapping
    link(co, 'Object', n, 'Vector'); link(n, out, b, 'Roughness')
    return run('m', b)
CASES = {
    'none': lambda: tex('ShaderNodeTexWave', 'Fac', None),
    'default': lambda: tex('ShaderNodeTexWave', 'Fac', TexMapping()),
    'point': lambda: tex('ShaderNodeTexWave', 'Fac', TexMapping((0.1, 0.2, 0.3), (0.4, 0.5, 0.6), (2.0, 1.0, 0.5))),
    'vector': lambda: tex('ShaderNodeTexVoronoi', 'Distance', TexMapping((0.1, 0.2, 0.3), (0.0, 0.0, 0.7), (1.0, 3.0, 1.0), 'VECTOR')),
    'noise': lambda: tex('ShaderNodeTexNoise', 'Fac', TexMapping((0.0, 0.0, 1.5))),
    'texture': lambda: tex('ShaderNodeTexWave', 'Fac', TexMapping((0.1, 0.0, 0.0), vector_type='TEXTURE')),
    'normal': lambda: tex('ShaderNodeTexWave', 'Fac', TexMapping(scale=(2.0, 2.0, 2.0), vector_type='NORMAL')),
    'axes': lambda: tex('ShaderNodeTexNoise', 'Fac', TexMapping(axes=('Y', 'X', 'Z'))),
}`);
  assert.deepEqual(r.default, r.none, '默认映射与没有映射导出的图逐项相同');
  const map = (x) => x.graph.nodes.find((n) => n.id === 'tex#texture-mapping');
  assert.deepEqual(map(r.point), { id: 'tex#texture-mapping', type: 'mapping', vectorType: 'point',
    inputs: { vector: { node: 'co#blender-axes', output: 'vector' }, location: [0.1, 0.2, 0.3], rotation: [0.4, 0.5, 0.6], scale: [2, 1, 0.5] } });
  assert.deepEqual(r.point.graph.nodes.find((n) => n.id === 'tex').inputs.vector, { node: 'tex#texture-mapping', output: 'vector' });
  assert.deepEqual(map(r.vector).inputs.location, [0, 0, 0]);
  assert.deepEqual(map(r.vector).inputs.rotation, [0, 0, 0.7]);
  assert.deepEqual(map(r.noise).inputs.location, [0, 0, 1.5]);
  assert.equal(r.texture.code, 'contract.unsupported-input');
  assert.match(r.texture.message, /节点 tex：纹理映射的类型 TEXTURE 核心不支持/);
  assert.match(r.normal.message, /纹理映射的类型 NORMAL 核心不支持/);
  assert.match(r.axes.message, /节点 tex：纹理映射的轴向重映射（Y、X、Z）核心不支持/);
});

test('不支持的情形导出时就报带错误码的错，写明材质与节点', { skip: NO_PY }, () => {
  const cases = python('{name: f() for name, f in CASES.items()}', `CASES = {
    'unknown': lambda: (b := bsdf(), n := Node('ShaderNodeMix', 'newmix', data_type='ROTATION'), link(n, 'Result_Rotation', b, 'Roughness'), run('m', b))[-1],
    'unknownType': lambda: (b := bsdf(), n := Node('ShaderNodeTexWave', 'w'), setattr(n, 'bl_idname', 'ShaderNodeHologram'), link(n, 'Fac', b, 'Roughness'), run('m', b))[-1],
    'mixNonUniform': lambda: (b := bsdf(), n := Node('ShaderNodeMix', 'nu', data_type='VECTOR', factor_mode='NON_UNIFORM'), link(n, 'Result_Vector', b, 'Base Color'), run('m', b))[-1],
    'mixBlend': lambda: (b := bsdf(), n := Node('ShaderNodeMix', 'mul', data_type='RGBA', blend_type='MULTIPLY'), link(n, 'Result_Color', b, 'Base Color'), run('m', b))[-1],
    'mixHidden': lambda: (b := bsdf(), c := Node('ShaderNodeCameraData', 'cam'), n := Node('ShaderNodeMix', 'hid'), link(c, 'View Distance', n, 'A_Color'),
                          link(n, 'Result_Float', b, 'Roughness'), run('m', b))[-1],
    'waveGenerated': lambda: (b := bsdf(), n := Node('ShaderNodeTexWave', 'wv'), link(n, 'Fac', b, 'Roughness'), run('m', b))[-1],
    'waveDetailLow': lambda: (b := bsdf(), c := Node('ShaderNodeTexCoord', 'co'), n := Node('ShaderNodeTexWave', 'wv'),
                              setattr(n.inputs['Detail'], 'default_value', -1.0), link(c, 'Object', n, 'Vector'), link(n, 'Fac', b, 'Roughness'), run('m', b))[-1],
    'waveDetailHigh': lambda: (b := bsdf(), c := Node('ShaderNodeTexCoord', 'co'), n := Node('ShaderNodeTexWave', 'wv'),
                               setattr(n.inputs['Detail'], 'default_value', 31.5), link(c, 'Object', n, 'Vector'), link(n, 'Fac', b, 'Roughness'), run('m', b))[-1],
    'waveDetailLinked': lambda: (b := bsdf(), c := Node('ShaderNodeTexCoord', 'co'), g := Node('ShaderNodeCameraData', 'cam'), n := Node('ShaderNodeTexWave', 'wv'),
                                 link(c, 'Object', n, 'Vector'), link(g, 'View Distance', n, 'Detail'), link(n, 'Fac', b, 'Roughness'), run('m', b))[-1],
    'voronoiGenerated': lambda: (b := bsdf(), n := Node('ShaderNodeTexVoronoi', 'vo'), link(n, 'Distance', b, 'Roughness'), run('m', b))[-1],
    'voronoiMinkowski': lambda: (b := bsdf(), c := Node('ShaderNodeTexCoord', 'co'), n := Node('ShaderNodeTexVoronoi', 'vo', distance='MINKOWSKI'),
                                 link(c, 'Object', n, 'Vector'), link(n, 'Distance', b, 'Roughness'), run('m', b))[-1],
    'voronoiF2': lambda: (b := bsdf(), c := Node('ShaderNodeTexCoord', 'co'), n := Node('ShaderNodeTexVoronoi', 'vo', feature='F2'),
                          link(c, 'Object', n, 'Vector'), link(n, 'Distance', b, 'Roughness'), run('m', b))[-1],
    'voronoi2d': lambda: (b := bsdf(), c := Node('ShaderNodeTexCoord', 'co'), n := Node('ShaderNodeTexVoronoi', 'vo', voronoi_dimensions='2D'),
                          link(c, 'Object', n, 'Vector'), link(n, 'Distance', b, 'Roughness'), run('m', b))[-1],
    'geometryPosition': lambda: (b := bsdf(), n := Node('ShaderNodeNewGeometry', 'geo'), link(n, 'Position', b, 'Base Color'), run('m', b))[-1],
    'geometryNormalElsewhere': lambda: (b := bsdf(), n := Node('ShaderNodeNewGeometry', 'geo'), v := Node('ShaderNodeVectorMath', 'len', operation='LENGTH'),
                                        link(n, 'Normal', v, 'Vector'), link(v, 'Value', b, 'Roughness'), run('m', b))[-1],
    'unsupportedNode': lambda: (b := bsdf(), n := Node('ShaderNodeAttribute', 'attr'), link(n, 'Fac', b, 'Roughness'), run('m', b))[-1],
    'option': lambda: (b := bsdf(), n := Node('ShaderNodeMath', 'sin', operation='SINE'), link(n, 'Value', b, 'Roughness'), run('m', b))[-1],
    'unknownOption': lambda: (b := bsdf(), n := Node('ShaderNodeMath', 'odd', operation='BOGUS'), link(n, 'Value', b, 'Roughness'), run('m', b))[-1],
    'output': lambda: (b := bsdf(), c := Node('ShaderNodeTexCoord', 'co'), n := Node('ShaderNodeTexNoise', 'noise'), link(c, 'Object', n, 'Vector'),
                       link(n, 'Color', b, 'Base Color'), run('m', b))[-1],
    'bumpNormal': lambda: (b := bsdf(), bp := Node('ShaderNodeBump', 'bump'), bv := Node('ShaderNodeBevel', 'bev'),
                           link(bv, 'Normal', bp, 'Normal'), link(bp, 'Normal', b, 'Normal'), run('m', b))[-1],
    'filterWidth': lambda: (b := bsdf(), bp := Node('ShaderNodeBump', 'bump'), c := Node('ShaderNodeCameraData', 'cam'),
                            link(c, 'View Distance', bp, 'Filter Width'), link(bp, 'Normal', b, 'Normal'), run('m', b))[-1],
    'rampStops': lambda: (b := bsdf(), r := Node('ShaderNodeValToRGB', 'ramp', color_ramp=Ramp([El(0, [0]*4), El(0.5, [0]*4), El(1, [1]*4)])),
                          link(r, 'Color', b, 'Base Color'), run('m', b))[-1],
    'rampHsv': lambda: (b := bsdf(), r := Node('ShaderNodeValToRGB', 'ramp', color_ramp=Ramp([El(0, [0]*4), El(1, [1]*4)], color_mode='HSV')),
                        link(r, 'Color', b, 'Base Color'), run('m', b))[-1],
    'noiseVector': lambda: (b := bsdf(), n := Node('ShaderNodeTexNoise', 'noise'), link(n, 'Fac', b, 'Roughness'), run('m', b))[-1],
    'aoInside': lambda: (b := bsdf(), n := Node('ShaderNodeAmbientOcclusion', 'ao', inside=True), link(n, 'AO', b, 'Roughness'), run('m', b))[-1],
    'emission': lambda: (b := bsdf(), n := Node('ShaderNodeCameraData', 'cam'), link(n, 'View Distance', b, 'Emission Color'), run('m', b))[-1],
    'alpha': lambda: (b := bsdf(), n := Node('ShaderNodeCameraData', 'cam'), link(n, 'View Distance', b, 'Alpha'), run('m', b))[-1],
    'otherObject': lambda: (b := bsdf(), c := Node('ShaderNodeTexCoord', 'co', object=object()), v := Node('ShaderNodeVectorMath', 'len', operation='LENGTH'),
                            link(c, 'Object', v, 'Vector'), link(v, 'Value', b, 'Roughness'), run('m', b))[-1],
    'mutedLink': lambda: (b := bsdf(), n := Node('ShaderNodeCameraData', 'cam'), setattr(link(n, 'View Distance', b, 'Roughness'), 'is_muted', True), run('m', b))[-1],
    'mutedNoThrough': lambda: (b := bsdf(), n := Node('ShaderNodeMath', 'quiet'), setattr(n, 'mute', True), link(n, 'Value', b, 'Roughness'), run('m', b))[-1],
    'intSocket': lambda: (b := bsdf(), gout := Node('NodeGroupOutput', 'out', ins=[('Socket_0', 'INT')]),
                          g := Node('ShaderNodeGroup', 'G', outs=[('Socket_0', 'INT')], node_tree=Tree([gout])), link(g, 'Socket_0', b, 'Roughness'), run('m', b))[-1],
    'rerouteCycle': lambda: (b := bsdf(), r1 := Node('NodeReroute', 'r1'), r2 := Node('NodeReroute', 'r2'),
                             link(r1, 'Output', r2, 'Input'), link(r2, 'Output', r1, 'Input'), link(r2, 'Output', b, 'Roughness'), run('m', b))[-1],
    'cycle': lambda: (b := bsdf(), x := Node('ShaderNodeMath', 'x'), y := Node('ShaderNodeMath', 'y'),
                      link(x, 'Value', y, 'Value'), link(y, 'Value', x, 'Value'), link(y, 'Value', b, 'Roughness'), run('m', b))[-1],
    'tooMany': lambda: (b := bsdf(), x := Node('ShaderNodeMath', 'x'), y := Node('ShaderNodeCameraData', 'c1'), z := Node('ShaderNodeCameraData', 'c2'),
                        link(y, 'View Distance', x, 'Value'), link(z, 'View Distance', x, 'Value_001'), link(x, 'Value', b, 'Roughness'),
                        run('m', b, {**CAPS, 'limits': {**CAPS['limits'], 'nodes': 2}}))[-1],
    'tooDeep': lambda: (b := bsdf(), ms := [Node('ShaderNodeMath', f'm{i}') for i in range(70)],
                        [link(ms[i + 1], 'Value', ms[i], 'Value') for i in range(69)], link(ms[0], 'Value', b, 'Roughness'), run('m', b))[-1],
    'groupOutsideInput': lambda: (b := bsdf(), g := Node('NodeGroupInput', 'in', outs=['Socket_0']), m := Node('ShaderNodeMath', 'x'),
                                  link(g, 'Socket_0', m, 'Value'), link(m, 'Value', b, 'Roughness'), run('m', b))[-1],
}`);
  const unsupported = 'contract.unsupported-input';
  const expect = {
    unknown: ['contract.unknown-node', /材质 m 的节点 newmix：ShaderNodeMix（数据类型 ROTATION）不在能力表里/],
    unknownType: ['contract.unknown-node', /材质 m 的节点 w：ShaderNodeHologram 不在能力表里/],
    mixNonUniform: [unsupported, /节点 nu：factorMode non_uniform 登记为不支持/],
    mixBlend: [unsupported, /节点 mul：blendType multiply 登记为不支持/],
    mixHidden: [unsupported, /节点 hid：A_Color 接了线，能力表里没有这个输入/],
    waveGenerated: [unsupported, /节点 wv：向量输入没接线时 Blender 取生成坐标/],
    waveDetailLow: [unsupported, /节点 wv：Detail = -1\.0 低于核心的下限 0/],
    waveDetailHigh: [unsupported, /节点 wv：Detail = 31\.5 超过核心的上限 31/],
    waveDetailLinked: [unsupported, /节点 wv：Detail 接了线，核心只收常数/],
    voronoiGenerated: [unsupported, /节点 vo：向量输入没接线时 Blender 取生成坐标/],
    voronoiMinkowski: [unsupported, /节点 vo：distance minkowski 登记为不支持/],
    voronoiF2: [unsupported, /节点 vo：feature f2 登记为不支持/],
    voronoi2d: [unsupported, /节点 vo：dimensions 2d 登记为不支持/],
    geometryPosition: [unsupported, /节点 geo：Position 输出能力表里没有/],
    geometryNormalElsewhere: [unsupported, /节点 len：geo 算出的法线在核心的世界坐标里/],
    unsupportedNode: [unsupported, /节点 attr：attribute 登记为不支持：场景包的几何属性/],
    option: [unsupported, /节点 sin：operation sine 登记为不支持/],
    unknownOption: [unsupported, /节点 odd：operation bogus 不在能力表里/],
    output: [unsupported, /节点 noise：Color 输出能力表里没有/],
    bumpNormal: [unsupported, /节点 bump：Normal 接了线/],
    filterWidth: [unsupported, /节点 bump：Filter Width 接了线，核心只收常数：凹凸的偏移量在编译时定/],
    rampStops: [unsupported, /色标有 3 个/],
    rampHsv: [unsupported, /colorMode hsv 登记为不支持/],
    noiseVector: [unsupported, /节点 noise：向量输入没接线/],
    aoInside: [unsupported, /inside true 不受支持/],
    emission: [unsupported, /材质 m：emissionColor 不能接节点：自发光接节点时/],
    alpha: [unsupported, /Principled 的 Alpha 接了线/],
    otherObject: [unsupported, /物体坐标取了别的物体/],
    mutedLink: [unsupported, /连线无效或被静音/],
    mutedNoThrough: [unsupported, /节点 quiet：静音节点的 Value 输出没有直通的输入/],
    intSocket: [unsupported, /Socket_0 是 INT 类型的插口/],
    rerouteCycle: [unsupported, /节点 r\d：连线成环/],
    cycle: [unsupported, /连线成环/],
    tooMany: [unsupported, /材质 m：节点图超过 2 个节点/],
    tooDeep: [unsupported, /材质 m：连线链超过 64 个节点/],
    groupOutsideInput: [unsupported, /节点组的输入出现在组外/],
  };
  assert.deepEqual(Object.keys(cases).sort(), Object.keys(expect).sort());
  for (const [name, [code, message]] of Object.entries(expect)) {
    assert.equal(cases[name].code, code, `${name}: ${JSON.stringify(cases[name])}`);
    assert.match(cases[name].message, message, name);
  }
});
