/* This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav
 * (https://github.com/RzdPai/Huawei_Cloud_Webdav), licensed under AGPL-3.0.
 * Modifications: modularization, i18n, CSRF/CSP, config v2 migration, password
 * policy, config import/export, HarmonyOS adaptation (2026-12-23..2026-12-26).
 * See the project LICENSE and NOTICE files for full license text and attribution.
 */
const FS = require('fs');
const PATH = require('path');
const OS = require('os');
const { Writable } = require('stream');
const webdav = require('webdav-server').v2;
const config = require('./config');
const huawei = require('./huawei');
const features = require('./features');

const MAX_UPLOAD_SIZE = 5 * 1024 * 1024;
const SKIP_FILES = ['.DS_Store'];
const ERR_NOT_FOUND = webdav.Errors.ResourceNotFound;
const ERR_BAD_AUTH = webdav.Errors.BadAuthentication;
const pathCaches = {};

function fullyDecodePath(input) {
    let p = String(input ?? '');
    for (let i = 0; i < 8; i++) {
        let d;
        try { d = decodeURIComponent(p); } catch (e) { break; }
        if (d === p) break;
        p = d;
    }
    return p;
}

function stripUrlPrefix(p) {
    let out = String(p ?? '');
    let prev;
    do {
        prev = out;
        out = out.replace(/^\/https?:\/\/[^/]+/i, '');
    } while (out !== prev);
    return out;
}

function normalizePath(input) {
    let p = stripUrlPrefix(fullyDecodePath(input));
    if (p === '') return '/';
    if (!p.startsWith('/')) p = '/' + p;
    return p;
}

function getMimeType(fileName) {
    const ext = PATH.extname(fileName).toLowerCase();
    const types = { '.apk':'application/vnd.android.package-archive','.mp4':'video/mp4','.mkv':'video/x-matroska','.avi':'video/x-msvideo','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.gif':'image/gif','.txt':'text/plain','.js':'application/x-javascript','.json':'application/json','.pdf':'application/pdf','.zip':'application/zip','.rar':'application/x-rar-compressed' };
    return types[ext] || 'application/octet-stream';
}

async function listFolder(username, folderId) {
    const query = `queryParam=${encodeURIComponent(`'${folderId}' in parentFolder`)}&fields=*&pageSize=200`;
    let all = [], cursor = '';
    do {
        const resp = await huawei.apiJSON(username, 'GET', `/drive/v1/files?${query}${cursor ? `&cursor=${cursor}` : ''}`);
        if (resp.files) all.push(...resp.files);
        cursor = resp.nextCursor || '';
    } while (cursor);
    return all.filter(f => !f.recycled && !SKIP_FILES.includes(f.fileName));
}

async function getFileInfoById(username, fileId) { return await huawei.apiJSON(username, 'GET', `/drive/v1/files/${fileId}?fields=*`); }

async function getFileIdByPath(username, fullPath, opts) {
    fullPath = normalizePath(fullPath);
    if (fullPath === '/' || fullPath === '') return { fileId: 'root', mimeType: 'application/vnd.huawei-apps.folder' };
    const noCache = !!(opts && opts.noCache);
    const norm = fullPath.endsWith('/') ? fullPath.slice(0, -1) : fullPath;
    const now = Date.now();
    const key = config.userKey(username);
    if (!pathCaches[key]) pathCaches[key] = new Map();
    const cache = pathCaches[key];
    if (!noCache && cache.has(norm) && cache.get(norm).expires > now) return cache.get(norm);
    const parts = norm.split('/').filter(p => p);
    let currentId = 'root';
    for (let i = 0; i < parts.length; i++) {
        const name = parts[i];
        const children = await listFolder(username, currentId);
        const found = children.find(c => c.fileName === name);
        if (!found) return null;
        currentId = found.id;
        const currentPath = '/' + parts.slice(0, i + 1).join('/');
        cache.set(currentPath, { fileId: found.id, mimeType: found.mimeType, size: found.size, editedTime: found.editedTime, expires: now + 30000 });
        if (i === parts.length - 1) return cache.get(norm);
        if (found.mimeType !== 'application/vnd.huawei-apps.folder') return null;
    }
    return null;
}

async function createFolder(username, parentId, folderName) {
    return await huawei.apiJSON(username, 'POST', '/drive/v1/files?fields=*', { fileName: folderName, mimeType: 'application/vnd.huawei-apps.folder', parentFolder: [parentId] });
}

async function deleteFile(username, fileId) {
    const res = await huawei.apiRequest(username, 'DELETE', `/drive/v1/files/${encodeURIComponent(fileId)}`);
    if (res.statusCode >= 400) throw new Error(`Delete failed ${res.statusCode}: ${res.raw}`);
}

async function updateFileMetadata(username, fileId, newName = null, newParentId = null) {
    const updates = {};
    if (newName) updates.fileName = newName;
    if (newParentId) updates.parentFolder = [newParentId];
    if (Object.keys(updates).length === 0) return;
    await huawei.apiJSON(username, 'PATCH', `/drive/v1/files/${fileId}?fields=*`, updates);
}

async function downloadAsStream(username, fileId, rangeHeader = null) {
    const HTTPS = require('https');
    const make = async (token) => new Promise((resolve, reject) => {
        const headers = { 'Authorization': `Bearer ${token.access_token}` };
        if (rangeHeader) headers['Range'] = rangeHeader;
        const req = HTTPS.request({
            hostname: 'driveapis.cloud.huawei.com.cn',
            path: `/drive/v1/files/${encodeURIComponent(fileId)}?form=content`,
            headers: headers,
            agent: huawei.keepAliveAgent
        }, resolve);
        req.on('error', reject);
        req.end();
    });
    const resp = await huawei.requestWithTokenRetry(username, make);
    if (resp.statusCode !== 200 && resp.statusCode !== 206) {
        let err = '';
        resp.on('data', c => err += c);
        await new Promise(r => resp.on('end', r));
        throw new Error(`Download failed ${resp.statusCode}: ${err}`);
    }
    return resp;
}

async function createUploadSession(username, parentId, fileName, fileSize, mimeType) {
    const res = await huawei.apiRequest(username, 'POST', '/upload/drive/v1/files?uploadType=resume', { fileName, parentFolder: [parentId] }, { 'X-Upload-Content-Type': mimeType, 'X-Upload-Content-Length': fileSize });
    if (res.statusCode >= 400) throw new Error(`Upload session failed: ${res.raw}`);
    return res.headers.location;
}

async function uploadChunk(username, uploadUrl, start, end, total, chunk, mimeType) {
    const urlObj = new URL(uploadUrl);
    const make = async (token) => {
        return await huawei.httpsRequest({
            hostname: urlObj.hostname, path: urlObj.pathname + urlObj.search, method: 'PUT',
            headers: { 'Content-Type': mimeType, 'Content-Length': chunk.length, 'Content-Range': `bytes ${start}-${end - 1}/${total}`, 'Authorization': `Bearer ${token.access_token}` }
        }, chunk);
    };
    const res = await huawei.requestWithTokenRetry(username, make);
    if (res.statusCode === 200 || res.statusCode === 201) return { completed: true };
    if (res.statusCode === 308) {
        const range = res.headers['range'];
        const rm = range ? /bytes=0-(\d+)/.exec(range) : null;
        if (!rm) throw new Error('Chunk upload 308 without a valid Range header');
        const uploaded = parseInt(rm[1], 10) + 1;
        return { completed: false, uploaded };
    }
    throw new Error(`Chunk upload failed ${res.statusCode}`);
}

async function uploadStream(username, parentId, fileName, fileSize, tempFilePath, mimeType) {
    const uploadUrl = await createUploadSession(username, parentId, fileName, fileSize, mimeType);
    if (fileSize > 0) {
        let start = 0;
        while (start < fileSize) {
            const end = Math.min(start + MAX_UPLOAD_SIZE, fileSize);
            const chunkStream = FS.createReadStream(tempFilePath, { start, end: end - 1 });
            const chunkBuffer = await new Promise((resolve, reject) => {
                const chunks = [];
                chunkStream.on('data', c => chunks.push(c));
                chunkStream.on('end', () => resolve(Buffer.concat(chunks)));
                chunkStream.on('error', reject);
            });
            const result = await uploadChunk(username, uploadUrl, start, end, fileSize, chunkBuffer, mimeType);
            if (result.completed) break;
            const nextStart = result.uploaded !== undefined ? result.uploaded : end;
            if (!(nextStart > start)) throw new Error('Chunk upload stalled at byte ' + start);
            start = nextStart;
        }
    }
}

class HuaweiFileSystem extends webdav.FileSystem {
    constructor() { super(); this.locks = new webdav.LocalLockManager(); this.props = new webdav.LocalPropertyManager(); }

    _normalize(pObj) { return normalizePath(pObj.toString()); }
    _lockManager(p, ctx, cb) { cb(null, this.locks); }
    _propertyManager(p, ctx, cb) { cb(null, this.props); }

    _type(pObj, ctx, cb) {
        const p = this._normalize(pObj);
        huawei.withUser(ctx, cb, async u => { if (p === '/') return webdav.ResourceType.Directory; const info = await getFileIdByPath(u, p); if (!info) throw ERR_NOT_FOUND; return info.mimeType === 'application/vnd.huawei-apps.folder' ? webdav.ResourceType.Directory : webdav.ResourceType.File; });
    }

    _readDir(pObj, ctx, cb) {
        const p = this._normalize(pObj), norm = p === '/' ? '/' : p.replace(/\/$/, '');
        huawei.withUser(ctx, cb, async u => { const info = await getFileIdByPath(u, p); if (!info) throw ERR_NOT_FOUND; if (info.mimeType !== 'application/vnd.huawei-apps.folder') throw new Error('Not a directory'); const children = await listFolder(u, info.fileId); const now = Date.now(); const key = config.userKey(u); if (!pathCaches[key]) pathCaches[key] = new Map(); children.forEach(c => { const childPath = (norm === '/' ? '' : norm) + '/' + c.fileName; pathCaches[key].set(childPath, { fileId: c.id, mimeType: c.mimeType, size: c.size, editedTime: c.editedTime, expires: now + 60000 }); }); return children.map(c => c.fileName); });
    }

    _size(pObj, ctx, cb) {
        const p = this._normalize(pObj);
        huawei.withUser(ctx, cb, async u => { if (p === '/') return 0; const info = await getFileIdByPath(u, p); if (!info) throw ERR_NOT_FOUND; if (info.mimeType === 'application/vnd.huawei-apps.folder') return 0; if (info.size !== undefined) return info.size || 0; const fi = await getFileInfoById(u, info.fileId); return fi.size || 0; });
    }

    _lastModifiedDate(pObj, ctx, cb) {
        const p = this._normalize(pObj);
        huawei.withUser(ctx, cb, async u => { if (p === '/') return Date.now(); const info = await getFileIdByPath(u, p); if (!info) throw ERR_NOT_FOUND; if (info.editedTime) return new Date(info.editedTime).getTime(); const fi = await getFileInfoById(u, info.fileId); return new Date(fi.editedTime).getTime(); });
    }

    _creationDate(pObj, ctx, cb) { this._lastModifiedDate(pObj, ctx, cb); }

    _openReadStream(pObj, ctx, cb) {
        const p = this._normalize(pObj);
        huawei.withUser(ctx, cb, async u => {
            if (p === '/') throw new Error('Cannot read root');
            const info = await getFileIdByPath(u, p);
            if (!info) throw ERR_NOT_FOUND;
            if (info.mimeType === 'application/vnd.huawei-apps.folder') throw new Error('Cannot read folder');
            return await downloadAsStream(u, info.fileId, null);
        });
    }

    _create(pObj, ctx, cb) {
        const p = this._normalize(pObj), norm = p === '/' ? '/' : p.replace(/\/$/, '');
        const type = ctx.type;
        huawei.withUser(ctx, cb, async u => { if (type === webdav.ResourceType.File) { const key = config.userKey(u); if (!pathCaches[key]) pathCaches[key] = new Map(); pathCaches[key].set(norm, { fileId: 'virtual_' + Date.now(), mimeType: 'application/octet-stream', size: 0, editedTime: new Date().toISOString(), expires: Date.now() + 60000 }); return; } const parent = PATH.posix.dirname(p), folder = PATH.posix.basename(p); const parentInfo = await getFileIdByPath(u, parent, { noCache: true }); if (!parentInfo || String(parentInfo.fileId).startsWith('virtual_')) throw ERR_NOT_FOUND; await createFolder(u, parentInfo.fileId, folder); const key = config.userKey(u); if (pathCaches[key]) pathCaches[key].clear(); huawei.notifyStorageIndexDirty(u, 'webdav-mkdir'); });
    }

    _openWriteStream(pObj, ctx, cb) {
        const p = this._normalize(pObj), parent = PATH.posix.dirname(p), fileName = PATH.posix.basename(p);
        const temp = PATH.join(OS.tmpdir(), `upload_${Date.now()}_${Math.random().toString(36).substring(2)}`);
        const fileStream = FS.createWriteStream(temp);
        const writable = new Writable({
            write(chunk, enc, cb2) { fileStream.write(chunk, enc, cb2); },
            final(cb2) {
                fileStream.end(async () => {
                    try {
                        const u = huawei.resolveUser(ctx);
                        if (!u) throw ERR_BAD_AUTH;
                        const size = FS.statSync(temp).size;
                        const parentInfo = await getFileIdByPath(u, parent, { noCache: true });
                        if (!parentInfo || String(parentInfo.fileId).startsWith('virtual_')) throw ERR_NOT_FOUND;
                        const existing = await getFileIdByPath(u, p, { noCache: true });
                        const mime = ctx.headers?.['content-type'] || getMimeType(fileName);
                        // Upload the new file first; only remove the previous version after the
                        // upload succeeds, so a failed upload can never destroy the cloud original.
                        await uploadStream(u, parentInfo.fileId, fileName, size, temp, mime);
                        if (existing && !String(existing.fileId).startsWith('virtual_')) {
                            if (features.isEnabled('recycleBin')) await huawei.recycleFile(u, existing.fileId);
                            else await deleteFile(u, existing.fileId);
                        }
                        const key = config.userKey(u);
                        if (pathCaches[key]) pathCaches[key].clear();
                        huawei.notifyStorageIndexDirty(u, 'webdav-upload');
                        cb2();
                    } catch (err) { cb2(err); }
                    finally { try { FS.unlinkSync(temp); } catch (e) {} }
                });
            }
        });
        cb(null, writable);
    }

    _delete(pObj, ctx, cb) {
        const p = this._normalize(pObj);
        huawei.withUser(ctx, cb, async u => { if (p === '/') throw new Error('Cannot delete root'); const info = await getFileIdByPath(u, p, { noCache: true }); if (!info || String(info.fileId).startsWith('virtual_')) throw ERR_NOT_FOUND; if (features.isEnabled('recycleBin')) await huawei.recycleFile(u, info.fileId); else await deleteFile(u, info.fileId); const key = config.userKey(u); if (pathCaches[key]) pathCaches[key].clear(); huawei.notifyStorageIndexDirty(u, 'webdav-delete'); });
    }

    _move(fromObj, toObj, ctx, cb) {
        const from = this._normalize(fromObj), to = this._normalize(toObj);
        huawei.withUser(ctx, cb, async u => { if (from === '/') throw new Error('Cannot move root'); const src = await getFileIdByPath(u, from, { noCache: true }); if (!src) throw ERR_NOT_FOUND; const destParent = PATH.posix.dirname(to), destName = PATH.posix.basename(to); let destParentId = 'root'; if (destParent !== '/' && destParent !== '.') { const dp = await getFileIdByPath(u, destParent, { noCache: true }); if (!dp) throw ERR_NOT_FOUND; destParentId = dp.fileId; } let newName = null, newParentId = null; if (destName !== PATH.posix.basename(from)) newName = destName; let curParent = 'root'; try { const fi = await getFileInfoById(u, src.fileId); curParent = fi.parentFolder?.[0] || 'root'; } catch (e) {} if (destParentId !== curParent) newParentId = destParentId; await updateFileMetadata(u, src.fileId, newName, newParentId); const key = config.userKey(u); if (pathCaches[key]) pathCaches[key].clear(); huawei.notifyStorageIndexDirty(u, 'webdav-move'); });
    }
}

function resetPathCaches() {
    for (const k of Object.keys(pathCaches)) delete pathCaches[k];
    for (const u of config.getUsers()) pathCaches[config.userKey(u.username)] = new Map();
}

function clearPathCache(username) {
    if (username === undefined) { resetPathCaches(); return; }
    delete pathCaches[config.userKey(username)];
}

function ensurePathCache(username) {
    const key = config.userKey(username);
    if (!pathCaches[key]) pathCaches[key] = new Map();
    return pathCaches[key];
}

module.exports = {
    MAX_UPLOAD_SIZE, SKIP_FILES, ERR_NOT_FOUND, ERR_BAD_AUTH, pathCaches,
    fullyDecodePath, stripUrlPrefix, normalizePath, getMimeType,
    listFolder, getFileInfoById, getFileIdByPath, createFolder, deleteFile, updateFileMetadata,
    downloadAsStream, createUploadSession, uploadChunk, uploadStream, HuaweiFileSystem,
    resetPathCaches, clearPathCache, ensurePathCache
};
