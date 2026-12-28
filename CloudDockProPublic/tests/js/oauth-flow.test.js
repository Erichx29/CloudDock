const test = require('node:test');
const assert = require('node:assert/strict');
const flow = require('../../webdav-src/lib/oauth-flow');

test('createAuthUrl embeds a random single-use state', () => {
  flow.reset();
  const url = flow.createAuthUrl(function (s) { return 'https://example.test/authorize?state=' + s; });
  const state = new URL(url).searchParams.get('state');
  assert.ok(state && state.length >= 24);
  assert.equal(flow.consumeState(state), true);
  assert.equal(flow.consumeState(state), false);
});

test('state mismatch is rejected without clearing the pending flow', () => {
  flow.reset();
  const url = flow.createAuthUrl(function (s) { return 'https://example.test/authorize?state=' + s; });
  const state = new URL(url).searchParams.get('state');
  assert.equal(flow.consumeState('wrong-state'), false);
  assert.equal(flow.consumeState(state), true);
});

test('separate flows produce different states', () => {
  flow.reset();
  const a = new URL(flow.createAuthUrl(function (s) { return 'https://example.test/?state=' + s; })).searchParams.get('state');
  const b = new URL(flow.createAuthUrl(function (s) { return 'https://example.test/?state=' + s; })).searchParams.get('state');
  assert.notEqual(a, b);
});

test('pending code can be taken only once', () => {
  flow.reset();
  flow.storeResult('CODE123', '');
  const result = flow.takeResult();
  assert.equal(result.code, 'CODE123');
  assert.equal(result.error, '');
  assert.equal(flow.takeResult(), null);
});

test('pending error result is preserved', () => {
  flow.reset();
  flow.storeResult('', 'denied');
  const result = flow.takeResult();
  assert.equal(result.code, '');
  assert.equal(result.error, 'denied');
});
