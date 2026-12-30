/* This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav
 * (https://github.com/RzdPai/Huawei_Cloud_Webdav), licensed under AGPL-3.0.
 * Modifications: modularization, i18n, CSRF/CSP, config v2 migration, password
 * policy, config import/export, HarmonyOS adaptation (2026-12-23..2026-12-26).
 * See the project LICENSE and NOTICE files for full license text and attribution.
 */
const HTTP = require('http');
const PATH = require('path');
const webdav = require('webdav-server').v2;
const config = require('./config');
const huawei = require('./huawei');
const driveFs = require('./drive-fs');
const features = require('./features');
const refresh = require('./refresh');
const settings = require('./settings');
const { log, debug } = require('./logger');

const DEFAULT_WEBDAV_PORT = 1900;
const ERR_BAD_AUTH = webdav.Errors.BadAuthentication;
const READONLY_WRITE_METHODS = new Set(['PUT', 'DELETE', 'MKCOL', 'MOVE', 'COPY', 'PROPPATCH', 'LOCK', 'UNLOCK']);

let isRunning = false;
let serverInstance = null;
let httpServer = null;
let userManagerRef = null;
let activePort = 0;
let activeHost = '';

function isValidPort(n) {
    return Number.isInteger(n) && n >= 1024 && n <= 65535 && n !== 3000;
}

function resolveWebdavPort() {
    const envNew = Number(process.env.WEBDAV_PORT);
    if (isValidPort(envNew)) return envNew;
    if (settings.hasSettingsFile()) {
        const saved = settings.getSettings().webdavPort;
        if (isValidPort(saved)) return saved;
    }
    const envPort = Number(process.env.PORT);
    if (isValidPort(envPort)) return envPort;
    const saved = settings.getSettings().webdavPort;
    return isValidPort(saved) ? saved : DEFAULT_WEBDAV_PORT;
}

function resolveWebdavHost() {
    const envHost = String(process.env.WEBDAV_HOST || '').trim();
    if (envHost) return envHost;
    const mode = settings.hasSettingsFile() ? settings.getSettings().listenMode : 'lan';
    return mode === 'local' ? '127.0.0.1' : '0.0.0.0';
}

class AllowAllAuthenticatedPrivilegeManager extends webdav.PrivilegeManager {
    canAccess(ctx, priv, cb) {
        const username = huawei.resolveUser(ctx);
        if (!username) cb(ERR_BAD_AUTH);
        else cb(null, true);
    }
    setRights(user, path, privs) {}
}

function getIsRunning() { return isRunning; }
function getUserManagerRef() { return userManagerRef; }

async function startServer() {
    if (isRunning) return;
    const port = resolveWebdavPort();
    const host = resolveWebdavHost();
    const users = config.getUsers();
    if (users.length === 0) console.log('No users configured, WebDAV will require adding/importing users.');
    for (let u of users) try { await huawei.refreshToken(u.username); } catch (e) { log(`Token init failed for ${u.username}: ${e.message}`); }
    const userManager = new webdav.SimpleUserManager();
    userManagerRef = userManager;
    for (let u of users) { userManager.addUser(u.username, u.password, false); driveFs.ensurePathCache(u.username); }
    serverInstance = new webdav.WebDAVServer({
        httpAuthentication: new webdav.HTTPBasicAuthentication(userManager, 'CloudDock Pro'),
        privilegeManager: new AllowAllAuthenticatedPrivilegeManager()
    });
    serverInstance.setFileSystem('/', new driveFs.HuaweiFileSystem());

    serverInstance.beforeRequest((ctx, next) => {
        const method = String(ctx.request.method || '').toUpperCase();
        const username = huawei.extractUsernameFromCtx(ctx);
        debug(`REQ ${method} ${ctx.request.url} user=${username || 'none'}`);
        if (features.isEnabled('readonlyAccounts') && username && READONLY_WRITE_METHODS.has(method)) {
            const configUser = config.findConfigUser(username);
            if (configUser && (configUser.accessMode || 'readwrite') === 'readonly') {
                ctx.setCode(webdav.HTTPCodes.Forbidden);
                ctx.response.setHeader('Content-Type', 'application/json; charset=utf-8');
                ctx.response.end(JSON.stringify({ error: 'readonly_account', message: 'WebDAV account is read-only' }));
                return;
            }
        }
        const url = ctx.request.url;
        if (url !== '/' && !url.endsWith('/') && ctx.request.method !== 'GET') {
            const ext = PATH.extname(url);
            if (!ext) ctx.request.url = url + '/';
        }
        next();
    });
    serverInstance.afterRequest((ctx, next) => { log(`RES ${ctx.request.method} ${ctx.request.url} -> ${ctx.response.statusCode}`); next(); });

    httpServer = HTTP.createServer(async (req, res) => {
        if (req.method === 'OPTIONS') {
            res.statusCode = 200;
            res.setHeader('Allow', 'OPTIONS,GET,HEAD,PUT,DELETE,MKCOL,PROPFIND,PROPPATCH,COPY,MOVE,LOCK,UNLOCK');
            res.setHeader('DAV', '1,2');
            res.setHeader('Content-Length', '0');
            res.end();
            return;
        }

        let cleanPath = req.url;
        let search = '';
        try {
            const urlObj = new URL(req.url, `http://${req.headers.host}`);
            cleanPath = urlObj.pathname;
            search = urlObj.search || '';
        } catch (e) {
            const idx = req.url.indexOf('?');
            if (idx !== -1) { cleanPath = req.url.slice(0, idx); search = req.url.slice(idx); }
            else cleanPath = req.url;
        }
        cleanPath = driveFs.normalizePath(cleanPath);
        req.url = cleanPath + search;

        if (req.method === 'GET') {
            try {
                const authHeader = huawei.getHeaderCaseInsensitive(req.headers, 'authorization');
                const username = huawei.usernameFromBasicAuthHeader(authHeader);
                const configUser = username ? config.findConfigUser(username) : null;
                // Direct GET bypasses webdav-server's HTTPBasicAuthentication; verify the
                // Basic password against the configured WebDAV user before streaming cloud content.
                if (configUser && huawei.verifyBasicAuthPassword(authHeader, configUser)) {
                    const info = await driveFs.getFileIdByPath(configUser.username, cleanPath);
                    if (info && info.mimeType !== 'application/vnd.huawei-apps.folder') {
                        const range = huawei.getHeaderCaseInsensitive(req.headers, 'range');
                        const resp = await driveFs.downloadAsStream(configUser.username, info.fileId, range);
                        res.statusCode = resp.statusCode;
                        for (const key in resp.headers) {
                            const lowerKey = key.toLowerCase();
                            if (['content-type', 'content-length', 'content-range', 'accept-ranges', 'content-disposition'].includes(lowerKey)) {
                                res.setHeader(key, resp.headers[key]);
                            }
                        }
                        res.setHeader('Accept-Ranges', 'bytes');
                        resp.pipe(res);
                        req.on('close', () => { resp.destroy(); });
                        log(`DIRECT GET ${req.url} -> ${res.statusCode}`);
                        return;
                    }
                }
            } catch (e) {
                debug(`GET intercept error: ${e.message}`);
                if (!res.headersSent) { res.statusCode = 500; res.end('Internal Server Error'); }
                return;
            }
        }
        serverInstance.executeRequest(req, res);
    });

    try {
        await new Promise((resolve, reject) => {
            const onError = (err) => {
                httpServer.removeListener('listening', onListening);
                reject(err);
            };
            const onListening = () => {
                httpServer.removeListener('error', onError);
                resolve();
            };
            httpServer.once('error', onError);
            httpServer.once('listening', onListening);
            httpServer.listen(port, host);
        });
    } catch (err) {
        try { if (httpServer) httpServer.close(); } catch (e) { /* ignore */ }
        httpServer = null;
        serverInstance = null;
        userManagerRef = null;
        const reason = err && err.code === 'EADDRINUSE' ? '端口已被占用' : (err && err.message ? err.message : String(err));
        throw new Error('WebDAV 监听 ' + host + ':' + port + ' 启动失败: ' + reason);
    }
    activePort = port;
    activeHost = host;
    isRunning = true;
    try { refresh.startScheduler(); } catch (e) { log('Start refresh scheduler failed: ' + e.message); }
    console.log('WebDAV Server started');
}

async function stopServer() {
    if (!isRunning && !httpServer) return;
    if (httpServer) {
        const srv = httpServer;
        httpServer = null;
        await new Promise(resolve => {
            let done = false;
            const finish = () => { if (!done) { done = true; resolve(); } };
            try { srv.close(finish); } catch (e) { finish(); }
            try { if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections(); } catch (e) {}
            setTimeout(finish, 1500);
        });
    }
    isRunning = false;
    activePort = 0;
    activeHost = '';
    serverInstance = null;
    userManagerRef = null;
    try { refresh.stopScheduler(); } catch (e) { log('Stop refresh scheduler failed: ' + e.message); }
    console.log('WebDAV Server stopped');
}

function removeRuntimeUser(username) {
    const norm = config.normalizeUsername(username);
    if (userManagerRef && userManagerRef.users) {
        for (const key of Object.keys(userManagerRef.users)) {
            if (key !== '__default' && config.normalizeUsername(key) === norm) delete userManagerRef.users[key];
        }
    }
    if (global._webdavUserSet) global._webdavUserSet.delete(username);
}

function addRuntimeUser(username, password) {
    if (userManagerRef) {
        userManagerRef.addUser(username, password, false);
        if (!global._webdavUserSet) global._webdavUserSet = new Set();
        global._webdavUserSet.add(username);
    }
    driveFs.ensurePathCache(username);
}

function reloadUserManagerFromConfig() {
    const users = config.getUsers();
    if (userManagerRef && userManagerRef.users) {
        for (const key of Object.keys(userManagerRef.users)) {
            if (key !== '__default') delete userManagerRef.users[key];
        }
        for (const u of users) userManagerRef.addUser(u.username, u.password, false);
    }
    driveFs.resetPathCaches();
}

function getWebdavPort() {
    return resolveWebdavPort();
}

function getWebdavHost() {
    return resolveWebdavHost();
}

function getActivePort() {
    return activePort;
}

function getActiveHost() {
    return activeHost;
}

module.exports = {
    DEFAULT_WEBDAV_PORT, getWebdavPort, getWebdavHost, getActivePort, getActiveHost,
    getIsRunning, getUserManagerRef, startServer, stopServer,
    removeRuntimeUser, addRuntimeUser, reloadUserManagerFromConfig
};
