// 大规模实例化场景包生成器（manyparts.mjs）的测试：完整规模只算计划、不写文件；写出来的只是缩小的包，放在系统临时目录里。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { checks } from '../../../kernel/contracts/scene-pack/check.mjs';
import { FULL, plan, writeManyParts } from './manyparts.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-manyparts-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

test('完整规模的计划正好是登记的规模', () => {
  const p = plan();
  const sum = (f) => p.reduce((a, m) => a + f(m), 0);
  assert.equal(p.length, FULL.meshes);
  assert.equal(sum((m) => m.tris), FULL.unique);
  assert.equal(sum((m) => m.tris * m.uses), FULL.instanced);
  assert.equal(sum((m) => m.uses), FULL.rows);
  assert.equal(sum((m) => m.mirrors), FULL.mirrored);
  assert.ok(p.every((m) => m.mirrors < m.uses), '镜像件都有原件');
});

test('缩小的包：清单过契约的判定，几何文件里每个网格的三角形数与清单一致，镜像行的矩阵行列式为负', () => {
  const dir = path.join(TMP, 'small');
  const r = writeManyParts(dir, { scale: 0.001 });
  assert.deepEqual([r.meshes, r.rows, r.mirrored], [FULL.meshes, FULL.rows, FULL.mirrored]);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'pack.json'), 'utf8'));
  const failed = Object.entries(checks).map(([k, fn]) => [k, fn(manifest)]).filter(([, v]) => v.length);
  assert.deepEqual(failed, []);
  // GLB：12 字节文件头，接 JSON 块
  const glb = fs.readFileSync(path.join(dir, 'geometry.glb'));
  const doc = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
  doc.meshes.forEach((m, k) => {
    assert.equal(m.name, manifest.geometry.meshes[k].name);
    assert.equal(doc.accessors[m.primitives[0].indices].count / 3, manifest.geometry.meshes[k].tris);
  });
  // 读出来的 Buffer 可能是一块共用内存里的一段（byteOffset 不是 0），只取它自己那一段
  const typed = (file, T) => { const b = fs.readFileSync(path.join(dir, file)); return new T(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
  const rows = typed('instances.u32', Uint32Array);
  const mats = typed('frames/instances.f32', Float32Array);
  const det = (m) => m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
  for (let i = 0; i < r.rows; i++) assert.equal(det(mats.subarray(16 * i, 16 * i + 16)) < 0, rows[4 * i + 3] === 1, `第 ${i} 行`);
  assert.equal(r.unique, manifest.geometry.meshes.reduce((a, m) => a + m.tris, 0));
});

test('输出目录不空就不写，里面原有的文件原样留着', () => {
  const dir = path.join(TMP, 'busy');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'x');
  assert.throws(() => writeManyParts(dir, { scale: 0.001 }), /不是空目录/);
  assert.deepEqual(fs.readdirSync(dir), ['keep.txt']);
  assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'x');
});
