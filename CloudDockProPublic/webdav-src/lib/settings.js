/* Persistent WebDAV runtime settings (refresh schedule and token threshold).
 * Stored separately from users.json so frequent scheduler updates do not
 * rewrite the account file.
 */
const FS = require('fs');
const PATH = require('path');
const { log } = require('./logger');

const SETTINGS_FILE = PATH.join(__dirname, '..', 'webdav-settings.json');
const SETTINGS_VERSION = 1;
const DEFAULT_WEBDAV_PORT = 1900;
const ADMIN_PORT = 3000;
function envDefaultPort() {
    for (const raw of [process.env.WEBDAV_PORT, process.env.PORT]) {
        const n = Number(raw);
        if (Number.isInteger(n) && n >= 1024 && n <= 65535 && n !== ADMIN_PORT) return n;
    }
    return DEFAULT_WEBDAV_PORT;
}
const DEFAULTS = {
    version: SETTINGS_VERSION,
    refreshIntervalMinutes: 0,
    lastRunAt: null,
    nextRunAt: null,
    lastResult: null,
    consecutiveFailures: 0,
    tokenExpiringThresholdHours: 24,
    webdavPort: envDefaultPort(),
    listenMode: 'lan',
    passwordPolicy: 'compat'
};

let activeFile = SETTINGS_FILE;
let active = Object.assign({}, DEFAULTS);
let loadedFromFile = false;

function normalizeInterval(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    const v = Math.floor(n);
    if (v === 0) return 0;
    if (v < 30 || v > 10080) throw new Error('刷新间隔需为 0 或 30–10080 分钟');
    return v;
}

function normalizeThreshold(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 24;
    return Math.min(168, Math.max(1, Math.floor(n)));
}

function normalizeWebdavPort(value) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1024 || n > 65535) {
        throw new Error('WebDAV 端口需为 1024–65535 的整数');
    }
    if (n === ADMIN_PORT) {
        throw new Error('WebDAV 端口不能占用管理端口 3000');
    }
    return n;
}

function normalizeListenMode(value) {
    const v = String(value || '').trim();
    if (v !== 'lan' && v !== 'local') throw new Error('监听范围只能是 lan 或 local');
    return v;
}

function normalizePasswordPolicy(value) {
    const v = String(value || '').trim();
    if (v !== 'compat' && v !== 'strong') throw new Error('密码策略只能是 compat 或 strong');
    return v;
}

function normalizeSettings(raw) {
    const out = Object.assign({}, DEFAULTS);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    try { out.refreshIntervalMinutes = normalizeInterval(raw.refreshIntervalMinutes); } catch (e) { out.refreshIntervalMinutes = 0; }
    out.lastRunAt = typeof raw.lastRunAt === 'string' ? raw.lastRunAt : null;
    out.nextRunAt = typeof raw.nextRunAt === 'string' ? raw.nextRunAt : null;
    out.lastResult = raw.lastResult && typeof raw.lastResult === 'object' ? raw.lastResult : null;
    out.consecutiveFailures = Math.max(0, Math.floor(Number(raw.consecutiveFailures) || 0));
    out.tokenExpiringThresholdHours = normalizeThreshold(raw.tokenExpiringThresholdHours);
    try { out.webdavPort = normalizeWebdavPort(raw.webdavPort); } catch (e) { out.webdavPort = envDefaultPort(); }
    try { out.listenMode = normalizeListenMode(raw.listenMode); } catch (e) { out.listenMode = 'lan'; }
    try { out.passwordPolicy = normalizePasswordPolicy(raw.passwordPolicy); } catch (e) { out.passwordPolicy = 'compat'; }
    return out;
}

function initSettings(filePath) {
    activeFile = filePath || SETTINGS_FILE;
    active = Object.assign({}, DEFAULTS);
    loadedFromFile = false;
    try {
        if (FS.existsSync(activeFile)) {
            loadedFromFile = true;
            active = normalizeSettings(JSON.parse(FS.readFileSync(activeFile, 'utf8')));
        }
    } catch (e) {
        log('Load webdav-settings.json failed: ' + e.message);
        active = Object.assign({}, DEFAULTS);
    }
    return getSettings();
}

function hasSettingsFile() {
    return loadedFromFile;
}

function getSettings() {
    return Object.assign({}, active);
}

function getPublicSettings() {
    const s = getSettings();
    return {
        refreshIntervalMinutes: s.refreshIntervalMinutes,
        lastRunAt: s.lastRunAt,
        nextRunAt: s.nextRunAt,
        lastResult: s.lastResult,
        consecutiveFailures: s.consecutiveFailures,
        tokenExpiringThresholdHours: s.tokenExpiringThresholdHours
    };
}

function getPublicWebdavSettings() {
    const s = getSettings();
    return {
        version: s.version,
        webdavPort: s.webdavPort,
        listenMode: s.listenMode,
        passwordPolicy: s.passwordPolicy
    };
}

function saveSettings() {
    const dir = PATH.dirname(activeFile);
    if (!FS.existsSync(dir)) FS.mkdirSync(dir, { recursive: true });
    const tmp = activeFile + '.tmp';
    FS.writeFileSync(tmp, JSON.stringify(active, null, 2), 'utf8');
    FS.renameSync(tmp, activeFile);
}

function updateSettings(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new Error('设置参数无效');
    }
    const next = Object.assign({}, active);
    if (Object.prototype.hasOwnProperty.call(patch, 'refreshIntervalMinutes')) {
        next.refreshIntervalMinutes = normalizeInterval(patch.refreshIntervalMinutes);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'lastRunAt')) {
        next.lastRunAt = patch.lastRunAt || null;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'nextRunAt')) {
        next.nextRunAt = patch.nextRunAt || null;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'lastResult')) {
        next.lastResult = patch.lastResult && typeof patch.lastResult === 'object' ? patch.lastResult : null;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'consecutiveFailures')) {
        next.consecutiveFailures = Math.max(0, Math.floor(Number(patch.consecutiveFailures) || 0));
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'tokenExpiringThresholdHours')) {
        next.tokenExpiringThresholdHours = normalizeThreshold(patch.tokenExpiringThresholdHours);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'webdavPort')) {
        next.webdavPort = normalizeWebdavPort(patch.webdavPort);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'listenMode')) {
        next.listenMode = normalizeListenMode(patch.listenMode);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'passwordPolicy')) {
        next.passwordPolicy = normalizePasswordPolicy(patch.passwordPolicy);
    }
    next.version = SETTINGS_VERSION;
    active = next;
    loadedFromFile = true;
    saveSettings();
    return getSettings();
}

module.exports = {
    SETTINGS_FILE,
    SETTINGS_VERSION,
    DEFAULT_WEBDAV_PORT,
    initSettings,
    hasSettingsFile,
    getSettings,
    getPublicSettings,
    getPublicWebdavSettings,
    saveSettings,
    updateSettings,
    normalizeInterval,
    normalizeWebdavPort,
    normalizeListenMode,
    normalizePasswordPolicy
};
