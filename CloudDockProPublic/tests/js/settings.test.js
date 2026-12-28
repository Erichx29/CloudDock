const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const settings = require('../../webdav-src/lib/settings.js');

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webdav-settings-'));
  return { dir, file: path.join(dir, 'webdav-settings.json') };
}

test('settings default to auto refresh off and persist intervals', () => {
  const { dir, file } = tmpFile();
  try {
    const s = settings.initSettings(file);
    assert.equal(s.refreshIntervalMinutes, 0);
    assert.equal(s.tokenExpiringThresholdHours, 24);
    const next = settings.updateSettings({ refreshIntervalMinutes: 360, tokenExpiringThresholdHours: 500 });
    assert.equal(next.refreshIntervalMinutes, 360);
    assert.equal(next.tokenExpiringThresholdHours, 168);
    const reloaded = settings.initSettings(file);
    assert.equal(reloaded.refreshIntervalMinutes, 360);
    assert.equal(reloaded.tokenExpiringThresholdHours, 168);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('settings reject invalid refresh intervals', () => {
  const { dir, file } = tmpFile();
  try {
    settings.initSettings(file);
    assert.throws(() => settings.updateSettings({ refreshIntervalMinutes: 5 }), /刷新间隔/);
    assert.throws(() => settings.updateSettings({ refreshIntervalMinutes: 20000 }), /刷新间隔/);
    assert.throws(() => settings.updateSettings('bad'), /设置参数无效/);
    assert.equal(settings.getSettings().refreshIntervalMinutes, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('settings default to 1900/lan/compat and persist optional network and password policy', () => {
  const { dir, file } = tmpFile();
  try {
    const s = settings.initSettings(file);
    assert.equal(s.webdavPort, 1900);
    assert.equal(s.listenMode, 'lan');
    assert.equal(s.passwordPolicy, 'compat');
    const next = settings.updateSettings({ webdavPort: 1901, listenMode: 'local', passwordPolicy: 'strong' });
    assert.equal(next.webdavPort, 1901);
    assert.equal(next.listenMode, 'local');
    assert.equal(next.passwordPolicy, 'strong');
    const reloaded = settings.initSettings(file);
    assert.equal(reloaded.webdavPort, 1901);
    assert.equal(reloaded.listenMode, 'local');
    assert.equal(reloaded.passwordPolicy, 'strong');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('settings reject invalid WebDAV port, listen mode and password policy', () => {
  const { dir, file } = tmpFile();
  try {
    settings.initSettings(file);
    assert.throws(() => settings.updateSettings({ webdavPort: 3000 }), /3000/);
    assert.throws(() => settings.updateSettings({ webdavPort: 80 }), /1024/);
    assert.throws(() => settings.updateSettings({ listenMode: 'public' }), /监听范围/);
    assert.throws(() => settings.updateSettings({ passwordPolicy: 'weak' }), /密码策略/);
    assert.equal(settings.getSettings().webdavPort, 1900);
    assert.equal(settings.getSettings().listenMode, 'lan');
    assert.equal(settings.getSettings().passwordPolicy, 'compat');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
