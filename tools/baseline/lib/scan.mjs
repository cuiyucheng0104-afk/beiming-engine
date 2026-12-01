// 北冥仓库 · 确定性静态扫描：渲染路径里不许出现会让「同一个 t 画出不同的图」的写法。
//   Math.random、Date.now、performance.now、new Date、crypto.getRandomValues
// 注释与字符串里的字样不算。允许的两种情况：
//   1) 同一行或上一行写 `// determinism-ok: <理由>`（例如只用于计时打日志）
//   2) tools/baseline/determinism-allow.json 里登记的存量问题（写明理由与谁来修），只减不增
//
//   scanFiles(root, files, allow) → { findings: [{ file, line, col, api, text, allowed, reason? }], errors, allowedCount }
//   defaultTargets(root)          → 默认扫描范围：engine 下浏览器端代码 + films/** + routes 模版（不含 Node 端工具、out/、node_modules）
//   listFiles(root, rels)         → 展开目录，只取 .js .mjs .ts .tsx .html
import fs from 'node:fs';
import path from 'node:path';

export const APIS = [
  { api: 'Math.random', re: /\bMath\s*\.\s*random\b/g },
  { api: 'Date.now', re: /\bDate\s*\.\s*now\b/g },
  { api: 'performance.now', re: /\bperformance\s*\.\s*now\b/g },
  { api: 'new Date', re: /\bnew\s+Date\b/g },
  { api: 'crypto.getRandomValues', re: /\bgetRandomValues\b/g },
];
const EXT = new Set(['.js', '.mjs', '.ts', '.tsx', '.html']);
const SKIP_DIRS = new Set(['node_modules', 'out', '.git', '__pycache__', 'tools']);
// engine 下跑在 Node 里的部分（渲染驱动、生产契约、原生桥）不在浏览器渲染路径上
const NODE_SIDE = [/^engine\/render\//, /^engine\/production\//, /^engine\/native\/bridge\//, /^engine\/native\/[^/]+\.mjs$/, /^engine\/audio\//];

const REGEX_KEYWORDS = new Set([
  'return', 'case', 'throw', 'delete', 'void', 'typeof', 'yield', 'await',
  'in', 'instanceof', 'else', 'do', 'default', 'new',
]);
const CTRL_KEYWORDS = new Set(['if', 'while', 'for', 'with']);
const isIdentStart = c => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '$' || c.charCodeAt(0) > 127;
const isIdentPart = c => isIdentStart(c) || (c >= '0' && c <= '9');

function scanRegexEnd(src, start) {
  let j = start + 1, inClass = false;
  while (j < src.length) {
    const ch = src[j];
    if (ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029') return -1;
    if (ch === '\\') {
      if (j + 1 >= src.length) return -1;
      const nx = src[j + 1];
      if (nx === '\n' || nx === '\r' || nx === '\u2028' || nx === '\u2029') return -1;
      j += 2;
      continue;
    }
    if (inClass) {
      if (ch === ']') inClass = false;
      j++;
      continue;
    }
    if (ch === '[') { inClass = true; j++; continue; }
    if (ch === '/') {
      j++;
      while (j < src.length && /[A-Za-z]/.test(src[j])) j++;
      return j;
    }
    j++;
  }
  return -1;
}

// 把注释、字符串与正则字面量替换成空格（保留换行与列号），只留代码
export function stripCode(src) {
  let out = '', i = 0, state = 'code', quote = '';
  let regexAllowed = true, afterDot = false, lastCtrl = false;
  const tplStack = [];     // 每层模板插值：{ braces, parenDepth }
  const parenStack = [];   // 每层括号是否为 if/while/for/with 条件括号
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; out += '  '; i += 2; continue; }
      if (c === '/' && n === '*') { state = 'block'; out += '  '; i += 2; continue; }
      if (c === '"' || c === "'" || c === '`') { state = 'str'; quote = c; out += ' '; i++; continue; }
      if (c === '<' && n === '/') {
        out += '</'; i += 2; regexAllowed = false; afterDot = false; lastCtrl = false; continue;
      }
      if (c === '/' && regexAllowed) {
        const end = scanRegexEnd(src, i);
        if (end !== -1) {
          out += ' '.repeat(end - i);
          i = end;
          regexAllowed = false; afterDot = false; lastCtrl = false;
          continue;
        }
      }
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '\f' || c === '\v') {
        out += c; i++; continue;
      }
      if (isIdentStart(c)) {
        let j = i + 1;
        while (j < src.length && isIdentPart(src[j])) j++;
        const word = src.slice(i, j);
        regexAllowed = !afterDot && REGEX_KEYWORDS.has(word);
        lastCtrl = !afterDot && CTRL_KEYWORDS.has(word);
        afterDot = false;
        out += word; i = j; continue;
      }
      if ((c >= '0' && c <= '9') || (c === '.' && n >= '0' && n <= '9')) {
        let j = i + 1;
        while (j < src.length && (isIdentPart(src[j]) || src[j] === '.')) j++;
        regexAllowed = false; afterDot = false; lastCtrl = false;
        out += src.slice(i, j); i = j; continue;
      }
      if (c === '.' && n === '.' && src[i + 2] === '.') {
        out += '...'; i += 3; regexAllowed = true; afterDot = false; lastCtrl = false; continue;
      }
      if (c === '?' && n === '.' && !(src[i + 2] >= '0' && src[i + 2] <= '9')) {
        out += '?.'; i += 2; regexAllowed = false; afterDot = true; lastCtrl = false; continue;
      }
      if (c === '.' || c === '#') {
        out += c; i++; regexAllowed = false; afterDot = true; lastCtrl = false; continue;
      }
      if ((c === '+' && n === '+') || (c === '-' && n === '-')) {
        out += c + n; i += 2; afterDot = false; lastCtrl = false; continue;
      }
      if (c === '(') {
        parenStack.push(lastCtrl);
        regexAllowed = true; afterDot = false; lastCtrl = false;
        out += c; i++; continue;
      }
      if (c === ')') {
        regexAllowed = parenStack.length ? parenStack.pop() : false;
        afterDot = false; lastCtrl = false;
        out += c; i++; continue;
      }
      if (c === '[') {
        regexAllowed = true; afterDot = false; lastCtrl = false;
        out += c; i++; continue;
      }
      if (c === ']') {
        regexAllowed = false; afterDot = false; lastCtrl = false;
        out += c; i++; continue;
      }
      if (c === '{') {
        if (tplStack.length) tplStack[tplStack.length - 1].braces++;
        regexAllowed = true; afterDot = false; lastCtrl = false;
        out += c; i++; continue;
      }
      if (c === '}') {
        if (tplStack.length && tplStack[tplStack.length - 1].braces === 0) {
          const top = tplStack.pop();
          parenStack.length = top.parenDepth;
          state = 'str'; quote = '`';
          out += ' '; i++; continue;
        }
        if (tplStack.length) tplStack[tplStack.length - 1].braces--;
        regexAllowed = true; afterDot = false; lastCtrl = false;
        out += c; i++; continue;
      }
      out += c; i++;
      regexAllowed = true; afterDot = false; lastCtrl = false;
      continue;
    }
    if (state === 'line') { if (c === '\n') { state = 'code'; out += '\n'; } else out += ' '; i++; continue; }
    if (state === 'block') {
      if (c === '*' && n === '/') { state = 'code'; out += '  '; i += 2; continue; }
      out += c === '\n' ? '\n' : ' '; i++; continue;
    }
    // 字符串：保留续行换行；模版字符串里的 ${…} 切回代码态继续词法扫描
    if (c === '\\') {
      if (i + 1 >= src.length) { out += ' '; i++; continue; }
      if (n === '\n') { out += ' \n'; i += 2; continue; }
      if (n === '\r' && src[i + 2] === '\n') { out += '  \n'; i += 3; continue; }
      out += '  '; i += 2; continue;
    }
    if (quote === '`' && c === '$' && n === '{') {
      tplStack.push({ braces: 0, parenDepth: parenStack.length });
      state = 'code';
      regexAllowed = true; afterDot = false; lastCtrl = false;
      out += '  '; i += 2; continue;
    }
    if (c === quote) {
      state = 'code';
      regexAllowed = false; afterDot = false; lastCtrl = false;
      out += ' '; i++; continue;
    }
    if (quote !== '`' && c === '\n') {
      state = 'code';
      regexAllowed = true; afterDot = false; lastCtrl = false;
      out += '\n'; i++; continue;
    }
    out += c === '\n' ? '\n' : ' '; i++;
  }
  return out;
}

// HTML 只看 <script> 里的内容（其余替换成空格，保留行号）
function scriptOnly(html) {
  let out = '', last = 0;
  for (const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const start = m.index + m[0].indexOf(m[1]);
    out += html.slice(last, start).replace(/[^\n]/g, ' ') + m[1];
    last = start + m[1].length;
  }
  return out + html.slice(last).replace(/[^\n]/g, ' ');
}

export function listFiles(root, rels) {
  const out = [];
  const walk = abs => {
    const st = fs.statSync(abs, { throwIfNoEntry: false });
    if (!st) return;
    if (st.isFile()) { if (EXT.has(path.extname(abs).toLowerCase())) out.push(abs); return; }
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (e.isDirectory() && (SKIP_DIRS.has(e.name) || e.name.startsWith('.'))) continue;
      walk(path.join(abs, e.name));
    }
  };
  for (const r of rels) walk(path.join(root, r));
  return [...new Set(out)].map(f => path.relative(root, f).split(path.sep).join('/'))
    .filter(r => !NODE_SIDE.some(re => re.test(r))).sort();
}

export function defaultTargets(root) {
  const t = ['engine'];
  if (fs.existsSync(path.join(root, 'films'))) t.push('films');
  for (const r of ['routes/a-webgl/template', 'routes/b-native/template', 'routes/c-style/template', 'routes/d-pathtrace/template']) {
    if (fs.existsSync(path.join(root, r))) t.push(r);
  }
  return t;
}

export function loadAllow(file) {
  if (!fs.existsSync(file)) return [];
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  return (j.allow || []).map(a => ({ ...a, re: new RegExp(a.match) }));
}

export function scanFiles(root, files, allow = []) {
  const findings = [];
  for (const rel of files) {
    const raw = fs.readFileSync(path.join(root, rel), 'utf8');
    const src = rel.endsWith('.html') ? scriptOnly(raw) : raw;
    const code = stripCode(src).split('\n'), lines = raw.split('\n');
    code.forEach((line, i) => {
      for (const { api, re } of APIS) {
        re.lastIndex = 0;
        for (const m of line.matchAll(re)) {
          const text = (lines[i] || '').trim();
          const ok = /determinism-ok\s*:\s*\S/.test(lines[i] || '') || /determinism-ok\s*:\s*\S/.test(lines[i - 1] || '');
          const a = allow.find(x => x.file === rel && x.api === api && x.re.test(text));
          findings.push({ file: rel, line: i + 1, col: m.index + 1, api, text: text.slice(0, 160), allowed: ok || !!a, ...(a ? { reason: a.reason, owner: a.owner } : ok ? { reason: '行内 determinism-ok' } : {}) });
        }
      }
    });
  }
  const errors = findings.filter(f => !f.allowed);
  return { findings, errors, allowedCount: findings.length - errors.length, files: files.length };
}
