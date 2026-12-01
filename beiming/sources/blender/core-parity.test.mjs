// 核心物理对 Cycles 的实渲对照（cycles_parity.py 的小场景）：Cycles 处理器渲一张、核心渲同一个导出的场景包，
// 比固定区域（物体编号）的平均值。找不到 Blender 或没有编好的核心渲染程序就跳过。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PRESETS } from '../core/chassis/build.mjs';
import { findRenderer } from '../core/source.mjs';
import { findBlender } from './host.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const BLENDER = process.env.BLENDER_BIN || findBlender();
const SKIP = !BLENDER && '本机没有 Blender';

function coreRenderer() {
  try {
    return findRenderer();
  } catch (e) {
    return { skip: `${e.message}` };
  }
}

function blender(t, script, config, prefix) {
  const r = spawnSync(BLENDER, ['-b', '--factory-startup', '--python-exit-code', '1', '--python', join(HERE, script), '--', JSON.stringify(config)], { encoding: 'utf8', maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, r.stderr.slice(-4000));
  return JSON.parse(r.stdout.split('\n').find((l) => l.startsWith(prefix)).slice(prefix.length));
}

async function setup(t) {
  const bin = coreRenderer();
  if (bin.skip) { t.skip(`没有编好的核心渲染程序：${bin.skip}`); return null; }
  const root = await mkdtemp(join(tmpdir(), 'beiming-core-parity-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { core: bin, presets: PRESETS, out: root };
}

test('实渲对照：接了法线、法线背离视线时，降噪法线层与 Cycles 一样往表面拉回', { skip: SKIP, timeout: 600000 }, async (t) => {
  const config = await setup(t);
  if (!config) return;
  const [g] = blender(t, 'cycles_parity.py', { ...config, cases: ['g'] }, 'PARITY');
  t.diagnostic(`g：法线逐像素平均差 ${g.normal.meanAbs}（Cycles ${g.normal.cycles}，核心 ${g.normal.core}）`);
  // 修之前 0.039（核心直接取着色法线），之后 0.006
  assert.ok(g.normal.meanAbs < 0.015, `法线差 ${g.normal.meanAbs}`);
});
