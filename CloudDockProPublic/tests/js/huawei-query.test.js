const test = require('node:test');
const assert = require('node:assert/strict');
const huawei = require('../../webdav-src/lib/huawei.js');

test('buildSearchQuery escapes quotes and joins filters with and', () => {
  const q = huawei.buildSearchQuery("a'b", { folderOnly: true, favorite: true, from: '2026-01-01T00:00:00Z', to: '2026-01-31T23:59:59Z' });
  assert.ok(q.includes("fileName contains 'a\\'b'"));
  assert.ok(q.includes("mimeType='application/vnd.huawei-apps.folder'"));
  assert.ok(q.includes('favorite=true'));
  assert.ok(q.includes("editedTime >= '2026-01-01T00:00:00Z'"));
  assert.ok(q.includes("editedTime <= '2026-01-31T23:59:59Z'"));
  assert.ok(q.includes('recycled=false'));
  assert.equal(q.split(' and ').length, 6);
});

test('buildSearchQuery supports favorite-only and mime filters', () => {
  assert.equal(huawei.buildSearchQuery('', { favorite: true }), 'favorite=true and recycled=false');
  assert.equal(huawei.buildSearchQuery('', { mime: 'image/jpeg' }), "mimeType='image/jpeg' and recycled=false");
  assert.equal(huawei.buildSearchQuery('', { fileOnly: true }), "mimeType!='application/vnd.huawei-apps.folder' and recycled=false");
});

test('matchesSearchName keeps only filenames containing the keyword', () => {
  assert.equal(huawei.matchesSearchName({ fileName: 'episode-01.mp4' }, 'ep'), true);
  assert.equal(huawei.matchesSearchName({ fileName: 'EP_notes.docx' }, 'ep'), true);
  assert.equal(huawei.matchesSearchName({ fileName: 'e297de2cf170267effa2cf1a60c3098.jpg' }, 'ep'), false);
  assert.equal(huawei.matchesSearchName({ fileName: 'anything.bin' }, ''), true);
});
