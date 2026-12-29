/* This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav
 * (https://github.com/RzdPai/Huawei_Cloud_Webdav), licensed under AGPL-3.0.
 * Modifications: modularization, i18n, CSRF/CSP, config v2 migration, password
 * policy, config import/export, HarmonyOS adaptation (2026-12-23..2026-12-26).
 * See the project LICENSE and NOTICE files for full license text and attribution.
 */
(function () {
  'use strict';
  var api = window.WebdavApi;
  // 5.0.0: pure UI utilities extracted to ui-utils.js, bound locally so call sites stay unchanged
  var ui = window.WebdavUiUtils({ getDict: function () { return dict; }, getLang: function () { return lang; }, showToast: showToast });
  var byId = ui.byId, setText = ui.setText, t = ui.t, formatDateTime = ui.formatDateTime, formatBytes = ui.formatBytes, showInline = ui.showInline, copyText = ui.copyText, badge = ui.badge, downloadTextFile = ui.downloadTextFile, resultRow = ui.resultRow, smallButton = ui.smallButton, fileCategory = ui.fileCategory, createFileIcon = ui.createFileIcon, isFolderFile = ui.isFolderFile, createHeartIcon = ui.createHeartIcon, createFavoriteButton = ui.createFavoriteButton, createTrashIcon = ui.createTrashIcon, createRecycleButton = ui.createRecycleButton, driveErrorText = ui.driveErrorText, selectedDriveUser = ui.selectedDriveUser, searchHasFilter = ui.searchHasFilter, renderPager = ui.renderPager, indexPanelsVisible = ui.indexPanelsVisible, ensureIntervalOptions = ui.ensureIntervalOptions, createFileVisual = ui.createFileVisual, bindPreviewable = ui.bindPreviewable, createDownloadButton = ui.createDownloadButton;
  var lang = document.documentElement.getAttribute('lang') || 'zh';
  var dict = {};
  var state = { running: false, users: [], summary: {}, config: {}, version: '', features: {}, refreshSettings: {}, webdavSettings: {}, refreshJob: null, lastRefreshJob: null, refreshBusy: false, refreshPollTimer: null, searchResults: [], searchSelected: {}, searchPage: 1, searchPageSize: 10, searchTotal: 0, searchHasMore: false, favoritesPage: 1, favoritesPageSize: 10, favoritesTotal: 0, favoritesHasMore: false, recycleFiles: [], recyclePage: 1, recyclePageSize: 10, tokenDismissed: '', analysisJobId: '', analysisPollTimer: null, analysisAutoTimer: null, analysisSeenJobId: '', analysisAutoInfo: null, categorySort: 'desc', analysisPath: '/', analysisMultiAccount: false, analysisData: null, analysisLoading: false, analysisLargestPage: 1, analysisLargestPageSize: 5, treeData: null, treeEntries: [], treePage: 1, treePageSize: 10, treePageEntries: [], treeSelected: {}, treeSelection: '', collapsedCards: {}, hiddenCards: {}, diagnosticsLoaded: false, diagnosticsText: '', diagnosticsExpanded: false };
  var modalResolve = null;
  var lastFocus = null;
  var toastTimer = null;
  var modalRequireWord = '';
  var searchDebounceTimer = null;

  var CARD_DEFS = [
  { id: 'serviceCard', titleKey: 'service_title' },
  { id: 'storageCard', titleKey: 'storage_title' },
  { id: 'accountsCard', titleKey: 'accounts_title' },
  { id: 'driveToolsCard', titleKey: 'drive_tools_title' },
  { id: 'folderTreeCard', titleKey: 'drive_analysis_folders' },
  { id: 'toolsCard', titleKey: 'tools_title' },
  { id: 'advancedCard', titleKey: 'advanced_title' }
  ];


  function readStoredMap(key) {
    try {
      var raw = window.localStorage.getItem(key);
      var parsed = raw ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) { return parsed; }
    } catch (e) { /* ignore */ }
    return {};
  }
  function saveStoredMap(key, value) {
    try { window.localStorage.setItem(key, JSON.stringify(value || {})); } catch (e) { /* ignore */ }
  }
  function loadUiPrefs() {
    state.collapsedCards = readStoredMap('webdav_collapsed_cards');
    state.hiddenCards = readStoredMap('webdav_hidden_cards');
  }
  function applyCardCollapsed(cardId) {
    var card = byId(cardId);
    if (!card) { return; }
    var collapsed = !!state.collapsedCards[cardId];
    card.classList.toggle('is-collapsed', collapsed);
    var btn = card.querySelector('[data-card-toggle="' + cardId + '"]');
    if (!btn) { return; }
    btn.classList.toggle('is-collapsed', collapsed);
    btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    btn.setAttribute('aria-label', t(collapsed ? 'card_expand' : 'card_collapse'));
    btn.setAttribute('title', t(collapsed ? 'card_expand' : 'card_collapse'));
  }
  function applyCardVisibility() {
    CARD_DEFS.forEach(function (def) {
      var card = byId(def.id);
      if (card) { card.classList.toggle('hidden', !!state.hiddenCards[def.id]); }
    });
    var hiddenCount = CARD_DEFS.filter(function (def) { return !!state.hiddenCards[def.id]; }).length;
    var restore = byId('restoreCardsBtn');
    if (restore) { restore.classList.toggle('hidden', hiddenCount === 0); }
  }
  function renderVisibilityList() {
    var box = byId('cardVisibilityList');
    if (!box) { return; }
    box.textContent = '';
    CARD_DEFS.forEach(function (def) {
      var row = document.createElement('label');
      row.className = 'feature-item visibility-item';
      var name = document.createElement('span');
      name.textContent = t(def.titleKey);
      var input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = !state.hiddenCards[def.id];
      input.setAttribute('data-card-visibility', def.id);
      input.addEventListener('change', function () {
        if (input.checked) { delete state.hiddenCards[def.id]; }
        else { state.hiddenCards[def.id] = true; }
        saveStoredMap('webdav_hidden_cards', state.hiddenCards);
        applyCardVisibility();
      });
      row.appendChild(name);
      row.appendChild(input);
      box.appendChild(row);
    });
  }
  function setupCardControls() {
    loadUiPrefs();
    CARD_DEFS.forEach(function (def) {
      var card = byId(def.id);
      if (!card) { return; }
      var head = card.querySelector('.section-head');
      if (!head) { return; }
      var right = head.querySelector('.section-head-right');
      if (!right) {
        right = document.createElement('div');
        right.className = 'section-head-right';
        var moved = [];
        for (var i = 1; i < head.children.length; i += 1) { moved.push(head.children[i]); }
        moved.forEach(function (node) { right.appendChild(node); });
        head.appendChild(right);
      }
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-ghost card-toggle';
      btn.setAttribute('data-card-toggle', def.id);
      var icon = document.createElement('span');
      icon.className = 'card-toggle-icon';
      icon.setAttribute('aria-hidden', 'true');
      btn.appendChild(icon);
      btn.addEventListener('click', function () {
        if (state.collapsedCards[def.id]) { delete state.collapsedCards[def.id]; }
        else { state.collapsedCards[def.id] = true; }
        saveStoredMap('webdav_collapsed_cards', state.collapsedCards);
        applyCardCollapsed(def.id);
      });
      right.appendChild(btn);
      applyCardCollapsed(def.id);
    });
    applyCardVisibility();
    renderVisibilityList();
    var restore = byId('restoreCardsBtn');
    if (restore) {
      restore.addEventListener('click', function () {
        state.hiddenCards = {};
        saveStoredMap('webdav_hidden_cards', state.hiddenCards);
        applyCardVisibility();
        renderVisibilityList();
      });
    }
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

  function openModal(title, desc, confirmText, opts) {
    var modal = byId('modal');
    if (!modal) { return Promise.resolve(false); }
    setText('modalTitle', title);
    setText('modalDesc', desc);
    setText('modalConfirm', confirmText || t('common_confirm'));
    modalRequireWord = opts && opts.requireWord ? String(opts.requireWord) : '';
    var wrap = byId('modalInputWrap');
    var input = byId('modalInput');
    var label = byId('modalInputLabel');
    var confirmBtn = byId('modalConfirm');
    if (wrap) { wrap.classList.toggle('hidden', !modalRequireWord); }
    if (label) { label.textContent = modalRequireWord ? t('modal_confirm_word_label', { word: modalRequireWord }) : ''; }
    if (input) {
      input.value = '';
      input.placeholder = modalRequireWord ? t('modal_type_word', { word: modalRequireWord }) : '';
      input.oninput = function () {
        if (confirmBtn) { confirmBtn.disabled = !!modalRequireWord && input.value.trim() !== modalRequireWord; }
      };
    }
    if (confirmBtn) { confirmBtn.disabled = !!modalRequireWord; }
    lastFocus = document.activeElement;
    modal.classList.remove('hidden');
    if (confirmBtn) { (modalRequireWord && input ? input : confirmBtn).focus(); }
    return new Promise(function (resolve) { modalResolve = resolve; });
  }
  function closeModal(result) {
    var modal = byId('modal');
    if (modal) { modal.classList.add('hidden'); }
    var confirmBtn = byId('modalConfirm');
    if (confirmBtn) { confirmBtn.disabled = false; }
    modalRequireWord = '';
    var resolve = modalResolve;
    modalResolve = null;
    if (lastFocus && typeof lastFocus.focus === 'function') { lastFocus.focus(); }
    if (resolve) { resolve(!!result); }
  }
  function setupModal() {
    var modal = byId('modal');
    if (!modal) { return; }
    byId('modalConfirm').addEventListener('click', function () {
      if (modalRequireWord) {
        var input = byId('modalInput');
        if (!input || input.value.trim() !== modalRequireWord) { return; }
      }
      closeModal(true);
    });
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
  function openSheetModal(id) {
    var modal = byId(id);
    if (!modal) { return; }
    lastFocus = document.activeElement;
    modal.classList.remove('hidden');
    var card = modal.querySelector('.modal-card');
    if (card && typeof card.focus === 'function') { card.focus(); }
  }
  function closeSheetModal(id) {
    var modal = byId(id);
    if (!modal) { return; }
    modal.classList.add('hidden');
    if (lastFocus && typeof lastFocus.focus === 'function') { lastFocus.focus(); }
  }
  function setupSheetModal(id, closeId) {
    var modal = byId(id);
    if (!modal) { return; }
    var closeBtn = byId(closeId);
    if (closeBtn) { closeBtn.addEventListener('click', function () { closeSheetModal(id); }); }
    modal.addEventListener('click', function (ev) { if (ev.target === modal) { closeSheetModal(id); } });
    modal.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { ev.preventDefault(); closeSheetModal(id); return; }
      if (ev.key !== 'Tab') { return; }
      var focusables = Array.prototype.slice.call(modal.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
        .filter(function (el) { return !el.disabled && el.offsetParent !== null; });
      if (focusables.length === 0) { return; }
      var first = focusables[0];
      var last = focusables[focusables.length - 1];
      if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
    });
  }
  function setupSheetModals() {
    setupSheetModal('recycleModal', 'recycleModalClose');
    setupSheetModal('favoritesModal', 'favoritesModalClose');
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
    var s = state.summary || {};
    var port = Number(s.webdavPort) || Number(state.webdavSettings && state.webdavSettings.webdavPort) || 1900;
    var local = s.localUrl || ('http://127.0.0.1:' + port);
    setText('localAddress', '127.0.0.1:' + port);
    var copyLocal = byId('copyLocalBtn');
    if (copyLocal) {
      copyLocal.disabled = !local;
      if (local) { copyLocal.setAttribute('data-copy', local); } else { copyLocal.removeAttribute('data-copy'); }
    }
    var lan = s.lanUrl ? s.lanUrl : '';
    setText('lanAddress', lan || '--');
    var copyLan = byId('copyLanBtn');
    if (copyLan) {
      copyLan.disabled = !lan;
      if (lan) { copyLan.setAttribute('data-copy', lan); } else { copyLan.removeAttribute('data-copy'); }
    }
    setText('advancedWebdavPort', String(port));
    var listenLocal = s.listenMode === 'local';
    setText('advancedListenMode', t(listenLocal ? 'advanced_listen_local' : 'advanced_listen_lan'));
    setText('advancedListenModeDesc', t(listenLocal ? 'advanced_listen_local_desc' : 'advanced_listen_lan_desc'));
  }
  function renderWebdavSettings() {
    var s = state.webdavSettings || {};
    var portInput = byId('webdavPortInput');
    if (portInput && document.activeElement !== portInput) {
      portInput.value = String(Number(s.webdavPort) || 1900);
    }
    var localToggle = byId('webdavLocalOnlyToggle');
    if (localToggle) { localToggle.checked = s.listenMode === 'local'; }
    var policy = byId('passwordPolicySelect');
    if (policy) { policy.value = s.passwordPolicy === 'strong' ? 'strong' : 'compat'; }
    renderService();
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
    var rs = state.refreshSettings || s.refreshSettings || {};
    setText('lastRefresh', formatDateTime(rs.lastRunAt));
    setText('nextRefresh', formatDateTime(rs.nextRunAt));
    var badge = byId('readOnlyBadge');
    if (badge) {
      if (state.config && state.config.readOnly) { badge.classList.remove('hidden'); }
      else { badge.classList.add('hidden'); }
    }
    renderRefreshSettings();
    renderRefreshJob(state.refreshJob || state.lastRefreshJob);
  }
  function renderRefreshSettings() {
    ensureIntervalOptions();
    var rs = state.refreshSettings || {};
    var toggle = byId('autoRefreshToggle');
    var select = byId('refreshIntervalSelect');
    var minutes = Number(rs.refreshIntervalMinutes) || 0;
    if (toggle) { toggle.checked = minutes > 0; }
    if (select) {
      var val = String(minutes || 360);
      var found = false;
      for (var i = 0; i < select.options.length; i += 1) { if (select.options[i].value === val) { found = true; break; } }
      if (!found) {
        var extra = document.createElement('option');
        extra.value = val;
        extra.textContent = t('refresh_interval_label') + ' ' + val;
        select.appendChild(extra);
      }
      select.value = val;
      select.disabled = minutes <= 0 && !(toggle && toggle.checked);
    }
    setRefreshBusy(state.refreshBusy || !!(state.refreshJob && state.refreshJob.state === 'running'));
  }
  function setRefreshBusy(busy) {
    var btn = byId('refreshAllBtn');
    if (btn) { btn.disabled = !!busy; }
    var bannerBtn = byId('tokenBannerRefresh');
    if (bannerBtn) { bannerBtn.disabled = !!busy; }
  }
  function renderRefreshJob(job) {
    var wrap = byId('refreshProgress');
    var bar = byId('refreshProgressBar');
    var text = byId('refreshProgressText');
    var box = byId('refreshResults');
    if (!wrap || !bar || !text || !box) { return; }
    if (!job) {
      wrap.classList.add('hidden');
      box.classList.add('hidden');
      return;
    }
    var total = Number(job.total) || 0;
    var done = Number(job.done) || 0;
    wrap.classList.remove('hidden');
    bar.setAttribute('max', String(Math.max(1, total)));
    bar.setAttribute('value', String(done));
    var stateKey = job.state === 'running' ? 'refresh_state_running' : (job.state === 'failed' ? 'refresh_state_failed' : 'refresh_state_done');
    text.textContent = t('refresh_progress', { done: done, total: total }) + ' · ' + t(stateKey);
    box.textContent = '';
    var results = job.results || [];
    if (results.length === 0) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    results.forEach(function (r) {
      var row = document.createElement('div');
      row.className = 'result-item';
      var main = document.createElement('div');
      main.className = 'result-main';
      var name = document.createElement('span');
      name.className = 'result-name';
      name.textContent = r.username || '--';
      main.appendChild(name);
      var detail = document.createElement('span');
      detail.className = 'muted small';
      if (r.ok) {
        var usage = r.usage || {};
        detail.textContent = t('refresh_result_ok') + (usage.totalBytes ? ' · ' + formatBytes(usage.usedBytes) + ' / ' + formatBytes(usage.totalBytes) : '');
      } else {
        detail.textContent = t('refresh_result_fail') + (r.error ? ' · ' + r.error : '');
      }
      main.appendChild(detail);
      row.appendChild(main);
      var status = document.createElement('span');
      status.className = 'small ' + (r.ok ? 'result-ok' : 'result-fail');
      status.textContent = t(r.ok ? 'refresh_result_ok' : 'refresh_result_fail');
      row.appendChild(status);
      box.appendChild(row);
    });
  }
  function tokenStatusLabel(st) {
    var status = st && st.status ? st.status : 'unknown';
    var map = { valid: 'token_status_valid', expiring: 'token_status_expiring', expired: 'token_status_expired', error: 'token_status_error', unknown: 'token_status_unknown' };
    return t(map[status] || 'token_status_unknown');
  }
  function tokenStatusClass(st) {
    var status = st && st.status ? st.status : 'unknown';
    if (status === 'valid') { return 'badge-ok'; }
    if (status === 'expiring') { return 'badge-warning'; }
    if (status === 'expired' || status === 'error') { return 'badge-missing'; }
    return 'badge-neutral';
  }
  function renderTokenBanner() {
    var banner = byId('tokenBanner');
    var textEl = byId('tokenBannerText');
    if (!banner || !textEl) { return; }
    var sum = (state.summary && state.summary.tokenSummary) || {};
    var parts = [];
    if (Number(sum.expiring) > 0) { parts.push(t('token_banner_expiring', { count: sum.expiring })); }
    if (Number(sum.expired) > 0) { parts.push(t('token_banner_expired', { count: sum.expired })); }
    if (Number(sum.error) > 0) { parts.push(t('token_banner_error', { count: sum.error })); }
    var text = parts.join(' · ');
    var level = (Number(sum.expired) > 0 || Number(sum.error) > 0) ? 'error' : (Number(sum.expiring) > 0 ? 'warning' : '');
    var visible = !!text && state.tokenDismissed !== text;
    if (!text) {
      state.tokenDismissed = '';
      banner.classList.add('hidden');
      banner.classList.remove('error');
    } else if (!visible) {
      banner.classList.add('hidden');
      banner.classList.remove('error');
    } else {
      banner.classList.remove('hidden');
      banner.classList.toggle('error', level === 'error');
      textEl.textContent = text;
    }
    var bridgeText = visible ? text : '';
    if (window.webdavHost && typeof window.webdavHost.setTokenNotice === 'function') {
      try { window.webdavHost.setTokenNotice(bridgeText, visible ? level : ''); } catch (e) { /* ignore bridge errors */ }
    }
  }
  function dismissTokenBanner() {
    var textEl = byId('tokenBannerText');
    state.tokenDismissed = textEl ? String(textEl.textContent || '') : '';
    renderTokenBanner();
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
      var ts = u.tokenStatus || { status: u.hasToken ? 'unknown' : 'expired' };
      title.appendChild(badge(tokenStatusLabel(ts), tokenStatusClass(ts)));
      if (state.features.readonlyAccounts && u.accessMode === 'readonly') { title.appendChild(badge(t('account_readonly_mode'), 'badge-neutral')); }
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
      if (ts.lastError) {
        var errLine = document.createElement('p');
        errLine.className = 'small result-fail';
        errLine.textContent = t('account_last_error', { message: ts.lastError });
        main.appendChild(errLine);
      } else if (ts.refreshedAt) {
        var refreshedLine = document.createElement('p');
        refreshedLine.className = 'muted small';
        refreshedLine.textContent = t('account_refreshed_at', { time: formatDateTime(ts.refreshedAt) });
        main.appendChild(refreshedLine);
      }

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
      if (state.features.readonlyAccounts) {
        var modeBtn = document.createElement('button');
        modeBtn.type = 'button';
        modeBtn.className = 'btn btn-ghost btn-small';
        var isReadonly = u.accessMode === 'readonly';
        modeBtn.textContent = t(isReadonly ? 'account_set_readwrite' : 'account_set_readonly');
        modeBtn.setAttribute('aria-label', modeBtn.textContent + ' ' + u.username);
        modeBtn.addEventListener('click', function () { setAccessMode(u.username, isReadonly ? 'readwrite' : 'readonly'); });
        actions.appendChild(modeBtn);
      }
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
  async function setAccessMode(username, mode) {
    var toReadonly = mode === 'readonly';
    var ok = await openModal(
      t(toReadonly ? 'account_readonly_confirm_title' : 'account_readwrite_confirm_title'),
      t(toReadonly ? 'account_readonly_confirm_desc' : 'account_readwrite_confirm_desc', { username: username }),
      t(toReadonly ? 'account_set_readonly' : 'account_set_readwrite')
    );
    if (!ok) { return; }
    try {
      await api.post('/api/users/' + encodeURIComponent(username) + '/access-mode', { accessMode: mode });
      showToast(t('account_access_mode_updated', { username: username }));
      await loadAll();
    } catch (e) {
      showToast(e.message, true);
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
      state.features = data.features || {};
      state.refreshSettings = data.refreshSettings || (state.summary && state.summary.refreshSettings) || {};
      state.webdavSettings = data.webdavSettings || {
        webdavPort: state.summary.webdavPort,
        listenMode: state.summary.listenMode,
        passwordPolicy: state.summary.passwordPolicy
      };
      state.refreshJob = data.refreshJob || null;
      renderService();
      renderWebdavSettings();
      renderStorage();
      renderAccounts();
      renderTokenBanner();
      populateDriveUserSelects();
      setText('advancedVersion', state.version || '--');
      if (!state.analysisJobId) { await loadSavedAnalysis(); }
      if (state.refreshJob && state.refreshJob.state === 'running' && !state.refreshPollTimer) {
        startRefreshPolling(state.refreshJob.jobId);
      }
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
    if (state.refreshBusy) { return; }
    state.refreshBusy = true;
    setRefreshBusy(true);
    try {
      var data;
      try {
        data = await api.post('/api/users/refresh-all', {});
      } catch (e) {
        if (e.code === 'refresh_running' && e.data && e.data.jobId) { data = { jobId: e.data.jobId }; }
        else { throw e; }
      }
      if (!data || !data.jobId) { throw new Error('missing jobId'); }
      startRefreshPolling(data.jobId);
    } catch (e) {
      state.refreshBusy = false;
      setRefreshBusy(false);
      showToast(t('account_refresh_fail', { message: e.message }), true);
    }
  }
  function stopRefreshPolling() {
    if (state.refreshPollTimer) { clearInterval(state.refreshPollTimer); state.refreshPollTimer = null; }
  }
  function startRefreshPolling(jobId) {
    stopRefreshPolling();
    state.refreshBusy = true;
    setRefreshBusy(true);
    var polling = false;
    async function poll() {
      if (polling) { return; }
      polling = true;
      try {
        var job = await api.get('/api/users/refresh-status?jobId=' + encodeURIComponent(jobId));
        state.refreshJob = job;
        renderRefreshJob(job);
        if (job.state === 'done' || job.state === 'failed') {
          stopRefreshPolling();
          state.refreshBusy = false;
          state.lastRefreshJob = job;
          setRefreshBusy(false);
          await loadAll();
          renderRefreshJob(job);
          showToast(t('refresh_done_toast', { ok: job.okCount || 0, failed: job.failedCount || 0 }), (job.failedCount || 0) > 0);
        }
      } catch (e) {
        stopRefreshPolling();
        state.refreshBusy = false;
        setRefreshBusy(false);
        showToast(t('account_refresh_fail', { message: e.message }), true);
      } finally { polling = false; }
    }
    poll();
    state.refreshPollTimer = setInterval(poll, 1000);
  }
  function setupService() {
    var startBtn = byId('startBtn');
    var stopBtn = byId('stopBtn');
    if (startBtn) { startBtn.addEventListener('click', function () { startOrStop(true); }); }
    if (stopBtn) { stopBtn.addEventListener('click', function () { startOrStop(false); }); }
    var refreshAllBtn = byId('refreshAllBtn');
    if (refreshAllBtn) { refreshAllBtn.addEventListener('click', refreshAll); }
    var tokenBannerRefresh = byId('tokenBannerRefresh');
    if (tokenBannerRefresh) { tokenBannerRefresh.addEventListener('click', refreshAll); }
    var tokenBannerClose = byId('tokenBannerClose');
    if (tokenBannerClose) { tokenBannerClose.addEventListener('click', dismissTokenBanner); }
    var autoToggle = byId('autoRefreshToggle');
    var intervalSelect = byId('refreshIntervalSelect');
    if (autoToggle) {
      autoToggle.addEventListener('change', function () {
        var minutes = autoToggle.checked ? (Number(intervalSelect && intervalSelect.value) || 360) : 0;
        if (autoToggle.checked && intervalSelect && Number(intervalSelect.value) <= 0) { intervalSelect.value = '360'; minutes = 360; }
        updateRefreshSettings(minutes);
      });
    }
    if (intervalSelect) {
      intervalSelect.addEventListener('change', function () {
        var minutes = Number(intervalSelect.value) || 0;
        if (minutes > 0 && autoToggle) { autoToggle.checked = true; }
        updateRefreshSettings(minutes);
      });
    }
    var copyLocal = byId('copyLocalBtn');
    if (copyLocal) {
      copyLocal.addEventListener('click', function () { copyText(copyLocal.getAttribute('data-copy') || '', t('service_copied')); });
    }
    var copyLan = byId('copyLanBtn');
    if (copyLan) {
      copyLan.addEventListener('click', function () { copyText(copyLan.getAttribute('data-copy') || '', t('service_copied')); });
    }
  }
  async function updateRefreshSettings(minutes) {
    try {
      var data = await api.post('/api/settings/refresh', { refreshIntervalMinutes: minutes });
      state.refreshSettings = data.settings || {};
      renderRefreshSettings();
      renderStorage();
      showToast(t('refresh_settings_saved'));
    } catch (e) {
      showToast(e.message, true);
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
        syncAnalysisAuto();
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
          setConfigMsg(t('config_export') + ' (' + text.length + ')');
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
          syncAnalysisAuto();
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
    setupWebdavSettings();
  }
  function setupWebdavSettings() {
    var applyBtn = byId('webdavSettingsApplyBtn');
    var resetBtn = byId('webdavSettingsResetBtn');
    var msg = byId('webdavSettingsMsg');
    function showMsg(text, kind) {
      if (!msg) { return; }
      msg.textContent = text || '';
      msg.className = 'inline-msg' + (kind ? ' ' + kind : '');
    }
    async function saveWebdavSettings(payload, confirmTitle, confirmDesc) {
      var ok = await openModal(confirmTitle, confirmDesc, t('common_confirm'));
      if (!ok) { return; }
      if (applyBtn) { applyBtn.disabled = true; }
      if (resetBtn) { resetBtn.disabled = true; }
      showMsg('', '');
      try {
        var data = await api.post('/api/settings/webdav', payload);
        state.webdavSettings = data.settings || state.webdavSettings;
        state.summary = data.summary || state.summary;
        renderWebdavSettings();
        showMsg(t('advanced_webdav_saved'), 'success');
        showToast(t('advanced_webdav_saved'));
      } catch (e) {
        var text = t('advanced_webdav_failed', { message: e.message });
        showMsg(text, 'error');
        showToast(text, true);
      } finally {
        if (applyBtn) { applyBtn.disabled = false; }
        if (resetBtn) { resetBtn.disabled = false; }
      }
    }
    if (applyBtn) {
      applyBtn.addEventListener('click', function () {
        var portInput = byId('webdavPortInput');
        var port = Number(portInput && portInput.value);
        if (!isFinite(port) || Math.floor(port) !== port || port < 1024 || port > 65535 || port === 3000) {
          showMsg(t('advanced_webdav_port_invalid'), 'error');
          return;
        }
        var localToggle = byId('webdavLocalOnlyToggle');
        var policy = byId('passwordPolicySelect');
        saveWebdavSettings({
          webdavPort: port,
          listenMode: localToggle && localToggle.checked ? 'local' : 'lan',
          passwordPolicy: policy ? policy.value : 'compat'
        }, t('advanced_webdav_apply_confirm_title'), t('advanced_webdav_apply_confirm_desc'));
      });
    }
    if (resetBtn) {
      resetBtn.addEventListener('click', function () {
        saveWebdavSettings({
          webdavPort: 1900,
          listenMode: 'lan',
          passwordPolicy: 'compat'
        }, t('advanced_webdav_reset_confirm_title'), t('advanced_webdav_reset_confirm_desc'));
      });
    }
  }
  function renderDiagnostics(data) {
    var pre = byId('diagnosticsLog');
    if (!pre) { return; }
    var rt = data && data.runtime ? data.runtime : {};
    var lines = [];
    lines.push(t('advanced_version') + ': ' + (data && data.version || '--'));
    lines.push('Generated: ' + ((data && data.generatedAt) || '--'));
    lines.push('Node: ' + (rt.node || '--') + ' · ' + (rt.platform || '--') + '/' + (rt.arch || '--'));
    lines.push('Admin: ' + (rt.adminPort || '--') + ' · WebDAV: ' + (rt.webdavRunning ? 'running' : 'stopped') + ' · Users: ' + (rt.userCount || 0));
    if (rt.logFile && rt.logFile.path) { lines.push('Log: ' + rt.logFile.path + ' (' + formatBytes(rt.logFile.size || 0) + ')'); }
    lines.push('');
    lines.push((data && data.logs) || t('advanced_diagnostics_empty'));
    pre.textContent = lines.join('\n');
    state.diagnosticsText = pre.textContent;
  }
  async function loadDiagnostics(silent) {
    var pre = byId('diagnosticsLog');
    var msg = byId('diagnosticsMsg');
    var btn = byId('diagnosticsRefreshBtn');
    if (btn) { btn.disabled = true; }
    try {
      var data = await api.get('/api/diagnostics');
      renderDiagnostics(data);
      state.diagnosticsLoaded = true;
      if (msg) { showInline(msg, ''); }
    } catch (e) {
      if (msg) { showInline(msg, t('advanced_diagnostics_load_failed', { message: e.message }), 'error'); }
      if (!silent) { showToast(t('advanced_diagnostics_load_failed', { message: e.message }), true); }
    } finally {
      if (btn) { btn.disabled = false; }
    }
  }
  async function exportDiagnostics() {
    var msg = byId('diagnosticsMsg');
    var btn = byId('diagnosticsExportBtn');
    if (btn) { btn.disabled = true; }
    try {
      var text = await api.getText('/api/diagnostics/logs/export');
      var host = window.webdavHost;
      if (host && typeof host.saveDiagnosticsFile === 'function') {
        host.saveDiagnosticsFile(text);
        if (msg) { showInline(msg, t('advanced_diagnostics_export_pending'), ''); }
      } else if (downloadTextFile('webdav-diagnostics.log', text)) {
        if (msg) { showInline(msg, t('advanced_diagnostics_export_ok'), 'success'); }
      } else {
        if (msg) { showInline(msg, t('advanced_diagnostics_export_fail', { message: 'download unsupported' }), 'error'); }
      }
    } catch (e) {
      if (msg) { showInline(msg, t('advanced_diagnostics_export_fail', { message: e.message }), 'error'); }
    } finally {
      if (btn) { btn.disabled = false; }
    }
  }
  function applyDiagnosticsExpanded() {
    var pre = byId('diagnosticsLog');
    var btn = byId('diagnosticsLogToggle');
    if (!pre) { return; }
    pre.classList.toggle('hidden', !state.diagnosticsExpanded);
    if (btn) {
      btn.textContent = t(state.diagnosticsExpanded ? 'advanced_diagnostics_hide' : 'advanced_diagnostics_show');
      btn.setAttribute('aria-expanded', state.diagnosticsExpanded ? 'true' : 'false');
    }
  }
  function toggleDiagnosticsLog() {
    state.diagnosticsExpanded = !state.diagnosticsExpanded;
    applyDiagnosticsExpanded();
    if (state.diagnosticsExpanded && !state.diagnosticsLoaded) { loadDiagnostics(true); }
  }
  function setupDiagnostics() {
    var refreshBtn = byId('diagnosticsRefreshBtn');
    if (refreshBtn) { refreshBtn.addEventListener('click', function () { loadDiagnostics(false); }); }
    var exportBtn = byId('diagnosticsExportBtn');
    if (exportBtn) { exportBtn.addEventListener('click', exportDiagnostics); }
    var toggleBtn = byId('diagnosticsLogToggle');
    if (toggleBtn) { toggleBtn.addEventListener('click', toggleDiagnosticsLog); }
    applyDiagnosticsExpanded();
    // 5.3.0: defer diagnostics fetch until expanded/refreshed to trim initial requests
  }
  // 5.3.0: BYO OAuth credentials panel (public build only; hidden when disabled)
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
  function populateDriveUserSelects() {
    var users = state.users || [];
    ['recycleUserSelect', 'searchUserSelect', 'analysisUserSelect', 'favoritesUserSelect', 'foldersUserSelect'].forEach(function (id) {
      var select = byId(id);
      if (!select) { return; }
      var prev = select.value;
      select.textContent = '';
      var allowAll = id === 'searchUserSelect' || id === 'analysisUserSelect' || id === 'favoritesUserSelect' || id === 'foldersUserSelect';
      if (allowAll) {
        var all = document.createElement('option');
        all.value = '';
        all.textContent = t('drive_all_accounts');
        select.appendChild(all);
      }
      if (users.length === 0) {
        var none = document.createElement('option');
        none.value = '';
        none.textContent = t('drive_no_accounts');
        select.appendChild(none);
      } else {
        users.forEach(function (u) {
          var opt = document.createElement('option');
          opt.value = u.username;
          opt.textContent = u.username;
          select.appendChild(opt);
        });
      }
      if (prev && Array.prototype.some.call(select.options, function (o) { return o.value === prev; })) { select.value = prev; }
      else if (!allowAll && users.length > 0) { select.value = users[0].username; }
    });
  }
  function isReadonlyAccount(username) {
    var users = state.users || [];
    for (var i = 0; i < users.length; i += 1) {
      if (users[i] && users[i].username === username) { return users[i].accessMode === 'readonly'; }
    }
    return false;
  }
  function renderRecycle(files) {
    var box = byId('recycleList');
    if (!box) { return; }
    if (Array.isArray(files)) { state.recycleFiles = files; }
    var list = state.recycleFiles || [];
    var username = selectedDriveUser('recycleUserSelect');
    var readonly = isReadonlyAccount(username);
    var pageSize = state.recyclePageSize;
    var pages = Math.max(1, Math.ceil(list.length / pageSize));
    if (state.recyclePage > pages) { state.recyclePage = pages; }
    if (state.recyclePage < 1) { state.recyclePage = 1; }
    box.textContent = '';
    var emptyBtn = byId('recycleEmptyBtn');
    if (emptyBtn) { emptyBtn.disabled = readonly || list.length === 0; }
    if (list.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'result-item';
      empty.textContent = t('drive_recycle_empty_list');
      box.appendChild(empty);
      renderPager(byId('recyclePager'), 1, 0, pageSize, false, function () {});
      return;
    }
    var start = (state.recyclePage - 1) * pageSize;
    list.slice(start, start + pageSize).forEach(function (f) {
      var meta = [formatBytes(f.size), formatDateTime(f.recycledTime || f.editedTime)].filter(Boolean).join(' · ');
      var actions = [];
      if (!readonly) {
        actions.push(smallButton(t('drive_action_restore'), 'btn-secondary', function () { restoreRecycle(username, f.id); }));
        actions.push(smallButton(t('drive_action_delete'), 'btn-danger', function () { deleteRecycle(username, f.id, f.fileName); }));
      }
      box.appendChild(resultRow(f.fileName || f.id, meta, actions, {
        icon: createFileVisual(f, username),
        onOpen: function () { openFilePreview(Object.assign({}, f, { username: username })); }
      }));
    });
    renderPager(byId('recyclePager'), state.recyclePage, list.length, pageSize, false, function (p) {
      state.recyclePage = p;
      renderRecycle(null);
    });
  }
  async function loadRecycle() {
    var username = selectedDriveUser('recycleUserSelect');
    var box = byId('recycleList');
    var msg = byId('recycleMsg');
    var pager = byId('recyclePager');
    if (!username) {
      if (box) { box.textContent = ''; }
      if (pager) { pager.classList.add('hidden'); }
      if (msg) { showInline(msg, t('drive_no_accounts'), 'error'); }
      return;
    }
    if (msg) { showInline(msg, ''); }
    if (box) { box.textContent = t('drive_recycle_loading'); }
    state.recyclePage = 1;
    try {
      var data = await api.get('/api/drive/recycle?username=' + encodeURIComponent(username));
      renderRecycle(data.files || []);
      if (msg && isReadonlyAccount(username)) { showInline(msg, t('drive_readonly_blocked'), 'error'); }
    } catch (e) {
      if (box) { box.textContent = ''; }
      if (pager) { pager.classList.add('hidden'); }
      if (msg) { showInline(msg, t('drive_recycle_load_fail', { message: e.message }), 'error'); }
      showToast(t('drive_recycle_load_fail', { message: e.message }), true);
    }
  }
  function openRecycleModal() {
    populateDriveUserSelects();
    openSheetModal('recycleModal');
    loadRecycle();
  }
  async function restoreRecycle(username, id) {
    try {
      await api.post('/api/drive/recycle/restore', { username: username, ids: [id] });
      showToast(t('drive_recycle_restored'));
      await loadRecycle();
      await loadAll();
    } catch (e) {
      showToast(driveErrorText(e), true);
    }
  }
  async function deleteRecycle(username, id, name) {
    if (isReadonlyAccount(username)) { showToast(t('drive_readonly_blocked'), true); return; }
    var ok = await openModal(
      t('drive_recycle_delete_confirm_title'),
      t('drive_recycle_delete_confirm_desc', { name: name || id }),
      t('drive_action_delete'),
      { requireWord: 'DELETE' }
    );
    if (!ok) { return; }
    try {
      await api.post('/api/drive/recycle/delete', { username: username, ids: [id], confirmWord: 'DELETE' });
      showToast(t('drive_recycle_deleted'));
      await loadRecycle();
    } catch (e) {
      showToast(driveErrorText(e), true);
    }
  }
  async function emptyRecycle() {
    var username = selectedDriveUser('recycleUserSelect');
    if (!username) { showToast(t('drive_no_accounts'), true); return; }
    if (isReadonlyAccount(username)) { showToast(t('drive_readonly_blocked'), true); return; }
    var ok = await openModal(
      t('drive_recycle_empty_confirm_title'),
      t('drive_recycle_empty_confirm_desc', { username: username }),
      t('drive_recycle_empty'),
      { requireWord: 'EMPTY' }
    );
    if (!ok) { return; }
    try {
      await api.post('/api/drive/recycle/empty', { username: username, confirmWord: 'EMPTY' });
      showToast(t('drive_recycle_emptied'));
      await loadRecycle();
    } catch (e) {
      showToast(driveErrorText(e), true);
    }
  }
  function renderSearchPager() {
    renderPager(byId('searchPager'), state.searchPage, state.searchTotal, state.searchPageSize, state.searchHasMore, function (p) {
      runSearch({ page: p });
    });
  }
  function renderFavoritesPager() {
    renderPager(byId('favoritesPager'), state.favoritesPage, state.favoritesTotal, state.favoritesPageSize, state.favoritesHasMore, function (p) {
      loadFavorites(false, p);
    });
  }
  function updateBatchCount() {
    var count = Object.keys(state.searchSelected).filter(function (k) { return !!state.searchSelected[k]; }).length;
    setText('batchSelectedCount', t('drive_batch_selected') + '：' + count);
    updateSelectAllLabel();
    var selected = selectedSearchFiles();
    var readonlyAll = selected.length > 0 && selected.every(function (f) { return isReadonlyAccount(f.username); });
    var flags = {
      batchFavoriteBtn: count === 0,
      batchUnfavoriteBtn: count === 0,
      batchRecycleBtn: count === 0 || readonlyAll,
      batchDeleteBtn: count === 0 || readonlyAll,
      batchDownloadBtn: count === 0
    };
    Object.keys(flags).forEach(function (id) {
      var b = byId(id);
      if (b) { b.disabled = flags[id]; }
    });
  }
  function allSearchSelected() {
    var list = state.searchResults || [];
    return list.length > 0 && list.every(function (f) { return !!state.searchSelected[f.id]; });
  }
  function updateSelectAllLabel() {
    var btn = byId('selectAllBtn');
    if (!btn) { return; }
    btn.disabled = (state.searchResults || []).length === 0;
    btn.textContent = t(allSearchSelected() ? 'drive_select_none' : 'drive_select_all');
  }
  function toggleSelectAll() {
    var list = state.searchResults || [];
    if (list.length === 0) { return; }
    var next = !allSearchSelected();
    list.forEach(function (f) {
      if (next) { state.searchSelected[f.id] = f; }
      else { delete state.searchSelected[f.id]; }
    });
    var box = byId('searchResults');
    if (box) {
      var inputs = box.querySelectorAll('input[type="checkbox"][data-file-id]');
      Array.prototype.forEach.call(inputs, function (input) { input.checked = next; });
    }
    updateBatchCount();
  }
  function renderSearchResults(files) {
    var box = byId('searchResults');
    if (!box) { return; }
    box.textContent = '';
    state.searchResults = files || [];
    updateBatchCount();
    if (state.searchResults.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'result-item';
      empty.textContent = t('drive_search_empty');
      box.appendChild(empty);
      return;
    }
    state.searchResults.forEach(function (f) {
      var row = document.createElement('div');
      row.className = 'result-item';
      var check = document.createElement('label');
      check.className = 'result-check';
      var input = document.createElement('input');
      input.type = 'checkbox';
      input.setAttribute('data-file-id', String(f.id));
      input.checked = !!state.searchSelected[f.id];
      input.addEventListener('change', function () {
        if (input.checked) { state.searchSelected[f.id] = f; }
        else { delete state.searchSelected[f.id]; }
        updateBatchCount();
      });
      var main = document.createElement('div');
      main.className = 'result-main';
      var isFolder = isFolderFile(f);
      var nameRow = document.createElement('div');
      nameRow.className = 'result-name-row';
      nameRow.appendChild(createFileVisual(f, f.username));
      var name = document.createElement('span');
      name.className = 'result-name';
      name.textContent = (f.fileName || f.id) + (isFolder ? '/' : '');
      if (!isFolder) {
        bindPreviewable(name, f.fileName || f.id, function () {
          openFilePreview(Object.assign({}, f, { username: f.username || '' }));
        });
      }
      nameRow.appendChild(name);
      main.appendChild(nameRow);
      if (f.path) {
        var pathEl = document.createElement('span');
        pathEl.className = 'result-path muted small';
        pathEl.textContent = f.path;
        main.appendChild(pathEl);
      }
      var meta = document.createElement('span');
      meta.className = 'muted small';
      var bits = [];
      if (f.username) { bits.push(f.username); }
      if (f.size) { bits.push(formatBytes(f.size)); }
      if (f.editedTime) { bits.push(formatDateTime(f.editedTime)); }
      meta.textContent = bits.join(' · ');
      main.appendChild(meta);
      check.appendChild(input);
      check.appendChild(main);
      row.appendChild(check);
      var actions = document.createElement('div');
      actions.className = 'result-actions';
      if (!isFolder) {
        actions.appendChild(createDownloadButton(f, function () { downloadFileToLocal(f); }));
      }
      actions.appendChild(createFavoriteButton(f, function () { toggleFavorite(f, false); }));
      actions.appendChild(createRecycleButton(function () { recycleSearchEntry(f); }, isReadonlyAccount(f.username)));
      row.appendChild(actions);
      box.appendChild(row);
    });
  }
  async function runSearch(opts) {
    opts = opts || {};
    if (!searchHasFilter()) { showToast(t('drive_search_need_query'), true); return; }
    if (opts.resetPage) { state.searchPage = 1; }
    if (opts.page) { state.searchPage = Math.max(1, Math.floor(Number(opts.page) || 1)); }
    if (opts.resetSelection) { state.searchSelected = {}; }
    var params = new URLSearchParams();
    var username = selectedDriveUser('searchUserSelect');
    if (username) { params.set('username', username); }
    params.set('q', (byId('searchQuery') && byId('searchQuery').value || '').trim());
    params.set('type', (byId('searchType') && byId('searchType').value) || 'all');
    params.set('favorite', byId('searchFavoriteOnly') && byId('searchFavoriteOnly').checked ? '1' : '0');
    params.set('sort', (byId('searchSort') && byId('searchSort').value) || 'editedTime_desc');
    params.set('page', String(state.searchPage));
    params.set('pageSize', String(state.searchPageSize));
    var from = byId('searchFrom') && byId('searchFrom').value;
    var to = byId('searchTo') && byId('searchTo').value;
    if (from) { params.set('from', from); }
    if (to) { params.set('to', to); }
    try {
      var data = await api.get('/api/drive/search?' + params.toString());
      state.searchTotal = Number(data.total);
      if (!isFinite(state.searchTotal)) { state.searchTotal = (data.files || []).length; }
      state.searchHasMore = !!data.hasMore;
      if (state.searchPage > 1 && (data.files || []).length === 0 && state.searchTotal > 0) {
        state.searchPage = Math.max(1, Math.ceil(state.searchTotal / state.searchPageSize));
        return runSearch({ page: state.searchPage });
      }
      renderSearchResults(data.files || []);
      renderSearchPager();
    } catch (e) {
      showToast(t('drive_search_failed', { message: e.message }), true);
    }
  }
  async function toggleFavorite(f, fromFavorites) {
    try {
      await api.post('/api/drive/favorite', { username: f.username, id: f.id, favorite: !f.favorite });
      showToast(t(!f.favorite ? 'drive_favorite_on' : 'drive_favorite_off'));
      if (fromFavorites) {
        await loadFavorites(true, state.favoritesPage);
      } else if (searchHasFilter()) {
        await runSearch({ page: state.searchPage });
      }
    } catch (e) {
      showToast(t('drive_favorite_failed', { message: driveErrorText(e) }), true);
    }
  }
  async function confirmRecycleEntry(username, id) {
    if (!username) { showToast(t('drive_batch_need_selection'), true); return false; }
    if (isReadonlyAccount(username)) { showToast(t('drive_readonly_blocked'), true); return false; }
    var ok = await openModal(
      t('drive_batch_confirm_title'),
      t('drive_batch_confirm_desc', { count: 1, action: t('drive_action_recycle') }),
      t('drive_action_recycle')
    );
    if (!ok) { return false; }
    try {
      var data = await api.post('/api/drive/batch', { username: username, action: 'recycle', ids: [id] });
      if (data && Number(data.okCount) > 0) { showToast(t('drive_recycle_moved')); return true; }
      showToast(t('drive_batch_done', { ok: 0, failed: 1 }), true);
      return false;
    } catch (err) {
      showToast(driveErrorText(err), true);
      return false;
    }
  }
  async function recycleSearchEntry(f) {
    var username = f.username || selectedDriveUser('searchUserSelect');
    var done = await confirmRecycleEntry(username, f.id);
    if (!done) { return; }
    delete state.searchSelected[f.id];
    state.searchResults = (state.searchResults || []).filter(function (x) { return String(x.id) !== String(f.id); });
    state.searchTotal = Math.max(0, (Number(state.searchTotal) || 0) - 1);
    renderSearchResults(state.searchResults);
    renderSearchPager();
  }
  async function recycleFavoriteEntry(f) {
    var username = f.username || selectedDriveUser('favoritesUserSelect');
    var done = await confirmRecycleEntry(username, f.id);
    if (!done) { return; }
    await loadFavorites(true, state.favoritesPage);
  }
  function renderFavorites(files) {
    var box = byId('favoritesList');
    if (!box) { return; }
    box.textContent = '';
    if (!files || files.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'result-item';
      empty.textContent = t('drive_favorites_empty');
      box.appendChild(empty);
      return;
    }
    files.forEach(function (f) {
      var item = Object.assign({}, f, { favorite: true });
      var bits = [];
      if (item.username) { bits.push(item.username); }
      if (item.size) { bits.push(formatBytes(item.size)); }
      if (item.editedTime) { bits.push(formatDateTime(item.editedTime)); }
      var favBtn = createFavoriteButton(item, function () { toggleFavorite(item, true); });
      var favRecycle = createRecycleButton(function () { recycleFavoriteEntry(item); }, isReadonlyAccount(item.username));
      var rowActions = [];
      if (!isFolderFile(item)) {
        rowActions.push(createDownloadButton(item, function () {
          downloadFileToLocal(Object.assign({}, item, { username: item.username || selectedDriveUser('favoritesUserSelect') }));
        }));
      }
      rowActions.push(favBtn, favRecycle);
      box.appendChild(resultRow(item.fileName || item.id, bits.join(' · '), rowActions, {
        icon: createFileVisual(item, item.username),
        path: item.path || '',
        onOpen: function () { openFilePreview(item); }
      }));
    });
  }
  async function loadFavorites(silent, page) {
    var box = byId('favoritesList');
    var msg = byId('favoritesMsg');
    if (!box) { return; }
    if (page) { state.favoritesPage = Math.max(1, Math.floor(Number(page) || 1)); }
    if (msg) { showInline(msg, ''); }
    box.textContent = t('drive_loading');
    try {
      var params = new URLSearchParams();
      params.set('favorite', '1');
      params.set('type', 'all');
      params.set('sort', 'editedTime_desc');
      params.set('page', String(state.favoritesPage));
      params.set('pageSize', String(state.favoritesPageSize));
      var username = selectedDriveUser('favoritesUserSelect');
      if (username) { params.set('username', username); }
      var data = await api.get('/api/drive/search?' + params.toString());
      state.favoritesTotal = Number(data.total);
      if (!isFinite(state.favoritesTotal)) { state.favoritesTotal = (data.files || []).length; }
      state.favoritesHasMore = !!data.hasMore;
      if (state.favoritesPage > 1 && (data.files || []).length === 0 && state.favoritesTotal > 0) {
        state.favoritesPage = Math.max(1, Math.ceil(state.favoritesTotal / state.favoritesPageSize));
        return loadFavorites(silent, state.favoritesPage);
      }
      renderFavorites(data.files || []);
      renderFavoritesPager();
      if (data.errors && data.errors.length && msg) {
        showInline(msg, t('drive_favorites_load_fail', { message: data.errors.map(function (e) { return e.username + ': ' + e.error; }).join('; ') }), 'error');
      }
    } catch (e) {
      box.textContent = '';
      if (msg) { showInline(msg, t('drive_favorites_load_fail', { message: e.message }), 'error'); }
      if (!silent) { showToast(t('drive_favorites_load_fail', { message: e.message }), true); }
    }
  }
  function openFavoritesModal() {
    populateDriveUserSelects();
    var favSel = byId('favoritesUserSelect');
    var searchUser = selectedDriveUser('searchUserSelect');
    if (favSel && searchUser && Array.prototype.some.call(favSel.options, function (o) { return o.value === searchUser; })) {
      favSel.value = searchUser;
    }
    openSheetModal('favoritesModal');
    loadFavorites(false, 1);
  }
  function selectedSearchFiles() {
    var out = [];
    Object.keys(state.searchSelected).forEach(function (id) {
      var value = state.searchSelected[id];
      if (value && typeof value === 'object') { out.push(value); }
    });
    return out;
  }
  async function runBatch(action) {
    var selected = selectedSearchFiles();
    if (selected.length === 0) { showToast(t('drive_batch_need_selection'), true); return; }
    var actionKey = 'drive_batch_' + action;
    if (action === 'unfavorite') { actionKey = 'drive_batch_unfavorite'; }
    var ok;
    if (action === 'delete') {
      ok = await openModal(t('drive_batch_confirm_title'), t('drive_batch_delete_confirm_desc', { count: selected.length }), t('drive_batch_delete'), { requireWord: 'DELETE' });
    } else {
      ok = await openModal(t('drive_batch_confirm_title'), t('drive_batch_confirm_desc', { count: selected.length, action: t(actionKey) }), t('common_confirm'));
    }
    if (!ok) { return; }
    var groups = {};
    selected.forEach(function (f) {
      var key = f.username || '';
      if (!groups[key]) { groups[key] = []; }
      groups[key].push(f.id);
    });
    var totalOk = 0;
    var totalFail = 0;
    try {
      var names = Object.keys(groups);
      for (var i = 0; i < names.length; i += 1) {
        var username = names[i];
        var body = { username: username, action: action, ids: groups[username] };
        if (action === 'delete') { body.confirmWord = 'DELETE'; }
        var data = await api.post('/api/drive/batch', body);
        totalOk += Number(data.okCount) || 0;
        totalFail += Number(data.failedCount) || 0;
      }
      showToast(t('drive_batch_done', { ok: totalOk, failed: totalFail }), totalFail > 0);
      await runSearch({ page: state.searchPage, resetSelection: true });
    } catch (e) {
      showToast(t('drive_batch_failed', { message: driveErrorText(e) }), true);
    }
  }
  function renderAnalysisProgress(job) {
    var wrap = byId('analysisProgress');
    var bar = byId('analysisProgressBar');
    var track = byId('analysisProgressTrack');
    var text = byId('analysisProgressText');
    if (!wrap || !bar || !text) { return; }
    if (!job) { wrap.classList.add('hidden'); return; }
    wrap.classList.remove('hidden');
    var total = Math.max(1, Number(job.total) || 1);
    var done = Math.max(0, Number(job.done) || 0);
    var p = job.progress || {};
    var foldersDone = Math.max(0, Number(p.foldersProcessed) || 0);
    var foldersTotal = Math.max(0, Number(p.foldersDiscovered) || 0);
    var pct = 0;
    if (job.state === 'done') {
      pct = 100;
    } else if (job.state === 'failed') {
      pct = Math.round(Math.min(100, done * 100 / total));
    } else {
      var fraction = foldersTotal > 0 ? Math.min(1, foldersDone / foldersTotal) : 0;
      pct = Math.round(Math.min(99, ((done + fraction) / total) * 100));
    }
    var indeterminate = job.state === 'running' && foldersTotal <= 0;
    if (track) {
      track.classList.toggle('is-indeterminate', indeterminate);
      track.setAttribute('aria-valuenow', String(pct));
    }
    bar.style.width = pct + '%';
    var stateKey = job.state === 'running' ? 'drive_analysis_state_running' : (job.state === 'failed' ? 'drive_analysis_state_failed' : 'drive_analysis_state_done');
    text.textContent = t('drive_analysis_progress', {
      account: job.current || '--',
      files: Number(p.files) || 0,
      folders: Number(p.folders) || 0,
      foldersDone: foldersDone,
      foldersTotal: foldersTotal,
      done: done,
      total: total
    }) + ' · ' + t(stateKey);
  }
  function stopAnalysisPolling() {
    if (state.analysisPollTimer) { clearInterval(state.analysisPollTimer); state.analysisPollTimer = null; }
  }
  function analysisCategoryLabel(key) {
    var k = 'analysis_category_' + key;
    var label = t(k);
    return label === k ? key : label;
  }
  function syncCategorySortButtons() {
    var descBtn = byId('analysisSortDesc');
    var ascBtn = byId('analysisSortAsc');
    var asc = state.categorySort === 'asc';
    if (descBtn) {
      descBtn.classList.toggle('is-active', !asc);
      descBtn.setAttribute('aria-pressed', !asc ? 'true' : 'false');
    }
    if (ascBtn) {
      ascBtn.classList.toggle('is-active', asc);
      ascBtn.setAttribute('aria-pressed', asc ? 'true' : 'false');
    }
  }
  function setCategorySort(mode) {
    state.categorySort = mode === 'asc' ? 'asc' : 'desc';
    if (state.analysisData) {
      renderAnalysisDonut(state.analysisData.categories || [], state.analysisData.totalBytes || 0);
    } else {
      syncCategorySortButtons();
    }
  }
  function renderAnalysisDonut(cats, totalBytes) {
    var box = byId('analysisDonut');
    var section = byId('analysisCategoriesSection');
    if (!box) { return; }
    box.textContent = '';
    var list = (cats || []).slice().sort(function (a, b) {
      var diff = (Number(a.bytes) || 0) - (Number(b.bytes) || 0);
      return state.categorySort === 'asc' ? diff : -diff;
    });
    var total = 0;
    var totalCount = 0;
    list.forEach(function (c) {
      total += Math.max(0, Number(c.bytes) || 0);
      totalCount += Math.max(0, Number(c.count) || 0);
    });
    if (list.length === 0 || total <= 0) {
      if (section) { section.classList.add('hidden'); }
      return;
    }
    if (section) { section.classList.remove('hidden'); }
    syncCategorySortButtons();
    var layout = document.createElement('div');
    layout.className = 'analysis-donut';
    var chart = document.createElement('div');
    chart.className = 'donut-chart';
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 42 42');
    svg.setAttribute('class', 'donut-svg');
    svg.setAttribute('aria-hidden', 'true');
    var track = document.createElementNS(ns, 'circle');
    track.setAttribute('cx', '21');
    track.setAttribute('cy', '21');
    track.setAttribute('r', '15.9155');
    track.setAttribute('class', 'donut-track');
    svg.appendChild(track);
    var center = document.createElement('div');
    center.className = 'donut-center';
    var centerPct = document.createElement('strong');
    var centerLabel = document.createElement('span');
    centerLabel.className = 'donut-center-label';
    var centerMeta = document.createElement('span');
    centerMeta.className = 'donut-center-meta';
    center.appendChild(centerPct);
    center.appendChild(centerLabel);
    center.appendChild(centerMeta);
    chart.appendChild(svg);
    chart.appendChild(center);
    var legend = document.createElement('div');
    legend.className = 'donut-legend';
    var segments = [];
    var legendItems = [];
    var activeIdx = -1;
    function applyActive(idx, pinned) {
      var active = idx >= 0 ? list[idx] : null;
      if (active) {
        var pct = total > 0 ? active.bytes * 100 / total : 0;
        centerPct.textContent = pct.toFixed(1) + '%';
        centerLabel.textContent = analysisCategoryLabel(active.key);
        centerMeta.textContent = formatBytes(active.bytes) + ' · ' + t('drive_analysis_count', { count: active.count });
      } else {
        centerPct.textContent = formatBytes(total);
        centerLabel.textContent = t('drive_analysis_kpi_size');
        centerMeta.textContent = t('drive_analysis_count', { count: totalCount });
      }
      segments.forEach(function (seg, i) { seg.classList.toggle('is-active', i === idx); });
      legendItems.forEach(function (item, i) {
        item.classList.toggle('is-active', i === idx);
        item.setAttribute('aria-pressed', pinned && i === idx ? 'true' : 'false');
      });
    }
    function select(idx) {
      activeIdx = activeIdx === idx ? -1 : idx;
      applyActive(activeIdx, activeIdx >= 0);
    }
    function hover(idx) {
      if (activeIdx < 0) { applyActive(idx, false); }
    }
    function hoverEnd() {
      if (activeIdx < 0) { applyActive(-1, false); }
    }
    var offset = 0;
    list.forEach(function (c, idx) {
      var bytes = Math.max(0, Number(c.bytes) || 0);
      var pct = total > 0 ? bytes * 100 / total : 0;
      var seg = document.createElementNS(ns, 'circle');
      seg.setAttribute('cx', '21');
      seg.setAttribute('cy', '21');
      seg.setAttribute('r', '15.9155');
      seg.setAttribute('pathLength', '100');
      seg.setAttribute('stroke-dasharray', pct.toFixed(2) + ' ' + (100 - pct).toFixed(2));
      seg.setAttribute('stroke-dashoffset', (-offset).toFixed(2));
      seg.setAttribute('class', 'donut-seg cat-' + c.key);
      seg.addEventListener('click', function () { select(idx); });
      seg.addEventListener('mouseenter', function () { hover(idx); });
      seg.addEventListener('mouseleave', hoverEnd);
      svg.appendChild(seg);
      segments.push(seg);
      offset += pct;
      var item = document.createElement('button');
      item.type = 'button';
      item.className = 'donut-legend-item cat-' + c.key;
      item.setAttribute('aria-pressed', 'false');
      var dot = document.createElement('span');
      dot.className = 'donut-dot';
      var name = document.createElement('span');
      name.className = 'donut-legend-name';
      name.textContent = analysisCategoryLabel(c.key);
      var value = document.createElement('span');
      value.className = 'donut-legend-value';
      value.textContent = formatBytes(bytes) + ' · ' + pct.toFixed(1) + '%';
      item.appendChild(dot);
      item.appendChild(name);
      item.appendChild(value);
      item.addEventListener('click', function () { select(idx); });
      item.addEventListener('mouseenter', function () { hover(idx); });
      item.addEventListener('mouseleave', hoverEnd);
      legend.appendChild(item);
      legendItems.push(item);
    });
    layout.appendChild(chart);
    layout.appendChild(legend);
    box.appendChild(layout);
    applyActive(-1, false);
  }
  function renderAnalysis(data) {
    var summaryBox = byId('analysisSummary');
    var prevBuiltAt = state.analysisData && state.analysisData.builtAt;
    state.analysisData = data || null;
    if (!data) { clearAnalysisView(); return; }
    if (prevBuiltAt !== data.builtAt) { state.analysisLargestPage = 1; }
    var cats = data.categories || [];
    var largest = data.largest || [];
    if (summaryBox) {
      summaryBox.textContent = '';
      var head = document.createElement('div');
      head.className = 'analysis-summary-head';
      var title = document.createElement('span');
      title.className = 'result-name analysis-summary-title';
      title.textContent = t('drive_analysis_summary', { files: data.fileCount || 0, folders: data.folderCount || 0, size: formatBytes(data.totalBytes) });
      head.appendChild(title);
      summaryBox.appendChild(head);
      var kpis = document.createElement('div');
      kpis.className = 'analysis-kpi-grid';
      function addKpi(label, value) {
        var tile = document.createElement('div');
        tile.className = 'analysis-kpi';
        var val = document.createElement('strong');
        val.textContent = value;
        var lab = document.createElement('span');
        lab.className = 'muted small';
        lab.textContent = label;
        tile.appendChild(val);
        tile.appendChild(lab);
        kpis.appendChild(tile);
      }
      addKpi(t('drive_analysis_kpi_files'), String(data.fileCount || 0));
      addKpi(t('drive_analysis_kpi_folders'), String(data.folderCount || 0));
      addKpi(t('drive_analysis_kpi_size'), formatBytes(data.totalBytes));
      var accounts = data.accounts || [];
      addKpi(t('drive_analysis_kpi_accounts'), String(accounts.length || (state.users || []).length || 0));
      summaryBox.appendChild(kpis);
      if (accounts.length > 1) {
        var chips = document.createElement('div');
        chips.className = 'analysis-account-chips';
        accounts.forEach(function (a) {
          var chip = document.createElement('span');
          chip.className = 'analysis-account-chip';
          chip.textContent = a.username + ': ' + t('drive_analysis_account_stats', { files: a.fileCount || 0, folders: a.folderCount || 0, size: formatBytes(a.totalBytes) });
          chips.appendChild(chip);
        });
        summaryBox.appendChild(chips);
      }
      if (cats.length === 0 && largest.length === 0) {
        var empty = document.createElement('span');
        empty.className = 'muted small';
        empty.textContent = t('drive_analysis_empty');
        summaryBox.appendChild(empty);
      }
      summaryBox.classList.remove('hidden');
    }
    var resultsBox = byId('analysisResults');
    if (resultsBox) { resultsBox.classList.toggle('has-largest', largest.length > 0); }
    renderAnalysisDonut(cats, data.totalBytes || 0);
    renderAnalysisLargest();
  }
  function renderAnalysisLargest() {
    var analysisUser = (state.analysisData && state.analysisData.username) || selectedDriveUser('analysisUserSelect');
    var largestBox = byId('analysisLargestList');
    var largestSection = byId('analysisLargestSection');
    var pager = byId('analysisLargestPager');
    if (!largestBox) { return; }
    var list = (state.analysisData && state.analysisData.largest) || [];
    var pageSize = state.analysisLargestPageSize;
    var pages = Math.max(1, Math.ceil(list.length / pageSize));
    if (state.analysisLargestPage > pages) { state.analysisLargestPage = pages; }
    if (state.analysisLargestPage < 1) { state.analysisLargestPage = 1; }
    largestBox.textContent = '';
    if (list.length === 0) {
      if (largestSection) { largestSection.classList.add('hidden'); }
      renderPager(pager, 1, 0, pageSize, false, function () {});
      return;
    }
    if (largestSection) { largestSection.classList.remove('hidden'); }
    var start = (state.analysisLargestPage - 1) * pageSize;
    list.slice(start, start + pageSize).forEach(function (f) {
      var fileUser = f.username || analysisUser;
      largestBox.appendChild(resultRow(f.fileName || f.id, formatBytes(f.size), [], {
        icon: createFileVisual(f, fileUser),
        path: f.path || '',
        onOpen: function () { openFilePreview(Object.assign({}, f, { username: fileUser })); }
      }));
    });
    renderPager(pager, state.analysisLargestPage, list.length, pageSize, false, function (p) {
      state.analysisLargestPage = p;
      renderAnalysisLargest();
    });
  }
  function renderAnalysisPath(path) {
    var el = byId('analysisPath');
    if (!el) { return; }
    el.textContent = '';
    var label = document.createElement('span');
    label.textContent = t('drive_analysis_path_label');
    el.appendChild(label);
    var segs = String(path || '/').split('/').filter(Boolean);
    var rootBtn = document.createElement('button');
    rootBtn.type = 'button';
    rootBtn.className = 'path-crumb' + (segs.length === 0 ? ' is-current' : '');
    rootBtn.textContent = '/';
    rootBtn.disabled = segs.length === 0;
    rootBtn.addEventListener('click', function () { loadAnalysisTree('/'); });
    el.appendChild(rootBtn);
    var acc = '';
    segs.forEach(function (seg, idx) {
      acc += '/' + seg;
      var target = acc + '/';
      var isCurrent = idx === segs.length - 1;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'path-crumb' + (isCurrent ? ' is-current' : '');
      btn.textContent = seg;
      btn.title = target;
      btn.disabled = isCurrent;
      btn.addEventListener('click', function () { loadAnalysisTree(target); });
      el.appendChild(btn);
      var sep = document.createElement('span');
      sep.className = 'path-sep';
      sep.setAttribute('aria-hidden', 'true');
      sep.textContent = '/';
      el.appendChild(sep);
    });
  }
  function parentIndexPath(path) {
    var segs = String(path || '/').split('/').filter(Boolean);
    segs.pop();
    return segs.length ? '/' + segs.join('/') + '/' : '/';
  }
  function isTreeEntrySelectable(e) {
    return !!(e && state.treeSelection && String(e.id || '').indexOf('account:') !== 0);
  }
  function treePageEntries() {
    var list = state.treeEntries || [];
    var pageSize = state.treePageSize;
    var pages = Math.max(1, Math.ceil(list.length / pageSize));
    if (state.treePage > pages) { state.treePage = pages; }
    if (state.treePage < 1) { state.treePage = 1; }
    var start = (state.treePage - 1) * pageSize;
    return list.slice(start, start + pageSize);
  }
  function updateFoldersBatchCount() {
    var count = Object.keys(state.treeSelected || {}).length;
    setText('foldersSelectedCount', t('drive_batch_selected') + '：' + count);
    var readonly = isReadonlyAccount(state.treeSelection);
    var pageSelectable = (state.treePageEntries || []).filter(isTreeEntrySelectable);
    var allSelected = pageSelectable.length > 0 && pageSelectable.every(function (e) { return !!state.treeSelected[e.id]; });
    var selBtn = byId('foldersSelectAllBtn');
    if (selBtn) {
      selBtn.disabled = pageSelectable.length === 0;
      selBtn.textContent = t(allSelected ? 'drive_select_none' : 'drive_select_all');
    }
    var flags = {
      foldersBatchFavoriteBtn: count === 0,
      foldersBatchUnfavoriteBtn: count === 0,
      foldersBatchRecycleBtn: count === 0 || readonly,
      foldersBatchDeleteBtn: count === 0 || readonly,
      foldersBatchDownloadBtn: count === 0
    };
    Object.keys(flags).forEach(function (id) {
      var b = byId(id);
      if (b) { b.disabled = flags[id]; }
    });
  }
  function selectedTreeFiles() {
    var out = [];
    Object.keys(state.treeSelected || {}).forEach(function (id) {
      var value = state.treeSelected[id];
      if (value && typeof value === 'object') { out.push(value); }
    });
    return out;
  }
  function toggleTreeSelectAll() {
    var pageSelectable = (state.treePageEntries || []).filter(isTreeEntrySelectable);
    if (pageSelectable.length === 0) { return; }
    var allSelected = pageSelectable.every(function (e) { return !!state.treeSelected[e.id]; });
    pageSelectable.forEach(function (e) {
      if (allSelected) { delete state.treeSelected[e.id]; }
      else { state.treeSelected[e.id] = { id: e.id, username: state.treeSelection, fileName: e.name, mimeType: e.mimeType, favorite: !!e.favorite, type: e.type }; }
    });
    renderAnalysisTree(state.treeData);
  }
  function removeTreeEntries(ids) {
    if (!state.treeData || !Array.isArray(state.treeData.entries)) { return; }
    state.treeData.entries = state.treeData.entries.filter(function (e) { return ids.indexOf(String(e.id)) < 0; });
    ids.forEach(function (id) { delete state.treeSelected[id]; });
    renderAnalysisTree(state.treeData);
  }
  async function toggleTreeFavorite(e) {
    var username = state.treeSelection;
    if (!username) { return; }
    var next = !e.favorite;
    try {
      await api.post('/api/drive/favorite', { username: username, id: e.id, favorite: next });
      e.favorite = next;
      showToast(t(next ? 'drive_favorite_on' : 'drive_favorite_off'));
      renderAnalysisTree(state.treeData);
    } catch (err) {
      showToast(t('drive_favorite_failed', { message: driveErrorText(err) }), true);
    }
  }
  async function recycleTreeEntry(e) {
    var done = await confirmRecycleEntry(state.treeSelection, e.id);
    if (done) { removeTreeEntries([String(e.id)]); }
  }
  async function runTreeBatch(action) {
    var selected = selectedTreeFiles();
    if (selected.length === 0) { showToast(t('drive_batch_need_selection'), true); return; }
    var actionKey = action === 'unfavorite' ? 'drive_batch_unfavorite' : ('drive_batch_' + action);
    var ok;
    if (action === 'delete') {
      ok = await openModal(t('drive_batch_confirm_title'), t('drive_batch_delete_confirm_desc', { count: selected.length }), t('drive_batch_delete'), { requireWord: 'DELETE' });
    } else {
      ok = await openModal(t('drive_batch_confirm_title'), t('drive_batch_confirm_desc', { count: selected.length, action: t(actionKey) }), t('common_confirm'));
    }
    if (!ok) { return; }
    var groups = {};
    selected.forEach(function (f) {
      var key = f.username || '';
      if (!groups[key]) { groups[key] = []; }
      groups[key].push(f.id);
    });
    var totalOk = 0;
    var totalFail = 0;
    var doneIds = [];
    try {
      var names = Object.keys(groups);
      for (var i = 0; i < names.length; i += 1) {
        var username = names[i];
        var body = { username: username, action: action, ids: groups[username] };
        if (action === 'delete') { body.confirmWord = 'DELETE'; }
        var data = await api.post('/api/drive/batch', body);
        totalOk += Number(data.okCount) || 0;
        totalFail += Number(data.failedCount) || 0;
        (data.results || []).forEach(function (r) { if (r && r.ok) { doneIds.push(String(r.id)); } });
      }
      showToast(t('drive_batch_done', { ok: totalOk, failed: totalFail }), totalFail > 0);
      if (action === 'favorite' || action === 'unfavorite') {
        var nextFav = action === 'favorite';
        selected.forEach(function (f) {
          (state.treeEntries || []).forEach(function (entry) {
            if (String(entry.id) === String(f.id)) { entry.favorite = nextFav; }
          });
        });
        state.treeSelected = {};
        renderAnalysisTree(state.treeData);
      } else {
        removeTreeEntries(doneIds);
      }
    } catch (err) {
      showToast(driveErrorText(err), true);
    }
  }
  function renderAnalysisTree(data) {
    var box = byId('analysisTree');
    var nav = byId('analysisIndexNav');
    var pathEl = byId('analysisPath');
    var upBtn = byId('analysisUpBtn');
    var section = byId('analysisTreeSection');
    var card = byId('folderTreeCard');
    var bar = byId('foldersBatchBar');
    if (!box || !data) { return; }
    state.treeData = data;
    state.treeEntries = data.entries || [];
    state.treeSelection = data.selection || '';
    box.textContent = '';
    if (card) { card.classList.remove('is-empty'); }
    if (section) { section.classList.remove('hidden'); }
    state.analysisPath = data.path || '/';
    state.analysisMultiAccount = !!data.multiAccount;
    if (nav) { nav.classList.remove('hidden'); }
    if (pathEl) { renderAnalysisPath(state.analysisPath); }
    if (upBtn) { upBtn.disabled = state.analysisPath === '/'; }
    var present = {};
    (state.treeEntries || []).forEach(function (e) { present[e.id] = true; });
    Object.keys(state.treeSelected || {}).forEach(function (id) { if (!present[id]) { delete state.treeSelected[id]; } });
    var pageEntries = treePageEntries();
    state.treePageEntries = pageEntries;
    var selectableCount = (state.treeEntries || []).filter(isTreeEntrySelectable).length;
    if (bar) { bar.classList.toggle('hidden', selectableCount === 0); }
    updateFoldersBatchCount();
    if (state.treeEntries.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'result-item';
      empty.textContent = t('drive_analysis_index_empty');
      box.appendChild(empty);
      renderPager(byId('analysisTreePager'), 1, 0, state.treePageSize, false, function () {});
      return;
    }
    pageEntries.forEach(function (e) {
      var isFolder = e.type === 'folder';
      var selectable = isTreeEntrySelectable(e);
      var row = document.createElement('div');
      row.className = 'result-item' + (isFolder ? ' index-folder' : '');
      var wrap = document.createElement('div');
      wrap.className = 'result-check';
      if (selectable) {
        var check = document.createElement('label');
        check.className = 'tree-check';
        var input = document.createElement('input');
        input.type = 'checkbox';
        input.setAttribute('data-tree-id', String(e.id));
        input.checked = !!state.treeSelected[e.id];
        input.addEventListener('change', function () {
          if (input.checked) {
            state.treeSelected[e.id] = { id: e.id, username: state.treeSelection, fileName: e.name, mimeType: e.mimeType, favorite: !!e.favorite, type: e.type };
          } else {
            delete state.treeSelected[e.id];
          }
          updateFoldersBatchCount();
        });
        check.appendChild(input);
        wrap.appendChild(check);
      }
      var main = document.createElement('div');
      main.className = 'result-main';
      var nameRow = document.createElement('div');
      nameRow.className = 'result-name-row';
      nameRow.appendChild(createFileVisual({ id: e.id, fileName: e.name, mimeType: e.mimeType, type: e.type }, state.treeSelection));
      var name = document.createElement('span');
      name.className = 'result-name';
      name.textContent = (e.name || e.id) + (isFolder ? '/' : '');
      if (!isFolder) {
        bindPreviewable(name, e.name || e.id, function () {
          openFilePreview({ id: e.id, fileName: e.name, mimeType: e.mimeType, size: e.size, username: state.treeSelection });
        });
      }
      nameRow.appendChild(name);
      main.appendChild(nameRow);
      var meta = document.createElement('span');
      meta.className = 'muted small';
      meta.textContent = isFolder ? t('drive_analysis_folder_meta', { count: e.childCount || 0 }) : formatBytes(e.size);
      main.appendChild(meta);
      wrap.appendChild(main);
      row.appendChild(wrap);
      var actions = document.createElement('div');
      actions.className = 'result-actions';
      if (!isFolder) {
        actions.appendChild(createDownloadButton({ id: e.id, username: state.treeSelection, fileName: e.name, mimeType: e.mimeType, size: e.size }, function () {
          downloadFileToLocal({ id: e.id, username: state.treeSelection, fileName: e.name, mimeType: e.mimeType, size: e.size });
        }));
      }
      if (selectable) {
        var favItem = { id: e.id, username: state.treeSelection, favorite: !!e.favorite, fileName: e.name, mimeType: e.mimeType };
        actions.appendChild(createFavoriteButton(favItem, function () { toggleTreeFavorite(e); }));
        actions.appendChild(createRecycleButton(function () { recycleTreeEntry(e); }, isReadonlyAccount(state.treeSelection)));
      }
      row.appendChild(actions);
      if (isFolder) {
        row.addEventListener('click', function (ev) {
          if (ev && ev.target && ev.target.closest && ev.target.closest('button, input, label, a')) { return; }
          loadAnalysisTree(e.path);
        });
      }
      box.appendChild(row);
    });
    renderPager(byId('analysisTreePager'), state.treePage, state.treeEntries.length, state.treePageSize, false, function (p) {
      state.treePage = p;
      renderAnalysisTree(state.treeData);
    });
  }
  async function loadAnalysisTree(path, silent) {
    var username = selectedDriveUser('foldersUserSelect');
    var box = byId('analysisTree');
    var targetPath = path || '/';
    if (targetPath !== state.analysisPath) {
      state.treePage = 1;
      state.treeSelected = {};
    }
    if (box && !silent) { box.textContent = t('drive_analysis_loading_tree'); }
    try {
      var data = await api.get('/api/drive/storage-analysis/index/tree?username=' + encodeURIComponent(username) + '&path=' + encodeURIComponent(targetPath));
      renderAnalysisTree(data);
      return true;
    } catch (e) {
      if (box && !silent) { box.textContent = ''; }
      if (!silent) { showToast(t('drive_analysis_tree_failed', { message: e.message }), true); }
      return false;
    }
  }
  function clearAnalysisView() {
    var summary = byId('analysisSummary');
    var categories = byId('analysisCategoriesSection');
    var donut = byId('analysisDonut');
    var tree = byId('analysisTree');
    var nav = byId('analysisIndexNav');
    var treeSection = byId('analysisTreeSection');
    var treeCard = byId('folderTreeCard');
    var treePager = byId('analysisTreePager');
    var foldersBar = byId('foldersBatchBar');
    var largest = byId('analysisLargestList');
    var largestSection = byId('analysisLargestSection');
    var largestPager = byId('analysisLargestPager');
    if (summary) { summary.textContent = ''; summary.classList.add('hidden'); }
    if (categories) { categories.classList.add('hidden'); }
    if (donut) { donut.textContent = ''; }
    if (tree) { tree.textContent = ''; }
    if (nav) { nav.classList.add('hidden'); }
    if (treeSection) { treeSection.classList.add('hidden'); }
    if (treePager) { treePager.textContent = ''; treePager.classList.add('hidden'); }
    if (foldersBar) { foldersBar.classList.add('hidden'); }
    if (treeCard) { treeCard.classList.add('is-empty'); }
    if (largest) { largest.textContent = ''; }
    if (largestSection) { largestSection.classList.add('hidden'); }
    if (largestPager) { largestPager.textContent = ''; largestPager.classList.add('hidden'); }
    state.analysisData = null;
    state.analysisLargestPage = 1;
    state.treeData = null;
    state.treeEntries = [];
    state.treePageEntries = [];
    state.treeSelected = {};
    renderAnalysisProgress(null);
  }
  function renderAnalysisAutoInfo(auto, builtAt) {
    var el = byId('analysisAutoInfo');
    if (!el) { return; }
    if (!auto || !auto.enabled) { el.textContent = ''; return; }
    if (auto.running || auto.pending) { el.textContent = t('drive_analysis_auto_running'); return; }
    if (auto.lastError) { el.textContent = t('drive_analysis_auto_failed', { message: auto.lastError }); return; }
    var at = auto.lastSuccessAt || builtAt || '';
    el.textContent = at ? t('drive_analysis_auto_updated', { time: formatDateTime(at) }) : t('drive_analysis_auto_waiting');
  }
  async function loadSavedAnalysis(opts) {
    opts = opts || {};
    if (!state.features || !state.features.storageAnalysis) { clearAnalysisView(); return; }
    if (state.analysisJobId) { return; }
    if (state.analysisLoading) { return; }
    var username = selectedDriveUser('analysisUserSelect');
    if ((state.users || []).length === 0) { clearAnalysisView(); return; }
    state.analysisLoading = true;
    try {
      var data = await api.get('/api/drive/storage-analysis/index?username=' + encodeURIComponent(username));
      if (data && data.autoUpdate) { state.analysisAutoInfo = data.autoUpdate; }
      renderAnalysisAutoInfo(data && data.autoUpdate, data && data.result && data.result.builtAt);
      if (data && data.ready && data.result) {
        if (opts.auto && state.analysisData && state.analysisData.builtAt === data.result.builtAt) {
          return;
        }
        renderAnalysis(data.result);
        var currentPath = state.analysisPath || '/';
        var ok = await loadAnalysisTree(currentPath, true);
        if (!ok && currentPath !== '/') { await loadAnalysisTree('/', true); }
      } else if (!opts.auto) {
        clearAnalysisView();
        renderAnalysisAutoInfo(data && data.autoUpdate, '');
      }
    } catch (e) {
      if (!opts.auto) { clearAnalysisView(); }
    } finally {
      state.analysisLoading = false;
    }
  }
  async function syncAnalysisAuto() {
    if (!indexPanelsVisible()) { return; }
    if (!state.features || !state.features.storageAnalysis) { return; }
    if (state.analysisJobId) { return; }
    try {
      var data = await api.get('/api/drive/storage-analysis/index-status');
      if (data && data.autoUpdate) {
        state.analysisAutoInfo = data.autoUpdate;
        renderAnalysisAutoInfo(data.autoUpdate, state.analysisData && state.analysisData.builtAt);
      }
      var job = data && data.job;
      if (job && job.state === 'running') {
        state.analysisSeenJobId = job.jobId;
        renderAnalysisProgress(job);
        return;
      }
      if (job && job.jobId && job.state === 'done' && state.analysisSeenJobId !== job.jobId) {
        state.analysisSeenJobId = job.jobId;
        renderAnalysisProgress(null);
        await loadSavedAnalysis({ auto: true });
        return;
      }
      if (job && job.jobId && job.state === 'failed' && state.analysisSeenJobId !== job.jobId) {
        state.analysisSeenJobId = job.jobId;
        renderAnalysisProgress(null);
        if (job.auto) { showToast(t('drive_analysis_auto_failed', { message: job.error || 'failed' }), true); }
        return;
      }
      await loadSavedAnalysis({ auto: true });
    } catch (e) { /* ignore auto refresh errors */ }
  }
  function startAnalysisAutoWatch() {
    if (state.analysisAutoTimer) { return; }
    state.analysisAutoTimer = setInterval(syncAnalysisAuto, 3000);
    syncAnalysisAuto();
  }
  function stopAnalysisAutoWatch() {
    if (state.analysisAutoTimer) { clearInterval(state.analysisAutoTimer); state.analysisAutoTimer = null; }
  }
  function startAnalysisPolling(jobId) {
    stopAnalysisPolling();
    state.analysisJobId = jobId;
    state.analysisSeenJobId = jobId;
    var polling = false;
    async function poll() {
      if (polling) { return; }
      polling = true;
      try {
        var job = await api.get('/api/drive/storage-analysis/index-status?jobId=' + encodeURIComponent(jobId));
        renderAnalysisProgress(job);
        if (job.state === 'done' || job.state === 'failed') {
          stopAnalysisPolling();
          state.analysisJobId = '';
          if (job.state === 'done') {
            renderAnalysis(job.result || {});
            await loadAnalysisTree('/', true);
            showToast(t('drive_analysis_done'));
          } else {
            showToast(t('drive_analysis_failed', { message: job.error || 'failed' }), true);
          }
        }
      } catch (e) {
        stopAnalysisPolling();
        state.analysisJobId = '';
        showToast(t('drive_analysis_failed', { message: e.message }), true);
      } finally { polling = false; }
    }
    poll();
    state.analysisPollTimer = setInterval(poll, 600);
  }
  async function runAnalysis() {
    if ((state.users || []).length === 0) { showToast(t('drive_no_accounts'), true); return; }
    var username = selectedDriveUser('analysisUserSelect');
    clearAnalysisView();
    renderAnalysisProgress({ state: 'running', total: 1, done: 0, current: username || t('drive_all_accounts'), progress: {} });
    try {
      var data;
      try {
        data = await api.post('/api/drive/storage-analysis/index', { username: username });
      } catch (e) {
        if (e.code === 'index_running' && e.data && e.data.jobId) { data = { jobId: e.data.jobId }; }
        else { throw e; }
      }
      if (!data || !data.jobId) { throw new Error('missing jobId'); }
      startAnalysisPolling(data.jobId);
    } catch (e) {
      renderAnalysisProgress(null);
      showToast(t('drive_analysis_failed', { message: e.message }), true);
    }
  }
  function setupDriveTools() {
    var tabs = byId('driveTabs');
    if (!tabs) { return; }
    var buttons = tabs.querySelectorAll('[data-drive-tab]');
    var panels = { analysis: byId('analysisPanel'), folders: byId('foldersPanel'), search: byId('searchPanel') };
    function activate(name) {
      if (!panels[name]) { name = 'analysis'; }
      tabs.setAttribute('data-active', name);
      Array.prototype.forEach.call(buttons, function (b) {
        var on = b.getAttribute('data-drive-tab') === name;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      Object.keys(panels).forEach(function (k) { if (panels[k]) { panels[k].classList.toggle('hidden', k !== name); } });
      if (name === 'analysis' || name === 'folders') {
        startAnalysisAutoWatch();
        if (name === 'analysis') {
          if (!state.analysisJobId && !state.analysisData) { loadSavedAnalysis({ auto: true }); }
        } else {
          loadAnalysisTree(state.analysisPath || '/', true).then(function (ok) {
            if (!ok && state.analysisPath !== '/') {
              state.analysisPath = '/';
              state.treePage = 1;
              loadAnalysisTree('/', true);
            }
          });
        }
      } else {
        stopAnalysisAutoWatch();
      }
    }
    Array.prototype.forEach.call(buttons, function (b) {
      b.addEventListener('click', function () { activate(b.getAttribute('data-drive-tab')); });
    });
    activate(tabs.getAttribute('data-active') || 'analysis');
    var recycleOpenBtn = byId('recycleOpenBtn');
    if (recycleOpenBtn) { recycleOpenBtn.addEventListener('click', openRecycleModal); }
    var loadBtn = byId('recycleLoadBtn');
    if (loadBtn) { loadBtn.addEventListener('click', loadRecycle); }
    var emptyBtn = byId('recycleEmptyBtn');
    if (emptyBtn) { emptyBtn.addEventListener('click', emptyRecycle); }
    var recycleSel = byId('recycleUserSelect');
    if (recycleSel) { recycleSel.addEventListener('change', loadRecycle); }
    var searchBtn = byId('searchBtn');
    if (searchBtn) { searchBtn.addEventListener('click', function () { runSearch({ resetPage: true, resetSelection: true }); }); }
    var selectAllBtn = byId('selectAllBtn');
    if (selectAllBtn) { selectAllBtn.addEventListener('click', toggleSelectAll); }
    var favBtn = byId('favoritesBtn');
    if (favBtn) { favBtn.addEventListener('click', openFavoritesModal); }
    var favRefresh = byId('favoritesRefreshBtn');
    if (favRefresh) { favRefresh.addEventListener('click', function () { loadFavorites(false, state.favoritesPage); }); }
    var favSel = byId('favoritesUserSelect');
    if (favSel) { favSel.addEventListener('change', function () { loadFavorites(false, 1); }); }
    var q = byId('searchQuery');
    if (q) {
      q.addEventListener('input', function () {
        if (searchDebounceTimer) { clearTimeout(searchDebounceTimer); }
        searchDebounceTimer = setTimeout(function () {
          if (searchHasFilter()) { runSearch({ resetPage: true, resetSelection: true }); }
        }, 300);
      });
    }
    ['searchType', 'searchSort', 'searchFrom', 'searchTo'].forEach(function (id) {
      var el = byId(id);
      if (el) { el.addEventListener('change', function () { if (searchHasFilter()) { runSearch({ resetPage: true, resetSelection: true }); } }); }
    });
    var favOnly = byId('searchFavoriteOnly');
    if (favOnly) { favOnly.addEventListener('change', function () { if (searchHasFilter()) { runSearch({ resetPage: true, resetSelection: true }); } }); }
    var batchMap = { batchFavoriteBtn: 'favorite', batchUnfavoriteBtn: 'unfavorite', batchRecycleBtn: 'recycle', batchDeleteBtn: 'delete' };
    Object.keys(batchMap).forEach(function (id) {
      var el = byId(id);
      if (el) { el.addEventListener('click', function () { runBatch(batchMap[id]); }); }
    });
    var batchDownloadBtn = byId('batchDownloadBtn');
    if (batchDownloadBtn) {
      batchDownloadBtn.addEventListener('click', function () { downloadFilesBatch(selectedSearchFiles(), batchDownloadBtn); });
    }
    var runBtn = byId('analysisRunBtn');
    if (runBtn) { runBtn.addEventListener('click', runAnalysis); }
    var sortDescBtn = byId('analysisSortDesc');
    if (sortDescBtn) { sortDescBtn.addEventListener('click', function () { setCategorySort('desc'); }); }
    var sortAscBtn = byId('analysisSortAsc');
    if (sortAscBtn) { sortAscBtn.addEventListener('click', function () { setCategorySort('asc'); }); }
    var upBtn = byId('analysisUpBtn');
    if (upBtn) { upBtn.addEventListener('click', function () { loadAnalysisTree(parentIndexPath(state.analysisPath)); }); }
    var analysisSel = byId('analysisUserSelect');
    if (analysisSel) {
      analysisSel.addEventListener('change', function () {
        clearAnalysisView();
        loadSavedAnalysis({ auto: true });
      });
    }
    var foldersSel = byId('foldersUserSelect');
    if (foldersSel) {
      foldersSel.addEventListener('change', function () {
        state.analysisPath = '/';
        state.treePage = 1;
        state.treeSelected = {};
        loadAnalysisTree('/', false);
      });
    }
    var foldersRefresh = byId('foldersRefreshBtn');
    if (foldersRefresh) { foldersRefresh.addEventListener('click', function () { loadAnalysisTree(state.analysisPath || '/', false); }); }
    var foldersSelectAll = byId('foldersSelectAllBtn');
    if (foldersSelectAll) { foldersSelectAll.addEventListener('click', toggleTreeSelectAll); }
    var treeBatchMap = { foldersBatchFavoriteBtn: 'favorite', foldersBatchUnfavoriteBtn: 'unfavorite', foldersBatchRecycleBtn: 'recycle', foldersBatchDeleteBtn: 'delete' };
    Object.keys(treeBatchMap).forEach(function (id) {
      var el = byId(id);
      if (el) { el.addEventListener('click', function () { runTreeBatch(treeBatchMap[id]); }); }
    });
    var foldersBatchDownloadBtn = byId('foldersBatchDownloadBtn');
    if (foldersBatchDownloadBtn) {
      foldersBatchDownloadBtn.addEventListener('click', function () { downloadFilesBatch(selectedTreeFiles(), foldersBatchDownloadBtn); });
    }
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

  function setupLogout() {
    var btn = byId('logoutBtn');
    if (!btn) { return; }
    btn.addEventListener('click', async function () {
      try { await api.post('/api/logout', {}); } catch (e) { /* ignore */ }
      window.location.href = '/login';
    });
  }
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

  async function initAdmin() {
    try {
      dict = await api.get('/api/i18n?lang=' + encodeURIComponent(lang));
    } catch (e) {
      dict = {};
    }
    bindLanguageSwitch('adminLangSwitch');
    setupModal();
    setupOAuthChoiceModal();
    setupSheetModals();
    setupTabs();
    setupCardControls();
    setupService();
    setupDriveTools();
    setupAddAccount();
    setupConfig();
    setupAdvanced();
    setupDiagnostics();
    setupByoCredentials();
    setupStorageModeStatus();
    setupAbout();
    setupLogout();
    await loadAll();
    await applyOAuthCodeFromCallback();
  }

  /** 4.2.10: after OAuth returns to the admin page, fetch the one-time code (held in server memory) and fill it in */
  async function applyOAuthCodeFromCallback() {
    var msg = byId('addMsg');
    var input = byId('authCode');
    if (!input) { return; }
    var code = '';
    var errKind = '';
    try {
      var resp = await api.post('/api/oauth/pending', {});
      if (resp && resp.code) { code = resp.code; }
      else if (resp && resp.error) { errKind = resp.error; }
    } catch (e) {
      // no pending result or not logged in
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

  // ===== 5.2.0: file click preview / download / open with external app =====
  var PREVIEW_TEXT_LIMIT = 512 * 1024;
  var previewState = { file: null };
  var previewSeq = 0;

  function previewKind(mimeType, fileName) {
    var m = String(mimeType || '').toLowerCase();
    var n = String(fileName || '').toLowerCase();
    var dot = n.lastIndexOf('.');
    var ext = dot > 0 ? n.slice(dot + 1) : '';
    if (m.indexOf('image/') === 0 || ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'svg'].indexOf(ext) >= 0) { return 'image'; }
    if (m.indexOf('video/') === 0 || ['mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi'].indexOf(ext) >= 0) { return 'video'; }
    if (m.indexOf('audio/') === 0 || ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac'].indexOf(ext) >= 0) { return 'audio'; }
    if (m === 'application/pdf' || ext === 'pdf') { return 'pdf'; }
    if (ext === 'docx' || ext === 'docm' || m.indexOf('wordprocessingml') >= 0) { return 'word'; }
    if (ext === 'xlsx' || ext === 'xlsm' || m.indexOf('spreadsheetml') >= 0) { return 'sheet'; }
    if (ext === 'pptx' || ext === 'pptm' || m.indexOf('presentationml') >= 0) { return 'slides'; }
    if (['doc', 'dot', 'xls', 'xlt', 'ppt', 'pot'].indexOf(ext) >= 0 || m === 'application/msword' || m === 'application/vnd.ms-excel' || m === 'application/vnd.ms-powerpoint') { return 'office_legacy'; }
    if (m.indexOf('text/') === 0 || ['txt', 'md', 'markdown', 'csv', 'tsv', 'log', 'json', 'xml', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'css', 'scss', 'less', 'html', 'htm', 'vue', 'ets', 'sh', 'bash', 'bat', 'py', 'rb', 'php', 'go', 'rs', 'c', 'h', 'cc', 'cpp', 'hpp', 'java', 'kt', 'gradle', 'sql', 'srt', 'vtt', 'diff', 'patch'].indexOf(ext) >= 0) { return 'text'; }
    return 'other';
  }
  function contentUrl(file, disposition) {
    var f = file || {};
    var name = f.fileName || f.name || f.id || '';
    return '/api/drive/content?username=' + encodeURIComponent(String(f.username || '')) +
      '&fileId=' + encodeURIComponent(String(f.id || '')) +
      '&name=' + encodeURIComponent(String(name)) +
      '&disposition=' + (disposition === 'attachment' ? 'attachment' : 'inline');
  }
  function previewInfo(file) {
    var f = file || {};
    return {
      id: String(f.id || ''),
      fileName: String(f.fileName || f.name || f.id || ''),
      mimeType: String(f.mimeType || ''),
      size: Number(f.size) || 0,
      username: resolvePreviewUsername(f.username)
    };
  }
  function resolvePreviewUsername(username) {
    var name = String(username || '');
    if (name) { return name; }
    var users = (state && Array.isArray(state.users)) ? state.users : [];
    if (users.length === 1) { return String(users[0].username || ''); }
    return '';
  }
  function setPreviewBodyMessage(text) {
    var body = byId('filePreviewBody');
    if (!body) { return; }
    body.textContent = '';
    var el = document.createElement('div');
    el.className = 'preview-fallback muted';
    el.textContent = text;
    body.appendChild(el);
  }
  function getPreviewOverlay() {
    var modal = byId('filePreviewModal');
    if (modal) { return modal; }
    modal = document.createElement('div');
    modal.id = 'filePreviewModal';
    modal.className = 'modal preview-modal hidden';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    var card = document.createElement('div');
    card.className = 'modal-card preview-card';
    var head = document.createElement('div');
    head.className = 'modal-head preview-head';
    var info = document.createElement('div');
    info.className = 'preview-head-info';
    var title = document.createElement('div');
    title.id = 'filePreviewTitle';
    title.className = 'preview-title';
    var meta = document.createElement('div');
    meta.id = 'filePreviewMeta';
    meta.className = 'preview-meta muted small';
    info.appendChild(title);
    info.appendChild(meta);
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.id = 'filePreviewClose';
    closeBtn.className = 'btn btn-ghost btn-small';
    closeBtn.addEventListener('click', function () { closeFilePreview(); });
    head.appendChild(info);
    head.appendChild(closeBtn);
    var body = document.createElement('div');
    body.id = 'filePreviewBody';
    body.className = 'preview-body';
    var actions = document.createElement('div');
    actions.className = 'modal-actions preview-actions';
    var dl = document.createElement('button');
    dl.type = 'button';
    dl.id = 'filePreviewDownload';
    dl.className = 'btn btn-secondary btn-small';
    dl.addEventListener('click', function () { downloadPreviewFile(previewState.file); });
    var ext = document.createElement('button');
    ext.type = 'button';
    ext.id = 'filePreviewOpenExternal';
    ext.className = 'btn btn-secondary btn-small';
    ext.addEventListener('click', function () { openPreviewExternal(previewState.file); });
    actions.appendChild(dl);
    actions.appendChild(ext);
    card.appendChild(head);
    card.appendChild(body);
    card.appendChild(actions);
    modal.appendChild(card);
    document.body.appendChild(modal);
    modal.addEventListener('click', function (ev) { if (ev.target === modal) { closeFilePreview(); } });
    modal.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') { ev.preventDefault(); closeFilePreview(); } });
    return modal;
  }
  function officeEl(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) { el.className = cls; }
    if (text !== undefined && text !== null) { el.textContent = String(text); }
    return el;
  }
  function appendOfficeTable(container, rows) {
    if (!Array.isArray(rows) || rows.length === 0) { return; }
    var table = officeEl('table', 'office-table');
    var tbody = document.createElement('tbody');
    rows.forEach(function (row) {
      if (!Array.isArray(row)) { return; }
      var tr = document.createElement('tr');
      row.forEach(function (cell) {
        tr.appendChild(officeEl('td', '', cell === undefined || cell === null ? '' : String(cell)));
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    container.appendChild(table);
  }
  function renderOfficeWord(container, data) {
    var blocks = Array.isArray(data && data.blocks) ? data.blocks : [];
    if (blocks.length === 0) {
      container.appendChild(officeEl('div', 'preview-fallback muted', t('drive_preview_office_empty')));
      return;
    }
    blocks.forEach(function (b) {
      if (!b) { return; }
      if (b.t === 'table') { appendOfficeTable(container, b.rows); return; }
      var style = Number(b.style) || 0;
      container.appendChild(officeEl('p', 'office-para' + (style > 0 ? ' office-h' + Math.min(style, 3) : ''), b.text || ''));
    });
  }
  function renderOfficeSheets(container, data) {
    var sheets = Array.isArray(data && data.sheets) ? data.sheets : [];
    if (sheets.length === 0) {
      container.appendChild(officeEl('div', 'preview-fallback muted', t('drive_preview_office_empty')));
      return;
    }
    sheets.forEach(function (sheet) {
      var sec = officeEl('section', 'office-sheet');
      sec.appendChild(officeEl('div', 'office-sheet-name', sheet && sheet.name ? sheet.name : ''));
      var rows = sheet && Array.isArray(sheet.rows) ? sheet.rows : [];
      if (rows.length === 0) {
        sec.appendChild(officeEl('div', 'office-empty muted small', t('drive_preview_office_empty')));
      } else {
        appendOfficeTable(sec, rows);
      }
      container.appendChild(sec);
    });
  }
  function renderOfficeSlides(container, data) {
    var slides = Array.isArray(data && data.slides) ? data.slides : [];
    if (slides.length === 0) {
      container.appendChild(officeEl('div', 'preview-fallback muted', t('drive_preview_office_empty')));
      return;
    }
    slides.forEach(function (slide, idx) {
      var sec = officeEl('section', 'office-slide');
      var num = slide && slide.index ? slide.index : (idx + 1);
      sec.appendChild(officeEl('div', 'office-slide-index muted small', t('drive_preview_slide_label', { n: num })));
      var lines = slide && Array.isArray(slide.lines) ? slide.lines : [];
      if (lines.length === 0) {
        sec.appendChild(officeEl('div', 'office-empty muted small', t('drive_preview_office_empty')));
      } else {
        lines.forEach(function (line) { sec.appendChild(officeEl('p', 'office-slide-line', line)); });
      }
      container.appendChild(sec);
    });
  }
  function renderOfficePreview(f, kind, seq) {
    setPreviewBodyMessage(t('drive_preview_loading'));
    var url = '/api/drive/office?username=' + encodeURIComponent(String(f.username || '')) +
      '&fileId=' + encodeURIComponent(String(f.id || '')) +
      '&name=' + encodeURIComponent(String(f.fileName || ''));
    api.get(url).then(function (data) {
      if (seq !== previewSeq) { return; }
      var body = byId('filePreviewBody');
      if (!body) { return; }
      body.textContent = '';
      var wrap = officeEl('div', 'office-preview office-' + kind);
      if (kind === 'word') { renderOfficeWord(wrap, data); }
      else if (kind === 'sheet') { renderOfficeSheets(wrap, data); }
      else { renderOfficeSlides(wrap, data); }
      if (data && data.truncated) {
        wrap.appendChild(officeEl('div', 'office-truncated muted small', t('drive_preview_truncated')));
      }
      body.appendChild(wrap);
    }).catch(function (err) {
      if (seq !== previewSeq) { return; }
      if (err && err.code === 'office_too_large') {
        setPreviewBodyMessage(t('drive_preview_too_large', { size: formatBytes(f.size) }));
        return;
      }
      setPreviewBodyMessage(t('drive_preview_office_failed', { message: err && err.message ? err.message : '' }));
    });
  }
  function openFilePreview(file) {
    var f = previewInfo(file);
    if (!f.id) { return; }
    previewSeq += 1;
    var seq = previewSeq;
    previewState.file = f;
    var modal = getPreviewOverlay();
    byId('filePreviewTitle').textContent = f.fileName;
    var bits = [];
    if (f.mimeType) { bits.push(f.mimeType); }
    if (f.size) { bits.push(formatBytes(f.size)); }
    if (f.username) { bits.push(f.username); }
    byId('filePreviewMeta').textContent = bits.join(' · ');
    byId('filePreviewClose').textContent = t('drive_action_close');
    byId('filePreviewDownload').textContent = t('drive_action_download');
    byId('filePreviewOpenExternal').textContent = t('drive_action_open_external');
    var body = byId('filePreviewBody');
    body.textContent = '';
    var kind = previewKind(f.mimeType, f.fileName);
    var src = contentUrl(f, 'inline');
    if (kind === 'image') {
      var img = document.createElement('img');
      img.className = 'preview-media preview-image';
      img.setAttribute('alt', f.fileName);
      img.src = src;
      img.addEventListener('error', function () {
        if (seq !== previewSeq) { return; }
        setPreviewBodyMessage(t('drive_preview_failed', { message: f.mimeType || 'image' }));
      });
      body.appendChild(img);
    } else if (kind === 'video') {
      var video = document.createElement('video');
      video.className = 'preview-media preview-video';
      video.controls = true;
      video.preload = 'metadata';
      video.src = src;
      video.addEventListener('error', function () {
        if (seq !== previewSeq) { return; }
        setPreviewBodyMessage(t('drive_preview_failed', { message: f.mimeType || 'video' }));
      });
      body.appendChild(video);
    } else if (kind === 'audio') {
      var audio = document.createElement('audio');
      audio.className = 'preview-media preview-audio';
      audio.controls = true;
      audio.preload = 'metadata';
      audio.src = src;
      audio.addEventListener('error', function () {
        if (seq !== previewSeq) { return; }
        setPreviewBodyMessage(t('drive_preview_failed', { message: f.mimeType || 'audio' }));
      });
      body.appendChild(audio);
    } else if (kind === 'pdf') {
      var frame = document.createElement('iframe');
      frame.className = 'preview-frame';
      frame.setAttribute('title', f.fileName);
      frame.src = src;
      body.appendChild(frame);
      var hint = document.createElement('div');
      hint.className = 'preview-hint muted small';
      hint.textContent = t('drive_preview_pdf_hint');
      body.appendChild(hint);
    } else if (kind === 'text') {
      if (f.size > PREVIEW_TEXT_LIMIT) {
        setPreviewBodyMessage(t('drive_preview_too_large', { size: formatBytes(f.size) }));
      } else {
        setPreviewBodyMessage(t('drive_preview_loading'));
        api.getText(src).then(function (text) {
          if (seq !== previewSeq) { return; }
          if (String(text).length > PREVIEW_TEXT_LIMIT) {
            setPreviewBodyMessage(t('drive_preview_too_large', { size: formatBytes(String(text).length) }));
            return;
          }
          var pre = document.createElement('pre');
          pre.className = 'preview-text';
          pre.textContent = text;
          body.textContent = '';
          body.appendChild(pre);
        }).catch(function (err) {
          if (seq !== previewSeq) { return; }
          setPreviewBodyMessage(t('drive_preview_failed', { message: err && err.message ? err.message : '' }));
        });
      }
    } else if (kind === 'word' || kind === 'sheet' || kind === 'slides') {
      renderOfficePreview(f, kind, seq);
    } else if (kind === 'office_legacy') {
      setPreviewBodyMessage(t('drive_preview_office_legacy'));
    } else {
      setPreviewBodyMessage(t('drive_preview_unsupported'));
    }
    lastFocus = document.activeElement;
    modal.classList.remove('hidden');
    var focusTarget = byId('filePreviewClose');
    if (focusTarget && typeof focusTarget.focus === 'function') { focusTarget.focus(); }
  }
  function closeFilePreview() {
    previewSeq += 1;
    var modal = byId('filePreviewModal');
    if (modal) { modal.classList.add('hidden'); }
    var body = byId('filePreviewBody');
    if (body) {
      try {
        var media = body.querySelectorAll ? body.querySelectorAll('video, audio') : [];
        for (var i = 0; i < media.length; i++) {
          try {
            media[i].pause();
            media[i].removeAttribute('src');
            if (typeof media[i].load === 'function') { media[i].load(); }
          } catch (e) { /* ignore */ }
        }
      } catch (e) { /* ignore */ }
      body.textContent = '';
    }
    previewState.file = null;
    if (lastFocus && typeof lastFocus.focus === 'function') { lastFocus.focus(); }
  }
  function setDriveActionBusy(btn, busy) {
    if (btn) { btn.disabled = !!busy; }
  }
  async function prepareSandboxDownload(file) {
    var f = previewInfo(file);
    var resp = await api.post('/api/drive/save-download', { username: f.username, fileId: f.id, fileName: f.fileName });
    if (!resp || !resp.path) { throw new Error(t('drive_download_failed', { message: '' })); }
    return resp;
  }
  var pendingBridgeSave = null;
  var pendingDownloadName = '';
  function triggerBrowserDownload(f) {
    var a = document.createElement('a');
    a.href = contentUrl(f, 'attachment');
    a.setAttribute('download', f.fileName);
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }
  async function downloadOneWithBridge(f) {
    var resp = await prepareSandboxDownload(f);
    var name = resp.name || f.fileName || '';
    pendingDownloadName = name;
    var waitPromise = new Promise(function (resolve) { pendingBridgeSave = resolve; });
    window.webdavHost.saveDownloadedFile(resp.path, name);
    var result = await waitPromise;
    pendingDownloadName = '';
    if (result && result.ok) { return result.name || name; }
    var err = new Error((result && result.msg) || 'save failed');
    err.code = result && result.msg === 'cancelled' ? 'cancelled' : 'save_failed';
    throw err;
  }
  async function downloadFileToLocal(file) {
    var f = previewInfo(file);
    if (!f.id) { return; }
    if (window.webdavHost && window.webdavHost.saveDownloadedFile) {
      showToast(t('drive_download_starting'));
      try {
        var name = await downloadOneWithBridge(f);
        showToast(t('drive_download_ready', { name: name }));
      } catch (e) {
        if (e && e.code === 'cancelled') { showToast(t('drive_download_cancelled')); }
        else { showToast(t('drive_download_failed', { message: e && e.message ? e.message : '' }), true); }
      }
    } else {
      triggerBrowserDownload(f);
    }
  }
  async function downloadFilesBatch(files, btn) {
    var all = Array.isArray(files) ? files : [];
    var list = all.filter(function (item) { return item && item.id && !isFolderFile(item); });
    if (list.length === 0) { showToast(t('drive_download_none'), true); return; }
    if (btn && btn.disabled) { return; }
    if (btn) { btn.disabled = true; }
    try {
      if (window.webdavHost && window.webdavHost.saveDownloadedFile) {
        showToast(t('drive_download_batch_starting', { count: list.length }));
        var done = 0;
        for (var i = 0; i < list.length; i += 1) {
          try {
            await downloadOneWithBridge(previewInfo(list[i]));
            done += 1;
          } catch (e) {
            if (e && e.code === 'cancelled') { showToast(t('drive_download_cancelled')); break; }
            showToast(t('drive_download_failed', { message: e && e.message ? e.message : '' }), true);
          }
        }
        if (done > 0) { showToast(t('drive_download_batch_done', { count: done })); }
      } else {
        list.forEach(function (item, idx) {
          setTimeout(function () { triggerBrowserDownload(previewInfo(item)); }, idx * 250);
        });
        showToast(t('drive_download_batch_done', { count: list.length }));
      }
    } finally {
      if (typeof updateBatchCount === 'function') { updateBatchCount(); }
      if (typeof updateFoldersBatchCount === 'function') { updateFoldersBatchCount(); }
    }
  }
  async function downloadPreviewFile(file) {
    var f = previewInfo(file);
    if (!f.id) { return; }
    var btn = byId('filePreviewDownload');
    if (btn && btn.disabled) { return; }
    setDriveActionBusy(btn, true);
    try { await downloadFileToLocal(f); }
    finally { setDriveActionBusy(btn, false); }
  }
  async function openPreviewExternal(file) {
    var f = previewInfo(file);
    if (!f.id) { return; }
    var btn = byId('filePreviewOpenExternal');
    if (btn && btn.disabled) { return; }
    setDriveActionBusy(btn, true);
    try {
      if (window.webdavHost && window.webdavHost.openDownloadedFile) {
        showToast(t('drive_open_external_preparing'));
        var resp = await prepareSandboxDownload(f);
        window.webdavHost.openDownloadedFile(resp.path, f.mimeType || '');
      } else {
        var w = window.open(contentUrl(f, 'inline'), '_blank');
        if (!w) { showToast(t('drive_open_external_failed', { message: 'popup blocked' }), true); }
      }
    } catch (e) {
      showToast(t('drive_open_external_failed', { message: e && e.message ? e.message : '' }), true);
    } finally {
      setDriveActionBusy(btn, false);
    }
  }
  window.__onDriveSaveResult = function (ok, msg) {
    var name = pendingDownloadName || (previewState.file && previewState.file.fileName) || '';
    if (pendingBridgeSave) {
      var resolve = pendingBridgeSave;
      pendingBridgeSave = null;
      resolve({ ok: !!ok, msg: msg || '', name: name });
      return;
    }
    if (ok) {
      showToast(t('drive_download_ready', { name: name }));
      return;
    }
    if (msg === 'cancelled') { showToast(t('drive_download_cancelled')); return; }
    showToast(t('drive_download_failed', { message: msg || '' }), true);
  };
  window.__onDriveOpenResult = function (ok, msg) {
    if (ok) { showToast(t('drive_open_external_done')); return; }
    showToast(t('drive_open_external_failed', { message: msg || '' }), true);
  };

  window.__onDiagnosticsSaveResult = function (ok, msg) {
    var el = byId('diagnosticsMsg');
    if (ok) { showInline(el, t('advanced_diagnostics_export_ok'), 'success'); }
    else { showInline(el, t('advanced_diagnostics_export_fail', { message: msg || '' }), 'error'); }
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