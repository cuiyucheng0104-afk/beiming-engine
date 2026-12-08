// 对拍阶梯第 5 级（level5.mjs）的测试。纯逻辑部分任何机器都跑：门读阈值文件、取值点与漏判、核心的出图参数、分位数、逐层判法、子层的曝光区间、分灯组负对照的场景包、自适应采样对照的判法与负对照。
// 实跑要标准答案机的参考包（1920 × 1080、16 个种子），由命令行跑，不进测试。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { THRESHOLDS } from '../../../verify/floorgate.mjs';
import { hdrFlipExposure } from '../../../verify/hdrflip.mjs';
import { ADAPTIVE, LIGHT_NEGATIVE, LIMITS, SUN_ANGLE_NEGATIVE_MIN, REF_FILTER, REQUIRED, adaptiveArgs, adaptiveNegativeItems, canDeriveWorldLightgroup, colorPercentiles, compareAdaptive, coreArgs, coreLayer, deriveWorldLightgroup, judgeChannel, judgedChannels, lampPowerNegative, level5Points, lumaPercentiles, percentile, scaledLightsPack, zeroSunAnglePack, lightNegativeCaught, lightNegativeCaughtAll, lightGroups, worldLightGroup } from './level5.mjs';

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
  // 场景包写了 world.group：世界的分灯组层参考包也得有；和灯同名时不重复报；没写时不要这一层
  const packWith = (world) => fs.writeFileSync(path.join(root, 'scene-packs', 'h', 'pack.json'), JSON.stringify({ lights: [{ name: 'key' }], world }));
  packWith({ group: 'world' });
  assert.deepEqual(worldLightGroup(root, 'h'), ['lightgroup:world']);
  assert.deepEqual(lightGroups(root, 'h'), ['lightgroup:key'], '灯的分灯组里不算世界（灯功率的负对照只看灯）');
  assert.deepEqual(level5Points(root).missing.filter((m) => m.pack === 'h').map((m) => m.reason), ['参考包 refs/p0 缺层：lightgroup:world', '参考包 refs/p1 缺层：lightgroup:world'], '世界的分灯组层缺了记漏判');
  packWith({ group: 'key' });
  assert.deepEqual(level5Points(root).missing.filter((m) => m.pack === 'h'), [], '世界并进灯的那一组');
  packWith({});
  assert.deepEqual([worldLightGroup(root, 'h'), worldLightGroup(root, 'nowhere'), level5Points(root).missing.filter((m) => m.pack === 'h')], [[], [], []]);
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

test('自适应采样的对照：阈值 0.01、最少样本数取参考采样数的四分之三；负对照阈值 0.5、最少 16 个', () => {
  assert.deepEqual([ADAPTIVE.threshold, ADAPTIVE.minShare], [0.01, 0.75]);
  assert.deepEqual(adaptiveArgs({ threshold: ADAPTIVE.threshold, minSamples: 1024 * ADAPTIVE.minShare }), ['--adaptive-threshold', '0.01', '--adaptive-min-samples', '768']);
  assert.deepEqual(adaptiveArgs({ threshold: 0.01 }), ['--adaptive-threshold', '0.01']);
  assert.deepEqual(adaptiveArgs(ADAPTIVE.negative), ['--adaptive-threshold', '0.5', '--adaptive-min-samples', '16']);
});

/** 自适应采样对照的测试材料：左暗右亮的渐变是收敛图；参考包各种子与核心各种子是它加上均值为 0 的噪声。clean 是参考包的种子挪一位，
 *  「噪声超门」（loud）的那一份噪声大三倍，「亮」（bright）的那一份整幅乘 1.1 */
function adaptiveFixture() {
  const w = 32, h = 32, n = 3 * w * h;
  let x = 5;
  const rnd = () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; };
  const conv = Float32Array.from({ length: n }, (_, i) => 0.1 + 0.8 * ((Math.floor(i / 3) % w) / (w - 1)));
  const noisy = (amp, gain = 1) => conv.map((v) => gain * (v + amp * (rnd() - 0.5)));
  const seeds = Array.from({ length: 16 }, () => noisy(0.05));
  const clean = seeds.map((_, k) => seeds[(k + 1) % 16]), loud = seeds.map(() => noisy(0.15)), bright = seeds.map(() => noisy(0.05, 1.1));
  const sub = (cores, flipRecordOnly = false) => judgeChannel('diffuseDirect', w, h, { cores, seeds, converged: conv, ref: {}, welch: false, flipRecordOnly });
  const ref = { floor: { rerunBitExact: true, seedVsSeedPsnr: 30, seedVsSeedFlipMean: sub(clean).floor.floor } };
  const color = (cores) => judgeChannel('color', w, h, { cores, seeds, converged: conv, ref, packFloor: true, welch: false });
  const PASS = [1, 50, 99].map((p) => ({ p, pass: true }));
  const profile = (channels, percentiles = PASS) => ({ channels, percentiles, ok: channels.every((c) => c.ok) && percentiles.every((q) => q.pass) });
  return { clean, loud, bright, sub, color, PASS, profile };
}

test('自适应采样的对照只比被判的几项：子层的 HDR-FLIP 超门只记不判、对照照样过；color 的 HDR-FLIP 超门、任一层能量出门、亮度分位不过都不过；不开的那一轮全判', () => {
  const { clean, loud, bright, sub, color, PASS, profile } = adaptiveFixture();
  const off = profile([color(clean), sub(clean)]);
  assert.ok(off.ok, '不开的那一轮：核心与参考包的噪声一样大，全过');

  const quiet = sub(loud, true);
  assert.ok(quiet.floor.status === 'fail' && quiet.floor.recordOnly && quiet.floor.value > quiet.floor.threshold && quiet.energyOk && quiet.ok, '子层 HDR-FLIP 超门：照算、记 floor.recordOnly，不判');
  assert.equal(sub(loud).ok, false, '同样的读数在全判时判不过');
  const r1 = compareAdaptive(off, profile([color(clean), quiet]));
  assert.deepEqual([r1.same, r1.ok, r1.off.ok, r1.on.ok], [true, true, true, true], '子层噪声超门、能量过：对照过');

  const r2 = compareAdaptive(off, profile([color(loud), sub(clean, true)]));
  assert.deepEqual([r2.same, r2.ok, r2.on.flip], [false, false, [['color', false]]], 'color 噪声超门：不过');

  const r3 = compareAdaptive(off, profile([color(clean), sub(bright, true)]));
  assert.deepEqual([r3.same, r3.ok, r3.on.energy], [false, false, [['color', true], ['diffuseDirect', false]]], '子层能量出门：HDR-FLIP 只记也照样不过');
  const r4 = compareAdaptive(off, profile([color(bright), sub(clean, true)]));
  assert.deepEqual([r4.ok, r4.on.energy[0]], [false, ['color', false]], 'color 能量出门：不过');

  const r5 = compareAdaptive(off, profile([color(clean), sub(clean, true)], [...PASS.slice(0, 2), { p: 99, pass: false }]));
  assert.deepEqual([r5.same, r5.ok], [false, false], '亮度分位不过：不过');

  const r6 = compareAdaptive(profile([color(clean), sub(loud)]), profile([color(clean), sub(loud, true)]));
  assert.deepEqual([r6.same, r6.ok, r6.off.ok, r6.on.ok], [true, false, false, true], '不开的那一轮全判：子层 HDR-FLIP 不过就不过，被判的几项一致也不算');
});

test('自适应采样的负对照逐项比：同一批种子不开时过、负对照不过的项算判出，亮度分位单独翻也算，前几个种子能量比出门挡不住 color 的 HDR-FLIP，参考全黑的层亮了也算；子层的 HDR-FLIP 不算项；不开时就不过或算不出的项不算', () => {
  const { clean, loud, bright, sub, color, PASS, profile } = adaptiveFixture();
  const P99 = [...PASS.slice(0, 2), { p: 99, pass: false }];
  const base = { ...profile([color(clean), sub(clean)]), firstSeedsPercentiles: PASS };
  const caught = (b, neg) => adaptiveNegativeItems(b, neg).filter((i) => i.caught).map((i) => [i.item, i.name]);
  assert.deepEqual(caught(base, profile([color(clean), sub(clean, true)])), [], '负对照和不开时一样：判不出');
  assert.deepEqual(caught(base, profile([color(clean), sub(clean, true)], P99)), [['percentiles', 99]], '只有亮度 P99 从过变不过：判出');
  assert.deepEqual(caught(base, profile([color(loud), sub(clean, true)])), [['flip', 'color']]);
  assert.deepEqual(caught(base, profile([color(clean), sub(bright, true)])), [['energy', 'diffuseDirect']]);
  assert.deepEqual(caught(base, profile([color(clean), sub(loud, true)])), [], '子层只是 HDR-FLIP 超门（只记）：不算项');
  // 正式那一轮前 4 个种子的 color 能量比出门：这一项不开时就不过，不算；color 的 HDR-FLIP 照样单独判出（逐层判会一起挡掉）
  const skewed = { ...color(clean) };
  skewed.energySeeds = skewed.energySeeds.map((e, k) => (k < 4 ? 1.1 * e : e));
  const items = adaptiveNegativeItems({ ...base, channels: [skewed, sub(clean)] }, profile([color(loud), sub(clean, true)]));
  assert.equal(items.find((i) => i.item === 'energy' && i.name === 'color').before, false);
  assert.deepEqual(items.filter((i) => i.caught).map((i) => [i.item, i.name]), [['flip', 'color']]);
  assert.equal(lightNegativeCaught(skewed, color(loud)).caught, false);
  // 参考全黑的层：正式那一轮 16 个种子全黑，负对照这一层亮了一个像素，能量比这一项从过变成不过
  const zero = new Float32Array(3 * 32 * 32), lit = zero.map((_, i) => (i === 0 ? 1 : 0));
  const dark = (cores, flipRecordOnly = false) => judgeChannel('transmissionDirect', 32, 32, { cores, seeds: Array(16).fill(zero), converged: zero, ref: {}, welch: false, flipRecordOnly });
  const black = dark(Array(16).fill(zero));
  assert.ok(black.ok && black.energySeeds === null && black.floor.status === 'black');
  const darkBase = { ...base, channels: [color(clean), sub(clean), black] };
  assert.deepEqual(caught(darkBase, profile([color(clean), sub(clean, true), dark([lit, zero, zero, zero], true)])), [['energy', 'transmissionDirect']]);
  assert.deepEqual(caught(darkBase, profile([color(clean), sub(clean, true), dark(Array(4).fill(zero), true)])), [], '负对照这一层照样全黑：判不出');
  // 不开时亮度 P99 就不过：不算；没记前几个种子的分位：算不出，不算
  assert.deepEqual(caught({ ...base, firstSeedsPercentiles: P99 }, profile([color(clean), sub(clean, true)], P99)), []);
  assert.deepEqual(adaptiveNegativeItems({ ...base, firstSeedsPercentiles: null }, profile([color(clean), sub(clean, true)], P99)).find((i) => i.item === 'percentiles' && i.name === 99),
    { item: 'percentiles', name: 99, before: null, after: false, caught: false });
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

test('亮度分位另记正式那一轮前 4 个种子均值图的（自适应采样的负对照用）；种子不多于 4 个时不记', () => {
  const n = 1000, ref = new Float32Array(3 * n);
  for (let i = 0; i < 3 * n; i++) ref[i] = 0.01 + (i % 97) / 50;
  const colors = Array.from({ length: 16 }, (_, k) => ref.map((x) => x * (k < 4 ? 1.04 : 1)));
  const r = colorPercentiles(colors, ref);
  assert.ok(r.percentiles.every((q) => q.pass && Math.abs(q.rel - 0.01) < 1e-5), '16 个种子的均值亮 1%：过');
  assert.ok(r.firstSeedsPercentiles.every((q) => !q.pass && Math.abs(q.rel - 0.04) < 1e-5), '前 4 个种子的均值亮 4%：不过');
  assert.equal(colorPercentiles(colors.slice(0, 4), ref).firstSeedsPercentiles, null);
});

test('亮度分位：世界对相机不可见、背景全黑时参考的低分位是 0，核心也是 0 才过', () => {
  const n = 1000, ref = new Float32Array(3 * n);
  for (let i = 0; i < 3 * n; i++) ref[i] = Math.floor(i / 3) % 10 < 2 ? 0 : 0.01 + (i % 97) / 50;
  const same = lumaPercentiles(ref.slice(), ref);
  assert.equal(same[0].ref, 0);
  assert.ok(same.every((q) => q.pass) && same[0].rel === 0, JSON.stringify(same));
  const lifted = lumaPercentiles(ref.map((x) => x + 1e-3), ref);
  assert.ok(!lifted[0].pass && lifted[0].rel === null, JSON.stringify(lifted[0]));
  assert.ok(lifted.slice(1).every((q) => q.pass));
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

test('分灯组的负对照：场景包抄一份，每盏灯的功率乘 1.10；灯的功率不在清单里就报错', (t) => {
  const root = tmp(t), src = path.join(root, 'p'), out = path.join(root, 'work', 'p');
  fs.mkdirSync(path.join(src, 'frames'), { recursive: true });
  fs.writeFileSync(path.join(src, 'frames', 'lights.f32'), 'x');
  fs.writeFileSync(path.join(src, 'pack.json'), JSON.stringify({ id: 'pack:p@1', lights: [{ name: 'key', watts: 20 }, { name: 'rim', watts: 30 }] }));
  assert.equal(LIGHT_NEGATIVE, 1.1);
  assert.equal(scaledLightsPack(src, LIGHT_NEGATIVE, out), out);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'pack.json'), 'utf8')).lights, [{ name: 'key', watts: 22 }, { name: 'rim', watts: 33 }]);
  assert.equal(fs.readFileSync(path.join(out, 'frames', 'lights.f32'), 'utf8'), 'x');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(src, 'pack.json'), 'utf8')).lights[0], { name: 'key', watts: 20 }, '原来的场景包不动');
  fs.writeFileSync(path.join(src, 'pack.json'), JSON.stringify({ lights: [{ name: 'sun' }] }));
  assert.throws(() => scaledLightsPack(src, LIGHT_NEGATIVE, out), /负对照改不了它的功率/);
  // 平行光没有 watts：乘的是辐照度
  fs.writeFileSync(path.join(src, 'pack.json'), JSON.stringify({ lights: [{ name: 'key', watts: 20 }, { name: 'sun', type: 'sun', irradiance: 3 }] }));
  scaledLightsPack(src, LIGHT_NEGATIVE, out);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'pack.json'), 'utf8')).lights.map((l) => l.watts ?? l.irradiance), [22, 3 * LIGHT_NEGATIVE]);
  // 灯表带 watts 列：渲染读的是表，改清单不起作用，拒绝
  fs.writeFileSync(path.join(src, 'pack.json'), JSON.stringify({ lights: [{ name: 'key', watts: 20 }], frames: { lights: { fields: ['mat16', 'watts'] } } }));
  assert.throws(() => scaledLightsPack(src, LIGHT_NEGATIVE, out), /逐帧给.*负对照改不了它的功率/);
});

test('平行光张角的负对照：场景包抄一份，每盏平行光的张角置 0；没有张角不小于 1° 的平行光时不适用；原包不动', (t) => {
  const root = tmp(t), src = path.join(root, 'p'), out = path.join(root, 'work', 'p');
  fs.mkdirSync(src, { recursive: true });
  const write = (lights) => fs.writeFileSync(path.join(src, 'pack.json'), JSON.stringify({ lights }));
  const deg = Math.PI / 180;
  assert.equal(SUN_ANGLE_NEGATIVE_MIN, deg);
  const lights = [{ name: 'key', type: 'area-rect', watts: 20 }, { name: 'sun', type: 'sun', irradiance: 3, angle: 2 * deg }, { name: 'moon', type: 'sun', irradiance: 1 }];
  write(lights);
  assert.equal(zeroSunAnglePack(src, out), out);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'pack.json'), 'utf8')).lights, [lights[0], { ...lights[1], angle: 0 }, { ...lights[2], angle: 0 }]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(src, 'pack.json'), 'utf8')).lights, lights, '原来的场景包不动');
  for (const none of [[lights[0]], [lights[2]], [{ ...lights[1], angle: 0.5 * deg }], [{ ...lights[1], angle: 0 }], []]) {
    write(none);
    assert.equal(zeroSunAnglePack(src, path.join(root, 'work', 'q')), null, JSON.stringify(none));
    assert.ok(!fs.existsSync(path.join(root, 'work', 'q')), '不适用时不抄');
  }
  assert.throws(() => { write(lights); zeroSunAnglePack(src, path.join(src, 'copy')); }, /和原包重叠/);
});

test('分灯组的负对照：场景包目录、里面的文件是软链接时抄的是实际内容，原包一个字节不动', (t) => {
  const root = tmp(t), real = path.join(root, 'archive', 'p'), link = path.join(root, 'scene-packs', 'p'), out = path.join(root, 'work', 'p');
  fs.mkdirSync(path.join(real, 'frames'), { recursive: true });
  fs.mkdirSync(path.dirname(link), { recursive: true });
  const manifest = JSON.stringify({ lights: [{ name: 'key', watts: 20 }] });
  fs.writeFileSync(path.join(root, 'archive', 'pack.json'), manifest);
  fs.symlinkSync(path.join(root, 'archive', 'pack.json'), path.join(real, 'pack.json'));
  fs.writeFileSync(path.join(real, 'frames', 'lights.f32'), 'x');
  fs.symlinkSync(real, link, 'dir');
  scaledLightsPack(link, LIGHT_NEGATIVE, out);
  assert.ok(fs.lstatSync(out).isDirectory() && fs.lstatSync(path.join(out, 'pack.json')).isFile(), '副本是真目录、清单是普通文件');
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'pack.json'), 'utf8')).lights[0].watts, 22);
  assert.equal(fs.readFileSync(path.join(root, 'archive', 'pack.json'), 'utf8'), manifest, '原包的清单没被写');
  assert.ok(fs.lstatSync(path.join(real, 'pack.json')).isSymbolicLink() && fs.lstatSync(link).isSymbolicLink());
  // 副本的位置和原包重叠（软链接指回原包、原包里面、原包外面一层）：先删旧副本就是删原包，一律拒绝，原包还在
  fs.symlinkSync(real, path.join(root, 'work', 'loop'), 'dir');
  for (const bad of [link, real, path.join(root, 'work', 'loop'), path.join(real, 'copy'), path.join(root, 'archive')]) {
    assert.throws(() => scaledLightsPack(link, LIGHT_NEGATIVE, bad), /和原包重叠/, bad);
  }
  assert.equal(fs.readFileSync(path.join(real, 'frames', 'lights.f32'), 'utf8'), 'x');
  assert.equal(fs.readFileSync(path.join(root, 'archive', 'pack.json'), 'utf8'), manifest);
});

test('分灯组的负对照：一层要从过变成不过才算判出，没乘之前同一批种子就不过的不算，没乘乘了都全黑的灯组不计入', () => {
  const layerBefore = (seeds, floor = 'pass') => ({ energySeeds: seeds, floor: { status: floor } });
  const steady = layerBefore(Array(16).fill(1.0002));
  assert.deepEqual(lightNegativeCaught(steady, { ok: false }), { before: { energy: 1.0002, floor: 'pass', ok: true }, caught: true });
  assert.equal(lightNegativeCaught(steady, { ok: true }).caught, false, '乘了之后还过：没判出');
  // 16 个种子的均值在门内（1.015），前 4 个种子的均值出门（1.06）：没乘之前这 4 个种子就判不过，乘了之后不过说明不了灯变了
  const noisy = layerBefore([1.06, 1.06, 1.06, 1.06, ...Array(12).fill(1.0)]);
  const r = lightNegativeCaught(noisy, { ok: false });
  assert.ok(Math.abs(r.before.energy - 1.06) < 1e-12 && !r.before.ok && !r.caught);
  assert.equal(lightNegativeCaught(layerBefore(Array(16).fill(1), 'fail'), { ok: false }).caught, false, '没乘之前 HDR-FLIP 就不过：不算');
  assert.equal(lightNegativeCaught(layerBefore(null), { ok: false }).caught, false, '参考全黑的层没有能量比：不算');
  assert.equal(lightNegativeCaught(undefined, { ok: false }).caught, false, '正式那一轮没有这一层：不算');
  // 整条负对照：计入的灯组每一个都判出才算；没乘、乘了都全黑的灯组（照不到这一帧）不计入。floor 是乘了之后这一层的状态
  const layer = (x, floor) => ({ ...x, floor });
  const lit = layer(lightNegativeCaught(steady, { ok: false }), 'fail');
  const dark = layer(lightNegativeCaught(layerBefore(null, 'black'), { ok: true }), 'black');
  assert.equal(lightNegativeCaughtAll([lit, layer(lightNegativeCaught(noisy, { ok: false }), 'fail')]), false, '有一个灯组没乘之前就不过');
  assert.equal(lightNegativeCaughtAll([lit, layer(lightNegativeCaught(steady, { ok: true }), 'pass')]), false, '有一个亮的灯组没判出');
  assert.equal(lightNegativeCaughtAll([lit, dark]), true, '全黑的灯组乘了还是全黑：不计入');
  assert.equal(lightNegativeCaughtAll([dark]), false, '灯组全是全黑：没有计入的层');
  assert.equal(lightNegativeCaughtAll([lit, layer(lightNegativeCaught(layerBefore(null, 'black'), { ok: false }), 'fail')]), false, '没乘全黑、乘了不黑：计入，算没判出');
});

test('纯环境光场景的灯功率负对照不适用，世界层仍参与判定', (t) => {
  const root = tmp(t), pack = 'sky', dir = path.join(root, 'scene-packs', pack);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = { lights: [], materials: [], world: { env: { file: 'sky.f32', size: [4, 4] } } };
  fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify(manifest));
  const control = lampPowerNegative(root, null, { pack, frame: 0 }, [], () => {});
  assert.equal(control.notApplicable, true);
  assert.equal(control.caught, null);
  assert.deepEqual(control.channels, []);
  const name = 'lightgroup:world', black = new Float32Array(3);
  assert.deepEqual(judgedChannels({ channels: [name] }), [name]);
  const world = deriveWorldLightgroup({ color: Float32Array.of(1e-8, 0, 0), lampLayers: {}, pack: manifest });
  assert.equal(judgeChannel(name, 1, 1, { cores: [world], seeds: [black, black], converged: black }).ok, false);
});

test('全黑世界层容许两个灯组相减的浮点舍入，真实的正负残差均判失败', () => {
  const pack = { lights: [{ name: 'key', visibleToCamera: false }, { name: 'fill', visibleToCamera: false }], materials: [], world: { color: [0, 0, 0] } };
  const lampLayers = {
    'lightgroup:key': Float32Array.of(0.1, 0.1, 1000),
    'lightgroup:fill': Float32Array.of(0.2, 0.2, 0.2),
  };
  const derive = (color) => deriveWorldLightgroup({ pack, lampLayers, color: Float32Array.of(color, 0.3, 1000.2) });
  const black = new Float32Array(3);
  const judge = (world) => judgeChannel('lightgroup:world', 1, 1, { cores: [world], seeds: [black, black], converged: black });
  assert.deepEqual(derive(0.3), black);
  assert.ok(judge(derive(0.3)).ok);
  assert.equal(judge(derive(0.301)).ok, false);
  assert.throws(() => derive(0.299), /lightgroup:world.*残差/);
});

test('lightgroup:world 残差派生：严格限于分层互斥场景，可见灯与自发光材质显式拒收（不双扣误判）', (t) => {
  const cleanPack = {
    lights: [{ name: 'key', visibleToCamera: false }, { name: 'fill', group: 'fill-grp', visibleToCamera: false }],
    materials: [{ name: 'paint', closure: 'surface', params: { baseColor: [0.5, 0.5, 0.5], metallic: 0, roughness: 0.4 } }],
    world: { color: [0.1, 0.1, 0.1], visibleToCamera: false },
  };
  assert.deepEqual(canDeriveWorldLightgroup(cleanPack), { ok: true });

  // 1. 合法互斥场景（环境=1，不可见 key=2，fill=0.5，emission=0，color=3.5）→ 精确派生 1.0
  const envOk = deriveWorldLightgroup({
    color: Float32Array.from([3.5, 3.5, 3.5]),
    lampLayers: { 'lightgroup:key': Float32Array.from([2, 2, 2]), 'lightgroup:fill-grp': Float32Array.from([0.5, 0.5, 0.5]) },
    emission: Float32Array.from([0, 0, 0]),
    pack: cleanPack,
  });
  assert.deepEqual([...envOk], [1, 1, 1]);

  // 2. 回归（环境=1，相机可见面灯=2 → color=3, emission=2, lightgroup:key=2）：拒绝残差派生，绝不双扣夹成 0
  const visibleLightPack = {
    lights: [{ name: 'key', visibleToCamera: true }],
    materials: cleanPack.materials,
    world: cleanPack.world,
  };
  assert.equal(canDeriveWorldLightgroup(visibleLightPack).ok, false);
  assert.throws(() => deriveWorldLightgroup({
    color: Float32Array.from([3, 3, 3]),
    lampLayers: { 'lightgroup:key': Float32Array.from([2, 2, 2]) },
    emission: Float32Array.from([2, 2, 2]),
    pack: visibleLightPack,
  }), /visibleToCamera/);

  // 3. 即使清单标不可见，只要 passes/emission.f32 出现非零自发光，照样拒收
  assert.throws(() => deriveWorldLightgroup({
    color: Float32Array.from([3, 3, 3]),
    lampLayers: { 'lightgroup:key': Float32Array.from([2, 2, 2]), 'lightgroup:fill-grp': Float32Array.from([0, 0, 0]) },
    emission: Float32Array.from([0.5, 0, 0]),
    pack: cleanPack,
  }), /emission\.f32/);

  // 4. 各类自发光材质 / 自发光体积一律拒收（防反射里的自发光网格被误算进世界层）
  for (const badMat of [
    { name: 'bulb', closure: 'emission', params: { color: [1, 1, 1], strength: 5 } },
    { name: 'glow', closure: 'surface', params: { baseColor: [0.5, 0.5, 0.5], emissionStrength: 1.5 } },
    { name: 'graph_em', closure: 'surface', params: {}, graph: { outputs: { emissionStrength: 'n0' }, nodes: [] } },
    { name: 'closure_em', closure: 'graph', params: {}, graph: { nodes: [{ kind: 'emission' }] } },
    { name: 'vol_em', closure: 'volume_only', params: {}, volume: { homogeneous: true, kind: 'principled', color: [1, 1, 1], density: 1, emissionStrength: 0.2 } },
  ]) {
    const p = { lights: [], materials: [badMat], world: cleanPack.world };
    assert.equal(canDeriveWorldLightgroup(p).ok, false, badMat.name);
    assert.throws(() => deriveWorldLightgroup({ color: Float32Array.from([2, 2, 2]), lampLayers: {}, pack: p }), /自发光/, badMat.name);
  }
  const worldVolEm = { lights: [], materials: cleanPack.materials, world: { color: [0, 0, 0], visibleToCamera: false, volume: { emissionStrength: 0.5 } } };
  assert.equal(canDeriveWorldLightgroup(worldVolEm).ok, false);

  // 5. coreLayer 落盘读取：互斥包成功派生；缺 pack 或含可见灯拒收；若已直接落盘 lightgroup-world.f32 则直接读取
  const dir = tmp(t);
  const passes = path.join(dir, 'passes');
  fs.mkdirSync(passes, { recursive: true });
  const writeF = (name, arr) => fs.writeFileSync(path.join(passes, name), new Uint8Array(Float32Array.from(arr).buffer));
  writeF('color.f32', [3.5, 3.5, 3.5, 1]);
  writeF('lightgroup-key.f32', [2, 2, 2]);
  writeF('lightgroup-fill-grp.f32', [0.5, 0.5, 0.5]);
  writeF('emission.f32', [0, 0, 0]);
  assert.deepEqual([...coreLayer(dir, 'lightgroup:world', 1, { pack: cleanPack })], [1, 1, 1]);
  assert.throws(() => coreLayer(dir, 'lightgroup:world', 1), /缺少场景包清单/);
  assert.throws(() => coreLayer(dir, 'lightgroup:world', 1, { pack: visibleLightPack }), /visibleToCamera/);
  writeF('lightgroup-world.f32', [0.75, 0.5, 0.25]);
  assert.deepEqual([...coreLayer(dir, 'lightgroup:world', 1, { pack: visibleLightPack })], [0.75, 0.5, 0.25]);
});
