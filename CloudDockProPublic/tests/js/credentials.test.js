/* 6.0.3 公开版：无内置凭据、BYO 默认开启，用户凭据以 0600 沙箱文件保存 */
const test = require('node:test');
const assert = require('node:assert/strict');
const FS = require('node:fs');
const OS = require('node:os');
const PATH = require('node:path');

const tmpDir = FS.mkdtempSync(PATH.join(OS.tmpdir(), 'clouddock-byo-'));
const credFile = PATH.join(tmpDir, 'oauth-credentials.json');
process.env.WEBDAV_OAUTH_CREDENTIALS_FILE = credFile;
process.env.CLOUDDOCK_PUBLIC_EDITION = '1';
delete process.env.CLOUDDOCK_BYO_CREDENTIALS;
delete process.env.WEBDAV_BYO_CREDENTIALS;
delete process.env.WEBDAV_CLIENT_ID;
delete process.env.WEBDAV_CLIENT_SECRET;

const credentials = require('../../webdav-src/lib/credentials');

const SAMPLE = {
  clientId: '99998888',
  clientSecret: '0123456789abcdef0123456789abcdef',
  redirectUri: 'http://127.0.0.1:53682/'
};

test('公开版无内置凭据且 BYO 默认开启，配置前状态为 none', () => {
  const status = credentials.adminStatus();
  assert.equal(status.enabled, true);
  assert.equal(status.configured, false);
  assert.equal(status.source, 'none');
  assert.equal(status.builtinAvailable, false);
  assert.equal(credentials.BUILTIN.clientId, '');
  assert.equal(credentials.BUILTIN.clientSecret, '');
  assert.equal(credentials.getCredentials(), null);
  assert.throws(() => credentials.buildAuthorizeUrl('state'), /OAuth credentials not configured/i);
});

test('公开版 BYO 保存 0600 沙箱文件、保留空 secret、校验 redirect 并重置', () => {
  const saved = credentials.saveByoCredentials(SAMPLE);
  assert.equal(saved.source, 'file');
  assert.equal(saved.configured, true);
  assert.equal(saved.hasFile, true);
  assert.equal(saved.clientId, SAMPLE.clientId);
  assert.equal(JSON.stringify(saved).includes(SAMPLE.clientSecret), false);
  assert.equal(FS.statSync(credFile).mode & 0o777, 0o600);
  assert.equal(credentials.getCredentials().clientSecret, SAMPLE.clientSecret);

  const updated = credentials.saveByoCredentials({ clientId: '88887777', redirectUri: SAMPLE.redirectUri });
  assert.equal(updated.clientId, '88887777');
  assert.equal(credentials.getCredentials().clientSecret, SAMPLE.clientSecret);

  const before = FS.readFileSync(credFile, 'utf8');
  assert.throws(() => credentials.saveByoCredentials({ clientId: '1', clientSecret: 'abcdefgh', redirectUri: 'https://evil.example.com/cb' }));
  assert.equal(FS.readFileSync(credFile, 'utf8'), before);

  const cleared = credentials.resetByoCredentials();
  assert.equal(cleared.hasFile, false);
  assert.equal(cleared.source, 'none');
  assert.equal(FS.existsSync(credFile), false);
});

test.after(() => {
  FS.rmSync(tmpDir, { recursive: true, force: true });
});
