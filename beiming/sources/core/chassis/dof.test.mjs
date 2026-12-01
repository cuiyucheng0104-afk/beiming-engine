// 景深和薄透镜公式对拍（不靠参考渲染器）：scenepack.mjs 的 glowPack 写黑底上一个小亮点，相机带景深两列。
// 薄透镜下，离相机 z 米（沿视线量）的点在对焦平面（focusDist 米）上的像是一个均匀的圆盘，换成画面上的像素，直径是
//   c = 孔径直径 × |1/z − 1/focusDist| × 画面高 ÷ (2 tan(fovY / 2))，孔径直径 = sensorHeight ÷ (2 tan(fovY / 2)) ÷ fstop（场景包契约 5.11）。
// 亮点有大小时，带景深的像是针孔的像和这个圆盘的卷积：亮度的总量不变，每个方向的方差多出 c² / 16（直径 c 的均匀圆盘的方差）。
// 所以渲两遍（同一个包带景深两列、不带），量方差之差得 c，不用管亮点多大。方差是按像素格累加的，像的边缘落在像素格的哪里
// 会让它差出千分之几（与种子无关）；所以每种情形渲 SEEDS 遍，每遍换一个种子、把亮点在画面上挪一个不到一像素的位置
// （PHASE：两个方向的相位都均匀铺满一格），这一项差就进了读数的散布。读数的均值要在 3 个标准误以内对上公式，标准误自己
// 不超过公式值的 1%；对焦平面上的亮点方差不增加（保持锐利）。
// 负对照：把传感器高度错当成宽度（画面不是方的，孔径会大出宽高比那么多倍）必须对不上。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { PHASE, meanSe, moments, pixelsPerMeter, render, renderer } from './glow.mjs';
import { GLOW, glowPack, translate, writePack, IDENTITY } from './scenepack.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-dof-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));
const [W, H, SPP, SEEDS] = [480, 360, 1024, PHASE.length];
const LENS = { sensorHeight: 0.024, fstop: 1.4 };
const TAN = Math.tan(Math.fround(GLOW.fovY) / 2);
/** 公式值：弥散圆的直径，像素 */
const circle = (z, focusDist, sensor = LENS.sensorHeight) => (sensor / (2 * TAN) / Math.fround(LENS.fstop)) * Math.abs(1 / z - 1 / Math.fround(focusDist)) * (H / (2 * TAN));

const CASES = [
  { name: '亮点在对焦平面后面', z: 2, focusDist: 0.5 },
  { name: '亮点在对焦平面前面', z: 0.5, focusDist: 2 },
  { name: '亮点在对焦平面上', z: 1, focusDist: 1 },
];

let n = 0;
for (const c of CASES) {
  test(`景深：${c.name}（z = ${c.z} m，对焦 ${c.focusDist} m，f/${LENS.fstop}）`, { timeout: 600_000 }, (t) => {
    const bin = renderer(t);
    if (!bin) return;
    // 亮点：边长随距离放大，画面上都是 7 像素上下；离画面中心偏一点，不让像落在对称的位置上
    const a = 0.006 * c.z;
    const [dx, dy, flux] = [[], [], []];
    for (let seed = 0; seed < SEEDS; seed++) {
      const [px, py] = PHASE[seed].map((f) => f / pixelsPerMeter(c.z, H));
      const spec = { rect: [-a, -a, a, a], object: () => translate(0.03 * c.z + px, 0.02 * c.z + py, -c.z), camera: () => IDENTITY };
      const [sharp, soft] = [path.join(TMP, `p${n++}`), path.join(TMP, `p${n++}`)];
      writePack(sharp, glowPack(spec));
      writePack(soft, glowPack({ ...spec, dof: { ...LENS, focusDist: c.focusDist } }));
      const got = [sharp, soft].map((pack) => render(t, bin, pack, path.join(TMP, `r${n++}`), { width: W, height: H, spp: SPP, seed }));
      if (got.includes(null)) return;
      const [p, d] = got.map((g) => moments(g.r, W, H));
      dx.push(d.vx - p.vx); dy.push(d.vy - p.vy); flux.push(d.sum / p.sum);
    }
    const want = circle(c.z, c.focusDist);
    const f = meanSe(flux);
    t.diagnostic(`亮度总量（带景深 ÷ 针孔）：${f.mean.toFixed(5)} ± ${f.se.toFixed(5)}`);
    assert.ok(Math.abs(f.mean - 1) <= 3 * f.se + 1e-6, `亮度总量变了：${f.mean} ± ${f.se}`);
    if (want === 0) {
      for (const [axis, d] of [['x', meanSe(dx)], ['y', meanSe(dy)]]) {
        t.diagnostic(`${axis} 方向方差之差：${d.mean.toExponential(3)} ± ${d.se.toExponential(3)} 像素²（期望 0）`);
        assert.ok(Math.abs(d.mean) <= 3 * d.se + 1e-6, `对焦平面上的亮点糊了：${axis} 方向方差多了 ${d.mean} ± ${d.se}`);
        assert.ok(d.se < 0.01, `读数太吵，判不了：标准误 ${d.se}`);
      }
      return;
    }
    // 圆形光圈：两个方向一样大
    const axes = [['x', dx], ['y', dy]].map(([axis, xs]) => ({ axis, ...meanSe(xs.map((v) => 4 * Math.sqrt(Math.max(v, 0)))) }));
    for (const g of axes) t.diagnostic(`${g.axis} 方向弥散圆直径：期望 ${want.toFixed(4)}，实际 ${g.mean.toFixed(4)} ± ${g.se.toFixed(4)} 像素（差 ${((g.mean / want - 1) * 100).toFixed(3)}%）`);
    const wrong = circle(c.z, c.focusDist, LENS.sensorHeight * (W / H));
    for (const g of axes) {
      assert.ok(g.se <= 0.01 * want, `读数太吵，判不了：标准误 ${g.se}`);
      assert.ok(Math.abs(g.mean - want) <= 3 * g.se, `${g.axis} 方向直径 ${g.mean} ± ${g.se}，公式值 ${want}`);
      assert.ok(Math.abs(g.mean - wrong) > 10 * g.se, `负对照（传感器高度错当成宽度，${wrong}）居然也对得上`);
    }
  });
}
