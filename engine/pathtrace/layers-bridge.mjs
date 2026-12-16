// 北冥引擎 · D 路线 16-bit 分层通道契约与 A 路线墨线/Kuwahara 后期桥接适配器（决定 D13）
//
// 职责：纯 Node 零外部依赖 8/16-bit 无损非隔行 PNG 编解码、四通道（Beauty/Depth/ObjectID/ViewNormal）原子落盘与
// meta.json 完整性清单维护、Fail-Closed 路径边界/位深/尺寸/SHA-256 防篡改加载，以及对接 engine/offscreen/tsl/layers.js
// 的标准化帧缓冲与确定性离线合成夹具。顶层不静态引入 node:*，保证被 index.js 重导出后兼容 QuickJS 场景打包器。
// 导出：LAYER_BRIDGE_FORMAT / REQUIRED_LAYER_CHANNELS / encodeLayerPng / writeLayeredFrameBundle /
//       validateLayeredManifest / loadPathtraceLayersForTsl / buildSyntheticLayerFixture
//
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine

export const LAYER_BRIDGE_FORMAT = 'pathtrace-layers/0.1';
export const REQUIRED_LAYER_CHANNELS = Object.freeze(['color', 'depth', 'object_index', 'view_normal']);

const PNG_SIG = Object.freeze([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PNG_RAW_BYTES = 256 * 1024 * 1024;
const COLOR_TYPE_BY_CH = Object.freeze({ 1: 0, 3: 2, 4: 6 });
const CH_BY_COLOR_TYPE = Object.freeze({ 0: 1, 2: 3, 4: 2, 6: 4 });
const FORBIDDEN_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype']);
const SHA256_RE = /^[0-9a-f]{64}$/i;
const WIN_DRIVE_RE = /^[A-Za-z]:/;
const WIN_DRIVE_REL_RE = /^[A-Za-z]:(?![\\/])/;
const DARWIN_ALIASES = Object.freeze({ '/var': '/private/var', '/tmp': '/private/tmp', '/etc': '/private/etc' });
const TSL_LOOK_DEFAULTS = Object.freeze({
  view: 'final', split: 0,
  outline: Object.freeze({ width: 2.4, color: '#1b1a22', tint: 0.35, wobble: 1.6, warp: 60, boilFps: 12, pressure: 0.25, inner: 0.55, depthThreshold: 0.03, normalThreshold: 0.5, opacity: 1 }),
  toon: Object.freeze({ bands: 3, soft: 0.07, lo: 0.35, hi: 0.92, sky: 0 }),
  kuwahara: Object.freeze({ radius: 3, strength: 1, q: 8 }),
  paper: Object.freeze({ strength: 0.1, scale: 1 }),
});
let cachedNode = null, cachedCrc = null;

const fail = (code, msg, cause) => Object.assign(new Error(msg, cause ? { cause } : undefined), { code, exitCode: 4 });
const isPlain = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
  && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const clampByte = v => Math.max(0, Math.min(255, Math.round(v)));
const assertPosInt = (v, label) => { if (!Number.isInteger(v) || v <= 0 || v > 0x7fffffff) throw fail('contract.pathtrace-layers-dimension', `${label} 必须是正整数（收到 ${String(v)}）`); };
const assertFrame = f => { if (!Number.isSafeInteger(f) || f < 0) throw fail('contract.pathtrace-layers-manifest', `frame 必须是非负整数（收到 ${String(f)}）`); return f === 0 ? 0 : f; };
const assertPosFinite = (v, label) => { if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw fail('contract.pathtrace-layers-manifest', `${label} 必须是正有限数（收到 ${String(v)}）`); return v; };
const frameFiles = f => { const p = String(f).padStart(6, '0'); return { color: `${p}.png`, depth: `${p}.depth.png`, object_index: `${p}.object_index.png`, view_normal: `${p}.view_normal.png` }; };
const stripWin = p => (p.length > 8 && p.slice(0, 8).toUpperCase() === '\\\\?\\UNC\\' ? `\\\\${p.slice(8)}`
  : (p.length >= 7 && p.startsWith('\\\\?\\') && /^[A-Za-z]:\\/.test(p.slice(4, 7)) ? p.slice(4) : p));
const normCase = (p, platform) => (platform === 'win32' ? p.toLowerCase() : p);
const withinDir = (cand, rootReal, pathMod, platform) => {
  const rel = pathMod.relative(normCase(rootReal, platform), normCase(cand, platform));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${pathMod.sep}`) && !pathMod.isAbsolute(rel));
};

function getNode() {
  if (cachedNode) return cachedNode;
  const proc = globalThis.process;
  const get = proc && typeof proc.getBuiltinModule === 'function' ? proc.getBuiltinModule.bind(proc) : null;
  if (!get) throw fail('env.pathtrace-layers-node-required', '分层桥接 PNG 编解码与磁盘 I/O 仅支持在 Node >= 22.3 中调用');
  return (cachedNode = {
    Buffer: get('node:buffer').Buffer, crypto: get('node:crypto'), fs: get('node:fs'),
    path: get('node:path'), zlib: get('node:zlib'), platform: proc.platform, pid: proc.pid,
  });
}

const sha256Hex = buf => getNode().crypto.createHash('sha256').update(buf).digest('hex');

function assertNoProto(value, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) { value.forEach(item => assertNoProto(item, seen)); return; }
  if (!isPlain(value)) throw fail('contract.pathtrace-layers-manifest', 'meta.json 仅允许纯对象与数组');
  for (const k of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.includes(k)) throw fail('contract.pathtrace-layers-manifest', `meta.json 包含禁用原型键：${k}`);
    assertNoProto(value[k], seen);
  }
}

function deepFreeze(v) {
  if (!v || typeof v !== 'object' || Object.isFrozen(v)) return v;
  (Array.isArray(v) ? v : Object.values(v)).forEach(deepFreeze);
  return Object.freeze(v);
}

function crc32Bytes(buf, zlib) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  if (!cachedCrc) {
    cachedCrc = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); cachedCrc[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = cachedCrc[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data, Buffer, zlib) {
  const head = Buffer.alloc(8), crc = Buffer.alloc(4);
  head.writeUInt32BE(data.length, 0); head.write(type, 4, 'latin1');
  crc.writeUInt32BE(crc32Bytes(Buffer.concat([head.subarray(4), data]), zlib), 0);
  return Buffer.concat([head, data, crc]);
}

export function encodeLayerPng(spec) {
  if (!isPlain(spec)) throw fail('contract.pathtrace-layers-png', 'encodeLayerPng 参数必须是对象');
  const { Buffer, zlib } = getNode();
  const { width, height, channels, data } = spec;
  assertPosInt(width, 'width'); assertPosInt(height, 'height');
  const colorType = COLOR_TYPE_BY_CH[channels];
  if (colorType === undefined) throw fail('contract.pathtrace-layers-png', `encodeLayerPng 仅支持 1/3/4 通道（收到 ${String(channels)}）`);
  const depth = spec.depth === undefined ? (data instanceof Uint16Array ? 16 : 8) : spec.depth;
  if (depth !== 8 && depth !== 16) throw fail('contract.pathtrace-layers-bitdepth', `encodeLayerPng 仅支持 8/16-bit 位深（收到 ${String(depth)}）`);
  const expected = width * height * channels;
  const okBuf = depth === 16 ? (data instanceof Uint16Array && data.length === expected) : ((data instanceof Uint8Array || data instanceof Uint8ClampedArray) && data.length === expected);
  if (!okBuf) throw fail('contract.pathtrace-layers-channel', `${depth}-bit PNG 需要长度为 ${expected} 的 ${depth === 16 ? 'Uint16Array' : 'Uint8Array'}`);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = depth; ihdr[9] = colorType;
  const rowSamples = width * channels, stride = rowSamples * (depth / 8), raw = Buffer.allocUnsafe(height * (stride + 1));
  if (depth === 8) {
    const src = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    for (let y = 0; y < height; y++) { raw[y * (stride + 1)] = 0; src.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride); }
  } else for (let y = 0; y < height; y++) {
    let dst = y * (stride + 1); raw[dst++] = 0;
    for (let i = 0, base = y * rowSamples; i < rowSamples; i++) { const v = data[base + i]; raw[dst++] = (v >>> 8) & 0xff; raw[dst++] = v & 0xff; }
  }
  return Buffer.concat([Buffer.from(PNG_SIG), pngChunk('IHDR', ihdr, Buffer, zlib), pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 }), Buffer, zlib), pngChunk('IEND', Buffer.alloc(0), Buffer, zlib)]);
}

function decodeLayerPngBytes(bytes, expected = null) {
  const { Buffer, zlib } = getNode();
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.length < 8 || PNG_SIG.some((b, i) => buf[i] !== b)) throw fail('contract.pathtrace-layers-png', 'PNG 文件头非法');
  let pos = 8, ihdr = null, sawIend = false;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8);
    if (pos + 12 + len > buf.length) throw fail('contract.pathtrace-layers-png', `PNG ${type} 块被截断`);
    if (crc32Bytes(buf.subarray(pos + 4, pos + 8 + len), zlib) !== buf.readUInt32BE(pos + 8 + len)) throw fail('contract.pathtrace-layers-png', `PNG ${type} 块 CRC 校验失败`);
    const payload = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { if (ihdr) throw fail('contract.pathtrace-layers-png', 'PNG 包含重复 IHDR 块'); ihdr = payload; }
    else if (type === 'IDAT') idat.push(payload);
    else if (type === 'IEND') { sawIend = true; break; }
    pos += 12 + len;
  }
  if (!sawIend || !ihdr || ihdr.length !== 13) throw fail('contract.pathtrace-layers-png', 'PNG 缺少完整 IHDR/IEND');
  const width = ihdr.readUInt32BE(0), height = ihdr.readUInt32BE(4), depth = ihdr[8], colorType = ihdr[9], interlace = ihdr[12];
  const channels = CH_BY_COLOR_TYPE[colorType];
  if (!width || !height || !channels || (depth !== 8 && depth !== 16) || interlace !== 0) throw fail('contract.pathtrace-layers-png', `不支持的 PNG 格式（${width}x${height} depth=${depth} ct=${colorType} interlace=${interlace}）`);
  // 在 zlib 解压之前先核对 IHDR 尺寸/位深/通道与安全字节上限，防止错尺寸或解压炸弹先占用内存
  if (expected) {
    if (width !== expected.width || height !== expected.height) {
      throw fail('contract.pathtrace-layers-dimension', `通道 ${expected.channelName} 尺寸 ${width}x${height} 与清单 ${expected.width}x${expected.height} 不一致`);
    }
    if (expected.isGray16 && (channels !== 1 || depth !== 16)) {
      throw fail('contract.pathtrace-layers-bitdepth', `${expected.channelName} 必须是 16-bit 灰度图（收到 ${depth}-bit ${channels} 通道）`);
    }
    if (!expected.isGray16 && channels !== 3 && channels !== 4) {
      throw fail('contract.pathtrace-layers-channel', `${expected.channelName} 仅支持 RGB/RGBA（收到 ${channels} 通道）`);
    }
  }
  const bpp = (channels * depth) / 8, stride = width * bpp, expectedRawBytes = height * (stride + 1);
  if (!Number.isSafeInteger(expectedRawBytes) || expectedRawBytes <= 0 || expectedRawBytes > MAX_PNG_RAW_BYTES) {
    throw fail('contract.pathtrace-layers-png', `PNG 解压尺寸超限（${width}x${height} ${expectedRawBytes} 字节 > ${MAX_PNG_RAW_BYTES}）`);
  }
  let raw;
  try { raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: expectedRawBytes }); } catch (cause) { throw fail('contract.pathtrace-layers-png', `PNG 解压失败：${cause.message}`, cause); }
  if (raw.length !== expectedRawBytes) throw fail('contract.pathtrace-layers-png', 'PNG 解压像素长度与画幅不符');
  const px = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], line = y * (stride + 1) + 1, cur = y * stride, prev = cur - stride;
    if (f > 4) throw fail('contract.pathtrace-layers-png', `PNG 第 ${y} 行滤波类型非法：${f}`);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? px[cur + i - bpp] : 0, b = y ? px[prev + i] : 0, c = i >= bpp && y ? px[prev + i - bpp] : 0;
      let pred = f === 1 ? a : (f === 2 ? b : (f === 3 ? ((a + b) >> 1) : 0));
      if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); pred = pa <= pb && pa <= pc ? a : (pb <= pc ? b : c); }
      px[cur + i] = (raw[line + i] + pred) & 0xff;
    }
  }
  if (depth === 8) return { width, height, channels, depth, data: px };
  const u16 = new Uint16Array(width * height * channels);
  for (let i = 0; i < u16.length; i++) u16[i] = (px[2 * i] << 8) | px[2 * i + 1];
  return { width, height, channels, depth, data: u16 };
}

function assertSafePath(rawPath, label, platform) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) throw fail('security.path-escape', `${label} 必须是非空合法路径`);
  const clean = stripWin(rawPath);
  if (WIN_DRIVE_REL_RE.test(clean) || (platform !== 'win32' && (WIN_DRIVE_RE.test(clean) || clean.startsWith('\\\\')))) throw fail('security.path-escape', `${label} 拒绝跨平台盘符或 UNC 路径：${rawPath}`);
  if (clean.split(/[\\/]/).includes('..')) throw fail('security.path-escape', `${label} 禁止包含 .. 路径穿越：${rawPath}`);
  return clean;
}

function hasSymlinkAncestor(targetAbs, stopAtAbs, { fs, path: pathMod, platform }) {
  const stopKey = stopAtAbs ? normCase(pathMod.resolve(stopAtAbs), platform) : null;
  for (let cur = pathMod.resolve(targetAbs); ;) {
    if (stopKey !== null && normCase(cur, platform) === stopKey) break;
    try {
      if (fs.lstatSync(cur).isSymbolicLink() && !(platform === 'darwin' && Object.hasOwn(DARWIN_ALIASES, cur) && fs.realpathSync(cur) === DARWIN_ALIASES[cur])) return true;
    } catch (err) {
      if (err?.code === 'ELOOP') return true;
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') throw fail('security.path-escape', `路径安全探测失败：${cur}`, err);
    }
    const parent = pathMod.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

function assertExistingRealDir(absPath, rawLabel, b, missingCode) {
  let st;
  try { st = b.fs.lstatSync(absPath); } catch (cause) {
    if (cause?.code === 'ENOENT' && missingCode === null) return false;
    throw fail(cause?.code === 'ENOENT' ? missingCode : 'security.path-escape', `目录无法访问：${rawLabel}`, cause);
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw fail('security.path-escape', `路径不是真实目录：${rawLabel}`);
  return true;
}

function resolveSafeDir(rawDir, { create, rootDir }) {
  const b = getNode();
  const cleanDir = assertSafePath(rawDir, 'dir', b.platform);
  let rootReal = null, stopAtAbs = null, dirAbs = b.path.resolve(cleanDir);
  if (rootDir !== undefined) {
    stopAtAbs = b.path.resolve(assertSafePath(rootDir, 'rootDir', b.platform));
    if (hasSymlinkAncestor(stopAtAbs, null, b)) throw fail('security.path-escape', `rootDir 含符号链接：${rootDir}`);
    assertExistingRealDir(stopAtAbs, rootDir, b, 'security.path-escape');
    rootReal = stripWin(b.fs.realpathSync(stopAtAbs));
    dirAbs = b.path.isAbsolute(cleanDir) ? b.path.resolve(cleanDir) : b.path.resolve(stopAtAbs, cleanDir);
    const canonDir = b.platform === 'darwin' ? dirAbs.replace(/^\/(var|tmp|etc)(?=\/|$)/, m => DARWIN_ALIASES[m]) : dirAbs;
    if (!withinDir(dirAbs, stopAtAbs, b.path, b.platform) && !withinDir(canonDir, rootReal, b.path, b.platform)) throw fail('security.path-escape', `目标目录超出允许根目录：${rawDir}`);
  }
  if (hasSymlinkAncestor(dirAbs, stopAtAbs, b)) throw fail('security.path-escape', `拒绝符号链接目录或祖先：${rawDir}`);
  if (!assertExistingRealDir(dirAbs, rawDir, b, create ? null : 'contract.pathtrace-layers-channel')) b.fs.mkdirSync(dirAbs, { recursive: true });
  const dirReal = stripWin(b.fs.realpathSync(dirAbs));
  if (rootReal && !withinDir(dirReal, rootReal, b.path, b.platform)) throw fail('security.path-escape', `解析后目录逃逸出允许根目录：${rawDir}`);
  return dirReal;
}

function containedTarget(dirReal, fileName) {
  const { path: pathMod, platform } = getNode();
  const cand = pathMod.resolve(dirReal, fileName);
  if (!withinDir(cand, dirReal, pathMod, platform)) throw fail('security.path-escape', `文件名越界：${fileName}`);
  return cand;
}

function readContainedFile(dirReal, fileName) {
  const { fs, path: pathMod, platform } = getNode();
  const cand = containedTarget(dirReal, fileName);
  let st, fd;
  try { st = fs.lstatSync(cand); } catch (cause) { throw fail(cause?.code === 'ENOENT' ? 'contract.pathtrace-layers-channel' : 'security.path-escape', `无法读取分层文件：${fileName}`, cause); }
  if (st.isSymbolicLink()) throw fail('security.path-escape', `拒绝符号链接文件逃逸：${fileName}`);
  if (!st.isFile()) throw fail('contract.pathtrace-layers-channel', `分层目标不是常规文件：${fileName}`);
  if (!withinDir(stripWin(fs.realpathSync(cand)), dirReal, pathMod, platform)) throw fail('security.path-escape', `文件真实路径逃逸根目录：${fileName}`);
  try { fd = fs.openSync(cand, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)); } catch (cause) { throw fail(cause?.code === 'ELOOP' ? 'security.path-escape' : 'contract.pathtrace-layers-channel', `无法打开分层文件：${fileName}`, cause); }
  try {
    if (!fs.fstatSync(fd).isFile()) throw fail('contract.pathtrace-layers-channel', `分层目标不是常规文件：${fileName}`);
    return fs.readFileSync(fd);
  } finally { fs.closeSync(fd); }
}

function assertWritable(dirReal, fileName) {
  const dest = containedTarget(dirReal, fileName);
  try {
    const st = getNode().fs.lstatSync(dest);
    if (st.isSymbolicLink() || st.isDirectory()) throw fail('security.path-escape', `拒绝写入符号链接或目录目标：${fileName}`);
  } catch (err) { if (err?.code !== 'ENOENT') throw err; }
  return dest;
}

function atomicWriteContained(dirReal, fileName, buf) {
  const { fs, path: pathMod, crypto, pid } = getNode();
  const dest = assertWritable(dirReal, fileName);
  const tmp = pathMod.join(dirReal, `.${fileName}.${pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  let fd, created = false, renamed = false;
  try {
    fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o666);
    created = true;
    for (let off = 0; off < buf.length;) off += fs.writeSync(fd, buf, off, buf.length - off);
    fs.closeSync(fd); fd = undefined;
    assertWritable(dirReal, fileName);
    fs.renameSync(tmp, dest); renamed = true;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    if (created && !renamed) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } }
  }
}

function readMetaJson(dirReal) {
  const bytes = readContainedFile(dirReal, 'meta.json');
  const text = getNode().Buffer.isBuffer(bytes) ? bytes.toString('utf8') : new globalThis.TextDecoder('utf-8').decode(bytes);
  try {
    return JSON.parse(text, (k, v) => { if (FORBIDDEN_KEYS.includes(k)) throw fail('contract.pathtrace-layers-manifest', `meta.json 包含禁用原型键：${k}`); return v; });
  } catch (cause) {
    if (cause?.code === 'contract.pathtrace-layers-manifest') throw cause;
    throw fail('contract.pathtrace-layers-manifest', `meta.json JSON 格式非法：${cause.message}`, cause);
  }
}

export function validateLayeredManifest(manifest, options = {}) {
  if (options !== undefined && !isPlain(options)) throw fail('contract.pathtrace-layers-manifest', 'options 必须是纯对象');
  if (!isPlain(manifest)) throw fail('contract.pathtrace-layers-manifest', 'meta.json 顶层必须是纯对象');
  assertNoProto(manifest);
  if (manifest.format !== LAYER_BRIDGE_FORMAT) throw fail('contract.pathtrace-layers-manifest', `不支持的清单格式：${String(manifest.format)}`);
  assertPosInt(manifest.width, 'manifest.width'); assertPosInt(manifest.height, 'manifest.height');
  if (!Array.isArray(manifest.frames) || manifest.frames.length === 0) throw fail('contract.pathtrace-layers-manifest', 'meta.json 缺少非空 frames 数组');
  const seen = new Set(), frames = [];
  for (const fr of manifest.frames) {
    if (!isPlain(fr)) throw fail('contract.pathtrace-layers-manifest', 'frames 条目必须是纯对象');
    const index = assertFrame(fr.index);
    if (seen.has(index)) throw fail('contract.pathtrace-layers-manifest', `frames 存在重复帧号：${index}`);
    seen.add(index);
    const entry = { index, depth_unit_m: assertPosFinite(fr.depth_unit_m, `frames[${index}].depth_unit_m`) };
    if (fr.sha256 !== undefined) {
      if (!isPlain(fr.sha256)) throw fail('contract.pathtrace-layers-manifest', `frames[${index}].sha256 必须是纯对象`);
      const hashes = {};
      for (const ch of REQUIRED_LAYER_CHANNELS) {
        const d = fr.sha256[ch];
        if (typeof d !== 'string' || !SHA256_RE.test(d)) throw fail('contract.pathtrace-layers-manifest', `frames[${index}].sha256.${ch} 必须是 64 位十六进制摘要`);
        hashes[ch] = d.toLowerCase();
      }
      entry.sha256 = hashes;
    } else if (options?.requireSha256) throw fail('contract.pathtrace-layers-manifest', `frames[${index}] 缺少 sha256 摘要表`);
    frames.push(entry);
  }
  return deepFreeze({ format: LAYER_BRIDGE_FORMAT, width: manifest.width, height: manifest.height, frames });
}

function normalizeChannel(input, name, width, height, allowedChannels, require16Bit) {
  if (input == null) throw fail('contract.pathtrace-layers-channel', `缺少必需通道：${name}`);
  let data, channels, depth;
  if (ArrayBuffer.isView(input)) {
    data = input; depth = input instanceof Uint16Array ? 16 : 8;
    channels = allowedChannels.length === 1 ? allowedChannels[0] : (data.length / (width * height));
  } else if (isPlain(input)) {
    if (input.width !== undefined && input.width !== width) throw fail('contract.pathtrace-layers-dimension', `通道 ${name} 宽度 ${input.width} 与画幅 ${width} 不符`);
    if (input.height !== undefined && input.height !== height) throw fail('contract.pathtrace-layers-dimension', `通道 ${name} 高度 ${input.height} 与画幅 ${height} 不符`);
    data = input.data; depth = input.depth === undefined ? (data instanceof Uint16Array ? 16 : 8) : input.depth;
    channels = input.channels === undefined && allowedChannels.length === 1 ? allowedChannels[0] : input.channels;
  } else throw fail('contract.pathtrace-layers-channel', `通道 ${name} 输入格式非法`);
  if (!allowedChannels.includes(channels)) throw fail('contract.pathtrace-layers-channel', `通道 ${name} 通道数非法（收到 ${String(channels)}）`);
  if (require16Bit && (depth !== 16 || !(data instanceof Uint16Array))) throw fail('contract.pathtrace-layers-bitdepth', `通道 ${name} 必须为 16-bit Uint16Array`);
  if (depth !== 8 && depth !== 16) throw fail('contract.pathtrace-layers-bitdepth', `通道 ${name} 位深必须为 8 或 16`);
  const expected = width * height * channels;
  const ok = depth === 16 ? (data instanceof Uint16Array && data.length === expected) : ((data instanceof Uint8Array || data instanceof Uint8ClampedArray) && data.length === expected);
  if (!ok) throw fail('contract.pathtrace-layers-channel', `通道 ${name} 数据类型或长度与 ${width}x${height}x${channels} 不符`);
  return { width, height, channels, depth, data };
}

export function writeLayeredFrameBundle(outDir, spec) {
  if (!isPlain(spec)) throw fail('contract.pathtrace-layers-channel', 'writeLayeredFrameBundle 参数必须是对象');
  const frame = assertFrame(spec.frame === undefined ? 0 : spec.frame);
  assertPosInt(spec.width, 'width'); assertPosInt(spec.height, 'height');
  const depthUnitM = assertPosFinite(spec.depthUnitM, 'depthUnitM');
  const pngs = {
    color: encodeLayerPng(normalizeChannel(spec.color, 'color', spec.width, spec.height, [3, 4], false)),
    depth: encodeLayerPng(normalizeChannel(spec.depth, 'depth', spec.width, spec.height, [1], true)),
    object_index: encodeLayerPng(normalizeChannel(spec.ids, 'object_index', spec.width, spec.height, [1], true)),
    view_normal: encodeLayerPng(normalizeChannel(spec.normal, 'view_normal', spec.width, spec.height, [3, 4], false)),
  };
  const dirReal = resolveSafeDir(outDir, { create: true, rootDir: spec.rootDir });
  const files = frameFiles(frame);
  for (const ch of REQUIRED_LAYER_CHANNELS) assertWritable(dirReal, files[ch]);
  assertWritable(dirReal, 'meta.json');
  const { fs, path: pathMod, Buffer } = getNode();
  let existing = [];
  if (fs.existsSync(pathMod.resolve(dirReal, 'meta.json'))) {
    const prev = validateLayeredManifest(readMetaJson(dirReal));
    if (prev.width !== spec.width || prev.height !== spec.height) throw fail('contract.pathtrace-layers-dimension', `meta.json 画幅 ${prev.width}x${prev.height} 与新帧 ${spec.width}x${spec.height} 不符`);
    existing = prev.frames.filter(f => f.index !== frame).map(f => ({ index: f.index, depth_unit_m: f.depth_unit_m, ...(f.sha256 ? { sha256: { ...f.sha256 } } : {}) }));
  }
  const sha256 = Object.fromEntries(REQUIRED_LAYER_CHANNELS.map(ch => [ch, sha256Hex(pngs[ch])]));
  const frames = [...existing, { index: frame, depth_unit_m: depthUnitM, sha256 }].sort((a, b) => a.index - b.index);
  const manifest = validateLayeredManifest({ format: LAYER_BRIDGE_FORMAT, width: spec.width, height: spec.height, frames });
  for (const ch of REQUIRED_LAYER_CHANNELS) atomicWriteContained(dirReal, files[ch], pngs[ch]);
  atomicWriteContained(dirReal, 'meta.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'));
  return manifest;
}

export function loadPathtraceLayersForTsl(dir, frame = 0, options = {}) {
  if (options !== undefined && !isPlain(options)) throw fail('contract.pathtrace-layers-manifest', 'options 必须是纯对象');
  const idx = assertFrame(frame);
  const dirReal = resolveSafeDir(dir, { create: false, rootDir: options?.rootDir });
  const manifest = validateLayeredManifest(readMetaJson(dirReal), { requireSha256: Boolean(options?.requireSha256) });
  const fr = manifest.frames.find(f => f.index === idx);
  if (!fr) throw fail('contract.pathtrace-layers-manifest', `meta.json 中未登记第 ${idx} 帧`);
  const files = frameFiles(idx), decoded = {};
  for (const ch of REQUIRED_LAYER_CHANNELS) {
    const raw = readContainedFile(dirReal, files[ch]);
    if (fr.sha256 && sha256Hex(raw) !== fr.sha256[ch]) throw fail('contract.pathtrace-layers-integrity', `通道 ${ch} SHA-256 校验不通过（文件可能已被篡改）`);
    const isGray16 = ch === 'depth' || ch === 'object_index';
    const img = decodeLayerPngBytes(raw, { width: manifest.width, height: manifest.height, isGray16, channelName: ch });
    decoded[ch] = img;
  }
  return {
    format: LAYER_BRIDGE_FORMAT, frame: idx, width: manifest.width, height: manifest.height, depthUnit: fr.depth_unit_m,
    color: decoded.color, depth: decoded.depth, ids: decoded.object_index, normal: decoded.view_normal, tslLookDefaults: TSL_LOOK_DEFAULTS,
  };
}

export function buildSyntheticLayerFixture(options = {}) {
  if (!isPlain(options)) throw fail('contract.pathtrace-layers-channel', 'buildSyntheticLayerFixture 参数必须是对象');
  const { width = 64, height = 48, frame = 0, depthUnitM = 0.001 } = options;
  assertPosInt(width, 'width'); assertPosInt(height, 'height');
  const idx = assertFrame(frame), unit = assertPosFinite(depthUnitM, 'depthUnitM');
  const n = width * height, color = new Uint8Array(n * 3), normal = new Uint8Array(n * 3), depth = new Uint16Array(n), ids = new Uint16Array(n);
  const driftU = Math.sin(idx * 0.35) * 0.03;
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width, p = y * width + x;
      let id = 0, zM = 50.0, nx = 0, ny = 0, nz = 1, r = 216 - 38 * v + 16 * u, g = 198 - 28 * v + 10 * u, b = 214 - 14 * v;
      if (u >= 0.45 && u <= 0.92 && v >= 0.18 && v <= 0.88) {
        const isPillar = u > 0.8, ridge = Math.abs(u - 0.58), base = isPillar ? [156, 132, 178] : [132, 148, 194];
        id = isPillar ? 515 : 1; zM = isPillar ? 10.0 : (ridge < 0.09 ? 8.0 + (ridge / 0.09) * 2.0 : 10.0);
        [nx, ny, nz] = u < 0.7 ? [-0.72, 0.2, 0.66] : [0.74, 0.18, 0.65];
        const lit = Math.max(0.2, Math.min(0.96, nx * -0.45 + ny * 0.55 + nz * 0.68));
        r = base[0] * lit; g = base[1] * lit; b = base[2] * lit;
      }
      const dx = (u - (0.36 + driftU)) / 0.18, dy = (v - 0.54) / 0.24, rr = dx * dx + dy * dy;
      if (rr <= 1) {
        const dz = Math.sqrt(Math.max(0, 1 - rr)), lit = Math.max(0.24, Math.min(0.98, dx * -0.5 - dy * 0.6 + dz * 0.62));
        id = 258; zM = 4.2 - dz * 1.2; nx = dx; ny = -dy; nz = dz; r = 218 * lit; g = 166 * lit; b = 142 * lit;
      }
      const nl = Math.hypot(nx, ny, nz) || 1;
      color[p * 3] = clampByte(r); color[p * 3 + 1] = clampByte(g); color[p * 3 + 2] = clampByte(b);
      normal[p * 3] = clampByte(((nx / nl) * 0.5 + 0.5) * 255); normal[p * 3 + 1] = clampByte(((ny / nl) * 0.5 + 0.5) * 255); normal[p * 3 + 2] = clampByte(((nz / nl) * 0.5 + 0.5) * 255);
      depth[p] = Math.max(1, Math.min(65535, Math.round(zM / unit))); ids[p] = id;
    }
  }
  return {
    format: LAYER_BRIDGE_FORMAT, frame: idx, width, height, depthUnitM: unit, depthUnit: unit,
    color: { width, height, channels: 3, depth: 8, data: color }, depth: { width, height, channels: 1, depth: 16, data: depth },
    ids: { width, height, channels: 1, depth: 16, data: ids }, normal: { width, height, channels: 3, depth: 8, data: normal },
  };
}
