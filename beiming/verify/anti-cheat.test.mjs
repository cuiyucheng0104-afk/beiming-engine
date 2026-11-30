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

  // 真实可读文件路径应能正常通过或检出盗用内容
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-iso-file-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cleanFile = path.join(root, 'clean.txt');
  const stolenFile = path.join(root, 'stolen.exr');
  fs.writeFileSync(cleanFile, 'clean-solver-output\n');
  fs.writeFileSync(stolenFile, REF_FILE_BYTES);

  const realClean = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
    artifacts: [{ path: cleanFile }],
    jobLogs: [{ path: cleanFile }],
  });
  assert.equal(realClean.ok, true, JSON.stringify(realClean.violations));

  const realStolen = verifyReferenceIsolation({
    refPacks: refPacksFixture(),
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
  const proc = [{ pid: 701, file: 'core-render', args: ['--host', 'offscreen'] }];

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
