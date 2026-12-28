const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const gui = require('../../webdav-src/gui.js');

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'webdav-v2-')); }
function v1Users() {
  return [
    { username: 'Eric', password: 'p1', token: { access_token: 'a1', refresh_token: 'r1', expires_in: 3600 }, huawei: { user: { displayName: 'Eric' } }, customField: { keep: true } },
    { username: 'alice', password: 'p2', token: { access_token: 'a2' }, accessMode: 'readwrite' }
  ];
}

test('v1 array migrates to v2 with timestamp snapshot and atomic write', () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'users.json');
    fs.writeFileSync(file, JSON.stringify(v1Users(), null, 2));
    const store = new gui.ConfigStore(file);
    store.load();
    assert.equal(store.version, 2);
    assert.equal(store.migratedFrom, 1);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.version, 2);
    assert.equal(saved.users.length, 2);
    assert.equal(saved.users[0].customField.keep, true);
    assert.equal(saved.users[1].accessMode, 'readwrite');
    assert.ok(store.lastSnapshot && fs.existsSync(store.lastSnapshot));
    assert.equal(JSON.parse(fs.readFileSync(store.lastSnapshot, 'utf8')).length, 2);
    assert.equal(fs.existsSync(file + '.tmp'), false);
    // 再次加载不应重复迁移
    const again = new gui.ConfigStore(file);
    again.load();
    assert.equal(again.migratedFrom, null);
    assert.equal(again.users.length, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('v2 object round-trips and preserves unknown fields', () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'users.json');
    const store = new gui.ConfigStore(file);
    store.load();
    store.save(v1Users());
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.version, 2);
    assert.equal(saved.users[0].customField.keep, true);
    const reopened = new gui.ConfigStore(file);
    reopened.load();
    assert.equal(reopened.version, 2);
    assert.equal(reopened.users[1].accessMode, 'readwrite');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('future version is read-only and never overwritten', () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'users.json');
    const raw = JSON.stringify({ version: 9, users: v1Users() }, null, 2);
    fs.writeFileSync(file, raw);
    const store = new gui.ConfigStore(file);
    store.load();
    assert.equal(store.readOnly, true);
    assert.throws(() => store.save(v1Users()), /更高版本/);
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('corrupt JSON throws and leaves original file untouched', () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'users.json');
    fs.writeFileSync(file, '{bad');
    const store = new gui.ConfigStore(file);
    assert.throws(() => store.load(), /解析失败/);
    assert.equal(fs.readFileSync(file, 'utf8'), '{bad');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('export writes v2 wrapper and import accepts v1 array and v2 object', () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'users.json');
    const store = new gui.ConfigStore(file);
    store.load();
    store.save(v1Users());
    const exported = JSON.parse(store.exportText());
    assert.equal(exported.version, 2);
    assert.equal(exported.users.length, 2);
    assert.ok(exported.exportedAt);
    // 导入 v1 数组
    const importedV1 = store.importText(JSON.stringify([v1Users()[0]]));
    assert.equal(importedV1.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, 2);
    // 导入 v2 对象
    const importedV2 = store.importText(JSON.stringify({ version: 2, users: v1Users() }));
    assert.equal(importedV2.length, 2);
    // 未知未来版本拒绝
    assert.throws(() => store.importText(JSON.stringify({ version: 9, users: [] })), /更高版本/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('config snapshots are listed and can be restored with a pre-restore snapshot', () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'users.json');
    const store = new gui.ConfigStore(file);
    store.load();
    store.save(v1Users());
    const snapshot = store.createSnapshot('pre-import');
    assert.ok(snapshot);
    // 空账号与损坏备份不进入恢复列表
    const emptyBackup = 'users.json.20261226-010101.bak';
    const brokenBackup = 'users.json.20261226-010102.bak';
    fs.writeFileSync(path.join(dir, emptyBackup), JSON.stringify({ version: 2, users: [] }, null, 2));
    fs.writeFileSync(path.join(dir, brokenBackup), '{broken', 'utf8');
    store.save([v1Users()[0]]);
    const backups = store.listBackups();
    assert.ok(!backups.some(b => b.name === emptyBackup));
    assert.ok(!backups.some(b => b.name === brokenBackup));
    const item = backups.find(b => b.name === snapshot);
    assert.ok(item);
    assert.equal(item.valid, true);
    assert.equal(item.userCount, 2);
    assert.equal(item.kind, 'snapshot');
    assert.ok(backups.every(b => b.valid && b.userCount > 0));
    assert.ok(backups.some(b => b.name === 'users.json.bak' && b.kind === 'rolling'));
    const restored = store.restoreBackup(snapshot);
    assert.equal(restored.count, 2);
    assert.ok(restored.preRestore && fs.existsSync(path.join(dir, restored.preRestore)));
    assert.notEqual(restored.preRestore, snapshot);
    const again = store.createSnapshot('pre-import');
    assert.ok(again && again !== snapshot);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.users.length, 2);
    assert.equal(saved.meta.restoredFrom, snapshot);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('config snapshots keep only the latest five backups', () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'users.json');
    const store = new gui.ConfigStore(file);
    store.load();
    store.save(v1Users());
    for (let i = 0; i < 6; i += 1) {
      store.save([v1Users()[i % 2]]);
      store.createSnapshot('pre-import');
    }
    const backups = store.listBackups();
    assert.equal(backups.length, 5);
    const snapshots = fs.readdirSync(dir).filter(name => name.startsWith('users.json.') && name.endsWith('.bak'));
    assert.ok(snapshots.length <= 5);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('restore backup rejects unsafe names and can recover from a future-version read-only config', () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'users.json');
    fs.writeFileSync(file, JSON.stringify({ version: 9, users: v1Users() }, null, 2));
    const store = new gui.ConfigStore(file);
    store.load();
    assert.equal(store.readOnly, true);
    assert.throws(() => store.restoreBackup('../users.json'), /无效/);
    const backupName = 'users.json.20261226-010203.bak';
    fs.writeFileSync(path.join(dir, backupName), JSON.stringify(v1Users(), null, 2));
    const restored = store.restoreBackup(backupName);
    assert.equal(restored.count, 2);
    assert.equal(store.readOnly, false);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.version, 2);
    assert.equal(saved.users.length, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
