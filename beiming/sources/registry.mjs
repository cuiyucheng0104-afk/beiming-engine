// 执行器注册表（帧源接口契约 3.1、3.5）：哪些帧源名可以用、执行器摘要的写法、内建帧源（three、blender、core）的驱动，
// 以及进程外的外部帧源插件（ext.<名字>）的驱动。上层（api/pipeline.mjs）只向注册表要驱动，不直接 import 某个帧源；
// 镜头条目写了没登记的帧源名时整条链路报 contract.unknown-source。
// 进程外协议：JSON lines。一行一个请求 { id, op, ...参数 }，一行一个响应 { id, ok, result | error: { code, message } }；
// op 有 caps、open（带出 manifest）、render、query、close。stdin 关闭（EOF）后插件必须自己退出。
// 子进程只拿到环境白名单里的变量（Windows 另加系统必需的几个，见 WINDOWS_INHERITED_ENV）；一行回包按字节累计、超限立即判坏；
// 每个请求有单调时钟的时限，超时杀整棵进程树。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';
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
// 握手时和登记的能力声明逐项比的键：出帧计划、帧缓存键和握手义务都从这几项来，对不上就是登记的和真跑的不是同一个执行器
const HANDSHAKE_KEYS = ['conformance', 'granularity', 'determinism', 'randomAccess', 'outputs', 'executorDigest', 'draft', 'final'];
const STDERR_TAIL_BYTES = 64 * 1024;

const plain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const show = (v) => JSON.stringify(v) ?? String(v);
const bad = (message) => new SourceError('usage.bad-argument', message);
const broken = (message) => new SourceError('failure.source-worker', message);
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const digestOf = (value) => `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;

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

/** 驱动的执行器摘要：能力声明里带的优先，没有就看驱动的静态元数据（内建的 three、blender 走后者） */
export const executorDigestOf = (driver) => driver?.caps?.().executorDigest ?? driver?.executorDigest;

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
      drivers.set(name, Object.freeze({ ...driver }));
      return registry;
    },
    unregister: (name) => drivers.delete(name),
    has: (name) => drivers.has(name),
    get(name) {
      const driver = drivers.get(name);
      if (!driver) throw new SourceError('contract.unknown-source', `帧源 ${show(name)} 没有在执行器注册表里登记（已登记：${[...drivers.keys()].sort().join('、') || '无'}）`);
      return driver;
    },
    /** 匹配的驱动按帧源名排序，每项是驱动的浅拷贝（不可变），改它不影响注册表 */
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
 * 取值次序是这次调用 → 镜头条目 → 能力声明。插件那边真出帧时按同样的规则算，两边算出的画幅必须一样。
 */
export function planExtRender(caps, shot, size, tier, opts = {}, want, locked = {}) {
  const fail = (message) => { throw bad(message); };
  if (!Array.isArray(want) || want.some((n) => typeof n !== 'string') || new Set(want).size !== want.length) fail('want 必须是不重复的输出名数组');
  const declared = (name) => name === 'meta' ? caps?.outputs?.meta === true : plain(caps?.outputs?.[name]);
  const missing = want.filter((n) => !declared(n));
  if (missing.length) throw new SourceError('contract.unsupported-output', `帧源 ${caps?.id} 交不出：${missing.join('、')}`);
  if (!plain(opts) || Object.keys(opts).some((k) => !['samples', 'scale', 'shutter'].includes(k))) fail(`opts 只能带 samples、scale、shutter，给的是 ${show(opts)}`);
  const box = (value, what) => (plain(value) ? value : fail(`${what} 必须是对象`));
  const optShutter = opts.shutter === undefined ? {} : box(opts.shutter, 'opts.shutter');
  const shotShutter = plain(shot?.shutter) ? shot.shutter : {};
  const angleDeg = optShutter.angleDeg ?? shotShutter.angleDeg ?? 0;
  const shutterSamples = optShutter.samples ?? locked?.shutterSamples ?? shotShutter.samples ?? (angleDeg === 0 ? 1 : caps?.motionBlur?.samples ?? 1);
  if (typeof angleDeg !== 'number' || !(angleDeg >= 0 && angleDeg <= 360)) fail(`快门角必须是 [0, 360] 里的数（度），给的是 ${show(angleDeg)}`);
  if (!Number.isInteger(shutterSamples) || shutterSamples < 1) fail(`子帧采样数必须是不小于 1 的整数，给的是 ${show(shutterSamples)}`);
  if (angleDeg === 0 && shutterSamples > 1) throw new SourceError('contract.shutter-conflict', `快门角是 0，子帧采样数却是 ${shutterSamples}`);
  if (!['draft', 'final'].includes(tier) || !plain(caps?.[tier])) fail(`未知档位 ${show(tier)}`);
  const preset = plain(shot?.tiers?.[tier]) ? shot.tiers[tier] : {};
  const scale = opts.scale ?? preset.scale ?? caps[tier].scale;
  const samples = opts.samples ?? preset.samples ?? caps[tier].samples;
  if (typeof scale !== 'number' || !(scale > 0 && scale <= 1)) fail(`scale 必须在 (0, 1]，给的是 ${show(scale)}`);
  if (!Number.isInteger(samples) || samples < 1) fail(`每像素采样数必须是不小于 1 的整数，给的是 ${show(samples)}`);
  return {
    angleDeg, shutterSamples, samples,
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

/** 握手义务：id 对得上；full 档的 outputs.meta、randomAccess、executorDigest（F4、F29、F31）；只接按帧交；和登记的能力声明逐项一致 */
const handshakeProblems = (caps, declared, name) => {
  if (!plain(caps)) return [`能力声明不是一个对象，是 ${show(caps)}`];
  const out = [];
  if (caps.id !== name) out.push(`能力声明的 id 是 ${show(caps.id)}，登记的是 ${name}`);
  if (caps.granularity !== 'frame') out.push(`进程外驱动只接按帧交的帧源，granularity 是 ${show(caps.granularity)}`);
  if (caps.conformance === 'full') {
    if (caps.outputs?.meta !== true) out.push(`合规档是 full，outputs.meta 必须是 true（F29），是 ${show(caps.outputs?.meta)}`);
    if (caps.randomAccess !== true) out.push(`合规档是 full，randomAccess 必须是 true（F4），是 ${show(caps.randomAccess)}`);
    if (!isValidExecutorDigest(caps.executorDigest)) out.push(`合规档是 full，executorDigest 必须是 sha256: 加 64 位小写十六进制（F31），是 ${show(caps.executorDigest)}`);
  }
  for (const key of HANDSHAKE_KEYS) {
    if (declared !== undefined && !isDeepStrictEqual(caps[key], declared[key])) out.push(`握手拿到的 ${key} 和登记的能力声明不一样：${show(caps[key])} 对 ${show(declared[key])}`);
  }
  return out;
};

/**
 * 进程外的外部帧源插件驱动（帧源名 ext.<名字>）。command、args 起插件；子进程的环境只有 envAllowlist 里的变量
 * （Windows 另加 SystemRoot、ComSpec 和 WINDOWS_INHERITED_ENV 里父进程有的那些）。
 * maxWallMs 是单个请求（含握手）的单调时钟时限，超时杀整棵进程树并报 timeout.budget；maxLineBytes 是一行回包的上限（连换行符一起算），超了立即判坏；
 * stop({ timeoutMs }) 先发 close、关 stdin 等它自己退；不退就 SIGTERM、再 SIGKILL（Windows 没有 SIGTERM 这一步，直接用 taskkill /T /F 结束整棵树）；
 * 进程退出之后再把整组/整棵树扫一遍并核实没有后代留下（插件先起后台子进程再自己退出也清得掉），核实不了就如实报 complete: false 与 source-stop-descendants。
 * 并发的 start() 共享在途的那一次启动，只起一个进程、只握手一次。
 * caps 是登记的能力声明（不起进程也拿得到，出帧计划和帧缓存键用它），握手时和插件报的逐项核对；planRender 缺省用 planExtRender。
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

  let live = null; // 起着的那一个进程
  let started = null; // start() 的返回值：起着期间重复 start 给同一个
  let starting = null; // 在途的那一次启动：并发的 start() 共享它，不各起一个进程
  let residue = null; // 上一次 stop 之后还留着后代的控制器：下次 stop 再扫一遍

  /** 起进程、接管道。返回这次的控制器：request、killTree、done（进程结束就落定） */
  function boot() {
    const ctl = { phase: 'spawning', child: null, exit: null, nextId: 0, sessions: new Set(), stderr: [], stderrBytes: 0 };
    const pending = new Map(); // 请求编号 → { op, resolve, reject, timer }
    let settle;
    ctl.done = new Promise((resolve) => { settle = resolve; });
    const failPending = (error) => {
      for (const [id, p] of [...pending]) { pending.delete(id); clearTimeout(p.timer); p.reject(error); }
    };
    /** 结束整棵进程树；落定的时候树 kill 已经发出去（Windows 上等 taskkill 退出），进程自己的 exit 另见 ctl.done */
    ctl.killTree = (signal = 'SIGKILL') => {
      const pid = ctl.child?.pid;
      const direct = () => { try { ctl.child.kill('SIGKILL'); } catch { /* 已经退出 */ } };
      if (!pid) return Promise.resolve();
      if (process.platform === 'win32') {
        // 整棵树交给 taskkill /T /F：要在父进程还活着时发，它才找得到孙进程；taskkill 退出或起不来之后，再兜底杀进程本身
        return new Promise((resolve) => {
          const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
          killer.once('error', () => { direct(); resolve(); });
          killer.once('exit', () => { direct(); resolve(); });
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
    const child = spawn(command, args, { cwd, env: childEnv(), shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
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

  /** 回包里的层引用至少要成形：layers 是对象（没要颜色层时是空对象） */
  const frameResult = (result) => {
    if (!plain(result) || !plain(result.layers)) throw broken(`帧源 ${name} 的 render 回包不成形：要带 meta（声明了 meta 时）和 layers`);
    return result;
  };

  /** 起着的那一个进程上开一次会话；进程不在了（没起过、崩了、停了）报 failure.source-worker，不往外漏原生异常 */
  async function openWith(ctl, input, env) {
    if (!ctl || ctl.phase !== 'running' || live !== ctl) throw broken(`帧源 ${name} 的进程外驱动不在运行（${ctl ? ctl.describe() : '没起过'}）`);
    const opened = await ctl.request('open', { input, env });
    if (!plain(opened) || !(typeof opened.sessionId === 'string' || Number.isSafeInteger(opened.sessionId)) || !plain(opened.manifest)) {
      throw broken(`帧源 ${name} 的 open 回包不成形：要带 sessionId 和 manifest`);
    }
    const { sessionId, manifest } = opened;
    const frames = manifest.frames;
    if (!Number.isSafeInteger(frames) || frames < 1) throw broken(`帧源 ${name} 的 manifest.frames 必须是 ≥ 1 的整数，是 ${show(frames)}`);
    ctl.sessions.add(sessionId);
    let closed = false;
    return {
      manifest: () => structuredClone(manifest),
      async render(frame, opts, want) {
        // 镜头局部帧号的值域 [0, frames)（契约 5.13）：出了值域不发请求就报 usage.bad-argument
        if (!Number.isSafeInteger(frame) || frame < 0 || frame >= frames) throw bad(`帧号必须是 [0, ${frames}) 里的整数，给的是 ${show(frame)}`);
        return frameResult(await ctl.request('render', { sessionId, frame, opts, want }));
      },
      query: (frame, query) => ctl.request('query', { sessionId, frame, query }),
      async close() {
        if (closed) return;
        closed = true;
        ctl.sessions.delete(sessionId);
        await ctl.request('close', { sessionId });
      },
    };
  }

  /** 起进程、握手、给出帧源句柄。握手不过或起不来：进程树不能留着 */
  async function launch() {
    const ctl = boot();
    live = ctl;
    try {
      const caps = await ctl.request('caps');
      const problems = handshakeProblems(caps, declared, name);
      if (problems.length) throw new SourceError('contract.bad-value', `帧源 ${name} 握手不过：${problems.join('；')}`);
      const src = { caps: () => structuredClone(caps), open: (input, env) => openWith(ctl, input, env), stop };
      started = { src, ctl };
      return src;
    } catch (error) {
      await waitBounded(ctl.killTree('SIGKILL'), 2_000);
      await waitBounded(ctl.done, 2_000);
      live = null;
      throw error;
    }
  }

  /** 进程自己退了之后把还在的后代清干净，并核实一个都不剩。POSIX 上插件自成进程组（组号 -pid），父进程走了组里的后代还在；
   *  Windows 上没有进程组，父进程退出后后代的 ParentProcessId 仍指向它，按父子关系找出来逐个 taskkill /T /F。返回是否确认清空 */
  async function sweepDescendants(ctl, budgetMs) {
    const pid = ctl.child?.pid;
    if (!pid) return true;
    const deadline = performance.now() + budgetMs;
    if (process.platform !== 'win32') {
      // 组里还有活着的（ESRCH 才是空组；EPERM 是有但不属于我们，照样算活着）
      const groupAlive = () => { try { process.kill(-pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
      if (!groupAlive()) return true;
      try { process.kill(-pid, 'SIGKILL'); } catch { /* 组已经没了 */ }
      while (groupAlive() && performance.now() < deadline) await new Promise((resolve) => { setTimeout(resolve, 20); });
      return !groupAlive();
    }
    // PowerShell 一次把后代树算出来、逐个 taskkill /T /F，再重新枚举核实；LEFT=0 才算清空
    const script = [
      '$ErrorActionPreference = "SilentlyContinue"',
      `$root = ${pid}`,
      '$left = -1',
      'for ($i = 0; $i -lt 3; $i++) {',
      '  $all = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId)',
      '  $kids = @($root)',
      '  do { $before = $kids.Count; foreach ($p in $all) { if (($kids -contains [int]$p.ParentProcessId) -and -not ($kids -contains [int]$p.ProcessId)) { $kids += [int]$p.ProcessId } } } while ($kids.Count -ne $before)',
      '  $live = @($all | Where-Object { $kids -contains [int]$_.ProcessId })',
      '  $left = $live.Count',
      '  if ($left -eq 0) { break }',
      '  foreach ($p in $live) { & taskkill.exe /PID $p.ProcessId /T /F | Out-Null }',
      '  Start-Sleep -Milliseconds 150',
      '}',
      'Write-Output "LEFT=$left"',
    ].join('\n');
    return await new Promise((resolve) => {
      let sweeper;
      let out = '';
      let settled = false;
      const finish = (value) => { if (settled) return; settled = true; clearTimeout(timer); resolve(value); };
      const timer = setTimeout(() => { try { sweeper?.kill('SIGKILL'); } catch { /* 已经退了 */ } finish(false); }, Math.max(1, Math.ceil(budgetMs)));
      try {
        sweeper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      } catch {
        return finish(false);
      }
      sweeper.stdout.on('data', (chunk) => { out += chunk; });
      sweeper.once('error', () => finish(false));
      sweeper.once('close', () => { const left = out.match(/LEFT=(\d+)/); finish(Boolean(left) && Number(left[1]) === 0); });
    });
  }

  /** start() 的返回值：并发的调用共享在途的那一次启动，只起一个进程、只握手一次 */
  function start() {
    if (started) return Promise.resolve(started.src);
    if (!starting) starting = launch().finally(() => { starting = null; });
    return starting;
  }

  async function stop({ timeoutMs = stopTimeoutMs } = {}) {
    // 参数不对就什么都不动：进程照常起着，调用方可以带着对的参数再停
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw bad(`stop 的 timeoutMs 必须是正数，给的是 ${show(timeoutMs)}`);
    const ctl = started?.ctl ?? live ?? residue;
    started = null;
    live = null;
    residue = null;
    if (!ctl) return { ok: true, complete: true, timedOut: false, errors: [] };
    const deadline = performance.now() + timeoutMs;
    const left = () => deadline - performance.now();
    const running = () => !['exited', 'failed'].includes(ctl.phase);
    // treeKilled：进程还活着的时候发过整棵树的 kill（Windows 上 taskkill /T /F 只有这时找得到孙进程）
    let treeKilled = false;
    let exited = !running();
    if (!exited) {
      // 先礼：给还开着的会话发 close、关 stdin（EOF），等它自己退
      for (const sessionId of ctl.sessions) {
        try { ctl.child.stdin.write(`${JSON.stringify({ id: ++ctl.nextId, op: 'close', sessionId })}\n`); } catch { /* 发不出去就等下面的强杀 */ }
      }
      ctl.sessions.clear();
      try { ctl.child.stdin.end(); } catch { /* 已经关了 */ }
      ctl.phase = 'stopping';
      exited = await waitBounded(ctl.done, Math.floor(left() * 0.6));
      if (!exited) {
        // 第二步：POSIX 上先 SIGTERM 请它自己退（进程组连子进程一起）；Windows 上没有这个礼节，直接整棵树强杀。
        // 发 kill 本身也有上限（taskkill 卡住也不拖过 stop 的时限）
        treeKilled = running();
        await waitBounded(ctl.killTree(process.platform === 'win32' ? 'SIGKILL' : 'SIGTERM'), 2_000);
        exited = await waitBounded(ctl.done, Math.min(1_000, left() / 2));
      }
      if (!exited) {
        treeKilled = treeKilled || running();
        await waitBounded(ctl.killTree('SIGKILL'), 2_000);
        exited = await waitBounded(ctl.done, left());
      }
    }
    const timedOut = !exited;
    // 插件自己退了（EOF、退出码、或者被我们杀了）不代表它起的后代也退了：进程退出后照样把整组/整棵树清一遍并核实
    const swept = process.platform === 'win32' && treeKilled ? true : await sweepDescendants(ctl, Math.max(500, Math.min(left(), 5_000)));
    const errors = [];
    if (timedOut) errors.push('source-stop-timeout');
    if (!swept) errors.push('source-stop-descendants');
    const ok = exited && swept;
    if (!ok) residue = ctl;
    return { ok, complete: ok, timedOut, errors };
  }

  return Object.freeze({
    name, pool, lanes,
    ...(declared !== undefined && isValidExecutorDigest(declared.executorDigest) && { executorDigest: declared.executorDigest }),
    caps: () => {
      if (declared === undefined) throw bad(`帧源 ${name} 没有登记能力声明：起进程之前拿不到 caps，建驱动时给 caps`);
      return structuredClone(declared);
    },
    planRender,
    start,
  });
}

