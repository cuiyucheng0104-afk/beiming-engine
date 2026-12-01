// agx-mhc 的算子链：交付链的场景参考分支照它出片。
// 次序照 Blender 自带色彩配置的 OCIO 处理器（默认优化之后，bake_agx.py 的 chain）：两张三维表各是一个算子，复制 Blender 自带的 .cube（换行规整成 LF）；
// 表前、两表之间、表后的矩阵、log2、log 式对比度、指数、sRGB 编码各连成一段，参数从处理器取出写成 JSON，也各是一个算子。
// .cube 复制时换行规整成 LF（lfBytes）：Windows 官方 Blender 自带的是 CRLF，规整后和其他平台逐字节相同，清单只登记一份。
// ffmpeg 里三维表走 lut3d（四面体插值，和 OCIO 同一种），JSON 段走 geq（双精度直算）。不用 lut1d：log2 作用在线性 HDR 上（样本到 2000），
// lut1d 最多 65536 个等距点，定义域要么截掉高光、要么格距大到 0.03，暗部的 log2 插值精度达不到色彩门的 1e-4。
// 跨通道矩阵本身可以用 colorchannelmixer 在浮点上做，这里也照样用 geq，在矩阵处切成几个 geq（见 opsFilter）。
// 算子文件不进仓库：派生到调用方给的目录（out/ 下或服务的数据目录），逐个对 view-chain-lock.json 核 sha256：
// 缺文件报 env.missing-tool，内容对不上报 env.lib-mismatch。
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CompError, bad, escapeFilterValue, runTool, tools } from '../tool.mjs';
import { agxChain, lfBytes } from './bake-agx.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const CHAIN_LOCK = join(HERE, 'view-chain-lock.json');
const FLT_MIN = 2 ** -126;
const hex = (bytes) => createHash('sha256').update(bytes).digest('hex');
const coded = (code, message) => Object.assign(new Error(message), { code });

export const readChainLock = () => JSON.parse(readFileSync(CHAIN_LOCK, 'utf8'));
export { lfBytes };

/**
 * 算子参数写成 JSON，每个数取 10 位有效数字。OCIO 合并矩阵时 arm64 与 x86-64 末一两位二进制不同（同一份配置，相对差 1e-15 上下），
 * 不取整的话同一条链在两种机器上字节不同、钉不住；10 位有效数字的误差 1e-10，比色彩门 1e-4 小六个数量级。
 * 取整会溢出的（分级的夹值是双精度最大值）原样写。
 */
const round10 = (v) => { const r = Number(v.toPrecision(10)); return Number.isFinite(r) ? r : v; };
export const opsJson = (ops) => JSON.stringify(ops, (_, v) => (typeof v === 'number' && Number.isFinite(v) ? round10(v) : v));

/** 用暂存目录替换目标目录：已有目录先挪到同级临时备份，替换失败回滚；回滚失败时保留备份并抛带备份路径的错误 */
function replaceDir(staged, target, tmp, onRaceVerify, fsOps = {}) {
  const lstat = fsOps.lstatSync ?? lstatSync;
  const rename = fsOps.renameSync ?? renameSync;
  if (onRaceVerify && lstat(target, { throwIfNoEntry: false })) {
    try {
      onRaceVerify();
      return;
    } catch { /* 目标当前不可用，继续用已校验的暂存目录替换 */ }
  }
  const backup = join(tmp, 'backup');
  let movedOld = false;
  if (lstat(target, { throwIfNoEntry: false })) {
    try {
      rename(target, backup);
      movedOld = true;
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  try {
    rename(staged, target);
  } catch (err) {
    let rollbackErr = null;
    let rolledBack = false;
    if (movedOld && !lstat(target, { throwIfNoEntry: false }) && lstat(backup, { throwIfNoEntry: false })) {
      try {
        rename(backup, target);
        rolledBack = true;
      } catch (rbErr) {
        rollbackErr = rbErr;
      }
    }
    if (onRaceVerify && (err.code === 'EEXIST' || err.code === 'ENOTEMPTY' || err.code === 'EPERM' || err.code === 'EACCES')) {
      try {
        onRaceVerify();
        return;
      } catch { /* 保留原错 */ }
    }
    if (movedOld && !rolledBack) {
      let hasBackup;
      try { hasBackup = Boolean(lstat(backup, { throwIfNoEntry: false })); } catch { hasBackup = true; }
      if (hasBackup) {
        const detail = rollbackErr
          ? `替换算子目录失败（${err.message}），且回滚旧目录失败（${rollbackErr.message}）；旧目录备份已保留在 ${backup}`
          : `替换算子目录失败（${err.message}），旧目录未能自动回滚；旧目录备份已保留在 ${backup}`;
        throw Object.assign(new Error(detail, { cause: err }), {
          ...(err.code ? { code: err.code } : {}),
          backupPath: backup,
          ...(rollbackErr ? { rollbackError: rollbackErr } : {}),
        });
      }
    }
    throw err;
  }
}

/** 用暂存目录替换目标目录并清理暂存工作目录；回滚失败时保留旧目录备份并报告路径 */
export function publishViewChainDir(staged, target, tmp, { onRaceVerify = null, fsOps = {} } = {}) {
  const lstat = fsOps.lstatSync ?? lstatSync;
  const rename = fsOps.renameSync ?? renameSync;
  const readdir = fsOps.readdirSync ?? readdirSync;
  const rm = fsOps.rmSync ?? rmSync;
  let preserveBackup = false;
  try {
    replaceDir(staged, target, tmp, onRaceVerify, { lstatSync: lstat, renameSync: rename });
  } catch (err) {
    if (err?.backupPath) preserveBackup = true;
    throw err;
  } finally {
    if (preserveBackup) {
      try {
        for (const name of readdir(tmp)) {
          if (name !== 'backup') rm(join(tmp, name), { recursive: true, force: true });
        }
      } catch { /* 保留旧目录备份优先 */ }
    } else {
      rm(tmp, { recursive: true, force: true });
    }
  }
}

async function stageAndPublish({ blenderBin, dir, limitMs, verify = false }) {
  const target = resolve(dir);
  mkdirSync(dirname(target), { recursive: true });
  const tmp = mkdtempSync(join(dirname(target), '.view-chain-'));
  let handedOff = false;
  try {
    const c = await agxChain({ blenderBin, workDir: tmp, limitMs });
    const runs = [];
    for (const op of c.ops) {
      if (op.op === 'lut3d') runs.push({ cube: op.file });
      else if (runs.at(-1)?.ops) runs.at(-1).ops.push(op);
      else runs.push({ ops: [op] });
    }
    const staged = join(tmp, 'chain');
    mkdirSync(staged);
    const chain = runs.map((r, i) => {
      const file = `${String(i).padStart(2, '0')}-${r.cube ?? 'ops.json'}`;
      const bytes = r.cube ? lfBytes(readFileSync(join(c.luts, r.cube))) : Buffer.from(`${opsJson(r.ops)}\n`);
      writeFileSync(join(staged, file), bytes);
      return { file, from: r.cube ? `datafiles/colormanagement/luts/${r.cube}` : 'datafiles/colormanagement/config.ocio', sha256: hex(bytes) };
    });
    const verified = verify ? verifyViewChain(staged) : null;
    handedOff = true;
    publishViewChainDir(staged, target, tmp, { onRaceVerify: verify ? () => verifyViewChain(target) : null });
    return { blender: c.blender, ocio: c.ocio, chain, verified };
  } finally {
    if (!handedOff) rmSync(tmp, { recursive: true, force: true });
  }
}

/** 从 Blender 取算子链写进 dir（整目录替换）。返回 { blender, ocio, chain: [{ file, from, sha256 }] }；sha256 是 64 位十六进制 */
export async function deriveViewChain({ blenderBin, dir, limitMs }) {
  const { blender, ocio, chain } = await stageAndPublish({ blenderBin, dir, limitMs, verify: false });
  return { blender, ocio, chain };
}

function hasNonDirectoryAncestor(targetPath) {
  let cur = dirname(resolve(targetPath));
  while (true) {
    try {
      const st = statSync(cur);
      return !st.isDirectory();
    } catch (err) {
      if (err.code === 'ENOTDIR') return true;
      if (err.code === 'ENOENT') {
        let lst;
        try { lst = lstatSync(cur, { throwIfNoEntry: false }); } catch (e) { if (e.code === 'ENOTDIR') return true; throw e; }
        if (lst) return true;
      } else {
        throw err;
      }
    }
    const parent = dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
}

/** dir 里的算子文件逐个对清单：多、少、类型不对、哈希对不上都报错。返回进锁的算子链 [{ file, sha256 }] */
export function verifyViewChain(dir, lock = readChainLock()) {
  const hint = `（要 Blender ${Object.keys(lock.blender).join(' 或 ')} 自带的色彩配置）`;
  const fail = (code, detail) => coded(code, `${lock.name} 的算子链和 view-chain-lock.json 对不上：${detail}${hint}`);
  let have = [];
  let dirStat = null;
  try {
    dirStat = statSync(dir);
  } catch (err) {
    if (err.code === 'ENOTDIR') throw fail('env.lib-mismatch', '算子目录的上级路径不是目录');
    if (err.code !== 'ENOENT') throw err;
    let linkStat = null;
    try { linkStat = lstatSync(dir, { throwIfNoEntry: false }); } catch (e) { if (e.code !== 'ENOTDIR') throw e; }
    if (linkStat) throw fail('env.lib-mismatch', '算子目录不是目录');
    if (hasNonDirectoryAncestor(dir)) throw fail('env.lib-mismatch', '算子目录的上级路径不是目录');
  }
  if (dirStat) {
    if (!dirStat.isDirectory()) throw fail('env.lib-mismatch', '算子目录不是目录');
    have = readdirSync(dir);
  }
  const absent = lock.chain.filter((x) => !have.includes(x.file)).map((x) => `缺 ${x.file}`);
  const extra = have.filter((f) => !lock.chain.some((x) => x.file === f)).map((f) => `清单里没有 ${f}`);
  const badItems = [];
  for (const x of lock.chain) {
    if (!have.includes(x.file)) continue;
    const p = join(dir, x.file);
    let st;
    try {
      st = statSync(p);
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
        badItems.push(`${x.file} 不是普通文件`);
        continue;
      }
      throw err;
    }
    if (!st.isFile()) {
      badItems.push(`${x.file} 不是普通文件`);
      continue;
    }
    if (hex(readFileSync(p)) !== x.sha256) badItems.push(`${x.file} 的 sha256 对不上`);
  }
  const problems = [...absent, ...extra, ...badItems];
  if (problems.length) {
    throw fail(absent.length ? 'env.missing-tool' : 'env.lib-mismatch', problems.join('；'));
  }
  return lock.chain.map(({ file, sha256 }) => ({ file, sha256 }));
}

/** 目录核得过就用；核不过、又有 Blender 时先在暂存目录派生并核过清单再替换。返回 [{ file, sha256 }] */
export async function ensureViewChain({ blenderBin, dir, limitMs }) {
  try { return verifyViewChain(dir); } catch (e) { if (!blenderBin) throw e; }
  const { verified } = await stageAndPublish({ blenderBin, dir, limitMs, verify: true });
  return verified;
}

const n = (x) => {
  if (!Number.isFinite(x)) throw bad(`算子参数必须是有限数，给的是 ${x}`);
  return String(x);
};
const no = (why) => bad(`算子链：${why}`);

/** 一段 JSON 算子 → 每个通道一条 geq 表达式。口径和 bake-agx.mjs 的 applyAgxChain 一致 */
const STEP = {
  matrix(op, e) {
    if (!op.forward || [3, 7, 11].some((k) => op.m[k] !== 0)) throw no('矩阵只认正向、不带透明度列');
    return [0, 1, 2].map((i) => {
      const terms = [0, 1, 2].filter((j) => op.m[4 * i + j] !== 0).map((j) => `${n(op.m[4 * i + j])}*(${e[j]})`);
      if (op.offset[i] !== 0) terms.push(n(op.offset[i]));
      return terms.length ? terms.join('+') : '0';
    });
  },
  log: (op, e) => e.map((x) => (op.forward ? `log(max(${x},${n(FLT_MIN)}))/log(${n(op.base)})` : `pow(${n(op.base)},${x})`)),
  'grading-primary'(op, e) {
    const id = (a, x) => a.every((y) => y === x);
    if (op.style !== 'GRADING_LOG' || !op.forward || !id(op.brightness, 0) || !id(op.gamma, 1) || !id(op.offset, 0) || !id(op.exposure, 0)
      || !id(op.lift, 0) || !id(op.gain, 1) || op.saturation !== 1) throw no('分级只认 log 式、正向、只调对比度的一档');
    const pivot = 0.5 + 0.5 * op.pivot;
    return e.map((x, i) => `min(${n(op.clampWhite)},max(${n(op.clampBlack)},((${x})-${n(pivot)})*${n(op.contrast[i] * op.contrast[3])}+${n(pivot)}))`);
  },
  exponent(op, e) {
    if (!op.forward || op.negative !== 'NEGATIVE_CLAMP') throw no('指数只认正向、负数夹到 0');
    return e.map((x, i) => `pow(max(${x},0),${n(op.value[i])})`);
  },
  moncurve(op, e) {
    if (op.forward || op.negative !== 'NEGATIVE_LINEAR') throw no('sRGB 编码只认反向（线性到编码）、负数走直线段');
    return e.map((x, i) => {
      const g = op.gamma[i], o = op.offset[i], eb = o / (g - 1), k = ((eb + o) / (1 + o)) ** g / eb;
      return `if(gt(${x},${n(k * eb)}),${n(1 + o)}*pow(${x},${n(1 / g)})-${n(o)},(${x})/${n(k)})`;
    });
  },
};

const RAW = ['r(X,Y)', 'g(X,Y)', 'b(X,Y)'];
const crossChannel = (op) => op.op === 'matrix' && [0, 1, 2].some((i) => [0, 1, 2].some((j) => i !== j && op.m[4 * i + j] !== 0));

/**
 * 一段 JSON 算子 → 一个或几个 geq。geq 的三个通道各算各的表达式，跨通道矩阵会把前面的式子在每个通道里各抄一遍，
 * 两个矩阵就是九遍；所以遇到跨通道矩阵、前面又已经有式子时，先把前面的落成一个 geq，矩阵从新的一帧上读。
 */
export function opsFilter(ops) {
  const out = [];
  let e = RAW;
  const flush = () => { if (e !== RAW) out.push(`geq=r='${e[0]}':g='${e[1]}':b='${e[2]}'`); e = RAW; };
  for (const op of ops) {
    if (!Object.hasOwn(STEP, op.op)) throw no(`不认识的算子 ${op.op}`);
    if (crossChannel(op)) flush();
    e = STEP[op.op](op, e);
  }
  flush();
  return out.length ? out.join(',') : 'null';
}

/**
 * 照算子链的次序拼 ffmpeg 滤镜（输入、输出都是线性光进来的 gbrpf32le）。{ dir, chain }：chain 是锁里 viewChain 的一条，
 * 每个文件读之前核 sha256，对不上报 contract.delivery-mismatch。
 */
export function chainFilter({ dir, chain }) {
  if (!Array.isArray(chain) || !chain.length) throw bad('算子链至少 1 项');
  return chain.map(({ file, sha256 }) => {
    const path = join(dir, file);
    if (!existsSync(path)) throw bad(`算子文件不存在：${file}（目录 ${dir}）`);
    const bytes = readFileSync(path);
    if (hex(bytes) !== sha256) throw new CompError('contract.delivery-mismatch', `算子文件 ${file} 的 sha256 和锁里的 ${sha256} 不同`);
    if (file.endsWith('.cube')) return `lut3d=file=${escapeFilterValue(path)}:interp=tetrahedral`;
    if (file.endsWith('.json')) return opsFilter(JSON.parse(bytes.toString('utf8')));
    throw bad(`算子文件只认 .cube、.json：${file}`);
  }).join(',');
}

/** 一行线性光像素（[r, g, b] 的数组）过 -filter_complex 的 `[0:v]<graph>[o]`，读回同样多个 32 位浮点像素 */
export function ffmpegPixels(pixels, graph, workDir) {
  const w = pixels.length, raw = Buffer.alloc(w * 12), inPath = join(workDir, 'pixels-in.raw'), outPath = join(workDir, 'pixels-out.raw');
  // gbrpf32le 的平面次序 G、B、R
  [1, 2, 0].forEach((c, plane) => pixels.forEach((v, x) => raw.writeFloatLE(v[c], (plane * w + x) * 4)));
  writeFileSync(inPath, raw);
  const fmt = ['-f', 'rawvideo', '-pix_fmt', 'gbrpf32le'];
  try {
    runTool(tools().ffmpeg, ['-nostdin', '-hide_banner', '-v', 'error', '-y', ...fmt, '-s', `${w}x1`, '-r', '24', '-i', inPath, '-an',
      '-filter_complex', `[0:v]${graph}[o]`, '-map', '[o]', '-frames:v', '1', ...fmt, outPath], { what: '算子链读数' });
    const out = readFileSync(outPath);
    if (out.length !== raw.length) throw new CompError('failure.ffmpeg', `算子链读数：ffmpeg 交回 ${out.length} 字节，应为 ${raw.length}`);
    return pixels.map((_, x) => [2, 0, 1].map((plane) => out.readFloatLE((plane * w + x) * 4)));
  } finally { rmSync(inPath, { force: true }); rmSync(outPath, { force: true }); }
}
