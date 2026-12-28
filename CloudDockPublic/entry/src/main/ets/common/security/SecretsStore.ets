import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { asset } from '@kit.AssetStoreKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN = 0x0001;
const TAG = 'WebDavSecrets';
const SECRETS_FILE = '.webdav_secrets.json';
const INIT_MARKER = '.secrets_initialized';
const ALIAS_ADMIN = 'webdav.admin.password';
const ALIAS_SESSION = 'webdav.session.secret';
const DEFAULT_ADMIN_PASSWORD = 'admin123';
const DEFAULT_SESSION_SECRET = 'ab240164b920073c72aac9ffdac5b2c5d33e79c8beb0ecea';

interface LegacySecretsFile {
  adminPassword?: string;
  sessionSecret?: string;
}

export interface SecretsSnapshot {
  adminPassword: string;
  sessionSecret: string;
  source: string;
  initialized: boolean;
}

export class SecretsStore {
  private static source: string = 'default';
  private static initialized: boolean = false;

  private static encode(text: string): Uint8Array {
    return new util.TextEncoder().encodeInto(text);
  }

  private static decode(bytes: Uint8Array): string {
    return util.TextDecoder.create('utf-8').decodeToString(bytes);
  }

  private static legacyPath(ctx: common.Context): string {
    return ctx.filesDir + '/' + SECRETS_FILE;
  }

  private static markerPath(ctx: common.Context): string {
    return ctx.filesDir + '/' + INIT_MARKER;
  }

  private static exists(path: string): boolean {
    try {
      return fs.accessSync(path);
    } catch (err) {
      return false;
    }
  }

  private static async querySecret(alias: string): Promise<string | undefined> {
    const query = new Map<asset.Tag, asset.Value>();
    query.set(asset.Tag.ALIAS, SecretsStore.encode(alias));
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
    try {
      const rows = await asset.query(query);
      if (rows.length === 0) {
        return undefined;
      }
      const value = rows[0].get(asset.Tag.SECRET);
      if (value instanceof Uint8Array) {
        return SecretsStore.decode(value);
      }
      return undefined;
    } catch (err) {
      const be = err as BusinessError;
      if (be.code === asset.ErrorCode.NOT_FOUND) {
        return undefined;
      }
      hilog.warn(DOMAIN, TAG, 'querySecret failed alias=%{public}s code=%{public}d', alias, be.code);
      throw new Error('asset query failed: ' + String(be.code));
    }
  }

  private static async putSecret(alias: string, value: string): Promise<void> {
    const attrs = new Map<asset.Tag, asset.Value>();
    attrs.set(asset.Tag.ALIAS, SecretsStore.encode(alias));
    attrs.set(asset.Tag.SECRET, SecretsStore.encode(value));
    attrs.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
    attrs.set(asset.Tag.AUTH_TYPE, asset.AuthType.NONE);
    attrs.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER);
    attrs.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE);
    await asset.add(attrs);
  }

  private static async removeSecret(alias: string): Promise<void> {
    const query = new Map<asset.Tag, asset.Value>();
    query.set(asset.Tag.ALIAS, SecretsStore.encode(alias));
    try {
      await asset.remove(query);
    } catch (err) {
      const be = err as BusinessError;
      if (be.code !== asset.ErrorCode.NOT_FOUND) {
        hilog.warn(DOMAIN, TAG, 'removeSecret failed alias=%{public}s code=%{public}d', alias, be.code);
      }
    }
  }

  private static readLegacy(ctx: common.Context): LegacySecretsFile | undefined {
    const path = SecretsStore.legacyPath(ctx);
    try {
      if (!fs.accessSync(path)) {
        return undefined;
      }
      const size = fs.statSync(path).size;
      if (size <= 0 || size >= 4096) {
        return undefined;
      }
      const buf = new ArrayBuffer(size);
      const fd = fs.openSync(path, fs.OpenMode.READ_ONLY);
      try {
        fs.readSync(fd.fd, buf);
      } finally {
        fs.closeSync(fd);
      }
      const text = util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(buf));
      const parsed = JSON.parse(text) as LegacySecretsFile;
      if (parsed.adminPassword === undefined || parsed.adminPassword.length < 4 || parsed.adminPassword.length > 64) {
        return undefined;
      }
      return parsed;
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'readLegacy failed: %{public}s', JSON.stringify(err));
      return undefined;
    }
  }

  private static writeLegacy(ctx: common.Context, pwd: string, sec: string): boolean {
    const path = SecretsStore.legacyPath(ctx);
    const tmpPath = path + '.tmp';
    const data: LegacySecretsFile = { adminPassword: pwd, sessionSecret: sec };
    try {
      const fd = fs.openSync(tmpPath, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
      try {
        fs.writeSync(fd.fd, JSON.stringify(data));
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmpPath, path);
      return true;
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'writeLegacy tmp failed: %{public}s', JSON.stringify(err));
    }
    try {
      const fd2 = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
      try {
        fs.writeSync(fd2.fd, JSON.stringify(data));
      } finally {
        fs.closeSync(fd2);
      }
      return true;
    } catch (err2) {
      hilog.error(DOMAIN, TAG, 'writeLegacy failed: %{public}s', JSON.stringify(err2));
      return false;
    }
  }

  private static writeMarker(ctx: common.Context): void {
    try {
      const fd = fs.openSync(SecretsStore.markerPath(ctx), fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
      try {
        fs.writeSync(fd.fd, '1');
      } finally {
        fs.closeSync(fd);
      }
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'writeMarker failed: %{public}s', JSON.stringify(err));
    }
  }

  private static removeMarker(ctx: common.Context): void {
    try {
      const path = SecretsStore.markerPath(ctx);
      if (fs.accessSync(path)) {
        fs.unlinkSync(path);
      }
    } catch (err) {
      // 忽略
    }
  }

  private static removeLegacy(ctx: common.Context): void {
    try {
      const path = SecretsStore.legacyPath(ctx);
      if (fs.accessSync(path)) {
        fs.unlinkSync(path);
      }
    } catch (err) {
      // 忽略
    }
  }

  private static async verifyBoth(pwd: string, sec: string): Promise<boolean> {
    const gotPwd = await SecretsStore.querySecret(ALIAS_ADMIN);
    const gotSec = await SecretsStore.querySecret(ALIAS_SESSION);
    return gotPwd === pwd && gotSec === sec;
  }

  /** 读取凭证：优先 Asset Store；旧明文文件仅用于迁移读取与失败回退 */
  static async load(ctx: common.Context): Promise<SecretsSnapshot> {
    let pwd: string | undefined = undefined;
    let sec: string | undefined = undefined;
    try {
      pwd = await SecretsStore.querySecret(ALIAS_ADMIN);
      sec = await SecretsStore.querySecret(ALIAS_SESSION);
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'asset load failed, try legacy: %{public}s', JSON.stringify(err));
    }
    if (pwd !== undefined && pwd.length >= 4 && pwd.length <= 64 && sec !== undefined && sec.length >= 32) {
      SecretsStore.source = 'asset';
      SecretsStore.initialized = true;
      return { adminPassword: pwd, sessionSecret: sec, source: 'asset', initialized: true };
    }
    const legacy = SecretsStore.readLegacy(ctx);
    if (legacy !== undefined && legacy.adminPassword !== undefined) {
      const legacyPwd = legacy.adminPassword;
      const legacySec = (legacy.sessionSecret !== undefined && legacy.sessionSecret.length >= 32)
        ? legacy.sessionSecret : DEFAULT_SESSION_SECRET;
      try {
        await SecretsStore.putSecret(ALIAS_ADMIN, legacyPwd);
        await SecretsStore.putSecret(ALIAS_SESSION, legacySec);
        if (await SecretsStore.verifyBoth(legacyPwd, legacySec)) {
          SecretsStore.removeLegacy(ctx);
          SecretsStore.writeMarker(ctx);
          SecretsStore.source = 'asset-migrated';
          SecretsStore.initialized = true;
          hilog.info(DOMAIN, TAG, 'legacy secrets migrated to asset store');
          return { adminPassword: legacyPwd, sessionSecret: legacySec, source: 'asset-migrated', initialized: true };
        }
      } catch (err) {
        hilog.warn(DOMAIN, TAG, 'migrate legacy secrets failed, keep legacy file: %{public}s', JSON.stringify(err));
      }
      SecretsStore.source = 'legacy';
      SecretsStore.initialized = true;
      return { adminPassword: legacyPwd, sessionSecret: legacySec, source: 'legacy', initialized: true };
    }
    if (SecretsStore.exists(SecretsStore.markerPath(ctx))) {
      SecretsStore.removeMarker(ctx);
    }
    SecretsStore.source = 'default';
    SecretsStore.initialized = false;
    return { adminPassword: DEFAULT_ADMIN_PASSWORD, sessionSecret: DEFAULT_SESSION_SECRET, source: 'default', initialized: false };
  }

  /** 保存凭证：先写 Asset 并回读校验；失败回退旧明文文件，保证不会丢密码 */
  static async save(ctx: common.Context, pwd: string, sec: string): Promise<boolean> {
    try {
      await SecretsStore.putSecret(ALIAS_ADMIN, pwd);
      await SecretsStore.putSecret(ALIAS_SESSION, sec);
      if (await SecretsStore.verifyBoth(pwd, sec)) {
        SecretsStore.removeLegacy(ctx);
        SecretsStore.writeMarker(ctx);
        SecretsStore.source = 'asset';
        SecretsStore.initialized = true;
        return true;
      }
      hilog.warn(DOMAIN, TAG, 'asset verify mismatch after save');
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'asset save failed, fallback legacy: %{public}s', JSON.stringify(err));
    }
    const ok = SecretsStore.writeLegacy(ctx, pwd, sec);
    if (ok) {
      SecretsStore.source = 'legacy';
      SecretsStore.initialized = true;
      SecretsStore.writeMarker(ctx);
    }
    return ok;
  }

  /** 清空凭证（重置默认密码 / 清数据） */
  static async reset(ctx: common.Context): Promise<void> {
    await SecretsStore.removeSecret(ALIAS_ADMIN);
    await SecretsStore.removeSecret(ALIAS_SESSION);
    SecretsStore.removeLegacy(ctx);
    SecretsStore.removeMarker(ctx);
    SecretsStore.source = 'default';
    SecretsStore.initialized = false;
  }

  static getSource(): string { return SecretsStore.source; }
  static isInitialized(): boolean { return SecretsStore.initialized; }
  static getDefaults(): SecretsSnapshot {
    return { adminPassword: DEFAULT_ADMIN_PASSWORD, sessionSecret: DEFAULT_SESSION_SECRET, source: 'default', initialized: false };
  }
  static getDefaultPassword(): string { return DEFAULT_ADMIN_PASSWORD; }
  static getDefaultSessionSecret(): string { return DEFAULT_SESSION_SECRET; }
}
