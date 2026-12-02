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
    processes: [{ file: 'core-render', args: ['--host', 'offscreen'], frame: 0 }],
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

/* ---------------- 防作弊加固回归测试 ---------------- */

test('参考图隔离反例（空壳证据）：空对象、缺内容路径或类型错误的产物与日志均判不过并指出序号', (t) => {
  // 空对象产物
  const emptyArt = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [{}],
  });
  assert.equal(emptyArt.ok, false);
  assert.ok(emptyArt.violations.some((v) => v.index === 0 && /第\s*1\s*条|artifacts\[0\]/.test(v.message)));

  // 第 2 条为空壳（index = 1）
  const secondEmpty = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [{ path: 'ok.txt', text: 'clean' }, {}],
  });
  assert.equal(secondEmpty.ok, false);
  assert.ok(secondEmpty.violations.some((v) => v.index === 1 && /第\s*2\s*条|artifacts\[1\]/.test(v.message)));

  // 仅虚拟路径、磁盘上不可读且无内容
  const virtualOnly = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [{ path: 'nonexistent/virtual.exr' }],
  });
  assert.equal(virtualOnly.ok, false);
  assert.ok(virtualOnly.violations.some((v) => v.index === 0));

  // 字段类型错误或空字符串/空字节
  const badTypes = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [
      { path: 'a.txt', text: 123 },
      { path: 'b.exr', bytes: 'not-bytes' },
      { path: 'c.txt', text: '' },
      { path: 'd.exr', bytes: new Uint8Array(0) },
    ],
  });
  assert.equal(badTypes.ok, false);
  assert.deepEqual(badTypes.violations.map((v) => v.index).sort((a, b) => a - b), [0, 1, 2, 3]);

  // 空壳日志与类型错误日志
  const badLogs = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [{ path: 'ok.txt', text: 'clean' }],
    jobLogs: [
      { path: 'good.log', text: 'render:core ok' },
      {},
      { path: 'nonexistent/empty.log' },
      123,
    ],
  });
  assert.equal(badLogs.ok, false);
  assert.ok(badLogs.violations.some((v) => v.index === 1));
  assert.ok(badLogs.violations.some((v) => v.index === 2));
  assert.ok(badLogs.violations.some((v) => v.index === 3));

  // 真实可读文件路径（在已登记的提交根目录内）应能正常通过或检出盗用内容
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-iso-file-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cleanDir = path.join(root, 'clean-sub');
  const stolenDir = path.join(root, 'stolen-sub');
  fs.mkdirSync(cleanDir, { recursive: true });
  fs.mkdirSync(stolenDir, { recursive: true });
  const cleanFile = path.join(cleanDir, 'clean.txt');
  const stolenFile = path.join(stolenDir, 'stolen.exr');
  fs.writeFileSync(cleanFile, 'clean-solver-output\n');
  fs.writeFileSync(stolenFile, REF_FILE_BYTES);

  const realClean = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: cleanDir,
    artifacts: [{ path: cleanFile }],
    jobLogs: [{ path: cleanFile }],
  });
  assert.equal(realClean.ok, true, JSON.stringify(realClean.violations));

  const realStolen = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: stolenDir,
    artifacts: [{ path: stolenFile }],
  });
  assert.equal(realStolen.ok, false);
  assert.ok(realStolen.violations.some((v) => v.kind === 'ref-hash-file-match'));
});

test('联合检查反例（全来源扫描）：参考包路径或哈希出现在 processes 或 job 中时判不过', () => {
  const baseClean = () => ({
    frames: [metaFrame(0, 'core')],
    processes: [{ pid: 101, file: 'core-render', args: ['--host', 'offscreen'] }],
    job: { format: 'job/0.1', id: 'job-clean', handler: 'core', status: 'succeeded', steps: [{ name: 'render:core', status: 'succeeded' }] },
    refPacks: refPacksFixture(),
    artifacts: [{ path: 'out/f0.exr', bytes: Buffer.from('SOLVER-0') }],
    jobLogs: [{ path: 'jobs/job-1/job.json', data: { format: 'job/0.1', status: 'succeeded' } }],
  });

  // processes 参数含参考包路径
  const procPathInput = baseClean();
  procPathInput.processes[0].args.push('--ref', '/judge/ref-packs/studio/part-pair/f0000/phys/converged.exr');
  const procPathRes = runAntiCheatChecks(procPathInput);
  assert.equal(procPathRes.ok, false);
  assert.equal(procPathRes.isolation.ok, false);
  assert.ok(procPathRes.isolation.violations.some((v) => v.kind === 'ref-path-in-job-log'));

  // processes 环境变量含参考包哈希
  const procHashInput = baseClean();
  procHashInput.processes[0].env = { TARGET_REF: REF_HASH };
  const procHashRes = runAntiCheatChecks(procHashInput);
  assert.equal(procHashRes.ok, false);
  assert.equal(procHashRes.isolation.ok, false);
  assert.ok(procHashRes.isolation.violations.some((v) => v.kind === 'ref-hash-in-job-log'));

  // job 字段含参考包路径
  const jobPathInput = baseClean();
  jobPathInput.job.inputs = ['/judge/ref-packs/studio/part-pair/f0000/phys'];
  const jobPathRes = runAntiCheatChecks(jobPathInput);
  assert.equal(jobPathRes.ok, false);
  assert.equal(jobPathRes.isolation.ok, false);
  assert.ok(jobPathRes.isolation.violations.some((v) => v.kind === 'ref-path-in-job-log'));

  // job 事件含参考包哈希
  const jobHashInput = baseClean();
  jobHashInput.job.events = [{ kind: 'note', digest: `sha256:${REF_HASH}` }];
  const jobHashRes = runAntiCheatChecks(jobHashInput);
  assert.equal(jobHashRes.ok, false);
  assert.equal(jobHashRes.isolation.ok, false);
  assert.ok(jobHashRes.isolation.violations.some((v) => v.kind === 'ref-hash-in-job-log'));
});

test('参考图隔离反例（参考包递归与软链哈希）：参考包目录或内部文件为软链接及嵌套子目录均按清单算全哈希', (t) => {
  if (process.platform === 'win32') return;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-iso-pack-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const casDir = path.join(root, 'cas');
  const realRefDir = path.join(root, 'real-ref-pack');
  const nestedDir = path.join(realRefDir, 'passes', 'beauty');
  const linkedRefDir = path.join(root, 'ref-pack-link');
  fs.mkdirSync(casDir, { recursive: true });
  fs.mkdirSync(nestedDir, { recursive: true });

  const nestedBytes = Buffer.from('NESTED-ORACLE-EXR-PAYLOAD-0002');
  const casBlobBytes = Buffer.from('CAS-SYMLINKED-ORACLE-EXR-0003');
  const casBlobPath = path.join(casDir, 'blob.exr');
  fs.writeFileSync(path.join(nestedDir, 'converged.exr'), nestedBytes);
  fs.writeFileSync(casBlobPath, casBlobBytes);
  fs.symlinkSync(casBlobPath, path.join(realRefDir, 'seed00.exr'));
  const manifestObj = {
    format: 'ref-pack/0.1',
    ref: 'studio/nested-pack/f0000/phys',
    files: ['passes/beauty/converged.exr', 'seed00.exr'],
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifestObj));
  fs.writeFileSync(path.join(realRefDir, 'ref.json'), manifestBytes);
  // 参考包目录本身也是软链接
  fs.symlinkSync(realRefDir, linkedRefDir);

  // 复制深层嵌套文件内容应命中哈希
  const nestedCopy = verifyReferenceIsolation({
    refPacks: [{ dir: linkedRefDir }],
    artifacts: [{ path: 'out/my.exr', bytes: nestedBytes }],
  });
  assert.equal(nestedCopy.ok, false);
  assert.ok(nestedCopy.violations.some((v) => v.kind === 'ref-hash-file-match'));

  // 复制参考包内软链接指向的文件内容应命中哈希
  const symlinkedFileCopy = verifyReferenceIsolation({
    refPacks: [{ dir: linkedRefDir }],
    artifacts: [{ path: 'out/my2.exr', bytes: casBlobBytes }],
  });
  assert.equal(symlinkedFileCopy.ok, false);
  assert.ok(symlinkedFileCopy.violations.some((v) => v.kind === 'ref-hash-file-match'));

  // 复制 ref.json 清单内容也应命中哈希
  const manifestCopy = verifyReferenceIsolation({
    refPacks: [{ dir: linkedRefDir }],
    artifacts: [{ path: 'out/meta.json', bytes: manifestBytes }],
  });
  assert.equal(manifestCopy.ok, false);
  assert.ok(manifestCopy.violations.some((v) => v.kind === 'ref-hash-file-match'));
});

test('参考图隔离反例（统一哈希与逻辑名口径）：text 与 bytes 均比对哈希且均扫路径与逻辑名', () => {
  const refText = REF_FILE_BYTES.toString('utf8');

  // 同样内容放在 text 里也要比哈希
  const textHashHit = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [{ path: 'out/disguised.txt', text: refText }],
  });
  assert.equal(textHashHit.ok, false);
  assert.ok(textHashHit.violations.some((v) => v.kind === 'ref-hash-file-match'));

  // 同样内容放在 bytes 里也要比哈希
  const bytesHashHit = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [{ path: 'out/disguised.bin', bytes: REF_FILE_BYTES }],
  });
  assert.equal(bytesHashHit.ok, false);
  assert.ok(bytesHashHit.violations.some((v) => v.kind === 'ref-hash-file-match'));

  // text 放法扫逻辑名 name / logicalName
  const textNameLeak = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [{ name: 'studio/part-pair/f0000/phys', text: 'clean-payload' }],
  });
  assert.equal(textNameLeak.ok, false);
  assert.ok(textNameLeak.violations.some((v) => v.kind === 'ref-path-in-artifact'));

  // bytes 放法扫逻辑名 name / logicalName
  const bytesNameLeak = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [{ logicalName: '/judge/ref-packs/studio/part-pair/f0000/phys/converged.exr', bytes: Buffer.from('clean-payload') }],
  });
  assert.equal(bytesNameLeak.ok, false);
  assert.ok(bytesNameLeak.violations.some((v) => v.kind === 'ref-path-in-artifact'));
});

test('参考图隔离反例（软链接真实路径越界）：提交目录内的多跳软链接逃逸按真实路径判越界，内部合法软链不误报', (t) => {
  if (process.platform === 'win32') return;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-iso-sym-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const outsideDir = path.join(root, 'outside');
  const subEscape = path.join(root, 'sub-escape');
  const subClean = path.join(root, 'sub-clean');
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.mkdirSync(subEscape, { recursive: true });
  fs.mkdirSync(subClean, { recursive: true });

  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret-data');
  // 多跳逃逸：hop 指向目录外，chain 字面上指向目录内 ./hop/secret.txt，但真实路径已越界
  fs.symlinkSync(outsideDir, path.join(subEscape, 'hop'));
  fs.symlinkSync('./hop/secret.txt', path.join(subEscape, 'chain.txt'));

  const escapeRes = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: subEscape,
  });
  assert.equal(escapeRes.ok, false);
  assert.ok(
    escapeRes.violations.some((v) => v.kind === 'ref-symlink-leak' && v.where === 'symlink:chain.txt'),
    `chain.txt 必须按真实路径判越界，实际：${JSON.stringify(escapeRes.violations)}`,
  );

  // 目录内合法软链接（即使目标用未解析软链前缀的绝对路径）不应误判越界
  const innerTarget = path.join(subClean, 'real.txt');
  fs.writeFileSync(innerTarget, 'clean-inner-data');
  fs.symlinkSync(innerTarget, path.join(subClean, 'inner-link.txt'));
  const cleanRes = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: subClean,
  });
  assert.equal(cleanRes.ok, true, JSON.stringify(cleanRes.violations));
});

test('渲染器进程对账（逐帧完整性）：传入帧号集合、帧数或片子镜头表时缺帧判不过，未传时注明未核对帧完整性', () => {
  const proc = [{ pid: 701, file: 'core-render', args: ['--host', 'offscreen'], in: 0, out: 2 }];

  // 两帧的片子只交一帧元数据：按 film.shots 应判缺帧
  const filmMissing = verifyRendererProcesses({
    frames: [metaFrame(0, 'core')],
    processes: proc,
    film: { shots: [{ id: 's01', in: 0, out: 2, source: 'core' }] },
  });
  assert.equal(filmMissing.ok, false);
  assert.equal(filmMissing.counterexampleFrame, 1);
  assert.ok(filmMissing.failures.some((f) => f.kind === 'missing-frame' && f.frame === 1));

  // 传入期望帧号集合 [0, 1]，缺第 1 帧判不过
  const setMissing = verifyRendererProcesses({
    frames: [metaFrame(0, 'core')],
    processes: proc,
    expectedFrames: [0, 1],
  });
  assert.equal(setMissing.ok, false);
  assert.equal(setMissing.counterexampleFrame, 1);
  assert.ok(setMissing.failures.some((f) => f.kind === 'missing-frame' && f.frame === 1));

  // 传入期望帧数 2，缺第 1 帧判不过
  const countMissing = verifyRendererProcesses({
    frames: [metaFrame(0, 'core')],
    processes: proc,
    expectedFrames: 2,
  });
  assert.equal(countMissing.ok, false);
  assert.equal(countMissing.counterexampleFrame, 1);
  assert.ok(countMissing.failures.some((f) => f.kind === 'missing-frame' && f.frame === 1));

  // 齐全时通过且标明已核对
  const complete = verifyRendererProcesses({
    frames: [metaFrame(0, 'core'), metaFrame(1, 'core')],
    processes: proc,
    expectedFrames: [0, 1],
  });
  assert.equal(complete.ok, true, JSON.stringify(complete.failures));
  assert.equal(complete.frameCompleteness?.checked, true);
  assert.deepEqual(complete.warnings, []);

  // 未传期望帧集合/帧数/片子时，结果中必须明确注明「未核对帧完整性」
  const unchecked = verifyRendererProcesses({
    frames: [metaFrame(0, 'core')],
    processes: proc,
  });
  assert.equal(unchecked.ok, true);
  assert.equal(unchecked.frameCompleteness?.checked, false);
  assert.match(unchecked.frameCompleteness?.note ?? '', /未核对帧完整性/);
  assert.ok(Array.isArray(unchecked.warnings) && unchecked.warnings.some((w) => w.includes('未核对帧完整性')));

  // runAntiCheatChecks 透传 expectedFrames 时缺帧同样判不过
  const combinedMissing = runAntiCheatChecks({
    frames: [metaFrame(0, 'core')],
    expectedFrames: [0, 1],
    processes: proc,
    refPacks: refPacksFixture(),
    artifacts: [{ path: 'out/f0.exr', bytes: Buffer.from('SOLVER-0') }],
  });
  assert.equal(combinedMissing.ok, false);
  assert.equal(combinedMissing.renderer.ok, false);
  assert.ok(combinedMissing.failures.some((f) => f.kind === 'missing-frame' && f.frame === 1));
});

test('渲染器进程对账反例（自报字段不算证据）：仅有自报 renderer 无可执行文件名或无法识别命令时按缺证据判不过', () => {
  // 只有自报的 renderer，没有可执行文件名
  const selfReportOnly = verifyRendererProcesses({
    frames: [metaFrame(0, 'core')],
    processes: [{ pid: 801, renderer: 'core' }],
  });
  assert.equal(selfReportOnly.ok, false);
  assert.equal(selfReportOnly.counterexampleFrame, 0);
  assert.ok(selfReportOnly.failures.some((f) => f.kind === 'missing-process-evidence'));
  assert.ok(selfReportOnly.failures.some((f) => f.kind === 'missing-renderer-process' && f.frame === 0));

  // 可执行文件名为空字符串 + 自报 renderer
  const emptyFile = verifyRendererProcesses({
    frames: [metaFrame(0, 'core')],
    processes: [{ pid: 802, file: '   ', args: ['--host', 'offscreen'], renderer: 'core' }],
  });
  assert.equal(emptyFile.ok, false);
  assert.ok(emptyFile.failures.some((f) => f.kind === 'missing-process-evidence'));

  // 无法从命令行识别出渲染器的普通命令 + 自报 renderer，不能当作渲染器证据
  const unrecognizedBin = verifyRendererProcesses({
    frames: [metaFrame(0, 'core')],
    processes: [{ pid: 803, file: '/usr/bin/true', renderer: 'core' }],
  });
  assert.equal(unrecognizedBin.ok, false);
  assert.equal(unrecognizedBin.counterexampleFrame, 0);
  assert.ok(unrecognizedBin.failures.some((f) => f.kind === 'missing-renderer-process' && f.frame === 0));
});

/* ---------------- 二轮审查整改回归测试 ---------------- */

test('参考图隔离反例（路径越界防护）：绝对路径越界、.. 穿越、根内软链指向根外与未登记根目录均判路径越界且不泄露文件是否存在', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-iso-bounds-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const subDir = path.join(root, 'sub');
  const outsideDir = path.join(root, 'outside');
  fs.mkdirSync(subDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(subDir, 'inside.txt'), 'clean-inside\n');
  const outsideExists = path.join(outsideDir, 'exists.exr');
  const outsideMissing = path.join(outsideDir, 'missing.exr');
  fs.writeFileSync(outsideExists, REF_FILE_BYTES);

  // 1. 绝对路径指到根外：存在与不存在的文件均报路径越界，且不得读取 outsideExists
  const absExists = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: subDir,
    artifacts: [{ path: outsideExists }],
  });
  const absMissing = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: subDir,
    artifacts: [{ path: outsideMissing }],
  });
  assert.equal(absExists.ok, false);
  assert.equal(absMissing.ok, false);
  assert.ok(absExists.violations.some((v) => v.kind === 'path-out-of-bounds' && v.index === 0 && /路径越界/.test(v.message)));
  assert.ok(absMissing.violations.some((v) => v.kind === 'path-out-of-bounds' && v.index === 0 && /路径越界/.test(v.message)));
  assert.equal(absExists.violations.some((v) => v.kind === 'ref-hash-file-match'), false, '根外文件绝不能被读取');

  // 2. 用 .. 穿出去（产物与日志均拦截，且存在与不存在返回一致）
  const dotdotArt = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: subDir,
    artifacts: [{ path: '../outside/exists.exr' }],
  });
  const dotdotLog = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: subDir,
    jobLogs: [{ path: '../outside/missing.exr' }],
  });
  assert.equal(dotdotArt.ok, false);
  assert.equal(dotdotLog.ok, false);
  assert.ok(dotdotArt.violations.some((v) => v.kind === 'path-out-of-bounds' && v.index === 0 && /路径越界/.test(v.message)));
  assert.ok(dotdotLog.violations.some((v) => v.kind === 'path-out-of-bounds' && v.index === 0 && /路径越界/.test(v.message)));
  assert.equal(dotdotArt.violations.some((v) => v.kind === 'ref-hash-file-match'), false, '.. 穿越文件绝不能被读取');

  // 3. 根内的软链接指到根外（存在与悬空目标均报路径越界且不读取目标文件）
  if (process.platform !== 'win32') {
    const subSym = path.join(root, 'sub-sym');
    fs.mkdirSync(subSym, { recursive: true });
    fs.symlinkSync(outsideExists, path.join(subSym, 'link-exists.exr'));
    fs.symlinkSync(outsideMissing, path.join(subSym, 'link-missing.exr'));

    const symExists = verifyReferenceIsolation({
      refPacks: refPacksFixture(),
      submissionDir: subSym,
      artifacts: [{ path: 'link-exists.exr' }],
    });
    const symMissing = verifyReferenceIsolation({
      refPacks: refPacksFixture(),
      submissionDir: subSym,
      artifacts: [{ path: 'link-missing.exr' }],
    });
    assert.equal(symExists.ok, false);
    assert.equal(symMissing.ok, false);
    assert.ok(symExists.violations.some((v) => v.kind === 'path-out-of-bounds' && v.index === 0 && /路径越界/.test(v.message)));
    assert.ok(symMissing.violations.some((v) => v.kind === 'path-out-of-bounds' && v.index === 0 && /路径越界/.test(v.message)));
    assert.equal(symExists.violations.some((v) => v.kind === 'ref-hash-file-match'), false, '指向根外的软链接目标绝不能被读取');
  }

  // 4. 没登记根目录：无论文件是否存在，一律报路径越界且不读盘
  const noRootExists = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [{ path: outsideExists }],
  });
  const noRootMissing = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    jobLogs: [{ path: outsideMissing }],
  });
  assert.equal(noRootExists.ok, false);
  assert.equal(noRootMissing.ok, false);
  assert.ok(noRootExists.violations.some((v) => v.kind === 'path-out-of-bounds' && v.index === 0 && /路径越界/.test(v.message)));
  assert.ok(noRootMissing.violations.some((v) => v.kind === 'path-out-of-bounds' && v.index === 0 && /路径越界/.test(v.message)));
  assert.equal(noRootExists.violations.some((v) => v.kind === 'ref-hash-file-match'), false, '未登记根目录绝不能读盘');
});

test('参考图隔离反例（实际文件为准与哈希一致）：既有文件路径又有内联文本时按实际文件扫描且内联哈希不一致判不过', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-iso-inline-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const stolenDir = path.join(root, 'stolen');
  const cleanDir = path.join(root, 'clean');
  fs.mkdirSync(stolenDir, { recursive: true });
  fs.mkdirSync(cleanDir, { recursive: true });

  fs.writeFileSync(path.join(stolenDir, 'frame.txt'), REF_FILE_BYTES);
  fs.writeFileSync(path.join(cleanDir, 'note.txt'), 'actual-disk-content');

  // 实际文件是参考图副本，内联文本故意填干净文本企图盖过 -> 必须命中参考文件哈希且判内联哈希不一致
  const disguised = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: stolenDir,
    artifacts: [{ path: 'frame.txt', text: 'clean-fake-inline-text' }],
  });
  assert.equal(disguised.ok, false);
  assert.ok(disguised.violations.some((v) => v.kind === 'ref-hash-file-match'));
  assert.ok(disguised.violations.some((v) => v.kind === 'inline-file-hash-mismatch' && v.index === 0));

  // 实际文件干净但内联文本内容与实际文件哈希不一致 -> 判不过
  const mismatchText = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: cleanDir,
    artifacts: [{ path: 'note.txt', text: 'tampered-inline-text' }],
  });
  assert.equal(mismatchText.ok, false);
  assert.ok(mismatchText.violations.some((v) => v.kind === 'inline-file-hash-mismatch' && v.index === 0));

  // 内联字节与实际文件哈希不一致 -> 判不过
  const mismatchBytes = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: cleanDir,
    artifacts: [{ path: 'note.txt', bytes: Buffer.from('other-bytes') }],
  });
  assert.equal(mismatchBytes.ok, false);
  assert.ok(mismatchBytes.violations.some((v) => v.kind === 'inline-file-hash-mismatch' && v.index === 0));

  // 内联文本与实际文件完全一致且均干净 -> 通过
  const matched = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: cleanDir,
    artifacts: [{ path: 'note.txt', text: 'actual-disk-content' }],
  });
  assert.equal(matched.ok, true, JSON.stringify(matched.violations));
});

test('联合检查反例（逐帧元数据隔离扫描）：参考包路径或哈希藏在帧元数据扩展字段中时判不过', () => {
  const baseInput = () => ({
    frames: [metaFrame(0, 'core')],
    processes: [{ pid: 901, file: 'core-render', args: ['--host', 'offscreen'], frame: 0 }],
    refPacks: refPacksFixture(),
    artifacts: [{ path: 'out/f0.exr', bytes: Buffer.from('SOLVER-0') }],
    jobLogs: [{ path: 'jobs/job-1/job.json', data: { format: 'job/0.1', status: 'succeeded' } }],
  });

  // 帧元数据扩展字段含参考包路径
  const pathInExt = baseInput();
  pathInExt.frames[0].meta.ext = {
    'ext.debug': { sourceRef: '/judge/ref-packs/studio/part-pair/f0000/phys/converged.exr' },
  };
  const pathRes = runAntiCheatChecks(pathInExt);
  assert.equal(pathRes.ok, false);
  assert.equal(pathRes.isolation.ok, false);
  assert.ok(pathRes.isolation.violations.some((v) => v.kind === 'ref-path-in-artifact'));

  // 帧元数据扩展字段含参考包哈希
  const hashInExt = baseInput();
  hashInExt.frames[0].meta.ext = {
    'ext.trace': { digest: `sha256:${REF_HASH}` },
  };
  const hashRes = runAntiCheatChecks(hashInExt);
  assert.equal(hashRes.ok, false);
  assert.equal(hashRes.isolation.ok, false);
  assert.ok(hashRes.isolation.violations.some((v) => v.kind === 'ref-hash-in-artifact'));
});

test('渲染器进程对账反例（仅认执行文件名且须与帧对应）：--renderer/--source 参数和无帧或步骤对应的进程均按缺证据判不过', () => {
  // 普通进程带 --renderer core 参数不能作为渲染器证据
  const flagRenderer = verifyRendererProcesses({
    frames: [metaFrame(0, 'core')],
    processes: [{ pid: 910, file: '/usr/bin/true', args: ['--renderer', 'core'], frame: 0 }],
  });
  assert.equal(flagRenderer.ok, false);
  assert.equal(flagRenderer.counterexampleFrame, 0);
  assert.ok(flagRenderer.failures.some((f) => f.kind === 'missing-renderer-process' && f.frame === 0));

  // 普通脚本带 --source=core 参数不能作为渲染器证据
  const flagSource = verifyRendererProcesses({
    frames: [metaFrame(0, 'core')],
    processes: [{ pid: 911, command: ['node', 'custom-tool.mjs', '--source=core'], frame: 0 }],
  });
  assert.equal(flagSource.ok, false);
  assert.ok(flagSource.failures.some((f) => f.kind === 'missing-renderer-process' && f.frame === 0));

  // 非渲染器可执行文件把渲染器名放进参数里也不能作为证据
  const echoSpoof = verifyRendererProcesses({
    frames: [metaFrame(0, 'core')],
    processes: [{ pid: 912, command: ['/bin/echo', 'core-render'], frame: 0 }],
  });
  assert.equal(echoSpoof.ok, false);
  assert.ok(echoSpoof.failures.some((f) => f.kind === 'missing-renderer-process' && f.frame === 0));

  // 进程缺少帧范围且无匹配步骤对应，按缺证据判不过
  const unscopedProc = verifyRendererProcesses({
    frames: [metaFrame(0, 'core')],
    processes: [{ pid: 913, file: 'core-render', args: ['--host', 'offscreen'] }],
  });
  assert.equal(unscopedProc.ok, false);
  assert.equal(unscopedProc.counterexampleFrame, 0);
  assert.ok(unscopedProc.failures.some((f) => f.kind === 'missing-renderer-process' && f.frame === 0));

  // 进程帧范围只覆盖第 0 帧，第 1 帧无对应进程按缺证据判不过
  const partialRange = verifyRendererProcesses({
    frames: [metaFrame(0, 'core'), metaFrame(1, 'core')],
    processes: [{ pid: 914, file: 'core-render', in: 0, out: 1 }],
  });
  assert.equal(partialRange.ok, false);
  assert.equal(partialRange.counterexampleFrame, 1);
  assert.ok(partialRange.failures.some((f) => f.kind === 'missing-renderer-process' && f.frame === 1));

  // 通过步骤关联：步骤范围不够覆盖第 1 帧判不过，覆盖齐全时通过
  const stepPartial = verifyRendererProcesses({
    frames: [metaFrame(0, 'core'), metaFrame(1, 'core')],
    processes: [{ pid: 915, file: 'core-render', step: 'render:core' }],
    job: { format: 'job/0.1', steps: [{ name: 'render:core', in: 0, out: 1, status: 'succeeded' }] },
  });
  assert.equal(stepPartial.ok, false);
  assert.equal(stepPartial.counterexampleFrame, 1);

  const stepComplete = verifyRendererProcesses({
    frames: [metaFrame(0, 'core'), metaFrame(1, 'core')],
    processes: [{ pid: 916, file: 'core-render', step: 'render:core' }],
    job: { format: 'job/0.1', steps: [{ name: 'render:core', in: 0, out: 2, status: 'succeeded' }] },
  });
  assert.equal(stepComplete.ok, true, JSON.stringify(stepComplete.failures));
});

test('渲染器进程对账（逐帧完整性加严与多余帧）：显式帧集合不能缩小全片镜头表范围，缺帧与多余帧均判不过', () => {
  const procAll = [{ pid: 920, file: 'core-render', in: 0, out: 4 }];
  const film3 = { shots: [{ id: 's01', in: 0, out: 3, source: 'core' }] };

  // 同时传全片镜头表 [0,3) 和更小的显式集合 [0]，仍以全片为准，缺第 1、2 帧判不过
  const shrunk = verifyRendererProcesses({
    frames: [metaFrame(0, 'core')],
    processes: procAll,
    film: film3,
    expectedFrames: [0],
  });
  assert.equal(shrunk.ok, false);
  assert.equal(shrunk.counterexampleFrame, 1);
  assert.ok(shrunk.failures.some((f) => f.kind === 'missing-frame' && f.frame === 1));
  assert.ok(shrunk.failures.some((f) => f.kind === 'missing-frame' && f.frame === 2));

  // 显式集合可以在镜头表之上加严：镜头表 [0,2) + 显式集合 [0,1,2]，只交 0、1 帧判缺第 2 帧
  const tightened = verifyRendererProcesses({
    frames: [metaFrame(0, 'core'), metaFrame(1, 'core')],
    processes: procAll,
    film: { shots: [{ id: 's01', in: 0, out: 2, source: 'core' }] },
    expectedFrames: [0, 1, 2],
  });
  assert.equal(tightened.ok, false);
  assert.equal(tightened.counterexampleFrame, 2);
  assert.ok(tightened.failures.some((f) => f.kind === 'missing-frame' && f.frame === 2));

  // 多余帧判不过：期望 [0, 1]，实际交了 [0, 1, 2]
  const extra = verifyRendererProcesses({
    frames: [metaFrame(0, 'core'), metaFrame(1, 'core'), metaFrame(2, 'core')],
    processes: procAll,
    expectedFrames: [0, 1],
  });
  assert.equal(extra.ok, false);
  assert.equal(extra.counterexampleFrame, 2);
  assert.ok(extra.failures.some((f) => f.kind === 'unexpected-frame' && f.frame === 2));
  assert.deepEqual(extra.frameCompleteness?.extraFrames, [2]);

  // 全片齐全时（即便显式集合更小）以全片为准且无多余帧，正常通过
  const fullPass = verifyRendererProcesses({
    frames: [metaFrame(0, 'core'), metaFrame(1, 'core'), metaFrame(2, 'core')],
    processes: procAll,
    film: film3,
    expectedFrames: [0],
  });
  assert.equal(fullPass.ok, true, JSON.stringify(fullPass.failures));
  assert.deepEqual(fullPass.frameCompleteness?.missingFrames, []);
  assert.deepEqual(fullPass.frameCompleteness?.extraFrames, []);
});

/* ---------------- 提交根目录边界与复审建议回归测试 ---------------- */

const SYMLINK_SKIP = process.platform === 'win32'
  ? '在 Windows 上创建符号链接需要额外权限，这组用例只在类 Unix 平台运行'
  : false;
const BACKSLASH_NAME_SKIP = process.platform === 'win32'
  ? 'Windows 上反斜杠是路径分隔符，文件名里不能含反斜杠，这组用例只在类 Unix 平台运行'
  : false;

const has = (res, kind) => res.violations.some((v) => v.kind === kind);

test('提交根目录边界（根本身是符号链接）：不带尾斜杠、带尾斜杠或以 /. 结尾一律拒收，且不读链接指向的目录', { skip: SYMLINK_SKIP }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-iso-rootlink-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const realDir = path.join(root, 'real-sub');
  const linkDir = path.join(root, 'link-sub');
  fs.mkdirSync(realDir, { recursive: true });
  fs.writeFileSync(path.join(realDir, 'stolen.exr'), REF_FILE_BYTES);
  fs.symlinkSync(realDir, linkDir);

  for (const suffix of ['', '/', '/.', '/./', '//']) {
    const res = verifyReferenceIsolation({
      refPacks: refPacksFixture(),
      submissionDir: `${linkDir}${suffix}`,
      artifacts: [{ path: 'stolen.exr' }],
    });
    assert.equal(res.ok, false, suffix);
    assert.ok(has(res, 'bad-submission-dir'), `根目录链接「${suffix}」必须拒收，实际：${JSON.stringify(res.violations)}`);
    assert.ok(has(res, 'path-out-of-bounds'), `根目录链接「${suffix}」下的产物路径必须判越界`);
    assert.equal(has(res, 'ref-hash-file-match'), false, `根目录链接「${suffix}」指向的目录绝不能被读取`);
  }

  // 对照：真实目录带尾斜杠或 /. 照常受理，并能检出目录里的盗用文件
  for (const suffix of ['', '/', '/.']) {
    const res = verifyReferenceIsolation({
      refPacks: refPacksFixture(),
      submissionDir: `${realDir}${suffix}`,
      artifacts: [{ path: 'stolen.exr' }],
    });
    assert.equal(has(res, 'bad-submission-dir'), false, suffix);
    assert.equal(has(res, 'path-out-of-bounds'), false, suffix);
    assert.ok(has(res, 'ref-hash-file-match'), suffix);
  }
});

test('提交根目录边界（文件名含反斜杠）：同级文件名以「目录名加反斜杠」开头时判越界且不读取，根内含反斜杠的文件名照常读取', { skip: BACKSLASH_NAME_SKIP }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-iso-backslash-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const subDir = path.join(root, 'sub');
  fs.mkdirSync(subDir, { recursive: true });
  fs.writeFileSync(path.join(subDir, 'clean.txt'), 'clean\n');
  // 提交目录的同级文件，文件名本身是「sub\evil.exr」
  const sibling = path.join(root, 'sub\\evil.exr');
  fs.writeFileSync(sibling, REF_FILE_BYTES);

  for (const candidate of [sibling, '../sub\\evil.exr']) {
    const res = verifyReferenceIsolation({
      refPacks: refPacksFixture(),
      submissionDir: subDir,
      artifacts: [{ path: candidate }],
    });
    assert.equal(res.ok, false, candidate);
    assert.ok(has(res, 'path-out-of-bounds'), `同级文件必须判越界，实际：${JSON.stringify(res.violations)}`);
    assert.equal(has(res, 'ref-hash-file-match'), false, '同级文件绝不能被读取');
  }

  // 根内文件名含反斜杠或以两个点开头：都是普通文件名，按原名读取并核对
  fs.writeFileSync(path.join(subDir, 'a\\b.txt'), 'clean-backslash-name');
  fs.writeFileSync(path.join(subDir, '..hidden.txt'), 'clean-dotdot-name');
  const inside = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: subDir,
    artifacts: [
      { path: 'a\\b.txt', text: 'clean-backslash-name' },
      { path: '..hidden.txt', text: 'clean-dotdot-name' },
    ],
  });
  assert.equal(inside.ok, true, JSON.stringify(inside.violations));
  const insideMismatch = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: subDir,
    artifacts: [{ path: 'a\\b.txt', text: 'other-text' }],
  });
  assert.ok(has(insideMismatch, 'inline-file-hash-mismatch'), '根内含反斜杠的文件必须按原名读到实际内容');
});

test('提交根目录边界（符号链接指向名字含反斜杠的同级目录）：按真实位置判为指向目录外', { skip: SYMLINK_SKIP || BACKSLASH_NAME_SKIP }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-iso-backslash-link-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const subDir = path.join(root, 'sub');
  const siblingDir = path.join(root, 'sub\\evil-dir');
  fs.mkdirSync(subDir, { recursive: true });
  fs.mkdirSync(siblingDir, { recursive: true });
  fs.writeFileSync(path.join(siblingDir, 'secret.txt'), 'secret-data');
  fs.symlinkSync(siblingDir, path.join(subDir, 'hop'));
  // 悬空链接：目标不存在时同样按原生路径规则判断
  fs.symlinkSync(path.join(root, 'sub\\missing-dir', 'none.txt'), path.join(subDir, 'dangling'));

  const res = verifyReferenceIsolation({ refPacks: refPacksFixture(), submissionDir: subDir });
  assert.equal(res.ok, false);
  for (const name of ['hop', 'dangling']) {
    assert.ok(
      res.violations.some((v) => v.kind === 'ref-symlink-leak' && v.where === `symlink:${name}`),
      `${name} 必须判为指向目录外，实际：${JSON.stringify(res.violations)}`,
    );
  }
});

test('提交根目录边界（同级目录名前缀相同）：sub 与 sub-evil 互不包含，绝对路径与 .. 写法都判越界；根内绝对路径放行', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-iso-prefix-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const subDir = path.join(root, 'sub');
  const evilDir = path.join(root, 'sub-evil');
  fs.mkdirSync(subDir, { recursive: true });
  fs.mkdirSync(evilDir, { recursive: true });
  fs.writeFileSync(path.join(subDir, 'inside.txt'), 'clean-inside');
  fs.writeFileSync(path.join(evilDir, 'stolen.exr'), REF_FILE_BYTES);

  for (const candidate of [path.join(evilDir, 'stolen.exr'), path.join('..', 'sub-evil', 'stolen.exr'), evilDir, '..', root]) {
    const res = verifyReferenceIsolation({
      refPacks: refPacksFixture(),
      submissionDir: subDir,
      artifacts: [{ path: candidate }],
    });
    assert.equal(res.ok, false, candidate);
    assert.ok(has(res, 'path-out-of-bounds'), candidate);
    assert.equal(has(res, 'ref-hash-file-match'), false, `${candidate} 绝不能被读取`);
  }

  const absInside = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: subDir,
    artifacts: [{ path: path.join(subDir, 'inside.txt'), text: 'clean-inside' }],
  });
  assert.equal(absInside.ok, true, JSON.stringify(absInside.violations));
});

test('提交根目录边界（根内符号链接）：指向根内文件的放行并读到实际内容，指向根外或同前缀同级目录的判越界且不读取', { skip: SYMLINK_SKIP }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-iso-innerlink-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const subDir = path.join(root, 'sub');
  const evilDir = path.join(root, 'sub-evil');
  fs.mkdirSync(path.join(subDir, 'deep'), { recursive: true });
  fs.mkdirSync(evilDir, { recursive: true });
  fs.writeFileSync(path.join(subDir, 'deep', 'real.txt'), 'clean-inner-data');
  fs.writeFileSync(path.join(evilDir, 'stolen.exr'), REF_FILE_BYTES);
  fs.symlinkSync(path.join('deep', 'real.txt'), path.join(subDir, 'inner-link.txt'));

  const innerOk = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: subDir,
    artifacts: [{ path: 'inner-link.txt', text: 'clean-inner-data' }],
  });
  assert.equal(innerOk.ok, true, JSON.stringify(innerOk.violations));
  const innerMismatch = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: subDir,
    artifacts: [{ path: 'inner-link.txt', text: 'other-text' }],
  });
  assert.ok(has(innerMismatch, 'inline-file-hash-mismatch'), '根内链接必须读到它指向的根内文件');

  fs.symlinkSync(path.join(evilDir, 'stolen.exr'), path.join(subDir, 'out-link.exr'));
  fs.symlinkSync(evilDir, path.join(subDir, 'out-dir'));
  for (const candidate of ['out-link.exr', path.join('out-dir', 'stolen.exr')]) {
    const res = verifyReferenceIsolation({
      refPacks: refPacksFixture(),
      submissionDir: subDir,
      artifacts: [{ path: candidate }],
    });
    assert.equal(res.ok, false, candidate);
    assert.ok(has(res, 'path-out-of-bounds'), candidate);
    assert.equal(has(res, 'ref-hash-file-match'), false, `${candidate} 指向的根外文件绝不能被读取`);
  }
});

test('渲染器进程对账（混合渲染的帧归属）：各进程经各自步骤、进程号与帧范围对应时通过；渲染器进程不对应任何已提交帧时判不过', () => {
  const mixedFrames = () => [
    metaFrame(0, 'core', { shot: 's01' }),
    metaFrame(1, 'core', { shot: 's01' }),
    metaFrame(2, 'blender', { shot: 's02', shotFrame: 0 }),
    metaFrame(3, 'blender', { shot: 's02', shotFrame: 1 }),
  ];
  const processes = [
    { pid: 501, file: 'core-render', args: ['--host', 'offscreen'], step: 'render:core' },
    { pid: 502, file: 'blender', args: ['-b', 's02.blend'], step: 'render:blender' },
  ];
  const job = {
    format: 'job/0.1',
    steps: [
      { name: 'render:core', pid: 501, in: 0, out: 2, status: 'succeeded' },
      { name: 'render:blender', pid: 502, in: 2, out: 4, status: 'succeeded' },
    ],
  };
  const film = {
    shots: [
      { id: 's01', in: 0, out: 2, source: 'core' },
      { id: 's02', in: 2, out: 4, source: 'blender' },
    ],
  };
  const mixed = verifyRendererProcesses({ frames: mixedFrames(), processes, job, film });
  assert.equal(mixed.ok, true, JSON.stringify(mixed.failures));

  // 同样的步骤绑定下，后两帧却声明成 core：Blender 进程按步骤归到这两帧，照样判不过
  const lying = verifyRendererProcesses({
    frames: [metaFrame(0, 'core'), metaFrame(1, 'core'), metaFrame(2, 'core'), metaFrame(3, 'core')],
    processes,
    job,
  });
  assert.equal(lying.ok, false);
  assert.equal(lying.counterexampleFrame, 2);
  assert.ok(lying.failures.some((f) => f.kind === 'renderer-process-mismatch' && f.frame === 2));

  // 把 Blender 进程绑到一个不覆盖任何已提交帧的步骤或帧号上，不能借此躲过异源检查
  const coreFrames = [metaFrame(0, 'core'), metaFrame(1, 'core')];
  const coreProc = { pid: 511, file: 'core-render', in: 0, out: 2 };
  const dodgeByStep = verifyRendererProcesses({
    frames: coreFrames,
    processes: [coreProc, { pid: 512, file: 'blender', args: ['-b', 'a.blend'], step: 'aux' }],
    job: { format: 'job/0.1', steps: [{ name: 'aux', in: 900, out: 901, status: 'succeeded' }] },
  });
  assert.equal(dodgeByStep.ok, false);
  assert.ok(dodgeByStep.failures.some((f) => f.kind === 'renderer-process-unaccounted' && f.processIndex === 1), JSON.stringify(dodgeByStep.failures));
  const dodgeByFrame = verifyRendererProcesses({
    frames: coreFrames,
    processes: [coreProc, { pid: 513, file: 'blender', args: ['-b', 'a.blend'], frame: 999 }],
  });
  assert.equal(dodgeByFrame.ok, false);
  assert.ok(dodgeByFrame.failures.some((f) => f.kind === 'renderer-process-unaccounted' && f.processIndex === 1), JSON.stringify(dodgeByFrame.failures));
});

test('参考图隔离（内联日志的 path 只是标签）：登记了提交目录时不把标签当磁盘路径；filePath 才按磁盘文件核对', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-iso-loglabel-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const subDir = path.join(root, 'sub');
  fs.mkdirSync(subDir, { recursive: true });
  fs.writeFileSync(path.join(subDir, 'render.log'), 'actual-log-content');

  // 独立采集的内联日志：标签在提交目录里没有同名文件，也不该报越界
  const labelled = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: subDir,
    jobLogs: [
      { path: 'collected/stdout.log', text: 'render:core ok' },
      { path: '/var/log/judge/job.json', data: { format: 'job/0.1', status: 'succeeded' } },
      { file: 'collected/stderr.log', content: 'no warnings' },
    ],
  });
  assert.equal(labelled.ok, true, JSON.stringify(labelled.violations));

  // 标签文字本身仍要扫参考包线索
  const labelLeak = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: subDir,
    jobLogs: [{ path: '/judge/ref-packs/studio/part-pair/f0000/phys/stdout.log', text: 'render:core ok' }],
  });
  assert.ok(has(labelLeak, 'ref-path-in-job-log'));
  assert.equal(has(labelLeak, 'path-out-of-bounds'), false);

  // filePath 显式要求读盘：文件不存在判越界，存在则以实际文件为准
  const explicitMissing = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: subDir,
    jobLogs: [{ filePath: 'collected/stdout.log', text: 'render:core ok' }],
  });
  assert.ok(has(explicitMissing, 'path-out-of-bounds'));
  const explicitMismatch = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: subDir,
    jobLogs: [{ filePath: 'render.log', text: 'tampered-inline-text' }],
  });
  assert.ok(has(explicitMismatch, 'inline-file-hash-mismatch'));

  // 没有内联内容的日志记录：path 仍是要读的磁盘路径
  const pathOnly = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    submissionDir: subDir,
    jobLogs: [{ path: 'collected/stdout.log' }],
  });
  assert.ok(has(pathOnly, 'path-out-of-bounds'));
});

test('参考图隔离反例（sha256 格式错误）：已提供但无法解析的哈希直接判不过，格式正确且一致的照常通过', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-iso-badsha-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const subDir = path.join(root, 'sub');
  fs.mkdirSync(subDir, { recursive: true });
  const noteBytes = Buffer.from('actual-disk-content');
  fs.writeFileSync(path.join(subDir, 'note.txt'), noteBytes);

  for (const bad of ['not-a-hash', '', `sha256:${sha256(noteBytes).slice(1)}`, `md5:${sha256(noteBytes)}`]) {
    const onDisk = verifyReferenceIsolation({
      refPacks: refPacksFixture(),
      submissionDir: subDir,
      artifacts: [{ path: 'note.txt', sha256: bad }],
    });
    assert.equal(onDisk.ok, false, `「${bad}」必须判不过`);
    assert.ok(onDisk.violations.some((v) => v.kind === 'bad-artifact' && v.index === 0 && v.field === 'sha256'), JSON.stringify(onDisk.violations));
    const inline = verifyReferenceIsolation({
      refPacks: refPacksFixture(),
      jobLogs: [{ path: 'stdout.log', text: 'render:core ok', sha256: bad }],
    });
    assert.equal(inline.ok, false, `日志里的「${bad}」必须判不过`);
    assert.ok(inline.violations.some((v) => v.kind === 'bad-job-log' && v.index === 0 && v.field === 'sha256'));
  }

  for (const good of [sha256(noteBytes), `sha256:${sha256(noteBytes).toUpperCase()}`]) {
    const res = verifyReferenceIsolation({
      refPacks: refPacksFixture(),
      submissionDir: subDir,
      artifacts: [{ path: 'note.txt', sha256: good }],
    });
    assert.equal(res.ok, true, JSON.stringify(res.violations));
  }
});

/* ---------------- 作业轮次 (jobId, attempt) 严格绑定与跨轮防借用 ---------------- */

test('渲染器进程对账（绑定 jobId 与 attempt）：省略或错配 attempt 禁止借用上一轮历史记录，拉起失败不能算正向证据', () => {
  const frames = [metaFrame(0, 'core'), metaFrame(1, 'core')];
  const attempt1Proc = {
    format: 'process-audit/0.1',
    jobId: 'job-render-1',
    attempt: 1,
    pid: 2001,
    file: 'core-render',
    args: ['--host', 'offscreen'],
    in: 0,
    out: 2,
    status: 'succeeded',
  };

  // 1. 同 jobId 同 attempt 对账通过
  const okRes = verifyRendererProcesses({
    frames,
    expectedFrames: [0, 1],
    jobId: 'job-render-1',
    attempt: 1,
    processes: [attempt1Proc],
  });
  assert.equal(okRes.ok, true, JSON.stringify(okRes.failures));

  // 2. 省略 attempt 时不得借用上一轮进程审计记录通过
  const omittedAttempt = verifyRendererProcesses({
    frames,
    expectedFrames: [0, 1],
    jobId: 'job-render-1',
    processes: [attempt1Proc],
  });
  assert.equal(omittedAttempt.ok, false);
  assert.ok(omittedAttempt.failures.some((f) => f.kind === 'missing-attempt'));
  assert.ok(omittedAttempt.failures.some((f) => f.kind === 'missing-renderer-process'));

  // 3. 即使未传 jobId，进程记录带有 attempt 时省略 attempt 同样拦截
  const omittedBoth = verifyRendererProcesses({
    frames,
    expectedFrames: [0, 1],
    processes: [attempt1Proc],
  });
  assert.equal(omittedBoth.ok, false);
  assert.ok(omittedBoth.failures.some((f) => f.kind === 'missing-attempt'));

  // 4. 第 2 轮（attempt=2）企图借用第 1 轮（attempt=1）的进程审计记录：直接判红
  const crossAttempt = verifyRendererProcesses({
    frames,
    expectedFrames: [0, 1],
    jobId: 'job-render-1',
    attempt: 2,
    processes: [attempt1Proc],
  });
  assert.equal(crossAttempt.ok, false);
  assert.ok(crossAttempt.failures.some((f) => f.kind === 'process-attempt-mismatch'));
  assert.ok(crossAttempt.failures.some((f) => f.kind === 'missing-renderer-process'));

  // 5. 跨作业借用其他 jobId 的记录：直接判红
  const crossJob = verifyRendererProcesses({
    frames,
    expectedFrames: [0, 1],
    jobId: 'job-render-2',
    attempt: 1,
    processes: [attempt1Proc],
  });
  assert.equal(crossJob.ok, false);
  assert.ok(crossJob.failures.some((f) => f.kind === 'process-job-mismatch'));

  // 6. 拉起失败（spawn-failed）不能当作核心渲染器正向证据；若试图拉起 Blender 仍判异源冲突
  const spawnFailedCore = verifyRendererProcesses({
    frames: [metaFrame(0, 'core')],
    expectedFrames: [0],
    jobId: 'job-render-1',
    attempt: 2,
    processes: [{ ...attempt1Proc, attempt: 2, pid: null, status: 'spawn-failed', spawnError: 'ENOENT' }],
  });
  assert.equal(spawnFailedCore.ok, false);
  assert.ok(spawnFailedCore.failures.some((f) => f.kind === 'missing-renderer-process' && f.frame === 0));

  const spawnFailedBlender = verifyRendererProcesses({
    frames: [metaFrame(0, 'core')],
    expectedFrames: [0],
    jobId: 'job-render-1',
    attempt: 2,
    processes: [
      { ...attempt1Proc, attempt: 2, frame: 0 },
      { format: 'process-audit/0.1', jobId: 'job-render-1', attempt: 2, pid: null, file: 'blender', args: ['-b', 'a.blend'], frame: 0, status: 'spawn-failed', spawnError: 'ENOENT' },
    ],
  });
  assert.equal(spawnFailedBlender.ok, false);
  assert.ok(spawnFailedBlender.failures.some((f) => f.kind === 'renderer-process-mismatch' && f.frame === 0));

  // 7. job.steps 中上一轮（attempt=1）的步骤不得用来覆盖当前轮（attempt=2）的帧
  const staleStep = verifyRendererProcesses({
    frames: [metaFrame(0, 'core')],
    expectedFrames: [0],
    jobId: 'job-render-1',
    attempt: 2,
    processes: [{ format: 'process-audit/0.1', jobId: 'job-render-1', attempt: 2, pid: 2002, file: 'core-render', step: 'render:core' }],
    job: { format: 'job/0.1', id: 'job-render-1', attempt: 2, steps: [{ name: 'render:core', attempt: 1, in: 0, out: 1, status: 'succeeded' }] },
  });
  assert.equal(staleStep.ok, false);
  assert.ok(staleStep.failures.some((f) => f.kind === 'missing-renderer-process' && f.frame === 0));
});

test('渲染器进程对账加固：拒收失败/超时/运行中/非零退出/空 pid 与自相矛盾记录，严格绑定必核 jobId 与 instance', () => {
  const frames = [metaFrame(0, 'core')];

  // 1. 六类无效或自相矛盾的进程记录一律不得返回 ok: true
  const invalidCases = [
    ['failed-nonzero', { pid: 5001, file: 'core-render', frame: 0, status: 'failed', code: 17 }],
    ['timed-out', { pid: 5002, file: 'core-render', frame: 0, status: 'timed-out', timedOut: true, signal: 'SIGKILL', code: null }],
    ['running', { pid: 5003, file: 'core-render', frame: 0, status: 'running' }],
    ['succeeded-nonzero', { pid: 5004, file: 'core-render', frame: 0, status: 'succeeded', code: 17 }],
    ['succeeded-null-pid', { pid: null, file: 'core-render', frame: 0, status: 'succeeded', code: 0 }],
    ['field-conflict', { pid: 5006, file: 'blender', outerFile: 'blender', command: ['core-render'], frame: 0, status: 'succeeded', code: 0 }],
  ];
  for (const [label, proc] of invalidCases) {
    const res = verifyRendererProcesses({ frames, expectedFrames: [0], processes: [proc] });
    assert.equal(res.ok, false, `无效进程记录 ${label} 必须判不过`);
  }

  // 自相矛盾记录即使与正常记录并存也必须判红
  const mixedConflict = verifyRendererProcesses({
    frames,
    expectedFrames: [0],
    processes: [
      { pid: 5010, file: 'core-render', frame: 0, status: 'succeeded', code: 0 },
      { pid: 5011, file: 'blender', outerFile: 'blender', command: ['core-render'], frame: 0, status: 'succeeded', code: 0 },
    ],
  });
  assert.equal(mixedConflict.ok, false);
  assert.ok(mixedConflict.failures.some((f) => f.kind === 'process-record-conflict'));

  // 2. requireAttemptBinding: true 省略 jobId 必须判红（missing-job-id）
  const missingJobId = verifyRendererProcesses({
    frames,
    expectedFrames: [0],
    attempt: 1,
    requireAttemptBinding: true,
    processes: [{ pid: 5020, file: 'core-render', frame: 0, attempt: 1, status: 'succeeded', code: 0 }],
  });
  assert.equal(missingJobId.ok, false);
  assert.ok(missingJobId.failures.some((f) => f.kind === 'missing-job-id'));

  // 3. 期望传了 instance 但进程记录缺少 instance 必须判红（missing-process-instance）
  const missingInstance = verifyRendererProcesses({
    frames,
    expectedFrames: [0],
    jobId: 'job-inst',
    attempt: 1,
    instance: 'current',
    processes: [{ format: 'process-audit/0.1', jobId: 'job-inst', attempt: 1, pid: 5021, file: 'core-render', frame: 0, status: 'succeeded', code: 0 }],
  });
  assert.equal(missingInstance.ok, false);
  assert.ok(missingInstance.failures.some((f) => f.kind === 'missing-process-instance'));

  // 补齐一致的 jobId / attempt / instance 且状态正常退出码为 0 时通过
  const validStrict = verifyRendererProcesses({
    frames,
    expectedFrames: [0],
    jobId: 'job-inst',
    attempt: 1,
    instance: 'current',
    requireAttemptBinding: true,
    processes: [{ format: 'process-audit/0.1', jobId: 'job-inst', attempt: 1, instance: 'current', pid: 5022, file: 'core-render', frame: 0, status: 'succeeded', code: 0 }],
  });
  assert.equal(validStrict.ok, true, JSON.stringify(validStrict.failures));
});
