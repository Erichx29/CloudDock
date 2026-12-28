/* Mainline 4.2.10: merged from fork 4.1.12 (plan B loopback callback).
 * In-memory OAuth flow state (CSRF state + pending code hand-off).
 * Nothing here is persisted to disk or written to logs.
 * - state: random per authorization, single-use, validated with timingSafeEqual, 10 min TTL
 * - pending code: held in memory only, single-use, delivered once to the logged-in admin page,
 *   5 min TTL (Huawei authorization code itself is valid for 5 minutes)
 */
const crypto = require('crypto');

const STATE_TTL_MS = 10 * 60 * 1000;
const CODE_TTL_MS = 5 * 60 * 1000;

let pendingState = null;   // { value, expiresAt }
let pendingResult = null;  // { code, error, expiresAt }

function createAuthUrl(buildUrl) {
    const state = crypto.randomBytes(18).toString('hex');
    pendingState = { value: state, expiresAt: Date.now() + STATE_TTL_MS };
    pendingResult = null;
    return buildUrl(state);
}

function consumeState(state) {
    if (!state || !pendingState) return false;
    if (pendingState.expiresAt < Date.now()) {
        pendingState = null;
        return false;
    }
    const a = Buffer.from(String(state), 'utf8');
    const b = Buffer.from(pendingState.value, 'utf8');
    const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
    if (!ok) return false;
    pendingState = null; // single-use
    return true;
}

function storeResult(code, error) {
    pendingResult = {
        code: code || '',
        error: error || '',
        expiresAt: Date.now() + CODE_TTL_MS
    };
}

function takeResult() {
    if (!pendingResult) return null;
    if (pendingResult.expiresAt < Date.now()) {
        pendingResult = null;
        return null;
    }
    const r = pendingResult;
    pendingResult = null; // single-use
    return r;
}

function reset() {
    pendingState = null;
    pendingResult = null;
}

module.exports = {
    STATE_TTL_MS,
    CODE_TTL_MS,
    createAuthUrl,
    consumeState,
    storeResult,
    takeResult,
    reset
};
