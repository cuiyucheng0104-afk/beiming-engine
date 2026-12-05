// 北冥测试助手 · adversarial-fixtures.mjs 全量 8/8 对抗夹具单元测试（零墙钟断言、自清理）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import test from 'node:test';
import {
  danglingSymlink, escapeSymlink, nonStringTypeMutations, reentrantPayload,
  traversalPayloads, truncatedOrCorruptNdjson, unicodeConfusables, winExtendedPrefixes,
} from '../helpers/adversarial-fixtures.mjs';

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

test('danglingSymlink: 相对路径入参解析为绝对目录，readlinkSync 与 handle.target 严格一致且自清理', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-adv-dangling-')));
  const base = path.join(root, 'base');
  fs.mkdirSync(base, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const prevCwd = process.cwd();
  let handle;
  try {
    process.chdir(root);
    handle = danglingSymlink('base');
    assert.equal(path.isAbsolute(handle.path) && path.isAbsolute(handle.target), true);
    assert.equal(path.dirname(handle.target), path.resolve('base'));
    assert.equal(fs.readlinkSync(handle.path), handle.target);
    assert.equal(fs.lstatSync(handle.path).isSymbolicLink(), true);
    assert.equal(fs.existsSync(handle.path), false);
  } finally { process.chdir(prevCwd); handle?.cleanup(); }
  assert.throws(() => fs.lstatSync(path.join(base, 'dangling-link')), { code: 'ENOENT' });
});

test('traversalPayloads / winExtendedPrefixes / nonStringTypeMutations: 覆盖全部穿越、前缀与类型变异向量', () => {
  const payloads = traversalPayloads();
  assert.equal(Object.isFrozen(payloads), true);
  assert.equal(payloads.includes('../escape.txt') && payloads.includes('..\\escape.txt'), true);
  assert.equal(payloads.some((p) => p.includes('\0')), true);
  assert.equal(payloads.includes('safe\\link'), true);

  const prefixes = winExtendedPrefixes('audio/clip.wav');
  assert.equal(Object.isFrozen(prefixes), true);
  assert.deepEqual(prefixes.map((c) => c.kind), ['drive', 'unc', 'unc-lower', 'volume', 'bare-drive']);
  assert.equal(prefixes.every((c) => Object.isFrozen(c) && typeof c.input === 'string' && typeof c.expected === 'string'), true);
  assert.equal(prefixes[0].expected, `${'C:'}\\audio\\clip.wav`);
  assert.equal(prefixes[1].expected, '\\\\server\\share\\audio\\clip.wav');

  const muts = nonStringTypeMutations();
  assert.equal(muts.includes(null) && muts.includes(undefined) && muts.includes('') && muts.includes('   '), true);
  assert.equal(muts.some((v) => typeof v === 'number') && muts.some((v) => typeof v === 'boolean') && muts.some((v) => Array.isArray(v)), true);
});

test('reentrantPayload / truncatedOrCorruptNdjson / unicodeConfusables: 重入钩子、损坏 NDJSON 与混淆字符全覆盖', () => {
  const events = [];
  const payload = reentrantPayload((evt) => events.push(evt));
  assert.equal(payload.value, 'reentrant-1');
  assert.deepEqual(JSON.parse(JSON.stringify(payload)), { ok: true, calls: 2 });
  assert.deepEqual(events, [{ phase: 'getter', calls: 1 }, { phase: 'toJSON', calls: 2 }]);

  const ndjsonSamples = truncatedOrCorruptNdjson();
  assert.equal(Object.isFrozen(ndjsonSamples) && ndjsonSamples.length >= 5, true);
  for (const sample of ndjsonSamples) {
    const lines = sample.split('\n').filter((ln) => ln.trim());
    const hasCorrupt = lines.some((ln) => {
      try { JSON.parse(ln); return false; } catch { return true; }
    });
    assert.equal(hasCorrupt, true, `样本应含损坏 JSON 行：${sample}`);
  }

  const conf = unicodeConfusables();
  assert.equal(Object.isFrozen(conf), true);
  assert.equal(conf.some((s) => s.includes('\u200B')), true);
  assert.equal(conf.some((s) => s.includes('\uFEFF')), true);
  assert.equal(conf.some((s) => s.includes('\uFF0F')), true);
});
