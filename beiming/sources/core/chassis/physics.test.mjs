// 北冥 · physics.mjs 的几项读数（法线贴图、实例镜像），外加场景包里的零法线。要编好的渲染程序与显卡，
// physics.mjs 那几项另要上游的缓存（out/chassis/upstream-*）；缺了跳过并写明原因。BEIMING_CHASSIS_E2E=1 时现编、渲不出来算失败。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { ensureUpstream } from './build.mjs';
import { render, renderer } from './glow.mjs';
import { measure } from './physics.mjs';
import { symmetricPack, writePack } from './scenepack.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-physics-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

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
  ['backface', 2e-3, '双面板子的背面，法线贴图沿切线的凹凸反了（修之前 0.468）'],
  ['reflection', 0.01, '粗糙反射里看不到法线贴图（修之前 0.999 对 0.941）'],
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

// 场景包里的零法线：同一块斜板，一份角法线照写（面法线），一份把前三个顶点的法线写成 0。读入时零法线退成面法线
// （scene.rs 的 append_arrays），两份画面要相同；零向量先过了 Cycles 的法线编码就成了约 +Z，那个三角形的明暗就变了。
// 斜板原件与镜像件都在画面里（symmetricPack），镜像件走共用网格那一路。
test('场景包的零角法线退成面法线：与照写面法线的包画面相同', { timeout: 300_000 }, (t) => {
  const bin = renderer(t);
  if (!bin) return;
  const spec = symmetricPack();
  const zeroed = { ...spec, meshes: spec.meshes.map(m => ({ ...m, normals: m.normals.map((v, i) => (i < 9 ? 0 : v)) })) };
  const [a, b] = [spec, zeroed].map((s, k) => {
    const dir = path.join(TMP, `zero${k}`);
    writePack(path.join(dir, 'pack'), s);
    return render(t, bin, path.join(dir, 'pack'), dir, { width: 96, height: 64, spp: 64, seed: 3 });
  });
  if (!a || !b) return;
  // 同一个种子：法线只差编码的舍入，个别像素的随机分支会走得不一样，所以比整幅的均值（修之前差 2.3%，修之后 7e-6）
  const mean = r => r.reduce((s, v) => s + v, 0) / r.length;
  const [ma, mb] = [mean(a.r), mean(b.r)];
  t.diagnostic(`整幅均值：照写 ${ma.toFixed(6)}，零法线 ${mb.toFixed(6)}`);
  assert.ok(ma > 0, '画面全黑，判不了');
  assert.ok(Math.abs(mb / ma - 1) <= 2e-4, `零法线没有退成面法线：整幅均值 ${mb} 对 ${ma}`);
});
