// 出片编排的显卡秒：信封 data.cost 怎么来（renderUsage）、被中断时别处的退出挡不挡得住。
// 不渲染，也不起浏览器；真渲染的端到端核对在 e2e.test.mjs（FILM_E2E=1）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { renderUsage } from '../../tools/film/lib/session.mjs';
import { ROOT } from './helpers.mjs';

test('renderUsage：页面型路线按逐帧渲染器的运行记录取显卡秒；没渲、整步复用是 0；量不到是 null；原生路线不报', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-usage-'));
  try {
    const rec = path.join(dir, 'video.mp4.run.json');
    const ctx = (route, renderUsage) => ({ film: { route }, renderUsage });
    assert.equal(renderUsage(ctx('b')), null);
    assert.equal(renderUsage(ctx('d')), null);
    assert.deepEqual(renderUsage(ctx('a')), { gpuSeconds: 0, renderedFrames: 0 }, '没走到逐帧渲染');
    assert.deepEqual(renderUsage(ctx('c', { reused: true })), { gpuSeconds: 0, renderedFrames: 0 }, '整步复用');
    assert.equal(renderUsage(ctx('a', { unmeasured: true })), null, '离屏渲染器还没量');
    assert.equal(renderUsage(ctx('a', { record: rec })), null, '渲染器的运行记录还没写出来');
    fs.writeFileSync(rec, JSON.stringify({ status: 'failed' }));
    assert.equal(renderUsage(ctx('a', { record: rec })), null, '运行记录里没有 usage（例如被强杀）');
    fs.writeFileSync(rec, JSON.stringify({ status: 'failed', usage: { gpuSeconds: 3.25, renderedFrames: 7 } }));
    assert.deepEqual(renderUsage(ctx('c', { record: rec })), { gpuSeconds: 3.25, renderedFrames: 7 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('中断：别处的信号处理抢先 process.exit（例如浏览器启动器默认的）也被挡下，收尾跑完、信封写出后才以 130 退出', { skip: process.platform === 'win32' && 'Windows 上无法向自己发 SIGINT' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-usage-'));
  try {
    const marker = path.join(dir, 'cleaned');
    const session = pathToFileURL(path.join(ROOT, 'tools/film/lib/session.mjs')).href;
    const code = `import fs from 'node:fs';
      import { installSignals, onInterrupt } from ${JSON.stringify(session)};
      installSignals();
      onInterrupt(() => fs.writeFileSync(${JSON.stringify(marker)}, '1'));
      process.on('SIGINT', () => process.exit(130));   // 模拟浏览器启动器：收到中断立即退出
      setInterval(() => {}, 1000);
      process.kill(process.pid, 'SIGINT');`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code, 'build', '--json'], { encoding: 'utf8', timeout: 60000 });
    assert.equal(r.status, 130, r.stderr);
    assert.ok(fs.existsSync(marker), '收尾没跑完就被别处的退出抢走了');
    const env = JSON.parse(r.stdout);
    assert.equal(env.exitCode, 130);
    assert.equal(env.error.code, 'signal.sigint');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
