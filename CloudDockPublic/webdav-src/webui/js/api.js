/* This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav
 * (https://github.com/RzdPai/Huawei_Cloud_Webdav), licensed under AGPL-3.0.
 * Modifications: modularization, i18n, CSRF/CSP, config v2 migration, password
 * policy, config import/export, HarmonyOS adaptation (2026-12-23..2026-12-26).
 * See the project LICENSE and NOTICE files for full license text and attribution.
 */
(function () {
  'use strict';
  var meta = document.querySelector('meta[name="csrf-token"]');
  var csrfToken = meta ? meta.getAttribute('content') || '' : '';

  function buildHeaders(extra) {
    var headers = Object.assign({ 'Accept': 'application/json' }, extra || {});
    if (csrfToken) {
      headers['X-CSRF-Token'] = csrfToken;
    }
    return headers;
  }

  async function request(method, path, body, expectText) {
    var opts = {
      method: method,
      credentials: 'same-origin',
      headers: buildHeaders(body === undefined ? {} : { 'Content-Type': 'application/json' })
    };
    if (body !== undefined) {
      opts.body = JSON.stringify(body);
    }
    var res;
    try {
      res = await fetch(path, opts);
    } catch (e) {
      var netErr = new Error(e && e.message ? e.message : 'network');
      netErr.code = 'network';
      throw netErr;
    }
    if (res.redirected && res.url && res.url.indexOf('/login') !== -1) {
      window.location.href = '/login';
      var authErr = new Error('unauthorized');
      authErr.code = 'unauthorized';
      throw authErr;
    }
    if (expectText) {
      var text = await res.text();
      if (!res.ok) {
        var textErr = new Error('HTTP ' + res.status);
        textErr.code = 'http_' + res.status;
        throw textErr;
      }
      return text;
    }
    var data = null;
    var contentType = res.headers.get('content-type') || '';
    if (contentType.indexOf('application/json') !== -1) {
      try { data = await res.json(); } catch (e) { data = null; }
    }
    if (!res.ok || (data && data.ok === false)) {
      var message = data && (data.message || data.error) ? (data.message || data.error) : ('HTTP ' + res.status);
      var err = new Error(message);
      err.code = data && data.code ? data.code : ('http_' + res.status);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  window.WebdavApi = {
    csrfToken: csrfToken,
    get: function (path) { return request('GET', path); },
    post: function (path, body) { return request('POST', path, body === undefined ? {} : body); },
    del: function (path) { return request('DELETE', path); },
    getText: function (path) { return request('GET', path, undefined, true); },
    request: request
  };
})();
