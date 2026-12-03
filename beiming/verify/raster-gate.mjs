// 光栅求法三道门机读校验与纯函数判定器（fail-closed）；规范见 beiming/sources/core/RASTER-GATES.md。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const freeze = (o) => { if (o && typeof o === 'object') { for (const v of Object.values(o)) freeze(v); Object.freeze(o); } return o; };
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const getAt = (obj, p) => p.split('.').reduce((c, k) => (isObj(c) && Object.hasOwn(c, k) ? c[k] : undefined), obj);

export const RASTER_GATES = freeze(JSON.parse(fs.readFileSync(path.join(HERE, 'raster-gate.json'), 'utf8')));
const DOMAINS = {
  count0: (v) => isNum(v) && Number.isInteger(v) && v >= 0, psnr: (v) => isNum(v) && v >= 0,
  unit: (v) => isNum(v) && v >= 0 && v <= 1, pct: (v) => isNum(v) && v >= 0 && v <= 100,
  nonNeg: (v) => isNum(v) && v >= 0, deg: (v) => isNum(v) && v >= 0 && v <= 180,
};
// [samplePath, thresholdPath, op, domain, hardBound, m4AnchorPath?]
const SPECS = freeze({
  gate1: [
    ['determinismDiffCount', 'determinismDiffCountMax', '<=', 'count0', [0, 0]],
    ['unitScenes.psnrDb', 'unitScenes.psnrMinDb', '>=', 'psnr', [45, 100]],
    ['unitScenes.ssim', 'unitScenes.ssimMin', '>=', 'unit', [0.992, 1]],
    ['unitScenes.diffGt5Pct', 'unitScenes.diffGt5PctMax', '<=', 'pct', [0, 0.2]],
    ['keyframes.psnrDb', 'keyframes.psnrMinDb', '>=', 'psnr', [42, 100]],
    ['keyframes.ssim', 'keyframes.ssimMin', '>=', 'unit', [0.99, 1]],
    ['keyframes.diffGt5Pct', 'keyframes.diffGt5PctMax', '<=', 'pct', [0, 0.5]],
    ['keyframes.inkMaskIou', 'keyframes.inkMaskIouMin', '>=', 'unit', [0.95, 1]],
  ],
  gate2: [
    ['color.psnrDb', 'color.psnrMinDb', '>=', 'psnr', [45, 100]],
    ['color.ssim', 'color.ssimMin', '>=', 'unit', [0.992, 1]],
    ['color.diffGt5Pct', 'color.diffGt5PctMax', '<=', 'pct', [0, 0.2]],
    ['skinning.bbox2dIou', 'skinning.bbox2dIouMin', '>=', 'unit', [0.95, 1]],
    ['skinning.depthRelError', 'skinning.depthRelErrorMax', '<=', 'nonNeg', [0, 0.001]],
    ['skinning.normalAngleRmsDeg', 'skinning.normalAngleRmsDegMax', '<=', 'deg', [0, 1]],
    ['orderRunsDiffCount', 'orderRunsDiffCountMax', '<=', 'count0', [0, 0]],
  ],
  gate3: [
    ['finalSrgb.psnrDb', 'finalSrgb.psnrMinDb', '>=', 'psnr', [50, 100], 'stepping_stone_1_post_chain.finalSrgbPsnrMinDb'],
    ['finalSrgb.rmse', 'finalSrgb.rmseMax', '<=', 'nonNeg', [0, 0.00316228], 'stepping_stone_1_post_chain.finalSrgbRmseMax'],
    ['finalSrgb.diffGe5Pct', 'finalSrgb.diffGe5PctMax', '<=', 'pct', [0, 0.1], 'stepping_stone_1_post_chain.finalSrgbDiffGe5PxRatioMaxPct'],
    ['intermediate.aoRmse', 'intermediate.aoRmseMax', '<=', 'nonNeg', [0, 0.002]],
    ['intermediate.shaftRmse', 'intermediate.shaftRmseMax', '<=', 'nonNeg', [0, 0.003]],
    ['intermediate.hdrSceneRelError', 'intermediate.hdrSceneRelErrorMax', '<=', 'nonNeg', [0, 0.01]],
    ['intermediate.hdrFxRelError', 'intermediate.hdrFxRelErrorMax', '<=', 'nonNeg', [0, 0.01]],
    ['semantic.peakPositionRelError', 'semantic.peakPositionMaxRelError', '<=', 'nonNeg', [0, 0.03], 'full_shot_fire_breath.peakPositionMaxRelError'],
    ['semantic.plumeLengthRelError', 'semantic.plumeLengthMaxRelError', '<=', 'nonNeg', [0, 0.1], 'full_shot_fire_breath.plumeLengthMaxRelError'],
    ['semantic.bloomRadiusRelError', 'semantic.bloomRadiusMaxRelError', '<=', 'nonNeg', [0, 0.15], 'full_shot_fire_breath.bloomRadiusMaxRelError'],
    ['semantic.fireVigorRelError', 'semantic.fireVigorMaxRelError', '<=', 'nonNeg', [0, 0.2], 'full_shot_fire_breath.fireVigorMaxRelError'],
  ],
});
export const GATE_IDS = Object.freeze(Object.keys(SPECS));
export const HARD_BOUNDS = freeze(Object.fromEntries(GATE_IDS.map((id) => [id, Object.fromEntries(SPECS[id].map(([, t, , , b]) => [t, b]))])));
export const REQUIRED_NEGATIVE_CONTROLS = freeze({
  gate1: ['disable-ink', 'disable-kuwahara', 'shift-step1-0.15'],
  gate2: ['freeze-bind-pose', 'skip-skinning-aux-or-shadow'],
  gate3: ['ablate-post-ao', 'ablate-particle-soft', 'ablate-post-bloom', 'ablate-post-volumetric', 'ablate-post-grade-cl', 'ablate-post-lens-fx', 'zero-depth-texture'],
});

function validateGateSection(gateId, cfg, errors) {
  const gate = getAt(cfg, `gates.${gateId}`), bounds = getAt(cfg, `safetyBounds.${gateId}`);
  if (!isObj(gate)) { errors.push(`gates.${gateId} 缺失或不是对象`); return; }
  if (gate.id !== gateId) errors.push(`gates.${gateId}.id 必须为 "${gateId}"`);
  if (typeof gate.name !== 'string' || !gate.name.trim()) errors.push(`gates.${gateId}.name 必须是非空字符串`);
  if (!isObj(gate.thresholds)) errors.push(`gates.${gateId}.thresholds 缺失或不是对象`);
  if (!isObj(bounds)) errors.push(`safetyBounds.${gateId} 缺失或不是对象`);
  for (const [, tPath, , , [hardLo, hardHi]] of SPECS[gateId]) {
    const val = getAt(gate.thresholds, tPath), b = isObj(bounds) && Object.hasOwn(bounds, tPath) ? bounds[tPath] : undefined;
    if (!isNum(val)) errors.push(`gates.${gateId}.thresholds.${tPath} 必须是有限数值`);
    else if (val < hardLo || val > hardHi) errors.push(`gates.${gateId}.thresholds.${tPath}=${val} 超出硬性安全上下界 [${hardLo}, ${hardHi}]`);
    if (!Array.isArray(b) || b.length !== 2 || !isNum(b[0]) || !isNum(b[1]) || b[0] > b[1]) errors.push(`safetyBounds.${gateId}.${tPath} 必须是合法的 [min, max] 数值对`);
    else {
      if (b[0] < hardLo || b[1] > hardHi) errors.push(`safetyBounds.${gateId}.${tPath}=[${b[0]}, ${b[1]}] 放宽了硬性安全上下界 [${hardLo}, ${hardHi}]`);
      if (isNum(val) && (val < b[0] || val > b[1])) errors.push(`gates.${gateId}.thresholds.${tPath}=${val} 超出 safetyBounds [${b[0]}, ${b[1]}]`);
    }
  }
  if (!Array.isArray(gate.negativeControls)) { errors.push(`gates.${gateId}.negativeControls 必须是数组`); return; }
  const seen = new Set();
  for (const item of gate.negativeControls) {
    if (!isObj(item) || typeof item.id !== 'string' || !item.id.trim() || typeof item.description !== 'string' || !item.description.trim()) { errors.push(`gates.${gateId}.negativeControls 条目缺 id 或 description`); continue; }
    if (seen.has(item.id)) errors.push(`gates.${gateId}.negativeControls 重复 id: ${item.id}`);
    seen.add(item.id);
  }
  for (const reqId of REQUIRED_NEGATIVE_CONTROLS[gateId]) if (!seen.has(reqId)) errors.push(`gates.${gateId}.negativeControls 缺少必测负对照 "${reqId}"`);
}

/** 校验机读闸文件结构、防篡改硬上下界、必测负对照及 Gate 3 与 gates-m4.json 的严格锚定。 */
export function validateRasterGateConfig(cfg, m4Gates) {
  const errors = [];
  if (!isObj(cfg)) return { ok: false, errors: ['配置根对象缺失或不是对象'] };
  if (cfg.format !== 'beiming.verify.raster-gate/1') errors.push(`format 必须为 "beiming.verify.raster-gate/1"，收到 ${JSON.stringify(cfg.format)}`);
  if (!isObj(cfg.gates)) errors.push('gates 缺失或不是对象');
  if (!isObj(cfg.safetyBounds)) errors.push('safetyBounds 缺失或不是对象');
  for (const id of GATE_IDS) validateGateSection(id, cfg, errors);
  if (!isObj(m4Gates)) errors.push('缺少 gates-m4.json 锚定对象');
  else for (const [, tPath, , , , m4Path] of SPECS.gate3) {
    if (!m4Path) continue;
    const anchor = getAt(m4Gates, m4Path), actual = getAt(cfg, `gates.gate3.thresholds.${tPath}`);
    if (!isNum(anchor)) { errors.push(`gates-m4.json 缺少有效数值 ${m4Path}`); continue; }
    if (isObj(m4Gates.gates) && getAt(m4Gates.gates, m4Path) !== anchor) errors.push(`gates-m4.json 顶层与 gates.${m4Path} 不一致`);
    if (actual !== anchor) errors.push(`gates.gate3.thresholds.${tPath}=${actual} 与 gates-m4.json (${m4Path}=${anchor}) 脱钩`);
  }
  return { ok: errors.length === 0, errors };
}

function evalMetrics(gateId, sample, thresholds) {
  const checks = [], failures = [];
  for (const [sPath, tPath, op, domain] of SPECS[gateId]) {
    const value = getAt(sample, sPath), threshold = getAt(thresholds, tPath), validInput = DOMAINS[domain](value);
    const pass = validInput && (op === '>=' ? value >= threshold : value <= threshold);
    const reason = !validInput ? `指标 ${sPath} 缺失或非法（收到 ${String(value)}）` : pass ? null : `指标 ${sPath}=${value} 未满足 ${op} ${threshold}`;
    checks.push({ metric: sPath, op, value, threshold, validInput, pass, ...(reason ? { reason } : {}) });
    if (reason) failures.push(reason);
  }
  return { pass: failures.length === 0, checks, failures };
}

/** 按指定闸门判定机算读数；缺失指标、NaN/Infinity/null、配置篡改或负对照漏检一律 fail-closed 判不通过。 */
export function evaluateRasterGate(gateId, sample, cfg = RASTER_GATES) {
  if (!GATE_IDS.includes(gateId)) return { gateId, pass: false, checks: [], failures: [`未知闸门 id: ${String(gateId)}`] };
  const cfgErrors = !isObj(cfg) ? ['闸配置缺失或不是对象'] : [];
  if (!cfgErrors.length) { if (cfg.format !== 'beiming.verify.raster-gate/1') cfgErrors.push('format 必须为 "beiming.verify.raster-gate/1"'); validateGateSection(gateId, cfg, cfgErrors); }
  if (cfgErrors.length) return { gateId, pass: false, checks: [], failures: cfgErrors.map((e) => `配置非法: ${e}`) };
  if (!isObj(sample)) return { gateId, pass: false, checks: [], failures: ['读数样本缺失或不是对象'] };
  const gate = cfg.gates[gateId], primary = evalMetrics(gateId, sample, gate.thresholds), failures = [...primary.failures];
  let negativeControls;
  if (Object.hasOwn(sample, 'negativeControls') && sample.negativeControls !== undefined) {
    const results = {}, reqIds = [...new Set([...REQUIRED_NEGATIVE_CONTROLS[gateId], ...gate.negativeControls.map((c) => c.id)])];
    if (!isObj(sample.negativeControls)) { failures.push('negativeControls 必须是对象'); negativeControls = { checked: true, pass: false, results }; }
    else {
      let allCaught = true;
      for (const negId of reqIds) {
        const negSample = Object.hasOwn(sample.negativeControls, negId) ? sample.negativeControls[negId] : undefined;
        if (!isObj(negSample)) { allCaught = false; results[negId] = { caught: false, reason: '缺少负对照样本' }; failures.push(`负对照 ${negId} 缺失或不是对象`); continue; }
        const neg = evalMetrics(gateId, negSample, gate.thresholds), validInputs = neg.checks.every((c) => c.validInput), caught = !neg.pass && validInputs;
        results[negId] = { caught, failures: neg.failures, validInputs };
        if (!caught) { allCaught = false; failures.push(validInputs ? `负对照 ${negId} 未判红（必须被闸门拦下）` : `负对照 ${negId} 含缺失或非法读数，不能作为有效负对照`); }
      }
      negativeControls = { checked: true, pass: allCaught, results };
    }
  }
  return { gateId, pass: failures.length === 0, checks: primary.checks, failures, ...(negativeControls ? { negativeControls } : {}) };
}
