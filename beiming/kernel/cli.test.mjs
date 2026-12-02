import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { CliError, EXIT, OUTPUTS_MANIFEST_ENV, defineCommand, exitCodeFor, runCli } from './cli.mjs';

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

test('runCli 在文本模式、--json 模式与错误路径均原子写出 BEIMING_OUTPUTS_MANIFEST 且不留 .tmp 残渣', async () => {
  assert.equal(OUTPUTS_MANIFEST_ENV, 'BEIMING_OUTPUTS_MANIFEST');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beiming-kernel-cli-'));
  try {
    const cmd = defineCommand({
      name: 'manifest-demo',
      summary: '产物清单测试',
      options: { fail: { type: 'boolean', describe: '触发错误退出' } },
      run: async (ctx) => {
        if (ctx.opts.fail) throw new CliError('contract.mismatch', '结果不符', { hint: '检查基线' });
        ctx.out('plain ok');
        return {
          outputs: [{ path: 'beiming/sources/core/chassis/regress-baseline/gpu.json', sha256: 'abc123', kind: 'baseline' }],
          runJson: 'out/run.json',
          data: { ok: true },
        };
      },
    });

    // 1. 普通文本模式（不带 --json）
    const plainManifest = path.join(dir, 'nested', 'plain.json');
    const out1 = sink(), err1 = sink();
    const code1 = await runCli(cmd, [], {
      stdout: out1,
      stderr: err1,
      signals: false,
      setExitCode: false,
      env: { [OUTPUTS_MANIFEST_ENV]: plainManifest },
    });
    assert.equal(code1, 0);
    assert.equal(out1.text(), 'plain ok\n');
    assert.deepEqual(JSON.parse(readFileSync(plainManifest, 'utf8')), {
      schemaVersion: 1,
      command: 'manifest-demo',
      exitCode: 0,
      ok: true,
      outputs: [{ path: 'beiming/sources/core/chassis/regress-baseline/gpu.json', sha256: 'abc123', kind: 'baseline' }],
      runJson: 'out/run.json',
    });
    assert.deepEqual(readdirSync(path.dirname(plainManifest)), ['plain.json']);

    // 2. --json 模式
    const jsonManifest = path.join(dir, 'json.json');
    const out2 = sink(), err2 = sink();
    const code2 = await runCli(cmd, ['--json'], {
      stdout: out2,
      stderr: err2,
      signals: false,
      setExitCode: false,
      env: { [OUTPUTS_MANIFEST_ENV]: jsonManifest },
    });
    assert.equal(code2, 0);
    const envelope2 = JSON.parse(out2.text());
    assert.equal(envelope2.ok, true);
    assert.deepEqual(JSON.parse(readFileSync(jsonManifest, 'utf8')), {
      schemaVersion: 1,
      command: 'manifest-demo',
      exitCode: 0,
      ok: true,
      outputs: [{ path: 'beiming/sources/core/chassis/regress-baseline/gpu.json', sha256: 'abc123', kind: 'baseline' }],
      runJson: 'out/run.json',
    });

    // 3. 错误退出路径（CliError）
    const errManifest = path.join(dir, 'error.json');
    const out3 = sink(), err3 = sink();
    const code3 = await runCli(cmd, ['--fail'], {
      stdout: out3,
      stderr: err3,
      signals: false,
      setExitCode: false,
      env: { [OUTPUTS_MANIFEST_ENV]: errManifest },
    });
    assert.equal(code3, 4);
    assert.equal(out3.text(), '');
    assert.deepEqual(JSON.parse(readFileSync(errManifest, 'utf8')), {
      schemaVersion: 1,
      command: 'manifest-demo',
      exitCode: 4,
      ok: false,
      outputs: [],
      runJson: null,
    });

    // 4. 用法错误退出路径
    const usageManifest = path.join(dir, 'usage.json');
    const out4 = sink(), err4 = sink();
    const code4 = await runCli(cmd, ['--unknown-flag'], {
      stdout: out4,
      stderr: err4,
      signals: false,
      setExitCode: false,
      env: { [OUTPUTS_MANIFEST_ENV]: usageManifest },
    });
    assert.equal(code4, 2);
    assert.deepEqual(JSON.parse(readFileSync(usageManifest, 'utf8')), {
      schemaVersion: 1,
      command: 'manifest-demo',
      exitCode: 2,
      ok: false,
      outputs: [],
      runJson: null,
    });

    assert.equal(readdirSync(dir).some((name) => name.endsWith('.tmp')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runCli 严格解析后统一 jsonMode：--json --json=false 只输出普通文本而不附加 JSON 信封', async () => {
  const cmd = defineCommand({
    name: 'json-override-demo',
    summary: 'json 覆盖语义测试',
    run: async (ctx) => {
      assert.equal(ctx.json, false);
      ctx.out('only plain text');
      return { data: { flag: true } };
    },
  });
  const out = sink(), err = sink();
  const code = await runCli(cmd, ['--json', '--json=false'], { stdout: out, stderr: err, signals: false, setExitCode: false, env: {} });
  assert.equal(code, 0);
  assert.equal(out.text(), 'only plain text\n');
  assert.equal(err.text(), '');

  const outBad = sink(), errBad = sink();
  const codeBad = await runCli(cmd, ['--json', '--json=false', '--bad-opt'], { stdout: outBad, stderr: errBad, signals: false, setExitCode: false, env: {} });
  assert.equal(codeBad, 2);
  assert.equal(outBad.text(), '');
  assert.match(errBad.text(), /usage\.unknown-option/);
});
