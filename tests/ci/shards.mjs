// CI 分片表：unit-matrix、render、windows-paths-matrix 三个矩阵各有哪几路、每路的参数，以及「测试域 → 分片」的归属。
// ci.yml 的三个矩阵不手写，统一取 fromJSON(needs.filter.outputs.plan).<矩阵>，由 ci-filter.mjs 调 planCi 按改动给出；
// workflows.test.mjs 守卫这张表不重不漏，shards.test.mjs 守卫 audio:python 二分与计划形状，ci-plan.test.mjs 守卫分流 0 漏检。增删分片、挪目录只改这里。
import { fileURLToPath } from 'node:url';
import { domainOf } from '../../tools/run-tests.mjs';
import { PIXEL_PATHS } from '../../tools/baseline/lib/git.mjs';
import { loadSets } from '../../tools/baseline/lib/sets.mjs';

// 一路分片：only = 显式认领的测试域（--only）；skip = 兜底片的 --skip 清单（没被任何一片认领的域自动落进来，不会漏）。
// setup_browser / require_caps 只有 render 用；shard 只用于 windows-paths-matrix（audio:python 域 a / b），
// 带 shard 的分片的 tests_args 只说明认领的域与类型，ci.yml 不直接展开它，而是由 tests/ci/shard-tests.mjs 按文件再分。
// windows 的 core 一路不跑测试（always：任何计划里都跑），needs_python 仅 windows-paths-matrix 使用。
function leg(part, { only, skip, extra_args, ...extra } = {}) {
  const base = only ? `--only ${only.join(',')}` : skip ? `--skip ${skip.join(',')}` : '';
  const tests_args = [base, extra_args].filter(Boolean).join(' ');
  return {
    part, skip: skip ?? [], domains: only ?? [], catchAll: Array.isArray(skip),
    tests_args,
    ...extra,
  };
}

// unit-matrix（托管 ubuntu-24.04，Node 22，不装浏览器与 FFmpeg）：tests-audio 加 --kind node 仅跑 Node 22 音频单测，
// 38 个 Python 3.12 音频文件由 render (tests-audio) 与 windows-paths (tests-audio-py-a / b) 双平台 100% 覆盖（消除 247s 双跑与重复下 FFmpeg）
export const UNIT_LEGS = [
  leg('tests-beiming', { only: ['beiming'] }),
  leg('tests-audio', { only: ['audio'], extra_args: '--kind node' }),
  leg('tests-media', { only: ['env', 'film'] }),
  leg('tests-rest', { skip: ['beiming', 'audio', 'env', 'film'] }),
];

const HEAVY = { setup_browser: true, require_caps: 'browser,ffmpeg,python' };
// render（Node 24，软件渲染）：按实测耗时降序排列（LPT scheduling 置顶最慢分片，消灭尾部排队）；
// 原 smoke 拆为独立并行的 golden（--only golden --golden-jobs 4）与 smoke（--only a,c,d-render,beiming --parallel 2），
// 其余 4 路只跑依赖浏览器或 FFmpeg 的媒体/渲染测试域，纯单测域在 unit-node24。
// beiming 域只剩 beiming/cards/ 一个目录（整域本机实跑约 2 秒，2026-12-14），不用浏览器与 FFmpeg，归 unit-node24，不再在这里分 a / b 两片。
export const RENDER_LEGS = [
  leg('golden', { always: true, setup_browser: true }),   // tests/ci/smoke-render.mjs --only golden --golden-jobs 4（只改测试文件时不跑）
  leg('smoke', { always: true, setup_browser: true }),    // tests/ci/smoke-render.mjs --only a,c,d-render,beiming（只改测试文件时不跑）
  leg('tests-engine', { only: ['engine', 'qa'], ...HEAVY }),
  leg('tests-render-env', { only: ['render', 'env'], ...HEAVY }),
  leg('tests-rest', { skip: ['beiming', 'audio', 'engine', 'qa', 'render', 'env', 'agent-layer', 'assets', 'ci', 'cli', 'dcc', 'governance', 'lab', 'pathtrace', 'routes'], ...HEAVY }),
  leg('tests-audio', { only: ['audio'], ...HEAVY }),
];

// windows-paths-matrix（Windows Server 2025）：core 只跑检查与路径编码（PR 阶段必跑），其余 9 路测试按 LPT 耗时降序置顶并合起来 = npm test。
// 按 windows-2025 实测耗时配平：
//   1) 原 tests-audio（约 487s）拆为 tests-audio-py-a / b（audio:python 按稳定 POSIX 路径奇偶交替二分，经 shard-tests.mjs 执行，装 FFmpeg）+ tests-audio-node（--only audio --kind node，不装 FFmpeg/字体，仍保留 Python 供 audio:qa/texts 调 engine.audio.qa）；
//   2) 将原 tests-rest 中零历史依赖的纯 Node 域（governance/lab/assets/pathtrace/routes）并入零 Python 分片 tests-api-prod（needs_python: false、浅克隆 fetch-depth: 1），并将需 Python 或演示字体的无历史域（cli/c-style/comp/style/site）迁入 tests-core-media（needs_python: true、已配字体子集与浅克隆），使 tests-rest（保留 --skip 兜底与 fetch-depth: 0 覆盖 ci/tools/golden）与 tests-core-media 均压进约 4–5 分钟；
//   3) 零 Python 依赖的纯 Node 分片（tests-api-prod、tests-offscreen）显式标 needs_python: false 跳过 setup-python 与 pip；其余分片显式 defaults 为 needs_python: true（Fail-Closed，避免 GHA 中 null == false 误跳 Python）。
const winLeg = (part, opts = {}) => leg(part, { needs_python: true, ...opts });
export const WINDOWS_LEGS = [
  winLeg('core', { always: true }),
  winLeg('tests-beiming', { only: ['beiming'] }),
  winLeg('tests-rest', { skip: ['audio', 'beiming', 'offscreen', 'agent-layer', 'engine', 'film', 'render', 'env', 'cli', 'c-style', 'comp', 'style', 'site', 'production', 'qa', 'governance', 'lab', 'assets', 'pathtrace', 'routes'] }),
  winLeg('tests-core-media', { only: ['engine', 'film', 'render', 'env', 'cli', 'c-style', 'comp', 'style', 'site'] }),
  winLeg('tests-audio-py-a', { only: ['audio'], extra_args: '--kind python', shard: 'a' }),
  winLeg('tests-audio-py-b', { only: ['audio'], extra_args: '--kind python', shard: 'b' }),
  winLeg('tests-offscreen', { only: ['offscreen'], needs_python: false }),
  winLeg('tests-api-prod', { only: ['production', 'qa', 'governance', 'lab', 'assets', 'pathtrace', 'routes'], needs_python: false }),
  winLeg('tests-audio-node', { only: ['audio'], extra_args: '--kind node' }),
  winLeg('tests-agent-layer', { only: ['agent-layer'] }),   // 原 tests-bench（beiming-bench + agent-layer），评测榜单移出仓库后只剩 agent-layer
];

// audio:python 域分片（Windows 矩阵）：按稳定 POSIX 路径排序后奇偶交替二分，避免前缀相近的重型文件扎堆同一片；
// 任意新加的 test_*.py 按路径序自动落入 a / b 之一，并集恒为全集（0 遗漏）、交集为空（0 重复）、输入顺序无关。
export function splitAudioPy(files) {
  const sorted = [...files].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const out = { a: [], b: [] };
  sorted.forEach((f, i) => out[i % 2 === 0 ? 'a' : 'b'].push(f));
  return out;
}

// 只改测试文件时只跑它所在的域与分片，前提是没有别的域的测试把它当数据读。下面两类改到一律全量：
// 源码目录里的自检（*selftest.test.mjs：会被别的测试当数据读），以及被别的域的测试按路径点名读的测试文件。
// ci-plan.test.mjs 按仓库真实的引用图核对：出现新的「被别的域读的测试文件」就红
export const TEST_ALWAYS_FULL_RE = /selftest\.test\.mjs$/i;
export const TESTS_READ_BY_OTHERS = ['engine/audio/test_audio.py', 'engine/look/look.test.mjs', 'lab/regress.test.mjs'];

// 金标准像素路径（单源读取 tools/baseline/lib/git.mjs 的 PIXEL_PATHS + tools/baseline/sets.json 全部页面与冻结页面路径）
const SETS_FILE = fileURLToPath(new URL('../../tools/baseline/sets.json', import.meta.url));
function loadGoldenPixelPaths() {
  const sets = loadSets(SETS_FILE);
  const out = new Set(PIXEL_PATHS);
  const addPage = p => { for (const r of [p?.dir, p?.template, p?.requires]) if (r && r !== '.') out.add(r); };
  for (const p of Object.values(sets.pages ?? {})) addPage(p);
  for (const a of Object.values(sets.annotations ?? {})) for (const fp of Object.values(a?.frozenFor ?? {})) addPage(fp);
  return Object.freeze([...out].sort());
}
export const GOLDEN_PIXEL_PATHS = loadGoldenPixelPaths();
export function isGoldenPixelPath(p) {
  if (typeof p !== 'string' || !p) return false;
  const lower = p.toLowerCase();
  return GOLDEN_PIXEL_PATHS.some(px => {
    const k = px.replace(/\/+$/, '').toLowerCase();
    return lower === k || lower.startsWith(`${k}/`);
  });
}

// 可分流区域：改到这里受控扩展名的文件（默认 .mjs/.js/.cjs/.py，.claude/skills/ 限 .md）只跑受影响的测试域。domains 是保守上界；
// golden 缺省 true（Fail-Closed），仅零直达/传递触及 GOLDEN_PIXEL_PATHS 的区域允许标 false。
// ci-plan.test.mjs 按仓库真实的静态引用图逐个区域核对 0 漏检，并守卫所有通向 pixelPaths 的路径绝不跳 golden。
// 不在表里的代码路径一律全量：根配置、工作流、共享脚本、tests/ 下的非测试文件、未知目录（含 beiming/ 下 cards/ 以外的新目录），以及 engine/ 整个目录——有跨引用或不确定就 Fail-Closed。
// engine/ 不进表有两个原因：页面在浏览器里加载这些模块，引用图看不到；engine/audio/ 还被出片链以 python -m engine.audio.voice / engine.audio.qa 调用，
// tests/offscreen、tests/style 等多个域的测试都会跑到它。
// tools：tests/tools/content.test.mjs 经内容总目录顺着路线模版的引用读到各路线目录
const ROUTE_COMMON_DOMAINS = ['assets', 'audio', 'beiming', 'c-style', 'ci', 'cli', 'env', 'film', 'governance', 'offscreen', 'production', 'qa', 'render', 'routes', 'style', 'tools'];
export const ROUTABLE = {
  'audio/': { domains: ['audio', 'env', 'film', 'production', 'render'], golden: true },
  // （style：tests/style/c14-craft.test.mjs 读风格卡；tools：tests/tools/content.test.mjs 经内容总目录读卡）
  'beiming/cards/': { domains: ['beiming', 'style', 'tools'], golden: false },
  'tools/offscreen/': { domains: ['ci', 'offscreen'], golden: false },
  'routes/a-webgl/': { domains: [...ROUTE_COMMON_DOMAINS, 'golden'].sort(), golden: true },
  'routes/b-native/': { domains: ROUTE_COMMON_DOMAINS, golden: false },
  'routes/d-pathtrace/': { domains: [...ROUTE_COMMON_DOMAINS, 'golden', 'pathtrace'].sort(), golden: false },
  '.claude/skills/': { domains: ['agent-layer'], fileRe: /\.md$/i, golden: false },
  'tools/repo-check/rules/agent/': { domains: ['agent-layer', 'c-style', 'env', 'golden', 'governance', 'production', 'style'], golden: false },
};

// 测试域（domains）→ 某个矩阵要跑的路：认领了这些域的每一片；有域没有任何一片认领、也不在兜底片的
// --skip 清单里（新域、纯单测域）时兜底片也跑；always 的路（windows 的 core）始终跑
export function legsFor(legs, domains) {
  const needRest = domains.some(d => !legs.some(l => l.domains.includes(d) || l.skip.includes(d)));
  return legs.filter(l => l.always || (l.catchAll ? needRest : l.domains.some(d => domains.includes(d))));
}

const MATRIX_KEYS = ['part', 'tests_args', 'setup_browser', 'require_caps', 'shard', 'needs_python'];
const matrixOf = legs => legs.map(l => Object.fromEntries(
  MATRIX_KEYS.filter(k => (k === 'needs_python' ? typeof l[k] === 'boolean' : Boolean(l[k]))).map(k => [k, l[k]]),
));   // 空值（core 的 tests_args）不进矩阵；needs_python 保留显式布尔值（false 也透传）
const gateOf = (prefix, legs) => legs.map(l => `${prefix} (${l.part})`).join('\n');

const SMOKE_PARTS = new Set(['smoke', 'golden']);

// 改动 → 三个矩阵的完整计划。full = 全量（push main、workflow_call、不可分流的改动、仓库变量 CI_FULL_ONLY）；
// testOnly = 只改了测试文件：冒烟出片与金标准与它无关，同时跳过 smoke 与 golden；
// needGolden = false（仅直接 PR 命中可分流区域且零路径影响 GOLDEN_PIXEL_PATHS 时）：跳过 golden、保留 smoke。分流出空矩阵退回全量
export function planCi({ full = false, domains = [], testOnly = false, needGolden = true } = {}) {
  const pick = legs => (full ? legs : legsFor(legs, domains));
  const unit = pick(UNIT_LEGS), windows = pick(WINDOWS_LEGS);
  const render = pick(RENDER_LEGS).filter(l => full || (testOnly ? !SMOKE_PARTS.has(l.part) : (needGolden || l.part !== 'golden')));
  if (!(unit.length && render.length && windows.length)) return planCi({ full: true });
  return {
    full, test_only: testOnly, need_golden: full ? true : (!testOnly && needGolden),
    unit: matrixOf(unit), render: matrixOf(render), windows: matrixOf(windows),
    unit_gate: gateOf('unit-shard', unit), render_gate: gateOf('render', render), windows_gate: gateOf('windows-paths', windows),
  };
}

export { domainOf };
