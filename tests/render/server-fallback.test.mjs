// 本地静态服务器目录回退（index.html）真实路径与允许范围校验测试：
//   1. 目录内 index.html 为指向允许根之外的符号链接时，GET/HEAD 目录回退一律返回 403 且不泄露外部文件内容；
//   2. 正常目录回退保持原有行为逐字节不变；指向允许根或 allowRoot 内的符号链接正常返回 200；
//   3. 缺少 index.html 或悬空符号链接返回 404；
//   4. index.html 符号链接指向允许范围内无后缀 HTML 文件时，仍按 index.html 返回 text/html。
//   node --test tests/render/server-fallback.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../../engine/render/lib/server.mjs';

function request(port, reqPath, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, raw, text: raw.toString('utf8') });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

test('目录回退：子目录 index.html 符号链接指向根目录之外时返回 403', async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-srv-fb-escape-')));
  const root = path.join(base, 'root');
  const outside = path.join(base, 'outside');
  const secretHtml = '<!doctype html><html><body>OUTSIDE_SECRET_CONTENT</body></html>\n';
  try {
    fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    const secretFile = path.join(outside, 'secret.html');
    fs.writeFileSync(secretFile, secretHtml, 'utf8');
    fs.symlinkSync(secretFile, path.join(root, 'sub', 'index.html'));
    fs.symlinkSync(secretFile, path.join(root, 'index.html'));

    const srv = createServer({ root });
    const { port } = await srv.listen(0);
    try {
      const getSlash = await request(port, '/sub/');
      assert.equal(getSlash.status, 403);
      assert.equal(getSlash.text.includes('OUTSIDE_SECRET_CONTENT'), false);

      const getNoSlash = await request(port, '/sub');
      assert.equal(getNoSlash.status, 403);
      assert.equal(getNoSlash.text.includes('OUTSIDE_SECRET_CONTENT'), false);

      const headSlash = await request(port, '/sub/', { method: 'HEAD' });
      assert.equal(headSlash.status, 403);

      const getRoot = await request(port, '/');
      assert.equal(getRoot.status, 403);
      assert.equal(getRoot.text.includes('OUTSIDE_SECRET_CONTENT'), false);
    } finally {
      await srv.close();
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('目录回退：正常目录与允许范围内的符号链接逐字节返回 200，缺失或悬空链接返回 404', async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-srv-fb-ok-')));
  const root = path.join(base, 'root');
  const allowedExtra = path.join(base, 'extra');
  const normalHtml = '<!doctype html>\n<html><body><h1>Normal</h1></body></html>\n';
  const sharedHtml = '<!doctype html>\n<html><body><p>Shared</p></body></html>\n';
  const extraHtml = '<!doctype html>\n<html><body><p>AllowedExtra</p></body></html>\n';
  try {
    fs.mkdirSync(path.join(root, 'ok'), { recursive: true });
    fs.mkdirSync(path.join(root, 'shared'), { recursive: true });
    fs.mkdirSync(path.join(root, 'inroot'), { recursive: true });
    fs.mkdirSync(path.join(root, 'extallow'), { recursive: true });
    fs.mkdirSync(path.join(root, 'empty'), { recursive: true });
    fs.mkdirSync(path.join(root, 'broken'), { recursive: true });
    fs.mkdirSync(allowedExtra, { recursive: true });

    fs.writeFileSync(path.join(root, 'ok', 'index.html'), normalHtml, 'utf8');
    const sharedFile = path.join(root, 'shared', 'page.html');
    fs.writeFileSync(sharedFile, sharedHtml, 'utf8');
    fs.symlinkSync(sharedFile, path.join(root, 'inroot', 'index.html'));

    const extraFile = path.join(allowedExtra, 'page.html');
    fs.writeFileSync(extraFile, extraHtml, 'utf8');
    fs.symlinkSync(extraFile, path.join(root, 'extallow', 'index.html'));

    fs.symlinkSync(path.join(base, 'does-not-exist.html'), path.join(root, 'broken', 'index.html'));

    const srv = createServer({ root });
    srv.allowRoot(allowedExtra);
    const { port } = await srv.listen(0);
    try {
      const okSlash = await request(port, '/ok/');
      assert.equal(okSlash.status, 200);
      assert.equal(okSlash.headers['content-type'], 'text/html; charset=utf-8');
      assert.deepEqual(okSlash.raw, Buffer.from(normalHtml, 'utf8'));

      const okNoSlash = await request(port, '/ok');
      assert.equal(okNoSlash.status, 200);
      assert.deepEqual(okNoSlash.raw, Buffer.from(normalHtml, 'utf8'));

      const inRootRes = await request(port, '/inroot/');
      assert.equal(inRootRes.status, 200);
      assert.deepEqual(inRootRes.raw, Buffer.from(sharedHtml, 'utf8'));

      const extAllowRes = await request(port, '/extallow/');
      assert.equal(extAllowRes.status, 200);
      assert.deepEqual(extAllowRes.raw, Buffer.from(extraHtml, 'utf8'));

      const emptyRes = await request(port, '/empty/');
      assert.equal(emptyRes.status, 404);

      const brokenRes = await request(port, '/broken/');
      assert.equal(brokenRes.status, 404);
    } finally {
      await srv.close();
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('目录回退：index.html 符号链接指向允许范围内无后缀 HTML 文件时仍返回 text/html', async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-srv-fb-mime-')));
  const root = path.join(base, 'root');
  const allowedExtra = path.join(base, 'extra');
  const pageHtml = '<!doctype html>\n<html><body><script>window.__READY = true;</script></body></html>\n';
  const extraHtml = '<!doctype html>\n<html><body><p>ExtraNoExt</p></body></html>\n';
  try {
    fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
    fs.mkdirSync(path.join(root, 'extsub'), { recursive: true });
    fs.mkdirSync(path.join(root, 'targets'), { recursive: true });
    fs.mkdirSync(allowedExtra, { recursive: true });

    const noExtInRoot = path.join(root, 'targets', 'page_no_ext');
    fs.writeFileSync(noExtInRoot, pageHtml, 'utf8');
    fs.symlinkSync(noExtInRoot, path.join(root, 'sub', 'index.html'));

    const noExtInExtra = path.join(allowedExtra, 'entry_no_ext');
    fs.writeFileSync(noExtInExtra, extraHtml, 'utf8');
    fs.symlinkSync(noExtInExtra, path.join(root, 'extsub', 'index.html'));

    const srv = createServer({ root });
    srv.allowRoot(allowedExtra);
    const { port } = await srv.listen(0);
    try {
      const getSub = await request(port, '/sub/');
      assert.equal(getSub.status, 200);
      assert.equal(getSub.headers['content-type'], 'text/html; charset=utf-8');
      assert.deepEqual(getSub.raw, Buffer.from(pageHtml, 'utf8'));

      const headSub = await request(port, '/sub/', { method: 'HEAD' });
      assert.equal(headSub.status, 200);
      assert.equal(headSub.headers['content-type'], 'text/html; charset=utf-8');

      const getExtSub = await request(port, '/extsub/');
      assert.equal(getExtSub.status, 200);
      assert.equal(getExtSub.headers['content-type'], 'text/html; charset=utf-8');
      assert.deepEqual(getExtSub.raw, Buffer.from(extraHtml, 'utf8'));
    } finally {
      await srv.close();
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
