// 独立合成编码工作进程（beiming/comp/worker.mjs）与双轨编码围栏/亲和门禁测试。
// 覆盖：双轨母版围栏、亲和跨区超限拒收、ArtifactRef 零拷贝解析与校验、CLI 单次模式、--serve 常驻 JSON-lines 模式、
// 可编程宿主调用（异步 + 同步）、AbortSignal 取消进程树清理，以及真实小样本端到端 deliverSpec 对拍。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { eventsTable } from '../kernel/eval/index.mjs';
import { deliverSpec } from '../observe/index.mjs';
import {
  CompError, DEFAULT_MAX_WAN_BYTES, MASTER_ENCODER_FAMILIES, WORKER_PATH, checkLocalityGuard, deliver, executeCompJob,
  resolveArtifactRef, resolveEncoderProfile, runCompWorkerJob, runCompWorkerJobSync, tools, verifyDeliveryBundle,
} from './index.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const LOCK_MIN = JSON.parse(readFileSync(join(HERE, '../kernel/contracts/lock/examples/minimal.json'), 'utf8'));
const SHAPER = Object.freeze({ minEv: -10, maxEv: 6.5, mid: 0.18 });
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const shaFile = (p) => sha(readFileSync(p));
const isCode = (code) => (err) => err instanceof CompError && err.code === code;

function makeCube(n = 5) {
  const lines = ['TITLE "identity-test"', `LUT_3D_SIZE ${n}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1'];
  for (let b = 0; b < n; b++) {
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++) {
        lines.push(`${(r / (n - 1)).toFixed(6)} ${(g / (n - 1)).toFixed(6)} ${(b / (n - 1)).toFixed(6)}`);
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

function makeExrFrames(dir, count, [w, h]) {
  mkdirSync(dir, { recursive: true });
  const pattern = join(dir, 'l%04d.exr');
  const res = spawnSync(
    tools().ffmpeg,
    ['-hide_banner', '-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=${w}x${h}:r=24:d=${count / 24}`,
      '-frames:v', String(count), '-pix_fmt', 'gbrpf32le', '-start_number', '0', pattern],
    { encoding: 'utf8', windowsHide: true, timeout: 60000 },
  );
  assert.equal(res.status, 0, `生成 EXR 夹具失败：${res.stderr}`);
  const files = Array.from({ length: count }, (_, i) => join(dir, `l${String(i).padStart(4, '0')}.exr`));
  for (const f of files) assert.ok(existsSync(f), `缺少帧文件 ${f}`);
  return { pattern, files };
}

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

let root, exrInfo, lutPath, lutSha, lockPath, film, lock, events, casRoot, casRefs;

before(() => {
  root = mkdtempSync(join(tmpdir(), 'beiming-comp-worker-test-'));
  exrInfo = makeExrFrames(join(root, 'frames'), 4, [64, 32]);
  lutPath = join(root, 'agx.cube');
  writeFileSync(lutPath, makeCube(5));
  lutSha = shaFile(lutPath);

  film = {
    format: 'film/3.0',
    id: 'f_worker',
    seed: 7,
    output: { size: [64, 32], fps: '24/1', frames: 4 },
    shots: [{ id: 's01', in: 0, out: 4, seed: 11, source: 'blender', host: 'cycles', mode: 'cards-data', colorRef: 'scene' }],
    style: { view: { scene: 'agx-mhc', display: 'srgb' } },
    predicates: { base: ['floor@1'] },
    delivery: { master: 'h264-crf14-bt709', web: true, contact: true },
  };
  events = eventsTable(film);
  lock = {
    ...structuredClone(LOCK_MIN),
    film: film.id,
    rev: 1,
    view: { 'agx-mhc': `sha256:${lutSha}` },
    seeds: { film: 7, s01: 11 },
    shots: { s01: { shutterSamples: 1 } },
  };
  lockPath = join(root, 'film.lock');
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);

  // 建立本地 CAS 存储副本用于验证 cas://sha256/<64hex> 零拷贝解析
  casRoot = join(root, 'cas');
  const putCas = (srcPath, mime, localityGroup = 'studio-a') => {
    const bytes = readFileSync(srcPath);
    const hex = sha(bytes);
    const dst = join(casRoot, 'sha256', hex.slice(0, 2), hex);
    mkdirSync(join(casRoot, 'sha256', hex.slice(0, 2)), { recursive: true });
    writeFileSync(dst, bytes);
    return { uri: `cas://sha256/${hex}`, bytes: bytes.length, mime, localityGroup };
  };
  casRefs = {
    lock: putCas(lockPath, 'application/json'),
    lut: putCas(lutPath, 'text/plain'),
    frames: exrInfo.files.map((f) => putCas(f, 'image/x-exr')),
  };
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

function fileRef(p, mime, localityGroup = 'studio-a') {
  const st = statSync(p);
  return { uri: pathToFileURL(p).href, bytes: st.size, mime, localityGroup, localPath: p };
}

function makeJob(outDir, overrides = {}) {
  const locGroup = overrides.locality?.group ?? 'studio-a';
  const base = {
    format: 'comp-job/0.1',
    jobId: 'job-test-1',
    deliveryTier: 'master',
    encoder: { family: 'ffmpeg-cpu' },
    locality: { group: locGroup, hardAffinity: true, maxWanBytes: DEFAULT_MAX_WAN_BYTES },
    inputs: {
      film,
      events,
      lock: fileRef(lockPath, 'application/json', locGroup),
      frames: {
        s01: {
          kind: 'exr',
          transfer: 'linear',
          start: 0,
          pattern: exrInfo.pattern,
          artifacts: exrInfo.files.map((f) => fileRef(f, 'image/x-exr', locGroup)),
        },
      },
      view: { lut: fileRef(lutPath, 'text/plain', locGroup), shaper: SHAPER },
    },
    output: { outDir },
    timeoutMs: 120000,
  };
  return {
    ...base,
    ...overrides,
    encoder: overrides.encoder ?? base.encoder,
    locality: overrides.locality ? { ...base.locality, ...overrides.locality } : base.locality,
    inputs: overrides.inputs ? { ...base.inputs, ...overrides.inputs } : base.inputs,
    output: overrides.output ? { ...base.output, ...overrides.output } : base.output,
  };
}

describe('双轨编码 Profile 与母版围栏', () => {
  test('母版放行全部母版白名单编码族，拦截 vpu-proxy 及白名单外编码族', () => {
    for (const family of MASTER_ENCODER_FAMILIES) {
      const p = resolveEncoderProfile({ deliveryTier: 'master', encoder: { family } });
      assert.equal(p.deliveryTier, 'master');
      assert.equal(p.family, family);
      assert.equal(p.compTier, 'final');
      assert.equal(p.isMaster, true);
      assert.equal(p.isProxy, false);
    }
    assert.throws(
      () => resolveEncoderProfile({ deliveryTier: 'master', encoder: { family: 'vpu-proxy' } }),
      isCode('contract.proxy-profile-forbidden-for-master'),
    );
    assert.throws(
      () => resolveEncoderProfile({ deliveryTier: 'master', encoder: { family: 'unverified-vpu' } }),
      isCode('contract.proxy-profile-forbidden-for-master'),
    );
    assert.throws(
      () => resolveEncoderProfile({ deliveryTier: 'master', encoder: { family: 'ffmpeg-cpu', hwEncoder: 'h264_nvenc' } }),
      isCode('contract.proxy-profile-forbidden-for-master'),
    );
  });

  test('非母版档位（preview/proxy/social）允许 vpu-proxy，拒绝未登记编码族', () => {
    for (const deliveryTier of ['preview', 'proxy', 'social']) {
      const p = resolveEncoderProfile({ deliveryTier, encoder: { family: 'vpu-proxy' } });
      assert.equal(p.deliveryTier, deliveryTier);
      assert.equal(p.family, 'vpu-proxy');
      assert.equal(p.isProxy, true);
      assert.equal(p.isMaster, false);
    }
    assert.throws(
      () => resolveEncoderProfile({ deliveryTier: 'proxy', encoder: { family: 'unknown-codec' } }),
      isCode('usage.bad-argument'),
    );
  });

  test('母版围栏在启动 FFmpeg 之前 fail-closed 拦截（即使 FFMPEG 路径不存在）', () => {
    const prev = process.env.FFMPEG;
    process.env.FFMPEG = join(root, 'does-not-exist-ffmpeg');
    try {
      const job = makeJob(join(root, 'never-created-master'), {
        deliveryTier: 'master',
        encoder: { family: 'vpu-proxy' },
      });
      assert.throws(() => executeCompJob(job, { localityGroup: 'studio-a' }), isCode('contract.proxy-profile-forbidden-for-master'));
      assert.equal(existsSync(join(root, 'never-created-master')), false);
    } finally {
      if (prev === undefined) delete process.env.FFMPEG; else process.env.FFMPEG = prev;
    }
  });
});

describe('亲和分组与跨广域网流量护栏', () => {
  test('同亲和域允许超 512 MiB 输入零拷贝通过；跨亲和域硬亲和超预算 fail-closed 拒收', () => {
    const hugeJob = makeJob(join(root, 'loc-unused'), {
      locality: { group: 'studio-a', hardAffinity: true, maxWanBytes: DEFAULT_MAX_WAN_BYTES },
      inputs: {
        ...makeJob(join(root, 'loc-unused')).inputs,
        lock: { uri: `cas://sha256/${'1'.repeat(64)}`, bytes: DEFAULT_MAX_WAN_BYTES + 4096, localityGroup: 'studio-a' },
      },
    });
    const same = checkLocalityGuard(hugeJob, { workerLocalityGroup: 'studio-a' });
    assert.equal(same.sameLocality, true);
    assert.equal(same.wanBytes, 0);
    assert.ok(same.totalBytes > DEFAULT_MAX_WAN_BYTES);

    assert.throws(
      () => checkLocalityGuard(hugeJob, { workerLocalityGroup: 'studio-b' }),
      isCode('contract.locality-wan-budget-exceeded'),
    );

    const withinBudget = checkLocalityGuard(
      makeJob(join(root, 'loc-small'), { locality: { group: 'studio-a', hardAffinity: true, maxWanBytes: 100 * 1024 * 1024 } }),
      { workerLocalityGroup: 'studio-b' },
    );
    assert.equal(withinBudget.sameLocality, false);
    assert.ok(withinBudget.wanBytes > 0 && withinBudget.wanBytes <= withinBudget.maxWanBytes);

    const soft = checkLocalityGuard(
      { ...hugeJob, locality: { group: 'studio-a', hardAffinity: false, maxWanBytes: 128 } },
      { workerLocalityGroup: 'studio-b' },
    );
    assert.equal(soft.hardAffinity, false);
    assert.ok(soft.wanBytes > 128);
  });
});

describe('ArtifactRef 零拷贝解析与完整性校验', () => {
  test('支持 localPath、file:// 与 cas://sha256 解析，字节数或 sha256 不符时报错', () => {
    const rLocal = resolveArtifactRef({ ...fileRef(lutPath, 'text/plain'), sha256: lutSha });
    assert.equal(rLocal.path, lutPath);
    assert.equal(rLocal.bytes, statSync(lutPath).size);

    const rFileUri = resolveArtifactRef({ uri: pathToFileURL(lutPath).href, bytes: statSync(lutPath).size });
    assert.equal(rFileUri.path, lutPath);

    const rCas = resolveArtifactRef(casRefs.lut, { casRoot });
    assert.equal(rCas.bytes, statSync(lutPath).size);
    assert.equal(rCas.sha256, lutSha);

    assert.throws(
      () => resolveArtifactRef({ ...fileRef(lutPath, 'text/plain'), bytes: statSync(lutPath).size + 1 }),
      isCode('contract.delivery-mismatch'),
    );
    assert.throws(
      () => resolveArtifactRef({ ...fileRef(lutPath, 'text/plain'), sha256: '0'.repeat(64) }),
      isCode('contract.delivery-mismatch'),
    );
  });
});

describe('CLI、--serve 常驻模式、进程隔离与真实小样本端到端 deliverSpec 对拍', () => {
  test('CLI 单次模式与直接 deliver() 逐位对拍，并支持 CAS 零拷贝解析与门禁退出码 4', async () => {
    // 1) 直接同进程 deliver() 作为基线对照
    const directDir = join(root, 'direct-deliver');
    const direct = deliver({
      film, events, lock: lockPath,
      frames: { s01: { pattern: exrInfo.pattern, start: 0, kind: 'exr', transfer: 'linear' } },
      view: { lutPath, shaper: SHAPER },
      outDir: directDir, tier: 'final',
    });
    const directSpec = await deliverSpec(join(direct.dir, 'master.mp4'));
    assert.equal(directSpec.metric, 'metric:deliverSpec');
    assert.equal(directSpec.value.color_space, 'bt709');

    // 2) CLI 单次模式（localPath 零拷贝）
    const cliDir = join(root, 'cli-deliver');
    const manifestPath = join(root, 'cli-job.json');
    const resultPath = join(root, 'cli-result.json');
    writeFileSync(manifestPath, JSON.stringify(makeJob(cliDir), null, 2));
    const run = spawnSync(process.execPath, [WORKER_PATH, '--job', manifestPath, '--out', resultPath, '--locality', 'studio-a'], {
      encoding: 'utf8', windowsHide: true, timeout: 120000,
    });
    assert.equal(run.status, 0, `CLI 执行失败：${run.stderr}`);
    const out = JSON.parse(readFileSync(resultPath, 'utf8'));
    assert.equal(out.ok, true);
    assert.notEqual(out.result.workerPid, process.pid, 'comp-worker 必须在独立子进程中执行');
    assert.equal(out.result.locality.sameLocality, true);
    assert.equal(Object.keys(verifyDeliveryBundle(cliDir).files).length, 6);
    assert.equal(out.result.files['master.mp4'].sha256, direct.files['master.mp4'].sha256, '独立进程输出母版必须与直接 deliver 逐位一致');
    const cliSpec = await deliverSpec(join(cliDir, 'master.mp4'));
    assert.deepEqual(cliSpec.value, directSpec.value, 'deliverSpec 实测规格必须完全一致');
    assert.equal(cliSpec.value.width, 64);
    assert.equal(cliSpec.value.height, 32);
    assert.equal(cliSpec.value.frames, 4);

    // 3) CAS 零拷贝（无 localPath、无 pattern，仅 cas://sha256 + casRoot）
    const casDir = join(root, 'cas-deliver');
    const casJob = {
      format: 'comp-job/0.1',
      deliveryTier: 'master',
      encoder: { family: 'ffmpeg-cpu' },
      locality: { group: 'studio-a', hardAffinity: true },
      inputs: {
        film,
        events,
        lock: casRefs.lock,
        frames: { s01: { kind: 'exr', transfer: 'linear', start: 0, artifacts: casRefs.frames } },
        view: { lut: casRefs.lut, shaper: SHAPER },
      },
      output: { outDir: casDir, casRoot },
    };
    const casRes = await runCompWorkerJob(casJob, { localityGroup: 'studio-a' });
    assert.notEqual(casRes.workerPid, process.pid);
    assert.equal(Object.keys(verifyDeliveryBundle(casDir).files).length, 6);
    assert.equal(casRes.files['master.mp4'].sha256, direct.files['master.mp4'].sha256, 'CAS 零拷贝输入产物必须逐位一致');

    // 4) CLI 拦截母版 vpu-proxy -> 退出码 4
    const badProfileManifest = join(root, 'bad-profile.json');
    const badProfileOut = join(root, 'bad-profile-out.json');
    writeFileSync(badProfileManifest, JSON.stringify(makeJob(join(root, 'bad-profile-dir'), {
      deliveryTier: 'master', encoder: { family: 'vpu-proxy' },
    })));
    const badRun = spawnSync(process.execPath, [WORKER_PATH, '--job', badProfileManifest, '--out', badProfileOut, '--locality', 'studio-a'], {
      encoding: 'utf8', windowsHide: true, timeout: 30000,
    });
    assert.equal(badRun.status, 4);
    const badPayload = JSON.parse(readFileSync(badProfileOut, 'utf8'));
    assert.equal(badPayload.ok, false);
    assert.equal(badPayload.error.code, 'contract.proxy-profile-forbidden-for-master');

    // 5) CLI 拦截跨亲和域超预算 -> 退出码 4
    const badLocManifest = join(root, 'bad-loc.json');
    const badLocOut = join(root, 'bad-loc-out.json');
    writeFileSync(badLocManifest, JSON.stringify(makeJob(join(root, 'bad-loc-dir'), {
      locality: { group: 'studio-a', hardAffinity: true, maxWanBytes: 64 },
    })));
    const badLocRun = spawnSync(process.execPath, [WORKER_PATH, '--job', badLocManifest, '--out', badLocOut, '--locality', 'studio-b'], {
      encoding: 'utf8', windowsHide: true, timeout: 30000,
    });
    assert.equal(badLocRun.status, 4);
    const badLocPayload = JSON.parse(readFileSync(badLocOut, 'utf8'));
    assert.equal(badLocPayload.ok, false);
    assert.equal(badLocPayload.error.code, 'contract.locality-wan-budget-exceeded');
  });

  test('--serve 常驻 JSON-lines 模式：坏请求与门禁拒收返回错误但不崩，后续合法作业正常完成', async () => {
    const child = spawn(process.execPath, [WORKER_PATH, '--serve', '--locality', 'studio-a'], {
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const lines = [];
    let waiter = null;
    rl.on('line', (l) => {
      if (waiter) { const fn = waiter; waiter = null; fn(JSON.parse(l)); }
      else lines.push(JSON.parse(l));
    });
    const nextLine = () => (lines.length ? Promise.resolve(lines.shift()) : new Promise((r) => { waiter = r; }));

    try {
      // 1) 坏 JSON
      child.stdin.write('{bad-json\n');
      const r0 = await nextLine();
      assert.equal(r0.ok, false);
      assert.equal(r0.id, null);
      assert.equal(r0.error.code, 'usage.bad-argument');

      // 2) 母版禁止 vpu-proxy
      child.stdin.write(`${JSON.stringify({ id: 'req-1', job: makeJob(join(root, 'serve-bad-1'), { deliveryTier: 'master', encoder: { family: 'vpu-proxy' } }) })}\n`);
      const r1 = await nextLine();
      assert.deepEqual([r1.id, r1.ok, r1.error.code], ['req-1', false, 'contract.proxy-profile-forbidden-for-master']);

      // 3) 跨亲和域超预算
      child.stdin.write(`${JSON.stringify({ id: 'req-2', localityGroup: 'studio-b', job: makeJob(join(root, 'serve-bad-2'), { locality: { group: 'studio-a', hardAffinity: true, maxWanBytes: 64 } }) })}\n`);
      const r2 = await nextLine();
      assert.deepEqual([r2.id, r2.ok, r2.error.code], ['req-2', false, 'contract.locality-wan-budget-exceeded']);

      // 4) 合法母版作业（常驻进程仍存活并正常执行）
      const serveMasterDir = join(root, 'serve-master');
      child.stdin.write(`${JSON.stringify({ id: 'req-3', job: makeJob(serveMasterDir) })}\n`);
      const r3 = await nextLine();
      assert.equal(r3.id, 'req-3');
      assert.equal(r3.ok, true, JSON.stringify(r3));
      assert.equal(r3.result.workerPid, child.pid);
      assert.notEqual(r3.result.workerPid, process.pid);
      assert.equal(Object.keys(verifyDeliveryBundle(serveMasterDir).files).length, 6);

      // 5) 合法 proxy 档位 + vpu-proxy 编码族
      const serveProxyDir = join(root, 'serve-proxy');
      child.stdin.write(`${JSON.stringify({ id: 'req-4', job: makeJob(serveProxyDir, { deliveryTier: 'proxy', encoder: { family: 'vpu-proxy' } }) })}\n`);
      const r4 = await nextLine();
      assert.equal(r4.id, 'req-4');
      assert.equal(r4.ok, true, JSON.stringify(r4));
      assert.equal(r4.result.profile.family, 'vpu-proxy');
      assert.equal(Object.keys(verifyDeliveryBundle(serveProxyDir).files).length, 6);

      child.stdin.end();
      const exitCode = await new Promise((r) => child.once('close', r));
      assert.equal(exitCode, 0);
    } finally {
      rl.close();
      try { child.kill('SIGKILL'); } catch {}
    }
  });

  test('runCompWorkerJobSync 独立子进程执行；runCompWorkerJob 支持 AbortSignal 取消并清理子进程', async () => {
    const syncDir = join(root, 'sync-deliver');
    const syncRes = runCompWorkerJobSync(makeJob(syncDir), { localityGroup: 'studio-a' });
    assert.notEqual(syncRes.workerPid, process.pid);
    assert.equal(Object.keys(verifyDeliveryBundle(syncDir).files).length, 6);

    // 取消测试：启动独立 comp-worker 后立即触发 AbortSignal，验证拒绝且子进程完全退出
    const ac = new AbortController();
    let spawnedPid = null;
    let exitedPid = null;
    const cancelDir = join(root, 'cancel-deliver');
    const promise = runCompWorkerJob(makeJob(cancelDir), {
      localityGroup: 'studio-a',
      signal: ac.signal,
      onSpawn(pid) {
        spawnedPid = pid;
        ac.abort('test-canceled');
      },
      onExit(pid) {
        exitedPid = pid;
      },
    });
    await assert.rejects(promise, (err) => err === 'test-canceled');
    assert.ok(Number.isInteger(spawnedPid) && spawnedPid > 1 && spawnedPid !== process.pid);
    assert.equal(exitedPid, spawnedPid);
    assert.equal(await waitPidDead(spawnedPid, 4000), true, `被取消的 comp-worker 进程 ${spawnedPid} 未退出`);
  });
});
