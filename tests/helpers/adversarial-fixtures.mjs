// 北冥测试助手 · 8 类跨平台可复用对抗测试夹具（零墙钟断言、自清理）。
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const makeSymlinkHandle = (linkPath, target) => {
  const absLink = path.resolve(linkPath);
  const cleanup = () => { fs.rmSync(absLink, { force: true }); };
  return Object.freeze({ path: linkPath, target, cleanup, [Symbol.dispose]: cleanup });
};

/** 1. 悬空符号链接自清理夹具。 */
export function danglingSymlink(dir, name = 'dangling-link') {
  const absDir = path.resolve(dir);
  const linkPath = path.join(absDir, name);
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  const target = path.join(absDir, `__missing_${randomBytes(6).toString('hex')}__`);
  fs.symlinkSync(target, linkPath);
  return makeSymlinkHandle(linkPath, target);
}

/** 2. 指向目录外目标的逃逸符号链接自清理夹具。 */
export function escapeSymlink(dir, outsideTarget, name = 'escape-link') {
  const linkPath = path.join(dir, name);
  const absTarget = path.resolve(outsideTarget);
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  let kind = 'file';
  try { if (fs.statSync(absTarget).isDirectory()) kind = 'dir'; } catch { /* 缺失目标回落 file */ }
  fs.symlinkSync(absTarget, linkPath, kind);
  return makeSymlinkHandle(linkPath, absTarget);
}

/** 3. 路径穿越向量：../、Windows ..\、NUL 字节、跨盘符与 POSIX 含 \ 文件名。 */
export const traversalPayloads = () => Object.freeze([
  '../escape.txt', 'sub/../../escape.txt', '..\\escape.txt', 'sub\\..\\..\\escape.txt',
  'ok.txt\0.wav', `${'D:'}\\outside\\secret.txt`, `${'C:'}drive-rel.txt`, 'safe\\link',
]);

/** 4. Windows 扩展路径前缀（\\?\<Drive>:\、\\?\UNC\server\share\）及保留边界向量。 */
export function winExtendedPrefixes(p = 'work\\clip.wav') {
  const norm = String(p).replace(/\//g, '\\').replace(/^\\+/, '');
  const hasDrive = /^[A-Za-z]:\\/.test(norm);
  const drive = hasDrive ? norm : `${'C:'}\\${norm}`;
  const tail = hasDrive ? norm.slice(3) : norm;
  const unc = `\\\\server\\share\\${tail}`;
  const ext = '\\\\?\\';
  return Object.freeze([
    Object.freeze({ kind: 'drive', input: `${ext}${drive}`, expected: drive }),
    Object.freeze({ kind: 'unc', input: `${ext}UNC\\server\\share\\${tail}`, expected: unc }),
    Object.freeze({ kind: 'unc-lower', input: `${ext}unc\\server\\share\\${tail}`, expected: unc }),
    Object.freeze({ kind: 'volume', input: `${ext}Volume{1234}\\${tail}`, expected: `${ext}Volume{1234}\\${tail}` }),
    Object.freeze({ kind: 'bare-drive', input: `${ext}C:`, expected: `${ext}C:` }),
  ]);
}

/** 5. 非字符串与空白类型变异向量。 */
export const nonStringTypeMutations = () => [null, undefined, {}, ['a'], 123, true, '', '   '];

/** 6. 带 getter 与 toJSON 钩子的重入测试载荷。 */
export function reentrantPayload(onSerialize) {
  let calls = 0;
  const hit = (phase) => { calls += 1; if (typeof onSerialize === 'function') onSerialize({ phase, calls }); return calls; };
  return {
    get value() { return `reentrant-${hit('getter')}`; },
    toJSON() { return { ok: true, calls: hit('toJSON') }; },
  };
}

/** 7. 截断、语法损坏、非法常量与二进制垃圾 NDJSON 样本。 */
export const truncatedOrCorruptNdjson = () => Object.freeze([
  '{"id":"ok","frame":1}\n{"id":"cut","fra', '{"id":"a"}\n{not-json}\n{"id":"b"}\n',
  '{"id":"a"}\n\x00\xff\xfe\n', '{"score":NaN}\n', '\n   \n{"unterminated":"abc',
]);

/** 8. 零宽字符（\u200B / \uFEFF）与全角混淆 Unicode 样本。 */
export const unicodeConfusables = () => Object.freeze([
  'safe\u200Bname', '\uFEFFleading-bom', '\uFF0E\uFF0E/escape', '..\uFF0Fescape', 'C\uFF1A\\escape', '\uFF41dmin',
]);
