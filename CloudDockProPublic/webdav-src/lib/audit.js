/* Lightweight audit log for administrative and destructive Drive actions.
 * File rotates at 2 MB; the admin API returns the latest 100 lines.
 */
const FS = require('fs');
const PATH = require('path');
const { log } = require('./logger');
const { sanitizeTokenError } = require('./token-status');

const AUDIT_FILE = PATH.join(__dirname, '..', 'audit.log');
const MAX_BYTES = 2 * 1024 * 1024;

let activeFile = AUDIT_FILE;

function initAudit(filePath) {
    activeFile = filePath || AUDIT_FILE;
}

function rotateIfNeeded() {
    try {
        if (!FS.existsSync(activeFile)) return;
        const st = FS.statSync(activeFile);
        if (st.size < MAX_BYTES) return;
        const old = activeFile + '.1';
        try { if (FS.existsSync(old)) FS.unlinkSync(old); } catch (e) { /* ignore */ }
        FS.renameSync(activeFile, old);
    } catch (e) {
        log('Audit rotate failed: ' + e.message);
    }
}

function audit(action, username, detail) {
    try {
        rotateIfNeeded();
        const entry = {
            at: new Date().toISOString(),
            action: String(action || 'unknown').slice(0, 80),
            username: username ? String(username).slice(0, 120) : '',
            detail: detail === undefined ? '' : sanitizeTokenError(typeof detail === 'string' ? detail : JSON.stringify(detail))
        };
        FS.appendFileSync(activeFile, JSON.stringify(entry) + '\n', 'utf8');
    } catch (e) {
        log('Audit write failed: ' + e.message);
    }
}

function listAudit(limit) {
    const max = Math.min(100, Math.max(1, Math.floor(Number(limit) || 100)));
    try {
        if (!FS.existsSync(activeFile)) return [];
        const text = FS.readFileSync(activeFile, 'utf8');
        const lines = text.split('\n').filter(Boolean).slice(-max);
        const out = [];
        for (const line of lines) {
            try {
                const item = JSON.parse(line);
                if (item && typeof item === 'object') out.push(item);
            } catch (e) { /* skip malformed line */ }
        }
        return out.reverse();
    } catch (e) {
        log('Audit read failed: ' + e.message);
        return [];
    }
}

module.exports = { AUDIT_FILE, initAudit, audit, listAudit };
