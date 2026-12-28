/* 5.1.0：缩略图代理与内存缓存（Huawei Drive Thumbnail:get）
 * - 只读能力：图片/视频等文件的预览缩略图，只读账号同样可用
 * - 按「username + fileId」做 TTL + LRU 内存缓存，负结果短缓存，并合并并发回源
 * - 仅接受真实图片字节（JPEG/PNG/GIF/WEBP 魔数校验），拒绝非图片/超大响应
 *
 * This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav, AGPL-3.0.
 */
const huawei = require('./huawei');

const DEFAULT_OPTIONS = {
    ttlMs: 10 * 60 * 1000,       // 正缓存 10 分钟
    negativeTtlMs: 60 * 1000,    // 负缓存 1 分钟（无缩略图/回源失败均短缓存，避免反复打华为）
    maxEntries: 300,
    maxBytes: 8 * 1024 * 1024,
    maxItemBytes: 2 * 1024 * 1024
};


function isValidFileId(fileId) {
    return typeof fileId === 'string' &&
        fileId.length > 0 &&
        fileId.length <= 300 &&
        !/[\u0000-\u001f\u007f/\\?#]/.test(fileId);
}

/** 按真实字节魔数识别图片类型（Huawei 缩略图 Return JPEG/PNG 等） */
function sniffImageType(buffer) {
    if (!buffer || buffer.length < 4) return '';
    if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) return 'image/jpeg';
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47) return 'image/png';
    if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) return 'image/gif';
    if (buffer.length >= 12 &&
        buffer.toString('ascii', 0, 4) === 'RIFF' &&
        buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    return '';
}

/** 只信任真实图片魔数；Content-Type 仅作辅助记录，防止把非图片响应当缩略图输出 */
function normalizeImageType(headerValue, buffer) {
    return sniffImageType(buffer);
}

/**
 * @param {{ fetchRaw: (username:string, fileId:string) => Promise<{statusCode:number, headers?:object, buffer?:Buffer}>, now?: () => number, options?: object }} deps
 */
function createThumbnailService(deps) {
    const fetchRaw = deps && deps.fetchRaw;
    const now = (deps && deps.now) || Date.now;
    const opts = Object.assign({}, DEFAULT_OPTIONS, (deps && deps.options) || {});
    const cache = new Map(); // key -> { value: {buffer, contentType, bytes} | null, bytes, expiresAt }
    const inflight = new Map();
    const stats = { hits: 0, misses: 0, fetches: 0, errors: 0 };
    let totalBytes = 0;

    function dropEntry(key, entry) {
        cache.delete(key);
        if (entry && entry.bytes) totalBytes -= entry.bytes;
    }

    function cacheSet(key, entry) {
        if (cache.has(key)) dropEntry(key, cache.get(key));
        if (entry.bytes > opts.maxBytes) return; // 单条超总缓存上限则不缓存
        cache.set(key, entry);
        totalBytes += entry.bytes || 0;
        while (cache.size > opts.maxEntries || totalBytes > opts.maxBytes) {
            const oldestKey = cache.keys().next().value;
            if (oldestKey === undefined) break;
            dropEntry(oldestKey, cache.get(oldestKey));
        }
    }

    function cacheGet(key) {
        if (!cache.has(key)) return undefined;
        const entry = cache.get(key);
        if (entry.expiresAt <= now()) {
            dropEntry(key, entry);
            return undefined;
        }
        // LRU：命中后移到队尾
        cache.delete(key);
        cache.set(key, entry);
        return entry;
    }

    async function get(username, fileId) {
        const uid = String(username || '').trim();
        const fid = String(fileId || '').trim();
        if (!uid || !isValidFileId(fid)) return null;
        const key = uid + '\u0000' + fid;

        const cached = cacheGet(key);
        if (cached !== undefined) {
            stats.hits += 1;
            return cached.value;
        }
        stats.misses += 1;

        if (inflight.has(key)) return inflight.get(key);
        stats.fetches += 1;
        const task = (async () => {
            try {
                const res = await fetchRaw(uid, fid);
                const buffer = res && res.buffer;
                if (!res || res.statusCode !== 200 || !buffer || buffer.length === 0 || buffer.length > opts.maxItemBytes) {
                    cacheSet(key, { value: null, bytes: 0, expiresAt: now() + opts.negativeTtlMs });
                    return null;
                }
                const contentType = normalizeImageType(res.headers && (res.headers['content-type'] || res.headers['Content-Type']), buffer);
                if (!contentType) {
                    cacheSet(key, { value: null, bytes: 0, expiresAt: now() + opts.negativeTtlMs });
                    return null;
                }
                const value = { buffer, contentType, bytes: buffer.length };
                cacheSet(key, { value, bytes: value.bytes, expiresAt: now() + opts.ttlMs });
                return value;
            } catch (err) {
                stats.errors += 1;
                cacheSet(key, { value: null, bytes: 0, expiresAt: now() + opts.negativeTtlMs });
                throw err;
            } finally {
                inflight.delete(key);
            }
        })();
        inflight.set(key, task);
        return task;
    }

    function clear(username) {
        if (!username) {
            cache.clear();
            totalBytes = 0;
            return;
        }
        const prefix = String(username).trim() + '\u0000';
        for (const key of Array.from(cache.keys())) {
            if (key.indexOf(prefix) === 0) dropEntry(key, cache.get(key));
        }
    }

    function statsSnapshot() {
        return {
            entries: cache.size,
            bytes: totalBytes,
            hits: stats.hits,
            misses: stats.misses,
            fetches: stats.fetches,
            errors: stats.errors,
            inflight: inflight.size
        };
    }

    return { get, clear, stats: statsSnapshot, options: opts };
}

const defaultService = createThumbnailService({
    fetchRaw: (username, fileId) => huawei.getThumbnailRaw(username, fileId)
});

module.exports = {
    get: defaultService.get,
    clear: defaultService.clear,
    stats: defaultService.stats,
    createThumbnailService,
    isValidFileId,
    sniffImageType,
    normalizeImageType,
    DEFAULT_OPTIONS
};
