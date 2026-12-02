// tools/dstack-render.mjs 的测试：在临时沙盒与桩命令（PATH）中验证未传 --crf 不生成 --crf null、
// 未传 --backends 时读取用户配置且缺省回退 ssh，以及 --json 信封只输出仓库相对路径。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { command } from '../../tools/dstack-render.mjs';
import { parseArgs } from '../../tools/lib/cli.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const IS_WIN = process.platform === 'win32';

function makeSandbox(t, userCfg = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-dstack-test-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  const repo = path.join(base, 'repo');
  const binDir = path.join(base, 'bin');
  const captureDir = path.join(base, 'capture');
  const xdgDir = path.join(base, 'xdg');
  fs.mkdirSync(path.join(repo, 'tools'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'films', 'demo'), { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(captureDir, { recursive: true });
  fs.mkdirSync(path.join(xdgDir, 'beiming'), { recursive: true });

  fs.copyFileSync(path.join(ROOT, 'tools/dstack-render.mjs'), path.join(repo, 'tools/dstack-render.mjs'));
  fs.cpSync(path.join(ROOT, 'tools/lib'), path.join(repo, 'tools/lib'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(repo, 'package.json'));
  fs.writeFileSync(path.join(repo, 'films/demo/index.html'), '<!doctype html><title>demo</title>\n');
  fs.writeFileSync(path.join(repo, 'films/demo/film.json'), JSON.stringify({ output: { frameCount: 48, fps: 24 } }));
  fs.writeFileSync(path.join(xdgDir, 'beiming/dstack.json'), JSON.stringify(userCfg, null, 2));

  if (!IS_WIN) {
    const writeStub = (name, body) => {
      const p = path.join(binDir, name);
      fs.writeFileSync(p, `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
    };
    writeStub('ssh', `
      const args = process.argv.slice(2);
      const cmd = args.at(-1) || '';
      if (cmd.includes('dstack ps -a')) {
        process.stdout.write('bm-demo-abcde  done\\n');
      } else if (cmd.includes('raw_dstack.mp4.run.json')) {
        process.stdout.write(JSON.stringify({ timing: { renderSeconds: 2.0 }, output: { frames: 48 }, gpu: { renderer: 'MockGPU' } }) + '\\n');
      }
      process.exit(0);
    `);
    writeStub('scp', `
      const fs = require('node:fs');
      const path = require('node:path');
      const args = process.argv.slice(2).filter(a => !a.startsWith('-'));
      const src = args[0];
      const dst = args[1] || '';
      const cap = process.env.DSTACK_CAPTURE_DIR;
      if (src && fs.existsSync(src)) {
        const outName = dst.endsWith('.dstack.yml') ? 'task.dstack.yml' : path.basename(src);
        fs.copyFileSync(src, path.join(cap, outName));
      }
      process.exit(0);
    `);
    writeStub('rsync', `
      const fs = require('node:fs');
      const path = require('node:path');
      const args = process.argv.slice(2).filter(a => !a.startsWith('-'));
      const src = args[0] || '';
      const dst = args[1] || '';
      if (src.includes(':') && dst && !dst.includes(':')) {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.writeFileSync(dst, 'fake-mp4-bytes');
      }
      process.exit(0);
    `);
  }

  return { repo, binDir, captureDir, xdgDir };
}

function runDstack(sb, args) {
  return spawnSync(process.execPath, [path.join(sb.repo, 'tools/dstack-render.mjs'), ...args], {
    cwd: sb.repo,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      PATH: `${sb.binDir}${path.delimiter}${process.env.PATH || ''}`,
      XDG_CONFIG_HOME: sb.xdgDir,
      DSTACK_CAPTURE_DIR: sb.captureDir,
    },
  });
}

test('选项声明：未传 --backends 与 --crf 时解析为 null，不遮蔽用户配置', () => {
  const { opts } = parseArgs(command, []);
  assert.equal(opts.backends, null, '未传 --backends 时应为 null，才能回落到用户配置');
  assert.equal(opts.crf, null, '未传 --crf 时应为 null');
});

test('未传 --crf 不生成 --crf null、--backends 读取用户配置且 --json 不泄漏本机绝对路径', { skip: IS_WIN ? 'Windows 不支持 PATH 中的 POSIX 桩脚本' : false }, t => {
  const sb = makeSandbox(t, { host: 'gpu-node', server: 'ctrl-node', backends: 'local,ssh' });
  const r = runDstack(sb, ['films/demo', '--json']);
  assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`);

  const runJob = fs.readFileSync(path.join(sb.captureDir, 'run_job.sh'), 'utf8');
  assert.doesNotMatch(runJob, /--crf\s+null/, `未传 --crf 时不得生成 --crf null：\n${runJob}`);
  assert.doesNotMatch(runJob, /--crf\b/, `未传 --crf 时不应拼接 --crf 参数：\n${runJob}`);

  const taskYaml = fs.readFileSync(path.join(sb.captureDir, 'task.dstack.yml'), 'utf8');
  assert.match(taskYaml, /^backends:\s*\[local, ssh\]$/m, `未传 --backends 应采用用户配置：\n${taskYaml}`);

  const env = JSON.parse(r.stdout);
  assert.equal(env.ok, true);
  assert.equal(env.data.out, 'out/dstack_demo.mp4', `data.out 应为仓库相对路径，收到 ${env.data.out}`);
  assert.equal(env.outputs[0].path, 'out/dstack_demo.mp4', `outputs[0].path 应为仓库相对路径，收到 ${env.outputs[0].path}`);
  assert.equal(path.isAbsolute(env.data.out), false);
  assert.equal(path.isAbsolute(env.outputs[0].path), false);
});

test('显式传 --crf 0 与缺省 backends 回退 ssh 均正确生效', { skip: IS_WIN ? 'Windows 不支持 PATH 中的 POSIX 桩脚本' : false }, t => {
  const sb = makeSandbox(t, { host: 'gpu-node', server: 'ctrl-node' });
  const r = runDstack(sb, ['films/demo', '--crf', '0', '--out', 'out/custom/clip.mp4', '--json']);
  assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`);

  const runJob = fs.readFileSync(path.join(sb.captureDir, 'run_job.sh'), 'utf8');
  assert.match(runJob, /--crf 0\b/, `显式传 --crf 0 应生成 --crf 0：\n${runJob}`);

  const taskYaml = fs.readFileSync(path.join(sb.captureDir, 'task.dstack.yml'), 'utf8');
  assert.match(taskYaml, /^backends:\s*\[ssh\]$/m, `用户配置未写 backends 时应默认 ssh：\n${taskYaml}`);

  const env = JSON.parse(r.stdout);
  assert.equal(env.data.out, 'out/custom/clip.mp4');
  assert.equal(env.outputs[0].path, 'out/custom/clip.mp4');
});
