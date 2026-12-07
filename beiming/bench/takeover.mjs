// 硬表面接管记录。四道门只读快照，墙钟、版本查询和文件读写均在 CLI 边界。
// verify 的预登记（文件或 Git）、帧包清单和隐藏场景清单都用发布方独立提供的摘要核对。
// resolve 的 --expected-digest 与 --expected-commit 由发布方从记录之外提供。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { parseArgs, types } from 'node:util';
import { isCalendarDate } from '../cards/status.mjs';
import { CliError, envelope, isMain, sha256 } from '../kernel/cli.mjs';
import { exactBinomialTest } from './blind-suite.mjs';
import { ALLOWED_RENDERERS, hasDuplicateJsonKeys, hasPrivateMarker, isSafeRepoRelativePath } from './publish.mjs';
import { parseIsoTimestamp } from './wall.mjs';

export const TAKEOVER_THRESHOLDS = frozen({
  filmType: 'hard-surface',
  blindMinEffectivePairs: 30, blindMaxEffectivePairs: 20_000, blindMinNegCalPairs: 2, blindAlpha: 0.05,
  speedMaxSteadySecPerFrame: 2.97, speedTargetSteadySecPerFrame: 1.38, speedMaxPackSecPerFrame: 5.0,
  speedRequiredWidth: 1920, speedRequiredHeight: 1080, speedMinSpp: 256,
  // 公开代号对应 1,458,021 个三角形、117 个网格、140 个实例、23 个镜像的平材质机体。
  speedSpec: { sceneId: 'hard-surface-heavy', frame: 70, width: 1920, height: 1080, spp: 256, platform: 'linux', backend: 'vulkan', device: 'RTX 5090' },
  packParityMaxChannelDiff: 1e-3, packParityMinScenes: 2, packParityMinFramesPerScene: 2,
  hiddenMinScenes: 3, hiddenMaxHdrFlipRatio: 1.25, hiddenEnergyRatioMin: 0.95, hiddenEnergyRatioMax: 1.05,
  hiddenRequiredChannels: ['color', 'diffuseDirect', 'diffuseIndirect', 'glossyDirect', 'glossyIndirect',
    'transmissionDirect', 'transmissionIndirect', 'emission', 'environment'],
  hiddenMaxLumaRelativeDiff: 0.03, parallelComparisonDays: 28,
});
const limits = TAKEOVER_THRESHOLDS;
const FORMAT = 'takeover-record/0.1';
export const TAKEOVER_SUMMARY_FORMAT = 'hard-surface-takeover-summary/0.1';
const DAY_NS = 86_400_000_000_000n;
const SHA = /^sha256:[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{4,64}$/i;
const PACK_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]*(?:@[1-9]\d*)?$/;
const reject = message => { throw new RangeError(message); };

function publicText(text) {
  const plain = text.normalize('NFKC').replace(/\p{Cf}/gu, '');
  // 公开字段中只有格式版本允许斜杠。输入文件的位置由 CLI 单独处理。
  if (!text.isWellFormed() || (text !== FORMAT && /[\\/]/.test(plain)) || /(?:^|\W)[a-z]:|exams-hidden/i.test(plain)) {
    reject('输入含私有路径或无效文本');
  }
  return text;
}

// 先验描述符再取值。对象一律复制到空原型，数组只接受连续的自有下标。
function snapshot(value, optional = [], depth = 0) {
  if (typeof value === 'string') return publicText(value);
  if (value === 0) return 0; // JSON 数字往返后负零也记为零。
  if (value === null || typeof value === 'boolean' || Number.isFinite(value)) return value;
  if (typeof value !== 'object' || types.isProxy(value) || depth > 16) reject('需要有限深度的普通 JSON 数据');
  const array = Array.isArray(value);
  const proto = Object.getPrototypeOf(value);
  if (array ? proto !== Array.prototype : proto !== null && proto !== Object.prototype) reject('数据原型无效');
  const keys = Reflect.ownKeys(value);
  const read = key => {
    const slot = Object.getOwnPropertyDescriptor(value, key);
    if (!slot?.enumerable || !Object.hasOwn(slot, 'value')) reject('只允许可枚举的自有数据属性');
    return slot.value;
  };
  if (array) {
    if (keys.length !== value.length + 1) reject('数组含空位或额外字段');
    return Array.from({ length: value.length }, (_, i) => snapshot(read(i), [], depth + 1));
  }
  const copy = Object.create(null);
  for (const key of keys) {
    if (typeof key !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(key)) reject('非法字段');
    publicText(key);
    const item = read(key);
    if (item !== undefined || !optional.includes(key)) copy[key] = snapshot(item, [], depth + 1);
  }
  return copy;
}

function fields(obj, required, optional = []) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) reject('需要证据对象');
  if (!Object.keys(obj).every(key => required.includes(key) || optional.includes(key))) reject('含未登记字段');
  for (const key of required) if (!Object.hasOwn(obj, key)) reject(`缺少 ${key}`);
}

function integer(value, field, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) reject(`${field} 计数无效`);
}
function number(value, field, positive = false) {
  if (!Number.isFinite(value) || (positive ? value <= 0 : value < 0)) reject(`${field} 读数无效`);
}
function boolean(value, field) {
  if (typeof value !== 'boolean') reject(`${field} 应为布尔值`);
}
function matches(value, pattern, field) {
  if (typeof value !== 'string' || !pattern.test(value)) reject(`${field} 格式无效`);
}
function frozen(value) {
  if (value !== null && typeof value === 'object') {
    for (const part of Object.values(value)) frozen(part);
    Object.freeze(value);
  }
  return value;
}

// 逐层排序键，保留数组顺序，不调用对象继承的 toJSON。
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}
const digest = value => 'sha256:' + sha256(canonical(value));
function verifySpecDigest(spec, expected, field) {
  matches(expected, SHA, field);
  if (digest(spec) !== expected) reject(`${field} 与发布方固定的摘要不符`);
}

const PREREG_FIELDS = ['preregCommit', 'preregCommittedAt', 'pairManifestDigest', 'preregisteredAt',
  'effectiveSampleSize', 'kCritFailAtOrAbove', 'negativeCalibrationTotal', 'dynamicClipsCount'];
function blindGate(b, prereg, expectedPreregDigest) {
  fields(b, [...PREREG_FIELDS, 'firstViewedAt', 'correctCount', 'negativeCalibrationCaught', 'dynamicClipsPassed', 'preregDigest'], ['verdict', 'pass', 'ok', 'passed', 'waiver']);
  fields(prereg, PREREG_FIELDS);
  matches(expectedPreregDigest, SHA, 'expectedPreregDigest');
  if (expectedPreregDigest !== digest(prereg) || expectedPreregDigest !== b.preregDigest ||
      PREREG_FIELDS.some(key => b[key] !== prereg[key])) reject('盲选证据与可信预登记不符');
  matches(prereg.preregCommit, COMMIT, 'preregCommit');
  matches(prereg.pairManifestDigest, SHA, 'pairManifestDigest');
  const committed = parseIsoTimestamp(prereg.preregCommittedAt, 'preregCommittedAt');
  const registered = parseIsoTimestamp(b.preregisteredAt, 'preregisteredAt');
  const viewed = parseIsoTimestamp(b.firstViewedAt, 'firstViewedAt');
  if (committed.epochNs > registered.epochNs) reject('预登记提交晚于登记时刻');
  // 和盲选套件的精确样本量搜索采用相同上限，避免不可信计数触发无界尾和。
  integer(b.effectiveSampleSize, 'effectiveSampleSize', 1, limits.blindMaxEffectivePairs);
  integer(b.kCritFailAtOrAbove, 'kCritFailAtOrAbove', 1, b.effectiveSampleSize);
  integer(b.correctCount, 'correctCount', 0, b.effectiveSampleSize);
  integer(b.negativeCalibrationTotal, 'negativeCalibrationTotal', 1);
  integer(b.negativeCalibrationCaught, 'negativeCalibrationCaught', 0, b.negativeCalibrationTotal);
  integer(b.dynamicClipsCount, 'dynamicClipsCount', 1);
  boolean(b.dynamicClipsPassed, 'dynamicClipsPassed');
  // 唯一的临界值 k 满足 P(X≥k) ≤ α < P(X≥k−1)。
  const tail = successes => exactBinomialTest({ successes, trials: prereg.effectiveSampleSize, p0: 0.5, alternative: 'greater' }).pValue;
  if (!(tail(prereg.kCritFailAtOrAbove) <= limits.blindAlpha && tail(prereg.kCritFailAtOrAbove - 1) > limits.blindAlpha)) {
    reject('预登记拒绝线与精确单侧二项检验不符');
  }
  const reasons = [];
  if (registered.epochNs >= viewed.epochNs) reasons.push('预登记必须严格早于首次看片');
  if (b.effectiveSampleSize < limits.blindMinEffectivePairs) reasons.push('有效样本不足');
  if (b.negativeCalibrationTotal < limits.blindMinNegCalPairs) reasons.push('负校准样本不足');
  if (b.negativeCalibrationCaught !== b.negativeCalibrationTotal) reasons.push('负校准漏抓');
  if (b.correctCount >= b.kCritFailAtOrAbove) reasons.push('辨认数达到拒绝线');
  if (b.dynamicClipsCount < 3 || !b.dynamicClipsPassed) reasons.push('动态片段不足三段或未通过');
  const passed = reasons.length === 0;
  for (const key of ['ok', 'passed', 'pass']) if (Object.hasOwn(b, key)) boolean(b[key], key);
  if ((Object.hasOwn(b, 'pass') && b.pass !== passed) ||
      (Object.hasOwn(b, 'verdict') && b.verdict !== passed && b.verdict !== (passed ? 'pass' : 'fail'))) {
    reject('盲选自报结论与重算结果矛盾');
  }
  if (!Object.hasOwn(b, 'waiver')) return { passed, reasons };
  // 负责人免除只顶替按预登记规则因负校准漏抓作废、别的读数都没触线的那一次，推翻不了真没过的盲选。
  const w = b.waiver;
  fields(w, ['decidedBy', 'decidedAt', 'quote', 'voidReason']);
  if (w.decidedBy !== '负责人') reject('盲选只能由负责人决定免除');
  for (const key of ['quote', 'voidReason']) {
    if (typeof w[key] !== 'string' || !/[\p{L}\p{N}]/u.test(w[key])) reject(`免除的 ${key} 不能为空`);
  }
  if (parseIsoTimestamp(w.decidedAt, 'waiver.decidedAt').epochNs < viewed.epochNs) reject('免除决定早于首次看片');
  if (reasons.join() !== '负校准漏抓') reject('免除只适用于仅因负校准漏抓而作废的盲选');
  return { passed, reasons, waived: true };
}

function boundCommit(value, coreCommit) {
  matches(value, COMMIT, 'coreCommit');
  if (coreCommit !== undefined && value !== coreCommit) reject('实测提交与签发提交不符');
}

function speedGate(s, coreCommit, decision) {
  fields(s, ['width', 'height', 'spp', 'steadySecPerFrame', 'packSecPerFrame', 'twoRunBitExact', 'run1Hash', 'run2Hash', 'run1', 'run2']);
  for (const key of ['width', 'height', 'spp']) integer(s[key], key, 1);
  number(s.steadySecPerFrame, 'steadySecPerFrame', true);
  number(s.packSecPerFrame, 'packSecPerFrame');
  boolean(s.twoRunBitExact, 'twoRunBitExact');
  matches(s.run1Hash, SHA, 'run1Hash');
  matches(s.run2Hash, SHA, 'run2Hash');
  const specKeys = Object.keys(limits.speedSpec);
  for (const key of ['run1', 'run2']) {
    const run = s[key];
    fields(run, [...specKeys, 'hash', 'steadySecPerFrame', 'packSecPerFrame', 'runId', 'startedAt', 'finishedAt', 'statsDigest', 'coreCommit']);
    matches(run.statsDigest, SHA, 'statsDigest');
    matches(run.runId, /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/, 'runId');
    if (hasPrivateMarker(run.runId)) reject('运行标识含私有信息');
    boundCommit(run.coreCommit, coreCommit);
    if (specKeys.some(k => run[k] !== limits.speedSpec[k])) reject('运行配置与冻结重场景规格不符');
    if (run.hash !== s[key + 'Hash']) reject('运行产物与汇总哈希不符');
    number(run.steadySecPerFrame, 'steadySecPerFrame', true);
    number(run.packSecPerFrame, 'packSecPerFrame');
  }
  if (s.run1.coreCommit !== s.run2.coreCommit) reject('两遍运行的被测提交不一致');
  if (s.run1.runId === s.run2.runId || s.run1.statsDigest === s.run2.statsDigest) reject('两遍运行需要不同回执和独立统计摘要');
  const firstStart = parseIsoTimestamp(s.run1.startedAt, 'run1.startedAt').epochNs;
  const firstEnd = parseIsoTimestamp(s.run1.finishedAt, 'run1.finishedAt').epochNs;
  const secondStart = parseIsoTimestamp(s.run2.startedAt, 'run2.startedAt').epochNs;
  const secondEnd = parseIsoTimestamp(s.run2.finishedAt, 'run2.finishedAt').epochNs;
  if (firstStart >= firstEnd || firstEnd > secondStart || secondStart >= secondEnd) reject('两遍运行时间区间无效或重叠');
  if (decision !== undefined && secondEnd > decision) reject('速度实测尚未在签发时完成');
  for (const [run, elapsedNs] of [[s.run1, firstEnd - firstStart], [s.run2, secondEnd - secondStart]]) {
    const requiredNs = Math.round((run.steadySecPerFrame + run.packSecPerFrame) * 1e9);
    if (!Number.isFinite(requiredNs) || elapsedNs < BigInt(requiredNs)) reject('运行时间窗短于稳态与打包耗时之和');
  }
  for (const key of ['width', 'height', 'spp']) {
    if (s[key] !== limits.speedSpec[key]) reject('汇总配置与双遍运行不符');
  }
  for (const key of ['steadySecPerFrame', 'packSecPerFrame']) {
    if (s[key] !== Math.max(s.run1[key], s.run2[key])) reject('汇总耗时与双遍最慢读数不符');
  }
  if (s.twoRunBitExact && s.run1Hash !== s.run2Hash) reject('逐位相同声明与两次哈希矛盾');
  const reasons = [];
  if (s.steadySecPerFrame > limits.speedMaxSteadySecPerFrame) reasons.push('稳态超时');
  if (s.packSecPerFrame > limits.speedMaxPackSecPerFrame) reasons.push('打包超时');
  if (!s.twoRunBitExact) reasons.push('两次运行未通过逐位比对');
  return { passed: reasons.length === 0, reasons, withinEngineeringTarget: s.steadySecPerFrame <= limits.speedTargetSteadySecPerFrame };
}

function scenesGate(raw, keys, idKey, idPattern, minimum, check) {
  fields(raw, ['scenes', 'coreCommit']);
  if (!Array.isArray(raw.scenes) || raw.scenes.length < minimum) reject('场景数量不足');
  const seen = new Set(), reasons = [];
  for (const scene of raw.scenes) {
    fields(scene, keys);
    const id = scene[idKey];
    matches(id, idPattern, idKey);
    // 隐藏场景的十进制序号不因补零而变成另一个场景。
    const identity = idKey === 'sceneId' ? id.replace(/^hidden-0*(\d+)$/, '$1') : id;
    if (hasPrivateMarker(id) || seen.has(identity)) reject('场景标识非公开或重复');
    seen.add(identity);
    check(scene, reasons);
  }
  return { passed: reasons.length === 0, reasons };
}
function packGate(raw, coreCommit, spec, expectedDigest) {
  verifySpecDigest(spec, expectedDigest, 'expectedPackParitySpecDigest');
  const result = scenesGate(raw, ['id', 'frameCount', 'mismatchCount', 'enginePackHash', 'referencePackHash', 'maxChannelDiff'],
    'id', PACK_ID, limits.packParityMinScenes, (s, reasons) => {
      integer(s.frameCount, 'frameCount', limits.packParityMinFramesPerScene);
      integer(s.mismatchCount, 'mismatchCount');
      matches(s.enginePackHash, SHA, 'enginePackHash');
      matches(s.referencePackHash, SHA, 'referencePackHash');
      number(s.maxChannelDiff, 'maxChannelDiff');
      if (s.mismatchCount !== 0 || s.maxChannelDiff > limits.packParityMaxChannelDiff) reasons.push(`${s.id} 帧包比对失败`);
    });
  boundCommit(raw.coreCommit, coreCommit);
  for (const key of ['enginePackHash', 'referencePackHash']) {
    if (new Set(raw.scenes.map(s => s[key])).size !== raw.scenes.length) reject(`${key} 在不同场景重复`);
  }
  const pairs = raw.scenes.map(s => [s.enginePackHash, s.referencePackHash].sort().join('|'));
  if (new Set(pairs).size !== pairs.length) reject('不同场景复用了同一无序帧包对');
  fields(spec, ['requiredScenes', 'minFramesPerScene']);
  integer(spec.minFramesPerScene, 'minFramesPerScene', limits.packParityMinFramesPerScene);
  const ids = spec.requiredScenes;
  if (!Array.isArray(ids) || ids.length < limits.packParityMinScenes || new Set(ids).size !== ids.length) reject('必测场景清单无效');
  const covered = new Map(raw.scenes.map(s => [s.id, s.frameCount]));
  for (const id of ids) {
    matches(id, PACK_ID, 'requiredScenes');
    if (!covered.has(id)) reject('帧包未覆盖冻结清单中的必测场景');
    if (covered.get(id) < spec.minFramesPerScene) reject('必测场景的帧数低于冻结清单要求');
  }
  return result;
}
const LUMA = ['lumaP01Diff', 'lumaP50Diff', 'lumaP99Diff'];
const PROFILES = ['physical', 'production'];
const HIDDEN_ID = /^hidden-\d+$/;
function sceneLightgroups(spec) {
  fields(spec, ['scenes']);
  if (!Array.isArray(spec.scenes) || spec.scenes.length < limits.hiddenMinScenes) reject('隐藏场景清单数量不足');
  const byScene = new Map();
  for (const scene of spec.scenes) {
    fields(scene, ['sceneId', 'lightgroups']);
    matches(scene.sceneId, HIDDEN_ID, 'sceneId');
    if (byScene.has(scene.sceneId)) reject('隐藏场景清单标识重复');
    const groups = scene.lightgroups;
    if (!Array.isArray(groups) || !groups.length || new Set(groups).size !== groups.length) reject('分灯组清单为空或重复');
    for (const name of groups) {
      matches(name, /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/, '分灯组名称');
      if (hasPrivateMarker(name)) reject('分灯组名称含私有信息');
    }
    byScene.set(scene.sceneId, groups);
  }
  return byScene;
}
function exceedsFlipLimit(ch) {
  if (ch.name !== 'color') {
    number(ch.hdrFlipRatio, 'hdrFlipRatio');
    return ch.hdrFlipRatio > limits.hiddenMaxHdrFlipRatio;
  }
  number(ch.floorMean, 'floorMean', true);
  if (ch.floorMean > 1) reject('floorMean 超出 (0, 1] 范围');
  number(ch.hdrFlipValue, 'hdrFlipValue');
  if (ch.hdrFlipValue > 1) reject('hdrFlipValue 超出 [0, 1] 范围');
  const ratio = ch.hdrFlipValue / ch.floorMean;
  if (Object.hasOwn(ch, 'hdrFlipRatio')) {
    number(ch.hdrFlipRatio, 'hdrFlipRatio');
    if (Math.abs(ch.hdrFlipRatio - ratio) > 1e-6) reject('color 通道自报比值与地板重算结果矛盾');
  }
  return ch.hdrFlipValue > limits.hiddenMaxHdrFlipRatio * ch.floorMean;
}
function checkChannels(profile, label, reasons) {
  if (!Array.isArray(profile.channels)) reject('缺少逐通道读数');
  const names = new Set();
  let failed = 0, blackMismatches = 0;
  for (const ch of profile.channels) {
    const color = ch?.name === 'color';
    const readings = color ? ['floorMean', 'hdrFlipValue'] : ['hdrFlipRatio'];
    fields(ch, ['name', 'refBlack', 'coreBlack', 'energyRatio', ...readings], color ? ['hdrFlipRatio'] : []);
    if (!limits.hiddenRequiredChannels.includes(ch.name)) {
      matches(ch.name, /^lightgroup:[a-zA-Z0-9][a-zA-Z0-9_.-]*$/, '分灯组名称');
      if (hasPrivateMarker(ch.name)) reject('分灯组名称含私有信息');
    }
    if (names.has(ch.name)) reject('通道名重复');
    names.add(ch.name);
    boolean(ch.refBlack, 'refBlack');
    boolean(ch.coreBlack, 'coreBlack');
    if (ch.refBlack) {
      if (color) reject('color 参考通道不能为全黑');
      if (ch.energyRatio !== null) number(ch.energyRatio, 'energyRatio');
      if (ch.hdrFlipRatio !== null) number(ch.hdrFlipRatio, 'hdrFlipRatio');
      if (!ch.coreBlack) { blackMismatches++; failed++; }
      else if (ch.hdrFlipRatio !== null && ch.hdrFlipRatio !== 0) reject('全黑通道的 HDR 差异与读数矛盾');
    } else {
      if (!Number.isFinite(ch.energyRatio)) reject('非全黑通道缺少有限能量比');
      const flipFailed = exceedsFlipLimit(ch);
      if (flipFailed || ch.coreBlack || ch.energyRatio < limits.hiddenEnergyRatioMin || ch.energyRatio > limits.hiddenEnergyRatioMax) failed++;
    }
  }
  if (!limits.hiddenRequiredChannels.every(name => names.has(name)) || names.size <= limits.hiddenRequiredChannels.length) {
    reject('缺少必测光路通道或分灯组');
  }
  if (profile.channelsChecked !== names.size || profile.failedChannels !== failed || profile.blackChannelMismatches !== blackMismatches) {
    reject('通道计数与逐通道重算结果矛盾');
  }
  if (blackMismatches) reasons.push(`${label} 全黑通道失配`);
  if (failed) reasons.push(`${label} 通道检查失败`);
  return names;
}
function hiddenGate(raw, coreCommit, spec, expectedDigest) {
  verifySpecDigest(spec, expectedDigest, 'expectedHiddenSpecDigest');
  const groups = sceneLightgroups(spec);
  const result = scenesGate(raw, ['sceneId', ...PROFILES, 'renderNegativeCaught', 'lightNegativeCaught'],
    'sceneId', HIDDEN_ID, limits.hiddenMinScenes, (s, reasons) => {
      if (!groups.has(s.sceneId)) reject('隐藏场景与发布方清单不符');
      let firstProfileNames;
      for (const profile of PROFILES) {
        const p = s[profile], label = s.sceneId + ' ' + profile;
        fields(p, ['hdrFlipRatio', 'energyRatioMin', 'energyRatioMax', ...LUMA, 'channels', 'channelsChecked', 'failedChannels', 'blackChannelMismatches']);
        integer(p.channelsChecked, 'channelsChecked', 1);
        integer(p.failedChannels, 'failedChannels', 0, p.channelsChecked);
        integer(p.blackChannelMismatches, 'blackChannelMismatches');
        const names = checkChannels(p, label, reasons);
        if (!groups.get(s.sceneId).every(name => names.has('lightgroup:' + name))) reject('缺少清单要求的分灯组通道');
        if (firstProfileNames && (names.size !== firstProfileNames.size || [...names].some(name => !firstProfileNames.has(name)))) {
          reject('同一隐藏场景两套参考的通道覆盖不一致');
        }
        firstProfileNames = names;
        number(p.hdrFlipRatio, 'hdrFlipRatio');
        number(p.energyRatioMin, 'energyRatioMin', true);
        number(p.energyRatioMax, 'energyRatioMax', true);
        if (p.energyRatioMin > p.energyRatioMax) reject('能量区间倒置');
        if (p.hdrFlipRatio > limits.hiddenMaxHdrFlipRatio) reasons.push(`${label} HDR 翻转比超限`);
        if (p.energyRatioMin < limits.hiddenEnergyRatioMin || p.energyRatioMax > limits.hiddenEnergyRatioMax) reasons.push(`${label} 能量越界`);
        for (const key of LUMA) {
          if (!Number.isFinite(p[key])) reject(`${key} 读数无效`);
          if (Math.abs(p[key]) > limits.hiddenMaxLumaRelativeDiff) reasons.push(`${label} ${key} 超限`);
        }
      }
      for (const key of ['renderNegativeCaught', 'lightNegativeCaught']) {
        boolean(s[key], key);
        if (!s[key]) reasons.push(`${s.sceneId} ${key} 负对照漏抓`);
      }
    });
  if (raw.scenes.length !== groups.size) reject('隐藏场景未完整覆盖发布方清单');
  boundCommit(raw.coreCommit, coreCommit);
  return result;
}

export function verifyBlindGate(raw, options) {
  const b = snapshot(raw), opts = snapshot(options);
  fields(opts, ['prereg', 'expectedPreregDigest']);
  return blindGate(b, opts.prereg, opts.expectedPreregDigest);
}
export const verifySpeedGate = raw => speedGate(snapshot(raw));
export function verifyPackParityGate(raw, options = {}) {
  const opts = snapshot(options);
  fields(opts, ['packParitySpec', 'expectedPackParitySpecDigest']);
  return packGate(snapshot(raw), undefined, opts.packParitySpec, opts.expectedPackParitySpecDigest);
}
export function verifyHiddenLevel5Gate(raw, options = {}) {
  const opts = snapshot(options);
  fields(opts, ['hiddenSpec', 'expectedHiddenSpecDigest']);
  return hiddenGate(snapshot(raw), undefined, opts.hiddenSpec, opts.expectedHiddenSpecDigest);
}
const gateNames = ['blind', 'speed', 'packParity', 'hiddenLevel5'];
const specFields = ['blindPrereg', 'expectedPreregDigest', 'packParitySpec', 'expectedPackParitySpecDigest', 'hiddenSpec', 'expectedHiddenSpecDigest'];

function issue({ filmType, decidedAt, coreCommit, blindPrereg, expectedPreregDigest, packParitySpec, expectedPackParitySpecDigest,
  hiddenSpec, expectedHiddenSpecDigest, evidence }) {
  if (filmType !== limits.filmType) reject('只接受硬表面片型');
  const decision = parseIsoTimestamp(decidedAt, 'decidedAt').epochNs;
  matches(coreCommit, COMMIT, 'coreCommit');
  fields(evidence, gateNames);
  const gates = {
    blind: blindGate(evidence.blind, blindPrereg, expectedPreregDigest), speed: speedGate(evidence.speed, coreCommit, decision),
    packParity: packGate(evidence.packParity, coreCommit, packParitySpec, expectedPackParitySpecDigest),
    hiddenLevel5: hiddenGate(evidence.hiddenLevel5, coreCommit, hiddenSpec, expectedHiddenSpecDigest),
  };
  const evidenceDigests = { ...Object.fromEntries(gateNames.map(name => [name, digest(evidence[name])])),
    blindPrereg: expectedPreregDigest, packParitySpec: expectedPackParitySpecDigest, hiddenSpec: expectedHiddenSpecDigest };
  const viewed = parseIsoTimestamp(evidence.blind.firstViewedAt, 'firstViewedAt').epochNs;
  if (viewed <= parseIsoTimestamp(blindPrereg.preregisteredAt, 'preregisteredAt').epochNs || decision < viewed) {
    reject('签发要求预登记早于首次看片，首次看片不晚于签发');
  }
  if (gates.blind.waived && decision < parseIsoTimestamp(evidence.blind.waiver.decidedAt, 'waiver.decidedAt').epochNs) reject('免除决定晚于签发');
  const approved = gateNames.every(name => gates[name].passed || (name === 'blind' && gates.blind.waived === true));
  const body = { format: FORMAT, filmType, decidedAt, coreCommit, blindPrereg, expectedPreregDigest, packParitySpec, expectedPackParitySpecDigest,
    hiddenSpec, expectedHiddenSpecDigest, evidence, evidenceDigests, gates, approved };
  return frozen({ ...body, recordDigest: digest(body) });
}

export function evaluateTakeoverGate(raw) {
  const input = snapshot(raw, ['filmType']);
  fields(input, ['decidedAt', 'coreCommit', ...specFields, ...gateNames], ['filmType']);
  const { blind, speed, packParity, hiddenLevel5, ...metadata } = input;
  return issue({ filmType: limits.filmType, ...metadata, evidence: Object.assign(Object.create(null), { blind, speed, packParity, hiddenLevel5 }) });
}

const pins = ['expectedDigest', 'expectedCommit'];
/** 离线重算证据和记录摘要。发布路由还要对照发布方独立保存的两个值。 */
export function verifyTakeoverRecord(raw, options = {}) {
  const r = snapshot(raw), opts = snapshot(options, pins);
  fields(opts, [], pins);
  fields(r, ['format', 'filmType', 'decidedAt', 'coreCommit', ...specFields, 'evidence', 'evidenceDigests', 'gates', 'approved', 'recordDigest']);
  if (r.format !== FORMAT) reject('记录版本无效');
  if (Object.hasOwn(opts, 'expectedDigest')) {
    matches(opts.expectedDigest, SHA, 'expectedDigest');
    if (opts.expectedDigest !== r.recordDigest) reject('记录与外部可信摘要不符');
  }
  if (Object.hasOwn(opts, 'expectedCommit')) {
    matches(opts.expectedCommit, COMMIT, 'expectedCommit');
    if (opts.expectedCommit !== r.coreCommit) reject('记录与待发布提交不符');
  }
  const expected = issue(r);
  if (canonical(r) !== canonical(expected)) reject('记录内容或摘要与重算结果矛盾');
  return expected;
}

export function resolveHardSurfaceRenderer(raw = {}) {
  const keys = ['record', 'asOf', 'explicitSource', 'allowUntrustedOffline', ...pins];
  const args = snapshot(raw, keys);
  fields(args, [], keys);
  const { record, asOf, explicitSource, allowUntrustedOffline = false, ...expected } = args;
  boolean(allowUntrustedOffline, 'allowUntrustedOffline');
  if (record == null && Object.keys(expected).length) reject('外部可信值缺少对应记录');
  if (record != null && !allowUntrustedOffline) fields(expected, pins);
  const verified = record == null ? null : verifyTakeoverRecord(record, expected);
  if (explicitSource != null && !ALLOWED_RENDERERS.includes(explicitSource)) reject('未知帧源');
  if (!verified?.approved) {
    return { defaultSource: 'blender', takeoverActive: false, parallelComparisonActive: false, legacyRole: 'primary', effectiveSource: explicitSource ?? 'blender' };
  }
  // 由调用方提供时钟，避免默认查询把已到期的窗口重新打开。
  const start = parseIsoTimestamp(verified.decidedAt, 'decidedAt').epochNs;
  const elapsed = parseIsoTimestamp(asOf, 'asOf').epochNs - start;
  if (elapsed < 0n) reject('查询时刻早于签发时刻');
  const remaining = Math.max(0, limits.parallelComparisonDays - Number(elapsed / DAY_NS));
  return {
    defaultSource: 'core', takeoverActive: true, parallelComparisonActive: remaining > 0, comparisonDaysRemaining: remaining,
    legacyRole: remaining ? 'parallel-comparison' : 'oracle-only', effectiveSource: explicitSource ?? 'core',
    ...(remaining === 0 && explicitSource === 'blender' ? { legacyOracleOverride: true } : {}),
  };
}

const VERIFIED_SUMMARIES = new WeakSet();
export const isVerifiedTakeoverSummary = value => value !== null && typeof value === 'object' && VERIFIED_SUMMARIES.has(value);

/** 校验接管记录后投影为不含裸摘要、提交号与隐藏场景名的看板公开摘要。 */
export function toPublicTakeoverSummary(raw, options = {}) {
  const optKeys = ['asOf', 'allowUntrustedOffline', ...pins];
  const opts = snapshot(options, optKeys);
  fields(opts, ['asOf'], optKeys.filter(k => k !== 'asOf'));
  const { asOf, allowUntrustedOffline = false, ...expected } = opts;
  boolean(allowUntrustedOffline, 'allowUntrustedOffline');
  if (!allowUntrustedOffline) fields(expected, pins);
  const verified = verifyTakeoverRecord(raw, expected);
  const effectiveAsOf = typeof asOf === 'string' && isCalendarDate(asOf) ? `${asOf}T23:59:59.999999999Z` : asOf;
  const elapsed = parseIsoTimestamp(effectiveAsOf, 'asOf').epochNs - parseIsoTimestamp(verified.decidedAt, 'decidedAt').epochNs;
  if (elapsed < 0n) reject('查询时刻早于签发时刻');
  const routing = resolveHardSurfaceRenderer({ record: verified, asOf: effectiveAsOf, allowUntrustedOffline: true });
  const maxChannelDiff = verified.evidence.packParity.scenes.reduce((m, s) => Math.max(m, s.maxChannelDiff), 0);
  const mismatchCount = verified.evidence.packParity.scenes.reduce((sum, s) => sum + s.mismatchCount, 0);
  let passedSceneCount = 0;
  let negativeControlsCaughtCount = 0;
  for (const scene of verified.evidence.hiddenLevel5.scenes) {
    const negOk = scene.renderNegativeCaught && scene.lightNegativeCaught;
    const profilesOk = PROFILES.every((profile) => {
      const p = scene[profile];
      return p.failedChannels === 0
        && p.blackChannelMismatches === 0
        && p.hdrFlipRatio <= limits.hiddenMaxHdrFlipRatio
        && p.energyRatioMin >= limits.hiddenEnergyRatioMin
        && p.energyRatioMax <= limits.hiddenEnergyRatioMax
        && LUMA.every((key) => Math.abs(p[key]) <= limits.hiddenMaxLumaRelativeDiff);
    });
    if (negOk) negativeControlsCaughtCount += 1;
    if (negOk && profilesOk) passedSceneCount += 1;
  }
  const summary = frozen({
    format: TAKEOVER_SUMMARY_FORMAT,
    filmType: verified.filmType,
    decidedAt: verified.decidedAt,
    approved: verified.approved,
    routing: {
      defaultSource: routing.defaultSource,
      takeoverActive: routing.takeoverActive,
      parallelComparisonActive: routing.parallelComparisonActive,
      comparisonDaysRemaining: routing.comparisonDaysRemaining ?? 0,
      legacyRole: routing.legacyRole,
    },
    gates: {
      blind: {
        passed: verified.gates.blind.passed,
        ...(verified.gates.blind.waived ? { waived: true } : {}),
        effectiveSampleSize: verified.evidence.blind.effectiveSampleSize,
        correctCount: verified.evidence.blind.correctCount,
        kCritFailAtOrAbove: verified.evidence.blind.kCritFailAtOrAbove,
        negativeCalibrationCaught: verified.evidence.blind.negativeCalibrationCaught,
        negativeCalibrationTotal: verified.evidence.blind.negativeCalibrationTotal,
        dynamicClipsCount: verified.evidence.blind.dynamicClipsCount,
        dynamicClipsPassed: verified.evidence.blind.dynamicClipsPassed,
        preregBeforeViewing: parseIsoTimestamp(verified.evidence.blind.preregisteredAt, 'preregisteredAt').epochNs
          < parseIsoTimestamp(verified.evidence.blind.firstViewedAt, 'firstViewedAt').epochNs,
      },
      speed: {
        passed: verified.gates.speed.passed,
        steadySecPerFrame: verified.evidence.speed.steadySecPerFrame,
        packSecPerFrame: verified.evidence.speed.packSecPerFrame,
        limitSteadySec: limits.speedMaxSteadySecPerFrame,
        limitPackSec: limits.speedMaxPackSecPerFrame,
        twoRunBitExact: verified.evidence.speed.twoRunBitExact,
      },
      packParity: {
        passed: verified.gates.packParity.passed,
        sceneCount: verified.evidence.packParity.scenes.length,
        mismatchCount,
        maxChannelDiff,
        limitDiff: limits.packParityMaxChannelDiff,
      },
      hiddenLevel5: {
        passed: verified.gates.hiddenLevel5.passed,
        sceneCount: verified.evidence.hiddenLevel5.scenes.length,
        passedSceneCount,
        negativeControlsCaughtCount,
      },
    },
  });
  VERIFIED_SUMMARIES.add(summary);
  return summary;
}

export function renderTakeoverMarkdown(raw) {
  const { approved, decidedAt, gates, evidence } = verifyTakeoverRecord(raw);
  const { blind: b, speed: s } = evidence;
  const status = gate => gate.passed ? '通过' : '未通过（' + gate.reasons.join('、') + '）';
  const margin = (limit, value) => Number((limit - value).toPrecision(12));
  const packs = evidence.packParity.scenes.map(p =>
    `${p.id}：${p.frameCount} 帧，失配 ${p.mismatchCount}，最大通道差 ${p.maxChannelDiff}（余 ${margin(limits.packParityMaxChannelDiff, p.maxChannelDiff)}）`);
  const hidden = evidence.hiddenLevel5.scenes.map(h => {
    const readings = PROFILES.map(profile => {
      const p = h[profile];
      return `${profile} 已查 ${p.channelsChecked} 个通道，失败 ${p.failedChannels}，全黑失配 ${p.blackChannelMismatches}，HDR 翻转比 ${p.hdrFlipRatio}（余 ${margin(limits.hiddenMaxHdrFlipRatio, p.hdrFlipRatio)}），能量 ${p.energyRatioMin}–${p.energyRatioMax}，亮度分位差 ${LUMA.map(key => p[key]).join('、')}`;
    });
    return `${h.sceneId}：${readings.join('；')}。渲染负对照${h.renderNegativeCaught ? '已抓到' : '漏抓'}，灯光负对照${h.lightNegativeCaught ? '已抓到' : '漏抓'}`;
  });
  // 免除这一行只写作废那次的原始计数，不出现「通过」。原话和原因里的换行、竖线不能拆坏表格。
  const w = b.waiver, cell = text => text.replace(/\s+/g, ' ').replaceAll('|', '\\|');
  const blindRow = w
    ? `| 盲选 | 免除（${w.decidedBy}决定） | ${w.decidedAt} 原话「${cell(w.quote)}」；作废的那次：${cell(w.voidReason)}（有效 ${b.effectiveSampleSize} 对，辨认 ${b.correctCount}，拒绝线 ${b.kCritFailAtOrAbove}，负校准认出 ${b.negativeCalibrationCaught}/${b.negativeCalibrationTotal}，动态片段 ${b.dynamicClipsCount} 段） |`
    : `| 盲选 | ${status(gates.blind)} | 有效 ${b.effectiveSampleSize} 对（最低 ${limits.blindMinEffectivePairs}），辨认 ${b.correctCount}（距拒绝线 ${b.kCritFailAtOrAbove - b.correctCount}），负校准 ${b.negativeCalibrationCaught}/${b.negativeCalibrationTotal}，动态片段 ${b.dynamicClipsCount} 段（${b.dynamicClipsPassed ? '通过' : '未通过'}） |`;
  return [
    '# 硬表面核心接管', '', `总判定：${approved ? '批准' : '未批准'}。签发时间：${decidedAt}`, '',
    '| 门禁 | 判定 | 读数与余量 |', '| --- | --- | --- |',
    blindRow,
    `| 速度 | ${status(gates.speed)} | ${s.run1.sceneId} 第 ${s.run1.frame} 帧，${s.run1.platform}，${s.run1.backend}，${s.run1.device}，${s.width}×${s.height}，${s.spp} spp，稳态 ${s.steadySecPerFrame} 秒/帧（余 ${margin(limits.speedMaxSteadySecPerFrame, s.steadySecPerFrame)}），打包 ${s.packSecPerFrame} 秒/帧（余 ${margin(limits.speedMaxPackSecPerFrame, s.packSecPerFrame)}），工程目标 ${limits.speedTargetSteadySecPerFrame} 秒/帧${gates.speed.withinEngineeringTarget ? '已达到' : '未达到'} |`,
    `| 帧包 | ${status(gates.packParity)} | ${packs.join('<br>')} |`,
    `| 隐藏场景 | ${status(gates.hiddenLevel5)} | ${hidden.join('<br>')} |`,
    '', approved ? `从签发时刻起并行对照 ${limits.parallelComparisonDays} 天。期满后旧帧源仅作标准答案参考。` : '沿用原帧源，并行对照窗口尚未开始。', '',
  ].join('\n');
}

function readJson(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { throw new CliError('failure.io', '无法读取输入文件'); }
  return parseJsonText(text);
}
function parseJsonText(text) {
  try {
    if (!hasDuplicateJsonKeys(text)) return JSON.parse(text);
  } catch { /* 解析器的原始错误可能含私有内容。 */ }
  reject('输入文件须为无重复键的有效 JSON');
}
// 读预登记只读本地已有的对象：不提示输凭据、不许任何传输协议。--no-lazy-fetch 要 Git 2.46 起，更早的版本不认识这个选项。
const GIT_OFFLINE_ENV = Object.freeze({ GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' });
const PARTIAL_CLONE = /^(?:extensions\.partialclone|remote\..*\.(?:promisor|partialclonefilter))$/i;
let lazyFetchFlag;
function noLazyFetchFlag() {
  if (lazyFetchFlag === undefined) {
    try {
      execFileSync('git', ['--no-lazy-fetch', '--version'], { encoding: 'utf8', stdio: ['ignore', 'ignore', 'ignore'], env: { ...process.env, ...GIT_OFFLINE_ENV }, timeout: 10_000 });
      lazyFetchFlag = ['--no-lazy-fetch'];
    } catch { lazyFetchFlag = []; }
  }
  return lazyFetchFlag;
}
function gitPrereg(ref) {
  const separator = ref.indexOf(':');
  const commit = ref.slice(0, separator), file = ref.slice(separator + 1);
  if (separator < 0 || !COMMIT.test(commit) || !isSafeRepoRelativePath(file) || file.includes(':')) {
    throw new CliError('usage.bad-value', '预登记引用应为提交号和仓库相对文件名');
  }
  const git = (...args) => {
    try {
      return execFileSync('git', ['--no-replace-objects', ...noLazyFetchFlag(), ...args], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, ...GIT_OFFLINE_ENV },
      });
    } catch { reject('无法从指定 Git 提交读取预登记'); }
  };
  // 没有 --no-lazy-fetch 时缺的对象会触发从 promisor 远端补取：部分克隆的仓库一律拒读，不靠网络失败来兜底。
  if (!noLazyFetchFlag().length) {
    let local = '';
    try {
      local = execFileSync('git', ['config', '--local', '--name-only', '--list'], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, ...GIT_OFFLINE_ENV },
      });
    } catch (e) { if (e.status !== 1) reject('无法从指定 Git 提交读取预登记'); }
    if (local.split('\n').some(key => PARTIAL_CLONE.test(key.trim()))) reject('当前 Git 版本无法禁止懒拉取，而仓库启用了部分克隆，拒绝从中读取预登记');
  }
  const oid = git('rev-parse', '--verify', commit + '^{commit}').trim();
  if (!oid.startsWith(commit.toLowerCase())) reject('预登记引用与实际 Git 提交不符');
  const source = oid + ':' + file;
  if (git('cat-file', '-t', source).trim() !== 'blob') reject('预登记引用必须指向文件');
  const committedAt = git('show', '-s', '--no-notes', '--no-show-signature', '--format=%cI', oid, '--').trim();
  const plan = snapshot(parseJsonText(git('show', source)));
  const provenance = ['preregCommit', 'preregCommittedAt'];
  fields(plan, PREREG_FIELDS.filter(k => !provenance.includes(k)), provenance);
  // 文件不能预知包含自身的完整提交号。来源元数据取自 Git，已有声明须与 Git 一致。
  if (Object.hasOwn(plan, 'preregCommit') && plan.preregCommit !== commit) reject('预登记提交与 Git 来源不符');
  const actual = parseIsoTimestamp(committedAt, 'Git 提交时间').epochNs;
  if (Object.hasOwn(plan, 'preregCommittedAt') && parseIsoTimestamp(plan.preregCommittedAt, 'preregCommittedAt').epochNs !== actual) {
    reject('预登记提交时间与 Git 来源不符');
  }
  // Git 版本对零时区可输出 Z 或数值偏移。缺省表示固定为 UTC 整秒，保证摘要可复算。
  const utc = new Date(committedAt).toISOString().replace('.000Z', 'Z');
  return { ...plan, preregCommit: commit, preregCommittedAt: plan.preregCommittedAt ?? utc };
}
function outputFile(file) {
  if (!file || /[\\/]$|^[a-z]:(?![\\/])|^[a-z][a-z\d+.-]+:\/\/|(?:^|[\\/])\.{1,2}$/i.test(file)) {
    throw new CliError('usage.bad-value', '输出参数必须明确指向文件');
  }
  return resolve(file);
}
function publishRecord(file, inputs, record) {
  const out = outputFile(file);
  const pathKey = p => process.platform === 'win32' ? p.toLowerCase() : p;
  try {
    const dir = fs.realpathSync.native(dirname(out));
    const target = join(dir, basename(out));
    const entry = fs.lstatSync(target, { throwIfNoEntry: false });
    const real = entry ? fs.realpathSync.native(target) : target;
    const stat = entry && fs.statSync(real, { bigint: true });
    for (const input of inputs) {
      const inputReal = fs.realpathSync.native(input);
      const source = fs.statSync(inputReal, { bigint: true });
      if (pathKey(out) === pathKey(resolve(input)) || pathKey(real) === pathKey(inputReal) ||
          (stat && stat.ino !== 0n && stat.dev === source.dev && stat.ino === source.ino)) {
        throw new CliError('usage.bad-value', '输出文件与输入证据重合');
      }
    }
    if (entry && !entry.isFile()) throw new CliError('failure.io', '输出目标必须是普通文件');
    const staging = fs.mkdtempSync(join(dir, '.takeover-publish-'));
    try {
      const pending = join(staging, 'record.json');
      fs.writeFileSync(pending, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
      fs.renameSync(pending, target);
    } finally {
      try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* 清理失败不改变原子提交的结果。 */ }
    }
  } catch (e) {
    if (e instanceof CliError) throw e;
    throw new CliError('failure.io', '无法写入接管记录');
  }
}
function checkoutCommit() {
  try {
    return execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd: import.meta.dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch { throw new CliError('failure.io', '无法读取提交号，请指定 --core-commit'); }
}

function cli(argv) {
  const [command, ...args] = argv;
  const json = args.includes('--json');
  let data, text = '', exitCode = 0, error = null;
  try {
    const verify = command === 'verify';
    if (!verify && command !== 'resolve') throw new CliError('usage.bad-value', '子命令应为 verify 或 resolve');
    const evidenceFiles = ['blind', 'speed', 'pack-parity', 'pack-parity-spec', 'hidden-level5', 'hidden-spec'];
    const required = verify ? [...evidenceFiles, 'expected-prereg-digest', 'expected-pack-parity-spec-digest', 'expected-hidden-spec-digest']
      : ['record', 'expected-digest', 'expected-commit'];
    const names = required.concat(verify ? ['blind-prereg', 'blind-prereg-ref', 'out', 'core-commit', 'decided-at'] : ['as-of', 'override']);
    const options = Object.fromEntries(names.map(name => [name, { type: 'string' }]));
    let values;
    try {
      const parsed = parseArgs({ args, options: { ...options, json: { type: 'boolean' } }, tokens: true });
      if (new Set(parsed.tokens.map(token => token.name)).size !== parsed.tokens.length) reject('参数重复');
      values = parsed.values;
    } catch { throw new CliError('usage.bad-value', '命令参数无效或重复'); }
    for (const name of required) if (!values[name]) throw new CliError('usage.missing-argument', `缺少 --${name}`);
    if (verify) {
      const file = values['blind-prereg'], ref = values['blind-prereg-ref'];
      if ((file === undefined) === (ref === undefined) || file === '') {
        throw new CliError('usage.bad-value', '须选定一种预登记来源：--blind-prereg 或 --blind-prereg-ref');
      }
      const blindPrereg = ref === undefined ? readJson(file) : gitPrereg(ref);
      data = evaluateTakeoverGate({
        blind: readJson(values.blind), blindPrereg, expectedPreregDigest: values['expected-prereg-digest'],
        speed: readJson(values.speed), packParity: readJson(values['pack-parity']), packParitySpec: readJson(values['pack-parity-spec']),
        expectedPackParitySpecDigest: values['expected-pack-parity-spec-digest'],
        hiddenSpec: readJson(values['hidden-spec']), expectedHiddenSpecDigest: values['expected-hidden-spec-digest'],
        hiddenLevel5: readJson(values['hidden-level5']), coreCommit: values['core-commit'] ?? checkoutCommit(),
        decidedAt: values['decided-at'] ?? new Date().toISOString(),
      });
      text = renderTakeoverMarkdown(data);
      if (!data.approved) { exitCode = 4; error = { code: 'contract.takeover', message: '接管未批准' }; }
      else if (values.out !== undefined) {
        const inputs = evidenceFiles.map(name => values[name]);
        if (file !== undefined) inputs.push(file);
        publishRecord(values.out, inputs, data);
      }
    } else {
      data = resolveHardSurfaceRenderer({
        record: readJson(values.record), asOf: values['as-of'] ?? new Date().toISOString(), explicitSource: values.override,
        expectedDigest: values['expected-digest'], expectedCommit: values['expected-commit'],
      });
      text = JSON.stringify(data);
    }
  } catch (e) {
    error = e instanceof CliError ? e : new CliError('contract.takeover', e.message);
    data = null;
    exitCode = error.exitCode;
  }
  if (json) process.stdout.write(JSON.stringify(envelope({ command: 'takeover', data, exitCode, error })) + '\n');
  else if (text && data) process.stdout.write(text.trimEnd() + '\n');
  if (error) process.stderr.write(error.message + '\n');
  return exitCode;
}

if (isMain(import.meta.url)) process.exitCode = cli(process.argv.slice(2));
