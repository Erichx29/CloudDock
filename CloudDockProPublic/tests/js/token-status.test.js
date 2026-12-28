const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('../../webdav-src/lib/token-status.js');

const NOW = 1766700000000;

test('tokenStatus classifies valid, expiring, expired, error and unknown', () => {
  assert.equal(ts.tokenStatus({ token: { access_token: 'a' }, tokenMeta: { expiresAt: NOW + 48 * 3600 * 1000 } }, NOW, 24).status, 'valid');
  assert.equal(ts.tokenStatus({ token: { access_token: 'a' }, tokenMeta: { expiresAt: NOW + 2 * 3600 * 1000 } }, NOW, 24).status, 'expiring');
  assert.equal(ts.tokenStatus({ token: { access_token: 'a' }, tokenMeta: { expiresAt: NOW - 1 } }, NOW, 24).status, 'expired');
  assert.equal(ts.tokenStatus({ token: { access_token: 'a' }, tokenMeta: { expiresAt: NOW + 48 * 3600 * 1000, lastError: 'x', failCount: 1 } }, NOW, 24).status, 'error');
  assert.equal(ts.tokenStatus({ token: { access_token: 'a' } }, NOW, 24).status, 'unknown');
  assert.equal(ts.tokenStatus({}, NOW, 24).status, 'expired');
});

test('summarizeTokenStatuses counts attention states and total', () => {
  const users = [
    { token: { access_token: 'a' }, tokenMeta: { expiresAt: NOW + 48 * 3600 * 1000 } },
    { token: { access_token: 'b' }, tokenMeta: { expiresAt: NOW + 3600 * 1000 } },
    { token: { access_token: 'c' }, tokenMeta: { expiresAt: NOW - 1 } },
    { token: { access_token: 'd' }, tokenMeta: { expiresAt: NOW + 48 * 3600 * 1000, lastError: 'fail', failCount: 1 } },
    { token: { access_token: 'e' } }
  ];
  const s = ts.summarizeTokenStatuses(users, NOW, 24);
  assert.equal(s.total, 5);
  assert.equal(s.valid, 1);
  assert.equal(s.expiring, 1);
  assert.equal(s.expired, 1);
  assert.equal(s.error, 1);
  assert.equal(s.unknown, 1);
  assert.equal(s.needsAttention, 3);
});

test('short-lived tokens use half-lifetime as warning threshold so refresh hides banner', () => {
  const fresh = ts.tokenStatus({ token: { access_token: 'a', expires_in: 3600 }, tokenMeta: { expiresAt: NOW + 3600 * 1000, expiresIn: 3600 } }, NOW, 24);
  assert.equal(fresh.status, 'valid');
  assert.equal(fresh.thresholdHours, 0.5);
  const soon = ts.tokenStatus({ token: { access_token: 'a', expires_in: 3600 }, tokenMeta: { expiresAt: NOW + 20 * 60 * 1000, expiresIn: 3600 } }, NOW, 24);
  assert.equal(soon.status, 'expiring');
});

test('sanitizeTokenError redacts credentials and truncates', () => {
  const out = ts.sanitizeTokenError('Refresh failed access_token=secret123 Bearer abc.def ' + 'x'.repeat(400));
  assert.equal(out.includes('secret123'), false);
  assert.equal(out.includes('abc.def'), false);
  assert.ok(out.length <= 240);
});
