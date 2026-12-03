// 推理产出的内容寻址缓存（CAS）与内容锁的落盘：字节按 sha256 寻址，内容锁按请求键寻址；写入一律临时文件加 rename，目录链上不许有符号链接。
// 布局：<casDir>/sha256/<ab>/<hex> 存字节，<casDir>/locks/<ab>/<hex>.json 存内容锁（无 file:// 输入时 hex 为请求键，含 file:// 输入时为含文件指纹的 storageKey）。
// 外部显式传入 lock 仅核验 requestKey/modelId/modelDigest/seed，不重算本地 file:// 内容指纹；file:// 输入读取以 lstatSync 拒绝末级符号链接（父目录路径按宿主文件系统解析）。
// 坏锁（读不出、不合契约、键对不上文件名）按未命中：下次推理成功后重写，与帧缓存的坏帧同口径。
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../jobs/cache.mjs';
import { atomicWrite } from '../jobs/workspace.mjs';
import { badValue } from './errors.mjs';
import { parseCasUri, sha256Hex, validateInferLock } from './protocol.mjs';

const isBuffer = (bytes) => Buffer.isBuffer(bytes) || bytes instanceof Uint8Array;
const hexOf = (digest) => {
  const hex = /^sha256:([a-f0-9]{64})$/.exec(digest)?.[1];
  if (!hex) throw badValue(`请求键必须是 sha256: 加 64 位小写十六进制：${digest}`);
  return hex;
};

/**
 * 打开一个推理 CAS：目录不存在就建。返回 { root, put, has, read, getLock, putLock }，所有路径都先确认落在 root 内、目录链上没有符号链接。
 */
export function openInferCas(casDir) {
  if (typeof casDir !== 'string' || casDir.trim() === '' || casDir.includes('\0')) throw badValue('CAS 目录必须是非空字符串路径。');
  fs.mkdirSync(casDir, { recursive: true, mode: 0o700 });
  const root = fs.realpathSync.native(casDir);
  const blobPath = (hex) => path.join(root, 'sha256', hex.slice(0, 2), hex);
  const lockPath = (hex) => path.join(root, 'locks', hex.slice(0, 2), `${hex}.json`);

  // 目标必须落在 root 内；从 root 到目标已存在的每一级：中间是真实目录、末级是普通文件，碰到符号链接或其他类型就拒。
  function guard(file) {
    const relative = path.relative(root, path.resolve(file));
    if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) throw badValue(`缓存目标 ${file} 不在 CAS 目录 ${root} 内。`);
    const segments = relative.split(path.sep);
    let current = root;
    segments.forEach((segment, index) => {
      current = path.join(current, segment);
      const stat = fs.lstatSync(current, { throwIfNoEntry: false });
      if (!stat) return;
      const last = index === segments.length - 1;
      if (stat.isSymbolicLink() || (last ? !stat.isFile() : !stat.isDirectory())) throw badValue(`缓存路径 ${current} 是符号链接或类型不对（末级要普通文件，其余要目录）。`);
    });
  }
  function write(file, bytes, { create = false } = {}) {
    guard(file);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    guard(file);
    atomicWrite(file, bytes, { create });
  }
  function blobOf(uri) {
    const hex = parseCasUri(uri);
    if (!hex) throw badValue(`不是 cas://sha256/<64hex> 引用：${uri}`);
    const file = blobPath(hex);
    guard(file);
    return { file, hex };
  }

  return Object.freeze({
    root,
    /** 存一段字节，返回 ArtifactRef（uri、bytes、可选 mime）。同内容重复写是幂等的。 */
    put(bytes, { mime } = {}) {
      if (!isBuffer(bytes)) throw badValue('put 的 bytes 必须是 Buffer 或 Uint8Array。');
      if (mime !== undefined && (typeof mime !== 'string' || mime === '')) throw badValue('mime 必须是非空字符串。');
      const hex = sha256Hex(bytes);
      write(blobPath(hex), bytes);
      return { uri: `cas://sha256/${hex}`, bytes: bytes.byteLength, ...(mime ? { mime } : {}) };
    },
    /** 这段字节在不在。 */
    has(uri) {
      return fs.lstatSync(blobOf(uri).file, { throwIfNoEntry: false })?.isFile() ?? false;
    },
    /** 读出这段字节；没有就抛 ENOENT。读回的内容不再校验摘要，要核摘要的用 index.mjs 的命中路径。 */
    read(uri) {
      return fs.readFileSync(blobOf(uri).file);
    },
    /** 按请求键取内容锁；没有或锁坏了返回 null。可指定 storageKey 区分本地 file:// 输入的内容指纹。 */
    getLock(requestKey, { storageKey = requestKey } = {}) {
      hexOf(requestKey);
      const file = lockPath(hexOf(storageKey));
      guard(file);
      let text;
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
      try {
        const lock = JSON.parse(text);
        validateInferLock(lock);
        return lock.requestKey === requestKey ? lock : null;
      } catch {
        return null;
      }
    },
    /** 落一把内容锁（先过契约校验），返回原对象；createOnly 为 true 且目标已存在时不覆盖并返回 null。 */
    putLock(lock, { createOnly = false, storageKey = lock?.requestKey } = {}) {
      validateInferLock(lock);
      try {
        write(lockPath(hexOf(storageKey)), Buffer.from(`${canonicalJson(lock)}\n`, 'utf8'), { create: createOnly });
      } catch (error) {
        if (createOnly && error?.code === 'EEXIST') return null;
        throw error;
      }
      return lock;
    },
  });
}
