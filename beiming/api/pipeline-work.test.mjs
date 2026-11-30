// 出片管线与工作区回归测试：覆写帧源全链路一致性、目录型入口缓存与错误透传、无声成片量测。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import test, { after, before } from 'node:test';
import { computeFrameCacheKey } from '../jobs/cache.mjs';
import { openShotCache, Scheduler } from '../jobs/index.mjs';
import { platesPack, writePack } from '../sources/core/chassis/scenepack.mjs';
import * as pipeline from './pipeline.mjs';
import { analyticAgxCube, hasFfmpeg } from './runtime.mjs';
import { createStore } from './store.mjs';
import { createWork } from './work.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const HEX = (c) => c.repeat(64);
const noFfmpeg = !hasFfmpeg() && '缺少可执行的 FFmpeg';
const noPosixScript = process.platform === 'win32' && '假脚本与权限位测试仅在类 Unix 环境执行';
const SIZE = [16, 8];

let root, lutPath;
before(() => {
  root = mkdtempSync(join(tmpdir(), 'beiming-pipeline-work-'));
  lutPath = join(root, 'agx.cube');
  writeFileSync(lutPath, analyticAgxCube());
});
after(() => {
  rmSync(root, { recursive: true, force: true });
});

function baseLock() {
  return {
    format: 'lock/1.0',
    machine: { class: 'workstation', driver: 'test-driver' },
    assets: {},
    cards: {
      'overlay.title': { impl: ['source:three'], sha256: HEX('c'), version: '1.0.0' },
    },
    seeds: { s01: 101, s02: 102, s03: 103 },
    shots: { s01: { shutterSamples: 1 }, s02: { shutterSamples: 1 }, s03: { shutterSamples: 1 } },
    sources: {
      three: { host: 'page', image: `sha256:${HEX('1')}`, version: '0.187.0' },
      blender: { host: 'cycles', image: `sha256:${HEX('2')}`, version: '5.2.0' },
      core: { host: 'offscreen', image: `sha256:${HEX('3')}`, version: 'core-v1' },
    },
  };
}

/** 记录请求帧源、设备与 filmDir 的假帧源池；元数据按真帧源口径写 id=shot.source, renderer=实际帧源 */
function recordingPool() {
  const pool = { calls: {}, requested: [] };
  pool.get = async (source, device = 'auto') => ({
    async open(input, env) {
      const { shot } = input;
      const [w, h] = input.output.size.map((n) => Math.max(1, Math.round(n * (env.tier === 'draft' ? 0.5 : 1))));
      pool.requested.push({ shotId: shot.id, source, device, filmDir: env.filmDir, tier: env.tier });
      const count = (pool.calls[shot.id] ??= { open: 0, render: 0 });
      count.open++;
      let n = 0;
      return {
        async render(f, _opts, want = ['color', 'objectId', 'meta']) {
          count.render++;
          const sub = `r${String(n++).padStart(3, '0')}-f${String(f).padStart(4, '0')}`;
          mkdirSync(join(env.workspace, sub), { recursive: true });
          const color = new Float32Array(w * h * 4).map((_, i) => (i % 4 === 3 ? 1 : 0.25 + 0.01 * f));
          const colorBytes = Buffer.from(color.buffer);
          const idBytes = Buffer.from(new Uint32Array(w * h).fill(1).buffer);
          const layers = {};
          if (want.includes('color')) {
            writeFileSync(join(env.workspace, sub, 'color.f32'), colorBytes);
            layers.color = { file: `${sub}/color.f32`, shape: [h, w, 4] };
          }
          if (want.includes('objectId')) {
            writeFileSync(join(env.workspace, sub, 'objectId.u32'), idBytes);
            layers.objectId = { file: `${sub}/objectId.u32`, shape: [h, w, 1] };
          }
          const frame = shot.in + f;
          const meta = {
            format: 'meta/0.1',
            film: input.film,
            shot: shot.id,
            frame,
            shotFrame: f,
            size: [w, h],
            entities: [{ id: 1, name: 'body', bbox2d: [0, 0, w, h] }],
            events: [],
            source: { id: shot.source, renderer: source, tier: env.tier, backend: 'fake', gpu: 'fake-gpu' },
            timing: { stateMs: 1, renderMs: 2, readbackMs: 1 },
            hash: { color: `sha256:${sha256(colorBytes)}` },
          };
          return { meta, layers };
        },
        async close() {},
      };
    },
  });
  return pool;
}

/** 假 Blender 可执行脚本：支持 --version 与 worker JSON 协议，记录收到的 open.entry 路径 */
function fakeBlender(t, logFile) {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-fake-blender-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'blender');
  writeFileSync(bin, `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
if (process.argv.includes('--version')) {
  console.log('Blender 5.2.0');
  process.exit(0);
}
const logFile = ${JSON.stringify(logFile)};
const send = (v) => process.stdout.write(JSON.stringify(v) + '\\n');
let opened = null;
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.op === 'quit') process.exit(0);
  if (msg.op === 'hello') return send({ id: msg.id, ok: true, result: { version: '5.2.0', backend: 'CPU', gpu: 'fake-cpu' } });
  if (msg.op === 'open') {
    opened = msg;
    fs.appendFileSync(logFile, JSON.stringify({ op: 'open', entry: msg.entry, size: msg.size, tier: msg.tier }) + '\\n');
    return send({ id: msg.id, ok: true, result: { entities: [{ id: 1, name: 'body', class: 'part' }] } });
  }
  if (msg.op === 'render') {
    const [w, h] = msg.plan.size;
    const out = path.join(msg.workspace, msg.dir);
    fs.mkdirSync(out, { recursive: true });
    const color = new Float32Array(w * h * 4).map((_, i) => (i % 4 === 3 ? 1 : 0.3));
    const colorBytes = Buffer.from(color.buffer);
    const idBytes = Buffer.from(new Uint32Array(w * h).fill(1).buffer);
    fs.writeFileSync(path.join(out, 'color.f32'), colorBytes);
    fs.writeFileSync(path.join(out, 'objectId.u32'), idBytes);
    const hash = 'sha256:' + crypto.createHash('sha256').update(colorBytes).digest('hex');
    return send({
      id: msg.id,
      ok: true,
      result: {
        camera: { world: Array(16).fill(0), proj: Array(16).fill(0), fovYDeg: 45, near: 0.1, far: 100 },
        entities: [{ id: 1, name: 'body', class: 'part', bbox2d: [0, 0, w, h], bbox3d: [0, 0, 0, 1, 1, 1], visible: 1, pxArea: 1, depth: [1, 2] }],
        stats: { luma: { p1: 0.3, p50: 0.3, p99: 0.3 }, tris: 2 },
        device: { backend: 'CPU', gpu: 'fake-cpu' },
        samples: msg.plan.samples,
        timing: { stateMs: 1, renderMs: 2, readbackMs: 1 },
        layers: {
          color: { file: msg.dir + '/color.f32', shape: [h, w, 4], hash },
          objectId: { file: msg.dir + '/objectId.u32', shape: [h, w, 1] },
        },
      },
    });
  }
  if (msg.op === 'close') return send({ id: msg.id, ok: true, result: {} });
  return send({ id: msg.id, ok: false, message: 'unsupported op: ' + msg.op });
});
`, { mode: 0o755 });
  return bin;
}

function useFakeBlender(t, bin) {
  const prev = process.env.BEIMING_BLENDER;
  process.env.BEIMING_BLENDER = bin;
  t.after(() => {
    if (prev === undefined) delete process.env.BEIMING_BLENDER;
    else process.env.BEIMING_BLENDER = prev;
  });
}

test('覆写帧源 renderer.source：renderPlan、缓存键、设备记录与 layerL2 全链路按实际帧源执行', { skip: noFfmpeg }, async () => {
  const dir = join(root, 'override-source');
  const filmDir = join(dir, 'film');
  mkdirSync(join(filmDir, 'shots'), { recursive: true });
  writePack(join(filmDir, 'shots', 'pack'), platesPack());
  writeFileSync(join(filmDir, 'shots', 's02.py'), 'value = 1\n');
  const cache = openShotCache(join(dir, 'deliver', '.shot-cache'));
  const lock = baseLock();
  const film = {
    format: 'film/3.0',
    id: 'f_override',
    output: { size: SIZE, fps: '24/1', frames: 4 },
    shots: [
      {
        id: 's01', in: 0, out: 2,
        source: 'three', host: 'page', mode: 'cards-data', colorRef: 'display',
        renderer: { source: 'core', host: 'offscreen', mode: 'build-script', entry: 'shots/pack' },
      },
      {
        id: 's02', in: 2, out: 4,
        source: 'three', host: 'page', mode: 'cards-data', colorRef: 'scene',
        renderer: { source: 'blender', host: 'cycles', mode: 'build-script', entry: 'shots/s02.py' },
      },
    ],
    style: { view: { scene: 'agx-mhc', display: 'srgb' }, tokens: { paper: '#EAE6DF' } },
  };

  const k1 = pipeline.buildShotCacheInputs({ film, lock, shot: film.shots[0], filmDir, tier: 'draft' });
  const k2 = pipeline.buildShotCacheInputs({ film, lock, shot: film.shots[1], filmDir, tier: 'draft' });
  assert.equal(k1.runtimeEnv.source, 'core:offscreen', 's01 缓存键应取覆写帧源 core');
  assert.equal(k1.runtimeEnv.browserBuild, 'none', 'core 不应写入浏览器指纹');
  assert.equal(k1.samples, 24, 'core 草稿档默认采样应为 24');
  assert.ok(k1.loadedFiles.some((f) => f.path === 'shots/pack/pack.json'), 's01 应从真实 filmDir 读取场景包');
  assert.equal(k2.runtimeEnv.source, 'blender:cycles', 's02 缓存键应取覆写帧源 blender');
  assert.equal(k2.determinism, 'tolerance', 's02 确定性分档应为 blender 的 tolerance');
  assert.deepEqual(k2.loadedFiles.map((f) => f.path), ['shots/s02.py'], 's02 应从真实 filmDir 读取脚本入口');

  const plan = [
    { shot: film.shots[0], frames: [0, 1] },
    { shot: film.shots[1], frames: [2, 3] },
  ];
  const coldPool = recordingPool();
  const cold = await pipeline.renderPlan({ film, lock, filmDir, tier: 'draft', plan, outDir: join(dir, 'job-1'), pool: coldPool, lutPath, cache });
  assert.deepEqual([cold.renderedFrames, cold.cachedFrames], [4, 0]);
  assert.deepEqual(
    coldPool.requested.map((x) => [x.shotId, x.source, x.filmDir]),
    [['s01', 'core', filmDir], ['s02', 'blender', filmDir]],
    'renderPlan 必须按 renderer.source 启池并传真实 filmDir',
  );
  const devices = JSON.parse(readFileSync(join(cache.root, 'devices.json'), 'utf8'));
  assert.deepEqual(Object.keys(devices).sort(), ['blender', 'core'], 'devices.json 必须按实际帧源记录');

  const hotPool = recordingPool();
  const hot = await pipeline.renderPlan({ film, lock, filmDir, tier: 'draft', plan, outDir: join(dir, 'job-2'), pool: hotPool, lutPath, cache });
  assert.deepEqual([hot.renderedFrames, hot.cachedFrames], [0, 4], '覆写帧源镜头二次渲染应全部命中缓存');
  assert.deepEqual(hotPool.requested, [], '全部命中时不应启动帧源会话');

  const l2Pool = recordingPool();
  const l2 = await pipeline.layerL2({
    film, lock, filmDir, shots: film.shots, records: hot.records, pool: l2Pool, scratch: join(dir, 'l2'), cache, tier: 'draft',
  });
  assert.equal(l2.ok, true, JSON.stringify(l2.diagnostics));
  assert.ok(l2Pool.requested.length > 0);
  assert.deepEqual(
    [...new Set(l2Pool.requested.map((x) => `${x.shotId}:${x.source}:${x.device}:${x.filmDir}`))].sort(),
    [`s01:core:cpu:${filmDir}`, `s02:blender:cpu:${filmDir}`],
    'layerL2 必须按 renderer.source 启 cpu 池并传真实 filmDir',
  );
});

test('覆写帧源为 blender 时：render 作业与审片关键帧补渲均隔离复制快照，并兼容 renderer.tiers.final.scale 归一', { skip: noFfmpeg || noPosixScript }, async (t) => {
  const dir = join(root, 'blender-override-work');
  const logFile = join(dir, 'blender-open.log');
  mkdirSync(dir, { recursive: true });
  useFakeBlender(t, fakeBlender(t, logFile));

  const dataDir = join(dir, 'data');
  mkdirSync(join(dataDir, 'view'), { recursive: true });
  writeFileSync(join(dataDir, 'view', 'agx-mhc.cube'), readFileSync(lutPath));
  const store = createStore(dataDir);
  const id = 'f_blend_ovr';
  const ws = store.workspace(id);
  mkdirSync(ws.resolve('shots'), { recursive: true });
  writeFileSync(ws.resolve('shots/s01.py'), 'x = 1\n');
  const film = {
    format: 'film/3.0',
    id,
    title: '覆写镜头测试',
    output: { size: [16, 8], fps: '24/1', frames: 4 },
    shots: [{
      id: 's01', in: 0, out: 4,
      source: 'three', host: 'page', mode: 'cards-data', colorRef: 'display',
      renderer: {
        source: 'blender', host: 'cycles', mode: 'build-script', entry: 'shots/s01.py',
        tiers: { final: { scale: 0.5 } },
      },
    }],
    style: { view: { scene: 'agx-mhc', display: 'srgb' } },
    predicates: { base: ['floor@1'] },
    delivery: { master: 'h264-crf14-bt709' },
  };
  const lock = {
    ...baseLock(),
    issuer: 'server',
    rev: 0,
    film: id,
    view: { 'agx-mhc': `sha256:${sha256(readFileSync(lutPath))}` },
  };
  writeFileSync(ws.resolve('film.json'), JSON.stringify(film));
  writeFileSync(ws.resolve('film.lock'), JSON.stringify(lock));
  ws.commitRevision(0);
  store.writeMeta(id, { id });

  const reviewer = {
    async review() {
      return { model: 'fake-reviewer', opinions: [], suggestedPredicates: [] };
    },
  };
  const work = createWork({ store, library: {}, reviewer, scheduler: new Scheduler() });

  // 1. render 作业：snapshot 必须复制到 intermediateDir/input，不能直接把 snapshots/rev-0 交给 Blender
  const jobId = work.submit(id, 'render', { tier: 'draft', rev: 0, plan: [{ shot: 's01', frames: [0, 1, 3] }] });
  await work.wait(id, jobId, 30);
  const { base, outcome } = work.view(id, jobId);
  assert.equal(base.status, 'succeeded', JSON.stringify(outcome));

  const renderOpens = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(renderOpens.length, 1);
  assert.ok(!renderOpens[0].entry.includes(`${join('snapshots', 'rev-0')}`), `render 作业不应把原始修订快照交给 Blender：${renderOpens[0].entry}`);
  assert.ok(renderOpens[0].entry.includes(join('input', 'shots', 's01.py')), `render 作业应使用副本目录：${renderOpens[0].entry}`);

  // 2. frames 模式审片：补渲原尺寸关键帧时同样隔离快照，且将 renderer.tiers.final.scale 归一为 1
  const revRes = await work.review(id, { brief: '核查覆写镜头' });
  assert.equal(revRes.data.status, 'ok');
  const allOpens = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(allOpens.length, 2, '审片补渲应触发一次 final 档 Blender open');
  assert.ok(!allOpens[1].entry.includes(`${join('snapshots', 'rev-0')}`), `审片补渲不应把原始修订快照交给 Blender：${allOpens[1].entry}`);
  assert.ok(allOpens[1].entry.includes(join('keyframes', '.input', 'shots', 's01.py')), `审片补渲应使用 keyframes/.input 副本：${allOpens[1].entry}`);

  // 核实审片补渲写入 shotCache 的键是 renderer.tiers.final.scale === 1 的规范化镜头，而非 0.5
  const cacheRoot = join(store.filmDir(id), 'deliver', '.shot-cache');
  const finalVersions = readdirSync(join(cacheRoot, 'final', 'shot-s01'));
  assert.equal(finalVersions.length, 1);
  const normalizedFilm = structuredClone(film);
  normalizedFilm.shots[0].renderer.tiers.final.scale = 1;
  const { determinism: _d, tier: _t, samples, size, subs, layers, ...five } = pipeline.buildShotCacheInputs({
    film: normalizedFilm, lock, shot: normalizedFilm.shots[0], filmDir: ws.root, tier: 'final', device: { backend: 'CPU', gpu: 'fake-cpu' },
  });
  const expected = computeFrameCacheKey({ ...five, renderSpec: { tier: 'final', samples, size, frame: 1, subs, layers } });
  assert.equal(`sha256:${finalVersions[0]}`, expected.shotKey, '审片补渲应将 renderer.tiers.final.scale 归一为 1 后入缓存');
});

test('目录型入口按目录内容递归且确定性排序算缓存键，二次渲染命中，多镜头目录按前缀隔离不串键', { skip: noFfmpeg }, async () => {
  const dir = join(root, 'dir-entry-cache');
  const filmDir = join(dir, 'film');
  mkdirSync(join(filmDir, 'shots', 'pack-a', 'sub'), { recursive: true });
  mkdirSync(join(filmDir, 'shots', 'pack-b', 'sub'), { recursive: true });
  writeFileSync(join(filmDir, 'shots', 'pack-a', 'pack.json'), '{"id":"a"}\n');
  writeFileSync(join(filmDir, 'shots', 'pack-a', 'sub', 'mesh.bin'), 'mesh-a-1');
  writeFileSync(join(filmDir, 'shots', 'pack-a', 'a.txt'), 'alpha');
  writeFileSync(join(filmDir, 'shots', 'pack-b', 'pack.json'), '{"id":"b"}\n');
  writeFileSync(join(filmDir, 'shots', 'pack-b', 'sub', 'mesh.bin'), 'mesh-b-1');
  writeFileSync(join(filmDir, 'shots', 's03.py'), 'script = 1\n');

  const cache = openShotCache(join(dir, 'deliver', '.shot-cache'));
  const lock = baseLock();
  const film = {
    format: 'film/3.0',
    id: 'f_dir_cache',
    output: { size: SIZE, fps: '24/1', frames: 6 },
    shots: [
      { id: 's01', in: 0, out: 2, source: 'core', host: 'offscreen', mode: 'build-script', entry: 'shots/pack-a', colorRef: 'display' },
      { id: 's02', in: 2, out: 4, source: 'core', host: 'offscreen', mode: 'build-script', entry: 'shots/pack-b', colorRef: 'display' },
      { id: 's03', in: 4, out: 6, source: 'blender', host: 'cycles', mode: 'build-script', entry: 'shots/s03.py', colorRef: 'display' },
    ],
    style: { view: { scene: 'agx-mhc', display: 'srgb' } },
  };

  const in1 = pipeline.buildShotCacheInputs({ film, lock, shot: film.shots[0], filmDir, tier: 'draft' });
  const in2 = pipeline.buildShotCacheInputs({ film, lock, shot: film.shots[1], filmDir, tier: 'draft' });
  const in3 = pipeline.buildShotCacheInputs({ film, lock, shot: film.shots[2], filmDir, tier: 'draft' });
  assert.deepEqual(
    in1.loadedFiles.map((f) => f.path),
    ['shots/pack-a/a.txt', 'shots/pack-a/pack.json', 'shots/pack-a/sub/mesh.bin'],
    's01 应递归且确定性排序收集自身目录，不含其他镜头目录与脚本',
  );
  assert.deepEqual(
    in2.loadedFiles.map((f) => f.path),
    ['shots/pack-b/pack.json', 'shots/pack-b/sub/mesh.bin'],
    's02 只收集自身目录',
  );
  assert.deepEqual(
    in3.loadedFiles.map((f) => f.path),
    ['shots/s03.py'],
    's03 文件型入口不应被其他镜头的目录型场景包污染',
  );

  const plan = film.shots.map((shot) => ({ shot, frames: [shot.in, shot.in + 1] }));
  const round1 = await pipeline.renderPlan({ film, lock, filmDir, tier: 'draft', plan, outDir: join(dir, 'j1'), pool: recordingPool(), lutPath, cache });
  assert.deepEqual([round1.renderedFrames, round1.cachedFrames], [6, 0]);

  const pool2 = recordingPool();
  const round2 = await pipeline.renderPlan({ film, lock, filmDir, tier: 'draft', plan, outDir: join(dir, 'j2'), pool: pool2, lutPath, cache });
  assert.deepEqual([round2.renderedFrames, round2.cachedFrames], [0, 6], '目录型入口二次渲染必须命中缓存');
  assert.deepEqual(pool2.calls, {});

  // 修改 s02 目录内子文件：仅 s02 失效重渲，s01 与 s03 照常命中
  writeFileSync(join(filmDir, 'shots', 'pack-b', 'sub', 'mesh.bin'), 'mesh-b-2');
  const pool3 = recordingPool();
  const round3 = await pipeline.renderPlan({ film, lock, filmDir, tier: 'draft', plan, outDir: join(dir, 'j3'), pool: pool3, lutPath, cache });
  assert.deepEqual([round3.renderedFrames, round3.cachedFrames], [2, 4]);
  assert.deepEqual(Object.keys(pool3.calls), ['s02'], '改 pack-b 不得污染 s01 与 s03 的缓存键');

  // 修改 s01 目录内文件：仅 s01 失效重渲
  writeFileSync(join(filmDir, 'shots', 'pack-a', 'pack.json'), '{"id":"a-v2"}\n');
  const pool4 = recordingPool();
  const round4 = await pipeline.renderPlan({ film, lock, filmDir, tier: 'draft', plan, outDir: join(dir, 'j4'), pool: pool4, lutPath, cache });
  assert.deepEqual([round4.renderedFrames, round4.cachedFrames], [2, 4]);
  assert.deepEqual(Object.keys(pool4.calls), ['s01'], '改 pack-a 仅使 s01 失效');
});

test('rekey 不吞未知文件系统错误（EACCES），仅对预期镜头输入错退回不走缓存', { skip: noFfmpeg || noPosixScript || (process.getuid?.() === 0 && 'root 用户忽略文件只读权限') }, async (t) => {
  const dir = join(root, 'rekey-error');
  const filmDir = join(dir, 'film');
  mkdirSync(join(filmDir, 'shots'), { recursive: true });
  const lockedFile = join(filmDir, 'shots', 's01.py');
  writeFileSync(lockedFile, 'a = 1\n');
  chmodSync(lockedFile, 0o000);
  t.after(() => { try { chmodSync(lockedFile, 0o644); } catch {} });

  const cache = openShotCache(join(dir, 'deliver', '.shot-cache'));
  const lock = baseLock();
  const film = {
    format: 'film/3.0',
    id: 'f_eacces',
    output: { size: SIZE, fps: '24/1', frames: 2 },
    shots: [{ id: 's01', in: 0, out: 2, source: 'blender', host: 'cycles', mode: 'build-script', entry: 'shots/s01.py', colorRef: 'display' }],
    style: { view: { scene: 'agx-mhc', display: 'srgb' } },
  };
  await assert.rejects(
    pipeline.renderPlan({ film, lock, filmDir, tier: 'draft', plan: [{ shot: film.shots[0], frames: [0, 1] }], outDir: join(dir, 'j1'), pool: recordingPool(), lutPath, cache }),
    (e) => e?.code === 'EACCES',
    '权限错误不得被 rekey 静默吞掉',
  );

  // 预期镜头输入错（非法卡引用）：rekey 退回不走缓存，不抛错，由帧源照常执行
  const badCardFilm = {
    format: 'film/3.0',
    id: 'f_bad_card',
    output: { size: SIZE, fps: '24/1', frames: 2 },
    shots: [{
      id: 's01', in: 0, out: 2, source: 'three', host: 'page', mode: 'cards-data', colorRef: 'display',
      cards: [{ as: 'bad', use: 'not-a-card-ref', params: {} }],
    }],
    style: { view: { scene: 'agx-mhc', display: 'srgb' } },
  };
  const fallbackPool = recordingPool();
  const res = await pipeline.renderPlan({
    film: badCardFilm, lock, filmDir, tier: 'draft',
    plan: [{ shot: badCardFilm.shots[0], frames: [0, 1] }], outDir: join(dir, 'j2'), pool: fallbackPool, lutPath, cache,
  });
  assert.deepEqual([res.renderedFrames, res.cachedFrames], [2, 0]);
  assert.equal(fallbackPool.calls.s01.render, 2);
});

test('无声成片调用 observeMetrics 不报 500；有声成片保持响度读数；损坏成片仍报 failure.ffmpeg', { skip: noFfmpeg }, async () => {
  const dir = join(root, 'observe-metrics-audio');
  const store = createStore(join(dir, 'data'));
  const work = createWork({ store, library: {}, reviewer: null, scheduler: new Scheduler() });

  const setupDelivered = (id, makeMedia) => {
    const ws = store.workspace(id);
    const film = {
      format: 'film/3.0',
      id,
      output: { size: [64, 36], fps: '24/1', frames: 12 },
      shots: [{ id: 's01', in: 0, out: 12, source: 'three', host: 'page', mode: 'cards-data', colorRef: 'display' }],
      style: { view: { scene: 'agx-mhc', display: 'srgb' } },
      predicates: { base: ['floor@1'] },
      delivery: { master: 'h264-crf14-bt709' },
      audio: { mode: 'none' },
    };
    writeFileSync(ws.resolve('film.json'), JSON.stringify(film));
    ws.commitRevision(0);
    const bundleDir = join(store.filmDir(id), 'deliver', 'job-1', 'bundle');
    mkdirSync(bundleDir, { recursive: true });
    const master = join(bundleDir, 'master.mp4');
    makeMedia(master);
    store.writeMeta(id, { id, lastDeliver: { job: 'job-1', rev: 0, dir: 'deliver/job-1/bundle', ok: true } });
    return master;
  };

  // 1. 无声成片：默认全量指标与单点 audioLoudness 均正常返回，不报 500
  setupDelivered('f_silent', (master) => {
    execFileSync('ffmpeg', [
      '-nostdin', '-hide_banner', '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=gray:s=64x36:r=24:d=0.5',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', master,
    ]);
  });
  const allSilent = await work.observeMetrics('f_silent', {});
  assert.equal(allSilent.data.expectedCount, 7);
  assert.equal(allSilent.data.actualCount, 7);
  const silentSpec = allSilent.data.items.find((i) => i.metric === 'deliverSpec');
  const silentAudio = allSilent.data.items.find((i) => i.metric === 'audioLoudness');
  assert.equal(silentSpec?.value?.frames, 12);
  assert.deepEqual(silentAudio, {
    metric: 'audioLoudness',
    unit: 'LUFS',
    value: null,
    details: { status: 'no-audio', truePeakDbtp: null },
  });

  const onlySilentAudio = await work.observeMetrics('f_silent', { metrics: ['audioLoudness'] });
  assert.equal(onlySilentAudio.data.expectedCount, 1);
  assert.equal(onlySilentAudio.data.actualCount, 1);
  assert.deepEqual(onlySilentAudio.data.items[0], silentAudio);

  // 2. 有声成片：保持原有响度与真峰值读数
  setupDelivered('f_voiced', (master) => {
    execFileSync('ffmpeg', [
      '-nostdin', '-hide_banner', '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=gray:s=64x36:r=24:d=0.5',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.5',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-ac', '2', '-ar', '48000', master,
    ]);
  });
  const voiced = await work.observeMetrics('f_voiced', { metrics: ['deliverSpec', 'audioLoudness'] });
  assert.equal(voiced.data.expectedCount, 2);
  assert.equal(voiced.data.actualCount, 2);
  const voicedAudio = voiced.data.items.find((i) => i.metric === 'audioLoudness');
  assert.equal(voicedAudio.unit, 'LUFS');
  assert.equal(typeof voicedAudio.value, 'number');
  assert.ok(Number.isFinite(voicedAudio.value), `有声片响度应为有限数：${voicedAudio.value}`);
  assert.equal(typeof voicedAudio.details?.truePeakDbtp, 'number');
  assert.equal(voicedAudio.details?.status, undefined);

  // 3. 损坏成片：不得误判为无音轨，仍报 failure.ffmpeg（500）
  setupDelivered('f_corrupt', (master) => {
    writeFileSync(master, Buffer.from('not-a-valid-mp4-container'));
  });
  await assert.rejects(
    work.observeMetrics('f_corrupt', { metrics: ['audioLoudness'] }),
    (e) => e?.code === 'failure.ffmpeg' && e?.status === 500,
    '损坏成片仍应报 failure.ffmpeg（500）',
  );
});

test('同一个核心场景包用目录和 pack.json 两种入口引用时建键口径一致：改网格两镜头均换键，不改时两键稳定', async () => {
  const dir = join(root, 'pack-entry-parity');
  const filmDir = join(dir, 'film');
  mkdirSync(join(filmDir, 'shots'), { recursive: true });
  const packRoot = join(filmDir, 'shots', 'pack');
  writePack(packRoot, platesPack());
  writeFileSync(join(filmDir, 'shots', 's03.py'), 'script = 1\n');

  const lock = baseLock();
  const film = {
    format: 'film/3.0',
    id: 'f_pack_parity',
    output: { size: SIZE, fps: '24/1', frames: 6 },
    shots: [
      { id: 's01', in: 0, out: 2, source: 'core', host: 'offscreen', mode: 'build-script', entry: 'shots/pack', colorRef: 'display' },
      { id: 's02', in: 2, out: 4, source: 'core', host: 'offscreen', mode: 'build-script', entry: 'shots/pack/pack.json', colorRef: 'display' },
      { id: 's03', in: 4, out: 6, source: 'blender', host: 'cycles', mode: 'build-script', entry: 'shots/s03.py', colorRef: 'display' },
    ],
    style: { view: { scene: 'agx-mhc', display: 'srgb' } },
  };

  const keyFor = (shot, targetFilm = film) => {
    const inputs = pipeline.buildShotCacheInputs({ film: targetFilm, lock, shot, filmDir, tier: 'draft' });
    const { determinism: _d, tier, samples, size, subs, layers, ...five } = inputs;
    return {
      inputs,
      entry: computeFrameCacheKey({ ...five, renderSpec: { tier, samples, size, frame: 0, subs, layers } }),
    };
  };

  const a1 = keyFor(film.shots[0]);
  const b1 = keyFor(film.shots[1]);
  const c1 = keyFor(film.shots[2]);

  assert.deepEqual(b1.inputs.loadedFiles, a1.inputs.loadedFiles, '目录入口与 pack.json 入口必须对同一个场景包的全部文件建键');
  assert.ok(b1.inputs.loadedFiles.some((f) => f.path === 'shots/pack/geometry.glb'), 'pack.json 入口必须把网格文件纳入缓存键');
  assert.deepEqual(c1.inputs.loadedFiles.map((f) => f.path), ['shots/s03.py'], '其他镜头不得被场景包文件污染');

  // 未改动文件时，两个镜头的缓存键保持稳定
  const a1Again = keyFor(film.shots[0]);
  const b1Again = keyFor(film.shots[1]);
  assert.equal(a1Again.entry.shotKey, a1.entry.shotKey, '未改文件时目录入口镜头 shotKey 应稳定');
  assert.equal(a1Again.entry.key, a1.entry.key, '未改文件时目录入口镜头帧键应稳定');
  assert.equal(b1Again.entry.shotKey, b1.entry.shotKey, '未改文件时 pack.json 入口镜头 shotKey 应稳定');
  assert.equal(b1Again.entry.key, b1.entry.key, '未改文件时 pack.json 入口镜头帧键应稳定');

  // 仅存在 pack.json 入口的核心镜头时，其他镜头同样不应被该包文件污染
  const onlyManifestFilm = {
    ...film,
    output: { ...film.output, frames: 4 },
    shots: [{ ...film.shots[1], in: 0, out: 2 }, { ...film.shots[2], in: 2, out: 4 }],
  };
  const cOnly = keyFor(onlyManifestFilm.shots[1], onlyManifestFilm);
  assert.deepEqual(cOnly.inputs.loadedFiles.map((f) => f.path), ['shots/s03.py'], '仅有 pack.json 入口镜头时也不得污染其他镜头');

  // 修改场景包内的网格文件后，两种入口写法的缓存键必须同时变化，且其他镜头不变
  const meshPath = join(packRoot, 'geometry.glb');
  const meshBefore = readFileSync(meshPath);
  const meshAfter = Buffer.concat([meshBefore, Buffer.from([1, 2, 3, 4])]);
  writeFileSync(meshPath, meshAfter);

  const a2 = keyFor(film.shots[0]);
  const b2 = keyFor(film.shots[1]);
  const c2 = keyFor(film.shots[2]);
  assert.notEqual(a2.entry.shotKey, a1.entry.shotKey, '改网格后目录入口镜头 shotKey 必须变化');
  assert.notEqual(a2.entry.key, a1.entry.key, '改网格后目录入口镜头帧键必须变化');
  assert.notEqual(b2.entry.shotKey, b1.entry.shotKey, '改网格后 pack.json 入口镜头 shotKey 必须变化');
  assert.notEqual(b2.entry.key, b1.entry.key, '改网格后 pack.json 入口镜头帧键必须变化');
  assert.deepEqual(b2.inputs.loadedFiles, a2.inputs.loadedFiles, '改网格后两种入口的文件摘要仍应一致');
  assert.equal(c2.entry.shotKey, c1.entry.shotKey, '改场景包网格不应影响无关镜头');

  // 改动后再重复计算，两个新键继续保持稳定
  assert.equal(keyFor(film.shots[0]).entry.key, a2.entry.key);
  assert.equal(keyFor(film.shots[1]).entry.key, b2.entry.key);

  if (hasFfmpeg()) {
    const cache = openShotCache(join(dir, 'deliver', '.shot-cache'));
    const corePlan = [
      { shot: film.shots[0], frames: [0, 1] },
      { shot: film.shots[1], frames: [2, 3] },
    ];
    const r1 = await pipeline.renderPlan({ film, lock, filmDir, tier: 'draft', plan: corePlan, outDir: join(dir, 'j1'), pool: recordingPool(), lutPath, cache });
    assert.deepEqual([r1.renderedFrames, r1.cachedFrames], [4, 0]);
    const poolHit = recordingPool();
    const r2 = await pipeline.renderPlan({ film, lock, filmDir, tier: 'draft', plan: corePlan, outDir: join(dir, 'j2'), pool: poolHit, lutPath, cache });
    assert.deepEqual([r2.renderedFrames, r2.cachedFrames], [0, 4], '未改网格时两镜头均应命中缓存');
    assert.deepEqual(poolHit.calls, {});

    writeFileSync(meshPath, Buffer.concat([meshAfter, Buffer.from([5, 6, 7, 8])]));
    const poolMiss = recordingPool();
    const r3 = await pipeline.renderPlan({ film, lock, filmDir, tier: 'draft', plan: corePlan, outDir: join(dir, 'j3'), pool: poolMiss, lutPath, cache });
    assert.deepEqual([r3.renderedFrames, r3.cachedFrames], [4, 0], '改网格后两镜头均应失效重渲');
    assert.deepEqual(Object.keys(poolMiss.calls).sort(), ['s01', 's02']);
  }
});

test('视频数据截断的 MP4 单查响度时照实报解码失败，只有视频流的正常小片回无音轨', { skip: noFfmpeg }, async () => {
  const dir = join(root, 'observe-metrics-truncated');
  const store = createStore(join(dir, 'data'));
  const work = createWork({ store, library: {}, reviewer: null, scheduler: new Scheduler() });

  const setupDelivered = (id, makeMedia) => {
    const ws = store.workspace(id);
    const film = {
      format: 'film/3.0',
      id,
      output: { size: [64, 36], fps: '24/1', frames: 24 },
      shots: [{ id: 's01', in: 0, out: 24, source: 'three', host: 'page', mode: 'cards-data', colorRef: 'display' }],
      style: { view: { scene: 'agx-mhc', display: 'srgb' } },
      predicates: { base: ['floor@1'] },
      delivery: { master: 'h264-crf14-bt709' },
      audio: { mode: 'none' },
    };
    writeFileSync(ws.resolve('film.json'), JSON.stringify(film));
    ws.commitRevision(0);
    const bundleDir = join(store.filmDir(id), 'deliver', 'job-1', 'bundle');
    mkdirSync(bundleDir, { recursive: true });
    const master = join(bundleDir, 'master.mp4');
    makeMedia(master);
    store.writeMeta(id, { id, lastDeliver: { job: 'job-1', rev: 0, dir: 'deliver/job-1/bundle', ok: true } });
    return master;
  };

  // 1. 只有视频流的正常小片（带 faststart 容器头在前）：单查响度应回无音轨
  const validMaster = setupDelivered('f_video_only_ok', (master) => {
    execFileSync('ffmpeg', [
      '-nostdin', '-hide_banner', '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=s=64x36:r=24:d=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', master,
    ]);
  });
  const okRes = await work.observeMetrics('f_video_only_ok', { metrics: ['audioLoudness'] });
  assert.equal(okRes.data.expectedCount, 1);
  assert.equal(okRes.data.actualCount, 1);
  assert.deepEqual(okRes.data.items[0], {
    metric: 'audioLoudness',
    unit: 'LUFS',
    value: null,
    details: { status: 'no-audio', truePeakDbtp: null },
  });

  // 2. 把后半截字节截掉的 MP4（容器头仍可读、视频数据已截断）：不得误判为无音轨，应报 failure.ffmpeg
  const fullBytes = readFileSync(validMaster);
  setupDelivered('f_video_truncated', (master) => {
    writeFileSync(master, fullBytes.subarray(0, Math.floor(fullBytes.length / 2)));
  });
  await assert.rejects(
    work.observeMetrics('f_video_truncated', { metrics: ['audioLoudness'] }),
    (e) => e?.code === 'failure.ffmpeg' && e?.status === 500,
    '视频数据被截断的 MP4 单查响度不得误报无音轨，应报 failure.ffmpeg（500）',
  );

  // 3. 恰好在数据包边界截断掉后半段帧的 MP4（前段可解码但总帧数少于容器头声明）：同样应报 failure.ffmpeg
  const packets = JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', '-show_packets', '-show_entries', 'packet=pos', '-of', 'json', validMaster,
  ], { encoding: 'utf8' })).packets;
  const cutPos = Number(packets[Math.floor(packets.length / 2)].pos);
  setupDelivered('f_video_pkt_truncated', (master) => {
    writeFileSync(master, fullBytes.subarray(0, cutPos));
  });
  await assert.rejects(
    work.observeMetrics('f_video_pkt_truncated', { metrics: ['audioLoudness'] }),
    (e) => e?.code === 'failure.ffmpeg' && e?.status === 500,
    '在包边界截断缺失后半段帧的 MP4 单查响度应报 failure.ffmpeg（500）',
  );
});
