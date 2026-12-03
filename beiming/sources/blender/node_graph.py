"""把 Principled BSDF 上游的材质节点写成场景包的 graph（场景包契约 3.5「节点图」）。

不碰 bpy：节点、插口只按属性读（bl_idname、name、mute、inputs、outputs、links、internal_links、node_tree……），
测试用假对象驱动。哪些节点、选项、输出能写，只照核心的能力表 beiming/sources/core/node-caps.json。
"""
import json
import math
import struct
from pathlib import Path

CAPS_PATH = Path(__file__).resolve().parent.parent / 'core' / 'node-caps.json'

# Principled 的输入 → 契约里节点图能接的参数
PRINCIPLED = {'Base Color': 'baseColor', 'Metallic': 'metallic', 'Roughness': 'roughness', 'Normal': 'normal',
              'IOR': 'ior', 'Transmission Weight': 'transmissionWeight', 'Specular Tint': 'specularTint',
              'Subsurface Weight': 'subsurfaceWeight', 'Subsurface Radius': 'subsurfaceRadius',
              'Subsurface Scale': 'subsurfaceScale', 'Subsurface IOR': 'subsurfaceIor',
              'Subsurface Anisotropy': 'subsurfaceAnisotropy',
              'Specular IOR Level': 'specularIorLevel', 'Anisotropic': 'anisotropic',
              'Anisotropic Rotation': 'anisotropicRotation', 'Tangent': 'tangent',
              'Emission Color': 'emissionColor', 'Emission Strength': 'emissionStrength'}
# 独立 Glass / Refraction / Subsurface Scattering / Translucent / Emission / Transparent 闭包的输入 → 契约里节点图能接的参数
GLASS = {'Color': 'color', 'Roughness': 'roughness', 'IOR': 'ior', 'Normal': 'normal'}
REFRACTION = {'Color': 'color', 'Roughness': 'roughness', 'IOR': 'ior', 'Normal': 'normal'}
SUBSURFACE = {'Color': 'color', 'Radius': 'subsurfaceRadius', 'Scale': 'subsurfaceScale', 'IOR': 'subsurfaceIor',
              'Roughness': 'roughness', 'Anisotropy': 'subsurfaceAnisotropy', 'Normal': 'normal'}
TRANSLUCENT = {'Color': 'color', 'Normal': 'normal'}
EMISSION = {'Color': 'color', 'Strength': 'strength'}
TRANSPARENT = {'Color': 'color'}
# Cycles PrincipledBsdfNode::has_nonzero_weight（scene/shader_nodes.cpp:2798、kernel/svm/types.h:576 CLOSURE_WEIGHT_CUTOFF）：
# 各向异性常数 >= float32(1e-5) 或接了线才起作用；严格小于它时 Cycles 断开 Anisotropic、Anisotropic Rotation、Tangent
ANISOTROPIC_CUTOFF = struct.unpack('<f', struct.pack('<f', 1e-5))[0]
THINFILM_OFF_AT_OR_BELOW = struct.unpack('<f', struct.pack('<f', 0.1))[0]
F32_TOLERANCE = 4 * 2.0 ** -23
INNER_PRINCIPLED_GATES = {
    'Subsurface Radius': ('Subsurface Weight',), 'Subsurface Scale': ('Subsurface Weight',),
    'Subsurface IOR': ('Subsurface Weight',), 'Subsurface Anisotropy': ('Subsurface Weight',),
    'Thin Wall': ('Transmission Weight', 'Subsurface Weight'),
    'Anisotropic Rotation': ('Anisotropic',), 'Tangent': ('Anisotropic',),
    'Coat Roughness': ('Coat Weight',), 'Coat IOR': ('Coat Weight',), 'Coat Tint': ('Coat Weight',),
    'Coat Normal': ('Coat Weight',),
    'Sheen Roughness': ('Sheen Weight',), 'Sheen Tint': ('Sheen Weight',),
    'Emission Color': ('Emission Strength',),
    'Thin Film IOR': ('Thin Film Thickness',),
}
INNER_PRINCIPLED_RGB_ONLY = {'Specular Tint', 'Coat Tint', 'Sheen Tint'}
INNER_PRINCIPLED_DEFAULTS = {
    'Alpha': 1.0,
    'Diffuse Roughness': 0.0,
    'Subsurface Weight': 0.0,
    'Coat Weight': 0.0,
    'Sheen Weight': 0.0,
    'Thin Film Thickness': 0.0,
}


def _enabled_sock(node, identifier):
    for s in node.inputs:
        if s.identifier == identifier and getattr(s, 'enabled', True):
            return s
    return None


def _principled_thin_wall(node):
    thin = _enabled_sock(node, 'Thin Wall')
    if thin is None or thin.is_linked:
        return False
    tw = _enabled_sock(node, 'Transmission Weight')
    trans_on = tw is not None and (tw.is_linked or float(_constant(tw)) > 0.0)
    return bool(thin.default_value) if trans_on else False


def _same_f32(a, b):
    if isinstance(a, (list, tuple)) or isinstance(b, (list, tuple)):
        return isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)) and len(a) == len(b) and all(_same_f32(x, y) for x, y in zip(a, b))
    if isinstance(a, float) or isinstance(b, float):
        return abs(float(a) - float(b)) <= F32_TOLERANCE * max(abs(float(a)), abs(float(b)), 1.0)
    return a == b


def _inner_gate_off(socket):
    if socket.is_linked:
        return False
    if socket.identifier == 'Anisotropic':
        return float(socket.default_value) < ANISOTROPIC_CUTOFF
    if socket.identifier == 'Thin Film Thickness':
        return float(socket.default_value) <= THINFILM_OFF_AT_OR_BELOW
    return float(socket.default_value) <= 0.0


def _inner_gated_off(node, identifier):
    gates = INNER_PRINCIPLED_GATES.get(identifier)
    if not gates:
        return False
    sockets = {s.identifier: s for s in node.inputs if getattr(s, 'enabled', True)}
    return all((g not in sockets) or _inner_gate_off(sockets[g]) for g in gates)


def _inner_unchanged(identifier, default, value):
    if identifier == 'Thin Film Thickness' and float(value) <= THINFILM_OFF_AT_OR_BELOW:
        return True
    if identifier in INNER_PRINCIPLED_RGB_ONLY:
        return _same_f32(list(default)[:3], list(value)[:3])
    return _same_f32(default, value)


# 每种节点：Blender 的插口标识 → 契约里的输入名、输出名；选项：契约名 → 读法。名字的集合由测试对着能力表核
INPUTS = {
    'math': {'Value': 'a', 'Value_001': 'b', 'Value_002': 'c'},
    'map_range': {'Value': 'value', 'From Min': 'fromMin', 'From Max': 'fromMax', 'To Min': 'toMin', 'To Max': 'toMax'},
    'mix': {'Fac': 'fac', 'Color1': 'color1', 'Color2': 'color2'},
    # 新版 Mix：插口标识带数据类型的后缀，Cycles 同步时去掉（blender/shader.cpp）；用不到的那几组插口在 Blender 里是隐藏的
    'mix_float': {'Factor_Float': 'factor', 'A_Float': 'a', 'B_Float': 'b'},
    'mix_vector': {'Factor_Float': 'factor', 'A_Vector': 'a', 'B_Vector': 'b'},
    'mix_color': {'Factor_Float': 'factor', 'A_Color': 'a', 'B_Color': 'b'},
    'separate_xyz': {'Vector': 'vector'},
    'combine_xyz': {'X': 'x', 'Y': 'y', 'Z': 'z'},
    'ambient_occlusion': {'Distance': 'distance'},
    'bevel': {'Radius': 'radius'},
    'mapping': {'Vector': 'vector', 'Location': 'location', 'Rotation': 'rotation', 'Scale': 'scale'},
    'noise_texture': {'Vector': 'vector', 'Scale': 'scale', 'Detail': 'detail', 'Roughness': 'roughness',
                      'Lacunarity': 'lacunarity', 'Distortion': 'distortion'},
    'texture_coordinate': {},
    'bump': {'Strength': 'strength', 'Distance': 'distance', 'Filter Width': 'filterWidth', 'Height': 'height', 'Normal': 'normal'},
    'camera': {},
    'rgb_ramp': {'Fac': 'fac'},
    'vector_math': {'Vector': 'a', 'Vector_001': 'b'},
    'geometry': {},
    'layer_weight': {'Blend': 'blend', 'Normal': 'normal'},
    'wave_texture': {'Vector': 'vector', 'Scale': 'scale', 'Distortion': 'distortion', 'Detail': 'detail', 'Detail Scale': 'detailScale', 'Detail Roughness': 'detailRoughness', 'Phase Offset': 'phaseOffset'},
    'voronoi_texture': {'Vector': 'vector', 'Scale': 'scale', 'Detail': 'detail', 'Roughness': 'roughness', 'Lacunarity': 'lacunarity', 'Randomness': 'randomness'},
    'tangent': {},
    'emission': {'Color': 'color', 'Strength': 'strength'},
    'transparent_bsdf': {'Color': 'color'},
    'add_closure': {'Shader': 'shader1', 'Shader_001': 'shader2'},
    'mix_closure': {'Fac': 'fac', 'Shader': 'shader1', 'Shader_001': 'shader2'},
    'glass_bsdf': {'Color': 'color', 'Roughness': 'roughness', 'IOR': 'ior', 'Normal': 'normal'},
    'refraction_bsdf': {'Color': 'color', 'Roughness': 'roughness', 'IOR': 'ior', 'Normal': 'normal'},
    'principled_bsdf': {
        'Base Color': 'baseColor', 'Metallic': 'metallic', 'Roughness': 'roughness', 'IOR': 'ior',
        'Specular IOR Level': 'specularIorLevel', 'Specular Tint': 'specularTint',
        'Anisotropic': 'anisotropic', 'Anisotropic Rotation': 'anisotropicRotation',
        'Transmission Weight': 'transmissionWeight',
        'Emission Color': 'emissionColor', 'Emission Strength': 'emissionStrength',
        'Normal': 'normal', 'Tangent': 'tangent',
    },
}
OUTPUTS = {
    'math': {'Value': 'value'}, 'map_range': {'Result': 'result'}, 'mix': {'Color': 'color'},
    'mix_float': {'Result_Float': 'result'}, 'mix_vector': {'Result_Vector': 'result'}, 'mix_color': {'Result_Color': 'result'},
    'separate_xyz': {'X': 'x', 'Y': 'y', 'Z': 'z'}, 'combine_xyz': {'Vector': 'vector'},
    'ambient_occlusion': {'AO': 'ao'}, 'bevel': {'Normal': 'normal'}, 'mapping': {'Vector': 'vector'},
    'noise_texture': {'Fac': 'fac'}, 'texture_coordinate': {'Object': 'object'}, 'bump': {'Normal': 'normal'},
    'camera': {'View Distance': 'viewDistance'}, 'rgb_ramp': {'Color': 'color'},
    'vector_math': {'Vector': 'vector', 'Value': 'value'},
    'geometry': {'Normal': 'normal'}, 'layer_weight': {'Fresnel': 'fresnel', 'Facing': 'facing'},
    'wave_texture': {'Fac': 'fac', 'Color': 'color'}, 'voronoi_texture': {'Distance': 'distance', 'Color': 'color', 'Position': 'position'},
    'tangent': {'Tangent': 'tangent'},
    'emission': {'Emission': 'emission'},
    'transparent_bsdf': {'BSDF': 'bsdf'},
    'add_closure': {'Shader': 'shader'},
    'mix_closure': {'Shader': 'shader'},
    'glass_bsdf': {'BSDF': 'bsdf'},
    'refraction_bsdf': {'BSDF': 'bsdf'},
    'principled_bsdf': {'BSDF': 'bsdf'},
}
OPTIONS = {
    'math': {'operation': lambda n: 'fraction' if n.operation == 'FRACT' else n.operation, 'clamp': lambda n: n.use_clamp},
    'map_range': {'dataType': lambda n: n.data_type, 'interpolation': lambda n: n.interpolation_type, 'clamp': lambda n: n.clamp},
    'mix': {'blend': lambda n: n.blend_type, 'clamp': lambda n: n.use_clamp},
    'mix_float': {'clampFactor': lambda n: n.clamp_factor},
    'mix_vector': {'factorMode': lambda n: n.factor_mode, 'clampFactor': lambda n: n.clamp_factor},
    'mix_color': {'blendType': lambda n: n.blend_type, 'clampFactor': lambda n: n.clamp_factor, 'clampResult': lambda n: n.clamp_result},
    'ambient_occlusion': {'samples': lambda n: n.samples, 'inside': lambda n: n.inside, 'onlyLocal': lambda n: n.only_local},
    'bevel': {'samples': lambda n: n.samples},
    'mapping': {'vectorType': lambda n: n.vector_type},
    'noise_texture': {'dimensions': lambda n: n.noise_dimensions, 'noiseType': lambda n: n.noise_type,
                      'normalize': lambda n: n.normalize},
    'bump': {'invert': lambda n: n.invert},
    'rgb_ramp': {'interpolation': lambda n: n.color_ramp.interpolation, 'colorMode': lambda n: n.color_ramp.color_mode,
                 'elements': lambda n: n.color_ramp.elements},
    'vector_math': {'operation': lambda n: n.operation},
    'wave_texture': {'waveType': lambda n: n.wave_type, 'bandsDirection': lambda n: n.bands_direction,
                     'ringsDirection': lambda n: n.rings_direction, 'waveProfile': lambda n: n.wave_profile},
    'voronoi_texture': {'dimensions': lambda n: n.voronoi_dimensions, 'feature': lambda n: n.feature, 'distance': lambda n: n.distance,
                        'normalize': lambda n: n.normalize},
    'tangent': {'directionType': lambda n: n.direction_type, 'axis': lambda n: n.axis},
    'glass_bsdf': {'distribution': lambda n: getattr(n, 'distribution', 'MULTI_GGX')},
    'refraction_bsdf': {'distribution': lambda n: getattr(n, 'distribution', 'GGX')},
    'principled_bsdf': {'distribution': lambda n: getattr(n, 'distribution', 'MULTI_GGX'), 'thinWall': _principled_thin_wall},
}
# 算出的向量已在北冥的世界坐标里的节点（法线、切线）：法线只能接原理化 BSDF 的 Normal 或标了 worldNormal 的输入；切线只能接原理化 BSDF 的 Tangent
CORE_FRAME = ('bump', 'bevel', 'geometry', 'tangent')
# 向量输入没接线时 Blender 取生成坐标的纹理节点：契约写不出生成坐标，没接线就报不支持
GENERATED = ('noise_texture', 'wave_texture', 'voronoi_texture')


def input_type(spec):
    """能力表里一个输入的定义：类型名，或 {type, constantOnly: 原因}（只收常数，接线写不出）"""
    return spec if isinstance(spec, str) else spec['type']


class GraphError(ValueError):
    """带错误码的导出失败：contract.unknown-node 或 contract.unsupported-input"""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def load_caps(path=CAPS_PATH):
    return json.loads(Path(path).read_text(encoding='utf-8'))


def _by_id(sockets, identifier):
    return next(s for s in sockets if s.identifier == identifier)


def _constant(socket):
    v = socket.default_value
    return [float(x) for x in v][:3] if hasattr(v, '__len__') and not isinstance(v, str) else float(v)


SOCKET_TYPES = {'VALUE': 'float', 'RGBA': 'color', 'VECTOR': 'vector', 'SHADER': 'closure'}
# 颜色到浮点取亮度：与核心 svm_convert_color_to_float 同一组系数（Rec.709）
LUMA = (0.2126729, 0.7151522, 0.0721750)
DANGLING = ('dangling',)


def convert(value, frm, to):
    """常数照 Cycles 连线时插的转换（kernel/svm/convert.h）：浮点到颜色或向量三个分量都取它；
    颜色到浮点取亮度，向量到浮点取三个分量的平均；颜色与向量互换不动"""
    if frm == to or (frm != 'float' and to != 'float'):
        return value
    if frm == 'float':
        return [value] * 3
    if frm == 'color':
        return sum(c * k for c, k in zip(value, LUMA))
    return (value[0] + value[1] + value[2]) / 3


def _f32(x):
    return struct.unpack('<f', struct.pack('<f', float(x)))[0]


def mesh_texture_space(location, size):
    """照 Cycles blender/util.h mesh_texture_space 在单精度里算生成坐标的线性变换（blender/mesh.cpp:682-709）：
    generated = p * scale - loc。返回 (scale, neg_loc)，作 POINT Mapping 的 scale 与 location（rotation = 0）"""
    out_scale, out_neg_loc = [], []
    for l, s in zip(location, size):
        s32 = _f32(s)
        sc = _f32(0.5 / s32) if s32 != 0.0 else 0.0
        l32 = _f32(_f32(_f32(l) * sc) - 0.5)
        out_scale.append(sc)
        out_neg_loc.append(0.0 if l32 == 0.0 else -l32)
    return out_scale, out_neg_loc


def build_graph(material, shader, caps, scales=(1.0,), texspaces=(((0.0, 0.0, 0.0), (1.0, 1.0, 1.0)),), closure='surface', principled_defaults=None):
    """返回 (graph, params, uses_object)：graph 是 {nodes, outputs}，没有接到节点的输入时是 None；
    params 是接了线却折叠成常数的参数，以及 surface 上非默认的高光等级、起作用的各向异性与非零旋转、非默认 IOR/透射/高光染色；
    uses_object 表示图里用了物体坐标。closure 支持 'surface'、'glass'、'refraction'、'subsurface_scattering'、
    'translucent'、'emission'、'transparent'、'graph'。
    scales 是用这个材质的网格预乘进顶点的缩放（导出器把实例矩阵缩放的立方根乘进顶点），物体坐标要把它除回去；
    texspaces 是用这个材质的网格的纹理空间 ((location, size), ...) 或不支持原因字符串，切线节点算生成坐标要用。
    超出能力表或规模上限、或写出的图会和 Cycles 渲得不一样时抛 GraphError。

    向量的坐标系：Blender 里算出的向量（物体坐标、常数）在 Blender 的轴上；核心的倒角、凹凸、几何法线在北冥的世界坐标
    （Y 朝上）里，连线上记 frame='core'，只许接原理化 BSDF 的 Normal 或标了 worldNormal 的输入；切线节点算出的切线也在
    北冥世界坐标里，只许接原理化 BSDF 的 Tangent；Blender 轴上的向量接 Normal/Tangent 时补一次换轴。
    闭包连线记 frame='closure'，只许接类型为 closure 的输入或 closure='graph' 的顶层 surface 输出。

    来源记成 ('const', 值, 类型) 或 ('link', 连线, 坐标系/closure)。"""
    # 按数据类型同步成几种 Cycles 节点的（新版 Mix）照 blenderDataType 分开登记
    by_blender = {(e.get('blender'), e.get('blenderDataType')): (t, e) for t, e in caps['nodes'].items()}
    limits = caps['limits']
    nodes, ids, active, walking, synthetic = [], {}, set(), set(), {}
    state = {'object': False}
    p_defaults = principled_defaults if principled_defaults is not None else INNER_PRINCIPLED_DEFAULTS

    def fail(kind, message, where=None):
        code = 'contract.unknown-node' if kind == 'unknown' else 'contract.unsupported-input'
        raise GraphError(code, f'材质 {material}' + (f' 的节点 {where}' if where else '') + f'：{message}')

    def node_id(path, node):
        return '/'.join([*(g.name for g in path), node.name])

    def socket_type(socket, path):
        t = SOCKET_TYPES.get(socket.type)
        if t is None:
            fail('unsupported', f'{socket.name} 是 {socket.type} 类型的插口，契约写不出', node_id(path, socket.node))
        return t

    def add(record):
        if record['id'] in ids.values() or any(n['id'] == record['id'] for n in nodes):
            fail('unsupported', '节点名重复（展开节点组或补上的转换节点撞名）', record['id'])
        if len(nodes) + 1 > limits['nodes']:
            fail('unsupported', f'节点图超过 {limits["nodes"]} 个节点')
        nodes.append(record)

    def synth(key, make):
        """导出器补的节点（坐标轴、类型转换、常数法线、默认切线），同一个来源只补一次"""
        if key not in synthetic:
            record, output = make()
            add(record)
            synthetic[key] = {'node': record['id'], 'output': output}
        return synthetic[key]

    def at(r, to, where=None):
        """来源 r 接到 to 类型的输入上。常数在这里照 Cycles 的规则换好；连线由核心在下游输入上从源头的类型换，
        与 Cycles 一致：Blender 展开节点组、删掉转接点和静音节点时把下游直接接到源头的输出上，中间插口的类型不参与转换
        （实渲对照 d1、d2、d3）。闭包类型严禁与值类型互转。"""
        if to == 'closure':
            return r
        if r[0] == 'link' and r[2] == 'closure':
            fail('unsupported', f'{r[1]["node"]} 输出的是闭包，不能接到 {to} 类型输入', where)
        return ('const', convert(r[1], r[2], to), to) if r[0] == 'const' else r

    def refuse_core(r, where=None):
        if r[0] == 'link' and r[2] == 'closure':
            fail('unsupported', f'{r[1]["node"]} 输出的是闭包，不能接到数值或颜色输入', where)
        if r[0] == 'link' and r[2] == 'core':
            if r[1]['output'] == 'tangent':
                fail('unsupported', f'{r[1]["node"]} 算出的切线在核心的世界坐标里，只能接原理化 BSDF 的 Tangent', where)
            fail('unsupported', f'{r[1]["node"]} 算出的法线在核心的世界坐标里，只能接原理化 BSDF 的 Normal 或层权重的 Normal 一类要世界坐标法线的输入', where)

    def to_core(got, tag, label, allow_tangent=False, where=None):
        """接到要世界坐标方向的输入上（原理化 BSDF 的 Normal/Tangent、能力表里标了 worldNormal 的输入）的来源，换成北冥的世界坐标。
        核心算出的法线（frame='core'）直接接；切线节点算出的切线只许接 allow_tangent=True 的 Principled Tangent；
        tag、label 定补的节点的去重键与 id"""
        if got[0] == 'link' and got[2] == 'closure':
            fail('unsupported', f'{got[1]["node"]} 输出的是闭包，不能接到法线或切线输入', where)
        if got[0] == 'const':
            # 经节点组等直通到常数的方向：Cycles 当成 Blender 世界坐标里的方向；换到 Y 朝上，用一个恒等节点写出来
            x, y, z = got[1]
            return synth(tag, lambda: ({'id': f'{label}#constant', 'type': 'vector_math',
                                        'operation': 'multiply', 'inputs': {'a': [x, z, 0.0 - y], 'b': [1.0, 1.0, 1.0]}}, 'vector'))
        if got[2] == 'blender':
            # Blender 轴上算出的向量：绕 X 转 -90 度换到 Y 朝上
            link = got[1]
            return synth((*tag, 'axes'), lambda: ({'id': f'{label}#core-axes', 'type': 'mapping', 'vectorType': 'point',
                                                   'inputs': {'vector': link, 'location': [0.0, 0.0, 0.0],
                                                              'rotation': [-math.pi / 2, 0.0, 0.0], 'scale': [1.0, 1.0, 1.0]}}, 'vector'))
        if got[1]['output'] == 'tangent' and not allow_tangent:
            fail('unsupported', f'{got[1]["node"]} 算出的切线在核心的世界坐标里，只能接原理化 BSDF 的 Tangent', where)
        return got[1]

    def generated_coord(where):
        """生成坐标（Blender 物体的轴上）：照 Cycles blender/mesh.cpp:682-709 从物体坐标补纹理空间 Mapping。
        用到切线即视为用了物体坐标（state['object'] = True）"""
        state['object'] = True
        if len(set(scales)) != 1:
            fail('unsupported', f'材质用在预乘缩放不同的网格上（{sorted(set(scales))}），一个 Mapping 补不回物体坐标', where)
        bad = [t for t in texspaces if isinstance(t, str)]
        if bad:
            fail('unsupported', bad[0], where)
        norm = {(tuple(_f32(x) for x in loc), tuple(_f32(x) for x in sz)) for loc, sz in texspaces}
        if len(norm) != 1:
            fail('unsupported', '材质用在纹理空间不同的网格上，一个 Mapping 补不回生成坐标', where)
        tloc, tsize = next(iter(norm))
        if not all(math.isfinite(x) for x in (*tloc, *tsize)):
            fail('unsupported', '网格纹理空间含非有限数', where)
        try:
            sc, neg_loc = mesh_texture_space(tloc, tsize)
        except OverflowError:
            fail('unsupported', '网格纹理空间超出单精度范围', where)
        if not all(math.isfinite(x) for x in (*sc, *neg_loc)):
            fail('unsupported', '网格纹理空间超出单精度范围', where)
        inv = 1.0 / scales[0]

        def make_gen():
            co = synth(('generated', 'texco'), lambda: ({'id': 'Generated#texco', 'type': 'texture_coordinate', 'inputs': {}}, 'object'))
            axes = synth(('generated', 'axes'), lambda: ({'id': 'Generated#blender-axes', 'type': 'mapping', 'vectorType': 'point',
                                                          'inputs': {'vector': co, 'location': [0.0, 0.0, 0.0],
                                                                     'rotation': [math.pi / 2, 0.0, 0.0], 'scale': [inv, inv, inv]}}, 'vector'))
            return ({'id': 'Generated#texspace', 'type': 'mapping', 'vectorType': 'point',
                     'inputs': {'vector': axes, 'location': neg_loc, 'rotation': [0.0, 0.0, 0.0], 'scale': sc}}, 'vector')
        return synth(('generated', 'texspace'), make_gen)

    def default_tangent():
        # Cycles 5.2.3 scene/shader_graph.cpp:934 + kernel/geom/primitive.h:150：未接线时接生成坐标绕 Z 的径向切线
        return synth(('default-tangent',),
                     lambda: ({'id': 'Default Tangent#tangent', 'type': 'tangent', 'directionType': 'radial', 'axis': 'z',
                               'inputs': {'generated': generated_coord('Default Tangent#tangent')}}, 'tangent'))

    def texture_mapping(node, got, path, where):
        """纹理节点自带的映射（Blender 的 texture_mapping，Cycles 同步成 TextureMapping，blender/shader.cpp get_tex_mapping）：
        Cycles 先按它变换坐标输入，再交给节点（scene/shader_nodes.cpp TextureMapping::compile_begin）。平移、旋转、缩放都是默认、
        轴向是 X、Y、Z 时 Cycles 不变换（TextureMapping::skip），这里也不补节点。POINT 是 平移·旋转·缩放，VECTOR 少平移，
        正好是一个 POINT 的 Mapping 节点（svm_mapping：rotate(v·scale) + location）；TEXTURE（逆变换）、NORMAL（逆转置再单位化）、
        轴向重映射写不成一个 Mapping，报不支持。最小最大值的裁剪 Cycles 同步时不读（get_tex_mapping 不设 use_minmax），这里也不管"""
        m = getattr(node, 'texture_mapping', None)
        if m is None:
            return refuse_core(got, where) or got
        t, r, sc = [float(x) for x in m.translation], [float(x) for x in m.rotation], [float(x) for x in m.scale]
        axes = (m.mapping_x, m.mapping_y, m.mapping_z)
        if t == [0.0] * 3 and r == [0.0] * 3 and sc == [1.0] * 3 and axes == ('X', 'Y', 'Z'):
            return refuse_core(got, where) or got
        if axes != ('X', 'Y', 'Z'):
            fail('unsupported', f'纹理映射的轴向重映射（{"、".join(axes)}）核心不支持', where)
        if m.vector_type not in ('POINT', 'VECTOR'):
            fail('unsupported', f'纹理映射的类型 {m.vector_type} 核心不支持（只收 POINT、VECTOR）', where)
        refuse_core(got, where)
        location, value = (t if m.vector_type == 'POINT' else [0.0, 0.0, 0.0]), got[1]
        return ('link', synth(((path, node.name), 'texture-mapping'),
                              lambda: ({'id': f'{where}#texture-mapping', 'type': 'mapping', 'vectorType': 'point',
                                        'inputs': {'vector': value, 'location': location, 'rotation': r, 'scale': sc}}, 'vector')), 'blender')

    def source(socket, path, keep=False):
        """输入插口的来源。没接线时取这个插口的常数（类型是这个插口的）；keep 时（转接点、静音直通的那个输入）
        或 SHADER 闭包插口交回 DANGLING，由下游第一个真正的输入当作自己没接线（Blender 展开节点树时删掉这条悬空的连线）"""
        # 从停用的输出口（例如 Mix 换了数据类型后留下的）接来的连线，Cycles 同步时跳过（blender/shader.cpp 加连线时查 is_available）
        links = [l for l in socket.links if getattr(l.from_socket, 'enabled', True)] if socket.is_linked else []
        if not links:
            if keep or socket.type == 'SHADER':
                return DANGLING
            return ('const', _constant(socket), socket_type(socket, path))
        if len(links) != 1 or not links[0].is_valid or links[0].is_muted:
            fail('unsupported', f'{socket.name} 的连线无效或被静音', node_id(path, socket.node))
        r = output(links[0].from_node, links[0].from_socket, path)
        if r is DANGLING and not keep and socket.type != 'SHADER':
            return ('const', _constant(socket), socket_type(socket, path))
        return r

    def output(node, socket, path):
        kind = node.bl_idname
        if kind == 'NodeReroute' or kind == 'NodeGroupInput' or node.mute or kind == 'ShaderNodeGroup':
            key = (path, node.name, socket.identifier)
            if key in walking:
                fail('unsupported', '连线成环', node_id(path, node))
            walking.add(key)
            r = structural(node, socket, path)
            walking.discard(key)
            return r
        return real(node, socket, path)

    def structural(node, socket, path):
        kind = node.bl_idname
        if kind == 'NodeReroute':
            return source(node.inputs[0], path, keep=True)
        if kind == 'NodeGroupInput':
            if not path:
                fail('unsupported', '节点组的输入出现在组外', node_id(path, node))
            return source(_by_id(path[-1].inputs, socket.identifier), path[:-1])
        if node.mute:
            # Blender 的静音直通：输出取 internal_links 里对着它的那个输入，没有对应的输入就写不出
            through = [l for l in node.internal_links if l.to_socket.identifier == socket.identifier]
            if not through:
                fail('unsupported', f'静音节点的 {socket.name} 输出没有直通的输入', node_id(path, node))
            return source(through[0].from_socket, path, keep=True)
        if node.node_tree is None:
            fail('unsupported', '节点组没有节点树', node_id(path, node))
        if node in path:
            fail('unsupported', '节点组嵌套成环', node_id(path, node))
        outs = [n for n in node.node_tree.nodes if n.bl_idname == 'NodeGroupOutput' and n.is_active_output]
        if len(outs) != 1:
            fail('unsupported', '节点组缺少唯一的活动组输出', node_id(path, node))
        return source(_by_id(outs[0].inputs, socket.identifier), (*path, node))

    def real(node, socket, path):
        where = node_id(path, node)
        ntype, entry = kind_of(node, where)
        name = OUTPUTS[ntype].get(socket.identifier)
        if name not in entry['outputs']:
            fail('unsupported', f'{socket.name} 输出能力表里没有', where)
        key = (path, node.name)
        if key in active:
            fail('unsupported', '连线成环', where)
        if key not in ids:
            # 正在展开的节点数就是当前连线链的长度：超了就停，不靠调用栈的深度兜底
            if len(active) >= limits['depth']:
                fail('unsupported', f'连线链超过 {limits["depth"]} 个节点')
            active.add(key)
            emit(node, ntype, entry, path, where)
            active.discard(key)
        link = {'node': ids[key], 'output': name}
        if ntype == 'texture_coordinate':
            # 场景包的网格顶点是 s·A·p：p 是 Blender 物体空间的点，A 把轴换成 Y 朝上（(x, y, z) → (x, z, -y)），s 是导出器
            # 预乘进顶点的缩放。核心的物体坐标取的就是它；补一个 Mapping：先乘 1/s，再绕 X 转 90 度（A 的逆）换回 p
            if len(set(scales)) != 1:
                fail('unsupported', f'材质用在预乘缩放不同的网格上（{sorted(set(scales))}），一个 Mapping 补不回物体坐标', where)
            inv = 1.0 / scales[0]
            link = synth((key, 'axes'), lambda: ({'id': f'{where}#blender-axes', 'type': 'mapping', 'vectorType': 'point',
                                                  'inputs': {'vector': link, 'location': [0.0, 0.0, 0.0],
                                                             'rotation': [math.pi / 2, 0.0, 0.0], 'scale': [inv, inv, inv]}},
                                                 'vector'))
        out_type = entry['outputs'][name]['type']
        frame = 'closure' if out_type == 'closure' else ('core' if ntype in CORE_FRAME else 'blender')
        return ('link', link, frame)

    def kind_of(node, where):
        hit = by_blender.get((node.bl_idname, None))
        if hit is None and hasattr(node, 'data_type'):
            hit = by_blender.get((node.bl_idname, str(node.data_type)))
            if hit is None:
                fail('unknown', f'{node.bl_idname}（数据类型 {node.data_type}）不在能力表里', where)
        if hit is None:
            fail('unknown', f'{node.bl_idname} 不在能力表里', where)
        if hit[1]['status'] != 'supported':
            fail('unsupported', f'{hit[0]} 登记为不支持：{hit[1].get("reason", "")}', where)
        return hit

    def emit(node, ntype, entry, path, where):
        record = {'id': where, 'type': ntype}
        for option, read in OPTIONS.get(ntype, {}).items():
            record[option] = option_value(read(node), entry['options'][option], lambda m, o=option: fail('unsupported', f'{o} {m}', where))
        if ntype == 'texture_coordinate':
            if node.object is not None:
                fail('unsupported', '物体坐标取了别的物体，契约没有这一项', where)
            state['object'] = True
        if ntype == 'glass_bsdf':
            tf = _enabled_sock(node, 'Thin Film Thickness')
            if tf is not None:
                if tf.is_linked:
                    fail('unsupported', 'Glass BSDF 的 Thin Film Thickness 不支持连线', where)
                tf_val = float(_constant(tf))
                if tf_val > THINFILM_OFF_AT_OR_BELOW:
                    fail('unsupported', f'Glass BSDF 的 Thin Film Thickness={tf_val} 超过 0.1 nm，核心不支持薄膜干涉', where)
        inner_aniso_active, inner_aniso_source = False, None
        inner_em_active, inner_em_source = False, None
        if ntype == 'principled_bsdf':
            thin = _enabled_sock(node, 'Thin Wall')
            if thin is not None and thin.is_linked and not _inner_gated_off(node, 'Thin Wall'):
                fail('unsupported', 'Principled BSDF 的 Thin Wall 不支持连线', where)
            asock = _enabled_sock(node, 'Anisotropic')
            if asock is not None:
                if asock.is_linked:
                    agot = source(asock, path, keep=True)
                    if agot is DANGLING:
                        aval = float(_constant(asock))
                        if aval >= ANISOTROPIC_CUTOFF:
                            inner_aniso_active, inner_aniso_source = True, ('const', aval, 'float')
                    else:
                        agot = at(agot, 'float', where)
                        refuse_core(agot, where)
                        if agot[0] == 'link' or agot[1] >= ANISOTROPIC_CUTOFF:
                            inner_aniso_active, inner_aniso_source = True, agot
                else:
                    aval = float(_constant(asock))
                    if aval >= ANISOTROPIC_CUTOFF:
                        inner_aniso_active, inner_aniso_source = True, ('const', aval, 'float')
            esock = _enabled_sock(node, 'Emission Strength')
            if esock is not None:
                if esock.is_linked:
                    egot = source(esock, path, keep=True)
                    if egot is DANGLING:
                        eval_s = float(_constant(esock))
                        inner_em_active = eval_s > 0.0
                        inner_em_source = ('const', eval_s, 'float')
                    else:
                        egot = at(egot, 'float', where)
                        refuse_core(egot, where)
                        inner_em_active = egot[0] == 'link' or egot[1] > 0.0
                        inner_em_source = egot
                else:
                    eval_s = float(_constant(esock))
                    inner_em_active = eval_s > 0.0
                    inner_em_source = ('const', eval_s, 'float')
        inputs = {}
        mapping = INPUTS[ntype]
        for socket in node.inputs:
            name = mapping.get(socket.identifier)
            if not getattr(socket, 'enabled', True):
                # 停用的输入口（Mix 别的数据类型那几组、向量数学用不到的那个）：上面留着的连线 Cycles 同步时跳过
                # （blender/shader.cpp 加连线时查 is_available），能力表要的输入照样取插口上的常数
                if name is not None:
                    spec_dis = entry['inputs'][name]
                    if input_type(spec_dis) != 'closure' and not (isinstance(spec_dis, dict) and spec_dis.get('optional')):
                        inputs[name] = at(('const', _constant(socket), socket_type(socket, path)), input_type(spec_dis), where)[1]
                continue
            if ntype == 'glass_bsdf' and socket.identifier in ('Thin Film Thickness', 'Thin Film IOR'):
                continue
            if ntype == 'principled_bsdf':
                if socket.identifier == 'Thin Wall':
                    continue
                if name is None:
                    off = _inner_gated_off(node, socket.identifier)
                    if socket.is_linked:
                        if not off:
                            fail('unsupported', f'Principled BSDF 的 {socket.identifier} 不支持连线', where)
                        continue
                    if hasattr(socket, 'default_value') and not off:
                        raw_val = list(socket.default_value) if hasattr(socket.default_value, '__len__') and not isinstance(socket.default_value, str) else socket.default_value
                        if socket.identifier not in p_defaults or not _inner_unchanged(socket.identifier, p_defaults[socket.identifier], raw_val):
                            fail('unsupported', f'Principled BSDF 的 {socket.identifier} 核心不支持修改离默认值', where)
                    continue
                if name in ('anisotropic', 'anisotropicRotation', 'tangent'):
                    if not inner_aniso_active:
                        if name == 'anisotropic':
                            inputs['anisotropic'] = 0.0
                        elif name == 'anisotropicRotation':
                            inputs['anisotropicRotation'] = 0.0
                        continue
                    if name == 'anisotropic':
                        inputs['anisotropic'] = inner_aniso_source[1]
                        continue
                    if name == 'tangent':
                        tgot = source(socket, path, keep=True) if socket.is_linked else DANGLING
                        if tgot is DANGLING:
                            inputs['tangent'] = default_tangent()
                        else:
                            inputs['tangent'] = to_core(at(tgot, 'vector', where), (path, node.name, 'tangent'), f'{where} Tangent', allow_tangent=True, where=where)
                        continue
                if name == 'emissionStrength':
                    inputs['emissionStrength'] = inner_em_source[1] if inner_em_source is not None else 0.0
                    continue
                if name == 'emissionColor' and not inner_em_active:
                    inputs['emissionColor'] = _constant(socket)
                    continue
            reason = name and not isinstance(entry['inputs'][name], str) and entry['inputs'][name].get('constantOnly')
            only = reason and f'核心只收常数：{reason}'
            if socket.is_linked and (name is None or only):
                # 能力表外的输入没接线时不影响已支持的输出，接了线就写不出
                fail('unsupported', f'{socket.name} 接了线，{only or "能力表里没有这个输入"}', where)
            if name is None:
                continue
            spec = entry['inputs'][name]
            if input_type(spec) == 'closure':
                got = source(socket, path, keep=True)
                if got is DANGLING:
                    if isinstance(spec, dict) and spec.get('optional'):
                        continue
                    fail('unsupported', f'{socket.name} 缺少闭包连线', where)
                if got[0] != 'link' or got[2] != 'closure':
                    fail('unsupported', f'{socket.name} 是闭包输入，不能连接非闭包输出', where)
                inputs[name] = got[1]
                continue
            if not isinstance(spec, str) and spec.get('worldNormal'):
                # 世界坐标的法线：optional 且没接线（或悬空直通）时省略（核心取着色法线）；必填（如 layer_weight）接几何法线节点
                got = source(socket, path, keep=True)
                if got is DANGLING:
                    if spec.get('optional'):
                        continue
                    got = ('link', synth(('shading-normal',), lambda: ({'id': 'Shading Normal#geometry', 'type': 'geometry', 'inputs': {}}, 'normal')), 'core')
                inputs[name] = to_core(at(got, spec['type'], where), (path, node.name, name), f'{where} {socket.name}', where=where)
                continue
            generated = ntype in GENERATED and name == 'vector'
            got = source(socket, path, keep=generated)
            if got is DANGLING or (generated and not socket.is_linked):
                # 没接线或接到悬空的转接点、静音直通：Blender 取生成坐标，契约写不出
                fail('unsupported', '向量输入没接线时 Blender 取生成坐标，契约写不出', where)
            if generated:
                got = texture_mapping(node, got, path, where)
            got = at(got, input_type(entry['inputs'][name]), where)
            refuse_core(got, where)
            if isinstance(spec, dict) and got[0] == 'const':
                for k, bad, verb in (('max', 'max' in spec and got[1] > spec['max'], '超过核心的上限'),
                                     ('min', 'min' in spec and got[1] < spec['min'], '低于核心的下限')):
                    if bad:
                        fail('unsupported', f'{socket.name} = {got[1]} {verb} {spec[k]}', where)
            inputs[name] = got[1]
        if ntype == 'principled_bsdf' and inner_aniso_active and 'tangent' not in inputs:
            inputs['tangent'] = default_tangent()
        for name, spec in entry['inputs'].items():
            # 能力表带 generated 标记的输入在 Blender 节点上没有对应插口（ShaderNodeTangent），由导出器按网格纹理空间补接
            if name not in inputs and isinstance(spec, dict) and spec.get('generated'):
                inputs[name] = generated_coord(where)
        missing = {
            k for k, spec in entry['inputs'].items()
            if k not in inputs and not (isinstance(spec, dict) and spec.get('optional'))
        }
        if missing:
            fail('unsupported', f'缺少输入 {sorted(missing)}', where)
        record['inputs'] = {k: inputs[k] for k in entry['inputs'] if k in inputs}
        add(record)
        ids[(path, node.name)] = where

    if closure == 'graph':
        if hasattr(shader, 'is_linked') and hasattr(shader, 'links'):
            got = source(shader, (), keep=True)
        elif isinstance(shader, tuple) and len(shader) == 2:
            n, out_s = shader
            got = output(n, out_s if hasattr(out_s, 'identifier') else _by_id(n.outputs, out_s), ())
        else:
            out_s = next((s for s in shader.outputs if getattr(s, 'enabled', True) and s.type == 'SHADER'), shader.outputs[0])
            got = output(shader, out_s, ())
        if got is DANGLING:
            fail('unsupported', '表面闭包图未连接有效着色器')
        if got[0] != 'link' or got[2] != 'closure':
            fail('unsupported', '表面输出必须连接闭包节点，不能连接非闭包输出')
        depth = longest_chain(nodes)
        if depth > limits['depth']:
            fail('unsupported', f'连线链超过 {limits["depth"]} 个节点（含导出器补的节点）')
        return {'nodes': nodes, 'outputs': {'surface': got[1]}}, {}, state['object']

    graph_outputs, params = {}, {}
    enabled_sockets = {s.identifier: s for s in shader.inputs if getattr(s, 'enabled', True)}

    if closure in ('glass', 'refraction', 'subsurface_scattering', 'translucent', 'emission', 'transparent'):
        sock_map, label_prefix = {
            'glass': (GLASS, 'Glass'),
            'refraction': (REFRACTION, 'Refraction'),
            'subsurface_scattering': (SUBSURFACE, 'Subsurface Scattering'),
            'translucent': (TRANSLUCENT, 'Translucent'),
            'emission': (EMISSION, 'Emission'),
            'transparent': (TRANSPARENT, 'Transparent'),
        }[closure]
        for socket in shader.inputs:
            if not getattr(socket, 'enabled', True):
                continue
            ident = socket.identifier
            if not socket.is_linked:
                continue
            key = sock_map.get(ident)
            if key is None:
                fail('unsupported', f'{label_prefix} BSDF 的 {ident} 接了线，核心不支持')
            got = source(socket, (), keep=True)
            if got is DANGLING:
                continue
            got = at(got, caps['outputs'][key]['type'])
            if key != 'normal':
                refuse_core(got)
                if got[0] == 'link':
                    graph_outputs[key] = got[1]
                else:
                    params[key] = got[1]
            else:
                graph_outputs[key] = to_core(got, ('normal',), f'{label_prefix} Normal')
        if not graph_outputs:
            return None, params, False
        depth = longest_chain(nodes)
        if depth > limits['depth']:
            fail('unsupported', f'连线链超过 {limits["depth"]} 个节点（含导出器补的节点）')
        return {'nodes': nodes, 'outputs': graph_outputs}, params, state['object']

    # 各向异性是否起作用：Cycles PrincipledBsdfNode::has_nonzero_weight（scene/shader_nodes.cpp:2798）
    aniso_sock = enabled_sockets.get('Anisotropic')
    aniso_active, aniso_source = False, None
    if aniso_sock is not None:
        if aniso_sock.is_linked:
            got = source(aniso_sock, (), keep=True)
            if got is DANGLING:
                val = float(_constant(aniso_sock))
                if val >= ANISOTROPIC_CUTOFF:
                    aniso_active, aniso_source = True, ('const', val, 'float')
            else:
                got = at(got, caps['outputs']['anisotropic']['type'])
                refuse_core(got)
                if got[0] == 'link' or got[1] >= ANISOTROPIC_CUTOFF:
                    aniso_active, aniso_source = True, got
        else:
            val = float(_constant(aniso_sock))
            if val >= ANISOTROPIC_CUTOFF:
                aniso_active, aniso_source = True, ('const', val, 'float')

    # 次表面散射是否起作用：Subsurface Weight 接线（且非折叠成 <= 0）或常数 > 0
    sss_sock = enabled_sockets.get('Subsurface Weight')
    sss_active, sss_source = False, None
    if sss_sock is not None:
        if sss_sock.is_linked:
            got = source(sss_sock, (), keep=True)
            if got is DANGLING:
                val = float(_constant(sss_sock))
                if val > 0.0:
                    sss_active, sss_source = True, ('const', val, 'float')
            else:
                got = at(got, caps['outputs']['subsurfaceWeight']['type'])
                refuse_core(got)
                if got[0] == 'link' or got[1] > 0.0:
                    sss_active, sss_source = True, got
        else:
            val = float(_constant(sss_sock))
            if val > 0.0:
                sss_active, sss_source = True, ('const', val, 'float')

    # 自发光是否起作用：Emission Strength 接线（且非折叠成 <= 0）或常数 > 0
    em_sock = enabled_sockets.get('Emission Strength')
    em_active, em_source = False, None
    if em_sock is not None:
        if em_sock.is_linked:
            got = source(em_sock, (), keep=True)
            if got is DANGLING:
                val = float(_constant(em_sock))
                if val > 0.0:
                    em_active, em_source = True, ('const', val, 'float')
            else:
                got = at(got, caps['outputs']['emissionStrength']['type'])
                refuse_core(got)
                if got[0] == 'link' or got[1] > 0.0:
                    em_active, em_source = True, got
                elif got[1] < 0.0:
                    em_source = got
        else:
            val = float(_constant(em_sock))
            if val > 0.0:
                em_active = True

    def _same_float(val, default):
        return val == default or val == _f32(default)

    def _same_vec3(val, default):
        return all(_same_float(a, b) for a, b in zip(val, default))

    def resolve_optional_float(socket, key, default):
        if socket.is_linked:
            got = source(socket, (), keep=True)
            if got is DANGLING:
                val = float(_constant(socket))
                if not _same_float(val, default):
                    params[key] = val
                return
            got = at(got, caps['outputs'][key]['type'])
            refuse_core(got)
            if got[0] == 'link':
                graph_outputs[key] = got[1]
            elif not _same_float(got[1], default):
                params[key] = got[1]
        else:
            val = float(_constant(socket))
            if not _same_float(val, default):
                params[key] = val

    def resolve_optional_rgb(socket, key, default):
        if socket.is_linked:
            got = source(socket, (), keep=True)
            if got is DANGLING:
                val = _constant(socket)[:3]
                if not _same_vec3(val, default):
                    params[key] = val
                return
            got = at(got, caps['outputs'][key]['type'])
            refuse_core(got)
            if got[0] == 'link':
                graph_outputs[key] = got[1]
            elif not _same_vec3(got[1][:3], default):
                params[key] = got[1][:3]
        else:
            val = _constant(socket)[:3]
            if not _same_vec3(val, default):
                params[key] = val

    for socket in shader.inputs:
        if not getattr(socket, 'enabled', True):
            continue
        ident = socket.identifier
        if ident in ('Anisotropic', 'Anisotropic Rotation', 'Tangent'):
            if not aniso_active:
                continue  # Cycles scene/shader_nodes.cpp:2735：各向异性不起作用时断开这三个输入，不导出、不报错
            if ident == 'Anisotropic':
                if aniso_source[0] == 'link':
                    graph_outputs['anisotropic'] = aniso_source[1]
                else:
                    params['anisotropic'] = aniso_source[1]
            elif ident == 'Anisotropic Rotation':
                resolve_optional_float(socket, 'anisotropicRotation', 0.0)
            else:
                got = source(socket, (), keep=True) if socket.is_linked else DANGLING
                if got is DANGLING:
                    graph_outputs['tangent'] = default_tangent()
                else:
                    got = at(got, caps['outputs']['tangent']['type'])
                    graph_outputs['tangent'] = to_core(got, ('tangent',), 'Principled Tangent', allow_tangent=True)
            continue
        if ident == 'Specular IOR Level':
            resolve_optional_float(socket, 'specularIorLevel', 0.5)
            continue
        if ident == 'IOR':
            resolve_optional_float(socket, 'ior', 1.5)
            continue
        if ident == 'Transmission Weight':
            resolve_optional_float(socket, 'transmissionWeight', 0.0)
            continue
        if ident == 'Specular Tint':
            resolve_optional_rgb(socket, 'specularTint', [1.0, 1.0, 1.0])
            continue
        if ident in ('Subsurface Weight', 'Subsurface Radius', 'Subsurface Scale', 'Subsurface IOR', 'Subsurface Anisotropy'):
            if not sss_active:
                continue
            if ident == 'Subsurface Weight':
                if sss_source[0] == 'link':
                    graph_outputs['subsurfaceWeight'] = sss_source[1]
                else:
                    params['subsurfaceWeight'] = sss_source[1]
            elif ident == 'Subsurface Radius':
                resolve_optional_rgb(socket, 'subsurfaceRadius', [1.0, 0.2, 0.1])
            elif ident == 'Subsurface Scale':
                resolve_optional_float(socket, 'subsurfaceScale', 0.005)
            elif ident == 'Subsurface IOR':
                resolve_optional_float(socket, 'subsurfaceIor', 1.4)
            else:
                resolve_optional_float(socket, 'subsurfaceAnisotropy', 0.0)
            continue
        if ident == 'Emission Strength':
            if em_source is not None:
                if em_source[0] == 'link':
                    graph_outputs['emissionStrength'] = em_source[1]
                else:
                    params['emissionStrength'] = em_source[1]
            continue
        if ident == 'Emission Color':
            if not em_active or not socket.is_linked:
                continue
            got = source(socket, (), keep=True)
            if got is DANGLING:
                continue
            got = at(got, caps['outputs']['emissionColor']['type'])
            refuse_core(got)
            if got[0] == 'link':
                graph_outputs['emissionColor'] = got[1]
            else:
                params['emissionColor'] = got[1][:3]
            continue
        if ident == 'Thin Wall':
            continue
        if not socket.is_linked:
            continue
        key = PRINCIPLED.get(ident)
        if key is None:
            fail('unsupported', f'Principled 的 {ident} 接了线，契约没有这个参数')
        if caps['outputs'][key]['status'] != 'supported':
            fail('unsupported', f'{key} 不能接节点：{caps["outputs"][key].get("reason", "")}')
        got = source(socket, (), keep=True)
        if got is DANGLING:
            continue  # 悬空的直通：等于没接线，取 params 里插口自己的值，法线取着色法线
        got = at(got, caps['outputs'][key]['type'])
        if key != 'normal':
            refuse_core(got)
            if got[0] == 'link':
                graph_outputs[key] = got[1]
            else:
                params[key] = got[1]
        else:
            graph_outputs[key] = to_core(got, ('normal',), 'Principled Normal')
    if aniso_active and 'tangent' not in graph_outputs:
        graph_outputs['tangent'] = default_tangent()
    if not graph_outputs:
        return None, params, False
    depth = longest_chain(nodes)
    if depth > limits['depth']:
        fail('unsupported', f'连线链超过 {limits["depth"]} 个节点（含导出器补的节点）')
    return {'nodes': nodes, 'outputs': graph_outputs}, params, state['object']


def longest_chain(nodes):
    by_id = {n['id']: n for n in nodes}
    memo = {}
    for n in nodes:  # nodes 按依赖先后加进来，上游总在前面
        memo[n['id']] = 1 + max((memo[v['node']] for v in n['inputs'].values() if isinstance(v, dict) and v['node'] in by_id), default=0)
    return max(memo.values(), default=0)


def option_value(value, spec, bad):
    if 'enum' in spec:
        text = str(value).lower()
        if text not in spec['enum']:
            bad(f'{text} ' + ('登记为不支持' if text in spec.get('unsupported', []) else '不在能力表里'))
        return text
    if 'bool' in spec:
        if bool(value) not in spec['bool']:
            bad(f'{str(bool(value)).lower()} 不受支持')
        return bool(value)
    if 'int' in spec:
        lo, hi = spec['int']
        if not lo <= int(value) <= hi:
            bad(f'{value} 不在 [{lo}, {hi}]')
        return int(value)
    if 'elements' in spec:
        elements = list(value)
        el_spec = spec['elements']
        lo, hi = (int(el_spec[0]), int(el_spec[1])) if isinstance(el_spec, list) else (int(el_spec), int(el_spec))
        if not lo <= len(elements) <= hi:
            bad(f'色标有 {len(elements)} 个，只支持 {lo} 到 {hi} 个')
        out, prev_pos = [], 0.0
        for idx, e in enumerate(elements):
            pos = float(e.position)
            try:
                pos32 = _f32(pos)
            except OverflowError:
                bad(f'色标[{idx}] 位置超出单精度有限范围')
            if not math.isfinite(pos32) or pos < 0.0 or pos > 1.0 or pos < prev_pos:
                bad(f'色标[{idx}] 位置 {pos} 非法或未按非降序排列')
            col = [float(c) for c in e.color][:3]
            if len(col) != 3:
                bad(f'色标[{idx}] 颜色须为 3 分量')
            for ch in col:
                try:
                    c32 = _f32(ch)
                except OverflowError:
                    bad(f'色标[{idx}] 颜色超出单精度有限范围')
                if not math.isfinite(c32):
                    bad(f'色标[{idx}] 颜色含非有限数')
            prev_pos = pos
            out.append({'position': pos, 'color': col})
        return out
    bad('能力表的写法不认识')
