#!/usr/bin/env python3
"""发版前自检（4.0.0 L1）：版本、资源、运行资产、HAP 元数据/体积/安全与 node.so 节。

运行：python3 tools/check_release.py [signed.hap]
默认检查 entry/build/default/outputs/default/entry-default-signed.hap。
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HAP = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
    ROOT, 'entry', 'build', 'default', 'outputs', 'default', 'entry-default-signed.hap')
APP_JSON = os.path.join(ROOT, 'AppScope', 'app.json5')
ZH = os.path.join(ROOT, 'entry', 'src', 'main', 'resources', 'base', 'element', 'string.json')
EN = os.path.join(ROOT, 'entry', 'src', 'main', 'resources', 'en_US', 'element', 'string.json')
RAW = os.path.join(ROOT, 'entry', 'src', 'main', 'resources', 'rawfile')
TEMPLATE = os.path.join(ROOT, 'build-profile.template.json5')
LLVM_READELF = os.environ.get(
    'LLVM_READELF',
    '/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/sdk/default/openharmony/native/llvm/bin/llvm-readelf')
HAP_BUDGET = 99_500_000
BASELINE_SIZE = 105991859  # 3.1.3 原始基线包体
RAW_WHITELIST = {
    'tray_on_black.svg', 'tray_on_white.svg',
    'tray_off_black.svg', 'tray_off_white.svg',
    'webdav.zip', 'webdav_manifest.json',
    'LICENSE', 'NOTICE', 'OPEN_SOURCE_NOTICE.txt',
}
IGNORED_DIRS = {'build', 'oh_modules', '.hvigor', '.idea', '.git', 'node_modules',
                '备份', '安装包', '支线安装包', '支线代码备份', '代码备份归档', '云坞LTS安装包', '云坞Pro公开版安装包', '云坞Pro安装包', '云坞公开版安装包', '云坞安装包', '签名材料', '.bitfun', '.deveco', '.homegraph'}
IGNORED_FILES = {'build-profile.json5', 'signing.local.json', 'local.properties'}

errors = []
warnings = []


def check(cond, msg):
    if cond:
        print('[OK] ' + msg)
    else:
        errors.append(msg)
        print('[FAIL] ' + msg)


def readelf_sections(data):
    tmp = tempfile.NamedTemporaryFile(prefix='so_check_', suffix='.so', delete=False)
    tmp.write(data)
    tmp.close()
    try:
        out = subprocess.check_output([LLVM_READELF, '-S', tmp.name], text=True, errors='replace')
        return out
    finally:
        try:
            os.unlink(tmp.name)
        except OSError:
            pass


def scan_signing_passwords():
    """扫描未被忽略的文本文件，禁止出现真实/加密口令字段。"""
    bad = []
    for base, dirs, names in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d not in IGNORED_DIRS and not d.startswith('.')]
        for name in names:
            if name in IGNORED_FILES:
                continue
            if name.endswith(('.hap', '.so', '.png', '.jpg', '.zip', '.p12', '.p7b', '.cer')):
                continue
            p = os.path.join(base, name)
            try:
                text = open(p, encoding='utf-8', errors='ignore').read()
            except OSError:
                continue
            for field in ('keyPassword', 'storePassword'):
                for m in re.finditer(r'"%s"\s*:\s*"([^"]*)"' % field, text):
                    v = m.group(1)
                    if v.startswith('__WEBDAV_') and v.endswith('__'):
                        continue
                    bad.append((os.path.relpath(p, ROOT), field))
    return bad


def main():
    text = open(APP_JSON, encoding='utf-8').read()
    m_name = re.search(r'"versionName"\s*:\s*"([^"]+)"', text)
    m_code = re.search(r'"versionCode"\s*:\s*(\d+)', text)
    check(m_name is not None and m_code is not None, 'app.json5 版本字段可解析')
    if not (m_name and m_code):
        return finish()
    version_name = m_name.group(1)
    version_code = int(m_code.group(1))
    print('版本: %s / %d' % (version_name, version_code))

    zh = json.load(open(ZH, encoding='utf-8'))['string']
    en = json.load(open(EN, encoding='utf-8'))['string']
    zh_keys = {x['name'] for x in zh}
    en_keys = {x['name'] for x in en}
    check(zh_keys == en_keys, '中英文资源键一致（各 %d 个）' % len(zh_keys))

    check(not os.path.isdir(os.path.join(RAW, 'webdav')), 'rawfile 不包含 webdav 源码目录')
    check(os.path.isfile(os.path.join(RAW, 'webdav.zip')), 'rawfile/webdav.zip 存在')
    inner = zipfile.ZipFile(os.path.join(RAW, 'webdav.zip'))
    names = inner.namelist()
    manifest_doc = json.load(open(os.path.join(RAW, 'webdav_manifest.json'), encoding='utf-8'))
    manifest = manifest_doc['files']
    check(sorted(names) == sorted(manifest), 'webdav.zip 与 manifest 文件列表一致（%d 项）' % len(names))
    check('gui.js' in names and 'users.json' not in names, 'zip 含 gui.js 且不含 users.json')
    gui = inner.read('gui.js')
    cfg = inner.read('lib/config.js') if 'lib/config.js' in names else b''
    sstore = inner.read('lib/secure-store.js') if 'lib/secure-store.js' in names else b''
    check(b'store.writeConfigAtomic(filePath, data)' in cfg and b'function writeConfigAtomic(filePath, data)' in sstore
          and b"filePath + '.bak'" in sstore and b'FS.renameSync(tmp, p)' in sstore,
          '配置模块已包含原子写入与配置备份逻辑（secure-store 封装）')
    check('lib/keychain-client.js' in names and 'lib/secure-store.js' in names,
          'HUKS 加密增强安全存储模块已打包（keychain-client / secure-store）')
    cred = inner.read('lib/credentials.js') if 'lib/credentials.js' in names else b''
    check(b'CLOUDDOCK_PUBLIC_EDITION' in cred and b'isPublicEdition' in cred,
          '凭据模块支持公开版（清空内置凭据 + BYO 默认开）')

    if not os.path.isfile(HAP):
        warnings.append('未找到 HAP：' + HAP)
        print('[WARN] ' + warnings[-1])
        return finish()
    z = zipfile.ZipFile(HAP)
    pack = json.loads(z.read('pack.info').decode('utf-8'))
    app = pack.get('summary', {}).get('app', {})
    v = app.get('version', {})
    check(v.get('name') == version_name and v.get('code') == version_code,
          'HAP pack.info 版本与 app.json5 一致')
    pack_bundle = app.get('bundleName', '')
    app_bundle = ''
    m_bundle = re.search(r'"bundleName"\s*:\s*"([^"]+)"', text)
    if m_bundle:
        app_bundle = m_bundle.group(1)
    is_public_hap = ('公开版' in os.path.basename(HAP)) or app_bundle.endswith('.public')
    if is_public_hap:
        check(pack_bundle.endswith('.public'), '公开版 HAP 包名以 .public 结尾（%s）' % pack_bundle)
    else:
        check(pack_bundle == app_bundle, 'HAP 包名与 app.json5 一致（%s）' % pack_bundle)
    mod = json.loads(z.read('module.json').decode('utf-8'))
    perms = {p.get('name') for p in mod.get('module', {}).get('requestPermissions', [])}
    expected = {'ohos.permission.INTERNET', 'ohos.permission.PREPARE_APP_TERMINATE',
                'ohos.permission.GET_NETWORK_INFO'}
    check(expected.issubset(perms), 'HAP 权限包含 %s' % sorted(expected))
    raw_entries = [n for n in z.namelist() if n.startswith('resources/rawfile/')]
    check(not any(n.startswith('resources/rawfile/webdav/') for n in raw_entries),
          'HAP rawfile 不包含 webdav 源码目录（当前 %d 项）' % len(raw_entries))
    check('resources/rawfile/webdav.zip' in raw_entries, 'HAP 包含 resources/rawfile/webdav.zip')
    raw_names = {n[len('resources/rawfile/'):] for n in raw_entries}
    check(raw_names == RAW_WHITELIST, 'HAP rawfile 白名单匹配（%s）' % sorted(raw_names))

    node_name = 'libs/arm64-v8a/node.so'
    if node_name in z.namelist():
        if os.path.isfile(LLVM_READELF):
            out = readelf_sections(z.read(node_name))
            check('.permission' in out and '.codesign' in out,
                  'node.so 保留 .permission 与 .codesign 节')
        else:
            warnings.append('未找到 llvm-readelf，跳过 node.so 节检查')
            print('[WARN] ' + warnings[-1])
    else:
        errors.append('HAP 缺少 ' + node_name)
        print('[FAIL] ' + errors[-1])

    cpp_name = 'libs/arm64-v8a/libc++_shared.so'
    if cpp_name in z.namelist():
        if os.path.isfile(LLVM_READELF):
            out = readelf_sections(z.read(cpp_name))
            has_debug = any(s in out for s in ('.debug_info', '.debug_line', '.symtab', '.strtab'))
            check(not has_debug, 'libc++_shared.so 已去除调试段/符号表')
        else:
            warnings.append('未找到 llvm-readelf，跳过 libc++ 节检查')
            print('[WARN] ' + warnings[-1])
    else:
        errors.append('HAP 缺少 ' + cpp_name)
        print('[FAIL] ' + errors[-1])

    check('ets/sourceMaps.map' not in z.namelist(), 'HAP 不包含 ets/sourceMaps.map')
    size = os.path.getsize(HAP)
    check(size <= HAP_BUDGET, 'HAP 体积 %d 字节 ≤ 预算 %d 字节（%.2f MB）' % (
        size, HAP_BUDGET, size / 1000000.0))

    # 签名口令外置
    if os.path.isfile(TEMPLATE):
        tpl = open(TEMPLATE, encoding='utf-8').read()
        check('__WEBDAV_KEY_PASSWORD__' in tpl and '__WEBDAV_STORE_PASSWORD__' in tpl,
              'build-profile.template.json5 使用签名口令占位符')
    else:
        errors.append('缺少 build-profile.template.json5')
        print('[FAIL] ' + errors[-1])
    bad = scan_signing_passwords()
    check(not bad, '仓库可见文件无明文/加密签名口令字段%s' % (
        '' if not bad else '：' + ', '.join('%s:%s' % x for x in bad)))

    # 包体 Top N 报告
    entries = sorted(((i.file_size, i.filename) for i in z.infolist()), reverse=True)
    print('--- 包体 Top 10（共 %d 条目，%d 字节；相对 3.1.3 基线 %+d 字节）' % (
        len(entries), size, size - BASELINE_SIZE))
    for sz, nm in entries[:10]:
        print('  %10d  %s' % (sz, nm))
    print('--- 发布报告')
    print('版本: %s / %d' % (version_name, version_code))
    print('测试门禁: python3 tools/run_all_checks.py <signed.hap>（check_release + check_static + node --test + test_runtime）')
    print('已知问题: 真机安装/局域网跨设备访问需在设备上复测；HUKS 加密 users.json 经评估暂不启用（见 4.3.0 说明）')
    print('回滚: 卸载/覆盖安装上一版 HAP（云坞Pro-4.2.10-signed.hap）；代码回滚至 云坞Pro代码备份/云坞Pro-4.2.10-20261226')
    return finish()


def finish():
    print('---')
    if errors:
        print('失败 %d 项' % len(errors))
        return 1
    print('全部检查通过' + ('（%d 条警告）' % len(warnings) if warnings else ''))
    return 0


if __name__ == '__main__':
    sys.exit(main())
