// C10：声音、配乐、配音与字幕的先验库（priors-data/audio-subs.*.json）。
// 可移植量走 C9 priors/0.1 检索库；挂卡先验与做法只读返回，不当默认值。分流口径见 manifest 的 rules。

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { createPriorsStore } from './priors.mjs';

const IGNORED_CARD_DIRS = new Set(['priors-data', 'node_modules']);

function scanCardPaths(cardsUrl) {
  const rootDir = fileURLToPath(cardsUrl);
  const byId = new Map();
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      if (ent.isDirectory()) {
        if (!IGNORED_CARD_DIRS.has(ent.name)) walk(join(dir, ent.name));
      } else if (ent.isFile() && ent.name === 'card.json') {
        const fullPath = join(dir, ent.name);
        try {
          const parsed = JSON.parse(readFileSync(fullPath, 'utf8'));
          if (parsed && typeof parsed.id === 'string' && parsed.id.length > 0) {
            byId.set(parsed.id, relative(rootDir, fullPath).split(sep).join('/'));
          }
        } catch {
          // 忽略无法解析的 JSON 文件
        }
      }
    }
  };
  walk(rootDir);
  return byId;
}

const text = (name) => readFileSync(new URL(`./priors-data/${name}`, import.meta.url), 'utf8');
const read = (name) => JSON.parse(text(name));

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

let cache;
function data() {
  if (!cache) {
    const manifest = read('audio-subs.manifest.json');
    if (Array.isArray(manifest.cards)) {
      const cardPaths = scanCardPaths(new URL('./', import.meta.url));
      manifest.cards = manifest.cards.map((card) => ({
        ...card,
        exists: cardPaths.has(card.cardId),
      }));
    }
    cache = deepFreeze({
      cardPriors: read('audio-subs.card-priors.json').entries,
      practices: read('audio-subs.practices.json').entries,
      manifest,
    });
  }
  return cache;
}

let store;
/** 可移植先验检索库（过 C9 整表校验；条目全部「未在我方读回」）。 */
export function loadAudioSubsPriorsStore() {
  // 传原文而不是 JSON.parse 后的对象：重复键（prior.duplicate-key）只有 C9 看原文时才拦得住。
  store ??= createPriorsStore(text('audio-subs.json'));
  return store;
}

/** 挂到某张技术卡上的耦合先验；卡在目标帧源里重新标定读回前只作参考。 */
export function getAudioSubsCardPriors(cardId) {
  return Object.freeze(data().cardPriors.filter((e) => e.cardId === cardId));
}

/** 纯做法与修法条目（kind: method | fix）。 */
export function getAudioSubsPractices() {
  return data().practices;
}

/** 540 条分流总账、冲突归并与顺手修复记录。 */
export function getAudioSubsMigrationManifest() {
  return data().manifest;
}
