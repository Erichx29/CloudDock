/* This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav
 * (https://github.com/RzdPai/Huawei_Cloud_Webdav), licensed under AGPL-3.0.
 * Modifications: modularization, i18n, CSRF/CSP, config v2 migration, password
 * policy, config import/export, HarmonyOS adaptation (2026-12-23..2026-12-26).
 * See the project LICENSE and NOTICE files for full license text and attribution.
 */
const HTTPS = require('https');
const QS = require('querystring');
const crypto = require('crypto');
const config = require('./config');
const { log, debug } = require('./logger');
const credentials = require('./credentials');

// 5.0.0：OAuth 凭据外部注入（运行时/环境变量/凭据文件/内置兜底）；公开版清空 BUILTIN 后由用户 BYO 提供
const DEFAULT_CREDENTIALS = credentials.BUILTIN;
const CLIENT_ID = DEFAULT_CREDENTIALS.clientId;
const CLIENT_SECRET = DEFAULT_CREDENTIALS.clientSecret;
const REDIRECT_URI = DEFAULT_CREDENTIALS.redirectUri;
const SCOPE = DEFAULT_CREDENTIALS.scope;

/** 构造带动态一次性 state 的授权地址（随机 state 防 CSRF） */
function buildAuthorizeUrl(state) {
    return credentials.buildAuthorizeUrl(state);
}
// 兼容导出（实际授权流程使用 buildAuthorizeUrl + credentials 动态取值）
// 公开版首次启动时无内置凭据且未配置 BYO：此兼容导出安全降级为空串，避免模块加载即抛错导致 Node 启动失败
let AUTHORIZE_URL = '';
try {
    AUTHORIZE_URL = credentials.buildAuthorizeUrl('webdav_huawei');
} catch (e) {
    AUTHORIZE_URL = '';
}

const keepAliveAgent = new HTTPS.Agent({
    keepAlive: true,
    keepAliveMsecs: 15000,
    maxSockets: 100,
    maxFreeSockets: 10
});

const refreshingTokens = {};

function httpsRequest(options, postData = null) {
    if (!options.agent) options.agent = keepAliveAgent;
    return new Promise((resolve, reject) => {
        const req = HTTPS.request(options, (res) => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, raw: Buffer.concat(chunks).toString('utf8') }));
            res.on('error', reject);
        });
        req.on('error', reject);
        if (postData) req.write(postData);
        req.end();
    });
}

async function getHuaweiUserInfo(accessToken) {
    const res = await httpsRequest({
        hostname: 'driveapis.cloud.huawei.com.cn',
        path: '/drive/v1/about?fields=*',
        headers: { 'Authorization': `Bearer ${accessToken}`, 'Accept': 'application/json' }
    });
    return JSON.parse(res.raw);
}

async function authorizeNewUser(rl) {
    console.log(buildAuthorizeUrl('webdav_huawei'));
    const c = credentials.getCredentials();
    if (!c) throw new Error('OAuth credentials not configured');
    const code = (await new Promise(r => rl.question('Token: ', r))).trim();
    const postData = QS.stringify({ grant_type: 'authorization_code', code, client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: c.redirectUri });
    const { raw } = await httpsRequest({
        hostname: 'oauth-login.cloud.huawei.com', port: 443, path: '/oauth2/v3/token', method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(postData, 'utf8') }
    }, postData);
    const result = config.safeJsonParse(raw);
    if (!result.success || result.data.error) throw new Error('Auth failed');
    return result.data;
}

async function exchangeAuthCode(code) {
    const c = credentials.getCredentials();
    if (!c) throw new Error('OAuth credentials not configured');
    const postData = QS.stringify({ grant_type: 'authorization_code', code, client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: c.redirectUri });
    const { raw } = await httpsRequest({
        hostname: 'oauth-login.cloud.huawei.com', port: 443, path: '/oauth2/v3/token', method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(postData, 'utf8') }
    }, postData);
    const result = config.safeJsonParse(raw);
    if (!result.success || result.data.error) throw new Error(result.data?.error_description || 'Auth failed');
    return result.data;
}

function usernameFromUserObject(user) {
    if (!user) return null;
    if (typeof user === 'string') return config.normalizeUsername(user);
    const fields = ['username', 'userName', 'login', 'name', 'uid', 'id', '_username', '_name', 'displayName', 'account', 'user'];
    for (const f of fields) {
        const v = user[f];
        if (v && typeof v === 'string') return config.normalizeUsername(v);
    }
    return null;
}

function getHeaderCaseInsensitive(headers, name) {
    if (!headers) return null;
    const lower = name.toLowerCase();
    for (const key of Object.keys(headers)) if (key.toLowerCase() === lower) return headers[key];
    return null;
}

function parseBasicAuthHeader(authHeader) {
    if (!authHeader || typeof authHeader !== 'string') return null;
    const m = authHeader.match(/^Basic\s+(.+)$/i);
    if (!m) return null;
    try {
        const decoded = Buffer.from(m[1], 'base64').toString('utf8');
        const idx = decoded.indexOf(':');
        if (idx < 0) return null;
        return { username: decoded.slice(0, idx), password: decoded.slice(idx + 1) };
    } catch (e) { return null; }
}

function usernameFromBasicAuthHeader(authHeader) {
    const parsed = parseBasicAuthHeader(authHeader);
    return parsed ? config.normalizeUsername(parsed.username) : null;
}

/** 校验 WebDAV Basic Auth 的用户名与密码是否匹配配置用户（常量时间比较密码） */
function verifyBasicAuthPassword(authHeader, configUser) {
    const parsed = parseBasicAuthHeader(authHeader);
    if (!parsed || !configUser) return false;
    if (config.normalizeUsername(parsed.username) !== config.normalizeUsername(configUser.username)) return false;
    const a = Buffer.from(String(parsed.password || ''), 'utf8');
    const b = Buffer.from(String(configUser.password || ''), 'utf8');
    if (a.length === 0 || a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

function extractUsernameFromCtx(ctx) {
    const userCandidates = [ctx?.user, ctx?.context?.user, ctx?.rootContext?.user, ctx?.requestContext?.user, ctx?.context?.request?.user, ctx?.rootContext?.request?.user];
    for (const u of userCandidates) { const name = usernameFromUserObject(u); if (name) return name; }
    const headerCandidates = [ctx?.headers, ctx?.request?.headers, ctx?.context?.headers, ctx?.context?.request?.headers, ctx?.rootContext?.request?.headers];
    for (const h of headerCandidates) { const auth = getHeaderCaseInsensitive(h, 'authorization'); const name = usernameFromBasicAuthHeader(auth); if (name) return name; }
    debug(`Cannot extract username. ctx keys: ${Object.keys(ctx || {}).join(', ')}`);
    return null;
}

function resolveUser(ctx) {
    const username = extractUsernameFromCtx(ctx);
    if (!username) return null;
    if (username.startsWith('_') || username === 'anonymous' || username === 'default') return null;
    const configUser = config.findConfigUser(username);
    if (!configUser) { debug(`User "${username}" not found in config`); return null; }
    const normalized = config.normalizeUsername(configUser.username);
    debug(`Resolved user: ${normalized}`);
    return normalized;
}

function requireUser(ctx, callback) {
    const user = resolveUser(ctx);
    if (!user) callback(require('webdav-server').v2.Errors.BadAuthentication);
    return user;
}

function withUser(ctx, callback, handler) {
    const username = requireUser(ctx, callback);
    if (!username) return;
    Promise.resolve(handler(username)).then(result => callback(null, result)).catch(err => callback(err));
}

function buildTokenRefreshPayload(refreshToken) {
    const c = credentials.getCredentials();
    if (!c) throw new Error('OAuth credentials not configured');
    return QS.stringify({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: c.clientId,
        client_secret: c.clientSecret
    });
}

async function refreshToken(username) {
    const u = config.findConfigUser(username);
    if (!u) throw new Error('No user');
    const key = config.userKey(username);
    if (refreshingTokens[key]) return refreshingTokens[key];
    refreshingTokens[key] = (async () => {
        try {
            if (!u.token || !u.token.refresh_token) throw new Error('Refresh token missing');
            const postData = buildTokenRefreshPayload(u.token.refresh_token);
            const { raw } = await httpsRequest({
                hostname: 'oauth-login.cloud.huawei.com', port: 443, path: '/oauth2/v3/token', method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(postData, 'utf8') }
            }, postData);
            const result = config.safeJsonParse(raw);
            if (!result.success || result.data.error) throw new Error('Refresh failed');
            const current = config.findConfigUser(username) || u;
            if (!result.data.refresh_token) result.data.refresh_token = current.token.refresh_token;
            current.token = result.data;
            config.saveConfig();
        } finally { delete refreshingTokens[key]; }
    })();
    return refreshingTokens[key];
}

function getUserToken(username) {
    const u = config.findConfigUser(username);
    if (!u || !u.token || !u.token.access_token) return null;
    return u.token;
}

async function requestWithTokenRetry(username, requestFn) {
    let token = getUserToken(username);
    if (!token) throw new Error('No token');
    let res = await requestFn(token);
    if (res.statusCode === 401) {
        await refreshToken(username);
        token = getUserToken(username);
        if (!token) throw new Error('Token refresh failed');
        res = await requestFn(token);
    }
    return res;
}

async function apiRequest(username, method, path, body = null, extra = {}) {
    const make = async (token) => {
        const opt = {
            hostname: 'driveapis.cloud.huawei.com.cn', path, method,
            headers: { 'Authorization': `Bearer ${token.access_token}`, 'Accept': 'application/json', ...extra }
        };
        let post = null;
        if (body && typeof body === 'object') { post = JSON.stringify(body); opt.headers['Content-Type'] = 'application/json'; opt.headers['Content-Length'] = Buffer.byteLength(post); }
        else if (typeof body === 'string') { post = body; opt.headers['Content-Length'] = Buffer.byteLength(post); }
        return await httpsRequest(opt, post);
    };
    return await requestWithTokenRetry(username, make);
}

async function recycleFile(username, fileId) {
    return await apiJSON(username, 'PATCH', `/drive/v1/files/${encodeURIComponent(fileId)}?fields=*`, { recycled: true });
}

async function apiJSON(username, method, path, body = null, extra = {}) {
    const res = await apiRequest(username, method, path, body, extra);
    const parsed = config.safeJsonParse(res.raw);
    if (!parsed.success || (parsed.data && parsed.data.error)) throw new Error(parsed.data?.error?.message || `API error ${res.statusCode}`);
    return parsed.data;
}

async function updateAllHuaweiInfo() {
    for (let u of config.getUsers()) {
        try { const info = await getHuaweiUserInfo(u.token.access_token); if (!info.error) u.huawei = info; } catch (e) {}
    }
    config.saveConfig();
}

module.exports = {
    CLIENT_ID, CLIENT_SECRET, REDIRECT_URI, SCOPE, AUTHORIZE_URL, buildAuthorizeUrl, credentials,
    keepAliveAgent, httpsRequest, getHuaweiUserInfo, authorizeNewUser, exchangeAuthCode,
    usernameFromUserObject, getHeaderCaseInsensitive, parseBasicAuthHeader, usernameFromBasicAuthHeader, verifyBasicAuthPassword,
    extractUsernameFromCtx, resolveUser, requireUser, withUser,
    buildTokenRefreshPayload, refreshToken, getUserToken, requestWithTokenRetry,
    apiRequest, apiJSON, recycleFile, updateAllHuaweiInfo
};
