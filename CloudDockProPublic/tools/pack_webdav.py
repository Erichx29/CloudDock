#!/usr/bin/env python3
"""把 webdav-src/ 打成运行资产 rawfile/webdav.zip，并生成文件清单。

运行：python3 tools/pack_webdav.py
源目录：<项目根>/webdav-src（不进入 HAP，避免与 zip 重复打包）
产物：entry/src/main/resources/rawfile/webdav.zip
      entry/src/main/resources/rawfile/webdav_manifest.json

4.0.0 L2：只打包运行期需要的文件。
  - 目录排除：测试/示例/文档/类型定义/覆盖率/CI 元数据
  - 文件排除：文档、.d.ts、.map、锁文件、包管理元数据、编辑器配置
  - 保留：.js/.cjs/.mjs/.json/.node/.wasm/.so 等运行资产
"""
import json
import os
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'webdav-src')
OUT_DIR = os.path.join(ROOT, 'entry', 'src', 'main', 'resources', 'rawfile')
ZIP_PATH = os.path.join(OUT_DIR, 'webdav.zip')
MANIFEST_PATH = os.path.join(OUT_DIR, 'webdav_manifest.json')

# 明确不进入运行资产的目录（按路径段匹配，大小写不敏感）
EXCLUDE_DIRS = {
    '.git', '.github', '.bin', '.nyc_output', '.cache',
    'test', 'tests', '__tests__', 'spec', 'specs',
    'example', 'examples', 'demo', 'demos',
    'doc', 'docs', 'benchmark', 'benchmarks',
    'coverage', 'typings', '.vscode', '.idea', 'downloads',
}
# 明确不进入运行资产的文件名（大小写不敏感）
EXCLUDE_NAMES = {
    '.ds_store', 'users.json', 'features.json', 'webdav-settings.json', 'webdav-index.json',
    'features.json.tmp', 'webdav-settings.json.tmp', 'webdav-index.json.tmp', 'package-lock.json', '.package-lock.json',
    'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml',
    '.npmignore', '.eslintrc', '.eslintrc.js', '.eslintrc.json',
    '.prettierrc', '.editorconfig', '.travis.yml', '.coveralls.yml',
    '.gitignore', '.gitattributes', '.mailmap',
}
# 明确不进入运行资产的后缀（大小写不敏感）
EXCLUDE_SUFFIXES = {
    '.md', '.markdown', '.txt', '.d.ts', '.map', '.ts',
    '.yml', '.yaml', '.xml', '.ps1', '.cmd', '.bat',
    '.png', '.jpg', '.jpeg', '.gif', '.ico', '.log',
}
# 文档/许可证类文件（无扩展名或固定前缀）
EXCLUDE_PREFIXES = ('license', 'licence', 'notice', 'changelog', 'readme', 'authors', 'contributors')


def is_excluded(rel):
    if rel == 'webui/assets/OPEN_SOURCE_NOTICE.txt':
        return False
    # 顶层依赖清单仅供二次开发 npm install 使用，不进入运行资产（node_modules 内保留）
    if rel in ('package.json', 'package-lock.json'):
        return True
    parts = [p.lower() for p in rel.split('/')]
    for part in parts[:-1]:
        if part in EXCLUDE_DIRS:
            return True
    name = parts[-1]
    if name in EXCLUDE_NAMES:
        return True
    if name.startswith('users.json.') or name.startswith('features.json.') or name.startswith('webdav-settings.json.') or name.startswith('webdav-index.json.'):
        return True
    for prefix in EXCLUDE_PREFIXES:
        if name == prefix or name.startswith(prefix + '.') or name.startswith(prefix + '-'):
            return True
    for suffix in EXCLUDE_SUFFIXES:
        if name.endswith(suffix):
            return True
    return False


def collect_files():
    files = []
    excluded = []
    for base, dirs, names in os.walk(SRC):
        dirs.sort()
        # 剪枝：不进入明确排除的目录
        dirs[:] = [d for d in dirs if d.lower() not in EXCLUDE_DIRS]
        for name in sorted(names):
            full = os.path.join(base, name)
            rel = os.path.relpath(full, SRC).replace(os.sep, '/')
            if is_excluded(rel):
                excluded.append(rel)
                continue
            files.append((rel, full))
    files.sort(key=lambda x: x[0])
    excluded.sort()
    return files, excluded


def main():
    if not os.path.isdir(SRC):
        print('source directory not found: ' + SRC, file=sys.stderr)
        return 1
    if not os.path.isdir(OUT_DIR):
        os.makedirs(OUT_DIR)
    files, excluded = collect_files()
    if not files:
        print('no files found under ' + SRC, file=sys.stderr)
        return 1
    tmp = ZIP_PATH + '.tmp'
    with zipfile.ZipFile(tmp, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for rel, full in files:
            info = zipfile.ZipInfo(rel, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            with open(full, 'rb') as f:
                zf.writestr(info, f.read())
    os.replace(tmp, ZIP_PATH)
    manifest = {
        'version': 2,
        'fileCount': len(files),
        'excludedCount': len(excluded),
        'rules': {
            'dirs': sorted(EXCLUDE_DIRS),
            'names': sorted(EXCLUDE_NAMES),
            'suffixes': sorted(EXCLUDE_SUFFIXES),
            'prefixes': list(EXCLUDE_PREFIXES),
        },
        'files': [rel for rel, _ in files],
    }
    with open(MANIFEST_PATH, 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=0)
    print('packed %d files -> %s (%d bytes), excluded %d files' % (
        len(files), ZIP_PATH, os.path.getsize(ZIP_PATH), len(excluded)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
