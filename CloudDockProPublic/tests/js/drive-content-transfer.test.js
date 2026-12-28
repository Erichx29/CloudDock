const test = require('node:test');
const assert = require('node:assert/strict');
const FS = require('node:fs');
const OS = require('node:os');
const PATH = require('node:path');
const { Readable } = require('node:stream');
// isolate download root from other test processes sharing webdav-src/downloads
process.env.WEBDAV_DOWNLOAD_ROOT = FS.mkdtempSync(PATH.join(OS.tmpdir(), 'clouddock-transfer-'));
const driveFs = require('../../webdav-src/lib/drive-fs');
const content = require('../../webdav-src/lib/drive-content');

const origDownload = driveFs.downloadAsStream;
const origInfo = driveFs.getFileInfoById;

function cleanup(...usernames) {
  for (const u of usernames) {
    try { FS.rmSync(content.cacheDirFor(u, 'f'), { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
}

function mockStream(statusCode, payload) {
  const stream = Readable.from(payload);
  stream.statusCode = statusCode;
  stream.headers = {};
  return stream;
}

test('small download writes cache dir, persists meta and is reused within TTL', async () => {
  cleanup('transfer_small');
  const files = new Map();
  const sizes = new Map();
  driveFs.downloadAsStream = async (username, fileId, range) => {
    files.set(range || 'full', (files.get(range || 'full') || 0) + 1);
    const buf = Buffer.from('0123456789');
    return mockStream(200, [buf]);
  };
  driveFs.getFileInfoById = async () => ({ size: 10, editedTime: '2026-12-27T00:00:00Z' });
  const first = await content.saveDownload('transfer_small', 'f', 'a b.txt');
  assert.equal(first.name, 'a b.txt');
  assert.equal(first.cached, false);
  assert.equal(first.chunks, 1);
  assert.equal(first.size, 10);
  assert.equal(FS.readFileSync(first.path, 'utf8'), '0123456789');
  assert.ok(first.path.startsWith(content.DOWNLOAD_ROOT));
  const metaPath = require('node:path').join(require('node:path').dirname(first.path), 'meta.json');
  assert.equal(JSON.parse(FS.readFileSync(metaPath, 'utf8')).editedTime, '2026-12-27T00:00:00Z');
  assert.equal(files.get('full'), 1);
  const second = await content.saveDownload('transfer_small', 'f', 'renamed-request.txt');
  assert.equal(second.cached, true);
  assert.equal(second.chunks, 0);
  assert.equal(second.path, first.path);
  assert.equal(files.get('full'), 1);
  // remote editedTime changes -> cache invalidated and re-downloaded
  driveFs.getFileInfoById = async () => ({ size: 10, editedTime: '2026-12-27T01:00:00Z' });
  const third = await content.saveDownload('transfer_small', 'f', 'a b.txt');
  assert.equal(third.cached, false);
  assert.equal(files.get('full'), 2);
  cleanup('transfer_small');
});

test('large file downloads via parallel Range chunks and caches result', async () => {
  cleanup('transfer_big');
  const size = content.PARALLEL_THRESHOLD_BYTES + 1024;
  const big = Buffer.alloc(size);
  for (let i = 0; i < size; i++) big[i] = i & 0xff;
  const ranges = [];
  driveFs.downloadAsStream = async (username, fileId, range) => {
    ranges.push(range);
    const m = /^bytes=(\d+)-(\d+)$/.exec(String(range || ''));
    if (!m) throw new Error('unexpected non-range request');
    const s = parseInt(m[1], 10);
    const e = parseInt(m[2], 10);
    const chunk = big.subarray(s, e + 1);
    const stream = Readable.from([Buffer.from(chunk)]);
    stream.statusCode = 206;
    stream.headers = { 'content-range': 'bytes ' + s + '-' + e + '/' + size };
    return stream;
  };
  driveFs.getFileInfoById = async () => ({ size, editedTime: '2026-12-27T02:00:00Z' });
  const saved = await content.saveDownload('transfer_big', 'f', 'video.mp4');
  assert.equal(saved.cached, false);
  assert.ok(saved.chunks >= 2, 'expected parallel chunks, got ' + saved.chunks);
  assert.equal(ranges.length, saved.chunks);
  assert.ok(ranges.every(r => /^bytes=\d+-\d+$/.test(r)));
  assert.equal(saved.size, size);
  assert.equal(Buffer.compare(FS.readFileSync(saved.path), big), 0);
  const again = await content.saveDownload('transfer_big', 'f', 'video.mp4');
  assert.equal(again.cached, true);
  assert.equal(ranges.length, saved.chunks);
  cleanup('transfer_big');
});

test('parallel download falls back to single stream when upstream ignores Range', async () => {
  cleanup('transfer_fallback');
  const size = content.PARALLEL_THRESHOLD_BYTES + 512;
  const big = Buffer.alloc(size, 0x5a);
  const calls = [];
  driveFs.downloadAsStream = async (username, fileId, range) => {
    calls.push(range || 'full');
    if (range) {
      const m = /^bytes=(\d+)-(\d+)$/.exec(range);
      const s = parseInt(m[1], 10);
      const e = parseInt(m[2], 10);
      const stream = Readable.from([Buffer.from(big.subarray(s, e + 1))]);
      stream.statusCode = 200; // upstream ignored Range
      stream.headers = {};
      return stream;
    }
    return mockStream(200, [Buffer.from(big)]);
  };
  driveFs.getFileInfoById = async () => ({ size, editedTime: '2026-12-27T03:00:00Z' });
  const saved = await content.saveDownload('transfer_fallback', 'f', 'clip.mp4');
  assert.equal(saved.cached, false);
  assert.equal(saved.chunks, 1);
  assert.ok(calls.includes('full'));
  assert.equal(Buffer.compare(FS.readFileSync(saved.path), big), 0);
  cleanup('transfer_fallback');
});

test('parallel chunk failure discards partial file and falls back cleanly', async () => {
  cleanup('transfer_retry');
  const size = content.PARALLEL_THRESHOLD_BYTES + 256;
  const big = Buffer.alloc(size, 0x33);
  let fullCalls = 0;
  let rangeCalls = 0;
  driveFs.downloadAsStream = async (username, fileId, range) => {
    if (!range) {
      fullCalls += 1;
      return mockStream(200, [Buffer.from(big)]);
    }
    rangeCalls += 1;
    if (rangeCalls === 2) {
      const bad = new Readable({
        read() { this.destroy(new Error('chunk network error')); }
      });
      bad.statusCode = 206;
      bad.headers = {};
      return bad;
    }
    const m = /^bytes=(\d+)-(\d+)$/.exec(range);
    const s = parseInt(m[1], 10);
    const e = parseInt(m[2], 10);
    const stream = Readable.from([Buffer.from(big.subarray(s, e + 1))]);
    stream.statusCode = 206;
    stream.headers = {};
    return stream;
  };
  driveFs.getFileInfoById = async () => ({ size, editedTime: '2026-12-27T04:00:00Z' });
  const saved = await content.saveDownload('transfer_retry', 'f', 'fail.mp4');
  assert.equal(saved.chunks, 1);
  assert.equal(saved.cached, false);
  assert.equal(fullCalls, 1);
  assert.equal(Buffer.compare(FS.readFileSync(saved.path), big), 0);
  cleanup('transfer_retry');
});

test('cache dir is deterministic per username and fileId', () => {
  const a = content.cacheDirFor('alice', 'file1');
  const b = content.cacheDirFor('alice', 'file1');
  const c = content.cacheDirFor('alice', 'file2');
  const d = content.cacheDirFor('bob', 'file1');
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.notEqual(a, d);
  assert.ok(a.startsWith(content.DOWNLOAD_ROOT));
});

test.after(() => {
  driveFs.downloadAsStream = origDownload;
  driveFs.getFileInfoById = origInfo;
  try { FS.rmSync(process.env.WEBDAV_DOWNLOAD_ROOT, { recursive: true, force: true }); } catch (e) { /* ignore */ }
});
