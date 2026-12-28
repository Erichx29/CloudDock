/* This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav
 * (https://github.com/RzdPai/Huawei_Cloud_Webdav), licensed under AGPL-3.0.
 * Modifications: modularization, i18n, CSRF/CSP, config v2 migration, password
 * policy, config import/export, HarmonyOS adaptation (2026-12-23..2026-12-26).
 * See the project LICENSE and NOTICE files for full license text and attribution.
 */
const FS = require('fs');
const PATH = require('path');

const VIEWS_DIR = PATH.join(__dirname, '..', 'views');

function escapeHtml(v) {
    return String(v ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
}

/**
 * 极简模板渲染：{{key}} 默认 HTML 转义，{{{key}}} 显式不转义。
 * 单次正则替换，避免插入内容被二次解析；不引入第三方模板依赖。
 */
function render(template, data) {
    const ctx = data || {};
    return String(template ?? '').replace(/\{\{\{([A-Za-z0-9_]+)\}\}\}|\{\{([A-Za-z0-9_]+)\}\}/g, (m, rawKey, key) => {
        if (rawKey !== undefined) {
            const raw = ctx[rawKey];
            return raw === undefined || raw === null ? '' : String(raw);
        }
        return escapeHtml(ctx[key]);
    });
}

function renderFile(name, data) {
    const full = PATH.join(VIEWS_DIR, name);
    return render(FS.readFileSync(full, 'utf8'), data);
}

module.exports = { escapeHtml, render, renderFile, VIEWS_DIR };
