#!/usr/bin/env node
// 夜间加锁重建与串行流水线核验入口（tools/nightly/rebuild.mjs）：
// 1. 终渲探针：启动真实页面宿主（beiming/host/page/host.mjs），对仓库带锁基准探针样片执行两次独立完整渲染，
//    调用 beiming/verify/controllability.mjs 的 runRebuildTest 逐帧逐位核对哈希；
// 2. 已发布作品基线/全量重建：读取 beiming/sources/legacy-page/baselines/published-baselines.json（beiming-10s / chendu / du），
//    在 Mac 上执行逐字节哈希校验，在 Linux Vulkan / RTX 5090 上同时执行同机逐字节哈希与标定跨后端容差门校验；
// 3. 2 小时预算与轮跑一半治理：按 nightlyBudget.maxWallSec（7200s）与 splitHalfPolicy（alternate-half-nightly），
//    超 2 小时或显式启用 --split-half 时按日奇偶确定性轮跑一半并在报告里明示覆盖集与次日待跑集；
// 4. 串行流水线报告与看板可控栏接入：输出结构化 JSON + Markdown 每日报告、controllability.jsonl 与 board-controllability.json
//    （支持 --board-out 直出看板），任一阻断项红灯必返回非零退出码并置顶告警。
// 无头浏览器缺失或无法启动时直接 exit 3；时间轴缺口、锁不合规、哈希/容差失配、预算超限或任一阻断阶段红灯时 exit 1，绝不假绿。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { commandEnvelope, isMain, scanArgv } from '../lib/cli.mjs';
import { readFilmDocument } from '../lib/film-json.mjs';
import {
  DEFAULT_BASELINES_FILE,
  DEFAULT_NIGHTLY_MAX_WALL_SEC,
  isCalendarDate,
  loadPublishedBaselines,
  planNightlyWorkSchedule,
  resolveBackendProfile,
  runPublishedWorksRebuild,
} from './published.mjs';
import {
  buildBoardControllabilityPayload,
  buildSerialPipelineReport,
  collectBlockingAlerts,
  normalizeExternalStageResults,
  renderNightlyMarkdownReport,
  sanitizePublicPath,
} from './report.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
export const NIGHTLY_REBUILD_FORMAT = 'nightly-rebuild-report/0.1';
export const DEFAULT_FRAMES = 6;

const HELP = `北冥夜间加锁重建与串行流水线核验入口

用法：node tools/nightly/rebuild.mjs [选项]

选项：
  --out <目录>                  输出结构化重建报告的目录（默认 out/nightly-rebuild）
  --frames <N>                  探针样片抽检或完整渲染的总帧数（正整数，默认 6；最大为样片总帧数 107）
  --date <YYYY-MM-DD>           夜间作业日历日期（用于奇偶日轮跑一半调度与看板日期，默认 UTC 当天）
  --split-half                  强制启用 alternate-half-nightly 奇偶日轮跑一半策略
  --no-split-half               强制禁用轮跑一半（即使预估耗时超 2 小时）
  --max-wall-sec <秒>           覆盖夜间预算上限（正数，默认读取基线 nightlyBudget.maxWallSec=7200）
  --published-mode <模式>       已发布作品渲染范围：keyframes（默认，关键帧）| full（全量帧）
  --published-2x                已发布作品强制执行同机 2 遍独立渲染逐字节一致校验
  --backend <口径>              后端口径：auto（默认）| mac-metal | linux-vulkan-5090
  --works <列表>                限定已发布作品（逗号分隔，如 beiming-10s,du）
  --baselines <文件>            指定 published-baselines.json 路径
  --reference-dir <目录>        跨后端实算参考帧 PNG 目录（<作品>/<帧号>.png，供 5090 实算容差门）
  --probe-only                  仅跑加锁探针样片重建，跳过已发布作品核验
  --stage-results <文件>        注入上游串行阶段结果 JSON（全量集成测试/小卷等），阻断项红灯即失败
  --run-pipeline                在本进程内按串行顺序执行 5 阶段流水线（集成测试→小卷→终渲→作品重建→实验室汇总）
  --board-out <目录>            直接将本次夜间可控栏结果写入看板目录（board.json / history.json / index.html）
  --json                        标准输出打印 JSON 报告
  --help, -h                    打印本帮助信息

退出码：0 全部通过；1 锁不合规、哈希/容差失配、预算超限或任一阻断阶段红灯；2 命令行参数错误；3 无头浏览器缺失或无法启动`;

const isPlainObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const round = (v, digits = 4) => Math.round(v * 10 ** digits) / 10 ** digits;

const loadRepoModule = (...segments) => {
  const target = path.join(REPO, ...segments);
  return import(pathToFileURL(target).href);
};

let contractsPromise = null;
function getContractValidator() {
  contractsPromise ??= loadRepoModule('beiming', 'kernel', 'contracts', 'validate.mjs').then((m) => m.loadContracts());
  return contractsPromise;
}

const N = '[^\\s，]+';
const NOT_PINNED_NON_RENDERING = Object.fromEntries(Object.entries({
  LK1: [`片子描述里有 ${N}，cards 里没有它绑的 ${N}`],
  LK8: [`predicates\\.base 引用了 ${N}，templates 里没有 ${N}`],
  LK9: [`style\\.view\\.scene 是 ${N}，view 里没有这个键`],
  LK10: ['片子描述有叠加层，cards 里没有 two-d\\.overlay'],
  D3: [`镜头 ${N} 的 ${N} 在锁文件 cards 里没有`, `资产 ${N} 在锁文件 assets 里没有`],
}).map(([id, list]) => [id, new RegExp(`^(?:${list.join('|')})$`)]));
const LK4_TOP_LEVEL_MISSING = /^镜头 ([^\s，]+) 的帧源 ([^\s，]+) 不在 sources 里$/;

function assetClashes(film, lock) {
  const stem = (ref) => ref.slice(0, ref.lastIndexOf('@') + 1);
  const pinned = Object.keys(lock.assets ?? {});
  return [...new Set([...(film.shots ?? []).flatMap((s) => Object.values(s.assets ?? {})), ...Object.values(film.assets ?? {})])]
    .filter((ref) => !pinned.includes(ref))
    .flatMap((ref) => pinned.filter((key) => stem(key) === stem(ref)).map((key) => `D3 资产 ${ref} 在锁里钉的是另一个版本 ${key}`));
}

function isAllowedPartialLockFinding(id, msg, film, allowPartialLock) {
  if (!allowPartialLock) return false;
  if (id === 'LK4') {
    // 绝不放行任何实际渲染源（renderingOf(shot)）缺失；仅允许带独立 renderer 的镜头顶层非出帧源缺失
    const m = LK4_TOP_LEVEL_MISSING.exec(msg);
    if (!m) return false;
    const shot = (film.shots ?? []).find((s) => s.id === m[1]);
    return Boolean(shot?.renderer && shot.source === m[2] && shot.renderer.source !== m[2]);
  }
  return Boolean(NOT_PINNED_NON_RENDERING[id]?.test(msg));
}

function loadRawProbeFixtures({ film: baseFilm, lock: baseLock } = {}) {
  const fixturesDir = path.join(REPO, 'beiming', 'kernel', 'conformance', 'fixtures');
  let rawFilm;
  let rawLock;
  try {
    rawFilm = baseFilm ?? readFilmDocument(path.join(fixturesDir, 'film.json')).value;
    rawLock = baseLock ?? JSON.parse(fs.readFileSync(path.join(fixturesDir, 'lock.json'), 'utf8'));
  } catch (e) {
    throw Object.assign(new Error(`无法读取或解析探针样片与锁文件：${e.message}`), {
      code: 'rebuild.fixture-load-error',
      exitCode: 1,
    });
  }
  return { rawFilm, rawLock, fixturesDir };
}

function assertRawFilmTimeline(rawFilm) {
  if (!isPlainObj(rawFilm) || rawFilm.format !== 'film/3.0') {
    throw Object.assign(new Error('原始片子描述不是合法的 film/3.0 对象'), {
      code: 'rebuild.invalid-source-film',
      exitCode: 1,
    });
  }
  const total = rawFilm.output?.frames;
  if (!Number.isInteger(total) || total < 1) {
    throw Object.assign(new Error(`原始片子描述的 output.frames 非法：${String(total)}`), {
      code: 'rebuild.invalid-source-film',
      exitCode: 1,
    });
  }
  const shots = rawFilm.shots;
  if (!Array.isArray(shots) || shots.length === 0) {
    throw Object.assign(new Error('原始片子描述缺少镜头列表'), {
      code: 'rebuild.invalid-source-film',
      exitCode: 1,
    });
  }
  const errors = [];
  if (shots[0]?.in !== 0) {
    errors.push(`第一个镜头 ${shots[0]?.id ?? '#0'} 的 in 是 ${shots[0]?.in}，不是 0`);
  }
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    if (!Number.isInteger(s?.in) || !Number.isInteger(s?.out) || !(s.in < s.out)) {
      errors.push(`镜头 ${s?.id ?? `#${i}`} 的 in ${s?.in} 不小于 out ${s?.out}`);
    }
    if (i > 0 && s?.in !== shots[i - 1]?.out) {
      errors.push(`镜头 ${s?.id ?? `#${i}`} 的 in 是 ${s?.in}，前一个镜头的 out 是 ${shots[i - 1]?.out}`);
    }
  }
  const last = shots.at(-1);
  if (last?.out !== total) {
    errors.push(`最后一个镜头 ${last?.id ?? ''} 的 out 是 ${last?.out}，output.frames 是 ${total}`);
  }
  if (errors.length > 0) {
    throw Object.assign(new Error(`原始片子描述时间轴不合 film/3.0 契约：${errors.join('；')}`), {
      code: 'rebuild.invalid-source-film',
      exitCode: 1,
    });
  }
}

/**
 * 读取并按指定帧数裁剪仓库锁定的探针样片与锁文件（beiming/kernel/conformance/fixtures/{film,lock}.json）。
 * 裁剪前先校验原始全量时间轴（起点、连续性、无缺口/重叠、总帧数边界），避免抽样改写掩盖原始缺口。
 */
export function prepareLockedProbeFilm({
  film: baseFilm,
  lock: baseLock,
  frames = DEFAULT_FRAMES,
  size = null,
} = {}) {
  const { rawFilm, rawLock, fixturesDir } = loadRawProbeFixtures({ film: baseFilm, lock: baseLock });
  const maxFrames = Number.isInteger(rawFilm?.output?.frames) && rawFilm.output.frames > 0
    ? rawFilm.output.frames
    : 107;

  if (!Number.isInteger(frames) || frames < 1 || frames > maxFrames) {
    throw Object.assign(
      new RangeError(`frames 必须是 1 到 ${maxFrames} 之间的整数，收到 ${String(frames)}`),
      { code: 'usage.invalid-frames', exitCode: 2 },
    );
  }

  assertRawFilmTimeline(rawFilm);

  const film = structuredClone(rawFilm);
  const lock = structuredClone(rawLock);

  if (frames === maxFrames && !size) {
    return { film, lock, fixturesDir };
  }

  film.output = {
    ...film.output,
    size: size ?? (frames < maxFrames ? [160, 90] : film.output.size),
    frames,
  };

  if (frames < film.shots.length) {
    const keptShots = film.shots.slice(0, frames);
    const keptIds = new Set(keptShots.map((s) => s.id));
    keptShots.forEach((shot, idx) => {
      shot.in = idx;
      shot.out = idx + 1;
    });
    film.shots = keptShots;
    film.events = (film.events ?? [])
      .filter((e) => keptIds.has(e.shot))
      .map((e) => {
        const shot = keptShots.find((s) => s.id === e.shot);
        return { ...e, frame: shot.in };
      });
    for (const key of Object.keys(lock.seeds ?? {})) {
      if (key !== 'film' && !keptIds.has(key)) delete lock.seeds[key];
    }
    for (const key of Object.keys(lock.shots ?? {})) {
      if (!keptIds.has(key)) delete lock.shots[key];
    }
  } else {
    const count = film.shots.length;
    film.shots.forEach((shot, idx) => {
      shot.in = Math.floor((idx * frames) / count);
      shot.out = Math.floor(((idx + 1) * frames) / count);
    });
    film.events = (film.events ?? []).map((e) => {
      const shot = film.shots.find((s) => s.id === e.shot);
      if (!shot) return e;
      const mid = shot.in + Math.floor((shot.out - shot.in) / 2);
      return { ...e, frame: Math.min(shot.out - 1, Math.max(shot.in, mid)) };
    });
  }

  return { film, lock, fixturesDir };
}

async function validateSourceFilmAndLock(rawFilm, rawLock, { allowPartialLock, renderingOf }) {
  const { validate } = await getContractValidator();
  const { checks: filmChecks } = await loadRepoModule('beiming', 'kernel', 'contracts', 'film', 'check.mjs');

  if (!isPlainObj(rawFilm) || rawFilm.format !== 'film/3.0') {
    throw Object.assign(new Error('原始片子描述不是合法的 film/3.0 对象'), {
      code: 'rebuild.invalid-source-film',
      exitCode: 1,
    });
  }
  const filmVerdict = validate(rawFilm);
  const filmErrors = [...filmVerdict.schemaErrors, ...Object.values(filmVerdict.violations).flat()];
  if (filmErrors.length > 0) {
    throw Object.assign(new Error(`原始片子描述不合 film/3.0 契约：${filmErrors.join('；')}`), {
      code: 'rebuild.invalid-source-film',
      exitCode: 1,
    });
  }

  if (!isPlainObj(rawLock) || rawLock.format !== 'lock/1.0') {
    throw Object.assign(new Error('锁文件不是合法的 lock/1.0 对象'), {
      code: 'rebuild.invalid-lock',
      exitCode: 1,
    });
  }
  const lockVerdict = validate(rawLock);
  const lockErrors = [...lockVerdict.schemaErrors, ...Object.values(lockVerdict.violations).flat()];
  if (lockErrors.length > 0) {
    throw Object.assign(new Error(`锁文件不合 lock/1.0 契约：${lockErrors.join('；')}`), {
      code: 'rebuild.invalid-lock',
      exitCode: 1,
    });
  }

  // 逐镜头核验实际渲染源（renderingOf(shot)）必须全部在 lock.sources 中锁定且宿主一致，禁止以 allowPartialLock 放行
  const rendererLockErrors = [];
  for (const shot of rawFilm.shots) {
    const effective = renderingOf(shot);
    const srcName = effective?.source;
    const expectedHost = effective?.host;
    const pinned = isPlainObj(rawLock.sources) && Object.hasOwn(rawLock.sources, srcName) ? rawLock.sources[srcName] : null;
    if (!pinned) {
      rendererLockErrors.push(`LK4 镜头 ${shot.id} 的实际渲染源 ${srcName} 不在 lock.sources 中`);
    } else if (pinned.host !== expectedHost) {
      rendererLockErrors.push(`LK4 镜头 ${shot.id} 的实际渲染源 ${srcName} 宿主是 ${expectedHost}，lock.sources.${srcName} 锁的是 ${pinned.host}`);
    }
  }
  if (rendererLockErrors.length > 0) {
    throw Object.assign(new Error(`锁文件缺少实际渲染源版本锁：${rendererLockErrors.join('；')}`), {
      code: 'rebuild.missing-renderer-source-lock',
      exitCode: 1,
    });
  }

  // 在抽样裁剪前先对原始 (rawFilm, rawLock) 做完整跨文件核对
  const cross = validate({ format: 'lock-check/0.1', lock: rawLock, film: rawFilm });
  const found = Object.entries({
    ...cross.violations,
    D3: filmChecks.D3({ format: 'film-check/0.1', film: rawFilm, lock: rawLock }),
  }).flatMap(([id, list]) => list.map((m) => [id, m]));
  const fatal = [
    ...cross.schemaErrors,
    ...found.filter(([id, m]) => !isAllowedPartialLockFinding(id, m, rawFilm, allowPartialLock)).map(([id, m]) => `${id} ${m}`),
    ...assetClashes(rawFilm, rawLock),
  ];
  if (fatal.length > 0) {
    throw Object.assign(new Error(`原始锁和片子描述对不上：${fatal.join('；')}`), {
      code: 'rebuild.lock-mismatch',
      exitCode: 1,
    });
  }
}

async function renderFilmOnPageHost({ source, film, lock, filmDir, shotInput }) {
  if (source?.caps?.id) {
    const pinned = isPlainObj(lock?.sources) && Object.hasOwn(lock.sources, source.caps.id) ? lock.sources[source.caps.id] : null;
    if (!pinned) {
      throw Object.assign(new Error(`页面宿主帧源 ${source.caps.id} 未在 lock.sources 中锁定`), {
        code: 'rebuild.missing-renderer-source-lock',
      });
    }
    if (pinned.host !== source.caps.host || pinned.version !== source.caps.version) {
      throw Object.assign(
        new Error(`页面宿主帧源 ${source.caps.id}@${source.caps.version}/${source.caps.host} 与锁 ${pinned.version}/${pinned.host} 不一致`),
        { code: 'rebuild.renderer-source-mismatch' },
      );
    }
  }
  const workspace = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'beiming-nightly-rebuild-'));
  try {
    const frames = [];
    const deliverables = {};
    for (const shot of film.shots) {
      const shotWorkspace = path.join(workspace, shot.id);
      const session = await source.open(shotInput(film, shot.id), {
        lock,
        tier: 'final',
        workspace: shotWorkspace,
        filmDir,
      });
      try {
        for (let f = shot.in; f < shot.out; f++) {
          const rendered = await session.render(f - shot.in, {}, ['color']);
          const { color } = rendered.layers;
          const bytes = await fs.promises.readFile(path.join(shotWorkspace, color.file));
          const floatColor = new Float32Array(
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
          );
          frames.push({
            frame: f,
            shot: shot.id,
            width: color.shape[1],
            height: color.shape[0],
            channels: color.shape[2],
            color: floatColor,
          });
          deliverables[`${shot.id}/f${String(f).padStart(4, '0')}.color.f32`] = color.hash;
        }
      } finally {
        await session.close();
      }
    }
    return { frames, deliverables };
  } finally {
    await fs.promises.rm(workspace, { recursive: true, force: true });
  }
}

function cloneFrame(frame) {
  const Ctor = frame?.color?.constructor;
  const colorCopy = ArrayBuffer.isView(frame?.color)
    ? new Ctor(frame.color.buffer.slice(frame.color.byteOffset, frame.color.byteOffset + frame.color.byteLength))
    : Array.isArray(frame?.color)
      ? [...frame.color]
      : frame?.color;
  return { ...frame, color: colorCopy };
}

async function runSerialCommandStage(stageId, { stageRunners, repoRoot }) {
  const t0 = Date.now();
  if (typeof stageRunners?.[stageId] === 'function') {
    try {
      const res = await stageRunners[stageId]();
      const ok = Boolean(res?.ok);
      const status = res?.status ?? (ok ? 'pass' : 'fail');
      return {
        id: stageId,
        status,
        ok: status === 'pass' ? true : (status === 'fail' || status === 'error') ? false : null,
        wallMs: typeof res?.wallMs === 'number' ? Math.round(res.wallMs) : Date.now() - t0,
        summary: res?.summary ?? (ok ? '通过' : '未通过'),
        command: res?.command,
        error: ok ? null : (res?.error ?? { code: `stage.${stageId}.failed`, message: res?.summary ?? `阶段 ${stageId} 未通过` }),
      };
    } catch (e) {
      return {
        id: stageId,
        status: 'error',
        ok: false,
        wallMs: Date.now() - t0,
        summary: e.message,
        error: { code: e.code ?? `stage.${stageId}.error`, message: e.message },
      };
    }
  }

  const commandArgs = stageId === 'integration-tests'
    ? [path.join(repoRoot, 'tools/run-tests.mjs'), '--json']
    : [path.join(repoRoot, 'beiming/bench/exam.mjs'), '--json'];
  const displayCmd = stageId === 'integration-tests'
    ? 'node tools/run-tests.mjs --json'
    : 'node beiming/bench/exam.mjs --json';
  const r = spawnSync(process.execPath, commandArgs, {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 30 * 60 * 1000,
    maxBuffer: 32 * 1024 * 1024,
  });
  const ok = !r.error && r.status === 0;
  const wallMs = Date.now() - t0;
  return {
    id: stageId,
    status: r.error ? 'error' : ok ? 'pass' : 'fail',
    ok,
    wallMs,
    command: displayCmd,
    summary: ok
      ? `串行执行通过（${(wallMs / 1000).toFixed(2)}s）`
      : `串行执行失败（exit ${r.status ?? 'error'}）`,
    error: ok
      ? null
      : {
          code: `stage.${stageId}.failed`,
          message: r.error ? r.error.message : `命令 ${displayCmd} 返回非零退出码 ${r.status}`,
        },
  };
}

/** 将夜间重建结果直接发布到看板目录（board.json / history.json / index.html）。 */
async function publishNightlyToBoardDir(boardOutDir, { date, boardControllability }) {
  const boardMod = await loadRepoModule('beiming', 'bench', 'board.mjs');
  const { withFileLock } = await loadRepoModule('beiming', 'jobs', 'ledger.mjs');
  const { listRegularTargets, publishFilesAtomic } = await loadRepoModule('beiming', 'bench', 'publish.mjs');
  fs.mkdirSync(boardOutDir, { recursive: true });
  return withFileLock(path.join(boardOutDir, 'history.json'), (locked) => {
    const historyFile = locked();
    const dir = path.dirname(historyFile);
    const names = ['board.json', 'index.html', 'history.json'];
    const existing = listRegularTargets(dir, names, () => {
      throw new TypeError('看板输出目标必须是普通文件');
    });
    const history = existing.includes('history.json')
      ? JSON.parse(fs.readFileSync(historyFile, 'utf8'))
      : undefined;
    const board = boardMod.buildBoard({
      asOf: date,
      ...(history ? { history } : {}),
      ...(boardControllability.rebuild ? { rebuild: boardControllability.rebuild } : {}),
      nightlyRebuild: boardControllability.nightlyRebuild,
    });
    publishFilesAtomic(dir, names, {
      'board.json': `${JSON.stringify(board, null, 2)}\n`,
      'index.html': boardMod.renderBoardHtml(board),
      'history.json': `${JSON.stringify(board.history, null, 2)}\n`,
    }, { prefix: '.board-', existing });
    return {
      ok: true,
      boardFiles: names.map((n) => sanitizePublicPath(path.join(dir, n), REPO)),
    };
  });
}

/**
 * 执行夜间加锁重建核验与串行流水线报告生成。
 * @param {object} [options]
 * @param {string|null} [options.outDir] 报告输出目录（默认 out/nightly-rebuild，传 null 不写盘）
 * @param {number} [options.frames] 探针样片渲染总帧数（默认 6）
 * @param {[number, number]} [options.size] 探针样片画幅尺寸覆盖
 * @param {object} [options.film] 自定义探针片子描述
 * @param {object} [options.lock] 自定义探针锁对象
 * @param {string} [options.filmDir] 页面宿主放行的镜头目录
 * @param {string} [options.tier] runRebuildTest 档位（默认 'hash-same-machine'）
 * @param {boolean} [options.allowPartialLock] 是否允许非渲染辅助锁项未钉全（默认 true；实际渲染源锁始终强制校验）
 * @param {boolean} [options.browserOk] 显式覆盖无头浏览器探测结果（供负对照测试注入）
 * @param {Function} [options.startSource] 自定义帧源启动函数（供测试注入）
 * @param {Function} [options.renderLocked] 自定义加锁渲染函数（供测试注入）
 * @param {Function} [options.perturb] 渲染扰动钩子 (film, info) => void（供负对照测试注入）
 * @param {boolean} [options.includePublished] 是否执行已发布作品基线/容差重建（未传时：若未注入探针单测桩则默认 true）
 * @param {string} [options.date] 夜间作业日期 YYYY-MM-DD（默认 UTC 当天）
 * @param {'auto'|boolean} [options.splitHalf] 2 小时轮跑一半策略（默认 'auto'）
 * @param {number|null} [options.maxWallSec] 覆盖预算上限秒数（默认基线 7200）
 * @param {number|null} [options.estimatedWallSec] 覆盖预估全量耗时（供预算超限轮跑测试注入）
 * @param {'keyframes'|'full'} [options.publishedMode] 已发布作品渲染范围（默认 'keyframes'）
 * @param {boolean|null} [options.published2x] 已发布作品是否执行 2 遍同机一致性核验
 * @param {'auto'|'mac-metal'|'linux-vulkan-5090'} [options.backend] 后端口径（默认 'auto'）
 * @param {string[]|null} [options.works] 限定已发布作品列表
 * @param {string} [options.baselinesFile] published-baselines.json 路径
 * @param {object|null} [options.baselines] 直接注入基线对象（供测试注入）
 * @param {boolean} [options.verifyPublishedEnv] 是否严格核对已发布作品基线环境（默认 true）
 * @param {string|null} [options.referenceDir] 跨后端参考帧 PNG 目录
 * @param {object|null} [options.referenceFrames] 跨后端参考帧内存表（供测试注入）
 * @param {object|null} [options.publishedDriver] legacy-page 自定义 driver（供测试注入）
 * @param {Function|null} [options.renderPublishedWork] 自定义已发布作品渲染回调（供测试注入）
 * @param {object|null} [options.runtimeEnv] 模拟平台环境 { platform, arch }（供测试注入）
 * @param {boolean} [options.runPipeline] 是否按串行顺序执行全量集成测试与小卷阶段
 * @param {object|null} [options.stageResults] 外部注入的串行阶段结果
 * @param {object|null} [options.stageRunners] 自定义串行阶段执行函数（供测试注入）
 * @param {string|null} [options.boardOutDir] 可选看板输出目录，直接写入 board.json / history.json / index.html
 * @param {boolean} [options.writeMarkdown] 是否写出 report.md（includePublished 为真时默认 true）
 * @param {boolean} [options.writeBoardExtra] 是否写出 board-controllability.json（includePublished 为真时默认 true）
 */
export async function runNightlyRebuild(options = {}) {
  const startedAt = Date.now();
  const outDir = options.outDir === null ? null : path.resolve(options.outDir ?? path.join(REPO, 'out/nightly-rebuild'));
  const tier = options.tier ?? 'hash-same-machine';
  const allowPartialLock = options.allowPartialLock ?? true;
  const date = options.date ?? new Date().toISOString().slice(0, 10);

  const hasProbeTestInjection = Boolean(
    options.renderLocked || options.film || options.lock || options.perturb || options.size || options.startSource,
  );
  const hasPublishedInjection = Boolean(options.renderPublishedWork || options.publishedDriver || options.baselines);
  const includePublished = options.includePublished !== undefined
    ? Boolean(options.includePublished)
    : (!hasProbeTestInjection || hasPublishedInjection);
  const writeMarkdown = options.writeMarkdown ?? includePublished;
  const writeBoardExtra = options.writeBoardExtra ?? includePublished;
  const publicReportPath = outDir
    ? sanitizePublicPath(path.join(outDir, 'report.json'), REPO)
    : 'out/nightly-rebuild/report.json';

  const writeOut = (report) => {
    if (!outDir) return [];
    fs.mkdirSync(outDir, { recursive: true });
    const files = [];
    const reportFile = path.join(outDir, 'report.json');
    fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    files.push(reportFile);
    if (writeMarkdown) {
      const mdFile = path.join(outDir, 'report.md');
      fs.writeFileSync(mdFile, renderNightlyMarkdownReport(report), 'utf8');
      files.push(mdFile);
    }
    if (writeBoardExtra && report.boardControllability) {
      const boardFile = path.join(outDir, 'board-controllability.json');
      fs.writeFileSync(boardFile, `${JSON.stringify(report.boardControllability, null, 2)}\n`, 'utf8');
      files.push(boardFile);
    }
    return files;
  };

  const failReport = (exitCode, code, message, extra = {}) => {
    const recordedAt = new Date().toISOString();
    const wallMs = Date.now() - startedAt;
    const errorObj = { code, message, ...(extra.hint ? { hint: extra.hint } : {}) };
    const basePipeline = extra.pipeline ?? buildSerialPipelineReport();
    const budgetObj = extra.budget ?? {
      date: isCalendarDate(date) ? date : recordedAt.slice(0, 10),
      maxWallSec: options.maxWallSec ?? DEFAULT_NIGHTLY_MAX_WALL_SEC,
      actualWallSec: round(wallMs / 1000, 3),
      actualUtilizationRatio: round(wallMs / ((options.maxWallSec ?? DEFAULT_NIGHTLY_MAX_WALL_SEC) * 1000), 6),
      withinBudget: wallMs <= (options.maxWallSec ?? DEFAULT_NIGHTLY_MAX_WALL_SEC) * 1000,
    };
    const boardControllability = extra.boardControllability ?? buildBoardControllabilityPayload({
      ok: false,
      date: isCalendarDate(date) ? date : recordedAt.slice(0, 10),
      recordedAt,
      reportPath: publicReportPath,
      probe: { ok: false },
      published: extra.published ?? null,
      budget: budgetObj,
      wallMs,
    });
    const alerts = extra.alerts ?? collectBlockingAlerts({
      pipeline: basePipeline,
      probe: { ok: false, error: errorObj, filmId: extra.filmId ?? null },
      published: extra.published ?? null,
      budget: budgetObj,
      topError: errorObj,
    });
    const report = {
      format: NIGHTLY_REBUILD_FORMAT,
      ok: false,
      pass: false,
      exitCode,
      command: 'tools/nightly/rebuild.mjs',
      date: isCalendarDate(date) ? date : recordedAt.slice(0, 10),
      wallMs,
      frames: [],
      outputs: [],
      pipeline: basePipeline,
      budget: budgetObj,
      alerts,
      boardControllability,
      ...extra,
      error: errorObj,
      createdAt: recordedAt,
    };
    delete report.hint;
    if (exitCode !== 2) report.outputs = writeOut(report);
    return report;
  };

  // 先校验日期、后端口径、外部阶段结果与预算参数，用法错误直接 exit 2 且绝不覆写已有报告
  let externalStages;
  let backendProfile;
  try {
    if (!isCalendarDate(date)) {
      throw Object.assign(new RangeError(`--date 必须是合法的 YYYY-MM-DD 日历日期，收到 ${String(date)}`), {
        code: 'usage.invalid-date',
        exitCode: 2,
      });
    }
    backendProfile = resolveBackendProfile(options.backend ?? 'auto', options.runtimeEnv ?? { platform: process.platform, arch: process.arch });
    externalStages = normalizeExternalStageResults(options.stageResults);
    if (options.publishedMode !== undefined && !['keyframes', 'full'].includes(options.publishedMode)) {
      throw Object.assign(new RangeError(`--published-mode 只能是 keyframes 或 full，收到 ${String(options.publishedMode)}`), {
        code: 'usage.invalid-published-mode',
        exitCode: 2,
      });
    }
    if (options.maxWallSec !== undefined && options.maxWallSec !== null) {
      if (typeof options.maxWallSec !== 'number' || !Number.isFinite(options.maxWallSec) || options.maxWallSec <= 0) {
        throw Object.assign(new RangeError(`--max-wall-sec 必须是正数，收到 ${String(options.maxWallSec)}`), {
          code: 'usage.invalid-max-wall-sec',
          exitCode: 2,
        });
      }
    }
  } catch (e) {
    return failReport(e.exitCode ?? 2, e.code ?? 'usage.bad-argument', e.message);
  }

  const {
    runRebuildTest,
    compareFramePair,
    buildControllabilityRow,
    appendControllabilityRow,
  } = await loadRepoModule('beiming', 'verify', 'controllability.mjs');
  const { renderingOf, shotInput } = await loadRepoModule('beiming', 'kernel', 'eval', 'input.mjs');

  let prepared;
  try {
    const { rawFilm, rawLock } = loadRawProbeFixtures({ film: options.film, lock: options.lock });
    const requestedFrames = options.frames ?? DEFAULT_FRAMES;
    const maxFrames = Number.isInteger(rawFilm?.output?.frames) && rawFilm.output.frames > 0
      ? rawFilm.output.frames
      : 107;
    if (!Number.isInteger(requestedFrames) || requestedFrames < 1 || requestedFrames > maxFrames) {
      throw Object.assign(
        new RangeError(`frames 必须是 1 到 ${maxFrames} 之间的整数，收到 ${String(requestedFrames)}`),
        { code: 'usage.invalid-frames', exitCode: 2 },
      );
    }
    await validateSourceFilmAndLock(rawFilm, rawLock, { allowPartialLock, renderingOf });
    prepared = prepareLockedProbeFilm({
      film: rawFilm,
      lock: rawLock,
      frames: requestedFrames,
      size: options.size ?? null,
    });
  } catch (e) {
    return failReport(e.exitCode ?? 1, e.code ?? 'usage.bad-argument', e.message);
  }

  // 若启用已发布作品校验，预先验证基线与调度参数（参数错误如未知作品名 -> exit 2 不覆写旧报告）
  let baselinesDoc = null;
  let preSchedule = null;
  if (includePublished) {
    try {
      baselinesDoc = options.baselines ?? loadPublishedBaselines(options.baselinesFile ?? DEFAULT_BASELINES_FILE);
      preSchedule = planNightlyWorkSchedule({
        baselines: baselinesDoc,
        date,
        splitHalf: options.splitHalf ?? 'auto',
        worksFilter: options.works ?? null,
        estimatedWallSec: options.estimatedWallSec ?? null,
        maxWallSec: options.maxWallSec ?? null,
      });
    } catch (e) {
      return failReport(e.exitCode ?? 1, e.code ?? 'nightly.baseline-error', e.message);
    }
  }

  const { film, lock, fixturesDir } = prepared;
  const filmDir = options.filmDir ?? fixturesDir;

  // 浏览器可用性预检（缺无头浏览器必须 exit 3，绝不跳过当绿灯）
  let hasBrowser = options.browserOk;
  if (!options.renderLocked) {
    if (hasBrowser === undefined && !options.startSource && !process.env.BEIMING_CHROME) {
      const browserMod = await loadRepoModule('tests', 'ci', 'browser.mjs');
      hasBrowser = Boolean(browserMod.browserOk);
    }
    if (hasBrowser === false) {
      return failReport(
        3,
        'env.browser-missing',
        '无头浏览器不可用（playwright chromium-headless-shell 未安装），夜间重建不能跳过当绿灯',
        {
          filmId: film.id ?? null,
          tier,
          hint: '运行 ./node_modules/.bin/playwright-core install chromium-headless-shell 安装无头浏览器',
        },
      );
    }
  }

  const executedStages = new Map();

  // 串行阶段 1 & 2（仅当启用 --run-pipeline 时由本进程串行执行；否则如实采信外部阶段结果或记 not-run）
  if (options.runPipeline) {
    const intStage = await runSerialCommandStage('integration-tests', {
      stageRunners: options.stageRunners,
      repoRoot: REPO,
    });
    executedStages.set('integration-tests', intStage);
    const examStage = await runSerialCommandStage('mini-exam', {
      stageRunners: options.stageRunners,
      repoRoot: REPO,
    });
    executedStages.set('mini-exam', examStage);
  }

  // 串行阶段 3：加锁探针终渲（两次独立渲染逐帧逐位哈希校验）
  const probeStartedAt = Date.now();
  const startSourceFn = options.startSource
    ?? (await loadRepoModule('beiming', 'host', 'page', 'host.mjs')).startSource;

  const capturedRuns = new Map();
  let browserLaunchError = null;

  const defaultRenderLocked = async (filmCopy, lockCopy, info) => {
    let source;
    try {
      source = await startSourceFn();
    } catch (e) {
      browserLaunchError = e;
      throw e;
    }
    try {
      if (typeof options.perturb === 'function') {
        options.perturb(filmCopy, info);
      }
      return await renderFilmOnPageHost({ source, film: filmCopy, lock: lockCopy, filmDir, shotInput });
    } finally {
      await source.stop();
    }
  };

  const baseRenderLocked = options.renderLocked ?? defaultRenderLocked;
  const wrappedRenderLocked = async (filmCopy, lockCopy, info) => {
    const out = await baseRenderLocked(filmCopy, lockCopy, info);
    const list = Array.isArray(out) ? out : Array.isArray(out?.frames) ? out.frames : null;
    if (list) {
      capturedRuns.set(info.run, list.map(cloneFrame));
    }
    return out;
  };

  let rebuildReport;
  try {
    rebuildReport = await runRebuildTest({
      film,
      lock,
      tier,
      allowPartialLock,
      renderLocked: wrappedRenderLocked,
    });
  } catch (e) {
    const isBrowserErr = browserLaunchError !== null;
    const exitCode = isBrowserErr ? 3 : 1;
    return failReport(
      exitCode,
      isBrowserErr ? 'env.browser-launch-failed' : (e.code ?? 'rebuild.execution-error'),
      isBrowserErr ? `无头浏览器或 three 页面宿主启动失败：${e.message}` : e.message,
      { filmId: film?.id ?? null, tier },
    );
  }
  const probeWallMs = Date.now() - probeStartedAt;

  const run1Frames = capturedRuns.get(1) ?? [];
  const run2Frames = capturedRuns.get(2) ?? [];
  const frameSummaries = [];
  for (let f = 0; f < rebuildReport.totalFrames; f++) {
    const a = run1Frames[f];
    const b = run2Frames[f];
    if (a && b) {
      const cmp = compareFramePair(a, b);
      frameSummaries.push({
        frame: f,
        shot: a.shot ?? b.shot ?? null,
        width: a.width,
        height: a.height,
        identical: cmp.identical,
        sha256Run1: `sha256:${cmp.sha256A}`,
        sha256Run2: `sha256:${cmp.sha256B}`,
        psnrDb: Number.isFinite(cmp.psnrDb) ? cmp.psnrDb : null,
        maxAbsDiff: cmp.maxAbsDiff,
        gt5Pixels: cmp.gt5Pixels,
        fracGt5: cmp.fracGt5,
      });
    }
  }

  executedStages.set('final-render', {
    id: 'final-render',
    status: rebuildReport.pass ? 'pass' : 'fail',
    ok: Boolean(rebuildReport.pass),
    wallMs: probeWallMs,
    summary: rebuildReport.pass
      ? `探针样片 ${rebuildReport.filmId} 两次独立终渲 ${rebuildReport.identicalFrames}/${rebuildReport.totalFrames} 帧逐位一致`
      : `探针样片 ${rebuildReport.filmId} 终渲失配（reason=${rebuildReport.reason}）`,
    error: rebuildReport.pass
      ? null
      : {
          code: `rebuild.${rebuildReport.reason}`,
          message: `加锁重建未通过（reason=${rebuildReport.reason}，一致帧 ${rebuildReport.identicalFrames}/${rebuildReport.totalFrames}）`,
        },
  });

  // 串行阶段 4：已发布作品基线/容差重建与 2 小时轮跑预算治理
  let publishedResult = null;
  if (includePublished) {
    publishedResult = await runPublishedWorksRebuild({
      baselines: baselinesDoc,
      baselinesFile: options.baselinesFile ?? DEFAULT_BASELINES_FILE,
      repoRoot: REPO,
      date,
      splitHalf: options.splitHalf ?? 'auto',
      worksFilter: options.works ?? null,
      estimatedWallSec: options.estimatedWallSec ?? null,
      maxWallSec: options.maxWallSec ?? null,
      backend: backendProfile,
      mode: options.publishedMode ?? 'keyframes',
      tier: 'final',
      verify2x: options.published2x ?? null,
      verifyEnv: options.verifyPublishedEnv ?? true,
      referenceDir: options.referenceDir ?? null,
      referenceFrames: options.referenceFrames ?? null,
      driver: options.publishedDriver ?? null,
      renderWork: options.renderPublishedWork ?? null,
      runtimeEnv: options.runtimeEnv ?? { platform: process.platform, arch: process.arch },
    });

    if (publishedResult.browserError) {
      return failReport(
        3,
        publishedResult.browserError.code ?? 'env.browser-launch-failed',
        publishedResult.browserError.message,
        { filmId: film.id ?? null, tier, published: publishedResult },
      );
    }

    executedStages.set('published-rebuild', {
      id: 'published-rebuild',
      status: publishedResult.ok ? 'pass' : 'fail',
      ok: publishedResult.ok,
      wallMs: publishedResult.wallMs,
      summary: publishedResult.ok
        ? `${publishedResult.counts.passedTotal}/${publishedResult.counts.selectedTotal} 部已发布作品通过（全量 ${publishedResult.counts.registeredTotal} 部，${publishedResult.schedule.splitHalfActive ? `轮跑一半，次日待跑：${publishedResult.schedule.nextDayWorks.join('、') || '无'}` : '全量覆盖'}，哈希 ${publishedResult.hashStatus} / 容差 ${publishedResult.toleranceStatus}）`
        : publishedResult.error?.message ?? '已发布作品重建未通过',
      error: publishedResult.error,
    });
  }

  // 汇总总耗时与夜间预算
  const totalWallMs = Date.now() - startedAt;
  const maxWallSec = preSchedule?.maxWallSec ?? options.maxWallSec ?? DEFAULT_NIGHTLY_MAX_WALL_SEC;
  const totalActualWallSec = round(totalWallMs / 1000, 3);
  const totalUtilizationRatio = round(totalWallMs / (maxWallSec * 1000), 6);
  const withinBudget = totalWallMs <= maxWallSec * 1000;
  const budget = publishedResult
    ? {
        ...publishedResult.schedule,
        actualWallSec: totalActualWallSec,
        actualUtilizationRatio: totalUtilizationRatio,
        withinBudget,
      }
    : {
        date,
        dayParity: null,
        policyMode: 'alternate-half-nightly',
        maxWallSec,
        triggerAboveSec: maxWallSec,
        estimatedFullWallSec: 0,
        estimatedSelectedWallSec: 0,
        estimatedUtilizationRatio: 0,
        actualWallSec: totalActualWallSec,
        actualUtilizationRatio: totalUtilizationRatio,
        withinBudget,
        splitHalfActive: false,
        splitHalfReason: 'probe-only',
        allWorks: [],
        selectedWorks: [],
        nextDayWorks: [],
        coverageRatio: 0,
        recommendSplitHalfNextNight: !withinBudget,
      };

  const recordedAt = new Date().toISOString();
  const controllabilityRow = buildControllabilityRow({
    filmId: film.id,
    recordedAt,
    film,
    rebuild: rebuildReport,
    legacyNightlyPass: publishedResult ? publishedResult.ok : null,
  });

  // 串行阶段 5：实验室状态汇总（运行环境、预算内状态、浏览器可用性）
  const labStartedAt = Date.now();
  const labIssues = [];
  if (!withinBudget) {
    labIssues.push(`总墙钟耗时 ${totalActualWallSec}s 超出夜间预算上限 ${maxWallSec}s`);
  }
  const labStatus = {
    ok: labIssues.length === 0,
    platform: (options.runtimeEnv ?? process).platform,
    arch: (options.runtimeEnv ?? process).arch,
    nodeVersion: process.version,
    backendProfile,
    browserReady: hasBrowser !== false,
    withinBudget,
    wallSec: totalActualWallSec,
    budgetMaxWallSec: maxWallSec,
    budgetUtilizationRatio: totalUtilizationRatio,
    issues: labIssues,
  };
  executedStages.set('lab-status', {
    id: 'lab-status',
    status: labStatus.ok ? 'pass' : 'fail',
    ok: labStatus.ok,
    wallMs: Date.now() - labStartedAt,
    summary: labStatus.ok
      ? `${labStatus.platform}/${labStatus.arch} ${backendProfile}，预算占比 ${(totalUtilizationRatio * 100).toFixed(2)}%（预算内）`
      : labIssues.join('；'),
    error: labStatus.ok ? null : { code: 'nightly.lab-status-unhealthy', message: labIssues.join('；') },
  });

  const pipeline = buildSerialPipelineReport({ externalStages, executedStages });
  const pass = Boolean(
    rebuildReport.pass
    && controllabilityRow.overallPass
    && (publishedResult ? publishedResult.ok : true)
    && pipeline.ok
    && withinBudget,
  );
  const exitCode = pass ? 0 : 1;

  const boardControllability = buildBoardControllabilityPayload({
    ok: pass,
    date,
    recordedAt,
    reportPath: publicReportPath,
    probe: { ok: rebuildReport.pass },
    published: publishedResult,
    budget,
    wallMs: totalWallMs,
  });

  let boardPublish = null;
  if (options.boardOutDir) {
    try {
      boardPublish = await publishNightlyToBoardDir(path.resolve(options.boardOutDir), {
        date,
        boardControllability,
      });
    } catch (e) {
      return failReport(
        1,
        'nightly.board-publish-failed',
        `写入看板目录失败：${e.message}`,
        { filmId: film.id ?? null, tier, published: publishedResult, pipeline, budget, boardControllability },
      );
    }
  }

  const probeFailureMsg = !rebuildReport.pass
    ? `加锁重建未通过（reason=${rebuildReport.reason}，一致帧 ${rebuildReport.identicalFrames}/${rebuildReport.totalFrames}，失配帧 [${rebuildReport.failedFrames.join(', ')}]，失配交付件 [${rebuildReport.mismatchedDeliverables.join(', ')}]）`
    : null;
  const primaryError = pass
    ? null
    : !rebuildReport.pass
      ? { code: `rebuild.${rebuildReport.reason}`, message: probeFailureMsg }
      : publishedResult && !publishedResult.ok
        ? publishedResult.error
        : !pipeline.ok
          ? {
              code: `pipeline.blocking-failed`,
              message: `串行流水线阻断阶段红灯：${pipeline.blockingFailedIds.join('、')}`,
            }
          : !withinBudget
            ? {
                code: 'nightly.budget-exceeded',
                message: `夜间总耗时 ${totalActualWallSec} 秒超过上限 ${maxWallSec} 秒`,
              }
            : { code: 'nightly.failed', message: '夜间重建未通过' };

  const alerts = collectBlockingAlerts({
    pipeline,
    probe: rebuildReport.pass ? { ok: true } : { ok: false, filmId: rebuildReport.filmId, error: primaryError },
    published: publishedResult,
    budget,
  });

  const report = {
    format: NIGHTLY_REBUILD_FORMAT,
    ok: pass,
    pass,
    exitCode,
    command: 'tools/nightly/rebuild.mjs',
    date,
    filmId: rebuildReport.filmId,
    tier: rebuildReport.tier,
    lockCheck: rebuildReport.lockCheck,
    totalFrames: rebuildReport.totalFrames,
    identicalFrames: rebuildReport.identicalFrames,
    failedFrames: [...rebuildReport.failedFrames],
    mismatchedDeliverables: [...rebuildReport.mismatchedDeliverables],
    wallMs: totalWallMs,
    frames: frameSummaries,
    rebuild: rebuildReport,
    published: publishedResult,
    budget,
    pipeline,
    labStatus,
    alerts,
    controllabilityRow,
    boardControllability,
    ...(boardPublish ? { boardPublish } : {}),
    outputs: [],
    error: primaryError,
    createdAt: recordedAt,
  };

  const outputs = writeOut(report);
  if (outDir) {
    const jsonlFile = path.join(outDir, 'controllability.jsonl');
    await appendControllabilityRow(jsonlFile, controllabilityRow);
    outputs.push(jsonlFile);
  }
  report.outputs = outputs;
  return report;
}

function normPath(p) {
  let r;
  try { r = (fs.realpathSync.native ?? fs.realpathSync)(p); } catch { r = path.resolve(p); }
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

export function parseRebuildArgs(argv) {
  const opts = {
    outDir: path.join(REPO, 'out/nightly-rebuild'),
    frames: DEFAULT_FRAMES,
    date: null,
    splitHalf: 'auto',
    maxWallSec: null,
    publishedMode: 'keyframes',
    published2x: null,
    backend: 'auto',
    works: null,
    baselinesFile: DEFAULT_BASELINES_FILE,
    referenceDir: null,
    probeOnly: false,
    stageResultsFile: null,
    runPipeline: false,
    boardOutDir: null,
    json: false,
    help: false,
  };
  let splitFlagSeen = false;
  const positionals = scanArgv(argv, {
    isOption: (arg) => arg.startsWith('-'),
    delimiterAsValue: false,
    apply({ arg, flag, inline, value }) {
      const noInline = () => {
        if (inline !== undefined) throw Object.assign(new Error(`未知参数：${arg}`), { exitCode: 2, code: 'usage.unknown-option' });
      };
      const requireStr = (code, msg) => {
        const val = value(() => Object.assign(new Error(msg), { exitCode: 2, code }));
        if (!val || !val.trim() || val.startsWith('-')) {
          throw Object.assign(new Error(msg), { exitCode: 2, code });
        }
        return val.trim();
      };
      if (flag === '--help' || flag === '-h') { noInline(); opts.help = true; return; }
      if (flag === '--json') { noInline(); opts.json = true; return; }
      if (flag === '--probe-only') { noInline(); opts.probeOnly = true; return; }
      if (flag === '--published-2x') { noInline(); opts.published2x = true; return; }
      if (flag === '--run-pipeline') { noInline(); opts.runPipeline = true; return; }
      if (flag === '--split-half') {
        noInline();
        if (splitFlagSeen && opts.splitHalf === false) {
          throw Object.assign(new Error('--split-half 与 --no-split-half 不能同时指定'), { exitCode: 2, code: 'usage.conflicting-split-half' });
        }
        splitFlagSeen = true;
        opts.splitHalf = true;
        return;
      }
      if (flag === '--no-split-half') {
        noInline();
        if (splitFlagSeen && opts.splitHalf === true) {
          throw Object.assign(new Error('--split-half 与 --no-split-half 不能同时指定'), { exitCode: 2, code: 'usage.conflicting-split-half' });
        }
        splitFlagSeen = true;
        opts.splitHalf = false;
        return;
      }
      if (flag === '--out') {
        const val = requireStr('usage.missing-out', '--out 需要指定目录路径');
        const resolvedOut = path.resolve(val);
        if (normPath(resolvedOut) === normPath(REPO)) {
          throw Object.assign(new Error('--out 不能指向仓库根目录'), { exitCode: 2, code: 'usage.invalid-out' });
        }
        opts.outDir = resolvedOut;
        return;
      }
      if (flag === '--board-out') {
        const val = requireStr('usage.missing-board-out', '--board-out 需要指定目录路径');
        const resolvedBoard = path.resolve(val);
        if (normPath(resolvedBoard) === normPath(REPO)) {
          throw Object.assign(new Error('--board-out 不能指向仓库根目录'), { exitCode: 2, code: 'usage.invalid-board-out' });
        }
        opts.boardOutDir = resolvedBoard;
        return;
      }
      if (flag === '--frames') {
        const val = value(() => Object.assign(new Error('--frames 需要指定正整数'), { exitCode: 2, code: 'usage.invalid-frames' }));
        const parsedFrames = val && /^\d+$/.test(val) ? Number.parseInt(val, 10) : NaN;
        if (!Number.isSafeInteger(parsedFrames) || parsedFrames < 1) {
          throw Object.assign(new Error('--frames 需要指定正整数'), { exitCode: 2, code: 'usage.invalid-frames' });
        }
        opts.frames = parsedFrames;
        return;
      }
      if (flag === '--date') {
        const val = requireStr('usage.invalid-date', '--date 需要指定 YYYY-MM-DD 格式日期');
        if (!isCalendarDate(val)) {
          throw Object.assign(new Error(`--date 必须是合法的 YYYY-MM-DD 日历日期，收到 ${val}`), { exitCode: 2, code: 'usage.invalid-date' });
        }
        opts.date = val;
        return;
      }
      if (flag === '--max-wall-sec') {
        const val = requireStr('usage.invalid-max-wall-sec', '--max-wall-sec 需要指定正数秒');
        const num = Number(val);
        if (!Number.isFinite(num) || num <= 0) {
          throw Object.assign(new Error(`--max-wall-sec 必须是正数，收到 ${val}`), { exitCode: 2, code: 'usage.invalid-max-wall-sec' });
        }
        opts.maxWallSec = num;
        return;
      }
      if (flag === '--published-mode') {
        const val = requireStr('usage.invalid-published-mode', '--published-mode 只能是 keyframes 或 full');
        if (!['keyframes', 'full'].includes(val)) {
          throw Object.assign(new Error(`--published-mode 只能是 keyframes 或 full，收到 ${val}`), { exitCode: 2, code: 'usage.invalid-published-mode' });
        }
        opts.publishedMode = val;
        return;
      }
      if (flag === '--backend') {
        const val = requireStr('usage.invalid-backend', '--backend 只能是 auto、mac-metal 或 linux-vulkan-5090');
        if (!['auto', 'mac-metal', 'linux-vulkan-5090'].includes(val)) {
          throw Object.assign(new Error(`--backend 只能是 auto、mac-metal 或 linux-vulkan-5090，收到 ${val}`), { exitCode: 2, code: 'usage.invalid-backend' });
        }
        opts.backend = val;
        return;
      }
      if (flag === '--works') {
        const val = requireStr('usage.invalid-works', '--works 需要指定逗号分隔的作品名');
        const items = val.split(',').map((s) => s.trim()).filter(Boolean);
        if (items.length === 0) {
          throw Object.assign(new Error('--works 不能为空'), { exitCode: 2, code: 'usage.invalid-works' });
        }
        opts.works = items;
        return;
      }
      if (flag === '--baselines') {
        opts.baselinesFile = path.resolve(requireStr('usage.missing-baselines', '--baselines 需要指定文件路径'));
        return;
      }
      if (flag === '--reference-dir') {
        opts.referenceDir = path.resolve(requireStr('usage.missing-reference-dir', '--reference-dir 需要指定目录路径'));
        return;
      }
      if (flag === '--stage-results') {
        opts.stageResultsFile = path.resolve(requireStr('usage.missing-stage-results', '--stage-results 需要指定 JSON 文件路径'));
        return;
      }
      throw Object.assign(new Error(`未知参数：${arg}`), { exitCode: 2, code: 'usage.unknown-option' });
    },
  });
  if (argv.includes('--')) {
    throw Object.assign(new Error('未知参数：--'), { exitCode: 2, code: 'usage.unknown-option' });
  }
  if (positionals.length) {
    throw Object.assign(new Error(`未知参数：${positionals[0]}`), { exitCode: 2, code: 'usage.unknown-option' });
  }
  return opts;
}

export async function main(argv = process.argv.slice(2)) {
  const wantJson = argv.includes('--json');
  let opts;
  try {
    opts = parseRebuildArgs(argv);
  } catch (e) {
    const code = e.exitCode ?? 2;
    if (wantJson) {
      const errObj = commandEnvelope({
        command: 'tools/nightly/rebuild.mjs',
        exitCode: code,
        error: { code: e.code ?? 'usage.bad-args', message: e.message, hint: '运行 node tools/nightly/rebuild.mjs --help 查看用法' },
        format: NIGHTLY_REBUILD_FORMAT,
        pass: false,
      });
      process.stdout.write(`${JSON.stringify(errObj, null, 2)}\n`);
    }
    process.stderr.write(`${e.message}\n`);
    return code;
  }
  if (opts.help) {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }

  let stageResults = null;
  if (opts.stageResultsFile) {
    try {
      stageResults = JSON.parse(fs.readFileSync(opts.stageResultsFile, 'utf8'));
    } catch (e) {
      const msg = `无法读取或解析 --stage-results 文件：${e.message}`;
      if (wantJson) {
        const errObj = commandEnvelope({
          command: 'tools/nightly/rebuild.mjs',
          exitCode: 2,
          error: { code: 'usage.invalid-stage-results', message: msg, hint: '检查 --stage-results 指向的 JSON 文件' },
          format: NIGHTLY_REBUILD_FORMAT,
          pass: false,
        });
        process.stdout.write(`${JSON.stringify(errObj, null, 2)}\n`);
      }
      process.stderr.write(`${msg}\n`);
      return 2;
    }
  }

  const report = await runNightlyRebuild({
    outDir: opts.outDir,
    frames: opts.frames,
    date: opts.date ?? undefined,
    splitHalf: opts.splitHalf,
    maxWallSec: opts.maxWallSec,
    publishedMode: opts.publishedMode,
    published2x: opts.published2x,
    backend: opts.backend,
    works: opts.works,
    baselinesFile: opts.baselinesFile,
    referenceDir: opts.referenceDir,
    includePublished: !opts.probeOnly,
    runPipeline: opts.runPipeline,
    stageResults,
    boardOutDir: opts.boardOutDir,
    writeMarkdown: true,
    writeBoardExtra: true,
  });

  const pubSuffix = report.published
    ? `；已发布作品 ${report.published.counts.passedTotal}/${report.published.counts.selectedTotal}（全量 ${report.published.counts.registeredTotal} 部${report.budget?.splitHalfActive ? `，轮跑一半，次日待跑 ${report.budget.nextDayWorks.join('、') || '无'}` : ''}）`
    : '';
  const summary = report.ok
    ? `夜间重建通过（${report.filmId}）：${report.identicalFrames}/${report.totalFrames} 帧逐位一致${pubSuffix}，耗时 ${report.wallMs} ms\n`
    : `夜间重建未通过（exit ${report.exitCode}）：${report.error?.message ?? '原因不明'}\n`;
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.stderr.write(summary);
  } else if (report.ok) {
    process.stdout.write(summary);
  } else {
    process.stderr.write(summary);
  }
  return report.exitCode;
}

if (isMain(import.meta.url)) {
  const code = await main();
  process.exit(code);
}
