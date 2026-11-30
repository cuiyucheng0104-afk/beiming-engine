import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CALIB_DIR, checkFormat, checkScene, checkUnits, loadScenes, project } from './check.mjs';
import { calibShot } from './shot-three.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../..');
const PY_ENTRY = join(REPO_ROOT, 'tools/env/py.mjs');
const SHOT_BLENDER_PATH = join(HERE, 'shot_blender.py');
const allScenes = loadScenes(CALIB_DIR, { all: true });
const cloneScene = (name) => structuredClone(allScenes.find((s) => s.name === name).scene);

function makeMockThree() {
  class Color {
    constructor() { this.rgb = [0, 0, 0]; }
    setRGB(r, g, b) { this.rgb = [r, g, b]; return this; }
  }
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(v) { return this.set(v.x, v.y, v.z); }
    sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
    add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
    addScaledVector(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
    normalize() {
      const len = Math.hypot(this.x, this.y, this.z);
      if (len > 0) { this.x /= len; this.y /= len; this.z /= len; }
      return this;
    }
    applyQuaternion(q) {
      const { x, y, z } = this;
      const { x: qx, y: qy, z: qz, w: qw } = q;
      const ix = qw * x + qy * z - qz * y;
      const iy = qw * y + qz * x - qx * z;
      const iz = qw * z + qx * y - qy * x;
      const iw = -qx * x - qy * y - qz * z;
      this.x = ix * qw + iw * -qx + iy * -qz - iz * -qy;
      this.y = iy * qw + iw * -qy + iz * -qx - ix * -qz;
      this.z = iz * qw + iw * -qz + ix * -qy - iy * -qx;
      return this;
    }
  }
  class Quaternion {
    constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; }
    setFromAxisAngle(axis, angle) {
      const half = angle / 2, s = Math.sin(half);
      this.x = axis.x * s; this.y = axis.y * s; this.z = axis.z * s; this.w = Math.cos(half);
      return this;
    }
    copy(q) { this.x = q.x; this.y = q.y; this.z = q.z; this.w = q.w; return this; }
    multiply(q) {
      const ax = this.x, ay = this.y, az = this.z, aw = this.w;
      const bx = q.x, by = q.y, bz = q.z, bw = q.w;
      this.x = ax * bw + aw * bx + ay * bz - az * by;
      this.y = ay * bw + aw * by + az * bx - ax * bz;
      this.z = az * bw + aw * bz + ax * by - ay * bx;
      this.w = aw * bw - ax * bx - ay * by - az * bz;
      return this;
    }
  }
  class Scene { constructor() { this.children = []; } add(o) { this.children.push(o); } }
  class PerspectiveCamera {
    constructor(...args) { this.args = args; this.position = new Vector3(); this.up = new Vector3(0, 1, 0); }
    lookAt(x, y, z) { this.target = [x, y, z]; }
  }
  class Geom { constructor(kind, args) { this.kind = kind; this.args = args; } dispose() {} }
  class BoxGeometry extends Geom { constructor(...args) { super('box', args); } }
  class PlaneGeometry extends Geom { constructor(...args) { super('plane', args); } }
  class SphereGeometry extends Geom { constructor(...args) { super('sphere', args); } }
  class CylinderGeometry extends Geom { constructor(...args) { super('cylinder', args); } }
  class Mat {
    constructor(kind, opts) { this.kind = kind; this.opts = opts; this.color = new Color(); this.emissive = new Color(); }
    dispose() {}
  }
  class MeshStandardMaterial extends Mat { constructor(opts) { super('standard', opts); } }
  class MeshBasicMaterial extends Mat { constructor(opts) { super('basic', opts); } }
  class Mesh {
    constructor(geometry, material) {
      this.geometry = geometry;
      this.material = material;
      this.position = new Vector3();
      this.quaternion = new Quaternion();
    }
  }
  class PointLight {
    constructor(color, intensity, distance, decay) {
      this.color = color; this.intensity = intensity; this.distance = distance; this.decay = decay;
      this.position = new Vector3();
    }
  }
  return {
    Scene, Color, PerspectiveCamera, BoxGeometry, PlaneGeometry, SphereGeometry, CylinderGeometry,
    MeshStandardMaterial, MeshBasicMaterial, Mesh, PointLight, Vector3, Quaternion,
    FrontSide: 0, DoubleSide: 2,
  };
}

function runBlenderMockPython(body, envExtra = {}) {
  const harness = `
import json, math, os, runpy, sys, types

# 无 numpy 环境时提供最小线性代数替代，有真实 numpy 则直接用真实 numpy
try:
    import numpy as _real_np
except ImportError:
    class _Arr:
        def __init__(self, data):
            if isinstance(data, _Arr):
                data = data.tolist()
            if isinstance(data, (list, tuple)) and data and isinstance(data[0], (list, tuple, _Arr)):
                self._d = [[float(x) for x in (r.tolist() if isinstance(r, _Arr) else r)] for r in data]
                self.ndim = 2
            else:
                self._d = [float(x) for x in data]
                self.ndim = 1
        def tolist(self):
            return [list(r) for r in self._d] if self.ndim == 2 else list(self._d)
        def __iter__(self):
            return iter(self._d)
        def __len__(self):
            return len(self._d)
        def __getitem__(self, idx):
            return self._d[idx]
        def __setitem__(self, idx, val):
            if isinstance(idx, tuple):
                rs, cs = idx
                rows = range(*rs.indices(len(self._d))) if isinstance(rs, slice) else [rs]
                if isinstance(cs, slice):
                    cols = range(*cs.indices(len(self._d[0])))
                    src = val.tolist() if isinstance(val, _Arr) else val
                    for ri, r in enumerate(rows):
                        for ci, c in enumerate(cols):
                            self._d[r][c] = float(src[ri][ci])
                else:
                    src = val.tolist() if isinstance(val, _Arr) else val
                    for ri, r in enumerate(rows):
                        self._d[r][cs] = float(src[ri])
                return
            self._d[idx] = val
        def __neg__(self):
            return _Arr([[-x for x in r] for r in self._d]) if self.ndim == 2 else _Arr([-x for x in self._d])
        def _bin(self, other, fn):
            if isinstance(other, (int, float)):
                return _Arr([[fn(x, other) for x in r] for r in self._d]) if self.ndim == 2 else _Arr([fn(x, other) for x in self._d])
            o = _Arr(other)
            if self.ndim == 2:
                return _Arr([[fn(self._d[i][j], o._d[i][j]) for j in range(len(self._d[0]))] for i in range(len(self._d))])
            return _Arr([fn(self._d[i], o._d[i]) for i in range(len(self._d))])
        def __add__(self, o): return self._bin(o, lambda a, b: a + b)
        def __sub__(self, o): return self._bin(o, lambda a, b: a - b)
        def __mul__(self, o): return self._bin(o, lambda a, b: a * b)
        def __rmul__(self, o): return self._bin(o, lambda a, b: b * a)
        def __truediv__(self, o):
            def safe_div(a, b):
                if b == 0.0:
                    return math.nan if a == 0.0 else math.copysign(math.inf, a)
                return a / b
            return self._bin(o, safe_div)
        def __matmul__(self, other):
            o = _Arr(other)
            if self.ndim == 2 and o.ndim == 1:
                return _Arr([sum(r[k] * o._d[k] for k in range(len(r))) for r in self._d])
            if self.ndim == 2 and o.ndim == 2:
                cols = len(o._d[0])
                return _Arr([[sum(self._d[i][k] * o._d[k][j] for k in range(len(o._d))) for j in range(cols)] for i in range(len(self._d))])
            raise NotImplementedError
    _np = types.ModuleType('numpy')
    _np.array = lambda data, dtype=None: _Arr(data)
    _np.eye = lambda n: _Arr([[1.0 if i == j else 0.0 for j in range(n)] for i in range(n)])
    _np.cross = lambda a, b: _Arr([
        (a[1]*b[2] - a[2]*b[1]),
        (a[2]*b[0] - a[0]*b[2]),
        (a[0]*b[1] - a[1]*b[0]),
    ])
    _np.column_stack = lambda cols: _Arr([[cols[j][i] for j in range(len(cols))] for i in range(len(cols[0]))])
    _linalg = types.SimpleNamespace(norm=lambda v: math.sqrt(sum(float(x) * float(x) for x in (_Arr(v)._d if isinstance(v, _Arr) else v))))
    _np.linalg = _linalg
    sys.modules['numpy'] = _np

class _Vert:
    def __init__(self, co): self.co = tuple(co)

class _Face:
    def __init__(self, verts):
        self.verts = list(verts)
        self.smooth = False

class _Edge:
    def __init__(self, verts, link_faces):
        self.verts = list(verts)
        self.link_faces = list(link_faces)
        self.smooth = True

class _BMesh:
    def __init__(self):
        self.verts = []
        self.edges = []
        self.faces = []
        self.freed = False
    def to_mesh(self, data):
        data.bm_snapshot = {
            'faces': [{'verts': len(f.verts), 'smooth': f.smooth} for f in self.faces],
            'edges': [{'link_verts': [len(f.verts) for f in e.link_faces], 'smooth': e.smooth} for e in self.edges],
        }
    def free(self):
        self.freed = True

class _BMeshOps:
    @staticmethod
    def create_cube(bm, size=1):
        vs = [_Vert((0, 0, 0)) for _ in range(8)]
        bm.verts.extend(vs)
        for _ in range(6):
            bm.faces.append(_Face(vs[:4]))
    @staticmethod
    def scale(bm, vec=None, verts=None):
        pass
    @staticmethod
    def create_uvsphere(bm, u_segments=128, v_segments=64, radius=1.0):
        vs = [_Vert((0, 0, 0)) for _ in range(4)]
        bm.verts.extend(vs)
        bm.faces.append(_Face(vs))
    @staticmethod
    def create_cone(bm, cap_ends=True, segments=128, radius1=1.0, radius2=1.0, depth=1.0):
        top = [_Vert((radius1 * math.cos(2 * math.pi * i / segments), radius1 * math.sin(2 * math.pi * i / segments), depth / 2)) for i in range(segments)]
        bot = [_Vert((radius2 * math.cos(2 * math.pi * i / segments), radius2 * math.sin(2 * math.pi * i / segments), -depth / 2)) for i in range(segments)]
        bm.verts.extend(top + bot)
        side_faces = []
        for i in range(segments):
            j = (i + 1) % segments
            side_faces.append(_Face([bot[i], bot[j], top[j], top[i]]))
        bm.faces.extend(side_faces)
        cap_top = _Face(top) if cap_ends else None
        cap_bot = _Face(list(reversed(bot))) if cap_ends else None
        if cap_ends:
            bm.faces.extend([cap_top, cap_bot])
        # 侧面竖边（连两块侧面四边形）+ 上下端面边（各连一块侧面与一块端面）
        for i in range(segments):
            prev = (i - 1) % segments
            bm.edges.append(_Edge([bot[i], top[i]], [side_faces[prev], side_faces[i]]))
            if cap_ends:
                j = (i + 1) % segments
                bm.edges.append(_Edge([top[i], top[j]], [side_faces[i], cap_top]))
                bm.edges.append(_Edge([bot[i], bot[j]], [side_faces[i], cap_bot]))
    @staticmethod
    def rotate(bm, verts=None, matrix=None):
        pass

_bmesh = types.ModuleType('bmesh')
_bmesh.new = _BMesh
_bmesh.ops = _BMeshOps
sys.modules['bmesh'] = _bmesh

class _Matrix:
    def __init__(self, rows): self.rows = rows
    @staticmethod
    def Rotation(angle, size, axis): return ('ROT', angle, size, axis)
    @staticmethod
    def Identity(size): return _Matrix([[1.0 if i == j else 0.0 for j in range(size)] for i in range(size)])

class _Vector(tuple):
    def __new__(cls, seq): return super().__new__(cls, [float(x) for x in seq])

_mathutils = types.ModuleType('mathutils')
_mathutils.Matrix = _Matrix
_mathutils.Vector = _Vector
sys.modules['mathutils'] = _mathutils

class _Socket:
    def __init__(self): self.default_value = None
class _Node:
    def __init__(self, kind):
        self.type = kind
        self._inputs = {}
        self.outputs = [_Socket()]
    @property
    def inputs(self):
        return self
    def __getitem__(self, key):
        if key not in self._inputs:
            self._inputs[key] = _Socket()
        return self._inputs[key]
class _Nodes(list):
    def new(self, kind):
        n = _Node(kind)
        self.append(n)
        return n
class _Links:
    def new(self, a, b): pass
class _NodeTree:
    def __init__(self, with_bg=False):
        self.nodes = _Nodes()
        self.links = _Links()
        if with_bg:
            self.nodes.new('BACKGROUND')
class _World:
    def __init__(self, name):
        self.name = name
        self.use_nodes = False
        self.node_tree = _NodeTree(with_bg=True)
class _Mat:
    def __init__(self, name):
        self.name = name
        self.use_nodes = False
        self.node_tree = _NodeTree()
class _MeshData:
    def __init__(self, name):
        self.name = name
        self.materials = []
        self.bm_snapshot = None
class _KeyPoint:
    def __init__(self, frame, value):
        self.frame = frame
        self.value = value
        self.interpolation = None
class _KeyPoints(list):
    def insert(self, frame, value):
        kp = _KeyPoint(frame, value)
        self.append(kp)
        return kp
class _FCurve:
    def __init__(self, path, index):
        self.path = path
        self.index = index
        self.keyframe_points = _KeyPoints()
        self.extrapolation = None
class _Action:
    def __init__(self, name):
        self.name = name
        self.fcurves = []
    def fcurve_ensure_for_datablock(self, idb, path, index=0):
        fc = _FCurve(path, index)
        self.fcurves.append(fc)
        return fc
class _Obj:
    def __init__(self, name, data):
        self.name = name
        self.data = data
        self.animation_data = None
    def animation_data_create(self):
        self.animation_data = types.SimpleNamespace(action=None)
class _Collection:
    def __init__(self): self.objects = types.SimpleNamespace(link=lambda o: None)
class _Store:
    def __init__(self, factory): self.factory = factory; self.items = []
    def new(self, *args):
        it = self.factory(*args)
        self.items.append(it)
        return it

_bpy = types.ModuleType('bpy')
_bpy.context = types.SimpleNamespace(scene=types.SimpleNamespace(collection=_Collection(), world=None, camera=None))
_bpy.data = types.SimpleNamespace(
    worlds=_Store(_World),
    cameras=_Store(lambda name: types.SimpleNamespace(name=name)),
    objects=_Store(_Obj),
    lights=_Store(lambda name, kind: types.SimpleNamespace(name=name, kind=kind)),
    materials=_Store(_Mat),
    meshes=_Store(_MeshData),
    actions=_Store(_Action),
)
sys.modules['bpy'] = _bpy

mod = runpy.run_path(os.environ['SHOT_BLENDER_PATH'])
${body}
`;
  return spawnSync(process.execPath, [PY_ENTRY, '-c', harness], {
    encoding: 'utf8',
    env: { ...process.env, SHOT_BLENDER_PATH, ...envExtra },
  });
}

test('相机背后或相机平面上的点投影必须报错，检查器不得返回空问题列表', () => {
  const c = { positionM: [0, 0, 0], lookAtM: [0, 0, -1], upDir: [0, 1, 0], yFovDeg: 40, widthPx: 640, heightPx: 360 };
  assert.throws(() => project(c, [0, 0, 2]), RangeError);
  assert.throws(() => project(c, [0.5, 0, 0]), RangeError);

  // 校准点位于相机背后（depth = -2）：即使 pixelPx 写成倒置假投影，checkScene 仍须报错
  const behind = cloneScene('hdr-post@1');
  const idx = behind.expected.findIndex((e) => e.kind === 'projectPoint' && e.objectId === 'spark.1000');
  assert.ok(idx >= 0);
  behind.expected[idx].localPointM = [0, 0, 4];
  behind.expected[idx].pixelPx = [517.818374, 76.145354];
  const behindProblems = checkScene(behind, 'hdr-post@1');
  assert.ok(
    behindProblems.some((p) => p.startsWith(`expected[${idx}]`) && /深度|相机/.test(p)),
    `相机背后的校准点未被检查器拦截：${JSON.stringify(behindProblems)}`,
  );

  // 校准点恰好落在相机平面（depth = 0）：同样须以问题列表报错，不得抛未捕获异常
  const onPlane = cloneScene('hdr-post@1');
  onPlane.expected[idx].localPointM = [0, 0, 2];
  const planeProblems = checkScene(onPlane, 'hdr-post@1');
  assert.ok(
    planeProblems.some((p) => p.startsWith(`expected[${idx}]`) && /深度|相机/.test(p)),
    `相机平面上的校准点未被检查器拦截：${JSON.stringify(planeProblems)}`,
  );
});

test('帧率口径一致：非整数或非正帧率在检查器与装载器均被拒收', async () => {
  const s = cloneScene('hdr-post@1');
  s.frameRateFps = 23.976;
  assert.ok(checkFormat(s).some((p) => p.includes('frameRateFps') && /整数/.test(p)), `checkFormat 未拒收小数帧率：${checkFormat(s)}`);
  assert.ok(checkUnits(s).some((p) => p.includes('frameRateFps') && /整数/.test(p)), `checkUnits 未拒收小数帧率：${checkUnits(s)}`);
  assert.ok(checkScene(s, 'hdr-post@1').some((p) => p.includes('frameRateFps')), `checkScene 未拒收小数帧率：${checkScene(s, 'hdr-post@1')}`);

  for (const bad of [0, -24, 24.5]) {
    const t = cloneScene('hdr-post@1');
    t.frameRateFps = bad;
    assert.ok(checkScene(t, 'hdr-post@1').some((p) => p.includes('frameRateFps')), `frameRateFps=${bad} 未被拒收`);
  }

  // 装载器在 scene.json 含小数帧率时也不得写出非法 fps 字符串
  const root = await mkdtemp(join(tmpdir(), 'bm-calib-fps-'));
  try {
    await symlink(join(HERE, '..', 'kernel'), join(root, 'kernel'));
    const calibCopy = join(root, 'calib');
    await cp(HERE, calibCopy, { recursive: true, filter: (src) => !/[\\/](__pycache__|table)$/.test(src) });
    const scenePath = join(calibCopy, 'hdr-post@1', 'scene.json');
    const mutated = JSON.parse(await readFile(scenePath, 'utf8'));
    mutated.frameRateFps = 23.976;
    await writeFile(scenePath, JSON.stringify(mutated));
    const { materializeCalibWorkspace } = await import(pathToFileURL(join(calibCopy, 'index.mjs')).href);
    const outDir = join(root, 'out');
    await assert.rejects(() => materializeCalibWorkspace('calib/hdr-post@1', outDir), RangeError);
    assert.equal(existsSync(join(outDir, 'film.json')), false, '被拒收的调用不得落盘 film.json');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('圆柱侧面法线双端一致：Blender 圆柱侧面启用平滑着色且端面保持平面与锐边', () => {
  const res = runBlenderMockPython(`
me = mod['mesh']({'id': 'cyl', 'shape': 'cylinder', 'radiusM': 0.1, 'heightM': 1.0})
snap = me.bm_snapshot
side_faces = [f for f in snap['faces'] if f['verts'] == 4]
cap_faces = [f for f in snap['faces'] if f['verts'] != 4]
rim_edges = [e for e in snap['edges'] if len(e['link_verts']) == 2 and any(v != 4 for v in e['link_verts'])]
seam_edges = [e for e in snap['edges'] if len(e['link_verts']) == 2 and all(v == 4 for v in e['link_verts'])]
print(json.dumps({
    'side_total': len(side_faces),
    'side_smooth': sum(1 for f in side_faces if f['smooth']),
    'cap_total': len(cap_faces),
    'cap_flat': sum(1 for f in cap_faces if not f['smooth']),
    'rim_total': len(rim_edges),
    'rim_sharp': sum(1 for e in rim_edges if not e['smooth']),
    'seam_total': len(seam_edges),
    'seam_smooth': sum(1 for e in seam_edges if e['smooth']),
}))
`);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const stats = JSON.parse(res.stdout.trim());
  assert.deepEqual(stats, {
    side_total: 128,
    side_smooth: 128,
    cap_total: 2,
    cap_flat: 2,
    rim_total: 256,
    rim_sharp: 256,
    seam_total: 128,
    seam_smooth: 128,
  });
});

function makeBaseSpec() {
  return {
    camera: { positionM: [0, 0, 3], lookAtM: [0, 0, 0], upDir: [0, 1, 0], yFovDeg: 40, widthPx: 320, heightPx: 180, nearM: 0.1, farM: 100 },
    backgroundLinear: [0, 0, 0],
    objects: [{ id: 'box1', shape: 'box', sizeM: [1, 1, 1], positionM: [0, 0, 0], emissionLinear: [0, 0, 0] }],
  };
}

test('直接调用 three 镜头搭法时零向量旋转轴与非法材质种类均报错', () => {
  const THREE = makeMockThree();

  const zeroRot = makeBaseSpec();
  zeroRot.objects[0].rotation = { axisDir: [0, 0, 0], angleRad: 1 };
  assert.throws(() => { const s = calibShot(zeroRot)({ THREE, size: [320, 180] }); s.state(0, 0); }, RangeError);

  const tinySpin = makeBaseSpec();
  tinySpin.objects[0].motion = { kind: 'spin', pivotM: [0, 0, 0], axisDir: [1e-12, 0, 0], angularVelocityRadPerFrame: 0.2 };
  assert.throws(() => { const s = calibShot(tinySpin)({ THREE, size: [320, 180] }); s.state(1, 0); }, RangeError);

  const badMat = makeBaseSpec();
  badMat.objects[0].material = { kind: 'toon', baseColorLinear: [0.5, 0.5, 0.5], roughnessRatio: 0.5, metallicRatio: 0 };
  assert.throws(() => calibShot(badMat)({ THREE, size: [320, 180] }), /standard|材质/);

  const nullKindMat = makeBaseSpec();
  nullKindMat.objects[0].material = { kind: null, baseColorLinear: [0.5, 0.5, 0.5], roughnessRatio: 0.5, metallicRatio: 0 };
  assert.throws(() => calibShot(nullKindMat)({ THREE, size: [320, 180] }), /standard|材质/);

  // 合法输入（含省略 material.kind 的兼容写法）正常通过
  const validSpec = makeBaseSpec();
  validSpec.objects[0].rotation = { axisDir: [0, 1, 0], angleRad: 0.5 };
  validSpec.objects[0].motion = { kind: 'spin', pivotM: [0, 0, 0], axisDir: [0, 1, 0], angularVelocityRadPerFrame: 0.1 };
  validSpec.objects[0].material = { kind: 'standard', baseColorLinear: [0.5, 0.5, 0.5], roughnessRatio: 0.5, metallicRatio: 0 };
  const built = calibShot(validSpec)({ THREE, size: [320, 180] });
  built.state(1, 0);
  built.dispose();

  const omittedKindSpec = makeBaseSpec();
  omittedKindSpec.objects[0].material = { baseColorLinear: [0.5, 0.5, 0.5], roughnessRatio: 0.5, metallicRatio: 0 };
  const builtOmitted = calibShot(omittedKindSpec)({ THREE, size: [320, 180] });
  builtOmitted.state(0, 0);
  builtOmitted.dispose();
});

test('直接调用 Blender 镜头搭法时零向量旋转轴与非法材质种类均报错', async () => {
  const zeroRot = makeBaseSpec();
  zeroRot.objects[0].rotation = { axisDir: [0, 0, 0], angleRad: 1 };

  const tinySpin = makeBaseSpec();
  tinySpin.objects[0].motion = { kind: 'spin', pivotM: [0, 0, 0], axisDir: [1e-12, 0, 0], angularVelocityRadPerFrame: 0.2 };

  const badMat = makeBaseSpec();
  badMat.objects[0].material = { kind: 'toon', baseColorLinear: [0.5, 0.5, 0.5], roughnessRatio: 0.5, metallicRatio: 0 };

  const validSpec = makeBaseSpec();
  validSpec.objects[0].rotation = { axisDir: [0, 1, 0], angleRad: 0.5 };
  validSpec.objects[0].motion = { kind: 'spin', pivotM: [0, 0, 0], axisDir: [0, 1, 0], angularVelocityRadPerFrame: 0.1 };
  validSpec.objects[0].material = { kind: 'standard', baseColorLinear: [0.5, 0.5, 0.5], roughnessRatio: 0.5, metallicRatio: 0 };

  const dir = await mkdtemp(join(tmpdir(), 'bm-calib-py-'));
  try {
    const writeSpec = async (name, spec) => {
      const p = join(dir, `${name}.json`);
      await writeFile(p, JSON.stringify(spec));
      return p;
    };
    const pZeroRot = await writeSpec('zero-rot', zeroRot);
    const pTinySpin = await writeSpec('tiny-spin', tinySpin);
    const pBadMat = await writeSpec('bad-mat', badMat);
    const pValid = await writeSpec('valid', validSpec);

    const res = runBlenderMockPython(`
def expect_value_error(label, fn):
    try:
        fn()
    except ValueError:
        return
    raise AssertionError(f'{label} 未抛 ValueError')

expect_value_error('axis_angle([0,0,0])', lambda: mod['axis_angle']([0, 0, 0], 1.0))
expect_value_error('axis_angle([1e-12,0,0])', lambda: mod['axis_angle']([1e-12, 0, 0], 1.0))
expect_value_error('build_scene zero rotation axis', lambda: mod['build_scene'](None, os.environ['P_ZERO_ROT']))
expect_value_error('build_scene tiny spin axis', lambda: mod['build_scene'](None, os.environ['P_TINY_SPIN']))
expect_value_error('build_scene toon material', lambda: mod['build_scene'](None, os.environ['P_BAD_MAT']))

res_ok = mod['build_scene'](None, os.environ['P_VALID'])
assert len(res_ok['entities']) == 1 and res_ok['entities'][0]['name'] == 'box1'
print('OK')
`, { P_ZERO_ROT: pZeroRot, P_TINY_SPIN: pTinySpin, P_BAD_MAT: pBadMat, P_VALID: pValid });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.equal(res.stdout.trim(), 'OK');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
