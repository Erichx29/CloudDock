/* Fork1 plan A OAuth callback page: show the authorization code and copy it.
 * No inline script (CSP script-src self); all labels come from the server-rendered template.
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'webdav_oauth_code';

  function byId(id) {
    return document.getElementById(id);
  }

  function queryParam(name) {
    try {
      return new URLSearchParams(window.location.search).get(name) || '';
    } catch (e) {
      return '';
    }
  }

  function show(el, visible) {
    if (el) {
      el.classList.toggle('hidden', !visible);
    }
  }

  function copyViaBridge(text) {
    var host = window.webdavHost;
    if (!host || typeof host.copyText !== 'function') {
      return false;
    }
    try {
      host.copyText(text);
      return true;
    } catch (e) {
      return false;
    }
  }

  function copyViaBrowser(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(text).catch(function () {});
        return true;
      }
    } catch (e) {
      // fall through to legacy path
    }
    try {
      var box = byId('cbCode');
      if (!box) {
        return false;
      }
      box.focus();
      box.select();
      box.setSelectionRange(0, text.length);
      return !!(document.execCommand && document.execCommand('copy'));
    } catch (e) {
      return false;
    }
  }

  function init() {
    var result = byId('cbResult');
    var codeBox = byId('cbCode');
    var copyBtn = byId('cbCopy');
    var backBtn = byId('cbBack');
    var code = queryParam('code');
    var err = queryParam('error_description') || queryParam('error');

    if (backBtn) {
      backBtn.addEventListener('click', function () {
        window.location.href = '/';
      });
    }

    if (!code) {
      if (result) {
        if (err) {
          result.textContent = (result.getAttribute('data-msg-error') || '') + err;
          result.classList.add('is-error');
        } else {
          result.textContent = result.getAttribute('data-msg-missing') || '';
        }
      }
      show(codeBox, false);
      show(copyBtn, false);
      show(backBtn, true);
      return;
    }

    // Store for auto-fill: app.js reads this when the admin page loads.
    try {
      localStorage.setItem(STORAGE_KEY, code);
    } catch (e) {
      // ignore storage failures
    }

    if (result) {
      result.textContent = '';
      result.classList.remove('is-error');
    }
    if (codeBox) {
      codeBox.value = code;
      show(codeBox, true);
    }
    show(copyBtn, true);
    show(backBtn, true);

    if (copyBtn) {
      var original = copyBtn.textContent;
      var timer = 0;
      copyBtn.addEventListener('click', function () {
        var ok = copyViaBridge(code) || copyViaBrowser(code);
        if (ok) {
          copyBtn.textContent = copyBtn.getAttribute('data-label-copied') || original;
          if (timer) {
            clearTimeout(timer);
          }
          timer = setTimeout(function () {
            copyBtn.textContent = original;
          }, 2500);
        } else if (result) {
          result.textContent = copyBtn.getAttribute('data-label-fail') || '';
          result.classList.add('is-error');
        }
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
