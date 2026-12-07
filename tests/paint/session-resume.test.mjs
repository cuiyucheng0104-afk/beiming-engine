import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CliError, sha256 } from '../../tools/lib/cli.mjs';
import { encodePng } from '../../tools/lib/png.mjs';
import {
  SESSION_SCHEMA, RUN_FILE, stableJson, sessionKey, openSession, setPlan, viewOrder,
  pendingViews, recordView, readView, writeOutput, finishSession, sessionDone,
} from '../../tools/paint/lib/session.mjs';

const inputs = {
  mesh: 'a'.repeat(64), backend: 'comfyui', workflow: 'b'.repeat(64), prompt: '青铜器', negative: '',
  seed: 3, views: 3, viewSize: 8, atlasSize: 8,
};
const mesh = { vertices: 3, triangles: 1 };
const createdAt = '2026-12-07T08:00:00.000Z';
const plan = {
  views: [0, 1, 2].map(id => ({
    id, position: new Float64Array([id, 0, 5]), dir: new Float64Array([0, 0, -1]),
    tanHalf: 0.5, aspect: 1, near: 0.05, far: 2000,
  })),
  waves: [[0], [2, 1]], chain: { parent: [-1, 0, 0] },
};
const png = id => encodePng({ width: 2, height: 2, data: new Uint8Array(16).fill(10 + id) });
const record = (s, id) => recordView(s, id, png(id), { requestId: 'req-' + id, backend: inputs.backend });

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-session-'));
  let held;
  t.after(() => {
    held?.release();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    open(options = {}) {
      held = openSession(dir, { inputs, mesh, createdAt, ...options });
      return held;
    },
  };
}

test('输入按嵌套键的码点顺序编码，只略过对象中的未定义值', () => {
  assert.equal(stableJson({ b: 1, a: [2, { d: null, c: 'x' }] }), '{"a":[2,{"c":"x","d":null}],"b":1}');
  assert.equal(stableJson({ a: undefined, b: 1 }), '{"b":1}');
  assert.equal(stableJson({ 2: true, 10: false, '𐀀': 1, '\ue000': 2 }), '{"10":false,"2":true,"\ue000":2,"𐀀":1}');
  const cyclic = {};
  cyclic.self = cyclic;
  for (const value of [NaN, Infinity, new Float32Array(1), new Map(), Object.create(null), [undefined], cyclic]) {
    assert.throws(() => stableJson(value), TypeError);
  }
});

test('会话标识取决于完整输入', () => {
  assert.equal(sessionKey(inputs), '551ef9efa03d2410');
  assert.notEqual(sessionKey({ ...inputs, seed: 4 }), sessionKey(inputs));
});

test('新会话的记录已落盘，同时打开同一目录报忙', t => {
  const f = fixture(t);
  assert.throws(() => f.open({ createdAt: '无日期' }), TypeError);
  const s = f.open();
  const expected = {
    schema: SESSION_SCHEMA, id: sessionKey(inputs), inputs, mesh, createdAt, plan: null, views: {}, partial: true, outputs: [],
  };
  assert.equal(fs.readFileSync(path.join(f.dir, RUN_FILE), 'utf8'), JSON.stringify(expected, null, 1) + '\n');
  assert.deepEqual(s.data, expected);
  assert.equal(sessionDone(s), false);
  assert.throws(() => f.open(), { code: 'busy.output-locked', exitCode: 5 });
});

test('固定计划只保留相机参数，按波次查找待画视角', t => {
  const s = fixture(t).open();
  const stored = setPlan(s, { ...plan, views: plan.views.map(view => ({ ...view, ignored: true })) });
  assert.deepEqual(stored, {
    views: plan.views.map(view => ({ ...view, position: [...view.position], dir: [...view.dir] })),
    waves: [[0], [2, 1]], parent: [-1, 0, 0],
  });
  assert.deepEqual(viewOrder(s), [0, 2, 1]);
  assert.deepEqual(pendingViews(s), [0, 2, 1]);
  assert.equal(setPlan(s, { ...plan, waves: [[1]] }), stored);
  record(s, 0);
  record(s, 2);
  assert.deepEqual(pendingViews(s), [1]);
  assert.equal(readView(s, 2).data[0], 12);
  assert.deepEqual(s.data.views[2], { file: 'views/2.png', sha256: sha256(png(2)), requestId: 'req-2', backend: 'comfyui' });
});

test('续跑保留计划、时间和模型信息，只丢掉截断或缺失的图', t => {
  const f = fixture(t);
  let s = f.open();
  const stored = setPlan(s, plan);
  record(s, 0);
  record(s, 2);
  finishSession(s, [writeOutput(s, 'atlas.png', png(0))]);
  s.release();
  const views = path.join(f.dir, 'views');
  fs.truncateSync(path.join(views, '2.png'), 20);
  fs.writeFileSync(path.join(views, '.2.png.tmp-left'), '保留');
  s = f.open({ createdAt: '2030-01-01T00:00:00.000Z', mesh: { vertices: 99 } });
  assert.deepEqual(s.warnings, [{ code: 'paint.view-dropped', message: '视角 2 的图缺失或校验不符，会重画', hint: null }]);
  assert.deepEqual(pendingViews(s), [2, 1]);
  assert.equal(s.data.createdAt, createdAt);
  assert.deepEqual(s.data.mesh, mesh);
  assert.deepEqual(setPlan(s, null), stored);
  assert.equal(s.data.partial, true);
  assert.equal(sessionDone(s), false);
  assert.equal(fs.readFileSync(path.join(views, '.2.png.tmp-left'), 'utf8'), '保留');
  s.release();
  fs.unlinkSync(path.join(views, '0.png'));
  s = f.open();
  assert.deepEqual(s.warnings, [{ code: 'paint.view-dropped', message: '视角 0 的图缺失或校验不符，会重画', hint: null }]);
  assert.deepEqual(pendingViews(s), [0, 2, 1]);
});

test('输入不匹配会释放锁，原输入仍可续跑', t => {
  const f = fixture(t);
  f.open().release();
  assert.throws(() => f.open({ inputs: { ...inputs, seed: 4 } }), {
    code: 'usage.paint-session-mismatch', exitCode: 2, message: '这个输出目录里是另一次绘制（输入不同）', hint: '换一个 --out，或删掉旧目录',
  });
  assert.equal(f.open().data.id, sessionKey(inputs));
});

test('记录损坏或格式不匹配时报错，两种情况都释放锁', t => {
  const f = fixture(t);
  const file = path.join(f.dir, RUN_FILE);
  const s = f.open();
  s.release();
  for (const [body, message] of [['{', /^会话记录读不出来：/], ['{"schema":"other"}', /^会话记录的 schema 不是 beiming-paint-session\/v1$/]]) {
    fs.writeFileSync(file, body);
    assert.throws(() => f.open(), { code: 'contract.paint-session', exitCode: 4, hint: '删掉这个输出目录重跑', message });
    fs.writeFileSync(file, JSON.stringify(s.data));
    f.open().release();
  }
});

test('运行中只改一个字节，读图时即报告视角已变', t => {
  const s = fixture(t).open();
  record(s, 1);
  const file = path.join(s.dir, 'views', '1.png');
  const bytes = fs.readFileSync(file);
  bytes[0] ^= 1;
  fs.writeFileSync(file, bytes);
  assert.throws(() => readView(s, 1), {
    code: 'contract.paint-session', exitCode: 4, message: '视角 1 的图在本次运行中被改动', hint: '重跑同一命令',
  });
});

test('完成以所有产物的实际字节为准，续跑核对摘要', t => {
  const f = fixture(t);
  const s = f.open();
  const image = png(0);
  const atlas = writeOutput(s, 'atlas.png', image);
  assert.deepEqual(atlas, { path: 'atlas.png', sha256: sha256(image) });
  finishSession(s, []);
  assert.equal(sessionDone(s), false);
  finishSession(s, [atlas, writeOutput(s, 'note.json', '{}')]);
  assert.equal(sessionDone(s), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.dir, RUN_FILE), 'utf8')).partial, false);
  s.release();
  image[0] ^= 1;
  fs.writeFileSync(path.join(s.dir, 'atlas.png'), image);
  const resumed = f.open();
  assert.equal(sessionDone(resumed), false);
  fs.unlinkSync(path.join(s.dir, 'atlas.png'));
  assert.equal(sessionDone(resumed), false);
});

test('改名失败不残留临时文件，保留已有图', t => {
  const s = fixture(t).open();
  const dir = path.join(s.dir, 'views');
  record(s, 0);
  fs.mkdirSync(path.join(dir, 'x.png'));
  assert.throws(() => writeOutput(s, 'views/x.png', 'x'), CliError);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['0.png', 'x.png']);
});

test('记录写失败时图已完整写入，但内存中的视角仍待画', t => {
  const s = fixture(t).open();
  setPlan(s, plan);
  const file = path.join(s.dir, RUN_FILE);
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  assert.throws(() => record(s, 0), CliError);
  assert.deepEqual(fs.readFileSync(path.join(s.dir, 'views', '0.png')), png(0));
  assert.deepEqual(pendingViews(s), [0, 2, 1]);
});
