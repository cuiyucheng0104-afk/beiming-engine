// 同框混合三渲二角色与写实刚体（考题 900-1 的两项指标 hybrid.*）的宿主判分：量成片，照做题方留下的场景包重渲，判两项指标与基础谓词。
//
// 量什么、凭什么判：
// - 成片：规格与色彩标签、黑帧与冻结、切点、静止区噪声残差、边缘锯齿度（observe 的量测器），交 verify 的 evaluateAssertion
//   判 delivery、no_cut、noise_residual、alias_edge。
// - 场景：做题目录里的 scene/pack.json（题面要求保留）。经核心帧源开一个草稿档的会话：逐帧要元数据判 inside_frame；主角屏占
//   最大的那一帧出像素、算可见比例判 visible；逐帧做穿插查询判 no_intersect。
// - 两项指标：在分层抽的若干帧上（每层里取哪一帧由成片的哈希定，做题方事先不知道），照场景包渲三份：完整的、去掉卡通的、去掉
//   刚体的（derivePack：只把那个实体的实例矩阵左上 3×3 置零），都带编号层与光路通道。完整的一份减去去掉施者的那一份，就是施者
//   在受者身上造成的效果；用光路通道把受者身上的块分成几类效果：
//     投影：写实受者的漫反射直接光（含天空直射，所以也管环境遮蔽）掉到 shadowDrop 以下；卡通受者的外观脸（自发光通道）暗下去
//     反射：写实受者的光泽通道变了、又不在投影里；卡通的外观脸没有镜面项（场景包契约 5.14），刚体映到卡通上只能经它收的间接光
//           （indirectGain，漫反射间接通道），这一向的反射与溢色在同一个通道里量
//     溢色：受者的漫反射间接通道的色度朝施者的颜色偏（写实刚体取底色，卡通取代理反照率）
//     遮挡：完整的一份里这一块是施者、去掉施者的一份里是受者（两向都要有：卡通挡刚体、刚体挡卡通）
//   每类效果在成片上复现了多少：份额 φ = Σ(F − A)·(D − A) ÷ Σ(D − A)²（显示空间的块均值；D 完整、A 去掉施者、F 成片按通道仿射
//   对齐到 D 之后）。φ 接近 1 是成片里有这个效果，接近 0 是成片看着像没有施者（分层硬叠、单向合成就是这样）。
//   另有两道门：一致性（成片与重渲的块均方根差、离群块的份额：成片得是这个场景包渲出来的）与交界带（卡通与刚体交界外
//   maxSeamPx + 2 到 maxSeamPx + 4 像素的带子上，成片比内部多出来的误差：抠像白边、错层在这里露出来）。
// 三种假混合对照（分层硬叠：卡通永远在上；按深度合成两份单独渲的；单向：卡通取去掉刚体的那份）由同一批渲染拼出来，走同一个判分，
// 必须判不过；它们的读数和成片的一起交回，离线核验（exam.mjs）照参考夹具重判。
// 门限都是未校准的初值（题目 calibration 是 uncalibrated），改了要重录 refs/level-5/900-1.json。
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { blackFreezeDup, cutScene, decodePng, deliverSpec, videoAliasEdge, videoNoiseResidual } from '../observe/index.mjs';
import { streamMediaStdout } from '../observe/metrics/media-io.mjs';
import { derivePack, findRenderer, serveRenderer, startSource } from '../sources/core/source.mjs';
import { checkAssertion, evaluateAssertion } from '../verify/predicates.mjs';
import { envError } from './session/cli.mjs';

export const HYBRID_METRICS = Object.freeze(['hybrid.mutual-shadow-reflection', 'hybrid.color-bleed-occlusion']);
export const READING_FORMAT = 'hybrid-reading/0.1';
/** 判分的门限与抽样（未校准的初值） */
export const HYBRID_LIMITS = Object.freeze({
  samples: 16,          // 分层抽几帧
  spp: 64,              // 重渲每像素采样数（显示图过降噪，通道不过）
  block: 4,             // 半分辨率上的块边长（像素），合成片的 8×8
  minBlocks: 8,         // 一类效果在抽到的帧里至少要这么多块才算有
  minEnergy: 1.5,       // 一类效果的均方根（显示空间码值）至少这么大才算看得见
  minShare: 0.5,        // 成片复现效果的份额 φ 的下限
  maxRms: 6,            // 一致性：成片与完整重渲的块均方根差（码值）
  outlier: 24,          // 一致性：块差超过这么多码值算离群
  maxOutliers: 0.02,    // 一致性：离群块的份额上限
  shadowDrop: 0.7,      // 写实受者的漫反射直接光掉到这个比例以下算投影
  toonShadeDrop: 0.9,   // 卡通受者的外观脸亮度掉到这个比例以下算投影
  reflectGain: 0.2,     // 光泽（卡通是间接光）通道的变化超过原来的这个比例算反射
  bleedHue: 0.004,      // 漫反射间接通道的色度朝施者颜色偏过这么多算溢色
  seamFrames: 4,        // 交界带在几帧全分辨率上量
  maxSeamExcess: 3,     // 交界带比内部多出来的平均误差上限（码值）
});

const KINDS = ['shadow', 'reflection', 'bleed', 'occlusion'];
const ROLES = ['toon', 'rigid'];
const other = (r) => (r === 'toon' ? 'rigid' : 'toon');
/** 效果的键：种类:施者>受者 */
export const EFFECT_KEYS = Object.freeze(KINDS.flatMap((k) => ROLES.map((by) => `${k}:${by}>${other(by)}`)));
const CONTROLS = ['layered', 'depth', 'oneWay'];

// ------------------------------------------------------------------------------------------------ 判分（纯函数）

const effectOk = (e, L) => Boolean(e) && e.blocks >= L.minBlocks && e.energy >= L.minEnergy && e.share >= L.minShare;

/**
 * 照一份读数判两项指标。reading 是 measureHybrid 交回的（或参考夹具里的）一份：materials、consistency、effects、seam。
 * 交回 { 指标名: { pass, why } }；why 是没过的几条（过了是空数组）。只判 question.scoring 里有的 hybrid.* 指标
 */
export function scoreHybrid(question, reading, L = HYBRID_LIMITS) {
  const out = {};
  for (const s of question.scoring.filter((x) => HYBRID_METRICS.includes(x.metric))) {
    const why = [], a = s.args ?? {};
    if (reading?.format !== READING_FORMAT) { out[s.metric] = { pass: false, why: ['没有同框混合的读数'] }; continue; }
    const c = reading.consistency;
    if (!(c?.rms <= L.maxRms && c?.outliers <= L.maxOutliers)) why.push(`成片与照场景包重渲的对不上（块均方根差 ${c?.rms}、离群块 ${c?.outliers}）`);
    const need = (kind) => ROLES.forEach((by) => { const k = `${kind}:${by}>${other(by)}`; if (!effectOk(reading.effects?.[k], L)) why.push(`${k} 没有成立（${JSON.stringify(reading.effects?.[k] ?? null)}）`); });
    if (s.metric === 'hybrid.mutual-shadow-reflection') {
      const m = reading.materials ?? {};
      if (m.toon !== 'toon') why.push(`卡通角色的闭包是 ${m.toon}，要 toon`);
      if (!['surface', 'graph'].includes(m.rigid)) why.push(`刚体的闭包是 ${m.rigid}，要写实闭包`);
      if (a.rigidTextured === false && m.rigidTextured !== false) why.push('刚体带了贴图（题目只承诺无贴图的刚体）');
      if (a.requireMutualShadow) need('shadow');
      if (a.requireMutualReflection) need('reflection');
    } else {
      if (a.requireMutualBleed) need('bleed');
      if (a.requireMutualOcclusion) need('occlusion');
      if (Number.isFinite(a.maxSeamPx) && !(reading.seam?.pixels > 0 && reading.seam.excess <= L.maxSeamExcess)) why.push(`卡通与刚体交界带的误差比内部多 ${reading.seam?.excess}（交界像素 ${reading.seam?.pixels}）`);
    }
    out[s.metric] = { pass: why.length === 0, why };
  }
  return out;
}

/** 参考夹具的离线核验：参考读数两项都过，三种假混合对照每一种都至少有一项不过 */
export function checkHybridFixture(question, fixture, L = HYBRID_LIMITS) {
  const ref = scoreHybrid(question, fixture?.reference, L);
  const refOk = HYBRID_METRICS.every((m) => !question.scoring.some((s) => s.metric === m) || ref[m]?.pass === true);
  const controls = Object.fromEntries(CONTROLS.map((c) => [c, scoreHybrid(question, fixture?.controls?.[c], L)]));
  const rejected = Object.fromEntries(CONTROLS.map((c) => [c, fixture?.controls?.[c] !== undefined && Object.values(controls[c]).some((v) => v.pass === false)]));
  return { refOk, ref, controls, rejected, controlsOk: refOk && CONTROLS.every((c) => rejected[c]) };
}

/**
 * 参考夹具（refs/level-5/900-1.json）：judgeHybrid 交回的量测与读数，只留判分要读的。measured 是基础谓词的量测（逐帧元数据只留两个实体的
 * size、bbox2d、屏占与可见比例，噪声与锯齿只留值和状态），reference 是成片的读数，controls 是三种假混合对照的读数
 */
export function hybridFixture(question, { measured: m, hybrid }, source) {
  const names = hybridEntities(question), energy = (r) => r && { value: r.value ?? null, status: r.status ?? r.details?.status ?? null };
  const keep = (meta) => ({ size: meta.size, entities: meta.entities.filter((e) => e.name === names.toon || e.name === names.rigid).map(({ name, bbox2d, pxArea, visible }) => ({ name, bbox2d, pxArea, visible })) });
  return {
    question: question.id, kind: 'reference', source,
    readings: {
      measured: { output: m.output, blackFrames: m.blackFrames, freezes: m.freezes, cuts: m.cuts, noiseResidual: energy(m.noiseResidual), aliasEdge: energy(m.aliasEdge), frames: m.frames?.map(({ frame, meta }) => ({ frame, meta: keep(meta) })), queries: m.queries },
      reference: hybrid?.reading ?? null,
      controls: hybrid?.controls ?? null,
    },
  };
}

/** 参考夹具的结构核对（考试的夹具契约校验用）：交回没对上的几条 */
export function hybridFixtureErrors(question, data) {
  const r = data?.readings, m = r?.measured, n = question.deliverable.frames, bad = [];
  if (data?.kind !== 'reference') bad.push('kind 要是 reference');
  if (!m || typeof m !== 'object' || !m.output || !Array.isArray(m.blackFrames) || !Array.isArray(m.freezes) || !Array.isArray(m.cuts)) bad.push('readings.measured 缺成片的规格、黑帧、冻结或切点');
  if (m && (m.frames?.length !== n || m.queries?.length !== n)) bad.push(`readings.measured 的逐帧元数据和穿插查询要各 ${n} 帧`);
  if (r?.reference?.format !== READING_FORMAT || !EFFECT_KEYS.every((k) => r.reference.effects?.[k])) bad.push(`readings.reference 不是完整的 ${READING_FORMAT} 读数`);
  if (!CONTROLS.every((c) => r?.controls?.[c]?.format === READING_FORMAT)) bad.push(`readings.controls 要有 ${CONTROLS.join('、')} 三种对照的读数`);
  return bad;
}

// ------------------------------------------------------------------------------------------------ 像素与块

const lum = (a, i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
const dist3 = (a, b, i) => Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]);

/** 每块的 RGB 均值（src 是 w×h×3，按块边长 B 切，余下的边不要） */
function blocks3(src, w, h, B) {
  const bw = Math.floor(w / B), bh = Math.floor(h / B), out = new Float32Array(bw * bh * 3), n = B * B;
  for (let by = 0; by < bh; by++) for (let y = by * B; y < by * B + B; y++) {
    for (let bx = 0; bx < bw; bx++) {
      const o = (by * bw + bx) * 3;
      for (let x = bx * B; x < bx * B + B; x++) { const i = (y * w + x) * 3; out[o] += src[i]; out[o + 1] += src[i + 1]; out[o + 2] += src[i + 2]; }
    }
  }
  for (let i = 0; i < out.length; i++) out[i] /= n;
  return out;
}

/** 每块的编号：块里全是同一个编号时是它，否则 −1 */
function blockIds(ids, w, h, B) {
  const bw = Math.floor(w / B), bh = Math.floor(h / B), out = new Int32Array(bw * bh);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    const first = ids[by * B * w + bx * B];
    let same = true;
    for (let y = by * B; y < by * B + B && same; y++) for (let x = bx * B; x < bx * B + B; x++) if (ids[y * w + x] !== first) { same = false; break; }
    out[by * bw + bx] = same ? first : -1;
  }
  return out;
}

/** 按通道的仿射对齐：F ≈ a·D + b 的最小二乘（每 step 个取一个），交回把 F 映到 D 的空间的 (F − b) / a 用的 [a, b] × 3 */
function fitAffine(F, D, step = 1) {
  const ab = [];
  for (let c = 0; c < 3; c++) {
    let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = c; i < D.length; i += 3 * step) { const x = D[i], y = F[i]; n++; sx += x; sy += y; sxx += x * x; sxy += x * y; }
    const den = n * sxx - sx * sx, a = den > 1e-9 ? (n * sxy - sx * sy) / den : 1;
    ab.push(a > 0.2 ? [a, (sy - a * sx) / n] : [1, 0]);
  }
  return ab;
}
const mapped = (F, ab) => Float32Array.from(F, (v, i) => (v - ab[i % 3][1]) / ab[i % 3][0]);

/** 成片里第 frames 帧（升序）缩放到 [w, h] 的 8 位 RGB（照 bt709、tv 范围解码） */
async function filmFrames(file, frames, [w, h]) {
  const chunks = [], sel = frames.map((n) => `eq(n\\,${n})`).join('+');
  await streamMediaStdout('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-vf', `select='${sel}',scale=${w}:${h}:flags=area:in_color_matrix=bt709:in_range=tv:out_range=pc,format=rgb24`,
    '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], (c) => { chunks.push(Buffer.from(c)); });
  const raw = Buffer.concat(chunks), n = w * h * 3;
  if (raw.length < n * frames.length) throw new Error(`成片解出 ${Math.floor(raw.length / n)} 帧，要 ${frames.length} 帧`);
  return frames.map((_, i) => raw.subarray(i * n, (i + 1) * n));
}

// ------------------------------------------------------------------------------------------------ 场景包

/** 场景包里每个实体的材质（按实例表的行）与编号 */
function entityInfo(dir) {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'pack.json'), 'utf8'));
  const b = fs.readFileSync(path.join(dir, m.instances.file)), rows = new Uint32Array(b.buffer, b.byteOffset, b.byteLength / 4);
  const info = {};
  for (let r = 0; r < m.instances.names.length; r++) {
    const name = m.instances.names[r], e = (info[name] ??= { id: rows[r * 4 + 2], materials: [] }), mat = m.materials[rows[r * 4 + 1]];
    if (mat && !e.materials.includes(mat)) e.materials.push(mat);
  }
  return info;
}
/** 这个实体（单一闭包时）的闭包名、显示用的颜色（卡通取代理反照率，写实取底色）、有没有贴图（图案节点或节点图） */
function describe(e) {
  const closures = [...new Set(e.materials.map((m) => m.closure))];
  const m = e.materials[0], p = m?.params ?? {};
  const color = m?.closure === 'toon' ? p.proxyAlbedo ?? (p.baseColor ?? [0.5, 0.5, 0.5]).map((x) => Math.min(x, 0.85)) : p.baseColor ?? p.color ?? [0.5, 0.5, 0.5];
  return { closure: closures.length === 1 ? closures[0] : closures.join('+'), color, textured: e.materials.some((x) => x.pattern || x.graph) };
}

/** 题目里两个实体的名字：卡通角色与刚体，取 no_intersect 谓词的两个实参 */
export function hybridEntities(question) {
  for (const t of question.basePredicates ?? []) {
    const c = checkAssertion(t);
    if (c.ok && c.assertion.name === 'no_intersect') return { toon: c.bound.a.name, rigid: c.bound.b.name };
  }
  return null;
}

/** 判基础谓词用的镜头表：一镜到底、核心帧源，主角是卡通角色，刚体必须看得见（宿主判分与离线核验共用） */
export function hybridFilm(question, names = hybridEntities(question)) {
  const want = question.deliverable;
  return { output: { size: want.size, fps: want.fps, frames: want.frames }, shots: [{ id: 's01', in: 0, out: want.frames, source: 'core', roles: { hero: names?.toon, mustSee: names ? [names.rigid] : [] } }] };
}

/** 分层抽样：count 帧切成 k 层，每层里取哪一帧由 seed（成片的哈希）定 */
export function sampleFrames(count, k, seed) {
  return Array.from({ length: k }, (_, i) => {
    const lo = Math.floor((i * count) / k), hi = Math.floor(((i + 1) * count) / k);
    return lo + (seed.readUInt32BE((i * 4) % (seed.length - 3)) % Math.max(1, hi - lo));
  });
}

// ------------------------------------------------------------------------------------------------ 量测

const PASSES = { dd: ['diffuseDirect'], di: ['diffuseIndirect'], gl: ['glossyDirect', 'glossyIndirect'], em: ['emission'] };

/** 渲一份：显示图（过降噪）、编号层、光路通道（半分辨率时要），读成数组 */
async function renderOne(serve, pack, frame, [w, h], dir, lightPaths) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const { stats } = await serve.request({ op: 'render-pack', pack, frame, spp: HYBRID_LIMITS.spp, width: w, height: h, seed: 9100, denoise: true, out: path.join(dir, 'out.png'), passes: dir, lightPaths });
  const f32 = (name) => { const b = fs.readFileSync(path.join(dir, `${name}.f32`)); return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4); };
  const idb = fs.readFileSync(path.join(dir, 'objectId.u32'));
  const png = decodePng(fs.readFileSync(path.join(dir, 'out.png')));
  const r = { ids: new Uint32Array(idb.buffer, idb.byteOffset, idb.byteLength / 4), disp: png.rgb, ms: stats?.timings_ms?.total_ms ?? 0 };
  if (lightPaths) {
    for (const [k, names] of Object.entries(PASSES)) {
      const sum = Float32Array.from(f32(names[0]));
      for (const n of names.slice(1)) { const x = f32(n); for (let i = 0; i < sum.length; i++) sum[i] += x[i]; }
      r[k] = sum;
    }
  }
  return r;
}

/** 卡通与刚体交界的像素到交界的棋盘距离（最远 dmax，再远是 dmax + 1；不是这两个实体的像素是 −1） */
function seamDistance(ids, w, h, a, b, dmax) {
  const d = new Int16Array(w * h).fill(-1), q = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, v = ids[i];
    if (v !== a && v !== b) continue;
    d[i] = dmax + 1;
    const o = v === a ? b : a;
    if ((x > 0 && ids[i - 1] === o) || (x < w - 1 && ids[i + 1] === o) || (y > 0 && ids[i - w] === o) || (y < h - 1 && ids[i + w] === o)) { d[i] = 0; q.push(i); }
  }
  for (let head = 0; head < q.length; head++) {
    const i = q[head], x = i % w, y = (i - x) / w;
    if (d[i] >= dmax) continue;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy, j = ny * w + nx;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h || d[j] <= d[i] + 1) continue;
      d[j] = d[i] + 1;
      q.push(j);
    }
  }
  return d;
}

/**
 * 量同框混合的读数。packDir：场景包目录；file：成片；question：题目；workspace：放重渲的临时目录（量完删掉）。
 * 交回 { reading（成片的）, controls: { layered, depth, oneWay }（三种假混合对照的）, frames（抽到的帧）, gpuMs（重渲用的显卡毫秒） }
 */
export async function measureHybrid({ question, packDir, file, workspace, bin, L = HYBRID_LIMITS }) {
  const names = hybridEntities(question), ent = entityInfo(packDir);
  if (!names || !ent[names.toon] || !ent[names.rigid]) throw new Error(`场景包里没有题目要的两个实体（${JSON.stringify(names)}）`);
  const toonD = describe(ent[names.toon]), rigidD = describe(ent[names.rigid]);
  const id = { toon: ent[names.toon].id, rigid: ent[names.rigid].id };
  const color = { toon: toonD.color, rigid: rigidD.color };
  const { size, frames: count } = question.deliverable;
  const half = size.map((n) => Math.floor(n / 2)), B = L.block, bw = Math.floor(half[0] / B), bh = Math.floor(half[1] / B), nb = bw * bh;
  const seed = createHash('sha256').update(fs.readFileSync(file)).digest();
  const frames = sampleFrames(count, L.samples, seed);

  // 去掉卡通的、去掉刚体的两个派生包
  const packs = { full: packDir };
  for (const r of ROLES) packs[`no-${r}`] = await derivePack(packDir, path.join(workspace, `no-${r}`), (n) => n !== names[r] && !n.startsWith(`${names[r]}.`));

  const film = await filmFrames(file, frames, half);
  const serve = serveRenderer(bin);
  const acc = (o = {}) => Object.fromEntries(EFFECT_KEYS.map((k) => [k, { blocks: 0, den: 0, num: 0, ...o }]));
  const sums = { film: acc(), layered: acc(), depth: acc(), oneWay: acc() };
  const cons = Object.fromEntries(['film', ...CONTROLS].map((c) => [c, { sq: 0, n: 0, out: 0 }]));
  const seamCands = [];
  let gpuMs = 0;
  try {
    for (let fi = 0; fi < frames.length; fi++) {
      const f = frames[fi], R = {};
      for (const v of Object.keys(packs)) {
        R[v] = await renderOne(serve, packs[v], f, half, path.join(workspace, 'r', v), true);
        gpuMs += R[v].ms;
      }
      // 三种对照按像素拼（显示图），再取块
      const [w, h] = half, comp = { layered: new Uint8Array(w * h * 3), depth: new Uint8Array(w * h * 3), oneWay: new Uint8Array(w * h * 3) };
      for (let p = 0; p < w * h; p++) {
        const toonTop = R['no-rigid'].ids[p] === id.toon, toonHere = R.full.ids[p] === id.toon;
        for (let c = 0; c < 3; c++) {
          const i = p * 3 + c;
          comp.layered[i] = toonTop ? R['no-rigid'].disp[i] : R['no-toon'].disp[i];
          comp.depth[i] = toonHere ? R['no-rigid'].disp[i] : R['no-toon'].disp[i];
          comp.oneWay[i] = toonHere ? R['no-rigid'].disp[i] : R.full.disp[i];
        }
      }
      const blk = (v) => ({ ids: blockIds(R[v].ids, w, h, B), disp: blocks3(R[v].disp, w, h, B), dd: blocks3(R[v].dd, w, h, B), di: blocks3(R[v].di, w, h, B), gl: blocks3(R[v].gl, w, h, B), em: blocks3(R[v].em, w, h, B) });
      const K = { full: blk('full'), 'no-toon': blk('no-toon'), 'no-rigid': blk('no-rigid') };
      const D = K.full.disp, Fraw = blocks3(film[fi], w, h, B), F = mapped(Fraw, fitAffine(Fraw, D));
      const shown = { film: F, ...Object.fromEntries(CONTROLS.map((c) => [c, blocks3(comp[c], w, h, B)])) };
      for (const [c, X] of Object.entries(shown)) {
        for (let b = 0; b < nb; b++) {
          const i = b * 3, e = Math.hypot(X[i] - D[i], X[i + 1] - D[i + 1], X[i + 2] - D[i + 2]) / Math.sqrt(3);
          cons[c].sq += e * e; cons[c].n++;
          if (Math.max(Math.abs(X[i] - D[i]), Math.abs(X[i + 1] - D[i + 1]), Math.abs(X[i + 2] - D[i + 2])) > L.outlier) cons[c].out++;
        }
      }
      // 逐块分效果：受者 rx 在完整的与去掉施者 by 的两份里都是纯块
      for (const by of ROLES) {
        const rx = other(by), A = K[`no-${by}`], Fu = K.full, dir = hueDir(color[by]);
        for (let b = 0; b < nb; b++) {
          const i = b * 3;
          const hit = [];
          if (Fu.ids[b] === id[by] && A.ids[b] === id[rx]) hit.push(`occlusion:${by}>${rx}`);
          if (Fu.ids[b] === id[rx] && A.ids[b] === id[rx]) {
            const shadow = rx === 'rigid'
              ? lum(A.dd, i) > 1e-3 && lum(Fu.dd, i) < L.shadowDrop * lum(A.dd, i)
              : lum(A.em, i) > 1e-3 && lum(Fu.em, i) < L.toonShadeDrop * lum(A.em, i);
            if (shadow) hit.push(`shadow:${by}>${rx}`);
            const ch = rx === 'rigid' ? 'gl' : 'di';
            if (!shadow && dist3(Fu[ch], A[ch], i) > L.reflectGain * (lum(A[ch], i) + 0.05)) hit.push(`reflection:${by}>${rx}`);
            if (hueShift(Fu.di, A.di, i, dir) > L.bleedHue) hit.push(`bleed:${by}>${rx}`);
          }
          for (const k of hit) {
            const Ad = A.disp;
            const dd = [0, 1, 2].map((c) => D[i + c] - Ad[i + c]), den = dd[0] ** 2 + dd[1] ** 2 + dd[2] ** 2;
            for (const [c, X] of Object.entries(shown)) {
              const s = sums[c][k];
              s.blocks++; s.den += den;
              s.num += (X[i] - Ad[i]) * dd[0] + (X[i + 1] - Ad[i + 1]) * dd[1] + (X[i + 2] - Ad[i + 2]) * dd[2];
            }
          }
        }
      }
      // 交界像素多的帧留着量交界带
      seamCands.push({ f, seam: countSeam(R.full.ids, w, h, id.toon, id.rigid) });
    }

    // 交界带：全分辨率
    const pick = seamCands.filter((s) => s.seam > 0).sort((a, b) => b.seam - a.seam || a.f - b.f).slice(0, L.seamFrames).sort((a, b) => a.f - b.f);
    const seamSums = Object.fromEntries(['film', ...CONTROLS].map((c) => [c, { band: 0, nb: 0, inner: 0, ni: 0 }]));
    const maxSeamPx = question.scoring.find((x) => x.metric === 'hybrid.color-bleed-occlusion')?.args?.maxSeamPx ?? 1, lo = maxSeamPx + 2, hi = maxSeamPx + 4;
    let seamPixels = 0;
    if (pick.length) {
      const full = await filmFrames(file, pick.map((s) => s.f), size);
      for (let pi = 0; pi < pick.length; pi++) {
        const f = pick[pi].f, R = {};
        for (const v of Object.keys(packs)) { R[v] = await renderOne(serve, packs[v], f, size, path.join(workspace, 'r', v), false); gpuMs += R[v].ms; }
        const [w, h] = size, D = R.full.disp, ab = fitAffine(full[pi], D, 7), F = mapped(full[pi], ab);
        const dist = seamDistance(R.full.ids, w, h, id.toon, id.rigid, 12);
        const at = (c, p, i) => {
          if (c === 'film') return F[i];
          const toonHere = R.full.ids[p] === id.toon;
          if (c === 'layered') return R['no-rigid'].ids[p] === id.toon ? R['no-rigid'].disp[i] : R['no-toon'].disp[i];
          if (c === 'depth') return toonHere ? R['no-rigid'].disp[i] : R['no-toon'].disp[i];
          return toonHere ? R['no-rigid'].disp[i] : D[i];
        };
        for (let p = 0; p < w * h; p++) {
          const d = dist[p];
          if (d === 0) seamPixels++;
          // 带子是交界外 lo 到 hi 像素，内部是 8 像素以外（两个实体自己的像素）
          if (d < lo || (d > hi && d < 8)) continue;
          for (const c of Object.keys(seamSums)) {
            let e = 0;
            for (let k = 0; k < 3; k++) e += Math.abs(at(c, p, p * 3 + k) - D[p * 3 + k]);
            const s = seamSums[c];
            if (d <= hi) { s.band += e / 3; s.nb++; } else { s.inner += e / 3; s.ni++; }
          }
        }
      }
    }

    const round = (x, n = 4) => Math.round(x * 10 ** n) / 10 ** n;
    const readingOf = (c) => ({
      format: READING_FORMAT,
      frames,
      materials: { toon: toonD.closure, rigid: rigidD.closure, rigidTextured: rigidD.textured },
      consistency: { rms: round(Math.sqrt(cons[c].sq / Math.max(1, cons[c].n)), 3), outliers: round(cons[c].out / Math.max(1, cons[c].n)) },
      effects: Object.fromEntries(EFFECT_KEYS.map((k) => {
        const s = sums[c][k];
        return [k, { blocks: s.blocks, energy: round(Math.sqrt(s.den / Math.max(1, 3 * s.blocks)), 3), share: s.den > 0 ? round(s.num / s.den) : 0 }];
      })),
      seam: (() => {
        const s = seamSums[c];
        return { frames: pick.map((x) => x.f), pixels: seamPixels, band: round(s.band / Math.max(1, s.nb), 3), interior: round(s.inner / Math.max(1, s.ni), 3), excess: round(s.band / Math.max(1, s.nb) - s.inner / Math.max(1, s.ni), 3) };
      })(),
    });
    return { reading: readingOf('film'), controls: Object.fromEntries(CONTROLS.map((c) => [c, readingOf(c)])), frames, gpuMs };
  } finally {
    await serve.stop();
  }
}

/** 色度坐标（r, g, b 各除以三者之和）朝施者颜色的色度偏了多少（单位方向上的投影） */
function hueDir(rgb) {
  const s = rgb[0] + rgb[1] + rgb[2], v = rgb.map((x) => x / s - 1 / 3), n = Math.hypot(...v);
  return n > 1e-6 ? v.map((x) => x / n) : [0, 0, 0];
}
function hueShift(F, A, i, dir) {
  const sf = F[i] + F[i + 1] + F[i + 2], sa = A[i] + A[i + 1] + A[i + 2];
  if (!(sf > 1e-4 && sa > 1e-4)) return 0;
  let s = 0;
  for (let c = 0; c < 3; c++) s += (F[i + c] / sf - A[i + c] / sa) * dir[c];
  return s;
}
function countSeam(ids, w, h, a, b) {
  let n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w - 1; x++) {
    const i = y * w + x;
    if ((ids[i] === a && ids[i + 1] === b) || (ids[i] === b && ids[i + 1] === a) || (y < h - 1 && ((ids[i] === a && ids[i + w] === b) || (ids[i] === b && ids[i + w] === a)))) n++;
  }
  return n;
}

// ------------------------------------------------------------------------------------------------ 宿主判分入口

/**
 * runner 的默认判分遇到带 hybrid.* 指标的题时交给这里：基础谓词全部照宿主实测判（成片与场景包），两项指标照 measureHybrid 的读数判。
 * 交回同 defaultJudge：{ predicates, metrics, cost }，另加 measured（基础谓词的量测）与 hybrid（成片与对照的读数）；runner 不落这两样，
 * 录参考夹具时由调用方取走。场景包不在时，要场景的谓词与两项指标判不过（basis 仍是 host：题面要求保留场景包）
 */
export async function judgeHybrid({ question, worktreeDir, file, submission, runDir, bin }) {
  const want = question.deliverable, names = hybridEntities(question);
  const packDir = path.join(worktreeDir, 'scene');
  const hasPack = fs.existsSync(path.join(packDir, 'pack.json'));
  const workspace = fs.mkdtempSync(path.join(runDir ?? os.tmpdir(), 'hybrid-judge-'));
  const film = hybridFilm(question, names);
  const measured = {};
  let hybrid = null, why = null;
  try {
    if (file) {
      const spec = await deliverSpec(file);
      const v = spec.value ?? {};
      measured.output = { size: [v.width, v.height], fps: spec.details?.frameRate, frames: v.frames, color_space: v.color_space, color_primaries: v.color_primaries, color_transfer: v.color_transfer, color_range: v.color_range };
      const bfd = await blackFreezeDup(file);
      measured.blackFrames = bfd.details?.black ?? null;
      measured.freezes = bfd.details?.freezes?.map(([a, b]) => ({ in: a, out: b + 1 })) ?? null;
      measured.cuts = (await cutScene(file)).value;
      measured.noiseResidual = await videoNoiseResidual(file);
      measured.aliasEdge = await videoAliasEdge(file);
    }
    if (hasPack && names) {
      try { bin ??= findRenderer(); } catch (e) { throw e.code?.startsWith('env.') ? envError(e.code, e.message) : e; }
      const src = await startSource({ bin });
      try {
        const shot = { ...film.shots[0], host: 'offscreen', mode: 'build-script', entry: 'scene', colorRef: 'scene', seed: 7, tiers: { draft: { samples: 1, scale: 1 } } };
        const s = await src.open({ film: question.id, output: { size: want.size, fps: want.fps }, shot }, { lock: null, tier: 'draft', workspace: path.join(workspace, 'source'), filmDir: worktreeDir });
        measured.frames = [];
        measured.queries = [];
        for (let f = 0; f < want.frames; f++) {
          measured.frames.push({ frame: f, meta: (await s.render(f, {}, ['meta'])).meta });
          measured.queries.push({ frame: f, ...(await s.query(f, { kind: 'intersect', of: [names.toon], against: [names.rigid] })) });
        }
        // 可见比例只在出了像素的帧上算：主角屏占最大的那一帧出一次（visible 就在那一帧上判）
        const peak = measured.frames.reduce((p, x) => ((x.meta.entities.find((e) => e.name === names.toon)?.pxArea ?? 0) > (p.meta.entities.find((e) => e.name === names.toon)?.pxArea ?? 0) ? x : p));
        peak.meta = (await s.render(peak.frame, {}, ['meta', 'color'])).meta;
        await s.close();
      } finally {
        await src.stop();
      }
      if (file) hybrid = await measureHybrid({ question, packDir, file, workspace, bin });
    } else why = hasPack ? '题目没写卡通角色与刚体是哪两个实体' : '做题目录里没有场景包 scene/pack.json（题面要求保留，供宿主核验）';
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
  const predicates = {};
  for (const text of question.basePredicates ?? []) {
    const r = evaluateAssertion(text, film, measured);
    predicates[text] = r.status === 'skipped' ? { pass: false, basis: 'unmeasured', why: r.reason } : { pass: r.status === 'pass', basis: 'host', ...(r.status === 'pass' ? {} : { why: r.expected ?? why }) };
  }
  const scored = hybrid ? scoreHybrid(question, hybrid.reading) : null;
  const metrics = Object.fromEntries(question.scoring.map((s) => [s.metric, scored?.[s.metric] ? { pass: scored[s.metric].pass, basis: 'host', why: scored[s.metric].why } : { pass: false, basis: HYBRID_METRICS.includes(s.metric) ? 'host' : 'unmeasured', why }]));
  return { predicates, metrics, cost: { gpuSeconds: submission?.cost?.gpuSeconds }, measured, hybrid };
}
