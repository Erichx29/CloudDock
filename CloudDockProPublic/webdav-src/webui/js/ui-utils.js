/* 5.0.0 engineering base: pure UI utility functions extracted from app.js
 * Factory receives dynamic dict/lang getters and showToast; public API unchanged.
 * This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav, AGPL-3.0.
 */
(function () {
  'use strict';
  window.WebdavUiUtils = function (deps) {
    var getDict = deps.getDict;
    var getLang = deps.getLang;
    var showToast = deps.showToast;

      function byId(id) { return document.getElementById(id); }
      function setText(id, text) {
        var el = byId(id);
        if (el) { el.textContent = text; }
      }
      function t(key, params) {
        var d = getDict() || {};
    var out = Object.prototype.hasOwnProperty.call(d, key) ? d[key] : key;
        if (params) {
          Object.keys(params).forEach(function (k) {
            out = out.split('{' + k + '}').join(String(params[k]));
          });
        }
        return out;
      }
      function formatDateTime(value) {
        if (!value) { return '--'; }
        try {
          var d = new Date(value);
          if (isNaN(d.getTime())) { return String(value); }
          return d.toLocaleString(getLang() === 'en' ? 'en-US' : 'zh-CN', { hour12: false });
        } catch (e) { return String(value); }
      }
      function formatBytes(n) {
        var v = Number(n) || 0;
        if (v <= 0) { return '0 B'; }
        var units = ['B', 'KB', 'MB', 'GB', 'TB'];
        var idx = 0;
        while (v >= 1024 && idx < units.length - 1) { v /= 1024; idx += 1; }
        return (idx === 0 ? v.toFixed(0) : v.toFixed(2)) + ' ' + units[idx];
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

      function badge(text, kind) {
        var b = document.createElement('span');
        b.className = 'badge' + (kind ? ' ' + kind : '');
        b.textContent = text;
        return b;
      }
      function downloadTextFile(name, text) {
        try {
          var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
          var url = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = url;
          a.download = name;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
          return true;
        } catch (e) { return false; }
      }
      /** 5.2.0: make a file name clickable for preview dialog (keyboard accessible) */
      function bindPreviewable(el, title, onOpen) {
        if (!el || typeof onOpen !== 'function') { return; }
        el.classList.add('is-openable');
        el.setAttribute('role', 'button');
        el.setAttribute('tabindex', '0');
        el.setAttribute('aria-label', t('drive_action_preview') + ': ' + title);
        el.addEventListener('click', function (ev) { if (ev && ev.stopPropagation) { ev.stopPropagation(); } onOpen(); });
        el.addEventListener('keydown', function (ev) {
          if (ev && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); if (ev.stopPropagation) { ev.stopPropagation(); } onOpen(); }
        });
      }
      function resultRow(title, meta, actions, opts) {
        opts = opts || {};
        var row = document.createElement('div');
        row.className = 'result-item';
        var main = document.createElement('div');
        main.className = 'result-main';
        if (opts.icon) {
          var nameRow = document.createElement('div');
          nameRow.className = 'result-name-row';
          nameRow.appendChild(opts.icon);
          var iconName = document.createElement('span');
          iconName.className = 'result-name';
          iconName.textContent = title;
          if (typeof opts.onOpen === 'function') { bindPreviewable(iconName, title, opts.onOpen); }
          nameRow.appendChild(iconName);
          main.appendChild(nameRow);
        } else {
          var name = document.createElement('span');
          name.className = 'result-name';
          name.textContent = title;
          if (typeof opts.onOpen === 'function') { bindPreviewable(name, title, opts.onOpen); }
          main.appendChild(name);
        }
        if (opts.path) {
          var pathEl = document.createElement('span');
          pathEl.className = 'result-path muted small';
          pathEl.textContent = opts.path;
          main.appendChild(pathEl);
        }
        if (meta) {
          var m = document.createElement('span');
          m.className = 'muted small';
          m.textContent = meta;
          main.appendChild(m);
        }
        row.appendChild(main);
        if (actions && actions.length) {
          var box = document.createElement('div');
          box.className = 'result-actions';
          actions.forEach(function (a) { box.appendChild(a); });
          row.appendChild(box);
        }
        return row;
      }
      function smallButton(text, cls, handler) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-small ' + (cls || 'btn-ghost');
        b.textContent = text;
        b.addEventListener('click', handler);
        return b;
      }
      var FILE_ICON_PATHS = {
        folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
        image: ['M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z', 'M8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z', 'M4 16l4.5-4.5L12 15l3-3 5 5'],
        video: ['M4 6h11a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z', 'M16 10l5-3v10l-5-3z'],
        audio: ['M9 18V6l10-2v12', 'M7 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'M17 16a2 2 0 1 0 0-4 2 2 0 0 0 0 4z'],
        document: ['M7 3h7l5 5v13H7z', 'M14 3v5h5', 'M10 13h5', 'M10 17h5'],
        pdf: ['M7 3h7l5 5v13H7z', 'M14 3v5h5', 'M9.5 12.5h4', 'M9.5 15.5h5'],
        word: ['M7 3h7l5 5v13H7z', 'M14 3v5h5', 'M9.5 12.5l1.2 6 1.3-4 1.3 4 1.2-6'],
        excel: ['M7 3h7l5 5v13H7z', 'M14 3v5h5', 'M9.5 12h6', 'M9.5 15h6', 'M12.5 12v6'],
        ppt: ['M4 5h16v11H4z', 'M12 16v4', 'M8.5 20h7', 'M8 9h5', 'M8 12h8'],
        text: ['M7 3h7l5 5v13H7z', 'M14 3v5h5', 'M9.5 12.5h5', 'M9.5 15.5h5', 'M9.5 18.5h3'],
        code: ['M7 3h7l5 5v13H7z', 'M14 3v5h5', 'M11 13l-2 2 2 2', 'M13.5 13l2 2-2 2'],
        archive: ['M4 6h16v4H4z', 'M6 10v10h12V10', 'M12 12v2', 'M12 16v2'],
        other: ['M7 3h7l5 5v13H7z', 'M14 3v5h5']
      };
      var FOLDER_MIME_TYPE = 'application/vnd.huawei-apps.folder';
      function fileCategory(name, mimeType, isFolder) {
        if (isFolder) { return 'folder'; }
        var mime = String(mimeType || '').toLowerCase();
        var text = String(name || '');
        var ext = text.indexOf('.') >= 0 ? text.slice(text.lastIndexOf('.') + 1).toLowerCase() : '';
        if (mime.indexOf('image/') === 0 || ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'svg'].indexOf(ext) >= 0) { return 'image'; }
        if (mime.indexOf('video/') === 0 || ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v'].indexOf(ext) >= 0) { return 'video'; }
        if (mime.indexOf('audio/') === 0 || ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'flac', 'opus'].indexOf(ext) >= 0) { return 'audio'; }
        if (mime === 'application/pdf' || ext === 'pdf') { return 'pdf'; }
        if (/wordprocessingml|msword|opendocument\.text/.test(mime) || ['doc', 'docx', 'docm', 'dot', 'dotx', 'rtf', 'odt', 'wps'].indexOf(ext) >= 0) { return 'word'; }
        if (/spreadsheetml|ms-excel|opendocument\.spreadsheet/.test(mime) || ['xls', 'xlsx', 'xlsm', 'xlt', 'xltx', 'csv', 'tsv', 'ods', 'et'].indexOf(ext) >= 0) { return 'excel'; }
        if (/presentationml|ms-powerpoint|opendocument\.presentation/.test(mime) || ['ppt', 'pptx', 'pptm', 'pot', 'potx', 'odp', 'dps'].indexOf(ext) >= 0) { return 'ppt'; }
        if (['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'vue', 'ets', 'css', 'scss', 'less', 'html', 'htm', 'py', 'rb', 'php', 'go', 'rs', 'c', 'h', 'cc', 'cpp', 'hpp', 'java', 'kt', 'gradle', 'sh', 'bash', 'zsh', 'bat', 'ps1', 'sql', 'diff', 'patch', 'swift', 'dart', 'lua', 'r'].indexOf(ext) >= 0 || /javascript|ecmascript|x-sh/.test(mime)) { return 'code'; }
        if (['txt', 'md', 'markdown', 'log', 'json', 'xml', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'env', 'srt', 'vtt'].indexOf(ext) >= 0 || mime.indexOf('text/') === 0 || /json|xml|yaml/.test(mime)) { return 'text'; }
        if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'].indexOf(ext) >= 0) { return 'archive'; }
        return 'other';
      }
      function createFileIcon(name, mimeType, isFolder) {
        var cat = fileCategory(name, mimeType, isFolder);
        var ns = 'http://www.w3.org/2000/svg';
        var wrap = document.createElement('span');
        wrap.className = 'file-icon cat-' + cat;
        wrap.setAttribute('aria-hidden', 'true');
        var svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '1.7');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.setAttribute('focusable', 'false');
        (FILE_ICON_PATHS[cat] || FILE_ICON_PATHS.other).forEach(function (d) {
          var p = document.createElementNS(ns, 'path');
          p.setAttribute('d', d);
          svg.appendChild(p);
        });
        wrap.appendChild(svg);
        return wrap;
      }
      function isFolderFile(f) {
        return !!(f && (f.type === 'folder' || f.mimeType === FOLDER_MIME_TYPE));
      }
      function createHeartIcon(filled) {
        var ns = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');
        svg.setAttribute('class', 'heart-icon' + (filled ? ' is-filled' : ''));
        if (filled) {
          svg.setAttribute('fill', 'currentColor');
          svg.setAttribute('stroke', 'none');
        } else {
          svg.setAttribute('fill', 'none');
          svg.setAttribute('stroke', 'currentColor');
          svg.setAttribute('stroke-width', '1.8');
          svg.setAttribute('stroke-linejoin', 'round');
        }
        var path = document.createElementNS(ns, 'path');
        path.setAttribute('d', 'M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z');
        svg.appendChild(path);
        return svg;
      }
      function createFavoriteButton(f, handler) {
        var label = t(f.favorite ? 'drive_favorite_remove' : 'drive_favorite_add');
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-small btn-ghost favorite-toggle-btn' + (f.favorite ? ' is-favorite' : '');
        btn.setAttribute('aria-label', label);
        btn.setAttribute('aria-pressed', f.favorite ? 'true' : 'false');
        btn.title = label;
        btn.appendChild(createHeartIcon(!!f.favorite));
        btn.addEventListener('click', handler);
        return btn;
      }
      function createTrashIcon() {
        var ns = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '1.8');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.setAttribute('class', 'trash-icon');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');
        ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13', 'M10 11v6', 'M14 11v6'].forEach(function (d) {
          var path = document.createElementNS(ns, 'path');
          path.setAttribute('d', d);
          svg.appendChild(path);
        });
        return svg;
      }
      function createRecycleButton(handler, disabled) {
        var label = t('drive_action_recycle');
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-small btn-ghost recycle-toggle-btn';
        btn.setAttribute('aria-label', label);
        btn.title = label;
        btn.disabled = !!disabled;
        btn.appendChild(createTrashIcon());
        btn.addEventListener('click', handler);
        return btn;
      }
      /** 5.3.0: download icon button used by folder tree rows / favorites rows */
      function createDownloadButton(f, handler) {
        var label = t('drive_action_download');
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-small btn-ghost download-toggle-btn';
        btn.setAttribute('aria-label', label);
        btn.title = label;
        var ns = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '1.8');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.setAttribute('class', 'download-icon');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');
        ['M12 4v11', 'M7.5 10.5L12 15l4.5-4.5', 'M5 19h14'].forEach(function (d) {
          var path = document.createElementNS(ns, 'path');
          path.setAttribute('d', d);
          svg.appendChild(path);
        });
        btn.appendChild(svg);
        btn.addEventListener('click', function (ev) {
          if (ev && ev.stopPropagation) { ev.stopPropagation(); }
          handler(ev);
        });
        return btn;
      }
      function driveErrorText(e) {
        if (e && e.code === 'readonly_account') { return t('drive_readonly_blocked'); }
        return e && e.message ? e.message : '';
      }
      function selectedDriveUser(id) {
        var select = byId(id);
        return select ? String(select.value || '') : '';
      }
      function searchHasFilter() {
        var q = (byId('searchQuery') && byId('searchQuery').value || '').trim();
        var fav = byId('searchFavoriteOnly') && byId('searchFavoriteOnly').checked;
        var from = byId('searchFrom') && byId('searchFrom').value;
        var to = byId('searchTo') && byId('searchTo').value;
        return !!(q || fav || from || to);
      }
      function renderPager(box, page, total, pageSize, hasMore, onPage) {
        if (!box) { return; }
        box.textContent = '';
        var pages = total > 0 ? Math.max(1, Math.ceil(total / pageSize)) : 1;
        if (total <= pageSize) {
          box.classList.add('hidden');
          return;
        }
        box.classList.remove('hidden');
        var prev = smallButton(t('drive_pager_prev'), 'btn-ghost', function () {
          if (page > 1) { onPage(page - 1); }
        });
        prev.disabled = page <= 1;
        var next = smallButton(t('drive_pager_next'), 'btn-ghost', function () {
          if (hasMore || page < pages) { onPage(page + 1); }
        });
        next.disabled = !(hasMore || page < pages);
        var info = document.createElement('span');
        info.className = 'pager-info';
        info.textContent = t('drive_pager_info', { page: page, pages: pages, total: total });
        box.appendChild(prev);
        box.appendChild(info);
        box.appendChild(next);
      }
      function indexPanelsVisible() {
        var analysisPanel = byId('analysisPanel');
        var foldersPanel = byId('foldersPanel');
        return !!((analysisPanel && !analysisPanel.classList.contains('hidden')) || (foldersPanel && !foldersPanel.classList.contains('hidden')));
      }
      /** 5.1.0: only image/video files can have a server-side thumbnail preview */
      function isThumbnailCandidate(name, mimeType, isFolder) {
        if (isFolder) { return false; }
        var cat = fileCategory(name, mimeType, false);
        return cat === 'image' || cat === 'video';
      }
      /** 5.1.0: file visual slot - lazy thumbnail overlay with icon fallback (onerror removes img) */
      function createFileVisual(file, username) {
        var f = file || {};
        var name = f.fileName || f.name || f.id || '';
        var isFolder = isFolderFile(f);
        var icon = createFileIcon(name, f.mimeType, isFolder);
        if (!isThumbnailCandidate(name, f.mimeType, isFolder) || !username || !f.id) { return icon; }
        var wrap = document.createElement('span');
        wrap.className = 'file-visual';
        wrap.setAttribute('aria-hidden', 'true');
        var img = document.createElement('img');
        img.className = 'file-thumb';
        img.setAttribute('alt', '');
        img.setAttribute('loading', 'lazy');
        img.setAttribute('decoding', 'async');
        img.src = '/api/drive/thumbnail?username=' + encodeURIComponent(String(username)) +
          '&fileId=' + encodeURIComponent(String(f.id));
        img.addEventListener('load', function () {
          img.classList.add('is-loaded');
          icon.classList.add('is-covered');
        });
        img.addEventListener('error', function () {
          if (img.parentNode) { img.parentNode.removeChild(img); }
          icon.classList.remove('is-covered');
        });
        wrap.appendChild(icon);
        wrap.appendChild(img);
        return wrap;
      }
      function ensureIntervalOptions() {
        var select = byId('refreshIntervalSelect');
        if (!select || select.options.length > 0) { return; }
        var opts = [
          { value: 0, key: 'refresh_interval_off' },
          { value: 360, key: 'refresh_interval_6h' },
          { value: 720, key: 'refresh_interval_12h' },
          { value: 1440, key: 'refresh_interval_24h' },
          { value: 10080, key: 'refresh_interval_7d' }
        ];
        opts.forEach(function (o) {
          var opt = document.createElement('option');
          opt.value = String(o.value);
          opt.textContent = t(o.key);
          select.appendChild(opt);
        });
      }

    return {
      byId, setText, t, formatDateTime, formatBytes, showInline, copyText, badge, downloadTextFile, resultRow, smallButton, fileCategory, createFileIcon, isFolderFile, createHeartIcon, createFavoriteButton, createTrashIcon, createRecycleButton, createDownloadButton, driveErrorText, selectedDriveUser, searchHasFilter, renderPager, indexPanelsVisible, ensureIntervalOptions, isThumbnailCandidate, createFileVisual, bindPreviewable
    };
  };
})();