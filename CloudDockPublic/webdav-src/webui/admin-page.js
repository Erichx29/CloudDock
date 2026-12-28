/* This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav
 * (https://github.com/RzdPai/Huawei_Cloud_Webdav), licensed under AGPL-3.0.
 * Modifications: modularization, i18n, CSRF/CSP, config v2 migration, password
 * policy, config import/export, HarmonyOS adaptation (2026-12-23..2026-12-26).
 * See the project LICENSE and NOTICE files for full license text and attribution.
 */
const FS = require('fs');
const PATH = require('path');
const template = require('../lib/template');

const I18N_DIR = PATH.join(__dirname, 'i18n');
const cache = new Map();

function normalizeLang(lang) {
    return lang === 'en' ? 'en' : 'zh';
}

function loadI18n(lang) {
    const key = normalizeLang(lang);
    if (cache.has(key)) return cache.get(key);
    let dict = {};
    try {
        dict = JSON.parse(FS.readFileSync(PATH.join(I18N_DIR, key + '.json'), 'utf8'));
    } catch (e) {
        dict = {};
    }
    cache.set(key, dict);
    return dict;
}

function normalizeTheme(theme) {
    return theme === 'dark' || theme === 'light' ? theme : 'auto';
}

function renderLoginPage(errorMsg, opts) {
    const o = opts || {};
    const lang = normalizeLang(o.lang);
    const themeAttr = normalizeTheme(o.theme);
    const dict = loadI18n(lang);
    const data = Object.assign({}, dict, {
        lang,
        altLang: lang === 'en' ? 'zh' : 'en',
        themeAttr,
        csrf: o.csrf || '',
        pageTitle: dict.page_title_login || dict.login_title || 'Login',
        bodyClass: 'login-page',
        authorizeUrl: '',
        errorBlock: errorMsg
            ? '<p class="err" role="alert" aria-live="assertive">' + template.escapeHtml(errorMsg) + '</p>'
            : ''
    });
    data.head = template.renderFile('partials/head.html', data);
    data.footer = template.renderFile('partials/footer.html', data);
    return template.renderFile('login.html', data);
}

function renderAdminPage(authorizeUrl, opts) {
    const o = opts || {};
    const lang = normalizeLang(o.lang);
    const themeAttr = normalizeTheme(o.theme);
    const dict = loadI18n(lang);
    const data = Object.assign({}, dict, {
        lang,
        altLang: lang === 'en' ? 'zh' : 'en',
        themeAttr,
        csrf: o.csrf || '',
        pageTitle: dict.page_title_admin || dict.app_title || 'Admin',
        bodyClass: 'admin-page',
        authorizeUrl: authorizeUrl || ''
    });
    data.head = template.renderFile('partials/head.html', data);
    data.footer = template.renderFile('partials/footer.html', data);
    return template.renderFile('index.html', data);
}

function renderOAuthCallbackPage(opts) {
    const o = opts || {};
    const lang = normalizeLang(o.lang);
    const themeAttr = normalizeTheme(o.theme);
    const dict = loadI18n(lang);
    const data = Object.assign({}, dict, {
        lang,
        altLang: lang === 'en' ? 'zh' : 'en',
        themeAttr,
        csrf: '',
        pageTitle: dict.oauth_cb_title || 'OAuth callback',
        bodyClass: 'oauth-callback-page',
        authorizeUrl: ''
    });
    data.head = template.renderFile('partials/head.html', data);
    data.footer = template.renderFile('partials/footer-oauth-callback.html', data);
    return template.renderFile('oauth-callback.html', data);
}

module.exports = { renderLoginPage, renderAdminPage, renderOAuthCallbackPage, loadI18n, normalizeLang, normalizeTheme };
