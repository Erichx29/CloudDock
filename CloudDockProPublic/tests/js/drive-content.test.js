const test = require('node:test');
const assert = require('node:assert/strict');
const FS = require('node:fs');
const OS = require('node:os');
const PATH = require('node:path');
const { PassThrough } = require('node:stream');
// 6.0.0：下载缓存隔离到本次测试专属临时目录，避免残留 cache meta 使 saveDownload 命中缓存导致用例不稳定
const TMP_DOWNLOAD_ROOT = FS.mkdtempSync(PATH.join(OS.tmpdir(), 'clouddock-dl-test-'));
process.env.WEBDAV_DOWNLOAD_ROOT = TMP_DOWNLOAD_ROOT;
const driveFs = require('../../webdav-src/lib/drive-fs');
const content = require('../../webdav-src/lib/drive-content');
test.after(() => { try { FS.rmSync(TMP_DOWNLOAD_ROOT, { recursive: true, force: true }); } catch (e) { /* ignore */ } });

function listDownloads() {
  return FS.existsSync(content.DOWNLOAD_ROOT) ? FS.readdirSync(content.DOWNLOAD_ROOT) : [];
}

test('normalizeMime keeps only valid image-like mime tokens', () => {
  assert.equal(content.normalizeMime('Image/JPEG; charset=binary'), 'image/jpeg');
  assert.equal(content.normalizeMime('text/html\nX-Evil: 1'), '');
  assert.equal(content.normalizeMime('not a mime'), '');
  assert.equal(content.normalizeMime(''), '');
});

test('preview kind resolves by mime, extension fallback and text-like detection', () => {
  assert.equal(content.resolvePreviewKind('a.jpg', 'image/jpeg'), 'image');
  assert.equal(content.resolvePreviewKind('a.png', ''), 'image');
  assert.equal(content.resolvePreviewKind('a.svg', ''), 'image');
  assert.equal(content.resolvePreviewKind('clip.mp4', 'video/mp4'), 'video');
  assert.equal(content.resolvePreviewKind('clip.mkv', ''), 'video');
  assert.equal(content.resolvePreviewKind('voice.mp3', ''), 'audio');
  assert.equal(content.resolvePreviewKind('doc.pdf', 'application/pdf'), 'pdf');
  assert.equal(content.resolvePreviewKind('readme.md', ''), 'text');
  assert.equal(content.resolvePreviewKind('notes.txt', 'text/plain'), 'text');
  assert.equal(content.resolvePreviewKind('app.js', 'application/x-javascript'), 'text');
  assert.equal(content.resolvePreviewKind('page.html', 'text/html'), 'text');
  assert.equal(content.resolvePreviewKind('archive.zip', 'application/zip'), 'binary');
  assert.equal(content.resolvePreviewKind('blob.bin', 'application/octet-stream'), 'binary');
});

test('inline content-type is safe: html/script never served as executable html', () => {
  assert.equal(content.inlineContentType('page.html', 'text/html'), 'text/plain; charset=utf-8');
  assert.equal(content.inlineContentType('x.js', 'application/javascript'), 'text/plain; charset=utf-8');
  assert.equal(content.inlineContentType('a.svg', 'image/svg+xml'), 'image/svg+xml');
  assert.equal(content.inlineContentType('a.jpg', 'image/jpeg'), 'image/jpeg');
  assert.equal(content.inlineContentType('v.mp4', 'video/mp4'), 'video/mp4');
  assert.equal(content.inlineContentType('s.mp3', 'audio/mpeg'), 'audio/mpeg');
  assert.equal(content.inlineContentType('d.pdf', 'application/pdf'), 'application/pdf');
  assert.equal(content.inlineContentType('archive.zip', 'application/zip'), '');
  assert.equal(content.inlineContentType('app.exe', 'application/octet-stream'), '');
});

test('download mime falls back to filename then octet-stream', () => {
  assert.equal(content.resolveDownloadMime('a.zip', 'application/zip'), 'application/zip');
  assert.equal(content.resolveDownloadMime('a.pdf', ''), 'application/pdf');
  assert.equal(content.resolveDownloadMime('a.unknown', ''), 'application/octet-stream');
});

test('content-disposition encodes UTF-8 names and strips header injection', () => {
  const inline = content.buildContentDisposition('inline', 'photo.jpg');
  assert.equal(inline.startsWith('inline; filename="photo.jpg"'), true);
  const att = content.buildContentDisposition('attachment', '测试 文档.txt');
  assert.equal(att.startsWith('attachment; filename="'), true);
  assert.equal(att.includes("filename*=UTF-8''%E6%B5%8B%E8%AF%95%20%E6%96%87%E6%A1%A3.txt"), true);
  const evil = content.buildContentDisposition('attachment', 'a\r\nSet-Cookie: x=1".txt');
  assert.equal(/[\r\n]/.test(evil), false);
  assert.equal(evil.includes('Set-Cookie: x=1"'), false);
  assert.equal(content.buildContentDisposition('attachment', '').startsWith('attachment; filename="download"'), true);
});

test('safeFileName strips traversal and illegal chars while keeping extension', () => {
  assert.equal(content.safeFileName('../../etc/passwd'), 'passwd');
  assert.equal(content.safeFileName('..hidden'), 'hidden');
  assert.equal(content.safeFileName('dir/sub\\evil.txt'), 'evil.txt');
  assert.equal(content.safeFileName('a<b>c:d|e?f*g.txt'), 'a_b_c_d_e_f_g.txt');
  assert.equal(content.safeFileName('中文 报告.pdf'), '中文 报告.pdf');
  assert.equal(content.safeFileName(''), 'download');
  assert.equal(content.safeFileName('. .'), 'download');
  const long = content.safeFileName('x'.repeat(300) + '.txt');
  assert.equal(long.length <= 100, true);
  assert.equal(long.endsWith('.txt'), true);
});

test('saveDownload streams to sandbox downloads and prune removes stale dirs', async () => {
  const original = driveFs.downloadAsStream;
  const list = listDownloads();
  try {
    driveFs.downloadAsStream = async () => {
      const s = new PassThrough();
      process.nextTick(() => { s.end('STREAMED-FILE-BYTES'); });
      return s;
    };
    const saved = await content.saveDownload('tester', 'file_1', '../../报告 v1.pdf');
    assert.equal(saved.name, '报告 v1.pdf');
    assert.equal(saved.path.startsWith(content.DOWNLOAD_ROOT + PATH.sep), true);
    assert.equal(saved.size, Buffer.byteLength('STREAMED-FILE-BYTES'));
    assert.equal(FS.readFileSync(saved.path, 'utf8'), 'STREAMED-FILE-BYTES');
    // stale directory cleanup
    const stale = PATH.join(content.DOWNLOAD_ROOT, 'stale-old');
    FS.mkdirSync(stale, { recursive: true });
    const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    FS.utimesSync(stale, old, old);
    const removed = content.pruneDownloads();
    assert.equal(removed >= 1, true);
    assert.equal(FS.existsSync(stale), false);
    assert.equal(FS.existsSync(saved.path), true);
  } finally {
    driveFs.downloadAsStream = original;
    for (const name of listDownloads()) {
      if (list.indexOf(name) === -1) FS.rmSync(PATH.join(content.DOWNLOAD_ROOT, name), { recursive: true, force: true });
    }
  }
});

test('saveDownload rejects when upstream stream errors', async () => {
  const original = driveFs.downloadAsStream;
  const before = listDownloads();
  try {
    driveFs.downloadAsStream = async () => {
      const s = new PassThrough();
      process.nextTick(() => s.destroy(new Error('stream broken')));
      return s;
    };
    await assert.rejects(() => content.saveDownload('tester', 'file_1', 'a.txt'), /stream broken/);
  } finally {
    driveFs.downloadAsStream = original;
    for (const name of listDownloads()) {
      if (before.indexOf(name) === -1) FS.rmSync(PATH.join(content.DOWNLOAD_ROOT, name), { recursive: true, force: true });
    }
  }
});
