// 北冥内核 · 双端对齐的文件系统安全原语（零第三方依赖、Fail-Closed）。
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const IS_WIN = process.platform === 'win32';
const WIN_DRIVE_RE = /^[A-Za-z]:/;
const WIN_DRIVE_REL_RE = /^[A-Za-z]:(?![\\/])/;
const DARWIN_CANONICAL_ALIASES = Object.freeze({
  '/var': '/private/var',
  '/tmp': '/private/tmp',
  '/etc': '/private/etc',
});

const escapeError = (message, cause) => Object.assign(new Error(message, cause ? { cause } : undefined), { code: 'security.path-escape' });
const normKey = (p) => (IS_WIN ? p.toLowerCase() : p);
const isWithinReal = (candidate, rootReal) => {
  const rel = path.relative(normKey(rootReal), normKey(candidate));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
const assertValidPath = (value, label) => {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw escapeError(`${label}必须是非空合法路径字符串`);
};

/** 去除 Windows \\?\ 与 \\?\UNC\ 扩展前缀，保留 POSIX 路径、Volume GUID 与裸盘符语义。 */
export function stripWinExtendedPrefix(p) {
  if (typeof p !== 'string') throw new TypeError('stripWinExtendedPrefix: 路径必须是字符串');
  if (p.length > 8 && p.slice(0, 8).toUpperCase() === '\\\\?\\UNC\\') return `\\\\${p.slice(8)}`;
  if (p.length >= 7 && p.startsWith('\\\\?\\') && /^[A-Za-z]:\\/.test(p.slice(4, 7))) return p.slice(4);
  return p;
}

/** 仅在 Darwin 上豁免根级规范系统符号链接（/var、/tmp、/etc -> /private/*），其余一切符号链接一律拦截。 */
export function isDarwinCanonicalAlias(cur, { platform = process.platform, realpathFn = fs.realpathSync } = {}) {
  if (platform !== 'darwin' || typeof cur !== 'string' || !Object.hasOwn(DARWIN_CANONICAL_ALIASES, cur)) return false;
  try {
    return realpathFn(cur) === DARWIN_CANONICAL_ALIASES[cur];
  } catch {
    return false;
  }
}

/** 按宿主平台真实 path.dirname 逐级回溯，检测目标或已存在祖先是否为符号链接/junction（支持 stopAt 与 Darwin 规范别名豁免）。 */
export function hasSymlinkAncestor(targetPath, {
  stopAt,
  platform = process.platform,
  realpathFn = fs.realpathSync,
  lstatFn = fs.lstatSync,
} = {}) {
  assertValidPath(targetPath, 'targetPath');
  let stopKey = null;
  if (stopAt !== undefined && stopAt !== null) {
    assertValidPath(stopAt, 'stopAt');
    stopKey = normKey(path.resolve(stripWinExtendedPrefix(stopAt)));
  }
  let cur = path.resolve(stripWinExtendedPrefix(targetPath));
  while (true) {
    if (stopKey !== null && normKey(cur) === stopKey) break;
    try {
      if (lstatFn(cur).isSymbolicLink() && !isDarwinCanonicalAlias(cur, { platform, realpathFn })) return true;
    } catch (err) {
      if (err?.code === 'ELOOP') return true;
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') throw err;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

function resolveRealOrAncestor(absPath, label) {
  try {
    const real = stripWinExtendedPrefix(fs.realpathSync(absPath));
    return { real, exists: true, existingDir: fs.statSync(real).isDirectory() };
  } catch (err) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') throw escapeError(`${label}无法解析（${err?.code || err?.message}）`, err);
  }
  const missing = [];
  let cur = absPath;
  while (true) {
    let st;
    try { st = fs.lstatSync(cur); } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
        const parent = path.dirname(cur);
        if (parent === cur) throw escapeError(`${label}缺少有效根目录`);
        missing.unshift(path.basename(cur));
        cur = parent;
        continue;
      }
      throw escapeError(`${label}探测失败（${err?.code || err?.message}）`, err);
    }
    let ancReal;
    try { ancReal = stripWinExtendedPrefix(fs.realpathSync(cur)); } catch (err) {
      throw escapeError(st.isSymbolicLink() ? `${label}命中悬空符号链接` : `${label}祖先解析失败`, err);
    }
    const ancIsDir = fs.statSync(ancReal).isDirectory();
    if (missing.length > 0 && !ancIsDir) throw escapeError(`${label}祖先不是目录`);
    return { real: path.join(ancReal, ...missing), exists: false, existingDir: ancIsDir };
  }
}

/** 严格校验目标落于 baseDir 真实路径内（防 ..、反斜杠穿越、悬空符号链接、NTFS junction、跨盘符），违例抛 code='security.path-escape'。 */
export function resolveContainedPath(baseDir, relOrTarget, { allowMissingLeaf = true } = {}) {
  assertValidPath(baseDir, 'baseDir');
  assertValidPath(relOrTarget, 'relOrTarget');
  const baseClean = stripWinExtendedPrefix(baseDir);
  const targetClean = stripWinExtendedPrefix(relOrTarget);
  if (WIN_DRIVE_REL_RE.test(targetClean)) throw escapeError(`拒绝盘符相对路径：${relOrTarget}`);
  if (!IS_WIN) {
    if (WIN_DRIVE_RE.test(targetClean) || targetClean.startsWith('\\\\')) throw escapeError(`拒绝跨平台盘符或 UNC 路径：${relOrTarget}`);
    if (targetClean.includes('\\')) {
      const asPosix = targetClean.replace(/\\/g, '/');
      const norm = path.posix.normalize(asPosix);
      if (path.posix.isAbsolute(asPosix) || norm === '..' || norm.startsWith('../')) throw escapeError(`拒绝反斜杠路径穿越：${relOrTarget}`);
    }
  }
  const baseAbs = path.resolve(baseClean);
  const baseInfo = resolveRealOrAncestor(baseAbs, 'baseDir');
  if (baseInfo.exists && !baseInfo.existingDir) throw escapeError('baseDir 必须是目录');
  const baseReal = baseInfo.real;
  let cand;
  if (path.isAbsolute(targetClean)) {
    const targetAbs = path.resolve(targetClean);
    if (isWithinReal(targetAbs, baseReal)) cand = targetAbs;
    else if (isWithinReal(targetAbs, baseAbs)) cand = path.resolve(baseReal, path.relative(baseAbs, targetAbs));
    else throw escapeError(`绝对路径超出允许根目录：${relOrTarget}`);
  } else {
    cand = path.resolve(baseReal, targetClean);
    if (!isWithinReal(cand, baseReal)) throw escapeError(`目标路径逃逸允许根目录：${relOrTarget}`);
  }
  const resolved = resolveRealOrAncestor(cand, '目标路径');
  if (!isWithinReal(resolved.real, baseReal)) throw escapeError(`真实路径逃逸允许根目录：${relOrTarget}`);
  if (!resolved.exists && !allowMissingLeaf) {
    throw escapeError(`目标路径不存在：${relOrTarget}`, Object.assign(new Error(`ENOENT: ${resolved.real}`), { code: 'ENOENT' }));
  }
  return resolved.real;
}

/** 原子写盘：先全祖先链拒符号链接目标与祖先目录（支持 stopAt 受控工作区边界），再独占写同目录随机临时文件 + 可选 fsync + 权限保真 + rename，异常零残片。 */
export function atomicWriteFileSync(destPath, data, { mode, fsync = false, stopAt } = {}) {
  assertValidPath(destPath, 'destPath');
  if (typeof data !== 'string' && !ArrayBuffer.isView(data)) throw new TypeError('atomicWriteFileSync: data 必须是字符串或 TypedArray/Buffer');
  if (mode !== undefined && (!Number.isInteger(mode) || mode < 0)) throw new TypeError('atomicWriteFileSync: mode 必须是非负整数');
  const dest = path.resolve(stripWinExtendedPrefix(destPath));
  const checkTarget = () => {
    if (hasSymlinkAncestor(dest, { stopAt })) throw escapeError(`拒绝写入符号链接目标或祖先目录：${destPath}`);
    try {
      const st = fs.lstatSync(dest);
      if (st.isSymbolicLink()) throw escapeError(`拒绝写入符号链接目标：${destPath}`);
      if (st.isDirectory()) throw Object.assign(new Error(`目标路径是目录：${destPath}`), { code: 'EISDIR' });
      return !IS_WIN ? (st.mode & 0o777) : undefined;
    } catch (err) { if (err?.code !== 'ENOENT') throw err; }
    return undefined;
  };
  const existingMode = checkTarget();
  const targetMode = !IS_WIN ? (mode !== undefined ? (mode & 0o777) : existingMode) : undefined;
  const openMode = !IS_WIN ? (targetMode !== undefined ? 0o600 : 0o666) : (mode ?? 0o666);
  const parentDir = path.dirname(dest);
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const tmpPath = path.join(parentDir, `.${path.basename(dest)}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`);
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0);
  let fd, created = false, renamed = false;
  try {
    fd = fs.openSync(tmpPath, flags, openMode);
    created = true;
    for (let off = 0; off < buf.length;) off += fs.writeSync(fd, buf, off, buf.length - off);
    if (fsync) fs.fsyncSync(fd);
    const postMode = checkTarget();
    if (!IS_WIN) {
      const finalMode = mode !== undefined ? targetMode : (postMode ?? targetMode);
      if (finalMode !== undefined) fs.fchmodSync(fd, finalMode);
    }
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmpPath, dest);
    renamed = true;
    return dest;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    if (created && !renamed) { try { fs.unlinkSync(tmpPath); } catch { /* ignore */ } }
  }
}

const isPlainObject = (v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

const deepCloneFreeze = (value, clones, isRoot = false) => {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
  if (Array.isArray(value)) {
    if (clones.has(value)) return clones.get(value);
    const arr = [];
    clones.set(value, arr);
    for (let i = 0; i < value.length; i += 1) arr[i] = deepCloneFreeze(value[i], clones);
    return Object.freeze(arr);
  }
  if (isPlainObject(value)) {
    if (clones.has(value)) return clones.get(value);
    const out = !isRoot && Object.getPrototypeOf(value) === null ? Object.create(null) : {};
    clones.set(value, out);
    for (const key of Object.keys(value)) {
      Object.defineProperty(out, key, {
        value: deepCloneFreeze(value[key], clones),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return isRoot ? out : Object.freeze(out);
  }
  throw new TypeError('seal 拒绝不可深度冻结的值（仅允许原始值、数组与纯对象）');
};

/** 基于私有 Symbol + WeakSet + 递归深拷贝深冻结的受信任对象签章工厂，封堵 JSON/展开/原型/符号窃取与嵌套对象篡改。 */
export function createTrustedStamp(label) {
  if (typeof label !== 'string' || !label.trim()) throw new TypeError('trusted stamp label 必须是非空字符串');
  const token = Symbol(`beiming.trusted:${label.trim()}`);
  const registry = new WeakSet();
  const seal = (obj) => {
    if (!isPlainObject(obj)) throw new TypeError('seal 仅接受纯对象');
    const copy = deepCloneFreeze(obj, new WeakMap(), true);
    Object.defineProperty(copy, token, { value: true, enumerable: false, writable: false, configurable: false });
    Object.freeze(copy);
    registry.add(copy);
    return copy;
  };
  const isTrusted = (obj) => Boolean(obj) && typeof obj === 'object' && !Array.isArray(obj)
    && Object.isFrozen(obj) && Object.hasOwn(obj, token) && obj[token] === true && registry.has(obj);
  return Object.freeze({ seal, isTrusted });
}
