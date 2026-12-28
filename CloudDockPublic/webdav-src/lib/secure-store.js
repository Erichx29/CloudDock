/* 6.0.0：配置安全存储封装（HUKS 加密增强）
 *
 * 标准模式：与既有行为完全一致（直接读写沙箱 0600 文件）。
 * HUKS 模式：对配置类文件（users.json 及其 .bak / 快照、oauth-credentials.json）透明加密，
 *   物理落盘为 `<逻辑路径>.enc`（内容为 CDHK1 密文封装），明文不落盘。
 *   读写均经 keychain-client 走沙箱 `.kbc/` 文件桥由 ArkTS 主进程（HUKS）完成。
 *
 * 逻辑路径 = 未加密时的文件路径；调用方（config.js / credentials.js）按逻辑路径使用本模块。
 */
const FS = require('fs');
const PATH = require('path');
const keychain = require('./keychain-client');

const ENC_SUFFIX = '.enc';

function isHuksMode() {
    return keychain.isEnabled();
}

/** 加密类文件归类：users.json 及其备份/快照 → 'users.json'；oauth-credentials.json（含 .bak）→ 'oauth-credentials.json' */
function secureKind(filePath) {
    const base = PATH.basename(String(filePath || ''));
    if (base === 'users.json' || (base.startsWith('users.json.') && base.endsWith('.bak'))) return 'users.json';
    if (base === 'oauth-credentials.json' || base === 'oauth-credentials.json.bak') return 'oauth-credentials.json';
    return '';
}

function isSecure(filePath) {
    return secureKind(filePath) !== '';
}

function physical(filePath) {
    return (isHuksMode() && isSecure(filePath)) ? filePath + ENC_SUFFIX : filePath;
}

function huksError(code, message) {
    const err = new Error(message || code);
    err.code = code;
    return err;
}

function exists(filePath) {
    return FS.existsSync(physical(filePath));
}

function readText(filePath) {
    if (!isHuksMode() || !isSecure(filePath)) {
        return FS.existsSync(filePath) ? FS.readFileSync(filePath, 'utf8') : null;
    }
    const p = physical(filePath);
    if (FS.existsSync(p)) {
        // 密文已存在但残留明文：删除明文残片，延续加密态账号状态
        if (FS.existsSync(filePath)) {
            try { FS.unlinkSync(filePath); } catch (e) { /* best-effort */ }
        }
        return keychain.unseal(secureKind(filePath), FS.readFileSync(p, 'utf8'));
    }
    if (FS.existsSync(filePath)) {
        // 6.0.3：HUKS 模式却只有明文（切换/停服竞态未迁移完）：经密钥桥补加密为 .enc 并删明文，
        // 再解密返回，延续账号状态而非直接锁死配置；仅当密钥桥不可用时才报 huks_plain_leftover。
        try {
            const plain = FS.readFileSync(filePath, 'utf8');
            const box = keychain.seal(secureKind(filePath), plain);
            const tmp = p + '.tmp';
            writeRawTmp(tmp, box, 0o600);
            FS.renameSync(tmp, p);
            FS.unlinkSync(filePath);
            return keychain.unseal(secureKind(filePath), FS.readFileSync(p, 'utf8'));
        } catch (e) {
            throw huksError('huks_plain_leftover', 'plaintext config present in HUKS mode: ' + PATH.basename(filePath) + ' (' + (e && e.message ? e.message : String(e)) + ')');
        }
    }
    return null;
}

function writeRawTmp(tmpPath, text, mode) {
    const fd = FS.openSync(tmpPath, 'w', mode || 0o600);
    try {
        FS.writeSync(fd, text);
        try { FS.fsyncSync(fd); } catch (e) { /* 某些文件系统不支持 fsync，忽略 */ }
    } finally {
        FS.closeSync(fd);
    }
    try { FS.chmodSync(tmpPath, mode || 0o600); } catch (e) { /* best-effort */ }
}

/** 等价于原 config.writeConfigAtomic：写 tmp → fsync → 复制旧文件为 .bak → rename */
function writeConfigAtomic(filePath, data) {
    if (!isHuksMode() || !isSecure(filePath)) {
        const tmp = filePath + '.tmp';
        writeRawTmp(tmp, data, 0o600);
        try {
            if (FS.existsSync(filePath)) {
                FS.writeFileSync(filePath + '.bak', FS.readFileSync(filePath));
            }
        } catch (e) { /* best-effort */ }
        FS.renameSync(tmp, filePath);
        return;
    }
    const kind = secureKind(filePath);
    const p = physical(filePath);
    const box = keychain.seal(kind, data);
    const tmp = p + '.tmp';
    writeRawTmp(tmp, box, 0o600);
    try {
        if (FS.existsSync(p) && !PATH.basename(filePath).endsWith('.bak')) {
            // 密文可直接复制为备份（同名 kind 前缀，解封时按同 kind 校验）
            FS.writeFileSync(physical(filePath + '.bak'), FS.readFileSync(p));
        }
    } catch (e) { /* best-effort */ }
    FS.renameSync(tmp, p);
}

/** 普通原子写（无 .bak 复制）：供 credentials 等 0600 文件使用 */
function writeTextAtomic(filePath, text, opts) {
    const mode = (opts && opts.mode) || 0o600;
    if (!isHuksMode() || !isSecure(filePath)) {
        const tmp = filePath + '.tmp';
        writeRawTmp(tmp, text, mode);
        FS.renameSync(tmp, filePath);
        try { FS.chmodSync(filePath, mode); } catch (e) { /* best-effort */ }
        return;
    }
    const p = physical(filePath);
    const box = keychain.seal(secureKind(filePath), text);
    const tmp = p + '.tmp';
    writeRawTmp(tmp, box, mode);
    FS.renameSync(tmp, p);
    try { FS.chmodSync(p, mode); } catch (e) { /* best-effort */ }
}

/** 非原子写（快照等） */
function writeText(filePath, text, opts) {
    const mode = (opts && opts.mode) || 0o600;
    if (!isHuksMode() || !isSecure(filePath)) {
        FS.writeFileSync(filePath, text, opts);
        return;
    }
    const box = keychain.seal(secureKind(filePath), text);
    FS.writeFileSync(physical(filePath), box, { mode });
}

function readdirLogical(dir) {
    let names;
    try { names = FS.readdirSync(dir); } catch (e) { return []; }
    if (!isHuksMode()) return names;
    const out = [];
    for (const n of names) {
        if (n.endsWith(ENC_SUFFIX)) out.push(n.slice(0, -ENC_SUFFIX.length));
    }
    return out;
}

function stat(filePath) {
    return FS.statSync(physical(filePath));
}

function unlink(filePath) {
    const p = physical(filePath);
    if (FS.existsSync(p)) FS.unlinkSync(p);
}

/** best-effort 删除逻辑文件及其临时/明文残留（credentials reset 用） */
function remove(filePath) {
    for (const p of [physical(filePath), physical(filePath) + '.tmp', filePath, filePath + '.tmp']) {
        try {
            if (FS.existsSync(p)) FS.unlinkSync(p);
        } catch (e) { /* best-effort */ }
    }
}

module.exports = {
    ENC_SUFFIX,
    isHuksMode, isSecure, secureKind, physical,
    exists, readText,
    writeConfigAtomic, writeTextAtomic, writeText,
    readdirLogical, stat, unlink, remove
};
