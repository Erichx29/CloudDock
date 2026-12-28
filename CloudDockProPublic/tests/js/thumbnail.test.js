const test = require('node:test');
const assert = require('node:assert/strict');
const thumbnail = require('../../webdav-src/lib/thumbnail');
const huawei = require('../../webdav-src/lib/huawei');

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 5, 6, 7, 8]);
const NOT_IMAGE = Buffer.from('{"ok":true}');

function makeService(fetchRaw, options) {
  const clock = { t: 1000 };
  const svc = thumbnail.createThumbnailService({
    fetchRaw,
    now: () => clock.t,
    options: options || {}
  });
  return { svc, clock };
}

test('ok image is sniffed, returned and cached', async () => {
  let calls = 0;
  const { svc } = makeService(async () => {
    calls += 1;
    return { statusCode: 200, headers: { 'content-type': 'image/png' }, buffer: PNG };
  });
  const a = await svc.get('tester', 'file_1');
  assert.equal(a.contentType, 'image/png');
  assert.equal(a.buffer.equals(PNG), true);
  const b = await svc.get('tester', 'file_1');
  assert.equal(b.buffer.equals(PNG), true);
  assert.equal(calls, 1);
  const s = svc.stats();
  assert.equal(s.hits, 1);
  assert.equal(s.misses, 1);
  assert.equal(s.fetches, 1);
  assert.equal(s.entries, 1);
});

test('ttl expiry triggers refetch', async () => {
  let calls = 0;
  const { svc, clock } = makeService(async () => {
    calls += 1;
    return { statusCode: 200, headers: { 'content-type': 'image/jpeg' }, buffer: JPEG };
  }, { ttlMs: 100 });
  await svc.get('tester', 'file_1');
  clock.t += 50;
  await svc.get('tester', 'file_1');
  assert.equal(calls, 1);
  clock.t += 60;
  await svc.get('tester', 'file_1');
  assert.equal(calls, 2);
});

test('non-200 and non-image responses are negative-cached', async () => {
  let calls = 0;
  const { svc, clock } = makeService(async (u, id) => {
    calls += 1;
    if (id === 'missing') return { statusCode: 404, headers: {}, buffer: Buffer.alloc(0) };
    return { statusCode: 200, headers: { 'content-type': 'application/json' }, buffer: NOT_IMAGE };
  }, { negativeTtlMs: 100 });
  assert.equal(await svc.get('tester', 'missing'), null);
  assert.equal(await svc.get('tester', 'missing'), null);
  assert.equal(calls, 1);
  assert.equal(await svc.get('tester', 'not_image'), null);
  assert.equal(calls, 2);
  clock.t += 120;
  await svc.get('tester', 'missing');
  assert.equal(calls, 3);
});

test('missing content-type falls back to magic sniffing', async () => {
  const { svc } = makeService(async () => ({ statusCode: 200, headers: {}, buffer: PNG }));
  const r = await svc.get('tester', 'file_1');
  assert.equal(r.contentType, 'image/png');
  assert.equal(thumbnail.sniffImageType(JPEG), 'image/jpeg');
  assert.equal(thumbnail.normalizeImageType('image/png', NOT_IMAGE), '');
});

test('invalid file ids are rejected before any fetch', async () => {
  let calls = 0;
  const { svc } = makeService(async () => { calls += 1; return { statusCode: 200, headers: {}, buffer: PNG }; });
  assert.equal(thumbnail.isValidFileId(''), false);
  assert.equal(thumbnail.isValidFileId('a/b'), false);
  assert.equal(thumbnail.isValidFileId('a?b'), false);
  assert.equal(thumbnail.isValidFileId('x'.repeat(301)), false);
  assert.equal(thumbnail.isValidFileId('AbC_123-xyz='), true);
  assert.equal(await svc.get('tester', ''), null);
  assert.equal(await svc.get('tester', 'a/b'), null);
  assert.equal(await svc.get('', 'file_1'), null);
  assert.equal(calls, 0);
});

test('lru evicts oldest entries when maxEntries exceeded', async () => {
  let calls = 0;
  const { svc } = makeService(async () => {
    calls += 1;
    return { statusCode: 200, headers: { 'content-type': 'image/png' }, buffer: PNG };
  }, { maxEntries: 2 });
  await svc.get('tester', 'a');
  await svc.get('tester', 'b');
  await svc.get('tester', 'a'); // touch a -> b is oldest
  await svc.get('tester', 'c'); // evicts b
  const s = svc.stats();
  assert.equal(s.entries, 2);
  await svc.get('tester', 'a');
  await svc.get('tester', 'c');
  assert.equal(calls, 3, 'a and c still cached');
  await svc.get('tester', 'b');
  assert.equal(calls, 4, 'b was evicted');
});

test('maxBytes budget evicts old entries', async () => {
  const big = Buffer.concat([PNG, Buffer.alloc(40)]);
  const { svc } = makeService(async () => ({ statusCode: 200, headers: { 'content-type': 'image/png' }, buffer: big }), {
    maxBytes: 100,
    maxItemBytes: 1024
  });
  await svc.get('tester', 'a');
  await svc.get('tester', 'b');
  const s = svc.stats();
  assert.equal(s.entries, 1);
  assert.ok(s.bytes <= 100);
});

test('oversized item is rejected', async () => {
  const { svc } = makeService(async () => ({
    statusCode: 200,
    headers: { 'content-type': 'image/png' },
    buffer: Buffer.concat([PNG, Buffer.alloc(200)])
  }), { maxItemBytes: 50 });
  assert.equal(await svc.get('tester', 'big'), null);
});

test('concurrent requests for same file share one fetch', async () => {
  let calls = 0;
  let resolveFetch;
  const pending = new Promise((r) => { resolveFetch = r; });
  const { svc } = makeService(async () => {
    calls += 1;
    await pending;
    return { statusCode: 200, headers: { 'content-type': 'image/png' }, buffer: PNG };
  });
  const p1 = svc.get('tester', 'file_1');
  const p2 = svc.get('tester', 'file_1');
  assert.equal(calls, 1);
  resolveFetch();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.buffer.equals(PNG), true);
  assert.equal(r2.buffer.equals(PNG), true);
  assert.equal(calls, 1);
});

test('fetch error rejects once then short negative cache suppresses retries', async () => {
  let calls = 0;
  const { svc, clock } = makeService(async () => {
    calls += 1;
    throw new Error('upstream down');
  }, { negativeTtlMs: 100 });
  await assert.rejects(() => svc.get('tester', 'file_1'), /upstream down/);
  assert.equal(svc.stats().errors, 1);
  assert.equal(await svc.get('tester', 'file_1'), null);
  assert.equal(calls, 1);
  clock.t += 120;
  await assert.rejects(() => svc.get('tester', 'file_1'), /upstream down/);
  assert.equal(calls, 2);
});

test('clear by username removes only that user entries', async () => {
  const { svc } = makeService(async () => ({ statusCode: 200, headers: { 'content-type': 'image/png' }, buffer: PNG }));
  await svc.get('alice', 'f1');
  await svc.get('bob', 'f1');
  assert.equal(svc.stats().entries, 2);
  svc.clear('alice');
  assert.equal(svc.stats().entries, 1);
  svc.clear();
  assert.equal(svc.stats().entries, 0);
});

test('huawei exports thumbnail raw fetcher', () => {
  assert.equal(typeof huawei.getThumbnailRaw, 'function');
  assert.equal(typeof huawei.httpsRequestBinary, 'function');
});
