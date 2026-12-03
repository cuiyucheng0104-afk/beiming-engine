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
        self.node, self.identifier, self.name = node, identifier, identifier
        self.links, self.enabled, self.hide_value = [], True, hide_value
        self.type = type or (('RGBA' if 'Color' in identifier else 'VECTOR') if isinstance(value, list) else 'VALUE')
        if self.type != 'SHADER':
            self.default_value = value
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
    'ShaderNodeTangent': ([], [('Tangent', 'VECTOR')], dict(direction_type='RADIAL', axis='Z', uv_map='')),
    'ShaderNodeBsdfPrincipled': (['Base Color', 'Metallic', 'Roughness', 'IOR', 'Normal', 'Specular IOR Level',
                                  ('Specular Tint', 'RGBA'), 'Anisotropic', 'Anisotropic Rotation', 'Tangent',
                                  'Transmission Weight', 'Subsurface Weight', ('Subsurface Radius', 'VECTOR'),
                                  'Subsurface Scale', 'Subsurface IOR', 'Subsurface Anisotropy',
                                  ('Thin Wall', 'BOOLEAN'), 'Emission Color', 'Emission Strength', 'Alpha',
                                  'Diffuse Roughness', 'Coat Weight', 'Sheen Weight', 'Thin Film Thickness'],
                                 [('BSDF', 'SHADER')], dict(distribution='MULTI_GGX', subsurface_method='RANDOM_WALK')),
    'ShaderNodeBsdfGlass': ([('Color', 'RGBA'), 'Roughness', 'IOR', 'Normal', 'Thin Film Thickness', 'Thin Film IOR'], [('BSDF', 'SHADER')], dict(distribution='MULTI_GGX')),
    'ShaderNodeBsdfRefraction': ([('Color', 'RGBA'), 'Roughness', 'IOR', 'Normal'], [('BSDF', 'SHADER')], dict(distribution='GGX')),
    'ShaderNodeSubsurfaceScattering': ([('Color', 'RGBA'), 'Scale', ('Radius', 'VECTOR'), 'IOR', 'Roughness', 'Anisotropy', 'Normal'], [('BSSRDF', 'SHADER')], dict(falloff='RANDOM_WALK')),
    'ShaderNodeBsdfTranslucent': ([('Color', 'RGBA'), 'Normal'], [('BSDF', 'SHADER')], {}),
    'ShaderNodeEmission': ([('Color', 'RGBA'), 'Strength'], [('Emission', 'SHADER')], {}),
    'ShaderNodeBsdfTransparent': ([('Color', 'RGBA')], [('BSDF', 'SHADER')], {}),
    'ShaderNodeAddShader': ([('Shader', 'SHADER'), ('Shader_001', 'SHADER')], [('Shader', 'SHADER')], {}),
    'ShaderNodeMixShader': (['Fac', ('Shader', 'SHADER'), ('Shader_001', 'SHADER')], [('Shader', 'SHADER')], {}),
    'ShaderNodeOutputMaterial': ([('Surface', 'SHADER'), ('Volume', 'SHADER')], [], dict(is_active_output=True, target='ALL')),
    'NodeReroute': (['Input'], ['Output'], {}),
    'NodeGroupInput': ([], [], {}),
    'NodeGroupOutput': ([], [], dict(is_active_output=True)),
    'ShaderNodeGroup': ([], [], dict(node_tree=None)),
}
OUT_TYPES = {'Fac': 'VALUE', 'Value': 'VALUE', 'Result': 'VALUE', 'AO': 'VALUE', 'View Distance': 'VALUE', 'View Z Depth': 'VALUE',
             'Alpha': 'VALUE', 'Color': 'RGBA', 'BSDF': 'SHADER', 'Emission': 'SHADER', 'Shader': 'SHADER'}
VECTORS = {'Vector', 'Location', 'Rotation', 'Normal', 'Tangent', 'Vector_001', 'Vector_002', 'Color', 'Color1', 'Color2', 'Base Color', 'Emission Color'}
PRINCIPLED_DEFAULTS = {'Specular IOR Level': 0.5, 'Anisotropic': 0.0, 'Anisotropic Rotation': 0.0,
                       'IOR': 1.5, 'Transmission Weight': 0.0, 'Specular Tint': [1.0, 1.0, 1.0, 1.0], 'Thin Wall': False,
                       'Subsurface Weight': 0.0, 'Subsurface Radius': [1.0, 0.2, 0.1], 'Subsurface Scale': 0.05,
                       'Subsurface IOR': 1.4, 'Subsurface Anisotropy': 0.0,
                       'Emission Strength': 0.0, 'Alpha': 1.0, 'Diffuse Roughness': 0.0,
                       'Coat Weight': 0.0, 'Sheen Weight': 0.0, 'Thin Film Thickness': 0.0}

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
        value = lambda i, t: (PRINCIPLED_DEFAULTS[ident(i)] if kind == 'ShaderNodeBsdfPrincipled' and ident(i) in PRINCIPLED_DEFAULTS else
             ((0.5 if t in (None, 'VALUE') else (False if t == 'BOOLEAN' else [0.5, 0.5, 0.5, 1.0])) if not isinstance(i, str) or kind == 'NodeReroute' else
             (vec(i) if i in VECTORS and not (kind == 'ShaderNodeMapping' and i == 'Scale') else 0.5)))
        self.inputs = Sockets(Sock(self, ident(i), value(i, typed(i)), hide_value=(kind, i) == ('ShaderNodeTexNoise', 'Vector'), type=typed(i))
                              for i in (ins or spec_in))
        if kind == 'ShaderNodeMapping':
            self.inputs['Scale'].default_value, self.inputs['Scale'].type = [1.0, 1.0, 1.0], 'VECTOR'
        if kind == 'ShaderNodeBsdfGlass':
            self.inputs['Thin Film Thickness'].default_value = 0.0
            self.inputs['IOR'].default_value = 1.45
        if kind == 'ShaderNodeBsdfRefraction':
            self.inputs['IOR'].default_value = 1.45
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

def run_graph(material, surface_sock, caps=CAPS):
    try:
        graph, params, uses_object = ng.build_graph(material, surface_sock, caps, closure='graph')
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
    // 带 generated 标记的输入在 Blender 节点上没有对应插口，由导出器在 emit 时补接，不列进 INPUTS
    const blenderInputs = Object.entries(entry.inputs).filter(([, v]) => !v?.generated).map(([k]) => k).sort();
    assert.deepEqual(tables[type][0], blenderInputs, type);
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
    b5 := bsdf(), setattr(b5.inputs['Anisotropic'], 'default_value', 0.8), tn := Node('ShaderNodeTangent', 'tan', axis='X'),
    link(tn, 'Tangent', b5, 'Tangent'), r5 := run('brushed', b5),
    p6 := bsdf(), em6 := Node('ShaderNodeEmission', 'em6'), tr6 := Node('ShaderNodeBsdfTransparent', 'tr6'),
    gl6 := Node('ShaderNodeBsdfGlass', 'gl6'), rf6 := Node('ShaderNodeBsdfRefraction', 'rf6'),
    add6 := Node('ShaderNodeAddShader', 'add6'), mx6a := Node('ShaderNodeMixShader', 'mx6a'), mx6b := Node('ShaderNodeMixShader', 'mx6b'),
    mx6c := Node('ShaderNodeMixShader', 'mx6c'), out6 := Node('ShaderNodeOutputMaterial', 'out6'),
    link(em6, 'Emission', add6, 'Shader'), link(tr6, 'BSDF', add6, 'Shader_001'),
    link(gl6, 'BSDF', mx6a, 'Shader'), link(rf6, 'BSDF', mx6a, 'Shader_001'),
    link(p6, 'BSDF', mx6b, 'Shader'), link(mx6a, 'Shader', mx6b, 'Shader_001'),
    link(add6, 'Shader', mx6c, 'Shader'), link(mx6b, 'Shader', mx6c, 'Shader_001'),
    link(mx6c, 'Shader', out6, 'Surface'),
    r6 := {'graph': ng.build_graph('combo', out6.inputs['Surface'], CAPS, closure='graph')[0]},
    {**r, 'bevel': r2, 'mixes': r3, 'layered': r4, 'brushed': r5, 'combo': r6})[-1])()`);
  const { graph } = r;
  assert.deepEqual(r.bevel.graph, { nodes: [{ id: 'bevel', type: 'bevel', samples: 4, inputs: { radius: 0.5 } }],
    outputs: { normal: { node: 'bevel', output: 'normal' } } });
  assert.ok(graph, JSON.stringify(r));
  const byId = Object.fromEntries(graph.nodes.map((n) => [n.id, n]));
  assert.deepEqual(Object.keys(byId).sort(), ['ao', 'bump', 'cam', 'co', 'co#blender-axes', 'len', 'map', 'mix', 'noise', 'r', 'ramp', 'step']);
  assert.deepEqual(new Set([...graph.nodes.map((n) => n.type), 'bevel', ...r.mixes.graph.nodes.map((n) => n.type), ...r.layered.graph.nodes.map((n) => n.type), ...r.brushed.graph.nodes.map((n) => n.type), ...r.combo.graph.nodes.map((n) => n.type)]), new Set(Object.entries(CAPS.nodes).filter(([, e]) => e.status === 'supported').map(([t]) => t)));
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
    'bumpNormalTangent': lambda: (b := bsdf(), bp := Node('ShaderNodeBump', 'bump'), tn := Node('ShaderNodeTangent', 'tan'),
                                  link(tn, 'Tangent', bp, 'Normal'), link(bp, 'Normal', b, 'Normal'), run('m', b))[-1],
    'filterWidth': lambda: (b := bsdf(), bp := Node('ShaderNodeBump', 'bump'), c := Node('ShaderNodeCameraData', 'cam'),
                            link(c, 'View Distance', bp, 'Filter Width'), link(bp, 'Normal', b, 'Normal'), run('m', b))[-1],
    'rampTooFew': lambda: (b := bsdf(), r := Node('ShaderNodeValToRGB', 'ramp', color_ramp=Ramp([El(0, [0]*4)])),
                           link(r, 'Color', b, 'Base Color'), run('m', b))[-1],
    'rampTooMany': lambda: (b := bsdf(), r := Node('ShaderNodeValToRGB', 'ramp', color_ramp=Ramp([El(k / 16.0, [0]*4) for k in range(17)])),
                            link(r, 'Color', b, 'Base Color'), run('m', b))[-1],
    'rampUnsorted': lambda: (b := bsdf(), r := Node('ShaderNodeValToRGB', 'ramp', color_ramp=Ramp([El(0.7, [0]*4), El(0.3, [1]*4)])),
                             link(r, 'Color', b, 'Base Color'), run('m', b))[-1],
    'rampHsv': lambda: (b := bsdf(), r := Node('ShaderNodeValToRGB', 'ramp', color_ramp=Ramp([El(0, [0]*4), El(1, [1]*4)], color_mode='HSV')),
                        link(r, 'Color', b, 'Base Color'), run('m', b))[-1],
    'noiseVector': lambda: (b := bsdf(), n := Node('ShaderNodeTexNoise', 'noise'), link(n, 'Fac', b, 'Roughness'), run('m', b))[-1],
    'aoInside': lambda: (b := bsdf(), n := Node('ShaderNodeAmbientOcclusion', 'ao', inside=True), link(n, 'AO', b, 'Roughness'), run('m', b))[-1],
    'sssInsideGraph': lambda: (out := Node('ShaderNodeOutputMaterial', 'out'), mx := Node('ShaderNodeMixShader', 'mx'), sss := Node('ShaderNodeSubsurfaceScattering', 'sss'),
                               link(sss, 'BSSRDF', mx, 'Shader'), link(mx, 'Shader', out, 'Surface'),
                               (lambda: (ng.build_graph('m', out.inputs['Surface'], CAPS, closure='graph'),)) if False else None,
                               run_graph('m', out.inputs['Surface']))[-1],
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
    bumpNormalTangent: [unsupported, /tan 算出的切线在核心的世界坐标里/],
    filterWidth: [unsupported, /节点 bump：Filter Width 接了线，核心只收常数：凹凸的偏移量在编译时定/],
    rampTooFew: [unsupported, /色标有 1 个，只支持 2 到 16 个/],
    rampTooMany: [unsupported, /色标有 17 个，只支持 2 到 16 个/],
    rampUnsorted: [unsupported, /非法或未按非降序排列/],
    rampHsv: [unsupported, /colorMode hsv 登记为不支持/],
    noiseVector: [unsupported, /节点 noise：向量输入没接线/],
    aoInside: [unsupported, /inside true 不受支持/],
    sssInsideGraph: [unsupported, /节点 sss：subsurface_scattering 登记为不支持/],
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

test('高光等级：默认 0.5 不写进 params，非默认常数（含 0 与大于 1）进 params，接线写 graph.outputs，组常数与悬空直通照折叠', { skip: NO_PY }, () => {
  const r = python(`{name: f() for name, f in CASES.items()}`, `
def const_group(val):
    gout = Node('NodeGroupOutput', 'out', ins=[('Socket_0', 'VALUE')])
    gout.inputs['Socket_0'].default_value = val
    return Node('ShaderNodeGroup', 'G', outs=[('Socket_0', 'VALUE')], node_tree=Tree([gout]))

CASES = {
    'default': lambda: run('s', bsdf()),
    'zero': lambda: (b := bsdf(), setattr(b.inputs['Specular IOR Level'], 'default_value', 0.0), run('s', b))[-1],
    'low': lambda: (b := bsdf(), setattr(b.inputs['Specular IOR Level'], 'default_value', 0.1), run('s', b))[-1],
    'overOne': lambda: (b := bsdf(), setattr(b.inputs['Specular IOR Level'], 'default_value', 2.5), run('s', b))[-1],
    'linked': lambda: (b := bsdf(), c := Node('ShaderNodeCameraData', 'cam'), link(c, 'View Distance', b, 'Specular IOR Level'), run('s', b))[-1],
    'groupNonDef': lambda: (b := bsdf(), g := const_group(0.8), link(g, 'Socket_0', b, 'Specular IOR Level'), run('s', b))[-1],
    'groupDef': lambda: (b := bsdf(), g := const_group(0.5), link(g, 'Socket_0', b, 'Specular IOR Level'), run('s', b))[-1],
    'danglingNonDef': lambda: (b := bsdf(), setattr(b.inputs['Specular IOR Level'], 'default_value', 0.9),
                               rr := Node('NodeReroute', 'rr'), link(rr, 'Output', b, 'Specular IOR Level'), run('s', b))[-1],
    'danglingDef': lambda: (b := bsdf(), rr := Node('NodeReroute', 'rr'), link(rr, 'Output', b, 'Specular IOR Level'), run('s', b))[-1],
}`);
  assert.deepEqual(r.default, { graph: null, params: {}, object: false });
  assert.deepEqual(r.zero, { graph: null, params: { specularIorLevel: 0 }, object: false });
  assert.deepEqual(r.low, { graph: null, params: { specularIorLevel: 0.1 }, object: false });
  assert.deepEqual(r.overOne, { graph: null, params: { specularIorLevel: 2.5 }, object: false });
  assert.deepEqual(r.linked.graph.outputs, { specularIorLevel: { node: 'cam', output: 'viewDistance' } });
  assert.deepEqual(r.linked.params, {});
  assert.equal(r.linked.object, false);
  assert.deepEqual(r.groupNonDef, { graph: null, params: { specularIorLevel: 0.8 }, object: false });
  assert.deepEqual(r.groupDef, { graph: null, params: {}, object: false });
  assert.deepEqual(r.danglingNonDef, { graph: null, params: { specularIorLevel: 0.9 }, object: false });
  assert.deepEqual(r.danglingDef, { graph: null, params: {}, object: false });
});

test('各向异性与默认切线：常数 ≥ float32(1e-5) 或接线时补径向 Z 默认切线与纹理空间映射；旋转默认 0 不写，非零或接线照写', { skip: NO_PY }, () => {
  const r = python(`{name: f() for name, f in CASES.items()}`, `
import struct
def f32(x): return struct.unpack('<f', struct.pack('<f', float(x)))[0]
def run_ex(material, shader, scales=(1.0,), texspaces=(((0.0, 0.0, 0.0), (1.0, 1.0, 1.0)),)):
    try:
        graph, params, uses_object = ng.build_graph(material, shader, CAPS, scales, texspaces)
        return {'graph': graph, 'params': params, 'object': uses_object}
    except ng.GraphError as e:
        return {'code': e.code, 'message': str(e)}

def const_group(val):
    gout = Node('NodeGroupOutput', 'out', ins=[('Socket_0', 'VALUE')])
    gout.inputs['Socket_0'].default_value = val
    return Node('ShaderNodeGroup', 'G', outs=[('Socket_0', 'VALUE')], node_tree=Tree([gout]))

CASES = {
    'constDefaultTan': lambda: (b := bsdf(), setattr(b.inputs['Anisotropic'], 'default_value', 0.8), run_ex('a', b))[-1],
    'atCutoff': lambda: (b := bsdf(), setattr(b.inputs['Anisotropic'], 'default_value', f32(1e-5)), run_ex('a', b))[-1],
    'constWithRot': lambda: (b := bsdf(), setattr(b.inputs['Anisotropic'], 'default_value', 0.8),
                             setattr(b.inputs['Anisotropic Rotation'], 'default_value', 0.25), run_ex('a', b))[-1],
    'linkedAnisoConstRot': lambda: (b := bsdf(), c := Node('ShaderNodeCameraData', 'cam'), link(c, 'View Distance', b, 'Anisotropic'),
                                    setattr(b.inputs['Anisotropic Rotation'], 'default_value', 0.25), run_ex('a', b))[-1],
    'linkedBoth': lambda: (b := bsdf(), c := Node('ShaderNodeCameraData', 'cam'), link(c, 'View Distance', b, 'Anisotropic'),
                           link(c, 'View Distance', b, 'Anisotropic Rotation'), run_ex('a', b))[-1],
    'groupAniso': lambda: (b := bsdf(), g := const_group(0.6), link(g, 'Socket_0', b, 'Anisotropic'), run_ex('a', b))[-1],
    'danglingTan': lambda: (b := bsdf(), setattr(b.inputs['Anisotropic'], 'default_value', 0.8),
                            rr := Node('NodeReroute', 'rr', rtype='VECTOR'), link(rr, 'Output', b, 'Tangent'), run_ex('a', b))[-1],
    'customTexspace': lambda: (b := bsdf(), setattr(b.inputs['Anisotropic'], 'default_value', 0.8),
                               run_ex('a', b, (2.0,), (((0.4, -0.2, 0.5), (1.3, 0.7, 0.0)),)))[-1],
}`);
  const byId = (g) => Object.fromEntries(g.nodes.map((n) => [n.id, n]));
  assert.deepEqual(r.constDefaultTan.params, { anisotropic: 0.8 });
  assert.equal(r.constDefaultTan.object, true);
  assert.deepEqual(r.constDefaultTan.graph.outputs, { tangent: { node: 'Default Tangent#tangent', output: 'tangent' } });
  const dt = byId(r.constDefaultTan.graph);
  assert.deepEqual(Object.keys(dt).sort(), ['Default Tangent#tangent', 'Generated#blender-axes', 'Generated#texco', 'Generated#texspace']);
  assert.deepEqual(dt['Default Tangent#tangent'], { id: 'Default Tangent#tangent', type: 'tangent', directionType: 'radial', axis: 'z',
    inputs: { generated: { node: 'Generated#texspace', output: 'vector' } } });
  assert.deepEqual(dt['Generated#texspace'], { id: 'Generated#texspace', type: 'mapping', vectorType: 'point',
    inputs: { vector: { node: 'Generated#blender-axes', output: 'vector' }, location: [0.5, 0.5, 0.5], rotation: [0, 0, 0], scale: [0.5, 0.5, 0.5] } });
  assert.ok(r.atCutoff.graph?.outputs.tangent, '恰好等于 float32(1e-5) 时起作用并补切线');
  assert.equal(r.atCutoff.object, true);
  assert.deepEqual(r.constWithRot.params, { anisotropic: 0.8, anisotropicRotation: 0.25 });
  assert.deepEqual(r.linkedAnisoConstRot.graph.outputs, { anisotropic: { node: 'cam', output: 'viewDistance' }, tangent: { node: 'Default Tangent#tangent', output: 'tangent' } });
  assert.deepEqual(r.linkedAnisoConstRot.params, { anisotropicRotation: 0.25 });
  assert.deepEqual(r.linkedBoth.graph.outputs, { anisotropic: { node: 'cam', output: 'viewDistance' }, anisotropicRotation: { node: 'cam', output: 'viewDistance' }, tangent: { node: 'Default Tangent#tangent', output: 'tangent' } });
  assert.deepEqual(r.linkedBoth.params, {});
  assert.deepEqual(r.groupAniso.params, { anisotropic: 0.6 });
  assert.deepEqual(r.groupAniso.graph.outputs, { tangent: { node: 'Default Tangent#tangent', output: 'tangent' } });
  assert.deepEqual(r.danglingTan.graph.outputs, { tangent: { node: 'Default Tangent#tangent', output: 'tangent' } });
  // 单精度 mesh_texture_space 算式：size = 0.5 / texspace_size（0 分量保持 0），loc = texspace_location * size - 0.5
  const ct = byId(r.customTexspace.graph);
  assert.deepEqual(ct['Generated#blender-axes'].inputs.scale, [0.5, 0.5, 0.5]);
  assert.deepEqual(ct['Generated#blender-axes'].inputs.rotation, [Math.PI / 2, 0, 0]);
  const f32 = Math.fround;
  const wantScale = [f32(0.5 / f32(1.3)), f32(0.5 / f32(0.7)), 0];
  const wantLoc = [f32(-(f32(f32(f32(0.4) * wantScale[0]) - 0.5))), f32(-(f32(f32(f32(-0.2) * wantScale[1]) - 0.5))), 0.5];
  assert.deepEqual(ct['Generated#texspace'].inputs.scale, wantScale);
  assert.deepEqual(ct['Generated#texspace'].inputs.location, wantLoc);
  assert.deepEqual(ct['Generated#texspace'].inputs.rotation, [0, 0, 0]);
});

test('各向异性不起作用（常数严格小于 float32(1e-5)）：Anisotropic、旋转与切线的值和连线全忽略、不报错', { skip: NO_PY }, () => {
  const r = python(`{name: f() for name, f in CASES.items()}`, `
import struct
BELOW_CUTOFF = struct.unpack('<f', struct.pack('<I', struct.unpack('<I', struct.pack('<f', 1e-5))[0] - 1))[0]

def wire_bad_children(b):
    b.inputs['Anisotropic Rotation'].default_value = 0.75
    attr = Node('ShaderNodeAttribute', 'attr')
    link(attr, 'Fac', b, 'Anisotropic Rotation')
    uv = Node('ShaderNodeTangent', 'uvtan', direction_type='UV_MAP')
    link(uv, 'Tangent', b, 'Tangent')
    return b

def const_group(val):
    gout = Node('NodeGroupOutput', 'out', ins=[('Socket_0', 'VALUE')])
    gout.inputs['Socket_0'].default_value = val
    return Node('ShaderNodeGroup', 'G', outs=[('Socket_0', 'VALUE')], node_tree=Tree([gout]))

CASES = {
    'zero': lambda: run('off', wire_bad_children(bsdf())),
    'belowCutoff': lambda: (b := wire_bad_children(bsdf()), setattr(b.inputs['Anisotropic'], 'default_value', BELOW_CUTOFF), run('off', b))[-1],
    'groupZero': lambda: (b := wire_bad_children(bsdf()), g := const_group(0.0), link(g, 'Socket_0', b, 'Anisotropic'), run('off', b))[-1],
    'groupBelow': lambda: (b := wire_bad_children(bsdf()), g := const_group(BELOW_CUTOFF), link(g, 'Socket_0', b, 'Anisotropic'), run('off', b))[-1],
    'danglingZero': lambda: (b := wire_bad_children(bsdf()), rr := Node('NodeReroute', 'rr'), link(rr, 'Output', b, 'Anisotropic'), run('off', b))[-1],
    'badTexspaceIgnored': lambda: ng.build_graph('off', wire_bad_children(bsdf()), CAPS, (1.0, 2.0), ('物体带修改器',))[0:3],
}`);
  for (const name of ['zero', 'belowCutoff', 'groupZero', 'groupBelow', 'danglingZero']) {
    assert.deepEqual(r[name], { graph: null, params: {}, object: false }, name);
  }
  assert.deepEqual(r.badTexspaceIgnored, [null, {}, false]);
});

test('切线输入：ShaderNodeTangent 三轴直接接，Object 补换轴，常数补常数节点，倒角法线直接接', { skip: NO_PY }, () => {
  const r = python(`{name: f() for name, f in CASES.items()}`, `
def tan_axis(ax):
    b = bsdf(); b.inputs['Anisotropic'].default_value = 0.8
    tn = Node('ShaderNodeTangent', 'tan', direction_type='RADIAL', axis=ax)
    link(tn, 'Tangent', b, 'Tangent')
    return run('t', b)

def const_vec(v):
    gout = Node('NodeGroupOutput', 'out', ins=[('Socket_0', 'VECTOR')])
    gout.inputs['Socket_0'].default_value = v
    return Node('ShaderNodeGroup', 'G', outs=[('Socket_0', 'VECTOR')], node_tree=Tree([gout]))

CASES = {
    'x': lambda: tan_axis('X'),
    'y': lambda: tan_axis('Y'),
    'z': lambda: tan_axis('Z'),
    'object': lambda: (b := bsdf(), setattr(b.inputs['Anisotropic'], 'default_value', 0.8),
                       co := Node('ShaderNodeTexCoord', 'co'), link(co, 'Object', b, 'Tangent'), run('t', b))[-1],
    'const': lambda: (b := bsdf(), setattr(b.inputs['Anisotropic'], 'default_value', 0.8),
                      g := const_vec([0.0, 1.0, 0.0]), link(g, 'Socket_0', b, 'Tangent'), run('t', b))[-1],
    'bevel': lambda: (b := bsdf(), setattr(b.inputs['Anisotropic'], 'default_value', 0.8),
                      bv := Node('ShaderNodeBevel', 'bv'), link(bv, 'Normal', b, 'Tangent'), run('t', b))[-1],
}`);
  for (const ax of ['x', 'y', 'z']) {
    assert.equal(r[ax].object, true, ax);
    assert.deepEqual(r[ax].graph.outputs, { tangent: { node: 'tan', output: 'tangent' } }, ax);
    const node = r[ax].graph.nodes.find((n) => n.id === 'tan');
    assert.deepEqual(node, { id: 'tan', type: 'tangent', directionType: 'radial', axis: ax,
      inputs: { generated: { node: 'Generated#texspace', output: 'vector' } } }, ax);
  }
  assert.deepEqual(r.object.graph.outputs, { tangent: { node: 'Principled Tangent#core-axes', output: 'vector' } });
  assert.deepEqual(r.object.graph.nodes.find((n) => n.id === 'Principled Tangent#core-axes').inputs.rotation, [-Math.PI / 2, 0, 0]);
  // Blender 的 (0, 1, 0) 换到北冥 Y 朝上：(x, z, -y) = (0, 0, -1)
  assert.deepEqual(r.const.graph, { nodes: [{ id: 'Principled Tangent#constant', type: 'vector_math', operation: 'multiply',
    inputs: { a: [0, 0, -1], b: [1, 1, 1] } }], outputs: { tangent: { node: 'Principled Tangent#constant', output: 'vector' } } });
  assert.deepEqual(r.bevel.graph.outputs, { tangent: { node: 'bv', output: 'normal' } });
});

test('切线与新输入的不支持情形：UV_MAP、切线接非 Tangent、纹理空间/缩放不一致、修改器与 texco_mesh、核坐标系接浮点输入', { skip: NO_PY }, () => {
  const cases = python(`{name: f() for name, f in CASES.items()}`, `
def run_ex(material, shader, scales=(1.0,), texspaces=(((0.0, 0.0, 0.0), (1.0, 1.0, 1.0)),)):
    try:
        graph, params, uses_object = ng.build_graph(material, shader, CAPS, scales, texspaces)
        return {'graph': graph, 'params': params, 'object': uses_object}
    except ng.GraphError as e:
        return {'code': e.code, 'message': str(e)}

CASES = {
    'uvMap': lambda: (b := bsdf(), setattr(b.inputs['Anisotropic'], 'default_value', 0.8),
                      tn := Node('ShaderNodeTangent', 'tan', direction_type='UV_MAP'), link(tn, 'Tangent', b, 'Tangent'), run_ex('m', b))[-1],
    'tanToBaseColor': lambda: (b := bsdf(), tn := Node('ShaderNodeTangent', 'tan'), link(tn, 'Tangent', b, 'Base Color'), run_ex('m', b))[-1],
    'tanToNormal': lambda: (b := bsdf(), tn := Node('ShaderNodeTangent', 'tan'), link(tn, 'Tangent', b, 'Normal'), run_ex('m', b))[-1],
    'tanToLayerWeight': lambda: (b := bsdf(), tn := Node('ShaderNodeTangent', 'tan'), lw := Node('ShaderNodeLayerWeight', 'lw'),
                                 link(tn, 'Tangent', lw, 'Normal'), link(lw, 'Fresnel', b, 'Roughness'), run_ex('m', b))[-1],
    'tanToVecMath': lambda: (b := bsdf(), tn := Node('ShaderNodeTangent', 'tan'), vm := Node('ShaderNodeVectorMath', 'len', operation='LENGTH'),
                             link(tn, 'Tangent', vm, 'Vector'), link(vm, 'Value', b, 'Roughness'), run_ex('m', b))[-1],
    'diffTexspaceDefault': lambda: (b := bsdf(), setattr(b.inputs['Anisotropic'], 'default_value', 0.8),
                                    run_ex('m', b, (1.0,), (((0.0, 0.0, 0.0), (1.0, 1.0, 1.0)), ((1.0, 0.0, 0.0), (1.0, 1.0, 1.0)))))[-1],
    'diffTexspaceNode': lambda: (b := bsdf(), setattr(b.inputs['Anisotropic'], 'default_value', 0.8),
                                 tn := Node('ShaderNodeTangent', 'tan'), link(tn, 'Tangent', b, 'Tangent'),
                                 run_ex('m', b, (1.0,), (((0.0, 0.0, 0.0), (1.0, 1.0, 1.0)), ((0.0, 0.0, 0.0), (2.0, 1.0, 1.0)))))[-1],
    'diffScalesDefault': lambda: (b := bsdf(), setattr(b.inputs['Anisotropic'], 'default_value', 0.8),
                                  run_ex('m', b, (1.0, 2.0)))[-1],
    'deformedMesh': lambda: (b := bsdf(), setattr(b.inputs['Anisotropic'], 'default_value', 0.8),
                             run_ex('m', b, (1.0,), ('物体 body 带修改器或形状键（CD_ORCO 取未变形坐标），生成坐标核心不支持',)))[-1],
    'coreToSpec': lambda: (b := bsdf(), bp := Node('ShaderNodeBump', 'bump'), link(bp, 'Normal', b, 'Specular IOR Level'), run_ex('m', b))[-1],
    'coreToAniso': lambda: (b := bsdf(), bp := Node('ShaderNodeBump', 'bump'), link(bp, 'Normal', b, 'Anisotropic'), run_ex('m', b))[-1],
}`);
  const unsupported = 'contract.unsupported-input';
  const expect = {
    uvMap: [unsupported, /节点 tan：directionType uv_map 登记为不支持/],
    tanToBaseColor: [unsupported, /tan 算出的切线在核心的世界坐标里，只能接原理化 BSDF 的 Tangent/],
    tanToNormal: [unsupported, /tan 算出的切线在核心的世界坐标里，只能接原理化 BSDF 的 Tangent/],
    tanToLayerWeight: [unsupported, /节点 lw：tan 算出的切线在核心的世界坐标里，只能接原理化 BSDF 的 Tangent/],
    tanToVecMath: [unsupported, /节点 len：tan 算出的切线在核心的世界坐标里，只能接原理化 BSDF 的 Tangent/],
    diffTexspaceDefault: [unsupported, /材质用在纹理空间不同的网格上/],
    diffTexspaceNode: [unsupported, /节点 tan：材质用在纹理空间不同的网格上/],
    diffScalesDefault: [unsupported, /材质用在预乘缩放不同的网格上/],
    deformedMesh: [unsupported, /物体 body 带修改器或形状键/],
    coreToSpec: [unsupported, /bump 算出的法线在核心的世界坐标里/],
    coreToAniso: [unsupported, /bump 算出的法线在核心的世界坐标里/],
  };
  assert.deepEqual(Object.keys(cases).sort(), Object.keys(expect).sort());
  for (const [name, [code, message]] of Object.entries(expect)) {
    assert.equal(cases[name].code, code, `${name}: ${JSON.stringify(cases[name])}`);
    assert.match(cases[name].message, message, name);
  }
});

test('N2a：Principled 的 IOR/Transmission Weight/Specular Tint 与 Glass/Refraction 节点图导出', { skip: NO_PY }, () => {
  const r = python(`{
    'principled': (lambda: (
        b := bsdf(),
        cam := Node('ShaderNodeCameraData', 'cam'),
        ramp := Node('ShaderNodeValToRGB', 'ramp'),
        link(cam, 'View Distance', b, 'IOR'),
        link(cam, 'View Distance', b, 'Transmission Weight'),
        link(ramp, 'Color', b, 'Specular Tint'),
        run('p', b),
    )[-1])(),
    'glass': (lambda: (
        g := Node('ShaderNodeBsdfGlass', 'glass'),
        cam := Node('ShaderNodeCameraData', 'cam'),
        bv := Node('ShaderNodeBevel', 'bv'),
        ramp := Node('ShaderNodeValToRGB', 'ramp'),
        link(ramp, 'Color', g, 'Color'),
        link(cam, 'View Distance', g, 'Roughness'),
        link(cam, 'View Distance', g, 'IOR'),
        link(bv, 'Normal', g, 'Normal'),
        ng.build_graph('g', g, CAPS, closure='glass'),
    )[-1])(),
    'refraction': (lambda: (
        rf := Node('ShaderNodeBsdfRefraction', 'refr'),
        cam := Node('ShaderNodeCameraData', 'cam'),
        link(cam, 'View Distance', rf, 'Roughness'),
        ng.build_graph('r', rf, CAPS, closure='refraction'),
    )[-1])(),
    'glassThinFilmLink': (lambda: (
        g := Node('ShaderNodeBsdfGlass', 'glass'),
        cam := Node('ShaderNodeCameraData', 'cam'),
        link(cam, 'View Distance', g, 'Thin Film Thickness'),
        (lambda: (
            (lambda: {'graph': ng.build_graph('g', g, CAPS, closure='glass')})()
        ))(),
    )[-1])() if False else None,
  }`);
  assert.deepEqual(r.principled.graph.outputs, {
    ior: { node: 'cam', output: 'viewDistance' },
    transmissionWeight: { node: 'cam', output: 'viewDistance' },
    specularTint: { node: 'ramp', output: 'color' },
  });
  assert.deepEqual(r.glass[0].outputs, {
    color: { node: 'ramp', output: 'color' },
    roughness: { node: 'cam', output: 'viewDistance' },
    ior: { node: 'cam', output: 'viewDistance' },
    normal: { node: 'bv', output: 'normal' },
  });
  assert.deepEqual(r.refraction[0].outputs, { roughness: { node: 'cam', output: 'viewDistance' } });
  const bad = python(`(lambda: (
    g := Node('ShaderNodeBsdfGlass', 'glass'),
    cam := Node('ShaderNodeCameraData', 'cam'),
    link(cam, 'View Distance', g, 'Thin Film Thickness'),
    run_glass('g', g),
  )[-1])()`, `
def run_glass(m, s):
    try:
        ng.build_graph(m, s, CAPS, closure='glass')
        return None
    except ng.GraphError as e:
        return {'code': e.code, 'message': str(e)}
`);
  assert.equal(bad.code, 'contract.unsupported-input');
  assert.match(bad.message, /Thin Film Thickness/);
});

test('N2b：Principled 的 5 个次表面输出端口与独立 Subsurface Scattering / Translucent 节点图导出', { skip: NO_PY }, () => {
  const r = python(`{
    'principled': (lambda: (
        b := bsdf(),
        cam := Node('ShaderNodeCameraData', 'cam'),
        comb := Node('ShaderNodeCombineXYZ', 'comb'),
        link(cam, 'View Distance', b, 'Subsurface Weight'),
        link(comb, 'Vector', b, 'Subsurface Radius'),
        link(cam, 'View Distance', b, 'Subsurface Scale'),
        link(cam, 'View Distance', b, 'Subsurface IOR'),
        link(cam, 'View Distance', b, 'Subsurface Anisotropy'),
        run('p', b),
    )[-1])(),
    'sss': (lambda: (
        s := Node('ShaderNodeSubsurfaceScattering', 'sss'),
        cam := Node('ShaderNodeCameraData', 'cam'),
        comb := Node('ShaderNodeCombineXYZ', 'comb'),
        ramp := Node('ShaderNodeValToRGB', 'ramp'),
        bv := Node('ShaderNodeBevel', 'bv'),
        link(ramp, 'Color', s, 'Color'),
        link(cam, 'View Distance', s, 'Scale'),
        link(comb, 'Vector', s, 'Radius'),
        link(cam, 'View Distance', s, 'IOR'),
        link(cam, 'View Distance', s, 'Roughness'),
        link(cam, 'View Distance', s, 'Anisotropy'),
        link(bv, 'Normal', s, 'Normal'),
        ng.build_graph('s', s, CAPS, closure='subsurface_scattering'),
    )[-1])(),
    'translucent': (lambda: (
        tr := Node('ShaderNodeBsdfTranslucent', 'tr'),
        ramp := Node('ShaderNodeValToRGB', 'ramp'),
        bv := Node('ShaderNodeBevel', 'bv'),
        link(ramp, 'Color', tr, 'Color'),
        link(bv, 'Normal', tr, 'Normal'),
        ng.build_graph('tr', tr, CAPS, closure='translucent'),
    )[-1])(),
  }`);
  assert.deepEqual(r.principled.graph.outputs, {
    subsurfaceWeight: { node: 'cam', output: 'viewDistance' },
    subsurfaceRadius: { node: 'comb', output: 'vector' },
    subsurfaceScale: { node: 'cam', output: 'viewDistance' },
    subsurfaceIor: { node: 'cam', output: 'viewDistance' },
    subsurfaceAnisotropy: { node: 'cam', output: 'viewDistance' },
  });
  assert.deepEqual(r.sss[0].outputs, {
    color: { node: 'ramp', output: 'color' },
    subsurfaceScale: { node: 'cam', output: 'viewDistance' },
    subsurfaceRadius: { node: 'comb', output: 'vector' },
    subsurfaceIor: { node: 'cam', output: 'viewDistance' },
    roughness: { node: 'cam', output: 'viewDistance' },
    subsurfaceAnisotropy: { node: 'cam', output: 'viewDistance' },
    normal: { node: 'bv', output: 'normal' },
  });
  assert.deepEqual(r.translucent[0].outputs, {
    color: { node: 'ramp', output: 'color' },
    normal: { node: 'bv', output: 'normal' },
  });
});

test('自发光、透明与多闭包组合图节点导出：悬空口省略、类型隔离、内部 Principled 校验与默认切线', { skip: NO_PY }, () => {
  const r = python(`{
    'surfaceEmOn': (lambda: (
        b := bsdf(),
        setattr(b.inputs['Emission Strength'], 'default_value', 2.0),
        ramp := Node('ShaderNodeValToRGB', 'ramp'),
        cam := Node('ShaderNodeCameraData', 'cam'),
        link(ramp, 'Color', b, 'Emission Color'),
        link(cam, 'View Distance', b, 'Emission Strength'),
        run('p_em', b),
    )[-1])(),
    'surfaceEmGatedOff': (lambda: (
        b := bsdf(),
        cam := Node('ShaderNodeCameraData', 'cam'),
        link(cam, 'View Distance', b, 'Emission Color'),
        run('p_em_off', b),
    )[-1])(),
    'standaloneEmission': (lambda: (
        em := Node('ShaderNodeEmission', 'em'),
        ramp := Node('ShaderNodeValToRGB', 'ramp'),
        cam := Node('ShaderNodeCameraData', 'cam'),
        link(ramp, 'Color', em, 'Color'),
        link(cam, 'View Distance', em, 'Strength'),
        ng.build_graph('em', em, CAPS, closure='emission'),
    )[-1])(),
    'standaloneTransparent': (lambda: (
        tr := Node('ShaderNodeBsdfTransparent', 'tr'),
        ramp := Node('ShaderNodeValToRGB', 'ramp'),
        link(ramp, 'Color', tr, 'Color'),
        ng.build_graph('tr', tr, CAPS, closure='transparent'),
    )[-1])(),
    'danglingAdd': (lambda: (
        out := Node('ShaderNodeOutputMaterial', 'out'),
        add := Node('ShaderNodeAddShader', 'add'),
        em := Node('ShaderNodeEmission', 'em'),
        link(em, 'Emission', add, 'Shader'),
        link(add, 'Shader', out, 'Surface'),
        run_graph('dangling', out.inputs['Surface']),
    )[-1])(),
    'innerPrincipledAnisoThin': (lambda: (
        out := Node('ShaderNodeOutputMaterial', 'out'),
        mx := Node('ShaderNodeMixShader', 'mx'),
        p := bsdf(),
        setattr(p.inputs['Anisotropic'], 'default_value', 0.6),
        setattr(p.inputs['Transmission Weight'], 'default_value', 0.5),
        setattr(p.inputs['Thin Wall'], 'default_value', True),
        tr := Node('ShaderNodeBsdfTransparent', 'tr'),
        link(p, 'BSDF', mx, 'Shader'),
        link(tr, 'BSDF', mx, 'Shader_001'),
        link(mx, 'Shader', out, 'Surface'),
        run_graph('inner_p', out.inputs['Surface']),
    )[-1])(),
    'badClosureToValue': (lambda: (
        b := bsdf(),
        em := Node('ShaderNodeEmission', 'em'),
        m := Node('ShaderNodeMath', 'm'),
        link(em, 'Emission', m, 'Value'),
        link(m, 'Value', b, 'Roughness'),
        run('bad_c2v', b),
    )[-1])(),
    'badValueToClosure': (lambda: (
        out := Node('ShaderNodeOutputMaterial', 'out'),
        add := Node('ShaderNodeAddShader', 'add'),
        cam := Node('ShaderNodeCameraData', 'cam'),
        link(cam, 'View Distance', add, 'Shader'),
        link(add, 'Shader', out, 'Surface'),
        run_graph('bad_v2c', out.inputs['Surface']),
    )[-1])(),
    'badInnerCoat': (lambda: (
        out := Node('ShaderNodeOutputMaterial', 'out'),
        add := Node('ShaderNodeAddShader', 'add'),
        p := bsdf(),
        setattr(p.inputs['Coat Weight'], 'default_value', 0.5),
        link(p, 'BSDF', add, 'Shader'),
        link(add, 'Shader', out, 'Surface'),
        run_graph('bad_coat', out.inputs['Surface']),
    )[-1])(),
    'badInnerThinFilm': (lambda: (
        out := Node('ShaderNodeOutputMaterial', 'out'),
        add := Node('ShaderNodeAddShader', 'add'),
        g := Node('ShaderNodeBsdfGlass', 'g'),
        setattr(g.inputs['Thin Film Thickness'], 'default_value', 400.0),
        link(g, 'BSDF', add, 'Shader'),
        link(add, 'Shader', out, 'Surface'),
        run_graph('bad_tf', out.inputs['Surface']),
    )[-1])(),
  }`);
  assert.deepEqual(r.surfaceEmOn.graph.outputs, {
    emissionColor: { node: 'ramp', output: 'color' },
    emissionStrength: { node: 'cam', output: 'viewDistance' },
  });
  assert.equal(r.surfaceEmGatedOff.graph, null);
  assert.deepEqual(r.standaloneEmission[0].outputs, {
    color: { node: 'ramp', output: 'color' },
    strength: { node: 'cam', output: 'viewDistance' },
  });
  assert.deepEqual(r.standaloneTransparent[0].outputs, {
    color: { node: 'ramp', output: 'color' },
  });
  assert.deepEqual(r.danglingAdd.graph.outputs, { surface: { node: 'add', output: 'shader' } });
  const addNode = r.danglingAdd.graph.nodes.find((n) => n.id === 'add');
  assert.deepEqual(addNode.inputs, { shader1: { node: 'em', output: 'emission' } });
  const innerP = r.innerPrincipledAnisoThin.graph.nodes.find((n) => n.type === 'principled_bsdf');
  assert.equal(innerP.thinWall, true);
  assert.equal(innerP.inputs.normal, undefined);
  assert.deepEqual(innerP.inputs.tangent, { node: 'Default Tangent#tangent', output: 'tangent' });
  assert.equal(r.innerPrincipledAnisoThin.object, true);
  for (const k of ['badClosureToValue', 'badValueToClosure', 'badInnerCoat', 'badInnerThinFilm']) {
    assert.equal(r[k].code, 'contract.unsupported-input', `${k}: ${JSON.stringify(r[k])}`);
  }
});

test('多色标 rgb_ramp（2..16 色标与重合色标）与 bump.normal 串联（Bevel → Bump、Bump → Bump、Blender 向量换轴与悬空省略）', { skip: NO_PY }, () => {
  const r = python(`{
    'ramp4': (lambda: (
        b := bsdf(),
        rp := Node('ShaderNodeValToRGB', 'ramp4', color_ramp=Ramp([
            El(0.0, [0.1, 0.2, 0.3, 1.0]),
            El(0.5, [0.4, 0.5, 0.6, 1.0]),
            El(0.5, [0.7, 0.8, 0.9, 1.0]),
            El(1.0, [1.0, 0.2, 0.0, 1.0]),
        ])),
        link(rp, 'Color', b, 'Base Color'),
        run('m', b),
    )[-1])(),
    'ramp16': (lambda: (
        b := bsdf(),
        rp := Node('ShaderNodeValToRGB', 'ramp16', color_ramp=Ramp([El(k / 15.0, [k / 15.0, 0.5, 1.0 - k / 15.0, 1.0]) for k in range(16)])),
        link(rp, 'Color', b, 'Base Color'),
        run('m', b),
    )[-1])(),
    'bevelBump': (lambda: (
        b := bsdf(),
        bv := Node('ShaderNodeBevel', 'bev'),
        bp := Node('ShaderNodeBump', 'bump'),
        link(bv, 'Normal', bp, 'Normal'),
        link(bp, 'Normal', b, 'Normal'),
        run('m', b),
    )[-1])(),
    'bumpChain': (lambda: (
        b := bsdf(),
        b1 := Node('ShaderNodeBump', 'b1'),
        b2 := Node('ShaderNodeBump', 'b2'),
        link(b1, 'Normal', b2, 'Normal'),
        link(b2, 'Normal', b, 'Normal'),
        run('m', b),
    )[-1])(),
    'bumpBlenderVec': (lambda: (
        b := bsdf(),
        co := Node('ShaderNodeTexCoord', 'co'),
        bp := Node('ShaderNodeBump', 'bump'),
        link(co, 'Object', bp, 'Normal'),
        link(bp, 'Normal', b, 'Normal'),
        run('m', b),
    )[-1])(),
    'bumpDanglingNormal': (lambda: (
        b := bsdf(),
        rr := Node('NodeReroute', 'rr'),
        bp := Node('ShaderNodeBump', 'bump'),
        link(rr, 'Output', bp, 'Normal'),
        link(bp, 'Normal', b, 'Normal'),
        run('m', b),
    )[-1])(),
    'mathFract': (lambda: (
        b := bsdf(),
        cam := Node('ShaderNodeCameraData', 'cam'),
        m := Node('ShaderNodeMath', 'fract', operation='FRACT'),
        link(cam, 'View Distance', m, 'Value'),
        link(m, 'Value', b, 'Roughness'),
        run('m', b),
    )[-1])(),
  }`);
  const byId = g => Object.fromEntries(g.nodes.map(n => [n.id, n]));
  assert.equal(byId(r.ramp4.graph).ramp4.elements.length, 4);
  assert.equal(byId(r.ramp4.graph).ramp4.elements[1].position, 0.5);
  assert.equal(byId(r.ramp4.graph).ramp4.elements[2].position, 0.5);
  assert.equal(byId(r.ramp16.graph).ramp16.elements.length, 16);
  assert.deepEqual(byId(r.bevelBump.graph).bump.inputs.normal, { node: 'bev', output: 'normal' });
  assert.deepEqual(byId(r.bumpChain.graph).b2.inputs.normal, { node: 'b1', output: 'normal' });
  assert.equal(byId(r.bumpChain.graph).b1.inputs.normal, undefined);
  assert.equal(byId(r.bumpBlenderVec.graph).bump.inputs.normal.node, 'bump Normal#core-axes');
  assert.equal(byId(r.bumpDanglingNormal.graph).bump.inputs.normal, undefined);
  assert.equal(byId(r.mathFract.graph).fract.operation, 'fraction');
});
