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
const net = require('net');
const config = require('./config');
const huawei = require('./huawei');
// 4.2.10：自建 OAuth 回调（方案 B 本机回环），源自支线 4.1.12
const oauthListener = require('./oauth-listener');
const oauthFlow = require('./oauth-flow');
const webdavServer = require('./webdav-server');
const driveFs = require('./drive-fs');
const features = require('./features');
const settings = require('./settings');
const refresh = require('./refresh');
const audit = require('./audit');
const thumbnail = require('./thumbnail');
const driveContent = require('./drive-content');
const credentials = require('./credentials');
const officePreview = require('./office-preview');
const { tokenStatus, summarizeTokenStatuses, sanitizeTokenError } = require('./token-status');
const logger = require('./logger');
const { log } = logger;
const { escapeHtml } = require('./template');
const { renderLoginPage, renderAdminPage, loadI18n } = require('../webui/admin-page');


const ADMIN_PORT = process.env.ADMIN_PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
const LOGIN_MAX_FAILURES = 5;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const loginFailures = new Map();
const DEFAULT_SESSION_SECRET = 'ab240164b920073c72aac9ffdac5b2c5d33e79c8beb0ecea';
const APP_VERSION = process.env.APP_VERSION || '6.1.13';
const WEBUI_DIR = path.join(__dirname, '..', 'webui');
const AUTO_INDEX_INTERVAL_MS = Math.max(60000, Number(process.env.WEBDAV_AUTO_INDEX_INTERVAL_MS) || 5 * 60 * 1000);
const AUTO_INDEX_DEBOUNCE_MS = Math.max(1000, Number(process.env.WEBDAV_AUTO_INDEX_DEBOUNCE_MS) || 3000);
const AUTO_INDEX_FULL_RECONCILE_MS = Math.max(AUTO_INDEX_INTERVAL_MS, Number(process.env.WEBDAV_AUTO_INDEX_FULL_RECONCILE_MS) || 30 * 60 * 1000);
const storageIndexJobs = new Map();
let currentStorageIndexJobId = null;
let storageIndexSchedulerStarted = false;
let storageIndexTimer = null;
let storageIndexDebounceTimer = null;
let autoIndexPendingReason = '';
let autoIndexPendingImmediate = false;
let autoIndexLastAttemptAt = '';
let autoIndexLastSuccessAt = '';
let autoIndexLastError = '';
let autoIndexLastReason = '';
let autoIndexNextRunAt = '';
let autoIndexLastFullAt = '';
let autoIndexLastMode = '';

// 5.0.0：安全与会话辅助函数拆至 lib/admin-security.js，依赖注入保持调用点不变
const {
    randomToken,
    safeEqual,
    loginLockRemaining,
    recordLoginFailure,
    clearLoginFailures,
    sameOrigin,
    getLang,
    getTheme,
    persistUiPrefs,
    sendError,
    requireLogin
} = require('./admin-security')({ crypto, LOGIN_MAX_FAILURES, LOGIN_WINDOW_MS, loginFailures });
// 5.0.0：纯工具函数拆至 lib/admin-helpers.js，调用点不变
const {
    getLanIp,
    checkPortAvailable,
    normalizeIds,
    matchSearchType,
    sortSearchFiles
} = require('./admin-helpers');
huawei.setStorageIndexDirtyHandler((username, reason) => { markStorageIndexDirty(reason || 'change'); });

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

// 5.3.1: 静态资源强制协商缓存（no-cache + ETag），安装包升级后 WebView 不会继续执行旧脚本/旧样式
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
        // 4.2.10：改 Lax，华为授权页经 302 回跳（顶层 GET）时携带会话；跨站 POST 仍被拦截，写操作另有 CSRF 双提交 + 同源校验
        sameSite: 'lax',
        path: '/'
    }
}));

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
    const locked = loginLockRemaining(req);
    if (locked > 0) {
        const msg = String(dict.login_error_rate_limited || 'Too many failed attempts. Try again in {seconds}s').replace('{seconds}', String(locked));
        return loginPage(req, res, msg, 429);
    }
    const token = (req.body && req.body._csrf) || '';
    if (!safeEqual(token, req.session && req.session.loginCsrf)) {
        return loginPage(req, res, dict.login_error_csrf || 'Login verification expired. Refresh and try again.', 403);
    }
    if (req.body && req.body.password === ADMIN_PASSWORD) {
        clearLoginFailures(req);
        req.session.loggedIn = true;
        req.session.csrfToken = randomToken();
        delete req.session.loginCsrf;
        return req.session.save(() => res.redirect('/'));
    }
    recordLoginFailure(req);
    loginPage(req, res, dict.login_error_default || 'Incorrect password', 200);
});

function destroySession(req, res) {
    if (!req.session) return res.redirect('/login');
    req.session.destroy(() => res.redirect('/login'));
}
adminApp.get('/logout', destroySession);
adminApp.post('/logout', destroySession);

// 4.2.10 合入（源自支线 4.1.12）：自建 OAuth 方案 B——本机回环 53682 自动收授权码，授权后直接回管理页自动填入
// 点「获取授权码」前调用：校验回环监听可用并生成带一次性随机 state 的授权地址
adminApp.post('/api/oauth/start', requireLogin, async (req, res) => {
    try {
        const started = await oauthListener.startListener(ADMIN_PORT);
        if (!started.ok) {
            return sendError(res, 500, 'listener_failed',
                'OAuth loopback listener unavailable on 127.0.0.1:' + oauthListener.LISTEN_PORT + ' (' + (started.error || 'unknown') + ')');
        }
        const authorizeUrl = oauthFlow.createAuthUrl(huawei.buildAuthorizeUrl);
        // 写会话触发重发 Set-Cookie，把旧 SameSite=Strict 会话 cookie 立即刷新为 Lax（升级后无需先重登）
        if (req.session) req.session.oauthStartedAt = Date.now();
        res.json({ ok: true, authorizeUrl, listenerPort: oauthListener.LISTEN_PORT });
    } catch (err) {
        sendError(res, 500, 'oauth_start_failed', err.message);
    }
});

// 回管理页后一次性取走本机回调暂存的授权码/错误（仅登录后可取；内存态，不落盘不写日志）
adminApp.post('/api/oauth/pending', requireLogin, (req, res) => {
    const result = oauthFlow.takeResult();
    if (!result) {
        return res.json({ ok: true, code: '', error: '' });
    }
    res.json({ ok: true, code: result.code || '', error: result.error || '' });
});

// 5.3.0：BYO 凭据引导（公开版构建开启 CLOUDDOCK_BYO_CREDENTIALS=1；私有版默认关闭）
adminApp.get('/api/oauth/credentials', requireLogin, (req, res) => {
    res.json(Object.assign({ ok: true }, credentials.adminStatus()));
});
adminApp.post('/api/oauth/credentials', requireLogin, (req, res) => {
    if (!credentials.isByoEnabled()) return sendError(res, 403, 'byo_disabled', 'Custom credentials are not enabled');
    try {
        const status = credentials.saveByoCredentials(req.body || {});
        audit.audit('oauth_credentials_save', '', { clientId: status.clientId, redirectUri: status.redirectUri });
        res.json(Object.assign({ ok: true }, status));
    } catch (err) {
        sendError(res, 400, 'invalid_credentials', err.message);
    }
});
adminApp.post('/api/oauth/credentials/reset', requireLogin, (req, res) => {
    if (!credentials.isByoEnabled()) return sendError(res, 403, 'byo_disabled', 'Custom credentials are not enabled');
    try {
        const status = credentials.resetByoCredentials();
        audit.audit('oauth_credentials_reset', '', {});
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
    // 4.2.10：授权地址改由 /api/oauth/start 动态生成（带一次性 state），不再下发静态授权链接
    res.send(renderAdminPage('', { lang, theme, csrf }));
});

function userList() {
    const threshold = settings.getSettings().tokenExpiringThresholdHours;
    const now = Date.now();
    return config.getUsers().map(u => ({
        username: u.username,
        huawei: u.huawei || null,
        hasToken: !!(u.token && u.token.access_token),
        accessMode: u.accessMode || 'readwrite',
        tokenStatus: tokenStatus(u, now, threshold)
    }));
}

function requireFeature(res, name) {
    if (features.isEnabled(name)) return true;
    sendError(res, 403, 'feature_disabled', 'Feature disabled: ' + name);
    return false;
}

function isReadonlyUser(user) {
    return !!user && (user.accessMode || 'readwrite') === 'readonly';
}

function rejectReadonly(res, user) {
    if (!isReadonlyUser(user)) return false;
    sendError(res, 403, 'readonly_account', 'Read-only account cannot modify cloud files');
    return true;
}

function resolveConfigUser(res, username) {
    const name = String(username || '').trim();
    if (!name) { sendError(res, 400, 'missing_user', 'Username required'); return null; }
    const u = config.findConfigUser(name);
    if (!u) { sendError(res, 404, 'user_not_found', 'User not found'); return null; }
    return u;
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
    const webdavSettings = settings.getPublicWebdavSettings();
    const webdavPort = webdavSettings.webdavPort;
    const threshold = settings.getSettings().tokenExpiringThresholdHours;
    const tokenSummary = summarizeTokenStatuses(users, Date.now(), threshold);
    const job = refresh.getCurrentJob();
    return {
        userCount: users.length,
        usedBytes,
        totalBytes,
        running: webdavServer.getIsRunning(),
        readOnly: !!store.readOnly,
        webdavPort,
        listenMode: webdavSettings.listenMode,
        passwordPolicy: webdavSettings.passwordPolicy,
        localUrl: 'http://127.0.0.1:' + webdavPort,
        lanUrl: (webdavSettings.listenMode === 'lan' && lanIp) ? ('http://' + lanIp + ':' + webdavPort) : '',
        version: APP_VERSION,
        tokenSummary,
        refreshJob: job ? { jobId: job.jobId, state: job.state, done: job.done, total: job.total } : null,
        refreshSettings: settings.getPublicSettings()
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
        features: features.getFeatures(),
        refreshSettings: settings.getPublicSettings(),
        webdavSettings: settings.getPublicWebdavSettings(),
        refreshJob: refresh.getCurrentJob(),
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
        huawei.pruneStorageIndexForMissingAccounts();
        audit.audit('config_restore', '', { name: restored.name, count: config.getUsers().length });
        scheduleAutoIndex('restore', true);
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
    huawei.pruneStorageIndexAccount(username);
    audit.audit('user_delete', username, { ok: true });
    res.json({ success: true });
});

adminApp.post('/api/users/:username/refresh', requireLogin, async (req, res) => {
    const username = req.params.username;
    const result = await refresh.refreshSingle(username, { timeoutMs: 15000, retryNetwork: true });
    if (!result.ok) return sendError(res, 500, 'refresh_failed', result.error);
    res.json({ success: true, username: result.username, usage: result.usage, refreshedAt: result.refreshedAt, tokenStatus: result.tokenStatus });
});

adminApp.post('/api/users/:username/access-mode', requireLogin, (req, res) => {
    if (!requireFeature(res, 'readonlyAccounts')) return;
    const u = resolveConfigUser(res, req.params.username);
    if (!u) return;
    const mode = String((req.body && req.body.accessMode) || '').trim();
    if (mode !== 'readonly' && mode !== 'readwrite') return sendError(res, 400, 'invalid_access_mode', 'accessMode must be readonly or readwrite');
    const old = u.accessMode || 'readwrite';
    u.accessMode = mode;
    try {
        config.saveConfig();
    } catch (err) {
        u.accessMode = old;
        return sendError(res, 400, 'save_failed', err.message);
    }
    audit.audit('access_mode_update', u.username, { accessMode: mode });
    res.json({ ok: true, username: u.username, accessMode: mode });
});

adminApp.post('/api/users/refresh-all', requireLogin, (req, res) => {
    const started = refresh.startRefreshAll('manual');
    if (!started.ok) return res.status(409).json({ ok: false, code: started.code, jobId: started.jobId, error: 'Refresh job already running' });
    res.status(202).json({ ok: true, jobId: started.jobId });
});

adminApp.get('/api/users/refresh-status', requireLogin, (req, res) => {
    const jobId = req.query && req.query.jobId ? String(req.query.jobId) : '';
    const job = refresh.getJob(jobId);
    if (!job) return sendError(res, 404, 'job_not_found', 'Refresh job not found');
    res.json(Object.assign({ ok: true }, job));
});

adminApp.get('/api/settings/refresh', requireLogin, (req, res) => {
    res.json({ ok: true, settings: settings.getPublicSettings(), job: refresh.getCurrentJob() });
});

adminApp.post('/api/settings/refresh', requireLogin, (req, res) => {
    try {
        const body = req.body || {};
        const patch = {};
        if (Object.prototype.hasOwnProperty.call(body, 'refreshIntervalMinutes')) patch.refreshIntervalMinutes = body.refreshIntervalMinutes;
        if (Object.prototype.hasOwnProperty.call(body, 'tokenExpiringThresholdHours')) patch.tokenExpiringThresholdHours = body.tokenExpiringThresholdHours;
        const next = refresh.updateRefreshSettings(patch);
        audit.audit('settings_refresh_update', '', { refreshIntervalMinutes: next.refreshIntervalMinutes, tokenExpiringThresholdHours: next.tokenExpiringThresholdHours });
        res.json({ ok: true, settings: next });
    } catch (err) {
        sendError(res, 400, 'invalid_settings', err.message);
    }
});


function webdavNetworkSummary() {
    const s = settings.getPublicWebdavSettings();
    const lanIp = getLanIp();
    return Object.assign({}, s, {
        localUrl: 'http://127.0.0.1:' + s.webdavPort,
        lanUrl: (s.listenMode === 'lan' && lanIp) ? ('http://' + lanIp + ':' + s.webdavPort) : ''
    });
}

adminApp.get('/api/settings/webdav', requireLogin, (req, res) => {
    res.json({ ok: true, settings: settings.getPublicWebdavSettings(), summary: buildSummary() });
});

adminApp.post('/api/settings/webdav', requireLogin, async (req, res) => {
    try {
        const body = req.body || {};
        const old = settings.getSettings();
        const patch = {};
        if (Object.prototype.hasOwnProperty.call(body, 'webdavPort')) patch.webdavPort = body.webdavPort;
        if (Object.prototype.hasOwnProperty.call(body, 'listenMode')) patch.listenMode = body.listenMode;
        if (Object.prototype.hasOwnProperty.call(body, 'passwordPolicy')) patch.passwordPolicy = body.passwordPolicy;
        if (Object.keys(patch).length === 0) return sendError(res, 400, 'empty_settings', 'No settings to update');
        const normalized = {};
        if (Object.prototype.hasOwnProperty.call(patch, 'webdavPort')) normalized.webdavPort = settings.normalizeWebdavPort(patch.webdavPort);
        if (Object.prototype.hasOwnProperty.call(patch, 'listenMode')) normalized.listenMode = settings.normalizeListenMode(patch.listenMode);
        if (Object.prototype.hasOwnProperty.call(patch, 'passwordPolicy')) normalized.passwordPolicy = settings.normalizePasswordPolicy(patch.passwordPolicy);
        if (Number(normalized.webdavPort) === Number(ADMIN_PORT)) {
            return sendError(res, 400, 'invalid_port', 'WebDAV 端口不能占用管理端口 3000');
        }
        const nextPort = Object.prototype.hasOwnProperty.call(normalized, 'webdavPort') ? normalized.webdavPort : old.webdavPort;
        const nextListen = Object.prototype.hasOwnProperty.call(normalized, 'listenMode') ? normalized.listenMode : old.listenMode;
        const networkChanged = nextPort !== old.webdavPort || nextListen !== old.listenMode;
        const wasRunning = webdavServer.getIsRunning();
        const nextHost = nextListen === 'local' ? '127.0.0.1' : '0.0.0.0';
        if (networkChanged && !wasRunning) {
            try { await checkPortAvailable(nextPort, nextHost); }
            catch (err) {
                const reason = err && err.code === 'EADDRINUSE' ? '端口已被占用' : (err && err.message ? err.message : String(err));
                return sendError(res, 409, 'port_unavailable', 'WebDAV 端口 ' + nextPort + ' 不可用: ' + reason);
            }
        }
        let saved;
        try {
            saved = settings.updateSettings(normalized);
        } catch (err) {
            return sendError(res, 400, 'invalid_settings', err.message);
        }
        if (networkChanged) {
            try {
                if (wasRunning) await webdavServer.stopServer();
                if (wasRunning) await webdavServer.startServer();
            } catch (err) {
                const reason = err && err.message ? err.message : String(err);
                try { if (wasRunning) await webdavServer.stopServer(); } catch (e) { /* ignore */ }
                try { settings.updateSettings({ webdavPort: old.webdavPort, listenMode: old.listenMode }); } catch (e) { log('Rollback webdav settings failed: ' + e.message); }
                if (wasRunning) {
                    try { await webdavServer.startServer(); }
                    catch (e) { log('Rollback WebDAV restart failed: ' + e.message); }
                }
                return sendError(res, 409, 'webdav_restart_failed', '应用网络设置失败，已回退到原配置: ' + reason);
            }
        }
        audit.audit('settings_webdav_update', '', {
            webdavPort: saved.webdavPort,
            listenMode: saved.listenMode,
            passwordPolicy: saved.passwordPolicy
        });
        res.json({ ok: true, settings: settings.getPublicWebdavSettings(), summary: buildSummary() });
    } catch (err) {
        sendError(res, 400, 'invalid_settings', err.message);
    }
});

adminApp.get('/api/features', requireLogin, (req, res) => {
    res.json({ ok: true, features: features.getFeatures() });
});

adminApp.post('/api/features', requireLogin, (req, res) => {
    try {
        const body = req.body || {};
        const next = (body.features && typeof body.features === 'object')
            ? features.updateFeatures(body.features)
            : features.setFeature(String(body.name || ''), !!body.enabled);
        audit.audit('features_update', '', next);
        res.json({ ok: true, features: next });
    } catch (err) {
        sendError(res, 400, 'invalid_feature', err.message);
    }
});

adminApp.get('/api/audit', requireLogin, (req, res) => {
    res.json({ ok: true, entries: audit.listAudit(req.query && req.query.limit) });
});

adminApp.get('/api/drive/recycle', requireLogin, async (req, res) => {
    if (!requireFeature(res, 'recycleBin')) return;
    const u = resolveConfigUser(res, req.query && req.query.username);
    if (!u) return;
    try {
        const files = await huawei.listRecycleBin(u.username);
        res.json({ ok: true, username: u.username, files: files.map(f => ({
            id: f.id,
            fileName: f.fileName || '',
            mimeType: f.mimeType || '',
            size: Number(f.size) || 0,
            recycledTime: f.recycledTime || f.recycleTime || f.editedTime || '',
            editedTime: f.editedTime || '',
            parentFolder: f.parentFolder || []
        })) });
    } catch (err) {
        sendError(res, 500, 'recycle_list_failed', err.message);
    }
});


adminApp.post('/api/drive/recycle/restore', requireLogin, async (req, res) => {
    if (!requireFeature(res, 'recycleBin')) return;
    const body = req.body || {};
    const u = resolveConfigUser(res, body.username);
    if (!u) return;
    if (rejectReadonly(res, u)) return;
    const ids = normalizeIds(body);
    if (!ids.length) return sendError(res, 400, 'missing_ids', 'File ids required');
    const results = [];
    for (const id of ids) {
        try { await huawei.restoreFile(u.username, id); results.push({ id, ok: true }); }
        catch (err) { results.push({ id, ok: false, error: sanitizeTokenError(err.message) }); }
    }
    const okCount = results.filter(r => r.ok).length;
    if (okCount > 0) markStorageIndexDirty('recycle-restore');
    audit.audit('recycle_restore', u.username, { count: ids.length, ok: okCount });
    res.json({ ok: true, username: u.username, results, okCount, failedCount: results.length - okCount });
});

adminApp.post('/api/drive/recycle/delete', requireLogin, async (req, res) => {
    if (!requireFeature(res, 'recycleBin')) return;
    const body = req.body || {};
    const u = resolveConfigUser(res, body.username);
    if (!u) return;
    if (rejectReadonly(res, u)) return;
    if (String(body.confirmWord || '') !== 'DELETE') return sendError(res, 400, 'confirm_required', 'Type DELETE to confirm permanent deletion');
    const ids = normalizeIds(body);
    if (!ids.length) return sendError(res, 400, 'missing_ids', 'File ids required');
    const results = [];
    for (const id of ids) {
        try { await huawei.deleteFilePermanently(u.username, id); results.push({ id, ok: true }); }
        catch (err) { results.push({ id, ok: false, error: sanitizeTokenError(err.message) }); }
    }
    driveFs.clearPathCache(u.username);
    if (results.some(r => r.ok)) markStorageIndexDirty('recycle-delete');
    audit.audit('recycle_delete_permanent', u.username, { count: ids.length, results });
    res.json({ ok: true, username: u.username, results, okCount: results.filter(r => r.ok).length, failedCount: results.filter(r => !r.ok).length });
});

adminApp.post('/api/drive/recycle/empty', requireLogin, async (req, res) => {
    if (!requireFeature(res, 'recycleBin')) return;
    const body = req.body || {};
    const u = resolveConfigUser(res, body.username);
    if (!u) return;
    if (rejectReadonly(res, u)) return;
    if (String(body.confirmWord || '') !== 'EMPTY') return sendError(res, 400, 'confirm_required', 'Type EMPTY to confirm emptying the recycle bin');
    try {
        await huawei.emptyRecycleBin(u.username);
        markStorageIndexDirty('recycle-empty');
        audit.audit('recycle_empty', u.username, { ok: true });
        res.json({ ok: true, username: u.username });
    } catch (err) {
        sendError(res, 500, 'recycle_empty_failed', err.message);
    }
});



adminApp.get('/api/drive/search', requireLogin, async (req, res) => {
    const q = String((req.query && req.query.q) || '').trim();
    const type = String((req.query && req.query.type) || 'all');
    const favorite = req.query && (req.query.favorite === '1' || req.query.favorite === 'true');
    const from = String((req.query && req.query.from) || '').trim();
    const to = String((req.query && req.query.to) || '').trim();
    if (!q && !favorite && !from && !to) return sendError(res, 400, 'query_required', 'Search query or filter required');
    const sortMap = { editedTime_desc: 'editedTime desc', fileName_asc: 'fileName asc', size_desc: 'size desc' };
    const sort = sortMap[String((req.query && req.query.sort) || 'editedTime_desc')] || 'editedTime desc';
    const page = Math.max(1, Math.floor(Number(req.query && req.query.page) || 1));
    const pageSize = Math.min(100, Math.max(1, Math.floor(Number(req.query && req.query.pageSize) || 10)));
    const targets = [];
    if (req.query && req.query.username) {
        const u = resolveConfigUser(res, req.query.username);
        if (!u) return;
        targets.push(u);
    } else {
        targets.push(...config.getUsers());
    }
    const files = [];
    const errors = [];
    for (const target of targets) {
        try {
            const opts = {
                favorite,
                fileOnly: type === 'file' || type === 'image' || type === 'video' || type === 'audio' || type === 'document',
                folderOnly: type === 'folder',
                sort,
                limit: 200
            };
            if (from) opts.from = from.length === 10 ? from + 'T00:00:00Z' : from;
            if (to) opts.to = to.length === 10 ? to + 'T23:59:59Z' : to;
            const found = await huawei.searchFiles(target.username, q, opts);
            for (const f of found) {
                // 已移入回收站/已删除的文件不返回
                if (!f || f.recycled === true || f.recycled === 'true' || f.recycledTime) continue;
                // Huawei Drive's contains operator may return fuzzy/loose matches;
                // keep only names that actually contain the keyword.
                if (!huawei.matchesSearchName(f, q)) continue;
                if (!matchSearchType(f, type)) continue;
                files.push(Object.assign({}, f, { username: target.username }));
            }
        } catch (err) {
            errors.push({ username: target.username, error: sanitizeTokenError(err.message) });
        }
    }
    const ordered = sortSearchFiles(files, sort);
    const total = ordered.length;
    const start = (page - 1) * pageSize;
    const pageFiles = ordered.slice(start, start + pageSize);
    const pageByUser = new Map();
    for (const f of pageFiles) {
        const uname = f.username || '';
        if (!pageByUser.has(uname)) pageByUser.set(uname, []);
        pageByUser.get(uname).push(f);
    }
    for (const entry of pageByUser.entries()) {
        try { await huawei.resolveFilePaths(entry[0], entry[1]); } catch (pathErr) { /* 路径解析失败不影响搜索 */ }
    }
    res.json({
        ok: true,
        files: pageFiles,
        errors,
        total,
        page,
        pageSize,
        hasMore: start + pageSize < total
    });
});

// 5.3.0：Office 文档（docx/xlsx/pptx）在线预览解析（服务端解 OOXML，返回结构化 JSON；只读操作，只读账号允许）
adminApp.get('/api/drive/office', requireLogin, async (req, res) => {
    const u = resolveConfigUser(res, req.query && req.query.username);
    if (!u) return;
    const fileId = String((req.query && (req.query.fileId || req.query.id)) || '').trim();
    if (!fileId) return sendError(res, 400, 'missing_id', 'File id required');
    if (!thumbnail.isValidFileId(fileId)) return sendError(res, 400, 'invalid_id', 'Invalid file id');
    const fileName = String((req.query && req.query.name) || '').trim() || fileId;
    try {
        const data = await officePreview.previewOffice(u.username, fileId, fileName);
        res.setHeader('Cache-Control', 'private, no-store');
        res.json(Object.assign({ ok: true }, data));
    } catch (err) {
        const code = err && err.code;
        if (code === 'office_too_large') return sendError(res, 413, 'office_too_large', 'File too large for inline preview');
        if (code === 'unsupported_office' || code === 'invalid_office') {
            return sendError(res, 422, 'office_unavailable', 'Document cannot be previewed');
        }
        if (/Download failed 404/.test(String(err && err.message))) return sendError(res, 404, 'content_not_found', 'File not found');
        log('office preview failed for ' + u.username + ': ' + sanitizeTokenError(err.message));
        return sendError(res, 502, 'office_preview_failed', 'Office preview failed');
    }
});

// 5.2.0：文件内容流式代理（点击预览/下载）；requireLogin + 账号校验，只读账号允许；
// 支持 Range 透传（音视频拖动）、内联类型白名单（HTML/SVG/脚本等不当内联文档执行）、附件下载安全文件名。
adminApp.get('/api/drive/content', requireLogin, async (req, res) => {
    const u = resolveConfigUser(res, req.query && req.query.username);
    if (!u) return;
    const fileId = String((req.query && (req.query.fileId || req.query.id)) || '').trim();
    if (!fileId) return sendError(res, 400, 'missing_id', 'File id required');
    if (!thumbnail.isValidFileId(fileId)) return sendError(res, 400, 'invalid_id', 'Invalid file id');
    const fileName = String((req.query && req.query.name) || '').trim() || fileId;
    const wantsAttachment = String((req.query && req.query.disposition) || 'inline').toLowerCase() === 'attachment';
    const rangeHeader = req.headers && req.headers.range ? String(req.headers.range) : null;
    let resp;
    try {
        resp = await driveFs.downloadAsStream(u.username, fileId, rangeHeader);
    } catch (err) {
        log('content fetch failed for ' + u.username + ': ' + sanitizeTokenError(err.message));
        const m = /Download failed (\d+)/.exec(String(err && err.message || ''));
        if (m && m[1] === '404') return sendError(res, 404, 'content_not_found', 'File not found');
        return sendError(res, 502, 'content_failed', 'File content unavailable');
    }
    try {
        const upstreamType = resp.headers && (resp.headers['content-type'] || resp.headers['Content-Type']);
        let disposition = wantsAttachment ? 'attachment' : 'inline';
        let contentType = driveContent.inlineContentType(fileName, upstreamType);
        if (disposition === 'inline' && contentType === '') {
            // 非安全内联类型（如 HTML/脚本/二进制）强制按附件下载，避免同源内联执行
            disposition = 'attachment';
        }
        if (disposition === 'attachment') {
            contentType = driveContent.resolveDownloadMime(fileName, upstreamType);
        }
        res.statusCode = resp.statusCode === 206 ? 206 : 200;
        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', driveContent.buildContentDisposition(disposition, fileName));
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        // 覆盖全局安全头：允许本应用页面内嵌预览（PDF iframe），并禁止内容本身执行脚本（SVG 等）
        res.setHeader('X-Frame-Options', 'SAMEORIGIN');
        res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self'; frame-ancestors 'self'");
        res.setHeader('Accept-Ranges', 'bytes');
        const len = resp.headers && resp.headers['content-length'];
        if (len) res.setHeader('Content-Length', String(len));
        const cr = resp.headers && resp.headers['content-range'];
        if (cr) res.setHeader('Content-Range', String(cr));
        resp.on('error', () => { try { res.destroy(); } catch (e) { /* ignore */ } });
        resp.pipe(res);
        req.on('close', () => { try { resp.destroy(); } catch (e) { /* ignore */ } });
    } catch (err) {
        log('content relay failed for ' + u.username + ': ' + sanitizeTokenError(err.message));
        if (!res.headersSent) sendError(res, 500, 'content_relay_failed', 'Content relay failed');
        else { try { res.destroy(); } catch (e) { /* ignore */ } }
    }
});

// 5.2.0：下载/外部打开前置落盘——服务端把文件流式写入沙箱 downloads/<id>/<safeName>，
// 返回路径交由 ArkTS 原生桥复制到用户选择位置或交给外部应用打开（页面本身不直接执行文件）。
adminApp.post('/api/drive/save-download', requireLogin, async (req, res) => {
    const body = req.body || {};
    const u = resolveConfigUser(res, body.username);
    if (!u) return;
    const fileId = String(body.fileId || body.id || '').trim();
    if (!fileId) return sendError(res, 400, 'missing_id', 'File id required');
    if (!thumbnail.isValidFileId(fileId)) return sendError(res, 400, 'invalid_id', 'Invalid file id');
    try {
        driveContent.pruneDownloads();
        const saved = await driveContent.saveDownload(u.username, fileId, body.fileName || body.name || fileId);
        res.json({ ok: true, path: saved.path, name: saved.name, size: saved.size, cached: !!saved.cached, chunks: Number(saved.chunks) || 0 });
    } catch (err) {
        log('save-download failed for ' + u.username + ': ' + sanitizeTokenError(err.message));
        sendError(res, 500, 'save_download_failed', 'Download failed');
    }
});

// 5.1.0：缩略图只读代理（Huawei Drive Thumbnail:get）；仅登录后可访问，只读账号同样允许；
// 不向浏览器暴露 access token，按「用户+文件」做 TTL/LRU 内存缓存并合并并发回源。
adminApp.get('/api/drive/thumbnail', requireLogin, async (req, res) => {
    const u = resolveConfigUser(res, req.query && req.query.username);
    if (!u) return;
    const fileId = String((req.query && (req.query.fileId || req.query.id)) || '').trim();
    if (!fileId) return sendError(res, 400, 'missing_id', 'File id required');
    try {
        const thumb = await thumbnail.get(u.username, fileId);
        if (!thumb) {
            res.setHeader('Cache-Control', 'private, max-age=60');
            return sendError(res, 404, 'thumbnail_unavailable', 'Thumbnail unavailable');
        }
        res.setHeader('Content-Type', thumb.contentType);
        res.setHeader('Cache-Control', 'private, max-age=600');
        res.setHeader('Content-Length', String(thumb.bytes));
        res.status(200).end(thumb.buffer);
    } catch (err) {
        log('thumbnail fetch failed for ' + u.username + ': ' + sanitizeTokenError(err.message));
        res.setHeader('Cache-Control', 'no-store');
        return sendError(res, 502, 'thumbnail_failed', 'Thumbnail fetch failed');
    }
});

adminApp.post('/api/drive/favorite', requireLogin, async (req, res) => {
    if (!requireFeature(res, 'favorite')) return;
    const body = req.body || {};
    const u = resolveConfigUser(res, body.username);
    if (!u) return;
    const id = String(body.id || '').trim();
    if (!id) return sendError(res, 400, 'missing_id', 'File id required');
    try {
        const updated = await huawei.setFavorite(u.username, id, !!body.favorite);
        try { huawei.setIndexFavorite(u.username, id, !!body.favorite); } catch (idxErr) { /* 索引收藏状态更新失败不影响主流程 */ }
        audit.audit('favorite_update', u.username, { id, favorite: !!body.favorite });
        res.json({ ok: true, file: updated });
    } catch (err) {
        sendError(res, 500, 'favorite_failed', err.message);
    }
});

function publicStorageIndexJob(job) {
    if (!job) return null;
    return {
        jobId: job.jobId,
        state: job.state,
        selection: job.selection,
        usernames: job.usernames.slice(),
        total: job.total,
        done: job.done,
        current: job.current || '',
        progress: job.progress || null,
        results: job.results.slice(),
        startedAt: job.startedAt,
        finishedAt: job.finishedAt,
        error: job.error || '',
        trigger: job.trigger || 'manual',
        auto: !!job.auto,
        mode: job.mode || 'full',
        result: job.result || null
    };
}

function startStorageIndexJob(selection, usernames, meta) {
    const jobId = 'index_' + Date.now() + '_' + crypto.randomBytes(4).toString('hex');
    const job = {
        jobId,
        state: 'running',
        selection,
        usernames: usernames.slice(),
        total: usernames.length,
        done: 0,
        current: usernames[0] || '',
        progress: null,
        results: [],
        startedAt: new Date().toISOString(),
        finishedAt: '',
        error: '',
        trigger: (meta && meta.trigger) || 'manual',
        auto: !!(meta && meta.auto),
        mode: 'full',
        result: null
    };
    let useIncremental = !!(meta && meta.incremental);
    if (useIncremental && autoIndexFullReconcileDue() && (job.trigger === 'interval' || job.trigger === 'missing-index')) {
        useIncremental = false;
    }
    job.mode = useIncremental ? 'incremental' : 'full';
    storageIndexJobs.set(jobId, job);
    currentStorageIndexJobId = jobId;
    setImmediate(async () => {
        try {
            const runner = useIncremental ? huawei.updateStorageIndexIncremental : huawei.buildStorageIndex;
            const data = await runner(usernames, {
                selection,
                onProgress: (p) => { job.current = p.username; job.progress = p; },
                onAccountDone: (p) => {
                    job.done += 1;
                    job.results.push({ username: p.username, ok: true, fileCount: p.files, folderCount: p.folders, totalBytes: p.bytes });
                }
            });
            job.result = data;
            job.state = 'done';
        } catch (err) {
            job.state = 'failed';
            job.error = sanitizeTokenError(err.message);
        }
        job.finishedAt = new Date().toISOString();
        if (job.state === 'done') {
            autoIndexLastMode = job.mode;
            if (job.mode === 'full') autoIndexLastFullAt = job.finishedAt;
        }
        if (job.auto) {
            if (job.state === 'done') {
                autoIndexLastSuccessAt = job.finishedAt;
                autoIndexLastError = '';
            } else {
                autoIndexLastError = job.error || 'failed';
            }
            autoIndexNextRunAt = new Date(Date.now() + AUTO_INDEX_INTERVAL_MS).toISOString();
        } else if (job.state === 'done' && !selection) {
            autoIndexLastSuccessAt = job.finishedAt;
            autoIndexLastError = '';
            autoIndexNextRunAt = new Date(Date.now() + AUTO_INDEX_INTERVAL_MS).toISOString();
        }
        if (autoIndexPendingReason) {
            const pendingReason = autoIndexPendingReason;
            const pendingImmediate = autoIndexPendingImmediate;
            autoIndexPendingReason = '';
            autoIndexPendingImmediate = false;
            scheduleAutoIndex(pendingReason, pendingImmediate);
        }
    });
    return job;
}

function autoIndexTargets() {
    return config.getUsers().map(u => u.username).filter(Boolean);
}

function autoIndexRunning() {
    const job = currentStorageIndexJobId ? storageIndexJobs.get(currentStorageIndexJobId) : null;
    return !!(job && job.state === 'running');
}

function autoIndexFullReconcileDue() {
    const last = Date.parse(autoIndexLastFullAt || '');
    if (!Number.isFinite(last)) return true;
    return Date.now() - last >= AUTO_INDEX_FULL_RECONCILE_MS;
}

function storageIndexAutoMeta() {
    return {
        enabled: storageIndexSchedulerStarted,
        intervalMs: AUTO_INDEX_INTERVAL_MS,
        intervalMinutes: Math.max(1, Math.round(AUTO_INDEX_INTERVAL_MS / 60000)),
        running: autoIndexRunning(),
        pending: !!autoIndexPendingReason || !!storageIndexDebounceTimer,
        lastAttemptAt: autoIndexLastAttemptAt,
        lastSuccessAt: autoIndexLastSuccessAt,
        lastError: autoIndexLastError,
        lastReason: autoIndexLastReason,
        lastMode: autoIndexLastMode,
        lastFullAt: autoIndexLastFullAt,
        nextRunAt: autoIndexNextRunAt
    };
}

function scheduleAutoIndex(reason, immediate) {
    if (!storageIndexSchedulerStarted) return null;
    const targets = autoIndexTargets();
    if (!targets.length) return null;
    if (autoIndexRunning()) {
        autoIndexPendingReason = reason || 'change';
        autoIndexPendingImmediate = !!immediate || autoIndexPendingImmediate;
        return null;
    }
    if (immediate) {
        if (storageIndexDebounceTimer) {
            clearTimeout(storageIndexDebounceTimer);
            storageIndexDebounceTimer = null;
        }
        const r = reason || 'change';
        autoIndexLastAttemptAt = new Date().toISOString();
        autoIndexLastReason = r;
        autoIndexNextRunAt = '';
        return startStorageIndexJob('', targets, { trigger: r, auto: true, incremental: true });
    }
    autoIndexPendingReason = reason || 'change';
    if (storageIndexDebounceTimer) clearTimeout(storageIndexDebounceTimer);
    storageIndexDebounceTimer = setTimeout(() => {
        storageIndexDebounceTimer = null;
        const r = autoIndexPendingReason || 'change';
        const pendingImmediate = autoIndexPendingImmediate;
        autoIndexPendingReason = '';
        autoIndexPendingImmediate = false;
        scheduleAutoIndex(r, pendingImmediate || true);
    }, AUTO_INDEX_DEBOUNCE_MS);
    if (typeof storageIndexDebounceTimer.unref === 'function') storageIndexDebounceTimer.unref();
    return null;
}

function markStorageIndexDirty(reason) {
    if (!storageIndexSchedulerStarted) return;
    if (!autoIndexTargets().length) return;
    scheduleAutoIndex(reason || 'change', false);
}

function tickStorageIndexAuto() {
    if (!storageIndexSchedulerStarted) return;
    if (!autoIndexTargets().length) {
        autoIndexNextRunAt = '';
        return;
    }
    if (autoIndexRunning()) return;
    const stored = huawei.getStorageIndex('');
    if (!stored || !stored.builtAt) {
        scheduleAutoIndex('missing-index', true);
        return;
    }
    const built = Date.parse(stored.builtAt);
    if (!Number.isFinite(built) || Date.now() - built >= AUTO_INDEX_INTERVAL_MS) {
        scheduleAutoIndex('interval', true);
    } else {
        autoIndexNextRunAt = new Date(built + AUTO_INDEX_INTERVAL_MS).toISOString();
        if (!autoIndexLastSuccessAt) autoIndexLastSuccessAt = stored.builtAt;
    }
}

function startStorageIndexScheduler() {
    if (storageIndexSchedulerStarted) return;
    storageIndexSchedulerStarted = true;
    const stored = huawei.getStorageIndex('');
    if (stored && stored.builtAt) {
        autoIndexLastSuccessAt = stored.builtAt;
        autoIndexLastFullAt = stored.builtAt;
    }
    tickStorageIndexAuto();
    if (!storageIndexTimer) {
        const tickMs = 3000;
        storageIndexTimer = setInterval(tickStorageIndexAuto, tickMs);
        if (typeof storageIndexTimer.unref === 'function') storageIndexTimer.unref();
    }
}

function stopStorageIndexScheduler() {
    storageIndexSchedulerStarted = false;
    if (storageIndexTimer) {
        clearInterval(storageIndexTimer);
        storageIndexTimer = null;
    }
    if (storageIndexDebounceTimer) {
        clearTimeout(storageIndexDebounceTimer);
        storageIndexDebounceTimer = null;
    }
    autoIndexPendingReason = '';
    autoIndexPendingImmediate = false;
}

adminApp.get('/api/drive/storage-analysis/index', requireLogin, (req, res) => {
    if (!requireFeature(res, 'storageAnalysis')) return;
    const selection = String((req.query && req.query.username) || '').trim();
    const stored = huawei.getStorageIndex(selection);
    if (!stored) return res.json({ ok: true, ready: false, result: null, autoUpdate: storageIndexAutoMeta() });
    const result = {
        selection: stored.selection,
        usernames: stored.usernames,
        builtAt: stored.builtAt,
        fileCount: stored.fileCount,
        folderCount: stored.folderCount,
        totalBytes: stored.totalBytes,
        categories: stored.categories,
        largest: stored.largest,
        accounts: stored.accounts,
        errors: stored.errors
    };
    huawei.attachIndexPaths(result, stored.tree);
    res.json({ ok: true, ready: true, result, autoUpdate: storageIndexAutoMeta() });
});

adminApp.post('/api/drive/storage-analysis/index', requireLogin, (req, res) => {
    if (!requireFeature(res, 'storageAnalysis')) return;
    const body = req.body || {};
    const rawUser = String(body.username || '').trim();
    let selection = '';
    let targets = [];
    if (rawUser) {
        const u = resolveConfigUser(res, rawUser);
        if (!u) return;
        selection = u.username;
        targets = [u.username];
    } else {
        targets = config.getUsers().map(u => u.username);
    }
    if (!targets.length) return sendError(res, 400, 'no_accounts', 'No accounts configured');
    const running = currentStorageIndexJobId ? storageIndexJobs.get(currentStorageIndexJobId) : null;
    if (running && running.state === 'running') {
        return res.status(409).json({ ok: false, code: 'index_running', jobId: running.jobId, error: 'Index job already running' });
    }
    if (storageIndexDebounceTimer) {
        clearTimeout(storageIndexDebounceTimer);
        storageIndexDebounceTimer = null;
    }
    autoIndexPendingReason = '';
    autoIndexPendingImmediate = false;
    const job = startStorageIndexJob(selection, targets, { trigger: 'manual', auto: false });
    res.status(202).json({ ok: true, jobId: job.jobId });
});

adminApp.get('/api/drive/storage-analysis/index-status', requireLogin, (req, res) => {
    if (!requireFeature(res, 'storageAnalysis')) return;
    const explicitJobId = req.query && req.query.jobId ? String(req.query.jobId) : '';
    const jobId = explicitJobId || currentStorageIndexJobId;
    const job = jobId ? storageIndexJobs.get(jobId) : null;
    if (!job) {
        if (!explicitJobId) return res.json({ ok: true, job: null, autoUpdate: storageIndexAutoMeta() });
        return sendError(res, 404, 'job_not_found', 'Index job not found');
    }
    const publicJob = publicStorageIndexJob(job);
    res.json(Object.assign({ ok: true, job: publicJob, autoUpdate: storageIndexAutoMeta() }, publicJob));
});

adminApp.get('/api/drive/storage-analysis/index/tree', requireLogin, (req, res) => {
    if (!requireFeature(res, 'storageAnalysis')) return;
    const selection = String((req.query && req.query.username) || '').trim();
    const pathValue = String((req.query && req.query.path) || '/');
    try {
        const data = huawei.getStorageIndexTree(selection, pathValue);
        res.json(Object.assign({ ok: true }, data));
    } catch (err) {
        sendError(res, 400, 'index_not_ready', err.message);
    }
});

adminApp.get('/api/drive/storage-analysis', requireLogin, async (req, res) => {
    if (!requireFeature(res, 'storageAnalysis')) return;
    const u = resolveConfigUser(res, req.query && req.query.username);
    if (!u) return;
    try {
        const data = await huawei.analyzeStorage(u.username, { force: req.query && req.query.refresh === '1' });
        res.json(Object.assign({ ok: true }, data));
    } catch (err) {
        sendError(res, 500, 'storage_analysis_failed', err.message);
    }
});

adminApp.post('/api/drive/batch', requireLogin, async (req, res) => {
    const body = req.body || {};
    const u = resolveConfigUser(res, body.username);
    if (!u) return;
    const action = String(body.action || '').trim();
    const ids = normalizeIds(body);
    if (!ids.length) return sendError(res, 400, 'missing_ids', 'File ids required');
    const allowed = new Set(['recycle', 'delete', 'restore', 'favorite', 'unfavorite']);
    if (!allowed.has(action)) return sendError(res, 400, 'invalid_action', 'Unsupported batch action');
    if ((action === 'recycle' || action === 'delete' || action === 'restore') && rejectReadonly(res, u)) return;
    if ((action === 'favorite' || action === 'unfavorite') && !features.isEnabled('favorite')) return sendError(res, 403, 'feature_disabled', 'Feature disabled: favorite');
    if (action === 'recycle' && !features.isEnabled('recycleBin')) return sendError(res, 403, 'feature_disabled', 'Feature disabled: recycleBin');
    if (action === 'delete' && String(body.confirmWord || '') !== 'DELETE') {
        return sendError(res, 400, 'confirm_required', 'Type DELETE to confirm permanent deletion');
    }
    const results = [];
    for (const id of ids) {
        try {
            if (action === 'recycle') await huawei.recycleFile(u.username, id);
            else if (action === 'delete') await huawei.deleteFilePermanently(u.username, id);
            else if (action === 'restore') await huawei.restoreFile(u.username, id);
            else if (action === 'favorite') { await huawei.setFavorite(u.username, id, true); try { huawei.setIndexFavorite(u.username, id, true); } catch (idxErr) {} }
            else if (action === 'unfavorite') { await huawei.setFavorite(u.username, id, false); try { huawei.setIndexFavorite(u.username, id, false); } catch (idxErr) {} }
            results.push({ id, ok: true });
        } catch (err) {
            results.push({ id, ok: false, error: sanitizeTokenError(err.message) });
        }
    }
    const okCount = results.filter(r => r.ok).length;
    if (okCount > 0 && ['recycle', 'delete', 'restore'].includes(action)) markStorageIndexDirty('batch-' + action);
    audit.audit('batch_' + action, u.username, { count: ids.length, ok: okCount });
    res.json({ ok: true, action, results, okCount: results.filter(r => r.ok).length, failedCount: results.filter(r => !r.ok).length });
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
        const now = Date.now();
        config.getUsers().push({
            username,
            password,
            token: tokenData,
            huawei: userInfo,
            accessMode: 'readwrite',
            tokenMeta: { expiresAt: now + (Number(tokenData.expires_in) || 3600) * 1000, refreshedAt: now, expiresIn: Number(tokenData.expires_in) || 3600, lastError: '', failCount: 0 }
        });
        config.saveConfig();
        webdavServer.addRuntimeUser(username, password);
        audit.audit('user_add', username, { ok: true });
        scheduleAutoIndex('add-user', true);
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
        huawei.pruneStorageIndexForMissingAccounts();
        audit.audit('config_import', '', { count: config.getUsers().length, ok: results.filter(r => r.ok).length });
        scheduleAutoIndex('import', true);
        res.json({ ok: true, success: true, count: config.getUsers().length, running: webdavServer.getIsRunning(), warning: startError, results });
    } catch (err) {
        sendError(res, 400, 'import_failed', err.message);
    }
});

adminApp.get('/api/diagnostics', requireLogin, (req, res) => {
    const store = config.getConfigStore();
    const summary = buildSummary();
    res.json({
        ok: true,
        generatedAt: new Date().toISOString(),
        version: APP_VERSION,
        runtime: {
            node: process.version,
            platform: process.platform,
            arch: process.arch,
            adminPort: Number(ADMIN_PORT) || 3000,
            webdavPort: summary.webdavPort,
            listenMode: summary.listenMode,
            passwordPolicy: summary.passwordPolicy,
            webdavRunning: !!summary.running,
            userCount: summary.userCount,
            configVersion: store.version,
            configReadOnly: !!store.readOnly,
            logFile: logger.logFileInfo()
        },
        logs: logger.readLogTail(128 * 1024),
        audit: audit.listAudit(50)
    });
});

adminApp.get('/api/diagnostics/logs/export', requireLogin, (req, res) => {
    try {
        const summary = buildSummary();
        const lines = [];
        lines.push('CloudDock Pro Tray Diagnostics');
        lines.push('Generated: ' + new Date().toISOString());
        lines.push('Version: ' + APP_VERSION);
        lines.push('Node: ' + process.version + ' · ' + process.platform + '/' + process.arch);
        lines.push('Admin port: ' + (Number(ADMIN_PORT) || 3000));
        lines.push('WebDAV port: ' + summary.webdavPort + ' · listen: ' + summary.listenMode + ' · password policy: ' + summary.passwordPolicy);
        lines.push('WebDAV running: ' + (summary.running ? 'yes' : 'no'));
        lines.push('Users: ' + summary.userCount);
        lines.push('Config: v' + config.getConfigStore().version + (config.getConfigStore().readOnly ? ' (read-only)' : ''));
        lines.push('Log file: ' + logger.LOG_FILE);
        lines.push('');
        lines.push('--- runtime log ---');
        lines.push(logger.readLogTail(256 * 1024));
        lines.push('');
        lines.push('--- recent audit ---');
        const entries = audit.listAudit(100);
        for (const entry of entries) lines.push(JSON.stringify(entry));
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="webdav-diagnostics.log"');
        res.send(lines.join('\n'));
    } catch (err) {
        sendError(res, 500, 'diagnostics_export_failed', err.message);
    }
});

async function startAdminServer() {
    // 4.2.10：启动本机回环 OAuth 回调监听（127.0.0.1:53682），端口占用仅记录日志不阻断主服务
    oauthListener.startListener(ADMIN_PORT).catch(() => {});
    return new Promise((resolve) => {
        adminApp.listen(ADMIN_PORT, '127.0.0.1', () => {
            console.log(`Admin panel started on port ${ADMIN_PORT} (localhost only)`);
            log('Admin panel started on port ' + ADMIN_PORT + ' (localhost only)');
            startStorageIndexScheduler();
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
    startStorageIndexScheduler,
    stopStorageIndexScheduler,
    storageIndexAutoMeta,
    sameOrigin,
    safeEqual,
    getLang,
    getTheme
};