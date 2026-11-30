// B 路线原生运行时锁定（engine/native/runtime.mjs）：用假的可执行文件与 VERSION 核对各种不合格情况的退出码；
// RAEA_BIN 写相对路径时解析成绝对路径、之后一律用它（审查 R03）；获取命令不接受许可就拒绝（exit 2）；
// --dest 指向已有内容、又不是 fetch 装的目录时拒绝覆盖（exit 2），失败时 --dest 原样不动。
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { INSTALL_MARK, assertReplaceable, download, extractArchive, loadLock, platformKey, resolveRuntime } from '../../engine/native/runtime.mjs';
import { EXIT, fail } from '../../engine/native/cli.mjs';

const ENTRY = fileURLToPath(new URL('../../engine/native/runtime.mjs', import.meta.url));
const ENTRY_URL = pathToFileURL(ENTRY).href;

// 最小无压缩 ZIP 构造器（仅用于本地夹具，不依赖外部 zip 命令）
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function writeZipFixture(filePath, entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + data.length;
  }
  const cdSize = centrals.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  writeFileSync(filePath, Buffer.concat([...locals, ...centrals, eocd]));
}

const hasUnzip = process.platform !== 'win32' && spawnSync('unzip', ['-v'], { timeout: 5000 }).status === 0;

function fakeRuntime(version = '0.1.4') {
  const dir = mkdtempSync(join(tmpdir(), 'bne-rt-'));
  const exe = join(dir, 'raea', 'bin', process.platform === 'win32' ? 'raea.exe' : 'raea');
  mkdirSync(join(dir, 'raea', 'bin'), { recursive: true });
  mkdirSync(join(dir, 'raea', 'share', 'raea'), { recursive: true });
  writeFileSync(exe, '#!/bin/sh\necho usage\n');
  chmodSync(exe, 0o755);
  writeFileSync(join(dir, 'raea', 'share', 'raea', 'VERSION'), `${version}\n`);
  const sha = createHash('sha256').update(readFileSync(exe)).digest('hex');
  return { dir, exe, sha };
}
const lockWith = binarySha256 => ({ version: '0.1.4', platforms: { [platformKey()]: { binarySha256 } } });

test('锁文件：版本、许可、各平台归档与可执行文件哈希都在', async () => {
  const lock = await loadLock();
  assert.equal(lock.version, '0.1.4');
  assert.match(lock.license, /^FSL-1\.1-ALv2$/);
  for (const k of ['macos-arm64', 'windows-x64', 'linux-x64']) {
    assert.match(lock.platforms[k].sha256, /^[0-9a-f]{64}$/, k);
    assert.match(lock.platforms[k].binarySha256, /^[0-9a-f]{64}$/, k);
  }
  assert.equal(lock.platforms['macos-arm64'].sha256, '41ca0eaa6c2c6613671402836587e1eb83affe3b33ba0cde869fc9d640bbf34b');
  assert.equal(lock.platforms['linux-x64'].sha256, 'e675f2ef9353d02111f8689cd83bc58cf9c85286e869b0bbcbdee6ea7586af55');
  assert.equal(lock.platforms['windows-x64'].sha256, 'fc18058983936620e202e46cb34ba55578e475c59cf6681587aaec71d4ec71f8');
});

test('platformKey', () => {
  assert.equal(platformKey('darwin', 'arm64'), 'macos-arm64');
  assert.equal(platformKey('win32', 'x64'), 'windows-x64');
  assert.equal(platformKey('linux', 'x64'), 'linux-x64');
});

test('没设 RAEA_BIN / 文件不存在 → exit 3，提示下一步', async () => {
  await assert.rejects(resolveRuntime({ env: {}, lock: lockWith(null) }), e => e.exitCode === EXIT.ENV && e.code === 'env.no-runtime' && /fetch --accept-license/.test(e.hint));
  await assert.rejects(resolveRuntime({ env: { RAEA_BIN: '/no/such/raea' }, lock: lockWith(null) }), e => e.exitCode === EXIT.ENV && e.code === 'env.bad-runtime');
});

test('相对路径的 RAEA_BIN 按调用者当前目录解析成绝对路径（R03）', async () => {
  const f = fakeRuntime();
  try {
    const r = await resolveRuntime({ env: { RAEA_BIN: join('raea', 'bin', process.platform === 'win32' ? 'raea.exe' : 'raea') }, cwd: f.dir, lock: lockWith(f.sha) });
    assert.equal(r.exe, f.exe);
    assert.equal(r.verified, true);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('哈希：未锁定的平台记为 unlocked；与锁不符 → exit 3', async () => {
  const f = fakeRuntime();
  try {
    assert.equal((await resolveRuntime({ env: { RAEA_BIN: f.exe }, lock: lockWith(null) })).verified, 'unlocked');
    await assert.rejects(resolveRuntime({ env: { RAEA_BIN: f.exe }, lock: lockWith('0'.repeat(64)) }), e => e.exitCode === EXIT.ENV && e.code === 'env.runtime-hash');
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('版本：不符 → exit 3；BNE_ALLOW_VERSION 显式放行时记为 allowed、不核对哈希', async () => {
  const f = fakeRuntime('0.2.0');
  try {
    await assert.rejects(resolveRuntime({ env: { RAEA_BIN: f.exe }, lock: lockWith(f.sha) }), e => e.exitCode === EXIT.ENV && e.code === 'env.runtime-version');
    assert.equal((await resolveRuntime({ env: { RAEA_BIN: f.exe, BNE_ALLOW_VERSION: '0.2.0' }, lock: lockWith('0'.repeat(64)) })).verified, 'allowed');
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('命令行：fetch 不接受许可 → exit 2；status 没设 RAEA_BIN → exit 3，一行原因加一行下一步', () => {
  const env = { ...process.env };
  delete env.RAEA_BIN;
  const fetch = spawnSync(process.execPath, [ENTRY, 'fetch', '--json'], { encoding: 'utf8', env, timeout: 30000 });
  assert.equal(fetch.status, EXIT.USAGE);
  const j = JSON.parse(fetch.stdout);
  assert.equal(j.error.code, 'usage.license');
  assert.match(j.error.hint, /内部制作层/);
  assert.match(j.error.message, /FSL-1\.1-ALv2/);
  const st = spawnSync(process.execPath, [ENTRY, 'status'], { encoding: 'utf8', env, timeout: 30000 });
  assert.equal(st.status, EXIT.ENV);
  const lines = st.stderr.trim().split('\n');
  assert.equal(lines.length, 2, st.stderr);
  assert.match(lines[0], /^错误\[env\.no-runtime\]/);
  assert.match(lines[1], /^提示：/);
});

test('fetch --dest：已有内容、又不是 fetch 装的目录 → exit 2，一个文件都不动；空目录与上次 fetch 装的目录可以替换', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bne-dest-'));
  try {
    const user = join(dir, 'tools');
    mkdirSync(user);
    writeFileSync(join(user, 'IMPORTANT.txt'), '别删');
    writeFileSync(join(dir, 'fake.tar.gz'), 'not an archive');
    const env = { ...process.env };
    delete env.RAEA_BIN;
    const r = spawnSync(process.execPath, [ENTRY, 'fetch', '--accept-license', '--from', join(dir, 'fake.tar.gz'), '--dest', user, '--json'], { encoding: 'utf8', env, timeout: 30000 });
    assert.equal(r.status, EXIT.USAGE, r.stderr);
    assert.equal(JSON.parse(r.stdout).error.code, 'usage.dest-not-empty');
    assert.equal(readFileSync(join(user, 'IMPORTANT.txt'), 'utf8'), '别删');
    await assertReplaceable(join(dir, 'nope'));
    mkdirSync(join(dir, 'empty'));
    await assertReplaceable(join(dir, 'empty'));
    // 上次 fetch 装的（有标记）可以替换；但这次归档哈希不符 → exit 3，旧安装原样不动，旁边不留临时目录
    const old = join(dir, 'old');
    mkdirSync(old);
    writeFileSync(join(old, INSTALL_MARK), '{}');
    writeFileSync(join(old, 'raea'), 'old install');
    const bad = spawnSync(process.execPath, [ENTRY, 'fetch', '--accept-license', '--from', join(dir, 'fake.tar.gz'), '--dest', old, '--json'], { encoding: 'utf8', env, timeout: 30000 });
    assert.equal(bad.status, EXIT.ENV, bad.stderr);
    assert.equal(JSON.parse(bad.stdout).error.code, 'env.archive-hash');
    assert.equal(readFileSync(join(old, 'raea'), 'utf8'), 'old install');
    assert.deepEqual(readdirSync(dir).sort(), ['empty', 'fake.tar.gz', 'old', 'tools']);
    // 不给 --dest：默认缓存目录归工具管理，旧版 fetch 装的（没有标记）不拒绝；这次归档不对 → exit 3，旧安装照样不动
    const cache = join(dir, 'cache'), lock = await loadLock();
    const def = join(cache, 'beiming', 'raea', lock.version, platformKey());
    mkdirSync(def, { recursive: true });
    writeFileSync(join(def, 'raea'), 'legacy install');
    const d = spawnSync(process.execPath, [ENTRY, 'fetch', '--accept-license', '--from', join(dir, 'fake.tar.gz'), '--json'], { encoding: 'utf8', env: { ...env, XDG_CACHE_HOME: cache, LOCALAPPDATA: cache }, timeout: 30000 });
    assert.equal(d.status, EXIT.ENV, d.stderr);
    assert.equal(JSON.parse(d.stdout).error.code, 'env.archive-hash');
    assert.equal(readFileSync(join(def, 'raea'), 'utf8'), 'legacy install');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('fetch 在 Linux 上解包 .zip 不走 GNU tar，能用 zip 工具完成安装', { skip: (process.platform === 'win32' || !hasUnzip) && '需要非 Windows 且本机有 unzip' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'bne-zip-linux-'));
  try {
    const fakeBin = join(dir, 'bin');
    mkdirSync(fakeBin);
    // 模拟 Linux 的 GNU tar：遇到 .zip 直接报错退出
    const fakeTar = join(fakeBin, 'tar');
    writeFileSync(fakeTar, '#!/bin/sh\necho "tar: This does not look like a tar archive" >&2\nexit 2\n');
    chmodSync(fakeTar, 0o755);

    const zipPath = join(dir, 'raea-0.1.4-windows-x86_64.zip');
    const exeBody = 'fake-windows-binary-payload\n';
    writeZipFixture(zipPath, [
      ['raea/bin/raea.exe', exeBody],
      ['raea/share/raea/VERSION', '0.1.4\n'],
    ]);
    const zipSha = createHash('sha256').update(readFileSync(zipPath)).digest('hex');
    const binSha = createHash('sha256').update(Buffer.from(exeBody)).digest('hex');
    const lock = {
      version: '0.1.4',
      license: 'Test-License',
      licenseUrl: 'https://example.invalid/LICENSE',
      downloadBase: 'https://example.invalid/',
      platforms: {
        'windows-x64': {
          archive: 'raea-0.1.4-windows-x86_64.zip',
          size: readFileSync(zipPath).length,
          sha256: zipSha,
          binary: 'raea/bin/raea.exe',
          binarySha256: binSha,
        },
      },
    };
    const dest = join(dir, 'installed');
    const runner = join(dir, 'run.mjs');
    writeFileSync(runner, `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
Object.defineProperty(process, 'platform', { value: 'linux' });
const origReadFile = fs.promises.readFile;
fs.promises.readFile = async (p, ...rest) => String(p).endsWith('runtime.lock.json') ? ${JSON.stringify(JSON.stringify(lock))} : origReadFile(p, ...rest);
syncBuiltinESMExports();
const { command } = await import(${JSON.stringify(ENTRY_URL)});
const { runCli } = await import(${JSON.stringify(pathToFileURL(fileURLToPath(new URL('../../tools/lib/cli.mjs', import.meta.url))).href)});
process.exitCode = await runCli(command, ['fetch', '--accept-license', '--platform', 'windows-x64', '--from', ${JSON.stringify(zipPath)}, '--dest', ${JSON.stringify(dest)}, '--json']);
`);
    const env = { ...process.env, PATH: `${fakeBin}${delimiter}${process.env.PATH || ''}` };
    delete env.RAEA_BIN;
    const r = spawnSync(process.execPath, [runner], { encoding: 'utf8', env, timeout: 30000 });
    assert.equal(r.status, 0, `Linux 解包 .zip 应成功，实际退出 ${r.status}：\nstdout=${r.stdout}\nstderr=${r.stderr}`);
    const payload = JSON.parse(r.stdout);
    assert.equal(payload.data.binarySha256, binSha);
    assert.equal(readFileSync(join(dest, 'raea', 'bin', 'raea.exe'), 'utf8'), exeBody);
    assert.equal(existsSync(join(dest, INSTALL_MARK)), true);
    assert.equal(readdirSync(dir).some(f => f.includes('.part-')), false, '成功后不应残留临时解包目录');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('fetch 下载中途出错或超时时目标父目录不留半成品归档与临时文件', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bne-dl-fail-'));
  try {
    for (const mode of ['error', 'timeout']) {
      const work = join(dir, mode);
      mkdirSync(work);
      const dest = join(work, 'dest');
      const runner = join(dir, `run-${mode}.mjs`);
      writeFileSync(runner, `
globalThis.fetch = async () => ({
  ok: true,
  status: 200,
  body: (async function* () {
    yield Buffer.from('partial-archive-bytes');
    if (${JSON.stringify(mode)} === 'timeout') {
      const e = new Error('The operation was aborted due to timeout');
      e.name = 'TimeoutError';
      throw e;
    }
    throw new Error('simulated connection reset');
  })(),
});
const { command } = await import(${JSON.stringify(ENTRY_URL)});
const { runCli } = await import(${JSON.stringify(pathToFileURL(fileURLToPath(new URL('../../tools/lib/cli.mjs', import.meta.url))).href)});
process.exitCode = await runCli(command, ['fetch', '--accept-license', '--dest', ${JSON.stringify(dest)}, '--json']);
`);
      const env = { ...process.env };
      delete env.RAEA_BIN;
      const r = spawnSync(process.execPath, [runner], { encoding: 'utf8', env, timeout: 30000 });
      const wantExit = mode === 'timeout' ? EXIT.TIMEOUT : EXIT.ENV;
      const wantCode = mode === 'timeout' ? 'timeout.download' : 'env.download';
      assert.equal(r.status, wantExit, `${mode} 应以 ${wantExit} 退出，实际 ${r.status}：\nstdout=${r.stdout}\nstderr=${r.stderr}`);
      assert.equal(JSON.parse(r.stdout).error.code, wantCode);
      assert.equal(existsSync(dest), false, `${mode} 失败后不应生成目标目录`);
      assert.deepEqual(readdirSync(work), [], `${mode} 失败后父目录不应留半成品归档或临时文件`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('fetch 解包失败时清理临时目录且目标目录不留半成品', { skip: process.platform === 'win32' && '假解包脚本为 POSIX shell' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'bne-extract-fail-'));
  try {
    const fakeBin = join(dir, 'bin');
    mkdirSync(fakeBin);
    // 假解包工具：往目标暂存目录写入半成品文件后再非 0 退出
    const badScript = '#!/bin/sh\nout=""\nwhile [ $# -gt 0 ]; do\n  case "$1" in\n    -C|-d) out="$2"; shift 2;;\n    *) shift;;\n  esac\ndone\n[ -n "$out" ] && echo "partial" > "$out/half.tmp"\necho "corrupt archive" >&2\nexit 1\n';
    for (const tool of ['tar', 'unzip']) {
      const p = join(fakeBin, tool);
      writeFileSync(p, badScript);
      chmodSync(p, 0o755);
    }
    const zipPath = join(dir, 'raea-0.1.4-windows-x86_64.zip');
    writeZipFixture(zipPath, [['raea/bin/raea.exe', 'x']]);
    const zipSha = createHash('sha256').update(readFileSync(zipPath)).digest('hex');
    const lock = {
      version: '0.1.4',
      license: 'Test-License',
      licenseUrl: 'https://example.invalid/LICENSE',
      downloadBase: 'https://example.invalid/',
      platforms: {
        'windows-x64': {
          archive: 'raea-0.1.4-windows-x86_64.zip',
          size: readFileSync(zipPath).length,
          sha256: zipSha,
          binary: 'raea/bin/raea.exe',
          binarySha256: null,
        },
      },
    };
    const stageParent = join(dir, 'out');
    mkdirSync(stageParent);
    const dest = join(stageParent, 'dest');
    const runner = join(dir, 'run-extract-fail.mjs');
    writeFileSync(runner, `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const origReadFile = fs.promises.readFile;
fs.promises.readFile = async (p, ...rest) => String(p).endsWith('runtime.lock.json') ? ${JSON.stringify(JSON.stringify(lock))} : origReadFile(p, ...rest);
syncBuiltinESMExports();
const { command } = await import(${JSON.stringify(ENTRY_URL)});
const { runCli } = await import(${JSON.stringify(pathToFileURL(fileURLToPath(new URL('../../tools/lib/cli.mjs', import.meta.url))).href)});
process.exitCode = await runCli(command, ['fetch', '--accept-license', '--platform', 'windows-x64', '--from', ${JSON.stringify(zipPath)}, '--dest', ${JSON.stringify(dest)}, '--json']);
`);
    const env = { ...process.env, PATH: `${fakeBin}${delimiter}${process.env.PATH || ''}` };
    delete env.RAEA_BIN;
    const r = spawnSync(process.execPath, [runner], { encoding: 'utf8', env, timeout: 30000 });
    assert.equal(r.status, EXIT.ENV, `解包失败应退 3，实际 ${r.status}：${r.stderr}`);
    assert.equal(JSON.parse(r.stdout).error.code, 'env.extract');
    assert.equal(existsSync(dest), false, '解包失败后不应创建目标目录');
    assert.deepEqual(readdirSync(stageParent), [], '解包失败后不应残留 .part 临时目录');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('download 真实超时计时触发时返回 124 且不留半成品文件', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bne-dl-timeout-'));
  try {
    const target = join(dir, 'pkg.tar.gz');
    const hangingFetch = async (_url, { signal }) => ({
      ok: true,
      status: 200,
      body: (async function* () {
        yield Buffer.from('partial-before-hang');
        await new Promise((_res, rej) => {
          signal.addEventListener('abort', () => rej(signal.reason), { once: true });
        });
      })(),
    });
    await assert.rejects(
      download('https://example.invalid/pkg.tar.gz', target, 80, { fetchFn: hangingFetch }),
      e => e.exitCode === EXIT.TIMEOUT && e.code === 'timeout.download',
    );
    assert.equal(existsSync(target), false, '超时后不应写出目标归档');
    assert.deepEqual(readdirSync(dir), [], '超时后不应残留临时分片文件');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('extractArchive 按平台和后缀选解包工具，缺工具回退，超时直接上抛', () => {
  const calls = [];
  const rec = fn => (cmd, args, opts) => { calls.push({ cmd, args }); return fn(cmd, args, opts); };

  // Linux 解 .tar.gz 走 tar
  extractArchive('/tmp/a.tar.gz', '/tmp/s', { platform: 'linux', run: rec(() => ({ status: 0, stdout: '', stderr: '' })) });
  assert.equal(calls.at(-1).cmd, 'tar');

  // Linux 解 .zip 优先 unzip，缺 unzip/bsdtar 时回退 python3 -m zipfile
  calls.length = 0;
  extractArchive('/tmp/a.zip', '/tmp/s', {
    platform: 'linux',
    run: rec(cmd => {
      if (cmd === 'unzip' || cmd === 'bsdtar') throw fail(EXIT.ENV, 'missing-program', `找不到 ${cmd}`);
      return { status: 0, stdout: '', stderr: '' };
    }),
  });
  assert.deepEqual(calls.map(c => c.cmd), ['unzip', 'bsdtar', 'python3']);

  // Windows 解 .zip 优先 tar，缺 tar 时回退 powershell
  calls.length = 0;
  extractArchive('pkg.zip', 'staging', {
    platform: 'win32',
    run: rec(cmd => {
      if (cmd === 'tar') throw fail(EXIT.ENV, 'missing-program', '找不到 tar');
      return { status: 0, stdout: '', stderr: '' };
    }),
  });
  assert.deepEqual(calls.map(c => c.cmd), ['tar', 'powershell']);

  // 超时不得继续回退
  calls.length = 0;
  assert.throws(
    () => extractArchive('/tmp/a.zip', '/tmp/s', {
      platform: 'linux',
      run: rec(() => { throw fail(EXIT.TIMEOUT, 'process', '解包超时'); }),
    }),
    e => e.exitCode === EXIT.TIMEOUT && e.code === 'timeout.process',
  );
  assert.deepEqual(calls.map(c => c.cmd), ['unzip']);
});
