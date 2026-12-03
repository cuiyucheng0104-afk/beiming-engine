// Blender 帧源带骨骼角色镜头端到端验证：
// 1. 纯 Python 验证 StateKernel pose_bones / PoseBone 通道（无需 Blender 也可运行）；
// 2. 真实 Blender 验证 assets.load / load_rigged 导入带骨骼 GLB 暴露 armatures 与 world_boxes 逐帧形变包围盒；
// 3. Cycles 端到端实渲 8 帧（0° → 90° 双骨蒙皮弯曲）：四层非空有限、蒙皮形变真值与 IoU ≥ 0.95、
//    顺序/乱序/单帧跳渲 color SHA-256 逐位一致、以及 belowGround / contact 碰撞查询正反对照。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { loadContracts } from '../../kernel/contracts/validate.mjs';

const { findBlender, startSource } = await import(pathToFileURL(join(import.meta.dirname, 'host.mjs')).href);
const BLENDER = findBlender();
const requiresBlender = { skip: BLENDER ? false : '本机没有 Blender', timeout: 600000 };
const { validate } = await loadContracts();

const SIZE = [400, 300];
const FRAMES = [0, 1, 2, 3, 4, 5, 6, 7];
const SHUFFLED = [6, 1, 7, 3, 0, 5, 2, 4];
const CHANNELS = { color: ['R', 'G', 'B', 'A'], depth: ['Z'], normal: ['X', 'Y', 'Z'], objectId: ['id'] };
const SHOT = {
  id: 's01',
  in: 0,
  out: 8,
  source: 'blender',
  host: 'cycles',
  mode: 'build-script',
  entry: 'rigged_arm.py',
  colorRef: 'scene',
  seed: 101,
};
const INPUT = { film: 'f_rigged_arm', shot: SHOT, output: { size: SIZE, fps: '24/1' } };

// 纯 Python 程序化双骨蒙皮臂：第 0 帧水平 T-pose（离地 +0.53 m），第 7 帧肘部弯曲 90° 向下穿地至 -0.25 m。
const RIGGED_ENTRY = `
import math
import bpy


def build_two_bone_arm(scene, name='arm'):
    arm_data = bpy.data.armatures.new(name + '_rig')
    arm_obj = bpy.data.objects.new(name + '_rig', arm_data)
    scene.collection.objects.link(arm_obj)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode='EDIT')
    b1 = arm_data.edit_bones.new('lower')
    b1.head, b1.tail, b1.roll = (0.0, 0.0, 0.65), (-0.50, 0.0, 0.65), 0.0
    b2 = arm_data.edit_bones.new('upper')
    b2.head, b2.tail, b2.roll = (-0.50, 0.0, 0.65), (-1.40, 0.0, 0.65), 0.0
    b2.parent = b1
    bpy.ops.object.mode_set(mode='OBJECT')

    # 封闭蒙皮臂：三段四棱柱 (x = 0 -> -0.50 -> -0.95) 加四棱锥尖端 (-1.40, 0, 0.65)，
    # 尖端严格沿半径 0.90 m 圆弧运动，0° -> 90° 弯曲期间 X/Y 包围盒边界全 8 帧严格单调变化。
    r = 0.12
    xs = [0.0, -0.50, -0.95]
    verts = []
    for x in xs:
        verts.extend([
            (x, -r, 0.65 - r), (x, r, 0.65 - r),
            (x, r, 0.65 + r), (x, -r, 0.65 + r),
        ])
    tip = len(verts)
    verts.append((-1.40, 0.0, 0.65))
    faces = [(0, 3, 2, 1)]
    for s in range(len(xs) - 1):
        a, b = s * 4, (s + 1) * 4
        for k in range(4):
            k2 = (k + 1) % 4
            faces.append((a + k, a + k2, b + k2, b + k))
    last = (len(xs) - 1) * 4
    for k in range(4):
        k2 = (k + 1) % 4
        faces.append((last + k, last + k2, tip))

    mesh = bpy.data.meshes.new(name + '_mesh')
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    mesh_obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(mesh_obj)
    mesh_obj.parent = arm_obj

    vg_lower = mesh_obj.vertex_groups.new(name='lower')
    vg_lower.add(list(range(0, 8)), 1.0, 'REPLACE')
    vg_upper = mesh_obj.vertex_groups.new(name='upper')
    vg_upper.add(list(range(8, tip + 1)), 1.0, 'REPLACE')

    mod = mesh_obj.modifiers.new('Armature', 'ARMATURE')
    mod.object = arm_obj
    return arm_obj, mesh_obj


def make_mat(name, color, strength=1.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Base Color'].default_value = (*color, 1.0)
    bsdf.inputs['Emission Color'].default_value = (*color, 1.0)
    bsdf.inputs['Emission Strength'].default_value = strength
    return mat


def build(ctx):
    scene = bpy.context.scene
    bpy.ops.object.camera_add(location=(-0.55, -5.5, 0.45), rotation=(math.pi / 2, 0.0, 0.0))
    scene.camera = bpy.context.object
    cam = scene.camera.data
    cam.sensor_fit, cam.sensor_height, cam.lens = 'VERTICAL', 24.0, 35.0
    scene.cycles.max_bounces = 0
    scene.view_layers[0].cycles.use_denoising = False

    arm_obj, mesh_obj = build_two_bone_arm(scene, 'arm')
    mesh_obj.data.materials.append(make_mat('arm_mat', (0.25, 0.65, 0.90), 1.0))

    # 地面板顶面在 Blender Z = 0（北冥 Y = 0），Y ∈ [0.0, 0.60] 使弯曲臂前表面不被遮挡同时实穿地面板。
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(-0.70, 0.30, -0.20))
    ground = bpy.context.object
    ground.name = 'ground'
    ground.scale = (1.80, 0.60, 0.40)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    ground.data.materials.append(make_mat('ground_mat', (0.35, 0.35, 0.38), 0.6))

    lower_pb = arm_obj.pose.bones['lower']
    upper_pb = arm_obj.pose.bones['upper']

    def state(f):
        u = max(0.0, min(1.0, f / 7.0))
        theta = u * (math.pi / 2.0)
        q_bend = (math.cos(theta / 2.0), -math.sin(theta / 2.0), 0.0, 0.0)
        return {
            'pose_bones': {
                lower_pb: {'rotation_quaternion': (1.0, 0.0, 0.0, 0.0)},
                upper_pb: {'rotation_quaternion': q_bend},
            },
        }

    def meta(f):
        anim = arm_obj.animation_data
        assert anim is not None and anim.action is not None
        curves = (
            anim.action.layers[0].strips[0].channelbag(anim.action_slot).fcurves
            if getattr(anim.action, 'is_action_layered', False)
            else anim.action.fcurves
        )
        upper_curves = [c for c in curves if c.data_path == upper_pb.path_from_id('rotation_quaternion')]
        assert len(upper_curves) == 4, len(upper_curves)
        for c in upper_curves:
            assert [p.co.x for p in c.keyframe_points] == [f - 1, f, f + 1]
            assert all(p.interpolation == 'LINEAR' for p in c.keyframe_points)
        return {'readings': {'pose_curves': len(upper_curves)}}

    return {
        'entities': [
            {'name': 'arm', 'class': 'part', 'objects': [mesh_obj]},
            {'name': 'ground', 'class': 'part', 'objects': [ground]},
        ],
        'state': state,
        'meta': meta,
    }
`;

function clean(value, contract, schema) {
  const { schemaErrors, violations } = validate(value, contract, schema);
  assert.deepEqual(schemaErrors, []);
  assert.deepEqual(violations, {});
}

function rasterBoxes(ids, [width, height]) {
  const boxes = new Map();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const id = ids[y * width + x];
      if (id === 0) continue;
      let box = boxes.get(id);
      if (!box) boxes.set(id, (box = [x, y, x + 1, y + 1]));
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x + 1);
      box[3] = Math.max(box[3], y + 1);
    }
  }
  return boxes;
}

function iou(a, b) {
  const area = (box) => Math.max(0, box[2] - box[0]) * Math.max(0, box[3] - box[1]);
  const overlap =
    Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
    Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const denom = area(a) + area(b) - overlap;
  return denom > 0 ? overlap / denom : 0;
}

function runPython(body) {
  const run = spawnSync(
    process.execPath,
    [
      join(import.meta.dirname, '../../jobs/python/py.mjs'),
      '-I',
      '-B',
      '-c',
      `
import importlib.util, sys
from types import SimpleNamespace as NS
from unittest import TestCase
check = TestCase()
spec = importlib.util.spec_from_file_location('runtime', sys.argv[1])
rt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rt)
${body}`,
      join(import.meta.dirname, 'runtime.py'),
    ],
    { encoding: 'utf8' },
  );
  assert.equal(run.status, 0, run.error?.message ?? run.stderr);
  return run.stdout;
}

test('纯 Python：StateKernel 支持 pose_bones 与 PoseBone 通道、f-1/f/f+1 写入与清理纪律', () => {
  runPython(`
class ArmatureObj:
    def __init__(self):
        self.id_data = self
        self.curves = []
        self.animation_data = NS(action=NS(users=1, fcurves=self.curves))
        self.rotation_mode = 'XYZ'
    def path_from_id(self, p): return p
    def keyframe_insert(self, data_path, frame):
        line = next((c for c in self.curves if c.data_path == data_path), None)
        if line is None:
            line = NS(data_path=data_path, keyframe_points=[])
            self.curves.append(line)
        line.keyframe_points.append(NS(frame=frame, value=getattr(self, data_path), interpolation='BEZIER'))
        return True

class PoseBone:
    def __init__(self, arm, name):
        self.id_data = arm
        self.name = name
        self.rotation_mode = 'QUATERNION'
        self.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)
        self.location = (0.0, 0.0, 0.0)
        self.scale = (1.0, 1.0, 1.0)
    def path_from_id(self, p=None):
        return f'pose.bones["{self.name}"]' if p is None else f'pose.bones["{self.name}"].{p}'
    def keyframe_insert(self, data_path, frame):
        full = self.path_from_id(data_path)
        line = next((c for c in self.id_data.curves if c.data_path == full), None)
        if line is None:
            line = NS(data_path=full, keyframe_points=[])
            self.id_data.curves.append(line)
        line.keyframe_points.append(NS(frame=frame, value=getattr(self, data_path), interpolation='BEZIER'))
        return True

arm = ArmatureObj()
arm.keyframe_insert('rotation_mode', 99)
foreign = arm.curves[0]
lower = PoseBone(arm, 'lower')
upper = PoseBone(arm, 'upper')

log, sets = [], []
def state(t):
    log.append(t)
    return {
        'objects': {arm: {'location': (0.0, 0.0, float(t))}},
        'pose_bones': {
            lower: {'location': (0.0, 0.0, 0.0)},
            upper: {'rotation_quaternion': ((-1)**t, 0.0, 0.0, 0.0)},
        },
    }

k = rt.StateKernel(state)
scene = NS(frame_set=lambda f, subframe: sets.append((f, subframe)))
for f in (0, 5, 2, 0):
    log.clear()
    k.write(scene, f)
    assert log == [f - 1, f, f + 1] and sets[-1] == (f, 0)
    assert arm.curves[0] is foreign and foreign.keyframe_points[0].interpolation == 'BEZIER'
    paths = [c.data_path for c in arm.curves[1:]]
    assert set(paths) == {'location', 'pose.bones["lower"].location', 'pose.bones["upper"].rotation_quaternion'}
    for c in arm.curves[1:]:
        pts = c.keyframe_points
        assert [p.frame for p in pts] == log
        assert all(p.interpolation == 'LINEAR' for p in pts)
        if c.data_path == 'pose.bones["upper"].rotation_quaternion':
            assert len({p.value for p in pts}) == 1

# PoseBone 拒绝 hide_render / hide_viewport，也拒绝重复声明或跨字典混写旋转表示
with check.assertRaises(ValueError):
    rt._channels({'pose_bones': {upper: {'hide_render': True}}})
with check.assertRaises(ValueError):
    rt._channels({'objects': {upper: {'hide_viewport': True}}})
with check.assertRaises(ValueError):
    rt._channels({'objects': {upper: {'location': (0, 0, 0)}}, 'pose_bones': {upper: {'location': (0, 0, 0)}}})
with check.assertRaises(ValueError):
    rt._channels({
        'objects': {upper: {'rotation_euler': (0.1, 0.2, 0.3)}},
        'pose_bones': {upper: {'rotation_quaternion': (1.0, 0.0, 0.0, 0.0)}},
    })
# 即使两个独立包装对象指向同一骨架的同一根骨骼，跨字典混写旋转表示或重复通道也必须拒收
upper_alias = PoseBone(arm, 'upper')
with check.assertRaises(ValueError):
    rt._channels({
        'objects': {upper: {'rotation_euler': (0.1, 0.2, 0.3)}},
        'pose_bones': {upper_alias: {'rotation_quaternion': (1.0, 0.0, 0.0, 0.0)}},
    })
with check.assertRaises(ValueError):
    rt._channels({
        'objects': {upper: {'scale': (1.0, 1.0, 1.0)}},
        'pose_bones': {upper_alias: {'scale': (1.0, 1.0, 1.0)}},
    })
# 普通对象仅提供 hide_render 且不认 location 路径时不能被 _target_key 误伤；pose_bones 传入非 PoseBone 目标须报 ValueError
class HideOnlyObj:
    def __init__(self):
        self.id_data = self
    def path_from_id(self, p):
        if p != 'hide_render':
            raise ValueError('unsupported prop')
        return p
hide_only = HideOnlyObj()
assert rt._channels({'objects': {hide_only: {'hide_render': True}}}) == {(hide_only, 'hide_render'): True}
with check.assertRaises(ValueError):
    rt._channels({'pose_bones': {arm: {'location': (0, 0, 0)}}})
# PoseBone 直接放在 objects 中且只带变换属性也允许
ch = rt._channels({'objects': {upper: {'rotation_euler': (0.1, 0.2, 0.3)}}})
assert ch[upper, 'rotation_euler'] == (0.1, 0.2, 0.3)
`);
});

test('Blender：assets.load 暴露带骨骼 GLB 的 armatures，world_boxes 逐帧追踪蒙皮形变包围盒', requiresBlender, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'beiming-rigged-glb-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = join(root, 'check_glb_and_boxes.py');
  await writeFile(
    script,
    `
import importlib.util, json, math, os, sys
import bpy

out_dir = sys.argv[sys.argv.index('--') + 1]
here = sys.argv[sys.argv.index('--') + 2]

def load_mod(name):
    spec = importlib.util.spec_from_file_location('t_' + name, os.path.join(here, name + '.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

assets = load_mod('assets')
worker = load_mod('worker')

# 1. 程序化构建双骨蒙皮臂并导出为临时 GLB
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
arm_data = bpy.data.armatures.new('Rig')
arm_obj = bpy.data.objects.new('Rig', arm_data)
scene.collection.objects.link(arm_obj)
bpy.context.view_layer.objects.active = arm_obj
bpy.ops.object.mode_set(mode='EDIT')
b1 = arm_data.edit_bones.new('lower')
b1.head, b1.tail, b1.roll = (0.0, 0.0, 0.65), (-0.50, 0.0, 0.65), 0.0
b2 = arm_data.edit_bones.new('upper')
b2.head, b2.tail, b2.roll = (-0.50, 0.0, 0.65), (-1.40, 0.0, 0.65), 0.0
b2.parent = b1
bpy.ops.object.mode_set(mode='OBJECT')

r = 0.12
xs = [0.0, -0.50, -0.95]
verts = [(x, dy, 0.65 + dz) for x in xs for dy, dz in ((-r, -r), (r, -r), (r, r), (-r, r))]
tip = len(verts)
verts.append((-1.40, 0.0, 0.65))
faces = [(0, 3, 2, 1)]
for s in range(len(xs) - 1):
    a, b = s * 4, (s + 1) * 4
    for k in range(4):
        k2 = (k + 1) % 4
        faces.append((a + k, a + k2, b + k2, b + k))
last = (len(xs) - 1) * 4
for k in range(4):
    faces.append((last + k, last + (k + 1) % 4, tip))
mesh = bpy.data.meshes.new('Limb')
mesh.from_pydata(verts, [], faces)
mesh_obj = bpy.data.objects.new('Limb', mesh)
scene.collection.objects.link(mesh_obj)
mesh_obj.parent = arm_obj
mesh_obj.vertex_groups.new(name='lower').add(list(range(0, 8)), 1.0, 'REPLACE')
mesh_obj.vertex_groups.new(name='upper').add(list(range(8, tip + 1)), 1.0, 'REPLACE')
mod = mesh_obj.modifiers.new('Armature', 'ARMATURE')
mod.object = arm_obj

glb_path = os.path.join(out_dir, 'two_bone.glb')
bpy.ops.export_scene.gltf(filepath=glb_path, export_format='GLB')

# 2. 用 assets.load 重新载入该 GLB，验证 parts 只含可渲物体且 .armatures 暴露骨架
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
loaded = assets.load(glb_path, 'glb', 'hero', scene)
assert isinstance(loaded, dict)
assert list(loaded.keys()) == ['Limb'], list(loaded.keys())
assert list(loaded.armatures.keys()) == ['Rig'], list(loaded.armatures.keys())
limb = loaded['Limb']
rig = loaded.armatures['Rig']
assert limb.type == 'MESH' and rig.type == 'ARMATURE'
assert rig.name == 'hero.armature.Rig'
assert set(rig.pose.bones.keys()) == {'lower', 'upper'}

# 同时放一个刚体方块、带形态键的物体、带 Geometry Nodes 修改器的物体、毛发 CURVES 和零顶点网格
bpy.ops.mesh.primitive_cube_add(size=0.4, location=(1.0, 0.0, 0.2))
cube = bpy.context.object
cube.name = 'static_box'
bpy.ops.mesh.primitive_cube_add(size=0.2, location=(2.0, 0.0, 0.2))
sk_obj = bpy.context.object
sk_obj.name = 'morph_box'
sk_obj.shape_key_add(name='Basis')
bpy.ops.mesh.primitive_cube_add(size=0.2, location=(3.0, 0.0, 0.2))
gn_obj = bpy.context.object
gn_obj.name = 'gn_box'
gn_obj.modifiers.new('GN', 'NODES')
hair_data = bpy.data.hair_curves.new('Hair')
hair_obj = bpy.data.objects.new('hair_curves', hair_data)
scene.collection.objects.link(hair_obj)
empty_mesh_data = bpy.data.meshes.new('EmptyMesh')
empty_mesh_obj = bpy.data.objects.new('empty_mesh', empty_mesh_data)
scene.collection.objects.link(empty_mesh_obj)

assert worker._is_deforming(limb) is True
assert worker._is_deforming(sk_obj) is True
assert worker._is_deforming(gn_obj) is True
assert worker._is_deforming(cube) is False

# 验证 foreach_get 抛错时仍必然调用 to_mesh_clear()
cleared = []
class _BadVerts:
    def __len__(self): return 3
    def foreach_get(self, attr, buf): raise RuntimeError('injected foreach_get failure')
class _FakeEv:
    type = 'MESH'
    def to_mesh(self): return type('M', (), {'vertices': _BadVerts()})()
    def to_mesh_clear(self): cleared.append(True)
try:
    worker._evaluated_local_points(_FakeEv())
    raise AssertionError('expected RuntimeError')
except RuntimeError as exc:
    assert 'injected' in str(exc)
assert cleared == [True], cleared

# 验证 load_rigged 助手同样返回 parts 与 armatures，且带 glTF_not_exported.body 集合的资产不会被误删
rigged_bundle = assets.load_rigged(glb_path, 'glb', 'copy', scene)
assert list(rigged_bundle['parts'].keys()) == ['Limb']
assert list(rigged_bundle['armatures'].keys()) == ['Rig']

# 验证多场景 GLB 中名为 glTF_not_exported.body 的场景集合里的合法网格不会被误删
bpy.ops.wm.read_factory_settings(use_empty=True)
s_main = bpy.context.scene
s_main.name = 'MainScene'
bpy.ops.mesh.primitive_cube_add(size=0.4, location=(0.0, 0.0, 0.2))
bpy.context.object.name = 'MainPart'
s_extra = bpy.data.scenes.new('glTF_not_exported.body')
extra_mesh = bpy.data.meshes.new('BodyMesh')
extra_mesh.from_pydata([(0.0, 0.0, 0.0), (0.5, 0.0, 0.0), (0.0, 0.5, 0.0)], [], [(0, 1, 2)])
extra_obj = bpy.data.objects.new('BodyPart', extra_mesh)
s_extra.collection.objects.link(extra_obj)
multi_glb = os.path.join(out_dir, 'multi_scene.glb')
bpy.ops.export_scene.gltf(filepath=multi_glb, export_format='GLB', use_active_scene=False)
bpy.ops.wm.read_factory_settings(use_empty=True)
multi_loaded = assets.load(multi_glb, 'glb', 'keep', bpy.context.scene)
assert sorted(multi_loaded.keys()) == ['BodyPart', 'MainPart'], list(multi_loaded.keys())

# 重新载入刚保存的 GLB 进行 world_boxes 实测（含 CURVES、零顶点网格、show_viewport=False/show_render=True 渲染态蒙皮对照）
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
loaded = assets.load(glb_path, 'glb', 'hero', scene)
limb = loaded['Limb']
rig = loaded.armatures['Rig']
bpy.ops.mesh.primitive_cube_add(size=0.4, location=(1.0, 0.0, 0.2))
cube = bpy.context.object
cube.name = 'static_box'
hair_data = bpy.data.hair_curves.new('Hair')
hair_obj = bpy.data.objects.new('hair_curves', hair_data)
scene.collection.objects.link(hair_obj)
empty_mesh_data = bpy.data.meshes.new('EmptyMesh')
empty_mesh_obj = bpy.data.objects.new('empty_mesh', empty_mesh_data)
scene.collection.objects.link(empty_mesh_obj)

# 3. 给导入骨架写 0° → 90° 关键帧并实测 world_boxes 逐帧形变（同时校验无临时网格泄漏）
upper = rig.pose.bones['upper']
upper.rotation_mode = 'QUATERNION'
for f in range(-1, 9):
    u = max(0.0, min(1.0, f / 7.0))
    theta = u * (math.pi / 2.0)
    upper.rotation_quaternion = (math.cos(theta / 2.0), -math.sin(theta / 2.0), 0.0, 0.0)
    upper.keyframe_insert(data_path='rotation_quaternion', frame=f)

entities = [
    {'name': 'hero.Limb', '_objects': [limb.name]},
    {'name': 'static_box', '_objects': [cube.name]},
    {'name': 'static_plus_empty', '_objects': [cube.name, empty_mesh_obj.name]},
    {'name': 'hair', '_objects': [hair_obj.name]},
]
meshes_before = len(bpy.data.meshes)
boxes = worker.world_boxes(scene, entities, 8)
assert len(bpy.data.meshes) == meshes_before, (meshes_before, len(bpy.data.meshes))
# 零顶点网格不能把原点 (0,0,0) 拉进同实体的刚体包围盒
assert boxes['static_plus_empty'] == boxes['static_box']
assert len(boxes['hair']) == 10 and all(b is not None and len(b) == 6 for b in boxes['hair'])

# 4. 对照测试：Armature 修改器 show_viewport=False, show_render=True 仍必须按 RENDER 依赖图产出相同形变包围盒且不改 show_viewport
arm_mod = next(m for m in limb.modifiers if m.type == 'ARMATURE')
arm_mod.show_viewport = False
arm_mod.show_render = True
assert worker._is_deforming(limb) is True
boxes_render_only = worker.world_boxes(scene, [{'name': 'hero.Limb', '_objects': [limb.name]}], 8)
assert arm_mod.show_viewport is False and arm_mod.show_render is True
assert boxes_render_only['hero.Limb'] == boxes['hero.Limb']

# 反对照：show_viewport=True, show_render=False 渲染期未启用蒙皮，包围盒保持静止且保持 _is_deforming 为真以覆盖关键帧切换
arm_mod.show_viewport = True
arm_mod.show_render = False
assert worker._is_deforming(limb) is True
boxes_vp_only = worker.world_boxes(scene, [{'name': 'hero.Limb', '_objects': [limb.name]}], 8)
assert arm_mod.show_viewport is True and arm_mod.show_render is False
assert boxes_vp_only['hero.Limb'][8] == boxes_vp_only['hero.Limb'][1]

# 4b. 关键帧切换 show_render（f=0..2 为 False，f=3..7 切 True）：首帧为 False 也必须逐帧跟随形变
arm_mod.show_viewport = False
arm_mod.show_render = False
arm_mod.keyframe_insert(data_path='show_render', frame=0)
arm_mod.show_render = True
arm_mod.keyframe_insert(data_path='show_render', frame=3)
ad = limb.animation_data
for g in (
    [s.channelbag(ad.action_slot).fcurves for l in ad.action.layers for s in l.strips]
    if getattr(ad.action, 'is_action_layered', False)
    else [ad.action.fcurves]
):
    for fc in g:
        if fc.data_path.endswith('.show_render'):
            for kp in fc.keyframe_points:
                kp.interpolation = 'CONSTANT'
boxes_anim_sr = worker.world_boxes(scene, [{'name': 'hero.Limb', '_objects': [limb.name]}], 8)
# f=0, 1, 2 渲染态关闭蒙皮（与静止 T-pose 一致），f=3..7 渲染态开启蒙皮（与完整形变一致）
assert boxes_anim_sr['hero.Limb'][1] == boxes_vp_only['hero.Limb'][1]
assert boxes_anim_sr['hero.Limb'][3] == boxes_vp_only['hero.Limb'][1]
assert boxes_anim_sr['hero.Limb'][4] == boxes['hero.Limb'][4]
assert boxes_anim_sr['hero.Limb'][8] == boxes['hero.Limb'][8]
limb.animation_data_clear()
arm_mod.show_viewport = True
arm_mod.show_render = True

# 4c. Geometry Nodes Is Viewport 回归：视口为空网格、终渲输出 2×2×2 立方体，world_boxes 必须从 RENDER 依赖图拿到非空精确包围盒
bpy.ops.mesh.primitive_cube_add(size=0.2, location=(0.0, 0.0, 0.0))
gn_vp = bpy.context.object
gn_vp.name = 'gn_is_viewport'
gn_mod = gn_vp.modifiers.new('GN', 'NODES')
gn_tree = bpy.data.node_groups.new('IsViewportProbeTree', 'GeometryNodeTree')
gn_tree.interface.new_socket(name='Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
gn_tree.interface.new_socket(name='Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
gn_mod.node_group = gn_tree
n_out = gn_tree.nodes.new('NodeGroupOutput')
n_vp = gn_tree.nodes.new('GeometryNodeIsViewport')
n_cube = gn_tree.nodes.new('GeometryNodeMeshCube')
n_cube.inputs['Size'].default_value = (2.0, 2.0, 2.0)
n_sw = gn_tree.nodes.new('GeometryNodeSwitch')
n_sw.input_type = 'GEOMETRY'
gn_tree.links.new(n_vp.outputs['Is Viewport'], n_sw.inputs['Switch'])
gn_tree.links.new(n_cube.outputs['Mesh'], n_sw.inputs['False'])
gn_tree.links.new(n_sw.outputs['Output'], n_out.inputs['Geometry'])
# 确认视口依赖图确实产出 0 顶点（正反对照）
bpy.context.view_layer.update()
assert worker._evaluated_local_points(gn_vp.evaluated_get(bpy.context.evaluated_depsgraph_get())) is None
boxes_gn = worker.world_boxes(scene, [{'name': 'gn_is_viewport', '_objects': [gn_vp.name]}], 2)
assert len(boxes_gn['gn_is_viewport']) == 4
for b in boxes_gn['gn_is_viewport']:
    assert b is not None and all(abs(a - e) < 1e-4 for a, e in zip(b, [-1.0, -1.0, -1.0, 1.0, 1.0, 1.0])), b

# 5. 两个 Armature 共享同一分槽 Action、同名骨骼且旋转模式不同（XYZ Euler vs QUATERNION），验证写键与跨帧 query_pose 切换旋转模式后完整恢复
runtime = load_mod('runtime')
rig_b_loaded = assets.load(glb_path, 'glb', 'twin', scene)
limb_b = rig_b_loaded['Limb']
rig_b = rig_b_loaded.armatures['Rig']
pb_a = rig.pose.bones['upper']
pb_b = rig_b.pose.bones['upper']
# 让两个 Armature 故意共享同一分槽 Action
shared_action = rig.animation_data.action
rig_b.animation_data_create()
rig_b.animation_data.action = shared_action
if getattr(shared_action, 'is_action_layered', False):
    slot_b = shared_action.slots.new(id_type='OBJECT', name='twin_slot')
    rig_b.animation_data.action_slot = slot_b
assert shared_action.users >= 2

# 确认跨字典混写 matrix + rotation_euler 在真实 Blender 下也拒收
try:
    runtime._channels({
        'objects': {pb_a: {'rotation_euler': (0.0, 0.0, 0.0)}},
        'pose_bones': {pb_a: {'matrix': [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]}},
    })
    raise AssertionError('expected ValueError for mixed matrix and rotation_euler')
except ValueError:
    pass

def dual_state(f):
    u = max(0.0, min(1.0, f / 7.0))
    theta = u * (math.pi / 2.0)
    return {
        'pose_bones': {
            pb_a: {'rotation_euler': (-theta, 0.0, 0.0)},
            pb_b: {'rotation_quaternion': (math.cos(theta / 2.0), -math.sin(theta / 2.0), 0.0, 0.0)},
        },
    }

dual_kernel = runtime.StateKernel(dual_state)
dual_kernel.write(scene, 2)
# 按 Blender ID 指针与名称确认共享 Action 已真正拆分为两个独立 ID
act_a, act_b = rig.animation_data.action, rig_b.animation_data.action
assert act_a != act_b and act_a.as_pointer() != act_b.as_pointer() and act_a.name != act_b.name
assert pb_a.rotation_mode == 'XYZ' and pb_b.rotation_mode == 'QUATERNION'

def _tip_ymin(obj):
    deps = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(deps)
    pts = worker._evaluated_local_points(ev)
    lo, _hi = worker._world_minmax(pts, ev.matrix_world)
    return float(lo[1])

y_a_f2 = _tip_ymin(limb)
y_b_f2 = _tip_ymin(limb_b)
assert abs(y_a_f2 - y_b_f2) < 1e-4, (y_a_f2, y_b_f2)

# 在 query_pose 期间故意用相反的旋转模式驱动两根骨骼（pb_a 切 QUATERNION、pb_b 切 XYZ Euler），验证退出后完整恢复
def swapped_mode_state(f):
    u = max(0.0, min(1.0, f / 7.0))
    theta = u * (math.pi / 2.0)
    return {
        'pose_bones': {
            pb_a: {'rotation_quaternion': (math.cos(theta / 2.0), -math.sin(theta / 2.0), 0.0, 0.0)},
            pb_b: {'rotation_euler': (-theta, 0.0, 0.0)},
        },
    }

swapped_kernel = runtime.StateKernel(swapped_mode_state)
with swapped_kernel.query_pose(scene, 7):
    assert pb_a.rotation_mode == 'QUATERNION' and pb_b.rotation_mode == 'XYZ'
    y_a_f7 = _tip_ymin(limb)
    y_b_f7 = _tip_ymin(limb_b)
    assert y_a_f7 < -0.2 and y_b_f7 < -0.2, (y_a_f7, y_b_f7)
    assert abs(y_a_f7 - y_b_f7) < 1e-4, (y_a_f7, y_b_f7)

# 退出 query_pose 后必须完整恢复原帧 (2) 姿态、各自原旋转模式、独立 Action ID 及 [1, 2, 3] F-Curve
assert scene.frame_current == 2
assert rig.animation_data.action.as_pointer() == act_a.as_pointer()
assert rig_b.animation_data.action.as_pointer() == act_b.as_pointer()
assert pb_a.rotation_mode == 'XYZ' and pb_b.rotation_mode == 'QUATERNION'
assert abs(_tip_ymin(limb) - y_a_f2) < 1e-4
assert abs(_tip_ymin(limb_b) - y_b_f2) < 1e-4
for owner, bone, prop, expected_n in (
    (rig, pb_a, 'rotation_euler', 3),
    (rig_b, pb_b, 'rotation_quaternion', 4),
):
    curves = [c for g in runtime._curve_groups(owner.animation_data) for c in g if c.data_path == bone.path_from_id(prop)]
    assert len(curves) == expected_n, (owner.name, len(curves))
    for c in curves:
        assert [p.co.x for p in c.keyframe_points] == [1.0, 2.0, 3.0]
        assert all(p.interpolation == 'LINEAR' for p in c.keyframe_points)

with open(os.path.join(out_dir, 'boxes.json'), 'w', encoding='utf-8') as fp:
    json.dump(boxes, fp)
`,
  );

  // worker.py 装载时读 '--' 后第一项为 SCRATCH 并在顶层读 stdin，传入空输入使其立退
  const run = spawnSync(
    BLENDER,
    ['-b', '-noaudio', '--factory-startup', '--python', script, '--', root, import.meta.dirname],
    { encoding: 'utf8', input: '', timeout: 120000 },
  );
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const boxes = JSON.parse(await readFile(join(root, 'boxes.json'), 'utf8'));
  // world_boxes 返回帧 -1 .. frames（共 frames + 2 = 10 项），索引 f + 1 对应帧 f
  assert.equal(boxes['hero.Limb'].length, 10);
  const frameBoxes = FRAMES.map((f) => boxes['hero.Limb'][f + 1]);
  // 验证第 0 帧到第 7 帧：北冥 Y 下界（高度）严格单调下降，且臂端 X 下界严格单调收拢
  for (let i = 1; i < frameBoxes.length; i++) {
    assert.ok(
      frameBoxes[i][1] < frameBoxes[i - 1][1] - 1e-3,
      `world_boxes Y 下界应单调下降：f=${i - 1} (${frameBoxes[i - 1][1]}) -> f=${i} (${frameBoxes[i][1]})`,
    );
    assert.ok(
      frameBoxes[i][0] > frameBoxes[i - 1][0] + 1e-3,
      `world_boxes X 下界应单调收拢：f=${i - 1} (${frameBoxes[i - 1][0]}) -> f=${i} (${frameBoxes[i][0]})`,
    );
  }
  assert.ok(frameBoxes[0][0] < -1.39 && frameBoxes[7][0] > -0.63, `X 下界应从 -1.40 收拢至 -0.62，实际 ${frameBoxes[0][0]} -> ${frameBoxes[7][0]}`);
  assert.ok(frameBoxes[0][1] > 0.5, `T-pose 第 0 帧 Y 下界应 > 0.5 m，实际 ${frameBoxes[0][1]}`);
  assert.ok(frameBoxes[7][1] < -0.2, `90° 弯曲第 7 帧 Y 下界应 < -0.2 m，实际 ${frameBoxes[7][1]}`);
  // 刚体方块保持不变
  for (let i = 1; i < boxes.static_box.length; i++) {
    assert.deepEqual(boxes.static_box[i], boxes.static_box[0]);
  }
  t.diagnostic(`world_boxes f0.yMin=${frameBoxes[0][1].toFixed(4)} -> f7.yMin=${frameBoxes[7][1].toFixed(4)}`);
});

test('Cycles 端到端带骨骼角色镜头：8 帧全层、蒙皮真值与 IoU ≥ 0.95、乱序逐位一致、碰撞查询正反对照', requiresBlender, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'beiming-rigged-shot-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, SHOT.entry), RIGGED_ENTRY);

  async function renderFrame(session, workspace, f) {
    const want = [...Object.keys(CHANNELS), 'meta'];
    const { meta, layers } = await session.render(f, { samples: 4, denoise: 'none', shutter: { angleDeg: 0, samples: 1 } }, want);
    clean(meta);
    const [w, h] = SIZE;
    assert.deepEqual(Object.keys(layers).sort(), Object.keys(CHANNELS).sort());
    const hashes = {};
    const pixels = {};
    for (const [name, components] of Object.entries(CHANNELS)) {
      const ref = layers[name];
      clean(ref, 'source', 'layer-ref.schema.json');
      assert.deepEqual([ref.shape, ref.components], [[h, w, components.length], components]);
      const bytes = await readFile(join(workspace, ref.file));
      assert.equal(bytes.length, w * h * components.length * 4);
      hashes[name] = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
      assert.equal(ref.hash, hashes[name]);
      const Typed = name === 'objectId' ? Uint32Array : Float32Array;
      const arr = new Typed(bytes.buffer, bytes.byteOffset, bytes.length / 4);
      pixels[name] = arr;
      if (name !== 'objectId') {
        let nonZero = 0;
        for (let i = 0; i < arr.length; i++) {
          assert.ok(Number.isFinite(arr[i]), `帧 ${f} 层 ${name} 含非有限值 ${arr[i]}`);
          if (arr[i] !== 0) nonZero++;
        }
        assert.ok(nonZero > 0, `帧 ${f} 层 ${name} 全零`);
      }
    }
    assert.equal(meta.hash.color, hashes.color);
    const boxes = rasterBoxes(pixels.objectId, SIZE);
    const arm = meta.entities.find((e) => e.name === 'arm');
    assert.ok(arm, '缺少 arm 实体');
    const maskBox = boxes.get(arm.id);
    assert.ok(maskBox, `帧 ${f} objectId 掩码中未见 arm (id=${arm.id})`);
    const score = iou(maskBox, arm.bbox2d);
    assert.ok(score >= 0.95, `帧 ${f} arm bbox2d 与 objectId 掩码 IoU=${score.toFixed(4)} < 0.95`);
    const { timing, ...deterministic } = meta;
    assert.ok(timing.renderMs > 0);
    return { hashes, meta: deterministic, arm, iou: score };
  }

  const orderedRef = new Map();
  const bbox3dByFrame = [];
  let minIou = 1;

  // 1. 顺序连渲 8 帧 + 逐帧 query('bbox3d') + 第 0 帧与第 7 帧碰撞正反对照
  {
    const workspace = join(root, 'ordered');
    const src = await startSource({ device: 'cpu', limitMs: 120000 });
    try {
      const session = await src.open(INPUT, { filmDir: root, workspace, tier: 'final', lock: null });
      try {
        for (const f of FRAMES) {
          const snap = await renderFrame(session, workspace, f);
          orderedRef.set(f, { hashes: snap.hashes, meta: snap.meta });
          minIou = Math.min(minIou, snap.iou);

          const qBox = await session.query(f, { kind: 'bbox3d', of: ['arm'] });
          assert.equal(qBox.items.length, 1);
          const box = qBox.items[0].at;
          bbox3dByFrame.push(box);
          // query('bbox3d') 应与 meta.entities[arm].bbox3d 一致
          for (let k = 0; k < 6; k++) {
            assert.ok(
              Math.abs(box[k] - snap.arm.bbox3d[k]) < 1e-4,
              `帧 ${f} bbox3d[${k}] 不一致：query=${box[k]} meta=${snap.arm.bbox3d[k]}`,
            );
          }
        }

        // 单调形变真值检查（帧 0 -> 帧 7）
        for (let i = 1; i < bbox3dByFrame.length; i++) {
          assert.ok(
            bbox3dByFrame[i][1] < bbox3dByFrame[i - 1][1] - 1e-3,
            `query('bbox3d') Y 下界应单调下降：f=${i - 1} (${bbox3dByFrame[i - 1][1]}) -> f=${i} (${bbox3dByFrame[i][1]})`,
          );
          assert.ok(
            bbox3dByFrame[i][0] > bbox3dByFrame[i - 1][0] + 1e-3,
            `query('bbox3d') X 下界应单调收拢：f=${i - 1} (${bbox3dByFrame[i - 1][0]}) -> f=${i} (${bbox3dByFrame[i][0]})`,
          );
        }
        assert.ok(
          bbox3dByFrame[0][0] < -1.39 && bbox3dByFrame[7][0] > -0.63,
          `query('bbox3d') X 下界应从 -1.40 收拢至 -0.62，实际 ${bbox3dByFrame[0][0]} -> ${bbox3dByFrame[7][0]}`,
        );

        // 碰撞查询感知蒙皮形变：第 0 帧（T-pose）vs 第 7 帧（90° 弯折穿地）正反对照
        const below0 = await session.query(0, { kind: 'belowGround', of: ['arm'] });
        const below7 = await session.query(7, { kind: 'belowGround', of: ['arm'] });
        assert.equal(below0.items.length, 0, `T-pose 第 0 帧不应穿地，实际 ${JSON.stringify(below0.items)}`);
        assert.equal(below7.items.length, 1, `90° 弯曲第 7 帧应触发 belowGround`);
        assert.ok(below7.items[0].value > 0.2, `第 7 帧穿地深度应 > 0.2 m，实际 ${below7.items[0].value}`);

        const contact0 = await session.query(0, { kind: 'contact', of: ['arm'], against: ['ground'] });
        const contact7 = await session.query(7, { kind: 'contact', of: ['arm'], against: ['ground'] });
        assert.equal(contact0.items.length, 1);
        assert.equal(contact7.items.length, 1);
        assert.ok(contact0.items[0].value > 0.5, `T-pose 第 0 帧离地间隙应 > 0.5 m，实际 ${contact0.items[0].value}`);
        assert.ok(contact7.items[0].value <= 1e-5, `90° 弯曲第 7 帧应与地面接触（gap ≈ 0），实际 ${contact7.items[0].value}`);

        t.diagnostic(
          `minIoU=${minIou.toFixed(4)} bbox3d.yMin: ${bbox3dByFrame[0][1].toFixed(4)} -> ${bbox3dByFrame[7][1].toFixed(4)}, ` +
            `contact: f0=${contact0.items[0].value.toFixed(4)}m f7=${contact7.items[0].value.toFixed(4)}m, below7=${below7.items[0].value.toFixed(4)}m`,
        );
      } finally {
        await session.close();
      }
    } finally {
      await src.stop();
    }
  }

  // 2. 乱序连渲 8 帧：每帧四层 SHA-256 与确定性元数据均与顺序连渲逐位一致
  {
    const workspace = join(root, 'shuffled');
    const src = await startSource({ device: 'cpu', limitMs: 120000 });
    try {
      const session = await src.open(INPUT, { filmDir: root, workspace, tier: 'final', lock: null });
      try {
        for (const f of SHUFFLED) {
          const snap = await renderFrame(session, workspace, f);
          assert.deepEqual({ hashes: snap.hashes, meta: snap.meta }, orderedRef.get(f), `乱序渲帧 ${f} 偏离顺序基线`);
        }
      } finally {
        await session.close();
      }
    } finally {
      await src.stop();
    }
  }

  // 3. 独立单帧跳渲（首、中、尾关键帧）：与顺序/乱序四层 SHA-256 及元数据逐位一致
  for (const f of [0, 3, 7]) {
    const workspace = join(root, `single-${f}`);
    const src = await startSource({ device: 'cpu', limitMs: 120000 });
    try {
      const session = await src.open(INPUT, { filmDir: root, workspace, tier: 'final', lock: null });
      try {
        const snap = await renderFrame(session, workspace, f);
        assert.deepEqual({ hashes: snap.hashes, meta: snap.meta }, orderedRef.get(f), `单帧跳渲帧 ${f} 偏离顺序基线`);
      } finally {
        await session.close();
      }
    } finally {
      await src.stop();
    }
  }
});
