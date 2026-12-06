// 后台任务测试用的可暂停计数器、失败任务和取消等待。
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export async function count({ args, attempt, signal, jobDir, emit, checkpoint }) {
  for (let step = (checkpoint.get()?.step ?? 0) + 1; step <= args.n; step++) {
    checkpoint.set({ step });
    emit('step', { step });
    if (attempt === 1 && step === args.pauseAt) {
      while (!fs.existsSync(path.join(jobDir, 'continue'))) await sleep(25, undefined, { signal });
    }
    if (attempt === 1 && step === args.failAt) throw new Error('计数中断');
  }
  return { count: args.n };
}

export function fail() { throw new Error('任务主动报错'); }

export async function waitForCancel({ signal, emit }) {
  emit('ready', null);
  await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  return null;
}

export async function ignoreCancel({ emit }) {
  emit('ready', null);
  await new Promise(() => {});
}

export function flood({ args, emit }) {
  for (let i = 0; i < args.n; i++) emit('item', args.data ?? i);
  return args.n;
}
