// 北冥 · 第 7 级（level7.mjs）的量具：直方图分位、对齐与掩码、闪烁的判定与负对照、参考与场景包的对应、段首窗口的冻结副本、
// 判据与 GATES.md 第 9 节一致。端到端（BEIMING_CHASSIS_E2E=1）：程序生成的会动的板，参考由核心自己出，整套跑一遍——比值是 1、
// 负对照判不过、两遍逐位相同、段首窗口用到了前一行。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { writeExr } from '../../../verify/exr/exr.mjs';
import { GATE, LogHist, MASK, flickerVerdict, flipRows, frozenLead, packRow, pairResiduals, parseDeterminism, renderRequest, runLevel7, segmentFrames } from './level7.mjs';
import { MATCH } from './level3.mjs';
import { IDENTITY, movingPack, translate, writePack } from './scenepack.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-level7-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

/** 确定的伪随机（mulberry32）与标准正态 */
function rng(seed) {
  let a = seed >>> 0;
  const u = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { u, n: () => Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u()) };
}

test('对数直方图的分位与排序求的差在 2% 以内，0 单独计', () => {
  const r = rng(1), h = new LogHist(), values = [];
  for (let i = 0; i < 20000; i++) { const v = Math.exp(3 * r.n()) * 1e-3; values.push(v); h.add(v); }
  for (let i = 0; i < 500; i++) { values.push(0); h.add(0); }
  values.sort((a, b) => a - b);
  for (const q of [0.5, 0.95]) {
    const exact = values[Math.floor(q * values.length)], got = h.quantile(q);
    assert.ok(Math.abs(got / exact - 1) < 0.02, `q=${q}：直方图 ${got}，排序 ${exact}`);
  }
  const z = new LogHist();
  for (let i = 0; i < 10; i++) z.add(0);
  assert.equal(z.quantile(0.5), 0);
  assert.equal(new LogHist().quantile(0.5), null);
});

// 一条斜着走的纹理：第 t 帧的亮度是 f(x − vx·t, y − vy·t)，motion 是 (vx, vy)，再加每帧独立的噪声
const W = 48, H = 32, V = [0.6, -0.35];
// 起伏放缓（每像素约 0.2 弧度）：双线性取样的误差比噪声小得多，读数主要是噪声
const texture = (x, y) => 1 + 0.5 * Math.sin(0.2 * x + 0.1 * y) + 0.25 * Math.cos(0.15 * y - 0.07 * x);
function frameAt(t, sigma, r, { id = () => 1, depth = () => 2, alpha = () => 1 } = {}) {
  const n = W * H, out = { y: new Float32Array(n), alpha: new Float32Array(n), id: new Uint32Array(n), depth: new Float32Array(n), motion: new Float32Array(2 * n) };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      out.y[i] = texture(x - V[0] * t, y - V[1] * t) + sigma * r.n();
      out.alpha[i] = alpha(x, y, t); out.id[i] = id(x, y, t); out.depth[i] = depth(x, y, t);
      out.motion[2 * i] = V[0]; out.motion[2 * i + 1] = V[1];
    }
  }
  return out;
}
/** 两边各一串帧（共用核心的掩码层），zero 为真时核心一侧 motion 当 0，返回 flickerVerdict */
function verdict(coreSigma, refSigma, { frames = 6, zero = false, layers = {} } = {}) {
  const rc = rng(11), rr = rng(22), core = [], ref = [];
  for (let t = 0; t < frames; t++) { core.push(frameAt(t, coreSigma, rc, layers)); ref.push(frameAt(t, refSigma, rr, layers)); }
  const ch = new LogHist(), rh = new LogHist();
  let valid = 0;
  for (let t = 0; t + 1 < frames; t++) {
    const c = { hist: ch, ya: core[t].y, yb: core[t + 1].y }, r = { hist: rh, ya: ref[t].y, yb: ref[t + 1].y };
    if (zero) {
      pairResiduals(core[t], core[t + 1], { w: W, h: H, sides: [r] });
      valid += pairResiduals(core[t], core[t + 1], { w: W, h: H, zeroMotion: true, sides: [c] });
    } else {
      valid += pairResiduals(core[t], core[t + 1], { w: W, h: H, sides: [c, r] });
    }
  }
  return { ...flickerVerdict(ch, rh), valid };
}

test('闪烁：两边噪声一样时比值约 1、门过；核心噪声大一倍时门不过；核心一侧 motion 置零时门不过（负对照）', () => {
  const same = verdict(0.02, 0.02);
  assert.ok(same.pass && Math.abs(same.medianRatio - 1) < 0.1 && Math.abs(same.p95Ratio - 1) < 0.1, JSON.stringify(same));
  const noisy = verdict(0.04, 0.02);
  assert.ok(!noisy.pass && noisy.medianRatio > 1.6 && noisy.p95Ratio > 1.6, JSON.stringify(noisy));
  const zero = verdict(0.02, 0.02, { zero: true });
  assert.ok(!zero.pass && zero.medianRatio > 1.5, `motion 置零后中位数比 ${zero.medianRatio}`);
  // 没有噪声、motion 对的时候残差只剩双线性取样的误差，比噪声小得多
  const exact = verdict(0, 0);
  assert.ok(exact.core.median < 0.2 * same.core.median, `没有噪声时的中位数 ${exact.core.median}，有噪声时 ${same.core.median}`);
});

test('掩码：出画、编号对不上、深度跳变超过 5%、透明度低于 0.99 的像素不算', () => {
  const all = verdict(0.02, 0.02).valid;
  // 只看第 0、1 两帧：左半画面在第 1 帧换了编号（被别的物体挡住），那一半的像素对都剔掉
  const one = verdict(0.02, 0.02, { frames: 2 }).valid;
  const idSplit = verdict(0.02, 0.02, { frames: 2, layers: { id: (x, _y, t) => (t > 0 && x < W / 2 ? 2 : 1) } }).valid;
  assert.ok(idSplit > 0.35 * one && idSplit < 0.6 * one, `编号换了的像素没剔掉：${idSplit}/${one}`);
  // 深度每帧变 10%：全部剔掉；每帧变 1%：照常算
  assert.equal(verdict(0.02, 0.02, { layers: { depth: (_x, _y, t) => 2 * 1.1 ** t } }).valid, 0);
  assert.equal(verdict(0.02, 0.02, { layers: { depth: (_x, _y, t) => 2 * 1.01 ** t } }).valid, all);
  // 透明度 0.98：全部剔掉
  assert.equal(verdict(0.02, 0.02, { layers: { alpha: () => MASK.alpha - 0.01 } }).valid, 0);
  // 出画：motion 是 (0.6, −0.35)，双线性的四个邻点要都在画里，每对帧只剩最右一列以外、最上一行以外的像素
  assert.equal(all, (W - 1) * (H - 1) * 5);
});

test('上下翻两次回到原样', () => {
  const a = Float32Array.from({ length: 4 * 3 * 3 }, (_, i) => i);
  const f = flipRows(a, 4, 3, 3);
  assert.deepEqual([...f.subarray(0, 12)], [...a.subarray(24, 36)]);
  assert.deepEqual([...flipRows(f, 4, 3, 3)], [...a]);
});

const REF = {
  source: { k: 0, frame: 720 }, resolution: [64, 36], samples: 32, seeds: [16, 17], pixelFilter: 'box', clamp: { direct: 0, indirect: 0 }, filterGlossy: 0,
  bounces: { max: 6, diffuse: 2, glossy: 4, transmission: 2, transparent: 4 }, motionBlur: true, shutterAngleDeg: 180,
};

test('参考的设置换成核心的请求：种子取 seed00 用的那个，开运动模糊时快门以帧为中心、照给的时刻数，反弹照第 3 级的对法', () => {
  const r = renderRequest({ ref: REF }, '/p', 1, 64);
  assert.deepEqual(r, {
    op: 'render-pack', pack: '/p', frame: 1, width: 64, height: 36, spp: 32, seed: 16, denoise: false, pixelFilter: 'box', filterWidth: 1,
    clampDirect: 0, clampIndirect: 0, filterGlossy: 0, override: { native: MATCH(REF) }, shutterAngle: 180, shutterSamples: 64, shutterPosition: 'center',
  });
  const still = renderRequest({ ref: { ...REF, motionBlur: false } }, '/p', 0, 64);
  assert.equal('shutterAngle' in still, false);
  assert.throws(() => renderRequest({ ref: { ...REF, pixelFilter: 'gaussian' } }, '/p', 0, 64), /盒式/);
});

test('参考的帧号经场景包的 sourceFrames 找到行：前面多导了一帧时段首在第 1 行；场景包里没有那一帧或没记 sourceFrames 时报错', () => {
  const pack = { id: 'pack:x@1', ext: { 'blender.sourceFrames': [719, 720, 721] } };
  assert.equal(packRow(pack, 720), 1);
  assert.throws(() => packRow(pack, 800), /没有源场景第 800 帧/);
  assert.throws(() => packRow({ id: 'pack:y@1' }, 720), /sourceFrames/);
});

test('参考根目录里一段的帧按 k 排，ref.json 缺 k 或帧号时报错', () => {
  const root = path.join(TMP, 'refs');
  for (const [d, k, frame] of [['f0721', 1, 721], ['f0720', 0, 720]]) {
    fs.mkdirSync(path.join(root, 'seq', 'A', d), { recursive: true });
    fs.writeFileSync(path.join(root, 'seq', 'A', d, 'ref.json'), JSON.stringify({ ...REF, source: { k, frame } }));
  }
  assert.deepEqual(segmentFrames(root, 'A').map((f) => [f.k, f.frame]), [[0, 720], [1, 721]]);
  fs.mkdirSync(path.join(root, 'seq', 'B', 'f0001'), { recursive: true });
  fs.writeFileSync(path.join(root, 'seq', 'B', 'f0001', 'ref.json'), JSON.stringify({ source: {} }));
  assert.throws(() => segmentFrames(root, 'B'), /source\.k/);
  assert.throws(() => segmentFrames(root, 'C'), (e) => Boolean(e.missing));
});

test('--determinism 的写法：段名或「段名:帧数」', () => {
  assert.deepEqual(parseDeterminism('D, A:8'), [{ seg: 'D', count: null }, { seg: 'A', count: 8 }]);
  assert.deepEqual(parseDeterminism(undefined), []);
  assert.throws(() => parseDeterminism('A:0'), /正整数/);
});

test('段首窗口的冻结副本：三张逐帧表的第一行换成第二行，两行本来一样时记下', () => {
  const dir = path.join(TMP, 'lead-src');
  writePack(dir, movingPack({ count: 3, board: (k) => translate(0.1 * k, 0, 0), camera: () => translate(0, 0, 3) }));
  const frozen = frozenLead(dir, path.join(TMP, 'lead-dst'));
  assert.equal(frozen.same, false);
  const rows = (d) => { const b = fs.readFileSync(path.join(d, 'frames/instances.f32')); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
  const a = rows(dir), b = rows(frozen.dir), row = a.length / 3;
  assert.deepEqual([...b.subarray(0, row)], [...a.subarray(row, 2 * row)]);
  assert.deepEqual([...b.subarray(row)], [...a.subarray(row)]);
  const still = path.join(TMP, 'lead-still');
  writePack(still, movingPack({ count: 3, board: () => IDENTITY, camera: () => translate(0, 0, 3) }));
  assert.equal(frozenLead(still, path.join(TMP, 'lead-still-dst')).same, true);
});

test('判据与 GATES.md 第 9 节写的一致', () => {
  const gates = fs.readFileSync(path.join(HERE, '..', 'GATES.md'), 'utf8');
  const section = gates.slice(gates.indexOf('## 9. 第 7 级的闸'));
  assert.ok(section.includes(`中位数比 ≤ ${GATE.median.toFixed(2)}`) && section.includes(`95 分位比 ≤ ${GATE.p95.toFixed(2)}`), '阈值和 GATES.md 第 9 节对不上');
  assert.ok(section.includes(`相对深度变化超过 ${MASK.depthJump * 100}%`) && section.includes(`透明度低于 ${MASK.alpha}`), '掩码和 GATES.md 第 9 节对不上');
});

// 端到端：会动的板，场景包前后各多一帧；参考由核心自己出（种子 0、1 两张），所以闪烁比值应正好是 1
const E2E = process.env.BEIMING_CHASSIS_E2E === '1';
test('端到端：程序生成的会动的板，参考由核心自己出：比值是 1、负对照判不过、两遍逐位相同、段首窗口用到了前一行', { skip: !E2E && '设 BEIMING_CHASSIS_E2E=1 才跑（要显卡与编进 OIDN 的构建）', timeout: 1_800_000 }, async () => {
  const { buildRenderer, PRESETS } = await import('./build.mjs');
  const { spawnSync } = await import('node:child_process');
  const bin = buildRenderer().bin, root = path.join(TMP, 'e2e-refs'), packs = path.join(TMP, 'e2e-packs');
  const frames = 6, [w, h] = [128, 72];
  // 源帧 99..104：段内 100..103 四帧，前后各多一帧；板匀速平移，每帧约 2 像素
  const spec = movingPack({ count: frames, board: (k) => translate(-0.3 + 0.06 * k, 0, 0), camera: () => translate(0, 0, 3) });
  // 板做成 6 条朝向左右交替的竖条（每条约 8 像素宽）：亮度跟着板走，motion 置零时对不上。整块平板时板上亮度一样，再加上每帧同一个
  // 种子、噪声钉在屏幕上，motion 置零反而对得更齐，量不出负对照
  const half = 0.6, positions = [], normals = [], indices = [];
  for (let i = 0; i < 6; i++) {
    const x0 = -half + (2 * half * i) / 6, x1 = x0 + (2 * half) / 6, b = positions.length / 3;
    positions.push(x0, -half, 0, x1, -half, 0, x1, half, 0, x0, half, 0);
    for (let j = 0; j < 4; j++) normals.push(i % 2 ? 0.6 : -0.6, 0, 0.8);
    indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  spec.meshes[0] = { ...spec.meshes[0], positions, normals, indices };
  spec.manifest.geometry.meshes[0].tris = indices.length / 3;
  spec.manifest.ext = { 'blender.sourceFrames': Array.from({ length: frames }, (_, k) => 99 + k) };
  writePack(path.join(packs, 'M'), spec);
  for (let k = 0; k < frames - 2; k++) {
    const ref = { ...REF, source: { k, frame: 100 + k }, resolution: [w, h], samples: 16, seeds: [0, 1] };
    const dir = path.join(root, 'seq', 'M', `f${100 + k}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ref.json'), JSON.stringify(ref));
    for (const [i, seed] of [[0, 0], [1, 1]]) {
      const out = path.join(TMP, `e2e-ref-${k}-${seed}`);
      const req = renderRequest({ ref: { ...ref, seeds: [seed] } }, path.join(packs, 'M'), k + 1, 8);
      const r = spawnSync(bin, ['render-pack', req.pack, '--frame', String(req.frame), '-o', path.join(out, 'o.png'), '--passes', out, '--spp', String(req.spp), '--width', String(w), '--height', String(h),
        '--no-denoise', '--presets', PRESETS, '--pixel-filter', 'box', '--filter-width', '1', '--clamp-direct', '0', '--clamp-indirect', '0', '--filter-glossy', '0',
        '--override', JSON.stringify(req.override), '--shutter-angle', '180', '--shutter-samples', '8', '--shutter-position', 'center'], { encoding: 'utf8', env: { ...process.env, THREERT_SEED: String(seed) } });
      assert.equal(r.status, 0, r.stderr);
      const f32 = (n) => { const b = fs.readFileSync(path.join(out, n)); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
      const color = f32('color.f32'), albedo = f32('denoiseAlbedo.f32'), normal = f32('denoiseNormal.f32'), channels = {};
      for (const [c, j] of [['R', 0], ['G', 1], ['B', 2], ['A', 3]]) channels[`color.${c}`] = Float32Array.from({ length: w * h }, (_, p) => color[4 * p + j]);
      for (const [c, j] of [['R', 0], ['G', 1], ['B', 2]]) channels[`denoiseAlbedo.${c}`] = Float32Array.from({ length: w * h }, (_, p) => albedo[3 * p + j]);
      for (const [c, j] of [['X', 0], ['Y', 1], ['Z', 2]]) channels[`denoiseNormal.${c}`] = Float32Array.from({ length: w * h }, (_, p) => normal[3 * p + j]);
      fs.writeFileSync(path.join(dir, `seed0${i}.exr`), writeExr({ width: w, height: h, channels }));
    }
    // 收敛图只给对齐的地板用（只记不判）：这里拿种子 1 那张顶上
    fs.copyFileSync(path.join(dir, 'seed01.exr'), path.join(dir, 'converged.exr'));
  }
  const report = await runLevel7({ root, packs, segments: ['M'], determinism: [{ seg: 'M', count: 2 }], steps: 8 });
  const [s] = report.segments;
  assert.equal(s.flicker.medianRatio, 1, JSON.stringify(s.flicker));
  assert.equal(s.flicker.p95Ratio, 1);
  assert.ok(s.flicker.validPixels > 0);
  assert.ok(s.negative && !s.negative.pass, JSON.stringify(s.negative));
  assert.ok(s.lead.firstRowRejected && !s.lead.previousRowSame && s.lead.differs, JSON.stringify(s.lead));
  assert.deepEqual(report.determinism.map((d) => [d.same, d.frames]), [[2, 2]]);
});
