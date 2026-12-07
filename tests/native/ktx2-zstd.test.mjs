import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as zlib from 'node:zlib';
import { ZSTDDecoder } from 'three/examples/jsm/libs/zstddec.module.js';
import { zstdCompress } from '../../engine/native/bridge/zstd.mjs';

function lcg(n, seed) {
  const out = new Uint8Array(n);
  let s = seed >>> 0;
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = s >>> 24;
  }
  return out;
}

function shaped() {
  const out = new Uint8Array(300000);
  const pal = lcg(512, 7);
  for (let i = 0; i < out.length; i++) {
    const k = i >> 4;
    out[i] = pal[(((k * k) >> 5) % 32) * 16 + (i & 15)];
  }
  return out;
}

function words(n) {
  const out = new Uint8Array(n);
  let s = 12345;
  for (let i = 0; i < n; i += 4) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const w = s >>> 28;
    for (let j = 0; j < 4; j++) out[i + j] = w * 16 + j;
  }
  return out;
}

const zeros = new Uint8Array(300000);
const noise = lcg(200000, 1);
const texture = shaped();
const abc = new TextEncoder().encode('abcabcabcabcabcabc');
const vectors = [
  ['空', new Uint8Array(0), 13, 'cb8bff20248ee9af9a64e7478ff6d0d7c3fb54bb3a4996b1562535c521113893'],
  ['单字节', Uint8Array.of(42), 14, 'ef5e8ab0c0636af0f4a33c310b2a462ee1d31ea95df2b5991bea8d0a38117c7b'],
  ['zeros', zeros, 22, 'b40de473a0d910ce20e78f0dc24c424ecf4a66b17f2b406a9a55ee56b1b95783'],
  ['noise', noise, 200016, '8895954beb60d503d70fd5a512c04ed84e751046d16d4d08333253aa4d09cbc7'],
  ['shaped', texture, 46545, 'c5eddae6d23928df57321fd8ec0a78e21dfaad1077b342ee0eeb9222631ff638'],
  ['words', words(131072), 67734, 'dd5bf1f9fdc58b55bfe56acb0579f3bf6c40c977b2605df7e0b0a64e4ea080e6'],
  ['abc', abc, 22, '1665237da283053338c2112432d6f6e584e0368f40e20483b3f6c29e38363c30'],
];
const roundTrips = [
  ...vectors.map(([name, bytes]) => [name, bytes]),
  ['整块', texture.subarray(0, 131072)],
  ['整块加一字节', texture.subarray(0, 131073)],
];

test('Zstd：帧头与空输入', () => {
  assert.equal(Buffer.from(zstdCompress(new Uint8Array(0))).toString('hex'), '28b52ffd803800000000010000');
  for (const [name, bytes] of roundTrips) {
    const frame = Buffer.from(zstdCompress(bytes));
    assert.equal(frame.toString('hex', 0, 6), '28b52ffd8038', name);
    assert.equal(frame.readUInt32LE(6), bytes.length, name);
  }
});

test('Zstd：逐字节还原', async () => {
  const z = new ZSTDDecoder();
  await z.init();
  for (const [name, bytes] of roundTrips) {
    assert.deepEqual(z.decode(zstdCompress(bytes), bytes.length), bytes, name);
  }
});

test('Zstd：Node 内置解压', {
  skip: typeof zlib.zstdDecompressSync !== 'function' && '这个 Node 版本没有内置 Zstd 解压（22.15 起才有）',
}, () => {
  for (const [name, bytes] of roundTrips) {
    assert.ok(zlib.zstdDecompressSync(zstdCompress(bytes)).equals(bytes), name);
  }
});

test('Zstd：确定', () => {
  for (const [name, bytes, length, digest] of vectors) {
    const frame = zstdCompress(bytes);
    assert.deepEqual(zstdCompress(bytes), frame, name);
    assert.equal(frame.length, length, name);
    assert.equal(createHash('sha256').update(frame).digest('hex'), digest, name);
  }
  assert.equal(Buffer.from(zstdCompress(Buffer.from(abc))).toString('hex'), '28b52ffd8038120000004d0000186162630100766e08');
});

test('Zstd：块类型', () => {
  assert.deepEqual(zstdCompress(zeros).subarray(10, 14), Uint8Array.of(2, 0, 16, 0));
  const raw = zstdCompress(noise);
  assert.equal((raw[10] >> 1) & 3, 0);
  assert.equal(raw.length, 200000 + 10 + 2 * 3);
  assert.equal((zstdCompress(texture)[10] >> 1) & 3, 2);
});

test('Zstd：压缩比', () => {
  assert.ok(texture.length / zstdCompress(texture).length > 3);
});

test('Zstd：报错', () => {
  for (const value of [[1, 2, 3], 'ab', new Uint8ClampedArray(2), Object.create(Uint8Array.prototype)]) {
    assert.throws(() => zstdCompress(value), { name: 'TypeError', message: 'Zstandard 压缩需要字节数组（Uint8Array）' });
  }
});

test('Zstd：序列数跨越两处头长边界', async () => {
  const z = new ZSTDDecoder();
  await z.init();
  // 同一词的后继在正序和逆序间交替，初始四个词之后，每次恰好匹配四字节。
  const order = [0, 1, 2, 3, 0, 3, 2, 1];
  for (const [count, header] of [[127, [127]], [128, [128, 128]], [32511, [254, 255]], [32512, [255, 0, 0]]]) {
    const bytes = Uint8Array.from({ length: (count + 4) * 4 }, (_, i) => order[(i >> 2) & 7] * 4 + (i & 3));
    const frame = zstdCompress(bytes);
    const at = 10 + 3 + 1 + 16;
    assert.deepEqual(frame.subarray(at, at + header.length), Uint8Array.from(header));
    assert.deepEqual(z.decode(frame, bytes.length), bytes);
  }
});

test('Zstd：长字面量与重叠匹配', async () => {
  const z = new ZSTDDecoder();
  await z.init();
  for (const length of [31, 32, 4095, 4096, 65536]) {
    const bytes = new Uint8Array(131072);
    const prefix = lcg(length, 7);
    // 让重复字节从前缀最后一位开始，首次匹配的位置恰好等于前缀长度。
    prefix[length - 1] = prefix[length - 2] ^ 255;
    bytes.fill(prefix[length - 1]);
    bytes.set(prefix);
    const frame = zstdCompress(bytes);
    assert.equal((frame[10] >> 1) & 3, 2);
    if (length < 32) assert.equal(frame[13], length << 3);
    else assert.equal(frame[13] & 15, length < 4096 ? 4 : 12);
    assert.deepEqual(z.decode(frame, bytes.length), bytes);
  }
});
