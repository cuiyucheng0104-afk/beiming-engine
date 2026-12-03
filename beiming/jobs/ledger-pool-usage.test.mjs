import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as jobs from './index.mjs';
import { checkPoolUsage, mergeUsage, POOL_USAGE_UNITS, prepareSettlement } from './ledger.mjs';

const base = { jobId: 'j-1', kind: 'draft', rev: 0, status: 'succeeded', wallMs: 10, renderedFrames: 2, deliveredFrames: 0, diskBytes: 7 };
const item = (pool, accelClass, unit, quantity, wallMs, cacheHit = false) => ({ pool, accelClass, unit, quantity, wallMs, cacheHit });
const inferTokens = () => item('infer', 'remote-openai', 'token', 120, 850.5);
const zero = () => ({ calls: 0, cacheHits: 0, totalQuantity: 0, totalWallMs: 0 });

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bm-a15-pool-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('A15-25 带 poolUsage 的结算写成 job-ledger/0.2 行，读写无损；没有 poolUsage 的仍是 0.1 行', (t) => {
  const ledgerPath = join(tempDir(t), 'ledger.jsonl');
  const usage = [inferTokens(), item('media', 'vpu-auto', 'encode-sec', 3, 2500, true), item('graphics', 'gpu-auto', 'gpu-sec', 1.5, 0, true)];
  const row = jobs.appendJobLedger(ledgerPath, { ...base, poolUsage: usage });
  assert.deepEqual([row.format, row.seq, row.poolUsage], ['job-ledger/0.2', 1, usage]);
  assert.deepEqual(Object.keys(row.poolUsage[0]), ['pool', 'accelClass', 'unit', 'quantity', 'wallMs', 'cacheHit'], '条目键按固定顺序落盘');

  // 旧调用方不传 poolUsage：行格式不变，仍是 0.1
  const legacy = jobs.appendJobLedger(ledgerPath, { ...base, jobId: 'j-2' });
  assert.equal(legacy.format, 'job-ledger/0.1');
  assert.equal(Object.hasOwn(legacy, 'poolUsage'), false);
  // 显式空数组也是 0.2 行
  const empty = jobs.appendJobLedger(ledgerPath, { ...base, jobId: 'j-3', poolUsage: [] });
  assert.deepEqual([empty.format, empty.poolUsage], ['job-ledger/0.2', []]);

  const rows = jobs.readJobLedger(ledgerPath);
  assert.deepEqual(rows, [row, legacy, empty], '两版行读回逐字段一致');
  assert.deepEqual(jobs.readJobLedger(ledgerPath), rows, '重读结果稳定');
  const text = readFileSync(ledgerPath, 'utf8');
  assert.deepEqual(text.trim().split('\n').map(line => JSON.parse(line).format), ['job-ledger/0.2', 'job-ledger/0.1', 'job-ledger/0.2']);
  const sum = jobs.summarizeJobLedger(ledgerPath);
  assert.deepEqual([sum.count, sum.poolUsageSummary.calls, sum.poolUsageSummary.cacheHits], [3, 3, 2]);
});

test('A15-26 poolUsage 条目逐键严格校验：坏条目一律报错且不落盘', (t) => {
  const ledgerPath = join(tempDir(t), 'ledger.jsonl');
  const good = inferTokens();
  assert.deepEqual(checkPoolUsage([good]), [good]);
  assert.deepEqual(checkPoolUsage([]), []);
  // 单条坏条目：各自报自己的键与下标
  const badItems = [
    ...[null, 'x', [], 1, true].map(item => ({ item, message: /poolUsage\[0\] 必须是普通对象/ })),
    { item: { ...good, extra: 1 }, message: /poolUsage\[0\] 不得出现未定义的键 extra/ },
    { item: { ...good, pool: 'compute' }, message: /poolUsage\[0\]\.pool 必须是 graphics、infer、media 之一/ },
    { item: { ...good, unit: 'seconds' }, message: /poolUsage\[0\]\.unit 必须是 gpu-sec、npu-sec/ },
    { item: { ...good, accelClass: '' }, message: /poolUsage\[0\]\.accelClass 必须是非空字符串/ },
    { item: { ...good, accelClass: 1 }, message: /poolUsage\[0\]\.accelClass/ },
    { item: { ...good, quantity: -1 }, message: /poolUsage\[0\]\.quantity 必须是非负有限数/ },
    { item: { ...good, quantity: Number.NaN }, message: /poolUsage\[0\]\.quantity/ },
    { item: { ...good, quantity: Infinity }, message: /poolUsage\[0\]\.quantity/ },
    { item: { ...good, quantity: '1' }, message: /poolUsage\[0\]\.quantity/ },
    { item: { ...good, wallMs: -0.5 }, message: /poolUsage\[0\]\.wallMs 必须是非负有限数/ },
    { item: { ...good, wallMs: Number.NaN }, message: /poolUsage\[0\]\.wallMs/ },
    { item: { ...good, cacheHit: 'true' }, message: /poolUsage\[0\]\.cacheHit 必须是布尔值/ },
    { item: { ...good, cacheHit: 0 }, message: /poolUsage\[0\]\.cacheHit/ },
  ];
  for (const name of ['pool', 'accelClass', 'unit', 'quantity', 'wallMs', 'cacheHit']) {
    badItems.push({ item: Object.fromEntries(Object.entries(good).filter(([key]) => key !== name)), message: new RegExp(`poolUsage\\[0\\]\\.${name} `) });
  }
  const badLists = [
    ...badItems.map(({ item, message }) => ({ list: [item], message })),
    // 坏条目在后面：报它自己的下标，不是第一条
    { list: [good, good, null], message: /poolUsage\[2\] 必须是普通对象/ },
    { list: [good, Object.fromEntries(Object.entries(good).filter(([key]) => key !== 'unit'))], message: /poolUsage\[1\]\.unit 必须是/ },
    { list: null, message: /poolUsage 必须是数组/ },
    { list: {}, message: /poolUsage 必须是数组/ },
    { list: 'x', message: /poolUsage 必须是数组/ },
  ];
  for (const { list, message } of badLists) {
    assert.throws(() => checkPoolUsage(list), error => message.test(error.message), `应报 ${message}：${JSON.stringify(list)}`);
    assert.throws(() => jobs.appendJobLedger(ledgerPath, { ...base, poolUsage: list }), error => message.test(error.message), `坏入参不落盘：${JSON.stringify(list)}`);
  }
  assert.equal(jobs.readJobLedger(ledgerPath).length, 0, '被拒的行一行都没落盘');

  // poolUsage 只属于 0.2 行：0.1 行、没有格式的直接传入行带了 poolUsage 都拒；0.2 行缺 poolUsage 也拒
  const v1 = jobs.appendJobLedger(ledgerPath, base);
  assert.throws(() => jobs.summarizeJobLedger([{ ...v1, poolUsage: [good] }]), /第 1 条账本记录无效：poolUsage 只属于 job-ledger\/0\.2 行/);
  const bare = { jobId: 'j-7', attempt: 1, kind: 'draft', status: 'succeeded', wallMs: 10, gpuSeconds: 0, gpuKnown: false, tokensByTier: { fable: 0, opus: 0, sonnet: 0, haiku: 0, other: 0 }, totalTokens: 0, renderedFrames: 0, deliveredFrames: 0, diskBytes: 0 };
  assert.throws(() => jobs.summarizeJobLedger([{ ...bare, poolUsage: [good] }]), /第 1 条账本记录无效：poolUsage 只属于 job-ledger\/0\.2 行/);
  assert.throws(() => jobs.summarizeJobLedger([{ ...v1, format: 'job-ledger/0.2', poolUsage: undefined }]), /0\.2 行必须带 poolUsage/);
  assert.throws(() => jobs.normalizeLedgerEntry({ ...v1, poolUsage: [good] }), /poolUsage 只属于 job-ledger\/0\.2 行/);
  // 手改成 0.1 却留着 poolUsage 的落盘行：读账时按坏行报出物理行号，汇总不静默吞掉
  appendFileSync(ledgerPath, `${JSON.stringify({ ...v1, seq: 2, jobId: 'j-9', poolUsage: [good] })}\n`);
  assert.throws(() => jobs.readJobLedger(ledgerPath), /第 2 行损坏：poolUsage 只属于 job-ledger\/0\.2 行/);
  assert.throws(() => jobs.summarizeJobLedger(ledgerPath), /第 2 行损坏/);
});

test('A15-27 mergeUsage 多池用量按键合并：update 覆盖同键条目，base 独有的保留在前', () => {
  const baseUsage = mergeUsage({ wallMs: 1, poolUsage: [inferTokens(), item('media', 'vpu-auto', 'encode-sec', 3, 2500)] }, {});
  assert.deepEqual(baseUsage.poolUsage, [inferTokens(), item('media', 'vpu-auto', 'encode-sec', 3, 2500)]);
  const update = mergeUsage(baseUsage, { wallMs: 2, poolUsage: [item('infer', 'remote-openai', 'token', 200, 900, true), item('infer', 'remote-openai', 'audio-sec', 1.5, 100)] });
  assert.equal(update.wallMs, 2);
  assert.deepEqual(update.poolUsage, [
    item('infer', 'remote-openai', 'token', 200, 900, true),
    item('media', 'vpu-auto', 'encode-sec', 3, 2500),
    item('infer', 'remote-openai', 'audio-sec', 1.5, 100),
  ], '同池同类别同单位被 update 覆盖，不同单位各记一条');
  // 只有一边带 poolUsage：整份照搬那边
  assert.deepEqual(mergeUsage({ poolUsage: [inferTokens()] }, { wallMs: 3 }).poolUsage, [inferTokens()]);
  assert.deepEqual(mergeUsage({ wallMs: 1 }, { poolUsage: [inferTokens()] }).poolUsage, [inferTokens()]);
  assert.equal(Object.hasOwn(mergeUsage({ wallMs: 1 }, { wallMs: 2 }), 'poolUsage'), false);
  // 合并结果直接进结算：写成 0.2 行，数值逐项不变
  const settled = prepareSettlement({ ...base, ...update });
  assert.deepEqual([settled.format, settled.poolUsage], ['job-ledger/0.2', update.poolUsage]);
  assert.throws(() => prepareSettlement({ ...base, ...mergeUsage({ poolUsage: [{ pool: 'infer' }] }, {}) }), /poolUsage\[0\]\.accelClass/);
});

test('A15-28 汇总多池用量：整体、按池、按单位各记条目数、缓存命中、数量与墙钟，0.1 行与旧 API 行不掺入', (t) => {
  const dir = tempDir(t);
  const ledgerPath = join(dir, 'ledger.jsonl');
  jobs.appendJobLedger(ledgerPath, { ...base, poolUsage: [inferTokens(), item('media', 'vpu-auto', 'encode-sec', 3, 2500, true)] });
  jobs.appendJobLedger(ledgerPath, { ...base, jobId: 'j-2', poolUsage: [item('infer', 'remote-async', 'image', 2, 4000), item('media', 'vpu-auto', 'encode-sec', 1, 1000, true)] });
  jobs.appendJobLedger(ledgerPath, { ...base, jobId: 'j-3' });
  const legacyPath = join(dir, 'legacy.jsonl');
  appendFileSync(legacyPath, `${JSON.stringify({ kind: 'job', job: 'old-1', status: 'succeeded', wallMs: 5, tokens: 9, poolUsage: [inferTokens()] })}\n`);

  const sum = jobs.summarizeJobLedger(ledgerPath);
  assert.deepEqual(sum.poolUsageSummary, {
    calls: 4, cacheHits: 2, totalQuantity: 120 + 3 + 2 + 1, totalWallMs: 850.5 + 2500 + 4000 + 1000,
    byPool: {
      graphics: zero(),
      infer: { calls: 2, cacheHits: 0, totalQuantity: 122, totalWallMs: 4850.5 },
      media: { calls: 2, cacheHits: 2, totalQuantity: 4, totalWallMs: 3500 },
    },
    byUnit: {
      'gpu-sec': zero(), 'npu-sec': zero(), 'vpu-sec': zero(), 'encode-sec': { calls: 2, cacheHits: 2, totalQuantity: 4, totalWallMs: 3500 },
      image: { calls: 1, cacheHits: 0, totalQuantity: 2, totalWallMs: 4000 }, 'audio-sec': zero(), 'video-sec': zero(), token: { calls: 1, cacheHits: 0, totalQuantity: 120, totalWallMs: 850.5 },
    },
  });
  // 其余六维汇总不受 0.2 行影响
  assert.deepEqual([sum.count, sum.succeeded, sum.wallMs, sum.totalTokens, sum.maxDiskBytes], [3, 3, 30, 0, 7]);
  // 旧 API 行里夹带的 poolUsage 不是账本行的一部分：按旧规则映射，不进多池汇总
  const mixed = jobs.summarizeJobLedger(legacyPath, { allowLegacyApiRows: true });
  assert.deepEqual([mixed.legacyRows, mixed.totalTokens, mixed.poolUsageSummary], [1, 9, { ...zero(), byPool: { graphics: zero(), infer: zero(), media: zero() }, byUnit: Object.fromEntries(POOL_USAGE_UNITS.map(unit => [unit, zero()])) }]);
  const empty = jobs.summarizeJobLedger([]);
  assert.deepEqual(empty.poolUsageSummary.byPool, { graphics: zero(), infer: zero(), media: zero() });
  assert.deepEqual(Object.keys(empty.poolUsageSummary.byUnit), [...POOL_USAGE_UNITS]);
  // 累计溢出报错，不交回 Infinity
  assert.throws(() => jobs.summarizeJobLedger([prepareSettlement({ ...base, poolUsage: [item('infer', 'x', 'token', 1e308, 0)] }), prepareSettlement({ ...base, poolUsage: [item('infer', 'x', 'token', 1e308, 0)] })]), /poolUsage quantity 累计 超出可表示的范围/);
  assert.throws(() => jobs.summarizeJobLedger([prepareSettlement({ ...base, poolUsage: [item('infer', 'x', 'token', 0, 1e308)] }), prepareSettlement({ ...base, poolUsage: [item('infer', 'x', 'token', 0, 1e308)] })]), /poolUsage wallMs 累计 超出可表示的范围/);
});

test('A15-29: mergeUsage 保留同键多条 poolUsage 且原样透传非普通对象以保证 fail-closed，jobs/index 统一转出', (t) => {
  assert.equal(jobs.checkPoolUsage, checkPoolUsage);
  assert.equal(jobs.POOL_USAGE_UNITS, POOL_USAGE_UNITS);
  assert.equal(jobs.mergeUsage, mergeUsage);
  const g1 = item('graphics', 'gpu-a', 'gpu-sec', 1, 10);
  const g2 = item('graphics', 'gpu-a', 'gpu-sec', 2, 20);
  const iOld = item('infer', 'remote-a', 'token', 5, 50);
  const iNew1 = item('infer', 'remote-a', 'token', 10, 100);
  const iNew2 = item('infer', 'remote-a', 'token', 20, 200);
  const clean = mergeUsage({ poolUsage: [g1, g2, iOld] }, { poolUsage: [iNew1, iNew2] });
  assert.deepEqual(clean.poolUsage, [g1, g2, iNew1, iNew2]);
  // 含非法非对象条目时 mergeUsage 不抛裸空指针且原样保留，交给 prepareSettlement / appendJobLedger 必报错且零落盘
  const dirty = mergeUsage({ poolUsage: [g1, null, 'bad'] }, { poolUsage: [iNew1, 42] });
  assert.deepEqual(dirty.poolUsage, [g1, null, 'bad', iNew1, 42]);
  assert.throws(() => prepareSettlement({ ...base, poolUsage: dirty.poolUsage }), /poolUsage\[1\]/);
  const dir = tempDir(t);
  const ledgerPath = join(dir, 'ledger.jsonl');
  assert.throws(() => jobs.appendJobLedger(ledgerPath, { ...base, poolUsage: dirty.poolUsage }), /poolUsage\[1\]/);
  assert.equal(existsSync(ledgerPath), false);
});
