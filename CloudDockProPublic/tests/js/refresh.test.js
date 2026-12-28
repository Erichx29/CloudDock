const test = require('node:test');
const assert = require('node:assert/strict');
const refresh = require('../../webdav-src/lib/refresh.js');

test('computeNextRunAt applies interval and capped backoff', () => {
  const now = 1766700000000;
  assert.equal(refresh.computeNextRunAt(now, 0, 0), null);
  assert.equal(refresh.computeNextRunAt(now, 60, 0), new Date(now + 60 * 60000).toISOString());
  assert.equal(refresh.computeNextRunAt(now, 60, 2), new Date(now + 120 * 60000).toISOString());
  assert.equal(refresh.computeNextRunAt(now, 60, 9), new Date(now + 240 * 60000).toISOString());
  assert.equal(refresh.computeNextRunAt(now, 10080, 3), new Date(now + 24 * 3600 * 1000).toISOString());
});

test('isRetryableError distinguishes transient and auth errors', () => {
  assert.equal(refresh.isRetryableError('socket hang up'), true);
  assert.equal(refresh.isRetryableError('Refresh timeout after 15000ms'), true);
  assert.equal(refresh.isRetryableError('HTTP 503 server error'), true);
  assert.equal(refresh.isRetryableError('invalid_grant'), false);
  assert.equal(refresh.isRetryableError('refresh token missing'), false);
  assert.equal(refresh.isRetryableError('permission denied'), false);
});

test('refreshSingle reports missing account without network', async () => {
  const res = await refresh.refreshSingle('__missing_user__');
  assert.equal(res.ok, false);
  assert.ok(res.error);
});
