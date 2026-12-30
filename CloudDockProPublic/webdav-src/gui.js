/* This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav
 * (https://github.com/RzdPai/Huawei_Cloud_Webdav), licensed under AGPL-3.0.
 * Modifications: modularization, i18n, CSRF/CSP, config v2 migration, password
 * policy, config import/export, HarmonyOS adaptation (2026-12-23..2026-12-26).
 * See the project LICENSE and NOTICE files for full license text and attribution.
 */
const PATH = require('path');
const READLINE = require('readline');
const config = require('./lib/config');
const features = require('./lib/features');
const settings = require('./lib/settings');
const audit = require('./lib/audit');
const huawei = require('./lib/huawei');
const driveFs = require('./lib/drive-fs');
const webdavServer = require('./lib/webdav-server');
const admin = require('./lib/admin');
const { LOG_FILE, log } = require('./lib/logger');

const CONFIG_FILE = config.CONFIG_FILE;
const ADMIN_PASSWORD = admin.ADMIN_PASSWORD;
const ADMIN_PORT = admin.ADMIN_PORT;

// 启动时加载配置：v1 自动迁移到 v2（先快照、原子写、回读校验）
config.initConfig(CONFIG_FILE);
log('storage mode: ' + (process.env.CLOUDDOCK_STORAGE_MODE === 'huks' ? 'huks' : 'standard') +
    (process.env.CLOUDDOCK_PUBLIC_EDITION === '1' ? ' (public edition)' : ''));
features.initFeatures();
settings.initSettings();
audit.initAudit();
huawei.initStorageIndex();
huawei.pruneStorageIndexForMissingAccounts();

async function main() {
    await webdavServer.startServer();
    await admin.startAdminServer();
    console.log(`All services running. WebDAV port: ${webdavServer.getWebdavPort()}, Admin port: ${ADMIN_PORT}`);
    log('Services started: WebDAV port ' + webdavServer.getWebdavPort() + ', Admin port ' + ADMIN_PORT);
}

if (require.main === module) {
    if (!process.stdin.isTTY || process.env.DAEMON === '1') {
        main().catch(e => { log('Start failed: ' + e.message); process.exit(1); });
    } else {
        const rl = READLINE.createInterface({ input: process.stdin, output: process.stdout });
        const ask = q => new Promise(r => rl.question(q, r));
        (async function() {
            await main();
            while (true) {
                const input = (await ask('webdav> ')).trim();
                if (!input) continue;
                const [cmd, sub] = input.split(/\s+/);
                try {
                    if (cmd === 'stop') await webdavServer.stopServer();
                    else if (cmd === 'start') await webdavServer.startServer();
                    else if (cmd === 'status') {
                        console.log(`Running: ${webdavServer.getIsRunning()}`);
                        await huawei.updateAllHuaweiInfo();
                        config.getUsers().forEach(u => {
                            console.log(`\n- ${u.username}`);
                            if (u.huawei?.user) console.log(`  ${u.huawei.user.displayName} (${(u.huawei.storageQuota.usedSpace / 1e9).toFixed(2)}GB / ${(u.huawei.storageQuota.userCapacity / 1e9).toFixed(2)}GB)`);
                        });
                    } else if (cmd === 'user' && sub === 'del') {
                        let username = (await ask('WebDAV Username: ')).trim();
                        const before = config.getUsers().length;
                        config.setUsers(config.getUsers().filter(u => config.normalizeUsername(u.username) !== config.normalizeUsername(username)));
                        if (config.getUsers().length === before) console.log('Not found');
                        else {
                            driveFs.clearPathCache(username);
                            config.saveConfig();
                            huawei.pruneStorageIndexAccount(username);
                            console.log('Deleted.');
                            if (webdavServer.getIsRunning()) { await webdavServer.stopServer(); await webdavServer.startServer(); }
                        }
                    } else if (cmd === 'user' && sub === 'list') config.getUsers().forEach(u => console.log(u.username));
                    else if (cmd === 'exit') process.exit(0);
                    else console.log('Commands: start, stop, status, user del, user list, exit');
                } catch (e) { console.log('Error:', e.message); }
            }
        })().catch(console.log);
    }

    process.on('uncaughtException', e => log('Uncaught: ' + e.message));
    process.on('unhandledRejection', e => log('Unhandled: ' + e));
}

module.exports = {
    CLIENT_ID: huawei.CLIENT_ID,
    CLIENT_SECRET: huawei.CLIENT_SECRET,
    REDIRECT_URI: huawei.REDIRECT_URI,
    ADMIN_PASSWORD,
    CONFIG_FILE,
    LOG_FILE,
    loadConfigFromFile: config.loadConfigFromFile,
    writeConfigAtomic: config.writeConfigAtomic,
    saveConfig: config.saveConfig,
    normalizeUsername: config.normalizeUsername,
    userKey: config.userKey,
    findConfigUser: config.findConfigUser,
    usernameFromUserObject: huawei.usernameFromUserObject,
    parseBasicAuthHeader: huawei.parseBasicAuthHeader,
    verifyBasicAuthPassword: huawei.verifyBasicAuthPassword,
    normalizeUserConfigList: config.normalizeUserConfigList,
    buildTokenRefreshPayload: huawei.buildTokenRefreshPayload,
    safeJsonParse: config.safeJsonParse,
    normalizePath: driveFs.normalizePath,
    fullyDecodePath: driveFs.fullyDecodePath,
    stripUrlPrefix: driveFs.stripUrlPrefix,
    getMimeType: driveFs.getMimeType,
    escapeHtml: admin.escapeHtml,
    renderLoginPage: admin.renderLoginPage,
    requireLogin: admin.requireLogin,
    adminApp: admin.adminApp,
    ConfigStore: config.ConfigStore,
    getConfigStore: config.getConfigStore,
    getUsers: config.getUsers,
    setUsers: config.setUsers,
    startServer: webdavServer.startServer,
    stopServer: webdavServer.stopServer,
    getIsRunning: webdavServer.getIsRunning
};
