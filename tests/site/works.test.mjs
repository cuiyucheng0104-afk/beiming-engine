// 作品站交互模块（site/js/works.js）单元测试。
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
import test from 'node:test';
import assert from 'node:assert/strict';
import { initWorks } from '../../site/js/works.js';

const ROW_HEIGHT = 120;
const SCREEN_HEIGHT = 360;

function kebabToCamel(name) {
  return name.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function camelToKebab(name) {
  return name.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

function computeSheetLayout(sheet) {
  const cols = sheet._cols || 3;
  const map = new Map();
  let y = 0;
  let col = 0;
  for (const child of sheet.children) {
    if (child.hidden) continue;
    if (child.classList.contains('wk-screen-row')) {
      if (col > 0) {
        y += ROW_HEIGHT;
        col = 0;
      }
      map.set(child, { top: y, height: SCREEN_HEIGHT });
      y += SCREEN_HEIGHT;
    } else {
      map.set(child, { top: y, height: ROW_HEIGHT });
      col += 1;
      if (col >= cols) {
        y += ROW_HEIGHT;
        col = 0;
      }
    }
  }
  const totalHeight = y + (col > 0 ? ROW_HEIGHT : 0);
  return { map, totalHeight };
}

function matchesSimple(el, part) {
  if (!el || el.nodeType !== 1) return false;
  let rest = part;
  const tagMatch = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  const tokenRe = /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([^\]=]+)(?:=["']?([^\]"']*)["']?)?\]|:([a-zA-Z0-9_-]+)/g;
  let matchedLen = 0;
  for (const m of rest.matchAll(tokenRe)) {
    matchedLen += m[0].length;
    if (m[1] !== undefined) {
      if (el.id !== m[1]) return false;
    } else if (m[2] !== undefined) {
      if (!el.classList.contains(m[2])) return false;
    } else if (m[3] !== undefined) {
      if (!el.hasAttribute(m[3])) return false;
      if (m[4] !== undefined && el.getAttribute(m[3]) !== m[4]) return false;
    } else if (m[5] !== undefined) {
      if (m[5] === 'focus-visible') {
        if (!el._focusVisible) return false;
      } else {
        return false;
      }
    }
  }
  return matchedLen === rest.length;
}

function matchesSelector(el, selector) {
  for (const rawBranch of selector.split(',')) {
    const parts = rawBranch.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) continue;
    if (!matchesSimple(el, parts[parts.length - 1])) continue;
    let cur = el.parentNode;
    let idx = parts.length - 2;
    while (idx >= 0 && cur) {
      if (matchesSimple(cur, parts[idx])) idx -= 1;
      cur = cur.parentNode;
    }
    if (idx < 0) return true;
  }
  return false;
}

function parseFragment(html, doc) {
  const root = new MockElement('div', doc);
  const stack = [root];
  const voidTags = new Set(['img', 'br', 'hr', 'input']);
  const tokenRe = /<\/([a-zA-Z0-9-]+)>|<([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
  for (const m of html.matchAll(tokenRe)) {
    const parent = stack[stack.length - 1];
    if (m[1]) {
      if (stack.length > 1) stack.pop();
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const el = doc.createElement(tag);
      const attrStr = m[3] || '';
      const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
      for (const am of attrStr.matchAll(attrRe)) {
        el.setAttribute(am[1], am[2] ?? '');
      }
      parent.appendChild(el);
      if (!voidTags.has(tag)) stack.push(el);
    } else if (m[4]) {
      const text = m[4];
      if (text.trim()) {
        if (parent._ownText === '') parent._ownText = text;
        else parent._ownText += text;
      }
    }
  }
  return root.children.slice();
}

class MockStyle {
  constructor() {
    this._props = new Map();
  }
  getPropertyValue(name) {
    return this._props.get(name) || '';
  }
  setProperty(name, value) {
    this._props.set(name, String(value));
  }
  removeProperty(name) {
    const prev = this._props.get(name) || '';
    this._props.delete(name);
    return prev;
  }
}

class MockElement {
  constructor(tag, ownerDocument) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.children = [];
    this._attrs = new Map();
    this._classes = new Set();
    this._listeners = new Map();
    this._ownText = '';
    this.hidden = false;
    this.paused = true;
    this.src = '';
    this.poster = '';
    this.title = '';
    this.href = '';
    this.alt = '';
    this.currentSrc = '';
    this.clientWidth = 240;
    this.clientHeight = 135;
    this.scrollWidth = 400;
    this.scrollLeft = 0;
    this._cols = 0;
    this._focusVisible = false;
    this.style = new MockStyle();
    this.classList = {
      add: (...names) => {
        for (const n of names) if (n) this._classes.add(n);
        this._attrs.set('class', Array.from(this._classes).join(' '));
      },
      remove: (...names) => {
        for (const n of names) this._classes.delete(n);
        this._attrs.set('class', Array.from(this._classes).join(' '));
      },
      contains: (name) => this._classes.has(name),
    };
    this.dataset = new Proxy({}, {
      get: (_, prop) => {
        if (typeof prop !== 'string') return undefined;
        const attr = `data-${camelToKebab(prop)}`;
        return this._attrs.has(attr) ? this._attrs.get(attr) : undefined;
      },
      set: (_, prop, val) => {
        this._attrs.set(`data-${camelToKebab(String(prop))}`, String(val));
        return true;
      },
      deleteProperty: (_, prop) => {
        this._attrs.delete(`data-${camelToKebab(String(prop))}`);
        return true;
      },
      has: (_, prop) => this._attrs.has(`data-${camelToKebab(String(prop))}`),
      ownKeys: () => Array.from(this._attrs.keys())
        .filter((k) => k.startsWith('data-'))
        .map((k) => kebabToCamel(k.slice(5))),
    });
  }

  get id() {
    return this._attrs.get('id') || '';
  }
  set id(val) {
    this._attrs.set('id', String(val));
  }

  get className() {
    return Array.from(this._classes).join(' ');
  }
  set className(val) {
    this._classes.clear();
    for (const part of String(val).split(/\s+/)) {
      if (part) this._classes.add(part);
    }
    this._attrs.set('class', Array.from(this._classes).join(' '));
  }

  get textContent() {
    let out = this._ownText;
    for (const c of this.children) out += c.textContent;
    return out;
  }
  set textContent(val) {
    this._ownText = String(val);
    for (const c of this.children) c.parentNode = null;
    this.children = [];
  }

  get firstChild() {
    if (this._ownText) return { textContent: this._ownText };
    return this.children[0] || null;
  }

  set innerHTML(html) {
    this._ownText = '';
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    for (const child of parseFragment(html, this.ownerDocument)) {
      this.appendChild(child);
    }
  }

  get nextElementSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.children.indexOf(this);
    return idx >= 0 && idx + 1 < this.parentNode.children.length
      ? this.parentNode.children[idx + 1]
      : null;
  }

  get offsetTop() {
    if (this.parentNode && this.parentNode.classList.contains('wk-sheet')) {
      const { map } = computeSheetLayout(this.parentNode);
      const box = map.get(this);
      return box ? box.top : 0;
    }
    return 0;
  }

  get offsetHeight() {
    if (this.classList.contains('wk-sheet')) {
      return computeSheetLayout(this).totalHeight;
    }
    return ROW_HEIGHT;
  }

  getAttribute(name) {
    return this._attrs.has(name) ? this._attrs.get(name) : null;
  }
  hasAttribute(name) {
    return this._attrs.has(name);
  }
  setAttribute(name, val) {
    const str = String(val);
    this._attrs.set(name, str);
    if (name === 'class') this.className = str;
    else if (name === 'href') this.href = str;
    else if (name === 'src') this.src = str;
    else if (name === 'alt') this.alt = str;
    else if (name === 'hidden') this.hidden = true;
  }
  removeAttribute(name) {
    this._attrs.delete(name);
    if (name === 'src') this.src = '';
    else if (name === 'poster') this.poster = '';
    else if (name === 'hidden') this.hidden = false;
  }

  appendChild(child) {
    if (child.parentNode) child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  prepend(child) {
    if (child.parentNode) child.remove();
    child.parentNode = this;
    this.children.unshift(child);
  }

  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  after(node) {
    if (!this.parentNode) return;
    if (node.parentNode) node.remove();
    const idx = this.parentNode.children.indexOf(this);
    if (idx < 0) return;
    node.parentNode = this.parentNode;
    this.parentNode.children.splice(idx + 1, 0, node);
  }

  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  matches(selector) {
    return matchesSelector(this, selector);
  }

  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  getBoundingClientRect() {
    return { top: 100, bottom: 220, left: 0, right: 240, width: 240, height: 120 };
  }

  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }

  removeEventListener(type, fn) {
    this._listeners.get(type)?.delete(fn);
  }

  dispatchEvent(event) {
    const ev = {
      defaultPrevented: false,
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault() { this.defaultPrevented = true; },
      ...event,
      target: event.target || this,
    };
    let cur = this;
    while (cur) {
      for (const fn of Array.from(cur._listeners.get(ev.type) || [])) {
        fn(ev);
      }
      cur = ev.bubbles === false ? null : cur.parentNode;
    }
    return !ev.defaultPrevented;
  }

  click() {
    this.dispatchEvent({ type: 'click', bubbles: true });
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }

  play() {
    this.paused = false;
    return Promise.resolve();
  }

  pause() {
    this.paused = true;
  }

  load() {}
  scrollIntoView() {}
  scrollTo() {}
  scrollBy() {}
}

class MockDocument {
  constructor() {
    this._listeners = new Map();
    this.hidden = false;
    this.body = new MockElement('body', this);
    this.activeElement = this.body;
  }
  createElement(tag) {
    return new MockElement(tag, this);
  }
  createElementNS(_ns, tag) {
    return new MockElement(tag, this);
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this._listeners.get(type)?.delete(fn);
  }
}

function createFrame(doc, { id, n, group, family = '', title, wide = false }) {
  const li = doc.createElement('li');
  li.className = wide ? 'wk-frame wk-frame--wide' : 'wk-frame';
  li.setAttribute('data-id', id);
  li.setAttribute('data-group', group);
  li.setAttribute('data-family', family);
  li.setAttribute('data-n', String(n).padStart(2, '0'));
  li.setAttribute('data-preview', `media/${id}.mp4`);
  li.setAttribute('data-start', '0');
  li.setAttribute('data-case', `cases/${id}.md`);
  li.setAttribute('data-source', `source/${id}`);

  const link = doc.createElement('a');
  link.className = 'wk-link';
  link.setAttribute('href', `media/${id}.mp4`);
  link.setAttribute('aria-label', `《${title}》，示例画风，20 秒，预览视频`);

  const cap = doc.createElement('span');
  cap.className = 'wk-cap';
  const name = doc.createElement('span');
  name.className = 'wk-name';
  name.textContent = title;
  const dur = doc.createElement('span');
  dur.className = 'wk-dur';
  dur.textContent = '20 秒';
  cap.appendChild(name);
  cap.appendChild(dur);

  const style = doc.createElement('span');
  style.className = 'wk-style';
  style.textContent = '示例画风';

  const pic = doc.createElement('span');
  pic.className = 'wk-pic';
  const img = doc.createElement('img');
  img.setAttribute('src', `posters/${id}.jpg`);
  img.setAttribute('alt', `${title}简介`);
  pic.appendChild(img);

  if (wide) {
    cap.appendChild(style);
    const film = doc.createElement('span');
    film.className = 'wk-film';
    film.appendChild(pic);
    link.appendChild(cap);
    link.appendChild(film);
  } else {
    pic.appendChild(style);
    link.appendChild(cap);
    link.appendChild(pic);
  }
  li.appendChild(link);
  return li;
}

function createWorksDom(doc, { includeSheet = true, includeStrip = true, includeFilms = true, sheetCols = 3, filmsCols = 3 } = {}) {
  const root = doc.createElement('section');
  const box = doc.createElement('div');
  box.className = 'wk';
  box.setAttribute('data-works', '');
  root.appendChild(box);
  doc.body.appendChild(root);

  let sheetGroup = null;
  let sheet = null;
  let sheetFrames = [];
  let chips = {};

  if (includeSheet) {
    sheetGroup = doc.createElement('section');
    sheetGroup.className = 'wk-group wk-group--sheet';
    sheetGroup.id = 'works-styles';
    const head = doc.createElement('header');
    head.className = 'wk-group-head';
    const h3 = doc.createElement('h3');
    h3.className = 'wk-group-title';
    h3._ownText = '北冥代码动画风格';
    head.appendChild(h3);
    sheetGroup.appendChild(head);

    const filter = doc.createElement('div');
    filter.className = 'wk-filter';
    filter.hidden = true;
    for (const [key, label] of [['all', '全部'], ['ink', '水墨'], ['paper', '版画']]) {
      const btn = doc.createElement('button');
      btn.className = 'wk-chip';
      btn.setAttribute('data-family', key);
      btn.setAttribute('aria-pressed', String(key === 'all'));
      btn._ownText = label;
      filter.appendChild(btn);
      chips[key] = btn;
    }
    sheetGroup.appendChild(filter);

    const status = doc.createElement('p');
    status.className = 'wk-sr';
    status.setAttribute('data-filter-status', '');
    sheetGroup.appendChild(status);

    sheet = doc.createElement('ol');
    sheet.className = 'wk-sheet';
    sheet.setAttribute('data-sheet', '');
    sheet._cols = sheetCols;
    for (let i = 0; i < 6; i += 1) {
      const f = createFrame(doc, {
        id: `s-${i}`,
        n: i + 1,
        group: 'styles',
        family: i % 2 === 0 ? 'ink' : 'paper',
        title: `样片${i + 1}`,
      });
      sheet.appendChild(f);
      sheetFrames.push(f);
    }
    sheetGroup.appendChild(sheet);
    box.appendChild(sheetGroup);
  }

  let stripGroup = null;
  let strip = null;
  let stripFrames = [];
  if (includeStrip) {
    stripGroup = doc.createElement('section');
    stripGroup.className = 'wk-group wk-group--strip';
    stripGroup.id = 'works-ppt-stories';
    const head = doc.createElement('header');
    head.className = 'wk-group-head';
    const h3 = doc.createElement('h3');
    h3.className = 'wk-group-title';
    h3._ownText = '故事介绍片';
    head.appendChild(h3);
    stripGroup.appendChild(head);

    strip = doc.createElement('div');
    strip.className = 'wk-strip';
    const track = doc.createElement('ol');
    track.className = 'wk-track';
    track.setAttribute('data-track', '');
    for (let i = 0; i < 2; i += 1) {
      const f = createFrame(doc, {
        id: `st-${i}`,
        n: i + 1,
        group: 'ppt-stories',
        title: `故事${i + 1}`,
        wide: true,
      });
      track.appendChild(f);
      stripFrames.push(f);
    }
    strip.appendChild(track);
    stripGroup.appendChild(strip);
    box.appendChild(stripGroup);
  }

  let filmsGroup = null;
  let filmsSheet = null;
  let filmsFrames = [];
  if (includeFilms) {
    filmsGroup = doc.createElement('section');
    filmsGroup.className = 'wk-group wk-group--films';
    filmsGroup.id = 'works-ppt-keynote';
    const head = doc.createElement('header');
    head.className = 'wk-group-head';
    const h3 = doc.createElement('h3');
    h3.className = 'wk-group-title';
    h3._ownText = '发布会动画';
    head.appendChild(h3);
    filmsGroup.appendChild(head);

    filmsSheet = doc.createElement('ol');
    filmsSheet.className = 'wk-sheet';
    filmsSheet._cols = filmsCols;
    for (let i = 0; i < 9; i += 1) {
      const f = createFrame(doc, {
        id: `k-${i}`,
        n: i + 1,
        group: 'ppt-keynote',
        title: `发布会${i + 1}`,
      });
      filmsSheet.appendChild(f);
      filmsFrames.push(f);
    }
    filmsGroup.appendChild(filmsSheet);
    box.appendChild(filmsGroup);
  }

  const note = doc.createElement('p');
  note.className = 'wk-note';
  note.textContent = '注：测试说明。';
  box.appendChild(note);

  return {
    root,
    box,
    sheetGroup,
    sheet,
    sheetFrames,
    chips,
    stripGroup,
    strip,
    stripFrames,
    filmsGroup,
    filmsSheet,
    filmsFrames,
    note,
  };
}

function createAnimationMocks() {
  const calls = {
    flipGetState: [],
    flipFrom: [],
    fromTo: [],
    to: [],
    set: [],
  };
  const pendingTweens = [];

  const gsap = {
    registerPlugin() {},
    set(target, vars) {
      calls.set.push({ target, vars });
    },
    fromTo(target, fromVars, toVars) {
      calls.fromTo.push({ target, fromVars, toVars });
      if (target && target.style && '--wk-paper-s' in fromVars) {
        target.style.setProperty('--wk-paper-s', String(fromVars['--wk-paper-s']));
      }
      const tween = {
        killed: false,
        kill() { this.killed = true; },
        complete() {
          if (!this.killed && toVars && toVars.onComplete) toVars.onComplete();
        },
      };
      pendingTweens.push(tween);
      return tween;
    },
    to(target, vars) {
      calls.to.push({ target, vars });
      const tween = {
        killed: false,
        kill() { this.killed = true; },
        complete() {
          if (!this.killed && vars && vars.onComplete) vars.onComplete();
        },
      };
      pendingTweens.push(tween);
      return tween;
    },
  };

  const Flip = {
    getState(targets) {
      const arr = Array.from(targets);
      const token = { targets: arr };
      calls.flipGetState.push(arr);
      return token;
    },
    from(state, opts) {
      calls.flipFrom.push({ state, opts });
    },
  };

  const ScrollTrigger = {
    batch() { return []; },
    refresh() {},
  };

  function flushTweens() {
    while (pendingTweens.length) {
      const t = pendingTweens.shift();
      t.complete();
    }
  }

  function clearCalls() {
    calls.flipGetState.length = 0;
    calls.flipFrom.length = 0;
    calls.fromTo.length = 0;
    calls.to.length = 0;
    calls.set.length = 0;
  }

  return { gsap, Flip, ScrollTrigger, calls, flushTweens, clearCalls };
}

function withDomEnv(fn, { computedStyle = null } = {}) {
  const doc = new MockDocument();
  const resizeObservers = [];

  class MockResizeObserver {
    constructor(cb) {
      this.cb = cb;
      this.observed = new Set();
      this.disconnected = false;
      resizeObservers.push(this);
    }
    observe(target) {
      this.observed.add(target);
    }
    unobserve(target) {
      this.observed.delete(target);
    }
    disconnect() {
      this.observed.clear();
      this.disconnected = true;
    }
    trigger() {
      if (!this.disconnected) this.cb([]);
    }
  }

  class MockIntersectionObserver {
    observe() {}
    disconnect() {}
  }

  const loc = { href: 'http://127.0.0.1:8090/#works', search: '' };
  const hist = {
    state: null,
    replaceState(_state, _title, url) {
      const next = new URL(String(url), loc.href);
      loc.href = next.href;
      loc.search = next.search;
    },
  };
  const win = {
    innerHeight: 900,
    scrollY: 0,
    scrollTo() {},
    matchMedia: () => ({ matches: true }),
    ResizeObserver: MockResizeObserver,
    IntersectionObserver: MockIntersectionObserver,
  };

  const overrides = {
    window: win,
    document: doc,
    navigator: { connection: null },
    location: loc,
    history: hist,
    ResizeObserver: MockResizeObserver,
    IntersectionObserver: MockIntersectionObserver,
    requestAnimationFrame: () => 0,
    getComputedStyle: computedStyle || (() => ({ scrollPaddingLeft: '0' })),
  };

  const saved = new Map();
  for (const [k, v] of Object.entries(overrides)) {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
  }

  try {
    return fn({ doc, resizeObservers, loc });
  } finally {
    for (const [k, desc] of saved.entries()) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  }
}

test('网格作品组跨行切换不误判同位，同行切换保留原地淡入', () => {
  withDomEnv(({ doc }) => {
    const dom = createWorksDom(doc, { filmsCols: 3 });
    const anim = createAnimationMocks();
    const works = initWorks(dom.root, { gsap: anim.gsap, Flip: anim.Flip, ScrollTrigger: anim.ScrollTrigger });

    try {
      // 点击发布会第 1 行第 1 格
      dom.filmsFrames[0].querySelector('.wk-link').click();
      const firstHost = dom.filmsFrames[2].nextElementSibling;
      assert.ok(firstHost && firstHost.classList.contains('wk-screen-row'), '首行展开后放映台应插入第 1 行末尾');
      assert.equal(firstHost.tagName, 'LI');
      assert.equal(firstHost.classList.contains('wk-screen-row--strip'), false);
      assert.equal(anim.calls.flipFrom.length, 1);

      // 切到同一行第 2 格：应判定同位，不重新触发 Flip，改走原地淡入
      anim.clearCalls();
      dom.filmsFrames[1].querySelector('.wk-link').click();
      assert.equal(anim.calls.flipFrom.length, 0, '同行切换不应重新触发 Flip');
      assert.equal(dom.filmsFrames[2].nextElementSibling, firstHost, '同行切换时放映台应留在第 1 行末尾');
      assert.ok(
        anim.calls.fromTo.some((c) => c.target.id === 'works-screen' && c.fromVars.opacity === 0.35),
        '同行切换应触发放映台原地淡入',
      );

      // 切到第 2 行第 2 格：跨行切换不能判同位，应重新走 Flip 并将放映台移到第 2 行末尾
      anim.clearCalls();
      dom.filmsFrames[4].querySelector('.wk-link').click();
      assert.equal(anim.calls.flipGetState.length, 1, '跨行切换必须重新采集 Flip 状态');
      assert.equal(anim.calls.flipFrom.length, 1, '跨行切换必须执行 Flip 过渡动画');
      assert.equal(
        anim.calls.fromTo.some((c) => c.target.id === 'works-screen' && c.fromVars.opacity === 0.35),
        false,
        '跨行切换不应误走同位淡入分支',
      );
      assert.equal(dom.filmsFrames[5].nextElementSibling, firstHost, '跨行切换后放映台应位于第 2 行末尾');
      const captured = anim.calls.flipGetState[0];
      assert.ok(captured.includes(dom.filmsFrames[6]), '跨行展开时应推开第 3 行首格');
      assert.ok(captured.includes(dom.filmsFrames[7]), '跨行展开时应推开第 3 行中格');
      assert.ok(captured.includes(dom.filmsFrames[8]), '跨行展开时应推开第 3 行末格');
      assert.ok(captured.includes(dom.note), '跨行展开时应推开末尾注释');
    } finally {
      works.destroy();
    }
  });
});

test('网格作品组展开与收起时推开后续行格子、排除放映台行并缩放相纸', () => {
  withDomEnv(({ doc }) => {
    const dom = createWorksDom(doc, { filmsCols: 3 });
    const anim = createAnimationMocks();
    const works = initWorks(dom.root, { gsap: anim.gsap, Flip: anim.Flip, ScrollTrigger: anim.ScrollTrigger });

    try {
      dom.filmsFrames[0].querySelector('.wk-link').click();
      const openState = anim.calls.flipGetState[0];
      assert.ok(openState, '展开时应记录 Flip 状态');
      for (const idx of [3, 4, 5, 6, 7, 8]) {
        assert.ok(openState.includes(dom.filmsFrames[idx]), `展开第 1 行时应推开后续格 ${idx}`);
      }
      for (const idx of [0, 1, 2]) {
        assert.equal(openState.includes(dom.filmsFrames[idx]), false, `展开第 1 行时不应包含同行格 ${idx}`);
      }
      assert.ok(openState.includes(dom.note), '展开时应包含后续注释');
      assert.ok(
        anim.calls.fromTo.some((c) => c.target === dom.filmsSheet && '--wk-paper-s' in c.fromVars),
        '展开时应驱动该组相纸高度缩放',
      );

      const filmsHost = dom.filmsFrames[2].nextElementSibling;
      assert.ok(filmsHost && filmsHost.classList.contains('wk-screen-row'));

      // 收起放映台：finish 阶段应推回后续行格子且不能把放映台行算进移动元素
      anim.clearCalls();
      const closeBtn = dom.box.querySelector('.wk-screen-close');
      closeBtn.click();
      anim.flushTweens();

      assert.equal(anim.calls.flipGetState.length, 1, '收起时应记录 Flip 状态');
      const closeState = anim.calls.flipGetState[0];
      for (const idx of [3, 4, 5, 6, 7, 8]) {
        assert.ok(closeState.includes(dom.filmsFrames[idx]), `收起时应包含后续格 ${idx}`);
      }
      assert.equal(closeState.includes(filmsHost), false, '收起时移动列表不得包含放映台行本身');
      assert.ok(closeState.includes(dom.note), '收起时应包含后续注释');
      assert.equal(filmsHost.parentNode, null, '收起完成后放映台行应脱离网格');
      assert.ok(
        anim.calls.fromTo.some((c) => c.target === dom.filmsSheet && '--wk-paper-s' in c.fromVars),
        '收起时应驱动该组相纸高度缩放',
      );

      // 再次展开不等待补间结束，验证 destroy 会清理该组的 --wk-paper-s
      dom.filmsFrames[0].querySelector('.wk-link').click();
      assert.notEqual(dom.filmsSheet.style.getPropertyValue('--wk-paper-s'), '');
      works.destroy();
      assert.equal(dom.filmsSheet.style.getPropertyValue('--wk-paper-s'), '', '销毁时应清除相纸缩放变量');
    } finally {
      works.destroy();
    }
  });
});

test('网格作品组接入 ResizeObserver，列数变化时放映台跟随挪到新行尾', () => {
  withDomEnv(({ doc, resizeObservers }) => {
    const dom = createWorksDom(doc, { filmsCols: 3 });
    const anim = createAnimationMocks();
    const works = initWorks(dom.root, { gsap: anim.gsap, Flip: anim.Flip, ScrollTrigger: anim.ScrollTrigger });

    try {
      const sheetRO = resizeObservers.find((ro) => ro.observed.has(dom.filmsSheet));
      assert.ok(sheetRO, 'ResizeObserver 必须监听 .wk-group--films 下的 .wk-sheet');
      assert.ok(sheetRO.observed.has(dom.sheet), 'ResizeObserver 应同时继续监听主印样 [data-sheet]');

      // 3 列时展开第 2 格（索引 1），放映台在索引 2 之后
      dom.filmsFrames[1].querySelector('.wk-link').click();
      const host = dom.filmsFrames[2].nextElementSibling;
      assert.ok(host && host.classList.contains('wk-screen-row'));

      // 缩窄到 2 列后触发 ResizeObserver：第 1 行为 [0, 1]，放映台应挪到索引 1 之后
      dom.filmsSheet._cols = 2;
      sheetRO.trigger();
      assert.equal(dom.filmsFrames[1].nextElementSibling, host, '缩窄列数后放映台应挪到新的第 1 行末尾');
      assert.equal(dom.filmsFrames[2].nextElementSibling === host, false, '放映台不应停留在旧行尾');

      // 再拓宽回 3 列后触发 ResizeObserver：放映台应重算行尾挪回索引 2 之后，索引 2 补回第 1 行第 3 列
      dom.filmsSheet._cols = 3;
      sheetRO.trigger();
      assert.ok(dom.filmsFrames[2].nextElementSibling === host, '从 2 列拓宽为 3 列后放映台应挪到第 1 行新行尾（索引 2 之后）');
      assert.ok(dom.filmsFrames[1].nextElementSibling === dom.filmsFrames[2], '索引 2 应紧跟索引 1，不被放映台挤走');
      assert.equal(dom.filmsFrames[2].offsetTop, dom.filmsFrames[0].offsetTop, '索引 2 应回到第 1 行与索引 0 对齐');
    } finally {
      works.destroy();
    }
  });
});

test('发布会网格从 2 列拓宽为 3 列时，各行展开的放映台与筛选态均按可见卡片顺序重算行尾', () => {
  // 1. 不依赖 getComputedStyle.gridTemplateColumns（原有 DOM 夹具）：第 1 行、第 2 行展开后从 2 列拓宽为 3 列
  withDomEnv(({ doc, resizeObservers }) => {
    const dom = createWorksDom(doc, { filmsCols: 2 });
    const anim = createAnimationMocks();
    const works = initWorks(dom.root, { gsap: anim.gsap, Flip: anim.Flip, ScrollTrigger: anim.ScrollTrigger });

    try {
      const sheetRO = resizeObservers.find((ro) => ro.observed.has(dom.filmsSheet));
      assert.ok(sheetRO);

      // 2 列下点击索引 2（旧第 2 行第 1 格，旧行尾为索引 3）；拓宽为 3 列后索引 2 变为第 1 行末格
      dom.filmsFrames[2].querySelector('.wk-link').click();
      const host = dom.filmsFrames[3].nextElementSibling;
      assert.ok(host && host.classList.contains('wk-screen-row'));

      dom.filmsSheet._cols = 3;
      sheetRO.trigger();
      assert.ok(dom.filmsFrames[2].nextElementSibling === host, '索引 2 拓宽后应成为第 1 行末格，放映台紧跟其后');
      assert.equal(dom.filmsFrames[2].offsetTop, dom.filmsFrames[0].offsetTop, '索引 2 应补回第 1 行');

      // 切回 2 列点击索引 3（旧第 2 行末格），拓宽为 3 列后索引 3 属于第 2 行 [3, 4, 5]，放映台应挪到索引 5 之后
      dom.filmsSheet._cols = 2;
      sheetRO.trigger();
      dom.filmsFrames[3].querySelector('.wk-link').click();
      assert.ok(dom.filmsFrames[3].nextElementSibling === host);

      dom.filmsSheet._cols = 3;
      sheetRO.trigger();
      assert.ok(dom.filmsFrames[5].nextElementSibling === host, '索引 3 拓宽为 3 列后应把放映台挪到第 2 行新行尾（索引 5 之后）');
      assert.equal(dom.filmsFrames[4].offsetTop, dom.filmsFrames[3].offsetTop, '索引 4 应与索引 3 同处第 2 行');
      assert.equal(dom.filmsFrames[5].offsetTop, dom.filmsFrames[3].offsetTop, '索引 5 应与索引 3 同处第 2 行');
    } finally {
      works.destroy();
    }
  });

  // 2. 真实浏览器 CSS Grid 轨道查询：筛选后仅剩 3 张可见卡片，2 列拓宽为 3 列时也能准确挪到第 3 张卡片之后
  withDomEnv(
    ({ doc, resizeObservers }) => {
      const dom = createWorksDom(doc, { sheetCols: 2, filmsCols: 2 });
      const anim = createAnimationMocks();
      const works = initWorks(dom.root, { gsap: anim.gsap, Flip: anim.Flip, ScrollTrigger: anim.ScrollTrigger });

      try {
        const sheetRO = resizeObservers.find((ro) => ro.observed.has(dom.sheet));
        assert.ok(sheetRO);

        // 筛选 ink：仅索引 0、2、4 可见
        dom.chips.ink.click();
        dom.sheetFrames[0].querySelector('.wk-link').click();
        const host = dom.sheetFrames[2].nextElementSibling;
        assert.ok(host && host.classList.contains('wk-screen-row'), '2 列筛选态下放映台应插在第 2 张可见卡片（索引 2）后');

        dom.sheet._cols = 3;
        sheetRO.trigger();
        assert.ok(dom.sheetFrames[4].nextElementSibling === host, '3 列筛选态下放映台应挪到第 3 张可见卡片（索引 4）后');
        assert.equal(dom.sheetFrames[4].offsetTop, dom.sheetFrames[0].offsetTop, '索引 4 应与索引 0 同处第 1 行');
      } finally {
        works.destroy();
      }
    },
    {
      computedStyle: (el) => ({
        scrollPaddingLeft: '0',
        gridTemplateColumns: el && el._cols ? Array(el._cols).fill('240px').join(' ') : 'none',
      }),
    },
  );
});

test('画风家族筛选将后续网格分组纳入 Flip 平滑位移，且不误关该组已开放映台', () => {
  withDomEnv(({ doc }) => {
    const dom = createWorksDom(doc, { sheetCols: 3, filmsCols: 3 });
    const anim = createAnimationMocks();
    const works = initWorks(dom.root, { gsap: anim.gsap, Flip: anim.Flip, ScrollTrigger: anim.ScrollTrigger });

    try {
      // 先在发布会网格中展开一部片子
      dom.filmsFrames[0].querySelector('.wk-link').click();
      const filmsHost = dom.filmsFrames[2].nextElementSibling;
      assert.ok(filmsHost && filmsHost.classList.contains('wk-screen-row'));

      // 筛选主印样画风家族
      anim.clearCalls();
      dom.chips.ink.click();

      assert.equal(anim.calls.flipGetState.length, 1, '切换画风筛选应采集 Flip 状态');
      const stateTargets = anim.calls.flipGetState[0];
      assert.ok(stateTargets.includes(dom.stripGroup), '筛选 Flip 应包含胶片条分组');
      assert.ok(stateTargets.includes(dom.filmsGroup), '筛选 Flip 应包含 .wk-group--films 分组');
      assert.ok(stateTargets.includes(dom.note), '筛选 Flip 应包含末尾注释');

      const fromTargets = anim.calls.flipFrom[0].opts.targets;
      assert.ok(fromTargets.includes(dom.filmsGroup), 'Flip.from 目标应包含 .wk-group--films 分组');
      assert.equal(filmsHost.parentNode, dom.filmsSheet, '筛选主印样不应误关 .wk-group--films 正在放映的片子');

      // 再验证主印样中打开的放映台在筛选时仍会被正常收起（ink 下可见格为 0、2、4，行尾为 4）
      dom.sheetFrames[0].querySelector('.wk-link').click();
      const sheetHost = dom.sheetFrames[4].nextElementSibling;
      assert.ok(sheetHost && sheetHost.classList.contains('wk-screen-row'));
      dom.chips.paper.click();
      assert.equal(sheetHost.parentNode, null, '筛选主印样时应关闭主印样内已展开的放映台');
    } finally {
      works.destroy();
    }
  });
});

test('主印样与胶片条原有交互保持不变', () => {
  withDomEnv(({ doc, resizeObservers }) => {
    const dom = createWorksDom(doc, { sheetCols: 3, filmsCols: 3 });
    const anim = createAnimationMocks();
    const works = initWorks(dom.root, { gsap: anim.gsap, Flip: anim.Flip, ScrollTrigger: anim.ScrollTrigger });

    try {
      // 1. 主印样：同行切同位、跨行重排、缩放跟行尾
      dom.sheetFrames[0].querySelector('.wk-link').click();
      const sheetHost = dom.sheetFrames[2].nextElementSibling;
      assert.ok(sheetHost && sheetHost.classList.contains('wk-screen-row'));
      assert.ok(anim.calls.flipGetState[0].includes(dom.sheetFrames[3]));
      assert.ok(anim.calls.flipGetState[0].includes(dom.stripGroup));
      assert.ok(anim.calls.flipGetState[0].includes(dom.filmsGroup));

      anim.clearCalls();
      dom.sheetFrames[1].querySelector('.wk-link').click();
      assert.equal(anim.calls.flipFrom.length, 0, '主印样同行切换不触发 Flip');

      dom.sheet._cols = 2;
      const sheetRO = resizeObservers.find((ro) => ro.observed.has(dom.sheet));
      assert.ok(sheetRO);
      sheetRO.trigger();
      assert.equal(dom.sheetFrames[1].nextElementSibling, sheetHost, '主印样缩窄列数后放映台应挪到新行尾');

      dom.sheet._cols = 3;
      anim.clearCalls();
      dom.sheetFrames[4].querySelector('.wk-link').click();
      assert.equal(anim.calls.flipFrom.length, 1, '主印样跨行切换应触发 Flip');
      assert.equal(dom.sheetFrames[5].nextElementSibling, sheetHost);

      // 2. 胶片条：同条内切换保持同位，host 位于 .wk-strip 后
      anim.clearCalls();
      dom.stripFrames[0].querySelector('.wk-link').click();
      const stripHost = dom.strip.nextElementSibling;
      assert.ok(stripHost && stripHost.classList.contains('wk-screen-row--strip'));
      assert.equal(stripHost.tagName, 'DIV');
      assert.equal(sheetHost.parentNode, null, '切到胶片条后主印样放映台应已移除');
      assert.equal(anim.calls.flipGetState[0].includes(dom.stripFrames[1]), false, '胶片条不把条内格子加入推开列表');
      assert.ok(anim.calls.flipGetState[0].includes(dom.filmsGroup), '胶片条展开应推开后续网格分组');

      anim.clearCalls();
      dom.stripFrames[1].querySelector('.wk-link').click();
      assert.equal(anim.calls.flipFrom.length, 0, '同条胶片内切换保持同位不触发 Flip');
      assert.equal(dom.strip.nextElementSibling, stripHost);
    } finally {
      works.destroy();
    }
  });
});

test('仅有网格作品组且无主印样时仍注册 ResizeObserver 并正常工作', () => {
  withDomEnv(({ doc, resizeObservers }) => {
    const dom = createWorksDom(doc, { includeSheet: false, includeStrip: false, includeFilms: true, filmsCols: 3 });
    const anim = createAnimationMocks();
    const works = initWorks(dom.root, { gsap: anim.gsap, Flip: anim.Flip, ScrollTrigger: anim.ScrollTrigger });

    try {
      const sheetRO = resizeObservers.find((ro) => ro.observed.has(dom.filmsSheet));
      assert.ok(sheetRO, '无主印样时仍应为 .wk-group--films .wk-sheet 创建 ResizeObserver');

      dom.filmsFrames[1].querySelector('.wk-link').click();
      const host = dom.filmsFrames[2].nextElementSibling;
      assert.ok(host && host.classList.contains('wk-screen-row'));

      dom.filmsSheet._cols = 2;
      sheetRO.trigger();
      assert.equal(dom.filmsFrames[1].nextElementSibling, host, '缩窄列数后放映台应挪到新行尾');
    } finally {
      works.destroy();
    }
  });
});
