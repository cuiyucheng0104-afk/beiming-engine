// A 路线自测页（lab/）与模版（routes/a-webgl/template/）边界缺陷回归测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { frameOf, heldTime, hold } from '../../engine/core/clock.js';
import { BASE_VIEWS, baseExtra, pickView, eyeCloseup, frameTimes, lerpN } from '../../lab/kun_bench.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function runLabPage(relPath, search, { extraBindings = {} } = {}) {
  const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
  const body = src.replace(/^\s*import\s+[^\n]+\n/gm, '');
  const pipelineCalls = [];
  const docAppended = [];
  const win = { DUR: 0, READY: false, render: null };
  const loc = { search };
  const doc = {
    body: { appendChild: el => docAppended.push(el) },
    createElement: () => ({
      width: 0, height: 0,
      getContext: () => new Proxy({}, {
        get: (_o, k) => (k === 'canvas' ? { width: 1280, height: 720 } : () => {}),
        set: () => true,
      }),
    }),
  };
  let capturedCamera = null;
  let capturedLookAt = null;
  class SpyPerspectiveCamera extends THREE.PerspectiveCamera {
    lookAt(x, y, z) {
      capturedLookAt = typeof x === 'number' ? [x, y, z] : [x.x, x.y, x.z];
      return super.lookAt(x, y, z);
    }
  }
  const fakeKun = {
    group: new THREE.Group(),
    outlineMeshes: [],
    fins: [],
    wings: [],
    ribbons: [],
    debug: {
      timings: {},
      counts: {},
      pattern: { band: { width: 16, height: 8 }, zone: {}, jade: {}, groove: {} },
      PRM: { Ux: () => 0, st: () => 0, sb: () => 0 },
      PAT: { K: 1, smax: 1 },
      finFields: { pec: { width: 16, height: 8 } },
    },
    fitShadow() {},
    eyeWorld(v) { return v.set(10, 20, 30); },
    setPose() {},
  };
  const bindings = {
    THREE: { ...THREE, PerspectiveCamera: SpyPerspectiveCamera },
    innerWidth: 1280,
    innerHeight: 720,
    window: win,
    document: doc,
    location: loc,
    console: { warn() {}, log() {}, error() {} },
    PALETTE: { ink: '#2a2d52' },
    setToonGlobals() {},
    heldTime,
    frameOf,
    hold,
    createKun: () => fakeKun,
    labRenderer: () => ({ renderer: {}, W: 1280, H: 720, RW: 1280, RH: 720 }),
    kunStats() {},
    keyLight: () => ({ key: {} }),
    BASE_VIEWS,
    baseExtra,
    pickView,
    eyeCloseup,
    frameTimes,
    lerpN,
    labPixelRatio: () => 1,
    labPipeline: async opts => {
      pipelineCalls.push(opts);
      return {
        post: true,
        skyCover() {},
        draw({ camera }) { capturedCamera = camera; },
      };
    },
    ...extraBindings,
  };
  const keys = Object.keys(bindings);
  const runner = new AsyncFunction(...keys, body);
  const promise = runner(...keys.map(k => bindings[k]));
  return {
    promise,
    win,
    pipelineCalls,
    docAppended,
    getCamera: () => capturedCamera,
    getLookAt: () => capturedLookAt,
  };
}

test('lab/kun_peng.js：传 ?cam=... 自由机位参数时必须选中 EXTRA.custom，不静默回退默认机位', async () => {
  const run = runLabPage('lab/kun_peng.js', '?test=kun_peng&cam=100,200,300&at=10,20,30&fov=45');
  await run.promise;
  assert.equal(run.win.READY, true);
  run.win.render(0);
  const cam = run.getCamera();
  assert.deepEqual(cam.position.toArray(), [100, 200, 300], '传 ?cam= 时机位应使用自定义坐标而非默认 BASE_VIEWS[0]');
  assert.deepEqual(run.getLookAt(), [10, 20, 30]);
  assert.equal(cam.fov, 45);
});

test('lab/kun_peng.js：同时传 ?view=hero&cam=... 时保留显式 view 优先级，未知 view 维持主干回退默认机位', async () => {
  // 1. 同时传 view=hero 与 cam：显式固定机位 hero 优先，旧链接不切到自由机位
  const both = runLabPage('lab/kun_peng.js', '?test=kun_peng&view=hero&cam=100,200,300&at=10,20,30&fov=45');
  await both.promise;
  assert.equal(both.win.READY, true);
  both.win.render(0);
  const camHero = both.getCamera();
  assert.deepEqual(camHero.position.toArray(), [120, -60, -700], '同时传 view=hero 与 cam 时应保留 hero 固定机位');
  assert.deepEqual(both.getLookAt(), [-70, 50, 0]);
  assert.equal(camHero.fov, 40);

  // 2. 传未知 view（无论是否带 cam）均维持主干回退 BASE_VIEWS[0] 的行为
  for (const qs of ['?test=kun_peng&view=unknown&cam=100,200,300', '?test=kun_peng&view=unknown']) {
    const unk = runLabPage('lab/kun_peng.js', qs);
    await unk.promise;
    assert.equal(unk.win.READY, true);
    unk.win.render(0);
    assert.deepEqual(unk.getCamera().position.toArray(), [-20, -95, -1010], `${qs} 应回退默认 BASE_VIEWS[0]`);
  }
});

test('lab/kun_refine.js：只传 ?cam=x,y,z 省略 &at= 时默认看向 [0,0,0]，不抛 TypeError', async () => {
  const run = runLabPage('lab/kun_refine.js', '?test=kun_refine&cam=120,240,-360');
  await run.promise;
  assert.equal(run.win.READY, true);
  run.win.render(0);
  const cam = run.getCamera();
  assert.deepEqual(cam.position.toArray(), [120, 240, -360]);
  assert.deepEqual(run.getLookAt(), [0, 0, 0]);
});

test('lab/kun_bronze.js：?dbg=id 等 3D 后期调试视图应进入 labPipeline，只有 pattern/fins 走 2D 分支', async () => {
  // 1. dbg=id 不得被 2D 纹样/鳍距离场分支劫持
  const run3d = runLabPage('lab/kun_bronze.js', '?test=kun_bronze&dbg=id');
  await Promise.race([run3d.promise, new Promise(r => setTimeout(r, 50))]);
  assert.equal(run3d.pipelineCalls.length, 1, '?dbg=id 必须进入 3D 后期管线 labPipeline');
  assert.equal(run3d.pipelineCalls[0].q.get('dbg'), 'id');
  assert.equal(run3d.win.READY, true);

  // 2. dbg=pattern 与 dbg=fins 仍走 2D 分支（设 READY=true 且不进 labPipeline）
  for (const mode of ['pattern', 'fins']) {
    const run2d = runLabPage('lab/kun_bronze.js', `?test=kun_bronze&dbg=${mode}`);
    // 2D 分支故意 await new Promise(() => {}) 挂起，检查微任务后 READY 与 pipelineCalls
    await new Promise(r => setTimeout(r, 10));
    assert.equal(run2d.win.READY, true, `?dbg=${mode} 应走 2D 分支并置 READY`);
    assert.equal(run2d.pipelineCalls.length, 0, `?dbg=${mode} 不应进入 3D labPipeline`);
  }
});

test('routes/a-webgl/template/world.js 与 main.js：fetch plates.json / film.json 非 2xx 时显式报 HTTP 状态错', async () => {
  // template/world.js 的相对导入按 films/<名>/ 深度编写，按文件尾真实源码构造 plateMeta 进行隔离测试
  const worldSrc = fs.readFileSync(path.join(ROOT, 'routes/a-webgl/template/world.js'), 'utf8');
  const marker = 'const PLATES = new URL(';
  const idx = worldSrc.indexOf(marker);
  assert.ok(idx >= 0, '应能定位 world.js 的底板加载段');
  const tail = worldSrc.slice(idx)
    .replace(/import\.meta\.url/g, JSON.stringify('http://127.0.0.1:8080/films/demo/world.js'))
    .replace(/export\s+async\s+function\s+/g, 'async function ');
  const buildPlateHelpers = new AsyncFunction('THREE', 'fetch', `${tail}\nreturn { plateMeta, loadPlate };`);
  const fakeFetch = async () => ({
    ok: false,
    status: 404,
    json: async () => { throw new SyntaxError('Unexpected token <'); },
  });
  const { plateMeta } = await buildPlateHelpers(THREE, fakeFetch);
  await assert.rejects(() => plateMeta('sky_dawn'), /HTTP 404/);

  // 核对 template/main.js 对 film.json 的 fetch 同样检查 res.ok
  const mainSrc = fs.readFileSync(path.join(ROOT, 'routes/a-webgl/template/main.js'), 'utf8');
  assert.doesNotMatch(mainSrc, /await\s*\(\s*await\s+fetch\([^)]*film\.json[^)]*\)\s*\)\.json\(\)/, 'main.js 读取 film.json 前应检查响应 res.ok');
});
