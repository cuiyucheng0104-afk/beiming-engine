// 外部源码包挂载（BEIMING_VENDOR_ROOT / --vendor-root）与许可收口（LICENSES/）专项自动化测试。
// 全程使用临时外部目录与符号链接隔离测试，绝不改动仓内 cases/vendor/ 已有快照。
// 运行：node --test tests/c-style/vendor-mount.test.mjs
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveVendorRoot, readVendorLock, resolveVendorPackage, verifyVendorPackage } from '../../tools/lib/vendor.mjs';
import { reuseReport } from '../../tools/compliance/lib/reuse.mjs';
import { resolvePython } from '../../tools/env/py.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const C_RUNTIME = path.join(ROOT, 'tools/c-runtime.mjs');
const C_STYLES = path.join(ROOT, 'tools/c-styles.mjs');
const IS_WIN = process.platform === 'win32';

const mkTmp = (prefix = 'beiming-vendor-mount-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const runNode = (tool, args, env = {}) => spawnSync(process.execPath, [tool, ...args], {
  cwd: ROOT,
  encoding: 'utf8',
  env: { ...process.env, ...env },
});
const parseEnv = r => JSON.parse(r.stdout.trim());

/** 在系统临时目录构造只读外部源码包挂载目录（指向仓内 snapshots 的目录链接，不复制、不改动原快照）。 */
function makeExternalVendorMount({ withLemo = true, withSy = true, withLock = true } = {}) {
  const dir = mkTmp('beiming-ext-vendor-');
  const linkType = IS_WIN ? 'junction' : 'dir';
  if (withLemo) fs.symlinkSync(path.join(ROOT, 'cases/vendor/lemo-opuscar'), path.join(dir, 'lemo-opuscar'), linkType);
  if (withSy) fs.symlinkSync(path.join(ROOT, 'cases/vendor/sy-style-100'), path.join(dir, 'sy-style-100'), linkType);
  if (withLock) fs.copyFileSync(path.join(ROOT, 'cases/vendor/lock.json'), path.join(dir, 'lock.json'));
  return dir;
}

test('resolveVendorRoot：优先级为 --vendor-root > BEIMING_VENDOR_ROOT > 默认 cases/vendor', () => {
  const def = resolveVendorRoot({ env: {}, root: ROOT });
  assert.equal(def.source, 'default');
  assert.equal(def.isDefault, true);
  assert.equal(def.isExternal, false);
  assert.equal(def.relToRepo, 'cases/vendor');

  const d1 = mkTmp('bm-vr-env-'), d2 = mkTmp('bm-vr-cli-');
  try {
    const byEnv = resolveVendorRoot({ env: { BEIMING_VENDOR_ROOT: d1 }, root: ROOT });
    assert.equal(byEnv.source, 'BEIMING_VENDOR_ROOT');
    assert.equal(byEnv.dir, path.resolve(d1));
    assert.equal(byEnv.isExternal, true);

    const byCli = resolveVendorRoot({ vendorRoot: d2, env: { BEIMING_VENDOR_ROOT: d1 }, root: ROOT });
    assert.equal(byCli.source, '--vendor-root');
    assert.equal(byCli.dir, path.resolve(d2));
    assert.equal(byCli.isExternal, true);
  } finally {
    fs.rmSync(d1, { recursive: true, force: true });
    fs.rmSync(d2, { recursive: true, force: true });
  }
});

test('缺目录与缺包报错：挂载根目录不存在、缺少子包均退出码 3（env.vendor-missing）', () => {
  const missing = path.join(os.tmpdir(), `no-such-vendor-root-${process.pid}-${Date.now()}`);
  for (const [tool, args, env] of [
    [C_RUNTIME, ['setup', '--dry-run', '--vendor-root', missing, '--json'], {}],
    [C_RUNTIME, ['setup', '--dry-run', '--json'], { BEIMING_VENDOR_ROOT: missing }],
    [C_RUNTIME, ['sy', '18-ink', '--vendor-root', missing, '--json'], {}],
    [C_STYLES, ['--check', '--vendor-root', missing, '--json'], {}],
    [C_STYLES, ['--check', '--json'], { BEIMING_VENDOR_ROOT: missing }],
  ]) {
    const r = runNode(tool, args, env);
    assert.equal(r.status, 3, `${path.basename(tool)} ${args.join(' ')}`);
    const e = parseEnv(r);
    assert.equal(e.ok, false);
    assert.equal(e.exitCode, 3);
    assert.equal(e.error.code, 'env.vendor-missing');
  }

  // 根目录存在但缺 lemo-opuscar / sy-style-100 子包
  const emptyMount = makeExternalVendorMount({ withLemo: false, withSy: false, withLock: false });
  try {
    const rLemo = runNode(C_RUNTIME, ['setup', '--dry-run', '--vendor-root', emptyMount, '--json']);
    assert.equal(rLemo.status, 3);
    assert.equal(parseEnv(rLemo).error.code, 'env.vendor-missing');
    assert.match(parseEnv(rLemo).error.message, /lemo-opuscar/);

    const rSy = runNode(C_RUNTIME, ['sy', '18-ink', '--vendor-root', emptyMount, '--json']);
    assert.equal(rSy.status, 3);
    assert.equal(parseEnv(rSy).error.code, 'env.vendor-missing');
    assert.match(parseEnv(rSy).error.message, /sy-style-100/);
  } finally {
    fs.rmSync(emptyMount, { recursive: true, force: true });
  }
});

test('外部挂载锁文件提交不一致或文件损坏时退出码 4（contract.*）', () => {
  const badLockMount = makeExternalVendorMount({ withLemo: true, withSy: true, withLock: true });
  const tamperedMount = mkTmp('bm-tampered-sy-');
  try {
    // 1) 外部 lock.json 提交号与仓内锁不一致
    const lockPath = path.join(badLockMount, 'lock.json');
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    lock.repositories[0].commit = '0000000000000000000000000000000000000000';
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2));
    const r1 = runNode(C_RUNTIME, ['setup', '--dry-run', '--vendor-root', badLockMount, '--json']);
    assert.equal(r1.status, 4);
    assert.equal(parseEnv(r1).error.code, 'contract.vendor-lock-mismatch');

    // 2) 外部 sy-style-100 文件被篡改：c-runtime sy 暂存校验拒绝（退出码 4）
    const syOut = path.join(ROOT, 'out', 'runtime', `test-tampered-${process.pid}`);
    try {
      fs.cpSync(path.join(ROOT, 'cases/vendor/sy-style-100'), path.join(tamperedMount, 'sy-style-100'), { recursive: true });
      fs.appendFileSync(path.join(tamperedMount, 'sy-style-100', 'README.md'), '\ntampered\n');
      const r2 = runNode(C_RUNTIME, ['sy', '18-ink', '--out', syOut, '--vendor-root', tamperedMount, '--json']);
      assert.equal(r2.status, 4, r2.stderr);
      assert.match(parseEnv(r2).error.code, /^contract\./);
    } finally {
      fs.rmSync(syOut, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(badLockMount, { recursive: true, force: true });
    fs.rmSync(tamperedMount, { recursive: true, force: true });
  }
});

test('外部挂载链路：c-styles 与 c-runtime 跑通全部 86 式索引及依赖运行器的 64 式（44 Lemo /core/ + 20 SY）且不碰仓内快照', async () => {
  const vendorBefore = spawnSync('git', ['status', '--porcelain', '--', 'cases/vendor'], { cwd: ROOT, encoding: 'utf8' }).stdout;
  const mount = makeExternalVendorMount({ withLemo: true, withSy: true, withLock: false });
  const syOut = path.join(ROOT, 'out', 'runtime', `test-ext-sy-${process.pid}`);
  try {
    // 1) 通过 BEIMING_VENDOR_ROOT 与 --vendor-root 两种方式校验全部 86 式风格索引
    const rEnv = runNode(C_STYLES, ['--check', '--json'], { BEIMING_VENDOR_ROOT: mount });
    assert.equal(rEnv.status, 0, rEnv.stderr);
    assert.deepEqual(parseEnv(rEnv).data, { styles: 86, lemo: 66, sy: 20, made: 66 });

    const rCli = runNode(C_STYLES, ['--check', '--vendor-root', mount, '--json'], { BEIMING_VENDOR_ROOT: '/nonexistent/should-be-overridden' });
    assert.equal(rCli.status, 0, rCli.stderr);
    assert.deepEqual(parseEnv(rCli).data, { styles: 86, lemo: 66, sy: 20, made: 66 });

    // 2) 核对依赖 c-runtime 的全部 64 式（44 式 Lemo lemo-core + 20 式 SY sy-render）在外部挂载源均可定位
    const stylesData = JSON.parse(fs.readFileSync(path.join(ROOT, 'routes/c-style/styles.json'), 'utf8'));
    const lemoCore = stylesData.styles.filter(s => s.renderer === 'lemo-core');
    const syRender = stylesData.styles.filter(s => s.renderer === 'sy-render');
    assert.equal(lemoCore.length, 44);
    assert.equal(syRender.length, 20);
    assert.equal(lemoCore.length + syRender.length, 64);

    const { vendor, lemo, sy } = readVendorLock({ vendorRoot: mount, root: ROOT });
    const lemoPkg = resolveVendorPackage(vendor, lemo, { root: ROOT });
    const syPkg = resolveVendorPackage(vendor, sy, { root: ROOT });
    assert.equal(lemoPkg.isInsideRepo, false);
    assert.equal(syPkg.isInsideRepo, false);
    for (const s of lemoCore) {
      assert.ok(fs.existsSync(path.join(lemoPkg.dir, s.upstreamPath, 'style.json')), `缺 ${s.id} style.json`);
      assert.ok(fs.existsSync(path.join(lemoPkg.dir, s.upstreamPath, 'STYLE.md')), `缺 ${s.id} STYLE.md`);
    }
    assert.deepEqual(verifyVendorPackage(lemoPkg.dir, lemo, { hash: false }), []);
    assert.deepEqual(verifyVendorPackage(syPkg.dir, sy, { hash: false }), []);

    // 3) 通过外部挂载目录跑通全部 20 式 SY 适配页生成，确认原子暂存到仓库内 _vendor 且无越根路径
    for (const s of syRender) {
      const slug = s.id.replace(/^sy\//, '');
      const rSy = runNode(C_RUNTIME, ['sy', slug, '--out', syOut, '--vendor-root', mount, '--json']);
      assert.equal(rSy.status, 0, `${s.id}: ${rSy.stderr}`);
      const env = parseEnv(rSy);
      assert.equal(env.data.vendor.source, '--vendor-root');
      assert.equal(env.data.vendor.external, true);
      assert.equal(env.data.vendor.staged, true);
      const html = fs.readFileSync(path.join(syOut, slug, 'index.html'), 'utf8');
      assert.ok(html.includes(`<base href="/out/runtime/test-ext-sy-${process.pid}/_vendor/sy-style-100/styles/${slug}/">`), s.id);
    }

    // 4) 若当前环境具备带 numpy/scipy/soundfile 的 Python，进一步验证 c-runtime setup --dry-run 命中外部挂载
    const py = await resolvePython({ env: process.env });
    const pyReady = py.ok && spawnSync(py.cmd, [...py.args, '-c', 'import numpy, scipy, soundfile'], { stdio: 'ignore' }).status === 0;
    if (pyReady) {
      const rSetup = runNode(C_RUNTIME, ['setup', '--dry-run', '--json'], { BEIMING_VENDOR_ROOT: mount });
      assert.equal(rSetup.status, 0, rSetup.stderr);
      const data = parseEnv(rSetup).data;
      assert.equal(data.vendor.source, 'BEIMING_VENDOR_ROOT');
      assert.equal(data.vendor.external, true);
      assert.equal(data.files, lemo.files.length);
    }

    // 5) 仓内 cases/vendor/ 快照零改动
    const vendorAfter = spawnSync('git', ['status', '--porcelain', '--', 'cases/vendor'], { cwd: ROOT, encoding: 'utf8' }).stdout;
    assert.equal(vendorAfter, vendorBefore);
  } finally {
    fs.rmSync(mount, { recursive: true, force: true });
    fs.rmSync(syOut, { recursive: true, force: true });
  }
});

test('许可文件收口校验：cases/licenses 已迁入根 LICENSES/（OFL 去重、第三方带署名原文保留且 REUSE 合规）', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'cases/licenses')), false, 'cases/licenses 应已收口移除');
  assert.ok(fs.existsSync(path.join(ROOT, 'LICENSES/OFL-1.1.txt')), '根 LICENSES/OFL-1.1.txt 应保留');
  const expectedNotices = [
    ['LICENSES/third-party/LemoLab-MIT.txt', /Copyright \(c\) 2026 LemoLab/],
    ['LICENSES/third-party/XIAOXIONG-MIT.txt', /Copyright \(c\) 2026 肖雄 XIAOXIONG/],
    ['LICENSES/third-party/three-MIT.txt', /Copyright © 2010-2024 three\.js authors/],
  ];
  for (const [rel, re] of expectedNotices) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `缺少 ${rel}`);
    const text = fs.readFileSync(abs, 'utf8');
    assert.match(text, /MIT License/i);
    assert.match(text, re);
  }
  const reuse = fs.readFileSync(path.join(ROOT, 'REUSE.toml'), 'utf8');
  for (const [rel] of expectedNotices) assert.ok(reuse.includes(rel), `REUSE.toml 应标注 ${rel}`);

  // 确认 REUSE 离线复核在真实仓库里对 LICENSES/third-party/ 0 错误
  const tracked = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 }).stdout.split('\0').filter(Boolean);
  const licTracked = tracked.filter(f => f.startsWith('LICENSES/') || f === 'REUSE.toml');
  assert.ok(licTracked.includes('LICENSES/third-party/LemoLab-MIT.txt'));
  const rep = reuseReport({
    root: ROOT,
    files: tracked,
    read: rel => {
      const p = path.join(ROOT, rel);
      try { return { text: fs.readFileSync(p, 'utf8') }; } catch { return { text: null }; }
    },
  });
  const licProblems = rep.problems.filter(p => p.file.startsWith('LICENSES/'));
  assert.deepEqual(licProblems, []);
});
