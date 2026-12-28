const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const huawei = require('../../webdav-src/lib/huawei.js');

function makeIndex(selection) {
  const tree = [{
    username: 'tester',
    root: {
      id: 'root', name: 'root', type: 'folder', children: [
        { id: 'p1', name: 'Photos', type: 'folder', children: [
          { id: 'f1', name: 'inside.jpg', type: 'file', size: 12, mimeType: 'image/jpeg' }
        ] }
      ]
    },
    fileCount: 1, folderCount: 1, totalBytes: 12
  }];
  return {
    version: 1,
    indexes: {
      ['user:' + selection]: {
        selection, usernames: ['tester'], builtAt: '2026-12-26T00:00:00.000Z',
        fileCount: 1, folderCount: 1, totalBytes: 12,
        categories: [{ key: 'image', count: 1, bytes: 12 }],
        largest: [{ id: 'f1', fileName: 'inside.jpg', size: 12 }],
        accounts: [{ username: 'tester', fileCount: 1, folderCount: 1, totalBytes: 12 }],
        errors: [], tree
      }
    }
  };
}

test('persisted storage index loads from disk and supports folder navigation', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webdav-index-'));
  try {
    const file = path.join(dir, 'webdav-index.json');
    fs.writeFileSync(file, JSON.stringify(makeIndex('tester')), 'utf8');
    huawei.initStorageIndex(file);
    const stored = huawei.getStorageIndex('tester');
    assert.ok(stored);
    assert.equal(stored.fileCount, 1);
    const root = huawei.getStorageIndexTree('tester', '/');
    assert.equal(root.path, '/');
    assert.equal(root.entries[0].name, 'Photos');
    assert.equal(root.entries[0].path, '/Photos/');
    const sub = huawei.getStorageIndexTree('tester', '/Photos/');
    assert.equal(sub.path, '/Photos/');
    assert.equal(sub.entries[0].name, 'inside.jpg');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
