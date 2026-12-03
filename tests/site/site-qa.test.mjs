// 作品站集成验收（tools/site-qa.mjs）回归测试：S1 静态资源核对、S8 文案口径与本地服务生命周期。
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { browserOk } from '../ci/browser.mjs';
import { resolvePython } from '../../tools/env/py.mjs';
import { copyChecks } from '../../tools/site-qa.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SITE_QA = path.join(ROOT, 'tools/site-qa.mjs');

const OLD_CLAIMS = ['每一帧都由代码渲染', '每一帧都由代码画出来', '不是素材剪辑', '全部由代码逐帧渲染'];

function baseCopy(overrides = {}) {
  const lede = '131 部成片，每一部都由代码合成出片：镜头、版式、笔触与混音都写在程序里。';
  const note = '注：部分作品以提案原画、AI 生成的画面或公有领域影像为素材，来源写在每部的案例卡里。';
  return {
    meta: ['北冥作品站', '作品站简介', '北冥', '作品站简介'],
    visible: `${lede}\n${note}`,
    all: `${lede}\n${note}`,
    attrs: ['海报预览图'],
    visibleT: `${lede}\n${note}`,
    allT: `${lede}\n${note}`,
    attrsT: ['海报预览图'],
    attribBlocks: [{ inFooter: true, text: '页脚署名区' }],
    lede,
    note,
    ...overrides,
  };
}

function baseWorks() {
  return {
    all: 131,
    visible: 131,
    links: 131,
    groups: [
      { key: 'webgl-3d', n: 1, label: '1 部', toc: '1' },
      { key: 'styles', n: 99, label: '99 部', toc: '99' },
      { key: 'ppt-stories', n: 7, label: '7 部', toc: '7' },
      { key: 'ppt-keynote', n: 24, label: '24 部', toc: '24' },
    ],
    names: ['鹤出留白'],
    durs: ['20 秒'],
    alts: ['水墨飞鹤动画'],
    enhanced: true,
    filterHidden: false,
  };
}

async function runCopyChecks(copyData, worksData = baseWorks(), label = 'JS 开启') {
  const rows = [];
  const fakePage = {
    async evaluate(_fn, [name]) {
      if (name === 'copy') return copyData;
      if (name === 'works') return worksData;
      throw new Error(`未预期的页面调用：${name}`);
    },
  };
  await copyChecks(fakePage, label, (gate, name, pass, info = '') => {
    rows.push({ gate, name, pass: Boolean(pass), info });
    return pass;
  });
  return rows;
}

// 检测本机回环 HTTP（监听并成功 GET 127.0.0.1）是否可用；同时返回一个空闲端口
function probeLoopbackPort() {
  return new Promise(resolve => {
    const srv = http.createServer((_req, res) => { res.writeHead(200); res.end('ok'); });
    srv.unref();
    srv.once('error', err => resolve({ ok: false, reason: err.code || err.message }));
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const req = http.get(`http://127.0.0.1:${port}/`, res => {
        res.resume();
        const ok = res.statusCode === 200;
        srv.close(() => resolve(ok ? { ok: true, port } : { ok: false, reason: `HTTP ${res.statusCode}` }));
      });
      req.setTimeout(600, () => req.destroy(new Error('ETIMEDOUT')));
      req.once('error', err => srv.close(() => resolve({ ok: false, reason: err.code || err.message })));
    });
  });
}

function writeMinimalSite(dir, extraWorksHtml = '') {
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.site-build.json'), JSON.stringify({
    counts: { all: 131, 'webgl-3d': 1, styles: 99, 'ppt-stories': 7, 'ppt-keynote': 24, archived: 96 },
    previews: 'none', fonts: 'fallback', gsap: '3.15.1',
  }));
  fs.writeFileSync(path.join(dir, 'data/works.json'), JSON.stringify({
    counts: { all: 131, 'webgl-3d': 1, styles: 99, 'ppt-stories': 7, 'ppt-keynote': 24, archived: 96 },
    works: [],
  }));
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html>
<html lang="zh-CN" class="no-js">
<head>
  <meta charset="utf-8">
  <title>北冥作品站测试页</title>
  <meta name="description" content="作品口径检查测试页面">
</head>
<body>
  <header id="nav"><a href="#works">作品</a></header>
  <main>
    <section id="hero"><h1 class="hero-glyphs">北冥</h1></section>
    <section id="engine"><div class="step-layer"></div></section>
    <section id="works" data-works>
      <p class="wk-lede">131 部成片，每一部都由代码合成出片：镜头、版式、笔触与混音都写在程序里。</p>
      ${extraWorksHtml}
      <p class="wk-note">注：素材来源写在每部的案例卡里。</p>
    </section>
  </main>
  <footer><p data-attribution>页脚署名区</p></footer>
</body>
</html>`);
}

test('S8 作品口径：可见文字、全部文字节点、替代文字与 meta 混入旧说法一律判不通过', async () => {
  const buckets = [
    {
      corpusName: '可见文字',
      inject: phrase => baseCopy({
        visible: `作品区说明：${phrase}，请勿使用旧口径。`,
        visibleT: `作品区说明：${phrase}，请勿使用旧口径。`,
      }),
    },
    {
      corpusName: '全部文字节点',
      inject: phrase => baseCopy({
        all: `隐藏节点里的旧口径：${phrase}。`,
        allT: `隐藏节点里的旧口径：${phrase}。`,
      }),
    },
    {
      corpusName: '替代文字（alt / title / aria-label）',
      inject: phrase => baseCopy({
        attrs: [`海报说明：${phrase}`],
        attrsT: [`海报说明：${phrase}`],
      }),
    },
    {
      corpusName: 'meta 与标题',
      inject: phrase => baseCopy({
        meta: ['北冥作品站', `页面简介：${phrase}`, '北冥', '作品站简介'],
      }),
    },
  ];

  for (const { corpusName, inject } of buckets) {
    for (const phrase of OLD_CLAIMS) {
      const rows = await runCopyChecks(inject(phrase));
      const claimRow = rows.find(r => r.name.includes('作品口径'));
      assert.ok(claimRow, '缺少 S8 作品口径检查项');
      assert.equal(
        claimRow.pass,
        false,
        `${corpusName} 含旧说法「${phrase}」时应判失败，实际通过：${JSON.stringify(claimRow)}`,
      );
      assert.ok(
        claimRow.info.includes(`${corpusName}有旧说法「${phrase}」`),
        `失败说明应包含「${corpusName}有旧说法「${phrase}」」，实际为：${claimRow.info}`,
      );
    }
  }
});

test('S8 作品口径：页脚署名区块内的旧说法同样拦截，上游项目名仍按署名例外放行', async () => {
  const rows = await runCopyChecks(baseCopy({
    visible: '131 部成片，每一部都由代码合成出片。页脚署名：RAEA，每一帧都由代码渲染。',
    visibleT: '131 部成片，每一部都由代码合成出片。',
    all: '131 部成片，每一部都由代码合成出片。页脚署名：RAEA，每一帧都由代码渲染。',
    allT: '131 部成片，每一部都由代码合成出片。',
    attribBlocks: [{ inFooter: true, text: '页脚署名：RAEA，每一帧都由代码渲染。' }],
  }));
  const termsRow = rows.find(r => r.name.includes('没有破折号与内部代号'));
  const claimRow = rows.find(r => r.name.includes('作品口径'));
  assert.ok(termsRow && claimRow);
  assert.equal(termsRow.pass, true, `页脚署名区块内的上游项目名应放行：${termsRow.info}`);
  assert.equal(claimRow.pass, false, `页脚署名区块内的旧说法也必须拦截：${claimRow.info}`);
  assert.match(claimRow.info, /可见文字有旧说法「每一帧都由代码渲染」/);
});

test('S8 作品口径：符合新口径且无旧说法时判通过', async () => {
  const rows = await runCopyChecks(baseCopy());
  const claimRow = rows.find(r => r.name.includes('作品口径'));
  assert.ok(claimRow);
  assert.equal(claimRow.pass, true, `合规文案应判通过：${claimRow.info}`);
});

test('S8 作品口径端到端：#works 混入「每一帧都由代码渲染」必须判不通过', async t => {
  if (!browserOk) return t.skip('缺少 Playwright 浏览器');
  const probe = await probeLoopbackPort();
  if (!probe.ok) return t.skip(`当前环境无法访问本地回环服务：${probe.reason}`);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-site-qa-'));
  const siteDir = path.join(base, 'site');
  const outDir = path.join(base, 'out');
  try {
    writeMinimalSite(siteDir, '<p>这段说明混入了旧口径：每一帧都由代码渲染。</p>');
    const res = spawnSync(
      process.execPath,
      [SITE_QA, '--dir', siteDir, '--port', String(probe.port), '--out', outDir, '--only', 'nojs', '--server', 'range'],
      { cwd: ROOT, encoding: 'utf8', timeout: 60000 },
    );
    assert.notEqual(res.status, 2, `site-qa 脚本自身异常退出：\n${res.stdout}\n${res.stderr}`);
    const reportPath = path.join(outDir, 'report.json');
    assert.ok(fs.existsSync(reportPath), `缺少报告文件 ${reportPath}`);
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    const s8 = report.gates.find(g => g.id === 'S8');
    assert.ok(s8, '报告缺少 S8 门禁');
    const claimCheck = s8.checks.find(c => c.name.includes('作品口径'));
    assert.ok(claimCheck, 'S8 缺少作品口径检查项');
    assert.equal(claimCheck.pass, false, `混入旧口径「每一帧都由代码渲染」时应判失败，实际通过：${JSON.stringify(claimCheck)}`);
    assert.match(claimCheck.info, /可见文字有旧说法「每一帧都由代码渲染」/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('S8 作品口径端到端：无旧说法的合规页面判通过', async t => {
  if (!browserOk) return t.skip('缺少 Playwright 浏览器');
  const probe = await probeLoopbackPort();
  if (!probe.ok) return t.skip(`当前环境无法访问本地回环服务：${probe.reason}`);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-site-qa-'));
  const siteDir = path.join(base, 'site');
  const outDir = path.join(base, 'out');
  try {
    writeMinimalSite(siteDir, '<p>每一部作品的镜头与版式均由代码驱动。</p>');
    const res = spawnSync(
      process.execPath,
      [SITE_QA, '--dir', siteDir, '--port', String(probe.port), '--out', outDir, '--only', 'nojs', '--server', 'range'],
      { cwd: ROOT, encoding: 'utf8', timeout: 60000 },
    );
    assert.notEqual(res.status, 2, `site-qa 脚本自身异常退出：\n${res.stdout}\n${res.stderr}`);
    const report = JSON.parse(fs.readFileSync(path.join(outDir, 'report.json'), 'utf8'));
    const s8 = report.gates.find(g => g.id === 'S8');
    const claimCheck = s8.checks.find(c => c.name.includes('作品口径'));
    assert.ok(claimCheck);
    assert.equal(claimCheck.pass, true, `合规页面应判通过：${JSON.stringify(claimCheck)}`);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

const IS_WIN = process.platform === 'win32';
const sleep = ms => new Promise(r => setTimeout(r, ms));

function cleanPyEnv(extra = {}) {
  const env = { ...process.env };
  delete env.BEIMING_PYTHON;
  delete env.BEIMING_PY;
  delete env.PYTHON;
  return { ...env, ...extra };
}

async function pickTestPort() {
  const p = await probeLoopbackPort();
  if (p.ok) return p.port;
  return 18110 + Math.floor(Math.random() * 10000);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function writeFakePython(dir, name, body) {
  const scriptPath = path.join(dir, `${name}.mjs`);
  const binPath = path.join(dir, name);
  fs.writeFileSync(scriptPath, body);
  fs.writeFileSync(
    binPath,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} "$@"\n`,
    { mode: 0o755 },
  );
  return binPath;
}

function fakeProbeSnippet(binPath, dir) {
  const payload = JSON.stringify({
    v: [3, 12, 0],
    exe: binPath,
    prefix: dir,
    base: dir,
    platform: process.platform,
    machine: process.arch,
    system: process.platform,
    impl: 'cpython',
    os_name: 'posix',
    python_full_version: '3.12.0',
  });
  return `if (process.argv[2] === '-c') { console.log(${JSON.stringify(payload)}); process.exit(0); }`;
}

function writeFdTracker(dir, outPath) {
  const trackerPath = path.join(dir, 'fd-tracker.mjs');
  fs.writeFileSync(trackerPath, `
import fs from 'node:fs';
const opened = [];
const closed = [];
const origOpen = fs.openSync;
const origClose = fs.closeSync;
fs.openSync = function wrappedOpenSync(filePath, ...rest) {
  const fd = origOpen.call(this, filePath, ...rest);
  if (String(filePath).endsWith('server.log')) opened.push(fd);
  return fd;
};
fs.closeSync = function wrappedCloseSync(fd, ...rest) {
  if (opened.includes(fd)) closed.push(fd);
  return origClose.call(this, fd, ...rest);
};
process.on('exit', () => {
  const closedSet = new Set(closed);
  const leaked = opened.filter(fd => !closedSet.has(fd));
  fs.writeFileSync(${JSON.stringify(outPath)}, JSON.stringify({ opened, closed, leaked }));
});
`);
  return trackerPath;
}

function findS1RefLine(stdout) {
  return stdout.split(/\r?\n/).find(line => line.includes('[S1]') && line.includes('都能解析到文件')) || '';
}

test('S1 静态核对：缺失或越界的 data-hover 悬停视频判不通过，存在的 data-hover 判通过', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-site-qa-hover-'));
  const emptyBin = path.join(base, 'empty-bin');
  fs.mkdirSync(emptyBin, { recursive: true });
  const fastEnv = cleanPyEnv({ PATH: emptyBin, BEIMING_PYTHON: path.join(base, 'no-python') });
  const runS1 = async (siteDir, outDir) => {
    const port = await pickTestPort();
    const res = spawnSync(
      process.execPath,
      [SITE_QA, '--dir', siteDir, '--port', String(port), '--out', outDir, '--only', 'nojs', '--server', 'python'],
      { cwd: ROOT, env: fastEnv, encoding: 'utf8', timeout: 30000 },
    );
    const line = findS1RefLine(res.stdout);
    assert.ok(line, `输出缺少 S1 引用检查行：\n${res.stdout}\n${res.stderr}`);
    return line;
  };
  try {
    const badSite = path.join(base, 'site-missing');
    writeMinimalSite(
      badSite,
      '<ul><li class="wk-frame" data-preview="media/ok.mp4" data-hover="media/hover/missing.mp4"><a href="media/ok.mp4">ok</a></li></ul>',
    );
    fs.mkdirSync(path.join(badSite, 'media'), { recursive: true });
    fs.writeFileSync(path.join(badSite, 'media/ok.mp4'), 'stub');
    const badLine = await runS1(badSite, path.join(base, 'out-missing'));
    assert.match(badLine, /\[S1\] 失败/, `缺失 data-hover 文件时 S1 必须判失败，实际：${badLine}`);
    assert.ok(
      badLine.includes('data-hover="media/hover/missing.mp4"'),
      `失败说明应指出缺失的 data-hover 引用，实际：${badLine}`,
    );

    const absSite = path.join(base, 'site-abs');
    writeMinimalSite(absSite, '<ul><li class="wk-frame" data-hover="/media/hover/abs.mp4"></li></ul>');
    const absLine = await runS1(absSite, path.join(base, 'out-abs'));
    assert.match(absLine, /\[S1\] 失败/, `以 / 开头的 data-hover 必须判失败，实际：${absLine}`);
    assert.ok(absLine.includes('data-hover="/media/hover/abs.mp4"'), `应拦截以 / 开头的 data-hover：${absLine}`);

    const escSite = path.join(base, 'site-escape');
    writeMinimalSite(escSite, '<ul><li class="wk-frame" data-hover="../escape.mp4"></li></ul>');
    const escLine = await runS1(escSite, path.join(base, 'out-escape'));
    assert.match(escLine, /\[S1\] 失败/, `越界目录的 data-hover 必须判失败，实际：${escLine}`);
    assert.ok(escLine.includes('data-hover="../escape.mp4"'), `应拦截越界目录的 data-hover：${escLine}`);

    const okSite = path.join(base, 'site-ok');
    writeMinimalSite(
      okSite,
      '<ul><li class="wk-frame" data-preview="media/ok.mp4" data-hover="media/hover/ok.mp4"><a href="media/ok.mp4">ok</a></li></ul>',
    );
    fs.mkdirSync(path.join(okSite, 'media/hover'), { recursive: true });
    fs.writeFileSync(path.join(okSite, 'media/ok.mp4'), 'stub');
    fs.writeFileSync(path.join(okSite, 'media/hover/ok.mp4'), 'stub');
    const okLine = await runS1(okSite, path.join(base, 'out-ok'));
    assert.match(okLine, /\[S1\] 通过/, `存在的 data-hover 应判通过，实际：${okLine}`);
    assert.match(okLine, /核对 4 处引用/, `核对引用计数应包含 data-hover（#works、data-preview、data-hover、href 共 4 处），实际：${okLine}`);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('本地服务：python 模式打开 server.log 后必须在父进程关闭文件描述符且不影响子进程写日志', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-site-qa-fd-'));
  const siteDir = path.join(base, 'site');
  const outDir = path.join(base, 'out');
  const trackerOut = path.join(base, 'fd-report.json');
  const fakeChrome = path.join(base, 'no-chrome');
  try {
    writeMinimalSite(siteDir);
    const tracker = writeFdTracker(base, trackerOut);
    const port = await pickTestPort();
    let env;
    if (IS_WIN) {
      const py = await resolvePython({ root: ROOT });
      if (!py.ok) return t.skip('缺少可用 Python');
      env = cleanPyEnv({ BEIMING_PYTHON: py.executable });
    } else {
      const binDir = path.join(base, 'bin');
      fs.mkdirSync(binDir, { recursive: true });
      const fakePy = writeFakePython(
        binDir,
        'python3',
        `${fakeProbeSnippet(path.join(binDir, 'python3'), base)}\nconsole.log('child-log-ok');\nprocess.exit(1);\n`,
      );
      env = cleanPyEnv({ PATH: binDir, BEIMING_PYTHON: fakePy });
    }
    const res = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(tracker).href, SITE_QA, '--dir', siteDir, '--port', String(port), '--out', outDir, '--only', 'nojs', '--server', 'python', '--chrome', fakeChrome],
      { cwd: ROOT, env, encoding: 'utf8', timeout: 30000 },
    );
    assert.ok(fs.existsSync(trackerOut), `未产出 FD 记录文件：\n${res.stdout}\n${res.stderr}`);
    const rec = JSON.parse(fs.readFileSync(trackerOut, 'utf8'));
    assert.ok(rec.opened.length >= 1, `应记录到 server.log 打开动作，实际：${JSON.stringify(rec)}`);
    assert.deepEqual(rec.leaked, [], `父进程未关闭 server.log 文件描述符：${JSON.stringify(rec)}`);
    if (!IS_WIN) {
      const logContent = fs.readFileSync(path.join(outDir, 'server.log'), 'utf8');
      assert.match(logContent, /child-log-ok/, `父进程关闭 FD 后子进程仍应正常写入 server.log，实际：${JSON.stringify(logContent)}`);
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('本地服务：python 启动触发 spawn error 时应受控退出 2 并关闭日志 FD，而非未捕获异常崩溃', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-site-qa-err-'));
  const siteDir = path.join(base, 'site');
  const outDir = path.join(base, 'out');
  const emptyBin = path.join(base, 'empty-bin');
  const fakeChrome = path.join(base, 'no-chrome');
  fs.mkdirSync(emptyBin, { recursive: true });
  try {
    writeMinimalSite(siteDir);
    const port1 = await pickTestPort();
    const missingEnv = cleanPyEnv({
      PATH: emptyBin,
      BEIMING_PYTHON: path.join(base, 'missing-python'),
    });
    const rMissing = spawnSync(
      process.execPath,
      [SITE_QA, '--dir', siteDir, '--port', String(port1), '--out', outDir, '--only', 'nojs', '--server', 'python', '--chrome', fakeChrome],
      { cwd: ROOT, env: missingEnv, encoding: 'utf8', timeout: 30000 },
    );
    assert.equal(rMissing.status, 2, `缺少 Python 时应按脚本出错退出 2，实际 ${rMissing.status}：\n${rMissing.stderr}`);
    assert.doesNotMatch(rMissing.stderr, /Unhandled 'error' event/, `不应出现未捕获 error 事件崩溃：\n${rMissing.stderr}`);

    if (!IS_WIN) {
      // 探测阶段通过后立即删除自身，迫使随后 startServer 里的 spawn 真实触发 ENOENT error 事件
      const outDir2 = path.join(base, 'out-vanish');
      const trackerOut = path.join(base, 'fd-vanish.json');
      const tracker = writeFdTracker(base, trackerOut);
      const vanishBin = path.join(base, 'vanish-py');
      writeFakePython(
        base,
        'vanish-py',
        `import fs from 'node:fs';\n${fakeProbeSnippet(vanishBin, base).replace('process.exit(0);', `fs.unlinkSync(${JSON.stringify(vanishBin)}); process.exit(0);`)}\nprocess.exit(1);\n`,
      );
      const port2 = await pickTestPort();
      const rVanish = spawnSync(
        process.execPath,
        ['--import', pathToFileURL(tracker).href, SITE_QA, '--dir', siteDir, '--port', String(port2), '--out', outDir2, '--only', 'nojs', '--server', 'python', '--chrome', fakeChrome],
        { cwd: ROOT, env: cleanPyEnv({ PATH: emptyBin, BEIMING_PYTHON: vanishBin }), encoding: 'utf8', timeout: 30000 },
      );
      assert.equal(rVanish.status, 2, `spawn ENOENT 应受控退出 2，实际 ${rVanish.status}：\n${rVanish.stdout}\n${rVanish.stderr}`);
      assert.doesNotMatch(rVanish.stderr, /Unhandled 'error' event/, `spawn 缺 error 监听导致崩溃：\n${rVanish.stderr}`);
      assert.match(rVanish.stderr, /出错：无法启动本地服务/, `应输出受控启动失败说明，实际：\n${rVanish.stderr}`);
      const rec = JSON.parse(fs.readFileSync(trackerOut, 'utf8'));
      assert.ok(rec.opened.length >= 1, `应记录到 server.log 打开动作：${JSON.stringify(rec)}`);
      assert.deepEqual(rec.leaked, [], `spawn error 路径下仍须关闭 server.log FD：${JSON.stringify(rec)}`);
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('跨平台 Python 入口：PATH 不含 python3 时，--build 与 --server python 均经统一入口启动', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-site-qa-py-'));
  const emptyBin = path.join(base, 'empty-bin');
  const siteDir = path.join(base, 'site');
  const outDir = path.join(base, 'out');
  const fakeChrome = path.join(base, 'no-chrome');
  fs.mkdirSync(emptyBin, { recursive: true });
  try {
    const port = await pickTestPort();
    if (IS_WIN) {
      const py = await resolvePython({ root: ROOT });
      if (!py.ok) return t.skip('缺少可用 Python');
      writeMinimalSite(siteDir);
      const res = spawnSync(
        process.execPath,
        [SITE_QA, '--dir', siteDir, '--port', String(port), '--out', outDir, '--only', 'nojs', '--server', 'python', '--chrome', fakeChrome],
        { cwd: ROOT, env: cleanPyEnv({ PATH: emptyBin, BEIMING_PYTHON: py.executable }), encoding: 'utf8', timeout: 30000 },
      );
      assert.doesNotMatch(res.stderr, /spawn python3 ENOENT/, `不应硬编码调用 python3：\n${res.stderr}`);
      assert.doesNotMatch(res.stderr, /Unhandled 'error' event/, `不应未捕获崩溃：\n${res.stderr}`);
      return;
    }

    const callsFile = path.join(base, 'calls.jsonl');
    const customPy = path.join(base, 'custom-py');
    writeFakePython(
      base,
      'custom-py',
      `
import fs from 'node:fs';
import path from 'node:path';
${fakeProbeSnippet(customPy, base)}
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(args) + '\\n');
if (args[0] === 'tools/build-showcase.py') {
  const outIdx = args.indexOf('--out');
  const dir = outIdx >= 0 ? args[outIdx + 1] : '';
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.site-build.json'), JSON.stringify({
    counts: { all: 131, 'webgl-3d': 1, styles: 99, 'ppt-stories': 7, 'ppt-keynote': 24, archived: 96 },
    previews: 'none', fonts: 'fallback', gsap: '3.15.1',
  }));
  fs.writeFileSync(path.join(dir, 'data/works.json'), JSON.stringify({
    counts: { all: 131, 'webgl-3d': 1, styles: 99, 'ppt-stories': 7, 'ppt-keynote': 24, archived: 96 },
    works: [],
  }));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html lang="zh-CN"><body><section id="works" data-works></section></body></html>');
  console.log('custom-py-build-ok');
  process.exit(0);
}
if (args.includes('http.server')) {
  console.log('custom-py-server-ok');
  process.exit(1);
}
process.exit(1);
`,
    );
    const res = spawnSync(
      process.execPath,
      [SITE_QA, '--build', '--dir', siteDir, '--port', String(port), '--out', outDir, '--only', 'nojs', '--server', 'python', '--chrome', fakeChrome],
      { cwd: ROOT, env: cleanPyEnv({ PATH: emptyBin, BEIMING_PYTHON: customPy }), encoding: 'utf8', timeout: 30000 },
    );
    assert.doesNotMatch(res.stderr, /spawn python3 ENOENT/, `不应硬编码 python3：\n${res.stderr}`);
    assert.doesNotMatch(res.stderr, /Unhandled 'error' event/, `不应出现未捕获 error：\n${res.stderr}`);
    assert.ok(fs.existsSync(callsFile), `统一 Python 入口未被调用：\n${res.stdout}\n${res.stderr}`);
    const calls = fs.readFileSync(callsFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.ok(calls.some(a => a[0] === 'tools/build-showcase.py'), `--build 应经统一 Python 入口运行，实际调用：${JSON.stringify(calls)}`);
    assert.ok(calls.some(a => a.includes('http.server')), `--server python 应经统一 Python 入口运行，实际调用：${JSON.stringify(calls)}`);
    assert.match(res.stdout, /\[S1\] 通过\s+构建器退出码 0/, `构建器应通过，实际：\n${res.stdout}`);
    assert.match(fs.readFileSync(path.join(outDir, 'build.log'), 'utf8'), /custom-py-build-ok/);
    assert.match(fs.readFileSync(path.join(outDir, 'server.log'), 'utf8'), /custom-py-server-ok/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('信号清理：收到 SIGTERM 或 SIGINT 中断时结束本地服务子进程，不留孤儿进程', { skip: IS_WIN && 'Windows 没有 POSIX 信号' }, async () => {
  for (const [sig, expectedCode] of [['SIGTERM', 143], ['SIGINT', 130]]) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), `beiming-site-qa-${sig.toLowerCase()}-`));
    const binDir = path.join(base, 'bin');
    const siteDir = path.join(base, 'site');
    const outDir = path.join(base, 'out');
    const pidFile = path.join(base, 'server.pid');
    const fakeChrome = path.join(base, 'no-chrome');
    fs.mkdirSync(binDir, { recursive: true });
    let qaProc = null;
    let childPid = 0;
    try {
      writeMinimalSite(siteDir);
      const holdPy = writeFakePython(
        binDir,
        'python3',
        `
import fs from 'node:fs';
${fakeProbeSnippet(path.join(binDir, 'python3'), base)}
if (process.argv.includes('http.server')) {
  const tmp = ${JSON.stringify(pidFile + '.tmp')};
  fs.writeFileSync(tmp, String(process.pid));
  fs.renameSync(tmp, ${JSON.stringify(pidFile)});
  setInterval(() => {}, 1000);
}
`,
      );
      const port = await pickTestPort();
      qaProc = spawn(
        process.execPath,
        [SITE_QA, '--dir', siteDir, '--port', String(port), '--out', outDir, '--only', 'nojs', '--server', 'python', '--chrome', fakeChrome],
        { cwd: ROOT, env: cleanPyEnv({ PATH: binDir, BEIMING_PYTHON: holdPy }), stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let stderr = '';
      qaProc.stderr.on('data', chunk => { stderr += chunk; });
      const exited = new Promise(resolve => {
        qaProc.once('exit', (code, signal) => resolve({ code, signal }));
      });
      const deadline = Date.now() + 8000;
      while (!fs.existsSync(pidFile) && Date.now() < deadline && qaProc.exitCode === null) {
        await sleep(25);
      }
      assert.ok(fs.existsSync(pidFile), `本地服务子进程未在预期内启动（${sig}）：\n${stderr}`);
      childPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      assert.ok(isPidAlive(childPid), `子进程 PID=${childPid} 应处于运行中`);

      qaProc.kill(sig);
      const res = await exited;
      assert.equal(isPidAlive(childPid), false, `收到 ${sig} 后本地服务子进程 PID=${childPid} 仍存活，留下孤儿进程`);
      assert.equal(res.signal, null, `${sig} 应被捕获并按约定退出码收尾，实际被信号直接终止：${res.signal}`);
      assert.equal(res.code, expectedCode, `收到 ${sig} 应以 ${expectedCode} 退出，实际 ${res.code}：\n${stderr}`);
    } finally {
      if (childPid && isPidAlive(childPid)) {
        try { process.kill(childPid, 'SIGKILL'); } catch {}
      }
      if (qaProc && qaProc.exitCode === null) {
        try { qaProc.kill('SIGKILL'); } catch {}
      }
      fs.rmSync(base, { recursive: true, force: true });
    }
  }
});

test('参数校验与防误删：裸 --、空 --out=、--out 指向仓库根与 --bogus --help 一律退出 2 且不碰磁盘产物', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-site-qa-args-'));
  try {
    const outDir = path.join(base, 'existing-out');
    fs.mkdirSync(outDir, { recursive: true });
    const sentinelReport = path.join(outDir, 'report.json');
    const sentinelShot = path.join(outDir, 'desk-01.jpg');
    fs.writeFileSync(sentinelReport, '{"sentinel":true}\n');
    fs.writeFileSync(sentinelShot, 'keep-me');

    const cases = [
      ['--out', outDir, '--'],
      ['--out', outDir, '--', '--help'],
      ['--out='],
      ['--out', ''],
      ['--out', '.'],
      ['--dir=', '--out', outDir],
      ['--dir=out/review-no-such-build', '--out', outDir],
      ['--out', outDir, '--bogus', '--help'],
      ['first', '--help'],
    ];
    for (const args of cases) {
      const r = spawnSync(process.execPath, [SITE_QA, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 15_000 });
      assert.equal(r.status, 2, `site-qa ${args.join(' ')} 应退出 2，实际 ${r.status}\nstdout:${r.stdout}\nstderr:${r.stderr}`);
      assert.equal(fs.readFileSync(sentinelReport, 'utf8'), '{"sentinel":true}\n', `site-qa ${args.join(' ')} 不得删除或改写已有 report.json`);
      assert.equal(fs.readFileSync(sentinelShot, 'utf8'), 'keep-me', `site-qa ${args.join(' ')} 不得删除已有截图`);
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
