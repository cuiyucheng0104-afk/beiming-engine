// 内容寻址帧缓存（A16）：一帧的键由设计文档「缓存键」的六项哈希在一起；容差档混用旧帧与新帧后查接缝尖峰。
// frame-cache/0.3：第 5 项可带执行器摘要（换了执行器的帧不得命中旧缓存），第 1 项可带推理锁与负摘要；旧格式的镜头版本只清不命中。
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isPlainObject, withFileLock } from './ledger.mjs';
import { atomicWrite, makeDirectory, retrySharing, safePath } from './workspace.mjs';

export const FORMAT = 'frame-cache/0.3';
// 旧格式的条目键算法不同，0.3 永远算不出它们的键：prune 见到就按过期清掉，get 读到按坏帧处理
export const LEGACY_FORMATS = Object.freeze(['frame-cache/0.2']);
const WEEK_MS = 7 * 24 * 60 * 60 * 1000; // 毫秒
const SEAM_BINS = 64;
const TIERS = ['draft', 'final'];
const DETERMINISM = ['hash-same-machine', 'tolerance'];
const SPEC_KEYS = ['shot', 'events', 'film', 'loadedFiles', 'tracksHash', 'cards', 'runtimeEnv', 'renderSpec', 'inferLocks', 'payloadDigest'];
const ENV_KEYS = ['source', 'runtimeVersion', 'browserBuild', 'gpuBackend', 'driver'];
const ENV_OPTIONAL_KEYS = ['executorDigest'];
const RENDER_KEYS = ['tier', 'samples', 'size', 'frame', 'subs'];
const HEADER_PEEK_BYTES = 64 * 1024;
const HEADER_MAX_BYTES = 1024 * 1024;
// 帧文件的名字：条目键去掉 sha256: 前缀的 64 位小写十六进制加 .frame
const FRAME_FILE_RE = /^[a-f0-9]{64}\.frame$/;

const sha256 = data => createHash('sha256').update(data).digest('hex');
const digest = value => `sha256:${sha256(canonicalJson(value))}`;
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const isHex = value => matches(/^[a-f0-9]{64}$/, value);
const isDigest = value => matches(/^sha256:[a-f0-9]{64}$/, value);
const isCasRef = value => matches(/^cas:\/\/sha256\/[a-f0-9]{64}$/, value);
const isShotId = value => matches(/^[a-z][a-z0-9-]*$/, value);
const isCount = value => Number.isSafeInteger(value) && value > 0;
const hasExactly = (value, keys) => isPlainObject(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const isUnique = values => new Set(values).size === values.length;
const sortedSubs = subs => [...subs].sort((a, b) => a - b || Number(Object.is(b, -0)) - Number(Object.is(a, -0)));
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function need(ok, message) {
  if (!ok) throw new TypeError(message);
}

// 键序无关的规范化 JSON。写不成确定 JSON 的值（NaN、undefined、Map、循环引用）直接拒收，不让它们悄悄变成 null 或 {} 去撞键。
export function canonicalJson(value) {
  const open = new Set();
  function walk(node, at) {
    if (node === null || typeof node === 'boolean' || typeof node === 'string') return JSON.stringify(node);
    if (typeof node === 'number') {
      need(Number.isFinite(node), `${at} 不是有限数。`);
      return Object.is(node, -0) ? '-0' : JSON.stringify(node);
    }
    need(Array.isArray(node) || isPlainObject(node), `${at} 不是 JSON 值。`);
    need(!open.has(node), `${at} 出现循环引用。`);
    open.add(node);
    const text = Array.isArray(node)
      ? `[${Array.from(node, (item, index) => walk(item, `${at}[${index}]`)).join(',')}]`
      : `{${Object.keys(node).sort().map(key => `${JSON.stringify(key)}:${walk(node[key], `${at}.${key}`)}`).join(',')}}`;
    open.delete(node);
    return text;
  }
  return walk(value, '$');
}

// 六项缺一不可：没有轨道写 'none'，没有卡写 []，环境里不适用的项写 'none'。
// 可选的 inferLocks（推理锁，内容地址列表）、payloadDigest（负摘要）折进第 1 项：不带时第 1 项和以前一样算。
export function computeFrameCacheKey(spec) {
  need(isPlainObject(spec) && Object.keys(spec).every(key => SPEC_KEYS.includes(key)), `缓存键输入只能有 ${SPEC_KEYS.join('、')}。`);
  const { shot, events = null, film = null, loadedFiles, tracksHash, cards, runtimeEnv, renderSpec, inferLocks = [], payloadDigest } = spec;
  need(film === null || isPlainObject(film), 'film 必须是本镜头使用的片级参数对象。');

  need(isPlainObject(shot) && isShotId(shot.id), '第 1 项 shot 必须是带合法 id 的镜头条目。');
  const { in: start, out: end, ...entry } = shot;
  need(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end > start, '第 1 项 shot 的 in、out 必须是整数帧，out 大于 in。');
  // 交给镜头代码和卡的只有镜头局部帧号，所以进键的是帧数而不是全片位置：前面的镜头改长，这个镜头照样命中。
  const frames = end - start;
  // 推理锁是一组内容地址，次序无关：排好序再进键，同一组锁换次序照样命中；多一把、少一把、换一把都失效
  need(Array.isArray(inferLocks) && inferLocks.every(isCasRef) && isUnique(inferLocks), '可选的 inferLocks 必须是不重复的 cas://sha256/<64 位十六进制> 列表。');
  const locks = [...inferLocks].sort(byText);
  need(payloadDigest === undefined || isDigest(payloadDigest), "可选的 payloadDigest 必须是 'sha256:…'。");

  need(Array.isArray(loadedFiles) && loadedFiles.every(file => isPlainObject(file) && isHex(file.sha256) &&
    typeof file.path === 'string' && file.path !== '' && !/^\/|\\|(^|\/)\.\.?(\/|$)/.test(file.path)) &&
    isUnique(loadedFiles.map(file => file.path)), '第 2 项 loadedFiles 必须是不重复的 { path: 相对路径, sha256 } 列表。');
  need(tracksHash === 'none' || isDigest(tracksHash), "第 3 项 tracksHash 必须是 'sha256:…'，没有轨道写 'none'。");
  need(Array.isArray(cards) && cards.every(card => isPlainObject(card) && typeof card.id === 'string' && card.id !== '' &&
    matches(/^\d+\.\d+\.\d+$/, card.version) && isHex(card.sha256)) &&
    isUnique(cards.map(card => card.id)), '第 4 项 cards 必须是不重复的 { id, version: 三段版本, sha256 } 列表。');
  // executorDigest 可选：执行器（帧源实现）的摘要，有就进键；不带它的调用方和以前一样算
  need(isPlainObject(runtimeEnv) && ENV_KEYS.every(key => typeof runtimeEnv[key] === 'string' && runtimeEnv[key] !== '') &&
    Object.keys(runtimeEnv).every(key => ENV_KEYS.includes(key) || (ENV_OPTIONAL_KEYS.includes(key) && (runtimeEnv[key] === undefined || isDigest(runtimeEnv[key])))),
  `第 5 项 runtimeEnv 必须正好有 ${ENV_KEYS.join('、')} 五个非空字符串，可以另带 executorDigest（'sha256:…'）。`);
  const env = { ...runtimeEnv };
  for (const key of ENV_OPTIONAL_KEYS) if (env[key] === undefined) delete env[key];
  // layers 可以不写：调用方一帧要存哪些层（出片链路是请求的通道集合），写了就进键，换一组层不会命中缺层的旧条目
  need(isPlainObject(renderSpec) && hasExactly({ ...renderSpec, layers: 0 }, [...RENDER_KEYS, 'layers']), `第 6 项 renderSpec 必须正好有 ${RENDER_KEYS.join('、')}，可以另带 layers。`);
  const { tier, samples, size, frame, subs, layers } = renderSpec;
  need(layers === undefined || (Array.isArray(layers) && layers.length > 0 && layers.every(name => typeof name === 'string' && name !== '') && isUnique(layers)),
    '第 6 项 renderSpec.layers 必须是不重复的非空层名列表。');
  need(TIERS.includes(tier) && isCount(samples) && Array.isArray(size) && size.length === 2 && size.every(isCount) &&
    Array.isArray(subs) && subs.length > 0 && subs.every(Number.isFinite), '第 6 项 renderSpec 的档位、采样数、尺寸或 sub 采样集无效。');
  need(Number.isSafeInteger(frame) && frame >= 0 && frame < frames, '第 6 项 renderSpec.frame 必须是落在镜头内的局部帧号。');

  const picture = { tier, samples, size, subs: sortedSubs(subs), ...(layers && { layers: [...layers].sort(byText) }) };
  const components = {
    shot: digest({ entry, frames, events, film, ...(locks.length && { inferLocks: locks }), ...(payloadDigest !== undefined && { payloadDigest }) }),
    loadedFiles: digest(loadedFiles.map(file => ({ path: file.path, sha256: file.sha256 })).sort((a, b) => byText(a.path, b.path))),
    tracks: tracksHash,
    cards: digest(cards.map(card => ({ id: card.id, version: card.version, sha256: card.sha256 })).sort((a, b) => byText(a.id, b.id))),
    runtimeEnv: digest(env),
    renderSpec: digest({ ...picture, frame }),
  };
  return {
    key: digest({ format: FORMAT, ...components }),
    // 除帧号外都相同的帧属于镜头的同一版，清理时按版取舍
    shotKey: digest({ format: FORMAT, ...components, renderSpec: digest(picture) }),
    shotId: shot.id,
    tier,
    components,
  };
}

// 把一帧压成最多 64 段的均值，随条目存下：命中旧帧时不用解码颜色层就能比相邻帧。
export function seamSignature(values) {
  need((ArrayBuffer.isView(values) || Array.isArray(values)) && values.length > 0, 'colorFloats 必须是非空的数值数组。');
  const scale = values instanceof Uint8Array || values instanceof Uint8ClampedArray ? 1 / 255 : 1;
  const bins = Math.min(SEAM_BINS, values.length);
  const signature = [];
  for (let bin = 0; bin < bins; bin += 1) {
    const from = Math.floor(bin * values.length / bins);
    const to = Math.floor((bin + 1) * values.length / bins);
    let sum = 0;
    for (let index = from; index < to; index += 1) sum += values[index];
    if (!Number.isFinite(sum)) return undefined;
    signature.push(sum * scale / (to - from));
  }
  return signature;
}

// 按缓存根目录记本进程的持锁状态与发布序号，见 openShotCache 里的 withCacheLock。
const processLocks = new Map();

export function openShotCache(cacheDir) {
  const lstat = file => fs.lstatSync(file, { throwIfNoEntry: false });
  const requested = path.resolve(cacheDir);
  need(!lstat(requested)?.isSymbolicLink(), '缓存根目录不得是符号链接。');
  const root = makeDirectory(requested);
  const checkRoot = () => need(lstat(root)?.isDirectory(), '缓存根目录消失或被替换为符号链接。');

  // 缓存有独立的目录布局；只在已验证的父目录下清理占错位置的节点，不沿链接递归。
  function child(parent, name, directory) {
    const file = path.join(parent, name);
    const stat = lstat(file);
    if (stat && !(directory ? stat.isDirectory() : stat.isFile())) {
      fs.rmSync(file, { force: true, recursive: stat.isDirectory() });
    }
    return safePath(parent, name);
  }

  // 一帧的落盘位置：档位 / 镜头 / 镜头版本 / 帧文件
  function segments(entry) {
    need(isPlainObject(entry) && isDigest(entry.key) && isDigest(entry.shotKey) && isShotId(entry.shotId) && TIERS.includes(entry.tier),
      '缓存条目必须是 computeFrameCacheKey 的返回值。');
    return [entry.tier, `shot-${entry.shotId}`, entry.shotKey.slice(7), `${entry.key.slice(7)}.frame`];
  }

  function fileOf(entry) {
    checkRoot();
    const names = segments(entry);
    return names.reduce((dir, name, depth) => child(dir, name, depth < names.length - 1), root);
  }

  // 发布（改名到位）与「核对身份后删除」在同一把跨进程文件锁里互斥：核对之后、删除之前不会有新帧换进来。
  // 拿不到锁（根只读、别的进程久占）就抛错，绝不无锁发布或删除；命中读取不进这把锁，只读的共享缓存照常读。
  // 同一进程里指向同一根目录的句柄共用一份状态：已在临界区里（held）再进来直接执行，靠 putSeq 发现期间的发布。
  // 大小写不敏感的卷上同一目录有多种写法，所以按设备号与节点号认根；拿不到节点号的文件系统退回内核给出的真实路径。
  // 真实路径不转小写：区分大小写的卷上只差大小写的是两个目录，转了会共用状态、跳过锁；本地 APFS、NTFS 上内核已把写法归一。
  // shortcut: 节点号为 0 且内核不归一大小写的卷（个别 FUSE、网络盘）上，同一根的两种写法在临界区里重入会等到锁超时报错，那时统一用一种写法打开缓存。
  const stamp = file => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  // 状态按操作这一刻的物理根取，不在打开时固定：根目录被改名轮换、原路径重建后，新旧句柄争的是同一个 .cache.lock，必须认到同一份状态。
  // 取样遇到共享冲突就退避重来；节点号为 0 时设备号分不出同卷的两个目录，只能用路径。
  function stateOf(dir) {
    const lockKey = retrySharing(dir, () => {
      const now = stamp(dir);
      if (now && now.ino > 0n) return `${now.dev}:${now.ino}`;
      try {
        return fs.realpathSync.native(dir);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return path.resolve(dir); // 根已不在：随后的建锁会报 ENOENT，由 put 补建后重来
      }
    }, 12, fs.constants.R_OK);
    return processLocks.get(lockKey) ?? processLocks.set(lockKey, { held: false, putSeq: 0 }).get(lockKey);
  }
  function withCacheLock(run, timeoutMs) {
    const entered = stateOf(root);
    // 节点号为 0 时原路径被轮换重建会撞上同一把路径键：必须核实外层持锁目录上仍是当前这把锁，才算同代重入
    if (entered.held && entered.ownsLock?.(path.join(entered.lockedRoot, '.cache.lock'))) return run(entered, root);
    // held 只在真正拿到文件锁之后置位：还在等别的进程放锁时重入的调用同样要去等锁，不能当成已持锁。
    return withFileLock(path.join(root, '.cache'), (locked, ownsLock) => {
      // 等锁期间、拿到锁之后根都可能被轮换：状态认锁所在的那一代目录，不在原路径上别人的目录里标记持锁
      const lockedRoot = path.dirname(locked());
      const state = stateOf(lockedRoot);
      const prevHeld = state.held;
      const prevOwns = state.ownsLock;
      const prevRoot = state.lockedRoot;
      state.held = true;
      state.ownsLock = ownsLock;
      state.lockedRoot = lockedRoot;
      try {
        return run(state, lockedRoot);
      } finally {
        state.held = prevHeld;
        state.ownsLock = prevOwns;
        state.lockedRoot = prevRoot;
      }
    }, timeoutMs, '缓存');
  }

  // 一个条目一个文件：一行 JSON 文件头加颜色层字节，改名一步到位，不会出现头和颜色层对不上的中间态。
  const validSeam = seam => seam === undefined || (Array.isArray(seam) && seam.length > 0 && seam.length <= SEAM_BINS && seam.every(Number.isFinite));
  const validRun = id => typeof id === 'string' && id.length > 0;
  // layers 是随颜色层一起存的具名辅助层 { 名字: 字节 }（出片链路放编号层、深度、法线这些层文件）：
  // 按名字的次序接在颜色层后面，每一层的长度与摘要记进同一份文件头。
  function put(entry, { colorBytes, layers, meta = {}, seam, runId = randomUUID() } = {}) {
    const file = fileOf(entry);
    need(colorBytes instanceof Uint8Array && colorBytes.length > 0, '颜色层必须是非空的 Buffer 或 Uint8Array。');
    need(layers === undefined || (isPlainObject(layers) && Object.entries(layers).every(([name, data]) => name !== '' && data instanceof Uint8Array && data.length > 0)),
      '辅助层必须是 { 名字: 非空的 Buffer 或 Uint8Array }。');
    need(isPlainObject(meta) && validSeam(seam) && validRun(runId), '元数据、接缝特征或写入轮次无效。');
    const { timing, ...stable } = meta;
    const colorSha256 = sha256(colorBytes);
    const names = Object.keys(layers ?? {}).sort(byText);
    const fields = { format: FORMAT, key: entry.key, colorSha256, meta: stable, runId, ...(seam && { seam }),
      ...(names.length && { layers: names.map(name => ({ name, bytes: layers[name].length, sha256: sha256(layers[name]) })) }) };
    const header = canonicalJson({ ...fields, headerSha256: sha256(canonicalJson(fields)) });
    const bytes = Buffer.concat([Buffer.from(`${header}\n`), colorBytes, ...names.map(name => layers[name])]);
    for (let attempt = 0; ; attempt++) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        atomicWrite(file, bytes, { stagingParent: root, aroundPublish: publish => withCacheLock((state, lockedRoot) => {
          // 锁落在被轮换走的目录里：原路径上的目录不归这把锁管，按目录不在了处理，下面补建后重来
          if (lockedRoot !== root) throw Object.assign(new Error('缓存根目录在发布前被轮换。'), { code: 'ENOENT' });
          state.putSeq += 1;
          publish();
        }) });
        break;
      } catch (error) {
        // 并发失效/清理可能刚移走父目录；只补一次，持续的 I/O 故障交给调用方。
        if (error.code !== 'ENOENT' || attempt > 0) throw error;
        fileOf(entry);
      }
    }
    return { colorSha256 };
  }

  // 共享冲突的退避期间，别的写者可能已在同一路径原子发布了新帧：每次删除前重验身份，只删快照里的那个文件。
  // 锁套在单次尝试里面，退避等待时不占锁。
  function removeSame(file, snap, timeoutMs) {
    let removed = false;
    retrySharing(file, () => withCacheLock((state, lockedRoot) => {
      const target = path.join(lockedRoot, path.relative(root, file)); // 根被轮换时，核对与删除都落在锁所在的那一代目录里
      const seqBefore = state.putSeq;
      const now = stamp(target);
      if (state.putSeq !== seqBefore || !now || !snap || now.ino !== snap.ino || now.size !== snap.size || now.mtimeNs !== snap.mtimeNs || now.ctimeNs !== snap.ctimeNs) return;
      try {
        fs.unlinkSync(target);
        removed = true;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }, timeoutMs), 5);
    return removed;
  }

  // 头部和颜色必须来自同一次读取；调用方以后再取颜色时用返回的摘要核对。
  // 命中读取不要求写权限：只读缓存里清不掉的错位节点、清不掉的坏帧都按未命中处理，不删也不崩。
  function get(entry) {
    const names = segments(entry);
    const file = path.join(root, ...names);
    let found;
    try {
      // 逐段检查和读取同在一次尝试里：哪一步遇到共享冲突都整体退避重来，瞬态错误不会变成假未命中。
      found = retrySharing(file, () => {
        checkRoot();
        let node = root;
        let snap;
        for (const [depth, name] of names.entries()) {
          node = path.join(node, name);
          snap = stamp(node);
          if (!snap) return undefined;
          if (depth < names.length - 1 ? snap.isDirectory() : snap.isFile()) continue;
          try {
            fs.rmSync(node, { force: true, recursive: snap.isDirectory() }); // 占错位置的节点（含符号链接）拆掉不跟
          } catch (error) {
            if (!['EACCES', 'EPERM', 'EROFS'].includes(error.code)) throw error;
          }
          return undefined;
        }
        return [snap, fs.readFileSync(file)];
      }, 12, fs.constants.R_OK);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (!found) return undefined;
    const [snap, raw] = found;
    const split = raw.indexOf(0x0a);
    let colorBytes = raw.subarray(split + 1);
    let layers;
    let fields;
    try {
      const { headerSha256, ...body } = JSON.parse(raw.subarray(0, Math.max(split, 0)).toString('utf8'));
      if (body.layers !== undefined) {
        // 带辅助层的条目：从文件尾部往前一层层切下来，长度不对或摘要对不上整条按坏帧处理
        need(Array.isArray(body.layers), '辅助层清单无效。');
        layers = {};
        for (const layer of body.layers.toReversed()) {
          need(isPlainObject(layer) && typeof layer.name === 'string' && isCount(layer.bytes) && layer.bytes < colorBytes.length, '辅助层长度无效。');
          layers[layer.name] = colorBytes.subarray(colorBytes.length - layer.bytes);
          colorBytes = colorBytes.subarray(0, colorBytes.length - layer.bytes);
          need(layer.sha256 === sha256(layers[layer.name]), '辅助层摘要对不上。');
        }
      }
      if (body.format === FORMAT && body.key === entry.key && isPlainObject(body.meta) && validRun(body.runId) && validSeam(body.seam) &&
          headerSha256 === sha256(canonicalJson(body)) && colorBytes.length && body.colorSha256 === sha256(colorBytes)) fields = body;
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof TypeError || error instanceof RangeError)) throw error;
    }
    if (!fields) {
      try {
        removeSame(file, snap, 200); // 机会性清理：短等一下锁，等不到就留给下一次 put 覆盖或 prune
      } catch (error) {
        // 已经确定是未命中：建锁或删除遇到任何文件系统错误（磁盘满、句柄用尽、只读、等锁超时）都留着坏帧，只放过非系统错误。
        // Windows 上 libuv 认不出的系统错误码是 'UNKNOWN'（errno -4094），同样算文件系统错误。
        // 系统错误码不带下划线；带下划线的 ERR_*（Node 的参数、编程错误）和没有 code 的错误照常抛出。
        if (!(error?.code === 'UNKNOWN' || /^E[A-Z0-9]+$/.test(error?.code))) throw error;
      }
      return undefined;
    }
    try {
      fs.utimesSync(file, new Date(), new Date()); // 命中算「最近用过」，prune 按它取舍
    } catch {
      // 只读的共享缓存改不了时间，不影响命中
    }
    const { colorSha256, meta, seam, runId } = fields;
    return { colorBytes, colorSha256, meta, seam, runId, ...(layers && { layers }) };
  }

  function list(dir) {
    try {
      return fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }
  const modified = file => lstat(file)?.mtimeMs ?? 0;

  // 逐文件认格式：只读符合帧缓存命名（<64 位十六进制>.frame）的文件的头一行 JSON。
  // 认得出 format 和 key、并且 key 和文件名对得上才算数；名字不合规范、读不到、认不出、对不上的都算 unknown，绝不当成旧格式误删
  function frameHeaderOf(file) {
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      const parts = [];
      let total = 0;
      for (;;) {
        const chunk = Buffer.alloc(total === 0 ? 4096 : HEADER_PEEK_BYTES);
        const read = fs.readSync(fd, chunk, 0, chunk.length, total);
        if (read <= 0) return null;
        const piece = chunk.subarray(0, read);
        total += read;
        const nl = piece.indexOf(10);
        if (nl >= 0) return JSON.parse(Buffer.concat([...parts, piece.subarray(0, nl)]).toString('utf8'));
        parts.push(piece);
        if (total >= HEADER_MAX_BYTES) return null;
      }
    } catch {
      return null;
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // 关不上也不影响判断
        }
      }
    }
  }

  // current 是当前格式（0.3）的帧，legacy 是旧格式（0.2）的帧，unknown 是认不出的（不是帧文件、头读不出、格式不认识、key 和文件名对不上）
  function frameKind(file, name) {
    if (!FRAME_FILE_RE.test(name)) return 'unknown';
    const head = frameHeaderOf(file);
    if (!isPlainObject(head) || typeof head.format !== 'string' || !isDigest(head.key) || head.key.slice(7) !== name.slice(0, -'.frame'.length)) return 'unknown';
    if (head.format === FORMAT) return 'current';
    return LEGACY_FORMATS.includes(head.format) ? 'legacy' : 'unknown';
  }

  // 保留策略（设计文档「中间产物留多久」）：草稿由调用方在作业结束时清，终稿每个镜头只留最近用过的一版，超过期限的都删。删不删按每个文件自己的身份定（见 frameKind）：认得出是旧格式（0.2）的帧一律删，当前格式的帧按保留策略删，认不出的文件一个都不动。
  function prune({ maxAgeMs = WEEK_MS, clearDraft = false, now = Date.now(), lockTimeoutMs } = {}) {
    need(Number.isFinite(maxAgeMs) && maxAgeMs >= 0 && Number.isFinite(now), '清理期限无效。');
    checkRoot();
    let removed = 0;
    for (const tier of TIERS) {
      for (const shot of list(child(root, tier, true)).filter(item => item.isDirectory())) {
        const versions = list(path.join(root, tier, shot.name)).filter(item => item.isDirectory()).map(version => {
          const dir = path.join(root, tier, shot.name, version.name);
          const files = list(dir).filter(item => item.isFile()).map(item => {
            const file = path.join(dir, item.name);
            const snap = stamp(file);
            return { file, snap, at: snap ? Number(snap.mtimeNs) / 1e6 : 0, kind: frameKind(file, item.name) };
          });
          const current = files.filter(item => item.kind === 'current');
          return { dir, files, current, latest: current.reduce((latest, item) => Math.max(latest, item.at), 0) };
        });
        versions.sort((a, b) => b.latest - a.latest || byText(a.dir, b.dir));
        // 旧格式的版本不参与「最近用过的一版」的排序：它再新也不会命中，不能把 0.3 的一版挤成「旧版」清掉
        const newest = versions.find(version => version.current.length > 0) ?? versions[0];
        for (const version of versions) {
          const whole = tier === 'draft' ? clearDraft : version !== newest;
          for (const { file, snap, at, kind } of version.files) {
            // 认不出身份的文件一个都不动；认得出是旧格式的帧一律删；当前格式的帧按保留策略删
            if (kind === 'unknown') continue;
            if (kind === 'current' && !whole && now - at <= maxAgeMs) continue;
            if (removeSame(file, snap, lockTimeoutMs)) removed += 1;
          }
          try {
            retrySharing(version.dir, () => fs.rmdirSync(version.dir), 5);
          } catch (error) {
            if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
          }
        }
      }
    }
    // 写到一半就退出的进程留下的暂存目录
    for (const item of list(root)) {
      const staging = path.join(root, item.name);
      if (item.name.startsWith('.write-') && now - modified(staging) > Math.max(maxAgeMs, 60_000)) fs.rmSync(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 10 });
    }
    return { removed };
  }

  function invalidateShot(entry) {
    const version = path.dirname(fileOf(entry));
    const retired = path.join(root, `.write-retired-${randomUUID()}`);
    try {
      retrySharing(version, () => fs.renameSync(version, retired));
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    // 重试只能看到全空或新版本；删除中断留下的暂存由 prune 回收。
    fs.rmSync(retired, { recursive: true, force: true, maxRetries: 5, retryDelay: 10 });
  }
  // 镜头这一版的核验记录（出片链路放 L2 纯函数门的结论）：和这一版的帧同在一个目录，用帧条目的文件头校验、同一把锁发布，
  // 随 invalidateShot、prune 和这一版的帧一起清。entry 给这一版镜头的任一帧条目。
  const verificationOf = entry => ({ ...entry, key: digest({ format: FORMAT, shotKey: entry.shotKey, record: 'verification' }) });
  const putShotVerification = (entry, record) => put(verificationOf(entry), { colorBytes: Buffer.from(canonicalJson(record)) });
  function getShotVerification(entry) {
    const hit = get(verificationOf(entry));
    return hit && JSON.parse(hit.colorBytes.toString('utf8'));
  }
  return Object.freeze({ root, get, put, prune, invalidateShot, getShotVerification, putShotVerification });
}

function tailDiffStats(a, b) {
  need((ArrayBuffer.isView(a) || Array.isArray(a)) && a.length > 0 && a.constructor === b?.constructor && a.length === b.length,
    '接缝检查的每一帧都要带同样类型、同样长度的 colorFloats。');
  const bytes = a instanceof Uint8Array || a instanceof Uint8ClampedArray;
  const histogram = new Uint32Array(256);
  let sum = 0;
  let ge15 = 0;
  let maxDelta = 0;
  for (let index = 0; index < a.length; index += 1) {
    const diff = Math.abs(a[index] - b[index]);
    if (!Number.isFinite(diff)) return { meanAbs: diff, p999: null, ge15Ratio: null, maxDelta: null };
    sum += diff;
    const scaled = bytes ? diff : diff * 255;
    const delta = Math.min(255, Math.round(scaled));
    histogram[delta] += 1;
    if (scaled >= 15) ge15 += 1;
    maxDelta = Math.max(maxDelta, delta);
  }
  const rank = Math.ceil(a.length * 0.999);
  let p999 = 0;
  let count = histogram[0];
  while (count < rank) count += histogram[++p999];
  return { meanAbs: sum * (bytes ? 1 / 255 : 1) / a.length, p999, ge15Ratio: ge15 / a.length, maxDelta };
}

function median(values) {
  values.sort((a, b) => a - b);
  return values.length ? (values[(values.length - 1) >> 1] + values[values.length >> 1]) / 2 : 0;
}

// 有轮次记录时，出自不同轮次的相邻帧就是交界；旧调用方只比较本次命中标记。
export function checkCacheSeams(frames, { determinism, seamFactor = 3, minSpikeFloor = 0.015, maxP999 = null, maxGe15Ratio = null, tailFactor = 3 } = {}) {
  need(DETERMINISM.includes(determinism), `determinism 只能是 ${DETERMINISM.join(' 或 ')}。`);
  need(Array.isArray(frames) && frames.every(isPlainObject), '接缝检查需要镜头帧列表。');
  const hasRuns = frames.some(frame => frame.runId !== undefined);
  need(frames.every(frame => hasRuns ? typeof frame.runId === 'string' && frame.runId.length : typeof frame.fromCache === 'boolean'),
    '每帧必须都有 runId，或全部使用旧接口的 fromCache。');
  need(Number.isFinite(seamFactor) && seamFactor > 0 && Number.isFinite(minSpikeFloor) && minSpikeFloor >= 0, '接缝阈值无效。');
  need(Number.isFinite(tailFactor) && tailFactor > 0
    && (maxP999 === null || (Number.isFinite(maxP999) && maxP999 >= 0 && maxP999 <= 255))
    && (maxGe15Ratio === null || (Number.isFinite(maxGe15Ratio) && maxGe15Ratio >= 0 && maxGe15Ratio <= 1)), '接缝尾部阈值无效。');
  const seams = new Set();
  const source = hasRuns ? 'runId' : 'fromCache';
  for (let frame = 1; frame < frames.length; frame += 1) {
    if (frames[frame][source] !== frames[frame - 1][source]) seams.add(frame);
  }
  if (determinism !== 'tolerance' || !seams.size) return { ok: true, checked: false, spikes: [] };
  if (frames.some(frame => !frame.colorFloats?.length || frame.colorFloats.length !== frames[0].colorFloats?.length)) {
    return { ok: false, checked: false, spikes: [], reason: '接缝特征缺失或长度不一致' };
  }

  const diffs = frames.slice(1).map((frame, index) => tailDiffStats(frames[index].colorFloats, frame.colorFloats));
  // 非交界帧的中位数给运动中的均值差和尾部占比提供基准。
  const calm = diffs.filter((_, index) => !seams.has(index + 1));
  const baseline = median(calm.map(stats => stats.meanAbs));
  const threshold = Math.max(minSpikeFloor, seamFactor * baseline);
  const tailThreshold = Math.max(0.002, tailFactor * median(calm.map(stats => stats.ge15Ratio).filter(ratio => ratio !== null)));
  const useAbsoluteTail = maxP999 !== null || maxGe15Ratio !== null;
  const spikes = [];
  for (const frame of seams) {
    const { meanAbs: diff, p999, ge15Ratio, maxDelta } = diffs[frame - 1];
    const tailSpike = useAbsoluteTail
      ? (maxP999 !== null && p999 > maxP999) || (maxGe15Ratio !== null && ge15Ratio > maxGe15Ratio)
      : p999 >= 15 && ge15Ratio > tailThreshold;
    // 无法计算的均值差也视为尖峰。
    const meanSpike = !(diff <= threshold);
    if (meanSpike || tailSpike) spikes.push({ frame, diff, baseline, threshold, p999, ge15Ratio, maxDelta, kind: meanSpike ? 'mean' : 'tail' });
  }
  return { ok: spikes.length === 0, checked: true, spikes };
}

// 逐镜头、逐帧先查缓存，没命中才调 renderFrame 并写回。shots 的每一项是 computeFrameCacheKey 的前五项，
// 加上 determinism 和摊平的 tier、samples、size、subs；帧号由这里按镜头局部帧号逐帧填。
// renderFrame({ shot, frame, tier, samples, size, subs }) 返回 { colorBytes, meta, colorFloats? }。
// 颜色层不留在内存里：出片时再取 cache.get(entry)，核对返回记录的 colorSha256。
export async function renderShotsWithCache({ shots, cache, renderFrame, filmId, rerenderOnSeamSpike = true, seamFactor, minSpikeFloor, signal } = {}) {
  need(Array.isArray(shots) && shots.length > 0 && shots.every(item => isPlainObject(item) && isPlainObject(item.shot)), 'shots 必须是非空的镜头输入列表。');
  need(isUnique(shots.map(item => item.shot.id)), '镜头 id 不能重复。');
  need(typeof cache?.get === 'function' && typeof cache.put === 'function' && typeof cache.invalidateShot === 'function' && typeof renderFrame === 'function', '需要 cache 与 renderFrame。');
  need(filmId === undefined || (typeof filmId === 'string' && filmId.length > 0), 'filmId 必须是非空字符串。');
  const runId = randomUUID();
  const done = [];
  for (const { shot, determinism, tier, samples, size, subs, ...keyed } of shots) {
    need(DETERMINISM.includes(determinism), `镜头 ${shot.id} 的 determinism 只能是 ${DETERMINISM.join(' 或 ')}。`);
    const totalFrames = shot.out - shot.in;
    need(isCount(totalFrames), `镜头 ${shot.id} 的 in、out 无效。`);
    let renderedFrames = 0;
    const position = frame => ({ shot: shot.id, shotFrame: frame, frame: shot.in + frame, ...(filmId !== undefined && { film: filmId }) });
    async function render(frame, entry) {
      signal?.throwIfAborted();
      const { colorBytes, colorFloats, meta = {} } = await renderFrame({ shot, frame, tier, samples, size, subs: sortedSubs(subs) });
      signal?.throwIfAborted();
      const seam = colorFloats === undefined ? undefined : seamSignature(colorFloats);
      const { colorSha256 } = cache.put(entry, { colorBytes, meta, seam, runId });
      renderedFrames += 1;
      return { frame, fromCache: false, entry, colorFloats: seam, runId, colorSha256, meta: { ...meta, ...position(frame) } };
    }

    const frames = [];
    for (let frame = 0; frame < totalFrames; frame += 1) {
      signal?.throwIfAborted();
      const entry = computeFrameCacheKey({ shot, ...keyed, renderSpec: { tier, samples, size, frame, subs } });
      const hit = cache.get(entry);
      if (!hit) {
        frames.push(await render(frame, entry));
      } else {
        const { film, ...stable } = hit.meta;
        const meta = { ...stable, ...position(frame), timing: { stateMs: 0, renderMs: 0, readbackMs: 0 } };
        frames.push({ frame, fromCache: true, entry, colorFloats: hit.seam, runId: hit.runId, colorSha256: hit.colorSha256, meta });
      }
    }

    let seamCheck = checkCacheSeams(frames, { determinism, seamFactor, minSpikeFloor });
    if (!seamCheck.ok && rerenderOnSeamSpike) {
      // 先使本版本的所有帧失效，再写第一帧；即使修复中断也不能留下已知有问题的交界。
      cache.invalidateShot(frames[0].entry);
      for (const [index, old] of frames.entries()) frames[index] = await render(old.frame, old.entry);
      seamCheck = { ...seamCheck, ok: true, rerendered: true };
    }
    const cachedFrames = frames.filter(frame => frame.fromCache).length;
    done.push({ shotId: shot.id, totalFrames, cachedFrames, renderedFrames, seamCheck,
      frames: frames.map(({ colorFloats, ...record }) => record) });
  }
  const sum = field => done.reduce((total, item) => total + item[field], 0);
  return { ok: done.every(item => item.seamCheck.ok), shots: done,
    totalFrames: sum('totalFrames'), totalRenderedFrames: sum('renderedFrames'), totalCachedFrames: sum('cachedFrames') };
}
