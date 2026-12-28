const test = require('node:test');
const assert = require('node:assert/strict');
const gui = require('../../webdav-src/gui.js');
const credentials = require('../../webdav-src/lib/credentials');

test('buildTokenRefreshPayload builds form body with required fields', () => {
  // 公开版无内置凭据，注入示例凭据进行表单构造校验
  credentials.setCredentials({ clientId: '99998888', clientSecret: '0123456789abcdef0123456789abcdef', redirectUri: 'http://127.0.0.1:53682/' });
  const body = gui.buildTokenRefreshPayload('refresh-123');
  const p = new URLSearchParams(body);
  assert.equal(p.get('grant_type'), 'refresh_token');
  assert.equal(p.get('refresh_token'), 'refresh-123');
  assert.equal(p.get('client_id'), '99998888');
  assert.equal(p.get('client_secret'), '0123456789abcdef0123456789abcdef');
  credentials.clearCredentials();
});

test('safeJsonParse returns success/failure shape', () => {
  const ok = gui.safeJsonParse('{"a":1}');
  assert.equal(ok.success, true);
  assert.deepEqual(ok.data, { a: 1 });
  const bad = gui.safeJsonParse('{');
  assert.equal(bad.success, false);
  assert.ok(bad.error);
});
