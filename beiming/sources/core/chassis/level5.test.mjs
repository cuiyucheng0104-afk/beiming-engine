// 对拍阶梯第 5 级（level5.mjs）的测试。纯逻辑部分任何机器都跑：门读阈值文件、取值点与漏判、核心的出图参数、分位数、逐层判法、子层的曝光区间、分灯组负对照的场景包。
// 实跑要标准答案机的参考包（1920 × 1080、16 个种子），由命令行跑，不进测试。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { THRESHOLDS } from '../../../verify/floorgate.mjs';
import { hdrFlipExposure } from '../../../verify/hdrflip.mjs';
import { LIGHT_NEGATIVE, LIMITS, REF_FILTER, REQUIRED, coreArgs, judgeChannel, judgedChannels, level5Points, lumaPercentiles, percentile, scaledLightsPack } from './level5.mjs';

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'level5-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('门读阈值文件：能量比 [0.95, 1.05]，亮度 1/50/99 分位 ±3%，Welch 只记', () => {
  assert.equal(LIMITS, THRESHOLDS.level5);
  assert.deepEqual({ ...LIMITS, energy: [...LIMITS.energy], percentiles: [...LIMITS.percentiles], recordOnly: [...LIMITS.recordOnly] },
    { energy: [0.95, 1.05], percentiles: [1, 50, 99], percentileRel: 0.03, recordOnly: ['welch'] });
  assert.ok(THRESHOLDS.floorLevels.includes(5));
});

test('取值点：按（场景包, 帧）把两套归一组，同一套多行取最后一行；缺一套、清单不在、结果表空都记漏判', (t) => {
  const root = tmp(t);
  const ref = (a) => { fs.mkdirSync(path.join(root, 'refs', a), { recursive: true }); fs.writeFileSync(path.join(root, 'refs', a, 'ref.json'), '{}'); };
  ['p0', 'p1', 'q0'].forEach(ref);
  for (const a of ['p0', 'p1', 'q0']) fs.writeFileSync(path.join(root, 'refs', a, 'ref.json'), JSON.stringify({ channels: [...REQUIRED, 'lightgroup:key'] }));
  const rows = [
    { pack: 'h', frame: 0, profile: 'physical', address: 'old' }, { pack: 'h', frame: 0, profile: 'physical', address: 'p0' },
    { pack: 'h', frame: 0, profile: 'production', address: 'p1' }, { pack: 'b', frame: 3, profile: 'physical', address: 'q0' },
    { pack: 'c', frame: 0, profile: 'physical', address: 'gone' },
  ];
  fs.writeFileSync(path.join(root, 'refs-results.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n'));
  const got = level5Points(root);
  assert.deepEqual(got.points.map((g) => [g.pack, g.frame, g.refs]), [['h', 0, { physical: 'p0', production: 'p1' }], ['b', 3, { physical: 'q0' }], ['c', 0, { physical: 'gone' }]]);
  assert.deepEqual(got.missing.map((m) => [m.pack, m.profile, m.reason]), [
    ['b', 'production', '结果表里没有生产参考'], ['c', 'physical', '参考包清单 refs/gone/ref.json 不在'], ['c', 'production', '结果表里没有生产参考'],
  ]);
  fs.writeFileSync(path.join(root, 'refs', 'q0', 'ref.json'), JSON.stringify({ channels: ['color', 'emission'] }));
  assert.equal(level5Points(root).missing.find((m) => m.pack === 'b' && m.profile === 'physical').reason,
    `参考包 refs/q0 缺层：${REQUIRED.filter((c) => !['color', 'emission'].includes(c)).join('、')}、分灯组`, '清单缺层记漏判');
  fs.mkdirSync(path.join(root, 'scene-packs', 'h'), { recursive: true });
  fs.writeFileSync(path.join(root, 'scene-packs', 'h', 'pack.json'), JSON.stringify({ lights: [{ name: 'key' }, { name: 'rim_l', group: 'rim-l' }] }));
  assert.deepEqual(level5Points(root).missing.filter((m) => m.pack === 'h').map((m) => m.reason), ['参考包 refs/p0 缺层：lightgroup:rim-l', '参考包 refs/p1 缺层：lightgroup:rim-l'], '场景包里的灯缺分灯组层记漏判');
  assert.deepEqual(level5Points(root, 'b').points.map((g) => g.pack), ['b'], '--only 只读这一包');
  fs.writeFileSync(path.join(root, 'refs-results.jsonl'), '\n');
  assert.equal(level5Points(root).missing[0].reason, '结果表里一行都没有');
});

test('核心照清单出图：夹取、滤光泽照清单，像素滤镜盒式宽 1，带光路通道；要判的层是 color、光路通道与分灯组', () => {
  assert.deepEqual(coreArgs({ clamp: { direct: 0, indirect: 10 }, filterGlossy: 1 }),
    ['--clamp-direct', '0', '--clamp-indirect', '10', '--filter-glossy', '1', ...REF_FILTER, '--light-paths']);
  assert.deepEqual(REF_FILTER, ['--pixel-filter', 'box', '--filter-width', '1']);
  assert.deepEqual(judgedChannels({ channels: ['color', 'denoiseAlbedo', 'depth', 'emission', 'lightgroup:key', 'objectId'] }), ['color', 'emission', 'lightgroup:key']);
});

test('分位数照 numpy 的线性插值', () => {
  const a = Float64Array.from([1, 2, 3, 4, 10]);
  assert.equal(percentile(a, 0), 1);
  assert.equal(percentile(a, 50), 3);
  assert.equal(percentile(a, 100), 10);
  assert.ok(Math.abs(percentile(a, 99) - 9.76) < 1e-12);
  assert.ok(Math.abs(percentile(a, 1) - 1.04) < 1e-12);
});

test('亮度分位：核心整幅亮 2% 过，亮 4% 不过', () => {
  const n = 1000, ref = new Float32Array(3 * n);
  for (let i = 0; i < 3 * n; i++) ref[i] = 0.01 + (i % 97) / 50;
  const scaled = (s) => ref.map((x) => x * s);
  assert.ok(lumaPercentiles(scaled(1.02), ref).every((q) => q.pass));
  const bad = lumaPercentiles(scaled(1.04), ref);
  assert.ok(bad.every((q) => !q.pass && Math.abs(q.rel - 0.04) < 1e-5));
});

test('逐层判法：能量比出界不过；参考包全黑时核心也要全黑', () => {
  const w = 16, h = 16, n = 3 * w * h;
  const noise = (seed, s = 1) => { let x = seed * 9973 + 1; return Float32Array.from({ length: n }, () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return s * (0.2 + 0.1 * ((x >>> 0) / 4294967296)); }); };
  const seeds = Array.from({ length: 16 }, (_, k) => noise(k + 1)), conv = noise(99);
  const ref = { floor: { rerunBitExact: true, seedVsSeedPsnr: 30, seedVsSeedFlipMean: 0.01 } };
  const good = judgeChannel('lightgroup:key', w, h, { cores: Array.from({ length: 16 }, (_, k) => noise(k + 50)), seeds, converged: conv, ref, welch: false });
  assert.ok(good.energyOk && Math.abs(good.energy - 1) < 0.01);
  const bright = judgeChannel('lightgroup:key', w, h, { cores: Array.from({ length: 16 }, (_, k) => noise(k + 50, 1.1)), seeds, converged: conv, ref, welch: false });
  assert.equal(bright.energyOk, false);
  assert.equal(bright.ok, false);
  const zero = new Float32Array(n), zeros = Array.from({ length: 16 }, () => zero);
  const black = judgeChannel('transmissionDirect', w, h, { cores: zeros, seeds: zeros, converged: zero, ref });
  assert.ok(black.ok && black.floor.status === 'black' && black.energy === null);
  const lit = judgeChannel('transmissionDirect', w, h, { cores: [noise(1), ...zeros.slice(1)], seeds: zeros, converged: zero, ref });
  assert.equal(lit.ok, false);
});

test('逐层判法：能量对、画面不对时 HDR-FLIP 判不过；color 的地板清单没填全是 unset、不过；收敛图正负相消不算全黑', () => {
  const w = 32, h = 32, n = 3 * w * h;
  let x = 7;
  const rnd = () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; };
  // 左暗右亮的渐变加一点噪声；核心左右翻过来，整帧和不变
  const img = (flip) => Float32Array.from({ length: n }, (_, i) => { const px = Math.floor(i / 3) % w; return 0.05 + 0.9 * ((flip ? w - 1 - px : px) / (w - 1)) + 0.01 * rnd(); });
  const seeds = Array.from({ length: 16 }, () => img(false)), conv = img(false), cores = Array.from({ length: 16 }, () => img(true));
  const ref = { floor: { rerunBitExact: true, seedVsSeedPsnr: 40, seedVsSeedFlipMean: 0.01 } };
  const r = judgeChannel('lightgroup:key', w, h, { cores, seeds, converged: conv, ref, welch: false });
  assert.ok(r.energyOk && r.floor.status === 'fail' && !r.ok);
  const unset = judgeChannel('color', w, h, { cores: seeds, seeds, converged: conv, ref: { floor: { rerunBitExact: true, seedVsSeedPsnr: 40, seedVsSeedFlipMean: null } }, packFloor: true, welch: false });
  assert.equal(unset.floor.status, 'unset');
  assert.equal(unset.ok, false);
  const pass = judgeChannel('color', w, h, { cores: seeds, seeds, converged: conv, ref, packFloor: true, welch: false });
  assert.ok(pass.ok && pass.floor.threshold === 0.0125, '核心与参考逐位相同、清单地板 0.01：门 0.0125，过');
  const bad = judgeChannel('color', w, h, { cores: seeds, seeds, converged: conv, ref: { floor: { rerunBitExact: true, seedVsSeedPsnr: 40, seedVsSeedFlipMean: 0 } }, packFloor: true, welch: false });
  assert.ok(bad.floor.status === 'fail' && !bad.ok, '清单地板是 0（坏包）判不过、不抛错');
  const zero = new Float32Array(n), zeros = Array.from({ length: 16 }, () => zero), pm = zero.map((_, i) => (i === 0 ? 1 : i === 1 ? -1 : 0));
  assert.equal(judgeChannel('transmissionDirect', w, h, { cores: zeros, seeds: zeros, converged: pm, ref }).ok, false);
});

test('子层用 color 层的曝光区间：暗部一密一疏不算差，亮处真有差照样判不过；这一层自己的曝光下的读数照记', () => {
  const w = 48, h = 48, n = w * h;
  let x = 11;
  const rnd = () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; };
  // 分灯组层：左边 6 列被这盏灯照亮，其余是暗部。参考的暗部是稀疏的亮点（5% 的像素 2e-5），核心是密集的微小值（每个像素 1e-6），期望相同
  const layer = (dense, gain = 1) => { const a = new Float32Array(3 * n); for (let i = 0; i < n; i++) { const v = i % w < 6 ? gain * (0.5 + 0.02 * rnd()) : dense ? 1e-6 : rnd() < 0.05 ? 2e-5 : 0; a[3 * i] = a[3 * i + 1] = a[3 * i + 2] = v; } return a; };
  const color = Float32Array.from({ length: 3 * n }, () => 0.3 + 0.02 * rnd());
  const exposure = hdrFlipExposure({ width: w, height: h, data: color });
  const seeds = Array.from({ length: 16 }, () => layer(false)), conv = layer(false), ref = {};
  const dense = Array.from({ length: 16 }, () => layer(true));
  const own = judgeChannel('lightgroup:rim', w, h, { cores: dense, seeds, converged: conv, ref, welch: false });
  assert.equal(own.floor.status, 'fail', '这一层自己的曝光区间（终点 +24 档）：密对疏判不过');
  assert.equal(own.floor.ownExposure, undefined);
  const now = judgeChannel('lightgroup:rim', w, h, { cores: dense, seeds, converged: conv, ref, welch: false, exposure });
  assert.ok(now.ok && now.floor.status === 'pass', `color 层的曝光区间：过（${now.floor.value} / ${now.floor.threshold}）`);
  assert.deepEqual(now.floor.exposure, { from: 'color', start: exposure.startExposure, stop: exposure.stopExposure });
  assert.ok(now.floor.ownExposure.recordOnly && Math.abs(now.floor.ownExposure.value - own.floor.value) < 1e-12 && now.floor.ownExposure.ratio > THRESHOLDS.k, '旧判法的读数照记');
  const bright = judgeChannel('lightgroup:rim', w, h, { cores: Array.from({ length: 16 }, () => layer(true, 1.04)), seeds, converged: conv, ref, welch: false, exposure });
  assert.ok(bright.energyOk && bright.floor.status === 'fail' && !bright.ok, '亮处亮 4%（能量比在门内）：HDR-FLIP 判不过');
});

test('分灯组的负对照：场景包抄一份，每盏灯的功率乘 1.05；灯的功率不在清单里就报错', (t) => {
  const root = tmp(t), src = path.join(root, 'p'), out = path.join(root, 'work', 'p');
  fs.mkdirSync(path.join(src, 'frames'), { recursive: true });
  fs.writeFileSync(path.join(src, 'frames', 'lights.f32'), 'x');
  fs.writeFileSync(path.join(src, 'pack.json'), JSON.stringify({ id: 'pack:p@1', lights: [{ name: 'key', watts: 20 }, { name: 'rim', watts: 30 }] }));
  assert.equal(LIGHT_NEGATIVE, 1.05);
  assert.equal(scaledLightsPack(src, LIGHT_NEGATIVE, out), out);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'pack.json'), 'utf8')).lights, [{ name: 'key', watts: 21 }, { name: 'rim', watts: 31.5 }]);
  assert.equal(fs.readFileSync(path.join(out, 'frames', 'lights.f32'), 'utf8'), 'x');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(src, 'pack.json'), 'utf8')).lights[0], { name: 'key', watts: 20 }, '原来的场景包不动');
  fs.writeFileSync(path.join(src, 'pack.json'), JSON.stringify({ lights: [{ name: 'sun' }] }));
  assert.throws(() => scaledLightsPack(src, LIGHT_NEGATIVE, out), /负对照改不了它的功率/);
});
