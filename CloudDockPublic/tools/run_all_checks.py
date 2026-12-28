#!/usr/bin/env python3
"""4.0.0 一键发版检查：L1 静态/发版 + L2 Node 单测 + L3 运行期冒烟。

用法：python3 tools/run_all_checks.py [signed.hap]
"""
import glob
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HAP = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
    ROOT, 'entry', 'build', 'default', 'outputs', 'default', 'entry-default-signed.hap')
NODE = shutil.which('node') or 'node'


def run(name, cmd):
    print('\n===== %s =====' % name)
    proc = subprocess.run(cmd, cwd=ROOT)
    return proc.returncode == 0


def main():
    results = []
    results.append(('check_release', run('check_release', [sys.executable, 'tools/check_release.py', HAP])))
    results.append(('check_static', run('check_static', [sys.executable, 'tools/check_static.py', HAP])))
    test_files = sorted(glob.glob(os.path.join(ROOT, 'tests', 'js', '*.test.js')))
    results.append(('node --test', run('node --test', [NODE, '--test'] + test_files)))
    results.append(('test_runtime', run('test_runtime', [sys.executable, 'tools/test_runtime.py', HAP])))
    print('\n===== 汇总 =====')
    for name, ok in results:
        print('%s  %s' % ('PASS' if ok else 'FAIL', name))
    return 0 if all(ok for _, ok in results) else 1


if __name__ == '__main__':
    sys.exit(main())
