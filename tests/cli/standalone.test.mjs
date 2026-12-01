import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkEmbedded, isFilmEntry, verifyAssetIntegrity } from '../../tools/standalone/build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BUILD = path.join(ROOT, 'tools/standalone/build.mjs');
const LOCK = JSON.parse(fs.readFileSync(path.join(ROOT, 'fonts/fonts.lock.json'), 'utf8'));
const LOCK_FONT = LOCK.fonts.find(f => f.id === 'ma-shan-zheng');

function makeFixture(t, { style = { id: 'beiming-original', version: 1 }, html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>t</title></head><body><script type="module" src="./main.js"></script></body></html>\n' } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-standalone-test-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.mkdirSync(path.join(dir, 'fonts'), { recursive: true });
  const fontBytes = Buffer.from('wOF2dummy-subset-bytes');
  const fontSha = createHash('sha256').update(fontBytes).digest('hex');
  fs.writeFileSync(path.join(dir, 'fonts/bm-title-400.woff2'), fontBytes);
  fs.writeFileSync(path.join(dir, 'fonts/OFL.txt'), 'OFL license text\n');
  fs.writeFileSync(path.join(dir, 'fonts/fonts.json'), JSON.stringify({
    fonts: [{
      family: 'BM Title',
      weight: 400,
      chars: '测',
      file: 'bm-title-400.woff2',
      sha256: fontSha,
      source: { id: LOCK_FONT.id, version: LOCK_FONT.version, sha256: LOCK_FONT.sha256 },
    }],
  }, null, 2));

  const film = {
    schemaVersion: 2,
    id: 'standalone-fixture',
    fonts: [{ family: 'BM Title', source: LOCK_FONT.id, weight: 400 }],
    texts: [{ id: 't1', text: '测', font: 'BM Title' }],
    standalone: { plates: [] },
  };
  if (style !== null) film.style = style;
  fs.writeFileSync(path.join(dir, 'film.json'), JSON.stringify(film, null, 2));
  fs.writeFileSync(path.join(dir, 'index.html'), html);
  fs.writeFileSync(path.join(dir, 'main.js'), 'export const ok = window.__WX_ASSETS != null;\nconsole.log(ok);\n');
  return dir;
}

function runBuild(filmDir) {
  return spawnSync(process.execPath, [BUILD, filmDir, '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 60_000 });
}

test('Vite 的 POSIX 模块 ID 匹配 Windows 入口，不匹配同名的别处入口', () => {
  const entry = String.raw`示例工作区\演示\film\main.js`;
  assert.ok(isFilmEntry('示例工作区/演示/film/main.js', entry));
  assert.ok(!isFilmEntry('示例工作区/演示/other/main.js', entry));
});

test('没有注入资源、缺少任一字体或缺底板，都不能交付离线包', () => {
  const embedded = { manifest: { fonts: [{file:'x.woff2'}] }, 'fonts/x.woff2':'data:font/woff2;base64,d09GMg==', 'plates/paper.webp':'data:image/webp;base64,UklGRg==' };
  const parts = ['window.__WX_ASSETS=', embedded['fonts/x.woff2'], embedded['plates/paper.webp']];
  checkEmbedded(parts.join(' '), embedded);
  for (const required of parts) assert.throws(() => checkEmbedded(parts.filter(x => x !== required).join(' '), embedded), { code:'contract.assets' });
});

test('固定哈希校验：音频与许可文件字节数或 SHA-256 不符时直接拒包', () => {
  const data = Buffer.from('beiming-audio-bytes');
  const sha256 = createHash('sha256').update(data).digest('hex');
  assert.equal(verifyAssetIntegrity(data, { bytes: data.length, sha256 }, 'audio/test.ogg'), sha256);
  assert.throws(() => verifyAssetIntegrity(data, { bytes: data.length + 1, sha256 }, 'audio/test.ogg'), { code: 'contract.assets' });
  assert.throws(() => verifyAssetIntegrity(data, { bytes: data.length, sha256: '0'.repeat(64) }, 'audio/test.ogg'), { code: 'contract.assets' });
});

test('film.json 缺 style 或未登记风格时返回 contract.style（退出 4），不抛未处理 TypeError', t => {
  for (const style of [null, { id: 'no-such-style', version: 99 }]) {
    const dir = makeFixture(t, { style });
    const r = runBuild(dir);
    assert.equal(r.status, 4, `style=${JSON.stringify(style)} 应退出 4，实际 ${r.status}：\n${r.stderr}\n${r.stdout}`);
    const env = JSON.parse(r.stdout);
    assert.equal(env.error.code, 'contract.style');
    assert.equal(fs.existsSync(path.join(dir, 'out/standalone.tmp')), false);
  }
});

test('打包后置检查失败时清理 out/standalone.tmp，不留临时目录', t => {
  const dir = makeFixture(t, {
    html: '<!doctype html><html lang="zh-CN"><head><title>no-charset</title></head><body><script type="module" src="./main.js"></script></body></html>\n',
  });
  const r = runBuild(dir);
  assert.equal(r.status, 4, `缺 UTF-8 声明应退出 4，实际 ${r.status}：\n${r.stderr}\n${r.stdout}`);
  const env = JSON.parse(r.stdout);
  assert.equal(env.error.code, 'contract.encoding');
  assert.equal(fs.existsSync(path.join(dir, 'out/standalone.tmp')), false, '异常退出后不得残留 out/standalone.tmp');
});

test('打包成功时 --json 信封的 outputs 列出单文件 HTML 与体积报告及对应 sha256', t => {
  const dir = makeFixture(t);
  const r = runBuild(dir);
  assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`);
  const env = JSON.parse(r.stdout);
  assert.equal(env.ok, true);
  assert.equal(env.outputs.length, 2, `outputs 应包含 HTML 与体积报告，实际：${JSON.stringify(env.outputs)}`);
  const htmlOut = env.outputs.find(o => o.path.endsWith('/out/standalone/index.html'));
  const sizeOut = env.outputs.find(o => o.path.endsWith('/out/standalone-size.json'));
  assert.ok(htmlOut, `outputs 缺少 index.html：${JSON.stringify(env.outputs)}`);
  assert.ok(sizeOut, `outputs 缺少 standalone-size.json：${JSON.stringify(env.outputs)}`);
  assert.equal(htmlOut.sha256, env.data.sha256);
  const actualSizeSha = createHash('sha256').update(fs.readFileSync(path.join(dir, 'out/standalone-size.json'))).digest('hex');
  assert.equal(sizeOut.sha256, actualSizeSha);
  assert.equal(fs.existsSync(path.join(dir, 'out/standalone.tmp')), false);
});
