import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';

export interface WebdavRuntimeSettings {
  webdavPort: number;
  listenMode: string;
  passwordPolicy: string;
}

interface WebdavSettingsFile {
  webdavPort?: number;
  listenMode?: string;
  passwordPolicy?: string;
}

const DEFAULT_PORT = 1900;
const ADMIN_PORT = 3000;

/** 读取 Node 侧 webdav-settings.json（运行目录：filesDir/webdav），供壳侧探活、连接信息与密码策略使用 */
export class WebdavRuntimeSettingsStore {
  static defaults(): WebdavRuntimeSettings {
    return { webdavPort: DEFAULT_PORT, listenMode: 'lan', passwordPolicy: 'compat' };
  }

  private static readText(path: string): string {
    const size = fs.statSync(path).size;
    if (size <= 0 || size > 256 * 1024) {
      return '';
    }
    const buf = new ArrayBuffer(size);
    const file = fs.openSync(path, fs.OpenMode.READ_ONLY);
    try {
      const len = fs.readSync(file.fd, buf);
      return util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(buf, 0, len));
    } finally {
      fs.closeSync(file);
    }
  }

  static load(ctx: common.Context): WebdavRuntimeSettings {
    const result: WebdavRuntimeSettings = WebdavRuntimeSettingsStore.defaults();
    try {
      const path = ctx.filesDir + '/webdav/webdav-settings.json';
      if (!fs.accessSync(path)) {
        return result;
      }
      const text = WebdavRuntimeSettingsStore.readText(path);
      if (text === '') {
        return result;
      }
      const parsed = JSON.parse(text) as WebdavSettingsFile;
      if (typeof parsed.webdavPort === 'number' && Number.isInteger(parsed.webdavPort)
        && parsed.webdavPort >= 1024 && parsed.webdavPort <= 65535 && parsed.webdavPort !== ADMIN_PORT) {
        result.webdavPort = parsed.webdavPort;
      }
      if (parsed.listenMode === 'local' || parsed.listenMode === 'lan') {
        result.listenMode = parsed.listenMode;
      }
      if (parsed.passwordPolicy === 'strong' || parsed.passwordPolicy === 'compat') {
        result.passwordPolicy = parsed.passwordPolicy;
      }
    } catch (err) {
      // 读取失败时保持默认配置
    }
    return result;
  }
}
