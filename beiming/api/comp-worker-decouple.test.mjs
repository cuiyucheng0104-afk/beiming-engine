// API 交付链路与独立 comp-worker 解耦集成测试：
// 1) 证明进入 comp 阶段启动独立 comp-worker 时，渲染期 GPU/帧源进程已显式停止（活跃数 === 0）；
// 2) 证明交付六件套与直接 comp.deliver 逐位一致且通过 verifyDeliveryBundle / deliverSpec；
// 3) 证明全缓存命中再交付时 L2 零帧源拉起且 comp-worker 仍隔离运行；
// 4) 证明 work.cancel / AbortSignal 取消时正确终止 comp-worker 子进程树并注销托管 PID。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CompError, deliver as compDeliver, verifyDeliveryBundle } from '../comp/index.mjs';
import { listManagedPids, onManagedPidChange } from '../host/page/gpu.mjs';
import { Scheduler } from '../jobs/index.mjs';
import { eventsTable } from '../kernel/eval/index.mjs';
import { deliverSpec } from '../observe/index.mjs';
import { deliverBundle } from './pipeline.mjs';
import { analyticAgxCube, threeImage } from './runtime.mjs';
import { createStore } from './store.mjs';
import { createWork } from './work.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const LOCK_MIN = JSON.parse(readFileSync(join(HERE, '../kernel/contracts/lock/examples/minimal.json'), 'utf8'));
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const SIZE = [32, 16];
const FRAMES = 4;

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return e?.code === 'EPERM'; }
}

async function waitPidDead(pid, timeoutMs = 4000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (!pidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 30));
  }
  return !pidAlive(pid);
}

/** 构造模拟活跃 GPU 帧源池工厂：精确记录每次池的启停、当前全局活跃 GPU 帧源数与调用时序。 */
function createInstrumentedPoolFactory(tracker) {
  let poolSeq = 0;
  return function makeFakePool() {
    const id = ++poolSeq;
    const renders = {};
    const activeDevices = new Set();
    let stopped = false;
    const pool = {
      id,
      renders,
      activeCount: () => activeDevices.size,
      async get(source, device = 'auto') {
        if (stopped) throw new Error(`pool#${id} 已停止，不能再次拉起 ${source}`);
        const key = `${source}:${device}`;
        if (!activeDevices.has(key)) {
          activeDevices.add(key);
          tracker.activeSources++;
          tracker.timeline.push(`pool#${id}:start:${key}`);
        }
        return {
          async open(input, env) {
            const { shot } = input;
            const [w, h] = input.output.size;
            let seq = 0;
            return {
              async render(localFrame, _opts, want = ['color', 'objectId', 'meta']) {
                renders[shot.id] = (renders[shot.id] ?? 0) + 1;
                const sub = `r${String(seq++).padStart(3, '0')}-f${String(localFrame).padStart(4, '0')}`;
                mkdirSync(join(env.workspace, sub), { recursive: true });
                const val = 0.25 + ((localFrame + 1) / (FRAMES + 2)) * 0.5;
                const color = new Float32Array(w * h * 4);
                for (let i = 0; i < w * h; i++) {
                  color[i * 4] = val;
                  color[i * 4 + 1] = val * 0.8;
                  color[i * 4 + 2] = val * 0.6;
                  color[i * 4 + 3] = 1;
                }
                const colorBytes = Buffer.from(color.buffer);
                const [bx0, by0, bx1, by1] = [4, 2, w - 4, h - 2];
                const obj = new Uint32Array(w * h);
                for (let y = by0; y < by1; y++) {
                  for (let x = bx0; x < bx1; x++) obj[y * w + x] = 1;
                }
                const objBytes = Buffer.from(obj.buffer);
                const layers = {};
                if (want.includes('color')) {
                  writeFileSync(join(env.workspace, sub, 'color.f32'), colorBytes);
                  layers.color = { file: `${sub}/color.f32`, shape: [h, w, 4] };
                }
                if (want.includes('objectId')) {
                  writeFileSync(join(env.workspace, sub, 'objectId.u32'), objBytes);
                  layers.objectId = { file: `${sub}/objectId.u32`, shape: [h, w, 1] };
                }
                const meta = {
                  format: 'meta/0.1',
                  film: input.film,
                  shot: shot.id,
                  frame: shot.in + localFrame,
                  shotFrame: localFrame,
                  size: [w, h],
                  entities: [{ id: 1, name: 'hero', role: 'hero', bbox2d: [bx0, by0, bx1, by1], visible: 1, pxArea: ((bx1 - bx0) * (by1 - by0)) / (w * h) }],
                  events: [],
                  stats: { luma: { p1: val, p50: val, p99: val }, tris: 2 },
                  source: { id: shot.source, renderer: source, tier: env.tier, backend: 'Vulkan', gpu: 'fake-gpu' },
                  timing: { stateMs: 0.5, renderMs: 1.5, readbackMs: 0.5 },
                  hash: { color: `sha256:${sha(colorBytes)}` },
                };
                return { meta, layers };
              },
              async close() {},
            };
          },
        };
      },
      async stop() {
        if (stopped) return { ok: true, complete: true, timedOut: false, errors: [] };
        stopped = true;
        const n = activeDevices.size;
        activeDevices.clear();
        tracker.activeSources -= n;
        tracker.timeline.push(`pool#${id}:stop:released=${n}`);
        return { ok: true, complete: true, timedOut: false, errors: [] };
      },
    };
    tracker.pools.push(pool);
    return pool;
  };
}

let root, lutPath, lutSha;

before(() => {
  root = mkdtempSync(join(tmpdir(), 'beiming-api-comp-decouple-'));
  lutPath = join(root, 'agx.cube');
  writeFileSync(lutPath, analyticAgxCube());
  lutSha = sha(readFileSync(lutPath));
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

function setupFilmWorkspace(name) {
  const dataDir = join(root, name, 'data');
  const scratchRoot = join(root, name, 'scratch');
  mkdirSync(join(dataDir, 'view'), { recursive: true });
  mkdirSync(scratchRoot, { recursive: true });
  writeFileSync(join(dataDir, 'view', 'agx-mhc.cube'), readFileSync(lutPath));
  const store = createStore(dataDir);
  const id = `f_${name.replace(/[^a-z0-9]/gi, '_')}`;
  const ws = store.workspace(id);
  const film = {
    format: 'film/3.0',
    id,
    title: '独立合成解耦验证',
    seed: 13,
    output: { size: SIZE, fps: '24/1', frames: FRAMES },
    shots: [{ id: 's01', in: 0, out: FRAMES, seed: 29, source: 'three', host: 'page', mode: 'cards-data', colorRef: 'display', roles: { hero: 'hero' } }],
    style: { view: { scene: 'agx-mhc', display: 'srgb' } },
    predicates: { base: ['floor@1'] },
    delivery: { master: 'h264-crf14-bt709', web: true, contact: true },
  };
  const lock = {
    ...structuredClone(LOCK_MIN),
    issuer: 'server',
    rev: 0,
    film: id,
    sources: { three: { host: 'page', image: threeImage({ effective: true }), version: '0.187.0' } },
    view: { 'agx-mhc': `sha256:${lutSha}` },
    seeds: { film: 13, s01: 29 },
    shots: { s01: { shutterSamples: 1 } },
  };
  writeFileSync(ws.resolve('film.json'), `${JSON.stringify(film, null, 2)}\n`);
  writeFileSync(ws.resolve('film.lock'), `${JSON.stringify(lock, null, 2)}\n`);
  ws.commitRevision(0);
  store.writeMeta(id, { id });
  return { store, id, film, lock, ws, scratchRoot };
}

test('deliver 作业：comp-worker 启动前活跃 GPU 帧源数为 0，产物六件套与直接 comp.deliver 逐位一致，二轮缓存全命中零帧源拉起', async () => {
  const { store, id, film, ws, scratchRoot } = setupFilmWorkspace('gpu_release');
  const tracker = { activeSources: 0, timeline: [], pools: [], scratchRoot };
  let activeAtCompStart = -1;
  let renderPoolActiveAtCompStart = -1;
  let compWorkerPid = null;
  let capturedRecords = null;

  const work = createWork({
    store,
    library: {},
    reviewer: null,
    scheduler: new Scheduler(),
    createSourcePool: createInstrumentedPoolFactory(tracker),
    async runDeliverBundle(opts) {
      activeAtCompStart = tracker.activeSources;
      renderPoolActiveAtCompStart = tracker.pools[0]?.activeCount() ?? -1;
      tracker.timeline.push(`comp:start:activeSources=${tracker.activeSources}`);
      capturedRecords = opts.records;
      const res = await deliverBundle(opts);
      compWorkerPid = res.workerPid;
      tracker.timeline.push(`comp:done:workerPid=${res.workerPid}:activeSources=${tracker.activeSources}`);
      return res;
    },
  });

  // 1) 首次冷渲交付
  const jobId = work.submit(id, 'deliver', { rev: 0, tier: 'final' });
  await work.wait(id, jobId, 60);
  const { job, base, outcome } = work.view(id, jobId);
  assert.equal(base.status, 'succeeded', JSON.stringify(outcome));
  assert.equal(outcome.ok, true, JSON.stringify(outcome));

  // 核心断言：进入 comp-worker 时，活跃 GPU 帧源进程数为 0！
  assert.equal(activeAtCompStart, 0, `comp-worker 启动时活跃 GPU 帧源数必须为 0，实测 ${activeAtCompStart}，时序：${tracker.timeline.join(' -> ')}`);
  assert.equal(renderPoolActiveAtCompStart, 0, 'render 帧源池在进入 comp 前必须已完全停止');
  assert.equal(tracker.activeSources, 0, 'deliver 结束后活跃帧源数必须为 0');
  assert.ok(Number.isInteger(compWorkerPid) && compWorkerPid !== process.pid, `comp 必须在独立子进程运行：${compWorkerPid}`);

  // 确认步骤顺序保持 render -> comp -> l2 -> l3 -> l4 -> l5 -> report 不变
  assert.deepEqual(job.steps.map((s) => s.name), ['render', 'comp', 'l2', 'l3', 'l4', 'l5', 'report']);

  // 确认 sourceRenders 汇总了 render（4 帧）+ L2 探针（6 帧）= 10 次
  assert.deepEqual(outcome.sourceRenders, { s01: 10 }, 'L2 临时帧源池的渲染计数必须正确并入 sourceRenders');

  // 确认交付六件套通过 verifyDeliveryBundle 与 deliverSpec，且与直接 compDeliver 逐位一致
  const bundleDir = join(store.filmDir(id), 'deliver', jobId, 'bundle');
  assert.equal(Object.keys(verifyDeliveryBundle(bundleDir).files).length, 6);
  const spec = await deliverSpec(join(bundleDir, 'master.mp4'));
  assert.equal(spec.metric, 'metric:deliverSpec');
  assert.equal(spec.value.color_space, 'bt709');
  assert.equal(spec.value.width, SIZE[0]);
  assert.equal(spec.value.height, SIZE[1]);
  assert.equal(spec.value.frames, FRAMES);

  const directDir = join(root, 'direct-ref-bundle');
  const direct = compDeliver({
    film,
    events: eventsTable(film),
    lock: ws.resolve('film.lock'),
    frames: { s01: { pattern: join(capturedRecords[0].exr, '..', 'l%04d.exr'), start: 0, kind: 'exr', transfer: 'linear' } },
    view: { lutPath },
    outDir: directDir,
    tier: 'final',
  });
  const bundleReport = JSON.parse(readFileSync(join(bundleDir, 'report.json'), 'utf8'));
  assert.equal(bundleReport.files['master.mp4'].sha256, direct.files['master.mp4'].sha256, '独立 comp-worker 交付母版必须与直接 compDeliver 逐位一致');

  // 2) 第二次全缓存命中交付：render 与 L2 均零帧源启动，comp 仍在独立进程完成
  const poolsBeforeHot = tracker.pools.length;
  const timelineBeforeHot = tracker.timeline.length;
  const hotJobId = work.submit(id, 'deliver', { rev: 0, tier: 'final' });
  await work.wait(id, hotJobId, 60);
  const hotView = work.view(id, hotJobId);
  assert.equal(hotView.base.status, 'succeeded', JSON.stringify(hotView.outcome));
  assert.equal(hotView.outcome.ok, true);
  assert.deepEqual(hotView.outcome.sourceRenders, {}, '全缓存命中再交付不得启动帧源');
  const hotTimeline = tracker.timeline.slice(timelineBeforeHot);
  assert.equal(hotTimeline.some((e) => /^pool#\d+:start:/.test(e)), false, `全缓存命中不得拉起任何帧源：${hotTimeline.join(' -> ')}`);
  assert.equal(tracker.pools.length, poolsBeforeHot + 2);
  assert.equal(tracker.activeSources, 0);
  assert.equal(Object.keys(verifyDeliveryBundle(join(store.filmDir(id), 'deliver', hotJobId, 'bundle')).files).length, 6);
});

test('deliver 作业在 comp 阶段被取消时：正确终止独立 comp-worker 子进程树且注销托管 PID', async () => {
  const { store, id, scratchRoot } = setupFilmWorkspace('comp_cancel');
  const tracker = { activeSources: 0, timeline: [], pools: [], scratchRoot };
  let cancelTriggered = false;
  let capturedPid = null;

  let work;
  let jobId;
  work = createWork({
    store,
    library: {},
    reviewer: null,
    scheduler: new Scheduler(),
    createSourcePool: createInstrumentedPoolFactory(tracker),
    async runDeliverBundle(opts) {
      assert.equal(tracker.activeSources, 0, '取消场景进入 comp 前活跃帧源也必须为 0');
      const beforePids = new Set(listManagedPids());
      const off = onManagedPidChange((entries) => {
        if (cancelTriggered) return;
        const added = entries.find((e) => !beforePids.has(e.pid));
        if (added) {
          capturedPid = added.pid;
          cancelTriggered = true;
          off();
          work.cancel(id, jobId);
        }
      });
      try {
        return await deliverBundle(opts);
      } finally {
        off();
      }
    },
  });

  jobId = work.submit(id, 'deliver', { rev: 0, tier: 'final' });
  await work.wait(id, jobId, 30);
  const { base } = work.view(id, jobId);
  assert.equal(tracker.activeSources, 0);
  assert.equal(cancelTriggered, true, '必须确定性捕获独立 comp-worker 启动事件并触发取消');
  assert.equal(base.status, 'canceled');
  assert.ok(capturedPid && capturedPid !== process.pid);
  assert.equal(await waitPidDead(capturedPid, 4000), true, `被取消的 comp-worker 进程 ${capturedPid} 未退出`);
  assert.equal(listManagedPids().includes(capturedPid), false, '取消后必须从托管 PID 列表注销');

  // 确定性验证：显式预取消的 signal 直接拦截 deliverBundle，且非法母版/跨亲和域配置返回精确错误码
  const preAborted = new AbortController();
  preAborted.abort('explicit-cancel');
  await assert.rejects(
    deliverBundle({
      film: JSON.parse(readFileSync(join(store.filmDir(id), 'film.json'), 'utf8')),
      lock: join(store.filmDir(id), 'film.lock'),
      records: Array.from({ length: FRAMES }, (_, i) => ({
        shot: 's01', frame: i, exr: join(store.filmDir(id), 'deliver', jobId, 'frames', 's01', 'exr', `l${String(i).padStart(4, '0')}.exr`),
      })),
      lutPath,
      outDir: join(root, 'pre-aborted-out'),
      signal: preAborted.signal,
    }),
    (err) => err === 'explicit-cancel',
  );
  assert.equal(existsSync(join(root, 'pre-aborted-out')), false);

  const records = Array.from({ length: FRAMES }, (_, i) => ({
    shot: 's01', frame: i, exr: join(store.filmDir(id), 'deliver', jobId, 'frames', 's01', 'exr', `l${String(i).padStart(4, '0')}.exr`),
  }));
  const filmObj = JSON.parse(readFileSync(join(store.filmDir(id), 'film.json'), 'utf8'));
  const lockFile = join(store.filmDir(id), 'film.lock');

  await assert.rejects(
    deliverBundle({
      film: filmObj, lock: lockFile, records, lutPath, outDir: join(root, 'bad-master-out'),
      deliveryTier: 'master', encoder: { family: 'vpu-proxy' }, async: true,
    }),
    (err) => err instanceof CompError && err.code === 'contract.proxy-profile-forbidden-for-master',
  );
  await assert.rejects(
    deliverBundle({
      film: filmObj, lock: lockFile, records, lutPath, outDir: join(root, 'bad-locality-out'),
      locality: { group: 'rack-a', hardAffinity: true, maxWanBytes: 1 }, localityGroup: 'rack-b', async: true,
    }),
    (err) => err instanceof CompError && err.code === 'contract.locality-wan-budget-exceeded',
  );
});
