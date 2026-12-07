// tools/qa 的 projection 组：读多视角投射绘制的质检记录 projection.json，判溢色、接缝、覆盖、多视角复核；以及接进命令行与 report。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp, cleanup, writeJson, qa, check } from './helpers.mjs';
import { runProjectionFromJson } from '../../tools/qa/checks/projection.mjs';
import { GEOMETRY_FORMAT } from '../../tools/qa/lib/geometry.mjs';

after(cleanup);

const dir = tmp();
let n = 0;
const profile = { projection: { maxBleedShare: 0.05, minCoverage: 0.88, minSeamEdges: 20, maxSeamContrast: 1.35, maxMae: 24, minSupport: 0.25 } };
const view = (v, carved) => ({ view: v, decision: 'accept', observed: 2304, carved, masked: 0, dropShare: carved / 2304, badParts: [] });

// 光晕场景：视角 1 有八分之一的观测是轮廓溢色
const R1 = () => ({ version: 1,
  gate: { decision: 'accept', outlierViews: [], views: [view(0, 0), view(1, 288)] },
  critic: { score: 99, verdict: 'pass', parts: {}, metrics: { coverage: 1, seamContrast: 1.1, seamEdges: 48 }, actions: [] },
  validation: null });
// 离群视角场景：部件 1 各视角对不上，表面没画满
const R2 = () => ({ version: 1,
  gate: { decision: 'accept', outlierViews: [], views: [view(0, 0), view(1, 0)] },
  critic: { score: 70, verdict: 'retry', parts: {}, metrics: { coverage: 0.8333333333333334, seamContrast: 1.6, seamEdges: 40 }, actions: [] },
  validation: { support: 0.917729, mae: 24.990483, lowBandMae: 25.046602, highBandMae: 0.148796, highBandCorrelation: 0.997525,
    parts: [{ part: 0, samples: 408, support: 0.973747, mae: 0.585937 }, { part: 1, samples: 384, support: 0.864865, mae: 50.920313 }] } });

const file = doc => writeJson(path.join(dir, `p${n++}.json`), doc);
const run = (doc, p = profile) => runProjectionFromJson({ projectionFile: file(doc), profile: p, root: dir });
const byId = r => Object.fromEntries(r.checks.map(c => [c.id.split('.')[1], c]));

test('R1：溢色超过上限的视角逐个列出；没有多视角复核时记为没执行', () => {
  const r = run(R1());
  assert.deepEqual(r.checks.map(c => c.id), ['projection.bleed', 'projection.seam', 'projection.coverage', 'projection.fidelity']);
  const c = byId(r);
  assert.equal(c.bleed.status, 'fail');
  assert.equal(c.bleed.value, 0.0625);
  assert.deepEqual(c.bleed.expected, { max: 0.05 });
  assert.deepEqual(c.bleed.findings.map(f => f.key), ['view-1']);
  assert.equal(c.bleed.findings[0].message, '视角 1 有 12.5% 的观测是轮廓溢色，超过 5.0%');
  assert.equal(c.seam.status, 'pass');
  assert.equal(c.coverage.status, 'pass');
  assert.equal(c.fidelity.status, 'warn');
  assert.deepEqual(c.fidelity.findings.map(f => f.key), ['not-run']);
  assert.equal(c.fidelity.evidence.notRun, true);
  assert.deepEqual(r.summary, { file: `p${n - 1}.json`, decision: 'accept', score: 99, verdict: 'pass' });
});

test('R2：接缝记注意、覆盖不够不通过、只有对不上的部件记注意', () => {
  const c = byId(run(R2()));
  assert.equal(c.bleed.status, 'pass');
  assert.equal(c.bleed.value, 0);
  assert.equal(c.seam.status, 'warn');
  assert.equal(c.seam.evidence.edges, 40);
  assert.equal(c.coverage.status, 'fail');
  assert.equal(c.coverage.value, 0.8333333333333334);
  assert.equal(c.coverage.findings[0].message, '已绘制表面 83.3%，低于 88%');
  assert.equal(c.fidelity.status, 'warn');
  assert.equal(c.fidelity.value, 24.990483);
  assert.deepEqual(c.fidelity.findings.map(f => f.key), ['part-1']);
  assert.equal(c.fidelity.findings[0].message, '部件 1 各视角平均差 50.9（0–255），超过 24');
});

test('接缝边太少时不判接缝', () => {
  const doc = R2();
  doc.critic.metrics.seamEdges = 10;
  assert.equal(byId(run(doc)).seam.status, 'pass');
});

test('版本不对、档位缺键都是错误，不兜底', () => {
  assert.throws(() => run({ ...R1(), version: 2 }), /projection\.json 的版本不是 1/);
  assert.throws(() => run({ version: 1 }), { exitCode: 2, message: /projection\.json 缺 gate\.views 或 critic\.metrics/ });
  const { maxMae, ...rest } = profile.projection;
  assert.equal(maxMae, 24);
  assert.throws(() => run(R1(), { projection: rest }), /档位缺 projection\.maxMae/);
  assert.throws(() => runProjectionFromJson({ projectionFile: path.join(dir, 'missing.json'), profile }), /projection\.json 读不出来/);
});

test('命令行：projection 子命令读记录不需要 FFmpeg，硬门不通过退出 4；没有记录是用法错误', () => {
  const r = qa(['projection', '--projection', file(R2())]);
  assert.equal(r.code, 4, r.stderr);
  assert.deepEqual(r.env.result.checks.map(c => c.id), ['projection.bleed', 'projection.seam', 'projection.coverage', 'projection.fidelity']);
  assert.equal(check(r.env, 'projection.coverage').status, 'fail');
  assert.equal(r.env.result.env.ffmpeg, null);
  const empty = path.join(dir, `run${n++}`);
  fs.mkdirSync(path.join(empty, 'work'), { recursive: true });
  const none = qa(['projection', '--run-dir', empty]);
  assert.equal(none.code, 2);
  assert.match(none.env.error.message, /没有投射质检记录/);
});

test('report：运行目录没有 work/projection.json 时这一组记进 skipped；有就执行', () => {
  const runDir = path.join(dir, `run${n++}`);
  fs.mkdirSync(path.join(runDir, 'work'), { recursive: true });
  fs.writeFileSync(path.join(runDir, 'master.mp4'), 'not a real video');
  const unit = { verts: [], tris: [0,2,1, 1,2,3, 4,5,6, 5,7,6, 0,1,4, 1,5,4, 2,6,3, 3,6,7, 0,4,2, 2,4,6, 1,3,5, 3,7,5] };
  for (let i = 0; i < 8; i++) unit.verts.push(i & 1 ? 0.5 : -0.5, i & 2 ? 0.5 : -0.5, i & 4 ? 0.5 : -0.5);
  writeJson(path.join(runDir, 'work/geometry.json'), { format: GEOMETRY_FORMAT, props: [{ name: 'rock', mesh: unit }] });
  const args = ['report', path.join(runDir, 'master.mp4'), '--skip', 'delivery,visual,texts,plates,sync,sweep', '--no-sheet', '--out', path.join(runDir, 'qa')];
  const without = qa(args);
  assert.equal(without.code, 0, without.stderr);
  assert.deepEqual(without.env.result.skipped.map(s => s.group), ['projection']);
  assert.match(without.env.result.skipped[0].reason, /没有投射质检记录/);
  writeJson(path.join(runDir, 'work/projection.json'), R1());
  const withRecord = qa(args);
  assert.equal(withRecord.code, 4, withRecord.stderr);
  assert.deepEqual(withRecord.env.result.skipped, []);
  assert.deepEqual(withRecord.env.result.summary.hardFailures, ['projection.bleed']);
});
