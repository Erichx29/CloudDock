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
const { log, debug } = require('./logger');

const WEBDAV_PORT = process.env.PORT || 1910;
const ERR_BAD_AUTH = webdav.Errors.BadAuthentication;

let isRunning = false;
let serverInstance = null;
let httpServer = null;
let userManagerRef = null;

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
    const users = config.getUsers();
    if (users.length === 0) console.log('No users configured, WebDAV will require adding/importing users.');
    for (let u of users) try { await huawei.refreshToken(u.username); } catch (e) { log(`Token init failed for ${u.username}: ${e.message}`); }
    const userManager = new webdav.SimpleUserManager();
    userManagerRef = userManager;
    for (let u of users) { userManager.addUser(u.username, u.password, false); driveFs.ensurePathCache(u.username); }
    serverInstance = new webdav.WebDAVServer({
        httpAuthentication: new webdav.HTTPBasicAuthentication(userManager, 'CloudDock'),
        privilegeManager: new AllowAllAuthenticatedPrivilegeManager()
    });
    serverInstance.setFileSystem('/', new driveFs.HuaweiFileSystem());

    serverInstance.beforeRequest((ctx, next) => {
        debug(`REQ ${ctx.request.method} ${ctx.request.url} user=${huawei.extractUsernameFromCtx(ctx) || 'none'}`);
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

    await new Promise(r => httpServer.listen(WEBDAV_PORT, r));
    isRunning = true;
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
    serverInstance = null;
    userManagerRef = null;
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

module.exports = {
    WEBDAV_PORT, getIsRunning, getUserManagerRef, startServer, stopServer,
    removeRuntimeUser, addRuntimeUser, reloadUserManagerFromConfig
};
