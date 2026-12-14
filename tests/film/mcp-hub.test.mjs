// 北冥统一 MCP 命令中枢（tools/mcp/hub.mjs）测试：6 个工具（beiming_capabilities + 5 个 film_*）。
//   node --test tests/film/mcp-hub.test.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ALL_GROUPS, createHubSession, DEFAULT_GROUPS, parseGroups } from '../../tools/mcp/hub.mjs';
import { killTree } from '../../tools/film/lib/proc.mjs';

export const BEIMING_TEST_SERIAL = '拉起 stdio MCP 子进程并校验退出与清理';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HUB_BIN = path.join(ROOT, 'tools', 'mcp', 'hub.mjs');
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

const req = (id, method, params = {}) => ({ jsonrpc: '2.0', id, method, params });

function cleanApiEnv(base = process.env) {
  const env = { ...base };
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (upper === 'BEIMING_API_TOKEN' || upper === 'BEIMING_API_URL') delete env[key];
  }
  return env;
}

test('CLI --help 无副作用退出 0，非法 --only 返回退出码 2', () => {
  const help = spawnSync(process.execPath, [HUB_BIN, '--help'], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /用法/);
  assert.match(help.stdout, /退出码/);
  assert.match(help.stdout, /--only/);
  assert.doesNotMatch(help.stdout, /--include-api|forma|beiming_api/, '建模内核与 beiming/api 桥接已不在本仓库');

  const bad = spawnSync(process.execPath, [HUB_BIN, '--only', 'bogus', '--json'], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  assert.equal(bad.status, 2);
  const env = JSON.parse(bad.stdout);
  assert.equal(env.ok, false);
  assert.equal(env.exitCode, 2);
});

test('parseGroups 按环境变量与选项准确判定启用工具组', () => {
  assert.deepEqual([...ALL_GROUPS], ['capabilities', 'film']);
  assert.deepEqual(parseGroups({}), [...DEFAULT_GROUPS]);
  assert.deepEqual(parseGroups({ only: 'film' }), ['film']);
  assert.deepEqual(parseGroups({ only: 'capabilities,film' }), ['capabilities', 'film']);
  for (const gone of ['forma', 'api']) assert.throws(() => parseGroups({ only: gone }), /未知的工具组/);
});

test('默认模式：initialize、ping、6 个无冲突工具（严禁含 paint-approve）及错误码', { timeout: 30_000 }, async t => {
  const cleanEnv = cleanApiEnv();
  const hub = createHubSession({ root: ROOT, repoRoot: ROOT, env: cleanEnv });
  t.after(() => hub.close());

  const init = await hub.handleMessage(req(1, 'initialize', { capabilities: {} }));
  assert.deepEqual(init, {
    jsonrpc: '2.0',
    id: 1,
    result: {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'beiming', version: PKG_VERSION },
    },
  });
  assert.equal(await hub.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.deepEqual((await hub.handleMessage(req(2, 'ping'))).result, {});
  assert.equal((await hub.handleMessage(null)).error.code, -32600);
  assert.equal((await hub.handleMessage(req(3, 'unknown/method'))).error.code, -32601);
  assert.equal((await hub.handleMessage(req(4, 'tools/call', { name: 'no_such_tool' }))).error.code, -32602);

  const listed = await hub.handleMessage(req(5, 'tools/list'));
  const names = listed.result.tools.map(tool => tool.name);
  assert.equal(names.length, 6, JSON.stringify(names));
  assert.equal(new Set(names).size, 6, '工具名不得重名');
  assert.deepEqual(names, [
    'beiming_capabilities',
    'film_job_status',
    'film_job_cancel',
    'film_paint_plan',
    'film_paint_act',
    'film_paint_status',
  ]);
  for (const forbidden of ['film_paint_approve', 'paint_approve', 'paint-approve']) {
    assert.ok(!names.includes(forbidden), `MCP 不得暴露 ${forbidden}`);
  }
  // 已移出本仓库的建模内核与 beiming/api 工具名按未知工具处理
  for (const gone of ['forma_eval', 'beiming_api_guide']) {
    assert.equal((await hub.handleMessage(req(6, 'tools/call', { name: gone, arguments: {} }))).error.code, -32602, gone);
  }
  // --only 排除的组：工具名报 -32602
  const filmOff = createHubSession({ root: ROOT, repoRoot: ROOT, env: cleanEnv, only: 'capabilities' });
  t.after(() => filmOff.close());
  assert.equal((await filmOff.handleMessage(req(7, 'tools/call', { name: 'film_job_status', arguments: {} }))).error.code, -32602);
});

test('实时调用 beiming_capabilities、film 委托与审批拒答', { timeout: 30_000 }, async t => {
  const cleanEnv = cleanApiEnv();
  const hub = createHubSession({
    root: ROOT,
    repoRoot: ROOT,
    env: cleanEnv,
    collectCapabilities: async ({ probeLoopback }) => ({
      schemaVersion: 1,
      root: ROOT,
      probedLoopback: probeLoopback,
      canDo: [{ id: 'route.a-webgl', available: true }],
      cannotDo: [{ id: 'no-agent-self-approve' }],
      mcp: { recommended: 'node tools/mcp/hub.mjs' },
      summary: { ready: 1, total: 1 },
    }),
  });
  t.after(() => hub.close());

  // 1. beiming_capabilities 正常与非法参数
  const cap = await hub.handleMessage(req(10, 'tools/call', { name: 'beiming_capabilities', arguments: { probeLoopback: false } }));
  assert.equal(cap.result.isError, false);
  const capBody = JSON.parse(cap.result.content[0].text);
  assert.equal(capBody.schemaVersion, 1);
  assert.equal(capBody.probedLoopback, false);
  assert.equal((await hub.handleMessage(req(11, 'tools/call', { name: 'beiming_capabilities', arguments: { bogus: 1 } }))).error.code, -32602);

  // 2. film_paint_approve 显式拒答（严禁 agent 自批花钱）
  const approve = await hub.handleMessage(req(14, 'tools/call', { name: 'film_paint_approve', arguments: {} }));
  assert.equal(approve.result.isError, true);
  assert.equal(JSON.parse(approve.result.content[0].text).error.code, 'auth.human-approval-required');

  // 3. film_job_status 委托到 server.mjs（保留真实信封错误码）
  const job = await hub.handleMessage(req(15, 'tools/call', {
    name: 'film_job_status',
    arguments: { filmDir: '.', jobId: '00000000-0000-4000-8000-000000000000' },
  }));
  assert.equal(job.result.isError, true);
  assert.equal(JSON.parse(job.result.content[0].text).error.code, 'usage.no-such-job');
});

test('默认注入真实 tools/capabilities.mjs：返回完整能力清单且绝不泄漏令牌', { timeout: 60_000 }, async t => {
  const secret = 'bma_secret_do_not_leak_in_mcp_hub_123456';
  const hub = createHubSession({
    root: ROOT,
    repoRoot: ROOT,
    only: 'capabilities',
    env: { ...process.env, BEIMING_API_TOKEN: secret, BEIMING_API_URL: 'http://127.0.0.1:8787' },
  });
  t.after(() => hub.close());

  const res = await hub.handleMessage(req(16, 'tools/call', { name: 'beiming_capabilities', arguments: { probeLoopback: false } }));
  assert.equal(res.result.isError, false);
  const raw = res.result.content[0].text;
  assert.ok(!raw.includes(secret), 'MCP 响应绝不能泄漏 BEIMING_API_TOKEN 原文');
  const body = JSON.parse(raw);
  assert.equal(body.schemaVersion, 1);
  assert.ok(Array.isArray(body.canDo) && body.canDo.length >= 10);
  assert.ok(Array.isArray(body.cannotDo) && body.cannotDo.length >= 4);
  assert.equal(body.probedLoopback, false);
});

test('stdio 真实子进程端到端交互：并发查询、坏 JSON 报错与 stdin EOF 干净收尾', { timeout: 30_000 }, async t => {
  const cleanEnv = cleanApiEnv();
  const child = spawn(process.execPath, [HUB_BIN, '--only', 'capabilities,film'], {
    cwd: ROOT,
    env: cleanEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    timeout: 30_000,
    killSignal: 'SIGKILL',
  });
  let stderr = '';
  child.stdin.on('error', () => {});
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exitPromise = once(child, 'exit');
  exitPromise.catch(() => {});
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  t.after(async () => {
    try { rl.close(); } catch {}
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      await killTree(child.pid, { graceMs: 500, forceWaitMs: 1000 });
    }
    try { child.stdin?.destroy(); } catch {}
    try { child.stdout?.destroy(); } catch {}
    try { child.stderr?.destroy(); } catch {}
    child.unref?.();
    if (child.exitCode === null && child.signalCode === null) {
      let timer;
      try {
        await Promise.race([
          exitPromise,
          new Promise(r => { timer = setTimeout(r, 1000); timer.unref?.(); }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
  });

  const lines = rl[Symbol.asyncIterator]();
  child.stdin.write([req(1, 'initialize'), req(2, 'tools/list')].map(m => JSON.stringify(m)).join('\n') + '\n');
  const first = JSON.parse((await lines.next()).value);
  const second = JSON.parse((await lines.next()).value);
  const byId = new Map([[first.id, first], [second.id, second]]);
  assert.equal(byId.get(1).result.serverInfo.name, 'beiming', stderr);
  assert.equal(byId.get(2).result.tools.length, 6, stderr);

  // 坏 JSON 触发 -32700，进程继续服务
  child.stdin.write('{\n');
  const parseErr = JSON.parse((await lines.next()).value);
  assert.equal(parseErr.error.code, -32700, stderr);

  // stdin EOF 后进程干净退出
  child.stdin.end();
  assert.deepEqual(await exitPromise, [0, null], stderr);
});
