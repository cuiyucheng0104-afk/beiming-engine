// 渲染槽位中止清理与共享 GPU 守卫测试（engine/render/lib/slots.mjs）
//   node --test tests/render/slots.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { acquireSlot, checkSharedGpu, guardGpu, tryTake } from '../../engine/render/lib/slots.mjs';
import { RenderError } from '../../engine/render/lib/errors.mjs';
// 有已中止信号立刻返回的墙钟上界：不和别的测试同时跑，在所有并发测试之后单独跑（tools/run-tests.mjs 的串行阶段）
export const BEIMING_TEST_SERIAL = '已中止信号立刻返回的墙钟上界';

const skipPosixFakeTool = process.platform === 'win32' && '假工具为 POSIX shell 脚本，Windows 不支持直接 spawn .cmd';
function withEnv(patch, fn) {
  const saved = new Map();
  for (const [k, v] of Object.entries(patch)) {
    saved.set(k, Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of saved.entries()) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    const res = fn();
    if (res && typeof res.then === 'function') return res.finally(restore);
    restore();
    return res;
  } catch (e) {
    restore();
    throw e;
  }
}

async function startComfyServer(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    handler(req, res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    port,
    seen,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise(r => server.close(r)),
  };
}

function makeFakeNvidiaDir({ name = 'NVIDIA RTX 5090', util = 5, used = 23000, total = 24000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-fake-nv-'));
  const bin = path.join(dir, 'nvidia-smi');
  fs.writeFileSync(bin, [
    '#!/bin/sh',
    'case "$*" in',
    `  *memory.used*) printf '%s\\n' "${name}, ${util}, ${used}, ${total}" ;;`,
    `  *) printf '%s\\n' "${name}, ${util}" ;;`,
    'esac',
    '',
  ].join('\n'));
  fs.chmodSync(bin, 0o755);
  return dir;
}

test('acquireSlot：槽位已满且传入已中止的 AbortSignal 时立即按 signal.reason 中止，不空等到超时退出 124', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-slot-abort-'));
  try {
    assert.ok(tryTake(dir, 1, 'holder'), '先占满唯一槽位');
    const ac = new AbortController();
    const abortReason = new RenderError('signal.sigint', '收到中断信号');
    ac.abort(abortReason);

    const t0 = Date.now();
    await withEnv({ BEIMING_SLOT_DIR: dir, BEIMING_SLOT_HELD: undefined }, async () => {
      await assert.rejects(
        () => acquireSlot({ slots: 1, wait: true, timeoutMs: 100, signal: ac.signal }),
        err => {
          assert.equal(err, abortReason, `应立即以原中止原因拒绝，而不是超时错：${err?.code || err?.message}`);
          return true;
        },
      );
    });
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 1000, `已中止的信号不应等待轮询或超时（实际耗时 ${elapsed}ms）`);
    assert.equal(getEventListeners(ac.signal, 'abort').length, 0, '不应残留 abort 监听器');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('acquireSlot：多轮排队轮询时每轮定时器完成后移除 abort 监听，不发生监听器泄漏', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-slot-leak-'));
  try {
    const heldDir = tryTake(dir, 1, 'holder');
    assert.ok(heldDir);
    const ac = new AbortController();
    t.mock.timers.enable({ apis: ['setTimeout'] });

    await withEnv({ BEIMING_SLOT_DIR: dir, BEIMING_SLOT_HELD: undefined }, async () => {
      const pending = acquireSlot({ slots: 1, wait: true, timeoutMs: 60000, signal: ac.signal });
      // 第 1 轮等待中：只应挂 1 个监听
      assert.equal(getEventListeners(ac.signal, 'abort').length, 1);

      // 推进 4 轮 2000ms 轮询：每轮结束后旧监听必须清理，总数始终不超过 1
      for (let round = 0; round < 4; round++) {
        t.mock.timers.tick(2000);
        await Promise.resolve();
        assert.equal(getEventListeners(ac.signal, 'abort').length, 1, `第 ${round + 2} 轮等待时不应累积监听`);
      }

      // 释放槽位并推进最后一轮：获取成功后监听数归零
      fs.rmSync(heldDir, { recursive: true, force: true });
      t.mock.timers.tick(2000);
      const release = await pending;
      try {
        assert.equal(getEventListeners(ac.signal, 'abort').length, 0, '拿到槽位后不应残留任何 abort 监听');
      } finally {
        release();
      }
    });
  } finally {
    t.mock.timers.reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('checkSharedGpu：无 nvidia-smi 时仍检查 ComfyUI 队列，且保留 COMFY_URL 子路径', async () => {
  const emptyBin = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-empty-bin-'));
  const comfy = await startComfyServer((req, res) => {
    if (req.url === '/gpu-proxy/comfy/queue') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ queue_running: [[1, 'job']], queue_pending: [[2, 'wait']] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  try {
    const env = {
      ...process.env,
      PATH: emptyBin,
      COMFY_URL: `${comfy.baseUrl}/gpu-proxy/comfy`,
      BEIMING_GPU_BUSY_UTIL: '',
      BEIMING_GPU_MIN_FREE_MB: '',
    };
    const res = await withEnv({ PATH: emptyBin }, () => checkSharedGpu({ env }));
    assert.deepEqual(comfy.seen, ['/gpu-proxy/comfy/queue'], '应保留 COMFY_URL 子路径并拼出 /queue');
    assert.equal(res.available, true, '无 nvidia-smi 但 ComfyUI 可达时 available 应为 true');
    assert.equal(res.busy, true, 'ComfyUI 有任务时应判定为忙');
    assert.deepEqual(res.comfy, { running: 1, pending: 1 });
    assert.deepEqual(res.gpus, []);
    assert.ok(res.reasons.some(r => /ComfyUI/.test(r)));

    // guardGpu 在无 nvidia-smi、ComfyUI 忙且 wait=false 时也应报 busy.gpu（退出码 5）
    await assert.rejects(
      () => withEnv({ PATH: emptyBin, COMFY_URL: `${comfy.baseUrl}/gpu-proxy/comfy` }, () => guardGpu({ wait: false })),
      err => err instanceof RenderError && err.code === 'busy.gpu' && err.exitCode === 5,
    );
  } finally {
    await comfy.close();
    fs.rmSync(emptyBin, { recursive: true, force: true });
  }
});

test('checkSharedGpu：空字符串环境变量回退默认值，NaN/非法阈值抛 usage.bad-value，且保留 COMFY_URL 子路径', { skip: skipPosixFakeTool }, async () => {
  const fakeNv = makeFakeNvidiaDir({ name: 'NVIDIA RTX 5090', util: 5, used: 23000, total: 24000 });
  const comfy = await startComfyServer((req, res) => {
    if (req.url === '/sub/comfy/queue') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const pathWithFake = `${fakeNv}${path.delimiter}${process.env.PATH || ''}`;
  try {
    // 1) 空字符串应回退默认 10% / 2048 MB：占用率 5% 不超上限，但空闲显存 1000 MB < 2048 MB 应报忙
    const emptyEnv = {
      ...process.env,
      PATH: pathWithFake,
      COMFY_URL: `${comfy.baseUrl}/sub/comfy/`,
      BEIMING_GPU_BUSY_UTIL: '',
      BEIMING_GPU_MIN_FREE_MB: '',
    };
    const r1 = await withEnv({ PATH: pathWithFake }, () => checkSharedGpu({ env: emptyEnv }));
    assert.equal(r1.available, true);
    assert.equal(r1.busy, true);
    assert.ok(!r1.reasons.some(r => /占用率/.test(r)), `空串 BEIMING_GPU_BUSY_UTIL 应回退默认 10%，不应误报占用率：${r1.reasons.join('；')}`);
    assert.ok(r1.reasons.some(r => /空闲显存/.test(r)), `空串 BEIMING_GPU_MIN_FREE_MB 应回退默认 2048 MB，应检出空闲显存不足：${r1.reasons.join('；')}`);
    assert.deepEqual(r1.comfy, { running: 0, pending: 0 }, '应命中带子路径的 /sub/comfy/queue');
    assert.deepEqual(comfy.seen, ['/sub/comfy/queue']);

    // 2) 非数字 / NaN 阈值必须报错，不能静默让阈值失效
    await assert.rejects(
      () => withEnv({ PATH: pathWithFake }, () => checkSharedGpu({
        env: { ...emptyEnv, BEIMING_GPU_BUSY_UTIL: 'not-a-number', BEIMING_GPU_MIN_FREE_MB: '0' },
      })),
      err => err instanceof RenderError && err.code === 'usage.bad-value' && err.exitCode === 2,
    );
    await assert.rejects(
      () => withEnv({ PATH: pathWithFake }, () => checkSharedGpu({
        env: { ...emptyEnv, BEIMING_GPU_BUSY_UTIL: '100', BEIMING_GPU_MIN_FREE_MB: 'NaN' },
      })),
      err => err instanceof RenderError && err.code === 'usage.bad-value' && err.exitCode === 2,
    );
  } finally {
    await comfy.close();
    fs.rmSync(fakeNv, { recursive: true, force: true });
  }
});

test('guardGpu：共享 GPU 忙且传入已中止的 AbortSignal 时立即按 signal.reason 中止，不空等 15 秒', async () => {
  const emptyBin = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-guard-abort-'));
  const comfy = await startComfyServer((req, res) => {
    if (req.url === '/queue') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ queue_running: [[1, 'busy']], queue_pending: [] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  try {
    const ac = new AbortController();
    const abortReason = new RenderError('signal.sigterm', '收到终止信号');
    ac.abort(abortReason);

    const t0 = Date.now();
    await withEnv({ PATH: emptyBin, COMFY_URL: comfy.baseUrl }, async () => {
      await assert.rejects(
        () => guardGpu({ wait: true, timeoutMs: 100, signal: ac.signal }),
        err => {
          assert.equal(err, abortReason, `应立即以原中止原因拒绝：${err?.code || err?.message}`);
          return true;
        },
      );
    });
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 1000, `已中止的信号不应等待 15 秒轮询（实际耗时 ${elapsed}ms）`);
    assert.equal(getEventListeners(ac.signal, 'abort').length, 0);
  } finally {
    await comfy.close();
    fs.rmSync(emptyBin, { recursive: true, force: true });
  }
});
