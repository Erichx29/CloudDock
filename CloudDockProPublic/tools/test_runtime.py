#!/usr/bin/env python3
"""运行期冒烟测试：解压 HAP 内 webdav.zip 到临时目录，沙箱端口拉起 gui.js（HTTPS 打桩），
验证管理页登录、服务状态、配置导出/导入、原子写+备份、失败回滚、WebDAV 基础响应。

运行：python3 tools/test_runtime.py [signed.hap]
默认使用 entry/build/default/outputs/default/entry-default-signed.hap；不依赖真实网络与真机。
"""
import http.client
import json
import os
import shutil
import signal
import subprocess
import sys
import time
import urllib.parse
import zipfile

PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HAP = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
    PROJ, 'entry', 'build', 'default', 'outputs', 'default', 'entry-default-signed.hap')
WORK = os.path.join(os.environ.get('TMPDIR', '/storage/Users/currentUser/.xiaoyi/temp'), 'webdav_runtime_test')
WD_PORT = 21900
ADM_PORT = 23000
ADMIN_PW = 'testpw_306'

PATCH_JS = r"""
const https = require('https');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const fs = require('fs');
const pathMod = require('path');
function officeFixture(name) { return fs.readFileSync(pathMod.join(process.cwd(), '..', 'office_fixtures', name)); }
const THUMB_PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415408d763f8cfc0f01f00050001ffa8f4e0a30000000049454e44ae426082', 'hex');
https.request = function(options, cb) {
  const path = String((options && options.path) || '');
  const res = new PassThrough();
  res.statusCode = 200;
  let contentType = 'application/json';
  let body;
  const extraHeaders = {};
  if (path.includes('/drive/v1/thumbnails/')) {
    if (path.includes('file_no_thumb')) {
      res.statusCode = 404;
      body = JSON.stringify({ error: 'not_found' });
    } else {
      contentType = 'image/png';
      body = THUMB_PNG;
    }
  } else if (path.includes('/drive/v1/files/') && path.includes('form=content')) {
    let content = Buffer.from('HELLO-CONTENT-0123456789', 'utf8');
    if (path.includes('big_video')) { content = Buffer.alloc(5 * 1024 * 1024, 0x41); contentType = 'video/mp4'; }
    else if (path.includes('office_docx')) { content = officeFixture('sample.docx'); contentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'; }
    else if (path.includes('office_xlsx')) { content = officeFixture('sample.xlsx'); contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'; }
    else if (path.includes('office_pptx')) { content = officeFixture('sample.pptx'); contentType = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'; }
    else if (path.includes('office_bad')) { content = Buffer.from('this is not a zip file'); contentType = 'application/zip'; }
    else if (path.includes('evil_html')) { content = Buffer.from('<script>alert(1)</script>hello'); contentType = 'text/html'; }
    else if (path.includes('note_txt')) { contentType = 'text/plain'; }
    else if (path.includes('plain_bin')) { contentType = 'application/octet-stream'; }
    else { contentType = 'image/jpeg'; }
    const range = options && options.headers && (options.headers['Range'] || options.headers['range']);
    const rm = range ? /bytes=(\d+)-(\d*)/.exec(String(range)) : null;
    if (rm) {
      const start = parseInt(rm[1], 10);
      const end = rm[2] ? Math.min(content.length - 1, parseInt(rm[2], 10)) : content.length - 1;
      res.statusCode = 206;
      body = content.subarray(start, end + 1);
      extraHeaders['content-range'] = 'bytes ' + start + '-' + end + '/' + content.length;
    } else {
      body = content;
    }
    extraHeaders['content-length'] = String(body.length);
  } else if (path.includes('/drive/v1/about')) {
    body = JSON.stringify({ user: { displayName: '测试账号', account: 'tester' },
      storageQuota: { usedSpace: 2000000000, userCapacity: 20000000000 } });
  } else if (path.includes('/oauth2/v3/token')) {
    body = JSON.stringify({ access_token: 'patched_at', refresh_token: 'patched_rt', expires_in: 172800, token_type: 'Bearer' });
  } else if (path.includes('/drive/v1/files') && path.includes('recycled%3Dtrue')) {
    body = JSON.stringify({ files: [{ id: 'recycle_1', fileName: 'deleted.txt', mimeType: 'text/plain', size: 123, recycledTime: '2026-12-26T00:00:00Z', editedTime: '2026-12-25T00:00:00Z' }], nextCursor: '' });
  } else if (path.includes('/drive/v1/files') && path.includes('fileName%20contains')) {
    body = JSON.stringify({ files: [{ id: 'file_1', fileName: 'photo.jpg', mimeType: 'image/jpeg', size: 1024, editedTime: '2026-12-25T00:00:00Z', favorite: false }, { id: 'recycled_9', fileName: 'photo_old.jpg', mimeType: 'image/jpeg', size: 1024, editedTime: '2026-12-25T00:00:00Z', favorite: false, recycled: true }], nextCursor: '' });
  } else if (path.includes('/drive/v1/files') && path.includes('in%20parentFolder')) {
    let files = [];
    if (path.includes("'root'%20in%20parentFolder")) {
      files = [
        { id: 'folder_1', fileName: 'Photos', mimeType: 'application/vnd.huawei-apps.folder', size: 0, editedTime: '2026-12-25T00:00:00Z' },
        { id: 'file_1', fileName: 'photo.jpg', mimeType: 'image/jpeg', size: 1024, editedTime: '2026-12-25T00:00:00Z', favorite: false }
      ];
    } else if (path.includes("'folder_1'%20in%20parentFolder")) {
      files = [{ id: 'file_2', fileName: 'inside.jpg', mimeType: 'image/jpeg', size: 2048, editedTime: '2026-12-25T00:00:00Z', favorite: false }];
    }
    body = JSON.stringify({ files, nextCursor: '' });
  } else if (path.includes('/drive/v1/files/big_video') && path.includes('fields=')) {
    body = JSON.stringify({ fileName: 'big.mp4', mimeType: 'video/mp4', size: 5 * 1024 * 1024, editedTime: '2026-12-27T00:00:00Z' });
  } else if (path.includes('/drive/v1/files/') && path.includes('fields=')) {
    body = JSON.stringify({ fileName: '', mimeType: '', size: 0, editedTime: '' });
  } else if (path.includes('/drive/v1/files')) {
    body = JSON.stringify({ files: [], nextCursor: '' });
  } else {
    body = JSON.stringify({ error: 'patched_not_found' });
  }
  res.headers = Object.assign({ 'content-type': contentType }, extraHeaders);
  const req = new EventEmitter();
  req.write = () => {};
  req.end = () => {
    process.nextTick(() => {
      if (cb) cb(res);
      process.nextTick(() => { res.write(Buffer.from(body)); res.end(); });
    });
  };
  req.destroy = () => {};
  return req;
};
"""

results = []


def check(cond, msg, extra=''):
    results.append((bool(cond), msg, extra))
    print(('[OK] ' if cond else '[FAIL] ') + msg + ((' | ' + extra) if extra else ''))


class Client:
    def __init__(self, port):
        self.port = port
        self.cookies = {}
        self.csrf = ''
        self.origin = 'http://127.0.0.1:%d' % port

    @property
    def cookie(self):
        return '; '.join(self.cookies.values())

    def req(self, method, path, body=None, headers=None, port=None):
        c = http.client.HTTPConnection('127.0.0.1', port or self.port, timeout=15)
        h = dict(headers or {})
        if self.cookies:
            h['Cookie'] = self.cookie
        if method not in ('GET', 'HEAD', 'OPTIONS'):
            h.setdefault('Origin', self.origin)
            if self.csrf and path != '/login':
                h.setdefault('X-CSRF-Token', self.csrf)
        if isinstance(body, (dict, list)):
            body = json.dumps(body)
            h.setdefault('Content-Type', 'application/json')
        c.request(method, path, body=body, headers=h)
        r = c.getresponse()
        data = r.read()
        for k, v in r.getheaders():
            if k.lower() == 'set-cookie':
                pair = v.split(';')[0]
                if '=' in pair:
                    name, val = pair.split('=', 1)
                    self.cookies[name] = pair
        out = (r.status, dict(r.getheaders()), data)
        c.close()
        return out


def wait_port(port, timeout=20):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            c = http.client.HTTPConnection('127.0.0.1', port, timeout=1)
            c.request('GET', '/login')
            c.getresponse().read()
            c.close()
            return True
        except Exception:
            time.sleep(0.3)
    return False


def make_office_fixtures():
    """5.3.0：生成最小 docx/xlsx/pptx 压缩包供 Office 预览接口测试（服务端读取）"""
    d = os.path.join(WORK, 'office_fixtures')
    os.makedirs(d, exist_ok=True)
    doc_xml = ('<?xml version="1.0" encoding="UTF-8"?><w:document><w:body>'
               '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>项目计划</w:t></w:r></w:p>'
               '<w:p><w:r><w:t>第一段</w:t></w:r></w:p>'
               '<w:tbl>'
               '<w:tr><w:tc><w:p><w:r><w:t>姓名</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>年龄</w:t></w:r></w:p></w:tc></w:tr>'
               '<w:tr><w:tc><w:p><w:r><w:t>张三</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>30</w:t></w:r></w:p></w:tc></w:tr>'
               '</w:tbl></w:body></w:document>')
    with zipfile.ZipFile(os.path.join(d, 'sample.docx'), 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('word/document.xml', doc_xml)
    sheet_xml = ('<?xml version="1.0"?><worksheet><sheetData>'
                 '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42</v></c></row>'
                 '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" t="str"><v>ok</v></c></row>'
                 '<row r="3"><c r="A3" t="inlineStr"><is><t>内联</t></is></c><c r="C3" t="b"><v>1</v></c></row>'
                 '</sheetData></worksheet>')
    with zipfile.ZipFile(os.path.join(d, 'sample.xlsx'), 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('xl/workbook.xml', '<workbook><sheets><sheet name="统计&amp;汇总" sheetId="1" r:id="rId1"/></sheets></workbook>')
        z.writestr('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>')
        z.writestr('xl/sharedStrings.xml', '<sst><si><t>姓名</t></si><si><t>Alice</t></si></sst>')
        z.writestr('xl/worksheets/sheet1.xml', sheet_xml)
    slide1 = ('<p:sld><p:cSld><p:spTree><p:sp><p:txBody>'
              '<a:p><a:r><a:t>标题一</a:t></a:r></a:p>'
              '<a:p><a:r><a:t>要点 A</a:t></a:r></a:p>'
              '</p:txBody></p:sp></p:spTree></p:cSld></p:sld>')
    slide2 = ('<p:sld><p:cSld><p:spTree><p:sp><p:txBody>'
              '<a:p><a:r><a:t>第二页</a:t></a:r></a:p>'
              '</p:txBody></p:sp></p:spTree></p:cSld></p:sld>')
    with zipfile.ZipFile(os.path.join(d, 'sample.pptx'), 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('ppt/slides/slide1.xml', slide1)
        z.writestr('ppt/slides/slide2.xml', slide2)


def main():
    shutil.rmtree(WORK, ignore_errors=True)
    os.makedirs(WORK)
    make_office_fixtures()
    with zipfile.ZipFile(HAP) as z:
        zip_bytes = z.read('resources/rawfile/webdav.zip')
    zip_path = os.path.join(WORK, 'webdav.zip')
    open(zip_path, 'wb').write(zip_bytes)
    with zipfile.ZipFile(zip_path) as z:
        z.extractall(os.path.join(WORK, 'app'))
    patch_path = os.path.join(WORK, 'https_patch.js')
    open(patch_path, 'w').write(PATCH_JS)

    env = dict(os.environ)
    env.update({
        'PORT': str(WD_PORT), 'ADMIN_PORT': str(ADM_PORT), 'ADMIN_PASSWORD': ADMIN_PW,
        'DAEMON': '1', 'NODE_OPTIONS': '--require ' + patch_path,
        'WEBDAV_AUTO_INDEX_DEBOUNCE_MS': '1000',
        # 6.0.3 公开版：无内置凭据，BYO 默认开启，注入示例自建凭据供运行期冒烟
        'CLOUDDOCK_PUBLIC_EDITION': '1', 'CLOUDDOCK_BYO_CREDENTIALS': '1',
        'WEBDAV_OAUTH_CREDENTIALS_FILE': os.path.join(WORK, 'oauth-credentials.json'),
        'WEBDAV_CLIENT_ID': '99998888', 'WEBDAV_CLIENT_SECRET': '0123456789abcdef0123456789abcdef',
    })
    app_dir = os.path.join(WORK, 'app')
    log_path = os.path.join(WORK, 'stdout.log')
    log_f = open(log_path, 'w')
    proc = subprocess.Popen(['node', 'gui.js'], cwd=app_dir, env=env, stdout=log_f, stderr=subprocess.STDOUT)
    try:
        ok = wait_port(ADM_PORT) and wait_port(WD_PORT)
        check(ok, '服务在沙箱端口启动（WebDAV %d / 管理 %d）' % (WD_PORT, ADM_PORT))
        if not ok:
            print(open(log_path).read()[-2000:])
            return finish(proc)

        adm = Client(ADM_PORT)
        wd = Client(WD_PORT)

        # 1) 未登录访问首页重定向到 /login
        st, h, _ = adm.req('GET', '/')
        check(st in (301, 302) and h.get('Location') == '/login', '未登录访问 / 重定向到 /login', 'status=%s loc=%s' % (st, h.get('Location')))
        st, h, body = adm.req('GET', '/api/users')
        check(st in (301, 302), '未登录访问 /api/users 被拦截', 'status=%s' % st)
        st, h, _ = adm.req('GET', '/api/drive/thumbnail?username=tester&fileId=photo_1')
        check(st in (301, 302), '未登录访问缩略图接口被拦截', 'status=%s' % st)
        st, h, _ = adm.req('GET', '/api/drive/content?username=tester&fileId=photo_1&name=photo.jpg')
        check(st in (301, 302), '未登录访问文件内容接口被拦截', 'status=%s' % st)
        st, h, _ = adm.req('POST', '/api/drive/save-download', body={'username': 'tester', 'fileId': 'photo_1'})
        check(st in (301, 302), '未登录访问下载暂存接口被拦截', 'status=%s' % st)
        st, h, _ = adm.req('GET', '/api/drive/office?username=tester&fileId=office_docx&name=plan.docx')
        check(st in (301, 302), '未登录访问 Office 预览接口被拦截', 'status=%s' % st)
        st, h, _ = adm.req('GET', '/api/oauth/credentials')
        check(st in (301, 302), '未登录访问 BYO 凭据接口被拦截', 'status=%s' % st)

        # 2) 登录页与错误密码（含 CSRF 双提交）
        import re
        st, _, body = adm.req('GET', '/login')
        login_html = body.decode('utf-8')
        m = re.search(r'name="_csrf" value="([^"]+)"', login_html)
        login_csrf = m.group(1) if m else ''
        check(st == 200 and '管理后台登录' in login_html and login_csrf, '登录页可访问且包含 CSRF token')
        st, _, body = adm.req('POST', '/login', body='password=wrong&_csrf=' + login_csrf,
                              headers={'Content-Type': 'application/x-www-form-urlencoded'})
        check(st == 200 and '密码错误' in body.decode('utf-8') and 'class="err"' in body.decode('utf-8'), '错误密码返回 .err 红字提示')
        st, h, body = adm.req('POST', '/login', body='password=' + ADMIN_PW + '&_csrf=' + login_csrf,
                              headers={'Content-Type': 'application/x-www-form-urlencoded'})
        check(st in (301, 302) and h.get('Location') == '/', '正确密码登录成功并跳转 /', 'status=%s loc=%s' % (st, h.get('Location')))
        st, h, body = adm.req('GET', '/')
        html = body.decode('utf-8')
        m = re.search(r'<meta name="csrf-token" content="([^"]*)"', html)
        adm.csrf = m.group(1) if m else ''
        check(st == 200 and '账号管理' in html and 'configText' in html and adm.csrf, '管理首页渲染完整且含 CSRF meta')
        check('no-store' in (h.get('Cache-Control') or ''), '管理首页响应禁缓存（防 WebView 旧页面）', 'cc=%s' % h.get('Cache-Control'))
        check('id="batchDownloadBtn"' in html and 'id="foldersBatchDownloadBtn"' in html
              and html.count('class="download-icon" width="16" height="16"') >= 2,
              '批量栏下载按钮模板含 16px 下载图标（5.3.1）')
        st, h, css_body = adm.req('GET', '/static/css/tokens.css')
        check(st == 200 and b'--bg' in css_body, '管理页静态 CSS 可访问')
        st, h2, js_body = adm.req('GET', '/static/js/app.js')
        check(st == 200 and b'__webdavSetTheme' in js_body, '管理页静态 JS 可访问')
        check('no-cache' in (h2.get('Cache-Control') or ''), '管理页静态 JS 强制协商缓存', 'cc=%s' % h2.get('Cache-Control'))
        st, _, i18n_body = adm.req('GET', '/api/i18n?lang=en')
        check(st == 200 and b'"login_title"' in i18n_body, '管理页 i18n 接口可用')

        # 3) 初始状态
        st, _, body = adm.req('GET', '/api/status')
        j = json.loads(body)
        check(st == 200 and j.get('running') is True and j.get('storageMode') == 'standard'
              and j.get('configUnavailable') is False,
              '/api/status 显示运行中且存储模式默认标准（storageMode=standard）', str(j))
        st, _, body = adm.req('GET', '/api/config/export')
        empty_export = json.loads(body)
        check(st == 200 and empty_export.get('version') == 2 and empty_export.get('users') == [], '空配置导出为 v2 空对象')
        users_file = os.path.join(app_dir, 'users.json')
        check(not os.path.exists(users_file), '初始无 users.json')

        # 4) 非法导入：JSON 语法错误 / 结构错误，均不应写盘
        st, _, body = adm.req('POST', '/api/config/import', body={'config': '{bad json'})
        check(st == 400 and 'error' in json.loads(body), '导入非法 JSON 返回 400', body.decode('utf-8')[:120])
        st, _, body = adm.req('POST', '/api/config/import', body={'config': json.dumps([{'username': 'a'}])})
        check(st == 400 and '缺少 password' in json.loads(body).get('error', ''), '导入缺 password 项被拒绝', body.decode('utf-8')[:160])
        st, _, body = adm.req('POST', '/api/config/import', body={'config': json.dumps([
            {'username': 'dup', 'password': 'p1', 'token': {'access_token': 'x'}},
            {'username': 'DUP', 'password': 'p2', 'token': {'access_token': 'y'}}])})
        check(st == 400 and '重复' in json.loads(body).get('error', ''), '大小写重复用户名被拒绝', body.decode('utf-8')[:160])
        check(not os.path.exists(users_file), '非法导入后未写入 users.json')

        # 5) 合法导入：原子写 + 备份 + token 刷新 + 用户信息刷新
        cfg = [{'username': 'tester', 'password': 'pw123456', 'token': {
            'access_token': 'old_at', 'refresh_token': 'old_rt', 'expires_in': 3600}}]
        st, _, body = adm.req('POST', '/api/config/import', body={'config': json.dumps(cfg)})
        j = json.loads(body)
        check(st == 200 and j.get('success') is True and j.get('count') == 1, '合法配置导入成功', body.decode('utf-8')[:200])
        check(os.path.isfile(users_file), '导入后生成 users.json')
        saved_doc = json.loads(open(users_file, encoding='utf-8').read())
        check(saved_doc.get('version') == 2 and isinstance(saved_doc.get('users'), list), 'users.json 写入 v2 包装结构', str(saved_doc.keys()))
        saved = saved_doc.get('users') or []
        check(saved and saved[0]['token']['access_token'] == 'patched_at', '导入后 token 已刷新并落盘', str(saved and saved[0]['token']))
        check(saved and saved[0].get('huawei', {}).get('storageQuota', {}).get('userCapacity') == 20000000000,
              '导入后拉取到最新存储用量', str(saved and saved[0].get('huawei')))
        check(not os.path.exists(users_file + '.tmp'), '原子写临时文件已清理')

        # 5.1) 导入账号后自动完成一次索引分析
        auto_ready = False
        auto_job_seen = {}
        for _ in range(80):
            st, _, body = adm.req('GET', '/api/drive/storage-analysis/index-status')
            aj = json.loads(body)
            ajob = aj.get('job') or {}
            if ajob:
                auto_job_seen = ajob
            if aj.get('autoUpdate', {}).get('enabled') and ajob.get('trigger') == 'import' and ajob.get('state') == 'done':
                auto_ready = True
                break
            time.sleep(0.2)
        check(auto_ready, '导入账号后自动触发并完成一次索引分析', json.dumps(auto_job_seen)[:240])
        st, _, body = adm.req('GET', '/api/users')
        j = json.loads(body)
        check(st == 200 and len(j) == 1 and j[0]['username'] == 'tester' and j[0]['huawei']['user']['displayName'] == '测试账号',
              '/api/users 返回导入账号与华为账号信息', body.decode('utf-8')[:160])

        # 6) 第二次导入：旧文件备份到 .bak
        before = open(users_file, 'rb').read()
        cfg2 = [{'username': 'tester', 'password': 'pw123456', 'token': {
            'access_token': 'old_at2', 'refresh_token': 'old_rt2', 'expires_in': 3600}},
            {'username': 'second', 'password': 'pw2', 'token': {
                'access_token': 'old_at3', 'refresh_token': 'old_rt3', 'expires_in': 3600}}]
        st, _, body = adm.req('POST', '/api/config/import', body={'config': json.dumps(cfg2)})
        j = json.loads(body)
        check(st == 200 and j.get('count') == 2, '二次导入 2 个账号成功', body.decode('utf-8')[:160])
        res_list = j.get('results') or []
        check(len(res_list) == 2 and all(r.get('ok') for r in res_list), '导入结果按账号返回刷新结果', str(res_list))
        bak_ok = os.path.isfile(users_file + '.bak')
        bak_json = None
        if bak_ok:
            try:
                bak_json = json.loads(open(users_file + '.bak', encoding='utf-8').read())
            except Exception:
                bak_ok = False
        bak_users = bak_json.get('users') if isinstance(bak_json, dict) else bak_json
        check(bak_ok and isinstance(bak_users, list) and len(bak_users) >= 1,
              '二次导入生成有效 users.json.bak（备份上一版配置）', 'bak=%s' % (bak_users and [u.get('username') for u in bak_users]))
        saved2_doc = json.loads(open(users_file, encoding='utf-8').read())
        saved2 = saved2_doc.get('users') or []
        check(saved2_doc.get('version') == 2 and len(saved2) == 2 and all(u['token']['access_token'] == 'patched_at' for u in saved2),
              '二次导入后 2 个账号 token 均已刷新')

        # 6.1) 配置备份列表与手动恢复（恢复后再恢复 pre-restore 快照回到 2 个账号）
        st, _, body = adm.req('GET', '/api/config/backups')
        bj = json.loads(body)
        backups = bj.get('backups') or []
        one_user = next((b for b in backups if b.get('valid') and b.get('userCount') == 1), None)
        check(st == 200 and bj.get('ok') is True and one_user is not None,
              '配置备份列表返回可恢复快照', str([(b.get('name'), b.get('userCount')) for b in backups[:3]]))
        st, _, body = adm.req('POST', '/api/config/backups/restore', body={'name': one_user['name'] if one_user else ''})
        rj = json.loads(body)
        check(st == 200 and rj.get('ok') is True and rj.get('count') == 1,
              '手动恢复 1 账号备份成功', body.decode('utf-8')[:160])
        pre_restore = rj.get('preRestore') or ''
        check(bool(pre_restore) and pre_restore != (one_user['name'] if one_user else '') and os.path.isfile(os.path.join(os.path.dirname(users_file), pre_restore)),
              '恢复前自动生成独立的 pre-restore 快照', pre_restore)
        st, _, body = adm.req('POST', '/api/config/backups/restore', body={'name': pre_restore})
        rj2 = json.loads(body)
        check(st == 200 and rj2.get('ok') is True and rj2.get('count') == 2,
              '恢复 pre-restore 快照回到 2 个账号', body.decode('utf-8')[:160])

        # 7) 写盘失败回滚：把 users.json.tmp 占位成目录，使 saveConfig 失败
        before_bytes = open(users_file, 'rb').read()
        tmp_block = users_file + '.tmp'
        os.makedirs(tmp_block)
        st, _, body = adm.req('POST', '/api/config/import', body={'config': json.dumps(cfg)})
        os.rmdir(tmp_block)
        check(st == 400, '写盘失败时导入返回 400', 'status=%s body=%s' % (st, body.decode('utf-8')[:120]))
        st, _, body = adm.req('GET', '/api/users')
        j = json.loads(body)
        check(len(j) == 2, '写盘失败后内存配置回滚为旧值（仍 2 个账号）', str([u['username'] for u in j]))
        check(open(users_file, 'rb').read() == before_bytes, '写盘失败后 users.json 未被破坏')

        # 8) 导出配置
        st, h, body = adm.req('GET', '/api/config/export')
        exported = json.loads(body)
        check(st == 200 and exported.get('version') == 2 and len(exported.get('users') or []) == 2, '导出配置返回 v2 当前 2 个账号')

        # 9) 服务启停 API
        st, _, body = adm.req('POST', '/api/stop')
        j = json.loads(body)
        check(st == 200 and j.get('success') is True, '/api/stop 停止成功', body.decode('utf-8')[:120])
        st, _, body = adm.req('GET', '/api/status')
        check(json.loads(body).get('running') is False, '停止后 /api/status 为停止态')
        st, _, body = adm.req('POST', '/api/start')
        j = json.loads(body)
        check(st == 200 and j.get('success') is True, '/api/start 重新启动成功', body.decode('utf-8')[:120])
        st, _, body = adm.req('GET', '/api/status')
        check(json.loads(body).get('running') is True, '重启后 /api/status 为运行态')

        # 10) WebDAV 协议基础响应
        st, h, _ = wd.req('OPTIONS', '/')
        check(st == 200 and 'PROPFIND' in (h.get('Allow') or '') and h.get('DAV', '').startswith('1'),
              'WebDAV OPTIONS 返回 DAV 能力', 'status=%s dav=%s' % (st, h.get('DAV')))
        st, h, _ = wd.req('PROPFIND', '/', headers={'Depth': '1'})
        check(st == 401, '未认证 PROPFIND 返回 401', 'status=%s' % st)

        # 10.1) 4.2.6 所有功能默认开启且不可关闭；刷新设置
        st, _, body = adm.req('GET', '/api/features')
        fj = json.loads(body)
        fmap = fj.get('features', {})
        check(st == 200 and fj.get('ok') is True and fmap.get('recycleBin') is True
              and fmap.get('favorite') is True and fmap.get('readonlyAccounts') is True
              and fmap.get('storageAnalysis') is True
              and 'search' not in fmap and 'historyVersions' not in fmap and 'share' not in fmap
              and 'batch' not in fmap and 'auditLog' not in fmap,
              '所有功能默认开启且功能开关模块已移除', body.decode('utf-8')[:200])
        st, _, body = adm.req('POST', '/api/features', body={'name': 'search', 'enabled': False})
        check(st == 400, '搜索功能开关已移除并拒绝设置', body.decode('utf-8')[:120])
        st, _, body = adm.req('POST', '/api/features', body={'name': 'recycleBin', 'enabled': False})
        check(st == 200 and json.loads(body).get('features', {}).get('recycleBin') is True,
              '回收站功能不可关闭', body.decode('utf-8')[:160])
        st, _, body = adm.req('GET', '/api/drive/recycle?username=tester')
        check(st == 200, '回收站接口默认可用', body.decode('utf-8')[:160])
        st, _, body = adm.req('POST', '/api/features', body={'name': 'notAFeature', 'enabled': True})
        check(st == 400, '未知功能开关被拒绝', body.decode('utf-8')[:120])

        st, _, body = adm.req('GET', '/api/settings/refresh')
        rset = json.loads(body)
        check(st == 200 and rset.get('settings', {}).get('refreshIntervalMinutes') == 0,
              '定时刷新默认关闭', body.decode('utf-8')[:160])
        st, _, body = adm.req('POST', '/api/settings/refresh', body={'refreshIntervalMinutes': 360})
        rset = json.loads(body)
        check(st == 200 and rset.get('settings', {}).get('refreshIntervalMinutes') == 360
              and bool(rset.get('settings', {}).get('nextRunAt')),
              '定时刷新间隔保存并计算 nextRunAt', body.decode('utf-8')[:200])
        st, _, body = adm.req('POST', '/api/settings/refresh', body={'refreshIntervalMinutes': 5})
        check(st == 400, '非法刷新间隔被拒绝', body.decode('utf-8')[:120])

        # 10.2) 全部刷新后台任务与 token 状态
        st, _, body = adm.req('POST', '/api/users/refresh-all', body={})
        rj = json.loads(body)
        job_id = rj.get('jobId') or ''
        check(st in (202, 409) and bool(job_id), '全部刷新创建后台任务或返回运行中任务', body.decode('utf-8')[:160])
        job = {}
        st2 = 0
        if job_id:
            for _ in range(30):
                st2, _, body2 = adm.req('GET', '/api/users/refresh-status?jobId=' + job_id)
                job = json.loads(body2)
                if job.get('state') in ('done', 'failed'):
                    break
                time.sleep(0.2)
        check(st2 == 200 and job.get('total') == 2 and job.get('done') == 2 and job.get('okCount') == 2
              and len(job.get('results') or []) == 2,
              '全部刷新任务返回逐账号结果', json.dumps(job)[:240])
        st, _, body = adm.req('GET', '/api/users')
        users_now = json.loads(body)
        check(st == 200 and len(users_now) == 2 and all(u.get('tokenStatus', {}).get('status') == 'valid' for u in users_now),
              '用户列表返回 tokenStatus 且刷新后为 valid', body.decode('utf-8')[:240])
        st, _, body = adm.req('GET', '/api/summary')
        sm = json.loads(body)
        check(st == 200 and sm.get('tokenSummary', {}).get('total') == 2 and sm.get('tokenSummary', {}).get('valid') == 2,
              'summary 返回 tokenSummary 汇总', body.decode('utf-8')[:200])

        # 10.3) 回收站、搜索收藏、存储分析、批量与审计
        st, _, body = adm.req('GET', '/api/drive/recycle?username=tester')
        rec = json.loads(body)
        check(st == 200 and len(rec.get('files') or []) == 1 and rec['files'][0].get('id') == 'recycle_1',
              '回收站列表返回文件', body.decode('utf-8')[:200])
        st, _, body = adm.req('POST', '/api/drive/recycle/restore', body={'username': 'tester', 'ids': ['recycle_1']})
        check(st == 200 and json.loads(body).get('okCount') == 1, '回收站恢复文件成功', body.decode('utf-8')[:160])
        st, _, body = adm.req('POST', '/api/drive/recycle/delete', body={'username': 'tester', 'ids': ['recycle_1']})
        check(st == 400 and json.loads(body).get('code') == 'confirm_required',
              '彻底删除缺少确认词返回 400', body.decode('utf-8')[:160])
        st, _, body = adm.req('POST', '/api/drive/recycle/delete', body={'username': 'tester', 'ids': ['recycle_1'], 'confirmWord': 'DELETE'})
        check(st == 200 and json.loads(body).get('okCount') == 1, '彻底删除带确认词成功', body.decode('utf-8')[:160])
        st, _, body = adm.req('POST', '/api/drive/recycle/empty', body={'username': 'tester'})
        check(st == 400 and json.loads(body).get('code') == 'confirm_required',
              '清空回收站缺少确认词返回 400', body.decode('utf-8')[:160])
        st, _, body = adm.req('POST', '/api/drive/recycle/empty', body={'username': 'tester', 'confirmWord': 'EMPTY'})
        check(st == 200 and json.loads(body).get('ok') is True, '清空回收站带确认词成功', body.decode('utf-8')[:160])

        st, _, body = adm.req('GET', '/api/drive/search?username=tester&q=photo')
        sj = json.loads(body)
        check(st == 200 and len(sj.get('files') or []) == 1 and sj['files'][0].get('id') == 'file_1',
              '搜索接口返回文件', body.decode('utf-8')[:200])
        check(sj.get('total') == 1 and sj.get('page') == 1 and sj.get('pageSize') == 10 and sj.get('hasMore') is False,
              '搜索接口返回分页元数据', body.decode('utf-8')[:200])
        st, _, body = adm.req('GET', '/api/drive/search?username=tester&q=photo&page=1&pageSize=1')
        sj = json.loads(body)
        check(st == 200 and len(sj.get('files') or []) == 1 and sj.get('pageSize') == 1 and sj.get('hasMore') is False,
              '搜索接口支持 page/pageSize 分页', body.decode('utf-8')[:200])
        st, _, body = adm.req('GET', '/api/drive/search?username=tester&q=ep')
        ej = json.loads(body)
        check(st == 200 and len(ej.get('files') or []) == 0 and ej.get('total') == 0,
              '搜索接口过滤文件名不含关键词的模糊结果', body.decode('utf-8')[:200])

        # 5.1.0) 缩略图代理（Thumbnail:get）：鉴权、缓存头与降级
        st, h, body = adm.req('GET', '/api/drive/thumbnail?username=tester&fileId=photo_1')
        check(st == 200 and (h.get('Content-Type') or '') == 'image/png'
              and body[:8] == b'\x89PNG\r\n\x1a\n'
              and 'private' in (h.get('Cache-Control') or '')
              and (h.get('X-Content-Type-Options') or '') == 'nosniff',
              '缩略图接口返回图片字节并带私有缓存头',
              'status=%s ct=%s len=%s' % (st, h.get('Content-Type'), len(body)))
        st, h, body = adm.req('GET', '/api/drive/thumbnail?username=tester&fileId=file_no_thumb')
        check(st == 404 and json.loads(body).get('code') == 'thumbnail_unavailable',
              '无缩略图时返回 404 供前端降级图标', body.decode('utf-8')[:160])
        st, _, body = adm.req('GET', '/api/drive/thumbnail?username=tester')
        check(st == 400 and json.loads(body).get('code') == 'missing_id',
              '缩略图缺 fileId 返回 400', body.decode('utf-8')[:160])
        st, _, body = adm.req('GET', '/api/drive/thumbnail?username=ghost&fileId=photo_1')
        check(st == 404 and json.loads(body).get('code') == 'user_not_found',
              '缩略图未知账号返回 404', body.decode('utf-8')[:160])

        # 5.2.0) 文件内容流式代理：内联预览/附件下载/Range/类型安全降级
        content_path = '/api/drive/content?username=tester&fileId=photo_1&name=photo.jpg&disposition=inline'
        st, h, body = adm.req('GET', content_path)
        check(st == 200 and (h.get('Content-Type') or '') == 'image/jpeg'
              and body == b'HELLO-CONTENT-0123456789'
              and (h.get('Content-Disposition') or '').startswith('inline;')
              and (h.get('X-Content-Type-Options') or '') == 'nosniff'
              and (h.get('X-Frame-Options') or '') == 'SAMEORIGIN'
              and "default-src 'none'" in (h.get('Content-Security-Policy') or '')
              and 'no-store' in (h.get('Cache-Control') or ''),
              '内容接口内联返回文件字节与安全响应头',
              'status=%s ct=%s cd=%s len=%s' % (st, h.get('Content-Type'), h.get('Content-Disposition'), len(body)))
        st, h, body = adm.req('GET', content_path, headers={'Range': 'bytes=0-4'})
        check(st == 206 and body == b'HELLO' and (h.get('Content-Range') or '') == 'bytes 0-4/24'
              and (h.get('Accept-Ranges') or '') == 'bytes',
              '内容接口透传 Range 支持音视频拖动',
              'status=%s range=%s body=%s' % (st, h.get('Content-Range'), body))
        st, h, body = adm.req('GET', '/api/drive/content?username=tester&fileId=evil_html&name=evil.html&disposition=inline')
        check(st == 200 and (h.get('Content-Type') or '').startswith('text/plain') and b'<script>' in body,
              'HTML 文件内联降级为 text/plain 不执行脚本', 'status=%s ct=%s' % (st, h.get('Content-Type')))
        st, h, body = adm.req('GET', '/api/drive/content?username=tester&fileId=plain_bin&name=archive.zip&disposition=inline')
        check(st == 200 and (h.get('Content-Disposition') or '').startswith('attachment;')
              and (h.get('Content-Type') or '') == 'application/zip',
              '不可内联类型强制降级为附件下载',
              'status=%s cd=%s ct=%s' % (st, h.get('Content-Disposition'), h.get('Content-Type')))
        st, h, body = adm.req('GET', '/api/drive/content?username=tester&fileId=note_txt&name=' + urllib.parse.quote('测试 文档.txt') + '&disposition=attachment')
        check(st == 200 and "filename*=UTF-8''%E6%B5%8B%E8%AF%95%20%E6%96%87%E6%A1%A3.txt" in (h.get('Content-Disposition') or '')
              and (h.get('Content-Disposition') or '').startswith('attachment;'),
              '附件下载文件名 UTF-8 编码安全', 'cd=%s' % h.get('Content-Disposition'))
        st, _, body = adm.req('GET', '/api/drive/content?username=tester')
        check(st == 400 and json.loads(body).get('code') == 'missing_id', '内容接口缺 fileId 返回 400', body.decode('utf-8')[:120])
        st, _, body = adm.req('GET', '/api/drive/content?username=tester&fileId=a/b')
        check(st == 400 and json.loads(body).get('code') == 'invalid_id', '内容接口非法 fileId 返回 400', body.decode('utf-8')[:120])
        st, _, body = adm.req('GET', '/api/drive/content?username=ghost&fileId=photo_1')
        check(st == 404 and json.loads(body).get('code') == 'user_not_found', '内容接口未知账号返回 404', body.decode('utf-8')[:120])

        # 5.2.0) 下载/外部应用打开前置落盘（沙箱 downloads）
        st, _, body = adm.req('POST', '/api/drive/save-download', body={'username': 'tester', 'fileId': 'photo_1', 'fileName': '../../evil photo.jpg'})
        sj = json.loads(body)
        saved_path = sj.get('path') or ''
        check(st == 200 and sj.get('ok') is True and sj.get('name') == 'evil photo.jpg'
              and saved_path.startswith(os.path.join(WORK, 'app', 'downloads') + os.sep)
              and os.path.isfile(saved_path) and open(saved_path, 'rb').read() == b'HELLO-CONTENT-0123456789'
              and sj.get('size') == 24,
              '下载暂存接口清洗文件名并落盘到沙箱 downloads',
              'status=%s name=%s path=%s' % (st, sj.get('name'), saved_path[-60:]))
        st, _, body = adm.req('POST', '/api/drive/save-download', body={'username': 'tester'})
        check(st == 400 and json.loads(body).get('code') == 'missing_id',
              '下载暂存缺 fileId 返回 400', body.decode('utf-8')[:120])

        # 5.3.0) Office 在线预览（docx/xlsx/pptx）：结构解析、损坏降级与参数校验
        st, _, body = adm.req('GET', '/api/drive/office?username=tester&fileId=office_docx&name=plan.docx')
        oj = json.loads(body)
        check(st == 200 and oj.get('ok') is True and oj.get('kind') == 'word'
              and any(b.get('text') == '项目计划' and b.get('style') == 1 for b in (oj.get('blocks') or []))
              and any(b.get('t') == 'table' and b.get('rows') == [['姓名', '年龄'], ['张三', '30']] for b in (oj.get('blocks') or [])),
              'Office docx 预览返回标题/段落/表格结构', body.decode('utf-8')[:220])
        st, _, body = adm.req('GET', '/api/drive/office?username=tester&fileId=office_xlsx&name=data.xlsx')
        oj = json.loads(body)
        xsheet = (oj.get('sheets') or [{}])[0]
        check(st == 200 and oj.get('kind') == 'sheet' and xsheet.get('name') == '统计&汇总'
              and xsheet.get('rows') == [['姓名', '42'], ['Alice', 'ok'], ['内联', '', 'TRUE']],
              'Office xlsx 预览返回工作表与单元格', body.decode('utf-8')[:220])
        st, _, body = adm.req('GET', '/api/drive/office?username=tester&fileId=office_pptx&name=deck.pptx')
        oj = json.loads(body)
        check(st == 200 and oj.get('kind') == 'slides' and len(oj.get('slides') or []) == 2
              and '标题一' in ((oj.get('slides') or [{}])[0].get('lines') or []),
              'Office pptx 预览返回幻灯片文本', body.decode('utf-8')[:220])
        st, _, body = adm.req('GET', '/api/drive/office?username=tester&fileId=office_bad&name=bad.docx')
        check(st == 422 and json.loads(body).get('code') == 'office_unavailable',
              '损坏/非压缩 Office 文件返回 422 不可预览', body.decode('utf-8')[:160])
        st, _, body = adm.req('GET', '/api/drive/office?username=tester')
        check(st == 400 and json.loads(body).get('code') == 'missing_id', 'Office 预览缺 fileId 返回 400', body.decode('utf-8')[:120])
        st, _, body = adm.req('GET', '/api/drive/office?username=tester&fileId=a/b&name=a.docx')
        check(st == 400 and json.loads(body).get('code') == 'invalid_id', 'Office 预览非法 fileId 返回 400', body.decode('utf-8')[:120])
        st, _, body = adm.req('GET', '/api/drive/office?username=ghost&fileId=office_docx&name=plan.docx')
        check(st == 404 and json.loads(body).get('code') == 'user_not_found', 'Office 预览未知账号返回 404', body.decode('utf-8')[:120])

        # 5.3.0) 大文件外部打开提速：5MB 走并发 Range 分块，二次命中缓存
        st, _, body = adm.req('POST', '/api/drive/save-download', body={'username': 'tester', 'fileId': 'big_video', 'fileName': 'big.mp4'})
        bj = json.loads(body)
        big_path = bj.get('path') or ''
        check(st == 200 and bj.get('ok') is True and bj.get('size') == 5 * 1024 * 1024
              and bj.get('cached') is False and (bj.get('chunks') or 0) >= 2
              and os.path.isfile(big_path) and open(big_path, 'rb').read() == b'A' * (5 * 1024 * 1024),
              '大文件下载走并发分块且内容完整',
              'status=%s size=%s chunks=%s cached=%s' % (st, bj.get('size'), bj.get('chunks'), bj.get('cached')))
        st, _, body = adm.req('POST', '/api/drive/save-download', body={'username': 'tester', 'fileId': 'big_video', 'fileName': 'big.mp4'})
        bj2 = json.loads(body)
        check(st == 200 and bj2.get('cached') is True and bj2.get('path') == big_path and bj2.get('chunks') == 0,
              '大文件重复打开复用沙箱缓存不再回源', body.decode('utf-8')[:200])

        # 5.3.0) BYO 凭据前置：私有构建默认关闭，状态不含 secret，保存/清除被拒绝
        st, _, body = adm.req('GET', '/api/oauth/credentials')
        bs = json.loads(body)
        check(st == 200 and bs.get('enabled') is True and bs.get('configured') is True
              and bs.get('source') == 'env' and bs.get('builtinAvailable') is False
              and 'clientSecret' not in bs,
              '公开版 BYO 默认开启且示例凭据不回显 secret', body.decode('utf-8')[:180])
        st, _, body = adm.req('POST', '/api/oauth/credentials', body={'clientId': '99998888',
              'clientSecret': '0123456789abcdef0123456789abcdef', 'redirectUri': 'http://127.0.0.1:53682/'})
        check(st == 200 and json.loads(body).get('configured') is True,
              '公开版保存 BYO 凭据成功', body.decode('utf-8')[:160])
        st, _, body = adm.req('POST', '/api/oauth/credentials/reset', body={})
        check(st == 200 and json.loads(body).get('hasFile') is False,
              '公开版清除 BYO 凭据成功', body.decode('utf-8')[:160])

        st, _, body = adm.req('POST', '/api/drive/favorite', body={'username': 'tester', 'id': 'file_1', 'favorite': True})
        check(st == 200 and json.loads(body).get('ok') is True, '收藏接口成功', body.decode('utf-8')[:160])
        st, _, body = adm.req('GET', '/api/drive/storage-analysis?username=tester')
        aj = json.loads(body)
        check(st == 200 and aj.get('fileCount', 0) >= 2 and any(c.get('key') == 'image' for c in (aj.get('categories') or [])),
              '存储分析全盘扫描返回文件统计', body.decode('utf-8')[:240])

        # 10.3.1) 全盘索引：单账号根目录 /、多账号 /账号名/
        st, _, body = adm.req('POST', '/api/drive/storage-analysis/index', body={'username': 'tester'})
        ij = json.loads(body)
        index_job_id = ij.get('jobId') or ''
        check(st in (202, 409) and bool(index_job_id), '单账号索引任务创建成功', body.decode('utf-8')[:160])
        index_job = {}
        st2 = 0
        if index_job_id:
            for _ in range(60):
                st2, _, body2 = adm.req('GET', '/api/drive/storage-analysis/index-status?jobId=' + index_job_id)
                index_job = json.loads(body2)
                if index_job.get('state') in ('done', 'failed'):
                    break
                time.sleep(0.2)
        check(st2 == 200 and index_job.get('state') == 'done' and index_job.get('result', {}).get('fileCount', 0) >= 2,
              '单账号全盘索引构建完成且无扫描上限', json.dumps(index_job)[:240])
        st, _, body = adm.req('GET', '/api/drive/storage-analysis/index/tree?username=tester&path=/')
        tree = json.loads(body)
        entries = tree.get('entries') or []
        folder = next((e for e in entries if e.get('type') == 'folder' and e.get('name') == 'Photos'), None)
        check(st == 200 and folder is not None and folder.get('path') == '/Photos/',
              '单账号索引根目录直接展示根目录内容', body.decode('utf-8')[:240])
        st, _, body = adm.req('GET', '/api/drive/storage-analysis/index/tree?username=tester&path=/Photos/')
        sub = json.loads(body)
        check(st == 200 and any(e.get('name') == 'inside.jpg' for e in (sub.get('entries') or [])),
              '点击文件夹后返回下级目录', body.decode('utf-8')[:240])

        st, _, body = adm.req('GET', '/api/drive/storage-analysis/index?username=tester')
        saved_index = json.loads(body)
        check(st == 200 and saved_index.get('ready') is True
              and saved_index.get('result', {}).get('fileCount', 0) >= 2,
              '已保存的索引可直接读取', body.decode('utf-8')[:200])
        check(os.path.exists(os.path.join(WORK, 'app', 'webdav-index.json')),
              '全盘索引已持久化到 webdav-index.json')

        st, _, body = adm.req('POST', '/api/drive/storage-analysis/index', body={})
        ij2 = json.loads(body)
        all_job_id = ij2.get('jobId') or ''
        all_job = {}
        st3 = 0
        if all_job_id:
            for _ in range(60):
                st3, _, body2 = adm.req('GET', '/api/drive/storage-analysis/index-status?jobId=' + all_job_id)
                all_job = json.loads(body2)
                if all_job.get('state') in ('done', 'failed'):
                    break
                time.sleep(0.2)
        check(st3 == 200 and all_job.get('state') == 'done' and all_job.get('total') == 2,
              '全部账号索引任务构建完成', json.dumps(all_job)[:200])
        st, _, body = adm.req('GET', '/api/drive/storage-analysis/index/tree?username=&path=/')
        all_tree = json.loads(body)
        names = [e.get('name') for e in (all_tree.get('entries') or [])]
        check(st == 200 and 'tester' in names and 'second' in names,
              '多账号索引根目录按账号名展示', body.decode('utf-8')[:240])
        st, _, body = adm.req('GET', '/api/drive/storage-analysis/index/tree?username=&path=/tester/')
        acct_tree = json.loads(body)
        check(st == 200 and any(e.get('name') == 'Photos' for e in (acct_tree.get('entries') or [])),
              '多账号索引进入账号后展示该账号根目录', body.decode('utf-8')[:240])
        st, _, body = adm.req('POST', '/api/drive/batch', body={'username': 'tester', 'action': 'favorite', 'ids': ['file_1']})
        bj = json.loads(body)
        check(st == 200 and bj.get('okCount') == 1, '批量操作返回逐项结果', body.decode('utf-8')[:200])
        st, _, body = adm.req('POST', '/api/drive/batch', body={'username': 'tester', 'action': 'move', 'ids': ['file_1'], 'targetFolderId': 'folder_1'})
        check(st == 400 and json.loads(body).get('code') == 'invalid_action', '批量移动功能已移除', body.decode('utf-8')[:160])
        # 10.3.2) 文件变更触发自动增量索引（未变化目录复用旧快照）
        st, _, body = adm.req('POST', '/api/drive/batch', body={'username': 'tester', 'action': 'recycle', 'ids': ['file_1']})
        check(st == 200 and json.loads(body).get('okCount') == 1, '批量移入回收站触发索引脏标记', body.decode('utf-8')[:160])
        inc_job = {}
        inc_ok = False
        for _ in range(80):
            st2, _, body2 = adm.req('GET', '/api/drive/storage-analysis/index-status')
            incj = json.loads(body2)
            inc_job = incj.get('job') or {}
            if inc_job.get('trigger') == 'batch-recycle' and inc_job.get('state') == 'done':
                inc_ok = True
                break
            time.sleep(0.2)
        stats = (inc_job.get('result') or {}).get('incrementalStats') or {}
        check(inc_ok and inc_job.get('mode') == 'incremental'
              and (inc_job.get('result') or {}).get('incremental') is True
              and stats.get('reusedFolders', 0) >= 1,
              '文件变更后自动增量更新索引并复用未变化目录', json.dumps(inc_job)[:260])
        st, _, body = adm.req('GET', '/api/audit')
        aj = json.loads(body)
        check(st == 200 and len(aj.get('entries') or []) >= 1, '审计日志记录管理操作', body.decode('utf-8')[:200])

        # 10.4) 只读账号写方法 403
        import base64
        cfg_ro = [{'username': 'tester', 'password': 'pw123456', 'accessMode': 'readonly', 'token': {
            'access_token': 'old_at', 'refresh_token': 'old_rt', 'expires_in': 3600}},
            {'username': 'second', 'password': 'pw2', 'accessMode': 'readwrite', 'token': {
                'access_token': 'old_at2', 'refresh_token': 'old_rt2', 'expires_in': 3600}}]
        st, _, body = adm.req('POST', '/api/config/import', body={'config': json.dumps(cfg_ro)})
        check(st == 200, '导入含只读账号配置成功', body.decode('utf-8')[:160])
        st, h, body = adm.req('GET', '/api/drive/thumbnail?username=tester&fileId=photo_1')
        check(st == 200 and body[:8] == b'\x89PNG\r\n\x1a\n', '只读账号仍可读取缩略图（只读操作）', 'status=%s' % st)
        st, h, body = adm.req('GET', '/api/drive/content?username=tester&fileId=photo_1&name=photo.jpg&disposition=inline')
        check(st == 200 and body == b'HELLO-CONTENT-0123456789', '只读账号仍可读取文件内容（预览/下载为只读操作）', 'status=%s' % st)
        st, _, body = adm.req('POST', '/api/drive/save-download', body={'username': 'tester', 'fileId': 'photo_1', 'fileName': 'readonly.jpg'})
        check(st == 200 and json.loads(body).get('ok') is True, '只读账号仍可暂存下载文件', body.decode('utf-8')[:140])
        st, _, body = adm.req('GET', '/api/drive/office?username=tester&fileId=office_docx&name=plan.docx')
        check(st == 200 and json.loads(body).get('kind') == 'word', '只读账号仍可在线预览 Office 文档', body.decode('utf-8')[:140])
        auth = 'Basic ' + base64.b64encode(b'tester:pw123456').decode('ascii')
        st, _, body = wd.req('PUT', '/readonly.txt', body='blocked', headers={'Authorization': auth})
        check(st == 403 and b'readonly_account' in body, '只读账号 PUT 返回 403', 'status=%s body=%s' % (st, body[:120]))
        st, _, body = adm.req('POST', '/api/users/second/access-mode', body={'accessMode': 'readonly'})
        check(st == 200 and json.loads(body).get('accessMode') == 'readonly', '管理接口可将账号设为只读', body.decode('utf-8')[:160])
        auth2 = 'Basic ' + base64.b64encode(b'second:pw2').decode('ascii')
        st, _, body = wd.req('PUT', '/blocked2.txt', body='blocked', headers={'Authorization': auth2})
        check(st == 403 and b'readonly_account' in body, '设为只读后 PUT 返回 403', 'status=%s body=%s' % (st, body[:120]))
        st, _, body = adm.req('POST', '/api/drive/recycle/delete', body={'username': 'second', 'ids': ['recycle_1'], 'confirmWord': 'DELETE'})
        check(st == 403 and json.loads(body).get('code') == 'readonly_account', '只读账号彻底删除被拒绝', body.decode('utf-8')[:160])
        st, _, body = adm.req('POST', '/api/drive/batch', body={'username': 'second', 'action': 'recycle', 'ids': ['file_1']})
        check(st == 403 and json.loads(body).get('code') == 'readonly_account', '只读账号批量移入回收站被拒绝', body.decode('utf-8')[:160])
        st, _, body = adm.req('POST', '/api/drive/recycle/restore', body={'username': 'second', 'ids': ['recycle_1']})
        check(st == 403 and json.loads(body).get('code') == 'readonly_account', '只读账号恢复文件被拒绝', body.decode('utf-8')[:160])
        st, _, body = adm.req('POST', '/api/users/second/access-mode', body={'accessMode': 'readwrite'})
        check(st == 200 and json.loads(body).get('accessMode') == 'readwrite', '管理接口可将账号设回读写', body.decode('utf-8')[:160])
        st, _, body = wd.req('PUT', '/writable.txt', body='allowed', headers={'Authorization': auth2})
        check(st != 403, '读写账号 PUT 不被只读策略拦截', 'status=%s body=%s' % (st, body[:120]))

        # 11) 删除账号
        st, _, body = adm.req('DELETE', '/api/users/second')
        j = json.loads(body)
        check(st == 200 and j.get('success') is True, '删除账号成功', body.decode('utf-8')[:120])
        st, _, body = adm.req('GET', '/api/users')
        check(len(json.loads(body)) == 1, '删除后仅剩 1 个账号')

        # 12) 4.3.0 WebDAV 端口/监听/密码策略可选增强
        st, _, body = adm.req('GET', '/api/settings/webdav')
        sj = json.loads(body)
        cur = sj.get('settings') or {}
        check(st == 200 and cur.get('webdavPort') == WD_PORT and cur.get('listenMode') == 'lan'
              and cur.get('passwordPolicy') == 'compat',
              '默认保持 WebDAV 端口/监听/兼容密码策略', str(cur))
        st, _, body = adm.req('POST', '/api/settings/webdav', body={'webdavPort': 3000})
        check(st == 400, '拒绝将 WebDAV 端口设为管理端口 3000', 'status=%s body=%s' % (st, body.decode('utf-8')[:120]))
        st, _, body = adm.req('POST', '/api/settings/webdav', body={'passwordPolicy': 'strong'})
        sj = json.loads(body)
        check(st == 200 and (sj.get('settings') or {}).get('passwordPolicy') == 'strong',
              '增强密码策略可保存且不追溯已有密码', body.decode('utf-8')[:160])
        st, _, body = adm.req('POST', '/api/settings/webdav', body={'passwordPolicy': 'compat'})
        check(st == 200 and (json.loads(body).get('settings') or {}).get('passwordPolicy') == 'compat',
              '可恢复兼容密码策略', body.decode('utf-8')[:120])

        # 12.1) 端口占用时自动回退原配置
        import socket
        occupied_port = WD_PORT + 1
        blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        blocker.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        blocker.bind(('127.0.0.1', occupied_port))
        blocker.listen(1)
        try:
            st, _, body = adm.req('POST', '/api/settings/webdav', body={'webdavPort': occupied_port})
            check(st == 409, '端口被占用时应用设置返回 409', 'status=%s body=%s' % (st, body.decode('utf-8')[:160]))
        finally:
            blocker.close()
        st, _, body = adm.req('GET', '/api/settings/webdav')
        cur2 = json.loads(body).get('settings') or {}
        check(cur2.get('webdavPort') == WD_PORT and cur2.get('listenMode') == 'lan',
              '端口启动失败后回退到原配置', str(cur2))
        st, _, _ = wd.req('OPTIONS', '/')
        check(st == 200, '回退后原端口 WebDAV 仍可用', 'status=%s' % st)

        # 12.2) 成功切换端口与仅本机监听，再切回原端口
        new_port = WD_PORT + 2
        st, _, body = adm.req('POST', '/api/settings/webdav', body={'webdavPort': new_port, 'listenMode': 'local'})
        sj2 = json.loads(body)
        check(st == 200 and (sj2.get('settings') or {}).get('webdavPort') == new_port
              and (sj2.get('settings') or {}).get('listenMode') == 'local'
              and (sj2.get('summary') or {}).get('lanUrl') == '',
              '可切换 WebDAV 端口并仅本机监听', body.decode('utf-8')[:200])
        wd2 = Client(new_port)
        ok_new = False
        for _ in range(30):
            try:
                st_new, _, _ = wd2.req('OPTIONS', '/')
                if st_new == 200:
                    ok_new = True
                    break
            except Exception:
                pass
            time.sleep(0.2)
        check(ok_new, '新端口 WebDAV 已监听', 'port=%s' % new_port)
        st, _, body = adm.req('POST', '/api/settings/webdav', body={'webdavPort': WD_PORT, 'listenMode': 'lan'})
        check(st == 200 and (json.loads(body).get('settings') or {}).get('webdavPort') == WD_PORT,
              '可切回原 WebDAV 端口与全部网卡监听', body.decode('utf-8')[:160])
        ok_back = False
        for _ in range(30):
            try:
                st_back, _, _ = wd.req('OPTIONS', '/')
                if st_back == 200:
                    ok_back = True
                    break
            except Exception:
                pass
            time.sleep(0.2)
        check(ok_back, '切回后原端口 WebDAV 恢复可用', 'port=%s' % WD_PORT)
    finally:
        stop(proc)
    return finish()


def stop(proc):
    if proc.poll() is not None:
        return
    try:
        proc.send_signal(signal.SIGTERM)
        proc.wait(timeout=5)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def finish(proc=None):
    if proc is not None:
        stop(proc)
    bad = [r for r in results if not r[0]]
    print('---')
    print('通过 %d / %d' % (len(results) - len(bad), len(results)))
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
