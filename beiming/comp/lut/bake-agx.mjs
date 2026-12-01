// agx-mhc 查找表：对数整形曲线、.cube 的烘焙和查表、按 colorRef 分流的显示编码。
// 场景参考镜头的颜色层是场景线性光（Rec.709 原色），HDR 级会超过 1.0；三维查找表的定义域只有 0 到 1，
// 所以必须先过对数整形再查表，不整形直接查会把 1.0 以上全部切平。显示参考镜头只差一步 sRGB 编码，不查表。
// 这里的 applyShaperAndLut 和 ffmpegFilter 给出的滤镜链是同一条算式：整形 → lut3d（四面体插值）。
import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { escapeFilterValue } from '../tool.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * 对数整形的三个常数。midGray 是线性光里的中灰（无单位的场景线性值）；minStops、maxStops 是相对中灰的曝光档数，
 * 取的是 Blender 色彩配置里 AgX Log 的分配范围，共 25 档：线性 0.18 × 2^−12.47393 ≈ 3.2e-5 到 0.18 × 2^12.5260688 ≈ 1061。
 */
export const SHAPER = Object.freeze({ midGray: 0.18, minStops: -12.47393, maxStops: 12.5260688 });

const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** 线性光 [r, g, b]（≥ 0，可以远大于 1）→ 对数域 [0, 1]。不大于 0 的值落在 0。 */
export const shaperEncode = (linearRgb) => linearRgb.map((v) =>
  (v > 0 ? clamp01((Math.log2(v / SHAPER.midGray) - SHAPER.minStops) / (SHAPER.maxStops - SHAPER.minStops)) : 0));

const srgbChannel = (v) => {
  const c = clamp01(v);
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
};

/** 显示空间的线性编码值 [r, g, b] → sRGB 编码值，先截到 [0, 1]（数组入参；单通道标量版见 stitch.mjs）。 */
const srgbEncodeRgb = (linearRgb) => linearRgb.map(srgbChannel);

/** 保持既有公开导出名与数组入参口径不变，内部实现以 srgbEncodeRgb 区分于 stitch.mjs 的标量版。 */
export const srgbEncode = srgbEncodeRgb;

/** 读 .cube 的文本。只认三维表、定义域 0 到 1；返回 { size, data }，data 按红最快、蓝最慢排，每点三个数。 */
export function parseCube(text) {
  let size = 0;
  const values = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('TITLE')) continue;
    const parts = line.split(/\s+/);
    if (parts[0] === 'LUT_3D_SIZE') size = Number(parts[1]);
    else if (parts[0] === 'DOMAIN_MIN' || parts[0] === 'DOMAIN_MAX') {
      const want = parts[0] === 'DOMAIN_MIN' ? 0 : 1;
      if (parts.slice(1).some((p) => Number(p) !== want)) throw new Error(`.cube 的定义域必须是 0 到 1，读到 ${line}`);
    } else if (/^[A-Z][A-Z_0-9]*$/.test(parts[0])) throw new Error(`.cube 里有不认识的关键字：${parts[0]}`);
    else values.push(Number(parts[0]), Number(parts[1]), Number(parts[2]));
  }
  if (!Number.isInteger(size) || size < 2) throw new Error('.cube 缺 LUT_3D_SIZE');
  if (values.length !== size ** 3 * 3 || values.some((v) => !Number.isFinite(v))) throw new Error(`.cube 应该有 ${size ** 3} 行数据，读到 ${values.length / 3} 行`);
  return { size, data: Float64Array.from(values) };
}

/** 在 [0, 1]³ 上查三维表，四面体插值（和 FFmpeg lut3d 的 interp=tetrahedral、OCIO 的 INTERP_TETRAHEDRAL 同一种）。 */
export function lookup(lut, rgb) {
  const n = lut.size, base = [0, 0, 0], frac = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const s = clamp01(rgb[i]) * (n - 1);
    base[i] = Math.min(Math.floor(s), n - 2);
    frac[i] = s - base[i];
  }
  const at = (p) => (p[0] + n * (p[1] + n * p[2])) * 3;
  // 从格子的近角出发，按小数部分从大到小的次序每次沿一个轴走一步，走到远角
  const order = [0, 1, 2].sort((a, b) => frac[b] - frac[a]);
  const corner = [...base], out = [0, 0, 0];
  let prev = at(corner);
  for (let c = 0; c < 3; c++) out[c] = lut.data[prev + c];
  for (const axis of order) {
    corner[axis] += 1;
    const next = at(corner);
    for (let c = 0; c < 3; c++) out[c] += (lut.data[next + c] - lut.data[prev + c]) * frac[axis];
    prev = next;
  }
  return out;
}

/** 场景线性光 [r, g, b] → 显示空间的 sRGB 编码值 [0, 1]：先过对数整形，再查 lut（parseCube 的返回值）。 */
export const applyShaperAndLut = (linearRgb, lut) => lookup(lut, shaperEncode(linearRgb));

/** 按镜头的 colorRef 分流：scene 走整形加查表（必须给 lut），display 只做 sRGB 编码。 */
export function displayEncode(linearRgb, colorRef, lut) {
  if (colorRef === 'display') return srgbEncodeRgb(linearRgb);
  if (colorRef === 'scene') return applyShaperAndLut(linearRgb, lut);
  throw new Error(`colorRef 只能是 scene、display，给的是 ${colorRef}`);
}

/**
 * 同一条分流写成 FFmpeg 的滤镜链，输入必须是线性光的浮点平面格式（gbrpf32le）。cubePath 是 .cube 的路径，只有 scene 用。
 * 路径经 escapeFilterValue 按滤镜选项与滤镜图两级转义，支持 Windows 路径与含特殊字符的路径。
 */
export function ffmpegFilter(colorRef, cubePath) {
  const planes = (expr) => ['r', 'g', 'b'].map((p) => `${p}='${expr.replaceAll('V', `${p}(X,Y)`)}'`).join(':');
  if (colorRef === 'display') return `geq=${planes('if(lte(clip(V,0,1),0.0031308),12.92*clip(V,0,1),1.055*pow(clip(V,0,1),1/2.4)-0.055)')}`;
  if (colorRef !== 'scene') throw new Error(`colorRef 只能是 scene、display，给的是 ${colorRef}`);
  if (typeof cubePath !== 'string' || !cubePath || cubePath.includes('\0')) throw new Error('查找表的路径必须是非空字符串且不含空字符');
  const { midGray, minStops, maxStops } = SHAPER;
  const shaper = `if(gt(V,0),clip((log(V/${midGray})/log(2)-(${minStops}))/${maxStops - minStops},0,1),0)`;
  return `geq=${planes(shaper)},lut3d=file=${escapeFilterValue(cubePath)}:interp=tetrahedral`;
}

/** 起一个一次性的后台 Blender 跑 bake_agx.py。不出声（-noaudio），不读用户配置（--factory-startup）。 */
export function runBlenderJob(blenderBin, job, limitMs = 120000) {
  if (!blenderBin) {
    const e = new Error('没有 Blender：烘 AgX 查找表要用 Blender 自带的色彩配置');
    e.code = 'env.missing-tool';
    throw e;
  }
  if (!Number.isInteger(limitMs) || limitMs < 1 || limitMs > 2147483647) throw new Error('limitMs 必须是 1 到 2147483647 的整数');
  return new Promise((ok, fail) => {
    execFile(blenderBin, ['-b', '-noaudio', '--factory-startup', '--python-exit-code', '1', '--python', join(HERE, 'bake_agx.py'), '--', JSON.stringify(job)],
      { maxBuffer: 16 * 1024 * 1024, timeout: limitMs, killSignal: 'SIGKILL' }, (err, stdout, stderr) => {
        if (!err) return ok();
        if (err.code === 'ENOENT') err.code = 'env.missing-tool';
        if (err.killed) return fail(new Error(`Blender 烘表任务被终止（时限 ${limitMs} 毫秒）`, { cause: err }));
        const diagnostic = `${stdout}\n${stderr}`.trim().split('\n').slice(-6).join(' | ');
        err.message = `Blender 跑 bake_agx.py 失败：${diagnostic || err.message}`;
        fail(err);
      });
  });
}

/**
 * 烘 agx-mhc 三维查找表：gridSize³ 个点，输入是 shaperEncode 之后的 [0, 1]，输出是显示空间的 sRGB 编码值。
 * 写成标准 .cube（每个数 6 位小数），返回文件内容的哈希：sha256: 加 64 位小写十六进制。
 * 复算：对 outPath 的全部字节算 SHA-256；同一个 Blender 版本、同一个 gridSize 烘出的文件逐字节相同。
 */
export async function bakeAgxLut({ blenderBin, gridSize = 65, outPath, limitMs }) {
  if (!Number.isInteger(gridSize) || gridSize < 2) throw new Error(`gridSize 必须是不小于 2 的整数，给的是 ${gridSize}`);
  const dir = await mkdtemp(join(dirname(outPath), '.agx-'));
  const staged = join(dir, 'agx.cube');
  try {
    await runBlenderJob(blenderBin, { mode: 'bake', gridSize, outPath: staged, shaper: SHAPER }, limitMs);
    const hash = createHash('sha256').update(await readFile(staged)).digest('hex');
    await rename(staged, outPath);
    return `sha256:${hash}`;
  } finally { await rm(dir, { recursive: true, force: true }); }
}

const FLT_MIN = 2 ** -126;
const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * 换行规整成 LF：每个 CR LF 换成 LF，单独的 CR、LF 和其他字节不动；没有 CR LF 时原样返回同一个 Buffer。
 * Windows 官方 Blender 安装包（zip 原样解压）里 datafiles/colormanagement 下的 config.ocio 与 .cube 是 CRLF，
 * 其他平台是 LF；内容逐行相同，规整之后逐字节相同。哈希和派生的算子文件都按规整后的字节，锁里只登记一份。
 */
export function lfBytes(bytes) {
  let n = 0;
  for (let i = 0; i + 1 < bytes.length; i++) if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a) n++;
  if (!n) return bytes;
  const out = Buffer.allocUnsafe(bytes.length - n);
  let j = 0;
  for (let i = 0; i < bytes.length; i++) if (!(bytes[i] === 0x0d && bytes[i + 1] === 0x0a)) out[j++] = bytes[i];
  return out;
}
const bad = (why) => new Error(`AgX 算子链：${why}`);

/**
 * 从 Blender 自带的色彩配置取 AgX Medium High Contrast 的算子链（bake_agx.py 的 chain：OCIO 默认优化之后的处理器，逐个算子），
 * 三维表从 Blender 自带的 .cube 读（按格数加指纹格点认是哪一张）。返回 { blender, ocio, ops, files }：files 是配置与用到的表的
 * 文件名与 sha256（sha256: 加 64 位十六进制，按 lfBytes 规整换行后的字节算），进锁用；ops 里的 lut3d 带 parseCube 读出的表。
 */
export async function agxChain({ blenderBin, workDir, limitMs }) {
  const out = join(workDir, 'agx-chain.json');
  await runBlenderJob(blenderBin, { mode: 'chain', outPath: out }, limitMs);
  const desc = JSON.parse(await readFile(out, 'utf8'));
  const cubes = (await readdir(desc.luts)).filter((f) => f.endsWith('.cube')).sort();
  const files = [{ file: 'config.ocio', sha256: `sha256:${sha256Hex(lfBytes(await readFile(desc.config)))}` }];
  const cache = new Map();
  for (const op of desc.ops) {
    if (op.op !== 'lut3d') continue;
    let hit = null;
    for (const f of cubes) {
      if (!cache.has(f)) {
        const bytes = lfBytes(await readFile(join(desc.luts, f)));
        try { cache.set(f, { lut: parseCube(bytes.toString('utf8')), sha256: `sha256:${sha256Hex(bytes)}` }); } catch { cache.set(f, null); }
      }
      const c = cache.get(f);
      if (!c || c.lut.size !== op.size) continue;
      const at = (i, j, k) => [0, 1, 2].map((ch) => c.lut.data[(i + op.size * (j + op.size * k)) * 3 + ch]);
      if (op.probe.every(([i, j, k, v]) => at(i, j, k).every((x, ch) => Math.abs(x - v[ch]) <= 1e-6))) { hit = f; break; }
    }
    if (!hit) throw bad(`${desc.luts} 里找不到 ${op.size}³、格点对得上的 .cube`);
    op.file = hit;
    op.lut = cache.get(hit).lut;
    if (!files.some((x) => x.file === hit)) files.push({ file: hit, sha256: cache.get(hit).sha256 });
  }
  return { blender: desc.blender, ocio: desc.ocio, display: desc.display, view: desc.view, look: desc.look, luts: desc.luts, ops: desc.ops, files };
}

/** 照 OCIO 的 ExponentWithLinear（moncurve）：编码值 e > o / (g − 1) 时 l = ((e + o) / (1 + o))^g，以下是过原点的切线 */
function moncurveSlope(g, o) {
  const eb = o / (g - 1);
  return ((eb + o) / (1 + o)) ** g / eb;
}

/** 场景线性光 [r, g, b] 走 agxChain 给的算子链，得显示空间的 sRGB 编码值（不截；表与指数已把值压在 0 到 1） */
export function applyAgxChain(rgb, chain) {
  let v = [...rgb];
  for (const op of chain.ops) {
    switch (op.op) {
      case 'matrix': {
        if (!op.forward) throw bad('矩阵只认正向');
        const m = op.m;
        v = [0, 1, 2].map((i) => m[4 * i] * v[0] + m[4 * i + 1] * v[1] + m[4 * i + 2] * v[2] + op.offset[i]);
        break;
      }
      case 'log':
        // OCIO 的对数先把输入夹到单精度最小正规数以上；反向是 base^x
        v = v.map((x) => (op.forward ? Math.log(Math.max(x, FLT_MIN)) / Math.log(op.base) : op.base ** x));
        break;
      case 'lut3d':
        v = lookup(op.lut, v);
        break;
      case 'grading-primary': {
        // 只认 log 式、除对比度外都是恒等的一档（AgX 外观只用到对比度）；对比度绕枢轴 0.5 + 0.5 × pivot
        const id = (a, x) => a.every((y) => y === x);
        if (op.style !== 'GRADING_LOG' || !op.forward || !id(op.brightness, 0) || !id(op.gamma, 1) || !id(op.offset, 0) || !id(op.exposure, 0)
          || !id(op.lift, 0) || !id(op.gain, 1) || op.saturation !== 1) throw bad('分级只认 log 式、正向、只调对比度的一档');
        const pivot = 0.5 + 0.5 * op.pivot;
        v = v.map((x, i) => Math.min(op.clampWhite, Math.max(op.clampBlack, (x - pivot) * op.contrast[i] * op.contrast[3] + pivot)));
        break;
      }
      case 'exponent':
        if (!op.forward || op.negative !== 'NEGATIVE_CLAMP') throw bad('指数只认正向、负数夹到 0');
        v = v.map((x, i) => Math.max(x, 0) ** op.value[i]);
        break;
      case 'moncurve':
        if (op.forward || op.negative !== 'NEGATIVE_LINEAR') throw bad('sRGB 编码只认反向（线性到编码）、负数走直线段');
        v = v.map((x, i) => {
          const g = op.gamma[i], o = op.offset[i], k = moncurveSlope(g, o);
          return x > k * (o / (g - 1)) ? (1 + o) * x ** (1 / g) - o : x / k;
        });
        break;
      default:
        throw bad(`不认识的算子 ${op.op}`);
    }
  }
  return v;
}
