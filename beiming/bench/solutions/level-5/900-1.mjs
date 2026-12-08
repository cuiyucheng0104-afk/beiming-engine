#!/usr/bin/env node
// 考题 900-1（同框混合三渲二角色与写实物体）的标准答案与强制实跑入口。
// 标准答案：写一个 240 帧的场景包（卡通闭包的胶囊角色绕着光滑的写实球走一圈，主光是低角度的平行光，相机不动），
// 用一个常驻的 core-render serve 逐帧渲（不是一帧起一个进程），再用 deliver.encode 的交付规格编成 bt709 的成片。
// 强制实跑：照 runner 的 runExamQuestion 跑这道题（forceExpectedFail，判分用默认判分，也就是宿主的同框混合量测），
// 把每一项的读数印出来；--record 时另把读数与三种假混合对照的读数写进参考夹具 bench/refs/level-5/900-1.json。
// 命令行：node beiming/bench/solutions/level-5/900-1.mjs [--out <评测根目录>] [--samples N] [--record]
import console from 'node:console';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { IDENTITY, translate, writePack } from '../../../sources/core/chassis/scenepack.mjs';
import { serveRenderer } from '../../../sources/core/source.mjs';
import { checkHybridFixture, hybridFixture } from '../../hybrid.mjs';
import { defaultJudge, runExamQuestion } from '../../runner.mjs';
import { bt709Args, encodeSpecFor, ffmpegBin, runExecSync } from '../media.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const QUESTION_FILE = path.resolve(HERE, '../../questions/expected-fail/900-1.json');
export const FIXTURE_FILE = path.resolve(HERE, '../../refs/level-5/900-1.json');
export const FRAMES = 240;
export const SIZE = [1920, 1080];

/** 场景的几样定数（米，Y 向上）：角色是半径 0.25、高 1.2 的胶囊，物体是半径 0.5 的球，角色中心绕球心走半径 0.95 的圆（laps 圈），两者最近处隔 0.2 m */
export const HYBRID_SCENE = {
  toon: { radius: 0.25, halfCylinder: 0.35, path: 0.95, start: Math.PI * 0.62, laps: 2, hop: 0.14 },
  prop: { radius: 0.5 },
  camera: { eye: [0, 1.5, 4], target: [0, 0.55, 0], fovY: 0.62 },
  sun: [0.85, 0.47, 0.35],
};

const norm = (v) => v.map((x) => x / Math.hypot(...v));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * 绕 y 轴旋转的闭合网格：profile 是从上极点到下极点的 [y, ρ]（两端 ρ 为 0），每圈 n 个顶点，接缝与两极的顶点共用，
 * 所以每条边正好被两个三角形共用（穿插查询要闭合网格）；法线取各圈的 [ny, nρ]
 */
function lathe(name, profile, normals, n = 48) {
  const m = { name, positions: [], normals: [], indices: [] };
  const rings = [];
  profile.forEach(([y, r], k) => {
    const [ny, nr] = normals[k];
    if (r === 0) { rings.push([m.positions.length / 3]); m.positions.push(0, y, 0); m.normals.push(0, Math.sign(ny), 0); return; }
    const ring = [];
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n;
      ring.push(m.positions.length / 3);
      m.positions.push(r * Math.cos(a), y, -r * Math.sin(a));
      m.normals.push(nr * Math.cos(a), ny, -nr * Math.sin(a));
    }
    rings.push(ring);
  });
  for (let k = 0; k + 1 < rings.length; k++) {
    const [a, b] = [rings[k], rings[k + 1]];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      if (a.length === 1) m.indices.push(a[0], b[i], b[j]);
      else if (b.length === 1) m.indices.push(a[i], b[0], a[j]);
      else m.indices.push(a[i], b[i], b[j], a[i], b[j], a[j]);
    }
  }
  return m;
}

/** 半径 r、圆柱半高 h 的胶囊（h 为 0 就是球），中心在原点；每个半球 q 圈 */
function capsule(name, r, h, q = 12) {
  const profile = [], normals = [];
  for (let k = 0; k <= q; k++) { const t = (Math.PI / 2) * (k / q); profile.push([h + r * Math.cos(t), r * Math.sin(t)]); normals.push([Math.cos(t), Math.sin(t)]); }
  for (let k = h > 0 ? 0 : 1; k <= q; k++) { const t = (Math.PI / 2) * (1 + k / q); profile.push([-h + r * Math.cos(t), r * Math.sin(t)]); normals.push([Math.cos(t), Math.sin(t)]); }
  // 两端的 ρ 由 sin 算出来不是正好 0，按极点写死
  profile[0][1] = 0; profile.at(-1)[1] = 0;
  return lathe(name, profile, normals);
}

/** 相机到世界的矩阵（看 −Z、Y 向上） */
function lookAt(eye, target) {
  const f = norm(target.map((v, i) => v - eye[i])), r = norm(cross(f, [0, 1, 0])), u = cross(r, f);
  return [...r, 0, ...u, 0, ...f.map((v) => -v), 0, ...eye, 1];
}

/**
 * 第 k 帧角色的位置：绕球心走两圈，每半秒跳一下（最高离地 14 cm）。动得慢了，成片相邻两帧差得太少，会被交付检测当成冻结
 * （帧差的门是 0.15 个码值，十帧以上就判不过）
 */
export function toonAt(k) {
  const { path: R, start, radius, halfCylinder, laps, hop } = HYBRID_SCENE.toon, a = start + (2 * Math.PI * laps * k) / FRAMES;
  return [R * Math.cos(a), radius + halfCylinder + hop * Math.abs(Math.sin((Math.PI * k) / 12)), R * Math.sin(a)];
}

/** 场景包的 spec（chassis/scenepack.mjs 的 writePack 的输入）：三个实体 toon_hero、rigid_prop、floor */
export function hybridPack() {
  const { toon, prop, camera, sun } = HYBRID_SCENE;
  const quad = { name: 'floor', positions: [-30, 0, 30, 30, 0, 30, 30, 0, -30, -30, 0, -30], normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], indices: [0, 1, 2, 0, 2, 3] };
  const meshes = [capsule('toon_hero', toon.radius, toon.halfCylinder), capsule('rigid_prop', prop.radius, 0), quad];
  const names = meshes.map((m) => m.name);
  const manifest = {
    format: 'scene-pack/0.1',
    id: 'pack:bench-900-1@1',
    units: { meter: 1, up: 'Y', hand: 'right' },
    geometry: { file: 'geometry.glb', meshes: meshes.map((m) => ({ name: m.name, tris: m.indices.length / 3, attrs: ['position', 'cornerNormal'] })) },
    instances: { file: 'instances.u32', shape: [3, 4], names, class: ['character', 'prop', 'set'] },
    materials: [
      { name: 'toon_hero', closure: 'toon', params: { baseColor: [0.95, 0.55, 0.25], shade1Color: [0.62, 0.3, 0.2], indirectGain: 0.8, proxyAlbedo: [0.9, 0.42, 0.12] } },
      { name: 'rigid_prop', closure: 'surface', params: { baseColor: [0.22, 0.62, 0.68], metallic: 0, roughness: 0.1, specularIorLevel: 1 } },
      { name: 'floor', closure: 'surface', params: { baseColor: [0.36, 0.35, 0.33], metallic: 0, roughness: 0.85 } },
    ],
    lights: [{ name: 'sun', type: 'sun', dir: norm(sun), irradiance: 3.2, color: [1, 0.97, 0.92], visibleToCamera: false }],
    world: { color: [0.3, 0.36, 0.46], visibleToCamera: true },
    camera: { type: 'persp', near: 0.05, far: 100 },
    frames: {
      count: FRAMES,
      instances: { file: 'frames/instances.f32', shape: [FRAMES, 3, 16], fields: ['mat16'] },
      camera: { file: 'frames/camera.f32', shape: [FRAMES, 17], fields: ['mat16', 'fovY'] },
      lights: { file: 'frames/lights.f32', shape: [FRAMES, 1, 16], fields: ['mat16'] },
    },
    source: { exporter: 'bench/900-1@0.1', blender: '5.2.3', sha256: '0'.repeat(64) },
  };
  const ks = Array.from({ length: FRAMES }, (_, k) => k);
  return {
    manifest,
    meshes,
    rows: meshes.map((_, i) => [i, i, i + 1, 0]),
    tables: {
      instances: ks.flatMap((k) => [...translate(...toonAt(k)), ...translate(0, prop.radius, 0), ...IDENTITY]),
      camera: ks.flatMap(() => [...lookAt(camera.eye, camera.target), camera.fovY]),
      lights: ks.flatMap(() => IDENTITY),
    },
  };
}

/**
 * 做题：在 worktreeDir 写场景包 scene/、逐帧渲 frames/、编出 deliverable.mp4，写 submission.json（显卡秒数是全部 render-pack 应答里
 * total_ms 的和，偏多不偏少）。帧图编完就删，场景包留着给宿主核验。交回 { gpuSeconds }
 */
export async function solve({ worktreeDir, samples = 64, bin, log = () => {} }) {
  const scene = path.join(worktreeDir, 'scene'), frames = path.join(worktreeDir, 'frames');
  writePack(scene, hybridPack());
  fs.mkdirSync(frames, { recursive: true });
  const serve = serveRenderer(bin);
  let ms = 0;
  try {
    for (let k = 0; k < FRAMES; k++) {
      const { stats } = await serve.request({ op: 'render-pack', pack: scene, frame: k, spp: samples, width: SIZE[0], height: SIZE[1], seed: 9001, denoise: true, out: path.join(frames, `f${String(k).padStart(4, '0')}.png`) });
      ms += stats.timings_ms?.total_ms ?? 0;
      if (k % 40 === 0) log(`第 ${k} 帧 ${Math.round(stats.timings_ms?.total_ms ?? 0)} ms`);
    }
  } finally {
    await serve.stop();
  }
  const spec = encodeSpecFor(SIZE, '24/1');
  runExecSync(ffmpegBin(), [
    '-nostdin', '-hide_banner', '-v', 'error', '-y', '-framerate', '24', '-i', path.join(frames, 'f%04d.png'),
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', String(spec.crf),
    '-pix_fmt', spec.pixelFormat, ...bt709Args(spec), '-movflags', '+faststart', path.join(worktreeDir, 'deliverable.mp4'),
  ]);
  fs.rmSync(frames, { recursive: true, force: true });
  const gpuSeconds = Math.round(ms) / 1000;
  fs.writeFileSync(path.join(worktreeDir, 'submission.json'), `${JSON.stringify({ video: 'deliverable.mp4', cost: { gpuSeconds } }, null, 2)}\n`);
  return { gpuSeconds };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { out: { type: 'string' }, samples: { type: 'string', default: '64' }, record: { type: 'boolean', default: false } } });
  const question = JSON.parse(fs.readFileSync(QUESTION_FILE, 'utf8')), samples = Number(values.samples);
  let judged = null;
  // 判分就是 runner 的默认判分（宿主的同框混合量测）；包这一层只为把量测与读数取出来录夹具
  const r = await runExamQuestion({
    questionFile: QUESTION_FILE, evalRoot: values.out, source: 'core', forceExpectedFail: true,
    solver: ({ worktreeDir }) => solve({ worktreeDir, samples, log: (line) => console.log(line) }),
    judge: async (ctx) => (judged = await defaultJudge(ctx)),
  });
  for (const a of r.assertions) console.log(`${a.pass ? '过  ' : '不过'}  ${a.basis}  ${a.name}`);
  console.log(`状态 ${r.status}，得分 ${r.score}，量不出 ${r.unmeasured} 项，显卡 ${r.cost.gpuSeconds} 秒（预算 ${question.budget.gpuSeconds}），墙钟 ${Math.round(r.cost.wallMs / 1000)} 秒${r.error ? `，出错：${r.error}` : ''}`);
  console.log(`结果：${r.resultFile}`);
  if (judged?.hybrid) {
    const fixture = hybridFixture(question, judged, `${new Date().toISOString().slice(0, 10)} 标准答案 bench/solutions/level-5/900-1.mjs（每像素 ${samples} 采样、降噪）经 runner 强制实跑、核心帧源出片，读数由宿主判分 bench/hybrid.mjs 量得`);
    const checked = checkHybridFixture(question, fixture.readings);
    console.log(JSON.stringify({ reading: fixture.readings.reference, controls: checked.controls, rejected: checked.rejected }, null, 1));
    if (values.record) {
      fs.mkdirSync(path.dirname(FIXTURE_FILE), { recursive: true });
      fs.writeFileSync(FIXTURE_FILE, `${JSON.stringify(fixture, null, 2)}\n`);
      console.log(`已写参考夹具 ${path.relative(process.cwd(), FIXTURE_FILE)}`);
    }
  }
  process.exitCode = r.status === 'pass' ? 0 : 1;
}
