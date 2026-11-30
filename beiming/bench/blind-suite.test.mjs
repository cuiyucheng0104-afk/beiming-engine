import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {
  BLIND_DECISION_LINE_FORMAT,
  BLIND_SUITE_BALLOT_FORMAT,
  BLIND_SUITE_KEY_FORMAT,
  BLIND_SUITE_PUBLIC_FORMAT,
  BLIND_SUITE_REPORT_FORMAT,
  MIN_BLIND_CLIP_PAIRS,
  MIN_BLIND_STILL_PAIRS,
  REQUIRED_CLIP_DURATION_SEC,
  computeBinomialPower,
  computeRequiredSampleSize,
  createBlindSuite,
  exactBinomialTest,
  recordBlindSuiteBallot,
  registerDecisionLine,
  renderBlindSuiteHtml,
  unblindBlindSuite,
  verifyDecisionLineFile,
} from './index.mjs';

function withTmpDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-blind-suite-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function makePairs({ stills = MIN_BLIND_STILL_PAIRS, clips = MIN_BLIND_CLIP_PAIRS } = {}) {
  const pairs = [];
  for (let i = 1; i <= stills; i += 1) {
    const tag = String(i).padStart(2, '0');
    pairs.push({
      id: `shot-still-${tag}`,
      kind: 'still',
      reference: {
        source: 'studio-baseline',
        label: `Baseline Still ${tag}`,
        mediaUrl: `blind/item-s-${tag}-x.png`,
      },
      candidate: {
        source: 'new-renderer',
        label: `Candidate Still ${tag}`,
        mediaUrl: `blind/item-s-${tag}-y.png`,
      },
    });
  }
  for (let i = 1; i <= clips; i += 1) {
    const tag = String(i).padStart(2, '0');
    pairs.push({
      id: `shot-clip-${tag}`,
      kind: 'clip',
      durationSec: REQUIRED_CLIP_DURATION_SEC,
      reference: {
        source: 'studio-baseline',
        label: `Baseline Clip ${tag}`,
        mediaUrl: `blind/item-c-${tag}-x.mp4`,
      },
      candidate: {
        source: 'new-renderer',
        label: `Candidate Clip ${tag}`,
        mediaUrl: `blind/item-c-${tag}-y.mp4`,
      },
    });
  }
  return pairs;
}

function assertNoExternalLinks(html) {
  assert.ok(!/(?:https?:|file:|javascript:|data:)/i.test(html), '离线 HTML 不得出现外链或外部协议');
  assert.ok(!/(?:src|href)=["']\/\//i.test(html), '离线 HTML 不得出现协议相对外链');
}

const isBadArg = (err) => err && err.code === 'usage.bad-argument';

test('组套件门槛：静帧不足 30 组或 10 秒片段不足 3 段时明确报错，非 10 秒片段也拒绝', () => {
  withTmpDir((dir) => {
    const dlPath = join(dir, 'decision-line.json');
    const reg29 = registerDecisionLine(dlPath, {
      alpha: 0.05,
      testMethod: 'exact-binomial',
      sampleSize: 33,
      type1Error: 0.05,
      type2Error: 0.1,
      committedAt: '2026-11-30T08:00:00Z',
    });

    // 静帧只有 29 组 + 3 段片段（总数 32，静帧不足 30）
    assert.throws(() => createBlindSuite({
      suiteId: 'suite-short-stills',
      pairs: makePairs({ stills: 29, clips: 3 }),
      seed: 'seed-1',
      decisionLine: reg29,
      decisionLinePath: dlPath,
      createdAt: '2026-11-30T08:30:00Z',
    }), /静帧数量不足/);

    // 静帧 31 组 + 片段只有 2 段（总数 33，片段不足 3）
    assert.throws(() => createBlindSuite({
      suiteId: 'suite-short-clips',
      pairs: makePairs({ stills: 31, clips: 2 }),
      seed: 'seed-1',
      decisionLine: reg29,
      decisionLinePath: dlPath,
      createdAt: '2026-11-30T08:30:00Z',
    }), /片段数量不足/);

    // 片段时长不是 10 秒时报错
    const badClipPairs = makePairs({ stills: 30, clips: 3 });
    badClipPairs[30].durationSec = 5;
    assert.throws(() => createBlindSuite({
      suiteId: 'suite-bad-clip-sec',
      pairs: badClipPairs,
      seed: 'seed-1',
      decisionLine: reg29,
      decisionLinePath: dlPath,
      createdAt: '2026-11-30T08:30:00Z',
    }), /10 秒/);

    // 省略 seed 报错
    assert.throws(() => createBlindSuite({
      suiteId: 'suite-no-seed',
      pairs: makePairs({ stills: 30, clips: 3 }),
      decisionLine: reg29,
      decisionLinePath: dlPath,
      createdAt: '2026-11-30T08:30:00Z',
    }), isBadArg);
  });
});

test('左右随机可复现与零来源泄露：同种子完全一致、换种子打乱，公开清单及页面绝不泄露来源', () => {
  withTmpDir((dir) => {
    const dlPath = join(dir, 'decision-line.json');
    const reg = registerDecisionLine(dlPath, {
      alpha: 0.05,
      testMethod: 'exact-binomial',
      sampleSize: 33,
      type1Error: 0.05,
      type2Error: 0.1,
      committedAt: '2026-11-30T08:00:00Z',
      note: '盲选套件常规验收',
    });

    const pairs = makePairs({ stills: 30, clips: 3 });
    const s1 = createBlindSuite({
      suiteId: 'suite-repro-01',
      pairs,
      seed: 'alpha-seed-42',
      decisionLine: reg,
      decisionLinePath: dlPath,
      createdAt: '2026-11-30T08:15:00Z',
    });
    const s1Repeat = createBlindSuite({
      suiteId: 'suite-repro-01',
      pairs,
      seed: 'alpha-seed-42',
      decisionLine: reg,
      decisionLinePath: dlPath,
      createdAt: '2026-11-30T08:15:00Z',
    });
    const s2 = createBlindSuite({
      suiteId: 'suite-repro-01',
      pairs,
      seed: 'beta-seed-99',
      decisionLine: reg,
      decisionLinePath: dlPath,
      createdAt: '2026-11-30T08:15:00Z',
    });

    assert.equal(s1.publicSuite.format, BLIND_SUITE_PUBLIC_FORMAT);
    assert.equal(s1.answerKey.format, BLIND_SUITE_KEY_FORMAT);
    assert.equal(s1.publicSuite.counts.total, 33);
    assert.equal(s1.publicSuite.counts.stills, 30);
    assert.equal(s1.publicSuite.counts.clips, 3);

    const sides1 = s1.answerKey.pairs.map((p) => p.leftRole);
    const sidesRepeat = s1Repeat.answerKey.pairs.map((p) => p.leftRole);
    const sides2 = s2.answerKey.pairs.map((p) => p.leftRole);

    assert.deepEqual(sides1, sidesRepeat, '同一随机种子必须产生完全相同的左右排布');
    assert.deepEqual(s1.publicSuite, s1Repeat.publicSuite);
    assert.ok(sides1.includes('reference') && sides1.includes('candidate'), '33 组左右位置应有混合分布');
    assert.notDeepEqual(sides1, sides2, '不同种子应打乱左右排布');

    const publicJson = JSON.stringify(s1.publicSuite);
    const html = renderBlindSuiteHtml(s1.publicSuite);
    assertNoExternalLinks(html);

    for (const forbidden of [
      'reference',
      'candidate',
      'studio-baseline',
      'new-renderer',
      'Baseline Still',
      'Candidate Clip',
      'shot-still-01',
      'shot-clip-01',
      'leftRole',
      'rightRole',
      'leftSource',
      'rightSource',
      'answerKey',
      'alpha-seed-42',
      'beiming',
      '北冥',
      'cycles',
      'blender',
    ]) {
      assert.ok(!publicJson.toLowerCase().includes(forbidden.toLowerCase()), `publicSuite 泄露敏感词: ${forbidden}`);
      assert.ok(!html.toLowerCase().includes(forbidden.toLowerCase()), `HTML 页面泄露敏感词: ${forbidden}`);
    }

    assert.match(html, /pair-01-L/);
    assert.match(html, /pair-33-R/);
    assert.match(html, /10 秒片段/);

    // 媒体路径若夹带 reference / candidate / 来源词（含 URL 编码或全角混淆），必须被拦截
    for (const badUrl of [
      'blind/reference-01.png',
      'blind/candidate-01.png',
      'blind/studio-baseline-01.png',
      'blind/%72%65%66%65%72%65%6e%63%65-01.png',
      'blind/ｒｅｆｅｒｅｎｃｅ-01.png',
    ]) {
      const leakPairs = makePairs({ stills: 30, clips: 3 });
      leakPairs[0].reference.mediaUrl = badUrl;
      assert.throws(() => createBlindSuite({
        suiteId: 'suite-leak-test',
        pairs: leakPairs,
        seed: 's',
        decisionLine: reg,
        decisionLinePath: dlPath,
        createdAt: '2026-11-30T08:15:00Z',
      }), isBadArg, `未拦截泄露路径: ${badUrl}`);
    }

    // 离线页面内联脚本导出选票 JSON，且含必需摘要字段
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch);
    assert.ok(!/Date\.now|performance\.now|new Date/.test(scriptMatch[1]), '内联脚本不得含墙钟调用');
    const handlers = {};
    const outBox = { textContent: '{}' };
    const radios = s1.publicSuite.pairs.map((p) => ({
      getAttribute: (k) => (k === 'data-pair-id' ? p.pairId : null),
      value: 'left',
    }));
    const rootEl = {
      getAttribute: (k) => {
        if (k === 'data-suite-id') return s1.publicSuite.suiteId;
        if (k === 'data-suite-layout-digest') return s1.publicSuite.layoutDigest;
        if (k === 'data-suite-decision-commitment') return s1.publicSuite.decisionCommitment;
        if (k === 'data-suite-dl-sha256') return s1.publicSuite.decisionLine.sha256;
        return null;
      },
    };
    vm.runInNewContext(scriptMatch[1], {
      document: {
        addEventListener: (type, fn) => { handlers[type] = fn; },
        querySelector: (sel) => (sel === '[data-suite-id]' ? rootEl : null),
        querySelectorAll: () => radios,
        getElementById: (id) => {
          if (id === 'suite-voter') return { value: 'reviewer-1' };
          if (id === 'suite-submitted-at') return { value: '2026-11-30T09:00:00Z' };
          if (id === 'suite-ballot-json') return outBox;
          return null;
        },
      },
    });
    handlers.change();
    const exported = JSON.parse(outBox.textContent);
    assert.equal(exported.suiteId, 'suite-repro-01');
    assert.equal(exported.decisionLineSha256, reg.sha256);
    assert.equal(Object.keys(exported.votes).length, 33);
  });
});

test('判定线先登记与防篡改：缺失或第一张选票之后被改动一律拒绝揭盲与判定', () => {
  withTmpDir((dir) => {
    const dlPath = join(dir, 'decision-line.json');
    const ballotDir = join(dir, 'ballots');
    const reg = registerDecisionLine(dlPath, {
      alpha: 0.05,
      testMethod: 'exact-binomial',
      sampleSize: 33,
      type1Error: 0.05,
      type2Error: 0.1,
      committedAt: '2026-11-30T08:00:00Z',
    });
    assert.equal(reg.format, BLIND_DECISION_LINE_FORMAT);
    assert.match(reg.sha256, /^sha256:[0-9a-f]{64}$/);
    assert.doesNotThrow(() => verifyDecisionLineFile(dlPath, reg.sha256));

    const { publicSuite, answerKey } = createBlindSuite({
      suiteId: 'suite-tamper-01',
      pairs: makePairs({ stills: 30, clips: 3 }),
      seed: 'tamper-seed',
      decisionLine: reg,
      decisionLinePath: dlPath,
      createdAt: '2026-11-30T08:20:00Z',
    });

    const votes = Object.fromEntries(
      answerKey.pairs.map((kp) => [kp.pairId, kp.leftRole === 'reference' ? 'left' : 'right']),
    );

    // 落盘第一张选票
    const b1 = recordBlindSuiteBallot(ballotDir, publicSuite, {
      voter: 'voter-a',
      submittedAt: '2026-11-30T09:00:00Z',
      votes,
    }, { decisionLinePath: dlPath });
    assert.equal(b1.format, BLIND_SUITE_BALLOT_FORMAT);
    assert.equal(b1.decisionLineSha256, reg.sha256);
    assert.ok(existsSync(join(ballotDir, 'ballots.jsonl')));

    // 情况 (a)：未传判定线路径或判定线文件被删除 -> 拒绝揭盲与判定
    assert.throws(() => unblindBlindSuite({
      publicSuite,
      answerKey,
      ballots: ballotDir,
    }), (err) => err.code === 'blind.decision-line-missing');

    const missingPath = join(dir, 'not-exist.json');
    assert.throws(() => unblindBlindSuite({
      publicSuite,
      answerKey,
      ballots: ballotDir,
      decisionLinePath: missingPath,
    }), (err) => err.code === 'blind.decision-line-missing');

    // 情况 (b)：第一张选票之后修改判定线文件 -> 哈希对不上，拒绝写入新选票、拒绝揭盲与判定
    const originalRaw = readFileSync(dlPath, 'utf8');
    const tampered = JSON.parse(originalRaw);
    tampered.alpha = 0.01;
    writeFileSync(dlPath, `${JSON.stringify(tampered, null, 2)}\n`, 'utf8');

    assert.throws(() => recordBlindSuiteBallot(ballotDir, publicSuite, {
      voter: 'voter-b',
      submittedAt: '2026-11-30T09:05:00Z',
      votes,
    }, { decisionLinePath: dlPath }), (err) => err.code === 'blind.decision-line-tampered');

    assert.throws(() => unblindBlindSuite({
      publicSuite,
      answerKey,
      ballots: ballotDir,
      decisionLinePath: dlPath,
    }), (err) => err.code === 'blind.decision-line-tampered');

    // 即使删除判定线文件也拒绝揭盲
    rmSync(dlPath);
    assert.throws(() => unblindBlindSuite({
      publicSuite,
      answerKey,
      ballots: ballotDir,
      decisionLinePath: dlPath,
    }), (err) => err.code === 'blind.decision-line-missing');

    // 还原原文件字节后可正常揭盲
    writeFileSync(dlPath, originalRaw, 'utf8');
    const report = unblindBlindSuite({
      publicSuite,
      answerKey,
      ballots: ballotDir,
      decisionLinePath: dlPath,
    });
    assert.equal(report.format, BLIND_SUITE_REPORT_FORMAT);
    assert.equal(report.conclusion, 'distinguishable');
  });
});

test('精确二项检验：小样本解析值与大样本（2000 组）防组合数溢出', () => {
  // 10 组中 9 组选同一侧，双侧精确概率 = 2 * (10 + 1) / 1024 = 22 / 1024 = 0.021484375
  const small = exactBinomialTest({ successes: 9, trials: 10, p0: 0.5 });
  assert.ok(Math.abs(small.pValue - 22 / 1024) < 1e-12);

  // 对称点 1000 / 2000 -> pValue = 1
  const largeEven = exactBinomialTest({ successes: 1000, trials: 2000, p0: 0.5 });
  assert.equal(largeEven.pValue, 1);

  // 大样本偏离 1200 / 2000 -> 无 Infinity / NaN，且显著极小
  const largeSkew = exactBinomialTest({ successes: 1200, trials: 2000, p0: 0.5 });
  assert.ok(Number.isFinite(largeSkew.pValue) && largeSkew.pValue > 0 && largeSkew.pValue < 1e-15);

  const req = computeRequiredSampleSize({ alpha: 0.05, type2Error: 0.1, alternativeRate: 0.75 });
  assert.equal(req, 42);
  const p42 = computeBinomialPower({ sampleSize: 42, alpha: 0.05, alternativeRate: 0.75 });
  assert.ok(p42.actualType1Error <= 0.05);
  assert.ok(p42.actualType2Error <= 0.1);
});

test('三档结论全覆盖并检查完整统计数字：能分出、分不出、样本不够判不了', () => {
  withTmpDir((dir) => {
    // 用例 1：能分出（33 组：30 静帧 + 3 片段；28 组选参考、5 组选候选 -> p < 0.05）
    const dl1Path = join(dir, 'dl-distinguishable.json');
    const reg1 = registerDecisionLine(dl1Path, {
      alpha: 0.05,
      testMethod: 'exact-binomial',
      sampleSize: 33,
      type1Error: 0.05,
      type2Error: 0.1,
      committedAt: '2026-11-30T08:00:00Z',
    });
    const suite1 = createBlindSuite({
      suiteId: 'suite-tier-1',
      pairs: makePairs({ stills: 30, clips: 3 }),
      seed: 'tier-1-seed',
      decisionLine: reg1,
      decisionLinePath: dl1Path,
      createdAt: '2026-11-30T08:10:00Z',
    });
    const votes1 = Object.fromEntries(suite1.answerKey.pairs.map((kp, idx) => {
      const refSide = kp.leftRole === 'reference' ? 'left' : 'right';
      const candSide = refSide === 'left' ? 'right' : 'left';
      return [kp.pairId, idx < 28 ? refSide : candSide];
    }));
    const ballot1 = recordBlindSuiteBallot([], suite1.publicSuite, {
      voter: 'reviewer-1',
      submittedAt: '2026-11-30T09:00:00Z',
      votes: votes1,
    }, { decisionLinePath: dl1Path });
    const rep1 = unblindBlindSuite({
      publicSuite: suite1.publicSuite,
      answerKey: suite1.answerKey,
      ballot: ballot1,
      decisionLinePath: dl1Path,
    });
    assert.equal(rep1.conclusion, 'distinguishable');
    assert.equal(rep1.conclusionLabel, '能分出');
    assert.equal(rep1.statistics.testMethod, 'exact-binomial');
    assert.equal(rep1.statistics.totalObservations, 33);
    assert.equal(rep1.statistics.referenceWins, 28);
    assert.equal(rep1.statistics.candidateWins, 5);
    assert.equal(rep1.statistics.ties, 0);
    assert.equal(rep1.statistics.decidedCount, 33);
    assert.ok(rep1.statistics.pValue <= 0.05 && rep1.statistics.pValue < 1e-4);
    assert.equal(rep1.statistics.byKind.still.totalObservations, 30);
    assert.equal(rep1.statistics.byKind.clip.totalObservations, 3);

    // 用例 2：样本不够，判不了（33 组，要求 alpha=0.05, type2Error=0.10, alternativeRate=0.75 -> 需至少 42 组；实际 17 vs 16 不显著且检验效能不足）
    const votesInsufficient = Object.fromEntries(suite1.answerKey.pairs.map((kp, idx) => {
      const refSide = kp.leftRole === 'reference' ? 'left' : 'right';
      const candSide = refSide === 'left' ? 'right' : 'left';
      return [kp.pairId, idx < 17 ? refSide : candSide];
    }));
    const ballotInsufficient = recordBlindSuiteBallot([], suite1.publicSuite, {
      voter: 'reviewer-2',
      submittedAt: '2026-11-30T09:10:00Z',
      votes: votesInsufficient,
    }, { decisionLinePath: dl1Path });
    const repInsufficient = unblindBlindSuite({
      publicSuite: suite1.publicSuite,
      answerKey: suite1.answerKey,
      ballot: ballotInsufficient,
      decisionLinePath: dl1Path,
    });
    assert.equal(repInsufficient.conclusion, 'insufficient-sample');
    assert.equal(repInsufficient.conclusionLabel, '样本不够，判不了');
    assert.equal(repInsufficient.statistics.referenceWins, 17);
    assert.equal(repInsufficient.statistics.candidateWins, 16);
    assert.equal(repInsufficient.statistics.decidedCount, 33);
    assert.ok(repInsufficient.statistics.pValue > 0.05);
    assert.equal(repInsufficient.statistics.sampleSufficient, false);
    assert.equal(repInsufficient.statistics.requiredSampleSize, 42);
    assert.ok(repInsufficient.statistics.actualType2Error > 0.1);

    // 用例 3：分不出（45 组 >= 所需 42 组，alpha=0.05, type2Error=0.10；23 组选参考、22 组选候选 -> 不显著且第二类错误受控）
    const dl3Path = join(dir, 'dl-indistinguishable.json');
    const reg3 = registerDecisionLine(dl3Path, {
      alpha: 0.05,
      testMethod: 'exact-binomial',
      sampleSize: 45,
      type1Error: 0.05,
      type2Error: 0.1,
      committedAt: '2026-11-30T08:00:00Z',
    });
    const suite3 = createBlindSuite({
      suiteId: 'suite-tier-3',
      pairs: makePairs({ stills: 42, clips: 3 }),
      seed: 'tier-3-seed',
      decisionLine: reg3,
      decisionLinePath: dl3Path,
      createdAt: '2026-11-30T08:10:00Z',
    });
    const votes3 = Object.fromEntries(suite3.answerKey.pairs.map((kp, idx) => {
      const refSide = kp.leftRole === 'reference' ? 'left' : 'right';
      const candSide = refSide === 'left' ? 'right' : 'left';
      return [kp.pairId, idx < 23 ? refSide : candSide];
    }));
    const ballot3 = recordBlindSuiteBallot([], suite3.publicSuite, {
      voter: 'reviewer-3',
      submittedAt: '2026-11-30T09:20:00Z',
      votes: votes3,
    }, { decisionLinePath: dl3Path });
    const rep3 = unblindBlindSuite({
      publicSuite: suite3.publicSuite,
      answerKey: suite3.answerKey,
      ballot: ballot3,
      decisionLinePath: dl3Path,
    });
    assert.equal(rep3.conclusion, 'indistinguishable');
    assert.equal(rep3.conclusionLabel, '分不出');
    assert.equal(rep3.statistics.totalObservations, 45);
    assert.equal(rep3.statistics.stillPairs, 42);
    assert.equal(rep3.statistics.clipPairs, 3);
    assert.equal(rep3.statistics.referenceWins, 23);
    assert.equal(rep3.statistics.candidateWins, 22);
    assert.equal(rep3.statistics.ties, 0);
    assert.ok(rep3.statistics.pValue > 0.05);
    assert.equal(rep3.statistics.sampleSufficient, true);
    assert.ok(rep3.statistics.actualType1Error <= 0.05);
    assert.ok(rep3.statistics.actualType2Error <= 0.1);
    assert.ok(rep3.statistics.power >= 0.9);

    // 额外验证全投「分不出」（45 tie）同样判为分不出
    const votesAllTie = Object.fromEntries(suite3.answerKey.pairs.map((kp) => [kp.pairId, 'tie']));
    const ballotAllTie = recordBlindSuiteBallot([], suite3.publicSuite, {
      voter: 'reviewer-4',
      submittedAt: '2026-11-30T09:25:00Z',
      votes: votesAllTie,
    }, { decisionLinePath: dl3Path });
    const repAllTie = unblindBlindSuite({
      publicSuite: suite3.publicSuite,
      answerKey: suite3.answerKey,
      ballot: ballotAllTie,
      decisionLinePath: dl3Path,
    });
    assert.equal(repAllTie.conclusion, 'indistinguishable');
    assert.equal(repAllTie.conclusionLabel, '分不出');
    assert.equal(repAllTie.statistics.ties, 45);
    assert.equal(repAllTie.statistics.decidedCount, 0);
    assert.equal(repAllTie.statistics.pValue, 1);
  });
});
