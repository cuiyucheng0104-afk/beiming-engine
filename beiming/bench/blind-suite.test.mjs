import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  BLIND_TIE_POLICIES,
  MIN_BLIND_CLIP_PAIRS,
  MIN_BLIND_SEED_BITS,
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

const SEED_ALPHA = '0123456789abcdef0123456789abcdef';
const SEED_BETA = 'fedcba9876543210fedcba9876543210';
const SEED_GAMMA = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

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

function makeBoundBallot(publicSuite, { voter, submittedAt, votes }) {
  return {
    suiteId: publicSuite.suiteId,
    layoutDigest: publicSuite.layoutDigest,
    decisionCommitment: publicSuite.decisionCommitment,
    decisionLineSha256: publicSuite.decisionLine.sha256,
    voter,
    submittedAt,
    votes,
  };
}

function makeVotesByCount(answerKey, { refWins, candWins, ties }) {
  assert.equal(refWins + candWins + ties, answerKey.pairs.length);
  return Object.fromEntries(answerKey.pairs.map((kp, idx) => {
    const refSide = kp.leftRole === 'reference' ? 'left' : 'right';
    const candSide = refSide === 'left' ? 'right' : 'left';
    if (idx < refWins) return [kp.pairId, refSide];
    if (idx < refWins + candWins) return [kp.pairId, candSide];
    return [kp.pairId, 'tie'];
  }));
}

function assertNoExternalLinks(html) {
  assert.ok(!/(?:https?:|file:|javascript:|data:)/i.test(html), '离线 HTML 不得出现外链或外部协议');
  assert.ok(!/(?:src|href)=["']\/\//i.test(html), '离线 HTML 不得出现协议相对外链');
}

const isBadArg = (err) => err && err.code === 'usage.bad-argument';

test('组套件门槛与种子校验：静帧/片段/时长门槛、默认 128 位随机种子与短种子拦截', () => {
  assert.deepEqual(BLIND_TIE_POLICIES, ['exclude', 'split-conservative']);
  assert.equal(MIN_BLIND_SEED_BITS, 128);

  withTmpDir((dir) => {
    const dlPath = join(dir, 'decision-line.json');
    const reg = registerDecisionLine(dlPath, {
      alpha: 0.05,
      testMethod: 'exact-binomial',
      sampleSize: 33,
      type1Error: 0.05,
      type2Error: 0.1,
      tiePolicy: 'exclude',
      committedAt: '2026-11-30T08:00:00Z',
    });

    // 静帧只有 29 组 + 3 段片段（静帧不足 30）
    assert.throws(() => createBlindSuite({
      suiteId: 'suite-short-stills',
      pairs: makePairs({ stills: 29, clips: 3 }),
      seed: SEED_ALPHA,
      decisionLinePath: dlPath,
      decisionLineSha256: reg.sha256,
      createdAt: '2026-11-30T08:30:00Z',
    }), /静帧数量不足/);

    // 静帧 31 组 + 片段只有 2 段（片段不足 3）
    assert.throws(() => createBlindSuite({
      suiteId: 'suite-short-clips',
      pairs: makePairs({ stills: 31, clips: 2 }),
      seed: SEED_ALPHA,
      decisionLinePath: dlPath,
      decisionLineSha256: reg.sha256,
      createdAt: '2026-11-30T08:30:00Z',
    }), /片段数量不足/);

    // 片段时长不是 10 秒时报错
    const badClipPairs = makePairs({ stills: 30, clips: 3 });
    badClipPairs[30].durationSec = 5;
    assert.throws(() => createBlindSuite({
      suiteId: 'suite-bad-clip-sec',
      pairs: badClipPairs,
      seed: SEED_ALPHA,
      decisionLinePath: dlPath,
      decisionLineSha256: reg.sha256,
      createdAt: '2026-11-30T08:30:00Z',
    }), /10 秒/);

    // 默认省略 seed：由 node:crypto 生成 >= 128 位随机种子，仅存进 answerKey，不出现在 publicSuite
    const auto1 = createBlindSuite({
      suiteId: 'suite-auto-seed',
      pairs: makePairs({ stills: 30, clips: 3 }),
      decisionLinePath: dlPath,
      decisionLineSha256: reg.sha256,
      createdAt: '2026-11-30T08:30:00Z',
    });
    const auto2 = createBlindSuite({
      suiteId: 'suite-auto-seed',
      pairs: makePairs({ stills: 30, clips: 3 }),
      decisionLinePath: dlPath,
      decisionLineSha256: reg.sha256,
      createdAt: '2026-11-30T08:30:00Z',
    });
    assert.match(auto1.answerKey.seed, /^[0-9a-f]{32,}$/);
    assert.match(auto2.answerKey.seed, /^[0-9a-f]{32,}$/);
    assert.notEqual(auto1.answerKey.seed, auto2.answerKey.seed);
    assert.ok(!JSON.stringify(auto1.publicSuite).includes(auto1.answerKey.seed));
    assert.equal('seed' in auto1.publicSuite, false);

    // 显式传入短种子、数字种子、64 位十六进制种子、124 位十六进制种子、15 字节串一律报错
    for (const badSeed of [
      'seed-1',
      'alpha-seed-42',
      12345,
      null,
      '0123456789abcdef',
      'a'.repeat(31),
      'x'.repeat(15),
      '   0123456789abcdef   ',
    ]) {
      assert.throws(() => createBlindSuite({
        suiteId: 'suite-weak-seed',
        pairs: makePairs({ stills: 30, clips: 3 }),
        seed: badSeed,
        decisionLinePath: dlPath,
        decisionLineSha256: reg.sha256,
        createdAt: '2026-11-30T08:30:00Z',
      }), isBadArg, `未拦截弱种子: ${String(badSeed)}`);
    }

    // 16 字节非十六进制种子（128 位）可接受
    const nonHex128 = createBlindSuite({
      suiteId: 'suite-nonhex-seed',
      pairs: makePairs({ stills: 30, clips: 3 }),
      seed: 'suite-seed-12345',
      decisionLinePath: dlPath,
      decisionLineSha256: reg.sha256,
      createdAt: '2026-11-30T08:30:00Z',
    });
    assert.equal(nonHex128.answerKey.seed, 'suite-seed-12345');
  });
});

test('左右随机可复现与零来源泄露：同种子完全一致、换种子打乱，公开清单及页面绝不泄露来源与种子', () => {
  withTmpDir((dir) => {
    const dlPath = join(dir, 'decision-line.json');
    const reg = registerDecisionLine(dlPath, {
      alpha: 0.05,
      testMethod: 'exact-binomial',
      sampleSize: 33,
      type1Error: 0.05,
      type2Error: 0.1,
      tiePolicy: 'exclude',
      committedAt: '2026-11-30T08:00:00Z',
      note: '盲选套件常规验收',
    });

    const pairs = makePairs({ stills: 30, clips: 3 });
    const s1 = createBlindSuite({
      suiteId: 'suite-repro-01',
      pairs,
      seed: SEED_ALPHA,
      decisionLinePath: dlPath,
      decisionLineSha256: reg.sha256,
      createdAt: '2026-11-30T08:15:00Z',
    });
    const s1Repeat = createBlindSuite({
      suiteId: 'suite-repro-01',
      pairs,
      seed: SEED_ALPHA,
      decisionLinePath: dlPath,
      decisionLineSha256: reg.sha256,
      createdAt: '2026-11-30T08:15:00Z',
    });
    const s2 = createBlindSuite({
      suiteId: 'suite-repro-01',
      pairs,
      seed: SEED_BETA,
      decisionLinePath: dlPath,
      decisionLineSha256: reg.sha256,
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
      SEED_ALPHA,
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
    assert.match(html, /从样本中剔除/);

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
        seed: SEED_ALPHA,
        decisionLinePath: dlPath,
        createdAt: '2026-11-30T08:15:00Z',
      }), isBadArg, `未拦截泄露路径: ${badUrl}`);
    }

    // 离线页面内联脚本导出选票 JSON，自带完整承诺绑定字段，可直接落盘并揭盲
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
    assert.equal(exported.decisionCommitment, s1.publicSuite.decisionCommitment);
    assert.equal(exported.layoutDigest, s1.publicSuite.layoutDigest);
    assert.equal(Object.keys(exported.votes).length, 33);

    const stored = recordBlindSuiteBallot([], s1.publicSuite, exported, { decisionLinePath: dlPath });
    assert.equal(stored.decisionCommitment, s1.publicSuite.decisionCommitment);
  });
});

test('判定线文件唯一口径、登记时间先后与选票强制绑定防篡改', () => {
  withTmpDir((dir) => {
    const dlPath = join(dir, 'decision-line.json');
    const ballotDir = join(dir, 'ballots');

    // 缺少 tiePolicy 拒绝登记
    assert.throws(() => registerDecisionLine(dlPath, {
      alpha: 0.05,
      testMethod: 'exact-binomial',
      sampleSize: 33,
      type1Error: 0.05,
      type2Error: 0.1,
      committedAt: '2026-11-30T08:00:00Z',
    }), isBadArg);

    // 非法 tiePolicy 拒绝登记
    assert.throws(() => registerDecisionLine(dlPath, {
      alpha: 0.05,
      testMethod: 'exact-binomial',
      sampleSize: 33,
      type1Error: 0.05,
      type2Error: 0.1,
      tiePolicy: 'keep-all',
      committedAt: '2026-11-30T08:00:00Z',
    }), isBadArg);

    // 缺少登记时间 committedAt 拒绝登记
    assert.throws(() => registerDecisionLine(dlPath, {
      alpha: 0.05,
      testMethod: 'exact-binomial',
      sampleSize: 33,
      type1Error: 0.05,
      type2Error: 0.1,
      tiePolicy: 'exclude',
    }), isBadArg);

    const reg = registerDecisionLine(dlPath, {
      alpha: 0.05,
      testMethod: 'exact-binomial',
      sampleSize: 33,
      type1Error: 0.05,
      type2Error: 0.1,
      tiePolicy: 'exclude',
      committedAt: '2026-11-30T08:00:00Z',
    });
    assert.equal(reg.format, BLIND_DECISION_LINE_FORMAT);
    assert.match(reg.sha256, /^sha256:[0-9a-f]{64}$/);
    assert.doesNotThrow(() => verifyDecisionLineFile(dlPath, reg.sha256));

    // 组套件时禁止另传 decisionLine（即使沿用原摘要换 alpha）或顶层判定参数
    assert.throws(() => createBlindSuite({
      suiteId: 'suite-override-dl',
      pairs: makePairs({ stills: 30, clips: 3 }),
      seed: SEED_ALPHA,
      decisionLine: { ...reg.decisionLine, alpha: 0.5, sha256: reg.sha256 },
      decisionLinePath: dlPath,
      createdAt: '2026-11-30T08:20:00Z',
    }), isBadArg);

    assert.throws(() => createBlindSuite({
      suiteId: 'suite-override-alpha',
      pairs: makePairs({ stills: 30, clips: 3 }),
      seed: SEED_ALPHA,
      alpha: 0.5,
      decisionLinePath: dlPath,
      createdAt: '2026-11-30T08:20:00Z',
    }), isBadArg);

    assert.throws(() => createBlindSuite({
      suiteId: 'suite-no-dl-path',
      pairs: makePairs({ stills: 30, clips: 3 }),
      seed: SEED_ALPHA,
      createdAt: '2026-11-30T08:20:00Z',
    }), (err) => err.code === 'blind.decision-line-missing');

    const { publicSuite, answerKey } = createBlindSuite({
      suiteId: 'suite-tamper-01',
      pairs: makePairs({ stills: 30, clips: 3 }),
      seed: SEED_ALPHA,
      decisionLinePath: dlPath,
      decisionLineSha256: reg.sha256,
      createdAt: '2026-11-30T08:20:00Z',
    });

    const votes = makeVotesByCount(answerKey, { refWins: 33, candWins: 0, ties: 0 });

    // 缺少绑定承诺哈希的选票，补登记后也不得导入
    assert.throws(() => recordBlindSuiteBallot(ballotDir, publicSuite, {
      voter: 'voter-unbound',
      submittedAt: '2026-11-30T09:00:00Z',
      votes,
    }, { decisionLinePath: dlPath }), (err) => err.code === 'blind.ballot-unbound');

    assert.throws(() => recordBlindSuiteBallot(ballotDir, publicSuite, {
      voter: 'voter-no-commitment',
      submittedAt: '2026-11-30T09:00:00Z',
      decisionLineSha256: publicSuite.decisionLine.sha256,
      layoutDigest: publicSuite.layoutDigest,
      votes,
    }, { decisionLinePath: dlPath }), (err) => err.code === 'blind.ballot-unbound');

    assert.throws(() => recordBlindSuiteBallot(ballotDir, publicSuite, {
      voter: 'voter-no-layout',
      submittedAt: '2026-11-30T09:00:00Z',
      decisionLineSha256: publicSuite.decisionLine.sha256,
      decisionCommitment: publicSuite.decisionCommitment,
      votes,
    }, { decisionLinePath: dlPath }), (err) => err.code === 'blind.ballot-unbound');

    // 登记时间必须严格早于第一张选票（等于或晚于均拒绝）
    assert.throws(() => recordBlindSuiteBallot(ballotDir, publicSuite, makeBoundBallot(publicSuite, {
      voter: 'voter-equal-ts',
      submittedAt: '2026-11-30T08:00:00Z',
      votes,
    }), { decisionLinePath: dlPath }), /早于/);

    assert.throws(() => recordBlindSuiteBallot(ballotDir, publicSuite, makeBoundBallot(publicSuite, {
      voter: 'voter-early-ts',
      submittedAt: '2026-11-30T07:59:59Z',
      votes,
    }), { decisionLinePath: dlPath }), /早于/);

    // 落盘第一张合规绑定选票
    const b1 = recordBlindSuiteBallot(ballotDir, publicSuite, makeBoundBallot(publicSuite, {
      voter: 'voter-a',
      submittedAt: '2026-11-30T09:00:00Z',
      votes,
    }), { decisionLinePath: dlPath });
    assert.equal(b1.format, BLIND_SUITE_BALLOT_FORMAT);
    assert.equal(b1.decisionLineSha256, reg.sha256);
    assert.ok(existsSync(join(ballotDir, 'ballots.jsonl')));

    // 揭盲同样拒绝另传判定参数、缺少绑定字段、未传判定线路径或文件缺失
    assert.throws(() => unblindBlindSuite({
      publicSuite,
      answerKey,
      ballots: ballotDir,
      decisionLinePath: dlPath,
      alpha: 0.5,
    }), isBadArg);

    assert.throws(() => unblindBlindSuite({
      publicSuite,
      answerKey,
      ballot: { voter: 'voter-unbound', submittedAt: '2026-11-30T09:00:00Z', votes },
      decisionLinePath: dlPath,
    }), (err) => err.code === 'blind.ballot-unbound');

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

    // 第一张选票之后修改判定线文件 -> 哈希对不上，拒绝写入新选票、拒绝揭盲与判定
    const originalRaw = readFileSync(dlPath, 'utf8');
    const tampered = JSON.parse(originalRaw);
    tampered.alpha = 0.01;
    writeFileSync(dlPath, `${JSON.stringify(tampered, null, 2)}\n`, 'utf8');

    assert.throws(() => recordBlindSuiteBallot(ballotDir, publicSuite, makeBoundBallot(publicSuite, {
      voter: 'voter-b',
      submittedAt: '2026-11-30T09:05:00Z',
      votes,
    }), { decisionLinePath: dlPath }), (err) => err.code === 'blind.decision-line-tampered');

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

    // 即使保留原判定线文件摘要且重算 layoutDigest，伪造 publicSuite.decisionLine.alpha 仍会被文件校验拦截
    const forgedPublic = structuredClone(publicSuite);
    forgedPublic.decisionLine.alpha = 0.5;
    const forgedCanonical = {
      suiteId: forgedPublic.suiteId,
      counts: forgedPublic.counts,
      decisionLine: {
        sha256: forgedPublic.decisionLine.sha256,
        alpha: forgedPublic.decisionLine.alpha,
        testMethod: forgedPublic.decisionLine.testMethod,
        sampleSize: forgedPublic.decisionLine.sampleSize,
        type1Error: forgedPublic.decisionLine.type1Error,
        type2Error: forgedPublic.decisionLine.type2Error,
        alternativeRate: forgedPublic.decisionLine.alternativeRate,
        tiePolicy: forgedPublic.decisionLine.tiePolicy,
        committedAt: forgedPublic.decisionLine.committedAt,
      },
      pairs: forgedPublic.pairs.map((p) => ({
        pairId: p.pairId,
        kind: p.kind,
        ...(p.durationSec !== undefined ? { durationSec: p.durationSec } : {}),
        left: p.left.mediaUrl,
        right: p.right.mediaUrl,
      })),
    };
    forgedPublic.layoutDigest = `sha256:${createHash('sha256').update(JSON.stringify(forgedCanonical)).digest('hex')}`;
    assert.throws(() => recordBlindSuiteBallot([], forgedPublic, makeBoundBallot(forgedPublic, {
      voter: 'voter-forged',
      submittedAt: '2026-11-30T09:05:00Z',
      votes,
    }), { decisionLinePath: dlPath }), (err) => err.code === 'blind.decision-line-tampered');
    assert.throws(() => unblindBlindSuite({
      publicSuite: forgedPublic,
      answerKey,
      ballots: ballotDir,
      decisionLinePath: dlPath,
    }), (err) => err.code === 'blind.decision-line-tampered');
  });
});

test('精确二项检验与效能函数：小样本解析值、大样本防溢出与非 0.5 p0 的实际拒绝域效能', () => {
  // 10 组中 9 组选同一侧，双侧精确概率 = 2 * (10 + 1) / 1024 = 22 / 1024 = 0.021484375
  const small = exactBinomialTest({ successes: 9, trials: 10, p0: 0.5 });
  assert.ok(Math.abs(small.pValue - 22 / 1024) < 1e-12);

  // 对称点 1000 / 2000 -> pValue = 1
  const largeEven = exactBinomialTest({ successes: 1000, trials: 2000, p0: 0.5 });
  assert.equal(largeEven.pValue, 1);

  // 大样本偏离 1200 / 2000 -> 无 Infinity / NaN，且显著极小
  const largeSkew = exactBinomialTest({ successes: 1200, trials: 2000, p0: 0.5 });
  assert.ok(Number.isFinite(largeSkew.pValue) && largeSkew.pValue > 0 && largeSkew.pValue < 1e-15);

  // p0 = 0.5 标准样本量与效能
  const req = computeRequiredSampleSize({ alpha: 0.05, type2Error: 0.1, alternativeRate: 0.75 });
  assert.equal(req, 42);
  const p42 = computeBinomialPower({ sampleSize: 42, alpha: 0.05, alternativeRate: 0.75 });
  assert.ok(p42.actualType1Error <= 0.05);
  assert.ok(p42.actualType2Error <= 0.1);

  // 非对称 p0 = 0.1, n = 3, alternativeRate = 0.75, alpha = 0.05：
  // 精确拒绝域为 {2, 3}，第一类错误 0.027 + 0.001 = 0.028，效能 3*(0.75^2)*0.25 + 0.75^3 = 0.84375
  const asym = computeBinomialPower({ sampleSize: 3, alpha: 0.05, p0: 0.1, alternativeRate: 0.75 });
  assert.equal(asym.criticalSuccesses, 2);
  assert.ok(Math.abs(asym.actualType1Error - 0.028) < 1e-12);
  assert.ok(Math.abs(asym.power - 0.84375) < 1e-12);
  assert.ok(Math.abs(asym.actualType2Error - (1 - 0.84375)) < 1e-12);

  // 逐点核对多组非对称参数与精确二项检验拒绝域完全一致
  const binomPmf = (k, n, p) => {
    let c = 1;
    for (let i = 1; i <= k; i += 1) c = (c * (n - i + 1)) / i;
    return c * (p ** k) * ((1 - p) ** (n - k));
  };
  for (const cfg of [
    { sampleSize: 10, alpha: 0.05, p0: 0.2, alternativeRate: 0.6 },
    { sampleSize: 20, alpha: 0.05, p0: 0.3, alternativeRate: 0.7 },
    { sampleSize: 15, alpha: 0.05, p0: 0.8, alternativeRate: 0.95 },
    { sampleSize: 12, alpha: 0.1, p0: 0.25, alternativeRate: 0.6 },
  ]) {
    let expectedAlpha = 0;
    let expectedPower = 0;
    for (let k = 0; k <= cfg.sampleSize; k += 1) {
      const t = exactBinomialTest({ successes: k, trials: cfg.sampleSize, p0: cfg.p0, alternative: 'two-sided' });
      if (t.pValue <= cfg.alpha) {
        expectedAlpha += binomPmf(k, cfg.sampleSize, cfg.p0);
        expectedPower += binomPmf(k, cfg.sampleSize, cfg.alternativeRate);
      }
    }
    const got = computeBinomialPower(cfg);
    assert.ok(Math.abs(got.actualType1Error - expectedAlpha) < 1e-12, `alpha 偏差: ${JSON.stringify(cfg)}`);
    assert.ok(Math.abs(got.power - expectedPower) < 1e-12, `power 偏差: ${JSON.stringify(cfg)}`);
  }
});

test('三档结论与平局处理规则同口径覆盖：exclude 踢掉平局后效能不足必判样本不够，split-conservative 保守取整', () => {
  withTmpDir((dir) => {
    // 用例 1：能分出（33 组，tiePolicy=exclude；28 组选参考、5 组选候选 -> p < 0.05）
    const dl1Path = join(dir, 'dl-distinguishable.json');
    const reg1 = registerDecisionLine(dl1Path, {
      alpha: 0.05,
      testMethod: 'exact-binomial',
      sampleSize: 33,
      type1Error: 0.05,
      type2Error: 0.1,
      tiePolicy: 'exclude',
      committedAt: '2026-11-30T08:00:00Z',
    });
    const suite1 = createBlindSuite({
      suiteId: 'suite-tier-1',
      pairs: makePairs({ stills: 30, clips: 3 }),
      seed: SEED_ALPHA,
      decisionLinePath: dl1Path,
      decisionLineSha256: reg1.sha256,
      createdAt: '2026-11-30T08:10:00Z',
    });
    const ballot1 = recordBlindSuiteBallot([], suite1.publicSuite, makeBoundBallot(suite1.publicSuite, {
      voter: 'reviewer-1',
      submittedAt: '2026-11-30T09:00:00Z',
      votes: makeVotesByCount(suite1.answerKey, { refWins: 28, candWins: 5, ties: 0 }),
    }), { decisionLinePath: dl1Path });
    const rep1 = unblindBlindSuite({
      publicSuite: suite1.publicSuite,
      answerKey: suite1.answerKey,
      ballot: ballot1,
      decisionLinePath: dl1Path,
    });
    assert.equal(rep1.conclusion, 'distinguishable');
    assert.equal(rep1.conclusionLabel, '能分出');
    assert.equal(rep1.statistics.tiePolicy, 'exclude');
    assert.equal(rep1.statistics.effectiveSampleSize, 33);
    assert.equal(rep1.statistics.referenceWins, 28);
    assert.equal(rep1.statistics.candidateWins, 5);
    assert.equal(rep1.statistics.ties, 0);
    assert.ok(rep1.statistics.pValue <= 0.05 && rep1.statistics.pValue < 1e-4);
    assert.equal(rep1.statistics.byKind.still.totalObservations, 30);
    assert.equal(rep1.statistics.byKind.clip.totalObservations, 3);

    // 用例 2：样本不够，判不了（33 组全决出，17 vs 16 不显著且所需样本 42）
    const ballotInsufficient = recordBlindSuiteBallot([], suite1.publicSuite, makeBoundBallot(suite1.publicSuite, {
      voter: 'reviewer-2',
      submittedAt: '2026-11-30T09:10:00Z',
      votes: makeVotesByCount(suite1.answerKey, { refWins: 17, candWins: 16, ties: 0 }),
    }), { decisionLinePath: dl1Path });
    const repInsufficient = unblindBlindSuite({
      publicSuite: suite1.publicSuite,
      answerKey: suite1.answerKey,
      ballot: ballotInsufficient,
      decisionLinePath: dl1Path,
    });
    assert.equal(repInsufficient.conclusion, 'insufficient-sample');
    assert.equal(repInsufficient.conclusionLabel, '样本不够，判不了');
    assert.equal(repInsufficient.statistics.effectiveSampleSize, 33);
    assert.equal(repInsufficient.statistics.sampleSufficient, false);
    assert.equal(repInsufficient.statistics.requiredSampleSize, 42);
    assert.ok(repInsufficient.statistics.actualType2Error > 0.1);

    // 用例 3：45 组，tiePolicy=exclude：
    //   3a) 23 vs 22（0 平局，有效样本 45 >= 42）-> 分不出
    //   3b) 3 vs 0 + 42 平局（剔除平局后有效样本仅 3，检验和效能都用 n=3）-> 必判「样本不够，判不了」
    //   3c) 45 全平局（剔除平局后有效样本 0）-> 必判「样本不够，判不了」
    const dlExcludePath = join(dir, 'dl-exclude-45.json');
    const regExclude = registerDecisionLine(dlExcludePath, {
      alpha: 0.05,
      testMethod: 'exact-binomial',
      sampleSize: 45,
      type1Error: 0.05,
      type2Error: 0.1,
      tiePolicy: 'exclude',
      committedAt: '2026-11-30T08:00:00Z',
    });
    const suiteExclude = createBlindSuite({
      suiteId: 'suite-exclude-45',
      pairs: makePairs({ stills: 42, clips: 3 }),
      seed: SEED_BETA,
      decisionLinePath: dlExcludePath,
      decisionLineSha256: regExclude.sha256,
      createdAt: '2026-11-30T08:10:00Z',
    });

    const ballot3a = recordBlindSuiteBallot([], suiteExclude.publicSuite, makeBoundBallot(suiteExclude.publicSuite, {
      voter: 'reviewer-3a',
      submittedAt: '2026-11-30T09:20:00Z',
      votes: makeVotesByCount(suiteExclude.answerKey, { refWins: 23, candWins: 22, ties: 0 }),
    }), { decisionLinePath: dlExcludePath });
    const rep3a = unblindBlindSuite({
      publicSuite: suiteExclude.publicSuite,
      answerKey: suiteExclude.answerKey,
      ballot: ballot3a,
      decisionLinePath: dlExcludePath,
    });
    assert.equal(rep3a.conclusion, 'indistinguishable');
    assert.equal(rep3a.conclusionLabel, '分不出');
    assert.equal(rep3a.statistics.effectiveSampleSize, 45);
    assert.equal(rep3a.statistics.sampleSufficient, true);
    assert.ok(rep3a.statistics.actualType1Error <= 0.05);
    assert.ok(rep3a.statistics.actualType2Error <= 0.1);
    assert.ok(rep3a.statistics.power >= 0.9);

    const ballot3b = recordBlindSuiteBallot([], suiteExclude.publicSuite, makeBoundBallot(suiteExclude.publicSuite, {
      voter: 'reviewer-3b',
      submittedAt: '2026-11-30T09:22:00Z',
      votes: makeVotesByCount(suiteExclude.answerKey, { refWins: 3, candWins: 0, ties: 42 }),
    }), { decisionLinePath: dlExcludePath });
    const rep3b = unblindBlindSuite({
      publicSuite: suiteExclude.publicSuite,
      answerKey: suiteExclude.answerKey,
      ballot: ballot3b,
      decisionLinePath: dlExcludePath,
    });
    assert.equal(rep3b.conclusion, 'insufficient-sample');
    assert.equal(rep3b.conclusionLabel, '样本不够，判不了');
    assert.equal(rep3b.statistics.totalObservations, 45);
    assert.equal(rep3b.statistics.ties, 42);
    assert.equal(rep3b.statistics.decidedCount, 3);
    assert.equal(rep3b.statistics.effectiveSampleSize, 3);
    assert.equal(rep3b.statistics.power, 0);
    assert.equal(rep3b.statistics.actualType2Error, 1);
    assert.equal(rep3b.statistics.sampleSufficient, false);

    const ballot3c = recordBlindSuiteBallot([], suiteExclude.publicSuite, makeBoundBallot(suiteExclude.publicSuite, {
      voter: 'reviewer-3c',
      submittedAt: '2026-11-30T09:25:00Z',
      votes: makeVotesByCount(suiteExclude.answerKey, { refWins: 0, candWins: 0, ties: 45 }),
    }), { decisionLinePath: dlExcludePath });
    const rep3c = unblindBlindSuite({
      publicSuite: suiteExclude.publicSuite,
      answerKey: suiteExclude.answerKey,
      ballot: ballot3c,
      decisionLinePath: dlExcludePath,
    });
    assert.equal(rep3c.conclusion, 'insufficient-sample');
    assert.equal(rep3c.conclusionLabel, '样本不够，判不了');
    assert.equal(rep3c.statistics.effectiveSampleSize, 0);
    assert.equal(rep3c.statistics.pValue, 1);
    assert.equal(rep3c.statistics.power, 0);
    assert.equal(rep3c.statistics.actualType2Error, 1);
    assert.equal(rep3c.statistics.sampleSufficient, false);

    // 用例 4：45 组，tiePolicy=split-conservative：
    //   4a) 45 全平局 -> 22 vs 23，有效样本 45 >= 42 -> 分不出
    //   4b) 29 参考 + 15 候选 + 1 平局 -> 精确半票 29.5 vs 15.5，保守向 0.5 取整得 29 vs 16（p=0.0725 > 0.05，不误判能分出）
    //   4c) 15 参考 + 29 候选 + 1 平局 -> 对称保守取整得 16 vs 29（p=0.0725 > 0.05）
    const dlSplitPath = join(dir, 'dl-split-45.json');
    const regSplit = registerDecisionLine(dlSplitPath, {
      alpha: 0.05,
      testMethod: 'exact-binomial',
      sampleSize: 45,
      type1Error: 0.05,
      type2Error: 0.1,
      tiePolicy: 'split-conservative',
      committedAt: '2026-11-30T08:00:00Z',
    });
    const suiteSplit = createBlindSuite({
      suiteId: 'suite-split-45',
      pairs: makePairs({ stills: 42, clips: 3 }),
      seed: SEED_GAMMA,
      decisionLinePath: dlSplitPath,
      decisionLineSha256: regSplit.sha256,
      createdAt: '2026-11-30T08:10:00Z',
    });

    const ballot4a = recordBlindSuiteBallot([], suiteSplit.publicSuite, makeBoundBallot(suiteSplit.publicSuite, {
      voter: 'reviewer-4a',
      submittedAt: '2026-11-30T09:30:00Z',
      votes: makeVotesByCount(suiteSplit.answerKey, { refWins: 0, candWins: 0, ties: 45 }),
    }), { decisionLinePath: dlSplitPath });
    const rep4a = unblindBlindSuite({
      publicSuite: suiteSplit.publicSuite,
      answerKey: suiteSplit.answerKey,
      ballot: ballot4a,
      decisionLinePath: dlSplitPath,
    });
    assert.equal(rep4a.conclusion, 'indistinguishable');
    assert.equal(rep4a.conclusionLabel, '分不出');
    assert.equal(rep4a.statistics.tiePolicy, 'split-conservative');
    assert.equal(rep4a.statistics.effectiveSampleSize, 45);
    assert.equal(rep4a.statistics.effectiveReferenceWins, 22);
    assert.equal(rep4a.statistics.effectiveCandidateWins, 23);
    assert.equal(rep4a.statistics.pValue, 1);
    assert.equal(rep4a.statistics.sampleSufficient, true);

    const ballot4b = recordBlindSuiteBallot([], suiteSplit.publicSuite, makeBoundBallot(suiteSplit.publicSuite, {
      voter: 'reviewer-4b',
      submittedAt: '2026-11-30T09:35:00Z',
      votes: makeVotesByCount(suiteSplit.answerKey, { refWins: 29, candWins: 15, ties: 1 }),
    }), { decisionLinePath: dlSplitPath });
    const rep4b = unblindBlindSuite({
      publicSuite: suiteSplit.publicSuite,
      answerKey: suiteSplit.answerKey,
      ballot: ballot4b,
      decisionLinePath: dlSplitPath,
    });
    assert.equal(rep4b.statistics.effectiveReferenceWins, 29);
    assert.equal(rep4b.statistics.effectiveCandidateWins, 16);
    assert.equal(rep4b.statistics.effectiveSampleSize, 45);
    assert.ok(rep4b.statistics.pValue > 0.05);
    assert.equal(rep4b.conclusion, 'indistinguishable');

    const ballot4c = recordBlindSuiteBallot([], suiteSplit.publicSuite, makeBoundBallot(suiteSplit.publicSuite, {
      voter: 'reviewer-4c',
      submittedAt: '2026-11-30T09:40:00Z',
      votes: makeVotesByCount(suiteSplit.answerKey, { refWins: 15, candWins: 29, ties: 1 }),
    }), { decisionLinePath: dlSplitPath });
    const rep4c = unblindBlindSuite({
      publicSuite: suiteSplit.publicSuite,
      answerKey: suiteSplit.answerKey,
      ballot: ballot4c,
      decisionLinePath: dlSplitPath,
    });
    assert.equal(rep4c.statistics.effectiveReferenceWins, 16);
    assert.equal(rep4c.statistics.effectiveCandidateWins, 29);
    assert.equal(rep4c.statistics.effectiveSampleSize, 45);
    assert.ok(rep4c.statistics.pValue > 0.05);
    assert.equal(rep4c.conclusion, 'indistinguishable');
  });
});
