// tools/lib/glb.mjs：GLB 容器读写。用例摘自已删的 tests/native/quantize-bake-usdz.test.mjs 里拆装容器的部分。
//   node --test tests/paint/glb.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { packGlb, parseGlb } from '../../tools/lib/glb.mjs';

const scene = { asset: { version: '2.0' }, meshes: [{ primitives: [] }] };

test('拆装往返：字节切片读出的 bin 是原缓冲的视图，JSON 补空格、BIN 补零对齐到 4 字节', () => {
  const bin = Uint8Array.from([99, 0, 128, 127, 0]);
  const file = packGlb(scene, bin);
  assert.equal(file.length % 4, 0);
  assert.equal(file.toString('ascii', 0, 4), 'glTF');
  const padded = Uint8Array.from([77, ...file, 88]);
  const { json, bin: view } = parseGlb(padded.subarray(1, -1));
  assert.deepEqual(json, scene);
  assert.equal(view.buffer, padded.buffer);
  assert.deepEqual([...view], [99, 0, 128, 127, 0, 0, 0, 0]);
  assert.deepEqual(parseGlb(packGlb(scene, new Uint8Array(0))), { json: scene, bin: Buffer.alloc(0) });
});

test('拒绝不是字节、坏头、坏分块与越界的文件', () => {
  assert.throws(() => parseGlb('nope'), TypeError);
  for (const b of [Buffer.from('nope'), Buffer.alloc(0)]) assert.throws(() => parseGlb(b), /不是合法的 glTF 2 二进制文件/);
  const bytes = packGlb(scene, Uint8Array.from([1, 2, 3, 4]));
  for (const [offset, value, message] of [[4, 1, /不是合法/], [8, 0, /不是合法/], [12, bytes.length, /第一块不是 JSON/],
    [16, 0, /第一块不是 JSON/], [20 + bytes.readUInt32LE(12), 0, /第二块不是 BIN/]]) {
    const bad = Buffer.from(bytes);
    bad.writeUInt32LE(value, offset);
    assert.throws(() => parseGlb(bad), message);
  }
  const broken = Buffer.from(packGlb(scene, new Uint8Array(0)));
  broken.write('}', 20);
  assert.throws(() => parseGlb(broken), /JSON 分块不是合法的 JSON/);
  const partial = Buffer.concat([packGlb({}, new Uint8Array(0)), Buffer.alloc(5)]);
  partial.writeUInt32LE(partial.length, 8);
  assert.throws(() => parseGlb(partial), /分块头越界/);
});
