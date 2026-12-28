/* 5.0.0：OAuth 凭据外部注入 + 公开版（BYO）前置接口
 * 优先级：运行时注入 > 环境变量 > 外部凭据文件 > 内置默认凭据
 * 私有版保留内置凭据（默认行为不变）；公开版（拆分为 6.0.0）清空 BUILTIN 并开启
 * CLOUDDOCK_BYO_CREDENTIALS=1 后，由用户在管理页填写自建 AGC 应用凭据（0600 沙箱文件）。
 *
 * This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav, AGPL-3.0.
 */
const FS = require('fs');
const PATH = require('path');
const store = require('./secure-store');

const DEFAULT_SCOPE = 'openid+profile+https://www.huawei.com/auth/drive+https://www.huawei.com/auth/drive.file';
// 方案B：仅允许本机回环回调，且端口需与 oauth-listener.js 监听端口一致（防注入外部回调地址泄漏 code）
const LISTEN_PORT = parseInt(process.env.OAUTH_CALLBACK_PORT || '53682', 10);
const ALLOWED_REDIRECT = new RegExp('^http://127\\.0\\.0\\.1:' + LISTEN_PORT + '/$');
const ALLOWED_REDIRECT_HINT = 'redirectUri must be a loopback URL';
const BUILTIN_REDIRECT = 'http://127.0.0.1:' + LISTEN_PORT + '/';

// 公开版无内置凭据：clientId / clientSecret 留空，由用户在管理页填写自建 AGC 应用凭据（BYO）
const BUILTIN = {
    clientId: '',
    clientSecret: '',
    redirectUri: BUILTIN_REDIRECT,
    scope: DEFAULT_SCOPE
};
const CREDENTIALS_FILE = process.env.WEBDAV_OAUTH_CREDENTIALS_FILE ||
    PATH.join(__dirname, '..', 'oauth-credentials.json');

let injected = null;
let injectedSource = null;
let lastSource = 'builtin';

function normalizeCredentials(raw) {
    if (!raw || typeof raw !== 'object') throw new Error('credentials must be an object');
    const clientId = String(raw.clientId || '').trim();
    const clientSecret = String(raw.clientSecret || '').trim();
    const redirectUri = String(raw.redirectUri || '').trim();
    const scope = String(raw.scope || '').trim() || DEFAULT_SCOPE;
    if (!/^\d+$/.test(clientId)) throw new Error('invalid clientId');
    if (!clientSecret || clientSecret.length < 8) throw new Error('invalid clientSecret');
    if (!ALLOWED_REDIRECT.test(redirectUri)) throw new Error(ALLOWED_REDIRECT_HINT);
    return { clientId, clientSecret, redirectUri, scope };
}

function fromEnv() {
    if (!process.env.WEBDAV_CLIENT_ID || !process.env.WEBDAV_CLIENT_SECRET) return null;
    return normalizeCredentials({
        clientId: process.env.WEBDAV_CLIENT_ID,
        clientSecret: process.env.WEBDAV_CLIENT_SECRET,
        redirectUri: process.env.WEBDAV_REDIRECT_URI || BUILTIN.redirectUri,
        scope: process.env.WEBDAV_SCOPE || BUILTIN.scope
    });
}

function fromFile(filePath) {
    const p = filePath || CREDENTIALS_FILE;
    const raw = store.readText(p);
    if (raw === null) return null;
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (e) {
        throw new Error('invalid credentials file JSON: ' + e.message);
    }
    return normalizeCredentials(parsed);
}

/** 公开版（6.0.0）：构建期/启动期注入 CLOUDDOCK_PUBLIC_EDITION=1，清空内置凭据并要求 BYO */
function isPublicEdition() {
    return process.env.CLOUDDOCK_PUBLIC_EDITION === '1';
}

function builtinCredentials() {
    if (isPublicEdition()) return null;
    if (BUILTIN.clientId && BUILTIN.clientSecret) {
        return normalizeCredentials(BUILTIN);
    }
    return null;
}

function getCredentials() {
    if (injected) { lastSource = injectedSource || 'runtime'; return injected; }
    const env = fromEnv();
    if (env) { lastSource = 'env'; return env; }
    const file = fromFile();
    if (file) { lastSource = 'file'; return file; }
    const builtin = builtinCredentials();
    lastSource = builtin ? 'builtin' : 'none';
    return builtin;
}

function hasCredentials() {
    return getCredentials() !== null;
}

function source() {
    getCredentials();
    return lastSource;
}

function setCredentials(raw) {
    injected = raw ? normalizeCredentials(raw) : null;
    injectedSource = injected ? 'runtime' : null;
    return getCredentials();
}

function clearCredentials() {
    injected = null;
    injectedSource = null;
    return getCredentials();
}

function loadCredentialsFile(filePath) {
    const creds = fromFile(filePath);
    if (!creds) throw new Error('credentials file not found: ' + (filePath || CREDENTIALS_FILE));
    const target = filePath ? PATH.resolve(filePath) : CREDENTIALS_FILE;
    store.writeTextAtomic(target, JSON.stringify(creds, null, 2), { mode: 0o600 });
    injected = creds;
    injectedSource = 'file';
    lastSource = 'file';
    return creds;
}

function buildAuthorizeUrl(state) {
    const c = getCredentials();
    if (!c) throw new Error('OAuth credentials not configured');
    const st = state || 'webdav_huawei';
    return 'https://oauth-login.cloud.huawei.com/oauth2/v3/authorize?response_type=code&access_type=offline&state=' +
        encodeURIComponent(st) + '&client_id=' + c.clientId + '&redirect_uri=' +
        encodeURIComponent(c.redirectUri) + '&scope=' + c.scope;
}

/** 公开版 BYO 开关（构建/部署环境变量开启；私有版默认关闭） */
function isByoEnabled() {
    return isPublicEdition() || process.env.CLOUDDOCK_BYO_CREDENTIALS === '1' || process.env.WEBDAV_BYO_CREDENTIALS === '1';
}

function byoError(code, message) {
    const err = new Error(message || code);
    err.code = code;
    return err;
}

/** 管理页凭据状态（绝不返回 clientSecret） */
function adminStatus() {
    let configured = false;
    let sourceName = 'none';
    let clientId = '';
    let redirectUri = '';
    let scope = '';
    try {
        const c = getCredentials();
        if (c) {
            configured = true;
            sourceName = lastSource;
            clientId = c.clientId;
            redirectUri = c.redirectUri;
            scope = c.scope;
        }
    } catch (e) {
        sourceName = 'error';
    }
    return {
        enabled: isByoEnabled(),
        configured,
        source: sourceName,
        clientId,
        redirectUri,
        scope,
        hasFile: store.exists(CREDENTIALS_FILE),
        builtinAvailable: !isPublicEdition() && !!(BUILTIN.clientId && BUILTIN.clientSecret)
    };
}

function savedFileSecret() {
    try {
        const raw = store.readText(CREDENTIALS_FILE);
        if (raw === null) return '';
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed.clientSecret === 'string' ? parsed.clientSecret.trim() : '';
    } catch (e) {
        return '';
    }
}

function persistCredentialsFile(creds) {
    store.writeTextAtomic(CREDENTIALS_FILE, JSON.stringify(creds, null, 2), { mode: 0o600 });
}

function saveByoCredentials(raw) {
    if (!isByoEnabled()) throw byoError('byo_disabled', 'BYO credentials are disabled in this build');
    const input = raw && typeof raw === 'object' ? Object.assign({}, raw) : {};
    if (!input.clientSecret) {
        const kept = savedFileSecret();
        if (kept) input.clientSecret = kept;
    }
    if (!input.scope) input.scope = DEFAULT_SCOPE;
    if (!input.redirectUri) input.redirectUri = BUILTIN.redirectUri;
    const creds = normalizeCredentials(input);
    persistCredentialsFile(creds);
    injected = creds;
    injectedSource = 'file';
    lastSource = 'file';
    return adminStatus();
}

function resetByoCredentials() {
    if (!isByoEnabled()) throw byoError('byo_disabled', 'BYO credentials are disabled in this build');
    try {
        store.remove(CREDENTIALS_FILE);
    } catch (e) { /* best-effort */ }
    injected = null;
    injectedSource = null;
    return adminStatus();
}

module.exports = {
    BUILTIN, CREDENTIALS_FILE, DEFAULT_SCOPE,
    normalizeCredentials, getCredentials, hasCredentials, source,
    setCredentials, clearCredentials, loadCredentialsFile, buildAuthorizeUrl,
    isByoEnabled, isPublicEdition, adminStatus, saveByoCredentials, resetByoCredentials
};
