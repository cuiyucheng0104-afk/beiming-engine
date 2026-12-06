// tools/nightly/rebuild.mjs 的单元与实渲集成测试（含正常通过、哈希失配必败、锁失配必败、无浏览器必退 exit 3 的负对照）
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_FRAMES,
  NIGHTLY_REBUILD_FORMAT,
  parseGovernanceInputJson,
  parseRebuildArgs,
  prepareLockedProbeFilm,
  runNightlyRebuild,
} from './rebuild.mjs';
import { renderNightlyMarkdownReport } from './report.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const REBUILD_CLI = path.join(HERE, 'rebuild.mjs');

function makeTempDir(t, prefix = 'beiming-nightly-test-') {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeSyntheticRenderer(perturb = () => {}) {
  return async (film, _lock, info) => {
    perturb(film, info);
    const [width, height] = film.output.size;
    const frames = [];
    const deliverables = {};
    for (const shot of film.shots) {
      const bias = shot.shutter?.angleDeg === 90 ? 0.25 : 0;
      for (let f = shot.in; f < shot.out; f++) {
        const color = new Float32Array(width * height * 3);
        const val = (f + 1) / (film.output.frames + 1) + bias;
        color.fill(val);
        frames.push({ frame: f, shot: shot.id, width, height, channels: 3, color });
        deliverables[`${shot.id}/f${String(f).padStart(4, '0')}.color.f32`] = `sha256:${String(f + (bias ? 900 : 100)).padStart(64, '0')}`;
      }
    }
    return { frames, deliverables };
  };
}

test('rebuild-1 注入渲染器正对照：两次独立加锁渲染逐帧逐位一致，写出 report.json 与 controllability.jsonl', async (t) => {
  const outDir = makeTempDir(t);
  const report = await runNightlyRebuild({
    outDir,
    frames: DEFAULT_FRAMES,
    size: [16, 9],
    renderLocked: makeSyntheticRenderer(),
  });

  assert.equal(report.format, NIGHTLY_REBUILD_FORMAT);
  assert.equal(report.ok, true, JSON.stringify(report.error));
  assert.equal(report.pass, true);
  assert.equal(report.exitCode, 0);
  assert.equal(report.error, null);
  assert.equal(report.filmId, 'skeleton-calib');
  assert.equal(report.totalFrames, DEFAULT_FRAMES);
  assert.equal(report.identicalFrames, DEFAULT_FRAMES);
  assert.deepEqual(report.failedFrames, []);
  assert.deepEqual(report.mismatchedDeliverables, []);
  assert.equal(report.frames.length, DEFAULT_FRAMES);
  for (const frame of report.frames) {
    assert.equal(frame.identical, true);
    assert.equal(frame.sha256Run1, frame.sha256Run2);
    assert.match(frame.sha256Run1, /^sha256:[0-9a-f]{64}$/);
  }

  const reportFile = path.join(outDir, 'report.json');
  const jsonlFile = path.join(outDir, 'controllability.jsonl');
  assert.deepEqual(report.outputs, [reportFile, jsonlFile]);
  assert.ok(fs.existsSync(reportFile));
  assert.ok(fs.existsSync(jsonlFile));

  const saved = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  assert.equal(saved.pass, true);
  const row = JSON.parse(fs.readFileSync(jsonlFile, 'utf8').trim());
  assert.equal(row.format, 'controllability-row/0.1');
  assert.equal(row.overallPass, true);

  for (const n of [1, 2, 3, 6, 107]) {
    const p = prepareLockedProbeFilm({ frames: n });
    assert.equal(p.film.output.frames, n);
  }
  assert.throws(() => prepareLockedProbeFilm({ frames: 0 }), /frames 必须是 1 到 107/);
  assert.throws(() => prepareLockedProbeFilm({ frames: 108 }), /frames 必须是 1 到 107/);
});

test('rebuild-2 负对照：帧哈希失配、交付件哈希失配、锁被篡改、渲染抛错均必须返回非 0 退出码（exit 1，绝不假绿）', async (t) => {
  const outDir = makeTempDir(t);

  // 1. 第二遍渲染画面漂移 -> exit 1
  const drifted = await runNightlyRebuild({
    outDir,
    frames: 6,
    size: [8, 8],
    renderLocked: makeSyntheticRenderer((film, { run }) => {
      if (run === 2) film.shots[0].shutter.angleDeg = 90;
    }),
  });
  assert.equal(drifted.ok, false);
  assert.equal(drifted.pass, false);
  assert.equal(drifted.exitCode, 1);
  assert.deepEqual(drifted.failedFrames, [0, 1]);
  assert.equal(drifted.identicalFrames, 4);
  assert.equal(drifted.frames[0].identical, false);
  assert.notEqual(drifted.frames[0].sha256Run1, drifted.frames[0].sha256Run2);

  // 2. 帧相同但交付件哈希失配 -> exit 1
  const badDeliv = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [8, 8],
    renderLocked: async (film, lock, info) => {
      const res = await makeSyntheticRenderer()(film, lock, info);
      res.deliverables['master.mp4'] = info.run === 1 ? 'sha256:1111' : 'sha256:2222';
      return res;
    },
  });
  assert.equal(badDeliv.ok, false);
  assert.equal(badDeliv.exitCode, 1);
  assert.deepEqual(badDeliv.mismatchedDeliverables, ['master.mp4']);

  // 3. 锁种子与片子描述不匹配 -> 开渲前拒收，exit 1
  const { film, lock } = prepareLockedProbeFilm({ frames: 3 });
  lock.seeds.s01 += 1;
  let renderCalls = 0;
  const badLock = await runNightlyRebuild({
    outDir: null,
    film,
    lock,
    frames: 3,
    renderLocked: async (...args) => {
      renderCalls++;
      return makeSyntheticRenderer()(...args);
    },
  });
  assert.equal(badLock.ok, false);
  assert.equal(badLock.exitCode, 1);
  assert.equal(renderCalls, 0, '坏锁必须在开渲前被拒收');

  // 4. 非法帧数参数 -> exit 2
  const badFrames = await runNightlyRebuild({ outDir: null, frames: 0, renderLocked: makeSyntheticRenderer() });
  assert.equal(badFrames.ok, false);
  assert.equal(badFrames.exitCode, 2);
});

test('rebuild-3 负对照：无头浏览器缺失或无法启动时必须直接返回 exit 3（绝不跳过当绿灯）', async (t) => {
  const outDir = makeTempDir(t);

  // 1. 探测到无浏览器 -> exit 3
  const noBrowser = await runNightlyRebuild({
    outDir,
    frames: 3,
    browserOk: false,
  });
  assert.equal(noBrowser.ok, false);
  assert.equal(noBrowser.pass, false);
  assert.equal(noBrowser.exitCode, 3);
  assert.equal(noBrowser.error?.code, 'env.browser-missing');

  // 2. startSource 启动浏览器抛错 -> exit 3
  const launchFail = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    browserOk: true,
    startSource: async () => {
      throw new Error("browserType.launch: Executable doesn't exist at /nonexistent/chrome");
    },
  });
  assert.equal(launchFail.ok, false);
  assert.equal(launchFail.exitCode, 3);
  assert.equal(launchFail.error?.code, 'env.browser-launch-failed');

  // 3. CLI 子进程：BEIMING_CHROME 指向不存在的可执行文件时必须 exit 3
  const { NODE_TEST_CONTEXT: _, ...baseEnv } = process.env;
  const cliNoChrome = spawnSync(
    process.execPath,
    [REBUILD_CLI, '--frames', '3', '--out', path.join(outDir, 'cli-no-chrome'), '--json'],
    {
      encoding: 'utf8',
      env: { ...baseEnv, BEIMING_CHROME: path.join(outDir, 'no-such-chrome-binary') },
      timeout: 60000,
    },
  );
  assert.equal(cliNoChrome.status, 3, `无浏览器时 CLI 必须 exit 3，实际 ${cliNoChrome.status}: ${cliNoChrome.stderr}`);
  const parsed = JSON.parse(cliNoChrome.stdout);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.exitCode, 3);

  // 4. CLI 参数解析测试
  const helpRun = spawnSync(process.execPath, [REBUILD_CLI, '--help'], { encoding: 'utf8' });
  assert.equal(helpRun.status, 0);
  assert.match(helpRun.stdout, /用法：node tools\/nightly\/rebuild\.mjs/);
  const badFlag = spawnSync(process.execPath, [REBUILD_CLI, '--bad-flag'], { encoding: 'utf8' });
  assert.equal(badFlag.status, 2);
  assert.throws(() => parseRebuildArgs(['--frames', 'abc']), /--frames 需要指定正整数/);
  assert.throws(() => parseRebuildArgs(['--out']), /--out 需要指定目录路径/);
});

test('rebuild-4 静态合规：tools/nightly/rebuild.mjs 中所有动态 import() 均使用 pathToFileURL(...).href', () => {
  const src = fs.readFileSync(REBUILD_CLI, 'utf8').replace(/^\s*\/\/.*$/gm, '');
  const dynamicImports = [...src.matchAll(/\bimport\s*\(([^\n;]+)\)/g)].map((m) => m[1].trim());
  assert.ok(dynamicImports.length >= 1, 'rebuild.mjs 应包含动态 import()');
  for (const expr of dynamicImports) {
    assert.match(expr, /^pathToFileURL\b[\s\S]*\.href$/, `动态 import(${expr}) 必须使用 pathToFileURL(...).href`);
  }
});

test('rebuild-5 页面宿主真实渲染：本机有无头浏览器时真跑两次独立进程重建并核验负对照', async (t) => {
  const { browserOk } = await import(pathToFileURL(path.join(REPO, 'tests', 'ci', 'browser.mjs')).href);
  if (!browserOk) {
    t.skip('本机未安装无头浏览器，跳过真实页面宿主渲染（无浏览器 exit 3 已在 rebuild-3 验证）');
    return;
  }

  const outDir = makeTempDir(t);
  // 1. 真实页面宿主两次独立浏览器进程渲染（3 个镜头共 3 帧）
  const report = await runNightlyRebuild({
    outDir,
    frames: 3,
    size: [160, 90],
  });
  assert.equal(report.ok, true, JSON.stringify(report.error));
  assert.equal(report.pass, true);
  assert.equal(report.exitCode, 0);
  assert.equal(report.totalFrames, 3);
  assert.equal(report.identicalFrames, 3);
  assert.equal(report.frames.length, 3);
  assert.deepEqual(report.frames.map((f) => f.shot), ['s01', 's02', 's03']);
  for (const f of report.frames) {
    assert.equal(f.identical, true);
    assert.equal(f.sha256Run1, f.sha256Run2);
  }

  // 2. 真实页面宿主负对照：第二遍扰动 s01 快门角，真实渲染出的第 0 帧哈希必须失配且 exitCode 为 1
  const negReport = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [160, 90],
    perturb: (film, { run }) => {
      if (run === 2) film.shots[0].shutter.angleDeg = 90;
    },
  });
  assert.equal(negReport.ok, false);
  assert.equal(negReport.pass, false);
  assert.equal(negReport.exitCode, 1);
  assert.deepEqual(negReport.failedFrames, [0]);
  assert.equal(negReport.frames[0].identical, false);
  assert.equal(negReport.frames[1].identical, true);
  assert.equal(negReport.frames[2].identical, true);
});

test('rebuild-6 回归：原始全量时间轴存在缺口（s02.in=50 / s01.out=49）或事件越界时，默认抽样也必须退出 1（消除 gap-default 假绿）', async () => {
  const fixturesDir = path.join(REPO, 'beiming', 'kernel', 'conformance', 'fixtures');
  const rawFilm = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'film.json'), 'utf8'));
  const rawLock = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'lock.json'), 'utf8'));

  // 1. s02.in=50 与 s01.out=49 存在 1 帧缺口 -> 默认 6 帧抽样必须直接失败，且不调用渲染器
  const gappedFilm = structuredClone(rawFilm);
  gappedFilm.shots[1].in = 50;
  assert.throws(() => prepareLockedProbeFilm({ film: gappedFilm, lock: rawLock, frames: DEFAULT_FRAMES }), /50|49/);

  let renderCalls = 0;
  const gapReport = await runNightlyRebuild({
    outDir: null,
    film: gappedFilm,
    lock: rawLock,
    frames: DEFAULT_FRAMES,
    size: [16, 9],
    renderLocked: async (...args) => {
      renderCalls++;
      return makeSyntheticRenderer()(...args);
    },
  });
  assert.equal(gapReport.ok, false);
  assert.equal(gapReport.pass, false);
  assert.equal(gapReport.exitCode, 1);
  assert.equal(renderCalls, 0, '原始时间轴不合法必须在开渲前被拒收');

  // 2. 原始事件落在所属镜头区间外（D13） -> 默认 6 帧抽样前也必须校验并拒收
  const badEventFilm = structuredClone(rawFilm);
  badEventFilm.events[0].frame = 60; // mark1 属于 s01 [0, 49)
  const eventReport = await runNightlyRebuild({
    outDir: null,
    film: badEventFilm,
    lock: rawLock,
    frames: DEFAULT_FRAMES,
    size: [16, 9],
    renderLocked: async (...args) => {
      renderCalls++;
      return makeSyntheticRenderer()(...args);
    },
  });
  assert.equal(eventReport.ok, false);
  assert.equal(eventReport.exitCode, 1);
  assert.equal(renderCalls, 0);
});

test('rebuild-7 回归：lock.sources 缺失实际渲染源 three 时必须退出 1，不得以 allowPartialLock 放行（消除 missing-three-pin 假绿）', async () => {
  const fixturesDir = path.join(REPO, 'beiming', 'kernel', 'conformance', 'fixtures');
  const rawFilm = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'film.json'), 'utf8'));
  const rawLock = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'lock.json'), 'utf8'));

  const missingThreeLock = structuredClone(rawLock);
  missingThreeLock.sources = { core: { version: '0.1.0', host: 'offscreen' } };

  let renderCalls = 0;
  const report = await runNightlyRebuild({
    outDir: null,
    film: rawFilm,
    lock: missingThreeLock,
    frames: DEFAULT_FRAMES,
    size: [16, 9],
    renderLocked: async (...args) => {
      renderCalls++;
      return makeSyntheticRenderer()(...args);
    },
  });
  assert.equal(report.ok, false);
  assert.equal(report.pass, false);
  assert.equal(report.exitCode, 1);
  assert.equal(renderCalls, 0, '缺少实际渲染源 three 的锁必须在开渲前被拒收');
  assert.match(report.error?.message ?? '', /three|LK4/);

  // 原始夹具已钉住 three@0.187.0/page（仅 s02 顶层非实际渲染源 core 未锁）仍应正常通过
  const validReport = await runNightlyRebuild({
    outDir: null,
    film: rawFilm,
    lock: rawLock,
    frames: DEFAULT_FRAMES,
    size: [16, 9],
    renderLocked: makeSyntheticRenderer(),
  });
  assert.equal(validReport.ok, true, JSON.stringify(validReport.error));
  assert.equal(validReport.exitCode, 0);
});

test('rebuild-8 命令行输出约定：未传 --json 时不向标准输出打印 JSON，传 --json 时输出结构化 JSON', (t) => {
  const outDir = makeTempDir(t);
  const { NODE_TEST_CONTEXT: _, ...baseEnv } = process.env;

  // 1. 未传 --json 时的参数错误：stdout 为空，错误只走 stderr
  const badPlain = spawnSync(process.execPath, [REBUILD_CLI, '--bad-flag'], { encoding: 'utf8' });
  assert.equal(badPlain.status, 2);
  assert.equal(badPlain.stdout.trim(), '', '未传 --json 时不应向 stdout 输出 JSON');
  assert.match(badPlain.stderr, /未知参数/);

  // 2. 传 --json 时的参数错误：stdout 输出单个 JSON 错误对象
  const badJson = spawnSync(process.execPath, [REBUILD_CLI, '--bad-flag', '--json'], { encoding: 'utf8' });
  assert.equal(badJson.status, 2);
  const errObj = JSON.parse(badJson.stdout);
  assert.equal(errObj.ok, false);
  assert.equal(errObj.exitCode, 2);
  assert.equal(errObj.error?.code, 'usage.unknown-option');

  // 3. 未传 --json 时的运行失败（无浏览器 exit 3）：stdout 不输出 JSON，摘要走 stderr
  const noJsonFail = spawnSync(
    process.execPath,
    [REBUILD_CLI, '--frames', '3', '--out', path.join(outDir, 'plain-no-chrome')],
    {
      encoding: 'utf8',
      env: { ...baseEnv, BEIMING_CHROME: path.join(outDir, 'no-such-chrome-binary') },
      timeout: 60000,
    },
  );
  assert.equal(noJsonFail.status, 3, `无浏览器时必须 exit 3，实际 ${noJsonFail.status}: ${noJsonFail.stderr}`);
  assert.equal(noJsonFail.stdout.trim(), '', '未传 --json 且失败时不应向 stdout 输出 JSON 报告');
  assert.match(noJsonFail.stderr, /夜间重建未通过/);
});

test('rebuild-9 参数错误不得覆写已有报告：--frames=0、--frames 0、--frames=9999、--out= 与裸 -- 均退出 2 且保留原 report.json', (t) => {
  const outDir = makeTempDir(t);
  const reportFile = path.join(outDir, 'report.json');
  const sentinel = `${JSON.stringify({ ok: true, sentinel: 'keep-previous-report' }, null, 2)}\n`;
  fs.writeFileSync(reportFile, sentinel, 'utf8');

  const cases = [
    ['--out', outDir, '--frames=0'],
    ['--out', outDir, '--frames', '0'],
    ['--out', outDir, '--frames=9999'],
    ['--out', outDir, '--frames', '9999'],
    ['--out', outDir, '--'],
    ['--out='],
    ['--out', '.'],
    ['--out=.'],
  ];
  for (const args of cases) {
    const r = spawnSync(process.execPath, [REBUILD_CLI, ...args, '--json'], { cwd: REPO, encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.status, 2, `rebuild ${args.join(' ')} 应退出 2，实际 ${r.status}\nstdout:${r.stdout}\nstderr:${r.stderr}`);
    assert.equal(fs.readFileSync(reportFile, 'utf8'), sentinel, `rebuild ${args.join(' ')} 不得覆写已有 report.json`);
  }

  // 允许带前导零的正整数 --frames 0006
  assert.equal(parseRebuildArgs(['--frames', '0006']).frames, 6);
  assert.equal(parseRebuildArgs(['--frames=0006']).frames, 6);

  // 冻结 --json 用法错误信封带 schemaVersion: 1
  const badJson = spawnSync(process.execPath, [REBUILD_CLI, '--frames=0', '--json'], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(badJson.status, 2);
  const env = JSON.parse(badJson.stdout);
  assert.equal(env.schemaVersion, 1);
  assert.equal(env.ok, false);
  assert.equal(env.exitCode, 2);
  assert.equal(env.error?.code, 'usage.invalid-frames');
});

test('rebuild-10 已发布作品 Mac 逐字节基线重建：覆盖全部三部作品，哈希失配或环境不符必退出 1 且写入 legacyNightlyPass', async (t) => {
  const { loadPublishedBaselines } = await import(pathToFileURL(path.join(HERE, 'published.mjs')).href);
  const baselines = loadPublishedBaselines();
  const outDir = makeTempDir(t);

  const makeBaselinePassRenderer = ({ corruptWork = null, corruptEnv = false } = {}) => async ({ workId, workBaseline }) => {
    const hashes = Object.fromEntries(workBaseline.frames.map((f) => [f.id, f.hash]));
    if (workId === corruptWork) {
      hashes[workBaseline.frames[0].id] = `sha256:${'f'.repeat(64)}`;
    }
    return {
      hashes,
      totalFramesRendered: workBaseline.frames.length,
      env: corruptEnv
        ? { ...workBaseline.env, renderer: 'ANGLE (Unknown, Fake GPU)' }
        : { ...workBaseline.env },
    };
  };

  // 1. 三部已发布作品全量通过
  const okReport = await runNightlyRebuild({
    outDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'mac-metal',
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: makeBaselinePassRenderer(),
  });
  assert.equal(okReport.ok, true, JSON.stringify(okReport.error));
  assert.equal(okReport.exitCode, 0);
  assert.deepEqual(okReport.published.passedWorks, ['beiming-10s', 'chendu', 'du']);
  assert.deepEqual(okReport.published.failedWorks, []);
  assert.equal(okReport.published.hashStatus, 'pass');
  assert.equal(okReport.published.toleranceStatus, 'not-applicable');
  assert.equal(okReport.controllabilityRow.legacyNightlyPass, true);
  assert.equal(okReport.controllabilityRow.overallPass, true);
  assert.deepEqual(okReport.alerts, []);
  assert.ok(fs.existsSync(path.join(outDir, 'report.md')));
  assert.ok(fs.existsSync(path.join(outDir, 'board-controllability.json')));
  const md = fs.readFileSync(path.join(outDir, 'report.md'), 'utf8');
  assert.match(md, /beiming-10s/);
  assert.match(md, /chendu/);
  assert.match(md, /du/);
  assert.doesNotMatch(md, /阻断告警/);

  // 2. chendu 哈希失配 -> exit 1，legacyNightlyPass=false，Markdown 置顶阻断告警
  const failDir = makeTempDir(t);
  const hashFail = await runNightlyRebuild({
    outDir: failDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'mac-metal',
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: makeBaselinePassRenderer({ corruptWork: 'chendu' }),
  });
  assert.equal(hashFail.ok, false);
  assert.equal(hashFail.exitCode, 1);
  assert.deepEqual(hashFail.published.failedWorks, ['chendu']);
  assert.equal(hashFail.published.hashStatus, 'fail');
  assert.equal(hashFail.controllabilityRow.legacyNightlyPass, false);
  assert.equal(hashFail.controllabilityRow.overallPass, false);
  assert.ok(hashFail.alerts.length > 0);
  const failMd = fs.readFileSync(path.join(failDir, 'report.md'), 'utf8');
  assert.match(failMd, /> \[!CAUTION\]/);
  assert.match(failMd, /chendu/);

  // 3. GPU 环境不匹配 -> exit 1（绝不假绿）
  const envFail = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'mac-metal',
    includePublished: true,
    baselines,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: makeBaselinePassRenderer({ corruptEnv: true }),
  });
  assert.equal(envFail.ok, false);
  assert.equal(envFail.exitCode, 1);
  assert.equal(envFail.published.works[0].envCheck.ok, false);
});

test('rebuild-11 Linux Vulkan / RTX 5090 双重核验：同机 2 遍逐字节哈希 + 标定跨后端容差门（基线模式与实算参考帧模式 + 负对照）', async (t) => {
  const { loadPublishedBaselines } = await import(pathToFileURL(path.join(HERE, 'published.mjs')).href);
  const baselines = loadPublishedBaselines();

  const make5090Renderer = ({ driftPass2Work = null, rgbByWork = null } = {}) => async ({ workId, workBaseline, pass }) => {
    const rtx = workBaseline.rtx5090Tolerance;
    const hashes = Object.fromEntries(rtx.frames.map((f) => [f.id, f.hash]));
    if (workId === driftPass2Work && pass === 2) {
      hashes[rtx.frames[0].id] = `sha256:${'a'.repeat(64)}`;
    }
    return {
      hashes,
      rgbImages: rgbByWork?.[workId] ?? {},
      totalFramesRendered: rtx.frames.length,
      env: { ...rtx.env },
    };
  };

  // 1. 标定基线模式正对照：同机 2 遍逐字节一致 + 标定容差门全通过
  const ok5090 = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'linux-vulkan-5090',
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: make5090Renderer(),
  });
  assert.equal(ok5090.ok, true, JSON.stringify(ok5090.error));
  assert.equal(ok5090.exitCode, 0);
  assert.equal(ok5090.published.backendProfile, 'linux-vulkan-5090');
  assert.equal(ok5090.published.hashStatus, 'pass');
  assert.equal(ok5090.published.toleranceStatus, 'pass');
  for (const w of ok5090.published.works) {
    assert.equal(w.sameMachine2xOk, true);
    assert.equal(w.toleranceGate.applicable, true);
    assert.equal(w.toleranceGate.ok, true);
    assert.equal(w.toleranceGate.mode, 'calibrated-baseline');
  }
  assert.deepEqual(ok5090.boardControllability.rebuild.tolerance, { passed: 3, total: 3 });

  // 2. 负对照：5090 第二遍渲染发生非确定性漂移 -> exit 1
  const drift5090 = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'linux-vulkan-5090',
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: make5090Renderer({ driftPass2Work: 'du' }),
  });
  assert.equal(drift5090.ok, false);
  assert.equal(drift5090.exitCode, 1);
  const duWork = drift5090.published.works.find((w) => w.workId === 'du');
  assert.equal(duWork.sameMachine2xOk, false);

  // 3. 负对照：篡改标定基线读数使其低于 calibratedCrossBackend.thresholds -> exit 1
  const tamperedBaselines = structuredClone(baselines);
  tamperedBaselines.works.chendu.rtx5090Tolerance.frames[0].psnr = 32.0; // 低于 chendu 标定门 37 dB
  const badCal = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'linux-vulkan-5090',
    includePublished: true,
    baselines: tamperedBaselines,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: make5090Renderer(),
  });
  assert.equal(badCal.ok, false);
  assert.equal(badCal.exitCode, 1);
  assert.equal(badCal.published.toleranceStatus, 'fail');

  // 4. 实算参考帧模式（live-reference）：先核对参考图 Mac RGB8 SHA-256，再算 PSNR/SSIM/fracAbove5，防错放 5090 图自比满分
  const { hashRgb8 } = await import(pathToFileURL(path.join(HERE, 'published.mjs')).href);
  const { encodePNG } = await import(pathToFileURL(path.join(REPO, 'beiming', 'sources', 'legacy-page', 'baseline-png.mjs')).href);
  const makeSolidImg = (val) => {
    const rgb = Buffer.alloc(16 * 16 * 3, val);
    return { width: 16, height: 16, rgb };
  };
  const duIds = baselines.works.du.rtx5090Tolerance.frames.map((f) => f.id);
  const macRefImg = makeSolidImg(120);
  const macRefHash = hashRgb8(macRefImg);
  const liveBaselines = structuredClone(baselines);
  for (const fr of liveBaselines.works.du.frames) fr.hash = macRefHash;

  const refFramesOk = { du: Object.fromEntries(duIds.map((id) => [id, macRefImg])) };
  const curFramesOk = { du: Object.fromEntries(duIds.map((id) => [id, makeSolidImg(120)])) };
  const curFramesBad = { du: Object.fromEntries(duIds.map((id) => [id, makeSolidImg(180)])) };

  const livePass = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'linux-vulkan-5090',
    works: ['du'],
    baselines: liveBaselines,
    includePublished: true,
    referenceFrames: refFramesOk,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: make5090Renderer({ rgbByWork: curFramesOk }),
  });
  assert.equal(livePass.ok, true, JSON.stringify(livePass.error));
  assert.equal(livePass.published.works[0].toleranceGate.mode, 'live-reference');
  assert.equal(livePass.published.works[0].toleranceGate.ok, true);

  const liveFail = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'linux-vulkan-5090',
    works: ['du'],
    baselines: liveBaselines,
    includePublished: true,
    referenceFrames: refFramesOk,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: make5090Renderer({ rgbByWork: curFramesBad }),
  });
  assert.equal(liveFail.ok, false);
  assert.equal(liveFail.exitCode, 1);
  assert.equal(liveFail.published.works[0].toleranceGate.ok, false);
  assert.equal(liveFail.published.works[0].toleranceGate.failedFrames.length, duIds.length);

  // 5. 负对照（阻断 #2）：--reference-dir 错放非 Mac 图（例如拿 5090 自己画面当参考图自比）与损坏 PNG 均必须结构化红灯
  const fakeRefDir = makeTempDir(t);
  fs.mkdirSync(path.join(fakeRefDir, 'du'), { recursive: true });
  const fake5090SelfImg = makeSolidImg(180);
  fs.writeFileSync(path.join(fakeRefDir, 'du', `${duIds[0]}.png`), encodePNG(fake5090SelfImg));
  fs.writeFileSync(path.join(fakeRefDir, 'du', `${duIds[1]}.png`), Buffer.from('not-a-valid-png'));
  // duIds[2] 故意缺失
  const selfCompareFail = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'linux-vulkan-5090',
    works: ['du'],
    baselines: liveBaselines,
    includePublished: true,
    referenceDir: fakeRefDir,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: make5090Renderer({ rgbByWork: { du: Object.fromEntries(duIds.map((id) => [id, fake5090SelfImg])) } }),
  });
  assert.equal(selfCompareFail.ok, false);
  assert.equal(selfCompareFail.exitCode, 1);
  assert.equal(selfCompareFail.published.works[0].toleranceGate.ok, false);
  assert.equal(selfCompareFail.published.works[0].toleranceGate.failedFrames.length, 3);
  assert.match(selfCompareFail.published.works[0].toleranceGate.reasons.join(' '), /登记 Mac 基线/);
  assert.match(selfCompareFail.published.works[0].toleranceGate.reasons.join(' '), /解码失败/);
  assert.match(selfCompareFail.published.works[0].toleranceGate.reasons.join(' '), /缺少参考 PNG/);

  // 6. 负对照（阻断 #1）：删作品、少录 5090 帧 + 空阈值、清空 5090 帧表、篡改极宽松阈值均必须红灯（禁止漏查/0 帧假绿）
  const droppedWork = structuredClone(baselines);
  delete droppedWork.works.chendu;
  const droppedRes = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'mac-metal',
    baselines: droppedWork,
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: make5090Renderer(),
  });
  assert.equal(droppedRes.ok, false);
  assert.equal(droppedRes.exitCode, 1);
  assert.equal(droppedRes.error?.code, 'nightly.baseline-incomplete');

  const partialFramesEmptyTh = structuredClone(baselines);
  partialFramesEmptyTh.works.du.rtx5090Tolerance.frames = [partialFramesEmptyTh.works.du.rtx5090Tolerance.frames[0]];
  partialFramesEmptyTh.works.du.rtx5090Tolerance.calibratedCrossBackend.thresholds = {};
  const partialRes = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'linux-vulkan-5090',
    works: ['du'],
    baselines: partialFramesEmptyTh,
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: make5090Renderer(),
  });
  assert.equal(partialRes.ok, false);
  assert.equal(partialRes.exitCode, 1);
  assert.equal(partialRes.published.works[0].error?.code, 'nightly.invalid-5090-baseline');

  const zeroFramesLive = structuredClone(liveBaselines);
  zeroFramesLive.works.du.rtx5090Tolerance.frames = [];
  const zeroRes = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'linux-vulkan-5090',
    works: ['du'],
    baselines: zeroFramesLive,
    includePublished: true,
    referenceFrames: refFramesOk,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: make5090Renderer({ rgbByWork: curFramesOk }),
  });
  assert.equal(zeroRes.ok, false);
  assert.equal(zeroRes.exitCode, 1);

  const looseTh = structuredClone(baselines);
  looseTh.works.du.rtx5090Tolerance.calibratedCrossBackend.thresholds.psnrMin = 10;
  const looseRes = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'linux-vulkan-5090',
    works: ['du'],
    baselines: looseTh,
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: make5090Renderer(),
  });
  assert.equal(looseRes.ok, false);
  assert.equal(looseRes.exitCode, 1);

  // 7. 负对照（建议 #3）：5090 同机 2 遍实际 renderer 发生变化时必须红灯
  const swappedGpu = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'linux-vulkan-5090',
    works: ['du'],
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: async ({ workBaseline, pass }) => {
      const rtx = workBaseline.rtx5090Tolerance;
      return {
        hashes: Object.fromEntries(rtx.frames.map((f) => [f.id, f.hash])),
        totalFramesRendered: rtx.frames.length,
        env: pass === 1 ? { ...rtx.env } : { ...rtx.env, renderer: 'ANGLE (Google, Vulkan SwiftShader)' },
      };
    },
  });
  assert.equal(swappedGpu.ok, false);
  assert.equal(swappedGpu.exitCode, 1);
  assert.equal(swappedGpu.published.works[0].sameMachine2xOk, false);
  assert.equal(swappedGpu.published.works[0].envCheck.ok, false);
  assert.ok(swappedGpu.published.works[0].envCheck.actualPass2);
  assert.ok(t);
});

test('rebuild-12 2 小时预算与 alternate-half-nightly 奇偶日确定性轮跑一半策略：覆盖集与次日待跑集互斥互补，超时必红灯', async (t) => {
  const { loadPublishedBaselines, planNightlyWorkSchedule } = await import(pathToFileURL(path.join(HERE, 'published.mjs')).href);
  const baselines = loadPublishedBaselines();

  // 1. 预算内（501.84s <= 7200s）默认全量运行
  const normalPlan = planNightlyWorkSchedule({ baselines, date: '2026-12-02' });
  assert.equal(normalPlan.maxWallSec, 7200);
  assert.equal(normalPlan.splitHalfActive, false);
  assert.deepEqual(normalPlan.selectedWorks, ['beiming-10s', 'chendu', 'du']);
  assert.deepEqual(normalPlan.nextDayWorks, []);

  // 2. 预估超 2 小时（7500s > 7200s）自动触发 alternate-half-nightly，相邻两日互斥且并集覆盖 100%
  const dayA = planNightlyWorkSchedule({ baselines, date: '2026-12-02', estimatedWallSec: 7500 });
  const dayB = planNightlyWorkSchedule({ baselines, date: '2026-12-03', estimatedWallSec: 7500 });
  assert.equal(dayA.splitHalfActive, true);
  assert.equal(dayA.splitHalfReason, 'over-budget-estimate');
  assert.equal(dayB.splitHalfActive, true);
  assert.notEqual(dayA.dayParity, dayB.dayParity);
  assert.deepEqual(dayA.selectedWorks, dayB.nextDayWorks);
  assert.deepEqual(dayA.nextDayWorks, dayB.selectedWorks);
  const union = new Set([...dayA.selectedWorks, ...dayB.selectedWorks]);
  assert.deepEqual([...union].sort(), ['beiming-10s', 'chendu', 'du']);

  // 3. 端到端运行显式 splitHalf=true，验证报告与 Markdown 明示覆盖集与次日待跑集
  const outDir = makeTempDir(t);
  const executed = [];
  const splitReport = await runNightlyRebuild({
    outDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    splitHalf: true,
    backend: 'mac-metal',
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: async ({ workId, workBaseline }) => {
      executed.push(workId);
      return {
        hashes: Object.fromEntries(workBaseline.frames.map((f) => [f.id, f.hash])),
        totalFramesRendered: workBaseline.frames.length,
        env: { ...workBaseline.env },
      };
    },
  });
  assert.equal(splitReport.ok, true, JSON.stringify(splitReport.error));
  assert.deepEqual(executed, dayA.selectedWorks);
  assert.deepEqual(splitReport.budget.selectedWorks, dayA.selectedWorks);
  assert.deepEqual(splitReport.budget.nextDayWorks, dayA.nextDayWorks);
  assert.equal(splitReport.boardControllability.nightlyRebuild.coverage.splitHalfActive, true);
  assert.deepEqual(splitReport.boardControllability.nightlyRebuild.coverage.nextDayWorks, dayA.nextDayWorks);
  const md = fs.readFileSync(path.join(outDir, 'report.md'), 'utf8');
  assert.match(md, /本晚覆盖集/);
  assert.match(md, /次日待跑集/);
  assert.match(md, /alternate-half-nightly/);

  // 4. 负对照：实测耗时超过 maxWallSec -> 红灯 exit 1 并置顶预算告警
  const overrun = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    maxWallSec: 0.005,
    splitHalf: false,
    backend: 'mac-metal',
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: async ({ workBaseline }) => {
      await new Promise((r) => setTimeout(r, 15));
      return {
        hashes: Object.fromEntries(workBaseline.frames.map((f) => [f.id, f.hash])),
        totalFramesRendered: workBaseline.frames.length,
        env: { ...workBaseline.env },
      };
    },
  });
  assert.equal(overrun.ok, false);
  assert.equal(overrun.exitCode, 1);
  assert.equal(overrun.budget.withinBudget, false);
  assert.ok(overrun.alerts.some((a) => a.code === 'nightly.budget-exceeded' || a.code === 'nightly.budget-deadline-exceeded'));
});

test('rebuild-13 5 阶段串行流水线编排与阻断红灯告警：集成测试→小卷→终渲→作品重建→实验室状态汇总', async (t) => {
  const outDir = makeTempDir(t);
  const order = [];
  const okPublished = async ({ workBaseline }) => {
    order.push('published-rebuild');
    return {
      hashes: Object.fromEntries(workBaseline.frames.map((f) => [f.id, f.hash])),
      totalFramesRendered: workBaseline.frames.length,
      env: { ...workBaseline.env },
    };
  };

  // 1. 全 5 阶段串行通过
  const allGreen = await runNightlyRebuild({
    outDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'mac-metal',
    works: ['du'],
    includePublished: true,
    runPipeline: true,
    stageRunners: {
      'integration-tests': async () => { order.push('integration-tests'); return { ok: true, wallMs: 120, summary: '集成测试 120/120 通过' }; },
      'mini-exam': async () => { order.push('mini-exam'); return { ok: true, wallMs: 80, summary: '小卷全部题组通过' }; },
    },
    renderLocked: async (...args) => {
      if (!order.includes('final-render')) order.push('final-render');
      return makeSyntheticRenderer()(...args);
    },
    renderPublishedWork: okPublished,
  });
  assert.equal(allGreen.ok, true, JSON.stringify(allGreen.error));
  assert.equal(allGreen.exitCode, 0);
  assert.deepEqual(order, ['integration-tests', 'mini-exam', 'final-render', 'published-rebuild']);
  assert.deepEqual(allGreen.pipeline.stages.map((s) => s.id), [
    'integration-tests',
    'mini-exam',
    'final-render',
    'published-rebuild',
    'lab-status',
  ]);
  assert.equal(allGreen.pipeline.passedCount, 5);
  assert.equal(allGreen.pipeline.failedCount, 0);

  // 2. 上游小卷阶段阻断红灯 -> 整体必退 exit 1，并在 Markdown 顶部置顶告警
  const redDir = makeTempDir(t);
  const examRed = await runNightlyRebuild({
    outDir: redDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'mac-metal',
    works: ['du'],
    includePublished: true,
    stageResults: {
      'integration-tests': { ok: true, wallMs: 500, summary: '全绿' },
      'mini-exam': { ok: false, wallMs: 320, summary: '小卷负对照 23-1 失守' },
    },
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: async ({ workBaseline }) => ({
      hashes: Object.fromEntries(workBaseline.frames.map((f) => [f.id, f.hash])),
      totalFramesRendered: workBaseline.frames.length,
      env: { ...workBaseline.env },
    }),
  });
  assert.equal(examRed.ok, false);
  assert.equal(examRed.exitCode, 1);
  assert.deepEqual(examRed.pipeline.blockingFailedIds, ['mini-exam']);
  assert.ok(examRed.alerts.some((a) => a.source === 'stage:mini-exam'));
  const redMd = fs.readFileSync(path.join(redDir, 'report.md'), 'utf8');
  assert.ok(redMd.indexOf('> [!CAUTION]') < redMd.indexOf('## 总览'), '阻断告警必须置顶于报告总览之前');
  assert.match(redMd, /小卷负对照 23-1 失守/);
});

test('rebuild-14 看板可控栏端到端接入：--board-out 与 board.mjs build --nightly-report 双向消费且零本机路径泄露', async (t) => {
  const { buildBoard, renderBoardHtml } = await import(pathToFileURL(path.join(REPO, 'beiming', 'bench', 'board.mjs')).href);
  const { buildFilmWall } = await import(pathToFileURL(path.join(REPO, 'beiming', 'bench', 'wall.mjs')).href);
  const outDir = makeTempDir(t);
  const boardOutDir = path.join(outDir, 'board-direct');
  const boardCliDir = path.join(outDir, 'board-cli');
  const nightlyDir = path.join(outDir, 'nightly');

  const report = await runNightlyRebuild({
    outDir: nightlyDir,
    boardOutDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'mac-metal',
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: async ({ workBaseline }) => ({
      hashes: Object.fromEntries(workBaseline.frames.map((f) => [f.id, f.hash])),
      totalFramesRendered: workBaseline.frames.length,
      env: { ...workBaseline.env },
    }),
  });
  assert.equal(report.ok, true, JSON.stringify(report.error));

  // 1. 直接写出的看板目录可读且包含完整可控栏字段
  const directBoard = JSON.parse(fs.readFileSync(path.join(boardOutDir, 'board.json'), 'utf8'));
  const directHtml = fs.readFileSync(path.join(boardOutDir, 'index.html'), 'utf8');
  assert.equal(directBoard.fourIndicators.controllability.nightlyRebuild.ok, true);
  assert.deepEqual(directBoard.fourIndicators.controllability.nightlyRebuild.coverage.coveredWorks, ['beiming-10s', 'chendu', 'du']);
  assert.deepEqual(directBoard.fourIndicators.controllability.rebuild.nightlyLegacy, { passed: 3, total: 3, rate: 1 });
  assert.match(directHtml, /夜间重建总态/);
  assert.match(directHtml, /夜间耗时与预算占比/);
  assert.doesNotMatch(directHtml, /\/Users\/|\/tmp\/|\/var\//);

  // 2. 通过 board.mjs build --nightly-report 直接消费 report.json
  const boardCli = path.join(REPO, 'beiming', 'bench', 'board.mjs');
  const r = spawnSync(
    process.execPath,
    [boardCli, 'build', '--as-of', '2026-12-02', '--out-dir', boardCliDir, '--nightly-report', path.join(nightlyDir, 'report.json')],
    { encoding: 'utf8', timeout: 30_000 },
  );
  assert.equal(r.status, 0, `board.mjs --nightly-report 应成功，实际 ${r.status}: ${r.stderr}`);
  const cliBoard = JSON.parse(fs.readFileSync(path.join(boardCliDir, 'board.json'), 'utf8'));
  assert.equal(cliBoard.fourIndicators.controllability.nightlyRebuild.ok, true);
  assert.equal(cliBoard.fourIndicators.controllability.nightlyRebuild.hashStatus, 'pass');
  assert.deepEqual(cliBoard.fourIndicators.controllability.rebuild.nightlyLegacy, { passed: 3, total: 3, rate: 1 });

  // 3. 兼容 buildBoard + renderBoardHtml + buildFilmWall 消费路径
  const pureBoard = buildBoard({ asOf: '2026-12-02', ...report.boardControllability });
  assert.ok(renderBoardHtml(pureBoard).includes('夜间作品覆盖'));
  const wall = buildFilmWall({ date: '2026-12-02', films: [], scoreboard: pureBoard });
  assert.equal(wall.fourIndicators.controllability.value, 1);
  assert.match(wall.fourIndicators.controllability.display, /旧作品夜间重建 100\.0%/);
});

test('rebuild-15 新命令行参数严格校验：非法日期/预算/后端/冲突开关/未知作品均退出 2 且不覆写已有报告', (t) => {
  const outDir = makeTempDir(t);
  const reportFile = path.join(outDir, 'report.json');
  const sentinel = '{"keep":true}\n';
  fs.writeFileSync(reportFile, sentinel, 'utf8');

  const invalidCases = [
    ['--out', outDir, '--date', '2026-02-30'],
    ['--out', outDir, '--max-wall-sec', '0'],
    ['--out', outDir, '--max-wall-sec', '-10'],
    ['--out', outDir, '--published-mode', 'invalid'],
    ['--out', outDir, '--backend', 'swiftshader'],
    ['--out', outDir, '--split-half', '--no-split-half'],
    ['--out', outDir, '--board-out', '.'],
    ['--out', outDir, '--works', 'no-such-work'],
    ['--out', outDir, '--stage-results', path.join(outDir, 'missing.json')],
  ];
  for (const args of invalidCases) {
    const r = spawnSync(process.execPath, [REBUILD_CLI, ...args, '--json'], { cwd: REPO, encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.status, 2, `rebuild ${args.join(' ')} 应退出 2，实际 ${r.status}\nstderr:${r.stderr}`);
    assert.equal(fs.readFileSync(reportFile, 'utf8'), sentinel, `rebuild ${args.join(' ')} 不得覆写已有 report.json`);
  }

  const parsed = parseRebuildArgs(['--date', '2026-12-02', '--split-half', '--max-wall-sec', '3600', '--backend', 'linux-vulkan-5090', '--works', 'beiming-10s,du', '--published-mode', 'full', '--published-2x', '--run-pipeline']);
  assert.equal(parsed.date, '2026-12-02');
  assert.equal(parsed.splitHalf, true);
  assert.equal(parsed.maxWallSec, 3600);
  assert.equal(parsed.backend, 'linux-vulkan-5090');
  assert.deepEqual(parsed.works, ['beiming-10s', 'du']);
  assert.equal(parsed.publishedMode, 'full');
  assert.equal(parsed.published2x, true);
  assert.equal(parsed.runPipeline, true);
});

test('rebuild-16 真实页面宿主已发布作品夜间重建：本机 Mac 环境匹配基线时端到端实跑 du 与奇偶轮跑并写入看板可控栏', async (t) => {
  const { browserOk } = await import(pathToFileURL(path.join(REPO, 'tests', 'ci', 'browser.mjs')).href);
  const { loadPublishedBaselines } = await import(pathToFileURL(path.join(HERE, 'published.mjs')).href);
  const baselines = loadPublishedBaselines();
  const wantEnv = baselines.works.du.env;
  if (!browserOk || process.platform !== wantEnv.platform || process.arch !== wantEnv.arch) {
    t.skip('当前环境与 Mac 基线平台不一致或无无头浏览器，跳过真机已发布作品实渲测试');
    return;
  }

  const outDir = makeTempDir(t);
  const boardDir = path.join(outDir, 'board');
  const r = spawnSync(
    process.execPath,
    [REBUILD_CLI, '--frames', '3', '--works', 'du', '--date', '2026-12-02', '--out', path.join(outDir, 'nightly'), '--board-out', boardDir, '--json'],
    { cwd: REPO, encoding: 'utf8', timeout: 120_000 },
  );
  assert.equal(r.status, 0, `真实 Mac 夜间重建应通过，实际 ${r.status}\nstderr:${r.stderr}`);
  const parsed = JSON.parse(r.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.published.works[0].workId, 'du');
  assert.equal(parsed.published.works[0].ok, true);
  assert.equal(parsed.published.works[0].matchedKeyframes, 3);
  assert.ok(fs.existsSync(path.join(outDir, 'nightly', 'report.md')));
  assert.ok(fs.existsSync(path.join(boardDir, 'board.json')));
  const board = JSON.parse(fs.readFileSync(path.join(boardDir, 'board.json'), 'utf8'));
  assert.equal(board.fourIndicators.controllability.nightlyRebuild.ok, true);
});

test('rebuild-17 串行阶段硬门回归：禁外部覆盖 blocking、禁重复阶段 ID、完整模式拒缺项/跳过、旧入口标 legacy-probe、浏览器失败保留已完成阶段', async () => {
  const okPublished = async ({ workBaseline }) => ({
    hashes: Object.fromEntries(workBaseline.frames.map((f) => [f.id, f.hash])),
    totalFramesRendered: workBaseline.frames.length,
    env: { ...workBaseline.env },
  });

  // 1. 外部 stageResults 企图把失败阶段改成 blocking: false -> 直接 exit 2 拒收
  const overrideRes = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'mac-metal',
    works: ['du'],
    includePublished: true,
    stageResults: [
      { id: 'integration-tests', ok: true, summary: 'ok' },
      { id: 'mini-exam', ok: false, blocking: false, summary: '企图降级为非阻断' },
    ],
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: okPublished,
  });
  assert.equal(overrideRes.ok, false);
  assert.equal(overrideRes.exitCode, 2);
  assert.equal(overrideRes.error?.code, 'usage.stage-blocking-override');

  // 2. 重复阶段 ID（前 fail 后 pass） -> 直接 exit 2 拒收
  const dupRes = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'mac-metal',
    works: ['du'],
    includePublished: true,
    stageResults: [
      { id: 'integration-tests', ok: true },
      { id: 'mini-exam', ok: false },
      { id: 'mini-exam', ok: true },
    ],
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: okPublished,
  });
  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.exitCode, 2);
  assert.equal(dupRes.error?.code, 'usage.duplicate-stage-id');

  // 3. 完整流水线模式下缺阶段或 skipped 阶段 -> 必红灯 exit 1
  const missingStage = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'mac-metal',
    works: ['du'],
    includePublished: true,
    stageResults: [{ id: 'integration-tests', ok: true, summary: '通过' }],
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: okPublished,
  });
  assert.equal(missingStage.mode, 'full-pipeline');
  assert.equal(missingStage.ok, false);
  assert.equal(missingStage.exitCode, 1);
  assert.ok(missingStage.pipeline.blockingFailedIds.includes('mini-exam'));

  const skippedStage = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'mac-metal',
    works: ['du'],
    includePublished: true,
    stageResults: [
      { id: 'integration-tests', ok: true },
      { id: 'mini-exam', status: 'skipped', summary: '被跳过' },
    ],
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: okPublished,
  });
  assert.equal(skippedStage.ok, false);
  assert.equal(skippedStage.exitCode, 1);
  assert.ok(skippedStage.pipeline.blockingFailedIds.includes('mini-exam'));

  // 4. 区分纯探针旧入口（legacy-probe）与显式已发布作品模式（published-rebuild）
  const pureProbeRun = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    renderLocked: makeSyntheticRenderer(),
  });
  assert.equal(pureProbeRun.ok, true);
  assert.equal(pureProbeRun.mode, 'legacy-probe');
  assert.equal(pureProbeRun.published, null);

  const pubRun = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'mac-metal',
    works: ['du'],
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: okPublished,
  });
  assert.equal(pubRun.ok, true);
  assert.equal(pubRun.mode, 'published-rebuild');
  assert.equal(pubRun.published.counts.registeredTotal, 3, '--works 子集不得缩小已登记作品总数');
  assert.equal(pubRun.published.schedule.coverageMode, 'subset');

  // 5. 建议 #2：浏览器启动失败退出 3 时保留已完成阶段的真实 pass 状态，仅标红出错阶段
  const browserFailMid = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'mac-metal',
    works: ['du'],
    includePublished: true,
    runPipeline: true,
    stageRunners: {
      'integration-tests': async () => ({ ok: true, wallMs: 10, summary: '已通过' }),
      'mini-exam': async () => ({ ok: true, wallMs: 10, summary: '已通过' }),
    },
    browserOk: true,
    startSource: async () => {
      throw new Error("browserType.launch: Executable doesn't exist");
    },
  });
  assert.equal(browserFailMid.exitCode, 3);
  const byId = Object.fromEntries(browserFailMid.pipeline.stages.map((s) => [s.id, s]));
  assert.equal(byId['integration-tests'].status, 'pass');
  assert.equal(byId['mini-exam'].status, 'pass');
  assert.equal(byId['final-render'].status, 'error');
});

test('rebuild-18 真截止时间提前中止落盘红灯 + 次日调度读取上次实测超限自动切轮跑一半', async (t) => {
  const outDir = makeTempDir(t);
  const renderedWorks = [];
  // 1. 设极短预算 0.08s，每部作品睡 50ms -> 在跑完第 1~2 部前触达 deadlineMs 立即中止并写出红灯报告
  const aborted = await runNightlyRebuild({
    outDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    maxWallSec: 0.08,
    splitHalf: false,
    backend: 'mac-metal',
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: async ({ workId, workBaseline, signal }) => {
      renderedWorks.push(workId);
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 55);
        const onAbort = () => {
          clearTimeout(timer);
          reject(Object.assign(new Error('aborted'), { isDeadlineError: true, code: 'nightly.budget-deadline-exceeded' }));
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });
      });
      return {
        hashes: Object.fromEntries(workBaseline.frames.map((f) => [f.id, f.hash])),
        totalFramesRendered: workBaseline.frames.length,
        env: { ...workBaseline.env },
      };
    },
  });
  assert.equal(aborted.ok, false);
  assert.equal(aborted.exitCode, 1);
  assert.equal(aborted.budget.withinBudget, false);
  assert.ok(renderedWorks.length < 3, `触达截止时间后应提前中止，实际跑了 ${renderedWorks.length} 部`);
  assert.ok(fs.existsSync(path.join(outDir, 'report.json')));
  assert.ok(fs.existsSync(path.join(outDir, 'report.md')));

  // 2. 次日调度读取上次超限报告（--prev-report 或 outDir 既有 report.json），即使未传 --split-half 也自动切入 alternate-half-nightly
  const prevOverrunFile = path.join(outDir, 'prev-overrun.json');
  fs.writeFileSync(prevOverrunFile, JSON.stringify({
    format: NIGHTLY_REBUILD_FORMAT,
    ok: false,
    wallMs: 7500_000,
    budget: { maxWallSec: 7200, actualWallSec: 7500, withinBudget: false },
  }, null, 2));

  const nextDayWorks = [];
  const nextDay = await runNightlyRebuild({
    outDir: null,
    frames: 3,
    size: [16, 9],
    date: '2026-12-03',
    prevReportFile: prevOverrunFile,
    backend: 'mac-metal',
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: async ({ workId, workBaseline }) => {
      nextDayWorks.push(workId);
      return {
        hashes: Object.fromEntries(workBaseline.frames.map((f) => [f.id, f.hash])),
        totalFramesRendered: workBaseline.frames.length,
        env: { ...workBaseline.env },
      };
    },
  });
  assert.equal(nextDay.ok, true, JSON.stringify(nextDay.error));
  assert.equal(nextDay.budget.splitHalfActive, true);
  assert.equal(nextDay.budget.splitHalfReason, 'previous-run-over-budget');
  assert.equal(nextDay.budget.previousActualWallSec, 7500);
  assert.ok(nextDayWorks.length < 3 && nextDay.budget.nextDayWorks.length > 0);
});

test('rebuild-19 --board-out 无损合并同日完整看板并拒覆跨日完整看板 + 报告全量路径脱敏 + --out 保留空格', async (t) => {
  const { buildBoard, renderBoardHtml } = await import(pathToFileURL(path.join(REPO, 'beiming', 'bench', 'board.mjs')).href);
  const dir = makeTempDir(t);
  const fullBoardDir = path.join(dir, 'full-board');
  fs.mkdirSync(fullBoardDir, { recursive: true });

  const fullBoard = buildBoard({
    asOf: '2026-12-02',
    questions: [{ id: '1-1', level: 1, title: '测试题', needs: [] }],
    results: [{ format: 'bench-result/0.1', questionId: '1-1', level: 1, source: 'three', model: 'm', status: 'pass', score: 0.9 }],
    cards: [{ id: 'c.test', category: 'time', livesIn: ['data'], status: 'verified', exams: ['1-1'] }],
    history: [{ asOf: '2026-12-01', scoredCells: 1, overallMean: 0.8 }],
  });
  const origHistory = `${JSON.stringify(fullBoard.history, null, 2)}\n`;
  fs.writeFileSync(path.join(fullBoardDir, 'board.json'), `${JSON.stringify(fullBoard, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(fullBoardDir, 'history.json'), origHistory, 'utf8');
  fs.writeFileSync(path.join(fullBoardDir, 'index.html'), renderBoardHtml(fullBoard), 'utf8');

  const okPublished = async ({ workBaseline }) => ({
    hashes: Object.fromEntries(workBaseline.frames.map((f) => [f.id, f.hash])),
    totalFramesRendered: workBaseline.frames.length,
    env: { ...workBaseline.env },
  });

  // 1. 同日完整看板：无损原地合并，保留原有考题矩阵、卡与 history.json，同时写入 nightlyRebuild
  const sameDay = await runNightlyRebuild({
    outDir: path.join(dir, 'nightly-same'),
    boardOutDir: fullBoardDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'mac-metal',
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: okPublished,
  });
  assert.equal(sameDay.ok, true, JSON.stringify(sameDay.error));
  assert.equal(sameDay.boardPublish.mode, 'in-place-merge');
  const merged = JSON.parse(fs.readFileSync(path.join(fullBoardDir, 'board.json'), 'utf8'));
  assert.equal(merged.matrix.rows.length, 1, '不得抹掉原看板考题矩阵');
  assert.equal(merged.matrix.overallMean, 0.9, '不得抹掉原看板成绩');
  assert.equal(merged.integrationProgress.cards.total, 1, '不得抹掉原看板卡数据');
  assert.equal(merged.fourIndicators.controllability.nightlyRebuild.ok, true);
  assert.equal(fs.readFileSync(path.join(fullBoardDir, 'history.json'), 'utf8'), origHistory, '同日合并不得覆写已有 history.json');

  // 2. 跨日完整看板：明确拒绝覆盖并保持原看板完好
  const beforeCrossBoard = fs.readFileSync(path.join(fullBoardDir, 'board.json'), 'utf8');
  const crossDay = await runNightlyRebuild({
    outDir: path.join(dir, 'nightly-cross'),
    boardOutDir: fullBoardDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-03',
    backend: 'mac-metal',
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: okPublished,
  });
  assert.equal(crossDay.ok, false);
  assert.equal(crossDay.exitCode, 1);
  assert.equal(crossDay.error?.code, 'nightly.board-overwrite-refused');
  assert.equal(fs.readFileSync(path.join(fullBoardDir, 'board.json'), 'utf8'), beforeCrossBoard, '拒覆后原 board.json 必须原封不动');

  // 3. 阻断 #7：上游阶段摘要中含 POSIX 绝对路径与 Windows 盘符路径，JSON 与 Markdown 报告必须全部脱敏
  const redactDir = path.join(dir, 'nightly-redact');
  const sampleSrvPath = ['', 'srv', 'runner', 'work', 'test.log'].join('/');
  const sampleHomePath = ['', 'home', 'builder', 'a.txt'].join('/');
  const sampleWinPath = ['C:', 'work', 'exam', 'case.json'].join('\\');
  const redacted = await runNightlyRebuild({
    outDir: redactDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'mac-metal',
    includePublished: true,
    stageResults: [
      { id: 'integration-tests', ok: true, summary: `日志在 ${sampleSrvPath} 与 ${sampleHomePath}` },
      { id: 'mini-exam', ok: false, summary: `失败于 ${sampleWinPath}` },
    ],
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: okPublished,
  });
  assert.equal(redacted.ok, false);
  const rawReportJson = fs.readFileSync(path.join(redactDir, 'report.json'), 'utf8');
  const rawReportMd = fs.readFileSync(path.join(redactDir, 'report.md'), 'utf8');
  for (const leak of [sampleSrvPath, sampleHomePath, sampleWinPath, sampleWinPath.replace(/\\/g, '\\\\')]) {
    assert.equal(rawReportJson.includes(leak), false, `report.json 不得泄露路径 ${leak}`);
    assert.equal(rawReportMd.includes(leak), false, `report.md 不得泄露路径 ${leak}`);
  }
  assert.match(rawReportMd, /<路径已隐去>/);

  // 4. 建议 #1：--out 保留首尾空格原字符串解析
  const spaced = parseRebuildArgs(['--out', '  out-with-space  ']);
  assert.equal(spaced.outDir, path.resolve('  out-with-space  '));
});

test('rebuild-20 R2 回归：键控 stageResults 禁强转布尔、重复 JSON 键拦截、run-tests 跳过域判红、探针宿主中止信号贯通', async (t) => {
  const { evaluateIntegrationTestJson, parseStageResultsJson } = await import(pathToFileURL(REBUILD_CLI).href);
  const dir = makeTempDir(t);
  const okPublished = async ({ workBaseline }) => ({
    hashes: Object.fromEntries(workBaseline.frames.map((f) => [f.id, f.hash])),
    totalFramesRendered: workBaseline.frames.length,
    env: { ...workBaseline.env },
  });

  // 1. 按 ID 索引传入字符串 "fail" 或 "skipped" 绝不得 Boolean("fail")===true 放行
  for (const badVal of ['fail', 'skipped', 1, null]) {
    const res = await runNightlyRebuild({
      outDir: null,
      frames: 3,
      size: [16, 9],
      date: '2026-12-02',
      backend: 'mac-metal',
      works: ['du'],
      includePublished: true,
      stageResults: { 'integration-tests': true, 'mini-exam': badVal },
      renderLocked: makeSyntheticRenderer(),
      renderPublishedWork: okPublished,
    });
    assert.equal(res.ok, false);
    assert.equal(res.exitCode, 2, `stageResults 字符串/非布尔值 ${String(badVal)} 必须 exit 2 拒收`);
  }

  // 2. 同一 JSON 对象内重复阶段键必须在 JSON.parse 前被拦（直接 exit 2）
  const dupJsonText = '{"integration-tests":{"ok":true},"mini-exam":{"ok":false},"mini-exam":{"ok":true}}';
  assert.throws(() => parseStageResultsJson(dupJsonText), /重复键/);
  const dupFile = path.join(dir, 'dup-stages.json');
  fs.writeFileSync(dupFile, dupJsonText, 'utf8');
  const dupCli = spawnSync(
    process.execPath,
    [REBUILD_CLI, '--out', path.join(dir, 'out-dup'), '--stage-results', dupFile, '--json'],
    { cwd: REPO, encoding: 'utf8', timeout: 30_000 },
  );
  assert.equal(dupCli.status, 2, `重复键 --stage-results 应退出 2，实际 ${dupCli.status}`);
  assert.equal(JSON.parse(dupCli.stdout).error?.code, 'usage.duplicate-stage-key');

  // 3. tools/run-tests.mjs --json 存在 skip 域时即使退出码 0 也必须判红
  const skippedSuitesJson = JSON.stringify({
    summary: { suites: 2, ran: 1, skippedSuites: 1, pass: 10, fail: 0 },
    suites: [
      { id: 'ci', domain: 'ci', status: 'pass', counts: { pass: 10, fail: 0 } },
      { id: 'render', domain: 'render', status: 'skip', skipReason: '缺少无头浏览器' },
    ],
  });
  const skipVerdict = evaluateIntegrationTestJson(skippedSuitesJson, 0);
  assert.equal(skipVerdict.ok, false);
  assert.equal(skipVerdict.code, 'stage.integration-tests.skipped-suites');

  const allPassJson = JSON.stringify({
    summary: { suites: 2, ran: 2, skippedSuites: 0, pass: 25, fail: 0 },
    suites: [
      { id: 'ci', domain: 'ci', status: 'pass', counts: { pass: 10, fail: 0 } },
      { id: 'env', domain: 'env', status: 'pass', counts: { pass: 15, fail: 0 } },
    ],
  });
  assert.equal(evaluateIntegrationTestJson(allPassJson, 0).ok, true);

  // 4. 探针宿主卡死（startSource / session.render 长期挂起）时，AbortSignal/deadlineMs 主动中止并调用 close/stop
  let stoppedOnAbort = false;
  let closedOnAbort = false;
  let cancelHungRender = null;
  t.after(() => cancelHungRender?.());
  const hungRender = await runNightlyRebuild({
    outDir: path.join(dir, 'hung-probe'),
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    maxWallSec: 0.12,
    includePublished: false,
    writeMarkdown: true,
    writeBoardExtra: true,
    browserOk: true,
    startSource: async ({ signal } = {}) => ({
      open: async () => ({
        render: () => new Promise((_, reject) => {
          const timer = setTimeout(() => reject(new Error('mock-timeout')), 10_000);
          const abort = () => {
            clearTimeout(timer);
            reject(new Error('mock-aborted'));
          };
          cancelHungRender = abort;
          if (signal?.aborted) abort();
          else signal?.addEventListener('abort', abort, { once: true });
        }),
        close: async () => {
          closedOnAbort = true;
          cancelHungRender?.();
        },
      }),
      stop: async () => {
        stoppedOnAbort = true;
        cancelHungRender?.();
      },
    }),
  });
  assert.equal(hungRender.ok, false);
  assert.equal(hungRender.exitCode, 1);
  assert.equal(hungRender.error?.code, 'nightly.budget-deadline-exceeded');
  assert.equal(hungRender.budget.deadlineExceeded, true);
  assert.equal(closedOnAbort || stoppedOnAbort, true, '触发截止时间时应主动关闭卡住的宿主/会话');
});

test('rebuild-21 R2 回归：packParity 看板防覆盖、发布失败顶层与摘要统一、提前截止红灯进看板/成片墙、--works 子集与全边界路径脱敏', async (t) => {
  const { buildBoard, renderBoardHtml } = await import(pathToFileURL(path.join(REPO, 'beiming', 'bench', 'board.mjs')).href);
  const { buildFilmWall } = await import(pathToFileURL(path.join(REPO, 'beiming', 'bench', 'wall.mjs')).href);
  const dir = makeTempDir(t);
  const okPublished = async ({ workBaseline }) => ({
    hashes: Object.fromEntries(workBaseline.frames.map((f) => [f.id, f.hash])),
    totalFramesRendered: workBaseline.frames.length,
    env: { ...workBaseline.env },
  });

  // 1. 仅含 packParity 数据的普通看板（无 standaloneNightlyBoard: true）：同日无损保留 packParity 与 history.json，跨日拒覆且双份摘要统一为红
  const packBoardDir = path.join(dir, 'pack-board');
  fs.mkdirSync(packBoardDir, { recursive: true });
  const packBoard = buildBoard({ asOf: '2026-12-02', packParity: { verifiedPacks: 2, ablatedSwitches: 15 } });
  const origPackHist = `${JSON.stringify(packBoard.history, null, 2)}\n`;
  fs.writeFileSync(path.join(packBoardDir, 'board.json'), `${JSON.stringify(packBoard, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(packBoardDir, 'history.json'), origPackHist, 'utf8');
  fs.writeFileSync(path.join(packBoardDir, 'index.html'), renderBoardHtml(packBoard), 'utf8');

  const sameDayPack = await runNightlyRebuild({
    outDir: path.join(dir, 'nightly-pack-same'),
    boardOutDir: packBoardDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'mac-metal',
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: okPublished,
  });
  assert.equal(sameDayPack.ok, true, JSON.stringify(sameDayPack.error));
  assert.equal(sameDayPack.boardPublish.mode, 'in-place-merge');
  const mergedPack = JSON.parse(fs.readFileSync(path.join(packBoardDir, 'board.json'), 'utf8'));
  assert.equal(mergedPack.integrationProgress.packParity.verifiedPacks, 2, '不得覆毁 packParity.verifiedPacks');
  assert.equal(mergedPack.integrationProgress.packParity.ablatedSwitches, 15, '不得覆毁 packParity.ablatedSwitches');
  assert.equal(fs.readFileSync(path.join(packBoardDir, 'history.json'), 'utf8'), origPackHist, '同日合并不得覆写 history.json');

  // 跨日拒覆 -> 顶层 ok=false 且嵌入 boardControllability 与独立 board-controllability.json 同步为 ok=false
  const crossNightlyDir = path.join(dir, 'nightly-pack-cross');
  const crossDayPack = await runNightlyRebuild({
    outDir: crossNightlyDir,
    boardOutDir: packBoardDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-03',
    backend: 'mac-metal',
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: okPublished,
  });
  assert.equal(crossDayPack.ok, false);
  assert.equal(crossDayPack.exitCode, 1);
  assert.equal(crossDayPack.boardControllability.nightlyRebuild.ok, false, '发布失败时嵌入摘要必须与顶层同为红');
  const standaloneSummary = JSON.parse(fs.readFileSync(path.join(crossNightlyDir, 'board-controllability.json'), 'utf8'));
  assert.equal(standaloneSummary.nightlyRebuild.ok, false, '发布失败时独立摘要必须与顶层同为红');
  // 并且 board.mjs --nightly-report 能无阻滞导入这份统一红灯报告
  const boardCli = path.join(REPO, 'beiming', 'bench', 'board.mjs');
  const rRedImport = spawnSync(
    process.execPath,
    [boardCli, 'build', '--as-of', '2026-12-03', '--out-dir', path.join(dir, 'board-from-red'), '--nightly-report', path.join(crossNightlyDir, 'report.json')],
    { encoding: 'utf8', timeout: 30_000 },
  );
  assert.equal(rRedImport.status, 0, `统一红灯报告应能导入看板，实际 ${rRedImport.status}: ${rRedImport.stderr}`);

  // 2. 提前截止触发红灯（deadlineTriggered=true, withinBudget=false, 实测耗时仍小于名义上限）必须能进入看板与成片墙
  const earlyDeadlineDir = path.join(dir, 'nightly-early-deadline');
  const earlyRes = await runNightlyRebuild({
    outDir: earlyDeadlineDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    maxWallSec: 0.08,
    splitHalf: false,
    backend: 'mac-metal',
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: async ({ workBaseline, signal }) => {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 95);
        const onAbort = () => {
          clearTimeout(timer);
          reject(Object.assign(new Error('aborted'), { isDeadlineError: true, code: 'nightly.budget-deadline-exceeded' }));
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });
      });
      return {
        hashes: Object.fromEntries(workBaseline.frames.map((f) => [f.id, f.hash])),
        totalFramesRendered: workBaseline.frames.length,
        env: { ...workBaseline.env },
      };
    },
  });
  assert.equal(earlyRes.ok, false);
  assert.equal(earlyRes.boardControllability.nightlyRebuild.deadlineTriggered, true);
  assert.equal(earlyRes.boardControllability.nightlyRebuild.withinBudget, false);
  // 构造一个实测 wallMs < budgetMaxWallSec*1000 但 deadlineTriggered=true 的典型提前截止快照，确认 board 与 wall 均正常接收
  const earlyBoardPayload = {
    ...earlyRes.boardControllability.nightlyRebuild,
    wallMs: 60,
    budgetMaxWallSec: 1,
    budgetUtilizationRatio: 0.06,
    withinBudget: false,
    deadlineTriggered: true,
    ok: false,
  };
  const earlyBoard = buildBoard({ asOf: '2026-12-02', nightlyRebuild: earlyBoardPayload });
  assert.match(renderBoardHtml(earlyBoard), /红灯（触发截止时间）/);
  const earlyWall = buildFilmWall({ date: '2026-12-02', films: [], scoreboard: earlyBoard });
  assert.match(earlyWall.fourIndicators.controllability.display, /红灯（触发截止时间）/);
  assert.ok(earlyWall.fourIndicators.controllability.value < 1);

  // 3. 递归输出边界脱敏：/data/... 与 /opt/... 在阶段摘要与作品浏览器报错中均被脱敏，JSON/Markdown 均零泄露
  const leakDir = path.join(dir, 'nightly-boundary-redact');
  const dataPath = ['', 'data', 'builds', 'runner.log'].join('/');
  const optPath = ['', 'opt', 'chrome', 'headless-shell'].join('/');
  const leakRes = await runNightlyRebuild({
    outDir: leakDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-02',
    backend: 'mac-metal',
    works: ['du'],
    includePublished: true,
    stageResults: [
      { id: 'integration-tests', ok: true, summary: `产物在 ${dataPath}` },
      { id: 'mini-exam', ok: true, summary: '通过' },
    ],
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: async () => {
      throw new Error(`browserType.launch: Executable doesn't exist at ${optPath}`);
    },
  });
  assert.equal(leakRes.exitCode, 3);
  const rawJson = fs.readFileSync(path.join(leakDir, 'report.json'), 'utf8');
  const rawMd = fs.readFileSync(path.join(leakDir, 'report.md'), 'utf8');
  assert.equal(rawJson.includes(dataPath), false, 'report.json 不得泄露 /data/... 路径');
  assert.equal(rawJson.includes(optPath), false, 'report.json 作品错误明细不得泄露 /opt/... 路径');
  assert.equal(rawMd.includes(dataPath), false, 'report.md 不得泄露 /data/... 路径');
  assert.equal(rawMd.includes(optPath), false, 'report.md 不得泄露 /opt/... 路径');
});

test('同日夜跑 --board-out 合并含硬表面接管面板的看板：无记录拒收，传可信记录与双钉值无损更新', async (t) => {
  const { createHash } = await import('node:crypto');
  const { evaluateTakeoverGate, toPublicTakeoverSummary } = await import(
    pathToFileURL(path.join(REPO, 'beiming/bench/takeover.mjs')).href
  );
  const dir = makeTempDir(t);

  const canon = (v) => (Array.isArray(v)
    ? `[${v.map(canon).join(',')}]`
    : (v === null || typeof v !== 'object'
        ? JSON.stringify(v)
        : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`));
  const sha = (v) => `sha256:${createHash('sha256').update(canon(v)).digest('hex')}`;
  const hA = `sha256:${'a'.repeat(64)}`;
  const hB = `sha256:${'b'.repeat(64)}`;
  const commit = 'acde123';
  const prereg = {
    preregCommit: 'a0fac13',
    preregCommittedAt: '2024-01-01T01:00:00Z',
    pairManifestDigest: hB,
    preregisteredAt: '2024-01-01T09:00:00+08:00',
    effectiveSampleSize: 30,
    kCritFailAtOrAbove: 20,
    negativeCalibrationTotal: 2,
    dynamicClipsCount: 3,
  };
  const chNames = ['color', 'diffuseDirect', 'diffuseIndirect', 'glossyDirect', 'glossyIndirect',
    'transmissionDirect', 'transmissionIndirect', 'emission', 'environment', 'lightgroup:key', 'lightgroup:fill', 'lightgroup:rim'];
  const refProfile = () => ({
    hdrFlipRatio: 1.25,
    energyRatioMin: 0.95,
    energyRatioMax: 1.05,
    lumaP01Diff: 0.01,
    lumaP50Diff: 0.01,
    lumaP99Diff: 0.01,
    channelsChecked: chNames.length,
    failedChannels: 0,
    blackChannelMismatches: 0,
    channels: chNames.map((name) => (name === 'emission'
      ? { name, refBlack: true, coreBlack: true, energyRatio: null, hdrFlipRatio: null }
      : (name === 'color'
          ? { name, refBlack: false, coreBlack: false, energyRatio: 1, floorMean: 0.04, hdrFlipValue: 0.045, hdrFlipRatio: 1.125 }
          : { name, refBlack: false, coreBlack: false, energyRatio: 1, hdrFlipRatio: 1.2 }))),
  });
  const packSpec = { requiredScenes: ['scene-a', 'scene-b'], minFramesPerScene: 2 };
  const hiddenSpec = {
    scenes: ['hidden-1', 'hidden-2', 'hidden-3'].map((sceneId) => ({ sceneId, lightgroups: ['key', 'fill', 'rim'] })),
  };
  const runBase = {
    sceneId: 'hard-surface-heavy', frame: 70, width: 1920, height: 1080, spp: 256,
    platform: 'linux', backend: 'vulkan', device: 'RTX 5090', hash: hA, steadySecPerFrame: 1.2, packSecPerFrame: 2.0, coreCommit: commit,
  };
  const record = evaluateTakeoverGate({
    decidedAt: '2028-02-01T12:00:00Z',
    coreCommit: commit,
    blindPrereg: prereg,
    expectedPreregDigest: sha(prereg),
    packParitySpec: packSpec,
    expectedPackParitySpecDigest: sha(packSpec),
    hiddenSpec,
    expectedHiddenSpecDigest: sha(hiddenSpec),
    blind: { ...prereg, preregDigest: sha(prereg), firstViewedAt: '2024-01-02T00:00:00Z', correctCount: 16, negativeCalibrationCaught: 2, dynamicClipsPassed: true },
    speed: {
      width: 1920, height: 1080, spp: 256, steadySecPerFrame: 1.2, packSecPerFrame: 2.0, twoRunBitExact: true, run1Hash: hA, run2Hash: hA,
      run1: { ...runBase, runId: 'r1', statsDigest: hA, startedAt: '2024-01-01T00:00:00Z', finishedAt: '2024-01-01T00:00:10Z' },
      run2: { ...runBase, runId: 'r2', statsDigest: hB, startedAt: '2024-01-01T00:00:10Z', finishedAt: '2024-01-01T00:00:20Z' },
    },
    packParity: {
      coreCommit: commit,
      scenes: [
        { id: 'scene-a', frameCount: 2, mismatchCount: 0, enginePackHash: hA, referencePackHash: hB, maxChannelDiff: 0.0002 },
        { id: 'scene-b', frameCount: 2, mismatchCount: 0, enginePackHash: `sha256:${'c'.repeat(64)}`, referencePackHash: `sha256:${'d'.repeat(64)}`, maxChannelDiff: 0.0003 },
      ],
    },
    hiddenLevel5: {
      coreCommit: commit,
      scenes: ['hidden-1', 'hidden-2', 'hidden-3'].map((sceneId) => ({
        sceneId, physical: refProfile(), production: refProfile(), renderNegativeCaught: true, lightNegativeCaught: true,
      })),
    },
  });
  const recFile = path.join(dir, 'takeover.json');
  fs.writeFileSync(recFile, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  const boardDir = path.join(dir, 'board');
  const boardCli = path.join(REPO, 'beiming/bench/board.mjs');
  const rBuild = spawnSync(process.execPath, [
    boardCli, 'build', '--as-of', '2028-02-01', '--out-dir', boardDir, '--takeover-record', recFile,
    '--takeover-expected-digest', record.recordDigest, '--takeover-expected-commit', record.coreCommit,
  ], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(rBuild.status, 0, rBuild.stderr);
  const origBoardRaw = fs.readFileSync(path.join(boardDir, 'board.json'), 'utf8');

  const mockPublishedWork = async ({ workBaseline }) => ({
    hashes: Object.fromEntries(workBaseline.frames.map((f) => [f.id, f.hash])),
    totalFramesRendered: workBaseline.frames.length,
    env: { ...workBaseline.env },
  });

  // 1) 同日夜跑未传接管记录 -> exit 2 拒收，原看板保留
  const noRec = await runNightlyRebuild({
    outDir: path.join(dir, 'nightly-no-rec'),
    boardOutDir: boardDir,
    frames: 3,
    size: [16, 9],
    date: '2028-02-01',
    backend: 'mac-metal',
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: mockPublishedWork,
  });
  assert.equal(noRec.exitCode, 2);
  assert.equal(fs.readFileSync(path.join(boardDir, 'board.json'), 'utf8'), origBoardRaw);

  // 2) 同日夜跑传入可信记录与双钉值 -> 原地更新可控栏且无损保留接管面板
  const withRec = await runNightlyRebuild({
    outDir: path.join(dir, 'nightly-with-rec'),
    boardOutDir: boardDir,
    frames: 3,
    size: [16, 9],
    date: '2028-02-01',
    backend: 'mac-metal',
    includePublished: true,
    takeoverRecord: record,
    takeoverExpectedDigest: record.recordDigest,
    takeoverExpectedCommit: record.coreCommit,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: mockPublishedWork,
  });
  assert.equal(withRec.ok, true, JSON.stringify(withRec.error));
  assert.equal(withRec.boardPublish.mode, 'in-place-merge');
  const expectedSummary = toPublicTakeoverSummary(record, {
    asOf: '2028-02-01',
    expectedDigest: record.recordDigest,
    expectedCommit: record.coreCommit,
  });
  const afterBoard = JSON.parse(fs.readFileSync(path.join(boardDir, 'board.json'), 'utf8'));
  assert.deepEqual(afterBoard.hardSurfaceTakeover, expectedSummary);
  assert.equal(afterBoard.fourIndicators.controllability.nightlyRebuild.ok, true);
  assert.match(fs.readFileSync(path.join(boardDir, 'index.html'), 'utf8'), /已过门（默认走 core）/);

  // 3) --takeover-record 与 --out/report.json、--out/controllability.jsonl.lock、--board-out/history.json.lock、硬链接及锁软链碰撞时，早于浏览器预检（browserOk: false，无注入渲染器）即退出 2 且逐字节保留原记录
  const origRecBytes = fs.readFileSync(recFile, 'utf8');
  for (const [label, makeTarget] of [
    ['out-report', (base) => { const o = path.join(base, 'out'); fs.mkdirSync(o, { recursive: true }); const p = path.join(o, 'report.json'); fs.writeFileSync(p, origRecBytes, 'utf8'); return { outDir: o, boardOutDir: boardDir, recPath: p }; }],
    ['out-lock', (base) => { const o = path.join(base, 'out'); fs.mkdirSync(o, { recursive: true }); const p = path.join(o, 'controllability.jsonl.lock'); fs.writeFileSync(p, origRecBytes, 'utf8'); fs.utimesSync(p, new Date(0), new Date(0)); return { outDir: o, boardOutDir: boardDir, recPath: p }; }],
    ['board-lock', (base) => { const o = path.join(base, 'out'); const b = path.join(base, 'board'); fs.mkdirSync(o, { recursive: true }); fs.mkdirSync(b, { recursive: true }); const p = path.join(b, 'history.json.lock'); fs.writeFileSync(p, origRecBytes, 'utf8'); return { outDir: o, boardOutDir: b, recPath: p }; }],
    ['out-hardlink', (base) => { const o = path.join(base, 'out'); fs.mkdirSync(o, { recursive: true }); const p = path.join(base, 'src-takeover.json'); fs.writeFileSync(p, origRecBytes, 'utf8'); fs.linkSync(p, path.join(o, 'report.json')); return { outDir: o, boardOutDir: boardDir, recPath: p }; }],
    ['board-lock-symlink', (base) => { const o = path.join(base, 'out'); const b = path.join(base, 'board'); fs.mkdirSync(o, { recursive: true }); fs.mkdirSync(b, { recursive: true }); const p = path.join(base, 'src-takeover.json'); fs.writeFileSync(p, origRecBytes, 'utf8'); fs.symlinkSync(p, path.join(b, 'history.json.lock')); return { outDir: o, boardOutDir: b, recPath: p }; }],
  ]) {
    const cDir = path.join(dir, `collision-${label}`);
    fs.mkdirSync(cDir, { recursive: true });
    const { outDir: cOut, boardOutDir: cBoard, recPath } = makeTarget(cDir);
    const st = fs.statSync(recPath);
    const cRes = await runNightlyRebuild({
      outDir: cOut,
      boardOutDir: cBoard,
      frames: 3,
      size: [16, 9],
      date: '2028-02-01',
      backend: 'mac-metal',
      includePublished: true,
      browserOk: false,
      takeoverRecord: record,
      takeoverRecordMeta: { realPath: fs.realpathSync(recPath), dev: st.dev, ino: st.ino },
      takeoverExpectedDigest: record.recordDigest,
      takeoverExpectedCommit: record.coreCommit,
    });
    assert.equal(cRes.exitCode, 2, `${label} 碰撞应退出 2（不走到 exit 3 浏览器失败）`);
    assert.equal(cRes.error.code, 'usage.invalid-takeover-record');
    assert.equal(fs.readFileSync(recPath, 'utf8'), origRecBytes, `${label} 原始接管记录必须逐字节保留`);
  }

  // 3b) 运行中将普通目录 --out 替换为指向存放接管记录（名为 report.json）目录的软链时，看板发布与落盘前均复查 --out 并返回 exit 2、逐字节保留原记录
  const swapBase = path.join(dir, 'midrun-out-swap');
  const recHolderDir = path.join(swapBase, 'rec-holder');
  const swapOutLink = path.join(swapBase, 'active-out');
  fs.mkdirSync(swapOutLink, { recursive: true });
  fs.mkdirSync(recHolderDir, { recursive: true });
  const swappedRecPath = path.join(recHolderDir, 'report.json');
  fs.writeFileSync(swappedRecPath, origRecBytes, 'utf8');
  const swappedStat = fs.statSync(swappedRecPath);
  const baseSynth = makeSyntheticRenderer();
  let swappedOnce = false;
  const swapRes = await runNightlyRebuild({
    outDir: swapOutLink,
    boardOutDir: boardDir,
    frames: 3,
    size: [16, 9],
    date: '2028-02-01',
    backend: 'mac-metal',
    includePublished: true,
    takeoverRecord: record,
    takeoverRecordMeta: { realPath: fs.realpathSync(swappedRecPath), dev: swappedStat.dev, ino: swappedStat.ino },
    takeoverExpectedDigest: record.recordDigest,
    takeoverExpectedCommit: record.coreCommit,
    renderLocked: (...args) => {
      if (!swappedOnce) {
        swappedOnce = true;
        fs.rmSync(swapOutLink, { recursive: true, force: true });
        fs.symlinkSync(recHolderDir, swapOutLink);
      }
      return baseSynth(...args);
    },
    renderPublishedWork: mockPublishedWork,
  });
  assert.equal(swapRes.exitCode, 2, '运行中将 --out 替换为指向原记录目录的软链必须退出 2');
  assert.equal(swapRes.error.code, 'usage.invalid-takeover-record');
  assert.equal(fs.readFileSync(swappedRecPath, 'utf8'), origRecBytes, '原始接管记录必须逐字节保留');

  // 3c) 省略 --board-out 时（含失败报告路径与 controllability.jsonl / .lock 碰撞）：运行中替换 --out 为软链仍由落盘前与追加前复查拦截并退出 2、原记录逐字节保留
  for (const targetName of ['report.json', 'controllability.jsonl', 'controllability.jsonl.lock']) {
    const noBoardSwapBase = path.join(dir, `midrun-noboard-${targetName.replace(/\./g, '-')}`);
    const nbHolder = path.join(noBoardSwapBase, 'rec-holder');
    const nbOutLink = path.join(noBoardSwapBase, 'active-out');
    fs.mkdirSync(nbOutLink, { recursive: true });
    fs.mkdirSync(nbHolder, { recursive: true });
    const nbRecPath = path.join(nbHolder, targetName);
    fs.writeFileSync(nbRecPath, origRecBytes, 'utf8');
    if (targetName.endsWith('.lock')) fs.utimesSync(nbRecPath, new Date(0), new Date(0));
    const nbStat = fs.statSync(nbRecPath);
    let nbSwapped = false;
    const nbRes = await runNightlyRebuild({
      outDir: nbOutLink,
      frames: 3,
      size: [16, 9],
      date: '2028-02-01',
      includePublished: false,
      takeoverRecord: record,
      takeoverRecordMeta: { realPath: fs.realpathSync(nbRecPath), dev: nbStat.dev, ino: nbStat.ino },
      takeoverExpectedDigest: record.recordDigest,
      takeoverExpectedCommit: record.coreCommit,
      renderLocked: (...args) => {
        if (!nbSwapped) {
          nbSwapped = true;
          fs.rmSync(nbOutLink, { recursive: true, force: true });
          fs.symlinkSync(nbHolder, nbOutLink);
        }
        if (targetName === 'report.json') throw new Error('simulated-failure-before-report');
        return baseSynth(...args);
      },
    });
    assert.equal(nbRes.exitCode, 2, `省略 --board-out 时 ${targetName} 运行中切换 --out 必须退出 2`);
    assert.equal(nbRes.error.code, 'usage.invalid-takeover-record');
    assert.equal(Buffer.compare(fs.readFileSync(nbRecPath), Buffer.from(origRecBytes, 'utf8')), 0, `${targetName} 原记录必须逐字节保留`);
  }

  // 3d) 运行中将 --out 替换为悬空软链（含带 --board-out 同日合并场景）：必须在发布看板前中止并返回 exit 2，原看板与原记录均逐字节保留
  const danglingBase = path.join(dir, 'midrun-dangling-out');
  const dMissing = path.join(danglingBase, 'vanished-dir');
  const dOutLink = path.join(danglingBase, 'active-out');
  fs.mkdirSync(dOutLink, { recursive: true });
  const dRecStat = fs.statSync(recFile);
  const boardBeforeDangling = fs.readFileSync(path.join(boardDir, 'board.json'));
  const htmlBeforeDangling = fs.readFileSync(path.join(boardDir, 'index.html'));
  let dSwapped = false;
  const dRes = await runNightlyRebuild({
    outDir: dOutLink,
    boardOutDir: boardDir,
    frames: 3,
    size: [16, 9],
    date: '2028-02-01',
    backend: 'mac-metal',
    includePublished: true,
    takeoverRecord: record,
    takeoverRecordMeta: { realPath: fs.realpathSync(recFile), dev: dRecStat.dev, ino: dRecStat.ino },
    takeoverExpectedDigest: record.recordDigest,
    takeoverExpectedCommit: record.coreCommit,
    renderLocked: (...args) => {
      if (!dSwapped) {
        dSwapped = true;
        fs.rmSync(dOutLink, { recursive: true, force: true });
        fs.symlinkSync(dMissing, dOutLink);
      }
      return baseSynth(...args);
    },
    renderPublishedWork: mockPublishedWork,
  });
  assert.equal(dRes.exitCode, 2, '悬空 --out 软链必须早于看板发布退出 2 中止写盘');
  assert.equal(dRes.error.code, 'usage.invalid-takeover-record');
  assert.equal(Buffer.compare(fs.readFileSync(recFile), Buffer.from(origRecBytes, 'utf8')), 0);
  assert.equal(Buffer.compare(fs.readFileSync(path.join(boardDir, 'board.json')), boardBeforeDangling), 0, '已有 board.json 必须逐字节保留');
  assert.equal(Buffer.compare(fs.readFileSync(path.join(boardDir, 'index.html')), htmlBeforeDangling), 0, '已有 index.html 必须逐字节保留');

  // 4) CLI --help 列出接管参数；孤立钉值与碰撞均退出 2；且 parseRebuildArgs 完整解析四个接管参数
  const rebuildCli = path.join(REPO, 'tools/nightly/rebuild.mjs');
  const rHelp = spawnSync(process.execPath, [rebuildCli, '--help'], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(rHelp.status, 0);
  assert.match(rHelp.stdout, /--takeover-record/);
  assert.match(rHelp.stdout, /--takeover-expected-digest/);
  assert.match(rHelp.stdout, /--takeover-expected-commit/);
  assert.match(rHelp.stdout, /--takeover-allow-untrusted-offline/);

  const rOrphanCli = spawnSync(process.execPath, [
    rebuildCli, '--takeover-expected-digest', record.recordDigest,
  ], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(rOrphanCli.status, 2);

  const cliCollisionOut = path.join(dir, 'cli-collision-out');
  fs.mkdirSync(cliCollisionOut, { recursive: true });
  const cliCollisionRec = path.join(cliCollisionOut, 'report.json');
  fs.writeFileSync(cliCollisionRec, origRecBytes, 'utf8');
  const rCliCollision = spawnSync(process.execPath, [
    rebuildCli, '--date', '2028-02-01', '--out', cliCollisionOut, '--board-out', boardDir,
    '--takeover-record', cliCollisionRec,
    '--takeover-expected-digest', record.recordDigest,
    '--takeover-expected-commit', record.coreCommit,
  ], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(rCliCollision.status, 2);
  assert.equal(fs.readFileSync(cliCollisionRec, 'utf8'), origRecBytes);

  const parsedTakeoverOpts = parseRebuildArgs([
    '--date', '2028-02-01', '--board-out', boardDir,
    '--takeover-record', recFile,
    '--takeover-expected-digest', record.recordDigest,
    '--takeover-expected-commit', record.coreCommit,
  ]);
  assert.equal(parsedTakeoverOpts.takeoverRecordFile, path.resolve(recFile));
  assert.equal(parsedTakeoverOpts.takeoverExpectedDigest, record.recordDigest);
  assert.equal(parsedTakeoverOpts.takeoverExpectedCommit, record.coreCommit);
});

test('真实 CLI --board-out --takeover-record 同日合并含硬表面接管面板的看板', async (t) => {
  const { browserOk } = await import(pathToFileURL(path.join(REPO, 'tests', 'ci', 'browser.mjs')).href);
  const { loadPublishedBaselines } = await import(pathToFileURL(path.join(HERE, 'published.mjs')).href);
  const wantEnv = loadPublishedBaselines().works.du.env;
  if (!browserOk || process.platform !== wantEnv.platform || process.arch !== wantEnv.arch) {
    t.skip('当前环境与 Mac 基线平台不一致或无无头浏览器，跳过真机 CLI 接管合并测试');
    return;
  }
  const { createHash } = await import('node:crypto');
  const { evaluateTakeoverGate, toPublicTakeoverSummary } = await import(
    pathToFileURL(path.join(REPO, 'beiming/bench/takeover.mjs')).href
  );
  const dir = makeTempDir(t);
  const canon = (v) => (Array.isArray(v)
    ? `[${v.map(canon).join(',')}]`
    : (v === null || typeof v !== 'object'
        ? JSON.stringify(v)
        : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`));
  const sha = (v) => `sha256:${createHash('sha256').update(canon(v)).digest('hex')}`;
  const hA = `sha256:${'a'.repeat(64)}`;
  const hB = `sha256:${'b'.repeat(64)}`;
  const commit = 'acde123';
  const prereg = {
    preregCommit: 'a0fac13', preregCommittedAt: '2024-01-01T01:00:00Z', pairManifestDigest: hB,
    preregisteredAt: '2024-01-01T09:00:00+08:00', effectiveSampleSize: 30, kCritFailAtOrAbove: 20, negativeCalibrationTotal: 2, dynamicClipsCount: 3,
  };
  const chNames = ['color', 'diffuseDirect', 'diffuseIndirect', 'glossyDirect', 'glossyIndirect',
    'transmissionDirect', 'transmissionIndirect', 'emission', 'environment', 'lightgroup:key', 'lightgroup:fill', 'lightgroup:rim'];
  const refProfile = () => ({
    hdrFlipRatio: 1.25, energyRatioMin: 0.95, energyRatioMax: 1.05, lumaP01Diff: 0.01, lumaP50Diff: 0.01, lumaP99Diff: 0.01,
    channelsChecked: chNames.length, failedChannels: 0, blackChannelMismatches: 0,
    channels: chNames.map((name) => (name === 'emission'
      ? { name, refBlack: true, coreBlack: true, energyRatio: null, hdrFlipRatio: null }
      : (name === 'color'
          ? { name, refBlack: false, coreBlack: false, energyRatio: 1, floorMean: 0.04, hdrFlipValue: 0.045, hdrFlipRatio: 1.125 }
          : { name, refBlack: false, coreBlack: false, energyRatio: 1, hdrFlipRatio: 1.2 }))),
  });
  const packSpec = { requiredScenes: ['scene-a', 'scene-b'], minFramesPerScene: 2 };
  const hiddenSpec = { scenes: ['hidden-1', 'hidden-2', 'hidden-3'].map((sceneId) => ({ sceneId, lightgroups: ['key', 'fill', 'rim'] })) };
  const runBase = {
    sceneId: 'hard-surface-heavy', frame: 70, width: 1920, height: 1080, spp: 256,
    platform: 'linux', backend: 'vulkan', device: 'RTX 5090', hash: hA, steadySecPerFrame: 1.2, packSecPerFrame: 2.0, coreCommit: commit,
  };
  const record = evaluateTakeoverGate({
    decidedAt: '2028-02-01T12:00:00Z', coreCommit: commit, blindPrereg: prereg, expectedPreregDigest: sha(prereg),
    packParitySpec: packSpec, expectedPackParitySpecDigest: sha(packSpec), hiddenSpec, expectedHiddenSpecDigest: sha(hiddenSpec),
    blind: { ...prereg, preregDigest: sha(prereg), firstViewedAt: '2024-01-02T00:00:00Z', correctCount: 16, negativeCalibrationCaught: 2, dynamicClipsPassed: true },
    speed: {
      width: 1920, height: 1080, spp: 256, steadySecPerFrame: 1.2, packSecPerFrame: 2.0, twoRunBitExact: true, run1Hash: hA, run2Hash: hA,
      run1: { ...runBase, runId: 'r1', statsDigest: hA, startedAt: '2024-01-01T00:00:00Z', finishedAt: '2024-01-01T00:00:10Z' },
      run2: { ...runBase, runId: 'r2', statsDigest: hB, startedAt: '2024-01-01T00:00:10Z', finishedAt: '2024-01-01T00:00:20Z' },
    },
    packParity: {
      coreCommit: commit,
      scenes: [
        { id: 'scene-a', frameCount: 2, mismatchCount: 0, enginePackHash: hA, referencePackHash: hB, maxChannelDiff: 0.0002 },
        { id: 'scene-b', frameCount: 2, mismatchCount: 0, enginePackHash: `sha256:${'c'.repeat(64)}`, referencePackHash: `sha256:${'d'.repeat(64)}`, maxChannelDiff: 0.0003 },
      ],
    },
    hiddenLevel5: {
      coreCommit: commit,
      scenes: ['hidden-1', 'hidden-2', 'hidden-3'].map((sceneId) => ({
        sceneId, physical: refProfile(), production: refProfile(), renderNegativeCaught: true, lightNegativeCaught: true,
      })),
    },
  });
  const recFile = path.join(dir, 'takeover.json');
  fs.writeFileSync(recFile, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  const boardDir = path.join(dir, 'board');
  const rBuild = spawnSync(process.execPath, [
    path.join(REPO, 'beiming/bench/board.mjs'), 'build', '--as-of', '2028-02-01', '--out-dir', boardDir,
    '--takeover-record', recFile, '--takeover-expected-digest', record.recordDigest, '--takeover-expected-commit', record.coreCommit,
  ], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(rBuild.status, 0, rBuild.stderr);

  const cliOut = path.join(dir, 'cli-real-merge-out');
  const rCliOk = spawnSync(process.execPath, [
    REBUILD_CLI, '--frames', '1', '--works', 'du', '--date', '2028-02-01',
    '--out', cliOut, '--board-out', boardDir,
    '--takeover-record', recFile,
    '--takeover-expected-digest', record.recordDigest,
    '--takeover-expected-commit', record.coreCommit,
    '--json',
  ], { cwd: REPO, encoding: 'utf8', timeout: 120_000 });
  assert.equal(rCliOk.status, 0, `CLI 同日合并含接管面板看板应成功：${rCliOk.stderr}`);
  const cliParsed = JSON.parse(rCliOk.stdout);
  assert.equal(cliParsed.ok, true);
  assert.equal(cliParsed.boardPublish.mode, 'in-place-merge');
  const expectedSummary = toPublicTakeoverSummary(record, {
    asOf: '2028-02-01', expectedDigest: record.recordDigest, expectedCommit: record.coreCommit,
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(boardDir, 'board.json'), 'utf8')).hardSurfaceTakeover, expectedSummary);
});

test('治理管线接线：--governance / --governance-input 解析、自动采集、同日无损合并、看板导入与 fail-closed 拦截', async (t) => {
  const { buildBoard, renderBoardHtml } = await import(pathToFileURL(path.join(REPO, 'beiming/bench/board.mjs')).href);
  const { buildGovernanceSnapshot } = await import(pathToFileURL(path.join(REPO, 'tools/nightly/governance.mjs')).href);
  const dir = makeTempDir(t);
  const okPublished = async ({ workBaseline }) => ({
    hashes: Object.fromEntries(workBaseline.frames.map((f) => [f.id, f.hash])),
    totalFramesRendered: workBaseline.frames.length,
    env: { ...workBaseline.env },
  });

  // 1. CLI 参数解析与 JSON 校验边界
  const parsed = parseRebuildArgs(['--governance', '--governance-input', 'gov.json', '--date', '2026-12-07']);
  assert.equal(parsed.collectGovernance, true);
  assert.equal(parsed.governanceInputFile, path.resolve('gov.json'));
  assert.throws(() => parseRebuildArgs(['--governance=true']), (e) => e.exitCode === 2);
  assert.throws(() => parseRebuildArgs(['--governance-input']), (e) => e.exitCode === 2 && e.code === 'usage.missing-governance-input');
  assert.throws(() => parseRebuildArgs(['--governance-input', 'a.json', '--governance-input', 'b.json']), (e) => e.exitCode === 2 && e.code === 'usage.duplicate-governance-input');
  assert.throws(() => parseGovernanceInputJson(''), (e) => e.exitCode === 2);
  assert.throws(() => parseGovernanceInputJson('{"\\uZZZZ":1}'), (e) => e.exitCode === 2 && e.code === 'usage.invalid-governance-input');
  assert.throws(() => parseGovernanceInputJson('{"entries":[],"entries":[]}'), (e) => e.exitCode === 2 && e.code === 'usage.duplicate-governance-key');
  assert.throws(() => parseGovernanceInputJson('[]'), (e) => e.exitCode === 2);
  assert.throws(() => parseGovernanceInputJson('{"format":"nightly-governance/0.1"}'), (e) => e.exitCode === 2);
  assert.throws(() => parseGovernanceInputJson('{"matcher":"align"}'), (e) => e.exitCode === 2);
  assert.equal(parseGovernanceInputJson('{"windowDays":7}').windowDays, 7);

  // 2. 自动采集（git 提交 + 同日看板 history.json，自动过滤未来日期）并无损合并入现有非独立看板
  const boardDir = path.join(dir, 'full-board');
  fs.mkdirSync(boardDir, { recursive: true });
  const existingBoard = buildBoard({ asOf: '2026-12-07', packParity: { verifiedPacks: 3, ablatedSwitches: 20 } });
  const historyWithFuture = [
    ...Array.from({ length: 7 }, (_, i) => ({
      asOf: `2026-12-${String(i + 1).padStart(2, '0')}`,
      passed: 10,
      passRateByLevel: {},
    })),
    { asOf: '2026-12-08', passed: 99, passRateByLevel: {} },
  ];
  const origHistText = `${JSON.stringify(historyWithFuture, null, 2)}\n`;
  fs.writeFileSync(path.join(boardDir, 'board.json'), `${JSON.stringify(existingBoard, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(boardDir, 'history.json'), origHistText, 'utf8');
  fs.writeFileSync(path.join(boardDir, 'index.html'), renderBoardHtml(existingBoard), 'utf8');

  const gitCalls = [];
  const outGovDir = path.join(dir, 'nightly-gov-merge');
  const mergeRes = await runNightlyRebuild({
    outDir: outGovDir,
    boardOutDir: boardDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-07',
    backend: 'mac-metal',
    includePublished: true,
    collectGovernance: true,
    governanceInput: {
      entries: [{ id: 'chg-1', date: '2026-12-07', contract: 'source', kind: 'breaking' }],
      dailyUsage: { dayType: 'regular-a', actual: { impl: 500, verify: 420, integrate: 120, buffer: 60 }, autoMetered: true },
    },
    readGitCommits: (opts) => {
      gitCalls.push(opts);
      return [
        { sha: 'a1', subject: 'align docs' },
        { sha: 'b2', subject: 'feat core' },
      ];
    },
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: okPublished,
  });
  assert.equal(mergeRes.ok, true, JSON.stringify(mergeRes.error));
  assert.equal(gitCalls.length, 1);
  assert.deepEqual(
    { since: gitCalls[0].since, until: gitCalls[0].until, noMerges: gitCalls[0].noMerges },
    { since: '2026-12-07T00:00:00Z', until: '2026-12-07T23:59:59Z', noMerges: true },
  );
  assert.equal(mergeRes.governance.format, 'nightly-governance/0.1');
  assert.equal(mergeRes.governance.alignmentCommits.fanoutPaused, true);
  assert.equal(mergeRes.governance.capability.observedDays, 7);
  assert.equal(mergeRes.governance.capability.deltaPassed, 0, '未来日期 2026-12-08 不得混入当日能力窗口');
  assert.equal(mergeRes.governance.capability.stalledWeek, true);
  assert.deepEqual(mergeRes.boardControllability.governance.capability, mergeRes.governance.capability);
  assert.match(fs.readFileSync(path.join(outGovDir, 'report.md'), 'utf8'), /治理与风控摘要[\s\S]*能力停滞，停止非能力事项/);
  assert.equal(fs.readFileSync(path.join(boardDir, 'history.json'), 'utf8'), origHistText, '同日合并不得改写 history.json');
  const mergedBoard = JSON.parse(fs.readFileSync(path.join(boardDir, 'board.json'), 'utf8'));
  assert.equal(mergedBoard.integrationProgress.packParity.verifiedPacks, 3);
  assert.equal(mergedBoard.fourIndicators.controllability.governance.capability.stalledWeek, true);
  assert.equal(mergedBoard.fourIndicators.controllability.governance.alignmentCommits.fanoutPaused, true);
  assert.match(fs.readFileSync(path.join(boardDir, 'index.html'), 'utf8'), /暂停扇出/);

  // 确认不传治理重跑同日合并时，保留已合并的 governance 不被清空
  const rerunNoGov = await runNightlyRebuild({
    outDir: path.join(dir, 'nightly-no-gov-rerun'),
    boardOutDir: boardDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-07',
    backend: 'mac-metal',
    includePublished: true,
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: okPublished,
  });
  assert.equal(rerunNoGov.ok, true, JSON.stringify(rerunNoGov.error));
  assert.equal(Object.hasOwn(rerunNoGov, 'governance'), false);
  const keptBoard = JSON.parse(fs.readFileSync(path.join(boardDir, 'board.json'), 'utf8'));
  assert.equal(keptBoard.fourIndicators.controllability.governance.capability.stalledWeek, true);

  // 确认 board.mjs --nightly-report 能直接导入含治理的 report.json 与 board-controllability.json
  const boardCli = path.join(REPO, 'beiming', 'bench', 'board.mjs');
  for (const name of ['report.json', 'board-controllability.json']) {
    const outImport = path.join(dir, `board-import-${name.replace(/\W+/g, '-')}`);
    const r = spawnSync(
      process.execPath,
      [boardCli, 'build', '--as-of', '2026-12-07', '--out-dir', outImport, '--nightly-report', path.join(outGovDir, name)],
      { encoding: 'utf8', timeout: 30_000 },
    );
    assert.equal(r.status, 0, `${name} 导入看板失败：${r.stderr}`);
    const imported = JSON.parse(fs.readFileSync(path.join(outImport, 'board.json'), 'utf8'));
    assert.equal(imported.fourIndicators.controllability.governance.capability.stalledWeek, true);
  }

  // 3. 独立看板模式 + 显式 commits 优先（不调 git）；probe-only 带治理也会落盘 report.md 与 board-controllability.json
  let gitInvoked = false;
  const standaloneBoardDir = path.join(dir, 'standalone-gov-board');
  const outStandaloneGov = path.join(dir, 'nightly-standalone-gov');
  const standaloneRes = await runNightlyRebuild({
    outDir: outStandaloneGov,
    boardOutDir: standaloneBoardDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-07',
    backend: 'mac-metal',
    includePublished: true,
    collectGovernance: true,
    governanceInput: { commits: [{ sha: 'x1', subject: 'feat clean' }], historyRows: [] },
    readGitCommits: () => { gitInvoked = true; return []; },
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: okPublished,
  });
  assert.equal(standaloneRes.ok, true, JSON.stringify(standaloneRes.error));
  assert.equal(gitInvoked, false, '显式传入 commits 时不得再调 git');
  assert.equal(standaloneRes.boardPublish.mode, 'standalone');
  const standaloneBoard = JSON.parse(fs.readFileSync(path.join(standaloneBoardDir, 'board.json'), 'utf8'));
  assert.equal(standaloneBoard.standaloneNightlyBoard, true);
  assert.equal(standaloneBoard.fourIndicators.controllability.governance.alignmentCommits.totalCount, 1);

  const outProbeGov = path.join(dir, 'nightly-probe-gov');
  const probeGovRes = await runNightlyRebuild({
    outDir: outProbeGov,
    frames: 3,
    size: [16, 9],
    date: '2026-12-07',
    includePublished: false,
    governanceInput: { commits: [{ sha: 'p1', subject: 'feat probe' }] },
    renderLocked: makeSyntheticRenderer(),
  });
  assert.equal(probeGovRes.ok, true, JSON.stringify(probeGovRes.error));
  assert.equal(probeGovRes.boardControllability.nightlyRebuild.coverage.mode, 'probe-only');
  assert.equal(fs.existsSync(path.join(outProbeGov, 'report.md')), true);
  assert.equal(fs.existsSync(path.join(outProbeGov, 'board-controllability.json')), true);
  assert.match(fs.readFileSync(path.join(outProbeGov, 'report.md'), 'utf8'), /治理与风控摘要/);
  // 仅探针模式的 report.json 与 board-controllability.json 都能被 board.mjs --nightly-report 无阻滞回读
  for (const name of ['report.json', 'board-controllability.json']) {
    const outProbeBoard = path.join(dir, `board-from-probe-${name.replace(/\W+/g, '-')}`);
    const r = spawnSync(
      process.execPath,
      [boardCli, 'build', '--as-of', '2026-12-07', '--out-dir', outProbeBoard, '--nightly-report', path.join(outProbeGov, name)],
      { encoding: 'utf8', timeout: 30_000 },
    );
    assert.equal(r.status, 0, `probe-only ${name} 导入看板失败：${r.stderr}`);
    assert.match(fs.readFileSync(path.join(outProbeBoard, 'index.html'), 'utf8'), /仅探针（未跑已发布作品）/);
  }

  // 4. 跨日看板拒覆（下游失败）仍保持 report.governance 与 boardControllability.governance 严格一致，可被 board.mjs 导入
  const outCrossRed = path.join(dir, 'nightly-gov-cross-red');
  const crossRed = await runNightlyRebuild({
    outDir: outCrossRed,
    boardOutDir: boardDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-08',
    backend: 'mac-metal',
    includePublished: true,
    governanceInput: { commits: [{ sha: 'c1', subject: 'feat ok' }] },
    renderLocked: makeSyntheticRenderer(),
    renderPublishedWork: okPublished,
  });
  assert.equal(crossRed.ok, false);
  assert.equal(crossRed.exitCode, 1);
  assert.equal(crossRed.governance.alignmentCommits.totalCount, 1);
  assert.equal(crossRed.boardControllability.governance.alignmentCommits.totalCount, 1);
  const rCrossImport = spawnSync(
    process.execPath,
    [boardCli, 'build', '--as-of', '2026-12-08', '--out-dir', path.join(dir, 'board-from-cross-gov'), '--nightly-report', path.join(outCrossRed, 'report.json')],
    { encoding: 'utf8', timeout: 30_000 },
  );
  assert.equal(rCrossImport.status, 0, `带治理的统一红灯报告应能导入看板：${rCrossImport.stderr}`);

  // 5. Fail-closed 拦截：冲突输入 / 篡改快照 / 脱敏后 ID 撞车 / 损坏或符号链接 history.json -> exit 2 且绝不覆写既有报告；git 失败 -> exit 1 写红灯报告
  const sentinelOut = path.join(dir, 'sentinel-out');
  fs.mkdirSync(sentinelOut, { recursive: true });
  const sentinelFile = path.join(sentinelOut, 'report.json');
  fs.writeFileSync(sentinelFile, '{"sentinel":true}\n', 'utf8');

  const validSnap = buildGovernanceSnapshot({ commits: [{ sha: 's1', subject: 'feat ok' }] });
  const conflictRes = await runNightlyRebuild({
    outDir: sentinelOut,
    date: '2026-12-07',
    governance: validSnap,
    collectGovernance: true,
    renderLocked: makeSyntheticRenderer(),
  });
  assert.equal(conflictRes.exitCode, 2);
  assert.equal(conflictRes.error.code, 'usage.conflicting-governance');

  const pathIdSnap = buildGovernanceSnapshot({
    entries: [
      { id: 'id-1', date: '2026-12-07', contract: 'source', kind: 'breaking' },
      { id: 'id-2', date: '2026-12-07', contract: 'source', kind: 'breaking' },
    ],
  });
  pathIdSnap.breakingChanges.entries[0].id = ['', 'tmp', 'secret', 'a'].join('/');
  pathIdSnap.breakingChanges.entries[1].id = ['', 'tmp', 'secret', 'b'].join('/');
  const dupAfterRedact = await runNightlyRebuild({
    outDir: sentinelOut,
    date: '2026-12-07',
    governance: pathIdSnap,
    renderLocked: makeSyntheticRenderer(),
  });
  assert.equal(dupAfterRedact.exitCode, 2);
  assert.equal(dupAfterRedact.error.code, 'usage.invalid-governance-input');

  const symBoardDir = path.join(dir, 'sym-board');
  fs.mkdirSync(symBoardDir, { recursive: true });
  const realHist = path.join(dir, 'real-history.json');
  fs.writeFileSync(realHist, '[]\n', 'utf8');
  fs.symlinkSync(realHist, path.join(symBoardDir, 'history.json'));
  const symRes = await runNightlyRebuild({
    outDir: sentinelOut,
    boardOutDir: symBoardDir,
    date: '2026-12-07',
    collectGovernance: true,
    readGitCommits: () => [],
    renderLocked: makeSyntheticRenderer(),
  });
  assert.equal(symRes.exitCode, 2);
  assert.equal(symRes.error.code, 'usage.invalid-governance-history');

  const badHistDir = path.join(dir, 'bad-hist-board');
  fs.mkdirSync(badHistDir, { recursive: true });
  fs.writeFileSync(path.join(badHistDir, 'history.json'), JSON.stringify([{ asOf: '2026-12-07', passed: 'bad' }]), 'utf8');
  const badHistRes = await runNightlyRebuild({
    outDir: sentinelOut,
    boardOutDir: badHistDir,
    date: '2026-12-07',
    collectGovernance: true,
    readGitCommits: () => [],
    renderLocked: makeSyntheticRenderer(),
  });
  assert.equal(badHistRes.exitCode, 2);
  assert.equal(badHistRes.error.code, 'usage.invalid-governance-history');
  assert.equal(fs.readFileSync(sentinelFile, 'utf8'), '{"sentinel":true}\n', 'exit 2 用法错误绝不得覆写既有 report.json');

  const gitFailDir = path.join(dir, 'git-fail-out');
  const fakeEmail = ['private-leak', 'corp-mail.org'].join('@');
  const gitFailRes = await runNightlyRebuild({
    outDir: gitFailDir,
    date: '2026-12-07',
    collectGovernance: true,
    readGitCommits: () => { throw Object.assign(new Error(`fatal: bad author ${fakeEmail} in /tmp/repo`), { status: 128 }); },
    renderLocked: makeSyntheticRenderer(),
  });
  assert.equal(gitFailRes.ok, false);
  assert.equal(gitFailRes.exitCode, 1);
  assert.equal(gitFailRes.error.code, 'nightly.governance-git-failed');
  assert.equal(gitFailRes.error.message, '无法读取治理所需的 git 提交记录：退出码 128');
  assert.equal(gitFailRes.error.message.includes(fakeEmail), false);
  assert.equal(fs.existsSync(path.join(gitFailDir, 'report.json')), true, 'git 采集运行失败应落盘红灯报告');
  const gitFailRaw = fs.readFileSync(path.join(gitFailDir, 'report.json'), 'utf8');
  const gitFailMd = fs.readFileSync(path.join(gitFailDir, 'report.md'), 'utf8');
  assert.equal(gitFailRaw.includes(fakeEmail), false, '红灯 report.json 不得透传 git stderr 个人邮箱');
  assert.equal(gitFailMd.includes(fakeEmail), false, '红灯 report.md 不得透传 git stderr 个人邮箱');
  // 真实 CLI 走 git 子进程失败（注入同时含个人邮箱与本机绝对路径的坏 git 配置），先确认原始 stderr 确实带两者，再确认 CLI 输出与落盘文件均零泄露
  const fakeSecretPath = ['', 'srv', 'secret-workstation', 'private-repo'].join('/');
  const badGitEnv = {
    ...process.env,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.bare',
    GIT_CONFIG_VALUE_0: `bad-${fakeEmail}-${fakeSecretPath}`,
  };
  const rawGitCheck = spawnSync('git', ['log', '--max-count=0', '--'], { encoding: 'utf8', env: badGitEnv });
  assert.notEqual(rawGitCheck.status, 0);
  assert.equal(rawGitCheck.stderr.includes(fakeEmail), true, '前提：原始 git stderr 应包含模拟邮箱');
  assert.equal(rawGitCheck.stderr.includes(fakeSecretPath), true, '前提：原始 git stderr 应包含模拟绝对路径');

  const gitCliFailDir = path.join(dir, 'git-cli-fail-out');
  const gitCliFail = spawnSync(
    process.execPath,
    [REBUILD_CLI, '--date', '2026-12-07', '--governance', '--out', gitCliFailDir, '--json'],
    {
      encoding: 'utf8',
      timeout: 15_000,
      env: badGitEnv,
    },
  );
  assert.equal(gitCliFail.status, 1);
  assert.equal(gitCliFail.stdout.includes(fakeEmail), false);
  assert.equal(gitCliFail.stderr.includes(fakeEmail), false);
  assert.equal(gitCliFail.stdout.includes(fakeSecretPath), false);
  assert.equal(gitCliFail.stderr.includes(fakeSecretPath), false);
  assert.equal(JSON.parse(gitCliFail.stdout).error.code, 'nightly.governance-git-failed');
  assert.match(JSON.parse(gitCliFail.stdout).error.message, /^无法读取治理所需的 git 提交记录：git 提交记录读取失败（退出码 \d+）$/);
  for (const fname of ['report.json', 'report.md', 'board-controllability.json']) {
    const diskText = fs.readFileSync(path.join(gitCliFailDir, fname), 'utf8');
    assert.equal(diskText.includes(fakeEmail), false, `${fname} 不得泄露 git stderr 邮箱`);
    assert.equal(diskText.includes(fakeSecretPath), false, `${fname} 不得泄露 git stderr 绝对路径`);
    assert.equal(diskText.includes(gitCliFailDir), false, `${fname} 不得泄露本机输出目录路径`);
  }

  // 治理缺测细粒度区分：未接入 / 文件缺失 / 截至采集日无记录 / 历史行缺少通过题数 / 显式实测 passedCount=0
  const outUnconnected = path.join(dir, 'gov-unconnected');
  const resUnconnected = await runNightlyRebuild({
    outDir: outUnconnected,
    frames: 3,
    size: [16, 9],
    date: '2026-12-07',
    includePublished: false,
    collectGovernance: true,
    readGitCommits: () => [],
    renderLocked: makeSyntheticRenderer(),
    writeMarkdown: true,
  });
  assert.equal(resUnconnected.ok, true);
  assert.equal(resUnconnected.governanceSources.breakingEntries, 'unprovided');
  assert.equal(resUnconnected.governanceSources.boardHistory, 'unconnected');
  const mdUnconnected = fs.readFileSync(path.join(outUnconnected, 'report.md'), 'utf8');
  assert.match(mdUnconnected, /契约破坏性变更 0 次，上限 2 次（未接入变更明细）/);
  assert.match(mdUnconnected, /连续观测 0\/7 天（未接入看板历史）/);

  const missingBoardDir = path.join(dir, 'gov-board-missing');
  fs.mkdirSync(missingBoardDir, { recursive: true });
  const outBoardMissing = path.join(dir, 'gov-out-board-missing');
  const resBoardMissing = await runNightlyRebuild({
    outDir: outBoardMissing,
    boardOutDir: missingBoardDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-07',
    includePublished: false,
    collectGovernance: true,
    readGitCommits: () => [],
    renderLocked: makeSyntheticRenderer(),
    writeMarkdown: true,
  });
  assert.equal(resBoardMissing.ok, true);
  assert.equal(resBoardMissing.governanceSources.boardHistory, 'board-dir-missing');
  assert.match(fs.readFileSync(path.join(outBoardMissing, 'report.md'), 'utf8'), /连续观测 0\/7 天（看板历史文件缺失）/);

  const futureOnlyBoardDir = path.join(dir, 'gov-board-future-only');
  fs.mkdirSync(futureOnlyBoardDir, { recursive: true });
  const futureHist = buildBoard({ asOf: '2026-12-09' }).history;
  fs.writeFileSync(path.join(futureOnlyBoardDir, 'history.json'), JSON.stringify(futureHist), 'utf8');
  const outFutureOnly = path.join(dir, 'gov-out-future-only');
  const resFutureOnly = await runNightlyRebuild({
    outDir: outFutureOnly,
    boardOutDir: futureOnlyBoardDir,
    frames: 3,
    size: [16, 9],
    date: '2026-12-07',
    includePublished: false,
    collectGovernance: true,
    readGitCommits: () => [],
    renderLocked: makeSyntheticRenderer(),
    writeMarkdown: true,
  });
  assert.equal(resFutureOnly.ok, true);
  assert.equal(resFutureOnly.governanceSources.boardHistory, 'board-dir-none-as-of-date');
  assert.match(fs.readFileSync(path.join(outFutureOnly, 'report.md'), 'utf8'), /连续观测 0\/7 天（截至采集日无看板历史记录）/);

  const outPartialHist = path.join(dir, 'gov-partial-hist');
  const resPartialHist = await runNightlyRebuild({
    outDir: outPartialHist,
    frames: 3,
    size: [16, 9],
    date: '2026-12-07',
    includePublished: false,
    governanceInput: {
      entries: [],
      historyRows: [{ asOf: '2026-12-06', passRateByLevel: { L1: 1 } }],
    },
    renderLocked: makeSyntheticRenderer(),
    writeMarkdown: true,
  });
  assert.equal(resPartialHist.ok, true);
  assert.equal(resPartialHist.governanceSources.breakingEntries, 'input');
  assert.equal(resPartialHist.governanceSources.boardHistory, 'input');
  const mdPartialHist = fs.readFileSync(path.join(outPartialHist, 'report.md'), 'utf8');
  assert.match(mdPartialHist, /契约破坏性变更 0 次，上限 2 次。/);
  assert.match(mdPartialHist, /连续观测 0\/7 天（历史行缺少通过题数）/);

  const outZeroMeasured = path.join(dir, 'gov-zero-measured');
  const resZeroMeasured = await runNightlyRebuild({
    outDir: outZeroMeasured,
    frames: 3,
    size: [16, 9],
    date: '2026-12-07',
    includePublished: false,
    governanceInput: {
      entries: [],
      historyRows: [{ asOf: '2026-12-06', passedCount: 0 }],
    },
    renderLocked: makeSyntheticRenderer(),
    writeMarkdown: true,
  });
  assert.equal(resZeroMeasured.ok, true);
  const mdZeroMeasured = fs.readFileSync(path.join(outZeroMeasured, 'report.md'), 'utf8');
  assert.match(mdZeroMeasured, /连续观测 1\/7 天，通过题进展 0 题。/);

  // 显式 governanceInput.historyRows 同样按采集日截断，未来日期记录不得计入观测
  const outFutureInput = path.join(dir, 'gov-future-input');
  const resFutureInput = await runNightlyRebuild({
    outDir: outFutureInput,
    frames: 3,
    size: [16, 9],
    date: '2026-12-07',
    includePublished: false,
    governanceInput: {
      entries: [],
      historyRows: [{ asOf: '2026-12-09', passedCount: 0 }],
    },
    renderLocked: makeSyntheticRenderer(),
    writeMarkdown: true,
  });
  assert.equal(resFutureInput.ok, true);
  assert.equal(resFutureInput.governance.capability.observedDays, 0);
  assert.equal(resFutureInput.governanceSources.boardHistory, 'input-none-as-of-date');
  assert.match(fs.readFileSync(path.join(outFutureInput, 'report.md'), 'utf8'), /连续观测 0\/7 天（截至采集日无看板历史记录）/);

  // 6. 真实 CLI：--help 与坏 --governance-input（重复键/目录）返回 exit 2
  const helpCli = spawnSync(process.execPath, [REBUILD_CLI, '--help'], { encoding: 'utf8', timeout: 15_000 });
  assert.equal(helpCli.status, 0);
  assert.match(helpCli.stdout, /--governance-input/);

  const dupGovFile = path.join(dir, 'dup-gov.json');
  fs.writeFileSync(dupGovFile, '{"windowDays":7,"windowDays":3}\n', 'utf8');
  const dupGovCli = spawnSync(
    process.execPath,
    [REBUILD_CLI, '--out', sentinelOut, '--governance-input', dupGovFile, '--json'],
    { encoding: 'utf8', timeout: 15_000 },
  );
  assert.equal(dupGovCli.status, 2);
  assert.equal(JSON.parse(dupGovCli.stdout).error.code, 'usage.duplicate-governance-key');

  const dirGovCli = spawnSync(
    process.execPath,
    [REBUILD_CLI, '--out', sentinelOut, '--governance-input', dir, '--json'],
    { encoding: 'utf8', timeout: 15_000 },
  );
  assert.equal(dirGovCli.status, 2);
  assert.equal(JSON.parse(dirGovCli.stdout).error.code, 'usage.invalid-governance-input');

  const realGovInput = path.join(dir, 'real-gov.json');
  fs.writeFileSync(realGovInput, '{"windowDays":7}\n', 'utf8');
  const symGovInput = path.join(dir, 'sym-gov.json');
  fs.symlinkSync(realGovInput, symGovInput);
  const symGovCli = spawnSync(
    process.execPath,
    [REBUILD_CLI, '--out', sentinelOut, '--governance-input', symGovInput, '--json'],
    { encoding: 'utf8', timeout: 15_000 },
  );
  assert.equal(symGovCli.status, 2);
  assert.equal(JSON.parse(symGovCli.stdout).error.code, 'usage.invalid-governance-input');

  // 7. R1 回归：公开泄露拦截（裸 SHA-256）、未声明 getter 零触发、outDir 符号链接禁覆写、双路径坏历史统一 exit 2、git undefined 禁假绿
  const rawHash = 'a'.repeat(64);
  const leakGovRes = await runNightlyRebuild({
    outDir: sentinelOut,
    date: '2026-12-07',
    governanceInput: { entries: [{ id: 'chg-h', date: '2026-12-07', contract: 'source', kind: 'optional', fromVersion: rawHash }] },
    renderLocked: makeSyntheticRenderer(),
  });
  assert.equal(leakGovRes.exitCode, 2);
  assert.equal(leakGovRes.error.code, 'usage.invalid-governance-input');

  let extraGetterCalls = 0;
  const snapWithExtra = structuredClone(validSnap);
  Object.defineProperty(snapWithExtra, 'extraTrap', {
    enumerable: true,
    get() { extraGetterCalls += 1; return 'boom'; },
  });
  const extraTrapRes = await runNightlyRebuild({
    outDir: sentinelOut,
    date: '2026-12-07',
    governance: snapWithExtra,
    renderLocked: makeSyntheticRenderer(),
  });
  assert.equal(extraTrapRes.exitCode, 2);
  assert.equal(extraGetterCalls, 0, '未声明字段的 getter 绝不得被触发');

  const symOutDir = path.join(dir, 'sym-out');
  fs.mkdirSync(symOutDir, { recursive: true });
  const victimFile = path.join(dir, 'victim.txt');
  fs.writeFileSync(victimFile, 'keep-me\n', 'utf8');
  fs.symlinkSync(victimFile, path.join(symOutDir, 'report.md'));
  const symOutRes = await runNightlyRebuild({
    outDir: symOutDir,
    date: '2026-12-07',
    governanceInput: { commits: [] },
    renderLocked: makeSyntheticRenderer(),
  });
  assert.equal(symOutRes.exitCode, 2);
  assert.equal(symOutRes.error.code, 'usage.invalid-out');
  assert.equal(fs.readFileSync(victimFile, 'utf8'), 'keep-me\n', '符号链接指向的原文件绝不得被截断或覆写');

  const badRateHistory = JSON.stringify([{ asOf: '2026-12-07', passed: 10, passRateByLevel: { 1: 'not-a-number' } }]);
  for (const mode of ['merge', 'standalone']) {
    const bDir = path.join(dir, `bad-rate-${mode}`);
    fs.mkdirSync(bDir, { recursive: true });
    if (mode === 'merge') {
      fs.writeFileSync(path.join(bDir, 'board.json'), `${JSON.stringify(existingBoard, null, 2)}\n`, 'utf8');
    }
    fs.writeFileSync(path.join(bDir, 'history.json'), badRateHistory, 'utf8');
    const r = await runNightlyRebuild({
      outDir: sentinelOut,
      boardOutDir: bDir,
      frames: 3,
      size: [16, 9],
      date: '2026-12-07',
      backend: 'mac-metal',
      includePublished: true,
      collectGovernance: true,
      readGitCommits: () => [],
      renderLocked: makeSyntheticRenderer(),
      renderPublishedWork: okPublished,
    });
    assert.equal(r.exitCode, 2, `${mode} 路径对坏 history.json 必须统一返回 exit 2`);
    assert.equal(r.error.code, 'usage.invalid-governance-history');
  }

  const undefCommitsRes = await runNightlyRebuild({
    outDir: sentinelOut,
    date: '2026-12-07',
    collectGovernance: true,
    governanceInput: { commits: undefined },
    readGitCommits: () => [],
    renderLocked: makeSyntheticRenderer(),
  });
  assert.equal(undefCommitsRes.exitCode, 2);
  assert.equal(undefCommitsRes.error.code, 'usage.invalid-governance-input');

  const gitUndefDir = path.join(dir, 'git-undef-out');
  const gitUndefRes = await runNightlyRebuild({
    outDir: gitUndefDir,
    date: '2026-12-07',
    collectGovernance: true,
    readGitCommits: () => undefined,
    renderLocked: makeSyntheticRenderer(),
  });
  assert.equal(gitUndefRes.ok, false);
  assert.equal(gitUndefRes.exitCode, 1);
  assert.equal(gitUndefRes.error.code, 'nightly.governance-git-failed');

  // 8. R2 回归：同日已有完整夜跑红灯时，--probe-only 绝不覆盖总态与同机哈希统计；成片墙明确标「仅探针」；全角路径 NFKC 脱敏与孤立代理码元拦截
  const { buildFilmWall } = await import(pathToFileURL(path.join(REPO, 'beiming/bench/wall.mjs')).href);
  const redFullNightly = {
    ok: false,
    date: '2026-12-07',
    recordedAt: '2026-12-07T02:00:00Z',
    reportPath: 'out/nightly-rebuild/report.json',
    coverage: { mode: 'full', totalWorks: 3, coveredWorks: ['beiming-10s', 'chendu', 'du'], nextDayWorks: [], passedWorks: 2, splitHalfActive: false, policyMode: 'alternate-half-nightly' },
    hashStatus: 'fail',
    toleranceStatus: 'not-applicable',
    wallMs: 5000,
    budgetMaxWallSec: 7200,
    budgetUtilizationRatio: 0.000694,
    withinBudget: true,
    deadlineTriggered: false,
  };
  for (const standalone of [false, true]) {
    const redBoardDir = path.join(dir, `red-full-${standalone ? 'standalone' : 'merge'}`);
    const sharedOutDir = path.join(dir, `shared-out-${standalone ? 'standalone' : 'merge'}`);
    fs.mkdirSync(redBoardDir, { recursive: true });
    fs.mkdirSync(sharedOutDir, { recursive: true });
    const origPublishedReportRaw = `${JSON.stringify({
      format: 'nightly-rebuild-report/0.1',
      date: '2026-12-07',
      ok: false,
      published: { ok: false, works: [{ id: 'beiming-10s', ok: false, failedFrames: [12] }] },
    }, null, 2)}\n`;
    fs.writeFileSync(path.join(sharedOutDir, 'report.json'), origPublishedReportRaw, 'utf8');
    const baseRedBoard = buildBoard({
      asOf: '2026-12-07',
      rebuild: {
        exact: { passed: 3, total: 4 },
        tolerance: { passed: 2, total: 3 },
        nightlyLegacy: { passed: 2, total: 3 },
      },
      nightlyRebuild: { ...redFullNightly, toleranceStatus: 'fail' },
    });
    const toSave = standalone ? { ...baseRedBoard, standaloneNightlyBoard: true } : baseRedBoard;
    fs.writeFileSync(path.join(redBoardDir, 'board.json'), `${JSON.stringify(toSave, null, 2)}\n`, 'utf8');
    fs.writeFileSync(path.join(redBoardDir, 'history.json'), `${JSON.stringify(baseRedBoard.history, null, 2)}\n`, 'utf8');
    fs.writeFileSync(path.join(redBoardDir, 'index.html'), renderBoardHtml(toSave), 'utf8');

    const probeOverRed = await runNightlyRebuild({
      outDir: sharedOutDir,
      boardOutDir: redBoardDir,
      frames: 3,
      size: [16, 9],
      date: '2026-12-07',
      includePublished: false,
      governanceInput: { commits: [{ sha: 'g1', subject: 'feat ok' }] },
      renderLocked: makeSyntheticRenderer(),
    });
    assert.equal(probeOverRed.ok, true, JSON.stringify(probeOverRed.error));
    assert.equal(probeOverRed.boardPublish.preservedPublishedNightly, true);
    assert.equal(fs.readFileSync(path.join(sharedOutDir, 'report.json'), 'utf8'), origPublishedReportRaw, '复用同一 --out 目录时原已发布作品 report.json 必须逐字节保留');
    assert.equal(fs.existsSync(path.join(sharedOutDir, 'probe-report.json')), true, '探针报告应写入独立的 probe-report.json');
    assert.equal(fs.existsSync(path.join(sharedOutDir, 'probe-report.md')), true, '探针 Markdown 报告应同批写入 probe-report.md');
    assert.equal(fs.existsSync(path.join(sharedOutDir, 'probe-board-controllability.json')), true, '探针看板摘要应同批写入 probe-board-controllability.json');
    const afterBoard = JSON.parse(fs.readFileSync(path.join(redBoardDir, 'board.json'), 'utf8'));
    assert.deepEqual(afterBoard.fourIndicators.controllability.nightlyRebuild, baseRedBoard.fourIndicators.controllability.nightlyRebuild);
    assert.deepEqual(afterBoard.fourIndicators.controllability.rebuild.exact, baseRedBoard.fourIndicators.controllability.rebuild.exact);
    assert.deepEqual(afterBoard.fourIndicators.controllability.rebuild.tolerance, baseRedBoard.fourIndicators.controllability.rebuild.tolerance);
    assert.equal(afterBoard.fourIndicators.controllability.governance.alignmentCommits.totalCount, 1);
    const wallAfter = buildFilmWall({ date: '2026-12-07', films: [], scoreboard: afterBoard });
    assert.match(wallAfter.fourIndicators.controllability.display, /红灯/);

    // 紧接去掉治理参数重跑 --probe-only 并触发红灯：三份探针文件（probe-report.json / .md / probe-board-controllability.json）必须同批刷新为红灯且原 report.json 仍逐字节保留
    const probeRedAfterGreen = await runNightlyRebuild({
      outDir: sharedOutDir,
      boardOutDir: redBoardDir,
      frames: 3,
      size: [16, 9],
      date: '2026-12-07',
      includePublished: false,
      writeMarkdown: false,
      writeBoardExtra: false,
      renderLocked: (_film, _lock, info) => ({
        frames: [
          { frame: 0, width: 16, height: 9, color: new Float32Array(16 * 9 * 4).fill(info.run === 1 ? 0.2 : 0.9) },
          { frame: 1, width: 16, height: 9, color: new Float32Array(16 * 9 * 4).fill(0.2) },
          { frame: 2, width: 16, height: 9, color: new Float32Array(16 * 9 * 4).fill(0.2) },
        ],
        deliverables: {},
      }),
    });
    assert.equal(probeRedAfterGreen.ok, false);
    assert.equal(fs.readFileSync(path.join(sharedOutDir, 'report.json'), 'utf8'), origPublishedReportRaw);
    const probeJsonRed = JSON.parse(fs.readFileSync(path.join(sharedOutDir, 'probe-report.json'), 'utf8'));
    const probeBcRed = JSON.parse(fs.readFileSync(path.join(sharedOutDir, 'probe-board-controllability.json'), 'utf8'));
    const probeMdRed = fs.readFileSync(path.join(sharedOutDir, 'probe-report.md'), 'utf8');
    assert.equal(probeJsonRed.ok, false);
    assert.equal(probeBcRed.nightlyRebuild.ok, false);
    assert.match(probeMdRed, /未通过|红灯|失败/);
  }

  // 同日早期失败的已发布作品夜跑（published-rebuild 与 full-pipeline 两种模式、无 published 字段且看板尚未落盘）：复用 --out 跑 --probe-only 不得覆盖原 report.json
  for (const earlyMode of ['published-rebuild', 'full-pipeline']) {
    const earlyFailOut = path.join(dir, `early-fail-${earlyMode}-out`);
    fs.mkdirSync(earlyFailOut, { recursive: true });
    const earlyFailRaw = `${JSON.stringify({
      format: 'nightly-rebuild-report/0.1',
      mode: earlyMode,
      date: '2026-12-07',
      ok: false,
      exitCode: 3,
    }, null, 2)}\n`;
    fs.writeFileSync(path.join(earlyFailOut, 'report.json'), earlyFailRaw, 'utf8');
    const probeOverEarlyFail = await runNightlyRebuild({
      outDir: earlyFailOut,
      boardOutDir: path.join(dir, `fresh-board-${earlyMode}`),
      frames: 3,
      size: [16, 9],
      date: '2026-12-07',
      includePublished: false,
      renderLocked: makeSyntheticRenderer(),
    });
    assert.equal(probeOverEarlyFail.ok, true, JSON.stringify(probeOverEarlyFail.error));
    assert.equal(fs.readFileSync(path.join(earlyFailOut, 'report.json'), 'utf8'), earlyFailRaw);
    assert.equal(fs.existsSync(path.join(earlyFailOut, 'probe-report.json')), true);
    assert.equal(fs.existsSync(path.join(earlyFailOut, 'probe-report.md')), true);
    assert.equal(fs.existsSync(path.join(earlyFailOut, 'probe-board-controllability.json')), true);
  }

  // 成片墙展示纯探针绿灯时明确标注「仅探针」
  const probeBoardObj = buildBoard({ asOf: '2026-12-07', nightlyRebuild: probeGovRes.boardControllability.nightlyRebuild });
  const probeWall = buildFilmWall({ date: '2026-12-07', films: [], scoreboard: probeBoardObj });
  assert.match(probeWall.fourIndicators.controllability.display, /夜间重建 通过（仅探针）/);

  // 全角路径 ／tmp／job、TAB 分隔绝对路径与全部 C0 控制字符（含 BEL/TAB/LF/CR）脱敏/规范化；内网/回环（含 TAB 与中文句号）/大写 HTTPS 签名链必退出 2
  const fullWidthOut = path.join(dir, 'nightly-fullwidth-path');
  const tabAbsPath = `read\t${['', 'srv', 'review', 'customer-assets'].join('/')}`;
  const fullWidthRes = await runNightlyRebuild({
    outDir: fullWidthOut,
    frames: 3,
    size: [16, 9],
    date: '2026-12-07',
    includePublished: false,
    governanceInput: {
      entries: [
        { id: 'chg-fw', date: '2026-12-07', contract: 'source', kind: 'optional', summary: '读取 ／tmp／job 失败' },
        { id: 'chg-bel', date: '2026-12-07', contract: 'source', kind: 'optional', summary: '正常\u0007\t\r\n变更说明' },
        { id: 'chg-tab-path', date: '2026-12-07', contract: 'source', kind: 'optional', summary: tabAbsPath },
      ],
    },
    renderLocked: makeSyntheticRenderer(),
  });
  assert.equal(fullWidthRes.ok, true, JSON.stringify(fullWidthRes.error));
  assert.equal(fullWidthRes.governance.breakingChanges.entries[0].summary, '<路径已隐去>');
  assert.equal(fullWidthRes.governance.breakingChanges.entries[1].summary, '正常 变更说明');
  assert.equal(fullWidthRes.governance.breakingChanges.entries[2].summary, '<路径已隐去>');
  // eslint-disable-next-line no-control-regex
  assert.equal(/[\u0000-\u001F\u007F]/.test(fullWidthRes.governance.breakingChanges.entries[1].summary), false);
  assert.match(fs.readFileSync(path.join(fullWidthOut, 'report.md'), 'utf8'), /未跑已发布作品（仅探针）/);
  assert.doesNotMatch(fs.readFileSync(path.join(fullWidthOut, 'report.md'), 'utf8'), /本晚已全量覆盖/);

  // 仅用于计数的 git 提交标题包含 http://localhost:8080 时不得误拦截 --governance 正常更新
  const commitWithUrlRes = await runNightlyRebuild({
    outDir: path.join(dir, 'commit-localhost-out'),
    frames: 3,
    size: [16, 9],
    date: '2026-12-07',
    includePublished: false,
    collectGovernance: true,
    readGitCommits: () => [{ sha: 'c1', subject: 'fix: local preview at http://localhost:8080' }],
    renderLocked: makeSyntheticRenderer(),
  });
  assert.equal(commitWithUrlRes.ok, true, JSON.stringify(commitWithUrlRes.error));
  assert.equal(commitWithUrlRes.governance.alignmentCommits.totalCount, 1);
  const rFwImport = spawnSync(
    process.execPath,
    [boardCli, 'build', '--as-of', '2026-12-07', '--out-dir', path.join(dir, 'board-from-fw'), '--nightly-report', path.join(fullWidthOut, 'report.json')],
    { encoding: 'utf8', timeout: 30_000 },
  );
  assert.equal(rFwImport.status, 0, `全角路径脱敏后报告应能导入看板：${rFwImport.stderr}`);

  const intranetHttpUrl = `http://${['10', '20', '30', '40'].join('.')}:8080/internal`;
  const loopbackHttpUrl = `http://${['127', '0', '0', '1'].join('.')}:9000/job`;
  const upperSignedUrl = `HTTPS://example.com/obj?${'X-Amz-Signature'}=deadbeef123456`;
  const tabSignedUrl = `HTTPS://example.com/obj?\t${'X-Amz-Signature'}=deadbeef123456`;
  for (const leakSummary of [
    `触发自 ${intranetHttpUrl}`,
    `回调 ${loopbackHttpUrl}`,
    '服务在 http://localhost:8080。',
    'callback\thttp://localhost:8080。',
    `下载自 ${upperSignedUrl}`,
    `含制表符签名 ${tabSignedUrl}`,
    `隐蔽 http://${['10', '20', '\u000730', '40'].join('.')}/api`,
  ]) {
    const leakRes = await runNightlyRebuild({
      outDir: sentinelOut,
      date: '2026-12-07',
      includePublished: false,
      governanceInput: {
        entries: [{ id: 'chg-leak', date: '2026-12-07', contract: 'source', kind: 'optional', summary: leakSummary }],
      },
      renderLocked: makeSyntheticRenderer(),
    });
    assert.equal(leakRes.exitCode, 2, `应拦截泄露摘要：${leakSummary}`);
    assert.equal(leakRes.error.code, 'usage.invalid-governance-input');
  }

  // signed-urls.mjs 独立 list 与 strip 演练对大写 HTTPS:// 签名链同样命中并可剥离
  const signedToolRepo = path.join(dir, 'signed-urls-upper-repo');
  fs.mkdirSync(signedToolRepo, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: signedToolRepo });
  const upperSampleFile = path.join(signedToolRepo, 'note.md');
  fs.writeFileSync(upperSampleFile, `见 ${upperSignedUrl}\n`, 'utf8');
  spawnSync('git', ['add', 'note.md'], { cwd: signedToolRepo });
  const signedCli = path.join(REPO, 'tools/compliance/signed-urls.mjs');
  const rSignedList = spawnSync(process.execPath, [signedCli, 'list', '--root', signedToolRepo, '--json'], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(rSignedList.status, 0, rSignedList.stderr);
  const listEnv = JSON.parse(rSignedList.stdout);
  assert.equal(listEnv.result.count, 1, 'signed-urls list 必须命中大写 HTTPS:// 签名链接');
  const rSignedStrip = spawnSync(process.execPath, [signedCli, 'strip', '--path', 'note.md', '--root', signedToolRepo, '--json'], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(rSignedStrip.status, 0, rSignedStrip.stderr);
  const stripEnv = JSON.parse(rSignedStrip.stdout);
  assert.equal(stripEnv.result.written, false);
  assert.equal(stripEnv.result.files.length, 1);
  assert.equal(stripEnv.result.files[0].removed, 1, 'signed-urls strip 演练必须剥离大写 HTTPS:// 签名链接');

  // --board-out 指向普通文件、已有只读目录、不可写父目录下尚不存在的目录、或其 index.html 为软链/目录时，均返回 exitCode 2（usage.invalid-board-out）并保留原 report.json
  const boardAsFile = path.join(dir, 'board-is-file.txt');
  fs.writeFileSync(boardAsFile, 'not-a-dir', 'utf8');
  const fileBoardRes = await runNightlyRebuild({
    outDir: sentinelOut,
    boardOutDir: boardAsFile,
    frames: 3,
    size: [16, 9],
    date: '2026-12-07',
    includePublished: false,
    renderLocked: makeSyntheticRenderer(),
  });
  assert.equal(fileBoardRes.exitCode, 2);
  assert.equal(fileBoardRes.error.code, 'usage.invalid-board-out');
  assert.equal(fs.readFileSync(sentinelFile, 'utf8'), '{"sentinel":true}\n');

  if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
    const roParent = path.join(dir, 'ro-board-parent');
    fs.mkdirSync(roParent, { mode: 0o555 });
    t.after(() => { try { fs.chmodSync(roParent, 0o755); } catch {} });
    for (const roTarget of [roParent, path.join(roParent, 'cannot-create-board')]) {
      const roRes = await runNightlyRebuild({
        outDir: sentinelOut,
        boardOutDir: roTarget,
        frames: 3,
        size: [16, 9],
        date: '2026-12-07',
        includePublished: false,
        renderLocked: makeSyntheticRenderer(),
      });
      assert.equal(roRes.exitCode, 2);
      assert.equal(roRes.error.code, 'usage.invalid-board-out');
      assert.equal(fs.readFileSync(sentinelFile, 'utf8'), '{"sentinel":true}\n');
    }
  }

  // CLI 无治理参数传 --probe-only --board-out（本机具备无头浏览器时）默认产出三份探针报告文件
  const { browserOk } = await import(pathToFileURL(path.join(REPO, 'tests', 'ci', 'browser.mjs')).href);
  if (browserOk) {
    const cliProbeOut = path.join(dir, 'cli-probe-board-out-reports');
    const cliProbeBoard = path.join(dir, 'cli-probe-board-dir');
    const rCliProbe = spawnSync(process.execPath, [
      REBUILD_CLI, '--probe-only', '--frames', '1', '--date', '2026-12-07',
      '--out', cliProbeOut, '--board-out', cliProbeBoard, '--json',
    ], { cwd: REPO, encoding: 'utf8', timeout: 60_000 });
    assert.equal(rCliProbe.status, 0, rCliProbe.stderr);
    assert.equal(fs.existsSync(path.join(cliProbeOut, 'report.json')), true);
    assert.equal(fs.existsSync(path.join(cliProbeOut, 'report.md')), true);
    assert.equal(fs.existsSync(path.join(cliProbeOut, 'board-controllability.json')), true);
  }

  // --board-out 中 index.html 为软链或目录时，必须返回 exitCode 2（usage.invalid-board-out）并逐字节保留原 --out/report.json
  for (const kind of ['symlink', 'dir']) {
    const badBoardDir = path.join(dir, `bad-board-${kind}`);
    fs.mkdirSync(badBoardDir, { recursive: true });
    const badIndex = path.join(badBoardDir, 'index.html');
    if (kind === 'symlink') {
      const dummyHtml = path.join(dir, 'dummy.html');
      fs.writeFileSync(dummyHtml, '<html/>', 'utf8');
      fs.symlinkSync(dummyHtml, badIndex);
    } else {
      fs.mkdirSync(badIndex);
    }
    const badBoardRes = await runNightlyRebuild({
      outDir: sentinelOut,
      boardOutDir: badBoardDir,
      frames: 3,
      size: [16, 9],
      date: '2026-12-07',
      includePublished: false,
      renderLocked: makeSyntheticRenderer(),
    });
    assert.equal(badBoardRes.exitCode, 2);
    assert.equal(badBoardRes.error.code, 'usage.invalid-board-out');
    assert.equal(fs.readFileSync(sentinelFile, 'utf8'), '{"sentinel":true}\n');
  }

  const badSurrogateSnap = structuredClone(validSnap);
  badSurrogateSnap.breakingChanges.entries = [{ id: 'bad', date: '2026-12-07', contract: 'source', kind: 'optional', summary: 'bad\uD800text' }];
  const surrogateRes = await runNightlyRebuild({
    outDir: sentinelOut,
    date: '2026-12-07',
    governance: badSurrogateSnap,
    renderLocked: makeSyntheticRenderer(),
  });
  assert.equal(surrogateRes.exitCode, 2);
  assert.equal(surrogateRes.error.code, 'usage.invalid-governance-input');

  // appendControllabilityRow 锁内软链防跟随
  const { appendControllabilityRow, buildControllabilityRow } = await import(pathToFileURL(path.join(REPO, 'beiming/verify/controllability.mjs')).href);
  const symJsonlTarget = path.join(dir, 'jsonl-victim.txt');
  fs.writeFileSync(symJsonlTarget, 'keep-jsonl\n', 'utf8');
  const symJsonl = path.join(dir, 'sym-controllability.jsonl');
  fs.symlinkSync(symJsonlTarget, symJsonl);
  const fakeRow = buildControllabilityRow({
    filmId: 'probe',
    recordedAt: '2026-12-07T00:00:00Z',
    rebuild: {
      format: 'rebuild-regression/0.1',
      filmId: 'probe',
      pass: true,
      reason: 'ok',
      tier: 'hash-same-machine',
      gate: { psnrMinDb: 50, maxDiffFrac: 0.001, diffLevel: 5 / 255 },
      rev: 0,
      lockCheck: 'full',
      totalFrames: 1,
      identicalFrames: 1,
      failedFrames: [],
      mismatchedDeliverables: [],
      worstPsnrDb: Infinity,
      worstFracGt5: 0,
    },
  });
  await assert.rejects(() => appendControllabilityRow(symJsonl, fakeRow), (e) => e?.code === 'usage.invalid-out' || e?.code === 'ELOOP');
  assert.equal(fs.readFileSync(symJsonlTarget, 'utf8'), 'keep-jsonl\n');
  assert.equal(fs.readFileSync(sentinelFile, 'utf8'), '{"sentinel":true}\n');
});

test('evaluateIntegrationTestJson：判红时必须带上经脱敏的真实诊断，不再黑盒吞错', async () => {
  const { evaluateIntegrationTestJson } = await import(pathToFileURL(REBUILD_CLI).href);

  // 1. stdout 不是合法 JSON：把 stdout 末尾与 stderr 末尾都带进 message，且本机绝对路径要脱敏
  const polluted = '::error title=环境缺依赖：audio%3Apython::缺 numpy\n{"schemaVersion":1,';
  const invalid = evaluateIntegrationTestJson(polluted, 3, {
    rawStderr: `Traceback (most recent call last):\n  File "/home/runner/work/beiming-engine/engine/audio/test_audio.py", line 3\nModuleNotFoundError: No module named 'numpy'`,
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'stage.integration-tests.invalid-json');
  assert.match(invalid.message, /输出不是合法 JSON（exit 3）/);
  assert.match(invalid.message, /诊断：/);
  assert.match(invalid.message, /stdout 末尾（无法解析）/);
  assert.match(invalid.message, /stderr 末尾：/);
  assert.match(invalid.message, /No module named 'numpy'/, '真实根因必须保留');
  assert.doesNotMatch(invalid.message, /\/home\/runner\/work/, '本机绝对路径必须脱敏');

  // 2. 合法 JSON 但有 env / fail 域：信封 error、缺依赖、失败项都要看得见
  const envJson = JSON.stringify({
    summary: { suites: 2, ran: 2, skippedSuites: 0, pass: 3, fail: 41 },
    error: { code: 'DEPS_MISSING', message: 'audio:python 缺依赖 numpy', hint: '运行 npm run setup' },
    warnings: ['audio:python 已跳过：缺少 numpy'],
    suites: [
      { id: 'ci', domain: 'ci', status: 'pass', counts: { pass: 3, fail: 0 } },
      {
        id: 'audio:python', domain: 'audio', status: 'env', counts: { pass: 0, fail: 41 },
        skipReason: 'Python 解释器 python3（3.12.3）缺 numpy：运行 npm run setup',
        missingDeps: ['numpy'],
        failures: [{ name: 'tests/audio/test_dep_missing_sample.py', message: "ModuleNotFoundError: No module named 'numpy'" }],
      },
    ],
  });
  const failed = evaluateIntegrationTestJson(envJson, 3);
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'stage.integration-tests.failed');
  assert.match(failed.message, /audio:python\[env\]/);
  assert.match(failed.message, /信封 error=DEPS_MISSING/);
  assert.match(failed.message, /缺依赖：numpy/);
  assert.match(failed.message, /失败项：tests\/audio\/test_dep_missing_sample\.py/);

  // 3. 诊断过长时截断，不把 report.json 撑爆
  const huge = evaluateIntegrationTestJson('x'.repeat(50_000), 3, { rawStderr: 'y'.repeat(50_000) });
  assert.equal(huge.code, 'stage.integration-tests.invalid-json');
  assert.ok(huge.message.length < 4000, `诊断要截断，实际 ${huge.message.length} 字符`);

  // 4. 绿灯路径不受影响
  const allPass = JSON.stringify({
    summary: { suites: 1, ran: 1, skippedSuites: 0, pass: 10, fail: 0 },
    suites: [{ id: 'ci', domain: 'ci', status: 'pass', counts: { pass: 10, fail: 0 } }],
  });
  const ok = evaluateIntegrationTestJson(allPass, 0);
  assert.equal(ok.ok, true);
  assert.equal(ok.code, null);
  assert.doesNotMatch(ok.message, /诊断：/);
});

test('report.md：多行诊断折成一行，告警与阶段清单表格不留残行', () => {
  const multi = '第 1 行 CUDA_ERROR_OUT_OF_MEMORY\n第 2 行 | Nothing was written\r\n第 3 行';
  const flat = '第 1 行 CUDA_ERROR_OUT_OF_MEMORY 第 2 行 \\| Nothing was written 第 3 行';
  const md = renderNightlyMarkdownReport({
    ok: false, exitCode: 4, date: '2026-12-06', createdAt: '2026-12-06T02:00:00Z',
    alerts: [{ severity: 'blocking', source: 'style:node', code: 'TESTS_FAILED', message: multi }],
    pipeline: { stages: [{ order: 1, id: 'tests', label: '全量测试', blocking: true, status: 'fail', wallMs: 1000, summary: multi }] },
  });
  assert.ok(md.includes(`\`TESTS_FAILED\`：${flat}\n`), md);
  const table = md.slice(md.indexOf('| 顺序 | 阶段'));
  const rows = table.slice(0, table.indexOf('\n\n')).trimEnd().split('\n');
  assert.equal(rows.length, 3, rows.join('\n'));
  assert.ok(rows[2].endsWith(`| ${flat} |`), rows[2]);
  for (const row of rows) assert.match(row, /^\|.*\|$/, `表格残行：${row}`);
  assert.equal(md.split('\n').filter(line => /^(?:第 \d 行|.*\r$)/.test(line)).length, 0, '多行诊断不得在 Markdown 里另起一行');
});
