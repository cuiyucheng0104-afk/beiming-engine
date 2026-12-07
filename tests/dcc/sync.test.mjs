// DCC 同步命令（进程内用 runCli 跑，读 --json 信封）：缺省只写文件、零外部副作用、脚本载荷与安全扫描、
// AI 标识透传、输入核对拒绝、--live blender 的程序校验与进程路径（用 #!/bin/sh 替身，不起真 Blender）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { implicitLabel } from '../../tools/compliance/lib/aigc.mjs';
import { command } from '../../tools/dcc/sync.mjs';
import { runCli, sha256 } from '../../tools/lib/cli.mjs';
import { runPaint } from '../../tools/paint/cli.mjs';
import { createProvider } from '../../tools/paint/lib/provider.mjs';
import { openSession, sessionKey } from '../../tools/paint/lib/session.mjs';
import { cubeGlb, cubeMesh } from '../paint/fixtures/cube.mjs';
import { cpuScreens } from '../paint/fixtures/screens.mjs';

export const BEIMING_TEST_SERIAL = '起子进程并等超时';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const now = new Date('2026-12-07T12:00:00Z');
const TEMPLATES = path.join(ROOT, 'tools', 'dcc', 'templates');
const PLACEHOLDER = 'PAYLOAD = "__BEIMING_PAYLOAD__"';
// 整词匹配：能执行任意代码、起进程、联网的内建和模块一个都不许出现（recompile_material 这类正常接口名不算）。
const FORBIDDEN = /\b(?:exec|eval|compile|__import__|subprocess|importlib|urllib|socket|https?)\b|os\.system/;
const ALLOWED = { 'import_blender.py': ['base64', 'json', 'os', 'sys', 'bpy'], 'import_unreal.py': ['base64', 'json', 'os', 'sys', 'unreal'] };

function sink() {
  let text = '';
  return { stream: new Writable({ write(chunk, enc, done) { text += chunk; done(); } }), get text() { return text; } };
}

function cleanEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('BEIMING_DCC_')) env[key] = value;
  return { ...env, ...extra };
}

async function sync(argv, env = cleanEnv()) {
  const out = sink(), err = sink();
  const code = await runCli(command, [...argv, '--json'], { stdout: out.stream, stderr: err.stream, env, signals: false, setExitCode: false });
  return { code, envelope: JSON.parse(out.text), stderr: err.text };
}

let workDir, glbFile, paintDir, copies = 0;
const listing = dir => new Set(fs.existsSync(dir) ? fs.readdirSync(dir) : []);

test.before(async () => {
  // 作品目录建在仓库的 out/ 下（不进版本库）：命令要求输入都在仓库里，只认一份带 id 的 film.json。
  fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true });
  workDir = fs.mkdtempSync(path.join(ROOT, 'out', 'dcc-test-'));
  fs.writeFileSync(path.join(workDir, 'film.json'), JSON.stringify({ id: 'dcc-test' }) + '\n');
  const glb = cubeGlb();
  glbFile = path.join(workDir, 'cube.glb');
  fs.writeFileSync(glbFile, glb);
  const inputs = { mesh: sha256(glb), backend: 'procedural', workflow: null, prompt: '', negative: '', seed: 0, views: 8, viewSize: 64, atlasSize: 64 };
  paintDir = path.join(workDir, 'out', 'paint', sessionKey(inputs));
  const session = openSession(paintDir, { inputs, mesh: { file: 'cube.glb', bytes: glb.length }, createdAt: now.toISOString() });
  try {
    const mesh = cubeMesh();
    await runPaint({ mesh, renderScreen: cpuScreens(mesh), provider: createProvider({ backend: 'procedural' }), session });
  } finally {
    session.release();
  }
});

test.after(() => {
  if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
});

const base = (paint = paintDir, glb = glbFile) => [workDir, '--paint', paint, '--glb', glb];

// 拷一份绘制输出，按需改动后同步摘要，返回新目录。
function copyPaint(edit) {
  const dir = path.join(workDir, 'out', 'paint', `copy-${++copies}`);
  fs.cpSync(paintDir, dir, { recursive: true });
  edit?.(dir);
  return dir;
}

function editJson(file, fn) {
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  fn(doc);
  fs.writeFileSync(file, JSON.stringify(doc, null, 1) + '\n');
}

function resync(dir, name) {
  const digest = sha256(fs.readFileSync(path.join(dir, name)));
  editJson(path.join(dir, 'paint-run.json'), run => { for (const o of run.outputs) if (path.posix.basename(o.path) === name) o.sha256 = digest; });
}

const payloadOf = text => JSON.parse(Buffer.from(/^PAYLOAD = "([A-Za-z0-9+/=]*)"$/m.exec(text)[1], 'base64').toString('utf8'));

function checkPack(data) {
  const dcc = path.join(ROOT, data.dir);
  const doc = JSON.parse(fs.readFileSync(path.join(dcc, 'sync.json'), 'utf8'));
  for (const f of data.files) assert.equal(sha256(fs.readFileSync(path.join(ROOT, f.path))), f.sha256, f.path);
  for (const t of Object.values(doc.targets)) assert.equal(sha256(fs.readFileSync(path.join(dcc, t.script))), t.sha256, t.script);
  for (const key of ['glb', 'paint']) {
    const src = key === 'glb' ? doc.source.glb : doc.source.paint.atlas;
    assert.equal(sha256(fs.readFileSync(path.join(ROOT, src.path))), src.sha256);
  }
  return { dcc, doc };
}

test('缺省模式：只写三个文件，sync.json 的摘要和磁盘一致，程序化后端不算 AI 生成', async () => {
  const r = await sync(base());
  assert.equal(r.code, 0, r.stderr);
  const { data } = r.envelope;
  const { dcc, doc } = checkPack(data);
  assert.deepEqual(fs.readdirSync(dcc).sort(), ['import_blender.py', 'import_unreal.py', 'sync.json']);
  assert.equal(doc.schema, 'beiming-dcc-sync/v1');
  assert.equal(doc.mode, 'files');
  assert.equal(doc.live, null);
  assert.equal(doc.runId, data.runId);
  assert.deepEqual(doc.source.paint.aigc, { contains: false, implicit: null });
  assert.deepEqual(data.targets, ['blender', 'unreal']);
  assert.deepEqual(r.envelope.outputs.map(o => o.kind), ['manifest', 'script', 'script']);
  assert.equal(doc.film, 'dcc-test');
  assert.equal(doc.targets.blender.collection, 'Beiming_dcc_test');   // 不给 --name 时取作品 id，不合法的字符换成下划线
  assert.equal(doc.targets.unreal.destination, '/Game/Beiming/dcc_test');
});

test('零副作用：PATH 为空、Blender 程序指向不存在的文件，缺省模式照样成功', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-sync-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const r = await sync(base(), cleanEnv({ PATH: '', BEIMING_DCC_BLENDER_BIN: path.join(tmp, 'no-such-blender') }));
  assert.equal(r.code, 0, r.stderr);
  checkPack(r.envelope.data);
  assert.equal(r.envelope.data.live, null);
});

test('脚本载荷：base64 还原出相对路径，指回作品里的模型；两份脚本除载荷行外与模板逐字相同', async () => {
  const r = await sync(base());
  assert.equal(r.code, 0, r.stderr);
  const dcc = path.join(ROOT, r.envelope.data.dir);
  for (const name of ['import_blender.py', 'import_unreal.py']) {
    const text = fs.readFileSync(path.join(dcc, name), 'utf8');
    const p = payloadOf(text);
    for (const key of ['glb', 'atlas']) {
      assert.ok(!path.isAbsolute(p[key]) && !p[key].includes('\\'), p[key]);
    }
    assert.equal(path.resolve(dcc, p.glb), glbFile);
    assert.equal(path.resolve(dcc, p.atlas), path.join(paintDir, 'atlas.png'));
    assert.deepEqual(p.aigc, { contains: false, implicit: null });
    const template = fs.readFileSync(path.join(TEMPLATES, name + '.txt'), 'utf8');
    assert.equal(text.replace(/^PAYLOAD = "[A-Za-z0-9+/=]*"$/m, PLACEHOLDER), template);
  }
});

test('安全扫描：脚本不含禁用词、只引允许的模块，同步包里没有绝对路径，命令源码不直接起进程', async () => {
  const r = await sync(base());
  assert.equal(r.code, 0, r.stderr);
  const dcc = path.join(ROOT, r.envelope.data.dir);
  for (const name of ['import_blender.py', 'import_unreal.py']) {
    const text = fs.readFileSync(path.join(dcc, name), 'utf8');
    // 载荷行只含 base64 字符，单独核对字符集；其余部分逐词扫。
    assert.match(text, /^PAYLOAD = "[A-Za-z0-9+/=]+"$/m);
    const code = text.replace(/^PAYLOAD = "[A-Za-z0-9+/=]*"$/m, '');
    assert.equal(FORBIDDEN.exec(code)?.[0], undefined, `${name} 含禁用词`);
    const imports = code.split('\n').filter(l => /^\s*(import|from)\s/.test(l));
    assert.ok(imports.length > 0);
    for (const line of imports) {
      const m = /^import (\w+)$/.exec(line.trim());
      assert.ok(m && ALLOWED[name].includes(m[1]), `${name}：${line}`);
    }
  }
  for (const name of fs.readdirSync(dcc)) {
    const text = fs.readFileSync(path.join(dcc, name), 'utf8');
    for (const abs of [ROOT, fs.realpathSync.native(ROOT), fs.realpathSync.native(os.tmpdir())]) {
      assert.ok(!text.includes(abs), `${name} 含绝对路径`);
    }
  }
  const source = fs.readFileSync(path.join(ROOT, 'tools', 'dcc', 'sync.mjs'), 'utf8');
  for (const word of ['child_process', '.mcp.json', 'uvx']) assert.ok(!source.includes(word), word);
});

test('模板在软件界面里出错不关掉软件：sys.exit 只出现在「无头运行」的判断下面', () => {
  // 在 Blender 界面的文本编辑器里运行脚本时调 sys.exit 会直接退出 Blender，没存的场景就丢了。
  const lines = fs.readFileSync(path.join(TEMPLATES, 'import_blender.py.txt'), 'utf8').split('\n');
  const guards = lines.flatMap((line, i) => line.includes('sys.exit(') ? [lines[i - 1].trim()] : []);
  assert.deepEqual(guards, ['if bpy.app.background:'], '改法：出错时在 bpy.app.background 为真才 sys.exit(1)，否则 raise');
  assert.ok(!fs.readFileSync(path.join(TEMPLATES, 'import_unreal.py.txt'), 'utf8').includes('sys.exit('), 'Unreal 脚本出错只 raise，不调 sys.exit');
});

test('AI 标识透传：溯源记录含 AI 生成时，sync.json 和载荷原样带上隐式标识', async () => {
  const implicit = implicitLabel({ producer: '北冥引擎 Beiming Engine', produceId: 'paint@test', kinds: ['visual'], tools: ['ComfyUI'] });
  const dir = copyPaint(d => {
    editJson(path.join(d, 'provenance.json'), doc => {
      doc.aigc = { contains: true, note: '测试用' };
      doc.implicit = implicit;
      doc.views = [];
    });
    resync(d, 'provenance.json');
  });
  const r = await sync(base(dir));
  assert.equal(r.code, 0, r.stderr);
  const { dcc, doc } = checkPack(r.envelope.data);
  assert.deepEqual(doc.source.paint.aigc, { contains: true, implicit });
  assert.deepEqual(r.envelope.data.aigc, { contains: true });
  for (const name of ['import_blender.py', 'import_unreal.py']) {
    assert.deepEqual(payloadOf(fs.readFileSync(path.join(dcc, name), 'utf8')).aigc, { contains: true, implicit });
  }
});

test('拒绝：输入对不上或用法错时按约定退出，且不建运行目录', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-sync-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const badGlb = path.join(workDir, 'cube-extra.glb');
  fs.writeFileSync(badGlb, Buffer.concat([fs.readFileSync(glbFile), Buffer.from([0])]));
  const outside = path.join(tmp, 'cube.glb');
  fs.copyFileSync(glbFile, outside);
  const partial = copyPaint(d => editJson(path.join(d, 'paint-run.json'), run => { run.partial = true; }));
  const atlas = copyPaint(d => {
    const f = path.join(d, 'atlas.png'), b = fs.readFileSync(f);
    b[b.length - 1] ^= 1;
    fs.writeFileSync(f, b);
  });
  const prov = copyPaint(d => {
    editJson(path.join(d, 'provenance.json'), doc => { doc.aigc.contains = 'false'; });
    resync(d, 'provenance.json');
  });
  const cases = [
    [base(paintDir, badGlb), 4, 'contract.dcc-mesh-mismatch'],
    [base(partial), 4, 'contract.dcc-paint-partial'],
    [base(atlas), 4, 'contract.dcc-paint-output'],
    [base(prov), 4, 'contract.dcc-provenance'],
    [base(paintDir, outside), 2, 'usage.dcc-outside'],
    [[...base(), '--name', 'a b'], 2, 'usage.dcc-name'],
    [[...base(), '--live', 'unreal'], 2, 'usage.dcc-live-unsupported'],
    [[...base(), '--target', 'unreal', '--live', 'blender'], 2, 'usage.dcc-live-target'],
  ];
  const outDir = path.join(workDir, 'out');
  for (const [argv, code, error] of cases) {
    const before = listing(outDir);
    const r = await sync(argv);
    assert.equal(r.code, code, `${error}：${r.stderr}`);
    assert.equal(r.envelope.error.code, error);
    assert.deepEqual([...listing(outDir)].filter(n => !before.has(n)), [], error);
  }
});

test('--live blender 缺程序：没设退出 3，相对路径退出 3，名字不是 blender 退出 2', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-sync-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const fake = path.join(tmp, 'uvx');
  fs.writeFileSync(fake, '');
  const argv = [...base(), '--live', 'blender'];
  const missing = await sync(argv);
  assert.equal(missing.code, 3);
  assert.equal(missing.envelope.error.code, 'env.dcc-blender-bin');
  const relative = await sync(argv, cleanEnv({ BEIMING_DCC_BLENDER_BIN: 'blender' }));
  assert.equal(relative.code, 3);
  assert.equal(relative.envelope.error.code, 'env.dcc-blender-bin');
  const wrong = await sync(argv, cleanEnv({ BEIMING_DCC_BLENDER_BIN: fake }));
  assert.equal(wrong.code, 2);
  assert.equal(wrong.envelope.error.code, 'usage.dcc-blender-bin');
});

test('--live blender 的进程路径（替身程序）', { skip: process.platform === 'win32' && '靠文件名伪装 Blender 只在类 Unix 上可行' }, async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-sync-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const bin = path.join(tmp, 'blender');
  const stub = body => fs.writeFileSync(bin, '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
  const live = extra => sync([...base(), '--live', 'blender', ...extra], cleanEnv({ BEIMING_DCC_BLENDER_BIN: bin }));

  await t.test('退出码非 0：带出 BEIMING_DCC_ERROR 那行', async () => {
    stub('echo "BEIMING_DCC_ERROR 测试失败"\nexit 1');
    const r = await live([]);
    assert.equal(r.code, 1);
    assert.equal(r.envelope.error.code, 'failure.dcc-blender');
    assert.match(r.envelope.error.message, /测试失败/);
  });

  await t.test('打印合法结果并存出文件：live 记下程序名和 .blend 摘要', async () => {
    stub('for a in "$@"; do last="$a"; done\nprintf "blend" > "$last"\n' +
      'echo \'BEIMING_DCC_RESULT {"objects":1,"meshes":1,"material":"m","image":[64,64],"aigc":false,"saved":true}\'');
    const r = await live([]);
    assert.equal(r.code, 0, r.stderr);
    const { data } = r.envelope;
    const { dcc, doc } = checkPack(data);
    assert.equal(doc.mode, 'live-blender');
    assert.equal(doc.live.program, 'blender');
    assert.equal(doc.live.exitCode, 0);
    assert.equal(doc.live.result.saved, true);
    assert.equal(doc.live.blend.sha256, sha256(fs.readFileSync(path.join(dcc, 'scene.blend'))));
    assert.deepEqual(r.envelope.outputs.map(o => o.kind), ['manifest', 'script', 'script', 'scene']);
    const text = fs.readFileSync(path.join(dcc, 'sync.json'), 'utf8');
    for (const abs of [tmp, fs.realpathSync.native(tmp)]) assert.ok(!text.includes(abs));
    assert.ok(fs.existsSync(path.join(dcc, '..', 'logs', 'blender.log')));
  });

  await t.test('退出 0 但没有结果行：结果不合格', async () => {
    stub('exit 0');
    const r = await live([]);
    assert.equal(r.code, 1);
    assert.equal(r.envelope.error.code, 'failure.dcc-blender-result');
  });

  await t.test('超时：整个进程被结束，退出 124', async () => {
    stub('sleep 30');
    const r = await live(['--timeout-ms', '10000']);
    assert.equal(r.code, 124);
  });
});
