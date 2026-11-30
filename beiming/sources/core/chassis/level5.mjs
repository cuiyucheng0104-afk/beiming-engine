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
//              拿参考包 seed00 对 seed01 现算；参考包这一层全黑时核心也要全黑
//     welch    只记不判（level5.recordOnly）：核心 16 个种子对参考包 16 个种子
//   另判 color 的亮度（Rec.709）第 level5.percentiles 分位：核心 16 个种子的均值图对参考包收敛图，相对差 ≤ level5.percentileRel。
//   每一套记核心 16 次渲染的墙钟秒数（含起进程、读场景包、建树），给对拍闸的轮次表。
//   负对照：生产参考那一套改用物理参考的设置（不夹取、不滤光泽）出 4 个种子，能量比或 HDR-FLIP 至少一个通道判不过。
//   node beiming/sources/core/chassis/level5.mjs --root <参考包根目录> [--only <场景包名>] [--no-negative] [--out 报告.json]
//   不给 --root 时读 BEIMING_CORE_LADDER_ROOT。结果表里两套都没有的帧这里看不见：帧全不全由出参考包的任务表管；参考包清单缺
//   color、八个光路通道之一或场景包里某盏灯的分灯组，记漏判。报告记下 only 与 negative，局部诊断与完整对拍分得开。核心的出层与参考包抽出的层存在 out/chassis/level5/ 下，读完一套就删核心那一份。
// 退出码：0 全部过；4 有一项不过或有漏判；3 缺工具链或参考包；2 用法错误。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { CliError, defineCommand, isMain, runCli } from '../../../../tools/lib/cli.mjs';
import { readExr } from '../../../verify/exr/exr.mjs';
import { floorGate, welchGate, THRESHOLDS } from '../../../verify/floorgate.mjs';
import { luma, meanImage } from '../../../verify/gauges.mjs';
import { hdrFlip } from '../../../verify/hdrflip.mjs';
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
        const absent = [...REQUIRED, ...lightGroups(root, g.pack)].filter((c) => !channels.includes(c));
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
  return { dir, adapter: s.adapter ?? s.gpu ?? null, seconds };
}

/** 核心一个种子的一层（RGB 浮点）；color 在出层里是 RGBA */
export function coreLayer(dir, name, n) {
  if (name === 'color') {
    const rgba = readF32(path.join(dir, 'passes', 'color.f32')), rgb = new Float32Array(3 * n);
    if (rgba.length !== 4 * n) throw new Error(`color 层的大小不对：${rgba.length} 个数，要 ${4 * n}`);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) rgb[3 * i + k] = rgba[4 * i + k];
    return rgb;
  }
  const file = path.join(dir, 'passes', `${name.replace(':', '-')}.f32`);
  if (!fs.existsSync(file)) throw new Error(`核心没有出 ${name} 这一层`);
  return readF32(file);
}

/** numpy 默认（线性插值）的分位数，p 是 0 到 100 */
export function percentile(sorted, p) {
  const x = (p / 100) * (sorted.length - 1), i = Math.floor(x), f = x - i;
  return i + 1 < sorted.length ? sorted[i] + f * (sorted[i + 1] - sorted[i]) : sorted[i];
}

/** color 亮度的分位：核心均值图对参考包收敛图 */
export function lumaPercentiles(core, ref) {
  const lum = (rgb) => { const n = rgb.length / 3, l = new Float64Array(n); for (let i = 0; i < n; i++) l[i] = luma(rgb, i); return l.sort(); };
  const c = lum(core), r = lum(ref);
  return LIMITS.percentiles.map((p) => {
    const cv = percentile(c, p), rv = percentile(r, p), rel = rv > 0 ? (cv - rv) / rv : null;
    return { p, core: cv, ref: rv, rel, pass: rel !== null && Math.abs(rel) <= LIMITS.percentileRel };
  });
}

/** 一层的判定：cores 是核心各种子，seeds 是参考包各种子，converged 是收敛图。packFloor 为真（color）时地板照清单的 floor 原样判，
 *  清单没填全就是 unset、不过（参考包契约 RP3）；为假时现算（参考包 seed00 对 seed01） */
export function judgeChannel(name, w, h, { cores, seeds, converged, ref, packFloor = false, welch = true }) {
  const value = hdrFlip(frame(w, h, seeds[0]), frame(w, h, cores[0])).value;
  const refBlack = allZero(converged) && seeds.every(allZero);
  const coreBlack = cores.every(allZero);
  const energy = energyRatio(cores, converged);
  const energyOk = refBlack ? coreBlack : energy !== null && energy >= LIMITS.energy[0] && energy <= LIMITS.energy[1];
  let floor, fl;
  if (packFloor) {
    // 清单地板是 0 说明两个种子出了同一张图（坏包），floorGate 抛错；这里记成不过，不让整次运行写不出报告
    let f;
    try { f = floorGate({ pack: ref, value }); } catch (e) { f = { status: 'fail', reason: e.message, floor: ref.floor?.seedVsSeedFlipMean ?? null }; }
    fl = f.floor ?? null;
    floor = { status: f.status, value, threshold: f.threshold ?? null, floor: fl, floorSource: '参考包清单 floor.seedVsSeedFlipMean', ...(f.reason && { reason: f.reason }) };
  } else {
    fl = hdrFlip(frame(w, h, seeds[0]), frame(w, h, seeds[1])).value;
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
  const floorOk = floor.status === 'pass' || floor.status === 'black';
  const welchOk = !wg || wg.recordOnly || wg.pass;
  return { name, energy, energyOk, floor, welch: wg, ok: energyOk && floorOk && welchOk };
}

/** 判一套参考：核心出 seeds 个种子，逐层判，color 另判亮度分位 */
export function judgeProfile(root, bin, g, profile, { seeds = SEEDS, args, welch = true, log = () => {} } = {}) {
  const address = g.refs[profile];
  const probe = JSON.parse(fs.readFileSync(path.join(root, 'refs', address, 'ref.json'), 'utf8'));
  const names = judgedChannels(probe);
  const cyc = refLayers(root, address, names, path.join(WORK, 'ref-cache'));
  const { ref } = cyc;
  if (cyc.seeds.length !== SEEDS.length) throw new Error(`${g.pack} ${profile} 的参考包有 ${cyc.seeds.length} 个种子，要 ${SEEDS.length} 个`);
  const [w, h] = cyc.size, n = w * h;
  const packDir = path.join(root, 'scene-packs', g.pack);
  const runs = seeds.map((seed) => {
    log(`  ${profile} 种子 ${seed}`);
    return renderSeed(bin, packDir, { frame: g.frame, size: [w, h], spp: ref.samples, seed, override: MATCH(ref), args: args ?? coreArgs(ref), dir: path.join(WORK, 'runs', `${g.pack}-${g.frame}-${profile}`, `seed${String(seed).padStart(2, '0')}`) });
  });
  try {
    const channels = names.map((name) => judgeChannel(name, w, h, {
      cores: runs.map((r) => coreLayer(r.dir, name, n)), seeds: cyc.seeds.map((f) => cyc.load(f, name)), converged: cyc.load('converged.exr', name),
      ref, packFloor: name === 'color', welch,
    }));
    const percentiles = lumaPercentiles(meanImage(runs.map((r) => coreLayer(r.dir, 'color', n))), cyc.load('converged.exr', 'color'));
    return {
      profile, ref: address, adapter: runs[0].adapter, spp: ref.samples, size: [w, h], seeds: seeds.length, args: args ?? coreArgs(ref),
      seconds: runs.reduce((a, r) => a + r.seconds, 0), channels, percentiles,
      ok: channels.every((c) => c.ok) && percentiles.every((p) => p.pass),
    };
  } finally { for (const r of runs) fs.rmSync(r.dir, { recursive: true, force: true }); }
}

export async function runLevel5({ root, only, negative = true, log = () => {} }) {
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
      negatives.push({ name: '生产参考不夹取、不滤光泽', pack: g.pack, frame: g.frame, caught: r.channels.some((c) => !c.ok), channels: r.channels.map((c) => ({ name: c.name, energy: c.energy, energyOk: c.energyOk, floor: c.floor.status })) });
    }
  }
  return {
    format: 'beiming.core.level5/1', k: THRESHOLDS.k, limits: LIMITS, seeds: SEEDS.length, filter: REF_FILTER.slice(1).join(' '), only: only ?? null, negative,
    adapter: rows.map((r) => Object.values(r.profiles)[0]?.adapter).find(Boolean) ?? null,
    rows, negatives, missing: lost,
    ok: rows.length > 0 && rows.every((r) => r.ok) && negatives.every((x) => x.caught) && (!negative || negatives.length > 0) && !lost.length,
  };
}

export const command = defineCommand({
  name: 'chassis-level5',
  summary: '对拍阶梯第 5 级：棚拍静帧逐通道。物理参考与生产参考两套，核心 16 个种子逐层判能量比与 HDR-FLIP，color 另判亮度分位',
  usage: ['node beiming/sources/core/chassis/level5.mjs --root <参考包根目录> [--only <场景包名>] [--no-negative] [--out 报告.json]'],
  options: {
    root: { type: 'string', arg: '<目录>', describe: '参考包根目录（refs-results.jsonl、scene-packs/、refs/）；默认读 BEIMING_CORE_LADDER_ROOT' },
    only: { type: 'string', arg: '<场景包名>', describe: '只判这一包' },
    'no-negative': { type: 'boolean', describe: '不跑负对照' },
    out: { type: 'string', arg: '<文件>', describe: '报告写到哪里（默认 out/chassis/level5/report.json）' },
  },
  exitCodes: { 0: '全部过', 2: '用法错误', 3: '缺工具链或参考包', 4: '有一项不过或有漏判' },
  async run(ctx) {
    let report;
    try {
      report = await runLevel5({ root: ctx.opts.root ?? process.env.BEIMING_CORE_LADDER_ROOT, only: ctx.opts.only, negative: !ctx.opts['no-negative'], log: (s) => ctx.log.info(s) });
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
        for (const c of p.channels) ctx.out(`    ${c.ok ? '✓' : '✗'} ${c.name} 能量比 ${c.energy?.toFixed(4) ?? '—'}${c.energyOk ? '' : '✗'}  FLIP ${e(c.floor.value)}/${e(c.floor.threshold)}${c.floor.status === 'pass' ? '' : `（${c.floor.status}）`}${c.welch ? `  Welch ${c.welch.significantRatio.toExponential(1)}${c.welch.pass ? '' : '（不过，只记）'}` : ''}`);
        ctx.out(`    亮度分位 ${p.percentiles.map((q) => `${q.pass ? '' : '✗'}P${q.p} ${q.core.toPrecision(5)}/${q.ref.toPrecision(5)}（${q.rel === null ? '—' : `${(q.rel * 100).toFixed(2)}%`}）`).join('  ')}`);
      }
    }
    for (const x of report.negatives) ctx.out(`${x.caught ? '✓' : '✗'} 负对照 ${x.pack} ${x.name}：${x.caught ? '判得出' : '判不出'}`);
    for (const m of report.missing) ctx.out(`✗ 漏判 ${m.pack}#${m.frame} ${m.profile ?? ''}：${m.reason}`);
    ctx.out(`报告：${file}`);
    return { data: report, outputs: [{ path: file, kind: 'report' }], ...(!report.ok && { error: { code: 'contract.chassis-level5', message: report.missing.length ? `第 5 级有不过的项或漏判（漏 ${report.missing.length} 个）` : '第 5 级有不过的项', hint: `明细见 ${file}` } }) };
  },
});

if (isMain(import.meta.url)) await runCli(command);
