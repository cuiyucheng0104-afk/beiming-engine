// 北冥测试助手 · adversarial-fixtures.mjs 单元测试（相对路径与 cwd 切换下 escapeSymlink 回归）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { escapeSymlink } from '../helpers/adversarial-fixtures.mjs';

test('escapeSymlink: 传入相对路径与切换 cwd 时指向真实已存在的外部目录而非悬空链接', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-adv-fx-')));
  const base = path.join(root, 'base'), outside = path.join(root, 'outside');
  fs.mkdirSync(base, { recursive: true }); fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'probe.txt'), 'ok');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const prevCwd = process.cwd();
  let handle;
  try {
    process.chdir(root);
    handle = escapeSymlink('base', 'outside');
    assert.equal(handle.target, path.resolve('outside'));
    assert.equal(fs.existsSync(handle.path) && fs.statSync(handle.path).isDirectory(), true);
    assert.equal(fs.realpathSync(handle.path), outside);
    assert.equal(fs.readFileSync(path.join(handle.path, 'probe.txt'), 'utf8'), 'ok');
  } finally { process.chdir(prevCwd); handle?.cleanup(); }
  assert.throws(() => fs.lstatSync(path.join(base, 'escape-link')), { code: 'ENOENT' });
});
