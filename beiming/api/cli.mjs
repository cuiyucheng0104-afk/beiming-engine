import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { defaultUrl } from './client.mjs';
import { runApiCli } from './cli-shell.mjs';
import { compactUsageRecords, installServerShutdown, STOP_DEADLINE_MS, superviseServerProcess } from './shutdown.mjs';

const ADMIN = {
  'data-dir': { type: 'string', default: '.beiming-api' }, port: { type: 'string', default: '8080' },
  host: { type: 'string', default: '127.0.0.1' }, name: { type: 'string' }, 'local-trusted': { type: 'boolean' },
  'stop-timeout': { type: 'string' }, 'internal-worker': { type: 'boolean' },
};
const SHELL = { url: { type: 'string' }, token: { type: 'string' } };
const argv = process.argv.slice(2);
// 宽松解析只用来认子命令；issue-token 与 serve 仍按原来的严格解析走。
const sub = parseArgs({ args: argv, strict: false, allowPositionals: true, options: { ...ADMIN, ...SHELL } }).positionals[0];
if (sub === 'issue-token' || sub === 'serve') {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: ADMIN });
  const dataDir = values['data-dir'];
  if (positionals.length === 1 && positionals[0] === 'issue-token') {
    const { issueAccountToken } = await import('./index.mjs');
    console.log(issueAccountToken(dataDir, { name: values.name }));
  } else if (positionals.length === 1 && positionals[0] === 'serve') {
    let stopDeadlineMs = STOP_DEADLINE_MS;
    if (values['stop-timeout'] !== undefined) {
      const raw = values['stop-timeout'].trim();
      const parsed = Number(raw);
      if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(parsed) || parsed > 2147483647) {
        console.error('--stop-timeout 必须是正整数毫秒（1..2147483647）');
        process.exitCode = 2;
      } else {
        stopDeadlineMs = parsed;
      }
    }
    if (process.exitCode !== 2) {
      if (!values['internal-worker']) {
        // 监督进程在主线程之外接管 SIGINT / SIGTERM / SIGHUP / IPC stop，即使工作进程主线程预阻塞也能按时硬截止
        const cliFile = fileURLToPath(import.meta.url);
        await superviseServerProcess({
          args: [cliFile, ...argv, '--internal-worker'],
          stopDeadlineMs,
        });
      } else {
        // 管理命令才加载服务端；动词薄壳只经 HTTP，不带制作管线启动。
        const [{ startServer }, { listManagedEntries, onManagedPidChange }] = await Promise.all([
          import('./index.mjs'),
          import('../host/page/gpu.mjs'),
        ]);
        const shutdown = installServerShutdown({ stopDeadlineMs, isSupervisedWorker: true });
        const sendManagedPids = process.send
          ? (entries) => { try { if (process.connected) process.send({ type: 'managed-pids', entries }); } catch {} }
          : null;
        if (sendManagedPids) {
          onManagedPidChange(sendManagedPids);
          sendManagedPids(listManagedEntries());
        }
        const onUsageCheckpoint = process.send
          ? (summary) => {
            try {
              if (!process.connected || !summary) return;
              const compact = Array.isArray(summary.usageRecords) && summary.usageRecords.length > 128
                ? { ...summary, usageRecords: compactUsageRecords(summary.usageRecords) }
                : summary;
              process.send({ type: 'usage', summary: compact });
            } catch {}
          }
          : undefined;
        try {
          const api = await startServer({
            dataDir,
            host: values.host,
            port: Number(values.port),
            localTrusted: values['local-trusted'],
            stopTimeoutMs: stopDeadlineMs,
            onUsageCheckpoint,
          });
          shutdown.setApi(api);
          if (!shutdown.isSignalled()) console.log(api.url);
        } catch (e) {
          if (!shutdown.abortStartup('startup-failed')) throw e;
        }
      }
    }
  } else {
    console.error('用法：node beiming/api/cli.mjs issue-token|serve [--data-dir 目录]');
    process.exitCode = 2;
  }
} else if (sub === 'mcp') {
  let values;
  try {
    const parsed = parseArgs({ args: argv, allowPositionals: true, options: SHELL });
    if (parsed.positionals.length === 1) values = parsed.values;
  } catch { /* 选项写错：落到下面的用法 */ }
  if (values) {
    const { serveMcpStdio } = await import('./mcp.mjs');
    const stop = (code) => { process.exit(code); };
    process.once('SIGINT', () => stop(130));
    process.once('SIGTERM', () => stop(143));
    process.once('SIGHUP', () => stop(143));
    if (process.send) {
      process.on('message', (m) => { if (m?.type === 'stop') stop(143); });
      process.channel?.unref?.();
    }
    await serveMcpStdio({ baseUrl: values.url ?? defaultUrl(), token: values.token ?? process.env.BEIMING_API_TOKEN });
  } else {
    // 启动参数写错不进 stdio 循环：不然配置里的拼写错误看起来像在正常等输入。
    console.error('用法：node beiming/api/cli.mjs mcp [--url <服务地址>] [--token <令牌>]');
    process.exitCode = 2;
  }
} else {
  process.exitCode = await runApiCli(argv);
}
