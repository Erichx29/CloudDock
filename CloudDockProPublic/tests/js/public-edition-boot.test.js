/* 6.0.1：公开版首次启动回归 —— 无内置凭据且未配置 BYO 时，模块加载不得抛错
 * 背景：huawei.js 顶层曾用 credentials.buildAuthorizeUrl() 生成兼容导出 AUTHORIZE_URL，
 * 公开版清空 BUILTIN 后该方法抛错，导致 Node 子进程加载即退出、原生服务启动失败。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const PATH = require('path');

const LIB = PATH.join(__dirname, '..', '..', 'webdav-src', 'lib');

test('公开版无凭据时加载 huawei.js 与 gui.js 不抛错', () => {
  const saved = {
    public: process.env.CLOUDDOCK_PUBLIC_EDITION,
    byo: process.env.CLOUDDOCK_BYO_CREDENTIALS,
    cid: process.env.WEBDAV_CLIENT_ID,
    csec: process.env.WEBDAV_CLIENT_SECRET,
    cfile: process.env.WEBDAV_OAUTH_CREDENTIALS_FILE
  };
  try {
    process.env.CLOUDDOCK_PUBLIC_EDITION = '1';
    process.env.CLOUDDOCK_BYO_CREDENTIALS = '1';
    delete process.env.WEBDAV_CLIENT_ID;
    delete process.env.WEBDAV_CLIENT_SECRET;
    process.env.WEBDAV_OAUTH_CREDENTIALS_FILE = PATH.join(__dirname, 'nonexistent-oauth-credentials.json');

    // 清缓存后模拟首次冷启动加载
    for (const key of Object.keys(require.cache)) {
      if (key.indexOf(PATH.join('webdav-src', 'lib')) >= 0 || key.indexOf(PATH.join('webdav-src', 'gui.js')) >= 0) {
        delete require.cache[key];
      }
    }
    const credentials = require(PATH.join(LIB, 'credentials'));
    assert.equal(credentials.isPublicEdition(), true);
    assert.equal(credentials.getCredentials(), null);
    assert.equal(credentials.hasCredentials(), false);
    assert.equal(credentials.source(), 'none');

    const huawei = require(PATH.join(LIB, 'huawei'));
    assert.equal(huawei.AUTHORIZE_URL, '');
    assert.equal(typeof huawei.buildAuthorizeUrl, 'function');
    assert.throws(() => huawei.buildAuthorizeUrl('state'), /OAuth credentials not configured/i);

    const gui = require(PATH.join(__dirname, '..', '..', 'webdav-src', 'gui.js'));
    assert.equal(typeof gui.startServer, 'function');
  } finally {
    for (const k of ['public', 'byo', 'cid', 'csec', 'cfile']) {
      const envKey = {
        public: 'CLOUDDOCK_PUBLIC_EDITION',
        byo: 'CLOUDDOCK_BYO_CREDENTIALS',
        cid: 'WEBDAV_CLIENT_ID',
        csec: 'WEBDAV_CLIENT_SECRET',
        cfile: 'WEBDAV_OAUTH_CREDENTIALS_FILE'
      }[k];
      if (saved[k] === undefined) delete process.env[envKey];
      else process.env[envKey] = saved[k];
    }
    for (const key of Object.keys(require.cache)) {
      if (key.indexOf(PATH.join('webdav-src', 'lib')) >= 0 || key.indexOf(PATH.join('webdav-src', 'gui.js')) >= 0) {
        delete require.cache[key];
      }
    }
  }
});
