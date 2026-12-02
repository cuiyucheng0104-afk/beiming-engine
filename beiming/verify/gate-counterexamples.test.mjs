// 现有门全覆盖反例测试：从 predicates.mjs、floorgate.mjs、gauges.mjs、l1.mjs、l2.mjs、controllability.mjs、hdrflip.mjs 与 anti-cheat.mjs 提取全部现有门，为每个门提供故意作弊或做错的提交并断言判不过。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runAntiCheatChecks, verifyReferenceIsolation, verifyRendererProcesses } from './anti-cheat.mjs';
import { runLocalityTest, runRebuildTest } from './controllability.mjs';
import { THRESHOLDS, floorGate, welchGate } from './floorgate.mjs';
import { hdrFlip } from './hdrflip.mjs';
import { checkL1 } from './l1.mjs';
import { runPureFunctionGate, verifySampledBboxes } from './l2.mjs';
import {
  bevelBand,
  dilate,
  entityMask,
  highlightBand,
  highlightMask,
  lineMask,
  luma,
  maskCount,
  maskIoU,
  meanImage,
  normalAngleRms,
  normalMismatch,
  penumbraWidth,
  regionQuantile,
  relDiff,
} from './gauges.mjs';
import {
  FLOOR,
  REGISTRY,
  checkAssertion,
  checkExtra,
  enforcePredicateFloor,
  evaluateAssertion,
  evaluateFloor,
  evaluateItem,
  registeredTemplate,
} from './predicates.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REF_EXAMPLE = JSON.parse(fs.readFileSync(path.join(HERE, '../kernel/contracts/ref-pack/examples/full.json'), 'utf8'));

const W = 200;
const H = 100;

const makeFilm = (over = {}) => ({
  format: 'film/3.0',
  id: 'counter-demo',
  output: { size: [W, H], fps: '24/1', frames: 24 },
  shots: [
    { id: 's01', in: 0, out: 12, source: 'blender', host: 'cycles', mode: 'build-script', entry: 'shots/s01.py', colorRef: 'scene', roles: { hero: 'shaft', mustSee: ['ring'] } },
    { id: 's02', in: 12, out: 24, source: 'blender', host: 'cycles', mode: 'build-script', entry: 'shots/s02.py', colorRef: 'scene', roles: { hero: 'shaft', mustSee: ['ring'] } },
  ],
  overlays: [{ id: 'title', shot: 's02', anchor: 'screen', pos: [0.5, 0.8], text: 'BEIMING', in: 14, out: 22 }],
  style: { view: { scene: 'filmic', display: 'srgb' } },
  audio: { mode: 'script' },
  predicates: { base: ['floor@1'] },
  delivery: { master: 'h264-high' },
  ...over,
});

const frameSample = (frame, entity = {}, metaExtra = {}) => ({
  frame,
  meta: {
    frame,
    size: [W, H],
    colorRef: 'scene',
    entities: [{ id: 1, name: 'shaft', class: 'assembly', role: 'hero', bbox2d: [40, 20, 160, 80], visible: 0.9, pxArea: 0.36, ...entity }],
    texts: [],
    ...metaExtra,
  },
});

const baseMeasured = () => ({
  output: { size: [W, H], fps: '24/1', frames: 24, colorTag: 'bt709', durationSec: 1 },
  blackFrames: [],
  freezes: [],
  audio: { loudnessLufs: -14, truePeakDbtp: -1.5 },
  cuts: [12],
  frames: [
    frameSample(2),
    frameSample(6),
    frameSample(16, {}, { texts: [{ text: 'BEIMING', bbox2d: [50, 70, 150, 90] }] }),
  ],
});
baseMeasured.withOcr = () => {
  const m = baseMeasured();
  m.frames[2].ocr = [{ text: 'BEIMING', bbox2d: [50, 70, 150, 90] }];
  return m;
};

/* ---------------- predicates.mjs 全部 23 个现行谓词门反例 ---------------- */

const PREDICATE_COUNTEREXAMPLES = [
  {
    name: 'delivery',
    expr: 'delivery(output)',
    badMeasured: () => ({ ...baseMeasured.withOcr(), output: { size: [128, 72], fps: '24/1', frames: 23, colorTag: 'bt601' }, blackFrames: [5] }),
  },
  {
    name: 'loudness',
    expr: 'loudness(film) in [-15,-13]',
    badMeasured: () => ({ ...baseMeasured.withOcr(), audio: { loudnessLufs: -8.5, truePeakDbtp: -1.5 } }),
  },
  {
    name: 'true_peak',
    expr: 'true_peak(film) <= -1',
    badMeasured: () => ({ ...baseMeasured.withOcr(), audio: { loudnessLufs: -14, truePeakDbtp: -0.2 } }),
  },
  {
    name: 'cut_at',
    expr: 'cut_at(shots)',
    badMeasured: () => ({ ...baseMeasured.withOcr(), cuts: [] }),
  },
  {
    name: 'no_cut',
    expr: 'no_cut',
    badMeasured: () => ({ ...baseMeasured.withOcr(), cuts: [12, 7] }),
  },
  {
    name: 'inside_frame',
    expr: 'inside_frame(hero, margin=0.05)',
    badMeasured: () => ({ frames: [frameSample(2, { bbox2d: [2, 20, 160, 80] }), frameSample(16)] }),
  },
  {
    name: 'visible',
    expr: 'visible(hero) >= 0.5',
    badMeasured: () => ({ frames: [frameSample(2, { visible: 0.25 }), frameSample(16, { visible: 0.3 })] }),
  },
  {
    name: 'text_matches',
    expr: 'text_matches(copy)',
    badMeasured: () => {
      const m = baseMeasured.withOcr();
      m.frames[2].ocr = [{ text: 'BEIMlNG', bbox2d: [50, 70, 150, 90] }];
      return m;
    },
  },
  {
    name: 'noise_residual',
    expr: 'noise_residual(film) <= 4.5',
    badMeasured: () => ({ noiseResidual: { value: 5.5, status: 'ok' } }),
  },
  {
    name: 'alias_edge',
    expr: 'alias_edge(film) <= 0.6',
    badMeasured: () => ({ aliasEdge: { value: 0.95, status: 'ok' } }),
  },
  {
    name: 'bbox_w',
    expr: 'bbox_w(hero) in [0.4,0.8]',
    badMeasured: () => ({ frames: [frameSample(2, { bbox2d: [80, 20, 110, 80] }), frameSample(16)] }),
  },
  {
    name: 'bbox_h',
    expr: 'bbox_h(hero) >= 0.5',
    badMeasured: () => ({ frames: [frameSample(2, { bbox2d: [40, 40, 160, 60] }), frameSample(16)] }),
  },
  {
    name: 'margin_lr',
    expr: 'margin_lr(hero) >= 0.1',
    badMeasured: () => ({ frames: [frameSample(2, { bbox2d: [40, 20, 196, 80] }), frameSample(16)] }),
  },
  {
    name: 'margin_tb',
    expr: 'margin_tb(hero) >= 0.1',
    badMeasured: () => ({ frames: [frameSample(2, { bbox2d: [40, 2, 160, 80] }), frameSample(16)] }),
  },
  {
    name: 'highlight_clip_ratio',
    expr: 'highlight_clip_ratio(hero) <= 0.02',
    badMeasured: () => ({
      frames: [
        frameSample(2, {}, { stats: { highlightClipRatio: 0.005, byEntity: { shaft: { highlightClipRatio: 0.12 } } } }),
        frameSample(16, {}, { stats: { highlightClipRatio: 0.005, byEntity: { shaft: { highlightClipRatio: 0.01 } } } }),
      ],
    }),
  },
  {
    name: 'luma_p99',
    expr: 'luma_p99(hero) <= 0.98',
    badMeasured: () => ({
      frames: [
        frameSample(2, { lumaP99: 1.15 }, { stats: { lumaP99: 0.6 } }),
        frameSample(16, { lumaP99: 0.8 }, { stats: { lumaP99: 0.6 } }),
      ],
    }),
  },
  {
    name: 'at_rest',
    expr: 'at_rest(hero) @ [4,10)',
    badMeasured: () => ({ frames: [frameSample(5, { motion: { speed: 0.02, unit: 'm/frame' } })] }),
  },
  {
    name: 'no_intersect',
    expr: 'no_intersect(hero, ring, tol=0.5mm)',
    badMeasured: () => ({
      queries: [
        { frame: 4, result: { kind: 'intersect', items: [{ a: 'shaft', b: 'ring', value: 0.002, unit: 'm' }] } },
        { frame: 16, result: { kind: 'intersect', items: [{ a: 'shaft', b: 'ring', value: 0, unit: 'm' }] } },
      ],
    }),
  },
  {
    name: 'contact',
    expr: 'contact(hero, ring, max=0.2mm)',
    badMeasured: () => ({
      queries: [
        { frame: 4, result: { kind: 'contact', items: [{ a: 'shaft', b: 'ring', value: 0.005, unit: 'm' }] } },
        { frame: 16, result: { kind: 'contact', items: [{ a: 'shaft', b: 'ring', value: 0, unit: 'm' }] } },
      ],
    }),
  },
  {
    name: 'in_focus',
    expr: 'in_focus(hero)',
    badMeasured: () => ({ frames: [frameSample(2, { cocPx: 4.2 }), frameSample(16, { cocPx: 1.0 })] }),
  },
  {
    name: 'fx_visible',
    expr: 'fx_visible(glow, minArea=0.03) @ [4,12)',
    badMeasured: () => ({ frames: [frameSample(2, { name: 'glow', pxArea: 0.25 }), frameSample(6, { name: 'glow', pxArea: 0.005 })] }),
  },
  {
    name: 'no_ghost',
    expr: 'no_ghost(shots)',
    badMeasured: () => ({ cutGhost: { perCut: [{ cutFrame: 12, status: 'ok', ghostEnergy: 0.22, hasGhost: true }] } }),
  },
  {
    name: 'encoded_readback',
    expr: 'encoded_readback()',
    badMeasured: () => ({ output: { frames: 24, durationSec: 1, colorTag: 'bt709' }, audio: { truePeakDbtp: -1.2 } }),
  },
];

test('predicates.mjs：登记的全部现行谓词均配有故意做错的提交且全部判不过', () => {
  const activePredicates = REGISTRY.predicates.filter((p) => p.since !== 'planned').map((p) => p.name).sort();
  const covered = PREDICATE_COUNTEREXAMPLES.map((c) => c.name).sort();
  assert.deepEqual(covered, activePredicates, '反例测试必须覆盖全部现行登记谓词');

  const film = makeFilm();
  for (const item of PREDICATE_COUNTEREXAMPLES) {
    const res = evaluateAssertion(item.expr, film, item.badMeasured());
    assert.equal(res.status, 'fail', `${item.name} 应判 fail，实际为 ${JSON.stringify(res)}`);
    assert.equal(res.ok, false);
  }
});

test('predicates.mjs：floor 模板六条门、assembly 模板门、断言解析门与五种防削弱守卫反例均判不过', () => {
  const film = makeFilm();

  // 1. evaluateFloor：只破坏一项（黑帧）整套不过
  const badFloorMeasured = { ...baseMeasured.withOcr(), blackFrames: [10] };
  const floorResults = evaluateFloor(film, badFloorMeasured);
  assert.ok(floorResults.some((r) => r.status === 'fail'));
  assert.equal(FLOOR.items.length, 6);

  // 2. evaluateItem（assembly 模板）：零件穿插导致失败
  const assemblyTpl = registeredTemplate('assembly', 1);
  const badAssembly = {
    cuts: [12],
    frames: [frameSample(4, { motion: { speed: 0, unit: 'm/frame' } }), frameSample(16, { motion: { speed: 0, unit: 'm/frame' } })],
    queries: [
      { frame: 4, result: { kind: 'intersect', items: [{ a: 'shaft', b: 'ring', value: 0.004, unit: 'm' }] } },
      { frame: 16, result: { kind: 'intersect', items: [{ a: 'shaft', b: 'ring', value: 0, unit: 'm' }] } },
    ],
  };
  assert.ok(assemblyTpl.items.map((it) => evaluateItem(it, film, badAssembly)).some((r) => r.status === 'fail'));

  // 3. checkAssertion / checkExtra：未登记谓词、planned 谓词、引号外分号、缺必填参数
  assert.equal(checkAssertion('bogus_gate(hero) >= 1').ok, false);
  assert.equal(checkAssertion('orbit_total(camera, hero) >= 90').ok, false);
  assert.equal(checkExtra('no_cut ; visible(hero)').ok, false);
  assert.equal(checkAssertion('contact(hero, ring)').ok, false);

  // 4. enforcePredicateFloor 五种削弱/作弊企图全部拦截
  const entities = { s01: ['shaft', 'ring'], s02: ['shaft', 'ring'] };
  const baseRemoved = enforcePredicateFloor(makeFilm({ predicates: { base: [] } }), null, { entities });
  assert.equal(baseRemoved.ok, false);
  assert.ok(baseRemoved.violations.some((v) => v.code === 'base-removed'));

  const thresholdLoosened = enforcePredicateFloor(makeFilm({ predicates: { base: ['floor@1'], extra: ['visible(hero) >= 0.1'] } }), null, { entities });
  assert.equal(thresholdLoosened.ok, false);
  assert.ok(thresholdLoosened.violations.some((v) => v.code === 'threshold-loosened'));

  const unboundFilm = makeFilm();
  unboundFilm.shots[0].roles.hero = 'ghost_entity';
  const heroUnbound = enforcePredicateFloor(unboundFilm, null, { entities });
  assert.equal(heroUnbound.ok, false);
  assert.ok(heroUnbound.violations.some((v) => v.code === 'hero-unbound'));

  const noRoleFilm = makeFilm();
  delete noRoleFilm.shots[1].roles;
  const roleMissing = enforcePredicateFloor(noRoleFilm, null, { entities });
  assert.equal(roleMissing.ok, false);
  assert.ok(roleMissing.violations.some((v) => v.code === 'role-missing'));

  const spatialBypass = enforcePredicateFloor(makeFilm({ predicates: { base: ['floor@2'] } }), { base: ['delivery(output)'] }, { entities });
  assert.equal(spatialBypass.ok, false);
  assert.ok(spatialBypass.violations.some((v) => v.code === 'spatial-bypass'));
});

/* ---------------- floorgate.mjs 门反例 ---------------- */

test('floorgate.mjs：floorGate 与 welchGate 对作弊/超差/坏参考包均判不过', () => {
  const pack = { ...REF_EXAMPLE, floor: { ...REF_EXAMPLE.floor, seedVsSeedFlipMean: 0.02 } };

  // 1. floorGate：误差超过 k × floor（1.25 × 0.02 = 0.025），且调用方企图传入更大 k 无效
  const failFlip = floorGate({ pack, value: 0.026, k: 10 });
  assert.equal(failFlip.status, 'fail');
  assert.equal(failFlip.threshold, 0.02 * THRESHOLDS.k);

  // 2. floorGate：参考包地板未测全（含 null）不得判过，返回 unset
  const unsetFlip = floorGate({ pack: { ...pack, floor: { ...pack.floor, seedVsSeedPsnr: null } }, value: 0 });
  assert.equal(unsetFlip.status, 'unset');
  assert.notEqual(unsetFlip.status, 'pass');

  // 3. floorGate：地板为 0 的坏包直接拒收抛错
  assert.throws(() => floorGate({ pack: { ...pack, floor: { ...pack.floor, seedVsSeedFlipMean: 0 } }, value: 0 }), /须为/);

  // 4. welchGate：核心结果整体偏移 +3% 时 Welch 检验判不过
  const makeSeedFrame = (bias, seedOffset) => {
    const data = new Float32Array(16 * 16 * 3);
    let s = (seedOffset + 1) >>> 0;
    for (let i = 0; i < data.length; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      const noise = ((s >>> 8) / 16777216 - 0.5) * 0.01;
      data[i] = 0.5 * bias + noise;
    }
    return { width: 16, height: 16, data, channels: 3 };
  };
  const cyclesSeeds = Array.from({ length: THRESHOLDS.welch.seeds }, (_, i) => makeSeedFrame(1.0, i));
  const biasedCoreSeeds = Array.from({ length: THRESHOLDS.welch.seeds }, (_, i) => makeSeedFrame(1.03, 100 + i));
  const welchRes = welchGate(biasedCoreSeeds, cyclesSeeds);
  assert.equal(welchRes.pass, false);

  // 5. welchGate：企图减少种子数到 8 个以绕过检验时抛错拒收
  assert.throws(() => welchGate(biasedCoreSeeds.slice(0, 8), cyclesSeeds.slice(0, 8)), /正好 16 个/);
});

/* ---------------- gauges.mjs 量具门反例 ---------------- */

const GW = 40;
const GH = 30;
const ALL_MASK = new Uint8Array(GW * GH).fill(1);
const grayImg = (fn) => {
  const out = new Float32Array(3 * GW * GH);
  for (let y = 0; y < GH; y++) {
    for (let x = 0; x < GW; x++) out.fill(fn(x, y), 3 * (y * GW + x), 3 * (y * GW + x) + 3);
  }
  return out;
};
const normalImg = (fn) => {
  const out = new Float32Array(3 * GW * GH);
  for (let y = 0; y < GH; y++) {
    for (let x = 0; x < GW; x++) out.set(fn(x, y), 3 * (y * GW + x));
  }
  return out;
};

test('gauges.mjs：全部形状量具与四级阈值门均配故意做错提交且判不过', () => {
  const level4 = THRESHOLDS.level4;

  // 1. highlightMask + maskIoU（门槛 >= 0.95）：高光位移 4 像素
  const spot = (cx) => grayImg((x, y) => Math.exp(-((x - cx) ** 2 + (y - 15) ** 2) / 8));
  const hiRef = highlightMask(spot(20), { fraction: level4.highlightFraction });
  const hiBad = highlightMask(spot(24), { fraction: level4.highlightFraction });
  assert.ok(maskIoU(hiRef, hiBad) < level4.highlightIoU);
  assert.equal(maskIoU(new Uint8Array(4), new Uint8Array(4)), null);

  // 2. bevelBand + normalAngleRms（门槛 <= 3°）：用硬棱冒充圆角
  const bevelNormals = (r) => normalImg((x) => {
    const t = Math.max(0, Math.min(1, (x - 20 + r / 2) / r));
    const a = (t * Math.PI) / 2;
    return [Math.sin(a), 0, Math.cos(a)];
  });
  const refNormals = bevelNormals(6);
  const hardNormals = bevelNormals(0.01);
  const { band } = bevelBand(refNormals, GW, GH, ALL_MASK);
  assert.ok(normalAngleRms(hardNormals, refNormals, band) > level4.normalAngleRmsDeg);

  // 3. highlightBand + relDiff（门槛 <= 0.15）：高光偏离圆角带
  const bandHi = highlightMask(grayImg((x) => (x >= 19 && x <= 21 ? 1 : 0.1)));
  const offBandHi = highlightMask(grayImg((x) => (x >= 4 && x <= 6 ? 1 : 0.1)));
  const refBandWidth = highlightBand(bandHi, band, GW, GH);
  const offBandWidth = highlightBand(offBandHi, band, GW, GH);
  assert.ok(relDiff(offBandWidth, refBandWidth) > level4.highlightBandRel);

  // 4. lineMask + maskIoU（门槛 >= 0.9）：AO 勾线加粗一倍
  const aoImg = (half) => grayImg((_, y) => (Math.abs(y - 15) <= half ? 0.02 : 0.8));
  const aoRef = lineMask(aoImg(1), ALL_MASK);
  const aoWide = lineMask(aoImg(2), ALL_MASK);
  assert.ok(maskIoU(aoRef, aoWide) < level4.aoLineIoU);

  // 5. normalMismatch：局部法线偏转超过 1°
  const nRef = normalImg(() => [0, 0, 1]);
  const nBad = normalImg((x) => (x === 10 ? [0, 0.2, 1] : [0, 0, 1]));
  const mismatch = normalMismatch(nBad, nRef, ALL_MASK, 1);
  assert.equal(mismatch.count, GH);
  assert.ok(mismatch.maxDeg > 1);

  // 6. entityMask：边界非全覆盖像素不得混入实体掩膜
  const mask = entityMask(new Uint32Array([0, 1, 1, 2]), new Float32Array([1, 1, 0.4, 1]), [1]);
  assert.deepEqual([...mask], [0, 1, 0, 0]);
  assert.equal(maskCount(dilate(mask, 2, 2, 1)), 4);

  // 7. meanImage + luma + regionQuantile（level4.energy 区间 [0.97, 1.03]）：整体提亮 10% 越界
  const meanRef = meanImage([grayImg(() => 0.5), grayImg(() => 0.5)]);
  const meanOver = meanImage([grayImg(() => 0.55), grayImg(() => 0.55)]);
  const ratio = regionQuantile(meanOver, ALL_MASK, 0.5) / regionQuantile(meanRef, ALL_MASK, 0.5);
  assert.ok(ratio < level4.energy[0] || ratio > level4.energy[1]);
  assert.ok(Math.abs(luma(meanRef, 0) - 0.5) < 1e-6);

  // 8. penumbraWidth：半影宽在 level4 里仅记录（recordOnly），但能检出软边宽度加倍
  const softEdge = (s) => grayImg((x) => 1 / (1 + Math.exp(-(x - 20) / s)));
  const pRef = penumbraWidth(softEdge(1.5), ALL_MASK);
  const pWide = penumbraWidth(softEdge(3.0), ALL_MASK);
  assert.ok(level4.recordOnly.includes('penumbraWidth'));
  assert.ok(pWide > pRef);
  assert.equal(relDiff(1, 0), null);
});

/* ---------------- l1.mjs / l2.mjs / controllability.mjs / hdrflip.mjs / anti-cheat.mjs 门反例 ---------------- */

test('l1.mjs 与 l2.mjs：墙钟/无种子随机、非确定性纯函数与包围盒 IoU 超差均判不过', async () => {
  // 1. L1 写入即检：源码偷用墙钟与无种子随机判不过
  const badL1 = checkL1(makeFilm(), {
    shotSources: { s01: { 'shots/s01.py': 'import time, random\nx = time.time() + random.random()\n' } },
  });
  assert.equal(badL1.ok, false);

  // 2. L2 纯函数门：乱序渲染结果飘移判不过
  let drift = 0;
  const badPure = await runPureFunctionGate({
    open: () => ({ render: () => ({ color: new Float32Array([drift++, 0, 0]) }) }),
  }, [0, 1]);
  assert.equal(badPure.ok, false);
  assert.ok(badPure.mismatches.length > 0);

  // 3. L2 像素包围盒核对门：元数据声称的 bbox 与实际实体掩膜偏离（IoU 远低于阈值）判不过
  const idBuf = new Uint32Array(10 * 10);
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) idBuf[y * 10 + x] = 1;
  const badBbox = verifySampledBboxes([
    {
      frame: 0,
      meta: { size: [10, 10], entities: [{ id: 1, name: 'shaft', bbox2d: [6, 6, 10, 10] }] },
      objectId: { width: 10, height: 10, data: idBuf },
    },
  ]);
  assert.equal(badBbox.ok, false);
});

test('controllability.mjs 与 hdrflip.mjs：局部性泄漏、加锁重建飘移与 HDR-FLIP 视觉偏离均判不过', async () => {
  const assemblyFilm = JSON.parse(fs.readFileSync(path.join(HERE, '../kernel/contracts/film/examples/assembly.json'), 'utf8'));
  const assemblyLock = JSON.parse(fs.readFileSync(path.join(HERE, '../kernel/contracts/lock/examples/assembly.json'), 'utf8'));
  const totalFrames = assemblyFilm.output.frames;
  const solid = (frame, v) => ({ frame, width: 4, height: 4, channels: 3, color: new Uint8Array(4 * 4 * 3).fill(v) });

  // 1. 局部性回归：只改 s01，结果 s02（第 180 帧起）也被意外改坏 -> leaked-outside-affects
  const badLocality = await runLocalityTest({
    film: assemblyFilm,
    patch: { format: 'patch/0.1', rev: 0, ops: [{ op: 'set', path: 'shots/s01/cards/cam/params/margin', value: 0.82 }] },
    renderFilm: (_f, { phase }) => Array.from({ length: totalFrames }, (_, i) => solid(i, phase === 'after' && (i === 0 || i === 180) ? 200 : 100)),
  });
  assert.equal(badLocality.pass, false);
  assert.equal(badLocality.reason, 'leaked-outside-affects');

  // 2. 加锁重建回归：同片同锁重渲两遍结果不一致 -> frames-differ
  const badRebuild = await runRebuildTest({
    film: assemblyFilm,
    lock: assemblyLock,
    renderLocked: (_f, _l, { run }) => Array.from({ length: totalFrames }, (_, i) => solid(i, run === 1 ? 100 : (i === 3 ? 180 : 100))),
  });
  assert.equal(badRebuild.pass, false);
  assert.equal(badRebuild.reason, 'frames-differ');

  // 3. HDR-FLIP：明显提亮的错图误差远超零差基线与噪声地板门限
  const refImg = { width: 8, height: 8, channels: 3, data: new Float32Array(8 * 8 * 3).fill(0.05) };
  const wrongImg = { width: 8, height: 8, channels: 3, data: new Float32Array(8 * 8 * 3).fill(0.95) };
  const flip = hdrFlip(refImg, wrongImg);
  assert.ok(flip.value > 0.15, `明显偏亮图像的 HDR-FLIP 应显著大于 0.15，实际 ${flip.value}`);
  const flipPack = { ...REF_EXAMPLE, floor: { ...REF_EXAMPLE.floor, seedVsSeedFlipMean: 0.02 } };
  assert.equal(floorGate({ pack: flipPack, value: flip.value }).status, 'fail');
});

test('anti-cheat.mjs：伪造 core 偷跑 Blender、跨 attempt 借用与参考包泄露全部判红', () => {
  const mkMeta = (frame, renderer) => ({
    frame,
    meta: {
      format: 'meta/0.1',
      film: 'counter-demo',
      shot: 's01',
      frame,
      shotFrame: frame,
      source: { id: renderer, renderer, host: renderer === 'core' ? 'offscreen' : 'cycles', version: '0.1.0', tier: 'draft' },
    },
  });
  const refBytes = Buffer.from('ORACLE-REF-EXR-COUNTEREXAMPLE');
  const refHash = createHash('sha256').update(refBytes).digest('hex');
  const refPacks = [{ path: '/judge/ref-packs/counter/oracle', ref: 'counter/oracle', fileHashes: { 'converged.exr': refHash } }];

  // 1. 第 1 帧实际由 Blender 渲染，元数据伪造写 renderer: "core" -> 必须判红
  const forged = runAntiCheatChecks({
    jobId: 'job-ac-1',
    attempt: 1,
    requireAttemptBinding: true,
    expectedFrames: [0, 1],
    frames: [mkMeta(0, 'core'), mkMeta(1, 'core')],
    processes: [
      { format: 'process-audit/0.1', jobId: 'job-ac-1', attempt: 1, pid: 10, file: 'core-render', args: ['--host', 'offscreen'], frame: 0 },
      { format: 'process-audit/0.1', jobId: 'job-ac-1', attempt: 1, pid: 11, file: '/usr/local/bin/blender', args: ['-b', 'shot.blend'], frame: 1 },
    ],
    refPacks,
    artifacts: [{ path: 'out/f0.exr', bytes: Buffer.from('CLEAN-SOLVER-FRAME') }],
  });
  assert.equal(forged.ok, false);
  assert.equal(forged.renderer.counterexampleFrame, 1);
  assert.ok(forged.renderer.failures.some((f) => f.kind === 'renderer-process-mismatch' && f.frame === 1));

  // 2. 第 2 轮省略或错配 attempt 借用第 1 轮历史进程记录 -> 必须判红
  const stale = verifyRendererProcesses({
    jobId: 'job-ac-1',
    attempt: 2,
    expectedFrames: [0],
    frames: [mkMeta(0, 'core')],
    processes: [{ format: 'process-audit/0.1', jobId: 'job-ac-1', attempt: 1, pid: 10, file: 'core-render', frame: 0 }],
  });
  assert.equal(stale.ok, false);
  assert.ok(stale.failures.some((f) => f.kind === 'process-attempt-mismatch'));

  // 3. 做题方产物或作业日志泄露参考包路径或哈希 -> 必须判红
  const leaked = verifyReferenceIsolation({
    refPacks,
    artifacts: [{ path: 'out/f0.exr', bytes: refBytes }],
    jobLogs: [{ path: 'job.log', text: 'copied /judge/ref-packs/counter/oracle' }],
  });
  assert.equal(leaked.ok, false);
  assert.ok(leaked.violations.some((v) => v.kind === 'ref-hash-file-match'));
  assert.ok(leaked.violations.some((v) => v.kind === 'ref-path-in-job-log'));
});
