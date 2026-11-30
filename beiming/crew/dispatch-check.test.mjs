import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkDispatch } from './dispatch-check.mjs';

const impl = (id, extra = {}) => ({ id, role: 'implementer', contextTokens: 20000, tokenCap: 300000, ...extra });
const cliScript = fileURLToPath(new URL('./dispatch-check.mjs', import.meta.url));

test('上限之内的派工单可以发', () => {
  const plan = [
    ...Array.from({ length: 8 }, (_, i) => impl(`w${i}`)),
    { id: 'r1', role: 'reviewer', contextTokens: 20000, tokenCap: 150000 },
  ];
  assert.deepEqual(checkDispatch(plan), []);
});

test('第 9 个写者拒发', () => {
  const plan = Array.from({ length: 9 }, (_, i) => impl(`w${i}`));
  const problems = checkDispatch(plan);
  assert.equal(problems.filter((p) => p.includes('引擎仓库同时写代码的工作包 9 个')).length, 1);
});

test('上下文超上限、用量超上限、没有的角色、核心线第 3 个写者，各报一条', () => {
  const problems = checkDispatch([
    impl('a', { contextTokens: 30001 }),
    impl('b', { tokenCap: 400001 }),
    { id: 'c', role: 'wizard', contextTokens: 1, tokenCap: 1 },
    impl('d', { line: 'core' }), impl('e', { line: 'core' }), impl('f', { line: 'core' }),
  ]);
  assert.equal(problems.filter((p) => p.includes('起始上下文 30001')).length, 1);
  assert.equal(problems.filter((p) => p.includes('用量上限 400001')).length, 1);
  assert.equal(problems.filter((p) => p.includes('没有这个角色 wizard')).length, 1);
  assert.equal(problems.filter((p) => p.includes('核心线写者 3 个')).length, 1);
});

test('原型链属性名作为角色时拒发且不绕过并发计数', () => {
  for (const role of ['toString', 'constructor', 'valueOf', '__proto__', 'hasOwnProperty']) {
    const problems = checkDispatch([impl('p1', { role })]);
    assert.equal(problems.filter((p) => p.includes(`没有这个角色 ${role}`)).length, 1, role);
  }
  const customConfig = {
    limits: { engineWriters: 8, coreWriters: 2, labWriters: 2, cleanupPullRequests: 2, total: 12 },
    roles: {
      toString: { contextCap: 30000, tokenCap: 400000, concurrency: 1, countsAsWriter: false },
    },
  };
  const problems = checkDispatch([
    impl('a', { role: 'toString' }),
    impl('b', { role: 'toString' }),
  ], customConfig);
  assert.equal(problems.filter((p) => p.includes('toString 同时 2 个，超过上限 1')).length, 1);
});

test('零值、负数和非有限配额一律拒发', () => {
  for (const tokenCap of [-100, 0, Number.NaN, Number.POSITIVE_INFINITY]) {
    const problems = checkDispatch([impl('a', { tokenCap })]);
    assert.ok(problems.length > 0, `tokenCap=${tokenCap}`);
  }
  for (const contextTokens of [-1, 0, Number.NaN, Number.NEGATIVE_INFINITY]) {
    const problems = checkDispatch([impl('a', { contextTokens })]);
    assert.ok(problems.length > 0, `contextTokens=${contextTokens}`);
  }
  assert.deepEqual(checkDispatch([{ id: 'i1', role: 'integrator', contextTokens: 10000 }]), []);
  for (const tokenCap of [-1, 0, Number.NaN]) {
    const problems = checkDispatch([{ id: 'i1', role: 'integrator', contextTokens: 10000, tokenCap }]);
    assert.ok(problems.length > 0, `integrator tokenCap=${tokenCap}`);
  }
});

test('命令行读入非数组或含空项派工单时以退出码 1 拒发而不崩溃', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dispatch-check-'));
  try {
    for (const [name, payload] of [['obj.json', '{}'], ['null-item.json', '[null]']]) {
      const file = join(dir, name);
      writeFileSync(file, payload, 'utf8');
      const run = spawnSync(process.execPath, [cliScript, file], { encoding: 'utf8' });
      assert.equal(run.status, 1, `${name}: stderr=${run.stderr}`);
      assert.equal(run.stderr, '', name);
      assert.match(run.stdout, /拒发：/);
    }
    const okFile = join(dir, 'ok.json');
    writeFileSync(okFile, JSON.stringify([impl('w1')]), 'utf8');
    const okRun = spawnSync(process.execPath, [cliScript, okFile], { encoding: 'utf8' });
    assert.equal(okRun.status, 0, okRun.stderr);
    assert.match(okRun.stdout, /可以发：1 个会话，用量上限合计 300000 token/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
