// 北冥仓库 · 第三方风格库快照挂载解析（支持仓内 cases/vendor 默认回落与外部只读挂载）。
// 优先级：显式 --vendor-root > 环境变量 BEIMING_VENDOR_ROOT > 仓内默认 cases/vendor。
// 退出码约定（docs/CLI.md 附录 C1）：
//   3  env.vendor-missing / env.vendor-lock-missing（挂载目录、快照包或锁文件缺失）
//   4  contract.vendor-lock-mismatch / contract.vendor-mismatch（锁文件结构错误、提交不一致或逐文件哈希不符）
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { CliError } from './cli.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const VENDOR_ENV = 'BEIMING_VENDOR_ROOT';
export const DEFAULT_VENDOR_REL = 'cases/vendor';
export const LOCK_REL = 'cases/vendor/lock.json';
export const REQUIRED_REPOS = ['lemo-opuscar', 'sy-style-100'];

const posix = p => p.split(path.sep).join('/');
const realOrResolve = p => {
  const abs = path.resolve(p);
  try { return fs.realpathSync(abs); } catch { return abs; }
};
const insideDir = (target, base) => {
  const rel = path.relative(base, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
const sha256File = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

/** 解析外部源码包根目录：--vendor-root > BEIMING_VENDOR_ROOT > 仓内默认 cases/vendor。 */
export function resolveVendorRoot({ vendorRoot = null, env = process.env, root = ROOT } = {}) {
  const repoRoot = path.resolve(root);
  const defaultDir = path.join(repoRoot, DEFAULT_VENDOR_REL);
  const cliVal = typeof vendorRoot === 'string' ? vendorRoot.trim() : '';
  const envVal = typeof env?.[VENDOR_ENV] === 'string' ? env[VENDOR_ENV].trim() : '';
  let raw = defaultDir;
  let source = 'default';
  if (cliVal) {
    raw = cliVal;
    source = '--vendor-root';
  } else if (envVal) {
    raw = envVal;
    source = VENDOR_ENV;
  }
  const dir = path.resolve(raw);
  const realRoot = realOrResolve(repoRoot);
  const realDefault = realOrResolve(defaultDir);
  const realDir = realOrResolve(dir);
  const isDefault = source === 'default';
  const isInsideRepo = insideDir(realDir, realRoot);
  const isExternal = realDir !== realDefault;
  return {
    dir,
    realDir,
    source,
    isDefault,
    isInsideRepo,
    isExternal,
    relToRepo: isInsideRepo ? (posix(path.relative(realRoot, realDir)) || '.') : null,
  };
}

/** 校验挂载根目录存在且为目录；缺失时抛退出码 3（env.vendor-missing）。 */
export function assertVendorRoot(vendor) {
  let st;
  try { st = fs.statSync(vendor.dir); } catch {
    throw new CliError(
      'env.vendor-missing',
      `外部源码包根目录不存在：${vendor.dir}（来源：${vendor.source}）`,
      `确认挂载目录已就绪后重试，或检查 --vendor-root / ${VENDOR_ENV}；取消设置后默认回落到仓内 ${DEFAULT_VENDOR_REL}`,
    );
  }
  if (!st.isDirectory()) {
    throw new CliError(
      'env.vendor-missing',
      `外部源码包根目录不是目录：${vendor.dir}（来源：${vendor.source}）`,
      `把 --vendor-root 或 ${VENDOR_ENV} 指向包含 lemo-opuscar/ 与 sy-style-100/ 的目录`,
    );
  }
  return vendor;
}

function parseLockFile(filePath, label) {
  let lock;
  try {
    lock = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    throw new CliError(
      'contract.vendor-lock-mismatch',
      `源码包锁文件不是合法 JSON（${label}）：${e.message}`,
      '不要手改 lock.json；按 cases/vendor/README.md 恢复锁文件',
    );
  }
  const repos = Array.isArray(lock?.repositories) ? lock.repositories : [];
  const byName = Object.fromEntries(repos.map(r => [r.name, r]));
  for (const name of REQUIRED_REPOS) {
    if (!byName[name]) {
      throw new CliError(
        'contract.vendor-lock-mismatch',
        `${label} 里缺少 ${name} 条目`,
        '锁文件不完整：不要手改 lock.json，按 cases/vendor/README.md 恢复锁文件',
      );
    }
  }
  return { lock, lemo: byName['lemo-opuscar'], sy: byName['sy-style-100'] };
}

/**
 * 读取源码包锁文件并核对外部挂载：
 * - 优先以仓内 cases/vendor/lock.json 为可信锁；仓内缺失时回落到 <vendorRoot>/lock.json；
 * - 若仓内与外部挂载目录下同时存在不同的 lock.json，核对两处锁定的提交一致，防止挂载陈旧或错版快照。
 */
export function readVendorLock({ vendorRoot = null, env = process.env, root = ROOT } = {}) {
  const repoRoot = path.resolve(root);
  const vendor = assertVendorRoot(resolveVendorRoot({ vendorRoot, env, root: repoRoot }));
  const repoLockPath = path.join(repoRoot, LOCK_REL);
  const extLockPath = path.join(vendor.dir, 'lock.json');
  const hasRepoLock = fs.existsSync(repoLockPath);
  const hasExtLock = fs.existsSync(extLockPath);
  if (!hasRepoLock && !hasExtLock) {
    throw new CliError(
      'env.vendor-lock-missing',
      `缺少源码包锁文件（仓内 ${LOCK_REL} 与挂载目录 ${extLockPath} 均不存在）`,
      '在完整检出的仓库根目录运行，或在外部挂载目录提供与仓库匹配的 lock.json',
    );
  }
  const primaryPath = hasRepoLock ? repoLockPath : extLockPath;
  const primaryLabel = hasRepoLock ? LOCK_REL : extLockPath;
  const parsed = parseLockFile(primaryPath, primaryLabel);
  if (hasRepoLock && hasExtLock && realOrResolve(repoLockPath) !== realOrResolve(extLockPath)) {
    const ext = parseLockFile(extLockPath, extLockPath);
    for (const name of REQUIRED_REPOS) {
      const a = name === 'lemo-opuscar' ? parsed.lemo.commit : parsed.sy.commit;
      const b = name === 'lemo-opuscar' ? ext.lemo.commit : ext.sy.commit;
      if (a !== b) {
        throw new CliError(
          'contract.vendor-lock-mismatch',
          `外部挂载目录的 lock.json（${name}@${String(b).slice(0, 7)}）与仓内 ${LOCK_REL}（${name}@${String(a).slice(0, 7)}）提交不一致`,
          `把外部挂载包同步到仓内 ${LOCK_REL} 锁定的提交，或取消 ${VENDOR_ENV} 回落到仓内快照`,
        );
      }
    }
  }
  return { vendor, lockPath: primaryPath, ...parsed };
}

/** 定位单个快照目录（如 lemo-opuscar / sy-style-100），缺失时退出码 3（env.vendor-missing）。 */
export function resolveVendorPackage(vendor, repoEntry, { root = ROOT } = {}) {
  const repoRoot = path.resolve(root);
  const sub = String(repoEntry.path || repoEntry.name).replace(/^vendor\//, '');
  const dir = path.join(vendor.dir, sub);
  let st;
  try { st = fs.statSync(dir); } catch {
    throw new CliError(
      'env.vendor-missing',
      `源码包 ${repoEntry.name} 不存在：${dir}（挂载源：${vendor.source}）`,
      `确认挂载目录包含 ${sub}/（提交 ${String(repoEntry.commit).slice(0, 7)}），或取消 --vendor-root / ${VENDOR_ENV} 回落到仓内 ${DEFAULT_VENDOR_REL}`,
    );
  }
  if (!st.isDirectory()) {
    throw new CliError(
      'env.vendor-missing',
      `源码包路径不是目录：${dir}（挂载源：${vendor.source}）`,
      `确认 ${sub} 是完整的只读快照目录`,
    );
  }
  const realRoot = realOrResolve(repoRoot);
  const realDir = realOrResolve(dir);
  const isInsideRepo = insideDir(dir, repoRoot) && insideDir(realDir, realRoot);
  return {
    name: repoEntry.name,
    sub,
    dir,
    realDir,
    isInsideRepo,
    relToRepo: isInsideRepo ? (posix(path.relative(realRoot, realDir)) || '.') : null,
  };
}

/** 逐文件核对挂载快照与锁文件（存在、大小、可选 sha256）：返回 [{ path, problem }]。 */
export function verifyVendorPackage(pkgDir, repoEntry, { hash = true } = {}) {
  const bad = [];
  for (const f of repoEntry.files || []) {
    const p = path.join(pkgDir, f.path);
    let st;
    try { st = fs.statSync(p); } catch { bad.push({ path: f.path, problem: '缺失' }); continue; }
    if (st.size !== f.size) { bad.push({ path: f.path, problem: `大小 ${st.size}，锁里是 ${f.size}` }); continue; }
    if (hash && sha256File(p) !== f.sha256) bad.push({ path: f.path, problem: 'sha256 与锁不符' });
  }
  return bad;
}
