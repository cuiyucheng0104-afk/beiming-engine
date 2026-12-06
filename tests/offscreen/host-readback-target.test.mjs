// 离屏出片 · 宿主读回的是「画之前选定的那个渲染目标」：作品在 render() 里改 depthBuffer 也不能读到另一个没画过的目标。
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadGpu } from '../../engine/offscreen/load.mjs';
import { createHost } from '../../engine/offscreen/host.mjs';

let gpu = null, skipGpu = null;
try {
  gpu = await loadGpu();
  (await createHost({ gpu, width: 16, height: 16, fps: 24 })).dispose();
} catch (e) {
  skipGpu = e.message;
}

test('作品在 render() 里把 depthBuffer 改成 false：renderFrame / renderFrameYuv / stepFrame + readFrame 都读回刚画的那一帧', { skip: skipGpu ?? false }, async () => {
  const host = await createHost({ gpu, width: 16, height: 16, fps: 24 });
  try {
    const flip = () => ({
      render() {
        host.renderer.setClearColor(0xffffff, 1);
        host.renderer.clear();
        this.depthBuffer = false;   // 画完才改：重选目标会选到没画过的无深度目标
      },
    });
    const white = px => px[0] > 200 && px[1] > 200 && px[2] > 200;
    assert.ok(white(await host.renderFrame(flip(), 0)), 'renderFrame');
    assert.ok((await host.renderFrameYuv(flip(), 1))[0] > 200, 'renderFrameYuv 亮度');
    const w = flip();
    host.stepFrame(w, 2);
    assert.ok(white(await host.readFrame(w, 'rgba')), 'stepFrame + readFrame');
  } finally {
    await host.dispose();
  }
});
