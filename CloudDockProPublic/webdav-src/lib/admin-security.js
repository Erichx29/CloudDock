/* 5.0.0 工程底座：管理端安全与会话辅助函数（从 admin.js 拆出）
 * 通过依赖注入接收 crypto / 登录限速参数 / 失败表，保持调用点不变。
 * This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav, AGPL-3.0.
 */
function createAdminSecurity(deps) {
    const { crypto, LOGIN_MAX_FAILURES, LOGIN_WINDOW_MS, loginFailures } = deps;

    function randomToken() {
        return crypto.randomBytes(24).toString('hex');
    }

    function safeEqual(a, b) {
        const sa = Buffer.from(String(a || ''), 'utf8');
        const sb = Buffer.from(String(b || ''), 'utf8');
        if (sa.length === 0 || sa.length !== sb.length) return false;
        return crypto.timingSafeEqual(sa, sb);
    }

    function clientKey(req) {
        const addr = (req && req.socket && req.socket.remoteAddress) || 'unknown';
        return String(addr).replace(/^::ffff:/, '');
    }

    function pruneLoginFailures(key, now) {
        const list = (loginFailures.get(key) || []).filter((t) => now - t < LOGIN_WINDOW_MS);
        if (list.length) loginFailures.set(key, list); else loginFailures.delete(key);
        return list;
    }

    function loginLockRemaining(req) {
        const now = Date.now();
        const list = pruneLoginFailures(clientKey(req), now);
        if (list.length < LOGIN_MAX_FAILURES) return 0;
        const oldest = Math.min.apply(null, list);
        return Math.max(1, Math.ceil((LOGIN_WINDOW_MS - (now - oldest)) / 1000));
    }

    function recordLoginFailure(req) {
        const now = Date.now();
        const key = clientKey(req);
        const list = pruneLoginFailures(key, now);
        list.push(now);
        loginFailures.set(key, list);
    }

    function clearLoginFailures(req) {
        loginFailures.delete(clientKey(req));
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


    return { randomToken, safeEqual, clientKey, pruneLoginFailures, loginLockRemaining, recordLoginFailure, clearLoginFailures, isLocalHostName, originMatches, sameOrigin, readCookie, getLang, getTheme, persistUiPrefs, sendError, requireLogin };
}

module.exports = createAdminSecurity;
