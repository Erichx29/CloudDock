const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

process.env.OAUTH_CALLBACK_PORT = '53998';
const listener = require('../../webdav-src/lib/oauth-listener');
const flow = require('../../webdav-src/lib/oauth-flow');

function request(path, method) {
  return new Promise(function (resolve, reject) {
    const req = http.request({
      host: '127.0.0.1',
      port: listener.LISTEN_PORT,
      path: path,
      method: method || 'GET'
    }, function (res) {
      res.resume();
      res.on('end', function () {
        resolve({ status: res.statusCode, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

test('loopback listener validates state, stores code once and redirects to admin home', async () => {
  flow.reset();
  const started = await listener.startListener(3010);
  assert.equal(started.ok, true);
  try {
    const authUrl = flow.createAuthUrl(function (s) { return 'https://x.test/?state=' + s; });
    const state = new URL(authUrl).searchParams.get('state');

    const ok = await request('/?code=CODE-1&state=' + state);
    assert.equal(ok.status, 302);
    assert.equal(ok.headers.location, 'http://127.0.0.1:3010/');
    assert.equal(ok.headers['cache-control'], 'no-store');
    const pending = flow.takeResult();
    assert.equal(pending.code, 'CODE-1');

    // Replaying the consumed state is rejected and does not store a code
    const replay = await request('/?code=CODE-2&state=' + state);
    assert.equal(replay.status, 302);
    assert.equal(replay.headers.location, 'http://127.0.0.1:3010/?oauth_error=state');
    assert.equal(flow.takeResult(), null);

    // Missing or forged state is also rejected
    const forged = await request('/?code=CODE-3');
    assert.equal(forged.status, 302);
    assert.equal(forged.headers.location, 'http://127.0.0.1:3010/?oauth_error=state');

    // User denied: state is valid, error is recorded for the admin page
    const pendingState = flow.createAuthUrl(function (s) { return 'https://x.test/?state=' + s; });
    const deniedState = new URL(pendingState).searchParams.get('state');
    const denied = await request('/?error=access_denied&state=' + deniedState);
    assert.equal(denied.status, 302);
    assert.equal(denied.headers.location, 'http://127.0.0.1:3010/');
    assert.equal(flow.takeResult().error, 'denied');

    const unknownPath = await request('/other');
    assert.equal(unknownPath.status, 404);
    const post = await request('/', 'POST');
    assert.equal(post.status, 405);
  } finally {
    await listener.stopListener();
  }
});
