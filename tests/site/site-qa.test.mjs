// 作品站集成验收（tools/site-qa.mjs）S8 文案口径门禁回归测试。
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { browserOk } from '../ci/browser.mjs';
import { copyChecks } from '../../tools/site-qa.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SITE_QA = path.join(ROOT, 'tools/site-qa.mjs');

const OLD_CLAIMS = ['每一帧都由代码渲染', '每一帧都由代码画出来', '不是素材剪辑', '全部由代码逐帧渲染'];

function baseCopy(overrides = {}) {
  const lede = '97 部成片，每一部都由代码合成出片：镜头、版式、笔触与混音都写在程序里。';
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
    all: 97,
    visible: 97,
    links: 97,
    groups: [
      { key: 'styles', n: 66, label: '66 部', toc: '66' },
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
    counts: { all: 97, styles: 66, 'ppt-stories': 7, 'ppt-keynote': 24, archived: 96 },
    previews: 'none', fonts: 'fallback', gsap: '3.15.1',
  }));
  fs.writeFileSync(path.join(dir, 'data/works.json'), JSON.stringify({
    counts: { all: 97, styles: 66, 'ppt-stories': 7, 'ppt-keynote': 24, archived: 96 },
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
      <p class="wk-lede">97 部成片，每一部都由代码合成出片：镜头、版式、笔触与混音都写在程序里。</p>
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
    visible: '97 部成片，每一部都由代码合成出片。页脚署名：RAEA，每一帧都由代码渲染。',
    visibleT: '97 部成片，每一部都由代码合成出片。',
    all: '97 部成片，每一部都由代码合成出片。页脚署名：RAEA，每一帧都由代码渲染。',
    allT: '97 部成片，每一部都由代码合成出片。',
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
