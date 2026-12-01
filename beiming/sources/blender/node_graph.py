"""把 Principled BSDF 上游的材质节点写成场景包的 graph（场景包契约 3.5「节点图」）。

不碰 bpy：节点、插口只按属性读（bl_idname、name、mute、inputs、outputs、links、internal_links、node_tree……），
测试用假对象驱动。哪些节点、选项、输出能写，只照核心的能力表 beiming/sources/core/node-caps.json。
"""
import json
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
    return [float(x) for x in v] if hasattr(v, '__len__') and not isinstance(v, str) else v


def _as_input(value, kind, fail):
    """常数照 Cycles 连线时的转换写成契约的常数：浮点写一个数，颜色和向量写三个数"""
    if isinstance(value, list):
        if kind == 'float':
            fail('unsupported', f'输入是浮点，常数却是 {len(value)} 个分量')
        return value[:3]
    return float(value) if kind == 'float' else [float(value)] * 3


def build_graph(material, shader, caps):
    """返回 (graph, params, uses_object)：graph 是 {nodes, outputs}，Principled 上没有接到节点的输入时是 None；
    params 是接了线、却经转接点、静音节点或节点组直通到常数的那几项参数；uses_object 表示图里用了物体坐标。
    超出能力表或规模上限时抛 GraphError。"""
    by_blender = {e.get('blender'): (t, e) for t, e in caps['nodes'].items()}
    limits = caps['limits']
    nodes, ids, active = [], {}, set()
    state = {'object': False}

    def fail(kind, message, where=None):
        code = 'contract.unknown-node' if kind == 'unknown' else 'contract.unsupported-input'
        raise GraphError(code, f'材质 {material}' + (f' 的节点 {where}' if where else '') + f'：{message}')

    def node_id(path, node):
        return '/'.join([*(g.name for g in path), node.name])

    def source(socket, path):
        """输入插口的来源：('const', 值) 或 ('link', 连线)"""
        if not socket.is_linked:
            return ('const', _constant(socket))
        links = list(socket.links)
        if len(links) != 1 or not links[0].is_valid or links[0].is_muted:
            fail('unsupported', f'{socket.name} 的连线无效或被静音', node_id(path, socket.node))
        return output(links[0].from_node, links[0].from_socket, path)

    def output(node, socket, path):
        kind = node.bl_idname
        if kind == 'NodeReroute':
            return source(node.inputs[0], path)
        if kind == 'NodeGroupInput':
            if not path:
                fail('unsupported', '节点组的输入出现在组外', node_id(path, node))
            return source(_by_id(path[-1].inputs, socket.identifier), path[:-1])
        if node.mute:
            # Blender 的静音直通：输出取 internal_links 里对着它的那个输入，没有对应的输入就写不出
            through = [l for l in node.internal_links if l.to_socket.identifier == socket.identifier]
            if not through:
                fail('unsupported', f'静音节点的 {socket.name} 输出没有直通的输入', node_id(path, node))
            return source(through[0].from_socket, path)
        if kind == 'ShaderNodeGroup':
            if node.node_tree is None:
                fail('unsupported', '节点组没有节点树', node_id(path, node))
            if node in path:
                fail('unsupported', '节点组嵌套成环', node_id(path, node))
            outs = [n for n in node.node_tree.nodes if n.bl_idname == 'NodeGroupOutput' and n.is_active_output]
            if len(outs) != 1:
                fail('unsupported', '节点组缺少唯一的活动组输出', node_id(path, node))
            return source(_by_id(outs[0].inputs, socket.identifier), (*path, node))
        return real(node, socket, path)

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
        return ('link', {'node': ids[key], 'output': name})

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
            got = source(socket, path)
            if got[0] == 'const':
                inputs[name] = _as_input(got[1], entry['inputs'][name], lambda k, m: fail(k, f'{socket.name}：{m}', where))
            else:
                inputs[name] = got[1]
        missing = set(entry['inputs']) - set(inputs)
        if missing:
            fail('unsupported', f'缺少输入 {sorted(missing)}', where)
        record['inputs'] = {k: inputs[k] for k in entry['inputs']}
        if len(nodes) + 1 > limits['nodes']:
            fail('unsupported', f'节点图超过 {limits["nodes"]} 个节点')
        if where in ids.values():
            fail('unsupported', '展开节点组后节点名重复', where)
        ids[(path, node.name)] = where
        nodes.append(record)

    graph_outputs, params = {}, {}
    for socket in shader.inputs:
        if not socket.is_linked or not getattr(socket, 'enabled', True):
            continue
        key = PRINCIPLED.get(socket.identifier)
        if key is None:
            fail('unsupported', f'Principled 的 {socket.identifier} 接了线，契约没有这个参数')
        if caps['outputs'][key]['status'] != 'supported':
            fail('unsupported', f'{key} 不能接节点：{caps["outputs"][key].get("reason", "")}')
        got = source(socket, ())
        if got[0] == 'const':
            # 经转接点、静音节点或节点组直通到常数：照常数写进 params；法线没有常数的写法，等于没接
            if key != 'normal':
                params[key] = _as_input(got[1], caps['outputs'][key]['type'], lambda k, m: fail(k, f'{key}：{m}'))
        else:
            graph_outputs[key] = got[1]
    if not graph_outputs:
        return None, params, False
    return {'nodes': nodes, 'outputs': graph_outputs}, params, state['object']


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
