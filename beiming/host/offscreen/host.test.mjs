import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openOffscreenHost, probeOffscreenGpu } from './host.mjs';

function makeInput(entry) {
  return {
    film: 'offscreen-lifecycle-probe',
    output: { size: [32, 32], fps: '24/1' },
    shot: {
      id: 's01',
      in: 0,
      out: 2,
      source: 'three',
      host: 'offscreen',
      mode: 'native-code',
      entry,
      colorRef: 'display',
      seed: 7,
    },
  };
}

async function setupOffscreenSpies(t) {
  const probed = await probeOffscreenGpu();
  const THREE = probed.available ? probed.THREE : await import('three-webgpu/webgpu');
  const RendererProto = Object.getPrototypeOf(THREE.WebGPURenderer.prototype);
  const origRendererDispose = RendererProto.dispose;
  const origRendererInit = RendererProto.init;
  const origRendererSetSize = RendererProto.setSize;
  const origRtDispose = THREE.RenderTarget.prototype.dispose;
  const origGpuDesc = globalThis.navigator ? Object.getOwnPropertyDescriptor(globalThis.navigator, 'gpu') : undefined;

  let rendererDisposeCalls = 0;
  let rtDisposeCalls = 0;
  let deviceDestroyCalls = 0;
  let gpuDeviceProto = null;
  let origDeviceDestroy = null;

  if (probed.available) {
    gpuDeviceProto = globalThis.GPUDevice?.prototype ?? null;
    if (!gpuDeviceProto) {
      const sample = await probed.adapter.requestDevice();
      gpuDeviceProto = Object.getPrototypeOf(sample);
      sample.destroy();
    }
    origDeviceDestroy = gpuDeviceProto.destroy;
    gpuDeviceProto.destroy = function spiedDestroy(...args) {
      deviceDestroyCalls++;
      return origDeviceDestroy.apply(this, args);
    };
    RendererProto.dispose = async function spiedDispose(...args) {
      rendererDisposeCalls++;
      return origRendererDispose.apply(this, args);
    };
    THREE.RenderTarget.prototype.dispose = function spiedRtDispose(...args) {
      rtDisposeCalls++;
      return origRtDispose.apply(this, args);
    };
  } else {
    const fakeAdapter = {
      features: new Set(),
      async requestDevice() {
        return {
          destroy() {
            deviceDestroyCalls++;
          },
        };
      },
    };
    Object.defineProperty(globalThis.navigator, 'gpu', {
      configurable: true,
      value: { requestAdapter: async () => fakeAdapter },
    });
    RendererProto.init = async function stubInit() { return this; };
    RendererProto.setSize = function stubSetSize() {};
    RendererProto.dispose = async function stubDispose() { rendererDisposeCalls++; };
    THREE.RenderTarget.prototype.dispose = function stubRtDispose() { rtDisposeCalls++; };
  }

  t.after(() => {
    if (gpuDeviceProto && origDeviceDestroy) gpuDeviceProto.destroy = origDeviceDestroy;
    RendererProto.dispose = origRendererDispose;
    RendererProto.init = origRendererInit;
    RendererProto.setSize = origRendererSetSize;
    THREE.RenderTarget.prototype.dispose = origRtDispose;
    if (!probed.available && origGpuDesc && globalThis.navigator) Object.defineProperty(globalThis.navigator, 'gpu', origGpuDesc);
  });

  return {
    usedRealGpu: probed.available,
    counts: () => ({ rendererDisposeCalls, rtDisposeCalls, deviceDestroyCalls }),
  };
}

test('open 在 import 或 build 抛错时会释放 renderer，并在锁退出后还原 globalThis.self', async (t) => {
  const spies = await setupOffscreenSpies(t);
  const dir = await mkdtemp(join(tmpdir(), 'beiming-offscreen-open-'));
  const prevSelfDesc = Object.getOwnPropertyDescriptor(globalThis, 'self');
  delete globalThis.self;
  t.after(async () => {
    if (prevSelfDesc) Object.defineProperty(globalThis, 'self', prevSelfDesc);
    else delete globalThis.self;
    await rm(dir, { recursive: true, force: true });
  });

  await writeFile(join(dir, 'throw-build.shot.mjs'), 'export function build() { throw new Error("build boom"); }\n');
  await writeFile(join(dir, 'ok.shot.mjs'), `
    export function build({ THREE }) {
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
      return { scene, camera, entities: {}, state() {}, dispose() {} };
    }
  `);

  const host = await openOffscreenHost();
  t.after(() => host.close().catch(() => {}));

  await assert.rejects(() => host.open(makeInput('missing.shot.mjs'), { filmDir: dir }));
  assert.equal(Object.hasOwn(globalThis, 'self'), false, 'import 失败后不得遗留 globalThis.self');
  assert.equal(spies.counts().rendererDisposeCalls, 1, 'import 失败必须释放 renderer');

  const sentinel = { tag: 'existing-self' };
  globalThis.self = sentinel;
  await assert.rejects(() => host.open(makeInput('throw-build.shot.mjs'), { filmDir: dir }), /build boom/);
  assert.equal(globalThis.self, sentinel, 'build 失败后必须还原原有的 globalThis.self');
  assert.equal(spies.counts().rendererDisposeCalls, 2, 'build 失败必须释放 renderer');

  const session = await host.open(makeInput('ok.shot.mjs'), { filmDir: dir });
  assert.equal(globalThis.self, sentinel, 'open 成功后也必须还原原有的 globalThis.self');
  await session.close();
  assert.equal(spies.counts().rendererDisposeCalls, 3);
});

test('session.close 与 host.close 在 loaded.dispose 抛错时仍释放 rt、renderer、其余会话并销毁 device', async (t) => {
  const spies = await setupOffscreenSpies(t);
  const dir = await mkdtemp(join(tmpdir(), 'beiming-offscreen-close-'));
  const prevSelfDesc = Object.getOwnPropertyDescriptor(globalThis, 'self');
  t.after(async () => {
    if (prevSelfDesc) Object.defineProperty(globalThis, 'self', prevSelfDesc);
    else delete globalThis.self;
    await rm(dir, { recursive: true, force: true });
  });

  await writeFile(join(dir, 'throw-dispose.shot.mjs'), `
    export function build({ THREE }) {
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
      return {
        scene,
        camera,
        entities: {},
        state() {},
        dispose() { throw new Error('dispose boom'); },
      };
    }
  `);
  await writeFile(join(dir, 'track-dispose.shot.mjs'), `
    export let closedCount = 0;
    export function build({ THREE }) {
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
      return {
        scene,
        camera,
        entities: {},
        state() {},
        dispose() { closedCount++; },
      };
    }
  `);

  const host = await openOffscreenHost();
  await host.open(makeInput('throw-dispose.shot.mjs'), { filmDir: dir });
  await host.open(makeInput('track-dispose.shot.mjs'), { filmDir: dir });

  await assert.rejects(() => host.close(), /dispose boom/);
  const c = spies.counts();
  assert.equal(c.rtDisposeCalls, 2, 'dispose 抛错后仍应释放两个会话的 rt');
  assert.equal(c.rendererDisposeCalls, 2, 'dispose 抛错后仍应释放两个会话的 renderer');
  assert.equal(c.deviceDestroyCalls, 1, 'session.close 抛错后仍应调用 device.destroy');
});
