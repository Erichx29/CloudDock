/* 6.0.0：HUKS 加密增强 —— Node 侧密钥桥客户端（沙箱 .kbc/ 文件桥）
 *
 * 背景：Node 是独立子进程（native fork/execv 启动，--jitless），无法直接调用
 * ArkTS/HUKS。HUKS 模式下落盘加解密由 ArkTS 主进程完成，Node 通过沙箱内
 * `.kbc/` 目录内的请求/响应文件同步交换数据（见 KeychainBridge.ets）。
 *
 * 环境变量（native StartService 注入）：
 *   CLOUDDOCK_STORAGE_MODE = 'standard' | 'huks'
 *   CLOUDDOCK_KEYCHAIN_DIR  = <filesDir>/webdav/.kbc
 *
 * 约定：标准模式 isEnabled()=false，调用方走普通文件读写；HUKS 模式绝不回退明文。
 */
const FS = require('fs');
const PATH = require('path');
const CRYPTO = require('crypto');

const POLL_MS = 25;
const TIMEOUT_MS = 8000;

function timeoutMs() {
    const v = parseInt(process.env.CLOUDDOCK_KEYCHAIN_TIMEOUT_MS || '', 10);
    return (Number.isFinite(v) && v > 0) ? v : TIMEOUT_MS;
}

function mode() {
    return String(process.env.CLOUDDOCK_STORAGE_MODE || 'standard').toLowerCase();
}
function dir() {
    return String(process.env.CLOUDDOCK_KEYCHAIN_DIR || '');
}
function isEnabled() {
    return mode() === 'huks' && dir() !== '';
}

function keychainError(code, message) {
    const err = new Error(message || code);
    err.code = code;
    return err;
}

/** 同步 sleep（Node 主线程允许 Atomics.wait；用于轮询文件响应，避免忙等占满 CPU） */
function sleepSync(ms) {
    try {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    } catch (e) {
        const end = Date.now() + ms;
        while (Date.now() < end) { /* fallback busy wait */ }
    }
}

function request(op, name, dataB64) {
    if (!isEnabled()) {
        throw keychainError('keychain_disabled', 'HUKS keychain bridge is not enabled');
    }
    const bridgeDir = dir();
    if (!FS.existsSync(bridgeDir)) {
        throw keychainError('keychain_unavailable', 'keychain bridge dir missing: ' + bridgeDir);
    }
    const id = CRYPTO.randomBytes(8).toString('hex');
    const reqPath = PATH.join(bridgeDir, 'req-' + id + '.json');
    const tmpPath = reqPath + '.tmp';
    const resPath = PATH.join(bridgeDir, 'res-' + id + '.json');
    const payload = JSON.stringify({ id, op, name, data: dataB64 });
    FS.writeFileSync(tmpPath, payload, { mode: 0o600 });
    FS.renameSync(tmpPath, reqPath);
    const deadline = Date.now() + timeoutMs();
    try {
        while (Date.now() < deadline) {
            if (FS.existsSync(resPath)) {
                let res = null;
                try { res = JSON.parse(FS.readFileSync(resPath, 'utf8')); } catch (e) { res = null; }
                if (res && res.ok === true && typeof res.data === 'string') {
                    return res.data;
                }
                const code = (res && typeof res.error === 'string' && res.error) ? res.error : 'keychain_error';
                throw keychainError(code, 'keychain ' + op + ' failed: ' + code);
            }
            sleepSync(POLL_MS);
        }
        throw keychainError('keychain_timeout', 'keychain ' + op + ' timeout (' + name + ')');
    } finally {
        for (const p of [reqPath, resPath, tmpPath]) {
            try {
                if (FS.existsSync(p)) FS.unlinkSync(p);
            } catch (e) { /* best-effort */ }
        }
    }
}

/** 加密：明文 UTF-8 字符串 → base64 密文封装 */
function seal(name, plaintext) {
    return request('seal', name, Buffer.from(String(plaintext), 'utf8').toString('base64'));
}

/** 解密：base64 密文封装 → 明文 UTF-8 字符串 */
function unseal(name, box) {
    const b64 = request('unseal', name, String(box || '').trim());
    return Buffer.from(b64, 'base64').toString('utf8');
}

module.exports = { isEnabled, seal, unseal, sleepSync, mode, dir };
