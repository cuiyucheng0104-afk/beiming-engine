// 渲染器监听器与 Promise 反应链泄漏回归测试：覆盖 page.mjs（openFilm / renderFrame）与 lib/chunks.mjs（renderRange / finish）。
//   node --test "tests/render/listener-leaks.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { openFilm, renderFrame, closeServer } from '../../engine/render/page.mjs';
import { renderRange } from '../../engine/render/lib/chunks.mjs';
import { RenderError } from '../../engine/render/lib/errors.mjs';
import { browserOk } from '../ci/browser.mjs';
// 有致命错误立刻中断的墙钟上界（< 2 秒）：不和别的测试同时跑，在所有并发测试之后单独跑（tools/run-tests.mjs 的串行阶段）
export const BEIMING_TEST_SERIAL = '致命错误立刻中断的墙钟上界（< 2 秒）';

const hasBin = cmd => spawnSync(cmd, ['-version'], { stdio: 'ignore' }).status === 0;
const ffmpegSkip = !hasBin('ffmpeg') || !hasBin('ffprobe') ? '缺少 FFmpeg / ffprobe' : false;
const browserSkip = !browserOk ? '缺少 Playwright 浏览器' : false;

// 生成最小的合法 16×16 RGB PNG，供 renderRange 管线测试直接喂给 FFmpeg，不依赖外部素材也不开浏览器。
function makeTinyPng(w = 16, h = 16) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = buf => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const typeBuf = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((1 + w * 3) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 3);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      raw[row + 1 + x * 3] = (x * 16) & 255;
      raw[row + 2 + x * 3] = (y * 16) & 255;
      raw[row + 3 + x * 3] = 128;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeMockFilm({ evaluate = async () => 0 } = {}) {
  let fatal = null;
  let rejectFailed;
  const failed = new Promise((_, reject) => { rejectFailed = reject; });
  failed.catch(() => {});
  return {
    page: { evaluate },
    check() { if (fatal) throw fatal; },
    failed,
    fail(err) {
      if (!fatal) {
        fatal = err;
        rejectFailed(err);
      }
    },
  };
}

test('renderFrame 循环 100 次传入同一个 AbortSignal 后不残留 abort 监听器，且异常/超时/中止路径同样清理', async () => {
  const film = makeMockFilm();
  const ac = new AbortController();
  for (let i = 0; i < 100; i++) {
    await renderFrame(film, i / 24, { signal: ac.signal, timeoutMs: 5000 });
  }
  assert.equal(getEventListeners(ac.signal, 'abort').length, 0, '正常循环 100 次后不应残留 abort 监听器');

  // 页面 render 抛错路径
  const throwFilm = makeMockFilm({ evaluate: async () => { throw new Error('boom'); } });
  await assert.rejects(
    () => renderFrame(throwFilm, 0, { signal: ac.signal, timeoutMs: 5000 }),
    e => e instanceof RenderError && e.code === 'failure.render-throw',
  );
  assert.equal(getEventListeners(ac.signal, 'abort').length, 0, '抛错后不应残留 abort 监听器');

  // 超时路径
  const slowFilm = makeMockFilm({ evaluate: () => new Promise(() => {}) });
  await assert.rejects(
    () => renderFrame(slowFilm, 0, { signal: ac.signal, timeoutMs: 30 }),
    e => e instanceof RenderError && e.code === 'timeout.frame',
  );
  assert.equal(getEventListeners(ac.signal, 'abort').length, 0, '超时后不应残留 abort 监听器');

  // 中途 abort 路径
  const acMid = new AbortController();
  const reason = new RenderError('signal.sigint', '用户中止');
  const pMid = renderFrame(slowFilm, 0, { signal: acMid.signal, timeoutMs: 5000 });
  setTimeout(() => acMid.abort(reason), 15);
  await assert.rejects(() => pMid, e => e === reason);
  assert.equal(getEventListeners(acMid.signal, 'abort').length, 0, '中途 abort 后不应残留监听器');

  // 预先已 abort 路径：立即以 signal.reason 拒绝且不调用 evaluate
  let evaluated = false;
  const checkSkipFilm = makeMockFilm({ evaluate: async () => { evaluated = true; return 0; } });
  await assert.rejects(() => renderFrame(checkSkipFilm, 0, { signal: acMid.signal, timeoutMs: 5000 }), e => e === reason);
  assert.equal(evaluated, false, 'signal 已中止时不应启动 evaluate');
  assert.equal(getEventListeners(acMid.signal, 'abort').length, 0);
});

test('renderFrame 不向长生命周期 film.failed 逐帧挂接 Promise 反应链，且致命错误仍能立即中断渲染', async () => {
  const film = makeMockFilm();
  let thenCalls = 0;
  const origThen = film.failed.then.bind(film.failed);
  film.failed.then = function (...args) {
    thenCalls++;
    return origThen(...args);
  };

  for (let i = 0; i < 100; i++) {
    await renderFrame(film, i / 24, { timeoutMs: 5000 });
  }
  assert.ok(thenCalls <= 1, `循环 100 帧只应向 film.failed 挂接至多 1 次反应链，实际挂接了 ${thenCalls} 次`);

  // 异步致命错误仍应立即中断挂起的 renderFrame，而不是等到超时
  const hangFilm = makeMockFilm({ evaluate: () => new Promise(() => {}) });
  const ac = new AbortController();
  const fatal = new RenderError('failure.page-error', '页面未捕获异常');
  const t0 = Date.now();
  const pending = renderFrame(hangFilm, 0, { signal: ac.signal, timeoutMs: 5000 });
  setTimeout(() => hangFilm.fail(fatal), 20);
  await assert.rejects(() => pending, e => e === fatal);
  assert.ok(Date.now() - t0 < 2000, '致命错误应立刻中断 renderFrame 而不等待超时');
  assert.equal(getEventListeners(ac.signal, 'abort').length, 0, '致命错误中断后应移除 abort 监听器');
});

test('chunks renderRange 在多分块编码完成后不残留内部与外部 abort 监听器', { skip: ffmpegSkip }, async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-chunks-leak-'));
  const png = makeTinyPng(16, 16);
  const outerAc = new AbortController();
  const capturedSignals = [];
  const OrigAbortController = globalThis.AbortController;
  class TrackingAbortController extends OrigAbortController {
    constructor() {
      super();
      capturedSignals.push(this.signal);
    }
  }
  const film = {
    ...makeMockFilm({ evaluate: async () => 0 }),
    info: { renderer: 'mock' },
    contract: { dur: 1, pageFps: 24 },
    requests: new Map(),
    external: [],
    warnings: [],
    capture: async () => png,
    close: async () => {},
  };

  try {
    globalThis.AbortController = TrackingAbortController;
    const chunks = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5]];
    const res = await renderRange({
      dir: workDir,
      query: '',
      w: 16,
      h: 16,
      fps: 24,
      chunks,
      workers: 1,
      intermediate: 'png',
      outputs: [{ kind: 'main', vf: 'format=yuv420p', args: ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '23'] }],
      workDir,
      reuse: false,
      key: 'leak-test',
      openOptions: {},
      firstFilm: film,
      signal: outerAc.signal,
      live: new Set(),
      frameTimeoutMs: 5000,
    });
    assert.equal(res.files.main.length, 5);
    for (const f of res.files.main) assert.ok(fs.existsSync(f), `块文件应已落盘：${f}`);
    assert.equal(capturedSignals.length, 1, 'renderRange 应创建一个内部 AbortController');
    assert.equal(getEventListeners(capturedSignals[0], 'abort').length, 0, '所有分块 finish 结束后内部 signal 不应残留 abort 监听器');
    assert.equal(getEventListeners(outerAc.signal, 'abort').length, 0, 'renderRange 结束后外部 signal 不应残留 abort 监听器');
  } finally {
    globalThis.AbortController = OrigAbortController;
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('chunks renderRange 在初始化阶段抛错时也会清理外部 AbortSignal 监听器', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-chunks-early-'));
  const outerAc = new AbortController();
  const boom = new Error('progress callback failed');
  try {
    await assert.rejects(
      () => renderRange({
        dir: workDir,
        query: '',
        w: 16,
        h: 16,
        fps: 24,
        chunks: [[0, 1]],
        workers: 1,
        intermediate: 'png',
        outputs: [{ kind: 'main', vf: 'format=yuv420p', args: [] }],
        workDir,
        openOptions: {},
        signal: outerAc.signal,
        live: new Set(),
        onProgress() { throw boom; },
      }),
      e => e === boom,
    );
    assert.equal(getEventListeners(outerAc.signal, 'abort').length, 0, '早期抛错时也应移除外部 signal 的 abort 监听器');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('openFilm 传入 AbortSignal 就绪返回后不残留 abort 监听器，且公开返回结构保持不变', { skip: browserSkip }, async () => {
  const ac = new AbortController();
  let film = null;
  try {
    film = await openFilm('tests/render/fixtures/page', {
      w: 128,
      h: 128,
      gpu: 'software-ok',
      handleSignals: false,
      signal: ac.signal,
    });
    assert.equal(getEventListeners(ac.signal, 'abort').length, 0, 'openFilm 返回后不应残留 abort 监听器');
    assert.deepEqual(
      Object.keys(film).sort(),
      ['browser', 'capture', 'check', 'close', 'contract', 'external', 'failed', 'gpu', 'info', 'origin', 'page', 'requests', 'warnings'],
      'openFilm 返回的公开字段集合必须保持不变',
    );
    assert.ok(film.failed instanceof Promise, 'film.failed 必须是 Promise');
    assert.equal(typeof film.check, 'function', 'film.check 必须是函数');

    for (let i = 0; i < 10; i++) {
      await renderFrame(film, i / 24, { signal: ac.signal, timeoutMs: 5000 });
    }
    assert.equal(getEventListeners(ac.signal, 'abort').length, 0, '真实 film 连续渲染多帧后不应残留 abort 监听器');
  } finally {
    if (film) await film.close();
    await closeServer();
  }
});
