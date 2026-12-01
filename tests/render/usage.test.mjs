// 显卡秒的计量（口径见 engine/render/README.md「显卡秒的口径」）：计量器本身、计时起止点、被中断与单帧超时时正在渲的帧计到停止那一刻。
// 后两条真的起无头浏览器与 FFmpeg，渲测试页的受控慢帧（每帧在页面里忙等固定毫秒），没装时跳过。
//   node --test tests/render/usage.test.mjs
export const BEIMING_TEST_SERIAL = '对慢帧的显卡秒做上下界断言，与别的渲染并行会被拖慢';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createGpuMeter } from '../../engine/render/lib/usage.mjs';
import { renderRange } from '../../engine/render/lib/chunks.mjs';
import { run, skip, tmp, FIX, posix, ROOT } from './helpers.mjs';

const wait = ms => { const end = performance.now() + ms; while (performance.now() < end) { /* 忙等，计时可控 */ } };

test('计量器：一路一帧从 begin 到 end；嵌套 pause/resume 之间不算；stop 把正在渲的帧算到此刻，之后的事件不记', () => {
  const m = createGpuMeter();
  m.begin(0); wait(30); m.pause(0); m.pause(0); wait(30); m.resume(0); wait(30); m.resume(0); wait(30); m.end(0);
  let u = m.usage();
  assert.equal(u.renderedFrames, 1);
  assert.ok(u.gpuSeconds >= 0.059 && u.gpuSeconds < 0.095, `嵌套暂停的 60 毫秒不该算：${u.gpuSeconds}`);
  m.begin(0); m.begin(1); wait(50);
  m.stop();
  u = m.usage({ final: true });
  assert.equal(u.renderedFrames, 1, '没读回的帧不数进 renderedFrames');
  assert.ok(u.gpuSeconds >= 0.159, `两路正在渲的帧各算到停止那一刻：${u.gpuSeconds}`);
  assert.equal(u.final, true);
  wait(30); m.begin(2); m.end(0); m.end(1);
  assert.deepEqual(m.usage({ final: true }), u, '停止之后的事件一律不记');
  assert.equal(m.usage().final, false);
});

test('计时起止点：质检初始化之后起表，补丁守卫检查扣掉，像素读回那一刻停表（早于补丁检查与解码）', () => {
  const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const chunks = src('engine/render/lib/chunks.mjs');
  assert.ok(chunks.indexOf('gpuMeter?.begin(k)') > chunks.indexOf('await beginPageQaFrame(film)'), '起表要在质检初始化之后');
  assert.match(chunks, /meterPatchChecks\(film\.page,/);
  assert.match(chunks, /film\.capture\(intermediate, undefined, onReadback\)/);
  assert.match(chunks, /afterFirstSample: qa && recordPage, onReadback/);
  const page = src('engine/render/page.mjs');
  const cap = page.slice(page.indexOf('const capture = async'));
  assert.ok(cap.indexOf('onReadback?.()') > 0 && cap.indexOf('onReadback?.()') < cap.indexOf('await patchCheck(page)'), '停表要在补丁检查之前');
  const yuv = src('engine/render/lib/yuv.mjs');
  assert.match(yuv, /evaluateReturning\(film\.page,\s*onReadback,\s*browserCaptureStep,\s*args\)/);
  const pc = src('engine/render/lib/patch-check.mjs');
  const g = pc.slice(pc.indexOf('async function guarded'));
  assert.ok(g.indexOf('onReturn?.()') > 0 && g.indexOf('onReturn?.()') < g.lastIndexOf('await meteredCheck(page)'), '守卫须在读补丁记录之前触发 onReturn');
});

// 每帧 1500 毫秒、一路：等第一帧读回之后再过约 800 毫秒发停止，正在渲的那一帧算进去
test('被中断：正在渲的帧算到停止那一刻，renderedFrames 只数已读回的帧，记录标定稿', { skip: skip || (!posix && '需要 POSIX 信号'), timeout: 120000 }, async () => {
  const dir = tmp();
  try {
    const out = path.join(dir, 'v.mp4');
    let sent = false;
    const r = await run('engine/render/video.mjs', [`${FIX}/page`, '--size', '64x64', '--workers', '1', '--query', 'dur=2&slow=1500', '--out', out, '--json', '--progress', 'ndjson'], {
      timeout: 90000,
      onStart: p => {
        let err = '';
        p.stderr.on('data', d => {
          err += d;
          if (sent || !/"event":"progress"[^\n]*"done":[1-9]/.test(err)) return;
          sent = true;
          setTimeout(() => process.kill(p.pid, 'SIGTERM'), 800);
        });
      },
    });
    assert.ok(sent, r.log.slice(-1500));
    assert.equal(r.code, 143, r.log.slice(-1500));
    const u = JSON.parse(fs.readFileSync(`${out}.run.json`, 'utf8')).usage;
    assert.equal(u.final, true, '收尾做完写的是定稿');
    assert.ok(u.renderedFrames >= 1, JSON.stringify(u));
    const inFlight = u.gpuSeconds - u.renderedFrames * 1.5;
    assert.ok(inFlight >= 0.4 && inFlight <= 1.6, `正在渲的帧应计入约 0.8 秒：${JSON.stringify(u)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('单帧超时：一帧都没读回也计到超时停下那一刻', { skip, timeout: 120000 }, async () => {
  const dir = tmp();
  try {
    const out = path.join(dir, 'v.mp4');
    const r = await run('engine/render/video.mjs', [`${FIX}/page`, '--size', '64x64', '--workers', '1', '--query', 'dur=2&slow=4000', '--frame-timeout', '1', '--out', out, '--json', '--progress', 'none'], { timeout: 90000 });
    assert.equal(r.code, 124, r.log.slice(-1500));
    const u = JSON.parse(fs.readFileSync(`${out}.run.json`, 'utf8')).usage;
    assert.equal(u.final, true);
    assert.equal(u.renderedFrames, 0);
    assert.ok(u.gpuSeconds >= 0.9 && u.gpuSeconds <= 4.5, `超时前在渲的那一帧应计入：${JSON.stringify(u)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('补丁检查扣除与判定保留：PNG、YUV420、超采样经补丁守卫时都扣除检查耗时，补丁未命中仍判失败', { skip, timeout: 180000 }, async () => {
  const dir = tmp();
  try {
    // 6 帧 × 100ms 渲染 = 0.6s；每帧补丁检查 400ms（不扣除时 gpuSeconds >= 3.0s）
    for (const cap of ['png', 'yuv420']) {
      const out = path.join(dir, `${cap}.mp4`);
      const r = await run('engine/render/video.mjs', [`${FIX}/page`, '--size', '64x64', '--workers', '1', '--capture', cap, '--query', 'dur=0.25&slow=100&check=400', '--out', out, '--json', '--progress', 'none'], { timeout: 90000 });
      assert.equal(r.code, 0, `${cap}: ${r.log.slice(-1500)}`);
      const u = JSON.parse(fs.readFileSync(`${out}.run.json`, 'utf8')).usage;
      assert.equal(u.final, true);
      assert.equal(u.renderedFrames, 6);
      assert.ok(u.gpuSeconds >= 0.58 && u.gpuSeconds < 1.8, `${cap} 补丁检查耗时应扣除（预期约 0.6s，不含 2.4s 检查）：${JSON.stringify(u)}`);
    }
    // 超采样（--samples 2）：4 帧 × 2 样本 × 100ms = 0.8s；每帧补丁检查 500ms（不扣除时 >= 2.8s）
    const outSs = path.join(dir, 'ss.mp4');
    const rSs = await run('engine/render/video.mjs', [`${FIX}/page`, '--size', '64x64', '--workers', '1', '--capture', 'png', '--samples', '2', '--query', 'dur=0.17&slow=100&check=500', '--out', outSs, '--json', '--progress', 'none'], { timeout: 90000 });
    assert.equal(rSs.code, 0, rSs.log.slice(-1500));
    const uSs = JSON.parse(fs.readFileSync(`${outSs}.run.json`, 'utf8')).usage;
    assert.equal(uSs.final, true);
    assert.equal(uSs.renderedFrames, 4);
    assert.ok(uSs.gpuSeconds >= 0.78 && uSs.gpuSeconds < 2.2, `超采样补丁检查耗时应扣除（预期约 0.8s，不含 2.0s 检查）：${JSON.stringify(uSs)}`);
    // 补丁未命中判定保留（PNG 与 YUV420 均应以 failure.shader-error 失败）
    for (const cap of ['png', 'yuv420']) {
      const outErr = path.join(dir, `err-${cap}.mp4`);
      const rErr = await run('engine/render/video.mjs', [`${FIX}/page`, '--size', '64x64', '--workers', '1', '--capture', cap, '--query', 'dur=0.25&check=50&patcherr=1', '--out', outErr, '--json', '--progress', 'none'], { timeout: 90000 });
      assert.equal(rErr.code, 1, `${cap} 补丁未命中应失败：${rErr.log.slice(-1500)}`);
      assert.equal(JSON.parse(rErr.stdout).error.code, 'failure.shader-error');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('YUV 路径像素读回后、补丁检查进行中取消：不漏记已读回的帧，也不把检查耗时算进显卡秒', { skip: skip || (!posix && '需要 POSIX 信号'), timeout: 120000 }, async () => {
  const dir = tmp();
  try {
    const out = path.join(dir, 'yuv-cancel.mp4');
    let sent = false;
    // 第 0 帧完成后第 1 帧渲染 100ms 读回并进入 2000ms 补丁检查；在 800ms 处发 SIGTERM
    const r = await run('engine/render/video.mjs', [`${FIX}/page`, '--size', '64x64', '--workers', '1', '--capture', 'yuv420', '--query', 'dur=1&slow=100&check=2000', '--out', out, '--json', '--progress', 'ndjson'], {
      timeout: 90000,
      onStart: p => {
        let err = '';
        p.stderr.on('data', d => {
          err += d;
          if (sent || !/"event":"progress"[^\n]*"done":[1-9]/.test(err)) return;
          sent = true;
          setTimeout(() => process.kill(p.pid, 'SIGTERM'), 800);
        });
      },
    });
    assert.ok(sent, r.log.slice(-1500));
    assert.equal(r.code, 143, r.log.slice(-1500));
    const u = JSON.parse(fs.readFileSync(`${out}.run.json`, 'utf8')).usage;
    assert.equal(u.final, true);
    assert.ok(u.renderedFrames >= 2, `第 1 帧已读回，检查中取消不应漏记：${JSON.stringify(u)}`);
    assert.ok(u.gpuSeconds < 1.2, `检查耗时不应计入显卡秒：${JSON.stringify(u)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('单帧超时同步冻结计量：首次超时瞬间即停表，清理期间其他路再读回也不增加 gpuSeconds 与 renderedFrames', { skip, timeout: 120000 }, async () => {
  const dir = tmp();
  try {
    // 1) 确定性 renderRange 验证：第 0 路 150ms 超时、关页需 300ms；第 1 路在清理期间才读回，不得增加完成帧或继续计费
    const workDir = path.join(dir, 'work');
    fs.mkdirSync(workDir, { recursive: true });
    const gpuMeter = createGpuMeter();
    const ac = new AbortController();
    let lateEndCalled = false;
    const film = {
      page: {
        evaluate: () => new Promise(() => {
          // 模拟第 1 路同时在渲，但在第 0 路超时后的清理阶段才完成读回
          gpuMeter.begin(1);
        }),
      },
      failed: new Promise(() => {}),
      check() {},
      info: { renderer: 'mock' },
      contract: { dur: 1, pageFps: 24 },
      requests: new Map(),
      external: [],
      warnings: [],
      capture: async () => Buffer.alloc(0),
      close: async () => {
        await new Promise(r => setTimeout(r, 80));
        gpuMeter.end(1);
        lateEndCalled = true;
        await new Promise(r => setTimeout(r, 220));
      },
    };
    await assert.rejects(
      () => renderRange({
        dir: workDir, query: '', w: 16, h: 16, fps: 24, chunks: [[0, 1]], workers: 1, intermediate: 'png',
        outputs: [{ kind: 'main', vf: 'format=yuv420p', args: ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '23'] }],
        workDir, openOptions: {}, firstFilm: film, signal: ac.signal, live: new Set(), frameTimeoutMs: 150, gpuMeter,
      }),
      e => e?.code === 'timeout.frame',
    );
    assert.equal(lateEndCalled, true);
    const uMock = gpuMeter.usage({ final: true });
    assert.equal(uMock.renderedFrames, 0, `超时后另一路读回不得多记完成帧：${JSON.stringify(uMock)}`);
    assert.ok(uMock.gpuSeconds >= 0.25 && uMock.gpuSeconds < 0.55, `超时瞬间须冻结全部两路计量（2×0.15s≈0.30s），不得计入 300ms 清理：${JSON.stringify(uMock)}`);

    // 2) 真实双路浏览器验证：第 0 路第 0 帧卡死在 2s 超时；第 1 路每帧 2.5s（绝不可能早于第 0 路超时读回）
    const out = path.join(dir, 'two-lane.mp4');
    const r = await run('engine/render/video.mjs', [`${FIX}/page`, '--size', '64x64', '--workers', '2', '--chunk', '12', '--frame-timeout', '2', '--query', 'dur=1&slow=2500&hangat=0', '--out', out, '--json', '--progress', 'none'], { timeout: 90000 });
    assert.equal(r.code, 124, r.log.slice(-1500));
    const u = JSON.parse(fs.readFileSync(`${out}.run.json`, 'utf8')).usage;
    assert.equal(u.final, true);
    assert.equal(u.renderedFrames, 0, `第 0 路超时后第 1 路不得再记完成帧：${JSON.stringify(u)}`);
    assert.ok(u.gpuSeconds >= 1.9 && u.gpuSeconds <= 4.2, `双路应在首次超时同步冻结（两路合计不超过 2×2s 上界）：${JSON.stringify(u)}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
