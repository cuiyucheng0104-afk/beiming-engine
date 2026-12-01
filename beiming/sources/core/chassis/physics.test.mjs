// 北冥 · physics.mjs 的几项读数（法线贴图、实例镜像）。要编好的渲染程序与显卡，
// physics.mjs 那几项另要上游的缓存（out/chassis/upstream-*）；缺了跳过并写明原因。BEIMING_CHASSIS_E2E=1 时现编、渲不出来算失败。
import assert from 'node:assert/strict';
import process from 'node:process';
import { test } from 'node:test';
import { ensureUpstream } from './build.mjs';
import { renderer } from './glow.mjs';
import { measure } from './physics.mjs';

function upstream(t) {
  try {
    ensureUpstream({ allowFetch: false });
    return true;
  } catch (e) {
    if (process.env.BEIMING_CHASSIS_E2E === '1') throw e;
    t.skip(`没有上游的缓存：${e.message}`);
    return false;
  }
}

for (const [name, tol, why] of [
  ['tangentMirror', 1e-3, '带切线的模型镜像之后法线贴图沿 V 的凹凸反相（修之前 2.14）'],
  ['mirror', 1e-3, '同一网格的镜像实例'],
]) {
  test(`物理读数 ${name}：${why}`, { timeout: 900_000 }, async (t) => {
    const bin = renderer(t);
    if (!bin || !upstream(t)) return;
    for (const sw of [false, true]) {
      const r = (await measure(bin, [name], { env: sw ? { THREERT_HWRT: '0' } : {} }))[name];
      t.diagnostic(`${sw ? '软件' : '默认'}求交，${r.note}：${r.got.mean.toFixed(5)} ± ${r.got.se.toExponential(2)}，标准答案 ${r.want.mean.toFixed(5)}（${r.adapter}）`);
      assert.ok(Math.abs(r.got.mean - r.want.mean) <= tol, `${name}：${r.got.mean} 对 ${r.want.mean}，差超过 ${tol}`);
    }
  });
}
