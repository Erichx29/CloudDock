/* 5.0.0 工程底座：OAuth 凭据外部注入接口
 * 优先级：运行时注入 > 环境变量 > 外部凭据文件 > 内置默认凭据
 * 私有版保留内置凭据（默认行为不变）；公开版（BYO）去掉内置凭据后，
 * 用户通过导入自己的凭据文件（clientId/clientSecret/redirectUri/scope）
 * 即可获得与私有版完全一致的 OAuth + WebDAV 运行能力。
 *
 * This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav, AGPL-3.0.
 */
const FS = require('fs');
const PATH = require('path');
const store = require('./secure-store');

// 与 oauth-listener.js 监听端口保持一致（支持 OAUTH_CALLBACK_PORT 覆盖）
const LISTEN_PORT = parseInt(process.env.OAUTH_CALLBACK_PORT || '53682', 10);
const DEFAULT_SCOPE = 'openid+profile+https://www.huawei.com/auth/drive+https://www.huawei.com/auth/drive.file';
// 仅允许本机回环回调，且端口必须与 oauth-listener.js 监听端口一致（防止注入外部回调地址导致 code 泄漏）
const ALLOWED_REDIRECT = new RegExp('^http://127\\.0\\.0\\.1:' + LISTEN_PORT + '/$');

// 私有版内置凭据；公开版发版时应将本对象值清空（由用户导入凭据文件提供）
const BUILTIN = {
    clientId: '',
    clientSecret: '',
    redirectUri: 'http://127.0.0.1:' + LISTEN_PORT + '/',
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
    if (!ALLOWED_REDIRECT.test(redirectUri)) throw new Error('redirectUri must be a loopback URL');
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

/** 获取当前生效凭据；无任何凭据时返回 null（公开版未导入凭据的状态） */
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

/** 运行时注入凭据（管理页导入接口调用）；传 null 清除运行时注入 */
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

/** 导入凭据文件：校验后写入 <webdav-src>/oauth-credentials.json 并立即生效 */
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

/** 5.3.0：BYO 能力开关（公开版构建/部署启用；私有版默认关闭） */
function isByoEnabled() {
    return isPublicEdition() || process.env.CLOUDDOCK_BYO_CREDENTIALS === '1' || process.env.WEBDAV_BYO_CREDENTIALS === '1';
}

function byoError(code, message) {
    const err = new Error(message || code);
    err.code = code;
    return err;
}

/** 管理页展示用凭据状态（绝不包含 clientSecret） */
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

/** 读取已保存凭据文件里的 secret（仅用于留空提交时沿用旧值） */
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

/** 管理页保存 BYO 凭据：校验后以 0600 原子写入沙箱文件并立即生效（空 secret 沿用已保存值） */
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

/** 清除 BYO 凭据文件与运行时注入（私有版回退内置凭据，公开版回到未配置） */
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
