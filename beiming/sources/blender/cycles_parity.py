"""节点图导出的实渲对照：同一个场景用 Cycles 渲一张，导出场景包再用核心渲一张，比物体表面的漫反射颜色与法线。

在 Blender 里跑：blender -b --factory-startup --python cycles_parity.py -- <配置 JSON>
配置：{"core": 核心渲染程序, "presets": 预设目录, "out": 工作目录, "cases": [要跑的情形名，省略时全跑]}
每个情形一个场景：Cycles 出漫反射颜色、降噪法线、物体编号三个通道；核心出 diffuseColor、denoiseNormal、objectId。
两边都取「编号是 1、上下左右一圈也都是 1」的像素，比均值与逐像素的差。导出报错时记下错误码与信息，不渲核心。
结果一行 JSON 打在 stdout，前缀 PARITY。
"""
import contextlib
import importlib.util
import json
import math
import os
import shutil
import subprocess
import sys
from pathlib import Path

import bpy
import numpy as np

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location('beiming_parity_export_pack', HERE / 'export_pack.py')
EXPORT = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(EXPORT)
SIZE = 96
SPP = 64


def fresh():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = SPP
    scene.cycles.use_denoising = False
    # 统一物理对拍滤波口径：Cycles 默认 Blackman-Harris 1.5 px 会平滑 96x96 凹凸高频（导致约 8.4% 偏转斜率差），
    # 显式设为 BOX 1.0 px、blur_glossy = 0.0 与核心默认口径一致
    scene.cycles.pixel_filter_type = 'BOX'
    scene.cycles.filter_width = 1.0
    scene.cycles.blur_glossy = 0.0
    scene.render.resolution_x = scene.render.resolution_y = SIZE
    scene.render.resolution_percentage = 100
    world = bpy.data.worlds.new('world')
    world.use_nodes = True
    scene.world = world
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    scene.collection.objects.link(cam)
    cam.location = (0, -6, 0)
    cam.rotation_euler = (math.pi / 2, 0, 0)
    scene.camera = cam
    lamp = bpy.data.objects.new('lamp', bpy.data.lights.new('lamp', 'POINT'))
    scene.collection.objects.link(lamp)
    lamp.location = (2, -4, 3)
    return scene


def material(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    t = m.node_tree
    return m, t, next(n for n in t.nodes if n.type == 'BSDF_PRINCIPLED')


def cube(scene, m, location=(0, 0, 0), rotation=(0, 0, 0), scale=(1, 1, 1), unit=False, name='body'):
    """unit：网格挪到 [0, 1]³，物体坐标直接当颜色看"""
    mesh = bpy.data.meshes.new(name)
    v = [(x, y, z) for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)]
    if unit:
        v = [((x + 1) / 2, (y + 1) / 2, (z + 1) / 2) for x, y, z in v]
    faces = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    mesh.from_pydata(v, [], faces)
    mesh.materials.append(m)
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    obj.location, obj.rotation_euler, obj.scale = location, rotation, scale
    obj.pass_index = 1
    return obj


def ramp(t, a=(1, 0, 0, 1), b=(0, 0, 1, 1)):
    r = t.nodes.new('ShaderNodeValToRGB')
    r.color_ramp.elements[0].color, r.color_ramp.elements[1].color = a, b
    return r


def object_coords(t):
    return t.nodes.new('ShaderNodeTexCoord').outputs['Object']


def float_group(name):
    """一个浮点接口的节点组：输入直通到输出"""
    g = bpy.data.node_groups.new(name, 'ShaderNodeTree')
    g.interface.new_socket('In', in_out='INPUT', socket_type='NodeSocketFloat')
    g.interface.new_socket('Out', in_out='OUTPUT', socket_type='NodeSocketFloat')
    gi, go = g.nodes.new('NodeGroupInput'), g.nodes.new('NodeGroupOutput')
    g.links.new(gi.outputs[0], go.inputs[0])
    return g


def red_blue(t):
    """沿物体坐标变化的红到蓝：浮点接口两头的颜色差得很远"""
    r = ramp(t)
    sep = t.nodes.new('ShaderNodeVectorMath')
    sep.operation = 'LENGTH'
    t.links.new(object_coords(t), sep.inputs[0])
    t.links.new(sep.outputs['Value'], r.inputs['Fac'])
    return r


def case_cal(scene):
    m, t, b = material('cal')
    b.inputs['Base Color'].default_value = (0.6, 0.3, 0.15, 1)
    cube(scene, m, rotation=(0.4, 0.3, 0.9))


def case_a1(scene):
    m, t, b = material('a1')
    t.links.new(object_coords(t), b.inputs['Base Color'])
    cube(scene, m, location=(0.3, 0.2, -0.1), rotation=(0.4, 0.3, 0.9), scale=(1.6, 0.8, 1.2), unit=True)


def case_a2(scene):
    m, t, b = material('a2')
    t.links.new(object_coords(t), b.inputs['Base Color'])
    parent = bpy.data.objects.new('rig', None)
    scene.collection.objects.link(parent)
    parent.scale, parent.rotation_euler, parent.location = (1.5, 0.7, 1.0), (0.2, 0.5, 0.1), (-0.4, 0, -0.5)
    child = cube(scene, m, rotation=(0.1, 0.6, 0.3), scale=(1, 1.3, 1), unit=True)
    child.parent = parent


def case_b(scene):
    m, t, b = material('b')
    mp = t.nodes.new('ShaderNodeMapping')
    mp.inputs['Scale'].default_value = (3, 3, 3)
    mp.inputs['Rotation'].default_value = (0, 0, 0.5)
    nz = t.nodes.new('ShaderNodeTexNoise')
    nz.inputs['Scale'].default_value = 2
    r = ramp(t)
    t.links.new(object_coords(t), mp.inputs['Vector'])
    t.links.new(mp.outputs['Vector'], nz.inputs['Vector'])
    t.links.new(nz.outputs['Fac'], r.inputs['Fac'])
    t.links.new(r.outputs['Color'], b.inputs['Base Color'])
    cube(scene, m, rotation=(0.4, 0.3, 0.9), scale=(1.6, 0.8, 1.2))


def case_c(scene, scale=(1.6, 0.8, 1.2), name='c'):
    m, t, b = material(name)
    nz = t.nodes.new('ShaderNodeTexNoise')
    nz.inputs['Scale'].default_value = 3
    bump = t.nodes.new('ShaderNodeBump')
    bump.inputs['Strength'].default_value = 1
    bump.inputs['Distance'].default_value = 0.3
    t.links.new(object_coords(t), nz.inputs['Vector'])
    t.links.new(nz.outputs['Fac'], bump.inputs['Height'])
    t.links.new(bump.outputs['Normal'], b.inputs['Normal'])
    cube(scene, m, rotation=(0.4, 0.3, 0.9), scale=scale)


def case_c0(scene):
    """c 的对照：同样的凹凸、不缩放，量核心自己的凹凸偏导与 Cycles 差多少"""
    case_c(scene, (1, 1, 1), 'c0')


def case_b0(scene):
    """c0 的不凹凸底子"""
    m, t, b = material('b0')
    cube(scene, m, rotation=(0.4, 0.3, 0.9))


def case_bc(scene):
    """c 的不凹凸底子（同非等比缩放 (1.6, 0.8, 1.2)）"""
    m, t, b = material('bc')
    cube(scene, m, rotation=(0.4, 0.3, 0.9), scale=(1.6, 0.8, 1.2))


def case_d1(scene):
    m, t, b = material('d1')
    g = t.nodes.new('ShaderNodeGroup')
    g.node_tree = float_group('gray')
    t.links.new(red_blue(t).outputs['Color'], g.inputs[0])
    t.links.new(g.outputs[0], b.inputs['Base Color'])
    cube(scene, m, rotation=(0.4, 0.3, 0.9), unit=True)


def case_d2(scene):
    m, t, b = material('d2')
    rr = t.nodes.new('NodeReroute')
    rr.socket_idname = 'NodeSocketFloat'
    t.links.new(red_blue(t).outputs['Color'], rr.inputs[0])
    t.links.new(rr.outputs[0], b.inputs['Base Color'])
    cube(scene, m, rotation=(0.4, 0.3, 0.9), unit=True)


def case_d3(scene):
    m, t, b = material('d3')
    q = t.nodes.new('ShaderNodeMath')
    q.mute = True
    t.links.new(red_blue(t).outputs['Color'], q.inputs[0])
    t.links.new(q.outputs[0], b.inputs['Base Color'])
    cube(scene, m, rotation=(0.4, 0.3, 0.9), unit=True)


def case_e(scene):
    m, t, b = material('e')
    b.inputs['Base Color'].default_value = (0.2, 0.7, 0.3, 1)
    q = t.nodes.new('ShaderNodeMath')
    q.mute = True
    q.inputs[0].default_value = 0.9
    t.links.new(q.outputs[0], b.inputs['Base Color'])
    cube(scene, m, rotation=(0.4, 0.3, 0.9))


def case_f(scene):
    m, t, b = material('f')
    rr = t.nodes.new('NodeReroute')
    rr.socket_idname = 'NodeSocketVector'
    nz = t.nodes.new('ShaderNodeTexNoise')
    nz.inputs['Scale'].default_value = 3
    r = ramp(t)
    t.links.new(rr.outputs[0], nz.inputs['Vector'])
    t.links.new(nz.outputs['Fac'], r.inputs['Fac'])
    t.links.new(r.outputs['Color'], b.inputs['Base Color'])
    cube(scene, m, rotation=(0.4, 0.3, 0.9))


def case_g(scene):
    m, t, b = material('g')
    g = bpy.data.node_groups.new('flat', 'ShaderNodeTree')
    out = g.interface.new_socket('N', in_out='OUTPUT', socket_type='NodeSocketVector')
    out.default_value = (0, 0, 1)
    g.nodes.new('NodeGroupOutput')
    node = t.nodes.new('ShaderNodeGroup')
    node.node_tree = g
    node.outputs[0].default_value = (0, 0, 1)
    g.nodes[0].inputs[0].default_value = (0, 0, 1)
    t.links.new(node.outputs[0], b.inputs['Normal'])
    cube(scene, m, rotation=(0.4, 0.3, 0.9))


def by_id(sockets, identifier):
    """新版 Mix 的几组插口同名（A、B、Factor），按标识取"""
    return next(s for s in sockets if s.identifier == identifier)


def case_h(scene):
    """新版 Mix 的浮点、向量、颜色三种与拆合向量：物体坐标拆开再换序合上，三种混合串起来接底色；另有一条接在停用插口上的连线"""
    m, t, b = material('h')
    co = object_coords(t)
    sep = t.nodes.new('ShaderNodeSeparateXYZ')
    comb = t.nodes.new('ShaderNodeCombineXYZ')
    mf = t.nodes.new('ShaderNodeMix')
    mf.data_type, mf.clamp_factor = 'FLOAT', False
    by_id(mf.inputs, 'A_Float').default_value, by_id(mf.inputs, 'B_Float').default_value = 0.1, 0.9
    mv = t.nodes.new('ShaderNodeMix')
    mv.data_type = 'VECTOR'
    by_id(mv.inputs, 'Factor_Float').default_value = 0.35
    mc = t.nodes.new('ShaderNodeMix')
    mc.data_type, mc.clamp_result = 'RGBA', True
    by_id(mc.inputs, 'A_Color').default_value = (0.9, 0.15, 0.05, 1)
    t.links.new(co, sep.inputs['Vector'])
    t.links.new(sep.outputs['Z'], comb.inputs['X'])
    t.links.new(sep.outputs['X'], comb.inputs['Y'])
    t.links.new(sep.outputs['Y'], comb.inputs['Z'])
    t.links.new(co, by_id(mv.inputs, 'A_Vector'))
    t.links.new(comb.outputs['Vector'], by_id(mv.inputs, 'B_Vector'))
    t.links.new(sep.outputs['Y'], by_id(mf.inputs, 'Factor_Float'))
    t.links.new(by_id(mf.outputs, 'Result_Float'), by_id(mc.inputs, 'Factor_Float'))
    t.links.new(by_id(mv.outputs, 'Result_Vector'), by_id(mc.inputs, 'B_Color'))
    t.links.new(by_id(mc.outputs, 'Result_Color'), b.inputs['Base Color'])
    # 换数据类型留下的连线：浮点混合停用的颜色输入口上接着物体坐标，Cycles 同步时跳过，导出也要跳过
    t.links.new(co, by_id(mf.inputs, 'A_Color'))
    cube(scene, m, rotation=(0.4, 0.3, 0.9), unit=True)


def case_i(scene):
    """层权重：Fresnel、Facing 两个输出拼成底色（法线不接，取着色法线；Blend 取实际工程里的 0.45）"""
    m, t, b = material('i')
    lw = t.nodes.new('ShaderNodeLayerWeight')
    lw.inputs['Blend'].default_value = 0.45
    comb = t.nodes.new('ShaderNodeCombineXYZ')
    comb.inputs['Z'].default_value = 0.2
    t.links.new(lw.outputs['Fresnel'], comb.inputs['X'])
    t.links.new(lw.outputs['Facing'], comb.inputs['Y'])
    t.links.new(comb.outputs['Vector'], b.inputs['Base Color'])
    cube(scene, m, rotation=(0.4, 0.3, 0.9))


def case_j(scene):
    """波纹：Z 向条纹（正弦）与球形圆环（锯齿、带扭曲）拼成底色"""
    m, t, b = material('j')
    co = object_coords(t)
    bands = t.nodes.new('ShaderNodeTexWave')
    bands.bands_direction = 'Z'
    bands.inputs['Scale'].default_value = 0.6
    rings = t.nodes.new('ShaderNodeTexWave')
    rings.wave_type, rings.rings_direction, rings.wave_profile = 'RINGS', 'SPHERICAL', 'SAW'
    rings.inputs['Scale'].default_value = 0.4
    rings.inputs['Distortion'].default_value = 1.0
    comb = t.nodes.new('ShaderNodeCombineXYZ')
    comb.inputs['Z'].default_value = 0.3
    t.links.new(co, bands.inputs['Vector'])
    t.links.new(co, rings.inputs['Vector'])
    t.links.new(bands.outputs['Fac'], comb.inputs['X'])
    t.links.new(rings.outputs['Fac'], comb.inputs['Y'])
    t.links.new(comb.outputs['Vector'], b.inputs['Base Color'])
    cube(scene, m, rotation=(0.4, 0.3, 0.9), unit=True)


def case_k(scene):
    """Voronoi（三维、F1、切比雪夫，实际工程里的那一种）：Color 输出接底色。格子要比像素大得多：格子边上的像素两边采样位置不同、
    每个像素差到 0.05 上下（随机的，不是偏），格子越密这部分越大"""
    m, t, b = material('k')
    vo = t.nodes.new('ShaderNodeTexVoronoi')
    vo.distance = 'CHEBYCHEV'
    vo.inputs['Scale'].default_value = 2.0
    t.links.new(object_coords(t), vo.inputs['Vector'])
    t.links.new(vo.outputs['Color'], b.inputs['Base Color'])
    cube(scene, m, rotation=(0.4, 0.3, 0.9), unit=True)


def case_l(scene):
    """Voronoi（欧氏、分数细节 1.5、粗糙度 1、开归一）：Distance、Position 的 X 与 Y 拼成底色，层级、归一、位置写错都看得出来"""
    m, t, b = material('l')
    vo = t.nodes.new('ShaderNodeTexVoronoi')
    vo.normalize = True
    vo.inputs['Scale'].default_value = 1.5
    vo.inputs['Detail'].default_value = 1.5
    vo.inputs['Roughness'].default_value = 1.0
    sep = t.nodes.new('ShaderNodeSeparateXYZ')
    comb = t.nodes.new('ShaderNodeCombineXYZ')
    t.links.new(object_coords(t), vo.inputs['Vector'])
    t.links.new(vo.outputs['Position'], sep.inputs['Vector'])
    t.links.new(vo.outputs['Distance'], comb.inputs['X'])
    t.links.new(sep.outputs['X'], comb.inputs['Y'])
    t.links.new(sep.outputs['Y'], comb.inputs['Z'])
    t.links.new(comb.outputs['Vector'], b.inputs['Base Color'])
    cube(scene, m, rotation=(0.4, 0.3, 0.9), unit=True)


def case_m(scene):
    """纹理节点自带的映射（平移、旋转、缩放；Voronoi 那一个是 VECTOR 类型、不平移）：波纹、噪声、Voronoi 各一个拼成底色"""
    m, t, b = material('m')
    co = object_coords(t)
    wave = t.nodes.new('ShaderNodeTexWave')
    wave.bands_direction = 'Z'
    wave.inputs['Scale'].default_value = 0.6
    wave.texture_mapping.translation = (0.1, 0.0, 0.2)
    wave.texture_mapping.rotation = (0.3, 0.0, 0.6)
    wave.texture_mapping.scale = (1.0, 1.0, 1.5)
    noise = t.nodes.new('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = 2.0
    noise.texture_mapping.translation = (0.0, 0.4, 0.0)
    noise.texture_mapping.scale = (2.0, 1.0, 1.0)
    vo = t.nodes.new('ShaderNodeTexVoronoi')
    vo.inputs['Scale'].default_value = 1.5
    vo.texture_mapping.vector_type = 'VECTOR'
    vo.texture_mapping.translation = (5.0, 5.0, 5.0)
    vo.texture_mapping.rotation = (0.0, 0.0, 0.8)
    comb = t.nodes.new('ShaderNodeCombineXYZ')
    for n in (wave, noise, vo):
        t.links.new(co, n.inputs['Vector'])
    t.links.new(wave.outputs['Fac'], comb.inputs['X'])
    t.links.new(noise.outputs['Fac'], comb.inputs['Y'])
    t.links.new(vo.outputs['Distance'], comb.inputs['Z'])
    t.links.new(comb.outputs['Vector'], b.inputs['Base Color'])
    cube(scene, m, rotation=(0.4, 0.3, 0.9), unit=True)


def glossy_stage(scene):
    """高光与各向异性对拍场景：纯黑环境 + 点光 + 近距相机，直接光泽通道只含点光直接反射（无环境采样方差）"""
    next(n for n in scene.world.node_tree.nodes if n.type == 'BACKGROUND').inputs['Strength'].default_value = 0.0
    scene.camera.location = (0, -4.5, 0)
    lamp = scene.objects['lamp']
    lamp.location = (1.5, -3.5, 2.0)
    lamp.data.energy = 200.0


def sphere(scene, m, rotation=(0, 0, 0), scale=(1, 1, 1), shift=(0, 0, 0), name='body'):
    """平滑着色的 UV 球：曲率覆盖完整法线与径向切线方向；shift 用于验证非对称网格的自动纹理空间"""
    bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24, radius=1.2)
    obj = bpy.context.object
    obj.name = name
    if shift != (0, 0, 0):
        for v in obj.data.vertices:
            v.co = (v.co.x + shift[0], v.co.y + shift[1], v.co.z + shift[2])
        obj.data.update()
    bpy.ops.object.shade_smooth()
    obj.rotation_euler, obj.scale = rotation, scale
    obj.pass_index = 1
    obj.data.materials.append(m)
    return obj


def case_n1_spec_hi(scene):
    """高光等级常数 1.0（电介质 F0 加倍）：比 glossyColor 与 glossyDirect"""
    glossy_stage(scene)
    m, _, b = material('n1_spec_hi')
    b.inputs['Base Color'].default_value = (0.3, 0.4, 0.5, 1)
    b.inputs['Roughness'].default_value = 0.25
    b.inputs['Specular IOR Level'].default_value = 1.0
    sphere(scene, m)


def case_n1_spec_lo(scene):
    """高光等级常数 0.1（电介质 F0 压低）：比 glossyColor 与 glossyDirect"""
    glossy_stage(scene)
    m, _, b = material('n1_spec_lo')
    b.inputs['Base Color'].default_value = (0.3, 0.4, 0.5, 1)
    b.inputs['Roughness'].default_value = 0.25
    b.inputs['Specular IOR Level'].default_value = 0.1
    sphere(scene, m)


def case_n1_spec_link(scene):
    """高光等级接线（物体坐标 X 映射到 [0.05, 1.5]，覆盖小于与大于 1）：比 glossyColor 与 glossyDirect"""
    glossy_stage(scene)
    m, t, b = material('n1_spec_link')
    b.inputs['Base Color'].default_value = (0.3, 0.4, 0.5, 1)
    b.inputs['Roughness'].default_value = 0.25
    sep = t.nodes.new('ShaderNodeSeparateXYZ')
    mr = t.nodes.new('ShaderNodeMapRange')
    mr.inputs['From Min'].default_value, mr.inputs['From Max'].default_value = -1.2, 1.2
    mr.inputs['To Min'].default_value, mr.inputs['To Max'].default_value = 0.05, 1.5
    mr.clamp = True
    t.links.new(object_coords(t), sep.inputs['Vector'])
    t.links.new(sep.outputs['X'], mr.inputs['Value'])
    t.links.new(mr.outputs['Result'], b.inputs['Specular IOR Level'])
    sphere(scene, m)


def case_n1_aniso_metal(scene):
    """各向异性金属（常数 0.8 + 默认径向 Z 切线 + 非均匀缩放、旋转与偏移顶点）：一并验纹理空间映射与法线变换"""
    glossy_stage(scene)
    m, _, b = material('n1_aniso_metal')
    b.inputs['Base Color'].default_value = (0.85, 0.72, 0.55, 1)
    b.inputs['Metallic'].default_value = 1.0
    b.inputs['Roughness'].default_value = 0.35
    b.inputs['Anisotropic'].default_value = 0.8
    sphere(scene, m, rotation=(0.25, 0.15, 0.4), scale=(1.15, 0.85, 1.05), shift=(0.2, -0.15, 0.3))


def case_n1_aniso_diel(scene):
    """各向异性电介质（Anisotropic 接线 + 旋转 0.25 + 高光等级 0.8 + 默认径向 Z 切线）：比 glossyDirect 与 glossyColor"""
    glossy_stage(scene)
    m, t, b = material('n1_aniso_diel')
    b.inputs['Base Color'].default_value = (0.2, 0.25, 0.3, 1)
    b.inputs['Metallic'].default_value = 0.0
    b.inputs['Roughness'].default_value = 0.35
    b.inputs['Specular IOR Level'].default_value = 0.8
    b.inputs['Anisotropic Rotation'].default_value = 0.25
    sep = t.nodes.new('ShaderNodeSeparateXYZ')
    mr = t.nodes.new('ShaderNodeMapRange')
    mr.inputs['From Min'].default_value, mr.inputs['From Max'].default_value = -1.2, 1.2
    mr.inputs['To Min'].default_value, mr.inputs['To Max'].default_value = 0.4, 0.95
    mr.clamp = True
    t.links.new(object_coords(t), sep.inputs['Vector'])
    t.links.new(sep.outputs['Z'], mr.inputs['Value'])
    t.links.new(mr.outputs['Result'], b.inputs['Anisotropic'])
    sphere(scene, m)


def case_n1_tan_x(scene):
    """切线节点径向 X（金属、各向异性 0.8）：比 glossyDirect"""
    glossy_stage(scene)
    m, t, b = material('n1_tan_x')
    b.inputs['Base Color'].default_value = (0.8, 0.8, 0.8, 1)
    b.inputs['Metallic'].default_value = 1.0
    b.inputs['Roughness'].default_value = 0.35
    b.inputs['Anisotropic'].default_value = 0.8
    tn = t.nodes.new('ShaderNodeTangent')
    tn.direction_type = 'RADIAL'
    tn.axis = 'X'
    t.links.new(tn.outputs['Tangent'], b.inputs['Tangent'])
    sphere(scene, m)


def case_n1_tan_uv(scene):
    """切线节点 UV_MAP：场景包没有 UV，期望导出报 contract.unsupported-input"""
    glossy_stage(scene)
    m, t, b = material('n1_tan_uv')
    b.inputs['Metallic'].default_value = 1.0
    b.inputs['Roughness'].default_value = 0.35
    b.inputs['Anisotropic'].default_value = 0.8
    tn = t.nodes.new('ShaderNodeTangent')
    tn.direction_type = 'UV_MAP'
    t.links.new(tn.outputs['Tangent'], b.inputs['Tangent'])
    sphere(scene, m)


def case_n1_tan_degen_yz(scene, scale=(1.0, 1.0, 1.0), name='n1_tan_degen_yz'):
    """退化切线回归（Blender x=0 的 YZ 平面、金属、各向异性 0.8、切线留空走默认径向 Z）：
    该平面上径向切线与法线 (+1,0,0) 共线，不得因 0/0 出 NaN 或实例缩放放大法线量化偏角把高光轴拉偏"""
    scene.world.node_tree.nodes['Background'].inputs[0].default_value = (0, 0, 0, 1)
    scene.world.node_tree.nodes['Background'].inputs[1].default_value = 0.0
    cam = scene.camera
    cam.location = (3.2, 0.0, 0.0)
    cam.rotation_euler = (math.pi / 2, 0.0, math.pi / 2)
    for o in list(scene.objects):
        if o.type == 'LIGHT':
            bpy.data.objects.remove(o, do_unlink=True)
    lamp_d = bpy.data.lights.new('area', 'AREA')
    lamp_d.shape = 'RECTANGLE'
    lamp_d.size, lamp_d.size_y = 1.6, 1.0
    lamp_d.energy = 10.0
    lamp = bpy.data.objects.new('area', lamp_d)
    scene.collection.objects.link(lamp)
    lamp.location = (2.2, 0.8, 0.9)
    lamp.rotation_euler = (1.15, 0.0, 1.95)
    m, _t, b = material(name)
    b.inputs['Base Color'].default_value = (0.85, 0.72, 0.55, 1)
    b.inputs['Metallic'].default_value = 1.0
    b.inputs['Roughness'].default_value = 0.35
    b.inputs['Anisotropic'].default_value = 0.8
    mesh = bpy.data.meshes.new('yz_plane')
    mesh.from_pydata([(0.0, -1.0, -1.0), (0.0, 1.0, -1.0), (0.0, 1.0, 1.0), (0.0, -1.0, 1.0)], [], [(0, 1, 2, 3)])
    mesh.materials.append(m)
    obj = bpy.data.objects.new('yz_plane', mesh)
    scene.collection.objects.link(obj)
    obj.scale = scale
    obj.pass_index = 1


def case_n1_tan_degen_yz_sx10(scene):
    """同 n1_tan_degen_yz，但实例 X 缩放 10 倍：16 位法线量化偏角在世界空间会被放大 10×，必须在对象空间拦住退化"""
    case_n1_tan_degen_yz(scene, scale=(10.0, 1.0, 1.0), name='n1_tan_degen_yz_sx10')


def _multi_ramp(t, stops):
    r = t.nodes.new('ShaderNodeValToRGB')
    r.color_ramp.color_mode = 'RGB'
    r.color_ramp.interpolation = 'LINEAR'
    cr = r.color_ramp
    cr.elements[0].position, cr.elements[0].color = stops[0][0], (*stops[0][1], 1.0)
    cr.elements[1].position, cr.elements[1].color = stops[-1][0], (*stops[-1][1], 1.0)
    for pos, col in stops[1:-1]:
        el = cr.elements.new(pos)
        el.color = (*col, 1.0)
    return r


def case_ramp4(scene):
    """4 色标线性 RGB 色带（含重合色标与 fac < 0 / > 1 越界夹取）"""
    m, t, b = material('ramp4')
    sep = t.nodes.new('ShaderNodeSeparateXYZ')
    mr = t.nodes.new('ShaderNodeMapRange')
    mr.clamp = False
    mr.inputs['From Min'].default_value, mr.inputs['From Max'].default_value = 0.0, 1.0
    mr.inputs['To Min'].default_value, mr.inputs['To Max'].default_value = -0.25, 1.25
    rp = _multi_ramp(t, [
        (0.05, (0.08, 0.12, 0.55)),
        (0.45, (0.15, 0.78, 0.42)),
        (0.45, (0.92, 0.65, 0.10)),
        (0.92, (0.85, 0.12, 0.22)),
    ])
    t.links.new(object_coords(t), sep.inputs['Vector'])
    t.links.new(sep.outputs['X'], mr.inputs['Value'])
    t.links.new(mr.outputs['Result'], rp.inputs['Fac'])
    t.links.new(rp.outputs['Color'], b.inputs['Base Color'])
    cube(scene, m, rotation=(0.4, 0.3, 0.9), unit=True)


def case_ramp8(scene):
    """8 色标线性 RGB 色带（覆盖多段插值、中间重合色标与两端夹取）"""
    m, t, b = material('ramp8')
    sep = t.nodes.new('ShaderNodeSeparateXYZ')
    rp = _multi_ramp(t, [
        (0.0, (0.05, 0.05, 0.25)),
        (0.18, (0.10, 0.45, 0.85)),
        (0.32, (0.12, 0.80, 0.62)),
        (0.50, (0.72, 0.88, 0.18)),
        (0.50, (0.95, 0.52, 0.08)),
        (0.68, (0.90, 0.18, 0.22)),
        (0.84, (0.62, 0.15, 0.78)),
        (1.0, (0.95, 0.92, 0.98)),
    ])
    t.links.new(object_coords(t), sep.inputs['Vector'])
    t.links.new(sep.outputs['X'], rp.inputs['Fac'])
    t.links.new(rp.outputs['Color'], b.inputs['Base Color'])
    cube(scene, m, rotation=(0.4, 0.3, 0.9), unit=True)


def case_bevel_bump(scene):
    """Bevel → Bump.Normal 串联"""
    m, t, b = material('bevel_bump')
    bev = t.nodes.new('ShaderNodeBevel')
    bev.samples = 4
    bev.inputs['Radius'].default_value = 0.14
    nz = t.nodes.new('ShaderNodeTexNoise')
    nz.inputs['Scale'].default_value = 3.0
    bp = t.nodes.new('ShaderNodeBump')
    bp.inputs['Strength'].default_value = 0.8
    bp.inputs['Distance'].default_value = 0.25
    t.links.new(object_coords(t), nz.inputs['Vector'])
    t.links.new(nz.outputs['Fac'], bp.inputs['Height'])
    t.links.new(bev.outputs['Normal'], bp.inputs['Normal'])
    t.links.new(bp.outputs['Normal'], b.inputs['Normal'])
    cube(scene, m, rotation=(0.4, 0.3, 0.9))


def case_bump_chain(scene):
    """两级 Bump → Bump.Normal 串联"""
    m, t, b = material('bump_chain')
    co = object_coords(t)
    nz1 = t.nodes.new('ShaderNodeTexNoise')
    nz1.inputs['Scale'].default_value = 2.5
    bp1 = t.nodes.new('ShaderNodeBump')
    bp1.inputs['Strength'].default_value = 0.85
    bp1.inputs['Distance'].default_value = 0.28
    nz2 = t.nodes.new('ShaderNodeTexNoise')
    nz2.inputs['Scale'].default_value = 7.0
    bp2 = t.nodes.new('ShaderNodeBump')
    bp2.invert = True
    bp2.inputs['Strength'].default_value = 0.75
    bp2.inputs['Distance'].default_value = 0.16
    t.links.new(co, nz1.inputs['Vector'])
    t.links.new(co, nz2.inputs['Vector'])
    t.links.new(nz1.outputs['Fac'], bp1.inputs['Height'])
    t.links.new(nz2.outputs['Fac'], bp2.inputs['Height'])
    t.links.new(bp1.outputs['Normal'], bp2.inputs['Normal'])
    t.links.new(bp2.outputs['Normal'], b.inputs['Normal'])
    cube(scene, m, rotation=(0.4, 0.3, 0.9))


def _reflect_bump_stage(scene, mirror_roughness, blur_glossy, name, metallic=1.0, base_color=(0.95, 0.95, 0.95, 1.0), specular_ior_level=None):
    """45° 镜面/光泽金属或混合电介质反射凹凸方块：验证二次弹射光线微分（glossyIndirect）"""
    next(n for n in scene.world.node_tree.nodes if n.type == 'BACKGROUND').inputs['Strength'].default_value = 0.0
    scene.cycles.blur_glossy = blur_glossy
    scene.cycles.sample_clamp_indirect = 0.0
    scene.camera.location = (0.0, -4.6, 0.0)
    lamp = scene.objects['lamp']
    # 灯位于镜面 x + y = 0 前侧（x + y = -1.7 < 0），以斜入射照亮目标方块 +X 凹凸面，最大化凹凸明暗对比
    lamp.location = (-0.5, -1.2, 0.7)
    lamp.data.energy = 260.0
    # 45° 反射板（pass_index = 1）
    mm, _, mb = material(f'{name}_mirror')
    mb.inputs['Base Color'].default_value = base_color
    mb.inputs['Metallic'].default_value = metallic
    mb.inputs['Roughness'].default_value = mirror_roughness
    if specular_ior_level is not None:
        mb.inputs['Specular IOR Level'].default_value = specular_ior_level
    qmesh = bpy.data.meshes.new(f'{name}_mirror')
    qmesh.from_pydata([(-1.2, 0.0, -1.0), (1.2, 0.0, -1.0), (1.2, 0.0, 1.0), (-1.2, 0.0, 1.0)], [], [(0, 1, 2, 3)])
    qmesh.materials.append(mm)
    mirror = bpy.data.objects.new(f'{name}_mirror', qmesh)
    scene.collection.objects.link(mirror)
    mirror.rotation_euler = (0.0, 0.0, -math.pi / 4.0)
    mirror.pass_index = 1
    # 被反射的凹凸方块（pass_index = 2）：放在 -X 方向，+X 面铺满镜面反射视场
    tm, tt, tb = material(f'{name}_target')
    tb.inputs['Base Color'].default_value = (0.85, 0.82, 0.78, 1.0)
    tb.inputs['Roughness'].default_value = 0.85
    nz = tt.nodes.new('ShaderNodeTexNoise')
    nz.inputs['Scale'].default_value = 3.0
    bp = tt.nodes.new('ShaderNodeBump')
    bp.inputs['Strength'].default_value = 1.0
    bp.inputs['Distance'].default_value = 0.35
    tt.links.new(object_coords(tt), nz.inputs['Vector'])
    tt.links.new(nz.outputs['Fac'], bp.inputs['Height'])
    tt.links.new(bp.outputs['Normal'], tb.inputs['Normal'])
    target = cube(scene, tm, location=(-3.2, 0.0, 0.0), rotation=(0.1, -0.15, 0.1), scale=(1.1, 1.9, 1.9), name=f'{name}_target')
    target.pass_index = 2


def case_mirror_bump(scene):
    """二次奇异镜面反射看凹凸表面（blur_glossy = 0，glossyIndirect 对拍）"""
    _reflect_bump_stage(scene, mirror_roughness=0.0, blur_glossy=0.0, name='mirror_bump')


def case_glossy_bump_fg0(scene):
    """二次光泽反射（roughness = 0.25，blur_glossy = 0.0）看凹凸表面：回归默认关滤光泽路径并与 filter_glossy=1 对比"""
    _reflect_bump_stage(scene, mirror_roughness=0.25, blur_glossy=0.0, name='glossy_bump_fg0')


def case_glossy_bump_fg(scene):
    """二次光泽反射（roughness = 0.12，blur_glossy = 1.0）看凹凸表面：验证 bsdf_widen_dD"""
    _reflect_bump_stage(scene, mirror_roughness=0.12, blur_glossy=1.0, name='glossy_bump_fg')


def case_dielectric_bump_fg(scene):
    """混合 Principled 电介质（漫反射 + GGX 高光，roughness = 0.25，blur_glossy = 1.0）反射凹凸面：验证多瓣 MIS 加权微分"""
    _reflect_bump_stage(
        scene,
        mirror_roughness=0.25,
        blur_glossy=1.0,
        name='dielectric_bump_fg',
        metallic=0.0,
        base_color=(0.35, 0.32, 0.28, 1.0),
        specular_ior_level=1.0,
    )


def _neg_spec_default(pack):
    mat = pack['materials'][0]
    mat['params'].pop('specularIorLevel', None)
    if 'graph' in mat:
        mat['graph']['outputs'].pop('specularIorLevel', None)
        if not mat['graph']['outputs']:
            mat.pop('graph')


def _neg_drop_aniso(pack):
    mat = pack['materials'][0]
    mat['params'].pop('anisotropic', None)
    mat['params'].pop('anisotropicRotation', None)
    if 'graph' in mat:
        mat['graph']['outputs'].pop('anisotropic', None)
        mat['graph']['outputs'].pop('anisotropicRotation', None)
        mat['graph']['outputs'].pop('tangent', None)
        if not mat['graph']['outputs']:
            mat.pop('graph')


def _neg_drop_rot(pack):
    pack['materials'][0]['params'].pop('anisotropicRotation', None)


def _neg_tan_x_to_z(pack):
    for node in pack['materials'][0]['graph']['nodes']:
        if node.get('type') == 'tangent':
            node['axis'] = 'z'


def _neg_rot25(pack):
    pack['materials'][0]['params']['anisotropicRotation'] = 0.25


def _neg_ramp_drop_mid(pack):
    for node in pack['materials'][0]['graph']['nodes']:
        if node.get('type') == 'rgb_ramp' and len(node['elements']) > 2:
            node['elements'] = [node['elements'][0], node['elements'][-1]]


def _neg_bump_drop_normal(pack):
    nodes = pack['materials'][0]['graph']['nodes']
    out_id = pack['materials'][0]['graph']['outputs']['normal']['node']
    for node in nodes:
        if node.get('id') == out_id and node.get('type') == 'bump':
            node['inputs'].pop('normal', None)


def _neg_bevel_only(pack):
    nodes = pack['materials'][0]['graph']['nodes']
    bev = next(n for n in nodes if n.get('type') == 'bevel')
    pack['materials'][0]['graph']['outputs']['normal'] = {'node': bev['id'], 'output': 'normal'}


def _neg_flat_target_bump(pack):
    for mat in pack['materials']:
        if 'graph' in mat and 'normal' in mat['graph'].get('outputs', {}):
            mat['graph']['outputs'].pop('normal', None)
            if not mat['graph']['outputs']:
                mat.pop('graph')


# 负对照：把导出的场景包故意改错后再让核心重渲，断言误差显著超过正对照阈值
NEGATIVES = {
    'n1_spec_hi': {'spec05': _neg_spec_default},
    'n1_spec_lo': {'spec05': _neg_spec_default},
    'n1_spec_link': {'spec05': _neg_spec_default},
    'n1_aniso_metal': {'iso': _neg_drop_aniso},
    'n1_aniso_diel': {'rot0': _neg_drop_rot, 'iso': _neg_drop_aniso},
    'n1_tan_x': {'axisZ': _neg_tan_x_to_z},
    'n1_tan_degen_yz': {'rot25': _neg_rot25, 'iso': _neg_drop_aniso},
    'n1_tan_degen_yz_sx10': {'rot25': _neg_rot25, 'iso': _neg_drop_aniso},
    'ramp4': {'dropMid': _neg_ramp_drop_mid},
    'ramp8': {'dropMid': _neg_ramp_drop_mid},
    'bevel_bump': {'dropBevel': _neg_bump_drop_normal, 'bevelOnly': _neg_bevel_only},
    'bump_chain': {'dropFirst': _neg_bump_drop_normal},
    'mirror_bump': {'flatTarget': _neg_flat_target_bump},
    'glossy_bump_fg0': {'flatTarget': _neg_flat_target_bump},
    'glossy_bump_fg': {'flatTarget': _neg_flat_target_bump},
    'dielectric_bump_fg': {'flatTarget': _neg_flat_target_bump},
}


CASES = {k[5:]: v for k, v in globals().items() if k.startswith('case_')}


def cycles(scene, path):
    import OpenImageIO as oiio
    layer = scene.view_layers[0]
    layer.use_pass_diffuse_color = layer.use_pass_object_index = True
    layer.use_pass_glossy_color = layer.use_pass_glossy_direct = layer.use_pass_glossy_indirect = True
    layer.cycles.denoising_store_passes = True
    settings = scene.render.image_settings
    if hasattr(settings, 'media_type'):
        settings.media_type = 'MULTI_LAYER_IMAGE'
    scene.render.use_compositing = False
    scene.cycles.use_adaptive_sampling = False
    settings.file_format = 'OPEN_EXR_MULTILAYER'
    scene.render.image_settings.color_depth = '32'
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    inp = oiio.ImageInput.open(str(path) + '.exr')
    channels, sub = {}, 0
    while inp.seek_subimage(sub, 0):
        spec = inp.spec()
        pixels = inp.read_image(sub, 0, 0, spec.nchannels, oiio.FLOAT)
        for i, ch in enumerate(spec.channelnames):
            channels[ch] = pixels[:, :, i]
        sub += 1
    inp.close()

    def pick(*names):
        return np.stack([next(v for k, v in channels.items() if k.endswith(n)) for n in names], axis=-1)
    index = next(v for k, v in channels.items() if k.endswith(('IndexOB.X', 'Object Index.X')))
    return (
        pick(('DiffCol.R', 'Diffuse Color.R'), ('DiffCol.G', 'Diffuse Color.G'), ('DiffCol.B', 'Diffuse Color.B')),
        pick('Denoising Normal.X', 'Denoising Normal.Y', 'Denoising Normal.Z'),
        pick(('GlossCol.R', 'Glossy Color.R'), ('GlossCol.G', 'Glossy Color.G'), ('GlossCol.B', 'Glossy Color.B')),
        pick(('GlossDir.R', 'Glossy Direct.R'), ('GlossDir.G', 'Glossy Direct.G'), ('GlossDir.B', 'Glossy Direct.B')),
        pick(('GlossInd.R', 'Glossy Indirect.R'), ('GlossInd.G', 'Glossy Indirect.G'), ('GlossInd.B', 'Glossy Indirect.B')),
        np.rint(index).astype(np.int64),
    )


def core(config, pack, out, filter_glossy=0.0):
    passes = out / 'passes'
    cmd = [config['core'], 'render-pack', str(pack), '-o', str(out / 'core.png'), '--frame', '0', '--spp', str(SPP),
           '--width', str(SIZE), '--height', str(SIZE), '--no-denoise', '--passes', str(passes), '--light-paths',
           '--presets', config['presets']]
    if filter_glossy > 0.0:
        cmd.extend(['--filter-glossy', str(filter_glossy)])
    run = subprocess.run(cmd, capture_output=True, text=True)
    if run.returncode:
        raise RuntimeError(f'core-render 退出 {run.returncode}：{run.stderr[-2000:]}')
    read = lambda name, k, dtype='<f4': np.fromfile(passes / name, dtype=dtype).reshape(SIZE, SIZE, k)
    # 法线比降噪用的那一份：两边都是着色法线（含凹凸与节点图接的法线）换到相机空间，照 Cycles 的降噪特征
    return (
        read('diffuseColor.f32', 3),
        read('denoiseNormal.f32', 3),
        read('glossyColor.f32', 3),
        read('glossyDirect.f32', 3),
        read('glossyIndirect.f32', 3),
        read('objectId.u32', 1, '<u4')[..., 0].astype(np.int64),
    )


def inner(mask):
    m = mask.copy()
    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        m &= np.roll(mask, (dy, dx), axis=(0, 1))
    m[0, :] = m[-1, :] = m[:, 0] = m[:, -1] = False
    return m


def compare(a, b, mask):
    d = np.abs(a[mask] - b[mask])
    return {'cycles': a[mask].mean(axis=0).round(4).tolist(), 'core': b[mask].mean(axis=0).round(4).tolist(),
            'cyclesStd': a[mask].std(axis=0).round(4).tolist(), 'meanAbs': round(float(d.mean()), 5), 'p95Abs': round(float(np.percentile(d, 95)), 5)}


@contextlib.contextmanager
def pose(_frame):
    yield


def run_case(name, config):
    out = Path(config['out']) / name
    out.mkdir(parents=True, exist_ok=True)
    scene = fresh()
    CASES[name](scene)
    meshes = [o for o in scene.objects if o.type == 'MESH']
    entities = [{'name': o.name, 'id': int(o.pass_index or (idx + 1)), 'class': 'part', '_roots': [o.name]} for idx, o in enumerate(meshes)]
    job = {'outDir': str(out / 'pack'), 'frames': [0], 'packId': 'pack:parity@1', 'label': name, 'sourceSha256': '0' * 64}
    export_err = None
    try:
        EXPORT.export_scene_pack(scene, entities, job, pose)
    except EXPORT.GraphError as e:
        export_err = {'code': e.code, 'message': str(e)}
    if name in ('n1_tan_degen_yz', 'n1_tan_degen_yz_sx10'):
        # Blender 5.2.3 Cycles 对退化径向切线自身也会做 normalize(0) 出 NaN；对照回退确定性正交基
        # make_orthonormals(vec3(1,0,0)).a = (0, 1/√2, -1/√2)（换回 Blender Z-up 为 (0, 1/√2, 1/√2)）
        mat = meshes[0].data.materials[0]
        nt = mat.node_tree
        bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
        cxyz = nt.nodes.new('ShaderNodeCombineXYZ')
        s = math.sqrt(0.5)
        cxyz.inputs['X'].default_value, cxyz.inputs['Y'].default_value, cxyz.inputs['Z'].default_value = 0.0, s, s
        nt.links.new(cxyz.outputs['Vector'], bsdf.inputs['Tangent'])
    fg = float(scene.cycles.blur_glossy)
    c_color, c_normal, c_gcol, c_gdir, c_gind, c_id = cycles(scene, out / 'cycles')
    result = {'case': name, 'pixels': int(inner(c_id == 1).sum()), 'cyclesStd': None}
    mask = inner(c_id == 1)
    result['cyclesColorStd'] = c_color[mask].std(axis=0).round(4).tolist()
    if export_err is not None:
        result['export'] = export_err
        return result
    k_color, k_normal, k_gcol, k_gdir, k_gind, k_id = core(config, out / 'pack', out, filter_glossy=fg)
    mask = inner(c_id == 1) & inner(k_id == 1)
    np.savez(out / 'layers.npz', cycles_color=c_color, cycles_normal=c_normal, cycles_gcol=c_gcol, cycles_gdir=c_gdir,
             cycles_gind=c_gind, core_color=k_color, core_normal=k_normal, core_gcol=k_gcol, core_gdir=k_gdir,
             core_gind=k_gind, mask=mask)
    result.update(pixels=int(mask.sum()), color=compare(c_color, k_color, mask), normal=compare(c_normal, k_normal, mask),
                  glossyColor=compare(c_gcol, k_gcol, mask), glossyDirect=compare(c_gdir, k_gdir, mask),
                  glossyIndirect=compare(c_gind, k_gind, mask))
    if name in ('n1_tan_degen_yz', 'n1_tan_degen_yz_sx10'):
        result['coreGlossyDirectFinite'] = bool(np.isfinite(k_gdir[mask]).all())
        result['coreGlossyDirectZeroFrac'] = round(float((k_gdir[mask].max(axis=-1) <= 1e-6).mean()), 5)
    if name == 'n1_tan_degen_yz':
        # 另验零切线直连 Tangent：不走径向节点，直接走 make_orthonormals_tangent 的零切线回退，同样与回退正交基一致
        zero_pack = out / 'pack-zero-tan'
        shutil.copytree(out / 'pack', zero_pack)
        zdoc = json.loads((zero_pack / 'pack.json').read_text(encoding='utf-8'))
        zdoc['materials'][0]['graph'] = {
            'nodes': [{'id': 'z', 'type': 'combine_xyz', 'inputs': {'x': 0, 'y': 0, 'z': 0}}],
            'outputs': {'tangent': {'node': 'z', 'output': 'vector'}},
        }
        (zero_pack / 'pack.json').write_text(json.dumps(zdoc, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
        zout = out / 'zero-tan'
        zout.mkdir(parents=True, exist_ok=True)
        _, _, zk_gcol, zk_gdir, _, zk_id = core(config, zero_pack, zout, filter_glossy=fg)
        zmask = inner(c_id == 1) & inner(zk_id == 1)
        result['zeroTangent'] = {
            'glossyColor': compare(c_gcol, zk_gcol, zmask),
            'glossyDirect': compare(c_gdir, zk_gdir, zmask),
            'finite': bool(np.isfinite(zk_gdir[zmask]).all()),
            'zeroFrac': round(float((zk_gdir[zmask].max(axis=-1) <= 1e-6).mean()), 5),
        }
    if name == 'glossy_bump_fg0':
        fg1_out = out / 'fg1'
        fg1_out.mkdir(parents=True, exist_ok=True)
        _, _, _, _, fg1_gind, fg1_id = core(config, out / 'pack', fg1_out, filter_glossy=1.0)
        fmask = mask & inner(fg1_id == 1)
        result['vsFg1CoreMeanAbs'] = round(float(np.abs(k_gind[fmask] - fg1_gind[fmask]).mean()), 5)
    if name in NEGATIVES:
        negatives = {}
        for neg_name, mutate in NEGATIVES[name].items():
            neg_pack = out / f'pack-neg-{neg_name}'
            shutil.copytree(out / 'pack', neg_pack)
            doc = json.loads((neg_pack / 'pack.json').read_text(encoding='utf-8'))
            mutate(doc)
            (neg_pack / 'pack.json').write_text(json.dumps(doc, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
            neg_out = out / f'neg-{neg_name}'
            neg_out.mkdir(parents=True, exist_ok=True)
            nk_col, nk_norm, nk_gcol, nk_gdir, nk_gind, nk_id = core(config, neg_pack, neg_out, filter_glossy=fg)
            nmask = inner(c_id == 1) & inner(nk_id == 1)
            negatives[neg_name] = {
                'color': compare(c_color, nk_col, nmask),
                'normal': compare(c_normal, nk_norm, nmask),
                'glossyColor': compare(c_gcol, nk_gcol, nmask),
                'glossyDirect': compare(c_gdir, nk_gdir, nmask),
                'glossyIndirect': compare(c_gind, nk_gind, nmask),
            }
        result['negatives'] = negatives
    return result


def _bump_slope(out_root, bumped_name, base_name):
    bp, basep = out_root / bumped_name / 'layers.npz', out_root / base_name / 'layers.npz'
    if not (bp.exists() and basep.exists()):
        return None
    d, base = np.load(bp), np.load(basep)
    m = d['mask'] & base['mask']
    dc_c = d['cycles_normal'] - base['cycles_normal']
    dc_k = d['core_normal'] - base['core_normal']
    yy, xx = np.mgrid[:SIZE, :SIZE]
    rad = np.hypot(xx - (SIZE - 1) / 2.0, yy - (SIZE - 1) / 2.0)

    def reg(sub):
        xc, xk = dc_c[sub], dc_k[sub]
        return round(float(np.sum(xc * xk) / np.sum(xc * xc)), 5)

    rms_c = float(np.sqrt(np.mean(dc_c[m] ** 2)))
    rms_k = float(np.sqrt(np.mean(dc_k[m] ** 2)))
    return {
        'base': base_name,
        'all': reg(m),
        'center': reg(m & (rad < SIZE / 6.0)),
        'edge': reg(m & (rad >= SIZE / 6.0)),
        'rmsRatio': round(rms_k / rms_c, 5),
    }


def main():
    config = json.loads(sys.argv[sys.argv.index('--') + 1])
    names = config.get('cases') or list(CASES)
    rows = [run_case(n, config) for n in names]
    out_root = Path(config['out'])
    for row in rows:
        base = {'c0': 'b0', 'c': 'bc'}.get(row['case'])
        if base:
            slope = _bump_slope(out_root, row['case'], base)
            if slope is not None:
                row['bumpSlope'] = slope
    print('PARITY' + json.dumps(rows, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
