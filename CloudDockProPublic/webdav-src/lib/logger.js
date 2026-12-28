/* This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav
 * (https://github.com/RzdPai/Huawei_Cloud_Webdav), licensed under AGPL-3.0.
 * Modifications: modularization, i18n, CSRF/CSP, config v2 migration, password
 * policy, config import/export, HarmonyOS adaptation (2026-12-23..2026-12-26).
 * See the project LICENSE and NOTICE files for full license text and attribution.
 */
const FS = require('fs');
const PATH = require('path');

const LOG_FILE = PATH.join(__dirname, '..', 'webdav.log');
const DEBUG = process.env.DEBUG === '1';

function log(msg) {
    try {
        FS.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${msg}\n`);
    } catch (e) {
        // 日志失败不影响主流程
    }
}

function debug(msg) {
    if (DEBUG) log(msg);
}

function readLogTail(maxBytes = 64 * 1024) {
    try {
        if (!FS.existsSync(LOG_FILE)) return '';
        const st = FS.statSync(LOG_FILE);
        if (!st.isFile() || st.size <= 0) return '';
        const limit = Math.max(1024, Math.min(1024 * 1024, Math.floor(Number(maxBytes) || 65536)));
        const start = Math.max(0, st.size - limit);
        const length = st.size - start;
        const fd = FS.openSync(LOG_FILE, 'r');
        try {
            const buf = Buffer.alloc(length);
            FS.readSync(fd, buf, 0, length, start);
            let text = buf.toString('utf8');
            if (start > 0) {
                const nl = text.indexOf('\n');
                if (nl !== -1) text = text.slice(nl + 1);
            }
            return text;
        } finally {
            FS.closeSync(fd);
        }
    } catch (e) {
        return '';
    }
}

function logFileInfo() {
    try {
        if (!FS.existsSync(LOG_FILE)) return { path: LOG_FILE, size: 0, mtime: null };
        const st = FS.statSync(LOG_FILE);
        return { path: LOG_FILE, size: st.size, mtime: st.mtime.toISOString() };
    } catch (e) {
        return { path: LOG_FILE, size: 0, mtime: null };
    }
}

module.exports = { LOG_FILE, DEBUG, log, debug, readLogTail, logFileInfo };
