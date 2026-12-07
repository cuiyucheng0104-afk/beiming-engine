// 绘制贴图花费审批的四个子命令（进程内跑 tools/film/cli.mjs 的 main，读 --json 信封），含后台任务端到端。
// 只用程序化后端（单价 0），不起浏览器：端到端前先在计划的会话目录里把绘制做完，后台任务里的绘制命令直接交回已有产物。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { main } from '../../tools/film/cli.mjs';
import { listJobs, waitJob } from '../../tools/film/lib/jobs.mjs';
import { listTools } from '../../tools/mcp/server.mjs';
import { sha256 } from '../../tools/lib/cli.mjs';
import { runPaint } from '../../tools/paint/cli.mjs';
import { createProvider } from '../../tools/paint/lib/provider.mjs';
import { openSession } from '../../tools/paint/lib/session.mjs';
import { cubeGlb, cubeMesh } from '../paint/fixtures/cube.mjs';
import { cpuScreens } from '../paint/fixtures/screens.mjs';
import { cleanupTestRoot, makeWork, ROOT } from './helpers.mjs';

export const BEIMING_TEST_SERIAL = '起后台任务和子进程，要等它结束';

const glb = cubeGlb();
const PAINT = ['--backend', 'procedural', '--views', '8', '--view-size', '64', '--atlas-size', '64', '--seed', '1'];
const WORKFLOW = { 1: { class_type: 'LoadImage', inputs: { image: '{{image}}' } }, 2: { class_type: 'Text', inputs: { text: '{{prompt}}' } } };
const works = [];
after(() => { for (const w of works) w.cleanup(); cleanupTestRoot(); });

function sink() {
  let text = '';
  return { stream: new Writable({ write(chunk, enc, done) { text += chunk; done(); } }), get text() { return text; } };
}

function env() {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('BEIMING_PAINT_') && k !== 'COMFY_URL') out[k] = v;
  return out;
}

async function film(argv) {
  const out = sink(), err = sink();
  const code = await main([...argv, '--json'], { stdout: out.stream, stderr: err.stream, env: env(), setExitCode: false });
  return { code, env: JSON.parse(out.text), stderr: err.text };
}

function newWork() {
  const w = makeWork('c');
  works.push(w);
  fs.mkdirSync(path.join(w.dir, 'models'));
  const model = path.join(w.dir, 'models', 'cube.glb');
  fs.writeFileSync(model, glb);
  return { ...w, model };
}

const repoCheck = () => spawnSync(process.execPath, [path.join(ROOT, 'tools/repo-check.mjs'), '--only', 'film.review-records,film.spend-approvals', '--json'],
  { cwd: ROOT, encoding: 'utf8', timeout: 120000 });

const w = newWork();
let planId, jobId;

test('01 paint-plan：程序化后端估算 0、不用审批，计划落在 out/paint-plans/，不建 approvals/ 和 review/', async () => {
  const r = await film(['paint-plan', w.dir, w.model, ...PAINT]);
  assert.equal(r.code, 0, r.stderr);
  const { plan, file } = r.env.data;
  assert.equal(plan.estimateUsd, 0);
  assert.equal(plan.approvalRequired, false);
  assert.equal(plan.unitUsd, 0);
  assert.equal(plan.model.sha256, sha256(glb));
  assert.equal(file, `out/paint-plans/${plan.id}.json`);
  assert.ok(fs.existsSync(path.join(w.dir, file)));
  assert.equal(fs.existsSync(path.join(w.dir, 'approvals')), false);
  assert.equal(fs.existsSync(path.join(w.dir, 'review')), false);
  planId = plan.id;
});

test('02 paint-plan：模型在仓库外、绘制命令的用法错都退出 2', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-cmd-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const outside = path.join(dir, 'cube.glb');
  fs.writeFileSync(outside, glb);
  const r = await film(['paint-plan', w.dir, outside, ...PAINT]);
  assert.equal(r.code, 2);
  assert.equal(r.env.error.code, 'usage.paint-model-outside');
  assert.equal((await film(['paint-plan', w.dir, w.model, '--backend', 'procedural', '--seed', '-1'])).code, 2);
});

test('03 paint-plan：用 AI 出图而作品没声明 AI 生成内容 → 退出 4', async () => {
  const v = newWork();
  const flow = path.join(v.dir, 'flow.json');
  fs.writeFileSync(flow, JSON.stringify(WORKFLOW));
  const raw = JSON.parse(fs.readFileSync(path.join(v.dir, 'film.json'), 'utf8'));
  fs.writeFileSync(path.join(v.dir, 'film.json'), JSON.stringify({ ...raw, aigc: { ...raw.aigc, contains: false } }, null, 2));
  const r = await film(['paint-plan', v.dir, v.model, '--backend', 'comfyui', '--workflow', flow]);
  assert.equal(r.code, 4, r.stderr);
  assert.equal(r.env.error.code, 'contract.paint-aigc');
});

test('04 paint-approve：缺原话 2、agent 自批 4、合格写审批单，规范检查跟着判', async () => {
  const base = ['paint-approve', w.dir, planId, '--max-spend-usd', '0'];
  assert.equal((await film([...base, '--source', '会话第 3 条'])).code, 2);
  const bad = await film([...base, '--quote', '可以画', '--source', '会话第 3 条', '--approver', 'Claude']);
  assert.equal(bad.code, 4);
  assert.equal(bad.env.error.code, 'contract.paint-approval-invalid');
  const ok = await film([...base, '--quote', '可以画', '--source', '会话第 3 条']);
  assert.equal(ok.code, 0, ok.stderr);
  const file = path.join(w.dir, ok.env.data.file);
  assert.match(ok.env.data.file, /^approvals\/spend-\d{4}-\d{2}-\d{2}\.json$/);
  assert.ok(fs.existsSync(file));
  assert.equal(fs.existsSync(path.join(w.dir, 'review')), false);
  const pass = repoCheck();
  assert.equal(pass.status, 0, pass.stdout.slice(0, 2000));
  const text = fs.readFileSync(file, 'utf8');
  try {
    const rec = JSON.parse(text);
    fs.writeFileSync(file, JSON.stringify({ ...rec, approver: { ...rec.approver, name: 'agent' } }));
    const fail = repoCheck();
    assert.equal(fail.status, 4);
    assert.ok(JSON.parse(fail.stdout).data.findings.some(f => f.rule === 'film.spend-approvals' && f.level === 'error'));
  } finally {
    fs.writeFileSync(file, text);
  }
});

test('05 端到端：会话已做完时 paint-act 在后台跑完、记下成败记忆、不建 review/', async () => {
  const plan = JSON.parse(fs.readFileSync(path.join(w.dir, 'out', 'paint-plans', `${planId}.json`), 'utf8'));
  const inputs = { mesh: sha256(glb), backend: 'procedural', workflow: null, prompt: '', negative: '', seed: 1, views: 8, viewSize: 64, atlasSize: 64 };
  const session = openSession(path.join(w.dir, ...plan.out.split('/')), { inputs, mesh: { file: 'cube.glb', bytes: glb.length }, createdAt: '2026-12-07T00:00:00.000Z' });
  try {
    const mesh = cubeMesh();
    await runPaint({ mesh, renderScreen: cpuScreens(mesh), provider: createProvider({ backend: 'procedural' }), session });
  } finally {
    session.release();
  }
  assert.equal(session.data.id, plan.session, '测试拼的会话输入要和命令行算的一致');
  const r = await film(['paint-act', w.dir, planId]);
  assert.equal(r.code, 0, r.stderr);
  jobId = r.env.data.jobId;
  assert.ok(jobId);
  assert.equal(r.env.data.calls, 0);
  const job = await waitJob(w.dir, jobId, { timeoutMs: 120000 });
  assert.equal(job.status, 'done', JSON.stringify(job.error));
  assert.equal(job.result.painted, 0);
  assert.equal(job.result.outputs.length, 3);
  assert.equal(job.result.aigc, false);
  const mem = JSON.parse(fs.readFileSync(path.join(w.dir, 'out', 'paint-memory.json'), 'utf8'));
  assert.equal(mem.schema, 'beiming-paint-memory/v1');
  assert.equal(fs.existsSync(path.join(w.dir, 'review')), false);
});

test('06 paint-status：列出计划、任务和会话', async () => {
  const r = await film(['paint-status', w.dir]);
  assert.equal(r.code, 0, r.stderr);
  const { plans, jobs, sessions, memory } = r.env.data;
  assert.ok(plans.some(p => p.id === planId && p.approvals.length === 1));
  assert.deepEqual(jobs.map(j => [j.jobId, j.status]), [[jobId, 'done']]);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].partial, false);
  assert.equal(memory.meshes, 1);
});

// 同一个立方体、JSON 块里多一项 asset.extras：仍是合法的 glTF 二进制，只是字节变了（末尾追加字节会让文件长度和头里写的对不上，成了坏模型）
function touchedGlb() {
  const jsonLen = glb.readUInt32LE(12);
  const doc = JSON.parse(glb.subarray(20, 20 + jsonLen).toString('utf8'));
  doc.asset.extras = { edited: 1 };
  let json = Buffer.from(JSON.stringify(doc));
  json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const bin = glb.subarray(20 + jsonLen);
  const head = Buffer.alloc(20);
  head.write('glTF', 0, 'latin1');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + json.length + bin.length, 8);
  head.writeUInt32LE(json.length, 12);
  head.write('JSON', 16, 'latin1');
  return Buffer.concat([head, json, bin]);
}

test('07 出计划之后改了模型：paint-act 退出 4，不起新任务', async () => {
  fs.writeFileSync(w.model, touchedGlb());
  const r = await film(['paint-act', w.dir, planId]);
  assert.equal(r.code, 4, r.stderr);
  assert.equal(r.env.error.code, 'contract.paint-plan-stale');
  assert.equal(listJobs(w.dir).length, 1);
});

test('08 MCP：暴露 paint-plan、paint-act、paint-status，不暴露 paint-approve', () => {
  const tools = listTools();
  const names = tools.map(t => t.name);
  for (const n of ['film_paint_plan', 'film_paint_act', 'film_paint_status']) assert.ok(names.includes(n), n);
  assert.ok(!names.includes('film_paint_approve'));
  assert.equal(tools.find(t => t.name === 'film_paint_plan').inputSchema.properties.model.format, 'path');
});
