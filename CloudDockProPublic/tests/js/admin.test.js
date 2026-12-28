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
  assert.ok(!html.includes('本地沙箱 users.json'));
  assert.ok(html.includes('id="advancedListenModeDesc"'));

  const css = await (await fetch(base + '/static/css/app.css')).text();
  assert.match(css, /input,\s*select,\s*textarea\s*\{[^}]*border-radius:\s*var\(--radius-control\)/);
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
  assert.ok(!app.includes('drive_analysis_auto_done'));
  assert.ok(!/\.ring-value\s*\{[^}]*stroke-dashoffset:\s*263\.89/.test(css));
});

test('4.2.0 admin page exposes refresh, drive tools and feature switches', async () => {
  const t = await loginToken();
  const res = await fetch(base + '/login', {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Cookie': t.cookie, 'Origin': base },
    body: new URLSearchParams({ password: gui.ADMIN_PASSWORD, _csrf: t.csrf })
  });
  const cookie = cookieFrom(res) || t.cookie;
  const page = await fetch(base + '/', { headers: { Cookie: cookie } });
  const html = await page.text();
  assert.ok(html.includes('id="tokenBanner"'));
  assert.ok(html.includes('id="tokenBannerClose"'));
  assert.ok(html.includes('id="refreshIntervalSelect"'));
  assert.ok(html.includes('id="refreshProgress"'));
  assert.ok(html.includes('id="driveTabs"'));
  assert.ok(html.includes('id="recycleList"'));
  assert.ok(html.includes('id="searchResults"'));
  assert.ok(html.includes('id="analysisResults"'));
  assert.ok(html.includes('id="analysisProgress"'));
  assert.ok(html.includes('id="analysisTree"'));
  assert.ok(html.includes('id="analysisUpBtn"'));
  assert.ok(html.includes('id="recycleOpenBtn"'));
  assert.ok(html.includes('id="recycleModal"'));
  assert.ok(html.includes('id="favoritesModal"'));
  assert.ok(html.includes('id="favoritesBtn"'));
  assert.ok(html.includes('id="foldersPanel"'));
  assert.ok(html.includes('id="foldersUserSelect"'));
  assert.ok(html.includes('id="foldersBatchBar"'));
  assert.ok(html.includes('id="recyclePager"'));
  assert.ok(html.includes('id="analysisLargestPager"'));
  assert.ok(html.indexOf('id="favoritesBtn"') < html.indexOf('id="recycleOpenBtn"'));
  assert.ok(html.includes('id="favoritesList"'));
  assert.ok(html.includes('id="favoritesUserSelect"'));
  assert.ok(html.includes('id="recycleMsg"'));
  assert.ok(html.includes('id="analysisDonut"'));
  assert.ok(html.includes('id="analysisSummary"'));
  assert.ok(html.includes('id="analysisCategoriesSection"'));
  assert.ok(html.includes('id="analysisTreeSection"'));
  assert.ok(html.includes('id="analysisLargestSection"'));
  assert.ok(html.includes('id="diagnosticsLogToggle"'));
  assert.ok(html.includes('id="searchPager"'));
  assert.ok(html.includes('id="favoritesPager"'));
  assert.ok(html.includes('id="folderTreeCard"'));
  assert.ok(html.indexOf('id="folderTreeCard"') > html.indexOf('id="driveToolsCard"'));
  assert.ok(html.indexOf('id="analysisTreeSection"') > html.indexOf('id="driveToolsCard"'));
  assert.equal(html.includes('id="featuresList"'), false);
  assert.ok(html.includes('id="modalInputWrap"'));
  assert.equal(html.includes('id="batchTargetFolder"'), false);
  assert.equal(html.includes('id="batchMoveBtn"'), false);
  assert.ok(html.includes('id="analysisAutoInfo"'));
  assert.ok(html.includes('id="selectAllBtn"'));
  assert.ok(html.includes('id="analysisProgressTrack"'));
  assert.ok(html.includes('id="cardVisibilityList"'));
  assert.ok(html.includes('id="diagnosticsLog"'));
  assert.ok(html.includes('id="diagnosticsExportBtn"'));
  assert.ok(html.includes('id="restoreCardsBtn"'));
  assert.equal(html.includes('id="batchRestoreBtn"'), false);
  assert.ok(html.includes('id="batchRecycleBtn"'));
  assert.ok(html.includes('id="foldersBatchRecycleBtn"'));

  const css = await (await fetch(base + '/static/css/app.css')).text();
  assert.match(css, /\.segmented-3\s*\{/);
  assert.match(css, /\.token-banner\s*\{/);
  assert.match(css, /\.feature-list\s*\{/);
  assert.match(css, /\.card\.is-collapsed\s*\{/);
  assert.match(css, /\.card-toggle-icon\s*\{/);
  assert.match(css, /\.progress-track\s*\{/);
  assert.match(css, /\.log-view\s*\{/);
  assert.match(css, /\.modal-sheet\s*\{/);
  assert.match(css, /\.analysis-section\s*\{/);
  assert.match(css, /\.donut-svg\s*\{/);
  assert.match(css, /\.favorites-entry-row\s*\{/);
  assert.match(css, /\.drive-tabs-row\s*\{/);
  assert.match(css, /\.pager\s*\{/);
  assert.match(css, /\.analysis-dashboard\s*\{/);
  assert.match(css, /\.analysis-kpi-grid\s*\{/);
  assert.match(css, /\.batch-group\s*\{[^}]*border:\s*0/);
  assert.match(css, /\.recycle-toggle-btn\s*\{/);
  assert.match(css, /\.btn-with-icon\s*\{/);
  const app = await (await fetch(base + '/static/js/app.js')).text();
  assert.ok(app.includes('setupDriveTools'));
  assert.ok(app.includes('/api/users/refresh-all'));
  assert.ok(app.includes('/api/drive/storage-analysis'));
  assert.ok(app.includes('/api/drive/storage-analysis/index'));
  assert.ok(app.includes('/api/drive/storage-analysis/index/tree'));
  assert.ok(app.includes('dismissTokenBanner'));
  assert.ok(app.includes('requireWord'));
  assert.ok(app.includes('setTokenNotice'));
  assert.ok(app.includes('setupCardControls'));
  assert.ok(app.includes('toggleSelectAll'));
  assert.ok(app.includes('setupDiagnostics'));
  assert.ok(app.includes('loadSavedAnalysis'));
  assert.ok(app.includes('syncAnalysisAuto'));
  assert.ok(app.includes('startAnalysisAutoWatch'));
  assert.equal(app.includes('batchMoveBtn'), false);
  assert.ok(app.includes('saveDiagnosticsFile'));
  assert.ok(app.includes('setupSheetModals'));
  assert.ok(app.includes('openRecycleModal'));
  assert.ok(app.includes('openFavoritesModal'));
  assert.ok(app.includes('loadFavorites'));
  assert.ok(app.includes('createHeartIcon'));
  assert.ok(app.includes('createRecycleButton'));
  assert.ok(app.includes('recycleSearchEntry'));
  assert.ok(app.includes('analysisLargestPageSize: 5'));
  assert.ok(app.includes('renderAnalysisDonut'));
  assert.ok(app.includes('toggleDiagnosticsLog'));
  assert.ok(app.includes('renderPager'));
  assert.ok(app.includes('renderSearchPager'));
  assert.ok(app.includes('renderFavoritesPager'));
  assert.ok(app.includes('searchPager'));
  assert.ok(app.includes('favoritesPager'));
  assert.equal(app.includes('renderFeatures'), false);

  const csrf = metaCsrf(html);
  const bootRes = await fetch(base + '/api/bootstrap', { headers: { Cookie: cookie, 'X-CSRF-Token': csrf } });
  const boot = await bootRes.json();
  assert.equal(bootRes.status, 200);
  assert.equal(boot.version, '6.1.5');
  assert.equal(boot.features.recycleBin, true);
  assert.equal(boot.features.favorite, true);
  assert.equal(boot.features.readonlyAccounts, true);
  assert.equal(boot.features.storageAnalysis, true);
  assert.equal(Object.prototype.hasOwnProperty.call(boot.features, 'batch'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(boot.features, 'auditLog'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(boot.features, 'search'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(boot.features, 'historyVersions'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(boot.features, 'share'), false);
  assert.equal(boot.refreshSettings.refreshIntervalMinutes, 0);
  assert.equal(boot.summary.tokenSummary.total, 0);

  const featRes = await fetch(base + '/api/features', { headers: { Cookie: cookie } });
  const feat = await featRes.json();
  assert.equal(featRes.status, 200);
  assert.equal(Object.prototype.hasOwnProperty.call(feat.features, 'batch'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(feat.features, 'auditLog'), false);
  const featPost = await fetch(base + '/api/features', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Origin': base, 'X-CSRF-Token': csrf },
    body: JSON.stringify({ name: 'recycleBin', enabled: false })
  });
  assert.equal(featPost.status, 200);
  assert.equal((await featPost.json()).features.recycleBin, true);

  const auditRes = await fetch(base + '/api/audit', { headers: { Cookie: cookie } });
  assert.equal(auditRes.status, 200);
  const audit = await auditRes.json();
  assert.ok(Array.isArray(audit.entries));

  const diagRes = await fetch(base + '/api/diagnostics', { headers: { Cookie: cookie } });
  assert.equal(diagRes.status, 200);
  const diag = await diagRes.json();
  assert.equal(diag.ok, true);
  assert.equal(diag.version, '6.1.5');
  assert.equal(typeof diag.logs, 'string');
  const expRes = await fetch(base + '/api/diagnostics/logs/export', { headers: { Cookie: cookie } });
  assert.equal(expRes.status, 200);
  assert.match(expRes.headers.get('content-disposition') || '', /webdav-diagnostics\.log/);

  const driveRes = await fetch(base + '/api/drive/recycle', { headers: { Cookie: cookie } });
  assert.equal(driveRes.status, 400);
});

test('login rate limits after five failures with 429 and remaining seconds', async () => {
  const t = await loginToken();
  for (let i = 0; i < 5; i += 1) {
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
  }
  const locked = await fetch(base + '/login', {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Cookie': t.cookie,
      'Origin': base
    },
    body: new URLSearchParams({ password: gui.ADMIN_PASSWORD, _csrf: t.csrf })
  });
  assert.equal(locked.status, 429);
  const html = await locked.text();
  assert.ok(html.includes('登录失败次数过多'));
  assert.ok(/秒后重试/.test(html));
});
