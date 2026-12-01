# 校准场景在 Blender 上的搭法（各场景目录里的 shot.blender.py 共用）：照 scene.json 的规格搭几何、材质、灯、相机和匀速运动。
# 物体默认是自发光材质；写了 material 的用原理化 BSDF（底色、粗糙度、金属度），受规格的 lights 照。灯是半径 0 的点光源，瓦数原样。
# 渲染设置、采样、编号都由帧源做（beiming/sources/blender/），这里只搭场景。搭法沿用一致性夹具 v4-blender.py，补了平面和匀速直线运动。
# 规格的 (x, y, z)（Y 向上）写成 Blender 的 (x, -z, y)；传感器竖直适配；世界 = R运动 · R静态，同 check.mjs 的 objectTransform。
import json
import math

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

C3 = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], float)


def mat4(rot, pos):
    m = np.eye(4)
    m[:3, :3] = rot
    m[:3, 3] = pos
    return Matrix(m.tolist())


def unit_axis(axis, where='axisDir'):
    if not isinstance(axis, (list, tuple)) or len(axis) != 3:
        raise ValueError(f'{where} 必须是 3 个有限数组成的非零向量')
    if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in axis):
        raise ValueError(f'{where} 必须是 3 个有限数组成的非零向量')
    a = np.array(axis, float)
    n = float(np.linalg.norm(a))
    if not (n > 1e-9):
        raise ValueError(f'{where} 不能为零向量（长度必须大于 1e-9）')
    return a / n


def check_material(mat, where='material'):
    if not isinstance(mat, dict):
        raise ValueError(f'{where} 必须是对象')
    if 'kind' in mat and mat['kind'] != 'standard':
        raise ValueError(f"{where}.kind 只能是 standard，给的是 {mat['kind']!r}")


def axis_angle(axis, angle):
    a = unit_axis(axis, 'rotation.axisDir')
    k = np.array([[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]])
    return np.eye(3) + math.sin(angle) * k + (1 - math.cos(angle)) * k @ k


def keyframes(idb, path, keys):
    """两个关键帧、线性插值、线性外推：任意时刻都是精确的匀速。keys 是 { 分量下标: (第 0 帧的值, 第 1 帧的值) }"""
    idb.animation_data_create()
    action = bpy.data.actions.new(idb.name)
    idb.animation_data.action = action
    for index, values in keys.items():
        curve = action.fcurve_ensure_for_datablock(idb, path, index=index)
        for frame, value in enumerate(values):
            curve.keyframe_points.insert(frame, value).interpolation = 'LINEAR'
        curve.extrapolation = 'LINEAR'


def mesh(o):
    bm = bmesh.new()
    shape = o['shape']
    if shape == 'box':
        bmesh.ops.create_cube(bm, size=1)
        bmesh.ops.scale(bm, vec=o['sizeM'], verts=bm.verts)
    elif shape == 'plane':  # 局部 XY 平面，法线 +Z
        x, y = (side / 2 for side in o['sizeM'])
        bm.faces.new([bm.verts.new(p) for p in ((-x, -y, 0), (x, -y, 0), (x, y, 0), (-x, y, 0))])
    elif shape == 'sphere':
        bmesh.ops.create_uvsphere(bm, u_segments=128, v_segments=64, radius=o['radiusM'])
        for face in bm.faces:
            face.smooth = True
    elif shape == 'cylinder':  # 轴沿局部 Y：bmesh 的圆锥轴沿 Z，绕 X 转 -90 度；侧面平滑、端面保持平面并锐边分界，与 three 一致
        bmesh.ops.create_cone(bm, cap_ends=True, segments=128, radius1=o['radiusM'], radius2=o['radiusM'], depth=o['heightM'])
        bmesh.ops.rotate(bm, verts=bm.verts, matrix=Matrix.Rotation(-math.pi / 2, 3, 'X'))
        for face in bm.faces:
            face.smooth = len(face.verts) == 4
        for edge in bm.edges:
            if any(not f.smooth for f in edge.link_faces):
                edge.smooth = False
    else:
        raise ValueError(f'不认识形体 {shape}')
    data = bpy.data.meshes.new(o['id'])
    bm.to_mesh(data)
    bm.free()
    return data


def build_scene(ctx, scene_path):
    with open(scene_path, encoding='utf8') as f:
        spec = json.load(f)
    scene = bpy.context.scene
    world = bpy.data.worlds.new('calib')
    world.use_nodes = True
    scene.world = world
    background = next(n for n in world.node_tree.nodes if n.type == 'BACKGROUND')
    background.inputs[0].default_value = (*spec['backgroundLinear'], 1)
    background.inputs[1].default_value = 1

    c = spec['camera']
    pos = np.array(c['positionM'], float)
    fwd = np.array(c['lookAtM'], float) - pos
    fwd /= np.linalg.norm(fwd)
    right = np.cross(fwd, c['upDir'])
    right /= np.linalg.norm(right)
    up = np.cross(right, fwd)
    lens = bpy.data.cameras.new('cam')
    lens.sensor_fit, lens.sensor_height = 'VERTICAL', 24
    lens.lens = 12 / math.tan(math.radians(c['yFovDeg']) / 2)
    lens.clip_start, lens.clip_end = c['nearM'], c['farM']
    cam = bpy.data.objects.new('cam', lens)
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam.matrix_world = mat4(C3 @ np.column_stack([right, up, -fwd]), C3 @ pos)

    for light in spec.get('lights', []):
        if light['kind'] != 'point':
            raise ValueError(f"不认识灯 {light['id']} 的种类")
        lamp = bpy.data.lights.new(light['id'], 'POINT')
        lamp.energy, lamp.color, lamp.shadow_soft_size = light['powerW'], light['colorLinear'], 0
        ob = bpy.data.objects.new(light['id'], lamp)
        scene.collection.objects.link(ob)
        ob.location = Vector(C3 @ np.array(light['positionM'], float))

    entities = []
    for o in spec['objects']:
        material = bpy.data.materials.new(o['id'])
        material.use_nodes = True
        tree = material.node_tree
        tree.nodes.clear()
        output = tree.nodes.new('ShaderNodeOutputMaterial')
        if 'material' in o:
            check_material(o['material'], f"物体 {o['id']} 的 material")
            shader = tree.nodes.new('ShaderNodeBsdfPrincipled')
            shader.inputs['Base Color'].default_value = (*o['material']['baseColorLinear'], 1)
            shader.inputs['Roughness'].default_value = o['material']['roughnessRatio']
            shader.inputs['Metallic'].default_value = o['material']['metallicRatio']
            shader.inputs['Emission Color'].default_value = (*o['emissionLinear'], 1)
            shader.inputs['Emission Strength'].default_value = 1
        else:
            shader = tree.nodes.new('ShaderNodeEmission')
            shader.inputs[0].default_value = (*o['emissionLinear'], 1)
            shader.inputs[1].default_value = 1
        tree.links.new(shader.outputs[0], output.inputs[0])
        data = mesh(o)
        data.materials.append(material)
        ob = bpy.data.objects.new(o['id'], data)
        scene.collection.objects.link(ob)

        rs = axis_angle(o['rotation']['axisDir'], o['rotation']['angleRad']) if 'rotation' in o else np.eye(3)
        p, motion = np.array(o['positionM'], float), o.get('motion')
        if motion and motion['kind'] == 'spin':  # 父空物体在枢轴上绕轴转，子物体带静态旋转
            pivot = np.array(motion['pivotM'], float)
            axis_u = unit_axis(motion['axisDir'], f"物体 {o['id']} 的 motion.axisDir")
            parent = bpy.data.objects.new(o['id'] + '-pivot', None)
            scene.collection.objects.link(parent)
            parent.location, parent.rotation_mode = Vector(C3 @ pivot), 'AXIS_ANGLE'
            parent.rotation_axis_angle = (0, *(C3 @ axis_u))
            keyframes(parent, 'rotation_axis_angle', {0: (0, motion['angularVelocityRadPerFrame'])})
            ob.parent = parent
            ob.matrix_parent_inverse = Matrix.Identity(4)
            ob.matrix_basis = mat4(C3 @ rs, C3 @ (p - pivot))
        elif motion and motion['kind'] == 'linear':
            ob.matrix_basis = mat4(C3 @ rs, C3 @ p)
            start, step = C3 @ p, C3 @ np.array(motion['velocityMPerFrame'], float)
            keyframes(ob, 'location', {i: (start[i], start[i] + step[i]) for i in range(3)})
        elif motion:
            raise ValueError(f"不认识运动 {motion['kind']}")
        else:
            ob.matrix_basis = mat4(C3 @ rs, C3 @ p)
        entities.append({'name': o['id'], 'class': 'part', 'objects': [ob]})
    return {'entities': entities}
