// tools/lookdev/sweep.mjs 的边界与帮助测试：--name 禁止 . / .. 路径穿越且不得删除上层目录旧图，
// --help 退出码清单包含 124（超时）与 143（SIGTERM）。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SWEEP = path.join(ROOT, 'tools/lookdev/sweep.mjs');

function runSweep(args, env = {}) {
  return spawnSync(process.execPath, [SWEEP, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, ...env },
  });
}

test('--help 退出码清单包含 124 超时与 143 信号终止', () => {
  const r = runSweep(['--help']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /退出码：[^\n]*\b124\b/, `帮助退出码缺少 124：\n${r.stdout}`);
  assert.match(r.stdout, /退出码：[^\n]*\b143\b/, `帮助退出码缺少 143：\n${r.stdout}`);
});

test('--name 传 .. 或 . 时退出 2（usage.bad-name），绝不穿越删除上层目录的旧图', t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-sweep-name-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>stub</title>\n');
  const outParent = path.join(dir, 'out');
  const lookdevRoot = path.join(outParent, 'lookdev');
  fs.mkdirSync(lookdevRoot, { recursive: true });
  const sentinelOut = path.join(outParent, 'cell-000-t1.5.png');
  const sentinelLookdev = path.join(lookdevRoot, 'cell-000-t1.5.png');
  fs.writeFileSync(sentinelOut, 'keep-parent');
  fs.writeFileSync(sentinelLookdev, 'keep-lookdev');

  for (const badName of ['..', '.']) {
    const r = runSweep(
      [dir, '--t', '1.5', '--look', 'vignette=0', '--name', badName, '--json'],
      { BEIMING_CHROME: '/nonexistent/no-browser' },
    );
    assert.equal(fs.existsSync(sentinelOut), true, `--name ${badName} 不得删除 out/ 下的旧图`);
    assert.equal(fs.existsSync(sentinelLookdev), true, `--name ${badName} 不得删除 out/lookdev/ 下的旧图`);
    assert.equal(r.status, 2, `--name ${badName} 应退出 2，实际 ${r.status}：\n${r.stdout}\n${r.stderr}`);
    const env = JSON.parse(r.stdout);
    assert.equal(env.error.code, 'usage.bad-name', `--name ${badName} 错误码应为 usage.bad-name`);
  }
});
