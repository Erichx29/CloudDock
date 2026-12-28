const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const features = require('../../webdav-src/lib/features.js');

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webdav-features-'));
  return { dir, file: path.join(dir, 'features.json') };
}

test('features defaults expose only implemented capabilities and all are enabled', () => {
  const { dir, file } = tmpFile();
  try {
    const f = features.initFeatures(file);
    assert.equal(f.recycleBin, true);
    assert.equal(f.favorite, true);
    assert.equal(f.readonlyAccounts, true);
    assert.equal(f.storageAnalysis, true);
    assert.deepEqual(Object.keys(f).sort(), ['favorite', 'readonlyAccounts', 'recycleBin', 'storageAnalysis']);
    assert.equal(Object.prototype.hasOwnProperty.call(f, 'batch'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(f, 'auditLog'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(f, 'search'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(f, 'historyVersions'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(f, 'share'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('features cannot be disabled and old persisted false values are ignored', () => {
  const { dir, file } = tmpFile();
  try {
    fs.writeFileSync(file, JSON.stringify({ recycleBin: false, favorite: false }), 'utf8');
    const loaded = features.initFeatures(file);
    assert.equal(loaded.recycleBin, true);
    assert.equal(loaded.favorite, true);
    assert.equal(features.isEnabled('recycleBin'), true);
    assert.equal(features.setFeature('recycleBin', false).recycleBin, true);
    assert.equal(features.isEnabled('recycleBin'), true);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.recycleBin, true);
    assert.equal(features.updateFeatures({ favorite: false }).favorite, true);
    assert.equal(features.isEnabled('favorite'), true);
    assert.throws(() => features.setFeature('notAFeature', true), /未知功能开关/);
    assert.throws(() => features.setFeature('search', false), /未知功能开关/);
    assert.throws(() => features.setFeature('batch', false), /未知功能开关/);
    assert.throws(() => features.setFeature('auditLog', false), /未知功能开关/);
    assert.throws(() => features.setFeature('historyVersions', true), /未知功能开关/);
    assert.throws(() => features.setFeature('share', true), /未知功能开关/);
    assert.equal(features.isEnabled('search'), false);
    assert.equal(features.isEnabled('notAFeature'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
