/* 5.2.0：文件内容代理辅助（点击预览/下载/外部应用打开）
 * - 内联预览类型白名单（HTML/SVG 等不安全的文本一律降级为 text/plain 或 attachment）
 * - Content-Disposition 文件名安全编码（RFC 5987）
 * - 沙箱下载暂存（供 ArkTS 原生桥复制到用户位置或交给外部应用打开）
 *
 * This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav, AGPL-3.0.
 */
const FS = require('fs');
const PATH = require('path');
const crypto = require('crypto');
const driveFs = require('./drive-fs');

// 允许通过环境变量覆盖下载暂存根目录（供测试隔离，生产不设置）
const DOWNLOAD_ROOT = process.env.WEBDAV_DOWNLOAD_ROOT || PATH.join(__dirname, '..', 'downloads');
const DOWNLOAD_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const TEXT_EXTENSIONS = [
    'txt', 'md', 'markdown', 'csv', 'tsv', 'log', 'json', 'xml', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg',
    'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'css', 'scss', 'less', 'html', 'htm', 'vue', 'ets',
    'sh', 'bash', 'zsh', 'bat', 'ps1', 'py', 'rb', 'php', 'go', 'rs', 'c', 'h', 'cc', 'cpp', 'hpp',
    'java', 'kt', 'gradle', 'sql', 'srt', 'vtt', 'diff', 'patch'
];
const TEXT_MIME_SET = new Set([
    'application/json', 'application/xml', 'application/javascript', 'application/x-javascript',
    'application/x-sh', 'application/x-yaml', 'application/yaml', 'application/toml', 'application/x-toml'
]);
const INLINE_IMAGE_SET = new Set([
    'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp', 'image/avif', 'image/svg+xml'
]);
const MIME_RE = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/;

function normalizeMime(value) {
    const m = String(value || '').split(';')[0].trim().toLowerCase();
    return MIME_RE.test(m) ? m : '';
}

function extOf(name) {
    const text = String(name || '');
    const base = text.slice(text.lastIndexOf('/') + 1);
    const idx = base.lastIndexOf('.');
    if (idx <= 0 || idx === base.length - 1) return '';
    return base.slice(idx + 1).toLowerCase();
}

function isTextLike(name, mime) {
    const m = normalizeMime(mime);
    if (m.indexOf('text/') === 0) return true;
    if (TEXT_MIME_SET.has(m)) return true;
    return TEXT_EXTENSIONS.indexOf(extOf(name)) >= 0;
}

const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'svg'];
const VIDEO_EXTS = ['mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi'];
const AUDIO_EXTS = ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac'];

/** 预览类型：image / video / audio / pdf / text / binary */
function resolvePreviewKind(name, upstreamMime) {
    let mime = normalizeMime(upstreamMime);
    if (!mime) mime = normalizeMime(driveFs.getMimeType(String(name || '')));
    const ext = extOf(name);
    if (mime.indexOf('image/') === 0 || IMAGE_EXTS.indexOf(ext) >= 0) return 'image';
    if (mime.indexOf('video/') === 0 || VIDEO_EXTS.indexOf(ext) >= 0) return 'video';
    if (mime.indexOf('audio/') === 0 || AUDIO_EXTS.indexOf(ext) >= 0) return 'audio';
    if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
    if (isTextLike(name, mime)) return 'text';
    return 'binary';
}

/**
 * 内联响应 Content-Type 白名单。
 * 返回空串表示不允许 inline（调用方应降级为 attachment）；文本类一律以 text/plain 输出，避免同源 HTML/脚本执行。
 */
function inlineContentType(name, upstreamMime) {
    let mime = normalizeMime(upstreamMime);
    const kind = resolvePreviewKind(name, mime);
    if (kind === 'image') {
        if (!mime) mime = 'image/' + (extOf(name) === 'svg' ? 'svg+xml' : extOf(name) === 'jpg' ? 'jpeg' : extOf(name));
        return INLINE_IMAGE_SET.has(mime) ? mime : '';
    }
    if (kind === 'video') {
        if (!mime) mime = 'video/' + extOf(name);
        return /^video\//.test(mime) ? mime : '';
    }
    if (kind === 'audio') {
        if (!mime) mime = 'audio/' + extOf(name);
        return /^audio\//.test(mime) ? mime : '';
    }
    if (kind === 'pdf') return 'application/pdf';
    if (kind === 'text') return 'text/plain; charset=utf-8';
    return '';
}

/** 附件下载用 Content-Type：合法 mime 原样返回，否则按文件名推断，最后回落 octet-stream */
function resolveDownloadMime(name, upstreamMime) {
    const m = normalizeMime(upstreamMime);
    if (m && m !== 'application/octet-stream') return m;
    const byName = normalizeMime(driveFs.getMimeType(String(name || '')));
    return byName || m || 'application/octet-stream';
}

function buildContentDisposition(kind, fileName) {
    const prefix = kind === 'inline' ? 'inline' : 'attachment';
    const raw = String(fileName || 'download').replace(/[\r\n\t\u0000]/g, '').trim() || 'download';
    const ascii = raw.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_').slice(0, 120) || 'download';
    return prefix + '; filename="' + ascii + "\"; filename*=UTF-8''" + encodeURIComponent(raw);
}

/** 取文件名基名并清洗非法/路径穿越字符，保留扩展名并限长 */
function safeFileName(name) {
    let base = String(name || '').replace(/\\/g, '/');
    base = base.slice(base.lastIndexOf('/') + 1);
    base = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').replace(/^\.+/, '').replace(/[. ]+$/, '').trim();
    if (!base) base = 'download';
    if (base.length > 100) {
        const ext = PATH.extname(base).slice(0, 16);
        base = base.slice(0, Math.max(1, 100 - ext.length)) + ext;
    }
    return base;
}

/** 清理过期的沙箱下载暂存（仅本应用 downloads 目录，best-effort） */
function pruneDownloads(maxAgeMs) {
    const maxAge = Number(maxAgeMs) || DOWNLOAD_MAX_AGE_MS;
    let removed = 0;
    try {
        if (!FS.existsSync(DOWNLOAD_ROOT)) return removed;
        const now = Date.now();
        for (const name of FS.readdirSync(DOWNLOAD_ROOT)) {
            const full = PATH.join(DOWNLOAD_ROOT, name);
            try {
                const stat = FS.statSync(full);
                if (now - stat.mtimeMs > maxAge) {
                    FS.rmSync(full, { recursive: true, force: true });
                    removed += 1;
                }
            } catch (e) { /* ignore single entry */ }
        }
    } catch (e) { /* ignore */ }
    return removed;
}

/* ---------- 5.3.0：沙箱下载缓存 + 大文件并发分块 ---------- */
const PARALLEL_THRESHOLD_BYTES = 4 * 1024 * 1024;
const PARALLEL_CHUNKS = 4;
const CACHE_TTL_MS = 60 * 60 * 1000;
const META_NAME = 'meta.json';

function cacheDirFor(username, fileId) {
    const key = crypto.createHash('sha1').update(String(username || '') + '\n' + String(fileId || '')).digest('hex').slice(0, 20);
    return PATH.join(DOWNLOAD_ROOT, 'c-' + key);
}

function readMeta(dir) {
    try {
        const raw = FS.readFileSync(PATH.join(dir, META_NAME), 'utf8');
        const meta = JSON.parse(raw);
        return meta && typeof meta === 'object' ? meta : null;
    } catch (e) { return null; }
}

function writeMeta(dir, meta) {
    const tmp = PATH.join(dir, META_NAME + '.tmp');
    FS.writeFileSync(tmp, JSON.stringify(meta));
    FS.renameSync(tmp, PATH.join(dir, META_NAME));
}

function fileSizeOrMinusOne(file) {
    try {
        const st = FS.statSync(file);
        return st.isFile() ? st.size : -1;
    } catch (e) { return -1; }
}

function isValidCacheHit(meta, dir, knownSize, editedTime) {
    if (!meta || !meta.name || !(Number(meta.size) > 0)) return false;
    const age = Date.now() - Number(meta.completedAt || 0);
    if (!(age >= 0) || age > CACHE_TTL_MS) return false;
    if (safeFileName(meta.name) !== meta.name) return false;
    const file = PATH.join(dir, meta.name);
    if (fileSizeOrMinusOne(file) !== Number(meta.size)) return false;
    if (knownSize > 0 && Number(meta.size) !== knownSize) return false;
    if (editedTime && meta.editedTime && String(meta.editedTime) !== editedTime) return false;
    return true;
}

async function getRemoteFileMeta(username, fileId) {
    try {
        const info = await driveFs.getFileInfoById(username, fileId);
        if (!info || typeof info !== 'object') return null;
        const size = Number(info.size);
        return {
            size: Number.isFinite(size) && size > 0 ? size : 0,
            editedTime: info.editedTime ? String(info.editedTime) : ''
        };
    } catch (e) { return null; }
}

function writeAllSync(fd, buf, position) {
    let off = 0;
    while (off < buf.length) {
        const n = FS.writeSync(fd, buf, off, buf.length - off, position + off);
        if (!(n > 0)) throw new Error('write failed');
        off += n;
    }
}

/** 大文件并发 Range 分块下载到指定文件；上游不按 206 返回时抛 range_unsupported 由调用方回退单流 */
async function downloadParallelToFile(username, fileId, destPath, size) {
    const count = Math.min(PARALLEL_CHUNKS, Math.max(2, Math.ceil(size / (1024 * 1024))));
    const chunkSize = Math.ceil(size / count);
    const fd = FS.openSync(destPath, 'w');
    const active = [];
    let firstError = null;
    const destroyAll = function () {
        active.forEach(function (resp) { try { resp.destroy(); } catch (e) { /* ignore */ } });
    };
    try {
        FS.ftruncateSync(fd, size);
        const jobs = [];
        let actual = 0;
        for (let i = 0; i < count; i++) {
            const startPos = i * chunkSize;
            const endPos = Math.min(size - 1, startPos + chunkSize - 1);
            if (startPos > endPos) break;
            actual += 1;
            jobs.push((async function (s, e) {
                const resp = await driveFs.downloadAsStream(username, fileId, 'bytes=' + s + '-' + e);
                if (!resp || resp.statusCode !== 206) {
                    if (resp) { try { resp.destroy(); } catch (err) { /* ignore */ } }
                    const err = new Error('range unsupported');
                    err.code = 'range_unsupported';
                    throw err;
                }
                active.push(resp);
                if (firstError) { try { resp.destroy(); } catch (err) { /* ignore */ } throw firstError; }
                let pos = s;
                for await (const chunk of resp) {
                    if (pos + chunk.length > e + 1) throw new Error('range overflow');
                    writeAllSync(fd, chunk, pos);
                    pos += chunk.length;
                }
                if (pos !== e + 1) throw new Error('range incomplete');
            })(startPos, endPos).catch(function (err) {
                if (!firstError) { firstError = err; destroyAll(); }
                throw err;
            }));
        }
        const settled = await Promise.allSettled(jobs);
        if (firstError) throw firstError;
        for (const item of settled) { if (item.status === 'rejected') throw item.reason; }
        return actual;
    } finally {
        try { FS.closeSync(fd); } catch (e) { /* ignore */ }
    }
}

async function downloadSingleToFile(username, fileId, destPath) {
    const resp = await driveFs.downloadAsStream(username, fileId, null);
    await new Promise(function (resolve, reject) {
        const ws = FS.createWriteStream(destPath);
        let failed = false;
        const fail = function (err) {
            if (failed) return;
            failed = true;
            try { ws.destroy(); } catch (e) { /* ignore */ }
            try { resp.destroy(); } catch (e) { /* ignore */ }
            reject(err);
        };
        resp.on('error', fail);
        ws.on('error', fail);
        ws.on('finish', function () { if (!failed) resolve(); });
        resp.pipe(ws);
    });
}

/**
 * 将华为云盘文件下载到沙箱 downloads/c-<hash>/<safeName>：
 * - 同账号同 fileId 1 小时内复用已完成文件（按远端 size/editedTime 校验，避免重复下载）
 * - 已知大小 ≥ 4MB 走 4 并发 Range 分块（失败自动回退单流）
 * 返回 { id, name, path, size, cached, chunks }
 */
async function saveDownload(username, fileId, fileName) {
    const safeName = safeFileName(fileName);
    const dir = cacheDirFor(username, fileId);
    FS.mkdirSync(dir, { recursive: true });
    const remote = await getRemoteFileMeta(username, fileId);
    const knownSize = remote ? remote.size : 0;
    const editedTime = remote ? remote.editedTime : '';
    const meta = readMeta(dir);
    if (meta && isValidCacheHit(meta, dir, knownSize, editedTime)) {
        return {
            id: PATH.basename(dir),
            name: meta.name,
            path: PATH.join(dir, meta.name),
            size: Number(meta.size) || 0,
            cached: true,
            chunks: 0
        };
    }
    const dest = PATH.join(dir, safeName);
    const tmp = dest + '.part';
    let chunks = 0;
    try {
        if (knownSize >= PARALLEL_THRESHOLD_BYTES) {
            try {
                chunks = await downloadParallelToFile(username, fileId, tmp, knownSize);
                if (fileSizeOrMinusOne(tmp) !== knownSize) throw new Error('parallel size mismatch');
            } catch (e) {
                chunks = 0;
                try { FS.rmSync(tmp, { force: true }); } catch (err) { /* ignore */ }
            }
        }
        if (!chunks) {
            await downloadSingleToFile(username, fileId, tmp);
            chunks = 1;
        }
        const size = fileSizeOrMinusOne(tmp);
        if (!(size > 0)) throw new Error('Download produced no file');
        FS.renameSync(tmp, dest);
        try {
            for (const n of FS.readdirSync(dir)) {
                if (n !== safeName && n !== META_NAME && n !== META_NAME + '.tmp') {
                    FS.rmSync(PATH.join(dir, n), { recursive: true, force: true });
                }
            }
        } catch (e) { /* best-effort stale cleanup */ }
        try {
            writeMeta(dir, { username, fileId, name: safeName, size, editedTime, completedAt: Date.now() });
        } catch (e) { /* best-effort cache meta */ }
        return { id: PATH.basename(dir), name: safeName, path: dest, size, cached: false, chunks };
    } catch (err) {
        try { FS.rmSync(tmp, { force: true }); } catch (e) { /* ignore */ }
        throw err;
    }
}

module.exports = {
    DOWNLOAD_ROOT,
    DOWNLOAD_MAX_AGE_MS,
    normalizeMime,
    extOf,
    isTextLike,
    resolvePreviewKind,
    inlineContentType,
    resolveDownloadMime,
    buildContentDisposition,
    safeFileName,
    pruneDownloads,
    saveDownload,
    PARALLEL_THRESHOLD_BYTES,
    PARALLEL_CHUNKS,
    CACHE_TTL_MS,
    cacheDirFor,
    isValidCacheHit
};
