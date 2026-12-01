import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { atomicWrite, checkJobId, checkKeep, locateOwned, openWorkspace, processIsAlive, readText, retrySharing, safePath } from './workspace.mjs';
import { appendSettlement, isPlainObject, measureDiskBytes, prepareSettlement, quoteFromDraft, readJobLedger, summarizeJobLedger, withFileLock } from './ledger.mjs';
import { defaultScheduler } from './scheduler.mjs';

const terminal = new Set(['succeeded', 'failed', 'canceled', 'stopped']);
const transitions = {
  queued: new Set(['running', 'canceled']),
  running: terminal,
};
const active = new Map();
// 发出停止信号（取消、抢占）之后等执行器回报用量的上限。比远程派发的 REPORT_GRACE_MS（30 秒）长，
// 多出来的是强杀进程组与排空管道的余量，正常情况下由执行器自己的回报定案；等满了这一轮按待补账收尾。
export const SETTLE_GRACE_MS = 45_000;
// 本进程收到的晚到回报写不进 job.json 时（等锁超时、文件暂时读不了），按这个间隔起、翻倍重试，封顶 60 秒，直到写进为止。
const LATE_RETRY_MS = 1_000;
const LATE_RETRY_MAX_MS = 60_000;

function runningRecover(job, attempt) {
  return job.events.findLast(event => event.type === 'running' && event.attempt === attempt)?.recover;
}

function jsonValue(value, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return value;
  if (typeof value !== 'object' || ancestors.has(value)) throw new TypeError('作业数据必须是纯 JSON 值。');
  const array = Array.isArray(value);
  if (!array && !isPlainObject(value)) throw new TypeError('作业数据必须是纯 JSON 值。');
  ancestors.add(value);
  const copy = array ? Array.from(value, item => jsonValue(item, ancestors)) :
    Object.fromEntries(Object.entries(value).map(([key, item]) => [key, jsonValue(item, ancestors)]));
  ancestors.delete(value);
  return copy;
}

function addEvent(job, type, details) {
  const seq = job.events.length + 1;
  job.events.push({ seq, attempt: job.attempt, type, ...details });
  return seq;
}

function transition(job, status, details) {
  if (!transitions[job.status]?.has(status)) throw new Error(`作业状态不能从 ${job.status} 转到 ${status}。`);
  job.status = status;
  addEvent(job, status, details);
}

function nextAttempt(job) {
  if (!terminal.has(job.status)) throw new Error('只有终态作业可以新建运行轮次。');
  job.attempt += 1;
  job.status = 'queued';
  delete job.result;
  delete job.error;
  addEvent(job, 'queued');
}

// 撤回自己的领取标记。不「核对内容再按路径删」：两步之间作业目录可能被轮换，原路径上已是别人的同名标记。
// 先改名成同目录下的临时名再读：是自己的凭据才删；不是就用硬链接放回原名，再到轮换后的兄弟目录里找自己的。
function releaseClaim(file, token) {
  for (let tries = 0; tries < 8; tries += 1) {
    const mine = locateOwned(file, candidate => readText(candidate) === token);
    if (!mine) return;
    const tomb = path.join(path.dirname(mine), `.claim-tomb-${randomUUID()}`);
    try {
      retrySharing(mine, () => fs.renameSync(mine, tomb));
    } catch (error) {
      if (error?.code === 'ENOENT') continue;
      throw error;
    }
    if (readText(tomb) === token) {
      retrySharing(tomb, () => fs.unlinkSync(tomb));
      return;
    }
    try {
      fs.linkSync(tomb, mine);
    } catch (error) {
      // 放回时原名上又有了第三个人的标记：什么也不删，临时名留在目录里供人查
      throw new Error(`撤回领取标记时撞上别人的同名标记，原文件留在 ${path.basename(tomb)}。`, { cause: error });
    }
    retrySharing(tomb, () => fs.unlinkSync(tomb));
  }
  throw new Error('撤回领取标记时作业目录反复被轮换。');
}

function message(error) {
  return error instanceof Error ? error.message || error.name : String(error);
}

// dir 是工作区根目录，队列描述存放在 jobs/<id>/job.json。
// 一个执行进程管理设备租约，交接时由新进程读盘或显式重放。
export function loadQueue(dir, { handlers = {}, scheduler = defaultScheduler, clock = () => performance.now(), settleGraceMs = SETTLE_GRACE_MS } = {}) {
  if (!Number.isSafeInteger(settleGraceMs) || settleGraceMs < 1 || settleGraceMs > 2147483647) {
    throw new RangeError('settleGraceMs 必须是正整数毫秒。');
  }
  const workspace = openWorkspace(dir);
  const jobFile = id => workspace.resolve(`jobs/${checkJobId(id)}/job.json`);
  const ledgerFile = () => workspace.resolve('jobs/ledger.jsonl');
  const ownerFileIn = (jobDir, attempt, generation) => path.join(jobDir, `attempt-${attempt}.owner-${generation}`);
  const parseOwnerPid = text => Number(text.trim().split(/\s+/)[0]);

  function readJob(id, file = jobFile(id)) {
    const job = JSON.parse(readText(file));
    if (job?.format !== 'job/0.1' || job.id !== id ||
        !(job.status === 'queued' || job.status === 'running' || terminal.has(job.status)) ||
        !Number.isSafeInteger(job.attempt) || job.attempt < 1 || !Array.isArray(job.events) || !Array.isArray(job.steps)) {
      throw new Error('作业运行记录损坏。');
    }
    return job;
  }

  function readLockedJob(id, locked) {
    for (;;) {
      const file = locked();
      let snap;
      try {
        snap = readJob(id, file);
      } catch (error) {
        if (error?.code === 'ENOENT' && locked() !== file) continue;
        throw error;
      }
      if (locked() === file) return snap;
    }
  }

  function save(job, create = false, file = jobFile(job.id)) {
    atomicWrite(file, `${JSON.stringify(job, null, 2)}\n`, { create });
  }

  // 手里的副本可能是旧的（正在跑下一轮、刚重放）：待补账事件每次更新都加 lateVersion，
  // 盘上同一个事件的版本更新就用盘上的，旧副本不会把刚写进去的找回标识、已收到的用量或补上的账改回去。
  function mergeLate(job, file) {
    if (!job.events.some(event => event.lateVersion !== undefined)) return;
    let disk;
    try {
      disk = readJob(job.id, file);
    } catch {
      return;
    }
    job.events.forEach((event, index) => {
      const saved = disk.events[index];
      if (saved && saved.seq === event.seq && saved.attempt === event.attempt && saved.type === event.type &&
          (saved.lateVersion ?? 0) > (event.lateVersion ?? 0)) {
        job.events[index] = saved;
      }
    });
  }

  function saveUnderLock(job, locked) {
    for (;;) {
      const baseFile = locked();
      mergeLate(job, baseFile);
      const text = `${JSON.stringify(job, null, 2)}\n`;
      let published = false;
      try {
        atomicWrite(baseFile, text, {
          stagingParent: path.dirname(baseFile),
          aroundPublish: publish => {
            if (locked() !== baseFile) return;
            publish();
            published = true;
          },
        });
      } catch (error) {
        if (['ENOENT', 'EXDEV'].includes(error?.code) && locked() !== baseFile) continue;
        throw error;
      }
      if (published) return;
    }
  }

  function withGenLock(gen, fn) {
    for (;;) {
      const target = gen.resolveFile();
      let matched = false;
      const out = withFileLock(target, locked => {
        if (locked() !== gen.resolveFile()) return undefined;
        matched = true;
        return fn(locked);
      });
      if (matched) return out;
    }
  }

  function saveGen(job, gen) {
    withGenLock(gen, locked => saveUnderLock(job, locked));
  }

  function findActiveForDir(jobDir) {
    for (const entry of active.values()) {
      try {
        if (entry.gen.currentDir() === jobDir) return entry;
      } catch {}
    }
    return undefined;
  }

  // 在已持有的文件锁下领取轮次：发布点核对 locked() 未换代，确保领取文件与当前锁严格共处同一代目录。
  function claimUnderLock(job, attempt, locked) {
    checkJobId(job.id);
    for (;;) {
      const baseFile = locked();
      let lastDir = path.dirname(baseFile);
      const token = `${process.pid} ${randomUUID()}\n`;
      let claimedFile;
      let abortedRotate = false;
      for (let generation = 1; ; generation += 1) {
        if (locked() !== baseFile) {
          abortedRotate = true;
          break;
        }
        claimedFile = ownerFileIn(lastDir, attempt, generation);
        let published = false;
        try {
          atomicWrite(claimedFile, token, {
            stagingParent: lastDir,
            create: true,
            aroundPublish: publish => {
              if (locked() !== baseFile) return;
              publish();
              published = true;
            },
          });
          if (!published) abortedRotate = true;
          break;
        } catch (error) {
          if (['ENOENT', 'EXDEV'].includes(error?.code) && locked() !== baseFile) {
            abortedRotate = true;
            break;
          }
          if (error.code !== 'EEXIST') throw error;
          if (locked() !== baseFile) {
            abortedRotate = true;
            break;
          }
          if (processIsAlive(parseOwnerPid(readText(claimedFile))) || attempt === job.attempt) {
            throw new Error('该作业轮次已经由执行器领取。', { cause: error });
          }
        }
      }
      if (abortedRotate) continue;
      const ownerName = path.basename(claimedFile);
      const resolveFile = () => {
        const found = locateOwned(path.join(lastDir, ownerName), candidate => readText(candidate) === token, true);
        if (!found) throw new Error('作业所属目录在执行期间丢失。');
        lastDir = path.dirname(found);
        return path.join(lastDir, 'job.json');
      };
      const rollback = () => releaseClaim(path.join(lastDir, ownerName), token);
      try {
        if (readLockedJob(job.id, locked).events.length !== job.events.length) {
          throw new Error('作业状态已在磁盘上更新。');
        }
      } catch (error) {
        rollback();
        throw error;
      }
      return { token, resolveFile, currentDir: () => path.dirname(resolveFile()), rollback };
    }
  }

  function ownerLocked(job, locked) {
    checkJobId(job.id);
    for (;;) {
      const baseFile = locked();
      const jobDir = path.dirname(baseFile);
      let pid;
      let rotated = false;
      for (let generation = 1; ; generation += 1) {
        if (locked() !== baseFile) {
          rotated = true;
          break;
        }
        const candidate = ownerFileIn(jobDir, job.attempt, generation);
        if (!fs.lstatSync(candidate, { throwIfNoEntry: false })) break;
        try {
          pid = parseOwnerPid(readText(candidate));
        } catch (error) {
          if (error?.code === 'ENOENT' && locked() !== baseFile) {
            rotated = true;
            break;
          }
          throw error;
        }
      }
      if (!rotated && locked() === baseFile) return pid;
    }
  }

  // 领取之后的步骤出错：在同一把作业锁里撤回自己的领取标记再抛，作业在本进程里照样能再运行、取消或重放。
  function afterClaim(gen, run) {
    try {
      return run();
    } catch (error) {
      try {
        gen.rollback();
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], `${message(error)}；撤回领取标记也失败：${message(rollbackError)}`);
      }
      throw error;
    }
  }

  function enqueue({ id, kind, vramMB, priority, handler = kind, payload = null, rev, uncommitted = false, keep = 'none' } = {}) {
    const request = scheduler.request({ kind, vramMB, priority });
    checkKeep(keep);
    if (kind === 'final' && uncommitted === true) throw new Error('终渲需要已提交的修订。');
    if (typeof handler !== 'string' || !/^[a-z][a-z0-9-]*$/.test(handler) || /[^a-z0-9-]/.test(handler)) {
      throw new TypeError('作业执行器名称无效。');
    }
    if (id !== undefined) checkJobId(id);
    const input = jsonValue(payload);
    const snapshot = workspace.snapshot({ rev, uncommitted });
    for (let number = 1; ; number += 1) {
      const jobId = id ?? `job-${number}`;
      const file = jobFile(jobId);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const job = { format: 'job/0.1', id: jobId, request, handler, payload: input, snapshot, keep,
        status: 'queued', attempt: 1, events: [], steps: [] };
      addEvent(job, 'queued');
      try {
        save(job, true);
        return job;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (id !== undefined) throw new Error('该作业标识已经存在。', { cause: error });
      }
    }
  }

  function listJobs() {
    const entries = fs.readdirSync(workspace.resolve('jobs'), { withFileTypes: true })
      .filter(entry => entry.isDirectory() || entry.isSymbolicLink())
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const ids = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink()) workspace.resolve(`jobs/${entry.name}`);
      if (!/^[a-z0-9][a-z0-9-]*$/.test(entry.name)) continue;
      if (fs.lstatSync(jobFile(entry.name), { throwIfNoEntry: false })) ids.push(entry.name);
    }
    return ids.map(id => readJob(id));
  }

  function settlementDetails(job, status, { cost = {}, startedAt, ledgerError, costPending } = {}) {
    const steps = job.steps.filter(step => step.attempt === job.attempt);
    // 中断恢复时只有已落盘的步骤耗时可用。
    const wallMs = startedAt === undefined ? steps.reduce((ms, step) => ms + (step.durationMs ?? 0), 0) : performance.now() - startedAt;
    if (costPending !== undefined) {
      // 待补账：先按正常结算的口径记下队列自己的实测，账本不写行，等回报到了再补。
      const pick = value => {
        try {
          return value === undefined ? undefined : jsonValue(value);
        } catch {
          return undefined;
        }
      };
      const recover = pick(costPending.recover ?? runningRecover(job, job.attempt));
      const received = pick(costPending.received);
      let diskBytes;
      try {
        diskBytes = measureDiskBytes(workspace.root);
      } catch {} // 量不出来就留到补账时再量
      return { lateVersion: 1, pendingSettlement: { key: randomUUID(), wallMs, ...(diskBytes !== undefined && { diskBytes }),
        ...(recover !== undefined && { recover }), ...(received !== undefined && { received }) } };
    }
    if (ledgerError !== undefined) return { ledgerError };
    try {
      if (!isPlainObject(cost)) throw new TypeError('执行器回报的 cost 必须是普通对象。');
      const settlement = prepareSettlement({
        wallMs,
        renderedFrames: 0,
        deliveredFrames: 0,
        workspaceDir: workspace.root,
        ...cost,
        jobId: job.id, attempt: job.attempt, kind: job.request.kind, handler: job.handler, rev: job.snapshot.rev, status,
      });
      return { settlement };
    } catch (error) {
      return { ledgerError: message(error) };
    }
  }

  function finishLocked(job, status, details, usage, locked) {
    const ledger = settlementDetails(job, status, usage);
    workspace.cleanupIntermediate(job.id, { keep: job.keep, status, attempt: job.attempt });
    transition(job, status, { ...details, ...ledger });
    // 终态首次可见后仍可能回写追加失败的诊断。重放领取前须等这一轮写完。
    // 持锁期间作业目录被轮换的话，两次回写都落在锁所在的那一代目录里。
    const write = () => saveUnderLock(job, locked);
    write();
    if (!ledger.settlement) return;
    try {
      appendSettlement(ledgerFile(), ledger.settlement);
    } catch (error) {
      job.events.at(-1).ledgerError = message(error);
      write();
    }
  }

  // target 是 { id, gen? }：有 gen 就沿这一轮的领取凭据找回作业目录（目录被轮换也找得到原来那个），否则按作业号打开当前路径。
  function withJobAt(target, run) {
    return target.gen ? withGenLock(target.gen, run) : withFileLock(jobFile(target.id), run);
  }

  // 补记待补账的那一轮：在作业锁里重读 job.json，只认 key 与轮次都对得上的事件（同名替换作业的待补账不会被补错），
  // 账本按 (jobId, attempt) 去重，所以只记一次。report：{ cost } 最终数；{ recover?, received?, late? } 接着等；{ ledgerError }。
  // executorStopped：旧执行器确认停下，去掉 executorRunning，重放随之开放。
  function settleLate(target, attempt, key, report, { executorStopped = false } = {}) {
    withJobAt(target, locked => {
      const job = readLockedJob(target.id, locked);
      const event = job.events.find(item => item.attempt === attempt && terminal.has(item.type) &&
        (item.pendingSettlement?.key === key || item.settledKey === key));
      if (!event) return;
      let changed = false;
      let settlement;
      if (executorStopped && event.executorRunning) {
        delete event.executorRunning;
        changed = true;
      }
      const pending = event.pendingSettlement;
      if (pending) {
        if (report.received !== undefined) {
          pending.received = jsonValue(report.received);
          changed = true;
        }
        if (report.recover !== undefined) {
          pending.recover = jsonValue(report.recover);
          changed = true;
        }
        if (report.ledgerError !== undefined) {
          event.ledgerError = report.ledgerError;
          changed = true;
        }
        if (report.cost !== undefined) {
          changed = true;
          try {
            const cost = jsonValue(report.cost);
            if (!isPlainObject(cost)) throw new TypeError('执行器回报的 cost 必须是普通对象。');
            settlement = prepareSettlement({ renderedFrames: 0, deliveredFrames: 0, workspaceDir: workspace.root,
              wallMs: pending.wallMs, ...(pending.diskBytes !== undefined && { diskBytes: pending.diskBytes }), ...cost,
              jobId: job.id, attempt, kind: job.request.kind, handler: job.handler, rev: job.snapshot.rev, status: event.type });
            delete event.pendingSettlement;
            delete event.ledgerError;
            event.settlement = settlement;
            event.settledKey = key;
            event.lateSettled = true;
          } catch (error) {
            event.ledgerError = message(error); // 晚到的回报不合法：保留待补账，留下原因
          }
        }
      }
      if (!changed) return;
      event.lateVersion = (event.lateVersion ?? 0) + 1;
      saveUnderLock(job, locked);
      if (!settlement) return;
      try {
        appendSettlement(ledgerFile(), settlement);
      } catch (error) {
        event.ledgerError = message(error); // 事件上已有 settlement，读账时按它补行
        event.lateVersion += 1;
        saveUnderLock(job, locked);
      }
    });
    if (report.late !== undefined) watchReport(target, attempt, key, report.late);
  }

  // 回报留到写进 job.json 为止：失败就按退避间隔重试（计时器不拖住进程退出）。
  function settleWithRetry(target, attempt, key, report, options, delay = LATE_RETRY_MS) {
    try {
      settleLate(target, attempt, key, report, options);
    } catch {
      setTimeout(() => settleWithRetry(target, attempt, key, report, options, Math.min(delay * 2, LATE_RETRY_MAX_MS)), delay).unref?.();
    }
  }

  function watchReport(target, attempt, key, late) {
    Promise.resolve(late).then(report => {
      if (report) settleWithRetry(target, attempt, key, report);
    }, () => {});
  }

  function lateReport(outcome, { withLate = true } = {}) {
    if (outcome.costPending) {
      const { recover, received } = outcome.costPending;
      return { ...(recover !== undefined && { recover }), ...(received !== undefined && { received }),
        ...(withLate && outcome.lateCost !== undefined && { late: outcome.lateCost }) };
    }
    if (outcome.ledgerError !== undefined) return { ledgerError: outcome.ledgerError };
    return { cost: outcome.cost ?? {} };
  }

  // 旧执行器的后续：outcome.late 是宽限期后才返回的执行器本身，outcome.lateCost 是它交回的晚到回报（兑现即表示执行函数已结束）。
  function followLate(target, attempt, key, outcome) {
    const settle = (report, options) => settleWithRetry(target, attempt, key, report ?? {}, options);
    const stoppedWith = late => Promise.resolve(late).then(
      report => settle(report, { executorStopped: true }),
      () => settle({}, { executorStopped: true }),
    );
    if (outcome.late) {
      outcome.late.then(result => {
        if (result.costPending && result.lateCost !== undefined) {
          settle(lateReport(result, { withLate: false }));
          stoppedWith(result.lateCost);
        } else {
          settle(lateReport(result), { executorStopped: true });
        }
      });
    } else if (outcome.lateCost !== undefined) {
      stoppedWith(outcome.lateCost);
    }
  }

  // 旧执行器什么时候算停下：宽限期后才返回的执行器返回、它交回的 lateCost 也兑现完。
  function executorStopped(outcome) {
    const done = outcome.late ? outcome.late.then(result => result.lateCost) : outcome.lateCost;
    return done === undefined ? undefined : Promise.resolve(done).then(() => {}, () => {});
  }

  function recoverPending() {
    for (const job of listJobs()) {
      const handler = Object.hasOwn(handlers, job.handler) ? handlers[job.handler] : undefined;
      if (typeof handler?.recoverCost !== 'function') continue;
      for (const event of job.events) {
        if (!terminal.has(event.type) || !event.pendingSettlement || event.pendingSettlement.recover === undefined) continue;
        let cost;
        try {
          cost = handler.recoverCost(event.pendingSettlement.recover);
        } catch {
          continue; // 找回失败：保留待补账，下次读账再试
        }
        if (cost === undefined) continue;
        try {
          settleLate({ id: job.id }, event.attempt, event.pendingSettlement.key, { cost });
        } catch {} // 写不进：保留待补账，下次读账再试
      }
    }
  }

  function finish(job, status, details, usage, gen) {
    if (gen) {
      withGenLock(gen, locked => finishLocked(job, status, details, usage, locked));
      return;
    }
    withFileLock(jobFile(job.id), locked => finishLocked(job, status, details, usage, locked));
  }

  async function execute(job, handler, signal, gen) {
    let currentGen = gen;
    for (;;) {
      let lease;
      let hold;
      try {
        try {
          lease = await scheduler.acquire(job.request, { signal });
        } catch (error) {
          if (!signal.aborted) throw error;
        }
        if (signal.aborted) {
          finish(job, 'canceled', { reason: 'canceled' }, undefined, currentGen);
          return job;
        }
        transition(job, 'running');
        saveGen(job, currentGen);
        const startedAt = performance.now();
        const outcome = await settleWithin(executeAttempt(job, handler, lease.signal, currentGen), lease.signal);
        const usage = { cost: outcome.cost, ledgerError: outcome.ledgerError, startedAt, costPending: outcome.costPending };
        const attempt = job.attempt;
        // 执行权与补账分开：旧执行器没确认停下（宽限期后仍在跑、进程树没清理干净）之前，租约不放、重放不开。
        hold = executorStopped(outcome);
        const unconfirmed = typeof outcome.cleanup === 'string' && outcome.cleanup !== 'complete';
        const running = hold || unconfirmed ? { executorRunning: true } : {};
        const stop = (status, details) => {
          finish(job, status, { ...details, ...running }, usage, currentGen);
          const key = job.events.at(-1).pendingSettlement?.key;
          if (!key) return;
          const target = { id: job.id, gen: currentGen };
          outcome.onLateRecover?.(recover => settleWithRetry(target, attempt, key, { recover }));
          followLate(target, attempt, key, outcome);
        };
        if (signal.aborted) {
          stop('canceled', { reason: 'canceled' });
          return job;
        }
        if (lease.signal.reason !== 'preempted') {
          if (outcome.error !== undefined) job.error = outcome.error;
          if (outcome.result !== undefined) job.result = outcome.result;
          stop(outcome.status);
          return job;
        }
        stop('stopped', { reason: 'preempted' });
        if (hold) {
          await hold; // 被抢占的作业等旧执行器停下再开下一轮，租约一直拿着
          hold = undefined;
        }
        const nextGen = withGenLock(currentGen, locked => {
          const claimedNext = claimUnderLock(job, job.attempt + 1, locked);
          return afterClaim(claimedNext, () => {
            nextAttempt(job);
            saveUnderLock(job, locked);
            return claimedNext;
          });
        });
        const activeEntry = active.get(currentGen.token);
        if (activeEntry) {
          active.delete(currentGen.token);
          activeEntry.gen = nextGen;
          active.set(nextGen.token, activeEntry);
        }
        currentGen = nextGen;
      } finally {
        if (hold && lease) hold.then(() => lease.release());
        else lease?.release();
      }
    }
  }

  // 停止信号之后最多等 settleGraceMs；等满了交回待补账，执行器最终的结局留在 late 里，之后的步骤不再改作业记录。
  function settleWithin(attemptPromise, signal) {
    const { promise, detach, onLateRecover } = attemptPromise;
    return new Promise(resolve => {
      let timer;
      const onAbort = () => {
        timer = setTimeout(() => {
          detach();
          resolve({ status: 'failed', costPending: {}, late: promise, onLateRecover });
        }, settleGraceMs);
      };
      promise.then(outcome => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolve(outcome);
      });
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function executeAttempt(job, handler, signal, gen) {
    const state = { detached: false, lateRecover: undefined };
    return {
      promise: runAttempt(job, handler, signal, gen, state),
      detach: () => { state.detached = true; },
      // 宽限期之后执行器才登记的找回标识，直接写进这一轮的待补账（不再改 running 事件）
      onLateRecover: route => { state.lateRecover = route; },
    };
  }

  async function runAttempt(job, handler, signal, gen, state) {
    const pending = new Set();
    let acceptingSteps = true;
    async function measure(name, run) {
      if (!acceptingSteps || state.detached) throw new Error('作业执行器已经返回。');
      signal.throwIfAborted();
      if (typeof name !== 'string' || !name || typeof run !== 'function') throw new TypeError('步骤需要名称和执行函数。');
      const entry = { name, attempt: job.attempt, startEvent: addEvent(job, 'step-start', { name }) };
      job.steps.push(entry);
      saveGen(job, gen);
      let status = 'failed';
      let durationMs;
      try {
        const started = clock();
        if (!Number.isFinite(started)) throw new Error('步骤计时需要有限的毫秒读数。');
        let result;
        try {
          result = await run();
          if (signal.aborted) {
            // 中止之后才拿到的结果不往下交，但它带的用量要跟着错误交回去结算。
            if (!isPlainObject(result) || !['cost', 'costPending', 'lateCost'].some(key => Object.hasOwn(result, key))) signal.throwIfAborted();
            const { cost, costPending, lateCost } = result;
            throw Object.assign(new Error('作业已中止。', { cause: signal.reason }), { cost, costPending, lateCost });
          }
        } catch (error) {
          try {
            const ended = clock();
            if (Number.isFinite(ended) && ended >= started && Number.isFinite(ended - started)) {
              durationMs = ended - started;
            }
          } catch {}
          throw error;
        }
        const ended = clock();
        if (!Number.isFinite(ended) || ended < started || !Number.isFinite(ended - started)) {
          throw new Error('步骤计时需要有限且单调的毫秒读数。');
        }
        durationMs = ended - started;
        status = 'succeeded';
        return result;
      } finally {
        if (!state.detached) {
          entry.status = signal.aborted ? 'stopped' : status;
          if (durationMs !== undefined) entry.durationMs = durationMs;
          entry.endEvent = addEvent(job, 'step-end', { name, status: entry.status });
          saveGen(job, gen);
        }
      }
    }
    function step(name, run) {
      const measured = measure(name, run);
      pending.add(measured);
      const remove = () => pending.delete(measured);
      measured.then(remove, remove);
      return measured;
    }
    try {
      signal.throwIfAborted();
      const snapshot = workspace.openSnapshot(job.snapshot);
      const intermediateDir = workspace.intermediateDir(job.id, job.attempt);
      fs.mkdirSync(intermediateDir, { recursive: true });
      // 找回标识开跑时就落盘（写在这一轮的 running 事件上），进程崩溃后重放也拿得到。
      const registerRecovery = recover => {
        if (state.detached) {
          state.lateRecover?.(recover);
          return;
        }
        if (!acceptingSteps) return;
        const event = job.events.findLast(item => item.type === 'running' && item.attempt === job.attempt);
        if (!event) return;
        event.recover = jsonValue(recover);
        saveGen(job, gen);
      };
      const result = await handler({ job: structuredClone(job), signal, step, snapshot, registerRecovery,
        inputPath: relative => {
          safePath(snapshot.dir, relative);
          return workspace.resolve(`${path.relative(workspace.root, snapshot.dir).split(path.sep).join('/')}/${relative}`);
        },
        intermediateDir });
      if (isPlainObject(result) && Object.hasOwn(result, 'costPending')) {
        const { cost, costPending, lateCost, ...rest } = result;
        return { status: 'succeeded', result: jsonValue(rest), costPending: isPlainObject(costPending) ? costPending : {}, lateCost };
      }
      if (isPlainObject(result) && Object.hasOwn(result, 'cost')) {
        const { cost, ...rest } = result;
        const saved = jsonValue(rest);
        try {
          if (cost !== undefined) saved.cost = jsonValue(cost);
        } catch (error) {
          return { status: 'succeeded', result: saved, ledgerError: `执行器回报的 cost 无效：${message(error)}` };
        }
        return { status: 'succeeded', result: saved, cost: saved.cost };
      }
      return { status: 'succeeded', ...(result !== undefined && { result: jsonValue(result) }) };
    } catch (error) {
      const cleanup = typeof error?.cleanup === 'string' ? { cleanup: error.cleanup } : {};
      if (isPlainObject(error?.costPending)) {
        return { status: 'failed', error: message(error), costPending: error.costPending, lateCost: error.lateCost, ...cleanup };
      }
      return { status: 'failed', error: message(error), cost: error?.cost, ...cleanup };
    } finally {
      acceptingSteps = false;
      await Promise.allSettled(pending);
    }
  }

  function launch(job, handler, gen) {
    const controller = new AbortController();
    const record = { id: job.id, gen, controller, promise: null };
    const promise = Promise.resolve().then(() => execute(job, handler, controller.signal, record.gen)).finally(() => active.delete(record.gen.token));
    record.promise = promise;
    active.set(gen.token, record);
    return promise.then(result => structuredClone(result));
  }

  function getHandler(job) {
    const handler = Object.hasOwn(handlers, job.handler) && handlers[job.handler];
    if (typeof handler !== 'function') throw new TypeError(`缺少作业执行器 ${job.handler}。`);
    return handler;
  }

  function runJob(id) {
    const claimed = withFileLock(jobFile(id), locked => {
      const job = readLockedJob(id, locked);
      if (job.status !== 'queued') throw new Error('只能启动排队中的作业。');
      const handler = getHandler(job);
      scheduler.request(job.request);
      const gen = claimUnderLock(job, job.attempt, locked);
      return { job, handler, gen };
    });
    return launch(claimed.job, claimed.handler, claimed.gen);
  }

  function replay(id) {
    try {
      reconcileLedger();
    } catch {
      // 补旧账失败不挡执行；读账仍严格报错，新轮追加失败也会在终态记录原因。
    }
    const claimed = withFileLock(jobFile(id), locked => {
      const job = readLockedJob(id, locked);
      if (findActiveForDir(path.dirname(locked()))) throw new Error('作业仍由本进程执行。');
      const handler = getHandler(job);
      scheduler.request(job.request);
      const pid = ownerLocked(job, locked);
      if (job.status === 'queued' && pid === undefined) {
        const gen = claimUnderLock(job, job.attempt, locked);
        return { job, handler, gen };
      }
      if (!terminal.has(job.status) && (pid === undefined || processIsAlive(pid))) throw new Error('作业仍由执行进程领取。');
      const last = job.events.findLast(event => terminal.has(event.type) && event.attempt === job.attempt);
      if (last?.executorRunning && pid !== undefined && processIsAlive(pid)) {
        throw new Error('作业上一轮的执行器仍在运行：确认它停下之后才能重放。');
      }
      const gen = claimUnderLock(job, job.attempt + 1, locked);
      return afterClaim(gen, () => {
        if (job.status === 'running') {
          for (const step of job.steps.filter(step => step.attempt === job.attempt && !step.endEvent)) {
            step.status = 'stopped';
            step.endEvent = addEvent(job, 'step-end', { name: step.name, status: 'stopped' });
          }
          // 开跑时登记过找回标识的轮次已经在别处花了钱：按待补账收尾，不记零
          const recover = runningRecover(job, job.attempt);
          finishLocked(job, 'stopped', { reason: 'interrupted' }, recover === undefined ? undefined : { costPending: { recover } }, locked);
        } else if (job.status === 'queued') {
          finishLocked(job, 'canceled', { reason: 'interrupted' }, undefined, locked);
        }
        nextAttempt(job);
        saveUnderLock(job, locked);
        return { job, handler, gen };
      });
    });
    return launch(claimed.job, claimed.handler, claimed.gen);
  }

  function cancelJob(id) {
    const direct = findActiveForDir(path.dirname(jobFile(id)));
    if (direct) {
      direct.controller.abort('canceled');
      return direct.promise.then(job => structuredClone(job));
    }
    const canceled = withFileLock(jobFile(id), locked => {
      const job = readLockedJob(id, locked);
      const runningEntry = findActiveForDir(path.dirname(locked()));
      if (runningEntry) return { runningEntry };
      if (job.status === 'canceled') return { job };
      if (job.status !== 'queued') throw new Error('当前作业状态不能取消。');
      const gen = claimUnderLock(job, job.attempt, locked);
      afterClaim(gen, () => finishLocked(job, 'canceled', { reason: 'canceled' }, undefined, locked));
      return { job };
    });
    if (canceled.runningEntry) {
      canceled.runningEntry.controller.abort('canceled');
      return canceled.runningEntry.promise.then(job => structuredClone(job));
    }
    return Promise.resolve(canceled.job);
  }

  function waitForJob(id, { timeoutMs = 30000 } = {}) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 2147483647) {
      throw new RangeError('长轮询超时必须是有效的整数毫秒。');
    }
    const view = job => ({ id, status: job.status, events: job.events.slice(-5) });
    const initial = readJob(id);
    if (terminal.has(initial.status) || timeoutMs === 0) return Promise.resolve(view(initial));
    return new Promise((resolve, reject) => {
      function check(timedOut) {
        try {
          const job = readJob(id);
          if (!timedOut && !terminal.has(job.status)) return;
          resolve(view(job));
        } catch (error) {
          reject(error);
        }
        clearTimeout(deadline);
        clearInterval(poll);
      }
      const deadline = setTimeout(check, timeoutMs, true);
      const poll = setInterval(check, 25, false); // 毫秒
    });
  }

  function reconcileLedger(options) {
    const file = ledgerFile();
    recoverPending();
    const jobs = listJobs();
    const rows = readJobLedger(file, options);
    const keys = new Set(rows.filter(row => !row.legacyApiRow).map(row => `${row.jobId}/${row.attempt}`));
    let repaired = false;
    for (const job of jobs) {
      for (const event of job.events) {
        if (!terminal.has(event.type) || !event.settlement) continue;
        const key = `${job.id}/${event.attempt}`;
        if (keys.has(key)) continue;
        const { settlement } = event;
        if (settlement.jobId !== job.id || settlement.attempt !== event.attempt || settlement.status !== event.type) {
          throw new Error(`作业 ${key} 的结算载荷与终态事件不一致。`);
        }
        appendSettlement(file, settlement);
        keys.add(key);
        repaired = true;
      }
    }
    return repaired ? readJobLedger(file, options) : rows;
  }

  // 汇总：账本合计之外报出待补账的轮次数；complete 为 false 时合计只是已结算部分。
  function summarizeLedger(options) {
    const rows = reconcileLedger(options);
    let pendingSettlements = 0;
    for (const job of listJobs()) {
      pendingSettlements += job.events.filter(event => terminal.has(event.type) && event.pendingSettlement).length;
    }
    return { ...summarizeJobLedger(rows), pendingSettlements, complete: pendingSettlements === 0 };
  }

  // 终渲前报价：给 draftJobId 就从账本取那个草稿作业最近一次成功轮次的实测（渲帧数、显卡秒、墙钟），其余参数同 quoteFromDraft。
  function quoteJobFromDraft({ draftJobId, ...draft } = {}) {
    if (draftJobId === undefined) return quoteFromDraft(draft);
    let row;
    for (const candidate of reconcileLedger()) {
      if (candidate.jobId === draftJobId && candidate.status === 'succeeded' && candidate.gpuKnown && candidate.attempt > (row?.attempt ?? 0)) row = candidate;
    }
    if (!row) throw new Error(`账本里没有草稿作业 ${draftJobId} 的实测成本：它要成功跑完并回报显卡秒。`);
    return quoteFromDraft({ ...draft, draftFrames: row.renderedFrames, draftGpuSeconds: row.gpuSeconds, draftWallMs: row.wallMs });
  }

  return Object.freeze({ enqueue, runJob, getJob: id => readJob(id), listJobs, jobFile, waitForJob, cancelJob, replay,
    ledgerFile, reconcileLedger, readLedger: reconcileLedger, summarizeLedger, quoteJobFromDraft });
}

export function replayJob(jobFile, handlers, options) {
  const file = path.resolve(jobFile);
  const jobDir = path.dirname(file);
  const queueDir = path.dirname(jobDir);
  if (path.basename(file) !== 'job.json' || path.basename(queueDir) !== 'jobs') {
    throw new TypeError('作业文件需要位于工作区的 jobs/<id>/job.json。');
  }
  const id = checkJobId(path.basename(jobDir));
  return loadQueue(path.dirname(queueDir), { ...options, handlers }).replay(id);
}
