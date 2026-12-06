// 后台任务测试用的可暂停计数器、失败任务和取消等待。
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { exec } from '../../../tools/film/lib/proc.mjs';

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

// 第一次同步占住事件循环：心跳停了、进程还在。续跑的那一次直接返回。
export function hang({ attempt, emit }) {
  if (attempt > 1) return { resumed: true };
  emit('ready', null);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000);
}

// 起一个不会自己退出的子进程，报出它的进程号，然后失败。
export async function orphan({ jobDir, emit }) {
  const file = path.join(jobDir, 'child.pid');
  const script = 'require("fs").writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)';
  exec(process.execPath, ['-e', script, file], { quiet: true }).catch(() => {});
  let pid;
  while (!pid) {
    try { pid = Number(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (!pid) await sleep(25);
  }
  emit('child', { pid });
  throw new Error('留下子进程后失败');
}
