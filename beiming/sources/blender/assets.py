# Blender 帧源的资产：把一个资产文件载进当前场景，交回它的零件。worker.py 在固定装载的第 1 步、ctx.assets.load 里调。
# 认四种文件，按扩展名分：
#   .json  合成硬表面几何的说明（格式 kit-spec/0.1 或 0.2，内置演示资产 asset:rtx-card@1 就是一份，见同目录 rtx-card.json）：
#          长度米，北冥坐标（右手系，Y 向上），颜色线性光；每个零件搭成一个网格物体，带材质；说明里的灯和环境光一起搭进场景。
#          0.2 比 0.1 多四种形状：lathe 车削件、tube 管线、prism 棱柱、sphere 球。写法的校验和渲染前的几何审计在同目录 kit.mjs。
#   .glb   glTF 二进制，用 Blender 自带的导入器（glTF 自己是米、Y 向上，导入器换成 Blender 的 Z 向上）。
#   .stl   用 Blender 自带的导入器，坐标原样当 Blender 的坐标（Z 向上），单位当米。
#   .blend 把文件里的全部物体追加进来（不是链接），相机不要。
# 零件：说明里的每一项；导入的文件里每个网格物体一个。零件的物体改名叫 <别名>.<零件名>，零件名只留字母、数字、下划线，重名的加 _2、_3。
# 相机不进场景：取哪台相机归固定装载脚本定。
import json
import math
import os
import re

import bmesh
import bpy
from mathutils import Matrix, Vector

# 北冥的 (x, y, z) → Blender 的 (x, -z, y)
TO_BLENDER = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))
RENDERABLE = ('MESH', 'CURVE', 'SURFACE', 'META', 'FONT', 'CURVES', 'POINTCLOUD', 'VOLUME')


def to_blender(p):
    return Vector((p[0], -p[2], p[1]))


def _material(name, spec):
    m = bpy.data.materials.new(name)
    if not m.node_tree:
        m.use_nodes = True
    bsdf = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Base Color'].default_value = (*spec['base'], 1.0)
    bsdf.inputs['Metallic'].default_value = spec['metallic']
    bsdf.inputs['Roughness'].default_value = spec['roughness']
    if 'emission' in spec:
        bsdf.inputs['Emission Color'].default_value = (*spec['emission'], 1.0)
        bsdf.inputs['Emission Strength'].default_value = spec['strength']
    return m


def _box(bm, item):
    size, at = item['size'], item['at']
    rep = item.get('repeat', {'count': 1, 'step': [0, 0, 0]})
    for k in range(rep['count']):
        c = [at[i] + k * rep['step'][i] for i in range(3)]
        verts = bmesh.ops.create_cube(bm, size=1.0, matrix=Matrix.Translation(c) @ Matrix.Diagonal((*size, 1.0)))['verts']
        if item.get('bevel'):
            edges = list({e for v in verts for e in v.link_edges})
            bmesh.ops.bevel(bm, geom=edges, offset=item['bevel'], offset_type='OFFSET', segments=2, profile=0.5, affect='EDGES', clamp_overlap=True)


def _cylinder(bm, item):
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=48, radius1=item['radius'], radius2=item['radius'],
                          depth=item['depth'], matrix=Matrix.Translation(item['at']))


def _ring(bm, item):
    """绕 Z 轴的方截面圆环：截面的四条边绕轴扫一圈，首尾焊上"""
    r0, r1, h = item['inner'], item['outer'], item['depth'] / 2.0
    cx, cy, cz = item['at']
    loop = [bm.verts.new((cx + x, cy, cz + z)) for x, z in ((r0, -h), (r1, -h), (r1, h), (r0, h))]
    edges = [bm.edges.new((loop[i], loop[(i + 1) % 4])) for i in range(4)]
    bmesh.ops.spin(bm, geom=loop + edges, cent=item['at'], axis=(0, 0, 1), angle=2 * math.pi, steps=64, use_merge=True)


def _blades(bm, item):
    """风扇叶：count 片薄板绕 Z 轴均布，每片绕自己的长轴转 pitchDeg 度"""
    r0, r1 = item['inner'], item['outer']
    for k in range(item['count']):
        m = (Matrix.Translation(item['at']) @ Matrix.Rotation(2 * math.pi * k / item['count'], 4, 'Z') @ Matrix.Translation(((r0 + r1) / 2, 0, 0))
             @ Matrix.Rotation(math.radians(item['pitchDeg']), 4, 'X') @ Matrix.Diagonal((r1 - r0, item['width'], item['thickness'], 1.0)))
        bmesh.ops.create_cube(bm, size=1.0, matrix=m)


def _frame(axis):
    """从轴向量定一组正交基 (u, v, a)：u = Y × a，v = a × u；a 平行 Y 时式子里的 Y 换成 −Z（a 是 +Y 时 u 是 +X、v 是 −Z）。kit.mjs 的 frameOf 是同一个算法"""
    a = Vector(axis).normalized()
    u = (Vector((0, 0, -1)) if abs(a.y) > 0.999 else Vector((0, 1, 0))).cross(a).normalized()
    return u, a.cross(u), a


def _lathe(bm, item):
    """车削件：剖面 [[沿轴的位置, 半径], ...] 绕过 at、方向 axis 的轴转一圈；两头不在轴上的各补一个轴上的点，封成平底"""
    at = Vector(item['at'])
    u, _, a = _frame(item.get('axis', (0, 0, 1)))
    pts = [tuple(p) for p in item['profile']]
    if pts[0][1] > 0:
        pts.insert(0, (pts[0][0], 0.0))
    if pts[-1][1] > 0:
        pts.append((pts[-1][0], 0.0))
    old = set(bm.verts)
    loop = [bm.verts.new(at + a * s + u * r) for s, r in pts]
    edges = [bm.edges.new((loop[i], loop[i + 1])) for i in range(len(loop) - 1)]
    bmesh.ops.spin(bm, geom=loop + edges, cent=at, axis=a, angle=2 * math.pi, steps=48, use_merge=True)
    # 轴上的点转一圈还在原地：并成一个，边上的四边面跟着收成三角面
    bmesh.ops.remove_doubles(bm, verts=[v for v in bm.verts if v not in old], dist=1e-6)


def _fillet(points, bend):
    """折线的拐角换成半径 bend 的圆弧，切点最远到相邻线段的一半；重合的点只留一个。kit.mjs 的 filletPath 是同一个算法"""
    pts = [Vector(p) for p in points]
    out = [pts[0]]
    if bend > 0:
        for i in range(1, len(pts) - 1):
            e1, e2 = pts[i] - pts[i - 1], pts[i + 1] - pts[i]
            d1, d2 = e1.normalized(), e2.normalized()
            theta = math.acos(max(-1.0, min(1.0, d1.dot(d2))))
            if theta < 1e-6:
                out.append(pts[i])
                continue
            t = min(bend * math.tan(theta / 2), e1.length / 2, e2.length / 2)
            r = t / math.tan(theta / 2)
            n = (d2 - d1 * d1.dot(d2)).normalized()
            c = pts[i] - d1 * t + n * r
            k = max(2, math.ceil(theta / (math.pi / 12)))
            out.extend(c - n * (r * math.cos(theta * j / k)) + d1 * (r * math.sin(theta * j / k)) for j in range(k + 1))
        out.append(pts[-1])
    else:
        out.extend(pts[1:])
    return [p for i, p in enumerate(out) if i == 0 or (p - out[i - 1]).length > 1e-9]


def _tube(bm, item):
    """管线：圆截面沿折线扫过去，两头平口。头一圈垂直于第一段，以后每一圈都是上一圈顺着线段方向投到拐点的角平分面上，所以每段是正圆柱，拐点对拼不扭"""
    path, r, n = _fillet(item['points'], item.get('bend', 0)), item['radius'], 24
    dirs = [(path[i + 1] - path[i]).normalized() for i in range(len(path) - 1)]
    u, v, _ = _frame(dirs[0])
    ring = [path[0] + (u * math.cos(2 * math.pi * k / n) + v * math.sin(2 * math.pi * k / n)) * r for k in range(n)]
    rings = [ring]
    for i in range(1, len(path)):
        d = dirs[i - 1]
        normal = d if i == len(path) - 1 else (d + dirs[i]).normalized()
        ring = [p + d * ((path[i] - p).dot(normal) / d.dot(normal)) for p in ring]
        rings.append(ring)
    verts = [[bm.verts.new(p) for p in ring] for ring in rings]
    for lo, hi in zip(verts, verts[1:]):
        for k in range(n):
            bm.faces.new((lo[k], lo[(k + 1) % n], hi[(k + 1) % n], hi[k]))
    bm.faces.new(verts[0])
    bm.faces.new(verts[-1])


def _prism(bm, item):
    """棱柱：垂直于 axis 的平面里的多边形 [[u, v], ...]，沿 axis 两边各拉出 depth 的一半"""
    at, h = Vector(item['at']), item['depth'] / 2.0
    u, v, a = _frame(item.get('axis', (0, 0, 1)))
    lo = [bm.verts.new(at + u * x + v * y - a * h) for x, y in item['polygon']]
    hi = [bm.verts.new(at + u * x + v * y + a * h) for x, y in item['polygon']]
    bm.faces.new(lo)
    bm.faces.new(hi)
    for k in range(len(lo)):
        bm.faces.new((lo[k], lo[(k + 1) % len(lo)], hi[(k + 1) % len(lo)], hi[k]))


def _sphere(bm, item):
    bmesh.ops.create_uvsphere(bm, u_segments=48, v_segments=24, radius=item['radius'], matrix=Matrix.Translation(item['at']))


SHAPES = {'box': _box, 'cylinder': _cylinder, 'ring': _ring, 'blades': _blades}
# kit-spec/0.2 加的形状：面的朝向搭完统一理一遍；带曲面的三种按平滑着色出，棱（两面夹角超过 30 度）保持锐利
SHAPES_02 = {'lathe': _lathe, 'tube': _tube, 'prism': _prism, 'sphere': _sphere}
SMOOTH = ('lathe', 'tube', 'sphere')


def _settle_order(bm):
    """把顶点和面排成只由几何决定的次序：顶点按坐标的字典序排，面按各顶点的坐标排（坐标一样再比顶点环和材质下标），
    五条边以上的面从坐标最小的顶点起头。
    倒角、带焊接的旋转、合并面这些 bmesh 操作删建元素的先后跟着内存地址走，腾出的位置又被后来的元素占上：
    同一份说明在一个常驻进程里搭第二遍，顶点和面的先后、多边形面起头的顶点可以和第一遍不同（坐标、面的集合都一样）。
    Cycles 的采样跟着面的次序和三角剖分走，不排的话同一帧的颜色层就不逐位相同。
    三角面和四边面不换起头：四边面换起头会换对角线，量到会变的只有合并出来的多边形面。
    shortcut: 坐标完全重合的顶点之间不分先后（还跟着搭的次序走），棱不排（渲染不读）；有清单在同一点放两个顶点并且量到画面跟着变时，把相邻面的坐标并进顶点的排序键"""
    def at(v):
        return tuple(v.co)

    for face in list(bm.faces):
        ring = list(face.verts)
        first = min(range(len(ring)), key=lambda i: at(ring[i]))
        if first and len(ring) > 4:
            material, smooth = face.material_index, face.smooth
            bm.faces.remove(face)
            face = bm.faces.new(ring[first:] + ring[:first])
            face.material_index, face.smooth = material, smooth
    for seq, key in ((bm.verts, at), (bm.faces, lambda f: (sorted(at(v) for v in f.verts), [at(v) for v in f.verts], f.material_index))):
        for i, elem in enumerate(sorted(seq, key=key)):
            elem.index = i
        seq.sort()


def _kit(path, alias, scene):
    """照 kit-spec 的说明搭：每个零件一个网格物体（几何先在北冥坐标里搭，再整体换到 Blender 坐标），加灯和环境光"""
    with open(path, encoding='utf-8') as f:
        spec = json.load(f)
    if spec.get('format') not in ('kit-spec/0.1', 'kit-spec/0.2'):
        raise ValueError('资产说明 %s 的 format 不是 kit-spec/0.1 或 kit-spec/0.2' % os.path.basename(path))
    shapes = SHAPES if spec['format'] == 'kit-spec/0.1' else {**SHAPES, **SHAPES_02}
    mats = {name: _material('%s.%s' % (alias, name), m) for name, m in spec['materials'].items()}
    parts = {}
    for part, items in spec['parts'].items():
        bm = bmesh.new()
        used = []
        smooth = False
        for item in items:
            if item['shape'] not in shapes:
                raise ValueError('资产说明 %s 的零件 %s 用了 %s 里没有的形状 %s' % (os.path.basename(path), part, spec['format'], item['shape']))
            before = set(bm.faces)
            shapes[item['shape']](bm, item)
            if item['material'] not in used:
                used.append(item['material'])
            fresh = [face for face in bm.faces if face not in before]
            for face in fresh:
                face.material_index = used.index(item['material'])
            if item['shape'] in SHAPES_02:
                bmesh.ops.recalc_face_normals(bm, faces=fresh)
            if item['shape'] in SMOOTH:
                smooth = True
                for face in fresh:
                    face.smooth = True
        bmesh.ops.transform(bm, matrix=TO_BLENDER, verts=bm.verts)
        _settle_order(bm)
        bm.normal_update()
        mesh = bpy.data.meshes.new('%s.%s' % (alias, part))
        bm.to_mesh(mesh)
        bm.free()
        if smooth:
            mesh.set_sharp_from_angle(angle=math.radians(30))
        for name in used:
            mesh.materials.append(mats[name])
        obj = bpy.data.objects.new('%s.%s' % (alias, part), mesh)
        scene.collection.objects.link(obj)
        parts[part] = obj
    for light in spec.get('lights', []):
        data = bpy.data.lights.new('%s.%s' % (alias, light['name']), 'AREA')
        data.size, data.energy, data.color = light['size'], light['watts'], light['color']
        obj = bpy.data.objects.new('%s.light.%s' % (alias, light['name']), data)
        obj.location = to_blender(light['at'])
        obj.rotation_mode = 'QUATERNION'
        obj.rotation_quaternion = (to_blender(light['aim']) - obj.location).to_track_quat('-Z', 'Y')
        scene.collection.objects.link(obj)
    env = spec.get('environment')
    if env and scene.world is None:
        # 环境光只照明，不进相机：背景照样透明
        world = bpy.data.worlds.new('%s.environment' % alias)
        if not world.node_tree:
            world.use_nodes = True
        bg = next(n for n in world.node_tree.nodes if n.type == 'BACKGROUND')
        bg.inputs['Color'].default_value = (*env['color'], 1.0)
        bg.inputs['Strength'].default_value = env['strength']
        world.cycles_visibility.camera = False
        scene.world = world
    return parts


def _imported(path, kind, scene):
    """用 Blender 自带的导入器或追加，交回新进场景的物体"""
    before = set(bpy.data.objects)
    if kind == 'glb':
        bpy.ops.import_scene.gltf(filepath=path)
    elif kind == 'stl':
        bpy.ops.wm.stl_import(filepath=path)
    else:
        with bpy.data.libraries.load(path, link=False) as (src, dst):
            dst.objects = list(src.objects)
        for obj in dst.objects:
            if obj is not None and obj.type != 'CAMERA' and obj.name not in scene.collection.all_objects:
                scene.collection.objects.link(obj)
    new = [o for o in bpy.data.objects if o not in before]
    for cam in [o for o in new if o.type == 'CAMERA']:
        bpy.data.objects.remove(cam)
    return [o for o in bpy.data.objects if o not in before]


class LoadedParts(dict):
    """载入资产交回的零件映射（只含可渲物体），附加 .armatures 暴露骨架映射 { 骨架名: Armature 物体 }。"""

    def __init__(self, parts=(), armatures=None):
        super().__init__(parts)
        self.armatures = dict(armatures or {})


def _unique_name(raw, used, fallback):
    base = re.sub(r'[^A-Za-z0-9_]', '_', raw) or fallback
    name, n = base, 1
    while name in used:
        n += 1
        name = '%s_%d' % (base, n)
    return name


def _is_gltf_helper(obj):
    colls = getattr(obj, 'users_collection', ())
    return bool(colls) and all(c.name == 'glTF_not_exported' or c.name.startswith('glTF_not_exported.') for c in colls)


def load(path, kind, alias, scene):
    """载入一个资产，交回 { 零件名: 物体 }（附 .armatures = { 骨架名: Armature 物体 }）。
    零件名只有字母、数字、下划线；零件的物体改名叫 <别名>.<零件名>，骨架改名叫 <别名>.armature.<骨架名>。"""
    if kind == 'kit':
        return LoadedParts(_kit(path, alias, scene))
    imported = _imported(path, kind, scene)
    parts = {}
    for obj in sorted((o for o in imported if o.type in RENDERABLE and not _is_gltf_helper(o)), key=lambda o: o.name.encode('utf-8')):
        name = _unique_name(obj.name, parts, 'part')
        obj.name = '%s.%s' % (alias, name)
        parts[name] = obj
    armatures = {}
    for obj in sorted((o for o in imported if o.type == 'ARMATURE'), key=lambda o: o.name.encode('utf-8')):
        name = _unique_name(obj.name, armatures, 'armature')
        obj.name = '%s.armature.%s' % (alias, name)
        armatures[name] = obj
    if not parts:
        raise ValueError('资产 %s 里没有可渲的物体' % os.path.basename(path))
    return LoadedParts(parts, armatures)


def load_rigged(path, kind, alias, scene):
    """载入带骨骼资产，返回 {'parts': {...}, 'armatures': {...}}。"""
    loaded = load(path, kind, alias, scene)
    return {'parts': dict(loaded), 'armatures': dict(loaded.armatures)}
