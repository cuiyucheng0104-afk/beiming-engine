// 夜间重建串行流水线编排、结构化 Markdown/JSON 报告与看板可控栏数据映射（tools/nightly/report.mjs）。
// 严禁在公开报告字段或看板输入中泄露本机绝对路径、用户名或裸 SHA-256 哈希。
import path from 'node:path';

export const SERIAL_PIPELINE_STAGES = Object.freeze([
  Object.freeze({ id: 'integration-tests', label: '全量集成测试', order: 1, blocking: true, defaultCommand: 'node tools/run-tests.mjs --json' }),
  Object.freeze({ id: 'mini-exam', label: '小卷', order: 2, blocking: true, defaultCommand: 'node beiming/bench/exam.mjs --json' }),
  Object.freeze({ id: 'final-render', label: '终渲', order: 3, blocking: true, defaultCommand: 'node tools/nightly/rebuild.mjs --probe-only' }),
  Object.freeze({ id: 'published-rebuild', label: '已发布作品重建/容差校验', order: 4, blocking: true, defaultCommand: 'node tools/nightly/rebuild.mjs' }),
  Object.freeze({ id: 'lab-status', label: '实验室状态汇总', order: 5, blocking: true, defaultCommand: 'built-in:lab-status' }),
]);

const STAGE_IDS = new Set(SERIAL_PIPELINE_STAGES.map((s) => s.id));
const ALLOWED_STATUSES = new Set(['pass', 'fail', 'error', 'skipped', 'not-run']);
const isPlainObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const round = (v, digits = 6) => Math.round(v * 10 ** digits) / 10 ** digits;

/** 将文件路径归一化为公开安全的相对 POSIX 路径，杜绝本机绝对路径进入报告或看板。 */
export function sanitizePublicPath(filePath, repoRoot) {
  if (typeof filePath !== 'string' || !filePath.trim()) return 'out/nightly-rebuild/report.json';
  const normalized = filePath.replace(/\\/g, '/');
  if (repoRoot) {
    const rel = path.relative(repoRoot, filePath).replace(/\\/g, '/');
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !/^[a-zA-Z]:\//.test(rel)) {
      return rel;
    }
  }
  if (!path.isAbsolute(filePath) && !/^[a-zA-Z]:[\\/]/.test(filePath) && !normalized.startsWith('..')) {
    return normalized;
  }
  return path.posix.basename(normalized) || 'report.json';
}

/** 解析上游传入的串行阶段结果（支持数组、{ stages } 或按阶段 id 索引的对象）。 */
export function normalizeExternalStageResults(raw) {
  if (raw === undefined || raw === null) return new Map();
  const map = new Map();
  let entries = [];
  if (Array.isArray(raw)) {
    entries = raw;
  } else if (isPlainObj(raw) && Array.isArray(raw.stages)) {
    entries = raw.stages;
  } else if (isPlainObj(raw)) {
    entries = Object.entries(raw).map(([id, val]) => (isPlainObj(val) ? { id, ...val } : { id, ok: Boolean(val) }));
  } else {
    throw Object.assign(new TypeError('stageResults 必须是数组、含 stages 的对象或按阶段 id 索引的对象'), {
      code: 'usage.invalid-stage-results',
      exitCode: 2,
    });
  }

  for (const item of entries) {
    if (!isPlainObj(item) || typeof item.id !== 'string' || !STAGE_IDS.has(item.id)) {
      throw Object.assign(new RangeError(`未知流水线阶段 id：${String(item?.id)}`), {
        code: 'usage.invalid-stage-results',
        exitCode: 2,
      });
    }
    const status = typeof item.status === 'string'
      ? item.status
      : item.ok === true
        ? 'pass'
        : item.ok === false
          ? 'fail'
          : 'not-run';
    if (!ALLOWED_STATUSES.has(status)) {
      throw Object.assign(new RangeError(`阶段 ${item.id} 的状态非法：${status}`), {
        code: 'usage.invalid-stage-results',
        exitCode: 2,
      });
    }
    const ok = status === 'pass' ? true : (status === 'fail' || status === 'error') ? false : null;
    if (typeof item.ok === 'boolean' && ok !== null && item.ok !== ok) {
      throw Object.assign(new RangeError(`阶段 ${item.id} 的 ok(${item.ok}) 与 status(${status}) 矛盾`), {
        code: 'usage.invalid-stage-results',
        exitCode: 2,
      });
    }
    const wallMs = typeof item.wallMs === 'number' && Number.isFinite(item.wallMs) && item.wallMs >= 0 ? Math.round(item.wallMs) : 0;
    map.set(item.id, {
      id: item.id,
      status,
      ok,
      wallMs,
      blocking: typeof item.blocking === 'boolean' ? item.blocking : undefined,
      summary: typeof item.summary === 'string' ? item.summary : '',
      command: typeof item.command === 'string' ? item.command : undefined,
      error: isPlainObj(item.error)
        ? { code: String(item.error.code ?? `stage.${item.id}.failed`), message: String(item.error.message ?? '阶段失败') }
        : ok === false
          ? { code: `stage.${item.id}.failed`, message: typeof item.summary === 'string' && item.summary ? item.summary : `阶段 ${item.id} 未通过` }
          : null,
    });
  }
  return map;
}

/** 组装 5 阶段串行夜间流水线报告（任一阻断项红灯即置 pipeline.ok = false）。 */
export function buildSerialPipelineReport({
  externalStages = new Map(),
  executedStages = new Map(),
} = {}) {
  const stages = SERIAL_PIPELINE_STAGES.map((def) => {
    const entry = executedStages.get(def.id) ?? externalStages.get(def.id) ?? null;
    if (!entry) {
      return {
        id: def.id,
        label: def.label,
        order: def.order,
        blocking: def.blocking,
        status: 'not-run',
        ok: null,
        wallMs: 0,
        command: def.defaultCommand,
        summary: '本轮未直接执行（可由上游作业结果注入或启用 --run-pipeline 串行执行）',
        error: null,
      };
    }
    const blocking = entry.blocking ?? def.blocking;
    const status = entry.status ?? (entry.ok === true ? 'pass' : entry.ok === false ? 'fail' : 'not-run');
    const ok = status === 'pass' ? true : (status === 'fail' || status === 'error') ? false : null;
    return {
      id: def.id,
      label: def.label,
      order: def.order,
      blocking,
      status,
      ok,
      wallMs: typeof entry.wallMs === 'number' && Number.isFinite(entry.wallMs) && entry.wallMs >= 0 ? Math.round(entry.wallMs) : 0,
      command: entry.command ?? def.defaultCommand,
      summary: entry.summary ?? '',
      error: entry.error ?? (ok === false ? { code: `stage.${def.id}.failed`, message: `${def.label}未通过` } : null),
    };
  });

  const blockingFailedStages = stages.filter((s) => s.blocking && (s.ok === false || s.status === 'fail' || s.status === 'error'));
  const totalWallMs = stages.reduce((sum, s) => sum + s.wallMs, 0);

  return {
    mode: 'serial',
    ok: blockingFailedStages.length === 0,
    totalWallMs,
    executedCount: stages.filter((s) => s.status !== 'not-run').length,
    passedCount: stages.filter((s) => s.status === 'pass').length,
    failedCount: stages.filter((s) => s.status === 'fail' || s.status === 'error').length,
    blockingFailedIds: blockingFailedStages.map((s) => s.id),
    stages,
  };
}

/** 汇总所有阻断级红灯告警（用于报告置顶展示与非零退出判定）。 */
export function collectBlockingAlerts({ pipeline, probe, published, budget, topError } = {}) {
  const alerts = [];
  const seen = new Set();
  const push = (source, code, message) => {
    const key = `${source}|${code}|${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    alerts.push({ severity: 'blocking', source, code, message });
  };

  if (topError) {
    push('nightly-rebuild', topError.code ?? 'nightly.error', topError.message ?? '夜间重建失败');
  }

  for (const stage of pipeline?.stages ?? []) {
    if (stage.blocking && (stage.ok === false || stage.status === 'fail' || stage.status === 'error')) {
      push(`stage:${stage.id}`, stage.error?.code ?? `stage.${stage.id}.failed`, `${stage.label}红灯：${stage.error?.message ?? (stage.summary || '未通过')}`);
    }
  }

  if (probe && probe.ok === false) {
    push(
      'final-render',
      probe.error?.code ?? 'rebuild.failed',
      probe.error?.message ?? `加锁探针重建未通过（${probe.filmId ?? 'probe'}）`,
    );
  }

  if (published && published.ok === false) {
    for (const work of published.works ?? []) {
      if (!work.ok) {
        push(`published:${work.workId}`, work.error?.code ?? 'nightly.published-work-failed', work.error?.message ?? `已发布作品 ${work.workId} 未通过`);
      }
    }
    if ((published.works ?? []).every((w) => w.ok) && published.error) {
      push('published-rebuild', published.error.code ?? 'nightly.published-works-failed', published.error.message);
    }
  }

  if (budget && budget.withinBudget === false) {
    push(
      'budget',
      'nightly.budget-exceeded',
      `夜间总耗时 ${budget.actualWallSec} 秒超出上限 ${budget.maxWallSec} 秒（占比 ${(budget.actualUtilizationRatio * 100).toFixed(2)}%）`,
    );
  }

  return alerts;
}

/**
 * 组装可供 beiming/bench/board.mjs 直接消费的看板可控栏数据（--extra 或 --nightly-report）。
 * 100% 公开安全（无本机绝对路径、无裸哈希），并严格保持与 buildBoard 的 rebuild / nightlyRebuild 口径一致。
 */
export function buildBoardControllabilityPayload({
  ok,
  date,
  recordedAt,
  reportPath,
  probe = null,
  published = null,
  budget = null,
  wallMs = 0,
} = {}) {
  const safeWallMs = typeof wallMs === 'number' && Number.isFinite(wallMs) && wallMs >= 0 ? Math.round(wallMs) : 0;
  const maxWallSec = budget?.maxWallSec ?? 7200;
  const utilizationRatio = round(safeWallMs / (maxWallSec * 1000), 6);
  const withinBudget = safeWallMs <= maxWallSec * 1000;

  const totalWorks = published?.counts?.registeredTotal ?? 0;
  const coveredWorks = published?.schedule?.selectedWorks ? [...published.schedule.selectedWorks] : [];
  const nextDayWorks = published?.schedule?.nextDayWorks ? [...published.schedule.nextDayWorks] : [];
  const passedWorks = published?.counts?.passedTotal ?? 0;
  const splitHalfActive = Boolean(published?.schedule?.splitHalfActive);
  const policyMode = published?.schedule?.policyMode ?? 'alternate-half-nightly';

  // 综合哈希状态：探针与已发布作品均通过才为 pass
  const probeOk = probe ? Boolean(probe.ok) : null;
  const pubHash = published?.hashStatus ?? 'not-run';
  let hashStatus = 'not-run';
  if (probeOk === false || pubHash === 'fail') hashStatus = 'fail';
  else if (probeOk === true || pubHash === 'pass') hashStatus = 'pass';

  const toleranceStatus = published?.toleranceStatus ?? 'not-run';

  // 兼容既有 board.mjs rebuild 三栏 tally（exact / tolerance / nightlyLegacy）
  const exactItems = [];
  if (probeOk !== null) exactItems.push({ pass: probeOk });
  for (const w of published?.works ?? []) {
    const exactOk = Boolean(w.missingFrames?.length === 0 && w.mismatchedFrames?.length === 0 && w.sameMachine2xOk !== false && w.envCheck?.ok);
    exactItems.push({ pass: exactOk });
  }
  const toleranceItems = (published?.works ?? [])
    .filter((w) => w.toleranceGate?.applicable)
    .map((w) => ({ pass: Boolean(w.toleranceGate.ok) }));
  const nightlyLegacyItems = (published?.works ?? []).map((w) => ({ pass: Boolean(w.ok) }));

  const rebuild = {};
  if (exactItems.length > 0) {
    rebuild.exact = { passed: exactItems.filter((x) => x.pass).length, total: exactItems.length };
  }
  if (toleranceItems.length > 0) {
    rebuild.tolerance = { passed: toleranceItems.filter((x) => x.pass).length, total: toleranceItems.length };
  }
  if (nightlyLegacyItems.length > 0) {
    rebuild.nightlyLegacy = { passed: nightlyLegacyItems.filter((x) => x.pass).length, total: nightlyLegacyItems.length };
  }

  return {
    ...(Object.keys(rebuild).length > 0 ? { rebuild } : {}),
    nightlyRebuild: {
      ok: Boolean(ok),
      date,
      recordedAt,
      reportPath,
      coverage: {
        totalWorks,
        coveredWorks,
        nextDayWorks,
        passedWorks,
        splitHalfActive,
        policyMode,
      },
      hashStatus,
      toleranceStatus,
      wallMs: safeWallMs,
      budgetMaxWallSec: maxWallSec,
      budgetUtilizationRatio: utilizationRatio,
      withinBudget,
    },
  };
}

const fmtSec = (ms) => `${(ms / 1000).toFixed(2)}s`;
const fmtPct = (ratio) => (typeof ratio === 'number' && Number.isFinite(ratio) ? `${(ratio * 100).toFixed(2)}%` : '—');
const statusBadge = (status) => ({
  pass: '通过 (pass)',
  fail: '红灯 (fail)',
  error: '出错 (error)',
  skipped: '跳过 (skipped)',
  'not-run': '未执行 (not-run)',
}[status] ?? String(status));

/** 渲染每日夜间重建 Markdown 摘要报告（阻断告警置顶 + 串行阶段清单 + 预算轮跑策略 + 作品明细 + 看板可控栏字段）。 */
export function renderNightlyMarkdownReport(report) {
  const lines = [];
  const overallLabel = report.ok ? '通过（GREEN）' : `红灯阻断（RED，exit ${report.exitCode}）`;

  lines.push(`# 北冥每日夜间重建报告（${report.date ?? report.createdAt?.slice(0, 10) ?? '未知日期'}）`);
  lines.push('');

  if (Array.isArray(report.alerts) && report.alerts.length > 0) {
    lines.push('> [!CAUTION]');
    lines.push(`> **阻断告警（共 ${report.alerts.length} 项）—— 本轮夜间流水线红灯（exit ${report.exitCode}）**`);
    lines.push('');
    for (const alert of report.alerts) {
      lines.push(`- **[${alert.source}]** \`${alert.code}\`：${alert.message}`);
    }
    lines.push('');
  }

  lines.push('## 总览');
  lines.push('');
  lines.push('| 字段 | 值 |');
  lines.push('| --- | --- |');
  lines.push(`| 总结论 | ${overallLabel} |`);
  lines.push(`| 报告日期 / 时间戳 | ${report.date ?? '—'} / ${report.createdAt ?? '—'} |`);
  lines.push(`| 运行后端口径 | ${report.published?.backendProfile ?? report.labStatus?.backendProfile ?? 'mac-metal'} |`);
  lines.push(`| 总墙钟耗时 | ${fmtSec(report.wallMs ?? 0)}（${report.wallMs ?? 0} ms） |`);
  if (report.budget) {
    lines.push(`| 预算上限与占比 | ${report.budget.maxWallSec}s（${(report.budget.maxWallSec / 3600).toFixed(1)}h），实测占比 ${fmtPct(report.budget.actualUtilizationRatio)}，预算内：${report.budget.withinBudget ? '是' : '否'} |`);
  }
  lines.push(`| 报告路径 | \`${report.boardControllability?.nightlyRebuild?.reportPath ?? 'out/nightly-rebuild/report.json'}\` |`);
  lines.push('');

  if (report.pipeline?.stages?.length) {
    lines.push('## 串行流水线阶段清单');
    lines.push('');
    lines.push('| 顺序 | 阶段 | 阻断项 | 状态 | 耗时 | 摘要 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const st of report.pipeline.stages) {
      const summary = String(st.summary || st.error?.message || '—').replace(/\|/g, '\\|');
      lines.push(`| ${st.order} | ${st.label} (\`${st.id}\`) | ${st.blocking ? '是' : '否'} | ${statusBadge(st.status)} | ${fmtSec(st.wallMs)} | ${summary} |`);
    }
    lines.push('');
  }

  if (report.budget) {
    const b = report.budget;
    lines.push('## 夜间预算与 2 小时轮跑一半策略');
    lines.push('');
    lines.push('| 项 | 取值 |');
    lines.push('| --- | --- |');
    lines.push(`| 预算上限 | ${b.maxWallSec} 秒（触发阈值 ${b.triggerAboveSec} 秒） |`);
    lines.push(`| 轮跑策略 | \`${b.policyMode}\`（当前${b.splitHalfActive ? `已启用，原因：${b.splitHalfReason}` : `未触发，原因：${b.splitHalfReason}`}） |`);
    lines.push(`| 当日日期与奇偶 | ${b.date}（${b.dayParity === 'even' ? '偶数日' : '奇数日'}） |`);
    lines.push(`| 全量预估耗时 / 占比 | ${b.estimatedFullWallSec} 秒 / ${fmtPct(b.estimatedUtilizationRatio)} |`);
    lines.push(`| 实测耗时 / 占比 | ${b.actualWallSec} 秒 / ${fmtPct(b.actualUtilizationRatio)} |`);
    lines.push(`| 本晚覆盖集 | ${b.selectedWorks?.length ? b.selectedWorks.map((w) => `\`${w}\``).join('、') : '无'} |`);
    lines.push(`| 次日待跑集 | ${b.nextDayWorks?.length ? b.nextDayWorks.map((w) => `\`${w}\``).join('、') : '无（本晚已全量覆盖）'} |`);
    lines.push('');
  }

  if (report.published?.works?.length) {
    lines.push('## 已发布作品重建与跨后端容差明细');
    lines.push('');
    lines.push('| 作品 | 模式 | 后端口径 | 关键帧逐字节匹配 | 同机 2 遍 | 标定跨后端容差门 | 最低 PSNR / SSIM / >5 级占比 | 耗时 | 结论 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const w of report.published.works) {
      const tol = w.toleranceGate;
      const tolText = !tol?.applicable
        ? '不适用（同后端逐字节）'
        : tol.ok
          ? `通过（${tol.mode}）`
          : `红灯（${tol.reasons?.join('；') || '超容差'}）`;
      const metricsText = tol?.summary
        ? `${tol.summary.minPsnr ?? '∞'} dB / ${tol.summary.minSsim ?? '—'} / ${tol.summary.maxFracAbove5 != null ? fmtPct(tol.summary.maxFracAbove5) : '—'}`
        : '—';
      const exact2xText = w.sameMachine2xOk === null ? '单遍基线核对' : w.sameMachine2xOk ? '一致' : '漂移';
      lines.push(`| \`${w.workId}\` | ${w.mode} | ${w.backendProfile} | ${w.matchedKeyframes}/${w.keyframeCount} | ${exact2xText} | ${tolText.replace(/\|/g, '\\|')} | ${metricsText} | ${fmtSec(w.wallMs)} | ${w.ok ? '通过' : '红灯'} |`);
    }
    lines.push('');
  }

  lines.push('## 加锁探针终渲与看板可控栏接入');
  lines.push('');
  lines.push(`- 探针样片 \`${report.filmId ?? 'skeleton-calib'}\`：逐位一致帧 ${report.identicalFrames ?? 0}/${report.totalFrames ?? 0}，锁校验 \`${report.lockCheck ?? '—'}\`，失配交付件 ${report.mismatchedDeliverables?.length ?? 0}。`);
  if (report.controllabilityRow) {
    lines.push(`- 可控栏行（\`controllability-row/0.1\`）：\`overallPass=${report.controllabilityRow.overallPass}\`，\`legacyNightlyPass=${String(report.controllabilityRow.legacyNightlyPass)}\`。`);
  }
  if (report.boardControllability?.nightlyRebuild) {
    const nr = report.boardControllability.nightlyRebuild;
    lines.push(`- 看板可控栏字段：\`ok=${nr.ok}\`，覆盖 ${nr.coverage.passedWorks}/${nr.coverage.coveredWorks.length}（全量 ${nr.coverage.totalWorks} 部），哈希 \`${nr.hashStatus}\`，容差 \`${nr.toleranceStatus}\`，总耗时 ${fmtSec(nr.wallMs)}（预算占比 ${fmtPct(nr.budgetUtilizationRatio)}）。`);
  }
  lines.push('');

  return `${lines.join('\n')}`;
}
