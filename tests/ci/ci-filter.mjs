#!/usr/bin/env node
// CI 路径分类器（I3）：判定 PR 变更是否仅触及纯文档或作品站（docs/*.md、site/、changelog.d/ 等）。
// 仅在严格命中纯文档/作品站白名单时输出 docs_or_site_only=true、run_render=false，跳过重型 render / env-smoke-matrix / windows-paths；
// 空变更、任意代码/契约/测试/工作流/基线/权利目录或非法路径一律 fail-closed（run_render=true）。
//   git diff -z --name-only --no-renames <base>...<head> | node tests/ci/ci-filter.mjs --null >> "$GITHUB_OUTPUT"
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_PURE_DOCS = new Set([
  'README.md',
  'CHANGELOG.md',
  'CONTRIBUTING.md',
  'CODE_OF_CONDUCT.md',
  'SECURITY.md',
]);

// docs/ 下被基线、授权合规或测试强依赖的目录：大小写不敏感排除，一律保守归入全量 CI
export const DOCS_EXCLUDED_PREFIXES = [
  'docs/style-baselines/',
  'docs/rights/',
];

// 与 tools/run-tests.mjs 的 NODE_TEST / PY_TEST 口径一致（含点开头文件名，且大小写不敏感）
const DISCOVERED_TEST_RE = /(?:^|\/)(?:[^/]*\.test\.(?:mjs|js|cjs)|test_[^/]*\.py)$/i;
const CHANGELOG_FRAGMENT_RE = /^changelog\.d\/[^/]+\.md$/;
const ISSUE_TEMPLATE_RE = /^\.github\/ISSUE_TEMPLATE\/[^/]+\.(?:md|ya?ml)$/;

export function isPureDocOrSitePath(raw, { gitNull = false } = {}) {
  if (typeof raw !== 'string' || !raw.length) return false;
  if (/[\0\r\n]/.test(raw)) return false;
  if (gitNull && raw.includes('\\')) return false;
  const p = (gitNull ? raw : raw.replace(/\\/g, '/')).replace(/^\.\//, '');
  if (!p || p.startsWith('/') || p.endsWith('/') || p.includes('//')) return false;
  const segs = p.split('/');
  if (segs.some(s => !s || s === '.' || s === '..')) return false;

  if (ROOT_PURE_DOCS.has(p)) return true;
  if (CHANGELOG_FRAGMENT_RE.test(p)) return true;
  if (p === '.github/pull_request_template.md') return true;
  if (ISSUE_TEMPLATE_RE.test(p)) return true;
  if (p.startsWith('site/')) return !DISCOVERED_TEST_RE.test(p);
  if (p.startsWith('docs/') && p.endsWith('.md')) {
    const lower = p.toLowerCase();
    return !DOCS_EXCLUDED_PREFIXES.some(pre => lower.startsWith(pre));
  }
  return false;
}

export function classifyCiPaths(paths, { gitNull = false } = {}) {
  const cleaned = [];
  for (const raw of paths) {
    const s = String(raw);
    if (s.length === 0) continue;
    cleaned.push(s);
  }
  if (!cleaned.length) {
    return { docs_or_site_only: false, run_render: true, blocking: [], total: 0 };
  }
  const blocking = cleaned.filter(p => !isPureDocOrSitePath(p, { gitNull }));
  const docsOnly = blocking.length === 0;
  return { docs_or_site_only: docsOnly, run_render: !docsOnly, blocking, total: cleaned.length };
}

function isEntry() {
  if (!process.argv[1]) return false;
  const real = p => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  const a = real(process.argv[1]), b = real(fileURLToPath(import.meta.url));
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

if (isEntry()) {
  const gitNull = process.argv.includes('--null');
  const raw = fs.readFileSync(0, 'utf8');
  const items = gitNull ? raw.split('\0') : raw.split(/\r?\n/);
  const r = classifyCiPaths(items, { gitNull });
  if (r.docs_or_site_only) {
    process.stderr.write(`纯文档/作品站 PR（共 ${r.total} 个路径）：跳过 render / env-smoke-matrix / windows-paths，保留 check 与 unit\n`);
  } else if (!r.total) {
    process.stderr.write('未收到变更路径（fail-closed）：执行全套 CI\n');
  } else {
    for (const p of r.blocking.slice(0, 20)) process.stderr.write(`触发全套 CI：${p}\n`);
    if (r.blocking.length > 20) process.stderr.write(`… 另有 ${r.blocking.length - 20} 个触发路径\n`);
  }
  process.stdout.write(`docs_or_site_only=${r.docs_or_site_only}\nrun_render=${r.run_render}\n`);
}
