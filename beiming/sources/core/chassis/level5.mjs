#!/usr/bin/env node
// 北冥 · 对拍阶梯第 5 级：棚拍静帧逐通道。核心对标准答案机（Blender 5.2.3 Cycles，处理器，不降噪）的参考包，
// 同一个（场景包, 帧）物理参考与生产参考两套都比，两套都过才算这一帧过（GATES.md 第 4 节）。阈值只从 beiming/verify/floor-gate.json
// 的 level5 一段与 k 读。
//   取值点：参考包根目录的结果表 refs-results.jsonl（每行 pack、frame、profile、address；同一包同一帧同一套有多行时取最后一行），
//   按（场景包, 帧）一组；一组缺物理或生产参考、参考包清单不在，记进报告的 missing，有漏的不算过。
//   每一套核心照参考包清单的设置出 16 个种子（render-pack --passes --light-paths）：反弹照 level3 的 MATCH，夹取、滤光泽照清单的
//   clamp、filterGlossy，像素滤镜盒式宽 1（REF_FILTER）。参考包清单 channels 里的 color、光路通道、分灯组逐个判：
//     energy   核心 16 个种子整帧和的均值对参考包收敛图的整帧和，要在 level5.energy 以内。收敛图这一层整帧和为 0 时，核心 16 个种子
//              也要逐位全 0
//     floor    核心种子 0 对参考包 seed00 的整帧 HDR-FLIP 平均值 ≤ k × 地板。color 的地板读清单的 floor.seedVsSeedFlipMean，别的层
//              拿参考包 seed00 对 seed01 现算；参考包这一层全黑时核心也要全黑。
//              子层（光路通道、分灯组）的 HDR-FLIP 用 color 层（参考包 seed00）的曝光区间，核心对参考、参考对参考两边都是；
//              color 层照旧用它自己的。这一层自己的曝光区间下的两个读数照算，记在报告的 floor.ownExposure 里，只记不判。
//              这一条是看到读数之后改的（原先每一层各用自己的曝光区间）。改的原因与依据：HDR-FLIP 的曝光终点是「参考图的中位
//              亮度映射到 0.85」那一档；子层大半像素是 0（背景、照不到的面），中位亮度是 0，被抬到单精度机器精度，终点退化到
//              +24 档（color 层是 +5 档上下）。增益 2^24 之下 1e-7 的值就饱和，比的是暗部像素是不是恰好为 0。核心每个着色点每盏
//              灯各采一次，Cycles 按灯光树挑一盏：两边期望相同，暗部一个是密集的微小值、一个是稀疏的亮点，这个差在画面看得见的
//              任何曝光下都看不出来。门限（k、能量比、分位）一个都没有动；该判法变更（PR #356）与下述负对照倍率调整一并追溯登记在 beiming/verify/signoffs.json
//     welch    只记不判（level5.recordOnly）：核心 16 个种子对参考包 16 个种子
//   另判 color 的亮度（Rec.709）第 level5.percentiles 分位：核心 16 个种子的均值图对参考包收敛图，相对差 ≤ level5.percentileRel。
//   参考的那一分位是 0 时（世界对相机不可见，背景全黑，低分位落在背景上）相对差没有意义：核心也是 0 算一致，否则判不过。
//   每一套记核心 16 次渲染的墙钟秒数（含起进程、读场景包、建树），给对拍闸的轮次表。
//   负对照两条，各出 4 个种子（场景包里有张角不小于 1° 的平行光时另加第三条，见下）：
//     生产参考那一套改用物理参考的设置（不夹取、不滤光泽），能量比或 HDR-FLIP 至少一个通道判不过；
//     场景包抄一份、每盏灯的功率乘 LIGHT_NEGATIVE，每一个分灯组层都必须从过变成不过：同一批种子（正式那一轮生产参考的前
//     4 个）没乘之前要过（能量比在门内、HDR-FLIP 过），乘了之后判不过。没乘之前就不过的层不算判出。参考和核心这一层没乘、
//     乘了都全黑的（这盏灯照不到这一帧，乘了还是全黑）不计入；计入的层一层都没有时不算判出。
//     场景包里有张角（lights[].angle）不小于 1° 的平行光时：场景包抄一份、每盏平行光的张角置 0（影子的边变硬），同一批种子没改之前
//     过的层里至少一层要变成不过。张角只动直射光的逐像素分布、不动总量，靠 HDR-FLIP 那一条判出。
//   自适应采样（--compare-adaptive）：同一（场景包, 帧）每一套另开自适应采样（render-pack --adaptive-threshold ADAPTIVE.threshold，
//   最少样本数取参考包采样数的四分之三，见 ADAPTIVE）再出 16 个种子判一遍。开了的那一轮判这几项：每一层的能量比、color 的 HDR-FLIP
//   对地板、亮度分位；子层（光路通道、分灯组）的 HDR-FLIP 照算、写进报告，这一层的 floor.recordOnly 为真，只记不判；不算 Welch。
//   为什么子层只记不判见 ADAPTIVE。开与不开的判定只在这几项上比，要完全一致；不开的那一轮照旧是正式的第 5 级，全判，自己要过。
//   另有一条负对照：生产参考那一套用过松的阈值（ADAPTIVE.negative）出 4 个种子，判法同开了的那一轮，被判的几项里至少一项要从过变成
//   不过。逐项比同一批种子（正式那一轮的前 4 个）：不开时这一项过、负对照不过才算；能量比取这 4 个种子逐种子能量比的均值（参考全黑的层：正式
//   那一轮全黑就算过），HDR-FLIP 两边都是种子 0，亮度分位读正式那一轮另记的前 4 个种子均值图的分位（firstSeedsPercentiles）；不开时就不过的项不算（--no-negative 时
//   与别的负对照一起不跑）。
//   各套记每个像素实际采了的样本数的均值（render-pack 统计的 adaptive.samplesMean，种子间取平均）与墙钟秒数。
//   node beiming/sources/core/chassis/level5.mjs --root <参考包根目录> [--only <场景包名>] [--no-negative] [--compare-adaptive] [--out 报告.json]
//   不给 --root 时读 BEIMING_CORE_LADDER_ROOT。结果表里两套都没有的帧这里看不见：帧全不全由出参考包的任务表管；参考包清单缺
//   color、八个光路通道之一或场景包里某盏灯的分灯组，记漏判。报告记下 only 与 negative，局部诊断与完整对拍分得开。核心的出层与参考包抽出的层存在 out/chassis/level5/ 下，读完一套就删核心那一份。
// 退出码：0 全部过；4 有一项不过或有漏判；3 缺工具链或参考包；2 用法错误。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { CliError, defineCommand, isMain, runCli } from '../../../kernel/cli.mjs';
import { readExr } from '../../../verify/exr/exr.mjs';
import { floorGate, welchGate, THRESHOLDS } from '../../../verify/floorgate.mjs';
import { luma, meanImage } from '../../../verify/gauges.mjs';
import { hdrFlip, hdrFlipExposure } from '../../../verify/hdrflip.mjs';
import { LIGHT_PATHS } from '../caps.mjs';
import { OUT, PRESETS, buildRenderer, missing } from './build.mjs';
import { MATCH, SEEDS } from './level3.mjs';
import { energyRatio } from './level4.mjs';

const WORK = path.join(OUT, 'level5');
export const LIMITS = THRESHOLDS.level5;
export const PROFILES = ['physical', 'production'];
/** 出题时的像素滤镜：盒式、宽 1。清单只记盒式不记宽度；Blender 把盒式的宽一律当 1 交给 Cycles（实测：盒式宽 0.01、1、1.5 渲出来逐位相同），
 *  出题脚本里留下的宽 0.01 不起作用。核心照宽 1 给，与不给像素滤波参数逐位相同 */
export const REF_FILTER = ['--pixel-filter', 'box', '--filter-width', '1'];
export const NEGATIVE_SEEDS = SEEDS.slice(0, 4);
/** 分灯组的负对照：每盏灯的功率乘这个数（原 1.05 贴着能量比上限 1.05，4 种子随机抖动易擦边误报负对照失效；升至 1.10，floor-gate.json 中 level5.energy [0.95, 1.05] 门限不动） */
export const LIGHT_NEGATIVE = 1.1;
/** 自适应采样的对照（--compare-adaptive）：噪声阈值取 Cycles 界面的缺省 0.01，最少样本数取参考包采样数的 minShare（四分之三）。最少样本数
 *  不能照 Cycles 自动取（阈值 0.01 时 64）：第 5 级拿种子 0 对参考包 seed00 的 HDR-FLIP 比参考包两个种子之间的地板，门是 k = 1.25 倍，地板是
 *  满采样（1024）的参考定的。RTX 5090、种子 0、塑料件生产参考的 color：最少样本数自动（平均 82 个样本）是地板的 2.01 倍，最少取一半（平均 529
 *  个）1.115 倍，头部 1.227 倍，离门太近，取四分之三。
 *  【实测】苹果 M5 Pro、16 个种子、最少 768 个（平均 784 到 787 个样本），种子 0 的 HDR-FLIP 是地板的几倍（物理 / 生产参考，不开 → 开）：塑料件
 *  color 0.967 / 0.968 → 1.031 / 1.036，在门内；子层里有三层超门：直接漫反射 1.134 → 1.437、直接光泽 1.099 → 1.362、环境 1.018 → 1.412 / 1.423，
 *  其余子层在门内；开了的那一轮各层能量比 0.9975 到 1.0094，亮度分位都过。同一张（物理参考、种子 0）不开自适应、固定 784 个样本：color 1.032、
 *  直接漫反射 1.437、直接光泽 1.362、环境 1.412，四项与开了的最大相差约 0.0011 倍地板；固定 512 个：1.093、1.526、1.467、1.901。开自适应在这个场景里平均采样数
 *  接近固定 784 个，读数也几乎相同，差在样本预算，不在实现。Cycles 的停采判据只读合成的 color 一层和它的半份缓冲（这里照搬），光路通道与分灯组的噪声不受阈值约束；
 *  子层的地板却是满采样的，Cycles 自己开了自适应也过不了。所以开了的那一轮子层的 HDR-FLIP 只记不判（见文件头）。头部的旧场景包（有自相交面）
 *  不开就不过：color 1.30 / 1.34，开了 1.34 / 1.38。
 *  负对照用过松的阈值 0.5、最少 16 个样本（第一次检查在第 32 个样本之后，几乎全部像素在那里停采），4 个种子：各层能量比 0.9965 到 1.0179，都在
 *  门内；塑料件 color 2.78 倍，判得出；头部 color 2.58 倍，但不开时就不过、不算数，那一次没记亮度分位（前 4 个种子的与负对照的），
 *  判没判出定不了 */
export const ADAPTIVE = { threshold: 0.01, minShare: 0.75, negative: { threshold: 0.5, minSamples: 16 } };
/** 开自适应采样的出图参数（接在 coreArgs 后面） */
export const adaptiveArgs = ({ threshold, minSamples = 0 }) => ['--adaptive-threshold', String(threshold), ...(minSamples ? ['--adaptive-min-samples', String(minSamples)] : [])];
const flipPass = (floor) => floor.status === 'pass' || floor.status === 'black';
/** 开了自适应的那一轮判的几项上的判定（见文件头）：每一层的能量比、color 的 HDR-FLIP、亮度各分位。--compare-adaptive 拿开与不开的这一份比 */
export const verdicts = (p) => ({
  energy: p.channels.map((c) => [c.name, c.energyOk]),
  flip: p.channels.filter((c) => c.name === 'color').map((c) => [c.name, flipPass(c.floor)]),
  percentiles: p.percentiles.map((q) => [q.p, q.pass]),
});
/** 开与不开自适应采样的判定比：上面这几项完全一致；不开的那一轮（正式的第 5 级）全判要过，开的那一轮这几项都要过 */
export function compareAdaptive(off, on) {
  const a = verdicts(off), b = verdicts(on), same = JSON.stringify(a) === JSON.stringify(b);
  const onOk = Object.values(b).every((items) => items.every(([, ok]) => ok));
  return { same, ok: same && off.ok && onOk, off: { ok: off.ok, ...a }, on: { ok: onOk, ...b } };
}

/** 每一套参考包都必须有的层：color 与八个光路通道（另要至少一个分灯组）；缺了记漏判，不由参考包自己说判哪几层 */
export const REQUIRED = ['color', ...LIGHT_PATHS];

const frame = (w, h, data) => ({ width: w, height: h, data, channels: 3 });
const readF32 = (file) => { const b = fs.readFileSync(file); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const allZero = (a) => a.every((x) => x === 0);
const sum = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; };

/** 参考包根目录里第 5 级的取值点：{ points: [{ pack, frame, refs: { physical, production } }], missing: [{ pack, frame, profile, reason }] } */
export function level5Points(root, only = null) {
  const file = path.join(root, 'refs-results.jsonl');
  if (!fs.existsSync(file)) throw missing(`参考包根目录 ${root} 里没有 refs-results.jsonl`);
  const by = new Map();
  for (const line of fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim())) {
    const r = JSON.parse(line), key = `${r.pack}#${r.frame}`;
    if (only && r.pack !== only) continue;
    if (!by.has(key)) by.set(key, { pack: r.pack, frame: r.frame, refs: {} });
    by.get(key).refs[r.profile] = r.address;
  }
  const lost = [];
  for (const g of by.values()) {
    for (const p of PROFILES) {
      const manifest = g.refs[p] && path.join(root, 'refs', g.refs[p], 'ref.json');
      if (!g.refs[p]) lost.push({ pack: g.pack, frame: g.frame, profile: p, reason: `结果表里没有${p === 'physical' ? '物理' : '生产'}参考` });
      else if (!fs.existsSync(manifest)) lost.push({ pack: g.pack, frame: g.frame, profile: p, reason: `参考包清单 refs/${g.refs[p]}/ref.json 不在` });
      else {
        const channels = JSON.parse(fs.readFileSync(manifest, 'utf8')).channels ?? [];
        const absent = [...new Set([...REQUIRED, ...lightGroups(root, g.pack), ...worldLightGroup(root, g.pack)])].filter((c) => !channels.includes(c));
        if (!channels.some((c) => c.startsWith('lightgroup:'))) absent.push('分灯组');
        if (absent.length) lost.push({ pack: g.pack, frame: g.frame, profile: p, reason: `参考包 refs/${g.refs[p]} 缺层：${absent.join('、')}` });
      }
    }
  }
  if (!by.size) lost.push({ pack: null, frame: null, profile: null, reason: '结果表里一行都没有' });
  return { points: [...by.values()], missing: lost };
}

/** 场景包里每盏灯的分灯组层名（灯的 group，没有就用灯名）；场景包不在时返回空，由读场景包那一步报错 */
export function lightGroups(root, pack) {
  const file = path.join(root, 'scene-packs', pack, 'pack.json');
  if (!fs.existsSync(file)) return [];
  return [...new Set((JSON.parse(fs.readFileSync(file, 'utf8')).lights ?? []).map((l) => `lightgroup:${l.group ?? l.name}`))];
}

/** 场景包写了 world.group 时世界的分灯组层名（核心直接出这一层，参考包也得有才判得了）；没写、或场景包不在时返回空 */
export function worldLightGroup(root, pack) {
  const file = path.join(root, 'scene-packs', pack, 'pack.json');
  const group = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).world?.group : undefined;
  return group ? [`lightgroup:${group}`] : [];
}

/** 参考包清单里要判的层：color、光路通道、分灯组（清单 channels 的次序） */
export const judgedChannels = (ref) => ref.channels.filter((c) => c === 'color' || LIGHT_PATHS.includes(c) || c.startsWith('lightgroup:'));

/** 核心照清单的设置出图的参数（接在 render-pack 后面） */
export function coreArgs(ref) {
  const c = ref.clamp ?? { direct: 0, indirect: 0 };
  return ['--clamp-direct', String(c.direct), '--clamp-indirect', String(c.indirect), '--filter-glossy', String(ref.filterGlossy ?? 0), ...REF_FILTER, '--light-paths'];
}

/** 参考包的层抽成 RGB 浮点文件存进 cache（每个 EXR 只解一次）：返回 (EXR 文件名, 层名) → Float32Array */
export function refLayers(root, address, names, cache) {
  const dir = path.join(root, 'refs', address), ref = JSON.parse(fs.readFileSync(path.join(dir, 'ref.json'), 'utf8'));
  const files = ref.files.filter((f) => /^seed\d+\.exr$/.test(f) || f === 'converged.exr');
  let size = null;
  for (const f of files) {
    const out = path.join(cache, address, f), done = path.join(out, '.done');
    if (!fs.existsSync(done)) {
      const e = readExr(fs.readFileSync(path.join(dir, f))), n = e.width * e.height;
      fs.mkdirSync(out, { recursive: true });
      for (const name of names) {
        if (!e.channels[`${name}.R`]) throw new Error(`参考包 ${address} 的 ${f} 里没有 ${name} 这一层`);
        const rgb = new Float32Array(3 * n);
        for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) rgb[3 * i + k] = e.channels[`${name}.${'RGB'[k]}`][i];
        fs.writeFileSync(path.join(out, `${name.replace(':', '-')}.f32`), new Uint8Array(rgb.buffer));
      }
      fs.writeFileSync(done, JSON.stringify([e.width, e.height]));
    }
    size ??= JSON.parse(fs.readFileSync(done, 'utf8'));
  }
  return { ref, size, seeds: files.filter((f) => f !== 'converged.exr'), load: (f, name) => readF32(path.join(cache, address, f, `${name.replace(':', '-')}.f32`)) };
}

/** 核心出一个种子，出层留在 dir 下；返回 { dir, adapter, seconds } */
export function renderSeed(bin, packDir, { frame: k, size: [w, h], spp, seed, override, args, dir }) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const stats = path.join(dir, 's.json'), t0 = process.hrtime.bigint();
  const r = spawnSync(bin, ['render-pack', packDir, '-o', path.join(dir, 'o.png'), '--passes', path.join(dir, 'passes'), '--stats', stats, '--frame', String(k), '--spp', String(spp),
    '--width', String(w), '--height', String(h), '--no-denoise', '--presets', PRESETS, '--override', JSON.stringify({ native: override }), ...args],
  { encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, THREERT_SEED: String(seed) } });
  const seconds = Number(process.hrtime.bigint() - t0) / 1e9;
  if (r.status !== 0) throw Object.assign(new Error(`render-pack ${path.basename(packDir)} 种子 ${seed} 失败：${r.stderr.trim().split('\n').at(-1)}`), /adapter|GPU|显卡/i.test(r.stderr) ? { missing: 'GPU' } : {});
  const s = JSON.parse(fs.readFileSync(stats, 'utf8'));
  // 16 个种子的出层都要留到逐层判完，一张 1080p 约 560 MB：不判的层（降噪特征、辅助层、表面颜色）当场删掉
  for (const f of fs.readdirSync(path.join(dir, 'passes'))) if (/^(denoise|depth|motion|normal|objectId)|Color\.f32$/.test(f)) fs.rmSync(path.join(dir, 'passes', f));
  return { dir, adapter: s.adapter ?? s.gpu ?? null, seconds, samplesMean: s.adaptive?.samplesMean ?? null };
}

/** 判定场景包是否满足「分层严格互斥」条件，允许用 color - Σ(lampGroups) 精确派生 lightgroup:world：
 *  必须同时满足：① 全部灯对相机不可见（visibleToCamera 为假，否则会同时写入 emission 与分灯组）；
 *  ② 没有任何自发光材质（emission 闭包、emissionStrength>0、节点图输出/包含 emission、或自发光体积）；
 *  ③ 世界体积无自发光。不满足时返回 { ok: false, reason }，拒绝残差派生以免双扣或误归因。 */
export function canDeriveWorldLightgroup(pack) {
  if (!pack || !Array.isArray(pack.lights) || !Array.isArray(pack.materials)) {
    return { ok: false, reason: '缺少有效的场景包清单（lights / materials），无法证明分层互斥' };
  }
  for (const l of pack.lights) {
    if (l.visibleToCamera) {
      return { ok: false, reason: `灯 ${l.name} 对相机可见（visibleToCamera=true），会同时计入 emission 与分灯组，分层不互斥` };
    }
  }
  for (const m of pack.materials) {
    if (m.closure === 'emission') {
      return { ok: false, reason: `材质 ${m.name} 使用 emission 闭包，自发光会混入 color 而不在分灯组中` };
    }
    if ((m.params?.emissionStrength ?? 0) > 0) {
      return { ok: false, reason: `材质 ${m.name} 含非零 emissionStrength（${m.params.emissionStrength}），自发光会混入 color` };
    }
    if (m.graph?.outputs && Object.hasOwn(m.graph.outputs, 'emissionStrength')) {
      return { ok: false, reason: `材质 ${m.name} 的节点图驱动 emissionStrength，自发光会混入 color` };
    }
    if (m.closure === 'graph' && (m.graph?.nodes ?? []).some((nd) => (
      nd.kind === 'emission'
      || (nd.emissionStrength ?? 0) > 0
      || (nd.kind === 'principled' && ((nd.params?.emissionStrength ?? 0) > 0 || Object.hasOwn(nd.inputs ?? {}, 'emissionStrength')))
    ))) {
      return { ok: false, reason: `材质 ${m.name} 的闭包节点图含自发光节点，自发光会混入 color` };
    }
    if ((m.volume?.emissionStrength ?? 0) > 0) {
      return { ok: false, reason: `材质 ${m.name} 的体积含非零 emissionStrength，自发光会混入 color` };
    }
  }
  if ((pack.world?.volume?.emissionStrength ?? 0) > 0) {
    return { ok: false, reason: '世界体积含非零 emissionStrength，自发光会混入 color' };
  }
  return { ok: true };
}

/** 在已证明分层互斥的前提下，按 color - Σ(灯组分层) 派生 lightgroup:world，按各通道的灯组能量消除浮点舍入误差。 */
export function deriveWorldLightgroup({ color, lampLayers, emission = null, pack }) {
  const verdict = canDeriveWorldLightgroup(pack);
  if (!verdict.ok) throw new Error(`lightgroup:world 无法由残差安全派生：${verdict.reason}`);
  if (emission && !allZero(emission)) {
    throw new Error('lightgroup:world 无法由残差安全派生：passes/emission.f32 含非零自发光，无法证明与分灯组互斥');
  }
  const required = [...new Set(pack.lights.map((l) => `lightgroup:${l.group ?? l.name}`))];
  const layers = required.map((lg) => {
    const g = lampLayers instanceof Map ? lampLayers.get(lg) : lampLayers?.[lg];
    if (!g) throw new Error(`lightgroup:world 残差派生缺少分灯组层 ${lg}`);
    if (g.length !== color.length) throw new Error(`${lg} 长度 ${g.length} 与 color（${color.length}）不符`);
    return g;
  });
  const world = new Float32Array(color.length);
  for (let i = 0; i < world.length; i++) {
    let residual = color[i], sumAbs = 0;
    for (const layer of layers) {
      residual -= layer[i];
      sumAbs += Math.abs(layer[i]);
    }
    const tol = sumAbs > 0 ? Math.max(1e-6, 4e-6 * sumAbs) : 0;
    if (!Number.isFinite(residual) || residual < -tol) throw new Error(`lightgroup:world 分量 ${i} 的残差 ${residual} 无效（舍入容差 ${tol}）`);
    world[i] = Math.abs(residual) <= tol ? 0 : residual;
  }
  return world;
}

/** 核心一个种子的一层（RGB 浮点）；color 在出层里是 RGBA。核心出了这一层就直接读：场景包写了 world.group 时世界的分灯组也是核心直接出的，
 *  不派生。当参考包要求 lightgroup:world 而核心未单独落盘时（没写 world.group 的旧包），
 *  仅在场景包已证明分层严格互斥（无可见灯、无自发光材质/体积、且 emission.f32 全零）时由 color - Σ(灯组分层) 精确派生，否则显式报错。 */
export function coreLayer(dir, name, n, worldCtx = null) {
  if (name === 'color') {
    const rgba = readF32(path.join(dir, 'passes', 'color.f32')), rgb = new Float32Array(3 * n);
    if (rgba.length !== 4 * n) throw new Error(`color 层的大小不对：${rgba.length} 个数，要 ${4 * n}`);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) rgb[3 * i + k] = rgba[4 * i + k];
    return rgb;
  }
  const file = path.join(dir, 'passes', `${name.replace(':', '-')}.f32`);
  if (!fs.existsSync(file)) {
    if (name === 'lightgroup:world') {
      if (!worldCtx?.pack) {
        throw new Error('核心没有出 lightgroup:world 这一层，且缺少场景包清单（pack）无法证明分层互斥');
      }
      const color = coreLayer(dir, 'color', n);
      const emFile = path.join(dir, 'passes', 'emission.f32');
      const emission = fs.existsSync(emFile) ? readF32(emFile) : null;
      const required = [...new Set((worldCtx.pack.lights ?? []).map((l) => `lightgroup:${l.group ?? l.name}`))];
      const lampLayers = Object.fromEntries(required.map((lg) => [lg, coreLayer(dir, lg, n)]));
      return deriveWorldLightgroup({ color, lampLayers, emission, pack: worldCtx.pack });
    }
    throw new Error(`核心没有出 ${name} 这一层`);
  }
  return readF32(file);
}

/** 负对照用：场景包抄一份到 out，清单交给 edit(pack, name) 改（它返回 false：这条负对照对这个包不适用，不抄，返回 null）。场景包目录是
 *  软链接时抄的是它指向的实际目录；副本里的清单先删再写成新的普通文件（原包里的清单若本身是软链接，副本里的那个也是，直接写会写回原包） */
function editedPack(packDir, out, what, edit) {
  const src = fs.realpathSync(packDir), name = path.basename(packDir);
  const pack = JSON.parse(fs.readFileSync(path.join(src, 'pack.json'), 'utf8'));
  if (edit(pack, name) === false) return null;
  // 删旧副本之前先看清它在哪：副本的位置和原包是同一处、或一个在另一个里面，删了就是删原包
  const parent = path.dirname(path.resolve(out));
  fs.mkdirSync(parent, { recursive: true });
  const dst = fs.existsSync(out) ? fs.realpathSync(out) : path.join(fs.realpathSync(parent), path.basename(out));
  const within = (a, b) => a === b || a.startsWith(b + path.sep);
  if (within(dst, src) || within(src, dst)) throw new Error(`${name} 的副本位置（${out}）和原包重叠：${what}不动原包`);
  fs.rmSync(out, { recursive: true, force: true });
  fs.cpSync(src, out, { recursive: true, dereference: true });
  const file = path.join(out, 'pack.json');
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, `${JSON.stringify(pack, null, 1)}\n`);
  return out;
}

/** 分灯组的负对照用：场景包抄一份到 out，每盏灯的功率乘 factor（平行光乘的是辐照度 irradiance）。没有灯的包返回 null */
export function scaledLightsPack(packDir, factor, out) {
  return editedPack(packDir, out, '分灯组的负对照', (pack, name) => {
    if (Array.isArray(pack.lights) && pack.lights.length === 0) return false;
    const key = (l) => (l.type === 'sun' ? 'irradiance' : 'watts');
    // shortcut: 只认功率写在清单里的灯（lights[].watts，平行光是 lights[].irradiance）；功率逐帧给的场景包进第 5 级时再补
    if (!pack.lights?.length || pack.lights.some((l) => typeof l[key(l)] !== 'number')) throw new Error(`${name} 的灯不全是清单里写 watts（平行光写 irradiance）的：分灯组的负对照改不了它的功率`);
    // 灯表带 watts 列时渲染读的是表里的（场景包契约 5.5），改清单不起作用
    if (pack.frames?.lights?.fields?.includes('watts')) throw new Error(`${name} 的灯功率逐帧给（frames.lights 带 watts 列），渲染读的是表、不是清单：分灯组的负对照改不了它的功率`);
    for (const l of pack.lights) l[key(l)] *= factor;
    return true;
  });
}

/** 平行光张角的负对照管的张角下限（弧度，1°）：比它窄的平行光，张角置 0 之后影子边缘的差在第 5 级的分辨率下不一定判得出，不强求 */
export const SUN_ANGLE_NEGATIVE_MIN = Math.PI / 180;
/** 平行光张角的负对照用：场景包抄一份到 out，每盏平行光的张角 angle 置 0（影子的边变硬）。包里没有张角不小于
 *  SUN_ANGLE_NEGATIVE_MIN 的平行光时不适用，返回 null */
export function zeroSunAnglePack(packDir, out) {
  return editedPack(packDir, out, '平行光张角的负对照', (pack) => {
    const suns = (pack.lights ?? []).filter((l) => l.type === 'sun');
    if (!suns.some((l) => l.angle >= SUN_ANGLE_NEGATIVE_MIN)) return false;
    for (const l of suns) l.angle = 0;
    return true;
  });
}

/** 分灯组负对照的一层算不算判出：before 是正式那一轮（没乘）这一层的判定，after 是乘了之后的。同一批种子（前 count 个；HDR-FLIP 两边都用
 *  种子 0）没乘之前要过，乘了之后判不过。没乘之前就不过的层分不出是不是灯变了，不算 */
export function lightNegativeCaught(before, after, count = NEGATIVE_SEEDS.length) {
  const energy = firstSeedsEnergy(before, count);
  const ok = energy !== null && energy >= LIMITS.energy[0] && energy <= LIMITS.energy[1] && before.floor.status === 'pass';
  return { before: { energy, floor: before?.floor.status ?? null, ok }, caught: ok && !after.ok };
}
/** 这一层没乘、乘了都全黑（参考和核心都是）：这盏灯照不到这一帧，功率乘多少都还是全黑 */
const lampDark = (c) => c.before?.floor === 'black' && c.floor === 'black';
/** 分灯组负对照整条算不算判出：channels 是逐层的判定（brief 加 before、caught）。全黑的层不计入，其余每一层都要判出；
 *  计入的层一层都没有，不算判出 */
export function lightNegativeCaughtAll(channels) {
  const counted = channels.filter((c) => !lampDark(c));
  return counted.length > 0 && counted.every((c) => c.caught);
}
/** 正式那一轮这一层前 count 个种子的能量比（逐种子能量比的均值）；收敛图这一层整帧和为 0、没有逐种子能量比时为 null */
const firstSeedsEnergy = (c, count) => { const part = c?.energySeeds?.slice(0, count) ?? []; return part.length === count ? part.reduce((a, x) => a + x, 0) / count : null; };

/** 自适应采样负对照逐项比（见文件头）：被判的几项（verdicts）里，同一批种子不开时这一项过、负对照 neg 不过，这一项算判出。base 是正式那一轮
 *  （不开）的那一套。参考全黑的层没有能量比：正式那一轮 16 个种子全黑（energyOk）时前几个种子也全黑，能量比这一项算过；不全黑时正式那一轮
 *  已经不过，算不出。不开时就不过（before 为 false）或算不出（null，另有没记前几个种子的分位）的项不算 */
export function adaptiveNegativeItems(base, neg, count = NEGATIVE_SEEDS.length) {
  const layer = (name) => base.channels.find((c) => c.name === name);
  const before = {
    energy: (name) => {
      const c = layer(name), e = firstSeedsEnergy(c, count);
      if (e === null) return c?.energySeeds === null && c.energyOk ? true : null;
      return e >= LIMITS.energy[0] && e <= LIMITS.energy[1];
    },
    flip: (name) => (layer(name) ? flipPass(layer(name).floor) : null),
    percentiles: (p) => base.firstSeedsPercentiles?.find((q) => q.p === p)?.pass ?? null,
  };
  return Object.entries(verdicts(neg)).flatMap(([item, list]) => list.map(([name, ok]) => {
    const b = before[item](name);
    return { item, name, before: b, after: ok, caught: b === true && !ok };
  }));
}

/** numpy 默认（线性插值）的分位数，p 是 0 到 100 */
export function percentile(sorted, p) {
  const x = (p / 100) * (sorted.length - 1), i = Math.floor(x), f = x - i;
  return i + 1 < sorted.length ? sorted[i] + f * (sorted[i + 1] - sorted[i]) : sorted[i];
}

/** color 亮度的分位：核心各种子 colors 的均值图对收敛图；种子多于 count 个时另记前 count 个种子均值图的（firstSeedsPercentiles，自适应
 *  采样负对照的「不开时过不过」），否则为 null */
export const colorPercentiles = (colors, converged, count = NEGATIVE_SEEDS.length) => ({
  percentiles: lumaPercentiles(meanImage(colors), converged),
  firstSeedsPercentiles: colors.length > count ? lumaPercentiles(meanImage(colors.slice(0, count)), converged) : null,
});

/** color 亮度的分位：核心均值图对参考包收敛图 */
export function lumaPercentiles(core, ref) {
  const lum = (rgb) => { const n = rgb.length / 3, l = new Float64Array(n); for (let i = 0; i < n; i++) l[i] = luma(rgb, i); return l.sort(); };
  const c = lum(core), r = lum(ref);
  return LIMITS.percentiles.map((p) => {
    const cv = percentile(c, p), rv = percentile(r, p);
    // 参考这一分位是 0（背景对相机不可见时全黑）：两边都是 0 才一致，相对差记 0；核心不是 0 时没有相对差，判不过
    const rel = rv > 0 ? (cv - rv) / rv : rv === 0 && cv === 0 ? 0 : null;
    return { p, core: cv, ref: rv, rel, pass: rel !== null && Math.abs(rel) <= LIMITS.percentileRel };
  });
}

/** 一层的判定：cores 是核心各种子，seeds 是参考包各种子，converged 是收敛图。packFloor 为真（color）时地板照清单的 floor 原样判，
 *  清单没填全就是 unset、不过（参考包契约 RP3）；为假时现算（参考包 seed00 对 seed01）。exposure 是子层用的曝光区间（color 层的，
 *  见文件头），给了就拿它判，这一层自己的曝光区间下的读数记进 floor.ownExposure、不判；不给就用这一层自己的。flipRecordOnly 为真
 *  （开了自适应采样的那一轮的子层）时 HDR-FLIP 照算，floor.recordOnly 记为真，只记不判。
 *  energySeeds 是核心逐种子的能量比（整帧和对收敛图），分灯组的负对照拿前几个种子的重算「没乘之前过不过」 */
export function judgeChannel(name, w, h, { cores, seeds, converged, ref, packFloor = false, welch = true, exposure = null, flipRecordOnly = false }) {
  const flip = (a, b, e) => hdrFlip(frame(w, h, a), frame(w, h, b), e ? { exposure: e } : {}).value;
  const value = flip(seeds[0], cores[0], exposure);
  const refBlack = allZero(converged) && seeds.every(allZero);
  const coreBlack = cores.every(allZero);
  const energy = energyRatio(cores, converged), total = sum(converged);
  const energySeeds = total > 0 ? cores.map((c) => sum(c) / total) : null;
  const energyOk = refBlack ? coreBlack : energy !== null && energy >= LIMITS.energy[0] && energy <= LIMITS.energy[1];
  let floor, fl;
  if (packFloor) {
    // 清单地板是 0 说明两个种子出了同一张图（坏包），floorGate 抛错；这里记成不过，不让整次运行写不出报告
    let f;
    try { f = floorGate({ pack: ref, value }); } catch (e) { f = { status: 'fail', reason: e.message, floor: ref.floor?.seedVsSeedFlipMean ?? null }; }
    fl = f.floor ?? null;
    floor = { status: f.status, value, threshold: f.threshold ?? null, floor: fl, floorSource: '参考包清单 floor.seedVsSeedFlipMean', ...(f.reason && { reason: f.reason }) };
  } else {
    fl = flip(seeds[0], seeds[1], exposure);
    if (!(fl > 0)) floor = { status: refBlack && coreBlack ? 'black' : 'fail', value, threshold: 0, floor: fl, floorSource: '现算：参考包 seed00 对 seed01；参考包这一层全黑，核心也要全黑' };
    else {
      const f = floorGate({ pack: { ...ref, floor: { rerunBitExact: true, seedVsSeedPsnr: 0, seedVsSeedFlipMean: Math.min(fl, 1) } }, value });
      floor = { status: f.status, value, threshold: f.threshold ?? null, floor: fl, floorSource: '现算：参考包 seed00 对 seed01' };
    }
  }
  let wg = null;
  if (welch && fl > 0) {
    const r = welchGate(cores.map((c) => frame(w, h, c)), seeds.map((c) => frame(w, h, c)));
    wg = { pass: r.pass, significantRatio: r.significantRatio, alpha: r.alpha, flat: r.pHistogram.flat, testedUnits: r.testedUnits, equivalentUnits: r.equivalentUnits, recordOnly: LIMITS.recordOnly.includes('welch') };
  }
  if (exposure) {
    floor.exposure = { from: 'color', start: exposure.startExposure, stop: exposure.stopExposure };
    const own = { value: flip(seeds[0], cores[0]), floor: flip(seeds[0], seeds[1]) };
    floor.ownExposure = { ...own, ratio: own.floor > 0 ? own.value / own.floor : null, recordOnly: true };
  }
  if (flipRecordOnly) floor.recordOnly = true;
  const floorOk = floor.recordOnly || flipPass(floor);
  const welchOk = !wg || wg.recordOnly || wg.pass;
  return { name, energy, energySeeds, energyOk, floor, welch: wg, ok: energyOk && floorOk && welchOk };
}

/** 判一套参考：核心出 seeds 个种子，逐层判，color 另判亮度分位。subLayerFlipRecordOnly 为真（开了自适应采样的那一轮）时子层的
 *  HDR-FLIP 只记不判 */
export function judgeProfile(root, bin, g, profile, { seeds = SEEDS, args, extra = [], welch = true, subLayerFlipRecordOnly = false, packDir = null, log = () => {} } = {}) {
  const address = g.refs[profile];
  const probe = JSON.parse(fs.readFileSync(path.join(root, 'refs', address, 'ref.json'), 'utf8'));
  const names = judgedChannels(probe);
  const cyc = refLayers(root, address, names, path.join(WORK, 'ref-cache'));
  const { ref } = cyc;
  if (cyc.seeds.length !== SEEDS.length) throw new Error(`${g.pack} ${profile} 的参考包有 ${cyc.seeds.length} 个种子，要 ${SEEDS.length} 个`);
  const [w, h] = cyc.size, n = w * h;
  packDir ??= path.join(root, 'scene-packs', g.pack);
  // 子层的曝光区间：参考包 seed00 的 color 层的（见文件头）
  const exposure = hdrFlipExposure(frame(w, h, cyc.load(cyc.seeds[0], 'color')));
  const runs = seeds.map((seed) => {
    log(`  ${profile} 种子 ${seed}`);
    return renderSeed(bin, packDir, { frame: g.frame, size: [w, h], spp: ref.samples, seed, override: MATCH(ref), args: [...(args ?? coreArgs(ref)), ...extra], dir: path.join(WORK, 'runs', `${g.pack}-${g.frame}-${profile}`, `seed${String(seed).padStart(2, '0')}`) });
  });
  const packManifest = JSON.parse(fs.readFileSync(path.join(packDir, 'pack.json'), 'utf8'));
  const worldCtx = { pack: packManifest };
  try {
    const channels = names.map((name) => judgeChannel(name, w, h, {
      cores: runs.map((r) => coreLayer(r.dir, name, n, worldCtx)), seeds: cyc.seeds.map((f) => cyc.load(f, name)), converged: cyc.load('converged.exr', name),
      ref, packFloor: name === 'color', welch, exposure: name === 'color' ? null : exposure, flipRecordOnly: subLayerFlipRecordOnly && name !== 'color',
    }));
    const { percentiles, firstSeedsPercentiles } = colorPercentiles(runs.map((r) => coreLayer(r.dir, 'color', n)), cyc.load('converged.exr', 'color'));
    return {
      profile, ref: address, adapter: runs[0].adapter, spp: ref.samples, size: [w, h], seeds: seeds.length, args: [...(args ?? coreArgs(ref)), ...extra],
      subLayerExposure: { from: 'color', start: exposure.startExposure, stop: exposure.stopExposure },
      seconds: runs.reduce((a, r) => a + r.seconds, 0), channels, percentiles, firstSeedsPercentiles,
      samplesMean: runs.every((r) => r.samplesMean !== null) ? runs.reduce((a, r) => a + r.samplesMean, 0) / runs.length : null,
      ok: channels.every((c) => c.ok) && percentiles.every((p) => p.pass),
    };
  } finally { for (const r of runs) fs.rmSync(r.dir, { recursive: true, force: true }); }
}

const brief = (c) => ({ name: c.name, energy: c.energy, energyOk: c.energyOk, floor: c.floor.status, flip: c.floor.value, threshold: c.floor.threshold, ownExposureRatio: c.floor.ownExposure?.ratio ?? null, floorRecordOnly: c.floor.recordOnly ?? false });

export function lampPowerNegative(root, bin, g, base, log) {
  const control = { name: `每盏灯的功率乘 ${LIGHT_NEGATIVE}`, pack: g.pack, frame: g.frame };
  const scaled = scaledLightsPack(path.join(root, 'scene-packs', g.pack), LIGHT_NEGATIVE, path.join(WORK, 'negative-lights', g.pack));
  if (scaled === null) return { ...control, notApplicable: true, caught: null, channels: [] };
  log(`负对照：${g.pack} ${control.name}，${NEGATIVE_SEEDS.length} 个种子`);
  const lampSet = new Set(lightGroups(root, g.pack));
  const lit = judgeProfile(root, bin, g, 'production', { seeds: NEGATIVE_SEEDS, welch: false, packDir: scaled, log }).channels
    .filter((c) => lampSet.has(c.name))
    .map((c) => ({ c, ...lightNegativeCaught(base.find((b) => b.name === c.name), c) }));
  const channels = lit.map((x) => ({ ...brief(x.c), before: x.before, caught: x.caught }));
  return { ...control, caught: lightNegativeCaughtAll(channels), channels };
}

/** 平行光张角的负对照：张角置 0 的副本照生产参考判，同一批种子没改之前过的层里至少一层要变成不过（影子的软硬只动直射光的
 *  逐像素分布，总量不变：靠的是 HDR-FLIP 那一条） */
export function sunAngleNegative(root, bin, g, base, log) {
  const control = { name: '平行光的张角置 0', pack: g.pack, frame: g.frame };
  const hard = zeroSunAnglePack(path.join(root, 'scene-packs', g.pack), path.join(WORK, 'negative-sun-angle', g.pack));
  if (hard === null) return { ...control, notApplicable: true, caught: null, channels: [] };
  log(`负对照：${g.pack} ${control.name}，${NEGATIVE_SEEDS.length} 个种子`);
  const channels = judgeProfile(root, bin, g, 'production', { seeds: NEGATIVE_SEEDS, welch: false, packDir: hard, log }).channels
    .map((c) => ({ ...brief(c), ...lightNegativeCaught(base.find((b) => b.name === c.name), c) }));
  return { ...control, caught: channels.some((c) => c.caught), channels };
}

/** 自适应采样的对照（--compare-adaptive）：rows 是正式那一轮（不开）。每一套开了再判一遍，只判每一层的能量比、color 的 HDR-FLIP、亮度分位
 *  （子层的 HDR-FLIP 只记不判，不算 Welch），这几项的判定要与不开的完全一致，不开的那一轮全判要过；negative 为真时另跑负对照，见文件头 */
export function adaptiveComparison(root, bin, points, rows, lost, log, negative = true) {
  const usable = (g, p) => g.refs[p] && !lost.some((m) => m.pack === g.pack && m.frame === g.frame && m.profile === p);
  const compared = [], negatives = [];
  for (const g of points) {
    const base = rows.find((r) => r.pack === g.pack && r.frame === g.frame).profiles;
    for (const p of PROFILES.filter((x) => usable(g, x))) {
      // （Blender 界面的最少样本数到 4096 为止，render-pack 照它收）
      const minSamples = Math.min(4096, Math.floor(base[p].spp * ADAPTIVE.minShare));
      log(`自适应采样 ${g.pack} 第 ${g.frame} 帧 ${p}：噪声阈值 ${ADAPTIVE.threshold}、最少 ${minSamples} 个样本，${SEEDS.length} 个种子`);
      const on = judgeProfile(root, bin, g, p, { extra: adaptiveArgs({ threshold: ADAPTIVE.threshold, minSamples }), welch: false, subLayerFlipRecordOnly: true, log });
      // 开了的那一轮要有渲染程序报的实际样本数：没有就是自适应采样没开上，判定一致也不算
      const cmp = compareAdaptive(base[p], on);
      compared.push({ pack: g.pack, frame: g.frame, profile: p, minSamples, ...cmp, ok: cmp.ok && on.samplesMean !== null, seconds: { off: base[p].seconds, on: on.seconds }, samplesMean: { off: base[p].samplesMean ?? base[p].spp, on: on.samplesMean }, channels: on.channels.map(brief) });
    }
    if (negative && usable(g, 'production')) {
      log(`负对照：${g.pack} 生产参考开自适应采样、噪声阈值 ${ADAPTIVE.negative.threshold}、最少 ${ADAPTIVE.negative.minSamples} 个样本，${NEGATIVE_SEEDS.length} 个种子`);
      const r = judgeProfile(root, bin, g, 'production', { seeds: NEGATIVE_SEEDS, extra: adaptiveArgs(ADAPTIVE.negative), welch: false, subLayerFlipRecordOnly: true, log });
      const items = adaptiveNegativeItems(base.production, r);
      negatives.push({ name: `自适应采样噪声阈值 ${ADAPTIVE.negative.threshold}`, pack: g.pack, frame: g.frame, caught: items.some((x) => x.caught), samplesMean: r.samplesMean, items, channels: r.channels.map(brief), percentiles: r.percentiles });
    }
  }
  return { threshold: ADAPTIVE.threshold, negative: ADAPTIVE.negative, rows: compared, negatives, ok: compared.length > 0 && compared.every((x) => x.ok) && (!negative || (negatives.length > 0 && negatives.every((x) => x.caught))) };
}

export async function runLevel5({ root, only, negative = true, compareAdaptive: adaptive = false, log = () => {} }) {
  if (!root) throw missing('参考包根目录（--root 或 BEIMING_CORE_LADDER_ROOT）');
  const all = level5Points(root, only);
  const points = all.points.filter((g) => !only || g.pack === only), lost = all.missing.filter((m) => !only || m.pack === only);
  if (!points.length && !lost.length) lost.push({ pack: only ?? null, frame: null, profile: null, reason: `没有场景包 ${only}` });
  const { bin } = points.length ? buildRenderer() : { bin: null };
  const rows = [];
  for (const g of points) {
    const profiles = {};
    for (const p of PROFILES.filter((x) => g.refs[x] && !lost.some((m) => m.pack === g.pack && m.frame === g.frame && m.profile === x))) {
      log(`第 5 级 ${g.pack} 第 ${g.frame} 帧 ${p}：${SEEDS.length} 个种子`);
      profiles[p] = judgeProfile(root, bin, g, p, { log });
    }
    rows.push({ pack: g.pack, frame: g.frame, profiles, ok: PROFILES.every((p) => profiles[p]?.ok) });
  }
  const negatives = [];
  if (negative) {
    const usable = (g, p) => g.refs[p] && !lost.some((m) => m.pack === g.pack && m.frame === g.frame && m.profile === p);
    for (const g of points.filter((x) => usable(x, 'production') && usable(x, 'physical'))) {
      const physical = JSON.parse(fs.readFileSync(path.join(root, 'refs', g.refs.physical, 'ref.json'), 'utf8'));
      log(`负对照：${g.pack} 生产参考改用物理参考的设置（不夹取、不滤光泽），${NEGATIVE_SEEDS.length} 个种子`);
      const r = judgeProfile(root, bin, g, 'production', { seeds: NEGATIVE_SEEDS, args: coreArgs(physical), welch: false, log });
      negatives.push({ name: '生产参考不夹取、不滤光泽', pack: g.pack, frame: g.frame, caught: r.channels.some((c) => !c.ok), channels: r.channels.map(brief) });
      const base = rows.find((r) => r.pack === g.pack && r.frame === g.frame).profiles.production.channels;
      negatives.push(lampPowerNegative(root, bin, g, base, log));
      const sun = sunAngleNegative(root, bin, g, base, log);
      if (!sun.notApplicable) negatives.push(sun);
    }
  }
  const compared = adaptive && points.length ? adaptiveComparison(root, bin, points, rows, lost, log, negative) : null;
  return {
    format: 'beiming.core.level5/3', k: THRESHOLDS.k, limits: LIMITS, subLayerExposure: 'color', seeds: SEEDS.length, filter: REF_FILTER.slice(1).join(' '), only: only ?? null, negative,
    adapter: rows.map((r) => Object.values(r.profiles)[0]?.adapter).find(Boolean) ?? null,
    rows, negatives, missing: lost, ...(adaptive && { adaptive: compared }),
    ok: rows.length > 0 && rows.every((r) => r.ok) && negatives.every((x) => x.notApplicable || x.caught) && (!negative || negatives.length > 0) && !lost.length && (!adaptive || !!compared?.ok),
  };
}

export const command = defineCommand({
  name: 'chassis-level5',
  summary: '对拍阶梯第 5 级：棚拍静帧逐通道。物理参考与生产参考两套，核心 16 个种子逐层判能量比与 HDR-FLIP，color 另判亮度分位',
  usage: ['node beiming/sources/core/chassis/level5.mjs --root <参考包根目录> [--only <场景包名>] [--no-negative] [--compare-adaptive] [--out 报告.json]'],
  options: {
    root: { type: 'string', arg: '<目录>', describe: '参考包根目录（refs-results.jsonl、scene-packs/、refs/）；默认读 BEIMING_CORE_LADDER_ROOT' },
    only: { type: 'string', arg: '<场景包名>', describe: '只判这一包' },
    'no-negative': { type: 'boolean', describe: '不跑负对照' },
    'compare-adaptive': { type: 'boolean', describe: '另开自适应采样再判一遍，只判每一层的能量比、color 的 HDR-FLIP 与亮度分位（子层的 HDR-FLIP 只记不判）：这几项上开与不开的判定要完全一致，不开的那一轮全判要过，过松阈值的负对照要判得出' },
    out: { type: 'string', arg: '<文件>', describe: '报告写到哪里（默认 out/chassis/level5/report.json）' },
  },
  exitCodes: { 0: '全部过', 2: '用法错误', 3: '缺工具链或参考包', 4: '有一项不过或有漏判' },
  async run(ctx) {
    let report;
    try {
      report = await runLevel5({ root: ctx.opts.root ?? process.env.BEIMING_CORE_LADDER_ROOT, only: ctx.opts.only, negative: !ctx.opts['no-negative'], compareAdaptive: !!ctx.opts['compare-adaptive'], log: (s) => ctx.log.info(s) });
    } catch (e) {
      if (e.missing) throw new CliError('env.chassis-toolchain', `缺：${e.missing}`, '参考包由标准答案机出，不在仓库里；要 cargo 与能跑 wgpu 的显卡');
      throw e;
    }
    const file = path.resolve(ctx.opts.out ?? path.join(WORK, 'report.json'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
    const e = (x) => (x === null || x === undefined ? '—' : x.toExponential(2));
    for (const r of report.rows) {
      for (const p of Object.values(r.profiles)) {
        ctx.out(`${p.ok ? '✓' : '✗'} ${r.pack}#${r.frame} ${p.profile}（${p.adapter ?? '?'}，16 次渲染墙钟 ${p.seconds.toFixed(1)} 秒）`);
        for (const c of p.channels) ctx.out(`    ${c.ok ? '✓' : '✗'} ${c.name} 能量比 ${c.energy?.toFixed(4) ?? '—'}${c.energyOk ? '' : '✗'}  FLIP ${e(c.floor.value)}/${e(c.floor.threshold)}${c.floor.status === 'pass' ? '' : `（${c.floor.status}）`}${c.floor.ownExposure?.ratio ? `  自己的曝光 ${c.floor.ownExposure.ratio.toFixed(2)} 倍地板（只记）` : ''}${c.welch ? `  Welch ${c.welch.significantRatio.toExponential(1)}${c.welch.pass ? '' : '（不过，只记）'}` : ''}`);
        ctx.out(`    亮度分位 ${p.percentiles.map((q) => `${q.pass ? '' : '✗'}P${q.p} ${q.core.toPrecision(5)}/${q.ref.toPrecision(5)}（${q.rel === null ? '—' : `${(q.rel * 100).toFixed(2)}%`}）`).join('  ')}`);
      }
    }
    for (const x of report.negatives) {
      if (x.notApplicable) ctx.out(`负对照 ${x.pack} ${x.name} 不适用（场景没有灯具）`);
      else ctx.out(`${x.caught ? '✓' : '✗'} 负对照 ${x.pack} ${x.name}：${x.caught ? '判得出' : '判不出'}（不过的层：${x.channels.filter((c) => !c.energyOk || !['pass', 'black'].includes(c.floor)).map((c) => c.name).join('、') || '无'}${x.channels.some((c) => c.before && !c.before.ok && !lampDark(c)) ? `；没乘之前就不过、不算数的层：${x.channels.filter((c) => c.before && !c.before.ok && !lampDark(c)).map((c) => c.name).join('、')}` : ''}${x.channels.some(lampDark) ? `；没乘、乘了都全黑、不计入的层：${x.channels.filter(lampDark).map((c) => c.name).join('、')}` : ''}）`);
    }
    const item = { energy: (n) => `${n} 能量比`, flip: (n) => `${n} HDR-FLIP`, percentiles: (p) => `亮度 P${p}` };
    for (const x of report.adaptive?.rows ?? []) {
      ctx.out(`${x.ok ? '✓' : '✗'} 自适应采样 ${x.pack}#${x.frame} ${x.profile}：被判的几项上开与不开判定${x.same ? '一致' : '不一致'}（不开全判${x.off.ok ? '过' : '不过'}，开 ${x.on.ok ? '过' : '不过'}），每像素样本数均值 ${x.samplesMean.off} → ${x.samplesMean.on?.toFixed(1) ?? '—'}，16 次渲染墙钟 ${x.seconds.off.toFixed(1)} → ${x.seconds.on.toFixed(1)} 秒`);
      if (!x.same) for (const k of Object.keys(item)) for (const [i, [name, ok]] of x.on[k].entries()) if (ok !== x.off[k][i]?.[1]) ctx.out(`    ${item[k](name)}：不开 ${x.off[k][i]?.[1] ? '过' : '不过'}，开 ${ok ? '过' : '不过'}`);
      const noted = x.channels.filter((c) => c.floorRecordOnly && c.floor === 'fail');
      if (noted.length) ctx.out(`    子层 HDR-FLIP 超门（只记不判）：${noted.map((c) => `${c.name} ${e(c.flip)}/${e(c.threshold)}`).join('  ')}`);
    }
    for (const x of report.adaptive?.negatives ?? []) {
      const names = (list) => list.map((i) => item[i.item](i.name)).join('、'), moot = x.items.filter((i) => !i.after && i.before !== true);
      ctx.out(`${x.caught ? '✓' : '✗'} 负对照 ${x.pack} ${x.name}：${x.caught ? '判得出' : '判不出'}（每像素样本数均值 ${x.samplesMean?.toFixed(1) ?? '—'}；从过变不过的项：${names(x.items.filter((i) => i.caught)) || '无'}${moot.length ? `；不开时就不过或算不出、不算数的项：${names(moot)}` : ''}）`);
    }
    for (const m of report.missing) ctx.out(`✗ 漏判 ${m.pack}#${m.frame} ${m.profile ?? ''}：${m.reason}`);
    ctx.out(`报告：${file}`);
    return { data: report, outputs: [{ path: file, kind: 'report' }], ...(!report.ok && { error: { code: 'contract.chassis-level5', message: report.missing.length ? `第 5 级有不过的项或漏判（漏 ${report.missing.length} 个）` : '第 5 级有不过的项', hint: `明细见 ${file}` } }) };
  },
});

if (isMain(import.meta.url)) await runCli(command);
