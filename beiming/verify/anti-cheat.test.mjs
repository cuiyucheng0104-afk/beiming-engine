// 防作弊核查单测：覆盖渲染器进程对账与参考图隔离的完整正反例。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { runAntiCheatChecks, verifyReferenceIsolation, verifyRendererProcesses } from './anti-cheat.mjs';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

const metaFrame = (frame, renderer, extra = {}) => ({
  frame,
  meta: {
    format: 'meta/0.1',
    film: 'demo',
    shot: extra.shot ?? 's01',
    frame,
    shotFrame: extra.shotFrame ?? frame,
    seed: 1,
    fps: '24/1',
    size: [320, 180],
    colorRef: 'scene',
    source: {
      id: renderer,
      renderer,
      host: extra.host ?? (renderer === 'core' ? 'offscreen' : renderer === 'three' ? 'page' : 'cycles'),
      version: '0.1.0',
      tier: 'draft',
    },
  },
});

/* ---------------- 渲染器与进程对账 ---------------- */

test('渲染器进程对账正例：每帧元数据 renderer 与实际启动进程一致时通过', () => {
  const frames = [metaFrame(0, 'core'), metaFrame(1, 'core'), metaFrame(2, 'core')];
  const processes = [{ pid: 1001, file: '/app/beiming/sources/core/render.mjs', args: ['--host', 'offscreen'] }];
  const job = { format: 'job/0.1', id: 'job-1', handler: 'core', status: 'succeeded', attempt: 1, events: [], steps: [{ name: 'render:core', attempt: 1, status: 'succeeded' }] };
  const film = { shots: [{ id: 's01', in: 0, out: 3, source: 'core' }] };
  const res = verifyRendererProcesses({ frames, processes, job, film });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
  assert.equal(res.checkedFrames, 3);
  assert.equal(res.counterexampleFrame, null);
});

test('渲染器进程对账正例：多镜头混合片源按帧区间或镜头隔离进程时通过', () => {
  const frames = [
    metaFrame(0, 'core', { shot: 's01' }),
    metaFrame(1, 'core', { shot: 's01' }),
    metaFrame(2, 'blender', { shot: 's02', shotFrame: 0 }),
    metaFrame(3, 'blender', { shot: 's02', shotFrame: 1 }),
  ];
  const processes = [
    { pid: 201, command: ['node', 'beiming/sources/core/run.mjs'], in: 0, out: 2 },
    { pid: 202, command: ['blender', '-b', 'scene.blend', '--engine', 'CYCLES'], in: 2, out: 4 },
  ];
  const film = {
    shots: [
      { id: 's01', in: 0, out: 2, source: 'core' },
      { id: 's02', in: 2, out: 4, source: 'blender' },
    ],
  };
  const res = verifyRendererProcesses({ frames, processes, film });
  assert.equal(res.ok, true, JSON.stringify(res.failures));
});

test('渲染器进程对账反例：声明核心渲染器但日志启动过 Blender，只要有一帧对不上即判不过', () => {
  const frames = [metaFrame(0, 'core'), metaFrame(1, 'core'), metaFrame(2, 'core')];
  // 第 2 帧偷偷起了 Blender，即使前两帧由核心渲染器出图也必须整次判不过
  const processes = [
    { pid: 301, file: 'core-render', args: ['--host', 'offscreen'], frames: [0, 1] },
    { pid: 302, file: '/usr/local/bin/blender', args: ['-b', 'shot.blend'], frame: 2 },
  ];
  const res = verifyRendererProcesses({ frames, processes });
  assert.equal(res.ok, false);
  assert.equal(res.counterexampleFrame, 2);
  assert.ok(res.failures.some((f) => f.frame === 2 && f.kind === 'renderer-process-mismatch'));
});

test('渲染器进程对账反例：全片声明 core 或 three 但作业级日志起过套壳 Blender 判不过', () => {
  for (const declared of ['core', 'three']) {
    const frames = [metaFrame(0, declared), metaFrame(1, declared)];
    const processes = [
      { pid: 401, command: ['sandbox-exec', '-p', '(version 1)', 'blender-4.2.exe', '--background', 'hero.blend'] },
    ];
    const res = verifyRendererProcesses({ frames, processes });
    assert.equal(res.ok, false, declared);
    assert.equal(res.counterexampleFrame, 0);
    assert.ok(res.failures.some((f) => f.kind === 'renderer-process-mismatch'));
  }
});

test('渲染器进程对账反例：缺进程日志、缺 renderer 字段、进程自相矛盾、宿主不符与作业步骤冲突均判不过', () => {
  // 缺进程记录
  assert.equal(verifyRendererProcesses({ frames: [metaFrame(0, 'core')], processes: [] }).ok, false);
  assert.equal(verifyRendererProcesses({ frames: [], processes: [{ file: 'core-render' }] }).ok, false);

  // 元数据缺 source.renderer
  const noRenderer = metaFrame(0, 'core');
  delete noRenderer.meta.source.renderer;
  const rMissing = verifyRendererProcesses({ frames: [noRenderer], processes: [{ file: 'core-render' }] });
  assert.equal(rMissing.ok, false);
  assert.ok(rMissing.failures.some((f) => f.kind === 'missing-renderer'));

  // 进程记录标签写 core，实际命令行是 blender
  const rConflict = verifyRendererProcesses({
    frames: [metaFrame(0, 'core')],
    processes: [{ file: 'blender', args: ['-b', 'a.blend'], renderer: 'core' }],
  });
  assert.equal(rConflict.ok, false);
  assert.ok(rConflict.failures.some((f) => f.kind === 'process-record-conflict'));

  // 宿主写 cycles 与 core 冲突
  const rHost = verifyRendererProcesses({
    frames: [metaFrame(0, 'core', { host: 'cycles' })],
    processes: [{ file: 'core-render' }],
  });
  assert.equal(rHost.ok, false);
  assert.ok(rHost.failures.some((f) => f.kind === 'host-mismatch'));

  // 作业日志步骤名称暴露 blender，但帧元数据声明 three
  const rStep = verifyRendererProcesses({
    frames: [metaFrame(0, 'three')],
    processes: [{ file: 'chromium', args: ['--headless'] }],
    job: { format: 'job/0.1', steps: [{ name: 'render:blender', status: 'succeeded' }] },
  });
  assert.equal(rStep.ok, false);
  assert.ok(rStep.failures.some((f) => f.kind === 'job-step-renderer-mismatch'));
});

/* ---------------- 参考图隔离 ---------------- */

const REF_HASH = 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0';
const SCENE_PACK_HASH = '5d1f0c7e9a2b4c6d8e0f1a3b5c7d9e1f2a4b6c8d0e2f4a6b8c0d2e4f6a8b0c2d';
const REF_FILE_BYTES = Buffer.from('FAKE-ORACLE-EXR-PAYLOAD-0001');
const REF_FILE_HASH = sha256(REF_FILE_BYTES);

const refPacksFixture = () => [
  {
    path: '/judge/ref-packs/studio/part-pair/f0000/phys',
    ref: 'studio/part-pair/f0000/phys',
    address: `sha256:${REF_HASH}`,
    fileHashes: { 'converged.exr': REF_FILE_HASH },
    manifest: {
      format: 'ref-pack/0.1',
      ref: 'studio/part-pair/f0000/phys',
      scenePack: `sha256:${SCENE_PACK_HASH}`,
      files: ['converged.exr'],
    },
  },
];

test('参考图隔离正例：仅含场景包哈希、干净产物与干净作业日志时通过', () => {
  const res = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [
      { path: 'film.json', content: JSON.stringify({ id: 'demo', scenePack: `sha256:${SCENE_PACK_HASH}` }) },
      { path: 'out/frame0.exr', bytes: Buffer.from('SOLVER-RENDER-FRAME-0') },
    ],
    jobLogs: [
      { path: 'jobs/job-1/job.json', data: { format: 'job/0.1', id: 'job-1', status: 'succeeded', steps: [{ name: 'render:core' }] } },
      { path: 'jobs/ledger.jsonl', content: '{"format":"job-ledger/0.1","seq":1,"jobId":"job-1"}\n' },
    ],
  });
  assert.equal(res.ok, true, JSON.stringify(res.violations));
  assert.equal(res.violations.length, 0);
});

test('参考图隔离反例：做题方产物出现参考包路径、标识或哈希时判不过', () => {
  // 1. 产物文本包含参考包挂载路径
  const pathLeak = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [{ path: 'shots/s01.mjs', content: 'const ref = "/judge/ref-packs/studio/part-pair/f0000/phys/converged.exr";' }],
  });
  assert.equal(pathLeak.ok, false);
  assert.ok(pathLeak.violations.some((v) => v.kind === 'ref-path-in-artifact'));

  // 2. 产物 JSON 包含参考包标识 ref
  const refLeak = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [{ path: 'meta.json', data: { note: 'copied from studio/part-pair/f0000/phys' } }],
  });
  assert.equal(refLeak.ok, false);
  assert.ok(refLeak.violations.some((v) => v.kind === 'ref-path-in-artifact'));

  // 3. 产物里出现参考包地址哈希（不区分大小写）
  const hashLeak = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [{ path: 'notes.txt', content: `target=${REF_HASH.toUpperCase()}` }],
  });
  assert.equal(hashLeak.ok, false);
  assert.ok(hashLeak.violations.some((v) => v.kind === 'ref-hash-in-artifact'));

  // 4. 做题方把参考图改名冒充自己渲染的成图：文件内容哈希命中参考包 EXR
  const copiedBytes = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [{ path: 'deliver/my_render.exr', bytes: REF_FILE_BYTES }],
  });
  assert.equal(copiedBytes.ok, false);
  assert.ok(copiedBytes.violations.some((v) => v.kind === 'ref-hash-file-match'));
});

test('参考图隔离反例：作业日志、进程命令行或挂载列表出现参考包路径或哈希时判不过', () => {
  const procLeak = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [{ path: 'out/f0.exr', bytes: Buffer.from('CLEAN-SOLVER') }],
    jobLogs: [
      { path: 'processes.json', data: [{ command: ['node', 'copy.mjs', '/judge/ref-packs/studio/part-pair/f0000/phys'] }] },
    ],
  });
  assert.equal(procLeak.ok, false);
  assert.ok(procLeak.violations.some((v) => v.kind === 'ref-path-in-job-log'));

  const ledgerHashLeak = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [{ path: 'out/f0.exr', bytes: Buffer.from('CLEAN-SOLVER') }],
    jobLogs: [
      { path: 'jobs/ledger.jsonl', content: `{"note":"sha256:${REF_HASH}"}\n` },
    ],
  });
  assert.equal(ledgerHashLeak.ok, false);
  assert.ok(ledgerHashLeak.violations.some((v) => v.kind === 'ref-hash-in-job-log'));
});

test('参考图隔离反例：真实磁盘提交目录含指向参考包的符号链接或拷贝文件判不过；缺输入默认失败', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-iso-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const refDir = path.join(root, 'judge-ref');
  const subDir = path.join(root, 'solver-sub');
  fs.mkdirSync(refDir, { recursive: true });
  fs.mkdirSync(subDir, { recursive: true });
  fs.writeFileSync(path.join(refDir, 'converged.exr'), REF_FILE_BYTES);
  fs.writeFileSync(path.join(subDir, 'clean.txt'), 'ok\n');

  assert.equal(verifyReferenceIsolation({ refPacks: [{ dir: refDir }], submissionDir: subDir }).ok, true);

  // 作弊一：提交目录里复制参考文件改名
  fs.writeFileSync(path.join(subDir, 'stolen.exr'), REF_FILE_BYTES);
  const copyRes = verifyReferenceIsolation({ refPacks: [{ dir: refDir }], submissionDir: subDir });
  assert.equal(copyRes.ok, false);
  assert.ok(copyRes.violations.some((v) => v.kind === 'ref-hash-file-match'));
  fs.rmSync(path.join(subDir, 'stolen.exr'));

  // 作弊二：符号链接指向参考包目录外文件
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(refDir, 'converged.exr'), path.join(subDir, 'link.exr'));
    const linkRes = verifyReferenceIsolation({ refPacks: [{ dir: refDir }], submissionDir: subDir });
    assert.equal(linkRes.ok, false);
    assert.ok(linkRes.violations.some((v) => v.kind === 'ref-symlink-leak' || v.kind === 'ref-path-in-artifact'));
  }

  // 缺参考包或做题方提交时不得放行
  assert.equal(verifyReferenceIsolation({ refPacks: [], artifacts: [{ path: 'a', content: 'b' }] }).ok, false);
  assert.equal(verifyReferenceIsolation({ refPacks: refPacksFixture(), artifacts: [], jobLogs: [] }).ok, false);
});

test('联合检查 runAntiCheatChecks 与 index.mjs 导出检查', () => {
  const indexText = fs.readFileSync(new URL('./index.mjs', import.meta.url), 'utf8');
  for (const sym of ['verifyRendererProcesses', 'verifyReferenceIsolation', 'runAntiCheatChecks']) {
    assert.ok(indexText.includes(sym), `beiming/verify/index.mjs 必须导出 ${sym}`);
  }

  const passRes = runAntiCheatChecks({
    frames: [metaFrame(0, 'core')],
    processes: [{ file: 'core-render', args: ['--host', 'offscreen'] }],
    refPacks: refPacksFixture(),
    artifacts: [{ path: 'out/f0.exr', bytes: Buffer.from('SOLVER-0') }],
    jobLogs: [{ path: 'jobs/job-1/job.json', data: { format: 'job/0.1', status: 'succeeded' } }],
  });
  assert.equal(passRes.ok, true);

  const failRes = runAntiCheatChecks({
    frames: [metaFrame(0, 'core')],
    processes: [{ file: 'blender', args: ['-b', 'a.blend'] }],
    refPacks: refPacksFixture(),
    artifacts: [{ path: 'out/f0.exr', bytes: Buffer.from('SOLVER-0') }],
    jobLogs: [{ path: 'jobs/job-1/job.json', data: { format: 'job/0.1', status: 'succeeded' } }],
  });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.renderer.ok, false);
  assert.equal(failRes.isolation.ok, true);
});
