// 北冥仓库 · 统一 MCP 命令中枢（标准输入输出逐行 JSON-RPC 2.0）。
// 聚合：beiming_capabilities（只读能力自查）与 film_*（5 个制片/绘制/任务工具，严格排除 paint-approve），共 6 个工具。
// 用法：node tools/mcp/hub.mjs [--only <分组>]（不设 npm 脚本，避免 npm 横幅污染 stdio JSON-RPC）。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { ROOT } from '../film/lib/repo.mjs';
import { CliError, defineCommand, isMain, runCli } from '../lib/cli.mjs';
import { handleMessage as handleFilmMessage, listTools as listFilmTools } from './server.mjs';

export const ALL_GROUPS = Object.freeze(['capabilities', 'film']);
export const DEFAULT_GROUPS = ALL_GROUPS;

const PROTOCOL_VERSION = '2024-11-05';
const FORBIDDEN_APPROVE_TOOLS = new Set(['film_paint_approve', 'paint_approve', 'paint-approve']);

const CAPABILITIES_TOOL = Object.freeze({
  name: 'beiming_capabilities',
  description: '只读探测北冥仓库与当前机器的能力边界、可用路线、前置条件与 MCP 入口（默认即时离线，不发网络请求）',
  inputSchema: {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      probeLoopback: {
        type: 'boolean',
        description: '可选：探测本机回环 ComfyUI 连通性（默认 false）',
      },
    },
    additionalProperties: false,
  },
});

const failure = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const textResult = (payload, isError = false) => ({
  content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload) }],
  isError,
});

function readRepoVersion(repoRoot) {
  try {
    return JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version || '1.0.0';
  } catch {
    return '1.0.0';
  }
}

export function parseGroups({ only = null } = {}) {
  if (only !== null && only !== undefined && String(only).trim() !== '') {
    const items = String(only).split(',').map(s => s.trim()).filter(Boolean);
    if (!items.length) throw new CliError('usage.bad-argument', '--only 不能为空', { hint: `可选分组：${ALL_GROUPS.join(',')}` });
    const bad = items.filter(g => !ALL_GROUPS.includes(g));
    if (bad.length) throw new CliError('usage.bad-argument', `未知的工具组：${bad.join('、')}`, { hint: `可选分组：${ALL_GROUPS.join(',')}` });
    return [...new Set(items)];
  }
  return [...DEFAULT_GROUPS];
}

function paintApproveForbiddenResult() {
  return textResult({
    ok: false,
    error: {
      code: 'auth.human-approval-required',
      message: 'paint-approve 不允许通过 MCP 调用：批准花钱只能来自人类原话',
      hint: '请由人类在终端执行 npm run film -- paint-approve <作品目录> <计划号> --quote "<原话>" --source "<出处>" --reviewer "<审阅人>"',
    },
  }, true);
}

async function defaultCollectCapabilities(opts) {
  const mod = await import('../capabilities.mjs');
  return mod.collectCapabilities(opts);
}

/**
 * 创建一个统一 MCP 会话。
 * 可注入 collectCapabilities、env、repoRoot、root，便于离线单元测试与集成测试。
 */
export function createHubSession({
  root = process.cwd(),
  repoRoot = ROOT,
  env = process.env,
  groups = null,
  only = null,
  collectCapabilities = defaultCollectCapabilities,
} = {}) {
  const enabledGroups = groups ? [...groups] : parseGroups({ only });
  const version = readRepoVersion(repoRoot);

  async function listTools() {
    const out = [];
    const seen = new Set();
    const pushUnique = tool => {
      if (FORBIDDEN_APPROVE_TOOLS.has(tool.name)) return;
      if (seen.has(tool.name)) throw new Error(`MCP 工具名冲突：${tool.name}`);
      seen.add(tool.name);
      out.push(tool);
    };

    if (enabledGroups.includes('capabilities')) pushUnique(CAPABILITIES_TOOL);
    if (enabledGroups.includes('film')) {
      for (const tool of listFilmTools()) pushUnique(tool);
    }
    return out;
  }

  async function callCapabilitiesTool(args) {
    if (!isObject(args)) throw Object.assign(new Error('arguments 必须是对象'), { rpcCode: -32602 });
    for (const key of Object.keys(args)) {
      if (key !== 'probeLoopback') throw Object.assign(new Error(`未知参数：${key}`), { rpcCode: -32602 });
    }
    if (args.probeLoopback !== undefined && typeof args.probeLoopback !== 'boolean') {
      throw Object.assign(new Error('probeLoopback 必须是布尔值'), { rpcCode: -32602 });
    }
    const report = await collectCapabilities({
      root: repoRoot,
      probeLoopback: Boolean(args.probeLoopback),
      env,
    });
    return textResult(report, false);
  }

  async function callTool(name, rawArgs) {
    const args = rawArgs === undefined ? {} : rawArgs;
    if (!isObject(args)) return { rpcError: { code: -32602, message: 'arguments 必须是对象' } };
    if (FORBIDDEN_APPROVE_TOOLS.has(name)) return { result: paintApproveForbiddenResult() };

    if (name === CAPABILITIES_TOOL.name && enabledGroups.includes('capabilities')) {
      try { return { result: await callCapabilitiesTool(args) }; }
      catch (err) {
        if (err.rpcCode) return { rpcError: { code: err.rpcCode, message: err.message } };
        return { result: textResult({ ok: false, error: { code: 'failure.capabilities', message: err.message } }, true) };
      }
    }

    if (enabledGroups.includes('film') && listFilmTools().some(t => t.name === name)) {
      const res = await handleFilmMessage({
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
      }, { root });
      if (res?.error) return { rpcError: res.error };
      return { result: res.result };
    }

    return { rpcError: { code: -32602, message: `未知工具名称：${name}` } };
  }

  async function handleMessage(msg) {
    if (!isObject(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' ||
        (msg.id != null && !['string', 'number'].includes(typeof msg.id))) {
      return failure(null, -32600, '无效的 JSON-RPC 请求');
    }
    if (!Object.hasOwn(msg, 'id') || msg.method === 'notifications/initialized') return null;
    const { id, method, params = {} } = msg;
    if (!isObject(params)) return failure(id, -32602, '参数必须是对象');

    switch (method) {
      case 'initialize':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: 'beiming', version },
          },
        };
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list': {
        try {
          return { jsonrpc: '2.0', id, result: { tools: await listTools() } };
        } catch (err) {
          return failure(id, -32603, err.message);
        }
      }
      case 'tools/call': {
        if (typeof params.name !== 'string' || !params.name) {
          return failure(id, -32602, '缺少有效的工具名称');
        }
        const { result, rpcError } = await callTool(params.name, params.arguments);
        if (rpcError) return failure(id, rpcError.code, rpcError.message);
        return { jsonrpc: '2.0', id, result };
      }
      default:
        return failure(id, -32601, `未知方法：${method}`);
    }
  }

  // 没有子进程要清理；保留 close 让调用方（stdio 主循环与测试）的收尾写法不变
  async function close() {}

  return { enabledGroups, listTools, handleMessage, close };
}

export const hubCommand = defineCommand({
  name: 'beiming-mcp-hub',
  summary: '北冥统一 MCP 命令中枢：经标准输入输出聚合能力自查与制片任务/绘制（6 个工具）',
  usage: ['node tools/mcp/hub.mjs [--only <分组>]'],
  options: {
    only: { type: 'string', arg: '<分组>', describe: '仅启用逗号分隔的工具组：capabilities,film' },
  },
  exitCodes: {
    0: '输入流结束',
    2: '选项或工具组名不合法',
    130: '收到 SIGINT，已退出',
    143: '收到 SIGTERM，已退出',
  },
  examples: [
    'node tools/mcp/hub.mjs                              # 默认聚合 capabilities + film（6 个工具）',
    'node tools/mcp/hub.mjs --only film                  # 只启用制片工具组',
  ],
  async run(ctx) {
    const groups = parseGroups({ only: ctx.opts.only });
    const hub = createHubSession({ root: process.cwd(), repoRoot: ROOT, env: ctx.env, groups });
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    ctx.onCleanup(async () => {
      rl.close();
      await hub.close();
    });

    const pending = new Set();
    const send = response => {
      if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
    };

    try {
      for await (const line of rl) {
        if (!line.trim()) continue;
        let parsed;
        try {
          parsed = JSON.parse(line);
        } catch (err) {
          send(failure(null, -32700, err.message));
          continue;
        }
        const task = hub.handleMessage(parsed)
          .then(send, err => send(failure(parsed?.id ?? null, -32603, err.message)))
          .finally(() => pending.delete(task));
        pending.add(task);
      }
      await Promise.allSettled(pending);
    } finally {
      rl.close();
      await hub.close();
    }
  },
});

if (isMain(import.meta.url)) await runCli(hubCommand);
