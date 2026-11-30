// 多机远程作业派发协议（A7 → A18）：
// - planRemoteDispatch：校验机器名、完整 40 位提交号、命令参数数组与安全相对取回路径，生成无 shell 拼接的 CLI 参数数组；
// - verifyRemoteArtifacts：按清单逐件在磁盘上重算字节数与 SHA-256，经 lstat + realpathSync + O_NOFOLLOW 拦截符号链接与越界路径；
// - dispatchRemoteJob：调用注入的 runner 或显式传入的 cliPath 子进程，解析结果信封与运行记录，验签并返回适配 queue.mjs 结算与 ledger.jsonl 的结构化结果；
// - createRemoteJobHandler：生成可挂载到 loadQueue(dir, { handlers: { remote } }) 的异步执行器。
// 架构边界：本模块不导入 beiming/ 目录之外的任何仓库模块，远端 CLI 路径或 runner 由宿主显式注入。
/* global AbortController */
import { Buffer } from 'node:buffer';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { isPlainObject } from './ledger.mjs';

const PROTOCOL = 'remote-dispatch/0.1';
const MACHINE_LABEL = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const COMMIT_SHA = /^[a-f0-9]{40}$/;
const RUN_ID = /^\d{8}-\d{6}-[a-f0-9]{7}-[a-f0-9]{4}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const KIND_LABEL = /^[a-zA-Z0-9_.-]{1,64}$/;
const RESERVED = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const CONTROL = /\p{Cc}/u;
const LEDGER_TIERS = new Set(['fable', 'opus', 'sonnet', 'haiku', 'other']);
const MAX_STDOUT_CHARS = 8 * 1024 * 1024;
const MAX_STDERR_CHARS = 2 * 1024 * 1024;
const KILL_GRACE_MS = 300;
const SETTLE_AFTER_KILL_MS = 150;
// 执行器收到中止信号后回报用量的停止确认时间；过了这段时间还没回报，这一轮标记待补账，回报晚到再补
const STOP_GRACE_MS = 200;

function codedError(code, message, details = {}, ErrorCtor = Error) {
  return Object.assign(new ErrorCtor(message), { code }, details);
}

function badArgument(message) {
  return codedError('usage.bad-argument', message, {}, TypeError);
}

function badPath(message) {
  return codedError('contract.bad-path', message);
}

function checkPlainString(value, name) {
  if (typeof value !== 'string' || !value || value.includes('\0') || CONTROL.test(value)) {
    throw badArgument(`${name} 必须是不含控制字符的非空字符串。`);
  }
  return value;
}

function checkBoolean(value, name) {
  if (typeof value !== 'boolean') throw badArgument(`${name} 必须是布尔值。`);
  return value;
}

function isSafeRelativePath(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || CONTROL.test(value)) return false;
  if (path.isAbsolute(value) || path.win32.isAbsolute(value)) return false;
  return value.split('/').every(segment =>
    segment &&
    segment !== '.' &&
    segment !== '..' &&
    !/[<>:"\\|?*]/.test(segment) &&
    segment === segment.trim() &&
    !segment.endsWith('.') &&
    !RESERVED.test(segment));
}

function isValidRunIdForCommit(runId, sha) {
  return typeof runId === 'string' && RUN_ID.test(runId) && runId.split('-')[2] === sha.slice(0, 7);
}

function checkCommandArgv(command) {
  if (!Array.isArray(command) || Object.getPrototypeOf(command) !== Array.prototype || command.length === 0) {
    throw badArgument('command 必须是非空字符串数组。');
  }
  const out = [];
  for (let i = 0; i < command.length; i += 1) {
    if (!Object.hasOwn(command, i)) throw badArgument('command 不得包含空洞。');
    const arg = command[i];
    if (typeof arg !== 'string' || arg.includes('\0')) {
      throw badArgument(`command[${i}] 必须是不含 NUL 字节的字符串。`);
    }
    if (i === 0 && arg.length === 0) throw badArgument('command[0] 不能为空字符串。');
    out.push(arg);
  }
  return out;
}

function checkFetchList(fetch) {
  if (fetch === undefined) return [];
  if (!Array.isArray(fetch) || Object.getPrototypeOf(fetch) !== Array.prototype) {
    throw badArgument('fetch 必须是相对路径字符串数组。');
  }
  const out = [];
  const seen = new Set();
  for (let i = 0; i < fetch.length; i += 1) {
    if (!Object.hasOwn(fetch, i)) throw badPath('fetch 不得包含空洞。');
    const rel = fetch[i];
    if (!isSafeRelativePath(rel)) {
      throw badPath(`fetch[${i}] 不是安全的相对路径：${typeof rel === 'string' ? rel : String(rel)}`);
    }
    const key = rel.normalize('NFC').toLowerCase();
    if (seen.has(key)) throw badPath(`fetch 路径重复或大小写冲突：${rel}`);
    seen.add(key);
    out.push(rel);
  }
  return out;
}

function pushOption(args, flag, value) {
  if (value.startsWith('-')) args.push(`${flag}=${value}`);
  else args.push(flag, value);
}

/**
 * 校验远程派发规格并构建无 shell 拼接的 CLI 参数数组。
 */
export function planRemoteDispatch(spec) {
  if (!isPlainObject(spec)) throw badArgument('远程派发规格必须是普通对象。');
  const {
    machine,
    commit,
    command,
    fetch,
    dest,
    setup = true,
    wait,
    keep = false,
    allowDirty = false,
    machinesFile,
    transport,
    ssh,
    shell,
    root,
    cliPath,
  } = spec;

  if (typeof machine !== 'string' || !MACHINE_LABEL.test(machine) || machine.endsWith('.') || RESERVED.test(machine)) {
    throw badArgument('machine 必须是 1–64 字符的 ASCII 机器标识，不得以连字符开头、不得以点结尾且不得为系统保留名。');
  }
  if (typeof commit !== 'string' || !COMMIT_SHA.test(commit)) {
    throw badArgument('commit 必须是 40 位小写十六进制 Git 提交号。');
  }
  const argv = checkCommandArgv(command);
  const fetchList = checkFetchList(fetch);
  checkBoolean(setup, 'setup');
  checkBoolean(keep, 'keep');
  checkBoolean(allowDirty, 'allowDirty');

  let waitSeconds;
  if (wait !== undefined) {
    if (typeof wait !== 'number' || !Number.isFinite(wait) || wait < 0) {
      throw badArgument('wait 必须是不小于 0 的有限秒数。');
    }
    waitSeconds = wait;
  }

  if (dest !== undefined) checkPlainString(dest, 'dest');
  if (machinesFile !== undefined) checkPlainString(machinesFile, 'machinesFile');
  if (transport !== undefined && transport !== 'ssh' && transport !== 'local') {
    throw badArgument('transport 只能是 ssh 或 local。');
  }
  if (ssh !== undefined) {
    checkPlainString(ssh, 'ssh');
    if (ssh.startsWith('-') || /\s/.test(ssh)) {
      throw badArgument('ssh 目标不得以连字符开头或包含空白字符。');
    }
  }
  if (shell !== undefined && shell !== 'posix' && shell !== 'powershell') {
    throw badArgument('shell 只能是 posix 或 powershell。');
  }
  if (root !== undefined) checkPlainString(root, 'root');
  if (cliPath !== undefined) checkPlainString(cliPath, 'cliPath');

  const args = ['run', machine, '--commit', commit, '--json'];
  if (!setup) args.push('--no-setup');
  if (allowDirty) args.push('--allow-dirty');
  if (waitSeconds !== undefined) args.push('--wait', String(waitSeconds));
  if (keep) args.push('--keep');
  if (dest !== undefined) pushOption(args, '--dest', dest);
  if (machinesFile !== undefined) pushOption(args, '--machines', machinesFile);
  if (transport !== undefined) args.push('--transport', transport);
  if (ssh !== undefined) pushOption(args, '--ssh', ssh);
  if (shell !== undefined) args.push('--shell', shell);
  if (root !== undefined) pushOption(args, '--root', root);
  for (const rel of fetchList) pushOption(args, '--fetch', rel);
  args.push('--', ...argv);

  return Object.freeze({
    protocol: PROTOCOL,
    machine,
    commit,
    command: Object.freeze(argv),
    fetch: Object.freeze(fetchList),
    dest: dest ?? null,
    setup,
    wait: waitSeconds ?? 0,
    keep,
    allowDirty,
    cliPath: cliPath ?? null,
    args: Object.freeze(args),
  });
}

function hashRegularFileNoFollow(resolvedRoot, relative) {
  const segments = relative.split('/');
  let current = resolvedRoot;
  for (const segment of segments) {
    current = path.join(current, segment);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return { error: { code: 'missing', message: `产物文件不存在：${relative}` } };
    if (stat.isSymbolicLink()) return { error: { code: 'symlink', message: `产物路径经过符号链接：${relative}` } };
  }
  let realTarget;
  try {
    realTarget = fs.realpathSync(current);
  } catch {
    return { error: { code: 'unreadable', message: `无法解析产物真实路径：${relative}` } };
  }
  if (realTarget !== current || !realTarget.startsWith(resolvedRoot + path.sep)) {
    return { error: { code: 'escape', message: `产物真实路径越出取回根目录：${relative}` } };
  }

  const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
  let fd;
  try {
    fd = fs.openSync(current, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (error) {
    if (error.code === 'ELOOP') return { error: { code: 'symlink', message: `产物是符号链接：${relative}` } };
    if (error.code === 'ENOENT') return { error: { code: 'missing', message: `产物文件不存在：${relative}` } };
    return { error: { code: 'unreadable', message: `无法打开产物文件（${error.code || error.message}）：${relative}` } };
  }
  try {
    const fstat = fs.fstatSync(fd, { bigint: true });
    if (!fstat.isFile()) return { error: { code: 'not-file', message: `产物不是普通文件：${relative}` } };
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let size = 0;
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
      size += bytesRead;
    }
    const after = fs.lstatSync(current, { bigint: true, throwIfNoEntry: false });
    if (!after || after.isSymbolicLink() || after.dev !== fstat.dev || after.ino !== fstat.ino) {
      return { error: { code: 'changed-during-read', message: `核验期间产物路径被替换：${relative}` } };
    }
    return { size, sha256: hash.digest('hex') };
  } finally {
    fs.closeSync(fd);
  }
}

function validateFetchedCrossCheck(manifest, fileFactsByPath, problems) {
  if (manifest.fetched === undefined) return;
  if (!Array.isArray(manifest.fetched) || !Array.isArray(manifest.files) || manifest.fetched.length !== manifest.files.length) {
    problems.push({ path: '.', code: 'fetched-mismatch', message: 'manifest.fetched 与 manifest.files 数量或类型不符。' });
    return;
  }
  const fetchedMap = new Map();
  let syntaxOk = true;
  for (let i = 0; i < manifest.fetched.length; i += 1) {
    const entry = Object.hasOwn(manifest.fetched, i) ? manifest.fetched[i] : null;
    if (!isPlainObject(entry) ||
        entry.kind !== 'remote-output' ||
        typeof entry.sha256 !== 'string' || !DIGEST.test(entry.sha256) ||
        !Number.isSafeInteger(entry.size) || entry.size < 0 ||
        typeof entry.path !== 'string' || !entry.path ||
        entry.path.includes('\\') || CONTROL.test(entry.path) ||
        entry.path.split('/').some(part => part === '.' || part === '..') ||
        fetchedMap.has(entry.path)) {
      problems.push({ path: typeof entry?.path === 'string' ? entry.path : '.', code: 'fetched-mismatch', message: 'manifest.fetched 条目格式、路径或摘要无效。' });
      syntaxOk = false;
      continue;
    }
    fetchedMap.set(entry.path, entry);
  }
  if (!syntaxOk || fileFactsByPath.size === 0) return;
  const firstPath = fileFactsByPath.keys().next().value;
  let matchingRoots = 0;
  for (const fetchedPath of fetchedMap.keys()) {
    if (fetchedPath !== firstPath && !fetchedPath.endsWith(`/${firstPath}`)) continue;
    const prefix = fetchedPath.slice(0, -firstPath.length);
    if ([...fileFactsByPath].every(([name, facts]) => {
      const got = fetchedMap.get(prefix + name);
      return got && got.size === facts.size && got.sha256 === facts.sha256;
    })) matchingRoots += 1;
  }
  if (matchingRoots !== 1) {
    problems.push({ path: '.', code: 'fetched-mismatch', message: 'manifest.fetched 与 manifest.files 路径前缀或摘要不一致。' });
  }
}

/**
 * 按远端清单独立重算本地磁盘产物的字节数与 SHA-256，拦截符号链接、路径越界与摘要篡改。
 */
export function verifyRemoteArtifacts(manifest, artifactRoot, options = {}) {
  if (!isPlainObject(manifest)) throw badArgument('manifest 必须是普通对象。');
  checkPlainString(artifactRoot, 'artifactRoot');
  if (!isPlainObject(options)) throw badArgument('options 必须是普通对象。');
  const { throwOnError = false, requireFiles = false } = options;
  checkBoolean(throwOnError, 'throwOnError');
  checkBoolean(requireFiles, 'requireFiles');

  const verified = [];
  const problems = [];
  let resolvedRoot = null;

  const rootStat = fs.lstatSync(artifactRoot, { throwIfNoEntry: false });
  if (!rootStat) {
    problems.push({ path: '.', code: 'missing-root', message: '取回根目录不存在。' });
  } else if (rootStat.isSymbolicLink()) {
    problems.push({ path: '.', code: 'symlink-root', message: '取回根目录不得是符号链接。' });
  } else {
    try {
      resolvedRoot = fs.realpathSync(artifactRoot);
      if (!fs.statSync(resolvedRoot).isDirectory()) {
        problems.push({ path: '.', code: 'not-directory', message: '取回根目录不是目录。' });
        resolvedRoot = null;
      }
    } catch {
      problems.push({ path: '.', code: 'unreadable-root', message: '无法解析取回根目录。' });
    }
  }

  if (manifest.fetchProblems !== undefined && manifest.fetchProblems !== null) {
    if (!Array.isArray(manifest.fetchProblems)) {
      problems.push({ path: '.', code: 'invalid-fetch-problems', message: 'manifest.fetchProblems 必须是数组。' });
    } else if (manifest.fetchProblems.length > 0) {
      problems.push({ path: '.', code: 'fetch-problems', message: `远端取回记录存在 ${manifest.fetchProblems.length} 项错误。` });
    }
  }

  const declaredOutputs = new Map();
  if (manifest.envelope !== undefined && manifest.envelope !== null) {
    if (!isPlainObject(manifest.envelope)) {
      problems.push({ path: '.', code: 'invalid-envelope', message: '运行信封必须是普通对象。' });
    } else if (manifest.envelope.outputs !== undefined) {
      if (!Array.isArray(manifest.envelope.outputs)) {
        problems.push({ path: '.', code: 'invalid-envelope', message: '运行信封缺少有效的 outputs 数组。' });
      } else {
        for (let i = 0; i < manifest.envelope.outputs.length; i += 1) {
          const item = Object.hasOwn(manifest.envelope.outputs, i) ? manifest.envelope.outputs[i] : null;
          if (!isPlainObject(item) || !isSafeRelativePath(item.path)) {
            problems.push({
              path: typeof item?.path === 'string' ? item.path : '<unknown>',
              code: 'invalid-output',
              message: '运行信封 outputs 包含格式或路径无效的条目。',
            });
            continue;
          }
          const norm = item.path.normalize('NFC').toLowerCase();
          if (declaredOutputs.has(norm)) {
            problems.push({ path: item.path, code: 'duplicate-output', message: `运行信封重复或大小写冲突声明产物：${item.path}` });
            continue;
          }
          if (item.kind != null && (typeof item.kind !== 'string' || !KIND_LABEL.test(item.kind))) {
            problems.push({ path: item.path, code: 'invalid-kind', message: `产物类型标记无效：${item.path}` });
            continue;
          }
          if (item.sha256 != null && (typeof item.sha256 !== 'string' || !DIGEST.test(item.sha256))) {
            problems.push({ path: item.path, code: 'invalid-output-sha256', message: `运行信封声明的 SHA-256 格式无效：${item.path}` });
            continue;
          }
          declaredOutputs.set(norm, { path: item.path, kind: item.kind ?? null, sha256: item.sha256 ?? null });
        }
      }
    }
  }

  const fileFactsByPath = new Map();
  if (!Array.isArray(manifest.files)) {
    problems.push({ path: '.', code: 'invalid-manifest', message: '清单缺少有效的 files 数组。' });
  } else {
    if (requireFiles && manifest.files.length === 0) {
      problems.push({ path: '.', code: 'empty-manifest', message: '清单中没有任何产物文件。' });
    }
    const seenNames = new Set();
    for (let i = 0; i < manifest.files.length; i += 1) {
      const entry = Object.hasOwn(manifest.files, i) ? manifest.files[i] : null;
      if (!isPlainObject(entry) || typeof entry.path !== 'string') {
        problems.push({ path: '<unknown>', code: 'invalid-entry', message: '清单条目格式无效。' });
        continue;
      }
      if (!isSafeRelativePath(entry.path)) {
        problems.push({ path: entry.path, code: 'bad-path', message: `清单包含不安全的相对路径：${entry.path}` });
        continue;
      }
      const norm = entry.path.normalize('NFC').toLowerCase();
      if (seenNames.has(norm)) {
        problems.push({ path: entry.path, code: 'duplicate-path', message: `清单路径重复或大小写冲突：${entry.path}` });
        continue;
      }
      seenNames.add(norm);
      if (typeof entry.sha256 !== 'string' || !DIGEST.test(entry.sha256) || !Number.isSafeInteger(entry.size) || entry.size < 0) {
        problems.push({ path: entry.path, code: 'invalid-entry', message: `清单条目的 size 或 sha256 无效：${entry.path}` });
        continue;
      }
      fileFactsByPath.set(entry.path, { size: entry.size, sha256: entry.sha256 });

      const declared = declaredOutputs.get(norm);
      if (declared) {
        if (declared.path !== entry.path) {
          problems.push({
            path: entry.path,
            code: 'envelope-path-mismatch',
            message: `信封声明路径（${declared.path}）与清单路径（${entry.path}）大小写不一致`,
          });
          continue;
        }
        if (declared.sha256 != null && declared.sha256 !== entry.sha256) {
          problems.push({ path: entry.path, code: 'envelope-mismatch', message: `信封声明的 SHA-256 与清单不一致：${entry.path}` });
          continue;
        }
      }
      if (!resolvedRoot) continue;

      const got = hashRegularFileNoFollow(resolvedRoot, entry.path);
      if (got.error) {
        problems.push({ path: entry.path, ...got.error });
        continue;
      }
      if (got.size !== entry.size) {
        problems.push({
          path: entry.path,
          code: 'size-mismatch',
          message: `产物字节数不一致（清单 ${entry.size}，磁盘 ${got.size}）：${entry.path}`,
        });
        continue;
      }
      if (got.sha256 !== entry.sha256) {
        problems.push({
          path: entry.path,
          code: 'sha256-mismatch',
          message: `产物 SHA-256 校验不一致（清单 ${entry.sha256.slice(0, 12)}，磁盘 ${got.sha256.slice(0, 12)}）：${entry.path}`,
        });
        continue;
      }
      verified.push({
        path: entry.path,
        size: got.size,
        sha256: got.sha256,
        ...(declared?.kind != null && { kind: declared.kind }),
      });
    }
    for (const [norm, declared] of declaredOutputs) {
      if (!seenNames.has(norm)) {
        problems.push({
          path: declared.path,
          code: 'missing-declared-output',
          message: `运行信封声明的产物未出现在取回清单中：${declared.path}`,
        });
      }
    }
  }

  validateFetchedCrossCheck(manifest, fileFactsByPath, problems);

  const result = { ok: problems.length === 0, root: resolvedRoot, verified, problems };
  if (throwOnError && !result.ok) {
    throw codedError(
      'remote.artifact-integrity',
      `远端产物完整性校验失败：${problems.map(p => p.message).join('；')}`,
      { problems, verified },
    );
  }
  return result;
}

function parseJsonEnvelope(stdout) {
  if (typeof stdout !== 'string') return null;
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    const whole = JSON.parse(trimmed);
    if (isPlainObject(whole)) return whole;
  } catch { /* 按行回退 */ }
  const lines = trimmed.split(/\r?\n/).reverse();
  for (const line of lines) {
    const candidate = line.trim();
    if (!candidate.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (isPlainObject(parsed)) return parsed;
    } catch { /* 继续 */ }
  }
  return null;
}

function checkTimeoutMs(timeoutMs) {
  if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)) {
    throw badArgument('timeoutMs 必须是正整数毫秒。');
  }
}

function createAbortError(signal, details = {}) {
  const reason = signal?.reason;
  const baseMessage = reason instanceof Error && reason.message
    ? `远程派发已取消：${reason.message}`
    : typeof reason === 'string' && reason
      ? `远程派发已取消：${reason}`
      : '远程派发已取消。';
  const suffix = details.killFailed && details.killReason
    ? `（未能确认终止进程树：${details.killReason}）`
    : '';
  return codedError('remote.aborted', `${baseMessage}${suffix}`, {
    cause: reason,
    ...details,
  });
}

function resolveWindowsSystemTool(relativeSubpath, fallbackName) {
  const sysRoot = process.env.SystemRoot || process.env.WINDIR;
  if (typeof sysRoot === 'string' && sysRoot) {
    const candidate = path.win32.join(sysRoot, 'System32', relativeSubpath);
    if (fs.existsSync(candidate)) return candidate;
  }
  return fallbackName;
}

function queryWindowsProcessIdentity(pid, callback) {
  if (!Number.isSafeInteger(pid) || pid <= 1) {
    callback(null);
    return null;
  }
  const ps = resolveWindowsSystemTool('WindowsPowerShell\\v1.0\\powershell.exe', 'powershell.exe');
  const script = [
    `$p = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = ${pid}" -ErrorAction SilentlyContinue`,
    'if ($null -eq $p) { exit 2 }',
    '$c = if ($null -ne $p.CreationDate) { $p.CreationDate.ToFileTimeUtc() } else { "" }',
    'Write-Output "$($p.ParentProcessId)|$c"',
  ].join('; ');
  try {
    const probe = execFile(ps, ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      maxBuffer: 64 * 1024,
    }, (error, stdout) => {
      if (error || typeof stdout !== 'string') {
        callback(null);
        return;
      }
      const line = stdout.trim().split(/\r?\n/).at(-1)?.trim() ?? '';
      const parts = line.split('|');
      if (parts.length !== 2 || !/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1])) {
        callback(null);
        return;
      }
      const ppid = Number(parts[0]);
      if (!Number.isSafeInteger(ppid) || ppid <= 0) {
        callback(null);
        return;
      }
      callback({ pid, ppid, creationTicks: parts[1] });
    });
    probe.unref?.();
    return probe;
  } catch {
    callback(null);
    return null;
  }
}

function terminateWindowsChildTree({ child, isExited, expectedIdentity }, done) {
  const pid = child.pid;
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid || pid === process.ppid) {
    done({ killed: false, reason: '缺少有效的受管子进程号，未执行终止。' });
    return;
  }
  if (isExited()) {
    done({ killed: false, reason: '受管子进程已退出，为避免进程号复用误杀，未按进程号终止进程树。' });
    return;
  }
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error?.code === 'ESRCH') {
      done({ killed: false, reason: '受管子进程已不存在，未按进程号终止进程树。' });
      return;
    }
  }
  queryWindowsProcessIdentity(pid, current => {
    if (isExited()) {
      done({ killed: false, reason: '受管子进程在校验期间已退出，为避免进程号复用误杀，未按进程号终止进程树。' });
      return;
    }
    if (!current || current.ppid !== process.pid) {
      done({ killed: false, reason: '无法确认目标进程号仍属于本进程派生的原受管子进程，未执行终止。' });
      return;
    }
    if (expectedIdentity && current.creationTicks !== expectedIdentity.creationTicks) {
      done({ killed: false, reason: '目标进程号的创建时间与原受管子进程不符，未执行终止。' });
      return;
    }
    const taskkill = resolveWindowsSystemTool('taskkill.exe', 'taskkill.exe');
    try {
      const killer = execFile(taskkill, ['/PID', String(pid), '/T', '/F'], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
        maxBuffer: 64 * 1024,
      }, error => {
        if (error) {
          done({ killed: false, reason: `按进程号终止 Windows 进程树失败（${error.code || error.message}）。` });
          return;
        }
        done({ killed: true, reason: null });
      });
      killer.unref?.();
    } catch (error) {
      done({ killed: false, reason: `无法启动 taskkill 按进程号终止进程树（${error.code || error.message}）。` });
    }
  });
}

function spawnRemoteCli(cliPath, args, { cwd, env, signal, timeoutMs } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : codedError('remote.aborted', '远程派发已取消。'));
      return;
    }
    const isWin = process.platform === 'win32';
    let stdout = '';
    let stderr = '';
    let settled = false;
    let stopping = false;
    let timedOut = false;
    let childExited = false;
    let exitInfo = null;
    let killFailed = false;
    let killReason = null;
    let winIdentity = null;
    let winIdentityProbe = null;
    let timer = null;
    let killTimer = null;
    let settleTimer = null;
    const child = spawn(process.execPath, [cliPath, ...args], {
      cwd,
      env,
      detached: !isWin,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const isExited = () => childExited || child.exitCode !== null || child.signalCode !== null;
    const destroyStreams = () => {
      try { child.stdout?.destroy(); } catch { /* 管道已关闭 */ }
      try { child.stderr?.destroy(); } catch { /* 管道已关闭 */ }
    };
    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      if (settleTimer) {
        clearTimeout(settleTimer);
        settleTimer = null;
      }
      if (signal) signal.removeEventListener('abort', onAbort);
      if (winIdentityProbe && winIdentityProbe.exitCode === null) {
        try { winIdentityProbe.kill(); } catch { /* 已退出 */ }
      }
      winIdentityProbe = null;
    };
    const finish = result => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const scheduleSettleFallback = fallbackSignal => {
      if (settleTimer || settled) return;
      settleTimer = setTimeout(() => {
        finish({
          exitCode: exitInfo?.code ?? child.exitCode ?? null,
          signal: exitInfo?.signal ?? child.signalCode ?? fallbackSignal,
          timedOut,
          stdout,
          stderr,
          error: null,
          ...(killFailed ? { killFailed: true, killReason } : {}),
        });
      }, SETTLE_AFTER_KILL_MS);
      settleTimer.unref?.();
    };
    const signalPosixTree = sig => {
      const pid = child.pid;
      if (!Number.isSafeInteger(pid) || pid <= 1) return;
      let groupSent = false;
      try {
        process.kill(-pid, sig);
        groupSent = true;
      } catch (error) {
        if (error?.code !== 'ESRCH' && error?.code !== 'EPERM') {
          killFailed = true;
          killReason = error?.message || String(error);
        }
      }
      if (!groupSent && !isExited()) {
        try { child.kill(sig); } catch { /* 已退出 */ }
      }
    };
    const stopChild = () => {
      if (stopping || settled) return;
      stopping = true;
      if (isWin) {
        terminateWindowsChildTree({ child, isExited, expectedIdentity: winIdentity }, outcome => {
          if (settled) return;
          if (!outcome.killed) {
            killFailed = true;
            killReason = outcome.reason;
          }
          destroyStreams();
          scheduleSettleFallback(outcome.killed ? 'SIGKILL' : null);
        });
        return;
      }
      signalPosixTree('SIGINT');
      killTimer = setTimeout(() => {
        if (settled) return;
        signalPosixTree('SIGKILL');
        destroyStreams();
        scheduleSettleFallback('SIGKILL');
      }, KILL_GRACE_MS);
      killTimer.unref?.();
    };
    const onAbort = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      stopChild();
    };

    if (isWin) {
      child.on('spawn', () => {
        if (settled || isExited() || !Number.isSafeInteger(child.pid) || child.pid <= 1) return;
        winIdentityProbe = queryWindowsProcessIdentity(child.pid, identity => {
          winIdentityProbe = null;
          if (!settled && !isExited() && identity && identity.ppid === process.pid) {
            winIdentity = identity;
          }
        });
      });
    }

    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        timer = null;
        timedOut = true;
        stopChild();
      }, timeoutMs);
    }

    child.stdout.on('data', chunk => {
      if (stdout.length < MAX_STDOUT_CHARS) stdout += chunk.toString('utf8').slice(0, MAX_STDOUT_CHARS - stdout.length);
    });
    child.stderr.on('data', chunk => {
      if (stderr.length < MAX_STDERR_CHARS) stderr += chunk.toString('utf8').slice(0, MAX_STDERR_CHARS - stderr.length);
    });
    child.on('exit', (code, termSignal) => {
      childExited = true;
      exitInfo = { code, signal: termSignal };
    });
    child.on('error', error => {
      destroyStreams();
      finish({ exitCode: null, signal: null, timedOut, stdout, stderr, error });
    });
    child.on('close', (code, termSignal) => {
      finish({
        exitCode: code,
        signal: termSignal,
        timedOut,
        stdout,
        stderr,
        error: null,
        ...(killFailed ? { killFailed: true, killReason } : {}),
      });
    });
  });
}

function readOptionalManifest(rawPath, cwd) {
  if (typeof rawPath !== 'string' || !rawPath) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(path.resolve(cwd, rawPath), 'utf8'));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// 执行器停下时交回的东西（返回值，或抛出的带 cost 的错误）里的用量，取法与正常完成时一致
function extractOutcomeCost(outcome, elapsedMs, baseCost, cwd) {
  if (outcome === null || typeof outcome !== 'object') {
    return extractRemoteCost(null, null, null, elapsedMs, baseCost);
  }
  let envelope = null;
  if (typeof outcome.stdout === 'string') {
    envelope = parseJsonEnvelope(outcome.stdout);
  } else if (isPlainObject(outcome.envelope)) {
    envelope = outcome.envelope;
  } else if (isPlainObject(outcome)) {
    envelope = outcome;
  }
  let manifest = null;
  if (isPlainObject(outcome.manifest)) {
    manifest = outcome.manifest;
  } else {
    const rawManifestPath = outcome.manifestPath ?? outcome.runJson ?? envelope?.runJson ?? null;
    manifest = readOptionalManifest(rawManifestPath, cwd);
  }
  return extractRemoteCost(outcome, manifest, envelope, elapsedMs, baseCost);
}

function invokeRemoteRunner(runner, plan, { signal, timeoutMs, startedAt, baseCost, cwd }) {
  return new Promise((resolve, reject) => {
    const elapsed = () => Math.max(0, performance.now() - startedAt);
    if (signal?.aborted) {
      reject(createAbortError(signal, { cost: extractRemoteCost(null, null, null, elapsed(), baseCost) }));
      return;
    }

    const controller = new AbortController();
    let settled = false;
    let runnerFinished = false;
    let stopReason = null;
    let timer = null;
    let graceTimer = null;
    let resolvePending = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      if (signal) signal.removeEventListener('abort', onExternalAbort);
    };
    const settleResolve = value => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const settleReject = error => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const makeStopError = (reason, outcome, pending = {}) => {
      const extra = { cost: extractOutcomeCost(outcome, elapsed(), baseCost, cwd), ...pending };
      if (reason === 'aborted') {
        return createAbortError(signal, extra);
      }
      return codedError('remote.timeout', '远程派发超时。', {
        exitCode: 124,
        ...extra,
      });
    };
    const beginStop = reason => {
      if (settled || runnerFinished) return;
      if (stopReason === null || (reason === 'aborted' && stopReason !== 'aborted')) {
        stopReason = reason;
      }
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (!controller.signal.aborted) {
        if (reason === 'aborted') {
          const fallbackErr = createAbortError(signal, { cost: extractRemoteCost(null, null, null, elapsed(), baseCost) });
          controller.abort(signal.reason !== undefined ? signal.reason : fallbackErr);
        } else {
          controller.abort(codedError('remote.timeout', '远程派发超时。', { exitCode: 124 }));
        }
      }
      // 执行器过了停止确认时间还没交回结果：先按待补账返回，它之后交回的用量由 pendingSettlement 送出
      graceTimer ??= setTimeout(() => {
        graceTimer = null;
        const pendingSettlement = new Promise(done => {
          resolvePending = done;
        });
        settleReject(makeStopError(stopReason, null, { settlementPending: true, pendingSettlement }));
      }, STOP_GRACE_MS);
    };
    const onExternalAbort = () => beginStop('aborted');

    if (signal) signal.addEventListener('abort', onExternalAbort, { once: true });
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        timer = null;
        beginStop('timeout');
      }, timeoutMs);
    }

    const handleRunnerOutcome = (ok, outcome) => {
      if (runnerFinished) return;
      runnerFinished = true;
      if (settled) {
        if (resolvePending) {
          const deliver = resolvePending;
          resolvePending = null;
          deliver({ cost: extractOutcomeCost(outcome, elapsed(), baseCost, cwd) });
        }
        return;
      }
      if (signal?.aborted || stopReason === 'aborted') {
        settleReject(makeStopError('aborted', outcome));
        return;
      }
      if (stopReason === 'timeout') {
        settleReject(makeStopError('timeout', outcome));
        return;
      }
      if (ok) settleResolve(outcome);
      else settleReject(outcome);
    };

    let runnerPromise;
    try {
      runnerPromise = Promise.resolve(runner(plan, { signal: controller.signal }));
    } catch (error) {
      handleRunnerOutcome(false, error);
      return;
    }

    runnerPromise.then(
      value => handleRunnerOutcome(true, value),
      error => handleRunnerOutcome(false, error),
    );
  });
}

function firstFiniteNonNeg(...values) {
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
  }
  return undefined;
}

function firstNonNegSafeInt(...values) {
  for (const v of values) {
    if (Number.isSafeInteger(v) && v >= 0) return v;
  }
  return undefined;
}

function sanitizeTokensByTier(rawTokens) {
  if (!isPlainObject(rawTokens)) return undefined;
  const clean = {};
  let total = 0;
  let kept = 0;
  for (const [tier, value] of Object.entries(rawTokens)) {
    if (!LEDGER_TIERS.has(tier)) continue;
    if (!Number.isSafeInteger(value) || value < 0) continue;
    if (!Number.isSafeInteger(total + value)) continue;
    clean[tier] = value;
    total += value;
    kept += 1;
  }
  return kept > 0 ? clean : undefined;
}

function sanitizeFrameMetas(rawMetas) {
  if (!Array.isArray(rawMetas)) return undefined;
  const clean = [];
  let totalMs = 0;
  for (let i = 0; i < rawMetas.length; i += 1) {
    if (!Object.hasOwn(rawMetas, i)) continue;
    const item = rawMetas[i];
    const ms = isPlainObject(item) && isPlainObject(item.timing) ? item.timing.renderMs : undefined;
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) continue;
    if (!Number.isFinite(totalMs + ms)) continue;
    totalMs += ms;
    clean.push({ timing: { renderMs: ms } });
  }
  return clean.length > 0 ? clean : undefined;
}

function extractRemoteCost(raw, manifest, envelope, elapsedMs, baseCost) {
  const sources = [raw?.cost, envelope?.cost, manifest?.envelope?.cost, baseCost].filter(isPlainObject);
  const pick = key => sources.map(s => s[key]);
  const secToMs = s => (typeof s === 'number' && Number.isFinite(s) && s >= 0 ? s * 1000 : undefined);

  const wallMs = firstFiniteNonNeg(
    ...pick('wallMs'),
    secToMs(manifest?.wallSeconds),
    secToMs(manifest?.timing?.total),
    secToMs(envelope?.remote?.timing?.total),
    elapsedMs,
    0,
  );
  const gpuSeconds = firstFiniteNonNeg(...pick('gpuSeconds'), manifest?.timing?.gpuSeconds);
  let frameMetas;
  for (const src of sources) {
    frameMetas = sanitizeFrameMetas(src.frameMetas);
    if (frameMetas !== undefined) break;
  }
  let tokensByTier;
  for (const src of sources) {
    tokensByTier = sanitizeTokensByTier(src.tokensByTier);
    if (tokensByTier !== undefined) break;
  }
  const renderedFrames = firstNonNegSafeInt(...pick('renderedFrames'), 0);
  const deliveredFrames = firstNonNegSafeInt(...pick('deliveredFrames'), 0);
  const diskBytes = firstNonNegSafeInt(...pick('diskBytes'));

  const cost = { wallMs, renderedFrames, deliveredFrames };
  if (gpuSeconds !== undefined) cost.gpuSeconds = gpuSeconds;
  if (frameMetas !== undefined) cost.frameMetas = frameMetas;
  if (tokensByTier !== undefined) cost.tokensByTier = tokensByTier;
  if (diskBytes !== undefined) cost.diskBytes = diskBytes;
  return cost;
}

function sanitizeTiming(timing) {
  if (!isPlainObject(timing)) return null;
  const out = {};
  for (const [key, value] of Object.entries(timing)) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) out[key] = value;
  }
  return out;
}

/**
 * 派发一次远程作业：调用注入的 runner 或显式传入的 cliPath 子进程，
 * 读回运行记录并逐件校验磁盘 SHA-256，返回可直接交给 queue.mjs 结算与记账的结果对象。
 */
export async function dispatchRemoteJob(spec, options = {}) {
  if (!isPlainObject(options)) throw badArgument('options 必须是普通对象。');
  const plan = planRemoteDispatch(spec);
  const {
    runner,
    cliPath: cliOverride,
    cwd = process.cwd(),
    env,
    signal,
    timeoutMs,
    verify = true,
    artifactRoot: artifactRootOverride,
    cost: baseCost,
  } = options;

  checkBoolean(verify, 'verify');
  if (runner !== undefined && typeof runner !== 'function') throw badArgument('runner 必须是函数。');
  if (cliOverride !== undefined) checkPlainString(cliOverride, 'cliPath');
  checkTimeoutMs(timeoutMs);
  if (baseCost !== undefined && !isPlainObject(baseCost)) throw badArgument('cost 必须是普通对象。');

  const resolvedCliPath = cliOverride ?? plan.cliPath;
  if (!runner && !resolvedCliPath) {
    throw badArgument('dispatchRemoteJob 需要提供 runner 函数或显式的 cliPath。');
  }
  signal?.throwIfAborted();

  const startedAt = performance.now();
  let raw;
  if (runner) {
    raw = await invokeRemoteRunner(runner, plan, { signal, timeoutMs, startedAt, baseCost, cwd });
  } else {
    raw = await spawnRemoteCli(resolvedCliPath, plan.args, { cwd, env, signal, timeoutMs });
  }
  const elapsedMs = Math.max(0, performance.now() - startedAt);

  if (!isPlainObject(raw)) {
    if (signal?.aborted) {
      throw createAbortError(signal, { cost: extractRemoteCost(null, null, null, elapsedMs, baseCost) });
    }
    throw codedError('remote.bad-response', '远程执行器没有返回有效的结果对象。', {
      cost: extractRemoteCost(null, null, null, elapsedMs, baseCost),
    });
  }

  let envelope;
  let exitCode;
  if (typeof raw.stdout === 'string') {
    envelope = parseJsonEnvelope(raw.stdout);
    exitCode = raw.exitCode ?? raw.status ?? envelope?.exitCode ?? null;
    const rawCost = extractRemoteCost(raw, null, envelope, elapsedMs, baseCost);
    const killDetails = raw.killFailed ? { killFailed: true, killReason: raw.killReason } : {};
    if (raw.error) {
      throw codedError('remote.spawn-failed', `无法启动远程 CLI：${raw.error.message || String(raw.error)}`, {
        exitCode: exitCode ?? 3,
        cost: rawCost,
      });
    }
    if (raw.timedOut === true) {
      const timeoutMsg = raw.killFailed
        ? `远程派发子进程超时，但未能确认终止进程树：${raw.killReason}`
        : '远程派发子进程超时并已终止。';
      throw codedError('remote.timeout', timeoutMsg, {
        exitCode: 124,
        ...killDetails,
        cost: rawCost,
      });
    }
    if (signal?.aborted) {
      throw createAbortError(signal, { ...killDetails, cost: rawCost });
    }
    if (raw.signal != null) {
      const sigCode = raw.signal === 'SIGINT' ? 130 : raw.signal === 'SIGTERM' ? 143 : 1;
      throw codedError('remote.signaled', `远程派发子进程被信号 ${raw.signal} 终止。`, {
        exitCode: sigCode,
        signal: raw.signal,
        ...killDetails,
        cost: rawCost,
      });
    }
    if (!envelope) {
      throw codedError('remote.bad-envelope', `远程 CLI 未输出有效的 JSON 信封（退出码 ${exitCode ?? '未知'}）。`, {
        exitCode: exitCode ?? 1,
        cost: extractRemoteCost(raw, null, null, elapsedMs, baseCost),
      });
    }
  } else {
    envelope = raw;
    exitCode = raw.exitCode ?? (raw.ok === true ? 0 : raw.ok === false ? 1 : null);
    const rawCost = extractRemoteCost(raw, null, envelope, elapsedMs, baseCost);
    if (raw.timedOut === true) {
      throw codedError('remote.timeout', '远程派发超时。', {
        exitCode: 124,
        cost: rawCost,
      });
    }
    if (signal?.aborted) {
      throw createAbortError(signal, { cost: rawCost });
    }
    if (raw.signal != null) {
      const sigCode = raw.signal === 'SIGINT' ? 130 : raw.signal === 'SIGTERM' ? 143 : 1;
      throw codedError('remote.signaled', `远程派发被信号 ${raw.signal} 终止。`, {
        exitCode: sigCode,
        signal: raw.signal,
        cost: rawCost,
      });
    }
  }

  const rawManifestPath = raw.manifestPath ?? raw.runJson ?? envelope?.runJson ?? null;
  const resolvedManifestPath = typeof rawManifestPath === 'string' && rawManifestPath
    ? path.resolve(cwd, rawManifestPath)
    : null;

  let manifest = null;
  if (raw.manifest !== undefined) {
    if (!isPlainObject(raw.manifest)) {
      throw codedError('remote.bad-manifest', '远程运行记录必须是普通对象。', {
        exitCode: exitCode ?? 1,
        cost: extractRemoteCost(raw, null, envelope, elapsedMs, baseCost),
      });
    }
    manifest = raw.manifest;
  } else if (resolvedManifestPath) {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(resolvedManifestPath, 'utf8'));
    } catch (error) {
      throw codedError('remote.bad-manifest', `无法读取远程运行记录：${error.message}`, {
        exitCode: exitCode ?? 1,
        cost: extractRemoteCost(raw, null, envelope, elapsedMs, baseCost),
      });
    }
    if (!isPlainObject(parsed)) {
      throw codedError('remote.bad-manifest', '远程运行记录 JSON 不是对象。', {
        exitCode: exitCode ?? 1,
        cost: extractRemoteCost(raw, null, envelope, elapsedMs, baseCost),
      });
    }
    manifest = parsed;
  }

  const runId = manifest?.runId ?? envelope?.remote?.runId ?? raw.runId ?? null;
  const cost = extractRemoteCost(raw, manifest, envelope, elapsedMs, baseCost);
  const effectiveSha = manifest ? manifest.sha : (raw.sha ?? plan.commit);
  const remoteMeta = {
    protocol: plan.protocol,
    machine: plan.machine,
    runId: typeof runId === 'string' ? runId : null,
    sha: typeof effectiveSha === 'string' ? effectiveSha : plan.commit,
    exitCode: Number.isInteger(exitCode) ? exitCode : (manifest?.exitCode ?? 0),
    platform: typeof (manifest?.machine?.platform ?? envelope?.remote?.machine?.platform) === 'string'
      ? (manifest?.machine?.platform ?? envelope?.remote?.machine?.platform)
      : null,
    arch: typeof (manifest?.machine?.arch ?? envelope?.remote?.machine?.arch) === 'string'
      ? (manifest?.machine?.arch ?? envelope?.remote?.machine?.arch)
      : null,
    transport: typeof manifest?.transport === 'string' ? manifest.transport : null,
    timing: sanitizeTiming(manifest?.timing ?? envelope?.remote?.timing),
    verified: verify,
  };

  // 提交号校验：有 manifest 时必须显式存在且严格匹配；无 manifest 但带 raw.sha 时同样校验
  if (manifest) {
    if (typeof manifest.sha !== 'string' || !COMMIT_SHA.test(manifest.sha) || manifest.sha !== plan.commit) {
      throw codedError(
        'remote.commit-mismatch',
        `远端运行记录缺少提交号或与请求的提交（${plan.commit.slice(0, 12)}）不一致。`,
        { exitCode: 4, cost, remote: remoteMeta },
      );
    }
    if (manifest.runId !== undefined && !isValidRunIdForCommit(manifest.runId, plan.commit)) {
      throw codedError(
        'remote.bad-manifest',
        '远端运行记录的 runId 格式无效或与提交号前缀不符。',
        { exitCode: 4, cost, remote: remoteMeta },
      );
    }
  } else if (raw.sha !== undefined && raw.sha !== plan.commit) {
    throw codedError(
      'remote.commit-mismatch',
      `远端实际运行的提交（${String(raw.sha).slice(0, 12)}）与请求的提交（${plan.commit.slice(0, 12)}）不一致。`,
      { exitCode: 4, cost, remote: remoteMeta },
    );
  }

  // 远端失败判定（含内层 manifest.error 与 manifest.envelope 失败状态）
  const innerEnvelope = manifest?.envelope;
  const innerEnvelopeFailed = innerEnvelope !== undefined && innerEnvelope !== null && (
    !isPlainObject(innerEnvelope) ||
    innerEnvelope.ok !== true ||
    innerEnvelope.exitCode !== 0 ||
    innerEnvelope.error != null
  );
  const effectiveCode = Number.isInteger(exitCode) ? exitCode : (manifest?.exitCode ?? (envelope?.ok === false ? 1 : 0));
  if (effectiveCode !== 0 ||
      envelope?.ok === false ||
      envelope?.error != null ||
      (manifest?.exitCode !== undefined && manifest.exitCode !== 0) ||
      manifest?.error != null ||
      innerEnvelopeFailed) {
    const errObj = envelope?.error ?? (isPlainObject(innerEnvelope) ? innerEnvelope.error : null) ?? null;
    const errCode = typeof errObj?.code === 'string' && errObj.code ? errObj.code : 'remote.dispatch-failed';
    const errMsg = typeof errObj?.message === 'string' && errObj.message
      ? errObj.message
      : typeof manifest?.error === 'string' && manifest.error
        ? manifest.error
        : `远端作业失败（退出码 ${effectiveCode || (isPlainObject(innerEnvelope) && Number.isInteger(innerEnvelope.exitCode) ? innerEnvelope.exitCode : 1)}）。`;
    const failExitCode = effectiveCode !== 0 ? effectiveCode : (isPlainObject(innerEnvelope) && Number.isInteger(innerEnvelope.exitCode) && innerEnvelope.exitCode !== 0 ? innerEnvelope.exitCode : 1);
    throw codedError(errCode, errMsg, { exitCode: failExitCode, cost, remote: { ...remoteMeta, exitCode: failExitCode } });
  }

  let outputs = [];
  if (verify) {
    const declaredEnvelopeOutputs = Array.isArray(manifest?.envelope?.outputs)
      ? manifest.envelope.outputs
      : Array.isArray(envelope?.outputs)
        ? envelope.outputs
        : [];
    if (!manifest) {
      if (plan.fetch.length > 0 || declaredEnvelopeOutputs.length > 0) {
        throw codedError('remote.missing-manifest', '缺少远端运行记录，无法独立核验产物完整性。', { cost, remote: remoteMeta });
      }
    } else {
      const candidateRoot = artifactRootOverride ?? raw.artifactRoot ?? plan.dest ??
        (resolvedManifestPath && isValidRunIdForCommit(runId, plan.commit)
          ? path.join(path.dirname(resolvedManifestPath), runId)
          : null);
      if (candidateRoot) {
        const resolvedRoot = path.resolve(cwd, candidateRoot);
        const verification = verifyRemoteArtifacts(manifest, resolvedRoot);
        if (!verification.ok) {
          throw codedError(
            'remote.artifact-integrity',
            `远端产物完整性校验失败：${verification.problems.map(p => p.message).join('；')}`,
            { problems: verification.problems, cost, remote: { ...remoteMeta, verified: false } },
          );
        }
        const missingFetch = plan.fetch.filter(req =>
          !verification.verified.some(v => v.path === req || v.path.startsWith(`${req}/`)));
        if (missingFetch.length > 0) {
          throw codedError(
            'remote.missing-fetch',
            `远端未返回声明取回的产物：${missingFetch.join('、')}`,
            { missingFetch, cost, remote: { ...remoteMeta, verified: false } },
          );
        }
        outputs = verification.verified;
      } else {
        // 即使没有显式取回根目录，也绝不跳过 fetchProblems / manifest.files / missingFetch 校验
        if (manifest.fetchProblems !== undefined && manifest.fetchProblems !== null &&
            (!Array.isArray(manifest.fetchProblems) || manifest.fetchProblems.length > 0)) {
          throw codedError('remote.artifact-integrity', '远端运行记录包含取回错误。', { cost, remote: { ...remoteMeta, verified: false } });
        }
        if (!Array.isArray(manifest.files)) {
          throw codedError('remote.artifact-integrity', '远端运行记录缺少有效的 files 数组。', { cost, remote: { ...remoteMeta, verified: false } });
        }
        if (manifest.fetched !== undefined && (!Array.isArray(manifest.fetched) || manifest.fetched.length !== manifest.files.length)) {
          throw codedError('remote.artifact-integrity', '远端运行记录的 fetched 与 files 不一致。', { cost, remote: { ...remoteMeta, verified: false } });
        }
        if (manifest.envelope?.outputs !== undefined && !Array.isArray(manifest.envelope.outputs)) {
          throw codedError('remote.artifact-integrity', '远端运行信封缺少有效的 outputs 数组。', { cost, remote: { ...remoteMeta, verified: false } });
        }
        if (plan.fetch.length > 0 && manifest.files.length === 0) {
          throw codedError(
            'remote.missing-fetch',
            `远端未返回声明取回的产物：${plan.fetch.join('、')}`,
            { missingFetch: [...plan.fetch], cost, remote: { ...remoteMeta, verified: false } },
          );
        }
        if (manifest.files.length > 0 || plan.fetch.length > 0 || declaredEnvelopeOutputs.length > 0) {
          throw codedError('remote.missing-artifact-root', '无法确定本地取回目录以核验产物。', { cost, remote: { ...remoteMeta, verified: false } });
        }
      }
    }
  } else if (Array.isArray(manifest?.files)) {
    outputs = manifest.files
      .filter(f => isPlainObject(f) && typeof f.path === 'string' && typeof f.sha256 === 'string' && Number.isSafeInteger(f.size))
      .map(f => ({ path: f.path, size: f.size, sha256: f.sha256 }));
  }

  if (signal?.aborted) {
    throw createAbortError(signal, { cost, remote: remoteMeta });
  }

  return {
    ok: true,
    runId: remoteMeta.runId,
    sha: remoteMeta.sha,
    machine: plan.machine,
    manifestPath: typeof rawManifestPath === 'string' && rawManifestPath ? rawManifestPath : null,
    outputs,
    cost,
    remote: { ...remoteMeta, exitCode: 0 },
  };
}

/**
 * 构造可接入 loadQueue(dir, { handlers: { remote } }) 的异步作业执行器。
 * 宿主侧的 runner / cliPath / cwd / env / verify / timeoutMs / machinesFile / transport / ssh / shell / root / dest
 * 均严格由工厂选项钉死，作业 payload 不得覆盖或注入。
 */
export function createRemoteJobHandler(options = {}) {
  if (!isPlainObject(options)) throw badArgument('createRemoteJobHandler 选项必须是普通对象。');
  const {
    runner,
    cliPath,
    cwd,
    env,
    timeoutMs,
    verify = true,
    artifactRoot,
    defaultMachine,
    defaultSetup,
    defaultWait,
    defaultKeep,
    defaultAllowDirty,
    machinesFile,
    transport,
    ssh,
    shell,
    root,
    dest,
  } = options;

  checkBoolean(verify, 'verify');
  if (runner !== undefined && typeof runner !== 'function') throw badArgument('runner 必须是函数。');
  if (cliPath !== undefined) checkPlainString(cliPath, 'cliPath');
  checkTimeoutMs(timeoutMs);
  if (!runner && !cliPath) {
    throw badArgument('createRemoteJobHandler 需要提供 runner 函数或显式的 cliPath。');
  }

  return async function remoteJobHandler({ job, signal, step } = {}) {
    signal?.throwIfAborted();
    if (!isPlainObject(job?.payload)) {
      throw badArgument('远程作业的 payload 必须是普通对象。');
    }
    const payload = job.payload;
    const spec = {
      machine: payload.machine ?? defaultMachine,
      commit: payload.commit,
      command: payload.command,
      ...(payload.fetch !== undefined && { fetch: payload.fetch }),
      ...((payload.setup ?? defaultSetup) !== undefined && { setup: payload.setup ?? defaultSetup }),
      ...((payload.wait ?? defaultWait) !== undefined && { wait: payload.wait ?? defaultWait }),
      ...((payload.keep ?? defaultKeep) !== undefined && { keep: payload.keep ?? defaultKeep }),
      ...((payload.allowDirty ?? defaultAllowDirty) !== undefined && { allowDirty: payload.allowDirty ?? defaultAllowDirty }),
      // 以下传输与落盘路径选项严格由宿主工厂参数钉死，不接受作业 payload 覆盖：
      ...(dest !== undefined && { dest }),
      ...(machinesFile !== undefined && { machinesFile }),
      ...(transport !== undefined && { transport }),
      ...(ssh !== undefined && { ssh }),
      ...(shell !== undefined && { shell }),
      ...(root !== undefined && { root }),
    };

    const run = () => dispatchRemoteJob(spec, {
      runner,
      cliPath,
      cwd,
      env,
      signal,
      timeoutMs,
      verify,
      artifactRoot,
    });

    return typeof step === 'function' ? step('remote-dispatch', run) : run();
  };
}
