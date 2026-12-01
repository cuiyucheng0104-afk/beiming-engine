// 北冥仓库 · 合规扫描的文件来源：列出要扫的文件、判断所在区域、按需读取内容。只读，不写任何文件。
// 接口：
//   listFiles(root, { staged }) → { files: [相对路径（正斜杠）], source: 'git'|'git-index'|'walk' }
//     默认取 git 已跟踪文件（git ls-files -z）；staged 时只取暂存区里新增或改动的文件；
//     不是 git 仓库时退回目录遍历（跳过 .git、node_modules、out、.venv、__pycache__）。
//   readEntry(root, rel, { staged, stagedList, stagedStamp }) → { text|null, binary, size, skipped? }：二进制或过大文件 text 为 null。
//   repoStamp(root, { staged }) → 仓库或暂存区当前状态的摘要串（用于扫描结果缓存失效），无法取状态时返回 null。
//   zoneOf(rel) → 'archive'（cases/source、cases/vendor：历史归档与第三方快照，只报告不阻塞）| 'tree'
//   gitLines(root, args) → 字符串数组：给历史邮箱检查等少量只读 git 查询用。
// 路径一律用正斜杠的仓库相对路径，Windows 与 macOS / Linux 输出一致。
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { EnvError } from './cli.mjs';

export const ARCHIVE_PREFIXES = ['cases/source/', 'cases/vendor/'];
const WALK_SKIP = new Set(['.git', 'node_modules', 'out', '.venv', '__pycache__', '.cache']);
const BINARY_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.tif', '.tiff', '.psd', '.exr', '.hdr',
  '.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v', '.mp3', '.wav', '.flac', '.ogg', '.m4a', '.aac', '.opus',
  '.woff', '.woff2', '.ttf', '.otf', '.eot', '.zip', '.gz', '.tgz', '.xz', '.7z', '.rar', '.bz2', '.zst',
  '.npz', '.npy', '.bin', '.glb', '.ktx2', '.basis', '.pdf', '.pptx', '.docx', '.xlsx', '.key', '.numbers', '.pages',
  '.wasm', '.so', '.dylib', '.dll', '.exe', '.class', '.jar', '.pyc', '.blend', '.fbx', '.usdz', '.p12', '.pfx']);
export const MAX_TEXT_BYTES = 8 * 1024 * 1024;

export function zoneOf(rel) {
  return ARCHIVE_PREFIXES.some(p => rel.startsWith(p)) ? 'archive' : 'tree';
}

function isGitRepo(root) {
  const r = spawnSync('git', ['-C', root, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8' });
  if (r.error && r.error.code === 'ENOENT') return null;   // 没装 git
  return r.status === 0 && r.stdout.trim() === 'true';
}

function gitZ(root, args) {
  const out = execFileSync('git', ['-C', root, ...args], { maxBuffer: 256 * 1024 * 1024 });
  return out.toString('utf8').split('\0').filter(Boolean);
}

export function gitLines(root, args) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return null;
  return r.stdout.split(/\r?\n/).filter(Boolean);
}

function walk(root, dir = '', out = []) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (WALK_SKIP.has(e.name)) continue;
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) walk(root, rel, out);
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

export function listFiles(root, { staged = false } = {}) {
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new EnvError(`仓库根目录不存在：${root}`, '用 --root 指向仓库根目录，或在仓库里运行');
  }
  const git = isGitRepo(root);
  if (staged) {
    if (!git) throw new EnvError('--staged 需要 git 仓库与 git 命令', '在仓库工作树里运行，或去掉 --staged 扫全部文件');
    return { files: gitZ(root, ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR']).sort(), source: 'git-index' };
  }
  if (git) return { files: gitZ(root, ['ls-files', '-z']).sort(), source: 'git' };
  return { files: walk(root).sort(), source: 'walk' };
}

function looksBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

// 暂存区内容用 git cat-file --batch 按需批量取回，避免逐文件起进程；分批读取时补载未缓存文件，并在索引变化时刷新。
const stagedCache = new Map();
function findGitIndex(root) {
  let cur = path.resolve(root);
  while (true) {
    const dotGit = path.join(cur, '.git');
    try {
      const st = fs.statSync(dotGit);
      if (st.isDirectory()) return path.join(dotGit, 'index');
      if (st.isFile()) {
        const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
        if (m) return path.resolve(cur, m[1].trim(), 'index');
      }
    } catch { /* 继续向上找 .git */ }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}
function indexTailDigest(indexFile, size) {
  if (size < 32) {
    return createHash('sha256').update(fs.readFileSync(indexFile)).digest('hex');
  }
  const tail = Buffer.alloc(32);
  const fd = fs.openSync(indexFile, 'r');
  try {
    fs.readSync(fd, tail, 0, 32, size - 32);
  } finally {
    fs.closeSync(fd);
  }
  if (tail.subarray(12).every(b => b === 0)) {
    return createHash('sha256').update(fs.readFileSync(indexFile)).digest('hex');
  }
  return tail.toString('hex');
}
function indexStamp(root) {
  try {
    const indexFile = findGitIndex(root);
    if (!indexFile) return '';
    let ist;
    try { ist = fs.statSync(indexFile); } catch (e) {
      return e && e.code === 'ENOENT' ? 'missing' : '';
    }
    return `file:${ist.ino}:${ist.size}:${ist.mtimeMs}:${ist.ctimeMs}:${indexTailDigest(indexFile, ist.size)}`;
  } catch { return ''; }
}
function fileDigest(abs) {
  try {
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink()) return `symlink:${fs.readlinkSync(abs)}`;
    if (!st.isFile()) return `other:${st.mode}`;
    if (st.size > MAX_TEXT_BYTES) return `large:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
    const buf = fs.readFileSync(abs);
    return `file:${buf.length}:${createHash('sha256').update(buf).digest('hex')}`;
  } catch (e) {
    return `missing:${e?.code || 'err'}`;
  }
}
function nthSpaceRest(line, n) {
  let idx = -1;
  for (let i = 0; i < n; i++) {
    idx = line.indexOf(' ', idx + 1);
    if (idx < 0) return null;
  }
  return line.slice(idx + 1);
}
function walkStamp(root) {
  try {
    const files = walk(root).sort();
    const hash = createHash('sha256');
    let readBudget = 1024 * 1024;
    for (const rel of files) {
      const abs = path.join(root, rel);
      hash.update(rel);
      hash.update('\0');
      try {
        const st = fs.lstatSync(abs);
        if (st.isFile() && st.size <= readBudget) {
          const buf = fs.readFileSync(abs);
          readBudget -= buf.length;
          hash.update(`f:${buf.length}:`);
          hash.update(buf);
        } else {
          hash.update(`s:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`);
        }
      } catch (e) {
        hash.update(`m:${e?.code || 'err'}`);
      }
      hash.update('\0');
    }
    return `walk:${hash.digest('hex')}`;
  } catch {
    return null;
  }
}
export function repoStamp(root, { staged = false } = {}) {
  try {
    if (!fs.statSync(root).isDirectory()) return null;
  } catch { return null; }
  if (staged) {
    const r = spawnSync(
      'git',
      ['--no-optional-locks', '-C', root, 'diff', '--cached', '--raw', '-z', '--no-abbrev', '--diff-filter=ACMR'],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    if (r.error || r.status !== 0) return null;
    return `staged:${createHash('sha256').update(r.stdout).digest('hex')}`;
  }
  const r = spawnSync(
    'git',
    ['--no-optional-locks', '-C', root, 'status', '--porcelain=v2', '--branch', '-z', '-uno'],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  if (!r.error && r.status === 0) {
    const hash = createHash('sha256');
    hash.update(r.stdout);
    let baseDir = root;
    if (!fs.existsSync(path.join(root, '.git'))) {
      const top = spawnSync('git', ['--no-optional-locks', '-C', root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
      if (!top.error && top.status === 0 && top.stdout.trim()) baseDir = top.stdout.trim();
    }
    const records = r.stdout.toString('utf8').split('\0');
    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      if (!rec || rec.startsWith('# ')) continue;
      let rel = null;
      let worktreeDirty = false;
      if (rec.startsWith('1 ')) {
        worktreeDirty = rec[3] !== '.';
        rel = nthSpaceRest(rec, 8);
      } else if (rec.startsWith('2 ')) {
        worktreeDirty = rec[3] !== '.';
        rel = nthSpaceRest(rec, 9);
        i++;
      } else if (rec.startsWith('u ')) {
        worktreeDirty = true;
        rel = nthSpaceRest(rec, 10);
      }
      if (worktreeDirty && rel) {
        hash.update('\0wt:');
        hash.update(rel);
        hash.update('\0');
        hash.update(fileDigest(path.join(baseDir, rel)));
      }
    }
    return `git:${hash.digest('hex')}`;
  }
  return walkStamp(root);
}
function loadStaged(root, rel, stagedList, stagedStamp) {
  const key = path.resolve(root);
  const stamp = stagedStamp ? `staged:${stagedStamp}` : `index:${indexStamp(key)}`;
  let entry = stagedCache.get(key);
  if (!entry || entry.stamp !== stamp) {
    entry = { stamp, map: new Map() };
    stagedCache.set(key, entry);
  }
  const { map } = entry;
  if (map.has(rel)) return map.get(rel);
  const wanted = stagedList ? [...stagedList, rel] : [rel];
  const needed = [];
  const seen = new Set();
  for (const item of wanted) {
    if (!map.has(item) && !seen.has(item)) { seen.add(item); needed.push(item); }
  }
  if (!needed.length) return map.get(rel);
  const input = needed.map(r => `:${r}`).join('\n') + '\n';
  const r = spawnSync('git', ['-C', root, 'cat-file', '--batch'], { input, maxBuffer: 1024 * 1024 * 1024 });
  if (r.status !== 0) throw new EnvError('读取暂存区内容失败（git cat-file --batch）', '确认 git 可用，或去掉 --staged');
  const buf = r.stdout;
  let pos = 0;
  for (const item of needed) {
    const nl = buf.indexOf(10, pos);
    if (nl < 0) break;
    const header = buf.subarray(pos, nl).toString('utf8');
    pos = nl + 1;
    if (header.endsWith(' missing')) continue;
    const size = Number(header.split(' ')[2]);
    map.set(item, buf.subarray(pos, pos + size));
    pos += size + 1;
  }
  return map.get(rel);
}

export function readEntry(root, rel, { staged = false, stagedList = null, stagedStamp = null } = {}) {
  const ext = path.extname(rel).toLowerCase();
  let buf;
  if (staged) {
    buf = loadStaged(root, rel, stagedList, stagedStamp);
    if (buf == null) return { text: null, binary: false, size: 0, skipped: 'missing' };
  } else {
    const abs = path.join(root, rel);
    let st;
    try { st = fs.lstatSync(abs); } catch { return { text: null, binary: false, size: 0, skipped: 'missing' }; }
    if (st.isSymbolicLink()) return { text: null, binary: false, size: 0, skipped: 'symlink' };
    if (BINARY_EXT.has(ext)) return { text: null, binary: true, size: st.size };
    if (st.size > MAX_TEXT_BYTES) return { text: null, binary: false, size: st.size, skipped: 'too-large' };
    buf = fs.readFileSync(abs);
  }
  if (BINARY_EXT.has(ext) || looksBinary(buf)) return { text: null, binary: true, size: buf.length };
  if (buf.length > MAX_TEXT_BYTES) return { text: null, binary: false, size: buf.length, skipped: 'too-large' };
  return { text: buf.toString('utf8'), binary: false, size: buf.length };
}

// 行号：按 \n 计数（\r\n 与 \n 都能对上）。
export function lineIndex(text) {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return pos => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
}
