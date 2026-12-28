/* Background refresh jobs and the optional schedule for storage quota updates. */
const crypto = require('crypto');
const config = require('./config');
const huawei = require('./huawei');
const settings = require('./settings');
const { tokenStatus } = require('./token-status');
const { log } = require('./logger');

const JOB_TTL_MS = 10 * 60 * 1000;
const ACCOUNT_TIMEOUT_MS = 15000;
const MAX_INTERVAL_BACKOFF_MS = 24 * 3600 * 1000;

const jobs = new Map();
let currentJobId = null;
let schedulerTimer = null;
let schedulerActive = false;

function nowIso() { return new Date().toISOString(); }

function cleanupJobs() {
    const cutoff = Date.now() - JOB_TTL_MS;
    for (const [id, job] of jobs.entries()) {
        const t = Date.parse(job.finishedAt || job.startedAt || '');
        if (job.state !== 'running' && Number.isFinite(t) && t < cutoff) jobs.delete(id);
    }
}

function newJobId() {
    return 'refresh_' + Date.now() + '_' + crypto.randomBytes(4).toString('hex');
}

function publicJob(job) {
    if (!job) return null;
    return {
        jobId: job.jobId,
        state: job.state,
        trigger: job.trigger,
        total: job.total,
        done: job.done,
        results: job.results.slice(),
        startedAt: job.startedAt,
        finishedAt: job.finishedAt,
        okCount: job.results.filter(r => r.ok).length,
        failedCount: job.results.filter(r => !r.ok).length
    };
}

function getJob(jobId) {
    cleanupJobs();
    if (jobId) return publicJob(jobs.get(jobId) || null);
    return publicJob(currentJobId ? jobs.get(currentJobId) : null);
}

function getCurrentJob() { return getJob(); }

function isRetryableError(message) {
    const text = String(message || '').toLowerCase();
    if (!text) return false;
    if (/(invalid_grant|invalid_token|refresh token missing|unauthorized|401|403|insufficient|scope|permission)/.test(text)) return false;
    return /(timeout|timed out|etimedout|econnreset|econnrefused|enotfound|socket hang up|network|temporar|500|502|503|504|server error)/.test(text);
}

function withTimeout(promise, ms) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Refresh timeout after ' + ms + 'ms')), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function refreshSingle(username, opts) {
    const o = opts || {};
    const timeoutMs = Math.max(1000, Number(o.timeoutMs) || ACCOUNT_TIMEOUT_MS);
    const retries = o.retryNetwork === false ? 0 : 1;
    const user = config.findConfigUser(username);
    if (!user) return { username, ok: false, error: '账号不存在' };
    let attempt = 0;
    let lastError = null;
    while (attempt <= retries) {
        let tokenRefreshed = false;
        try {
            await withTimeout((async () => {
                await huawei.refreshToken(username);
                tokenRefreshed = true;
                const current = config.findConfigUser(username);
                if (!current || !current.token || !current.token.access_token) throw new Error('No access token');
                const info = await huawei.getHuaweiUserInfo(current.token.access_token);
                if (info && info.error) throw new Error(info.error.message || '获取用户信息失败');
                if (!info || typeof info !== 'object') throw new Error('获取用户信息失败');
                current.huawei = info;
                try { config.saveConfig(); } catch (e) { log('Save refreshed quota failed: ' + e.message); }
            })(), timeoutMs);
            const current = config.findConfigUser(username) || user;
            const quota = (current.huawei && current.huawei.storageQuota) || {};
            return {
                username: current.username || username,
                ok: true,
                error: '',
                usage: {
                    usedBytes: Number(quota.usedSpace) || 0,
                    totalBytes: Number(quota.userCapacity) || 0
                },
                refreshedAt: (current.tokenMeta && current.tokenMeta.refreshedAt) || Date.now(),
                tokenStatus: tokenStatus(current, Date.now(), settings.getSettings().tokenExpiringThresholdHours)
            };
        } catch (e) {
            lastError = e;
            if (!tokenRefreshed) {
                // huawei.refreshToken already recorded tokenMeta failure.
            } else {
                huawei.recordTokenFailure(username, e.message);
            }
            if (attempt < retries && isRetryableError(e.message)) {
                attempt += 1;
                await new Promise(r => setTimeout(r, 500));
                continue;
            }
            break;
        }
    }
    const current = config.findConfigUser(username) || user;
    return {
        username: current.username || username,
        ok: false,
        error: (lastError && lastError.message) || '刷新失败',
        usage: null,
        refreshedAt: (current.tokenMeta && current.tokenMeta.refreshedAt) || null,
        tokenStatus: tokenStatus(current, Date.now(), settings.getSettings().tokenExpiringThresholdHours)
    };
}

function computeNextRunAt(now, intervalMinutes, failures) {
    if (!intervalMinutes) return null;
    const exponent = Math.min(2, Math.max(0, Number(failures || 0) - 1));
    const base = intervalMinutes * 60 * 1000;
    return new Date(now + Math.min(MAX_INTERVAL_BACKOFF_MS, base * Math.pow(2, exponent))).toISOString();
}

function finishJob(job) {
    const finishedAt = nowIso();
    job.finishedAt = finishedAt;
    const okCount = job.results.filter(r => r.ok).length;
    const failedCount = job.results.length - okCount;
    job.state = job.total > 0 && failedCount === job.total ? 'failed' : 'done';
    const s = settings.getSettings();
    const failures = failedCount > 0 ? s.consecutiveFailures + 1 : 0;
    const now = Date.now();
    try {
        settings.updateSettings({
            lastRunAt: finishedAt,
            nextRunAt: computeNextRunAt(now, s.refreshIntervalMinutes, failures),
            consecutiveFailures: failures,
            lastResult: {
                jobId: job.jobId,
                trigger: job.trigger,
                total: job.total,
                ok: okCount,
                failed: failedCount,
                state: job.state,
                finishedAt
            }
        });
    } catch (e) {
        log('Save refresh result failed: ' + e.message);
    }
    if (currentJobId === job.jobId) currentJobId = null;
    log('Refresh job ' + job.jobId + ' finished: ok=' + okCount + ' failed=' + failedCount + ' trigger=' + job.trigger);
}

async function runJob(job) {
    const users = config.getUsers();
    for (const u of users) {
        let result;
        try { result = await refreshSingle(u.username, { timeoutMs: ACCOUNT_TIMEOUT_MS, retryNetwork: true }); }
        catch (e) { result = { username: u.username, ok: false, error: e.message, usage: null, refreshedAt: null }; }
        job.results.push(result);
        job.done += 1;
    }
    finishJob(job);
}

function startRefreshAll(trigger) {
    cleanupJobs();
    if (currentJobId && jobs.has(currentJobId)) {
        const running = jobs.get(currentJobId);
        if (running.state === 'running') return { ok: false, code: 'refresh_running', jobId: running.jobId };
        currentJobId = null;
    }
    const users = config.getUsers();
    const job = {
        jobId: newJobId(),
        state: 'running',
        trigger: trigger || 'manual',
        total: users.length,
        done: 0,
        results: [],
        startedAt: nowIso(),
        finishedAt: null
    };
    jobs.set(job.jobId, job);
    currentJobId = job.jobId;
    setImmediate(() => {
        runJob(job).catch(e => {
            job.results.push({ username: '', ok: false, error: e.message, usage: null, refreshedAt: null });
            finishJob(job);
        });
    });
    return { ok: true, jobId: job.jobId };
}

function updateRefreshSettings(patch) {
    const before = settings.getSettings();
    const next = settings.updateSettings(patch || {});
    if (Object.prototype.hasOwnProperty.call(patch || {}, 'refreshIntervalMinutes')) {
        if (next.refreshIntervalMinutes === 0) {
            settings.updateSettings({ nextRunAt: null, consecutiveFailures: 0 });
        } else if (before.refreshIntervalMinutes !== next.refreshIntervalMinutes || !before.nextRunAt) {
            settings.updateSettings({
                nextRunAt: computeNextRunAt(Date.now(), next.refreshIntervalMinutes, 0),
                consecutiveFailures: 0
            });
        }
    }
    return settings.getPublicSettings();
}

function tick() {
    if (!schedulerActive) return;
    const s = settings.getSettings();
    if (!s.refreshIntervalMinutes) return;
    if (currentJobId && jobs.has(currentJobId) && jobs.get(currentJobId).state === 'running') return;
    const now = Date.now();
    let next = s.nextRunAt ? Date.parse(s.nextRunAt) : NaN;
    if (!Number.isFinite(next)) {
        try { settings.updateSettings({ nextRunAt: computeNextRunAt(now, s.refreshIntervalMinutes, s.consecutiveFailures) }); } catch (e) {}
        return;
    }
    if (now >= next) {
        const started = startRefreshAll('schedule');
        if (started.ok) log('Scheduled refresh started: ' + started.jobId);
    }
}

function startScheduler() {
    schedulerActive = true;
    const s = settings.getSettings();
    if (s.refreshIntervalMinutes > 0) {
        const next = s.nextRunAt ? Date.parse(s.nextRunAt) : NaN;
        if (!Number.isFinite(next)) {
            try { settings.updateSettings({ nextRunAt: computeNextRunAt(Date.now(), s.refreshIntervalMinutes, s.consecutiveFailures) }); } catch (e) {}
        }
    } else if (s.nextRunAt) {
        try { settings.updateSettings({ nextRunAt: null }); } catch (e) {}
    }
    if (schedulerTimer) return;
    schedulerTimer = setInterval(tick, 60000);
    if (typeof schedulerTimer.unref === 'function') schedulerTimer.unref();
    tick();
}

function stopScheduler() {
    schedulerActive = false;
    if (schedulerTimer) {
        clearInterval(schedulerTimer);
        schedulerTimer = null;
    }
}

function resetJobsForTests() {
    jobs.clear();
    currentJobId = null;
}

module.exports = {
    refreshSingle,
    startRefreshAll,
    getJob,
    getCurrentJob,
    updateRefreshSettings,
    startScheduler,
    stopScheduler,
    tick,
    computeNextRunAt,
    isRetryableError,
    resetJobsForTests
};
