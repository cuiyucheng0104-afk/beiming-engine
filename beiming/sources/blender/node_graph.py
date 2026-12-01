"""把 Principled BSDF 上游的材质节点写成场景包的 graph（场景包契约 3.5「节点图」）。

不碰 bpy：节点、插口只按属性读（bl_idname、name、mute、inputs、outputs、links、internal_links、node_tree……），
测试用假对象驱动。哪些节点、选项、输出能写，只照核心的能力表 beiming/sources/core/node-caps.json。
"""
import json
import math
from pathlib import Path

CAPS_PATH = Path(__file__).resolve().parent.parent / 'core' / 'node-caps.json'

# Principled 的输入 → 契约里节点图能接的参数
PRINCIPLED = {'Base Color': 'baseColor', 'Metallic': 'metallic', 'Roughness': 'roughness', 'Normal': 'normal',
              'Emission Color': 'emissionColor', 'Emission Strength': 'emissionStrength'}

# 每种节点：Blender 的插口标识 → 契约里的输入名、输出名；选项：契约名 → 读法。名字的集合由测试对着能力表核
INPUTS = {
    'math': {'Value': 'a', 'Value_001': 'b', 'Value_002': 'c'},
    'map_range': {'Value': 'value', 'From Min': 'fromMin', 'From Max': 'fromMax', 'To Min': 'toMin', 'To Max': 'toMax'},
    'mix': {'Fac': 'fac', 'Color1': 'color1', 'Color2': 'color2'},
    'ambient_occlusion': {'Distance': 'distance'},
    'bevel': {'Radius': 'radius'},
    'mapping': {'Vector': 'vector', 'Location': 'location', 'Rotation': 'rotation', 'Scale': 'scale'},
    'noise_texture': {'Vector': 'vector', 'Scale': 'scale', 'Detail': 'detail', 'Roughness': 'roughness',
                      'Lacunarity': 'lacunarity', 'Distortion': 'distortion'},
    'texture_coordinate': {},
    'bump': {'Strength': 'strength', 'Distance': 'distance', 'Filter Width': 'filterWidth', 'Height': 'height'},
    'camera': {},
    'rgb_ramp': {'Fac': 'fac'},
    'vector_math': {'Vector': 'a', 'Vector_001': 'b'},
}
OUTPUTS = {
    'math': {'Value': 'value'}, 'map_range': {'Result': 'result'}, 'mix': {'Color': 'color'},
    'ambient_occlusion': {'AO': 'ao'}, 'bevel': {'Normal': 'normal'}, 'mapping': {'Vector': 'vector'},
    'noise_texture': {'Fac': 'fac'}, 'texture_coordinate': {'Object': 'object'}, 'bump': {'Normal': 'normal'},
    'camera': {'View Distance': 'viewDistance'}, 'rgb_ramp': {'Color': 'color'},
    'vector_math': {'Vector': 'vector', 'Value': 'value'},
}
OPTIONS = {
    'math': {'operation': lambda n: n.operation, 'clamp': lambda n: n.use_clamp},
    'map_range': {'dataType': lambda n: n.data_type, 'interpolation': lambda n: n.interpolation_type, 'clamp': lambda n: n.clamp},
    'mix': {'blend': lambda n: n.blend_type, 'clamp': lambda n: n.use_clamp},
    'ambient_occlusion': {'samples': lambda n: n.samples, 'inside': lambda n: n.inside, 'onlyLocal': lambda n: n.only_local},
    'bevel': {'samples': lambda n: n.samples},
    'mapping': {'vectorType': lambda n: n.vector_type},
    'noise_texture': {'dimensions': lambda n: n.noise_dimensions, 'noiseType': lambda n: n.noise_type,
                      'normalize': lambda n: n.normalize},
    'bump': {'invert': lambda n: n.invert},
    'rgb_ramp': {'interpolation': lambda n: n.color_ramp.interpolation, 'colorMode': lambda n: n.color_ramp.color_mode,
                 'elements': lambda n: n.color_ramp.elements},
    'vector_math': {'operation': lambda n: n.operation},
}
# 能力表里有、但核心只收常数的输入（核心 README「材质节点图」）
CONSTANT_ONLY = {('bump', 'Filter Width'): '核心的凹凸只收常数滤波宽度'}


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


SOCKET_TYPES = {'VALUE': 'float', 'RGBA': 'color', 'VECTOR': 'vector'}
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


def build_graph(material, shader, caps):
    """返回 (graph, params, uses_object)：graph 是 {nodes, outputs}，Principled 上没有接到节点的输入时是 None；
    params 是接了线、却经转接点、静音节点或节点组直通到常数的那几项参数；uses_object 表示图里用了物体坐标。
    超出能力表或规模上限、或写出的图会和 Cycles 渲得不一样时抛 GraphError。

    连线的来源记成 ('link', 连线, 核心看到的类型 tl, Blender 在这一处的类型 tc)。每经过一处插口（转接点、组接口、
    静音直通）都照 Cycles 做一次类型转换；核心只在最后的下游输入上从 tl 直接转一次，两者不等时插一个恒等的节点
    把中间的类型落实下来（见 hop）。"""
    by_blender = {e.get('blender'): (t, e) for t, e in caps['nodes'].items()}
    limits = caps['limits']
    nodes, ids, active, walking, synthetic = [], {}, set(), set(), {}
    state = {'object': False}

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
        """导出器补的节点（坐标轴、类型转换、常数法线），同一个来源只补一次"""
        if key not in synthetic:
            record, output = make()
            add(record)
            synthetic[key] = {'node': record['id'], 'output': output}
        return synthetic[key]

    def materialize(r, to):
        """把连线落实成 to 类型的一个恒等节点的输出，核心之后的转换就从 to 起算"""
        link = r[1]
        base = f'{link["node"]}.{link["output"]}'
        if to == 'float':
            make = lambda: ({'id': f'{base}#float', 'type': 'math', 'operation': 'add', 'clamp': False,
                             'inputs': {'a': link, 'b': 0.0, 'c': 0.0}}, 'value')
        elif to == 'vector':
            make = lambda: ({'id': f'{base}#vector', 'type': 'vector_math', 'operation': 'multiply',
                             'inputs': {'a': link, 'b': [1.0, 1.0, 1.0]}}, 'vector')
        else:
            make = lambda: ({'id': f'{base}#color', 'type': 'mix', 'blend': 'mix', 'clamp': False,
                             'inputs': {'fac': 0.0, 'color1': link, 'color2': [0.0, 0.0, 0.0]}}, 'color')
        return ('link', synth((base, to), make), to, to)

    def hop(r, to):
        """来源 r 经过一处 to 类型的插口"""
        if r is DANGLING:
            return r
        if r[0] == 'const':
            return ('const', convert(r[1], r[2], to), to)
        _, link, tl, tc = r
        if to == tc:
            return r
        if to == 'float':
            # 颜色与向量换成浮点的规则不同：Blender 在这里从 tc 换，核心在下游从 tl 换
            if tl not in ('float', tc):
                r = materialize(r, tc)
        elif tc == 'float' and tl != 'float':
            # 先换成浮点再换回来，值已经不是原来的颜色或向量：把那个浮点落实下来
            r = materialize(r, 'float')
        return ('link', r[1], r[2], to)

    def source(socket, path, keep=False):
        """输入插口的来源，已换成这个插口的类型。没接线时取这个插口的常数；keep 时（转接点、静音直通的那个输入）
        交回 DANGLING，由下游第一个真正的输入当作自己没接线（Blender 展开节点树时删掉这条悬空的连线）"""
        if not socket.is_linked:
            return DANGLING if keep else ('const', _constant(socket), socket_type(socket, path))
        links = list(socket.links)
        if len(links) != 1 or not links[0].is_valid or links[0].is_muted:
            fail('unsupported', f'{socket.name} 的连线无效或被静音', node_id(path, socket.node))
        r = hop(output(links[0].from_node, links[0].from_socket, path), socket_type(socket, path))
        if r is DANGLING and not keep:
            return ('const', _constant(socket), socket_type(socket, path))
        return r

    def output(node, socket, path):
        kind = node.bl_idname
        if kind == 'NodeReroute' or kind == 'NodeGroupInput' or node.mute or kind == 'ShaderNodeGroup':
            key = (path, node.name, socket.identifier)
            if key in walking:
                fail('unsupported', '连线成环', node_id(path, node))
            walking.add(key)
            r = hop(structural(node, socket, path), socket_type(socket, path))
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
        t = entry['outputs'][name]['type']
        link = {'node': ids[key], 'output': name}
        if ntype == 'texture_coordinate':
            # 场景包的网格是换成 Y 朝上之后的坐标（北冥 (x, y, z) = Blender (x, z, -y)），核心的物体坐标跟着它；
            # 绕 X 转 90 度把轴换回 Blender 的物体空间。网格不带缩放（导出器给用物体坐标的网格不预乘缩放）
            link = synth((key, 'axes'), lambda: ({'id': f'{where}#blender-axes', 'type': 'mapping', 'vectorType': 'point',
                                                  'inputs': {'vector': link, 'location': [0.0, 0.0, 0.0],
                                                             'rotation': [math.pi / 2, 0.0, 0.0], 'scale': [1.0, 1.0, 1.0]}},
                                                 'vector'))
        return ('link', link, t, t)

    def kind_of(node, where):
        hit = by_blender.get(node.bl_idname)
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
        inputs = {}
        mapping = INPUTS[ntype]
        for socket in node.inputs:
            name = mapping.get(socket.identifier)
            only = CONSTANT_ONLY.get((ntype, socket.identifier))
            if socket.is_linked and (name is None or only):
                # 能力表外的输入没接线时不影响已支持的输出，接了线就写不出
                fail('unsupported', f'{socket.name} 接了线，{only or "能力表里没有这个输入"}', where)
            if name is None:
                continue
            if ntype == 'noise_texture' and name == 'vector' and not socket.is_linked:
                fail('unsupported', '向量输入没接线时 Blender 取生成坐标，契约写不出', where)
            got = hop(source(socket, path), entry['inputs'][name])
            inputs[name] = got[1]
        missing = set(entry['inputs']) - set(inputs)
        if missing:
            fail('unsupported', f'缺少输入 {sorted(missing)}', where)
        record['inputs'] = {k: inputs[k] for k in entry['inputs']}
        add(record)
        ids[(path, node.name)] = where

    graph_outputs, params = {}, {}
    for socket in shader.inputs:
        if not socket.is_linked or not getattr(socket, 'enabled', True):
            continue
        key = PRINCIPLED.get(socket.identifier)
        if key is None:
            fail('unsupported', f'Principled 的 {socket.identifier} 接了线，契约没有这个参数')
        if caps['outputs'][key]['status'] != 'supported':
            fail('unsupported', f'{key} 不能接节点：{caps["outputs"][key].get("reason", "")}')
        got = source(socket, (), keep=True)
        if got is DANGLING:
            continue  # 悬空的直通：等于没接线，取 params 里插口自己的值，法线取着色法线
        got = hop(got, caps['outputs'][key]['type'])
        if got[0] == 'link':
            graph_outputs[key] = got[1]
        elif key == 'normal':
            # 经节点组等直通到常数的法线：Cycles 照这个常数算，用一个恒等节点写出来
            value = got[1]
            graph_outputs[key] = synth(('normal',), lambda: ({'id': 'Principled Normal#constant', 'type': 'vector_math',
                                                              'operation': 'multiply', 'inputs': {'a': value, 'b': [1.0, 1.0, 1.0]}},
                                                             'vector'))
        else:
            params[key] = got[1]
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
        if len(elements) != spec['elements']:
            bad(f'色标有 {len(elements)} 个，只支持 {spec["elements"]} 个')
        return [{'position': float(e.position), 'color': [float(c) for c in e.color][:3]} for e in elements]
    bad('能力表的写法不认识')
