const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const gui = require('../../webdav-src/gui.js');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'webdav-config-'));
}

test('normalizeUsername trims and lowercases', () => {
  assert.equal(gui.normalizeUsername('  Eric '), 'eric');
  assert.equal(gui.normalizeUsername(null), '');
});

test('usernameFromUserObject supports strings and field aliases', () => {
  assert.equal(gui.usernameFromUserObject(' Alice '), 'alice');
  assert.equal(gui.usernameFromUserObject({ displayName: 'Bob' }), 'bob');
  assert.equal(gui.usernameFromUserObject({ uid: 'U1' }), 'u1');
  assert.equal(gui.usernameFromUserObject({}), null);
  assert.equal(gui.usernameFromUserObject(null), null);
});

test('normalizeUserConfigList accepts valid entries and preserves fields', () => {
  const out = gui.normalizeUserConfigList([
    { username: ' Eric ', password: 'p1', token: { access_token: 'a1' }, huawei: { x: 1 } }
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].username, 'Eric');
  assert.equal(out[0].password, 'p1');
  assert.equal(out[0].token.access_token, 'a1');
  assert.deepEqual(out[0].huawei, { x: 1 });
});

test('normalizeUserConfigList rejects duplicate usernames case-insensitively', () => {
  assert.throws(() => gui.normalizeUserConfigList([
    { username: 'Eric', password: 'p', token: { access_token: 'a' } },
    { username: 'eric', password: 'p', token: { access_token: 'b' } }
  ]), /用户名重复/);
});

test('normalizeUserConfigList rejects invalid entries', () => {
  assert.throws(() => gui.normalizeUserConfigList({}), /配置格式不正确/);
  assert.throws(() => gui.normalizeUserConfigList([null]), /格式错误/);
  assert.throws(() => gui.normalizeUserConfigList([{ password: 'p', token: { access_token: 'a' } }]), /缺少用户名/);
  assert.throws(() => gui.normalizeUserConfigList([{ username: 'u', token: { access_token: 'a' } }]), /缺少 password/);
  assert.throws(() => gui.normalizeUserConfigList([{ username: 'u', password: 'p', token: {} }]), /缺少有效 token/);
});

test('loadConfigFromFile handles missing, valid, invalid and non-array files', () => {
  const dir = tmpDir();
  try {
    assert.deepEqual(gui.loadConfigFromFile(path.join(dir, 'missing.json')), []);
    const ok = path.join(dir, 'ok.json');
    fs.writeFileSync(ok, JSON.stringify([{ username: 'u' }]));
    assert.deepEqual(gui.loadConfigFromFile(ok), [{ username: 'u' }]);
    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(bad, '{');
    assert.throws(() => gui.loadConfigFromFile(bad));
    const obj = path.join(dir, 'obj.json');
    fs.writeFileSync(obj, '{}');
    assert.throws(() => gui.loadConfigFromFile(obj), /配置格式不正确/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeConfigAtomic writes new file, keeps .bak, and leaves no .tmp', () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'users.json');
    gui.writeConfigAtomic(file, '[1]');
    assert.equal(fs.readFileSync(file, 'utf8'), '[1]');
    assert.equal(fs.existsSync(file + '.bak'), false);
    gui.writeConfigAtomic(file, '[2]');
    assert.equal(fs.readFileSync(file, 'utf8'), '[2]');
    assert.equal(fs.readFileSync(file + '.bak', 'utf8'), '[1]');
    assert.equal(fs.existsSync(file + '.tmp'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeConfigAtomic throws on unwritable target without creating tmp in target dir', () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'missing', 'users.json');
    assert.throws(() => gui.writeConfigAtomic(file, '[]'));
    assert.equal(fs.existsSync(file), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
