/* This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav
 * (https://github.com/RzdPai/Huawei_Cloud_Webdav), licensed under AGPL-3.0.
 * Modifications: modularization, i18n, CSRF/CSP, config v2 migration, password
 * policy, config import/export, HarmonyOS adaptation (2026-12-23..2026-12-26).
 * See the project LICENSE and NOTICE files for full license text and attribution.
 */
const express = require('express');
const session = require('express-session');
const bodyParser = require('body-parser');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const config = require('./config');
const huawei = require('./huawei');
const webdavServer = require('./webdav-server');
const driveFs = require('./drive-fs');
const oauthListener = require('./oauth-listener');
const oauthFlow = require('./oauth-flow');
const credentials = require('./credentials');
const { log } = require('./logger');
const { escapeHtml } = require('./template');
const { renderLoginPage, renderAdminPage, renderOAuthCallbackPage, loadI18n, normalizeLang, normalizeTheme } = require('../webui/admin-page');

const ADMIN_PORT = process.env.ADMIN_PORT || 3010;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
const DEFAULT_SESSION_SECRET = 'ab240164b920073c72aac9ffdac5b2c5d33e79c8beb0ecea';
const APP_VERSION = process.env.APP_VERSION || '6.1.12';
const WEBUI_DIR = path.join(__dirname, '..', 'webui');

const adminApp = express();

adminApp.disable('x-powered-by');

function securityHeaders(req, res, next) {
    res.setHeader('Content-Security-Policy',
        "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
}
adminApp.use(securityHeaders);

// 静态资源强制协商缓存（no-cache + ETag），升级安装包后 WebView 不继续执行旧脚本
const staticCacheOptions = {
    etag: true,
    lastModified: true,
    setHeaders: (res) => { res.setHeader('Cache-Control', 'no-cache'); }
};
adminApp.use('/static/css', express.static(path.join(WEBUI_DIR, 'css'), staticCacheOptions));
adminApp.use('/static/js', express.static(path.join(WEBUI_DIR, 'js'), staticCacheOptions));
adminApp.use('/static/assets', express.static(path.join(WEBUI_DIR, 'assets'), staticCacheOptions));

adminApp.use(bodyParser.urlencoded({ extended: true }));
adminApp.use(bodyParser.json());
adminApp.use(session({
    secret: process.env.SESSION_SECRET || DEFAULT_SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
        maxAge: 3600000,
        httpOnly: true,
        // Lax：允许从华为授权页经 302 回跳（顶层 GET 导航）时携带会话 cookie，
        // 否则 SameSite=Strict 会在授权回跳后丢会话、被迫回到登录页；跨站 POST 仍被拦截，且有 CSRF 双提交与同源校验兜底
        sameSite: 'lax',
        path: '/'
    }
}));

function randomToken() {
    return crypto.randomBytes(24).toString('hex');
}

function safeEqual(a, b) {
    const sa = Buffer.from(String(a || ''), 'utf8');
    const sb = Buffer.from(String(b || ''), 'utf8');
    if (sa.length === 0 || sa.length !== sb.length) return false;
    return crypto.timingSafeEqual(sa, sb);
}

function isLocalHostName(hostname) {
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
}

function originMatches(req, value) {
    try {
        const u = new URL(value);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
        if (!isLocalHostName(u.hostname)) return false;
        const host = String(req.headers.host || '');
        if (u.host === host) return true;
        // 原生 WebView 可能用 localhost 加载而 Host 为 127.0.0.1，反之亦然；同端口本机回环视为同源
        const sep = host.lastIndexOf(':');
        const hostName = sep > 0 ? host.slice(0, sep) : host;
        const hostPort = sep > 0 ? host.slice(sep + 1) : (u.protocol === 'https:' ? '443' : '80');
        const originPort = u.port || (u.protocol === 'https:' ? '443' : '80');
        return isLocalHostName(hostName) && originPort === hostPort;
    } catch (e) {
        return false;
    }
}

/**
 * 校验 Origin/Referer 与当前管理端同源。
 * 原生 ArkWeb 表单提交可能不带 Origin/Referer，或把 Origin 标为 "null"；
 * 这类请求仍由登录双提交 CSRF / 登录后 X-CSRF-Token 兜底，不能仅凭缺失来源头拒绝。
 */
function sameOrigin(req) {
    const origin = req.headers.origin;
    if (origin && origin !== 'null') return originMatches(req, origin);
    const referer = req.headers.referer;
    if (referer && referer !== 'null') return originMatches(req, referer);
    const site = req.headers['sec-fetch-site'];
    if (site === 'cross-site') return false;
    return true;
}

function readCookie(req, name) {
    const raw = req.headers.cookie || '';
    const parts = raw.split(';');
    for (const part of parts) {
        const idx = part.indexOf('=');
        if (idx === -1) continue;
        if (part.slice(0, idx).trim() === name) {
            return decodeURIComponent(part.slice(idx + 1).trim());
        }
    }
    return '';
}

function getLang(req) {
    const q = String((req.query && req.query.lang) || '').toLowerCase();
    if (q === 'zh' || q === 'en') return q;
    const c = readCookie(req, 'webdav_lang');
    if (c === 'zh' || c === 'en') return c;
    const accept = String(req.headers['accept-language'] || '').toLowerCase();
    return accept.startsWith('en') ? 'en' : 'zh';
}

function getTheme(req) {
    const q = String((req.query && req.query.theme) || '').toLowerCase();
    if (q === 'dark' || q === 'light' || q === 'auto') return q;
    const c = readCookie(req, 'webdav_theme');
    if (c === 'dark' || c === 'light' || c === 'auto') return c;
    return 'auto';
}

function persistUiPrefs(req, res) {
    const qLang = String((req.query && req.query.lang) || '').toLowerCase();
    if (qLang === 'zh' || qLang === 'en') {
        res.cookie('webdav_lang', qLang, { maxAge: 86400000, sameSite: 'strict', httpOnly: false, path: '/' });
    }
    const qTheme = String((req.query && req.query.theme) || '').toLowerCase();
    if (qTheme === 'dark' || qTheme === 'light' || qTheme === 'auto') {
        res.cookie('webdav_theme', qTheme, { maxAge: 86400000, sameSite: 'strict', httpOnly: false, path: '/' });
    }
}

function sendError(res, status, code, message) {
    res.status(status).json({ ok: false, code, message: message || code, error: message || code });
}

function requireLogin(req, res, next) {
    if (req.session && req.session.loggedIn) return next();
    if (req.path === '/login') return next();
    res.redirect('/login');
}

// 登录后状态变更请求统一校验来源与 CSRF token；登录接口单独做双提交校验
adminApp.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    if (req.path === '/login') return next();
    if (!sameOrigin(req)) return sendError(res, 403, 'csrf', 'Cross-site request rejected');
    if (!req.session || !req.session.loggedIn) return next();
    const token = req.headers['x-csrf-token'] || '';
    if (!safeEqual(token, req.session.csrfToken || '')) {
        return sendError(res, 403, 'csrf', 'Session expired; please refresh');
    }
    // Any authenticated admin state change may alter cloud drive structure;
    // invalidate path caches so subsequent WebDAV delete/move/put resolve fresh fileIds.
    driveFs.clearPathCache();
    next();
});

function loginPage(req, res, errorMsg, status) {
    persistUiPrefs(req, res);
    res.setHeader('Cache-Control', 'no-store');
    const lang = getLang(req);
    const theme = getTheme(req);
    if (!req.session) return res.status(status || 200).send(renderLoginPage(errorMsg, { lang, theme }));
    if (!req.session.loginCsrf) req.session.loginCsrf = randomToken();
    const html = renderLoginPage(errorMsg, { lang, theme, csrf: req.session.loginCsrf });
    res.status(status || 200).send(html);
}

adminApp.get('/login', (req, res) => {
    loginPage(req, res, '', 200);
});

adminApp.post('/login', (req, res) => {
    const lang = getLang(req);
    const dict = loadI18n(lang);
    if (!sameOrigin(req)) {
        return loginPage(req, res, dict.login_error_csrf || 'Login verification expired. Refresh and try again.', 403);
    }
    const token = (req.body && req.body._csrf) || '';
    if (!safeEqual(token, req.session && req.session.loginCsrf)) {
        return loginPage(req, res, dict.login_error_csrf || 'Login verification expired. Refresh and try again.', 403);
    }
    if (req.body && req.body.password === ADMIN_PASSWORD) {
        req.session.loggedIn = true;
        req.session.csrfToken = randomToken();
        delete req.session.loginCsrf;
        return req.session.save(() => res.redirect('/'));
    }
    loginPage(req, res, dict.login_error_default || 'Incorrect password', 200);
});

function destroySession(req, res) {
    if (!req.session) return res.redirect('/login');
    req.session.destroy(() => res.redirect('/login'));
}
adminApp.get('/logout', destroySession);

// 方案 A 兼容：内置 WebView 拦截虚拟回调地址后转到本页展示授权码（方案 B 不再走此页）
adminApp.get('/oauth/callback', (req, res) => {
    const lang = getLang(req);
    const theme = getTheme(req);
    res.type('html').send(renderOAuthCallbackPage({ lang, theme }));
});

// 方案 B：点「获取授权码」前调用，校验本机回环监听可用并生成一次性随机 state 的授权地址
adminApp.post('/api/oauth/start', requireLogin, async (req, res) => {
    try {
        const started = await oauthListener.startListener(ADMIN_PORT);
        if (!started.ok) {
            return sendError(res, 500, 'listener_failed',
                'OAuth loopback listener unavailable on 127.0.0.1:' + oauthListener.LISTEN_PORT + ' (' + (started.error || 'unknown') + ')');
        }
        const authorizeUrl = oauthFlow.createAuthUrl(huawei.buildAuthorizeUrl);
        // 修改会话以触发重新下发 cookie（把旧的 SameSite=Strict 会话 cookie 立即刷新为 Lax，升级后无需先手动重登）
        if (req.session) req.session.oauthStartedAt = Date.now();
        res.json({ ok: true, authorizeUrl, listenerPort: oauthListener.LISTEN_PORT });
    } catch (err) {
        sendError(res, 500, 'oauth_start_failed', err.message);
    }
});

// 方案 B：管理页回到 / 后取走本机回调暂存的授权码/错误（一次性、仅登录后可取）
adminApp.post('/api/oauth/pending', requireLogin, (req, res) => {
    const result = oauthFlow.takeResult();
    if (!result) {
        return res.json({ ok: true, code: '', error: '' });
    }
    res.json({ ok: true, code: result.code || '', error: result.error || '' });
});
adminApp.post('/logout', destroySession);

// 5.0.0：公开版（BYO）前置——凭据状态/保存/清除（私有版默认关闭，需 CLOUDDOCK_BYO_CREDENTIALS=1）
adminApp.get('/api/oauth/credentials', requireLogin, (req, res) => {
    res.json(Object.assign({ ok: true }, credentials.adminStatus()));
});
adminApp.post('/api/oauth/credentials', requireLogin, (req, res) => {
    if (!credentials.isByoEnabled()) return sendError(res, 403, 'byo_disabled', 'Custom credentials are not enabled');
    try {
        const status = credentials.saveByoCredentials(req.body || {});
        log('oauth credentials saved clientId=' + status.clientId);
        res.json(Object.assign({ ok: true }, status));
    } catch (err) {
        sendError(res, 400, 'invalid_credentials', err.message);
    }
});
adminApp.post('/api/oauth/credentials/reset', requireLogin, (req, res) => {
    if (!credentials.isByoEnabled()) return sendError(res, 403, 'byo_disabled', 'Custom credentials are not enabled');
    try {
        const status = credentials.resetByoCredentials();
        log('oauth credentials reset');
        res.json(Object.assign({ ok: true }, status));
    } catch (err) {
        sendError(res, 400, 'invalid_credentials', err.message);
    }
});

adminApp.get('/', requireLogin, (req, res) => {
    persistUiPrefs(req, res);
    res.setHeader('Cache-Control', 'no-store');
    const lang = getLang(req);
    const theme = getTheme(req);
    const csrf = req.session.csrfToken || '';
    // 方案 B 授权地址由 /api/oauth/start 动态生成（带一次性 state），这里不再下发静态授权链接
    res.send(renderAdminPage('', { lang, theme, csrf }));
});

function userList() {
    return config.getUsers().map(u => ({
        username: u.username,
        huawei: u.huawei || null,
        hasToken: !!(u.token && u.token.access_token)
    }));
}

function getLanIp() {
    try {
        const ifaces = os.networkInterfaces();
        for (const name of Object.keys(ifaces)) {
            for (const item of ifaces[name] || []) {
                if (item && item.family === 'IPv4' && !item.internal) return item.address;
            }
        }
    } catch (e) {
        // ignore
    }
    return '';
}

function buildSummary() {
    const users = config.getUsers();
    let usedBytes = 0;
    let totalBytes = 0;
    for (const u of users) {
        const q = u.huawei && u.huawei.storageQuota;
        if (q) {
            usedBytes += Number(q.usedSpace) || 0;
            totalBytes += Number(q.userCapacity) || 0;
        }
    }
    const store = config.getConfigStore();
    const lanIp = getLanIp();
    return {
        userCount: users.length,
        usedBytes,
        totalBytes,
        running: webdavServer.getIsRunning(),
        readOnly: !!store.readOnly,
        lanUrl: lanIp ? ('http://' + lanIp + ':1910') : '',
        version: APP_VERSION
    };
}

adminApp.get('/api/i18n', requireLogin, (req, res) => {
    res.json(loadI18n(getLang(req)));
});

adminApp.get('/api/bootstrap', requireLogin, (req, res) => {
    const store = config.getConfigStore();
    res.json({
        running: webdavServer.getIsRunning(),
        users: userList(),
        summary: buildSummary(),
        config: { version: store.version, readOnly: store.readOnly, migratedFrom: store.migratedFrom },
        version: APP_VERSION
    });
});

adminApp.get('/api/summary', requireLogin, (req, res) => {
    res.json(buildSummary());
});

adminApp.get('/api/users', requireLogin, (req, res) => {
    res.json(userList());
});

adminApp.get('/api/config/status', requireLogin, (req, res) => {
    const store = config.getConfigStore();
    res.json({ version: store.version, readOnly: store.readOnly, migratedFrom: store.migratedFrom });
});

adminApp.get('/api/config/validate', requireLogin, (req, res) => {
    try {
        const raw = (req.query && typeof req.query.config === 'string') ? req.query.config : '';
        const parsed = JSON.parse(raw);
        const cleaned = config.normalizeUserConfigList(parsed);
        res.json({ ok: true, count: cleaned.length, usernames: cleaned.map(u => u.username), errors: [] });
    } catch (err) {
        res.status(400).json({ ok: false, code: 'invalid_config', message: err.message, error: err.message, errors: [err.message] });
    }
});

adminApp.post('/api/config/validate', requireLogin, (req, res) => {
    try {
        const raw = (req.body && typeof req.body.config === 'string') ? req.body.config : JSON.stringify(req.body);
        const parsed = JSON.parse(raw);
        const cleaned = config.normalizeUserConfigList(parsed);
        res.json({ ok: true, count: cleaned.length, usernames: cleaned.map(u => u.username), errors: [] });
    } catch (err) {
        res.status(400).json({ ok: false, code: 'invalid_config', message: err.message, error: err.message, errors: [err.message] });
    }
});

adminApp.get('/api/config/backups', requireLogin, (req, res) => {
    try {
        const backups = config.getConfigStore().listBackups();
        res.json({ ok: true, backups });
    } catch (err) {
        sendError(res, 500, 'backups_failed', err.message);
    }
});

adminApp.post('/api/config/backups/restore', requireLogin, async (req, res) => {
    try {
        const name = (req.body && typeof req.body.name === 'string') ? req.body.name : '';
        if (!name) return sendError(res, 400, 'missing_backup', 'Backup name required');
        const store = config.getConfigStore();
        let restored;
        try {
            restored = store.restoreBackup(name);
        } catch (err) {
            if (err.message === '备份不存在') return sendError(res, 404, 'backup_not_found', err.message);
            return sendError(res, 400, 'invalid_backup', err.message);
        }
        webdavServer.reloadUserManagerFromConfig();
        let startError = '';
        if (!webdavServer.getIsRunning()) {
            try { await webdavServer.startServer(); } catch (e) { startError = e.message; log('Restore startServer failed: ' + e.message); }
        }
        const results = [];
        const restoredUsers = config.getUsers();
        await Promise.all(restoredUsers.map(async (u) => {
            const item = { username: u.username, ok: true, error: '' };
            try {
                await huawei.refreshToken(u.username);
            } catch (e) {
                item.ok = false;
                item.error = e.message;
                log('Restore token refresh failed for ' + u.username + ': ' + e.message);
            }
            try {
                const cur = config.findConfigUser(u.username);
                if (cur && cur.token && cur.token.access_token) {
                    cur.huawei = await huawei.getHuaweiUserInfo(cur.token.access_token);
                }
            } catch (e) {
                if (item.ok) { item.ok = false; item.error = e.message; }
                log('Restore user info refresh failed for ' + u.username + ': ' + e.message);
            }
            results.push(item);
        }));
        try {
            config.saveConfig();
        } catch (e) {
            log('Restore save after refresh failed: ' + e.message);
        }
        res.json({
            ok: true,
            success: true,
            name: restored.name,
            count: config.getUsers().length,
            preRestore: restored.preRestore,
            running: webdavServer.getIsRunning(),
            warning: startError,
            results
        });
    } catch (err) {
        sendError(res, 400, 'restore_failed', err.message);
    }
});

adminApp.delete('/api/users/:username', requireLogin, (req, res) => {
    const username = req.params.username;
    const users = config.getUsers();
    const idx = users.findIndex(u => config.normalizeUsername(u.username) === config.normalizeUsername(username));
    if (idx === -1) return sendError(res, 404, 'user_not_found', 'User not found');
    const old = users.slice();
    users.splice(idx, 1);
    try {
        config.getConfigStore().createSnapshot('pre-delete');
        config.saveConfig();
    } catch (err) {
        config.setUsers(old);
        return sendError(res, 400, 'save_failed', err.message);
    }
    webdavServer.removeRuntimeUser(username);
    res.json({ success: true });
});

adminApp.post('/api/users/:username/refresh', requireLogin, async (req, res) => {
    const username = req.params.username;
    try {
        await huawei.refreshToken(username);
        const u = config.findConfigUser(username);
        if (u && u.token) {
            const info = await huawei.getHuaweiUserInfo(u.token.access_token);
            u.huawei = info;
            config.saveConfig();
        }
        res.json({ success: true });
    } catch (err) {
        sendError(res, 500, 'refresh_failed', err.message);
    }
});

adminApp.post('/api/add-user', requireLogin, async (req, res) => {
    const { username, password, code } = req.body || {};
    if (!username || !password) return sendError(res, 400, 'missing_credentials', 'Username and password required');
    if (!code) return sendError(res, 400, 'missing_code', 'Authorization code required');
    if (config.findConfigUser(username)) return sendError(res, 400, 'user_exists', 'User already exists');
    try {
        const tokenData = await huawei.exchangeAuthCode(code);
        const userInfo = await huawei.getHuaweiUserInfo(tokenData.access_token);
        config.getConfigStore().createSnapshot('pre-add');
        config.getUsers().push({ username, password, token: tokenData, huawei: userInfo });
        config.saveConfig();
        webdavServer.addRuntimeUser(username, password);
        res.json({ success: true });
    } catch (err) {
        sendError(res, 500, 'add_user_failed', err.message);
    }
});

adminApp.get('/api/status', requireLogin, (req, res) => {
    const store = config.getConfigStore();
    res.json({
        running: webdavServer.getIsRunning(),
        storageMode: process.env.CLOUDDOCK_STORAGE_MODE === 'huks' ? 'huks' : 'standard',
        configUnavailable: !!(store && store.huksError)
    });
});

adminApp.post('/api/start', requireLogin, async (req, res) => {
    try {
        if (webdavServer.getIsRunning()) return res.json({ success: true, message: 'Already running' });
        await webdavServer.startServer();
        res.json({ success: true });
    } catch (err) {
        sendError(res, 500, 'start_failed', err.message);
    }
});

adminApp.post('/api/stop', requireLogin, async (req, res) => {
    try {
        if (!webdavServer.getIsRunning()) return res.json({ success: true, message: 'Already stopped' });
        await webdavServer.stopServer();
        res.json({ success: true });
    } catch (err) {
        sendError(res, 500, 'stop_failed', err.message);
    }
});

adminApp.get('/api/config/export', requireLogin, (req, res) => {
    try {
        const text = config.getConfigStore().exportText();
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="users.json"');
        res.send(text);
    } catch (err) {
        sendError(res, 500, 'export_failed', err.message);
    }
});

adminApp.post('/api/config/import', requireLogin, async (req, res) => {
    try {
        const raw = (req.body && typeof req.body.config === 'string') ? req.body.config : JSON.stringify(req.body);
        const parsed = JSON.parse(raw);
        const cleaned = config.normalizeUserConfigList(parsed);
        const oldConfig = config.getUsers().slice();
        config.setUsers(cleaned);
        try {
            if (!config.getConfigStore().huksError) {
                config.getConfigStore().createSnapshot('pre-import');
            }
            // 导入明文配置是 HUKS 无法解密时的恢复通道：清除锁定状态后加密落盘
            config.getConfigStore().clearHuksError();
            config.saveConfig();
        } catch (saveErr) {
            config.setUsers(oldConfig);
            throw saveErr;
        }
        webdavServer.reloadUserManagerFromConfig();
        let startError = '';
        if (!webdavServer.getIsRunning()) {
            try { await webdavServer.startServer(); } catch (e) { startError = e.message; log('Import startServer failed: ' + e.message); }
        }
        const results = [];
        await Promise.all(cleaned.map(async (u) => {
            const item = { username: u.username, ok: true, error: '' };
            try {
                await huawei.refreshToken(u.username);
            } catch (e) {
                item.ok = false;
                item.error = e.message;
                log('Import token refresh failed for ' + u.username + ': ' + e.message);
            }
            try {
                const cur = config.findConfigUser(u.username);
                if (cur && cur.token && cur.token.access_token) {
                    cur.huawei = await huawei.getHuaweiUserInfo(cur.token.access_token);
                }
            } catch (e) {
                if (item.ok) { item.ok = false; item.error = e.message; }
                log('Import user info refresh failed for ' + u.username + ': ' + e.message);
            }
            results.push(item);
        }));
        config.saveConfig();
        res.json({ ok: true, success: true, count: config.getUsers().length, running: webdavServer.getIsRunning(), warning: startError, results });
    } catch (err) {
        sendError(res, 400, 'import_failed', err.message);
    }
});

async function startAdminServer() {
    // 方案B：启动本机回环回调监听（127.0.0.1:53682），授权后自动把 code 转到 /oauth/callback
    oauthListener.startListener(ADMIN_PORT).catch(() => {});
    return new Promise((resolve) => {
        adminApp.listen(ADMIN_PORT, '127.0.0.1', () => {
            console.log(`Admin panel started on port ${ADMIN_PORT} (localhost only)`);
            resolve();
        });
    });
}

module.exports = {
    ADMIN_PORT,
    ADMIN_PASSWORD,
    APP_VERSION,
    adminApp,
    requireLogin,
    escapeHtml,
    renderLoginPage,
    renderAdminPage,
    startAdminServer,
    sameOrigin,
    safeEqual,
    getLang,
    getTheme
};
