const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const webuiPath = path.join(__dirname, '..', '..', 'entry', 'src', 'main', 'ets', 'common', 'WebUi.ets');
const raw = fs.readFileSync(webuiPath, 'utf8');

function extract(name, quote) {
  const re = new RegExp('const ' + name + ": string = " + quote + '([\\s\\S]*?)' + quote + ';');
  const m = raw.match(re);
  assert.ok(m, 'missing ' + name);
  return quote === '`' ? eval('`' + m[1] + '`') : m[1];
}

const template = extract('WEB_I18N_TEMPLATE', '`');
const dict = extract('WEB_I18N_DICT', "'");
const rules = extract('WEB_I18N_RULES', "'");
const subs = extract('WEB_I18N_SUBS', "'");

function buildScript(lang) {
  return template
    .replace('__LANG__', "'" + lang + "'")
    .replace('__DICT__', dict)
    .replace('__RULES__', rules)
    .replace('__SUBS__', subs);
}

function makeDom() {
  class TextNode {
    constructor(value) {
      this.nodeType = 3;
      this.nodeValue = value;
      this.nextSibling = null;
    }
  }
  class Element {
    constructor(tagName, attrs = {}) {
      this.nodeType = 1;
      this.tagName = tagName;
      this.attrs = { ...attrs };
      this.children = [];
      this.nextSibling = null;
    }
    get firstChild() { return this.children[0] || null; }
    hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name); }
    getAttribute(name) { return this.attrs[name]; }
    setAttribute(name, value) { this.attrs[name] = value; }
    append(node) {
      if (this.children.length) this.children[this.children.length - 1].nextSibling = node;
      this.children.push(node);
      node.nextSibling = null;
    }
  }
  const root = new Element('HTML');
  const body = new Element('BODY');
  root.append(body);
  const title = new Element('H1');
  title.append(new TextNode('管理后台登录'));
  body.append(title);
  const input = new Element('INPUT', { placeholder: '密码' });
  body.append(input);
  let alertMessage = null;
  let observer = null;
  class MutationObserver {
    constructor(cb) { this.cb = cb; observer = this; }
    observe() {}
    disconnect() {}
  }
  const window = {
    alert: (m) => { alertMessage = m; },
    MutationObserver,
  };
  const document = { documentElement: root };
  const sandbox = { window, document, MutationObserver, console };
  return {
    root, body, title, input, window, document, sandbox,
    getAlert: () => alertMessage,
    getObserver: () => observer,
    TextNode, Element,
  };
}

test('injected script switches en -> dynamic -> zh -> dynamic -> alert without stale closure', () => {
  const dom = makeDom();
  vm.runInNewContext(buildScript('en'), dom.sandbox);
  assert.equal(dom.title.firstChild.nodeValue, 'Admin Login');
  assert.equal(dom.input.getAttribute('placeholder'), 'Password');
  dom.window.alert('密码错误');
  assert.equal(dom.getAlert(), 'Incorrect password');

  const dyn = new dom.TextNode('登录');
  dom.body.append(dyn);
  dom.getObserver().cb([{ type: 'childList', addedNodes: [dyn] }]);
  assert.equal(dyn.nodeValue, 'Log in');

  vm.runInNewContext(buildScript('zh'), dom.sandbox);
  assert.equal(dom.title.firstChild.nodeValue, '管理后台登录');
  assert.equal(dom.input.getAttribute('placeholder'), '密码');
  assert.equal(dyn.nodeValue, '登录');
  dom.window.alert('密码错误');
  assert.equal(dom.getAlert(), '密码错误');

  const dynZh = new dom.TextNode('密码');
  dom.body.append(dynZh);
  dom.getObserver().cb([{ type: 'childList', addedNodes: [dynZh] }]);
  assert.equal(dynZh.nodeValue, '密码');

  vm.runInNewContext(buildScript('en'), dom.sandbox);
  assert.equal(dyn.nodeValue, 'Log in');
  assert.equal(dynZh.nodeValue, 'Password');
  dom.window.alert('密码错误');
  assert.equal(dom.getAlert(), 'Incorrect password');
});
