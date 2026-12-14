#!/usr/bin/env node
// 北冥仓库 · 能力与边界自查（只读、零外部依赖、默认离线秒出结果）：
// 给人类与 agent 一张诚实的「能做什么 / 不能做什么 / 本机当前可用什么 / 入口命令」清单。
// 不在模块顶层同步读取仓库文件（兼容 tests/cli/contract.test.mjs 的沙盒目录结构）。
// B 路线（北冥原生 · BNE）不在本仓库运行：按 routes/routes.json 的 runsElsewhere 如实报告，不当成可修复的缺项。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from './env/lib/checks.mjs';
import { defineCommand, isMain, runCli, usageError } from './lib/cli.mjs';
import { readRegistry, runsElsewhereMessage } from './lib/routes.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DOMAINS = Object.freeze(['render', 'geometry3d', 'paint-dcc', 'audio', 'control-qa']);

const DEFAULT_COMFY_URL = 'http://127.0.0.1:8188';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const LOOPBACK_TIMEOUT_MS = 800;

const CANNOT_DO = Object.freeze([
  {
    id: 'no-cloud-hosting',
    boundary: '仅在本地工作站或自建 CI 离线运行，不提供云端托管渲染、云端队列或云端存储服务',
  },
  {
    id: 'no-interactive-60fps-gui',
    boundary: '不是 60fps 桌面拖拽剪辑器或交互式 3D 雕塑软件（npm run serve 仅作本机调片预览）',
  },
  {
    id: 'no-agent-self-approve',
    boundary: 'D08 三道创作闸门与 film paint-approve 花钱审批必须记录人类原话，所有 MCP 入口均刻意排除',
  },
  {
    id: 'no-internal-archive-reuse',
    boundary: 'cases/ 中 rights.clearance=internal 的归档与客户素材严禁复用到新作品或对外物料',
  },
  {
    id: 'no-native-route-here',
    boundary: 'B 路线（北冥原生 · BNE）的原生运行时与出片入口不在本仓库：只保留手册与模版，作品到 routes/routes.json 的 runsElsewhere 登记的仓库制作',
  },
]);

function tryReadJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function fileExists(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function dirExists(dirPath) {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function countFiles(dirPath, predicate) {
  if (!dirExists(dirPath)) return 0;
  let total = 0;
  const stack = [dirPath];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && entry.name !== 'node_modules' && entry.name !== '__pycache__') {
          stack.push(full);
        }
      } else if (entry.isFile() && predicate(entry.name, full)) {
        total += 1;
      }
    }
  }
  return total;
}

function extractVersion(text) {
  const m = /\b(\d+\.\d+(?:\.\d+)?)\b/.exec(String(text || ''));
  return m ? m[1] : null;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * 校验并规范化本机回环地址：仅放行 http:// 下的 127.0.0.1 / localhost / [::1]，
 * 拒绝任何外网或局域网地址，且不保留 URL 中的用户名或密码。
 */
export function parseLoopbackUrl(raw, fallbackUrl) {
  const candidate = isNonEmptyString(raw) ? raw.trim() : fallbackUrl;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, reason: 'invalid-url', endpoint: null };
  }
  if (parsed.protocol !== 'http:') {
    return { ok: false, reason: 'unsupported-protocol', endpoint: null };
  }
  const host = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(host)) {
    return { ok: false, reason: 'non-loopback', endpoint: null };
  }
  const bareHost = host.replace(/^\[|\]$/g, '');
  const safeHost = bareHost.includes(':') ? `[${bareHost}]` : bareHost;
  const port = parsed.port ? `:${parsed.port}` : '';
  const origin = `http://${safeHost}${port}`;
  return {
    ok: true,
    reason: null,
    origin,
    hostname: bareHost,
    port: parsed.port ? Number(parsed.port) : 80,
    basePath: parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, ''),
  };
}

function defaultHttpProbe(parsed, pathname, timeoutMs) {
  return new Promise(resolve => {
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.basePath}${pathname}`,
        method: 'GET',
        timeout: timeoutMs,
        headers: { accept: 'application/json' },
      },
      res => {
        res.resume();
        resolve({ reachable: true, statusCode: res.statusCode ?? null, error: null });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', err => {
      resolve({ reachable: false, statusCode: null, error: err?.code || err?.message || 'connect-failed' });
    });
    req.end();
  });
}

export async function probeLoopbackEndpoint(rawUrl, { defaultUrl, pathname = '/', timeoutMs = LOOPBACK_TIMEOUT_MS, probeHttp = null } = {}) {
  const parsed = parseLoopbackUrl(rawUrl, defaultUrl);
  if (!parsed.ok) {
    return {
      probed: false,
      reachable: false,
      skipped: parsed.reason,
      endpoint: null,
      statusCode: null,
    };
  }
  const probe = probeHttp ?? defaultHttpProbe;
  const result = await probe(parsed, pathname, timeoutMs);
  return {
    probed: true,
    reachable: Boolean(result?.reachable),
    skipped: null,
    endpoint: parsed.origin,
    statusCode: result?.statusCode ?? null,
  };
}

async function runLightweightChecks(root, env) {
  const spec = tryReadJson(path.join(root, 'tools', 'env', 'spec.json'));
  if (!spec) {
    return {
      specLoaded: false,
      node: { status: 'pass', found: process.versions.node },
      npm: { status: 'fail', found: 'spec-missing' },
      playwright: { status: 'fail', found: 'spec-missing' },
      headlessShell: { status: 'fail', found: 'spec-missing' },
      offscreenDeps: { status: 'info', found: 'spec-missing' },
      ffmpeg: { status: 'fail', found: 'spec-missing' },
      ffprobe: { status: 'fail', found: 'spec-missing' },
      python: { status: 'fail', found: 'spec-missing' },
      pathtrace: { status: 'info', found: 'spec-missing' },
      blender: { status: 'info', found: 'spec-missing' },
    };
  }
  const [nodeC, npmC, pwC, hsC, offC, ffRes, pyRes, ptC, blC] = await Promise.all([
    C.checkNode(spec),
    C.checkNpm(root),
    C.checkPlaywright(root, spec),
    C.checkHeadlessShell(root, spec, env),
    C.checkOffscreenDeps(root),
    C.checkFfmpeg(spec, env, { full: false }),
    C.checkPython(root, spec, { env, imports: false }),
    C.checkPathtrace(root, spec, { env, required: false }),
    C.checkBlender(root, spec, { env, required: false }),
  ]);
  const ffChecks = ffRes?.checks ?? [];
  const pyChecks = pyRes?.checks ?? [];
  return {
    specLoaded: true,
    node: nodeC,
    npm: npmC,
    playwright: pwC,
    headlessShell: hsC,
    offscreenDeps: offC,
    ffmpeg: ffChecks.find(c => c.id === 'ffmpeg.version') ?? { status: 'fail', found: null },
    ffprobe: ffChecks.find(c => c.id === 'ffprobe.version') ?? { status: 'fail', found: null },
    python: pyChecks.find(c => c.id === 'python.interpreter') ?? { status: 'fail', found: null },
    pathtrace: ptC,
    blender: blC,
  };
}

function routeDocMap(root) {
  const { raw: reg } = readRegistry(root);
  const map = new Map();
  if (Array.isArray(reg?.routes)) {
    for (const r of reg.routes) {
      if (typeof r?.id === 'string') map.set(r.id, r);
    }
  }
  return map;
}

function classifyStatus(requiredReady, optionalOrPartialReady) {
  if (requiredReady) return 'ready';
  if (optionalOrPartialReady) return 'partial';
  return 'unavailable';
}

function normalizeOnlyDomains(only) {
  if (!only || (Array.isArray(only) && only.length === 0)) return null;
  const raw = Array.isArray(only) ? only : String(only).split(',');
  const list = [...new Set(raw.flatMap(s => String(s).split(',')).map(s => s.trim()).filter(Boolean))];
  if (!list.length) return null;
  const bad = list.filter(d => !DOMAINS.includes(d));
  if (bad.length) {
    throw usageError(
      'bad-domain',
      `不认识的能力域：${bad.join('、')}`,
      `可用能力域：${DOMAINS.join(', ')}`,
    );
  }
  return new Set(list);
}

/**
 * 采集仓库能力与本机可用状态（纯数据函数，供 CLI 与统一 MCP 中枢复用）。
 * 所有路径输出均为仓库相对路径，绝不泄露本机绝对路径或任何令牌值。
 */
export async function collectCapabilities({
  root = ROOT,
  probeLoopback = false,
  env = process.env,
  only = null,
  checks = null,
  probeHttp = null,
} = {}) {
  const domainFilter = normalizeOnlyDomains(only);
  const envChecks = checks ?? await runLightweightChecks(root, env);
  const routes = routeDocMap(root);

  const ok = item => item?.status === 'pass';
  const nodeOk = ok(envChecks.node);
  const npmOk = ok(envChecks.npm);
  const pwOk = ok(envChecks.playwright);
  const browserOk = ok(envChecks.headlessShell);
  const offscreenDepsOk = ok(envChecks.offscreenDeps);
  const ffmpegOk = ok(envChecks.ffmpeg) && ok(envChecks.ffprobe);
  const pythonOk = ok(envChecks.python);
  const pathtraceOk = ok(envChecks.pathtrace);
  const blenderOk = ok(envChecks.blender);

  // 静态只读文件与元数据探测（全部惰性执行，容忍缺失目录如 contract 沙盒）
  const formModuleCount = countFiles(path.join(root, 'engine', 'form'), name => /\.(?:m?js)$/.test(name));
  const uvPlanPresent = fileExists(path.join(root, 'tools', 'plates', 'uv-plan.mjs'));
  const paintCliPresent = fileExists(path.join(root, 'tools', 'paint', 'cli.mjs'));
  const dccSyncPresent = fileExists(path.join(root, 'tools', 'dcc', 'sync.mjs'));
  const qaCliPresent = fileExists(path.join(root, 'tools', 'qa', 'cli.mjs'));
  const filmMcpPresent = fileExists(path.join(root, 'tools', 'mcp', 'server.mjs'));
  const hubMcpPresent = fileExists(path.join(root, 'tools', 'mcp', 'hub.mjs'));
  const pathtraceLock = tryReadJson(path.join(root, 'engine', 'pathtrace', 'runtime.lock.json'));

  // 环境变量配置状态（仅使用 tools/env/spec.json 已登记变量，且只导出布尔状态，绝不回显令牌或本机路径）
  const paintBackend = isNonEmptyString(env.BEIMING_PAINT_BACKEND) ? env.BEIMING_PAINT_BACKEND.trim() : 'comfyui';
  const paintLocalUrlRaw = isNonEmptyString(env.BEIMING_PAINT_LOCAL_URL)
    ? env.BEIMING_PAINT_LOCAL_URL
    : (isNonEmptyString(env.COMFY_URL) ? env.COMFY_URL : DEFAULT_COMFY_URL);
  const paintWorkflowConfigured = isNonEmptyString(env.BEIMING_PAINT_WORKFLOW);
  const dccBlenderConfigured = isNonEmptyString(env.BEIMING_DCC_BLENDER_BIN);
  const byoSfxConfigured = isNonEmptyString(env.BEIMING_SFX_CONFIG) || isNonEmptyString(env.BEIMING_SFX_ROOT);
  const sfxPolicy = isNonEmptyString(env.BEIMING_SFX_POLICY) ? env.BEIMING_SFX_POLICY.trim() : 'real_first';
  const sfxOffline = env.BEIMING_SFX_OFFLINE === '1' || env.BEIMING_SFX_OFFLINE === 'true';

  const comfyProbe = probeLoopback
    ? await probeLoopbackEndpoint(paintLocalUrlRaw, { defaultUrl: DEFAULT_COMFY_URL, pathname: '/system_stats', probeHttp })
    : null;

  const pageMissing = [];
  const pageFixes = [];
  if (!nodeOk) { pageMissing.push('node'); pageFixes.push('安装 Node.js >= 22'); }
  if (!npmOk) { pageMissing.push('npm.lock'); pageFixes.push('npm ci'); }
  if (!pwOk) { pageMissing.push('playwright.core'); pageFixes.push('npm ci'); }
  if (!browserOk) { pageMissing.push('browser.headless-shell'); pageFixes.push('npm run setup'); }
  if (!ffmpegOk) { pageMissing.push('ffmpeg'); pageFixes.push('安装 FFmpeg 7+ 与 ffprobe'); }
  const uniq = arr => [...new Set(arr)];

  const routeA = routes.get('a');
  const routeB = routes.get('b');
  const routeC = routes.get('c');
  const routeD = routes.get('d');

  const routeAMissing = [...pageMissing];
  const routeAStatus = classifyStatus(routeAMissing.length === 0, nodeOk && npmOk);

  const routeBElsewhere = runsElsewhereMessage(routeB);

  const routeCMissing = [...pageMissing];
  const routeCStatus = classifyStatus(routeCMissing.length === 0, nodeOk && npmOk);

  const routeDMissing = [];
  const routeDFixes = [];
  if (!pathtraceOk) {
    routeDMissing.push('pathtrace.runtime');
    routeDFixes.push('按 routes/d-pathtrace/README.md 安装路径追踪运行时并设置 BEIMING_PT_BIN');
  }
  if (!ffmpegOk) {
    routeDMissing.push('ffmpeg');
    routeDFixes.push('安装 FFmpeg 7+ 与 ffprobe');
  }
  const routeDStatus = classifyStatus(pathtraceOk && ffmpegOk, pathtraceOk);

  const offMissing = [];
  const offFixes = [];
  if (!offscreenDepsOk) {
    offMissing.push('offscreen.deps');
    offFixes.push('安装 webgpu / three-webgpu / @napi-rs/canvas 离屏依赖');
  }
  if (!ffmpegOk) {
    offMissing.push('ffmpeg');
    offFixes.push('安装 FFmpeg 7+ 与 ffprobe');
  }
  const offStatus = classifyStatus(offscreenDepsOk && ffmpegOk, offscreenDepsOk || (nodeOk && ffmpegOk));

  const meshReady = formModuleCount > 0;
  const meshMissing = meshReady ? [] : ['engine/form'];

  const paintProceduralReady = paintCliPresent && pwOk && browserOk;
  const paintMissing = [];
  const paintFixes = [];
  if (!paintCliPresent) paintMissing.push('tools/paint/cli.mjs');
  if (!pwOk) { paintMissing.push('playwright.core'); paintFixes.push('npm ci'); }
  if (!browserOk) { paintMissing.push('browser.headless-shell'); paintFixes.push('npm run setup'); }
  const paintStatus = classifyStatus(paintProceduralReady, paintCliPresent);

  const dccLiveReady = dccSyncPresent && (dccBlenderConfigured || blenderOk);
  const dccStatus = classifyStatus(dccSyncPresent, false);

  const audioMissing = [];
  const audioFixes = [];
  if (!pythonOk) { audioMissing.push('python.interpreter'); audioFixes.push('npm run setup'); }
  if (!ffmpegOk) { audioMissing.push('ffmpeg'); audioFixes.push('安装 FFmpeg 7+ 与 ffprobe'); }
  const audioStatus = classifyStatus(pythonOk && ffmpegOk, pythonOk || ffmpegOk);

  const controlStatus = qaCliPresent ? 'ready' : 'unavailable';

  const parsedComfyUrl = parseLoopbackUrl(paintLocalUrlRaw, DEFAULT_COMFY_URL);

  const allCanDo = [
    {
      id: 'route.a-webgl',
      domain: 'render',
      title: `${routeA?.brand ?? '北冥风格路线 · WebGL 三渲二'}（支持可选离屏 WebGPU）`,
      status: routeAStatus,
      available: routeAStatus === 'ready',
      missing: routeAMissing,
      entrypoints: ['npm run new -- a my-film', 'npm run film -- build films/my-film'],
      doc: routeA?.manual ?? null,
      fix: uniq(pageFixes),
    },
    {
      id: 'route.b-native',
      domain: 'render',
      // 不在本仓库运行：如实写明去哪里做，不给「缺项 / 修复」（本机装什么都补不上）
      title: routeBElsewhere
        ? `${routeB?.brand ?? '北冥原生 · BNE'}（不在本仓库运行：到 ${routeB.runsElsewhere.repository} 制作）`
        : `${routeB?.brand ?? '北冥原生 · BNE'}（路线登记表没有记它在哪里运行）`,
      status: 'unavailable',
      available: false,
      missing: [],
      details: {
        runsElsewhere: routeB?.runsElsewhere?.repository ?? null,
        note: routeBElsewhere,
      },
      entrypoints: [],
      doc: routeB?.manual ?? null,
      fix: [],
    },
    {
      id: 'route.c-style',
      domain: 'render',
      title: `${routeC?.brand ?? '北冥代码动画风格 · 86 式'}（页面代码动画与风格索引）`,
      status: routeCStatus,
      available: routeCStatus === 'ready',
      missing: routeCMissing,
      entrypoints: ['npm run c:styles -- find <关键词>', 'npm run new -- c my-film', 'npm run film -- build films/my-film'],
      doc: routeC?.manual ?? null,
      fix: uniq(pageFixes),
    },
    {
      id: 'route.d-pathtrace',
      domain: 'render',
      title: `${routeD?.brand ?? '北冥光追 · 物理路径追踪'}（硬件光追与 Compute BVH 回退）`,
      status: routeDStatus,
      available: routeDStatus === 'ready',
      missing: routeDMissing,
      details: {
        lockedVersion: pathtraceLock?.version ?? null,
        runtimeReady: pathtraceOk,
      },
      entrypoints: ['npm run new -- d my-film', 'npm run film -- build films/my-film'],
      doc: routeD?.manual ?? null,
      fix: uniq(routeDFixes),
    },
    {
      id: 'render.offscreen-webgpu',
      domain: 'render',
      title: 'Node + Dawn WebGPU 离屏出片与 TSL 管线（D12）',
      status: offStatus,
      available: offStatus === 'ready',
      missing: offMissing,
      details: {
        offscreenDepsReady: offscreenDepsOk,
        ffmpegReady: ffmpegOk,
      },
      entrypoints: ['npm run offscreen -- --help', 'npm run tsl:index:check'],
      doc: 'docs/offscreen/README.md',
      fix: uniq(offFixes),
    },
    {
      id: 'geometry.mesh-conditioning',
      domain: 'geometry3d',
      title: '程序化网格修复、碰撞凸包蒸馏与 UV 规划（engine/form + tools/plates）',
      status: meshReady ? 'ready' : 'unavailable',
      available: meshReady,
      missing: meshMissing,
      details: {
        moduleCount: formModuleCount,
        uvPlanAvailable: uvPlanPresent,
      },
      entrypoints: ['npm run plates:uv-plan -- --help', 'npm run policy:distill -- --help'],
      doc: 'engine/form/README.md',
      fix: [],
    },
    {
      id: 'paint.multiview',
      domain: 'paint-dcc',
      title: '多视角贴图绘制与投射质检（procedural 离线就绪，可选本机回环 ComfyUI）',
      status: paintStatus,
      available: paintStatus === 'ready',
      missing: paintMissing,
      details: {
        proceduralReady: paintProceduralReady,
        configuredBackend: paintBackend,
        comfyUrlLoopback: parsedComfyUrl.ok,
        comfyWorkflowConfigured: paintWorkflowConfigured,
        loopbackProbe: comfyProbe,
      },
      entrypoints: ['npm run paint -- --help', 'npm run film -- paint-plan --help', 'npm run qa -- projection --help'],
      doc: 'docs/CLI.md',
      fix: uniq(paintFixes),
    },
    {
      id: 'dcc.sync',
      domain: 'paint-dcc',
      title: 'Blender / Unreal 离线导入包同步（可选 --live blender 无头烘焙）',
      status: dccStatus,
      available: dccStatus === 'ready',
      missing: dccSyncPresent ? [] : ['tools/dcc/sync.mjs'],
      details: {
        offlineBundleReady: dccSyncPresent,
        blenderLiveReady: dccLiveReady,
        blenderVersion: blenderOk ? extractVersion(envChecks.blender?.found) : null,
        dccBlenderEnvConfigured: dccBlenderConfigured,
      },
      entrypoints: ['npm run dcc:sync -- --help'],
      doc: 'tools/dcc/README.md',
      fix: dccLiveReady ? [] : ['安装 Blender 5.2.3 或设置 BEIMING_DCC_BLENDER_BIN（仅 --live blender 需要）'],
    },
    {
      id: 'audio.deterministic-stack',
      domain: 'audio',
      title: '确定性声音管线（BYO FTS5 实录优先、audio.lock、拟音、配音与 audio:qa 硬门）',
      status: audioStatus,
      available: audioStatus === 'ready',
      missing: audioMissing,
      details: {
        pythonVersion: pythonOk ? extractVersion(envChecks.python?.found) : null,
        ffmpegVersion: ok(envChecks.ffmpeg) ? extractVersion(envChecks.ffmpeg?.found) : null,
        sfxPolicy,
        sfxOffline,
        byoSfxConfigured,
      },
      entrypoints: ['npm run audio:sfx -- --help', 'npm run audio:qa -- --help', 'npm run audio:build -- --help'],
      doc: 'engine/audio/README.md',
      fix: uniq(audioFixes),
    },
    {
      id: 'control.qa',
      domain: 'control-qa',
      title: '机器 QA 门与仓库规范检查（tools/qa、check:repo）',
      status: controlStatus,
      available: controlStatus === 'ready',
      missing: qaCliPresent ? [] : ['tools/qa/cli.mjs'],
      details: { qaCliPresent },
      entrypoints: ['npm run qa -- --help', 'npm run check:repo'],
      doc: 'docs/quality/QA-GATE.md',
      fix: [],
    },
  ];

  const canDo = domainFilter ? allCanDo.filter(item => domainFilter.has(item.domain)) : allCanDo;
  const summary = {
    ready: canDo.filter(item => item.status === 'ready').length,
    partial: canDo.filter(item => item.status === 'partial').length,
    unavailable: canDo.filter(item => item.status === 'unavailable').length,
    total: canDo.length,
  };

  const mcp = {
    recommended: 'node tools/mcp/hub.mjs',
    servers: [
      {
        name: 'beiming',
        command: 'node tools/mcp/hub.mjs',
        role: '统一命令中枢（6 个工具：beiming_capabilities + 5 个 film_*）',
        available: hubMcpPresent && filmMcpPresent,
      },
      {
        name: 'beiming-film',
        command: 'node tools/mcp/server.mjs',
        role: '5 个制片/绘制/后台任务工具（严格排除 paint-approve）',
        available: filmMcpPresent,
      },
    ],
  };

  return {
    schemaVersion: 1,
    capabilitiesVersion: '1.0',
    root: '.',
    host: {
      platform: process.platform,
      arch: process.arch,
      node: process.versions.node,
    },
    probedLoopback: Boolean(probeLoopback),
    summary,
    canDo,
    cannotDo: CANNOT_DO.map(item => ({ ...item })),
    mcp,
  };
}

export function formatCapabilitiesHuman(data) {
  const badge = { ready: 'READY  ', partial: 'PARTIAL', unavailable: 'UNAVAIL' };
  const mode = data.probedLoopback ? '含回环服务探测' : '离线快查';
  const lines = [
    `北冥仓库 · 能力与边界自查  ${data.host.platform} ${data.host.arch} · Node ${data.host.node} · ${mode}`,
    `总览：就绪 ${data.summary.ready} / 部分可用 ${data.summary.partial} / 未就绪 ${data.summary.unavailable}（共 ${data.summary.total} 项）`,
    '',
    '[能力与本机可用状态]',
  ];
  for (const item of data.canDo) {
    lines.push(`  ${badge[item.status] ?? item.status}  ${item.id.padEnd(26)} ${item.title}`);
    lines.push(`           入口: ${item.entrypoints.join(' | ')}  文档: ${item.doc}`);
    if (item.missing?.length) {
      lines.push(`           缺项: ${item.missing.join(', ')}${item.fix?.length ? `  修复: ${item.fix.join(' ; ')}` : ''}`);
    }
  }
  lines.push('', '[明确边界 / 不能做]');
  for (const item of data.cannotDo) {
    lines.push(`  - [${item.id}] ${item.boundary}`);
  }
  lines.push('', '[MCP 入口（客户端直接用 node 启动，不经 npm run）]');
  lines.push(`  推荐统一中枢: ${data.mcp.recommended}`);
  for (const s of data.mcp.servers) {
    const tag = s.available ? 'OK  ' : 'INFO';
    lines.push(`  ${tag}  ${s.name.padEnd(14)} ${s.command}`);
    lines.push(`        ${s.role}`);
  }
  return lines.join('\n');
}

const command = defineCommand({
  name: 'capabilities',
  summary: '只读速查北冥仓库的能力边界、本机运行时可用状态与统一入口（默认离线秒出）',
  usage: [
    'npm run capabilities',
    'npm run capabilities -- --json',
    'npm run capabilities -- --only render,geometry3d --json',
    'npm run capabilities -- --probe-loopback --json',
  ],
  options: {
    only: {
      type: 'list',
      split: ',',
      arg: '<域,…>',
      describe: `只看指定能力域（可选：${DOMAINS.join(', ')}）`,
    },
    'probe-loopback': {
      type: 'boolean',
      describe: '显式探测本机回环 ComfyUI 端口（仅限 127.0.0.1/localhost/[::1]，800ms 超时）',
    },
  },
  examples: [
    'npm run capabilities',
    'npm run capabilities -- --json',
    'npm run capabilities -- --only render,audio --json',
    'npm run capabilities -- --probe-loopback',
  ],
  async run(ctx) {
    const data = await collectCapabilities({
      root: ROOT,
      probeLoopback: Boolean(ctx.opts['probe-loopback']),
      env: ctx.env,
      only: ctx.opts.only?.length ? ctx.opts.only : null,
    });
    ctx.out(formatCapabilitiesHuman(data));
    return { exitCode: 0, data, outputs: [] };
  },
});

if (isMain(import.meta.url)) {
  await runCli(command);
}
