import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { zlib } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN = 0x0001;
const TAG = 'WebDavRuntime';

export interface RuntimeInstallResult {
  ready: boolean;
  upgraded: boolean;
  errorKey: string;
  errorArg: string;
}

export type StageReporter = (key: string, arg: string) => void;

/** 运行资产安装：rawfile/webdav.zip -> 沙箱解压、配置备份恢复、旧 zip 清理 */
export class RuntimeInstaller {
  private static ready: boolean = false;
  private static runtimeDir: string = '';
  private static upgraded: boolean = false;

  static isReady(): boolean { return RuntimeInstaller.ready; }
  static getRuntimeDir(): string { return RuntimeInstaller.runtimeDir; }
  static consumeUpgraded(): boolean {
    const value = RuntimeInstaller.upgraded;
    RuntimeInstaller.upgraded = false;
    return value;
  }

  private static exists(p: string): boolean {
    try { return fs.accessSync(p); } catch (err) { return false; }
  }

  private static readBytes(path: string): Uint8Array | undefined {
    try {
      if (!fs.accessSync(path)) {
        return undefined;
      }
      const size = fs.statSync(path).size;
      if (size <= 0) {
        return undefined;
      }
      const buf = new ArrayBuffer(size);
      const fd = fs.openSync(path, fs.OpenMode.READ_ONLY);
      try {
        fs.readSync(fd.fd, buf);
      } finally {
        fs.closeSync(fd);
      }
      return new Uint8Array(buf);
    } catch (err) {
      return undefined;
    }
  }

  private static writeBytes(path: string, data: Uint8Array): void {
    const fd = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
    try {
      fs.writeSync(fd.fd, data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    } finally {
      fs.closeSync(fd);
    }
  }

  /** 清理沙箱内运行资产 zip；失败仅记录日志，不影响服务启动 */
  static cleanupRuntimeZip(zipPath: string): void {
    try {
      if (fs.accessSync(zipPath)) {
        fs.unlinkSync(zipPath);
        hilog.info(DOMAIN, TAG, 'runtime zip removed: %{public}s', zipPath);
      }
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'remove runtime zip failed: %{public}s', JSON.stringify(err));
    }
  }

  static async ensure(ctx: common.Context, runtimeTag: string, report: StageReporter): Promise<RuntimeInstallResult> {
    const root = ctx.filesDir + '/webdav';
    const marker = root + '/' + runtimeTag;
    if (RuntimeInstaller.ready && RuntimeInstaller.runtimeDir === root &&
        RuntimeInstaller.exists(root + '/gui.js') && RuntimeInstaller.exists(root + '/users.json')) {
      return { ready: true, upgraded: false, errorKey: '', errorArg: '' };
    }
    RuntimeInstaller.ready = false;
    try {
      if (fs.accessSync(marker) && fs.accessSync(root + '/gui.js') && fs.accessSync(root + '/users.json')) {
        RuntimeInstaller.ready = true;
        RuntimeInstaller.runtimeDir = root;
        report('stage_runtime_ready', '');
        RuntimeInstaller.cleanupRuntimeZip(ctx.filesDir + '/webdav_assets.zip');
        return { ready: true, upgraded: false, errorKey: '', errorArg: '' };
      }
    } catch (err) {
      // 关键文件缺失 → 重新解压
    }

    const zipPath = ctx.filesDir + '/webdav_assets.zip';
    try {
      if (!fs.accessSync(root)) {
        fs.mkdirSync(root, true);
      }
      report('stage_read_runtime', '');
      const data: Uint8Array = await ctx.resourceManager.getRawFileContent('webdav.zip');
      report('stage_write_sandbox', String(data.byteLength));
      const fd = fs.openSync(zipPath, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
      try {
        const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
        fs.writeSync(fd.fd, buf);
      } finally {
        fs.closeSync(fd);
      }
      // 升级重解压前备份用户配置（users.json 含账号与 token，不能被 zip 内初始模板覆盖）
      const usersPath = root + '/users.json';
      let usersBackup: Uint8Array | undefined = undefined;
      try {
        if (fs.accessSync(usersPath)) {
          const size = fs.statSync(usersPath).size;
          if (size > 0) {
            const buf = new ArrayBuffer(size);
            const ufd = fs.openSync(usersPath, fs.OpenMode.READ_ONLY);
            try {
              fs.readSync(ufd.fd, buf);
            } finally {
              fs.closeSync(ufd);
            }
            usersBackup = new Uint8Array(buf);
          }
        }
      } catch (berr) {
        hilog.warn(DOMAIN, TAG, 'backup users.json failed: %{public}s', JSON.stringify(berr));
      }
      // 覆盖安装/升级重解压时保留运行期持久数据（索引、设置、功能开关、审计与日志）
      const extraNames: string[] = [
        'webdav-index.json', 'webdav-settings.json', 'features.json',
        'audit.log', 'webdav.log', 'webdav.log.1'
      ];
      const extraBackups: (Uint8Array | undefined)[] = [];
      for (let i = 0; i < extraNames.length; i++) {
        extraBackups.push(RuntimeInstaller.readBytes(root + '/' + extraNames[i]));
      }
      report('stage_extract_runtime', '');
      const options: zlib.Options = {
        level: zlib.CompressLevel.COMPRESS_LEVEL_DEFAULT_COMPRESSION
      };
      await zlib.decompressFile(zipPath, root, options);
      if (usersBackup !== undefined) {
        try {
          const wfd = fs.openSync(usersPath, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
          try {
            fs.writeSync(wfd.fd, usersBackup.buffer.slice(usersBackup.byteOffset, usersBackup.byteOffset + usersBackup.byteLength));
          } finally {
            fs.closeSync(wfd);
          }
        } catch (werr) {
          hilog.error(DOMAIN, TAG, 'restore users.json failed: %{public}s', JSON.stringify(werr));
        }
      } else {
        // 首次安装/清数据：写入 v2 空配置，由管理后台添加或导入账号
        try {
          const wfd = fs.openSync(usersPath, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
          try {
            fs.writeSync(wfd.fd, '{"version":2,"users":[]}');
          } finally {
            fs.closeSync(wfd);
          }
        } catch (werr) {
          hilog.error(DOMAIN, TAG, 'init empty users.json failed: %{public}s', JSON.stringify(werr));
        }
      }
      for (let i = 0; i < extraNames.length; i++) {
        const savedExtra = extraBackups[i];
        if (savedExtra !== undefined) {
          try {
            RuntimeInstaller.writeBytes(root + '/' + extraNames[i], savedExtra);
          } catch (werr) {
            hilog.error(DOMAIN, TAG, 'restore %{public}s failed: %{public}s', extraNames[i], JSON.stringify(werr));
          }
        }
      }
      if (!fs.accessSync(root + '/gui.js')) {
        throw new Error('gui.js missing after decompress');
      }
      RuntimeInstaller.cleanupRuntimeZip(zipPath);
      report('stage_write_marker', '');
      const mfd = fs.openSync(marker, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
      try {
        fs.writeSync(mfd.fd, runtimeTag);
      } finally {
        fs.closeSync(mfd);
      }
      RuntimeInstaller.ready = true;
      RuntimeInstaller.runtimeDir = root;
      RuntimeInstaller.upgraded = true;
      report('stage_extract_done', '');
      return { ready: true, upgraded: true, errorKey: '', errorArg: '' };
    } catch (err) {
      report('stage_extract_failed', '');
      hilog.error(DOMAIN, TAG, 'ensureRuntimeAsync failed: %{public}s', JSON.stringify(err));
      return { ready: false, upgraded: false, errorKey: 'err_ensure_runtime', errorArg: JSON.stringify(err) };
    }
  }
}
