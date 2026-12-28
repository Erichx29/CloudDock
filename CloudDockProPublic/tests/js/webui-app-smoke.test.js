/* 5.3.2 回归守门：用最小 DOM 桩加载管理页三段脚本（api.js / ui-utils.js / app.js），
 * 触发 initAdmin()，确保拆分后不存在 ReferenceError 之类的启动即瘫痪问题。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const FS = require('node:fs');
const PATH = require('node:path');
const VM = require('node:vm');

function makeElement(id) {
  return {
    id: id || '', value: '', textContent: '', innerHTML: '', type: 'text', disabled: false, checked: false,
    style: {}, dataset: {}, children: [], className: '', href: '', download: '',
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, removeEventListener() {}, appendChild(c) { this.children.push(c); return c; },
    removeChild() {}, setAttribute() {}, getAttribute() { return null; }, removeAttribute() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    focus() {}, blur() {}, click() {}, select() {}, scrollIntoView() {}, closest() { return null; },
    insertBefore() {}, getBoundingClientRect() { return { top: 0, left: 0, width: 0, height: 0 }; }
  };
}

function buildSandbox() {
  const els = {};
  const store = {};
  const document = {
    documentElement: { getAttribute() { return 'zh'; }, setAttribute() {} },
    body: makeElement('body'),
    getElementById(id) { return els[id] || (els[id] = makeElement(id)); },
    querySelector(sel) { return /csrf-token/.test(sel) ? { getAttribute() { return 'test-csrf'; } } : null; },
    querySelectorAll() { return []; },
    createElement(tag) { return makeElement('created-' + tag); },
    addEventListener() {}, removeEventListener() {}, execCommand() { return true; }
  };
  document.body.classList.contains = () => false; // 管理页（非登录页）
  const localStorage = {
    getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem(k, v) { store[k] = String(v); },
    removeItem(k) { delete store[k]; }
  };
  const location = { href: 'http://127.0.0.1:3000/', search: '', pathname: '/', replace() {}, assign() {} };
  const windowObj = {
    document, localStorage, location,
    addEventListener() {}, removeEventListener() {},
    matchMedia() { return { matches: false, addEventListener() {}, addListener() {} }; },
    navigator: { clipboard: { writeText: async () => {} } },
    history: { replaceState() {}, pushState() {} },
    setTimeout() { return 0; }, clearTimeout() {}, setInterval() { return 0; }, clearInterval() {}
  };
  windowObj.window = windowObj;
  function jsonResp(data) {
    return {
      ok: true, status: 200, redirected: false,
      url: 'http://127.0.0.1:3000/api',
      headers: { get(h) { return h === 'content-type' ? 'application/json' : ''; } },
      json: async () => data,
      text: async () => JSON.stringify(data)
    };
  }
  async function fakeFetch(url) {
    const s = String(url);
    if (s.indexOf('/api/i18n') !== -1) return jsonResp({});
    if (s.indexOf('/api/bootstrap') !== -1) {
      return jsonResp({ running: true, users: [], summary: {}, config: {}, version: '6.1.6', features: {}, refreshSettings: {}, webdavSettings: {} });
    }
    if (s.indexOf('/api/summary') !== -1) return jsonResp({ userCount: 0, usedBytes: 0, totalBytes: 0, running: false });
    if (s.indexOf('/api/users') !== -1) return jsonResp([]);
    if (s.indexOf('/api/feature') !== -1) return jsonResp({ ok: true, features: {} });
    if (s.indexOf('/api/oauth/pending') !== -1) return jsonResp({ ok: false });
    return jsonResp({ ok: true });
  }
  return { document, localStorage, location, windowObj, fetch: fakeFetch };
}

test('webui admin scripts boot without runtime errors (split guard)', async () => {
  const jsDir = PATH.join(__dirname, '..', '..', 'webdav-src', 'webui', 'js');
  const errors = [];
  const onRejection = (e) => errors.push(e);
  process.on('unhandledRejection', onRejection);
  try {
    const sb = buildSandbox();
    const sandbox = Object.assign(sb.windowObj, {
      document: sb.document, localStorage: sb.localStorage, location: sb.location,
      fetch: sb.fetch, URL, URLSearchParams, Blob: class {}, console, Promise,
      setTimeout() { return 0; }, clearTimeout() {}, setInterval() { return 0; }, clearInterval() {}
    });
    const ctx = VM.createContext(sandbox);
    for (const f of ['api.js', 'ui-utils.js', 'app.js']) {
      const code = FS.readFileSync(PATH.join(jsDir, f), 'utf8');
      try {
        VM.runInContext(code, ctx, { filename: f });
      } catch (e) {
        errors.push(e);
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  } finally {
    process.removeListener('unhandledRejection', onRejection);
  }
  assert.equal(errors.length, 0, errors.map((e) => e && (e.stack || e.message)).join('\n'));
});
