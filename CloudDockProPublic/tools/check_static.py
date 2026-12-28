#!/usr/bin/env python3
"""4.0.0 L1 静态检查：资源引用、占位符、运行资产 zip↔源码、HAP↔rawfile、硬编码中文、模板脚本。

运行：python3 tools/check_static.py [signed.hap]
"""
import hashlib
import json
import os
import re
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HAP = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
    ROOT, 'entry', 'build', 'default', 'outputs', 'default', 'entry-default-signed.hap')
RAW = os.path.join(ROOT, 'entry', 'src', 'main', 'resources', 'rawfile')
SRC = os.path.join(ROOT, 'webdav-src')
ETS = os.path.join(ROOT, 'entry', 'src', 'main', 'ets')
ELEMENTS = {
    'string': os.path.join(ROOT, 'entry', 'src', 'main', 'resources', 'base', 'element', 'string.json'),
    'color': os.path.join(ROOT, 'entry', 'src', 'main', 'resources', 'base', 'element', 'color.json'),
    'float': os.path.join(ROOT, 'entry', 'src', 'main', 'resources', 'base', 'element', 'float.json'),
}
TEMPLATE = os.path.join(ROOT, 'build-profile.template.json5')

errors = []
warnings = []


def check(cond, msg):
    if cond:
        print('[OK] ' + msg)
    else:
        errors.append(msg)
        print('[FAIL] ' + msg)


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def load_element_keys():
    out = {}
    for name, path in ELEMENTS.items():
        doc = json.load(open(path, encoding='utf-8'))
        out[name] = {x['name'] for x in doc.get(name, [])}
    return out


def check_resource_refs():
    keys = load_element_keys()
    missing = []
    count = 0
    for base, _, names in os.walk(ETS):
        for name in names:
            if not name.endswith('.ets'):
                continue
            p = os.path.join(base, name)
            text = open(p, encoding='utf-8').read()
            for m in re.finditer(r"\$r\(\s*'app\.(string|color|float)\.([A-Za-z0-9_]+)'\s*\)", text):
                count += 1
                typ, key = m.group(1), m.group(2)
                if key not in keys[typ]:
                    missing.append('%s:%s' % (os.path.relpath(p, ROOT), key))
    check(not missing, 'ArkTS 资源引用全部存在（共 %d 处）%s' % (
        count, '' if not missing else '，缺失：' + ', '.join(missing)))


def check_placeholders():
    ok = os.path.isfile(TEMPLATE) and all(x in open(TEMPLATE, encoding='utf-8').read()
                                         for x in ('__WEBDAV_KEY_PASSWORD__', '__WEBDAV_STORE_PASSWORD__'))
    check(ok, '签名模板占位符完整')
    webui = open(os.path.join(ETS, 'common', 'WebUi.ets'), encoding='utf-8').read()
    check(all(x in webui for x in ('__LANG__', '__DICT__', '__RULES__', '__SUBS__')),
          '管理页 i18n 注入模板占位符完整')
    check('buildWebI18nJs' in webui, '管理页 i18n 注入脚本构造器存在')


def check_zip_source():
    zpath = os.path.join(RAW, 'webdav.zip')
    mpath = os.path.join(RAW, 'webdav_manifest.json')
    if not (os.path.isfile(zpath) and os.path.isfile(mpath)):
        check(False, 'rawfile/webdav.zip 与 manifest 存在')
        return
    manifest = json.load(open(mpath, encoding='utf-8'))
    files = manifest['files']
    with zipfile.ZipFile(zpath) as z:
        names = z.namelist()
        check(sorted(names) == sorted(files), 'webdav.zip 文件列表与 manifest 一致（%d 项）' % len(files))
        mismatches = []
        missing = []
        for rel in files:
            src = os.path.join(SRC, rel)
            if not os.path.isfile(src):
                missing.append(rel)
                continue
            if sha256_bytes(z.read(rel)) != sha256_bytes(open(src, 'rb').read()):
                mismatches.append(rel)
        check(not missing, 'zip 内文件均来自 webdav-src%s' % (
            '' if not missing else '，缺失：' + ', '.join(missing[:5])))
        check(not mismatches, 'zip↔webdav-src 逐文件 SHA-256 一致%s' % (
            '' if not mismatches else '，不一致：' + ', '.join(mismatches[:5])))


def check_hap_rawfile():
    if not os.path.isfile(HAP):
        warnings.append('未找到 HAP，跳过 HAP↔rawfile 校验：' + HAP)
        print('[WARN] ' + warnings[-1])
        return
    with zipfile.ZipFile(HAP) as hz:
        if 'resources/rawfile/webdav.zip' not in hz.namelist():
            check(False, 'HAP 包含 resources/rawfile/webdav.zip')
            return
        check(hz.read('resources/rawfile/webdav.zip') == open(os.path.join(RAW, 'webdav.zip'), 'rb').read(),
              'HAP↔rawfile/webdav.zip 字节一致')


def strip_comments(text):
    text = re.sub(r'//.*', '', text)
    text = re.sub(r'/\*.*?\*/', '', text, flags=re.S)
    return text


def check_hardcoded_chinese():
    hits = []
    pattern = re.compile(r"(?:Text|Button|Span|title|placeholder)\s*\(\s*['\"][^'\"]*[\u4e00-\u9fff]")
    for base, _, names in os.walk(ETS):
        for name in names:
            if not name.endswith('.ets') or name == 'WebUi.ets':
                continue
            p = os.path.join(base, name)
            text = strip_comments(open(p, encoding='utf-8').read())
            for m in pattern.finditer(text):
                hits.append('%s:%d' % (os.path.relpath(p, ROOT), text.count('\n', 0, m.start()) + 1))
    check(not hits, 'ArkTS UI 无硬编码中文（i18n 字典除外）%s' % (
        '' if not hits else '：' + ', '.join(hits[:5])))


def check_runtime_zip_cleanup():
    path = os.path.join(ETS, 'common', 'runtime', 'RuntimeInstaller.ets')
    text = open(path, encoding='utf-8').read()
    check('cleanupRuntimeZip(zipPath)' in text and 'fs.unlinkSync(zipPath)' in text,
          'RuntimeInstaller 解压成功后清理沙箱 zip（失败保留并记日志）')


def check_admin_webui():
    webui = os.path.join(SRC, 'webui')
    views = os.path.join(SRC, 'views')
    templates = []
    for base, _, names in os.walk(views):
        for name in names:
            if name.endswith('.html'):
                templates.append(os.path.join(base, name))
    html_text = '\n'.join(open(p, encoding='utf-8').read() for p in templates)
    scripts = re.findall(r'<script[^>]*>(.*?)</script>', html_text, flags=re.S | re.I)
    check(not any(x.strip() for x in scripts), '管理页模板无内联脚本')
    check('<style' not in html_text.lower(), '管理页模板无内联样式块')
    check(not re.search(r'\sstyle\s*=', html_text, flags=re.I), '管理页模板无 style 内联属性')
    check(not re.search(r'\son[a-z]+\s*=', html_text, flags=re.I), '管理页模板无内联事件处理器')
    check('innerHTML' not in open(os.path.join(webui, 'js', 'app.js'), encoding='utf-8').read(),
          '管理页外部脚本不使用 innerHTML')
    needed = ['css/tokens.css', 'css/app.css', 'js/api.js', 'js/app.js',
              'i18n/zh.json', 'i18n/en.json', 'assets/hero_cloud.svg', 'assets/empty_accounts.svg']
    missing = [x for x in needed if not os.path.isfile(os.path.join(webui, x))]
    check(not missing, '管理页静态资源齐全%s' % ('' if not missing else '，缺失：' + ', '.join(missing)))
    zh = json.load(open(os.path.join(webui, 'i18n', 'zh.json'), encoding='utf-8'))
    en = json.load(open(os.path.join(webui, 'i18n', 'en.json'), encoding='utf-8'))
    check(set(zh.keys()) == set(en.keys()), '管理页中英文语言包键一致（各 %d 个）' % len(zh))
    hits = []
    for base, _, names in os.walk(views):
        for name in names:
            if name.endswith('.html'):
                p = os.path.join(base, name)
                for i, line in enumerate(open(p, encoding='utf-8'), 1):
                    if re.search(r'[\u4e00-\u9fff]', line):
                        hits.append('%s:%d' % (os.path.relpath(p, ROOT), i))
    for base, _, names in os.walk(os.path.join(webui, 'js')):
        for name in names:
            if name.endswith('.js'):
                p = os.path.join(base, name)
                for i, line in enumerate(open(p, encoding='utf-8'), 1):
                    if re.search(r'[\u4e00-\u9fff]', line):
                        hits.append('%s:%d' % (os.path.relpath(p, ROOT), i))
    check(not hits, '管理页模板/脚本无硬编码中文%s' % ('' if not hits else '：' + ', '.join(hits[:5])))
    admin_js = open(os.path.join(SRC, 'lib', 'admin.js'), encoding='utf-8').read()
    check('Content-Security-Policy' in admin_js and "script-src 'self'" in admin_js,
          '管理页已设置 CSP（script-src self）')
    check('X-Frame-Options' in admin_js and 'X-Content-Type-Options' in admin_js,
          '管理页已设置防点击劫持与 MIME 嗅探响应头')
    check('sameOrigin' in admin_js and ('x-csrf-token' in admin_js.lower()),
          '管理页已实现同源与 CSRF 校验')


def main():
    check_resource_refs()
    check_placeholders()
    check_zip_source()
    check_hap_rawfile()
    check_hardcoded_chinese()
    check_runtime_zip_cleanup()
    check_admin_webui()
    print('---')
    if errors:
        print('失败 %d 项' % len(errors))
        return 1
    print('全部检查通过' + ('（%d 条警告）' % len(warnings) if warnings else ''))
    return 0


if __name__ == '__main__':
    sys.exit(main())
