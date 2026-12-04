#!/usr/bin/env node
// 北冥仓库 · 推送前硬包（Fail-Closed）：几条检查并行跑，任一条不过、或总耗时超预算，都退出 4。
//   node tools/pre-push-check.mjs [--budget-ms <毫秒>]
//   npm run check:pre-push [-- --budget-ms <毫秒>]
// 纯 Node、零第三方依赖；不 import beiming/（守 no-reverse-import），架构守卫按子进程跑。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { CliError, defineCommand, isMain, runCli } from './lib/cli.mjs';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const POLICY = '.orca/track-policy.json';
const FORBIDDEN = '.orca/bot-tools.json';
const PRE_PUSH_CMD = 'npm run check:pre-push';
/** 硬超时默认 15000ms：4 核宿主机也跑得完 1,635 个文件的架构守卫、CI 分流单测、合规扫描与 eslint，不误杀；--budget-ms 可调。 */
export const DEFAULT_BUDGET_MS = 15000;
/** 快轨软告警线：总耗时超过它只记 slowWarning（stderr 一条警告 + 信封 warnings），不影响退出码。 */
export const WARN_MS = 3000;
const GIT_TIMEOUT_MS = 10000;
const ESLINT = 'node_modules/eslint/bin/eslint.js';
const KINDS = ['command-exit', 'test-count', 'diff-stat', 'log-excerpt'];
/** Track 1 的上限（docs/dev-pre-push-and-gpu-smoke.md）：策略里的值只能等于或低于它，调高即视为放宽轨道。 */
const TRACK1_MAX = { max_files: 5, max_loc: 250, max_imports: 3 };
/** 红线正则必须命中的代表路径：正则被改窄、漏掉核心目录时拒绝。 */
const REDLINE_MUST_HIT = ['beiming/kernel/guard.mjs', 'beiming/api/x.mjs', 'beiming/jobs/x.mjs', 'beiming/sources/core/x.mjs', '.github/workflows/ci.yml', 'tests/ci/shards.mjs', 'tests/ci/ci-plan.test.mjs', 'tests/ci/ci-filter.mjs'];

// 校验统一派单器的轨道策略：任何缺失、类型不对、正则不合法或被弱化、预算超限都算错误（Fail-Closed，不做「大概是」的兜底）。
export function validateTrackPolicy(root = REPO) {
  const errors = [];
  const bad = m => errors.push(m);
  const obj = (v, n) => { if (!v || typeof v !== 'object' || Array.isArray(v)) bad(`${n} 须为对象`); return v && typeof v === 'object' ? v : {}; };
  const posInt = (v, n, max = Infinity) => { if (!Number.isInteger(v) || v < 1 || v > max) bad(`${n} 须为 1–${max} 的整数`); };
  const strList = (v, n) => { if (!Array.isArray(v) || !v.length || v.some(x => typeof x !== 'string' || !x)) bad(`${n} 须为非空字符串数组`); };
  const regex = (v, n) => { if (typeof v !== 'string' || !v) { bad(`${n} 须为非空字符串`); return null; } try { return new RegExp(v); } catch { bad(`${n} 不是合法正则`); return null; } };
  if (fs.existsSync(path.join(root, FORBIDDEN))) bad(`${FORBIDDEN} 不允许存在：统一派单器只读 ${POLICY}`);
  const file = path.join(root, POLICY);
  if (!fs.existsSync(file)) { bad(`缺少 ${POLICY}`); return { ok: false, errors }; }
  let p;
  try { p = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { bad(`${POLICY} 不是合法 JSON：${e.message}`); return { ok: false, errors }; }
  const t1 = obj(p.track1, 'track1');
  for (const [k, max] of Object.entries(TRACK1_MAX)) posInt(t1[k], `track1.${k}`, max);
  strList(p.track3_whitelist, 'track3_whitelist');
  const redline = regex(p.redline_regex, 'redline_regex');
  if (redline) { const miss = REDLINE_MUST_HIT.filter(f => !redline.test(f)); if (miss.length) bad(`redline_regex 被弱化：没命中红线路径 ${miss.join('、')}`); }
  if (!Array.isArray(p.semantic_triggers) || !p.semantic_triggers.length) bad('semantic_triggers 须为非空数组');
  else p.semantic_triggers.forEach((t, i) => { const o = obj(t, `semantic_triggers[${i}]`); if (typeof o.id !== 'string' || !o.id) bad(`semantic_triggers[${i}].id 须为非空字符串`); regex(o.pattern, `semantic_triggers[${i}].pattern`); });
  const tb = obj(p.track_budgets, 'track_budgets');
  const b1 = obj(tb.track1, 'track_budgets.track1'), b2 = obj(tb.track2, 'track_budgets.track2'), b3 = obj(tb.track3, 'track_budgets.track3');
  if (b1.multi_candidate_fan_out !== 0) bad('track_budgets.track1.multi_candidate_fan_out 须为 0（Track 1 不做多候选扇出）');
  posInt(b2.max_candidates, 'track_budgets.track2.max_candidates', 3);
  if (b2.max_depth !== 1) bad('track_budgets.track2.max_depth 须为 1（只读 / 测试扇出只展开一层）');
  posInt(b3.max_candidates, 'track_budgets.track3.max_candidates', 3);
  posInt(b3.time_cap_hours, 'track_budgets.track3.time_cap_hours', 48);
  if (p.pre_push_cmd !== PRE_PUSH_CMD) bad(`pre_push_cmd 须为 ${PRE_PUSH_CMD}`);
  const env = obj(p.blind_judge_envelope, 'blind_judge_envelope');
  if (env.max_evidences !== 4) bad('blind_judge_envelope.max_evidences 须为 4');
  const kinds = env.allowed_kinds;
  // 四项硬证据必须互不重复：同一个证据交四遍不算信封（Set 去重后不足四项即拒绝）
  if (!Array.isArray(kinds) || kinds.length !== 4 || new Set(kinds).size !== 4 || kinds.some(k => !KINDS.includes(k))) bad(`blind_judge_envelope.allowed_kinds 须为互不重复的四项硬证据：${KINDS.join(' / ')}`);
  return { ok: errors.length === 0, errors };
}

const tail = out => out.trim().split('\n').filter(Boolean).pop() ?? '';
/** node --test 的结论行（ℹ pass 10 / # pass 10）→ { pass, fail, skipped }；没有结论行的输出三项都是 undefined。 */
export const testCounts = out => Object.fromEntries([...out.matchAll(/^(?:ℹ |# )(pass|fail|skipped) (\d+)$/gm)].map(m => [m[1], Number(m[2])]));
/** CI 分流单测的通过条件：退出码 0 还不够，pass 要大于 0，fail 与 skipped 都必须是 0（被改成 test.skip 的用例不能静默过门）。 */
export const ciPassed = c => c.pass > 0 && !c.fail && !c.skipped;

// ───────────────────────── 待检文件：暂存区 ∪ 待推送提交 ─────────────────────────

// 一条只读 git 查询，输出按 \0 切成文件名（-z：中文、空格文件名不被转义或拆开）。git 失败时 ok=false 并带原因，由调用方 Fail-Closed。
export function gitFiles(args, { cwd = REPO } = {}) {
  const r = spawnSync('git', args, { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (r.error) return { ok: false, files: [], error: r.error.code === 'ENOENT' ? '找不到 git 命令' : `git ${args[0]} 没跑完：${r.error.message}` };
  if (r.status !== 0) return { ok: false, files: [], error: `git ${args.join(' ')} 退出码 ${r.status}：${(r.stderr?.toString() ?? '').trim().split('\n').pop() ?? ''}` };
  return { ok: true, files: r.stdout.toString('utf8').split('\0').filter(Boolean), error: null };
}

/** 待推送提交的基点：有上游取 @{u}，没有上游退回 origin/main；都没有（本地新分支、CI 的浅克隆）时返回 null，只查暂存区。 */
export function pushBase(root = REPO) {
  for (const ref of ['@{u}', 'refs/remotes/origin/main']) {
    const r = spawnSync('git', ['rev-parse', '--verify', '--quiet', ref], { cwd: root, timeout: GIT_TIMEOUT_MS, encoding: 'utf8', windowsHide: true });
    if (!r.error && r.status === 0 && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(r.stdout.trim())) return { ref, sha: r.stdout.trim() };
  }
  return null;
}

/** 枚举 <基点>..HEAD 每一笔待推提交的变更文件与 blob（含中间提交新增后又被后续提交删除或还原的违规内容）。 */
export function collectPushBlobs(base, root = REPO) {
  if (!base) return { ok: true, entries: [], files: [], error: null };
  const r = spawnSync('git', ['log', '--raw', '-c', '--root', '--no-renames', '--no-abbrev', '-z', '--diff-filter=ACMR', '--format=', `${base.sha}..HEAD`], {
    cwd: root, timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
  });
  if (r.error) return { ok: false, entries: [], files: [], error: r.error.code === 'ENOENT' ? '找不到 git 命令' : `git log 没跑完：${r.error.message}` };
  if (r.status !== 0) return { ok: false, entries: [], files: [], error: `git log ${base.ref}..HEAD 退出码 ${r.status}：${(r.stderr?.toString() ?? '').trim().split('\n').pop() ?? ''}` };
  const tokens = r.stdout.toString('utf8').split('\0');
  const entries = [];
  const seen = new Set();
  for (let i = 0; i < tokens.length; i++) {
    const header = tokens[i].replace(/^\n+/, '');
    if (!header || !header.startsWith(':')) continue;
    const file = tokens[++i];
    if (!file) break;
    const colons = /^:+/.exec(header)[0].length;
    const fields = header.slice(colons).trim().split(' ');
    const mode = fields[colons];
    const sha = fields[2 * colons + 1];
    if (!mode || mode === '000000' || mode === '160000' || !sha || /^0+$/.test(sha)) continue;
    const key = `${file}\0${sha}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ file, mode, sha });
  }
  return { ok: true, entries, files: [...new Set(entries.map(e => e.file))], error: null };
}

/** 把待推提交里的 (file, blob) 划成尽量少的无路径冲突快照层（同路径不同 blob 或父子路径冲突分到不同层）。 */
export function partitionBlobs(entries) {
  const layers = [];
  for (const entry of entries) {
    let layer = layers.find(m => {
      if (m.has(entry.file)) return false;
      for (const k of m.keys()) {
        if (entry.file.startsWith(`${k}/`) || k.startsWith(`${entry.file}/`)) return false;
      }
      return true;
    });
    if (!layer) { layer = new Map(); layers.push(layer); }
    layer.set(entry.file, entry);
  }
  return layers.map(m => [...m.values()]);
}

/** 待检文件：暂存区（git diff --cached）与待推送提交（git diff <基点>...HEAD）的去重并集，另带 <基点>..HEAD 逐提交 blob 清单（pushedBlobs）。
 *  error 非空表示有一步 git 读不到（不能当成「没有文件」放过去）。 */
export function collectFiles(root = REPO) {
  const base = pushBase(root);
  const staged = gitFiles(['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR'], { cwd: root });
  const pushed = base ? gitFiles(['diff', '--name-only', '-z', '--diff-filter=ACMR', `${base.sha}...HEAD`], { cwd: root }) : { ok: true, files: [], error: null };
  const pushedBlobs = base ? collectPushBlobs(base, root) : { ok: true, entries: [], files: [], error: null };
  const error = [
    staged.error && `读不到暂存区：${staged.error}`,
    pushed.error && `读不到待推送提交（${base.ref}...HEAD）：${pushed.error}`,
    pushedBlobs.error && `读不到待推送提交历史（${base.ref}..HEAD）：${pushedBlobs.error}`,
  ].filter(Boolean).join('；') || null;
  return { base, staged: staged.files, pushed: pushed.files, pushedBlobs: pushedBlobs.entries, files: [...new Set([...staged.files, ...pushed.files])], error };
}

// 给「待推送提交」造一个一次性的 git 目录，让合规扫描的 --staged 正好扫到待推送内容：
//   HEAD 指向 merge-base(基点, HEAD)（无公共祖先时退回基点）、对象库借用本仓库（alternates）；
//   不传 entries 时索引读入当前 HEAD 的树；传 entries（某快照层的 { file, mode, sha } 列表）时以 baseSha 建索引再注入该层 blob，
//   既保留 cases/vendor/ 供来源检查，又能扫到中间提交引入后被后续提交删除或还原的违规内容。
//   工作区与真正的暂存区都不碰；返回 { dir, env }，调用方用完删掉 dir。
export function pushRangeGitdir(base, root = REPO, entries = null) {
  const git = (args, opts = {}) => spawnSync('git', args, { cwd: root, timeout: GIT_TIMEOUT_MS, encoding: 'utf8', windowsHide: true, ...opts });
  const head = git(['rev-parse', 'HEAD']);
  const common = git(['rev-parse', '--git-common-dir']);
  if (head.error || head.status !== 0 || common.error || common.status !== 0) throw new Error(`读不到 HEAD 或 git 公共目录：${(head.stderr || common.stderr || '').trim()}`);
  const mb = git(['merge-base', base.sha, 'HEAD']);
  const baseSha = !mb.error && mb.status === 0 && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(mb.stdout.trim()) ? mb.stdout.trim() : base.sha;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-pre-push-'));
  try {
    fs.mkdirSync(path.join(dir, 'refs'));
    fs.mkdirSync(path.join(dir, 'objects', 'info'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'HEAD'), `${baseSha}\n`);
    fs.writeFileSync(path.join(dir, 'objects', 'info', 'alternates'), `${path.resolve(root, common.stdout.trim(), 'objects')}\n`);
    // 继承的环境里可能带着钩子给的 GIT_DIR、GIT_INDEX_FILE、GIT_OBJECT_DIRECTORY 等，全部清掉再指到这个临时目录
    const inherited = Object.fromEntries(Object.entries(childEnv()).filter(([k]) => !k.toUpperCase().startsWith('GIT_')));
    const env = { ...inherited, GIT_DIR: dir, GIT_WORK_TREE: root };
    const treeRef = Array.isArray(entries) ? baseSha : head.stdout.trim();
    const tree = git(['read-tree', treeRef], { env });
    if (tree.error || tree.status !== 0) throw new Error(`git read-tree 没成功：${(tree.stderr || tree.error?.message || '').trim()}`);
    if (Array.isArray(entries) && entries.length) {
      const input = entries.map(e => `${e.mode} ${e.sha}\t${e.file}\0`).join('');
      const up = git(['update-index', '-z', '--index-info'], { env, input });
      if (up.error || up.status !== 0) throw new Error(`git update-index 没成功：${(up.stderr || up.error?.message || '').trim()}`);
    }
    return { dir, env };
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

/** 把暂存区（:file）或 HEAD（HEAD:file）里的文件快照物化到临时目录，供 ESLint 只检查真正将提交/推送的内容，不读工作区。 */
export function materializeGitFiles(root, specs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-pre-push-lint-'));
  try {
    const input = specs.map(s => s.spec).join('\n') + '\n';
    const r = spawnSync('git', ['-C', root, 'cat-file', '--batch'], {
      input, timeout: GIT_TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024, windowsHide: true,
    });
    if (r.error) throw new Error(r.error.code === 'ENOENT' ? '找不到 git 命令' : `git cat-file 没跑完：${r.error.message}`);
    if (r.status !== 0) throw new Error(`git cat-file --batch 退出码 ${r.status}：${(r.stderr?.toString() ?? '').trim().split('\n').pop() ?? ''}`);
    const buf = r.stdout;
    let pos = 0;
    const files = [];
    for (const { file, spec } of specs) {
      const nl = buf.indexOf(10, pos);
      if (nl < 0) throw new Error(`git cat-file 输出截断，读不到 ${spec}`);
      const header = buf.subarray(pos, nl).toString('utf8');
      pos = nl + 1;
      if (header.endsWith(' missing')) throw new Error(`快照中找不到待检文件：${spec}`);
      const parts = header.split(' ');
      const size = Number(parts[2]);
      if (parts[1] !== 'blob' || !Number.isInteger(size) || size < 0 || pos + size > buf.length) {
        throw new Error(`快照对象异常（${spec}）：${header}`);
      }
      const content = buf.subarray(pos, pos + size);
      pos += size + 1;
      const dest = path.resolve(dir, file);
      const rel = path.relative(dir, dest);
      if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        throw new Error(`非法相对路径：${file}`);
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content);
      files.push(file);
    }
    return { dir, files, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

/** 把待检文件分派成要跑的检查（纯函数，便于单测）。每项是 { label, args }（起子进程）、{ label, skipped }（没有可查的，照实说）或 { label, fail }（Fail-Closed）。 */
export function planChecks({ staged, pushed, pushedBlobs = null, base, mjs, eslintOk, error = null, root = REPO }) {
  const jobs = [{ label: '架构守卫', args: ['beiming/kernel/guard.mjs'] },
    { label: 'CI 分流单测', args: ['--test', 'tests/ci/ci-plan.test.mjs', 'tests/ci/shards.test.mjs'], gate: ciPassed }];
  if (error) jobs.push({ label: '待检文件', fail: error });
  // 合规扫描：暂存区与待推送提交各扫一遍；待推送提交按 <基点>..HEAD 逐提交 blob 分层扫描，中间提交违规后删除/还原也会被拦
  if (staged.length) jobs.push({ label: `合规扫描（暂存区 ${staged.length} 个文件）`, args: ['tools/compliance/scan.mjs', '--staged', '--root', root] });
  const pushLayers = Array.isArray(pushedBlobs) ? partitionBlobs(pushedBlobs) : (pushed.length ? [null] : []);
  if (pushLayers.length) {
    const pushFilesCount = Array.isArray(pushedBlobs) ? new Set(pushedBlobs.map(e => e.file)).size : pushed.length;
    const label = pushLayers.length > 1
      ? `合规扫描（待推送提交 ${pushFilesCount} 个文件 / ${pushedBlobs.length} 个快照）`
      : `合规扫描（待推送提交 ${pushFilesCount} 个文件）`;
    const prepares = pushLayers.map(layer => () => {
      const range = pushRangeGitdir(base, root, layer);
      return { env: range.env, cleanup: () => fs.rmSync(range.dir, { recursive: true, force: true }) };
    });
    jobs.push({ label, args: ['tools/compliance/scan.mjs', '--staged', '--root', root], prepare: prepares[0], prepares });
  }
  if (!staged.length && !pushLayers.length) jobs.push({ label: '合规扫描', skipped: '暂存区与待推送提交都没有文件，没有要扫的内容' });
  // eslint：物化暂存区 / HEAD 快照到临时目录再跑（不直接读工作区，防未提交本地修复掩盖已提交/已暂存错误）；缺 eslint 判失败
  const stagedMjs = staged.filter(f => f.endsWith('.mjs'));
  const pushedMjs = pushed.filter(f => f.endsWith('.mjs'));
  const targetMjs = mjs ?? [...new Set([...stagedMjs, ...pushedMjs])];
  if (!targetMjs.length) jobs.push({ label: 'ESLint（待检 .mjs）', skipped: '暂存区与待推送提交都没有 .mjs，不需要检查' });
  else if (!eslintOk) jobs.push({ label: `ESLint（待检 .mjs ${targetMjs.length} 个）`, fail: `有 ${targetMjs.length} 个待检 .mjs 但找不到 ${ESLINT}：先 npm install，再重跑` });
  else {
    const eslintPrefix = [path.join(REPO, ESLINT), '--no-config-lookup', '--config', path.join(REPO, 'eslint.config.js')];
    const stagedSet = new Set(stagedMjs);
    const hasOverlap = pushedMjs.some(f => stagedSet.has(f));
    const snapshots = [];
    if (hasOverlap) {
      snapshots.push(stagedMjs.map(file => ({ file, spec: `:${file}` })));
      snapshots.push(pushedMjs.map(file => ({ file, spec: `HEAD:${file}` })));
    } else if (stagedMjs.length || pushedMjs.length) {
      snapshots.push([
        ...stagedMjs.map(file => ({ file, spec: `:${file}` })),
        ...pushedMjs.map(file => ({ file, spec: `HEAD:${file}` })),
      ]);
    } else {
      snapshots.push(targetMjs.map(file => ({ file, spec: `HEAD:${file}` })));
    }
    const prepares = snapshots.map(specs => () => {
      const snap = materializeGitFiles(root, specs);
      return { root: snap.dir, args: [...eslintPrefix, ...snap.files], cleanup: snap.cleanup };
    });
    jobs.push({
      label: `ESLint（待检 .mjs ${targetMjs.length} 个）`,
      args: [...eslintPrefix, ...targetMjs],
      prepare: prepares[0],
      prepares,
    });
  }
  return jobs;
}

// ───────────────────────── 子进程：超时与进程树 ─────────────────────────

const live = new Set();
/** 子进程的环境：去掉 NODE_TEST_CONTEXT。硬包本身被测试嵌套调用时（端到端回归），这个变量会让里面再起的 node --test
 *  以为自己在测试文件里递归调用 run()，一个文件都不跑、还退出 0。 */
export const childEnv = () => { const e = { ...process.env }; delete e.NODE_TEST_CONTEXT; return e; };
// 结束整棵进程树（对齐 tools/run-tests.mjs 的 killTree）：POSIX 下子进程是进程组长（detached），向整组发信号，孙进程一起结束；
// Windows 用 taskkill.exe /PID <pid> /T /F。子进程自己已经退出、孙进程还攥着管道时也要向整组补一刀，所以这里不先判它退没退。
export function killTree(child, signal = 'SIGKILL') {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    const res = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 15000 });
    if (res.error || (res.status !== 0 && child.exitCode === null && child.signalCode === null)) { try { child.kill('SIGKILL'); } catch { /* 已退出 */ } }
    return;
  }
  try { process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch { /* 已退出 */ } }
}

// 跑一个子进程；到 deadline（绝对时间戳）还没结束就连同它的整棵进程树一起终止，按失败（code = null）返回，不让单个检查挂死整个硬包。
export function runWithDeadline(args, deadline, { env = childEnv(), root = REPO } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    live.add(child);
    let out = '', settled = false, timer;
    const collect = d => { out += d; };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const finish = r => { clearTimeout(timer); live.delete(child); if (!settled) { settled = true; resolve(r); } };
    timer = setTimeout(() => {
      killTree(child);
      // 不等 close：逃出进程组的孙进程只要还攥着管道，close 就永远不来；销毁管道后它们再写就 EPIPE
      child.stdout.destroy();
      child.stderr.destroy();
      finish({ code: null, out: `${out}\n超过剩余预算，已终止\n` });
    }, Math.max(0, deadline - Date.now()));
    child.on('error', e => finish({ code: null, out: `${out}\n启动失败：${e.message}\n` }));
    child.on('close', code => finish({ code, out }));
  });
}

/** 主进程收到信号时，由这里登记的清理把还在跑的子进程树全部结束。 */
export const killLive = () => { for (const c of live) killTree(c); };

async function run(ctx) {
  const budgetMs = ctx.opts['budget-ms'];
  const t0 = Date.now(), deadline = t0 + budgetMs;
  const off = ctx.onCleanup(killLive);
  try { return await runChecks(ctx, { budgetMs, t0, deadline }); } finally { off(); }
}

/** 跑完全部检查并给出 { data } 或 { exitCode: 4, data, error }。root、files 与 eslintOk 平时现取，测试可以注入（比如临时 git 仓或模拟缺 eslint）。 */
export async function runChecks(ctx, { budgetMs, t0, deadline, root = REPO, files = collectFiles(root), eslintOk = fs.existsSync(path.join(REPO, ESLINT)) }) {
  const mjs = files.files.filter(f => f.endsWith('.mjs'));
  const jobs = planChecks({ staged: files.staged, pushed: files.pushed, pushedBlobs: files.pushedBlobs, base: files.base, mjs, eslintOk, error: files.error, root });
  const results = await Promise.all(jobs.map(async j => {
    const start = Date.now();
    const done = r => ({ label: j.label, ms: Date.now() - start, ...r });
    if (j.fail) return done({ ok: false, code: 4, summary: j.fail });
    if (j.skipped) return done({ ok: true, code: 0, summary: j.skipped });
    const prepares = j.prepares ?? (j.prepare ? [j.prepare] : [null]);
    let last = null;
    try {
      for (const prep of prepares) {
        let env, runRoot = j.root, runArgs = j.args, cleanup = null, offCleanup = null;
        try {
          if (prep) {
            const p = prep();
            env = p.env;
            if (p.root) runRoot = p.root;
            if (p.args) runArgs = p.args;
            cleanup = p.cleanup ?? null;
            if (cleanup) offCleanup = ctx.onCleanup(cleanup);
          }
          const runOpts = env || runRoot ? { ...(env ? { env } : {}), ...(runRoot ? { root: runRoot } : {}) } : undefined;
          const { code, out } = await runWithDeadline(runArgs, deadline, runOpts);
          const c = testCounts(out);
          const summary = code === null ? tail(out) : (j.gate ? `pass ${c.pass ?? 0} / fail ${c.fail ?? 0} / skipped ${c.skipped ?? 0}` : tail(out)) || `退出码 ${code}`;
          last = { ok: code === 0 && (!j.gate || j.gate(c)), code, summary, detail: out.trim().split('\n').slice(-15).join('\n') };
          if (!last.ok) return done(last);
        } finally {
          offCleanup?.();
          cleanup?.();
        }
      }
      return done(last);
    } catch (e) {
      return done({ ok: false, code: null, summary: `没跑起来：${e.message}` });
    }
  }));
  const policy = validateTrackPolicy(root);
  results.push({ label: '轨道策略', ms: 0, ok: policy.ok, code: policy.ok ? 0 : 4, summary: policy.ok ? `${POLICY} 合法，${FORBIDDEN} 不存在` : policy.errors.join('；') });
  const failed = results.filter(r => !r.ok);
  const ms = Date.now() - t0, over = ms > budgetMs, slowWarning = ms > WARN_MS;
  results.forEach((r, i) => {
    ctx.out(`[${i + 1}/${results.length}] ${r.ok ? 'pass' : 'FAIL'}  ${r.label} · ${r.ms}ms · ${r.summary}`);
    if (!r.ok && r.detail) ctx.out(`${r.detail}\n`);
  });
  ctx.out(`推送前硬包：${results.length - failed.length}/${results.length} 通过，总耗时 ${ms}ms（预算 ${budgetMs}ms，快轨软告警线 ${WARN_MS}ms）${over ? ' · 超预算' : slowWarning ? ' · 超快轨线（只告警）' : ''}\n`);
  if (slowWarning && !over) ctx.warn('pre-push.slow', `总耗时 ${ms}ms，超过快轨软告警线 ${WARN_MS}ms（预算 ${budgetMs}ms 之内仍算通过）`, '各步耗时见上面的汇总；机器慢或待检文件多时属正常，要恢复 3 秒硬线加 --budget-ms 3000');
  const data = { passed: results.length - failed.length, total: results.length, ms, budgetMs, warnMs: WARN_MS, slowWarning, overBudget: over,
    files: { staged: files.staged.length, pushed: files.pushed.length, base: files.base?.ref ?? null }, results: results.map(({ detail, ...r }) => r) };
  if (!failed.length && !over) return { data };
  return { exitCode: 4, data, error: new CliError('contract.pre-push', `${failed.length} 项检查未通过${over ? '，总耗时超预算' : ''}`, { hint: '按上面 FAIL 项的输出修完再推送；规范见 docs/dev-pre-push-and-gpu-smoke.md' }) };
}

export const command = defineCommand({
  name: 'pre-push-check',
  summary: '推送前硬包：架构守卫、CI 分流单测、合规扫描（暂存区与待推送提交）、待检 .mjs 的 eslint 与轨道策略并行跑，任一条不过或总耗时超预算即失败（Fail-Closed）',
  usage: ['node tools/pre-push-check.mjs [--budget-ms <毫秒>]', 'npm run check:pre-push [-- --budget-ms <毫秒>]'],
  description: [`硬超时默认 ${DEFAULT_BUDGET_MS}ms：子进程到预算还没结束，就连同整棵进程树一起终止并判为失败；总耗时超过预算同样失败。超过 ${WARN_MS}ms 快轨软告警线只告警（slowWarning），不影响退出码。`,
    '待检文件 = 暂存区（git diff --cached）∪ 待推送提交（基点取上游 @{u}，没有上游时取 origin/main，都没有时只看暂存区），只算新增、复制、修改、改名。合规扫描对暂存区走 --staged，对待推送提交枚举 <基点>..HEAD 每一笔提交的变更 blob 分层扫描（中间提交引入违规后由后续提交删除或还原同样拦截）；ESLint 物化暂存区与 HEAD 快照到临时目录检查（不读工作区）。',
    '存在待检 .mjs 而本地没有 eslint 时判失败，不静默放行。',
    'CI 分流单测要求退出码 0 且 pass 大于 0、fail 与 skipped 都是 0；轨道策略校验 .orca/track-policy.json（Track 1 上限、红线正则没有被弱化、四项硬证据互不重复）且 .orca/bot-tools.json 不存在。',
    '规范见 docs/dev-pre-push-and-gpu-smoke.md。'],
  options: { 'budget-ms': { type: 'integer', arg: '<毫秒>', default: DEFAULT_BUDGET_MS, min: 100, describe: `硬超时：子进程超时被终止、总耗时超过即退出 4（默认 ${DEFAULT_BUDGET_MS}；写 ${WARN_MS} 即 3 秒硬线）` } },
  exitCodes: { 0: '全部通过', 2: '用法错误', 4: '有检查未通过、子进程超预算被终止，或总耗时超预算' },
  run,
});

if (isMain(import.meta.url)) await runCli(command);
