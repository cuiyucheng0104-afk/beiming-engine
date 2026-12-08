import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  TAKEOVER_SUMMARY_FORMAT, TAKEOVER_THRESHOLDS, evaluateTakeoverGate, renderTakeoverMarkdown, resolveHardSurfaceRenderer,
  toPublicTakeoverSummary, verifyBlindGate, verifyHiddenLevel5Gate, verifyPackParityGate, verifySpeedGate, verifyTakeoverRecord,
} from './takeover.mjs';
import * as benchIndex from './index.mjs';
import { appendBoardHistory, buildBoard, renderBoardHtml } from './board.mjs';
import { hasDuplicateJsonKeys } from './publish.mjs';

const hash = 'sha256:' + 'a'.repeat(64), otherHash = 'sha256:' + 'b'.repeat(64);
const decidedAt = '2028-02-01T12:00:00.000000001Z';
const measuredCommit = 'acde123';
const prereg = Object.freeze({
  preregCommit: 'a0fac13', preregCommittedAt: '2024-01-01T01:00:00Z', pairManifestDigest: otherHash,
  preregisteredAt: '2024-01-01T09:00:00+08:00', effectiveSampleSize: 30, kCritFailAtOrAbove: 20, negativeCalibrationTotal: 2, dynamicClipsCount: 3,
});
function speedEvidence(steadySecPerFrame = 2.97, packSecPerFrame = 5, coreCommit = measuredCommit) {
  const run = { sceneId: 'hard-surface-heavy', frame: 70, width: 1920, height: 1080, spp: 256, platform: 'linux',
    backend: 'vulkan', device: 'RTX 5090', hash, steadySecPerFrame, packSecPerFrame, coreCommit };
  return { width: 1920, height: 1080, spp: 256, steadySecPerFrame, packSecPerFrame, twoRunBitExact: true,
    run1Hash: hash, run2Hash: hash, run1: { ...run, runId: 'first-run', statsDigest: hash,
      startedAt: '2023-12-31T23:00:00Z', finishedAt: '2023-12-31T23:00:15Z' },
    run2: { ...run, runId: 'second-run', statsDigest: otherHash, startedAt: '2023-12-31T23:00:15Z', finishedAt: '2023-12-31T23:00:30Z' } };
}
const channelNames = ['color', 'diffuseDirect', 'diffuseIndirect', 'glossyDirect', 'glossyIndirect', 'transmissionDirect',
  'transmissionIndirect', 'emission', 'environment', 'lightgroup:key', 'lightgroup:fill', 'lightgroup:rim'];
function referenceEvidence() {
  const channels = channelNames.map(name => name === 'emission'
    ? { name, refBlack: true, coreBlack: true, energyRatio: null, hdrFlipRatio: null }
    : { name, refBlack: false, coreBlack: false, energyRatio: 1, hdrFlipRatio: 1.25 });
  Object.assign(channels[0], { floorMean: 0.04, hdrFlipValue: 0.05 });
  return { channels, channelsChecked: channels.length, failedChannels: 0, blackChannelMismatches: 0,
    hdrFlipRatio: 1.25, energyRatioMin: 0.95, energyRatioMax: 1.05, lumaP01Diff: -0.03, lumaP50Diff: 0, lumaP99Diff: 0.03 };
}
const defaultPackSpec = { requiredScenes: ['brushed-metal', 'cast-metal'], minFramesPerScene: 2 };
const defaultHiddenSpec = { scenes: ['hidden-01', 'hidden-02', 'hidden-03'].map(sceneId => ({ sceneId, lightgroups: ['key', 'fill', 'rim'] })) };
const packOptions = packParitySpec => ({ packParitySpec, expectedPackParitySpecDigest: independentDigest(packParitySpec) });
const hiddenOptions = hiddenSpec => ({ hiddenSpec, expectedHiddenSpecDigest: independentDigest(hiddenSpec) });
const checkPack = (raw, spec = defaultPackSpec) => verifyPackParityGate(raw, packOptions(spec));
const checkHidden = raw => verifyHiddenLevel5Gate(raw, hiddenOptions(defaultHiddenSpec));
function fixture(coreCommit = measuredCommit) {
  const pack = { frameCount: 5, mismatchCount: 0, maxChannelDiff: 0.001 };
  return {
    decidedAt, coreCommit, blindPrereg: { ...prereg }, expectedPreregDigest: independentDigest(prereg),
    ...packOptions(structuredClone(defaultPackSpec)), ...hiddenOptions(structuredClone(defaultHiddenSpec)),
    blind: {
      ...prereg, firstViewedAt: '2024-01-01T01:00:00.000000001Z', correctCount: 19,
      negativeCalibrationCaught: 2, dynamicClipsPassed: true, preregDigest: independentDigest(prereg),
    },
    speed: speedEvidence(2.97, 5, coreCommit),
    packParity: { coreCommit, scenes: ['brushed-metal', 'cast-metal'].map(id => ({
      id, ...pack, enginePackHash: independentDigest(['engine', id]), referencePackHash: independentDigest(['reference', id]),
    })) },
    hiddenLevel5: { coreCommit, scenes: ['hidden-01', 'hidden-02', 'hidden-03'].map(sceneId => ({
      sceneId, physical: referenceEvidence(), production: referenceEvidence(), renderNegativeCaught: true, lightNegativeCaught: true,
    })) },
  };
}
const roundTrip = value => JSON.parse(JSON.stringify(value));
const pinned = plan => ({ prereg: plan, expectedPreregDigest: independentDigest(plan) });
const blindCheck = raw => verifyBlindGate(raw, pinned(prereg));
const check = { blind: blindCheck, speed: verifySpeedGate, packParity: checkPack, hiddenLevel5: checkHidden };
const issue = () => evaluateTakeoverGate(fixture());
const releasePins = r => ({ expectedDigest: r.recordDigest, expectedCommit: r.coreCommit });

test('四门边界通过，工程目标独立于接管上限', () => {
  assert.ok(Object.isFrozen(TAKEOVER_THRESHOLDS));
  assert.equal(TAKEOVER_THRESHOLDS.parallelComparisonDays, 28);
  for (const [key, verify] of Object.entries(check)) assert.deepEqual(verify(fixture()[key]).reasons, []);
  const { speed } = fixture();
  assert.equal(verifySpeedGate(speed).withinEngineeringTarget, false);
  assert.equal(verifySpeedGate(speedEvidence(1.38)).withinEngineeringTarget, true);
  assert.equal(verifySpeedGate(speedEvidence(2.97, 0)).passed, true);
  assert.equal(issue().approved, true);
});

test('逐项拒绝缺字段、未知字段、数值字符串和伪布尔值', () => {
  for (const [key, verify] of Object.entries(check)) {
    const raw = fixture()[key];
    const item = raw.scenes?.[0] ?? raw;
    const wrap = x => raw.scenes ? { ...raw, scenes: [x, ...raw.scenes.slice(1)] } : x;
    assert.throws(() => verify({ ...raw, unexpected: 0 }));
    assert.throws(() => verify(wrap({ ...item, unexpected: 0 })));
    for (const [field, value] of Object.entries(item)) {
      const missing = { ...item };
      delete missing[field];
      assert.throws(() => verify(wrap(missing)), field);
      const invalid = typeof value === 'string' ? [null, {}, true] : [String(value), null, NaN, Infinity];
      for (const replacement of invalid) assert.throws(() => verify(wrap({ ...item, [field]: replacement })), field);
    }
  }
});

test('盲选重算预登记顺序、拒绝线、样本、负校准和动态片段', () => {
  const { blind } = fixture();
  for (const [patch, reason] of [
    [{ preregisteredAt: blind.firstViewedAt }, /严格早于/],
    [{ preregisteredAt: '2028-01-02T00:00:00Z' }, /严格早于/],
    [{ effectiveSampleSize: 29 }, /有效样本/], [{ negativeCalibrationTotal: 1, negativeCalibrationCaught: 1 }, /负校准/],
    [{ negativeCalibrationCaught: 1 }, /漏抓/], [{ correctCount: 20 }, /拒绝线/],
    [{ dynamicClipsCount: 2 }, /动态片段/], [{ dynamicClipsPassed: false }, /动态片段/],
  ]) {
    const plan = { ...prereg };
    for (const key of Object.keys(plan)) if (Object.hasOwn(patch, key)) plan[key] = patch[key];
    const raw = { ...blind, ...patch, preregDigest: independentDigest(plan), passed: true, ok: true };
    const verify = evidence => verifyBlindGate(evidence, pinned(plan));
    assert.equal(verify(raw).passed, false);
    assert.match(verify(raw).reasons.join(' '), reason);
    assert.throws(() => verify({ ...raw, pass: true }), /矛盾/);
    assert.throws(() => verify({ ...raw, verdict: 'pass' }), /矛盾/);
    assert.equal(verify({ ...raw, pass: false, verdict: 'fail' }).passed, false);
  }
  assert.equal(blindCheck({ ...blind, pass: true, verdict: 'pass', ok: false, passed: false }).passed, true);
  assert.throws(() => blindCheck({ ...blind, pass: false }), /矛盾/);
  assert.throws(() => blindCheck({ ...blind, verdict: false }), /矛盾/);
  for (const patch of [
    { correctCount: 31 }, { correctCount: -1 }, { kCritFailAtOrAbove: 31 }, { kCritFailAtOrAbove: 0 },
    { effectiveSampleSize: 30.5 }, { effectiveSampleSize: Number.MAX_SAFE_INTEGER + 1 },
    { negativeCalibrationCaught: 3 }, { negativeCalibrationCaught: -1 }, { negativeCalibrationTotal: 0 }, { dynamicClipsCount: 0 },
    { preregDigest: hash.toUpperCase() }, { preregisteredAt: '2027-02-29T00:00:00Z' }, { firstViewedAt: '2028-01-02' },
    { pass: 'true' }, { verdict: 'unknown' }, { ok: 1 }, { passed: 'false' },
  ]) assert.throws(() => blindCheck({ ...blind, ...patch }));
});

test('预登记逐项绑定，匹配双方摘要也不能放宽精确右尾拒绝线', () => {
  const { blind } = fixture();
  assert.throws(() => verifyBlindGate(blind));
  assert.throws(() => evaluateTakeoverGate({ ...fixture(), blindPrereg: null }));
  for (const [field, value] of Object.entries({ preregisteredAt: '2024-01-01T01:00:00Z', effectiveSampleSize: 31,
    kCritFailAtOrAbove: 30, negativeCalibrationTotal: 3, dynamicClipsCount: 4, preregCommit: 'fabcd01',
    preregCommittedAt: '2023-12-31T00:00:00Z', pairManifestDigest: hash })) {
    const changed = { ...prereg, [field]: value };
    assert.throws(() => blindCheck({ ...blind, [field]: value }), /预登记/);
    assert.throws(() => verifyBlindGate(blind, pinned(changed)), /预登记/);
    assert.throws(() => verifyBlindGate({ ...blind, preregDigest: independentDigest(changed) }, pinned(changed)), /预登记/);
  }
  const run = (n, k, correctCount) => {
    const plan = { ...prereg, effectiveSampleSize: n, kCritFailAtOrAbove: k };
    return verifyBlindGate({ ...blind, ...plan, correctCount, preregDigest: independentDigest(plan) }, pinned(plan));
  };
  for (const [n, k] of [[30, 20], [31, 21], [40, 26], [64, 40]]) {
    assert.equal(run(n, k, k - 1).passed, true);
    assert.equal(run(n, k, k).passed, false);
    for (const wrong of [k - 1, k + 1, n]) assert.throws(() => run(n, wrong, k), /精确单侧/);
  }
  assert.throws(() => run(Number.MAX_SAFE_INTEGER, 20, 19), /计数/);
  assert.throws(() => verifyBlindGate(blind, pinned({ ...prereg, ignored: false })), /未登记字段/);
  const reversed = Object.fromEntries(Object.entries(prereg).reverse());
  assert.equal(verifyBlindGate(blind, pinned(reversed)).passed, true);
});

test('外部预登记摘要阻止两份材料同步改写样本、拒绝线或提交号', () => {
  const input = fixture(), { blind, expectedPreregDigest } = input;
  assert.throws(() => verifyBlindGate(blind, { prereg }), /expectedPreregDigest/);
  delete input.expectedPreregDigest;
  assert.throws(() => evaluateTakeoverGate(input), /expectedPreregDigest/);
  for (const pin of [otherHash, 'invalid', null]) {
    assert.throws(() => verifyBlindGate(blind, { prereg, expectedPreregDigest: pin }));
  }
  for (const change of [{ effectiveSampleSize: 31, kCritFailAtOrAbove: 21 }, { preregCommit: 'decaf00' }]) {
    const plan = { ...prereg, ...change };
    const rewritten = { ...blind, ...plan, correctCount: 20, preregDigest: independentDigest(plan) };
    assert.throws(() => verifyBlindGate(rewritten, { prereg: plan, expectedPreregDigest }), /可信预登记/);
    assert.throws(() => evaluateTakeoverGate({ ...input, blind: rewritten, blindPrereg: plan, expectedPreregDigest }), /可信预登记/);
  }
});

test('速度拒绝超时、错误画幅、低采样及相互矛盾的双运行哈希', () => {
  const { speed } = fixture();
  for (const patch of [
    speedEvidence(2.97001), speedEvidence(2.97, 5.001), { twoRunBitExact: false },
    { twoRunBitExact: false, run2Hash: otherHash, run2: { ...speed.run2, hash: otherHash } },
  ]) assert.equal(verifySpeedGate({ ...speed, ...patch }).passed, false);
  for (const patch of [{ run2Hash: otherHash }, { run1Hash: 'invalid' }, { run2Hash: 'invalid' }, { spp: 256.5 },
    { width: 1 }, { height: 1 }, { spp: 255 }, { steadySecPerFrame: 0 }, { packSecPerFrame: -1 }]) assert.throws(() => verifySpeedGate({ ...speed, ...patch }));
});

test('预登记来源与配对清单必填，两份材料一起改也须满足摘要格式和提交时间序', () => {
  const { blind } = fixture();
  const verifyPlan = plan => verifyBlindGate({ ...blind, ...plan, preregDigest: independentDigest(plan) }, pinned(plan));
  for (const key of ['preregCommit', 'preregCommittedAt', 'pairManifestDigest']) {
    const missing = { ...prereg }; delete missing[key];
    assert.throws(() => verifyPlan(missing), new RegExp(key));
  }
  for (const [key, bad] of Object.entries({ preregCommit: 'no-commit', preregCommittedAt: '2024-02-30T00:00:00Z', pairManifestDigest: 'no-digest' })) {
    assert.throws(() => verifyPlan({ ...prereg, [key]: bad }));
  }
  assert.equal(verifyPlan({ ...prereg, preregCommittedAt: prereg.preregisteredAt }).passed, true);
  assert.throws(() => verifyPlan({ ...prereg, preregCommittedAt: blind.firstViewedAt }), /提交晚于登记/);
});

test('两遍回执必须有独立编号、严格有序的开始时刻及同一被测提交', () => {
  const { speed } = fixture();
  assert.throws(() => verifySpeedGate({ ...speed, run2: { ...speed.run1 } }), /不同回执/);
  for (const patch of [
    { runId: '' }, { runId: ' ' }, { runId: speed.run1.runId }, { startedAt: '2024' },
    { startedAt: '2024-01-01T07:00:00+08:00' }, { startedAt: '2023-12-31T22:59:59.999999999Z' },
    { coreCommit: 'invalid' }, { coreCommit: 'decaf00' },
  ]) assert.throws(() => verifySpeedGate({ ...speed, run2: { ...speed.run2, ...patch } }));
  for (const key of ['run1', 'run2']) for (const field of ['runId', 'startedAt', 'finishedAt', 'statsDigest', 'coreCommit']) {
    const copy = roundTrip(speed); delete copy[key][field];
    assert.throws(() => verifySpeedGate(copy), new RegExp(field));
  }
});

test('速度回执摘要须独立，两段实测区间均须在签发前结束', () => {
  const { speed } = fixture();
  for (const [name, patch] of [
    ['run1', { finishedAt: speed.run1.startedAt }], ['run1', { finishedAt: '2023-12-31T23:00:15.000000001Z' }],
    ['run2', { startedAt: speed.run2.finishedAt }], ['run2', { finishedAt: speed.run1.startedAt }],
    ['run1', { finishedAt: 'invalid' }], ['run2', { statsDigest: speed.run1.statsDigest }], ['run1', { statsDigest: 'invalid' }],
  ]) assert.throws(() => verifySpeedGate({ ...speed, [name]: { ...speed[name], ...patch } }));
  // 第一遍结束可与第二遍开始重合，第二遍结束可与签发重合。
  const input = fixture(); input.speed.run2.finishedAt = decidedAt;
  assert.equal(evaluateTakeoverGate(input).approved, true);
  const late = '2028-02-01T12:00:00.000000002Z';
  input.speed.run2.finishedAt = late;
  assert.throws(() => evaluateTakeoverGate(input), /签发时完成/);
  const altered = roundTrip(issue());
  altered.evidence.speed.run2.finishedAt = late;
  altered.evidenceDigests.speed = independentDigest(altered.evidence.speed);
  delete altered.recordDigest; altered.recordDigest = independentDigest(altered);
  assert.throws(() => verifyTakeoverRecord(altered, releasePins(altered)), /签发时完成/);
  input.speed.run1.startedAt = late;
  input.speed.run1.finishedAt = input.speed.run2.startedAt = '2028-02-02T00:00:00Z';
  input.speed.run2.finishedAt = '2028-02-03T00:00:00Z';
  assert.throws(() => evaluateTakeoverGate(input), /签发时完成/);
});

test('分别核对两遍运行各自的耗时总和，复验拒绝纳秒级的虚假时间窗', () => {
  const input = fixture();
  input.speed.run1.finishedAt = '2023-12-31T23:00:07.970000000Z';
  input.speed.run2.finishedAt = '2023-12-31T23:00:22.970000000Z';
  assert.equal(evaluateTakeoverGate(input).approved, true);
  for (const [run, short, oneNs] of [
    ['run1', '2023-12-31T23:00:07.969999999Z', '2023-12-31T23:00:00.000000001Z'],
    ['run2', '2023-12-31T23:00:22.969999999Z', '2023-12-31T23:00:15.000000001Z'],
  ]) {
    for (const finishedAt of [short, oneNs]) {
      const speed = roundTrip(input.speed);
      speed[run].finishedAt = finishedAt;
      assert.throws(() => verifySpeedGate(speed), /耗时之和/);
      assert.throws(() => evaluateTakeoverGate({ ...input, speed }), /耗时之和/);
      const record = roundTrip(issue());
      record.evidence.speed = speed;
      record.evidenceDigests.speed = independentDigest(speed);
      delete record.recordDigest; record.recordDigest = independentDigest(record);
      assert.throws(() => verifyTakeoverRecord(record), /耗时之和/);
    }
  }
  input.speed.run1.steadySecPerFrame = 1;
  input.speed.run1.finishedAt = '2023-12-31T23:00:06Z';
  input.speed.run2.packSecPerFrame = 2;
  input.speed.run2.finishedAt = '2023-12-31T23:00:19.97Z';
  assert.equal(evaluateTakeoverGate(input).approved, true);
});

test('签发和读回均拒绝跨提交的速度、帧包或隐藏场景证据', () => {
  const foreign = fixture('decaf00');
  for (const key of ['speed', 'packParity', 'hiddenLevel5']) {
    assert.throws(() => evaluateTakeoverGate({ ...fixture(), [key]: foreign[key] }), /实测提交/);
    const record = roundTrip(issue());
    record.evidence[key] = foreign[key];
    record.evidenceDigests[key] = independentDigest(foreign[key]);
    delete record.recordDigest;
    record.recordDigest = independentDigest(record);
    assert.throws(() => verifyTakeoverRecord(record, releasePins(record)), /实测提交/);
  }
  for (const key of ['packParity', 'hiddenLevel5']) {
    const input = fixture(); delete input[key].coreCommit;
    assert.throws(() => check[key](input[key]), /缺少 coreCommit/);
    input[key].coreCommit = false;
    assert.throws(() => check[key](input[key]), /coreCommit/);
  }
});

test('不同场景分别核验两侧帧包的唯一性，签发与复验都检查必测清单', () => {
  const input = fixture(), pack = input.packParity;
  for (const key of ['enginePackHash', 'referencePackHash']) {
    const copy = roundTrip(pack);
    copy.scenes[1][key] = copy.scenes[0][key];
    copy.scenes[1].id = copy.scenes[0].id + '@1';
    assert.throws(() => checkPack(copy), new RegExp(key));
  }
  const requiredScenes = pack.scenes.map(s => s.id).reverse();
  const packParitySpec = { requiredScenes, minFramesPerScene: 2 };
  const record = evaluateTakeoverGate({ ...input, ...packOptions(packParitySpec) });
  assert.deepEqual(record.packParitySpec.requiredScenes, requiredScenes);
  assert.ok(Object.isFrozen(record.packParitySpec.requiredScenes));
  assert.deepEqual(verifyTakeoverRecord(roundTrip(record)), record);
  assert.throws(() => checkPack(pack, { ...packParitySpec, requiredScenes: requiredScenes.slice(0, 1) }), /必测场景清单/);
  requiredScenes.push('omitted');
  assert.throws(() => evaluateTakeoverGate({ ...input, ...packOptions(packParitySpec) }), /未覆盖/);
  assert.throws(() => checkPack(pack, packParitySpec), /未覆盖/);
  const changed = roundTrip(record); changed.packParitySpec.requiredScenes.push('omitted');
  changed.expectedPackParitySpecDigest = independentDigest(changed.packParitySpec);
  delete changed.recordDigest; changed.recordDigest = independentDigest(changed);
  assert.throws(() => verifyTakeoverRecord(changed), /未覆盖/);
  for (const ids of [[], [false], ['duplicate', 'duplicate'], 'named']) {
    assert.throws(() => checkPack(pack, { ...packParitySpec, requiredScenes: ids }));
  }
});

test('拒绝交换两侧的重复帧包对，允许同一场景两侧相同', () => {
  const input = fixture(), [first, second] = input.packParity.scenes;
  second.enginePackHash = first.referencePackHash;
  second.referencePackHash = first.enginePackHash;
  assert.throws(() => evaluateTakeoverGate(input), /无序帧包对/);
  const altered = roundTrip(issue()); altered.evidence.packParity = input.packParity;
  altered.evidenceDigests.packParity = independentDigest(input.packParity);
  delete altered.recordDigest; altered.recordDigest = independentDigest(altered);
  assert.throws(() => verifyTakeoverRecord(altered), /无序帧包对/);
  first.referencePackHash = first.enginePackHash;
  second.referencePackHash = second.enginePackHash;
  assert.equal(evaluateTakeoverGate(input).approved, true);
});

test('签发和复验必须有至少两个不同场景的清单，并核对每个场景的最低帧数', () => {
  const input = fixture(), { packParitySpec } = input;
  delete input.packParitySpec;
  assert.throws(() => evaluateTakeoverGate(input), /packParitySpec/);
  for (const spec of [null, { requiredScenes: packParitySpec.requiredScenes }, { ...packParitySpec, minFramesPerScene: 1 },
    { ...packParitySpec, minFramesPerScene: '2' }, { ...packParitySpec, minFramesPerScene: 2.5 }]) {
    assert.throws(() => evaluateTakeoverGate({ ...input, ...packOptions(spec) }));
  }
  input.packParity.scenes[1].frameCount = 4;
  assert.throws(() => evaluateTakeoverGate({ ...input, ...packOptions({ ...packParitySpec, minFramesPerScene: 5 }) }), /帧数/);
  for (const missing of [true, false]) {
    const altered = roundTrip(issue());
    if (missing) delete altered.packParitySpec;
    else {
      altered.packParitySpec.minFramesPerScene = 6;
      altered.expectedPackParitySpecDigest = independentDigest(altered.packParitySpec);
    }
    delete altered.recordDigest; altered.recordDigest = independentDigest(altered);
    assert.throws(() => verifyTakeoverRecord(altered), missing ? /packParitySpec/ : /帧数/);
  }
});

test('发布方预先固定两份清单，拒绝同时从对拍证据与清单删除失败场景', () => {
  const input = fixture(), spec = input.packParitySpec;
  const id = 'painted-metal';
  spec.requiredScenes.push(id);
  input.expectedPackParitySpecDigest = independentDigest(spec);
  input.packParity.scenes.push({ ...input.packParity.scenes[0], id, enginePackHash: hash, referencePackHash: otherHash, mismatchCount: 1 });
  const refused = evaluateTakeoverGate(input);
  assert.equal(refused.approved, false);
  input.packParity.scenes.pop();
  assert.throws(() => evaluateTakeoverGate(input), /未覆盖/);
  spec.requiredScenes.pop();
  assert.throws(() => evaluateTakeoverGate(input), /expectedPackParitySpecDigest/);
  const forged = roundTrip(refused);
  forged.packParitySpec = spec; forged.evidence.packParity = input.packParity;
  forged.evidenceDigests.packParitySpec = independentDigest(spec);
  forged.evidenceDigests.packParity = independentDigest(input.packParity);
  delete forged.recordDigest; forged.recordDigest = independentDigest(forged);
  assert.throws(() => verifyTakeoverRecord(forged), /expectedPackParitySpecDigest/);
  for (const pin of ['expectedPackParitySpecDigest', 'expectedHiddenSpecDigest']) {
    const incomplete = fixture(); delete incomplete[pin];
    assert.throws(() => evaluateTakeoverGate(incomplete), new RegExp(pin));
    for (const value of [null, 'invalid', otherHash]) {
      assert.throws(() => evaluateTakeoverGate({ ...fixture(), [pin]: value }), new RegExp(pin));
    }
  }
  assert.throws(() => verifyPackParityGate(input.packParity, { packParitySpec: spec }), /expectedPackParitySpecDigest/);
  assert.throws(() => verifyHiddenLevel5Gate(input.hiddenLevel5, { hiddenSpec: input.hiddenSpec }), /expectedHiddenSpecDigest/);
});

test('隐藏清单逐场核验两套参考，拒绝同时删除失败的分灯组', () => {
  const input = fixture(), scene = input.hiddenLevel5.scenes[0];
  for (const profile of ['physical', 'production']) {
    const p = scene[profile]; p.channels.find(ch => ch.name === 'lightgroup:rim').energyRatio = 1.2; p.failedChannels++;
  }
  const refused = evaluateTakeoverGate(input);
  assert.equal(refused.approved, false);
  for (const profile of ['physical', 'production']) {
    const p = scene[profile]; p.channels = p.channels.filter(ch => ch.name !== 'lightgroup:rim'); p.failedChannels--; p.channelsChecked--;
  }
  assert.throws(() => evaluateTakeoverGate(input), /清单要求的分灯组/);
  const forged = roundTrip(refused);
  forged.evidence.hiddenLevel5 = input.hiddenLevel5;
  forged.evidenceDigests.hiddenLevel5 = independentDigest(input.hiddenLevel5);
  delete forged.recordDigest; forged.recordDigest = independentDigest(forged);
  assert.throws(() => verifyTakeoverRecord(forged), /清单要求的分灯组/);
  input.hiddenSpec.scenes[0].lightgroups.pop();
  assert.throws(() => evaluateTakeoverGate(input), /expectedHiddenSpecDigest/);
  forged.hiddenSpec = input.hiddenSpec; forged.evidenceDigests.hiddenSpec = independentDigest(input.hiddenSpec);
  delete forged.recordDigest; forged.recordDigest = independentDigest(forged);
  assert.throws(() => verifyTakeoverRecord(forged), /expectedHiddenSpecDigest/);
});

test('隐藏场景清单严格检查字段、唯一性、集合覆盖与私有路径', () => {
  const input = fixture(), { hiddenLevel5 } = input;
  const verify = scenes => verifyHiddenLevel5Gate(hiddenLevel5, hiddenOptions({ scenes }));
  const [first, ...others] = input.hiddenSpec.scenes;
  assert.equal(verify([...others, first]).passed, true);
  for (const invalid of [null, [], others, [first, ...others, first], [...others, { ...first, sceneId: 'named' }],
    [...others, { ...first, sceneId: 'hidden-04' }], [...others, first, { ...first, sceneId: 'hidden-04' }],
    [...others, { ...first, extra: true }], [first, { ...first, sceneId: 'hidden-001' }, ...others]]) {
    assert.throws(() => verify(invalid));
  }
  for (const lightgroups of [[], [''], ['key', 'key'], ['other'], ['lightgroup:key'], [false], null, 'key']) {
    assert.throws(() => verify([{ ...first, lightgroups }, ...others]));
  }
  const privatePath = ['private', 'sample'].join('/');
  for (const field of [{ lightgroups: [privatePath] }, { [privatePath]: 0 }]) {
    assert.throws(() => verify([{ ...first, ...field }, ...others]), e => /私有路径/.test(e.message) && !e.message.includes(privatePath));
  }
  hiddenLevel5.scenes.push({ ...hiddenLevel5.scenes[0], sceneId: 'hidden-04' });
  assert.throws(() => checkHidden(hiddenLevel5), /清单不符/);
});

test('物理与生产参考分别检查实际通道数、失败数和全黑通道失配', () => {
  for (const profile of ['physical', 'production']) {
    for (const [field, reason] of [['failedChannels', /通道检查失败/], ['blackChannelMismatches', /全黑通道失配/]]) {
      const input = fixture();
      const p = input.hiddenLevel5.scenes[1][profile];
      p.failedChannels = 1;
      if (field === 'blackChannelMismatches') {
        p.channels.find(ch => ch.refBlack).coreBlack = false;
        p.blackChannelMismatches = 1;
      } else p.channels[0].energyRatio = 1.2;
      const record = evaluateTakeoverGate(input);
      assert.equal(record.approved, false);
      assert.match(record.gates.hiddenLevel5.reasons[0], reason);
      assert.ok(record.gates.hiddenLevel5.reasons[0].includes(profile));
      assert.equal(verifyTakeoverRecord(roundTrip(record)).gates.hiddenLevel5.passed, false);
    }
    for (const patch of [{ channelsChecked: 0 }, { channelsChecked: 1.5 }, { failedChannels: -1 }, { failedChannels: 13 },
      { blackChannelMismatches: -1 }, { blackChannelMismatches: 0.5 }]) {
      const { hiddenLevel5 } = fixture(); Object.assign(hiddenLevel5.scenes[0][profile], patch);
      assert.throws(() => checkHidden(hiddenLevel5), /计数/);
    }
  }
});

test('两套参考均须覆盖九个光路和分灯组，删掉全黑通道并重报计数仍被拒绝', () => {
  const mandatory = channelNames.slice(0, 9);
  assert.deepEqual(TAKEOVER_THRESHOLDS.hiddenRequiredChannels, mandatory);
  assert.ok(Object.isFrozen(TAKEOVER_THRESHOLDS.hiddenRequiredChannels));
  for (const name of ['physical', 'production']) {
    for (const omitted of [...mandatory, 'all-groups', 'lightgroup:rim']) {
      const { hiddenLevel5 } = fixture(), p = hiddenLevel5.scenes[0][name];
      p.channels = p.channels.filter(ch => omitted === 'all-groups' ? !ch.name.startsWith('lightgroup:') : ch.name !== omitted);
      p.channelsChecked = p.channels.length;
      assert.throws(() => checkHidden(hiddenLevel5), /通道|分灯组/);
    }
    for (const patch of [{ name: 'color' }, { name: 'lightgroup:' }, { name: 'other' }, { name: 1 },
      { refBlack: 1 }, { coreBlack: 'false' }, { energyRatio: null }, { hdrFlipRatio: null }, { hdrFlipRatio: -1 }]) {
      const { hiddenLevel5 } = fixture();
      Object.assign(hiddenLevel5.scenes[0][name].channels[1], patch);
      assert.throws(() => checkHidden(hiddenLevel5));
    }
    for (const patch of [{ energyRatio: 0.9499 }, { energyRatio: 1.0501 }, { hdrFlipRatio: 1.2501, hdrFlipValue: 1.2501 * 0.04 }, { coreBlack: true }]) {
      const { hiddenLevel5 } = fixture(), p = hiddenLevel5.scenes[0][name];
      Object.assign(p.channels[0], patch);
      assert.throws(() => checkHidden(hiddenLevel5), /重算/);
      p.failedChannels = 1;
      assert.equal(checkHidden(hiddenLevel5).passed, false);
    }
    const { hiddenLevel5 } = fixture(), p = hiddenLevel5.scenes[0][name];
    p.channels[0].energyRatio = 0.95;
    p.channels[1].energyRatio = 1.05;
    const black = p.channels.find(ch => ch.refBlack);
    black.hdrFlipRatio = 0;
    assert.equal(checkHidden(hiddenLevel5).passed, true);
    black.coreBlack = false;
    assert.throws(() => checkHidden(hiddenLevel5), /重算/);
    p.failedChannels = p.blackChannelMismatches = 1;
    assert.equal(checkHidden(hiddenLevel5).passed, false);
    p.channels = p.channels.filter(ch => ch !== black);
    p.channelsChecked--; p.failedChannels = p.blackChannelMismatches = 0;
    assert.throws(() => checkHidden(hiddenLevel5), /必测光路/);
  }
});

test('color 必须有非零地板，从原始 HDR 差重算上限并校对可选比值', () => {
  for (const profile of ['physical', 'production']) {
    const input = fixture(), p = input.hiddenLevel5.scenes[1][profile];
    const color = p.channels.find(ch => ch.name === 'color');
    for (const field of ['floorMean', 'hdrFlipValue']) {
      const old = color[field]; delete color[field];
      assert.throws(() => evaluateTakeoverGate(input), new RegExp(field)); color[field] = old;
    }
    for (const patch of [{ floorMean: 0 }, { floorMean: -1 }, { floorMean: 1.0001 }, { floorMean: 4, hdrFlipValue: 0.2 }, { floorMean: '0.04' },
      { hdrFlipValue: -1 }, { hdrFlipValue: 1.0001 }, { hdrFlipValue: null }, { refBlack: true, coreBlack: true }, { hdrFlipRatio: null }, { hdrFlipRatio: 1.249998 }]) {
      const bad = roundTrip(input); Object.assign(bad.hiddenLevel5.scenes[1][profile].channels[0], patch);
      assert.throws(() => evaluateTakeoverGate(bad));
    }
    const edge = roundTrip(input); Object.assign(edge.hiddenLevel5.scenes[1][profile].channels[0], { floorMean: 1, hdrFlipValue: 1, hdrFlipRatio: 1 });
    assert.equal(evaluateTakeoverGate(edge).approved, true);
    delete color.hdrFlipRatio;
    assert.equal(evaluateTakeoverGate(input).approved, true);
    color.hdrFlipRatio = 1.25; color.hdrFlipValue = 1.2500005 * color.floorMean;
    assert.throws(() => evaluateTakeoverGate(input), /通道计数/);
    p.failedChannels = 1;
    assert.equal(evaluateTakeoverGate(input).approved, false);
    p.failedChannels = 0; color.hdrFlipValue = 0; color.hdrFlipRatio = 1e-6;
    assert.equal(evaluateTakeoverGate(input).approved, true);
    const record = roundTrip(evaluateTakeoverGate(input));
    record.evidence.hiddenLevel5.scenes[1][profile].channels[0].floorMean = 0;
    record.evidenceDigests.hiddenLevel5 = independentDigest(record.evidence.hiddenLevel5);
    delete record.recordDigest; record.recordDigest = independentDigest(record);
    assert.throws(() => verifyTakeoverRecord(record), /floorMean/);
  }
});

test('两遍运行逐项绑定基准、哈希与耗时，任一遍超时即未过门', () => {
  const { speed } = fixture();
  assert.ok(Object.isFrozen(TAKEOVER_THRESHOLDS.speedSpec));
  for (const key of ['run1', 'run2']) {
    for (const [field, value] of Object.entries({ sceneId: 'light-scene', frame: 0, width: 1280, height: 720, spp: 64,
      platform: 'other', backend: '', device: 'other', hash: otherHash, steadySecPerFrame: 4, packSecPerFrame: 8 })) {
      const run = { ...speed[key], [field]: value };
      assert.throws(() => verifySpeedGate({ ...speed, [key]: run }));
      delete run[field];
      assert.throws(() => verifySpeedGate({ ...speed, [key]: run }));
    }
    const slow = { ...speed[key], steadySecPerFrame: 3 };
    assert.equal(verifySpeedGate({ ...speed, [key]: slow, steadySecPerFrame: 3 }).passed, false);
  }
  const light = { ...speed.run1, sceneId: 'light-scene' };
  assert.throws(() => verifySpeedGate({ ...speed, run1: light, run2: light }), /冻结重场景/);
  assert.throws(() => verifySpeedGate({ ...speed, run2Hash: otherHash, run2: { ...speed.run2, hash: otherHash } }), /逐位相同/);
  assert.throws(() => verifySpeedGate({ ...speed, speedSpec: light }), /未登记字段/);
});

test('帧包逐场判定，隐藏场景检查上下界与负对照', () => {
  const { packParity, hiddenLevel5 } = fixture();
  const p = packParity.scenes[0];
  const pack = patch => ({ ...packParity, scenes: [p, { ...packParity.scenes[1], ...patch }] });
  assert.equal(checkPack(pack({})).passed, true);
  assert.equal(checkPack(pack({ id: 'panel@1' }), { ...defaultPackSpec, requiredScenes: [p.id, 'panel@1'] }).passed, true);
  assert.throws(() => checkPack(pack({ maxChannelDiff: 0.25, threshold: 0.25 })), /未登记字段/);
  assert.throws(() => checkPack({ ...packParity, scenes: [p] }), /数量不足/);
  assert.throws(() => checkPack(pack({ frameCount: 1 })), /frameCount/);
  for (const patch of [{ mismatchCount: 1 }, { maxChannelDiff: 0.011 }]) assert.equal(checkPack(pack(patch)).passed, false);
  for (const patch of [{ id: p.id }, { id: '' }, { threshold: 0 }, { maxChannelDiff: -1 }, { frameCount: 0 }, { mismatchCount: -1 },
    { referencePackHash: 'missing' }, { enginePackHash: 'missing' }]) assert.throws(() => checkPack(pack(patch)));
  for (const scenes of [[], {}, null]) assert.throws(() => checkPack({ ...packParity, scenes }));
  const hidden = patch => ({ ...hiddenLevel5, scenes: [...hiddenLevel5.scenes.slice(0, 2), { ...hiddenLevel5.scenes[2], ...patch }] });
  const scene = hiddenLevel5.scenes[2];
  for (const profile of ['physical', 'production']) {
    for (const patch of [{ hdrFlipRatio: 1.251 }, { energyRatioMin: 0.949 }, { energyRatioMax: 1.051 },
      ...['lumaP01Diff', 'lumaP50Diff', 'lumaP99Diff'].flatMap(key => [{ [key]: -0.031 }, { [key]: 0.031 }])]) {
      const result = checkHidden(hidden({ [profile]: { ...scene[profile], ...patch } }));
      assert.equal(result.passed, false);
      assert.ok(result.reasons[0].includes('hidden-03 ' + profile));
    }
    for (const key of Object.keys(scene[profile])) {
      const part = { ...scene[profile] }; delete part[key];
      assert.throws(() => checkHidden(hidden({ [profile]: part })));
      for (const bad of [null, '0.01', NaN]) assert.throws(() => checkHidden(hidden({ [profile]: { ...part, [key]: bad } })));
    }
    for (const patch of [{ energyRatioMin: 0 }, { hdrFlipRatio: -1 }, { energyRatioMin: 1.01, energyRatioMax: 1 }]) {
      assert.throws(() => checkHidden(hidden({ [profile]: { ...scene[profile], ...patch } })));
    }
    const missing = { ...scene }; delete missing[profile];
    assert.throws(() => checkHidden({ ...hiddenLevel5, scenes: [missing, ...hiddenLevel5.scenes.slice(0, 2)] }));
  }
  for (const key of ['renderNegativeCaught', 'lightNegativeCaught']) {
    assert.equal(checkHidden(hidden({ [key]: false })).passed, false);
    assert.throws(() => checkHidden(hidden({ [key]: 'true' })));
  }
  for (const patch of [{ sceneId: 'named' }, { sceneId: 'hidden-01' }, { sceneId: 'hidden-001' }, { passed: true }, { negativeControlCaught: true }]) {
    assert.throws(() => checkHidden(hidden(patch)));
  }
  assert.throws(() => checkHidden({ ...hiddenLevel5, scenes: hiddenLevel5.scenes.slice(1) }));
});

test('扫描所有层级的键和值并隐去路径', () => {
  const { hiddenLevel5 } = fixture();
  const local = ['Users', 'home', 'tmp', 'var'].map(dir => ['', dir, 'private-item'].join('/'));
  const paths = [...local, ['~', 'private-item'].join('/'), ['C:', 'private-item'].join('\\'),
    ['file:', '', '', 'private-item'].join('/'), 'nested/oracle/private-item', 'nested\\Oracle\\private-item',
    ['', 'unknown-root', 'private-item'].join('/'), ['https:', '', 'example.invalid', 'private-item'].join('/'),
    'C:private-item', 'nested/../private-item'];
  for (const unsafe of paths) {
    for (const extra of [{ [unsafe]: 0 }, { nested: [{ value: unsafe }] }]) {
      assert.throws(() => checkHidden({ ...hiddenLevel5, extra }), e => e instanceof RangeError && !e.message.includes(unsafe) && /私有路径/.test(e.message));
    }
    for (const [key, verify] of Object.entries(check)) {
      assert.throws(() => verify({ ...fixture()[key], extra: unsafe }), /私有路径/);
    }
    assert.throws(() => resolveHardSurfaceRenderer({ record: { approved: false, extra: [{ fallback: unsafe }] } }),
      e => /私有路径/.test(e.message) && !e.message.includes(unsafe));
  }
});

test('拒绝代理、访问器、继承字段、稀疏数组、环和污染键，且不触发陷阱', () => {
  let calls = 0;
  const trap = () => { calls++; throw new Error('陷阱已执行'); };
  const { blind, hiddenLevel5 } = fixture();
  const getter = Object.defineProperty({ ...blind }, 'correctCount', { enumerable: true, get: trap });
  const cyclic = {}; cyclic.self = cyclic;
  for (const raw of [
    new Proxy(blind, { get: trap, ownKeys: trap, getPrototypeOf: trap }), getter, Object.create(blind), cyclic,
    { ...blind, [Symbol('private')]: 1 }, Object.defineProperty({ ...blind }, 'extra', { value: 0 }),
    { ...blind, ...JSON.parse('{"__proto__":{"approved":true}}') }, { ...blind, constructor: {} }, { ...blind, prototype: {} },
  ]) assert.throws(() => blindCheck(raw));
  const scenes = hiddenLevel5.scenes;
  const sparse = [...scenes]; delete sparse[1];
  for (const list of [sparse, Object.assign([...scenes], { extra: 1 }),
    Object.defineProperty([...scenes], '0', { get: trap }), new Proxy(scenes, { get: trap })]) {
    assert.throws(() => checkHidden({ scenes: list }));
  }
  assert.throws(() => evaluateTakeoverGate(Object.defineProperty(fixture(), 'blind', { get: trap })));
  assert.throws(() => resolveHardSurfaceRenderer({ record: new Proxy({}, { get: trap }) }));
  assert.throws(() => verifyTakeoverRecord(Object.defineProperty(roundTrip(issue()), 'approved', { get: trap })));
  Object.defineProperty(Object.prototype, 'preregDigest', { get: trap, configurable: true });
  try {
    const raw = { ...blind }; delete raw.preregDigest;
    assert.throws(() => blindCheck(raw), /缺少 preregDigest/);
    assert.equal(blindCheck(blind).passed, true);
  } finally { delete Object.prototype.preregDigest; }
  assert.equal(calls, 0);
});

function independentDigest(value) {
  const sorted = JSON.stringify(value, (_, part) => part && typeof part === 'object' && !Array.isArray(part)
    ? Object.fromEntries(Object.keys(part).sort().map(key => [key, part[key]])) : part);
  return 'sha256:' + createHash('sha256').update(sorted).digest('hex');
}

test('独立核对证据、规格和总记录的规范摘要，记录深冻结且与调用方隔离', () => {
  const input = fixture(), record = evaluateTakeoverGate(input);
  assert.equal(record.format, 'takeover-record/0.1');
  assert.equal(record.filmType, 'hard-surface');
  assert.deepEqual(verifyTakeoverRecord(roundTrip(record)), record);
  for (const key of [...Object.keys(check), 'blindPrereg', 'packParitySpec', 'hiddenSpec']) {
    assert.equal(record.evidenceDigests[key], independentDigest(input[key]));
  }
  const { recordDigest, ...body } = record;
  assert.equal(recordDigest, independentDigest(body));
  const signedZero = fixture();
  signedZero.speed = speedEvidence(2.97, -0);
  assert.equal(evaluateTakeoverGate(signedZero).evidence.speed.packSecPerFrame, 0);
  function checkFrozen(value) {
    if (value && typeof value === 'object') {
      assert.ok(Object.isFrozen(value));
      Object.values(value).forEach(checkFrozen);
    }
  }
  checkFrozen(record);
  input.hiddenLevel5.scenes[1].production.energyRatioMax = 1.2;
  assert.equal(record.evidence.hiddenLevel5.scenes[1].production.energyRatioMax, 1.05);
  const reordered = fixture();
  reordered.blind = Object.fromEntries(Object.entries(reordered.blind).reverse());
  assert.equal(evaluateTakeoverGate(reordered).recordDigest, recordDigest);
  for (const patch of [{ filmType: 'toon' }, { filmType: null }, { decidedAt: 'invalid' }, { coreCommit: '' },
    { coreCommit: 'zzz1234' }, { surprise: true }]) assert.throws(() => evaluateTakeoverGate({ ...input, ...patch }));
});

test('四门任一失败即不签发批准，拒绝记录也可复验', () => {
  for (const change of [
    f => { f.blind.negativeCalibrationCaught = 0; }, f => { f.speed = speedEvidence(2.97, 6); },
    f => { f.packParity.scenes[0].mismatchCount = 1; }, f => { f.hiddenLevel5.scenes[0].renderNegativeCaught = false; },
  ]) {
    const input = fixture(); change(input);
    const rejected = evaluateTakeoverGate(input);
    assert.equal(rejected.approved, false);
    assert.equal(verifyTakeoverRecord(roundTrip(rejected)).approved, false);
    assert.deepEqual(resolveHardSurfaceRenderer({ record: rejected, ...releasePins(rejected), explicitSource: 'core' }), {
      defaultSource: 'blender', takeoverActive: false, parallelComparisonActive: false, legacyRole: 'primary', effectiveSource: 'core',
    });
    assert.match(renderTakeoverMarkdown(rejected), /未批准/);
  }
});

test('签发时间序精确到纳秒，复验拒绝重新计算了全部摘要的逆序记录', () => {
  const input = fixture();
  assert.equal(evaluateTakeoverGate({ ...input, decidedAt: input.blind.firstViewedAt }).approved, true);
  const tooEarly = '2024-01-01T01:00:00Z';
  assert.throws(() => evaluateTakeoverGate({ ...input, decidedAt: tooEarly }), /签发/);
  for (const time of [input.blind.firstViewedAt, decidedAt]) {
    const blindPrereg = { ...prereg, preregisteredAt: time };
    const blind = { ...input.blind, ...blindPrereg, preregDigest: independentDigest(blindPrereg) };
    assert.throws(() => evaluateTakeoverGate({ ...input, blind, blindPrereg, expectedPreregDigest: blind.preregDigest }), /签发/);
  }
  const { recordDigest, ...record } = issue();
  const forged = { ...record, decidedAt: tooEarly };
  assert.notEqual(independentDigest(forged), recordDigest);
  assert.throws(() => verifyTakeoverRecord({ ...forged, recordDigest: independentDigest(forged) }), /签发/);
});

test('重新计算证据摘要与记录摘要也不能用旧的通过结论签发', () => {
  for (const [gate, change] of [
    ['blind', r => { r.evidence.blind.correctCount = 20; }],
    ['speed', r => { r.evidence.speed = speedEvidence(4); }],
    ['packParity', r => { r.evidence.packParity.scenes[1].maxChannelDiff = 0.25; }],
    ['hiddenLevel5', r => { r.evidence.hiddenLevel5.scenes[1].physical.lumaP50Diff = -0.04; }],
  ]) {
    const copy = roundTrip(issue());
    change(copy);
    copy.evidenceDigests[gate] = independentDigest(copy.evidence[gate]);
    delete copy.recordDigest;
    copy.recordDigest = independentDigest(copy);
    assert.throws(() => verifyTakeoverRecord(copy, { expectedDigest: copy.recordDigest }), /重算/);
  }
});

test('外部可信摘要和提交号独立校验，覆盖重新签发的改期或换版记录', () => {
  const original = issue(), pins = { expectedDigest: original.recordDigest, expectedCommit: original.coreCommit };
  assert.deepEqual(verifyTakeoverRecord(roundTrip(original), pins), original);
  for (const [key, value] of Object.entries({ decidedAt: '2027-01-01T00:00:00Z', coreCommit: 'decaf00' })) {
    const changed = evaluateTakeoverGate(key === 'coreCommit' ? fixture(value) : { ...fixture(), [key]: value });
    assert.throws(() => verifyTakeoverRecord(changed, { expectedDigest: pins.expectedDigest }), /外部可信摘要/);
    assert.throws(() => resolveHardSurfaceRenderer({ record: changed, asOf: decidedAt, ...pins }), /外部可信摘要/);
    if (key === 'coreCommit') assert.throws(() => verifyTakeoverRecord(changed, { expectedCommit: pins.expectedCommit }), /待发布提交/);
  }
  const refused = evaluateTakeoverGate({ ...fixture(), speed: speedEvidence(3) });
  assert.throws(() => resolveHardSurfaceRenderer({ record: refused, ...pins }), /外部可信摘要/);
  assert.throws(() => resolveHardSurfaceRenderer({ ...pins }), /缺少对应记录/);
  for (const opts of [{ expectedDigest: null }, { expectedCommit: 123 }, { expectedCommit: '' }, { extra: true }]) {
    assert.throws(() => verifyTakeoverRecord(original, opts));
  }
});

test('离线一致性与发布路由分别核验，重签摘要不能替代发布方固定的摘要', () => {
  const original = issue(), trusted = releasePins(original);
  const revised = evaluateTakeoverGate({ ...fixture(), decidedAt: '2027-01-01T00:00:00Z' });
  assert.notEqual(revised.recordDigest, trusted.expectedDigest);
  assert.equal(verifyTakeoverRecord(revised).approved, true);
  const query = { record: revised, asOf: decidedAt };
  assert.equal(resolveHardSurfaceRenderer({ ...query, allowUntrustedOffline: true }).legacyRole, 'oracle-only');
  for (const partial of [{}, { expectedCommit: trusted.expectedCommit }, { expectedDigest: revised.recordDigest }]) {
    assert.throws(() => resolveHardSurfaceRenderer({ ...query, ...partial }), /缺少 expected/);
  }
  assert.throws(() => resolveHardSurfaceRenderer({ ...query, ...trusted }), /外部可信摘要/);
  assert.throws(() => resolveHardSurfaceRenderer({ ...query, ...trusted, allowUntrustedOffline: true }), /外部可信摘要/);
  assert.throws(() => resolveHardSurfaceRenderer({ record: original, asOf: decidedAt, ...trusted, expectedDigest: revised.recordDigest }), /外部可信摘要/);
  for (const value of [1, 'true', null]) assert.throws(() => resolveHardSurfaceRenderer({ ...query, allowUntrustedOffline: value }), /布尔/);
  assert.throws(() => resolveHardSurfaceRenderer({ ...query, record: { approved: false }, allowUntrustedOffline: true }));
  const rejected = evaluateTakeoverGate({ ...fixture(), speed: speedEvidence(3) });
  assert.throws(() => resolveHardSurfaceRenderer({ record: rejected }), /缺少 expected/);
});

test('逐层复验记录，替换摘要或修改判定后重算外层摘要均被拒绝', () => {
  const record = issue();
  for (const key of Object.keys(record)) {
    const copy = roundTrip(record); delete copy[key];
    assert.throws(() => verifyTakeoverRecord(copy), key);
  }
  for (const edit of [
    r => { r.format = 'unknown'; }, r => { r.approved = false; }, r => { r.coreCommit = '0000000'; },
    r => { r.decidedAt = '2028-04-01T00:00:00Z'; }, r => { r.recordDigest = hash; },
    r => { r.extra = 0; }, r => { r.gates.speed.extra = true; }, r => { r.evidence.hiddenLevel5.scenes.reverse(); },
    r => { r.evidence.packParity.scenes[0].threshold = 1; }, r => { r.evidenceDigests.blind = otherHash; },
  ]) {
    const copy = roundTrip(record); edit(copy);
    assert.throws(() => verifyTakeoverRecord(copy));
    assert.throws(() => renderTakeoverMarkdown(copy));
  }
  for (const edit of [
    r => { r.gates.hiddenLevel5.reasons.push('伪造结论'); }, r => { r.evidenceDigests.packParity = otherHash; },
    r => { r.gates.speed.withinEngineeringTarget = true; }, r => { r.approved = false; },
    r => { r.evidence.speed.packSecPerFrame = 8; r.evidenceDigests.speed = independentDigest(r.evidence.speed); },
  ]) {
    const copy = roundTrip(record); edit(copy); delete copy.recordDigest;
    copy.recordDigest = independentDigest(copy);
    assert.throws(() => verifyTakeoverRecord(copy));
    if (copy.approved) assert.throws(() => resolveHardSurfaceRenderer({ record: copy, asOf: decidedAt, ...releasePins(copy) }));
  }
});

test('默认路由保留显式帧源，满四周的准确瞬间结束并行对照', () => {
  const primary = { defaultSource: 'blender', takeoverActive: false, parallelComparisonActive: false, legacyRole: 'primary', effectiveSource: 'blender' };
  assert.deepEqual(resolveHardSurfaceRenderer(), primary);
  assert.deepEqual(resolveHardSurfaceRenderer({ record: undefined, explicitSource: undefined }), primary);
  assert.throws(() => resolveHardSurfaceRenderer({ record: { approved: false }, explicitSource: 'core' }));
  assert.throws(() => resolveHardSurfaceRenderer({ explicitSource: {} }));
  const record = roundTrip(issue());
  assert.throws(() => resolveHardSurfaceRenderer({ record, ...releasePins(record) }), /asOf/);
  const policy = (asOf, explicitSource) => resolveHardSurfaceRenderer({ record, ...releasePins(record), asOf, explicitSource });
  const parallel = { defaultSource: 'core', takeoverActive: true, parallelComparisonActive: true, comparisonDaysRemaining: 28, legacyRole: 'parallel-comparison', effectiveSource: 'core' };
  assert.deepEqual(policy(decidedAt), parallel);
  assert.deepEqual(policy('2028-02-02T12:00:00.000000001Z', 'blender'), { ...parallel, comparisonDaysRemaining: 27, effectiveSource: 'blender' });
  assert.deepEqual(policy('2028-02-29T20:00:00+08:00'), { ...parallel, comparisonDaysRemaining: 1 });
  const ended = { ...parallel, parallelComparisonActive: false, comparisonDaysRemaining: 0, legacyRole: 'oracle-only' };
  assert.deepEqual(policy('2028-02-29T12:00:00.000000001Z'), ended);
  assert.deepEqual(policy('2028-03-01T12:00:00Z', 'blender'), { ...ended, effectiveSource: 'blender', legacyOracleOverride: true });
  assert.deepEqual(policy('2028-03-01T12:00:00Z', 'three'), { ...ended, effectiveSource: 'three' });
  assert.throws(() => policy('2028-02-01T12:00:00Z'), /早于/);
  assert.throws(() => policy('2028-02-31T00:00:00Z'));
  assert.throws(() => resolveHardSurfaceRenderer({ record: { approved: true } }));
  const report = renderTakeoverMarkdown(record);
  for (const label of ['批准', '盲选', '稳态 2.97', '负校准 2/2', '帧包', 'hidden-03', '28 天', '余 0']) assert.ok(report.includes(label));
});

// 带预登记提交的临时仓库与 verify 的调用器：证据文件、摘要、绑定好的盲选都备齐，返回 verify(预登记引用, 额外参数)。
function preregRepo(t, env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'takeover-git-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const opts = { cwd: dir, encoding: 'utf8', env };
  const git = (args, input) => execFileSync('git', args, { ...opts, input }).trim();
  git(['init', '--quiet', '--template=']);
  const rules = { ...prereg }; delete rules.preregCommit; delete rules.preregCommittedAt;
  const first = 1704067200;
  function storePlan(plan, seconds = first) {
    const blob = git(['hash-object', '-w', '--stdin'], JSON.stringify(plan));
    const tree = git(['mktree'], '100644 blob ' + blob + '\tprereg.json\n');
    const identity = 'Fixture <> ' + seconds + ' +0000';
    const commit = git(['hash-object', '-w', '-t', 'commit', '--stdin'],
      'tree ' + tree + '\nauthor ' + identity + '\ncommitter ' + identity + '\n\nPre-registration\n');
    return { commit, blob };
  }
  const { commit, blob } = storePlan(rules);
  const input = fixture();
  const flags = ['--core-commit', input.coreCommit, '--decided-at', input.decidedAt, '--json',
    '--expected-pack-parity-spec-digest', input.expectedPackParitySpecDigest, '--expected-hidden-spec-digest', input.expectedHiddenSpecDigest];
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  for (const [key, flag] of Object.entries({ speed: 'speed', packParity: 'pack-parity', packParitySpec: 'pack-parity-spec', hiddenLevel5: 'hidden-level5', hiddenSpec: 'hidden-spec' })) {
    write(key, input[key]); flags.push('--' + flag, key);
  }
  function bindBlind(oid, at) {
    const plan = { ...rules, preregCommit: oid, preregCommittedAt: at };
    write('blind', { ...input.blind, ...plan, preregDigest: independentDigest(plan) });
    return plan;
  }
  const invoke = (ref, ...extra) => spawnSync(process.execPath, [path.join(import.meta.dirname, 'takeover.mjs'), 'verify', ...flags,
    '--blind', 'blind', '--blind-prereg-ref', ref, ...extra], opts);
  const committedAt = '2024-01-01T00:00:00Z';
  const plan = bindBlind(commit, committedAt);
  const pin = independentDigest(plan);
  return { dir, opts, git, rules, storePlan, write, bindBlind, invoke, commit, blob, first, input, committedAt, plan, pin, verify: (ref, ...extra) => invoke(ref, '--expected-prereg-digest', pin, ...extra) };
}

test('CLI 从真实 Git 对象读取预登记，核对来源提交、实际提交时间与盲选摘要', t => {
  const { storePlan, rules, write, bindBlind, invoke, commit, blob, first, input, committedAt, plan, verify } = preregRepo(t);
  write('prereg.json', { ...plan, effectiveSampleSize: 31 });
  const ref = commit + ':prereg.json';
  const noPin = invoke(ref);
  assert.equal(noPin.status, 2);
  assert.match(noPin.stderr, /expected-prereg-digest/);
  const run = verify(ref);
  assert.equal(run.status, 0, run.stderr);
  const record = JSON.parse(run.stdout).data;
  assert.deepEqual(record.blindPrereg, plan);
  assert.equal(independentDigest(plan), record.expectedPreregDigest);
  assert.equal(verifyTakeoverRecord(record).approved, true);
  assert.equal(invoke(ref, '--expected-prereg-digest', otherHash).status, 4);
  assert.equal(verify(ref, '--blind-prereg', 'prereg.json').status, 2);
  bindBlind('decaf00', committedAt);
  assert.equal(verify(ref).status, 4);
  for (const invalid of [commit + ':../private-item', commit + ':sub/../private-item', 'HEAD:prereg.json']) {
    const bad = verify(invalid);
    assert.equal(bad.status, 2); assert.ok(!(bad.stdout + bad.stderr).includes(invalid));
  }
  for (const invalid of ['0'.repeat(commit.length) + ':prereg.json', blob + ':prereg.json', commit + ':private-item']) {
    const bad = verify(invalid);
    assert.equal(bad.status, 4); assert.ok(!(bad.stdout + bad.stderr).includes(invalid));
  }
  for (const declared of [{ preregCommit: 'decaf00' }, { preregCommittedAt: '2023-12-01T00:00:00Z' }]) {
    const stored = storePlan({ ...rules, ...declared });
    bindBlind(stored.commit, committedAt);
    assert.match(verify(stored.commit + ':prereg.json').stderr, /Git 来源不符/);
  }
  const late = storePlan(rules, first + 3601);
  const latePlan = bindBlind(late.commit, '2024-01-01T01:00:01Z');
  const rejected = invoke(late.commit + ':prereg.json', '--expected-prereg-digest', independentDigest(latePlan));
  assert.equal(rejected.status, 4);
  assert.match(rejected.stderr, /提交晚于登记/);
  const changedRules = { ...rules, effectiveSampleSize: 31, kCritFailAtOrAbove: 21 };
  const replacement = storePlan(changedRules, first - 1);
  const changedPlan = { ...changedRules, preregCommit: replacement.commit, preregCommittedAt: '2023-12-31T23:59:59Z' };
  write('blind', { ...input.blind, ...changedPlan, correctCount: 20, preregDigest: independentDigest(changedPlan) });
  const changed = verify(replacement.commit + ':prereg.json');
  assert.equal(changed.status, 4);
  assert.match(changed.stderr, /可信预登记/);
});

// PATH 最前面放一个 git 垫片并记录每次调用：old 模拟 Git 2.46 之前的版本（不认识 --no-lazy-fetch，退出 129），new 接受它。
function gitShim(mode) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'takeover-git-shim-'));
  const log = path.join(dir, 'shim.log');
  const real = process.env.PATH.split(path.delimiter).map(d => path.join(d, 'git')).find(f => {
    try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; }
  });
  fs.writeFileSync(path.join(dir, 'git'), `#!/usr/bin/env node
const fs = require('node:fs'), { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, [process.env.GIT_TERMINAL_PROMPT, process.env.GIT_ALLOW_PROTOCOL, args.join(' ')].join('|') + '\\n');
if (${JSON.stringify(mode)} === 'old' && args.includes('--no-lazy-fetch')) { console.error('unknown option: --no-lazy-fetch'); process.exit(129); }
const r = spawnSync(${JSON.stringify(real)}, args.filter(a => a !== '--no-lazy-fetch'), { stdio: 'inherit' });
process.exit(r.status ?? 1);
`, { mode: 0o755 });
  return { dir, log };
}

test('预登记的 Git 读取：旧版 Git（不认识 --no-lazy-fetch）照常通过，离线环境照设，部分克隆的仓库只在不支持禁懒拉取时拒读', { skip: process.platform === 'win32' && '用 git 垫片模拟 Git 版本' }, t => {
  const setup = mode => {
    const { dir: shimDir, log } = gitShim(mode);
    t.after(() => fs.rmSync(shimDir, { recursive: true, force: true }));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    env.PATH = shimDir + path.delimiter + env.PATH;
    return { ...preregRepo(t, env), log };
  };
  for (const mode of ['old', 'new']) {
    const { commit, verify, log } = setup(mode);
    const ref = commit + ':prereg.json';
    const run = verify(ref);
    assert.equal(run.status, 0, `${mode}：${run.stderr}`);
    const reads = fs.readFileSync(log, 'utf8').split('\n').filter(line => line.includes('--no-replace-objects'));
    assert.ok(reads.length >= 4, `${mode}：读预登记的 Git 调用要带 --no-replace-objects`);
    for (const line of reads) {
      assert.ok(line.startsWith('0||'), `${mode}：读预登记须设 GIT_TERMINAL_PROMPT=0 与空的 GIT_ALLOW_PROTOCOL：${line}`);
      assert.equal(line.includes('--no-lazy-fetch'), mode === 'new', `${mode}：--no-lazy-fetch 只在 Git 支持时传：${line}`);
    }
  }
  for (const [mode, status] of [['old', 4], ['new', 0]]) {
    const { git, commit, verify, log } = setup(mode);
    const ref = commit + ':prereg.json';
    git(['config', 'extensions.partialClone', 'origin']);
    git(['config', 'remote.origin.promisor', 'true']);
    const run = verify(ref);
    assert.equal(run.status, status, `${mode} + 部分克隆：${run.stderr}`);
    const touched = fs.readFileSync(log, 'utf8').split('\n').some(line => /--no-replace-objects[^\n]*\b(cat-file|show)\b/.test(line));
    assert.equal(touched, status === 0, `${mode} + 部分克隆：${status === 0 ? '照常读对象' : '拒读之前不得碰对象库'}`);
    if (status !== 0) {
      assert.equal(JSON.parse(run.stdout).error.code, 'contract.takeover');
      assert.match(run.stderr, /部分克隆/);
    }
  }
});

test('CLI 实际读写、复验和路由，失败不覆盖原记录或回显输入路径', t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'takeover-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = (...args) => spawnSync(process.execPath, [path.join(import.meta.dirname, 'takeover.mjs'), ...args], { cwd: dir, encoding: 'utf8' });
  const write = (name, data) => fs.writeFileSync(path.join(dir, name), JSON.stringify(data));
  const input = fixture(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: import.meta.dirname, encoding: 'utf8' }).trim());
  const approved = evaluateTakeoverGate(input);
  const pins = ['--expected-digest', approved.recordDigest, '--expected-commit', input.coreCommit];
  const flags = { blind: 'blind', speed: 'speed', packParity: 'pack-parity', hiddenLevel5: 'hidden-level5', blindPrereg: 'blind-prereg',
    packParitySpec: 'pack-parity-spec', hiddenSpec: 'hidden-spec' };
  const args = Object.entries(flags).flatMap(([key, flag]) => { write(key, input[key]); return ['--' + flag, key]; });
  args.push('--expected-prereg-digest', input.expectedPreregDigest, '--expected-pack-parity-spec-digest', input.expectedPackParitySpecDigest,
    '--expected-hidden-spec-digest', input.expectedHiddenSpecDigest);
  let run = cli('verify', ...args, '--out', 'record.json', '--json');
  assert.equal(run.status, 0, run.stderr);
  const stored = () => fs.readFileSync(path.join(dir, 'record.json'), 'utf8');
  assert.equal(verifyTakeoverRecord(JSON.parse(stored())).recordDigest, JSON.parse(run.stdout).data.recordDigest);
  assert.match(JSON.parse(stored()).coreCommit, /^[a-f0-9]{40,64}$/);
  const current = JSON.parse(run.stdout).data;
  run = cli('resolve', '--record', 'record.json', '--expected-digest', current.recordDigest, '--expected-commit', input.coreCommit, '--json');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).data.parallelComparisonActive, true);
  run = cli('verify', ...args, '--core-commit', input.coreCommit, '--decided-at', decidedAt, '--out', 'record.json');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trimEnd(), renderTakeoverMarkdown(approved).trimEnd());
  assert.equal(JSON.parse(stored()).recordDigest, approved.recordDigest);
  const route = ['resolve', '--record', 'record.json', '--as-of', '2028-03-01T12:00:00Z', '--override', 'blender', '--json'];
  run = cli(...route, ...pins);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).data.legacyOracleOverride, true);

  for (const incomplete of [[], pins.slice(0, 2), pins.slice(2), ['--allow-untrusted-offline']]) {
    run = cli(...route, ...incomplete);
    assert.equal(run.status, 2);
    assert.equal(JSON.parse(run.stdout).data, null);
  }
  for (const [digest, commit] of [[otherHash, input.coreCommit], [approved.recordDigest, 'decaf00']]) {
    run = cli(...route, '--expected-digest', digest, '--expected-commit', commit);
    assert.equal(run.status, 4);
    assert.equal(JSON.parse(run.stdout).data, null);
  }
  const previous = fs.readFileSync(path.join(dir, 'record.json'));
  const unchanged = () => assert.deepEqual(fs.readFileSync(path.join(dir, 'record.json')), previous);
  const revised = evaluateTakeoverGate({ ...input, decidedAt: '2027-01-01T00:00:00Z' });
  write('revised.json', revised);
  run = cli('resolve', '--record', 'revised.json', '--as-of', decidedAt, ...pins, '--json');
  assert.equal(run.status, 4);
  assert.match(JSON.parse(run.stdout).error.message, /外部可信摘要/);
  run = cli('resolve', '--record', 'revised.json', '--as-of', decidedAt, ...pins, '--expected-digest', revised.recordDigest, '--json');
  assert.equal(run.status, 2);
  assert.equal(JSON.parse(run.stdout).data, null);

  const evidenceBytes = new Map(Object.keys(flags).map(name => [name, fs.readFileSync(path.join(dir, name))]));
  const checkAlias = out => {
    const result = cli('verify', ...args, '--out', out, '--json');
    assert.equal(result.status, 2, result.stderr);
    assert.match(JSON.parse(result.stdout).error.message, /输入证据重合/);
    for (const [name, bytes] of evidenceBytes) assert.deepEqual(fs.readFileSync(path.join(dir, name)), bytes);
  };
  for (const name of evidenceBytes.keys()) checkAlias('./' + name);
  run = cli('verify', '--blind', 'record.json', ...args, '--out', 'record.json', '--json');
  assert.equal(run.status, 2);
  unchanged();
  fs.symlinkSync(dir, path.join(dir, 'input-alias'), 'junction');
  checkAlias(path.join('input-alias', 'blindPrereg'));
  fs.linkSync(path.join(dir, 'speed'), path.join(dir, 'speed-copy'));
  checkAlias('speed-copy');
  if (process.platform === 'win32') checkAlias('BLINDPREREG');
  run = cli('verify', ...args, '--out', 'with-spec.json', '--json');
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout).data.packParitySpec.requiredScenes, input.packParity.scenes.map(s => s.id));

  // 只替换子进程的一项文件操作，其余读写、重命名与退出均走真实 CLI。
  const failOperation = method => {
    const hook = `import fs from 'node:fs'; fs.${method} = () => { process.stderr.write('injected-failure\\n'); throw new Error('injected'); };`;
    return spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(hook),
      path.join(import.meta.dirname, 'takeover.mjs'), 'verify', ...args, '--out', 'record.json', '--json'], { cwd: dir, encoding: 'utf8' });
  };
  run = failOperation('renameSync');
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /injected-failure/);
  unchanged();
  run = failOperation('rmSync');
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /injected-failure/);
  assert.notEqual(stored(), previous.toString());
  assert.equal(verifyTakeoverRecord(JSON.parse(stored())).recordDigest, JSON.parse(run.stdout).data.recordDigest);
  fs.writeFileSync(path.join(dir, 'record.json'), previous);
  for (const target of ['C:private-item', 'record.json/', 'record.json\\', 'record.json/.', '', ['https:', '', 'example.invalid', 'record.json'].join('/')]) {
    run = cli('verify', ...args, '--out', target, '--json');
    assert.equal(run.status, 2, run.stderr);
    if (target) assert.ok(!(run.stdout + run.stderr).includes(target));
    unchanged();
  }
  fs.mkdirSync(path.join(dir, 'nested'));
  run = cli('verify', ...args, '--out', 'nested/result.json', '--json');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(verifyTakeoverRecord(JSON.parse(fs.readFileSync(path.join(dir, 'nested/result.json')))).approved, true);
  const missingDir = path.join(dir, 'absent', 'private-item');
  for (const bad of [missingDir, path.join(dir, 'nested')]) {
    run = cli('verify', ...args, '--out', bad, '--json');
    assert.equal(run.status, 1, run.stderr);
    assert.ok(!(run.stdout + run.stderr).includes(bad));
  }
  for (const flag of ['--pack-parity-spec', '--hidden-spec', '--expected-prereg-digest', '--expected-pack-parity-spec-digest', '--expected-hidden-spec-digest']) {
    const index = args.indexOf(flag), incomplete = args.toSpliced(index, 2);
    run = cli('verify', ...incomplete, '--out', 'record.json', '--json');
    assert.equal(run.status, 2); assert.ok(run.stderr.includes(flag));
    unchanged();
  }
  unchanged();
  write('blindPrereg', { ...input.blindPrereg, kCritFailAtOrAbove: 30 });
  run = cli('verify', ...args, '--out', 'record.json', '--json');
  assert.equal(run.status, 4, run.stderr);
  assert.equal(JSON.parse(run.stdout).data, null);
  unchanged();
  write('blindPrereg', input.blindPrereg);
  write('speed', speedEvidence(8, 5, input.coreCommit));
  run = cli('verify', ...args, '--out', 'record.json', '--decided-at', decidedAt, '--json');
  assert.equal(run.status, 4, run.stderr);
  assert.equal(JSON.parse(run.stdout).data.approved, false);
  unchanged();
  const refused = JSON.parse(run.stdout).data;
  write('refused', refused);
  assert.equal(JSON.parse(cli('resolve', '--record', 'refused', '--expected-digest', refused.recordDigest, '--expected-commit', input.coreCommit).stdout).legacyRole, 'primary');
  assert.equal(JSON.parse(cli(...route, ...pins).stdout).data.defaultSource, 'core');
  run = cli('verify', ...args, '--out', 'unapproved');
  assert.equal(run.status, 4);
  assert.match(run.stdout, /未批准/);
  assert.equal(fs.existsSync(path.join(dir, 'unapproved')), false);
  fs.writeFileSync(path.join(dir, 'blind'), '{"correctCount":0,"correctCount":1}');
  run = cli('verify', ...args, '--out', 'record.json', '--json');
  assert.equal(run.status, 4, run.stderr);
  assert.match(JSON.parse(run.stdout).error.message, /重复键/);
  unchanged();
  const missing = path.join(dir, 'private-item');
  run = cli('resolve', '--record', missing, '--json', ...pins);
  assert.equal(run.status, 1);
  assert.ok(!(run.stdout + run.stderr).includes(missing));
  assert.equal(cli('verify', '--json').status, 2);
  for (const forged of [{ approved: false }, { ...JSON.parse(previous), approved: false }]) {
    write('forged', forged);
    run = cli('resolve', '--record', 'forged', '--json', ...pins);
    assert.equal(run.status, 4);
    assert.equal(JSON.parse(run.stdout).data, null);
  }
});

test('公开摘要投影、index.mjs 导出与看板 --takeover-record 端到端集成及防篡改门禁', (t) => {
  // 1. index.mjs 完整导出 takeover 公开接口
  for (const name of [
    'TAKEOVER_SUMMARY_FORMAT', 'TAKEOVER_THRESHOLDS', 'verifyBlindGate', 'verifySpeedGate',
    'verifyPackParityGate', 'verifyHiddenLevel5Gate', 'evaluateTakeoverGate', 'verifyTakeoverRecord',
    'resolveHardSurfaceRenderer', 'renderTakeoverMarkdown', 'toPublicTakeoverSummary',
  ]) {
    assert.ok(name in benchIndex, `bench/index.mjs 缺少导出 ${name}`);
  }

  // 2. 批准记录与未批准记录的公开投影（零裸摘要、零提交号、零隐藏场景名）与 28 天倒计时边界
  const approvedRecord = evaluateTakeoverGate(fixture());
  const summaryDay0 = toPublicTakeoverSummary(approvedRecord, {
    asOf: '2028-02-01',
    expectedDigest: approvedRecord.recordDigest,
    expectedCommit: approvedRecord.coreCommit,
  });
  assert.equal(summaryDay0.format, TAKEOVER_SUMMARY_FORMAT);
  assert.equal(summaryDay0.approved, true);
  assert.deepEqual(summaryDay0.routing, {
    defaultSource: 'core',
    takeoverActive: true,
    parallelComparisonActive: true,
    comparisonDaysRemaining: 28,
    legacyRole: 'parallel-comparison',
  });
  const summaryJson = JSON.stringify(summaryDay0);
  const forbiddenTokens = [
    approvedRecord.recordDigest,
    approvedRecord.recordDigest.slice(7),
    approvedRecord.coreCommit,
    ...Object.values(approvedRecord.evidenceDigests).flatMap((d) => [d, d.slice(7)]),
    ...approvedRecord.evidence.hiddenLevel5.scenes.map((s) => s.sceneId),
  ];
  for (const token of forbiddenTokens) {
    assert.equal(summaryJson.includes(token), false, `公开摘要不得泄露 ${token}`);
  }

  // 28 天后自动转为 oracle-only；早于签发日必拒收；生产缺少 expectedDigest/expectedCommit 必拒收
  const summaryDay28 = toPublicTakeoverSummary(approvedRecord, {
    asOf: '2028-02-29',
    expectedDigest: approvedRecord.recordDigest,
    expectedCommit: approvedRecord.coreCommit,
  });
  assert.deepEqual(summaryDay28.routing, {
    defaultSource: 'core',
    takeoverActive: true,
    parallelComparisonActive: false,
    comparisonDaysRemaining: 0,
    legacyRole: 'oracle-only',
  });
  assert.throws(() => toPublicTakeoverSummary(approvedRecord, { asOf: '2028-01-31', allowUntrustedOffline: true }), /早于签发时刻/);
  assert.throws(() => toPublicTakeoverSummary(approvedRecord, { asOf: '2028-02-01' }), /expectedDigest/);

  const rejectedInput = fixture();
  rejectedInput.hiddenLevel5.scenes[0].lightNegativeCaught = false;
  const rejectedRecord = evaluateTakeoverGate(rejectedInput);
  assert.equal(rejectedRecord.approved, false);
  const rejectedSummary = toPublicTakeoverSummary(rejectedRecord, {
    asOf: '2028-02-01',
    expectedDigest: rejectedRecord.recordDigest,
    expectedCommit: rejectedRecord.coreCommit,
  });
  assert.equal(rejectedSummary.approved, false);
  assert.equal(rejectedSummary.gates.hiddenLevel5.passed, false);
  assert.equal(rejectedSummary.gates.hiddenLevel5.passedSceneCount, 2);
  assert.equal(rejectedSummary.gates.hiddenLevel5.negativeControlsCaughtCount, 2);
  assert.equal(rejectedSummary.routing.defaultSource, 'blender');
  assert.equal(rejectedSummary.routing.legacyRole, 'primary');
  assert.throws(() => toPublicTakeoverSummary(rejectedRecord, { asOf: '2028-01-31', allowUntrustedOffline: true }), /早于签发时刻/);

  // 3. 看板纯函数与静态页渲染（含未传时零侵入、传入时渲染面板与全量防篡改门禁）
  const baseBoard = buildBoard({ asOf: '2028-02-01' });
  assert.equal(Object.hasOwn(baseBoard, 'hardSurfaceTakeover'), false);
  assert.doesNotMatch(renderBoardHtml(baseBoard), /data-section="hard-surface-takeover"/);

  const board = buildBoard({ asOf: '2028-02-01', hardSurfaceTakeover: summaryDay0 });
  assert.deepEqual(board.hardSurfaceTakeover, summaryDay0);
  const html = renderBoardHtml(board);
  assert.match(html, /data-section="hard-surface-takeover"/);
  assert.match(html, /已过门（默认走 core）/);
  assert.match(html, /28 天/);

  const boardDay28 = buildBoard({ asOf: '2028-02-29', hardSurfaceTakeover: summaryDay28 });
  assert.match(renderBoardHtml(boardDay28), /仅作标准答案机/);

  // 篡改任一门结论、同时篡改 hiddenLevel5 + approved + routing 或克隆手拼摘要，buildBoard / renderBoardHtml / appendBoardHistory 全部拒收
  for (const mutate of [
    (s) => { s.approved = false; },
    (s) => { s.routing.comparisonDaysRemaining = 27; },
    (s) => { s.routing.legacyRole = 'oracle-only'; },
    (s) => { s.gates.blind.kCritFailAtOrAbove = 10; },
    (s) => { s.gates.blind.correctCount = 25; },
    (s) => { s.gates.speed.steadySecPerFrame = 3.5; },
    (s) => { s.gates.packParity.maxChannelDiff = 0.01; },
    (s) => { s.gates.hiddenLevel5.sceneCount = 2; },
  ]) {
    const tampered = structuredClone(summaryDay0);
    mutate(tampered);
    assert.throws(() => buildBoard({ asOf: '2028-02-01', hardSurfaceTakeover: tampered }));
  }
  // 隐藏场景负对照漏抓的拒签摘要，同时把 hiddenLevel5（含计数）、approved 和 routing 改成过门，仍必拒收
  const forgedFromRejected = structuredClone(rejectedSummary);
  forgedFromRejected.gates.hiddenLevel5.passed = true;
  forgedFromRejected.gates.hiddenLevel5.passedSceneCount = forgedFromRejected.gates.hiddenLevel5.sceneCount;
  forgedFromRejected.gates.hiddenLevel5.negativeControlsCaughtCount = forgedFromRejected.gates.hiddenLevel5.sceneCount;
  forgedFromRejected.approved = true;
  forgedFromRejected.routing = {
    defaultSource: 'core',
    takeoverActive: true,
    parallelComparisonActive: true,
    comparisonDaysRemaining: 28,
    legacyRole: 'parallel-comparison',
  };
  assert.throws(() => buildBoard({ asOf: '2028-02-01', hardSurfaceTakeover: forgedFromRejected }));
  assert.throws(() => buildBoard({ asOf: '2028-01-31', hardSurfaceTakeover: summaryDay0 }));

  // 落盘反序列化后的看板：未附带可信 takeoverRecord 重验时，renderBoardHtml 与 appendBoardHistory 必拒收；带可信记录与双钉值则可通过，带不匹配记录仍拒收
  const reloadedBoard = JSON.parse(JSON.stringify(board));
  assert.throws(() => renderBoardHtml(reloadedBoard), /takeoverRecord/);
  assert.throws(() => appendBoardHistory([], reloadedBoard), /takeoverRecord/);
  const reRenderedHtml = renderBoardHtml(reloadedBoard, {
    takeoverRecord: approvedRecord,
    takeoverExpectedDigest: approvedRecord.recordDigest,
    takeoverExpectedCommit: approvedRecord.coreCommit,
  });
  assert.equal(reRenderedHtml, html);
  const reAppendedHist = appendBoardHistory([], reloadedBoard, {
    takeoverRecord: approvedRecord,
    takeoverExpectedDigest: approvedRecord.recordDigest,
    takeoverExpectedCommit: approvedRecord.coreCommit,
  });
  assert.equal(reAppendedHist.length, 1);

  const forgedDiskBoard = JSON.parse(JSON.stringify(buildBoard({ asOf: '2028-02-01', hardSurfaceTakeover: rejectedSummary })));
  forgedDiskBoard.hardSurfaceTakeover = forgedFromRejected;
  assert.throws(() => renderBoardHtml(forgedDiskBoard));
  assert.throws(() => renderBoardHtml(forgedDiskBoard, {
    takeoverRecord: rejectedRecord,
    takeoverExpectedDigest: rejectedRecord.recordDigest,
    takeoverExpectedCommit: rejectedRecord.coreCommit,
  }));

  // 4. board.mjs CLI --takeover-record 端到端（含生产钉摘要/提交号、等号写法、离线开关、禁用 --extra.hardSurfaceTakeover、输出碰撞、父目录软链、-- 后零回显）
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'beiming-board-takeover-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const recFile = path.join(dir, 'takeover.json');
  fs.writeFileSync(recFile, `${JSON.stringify(approvedRecord, null, 2)}\n`, 'utf8');
  const boardCli = fileURLToPath(new URL('./board.mjs', import.meta.url));
  const runBoard = (args) => spawnSync(process.execPath, [boardCli, 'build', ...args], { encoding: 'utf8', timeout: 30_000 });

  const outOk = path.join(dir, 'out-ok');
  const rOk = runBoard([
    '--as-of', '2028-02-01', '--out-dir', outOk, '--takeover-record', recFile,
    `--takeover-expected-digest=${approvedRecord.recordDigest}`,
    '--takeover-expected-commit', approvedRecord.coreCommit,
  ]);
  assert.equal(rOk.status, 0, rOk.stderr);
  const writtenBoardRaw = fs.readFileSync(path.join(outOk, 'board.json'), 'utf8');
  const writtenHistoryRaw = fs.readFileSync(path.join(outOk, 'history.json'), 'utf8');
  const writtenHtmlRaw = fs.readFileSync(path.join(outOk, 'index.html'), 'utf8');
  const writtenBoard = JSON.parse(writtenBoardRaw);
  assert.deepEqual(writtenBoard.hardSurfaceTakeover, summaryDay0);
  assert.match(writtenHtmlRaw, /已过门（默认走 core）/);
  for (const token of forbiddenTokens) {
    assert.equal(writtenBoardRaw.includes(token), false, `board.json 不得泄露 ${token}`);
    assert.equal(writtenHistoryRaw.includes(token), false, `history.json 不得泄露 ${token}`);
    assert.equal(writtenHtmlRaw.includes(token), false, `index.html 不得泄露 ${token}`);
  }

  // CLI --extra 不再接受 hardSurfaceTakeover（彻底杜绝绕过记录与双钉值）
  const extraFile = path.join(dir, 'extra-forged.json');
  fs.writeFileSync(extraFile, `${JSON.stringify({ hardSurfaceTakeover: forgedFromRejected })}\n`, 'utf8');
  const rExtra = runBoard(['--as-of', '2028-02-01', '--out-dir', path.join(dir, 'out-extra'), '--extra', extraFile]);
  assert.equal(rExtra.status, 2);

  // 缺摘要且未开离线开关必拒收
  const rNoPin = runBoard(['--as-of', '2028-02-01', '--out-dir', path.join(dir, 'out-nopin'), '--takeover-record', recFile]);
  assert.equal(rNoPin.status, 2);

  // 显式离线开关可通过
  const outOffline = path.join(dir, 'out-offline');
  const rOffline = runBoard(['--as-of', '2028-02-01', '--out-dir', outOffline, '--takeover-record', recFile, '--takeover-allow-untrusted-offline']);
  assert.equal(rOffline.status, 0, rOffline.stderr);

  // 单独传 --takeover-expected-digest 无 --takeover-record 必拒收
  const rOrphan = runBoard(['--as-of', '2028-02-01', '--out-dir', path.join(dir, 'out-orphan'), '--takeover-expected-digest', approvedRecord.recordDigest]);
  assert.equal(rOrphan.status, 2);

  // 末级软链接管记录必拒收
  const symRec = path.join(dir, 'sym-takeover.json');
  fs.symlinkSync(recFile, symRec);
  const rSym = runBoard(['--as-of', '2028-02-01', '--out-dir', path.join(dir, 'out-sym'), '--takeover-record', symRec, '--takeover-allow-untrusted-offline']);
  assert.equal(rSym.status, 2);

  // 父目录软链指向私有目录（exams-hidden）必拒收
  const privDir = path.join(dir, 'exams-hidden');
  fs.mkdirSync(privDir, { recursive: true });
  const privRec = path.join(privDir, 'takeover.json');
  fs.writeFileSync(privRec, `${JSON.stringify(approvedRecord, null, 2)}\n`, 'utf8');
  const linkDir = path.join(dir, 'public-alias');
  fs.symlinkSync(privDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
  const rParentSym = runBoard([
    '--as-of', '2028-02-01', '--out-dir', path.join(dir, 'out-parent-sym'),
    '--takeover-record', path.join(linkDir, 'takeover.json'), '--takeover-allow-untrusted-offline',
  ]);
  assert.equal(rParentSym.status, 2);

  // --takeover-record 指向输出目录下的 board.json 时，碰撞拒写并逐字节保留原始记录
  const collisionDir = path.join(dir, 'collision-out');
  fs.mkdirSync(collisionDir, { recursive: true });
  const collisionRec = path.join(collisionDir, 'board.json');
  const originalRecBytes = `${JSON.stringify(approvedRecord, null, 2)}\n`;
  fs.writeFileSync(collisionRec, originalRecBytes, 'utf8');
  const rCollision = runBoard([
    '--as-of', '2028-02-01', '--out-dir', collisionDir, '--takeover-record', collisionRec,
    '--takeover-expected-digest', approvedRecord.recordDigest, '--takeover-expected-commit', approvedRecord.coreCommit,
  ]);
  assert.equal(rCollision.status, 2);
  assert.equal(fs.readFileSync(collisionRec, 'utf8'), originalRecBytes);

  // 误把钉值放在 -- 之后（等号与分隔值两种写法），错误日志与 --json 信封均不得回显摘要或提交号
  for (const extraArgs of [
    ['--', `--takeover-expected-digest=${approvedRecord.recordDigest}`, `--takeover-expected-commit=${approvedRecord.coreCommit}`],
    ['--', '--takeover-expected-digest', approvedRecord.recordDigest, '--takeover-expected-commit', approvedRecord.coreCommit],
  ]) {
    const rAfterDash = runBoard(['--as-of', '2028-02-01', '--out-dir', path.join(dir, 'out-dash'), '--json', ...extraArgs]);
    assert.equal(rAfterDash.status, 2);
    const combined = `${rAfterDash.stdout}\n${rAfterDash.stderr}`;
    assert.equal(combined.includes(approvedRecord.recordDigest), false);
    assert.equal(combined.includes(approvedRecord.recordDigest.slice(7)), false);
    assert.equal(combined.includes(approvedRecord.coreCommit), false);
  }

  // 空 --takeover-record="" 必拒收且绝不移除已有看板的接管面板
  for (const emptyArgs of [['--takeover-record='], ['--takeover-record', '']]) {
    const rEmpty = runBoard(['--as-of', '2028-02-01', '--out-dir', outOk, ...emptyArgs]);
    assert.equal(rEmpty.status, 2);
    assert.equal(fs.readFileSync(path.join(outOk, 'board.json'), 'utf8'), writtenBoardRaw);
  }

  // history.json.lock 软链指向接管记录时取锁前拒收并保留原始记录
  const lockSymDir = path.join(dir, 'lock-sym-out');
  fs.mkdirSync(lockSymDir, { recursive: true });
  fs.symlinkSync(recFile, path.join(lockSymDir, 'history.json.lock'));
  const rLockSym = runBoard([
    '--as-of', '2028-02-01', '--out-dir', lockSymDir, '--takeover-record', recFile,
    '--takeover-expected-digest', approvedRecord.recordDigest, '--takeover-expected-commit', approvedRecord.coreCommit,
  ]);
  assert.equal(rLockSym.status, 2);
  assert.equal(fs.readFileSync(recFile, 'utf8'), originalRecBytes);

  // 双向自检：四道门（含 blind）任一门读数全过却手改 passed=false，连同 approved/routing 一起修改也必拒收
  const blindFlipBoard = JSON.parse(JSON.stringify(board));
  blindFlipBoard.hardSurfaceTakeover.gates.blind.passed = false;
  blindFlipBoard.hardSurfaceTakeover.approved = false;
  blindFlipBoard.hardSurfaceTakeover.routing = {
    defaultSource: 'blender',
    takeoverActive: false,
    parallelComparisonActive: false,
    comparisonDaysRemaining: 0,
    legacyRole: 'primary',
  };
  assert.throws(() => renderBoardHtml(blindFlipBoard, {
    takeoverRecord: approvedRecord,
    takeoverExpectedDigest: approvedRecord.recordDigest,
    takeoverExpectedCommit: approvedRecord.coreCommit,
  }), /矛盾/);
});

// 负责人免除：作废那次的读数是负校准 2 组只认出 1 组，其余照抄通过证据。
const waiver = Object.freeze({ decidedBy: '负责人', decidedAt: '2024-01-02T00:00:00Z', quote: '不盲测了， 看不出也是好事。', voidReason: '负校准 2 组只认出 1 组，按预登记规则作废' });
function waivedFixture(patch = {}) {
  const input = fixture();
  Object.assign(input.blind, { negativeCalibrationCaught: 1, waiver: { ...waiver } }, patch);
  return input;
}
function reissue(record) {
  record.evidenceDigests.blind = independentDigest(record.evidence.blind);
  delete record.recordDigest; record.recordDigest = independentDigest(record);
  return record;
}

test('负责人免除作废的盲选：记录与命令行摘要写免除不写通过，签发与复验一致，其余三门照旧须过', () => {
  const input = waivedFixture(), record = evaluateTakeoverGate(input);
  assert.equal(record.approved, true);
  assert.deepEqual(record.gates.blind, { passed: false, reasons: ['负校准漏抓'], waived: true });
  assert.deepEqual(verifyBlindGate(input.blind, pinned(prereg)), record.gates.blind);
  assert.deepEqual(verifyTakeoverRecord(roundTrip(record), releasePins(record)), record);
  const row = renderTakeoverMarkdown(record).split('\n').find(line => line.startsWith('| 盲选 '));
  assert.match(row, /^\| 盲选 \| 免除（负责人决定） \|/);
  for (const text of [waiver.quote, waiver.voidReason, waiver.decidedAt, '有效 30 对', '辨认 19', '拒绝线 20', '负校准认出 1/2', '动态片段 3 段']) {
    assert.ok(row.includes(text), text);
  }
  assert.doesNotMatch(row, /通过/);
  const odd = renderTakeoverMarkdown(evaluateTakeoverGate(waivedFixture({ waiver: { ...waiver, quote: '看不出|也好\n真的' } })));
  assert.ok(odd.split('\n').find(line => line.startsWith('| 盲选 ')).includes('原话「看不出\\|也好 真的」'));
  assert.equal(resolveHardSurfaceRenderer({ record, ...releasePins(record), asOf: decidedAt }).defaultSource, 'core');
  for (const change of [f => { f.speed = speedEvidence(2.97, 6); }, f => { f.packParity.scenes[0].mismatchCount = 1; },
    f => { f.hiddenLevel5.scenes[0].renderNegativeCaught = false; }]) {
    const failing = waivedFixture(); change(failing);
    const refused = evaluateTakeoverGate(failing);
    assert.equal(refused.approved, false);
    assert.equal(refused.gates.blind.waived, true);
  }
});

test('免除逐项必填、只认负责人，时间须在首次看片与签发之间，推翻不了没过或已通过的盲选', () => {
  for (const key of Object.keys(waiver)) {
    const partial = { ...waiver }; delete partial[key];
    assert.throws(() => evaluateTakeoverGate(waivedFixture({ waiver: partial })), new RegExp(key));
  }
  for (const key of ['firstViewedAt', 'preregDigest', 'preregCommit', 'correctCount', 'negativeCalibrationCaught', 'dynamicClipsPassed']) {
    const input = waivedFixture(); delete input.blind[key];
    assert.throws(() => evaluateTakeoverGate(input), new RegExp(key));
  }
  for (const bad of [null, [], 'waived', { ...waiver, extra: true }, { ...waiver, decidedBy: '代理' }, { ...waiver, quote: ' 。' },
    { ...waiver, voidReason: '' }, { ...waiver, quote: 1 }, { ...waiver, decidedAt: '2024-01-02' }]) {
    assert.throws(() => evaluateTakeoverGate(waivedFixture({ waiver: bad })));
  }
  const at = time => evaluateTakeoverGate(waivedFixture({ waiver: { ...waiver, decidedAt: time } }));
  assert.equal(at(fixture().blind.firstViewedAt).approved, true);
  assert.equal(at(decidedAt).approved, true);
  assert.throws(() => at('2024-01-01T01:00:00Z'), /早于首次看片/);
  assert.throws(() => at('2028-02-01T12:00:00.000000002Z'), /晚于签发/);
  for (const patch of [{ negativeCalibrationCaught: 2 }, { correctCount: 20 }, { dynamicClipsPassed: false }, { firstViewedAt: '2024-01-01T00:59:59Z' }]) {
    assert.throws(() => evaluateTakeoverGate(waivedFixture(patch)), /仅因负校准漏抓/);
  }
  for (const patch of [{ effectiveSampleSize: 29 }, { negativeCalibrationTotal: 1, negativeCalibrationCaught: 0 }, { dynamicClipsCount: 2 }]) {
    const plan = { ...prereg };
    for (const key of Object.keys(plan)) if (Object.hasOwn(patch, key)) plan[key] = patch[key];
    const raw = { ...waivedFixture().blind, ...patch, preregDigest: independentDigest(plan) };
    assert.throws(() => verifyBlindGate(raw, pinned(plan)), /仅因负校准漏抓/);
  }
  for (const claim of [{ pass: true }, { verdict: 'pass' }]) assert.throws(() => evaluateTakeoverGate(waivedFixture(claim)), /矛盾/);
});

test('改动免除记录：自洽重算也翻不掉免除标记与读数，只改原话或原因则对不上发布方固定的摘要', () => {
  const record = evaluateTakeoverGate(waivedFixture()), pins = releasePins(record);
  for (const edit of [r => { delete r.evidence.blind.waiver; }, r => { delete r.gates.blind.waived; }, r => { r.gates.blind.waived = false; },
    r => { r.gates.blind.passed = true; }, r => { r.evidence.blind.negativeCalibrationCaught = 2; }, r => { r.evidence.blind.waiver.decidedBy = '代理'; },
    r => { r.evidence.blind.waiver.decidedAt = '2028-02-02T00:00:00Z'; }, r => { r.approved = false; }]) {
    const copy = roundTrip(record); edit(copy);
    assert.throws(() => verifyTakeoverRecord(copy));
    assert.throws(() => verifyTakeoverRecord(reissue(copy)));
  }
  for (const edit of [r => { r.evidence.blind.waiver.quote = '看得出来'; }, r => { r.evidence.blind.waiver.voidReason = '另有原因'; }]) {
    const copy = roundTrip(record); edit(copy);
    assert.throws(() => verifyTakeoverRecord(copy), /重算/);
    assert.equal(verifyTakeoverRecord(reissue(copy)).approved, true);
    assert.throws(() => verifyTakeoverRecord(copy, pins), /外部可信摘要/);
    assert.throws(() => resolveHardSurfaceRenderer({ record: copy, ...pins, asOf: decidedAt }), /外部可信摘要/);
  }
});

test('免除记录投影到公开摘要与看板：写免除、不带原话，删掉或伪造免除标记都拒收', () => {
  const record = evaluateTakeoverGate(waivedFixture());
  const trusted = { takeoverRecord: record, takeoverExpectedDigest: record.recordDigest, takeoverExpectedCommit: record.coreCommit };
  const summary = toPublicTakeoverSummary(record, { asOf: '2028-02-01', ...releasePins(record) });
  assert.equal(summary.approved, true);
  assert.deepEqual([summary.gates.blind.passed, summary.gates.blind.waived], [false, true]);
  assert.ok(!JSON.stringify(summary).includes(waiver.quote));
  const board = buildBoard({ asOf: '2028-02-01', hardSurfaceTakeover: summary });
  const html = renderBoardHtml(board);
  assert.match(html, /免除（负责人决定）/);
  assert.match(html, /已过门（默认走 core）/);
  const reloaded = JSON.parse(JSON.stringify(board));
  assert.equal(renderBoardHtml(reloaded, trusted), html);
  for (const [mutate, reason] of [
    [s => { delete s.gates.blind.waived; }, /approved 与四道门结果矛盾/],
    [s => { s.gates.blind.waived = 'true'; }, /waived 只能写 true/],
    [s => { s.gates.blind.waived = false; }, /waived 只能写 true/],
    [s => { s.gates.blind.negativeCalibrationCaught = 2; s.gates.blind.passed = true; }, /仅因负校准漏抓/],
    [s => { s.gates.blind.correctCount = 20; }, /仅因负校准漏抓/],
  ]) {
    const forged = structuredClone(reloaded); mutate(forged.hardSurfaceTakeover);
    assert.throws(() => renderBoardHtml(forged, trusted), reason);
  }
  // 没免除的作废记录配上写着免除、已批准的落盘看板：照可信记录重算对不上
  const voidedInput = fixture(); voidedInput.blind.negativeCalibrationCaught = 1;
  const voided = evaluateTakeoverGate(voidedInput);
  assert.equal(voided.approved, false);
  assert.throws(() => renderBoardHtml(structuredClone(reloaded),
    { takeoverRecord: voided, takeoverExpectedDigest: voided.recordDigest, takeoverExpectedCommit: voided.coreCommit }), /不一致/);
});

test('CLI 从 Git 读预登记签发免除记录：退出 0 且复验与发布方钉值都过；已通过的盲选不收免除', t => {
  const { write, input, plan, verify, commit } = preregRepo(t);
  const ref = commit + ':prereg.json', bound = { ...input.blind, ...plan, preregDigest: independentDigest(plan) };
  write('blind', { ...bound, negativeCalibrationCaught: 1, waiver });
  const run = verify(ref);
  assert.equal(run.status, 0, run.stderr);
  const record = JSON.parse(run.stdout).data;
  assert.deepEqual(record.gates.blind, { passed: false, reasons: ['负校准漏抓'], waived: true });
  assert.equal(verifyTakeoverRecord(record, releasePins(record)).approved, true);
  write('blind', { ...bound, waiver });
  const refused = verify(ref);
  assert.equal(refused.status, 4);
  assert.match(refused.stderr, /仅因负校准漏抓/);
});

const PUBLISHED_HARD_SURFACE_DIR = path.join(import.meta.dirname, 'takeover', 'hard-surface');
const PUBLISHED_RECORD_DIGEST = 'sha256:3219c96eb9e9820bad2f06c9f924bd0e929ee9cb7461d27b9442fc3b2b23bf13';
const PUBLISHED_CORE_COMMIT = '073e37817deb81aabbb9389944b3c53896bab2fa';

test('仓内落盘的硬表面接管记录、公开摘要、看板与路由通过全量复验且零泄露', () => {
  const recordFile = path.join(PUBLISHED_HARD_SURFACE_DIR, 'record.json');
  const summaryFile = path.join(PUBLISHED_HARD_SURFACE_DIR, 'summary.json');
  const preregFile = path.join(PUBLISHED_HARD_SURFACE_DIR, 'blind-prereg.json');
  const readmeFile = path.join(PUBLISHED_HARD_SURFACE_DIR, 'README.md');

  const rawRecord = fs.readFileSync(recordFile, 'utf8');
  const rawSummary = fs.readFileSync(summaryFile, 'utf8');
  const rawReadme = fs.readFileSync(readmeFile, 'utf8');
  assert.equal(hasDuplicateJsonKeys(rawRecord), false);
  assert.equal(hasDuplicateJsonKeys(rawSummary), false);
  assert.deepEqual(benchIndex.scanQuestionLeaks(rawRecord), []);
  assert.deepEqual(benchIndex.scanQuestionLeaks(rawSummary), []);
  assert.deepEqual(benchIndex.scanQuestionLeaks(rawReadme), []);

  const record = JSON.parse(rawRecord);
  const summary = JSON.parse(rawSummary);
  const preregOnDisk = JSON.parse(fs.readFileSync(preregFile, 'utf8'));
  const pins = { expectedDigest: PUBLISHED_RECORD_DIGEST, expectedCommit: PUBLISHED_CORE_COMMIT };
  const verified = verifyTakeoverRecord(record, pins);
  assert.equal(verified.approved, true);
  assert.equal(verified.gates.blind.passed, false);
  assert.equal(verified.gates.blind.waived, true);
  assert.equal(verified.gates.speed.passed, true);
  assert.equal(verified.gates.packParity.passed, true);
  assert.equal(verified.gates.hiddenLevel5.passed, true);

  for (const [key, value] of Object.entries(preregOnDisk)) {
    assert.equal(verified.blindPrereg[key], value, key);
  }
  assert.equal(verified.expectedPreregDigest, 'sha256:52fc9b1459b9abc0ee5e2afccb372a473404ca66f5e8c4c32b8747ef9851e269');

  const active = resolveHardSurfaceRenderer({ record, ...pins, asOf: verified.decidedAt });
  assert.deepEqual(active, {
    defaultSource: 'core',
    takeoverActive: true,
    parallelComparisonActive: true,
    comparisonDaysRemaining: 28,
    legacyRole: 'parallel-comparison',
    effectiveSource: 'core',
  });
  const afterWindow = resolveHardSurfaceRenderer({ record, ...pins, asOf: '2027-01-05T08:11:05.678Z' });
  assert.deepEqual(afterWindow, {
    defaultSource: 'core',
    takeoverActive: true,
    parallelComparisonActive: false,
    comparisonDaysRemaining: 0,
    legacyRole: 'oracle-only',
    effectiveSource: 'core',
  });
  assert.equal(
    resolveHardSurfaceRenderer({ record, ...pins, asOf: '2027-01-05T08:11:05.678Z', explicitSource: 'blender' }).legacyOracleOverride,
    true,
  );

  const projected = toPublicTakeoverSummary(record, { asOf: verified.decidedAt, ...pins });
  assert.deepEqual(summary, projected);
  assert.ok(!rawSummary.includes(verified.evidence.blind.waiver.quote));

  const board = buildBoard({ asOf: '2026-12-08', hardSurfaceTakeover: projected });
  const html = renderBoardHtml(JSON.parse(JSON.stringify(board)), {
    takeoverRecord: record,
    takeoverExpectedDigest: PUBLISHED_RECORD_DIGEST,
    takeoverExpectedCommit: PUBLISHED_CORE_COMMIT,
  });
  assert.match(html, /已过门（默认走 core）/);
  assert.match(html, /免除（负责人决定）/);
  assert.ok(rawReadme.includes(renderTakeoverMarkdown(verified).trimEnd()));
  assert.ok(rawReadme.includes(PUBLISHED_RECORD_DIGEST));
  assert.ok(rawReadme.includes(PUBLISHED_CORE_COMMIT));

  const cliRun = spawnSync(process.execPath, [
    path.join(import.meta.dirname, 'takeover.mjs'), 'resolve',
    '--record', recordFile,
    '--expected-digest', PUBLISHED_RECORD_DIGEST,
    '--expected-commit', PUBLISHED_CORE_COMMIT,
    '--as-of', verified.decidedAt,
    '--json',
  ], { encoding: 'utf8' });
  assert.equal(cliRun.status, 0, cliRun.stderr);
  assert.deepEqual(JSON.parse(cliRun.stdout).data, active);
});
