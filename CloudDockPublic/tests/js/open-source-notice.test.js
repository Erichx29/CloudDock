const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');

test('6.1.1 完整开源许可声明随包提供且含全文', () => {
  const p = path.join(ROOT, 'entry/src/main/resources/rawfile/OPEN_SOURCE_NOTICE.txt');
  assert.ok(fs.existsSync(p), 'rawfile/OPEN_SOURCE_NOTICE.txt 存在');
  const text = fs.readFileSync(p, 'utf8');
  assert.ok(text.length > 50000, '声明包含完整条款（>50KB）');
  assert.match(text, /OPEN SOURCE SOFTWARE NOTICE/);
  assert.match(text, /Warranty Disclaimer/);
  assert.match(text, /GNU AFFERO GENERAL PUBLIC LICENSE/);
  assert.match(text, /FULL LICENSE TEXT: MIT License/);
  assert.match(text, /FULL LICENSE TEXT: ISC License/);
  assert.match(text, /FULL LICENSE TEXT: The Unlicense/);
  assert.match(text, /FULL LICENSE TEXT: BSD 3-Clause/);
  assert.match(text, /FULL LICENSE TEXT: Blue Oak Model License 1\.0\.0/);
  assert.equal((text.match(/^Software: /gm) || []).length, 77, '主程序 + 74 个依赖 + Node.js runtime + OpenSSL');
  const asset = path.join(ROOT, 'webdav-src/webui/assets/OPEN_SOURCE_NOTICE.txt');
  assert.equal(fs.readFileSync(asset, 'utf8'), text, '后端静态声明与前端一致');
});

test('6.1.1 后端关于页脚本时序与致谢 GitHub 图标顺序', () => {
  const html = fs.readFileSync(path.join(ROOT, 'webdav-src/views/index.html'), 'utf8');
  assert.ok(html.trimEnd().endsWith('{{{footer}}}'), 'footer 在 licenseModal 之后');
  const iAck = html.indexOf('{{advanced_ack}}</span>');
  const iSvg = html.indexOf('class="about-icon"', iAck);
  const iLink = html.indexOf('id="ackLink"');
  assert.ok(iAck > 0 && iAck < iSvg && iSvg < iLink, '致谢 → GitHub 图标 → 仓库地址');
  assert.match(html, /<pre id="licenseModalBody"/);
  const js = fs.readFileSync(path.join(ROOT, 'webdav-src/webui/js/app.js'), 'utf8');
  assert.match(js, /fetch\('\/static\/assets\/OPEN_SOURCE_NOTICE\.txt'\)/);
  assert.match(js, /function setupAbout\(/);
});

test('6.1.1 docs 仅包含面向用户的文档', () => {
  const files = fs.readdirSync(path.join(ROOT, 'docs')).sort();
  assert.deepEqual(files, ['使用说明.md', '功能与版本说明.md', '开源许可与致谢.md', '用户协议.md', '隐私政策.md']);
  for (const f of files) {
    const text = fs.readFileSync(path.join(ROOT, 'docs', f), 'utf8');
    assert.ok(!text.includes('hvigor') && !text.includes('AGC 协议托管'), f + ' 无开发者术语');
  }
});
