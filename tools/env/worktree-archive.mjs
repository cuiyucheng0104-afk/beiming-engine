#!/usr/bin/env node
// 北冥仓库 · 工作树归档清理（跨平台）：只清理工作区根目录下严格可再生的临时构建/缓存目录（out、_previews、_site）。
//   node tools/env/worktree-archive.mjs [--root <目录>] [--dry-run] [--json]
//
// 安全约束：
//   1. 只在工作区根目录内操作，拒绝删除根目录外的任何路径。
//   2. 每个候选目录先经 fs.lstatSync 检测：缺失跳过；符号链接或 Windows 目录联接严格跳过（绝不跟随或删除目标）；非目录跳过。
//   3. 绝不触碰 films/ 及其子目录，也绝不触碰 node_modules、.venv、.cache。
// 退出码：0 成功；2 用法错误；1 执行失败；130/143 被中断。
import fs from 'node:fs';
import path from 'node:path';
import { EXIT, runCli, isMain, usageError } from './lib/cli.mjs';

export const ARCHIVE_TARGETS = Object.freeze(['out', '_previews', '_site']);

const HELP = `北冥仓库 · 工作树归档清理（跨平台安全清理）

用法：
  node tools/env/worktree-archive.mjs [选项]

清理范围（仅限工作区根目录直接子目录，且严格跳过符号链接/目录联接与非目录）：
  out         构建、测试与临时产物目录
  _previews   预览临时目录
  _site       站点构建临时目录

保护范围（绝不触碰）：
  films/ 及所有子目录、node_modules、.venv、.cache 以及工作区根目录外的任何路径。

选项：
  --root <目录>  指定工作区根目录（默认当前目录）
  --dry-run      只列出计划清理的目录，不删除任何文件
  --json         stdout 只输出一个 JSON 对象（C2 信封）
  --help, -h     显示本帮助并退出 0

退出码：0 成功；2 用法错误；1 执行失败；130/143 被中断。`;

function isSafeTargetName(name) {
  return typeof name === 'string' && name.length > 0 && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\');
}

function isDirectChildOf(parentReal, childReal) {
  const rel = path.relative(parentReal, childReal);
  if (!rel || path.isAbsolute(rel) || rel === '.' || rel === '..' || rel.startsWith(`..${path.sep}`)) return false;
  return !rel.includes(path.sep) && !rel.includes('/');
}

export function archiveWorktree({ root = process.cwd(), dryRun = false } = {}) {
  if (typeof root !== 'string' || !root.trim()) {
    throw usageError('--root 不能为空', '传入有效的工作区目录路径');
  }
  const resolved = path.resolve(root);
  let rootStat;
  try {
    rootStat = fs.lstatSync(resolved, { throwIfNoEntry: false });
  } catch (e) {
    // ENOTDIR（中间某一段是普通文件）、EACCES（无权限）、ELOOP（符号链接成环）等：都不是可用的工作区根目录，
    // 一律收敛为用法错误（exit 2），而不是漏成内部错误（exit 1）
    throw usageError(`工作区根目录无法访问：${resolved}（${e.code || e.message}）`, '检查 --root 路径后重试');
  }
  if (!rootStat) throw usageError(`工作区根目录不存在：${resolved}`, '检查 --root 路径后重试');
  let rootReal;
  try {
    rootReal = fs.realpathSync.native(resolved);
  } catch (e) {
    throw usageError(`无法解析工作区根目录：${resolved}（${e.code || e.message}）`, '检查 --root 路径后重试');
  }
  if (!fs.statSync(rootReal).isDirectory()) {
    throw usageError(`工作区根路径不是目录：${rootReal}`, '传入目录路径给 --root');
  }
  if (path.dirname(rootReal) === rootReal) {
    throw usageError(`拒绝在文件系统根目录执行清理：${rootReal}`, '请指定具体的工作区子目录');
  }

  const results = [];
  for (const name of ARCHIVE_TARGETS) {
    if (!isSafeTargetName(name)) continue;
    const candidate = path.join(rootReal, name);
    if (!isDirectChildOf(rootReal, candidate)) {
      results.push({ name, path: candidate, status: 'skipped-outside' });
      continue;
    }
    const st = fs.lstatSync(candidate, { throwIfNoEntry: false });
    if (!st) {
      results.push({ name, path: candidate, status: 'missing' });
      continue;
    }
    if (st.isSymbolicLink()) {
      results.push({ name, path: candidate, status: 'skipped-symlink' });
      continue;
    }
    if (!st.isDirectory()) {
      results.push({ name, path: candidate, status: 'skipped-non-dir' });
      continue;
    }
    let fullReal;
    try {
      fullReal = fs.realpathSync.native(candidate);
    } catch {
      results.push({ name, path: candidate, status: 'skipped-outside' });
      continue;
    }
    if (!isDirectChildOf(rootReal, fullReal)) {
      results.push({ name, path: candidate, status: 'skipped-outside' });
      continue;
    }
    if (dryRun) {
      results.push({ name, path: fullReal, status: 'planned' });
    } else {
      fs.rmSync(fullReal, { recursive: true, force: true });
      results.push({ name, path: fullReal, status: 'removed' });
    }
  }

  const removed = results.filter(r => r.status === 'removed').map(r => r.name);
  const planned = results.filter(r => r.status === 'planned').map(r => r.name);
  const skipped = results.filter(r => r.status !== 'removed' && r.status !== 'planned').map(r => ({ name: r.name, status: r.status }));
  return { root: rootReal, dryRun: !!dryRun, targets: [...ARCHIVE_TARGETS], results, removed, planned, skipped };
}

if (isMain(import.meta.url)) {
  runCli({
    command: 'worktree-archive',
    help: HELP,
    options: {
      root: { type: 'string' },
      'dry-run': { type: 'boolean' },
    },
    run: async (o) => {
      const data = archiveWorktree({ root: o.root !== undefined ? o.root : process.cwd(), dryRun: !!o['dry-run'] });
      const label = {
        removed: '已清理',
        planned: '计划清理',
        missing: '不存在（跳过）',
        'skipped-symlink': '符号链接（跳过）',
        'skipped-non-dir': '非目录（跳过）',
        'skipped-outside': '越界（跳过）',
      };
      const lines = [
        `工作区清理${data.dryRun ? '（演练，未删除任何文件）' : ''}：${data.root}`,
        ...data.results.map(r => `  ${r.name.padEnd(10)} ${label[r.status] || r.status}`),
      ];
      return { exitCode: EXIT.OK, ...data, human: lines.join('\n') };
    },
  });
}
