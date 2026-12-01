// 8 位视频平面的像素级快速算子（countLt、SAD 与单遍流式融合算子）：
// 优先采用零依赖 WebAssembly SIMD128（每循环处理 16 字节、64 KiB 分块落入 i64 累加器，绝不溢出），
// 在不支持 SIMD 的运行时自动回落到等价纯 JS 标量实现。
/* global WebAssembly */

function leb(n) {
  const out = [];
  let v = n >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return out;
}

function sleb(n) {
  const out = [];
  let v = n | 0;
  while (true) {
    let b = v & 0x7f;
    v >>= 7;
    const done = (v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0);
    if (!done) b |= 0x80;
    out.push(b);
    if (done) return out;
  }
}

function section(id, body) {
  return [id, ...leb(body.length), ...body];
}

function str(text) {
  const bytes = Array.from(text, (ch) => ch.charCodeAt(0));
  return [...leb(bytes.length), ...bytes];
}

const simd = (op) => [0xfd, ...leb(op)];
const drainAccToLocal = (accLocal, totalLocal) => [
  ...[0, 1, 2, 3].flatMap((lane) => [
    0x20, totalLocal,
    0x20, accLocal, ...simd(0x1b), lane, // i32x4.extract_lane
    0xad, // i64.extend_i32_u
    0x7c, // i64.add
    0x21, totalLocal,
  ]),
];

function buildPlaneOpsWasm() {
  // 3 种函数签名：
  // type 0: (i32, i32, i32) -> (i64)            : countLt, sad, sadAndCopy
  // type 1: (i32, i32, i32, i32) -> (i64)       : countLtAndCopy
  // type 2: (i32, i32, i32, i32, i32) -> (i64)  : countLtSadAndCopy
  const typeSec = section(1, [
    3,
    0x60, 3, 0x7f, 0x7f, 0x7f, 1, 0x7e,
    0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7e,
    0x60, 5, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7e,
  ]);
  // 导入 env.mem（可按帧大小按需分配，无共享可变全局状态）
  const importSec = section(2, [1, ...str('env'), ...str('mem'), 0x02, 0x00, 0x00]);
  const funcSec = section(3, [5, 0, 0, 1, 0, 2]);
  const exportSec = section(7, [
    5,
    ...str('countLt'), 0x00, 0,
    ...str('sad'), 0x00, 1,
    ...str('countLtAndCopy'), 0x00, 2,
    ...str('sadAndCopy'), 0x00, 3,
    ...str('countLtSadAndCopy'), 0x00, 4,
  ]);

  // func 0: countLt(ptr=0, len=1, thresh=2) -> i64
  // locals: 3:end(i32), 4:chunkEnd(i32), 5:rem(i32), 6:total(i64), 7:vThresh(v128), 8:acc(v128), 9:vZero(v128)
  const countLtBody = [
    3, 3, 0x7f, 1, 0x7e, 3, 0x7b,
    0x20, 0, 0x20, 1, 0x6a, 0x21, 3,
    0x20, 2, ...simd(0x0f), 0x21, 7,
    0x41, 0, ...simd(0x11), 0x21, 9,
    0x02, 0x40,
      0x03, 0x40,
        0x20, 3, 0x20, 0, 0x6b, 0x22, 5,
        0x41, 16, 0x49, 0x0d, 1,
        0x20, 5, 0x41, ...sleb(-16), 0x71, 0x22, 5,
        0x41, ...sleb(65536), 0x4b,
        0x04, 0x40,
          0x41, ...sleb(65536), 0x21, 5,
        0x0b,
        0x20, 0, 0x20, 5, 0x6a, 0x21, 4,
        0x20, 9, 0x21, 8,
        0x03, 0x40,
          0x20, 8,
          0x20, 0, ...simd(0x00), 0x00, 0x00,
          0x20, 7,
          ...simd(0x26),
          ...simd(0x61),
          ...simd(0x7d),
          ...simd(0x7f),
          ...simd(0xae),
          0x21, 8,
          0x20, 0, 0x41, 16, 0x6a, 0x22, 0,
          0x20, 4, 0x49, 0x0d, 0,
        0x0b,
        ...drainAccToLocal(8, 6),
        0x0c, 0,
      0x0b,
    0x0b,
    0x02, 0x40,
      0x03, 0x40,
        0x20, 0, 0x20, 3, 0x4f, 0x0d, 1,
        0x20, 6,
        0x20, 0, 0x2d, 0x00, 0x00,
        0x20, 2, 0x49,
        0xad,
        0x7c, 0x21, 6,
        0x20, 0, 0x41, 1, 0x6a, 0x21, 0,
        0x0c, 0,
      0x0b,
    0x0b,
    0x20, 6,
    0x0b,
  ];

  // func 1: sad(ptrA=0, ptrB=1, len=2) -> i64
  // locals: 3:endA(i32), 4:chunkEnd(i32), 5:rem(i32), 6:diff(i32), 7:total(i64), 8:va(v128), 9:vb(v128), 10:acc(v128), 11:vZero(v128)
  const sadBody = [
    3, 4, 0x7f, 1, 0x7e, 4, 0x7b,
    0x20, 0, 0x20, 2, 0x6a, 0x21, 3,
    0x41, 0, ...simd(0x11), 0x21, 11,
    0x02, 0x40,
      0x03, 0x40,
        0x20, 3, 0x20, 0, 0x6b, 0x22, 5,
        0x41, 16, 0x49, 0x0d, 1,
        0x20, 5, 0x41, ...sleb(-16), 0x71, 0x22, 5,
        0x41, ...sleb(65536), 0x4b,
        0x04, 0x40,
          0x41, ...sleb(65536), 0x21, 5,
        0x0b,
        0x20, 0, 0x20, 5, 0x6a, 0x21, 4,
        0x20, 11, 0x21, 10,
        0x03, 0x40,
          0x20, 0, ...simd(0x00), 0x00, 0x00, 0x21, 8,
          0x20, 1, ...simd(0x00), 0x00, 0x00, 0x21, 9,
          0x20, 10,
          0x20, 8, 0x20, 9, ...simd(0x79),
          0x20, 8, 0x20, 9, ...simd(0x77),
          ...simd(0x71),
          ...simd(0x7d),
          ...simd(0x7f),
          ...simd(0xae),
          0x21, 10,
          0x20, 1, 0x41, 16, 0x6a, 0x21, 1,
          0x20, 0, 0x41, 16, 0x6a, 0x22, 0,
          0x20, 4, 0x49, 0x0d, 0,
        0x0b,
        ...drainAccToLocal(10, 7),
        0x0c, 0,
      0x0b,
    0x0b,
    0x02, 0x40,
      0x03, 0x40,
        0x20, 0, 0x20, 3, 0x4f, 0x0d, 1,
        0x20, 0, 0x2d, 0x00, 0x00,
        0x20, 1, 0x2d, 0x00, 0x00,
        0x6b, 0x22, 6,
        0x41, 0, 0x20, 6, 0x6b,
        0x20, 6, 0x41, 0, 0x4e,
        0x1b,
        0xad,
        0x20, 7, 0x7c, 0x21, 7,
        0x20, 0, 0x41, 1, 0x6a, 0x21, 0,
        0x20, 1, 0x41, 1, 0x6a, 0x21, 1,
        0x0c, 0,
      0x0b,
    0x0b,
    0x20, 7,
    0x0b,
  ];

  // func 2: countLtAndCopy(src=0, dst=1, len=2, thresh=3) -> i64
  // locals: 4:endSrc(i32), 5:chunkEnd(i32), 6:rem(i32), 7:val(i32), 8:total(i64), 9:vCur(v128), 10:vThresh(v128), 11:acc(v128), 12:vZero(v128)
  const countLtAndCopyBody = [
    3, 4, 0x7f, 1, 0x7e, 4, 0x7b,
    0x20, 0, 0x20, 2, 0x6a, 0x21, 4,
    0x20, 3, ...simd(0x0f), 0x21, 10,
    0x41, 0, ...simd(0x11), 0x21, 12,
    0x02, 0x40,
      0x03, 0x40,
        0x20, 4, 0x20, 0, 0x6b, 0x22, 6,
        0x41, 16, 0x49, 0x0d, 1,
        0x20, 6, 0x41, ...sleb(-16), 0x71, 0x22, 6,
        0x41, ...sleb(65536), 0x4b,
        0x04, 0x40,
          0x41, ...sleb(65536), 0x21, 6,
        0x0b,
        0x20, 0, 0x20, 6, 0x6a, 0x21, 5,
        0x20, 12, 0x21, 11,
        0x03, 0x40,
          0x20, 0, ...simd(0x00), 0x00, 0x00, 0x21, 9, // vCur = load(src)
          0x20, 1, 0x20, 9, ...simd(0x0b), 0x00, 0x00, // store(dst, vCur)
          0x20, 11,
          0x20, 9, 0x20, 10, ...simd(0x26), ...simd(0x61),
          ...simd(0x7d), ...simd(0x7f), ...simd(0xae),
          0x21, 11,
          0x20, 1, 0x41, 16, 0x6a, 0x21, 1,
          0x20, 0, 0x41, 16, 0x6a, 0x22, 0,
          0x20, 5, 0x49, 0x0d, 0,
        0x0b,
        ...drainAccToLocal(11, 8),
        0x0c, 0,
      0x0b,
    0x0b,
    // scalar tail
    0x02, 0x40,
      0x03, 0x40,
        0x20, 0, 0x20, 4, 0x4f, 0x0d, 1,
        0x20, 0, 0x2d, 0x00, 0x00, 0x21, 7, // val = load8_u(src)
        0x20, 1, 0x20, 7, 0x3a, 0x00, 0x00, // store8(dst, val)
        0x20, 8, 0x20, 7, 0x20, 3, 0x49, 0xad, 0x7c, 0x21, 8,
        0x20, 0, 0x41, 1, 0x6a, 0x21, 0,
        0x20, 1, 0x41, 1, 0x6a, 0x21, 1,
        0x0c, 0,
      0x0b,
    0x0b,
    0x20, 8,
    0x0b,
  ];

  // func 3: sadAndCopy(src=0, dst=1, len=2) -> i64
  // locals: 3:endSrc(i32), 4:chunkEnd(i32), 5:rem(i32), 6:val(i32), 7:diff(i32), 8:total(i64), 9:vCur(v128), 10:vPrev(v128), 11:acc(v128), 12:vZero(v128)
  const sadAndCopyBody = [
    3, 5, 0x7f, 1, 0x7e, 4, 0x7b,
    0x20, 0, 0x20, 2, 0x6a, 0x21, 3,
    0x41, 0, ...simd(0x11), 0x21, 12,
    0x02, 0x40,
      0x03, 0x40,
        0x20, 3, 0x20, 0, 0x6b, 0x22, 5,
        0x41, 16, 0x49, 0x0d, 1,
        0x20, 5, 0x41, ...sleb(-16), 0x71, 0x22, 5,
        0x41, ...sleb(65536), 0x4b,
        0x04, 0x40,
          0x41, ...sleb(65536), 0x21, 5,
        0x0b,
        0x20, 0, 0x20, 5, 0x6a, 0x21, 4,
        0x20, 12, 0x21, 11,
        0x03, 0x40,
          0x20, 0, ...simd(0x00), 0x00, 0x00, 0x21, 9,  // vCur = load(src)
          0x20, 1, ...simd(0x00), 0x00, 0x00, 0x21, 10, // vPrev = load(dst)
          0x20, 1, 0x20, 9, ...simd(0x0b), 0x00, 0x00,  // store(dst, vCur)
          0x20, 11,
          0x20, 9, 0x20, 10, ...simd(0x79),
          0x20, 9, 0x20, 10, ...simd(0x77),
          ...simd(0x71), ...simd(0x7d), ...simd(0x7f), ...simd(0xae),
          0x21, 11,
          0x20, 1, 0x41, 16, 0x6a, 0x21, 1,
          0x20, 0, 0x41, 16, 0x6a, 0x22, 0,
          0x20, 4, 0x49, 0x0d, 0,
        0x0b,
        ...drainAccToLocal(11, 8),
        0x0c, 0,
      0x0b,
    0x0b,
    // scalar tail
    0x02, 0x40,
      0x03, 0x40,
        0x20, 0, 0x20, 3, 0x4f, 0x0d, 1,
        0x20, 0, 0x2d, 0x00, 0x00, 0x22, 6, // val = load8_u(src)
        0x20, 1, 0x2d, 0x00, 0x00,          // prev = load8_u(dst)
        0x6b, 0x21, 7,                      // diff = val - prev
        0x20, 1, 0x20, 6, 0x3a, 0x00, 0x00, // store8(dst, val)
        0x20, 7,
        0x41, 0, 0x20, 7, 0x6b,
        0x20, 7, 0x41, 0, 0x4e,
        0x1b,
        0xad, 0x20, 8, 0x7c, 0x21, 8,
        0x20, 0, 0x41, 1, 0x6a, 0x21, 0,
        0x20, 1, 0x41, 1, 0x6a, 0x21, 1,
        0x0c, 0,
      0x0b,
    0x0b,
    0x20, 8,
    0x0b,
  ];

  // func 4: countLtSadAndCopy(src=0, dst=1, len=2, thresh=3, outCountPtr=4) -> i64 (returns sad, stores countLt at outCountPtr)
  // locals: 5:endSrc(i32), 6:chunkEnd(i32), 7:rem(i32), 8:val(i32), 9:diff(i32),
  //         10:totalSad(i64), 11:totalLt(i64),
  //         12:vCur(v128), 13:vPrev(v128), 14:vThresh(v128), 15:accSad(v128), 16:accLt(v128), 17:vZero(v128)
  const countLtSadAndCopyBody = [
    3, 5, 0x7f, 2, 0x7e, 6, 0x7b,
    0x20, 0, 0x20, 2, 0x6a, 0x21, 5,
    0x20, 3, ...simd(0x0f), 0x21, 14,
    0x41, 0, ...simd(0x11), 0x21, 17,
    0x02, 0x40,
      0x03, 0x40,
        0x20, 5, 0x20, 0, 0x6b, 0x22, 7,
        0x41, 16, 0x49, 0x0d, 1,
        0x20, 7, 0x41, ...sleb(-16), 0x71, 0x22, 7,
        0x41, ...sleb(65536), 0x4b,
        0x04, 0x40,
          0x41, ...sleb(65536), 0x21, 7,
        0x0b,
        0x20, 0, 0x20, 7, 0x6a, 0x21, 6,
        0x20, 17, 0x21, 15,
        0x20, 17, 0x21, 16,
        0x03, 0x40,
          0x20, 0, ...simd(0x00), 0x00, 0x00, 0x21, 12, // vCur = load(src)
          0x20, 1, ...simd(0x00), 0x00, 0x00, 0x21, 13, // vPrev = load(dst)
          0x20, 1, 0x20, 12, ...simd(0x0b), 0x00, 0x00, // store(dst, vCur)
          // accLt += countLt(vCur, vThresh)
          0x20, 16,
          0x20, 12, 0x20, 14, ...simd(0x26), ...simd(0x61),
          ...simd(0x7d), ...simd(0x7f), ...simd(0xae),
          0x21, 16,
          // accSad += sad(vCur, vPrev)
          0x20, 15,
          0x20, 12, 0x20, 13, ...simd(0x79),
          0x20, 12, 0x20, 13, ...simd(0x77),
          ...simd(0x71), ...simd(0x7d), ...simd(0x7f), ...simd(0xae),
          0x21, 15,
          0x20, 1, 0x41, 16, 0x6a, 0x21, 1,
          0x20, 0, 0x41, 16, 0x6a, 0x22, 0,
          0x20, 6, 0x49, 0x0d, 0,
        0x0b,
        ...drainAccToLocal(15, 10),
        ...drainAccToLocal(16, 11),
        0x0c, 0,
      0x0b,
    0x0b,
    // scalar tail
    0x02, 0x40,
      0x03, 0x40,
        0x20, 0, 0x20, 5, 0x4f, 0x0d, 1,
        0x20, 0, 0x2d, 0x00, 0x00, 0x22, 8, // val = load8_u(src)
        0x20, 1, 0x2d, 0x00, 0x00,          // prev = load8_u(dst)
        0x6b, 0x21, 9,                      // diff = val - prev
        0x20, 1, 0x20, 8, 0x3a, 0x00, 0x00, // store8(dst, val)
        // totalLt += (val < thresh)
        0x20, 11, 0x20, 8, 0x20, 3, 0x49, 0xad, 0x7c, 0x21, 11,
        // totalSad += abs(diff)
        0x20, 9,
        0x41, 0, 0x20, 9, 0x6b,
        0x20, 9, 0x41, 0, 0x4e,
        0x1b,
        0xad, 0x20, 10, 0x7c, 0x21, 10,
        0x20, 0, 0x41, 1, 0x6a, 0x21, 0,
        0x20, 1, 0x41, 1, 0x6a, 0x21, 1,
        0x0c, 0,
      0x0b,
    0x0b,
    // store totalLt at outCountPtr, return totalSad
    0x20, 4, 0x20, 11, 0x37, 0x00, 0x00,
    0x20, 10,
    0x0b,
  ];

  const codeSec = section(10, [
    5,
    ...leb(countLtBody.length), ...countLtBody,
    ...leb(sadBody.length), ...sadBody,
    ...leb(countLtAndCopyBody.length), ...countLtAndCopyBody,
    ...leb(sadAndCopyBody.length), ...sadAndCopyBody,
    ...leb(countLtSadAndCopyBody.length), ...countLtSadAndCopyBody,
  ]);
  return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...typeSec, ...importSec, ...funcSec, ...exportSec, ...codeSec]);
}

let cachedModule;
function getWasmModule() {
  if (cachedModule !== undefined) return cachedModule;
  try {
    cachedModule = new WebAssembly.Module(buildPlaneOpsWasm());
  } catch {
    cachedModule = null;
  }
  return cachedModule;
}

function scalarCountLt(buf, offset, len, threshold) {
  let count = 0;
  for (let i = offset, end = offset + len; i < end; i++) {
    if (buf[i] < threshold) count++;
  }
  return count;
}

function scalarSad(bufA, offsetA, bufB, offsetB, len) {
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const d = bufA[offsetA + i] - bufB[offsetB + i];
    sum += d < 0 ? -d : d;
  }
  return sum;
}

/**
 * 为单次流式视频量测分配一对交替复用的帧缓冲槽（位于独立 WASM 线性内存中，并发安全、零逐帧 GC）。
 * 返回 { slots: [Uint8Array, Uint8Array], countLt(slotIdx, offset, len, threshold), sad(slotA, slotB, offset, len), simd }。
 */
export function createPlaneWorkspace(frameBytes) {
  const aligned = (frameBytes + 15) & ~15;
  const mod = getWasmModule();
  if (mod) {
    const totalBytes = aligned * 2;
    const pages = Math.max(1, Math.ceil(totalBytes / 65536));
    const mem = new WebAssembly.Memory({ initial: pages });
    const inst = new WebAssembly.Instance(mod, { env: { mem } });
    const { countLt, sad } = inst.exports;
    const base = [0, aligned];
    const slots = [
      new Uint8Array(mem.buffer, base[0], frameBytes),
      new Uint8Array(mem.buffer, base[1], frameBytes),
    ];
    return {
      simd: true,
      slots,
      countLt: (slotIdx, offset, len, threshold) => Number(countLt(base[slotIdx] + offset, len, threshold)),
      sad: (slotA, slotB, offset, len) => Number(sad(base[slotA] + offset, base[slotB] + offset, len)),
    };
  }
  const slots = [new Uint8Array(frameBytes), new Uint8Array(frameBytes)];
  return {
    simd: false,
    slots,
    countLt: (slotIdx, offset, len, threshold) => scalarCountLt(slots[slotIdx], offset, len, threshold),
    sad: (slotA, slotB, offset, len) => scalarSad(slots[slotA], offset, slots[slotB], offset, len),
  };
}

/**
 * 单遍流式融合处理器（仅分配 1 份前帧缓冲 + 64 KiB L1 暂存区）：
 * 随管道块到达即时把当前帧片段与前帧原位比对并覆写前帧，避免整帧二次拷贝与双缓冲 L2/L3 缓存抖动。
 */
export function createStreamingPlaneProcessor(frameBytes, scratchBytes = 65536) {
  const scratchCap = Math.max(4096, (scratchBytes + 15) & ~15);
  const mod = getWasmModule();
  if (mod) {
    const scratchBase = 16;
    const prevBase = scratchBase + scratchCap;
    const totalBytes = prevBase + ((frameBytes + 15) & ~15);
    const pages = Math.max(1, Math.ceil(totalBytes / 65536));
    const mem = new WebAssembly.Memory({ initial: pages });
    const inst = new WebAssembly.Instance(mod, { env: { mem } });
    const { countLtAndCopy, sadAndCopy, countLtSadAndCopy } = inst.exports;
    const outU64 = new BigUint64Array(mem.buffer, 0, 2);
    const scratch = new Uint8Array(mem.buffer, scratchBase, scratchCap);
    const prev = new Uint8Array(mem.buffer, prevBase, frameBytes);
    const pair = { count: 0, sad: 0 };

    return {
      simd: true,
      copyOnly(chunk, pos, dstOffset, len) {
        prev.set(chunk.subarray(pos, pos + len), dstOffset);
      },
      countLtAndCopy(chunk, pos, dstOffset, len, threshold) {
        let total = 0;
        let rem = len;
        let src = pos;
        let dst = dstOffset;
        while (rem > 0) {
          const n = rem < scratchCap ? rem : scratchCap;
          scratch.set(chunk.subarray(src, src + n), 0);
          total += Number(countLtAndCopy(scratchBase, prevBase + dst, n, threshold));
          src += n;
          dst += n;
          rem -= n;
        }
        return total;
      },
      sadAndCopy(chunk, pos, dstOffset, len) {
        let total = 0;
        let rem = len;
        let src = pos;
        let dst = dstOffset;
        while (rem > 0) {
          const n = rem < scratchCap ? rem : scratchCap;
          scratch.set(chunk.subarray(src, src + n), 0);
          total += Number(sadAndCopy(scratchBase, prevBase + dst, n));
          src += n;
          dst += n;
          rem -= n;
        }
        return total;
      },
      countLtSadAndCopy(chunk, pos, dstOffset, len, threshold) {
        let totalSad = 0;
        let totalLt = 0;
        let rem = len;
        let src = pos;
        let dst = dstOffset;
        while (rem > 0) {
          const n = rem < scratchCap ? rem : scratchCap;
          scratch.set(chunk.subarray(src, src + n), 0);
          totalSad += Number(countLtSadAndCopy(scratchBase, prevBase + dst, n, threshold, 0));
          totalLt += Number(outU64[0]);
          src += n;
          dst += n;
          rem -= n;
        }
        pair.count = totalLt;
        pair.sad = totalSad;
        return pair;
      },
    };
  }

  const prev = new Uint8Array(frameBytes);
  const pair = { count: 0, sad: 0 };
  return {
    simd: false,
    copyOnly(chunk, pos, dstOffset, len) {
      prev.set(chunk.subarray(pos, pos + len), dstOffset);
    },
    countLtAndCopy(chunk, pos, dstOffset, len, threshold) {
      let count = 0;
      for (let i = 0; i < len; i++) {
        const v = chunk[pos + i];
        prev[dstOffset + i] = v;
        if (v < threshold) count++;
      }
      return count;
    },
    sadAndCopy(chunk, pos, dstOffset, len) {
      let sum = 0;
      for (let i = 0; i < len; i++) {
        const v = chunk[pos + i];
        const d = v - prev[dstOffset + i];
        prev[dstOffset + i] = v;
        sum += d < 0 ? -d : d;
      }
      return sum;
    },
    countLtSadAndCopy(chunk, pos, dstOffset, len, threshold) {
      let count = 0;
      let sum = 0;
      for (let i = 0; i < len; i++) {
        const v = chunk[pos + i];
        const d = v - prev[dstOffset + i];
        prev[dstOffset + i] = v;
        if (v < threshold) count++;
        sum += d < 0 ? -d : d;
      }
      pair.count = count;
      pair.sad = sum;
      return pair;
    },
  };
}

const F64_BUF = new ArrayBuffer(8);
const F64_VIEW = new DataView(F64_BUF);

/**
 * 按 IEEE-754 二进制双精度真值复现 C `printf("%g")`（6 位有效数字、向偶数舍入），
 * 与 FFmpeg `signalstats`（YDIF / UDIF / VDIF）读回数值逐位一致。
 */
export function roundSignalStats6(value) {
  if (!Number.isFinite(value) || value === 0) return value === 0 ? 0 : value;
  const neg = value < 0;
  const ax = neg ? -value : value;
  F64_VIEW.setFloat64(0, ax, false);
  const bits = F64_VIEW.getBigUint64(0, false);
  const rawExp = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & ((1n << 52n) - 1n);
  const m = rawExp === 0 ? frac : ((1n << 52n) | frac);
  const e2 = rawExp === 0 ? -1074 : (rawExp - 1075);
  const num = e2 >= 0 ? (m << BigInt(e2)) : m;
  const den = e2 >= 0 ? 1n : (1n << BigInt(-e2));
  let k = Math.floor(Math.log10(ax));
  let s = 5 - k;
  let scaledNum = s >= 0 ? num * (10n ** BigInt(s)) : num;
  let scaledDen = s >= 0 ? den : den * (10n ** BigInt(-s));
  while (scaledNum >= scaledDen * 1000000n) {
    k += 1;
    s = 5 - k;
    scaledNum = s >= 0 ? num * (10n ** BigInt(s)) : num;
    scaledDen = s >= 0 ? den : den * (10n ** BigInt(-s));
  }
  while (scaledNum < scaledDen * 100000n) {
    k -= 1;
    s = 5 - k;
    scaledNum = s >= 0 ? num * (10n ** BigInt(s)) : num;
    scaledDen = s >= 0 ? den : den * (10n ** BigInt(-s));
  }
  let q = scaledNum / scaledDen;
  const twiceR = (scaledNum % scaledDen) << 1n;
  if (twiceR > scaledDen || (twiceR === scaledDen && (q & 1n) === 1n)) {
    q += 1n;
    if (q === 1000000n) {
      q = 100000n;
      k += 1;
    }
  }
  return Number(`${neg ? '-' : ''}${q}e${k - 5}`);
}
