// route-b.runtime-lock：仓内源码运行时锁定记录 engine/native/runtime.lock.json（schemaVersion: 2）完整——
// 指向 packages/raea、binaryName 为 beiming-raea、version 与 engine/render/native.mjs 的 VALIDATED 一致、
// 40 位 sourceTree 与当前工作树 packages/raea 的 git 树哈希一致、packages/raea/Cargo.toml 存在、
// 且不含上游下载地址（downloadBase / releaseUrl）。依据：docs/decisions/2026-12-07-b-route-own-runtime.md（D21）。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LOCK = 'engine/native/runtime.lock.json';
const EXPECTED_SOURCE_DIR = 'packages/raea';
const EXPECTED_BINARY_NAME = 'beiming-raea';

function computeSourceTree(root, sourceDir) {
  const dir = String(sourceDir || '').replace(/\/+$/, '');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bne-lock-tree-'));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(tmp, 'index') };
    const run = args => spawnSync('git', args, { cwd: root, env, encoding: 'utf8', timeout: 30000, maxBuffer: 64 << 20, windowsHide: true });
    // 有 HEAD 时从 HEAD 初始化临时索引，保证 Windows（core.filemode=false / core.symlinks=false）上保留 100755 与 120000 模式位，
    // 同时再用 git add --all -- <dir> 反映工作树里的增删改，确保未提交漂移仍会被检出。
    const hasHead = run(['rev-parse', '--verify', '-q', 'HEAD']).status === 0;
    const r1 = run(hasHead ? ['read-tree', 'HEAD'] : ['read-tree', '--empty']);
    if (r1.error || r1.status !== 0) return { ok: false, error: (r1.stderr || r1.error?.message || '').trim() };
    const r2 = run(['add', '--all', '--', dir]);
    if (r2.error || r2.status !== 0) return { ok: false, error: (r2.stderr || r2.error?.message || '').trim() };
    const r3 = run(['write-tree', `--prefix=${dir}/`]);
    if (r3.error || r3.status !== 0) return { ok: false, error: (r3.stderr || r3.error?.message || '').trim() };
    const hash = r3.stdout.trim();
    return /^[0-9a-f]{40}$/.test(hash) ? { ok: true, hash } : { ok: false, error: `意外的树哈希输出：${hash}` };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export default {
  id: 'route-b.runtime-lock',
  title: '仓内源码运行时锁完整，sourceTree 与源码树一致，入口登记的版本与锁一致',
  run(ctx) {
    if (!ctx.exists(LOCK)) return [{ level: 'error', file: LOCK, message: '缺运行时锁定记录', hint: '运行 node engine/native/runtime.mjs build --update-lock 生成 engine/native/runtime.lock.json' }];
    let lock;
    try { lock = ctx.readJson(LOCK); } catch (e) { return [{ level: 'error', file: LOCK, message: `不是合法 JSON（${e.message}）` }]; }
    const out = [];
    const err = (message, hint) => out.push({ level: 'error', file: LOCK, message, hint });
    if (lock.schemaVersion !== 2) err(`schemaVersion 应为 2（现在是 ${JSON.stringify(lock.schemaVersion)}）`, '按 2026-12-07 决定（D21）使用仓内源码锁 schemaVersion: 2');
    if (lock.sourceDir !== EXPECTED_SOURCE_DIR) err(`sourceDir 应为 ${EXPECTED_SOURCE_DIR}（现在是 ${JSON.stringify(lock.sourceDir)}）`, `将 sourceDir 设为 "${EXPECTED_SOURCE_DIR}"`);
    if (lock.binaryName !== EXPECTED_BINARY_NAME) err(`binaryName 应为 ${EXPECTED_BINARY_NAME}（现在是 ${JSON.stringify(lock.binaryName)}）`, `将 binaryName 设为 "${EXPECTED_BINARY_NAME}"`);
    if (!/^\d+\.\d+\.\d+/.test(lock.version || '')) err('version 缺失或不是版本号');
    if (!/^[0-9a-f]{40}$/.test(lock.sourceTree || '')) err('sourceTree 应为 40 位十六进制 git tree 哈希', '运行 node engine/native/runtime.mjs build --update-lock 更新 sourceTree');
    for (const stale of ['downloadBase', 'releaseUrl']) {
      if (Object.prototype.hasOwnProperty.call(lock, stale)) {
        err(`锁文件不应再包含上游下载字段 ${stale}`, '删除上游发行包下载字段，改用仓内源码构建（决定 D21）');
      }
    }
    const sourceDir = typeof lock.sourceDir === 'string' && lock.sourceDir ? lock.sourceDir.replace(/\/+$/, '') : EXPECTED_SOURCE_DIR;
    const cargoToml = `${sourceDir}/Cargo.toml`;
    if (!ctx.exists(cargoToml)) {
      err(`找不到 ${cargoToml}`, `确认仓内运行时源码目录 ${sourceDir}/ 完整`);
    } else if (/^[0-9a-f]{40}$/.test(lock.sourceTree || '') && ctx.git(['rev-parse', '--is-inside-work-tree']).ok) {
      const live = computeSourceTree(ctx.root, sourceDir);
      if (!live.ok) err(`无法计算 ${sourceDir} 的 git tree 哈希：${live.error}`, '确认 git 可用且工作树完整');
      else if (live.hash !== lock.sourceTree) {
        err(`sourceTree（${lock.sourceTree.slice(0, 12)}）与当前 ${sourceDir} 的 git tree 哈希（${live.hash.slice(0, 12)}）不一致`, '改动 packages/raea 后运行 node engine/native/runtime.mjs build --update-lock 同步锁文件并重建');
      }
    }
    const entry = 'engine/render/native.mjs';
    if (ctx.exists(entry)) {
      const m = /export const VALIDATED = '([^']+)'/.exec(ctx.read(entry));
      if (!m) out.push({ level: 'error', file: entry, message: '缺 export const VALIDATED = \'<版本>\'（tools/env/spec.json 的 raea.versionSource 读这一行）' });
      else if (lock.version && m[1] !== lock.version) out.push({ level: 'error', file: entry, message: `VALIDATED ${m[1]} 与 ${LOCK} 的版本 ${lock.version} 不一致`, hint: '更新运行时版本时两处一起改，并重跑 B 手册「验收」' });
    }
    if (!out.some(f => f.level === 'error')) {
      out.push({ level: 'info', message: `运行时 ${lock.version}：仓内源码树 ${lock.sourceTree.slice(0, 12)} 已锁定；入口登记的版本一致` });
    }
    return out;
  },
};
