const test = require('node:test');
const assert = require('node:assert/strict');
const gui = require('../../webdav-src/gui.js');

let server;
let base;

function cookieFrom(res) {
  const raw = res.headers.get('set-cookie') || '';
  return raw.split(';')[0];
}

function csrfFromHtml(html) {
  const m = html.match(/name="_csrf" value="([^"]+)"/);
  return m ? m[1] : '';
}

function metaCsrf(html) {
  const m = html.match(/<meta name="csrf-token" content="([^"]*)"/);
  return m ? m[1] : '';
}

async function loginToken() {
  const res = await fetch(base + '/login');
  const html = await res.text();
  return { cookie: cookieFrom(res), csrf: csrfFromHtml(html) };
}

test.before(async () => {
  await new Promise((resolve) => {
    server = gui.adminApp.listen(0, '127.0.0.1', () => {
      base = 'http://127.0.0.1:' + server.address().port;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('unauthenticated API redirects to login', async () => {
  const res = await fetch(base + '/api/status', { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login');
});

test('login page is reachable without session and carries security headers', async () => {
  const res = await fetch(base + '/login');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('登录'));
  assert.ok(html.includes('name="_csrf"'));
  assert.ok((res.headers.get('content-security-policy') || '').includes("script-src 'self'"));
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('wrong password shows error and does not set session', async () => {
  const t = await loginToken();
  const res = await fetch(base + '/login', {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Cookie': t.cookie,
      'Origin': base
    },
    body: new URLSearchParams({ password: 'wrong-password', _csrf: t.csrf })
  });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('密码错误'));
  assert.equal(res.headers.get('location'), null);
});

test('login rejects missing csrf token', async () => {
  const t = await loginToken();
  const res = await fetch(base + '/login', {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Cookie': t.cookie, 'Origin': base },
    body: new URLSearchParams({ password: gui.ADMIN_PASSWORD })
  });
  assert.equal(res.status, 403);
});

test('correct password logs in and grants API access', async () => {
  const t = await loginToken();
  const login = await fetch(base + '/login', {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Cookie': t.cookie,
      'Origin': base
    },
    body: new URLSearchParams({ password: gui.ADMIN_PASSWORD, _csrf: t.csrf })
  });
  assert.equal(login.status, 302);
  assert.equal(login.headers.get('location'), '/');
  const cookie = cookieFrom(login) || t.cookie;
  assert.ok(cookie.startsWith('connect.sid='));

  const page = await fetch(base + '/', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  const html = await page.text();
  const csrf = metaCsrf(html);
  assert.ok(csrf.length > 0);

  const status = await fetch(base + '/api/status', { headers: { Cookie: cookie } });
  assert.equal(status.status, 200);
  assert.deepEqual(await status.json(), { running: false, storageMode: 'standard', configUnavailable: false });

  const noCsrf = await fetch(base + '/api/add-user', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Origin': base },
    body: JSON.stringify({})
  });
  assert.equal(noCsrf.status, 403);
  assert.equal((await noCsrf.json()).code, 'csrf');

  const bad = await fetch(base + '/api/add-user', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Origin': base, 'X-CSRF-Token': csrf },
    body: JSON.stringify({})
  });
  assert.equal(bad.status, 400);
  const badJson = await bad.json();
  assert.ok(badJson.error);
  assert.equal(badJson.ok, false);

  const backups = await fetch(base + '/api/config/backups', { headers: { Cookie: cookie } });
  assert.equal(backups.status, 200);
  const backupsJson = await backups.json();
  assert.equal(backupsJson.ok, true);
  assert.ok(Array.isArray(backupsJson.backups));
  const badRestore = await fetch(base + '/api/config/backups/restore', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Origin': base, 'X-CSRF-Token': csrf },
    body: JSON.stringify({ name: '../users.json' })
  });
  assert.equal(badRestore.status, 400);
  assert.equal((await badRestore.json()).code, 'invalid_backup');

  const logout = await fetch(base + '/logout', {
    method: 'POST',
    redirect: 'manual',
    headers: { Cookie: cookie, 'Origin': base, 'X-CSRF-Token': csrf }
  });
  assert.equal(logout.status, 302);
  assert.equal(logout.headers.get('location'), '/login');

  const afterLogout = await fetch(base + '/api/status', { redirect: 'manual', headers: { Cookie: cookie } });
  assert.equal(afterLogout.status, 302);
  assert.equal(afterLogout.headers.get('location'), '/login');
});

test('login accepts native WebView requests without Origin or with Origin null', async () => {
  for (const origin of [undefined, 'null']) {
    const t = await loginToken();
    const headers = {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Cookie': t.cookie
    };
    if (origin !== undefined) {
      headers.Origin = origin;
    }
    const res = await fetch(base + '/login', {
      method: 'POST',
      redirect: 'manual',
      headers,
      body: new URLSearchParams({ password: gui.ADMIN_PASSWORD, _csrf: t.csrf })
    });
    assert.equal(res.status, 302, 'origin=' + String(origin));
    assert.equal(res.headers.get('location'), '/');
  }
});

test('login rejects cross-site Origin', async () => {
  const t = await loginToken();
  const res = await fetch(base + '/login', {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Cookie': t.cookie,
      'Origin': 'http://evil.example'
    },
    body: new URLSearchParams({ password: gui.ADMIN_PASSWORD, _csrf: t.csrf })
  });
  assert.equal(res.status, 403);
});

test('login page renders eye icons and language switch button', async () => {
  const res = await fetch(base + '/login');
  const html = await res.text();
  assert.ok(html.includes('id="togglePassword"'));
  assert.ok(html.includes('class="eye-icon eye-open"'));
  assert.ok(html.includes('class="eye-icon eye-off"'));
  assert.ok(html.includes('id="loginLangSwitch"'));
  assert.ok(html.includes('data-next-lang="en"'));
});

test('server-rendered pages use external assets and i18n', async () => {
  const zh = await fetch(base + '/login?lang=zh');
  const zhHtml = await zh.text();
  assert.ok(zhHtml.includes('/static/css/tokens.css'));
  assert.ok(zhHtml.includes('/static/js/app.js'));
  assert.equal(zhHtml.includes('<style'), false);
  const en = await fetch(base + '/login?lang=en');
  const enHtml = await en.text();
  assert.ok(enHtml.includes('Admin Login'));
  assert.ok(enHtml.includes('name="_csrf"'));
  assert.ok(enHtml.includes('id="loginLangSwitch"'));
});

test('rendered pages have no unresolved placeholders in zh/en', async () => {
  for (const lang of ['zh', 'en']) {
    const login = await fetch(base + '/login?lang=' + lang);
    const loginHtml = await login.text();
    assert.equal(loginHtml.includes('{{'), false, 'login placeholder lang=' + lang);

    const t = await loginToken();
    const res = await fetch(base + '/login', {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Cookie': t.cookie, 'Origin': base },
      body: new URLSearchParams({ password: gui.ADMIN_PASSWORD, _csrf: t.csrf })
    });
    const cookie = cookieFrom(res) || t.cookie;
    const page = await fetch(base + '/?lang=' + lang, { headers: { Cookie: cookie } });
    const html = await page.text();
    assert.equal(html.includes('{{'), false, 'admin placeholder lang=' + lang);
    assert.ok(html.includes('data-theme='));
    assert.ok(html.includes('id="adminLangSwitch"'));
    assert.ok(html.includes('id="toggleAddPassword"'));
  }
});

test('admin modal hidden class overrides flex display', async () => {
  const res = await fetch(base + '/static/css/app.css');
  const css = await res.text();
  assert.match(css, /\.modal\.hidden\s*\{[^}]*display:\s*none/);
});

test('admin page uses account/config tabs, grouped config actions and clarified advanced card', async () => {
  const t = await loginToken();
  const res = await fetch(base + '/login', {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Cookie': t.cookie,
      'Origin': base
    },
    body: new URLSearchParams({ password: gui.ADMIN_PASSWORD, _csrf: t.csrf })
  });
  const cookie = cookieFrom(res) || t.cookie;
  const page = await fetch(base + '/', { headers: { Cookie: cookie } });
  const html = await page.text();
  assert.ok(html.includes('id="toolsTabs"'));
  assert.ok(html.includes('class="segmented"'));
  assert.ok(html.includes('id="addPanel"'));
  assert.ok(html.includes('id="configPanel"'));
  assert.ok(html.includes('id="backupsList"'));
  assert.ok(html.includes('class="config-actions"'));

  const css = await (await fetch(base + '/static/css/app.css')).text();
  assert.match(css, /\.hidden\s*\{[^}]*display:\s*none\s*!important/);
  assert.match(css, /\.config-actions\s*\{[^}]*margin-top/);
  assert.match(css, /\.segmented\s*\{/);
  const tokens = await (await fetch(base + '/static/css/tokens.css')).text();
  assert.match(tokens, /--strength-medium:\s*#E0A100/);
  assert.ok(!/--strength-medium:\s*#C62828/.test(tokens));

  const app = await (await fetch(base + '/static/js/app.js')).text();
  assert.ok(app.includes('function setupTabs()'));
  assert.ok(app.includes('advanced_backups_hide'));
  assert.ok(app.includes('ring.style.strokeDashoffset'));
  assert.ok(app.includes('backup_restore_confirm_desc'));
  assert.ok(!/\.ring-value\s*\{[^}]*stroke-dashoffset:\s*263\.89/.test(css));
});
