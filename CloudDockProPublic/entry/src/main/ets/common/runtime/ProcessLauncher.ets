import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import * as webdavNative from 'libentry.so';

const DOMAIN = 0x0001;
const TAG = 'WebDavProc';

export class ProcessLauncher {
  private static pid: number = 0;

  static getPid(): number { return ProcessLauncher.pid; }
  static setPid(pid: number): void { ProcessLauncher.pid = pid; }

  private static exists(p: string): boolean {
    try { return fs.accessSync(p); } catch (err) { return false; }
  }

  private static pidFilePath(ctx: common.Context): string {
    return ctx.filesDir + '/webdav/.node.pid';
  }

  static savePid(ctx: common.Context, pid: number): void {
    try {
      const fd = fs.openSync(ProcessLauncher.pidFilePath(ctx), fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
      try {
        fs.writeSync(fd.fd, String(pid));
      } finally {
        fs.closeSync(fd);
      }
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'savePid failed: %{public}s', JSON.stringify(err));
    }
  }

  static readPid(ctx: common.Context): number {
    try {
      const path = ProcessLauncher.pidFilePath(ctx);
      if (!fs.accessSync(path)) {
        return 0;
      }
      const size = fs.statSync(path).size;
      if (size <= 0 || size > 64) {
        return 0;
      }
      const buf = new ArrayBuffer(size);
      const fd = fs.openSync(path, fs.OpenMode.READ_ONLY);
      try {
        fs.readSync(fd.fd, buf);
      } finally {
        fs.closeSync(fd);
      }
      const val = Number(util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(buf)).trim());
      return Number.isInteger(val) && val > 0 ? val : 0;
    } catch (err) {
      return 0;
    }
  }

  static clearPid(ctx: common.Context): void {
    try {
      const path = ProcessLauncher.pidFilePath(ctx);
      if (fs.accessSync(path)) {
        fs.unlinkSync(path);
      }
    } catch (err) {
      // 忽略
    }
  }

  /** 检查指定 pid 是否仍存活（供停止服务后确认进程已真正退出，避免迁移与旧进程写盘竞争） */
  static isPidAlive(pid: number): boolean {
    if (pid <= 0) {
      return false;
    }
    try {
      return webdavNative.isAlive(pid);
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'isAlive(pid) failed: %{public}s', JSON.stringify(err));
      return false;
    }
  }

  static isProcessAlive(): boolean {
    if (ProcessLauncher.pid <= 0) {
      return false;
    }
    try {
      const alive: boolean = webdavNative.isAlive(ProcessLauncher.pid);
      if (!alive) {
        ProcessLauncher.pid = 0;
      }
      return alive;
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'isAlive failed: %{public}s', JSON.stringify(err));
      return false;
    }
  }

  static nodeCandidates(ctx: common.Context): string[] {
    return [
      ctx.bundleCodeDir + '/libs/arm64/node.so',
      ctx.bundleCodeDir + '/libs/arm64-v8a/node.so',
      ctx.bundleCodeDir + '/libs/node.so',
      ctx.bundleCodeDir + '/libs/arm64/node',
      ctx.bundleCodeDir + '/libs/arm64-v8a/node'
    ];
  }

  static findNodePath(ctx: common.Context): string {
    const candidates: string[] = ProcessLauncher.nodeCandidates(ctx);
    for (let i = 0; i < candidates.length; i++) {
      if (ProcessLauncher.exists(candidates[i])) {
        return candidates[i];
      }
    }
    return '';
  }

  static start(nodePath: string, scriptPath: string, root: string, logPath: string, adminPassword: string, sessionSecret: string,
    storageMode: string = 'standard', keychainDir: string = '', edition: string = 'private'): number {
    const pid: number = webdavNative.startService(nodePath, scriptPath, root, logPath, adminPassword, sessionSecret,
      storageMode, keychainDir, edition);
    if (pid > 0) {
      ProcessLauncher.pid = pid;
    }
    return pid;
  }

  static stop(ctx: common.Context | undefined): void {
    let pid = ProcessLauncher.pid;
    if (pid <= 0 && ctx !== undefined) {
      pid = ProcessLauncher.readPid(ctx);
    }
    if (pid > 0) {
      try {
        webdavNative.stopService(pid);
      } catch (err) {
        hilog.error(DOMAIN, TAG, 'stopService exception: %{public}s', JSON.stringify(err));
      }
    }
    ProcessLauncher.pid = 0;
    if (ctx !== undefined) {
      ProcessLauncher.clearPid(ctx);
    }
  }
}
