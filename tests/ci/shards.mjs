// CI 分片表：unit-matrix、render、windows-paths-matrix 三个矩阵各有哪几路、每路的参数，以及「测试域 → 分片」的归属。
// ci.yml 的三个矩阵不手写，统一取 fromJSON(needs.filter.outputs.plan).<矩阵>，由 ci-filter.mjs 调 planCi 按改动给出；
// workflows.test.mjs 守卫这张表不重不漏，shards.test.mjs 守卫 beiming 二分，ci-plan.test.mjs 守卫分流 0 漏检。增删分片、挪目录只改这里。
import { domainOf } from '../../tools/run-tests.mjs';

// 一路分片：only = 显式认领的测试域（--only）；skip = 兜底片的 --skip 清单（没被任何一片认领的域自动落进来，不会漏）。
// setup_browser / require_caps / shard 只有 render 用。shard 的两片（beiming 域 a / b）的 tests_args 只说明认领的域，ci.yml 不展开它：
// 这两片由 tests/ci/shard-tests.mjs 按文件再分。windows 的 core 一路不跑测试（always：任何计划里都跑）。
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
// 37 个 Python 3.12 音频文件由 render (tests-audio) 与 windows-paths (tests-audio) 双平台 100% 覆盖（消除 247s 双跑与重复下 FFmpeg）
export const UNIT_LEGS = [
  leg('tests-beiming', { only: ['beiming'] }),
  leg('tests-audio', { only: ['audio'], extra_args: '--kind node' }),
  leg('tests-media', { only: ['env', 'beiming-bench', 'film'] }),
  leg('tests-rest', { skip: ['beiming', 'audio', 'env', 'beiming-bench', 'film'] }),
];

const HEAVY = { setup_browser: true, require_caps: 'browser,ffmpeg,python' };
// render（Node 24，软件渲染）：按实测耗时降序排列（LPT scheduling 置顶最慢分片，消灭尾部排队）；
// 原 smoke 拆为独立并行的 golden（--only golden --golden-jobs 4）与 smoke（--only a,c,b,b-render,d-render,beiming --parallel 2），
// 其余 8 路只跑依赖浏览器或 FFmpeg 的媒体/渲染测试域，纯单测域在 unit-node24。
export const RENDER_LEGS = [
  leg('golden', { always: true, setup_browser: true }),   // tests/ci/smoke-render.mjs --only golden --golden-jobs 4（只改测试文件时不跑）
  leg('smoke', { always: true, setup_browser: true }),    // tests/ci/smoke-render.mjs --only a,c,b,b-render,d-render,beiming（只改测试文件时不跑）
  leg('tests-engine', { only: ['engine', 'qa'], ...HEAVY }),
  leg('tests-render-env', { only: ['render', 'env'], ...HEAVY }),
  leg('tests-beiming-b', { only: ['beiming'], shard: 'b', ...HEAVY }),
  leg('tests-rest', { skip: ['beiming', 'beiming-api', 'beiming-bench', 'audio', 'engine', 'qa', 'render', 'env', 'agent-layer', 'assets', 'ci', 'cli', 'governance', 'lab', 'pathtrace', 'routes'], ...HEAVY }),
  leg('tests-audio', { only: ['audio'], ...HEAVY }),
  leg('tests-beiming-api', { only: ['beiming-api'], ...HEAVY }),
  leg('tests-beiming-bench', { only: ['beiming-bench'], setup_browser: false, require_caps: 'ffmpeg,python' }),
  leg('tests-beiming-a', { only: ['beiming'], shard: 'a', ...HEAVY }),
];

// windows-paths-matrix（Windows Server 2025）：core 只跑检查与路径编码（PR 阶段必跑），其余六路测试合起来 = npm test。
// 按 windows-2025 实测耗时配平：audio 的 Python 组约 414 秒；原 tests-beiming（beiming + offscreen 约 464 秒）拆为 tests-beiming 与 tests-offscreen；
// tests-bench（beiming-bench + agent-layer）；原 tests-rest（约 443 秒）拆出无完整历史依赖的 engine/film/render/env 为 tests-core-media，
// 其余各域（含需完整历史的 tools 与 golden）留在 tests-rest 兜底并保持 fetch-depth: 0
export const WINDOWS_LEGS = [
  leg('core', { always: true }),
  leg('tests-audio', { only: ['audio'] }),
  leg('tests-beiming', { only: ['beiming'] }),
  leg('tests-offscreen', { only: ['offscreen'] }),
  leg('tests-bench', { only: ['beiming-bench', 'agent-layer'] }),
  leg('tests-core-media', { only: ['engine', 'film', 'render', 'env'] }),
  leg('tests-rest', { skip: ['audio', 'beiming', 'offscreen', 'beiming-bench', 'agent-layer', 'engine', 'film', 'render', 'env'] }),
];

// beiming 域分片：按一级子目录分两片。BEIMING_WEIGHT 是 main 一次实跑里各目录的串行耗时之和（秒，Node 组并发约 3 路）：
// a 片 694 秒（最长单文件 m1a-cards 324 秒是它的墙钟下限）、b 片 724 秒（含串行名单的 6 个文件 77 秒），两片墙钟都在 5 到 6 分钟。
// 没列到的新目录落 b，不会漏；shards.test.mjs 用这份耗时核平衡，出现没登记的目录会红：挪目录、记下耗时后再改这里。
export const BEIMING_WEIGHT = { cards: 613.2, comp: 279.1, sources: 274.1, jobs: 97.1, calib: 81.0, kernel: 26.7, verify: 21.0, observe: 18.8, host: 6.2, infer: 1.1, crew: 0.1, harvest: 0.1 };
export const BEIMING_SPLIT = { a: ['cards', 'calib'] };
export const beimingHalf = file => (BEIMING_SPLIT.a.includes(file.split('/')[1]) ? 'a' : 'b');
export function splitBeiming(files) {
  const out = { a: [], b: [] };
  for (const f of files) out[beimingHalf(f)].push(f);
  return out;
}

// 只改测试文件时只跑它所在的域与分片，前提是没有别的域（或 beiming 另一片）的测试把它当数据读。下面两类改到一律全量：
// 源码目录里的自检（*selftest.test.mjs：beiming/kernel、beiming/api 的测试会读它们），以及 tests/ci/run-tests.test.mjs 按路径点名的几个测试文件。
// ci-plan.test.mjs 按仓库真实的引用图核对：出现新的「被别的域读的测试文件」就红
export const TEST_ALWAYS_FULL_RE = /selftest\.test\.mjs$/i;
export const TESTS_READ_BY_OTHERS = ['beiming/api/api.test.mjs', 'beiming/bench/exam.test.mjs', 'beiming/cards/m1a-cards.test.mjs', 'engine/audio/test_audio.py', 'engine/look/look.test.mjs', 'lab/regress.test.mjs'];

// 可分流区域：改到这里的代码文件（.mjs / .js / .cjs / .py）只跑受影响的测试域。domains 是保守上界；halves 是 beiming 域受影响的片
// （缺省两片）。ci-plan.test.mjs 按仓库真实的引用图逐个区域核对，表里少一个域、少一片就红。
// 不在表里的代码路径一律全量：根配置、工作流、共享脚本、tests/ 下的非测试文件、未知目录，以及 engine/ 整个目录——有跨引用或不确定就 Fail-Closed。
// engine/ 不进表有两个原因：页面在浏览器里加载这些模块，引用图看不到；engine/audio/ 还被出片链以 python -m engine.audio.voice / engine.audio.qa 调用，
// tests/native、tests/offscreen、tests/style、beiming/jobs 的测试都会跑到它（ci-plan.test.mjs 按引用图算出来 12 个域）。
export const ROUTABLE = {
  'audio/': { domains: ['audio', 'env', 'film', 'production', 'render'] },
  'beiming/api/': { domains: ['beiming', 'beiming-api', 'ci', 'env', 'style'] },
  'beiming/jobs/': { domains: ['beiming', 'beiming-api', 'beiming-bench', 'ci', 'cli', 'env', 'offscreen', 'style', 'tools'] },
  'beiming/calib/': { domains: ['beiming', 'ci'] },
  'beiming/infer/': { domains: ['beiming'], halves: ['b'] },
};

// 测试域（domains）与 beiming 分片（halves：null = 两片都跑）→ 某个矩阵要跑的路：认领了这些域的每一片；有域没有任何一片认领、也不在兜底片的
// --skip 清单里（新域、纯单测域）时兜底片也跑；beiming 两片按 halves 收窄；always 的路（windows 的 core）始终跑
export function legsFor(legs, domains, halves = null) {
  const needRest = domains.some(d => !legs.some(l => l.domains.includes(d) || l.skip.includes(d)));
  return legs.filter(l => l.always || (l.catchAll ? needRest
    : l.domains.some(d => domains.includes(d)) && (!l.shard || !halves || halves.includes(l.shard))));
}

const MATRIX_KEYS = ['part', 'tests_args', 'setup_browser', 'require_caps', 'shard'];
const matrixOf = legs => legs.map(l => Object.fromEntries(MATRIX_KEYS.filter(k => l[k]).map(k => [k, l[k]])));   // 空值（core 的 tests_args）不进矩阵
const gateOf = (prefix, legs) => legs.map(l => `${prefix} (${l.part})`).join('\n');

const SMOKE_PARTS = new Set(['smoke', 'golden']);

// 改动 → 三个矩阵的完整计划。full = 全量（push main、workflow_call、不可分流的改动、仓库变量 CI_FULL_ONLY）；
// testOnly = 只改了测试文件：冒烟出片与金标准与它无关，同时跳过 smoke 与 golden。分流出空矩阵说明表配错了，退回全量
export function planCi({ full = false, domains = [], halves = null, testOnly = false } = {}) {
  const pick = legs => (full ? legs : legsFor(legs, domains, halves));
  const unit = pick(UNIT_LEGS), windows = pick(WINDOWS_LEGS), render = pick(RENDER_LEGS).filter(l => !(testOnly && SMOKE_PARTS.has(l.part)));
  if (!(unit.length && render.length && windows.length)) return planCi({ full: true });
  return {
    full, test_only: testOnly,
    unit: matrixOf(unit), render: matrixOf(render), windows: matrixOf(windows),
    unit_gate: gateOf('unit-shard', unit), render_gate: gateOf('render', render), windows_gate: gateOf('windows-paths', windows),
  };
}

export { domainOf };
