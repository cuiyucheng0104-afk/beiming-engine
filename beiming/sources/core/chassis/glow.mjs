// 北冥 · 景深与运动模糊两份解析测试共用的量具：渲 scenepack.mjs 的 glowPack（黑底上一块自发光的矩形），读回颜色层，
// 量亮度在画面上的分布（总量、重心、方差）。模糊是把清晰的像和一个已知形状的核做卷积：卷积之后重心相加、方差相加，
// 所以「模糊的减清晰的」就是核自己的重心与方差，不用知道矩形有多大、落在像素格的哪里。
// 要渲染程序与显卡：BEIMING_CHASSIS_E2E=1 时现编、渲不出来算失败；否则只用编好的那份，没有或渲不出来就跳过。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { OUT, PRESETS, buildRenderer, sourceKey } from './build.mjs';
import { GLOW } from './scenepack.mjs';

const E2E = process.env.BEIMING_CHASSIS_E2E === '1';
const EXE = process.platform === 'win32' ? '.exe' : '';

export function renderer(t) {
  if (E2E) return buildRenderer().bin;
  const bin = path.join(OUT, 'bin', `core-render-${sourceKey([])}${EXE}`);
  if (fs.existsSync(bin)) return bin;
  t.skip('没有编好的渲染程序（设 BEIMING_CHASSIS_E2E=1 现编）');
  return null;
}

/**
 * 渲一帧、出层到 out 目录，读回颜色层的 R（glowPack 的发光是白的，三个分量相同）。args 是追加给 render-pack 的参数，sw 为真时用软件求交。
 * 返回 { r, bytes（color.f32 的原字节）, stats }；渲不出来：E2E 时失败，否则跳过并返回 null。
 */
export function render(t, bin, pack, out, { width, height, spp, seed = 0, frame = 0, args = [], sw = false }) {
  const env = { ...process.env, THREERT_SEED: String(seed) };
  delete env.THREERT_MERGED;
  // 软件求交，或默认的求交（显卡开得起来硬件求交时就是硬件）
  if (sw) env.THREERT_HWRT = '0';
  else delete env.THREERT_HWRT;
  const r = spawnSync(bin, ['render-pack', pack, '--frame', String(frame), '-o', path.join(out, 'out.png'), '--spp', String(spp), '--width', String(width), '--height', String(height), '--no-denoise', '--passes', out, '--presets', PRESETS, ...args], { encoding: 'utf8', env, maxBuffer: 1 << 26 });
  if (r.status !== 0) {
    if (!E2E) { t.skip(`渲不出来（多半是没有显卡）：${r.stderr.trim().split('\n').at(-1)}`); return null; }
    assert.fail(r.stderr);
  }
  const bytes = fs.readFileSync(path.join(out, 'color.f32'));
  const rgba = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  return { r: Float64Array.from({ length: width * height }, (_, i) => rgba[i * 4]), bytes, stats: JSON.parse(r.stdout.trim().split('\n').at(-1)) };
}

/** 亮度分布的总量、重心与方差（像素；x 向右、y 向下，像素中心在半格上） */
export function moments(r, width, height) {
  let [sum, sx, sy, sxx, syy] = [0, 0, 0, 0, 0];
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const v = r[j * width + i];
      sum += v; sx += v * (i + 0.5); sy += v * (j + 0.5); sxx += v * (i + 0.5) ** 2; syy += v * (j + 0.5) ** 2;
    }
  }
  const [mx, my] = [sx / sum, sy / sum];
  return { sum, mx, my, vx: sxx / sum - mx * mx, vy: syy / sum - my * my };
}

/**
 * 按像素格累加出来的方差，会随像的边缘落在像素格的哪里差出千分之几（和种子无关，多渲不会消）。测试把被量的东西在画面上挪
 * 这几个不到一像素的位置各量一遍再取平均：两个方向的相位各自均匀铺满一格（8 个点的格点 (k, 3k) / 8），这一项差的主项相消，
 * 剩下的进读数的散布。
 */
export const PHASE = Array.from({ length: 8 }, (_, k) => [k / 8, ((3 * k) % 8) / 8]);

/** 离相机 depth 米、垂直于视线的平面上，一米是画面上的几个像素（fovY 取包里存成 32 位之后的值） */
export const pixelsPerMeter = (depth, height) => height / (2 * depth * Math.tan(Math.fround(GLOW.fovY) / 2));

/** 几个种子的读数：均值与均值的标准误 */
export function meanSe(xs) {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return { mean: m, se: Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1) / xs.length) };
}
