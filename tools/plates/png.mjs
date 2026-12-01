// 底板准入检查的 PNG 读写入口：直接复用公共内核 tools/lib/png.mjs（含 IEND/CRC 校验、8/16 位、tRNS 与原生 zlib.crc32）。
export { PngError, readPngInfo, decodePng, encodePng } from '../lib/png.mjs';
