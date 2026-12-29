/* This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav
 * (https://github.com/RzdPai/Huawei_Cloud_Webdav), licensed under AGPL-3.0.
 * Modifications: modularization, i18n, CSRF/CSP, config v2 migration, password
 * policy, config import/export, HarmonyOS adaptation (2026-12-23..2026-12-26).
 * See the project LICENSE and NOTICE files for full license text and attribution.
 */
(function () {
  'use strict';
  var api = window.WebdavApi;
  var lang = document.documentElement.getAttribute('lang') || 'zh';
  var dict = {};
  var state = { running: false, users: [], summary: {}, config: {}, version: '' };
  var modalResolve = null;
  var lastFocus = null;
  var toastTimer = null;

  function byId(id) { return document.getElementById(id); }
  function setText(id, text) {
    var el = byId(id);
    if (el) { el.textContent = text; }
  }
  function t(key, params) {
    var out = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key;
    if (params) {
      Object.keys(params).forEach(function (k) {
        out = out.split('{' + k + '}').join(String(params[k]));
      });
    }
    return out;
  }
  function formatBytes(n) {
    var v = Number(n) || 0;
    if (v <= 0) { return '0 B'; }
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var idx = 0;
    while (v >= 1024 && idx < units.length - 1) { v /= 1024; idx += 1; }
    return (idx === 0 ? v.toFixed(0) : v.toFixed(2)) + ' ' + units[idx];
  }
  function showToast(msg, isError) {
    var el = byId('toast');
    if (!el) { return; }
    el.textContent = msg;
    el.className = 'toast' + (isError ? ' error' : '');
    el.classList.remove('hidden');
    if (toastTimer) { clearTimeout(toastTimer); }
    toastTimer = setTimeout(function () {
      el.classList.add('hidden');
    }, 4000);
  }
  function showInline(el, msg, kind) {
    if (!el) { return; }
    el.textContent = msg || '';
    el.className = 'inline-msg' + (kind ? ' ' + kind : '');
  }
  async function copyText(text, okMsg) {
    if (!text) { return; }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        var ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      showToast(okMsg || t('toast_copied'));
    } catch (e) {
      showToast(t('config_copy_failed'), true);
    }
  }

  function setPasswordVisibility(input, toggle, show) {
    if (!input) { return; }
    input.type = show ? 'text' : 'password';
    if (!toggle) { return; }
    toggle.classList.toggle('is-visible', show);
    var label = show ? toggle.getAttribute('data-label-hide') : toggle.getAttribute('data-label-show');
    if (label) { toggle.setAttribute('aria-label', label); }
    toggle.setAttribute('aria-pressed', show ? 'true' : 'false');
  }

  function switchLanguage(nextLang) {
    var v = nextLang === 'en' ? 'en' : 'zh';
    var host = window.webdavHost;
    if (host && typeof host.setLanguage === 'function') {
      try {
        host.setLanguage(v);
        return;
      } catch (e) {
        // Fallback to URL navigation when the native bridge is unavailable
      }
    }
    var url = new URL(window.location.href);
    url.searchParams.set('lang', v);
    window.location.href = url.toString();
  }

  function bindLanguageSwitch(id) {
    var btn = byId(id);
    if (!btn) { return; }
    btn.addEventListener('click', function () {
      switchLanguage(btn.getAttribute('data-next-lang') || 'en');
    });
  }

  function setupLogin() {
    var toggle = byId('togglePassword');
    var input = byId('password');
    if (toggle && input) {
      toggle.addEventListener('click', function () {
        setPasswordVisibility(input, toggle, input.type === 'password');
      });
    }
    bindLanguageSwitch('loginLangSwitch');
  }

  function openModal(title, desc, confirmText) {
    var modal = byId('modal');
    if (!modal) { return Promise.resolve(false); }
    setText('modalTitle', title);
    setText('modalDesc', desc);
    setText('modalConfirm', confirmText || t('common_confirm'));
    lastFocus = document.activeElement;
    modal.classList.remove('hidden');
    var confirmBtn = byId('modalConfirm');
    if (confirmBtn) { confirmBtn.focus(); }
    return new Promise(function (resolve) { modalResolve = resolve; });
  }
  function closeModal(result) {
    var modal = byId('modal');
    if (modal) { modal.classList.add('hidden'); }
    var resolve = modalResolve;
    modalResolve = null;
    if (lastFocus && typeof lastFocus.focus === 'function') { lastFocus.focus(); }
    if (resolve) { resolve(!!result); }
  }
  function setupModal() {
    var modal = byId('modal');
    if (!modal) { return; }
    byId('modalConfirm').addEventListener('click', function () { closeModal(true); });
    byId('modalCancel').addEventListener('click', function () { closeModal(false); });
    byId('modalClose').addEventListener('click', function () { closeModal(false); });
    modal.addEventListener('click', function (ev) { if (ev.target === modal) { closeModal(false); } });
    modal.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { ev.preventDefault(); closeModal(false); return; }
      if (ev.key !== 'Tab') { return; }
      var focusables = Array.prototype.slice.call(modal.querySelectorAll('button, [href], input, textarea, [tabindex]:not([tabindex="-1"])'))
        .filter(function (el) { return !el.disabled && el.offsetParent !== null; });
      if (focusables.length === 0) { return; }
      var first = focusables[0];
      var last = focusables[focusables.length - 1];
      if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
    });
  }

  function setServicePill(running) {
    var pill = byId('servicePill');
    if (!pill) { return; }
    pill.textContent = running ? t('service_running') : t('service_stopped');
    pill.className = 'pill ' + (running ? 'pill-running' : 'pill-stopped');
    pill.setAttribute('aria-label', t('aria_service_status') + ': ' + pill.textContent);
  }
  function renderService() {
    var running = !!state.running;
    setServicePill(running);
    var startBtn = byId('startBtn');
    var stopBtn = byId('stopBtn');
    if (startBtn) { startBtn.disabled = running; }
    if (stopBtn) { stopBtn.disabled = !running; }
    var lan = state.summary && state.summary.lanUrl ? state.summary.lanUrl : '';
    setText('lanAddress', lan || '--');
    var copyLan = byId('copyLanBtn');
    if (copyLan) {
      copyLan.disabled = !lan;
      if (lan) { copyLan.setAttribute('data-copy', lan); } else { copyLan.removeAttribute('data-copy'); }
    }
  }
  function renderStorage() {
    var s = state.summary || {};
    var used = Number(s.usedBytes) || 0;
    var total = Number(s.totalBytes) || 0;
    var percent = total > 0 ? Math.min(100, Math.max(0, Math.round(used * 100 / total))) : 0;
    setText('storageAccounts', String(s.userCount || 0));
    setText('storageUsed', formatBytes(used));
    setText('storageTotal', formatBytes(total));
    setText('storagePercent', percent + '%');
    var ring = byId('storageRingValue');
    if (ring) {
      var circumference = 263.89;
      ring.style.strokeDasharray = String(circumference);
      ring.style.strokeDashoffset = String(circumference * (1 - percent / 100));
    }
    var ringWrap = byId('storageRingWrap');
    if (ringWrap) {
      ringWrap.setAttribute('aria-valuenow', String(percent));
    }
    var now = new Date();
    setText('lastRefresh', now.toLocaleTimeString(lang === 'en' ? 'en-US' : 'zh-CN', { hour12: false }));
    var badge = byId('readOnlyBadge');
    if (badge) {
      if (state.config && state.config.readOnly) { badge.classList.remove('hidden'); }
      else { badge.classList.add('hidden'); }
    }
  }
  function badge(text, kind) {
    var b = document.createElement('span');
    b.className = 'badge' + (kind ? ' ' + kind : '');
    b.textContent = text;
    return b;
  }
  function renderAccounts() {
    var list = byId('accountList');
    var empty = byId('accountEmpty');
    if (!list) { return; }
    list.textContent = '';
    var users = state.users || [];
    if (empty) { empty.classList.toggle('hidden', users.length > 0); }
    users.forEach(function (u) {
      var huawei = u.huawei || {};
      var display = (huawei.user && (huawei.user.displayName || huawei.user.account)) || u.username;
      var quota = huawei.storageQuota || {};
      var used = Number(quota.usedSpace) || 0;
      var total = Number(quota.userCapacity) || 0;
      var percent = total > 0 ? Math.min(100, Math.max(0, Math.round(used * 100 / total))) : 0;
      var card = document.createElement('article');
      card.className = 'account-card';

      var avatar = document.createElement('div');
      avatar.className = 'avatar';
      avatar.setAttribute('aria-hidden', 'true');
      avatar.textContent = String(display).slice(0, 1).toUpperCase();

      var main = document.createElement('div');
      main.className = 'account-main';
      var title = document.createElement('div');
      title.className = 'account-title';
      var name = document.createElement('strong');
      name.textContent = display;
      title.appendChild(name);
      var userBadge = badge(u.username, '');
      title.appendChild(userBadge);
      title.appendChild(badge(u.hasToken ? t('account_token_ok') : t('account_token_missing'), u.hasToken ? 'badge-ok' : 'badge-missing'));
      main.appendChild(title);

      var usage = document.createElement('div');
      usage.className = 'usage-row';
      var progress = document.createElement('progress');
      progress.setAttribute('max', '100');
      progress.setAttribute('value', String(percent));
      progress.setAttribute('aria-label', display + ' ' + formatBytes(used) + ' / ' + formatBytes(total));
      usage.appendChild(progress);
      var usageText = document.createElement('span');
      usageText.className = 'muted small';
      usageText.textContent = total > 0 ? formatBytes(used) + ' / ' + formatBytes(total) : '--';
      usage.appendChild(usageText);
      main.appendChild(usage);

      var actions = document.createElement('div');
      actions.className = 'account-actions';
      actions.setAttribute('aria-label', t('aria_account_actions'));
      var refreshBtn = document.createElement('button');
      refreshBtn.type = 'button';
      refreshBtn.className = 'btn btn-ghost btn-small';
      refreshBtn.textContent = t('account_refresh');
      refreshBtn.setAttribute('aria-label', t('account_refresh') + ' ' + u.username);
      refreshBtn.addEventListener('click', function () { refreshUser(u.username, refreshBtn); });
      actions.appendChild(refreshBtn);
      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-danger btn-small';
      delBtn.textContent = t('account_delete');
      delBtn.setAttribute('aria-label', t('account_delete') + ' ' + u.username);
      delBtn.addEventListener('click', function () { deleteUser(u.username); });
      actions.appendChild(delBtn);

      card.appendChild(avatar);
      card.appendChild(main);
      card.appendChild(actions);
      list.appendChild(card);
    });
  }
  async function refreshUser(username, btn) {
    if (btn) { btn.disabled = true; }
    try {
      await api.post('/api/users/' + encodeURIComponent(username) + '/refresh', {});
      showToast(t('account_refresh_ok', { username: username }));
      await loadAll();
    } catch (e) {
      showToast(t('account_refresh_fail', { message: e.message }), true);
    } finally {
      if (btn) { btn.disabled = false; }
    }
  }
  async function deleteUser(username) {
    var ok = await openModal(t('account_delete_confirm_title'), t('account_delete_confirm_desc', { username: username }), t('common_confirm'));
    if (!ok) { return; }
    try {
      await api.del('/api/users/' + encodeURIComponent(username));
      showToast(t('account_deleted', { username: username }));
      await loadAll();
    } catch (e) {
      showToast(e.message, true);
    }
  }
  async function loadAll() {
    try {
      var data = await api.get('/api/bootstrap');
      state.running = !!data.running;
      state.users = data.users || [];
      state.summary = data.summary || {};
      state.config = data.config || {};
      state.version = data.version || '';
      renderService();
      renderStorage();
      renderAccounts();
      setText('advancedVersion', state.version || '--');
    } catch (e) {
      if (e.code !== 'unauthorized') {
        showToast(t('toast_load_failed', { message: e.message }), true);
      }
    }
  }
  async function startOrStop(start) {
    try {
      await api.post(start ? '/api/start' : '/api/stop', {});
      await loadAll();
      showToast(t(start ? 'service_running' : 'service_stopped'));
    } catch (e) {
      showToast(e.message, true);
    }
  }
  async function refreshAll() {
    var btn = byId('refreshAllBtn');
    if (btn) { btn.disabled = true; }
    try {
      var users = state.users || [];
      for (var i = 0; i < users.length; i += 1) {
        await api.post('/api/users/' + encodeURIComponent(users[i].username) + '/refresh', {});
      }
      await loadAll();
      showToast(t('storage_refresh_all'));
    } catch (e) {
      showToast(t('account_refresh_fail', { message: e.message }), true);
    } finally {
      if (btn) { btn.disabled = false; }
    }
  }
  function setupService() {
    var startBtn = byId('startBtn');
    var stopBtn = byId('stopBtn');
    if (startBtn) { startBtn.addEventListener('click', function () { startOrStop(true); }); }
    if (stopBtn) { stopBtn.addEventListener('click', function () { startOrStop(false); }); }
    var refreshAllBtn = byId('refreshAllBtn');
    if (refreshAllBtn) { refreshAllBtn.addEventListener('click', refreshAll); }
    var copyLocal = byId('copyLocalBtn');
    if (copyLocal) {
      copyLocal.addEventListener('click', function () { copyText(copyLocal.getAttribute('data-copy') || '', t('service_copied')); });
    }
    var copyLan = byId('copyLanBtn');
    if (copyLan) {
      copyLan.addEventListener('click', function () { copyText(copyLan.getAttribute('data-copy') || '', t('service_copied')); });
    }
  }
  function setupTabs() {
    var tabs = byId('toolsTabs');
    if (!tabs) { return; }
    var buttons = tabs.querySelectorAll('[data-tab]');
    function activate(tab) {
      var next = tab === 'config' ? 'config' : 'add';
      tabs.setAttribute('data-active', next);
      for (var i = 0; i < buttons.length; i += 1) {
        var btn = buttons[i];
        var active = btn.getAttribute('data-tab') === next;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
        btn.setAttribute('tabindex', active ? '0' : '-1');
      }
      var addPanel = byId('addPanel');
      var configPanel = byId('configPanel');
      if (addPanel) { addPanel.classList.toggle('hidden', next !== 'add'); }
      if (configPanel) { configPanel.classList.toggle('hidden', next !== 'config'); }
    }
    for (var j = 0; j < buttons.length; j += 1) {
      buttons[j].addEventListener('click', function (ev) {
        activate(ev.currentTarget.getAttribute('data-tab'));
      });
      buttons[j].addEventListener('keydown', function (ev) {
        if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') { return; }
        ev.preventDefault();
        var next = ev.currentTarget.getAttribute('data-tab') === 'add' ? 'config' : 'add';
        activate(next);
        var nextBtn = byId(next === 'add' ? 'tabAdd' : 'tabConfig');
        if (nextBtn) { nextBtn.focus(); }
      });
    }
    activate('add');
  }

  var OAUTH_CLICKS_KEY = 'webdav_oauth_click_count';
  var oauthClickFallback = 0;
  var oauthChoiceResolve = null;
  var oauthChoiceLastFocus = null;

  function getOAuthClicks() {
    try {
      var n = parseInt(sessionStorage.getItem(OAUTH_CLICKS_KEY), 10);
      return !isNaN(n) && n > 0 ? n : 0;
    } catch (e) {
      return oauthClickFallback;
    }
  }
  function incrementOAuthClicks() {
    var n = getOAuthClicks() + 1;
    oauthClickFallback = n;
    try { sessionStorage.setItem(OAUTH_CLICKS_KEY, String(n)); } catch (e) { /* ignore */ }
    return n;
  }
  function closeOAuthChoice(choice) {
    var modal = byId('oauthChoiceModal');
    if (modal) { modal.classList.add('hidden'); }
    var resolve = oauthChoiceResolve;
    oauthChoiceResolve = null;
    if (oauthChoiceLastFocus && typeof oauthChoiceLastFocus.focus === 'function') {
      oauthChoiceLastFocus.focus();
    }
    if (resolve) { resolve(choice || ''); }
  }
  function openOAuthChoiceModal() {
    var modal = byId('oauthChoiceModal');
    if (!modal) { return Promise.resolve('new'); }
    oauthChoiceLastFocus = document.activeElement;
    modal.classList.remove('hidden');
    var first = byId('oauthChoiceExisting');
    if (first) { first.focus(); }
    return new Promise(function (resolve) { oauthChoiceResolve = resolve; });
  }
  function setupOAuthChoiceModal() {
    var modal = byId('oauthChoiceModal');
    if (!modal) { return; }
    var close = byId('oauthChoiceClose');
    var existing = byId('oauthChoiceExisting');
    var fresh = byId('oauthChoiceNew');
    if (close) { close.addEventListener('click', function () { closeOAuthChoice(''); }); }
    if (existing) { existing.addEventListener('click', function () { closeOAuthChoice('existing'); }); }
    if (fresh) { fresh.addEventListener('click', function () { closeOAuthChoice('new'); }); }
    modal.addEventListener('click', function (ev) { if (ev.target === modal) { closeOAuthChoice(''); } });
    modal.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { ev.preventDefault(); closeOAuthChoice(''); return; }
      if (ev.key !== 'Tab') { return; }
      var focusables = Array.prototype.slice.call(modal.querySelectorAll('button, [href], input, [tabindex]:not([tabindex="-1"])'))
        .filter(function (el) { return !el.disabled && el.offsetParent !== null; });
      if (focusables.length === 0) { return; }
      var first = focusables[0];
      var last = focusables[focusables.length - 1];
      if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
    });
  }

  function setupAddAccount() {
    var form = byId('addForm');
    if (!form) { return; }
    var pwdInput = byId('addPassword');
    var pwdToggle = byId('toggleAddPassword');
    var pwdBar = byId('addPasswordBar');
    var pwdLabel = byId('addPasswordLabel');
    function updateStrength() {
      if (!pwdInput || !pwdBar || !pwdLabel) { return; }
      var v = pwdInput.value || '';
      var score = 0;
      if (v.length >= 8) { score += 1; }
      if (/[a-z]/.test(v) && /[A-Z]/.test(v)) { score += 1; }
      if (/[0-9]/.test(v)) { score += 1; }
      if (/[^A-Za-z0-9]/.test(v)) { score += 1; }
      var level = '';
      var key = 'password_strength_label';
      if (v.length > 0) {
        if (score <= 1) { level = 'weak'; key = 'password_strength_weak'; }
        else if (score === 2) { level = 'medium'; key = 'password_strength_medium'; }
        else { level = 'strong'; key = 'password_strength_strong'; }
      }
      pwdBar.className = 'strength-bar' + (level ? ' strength-' + level : '');
      pwdLabel.textContent = t(key);
    }
    if (pwdToggle && pwdInput) {
      pwdToggle.addEventListener('click', function () {
        setPasswordVisibility(pwdInput, pwdToggle, pwdInput.type === 'password');
      });
      pwdInput.addEventListener('input', updateStrength);
    }
    var getCodeBtn = byId('getCodeBtn');
    if (getCodeBtn) {
      getCodeBtn.addEventListener('click', async function () {
        var msg = byId('addMsg');
        var clicks = incrementOAuthClicks();
        if (clicks >= 2) {
          var choice = await openOAuthChoiceModal();
          if (!choice) {
            getCodeBtn.disabled = false;
            return;
          }
          var codeInput = byId('authCode');
          if (choice === 'new') {
            // Clear Huawei sign-in session before redirect so another account can be chosen
            if (codeInput) { codeInput.value = ''; }
            try { localStorage.removeItem('webdav_oauth_code'); } catch (e) { /* ignore */ }
            try {
              if (window.webdavHost && typeof window.webdavHost.clearOAuthCookies === 'function') {
                window.webdavHost.clearOAuthCookies();
              }
            } catch (e) { /* ignore */ }
            if (msg) { showInline(msg, t('oauth_choice_cleared'), ''); }
          } else if (msg) {
            // Keep the sign-in session and redirect so the existing code is silently refilled
            showInline(msg, t('oauth_choice_existing_hint'), '');
          }
        }
        getCodeBtn.disabled = true;
        try {
          // Ask the backend for a fresh one-time state authorize URL (plan B loopback callback)
          var resp = await api.post('/api/oauth/start', {});
          var url = (resp && resp.authorizeUrl) ? resp.authorizeUrl : '';
          if (!url) { throw new Error('no authorize url'); }
          window.location.href = url;
        } catch (e) {
          var text = t('oauth_start_fail', { message: e && e.message ? e.message : '' });
          if (msg) { showInline(msg, text, 'error'); }
          showToast(text, true);
          getCodeBtn.disabled = false;
        }
      });
      window.addEventListener('pageshow', function () {
        getCodeBtn.disabled = false;
      });
    }
    form.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var username = (byId('addUsername').value || '').trim();
      var password = byId('addPassword').value || '';
      var code = (byId('authCode').value || '').trim();
      var msg = byId('addMsg');
      if (!username || !password || !code) {
        showInline(msg, t('add_required'), 'error');
        return;
      }
      var submit = byId('addSubmit');
      if (submit) { submit.disabled = true; }
      try {
        await api.post('/api/add-user', { username: username, password: password, code: code });
        showInline(msg, t('add_success'), 'success');
        showToast(t('add_success'));
        byId('addUsername').value = '';
        byId('addPassword').value = '';
        byId('authCode').value = '';
        await loadAll();
      } catch (e) {
        showInline(msg, t('add_fail', { message: e.message }), 'error');
      } finally {
        if (submit) { submit.disabled = false; }
      }
    });
  }
  function setConfigMsg(msg, kind) { showInline(byId('configMsg'), msg, kind); }
  function renderConfigResults(results) {
    var box = byId('configResults');
    if (!box) { return; }
    box.textContent = '';
    if (!results || results.length === 0) { return; }
    var title = document.createElement('strong');
    title.textContent = t('config_results_title');
    box.appendChild(title);
    results.forEach(function (r) {
      var row = document.createElement('div');
      row.className = 'result-item';
      var name = document.createElement('span');
      name.textContent = r.username || '';
      var status = document.createElement('span');
      status.className = r.ok ? 'result-ok' : 'result-fail';
      status.textContent = r.ok ? t('config_result_ok') : t('config_result_fail') + (r.error ? ': ' + r.error : '');
      row.appendChild(name);
      row.appendChild(status);
      box.appendChild(row);
    });
  }
  async function validateConfigText(text) {
    return api.post('/api/config/validate', { config: text });
  }
  function setupConfig() {
    var exportBtn = byId('exportConfigBtn');
    var copyBtn = byId('copyConfigBtn');
    var pickBtn = byId('pickConfigBtn');
    var validateBtn = byId('validateConfigBtn');
    var importBtn = byId('importConfigBtn');
    if (exportBtn) {
      exportBtn.addEventListener('click', async function () {
        try {
          var text = await api.getText('/api/config/export');
          var ta = byId('configText');
          if (ta) { ta.value = text; }
          setConfigMsg(t('config_export') + ' (' + text.length + ') · ' + t('export_plain_hint'));
          if (window.webdavHost && window.webdavHost.saveConfigFile) {
            window.webdavHost.saveConfigFile(text);
          } else {
            setConfigMsg(t('config_save_failed', { message: 'webdavHost' }), 'error');
          }
        } catch (e) {
          setConfigMsg(t('config_read_failed', { message: e.message }), 'error');
        }
      });
    }
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        var ta = byId('configText');
        if (!ta || !ta.value) { setConfigMsg(t('config_empty'), 'error'); return; }
        copyText(ta.value, t('config_copied')).then(function () { setConfigMsg(t('config_copied'), 'success'); });
      });
    }
    if (pickBtn) {
      pickBtn.addEventListener('click', function () {
        if (window.webdavHost && window.webdavHost.pickConfigFile) {
          window.webdavHost.pickConfigFile();
        } else {
          setConfigMsg(t('config_pick_failed', { message: 'webdavHost' }), 'error');
        }
      });
    }
    if (validateBtn) {
      validateBtn.addEventListener('click', async function () {
        var ta = byId('configText');
        var text = ta ? ta.value.trim() : '';
        if (!text) { setConfigMsg(t('config_empty'), 'error'); return; }
        try {
          var data = await validateConfigText(text);
          setConfigMsg(t('config_validate_ok', { count: data.count }) + ' · ' + t('config_validate_preview', { usernames: (data.usernames || []).join(', ') }), 'success');
        } catch (e) {
          setConfigMsg(t('config_validate_fail') + ': ' + e.message, 'error');
        }
      });
    }
    if (importBtn) {
      importBtn.addEventListener('click', async function () {
        var ta = byId('configText');
        var text = ta ? ta.value.trim() : '';
        if (!text) { setConfigMsg(t('config_empty'), 'error'); return; }
        var preview;
        try {
          preview = await validateConfigText(text);
          setConfigMsg(t('config_validate_ok', { count: preview.count }), 'success');
        } catch (e) {
          setConfigMsg(t('config_validate_fail') + ': ' + e.message, 'error');
          return;
        }
        var ok = await openModal(t('config_import_confirm_title'), t('config_import_confirm_desc', { count: preview.count }), t('config_import'));
        if (!ok) { return; }
        try {
          var data = await api.post('/api/config/import', { config: text });
          var msg = t('config_import_ok', { count: data.count });
          if (data.warning) { msg += ' · ' + t('config_import_warn', { warning: data.warning }); }
          setConfigMsg(msg, data.warning ? 'error' : 'success');
          renderConfigResults(data.results || []);
          await loadAll();
        } catch (e) {
          setConfigMsg(t('config_import_fail', { message: e.message }), 'error');
        }
      });
    }
  }
  function setupAdvanced() {
    var backupsBtn = byId('backupsBtn');
    if (!backupsBtn) { return; }
    var box = byId('backupsList');
    var showing = false;
    function setShowing(show) {
      showing = show;
      if (box) { box.classList.toggle('hidden', !show); }
      backupsBtn.textContent = t(show ? 'advanced_backups_hide' : 'advanced_backups_show');
    }
    async function restoreBackup(backup) {
      var count = typeof backup.userCount === 'number' ? String(backup.userCount) : '?';
      var ok = await openModal(
        t('backup_restore_confirm_title'),
        t('backup_restore_confirm_desc', { name: backup.name, count: count }),
        t('backup_restore')
      );
      if (!ok) { return; }
      try {
        var data = await api.post('/api/config/backups/restore', { name: backup.name });
        var msg = t('backup_restore_ok', { count: data.count });
        if (data.warning) { msg += ' · ' + t('backup_restore_warn', { warning: data.warning }); }
        showToast(msg, !!data.warning);
        await loadAll();
        await loadBackups();
      } catch (e) {
        showToast(t('backup_restore_fail', { message: e.message }), true);
      }
    }
    function renderBackups(list) {
      if (!box) { return; }
      box.textContent = '';
      if (list.length === 0) {
        var empty = document.createElement('div');
        empty.className = 'result-item';
        empty.textContent = t('advanced_backups_empty');
        box.appendChild(empty);
        return;
      }
      list.forEach(function (b) {
        var row = document.createElement('div');
        row.className = 'result-item backup-item';
        var main = document.createElement('div');
        main.className = 'backup-row-main';
        var name = document.createElement('span');
        name.className = 'backup-name';
        name.textContent = b.name;
        var meta = document.createElement('span');
        meta.className = 'muted small';
        var when = '';
        try {
          when = new Date(b.mtime).toLocaleString(lang === 'en' ? 'en-US' : 'zh-CN', { hour12: false });
        } catch (e) {
          when = b.mtime || '';
        }
        var parts = [];
        if (when) { parts.push(when); }
        parts.push(formatBytes(b.size));
        if (typeof b.userCount === 'number') { parts.push(t('backup_user_count', { count: b.userCount })); }
        if (b.kind === 'rolling') { parts.push(t('backup_kind_rolling')); }
        else if (b.kind === 'snapshot') { parts.push(t('backup_kind_snapshot')); }
        meta.textContent = parts.join(' · ');
        main.appendChild(name);
        main.appendChild(meta);
        if (b.valid === false) {
          var invalid = document.createElement('span');
          invalid.className = 'muted small result-fail';
          invalid.textContent = t('backup_invalid');
          main.appendChild(invalid);
        }
        var actions = document.createElement('div');
        actions.className = 'backup-row-actions';
        var restore = document.createElement('button');
        restore.type = 'button';
        restore.className = 'btn btn-secondary btn-small';
        restore.textContent = t('backup_restore');
        restore.disabled = b.valid === false;
        restore.addEventListener('click', function () { restoreBackup(b); });
        actions.appendChild(restore);
        row.appendChild(main);
        row.appendChild(actions);
        box.appendChild(row);
      });
    }
    async function loadBackups() {
      if (!box) { return; }
      try {
        var data = await api.get('/api/config/backups');
        renderBackups(data.backups || []);
        setShowing(true);
      } catch (e) {
        showToast(e.message, true);
      }
    }
    backupsBtn.addEventListener('click', async function () {
      if (!box) { return; }
      if (showing) {
        setShowing(false);
        return;
      }
      await loadBackups();
    });
  }
  function setupLogout() {
    var btn = byId('logoutBtn');
    if (!btn) { return; }
    btn.addEventListener('click', async function () {
      try { await api.post('/api/logout', {}); } catch (e) { /* ignore */ }
      window.location.href = '/login';
    });
  }
  async function initAdmin() {
    try {
      dict = await api.get('/api/i18n?lang=' + encodeURIComponent(lang));
    } catch (e) {
      dict = {};
    }
    bindLanguageSwitch('adminLangSwitch');
    setupModal();
    setupOAuthChoiceModal();
    setupTabs();
    setupService();
    setupAddAccount();
    setupConfig();
    setupAdvanced();
    setupByoCredentials();
    setupHuks();
    setupAbout();
    setupStorageModeStatus();
    setupLogout();
    await loadAll();
    await applyOAuthCodeFromCallback();
  }

  /** After returning from authorization: pull the one-time code and fill it in.
   *  Plan B: code is held in server memory and fetched once via POST /api/oauth/pending.
   *  Plan A (legacy): callback page stored it in localStorage.
   */
  async function applyOAuthCodeFromCallback() {
    var msg = byId('addMsg');
    var input = byId('authCode');
    if (!input) { return; }

    var code = '';
    try {
      code = localStorage.getItem('webdav_oauth_code') || '';
      localStorage.removeItem('webdav_oauth_code');
    } catch (e) {
      code = '';
    }

    var errKind = '';
    if (!code) {
      try {
        var resp = await api.post('/api/oauth/pending', {});
        if (resp && resp.code) { code = resp.code; }
        else if (resp && resp.error) { errKind = resp.error; }
      } catch (e) {
        // no pending result or not logged in
      }
    }

    if (!code && !errKind) {
      try {
        var params = new URLSearchParams(window.location.search);
        var qe = params.get('oauth_error');
        if (qe) {
          errKind = qe;
          params.delete('oauth_error');
          var qs = params.toString();
          window.history.replaceState(null, '', window.location.pathname + (qs ? ('?' + qs) : ''));
        }
      } catch (e) { /* ignore */ }
    }

    if (code) {
      input.value = code;
      if (msg) { showInline(msg, t('oauth_cb_autofilled'), 'success'); }
      try {
        var form = input.closest ? input.closest('form') : null;
        if (form && form.scrollIntoView) { form.scrollIntoView({ block: 'center' }); }
      } catch (e) { /* ignore */ }
      var userInput = byId('addUsername');
      if (userInput && !userInput.value) {
        try { userInput.focus(); } catch (e) { /* ignore */ }
      }
      return;
    }

    if (errKind) {
      var key = 'oauth_err_' + errKind;
      var text = t(key);
      if (!text || text === key) { text = t('oauth_err_missing'); }
      if (msg) { showInline(msg, text, 'error'); }
      showToast(text, true);
      try {
        if (input.scrollIntoView) { input.scrollIntoView({ block: 'center' }); }
      } catch (e) { /* ignore */ }
    }
  }

  // 5.0.0: BYO OAuth credentials panel (shown only when BYO mode is enabled in this build)
  function renderByoStatus(data, prefix) {
    var msg = byId('byoMsg');
    if (!msg) { return; }
    var status;
    if (data && data.configured) {
      status = t('byo_status_source', { source: String(data.source || 'unknown'), clientId: String(data.clientId || '--') });
    } else {
      status = t('byo_status_none');
    }
    var text = prefix ? (prefix + ' ' + status) : status;
    showInline(msg, text, data && data.configured ? 'success' : '');
  }
  function fillByoForm(data) {
    var idInput = byId('byoClientId');
    var uriInput = byId('byoRedirectUri');
    if (idInput && !idInput.value && data && data.clientId) { idInput.value = String(data.clientId); }
    if (uriInput && !uriInput.value && data && data.redirectUri) { uriInput.value = String(data.redirectUri); }
  }
  async function loadByoStatus(silent) {
    var panel = byId('byoCredentialsPanel');
    if (!panel) { return; }
    try {
      var data = await api.get('/api/oauth/credentials');
      if (data && data.enabled) {
        panel.classList.remove('hidden');
        fillByoForm(data);
        renderByoStatus(data, '');
      } else {
        panel.classList.add('hidden');
      }
    } catch (e) {
      panel.classList.add('hidden');
      if (!silent) {
        var msg = byId('byoMsg');
        if (msg) { showInline(msg, t('byo_load_failed', { message: e && e.message ? e.message : '' }), 'error'); }
      }
    }
  }
  function setupByoCredentials() {
    var saveBtn = byId('byoSaveBtn');
    if (saveBtn) {
      saveBtn.addEventListener('click', async function () {
        var msg = byId('byoMsg');
        var idEl = byId('byoClientId');
        var secretEl = byId('byoClientSecret');
        var uriEl = byId('byoRedirectUri');
        var clientId = idEl ? String(idEl.value || '').trim() : '';
        var clientSecret = secretEl ? String(secretEl.value || '').trim() : '';
        var redirectUri = uriEl ? String(uriEl.value || '').trim() : '';
        saveBtn.disabled = true;
        try {
          var data = await api.post('/api/oauth/credentials', { clientId: clientId, clientSecret: clientSecret, redirectUri: redirectUri });
          if (secretEl) { secretEl.value = ''; }
          fillByoForm(data || {});
          renderByoStatus(data || {}, t('byo_saved'));
          showToast(t('byo_saved'));
        } catch (e) {
          if (msg) { showInline(msg, t('byo_save_failed', { message: e && e.message ? e.message : '' }), 'error'); }
        } finally {
          saveBtn.disabled = false;
        }
      });
    }
    var resetBtn = byId('byoResetBtn');
    if (resetBtn) {
      resetBtn.addEventListener('click', async function () {
        var msg = byId('byoMsg');
        var ok = await openModal(t('byo_reset'), t('byo_reset_confirm'), t('common_confirm'));
        if (!ok) { return; }
        resetBtn.disabled = true;
        try {
          var data = await api.post('/api/oauth/credentials/reset', {});
          renderByoStatus(data || {}, t('byo_reset_ok'));
          showToast(t('byo_reset_ok'));
        } catch (e) {
          if (msg) { showInline(msg, t('byo_save_failed', { message: e && e.message ? e.message : '' }), 'error'); }
        } finally {
          resetBtn.disabled = false;
        }
      });
    }
    loadByoStatus(true);
  }
  // 5.0.0: HUKS self-test (native bridge asks ArkTS HuksProbe to run AES-256-CBC roundtrip)
  async function setupStorageModeStatus() {
    var textEl = byId('storageModeText');
    var warnEl = byId('configUnavailableText');
    if (!textEl && !warnEl) { return; }
    try {
      var st = await api.get('/api/status');
      if (textEl) {
        textEl.textContent = st && st.storageMode === 'huks' ? t('storage_mode_huks') : t('storage_mode_standard');
      }
      if (warnEl && st && st.configUnavailable) {
        warnEl.textContent = t('config_unavailable_hint');
        warnEl.classList.remove('hidden');
      }
    } catch (e) { /* ignore */ }
  }

  function setupAbout() {
    var modal = byId('licenseModal');
    var btn = byId('licenseBtn');
    var body = byId('licenseModalBody');
    var lastFocused = null;
    var fullNotice = '';
    var noticeLoading = false;
    function loadNotice() {
      if (fullNotice || noticeLoading || !body) { return; }
      noticeLoading = true;
      fetch('/static/assets/OPEN_SOURCE_NOTICE.txt')
        .then(function (res) { if (!res.ok) { throw new Error('http ' + res.status); } return res.text(); })
        .then(function (text) {
          fullNotice = text;
          body.textContent = text;
        })
        .catch(function () {
          body.textContent = t('advanced_license_body');
        })
        .finally(function () { noticeLoading = false; });
    }
    function openLicense() {
      if (!modal) { return; }
      lastFocused = document.activeElement;
      loadNotice();
      modal.classList.remove('hidden');
      var closeBtn = byId('licenseClose');
      if (closeBtn) { closeBtn.focus(); }
    }
    function closeLicense() {
      if (!modal) { return; }
      modal.classList.add('hidden');
      if (lastFocused && typeof lastFocused.focus === 'function') { lastFocused.focus(); }
    }
    if (btn) { btn.addEventListener('click', openLicense); }
    ['licenseClose', 'licenseOk'].forEach(function (id) {
      var el = byId(id);
      if (el) { el.addEventListener('click', closeLicense); }
    });
    if (modal) {
      modal.addEventListener('click', function (ev) { if (ev.target === modal) { closeLicense(); } });
      modal.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') { closeLicense(); } });
    }
    var copyBtn = byId('licenseCopy');
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        copyText(fullNotice || (body && body.textContent) || t('advanced_license_body'));
      });
    }
    var externalLinks = [byId('ackLink')].concat(
      Array.prototype.slice.call(document.querySelectorAll('.repo-link, .contact-link'))
    );
    externalLinks.forEach(function (link) {
      if (!link) { return; }
      link.addEventListener('click', function (ev) {
        var url = link.getAttribute('href') || '';
        if (window.webdavHost && typeof window.webdavHost.openExternalUrl === 'function') {
          ev.preventDefault();
          window.webdavHost.openExternalUrl(url);
        }
      });
    });
  }

  function setupHuks() {
    var btn = byId('huksRunBtn');
    var msg = byId('huksMsg');
    if (!btn) { return; }
    btn.addEventListener('click', function () {
      if (!window.webdavHost || typeof window.webdavHost.runHuksTest !== 'function') {
        showInline(msg, t('huks_unsupported'), 'error');
        return;
      }
      btn.disabled = true;
      showInline(msg, t('huks_running'), '');
      try {
        window.webdavHost.runHuksTest();
      } catch (e) {
        btn.disabled = false;
        showInline(msg, t('huks_failed', { stage: 'bridge', message: e && e.message ? e.message : '' }), 'error');
      }
    });
  }
  window.__onHuksTestResult = function (result) {
    var btn = byId('huksRunBtn');
    var msg = byId('huksMsg');
    if (btn) { btn.disabled = false; }
    if (!result || !result.ok) {
      var text = t('huks_failed', {
        stage: (result && result.stage) ? result.stage : '--',
        message: (result && result.message) ? result.message : 'unknown'
      });
      if (msg) { showInline(msg, text, 'error'); }
      showToast(text, true);
      return;
    }
    var okText = t('huks_ok', { bytes: result.cipherBytes || 0, duration: result.durationMs || 0 });
    if (msg) { showInline(msg, okText, 'success'); }
    showToast(okText);
  };

  window.__onConfigSaveResult = function (ok, msg) {
    setConfigMsg(ok ? t('config_export') + ': ' + (msg || '') : t('config_save_failed', { message: msg || '' }), ok ? 'success' : 'error');
  };
  window.__onConfigPickResult = function (ok, text, msg) {
    if (ok) {
      var ta = byId('configText');
      if (ta) { ta.value = text || ''; }
      setConfigMsg(t('config_validate_ok', { count: '?' }) + ' (' + String(text || '').length + ')', 'success');
    } else {
      setConfigMsg(t('config_pick_failed', { message: msg || '' }), 'error');
    }
  };
  window.__webdavSetTheme = function (theme) {
    var v = theme === 'dark' ? 'dark' : (theme === 'light' ? 'light' : 'auto');
    document.documentElement.setAttribute('data-theme', v);
  };
  window.__webdavSetLanguage = function (nextLang) {
    var v = nextLang === 'en' ? 'en' : 'zh';
    if (v === lang) { return; }
    var url = new URL(window.location.href);
    url.searchParams.set('lang', v);
    window.location.replace(url.toString());
  };

  if (document.body.classList.contains('login-page')) {
    setupLogin();
  } else {
    initAdmin();
  }
})();
