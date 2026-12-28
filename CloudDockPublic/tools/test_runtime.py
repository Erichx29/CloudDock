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
https.request = function(options, cb) {
  const path = String((options && options.path) || '');
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = { 'content-type': 'application/json' };
  let body;
  if (path.includes('/drive/v1/about')) {
    body = JSON.stringify({ user: { displayName: '测试账号', account: 'tester' },
      storageQuota: { usedSpace: 2000000000, userCapacity: 20000000000 } });
  } else if (path.includes('/oauth2/v3/token')) {
    body = JSON.stringify({ access_token: 'patched_at', refresh_token: 'patched_rt', expires_in: 3600, token_type: 'Bearer' });
  } else if (path.includes('/drive/v1/files')) {
    body = JSON.stringify({ files: [], nextCursor: '' });
  } else {
    body = JSON.stringify({ error: 'patched_not_found' });
  }
  const req = new EventEmitter();
  req.write = () => {};
  req.end = () => {
    process.nextTick(() => {
      if (cb) cb(res);
      process.nextTick(() => { res.emit('data', Buffer.from(body)); res.emit('end'); });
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


def main():
    shutil.rmtree(WORK, ignore_errors=True)
    os.makedirs(WORK)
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
        st, _, body = adm.req('GET', '/')
        html = body.decode('utf-8')
        m = re.search(r'<meta name="csrf-token" content="([^"]*)"', html)
        adm.csrf = m.group(1) if m else ''
        check(st == 200 and '账号管理' in html and 'configText' in html and adm.csrf, '管理首页渲染完整且含 CSRF meta')
        st, _, css_body = adm.req('GET', '/static/css/tokens.css')
        check(st == 200 and b'--bg' in css_body, '管理页静态 CSS 可访问')
        st, _, js_body = adm.req('GET', '/static/js/app.js')
        check(st == 200 and b'__webdavSetTheme' in js_body, '管理页静态 JS 可访问')
        st, _, i18n_body = adm.req('GET', '/api/i18n?lang=en')
        check(st == 200 and b'"login_title"' in i18n_body, '管理页 i18n 接口可用')
        check('id="byoCredentialsPanel"' in html and 'id="huksPanel"' in html,
              '管理页含 BYO 凭据面板与 HUKS 自检面板')
        check('id="storageModePanel"' in html and 'id="storageModeText"' in html,
              '管理页含只读存储模式面板（HUKS 加密增强状态）')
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

        # 11) 删除账号
        st, _, body = adm.req('DELETE', '/api/users/second')
        j = json.loads(body)
        check(st == 200 and j.get('success') is True, '删除账号成功', body.decode('utf-8')[:120])
        st, _, body = adm.req('GET', '/api/users')
        check(len(json.loads(body)) == 1, '删除后仅剩 1 个账号')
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
