// 第 4 级形状量具的单测：每个量具在合成图上量出算得出的数，并各有一个负对照（故意做错的图必须量出不过的数）。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bevelBand, dilate, entityMask, highlightBand, highlightMask, lineMask, luma, maskCount, maskIoU, meanImage, normalAngleRms, normalMismatch, penumbraWidth, regionQuantile, relDiff } from './gauges.mjs';
import { THRESHOLDS } from './floorgate.mjs';

const G = THRESHOLDS.level4;
const W = 40, H = 30;
/** 灰度图：f(x, y) → 亮度，三个通道相同 */
const gray = (f) => { const a = new Float32Array(3 * W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) a.fill(f(x, y), 3 * (y * W + x), 3 * (y * W + x) + 3); return a; };
/** 法线图：f(x, y) → [x, y, z] */
const field = (f) => { const a = new Float32Array(3 * W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) a.set(f(x, y), 3 * (y * W + x)); return a; };
const all = new Uint8Array(W * H).fill(1);

test('亮度与均值图、编号掩膜、分位数', () => {
  assert.ok(Math.abs(luma(new Float32Array([1, 1, 1]), 0) - 1) < 1e-12);
  assert.deepEqual([...meanImage([new Float32Array([1, 2]), new Float32Array([3, 4])])], [2, 3]);
  assert.deepEqual([...entityMask(new Uint32Array([1, 2, 2, 3]), new Float32Array([1, 1, 0.5, 1]), [2, 3])], [0, 1, 0, 1]);
  assert.equal(regionQuantile(gray((x) => x), all, 0.95), 38);
  assert.equal(regionQuantile(gray(() => 1), new Uint8Array(W * H), 0.5), 0, '空区域给 0');
});

test('高光 IoU：同一个高光过门，挪开 3 个像素的高光（负对照）不过', () => {
  const spot = (cx) => gray((x, y) => Math.exp(-((x - cx) ** 2 + (y - 15) ** 2) / 8));
  const a = highlightMask(spot(20)), b = highlightMask(spot(20)), c = highlightMask(spot(23));
  assert.ok(maskCount(a) > 10);
  assert.equal(maskIoU(a, b), 1);
  assert.ok(maskIoU(a, c) < G.highlightIoU, `挪开之后 IoU ${maskIoU(a, c)}`);
  assert.equal(maskIoU(new Uint8Array(4), new Uint8Array(4)), null, '两个都空量不出');
  // 峰值只在 region 里取：region 外更亮的点不影响
  const region = new Uint8Array(W * H).fill(1); region[0] = 0;
  const lit = spot(20); lit.fill(100, 0, 3);
  assert.equal(maskIoU(highlightMask(lit, { region }), a), 1);
});

test('半影宽（只记不判）：同一条软边读数相同，宽一倍的软边读数变大', () => {
  const edge = (s) => gray((x) => 1 / (1 + Math.exp(-(x - 20) / s)));
  const a = penumbraWidth(edge(1.5), all), b = penumbraWidth(edge(1.5), all), c = penumbraWidth(edge(3), all);
  assert.ok(a > 0);
  assert.equal(relDiff(b, a), 0);
  assert.ok(c > a, `宽一倍时 ${c} 对 ${a}`);
});

test('圆角法线剖面：同一个圆角过门，没有圆角的硬棱（负对照）RMS 超 3°，高光带宽对得上', () => {
  // 两块平面（法线 +Z 与 +X）在 x = 20 处相接；圆角宽 r 个像素，法线在圆角里绕 Y 轴从 +Z 转到 +X
  const rounded = (r) => field((x) => { const t = Math.max(0, Math.min(1, (x - 20 + r / 2) / r)); const a = t * Math.PI / 2; return [Math.sin(a), 0, Math.cos(a)]; });
  const ref = rounded(6), hard = rounded(0.01);
  const { band, planes } = bevelBand(ref, W, H, all);
  assert.equal(planes, 2);
  assert.ok(maskCount(band) >= 4 * H, `带状区 ${maskCount(band)} 个像素`);
  assert.ok(normalAngleRms(ref, ref, band) < 1e-5, '自己对自己只差 acos 的舍入');
  assert.ok(normalAngleRms(hard, ref, band) > G.normalAngleRmsDeg, `硬棱 RMS ${normalAngleRms(hard, ref, band)}°`);
  // 高光照在圆角上：同一张图带宽相同，高光整个挪到平面上（负对照）带宽差出 ±15%
  const hi = highlightMask(gray((x) => (x >= 19 && x <= 21 ? 1 : 0.1)));
  const off = highlightMask(gray((x) => (x >= 4 && x <= 6 ? 1 : 0.1)));
  const n = highlightBand(hi, band, W, H);
  assert.ok(n > 0);
  assert.equal(relDiff(highlightBand(hi, band, W, H), n), 0);
  assert.ok(relDiff(highlightBand(off, band, W, H), n) > G.highlightBandRel);
  assert.equal(normalAngleRms(ref, ref, new Uint8Array(W * H)), null, '带状区空时量不出');
});

test('两张法线图不一致的像素：只数掩膜里两边都有法线的', () => {
  const a = field(() => [0, 0, 1]), b = field((x) => (x === 3 ? [0, 0.1, 1] : x === 4 ? [0, 0, 0] : [0, 0, 1]));
  const m = normalMismatch(a, b, all, 0.05);
  assert.deepEqual([m.count, m.total], [H, W * H - H]);
  assert.ok(Math.abs(m.maxDeg - Math.atan(0.1) * 180 / Math.PI) < 1e-5, `最大夹角 ${m.maxDeg}`);
  assert.deepEqual(normalMismatch(a, a, all, 0.05), { count: 0, total: W * H, maxDeg: 0 });
});

test('外扩一个像素', () => {
  const m = new Uint8Array(W * H); m[15 * W + 20] = 1;
  assert.equal(maskCount(dilate(m, W, H, 1)), 9);
});

test('勾线掩膜 IoU：同一条线过门，宽一倍的线（负对照）不过', () => {
  const lined = (half) => gray((x, y) => (Math.abs(y - 15) <= half ? 0.02 : 0.8));
  const a = lineMask(lined(1), all), b = lineMask(lined(1), all), c = lineMask(lined(2), all);
  assert.equal(maskCount(a), 3 * W);
  assert.equal(maskIoU(a, b), 1);
  assert.ok(maskIoU(a, c) < G.aoLineIoU, `宽一倍时 IoU ${maskIoU(a, c)}`);
  // 反照率整体加一个常数（Cycles 的反照率层多算了粗糙光泽闭包的反照率）：线不变
  const shifted = gray((x, y) => (Math.abs(y - 15) <= 1 ? 0.02 : 0.8) + 0.06);
  assert.equal(maskIoU(lineMask(shifted, all), a), 1);
});

test('阈值文件的第 4 级一段：能量比、高光 IoU、圆角剖面、高光带宽、勾线 IoU 的线，半影宽只记', () => {
  assert.deepEqual(G, { energy: [0.97, 1.03], highlightIoU: 0.95, highlightFraction: 0.5, normalAngleRmsDeg: 3, highlightBandRel: 0.15, aoLineIoU: 0.9, recordOnly: ['penumbraWidth'] });
});

test('圆角法线剖面反例：band 内绝大多数核心法线为零向量或 NaN 时不得静默跳过', () => {
  const rounded = (r) => field((x) => { const t = Math.max(0, Math.min(1, (x - 20 + r / 2) / r)); const a = t * Math.PI / 2; return [Math.sin(a), 0, Math.cos(a)]; });
  const ref = rounded(6);
  const { band } = bevelBand(ref, W, H, all);
  const first = band.findIndex((x) => x !== 0);
  assert.ok(first >= 0);

  // 仅 1 个像素匹配，其余带状区核心法线全为 [0, 0, 0]：必须判超差而非返回 0°
  const mostlyZero = new Float32Array(3 * W * H);
  mostlyZero.set(ref.subarray(3 * first, 3 * first + 3), 3 * first);
  const rmsZero = normalAngleRms(mostlyZero, ref, band);
  assert.ok(Number.isFinite(rmsZero) && rmsZero > G.normalAngleRmsDeg && rmsZero > 170, `零法线占比 99% 时 RMS 应接近 180°，实际 ${rmsZero}`);

  // 带状区核心法线全为 [0, 0, 0]：应记 180°
  const allZero = new Float32Array(3 * W * H);
  assert.equal(normalAngleRms(allZero, ref, band), 180);

  // 仅 1 个像素匹配，其余带状区核心法线全为 NaN：必须报错而非返回 0°
  const mostlyNaN = new Float32Array(3 * W * H).fill(NaN);
  mostlyNaN.set(ref.subarray(3 * first, 3 * first + 3), 3 * first);
  assert.throws(() => normalAngleRms(mostlyNaN, ref, band), RangeError);

  // 带状区内即便只有 1 个像素为 NaN，也不得静默跳过
  const oneNaN = new Float32Array(ref);
  oneNaN.set([NaN, NaN, NaN], 3 * first);
  assert.throws(() => normalAngleRms(oneNaN, ref, band), RangeError);
});

test('非有限法线（Infinity、NaN 与模长溢出）不得产生 NaN 或被静默跳过', () => {
  const rounded = (r) => field((x) => { const t = Math.max(0, Math.min(1, (x - 20 + r / 2) / r)); const a = t * Math.PI / 2; return [Math.sin(a), 0, Math.cos(a)]; });
  const ref = rounded(6);
  const { band } = bevelBand(ref, W, H, all);
  const first = band.findIndex((x) => x !== 0);

  const infCore = new Float32Array(ref);
  infCore.set([Infinity, 0, 0], 3 * first);
  assert.throws(() => normalAngleRms(infCore, ref, band), RangeError);

  const a = field(() => [0, 0, 1]);
  const infField = new Float32Array(a);
  infField.set([Infinity, 0, 0], 0);
  const nanField = new Float32Array(a);
  nanField.set([NaN, 0, 0], 0);
  assert.throws(() => normalMismatch(infField, a, all, 0.05), RangeError);
  assert.throws(() => normalMismatch(nanField, a, all, 0.05), RangeError);
  assert.throws(() => normalMismatch(a, infField, all, 0.05), RangeError);

  const infRef = new Float32Array(ref);
  infRef.set([Infinity, 0, 0], 3 * (15 * W + 20));
  assert.throws(() => bevelBand(infRef, W, H, all), RangeError);

  const overflowField = new Float64Array(3 * W * H);
  for (let i = 0; i < W * H; i++) overflowField[3 * i + 2] = 1;
  overflowField.set([1.5e308, 1.5e308, 0], 0);
  assert.throws(() => normalMismatch(overflowField, a, all, 0.05), RangeError);
});

test('高光掩膜与亮度分位遇非有限输入时抛错，不静默返回全零', () => {
  const spot = gray((x, y) => Math.exp(-((x - 20) ** 2 + (y - 15) ** 2) / 8));
  const withNaN = new Float32Array(spot);
  withNaN.set([NaN, 0, 0], 0);
  assert.throws(() => highlightMask(withNaN), RangeError);

  const withInf = new Float32Array(spot);
  withInf.set([Infinity, 0, 0], 0);
  assert.throws(() => highlightMask(withInf), RangeError);

  assert.throws(() => highlightMask(spot, { fraction: NaN }), RangeError);
  assert.throws(() => highlightMask(spot, { fraction: Infinity }), RangeError);

  // region 外的非有限像素不进入统计，region 内正常像素照常工作
  const region = new Uint8Array(W * H).fill(1);
  region[0] = 0;
  assert.equal(maskIoU(highlightMask(withNaN, { region }), highlightMask(spot, { region })), 1);

  assert.throws(() => regionQuantile(withNaN, all, 0.5), RangeError);
  assert.throws(() => lineMask(withNaN, all), RangeError);
  assert.throws(() => penumbraWidth(withNaN, all), RangeError);
});

test('relDiff 遇负分母返回非负相对差，遇非有限输入抛错', () => {
  assert.ok(Math.abs(relDiff(-8, -10) - 0.2) < 1e-12, `实际 ${relDiff(-8, -10)}`);
  assert.equal(relDiff(10, -10), 2);
  assert.ok(Object.is(relDiff(-10, -10), 0));
  assert.equal(relDiff(0, 0), 0);
  assert.equal(relDiff(1, 0), null);
  assert.throws(() => relDiff(NaN, 1), RangeError);
  assert.throws(() => relDiff(1, NaN), RangeError);
  assert.throws(() => relDiff(Infinity, 1), RangeError);
  assert.throws(() => relDiff(1, Infinity), RangeError);
});
