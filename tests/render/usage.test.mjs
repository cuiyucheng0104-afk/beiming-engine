// 显卡秒的计量（口径见 engine/render/README.md「显卡秒的口径」）：计量器本身、计时起止点、被中断与单帧超时时正在渲的帧计到停止那一刻。
// 后两条真的起无头浏览器与 FFmpeg，渲测试页的受控慢帧（每帧在页面里忙等固定毫秒），没装时跳过。
//   node --test tests/render/usage.test.mjs
export const BEIMING_TEST_SERIAL = '对慢帧的显卡秒做上下界断言，与别的渲染并行会被拖慢';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createGpuMeter } from '../../engine/render/lib/usage.mjs';
import { run, skip, tmp, FIX, posix, ROOT } from './helpers.mjs';

const wait = ms => { const end = performance.now() + ms; while (performance.now() < end) { /* 忙等，计时可控 */ } };

test('计量器：一路一帧从 begin 到 end；pause 到 resume 之间不算；stop 把正在渲的帧算到此刻，之后的事件不记', () => {
  const m = createGpuMeter();
  m.begin(0); wait(30); m.pause(0); wait(40); m.resume(0); wait(30); m.end(0);
  let u = m.usage();
  assert.equal(u.renderedFrames, 1);
  assert.ok(u.gpuSeconds >= 0.059 && u.gpuSeconds < 0.09, `暂停的 40 毫秒不该算：${u.gpuSeconds}`);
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

test('计时起止点：质检初始化之后起表，像素读回那一刻停表（之后的补丁检查、解码不算）', () => {
  const src = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const chunks = src('engine/render/lib/chunks.mjs');
  assert.ok(chunks.indexOf('gpuMeter?.begin(k)') > chunks.indexOf('await beginPageQaFrame(film)'), '起表要在质检初始化之后');
  assert.match(chunks, /film\.capture\(intermediate, undefined, onReadback\)/);
  assert.match(chunks, /afterFirstSample: qa && recordPage, onReadback/);
  const page = src('engine/render/page.mjs');
  const cap = page.slice(page.indexOf('const capture = async'));
  assert.ok(cap.indexOf('onReadback?.()') > 0 && cap.indexOf('onReadback?.()') < cap.indexOf('await patchCheck(page)'), '停表要在补丁检查之前');
  const yuv = src('engine/render/lib/yuv.mjs');
  assert.ok(yuv.indexOf('onReadback?.()') > yuv.indexOf('film.page.evaluate(browserCaptureStep, args)'), '停表在像素读回之后');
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
