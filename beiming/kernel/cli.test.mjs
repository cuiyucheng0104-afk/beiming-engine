import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CliError, EXIT, defineCommand, exitCodeFor, runCli } from './cli.mjs';

const ERRORS = JSON.parse(readFileSync(new URL('./contracts/errors/errors.json', import.meta.url), 'utf8'));

function sink() {
  const chunks = [];
  return { write(s) { chunks.push(String(s)); return true; }, text() { return chunks.join(''); } };
}

function makeForeignCliError(code, message, { hint = null, exitCode = 2 } = {}) {
  class ForeignCliError extends Error {
    constructor() {
      super(message);
      this.name = 'CliError';
      this.code = code;
      this.hint = hint;
      this.exitCode = exitCode;
    }
    toJSON() { return { code: this.code, message: this.message, hint: this.hint }; }
  }
  Object.defineProperty(ForeignCliError, 'name', { value: 'CliError' });
  return new ForeignCliError();
}

test('exitCodeFor 从 contracts/errors/errors.json 派生前缀退出码并精确匹配信号码', () => {
  for (const { prefix, exitCode } of ERRORS.prefixes) {
    assert.equal(exitCodeFor(`${prefix}sample`), exitCode, `${prefix}sample`);
    assert.equal(new CliError(`${prefix}sample`, 'm').exitCode, exitCode, `CliError(${prefix}sample)`);
  }
  for (const { code } of ERRORS.codes) {
    const want = ERRORS.prefixes.find((p) => code.startsWith(p.prefix)).exitCode;
    assert.equal(exitCodeFor(code), want, code);
  }
  assert.equal(exitCodeFor('auth.base-readonly'), 4);
  assert.equal(exitCodeFor('timeout.budget'), 124);
  assert.equal(exitCodeFor('timeoutfoo'), 1);
  assert.equal(exitCodeFor('timeout'), 1);
  assert.equal(exitCodeFor('signal.sigint'), EXIT.SIGINT);
  assert.equal(exitCodeFor('signal.sigterm'), EXIT.SIGTERM);
  assert.equal(exitCodeFor('signal.sigintfoo'), EXIT.FAILURE);
  assert.equal(exitCodeFor('unknown'), EXIT.FAILURE);
  assert.equal(new CliError('auth.base-readonly', '无权写入').exitCode, 4);
  assert.equal(new CliError('timeoutfoo', '非超时').exitCode, 1);
});

test('CliError 跨副本识别与 runCli 承接 auth. / 外部 CliError', async () => {
  const foreign = makeForeignCliError('usage.bad-value', '参数不对', { hint: null, exitCode: 2 });
  assert.equal(foreign instanceof CliError, true, '独立副本 CliError 应被 instanceof CliError 识别');
  assert.equal(new Error('plain') instanceof CliError, false);
  assert.equal(Object.assign(new Error('u'), { exitCode: 2 }) instanceof CliError, false);

  const cmdForeign = defineCommand({
    name: 'foreign-demo',
    summary: '演示',
    run: async () => { throw foreign; },
  });
  const out1 = sink(), err1 = sink();
  const code1 = await runCli(cmdForeign, ['--json'], { stdout: out1, stderr: err1, signals: false, setExitCode: false, env: {} });
  assert.equal(code1, 2);
  const env1 = JSON.parse(out1.text());
  assert.equal(env1.error.code, 'usage.bad-value');
  assert.equal(env1.exitCode, 2);

  const cmdAuth = defineCommand({
    name: 'auth-demo',
    summary: '演示',
    run: async () => ({ error: { code: 'auth.base-readonly', message: '无权写入' } }),
  });
  const out2 = sink(), err2 = sink();
  const code2 = await runCli(cmdAuth, ['--json'], { stdout: out2, stderr: err2, signals: false, setExitCode: false, env: {} });
  assert.equal(code2, 4);
  assert.equal(JSON.parse(out2.text()).exitCode, 4);
});
