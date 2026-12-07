// 绘制会话以输入摘要标识，逐张保存视角图，最后更新会话记录。
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../../../engine/production/io.js';
import { acquireLock } from '../../../engine/render/lib/lock.mjs';
import { CliError, sha256 } from '../../lib/cli.mjs';
import { decodePng } from '../../lib/png.mjs';

export const SESSION_SCHEMA = 'beiming-paint-session/v1';
export const RUN_FILE = 'paint-run.json';

function compareKeys(a, b) {
  // 同一非基本平面码点占两个 UTF-16 码元，不能用默认的码元排序。
  for (let i = 0; i < Math.min(a.length, b.length);) {
    const x = a.codePointAt(i), y = b.codePointAt(i);
    if (x !== y) return x - y;
    i += x > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

export function stableJson(v) {
  const ancestors = new Set();
  function encode(value) {
    if (value === null || typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value)) {
      return JSON.stringify(value);
    }
    const array = Array.isArray(value);
    if (!array && (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)) {
      throw new TypeError('会话输入只接受普通 JSON 值与有限数');
    }
    if (ancestors.has(value)) throw new TypeError('会话输入含循环引用');
    ancestors.add(value);
    let json;
    if (array) {
      json = '[' + Array.from(value, encode).join(',') + ']';
    } else {
      const fields = [];
      for (const key of Object.keys(value).sort(compareKeys)) {
        const item = value[key];
        if (item !== undefined) fields.push(JSON.stringify(key) + ':' + encode(item));
      }
      json = '{' + fields.join(',') + '}';
    }
    ancestors.delete(value);
    return json;
  }
  return encode(v);
}

export const sessionKey = inputs => sha256(stableJson(inputs)).slice(0, 16);

function recordError(message) {
  return new CliError('contract.paint-session', message, { hint: '删掉这个输出目录重跑' });
}

function outputPath(dir, rel) {
  if (typeof rel !== 'string' || !rel || path.win32.parse(rel).root || rel.includes('\\') || rel.split('/').includes('..')) {
    throw new CliError('contract.paint-session', '产物路径必须相对输出目录', { hint: '用正斜杠分隔目录' });
  }
  return path.join(dir, rel);
}

function viewFile(id) {
  if (!Number.isSafeInteger(Number(id)) || !/^(0|[1-9]\d*)$/.test(id)) throw recordError('会话中的视角号必须是非负整数');
  return `views/${id}.png`;
}

function writeFile(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    atomicWrite(file, data);
  } catch (error) {
    throw new CliError('failure.paint-write', `写入 ${path.basename(file)} 失败：${error.message}`, { hint: '检查输出目录和可用空间' });
  }
}

function save(s, changes) {
  writeFile(path.join(s.dir, RUN_FILE), JSON.stringify({ ...s.data, ...changes }, null, 1) + '\n');
  Object.assign(s.data, changes);
}

function matches(dir, rel, digest) {
  try { return sha256(fs.readFileSync(outputPath(dir, rel))) === digest; } catch { return false; }
}

function loadRecord(file, inputs, mesh, createdAt) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { schema: SESSION_SCHEMA, id: sessionKey(inputs), inputs, mesh, createdAt, plan: null, views: {}, partial: true, outputs: [] };
    }
    throw recordError(`会话记录读不出来：${error.message}`);
  }
  if (data?.schema !== SESSION_SCHEMA) throw recordError(`会话记录的 schema 不是 ${SESSION_SCHEMA}`);
  if (data.inputs === undefined || !data.views || typeof data.views !== 'object' || Array.isArray(data.views)) {
    throw recordError('会话记录读不出来：缺少输入或视角表');
  }
  if (stableJson(data.inputs) !== stableJson(inputs)) {
    throw new CliError('usage.paint-session-mismatch', '这个输出目录里是另一次绘制（输入不同）', { hint: '换一个 --out，或删掉旧目录' });
  }
  return data;
}

export function openSession(dir, { inputs, mesh, createdAt }) {
  if (typeof createdAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(createdAt)) throw new TypeError('createdAt 必须是日期时间字符串');
  try {
    fs.mkdirSync(path.join(dir, 'views'), { recursive: true });
  } catch (error) {
    throw new CliError('failure.paint-write', `建立视角目录失败：${error.message}`, { hint: '检查输出目录权限' });
  }
  const file = path.join(dir, RUN_FILE);
  const release = acquireLock(file);
  try {
    const data = loadRecord(file, inputs, mesh, createdAt);
    const warnings = [];
    for (const id of Object.keys(data.views).sort((a, b) => Number(a) - Number(b))) {
      if (matches(dir, viewFile(id), data.views[id]?.sha256)) continue;
      delete data.views[id];
      data.partial = true;
      warnings.push({ code: 'paint.view-dropped', message: `视角 ${id} 的图缺失或校验不符，会重画`, hint: null });
    }
    const session = { dir, data, warnings, release };
    save(session, {});
    return session;
  } catch (error) {
    release();
    throw error;
  }
}

export function setPlan(s, plan) {
  if (s.data.plan !== null) return s.data.plan;
  const stored = {
    views: plan.views.map(({ id, position, dir, tanHalf, aspect, near, far }) => ({
      id, position: Array.from(position), dir: Array.from(dir), tanHalf, aspect, near, far,
    })),
    waves: Array.from(plan.waves, wave => Array.from(wave)),
    parent: Array.from(plan.chain.parent),
  };
  save(s, { plan: stored });
  return stored;
}

export const viewOrder = s => s.data.plan.waves.flat();
export const pendingViews = s => viewOrder(s).filter(id => !Object.hasOwn(s.data.views, id));

export function recordView(s, id, png, { requestId, backend }) {
  const file = viewFile(id);
  const output = writeOutput(s, file, png);
  const view = { file, sha256: output.sha256, requestId, backend };
  save(s, { views: { ...s.data.views, [id]: view }, partial: true });
}

export function readView(s, id) {
  const file = viewFile(id);
  let png;
  try { png = fs.readFileSync(path.join(s.dir, file)); } catch { /* 缺失与摘要不符都需要续跑。 */ }
  if (!png || sha256(png) !== s.data.views[id]?.sha256) {
    throw new CliError('contract.paint-session', `视角 ${id} 的图在本次运行中被改动`, { hint: '重跑同一命令' });
  }
  try { return decodePng(png); } catch (error) {
    throw new CliError('contract.paint-session', `视角 ${id} 的图无法解码：${error.message}`, { hint: '检查视角图的 PNG 格式' });
  }
}

export function writeOutput(s, rel, data) {
  writeFile(outputPath(s.dir, rel), data);
  return { path: rel, sha256: sha256(data) };
}

export function finishSession(s, outputs) {
  save(s, { outputs, partial: false });
}

export function sessionDone(s) {
  const { partial, outputs } = s.data;
  return partial === false && Array.isArray(outputs) && outputs.length > 0 &&
    outputs.every(output => matches(s.dir, output?.path, output?.sha256));
}
