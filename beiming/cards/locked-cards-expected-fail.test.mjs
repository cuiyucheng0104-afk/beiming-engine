// 已上锁 measured 卡的缺陷复现用例（预期失败 / todo）：
// atmo.height-fog、post.grade-cl、post.lens-fx 均位于 fire-breath/film.lock 中且处于 M4 V15 复核晋升的 measured 状态。
// 按卡文件契约（CF §5.6、status.mjs checkVersionBump / verifyStatusUpdateAuthor），修改实现文件必须升版本，
// 并由独立复核方重做 1920×1080 实测负对照与晋升后才能重签 film.lock；实现方不得自行改 status 或跳过实测晋升。
// 因此本分支撤回三张卡的实现改动，在卡目录之外保留复现测试并标为预期失败（todo），不污染任何卡目录哈希。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import * as THREE from 'three';
import { create as createHeightFog } from './atmosphere/height-fog/three.js';
import { create as createGradeComp, evaluate as evaluateGradeComp } from './post/grade-cl/comp.mjs';
import { create as createGradeThree } from './post/grade-cl/three.js';
import { create as createLensFx } from './post/lens-fx/three.js';

const sha = (buf) => createHash('sha256').update(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)).digest('base64');

test(
  'atmo.height-fog（预期失败）：apply 无覆盖或部分覆盖时须基于不可变初值全量重置，不残留前帧状态',
  { todo: 'atmo.height-fog 为已上锁 measured 卡，修改实现需升版本并由复核方重做负对照晋升与重签 film.lock' },
  () => {
    const handle = createHeightFog(
      { THREE },
      { heightScale: 28, mistDensity: 0.0023, airDensity: 0.0006, sunLit: 0.85, dusk: 0.15 },
    );
    const baseEval = handle.evaluate([0.5, 0.3, 0.2], [0, 40, -150], [0, 15, 0]);

    handle.apply(10, 0, {
      flash: 2.0,
      dusk: 0.9,
      gloom: 0.7,
      heightScale: 12,
      sunDir: [0, 1, 0],
      sunColor: [0.4, 0.5, 0.6],
      phaseMode: 'hg',
    });
    assert.equal(handle.uniforms.uFogEnv.value.w, 2.0);
    assert.equal(handle.uniforms.uFogEnv.value.y, 0.9);
    assert.equal(handle.uniforms.uFogSunCol.value.w, 1);

    handle.apply(0, 0);
    assert.equal(handle.uniforms.uFogEnv.value.w, 0, 'apply(0, 0) 后 flash 必须复位为 0');
    assert.equal(handle.uniforms.uFogEnv.value.y, 0.15, 'apply(0, 0) 后 dusk 必须复位为初值 0.15');
    assert.equal(handle.uniforms.uFogEnv.value.z, 0, 'apply(0, 0) 后 gloom 必须复位为 0');
    assert.equal(handle.uniforms.uFogSunCol.value.w, 0, 'apply(0, 0) 后 phaseMode 必须复位为 power');
    const afterReset = handle.evaluate([0.5, 0.3, 0.2], [0, 40, -150], [0, 15, 0]);
    assert.deepEqual(afterReset.color, baseEval.color, 'apply(0, 0) 后 evaluate 结果必须与初始逐位一致');

    handle.apply(10, 0, { flash: 1.5 });
    handle.apply(11, 0, { gloom: 0.4 });
    assert.equal(handle.uniforms.uFogEnv.value.w, 0, '部分状态覆盖不得残留前帧 flash');
    assert.equal(handle.uniforms.uFogEnv.value.z, 0.4);
    handle.dispose();
  },
);

test(
  'post.grade-cl（预期失败）：apply 全量重置、ditherMode 切回恢复颗粒与有理数字符串 fps 24/1 解析',
  { todo: 'post.grade-cl 为已上锁 measured 卡，修改实现需升版本并由复核方重做负对照晋升与重签 film.lock' },
  () => {
    const w = 16;
    const h = 16;
    const hdr = new Float32Array(w * h * 4);
    const bloom = new Float32Array(w * h * 4);
    for (let i = 0; i < hdr.length; i += 4) {
      const p = i / 4;
      hdr[i] = 0.2 + (p % w) / w;
      hdr[i + 1] = 0.15 + Math.floor(p / w) / h;
      hdr[i + 2] = 0.3;
      hdr[i + 3] = 1;
      bloom[i] = 0.5;
      bloom[i + 1] = 0.3;
      bloom[i + 2] = 0.1;
      bloom[i + 3] = 1;
    }

    const baseline = createGradeComp({ fps: 60 }, { exposure: 1.1, vignette: 0.42, grain: 0.018 });
    baseline.apply(0, 0);
    const baseF0 = baseline.object.grade({ color: hdr, bloom }, [w, h]);
    baseline.dispose();

    const compHandle = createGradeComp({ fps: 60 }, { exposure: 1.1, vignette: 0.42, grain: 0.018 });
    compHandle.apply(10, 0, { flash: 4, exposure: 1.8 });
    assert.notEqual(sha(compHandle.object.grade({ color: hdr, bloom }, [w, h])), sha(baseF0));
    compHandle.apply(0, 0);
    assert.deepEqual(
      compHandle.object.grade({ color: hdr, bloom }, [w, h]),
      baseF0,
      'comp.mjs 回到第 0 帧无覆盖状态时不得残留上一帧 flash/exposure',
    );
    compHandle.dispose();

    const compRational = createGradeComp({ fps: '24/1' }, { exposure: 1.1, vignette: 0.42, grain: 0.018 });
    compRational.apply(12, 0);
    const rationalOut = compRational.object.grade({ color: hdr, bloom }, [w, h]);
    const expectedHalfSec = evaluateGradeComp(
      { color: hdr, bloom },
      { exposure: 1.1, vignette: 0.42, grain: 0.018, time: 0.5 },
      [w, h],
    );
    assert.deepEqual(rationalOut, expectedHalfSec, "comp.mjs 应按 '24/1' 计算第 12 帧为 0.5 秒");
    compRational.dispose();

    const threeHandle = createGradeThree({ THREE, size: [1920, 1080], fps: '24/1' }, { exposure: 1.1, grain: 0.024, ditherMode: 'hash' });
    threeHandle.apply(12, 0, { flash: 4, exposure: 1.6, kick: 0.7, ditherMode: 'none' });
    assert.equal(threeHandle.uniforms.uTime.value, 0.5, "three.js 应按 '24/1' 计算 uTime");
    threeHandle.apply(0, 0);
    assert.equal(threeHandle.uniforms.uFlash.value, 0, 'three.js apply(0, 0) 必须把 uFlash 复位为初值 0');
    assert.equal(threeHandle.uniforms.uExp.value, 1.1, 'three.js apply(0, 0) 必须把 uExp 复位为初值 1.1');
    assert.equal(threeHandle.uniforms.uGrain.value, 0.024, 'three.js apply(0, 0) 必须恢复初始颗粒强度');
    threeHandle.setState({ ditherMode: 'none' });
    threeHandle.setState({ ditherMode: 'hash' });
    assert.equal(threeHandle.uniforms.uGrain.value, 0.024, "从 ditherMode:'none' 切回 'hash' 后 uGrain 必须恢复");
    threeHandle.dispose();
  },
);

test(
  'post.lens-fx（预期失败）：apply 无覆盖或部分覆盖时须基于不可变初值全量重置，不残留前帧状态',
  { todo: 'post.lens-fx 为已上锁 measured 卡，修改实现需升版本并由复核方重做负对照晋升与重签 film.lock' },
  () => {
    const handle = createLensFx({ THREE, size: [1280, 720] }, { caBase: 0.004 });
    handle.apply(10, 0, { kick: 0.9, fringe: 0.6, shake: 0.3, ring: { x: 0.3, y: 0.4, radius: 0.25, strength: 0.03 } });
    assert.equal(handle.isActive(), true);
    assert.equal(handle.uniforms.uKick.value, 0.9);
    assert.equal(handle.uniforms.uRing.value.w, 0.03);

    handle.apply(0, 0);
    assert.equal(handle.uniforms.uKick.value, 0, 'apply(0, 0) 后 uKick 必须恢复初值 0');
    assert.equal(handle.uniforms.uFringe.value, 0, 'apply(0, 0) 后 uFringe 必须恢复初值 0');
    assert.equal(handle.uniforms.uShake.value, 0, 'apply(0, 0) 后 uShake 必须恢复初值 0');
    assert.equal(handle.uniforms.uRing.value.w, 0, 'apply(0, 0) 后 uRing.w 必须恢复初值 0');
    assert.equal(handle.uniforms.uCaBase.value, 0.004, 'apply(0, 0) 后 uCaBase 必须保留创建初值 0.004');

    handle.apply(10, 0, { kick: 0.9 });
    handle.apply(11, 0, { fringe: 0.5 });
    assert.equal(handle.uniforms.uKick.value, 0, '部分状态覆盖不得残留前帧 kick');
    assert.equal(handle.uniforms.uFringe.value, 0.5);
    handle.dispose();
  },
);
