// 执行器注册表（帧源接口契约 3.1、3.5）：哪些帧源名可以用、执行器摘要的写法、内建帧源（three、blender、core）的驱动，
// 以及进程外的外部帧源插件（ext.<名字>）的驱动。上层（api/pipeline.mjs）只向注册表要驱动，不直接 import 某个帧源；
// 镜头条目写了没登记的帧源名时整条链路报 contract.unknown-source。
// 进程外协议：JSON lines。一行一个请求 { id, op, ...参数 }，一行一个响应 { id, ok, result | error: { code, message } }；
// op 有 caps、open（带出 manifest）、render、query、close。stdin 关闭（EOF）后插件必须自己退出。
// 子进程只拿到环境白名单里的变量（Windows 另加系统必需的几个，见 WINDOWS_INHERITED_ENV）；一行回包按字节累计、超限立即判坏；
// 每个请求有单调时钟的时限，超时杀整棵进程树。
// 每次 start() 起一个自己的插件进程、交回一个独立的句柄；一个句柄的 stop 只结束它自己那一个进程（别的池、别的代都不受影响）；
// 同一个池里的并发去重由上层 sourcePool 按槽做。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';
import { checks as contractChecks, isRequestableOutput, layerComponentsOf } from '../kernel/contracts/source/check.mjs';
import { structureProblems } from '../kernel/contracts/source/structure.mjs';
import { startSource as startPage } from '../host/page/host.mjs';
import { caps as blenderCaps } from './blender/caps.mjs';
import { planRender as planBlender, startSource as startBlender } from './blender/host.mjs';
import { sourceKey as coreSourceKey } from './core/chassis/build.mjs';
import { caps as coreCaps } from './core/caps.mjs';
import { findRenderer, packDir, planRender as planCore, startSource as startCore } from './core/source.mjs';
import { caps as threeCaps } from './three/caps.mjs';
import { SourceError } from './three/hosts.mjs';
import { planRender as planThree } from './three/plan.mjs';

/** 帧源名：内建的四个加 ext.<名字>（小写字母或数字开头，后面可以带连字符） */
const SOURCE_NAME_RE = /^(?:three|blender|core|legacy-page|ext\.[a-z0-9][a-z0-9-]*)$/;
/** 执行器摘要（契约 3.4，通用口径「哈希」） */
const EXECUTOR_DIGEST_RE = /^sha256:[a-f0-9]{64}$/;
const POOLS = ['graphics', 'infer', 'media'];
const LANES = ['interactive-warm', 'batch-spot'];
const IPC_KEYS = ['name', 'command', 'args', 'envAllowlist', 'cwd', 'maxWallMs', 'maxLineBytes', 'stopTimeoutMs', 'pool', 'lanes', 'planRender', 'caps'];
const IPC_DEFAULTS = { maxWallMs: 30_000, maxLineBytes: 8 * 1024 * 1024, stopTimeoutMs: 5_000 };
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MS_MAX = 2_147_483_647;
const TIERS = ['draft', 'final'];
/** 层引用里哈希的写法（通用口径「哈希」；层文件内容按字节算 SHA-256） */
const LAYER_HASH_RE = /^sha256:[a-f0-9]{64}$/;
// 握手时和登记的能力声明逐项比的键：出帧计划、帧缓存键和握手义务都从这几项来，对不上就是登记的和真跑的不是同一个执行器
const HANDSHAKE_KEYS = ['conformance', 'granularity', 'determinism', 'randomAccess', 'outputs', 'executorDigest', 'draft', 'final'];
const STDERR_TAIL_BYTES = 64 * 1024;
const HASH_CHUNK_BYTES = 1024 * 1024;

const plain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const show = (v) => JSON.stringify(v) ?? String(v);
const bad = (message) => new SourceError('usage.bad-argument', message);
const broken = (message) => new SourceError('failure.source-worker', message);
/** 显式写了 null 不能被 ?? 当成没写、悄悄退回默认值（和 three/plan.mjs 的 given 同一个判法）；what 是报错里点名的参数 */
const given = (obj, key, what) => {
  if (obj != null && Object.hasOwn(obj, key) && obj[key] === null) throw bad(`${what} 不能是 null`);
  return obj?.[key];
};
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const digestOf = (value) => `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
/** 层文件的位置：工作区里的相对路径，正斜杠分隔，不带盘符、不带 ..、不含控制字符（反斜杠、冒号连同控制字符一起拒：层文件名里用不上它们） */
const isRelativeFile = (file) => typeof file === 'string' && file.length > 0 && !/[\\:]/.test(file) && ![...file].some((ch) => ch.charCodeAt(0) < 0x20) && file.split('/').every((segment) => segment !== '' && segment !== '..');

export const isValidSourceName = (name) => typeof name === 'string' && SOURCE_NAME_RE.test(name);
export const isValidExecutorDigest = (value) => typeof value === 'string' && EXECUTOR_DIGEST_RE.test(value);

/**
 * Windows 上 libuv 保证这 11 个环境变量：传给子进程的环境块里没有，就从父进程补上（winsock 没有 SYSTEMROOT 起不来，有的 API 读 TEMP）。
 * 驱动自己把它们显式传下去，子进程拿到什么就完全由这层白名单决定，不靠 libuv 在背后补。
 */
export const WINDOWS_INHERITED_ENV = Object.freeze(['HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'PATH', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'USERDOMAIN', 'USERNAME', 'USERPROFILE', 'WINDIR']);

// 错误码表只读一次：插件报上来的错误码不在表里的，不原样往外传
let registeredCodes = null;
const isRegisteredCode = (code) => {
  registeredCodes ??= new Set(JSON.parse(readFileSync(new URL('../kernel/contracts/errors/errors.json', import.meta.url), 'utf8')).codes.map((c) => c.code));
  return typeof code === 'string' && registeredCodes.has(code);
};

// 帧源登记表（契约 3.4、3.9）只读一次：F15 拿它当上限
let sourceTable = null;
const sourceRegistry = () => (sourceTable ??= JSON.parse(readFileSync(new URL('../kernel/contracts/source/source.json', import.meta.url), 'utf8')).sources);

/**
 * 驱动的执行器摘要：能力声明里带的优先（写对了才认），没有就看驱动的静态元数据（内建的 three、blender 走后者）；
 * 两样都没有或者都不成形就是 undefined。第二个参数是已经取到的能力声明（没传、或者不是对象时自己调 driver.caps() 取）。
 */
export const executorDigestOf = (driver, caps) => {
  const declared = plain(caps) ? caps : driver?.caps?.();
  if (isValidExecutorDigest(declared?.executorDigest)) return declared.executorDigest;
  return isValidExecutorDigest(driver?.executorDigest) ? driver.executorDigest : undefined;
};

/**
 * 能力声明合不合契约：登记时、握手时用同一套。先看结构：照 caps.schema.json 原样判（必填项、值域、嵌套结构一处不抄），
 * 外加进程外驱动自己的两条（id 和登记的一致、只接按帧交）；结构不合法时条文没法判（F15 读 hosts、F28 读 outputs），到此为止。
 * 结构合法再把 F4、F15、F28、F29、F30、F31 的条文逐条过一遍（消息照 check.mjs 的原文），返回问题清单，空数组是没问题。
 */
const capsProblems = (caps, name) => {
  if (!plain(caps)) return [`能力声明不是一个对象，是 ${show(caps)}`];
  const out = [];
  if (caps.id !== name) out.push(`能力声明的 id 是 ${show(caps.id)}，登记的是 ${name}`);
  if (caps.granularity !== 'frame') out.push(`进程外驱动只接按帧交的帧源，granularity 是 ${show(caps.granularity)}`);
  const structure = structureProblems('caps.schema.json', caps);
  if (structure.length) return [...out, ...structure];
  for (const id of ['F4', 'F15', 'F28', 'F29', 'F30', 'F31']) out.push(...contractChecks[id](caps, { registries: { source: { sources: sourceRegistry() } } }));
  return out;
};

/**
 * Windows 上从进程表里认出插件的那一棵（纯函数，sweep 用）：table 是 { id, parent, born } 的数组，born 是进程创建时刻的 epoch 毫秒；
 * root 是插件的 pid，window 是 { bornMs, spawnedMs, diedMs }（起它之前、之后和它退出的时刻，没退出时 diedMs 是 null）。
 * pid 退出后可能被别的进程拿去用，所以一律按创建时刻认：根 pid 上恰好一个进程、创建时刻落在 [bornMs − 100, spawnedMs + 100] 的才是插件，
 * diedMs 有了之后根 pid 上的进程一律不认。直接子进程：父 pid 是插件、创建时刻不早于插件的创建时刻（插件已经退出、它的创建时刻认不得时：不早于 bornMs − 100），
 * 并且不晚于它的退出时刻（没退出就是现在）；更深的后代：父进程已经认下、并且不早于父进程的创建时刻（后代都晚于自己的父进程，不留容差）。
 * 插件还没退出又认不出根（pid 上没进程、或创建时刻不在窗口里）时父子关系无从核实，返回 null。
 * 返回的是认下的那几个进程（含认出的根），认出的后代不剩才是核实通过。
 */
export const descendantsOf = (table, root, { bornMs, spawnedMs, diedMs }) => {
  const born = new Map(); // pid → 创建时刻，只放认下的
  if (diedMs === null) {
    const top = table.filter((p) => p.id === root);
    if (top.length !== 1 || top[0].born < bornMs - 100 || top[0].born > spawnedMs + 100) return null;
    born.set(root, top[0].born);
  }
  const hi = diedMs ?? Date.now();
  // 直接子进程创建时刻的下界：插件还在就是它自己的创建时刻；它已经退出（pid 可能被别的进程拿去用过）、创建时刻认不得时，是起它之前 100 毫秒
  const rootFloor = born.has(root) ? born.get(root) : bornMs - 100;
  let before;
  do {
    before = born.size;
    for (const p of table) {
      if (born.has(p.id)) continue;
      if (p.parent === root) {
        if (p.born >= rootFloor && p.born <= hi) born.set(p.id, p.born);
      } else if (born.has(p.parent) && p.born >= born.get(p.parent)) born.set(p.id, p.born);
    }
  } while (born.size !== before);
  return table.filter((p) => born.has(p.id));
};

/**
 * Windows 上枚举进程表的 PowerShell 脚本（sweepDescendants 用），每行交回 `pid|父pid|创建时刻的 epoch 毫秒`；查不到就交一行 `ERROR=…` 并以非零码退出（核实不了，Fail-Closed）。
 * 用内置的 [wmisearcher] 直连 WMI、只要这三列：不加载 CimCmdlets 模块，也不 Add-Type（Get-CimInstance 在并发负载下光冷启模块、拉全部属性就要几秒，打穿 stop 的 5 秒预算）。
 * CreationDate 是 WMI 的 DMTF 时间串，转成本地时间再换成 UTC；读不到创建时刻的进程认不了，不列。
 */
export const WINDOWS_PROCESS_LISTING = [
  '$ErrorActionPreference = "Stop"',
  '$epoch = New-Object DateTime 1970, 1, 1, 0, 0, 0, ([DateTimeKind]::Utc)',
  '$searcher = [wmisearcher]"SELECT ProcessId, ParentProcessId, CreationDate FROM Win32_Process"',
  'try {',
  '  foreach ($p in $searcher.Get()) {',
  '    $cd = $p["CreationDate"]',
  '    if ($cd -is [string]) { $cd = [System.Management.ManagementDateTimeConverter]::ToDateTime($cd) }',
  '    if ($cd -isnot [datetime]) { continue }',
  '    "{0}|{1}|{2}" -f $p["ProcessId"], $p["ParentProcessId"], [long](($cd.ToUniversalTime() - $epoch).TotalMilliseconds)',
  '  }',
  '} catch { Write-Output "ERROR=$($_.Exception.Message)"; exit 1 } finally { $searcher.Dispose() }',
].join('\n');

/**
 * 解析 WINDOWS_PROCESS_LISTING 的回包（纯函数）：每行 `pid|父pid|创建时刻的 epoch 毫秒`，交回 { id, parent, born } 的数组。
 * 报错行（`ERROR=`）或有一行解析不了就是核实不了，返回 null，不把解析不了的回包当成进程表。
 */
export const parseWindowsListing = (out) => {
  if (typeof out !== 'string' || out.includes('ERROR=')) return null;
  const table = out.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => line.match(/^(\d+)\|(\d+)\|(-?\d+)$/));
  return table.some((m) => m === null) ? null : table.map((m) => ({ id: Number(m[1]), parent: Number(m[2]), born: Number(m[3]) }));
}

const WARM = { started: 0, done: false, ms: 'n/a' };

const checkLanes = (lanes) => {
  if (!Array.isArray(lanes) || !lanes.length || new Set(lanes).size !== lanes.length || lanes.some((lane) => !LANES.includes(lane))) {
    throw bad(`lanes 必须是 ${LANES.join('、')} 里不重复的至少一项，给的是 ${show(lanes)}`);
  }
};

/**
 * 执行器注册表。driver 是 { name, pool, lanes, executorDigest?, caps(), planRender(), start(), ...驱动自己的东西 }：
 * pool 是显卡、推理、媒体三类资源池之一，lanes 是它服务的通道（交互预热、批量点渲），start() 起一个帧源、返回 { caps, open, stop }。
 * 类型、值域不对报 usage.bad-argument；帧源名不合法、重复登记、摘要不成形报 contract.bad-value；
 * 取没登记的帧源名报 contract.unknown-source。
 */
export function createExecutorRegistry(initialDrivers = []) {
  if (!Array.isArray(initialDrivers)) throw bad(`初始驱动要是数组，给的是 ${show(initialDrivers)}`);
  const drivers = new Map();
  const registry = {
    register(driver) {
      if (!plain(driver)) throw bad(`帧源驱动必须是普通对象，给的是 ${show(driver)}`);
      const { name, pool, lanes } = driver;
      if (!isValidSourceName(name)) throw new SourceError('contract.bad-value', `帧源名 ${show(name)} 不合法：内建的四个，或 ext. 加小写字母、数字、连字符`);
      if (drivers.has(name)) throw new SourceError('contract.bad-value', `帧源 ${name} 已经登记过，先 unregister 再换驱动`);
      if (!POOLS.includes(pool)) throw bad(`帧源 ${name} 的 pool 只能是 ${POOLS.join('、')}，给的是 ${show(pool)}`);
      checkLanes(lanes);
      for (const key of ['caps', 'planRender', 'start']) {
        if (typeof driver[key] !== 'function') throw bad(`帧源 ${name} 的 ${key} 必须是函数`);
      }
      if (driver.executorDigest !== undefined && !isValidExecutorDigest(driver.executorDigest)) {
        throw new SourceError('contract.bad-value', `帧源 ${name} 的 executorDigest 必须是 sha256: 加 64 位小写十六进制，给的是 ${show(driver.executorDigest)}`);
      }
      // 存的是浅拷贝，lanes 另存一份冻结的：拿到手的东西改不动注册表里的驱动
      drivers.set(name, Object.freeze({ ...driver, lanes: Object.freeze([...lanes]) }));
      return registry;
    },
    unregister: (name) => drivers.delete(name),
    has: (name) => drivers.has(name),
    get(name) {
      const driver = drivers.get(name);
      if (!driver) throw new SourceError('contract.unknown-source', `帧源 ${show(name)} 没有在执行器注册表里登记（已登记：${[...drivers.keys()].sort().join('、') || '无'}）`);
      return driver;
    },
    /** 匹配的驱动按帧源名排序，每项是驱动的浅拷贝（不可变，lanes 也是冻结的），改它不影响注册表 */
    list({ pool, lane } = {}) {
      return [...drivers.values()]
        .filter((d) => (pool === undefined || d.pool === pool) && (lane === undefined || d.lanes.includes(lane)))
        .sort(byName)
        .map((d) => Object.freeze({ ...d }));
    },
    /** 镜头条目（或它的 renderer）要用的帧源：镜头的 source 不成字符串报 usage.bad-argument；驱动不服务这条通道报 contract.unsupported-mode */
    resolveForShot(shot, { lane = 'batch-spot' } = {}) {
      const source = shot?.source;
      if (typeof source !== 'string' || !source) throw bad(`镜头条目的 source 必须是非空字符串，给的是 ${show(source)}`);
      if (!LANES.includes(lane)) throw bad(`lane 只能是 ${LANES.join('、')}，给的是 ${show(lane)}`);
      const driver = registry.get(source);
      if (!driver.lanes.includes(lane)) throw new SourceError('contract.unsupported-mode', `帧源 ${source} 不服务 ${lane} 通道（只有 ${driver.lanes.join('、')}）`);
      return { name: driver.name, driver, pool: driver.pool, lanes: [...driver.lanes] };
    },
  };
  for (const driver of initialDrivers) registry.register(driver);
  return Object.freeze(registry);
}

/**
 * 内建的三个帧源。three 走页面宿主（host/page/host.mjs），blender 走 sources/blender/host.mjs，core 走 sources/core/source.mjs；
 * start(opts) 原样转交各自的启动选项。core 另外带着 findRenderer、packDir、sourceKey 给出片链路用。
 * 执行器摘要：three、blender 写在驱动的静态元数据里（按帧源名和版本算），它们的 caps() 保持原样；
 * core 的 caps() 自己带（core/caps.mjs 按 version 算），version 是内核源码摘要，第一次用到才算、之后复用。
 */
export function createBuiltinRegistry() {
  const lanes = ['interactive-warm', 'batch-spot'];
  let coreKey;
  const sourceKey = () => (coreKey ??= coreSourceKey());
  return createExecutorRegistry([
    {
      name: 'three', pool: 'graphics', lanes,
      executorDigest: digestOf({ id: 'three', version: threeCaps().version }),
      caps: () => threeCaps(),
      planRender: planThree,
      start: (opts) => startPage(opts),
    },
    {
      name: 'blender', pool: 'graphics', lanes,
      executorDigest: digestOf({ id: 'blender', version: blenderCaps('').version }),
      caps: () => blenderCaps(''),
      planRender: planBlender,
      start: (opts) => startBlender(opts),
    },
    {
      name: 'core', pool: 'graphics', lanes,
      caps: () => coreCaps(sourceKey()),
      planRender: planCore,
      // 核心帧源只用编好的渲染程序，没有就报 env.missing-tool；maxWallMs 是作业声明的墙钟预算
      start: ({ bin, ...opts } = {}) => startCore({ ...opts, bin: bin ?? findRenderer() }),
      findRenderer, packDir, sourceKey,
    },
  ]);
}

/**
 * 进程外的外部帧源插件用的出帧计划（纯函数，不起进程）：和内建帧源同一个口径——要的输出必须声明过，快门参数、档位、缩放、采样数出值域报错，
 * 取值次序是这次调用 → 镜头条目 → 能力声明。快门位置（时间键契约 5.5）也是：这次调用 → 镜头条目，都没写是 start。
 * 显式写了 null 的参数不出帧：这次调用的 opts.shutter 和它里面的 angleDeg、samples、position，opts 的 samples、scale，镜头条目 shutter 的这三项，
 * 写了 null 一律报 usage.bad-argument（帧源接口契约 5.13：出现了却不在值域里），不被当成没写、退回后面的值。
 * 插件那边真出帧时按同样的规则算，两边算出的画幅必须一样。
 * 要的输出名按契约的同一个判法查：名字得是输出名（lightgroup:* 只是能力声明里的键，不能要），并且声明过；
 * 具体的 lightgroup:<名>（名字合 3.1 的写法）看能力声明里的 lightgroup:*，交付时仍按具体的名字交。
 * 宿主和作者模式按生效的渲染器（镜头条目的 renderer 优先）校验。
 */
export function planExtRender(caps, shot, size, tier, opts = {}, want, locked = {}) {
  const fail = (message) => { throw bad(message); };
  if (!Array.isArray(want) || want.some((n) => typeof n !== 'string') || new Set(want).size !== want.length) fail('want 必须是不重复的输出名数组');
  if (!Array.isArray(size) || size.length !== 2 || !size.every((n) => Number.isSafeInteger(n) && n >= 1)) fail(`size 必须是 [宽, 高] 两个正整数，给的是 ${show(size)}`);
  const missing = want.filter((n) => !isRequestableOutput(caps, n));
  if (missing.length) throw new SourceError('contract.unsupported-output', `帧源 ${caps?.id} 交不出：${missing.join('、')}`);
  const renderer = plain(shot?.renderer) ? shot.renderer : shot;
  for (const [key, list, what] of [['host', caps?.hosts, '宿主'], ['mode', caps?.modes, '作者模式']]) {
    if (renderer?.[key] !== undefined && !(Array.isArray(list) && list.includes(renderer[key]))) {
      throw new SourceError('contract.unsupported-mode', `帧源 ${caps?.id} 没有${what} ${show(renderer[key])}`);
    }
  }
  if (!plain(opts) || Object.keys(opts).some((k) => !['samples', 'scale', 'shutter'].includes(k))) fail(`opts 只能带 samples、scale、shutter，给的是 ${show(opts)}`);
  const box = (value, what) => (plain(value) ? value : fail(`${what} 必须是对象`));
  const optShutter = given(opts, 'shutter', 'opts.shutter') === undefined ? {} : box(opts.shutter, 'opts.shutter');
  const shotShutter = plain(shot?.shutter) ? shot.shutter : {};
  const angleDeg = given(optShutter, 'angleDeg', 'opts.shutter.angleDeg') ?? given(shotShutter, 'angleDeg', '镜头条目的 shutter.angleDeg') ?? 0;
  const shutterSamples = given(optShutter, 'samples', 'opts.shutter.samples') ?? locked?.shutterSamples ?? given(shotShutter, 'samples', '镜头条目的 shutter.samples') ?? (angleDeg === 0 ? 1 : caps?.motionBlur?.samples ?? 1);
  if (typeof angleDeg !== 'number' || !(angleDeg >= 0 && angleDeg <= 360)) fail(`快门角必须是 [0, 360] 里的数（度），给的是 ${show(angleDeg)}`);
  if (!Number.isSafeInteger(shutterSamples) || shutterSamples < 1) fail(`子帧采样数必须是不小于 1 的整数，给的是 ${show(shutterSamples)}`);
  if (angleDeg === 0 && shutterSamples > 1) throw new SourceError('contract.shutter-conflict', `快门角是 0，子帧采样数却是 ${shutterSamples}`);
  // 快门位置出值域在计划这一步拒；窗口伸到镜头第一帧之前的 render 在出帧入口拒（帧源接口契约 5.13）
  const position = given(optShutter, 'position', 'opts.shutter.position') ?? given(shotShutter, 'position', '镜头条目的 shutter.position') ?? 'start';
  if (!['start', 'center', 'end'].includes(position)) fail(`快门位置必须是 start、center、end 之一，给的是 ${show(position)}`);
  if (!TIERS.includes(tier) || !plain(caps?.[tier])) fail(`未知档位 ${show(tier)}`);
  const preset = plain(shot?.tiers?.[tier]) ? shot.tiers[tier] : {};
  const scale = given(opts, 'scale', 'opts.scale') ?? preset.scale ?? caps[tier].scale;
  const samples = given(opts, 'samples', 'opts.samples') ?? preset.samples ?? caps[tier].samples;
  if (typeof scale !== 'number' || !(scale > 0 && scale <= 1)) fail(`scale 必须在 (0, 1]，给的是 ${show(scale)}`);
  if (!Number.isInteger(samples) || samples < 1) fail(`每像素采样数必须是不小于 1 的整数，给的是 ${show(samples)}`);
  return {
    angleDeg, position, shutterSamples, samples,
    size: [Math.max(1, Math.round(size[0] * scale)), Math.max(1, Math.round(size[1] * scale))],
    // 没要颜色层就是「只要元数据」：不出像素
    layers: want.includes('color') ? want.filter((n) => n !== 'meta') : [],
  };
}

// 等一件事，最多等 ms 毫秒；定时器用完就清，不 unref
async function waitBounded(promise, ms) {
  let timer;
  try {
    return await Promise.race([Promise.resolve(promise).then(() => true, () => true), new Promise((resolve) => { timer = setTimeout(() => resolve(false), Math.max(1, Math.ceil(ms))); })]);
  } finally {
    clearTimeout(timer);
  }
}

/** 文件内容的哈希，按块读，不把整层文件一次读进内存 */
const hashFile = (file) => {
  const hash = createHash('sha256');
  const fd = openSync(file, 'r');
  try {
    const chunk = Buffer.alloc(HASH_CHUNK_BYTES);
    for (let n = readSync(fd, chunk, 0, chunk.length, null); n > 0; n = readSync(fd, chunk, 0, chunk.length, null)) {
      hash.update(n === chunk.length ? chunk : chunk.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return `sha256:${hash.digest('hex')}`;
};

/**
 * 进程外的外部帧源插件驱动（帧源名 ext.<名字>）。command、args 起插件；子进程的环境只有 envAllowlist 里的变量
 * （Windows 另加 SystemRoot、ComSpec 和 WINDOWS_INHERITED_ENV 里父进程有的那些）。
 * maxWallMs 是单个请求（含握手）的单调时钟时限，超时杀整棵进程树并报 timeout.budget；maxLineBytes 是一行回包的上限（连换行符一起算），超了立即判坏；
 * stop({ timeoutMs }) 先发 close、关 stdin 等它自己退；不退就 SIGTERM、再 SIGKILL（Windows 没有 SIGTERM 这一步，直接用 taskkill /T /F 结束整棵树），
 * 各步共用 timeoutMs 这一个截止时间。进程退出之后再把整组/整棵树扫一遍并核实没有后代留下（插件先起后台子进程再自己退出也清得掉；
 * Windows 上按创建时间认进程，不认可能已经被别的进程拿去用的 pid），核实不了就如实报 complete: false 与 source-stop-descendants；
 * 没清尽时下一次 stop() 会再扫一遍。start() 每次起一个自己的进程、交回一个独立的句柄。
 * caps 是登记的能力声明（不起进程也拿得到，出帧计划和帧缓存键用它），登记时和握手时都按契约核一遍，握手时还和插件报的逐项核对；
 * planRender 缺省用 planExtRender。
 * 协议里出的错（回的不是 JSON、不成形、进程意外退出、报了没登记的错误码）一律封装成带已登记错误码的 Error，不往外漏原生异常。
 */
export function createIpcSourceDriver(options) {
  if (!plain(options)) throw bad(`进程外驱动的选项必须是普通对象，给的是 ${show(options)}`);
  const unknown = Object.keys(options).filter((key) => !IPC_KEYS.includes(key));
  if (unknown.length) throw bad(`进程外驱动的选项只能是 ${IPC_KEYS.join('、')}，不认识 ${unknown.join('、')}`);
  const { name, command, args = [], envAllowlist = [], cwd, pool = 'graphics', lanes = ['batch-spot'], planRender = planExtRender, caps: declared } = options;
  const maxWallMs = options.maxWallMs ?? IPC_DEFAULTS.maxWallMs;
  const maxLineBytes = options.maxLineBytes ?? IPC_DEFAULTS.maxLineBytes;
  const stopTimeoutMs = options.stopTimeoutMs ?? IPC_DEFAULTS.stopTimeoutMs;
  if (!isValidSourceName(name) || !name.startsWith('ext.')) throw bad(`进程外驱动的帧源名必须是 ext.<名字>（小写字母、数字、连字符），给的是 ${show(name)}`);
  if (typeof command !== 'string' || !command) throw bad(`帧源 ${name} 的进程外驱动要给 command（可执行文件），给的是 ${show(command)}`);
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) throw bad(`帧源 ${name} 的 args 必须是字符串数组，给的是 ${show(args)}`);
  if (!Array.isArray(envAllowlist) || envAllowlist.some((key) => typeof key !== 'string' || !ENV_NAME_RE.test(key))) {
    throw bad(`帧源 ${name} 的 envAllowlist 必须是环境变量名的数组，给的是 ${show(envAllowlist)}`);
  }
  if (cwd !== undefined && (typeof cwd !== 'string' || !cwd)) throw bad(`帧源 ${name} 的 cwd 必须是非空字符串，给的是 ${show(cwd)}`);
  for (const [key, value] of [['maxWallMs', maxWallMs], ['maxLineBytes', maxLineBytes], ['stopTimeoutMs', stopTimeoutMs]]) {
    if (!Number.isSafeInteger(value) || value < 1 || value > MS_MAX) throw bad(`帧源 ${name} 的 ${key} 必须是 (0, ${MS_MAX}] 里的整数，给的是 ${show(value)}`);
  }
  if (!POOLS.includes(pool)) throw bad(`帧源 ${name} 的 pool 只能是 ${POOLS.join('、')}，给的是 ${show(pool)}`);
  checkLanes(lanes);
  if (typeof planRender !== 'function') throw bad(`帧源 ${name} 的 planRender 必须是函数`);
  if (declared !== undefined && (!plain(declared) || declared.id !== name)) throw bad(`帧源 ${name} 登记的能力声明必须是 id 为 ${name} 的对象，给的是 ${show(declared)}`);
  if (declared !== undefined) {
    const problems = capsProblems(declared, name);
    if (problems.length) throw new SourceError('contract.bad-value', `帧源 ${name} 登记的能力声明不合契约：${problems.join('；')}`);
  }

  // 只透传白名单里的变量；Windows 上没有 SystemRoot、ComSpec 起不了 node 和系统程序，libuv 还会自己补 WINDOWS_INHERITED_ENV 里的那几个，
  // 这里一并显式传下去（和 libuv 补的结果一样，名字不分大小写去重）：子进程拿到什么完全由这层白名单决定
  const childEnv = () => {
    const env = {};
    for (const key of envAllowlist) if (process.env[key] !== undefined) env[key] = process.env[key];
    if (process.platform !== 'win32') return env;
    const present = new Set(Object.keys(env).map((key) => key.toUpperCase()));
    for (const key of ['SystemRoot', 'ComSpec', ...WINDOWS_INHERITED_ENV]) {
      if (present.has(key.toUpperCase()) || process.env[key] === undefined) continue;
      env[key] = process.env[key];
      present.add(key.toUpperCase());
    }
    return env;
  };

  /** 起进程、接管道。返回这次的控制器：request、killTree、done（进程结束就落定） */
  function boot() {
    const ctl = { phase: 'spawning', child: null, exit: null, bornMs: null, spawnedMs: null, diedMs: null, nextId: 0, sessions: new Set(), stderr: [], stderrBytes: 0 };
    if (process.platform === 'win32' && !WARM.started) {
      const t0 = performance.now();
      WARM.started = t0;
      let proc;
      try { proc = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WINDOWS_PROCESS_LISTING], { stdio: 'ignore', windowsHide: true }); } catch { /* 诊断 */ }
      if (proc) {
        proc.unref();
        const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* 已经退了 */ } WARM.done = true; WARM.ms = 'killed'; }, 30000);
        timer.unref();
        proc.once('error', () => { clearTimeout(timer); WARM.done = true; WARM.ms = `error ${Math.round(performance.now() - t0)}`; });
        proc.once('close', (code) => { clearTimeout(timer); WARM.done = true; WARM.ms = `${code} ${Math.round(performance.now() - t0)}`; process.stderr.write(`SWEEP-WARM boot warm-up finished code=${code} elapsedMs=${Math.round(performance.now() - t0)}\n`); });
      }
    }
    ctl.bootPerf = performance.now();
    const pending = new Map(); // 请求编号 → { op, resolve, reject, timer }
    let settle;
    ctl.done = new Promise((resolve) => { settle = resolve; });
    const failPending = (error) => {
      for (const [id, p] of [...pending]) { pending.delete(id); clearTimeout(p.timer); p.reject(error); }
    };
    /**
     * 结束整棵进程树，落定的时候 kill 已经发出去：POSIX 上直接发给整个进程组和进程本身；Windows 上交给 taskkill /T /F，
     * 它最多等 waitMs（taskkill 卡住就结束它，再兜底杀进程本身）。进程自己的 exit 另见 ctl.done。
     * 发了 kill 不等于核实过：后代清没清干净一律由 sweepDescendants 再核实一遍。
     */
    ctl.killTree = (signal = 'SIGKILL', waitMs = 2000) => {
      const pid = ctl.child?.pid;
      const direct = () => { try { ctl.child.kill('SIGKILL'); } catch { /* 已经退出 */ } };
      if (!pid) return Promise.resolve();
      if (process.platform === 'win32') {
        // 整棵树交给 taskkill /T /F：要在父进程还活着时发，它才找得到孙进程；taskkill 退出或起不来之后，再兜底杀进程本身
        return new Promise((resolve) => {
          let timer;
          let settled = false;
          const finish = () => { if (settled) return; settled = true; clearTimeout(timer); resolve(); };
          let killer;
          try {
            killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
          } catch {
            direct();
            return finish();
          }
          timer = setTimeout(() => { try { killer.kill(); } catch { /* 已经退了 */ } direct(); finish(); }, Math.max(1, Math.ceil(waitMs)));
          killer.once('error', () => { direct(); finish(); });
          killer.once('exit', () => { direct(); finish(); });
        });
      }
      // 起进程时 detached: true：插件自成进程组，连它起的子进程一起结束
      try { process.kill(-pid, signal); } catch { /* 组已经没了 */ }
      try { ctl.child.kill(signal); } catch { /* 已经退出 */ }
      return Promise.resolve();
    };
    // 协议坏了：所有在途请求报错，进程树立刻结束
    ctl.crash = (message) => {
      if (ctl.phase !== 'running') return;
      ctl.phase = 'crashed';
      failPending(broken(`帧源 ${name} 的进程外插件：${message}`));
      ctl.killTree('SIGKILL');
    };
    let child;
    try {
      // 记下起进程前后的时刻：Windows 上按 pid 找后代时要核进程的创建时间，进程的创建时间落在这一段里的才认（pid 可能已经被别的进程拿去用了）
      ctl.bornMs = Date.now();
      child = spawn(command, args, { cwd, env: childEnv(), shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
      ctl.spawnedMs = Date.now();
    } catch (e) {
      // 参数不成形这类同步抛出的原生异常不往外漏：按起不来处理
      ctl.exit = { code: null, signal: null, error: e?.code ?? e?.message };
      ctl.phase = 'failed';
      failPending(broken(`帧源 ${name} 的进程外插件起不来：${command}（${e?.code ?? e?.message}）`));
      settle();
      return ctl;
    }
    ctl.child = child;
    const stderrTail = () => Buffer.concat(ctl.stderr).toString('utf8').trim().split('\n').slice(-3).join(' | ');
    child.once('error', (error) => {
      ctl.exit = { code: null, signal: null, error: error.code ?? error.message };
      ctl.phase = 'failed';
      // 起不来（找不到可执行文件）是环境缺工具；别的（权限、资源）按插件故障
      failPending(error.code === 'ENOENT' ? new SourceError('env.missing-tool', `帧源 ${name} 的进程外插件起不来：找不到 ${command}`)
        : broken(`帧源 ${name} 的进程外插件起不来：${command}（${error.code ?? error.message}）`));
      settle();
    });
    child.once('exit', (code, signal) => {
      ctl.exit = { code, signal };
      ctl.diedMs = Date.now();
      ctl.phase = 'exited';
      failPending(broken(`帧源 ${name} 的进程外插件退出了（退出码 ${code ?? signal}）${stderrTail() ? `：${stderrTail()}` : ''}`));
      for (const stream of [child.stdin, child.stdout, child.stderr]) stream.destroy();
      settle();
    });
    // 进程先走了再写 stdin 会报 EPIPE：交给 exit 和超时去报，不让流上的 error 冒成未捕获异常
    child.stdin.on('error', () => {});
    child.stdout.on('error', () => {});
    child.stderr.on('error', () => {});
    child.stderr.on('data', (chunk) => {
      ctl.stderrBytes += chunk.length;
      ctl.stderr.push(chunk);
      while (ctl.stderr.length > 1 && ctl.stderrBytes - ctl.stderr[0].length >= STDERR_TAIL_BYTES) ctl.stderrBytes -= ctl.stderr.shift().length;
    });
    // stdout 按字节累计：见到换行才算一行；整行（连换行符）超过 maxLineBytes 在解析之前就判坏，没换行的部分超过上限也立即判坏
    let buffer = Buffer.alloc(0);
    const onLine = (line) => {
      let msg;
      try { msg = JSON.parse(line.toString('utf8')); } catch (e) { return ctl.crash(`回的不是 JSON（${e.message}）`); }
      if (!plain(msg) || !Number.isSafeInteger(msg.id) || typeof msg.ok !== 'boolean') return ctl.crash('回的响应不成形：要带整数 id 和布尔 ok');
      const p = pending.get(msg.id);
      if (!p) return ctl.crash(`回了对不上的请求编号 ${msg.id}`);
      // 协议坏了（error 不成形）就走 crash：这条请求留在 pending 里由 failPending 报错，它的定时器也在那儿清
      if (msg.ok) {
        pending.delete(msg.id);
        clearTimeout(p.timer);
        return Object.hasOwn(msg, 'result') ? p.resolve(msg.result) : p.reject(broken(`帧源 ${name} 的进程外插件：${p.op} 的 ok 响应缺 result`));
      }
      const err = msg.error;
      if (!plain(err) || typeof err.code !== 'string' || typeof err.message !== 'string') return ctl.crash('回的 error 不成形：要带 code、message 两个字符串');
      pending.delete(msg.id);
      clearTimeout(p.timer);
      p.reject(isRegisteredCode(err.code) ? new SourceError(err.code, `帧源 ${name}：${err.message}`)
        : broken(`帧源 ${name} 的进程外插件报了没登记的错误码 ${err.code}：${err.message}`));
    };
    child.stdout.on('data', (chunk) => {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      for (let nl = buffer.indexOf(10); nl >= 0 && ctl.phase === 'running'; nl = buffer.indexOf(10)) {
        // 这一行连换行符一共 nl + 1 字节：先按上限判，超长的整行不交给 onLine（内容再像 JSON 也不解析）
        if (nl + 1 > maxLineBytes) {
          buffer = Buffer.alloc(0);
          return ctl.crash(`一行回包有 ${nl + 1} 字节，超过上限 ${maxLineBytes} 字节`);
        }
        let line = buffer.subarray(0, nl);
        buffer = buffer.subarray(nl + 1);
        if (line.length && line[line.length - 1] === 13) line = line.subarray(0, line.length - 1);
        if (line.length) onLine(line);
      }
      if (ctl.phase === 'running' && buffer.length > maxLineBytes) ctl.crash(`一行回包超过 ${maxLineBytes} 字节还没有换行`);
    });
    ctl.phase = 'running';
    ctl.describe = () => `${ctl.phase}${ctl.exit ? `，退出码 ${ctl.exit.code ?? ctl.exit.signal ?? ctl.exit.error}` : ''}`;
    ctl.request = async (op, params = {}) => {
      if (ctl.phase !== 'running') throw broken(`帧源 ${name} 的进程外驱动不在运行（${ctl.describe()}）`);
      const id = ++ctl.nextId;
      const p = { op, resolve: null, reject: null, timer: null };
      let timer;
      try {
        return await new Promise((resolve, reject) => {
          p.resolve = resolve;
          p.reject = reject;
          pending.set(id, p);
          timer = p.timer = setTimeout(() => {
            pending.delete(id);
            p.reject(new SourceError('timeout.budget', `帧源 ${name} 的 ${op} 过了 ${maxWallMs} 毫秒还没回，进程树已终止`));
            ctl.phase = 'timed-out';
            failPending(broken(`帧源 ${name} 的进程因为 ${op} 超时被终止`));
            ctl.killTree('SIGKILL');
          }, maxWallMs);
          try { child.stdin.write(`${JSON.stringify({ id, op, ...params })}\n`); } catch (e) {
            pending.delete(id);
            reject(broken(`帧源 ${name} 的 ${op} 发不出去：${e.message}`));
          }
        });
      } finally {
        clearTimeout(timer);
      }
    };
    return ctl;
  }

  /** 工作区的真实路径：相对路径按插件进程的工作目录（驱动没给 cwd 就是本进程的工作目录）算 */
  const workspaceRoot = (workspace) => {
    try {
      return realpathSync.native(isAbsolute(workspace) ? workspace : resolve(cwd ?? process.cwd(), workspace));
    } catch {
      throw broken(`帧源 ${name} 的工作区 ${workspace} 不存在`);
    }
  };

  /**
   * 回包里的元数据和层引用逐项核过才交出去（写盘、入帧缓存之前）：声明了每帧元数据就要交回普通对象；
   * layers 恰好是这次计划要的那些层；每个层引用的 file 是工作区里的相对路径，真实位置（解掉符号链接）也在工作区里、不是符号链接，
   * shape 是这次出帧的画幅、分量数照输出通道契约 3.1 的登记表（components 的名字和次序逐项照它；编号层只收 id 一个分量：带覆盖率的装法契约待定），
   * 文件字节数和 shape 算出来的一样，hash 必带、是文件内容的哈希。
   * 顶层只认 meta 和 layers（通用口径「未知字段」）：别的字段拒收，不核的字段也不透传给出片链路。
   * 只要元数据、一层不交的回包（这次要的就只有 meta）不碰工作区：没有层引用要核，工作区目录还没建出来也照收。
   */
  const frameResult = (caps, result, plan, workspace) => {
    const why = (reason) => broken(`帧源 ${name} 的 render 回包不成形：${reason}`);
    if (!plain(result)) throw why(`要带 meta（声明了 meta 时）和 layers，是 ${show(result)}`);
    const stray = Object.keys(result).filter((k) => k !== 'meta' && k !== 'layers');
    if (stray.length) throw why(`不得带契约没定义的字段：${stray.join('、')}`);
    if (caps?.outputs?.meta === true && !plain(result.meta)) throw why(`声明了每帧元数据，meta 要是普通对象，是 ${show(result.meta)}`);
    if (!plain(result.layers)) throw why(`layers 要是对象，是 ${show(result.layers)}`);
    const got = Object.keys(result.layers).sort();
    const expect = [...plan.layers].sort();
    if (got.length !== expect.length || got.some((n, i) => n !== expect[i])) throw why(`layers 是 [${got.join(', ')}]，这次要的是 [${expect.join(', ')}]`);
    const refs = Object.entries(result.layers);
    const root = refs.length ? workspaceRoot(workspace) : null;
    for (const [channel, ref] of refs) {
      if (!plain(ref) || !isRelativeFile(ref.file)) throw why(`${channel} 层的 file 必须是工作区里的相对路径（正斜杠分隔，不带 ..、盘符和冒号），是 ${show(ref?.file)}`);
      const { shape, components } = ref;
      if (!Array.isArray(shape) || shape.length !== 3 || !shape.every((n) => Number.isSafeInteger(n) && n >= 1)) throw why(`${channel} 层的 shape 必须是三个正整数 [高, 宽, 分量数]，是 ${show(shape)}`);
      if (shape[0] !== plan.size[1] || shape[1] !== plan.size[0]) throw why(`${channel} 层的 shape 是 [${shape.join(', ')}]，这次出帧是宽 ${plan.size[0]}、高 ${plan.size[1]}`);
      const expected = layerComponentsOf(channel);
      if (expected === undefined) throw why(`${channel} 层的通道不在输出通道契约 3.1 的登记表里`);
      // 带覆盖率的编号层怎么装进一个文件契约待定（id 是 u32、coverage 是 f32，一个层文件里各分量的类型要相同）：只收 id 一个分量
      if (channel === 'objectId' && shape[2] !== 1) throw why(`${channel} 层有 ${shape[2]} 个分量：带覆盖率的装法待定，只收 id 一个分量`);
      if (shape[2] !== expected.length) throw why(`${channel} 层有 ${shape[2]} 个分量，输出通道契约 3.1 登记的是 ${expected.length} 个`);
      if (!Array.isArray(components) || components.length !== expected.length || components.some((c, i) => c !== expected[i])) {
        throw why(`${channel} 层的 components 是 ${show(components)}，输出通道契约 3.1 登记的是 [${expected.join(', ')}]`);
      }
      const abs = join(root, ref.file);
      let info;
      try { info = lstatSync(abs); } catch { throw why(`${channel} 层的文件 ${ref.file} 不存在`); }
      if (!info.isFile()) throw why(`${channel} 层的 ${ref.file} 不是普通文件（不能是符号链接）`);
      let real;
      try { real = realpathSync.native(abs); } catch { throw why(`${channel} 层的文件 ${ref.file} 读不出真实路径`); }
      if (real !== root && !real.startsWith(root.endsWith(sep) ? root : root + sep)) throw why(`${channel} 层的 ${ref.file} 真实位置不在工作区里`);
      const bytes = shape[0] * shape[1] * shape[2] * 4;
      if (info.size !== bytes) throw why(`${channel} 层的文件是 ${info.size} 字节，shape [${shape.join(', ')}] 算出来应该是 ${bytes} 字节`);
      if (typeof ref.hash !== 'string' || !LAYER_HASH_RE.test(ref.hash)) throw why(`${channel} 层引用要带 hash（sha256: 加层文件内容的 64 位小写十六进制哈希），是 ${show(ref.hash)}`);
      let hash;
      try { hash = hashFile(real); } catch { throw why(`${channel} 层的文件 ${ref.file} 读不出来`); }
      if (ref.hash !== hash) throw why(`${channel} 层引用写的 hash 不是层文件内容的哈希`);
    }
    return result;
  };

  /** 这一个进程上开一次会话；进程不在了（没起过、崩了、停了）报 failure.source-worker，不往外漏原生异常 */
  async function openWith(ctl, caps, input, env) {
    if (!ctl || ctl.phase !== 'running') throw broken(`帧源 ${name} 的进程外驱动不在运行（${ctl ? ctl.describe() : '没起过'}）`);
    const usage = [];
    const shot = plain(input?.shot) ? input.shot : null;
    if (!shot || !Number.isSafeInteger(shot.in) || !Number.isSafeInteger(shot.out) || shot.in < 0 || shot.out <= shot.in) usage.push('input.shot 要带 in、out 两个整数帧号，out 大于 in');
    const size = input?.output?.size;
    if (!Array.isArray(size) || size.length !== 2 || !size.every((n) => Number.isSafeInteger(n) && n >= 1)) usage.push('input.output.size 必须是 [宽, 高] 两个正整数');
    if (!plain(env) || !TIERS.includes(env.tier) || typeof env.workspace !== 'string' || !env.workspace) usage.push('env 要带档位 tier（draft 或 final）和放产物的目录 workspace');
    if (usage.length) throw bad(`帧源 ${name} 的 open 参数不成形：${usage.join('；')}`);
    const opened = await ctl.request('open', { input, env });
    if (!plain(opened) || !(typeof opened.sessionId === 'string' || Number.isSafeInteger(opened.sessionId)) || !plain(opened.manifest)) {
      throw broken(`帧源 ${name} 的 open 回包不成形：要带 sessionId 和 manifest`);
    }
    const { sessionId, manifest } = opened;
    const frames = shot.out - shot.in;
    // 插件报的帧数必须就是镜头要它出的帧数（out 减 in）：报少了会静默少帧，报多了会放行越界帧号
    if (manifest.frames !== frames) throw broken(`帧源 ${name} 的 manifest.frames 是 ${show(manifest.frames)}，镜头 ${show(shot.id)} 是 ${frames} 帧（out 减 in），对不上`);
    ctl.sessions.add(sessionId);
    let closed = false;
    // 镜头局部帧号的值域 [0, frames)（契约 5.13）：出了值域不发请求就报 usage.bad-argument；render 和 query 共用
    const frameIn = (frame) => {
      if (!Number.isSafeInteger(frame) || frame < 0 || frame >= frames) throw bad(`帧号必须是 [0, ${frames}) 里的整数，给的是 ${show(frame)}`);
    };
    // 出帧计划由驱动这边按登记的能力声明算：算出来的画幅、要的层就是核回包用的标准
    const planFor = (opts, want) => {
      try {
        return planRender(caps, shot, size, env.tier, opts, want, { shutterSamples: env.lock?.shots?.[shot.id]?.shutterSamples });
      } catch (error) {
        if (isRegisteredCode(error?.code)) throw error;
        throw broken(`帧源 ${name} 的出帧计划算不出来：${error?.message ?? error}`);
      }
    };
    return {
      manifest: () => structuredClone(manifest),
      async render(frame, opts, want) {
        frameIn(frame);
        const plan = planFor(opts, want);
        // 以帧起点为中心、在帧起点关上的快门在镜头第一帧伸到镜头之前（时间键契约 5.5、帧源接口契约 5.13）：不发请求就报错，不把窗口挪回镜头之内出帧。
        // 自带的 planRender 没写快门位置的，照没写快门位置的调用一样是从帧起点打开
        if (frame === 0 && plan.angleDeg > 0 && (plan.position ?? 'start') !== 'start') throw bad(`快门位置是 ${plan.position} 时第 0 帧的快门窗口伸到镜头之前`);
        return frameResult(caps, await ctl.request('render', { sessionId, frame, opts, want }), plan, env.workspace);
      },
      async query(frame, query) {
        frameIn(frame);
        return await ctl.request('query', { sessionId, frame, query });
      },
      async close() {
        if (closed) return;
        closed = true;
        ctl.sessions.delete(sessionId);
        await ctl.request('close', { sessionId });
      },
    };
  }

  /** SWEEP-PROBE（临时诊断，不入库）：分清 PowerShell 冷启与 WMI 查询各占多少 */
  async function sweepProbes() {
    const run = (label, args, ms) => new Promise((resolve) => {
      const t0 = performance.now();
      let out = '';
      let err = '';
      let firstByte = -1;
      let proc;
      try { proc = spawn(args[0], args.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); } catch { return resolve(); }
      proc.stdout.on('data', (chunk) => { out += chunk; if (firstByte < 0) firstByte = performance.now() - t0; });
      proc.stderr.on('data', (chunk) => { err += chunk; });
      const timer = setTimeout(() => { try { proc?.kill('SIGKILL'); } catch { /* 已经退了 */ } report('timeout'); }, ms);
      const report = (why) => process.stderr.write(`SWEEP-PROBE ${label} why=${why} elapsedMs=${Math.round(performance.now() - t0)} firstByteMs=${Math.round(firstByte)} outLen=${out.length} lines=${out.split('\n').filter(Boolean).length} err=${JSON.stringify(err.slice(0, 300))} head=${JSON.stringify(out.slice(0, 160))}\n`);
      proc.once('error', (e) => { clearTimeout(timer); report(`spawn-error ${e.code}`); resolve(); });
      proc.once('close', (code) => { clearTimeout(timer); report(`close code=${code}`); resolve(); });
    });
    const ps = (body) => ['powershell.exe', '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', body];
    await run('B-wmisearcher', ps(WINDOWS_PROCESS_LISTING), 40000);
    await run('E-tasklist', ['tasklist.exe', '/FO', 'CSV', '/NH'], 40000);
  }

  /**
   * 进程自己退了之后把还在的后代清干净，并核实一个都不剩。POSIX 上插件自成进程组（组号 -pid），父进程走了组里的后代还在；
   * Windows 上没有进程组，父进程退出后后代的 ParentProcessId 仍指向它，按父子关系找出来逐个 taskkill /T /F。
   * Windows 上 pid 退出后可能被别的进程拿去用：插件退出之后，它的 pid 上再有的进程一律不是它，子进程只按「父 pid 是它、并且生在它退出之前」认；
   * 插件还没退出时，pid 上进程的创建时刻要落在起它的那一小段里才认（后代都晚于自己的父进程）。
   * 认得出的范围：POSIX 是还留在进程组里的，Windows 是父子关系还连得上插件的那一棵（中间一层已经退出、它起的进程成了孤儿的，POSIX 上靠进程组照样清得掉，
   * Windows 上认不出来）。
   * 枚举进程失败（查不到）就是核实不了，返回 false；返回 true 只在确认一个后代都不剩时。
   */
  async function sweepDescendants(ctl, budgetMs) {
    const pid = ctl.child?.pid;
    if (!pid) return true;
    const budget = Math.max(0, budgetMs);
    if (process.platform !== 'win32') {
      // 组里还有活着的（ESRCH 才是空组；EPERM 是有但不属于我们，照样算活着）
      const groupAlive = () => { try { process.kill(-pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
      if (!groupAlive()) return true;
      try { process.kill(-pid, 'SIGKILL'); } catch { /* 组已经没了 */ }
      const deadline = performance.now() + budget;
      while (groupAlive() && performance.now() < deadline) await new Promise((resolve) => { setTimeout(resolve, 20); });
      return !groupAlive();
    }
    // PowerShell 只枚举（pid、父 pid、创建时刻），认后代在 Node 这边做（descendantsOf），杀用 taskkill /T /F，最多三轮，每轮重新枚举核实。
    // 枚举不到（脚本报错、超时）、回包有一行解析不了、根认不出来，都是核实不了，返回 false，不把查不到进程当成没有进程。
    // 进程的创建时刻和这边记的起进程窗口、退出时刻是同一个系统时钟：根 pid 上创建时刻落在 [起之前 100 毫秒, 起之后 100 毫秒] 的才是插件
    const powershell = (script, ms) => new Promise((resolve) => {
      let proc;
      let out = '';
      let err = '';
      let settled = false;
      const t0 = performance.now();
      const debug = (why) => process.stderr.write(`SWEEP-DEBUG why=${why} budgetMs=${Math.round(ms)} elapsedMs=${Math.round(performance.now() - t0)} out=${JSON.stringify(out.slice(0, 300))} err=${JSON.stringify(err.slice(0, 600))}\n`);
      const finish = (value, why) => { if (settled) return; settled = true; clearTimeout(timer); if (value === null) debug(why); resolve(value); };
      const timer = setTimeout(() => { try { proc?.kill('SIGKILL'); } catch { /* 已经退了 */ } finish(null, 'timeout'); }, Math.max(1, Math.ceil(ms)));
      try {
        proc = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } catch {
        return finish(null, 'spawn-threw');
      }
      proc.stdout.on('data', (chunk) => { out += chunk; });
      proc.stderr.on('data', (chunk) => { err += chunk; });
      proc.once('error', (e) => finish(null, `spawn-error ${e.code}`));
      proc.once('close', (code) => finish(code === 0 && !out.includes('ERROR=') ? out : null, `close code=${code}`));
    });
    const killThenList = (ids) => [`foreach ($id in ${ids.join(', ')}) { & taskkill.exe /PID $id /T /F | Out-Null }`, 'Start-Sleep -Milliseconds 150', WINDOWS_PROCESS_LISTING].join('\n');
    const deadline = performance.now() + budget;
    let script = WINDOWS_PROCESS_LISTING;
    for (let round = 0; round < 3; round++) {
      const left = deadline - performance.now();
      if (left <= 0) return false;
      process.stderr.write(`SWEEP-WARM at sweep start: warmDone=${WARM.done ? 1 : 0} warmMs=${WARM.ms} sinceBootMs=${Math.round(performance.now() - ctl.bootPerf)}\n`);
      const out = await powershell(script, left);
      if (out === null) { await sweepProbes(); return false; }
      const table = parseWindowsListing(out);
      if (table === null) return false;
      const mine = descendantsOf(table, pid, ctl);
      if (mine === null) return false;
      if (mine.length === 0) return true;
      script = killThenList(mine.map((p) => p.id));
    }
    return false;
  }

  /**
   * 结束这一个进程并核实后代一个不剩。返回 { ok, complete, timedOut, errors }：ok 是进程退了并且核实过没有后代留下；
   * 没清尽（超时、核实不了）时 complete 是 false、errors 里写原因，调用方可以再调一次补扫。
   * 全部等待共用一个截止时间（timeoutMs），每一步到时限的哪个比例为止是定好的，前面没用完的都留给最后一步：
   * graceful 时先发 close、关 stdin 等它自己退（到一半），再请它退（POSIX 的 SIGTERM，到七成），最后强杀（到八成），然后核实后代；
   * 不 graceful（launch 失败）时直接强杀（到三成）再核实。不另外加固定的保底时间。
   */
  async function stopOnce(ctl, timeoutMs = stopTimeoutMs, { graceful = true } = {}) {
    // 参数不对就什么都不动：进程照常起着，调用方可以带着对的参数再停
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw bad(`stop 的 timeoutMs 必须是正数，给的是 ${show(timeoutMs)}`);
    const t0 = performance.now();
    const until = (share) => t0 + timeoutMs * share - performance.now();
    let exited = ['exited', 'failed'].includes(ctl.phase);
    for (const [share, step] of graceful ? [[0.5, 'eof'], [0.7, 'polite'], [0.8, 'kill']] : [[0.3, 'kill']]) {
      if (exited) break;
      if (step === 'eof') {
        // 先礼：给还开着的会话发 close、关 stdin（EOF），等它自己退
        for (const sessionId of ctl.sessions) {
          try { ctl.child.stdin.write(`${JSON.stringify({ id: ++ctl.nextId, op: 'close', sessionId })}\n`); } catch { /* 发不出去就等下面的强杀 */ }
        }
        ctl.sessions.clear();
        try { ctl.child.stdin.end(); } catch { /* 已经关了 */ }
      } else {
        // Windows 没有 SIGTERM 这一步，整棵树直接强杀。发 kill 本身也有上限（taskkill 卡住不拖过这一步）：这一步剩下的时间对半分
        await ctl.killTree(step === 'polite' && process.platform !== 'win32' ? 'SIGTERM' : 'SIGKILL', until(share) / 2);
      }
      if (ctl.phase === 'running') ctl.phase = 'stopping';
      exited = await waitBounded(ctl.done, until(share));
    }
    const timedOut = !exited;
    // 发过强杀、进程自己退了，都不代表它起的后代也退了：不管走的哪条路，退出之后照样把整组/整棵树清一遍并核实
    const swept = await sweepDescendants(ctl, until(1));
    const errors = [];
    if (timedOut) errors.push('source-stop-timeout');
    if (!swept) errors.push('source-stop-descendants');
    const ok = exited && swept;
    return { ok, complete: ok, timedOut, errors };
  }

  /** 一个进程一个句柄：stop 只结束自己这一个进程；同一轮并发的 stop 共享在途的那一次；清尽之后再 stop 原样交回 */
  function makeSource(ctl, caps) {
    let stopping = null;
    let settled = null;
    const stop = (options) => {
      if (settled?.ok) return Promise.resolve(settled);
      stopping ??= stopOnce(ctl, options?.timeoutMs).then(
        (result) => { stopping = null; settled = result; return result; },
        (error) => { stopping = null; throw error; },
      );
      return stopping;
    };
    return Object.freeze({ caps: () => structuredClone(caps), open: (input, env) => openWith(ctl, caps, input, env), stop });
  }

  /** 起一个自己的进程、握手、给出帧源句柄。握手不过或起不来：进程树不能留着，清理核实不了就在错误上带 cleanupIncomplete */
  async function launch() {
    const ctl = boot();
    try {
      const caps = await ctl.request('caps');
      const problems = capsProblems(caps, name);
      if (plain(caps) && declared !== undefined) {
        for (const key of HANDSHAKE_KEYS) {
          if (!isDeepStrictEqual(caps[key], declared[key])) problems.push(`握手拿到的 ${key} 和登记的能力声明不一样：${show(caps[key])} 对 ${show(declared[key])}`);
        }
      }
      if (problems.length) throw new SourceError('contract.bad-value', `帧源 ${name} 握手不过：${problems.join('；')}`);
      return makeSource(ctl, caps);
    } catch (error) {
      const cleanup = await stopOnce(ctl, stopTimeoutMs, { graceful: false });
      if (!cleanup.ok) {
        error.cleanupIncomplete = true;
        error.cleanupError = cleanup.errors[0] ?? 'launch-cleanup-incomplete';
      }
      throw error;
    }
  }

  return Object.freeze({
    name, pool, lanes: Object.freeze([...lanes]),
    ...(isValidExecutorDigest(declared?.executorDigest) && { executorDigest: declared.executorDigest }),
    caps: () => {
      if (declared === undefined) throw bad(`帧源 ${name} 没有登记能力声明：起进程之前拿不到 caps，建驱动时给 caps`);
      return structuredClone(declared);
    },
    planRender,
    start: () => launch(),
  });
}
