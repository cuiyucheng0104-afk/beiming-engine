import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { atomicWrite } from '../../engine/production/io.js';

// 打桩是进程级的，本文件只放这一条用例。
test('磁盘每次只写一半时，原子写仍写完全部字节', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'io-short-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.json');
  fs.writeFileSync(file, '旧内容');
  const real = fs.writeSync;
  const stub = mock.method(fs, 'writeSync', (fd, data, offset = 0) => {
    const bytes = typeof data === 'string' ? Buffer.from(data) : data;
    return real(fd, bytes, offset, Math.ceil((bytes.length - offset) / 2));
  });
  syncBuiltinESMExports();
  const text = '新内容，'.repeat(50) + '完';
  try {
    atomicWrite(file, text);
  } finally {
    stub.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  assert.deepEqual(fs.readdirSync(dir), ['a.json']);
  assert.ok(stub.mock.callCount() > 1);
});
