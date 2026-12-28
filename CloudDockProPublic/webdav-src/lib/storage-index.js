/* 5.0.0 工程底座：存储索引 / 扫描 / 分析模块（从 huawei.js 拆出）
 * 通过依赖注入接收底层 API，避免与 huawei.js 循环依赖；行为与导出保持不变。
 * This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav, AGPL-3.0.
 */
function createStorageIndex(deps) {
    const { FS, PATH, config, log, sanitizeTokenError, apiJSON, listFolderRaw } = deps;

    const FOLDER_MIME = 'application/vnd.huawei-apps.folder';
    const INDEX_CONCURRENCY = 6;
    const INDEX_FILE = process.env.WEBDAV_INDEX_FILE || PATH.join(__dirname, '..', 'webdav-index.json');
    const storageIndexStore = new Map();
    let storageIndexFile = INDEX_FILE;
    let storageIndexLoaded = false;
    let storageIndexDirtyHandler = null;

    function setStorageIndexDirtyHandler(fn) {
        storageIndexDirtyHandler = typeof fn === 'function' ? fn : null;
    }

    function notifyStorageIndexDirty(username, reason) {
        if (!storageIndexDirtyHandler) return;
        try { storageIndexDirtyHandler(username || '', reason || 'change'); }
        catch (e) { log('Storage index dirty handler failed: ' + e.message); }
    }

    function storageCategory(file) {
        const name = String(file && file.fileName || '');
        const mime = String(file && file.mimeType || '');
        const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
        if (mime.startsWith('image/') || ['jpg','jpeg','png','gif','webp','bmp','heic','svg'].includes(ext)) return 'image';
        if (mime.startsWith('video/') || ['mp4','mkv','avi','mov','wmv','flv','webm'].includes(ext)) return 'video';
        if (mime.startsWith('audio/') || ['mp3','wav','flac','aac','m4a','ogg'].includes(ext)) return 'audio';
        if (mime.includes('pdf') || mime.includes('word') || mime.includes('excel') || mime.includes('presentation') || ['pdf','doc','docx','xls','xlsx','ppt','pptx','txt','md','csv'].includes(ext)) return 'document';
        if (['zip','rar','7z','tar','gz','bz2'].includes(ext)) return 'archive';
        return 'other';
    }

    function indexSelectionKey(selection) {
        return selection ? 'user:' + config.userKey(selection) : 'all';
    }

    function initStorageIndex(filePath) {
        if (filePath) storageIndexFile = filePath;
        storageIndexStore.clear();
        storageIndexLoaded = true;
        try {
            if (FS.existsSync(storageIndexFile)) {
                const parsed = JSON.parse(FS.readFileSync(storageIndexFile, 'utf8'));
                const indexes = parsed && parsed.indexes && typeof parsed.indexes === 'object' ? parsed.indexes : {};
                for (const key of Object.keys(indexes)) {
                    const item = indexes[key];
                    if (item && typeof item === 'object' && Array.isArray(item.tree)) {
                        storageIndexStore.set(key, item);
                    }
                }
            }
        } catch (e) {
            log('Load storage index failed: ' + e.message);
        }
        return storageIndexStore.size;
    }

    function ensureStorageIndexLoaded() {
        if (!storageIndexLoaded) initStorageIndex();
    }

    function saveStorageIndex() {
        try {
            const dir = PATH.dirname(storageIndexFile);
            if (!FS.existsSync(dir)) FS.mkdirSync(dir, { recursive: true });
            const indexes = {};
            for (const entry of storageIndexStore.entries()) indexes[entry[0]] = entry[1];
            const payload = { version: 1, savedAt: new Date().toISOString(), indexes };
            const tmp = storageIndexFile + '.tmp';
            FS.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
            FS.renameSync(tmp, storageIndexFile);
        } catch (e) {
            log('Save storage index failed: ' + e.message);
        }
    }

    function sortIndexChildren(node) {
        if (!node || !Array.isArray(node.children)) return;
        node.children.sort((a, b) => {
            if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
            return String(a.name || '').localeCompare(String(b.name || ''));
        });
        for (const child of node.children) {
            if (child.type === 'folder') sortIndexChildren(child);
        }
    }

    function summarizeStoredTree(accounts) {
        const categories = {};
        const largest = [];
        let fileCount = 0;
        let folderCount = 0;
        let totalBytes = 0;
        const walk = (node, username, pathPrefix) => {
            const children = node && Array.isArray(node.children) ? node.children : [];
            for (const child of children) {
                if (child.type === 'folder') {
                    folderCount += 1;
                    walk(child, username, pathPrefix + (child.name || '') + '/');
                } else {
                    fileCount += 1;
                    const size = Math.max(0, Number(child.size) || 0);
                    totalBytes += size;
                    const key = storageCategory({ fileName: child.name, mimeType: child.mimeType });
                    if (!categories[key]) categories[key] = { key, count: 0, bytes: 0 };
                    categories[key].count += 1;
                    categories[key].bytes += size;
                    largest.push({ id: child.id, fileName: child.name || '', size, mimeType: child.mimeType || '', editedTime: child.editedTime || '', username, path: pathPrefix + (child.name || '') });
                }
            }
        };
        const summaries = [];
        for (const account of accounts) {
            const beforeFiles = fileCount;
            const beforeFolders = folderCount;
            const beforeBytes = totalBytes;
            walk(account.root || {}, account.username, '/');
            summaries.push({
                username: account.username,
                fileCount: fileCount - beforeFiles,
                folderCount: folderCount - beforeFolders,
                totalBytes: totalBytes - beforeBytes
            });
        }
        largest.sort((a, b) => b.size - a.size);
        if (largest.length > 20) largest.length = 20;
        return {
            fileCount,
            folderCount,
            totalBytes,
            categories: Object.values(categories).sort((a, b) => b.bytes - a.bytes),
            largest,
            accounts: summaries
        };
    }

    function rebuildStoredIndex(base, accounts) {
        const summary = summarizeStoredTree(accounts);
        return Object.assign({}, base, {
            usernames: accounts.map(a => a.username),
            fileCount: summary.fileCount,
            folderCount: summary.folderCount,
            totalBytes: summary.totalBytes,
            categories: summary.categories,
            largest: summary.largest,
            accounts: summary.accounts,
            tree: accounts
        });
    }

    function cloneIndexRoot(root) {
        try {
            return JSON.parse(JSON.stringify(root || {}));
        } catch (e) {
            return { id: 'root', name: 'root', type: 'folder', mimeType: FOLDER_MIME, size: 0, children: [] };
        }
    }

    function findStoredAccountIndex(username) {
        ensureStorageIndexLoaded();
        const key = config.userKey(username);
        const direct = storageIndexStore.get(indexSelectionKey(username));
        if (direct && Array.isArray(direct.tree)) {
            const acct = direct.tree.find(a => a && config.userKey(a.username) === key);
            if (acct && acct.root) return acct;
        }
        for (const data of storageIndexStore.values()) {
            if (!data || !Array.isArray(data.tree)) continue;
            const acct = data.tree.find(a => a && config.userKey(a.username) === key);
            if (acct && acct.root) return acct;
        }
        return null;
    }

    function storeStorageIndexData(selection, accounts, data, errors) {
        const stored = Object.assign({}, data, { tree: accounts });
        storageIndexStore.set(indexSelectionKey(selection), stored);
        // 全量/增量索引同时写入每个账号的独立视图，自动更新后单账号分析也能立即读到新数据
        if (!selection) {
            for (const account of accounts) {
                const summary = summarizeStoredTree([account]);
                const accountData = Object.assign({}, data, {
                    selection: account.username,
                    usernames: [account.username],
                    fileCount: summary.fileCount,
                    folderCount: summary.folderCount,
                    totalBytes: summary.totalBytes,
                    categories: summary.categories,
                    largest: summary.largest,
                    accounts: summary.accounts,
                    errors: (errors || []).filter(e => config.userKey(e.username) === config.userKey(account.username))
                });
                storageIndexStore.set(indexSelectionKey(account.username), Object.assign({}, accountData, { tree: [account] }));
            }
        }
        saveStorageIndex();
    }

    async function scanAccountFull(username, o, errors) {
        const root = { id: 'root', name: 'root', type: 'folder', mimeType: FOLDER_MIME, size: 0, children: [] };
        const seen = new Set(['root']);
        const queue = [{ node: root, id: 'root', path: '/' }];
        let nextIndex = 0;
        let processedFolders = 0;
        let lastReport = 0;
        let accountFiles = 0, accountFolders = 0, accountBytes = 0;
        let failed = false;

        const report = (currentPath) => {
            if (!o.onProgress) return;
            const now = Date.now();
            if (now - lastReport < 150 && processedFolders > 0) return;
            lastReport = now;
            try {
                o.onProgress({
                    username,
                    files: accountFiles,
                    folders: accountFolders,
                    bytes: accountBytes,
                    currentPath: currentPath || '/',
                    foldersProcessed: processedFolders,
                    foldersDiscovered: queue.length
                });
            } catch (e) { /* ignore */ }
        };
        report('/');

        await new Promise((resolve, reject) => {
            let active = 0;
            const pump = () => {
                if (failed) return;
                while (active < INDEX_CONCURRENCY && nextIndex < queue.length) {
                    const item = queue[nextIndex];
                    nextIndex += 1;
                    active += 1;
                    (async () => {
                        try {
                            let children;
                            try {
                                children = await listFolderRaw(username, item.id);
                            } catch (e) {
                                if (item.id === 'root') throw e;
                                errors.push({ username, path: item.path, error: sanitizeTokenError(e.message) });
                                processedFolders += 1;
                                report(item.path);
                                return;
                            }
                            for (const f of children) {
                                if (!f || !f.id || f.recycled) continue;
                                const isFolder = f.mimeType === FOLDER_MIME;
                                const size = Math.max(0, Number(f.size) || 0);
                                const node = {
                                    id: f.id,
                                    name: f.fileName || f.id,
                                    type: isFolder ? 'folder' : 'file',
                                    mimeType: f.mimeType || '',
                                    size,
                                    editedTime: f.editedTime || '',
                                    favorite: !!f.favorite,
                                    children: isFolder ? [] : undefined
                                };
                                item.node.children.push(node);
                                if (isFolder) {
                                    accountFolders += 1;
                                    if (!seen.has(f.id)) {
                                        seen.add(f.id);
                                        queue.push({ node, id: f.id, path: item.path + node.name + '/' });
                                    }
                                } else {
                                    accountFiles += 1;
                                    accountBytes += size;
                                }
                            }
                            processedFolders += 1;
                            report(item.path);
                        } catch (e) {
                            failed = true;
                            reject(e);
                        } finally {
                            active -= 1;
                            if (!failed) {
                                pump();
                                if (active === 0 && nextIndex >= queue.length) resolve();
                            }
                        }
                    })();
                }
                if (!failed && active === 0 && nextIndex >= queue.length) resolve();
            };
            pump();
        });

        sortIndexChildren(root);
        return { username, root, fileCount: accountFiles, folderCount: accountFolders, totalBytes: accountBytes };
    }

    async function scanAccountIncremental(username, oldAccount, o, errors) {
        const root = cloneIndexRoot(oldAccount.root);
        root.id = root.id || 'root';
        root.name = root.name || 'root';
        root.type = 'folder';
        root.mimeType = FOLDER_MIME;
        if (!Array.isArray(root.children)) root.children = [];
        const queue = [{ node: root, id: root.id, path: '/', isRoot: true }];
        let nextIndex = 0;
        let processedFolders = 0;
        let refreshedFolders = 0;
        let reusedFolders = 0;
        let lastReport = 0;
        let failed = false;
        const progressCounts = {
            files: Math.max(0, Number(oldAccount.fileCount) || 0),
            folders: Math.max(0, Number(oldAccount.folderCount) || 0),
            bytes: Math.max(0, Number(oldAccount.totalBytes) || 0)
        };

        const report = (currentPath) => {
            if (!o.onProgress) return;
            const now = Date.now();
            if (now - lastReport < 150 && processedFolders > 0) return;
            lastReport = now;
            try {
                o.onProgress({
                    username,
                    files: progressCounts.files,
                    folders: progressCounts.folders,
                    bytes: progressCounts.bytes,
                    currentPath: currentPath || '/',
                    foldersProcessed: processedFolders,
                    foldersDiscovered: processedFolders + Math.max(0, queue.length - nextIndex)
                });
            } catch (e) { /* ignore */ }
        };
        report('/');

        const processFolder = async (item) => {
            let children;
            try {
                children = await listFolderRaw(username, item.id);
            } catch (e) {
                if (item.isRoot) throw e;
                errors.push({ username, path: item.path, error: sanitizeTokenError(e.message) });
                processedFolders += 1;
                report(item.path);
                return;
            }
            refreshedFolders += 1;
            const oldMap = new Map();
            for (const c of (item.node.children || [])) {
                if (c && c.id) oldMap.set(String(c.id), c);
            }
            const nextChildren = [];
            for (const f of children) {
                if (!f || !f.id || f.recycled) continue;
                const isFolder = f.mimeType === FOLDER_MIME;
                const oldChild = oldMap.get(String(f.id));
                if (isFolder) {
                    const unchanged = oldChild && oldChild.type === 'folder' && Array.isArray(oldChild.children)
                        && !o.force
                        && String(oldChild.editedTime || '') === String(f.editedTime || '');
                    if (unchanged) {
                        oldChild.name = f.fileName || f.id;
                        oldChild.editedTime = f.editedTime || '';
                        oldChild.favorite = !!f.favorite;
                        oldChild.mimeType = f.mimeType || FOLDER_MIME;
                        nextChildren.push(oldChild);
                        reusedFolders += 1;
                    } else {
                        const node = {
                            id: f.id,
                            name: f.fileName || f.id,
                            type: 'folder',
                            mimeType: f.mimeType || FOLDER_MIME,
                            size: 0,
                            editedTime: f.editedTime || '',
                            favorite: !!f.favorite,
                            children: oldChild && Array.isArray(oldChild.children) ? oldChild.children : []
                        };
                        nextChildren.push(node);
                        queue.push({ node, id: f.id, path: item.path + node.name + '/' });
                    }
                } else {
                    nextChildren.push({
                        id: f.id,
                        name: f.fileName || f.id,
                        type: 'file',
                        mimeType: f.mimeType || '',
                        size: Math.max(0, Number(f.size) || 0),
                        editedTime: f.editedTime || '',
                        favorite: !!f.favorite
                    });
                }
            }
            item.node.children = nextChildren;
            processedFolders += 1;
            report(item.path);
        };

        await new Promise((resolve, reject) => {
            let active = 0;
            const pump = () => {
                if (failed) return;
                while (active < INDEX_CONCURRENCY && nextIndex < queue.length) {
                    const item = queue[nextIndex];
                    nextIndex += 1;
                    active += 1;
                    processFolder(item).then(() => {
                        active -= 1;
                        if (!failed) {
                            pump();
                            if (active === 0 && nextIndex >= queue.length) resolve();
                        }
                    }, (e) => {
                        failed = true;
                        reject(e);
                    });
                }
                if (!failed && active === 0 && nextIndex >= queue.length) resolve();
            };
            pump();
        });

        sortIndexChildren(root);
        const summary = summarizeStoredTree([{ username, root }]);
        return {
            account: {
                username,
                root,
                fileCount: summary.fileCount,
                folderCount: summary.folderCount,
                totalBytes: summary.totalBytes
            },
            refreshedFolders,
            reusedFolders
        };
    }

    async function buildStorageIndex(usernames, opts) {
        ensureStorageIndexLoaded();
        const o = opts || {};
        const list = Array.isArray(usernames) ? usernames.filter(Boolean) : [];
        if (!list.length) throw new Error('至少需要一个账号');
        const accounts = [];
        const errors = [];
        for (const rawName of list) {
            const user = config.findConfigUser(rawName);
            const username = user ? user.username : rawName;
            const account = await scanAccountFull(username, o, errors);
            accounts.push(account);
            if (o.onAccountDone) {
                try { o.onAccountDone({ username, files: account.fileCount, folders: account.folderCount, bytes: account.totalBytes }); } catch (e) { /* ignore */ }
            }
        }
        const selection = o.selection !== undefined ? String(o.selection || '') : (accounts.length === 1 ? accounts[0].username : '');
        const summary = summarizeStoredTree(accounts);
        const data = {
            selection,
            usernames: accounts.map(a => a.username),
            builtAt: new Date().toISOString(),
            fileCount: summary.fileCount,
            folderCount: summary.folderCount,
            totalBytes: summary.totalBytes,
            categories: summary.categories,
            largest: summary.largest.slice(0, 20),
            accounts: summary.accounts,
            errors,
            incremental: false
        };
        storeStorageIndexData(selection, accounts, data, errors);
        return data;
    }

    async function updateStorageIndexIncremental(usernames, opts) {
        ensureStorageIndexLoaded();
        const o = opts || {};
        const list = Array.isArray(usernames) ? usernames.filter(Boolean) : [];
        if (!list.length) throw new Error('至少需要一个账号');
        const accounts = [];
        const errors = [];
        let refreshedFolders = 0;
        let reusedFolders = 0;
        let fullAccounts = 0;
        let incrementalAccounts = 0;
        for (const rawName of list) {
            const user = config.findConfigUser(rawName);
            const username = user ? user.username : rawName;
            const old = o.force ? null : findStoredAccountIndex(username);
            let account;
            if (!old) {
                account = await scanAccountFull(username, o, errors);
                fullAccounts += 1;
            } else {
                const res = await scanAccountIncremental(username, old, o, errors);
                account = res.account;
                refreshedFolders += res.refreshedFolders;
                reusedFolders += res.reusedFolders;
                incrementalAccounts += 1;
            }
            accounts.push(account);
            if (o.onAccountDone) {
                try { o.onAccountDone({ username, files: account.fileCount, folders: account.folderCount, bytes: account.totalBytes }); } catch (e) { /* ignore */ }
            }
        }
        const selection = o.selection !== undefined ? String(o.selection || '') : (accounts.length === 1 ? accounts[0].username : '');
        const summary = summarizeStoredTree(accounts);
        const data = {
            selection,
            usernames: accounts.map(a => a.username),
            builtAt: new Date().toISOString(),
            fileCount: summary.fileCount,
            folderCount: summary.folderCount,
            totalBytes: summary.totalBytes,
            categories: summary.categories,
            largest: summary.largest.slice(0, 20),
            accounts: summary.accounts,
            errors,
            incremental: true,
            incrementalStats: { refreshedFolders, reusedFolders, fullAccounts, incrementalAccounts }
        };
        storeStorageIndexData(selection, accounts, data, errors);
        return data;
    }

    function getStorageIndex(selection) {
        ensureStorageIndexLoaded();
        return storageIndexStore.get(indexSelectionKey(selection)) || null;
    }

    function pruneStorageIndexAccount(username) {
        ensureStorageIndexLoaded();
        const key = config.userKey(username);
        let changed = false;
        for (const entry of Array.from(storageIndexStore.entries())) {
            const mapKey = entry[0];
            const data = entry[1];
            if (!data || !Array.isArray(data.tree)) continue;
            const remaining = data.tree.filter(a => config.userKey(a.username) !== key);
            if (remaining.length === data.tree.length) continue;
            changed = true;
            if (!remaining.length) storageIndexStore.delete(mapKey);
            else storageIndexStore.set(mapKey, rebuildStoredIndex(data, remaining));
        }
        if (changed) saveStorageIndex();
        return changed;
    }

    function pruneStorageIndexForMissingAccounts() {
        ensureStorageIndexLoaded();
        const valid = new Set(config.getUsers().map(u => config.userKey(u.username)));
        let changed = false;
        for (const entry of Array.from(storageIndexStore.entries())) {
            const mapKey = entry[0];
            const data = entry[1];
            if (!data || !Array.isArray(data.tree)) continue;
            const remaining = data.tree.filter(a => valid.has(config.userKey(a.username)));
            if (remaining.length === data.tree.length) continue;
            changed = true;
            if (!remaining.length) storageIndexStore.delete(mapKey);
            else storageIndexStore.set(mapKey, rebuildStoredIndex(data, remaining));
        }
        if (changed) saveStorageIndex();
        return changed;
    }

    function normalizeIndexPath(value) {
        let p = String(value || '/').replace(/\\/g, '/');
        if (!p.startsWith('/')) p = '/' + p;
        p = p.replace(/\/+/g, '/');
        if (p.length > 1 && !p.endsWith('/')) p += '/';
        return p;
    }

    function indexSegments(value) {
        return normalizeIndexPath(value).split('/').filter(Boolean).map(seg => {
            try { return decodeURIComponent(seg); } catch (e) { return seg; }
        });
    }

    function indexEntry(node, pathPrefix) {
        const isFolder = node.type === 'folder';
        const childPath = pathPrefix + node.name + (isFolder ? '/' : '');
        return {
            id: node.id,
            name: node.name,
            type: node.type,
            path: childPath,
            size: node.size || 0,
            mimeType: node.mimeType || '',
            editedTime: node.editedTime || '',
            favorite: !!node.favorite,
            childCount: isFolder && Array.isArray(node.children) ? node.children.length : 0
        };
    }

    function indexEntriesForFolder(node, pathPrefix) {
        const children = Array.isArray(node.children) ? node.children.slice() : [];
        children.sort((a, b) => {
            if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
            return String(a.name || '').localeCompare(String(b.name || ''));
        });
        return children.map(child => indexEntry(child, pathPrefix));
    }

    function getStorageIndexTree(selection, requestedPath) {
        const data = getStorageIndex(selection);
        if (!data || !Array.isArray(data.tree) || !data.tree.length) throw new Error('请先构建文件索引');
        const accounts = data.tree;
        const pathValue = normalizeIndexPath(requestedPath);
        const segs = indexSegments(pathValue);
        const multi = accounts.length > 1;
        if (multi) {
            if (segs.length === 0) {
                return {
                    path: '/',
                    selection: '',
                    multiAccount: true,
                    entries: accounts.map(a => ({
                        id: 'account:' + a.username,
                        name: a.username,
                        type: 'folder',
                        path: '/' + a.username + '/',
                        size: a.totalBytes || 0,
                        mimeType: FOLDER_MIME,
                        editedTime: '',
                        childCount: a.root && Array.isArray(a.root.children) ? a.root.children.length : 0
                    }))
                };
            }
            const acct = accounts.find(a => a.username === segs[0]);
            if (!acct) throw new Error('账号目录不存在: ' + segs[0]);
            const accountRoot = '/' + acct.username + '/';
            if (segs.length === 1) {
                return { path: accountRoot, selection: acct.username, multiAccount: true, entries: indexEntriesForFolder(acct.root, accountRoot) };
            }
            let node = acct.root;
            let currentPath = accountRoot;
            for (const seg of segs.slice(1)) {
                const child = (node.children || []).find(c => c.type === 'folder' && c.name === seg);
                if (!child) throw new Error('文件夹不存在: ' + seg);
                node = child;
                currentPath += seg + '/';
            }
            return { path: currentPath, selection: acct.username, multiAccount: true, entries: indexEntriesForFolder(node, currentPath) };
        }
        const acct = accounts[0];
        let node = acct.root;
        let currentPath = '/';
        for (const seg of segs) {
            const child = (node.children || []).find(c => c.type === 'folder' && c.name === seg);
            if (!child) throw new Error('文件夹不存在: ' + seg);
            node = child;
            currentPath += seg + '/';
        }
        return { path: currentPath, selection: acct.username, multiAccount: false, entries: indexEntriesForFolder(node, currentPath) };
    }

    function buildPathMapFromRoot(root) {
        const map = new Map();
        const walk = (node, prefix) => {
            const children = node && Array.isArray(node.children) ? node.children : [];
            for (const child of children) {
                if (!child || !child.id) continue;
                if (child.type === 'folder') {
                    const folderPath = prefix + (child.name || '') + '/';
                    map.set(child.id, folderPath);
                    walk(child, folderPath);
                } else {
                    map.set(child.id, prefix + (child.name || ''));
                }
            }
        };
        walk(root || {}, '/');
        return map;
    }

    function getAccountIndexPathMap(username) {
        ensureStorageIndexLoaded();
        const key = config.userKey(username);
        const direct = storageIndexStore.get(indexSelectionKey(username));
        const candidates = [];
        if (direct) candidates.push(direct);
        for (const data of storageIndexStore.values()) {
            if (data && data !== direct) candidates.push(data);
        }
        for (const data of candidates) {
            if (!data || !Array.isArray(data.tree)) continue;
            const acct = data.tree.find(a => config.userKey(a.username) === key);
            if (acct) return buildPathMapFromRoot(acct.root);
        }
        return null;
    }

    function setIndexFavorite(username, fileId, favorite) {
        ensureStorageIndexLoaded();
        const key = config.userKey(username);
        let changed = false;
        const walk = (node) => {
            const children = node && Array.isArray(node.children) ? node.children : [];
            for (const child of children) {
                if (String(child.id) === String(fileId)) {
                    child.favorite = !!favorite;
                    changed = true;
                }
                if (child.children) walk(child);
            }
        };
        for (const data of storageIndexStore.values()) {
            if (!data || !Array.isArray(data.tree)) continue;
            for (const acct of data.tree) {
                if (!acct || config.userKey(acct.username) !== key) continue;
                walk(acct.root || {});
            }
        }
        if (changed) saveStorageIndex();
        return changed;
    }

    function attachIndexPaths(result, tree) {
        if (!result || !Array.isArray(result.largest)) return result;
        const maps = new Map();
        for (const acct of (Array.isArray(tree) ? tree : [])) {
            if (!acct) continue;
            maps.set(config.userKey(acct.username), buildPathMapFromRoot(acct.root));
        }
        let onlyMap = null;
        if (maps.size === 1) { for (const m of maps.values()) onlyMap = m; }
        for (const item of result.largest) {
            if (!item || item.path) continue;
            const map = maps.get(config.userKey(item.username || '')) || onlyMap;
            if (map && map.has(item.id)) item.path = map.get(item.id);
        }
        return result;
    }

    async function resolveFilePaths(username, files) {
        if (!Array.isArray(files) || !files.length) return files;
        const indexMap = getAccountIndexPathMap(username);
        const folderCache = new Map();
        const apiFolderPath = async (folderId) => {
            if (!folderId || folderId === 'root') return '/';
            if (folderCache.has(folderId)) return folderCache.get(folderId);
            const mapped = indexMap && indexMap.get(folderId);
            if (typeof mapped === 'string' && mapped.endsWith('/')) {
                folderCache.set(folderId, mapped);
                return mapped;
            }
            folderCache.set(folderId, '');
            let out = '';
            try {
                const info = await apiJSON(username, 'GET', `/drive/v1/files/${encodeURIComponent(folderId)}?fields=*`);
                const parentId = Array.isArray(info.parentFolder) ? info.parentFolder[0] : '';
                const parentPath = await apiFolderPath(parentId || 'root');
                if (parentPath) out = parentPath + (info.fileName || '') + '/';
            } catch (e) {
                out = '';
            }
            folderCache.set(folderId, out);
            return out;
        };
        for (const f of files) {
            if (!f) continue;
            const mapped = indexMap && indexMap.get(f.id);
            if (typeof mapped === 'string' && mapped) { f.path = mapped; continue; }
            const isFolder = f.mimeType === FOLDER_MIME;
            const parentId = Array.isArray(f.parentFolder) ? f.parentFolder[0] : '';
            const parentPath = await apiFolderPath(parentId || 'root');
            f.path = parentPath ? parentPath + (f.fileName || '') + (isFolder ? '/' : '') : '';
        }
        return files;
    }

    async function analyzeStorage(username, opts) {
        const o = Object.assign({}, opts || {}, { selection: username });
        const data = await buildStorageIndex([username], o);
        return {
            username: config.findConfigUser(username)?.username || username,
            scannedAt: data.builtAt,
            truncated: false,
            fileCount: data.fileCount,
            folderCount: data.folderCount,
            totalBytes: data.totalBytes,
            categories: data.categories,
            largest: data.largest,
            errors: data.errors,
            cacheTtlMs: 0
        };
    }

    function clearAnalysisCache(username) {
        ensureStorageIndexLoaded();
        if (username) storageIndexStore.delete(indexSelectionKey(username));
        else storageIndexStore.clear();
        saveStorageIndex();
    }


    return {
        FOLDER_MIME, INDEX_CONCURRENCY, INDEX_FILE, setStorageIndexDirtyHandler, notifyStorageIndexDirty, storageCategory, indexSelectionKey, initStorageIndex, ensureStorageIndexLoaded, saveStorageIndex, sortIndexChildren, summarizeStoredTree, rebuildStoredIndex, cloneIndexRoot, findStoredAccountIndex, storeStorageIndexData, scanAccountFull, scanAccountIncremental, buildStorageIndex, updateStorageIndexIncremental, getStorageIndex, pruneStorageIndexAccount, pruneStorageIndexForMissingAccounts, normalizeIndexPath, indexSegments, indexEntry, indexEntriesForFolder, getStorageIndexTree, buildPathMapFromRoot, getAccountIndexPathMap, setIndexFavorite, attachIndexPaths, resolveFilePaths, analyzeStorage, clearAnalysisCache
    };
}

module.exports = createStorageIndex;
