/* Token metadata status calculation shared by admin APIs and the shell notice. */
const DEFAULT_THRESHOLD_HOURS = 24;

function sanitizeTokenError(message) {
    let text = String(message || '');
    text = text.replace(/(access_token|refresh_token|authorization)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]');
    text = text.replace(/Bearer\s+[A-Za-z0-9._~+\/=-]+/gi, 'Bearer [redacted]');
    return text.replace(/\s+/g, ' ').trim().slice(0, 240);
}

function toNumber(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

function tokenStatus(user, now, thresholdHours) {
    const at = typeof now === 'number' ? now : Date.now();
    const threshold = Math.min(168, Math.max(1, Number(thresholdHours) || DEFAULT_THRESHOLD_HOURS));
    const meta = (user && user.tokenMeta && typeof user.tokenMeta === 'object') ? user.tokenMeta : {};
    const token = user && user.token;
    const hasAccess = !!(token && typeof token.access_token === 'string' && token.access_token);
    const expiresAt = toNumber(meta.expiresAt);
    const refreshedAt = toNumber(meta.refreshedAt);
    const lastError = meta.lastError ? sanitizeTokenError(meta.lastError) : '';
    const failCount = Math.max(0, Math.floor(Number(meta.failCount) || 0));
    const expiresIn = toNumber(meta.expiresIn) || toNumber(token && token.expires_in);
    const lifetimeHours = expiresIn && expiresIn > 0 ? expiresIn / 3600 : null;
    // 提醒阈值不能超过 Token 实际寿命的一半，否则每次刷新后都会立即显示“即将过期”。
    const effectiveThreshold = lifetimeHours ? Math.min(threshold, Math.max(1 / 60, lifetimeHours / 2)) : threshold;
    const base = {
        expiresAt: expiresAt && expiresAt > 0 ? expiresAt : null,
        refreshedAt: refreshedAt && refreshedAt > 0 ? refreshedAt : null,
        lastError,
        failCount,
        thresholdHours: effectiveThreshold,
        configuredThresholdHours: threshold,
        lifetimeHours
    };
    if (!hasAccess) {
        return Object.assign(base, { status: 'expired', remainingMs: null, reason: 'missing_token' });
    }
    if (!base.expiresAt) {
        return Object.assign(base, { status: 'unknown', remainingMs: null, reason: 'missing_expires_at' });
    }
    const remainingMs = base.expiresAt - at;
    if (remainingMs <= 0) {
        return Object.assign(base, { status: 'expired', remainingMs, reason: 'expired' });
    }
    if (lastError && failCount > 0) {
        return Object.assign(base, { status: 'error', remainingMs, reason: 'refresh_failed' });
    }
    if (remainingMs <= effectiveThreshold * 3600 * 1000) {
        return Object.assign(base, { status: 'expiring', remainingMs, reason: 'expiring_soon' });
    }
    return Object.assign(base, { status: 'valid', remainingMs, reason: '' });
}

function summarizeTokenStatuses(users, now, thresholdHours) {
    const summary = { valid: 0, expiring: 0, expired: 0, error: 0, unknown: 0, total: 0, needsAttention: 0 };
    const list = Array.isArray(users) ? users : [];
    for (const user of list) {
        const st = tokenStatus(user, now, thresholdHours);
        if (Object.prototype.hasOwnProperty.call(summary, st.status)) summary[st.status] += 1;
        summary.total += 1;
    }
    summary.needsAttention = summary.expiring + summary.expired + summary.error;
    return summary;
}

module.exports = {
    DEFAULT_THRESHOLD_HOURS,
    sanitizeTokenError,
    tokenStatus,
    summarizeTokenStatuses
};
