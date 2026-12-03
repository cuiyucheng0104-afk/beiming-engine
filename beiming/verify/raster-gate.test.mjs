// 光栅求法三道门规范、机读阈值表与纯函数判定器的正反对照单测。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  GATE_IDS,
  HARD_BOUNDS,
  RASTER_GATES,
  REQUIRED_NEGATIVE_CONTROLS,
  evaluateRasterGate,
  validateRasterGateConfig,
} from './raster-gate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '../..');
const M4_PATH = path.join(REPO, 'beiming/bench/questions/level-4/gates-m4.json');
const M4_GATES = JSON.parse(fs.readFileSync(M4_PATH, 'utf8'));

const clone = (o) => structuredClone(o);

function setAt(obj, dotPath, value) {
  const parts = dotPath.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) cur = cur[parts[i]];
  cur[parts.at(-1)] = value;
  return obj;
}

function deleteAt(obj, dotPath) {
  const parts = dotPath.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) cur = cur[parts[i]];
  delete cur[parts.at(-1)];
  return obj;
}

const GOOD_GATE1 = {
  determinismDiffCount: 0,
  unitScenes: { psnrDb: 48.2, ssim: 0.996, diffGt5Pct: 0.05 },
  keyframes: { psnrDb: 44.5, ssim: 0.994, diffGt5Pct: 0.18, inkMaskIou: 0.975 },
};

const EXACT_GATE1 = {
  determinismDiffCount: 0,
  unitScenes: { psnrDb: 45, ssim: 0.992, diffGt5Pct: 0.2 },
  keyframes: { psnrDb: 42, ssim: 0.99, diffGt5Pct: 0.5, inkMaskIou: 0.95 },
};

const NEG_GATE1 = {
  'disable-ink': { ...clone(GOOD_GATE1), keyframes: { ...GOOD_GATE1.keyframes, psnrDb: 36.1, ssim: 0.962, diffGt5Pct: 2.8, inkMaskIou: 0.12 } },
  'disable-kuwahara': { ...clone(GOOD_GATE1), keyframes: { ...GOOD_GATE1.keyframes, psnrDb: 38.4, ssim: 0.978, diffGt5Pct: 1.4, inkMaskIou: 0.92 } },
  'shift-step1-0.15': { ...clone(GOOD_GATE1), unitScenes: { psnrDb: 31.5, ssim: 0.955, diffGt5Pct: 4.5 } },
};

const GOOD_GATE2 = {
  color: { psnrDb: 47.8, ssim: 0.996, diffGt5Pct: 0.06 },
  skinning: { bbox2dIou: 0.985, depthRelError: 0.00025, normalAngleRmsDeg: 0.35 },
  orderRunsDiffCount: 0,
};

const EXACT_GATE2 = {
  color: { psnrDb: 45, ssim: 0.992, diffGt5Pct: 0.2 },
  skinning: { bbox2dIou: 0.95, depthRelError: 0.001, normalAngleRmsDeg: 1.0 },
  orderRunsDiffCount: 0,
};

const NEG_GATE2 = {
  'freeze-bind-pose': {
    ...clone(GOOD_GATE2),
    color: { psnrDb: 22.3, ssim: 0.84, diffGt5Pct: 18.5 },
    skinning: { bbox2dIou: 0.61, depthRelError: 0.085, normalAngleRmsDeg: 16.4 },
  },
  'skip-skinning-aux-or-shadow': {
    ...clone(GOOD_GATE2),
    skinning: { bbox2dIou: 0.72, depthRelError: 0.042, normalAngleRmsDeg: 11.2 },
  },
};

const GOOD_GATE3 = {
  finalSrgb: { psnrDb: 53.4, rmse: 0.0018, diffGe5Pct: 0.02 },
  intermediate: { aoRmse: 0.0008, shaftRmse: 0.0011, hdrSceneRelError: 0.003, hdrFxRelError: 0.004 },
  semantic: { peakPositionRelError: 0.01, plumeLengthRelError: 0.04, bloomRadiusRelError: 0.06, fireVigorRelError: 0.08 },
};

const EXACT_GATE3 = {
  finalSrgb: { psnrDb: 50, rmse: 0.00316228, diffGe5Pct: 0.1 },
  intermediate: { aoRmse: 0.002, shaftRmse: 0.003, hdrSceneRelError: 0.01, hdrFxRelError: 0.01 },
  semantic: { peakPositionRelError: 0.03, plumeLengthRelError: 0.1, bloomRadiusRelError: 0.15, fireVigorRelError: 0.2 },
};

const NEG_GATE3 = {
  'ablate-post-ao': { ...clone(GOOD_GATE3), finalSrgb: { psnrDb: 41.2, rmse: 0.0087, diffGe5Pct: 1.2 }, intermediate: { ...GOOD_GATE3.intermediate, aoRmse: 0.095 } },
  'ablate-particle-soft': { ...clone(GOOD_GATE3), finalSrgb: { psnrDb: 43.0, rmse: 0.0071, diffGe5Pct: 0.85 }, semantic: { ...GOOD_GATE3.semantic, fireVigorRelError: 0.34 } },
  'ablate-post-bloom': { ...clone(GOOD_GATE3), finalSrgb: { psnrDb: 38.5, rmse: 0.0119, diffGe5Pct: 3.1 }, semantic: { ...GOOD_GATE3.semantic, bloomRadiusRelError: 0.62 } },
  'ablate-post-volumetric': { ...clone(GOOD_GATE3), finalSrgb: { psnrDb: 40.4, rmse: 0.0095, diffGe5Pct: 1.9 }, intermediate: { ...GOOD_GATE3.intermediate, shaftRmse: 0.088 } },
  'ablate-post-grade-cl': { ...clone(GOOD_GATE3), finalSrgb: { psnrDb: 29.8, rmse: 0.0324, diffGe5Pct: 14.2 } },
  'ablate-post-lens-fx': { ...clone(GOOD_GATE3), finalSrgb: { psnrDb: 44.1, rmse: 0.0062, diffGe5Pct: 0.65 }, intermediate: { ...GOOD_GATE3.intermediate, hdrFxRelError: 0.18 } },
  'zero-depth-texture': {
    ...clone(GOOD_GATE3),
    finalSrgb: { psnrDb: 34.6, rmse: 0.0186, diffGe5Pct: 6.4 },
    intermediate: { aoRmse: 0.14, shaftRmse: 0.12, hdrSceneRelError: 0.004, hdrFxRelError: 0.21 },
  },
};

test('仓库现存 raster-gate.json 与 gates-m4.json 严格对齐、深冻结且引用文件均存在', () => {
  const res = validateRasterGateConfig(RASTER_GATES, M4_GATES);
  assert.deepEqual(res, { ok: true, errors: [] });
  assert.deepEqual(GATE_IDS, ['gate1', 'gate2', 'gate3']);

  // 逐项核对 Gate 3 与仓库真实 gates-m4.json 数值一致
  const g3 = RASTER_GATES.gates.gate3.thresholds;
  assert.equal(g3.finalSrgb.psnrMinDb, M4_GATES.stepping_stone_1_post_chain.finalSrgbPsnrMinDb);
  assert.equal(g3.finalSrgb.rmseMax, M4_GATES.stepping_stone_1_post_chain.finalSrgbRmseMax);
  assert.equal(g3.finalSrgb.diffGe5PctMax, M4_GATES.stepping_stone_1_post_chain.finalSrgbDiffGe5PxRatioMaxPct);
  assert.equal(g3.semantic.peakPositionMaxRelError, M4_GATES.full_shot_fire_breath.peakPositionMaxRelError);
  assert.equal(g3.semantic.plumeLengthMaxRelError, M4_GATES.full_shot_fire_breath.plumeLengthMaxRelError);
  assert.equal(g3.semantic.bloomRadiusMaxRelError, M4_GATES.full_shot_fire_breath.bloomRadiusMaxRelError);
  assert.equal(g3.semantic.fireVigorMaxRelError, M4_GATES.full_shot_fire_breath.fireVigorMaxRelError);

  // 引用的规范与锚点文件全部存在
  for (const rel of [
    RASTER_GATES.spec,
    RASTER_GATES.anchorM4Gates,
    RASTER_GATES.signoffPolicy,
    RASTER_GATES.gates.gate1.targets.unitScenes.scene,
    RASTER_GATES.gates.gate1.targets.unitScenes.golden,
    RASTER_GATES.gates.gate1.targets.keyframes.baseline,
    RASTER_GATES.gates.gate1.targets.keyframes.policy,
    RASTER_GATES.gates.gate3.targets.pipeline,
    RASTER_GATES.gates.gate3.targets.lock,
  ]) {
    assert.ok(fs.existsSync(path.join(REPO, rel)), `引用文件缺失: ${rel}`);
  }

  // 深冻结，防运行期被篡改
  assert.throws(() => { RASTER_GATES.gates.gate3.thresholds.finalSrgb.psnrMinDb = 30; }, TypeError);
  assert.throws(() => { RASTER_GATES.safetyBounds.gate1['unitScenes.psnrMinDb'][0] = 10; }, TypeError);
  assert.throws(() => { HARD_BOUNDS.gate3['finalSrgb.psnrMinDb'][0] = 10; }, TypeError);
});

test('配置校验：防篡改上下界与 gates-m4.json 锚定（放宽、脱钩、删负对照必挂）', () => {
  // 1. 降低 Gate 3 PSNR 到 < 50：即便同时篡改 safetyBounds 和 m4Gates 也必须拦下
  const relaxedG3 = clone(RASTER_GATES);
  relaxedG3.gates.gate3.thresholds.finalSrgb.psnrMinDb = 49.9;
  relaxedG3.safetyBounds.gate3['finalSrgb.psnrMinDb'] = [40, 100];
  const tamperedM4 = clone(M4_GATES);
  tamperedM4.stepping_stone_1_post_chain.finalSrgbPsnrMinDb = 49.9;
  tamperedM4.gates.stepping_stone_1_post_chain.finalSrgbPsnrMinDb = 49.9;
  const r1 = validateRasterGateConfig(relaxedG3, tamperedM4);
  assert.equal(r1.ok, false);
  assert.match(r1.errors.join('\n'), /超出硬性安全上下界/);
  assert.match(r1.errors.join('\n'), /放宽了硬性安全上下界/);
  // 直接传给 evaluateRasterGate 也会被拦下
  const direct = evaluateRasterGate('gate3', GOOD_GATE3, relaxedG3);
  assert.equal(direct.pass, false);
  assert.match(direct.failures.join('\n'), /配置非法/);

  // 2. 与 gates-m4.json 脱钩（即便更严，未同步更新锚点文件也必须报错）
  const decoupled = clone(RASTER_GATES);
  decoupled.gates.gate3.thresholds.finalSrgb.psnrMinDb = 52;
  const r2 = validateRasterGateConfig(decoupled, M4_GATES);
  assert.equal(r2.ok, false);
  assert.match(r2.errors.join('\n'), /脱钩/);

  // 3. 缺 m4Gates 或 m4Gates 内部不一致必挂
  assert.equal(validateRasterGateConfig(RASTER_GATES, null).ok, false);
  const badM4 = clone(M4_GATES);
  badM4.gates.full_shot_fire_breath.fireVigorMaxRelError = 0.25;
  const r3 = validateRasterGateConfig(RASTER_GATES, badM4);
  assert.equal(r3.ok, false);
  assert.match(r3.errors.join('\n'), /顶层与 gates\./);

  // 4. 逐项放宽三道门阈值必挂
  const relaxCases = [
    ['gate1', 'determinismDiffCountMax', 1],
    ['gate1', 'unitScenes.psnrMinDb', 44.9],
    ['gate1', 'unitScenes.ssimMin', 0.991],
    ['gate1', 'unitScenes.diffGt5PctMax', 0.21],
    ['gate1', 'keyframes.psnrMinDb', 41.9],
    ['gate1', 'keyframes.ssimMin', 0.989],
    ['gate1', 'keyframes.diffGt5PctMax', 0.51],
    ['gate1', 'keyframes.inkMaskIouMin', 0.949],
    ['gate2', 'color.psnrMinDb', 44.9],
    ['gate2', 'color.ssimMin', 0.991],
    ['gate2', 'color.diffGt5PctMax', 0.21],
    ['gate2', 'skinning.bbox2dIouMin', 0.949],
    ['gate2', 'skinning.depthRelErrorMax', 0.0011],
    ['gate2', 'skinning.normalAngleRmsDegMax', 1.01],
    ['gate2', 'orderRunsDiffCountMax', 1],
    ['gate3', 'finalSrgb.rmseMax', 0.0032],
    ['gate3', 'finalSrgb.diffGe5PctMax', 0.11],
    ['gate3', 'intermediate.aoRmseMax', 0.0021],
    ['gate3', 'intermediate.shaftRmseMax', 0.0031],
    ['gate3', 'intermediate.hdrSceneRelErrorMax', 0.011],
    ['gate3', 'intermediate.hdrFxRelErrorMax', 0.011],
    ['gate3', 'semantic.peakPositionMaxRelError', 0.031],
    ['gate3', 'semantic.plumeLengthMaxRelError', 0.101],
    ['gate3', 'semantic.bloomRadiusMaxRelError', 0.151],
    ['gate3', 'semantic.fireVigorMaxRelError', 0.201],
  ];
  for (const [gid, tPath, badVal] of relaxCases) {
    const c = clone(RASTER_GATES);
    setAt(c.gates[gid].thresholds, tPath, badVal);
    const vr = validateRasterGateConfig(c, M4_GATES);
    assert.equal(vr.ok, false, `${gid}.${tPath}=${badVal} 应被拒绝`);
  }

  // 5. 删减任意必测负对照必挂
  for (const gid of GATE_IDS) {
    for (const reqId of REQUIRED_NEGATIVE_CONTROLS[gid]) {
      const c = clone(RASTER_GATES);
      c.gates[gid].negativeControls = c.gates[gid].negativeControls.filter((x) => x.id !== reqId);
      const vr = validateRasterGateConfig(c, M4_GATES);
      assert.equal(vr.ok, false, `${gid} 缺负对照 ${reqId} 应被拒绝`);
      assert.match(vr.errors.join('\n'), new RegExp(reqId.replace(/[.]/g, '\\.')));
    }
  }

  // 6. 重复负对照 id 与非法 format 必挂
  const dup = clone(RASTER_GATES);
  dup.gates.gate1.negativeControls.push(clone(dup.gates.gate1.negativeControls[0]));
  assert.equal(validateRasterGateConfig(dup, M4_GATES).ok, false);
  const badFmt = clone(RASTER_GATES);
  badFmt.format = 'beiming.verify.raster-gate/999';
  assert.equal(validateRasterGateConfig(badFmt, M4_GATES).ok, false);
  assert.equal(evaluateRasterGate('gate1', GOOD_GATE1, badFmt).pass, false);
});

test('Gate 1：正例与临界值通过，逐项单维度超阈值必挂，3 项负对照必判红', () => {
  assert.equal(evaluateRasterGate('gate1', GOOD_GATE1).pass, true);
  assert.equal(evaluateRasterGate('gate1', EXACT_GATE1).pass, true);
  const bundled = evaluateRasterGate('gate1', { ...GOOD_GATE1, negativeControls: NEG_GATE1 });
  assert.equal(bundled.pass, true);
  assert.equal(bundled.negativeControls.pass, true);

  const singleFails = [
    ['determinismDiffCount', 1],
    ['unitScenes.psnrDb', 44.99],
    ['unitScenes.ssim', 0.9919],
    ['unitScenes.diffGt5Pct', 0.201],
    ['keyframes.psnrDb', 41.99],
    ['keyframes.ssim', 0.9899],
    ['keyframes.diffGt5Pct', 0.501],
    ['keyframes.inkMaskIou', 0.9499],
  ];
  for (const [mPath, badVal] of singleFails) {
    const s = setAt(clone(EXACT_GATE1), mPath, badVal);
    const r = evaluateRasterGate('gate1', s);
    assert.equal(r.pass, false, `Gate 1 ${mPath}=${badVal} 应判挂`);
    assert.equal(r.failures.length, 1);
    assert.match(r.failures[0], new RegExp(mPath.replace(/[.]/g, '\\.')));
  }

  for (const [negId, negSample] of Object.entries(NEG_GATE1)) {
    const r = evaluateRasterGate('gate1', negSample);
    assert.equal(r.pass, false, `Gate 1 负对照 ${negId} 必须判红`);
    assert.ok(r.checks.every((c) => c.validInput), `负对照 ${negId} 须为合法有限读数`);
  }

  // 负对照漏检（竟然判过）或用空对象敷衍 → 整体必挂
  const leaked = evaluateRasterGate('gate1', { ...GOOD_GATE1, negativeControls: { ...NEG_GATE1, 'disable-ink': GOOD_GATE1 } });
  assert.equal(leaked.pass, false);
  assert.match(leaked.failures.join('\n'), /disable-ink 未判红/);
  const faked = evaluateRasterGate('gate1', { ...GOOD_GATE1, negativeControls: { ...NEG_GATE1, 'disable-kuwahara': {} } });
  assert.equal(faked.pass, false);
  assert.match(faked.failures.join('\n'), /非法读数/);
});

test('Gate 2：正例与临界值通过，逐项单维度超阈值必挂，2 项负对照必判红', () => {
  assert.equal(evaluateRasterGate('gate2', GOOD_GATE2).pass, true);
  assert.equal(evaluateRasterGate('gate2', EXACT_GATE2).pass, true);
  const bundled = evaluateRasterGate('gate2', { ...GOOD_GATE2, negativeControls: NEG_GATE2 });
  assert.equal(bundled.pass, true);
  assert.equal(bundled.negativeControls.pass, true);

  const singleFails = [
    ['color.psnrDb', 44.99],
    ['color.ssim', 0.9919],
    ['color.diffGt5Pct', 0.201],
    ['skinning.bbox2dIou', 0.9499],
    ['skinning.depthRelError', 0.00101],
    ['skinning.normalAngleRmsDeg', 1.001],
    ['orderRunsDiffCount', 1],
  ];
  for (const [mPath, badVal] of singleFails) {
    const s = setAt(clone(EXACT_GATE2), mPath, badVal);
    const r = evaluateRasterGate('gate2', s);
    assert.equal(r.pass, false, `Gate 2 ${mPath}=${badVal} 应判挂`);
    assert.equal(r.failures.length, 1);
    assert.match(r.failures[0], new RegExp(mPath.replace(/[.]/g, '\\.')));
  }

  for (const [negId, negSample] of Object.entries(NEG_GATE2)) {
    const r = evaluateRasterGate('gate2', negSample);
    assert.equal(r.pass, false, `Gate 2 负对照 ${negId} 必须判红`);
    assert.ok(r.checks.every((c) => c.validInput));
  }

  const missingNeg = evaluateRasterGate('gate2', { ...GOOD_GATE2, negativeControls: { 'freeze-bind-pose': NEG_GATE2['freeze-bind-pose'] } });
  assert.equal(missingNeg.pass, false);
  assert.match(missingNeg.failures.join('\n'), /skip-skinning-aux-or-shadow/);
});

test('Gate 3：正例与临界值通过，11 项单维度超阈值必挂，7 项消融与零深度负对照必判红', () => {
  assert.equal(evaluateRasterGate('gate3', GOOD_GATE3).pass, true);
  assert.equal(evaluateRasterGate('gate3', EXACT_GATE3).pass, true);
  const bundled = evaluateRasterGate('gate3', { ...GOOD_GATE3, negativeControls: NEG_GATE3 });
  assert.equal(bundled.pass, true);
  assert.equal(bundled.negativeControls.pass, true);

  const singleFails = [
    ['finalSrgb.psnrDb', 49.99],
    ['finalSrgb.rmse', 0.00316229],
    ['finalSrgb.diffGe5Pct', 0.1001],
    ['intermediate.aoRmse', 0.00201],
    ['intermediate.shaftRmse', 0.00301],
    ['intermediate.hdrSceneRelError', 0.0101],
    ['intermediate.hdrFxRelError', 0.0101],
    ['semantic.peakPositionRelError', 0.0301],
    ['semantic.plumeLengthRelError', 0.1001],
    ['semantic.bloomRadiusRelError', 0.1501],
    ['semantic.fireVigorRelError', 0.2001],
  ];
  for (const [mPath, badVal] of singleFails) {
    const s = setAt(clone(EXACT_GATE3), mPath, badVal);
    const r = evaluateRasterGate('gate3', s);
    assert.equal(r.pass, false, `Gate 3 ${mPath}=${badVal} 应判挂`);
    assert.equal(r.failures.length, 1);
    assert.match(r.failures[0], new RegExp(mPath.replace(/[.]/g, '\\.')));
  }

  for (const [negId, negSample] of Object.entries(NEG_GATE3)) {
    const r = evaluateRasterGate('gate3', negSample);
    assert.equal(r.pass, false, `Gate 3 负对照 ${negId} 必须判红`);
    assert.ok(r.checks.every((c) => c.validInput));
  }

  const leaked = evaluateRasterGate('gate3', { ...GOOD_GATE3, negativeControls: { ...NEG_GATE3, 'zero-depth-texture': GOOD_GATE3 } });
  assert.equal(leaked.pass, false);
  assert.match(leaked.failures.join('\n'), /zero-depth-texture 未判红/);
});

test('fail-closed：缺失字段、null、undefined、NaN、Infinity、越域值与非法入口一律判不通过', () => {
  const samples = { gate1: GOOD_GATE1, gate2: GOOD_GATE2, gate3: GOOD_GATE3 };
  const probePaths = {
    gate1: ['determinismDiffCount', 'unitScenes.psnrDb', 'unitScenes.ssim', 'unitScenes.diffGt5Pct', 'keyframes.inkMaskIou'],
    gate2: ['color.psnrDb', 'skinning.bbox2dIou', 'skinning.depthRelError', 'skinning.normalAngleRmsDeg', 'orderRunsDiffCount'],
    gate3: ['finalSrgb.psnrDb', 'finalSrgb.rmse', 'finalSrgb.diffGe5Pct', 'intermediate.aoRmse', 'semantic.fireVigorRelError'],
  };
  for (const gid of GATE_IDS) {
    for (const mPath of probePaths[gid]) {
      // 缺失字段
      assert.equal(evaluateRasterGate(gid, deleteAt(clone(samples[gid]), mPath)).pass, false, `${gid} 缺 ${mPath}`);
      // 非有限 / null / 类型错误
      for (const bad of [null, undefined, NaN, Infinity, -Infinity, '50', true, {}]) {
        const r = evaluateRasterGate(gid, setAt(clone(samples[gid]), mPath, bad));
        assert.equal(r.pass, false, `${gid}.${mPath}=${String(bad)} 必须 fail-closed`);
      }
    }
  }

  // 物理越域值（即使数值上看似满足 >= 或 <=，也不得放行）
  assert.equal(evaluateRasterGate('gate1', setAt(clone(GOOD_GATE1), 'unitScenes.ssim', 1.05)).pass, false);
  assert.equal(evaluateRasterGate('gate1', setAt(clone(GOOD_GATE1), 'unitScenes.diffGt5Pct', -0.01)).pass, false);
  assert.equal(evaluateRasterGate('gate1', setAt(clone(GOOD_GATE1), 'determinismDiffCount', -1)).pass, false);
  assert.equal(evaluateRasterGate('gate1', setAt(clone(GOOD_GATE1), 'determinismDiffCount', 0.5)).pass, false);
  assert.equal(evaluateRasterGate('gate2', setAt(clone(GOOD_GATE2), 'skinning.depthRelError', -0.0001)).pass, false);
  assert.equal(evaluateRasterGate('gate2', setAt(clone(GOOD_GATE2), 'skinning.normalAngleRmsDeg', -0.1)).pass, false);
  assert.equal(evaluateRasterGate('gate2', setAt(clone(GOOD_GATE2), 'skinning.bbox2dIou', 1.2)).pass, false);
  assert.equal(evaluateRasterGate('gate3', setAt(clone(GOOD_GATE3), 'finalSrgb.rmse', -0.001)).pass, false);
  assert.equal(evaluateRasterGate('gate3', setAt(clone(GOOD_GATE3), 'semantic.fireVigorRelError', -0.05)).pass, false);

  // 非法闸门 id、非对象样本、非法 negativeControls
  assert.equal(evaluateRasterGate('gate99', GOOD_GATE1).pass, false);
  assert.equal(evaluateRasterGate('gate1', null).pass, false);
  assert.equal(evaluateRasterGate('gate2', []).pass, false);
  assert.equal(evaluateRasterGate('gate3', 'bad').pass, false);
  assert.equal(evaluateRasterGate('gate1', { ...GOOD_GATE1, negativeControls: null }).pass, false);
  assert.equal(evaluateRasterGate('gate1', { ...GOOD_GATE1, negativeControls: [] }).pass, false);
});
