// 对拍阶梯第 6 级（level6.mjs）的测试。纯逻辑部分任何机器都跑：门读阈值文件、色彩样本、读数与判法、特征层的差、帧源出片链的
// 调用写法。实跑部分：色彩一半要本机 Blender 与 ffmpeg（没有 Blender 就跳过）；负对照要另编一份改坏 post.rs 的程序，只在 BEIMING_CHASSIS_E2E=1 时跑
// （不设就跳过，不在这里现编）；降噪一半与特征层对比要 Blender、OIDN 库与参考包，由命令行跑，不进测试。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { THRESHOLDS } from '../../../verify/floorgate.mjs';
import { findBlender } from './build.mjs';
import { LIMITS, POST_INJECT, colorPass, colorSamples, compareColor, featureDiff, highlightCheck, runColor, runIsolation, runLevel6, swapTables } from './level6.mjs';
import { TOLERANCE } from './oidn-parity.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const E2E = process.env.BEIMING_CHASSIS_E2E === '1';

test('门读阈值文件：降噪 1e-3（oidn-parity 用同一个数），色彩浮点 1e-4、8 位 1 级', () => {
  assert.deepEqual({ ...LIMITS }, { denoise: 1e-3, colorFloat: 1e-4, color8bit: 1 });
  assert.equal(LIMITS, THRESHOLDS.math.level6);
  assert.equal(TOLERANCE, LIMITS.denoise);
});

test('色彩样本：灰阶 0 到 16 每 1/8 档，饱和色跨八档亮度，折点一带含 (0.4, 0.4, 0)', () => {
  const { gray, saturated, knee } = colorSamples();
  assert.equal(gray.length, 82);
  assert.deepEqual(gray[0], [0, 0, 0]);
  assert.deepEqual(gray.at(-1), [16, 16, 16]);
  assert.equal(saturated.length, 3 + 6 * 8);
  assert.ok(saturated.some((p) => p[0] === 16 && p[1] === 0 && p[2] === 0));
  assert.deepEqual(knee[0], [0.4, 0.4, 0]);
  assert.ok(knee.every((p) => p[0] === p[1] && p[2] === 0));
});

test('色彩读数：浮点最大绝对差、8 位先截再取整的级差；门两项都要过', () => {
  const values = [[0, 0, 0], [1, 1, 1]];
  const r = compareColor(values, [[0.5, 0.5, 0.5], [1.2, 1, 1]], [[0.50005, 0.5, 0.5], [1, 1, 1]], [[128 / 255, 128 / 255, 128 / 255], [1, 1, 1]]);
  assert.ok(Math.abs(r.floatMaxAbs - 0.2) < 1e-12, '最大差在第二个样本的 R（1.2 对 1）');
  assert.equal(r.worst.channel, 'R');
  assert.equal(r.levels8, 0, '1.2 截到 1 之后和 255 级相同；0.5 取整 128');
  assert.equal(compareColor([[0, 0, 0]], [[NaN, 0, 0]], [[0, 0, 0]], [[0, 0, 0]]).floatMaxAbs, Infinity, '非有限数算最坏');
  const ok = { a: { floatMaxAbs: LIMITS.colorFloat, levels8: LIMITS.color8bit } };
  assert.equal(colorPass(ok), true);
  assert.equal(colorPass({ ...ok, b: { floatMaxAbs: 2e-4, levels8: 0 } }), false);
  assert.equal(colorPass({ ...ok, b: { floatMaxAbs: 0, levels8: 2 } }), false);
});

test('负对照的链：前两张三维表对调，别的不动；不到两张报错', () => {
  const chain = ['00-ops.json', '01-a.cube', '02-ops.json', '03-b.cube', '04-ops.json'].map((file) => ({ file, sha256: file }));
  assert.deepEqual(swapTables(chain).map((x) => x.file), ['00-ops.json', '03-b.cube', '02-ops.json', '01-a.cube', '04-ops.json']);
  assert.deepEqual(chain.map((x) => x.file)[1], '01-a.cube', '原链不改');
  assert.throws(() => swapTables(chain.slice(0, 3)), /不到两张/);
});

test('高光：线性 1.0 以上、直出没到顶的各级逐级上升才过；切平、级数不够都不过', () => {
  const gray = [0.5, 1, ...Array.from({ length: 10 }, (_, k) => 2 ** ((k + 1) / 4)), 16];
  const ref = gray.map((v) => (v >= 16 ? [1, 1, 1] : [0.5 + v / 40, 0.5 + v / 40, 0.5 + v / 40]));
  const ok = highlightCheck(gray, ref, ref);
  assert.equal(ok.pass, true);
  assert.deepEqual(ok.levels, gray.slice(1, -1), '直出到顶的 16 不算');
  const flat = ref.map((p, i) => (gray[i] > 1 ? ref[1] : p));
  assert.equal(highlightCheck(gray, flat, ref).pass, false, '1.0 以上切平');
  assert.equal(highlightCheck(gray.slice(0, 6), ref.slice(0, 6), ref.slice(0, 6)).pass, false, '不到 8 步不算数');
});

test('特征层的差：平均、99 分位、最大，与任一分量差超过 0.01 的像素占比；大小不同拒收', () => {
  const ref = new Float32Array(300);
  const core = new Float32Array(300);
  core[0] = 0.5;
  core[4] = 0.005;
  const d = featureDiff(core, ref);
  assert.ok(Math.abs(d.maxAbs - 0.5) < 1e-7);
  assert.equal(d.over, 1 / 100);
  assert.ok(Math.abs(d.meanAbs - 0.505 / 300) < 1e-7);
  assert.throws(() => featureDiff(new Float32Array(3), new Float32Array(6)), /大小不同/);
});

test('只要了特征层对比又没给参考包根目录：什么都没跑，报缺参考包，不交一份「全过」的报告', async () => {
  await assert.rejects(runLevel6({ only: ['features'] }), (e) => /参考包根目录/.test(e.missing));
});

test('帧源出片链的写法：render-pack 请求带 denoise: false 与 passes、不要 hdr，层只从出层文件读，预览 PNG 只是 out 的去处', () => {
  const src = fs.readFileSync(path.join(HERE, '..', 'source.mjs'), 'utf8');
  // 帧源发给常驻 core-render serve 的那一个请求
  const call = /op: 'render-pack'[\s\S]*?\}\)/.exec(src)?.[0] ?? '';
  assert.ok(call.includes('denoise: false') && call.includes('passes: out') && !call.includes('hdr'), call);
  assert.equal(src.match(/preview\.png/g)?.length, 1, '预览 PNG 只出现在 out 的参数里');
  const layers = /const LAYERS = \{([\s\S]*?)\n\};/.exec(src)[1];
  const files = [...layers.matchAll(/: \['([^']+)'/g)].map(([, f]) => f);
  assert.equal(files.length, 7, layers);
  assert.ok(files.includes('motion.f32'), layers);
  assert.ok(files.every((f) => /\.(f32|u32)$/.test(f)), layers);
  // 负对照改的那一句在 post.rs 里恰好一次
  const post = fs.readFileSync(path.join(HERE, '..', 'path', 'src', 'post.rs'), 'utf8');
  assert.equal(post.split(POST_INJECT[0].from).length, 2);
});

test('实跑：色彩一半，ffmpeg 执行交付链的算子链对 Blender 直出', { skip: findBlender() ? false : '本机没有 Blender', timeout: 600000 }, async (t) => {
  const r = await runColor({ blenderBin: findBlender() });
  const say = (sets) => Object.entries(sets).map(([k, s]) => `${k} 浮点 ${s.floatMaxAbs.toExponential(3)}、8 位 ${s.levels8} 级`).join('；');
  t.diagnostic(`交付链：${say(r.delivered.sets)}`);
  t.diagnostic(`负对照（${r.swapped.order.join(' → ')}）：${say(r.swapped.sets)}`);
  t.diagnostic(`高光 ${r.highlights.levels.length} 级，最小一步 ${r.highlights.minStep}；OCIO 直算对 16 位 PNG ${r.ocioVs16.toExponential(3)}`);
  // OCIO 直算就是 Blender 存图的那一条：差只在 16 位量化（一级 1.5e-5）与存图的舍入
  assert.ok(r.ocioVs16 <= 1e-4, `OCIO 直算对 Blender 存的 16 位 PNG 差 ${r.ocioVs16}`);
  assert.equal(r.grayLevels.length, 82);
  assert.equal(r.delivered.pass, true, '交付链应当过门');
  assert.equal(r.highlights.pass, true, '1.0 以上的高光被切平了');
  assert.equal(r.swapped.pass, false, '三维表对调了次序还过门：判法分不出次序');
  assert.equal(r.pass, true);
});

test('负对照：post::finish 改坏，帧源出片链的 color 层逐字节不变、预览 PNG 变了', { skip: E2E ? false : '要另编一份程序（设 BEIMING_CHASSIS_E2E=1）', timeout: 3600000 }, async () => {
  const r = await runIsolation();
  assert.equal(r.previewChanged, true, '预览 PNG 没变：改动没生效，这个负对照不成立');
  assert.equal(r.colorSame, true, 'color 层跟着 post.rs 变了：帧源出片链经过了调色');
});
