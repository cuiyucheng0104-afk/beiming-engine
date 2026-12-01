// 已上锁 measured 卡的缺陷复现用例（预期失败 / todo）：
// 下列卡片均位于 fire-breath/film.lock 中且处于 M4 V15 复核晋升的 measured 状态。
// 按卡文件契约（CF §5.6、status.mjs checkVersionBump / verifyStatusUpdateAuthor），修改实现文件必须升版本，
// 并由独立复核方重做 1920×1080 实测负对照与晋升后才能重签 film.lock；实现方不得自行改 status 或跳过实测晋升。
// 因此不在任何已上锁卡目录内改动实现，而是在卡目录之外保留复现测试并标为预期失败（todo），不污染任何卡目录哈希。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import * as THREE from 'three';
import { create as createHeightFog } from './atmosphere/height-fog/three.js';
import { compileRail } from './motion/sweep-body/index.mjs';
import { evaluate as evaluateBreath } from './particle/fx-breath/index.mjs';
import { create as createGradeComp, evaluate as evaluateGradeComp } from './post/grade-cl/comp.mjs';
import { create as createGradeThree } from './post/grade-cl/three.js';
import { create as createLensFx } from './post/lens-fx/three.js';
import { create as createPxLod } from './shading/px-lod/three.js';
import { create as createThinLine } from './shading/thin-line/three.js';
import { evaluate as evaluateBake } from './time/bake/index.mjs';
import { evaluate as evaluatePostState } from './time/fx-post-state/index.mjs';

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

test(
  'fx.post-state（预期失败）：parseFps 应拒绝无斜杠小数串与非整数分数串，且默认帧率应与 24/1 统一',
  { todo: 'fx.post-state 为已上锁 measured 卡（fire-breath/film.lock），修改实现需升版本并由复核方重做负对照晋升与重签锁文件' },
  () => {
    for (const badFps of ['29.97', '24', '24.5/1']) {
      assert.throws(
        () => evaluatePostState({ fps: badFps }, {}, 0, 0),
        (err) => err?.code === 'usage.bad-argument',
        `fx.post-state 应拒绝非规范有理数帧率串 ${JSON.stringify(badFps)}`,
      );
    }
    const atDefault = evaluatePostState({}, { fadeInSec: 1 }, 24, 0);
    const at24 = evaluatePostState({ fps: '24/1' }, { fadeInSec: 1 }, 24, 0);
    assert.deepEqual(atDefault, at24, '未传 inputs.fps 时默认帧率应按 24/1 计算而非 60/1');
  },
);

test(
  'time.bake（预期失败）：parseFps 应拒绝零分子 0/1 与前导零帧率串，且默认帧率应与 24/1 统一',
  { todo: 'time.bake 为已上锁 measured 卡（fire-breath/film.lock），修改实现需升版本并由复核方重做负对照晋升与重签锁文件' },
  () => {
    const spec = {
      durationS: 2.0,
      sampleHz: 24,
      substeps: 1,
      warmupSteps: 0,
      interpolation: 'linear',
      tracks: [
        { id: 'p', lengthM: 1.5, drag: 0.088, damping: 0.3, windBase: [1, 0], gustAmp: 0, gustTimeS: 0 },
      ],
    };
    assert.throws(
      () => evaluateBake({ fps: '0/1', time: 0.5 }, { spec }, 0, 0),
      (err) => err?.code === 'usage.bad-argument',
      'time.bake 应拒绝分子为 0 的帧率串 0/1',
    );
    assert.throws(
      () => evaluateBake({ fps: '024/1' }, { spec }, 24, 0),
      (err) => err?.code === 'usage.bad-argument',
      'time.bake 应拒绝带前导零的帧率串 024/1',
    );
    const outDefault = evaluateBake({}, { spec }, 24, 0);
    assert.equal(outDefault.baked.time, 1, '未传 ctx.fps 时第 24 帧应为 1.0 秒（24/1）而非 0.4 秒（60/1）');
  },
);

test(
  'fx.breath（预期失败）：parseFps 应拒绝零分子 0/1 与前导零帧率串，且默认帧率应与 24/1 统一',
  { todo: 'fx.breath 为已上锁 measured 卡（fire-breath/film.lock），修改实现需升版本并由复核方重做负对照晋升与重签锁文件' },
  () => {
    const spec = { count: 8, seed: 11 };
    assert.throws(
      () => evaluateBreath({ fps: '0/1', time: 0.5 }, { spec }, 0, 0),
      (err) => err?.code === 'usage.bad-argument',
      'fx.breath 应拒绝分子为 0 的帧率串 0/1',
    );
    assert.throws(
      () => evaluateBreath({ fps: '024/1' }, { spec }, 24, 0),
      (err) => err?.code === 'usage.bad-argument',
      'fx.breath 应拒绝带前导零的帧率串 024/1',
    );
    const outDefault = evaluateBreath({}, { spec }, 24, 0);
    const out24 = evaluateBreath({ fps: '24/1' }, { spec }, 24, 0);
    assert.deepEqual(outDefault.particles, out24.particles, '未传 ctx.fps 时默认帧率应按 24/1 计算而非 60/1');
  },
);

function makeSweepRailFixture() {
  const controlPoints = [
    [0, 0, 0],
    [20, 4, 8],
    [40, 8, -8],
    [60, 12, 8],
    [80, 16, 0],
  ];
  const probe = compileRail({ controlPoints, railSampleSpacing: 2 });
  const railS = new Float64Array((probe.n + 1) * 3);
  for (let j = 0; j <= probe.n; j++) {
    railS[j * 3] = 0;
    railS[j * 3 + 1] = 0;
    railS[j * 3 + 2] = 1;
  }
  return { controlPoints, railS };
}

test(
  'motion.sweep-body（预期失败 1/3）：compileRail 传 railS 与 seat 区域且未传 railWOverride 时不得丢弃 railW',
  { todo: 'motion.sweep-body 为已上锁 measured 卡（fire-breath/film.lock），修改实现需升版本并由复核方重做负对照晋升与重签锁文件' },
  () => {
    const { controlPoints, railS } = makeSweepRailFixture();
    const seatOnly = compileRail({
      controlPoints,
      railSampleSpacing: 2,
      zones: [{ kind: 'seat', fromCp: 1, toCp: 3, edge: 2 }],
      railS,
    });
    const seatWithOverride = compileRail({
      controlPoints,
      railSampleSpacing: 2,
      zones: [{ kind: 'seat', fromCp: 1, toCp: 3, edge: 2 }],
      railS,
      railWOverride: seatOnly.railW,
    });
    assert.deepEqual(
      seatOnly.railN,
      seatWithOverride.railN,
      '传 railS 与 seat 区域且未传 railWOverride 时，railN 应与显式传入同值 railWOverride 一致',
    );
  },
);

test(
  'motion.sweep-body（预期失败 2/3）：compileRail 不传 zones 仅传 railWOverride 时 railWOverride 不得失效',
  { todo: 'motion.sweep-body 为已上锁 measured 卡（fire-breath/film.lock），修改实现需升版本并由复核方重做负对照晋升与重签锁文件' },
  () => {
    const { controlPoints, railS } = makeSweepRailFixture();
    const seatOnly = compileRail({
      controlPoints,
      railSampleSpacing: 2,
      zones: [{ kind: 'seat', fromCp: 1, toCp: 3, edge: 2 }],
      railS,
    });
    const overrideOnly = compileRail({
      controlPoints,
      railSampleSpacing: 2,
      railS,
      railWOverride: seatOnly.railW,
    });
    assert.ok(overrideOnly.railW !== null, '无 zones 时传入 railWOverride 仍应生成有效 railW');
  },
);

test(
  'motion.sweep-body（预期失败 3/3）：compileRail 遇到未知 zone.kind 应报错拒绝而非静默落入 railW',
  { todo: 'motion.sweep-body 为已上锁 measured 卡（fire-breath/film.lock），修改实现需升版本并由复核方重做负对照晋升与重签锁文件' },
  () => {
    const { controlPoints } = makeSweepRailFixture();
    assert.throws(
      () => compileRail({
        controlPoints,
        railSampleSpacing: 2,
        zones: [{ kind: 'unknown-kind', fromCp: 1, toCp: 3, edge: 2 }],
      }),
      (err) => err?.code === 'usage.bad-argument',
      'compileRail 遇到未知 zone.kind 应以 usage.bad-argument 拒绝',
    );
  },
);

test(
  'atmo.height-fog（预期失败）：声明 readings:frame-meta 端口的已上锁 measured 卡须实现 Handle.meta()',
  { todo: 'atmo.height-fog 为已上锁 measured 卡（fire-breath/film.lock），修改实现需升版本并由复核方重做负对照晋升与重签锁文件' },
  () => {
    const fog = createHeightFog({ THREE }, {});
    try {
      assert.equal(typeof fog.meta, 'function', 'atmo.height-fog 声明了 readings:frame-meta 端口，Handle 须提供 meta(f)');
      assert.equal(typeof fog.meta(0)?.readings, 'object');
    } finally {
      fog.dispose();
    }
  },
);

test(
  'shade.px-lod（预期失败）：声明 readings:frame-meta 端口的已上锁 measured 卡须实现 Handle.meta()',
  { todo: 'shade.px-lod 为已上锁 measured 卡（fire-breath/film.lock），修改实现需升版本并由复核方重做负对照晋升与重签锁文件' },
  () => {
    const pxLod = createPxLod({ THREE, size: [1920, 1080] }, {});
    try {
      assert.equal(typeof pxLod.meta, 'function', 'shade.px-lod 声明了 readings:frame-meta 端口，Handle 须提供 meta(f)');
      assert.equal(typeof pxLod.meta(0)?.readings, 'object');
    } finally {
      pxLod.dispose();
    }
  },
);

test(
  'shade.thin-line（预期失败）：声明 readings:frame-meta 端口的已上锁 measured 卡须实现 Handle.meta()',
  { todo: 'shade.thin-line 为已上锁 measured 卡（fire-breath/film.lock），修改实现需升版本并由复核方重做负对照晋升与重签锁文件' },
  () => {
    const thinLine = createThinLine({ THREE, size: [1920, 1080] }, {});
    try {
      assert.equal(typeof thinLine.meta, 'function', 'shade.thin-line 声明了 readings:frame-meta 端口，Handle 须提供 meta(f)');
      assert.equal(typeof thinLine.meta(0)?.readings, 'object');
    } finally {
      thinLine.dispose();
    }
  },
);
