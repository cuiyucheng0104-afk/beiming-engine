// 看板、套卷与审片账本共用的原始 JSON 门禁与多文件原子发布原语。
// 不读墙钟，不引入外部依赖；写盘统一先校验全部目标为普通文件，经暂存目录与旧文件备份整组换入，失败逆序回滚并清理暂存目录。
import fs from 'node:fs';
import path from 'node:path';
import { scanQuestionLeaks } from './validate-question.mjs';

export function hasLocalPath(value) {
  const plain = value.normalize('NFKC').replace(/\p{Cf}/gu, '');
  return /file:\/|~[\\/]|(?<![a-z0-9])[a-z]:[\\/]|\\\\[^\\/\s]+[\\/][^\\/\s]+/i.test(plain)
    || /(?<![\p{L}\p{N}_.])(?<!https?:\/)\/(?:Users|home|tmp|var|private|etc|opt|Volumes|mnt|root|usr|proc|dev|bin|sbin|lib|Library|System|Applications)(?:[\\/]|$)/iu.test(plain);
}

export function hasPrivateMarker(value) {
  return scanQuestionLeaks(String(value)).some((leak) => leak.code !== 'local-path');
}

export function hasDuplicateJsonKeys(raw) {
  const open = [];
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charCodeAt(i);
    if (ch === 123 || ch === 91) open.push(ch === 123 ? new Set() : null);
    else if (ch === 125 || ch === 93) open.pop();
    else if (ch === 34) {
      const start = i;
      for (i += 1; i < raw.length && raw.charCodeAt(i) !== 34; i += 1) {
        if (raw.charCodeAt(i) === 92) i += 1;
      }
      let next = i + 1;
      while (next < raw.length && raw.charCodeAt(next) <= 32) next += 1;
      if (raw.charCodeAt(next) === 58 && open.at(-1)) {
        const key = JSON.parse(raw.slice(start, i + 1));
        if (open.at(-1).has(key)) return true;
        open.at(-1).add(key);
        i = next;
      }
    }
  }
  return false;
}

export function inspectRawJsonLeaks(raw) {
  try {
    return { overflow: false, leaks: scanQuestionLeaks(raw) };
  } catch {
    return { overflow: true, leaks: [] };
  }
}

export function listRegularTargets(dir, names, onInvalidTarget) {
  return names.filter((name) => {
    const st = fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false });
    if (st && (st.isSymbolicLink() || !st.isFile())) {
      onInvalidTarget(name);
    }
    return Boolean(st);
  });
}

export function publishFilesAtomic(dir, names, contentsByName, { prefix = '.publish-', existing = null, onInvalidTarget } = {}) {
  const prevExisting = existing ?? listRegularTargets(dir, names, onInvalidTarget ?? ((name) => {
    throw new TypeError(`输出目标 ${name} 必须是普通文件`);
  }));
  const staging = fs.mkdtempSync(path.join(dir, prefix));
  const replaced = [];
  try {
    for (const name of prevExisting) {
      fs.copyFileSync(path.join(dir, name), path.join(staging, `${name}.old`));
    }
    for (const name of names) {
      fs.writeFileSync(path.join(staging, name), contentsByName[name], 'utf8');
    }
    for (const name of names) {
      fs.renameSync(path.join(staging, name), path.join(dir, name));
      replaced.push(name);
    }
  } catch (error) {
    for (const name of replaced.reverse()) {
      try {
        if (prevExisting.includes(name)) fs.renameSync(path.join(staging, `${name}.old`), path.join(dir, name));
        else fs.unlinkSync(path.join(dir, name));
      } catch { /* 回滚尽力而为，不覆盖原始异常 */ }
    }
    throw error;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
