// Blender 主版本与二进制哈希锁（U9，tools/env/lib/checks.mjs 的 checkBlender / parseBlenderVersion 与 doctor 接入）。
// 用临时目录里的可执行替身测试各状态分支，不依赖本机是否安装 Blender 5.2.3。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as C from '../../tools/env/lib/checks.mjs';
import { doctor } from '../../tools/env/doctor.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const KEY = `${process.platform}-${os.arch()}`;
const IS_WIN = process.platform === 'win32';
const MAC_BLENDER = '/Applications/Blender.app/Contents/MacOS/Blender';

function makeStub({ name = IS_WIN ? 'blender.cmd' : 'blender', stdout = 'Blender 5.2.3 LTS', stderr = '', exitCode = 0, mode = 0o755, dir: givenDir } = {}) {
  const dir = givenDir || fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-blender-test-'));
  const bin = path.join(dir, name);
  let body;
  if (IS_WIN) {
    const lines = ['@echo off'];
    if (stdout) {
      for (const line of String(stdout).split(/\r?\n/)) {
        lines.push(line.length ? `echo ${line}` : 'echo.');
      }
    }
    if (stderr) {
      for (const line of String(stderr).split(/\r?\n/)) {
        lines.push(line.length ? `echo ${line} 1>&2` : 'echo. 1>&2');
      }
    }
    lines.push(`exit /b ${exitCode}`);
    body = lines.join('\r\n') + '\r\n';
  } else {
    const parts = ['#!/bin/sh'];
    if (stdout) parts.push(`printf '%s\\n' '${String(stdout).replace(/'/g, "'\\''")}'`);
    if (stderr) parts.push(`printf '%s\\n' '${String(stderr).replace(/'/g, "'\\''")}' >&2`);
    parts.push(`exit ${exitCode}`);
    body = parts.join('\n') + '\n';
  }
  fs.writeFileSync(bin, body, { mode });
  const real = fs.realpathSync(bin);
  const sha = createHash('sha256').update(fs.readFileSync(real)).digest('hex');
  return { dir, bin, real, sha };
}

test('spec.json：登记 blender 主锁（5.2.3、三角色、未实采保持 pending-capture、已回填带官方发行包）与 BEIMING_BLENDER 变量', () => {
  const spec = C.loadSpec(ROOT);
  assert.ok(spec.blender, 'spec.json 缺少 blender 段');
  assert.equal(spec.blender.version, '5.2.3');
  assert.deepEqual(spec.blender.roles, ['source', 'oracle', 'asset']);
  assert.equal(spec.blender.legacyReference?.version, '4.5.11');
  assert.match(spec.blender.legacyReference?.note || '', /4\.5\.16/);
  for (const plat of ['darwin-arm64', 'linux-x64', 'win32-x64']) {
    const entry = spec.blender.knownBinaries?.[plat];
    assert.ok(entry, `knownBinaries 缺少 ${plat}`);
    assert.equal(entry.version, '5.2.3');
    if (entry.sha256 === null) {
      // 未实采：三个字段一起保持待采集，不得只填一半
      assert.equal(entry.status, 'pending-capture', `${plat} 未实采前 status 必须是 pending-capture`);
      assert.equal(entry.recordedAt, null);
      assert.equal(entry.package, undefined, `${plat} 未实采前不得登记发行包`);
    } else {
      // 已回填：摘要是 64 位小写十六进制，并带上据以核对的官方发行包，不得编造
      assert.match(entry.sha256, /^[0-9a-f]{64}$/, `${plat} 的 sha256 格式不对`);
      assert.equal(entry.status, 'verified');
      assert.match(entry.recordedAt || '', /^\d{4}-\d{2}-\d{2}$/);
      assert.match(entry.package?.file || '', /^blender-5\.2\.3-/, `${plat} 已回填就要写明核对所用的官方发行包`);
      assert.match(entry.package?.sha256 || '', /^[0-9a-f]{64}$/);
    }
  }
  // linux-x64（5090）与 darwin-arm64（主力开发机）已于 2026-12-01 真机实采并与官方发行包核对，不得退回待采集
  for (const plat of ['linux-x64', 'darwin-arm64']) assert.equal(spec.blender.knownBinaries[plat].status, 'verified');
  for (const osKey of ['darwin', 'win32', 'linux']) {
    assert.match(spec.blender.fix?.[osKey] || '', /5\.2\.3/);
    assert.match(spec.blender.fix?.[osKey] || '', /BEIMING_BLENDER/);
  }
  const envEntry = spec.envVars.find(v => v.name === 'BEIMING_BLENDER');
  assert.ok(envEntry, 'spec.json envVars 缺少 BEIMING_BLENDER');
  assert.ok(envEntry.readBy.includes('tools/env/lib/checks.mjs'));
  assert.ok(envEntry.readBy.includes('beiming/sources/blender/host.mjs'));
});

test('parseBlenderVersion：解析标准输出与多行输出，拒绝残缺或无关文本', () => {
  assert.equal(typeof C.parseBlenderVersion, 'function', 'checks.mjs 应导出 parseBlenderVersion');
  assert.equal(C.parseBlenderVersion('Blender 5.2.3 LTS\n\tbuild date: 2026-10-01\n'), '5.2.3');
  assert.equal(C.parseBlenderVersion('Blender 5.2.0 LTS\n'), '5.2.0');
  assert.equal(C.parseBlenderVersion('Blender 4.5.16\r\n'), '4.5.16');
  assert.equal(C.parseBlenderVersion('  Blender 5.2.3 (sub 0)\n'), '5.2.3');
  assert.equal(C.parseBlenderVersion('info: starting\nBlender 5.2.3 LTS\n'), '5.2.3');
  assert.equal(C.parseBlenderVersion('Blender 5.2'), null);
  assert.equal(C.parseBlenderVersion('Blender 5.2.3.1'), null);
  assert.equal(C.parseBlenderVersion('Blender 5.2.30\n'), '5.2.30');
  assert.equal(C.parseBlenderVersion('foo 5.2.3\n'), null);
  assert.equal(C.parseBlenderVersion('Blender 5.2.3 Alpha\n'), '5.2.3 Alpha');
  assert.equal(C.parseBlenderVersion('Blender 5.2.3 Beta\n'), '5.2.3 Beta');
  assert.equal(C.parseBlenderVersion('Blender 5.2.3 Release Candidate\n'), '5.2.3 Release Candidate');
  assert.equal(C.parseBlenderVersion('not blender at all'), null);
  assert.equal(C.parseBlenderVersion(''), null);
  assert.equal(C.parseBlenderVersion(null), null);
});

test('checkBlender：未安装时可选模式返回 info（不阻断），强制模式返回 fail', async () => {
  assert.equal(typeof C.checkBlender, 'function', 'checks.mjs 应导出 checkBlender');
  const spec = C.loadSpec(ROOT);
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-blender-empty-'));
  try {
    const env = { PATH: emptyDir };
    const opt = await C.checkBlender(ROOT, spec, { env, required: false, macApp: null });
    assert.equal(opt.id, 'blender.runtime');
    assert.equal(opt.status, 'info');
    assert.equal(opt.ok, true);
    assert.equal(opt.required, false);
    assert.equal(opt.data.version, null);
    assert.equal(opt.data.expectedVersion, '5.2.3');
    assert.equal(opt.data.path, null);
    assert.equal(opt.data.sha256, null);
    assert.equal(opt.data.verified, false);

    const req = await C.checkBlender(ROOT, spec, { env, required: true, macApp: null });
    assert.equal(req.status, 'fail');
    assert.equal(req.ok, false);
    assert.equal(req.required, true);
    assert.ok(req.fix && req.fix.length > 4);
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('checkBlender：显式 BEIMING_BLENDER 失效、指向目录或不可执行时直接 fail 且不回退 PATH', async () => {
  const spec = C.loadSpec(ROOT);
  const validOnPath = makeStub({ stdout: 'Blender 5.2.3 LTS' });
  const nonExec = makeStub({ stdout: 'Blender 5.2.3 LTS', mode: 0o644 });
  try {
    const missingBin = path.join(validOnPath.dir, 'no-such-blender');
    const miss = await C.checkBlender(ROOT, spec, {
      env: { BEIMING_BLENDER: missingBin, PATH: validOnPath.dir },
      required: false,
      macApp: validOnPath.bin,
    });
    assert.equal(miss.status, 'fail');
    assert.equal(miss.ok, false);
    assert.equal(miss.required, true);
    assert.match(miss.found, /BEIMING_BLENDER=/);
    assert.match(miss.found, /不存在/);
    assert.ok(miss.fix && miss.fix.length > 4);
    assert.equal(miss.data.verified, false);

    const asDir = await C.checkBlender(ROOT, spec, {
      env: { BEIMING_BLENDER: validOnPath.dir },
      required: false,
    });
    assert.equal(asDir.status, 'fail');
    assert.equal(asDir.required, true);
    assert.equal(asDir.data.verified, false);

    if (!IS_WIN) {
      const noX = await C.checkBlender(ROOT, spec, {
        env: { BEIMING_BLENDER: nonExec.bin },
        required: false,
      });
      assert.equal(noX.status, 'fail');
      assert.equal(noX.required, true);
      assert.match(noX.found, /不可执行/);
      assert.match(noX.fix, /chmod \+x/);
    }
  } finally {
    fs.rmSync(validOnPath.dir, { recursive: true, force: true });
    fs.rmSync(nonExec.dir, { recursive: true, force: true });
  }
});

test('checkBlender：5.2.3 匹配版本 + 待采集哈希（warn）/ 匹配哈希（pass）/ 哈希失配（warn 或 fail）', async () => {
  const baseSpec = C.loadSpec(ROOT);
  const stub = makeStub({ stdout: 'Blender 5.2.3 LTS\n\tbuild date: 2026-10-01' });
  try {
    // 1. knownBinaries[KEY].sha256 为 null（pending-capture）→ warn，不自动 pass
    const pendingSpec = structuredClone(baseSpec);
    pendingSpec.blender.knownBinaries[KEY] = { version: '5.2.3', sha256: null, status: 'pending-capture', recordedAt: null };
    const pending = await C.checkBlender(ROOT, pendingSpec, { env: { BEIMING_BLENDER: stub.bin }, required: false });
    assert.equal(pending.status, 'warn');
    assert.equal(pending.ok, true);
    assert.equal(pending.data.version, '5.2.3');
    assert.equal(pending.data.expectedVersion, '5.2.3');
    assert.equal(pending.data.path, stub.real);
    assert.equal(pending.data.sha256, stub.sha);
    assert.equal(pending.data.platformKey, KEY);
    assert.equal(pending.data.knownSha256, null);
    assert.equal(pending.data.verified, false);
    assert.match(`${pending.found} ${pending.detail || ''}`, /待采集|pending-capture/);

    // 2. knownBinaries[KEY].sha256 匹配 → pass，verified = true
    const verifiedSpec = structuredClone(baseSpec);
    verifiedSpec.blender.knownBinaries[KEY] = { version: '5.2.3', sha256: stub.sha, status: 'verified', recordedAt: '2026-11-30' };
    const pass = await C.checkBlender(ROOT, verifiedSpec, { env: { BEIMING_BLENDER: stub.bin }, required: true });
    assert.equal(pass.status, 'pass');
    assert.equal(pass.ok, true);
    assert.equal(pass.fix, null);
    assert.equal(pass.data.version, '5.2.3');
    assert.equal(pass.data.sha256, stub.sha);
    assert.equal(pass.data.knownSha256, stub.sha);
    assert.equal(pass.data.verified, true);

    // 3. knownBinaries[KEY].sha256 失配 → 可选 warn / 强制 fail，绝不 pass
    const mismatchSpec = structuredClone(baseSpec);
    const otherSha = stub.sha.startsWith('0') ? 'f'.repeat(64) : '0'.repeat(64);
    mismatchSpec.blender.knownBinaries[KEY] = { version: '5.2.3', sha256: otherSha, status: 'verified', recordedAt: '2026-11-30' };
    const warnMis = await C.checkBlender(ROOT, mismatchSpec, { env: { BEIMING_BLENDER: stub.bin }, required: false });
    assert.equal(warnMis.status, 'warn');
    assert.equal(warnMis.data.knownSha256, otherSha);
    assert.equal(warnMis.data.verified, false);
    assert.match(`${warnMis.found} ${warnMis.detail || ''}`, /不符|不一致/);

    const failMis = await C.checkBlender(ROOT, mismatchSpec, { env: { BEIMING_BLENDER: stub.bin }, required: true });
    assert.equal(failMis.status, 'fail');
    assert.equal(failMis.ok, false);
    assert.equal(failMis.required, true);
    assert.equal(failMis.data.verified, false);
    assert.ok(failMis.fix && failMis.fix.length > 4);
  } finally {
    fs.rmSync(stub.dir, { recursive: true, force: true });
  }
});

test('checkBlender：版本漂移（5.2.0 对 5.2.3）→ 可选 warn / 强制 fail', async () => {
  const spec = C.loadSpec(ROOT);
  const stub = makeStub({ stdout: 'Blender 5.2.0 LTS\n\tbuild date: 2026-07-14' });
  try {
    const warn = await C.checkBlender(ROOT, spec, { env: { BEIMING_BLENDER: stub.bin }, required: false });
    assert.equal(warn.status, 'warn');
    assert.equal(warn.ok, true);
    assert.equal(warn.data.version, '5.2.0');
    assert.equal(warn.data.expectedVersion, '5.2.3');
    assert.equal(warn.data.sha256, stub.sha);
    assert.equal(warn.data.verified, false);
    assert.match(warn.found, /5\.2\.0/);
    assert.match(`${warn.found} ${warn.expected}`, /5\.2\.3/);

    const fail = await C.checkBlender(ROOT, spec, { env: { BEIMING_BLENDER: stub.bin }, required: true });
    assert.equal(fail.status, 'fail');
    assert.equal(fail.ok, false);
    assert.equal(fail.required, true);
    assert.equal(fail.data.verified, false);
    assert.ok(fail.fix && fail.fix.length > 4);
  } finally {
    fs.rmSync(stub.dir, { recursive: true, force: true });
  }
});

test('checkBlender：--version 退出非零或输出无法解析 → 显式/强制为 fail，自动探测可选为 warn', async () => {
  const spec = C.loadSpec(ROOT);
  const badOut = makeStub({ stdout: 'garbage output without version' });
  const badExit = makeStub({ stdout: 'Blender 5.2.3 LTS', exitCode: 1 });
  try {
    const explicitBadOut = await C.checkBlender(ROOT, spec, { env: { BEIMING_BLENDER: badOut.bin }, required: false });
    assert.equal(explicitBadOut.status, 'fail');
    assert.equal(explicitBadOut.required, true);
    assert.equal(explicitBadOut.data.version, null);
    assert.equal(explicitBadOut.data.sha256, badOut.sha);
    assert.equal(explicitBadOut.data.verified, false);

    const pathBadOut = await C.checkBlender(ROOT, spec, { env: { PATH: badOut.dir }, required: false, macApp: null });
    assert.equal(pathBadOut.status, 'warn');
    assert.equal(pathBadOut.required, false);
    assert.equal(pathBadOut.data.version, null);

    const reqBadOut = await C.checkBlender(ROOT, spec, { env: { PATH: badOut.dir }, required: true, macApp: null });
    assert.equal(reqBadOut.status, 'fail');
    assert.equal(reqBadOut.required, true);

    const explicitBadExit = await C.checkBlender(ROOT, spec, { env: { BEIMING_BLENDER: badExit.bin }, required: false });
    assert.equal(explicitBadExit.status, 'fail');
    assert.equal(explicitBadExit.required, true);
    assert.equal(explicitBadExit.data.version, null);

    const pathBadExit = await C.checkBlender(ROOT, spec, { env: { PATH: badExit.dir }, required: false, macApp: null });
    assert.equal(pathBadExit.status, 'warn');
    assert.equal(pathBadExit.required, false);
  } finally {
    fs.rmSync(badOut.dir, { recursive: true, force: true });
    fs.rmSync(badExit.dir, { recursive: true, force: true });
  }
});

test('checkBlender：未设 BEIMING_BLENDER 时优先 macApp（darwin），再查 PATH', async () => {
  const baseSpec = C.loadSpec(ROOT);
  const pathStub = makeStub({ stdout: 'Blender 5.2.3 LTS' });
  const macStub = makeStub({ stdout: 'Blender 5.2.0 LTS' });
  try {
    const spec = structuredClone(baseSpec);
    spec.blender.knownBinaries[KEY] = { version: '5.2.3', sha256: pathStub.sha, status: 'verified', recordedAt: '2026-11-30' };
    const fromPath = await C.checkBlender(ROOT, spec, { env: { PATH: pathStub.dir }, required: false, macApp: null });
    assert.equal(fromPath.status, 'pass');
    assert.equal(fromPath.data.path, pathStub.real);
    assert.equal(fromPath.data.verified, true);

    const fromMac = await C.checkBlender(ROOT, spec, { env: { PATH: pathStub.dir }, required: false, macApp: macStub.bin });
    assert.equal(fromMac.status, 'warn');
    assert.equal(fromMac.data.path, macStub.real);
    assert.equal(fromMac.data.version, '5.2.0');
  } finally {
    fs.rmSync(pathStub.dir, { recursive: true, force: true });
    fs.rmSync(macStub.dir, { recursive: true, force: true });
  }
});

test('doctor({ quick: true })：接入 blender.runtime，无 Blender 时不阻断，显式损坏或 blenderRequired 时阻断', async () => {
  const stub520 = makeStub({ stdout: 'Blender 5.2.0 LTS' });
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-doctor-blender-'));
  try {
    const baseEnv = { ...process.env };
    delete baseEnv.BEIMING_BLENDER;
    // 去掉 PATH 中的 blender（如系统有），仅测试无显式环境变量时不阻断
    const noBlenderEnv = { ...baseEnv, PATH: emptyDir };
    const r = await doctor({ quick: true, env: noBlenderEnv, root: ROOT });
    const b = r.checks.find(c => c.id === 'blender.runtime');
    assert.ok(b, 'doctor 应包含 blender.runtime 检查项');
    assert.equal(b.required, false);
    assert.equal(b.ok, true);
    if (process.platform === 'darwin' && fs.existsSync(MAC_BLENDER)) {
      assert.ok(['info', 'warn', 'pass'].includes(b.status));
    } else {
      assert.equal(b.status, 'info');
    }
    assert.equal(r.failedRequired.some(c => c.id === 'blender.runtime'), false);

    // 显式 BEIMING_BLENDER 指向不存在文件 → fail 且进 failedRequired，同时 env.vars 识别为已登记变量
    const badPath = path.join(emptyDir, 'missing-blender');
    const rBad = await doctor({ quick: true, env: { ...baseEnv, BEIMING_BLENDER: badPath }, root: ROOT });
    const bBad = rBad.checks.find(c => c.id === 'blender.runtime');
    assert.equal(bBad.status, 'fail');
    assert.equal(bBad.required, true);
    assert.equal(rBad.failedRequired.some(c => c.id === 'blender.runtime'), true);
    const ev = rBad.checks.find(c => c.id === 'env.vars');
    assert.ok(ev.data.set.includes('BEIMING_BLENDER'));
    assert.equal(ev.data.unknown.includes('BEIMING_BLENDER'), false);

    // 版本漂移：默认不阻断，blenderRequired: true 时阻断
    const rDriftOpt = await doctor({ quick: true, env: { ...baseEnv, BEIMING_BLENDER: stub520.bin }, root: ROOT });
    const bDriftOpt = rDriftOpt.checks.find(c => c.id === 'blender.runtime');
    assert.equal(bDriftOpt.status, 'warn');
    assert.equal(rDriftOpt.failedRequired.some(c => c.id === 'blender.runtime'), false);

    const rDriftReq = await doctor({ quick: true, env: { ...baseEnv, BEIMING_BLENDER: stub520.bin }, root: ROOT, blenderRequired: true });
    const bDriftReq = rDriftReq.checks.find(c => c.id === 'blender.runtime');
    assert.equal(bDriftReq.status, 'fail');
    assert.equal(bDriftReq.required, true);
    assert.equal(rDriftReq.failedRequired.some(c => c.id === 'blender.runtime'), true);
  } finally {
    fs.rmSync(stub520.dir, { recursive: true, force: true });
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('checkBlender：预发布版（Alpha / Beta / Release Candidate）触发版本漂移，且支持 stderr 回退解析', async () => {
  const baseSpec = C.loadSpec(ROOT);
  const alphaStub = makeStub({ stdout: 'Blender 5.2.3 Alpha\n\tbuild date: 2026-09-01' });
  const stderrStub = makeStub({ stdout: '', stderr: 'Blender 5.2.3 LTS\n\tbuild date: 2026-10-01' });
  try {
    const specAlpha = structuredClone(baseSpec);
    specAlpha.blender.knownBinaries[KEY] = { version: '5.2.3', sha256: alphaStub.sha.toUpperCase(), status: 'verified', recordedAt: '2026-11-30' };
    const driftOpt = await C.checkBlender(ROOT, specAlpha, { env: { BEIMING_BLENDER: alphaStub.bin }, required: false });
    assert.equal(driftOpt.status, 'warn');
    assert.equal(driftOpt.data.version, '5.2.3 Alpha');
    assert.equal(driftOpt.data.verified, false);
    assert.equal(driftOpt.data.knownSha256, alphaStub.sha);

    const driftReq = await C.checkBlender(ROOT, specAlpha, { env: { BEIMING_BLENDER: alphaStub.bin }, required: true });
    assert.equal(driftReq.status, 'fail');
    assert.equal(driftReq.data.verified, false);

    const specStderr = structuredClone(baseSpec);
    specStderr.blender.knownBinaries[KEY] = { version: '5.2.3', sha256: stderrStub.sha.toUpperCase(), status: 'verified', recordedAt: '2026-11-30' };
    const fromStderr = await C.checkBlender(ROOT, specStderr, { env: { BEIMING_BLENDER: stderrStub.bin }, required: true });
    assert.equal(fromStderr.status, 'pass');
    assert.equal(fromStderr.data.version, '5.2.3');
    assert.equal(fromStderr.data.knownSha256, stderrStub.sha);
    assert.equal(fromStderr.data.verified, true);
  } finally {
    fs.rmSync(alphaStub.dir, { recursive: true, force: true });
    fs.rmSync(stderrStub.dir, { recursive: true, force: true });
  }
});

test('checkBlender：仅可执行不可读文件（0o111）返回结构化结果而非崩溃，信号终止不打印「退出码 null」', { skip: IS_WIN && 'Windows 不支持 POSIX 0o111 与 POSIX 信号' }, async () => {
  const spec = C.loadSpec(ROOT);
  const execOnly = makeStub({ stdout: 'Blender 5.2.3 LTS', mode: 0o755 });
  const sigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-blender-sig-'));
  const sigBin = path.join(sigDir, 'blender');
  fs.writeFileSync(sigBin, '#!/bin/sh\nkill -TERM $$\n', { mode: 0o755 });
  try {
    fs.chmodSync(execOnly.bin, 0o111);
    const res = await C.checkBlender(ROOT, spec, { env: { BEIMING_BLENDER: execOnly.bin }, required: false });
    assert.equal(res.id, 'blender.runtime');
    assert.equal(res.status, 'fail');
    assert.equal(res.required, true);
    assert.equal(res.data.sha256, null);
    assert.equal(res.data.verified, false);
    assert.ok(res.fix && res.fix.length > 4);

    // doctor 调用也应返回结构化检查项，绝不抛未处理异常
    const doc = await doctor({ quick: true, env: { ...process.env, BEIMING_BLENDER: execOnly.bin }, root: ROOT });
    const bc = doc.checks.find(c => c.id === 'blender.runtime');
    assert.equal(bc.status, 'fail');
    assert.equal(bc.data.sha256, null);

    const sigRes = await C.checkBlender(ROOT, spec, { env: { BEIMING_BLENDER: sigBin }, required: false });
    assert.equal(sigRes.status, 'fail');
    assert.doesNotMatch(sigRes.found, /退出码\s*null/);
    assert.match(sigRes.found, /SIGTERM|信号/);
  } finally {
    try { fs.chmodSync(execOnly.bin, 0o755); } catch { /* 清理 */ }
    fs.rmSync(execOnly.dir, { recursive: true, force: true });
    fs.rmSync(sigDir, { recursive: true, force: true });
  }
});

test('checkBlender：有效符号链接解析到真实路径与哈希，悬空符号链接报不存在；空白 BEIMING_BLENDER 当未设', async () => {
  const baseSpec = C.loadSpec(ROOT);
  const stub = makeStub({ stdout: 'Blender 5.2.3 LTS' });
  const linkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-blender-link-'));
  const validLink = path.join(linkDir, IS_WIN ? 'blender-link.cmd' : 'blender-link');
  const danglingLink = path.join(linkDir, 'dangling-blender');
  try {
    // 空白 BEIMING_BLENDER 视作未设置，不阻断
    const blank = await C.checkBlender(ROOT, baseSpec, { env: { BEIMING_BLENDER: '   \t ', PATH: linkDir }, required: false, macApp: null });
    assert.equal(blank.status, 'info');
    assert.equal(blank.required, false);

    // spec.blender.fix 为空时，报错 fix 绝不出现「；null」
    const noFixSpec = structuredClone(baseSpec);
    noFixSpec.blender.fix = {};
    const noFixRes = await C.checkBlender(ROOT, noFixSpec, { env: { BEIMING_BLENDER: path.join(linkDir, 'nope') }, required: false });
    assert.equal(noFixRes.status, 'fail');
    assert.doesNotMatch(noFixRes.fix, /null/);

    if (!IS_WIN) {
      fs.symlinkSync(stub.bin, validLink);
      fs.symlinkSync(path.join(linkDir, 'missing-target'), danglingLink);

      const spec = structuredClone(baseSpec);
      spec.blender.knownBinaries[KEY] = { version: '5.2.3', sha256: stub.sha, status: 'verified', recordedAt: '2026-11-30' };
      const ok = await C.checkBlender(ROOT, spec, { env: { BEIMING_BLENDER: validLink }, required: true });
      assert.equal(ok.status, 'pass');
      assert.equal(ok.data.path, stub.real);
      assert.equal(ok.data.sha256, stub.sha);
      assert.equal(ok.data.verified, true);

      const bad = await C.checkBlender(ROOT, spec, { env: { BEIMING_BLENDER: danglingLink }, required: false });
      assert.equal(bad.status, 'fail');
      assert.equal(bad.required, true);
      assert.match(bad.found, /不存在/);
    }
  } finally {
    fs.rmSync(stub.dir, { recursive: true, force: true });
    fs.rmSync(linkDir, { recursive: true, force: true });
  }
});

test('checkBlender：含空格与 (x86) 的目录可安全执行，不安全 .cmd 文件名在调用 cmd.exe 前即被拒绝', async () => {
  const baseSpec = C.loadSpec(ROOT);
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-blender-x86-'));
  const x86Dir = path.join(outer, 'Program Files (x86)', 'Blender 5.2');
  fs.mkdirSync(x86Dir, { recursive: true });
  const safeStub = makeStub({ dir: x86Dir, stdout: 'Blender 5.2.3 LTS' });
  const unsafeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-blender-unsafe-'));
  const unsafeCmd = path.join(unsafeDir, 'blender&evil.cmd');
  fs.writeFileSync(unsafeCmd, IS_WIN ? '@echo off\r\necho Blender 5.2.3 LTS\r\n' : '#!/bin/sh\necho Blender 5.2.3 LTS\n', { mode: 0o755 });
  try {
    const spec = structuredClone(baseSpec);
    spec.blender.knownBinaries[KEY] = { version: '5.2.3', sha256: safeStub.sha, status: 'verified', recordedAt: '2026-11-30' };
    const safeRes = await C.checkBlender(ROOT, spec, { env: { BEIMING_BLENDER: safeStub.bin }, required: true });
    assert.equal(safeRes.status, 'pass');
    assert.equal(safeRes.data.version, '5.2.3');
    assert.equal(safeRes.data.verified, true);

    const rejected = await C.checkBlender(ROOT, spec, { env: { BEIMING_BLENDER: unsafeCmd }, required: false, platform: 'win32' });
    assert.equal(rejected.status, 'fail');
    assert.equal(rejected.required, true);
    assert.match(rejected.found, /不安全/);
    assert.equal(rejected.data.verified, false);
  } finally {
    fs.rmSync(outer, { recursive: true, force: true });
    fs.rmSync(unsafeDir, { recursive: true, force: true });
  }
});
