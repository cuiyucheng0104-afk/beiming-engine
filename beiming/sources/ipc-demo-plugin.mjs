// 进程外外部帧源插件的参考实现（帧源名 ext.full-demo，合规档 full）：只依赖 Node.js。协议见 registry.mjs 文件头——
// 从 stdin 读 JSON lines 请求，往 stdout 写 JSON lines 响应；stdin 关闭就退出。命令行带 --serve 才进协议循环，当模块 import 时只导出常量和纯函数。
// 画面是纯程序化的「方块在走」：一块着色立方体（demo.cube）在一排灰阶色块（demo.step0 … demo.step3，反射率 k/3）前面沿 X 轴移动，
// 透视相机固定（右手系、Y 向上、看 −Z）。每一帧只是（帧号、种子、画幅）的纯函数，没有跨帧状态，所以乱序、单独、重复渲都逐字节相同。
// 交得出的：颜色层 color.f32（RGBA f32 交错、预乘、场景线性 rec709，着色就是反射率本身、不带光照）、编号层 objectId.u32、
// 深度层 depth.f32（平面深度，米；没打到写 1e10）、法线层 normal.f32（相机空间；没打到写 (0, 0, 0)）、每帧元数据 meta/0.1。
// 出帧计划（画幅、采样数、快门）的取值规则和 registry.mjs 的 planExtRender 相同：两边算出的画幅必须一致；显式写了 null 的参数同样拒收。
// 只要元数据（want 里没有颜色层）的 render 不出像素：不光栅化，也不在工作区里建帧目录。
// 种子与子帧采样数按帧源接口契约 5.11、5.9：有锁文件时种子取锁里记的值、子帧采样数在这次调用没给时取锁里记的值；没有锁时种子必须写在镜头条目里。
// 这个参考实现不做子帧累积：生效快门角大于 0 的 render 一律按 contract.unsupported-option 拒收，不静默按整数帧出一张「没开快门」的帧。
// 契约示例 examples/caps-ext-full.json 只演示能力声明的写法；这里声明的是这个参考实现真能交的几层。
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { isRequestableOutput } from '../kernel/contracts/source/check.mjs';

export const NAME = 'ext.full-demo';
export const VERSION = '1.1.3';
// 执行器摘要：帧源名加版本的 SHA-256。插件的出帧行为变了就升版本，摘要跟着变，帧缓存不会再命中旧执行器出的帧
export const EXECUTOR_DIGEST = `sha256:${createHash('sha256').update(`${NAME} executor ${VERSION}`).digest('hex')}`;
export const CAPS = Object.freeze({
  format: 'caps/0.1',
  id: NAME,
  version: VERSION,
  language: 'js',
  hosts: ['process'],
  conformance: 'full',
  outputs: {
    color: { type: 'f32', transfer: 'linear', primaries: 'rec709' },
    meta: true,
    depth: { type: 'f32', note: '平面深度，米；什么都没打到写 1e10' },
    objectId: { type: 'u32' },
    normal: { type: 'f32', note: '相机空间（看 −Z、Y 向上）的着色法线；什么都没打到写 (0, 0, 0)' },
    motion: false,
  },
  sceneQuery: [],
  motionBlur: { mode: 'accumulate', auxAt: 'sub0', samples: 1 },
  determinism: 'hash-same-machine',
  draft: { kind: 'scale', samples: 1, scale: 0.5 },
  final: { samples: 1, scale: 1 },
  granularity: 'frame',
  randomAccess: true,
  modes: ['native-code'],
  cost: { unit: 'gpu-second' },
  executorDigest: EXECUTOR_DIGEST,
});

const MISS_DEPTH = 1e10;
/** 场景定义（米）：相机在 (0, 0, cameraZ) 看原点、Y 向上、看 −Z；立方体沿 X 轴在 x0 + 0.4 × (帧号 mod 7) 处；色块是六级已知反射率的灰阶 */
export const SCENE = Object.freeze({
  camera: Object.freeze({ cameraZ: 5, fovYDeg: 40, near: 0.1, far: 100 }),
  cube: Object.freeze({ id: 1, name: 'demo.cube', class: 'prop', role: 'hero', half: 0.45, x0: -1.2, y: 0, z: 0, color: Object.freeze([0.75, 0.22, 0.12]) }),
  // 灰阶：四级已知反射率的色块排成一排，颜色线性度的校准场景；k = 0 那一级是「零」读数。色块在立方体下方，互不遮挡
  steps: Object.freeze(Array.from({ length: 4 }, (_, k) => Object.freeze({ id: 2 + k, name: `demo.step${k}`, class: 'prop', role: 'mustSee', x: -1.35 + 0.9 * k, y: -0.95, halfX: 0.45, halfY: 0.4, z: -1, reflectance: k / 3 }))),
});
const { cameraZ: CAMERA_Z, fovYDeg: FOV_Y_DEG, near: NEAR, far: FAR } = SCENE.camera;
const CUBE = SCENE.cube, STEPS = SCENE.steps;
const TAN_HALF = Math.tan((FOV_Y_DEG * Math.PI) / 360);
const CODES = new Set(['usage.bad-argument', 'contract.unsupported-output', 'contract.unsupported-query', 'contract.unsupported-input', 'contract.unsupported-mode', 'contract.unsupported-option', 'contract.shutter-conflict', 'env.lock-required', 'failure.source-worker']);

const bad = (message) => Object.assign(new Error(message), { code: 'usage.bad-argument' });
const coded = (code, message) => Object.assign(new Error(message), { code });
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const show = (v) => JSON.stringify(v) ?? String(v);
/** 显式写了 null 不能被 ?? 当成没写、悄悄退回默认值（和 registry.mjs 的 planExtRender 同一个判法）；what 是报错里点名的参数 */
const given = (obj, key, what) => {
  if (obj != null && Object.hasOwn(obj, key) && obj[key] === null) throw bad(`${what} 不能是 null`);
  return obj?.[key];
};
/** 种子：32 位无符号整数（帧源接口契约 5.11）；子帧采样数：不小于 1 的整数 */
const isUint32 = (n) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;

/** 出帧计划：和 registry.mjs 的 planExtRender 同一套规则（这次调用 → 锁文件 → 镜头条目 → 能力声明）；这个参考实现每像素只取 1 个样本、不做子帧累积。
 * 显式写了 null 的参数不出帧（opts.shutter 和它里面的 angleDeg、samples、position，opts 的 samples、scale，镜头条目 shutter 的这三项），和 planExtRender 一样报 usage.bad-argument */
export function plan(caps, shot, size, tier, opts = {}, want, locked = {}) {
  if (!Array.isArray(want) || want.some((n) => typeof n !== 'string') || new Set(want).size !== want.length) throw bad('want 必须是不重复的输出名数组');
  const missing = want.filter((n) => !isRequestableOutput(caps, n));
  if (missing.length) throw coded('contract.unsupported-output', `这个帧源交不出：${missing.join('、')}`);
  if (!isPlain(opts) || Object.keys(opts).some((k) => !['samples', 'scale', 'shutter'].includes(k))) throw bad(`opts 只能带 samples、scale、shutter，给的是 ${show(opts)}`);
  const optShutter = given(opts, 'shutter', 'opts.shutter') === undefined ? {} : opts.shutter;
  const shotShutter = isPlain(shot.shutter) ? shot.shutter : {};
  const angleDeg = given(optShutter, 'angleDeg', 'opts.shutter.angleDeg') ?? given(shotShutter, 'angleDeg', '镜头条目的 shutter.angleDeg') ?? 0;
  const shutterSamples = given(optShutter, 'samples', 'opts.shutter.samples') ?? locked?.shutterSamples ?? given(shotShutter, 'samples', '镜头条目的 shutter.samples') ?? (angleDeg === 0 ? 1 : caps.motionBlur.samples);
  if (typeof angleDeg !== 'number' || !(angleDeg >= 0 && angleDeg <= 360)) throw bad(`快门角必须是 [0, 360] 里的数（度），给的是 ${show(angleDeg)}`);
  if (!Number.isSafeInteger(shutterSamples) || shutterSamples < 1) throw bad(`子帧采样数必须是不小于 1 的整数，给的是 ${show(shutterSamples)}`);
  if (angleDeg === 0 && shutterSamples > 1) throw coded('contract.shutter-conflict', `快门角是 0，子帧采样数却是 ${shutterSamples}`);
  // 快门位置（时间键契约 5.5）：这次调用 → 镜头条目，都没写是 start；出值域在计划这一步拒（窗口伸到镜头第一帧之前的请求由驱动在出帧入口拒）
  const position = given(optShutter, 'position', 'opts.shutter.position') ?? given(shotShutter, 'position', '镜头条目的 shutter.position') ?? 'start';
  if (!['start', 'center', 'end'].includes(position)) throw bad(`快门位置必须是 start、center、end 之一，给的是 ${show(position)}`);
  // 没做子帧累积就不能收下带快门的请求：按整数帧出一张、还把元数据的快门角写成 0，是静默交一张错的帧（F12、F18）
  if (angleDeg > 0) throw coded('contract.unsupported-option', `这个帧源不做子帧累积，接不了生效快门角 ${angleDeg} 度的请求（只接 0 度）`);
  if (!['draft', 'final'].includes(tier) || !isPlain(caps[tier])) throw bad(`未知档位 ${show(tier)}`);
  const preset = isPlain(shot.tiers?.[tier]) ? shot.tiers[tier] : {};
  const scale = given(opts, 'scale', 'opts.scale') ?? preset.scale ?? caps[tier].scale;
  const samples = given(opts, 'samples', 'opts.samples') ?? preset.samples ?? caps[tier].samples;
  if (typeof scale !== 'number' || !(scale > 0 && scale <= 1)) throw bad(`scale 必须在 (0, 1]，给的是 ${show(scale)}`);
  if (!Number.isInteger(samples) || samples < 1) throw bad(`每像素采样数必须是不小于 1 的整数，给的是 ${show(samples)}`);
  if (samples !== 1) throw coded('contract.unsupported-option', `这个帧源每像素只取 1 个样本，要的是 ${samples}`);
  return {
    angleDeg, shutterSamples, samples,
    size: [Math.max(1, Math.round(size[0] * scale)), Math.max(1, Math.round(size[1] * scale))],
    layers: want.includes('color') ? want.filter((n) => n !== 'meta') : [],
  };
}

/** 相机：在 (0, 0, 5) 看原点。proj 列主序，照每帧元数据契约 5.1 的算式 */
export function camera(w, h) {
  return {
    world: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, CAMERA_Z, 1],
    proj: [1 / ((w / h) * TAN_HALF), 0, 0, 0, 0, 1 / TAN_HALF, 0, 0, 0, 0, -(FAR + NEAR) / (FAR - NEAR), -1, 0, 0, (-2 * FAR * NEAR) / (FAR - NEAR), 0],
    fovYDeg: FOV_Y_DEG, near: NEAR, far: FAR, shutterAngleDeg: 0,
  };
}

/** 世界坐标 (x, y, z) 落在画面上的位置（像素外沿坐标） */
export function projectPoint(x, y, z, w, h) {
  const d = CAMERA_Z - z;
  return [((h / 2) / TAN_HALF) * (x / d) + (w / 2), -((h / 2) / TAN_HALF) * (y / d) + (h / 2)];
}

/** 一个朝向相机的矩形（中心、半宽、半高、深度）：投影的外接矩形（裁到画面）、像素中心落在其中的整数范围、几何上的可见比例 */
function project(w, h, { cx, cy, z, halfX, halfY }) {
  const [sx, sy] = projectPoint(cx, cy, z, w, h);
  const px = (halfX / (CAMERA_Z - z) / TAN_HALF) * (h / 2), py = (halfY / (CAMERA_Z - z) / TAN_HALF) * (h / 2);
  const x0 = Math.max(0, Math.ceil(sx - px - 0.5)), x1 = Math.min(w, Math.ceil(sx + px - 0.5));
  const y0 = Math.max(0, Math.ceil(sy - py - 0.5)), y1 = Math.min(h, Math.ceil(sy + py - 0.5));
  const clipped = Math.max(0, Math.min(sx + px, w) - Math.max(sx - px, 0)) * Math.max(0, Math.min(sy + py, h) - Math.max(sy - py, 0));
  return {
    x0, y0, x1, y1,
    bbox2d: [Math.max(0, sx - px), Math.max(0, sy - py), Math.min(w, sx + px), Math.min(h, sy + py)],
    visible: clipped === 0 ? null : Math.min(1, clipped / (4 * px * py)),
    pxArea: clipped / (w * h),
    depth: CAMERA_Z - z,
  };
}

/** 第 frame 帧的场景：实体按远近排好（远的先画），每个带投影后的外接矩形、整数范围、可见比例 */
export function layout(frame, seed, w, h) {
  const shift = seed % 3;
  const cube = { ...CUBE, cx: CUBE.x0 + 0.4 * (frame % 7), cy: CUBE.y, halfX: CUBE.half, halfY: CUBE.half, color: [CUBE.color[shift % 3], CUBE.color[(shift + 1) % 3], CUBE.color[(shift + 2) % 3]] };
  return [...STEPS, cube].map((e) => {
    const r = project(w, h, { cx: e.cx ?? e.x, cy: e.cy ?? e.y, z: e.z, halfX: e.halfX, halfY: e.halfY });
    const half = Math.max(e.halfX, e.halfY);
    return { ...e, ...r, depthRange: [r.depth - half, r.depth + half] };
  });
}

/** 第 frame 帧：颜色层（RGBA f32 预乘）、编号层、深度层、法线层（都朝向相机，相机空间 (0, 0, 1)） */
export function rasterize(entities, w, h) {
  const color = new Float32Array(w * h * 4);
  const ids = new Uint32Array(w * h);
  const depth = new Float32Array(w * h).fill(MISS_DEPTH);
  const normal = new Float32Array(w * h * 3);
  for (const e of entities) {
    const rgb = e.color ?? [e.reflectance, e.reflectance, e.reflectance];
    for (let y = e.y0; y < e.y1; y++) {
      for (let x = e.x0; x < e.x1; x++) {
        const i = y * w + x;
        color[i * 4] = rgb[0]; color[i * 4 + 1] = rgb[1]; color[i * 4 + 2] = rgb[2]; color[i * 4 + 3] = 1;
        ids[i] = e.id;
        depth[i] = e.depth;
        normal[i * 3 + 2] = 1;
      }
    }
  }
  return { color, ids, depth, normal };
}

const lumaStats = (color) => {
  const n = color.length / 4;
  const luma = Array.from({ length: n }, (_, i) => 0.2126 * color[i * 4] + 0.7152 * color[i * 4 + 1] + 0.0722 * color[i * 4 + 2]).sort((a, b) => a - b);
  const at = (q) => luma[Math.min(n - 1, Math.floor(q * (n - 1)))];
  return { p1: at(0.01), p50: at(0.5), p99: at(0.99) };
};

const sha256 = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

/** 一次 render：算帧、把层文件写进 env.workspace、交回元数据和层引用。种子和锁里的子帧采样数在 open 时就定好了（session.seed、session.locked） */
export function renderFrame(session, frame, opts, want) {
  const { input, env } = session;
  const shot = input.shot;
  const p = plan(CAPS, shot, input.output.size, env.tier, opts, want, session.locked);
  if (!Number.isSafeInteger(frame) || frame < 0 || frame >= session.manifest.frames) throw bad(`帧号必须是 [0, ${session.manifest.frames}) 里的整数，给的是 ${show(frame)}`);
  const [w, h] = p.size;
  const t0 = performance.now();
  const seed = session.seed;
  const entities = layout(frame, seed, w, h);
  // 只要元数据（一层不交）：不光栅化、不分配整帧缓冲区，也不在工作区里建帧目录
  const { color, ids, depth, normal } = p.layers.length ? rasterize(entities, w, h) : {};
  const tRender = performance.now();
  const dir = join(env.workspace, `f${String(frame).padStart(4, '0')}`);
  const layers = {};
  if (p.layers.length) {
    mkdirSync(dir, { recursive: true });
    const bytes = {
      color: Buffer.from(color.buffer, color.byteOffset, color.byteLength),
      objectId: Buffer.from(ids.buffer, ids.byteOffset, ids.byteLength),
      depth: Buffer.from(depth.buffer, depth.byteOffset, depth.byteLength),
      normal: Buffer.from(normal.buffer, normal.byteOffset, normal.byteLength),
    };
    const shape = { color: [h, w, 4], objectId: [h, w, 1], depth: [h, w, 1], normal: [h, w, 3] };
    /** 分量的名字和次序照输出通道契约 3.1 的登记表（深度是 Z，法线是 X、Y、Z） */
    const components = { color: ['R', 'G', 'B', 'A'], objectId: ['id'], depth: ['Z'], normal: ['X', 'Y', 'Z'] };
    const ext = { color: 'f32', objectId: 'u32', depth: 'f32', normal: 'f32' };
    for (const name of p.layers) {
      writeFileSync(join(dir, `${name}.${ext[name]}`), bytes[name]);
      layers[name] = { file: `f${String(frame).padStart(4, '0')}/${name}.${ext[name]}`, shape: shape[name], components: components[name], hash: sha256(bytes[name]) };
    }
  }
  const tWrite = performance.now();
  const global = shot.in + frame;
  const pixels = p.layers.includes('color');
  // 只要元数据时没出像素：靠像素算的 stats、每个实体的 visible 照每帧元数据契约 M6 写 null（外接矩形、屏占、深度范围不依赖像素，照常有），renderMs 写 0
  const meta = {
    format: 'meta/0.1', film: input.film, shot: shot.id, frame: global, shotFrame: frame, seed, fps: input.output.fps, size: [w, h], colorRef: 'scene',
    units: { meter: 1, up: 'Y', hand: 'right' },
    camera: camera(w, h),
    entities: entities.map((e) => ({ id: e.id, name: e.name, class: e.class, role: e.role, bbox2d: e.bbox2d, visible: pixels ? e.visible : null, pxArea: e.pxArea, depth: e.depthRange })),
    lights: [],
    events: (input.events?.events ?? []).filter((e) => e.frame === global).map((e) => ({ id: e.id, frame: e.frame })),
    texts: [],
    stats: pixels ? { luma: lumaStats(color), noise: null, tris: 2 * entities.length } : null,
    // 元数据契约 3.5、5.6 与不变量 M17：source.id 是镜头条目顶层的 source（宿主照镜头输入填，带了 renderer 也不改写），renderer 才是真正出帧的执行器
    source: { id: shot.source, renderer: NAME, host: 'process', version: VERSION, tier: env.tier, samples: p.samples },
    timing: { stateMs: Math.round((tRender - t0) * 10) / 10, renderMs: pixels ? Math.round((tWrite - tRender) * 10) / 10 : 0, readbackMs: 0 },
    origin: { host: ['camera', 'entities', 'lights', 'stats', 'source', 'timing'], shot: [], kernel: ['events'] },
    hash: { color: layers.color?.hash ?? null },
  };
  return { meta, layers };
}

/** 协议循环。会话按 sessionId 记，open 时建、close 时删 */
async function serve() {
  const sessions = new Map();
  let nextSession = 0;
  const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const open = ({ input, env }) => {
    if (!isPlain(input) || !isPlain(input.shot) || !Number.isSafeInteger(input.shot.in) || !Number.isSafeInteger(input.shot.out) || input.shot.out <= input.shot.in) throw bad('镜头输入要带 in、out 是整数帧的 shot');
    if (!isPlain(input.output) || !Array.isArray(input.output.size) || input.output.size.length !== 2 || !input.output.size.every((n) => Number.isSafeInteger(n) && n >= 1)) throw bad('镜头输入的 output.size 必须是 [宽, 高]');
    if (!isPlain(env) || !['draft', 'final'].includes(env.tier) || typeof env.workspace !== 'string' || !env.workspace) throw bad('env 要带档位 tier 和放产物的目录 workspace');
    if (env.lock !== undefined && env.lock !== null && !isPlain(env.lock)) throw bad('env.lock 必须是锁文件对象或 null');
    // 生效的渲染器：镜头条目写了 renderer 就是它（片子描述契约 3.3），宿主和作者模式按它校验
    const shot = input.shot;
    const eff = isPlain(shot.renderer) ? shot.renderer : shot;
    if (eff.source !== undefined && eff.source !== NAME) throw bad(`这个帧源不是 ${show(eff.source)}`);
    if (eff.host !== undefined && !CAPS.hosts.includes(eff.host)) throw coded('contract.unsupported-mode', `这个帧源没有宿主 ${show(eff.host)}`);
    if (eff.mode !== undefined && !CAPS.modes.includes(eff.mode)) throw coded('contract.unsupported-mode', `这个帧源没有作者模式 ${show(eff.mode)}`);
    if (shot.colorRef !== undefined && shot.colorRef !== 'scene') throw coded('contract.unsupported-output', `这个帧源只出场景参考（scene）的帧，镜头要的是 ${show(shot.colorRef)}`);
    // 种子与子帧采样数（帧源接口契约 5.11、5.9）：有锁一律读锁里记的值；没有锁时种子必须写在镜头条目里
    let seed;
    let locked = null;
    if (env.lock === undefined || env.lock === null) {
      if (shot.seed === undefined) throw coded('env.lock-required', `没有锁文件，镜头 ${show(shot.id)} 也没带整数 seed：种子必须来自锁文件`);
      if (!isUint32(shot.seed)) throw bad(`镜头条目的 seed 必须是 0 到 4294967295 里的整数，给的是 ${show(shot.seed)}`);
      seed = shot.seed;
    } else {
      seed = env.lock.seeds?.[shot.id];
      const shutterSamples = env.lock.shots?.[shot.id]?.shutterSamples;
      if (!isUint32(seed) || !Number.isSafeInteger(shutterSamples) || shutterSamples < 1) {
        throw bad(`锁文件里没有镜头 ${show(shot.id)} 的种子（0 到 4294967295 里的整数）或子帧采样数（不小于 1 的整数）`);
      }
      locked = { shutterSamples };
    }
    // 镜头的 params.piece 和 assets（片子描述契约 D16、D17 要求 ext 镜头带的「重放哪个作品」）这个参考实现只认、不用，画面都一样；
    // 卡和叠加层装不了（契约 F26）：有一样就整个 open 报错，不少装一样照常装载
    const count = (v) => (Array.isArray(v) ? v.length : isPlain(v) ? Object.keys(v).length : 0);
    if (count(shot.cards) + count(input.overlays) > 0) throw coded('contract.unsupported-input', '这个帧源不装卡和叠加层');
    const sessionId = ++nextSession;
    const manifest = { frames: shot.out - shot.in, entities: [CUBE, ...STEPS].map(({ id, name, class: cls }) => ({ id, name, class: cls })) };
    sessions.set(sessionId, { input, env, manifest, seed, locked });
    return { sessionId, manifest };
  };
  const session = (sessionId) => {
    const s = sessions.get(sessionId);
    if (!s) throw bad(`会话 ${show(sessionId)} 不存在，或者已经关了`);
    return s;
  };
  const handle = {
    caps: () => CAPS,
    open,
    render: ({ sessionId, frame, opts, want }) => renderFrame(session(sessionId), frame, opts, want),
    query: ({ query }) => { throw coded('contract.unsupported-query', `这个帧源不接场景查询，问的是 ${show(query?.kind)}`); },
    close: ({ sessionId }) => { sessions.delete(sessionId); return null; },
  };
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let request;
    try { request = JSON.parse(line); } catch (e) { send({ id: null, ok: false, error: { code: 'usage.bad-argument', message: `请求不是 JSON：${e.message}` } }); continue; }
    const { id, op, ...params } = isPlain(request) ? request : {};
    try {
      if (typeof op !== 'string' || !Object.hasOwn(handle, op)) throw bad(`不认识的操作 ${show(op)}`);
      send({ id, ok: true, result: await handle[op](params) });
    } catch (e) {
      send({ id, ok: false, error: { code: CODES.has(e?.code) ? e.code : 'failure.source-worker', message: String(e?.message ?? e) } });
    }
  }
  // stdin 关了（EOF）：手上的句柄都放掉了，进程自己退出。不在这里 process.exit：Windows 上往管道写是异步的，会截掉还没写完的回包
}

/** 驱动的出帧计划入口：插件真出帧用的就是这一个（驱动登记它，规划期和出帧期算的是同一套规则） */
export { plan as planRender };

if (process.argv.includes('--serve')) await serve();
