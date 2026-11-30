// 原生序列帧导出（engine/native/sequence.mjs）：页面渲染期间出现未捕获异常不得吞错，
// 打开页面失败时静态服务必须关闭以免挂住进程。使用测试夹具页面与无头浏览器（BEIMING_GPU=software-ok）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { browserOk } from '../ci/browser.mjs';
import { EXIT } from '../../engine/native/cli.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ENTRY = fileURLToPath(new URL('../../engine/native/sequence.mjs', import.meta.url));
const SEQ_URL = new URL('../../engine/native/sequence.mjs', import.meta.url).href;
const PAGE_FIXTURE = 'tests/render/fixtures/page';

const ff = process.env.FFMPEG || 'ffmpeg';
const hasFFmpeg = spawnSync(ff, ['-hide_banner', '-version'], { timeout: 10000 }).status === 0;
const skip = !hasFFmpeg ? '没有 FFmpeg' : !browserOk ? '没有 Playwright 浏览器' : false;

function runChild(args, { env = {}, timeoutMs = 20000 } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      env: { ...process.env, BEIMING_GPU: 'software-ok', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '', killed = false;
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    const timer = setTimeout(() => { killed = true; child.kill('SIGKILL'); }, timeoutMs);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, killed });
    });
  });
}

test('页面渲染期间抛未捕获异步异常时必须失败，不得吞错产出图集', { skip, timeout: 30000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bne-seq-pageerr-'));
  try {
    const out = join(dir, 'atlas.png');
    const r = await runChild([
      ENTRY, 'page', PAGE_FIXTURE,
      '--from', '0', '--until', '0.25', '--fps', '12',
      '--size', '64x64', '--cell', '32x32',
      '--query', 'fail=pageerror&at=2',
      '--out', out, '--json',
    ]);
    assert.equal(r.killed, false, `进程超时：${r.stderr}`);
    assert.equal(r.code, EXIT.FAIL, `应以失败退出码 1 退出，实际 ${r.code}：\nstdout=${r.stdout}\nstderr=${r.stderr}`);
    const payload = JSON.parse(r.stdout);
    assert.equal(payload.error.code, 'failure.page-error');
    assert.equal(existsSync(out), false, '失败后不应写出图集文件');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('打开页面失败时必须关闭静态服务，调用进程应自然退出不挂起', { skip, timeout: 30000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bne-seq-leak-'));
  try {
    const out = join(dir, 'atlas.png');
    const code = `
import { makeSequence } from ${JSON.stringify(SEQ_URL)};
try {
  await makeSequence({
    kind: 'page',
    src: ${JSON.stringify(PAGE_FIXTURE)},
    from: 0, until: 0.1, fps: 12,
    size: [64, 64], cell: [32, 32],
    query: 'dur=none',
    out: ${JSON.stringify(out)},
  });
  console.log('UNEXPECTED_OK');
} catch (e) {
  console.log('CAUGHT:' + (e.code ?? e.message));
}
`;
    const r = await runChild(['--input-type=module', '-e', code], { timeoutMs: 12000 });
    assert.match(r.stdout, /CAUGHT:contract\.dur/, `应捕获页面契约错误，stdout=${r.stdout} stderr=${r.stderr}`);
    assert.equal(r.killed, false, `静态服务未关闭导致进程挂起（被超时终止）：stdout=${r.stdout} stderr=${r.stderr}`);
    assert.equal(r.code, 0, `捕获异常后进程应自然退出 0，实际 ${r.code}：${r.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('正常页面序列帧导出：正常产出图集并顺利退出', { skip, timeout: 30000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bne-seq-ok-'));
  try {
    const out = join(dir, 'atlas.png');
    const r = await runChild([
      ENTRY, 'page', PAGE_FIXTURE,
      '--from', '0', '--until', '0.25', '--fps', '12',
      '--size', '64x64', '--cell', '32x32',
      '--out', out, '--json',
    ]);
    assert.equal(r.killed, false, `进程超时：${r.stderr}`);
    assert.equal(r.code, 0, `正常页面应退出 0，实际 ${r.code}：\nstderr=${r.stderr}`);
    const payload = JSON.parse(r.stdout);
    assert.equal(payload.data.frames, 3);
    assert.equal(existsSync(out), true, '应写出图集文件');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
