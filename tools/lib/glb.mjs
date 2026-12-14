// 北冥仓库 · glTF 2 二进制（.glb）容器的读写，只拆装 JSON 块和 BIN 块，不动里面的网格数据。
// 摘自已移出本仓库的 engine/native/bridge/quantize.mjs，量化部分没有带过来。
//   parseGlb(bytes)：从 Uint8Array 读取 { json, bin }，bin 是原字节的视图；文件结构不对时抛 RangeError，入参不是字节时抛 TypeError。
//   packGlb(json, bin)：把场景描述和二进制字节封装为 GLB Buffer（JSON 块补空格、BIN 块补零到 4 字节对齐）。
const MAGIC = 0x46546c67, JSON_CHUNK = 0x4e4f534a, BIN_CHUNK = 0x004e4942;
const align4 = length => Math.ceil(length / 4) * 4;

function byteView(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('GLB 要是 Uint8Array');
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function parseGlb(bytes) {
  const file = byteView(bytes);
  if (file.length < 20 || file.readUInt32LE(0) !== MAGIC || file.readUInt32LE(4) !== 2 ||
      file.readUInt32LE(8) !== file.length) throw new RangeError('不是合法的 glTF 2 二进制文件');
  const end = 20 + file.readUInt32LE(12);
  if (file.readUInt32LE(16) !== JSON_CHUNK || end > file.length) throw new RangeError('第一块不是 JSON');
  let json;
  try { json = JSON.parse(file.toString('utf8', 20, end)); }
  catch { throw new RangeError('JSON 分块不是合法的 JSON'); }
  if (end === file.length) return { json, bin: Buffer.alloc(0) };
  if (end + 8 > file.length) throw new RangeError('分块头越界');
  if (file.readUInt32LE(end + 4) !== BIN_CHUNK || end + 8 + file.readUInt32LE(end) !== file.length) {
    throw new RangeError('第二块不是 BIN 或长度不对');
  }
  return { json, bin: file.subarray(end + 8) };
}

export function packGlb(json, bin) {
  const data = byteView(bin), body = Buffer.from(JSON.stringify(json));
  const jl = align4(body.length), bl = align4(data.length);
  const file = Buffer.alloc(20 + jl + (bl ? 8 + bl : 0));
  file.writeUInt32LE(MAGIC, 0);
  file.writeUInt32LE(2, 4);
  file.writeUInt32LE(file.length, 8);
  file.writeUInt32LE(jl, 12);
  file.writeUInt32LE(JSON_CHUNK, 16);
  body.copy(file, 20);
  file.fill(0x20, 20 + body.length, 20 + jl);
  if (bl) {
    file.writeUInt32LE(bl, 20 + jl);
    file.writeUInt32LE(BIN_CHUNK, 24 + jl);
    data.copy(file, 28 + jl);
  }
  return file;
}
