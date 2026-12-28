/* Mainline 4.2.10: merged from fork 4.1.12 (plan B loopback callback).
 * Local loopback OAuth callback listener (rclone style).
 * Huawei redirects to http://127.0.0.1:53682/?code=...&state=...; this listener
 * validates the single-use state, stores the code in memory (oauth-flow) and
 * redirects straight back to the admin page. No callback page is shown.
 */
const http = require('http');
const { log } = require('./logger');
const oauthFlow = require('./oauth-flow');

const LISTEN_PORT = parseInt(process.env.OAUTH_CALLBACK_PORT || '53682', 10);
const LISTEN_HOST = '127.0.0.1';

let server = null;
let listening = false;
let lastRejectLogAt = 0;

function adminBase(adminPort) {
    const port = adminPort || process.env.ADMIN_PORT || 3010;
    return 'http://127.0.0.1:' + port;
}

function baseHeaders() {
    return {
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff'
    };
}

function redirect(res, location) {
    res.writeHead(302, Object.assign(baseHeaders(), { Location: location }));
    res.end();
}

function handleRequest(adminPort) {
    const home = adminBase(adminPort) + '/';
    return (req, res) => {
        try {
            if (req.method !== 'GET' && req.method !== 'HEAD') {
                res.writeHead(405, Object.assign(baseHeaders(), {
                    'Content-Type': 'text/plain; charset=utf-8',
                    Allow: 'GET, HEAD'
                }));
                res.end('Method not allowed');
                return;
            }
            const u = new URL(req.url || '/', 'http://' + LISTEN_HOST + ':' + LISTEN_PORT);
            if (u.pathname !== '/') {
                res.writeHead(404, Object.assign(baseHeaders(), { 'Content-Type': 'text/plain; charset=utf-8' }));
                res.end('Not found');
                return;
            }
            const state = u.searchParams.get('state') || '';
            if (!oauthFlow.consumeState(state)) {
                const now = Date.now();
                if (now - lastRejectLogAt > 60000) {
                    lastRejectLogAt = now;
                    log('OAuth callback rejected: invalid or expired state');
                }
                redirect(res, home + '?oauth_error=state');
                return;
            }
            const err = u.searchParams.get('error');
            const code = u.searchParams.get('code') || '';
            if (err) {
                oauthFlow.storeResult('', 'denied');
            } else if (!code) {
                oauthFlow.storeResult('', 'missing');
            } else {
                oauthFlow.storeResult(code, '');
            }
            redirect(res, home);
        } catch (e) {
            res.writeHead(400, Object.assign(baseHeaders(), { 'Content-Type': 'text/plain; charset=utf-8' }));
            res.end('Bad request');
        }
    };
}

function startListener(adminPort) {
    return new Promise((resolve) => {
        if (server && listening) {
            resolve({ ok: true, port: LISTEN_PORT });
            return;
        }
        const srv = http.createServer(handleRequest(adminPort));
        srv.on('error', (err) => {
            server = null;
            listening = false;
            log('OAuth loopback listener failed on 127.0.0.1:' + LISTEN_PORT + ': ' + err.message);
            resolve({ ok: false, port: LISTEN_PORT, error: err.message });
        });
        srv.listen(LISTEN_PORT, LISTEN_HOST, () => {
            server = srv;
            listening = true;
            if (typeof srv.unref === 'function') srv.unref();
            console.log('OAuth loopback callback listener on http://' + LISTEN_HOST + ':' + LISTEN_PORT);
            resolve({ ok: true, port: LISTEN_PORT });
        });
    });
}

function stopListener() {
    return new Promise((resolve) => {
        const srv = server;
        server = null;
        listening = false;
        if (!srv) {
            resolve();
            return;
        }
        try {
            srv.close(() => resolve());
        } catch (e) {
            resolve();
        }
    });
}

function isListening() {
    return listening;
}

module.exports = { LISTEN_PORT, startListener, stopListener, isListening };
