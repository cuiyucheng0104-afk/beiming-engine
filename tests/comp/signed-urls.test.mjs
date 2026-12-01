// signed-urls.mjs 与配套权利文档的命令行模板、路径通配和 Python 入口回归测试。
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, j, hasGit, mkRepo, rm, runCli, parseEnvelope } from './helpers.mjs';

const SCRIPT = 'tools/compliance/signed-urls.mjs';
const FAKE_URL = j('https://b.oss.aliyuncs.com/a.mp3?Expires=1762300000&OSS', 'AccessKeyId=', 'abc', '&Signature=x%2By');

test('signed-urls 命令模板：--help 与清单文档首行给出完整的 list --md --check <文件>', { skip: !hasGit }, () => {
  const help = runCli(SCRIPT, ['--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /list \[--json\] \[--md \[--out <文件> \| --check <文件>\]\]/, '--help 用法行应表明 --out 与 --check 依赖 --md');
  assert.match(help.stdout, /--check <文件>.*只在 list --md 时可用/, '--help 的 --check 说明应注明依赖 list --md');

  const dir = mkRepo({ 'cases/source/c1/tts.json': `{"url":"${FAKE_URL}"}\n`, 'docs/rights/signed-urls.md': '旧清单\n' });
  try {
    const out = runCli(SCRIPT, ['list', '--md', '--out', 'docs/rights/signed-urls.md', '--root', dir]);
    assert.equal(out.code, 0, out.stderr);
    const generated = fs.readFileSync(path.join(dir, 'docs/rights/signed-urls.md'), 'utf8');
    const expectedCmd = 'node tools/compliance/signed-urls.mjs list --md --check docs/rights/signed-urls.md';
    assert.ok(generated.includes(`\`${expectedCmd}\``), `生成的清单首行缺少完整核对命令：${generated.split('\n')[2]}`);

    // 按首行模板原样执行核对命令，不得退出码 2
    const checkArgs = expectedCmd.split(' ').slice(2);
    const ok = runCli(SCRIPT, [...checkArgs, '--root', dir]);
    assert.equal(ok.code, 0, `按生成模板执行核对失败：${ok.stdout}${ok.stderr}`);

    // 漏掉 --md 仍按用法错误退出码 2
    const bad = runCli(SCRIPT, ['list', '--check', 'docs/rights/signed-urls.md', '--root', dir]);
    assert.equal(bad.code, 2, '未传 --md 时仍应返回用法错误退出码 2');
  } finally { rm(dir); }

  const repoDoc = fs.readFileSync(path.join(REPO, 'docs/rights/signed-urls.md'), 'utf8');
  assert.ok(
    repoDoc.includes('`node tools/compliance/signed-urls.mjs list --md --check docs/rights/signed-urls.md`'),
    'docs/rights/signed-urls.md 首行应包含完整的 list --md --check 命令模板',
  );
});

test('signed-urls strip --path：**/ 匹配零层与多层目录，不漏顶层或深层子目录', { skip: !hasGit }, () => {
  const body = `{"url":"${FAKE_URL}"}\n`;
  const dir = mkRepo({
    'wav/root.json': body,
    'cases/source/top.json': body,
    'cases/source/ppt-a/direct.json': body,
    'cases/source/ppt-a/配音/wav/b01.json': body,
    'cases/source/ppt-b/旁白/wav/n01.json': body,
    'cases/source/ppt-b/旁白/wav11/n02.json': body,
    'cases/source/ppt-c/旁白v2/试听/v1/t.json': body,
    'cases/source/ppt-d/film/vo/a1.json': body,
    'cases/source/other/keep.json': body,
    'cases/source/ppt-adirect.json': body,
  });
  try {
    const allSourceJson = runCli(SCRIPT, ['strip', '--root', dir, '--path', 'cases/source/**/*.json', '--json']);
    assert.equal(allSourceJson.code, 0, allSourceJson.stderr);
    const gotSource = parseEnvelope(allSourceJson.stdout).result.files.map(f => f.file);
    assert.deepEqual(gotSource, [
      'cases/source/other/keep.json',
      'cases/source/ppt-a/direct.json',
      'cases/source/ppt-a/配音/wav/b01.json',
      'cases/source/ppt-adirect.json',
      'cases/source/ppt-b/旁白/wav/n01.json',
      'cases/source/ppt-b/旁白/wav11/n02.json',
      'cases/source/ppt-c/旁白v2/试听/v1/t.json',
      'cases/source/ppt-d/film/vo/a1.json',
      'cases/source/top.json',
    ]);

    const pptJson = runCli(SCRIPT, ['strip', '--root', dir, '--path', 'cases/source/ppt-*/**/*.json', '--json']);
    assert.equal(pptJson.code, 0, pptJson.stderr);
    const gotPpt = parseEnvelope(pptJson.stdout).result.files.map(f => f.file);
    assert.deepEqual(gotPpt, [
      'cases/source/ppt-a/direct.json',
      'cases/source/ppt-a/配音/wav/b01.json',
      'cases/source/ppt-b/旁白/wav/n01.json',
      'cases/source/ppt-b/旁白/wav11/n02.json',
      'cases/source/ppt-c/旁白v2/试听/v1/t.json',
      'cases/source/ppt-d/film/vo/a1.json',
    ]);

    const wavJson = runCli(SCRIPT, ['strip', '--root', dir, '--path', '**/wav/*.json', '--json']);
    assert.equal(wavJson.code, 0, wavJson.stderr);
    const gotWav = parseEnvelope(wavJson.stdout).result.files.map(f => f.file);
    assert.deepEqual(gotWav, [
      'cases/source/ppt-a/配音/wav/b01.json',
      'cases/source/ppt-b/旁白/wav/n01.json',
      'wav/root.json',
    ]);

    // 非目录边界的 **/ 不能吞掉斜杠
    const partial = runCli(SCRIPT, ['strip', '--root', dir, '--path', 'cases/source/ppt-**/direct.json', '--json']);
    assert.equal(partial.code, 0, partial.stderr);
    const gotPartial = parseEnvelope(partial.stdout).result.files.map(f => f.file);
    assert.deepEqual(gotPartial, ['cases/source/ppt-a/direct.json']);
  } finally { rm(dir); }
});

test('docs/rights/README.md 签名链接路径说明覆盖实际清单里的全部子目录', () => {
  const readme = fs.readFileSync(path.join(REPO, 'docs/rights/README.md'), 'utf8');
  assert.ok(
    !readme.includes('（`cases/source/ppt-*/配音/wav/*.json`）'),
    '不应把 281 个文件的路径范围窄写成 cases/source/ppt-*/配音/wav/*.json',
  );
  assert.ok(readme.includes('`cases/source/ppt-*/**/*.json`'), '应使用覆盖多级子目录的通配 cases/source/ppt-*/**/*.json');
  for (const dirHint of ['配音/wav/', '旁白/wav/', '旁白/wav11/', '旁白v2/wav/', '旁白v2/试听/v*/', 'film/vo/']) {
    assert.ok(readme.includes(dirHint), `docs/rights/README.md 漏写子目录 ${dirHint}`);
  }
});

test('signed-urls --write 下一步提示与 docs/rights/README.md 统一经 node tools/env/py.mjs 调用 casebook.py', { skip: !hasGit }, () => {
  const dir = mkRepo({ 'cases/source/c1/tts.json': `{"url":"${FAKE_URL}"}\n` });
  try {
    const r = runCli(SCRIPT, ['strip', '--root', dir, '--write']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /node tools\/env\/py\.mjs tools\/casebook\.py check/, 'strip --write 提示应经 node tools/env/py.mjs 运行 casebook.py');
    assert.doesNotMatch(r.stdout, /(?:^|[\s`])python\s+tools\/casebook\.py/, 'strip --write 提示不应写裸 python');
  } finally { rm(dir); }

  const readme = fs.readFileSync(path.join(REPO, 'docs/rights/README.md'), 'utf8');
  assert.match(readme, /node tools\/env\/py\.mjs tools\/casebook\.py check/, 'docs/rights/README.md 应经 node tools/env/py.mjs 运行 casebook.py');
  assert.doesNotMatch(readme, /^\s*python\s+tools\/casebook\.py/m, 'docs/rights/README.md 不应写裸 python');
});

test('signed-urls 仓库现状：list --md --check docs/rights/signed-urls.md 退出 0，空清单如实记录历史清理日期与出处', { skip: !hasGit }, () => {
  const r = runCli(SCRIPT, ['list', '--md', '--check', 'docs/rights/signed-urls.md']);
  assert.equal(r.code, 0, `docs/rights/signed-urls.md 应与当前仓库一致（exit 0）：${r.stdout}${r.stderr}`);

  const repoDoc = fs.readFileSync(path.join(REPO, 'docs/rights/signed-urls.md'), 'utf8');
  assert.match(repoDoc, /共 \*\*0\*\* 处/);
  assert.match(repoDoc, /2026-11-10/);
  assert.match(repoDoc, /版本历史/);

  // 非空清单仍保留原清理指引文案，不被空清单说明替代
  const dir = mkRepo({ 'cases/source/c1/tts.json': `{"url":"${FAKE_URL}"}\n` });
  try {
    const nonEmpty = runCli(SCRIPT, ['list', '--md', '--root', dir]);
    assert.equal(nonEmpty.code, 0, nonEmpty.stderr);
    assert.match(nonEmpty.stdout, /共 \*\*1\*\* 处/);
    assert.doesNotMatch(nonEmpty.stdout, /当前仓库实扫为 \*\*0 处\*\*/);
  } finally { rm(dir); }
});

test('signed-urls list：签名参数大小写变体与畸形百分号过期值不崩溃并全部检出', { skip: !hasGit }, () => {
  const badSe = j('https://b.example.com/a.mp3?', 'sig=abc', '&se=%ZZ');
  const lowerAmz = j('https://b.example.com/b.mp3?', 'x-amz-signature=abc', '&x-amz-date=20251101T000000Z&x-amz-expires=3600');
  const upperOss = j('https://b.example.com/c.mp3?', 'X-OSS-Signature=abc', '&X-OSS-Expires=1762300000');
  const dir = mkRepo({
    'cases/source/c1/a.json': `{"u":"${badSe}"}\n`,
    'cases/source/c1/b.json': `{"u":"${lowerAmz}"}\n`,
    'cases/source/c1/c.json': `{"u":"${upperOss}"}\n`,
  });
  try {
    const r = runCli(SCRIPT, ['list', '--root', dir, '--json']);
    assert.equal(r.code, 0, r.stderr);
    const env = parseEnvelope(r.stdout);
    assert.equal(env.result.count, 3);
    const byFile = new Map(env.result.items.map(i => [i.file, i]));
    assert.equal(byFile.get('cases/source/c1/a.json')?.expires, null);
    assert.equal(byFile.get('cases/source/c1/b.json')?.expires, '2025-11-01T01:00:00.000Z');
    assert.equal(byFile.get('cases/source/c1/c.json')?.expires, new Date(1762300000 * 1000).toISOString());
  } finally { rm(dir); }
});
