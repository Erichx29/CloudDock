/* 6.0.0：HUKS 加密增强（Node 侧 secure-store / keychain-client / config / credentials）单测
 * 用 worker 线程的假文件桥模拟 ArkTS 主进程的 HUKS 加解密（无设备依赖）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const FS = require('fs');
const OS = require('os');
const PATH = require('path');
const { Worker } = require('worker_threads');

const LIB = PATH.join(__dirname, '..', '..', 'webdav-src', 'lib');
const TMP = FS.mkdtempSync(PATH.join(OS.tmpdir(), 'clouddock-huks-'));
const KBC = PATH.join(TMP, '.kbc');
FS.mkdirSync(KBC, { recursive: true });
process.env.WEBDAV_OAUTH_CREDENTIALS_FILE = PATH.join(TMP, 'oauth-credentials.json');

const store = require(PATH.join(LIB, 'secure-store'));
const keychain = require(PATH.join(LIB, 'keychain-client'));
const config = require(PATH.join(LIB, 'config'));
const credentials = require(PATH.join(LIB, 'credentials'));

const worker = new Worker(PATH.join(__dirname, '_fake-kbc-worker.js'), { workerData: { dir: KBC } });

function setHuks(on) {
  if (on) {
    process.env.CLOUDDOCK_STORAGE_MODE = 'huks';
    process.env.CLOUDDOCK_KEYCHAIN_DIR = KBC;
  } else {
    delete process.env.CLOUDDOCK_STORAGE_MODE;
    delete process.env.CLOUDDOCK_KEYCHAIN_DIR;
  }
  process.env.CLOUDDOCK_KEYCHAIN_TIMEOUT_MS = '2000';
}

test.after(async () => {
  setHuks(false);
  await worker.terminate();
  try { FS.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }
});

test('standard 模式：直写明文与 .bak，行为不变', () => {
  setHuks(false);
  const dir = PATH.join(TMP, 'std');
  FS.mkdirSync(dir, { recursive: true });
  const file = PATH.join(dir, 'users.json');
  const v2 = JSON.stringify({ version: 2, users: [{ username: 'u1', password: 'p1', token: { access_token: 'a' } }] });
  store.writeConfigAtomic(file, v2);
  assert.equal(FS.readFileSync(file, 'utf8'), v2);
  assert.equal(store.readText(file), v2);
  store.writeConfigAtomic(file, v2.replace('p1', 'p2'));
  assert.ok(FS.existsSync(file + '.bak'));
  assert.equal(store.isHuksMode(), false);
});

test('HUKS 模式：secure-store 只落盘 .enc，回读一致，备份可读', () => {
  setHuks(true);
  assert.equal(keychain.isEnabled(), true);
  const dir = PATH.join(TMP, 'huks');
  FS.mkdirSync(dir, { recursive: true });
  const file = path(dir, 'users.json');
  const v2 = JSON.stringify({ version: 2, users: [{ username: 'u1', password: 'p1', token: { access_token: 'a' } }] });
  store.writeConfigAtomic(file, v2);
  assert.ok(FS.existsSync(file + '.enc'), 'enc file written');
  assert.ok(!FS.existsSync(file), 'no plaintext users.json');
  assert.ok(FS.readFileSync(file + '.enc', 'utf8').startsWith('CDHTEST1:'), 'boxed content');
  assert.equal(store.readText(file), v2);
  // 第二次写：生成 users.json.bak.enc（密文复制，可被同 kind 解封）
  store.writeConfigAtomic(file, v2.replace('p1', 'p2'));
  assert.ok(FS.existsSync(file + '.bak.enc'), 'enc backup written');
  assert.ok(!FS.existsSync(file + '.bak'), 'no plaintext backup');
  assert.equal(JSON.parse(store.readText(file + '.bak')).users[0].password, 'p1');
  assert.ok(store.readdirLogical(dir).includes('users.json'));
  assert.ok(store.readdirLogical(dir).includes('users.json.bak'));
});

test('HUKS 模式：ConfigStore 完整流程（保存/加载/快照/列表/恢复/明文导出导入）', () => {
  setHuks(true);
  const dir = path(TMP, 'store');
  FS.mkdirSync(dir, { recursive: true });
  const file = path(dir, 'users.json');
  const cs = new config.ConfigStore(file);
  cs.load();
  assert.deepEqual(cs.users, []);
  cs.save([{ username: 'alice', password: 'pw1', token: { access_token: 'at1' } }]);
  assert.ok(FS.existsSync(file + '.enc'));
  assert.ok(!FS.existsSync(file));
  const cs2 = new config.ConfigStore(file);
  cs2.load();
  assert.equal(cs2.users.length, 1);
  assert.equal(cs2.users[0].username, 'alice');
  // 导出始终明文
  const exported = cs2.exportText();
  assert.ok(exported.includes('"alice"'));
  assert.ok(exported.includes('at1'));
  assert.equal(JSON.parse(exported).users.length, 1);
  // 快照 + 列表 + 恢复
  const snap = cs2.createSnapshot('tag1');
  assert.ok(snap && snap.endsWith('.bak'));
  assert.ok(FS.existsSync(file + '.' + snap.split('.')[1] + '.bak.enc') || FS.existsSync(PATH.join(dir, snap + '.enc')));
  const backups = cs2.listBackups();
  assert.ok(backups.length >= 1);
  assert.equal(backups[0].valid, true);
  assert.equal(backups[0].userCount, 1);
  cs2.save([{ username: 'bob', password: 'pw2', token: { access_token: 'at2' } }]);
  const restored = cs2.restoreBackup(snap);
  assert.equal(restored.count, 1);
  assert.equal(cs2.users[0].username, 'alice');
  // 导入明文（模拟用户粘贴 users.json）后仍加密落盘
  cs2.importText(JSON.stringify({ version: 2, users: [{ username: 'carol', password: 'pw3', token: { access_token: 'at3' } }] }));
  assert.equal(cs2.users[0].username, 'carol');
  assert.ok(FS.readFileSync(file + '.enc', 'utf8').startsWith('CDHTEST1:'));
  assert.ok(!FS.existsSync(file));
});

test('HUKS 模式：密文无法解密 → 以空配置启动并锁定保存；导入明文可恢复', () => {
  setHuks(true);
  const dir = path(TMP, 'broken');
  FS.mkdirSync(dir, { recursive: true });
  const file = path(dir, 'users.json');
  FS.writeFileSync(file + '.enc', 'BROKEN-BOX', 'utf8');
  const cs = new config.ConfigStore(file);
  cs.load();
  assert.deepEqual(cs.users, []);
  assert.equal(cs.huksError, 'decrypt_failed');
  assert.throws(() => cs.save([{ username: 'x', password: 'y', token: { access_token: 'z' } }]), /无法解密/);
  assert.ok(FS.existsSync(file + '.enc'), 'encrypted file kept');
  assert.equal(FS.readFileSync(file + '.enc', 'utf8'), 'BROKEN-BOX');
  // 恢复路径：清除锁定 → 明文导入覆盖（原密文先备份为 .bak.enc）
  cs.clearHuksError();
  cs.save([{ username: 'recovered', password: 'pw', token: { access_token: 'at' } }]);
  assert.ok(FS.readFileSync(file + '.enc', 'utf8').startsWith('CDHTEST1:'));
  assert.equal(JSON.parse(store.readText(file)).users[0].username, 'recovered');
});

test('HUKS 模式：桥目录无响应 → keychain_timeout（不回退明文）', () => {
  setHuks(true);
  process.env.CLOUDDOCK_KEYCHAIN_TIMEOUT_MS = '150';
  const dir = path(TMP, 'timeout');
  FS.mkdirSync(dir, { recursive: true });
  process.env.CLOUDDOCK_KEYCHAIN_DIR = path(TMP, 'kbc-empty');
  FS.mkdirSync(process.env.CLOUDDOCK_KEYCHAIN_DIR, { recursive: true });
  const file = path(dir, 'users.json');
  assert.throws(() => store.writeConfigAtomic(file, '{"version":2,"users":[]}'), (e) => e.code === 'keychain_timeout');
  assert.ok(!FS.existsSync(file) && !FS.existsSync(file + '.enc'), 'nothing written on bridge timeout');
  FS.writeFileSync(file + '.enc', 'CDHTEST1:AAAA', 'utf8');
  assert.throws(() => store.readText(file), (e) => e.code === 'keychain_timeout' || e.code === 'keychain_unavailable');
  process.env.CLOUDDOCK_KEYCHAIN_DIR = KBC;
  process.env.CLOUDDOCK_KEYCHAIN_TIMEOUT_MS = '2000';
});

test('HUKS 模式：BYO oauth-credentials.json 落盘为 .enc，状态不回显 secret，清除后删除', () => {
  setHuks(true);
  process.env.CLOUDDOCK_BYO_CREDENTIALS = '1';
  delete process.env.CLOUDDOCK_PUBLIC_EDITION;
  credentials.resetByoCredentials();
  assert.equal(credentials.adminStatus().hasFile, false);
  const st = credentials.saveByoCredentials({
    clientId: '123456789', clientSecret: 'secret-value-123'
  });
  assert.equal(st.configured, true);
  assert.equal(st.hasFile, true);
  assert.equal(Object.prototype.hasOwnProperty.call(st, 'clientSecret'), false);
  assert.ok(!JSON.stringify(st).includes('secret-value-123'));
  assert.ok(FS.existsSync(process.env.WEBDAV_OAUTH_CREDENTIALS_FILE + '.enc'));
  assert.ok(!FS.existsSync(process.env.WEBDAV_OAUTH_CREDENTIALS_FILE));
  // 空 secret 沿用旧值（加密文件里也能读回）
  const st2 = credentials.saveByoCredentials({ clientId: '123456789' });
  assert.equal(st2.configured, true);
  credentials.resetByoCredentials();
  assert.ok(!FS.existsSync(process.env.WEBDAV_OAUTH_CREDENTIALS_FILE + '.enc'));
  delete process.env.CLOUDDOCK_BYO_CREDENTIALS;
});

test('公开版模式：源码已清空内置凭据、BYO 默认开启、builtinAvailable=false', () => {
  setHuks(false);
  process.env.CLOUDDOCK_PUBLIC_EDITION = '1';
  credentials.clearCredentials();
  assert.equal(credentials.isPublicEdition(), true);
  assert.equal(credentials.isByoEnabled(), true);
  assert.equal(credentials.getCredentials(), null);
  assert.equal(credentials.adminStatus().builtinAvailable, false);
  delete process.env.CLOUDDOCK_PUBLIC_EDITION;
  assert.equal(credentials.isPublicEdition(), false);
  assert.equal(credentials.getCredentials(), null, '公开版无内置凭据');
});

test('6.0.3 HUKS 模式发现残留明文：自愈补加密为 .enc 并删明文，延续账号状态', () => {
  setHuks(true);
  const dir = PATH.join(TMP, 'heal');
  FS.mkdirSync(dir, { recursive: true });
  const file = path(dir, 'users.json');
  const v2 = JSON.stringify({ version: 2, users: [{ username: 'u-heal', password: 'p1', token: { access_token: 'tok' } }] });
  // 模拟切换竞态后只留下明文、无 .enc
  FS.writeFileSync(file, v2, { mode: 0o600 });
  assert.equal(FS.existsSync(file + '.enc'), false);
  const got = store.readText(file);
  assert.equal(got, v2);
  assert.equal(FS.existsSync(file + '.enc'), true, '明文已自动补加密为 .enc');
  assert.equal(FS.existsSync(file), false, '明文已自动删除');
  assert.equal(store.readText(file), v2, '再次读取延续账号状态');
});

test('6.0.3 HUKS 模式密文已存在但残留明文：删除明文残片并读密文', () => {
  setHuks(true);
  const dir = PATH.join(TMP, 'heal2');
  FS.mkdirSync(dir, { recursive: true });
  const file = path(dir, 'users.json');
  const v2 = JSON.stringify({ version: 2, users: [{ username: 'u-enc', password: 'p2' }] });
  store.writeTextAtomic(file, v2);
  // 旧进程竞态写回了一份过期明文
  FS.writeFileSync(file, '{"version":2,"users":[]}', { mode: 0o600 });
  assert.equal(store.readText(file), v2, '以密文为准');
  assert.equal(FS.existsSync(file), false, '明文残片已清理');
});

function path(dir, name) { return PATH.join(dir, name); }
