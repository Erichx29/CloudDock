const test = require('node:test');
const assert = require('node:assert/strict');
const gui = require('../../webdav-src/gui.js');

test('escapeHtml escapes all HTML metacharacters', () => {
  assert.equal(gui.escapeHtml('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  assert.equal(gui.escapeHtml(null), '');
});

test('renderLoginPage renders error block only when error is provided', () => {
  const plain = gui.renderLoginPage('');
  assert.ok(plain.includes('<!DOCTYPE html>'));
  assert.equal(plain.includes('class="err"'), false);
  const err = gui.renderLoginPage('<script>alert(1)</script>');
  assert.ok(err.includes('class="err"'));
  assert.ok(err.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.equal(err.includes('<script>alert(1)</script>'), false);
});
