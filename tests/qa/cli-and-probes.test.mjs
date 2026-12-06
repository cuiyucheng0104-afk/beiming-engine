// QA 页面启动参数、FFmpeg 探测与 CLI 边界（帮助优先、-- 分隔符、信号终止信封）回归测试。
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, CLI, tmp, cleanup } from './helpers.mjs';
import { parseArgs, installSignalHandlers, onCleanup, EXIT } from '../../tools/qa/lib/cli-kit.mjs';
import { chromeArgs as gpuChromeArgs } from '../../engine/render/lib/gpu.mjs';

after(cleanup);
let dir;
before(() => { dir = tmp(); });

function preloadFor(hookFile) {
  const register = `import { register } from 'node:module'; register(${JSON.stringify(pathToFileURL(hookFile).href)});`;
  return '--import=data:text/javascript;base64,' + Buffer.from(register).toString('base64');
}

// chromeArgs 按真实的 process.platform 与 /.dockerenv 判容器：测试自己跑在 Linux 容器里时，宿主测试进程算出来的
// gpuChromeArgs('metal') 会多出沙盒参数，而子进程把 platform 换成 darwin 后不会。期望值同样放在指定平台下算，不依赖宿主环境。
function chromeArgsOn(platform, angle) {
  const desc = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  try { return gpuChromeArgs(angle); } finally { Object.defineProperty(process, 'platform', desc); }
}

test('page.mjs：Windows 默认 vulkan 并禁用加速 2D 画布，Linux 容器补沙盒参数，非法 BEIMING_ANGLE 报用法错误', () => {
  const pageDir = path.join(dir, 'fake-page');
  fs.mkdirSync(pageDir, { recursive: true });
  fs.writeFileSync(path.join(pageDir, 'index.html'), '<script>window.DUR=1;window.render=()=>{};window.READY=true;</script>');

  const hookFile = path.join(dir, 'pw-hook.mjs');
  fs.writeFileSync(hookFile, `
export async function resolve(specifier, context, next) {
  if (specifier === 'playwright-core') {
    const src = \`
      export const chromium = {
        async launch(opts) {
          globalThis.__LAUNCH_CALLS = globalThis.__LAUNCH_CALLS || [];
          globalThis.__LAUNCH_CALLS.push(opts);
          return {
            async newPage() {
              return {
                on() {},
                async route() {},
                async addInitScript() {},
                async goto() {},
                async evaluate(fn) {
                  const s = String(fn);
                  if (s.includes('window.READY')) return true;
                  return { dur: 1, hasRender: true, hasTexts: false, gpu: 'stub', viewport: [320, 180] };
                },
              };
            },
            async close() {},
          };
        },
      };
    \`;
    return { url: 'data:text/javascript,' + encodeURIComponent(src), shortCircuit: true };
  }
  return next(specifier, context);
}
`);

  const script = `
    import { openPage } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'tools/qa/lib/page.mjs')).href)};
    const root = ${JSON.stringify(dir)};
    const pageDir = ${JSON.stringify(pageDir)};
    const runCase = async ({ platform, angle, rootUid }) => {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true });
      if (rootUid) Object.defineProperty(process, 'getuid', { value: () => 0, configurable: true });
      else Object.defineProperty(process, 'getuid', { value: () => 1000, configurable: true });
      if (angle === undefined) delete process.env.BEIMING_ANGLE;
      else process.env.BEIMING_ANGLE = angle;
      globalThis.__LAUNCH_CALLS = [];
      try {
        const h = await openPage({ root, pageDir, width: 320, height: 180, fps: 24 });
        await h.close();
        return { ok: true, args: globalThis.__LAUNCH_CALLS[0]?.args || null };
      } catch (e) {
        return { ok: false, name: e.name, code: e.code, exitCode: e.exitCode, message: e.message, launched: globalThis.__LAUNCH_CALLS.length };
      }
    };
    const out = {
      winDefault: await runCase({ platform: 'win32' }),
      linuxContainerVulkan: await runCase({ platform: 'linux', angle: 'vulkan', rootUid: true }),
      darwinBadAngle: await runCase({ platform: 'darwin', angle: 'vulkan' }),
      darwinDefault: await runCase({ platform: 'darwin' }),
    };
    process.stdout.write(JSON.stringify(out));
  `;

  const r = spawnSync(process.execPath, [preloadFor(hookFile), '--input-type=module', '-e', script], {
    cwd: ROOT, encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  const res = JSON.parse(r.stdout);

  assert.equal(res.winDefault.ok, true, JSON.stringify(res.winDefault));
  assert.ok(res.winDefault.args.includes('--use-angle=vulkan'), `Windows 默认应启用 vulkan，实际：${JSON.stringify(res.winDefault.args)}`);
  assert.ok(res.winDefault.args.includes('--disable-accelerated-2d-canvas'), `vulkan 下应禁用加速 2D 画布，实际：${JSON.stringify(res.winDefault.args)}`);

  assert.equal(res.linuxContainerVulkan.ok, true, JSON.stringify(res.linuxContainerVulkan));
  for (const flag of ['--use-angle=vulkan', '--disable-accelerated-2d-canvas', '--no-sandbox', '--disable-dev-shm-usage']) {
    assert.ok(res.linuxContainerVulkan.args.includes(flag), `Linux 容器 vulkan 缺少 ${flag}，实际：${JSON.stringify(res.linuxContainerVulkan.args)}`);
  }

  assert.equal(res.darwinBadAngle.ok, false, 'macOS 传 BEIMING_ANGLE=vulkan 应拒绝启动');
  assert.equal(res.darwinBadAngle.code, 'usage.angle');
  assert.equal(res.darwinBadAngle.exitCode, EXIT.USAGE);
  assert.equal(res.darwinBadAngle.launched, 0, '非法 ANGLE 不应调用 chromium.launch');

  assert.equal(res.darwinDefault.ok, true, JSON.stringify(res.darwinDefault));
  assert.deepEqual(res.darwinDefault.args, chromeArgsOn('darwin', 'metal'));
  for (const flag of ['--no-sandbox', '--disable-dev-shm-usage']) {
    assert.ok(!res.darwinDefault.args.includes(flag), `macOS 不补容器沙盒参数 ${flag}，实际：${JSON.stringify(res.darwinDefault.args)}`);
  }
});

test('proc.mjs：git 构建按 libavcodec 主版本拦截低版本 FFmpeg 并放行 7+ 且不误报警告', () => {
  const hookFile = path.join(dir, 'proc-git-hook.mjs');
  const fakeFilters = 'Filters:\n  T.. = Timeline support\n  ..C ebur128           A->N       EBU R128\n  T.C scale             V->V       Scale\n';
  fs.writeFileSync(hookFile, `
export async function resolve(specifier, context, next) {
  const resolved = await next(specifier, context);
  if (/\\/engine\\/render\\/lib\\/qa-process\\.mjs$/.test(resolved.url)) {
    const orig = JSON.stringify(resolved.url + '?orig');
    const filtersText = ${JSON.stringify(fakeFilters)};
    const src = \`
      export { tail, INSTALL_HINT, tool, trackChild, killChildren } from \${orig};
      export async function run(cmd, args) {
        globalThis.__RUN_CALLS = globalThis.__RUN_CALLS || [];
        globalThis.__RUN_CALLS.push({ cmd, args });
        const mode = globalThis.__FFMPEG_MODE;
        if (args.includes('-filters')) {
          return { code: 0, stdout: Buffer.from(\${JSON.stringify(filtersText)}), stderr: '' };
        }
        if (String(cmd).includes('ffprobe')) {
          return { code: 0, stdout: Buffer.from('ffprobe version 8.0.1'), stderr: '' };
        }
        return { code: 0, stdout: Buffer.from(mode.versionOut), stderr: '' };
      }
    \`;
    return { url: 'data:text/javascript,' + encodeURIComponent(src), shortCircuit: true };
  }
  return next(specifier, context);
}
`);

  const script = `
    const procUrl = ${JSON.stringify(pathToFileURL(path.join(ROOT, 'tools/qa/lib/proc.mjs')).href)};
    const runMode = async (id, versionOut, env = {}) => {
      if (env.FFMPEG === undefined) delete process.env.FFMPEG; else process.env.FFMPEG = env.FFMPEG;
      if (env.FFPROBE === undefined) delete process.env.FFPROBE; else process.env.FFPROBE = env.FFPROBE;
      globalThis.__FFMPEG_MODE = { versionOut };
      globalThis.__RUN_CALLS = [];
      const mod = await import(procUrl + '?case=' + id);
      try {
        const res = await mod.requireFfmpeg(['ebur128', 'scale']);
        return { id, ok: true, version: res.version, major: res.major, warnings: res.warnings, calls: globalThis.__RUN_CALLS };
      } catch (e) {
        return { id, ok: false, code: e.code, exitCode: e.exitCode, message: e.message, calls: globalThis.__RUN_CALLS };
      }
    };

    const out = {
      git6: await runMode('git6', 'ffmpeg version N-112345-gabcdef Copyright (c) 2000-2023\\nlibavcodec     60. 31.102 / 60. 31.102\\n', { FFMPEG: '/fake/ffmpeg-git6', FFPROBE: '/fake/ffprobe-git6' }),
      dateGit6: await runMode('dateGit6', 'ffmpeg version 2024-01-01-git-abcdef Copyright\\nlibavcodec     60. 31.102 / 60. 31.102\\n', { FFMPEG: '/fake/ffmpeg-date6', FFPROBE: '/fake/ffprobe-date6' }),
      git7: await runMode('git7', 'ffmpeg version N-118000-g1234abcd Copyright\\nlibavcodec     61. 31.100 / 61. 31.100\\n', { FFMPEG: '/fake/ffmpeg-git7', FFPROBE: '/fake/ffprobe-custom' }),
      rel8: await runMode('rel8', 'ffmpeg version 8.0.1 Copyright\\nlibavcodec     62. 11.100 / 62. 11.100\\n', { FFMPEG: '/fake/ffmpeg-rel8', FFPROBE: '/fake/ffprobe-rel8' }),
    };
    process.stdout.write(JSON.stringify(out));
  `;

  const r = spawnSync(process.execPath, [preloadFor(hookFile), '--input-type=module', '-e', script], {
    cwd: ROOT, encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  const res = JSON.parse(r.stdout);

  assert.equal(res.git6.ok, false, `FFmpeg 6 git 构建应被拦截，实际：${JSON.stringify(res.git6)}`);
  assert.equal(res.git6.code, 'env.ffmpeg-old');
  assert.equal(res.git6.exitCode, EXIT.ENV);

  assert.equal(res.dateGit6.ok, false, `日期型 FFmpeg 6 git 构建应被拦截，实际：${JSON.stringify(res.dateGit6)}`);
  assert.equal(res.dateGit6.code, 'env.ffmpeg-old');
  assert.equal(res.dateGit6.exitCode, EXIT.ENV);

  assert.equal(res.git7.ok, true, JSON.stringify(res.git7));
  assert.equal(res.git7.major, 7, 'libavcodec 61 应换算为 FFmpeg 主版本 7');
  assert.deepEqual(res.git7.warnings, [], '能按 libavcodec 推出主版本时不应发出无法读出版本号的警告');
  assert.ok(res.git7.calls.some(c => c.cmd === '/fake/ffprobe-custom'), '应按 FFPROBE 环境变量调用 ffprobe');

  assert.equal(res.rel8.ok, true, JSON.stringify(res.rel8));
  assert.equal(res.rel8.major, 8);
  assert.equal(res.rel8.version, '8.0.1');
  assert.deepEqual(res.rel8.warnings, []);
});

test('proc.mjs：按 ffmpegBins 统一口径解析 FFMPEG / FFPROBE（去空白、空白回退）', () => {
  const script = `
    import { tool } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'tools/qa/lib/proc.mjs')).href)};
    const checkBins = (ff, fp) => {
      if (ff === undefined) delete process.env.FFMPEG; else process.env.FFMPEG = ff;
      if (fp === undefined) delete process.env.FFPROBE; else process.env.FFPROBE = fp;
      return { ffmpeg: tool('ffmpeg'), ffprobe: tool('ffprobe') };
    };
    process.stdout.write(JSON.stringify({
      trimmed: checkBins(' /opt/custom/ffmpeg ', ' /opt/custom/ffprobe '),
      blank: checkBins('   ', '   '),
      unset: checkBins(undefined, undefined),
    }));
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const res = JSON.parse(r.stdout);
  assert.deepEqual(res.trimmed, { ffmpeg: '/opt/custom/ffmpeg', ffprobe: '/opt/custom/ffprobe' });
  assert.deepEqual(res.blank, { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' });
  assert.deepEqual(res.unset, { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' });
});

test('CLI 帮助优先：--json --help、子命令配未知选项加 --help/-h、plates 缺文件加 --help 均打印用法退出 0；-- 后 --help 当位置参数', () => {
  const cases = [
    [['--json', '--help'], /用法：node tools\/qa\/cli\.mjs <子命令>/],
    [['--json', '-h'], /用法：node tools\/qa\/cli\.mjs <子命令>/],
    [['--no-such-flag', '--help'], /用法：node tools\/qa\/cli\.mjs <子命令>/],
    [['delivery', '--unknown', '--help'], /用法：node tools\/qa\/cli\.mjs delivery/],
    [['delivery', '--unknown', '-h'], /用法：node tools\/qa\/cli\.mjs delivery/],
    [['delivery', '--json', '--unknown', '--help'], /用法：node tools\/qa\/cli\.mjs delivery/],
    [['plates', path.join(dir, 'missing-plate.png'), '--help'], /用法：node tools\/qa\/cli\.mjs plates/],
  ];
  for (const [args, pattern] of cases) {
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, `${args.join(' ')} 应退出 0，实际 ${r.status}，stderr：${r.stderr}`);
    assert.match(r.stdout, pattern, `${args.join(' ')} 应输出用法`);
    assert.throws(() => JSON.parse(r.stdout), `${args.join(' ')} 打印帮助时不应输出 JSON 信封`);
  }

  // `--` 之后的 `--help` 是位置参数（成片文件名），不能误判为帮助开关
  const afterDelim = spawnSync(process.execPath, [CLI, 'delivery', '--json', '--', '--help'], { cwd: dir, encoding: 'utf8' });
  assert.equal(afterDelim.status, 2, `delivery --json -- --help 应退出 2，实际 ${afterDelim.status}`);
  const env = JSON.parse(afterDelim.stdout);
  assert.equal(env.exitCode, 2);
  assert.equal(env.error.code, 'usage.no-file');
});

test('参数分隔符：--profile -- a.mp4 不把 -- 吃成选项值，报 usage.missing-value 退出 2；-- 后位置参数保留', () => {
  const spec = { options: { '--profile': { type: 'string' }, '--json': { type: 'boolean' } }, positionals: { min: 0, max: 1 } };
  assert.throws(
    () => parseArgs(['--profile', '--', 'a.mp4'], spec),
    e => e?.code === 'usage.missing-value' && e?.exitCode === EXIT.USAGE,
    '--profile 紧跟 -- 时必须报 usage.missing-value',
  );
  assert.deepEqual(
    parseArgs(['--profile', 'web-1080p24', '--', '-dash-file.mp4'], spec),
    { opts: { profile: 'web-1080p24', json: false }, positionals: ['-dash-file.mp4'] },
  );

  const r = spawnSync(process.execPath, [CLI, 'delivery', '--json', '--profile', '--', 'a.mp4'], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 2, r.stderr);
  const env = JSON.parse(r.stdout);
  assert.equal(env.exitCode, 2);
  assert.equal(env.error?.code, 'usage.missing-value', `应报 usage.missing-value，实际：${JSON.stringify(env.error)}`);
});

test('信号终止信封（单测）：installSignalHandlers 在 --json 模式下清理并写出信号终止信封', async () => {
  let cleaned = false;
  const unhook = onCleanup(() => { cleaned = true; });
  const chunks = [];
  const fakeStdout = {
    write(chunk, cb) {
      if (chunk) chunks.push(String(chunk));
      if (typeof cb === 'function') queueMicrotask(cb);
      return true;
    },
  };
  let exitedWith = null;
  const done = new Promise(resolve => {
    const uninstall = installSignalHandlers({
      json: true,
      command: 'qa delivery',
      stdout: fakeStdout,
      exit(code) {
        exitedWith = code;
        uninstall?.();
        resolve();
      },
    });
    assert.equal(typeof uninstall, 'function', 'installSignalHandlers 应返回卸载函数以便收尾与测试');
    process.emit('SIGTERM');
  });
  await done;
  unhook();
  assert.equal(cleaned, true, '信号处理应执行已登记清理动作');
  assert.equal(exitedWith, EXIT.SIGTERM);
  const raw = chunks.join('').trim();
  assert.equal(raw.split('\n').length, 1, `stdout 应仅输出一行 JSON 信封，实际：${raw}`);
  const env = JSON.parse(raw);
  assert.equal(env.schemaVersion, 1);
  assert.equal(env.ok, false);
  assert.equal(env.exitCode, EXIT.SIGTERM);
  assert.equal(env.command, 'qa delivery');
  assert.equal(env.error?.code, 'signal.sigterm');
});

test('信号终止信封（真实子进程）：--json 收到 SIGTERM / SIGINT 输出单个终止信封并以 143 / 130 退出', {
  skip: process.platform === 'win32' ? 'Windows 不支持 POSIX SIGTERM/SIGINT 递送' : false,
}, async () => {
  const dummy = path.join(dir, 'dummy.mp4');
  fs.writeFileSync(dummy, 'stub');
  const hookFile = path.join(dir, 'signal-hook.mjs');
  fs.writeFileSync(hookFile, `
export async function resolve(specifier, context, next) {
  const resolved = await next(specifier, context);
  if (/\\/tools\\/qa\\/lib\\/proc\\.mjs$/.test(resolved.url)) {
    const orig = JSON.stringify(resolved.url + '?orig');
    const src = \`
      export * from \${orig};
      export async function requireFfmpeg() {
        return { version: '8.0.1', major: 8, filters: new Set(), banner: 'stub', warnings: [] };
      }
    \`;
    return { url: 'data:text/javascript,' + encodeURIComponent(src), shortCircuit: true };
  }
  if (/\\/tools\\/qa\\/checks\\/delivery\\.mjs$/.test(resolved.url)) {
    const cliKit = JSON.stringify(new URL('../lib/cli-kit.mjs', resolved.url).href);
    const src = \`
      import fs from 'node:fs';
      import { onCleanup } from \${cliKit};
      export async function runDelivery() {
        const marker = process.env.QA_CLEANUP_MARKER;
        if (marker) {
          fs.writeFileSync(marker, 'alive');
          onCleanup(() => { try { fs.unlinkSync(marker); } catch {} });
        }
        const hold = setInterval(() => {}, 60000);
        onCleanup(() => clearInterval(hold));
        process.stderr.write('READY_FOR_SIGNAL' + String.fromCharCode(10));
        await new Promise(() => {});
      }
    \`;
    return { url: 'data:text/javascript,' + encodeURIComponent(src), shortCircuit: true };
  }
  return next(specifier, context);
}
`);

  for (const [sig, wantCode, wantErrCode] of [
    ['SIGTERM', EXIT.SIGTERM, 'signal.sigterm'],
    ['SIGINT', EXIT.SIGINT, 'signal.sigint'],
  ]) {
    const marker = path.join(dir, `cleanup-${sig}.flag`);
    const cp = spawn(process.execPath, [preloadFor(hookFile), CLI, 'delivery', dummy, '--json'], {
      cwd: dir,
      env: { ...process.env, QA_CLEANUP_MARKER: marker },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '', sent = false;
    cp.stdout.on('data', d => { stdout += d.toString('utf8'); });
    cp.stderr.on('data', d => {
      stderr += d.toString('utf8');
      if (!sent && stderr.includes('READY_FOR_SIGNAL')) {
        sent = true;
        cp.kill(sig);
      }
    });
    const code = await new Promise((resolve, reject) => {
      cp.on('error', reject);
      cp.on('close', (c, s) => resolve(c ?? s));
    });
    assert.equal(code, wantCode, `${sig} 应以 ${wantCode} 退出，实际 ${code}，stderr：${stderr}`);
    assert.equal(fs.existsSync(marker), false, `${sig} 退出前应执行清理删除标记文件`);
    const lines = stdout.trim().split('\n').filter(Boolean);
    assert.equal(lines.length, 1, `${sig} 在 --json 模式下 stdout 应恰好有一行信封，实际：${JSON.stringify(stdout)}`);
    const env = JSON.parse(lines[0]);
    assert.equal(env.schemaVersion, 1);
    assert.equal(env.ok, false);
    assert.equal(env.exitCode, wantCode);
    assert.equal(env.command, 'qa delivery');
    assert.equal(env.error?.code, wantErrCode);
  }
});
