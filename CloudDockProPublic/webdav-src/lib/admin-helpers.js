/* 5.0.0 工程底座：管理端纯工具函数（从 admin.js 拆出），调用点不变。
 * This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav, AGPL-3.0.
 */
const os = require('os');
const net = require('net');

function quotaOf(user) {
    const q = user && user.huawei && user.huawei.storageQuota;
    if (!q) return null;
    return { usedBytes: Number(q.usedSpace) || 0, totalBytes: Number(q.userCapacity) || 0 };
}

function getLanIp() {
    try {
        const ifaces = os.networkInterfaces();
        for (const name of Object.keys(ifaces)) {
            for (const item of ifaces[name] || []) {
                if (item && item.family === 'IPv4' && !item.internal) return item.address;
            }
        }
    } catch (e) {
        // ignore
    }
    return '';
}

function checkPortAvailable(port, host) {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.once('listening', () => {
            probe.close(() => resolve());
        });
        probe.listen(port, host);
    });
}

function normalizeIds(body) {
    const raw = body && (Array.isArray(body.ids) ? body.ids : (body.id ? [body.id] : []));
    return raw.map(x => String(x || '').trim()).filter(Boolean);
}

function matchSearchType(file, type) {
    if (!type || type === 'all') return true;
    const mime = String(file && file.mimeType || '');
    if (type === 'folder') return mime === 'application/vnd.huawei-apps.folder';
    if (type === 'file') return mime !== 'application/vnd.huawei-apps.folder';
    if (type === 'image') return mime.startsWith('image/');
    if (type === 'video') return mime.startsWith('video/');
    if (type === 'audio') return mime.startsWith('audio/');
    if (type === 'document') return /(pdf|word|excel|presentation|text)/.test(mime);
    return true;
}

function sortSearchFiles(files, sort) {
    const list = files.slice();
    if (sort === 'fileName asc') {
        list.sort((a, b) => String(a.fileName || '').localeCompare(String(b.fileName || '')));
    } else if (sort === 'size desc') {
        list.sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));
    } else {
        list.sort((a, b) => String(b.editedTime || '').localeCompare(String(a.editedTime || '')));
    }
    return list;
}

module.exports = {
    quotaOf, getLanIp, checkPortAvailable, normalizeIds, matchSearchType, sortSearchFiles
};
