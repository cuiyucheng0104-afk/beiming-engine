// 从磁盘读整个卡库（node 一侧用；页面不引）。
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const BEIMING = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 读 beiming/cards 下的全部卡：{ 卡名: { card, dir（相对 beiming/）, files: { 相对路径: 字节 } } } */
export function loadCardLibrary() {
  const root = join(BEIMING, 'cards');
  const out = {};
  for (const p of readdirSync(root, { recursive: true }).filter((x) => String(x).endsWith('card.json')).sort()) {
    const abs = join(root, dirname(String(p)));
    const card = JSON.parse(readFileSync(join(abs, 'card.json'), 'utf8'));
    const files = {};
    for (const e of readdirSync(abs, { recursive: true, withFileTypes: true })) {
      if (e.isFile()) files[relative(abs, join(e.parentPath, e.name)).split(sep).join('/')] = readFileSync(join(e.parentPath, e.name));
    }
    out[card.id] = { card, dir: relative(BEIMING, abs).split(sep).join('/'), files };
  }
  return out;
}
