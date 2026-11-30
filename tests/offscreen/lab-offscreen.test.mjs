// 离屏预览工作台（lab/offscreen/index.html）回归：
//   1. 调试视图通过 __LOOKDEV.debug 传给离屏后期管线（与 engine/offscreen/tsl/look.js 读 p.debug 一致）；
//   2. 播放循环与单帧跳转/重绘共享渲染锁时不丢帧、不假死。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePreviewWork, extractWorkQuery } from '../../engine/offscreen/preview.js';
import { mergeParams } from '../../engine/style/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HTML_PATH = path.join(ROOT, 'lab/offscreen/index.html');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function makeEl(id = '', tagName = 'DIV') {
  const listeners = new Map();
  const classes = new Set();
  return {
    id,
    tagName,
    value: '',
    max: '',
    textContent: '',
    title: '',
    className: '',
    style: {},
    children: [],
    classList: {
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) classes.add(name);
        else classes.delete(name);
      },
      contains(name) { return classes.has(name); },
    },
    appendChild(child) { this.children.push(child); return child; },
    getContext() { return {}; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, ev = {}) {
      for (const fn of listeners.get(type) || []) fn(ev);
    },
    click() { this.dispatch('click', {}); },
  };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function flushMicrotasks(n = 8) {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

async function bootWorkbench(search, { onShow } = {}) {
  const html = fs.readFileSync(HTML_PATH, 'utf8');
  const scriptMatch = /<script type="module">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(scriptMatch, 'lab/offscreen/index.html 应包含模块脚本');
  // 去掉顶部 3 行静态 import，保留完整工作台脚本正文直接执行
  const body = scriptMatch[1].replace(/^\s*import\s+[^\n]+\n/gm, '');

  const els = new Map();
  const getEl = id => {
    if (!els.has(id)) els.set(id, makeEl(id, id === 'selDbg' ? 'SELECT' : id === 'scrub' ? 'INPUT' : 'DIV'));
    return els.get(id);
  };
  const winListeners = new Map();
  const win = {
    READY: false,
    PREVIEW_ERROR: null,
    previewPlayer: null,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
  };
  const doc = {
    title: '',
    getElementById: getEl,
    createElement: tag => makeEl('', String(tag).toUpperCase()),
  };
  const loc = {
    href: `http://127.0.0.1:8080/lab/offscreen/index.html${search}`,
    search,
  };
  const filmMeta = {
    title: '测试片',
    output: { width: 1920, height: 1080, fps: 24, frameCount: 48 },
    shots: [{ id: 'S1', in: 0, out: 24 }, { id: 'S2', in: 24, out: 48 }],
    events: [{ id: 'ev1', frame: 12 }],
  };
  const fakeFetch = async () => ({ ok: true, json: async () => filmMeta });

  const calls = [];
  const host = {
    async load() { return { id: 'work' }; },
    show(work, frame, ctx2d) {
      const rec = { frame, lookdev: globalThis.__LOOKDEV ? { ...globalThis.__LOOKDEV } : null };
      calls.push(rec);
      if (onShow) return onShow(rec, work, frame, ctx2d);
      return Promise.resolve(calls.length * 10);
    },
  };
  const createPreviewHost = async () => host;

  const runner = new AsyncFunction(
    'THREE', 'TSL', 'createPreviewHost', 'resolvePreviewWork', 'extractWorkQuery',
    'window', 'document', 'location', 'fetch',
    body,
  );
  const bootPromise = runner(
    {}, {}, createPreviewHost,
    v => resolvePreviewWork(v, loc.href),
    extractWorkQuery,
    win, doc, loc, fakeFetch,
  );
  return { html, win, els, getEl, calls, bootPromise };
}

test('离屏预览工作台调试视图写入 __LOOKDEV.debug，与离屏后期管线读取键名一致', async () => {
  const prevLookdev = globalThis.__LOOKDEV;
  delete globalThis.__LOOKDEV;
  try {
    // 1. 初始 URL 带 ?dbg=id 时写入 __LOOKDEV.debug，合并后期参数后 p.debug 生效
    const { html, win, getEl, calls, bootPromise } = await bootWorkbench('?work=/films/chendu/offscreen.mjs&f=10&dbg=id');
    await bootPromise;
    assert.equal(win.PREVIEW_ERROR, null);
    assert.equal(win.READY, true);
    assert.deepEqual(globalThis.__LOOKDEV, { debug: 'id' });
    assert.equal(mergeParams({ t: 0 }, globalThis.__LOOKDEV).debug, 'id');
    assert.deepEqual(calls.at(-1).lookdev, { debug: 'id' });
    assert.match(html, /title="[^"]*__LOOKDEV\.debug[^"]*"/, '调试视图下拉框提示应指向 __LOOKDEV.debug');
    assert.doesNotMatch(html, /__LOOKDEV\.debugView/, '下拉框提示不应残留无效键名 debugView');

    // 2. 下拉框切换调试视图与切回成片
    const selDbg = getEl('selDbg');
    selDbg.value = 'line';
    selDbg.dispatch('change');
    await flushMicrotasks();
    assert.deepEqual(globalThis.__LOOKDEV, { debug: 'line' });
    assert.deepEqual(calls.at(-1).lookdev, { debug: 'line' });

    selDbg.value = '';
    selDbg.dispatch('change');
    await flushMicrotasks();
    assert.equal(globalThis.__LOOKDEV, null);

    // 3. previewPlayer.setDebugView 接口写入 __LOOKDEV.debug 并在置空时清零
    await win.previewPlayer.setDebugView('edge');
    assert.deepEqual(globalThis.__LOOKDEV, { debug: 'edge' });
    assert.deepEqual(calls.at(-1).lookdev, { debug: 'edge' });

    await win.previewPlayer.setDebugView('');
    assert.equal(globalThis.__LOOKDEV, null);
    assert.equal(calls.at(-1).lookdev, null);
  } finally {
    if (prevLookdev === undefined) delete globalThis.__LOOKDEV;
    else globalThis.__LOOKDEV = prevLookdev;
  }
});

test('离屏预览工作台播放中途单步切帧：当前帧渲染结束后必须续画新目标帧，不丢失待跳转帧', async () => {
  const prevLookdev = globalThis.__LOOKDEV;
  delete globalThis.__LOOKDEV;
  const pending = [];
  try {
    const { win, getEl, calls, bootPromise } = await bootWorkbench('?work=/films/chendu/offscreen.mjs', {
      onShow() {
        const d = deferred();
        pending.push(d);
        return d.promise;
      },
    });
    await flushMicrotasks();
    // 首帧（READY 前）
    assert.equal(calls.length, 1);
    assert.equal(calls[0].frame, 0);
    pending.shift().resolve(10);
    await bootPromise;
    await flushMicrotasks();

    // 此时播放循环已在渲第 0 帧（在途，busy = true）
    assert.equal(calls.length, 2);
    assert.equal(calls[1].frame, 0);
    const inFlight = pending.shift();

    // 播放中点击 +1 帧（setPlaying(false) + seek(1)）
    getEl('btnNext').click();
    assert.equal(win.previewPlayer.isPlaying(), false);
    assert.equal(win.previewPlayer.getFrame(), 1);

    // 在途的第 0 帧完成，应立即续画新目标第 1 帧而不是停留在旧第 0 帧画面
    inFlight.resolve(20);
    await flushMicrotasks();
    assert.equal(calls.length, 3, '播放中单步切帧后，旧帧完成时必须续画新目标帧');
    assert.equal(calls[2].frame, 1);

    pending.shift().resolve(30);
    await flushMicrotasks();
    assert.equal(pending.length, 0);
  } finally {
    while (pending.length) pending.shift().resolve(999);
    if (prevLookdev === undefined) delete globalThis.__LOOKDEV;
    else globalThis.__LOOKDEV = prevLookdev;
  }
});

test('离屏预览工作台暂停态慢帧期间点播放：当前帧结束后必须自动续接播放循环，不假死', async () => {
  const prevLookdev = globalThis.__LOOKDEV;
  delete globalThis.__LOOKDEV;
  const pending = [];
  try {
    const { win, getEl, calls, bootPromise } = await bootWorkbench('?work=/films/chendu/offscreen.mjs&f=5', {
      onShow() {
        const d = deferred();
        pending.push(d);
        return d.promise;
      },
    });
    await flushMicrotasks();
    // 暂停态初始帧 5
    assert.equal(calls.length, 1);
    assert.equal(calls[0].frame, 5);
    pending.shift().resolve(10);
    await bootPromise;

    // 发起一次慢帧跳转（帧 6 在途，busy = true）
    const seekPromise = win.previewPlayer.seek(6);
    await flushMicrotasks();
    assert.equal(calls.length, 2);
    assert.equal(calls[1].frame, 6);
    const slowDraw = pending.shift();

    // 慢帧尚未结束时点击播放
    getEl('btnPlay').click();
    assert.equal(win.previewPlayer.isPlaying(), true);

    // 慢帧完成后，播放循环必须自动续接并继续渲染推进帧号
    slowDraw.resolve(100);
    await flushMicrotasks();
    assert.ok(calls.length >= 3, '暂停态慢帧结束后，已切到播放态时必须自动续接播放循环');
    assert.equal(pending.length, 1);

    // 再推进两帧（每帧 50ms > 1000/24ms），确认帧号真实前进
    pending.shift().resolve(150);
    await flushMicrotasks();
    assert.ok(win.previewPlayer.getFrame() > 6, '续接播放循环后应随时间戳推进帧号');

    // 停播并清理在途渲染
    win.previewPlayer.setPlaying(false);
    while (pending.length) pending.shift().resolve(200);
    await seekPromise;
    await flushMicrotasks();
  } finally {
    while (pending.length) pending.shift().resolve(999);
    if (prevLookdev === undefined) delete globalThis.__LOOKDEV;
    else globalThis.__LOOKDEV = prevLookdev;
  }
});
