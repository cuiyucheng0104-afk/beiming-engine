// 北冥仓库 · 绘制贴图的后台任务（film paint-act 用 startJob 启动，tools/film/lib/worker.mjs 执行）。
//   paintTask(ctx) → { session, painted, reused, coverage, outputs, aigc, spentUsd }
//     ctx.args = { plan: 计划号, approval: 审批单文件名或 null }；ctx.filmDir 绝对路径；ctx.signal 取消；ctx.emit 写事件
// 工作期间当前目录是任务目录：一律用绝对路径。绘制命令只经 proc.exec 起（任务结束时工作进程会清理它）。
// 无论成败都在 finally 里结算台账（没正常结束时在途的那一张也算已花）、更新成败记忆；之后强检溯源记录和 AI 生成声明。
import fs from 'node:fs';
import path from 'node:path';
import { checkProvenance } from '../../paint/lib/provenance.mjs';
import { sha256 } from '../../lib/cli.mjs';
import { EXIT, FilmError } from './exit.mjs';
import { exec } from './proc.mjs';
import { ROOT } from './repo.mjs';
import { loadFilm } from './spec.mjs';
import {
  absArgv, aigcProblems, chargedMicro, cleanPaintEnv, fromMicro, hasLedger, readMemory, readPlan, settleLedger, updateMemory, writeMemory,
} from './spend.mjs';

const PAINT_CLI = path.join(ROOT, 'tools', 'paint', 'cli.mjs');
const STARTUP_SEC = 600;   // 起浏览器、投射与整合留的时间

function readRun(out) {
  try { return JSON.parse(fs.readFileSync(path.join(out, 'paint-run.json'), 'utf8')); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new FilmError(EXIT.CONTRACT, 'paint-session', `绘制会话记录读不出来：${e.message}`, '删掉这个会话目录重新出计划');
  }
}

const provenanceError = message => new FilmError(EXIT.CONTRACT, 'paint-provenance', message, '重跑 film paint-act；还不对就删掉会话目录重新出计划');

export async function paintTask(ctx) {
  const { filmDir } = ctx;
  const plan = readPlan(filmDir, ctx.args.plan);
  const approval = ctx.args.approval ?? null;
  const out = path.join(filmDir, ...plan.out.split('/'));
  const before = new Set(Object.keys(readRun(out)?.views ?? {}));
  const ledger = approval !== null && hasLedger(filmDir, approval) ? approval : null;
  // 台账只由这个任务改写：启动方不再写，免得和这里的结算互相覆盖
  if (ledger) settleLedger(filmDir, ledger, { jobId: path.basename(ctx.jobDir) });
  ctx.emit('paint-start', { plan: plan.id, session: plan.session, calls: plan.calls });

  const timeoutSec = Math.ceil(plan.calls * plan.timeoutMs / 1000) + STARTUP_SEC;
  let res = null, failure = null, envelope = null, painted;
  const charged = ok => fromMicro(chargedMicro({ painted, calls: plan.calls, unitUsd: plan.unitUsd, ok }));
  try {
    res = await exec(process.execPath, [PAINT_CLI, ...absArgv(plan.argv), '--out', out, '--json'], {
      cwd: ROOT, env: cleanPaintEnv(process.env), signal: ctx.signal, timeoutSec, quiet: true,
      okCodes: [0, 1, 2, 3, 4, 5, 124, 130, 143], label: 'paint',
    });
    try { envelope = JSON.parse(res.stdout); } catch { envelope = null; }
  } catch (e) {
    failure = e;
  } finally {
    const run = readRun(out);
    const after = Object.keys(run?.views ?? {});
    painted = after.filter(id => !before.has(id)).length;
    const code = res ? res.code : failure?.exitCode ?? EXIT.RUN;
    if (ledger) {
      const status = code === 0 ? 'done' : ctx.signal.aborted || code === 130 || code === 143 ? 'cancelled' : 'failed';
      settleLedger(filmDir, ledger, { spentUsd: charged(code === 0), status });
    }
    if (run?.plan) {
      let failedView = null, error = null;
      if ([1, 3, 124].includes(code)) {
        const done = new Set(after);
        failedView = run.plan.waves.flat().find(id => !done.has(String(id))) ?? null;
        error = envelope?.error?.code ?? failure?.code ?? null;
      }
      const mem = updateMemory(readMemory(filmDir), {
        meshSha: plan.model.sha256, session: plan.session, planViews: run.plan.views, before, after, failedView, error,
      });
      writeMemory(filmDir, mem);
    }
  }
  if (failure) throw failure;
  if (!envelope) throw new FilmError(EXIT.RUN, 'paint-envelope', '绘制命令的输出读不出来', null);
  if (!envelope.ok) throw new FilmError(envelope.exitCode, envelope.error?.code, envelope.error?.message ?? '绘制失败', envelope.error?.hint ?? null);

  // 溯源强检
  const entry = envelope.outputs.find(o => o.kind === 'provenance');
  let text;
  try { text = fs.readFileSync(path.join(out, 'provenance.json')); } catch { throw provenanceError('没有溯源记录 provenance.json'); }
  if (!entry || entry.sha256 !== sha256(text)) throw provenanceError('溯源记录和绘制命令报的不一致');
  let doc;
  try { doc = JSON.parse(text); } catch { throw provenanceError('溯源记录不是 JSON'); }
  const [problem] = checkProvenance(doc);
  if (problem !== undefined) throw provenanceError(`溯源记录不合格：${problem}`);
  if (doc.aigc.contains) {
    const [p] = aigcProblems(loadFilm(filmDir).raw, true);
    if (p) throw new FilmError(EXIT.CONTRACT, 'paint-aigc', p, '在 film.json 写 "aigc": { "contains": true, "kinds": ["visual"], "tools": ["ComfyUI"] }');
  }
  const { data } = envelope;
  const spentUsd = charged(true);
  ctx.emit('paint-done', { session: data.session, painted, spentUsd });
  // 产物路径相对作品目录（信封里的是相对仓库根，作品链进 films/ 时会是绝对路径）
  const outputs = data.outputs.map(o => ({ path: `${plan.out}/${o.path}`, sha256: o.sha256 }));
  return { session: data.session, painted, reused: data.reused, coverage: data.coverage, outputs, aigc: data.aigc, spentUsd };
}
