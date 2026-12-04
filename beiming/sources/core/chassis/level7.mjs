#!/usr/bin/env node
// 北冥 · 对拍阶梯第 7 级：运动镜头序列（判据在 GATES.md 第 9 节）。每段 48 帧，核心对标准答案机（Cycles 5.2.3）每帧一张 1024 spp
// 的带噪图（seed00.exr），看降噪之后时间上闪不闪，再抽几帧看单帧对不对。
//   参考根目录：seq/<段>/f<帧>/{seed00.exr, seed01.exr, ref.json}。ref.json 记这一帧的设置（分辨率、spp、种子、像素滤镜、反弹、夹取、
//   滤光泽、是否开运动模糊与快门角）与它在源场景里是第几帧（source.frame，冻结的静止段每帧都是同一帧）。
//   场景包：<场景包目录>/<段>/pack.json。ext 的 blender.sourceFrames 列出每一行是源场景的第几帧，参考那一帧在哪一行照它找。开快门的段
//   前后各多导一帧，段首那一帧以帧为中心的快门窗口取得到镜头开始前的那段（核心直接出帧，不经出片链，出片链在镜头第一帧截窗口的那条
//   规矩碰不到这里）。
// 每一帧：
//   核心照 ref.json 的设置出 spp 个样本、带出层（color、depth、objectId、motion、降噪特征），种子照参考（ref.seeds[0]，seed00 用的那个），
//   开运动模糊的帧快门以帧为中心（Cycles 的默认位置），快门里取 --shutter-samples 个时刻。同一个常驻 core-render serve 出整段。
//   降噪：核心与参考的带噪颜色都喂给同一个 core-render denoise（编进的 OIDN，与 Cycles 同版本；处理器、accurate 预过滤），喂之前照
//   Cycles 渲染缓冲的行序上下翻过来、出来再翻回去，两边一样。
// 闪烁（每段一个读数）：相邻两帧 t、t + 1，核心的 motion（第 t 帧，像素每帧）把第 t 帧的像素 p 对到第 t + 1 帧的 p + m_t(p)，在那里双线性
//   取第 t + 1 帧降噪后的亮度（Rec.709）。掩码两边共用，全照核心的层：落在画面里、四个邻点的编号都等于第 t 帧这一点的编号、透明度
//   都 ≥ MASK.alpha、深度相对变化 ≤ MASK.depthJump。每个有效像素对记 ΔY 的绝对值 ÷ √2（时间标准差的估计），一段的中位数与 95 分位
//   核心对参考取比值，比值照 GATE 判。分位数用对数直方图求（每倍频 HIST_BINS 格，相对误差约 1%）。另把参考的收敛图（converged.exr）
//   同样降噪、同样对齐算一遍，记作对齐的地板（只记不判）：内容几乎没有噪声，剩下的是双线性取样与运动模糊形状逐帧变化带来的差，
//   两边都有这一份；两边的读数贴近地板时，比值主要由它定，看读数时要对着它看。
// 单帧：每段抽 PROBE 里那几帧，核心降噪前的颜色对参考 seed00 的 HDR-FLIP 平均 ≤ k × 地板（地板是参考 seed00 对 seed01，k 照阈值文件，
//   和第 3、5 级同一个门）。
// 负对照：有运动的段，核心一侧的 motion 换成 0 再算闪烁（掩码照 0 运动重算），参考一侧不变，这道门必须判不过。
// 确定性：--determinism 点名的段（段名或「段名:帧数」，帧数默认整段），另起一个 serve 进程把这些帧再渲一遍，逐帧比 color.f32 与 motion.f32
//   的 SHA-256。
// 段首窗口：开快门的段另渲一帧——场景包抄一份、第一行换成第二行（镜头开始前的状态冻成第一帧的），段首那一帧的颜色必须和原包的不同，
//   说明窗口用到了镜头开始前那一行；两行本来就一样（参考在镜次开头把时间夹住了）时记下来、不判。
//   node beiming/sources/core/chassis/level7.mjs --root <参考根目录> --packs <场景包目录> [--segments A,B,D] [--determinism D,A:8]
//       [--shutter-samples 64] [--launcher gpu-slot] [--keep] [--out 报告.json]
// 退出码：0 全部过；4 有一项不过；3 缺工具链、参考或场景包；2 用法错误。
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { CliError, defineCommand, isMain, runCli } from '../../../kernel/cli.mjs';
import { readExr } from '../../../verify/exr/exr.mjs';
import { floorGate } from '../../../verify/floorgate.mjs';
import { hdrFlip } from '../../../verify/hdrflip.mjs';
import { OUT, PRESETS, buildOidnRenderer, buildRenderer, missing } from './build.mjs';
import { MATCH } from './level3.mjs';
import { REF_FILTER } from './level5.mjs';

const WORK = path.join(OUT, 'level7');
/** GATES.md 第 9 节：核心对参考的闪烁中位数比、95 分位比的上限 */
export const GATE = { median: 1.2, p95: 1.5 };
/** 共用掩码：深度相对变化上限、透明度下限（GATES.md 第 9 节） */
export const MASK = { depthJump: 0.05, alpha: 0.99 };
/** 每段抽检单帧的帧号（段内第几帧） */
export const PROBE = [0, 24, 47];
export const HIST_BINS = 64;
const HIST_MIN = -48, HIST_MAX = 24;
const DEFAULT_STEPS = 64;
const SQRT2 = Math.SQRT2;

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const readF32 = (file) => { const b = fs.readFileSync(file); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const readU32 = (file) => { const b = fs.readFileSync(file); return new Uint32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const lum = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** 对数直方图：非负数，0 单独计；quantile(q) 在格内按对数线性插值 */
export class LogHist {
  constructor(bins = HIST_BINS) { this.bins = bins; this.counts = new Float64Array((HIST_MAX - HIST_MIN) * bins); this.zero = 0; this.n = 0; }
  add(v) {
    this.n++;
    if (!(v > 0)) { this.zero++; return; }
    const at = Math.floor((Math.log2(v) - HIST_MIN) * this.bins);
    this.counts[Math.min(Math.max(at, 0), this.counts.length - 1)]++;
  }
  quantile(q) {
    if (!this.n) return null;
    let want = q * this.n;
    if (want <= this.zero) return 0;
    want -= this.zero;
    for (let i = 0; i < this.counts.length; i++) {
      if (want <= this.counts[i]) return 2 ** (HIST_MIN + (i + want / this.counts[i]) / this.bins);
      want -= this.counts[i];
    }
    return 2 ** HIST_MAX;
  }
}

/**
 * 相邻两帧 t、t + 1 的有效像素对，把每一对的 ΔY 的绝对值 ÷ √2 记进每一边的直方图，返回有效像素对的个数。
 * a、b：第 t、t + 1 帧核心的 { alpha, id, depth, motion }（w × h，行从上到下，motion 每像素两个数：像素每帧，原点左上、y 向下）；
 * sides：[{ hist, ya, yb }]，ya、yb 是这一边第 t、t + 1 帧降噪后的亮度。zeroMotion 为真时把 motion 当成 0（负对照），掩码也照 0 运动算。
 */
export function pairResiduals(a, b, { w, h, zeroMotion = false, sides }) {
  let valid = 0;
  const al = MASK.alpha, jump = MASK.depthJump;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, id = a.id[i];
      if (!(a.alpha[i] >= al) || id === 0) continue;
      const u = zeroMotion ? x : x + a.motion[2 * i], v = zeroMotion ? y : y + a.motion[2 * i + 1];
      const x0 = Math.floor(u), y0 = Math.floor(v);
      if (!(x0 >= 0 && y0 >= 0 && x0 + 1 < w && y0 + 1 < h)) continue;
      const fx = u - x0, fy = v - y0, i00 = y0 * w + x0, i10 = i00 + 1, i01 = i00 + w, i11 = i01 + 1;
      if (b.id[i00] !== id || b.id[i10] !== id || b.id[i01] !== id || b.id[i11] !== id) continue;
      if (!(b.alpha[i00] >= al && b.alpha[i10] >= al && b.alpha[i01] >= al && b.alpha[i11] >= al)) continue;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      const bd = b.depth, d0 = a.depth[i];
      if (!(Math.abs(bd[i00] * w00 + bd[i10] * w10 + bd[i01] * w01 + bd[i11] * w11 - d0) <= jump * d0)) continue;
      valid++;
      for (const s of sides) {
        const yb = s.yb;
        s.hist.add(Math.abs(yb[i00] * w00 + yb[i10] * w10 + yb[i01] * w01 + yb[i11] * w11 - s.ya[i]) / SQRT2);
      }
    }
  }
  return valid;
}

/** 一段的闪烁读数与判定：core、ref 各是 LogHist */
export function flickerVerdict(core, ref, floor = null) {
  const c = { median: core.quantile(0.5), p95: core.quantile(0.95) }, r = { median: ref.quantile(0.5), p95: ref.quantile(0.95) };
  const ratio = (x, y) => (x === null || y === null ? null : y > 0 ? x / y : x > 0 ? Infinity : 1);
  const medianRatio = ratio(c.median, r.median), p95Ratio = ratio(c.p95, r.p95);
  return {
    core: c, ref: r, ...(floor ? { floor: { median: floor.quantile(0.5), p95: floor.quantile(0.95) } } : {}), pairs: core.n, medianRatio, p95Ratio,
    pass: medianRatio !== null && medianRatio <= GATE.median && p95Ratio <= GATE.p95,
  };
}

/** 上下翻：n 分量一像素 */
export function flipRows(src, w, h, n) {
  const out = new Float32Array(src.length), row = w * n;
  for (let y = 0; y < h; y++) out.set(src.subarray(y * row, (y + 1) * row), (h - 1 - y) * row);
  return out;
}

/** 参考根目录里一段的帧：[{ k, frame, dir, ref }]，按 k 排 */
export function segmentFrames(root, seg) {
  const dir = path.join(root, 'seq', seg);
  if (!fs.existsSync(dir)) throw missing(`参考根目录里没有 seq/${seg}`);
  const frames = fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, 'ref.json'))).map((d) => {
    const ref = JSON.parse(fs.readFileSync(path.join(dir, d, 'ref.json'), 'utf8'));
    return { k: ref.source?.k, frame: ref.source?.frame, dir: path.join(dir, d), ref };
  });
  if (frames.some((f) => !Number.isInteger(f.k) || !Number.isInteger(f.frame))) throw new Error(`seq/${seg} 里有 ref.json 缺 source.k 或 source.frame`);
  return frames.sort((a, b) => a.k - b.k);
}

/** 参考这一帧在场景包里是哪一行（ext.blender.sourceFrames） */
export function packRow(pack, frame) {
  const rows = pack.ext?.['blender.sourceFrames'];
  if (!Array.isArray(rows)) throw new Error(`场景包 ${pack.id} 没有 ext.blender.sourceFrames，对不上参考的帧号`);
  const at = rows.indexOf(frame);
  if (at < 0) throw new Error(`场景包 ${pack.id} 里没有源场景第 ${frame} 帧`);
  return at;
}

/** 核心这一帧的 serve 请求（不含 out、passes） */
export function renderRequest(f, packDir, packIndex, steps) {
  const r = f.ref, c = r.clamp ?? { direct: 0, indirect: 0 };
  if (r.pixelFilter && r.pixelFilter !== 'box') throw new Error(`参考的像素滤镜是 ${r.pixelFilter}，核心这里只照盒式出`);
  const [, filter, , width] = REF_FILTER;
  return {
    op: 'render-pack', pack: packDir, frame: packIndex, width: r.resolution[0], height: r.resolution[1], spp: r.samples, seed: r.seeds[0], denoise: false,
    pixelFilter: filter, filterWidth: Number(width), clampDirect: c.direct, clampIndirect: c.indirect, filterGlossy: r.filterGlossy ?? 0,
    override: { native: MATCH(r) },
    ...(r.motionBlur ? { shutterAngle: r.shutterAngleDeg, shutterSamples: steps, shutterPosition: 'center' } : {}),
  };
}

/** 常驻 core-render serve：send(请求) → 回应；close() */
export async function startServe(bin, launcher = null) {
  const cmd = launcher ? [launcher, bin] : [bin];
  const child = spawn(cmd[0], [...cmd.slice(1), 'serve', '--presets', PRESETS], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const hello = await lines.next();
  if (hello.done) throw new Error('core-render serve 没起来');
  let id = 1;
  return {
    async send(req) {
      child.stdin.write(`${JSON.stringify({ id: id++, ...req })}\n`);
      const line = await lines.next();
      if (line.done) throw new Error('core-render serve 中途退出');
      return JSON.parse(line.value);
    },
    async close() { child.stdin.end(); await new Promise((ok) => child.on('close', ok)); },
  };
}

/** 一张带噪的 RGB 加两层降噪特征喂给 core-render denoise（行序照 Cycles 翻过来），返回降噪后的亮度 */
export function denoiseY(bin, work, { w, h, rgb, albedo, normal }) {
  const f = (name, a) => { const p = path.join(work, `${name}.f32`); fs.writeFileSync(p, new Uint8Array(flipRows(a, w, h, 3).buffer)); return p; };
  const out = path.join(work, 'denoised.f32');
  const r = spawnSync(bin, ['denoise', '--width', String(w), '--height', String(h), '--color', f('color', rgb), '--albedo', f('albedo', albedo), '--normal', f('normal', normal),
    '-o', out, '--device', 'cpu', '--prefilter', 'accurate'], { encoding: 'utf8', maxBuffer: 1 << 24 });
  if (r.status !== 0) throw new Error(`core-render denoise 失败：${r.stderr.trim().split('\n').at(-1)}`);
  const d = flipRows(readF32(out), w, h, 3), y = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) y[i] = lum(d[3 * i], d[3 * i + 1], d[3 * i + 2]);
  return y;
}

const rgbOf = (rgba, n) => { const o = new Float32Array(3 * n); for (let i = 0; i < n; i++) { o[3 * i] = rgba[4 * i]; o[3 * i + 1] = rgba[4 * i + 1]; o[3 * i + 2] = rgba[4 * i + 2]; } return o; };
const exrRgb = (e, layer, comps = 'RGB') => { const n = e.width * e.height, o = new Float32Array(3 * n), ch = [...comps].map((c) => e.channels[`${layer}.${c}`]); if (ch.some((c) => !c)) throw new Error(`参考的 EXR 里没有 ${layer} 层`); for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) o[3 * i + k] = ch[k][i]; return o; };
const flipOf = (w, h, a, b) => hdrFlip({ width: w, height: h, data: a, channels: 3 }, { width: w, height: h, data: b, channels: 3 }).value;

/** 场景包抄一份、第一行换成第二行（三张逐帧表），返回新目录 */
export function frozenLead(packDir, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(packDir, dest, { recursive: true });
  const pack = JSON.parse(fs.readFileSync(path.join(dest, 'pack.json'), 'utf8'));
  let same = true;
  for (const t of ['instances', 'camera', 'lights']) {
    const spec = pack.frames[t], file = path.join(dest, spec.file), data = readF32(file), row = data.length / spec.shape[0];
    if (data.subarray(0, row).some((v, i) => v !== data[row + i])) same = false;
    data.copyWithin(0, row, 2 * row);
    fs.writeFileSync(file, new Uint8Array(data.buffer));
  }
  return { dir: dest, same };
}

/** 一段：渲、降噪、存闪烁要的层，单帧抽检；返回 { frames, flicker, negative, probes, hashes, lead } */
async function runSegment({ seg, root, packs, serve, oidnBin, steps, log }) {
  const frames = segmentFrames(root, seg), packDir = path.join(packs, seg);
  if (!fs.existsSync(path.join(packDir, 'pack.json'))) throw missing(`场景包目录里没有 ${seg}/pack.json`);
  const pack = JSON.parse(fs.readFileSync(path.join(packDir, 'pack.json'), 'utf8'));
  const work = path.join(WORK, seg);
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  const moving = frames.some((f) => f.ref.motionBlur);
  const hashes = [], probes = [], kept = [];
  for (const f of frames) {
    const req = renderRequest(f, packDir, packRow(pack, f.frame), steps), [w, h] = f.ref.resolution, n = w * h;
    const dir = path.join(work, `f${f.k}`), passes = path.join(dir, 'passes');
    fs.mkdirSync(dir, { recursive: true });
    const t0 = Date.now();
    const res = await serve.send({ ...req, out: path.join(dir, 'o.png'), passes });
    if (!res.ok) throw new Error(`${seg} 第 ${f.k} 帧 render-pack 失败：${JSON.stringify(res.error ?? res)}`);
    const color = fs.readFileSync(path.join(passes, 'color.f32')), motionBytes = fs.readFileSync(path.join(passes, 'motion.f32'));
    hashes.push({ k: f.k, color: sha(color), motion: sha(motionBytes) });
    const rgba = new Float32Array(color.buffer.slice(color.byteOffset, color.byteOffset + color.byteLength)), rgb = rgbOf(rgba, n);
    const coreY = denoiseY(oidnBin, dir, { w, h, rgb, albedo: readF32(path.join(passes, 'denoiseAlbedo.f32')), normal: readF32(path.join(passes, 'denoiseNormal.f32')) });
    const e0 = readExr(fs.readFileSync(path.join(f.dir, 'seed00.exr')));
    if (e0.width !== w || e0.height !== h) throw new Error(`${seg} 第 ${f.k} 帧参考是 ${e0.width}×${e0.height}，设置是 ${w}×${h}`);
    const refRgb = exrRgb(e0, 'color');
    const refY = denoiseY(oidnBin, dir, { w, h, rgb: refRgb, albedo: exrRgb(e0, 'denoiseAlbedo'), normal: exrRgb(e0, 'denoiseNormal', 'XYZ') });
    const ec = readExr(fs.readFileSync(path.join(f.dir, 'converged.exr')));
    const baseY = denoiseY(oidnBin, dir, { w, h, rgb: exrRgb(ec, 'color'), albedo: exrRgb(ec, 'denoiseAlbedo'), normal: exrRgb(ec, 'denoiseNormal', 'XYZ') });
    const alpha = new Float32Array(n);
    for (let i = 0; i < n; i++) alpha[i] = rgba[4 * i + 3];
    // 闪烁要的层存成小文件，出层目录当场删掉（一帧 1080p 的出层上百兆）
    const keep = { coreY, refY, baseY, alpha, id: readU32(path.join(passes, 'objectId.u32')), depth: readF32(path.join(passes, 'depth.f32')), motion: readF32(path.join(passes, 'motion.f32')) };
    for (const [k, a] of Object.entries(keep)) fs.writeFileSync(path.join(dir, `${k}.bin`), new Uint8Array(a.buffer));
    if (PROBE.includes(f.k)) {
      const e1 = readExr(fs.readFileSync(path.join(f.dir, 'seed01.exr')));
      const value = flipOf(w, h, refRgb, rgb), floor = flipOf(w, h, refRgb, exrRgb(e1, 'color'));
      let gate;
      try { gate = floorGate({ pack: { floor: { rerunBitExact: true, seedVsSeedPsnr: 0, seedVsSeedFlipMean: Math.min(floor, 1) } }, value: Math.min(value, 1) }); } catch (e) { gate = { status: 'fail', reason: e.message }; }
      probes.push({ k: f.k, value, floor, threshold: gate.threshold ?? null, pass: gate.status === 'pass' });
    }
    fs.rmSync(passes, { recursive: true, force: true });
    kept.push({ k: f.k, dir, w, h, shutter: res.stats?.shutter ?? null });
    log(`${seg} 第 ${f.k} 帧（源第 ${f.frame} 帧）${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
  }
  const load = (x) => {
    const g = (k, T) => { const b = fs.readFileSync(path.join(x.dir, `${k}.bin`)); return new T(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
    return { coreY: g('coreY', Float32Array), refY: g('refY', Float32Array), baseY: g('baseY', Float32Array), alpha: g('alpha', Float32Array), id: g('id', Uint32Array), depth: g('depth', Float32Array), motion: g('motion', Float32Array) };
  };
  const tally = (zeroMotion) => {
    const coreHist = new LogHist(), refHist = new LogHist(), baseHist = new LogHist();
    let a = load(kept[0]), valid = 0;
    for (let t = 0; t + 1 < kept.length; t++) {
      const b = load(kept[t + 1]), size = { w: kept[t].w, h: kept[t].h };
      const core = { hist: coreHist, ya: a.coreY, yb: b.coreY }, ref = { hist: refHist, ya: a.refY, yb: b.refY }, base = { hist: baseHist, ya: a.baseY, yb: b.baseY };
      if (zeroMotion) {
        // 负对照只换核心一侧：参考一侧照真值 motion 与它的掩码，核心一侧照 0 运动与 0 运动的掩码
        pairResiduals(a, b, { ...size, sides: [ref] });
        valid += pairResiduals(a, b, { ...size, zeroMotion: true, sides: [core] });
      } else {
        valid += pairResiduals(a, b, { ...size, sides: [core, ref, base] });
      }
      a = b;
    }
    return { ...flickerVerdict(coreHist, refHist, zeroMotion ? null : baseHist), validPixels: valid };
  };
  const flicker = tally(false);
  const negative = moving ? tally(true) : null;
  // 段首窗口：第一行冻成第二行之后段首那一帧必须变（两行本来一样时只记下）
  let lead = null;
  if (moving) {
    const f = frames[0], idx = packRow(pack, f.frame);
    // 场景包第一行没有前一行：以帧为中心的窗口在那里取不到，必须被拒（说明窗口确实要前一行）
    const before = await serve.send({ ...renderRequest(f, packDir, 0, steps), out: path.join(work, 'lead-0.png'), passes: path.join(work, 'lead-0') });
    const frozen = frozenLead(packDir, path.join(work, 'lead-pack'));
    const changed = await serve.send({ ...renderRequest(f, frozen.dir, idx, steps), out: path.join(work, 'lead.png'), passes: path.join(work, 'lead') });
    if (!changed.ok) throw new Error(`${seg} 段首冻结前一行的那一帧 render-pack 失败：${JSON.stringify(changed.error ?? changed)}`);
    const differs = sha(fs.readFileSync(path.join(work, 'lead', 'color.f32'))) !== hashes[0].color;
    lead = { packRow: idx, firstRowRejected: !before.ok && before.error?.code === 'usage.bad-argument', previousRowSame: frozen.same, differs, shutter: kept[0].shutter, pass: frozen.same || differs };
    fs.rmSync(path.join(work, 'lead'), { recursive: true, force: true });
    fs.rmSync(path.join(work, 'lead-0'), { recursive: true, force: true });
    fs.rmSync(frozen.dir, { recursive: true, force: true });
  }
  return { seg, frames: frames.length, moving, flicker, negative, probes, hashes, lead, work, requests: frames.map((f) => ({ f, idx: packRow(pack, f.frame) })), packDir };
}

/** 确定性：另起一个 serve 把点名的帧再渲一遍，逐帧比 color 与 motion 的 SHA-256 */
async function rerun({ segment, count, serve, steps }) {
  const rows = [];
  for (const { f, idx } of segment.requests.slice(0, count)) {
    const dir = path.join(WORK, `${segment.seg}-again`, `f${f.k}`);
    fs.rmSync(dir, { recursive: true, force: true });
    const res = await serve.send({ ...renderRequest(f, segment.packDir, idx, steps), out: path.join(dir, 'o.png'), passes: dir });
    if (!res.ok) throw new Error(`${segment.seg} 第 ${f.k} 帧复跑失败：${JSON.stringify(res.error ?? res)}`);
    const first = segment.hashes.find((h) => h.k === f.k), color = sha(fs.readFileSync(path.join(dir, 'color.f32'))), motion = sha(fs.readFileSync(path.join(dir, 'motion.f32')));
    rows.push({ k: f.k, color: color === first.color, motion: motion === first.motion });
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { seg: segment.seg, frames: rows.length, same: rows.filter((r) => r.color && r.motion).length, rows };
}

export function parseDeterminism(spec) {
  return (spec ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const [seg, n] = s.split(':');
    if (n !== undefined && !(Number.isInteger(Number(n)) && Number(n) > 0)) throw new CliError('usage.bad-argument', `--determinism 的帧数要是正整数：${s}`);
    return { seg, count: n === undefined ? null : Number(n) };
  });
}

export async function runLevel7({ root, packs, segments = ['A', 'B', 'D'], determinism = [], steps = DEFAULT_STEPS, launcher = null, keep = false, log = () => {} }) {
  if (!root || !fs.existsSync(root)) throw missing(`参考根目录 ${root ?? '（没给）'} 不在`);
  if (!packs || !fs.existsSync(packs)) throw missing(`场景包目录 ${packs ?? '（没给）'} 不在`);
  const renderBin = buildRenderer().bin, oidnBin = buildOidnRenderer().bin;
  const serve = await startServe(renderBin, launcher);
  const rows = [];
  try {
    for (const seg of segments) rows.push(await runSegment({ seg, root, packs, serve, oidnBin, steps, log }));
  } finally {
    await serve.close();
  }
  const twice = [];
  if (determinism.length) {
    const again = await startServe(renderBin, launcher);
    try {
      for (const d of determinism) {
        const segment = rows.find((r) => r.seg === d.seg);
        if (!segment) throw new CliError('usage.bad-argument', `--determinism 点名的段 ${d.seg} 不在 --segments 里`);
        twice.push(await rerun({ segment, count: d.count ?? segment.frames, serve: again, steps }));
      }
    } finally {
      await again.close();
    }
  }
  if (!keep) fs.rmSync(WORK, { recursive: true, force: true });
  const segOk = (r) => r.flicker.pass && r.probes.every((p) => p.pass) && (!r.negative || !r.negative.pass) && (!r.lead || r.lead.pass);
  const report = {
    format: 'core-level7/0.1', gate: GATE, mask: MASK, probe: PROBE, shutterSamples: steps,
    segments: rows.map(({ requests, packDir, work, hashes, ...r }) => ({ ...r, ok: segOk(r) })),
    determinism: twice.map((d) => ({ ...d, ok: d.same === d.frames })),
  };
  report.ok = report.segments.every((s) => s.ok) && report.determinism.every((d) => d.ok);
  return report;
}

export const command = defineCommand({
  name: 'chassis-level7',
  summary: '对拍阶梯第 7 级：运动镜头序列。三段各 48 帧，降噪后用核心真值 motion 对齐算闪烁、抽帧单帧判，motion 置零的负对照，同种子两遍逐位比',
  usage: ['node beiming/sources/core/chassis/level7.mjs --root <参考根目录> --packs <场景包目录> [--segments A,B,D] [--determinism D,A:8] [--shutter-samples 64] [--launcher gpu-slot] [--keep] [--out 报告.json]'],
  options: {
    root: { type: 'string', arg: '<目录>', describe: '参考根目录（seq/<段>/f<帧>/）；默认读 BEIMING_CORE_SEQ_ROOT' },
    packs: { type: 'string', arg: '<目录>', describe: '场景包目录（<段>/pack.json）' },
    segments: { type: 'string', arg: '<段,…>', describe: '判哪几段（默认 A,B,D）' },
    determinism: { type: 'string', arg: '<段[:帧数],…>', describe: '另起进程再渲一遍、逐帧比 SHA-256 的段' },
    'shutter-samples': { type: 'string', arg: '<n>', describe: `开快门的帧快门里取几个时刻（默认 ${DEFAULT_STEPS}）` },
    launcher: { type: 'string', arg: '<命令>', describe: '起 core-render serve 时套在前面的命令（例如显卡名额 gpu-slot）' },
    keep: { type: 'boolean', describe: '留下 out/chassis/level7/ 里的中间层' },
    out: { type: 'string', arg: '<文件>', describe: '报告写到哪里（默认 out/chassis/level7-report.json）' },
  },
  exitCodes: { 0: '全部过', 2: '用法错误', 3: '缺工具链、参考或场景包', 4: '有一项不过' },
  async run(ctx) {
    const steps = Number(ctx.opts['shutter-samples'] ?? DEFAULT_STEPS);
    if (!(Number.isInteger(steps) && steps > 0)) throw new CliError('usage.bad-argument', `--shutter-samples 要是正整数：${ctx.opts['shutter-samples']}`);
    let report;
    try {
      report = await runLevel7({
        root: ctx.opts.root ?? process.env.BEIMING_CORE_SEQ_ROOT, packs: ctx.opts.packs, segments: (ctx.opts.segments ?? 'A,B,D').split(',').map((s) => s.trim()).filter(Boolean),
        determinism: parseDeterminism(ctx.opts.determinism), steps, launcher: ctx.opts.launcher ?? null, keep: Boolean(ctx.opts.keep), log: (s) => ctx.log.info(s),
      });
    } catch (e) {
      if (e.missing) throw new CliError('env.chassis-toolchain', `缺：${e.missing}`, '参考序列与场景包由标准答案机一侧出，不在仓库里；要 cargo、编进 OIDN 的构建与能跑 wgpu 的显卡');
      throw e;
    }
    const file = path.resolve(ctx.opts.out ?? path.join(OUT, 'level7-report.json'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
    const x = (v) => (v === null || v === undefined ? '—' : v.toExponential(3));
    for (const s of report.segments) {
      const f = s.flicker;
      ctx.out(`${s.ok ? '✓' : '✗'} ${s.seg}（${s.frames} 帧，有效像素对 ${f.validPixels}）闪烁中位数 ${x(f.core.median)}/${x(f.ref.median)} = ${f.medianRatio?.toFixed(3)}（≤ ${GATE.median}）  95 分位 ${x(f.core.p95)}/${x(f.ref.p95)} = ${f.p95Ratio?.toFixed(3)}（≤ ${GATE.p95}）  对齐地板 ${x(f.floor?.median)}/${x(f.floor?.p95)}（只记）`);
      for (const p of s.probes) ctx.out(`    ${p.pass ? '✓' : '✗'} 单帧第 ${p.k} 帧 HDR-FLIP ${x(p.value)}，门 ${x(p.threshold)}（地板 ${x(p.floor)}）`);
      if (s.negative) ctx.out(`    ${s.negative.pass ? '✗ 负对照判过了' : '✓ 负对照判不过'}：motion 置零后中位数比 ${s.negative.medianRatio?.toFixed(3)}、95 分位比 ${s.negative.p95Ratio?.toFixed(3)}`);
      if (s.lead) ctx.out(`    ${s.lead.pass ? '✓' : '✗'} 段首窗口：前一行${s.lead.previousRowSame ? '与段首同一状态（镜次从这一帧开始，只记）' : `换掉后段首那一帧${s.lead.differs ? '变了' : '没变'}`}；场景包第一行开快门${s.lead.firstRowRejected ? '被拒（窗口要前一行）' : '没被拒'}`);
    }
    for (const d of report.determinism) ctx.out(`${d.ok ? '✓' : '✗'} 确定性 ${d.seg}：${d.same}/${d.frames} 帧 color 与 motion 两遍逐位相同`);
    ctx.out(`报告：${file}`);
    return { data: report, outputs: [{ path: file, kind: 'report' }], ...(!report.ok && { error: { code: 'contract.chassis-level7', message: '第 7 级有不过的项', hint: `明细见 ${file}` } }) };
  },
});

if (isMain(import.meta.url)) await runCli(command);
