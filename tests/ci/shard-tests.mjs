#!/usr/bin/env node
// 域内文件级分片的执行器：只跑 beiming 域按 BEIMING_SPLIT 分出的一片（分片表见 tests/ci/shards.mjs）。tools/run-tests.mjs 只按域选测试，
// 而 beiming 域近 280 个文件交给一个 node --test 进程要近 10 分钟、按域拆不开，所以 render 矩阵的 tests-beiming-a / b 两片用它。
// 参数（--timeout / --require / --skip-grep / --report）、串行名单、每个阶段一份完整的整组时限、TAP 解析与报告信封都沿用
// run-tests 的导出，不另起一套语义。
//   node tests/ci/shard-tests.mjs --domain beiming --part a --timeout 900 --require browser,ffmpeg,python --report out/ci/render-tests-beiming-a.json
// 退出码同 run-tests：0 通过；1 有失败；2 用法错误；3 环境缺失；4 这一片没有测试文件；124 超时；130 / 143 被中断（已清理子进程）
import fs from 'node:fs';
import path from 'node:path';
import {
  EXIT, ROOT, CliError, parseArgs, envelope, writeReport, run, parseTap, discover, probeCapability, resolvePython,
  isSerialTest, escapeRegExp, declaredDeps, missingDependency, onSignals, table, isMain,
} from '../../tools/run-tests.mjs';
import { splitBeiming } from './shards.mjs';

const SPEC = { domain: { type: 'string' }, part: { type: 'string' }, require: { type: 'list' }, 'skip-grep': { type: 'multi' }, timeout: { type: 'int' }, report: { type: 'string' }, root: { type: 'string' }, help: { type: 'bool', short: 'h' } };
const HELP = `用法：node tests/ci/shard-tests.mjs --domain beiming --part <a|b> [--timeout <秒>] [--require <能力,…>] [--skip-grep <测试名片段>]… [--report <文件>] [--root <仓库根目录>]
只跑 beiming 域分片（tests/ci/shards.mjs 的 BEIMING_SPLIT）里的一片：串行名单里的文件留到最后单独跑，其余文件一个 node --test 进程并发跑。`;

// 同一组的并发部分与串行阶段的结果合成一份（同 run-tests 的 mergeResults）：计数、失败相加；任一超时算超时；退出码取第一个失败的那份
function mergeResults(list) {
  const counts = { tests: 0, pass: 0, fail: 0, skipped: 0, todo: 0 };
  for (const r of list) for (const k in counts) counts[k] += r.counts[k] || 0;
  const bad = list.find(r => r.code !== 0);
  return {
    code: list.some(r => r.timedOut) ? null : bad ? bad.code : 0, timedOut: list.some(r => r.timedOut),
    durationMs: list.reduce((a, r) => a + r.durationMs, 0), failures: list.flatMap(r => r.failures), spawnError: list.find(r => r.spawnError)?.spawnError, counts,
  };
}

export async function main(argv = process.argv.slice(2)) {
  let opts;
  const started = Date.now();
  const finish = (exitCode, extra = {}, error = null) => { writeReport(opts?.report, envelope({ exitCode, command: 'test', error, warnings: [], ...extra })); return exitCode; };
  try { opts = parseArgs(argv, SPEC); } catch (e) { process.stderr.write(`${e.message}\n${e.hint}\n`); return finish(e.exitCode, {}, e); }
  if (opts.help) { process.stdout.write(`${HELP}\n`); return EXIT.OK; }
  const bail = (exitCode, code, message) => { const e = new CliError(exitCode, code, message, ''); process.stderr.write(`${e.message}\n`); return finish(e.exitCode, {}, e); };
  const root = opts.root ? fs.realpathSync(path.resolve(opts.root)) : ROOT;
  if (opts.domain !== 'beiming' || !['a', 'b'].includes(opts.part)) return bail(EXIT.USAGE, 'shard.bad-args', `只支持 --domain beiming 与 --part a|b，现在是 --domain ${opts.domain ?? '（空）'} --part ${opts.part ?? '（空）'}`);
  const beimingSuites = discover(root).filter(s => s.domain === 'beiming');
  const unsupported = beimingSuites.find(s => s.id !== 'beiming:node');
  if (unsupported) {
    return bail(EXIT.CONTRACT, 'shard.unsupported-suite', `发现未受分片支持的 beiming 套件 ${unsupported.id}（${unsupported.files.length} 个文件）：shard-tests.mjs 目前只分片 beiming:node，请先扩展分片执行器再合入`);
  }
  const suite = beimingSuites.find(s => s.id === 'beiming:node');
  const mine = suite && splitBeiming(suite.files)[opts.part];
  if (!mine?.length) return bail(EXIT.CONTRACT, 'shard.no-tests', `beiming 域的 ${opts.part} 片没有测试文件`);
  const ctx = { root, python: () => resolvePython(root) };
  for (const cap of opts.require) {
    const r = probeCapability(cap, ctx);
    if (!r.ok) return bail(r.unknown ? EXIT.USAGE : EXIT.ENV, r.unknown ? 'usage.bad-value' : 'env.missing', r.unknown ? r.detail : `要求的能力「${cap}」不具备：${r.detail}`);
  }

  onSignals(code => {
    process.stderr.write(`\n收到 ${code === EXIT.SIGINT ? 'SIGINT' : 'SIGTERM'}，已结束全部测试进程\n`);
    finish(code, { suites: [{ id: `beiming:node[${opts.part}]`, domain: 'beiming', kind: 'node', files: mine, status: 'not-run' }] }, new CliError(code, 'signal.interrupted', '收到信号，已结束全部测试进程', ''));
  });
  const timeoutMs = 1000 * (opts.timeout || suite.config.timeoutSec || 600);
  const config = suite.config;
  // 串行名单里的文件不和别的测试同时跑：留到并发部分结束后，一个文件跑完再跑下一个（同 run-tests）
  const serial = mine.filter(f => isSerialTest(fs.readFileSync(path.join(root, f), 'utf8'), 'node'));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;   // 本入口自己可能跑在 node --test 里（tests/ci 就是）：不去掉会改用内部协议输出，TAP 解析不到结果
  const results = [];
  for (const [files, alone] of [[mine.filter(f => !serial.includes(f)), false], [serial, true]].filter(([files]) => files.length)) {
    process.stderr.write(`\n▶ beiming ${opts.part} 片${alone ? ' 串行阶段' : ''}（Node，${files.length} 个文件${alone ? '，不与其他测试同时跑' : ''}）\n`);
    const args = [
      '--test', '--test-reporter=spec', '--test-reporter-destination=stderr', '--test-reporter=tap', '--test-reporter-destination=stdout',
      ...opts['skip-grep'].map(k => `--test-skip-pattern=${escapeRegExp(k)}`),   // 「名字含这段文字」：转义后再当正则传
      alone || config.concurrency ? `--test-concurrency=${alone ? 1 : config.concurrency}` : null,
      !alone && config.testTimeoutSec ? `--test-timeout=${config.testTimeoutSec * 1000}` : null,
      ...files.map(f => f.split('/').join(path.sep)),
    ].filter(Boolean);
    const r = await run(process.execPath, args, { cwd: root, env, timeoutMs, stdout: 'capture', stderr: 'inherit' });
    const { counts, failures } = parseTap(r.stdout);
    results.push({ code: r.code, timedOut: r.timedOut, durationMs: r.durationMs, spawnError: r.error, failures,
      counts: { tests: counts.tests ?? 0, pass: counts.pass ?? 0, fail: (counts.fail ?? 0) + (counts.cancelled ?? 0), skipped: counts.skipped ?? 0, todo: counts.todo ?? 0 } });
  }
  const r = mergeResults(results);
  const deps = declaredDeps(root);
  const missing = r.code !== 0 && !r.timedOut && !r.spawnError ? [...new Set(r.failures.map(f => missingDependency(f, 'node', deps)).filter(Boolean))] : [];
  // 状态：超时、启动失败、一个测试都没加载到、有失败；失败全是「声明了却没装」的 npm 依赖时是环境问题（exit 3）
  const status = r.timedOut ? 'timeout' : r.spawnError ? 'fail' : !r.counts.tests ? 'fail' : r.code === 0 ? 'pass' : missing.length && r.failures.every(f => missingDependency(f, 'node', deps)) ? 'env' : 'fail';
  const skipReason = status === 'timeout' ? `超过 ${timeoutMs / 1000} 秒没有结束，已结束整棵进程树（可能有没关闭的服务器、子进程或定时器）`
    : status === 'fail' && r.spawnError ? `启动失败：${r.spawnError.message}` : status === 'fail' && !r.counts.tests ? '有测试文件，但一个测试也没加载到' : null;
  const exitCode = { pass: EXIT.OK, fail: EXIT.FAIL, env: EXIT.ENV, timeout: EXIT.TIMEOUT }[status];   // run-tests 导出的 EXIT 用 FAIL / ENV 两个键
  for (const f of r.failures) process.stderr.write(`✖ ${f.name}\n`);
  process.stdout.write(`${table(['域', '类型', '文件', '测试', '通过', '失败', '跳过', '耗时'], [['beiming', `Node（${opts.part} 片）`, String(mine.length), r.counts.tests, r.counts.pass, r.counts.fail, r.counts.skipped, `${(r.durationMs / 1000).toFixed(1)}s`]])}\n`);
  const error = exitCode === EXIT.OK ? null : new CliError(exitCode, status === 'env' ? 'deps.missing' : status === 'timeout' ? 'timeout' : 'tests.failed',
    `beiming ${opts.part} 片：${skipReason || `${r.counts.fail} 项失败`}`, '看上面 stderr 里 ✖ 开头的测试；单独重跑：node tests/ci/shard-tests.mjs --domain beiming --part ' + opts.part);
  const view = { id: `beiming:node[${opts.part}]`, domain: 'beiming', kind: 'node', files: mine, requires: [], status, skipReason, exitCode: r.code, durationMs: r.durationMs, counts: r.counts, failures: r.failures, missingDeps: missing };
  return finish(exitCode, { summary: { suites: 1, ran: 1, skippedSuites: 0, ...r.counts, durationMs: Date.now() - started }, suites: [view] }, error);
}

if (isMain(import.meta.url)) process.exitCode = await main();
