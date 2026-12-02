// 夜间重建已发布作品基线核验、跨后端容差校验与 2 小时轮跑预算调度（tools/nightly/published.mjs）。
// 读取 beiming/sources/legacy-page/baselines/published-baselines.json：
// - Mac（mac-metal）：对已发布作品（beiming-10s / chendu / du）执行逐字节 RGB8 SHA-256 校验；
// - Linux Vulkan / RTX 5090（linux-vulkan-5090）：同时执行同机逐字节哈希（含两遍独立渲染同机一致校验）
//   与标定跨后端容差门校验（PSNR / SSIM / >2 级占比 / >5 级占比）；
// - 夜间预算治理：读取 nightlyBudget.maxWallSec（7200s）与 splitHalfPolicy（alternate-half-nightly），
//   当全量预估/实测超 2 小时或显式启用 --split-half 时，按日历日期奇偶确定性轮跑一半作品并输出覆盖集与次日待跑集。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareImages } from '../baseline/lib/metrics.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');

const loadRepoModule = (...segments) => {
  const target = path.join(REPO, ...segments);
  return import(pathToFileURL(target).href);
};

let legacyModulesPromise = null;
function loadLegacyModules() {
  legacyModulesPromise ??= Promise.all([
    loadRepoModule('beiming', 'kernel', 'eval', 'input.mjs'),
    loadRepoModule('beiming', 'kernel', 'film-upgrade.mjs'),
    loadRepoModule('beiming', 'sources', 'legacy-page', 'baseline-png.mjs'),
    loadRepoModule('beiming', 'sources', 'legacy-page', 'caps.mjs'),
    loadRepoModule('beiming', 'sources', 'legacy-page', 'host.mjs'),
    loadRepoModule('beiming', 'sources', 'legacy-page', 'locks.mjs'),
  ]).then(([inputMod, upgradeMod, pngMod, capsMod, hostMod, locksMod]) => ({
    eventsTable: inputMod.eventsTable,
    shotInput: inputMod.shotInput,
    upgradeFilmV2ToV3: upgradeMod.upgradeFilmV2ToV3,
    decodePNG: pngMod.decodePNG,
    THREE_VERSION: capsMod.THREE_VERSION,
    LEGACY_PAGE_VERSION: capsMod.VERSION,
    openLegacyPage: hostMod.open,
    loadLegacyLock: locksMod.loadLegacyLock,
    PUBLISHED_WORKS: locksMod.PUBLISHED_WORKS,
  }));
  return legacyModulesPromise;
}

export const DEFAULT_BASELINES_FILE = path.join(
  REPO,
  'beiming',
  'sources',
  'legacy-page',
  'baselines',
  'published-baselines.json',
);
export const DEFAULT_NIGHTLY_MAX_WALL_SEC = 7200;
export const DEFAULT_SPLIT_HALF_MODE = 'alternate-half-nightly';

const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const isPlainObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const round = (v, digits = 6) => Math.round(v * 10 ** digits) / 10 ** digits;

/** 校验 YYYY-MM-DD 日历日期合法性（不依赖 Date 解析与时区偏移）。 */
export function isCalendarDate(value) {
  if (typeof value !== 'string') return false;
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}

/** 将 YYYY-MM-DD 日历日期转为确定性连续日序号（纯公历整数运算，无时区漂移）。 */
export function calendarDayNumber(date) {
  if (!isCalendarDate(date)) {
    throw Object.assign(new RangeError(`日期必须是合法的 YYYY-MM-DD 格式，收到 ${String(date)}`), {
      code: 'usage.invalid-date',
      exitCode: 2,
    });
  }
  const [year, month, day] = date.split('-').map(Number);
  const y = month <= 2 ? year - 1 : year;
  const yearOfEra = y - Math.floor(y / 400) * 400;
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  return Math.floor(y / 400) * 146097 + yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
}

/** 读取并校验 published-baselines.json（schema、作品清单、预算策略）。 */
export function loadPublishedBaselines(baselinesFile = DEFAULT_BASELINES_FILE) {
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(baselinesFile, 'utf8'));
  } catch (e) {
    throw Object.assign(new Error(`无法读取或解析已发布作品基线清单：${e.message}`), {
      code: 'nightly.baseline-load-error',
      exitCode: 1,
    });
  }
  if (!isPlainObj(doc) || doc.schema !== 'legacy-page-baselines/1') {
    throw Object.assign(new Error(`已发布作品基线清单 schema 非法：${String(doc?.schema)}`), {
      code: 'nightly.baseline-invalid',
      exitCode: 1,
    });
  }
  if (!isPlainObj(doc.works) || Object.keys(doc.works).length === 0) {
    throw Object.assign(new Error('已发布作品基线清单缺少 works 条目'), {
      code: 'nightly.baseline-invalid',
      exitCode: 1,
    });
  }
  for (const [workId, entry] of Object.entries(doc.works)) {
    if (!isPlainObj(entry) || !Array.isArray(entry.frames) || entry.frames.length === 0) {
      throw Object.assign(new Error(`已发布作品 ${workId} 缺少有效基线帧表`), {
        code: 'nightly.baseline-invalid',
        exitCode: 1,
      });
    }
    for (const f of entry.frames) {
      if (!Number.isSafeInteger(f?.frame) || f.frame < 0 || !HASH_RE.test(String(f?.hash ?? ''))) {
        throw Object.assign(new Error(`已发布作品 ${workId} 基线帧 ${String(f?.id)} 缺少合法帧号或 sha256 哈希`), {
          code: 'nightly.baseline-invalid',
          exitCode: 1,
        });
      }
    }
  }
  return doc;
}

/**
 * 确定性夜间预算与轮跑一半调度器：
 * - 依据 nightlyBudget.maxWallSec（默认 7200s）与 splitHalfPolicy（alternate-half-nightly）决定是否触发轮跑一半；
 * - 触发条件：显式传 splitHalf=true，或 splitHalf='auto' 且预估全量总耗时 > triggerAboveSec；
 * - 奇偶日分组确定性互斥覆盖全部作品，连续两天合集等于全量作品集。
 */
export function planNightlyWorkSchedule({
  baselines,
  date = new Date().toISOString().slice(0, 10),
  splitHalf = 'auto',
  worksFilter = null,
  estimatedWallSec = null,
  maxWallSec = null,
} = {}) {
  const dayOrdinal = calendarDayNumber(date);
  const dayParity = ((dayOrdinal % 2) + 2) % 2 === 0 ? 'even' : 'odd';

  const budgetCfg = isPlainObj(baselines?.nightlyBudget) ? baselines.nightlyBudget : {};
  const policyCfg = isPlainObj(budgetCfg.splitHalfPolicy) ? budgetCfg.splitHalfPolicy : {};
  const resolvedMaxWallSec = maxWallSec ?? budgetCfg.maxWallSec ?? DEFAULT_NIGHTLY_MAX_WALL_SEC;
  if (typeof resolvedMaxWallSec !== 'number' || !Number.isFinite(resolvedMaxWallSec) || resolvedMaxWallSec <= 0) {
    throw Object.assign(new RangeError(`maxWallSec 必须是正有限数，收到 ${String(resolvedMaxWallSec)}`), {
      code: 'usage.invalid-max-wall-sec',
      exitCode: 2,
    });
  }
  const triggerAboveSec = maxWallSec ?? policyCfg.triggerAboveSec ?? resolvedMaxWallSec;
  const policyMode = typeof policyCfg.mode === 'string' && policyCfg.mode ? policyCfg.mode : DEFAULT_SPLIT_HALF_MODE;

  const registeredWorks = Object.keys(baselines?.works ?? {});
  let candidateWorks = registeredWorks;
  if (Array.isArray(worksFilter) && worksFilter.length > 0) {
    const unknown = worksFilter.filter((w) => !registeredWorks.includes(w));
    if (unknown.length > 0) {
      throw Object.assign(
        new RangeError(`未知已发布作品：${unknown.join('、')}（已登记：${registeredWorks.join('、')}）`),
        { code: 'usage.invalid-works', exitCode: 2 },
      );
    }
    candidateWorks = [...new Set(worksFilter)];
  }

  const perWorkBudget = isPlainObj(budgetCfg.works) ? budgetCfg.works : {};
  const estimateFor = (workId) => {
    const rec = perWorkBudget[workId];
    return typeof rec?.fullRebuildSec === 'number' && Number.isFinite(rec.fullRebuildSec) ? rec.fullRebuildSec : 0;
  };
  const sumCandidateSec = candidateWorks.reduce((sum, id) => sum + estimateFor(id), 0);
  const resolvedEstimatedFullWallSec = estimatedWallSec !== null && estimatedWallSec !== undefined
    ? estimatedWallSec
    : (candidateWorks.length === registeredWorks.length && typeof budgetCfg.fullRebuildTotalSec === 'number'
        ? budgetCfg.fullRebuildTotalSec
        : round(sumCandidateSec, 2));
  if (typeof resolvedEstimatedFullWallSec !== 'number' || !Number.isFinite(resolvedEstimatedFullWallSec) || resolvedEstimatedFullWallSec < 0) {
    throw Object.assign(new RangeError(`estimatedWallSec 必须是非负有限数，收到 ${String(resolvedEstimatedFullWallSec)}`), {
      code: 'usage.invalid-estimated-wall',
      exitCode: 2,
    });
  }

  let splitHalfActive = false;
  let splitHalfReason = 'within-budget-full';
  if (splitHalf === true) {
    splitHalfActive = true;
    splitHalfReason = 'explicit-flag';
  } else if (splitHalf === false) {
    splitHalfActive = false;
    splitHalfReason = 'explicit-disabled';
  } else if (resolvedEstimatedFullWallSec > triggerAboveSec) {
    splitHalfActive = true;
    splitHalfReason = 'over-budget-estimate';
  }

  let selectedWorks = [...candidateWorks];
  let nextDayWorks = [];
  if (splitHalfActive && candidateWorks.length > 1) {
    const evenBucket = [];
    const oddBucket = [];
    candidateWorks.forEach((workId, idx) => {
      if (idx % 2 === 0) evenBucket.push(workId);
      else oddBucket.push(workId);
    });
    if (dayParity === 'even') {
      selectedWorks = evenBucket;
      nextDayWorks = oddBucket;
    } else {
      selectedWorks = oddBucket;
      nextDayWorks = evenBucket;
    }
  }

  const estimatedSelectedWallSec = splitHalfActive && candidateWorks.length > 1
    ? round(selectedWorks.reduce((sum, id) => sum + estimateFor(id), 0), 2)
    : resolvedEstimatedFullWallSec;

  return {
    date,
    dayParity,
    policyMode,
    maxWallSec: resolvedMaxWallSec,
    triggerAboveSec,
    estimatedFullWallSec: resolvedEstimatedFullWallSec,
    estimatedSelectedWallSec,
    estimatedUtilizationRatio: round(resolvedEstimatedFullWallSec / resolvedMaxWallSec, 4),
    splitHalfActive,
    splitHalfReason,
    allWorks: candidateWorks,
    selectedWorks,
    nextDayWorks,
    coverageRatio: candidateWorks.length > 0 ? round(selectedWorks.length / candidateWorks.length, 4) : 0,
  };
}

/** 按运行平台与显式覆盖参数解析当前后端口径。 */
export function resolveBackendProfile(backend = 'auto', env = { platform: process.platform, arch: process.arch }) {
  if (backend === 'mac-metal' || backend === 'linux-vulkan-5090') return backend;
  if (backend !== 'auto') {
    throw Object.assign(new RangeError(`backend 只能是 auto、mac-metal 或 linux-vulkan-5090，收到 ${String(backend)}`), {
      code: 'usage.invalid-backend',
      exitCode: 2,
    });
  }
  if (env.platform === 'darwin') return 'mac-metal';
  if (env.platform === 'linux') return 'linux-vulkan-5090';
  return 'mac-metal';
}

/** 将 legacy-page 交付的线性 f32 RGBA 层编码回 IEC 61966-2-1 8 位 sRGB RGB8 缓冲。 */
export function linearF32ToRgb8(bytes, width, height) {
  const expectedBytes = width * height * 16;
  if (bytes.length !== expectedBytes) {
    throw new Error(`颜色层字节数不符：收到 ${bytes.length}，期望 ${expectedBytes}`);
  }
  const linear = new Float32Array(bytes.buffer, bytes.byteOffset, width * height * 4);
  const rgb = Buffer.allocUnsafe(width * height * 3);
  for (let i = 0, j = 0; i < linear.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const v = linear[i + c];
      if (!(v >= 0 && v <= 1)) {
        throw new Error(`颜色层存在越界线性值：${v}`);
      }
      rgb[j++] = Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
    }
  }
  return { width, height, rgb };
}

/** 与 published-baselines.json 同口径的像素哈希：sha256("RGB8 <宽>x<高>\n" + RGB)。 */
export function hashRgb8({ width, height, rgb }) {
  return `sha256:${createHash('sha256').update(`RGB8 ${width}x${height}\n`).update(rgb).digest('hex')}`;
}

/** 对两幅 RGB8 图像实算跨后端容差指标（PSNR / SSIM / fracAbove2 / fracAbove5 / maxDiff）并按标定门判定。 */
export function evaluateCrossBackendFrame(refImg, curImg, thresholds = {}) {
  const base = compareImages(refImg, curImg);
  if (base.sizeMismatch) {
    return {
      ok: false,
      sizeMismatch: true,
      reasons: [`尺寸不匹配：${base.sizeA.join('x')} vs ${base.sizeB.join('x')}`],
      metrics: base,
    };
  }
  let above5 = 0;
  const n = refImg.width * refImg.height;
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    const m = Math.max(
      Math.abs(refImg.rgb[p] - curImg.rgb[p]),
      Math.abs(refImg.rgb[p + 1] - curImg.rgb[p + 1]),
      Math.abs(refImg.rgb[p + 2] - curImg.rgb[p + 2]),
    );
    if (m > 5) above5++;
  }
  const fracAbove5 = round(above5 / n, 8);
  const fracAbove2 = round(base.fracAbove2, 8);
  const psnr = base.identical ? Infinity : base.psnr;
  const ssim = base.ssim;
  const maxDiff = base.maxDiff;
  const reasons = [];
  if (thresholds.psnrMin != null && psnr < thresholds.psnrMin) {
    reasons.push(`PSNR ${psnr} dB 低于门限 ${thresholds.psnrMin} dB`);
  }
  if (thresholds.ssimMin != null && ssim < thresholds.ssimMin) {
    reasons.push(`SSIM ${ssim} 低于门限 ${thresholds.ssimMin}`);
  }
  if (thresholds.maxFracAbove2 != null && fracAbove2 > thresholds.maxFracAbove2) {
    reasons.push(`差 >2 级占比 ${fracAbove2} 超过门限 ${thresholds.maxFracAbove2}`);
  }
  if (thresholds.maxFracAbove5 != null && fracAbove5 > thresholds.maxFracAbove5) {
    reasons.push(`差 >5 级占比 ${fracAbove5} 超过门限 ${thresholds.maxFracAbove5}`);
  }
  return {
    ok: reasons.length === 0,
    reasons,
    metrics: {
      identical: base.identical,
      psnr: Number.isFinite(psnr) ? psnr : null,
      ssim,
      fracAbove2,
      fracAbove5,
      maxDiff,
    },
  };
}

/** 校验 published-baselines.json 中登记的 RTX 5090 标定跨后端容差读数与阈值自洽。 */
export function validateCalibratedBaselineReadings(rtxTol) {
  if (!isPlainObj(rtxTol)) {
    return { ok: false, reasons: ['缺少 rtx5090Tolerance 标定块'], failedFrames: [] };
  }
  const cal = rtxTol.calibratedCrossBackend;
  const thresholds = cal?.thresholds;
  if (!isPlainObj(cal) || !isPlainObj(thresholds) || !Array.isArray(rtxTol.frames) || rtxTol.frames.length === 0) {
    return { ok: false, reasons: ['rtx5090Tolerance 缺少 calibratedCrossBackend 阈值或帧读数'], failedFrames: [] };
  }
  const reasons = [];
  const failedFrames = [];
  if (cal.pass !== true) {
    reasons.push('calibratedCrossBackend.pass 不为 true');
  }
  if (rtxTol.sameMachineExact2x !== true) {
    reasons.push('sameMachineExact2x 不为 true');
  }
  for (const fr of rtxTol.frames) {
    const frameReasons = [];
    if (!HASH_RE.test(String(fr?.hash ?? ''))) frameReasons.push('缺少合法 sha256 哈希');
    if (thresholds.psnrMin != null && !(typeof fr.psnr === 'number' && fr.psnr >= thresholds.psnrMin)) {
      frameReasons.push(`PSNR ${fr.psnr} < ${thresholds.psnrMin}`);
    }
    if (thresholds.ssimMin != null && !(typeof fr.ssim === 'number' && fr.ssim >= thresholds.ssimMin)) {
      frameReasons.push(`SSIM ${fr.ssim} < ${thresholds.ssimMin}`);
    }
    if (thresholds.maxFracAbove2 != null && !(typeof fr.fracAbove2 === 'number' && fr.fracAbove2 <= thresholds.maxFracAbove2)) {
      frameReasons.push(`fracAbove2 ${fr.fracAbove2} > ${thresholds.maxFracAbove2}`);
    }
    if (thresholds.maxFracAbove5 != null && !(typeof fr.fracAbove5 === 'number' && fr.fracAbove5 <= thresholds.maxFracAbove5)) {
      frameReasons.push(`fracAbove5 ${fr.fracAbove5} > ${thresholds.maxFracAbove5}`);
    }
    if (fr.calibratedPass !== true) frameReasons.push('calibratedPass 不为 true');
    if (frameReasons.length > 0) {
      failedFrames.push({ id: fr.id, frame: fr.frame, reasons: frameReasons });
      reasons.push(`${fr.id}：${frameReasons.join('；')}`);
    }
  }
  return {
    ok: reasons.length === 0,
    reasons,
    failedFrames,
    thresholds,
    basis: cal.basis ?? null,
    summary: rtxTol.summary ?? null,
    strict50dBPass: Boolean(rtxTol.strict50dB?.pass),
  };
}

/** 默认通过 legacy-page 真实帧源渲染单部已发布作品（支持 keyframes 或 full 模式）。 */
async function defaultRenderPublishedWork({
  workId,
  workBaseline,
  mode,
  tier,
  repoRoot,
  driver,
  keepRgb,
}) {
  const {
    eventsTable,
    shotInput,
    upgradeFilmV2ToV3,
    THREE_VERSION,
    LEGACY_PAGE_VERSION,
    openLegacyPage,
    loadLegacyLock,
  } = await loadLegacyModules();
  const lock = loadLegacyLock(workId);
  if (lock.sources?.['legacy-page']?.version !== LEGACY_PAGE_VERSION) {
    throw Object.assign(
      new Error(`锁的 legacy-page 版本是 ${lock.sources?.['legacy-page']?.version}，当前帧源是 ${LEGACY_PAGE_VERSION}`),
      { code: 'nightly.published-lock-mismatch' },
    );
  }
  if (lock.sources?.three?.version !== THREE_VERSION) {
    throw Object.assign(
      new Error(`锁的 three 版本是 ${lock.sources?.three?.version}，需要 ${THREE_VERSION}`),
      { code: 'nightly.published-lock-mismatch' },
    );
  }

  const filmDir = path.join(repoRoot, 'films', workId);
  const film = upgradeFilmV2ToV3(JSON.parse(fs.readFileSync(path.join(filmDir, 'film.json'), 'utf8')));
  const events = eventsTable(film);
  const keyframeByFrame = new Map(workBaseline.frames.map((f) => [f.frame, f]));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), `beiming-nightly-${workId}-`));
  const hashes = {};
  const rgbImages = {};
  let totalFramesRendered = 0;
  let gpu = null;

  try {
    for (const shot of film.shots) {
      let targetFrames;
      if (mode === 'full') {
        targetFrames = Array.from({ length: shot.out - shot.in }, (_, i) => shot.in + i);
      } else {
        targetFrames = workBaseline.frames
          .filter((f) => f.frame >= shot.in && f.frame < shot.out)
          .map((f) => f.frame);
      }
      if (targetFrames.length === 0) continue;

      const session = await openLegacyPage(
        shotInput(film, shot.id, events),
        { lock, tier, workspace: ws, filmDir },
        driver ? { driver } : undefined,
      );
      try {
        for (const absFrame of targetFrames) {
          const { meta, layers } = await session.render(absFrame - shot.in, {}, ['color', 'meta']);
          totalFramesRendered += 1;
          gpu = meta.source?.gpu ?? gpu;
          const kf = keyframeByFrame.get(absFrame);
          if (kf) {
            const [height, width] = layers.color.shape;
            const bytes = fs.readFileSync(path.join(ws, layers.color.file));
            const img = linearF32ToRgb8(bytes, width, height);
            hashes[kf.id] = hashRgb8(img);
            if (keepRgb) rgbImages[kf.id] = img;
          }
        }
      } finally {
        await session.close();
      }
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }

  return {
    hashes,
    rgbImages,
    totalFramesRendered,
    env: {
      platform: os.platform(),
      arch: os.arch(),
      three: lock.sources.three.version,
      renderer: gpu ?? '',
    },
  };
}

/** 校验单部已发布作品：Mac 走逐字节哈希；Linux Vulkan / RTX 5090 同时校验同机逐字节哈希（含可选 2 遍一致）与跨后端标定容差门。 */
export async function verifyPublishedWork(workId, {
  baselines,
  baselinesFile = DEFAULT_BASELINES_FILE,
  repoRoot = REPO,
  backend = 'auto',
  mode = 'keyframes',
  tier = 'final',
  verify2x = null,
  verifyEnv = true,
  referenceDir = null,
  referenceFrames = null,
  driver = null,
  renderWork = null,
  runtimeEnv = { platform: process.platform, arch: process.arch },
} = {}) {
  const startedAt = Date.now();
  const doc = baselines ?? loadPublishedBaselines(baselinesFile);
  const workBaseline = doc.works?.[workId];
  if (!workBaseline) {
    return {
      workId,
      ok: false,
      mode,
      backendProfile: resolveBackendProfile(backend, runtimeEnv),
      hashMode: 'unknown',
      totalFramesRendered: 0,
      keyframeCount: 0,
      matchedKeyframes: 0,
      mismatchedFrames: [],
      missingFrames: [],
      sameMachine2xOk: null,
      envCheck: { ok: false, reason: `未在基线清单中登记作品 ${workId}` },
      toleranceGate: { applicable: false, ok: false, mode: 'missing-baseline', reasons: [`缺少作品 ${workId} 基线`] },
      wallMs: Date.now() - startedAt,
      error: { code: 'nightly.missing-work-baseline', message: `未在基线清单中登记作品 ${workId}` },
    };
  }

  const backendProfile = resolveBackendProfile(backend, runtimeEnv);
  const is5090 = backendProfile === 'linux-vulkan-5090';
  const rtxTol = workBaseline.rtx5090Tolerance;
  const do2x = verify2x ?? is5090;

  if (is5090 && !isPlainObj(rtxTol)) {
    return {
      workId,
      ok: false,
      mode,
      backendProfile,
      hashMode: 'rtx5090-rgb8-sha256',
      totalFramesRendered: 0,
      keyframeCount: workBaseline.frames.length,
      matchedKeyframes: 0,
      mismatchedFrames: [],
      missingFrames: workBaseline.frames.map((f) => f.id),
      sameMachine2xOk: null,
      envCheck: { ok: false, reason: '缺少 rtx5090Tolerance 登记项' },
      toleranceGate: { applicable: true, ok: false, mode: 'missing-tolerance', reasons: ['缺少 rtx5090Tolerance 标定块'] },
      wallMs: Date.now() - startedAt,
      error: { code: 'nightly.missing-5090-tolerance', message: `作品 ${workId} 缺少 rtx5090Tolerance 标定项` },
    };
  }

  const expectedFrames = is5090 ? rtxTol.frames : workBaseline.frames;
  const expectedEnv = is5090 ? rtxTol.env : workBaseline.env;
  const expectedHashMap = Object.fromEntries(expectedFrames.map((f) => [f.id, f.hash]));
  const needLiveReference = is5090 && (Boolean(referenceDir) || isPlainObj(referenceFrames));

  const runPass = async (pass) => {
    if (typeof renderWork === 'function') {
      return renderWork({
        workId,
        workBaseline,
        backendProfile,
        mode,
        tier,
        pass,
        expectedFrames,
      });
    }
    return defaultRenderPublishedWork({
      workId,
      workBaseline,
      mode,
      tier,
      repoRoot,
      driver,
      keepRgb: needLiveReference && pass === 1,
    });
  };

  let pass1;
  let pass2 = null;
  try {
    pass1 = await runPass(1);
    if (do2x) {
      pass2 = await runPass(2);
    }
  } catch (e) {
    const isBrowserErr = /browserType\.launch|Executable doesn't exist|无头浏览器|chromium/i.test(String(e?.message ?? ''));
    return {
      workId,
      ok: false,
      mode,
      backendProfile,
      hashMode: is5090 ? (rtxTol.sameMachineGuard ?? 'rtx5090-rgb8-sha256') : 'mac-metal-rgb8-sha256',
      totalFramesRendered: 0,
      keyframeCount: expectedFrames.length,
      matchedKeyframes: 0,
      mismatchedFrames: [],
      missingFrames: expectedFrames.map((f) => f.id),
      sameMachine2xOk: null,
      envCheck: { ok: false, reason: e.message },
      toleranceGate: { applicable: is5090, ok: false, mode: 'render-error', reasons: [e.message] },
      wallMs: Date.now() - startedAt,
      error: {
        code: isBrowserErr ? 'env.browser-launch-failed' : (e.code ?? 'nightly.published-render-error'),
        message: `作品 ${workId} 渲染失败：${e.message}`,
      },
      isBrowserError: isBrowserErr,
    };
  }

  // 1. 环境核对
  const envDiffs = [];
  if (verifyEnv && isPlainObj(expectedEnv)) {
    const actualEnv = pass1.env ?? {};
    for (const key of ['platform', 'arch', 'three', 'renderer']) {
      if (expectedEnv[key] && actualEnv[key] !== expectedEnv[key]) {
        envDiffs.push(`${key} 基线=${expectedEnv[key]}，实际=${actualEnv[key] ?? '未知'}`);
      }
    }
  }
  const envCheck = {
    ok: envDiffs.length === 0,
    expected: expectedEnv ?? null,
    actual: pass1.env ?? null,
    reason: envDiffs.length ? `env-mismatch: ${envDiffs.join('；')}` : null,
  };

  // 2. 逐字节基线哈希核对
  const got1 = pass1.hashes ?? {};
  const missingFrames = [];
  const mismatchedFrames = [];
  const frameResults = [];
  for (const fr of expectedFrames) {
    const actualHash = Object.hasOwn(got1, fr.id) ? got1[fr.id] : null;
    if (!actualHash) {
      missingFrames.push(fr.id);
      frameResults.push({ id: fr.id, frame: fr.frame, expectedHash: fr.hash, actualHash: null, hashMatch: false });
      continue;
    }
    const hashMatch = actualHash === fr.hash;
    if (!hashMatch) mismatchedFrames.push(fr.id);
    frameResults.push({ id: fr.id, frame: fr.frame, expectedHash: fr.hash, actualHash, hashMatch });
  }
  const matchedKeyframes = expectedFrames.length - missingFrames.length - mismatchedFrames.length;
  const hashOk = missingFrames.length === 0 && mismatchedFrames.length === 0;

  // 3. 同机 2 遍独立渲染一致性核对
  let sameMachine2xOk = null;
  const nonDeterministicFrames = [];
  if (do2x && pass2) {
    const got2 = pass2.hashes ?? {};
    for (const fr of expectedFrames) {
      const h1 = Object.hasOwn(got1, fr.id) ? got1[fr.id] : null;
      const h2 = Object.hasOwn(got2, fr.id) ? got2[fr.id] : null;
      if (!h1 || !h2 || h1 !== h2) nonDeterministicFrames.push(fr.id);
    }
    sameMachine2xOk = nonDeterministicFrames.length === 0;
  }

  // 4. Linux Vulkan / RTX 5090 标定跨后端容差门校验
  let toleranceGate;
  if (!is5090) {
    toleranceGate = {
      applicable: false,
      ok: true,
      mode: 'not-applicable-same-backend',
      basis: 'Mac Metal 同机逐字节哈希基线',
      thresholds: null,
      strict50dBPass: null,
      summary: null,
      failedFrames: [],
      reasons: [],
    };
  } else if (needLiveReference) {
    const thresholds = rtxTol.calibratedCrossBackend?.thresholds ?? {};
    const liveFailed = [];
    const liveReasons = [];
    let minPsnr = Infinity;
    let minSsim = Infinity;
    let maxFracAbove2 = 0;
    let maxFracAbove5 = 0;
    let maxDiff = 0;
    for (const fr of expectedFrames) {
      const curImg = pass1.rgbImages?.[fr.id];
      let refImg = referenceFrames?.[workId]?.[fr.id] ?? referenceFrames?.[fr.id] ?? null;
      if (!refImg && referenceDir) {
        const pngPath = path.join(referenceDir, workId, `${fr.id}.png`);
        if (fs.existsSync(pngPath)) {
          const { decodePNG } = await loadLegacyModules();
          refImg = decodePNG(fs.readFileSync(pngPath));
        }
      }
      if (!curImg || !refImg) {
        liveFailed.push({ id: fr.id, frame: fr.frame, reasons: [!curImg ? '缺少当前渲染像素' : '缺少参考帧图像'] });
        liveReasons.push(`${fr.id} 缺少跨后端比对图像`);
        continue;
      }
      const ev = evaluateCrossBackendFrame(refImg, curImg, thresholds);
      if (ev.metrics?.psnr != null) minPsnr = Math.min(minPsnr, ev.metrics.psnr);
      if (typeof ev.metrics?.ssim === 'number') minSsim = Math.min(minSsim, ev.metrics.ssim);
      if (typeof ev.metrics?.fracAbove2 === 'number') maxFracAbove2 = Math.max(maxFracAbove2, ev.metrics.fracAbove2);
      if (typeof ev.metrics?.fracAbove5 === 'number') maxFracAbove5 = Math.max(maxFracAbove5, ev.metrics.fracAbove5);
      if (typeof ev.metrics?.maxDiff === 'number') maxDiff = Math.max(maxDiff, ev.metrics.maxDiff);
      if (!ev.ok) {
        liveFailed.push({ id: fr.id, frame: fr.frame, reasons: ev.reasons, metrics: ev.metrics });
        liveReasons.push(`${fr.id}：${ev.reasons.join('；')}`);
      }
    }
    toleranceGate = {
      applicable: true,
      ok: liveFailed.length === 0,
      mode: 'live-reference',
      basis: rtxTol.calibratedCrossBackend?.basis ?? null,
      thresholds,
      strict50dBPass: minPsnr >= 50 && maxFracAbove5 <= 0.001,
      summary: {
        totalFrames: expectedFrames.length,
        minPsnr: Number.isFinite(minPsnr) ? minPsnr : null,
        minSsim: Number.isFinite(minSsim) ? minSsim : null,
        maxFracAbove2,
        maxFracAbove5,
        maxDiff,
      },
      failedFrames: liveFailed,
      reasons: liveReasons,
    };
  } else {
    const calCheck = validateCalibratedBaselineReadings(rtxTol);
    toleranceGate = {
      applicable: true,
      ok: Boolean(calCheck.ok && hashOk),
      mode: 'calibrated-baseline',
      basis: calCheck.basis,
      thresholds: calCheck.thresholds ?? null,
      strict50dBPass: calCheck.strict50dBPass ?? null,
      summary: calCheck.summary ?? null,
      failedFrames: calCheck.failedFrames,
      reasons: hashOk ? calCheck.reasons : [...calCheck.reasons, '同机逐字节哈希失配，无法沿用标定跨后端读数'],
    };
  }

  const failures = [];
  if (!envCheck.ok) failures.push(envCheck.reason);
  if (!hashOk) failures.push(`基线哈希未通过（缺 ${missingFrames.length} 帧，失配 ${mismatchedFrames.length} 帧）`);
  if (sameMachine2xOk === false) failures.push(`同机 2 遍渲染非确定性漂移（帧：${nonDeterministicFrames.join(', ')}）`);
  if (toleranceGate.applicable && !toleranceGate.ok) {
    failures.push(`标定跨后端容差门未通过（${toleranceGate.reasons.join('；')}）`);
  }

  const ok = failures.length === 0;
  return {
    workId,
    ok,
    mode,
    backendProfile,
    hashMode: is5090 ? (rtxTol.sameMachineGuard ?? 'rtx5090-rgb8-sha256') : 'mac-metal-rgb8-sha256',
    totalFramesRendered: (pass1.totalFramesRendered ?? expectedFrames.length) + (pass2 ? (pass2.totalFramesRendered ?? expectedFrames.length) : 0),
    keyframeCount: expectedFrames.length,
    matchedKeyframes,
    mismatchedFrames,
    missingFrames,
    nonDeterministicFrames,
    sameMachine2xOk,
    envCheck,
    toleranceGate,
    frames: frameResults,
    wallMs: Date.now() - startedAt,
    error: ok ? null : { code: `nightly.published-work-failed`, message: `作品 ${workId}：${failures.join('；')}` },
  };
}

/** 按夜间预算与轮跑一半策略执行已发布作品重建与校验，产出完整结构化汇总。 */
export async function runPublishedWorksRebuild({
  baselinesFile = DEFAULT_BASELINES_FILE,
  baselines = null,
  repoRoot = REPO,
  date = new Date().toISOString().slice(0, 10),
  splitHalf = 'auto',
  worksFilter = null,
  estimatedWallSec = null,
  maxWallSec = null,
  backend = 'auto',
  mode = 'keyframes',
  tier = 'final',
  verify2x = null,
  verifyEnv = true,
  referenceDir = null,
  referenceFrames = null,
  driver = null,
  renderWork = null,
  runtimeEnv = { platform: process.platform, arch: process.arch },
} = {}) {
  const startedAt = Date.now();
  const doc = baselines ?? loadPublishedBaselines(baselinesFile);
  const schedule = planNightlyWorkSchedule({
    baselines: doc,
    date,
    splitHalf,
    worksFilter,
    estimatedWallSec,
    maxWallSec,
  });
  const backendProfile = resolveBackendProfile(backend, runtimeEnv);

  const workResults = [];
  let browserError = null;
  for (const workId of schedule.selectedWorks) {
    const res = await verifyPublishedWork(workId, {
      baselines: doc,
      baselinesFile,
      repoRoot,
      backend: backendProfile,
      mode,
      tier,
      verify2x,
      verifyEnv,
      referenceDir,
      referenceFrames,
      driver,
      renderWork,
      runtimeEnv,
    });
    workResults.push(res);
    if (res.isBrowserError) {
      browserError = res.error;
      break;
    }
  }

  const wallMs = Date.now() - startedAt;
  const actualWallSec = round(wallMs / 1000, 3);
  const utilizationRatio = round(actualWallSec / schedule.maxWallSec, 4);
  const withinBudget = actualWallSec <= schedule.maxWallSec;
  const passedWorks = workResults.filter((w) => w.ok).map((w) => w.workId);
  const failedWorks = workResults.filter((w) => !w.ok).map((w) => w.workId);

  const hashPass = workResults.length > 0 && workResults.every(
    (w) => w.missingFrames.length === 0 && w.mismatchedFrames.length === 0 && w.sameMachine2xOk !== false && w.envCheck.ok,
  );
  const hashStatus = workResults.length === 0 ? 'not-run' : hashPass ? 'pass' : 'fail';

  const applicableTolerance = workResults.filter((w) => w.toleranceGate?.applicable);
  const toleranceStatus = applicableTolerance.length === 0
    ? 'not-applicable'
    : applicableTolerance.every((w) => w.toleranceGate.ok) ? 'pass' : 'fail';

  const ok = !browserError && workResults.length === schedule.selectedWorks.length && failedWorks.length === 0 && withinBudget;

  return {
    ok,
    backendProfile,
    mode,
    baselinesSchema: doc.schema,
    registeredWorks: Object.keys(doc.works ?? {}),
    schedule: {
      ...schedule,
      actualWallSec,
      actualUtilizationRatio: utilizationRatio,
      withinBudget,
      recommendSplitHalfNextNight: !withinBudget || schedule.estimatedFullWallSec > schedule.triggerAboveSec,
    },
    counts: {
      registeredTotal: schedule.allWorks.length,
      selectedTotal: schedule.selectedWorks.length,
      executedTotal: workResults.length,
      passedTotal: passedWorks.length,
      failedTotal: failedWorks.length,
      deferredTotal: schedule.nextDayWorks.length,
    },
    passedWorks,
    failedWorks,
    hashStatus,
    toleranceStatus,
    works: workResults,
    wallMs,
    browserError,
    error: ok
      ? null
      : browserError
        ? browserError
        : !withinBudget
          ? {
              code: 'nightly.budget-exceeded',
              message: `已发布作品夜间重建实测耗时 ${actualWallSec} 秒超过预算上限 ${schedule.maxWallSec} 秒（建议启用 alternate-half-nightly 轮跑一半）`,
            }
          : {
              code: 'nightly.published-works-failed',
              message: `已发布作品重建未通过（${failedWorks.length}/${schedule.selectedWorks.length} 失败：${failedWorks.join('、')}）`,
            },
  };
}
