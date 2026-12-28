/* This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav
 * (https://github.com/RzdPai/Huawei_Cloud_Webdav), licensed under AGPL-3.0.
 * Modifications: modularization, i18n, CSRF/CSP, config v2 migration, password
 * policy, config import/export, HarmonyOS adaptation (2026-12-23..2026-12-26).
 * See the project LICENSE and NOTICE files for full license text and attribution.
 */
const FS = require('fs');
const PATH = require('path');
const logger = require('./logger');
const store = require('./secure-store');

const SRC_ROOT = PATH.join(__dirname, '..');
const CONFIG_FILE = PATH.join(SRC_ROOT, 'users.json');
const CURRENT_CONFIG_VERSION = 2;

function normalizeUsername(v) { return String(v ?? '').trim().toLowerCase(); }
function userKey(username) { return normalizeUsername(username); }

function safeJsonParse(data) {
    try { return { success: true, data: JSON.parse(data) }; }
    catch (e) { return { success: false, error: e }; }
}

function formatStamp(date) {
    const d = date || new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function isBackupFileName(name, base) {
    if (typeof name !== 'string' || name.length === 0) return false;
    if (name.indexOf('/') !== -1 || name.indexOf('\\') !== -1 || name.indexOf('..') !== -1) return false;
    if (name === base + '.bak') return true;
    if (!name.startsWith(base + '.') || !name.endsWith('.bak')) return false;
    const middle = name.slice(base.length + 1, -4);
    return /^[0-9]{8}-[0-9]{6}(?:-[A-Za-z0-9_-]+)?$/.test(middle);
}

function extractUsersAndVersion(input) {
    if (Array.isArray(input)) return { version: 1, users: input };
    if (!input || typeof input !== 'object') {
        throw new Error('配置格式不正确');
    }
    if (!Array.isArray(input.users)) {
        throw new Error('配置格式不正确');
    }
    const version = input.version === undefined ? 1 : input.version;
    if (!Number.isInteger(version) || version < 1) {
        throw new Error('配置版本无效');
    }
    if (version > CURRENT_CONFIG_VERSION) {
        throw new Error('配置来自更高版本（version=' + version + '），请升级应用或恢复备份');
    }
    return { version, users: input.users };
}

function validateTokenShape(token, username) {
    if (!token || typeof token !== 'object' || Array.isArray(token)) {
        throw new Error('用户 ' + username + ' 缺少有效 token');
    }
    if (typeof token.access_token !== 'string' || token.access_token.length === 0) {
        throw new Error('用户 ' + username + ' 缺少有效 token');
    }
    if (token.refresh_token !== undefined && typeof token.refresh_token !== 'string') {
        throw new Error('用户 ' + username + ' 凭据格式错误');
    }
    if (token.expires_in !== undefined && (typeof token.expires_in !== 'number' || !Number.isFinite(token.expires_in))) {
        throw new Error('用户 ' + username + ' 凭据格式错误');
    }
}

function normalizeUserConfigList(input) {
    const parsed = extractUsersAndVersion(input);
    const cleaned = [];
    const seen = new Set();
    for (const item of parsed.users) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('配置项格式错误');
        const username = String(item.username || '').trim();
        const password = String(item.password || '');
        if (!username) throw new Error('配置缺少用户名');
        if (!password) throw new Error('用户 ' + username + ' 缺少 password');
        validateTokenShape(item.token, username);
        const key = normalizeUsername(username);
        if (seen.has(key)) throw new Error('用户名重复：' + username);
        seen.add(key);
        // 浅拷贝保留未来扩展字段；只覆盖已知字段的规范化值
        const entry = Object.assign({}, item, {
            username,
            password,
            token: Object.assign({}, item.token),
            accessMode: item.accessMode === 'readonly' ? 'readonly' : 'readwrite'
        });
        if (item.huawei && typeof item.huawei === 'object') entry.huawei = item.huawei;
        else delete entry.huawei;
        if (item.tokenMeta && typeof item.tokenMeta === 'object' && !Array.isArray(item.tokenMeta)) {
            entry.tokenMeta = Object.assign({}, item.tokenMeta);
        } else {
            delete entry.tokenMeta;
        }
        cleaned.push(entry);
    }
    return cleaned;
}

function loadConfigFromFile(filePath) {
    const rawText = store.readText(filePath);
    if (rawText === null) return [];
    const parsed = JSON.parse(rawText);
    const extracted = extractUsersAndVersion(parsed);
    return extracted.users;
}

function writeConfigAtomic(filePath, data) {
    store.writeConfigAtomic(filePath, data);
}

class ConfigStore {
    constructor(filePath, options = {}) {
        this.filePath = filePath || CONFIG_FILE;
        this.log = options.log || logger.log;
        this.users = [];
        this.version = CURRENT_CONFIG_VERSION;
        this.meta = {};
        this.readOnly = false;
        this.migratedFrom = null;
        this.lastSnapshot = '';
        /** 6.0.0: HUKS 加密配置无法解密时的错误码（非空时禁止保存，保留原密文文件待用户导入明文恢复） */
        this.huksError = '';
    }

    clearHuksError() {
        this.huksError = '';
    }

    load() {
        let raw = null;
        try {
            raw = store.readText(this.filePath);
        } catch (e) {
            this.users = [];
            this.version = CURRENT_CONFIG_VERSION;
            this.meta = {};
            this.readOnly = false;
            this.migratedFrom = null;
            this.huksError = (e && e.code) ? String(e.code) : 'decrypt_failed';
            this.log('加密配置无法解密，以空配置启动（保留原文件，可导入明文 users.json 恢复）: ' + e.message);
            return this;
        }
        if (raw === null) {
            this.users = [];
            this.version = CURRENT_CONFIG_VERSION;
            this.meta = {};
            this.readOnly = false;
            this.migratedFrom = null;
            return this;
        }
        let parsed;
        try {
            parsed = JSON.parse(raw);
        } catch (e) {
            throw new Error('配置文件解析失败，已保留原文件: ' + e.message);
        }
        if (Array.isArray(parsed)) {
            return this._migrateV1(raw, parsed);
        }
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.users)) {
            throw new Error('配置格式不正确');
        }
        const version = parsed.version === undefined ? 1 : parsed.version;
        if (!Number.isInteger(version) || version < 1) throw new Error('配置版本无效');
        if (version > CURRENT_CONFIG_VERSION) {
            this.version = version;
            this.users = parsed.users;
            this.meta = parsed.meta && typeof parsed.meta === 'object' ? parsed.meta : {};
            this.readOnly = true;
            this.log('配置来自更高版本 version=' + version + '，进入只读保护');
            return this;
        }
        if (version === 1) return this._migrateV1(raw, parsed);
        this.users = normalizeUserConfigList({ version: 2, users: parsed.users });
        this.version = 2;
        this.meta = parsed.meta && typeof parsed.meta === 'object' ? parsed.meta : {};
        this.readOnly = false;
        return this;
    }

    _migrateV1(raw, source) {
        const users = normalizeUserConfigList(Array.isArray(source) ? source : { version: 1, users: source.users });
        const snapshot = this.filePath + '.' + formatStamp(new Date()) + '.bak';
        try {
            store.writeText(snapshot, raw, 'utf8');
            this.lastSnapshot = snapshot;
        } catch (e) {
            this.log('write migration snapshot failed: ' + e.message);
            throw new Error('备份当前配置失败，原文件已保留: ' + e.message);
        }
        const v2 = {
            version: 2,
            users,
            meta: { updatedAt: new Date().toISOString(), migratedFrom: 1 }
        };
        writeConfigAtomic(this.filePath, JSON.stringify(v2, null, 2));
        const verify = JSON.parse(store.readText(this.filePath));
        if (verify.version !== 2 || !Array.isArray(verify.users) || verify.users.length !== users.length) {
            throw new Error('配置校验失败');
        }
        this.users = users;
        this.version = 2;
        this.meta = v2.meta;
        this.readOnly = false;
        this.migratedFrom = 1;
        this.log('配置已从 v1 迁移到 v2，快照: ' + snapshot);
        return this;
    }

    save(users) {
        if (this.readOnly) {
            throw new Error('配置来自更高版本，请升级应用或恢复备份');
        }
        if (this.huksError) {
            const err = new Error('配置无法解密，请导入此前导出的明文配置恢复');
            err.code = 'huks_config_locked';
            throw err;
        }
        const cleaned = normalizeUserConfigList(users);
        const meta = Object.assign({}, this.meta, { updatedAt: new Date().toISOString() });
        const v2 = { version: 2, users: cleaned, meta };
        writeConfigAtomic(this.filePath, JSON.stringify(v2, null, 2));
        this.users = cleaned;
        this.version = 2;
        this.meta = meta;
        return cleaned;
    }

    exportText() {
        return JSON.stringify({
            version: 2,
            exportedAt: new Date().toISOString(),
            users: this.users
        }, null, 2);
    }

    importText(raw) {
        const parsed = JSON.parse(raw);
        const cleaned = normalizeUserConfigList(parsed);
        return this.save(cleaned);
    }

    createSnapshot(tag, extraProtect) {
        if (!store.exists(this.filePath)) return null;
        const dir = PATH.dirname(this.filePath);
        const base = PATH.basename(this.filePath);
        const raw = store.readText(this.filePath);
        const safeTag = tag ? '-' + String(tag).replace(/[^A-Za-z0-9_-]/g, '') : '';
        const stamp = formatStamp(new Date());
        let name = base + '.' + stamp + safeTag + '.bak';
        let target = PATH.join(dir, name);
        let suffix = 2;
        while (store.exists(target)) {
            name = base + '.' + stamp + safeTag + '-' + suffix + '.bak';
            target = PATH.join(dir, name);
            suffix += 1;
        }
        store.writeText(target, raw, 'utf8');
        const protect = [name];
        if (extraProtect) protect.push(extraProtect);
        this._pruneBackups(5, protect);
        return name;
    }

    _pruneBackups(keep, protectNames) {
        try {
            const dir = PATH.dirname(this.filePath);
            const base = PATH.basename(this.filePath);
            const items = [];
            for (const name of store.readdirLogical(dir)) {
                if (!isBackupFileName(name, base)) continue;
                try {
                    const st = store.stat(PATH.join(dir, name));
                    if (st.isFile()) items.push({ name, mtime: st.mtimeMs || st.mtime.getTime() || 0 });
                } catch (e) { /* ignore */ }
            }
            const protectedSet = new Set(Array.isArray(protectNames) ? protectNames.filter(Boolean) : (protectNames ? [protectNames] : []));
            items.sort((a, b) => {
                const ap = protectedSet.has(a.name) ? 0 : 1;
                const bp = protectedSet.has(b.name) ? 0 : 1;
                if (ap !== bp) return ap - bp;
                if (b.mtime !== a.mtime) return b.mtime - a.mtime;
                return b.name.localeCompare(a.name);
            });
            const limit = Math.max(1, Math.floor(Number(keep) || 3));
            const keepNames = new Set(items.slice(0, limit).map(item => item.name));
            for (const name of protectedSet) keepNames.add(name);
            for (const item of items) {
                if (keepNames.has(item.name)) continue;
                try { store.unlink(PATH.join(dir, item.name)); } catch (e) { /* ignore */ }
            }
        } catch (e) {
            this.log('prune config backups failed: ' + e.message);
        }
    }

    listBackups() {
        const dir = PATH.dirname(this.filePath);
        const base = PATH.basename(this.filePath);
        let names = [];
        try {
            names = store.readdirLogical(dir).filter(name => isBackupFileName(name, base));
        } catch (e) {
            return [];
        }
        const backups = [];
        for (const name of names) {
            const full = PATH.join(dir, name);
            let st;
            try { st = store.stat(full); } catch (e) { continue; }
            if (!st.isFile()) continue;
            let valid = true;
            let userCount = null;
            let error = '';
            try {
                const raw = store.readText(full);
                const parsed = JSON.parse(raw);
                const cleaned = normalizeUserConfigList(parsed);
                userCount = cleaned.length;
            } catch (e) {
                valid = false;
                error = e.message;
            }
            // 无账号信息的备份不展示：空账号或解析失败都不出现在恢复列表
            if (!valid || !userCount || userCount < 1) continue;
            backups.push({
                name,
                size: st.size,
                mtime: st.mtime.toISOString(),
                kind: name === base + '.bak' ? 'rolling' : 'snapshot',
                valid,
                userCount,
                error
            });
        }
        backups.sort((a, b) => (a.mtime < b.mtime ? 1 : -1));
        return backups.slice(0, 5);
    }

    restoreBackup(name) {
        const dir = PATH.dirname(this.filePath);
        const base = PATH.basename(this.filePath);
        if (!isBackupFileName(name, base)) throw new Error('备份文件名无效');
        const full = PATH.join(dir, name);
        let fullStat = null;
        try { fullStat = store.stat(full); } catch (e) { fullStat = null; }
        if (!fullStat || !fullStat.isFile()) throw new Error('备份不存在');
        let raw;
        try {
            raw = store.readText(full);
            if (raw === null) throw new Error('文件不存在');
        } catch (e) {
            throw new Error('读取备份失败: ' + e.message);
        }
        let parsed;
        try {
            parsed = JSON.parse(raw);
        } catch (e) {
            throw new Error('备份 JSON 解析失败: ' + e.message);
        }
        const cleaned = normalizeUserConfigList(parsed);
        const preRestore = this.createSnapshot('pre-restore', name);
        const meta = Object.assign({}, this.meta, { updatedAt: new Date().toISOString(), restoredFrom: name });
        const v2 = { version: 2, users: cleaned, meta };
        writeConfigAtomic(this.filePath, JSON.stringify(v2, null, 2));
        this.users = cleaned;
        this.version = 2;
        this.meta = meta;
        this.readOnly = false;
        return { name, count: cleaned.length, preRestore };
    }

    validate(users) {
        return normalizeUserConfigList(users);
    }
}

let activeStore = new ConfigStore(CONFIG_FILE);

function initConfig(filePath) {
    activeStore = new ConfigStore(filePath || CONFIG_FILE);
    activeStore.load();
    return activeStore;
}

function getConfigStore() { return activeStore; }
function getUsers() { return activeStore.users; }
function setUsers(list) { activeStore.users = list; }

function findConfigUser(username) {
    const n = normalizeUsername(username);
    return getUsers().find((u) => normalizeUsername(u.username) === n) || null;
}

function saveConfig() {
    activeStore.save(getUsers());
}

module.exports = {
    CONFIG_FILE,
    CURRENT_CONFIG_VERSION,
    normalizeUsername,
    userKey,
    safeJsonParse,
    formatStamp,
    isBackupFileName,
    normalizeUserConfigList,
    loadConfigFromFile,
    writeConfigAtomic,
    ConfigStore,
    initConfig,
    getConfigStore,
    getUsers,
    setUsers,
    findConfigUser,
    saveConfig
};
