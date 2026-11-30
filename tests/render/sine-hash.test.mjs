// render.sine-hash：新增的正弦哈希 fract(sin(x)·大常数) 报错、存量按基线只减不增。
// 在 --root 指到的临时小仓库上跑，不碰本仓库。
//   node --test tests/render/sine-hash.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ID = 'render.sine-hash';
const BASELINE = 'tools/repo-check/rules/render/sine-hash.baseline.json';
const S = 'si' + 'n';   // 拆开写，免得本测试文件自己被规则扫到
const BAD = `float h(vec2 p){ return fract(${S}(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }\n`;

function run(files, baseline) {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-sine-'));
  try {
    for (const [f, text] of Object.entries({ ...files, ...(baseline ? { [BASELINE]: JSON.stringify(baseline) } : {}) })) {
      mkdirSync(join(dir, dirname(f)), { recursive: true });
      writeFileSync(join(dir, f), text);
    }
    const r = spawnSync(process.execPath, [join(ROOT, 'tools/repo-check.mjs'), '--only', ID, '--root', dir, '--json'], { encoding: 'utf8', timeout: 120000 });
    const env = JSON.parse(r.stdout);
    return { code: r.status, all: (env.data?.findings ?? []).filter(f => f.rule === ID) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const level = (all, l) => all.filter(f => f.level === l);

test('新文件里出现正弦哈希：报错并退出 4，提示改用整数哈希', () => {
  const { code, all } = run({ 'engine/x/new.js': `const s = \`${BAD}\`;\n` });
  assert.equal(code, 4);
  const e = level(all, 'error');
  assert.equal(e.length, 1);
  assert.equal(e[0].file, 'engine/x/new.js');
  assert.match(e[0].hint, /noise\.js/);
  assert.match(e[0].hint, /HASH_NOISE/);
});

test('存量文件命中数不超过清单：退出 0', () => {
  const { code, all } = run({ 'films/old/a.js': BAD }, { files: { 'films/old/a.js': 1 } });
  assert.equal(code, 0);
  assert.deepEqual(level(all, 'error'), []);
});

test('存量文件命中数变多：报错并退出 4', () => {
  const { code, all } = run({ 'films/old/a.js': BAD + BAD }, { files: { 'films/old/a.js': 1 } });
  assert.equal(code, 4);
  assert.equal(level(all, 'error').length, 1);
});

test('存量修掉后清单条目多余：只提示（warn），不报错', () => {
  const { code, all } = run({ 'films/old/a.js': 'const x = 1;\n' }, { files: { 'films/old/a.js': 1, 'films/gone.js': 2 } });
  assert.equal(code, 0);
  assert.equal(level(all, 'warn').length, 2);
});

test('不误报：注释、文档、数据文件里的提到，音频正弦，cases/ 归档，用整数哈希的代码', () => {
  const { code, all } = run({
    'engine/a.js': `// 旧写法 ${BAD}`,
    'engine/b.js': `/* ${BAD.trim()} */\nconst k = 1;\n`,
    'docs/note.md': BAD,
    'beiming/cards/p.json': JSON.stringify({ text: BAD }),
    'audio/tone.js': `const v = Math.${S}(2 * Math.PI * 1000 * t) * 0.3 + Math.${S}(w) * 32767;\n`,
    'cases/old/s.js': BAD,
    'engine/c.js': 'float h(uint x){ x ^= x >> 16u; x *= 0x7feb352du; return float(x) / 4294967296.0; }\n',
  });
  assert.equal(code, 0);
  assert.deepEqual(level(all, 'error'), []);
});

test('同类写法也拦：JS 的 Math.sin、Rust 的方法写法、常数在前、fract(正弦*变量)', () => {
  const { code, all } = run({
    'engine/js.mjs': `const n = fract(Math.${S}(dp) * 43758.5453);\n`,
    'engine/r.rs': `let h = ((p.x * 12.9898).${S}() * 43758.547).fract();\n`,
    'engine/c.js': `const f = \`return fract(43758.5453*${S}(q.x*127.1));\`;\n`,
    'engine/v.glsl': `float g(float s){ return fract(${S}(s) * c); }\n`,
  });
  assert.equal(code, 4);
  assert.deepEqual(level(all, 'error').map(f => f.file).sort(), ['engine/c.js', 'engine/js.mjs', 'engine/r.rs', 'engine/v.glsl']);
});

test('宏写法也拦：GLSL 的 #define（单独的着色器文件和 JS 模板字符串里）；井号只在 Python 里当注释', () => {
  const macro = `#define HASH(p) fract(${S}(dot(p, vec2(12.9898, 78.233))) * 43758.5453)\n`;
  const { code, all } = run({ 'engine/m.frag': macro, 'engine/t.js': `const src = \`\n${macro}\`;\n`, 'tools/note.py': `# ${BAD}` });
  assert.equal(code, 4);
  assert.deepEqual(level(all, 'error').map(f => f.file).sort(), ['engine/m.frag', 'engine/t.js']);
});

test('存量文件改了名：新路径报错，提示里说清把清单里的文件名改成新路径', () => {
  const { code, all } = run({ 'films/b.js': `const s = \`${BAD}\`;\n` }, { files: { 'films/a.js': 1 } });
  assert.equal(code, 4);
  assert.match(level(all, 'error')[0].hint, /挪了位置或改了名/);
});
