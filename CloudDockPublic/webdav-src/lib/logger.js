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

module.exports = { LOG_FILE, DEBUG, log, debug };
