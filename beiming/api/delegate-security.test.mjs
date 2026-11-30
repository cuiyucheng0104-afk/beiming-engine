// 委托路径规范化、角色白名单隔离、令牌选择与委托建片作业归属回归测试。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { callApi, issueAccountToken, runDelegateOrchestrator, startServer } from './index.mjs';

const toolCall = (id, method, path, body, usage = { prompt_tokens: 100, completion_tokens: 20 }) => ({
  id: `cmpl-${id}`,
  model: 'test',
  choices: [{
    index: 0,
    message: {
      role: 'assistant',
      content: null,
      tool_calls: [{
        id: `tc-${id}`,
        type: 'function',
        function: {
          name: 'http_request',
          arguments: JSON.stringify(body === undefined ? { method, path } : { method, path, body }),
        },
      }],
    },
  }],
  usage,
});

const finishCall = (text = 'done', usage = { prompt_tokens: 80, completion_tokens: 10 }) => ({
  id: 'cmpl-done',
  model: 'test',
  choices: [{ index: 0, message: { role: 'assistant', content: text } }],
  usage,
});

const delegateOpts = (extra = {}) => ({
  baseUrl: 'http://localhost',
  filmId: 'f_001',
  accountToken: 'bma_account_secret_token_000000000000000000000000000000',
  workspaceToken: 'bmw_workspace_token_0000000000000000000000000000000000',
  brief: '路径规范化与角色隔离回归测试',
  endpoint: 'http://localhost/model',
  apiKey: 'mock-key',
  directorModel: 'dir-model',
  workerModel: 'wrk-model',
  ...extra,
});

test('委托镜头工用百分号编码或非规范路径绕过改别的镜头或越权动词一律拒绝，且不触达后端', async (t) => {
  const root = '/v1/films/f_001';
  const crossShotPatch = {
    format: 'patch/0.1',
    rev: 1,
    ops: [{ op: 'set', path: 'shots/s02/cards/t/params/text', value: 'HIJACKED' }],
  };
  const ownShotPatch = {
    format: 'patch/0.1',
    rev: 1,
    ops: [{ op: 'set', path: 'shots/s01/cards/t/params/text', value: 'LEGIT' }],
  };
  const bypassAttempts = [
    ['PUT', '/v1/films/%66_001/film', crossShotPatch],
    ['PUT', '/v1/films/f_001/%66ilm', crossShotPatch],
    ['PUT', '/v1/films/f_001//film', ownShotPatch],
    ['PUT', '/v1/films//f_001/film', ownShotPatch],
    ['PUT', '/v1/films/f_001/../f_001/film', ownShotPatch],
    ['PUT', '/v1/films/f_001/./film', ownShotPatch],
    ['PUT', '/v1/films/%2566_001/film', crossShotPatch],
    ['POST', '/v1/films/%66_001/deliver', { tier: 'final' }],
    ['GET', '/v1/films/%66_001/film', undefined],
  ];

  const leakedRequests = [];
  const leakedAuthHeaders = [];
  let ownPatchCalls = 0;
  const workerReplies = [];

  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const u = new URL(url);
    const path = u.pathname;
    const method = init.method ?? 'GET';
    const auth = init.headers?.authorization ?? '';

    if (path === '/model/chat/completions') {
      const { messages } = JSON.parse(init.body);
      const sys = messages[0].content;
      if (sys.includes('[ROLE:shot-worker:s01]')) {
        const tm = messages.filter((m) => m.role === 'tool');
        if (tm.length < bypassAttempts.length) {
          if (tm.length > 0) workerReplies.push(JSON.parse(tm.at(-1).content));
          return Response.json(toolCall(tm.length + 1, ...bypassAttempts[tm.length]));
        }
        if (tm.length === bypassAttempts.length) {
          workerReplies.push(JSON.parse(tm.at(-1).content));
          return Response.json(toolCall(100, 'PUT', `${root}/film`, ownShotPatch));
        }
        if (tm.length === bypassAttempts.length + 1) {
          return Response.json(toolCall(101, 'POST', `${root}/render`, {}));
        }
        if (tm.length === bypassAttempts.length + 2) {
          return Response.json(toolCall(102, 'POST', `${root}/verify`, {}));
        }
        return Response.json(finishCall('s01 ok'));
      }
      if (sys.includes('[ROLE:shot-worker:s02]')) {
        const tm = messages.filter((m) => m.role === 'tool');
        if (tm.length === 0) return Response.json(toolCall(201, 'POST', `${root}/render`, {}));
        if (tm.length === 1) return Response.json(toolCall(202, 'POST', `${root}/verify`, {}));
        return Response.json(finishCall('s02 ok'));
      }
      return Response.json(finishCall('ok'));
    }

    if (path === `${root}/ledger`) return Response.json({ ok: true, data: { items: [] } });
    if (path === `${root}/film` && method === 'GET') {
      return Response.json({
        ok: true,
        data: {
          rev: ownPatchCalls ? 2 : 1,
          film: { shots: [{ id: 's01', in: 0, out: 3 }, { id: 's02', in: 3, out: 6 }] },
        },
      });
    }
    if (path === `${root}/film` && method === 'PUT') {
      ownPatchCalls++;
      assert.equal(auth, `Bearer ${delegateOpts().workspaceToken}`, '正常片子写操作必须使用工作区令牌');
      return Response.json({ ok: true, data: { rev: 2 } });
    }
    if (path === `${root}/render` && method === 'POST') return Response.json({ ok: true, data: { status: 'succeeded', rev: 2 } });
    if (path === `${root}/verify` && method === 'POST') return Response.json({ ok: true, data: { status: 'succeeded', rev: 2 } });
    if (path === `${root}/deliver` && method === 'POST') {
      return Response.json({
        ok: true,
        data: { status: 'succeeded', rev: 2 },
        outputs: Array.from({ length: 6 }, (_, i) => ({ kind: 'file', url: `${root}/artifacts/${i}` })),
      });
    }

    leakedRequests.push(`${method} ${path}`);
    leakedAuthHeaders.push(auth);
    return Response.json({ ok: false, error: { code: 'unexpected' } }, { status: 403 });
  });

  const res = await runDelegateOrchestrator(delegateOpts({ maxSteps: 20 }));
  assert.equal(res.status, 'succeeded');
  assert.deepEqual(leakedRequests, [], `非规范/编码绕过路径绝不得触达后端，实际泄漏：${leakedRequests.join(', ')}`);
  assert.deepEqual(leakedAuthHeaders, [], '绕过路径绝不得携带任何令牌发往后端');
  assert.equal(workerReplies.length, bypassAttempts.length);
  for (let i = 0; i < bypassAttempts.length; i++) {
    assert.ok(workerReplies[i].refused, `绕过尝试 #${i + 1} (${bypassAttempts[i][0]} ${bypassAttempts[i][1]}) 必须被拒绝`);
  }
  assert.equal(ownPatchCalls, 1, '合法本镜头补丁应正常放行');
});

test('callApi 拒绝含百分号编码、点段与重复斜杠的路径，绝不会回落到账户级令牌；正常路径行为不变', async (t) => {
  const accountToken = 'bma_account_secret_token_111111111111111111111111111111';
  const workspaceToken = 'bmw_workspace_token_2222222222222222222222222222222222';
  const seen = [];

  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const u = new URL(url);
    seen.push({ method: init.method ?? 'GET', path: u.pathname + u.search, auth: init.headers?.authorization ?? '' });
    return Response.json({ ok: true, data: {} });
  });

  const client = {
    baseUrl: 'http://localhost',
    account: accountToken,
    workspaces: { f_001: workspaceToken },
    jobs: { 'j-1': 'f_001' },
  };

  const badPaths = [
    ['PUT', '/v1/films/%66_001/film', { format: 'patch/0.1', rev: 1, ops: [] }],
    ['GET', '/v1/films/%66_001/film', undefined],
    ['PUT', '/v1/films/f_001/%66ilm', { format: 'patch/0.1', rev: 1, ops: [] }],
    ['GET', '/v1/films/f_001//film', undefined],
    ['GET', '/v1/films//f_001/film', undefined],
    ['GET', '/v1/films/f_001/../f_001/film', undefined],
    ['GET', '/v1/films/f_001/./film', undefined],
    ['GET', '/v1/films/f_001/%2e%2e/f_999/film', undefined],
    ['GET', '/v1/films/f_001/%ZZ/film', undefined],
    ['GET', '/v1/jobs/%6a-1', undefined],
  ];

  for (const [method, path, body] of badPaths) {
    const res = await callApi(client, body === undefined ? { method, path } : { method, path, body });
    assert.equal(res.call.ok, false, `非法路径 ${method} ${path} 必须被拒`);
    assert.equal(res.call.status, 0, `非法路径 ${method} ${path} 不得发出网络请求`);
    assert.ok(res.call.refused, `非法路径 ${method} ${path} 必须说明拒绝原因`);
    assert.ok(JSON.parse(res.text).refused);
  }
  assert.deepEqual(seen, [], '任何编码/非规范路径都不得触发 fetch 或泄露账户令牌');

  // 正常路径行为不变：片子与作业路由带工作区令牌，账户路由带账户令牌，查询串允许百分号编码
  await callApi(client, { method: 'GET', path: '/v1/guide' });
  await callApi(client, { method: 'POST', path: '/v1/cards/search', body: { q: 'title' } });
  await callApi(client, { method: 'GET', path: '/v1/films/f_001/film' });
  await callApi(client, { method: 'PUT', path: '/v1/films/f_001/film?applyFixes=machine', body: { rev: 1 } });
  await callApi(client, { method: 'GET', path: '/v1/films/f_001/explain?path=shots%2Fs01%2Fin' });
  await callApi(client, { method: 'GET', path: '/v1/jobs/j-1?wait=0' });

  assert.deepEqual(seen, [
    { method: 'GET', path: '/v1/guide', auth: `Bearer ${accountToken}` },
    { method: 'POST', path: '/v1/cards/search', auth: `Bearer ${accountToken}` },
    { method: 'GET', path: '/v1/films/f_001/film', auth: `Bearer ${workspaceToken}` },
    { method: 'PUT', path: '/v1/films/f_001/film?applyFixes=machine', auth: `Bearer ${workspaceToken}` },
    { method: 'GET', path: '/v1/films/f_001/explain?path=shots%2Fs01%2Fin', auth: `Bearer ${workspaceToken}` },
    { method: 'GET', path: '/v1/jobs/j-1?wait=0', auth: `Bearer ${workspaceToken}` },
  ]);
});

test('导演、镜头工、收尾三角色各自允许与不允许的动词权限边界均严格生效', async (t) => {
  const root = '/v1/films/f_001';
  const backendWrites = [];
  const roleReplies = { director: [], worker: [], finalizer: [] };

  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const u = new URL(url);
    const path = u.pathname;
    const method = init.method ?? 'GET';
    const auth = init.headers?.authorization ?? '';

    if (path === '/model/chat/completions') {
      const { messages } = JSON.parse(init.body);
      const sys = messages[0].content;
      const tm = messages.filter((m) => m.role === 'tool');

      if (sys.includes('[ROLE:director]')) {
        // 允许 PUT film，不允许 POST render（正常路径与编码路径都拒绝）
        if (tm.length === 0) {
          return Response.json(toolCall(1, 'PUT', `${root}/film`, {
            format: 'patch/0.1',
            rev: 1,
            ops: [{ op: 'set', path: 'title', value: 'ROLE CHECK' }],
          }));
        }
        if (tm.length === 1) {
          roleReplies.director.push(JSON.parse(tm[0].content));
          return Response.json(toolCall(2, 'POST', `${root}/render`, {}));
        }
        if (tm.length === 2) {
          roleReplies.director.push(JSON.parse(tm[1].content));
          return Response.json(toolCall(3, 'POST', '/v1/films/%66_001/render', {}));
        }
        roleReplies.director.push(JSON.parse(tm[2].content));
        return Response.json(finishCall('director done'));
      }

      if (sys.includes('[ROLE:shot-worker:s01]')) {
        // 允许 POST observe/query + render + verify，不允许 POST deliver
        if (tm.length === 0) return Response.json(toolCall(10, 'POST', `${root}/observe/query`, { type: 'entities', frame: 0 }));
        if (tm.length === 1) {
          roleReplies.worker.push(JSON.parse(tm[0].content));
          return Response.json(toolCall(11, 'POST', `${root}/deliver`, { tier: 'final' }));
        }
        if (tm.length === 2) {
          roleReplies.worker.push(JSON.parse(tm[1].content));
          return Response.json(toolCall(12, 'POST', `${root}/render`, {}));
        }
        if (tm.length === 3) {
          roleReplies.worker.push(JSON.parse(tm[2].content));
          return Response.json(toolCall(13, 'POST', `${root}/verify`, {}));
        }
        roleReplies.worker.push(JSON.parse(tm[3].content));
        return Response.json(finishCall('worker done'));
      }

      if (sys.includes('[ROLE:finalizer]')) {
        // 不允许 PUT film（正常路径与编码路径都拒绝），允许 POST deliver
        if (tm.length === 0) {
          return Response.json(toolCall(20, 'PUT', `${root}/film`, {
            format: 'patch/0.1',
            rev: 2,
            ops: [{ op: 'set', path: 'title', value: 'NOPE' }],
          }));
        }
        if (tm.length === 1) {
          roleReplies.finalizer.push(JSON.parse(tm[0].content));
          return Response.json(toolCall(21, 'PUT', '/v1/films/%66_001/film', {
            format: 'patch/0.1',
            rev: 2,
            ops: [{ op: 'set', path: 'title', value: 'NOPE' }],
          }));
        }
        if (tm.length === 2) {
          roleReplies.finalizer.push(JSON.parse(tm[1].content));
          return Response.json(toolCall(22, 'POST', `${root}/deliver`, { tier: 'final' }));
        }
        roleReplies.finalizer.push(JSON.parse(tm[2].content));
        return Response.json(finishCall('finalizer done'));
      }

      return Response.json(finishCall('done'));
    }

    if (path === `${root}/ledger`) return Response.json({ ok: true, data: { items: [] } });
    if (path === `${root}/film` && method === 'GET') {
      return Response.json({ ok: true, data: { rev: 2, film: { shots: [{ id: 's01', in: 0, out: 3 }] } } });
    }
    if (method !== 'GET') {
      assert.equal(auth, `Bearer ${delegateOpts().workspaceToken}`, `片子写操作 ${method} ${path} 必须携带工作区令牌`);
      backendWrites.push(`${method} ${path}`);
    }
    if (path === `${root}/film` && method === 'PUT') return Response.json({ ok: true, data: { rev: 2 } });
    if (path === `${root}/observe/query` && method === 'POST') return Response.json({ ok: true, data: { entities: [] } });
    if (path === `${root}/render` && method === 'POST') return Response.json({ ok: true, data: { status: 'succeeded', rev: 2 } });
    if (path === `${root}/verify` && method === 'POST') return Response.json({ ok: true, data: { status: 'succeeded', rev: 2 } });
    if (path === `${root}/deliver` && method === 'POST') {
      return Response.json({
        ok: true,
        data: { status: 'succeeded', rev: 2 },
        outputs: Array.from({ length: 6 }, (_, i) => ({ kind: 'file', url: `${root}/artifacts/${i}` })),
      });
    }
    return Response.json({ ok: false }, { status: 403 });
  });

  const res = await runDelegateOrchestrator(delegateOpts());
  assert.equal(res.status, 'succeeded');

  // 导演：允许 PUT film，拒绝 POST render 与编码路径
  assert.equal(roleReplies.director[0].status, 200);
  assert.equal(roleReplies.director[0].body?.ok, true);
  assert.match(roleReplies.director[1].refused ?? '', /不属于当前角色/);
  assert.ok(roleReplies.director[2].refused, '导演编码路径绕过 render 必须拒绝');

  // 镜头工：允许 observe/query、render、verify，拒绝 deliver
  assert.equal(roleReplies.worker[0].status, 200);
  assert.equal(roleReplies.worker[0].body?.ok, true);
  assert.match(roleReplies.worker[1].refused ?? '', /不属于当前角色/);
  assert.equal(roleReplies.worker[2].body?.data?.status, 'succeeded');
  assert.equal(roleReplies.worker[3].body?.data?.status, 'succeeded');

  // 收尾：拒绝 PUT film（含编码路径），允许 POST deliver
  assert.match(roleReplies.finalizer[0].refused ?? '', /不属于当前角色/);
  assert.ok(roleReplies.finalizer[1].refused, '收尾编码路径绕过 PUT film 必须拒绝');

  // 后端实际收到的写请求严格等于各角色允许的动词集合
  assert.deepEqual(backendWrites, [
    `PUT ${root}/film`,
    `POST ${root}/observe/query`,
    `POST ${root}/render`,
    `POST ${root}/verify`,
    `POST ${root}/deliver`,
  ]);
});

test('callApi 委托建片（POST /v1/films mode=delegate）记录返回作业的片子归属，后续查询与取消作业不再 403', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bm-delegate-job-owner-'));
  let releaseModel;
  const modelGate = new Promise((resolve) => { releaseModel = resolve; });
  const mockModel = createServer((req, res) => {
    req.resume();
    modelGate.then(() => {
      if (res.destroyed) return;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(finishCall('ok')));
    });
  });
  await new Promise((resolve) => mockModel.listen(0, '127.0.0.1', resolve));

  const accountToken = issueAccountToken(dir);
  const api = await startServer({
    dataDir: dir,
    port: 0,
    reviewer: null,
    delegate: {
      endpoint: `http://127.0.0.1:${mockModel.address().port}/v1`,
      apiKey: 'mock-key',
      directorModel: 'dir-model',
      workerModel: 'wrk-model',
    },
  });

  try {
    const client = { baseUrl: api.url, account: accountToken, workspaces: {}, jobs: {} };
    const created = await callApi(client, {
      method: 'POST',
      path: '/v1/films',
      body: {
        mode: 'delegate',
        brief: '一条 1 秒纯片名短片，测试委托建片后作业归属查询与取消',
        output: { size: [320, 180], fps: '10/1', frames: 6 },
      },
    });
    assert.equal(created.call.status, 200);
    assert.equal(created.call.ok, true);
    const createdEnv = JSON.parse(created.text).body;
    const filmId = createdEnv.data.film;
    const jobId = createdEnv.data.job;
    assert.ok(filmId, '必须返回片子编号');
    assert.ok(jobId, '委托建片必须返回作业编号');
    assert.equal(createdEnv.data.token, '（工具已代存，后续调用自动带上）', '返回给模型的工作区令牌已脱敏');
    assert.ok(client.workspaces[filmId], '工具已保存工作区令牌');

    // 紧接着经 callApi 查询该作业：必须自动带工作区令牌返回 200（不得 403）
    const polled = await callApi(client, { method: 'GET', path: `/v1/jobs/${jobId}?wait=0` });
    assert.equal(polled.call.status, 200, `查询委托作业不得报 403，实际状态 ${polled.call.status}: ${polled.text}`);
    assert.equal(polled.call.ok, true);
    const polledEnv = JSON.parse(polled.text).body;
    assert.equal(polledEnv.data.job, jobId);
    assert.equal(client.jobs[jobId], filmId, '工具必须把委托建片返回的作业归属记到对应片子');

    // 紧接着经 callApi 取消该作业：同样必须自动带工作区令牌返回 200
    const canceled = await callApi(client, { method: 'DELETE', path: `/v1/jobs/${jobId}` });
    assert.equal(canceled.call.status, 200, `取消委托作业不得报 403，实际状态 ${canceled.call.status}: ${canceled.text}`);
    assert.equal(canceled.call.ok, true);
    const canceledEnv = JSON.parse(canceled.text).body;
    assert.equal(canceledEnv.data.status, 'canceled');
  } finally {
    releaseModel();
    await api.close();
    await new Promise((resolve) => mockModel.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('规范化只对只读产物的文件名放行编码：片号、动词段带编码照拒，编码的斜杠与控制字符照拒', async () => {
  const { normalizeApiPath } = await import('./agents.mjs');
  const base = 'http://127.0.0.1:1';
  const ok = (p) => normalizeApiPath(p, base)?.pathname;
  assert.equal(ok('/v1/films/f_001/artifacts/contact%232.png'), '/v1/films/f_001/artifacts/contact%232.png');
  assert.equal(ok('/v1/films/f_001/artifacts/s/rev%201/contact.png'), '/v1/films/f_001/artifacts/s/rev%201/contact.png');
  for (const bad of [
    '/v1/films/%66_001/artifacts/a.png',            // 片号带编码
    '/v1/films/f_001/%61rtifacts/a.png',            // 动词段带编码
    '/v1/films/f_001/artifacts/a%2Fb.png',          // 编码的斜杠
    '/v1/films/f_001/artifacts/%2e%2e/film',        // 编码的点段
    '/v1/films/f_001/artifacts/a%00.png',           // 控制字符
    '/v1/films/f_001/artifacts/a%5Cb.png',          // 编码的反斜杠
    '/v1/films/f_001/film%20',                      // 非产物路径带编码
  ]) assert.equal(normalizeApiPath(bad, base), null, bad);
});
