/* 6.0.0：HUKS 加密增强 —— 存储模式切换迁移器（标准 ↔ HUKS）
 *
 * 调用约束：调用方必须先停止 Node 服务（ServiceManager.stopAndWait）再调用本迁移器；
 * 迁移成功后再更新 AppSettings 并重启服务。任一步失败都会回滚到迁移前状态（明文/密文原样保留）。
 * 迁移范围：webdav 目录下 users.json / users.json.bak / users.json.<stamp>.bak，
 * 以及 filesDir 根目录 oauth-credentials.json（含 .bak）。
 */
import { fileIo as fs } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { HuksKeyService } from './HuksKeyService';

const DOMAIN = 0x0001;
const TAG = 'CloudDockStorageMig';
const ENC_SUFFIX = '.enc';

export interface MigrationResult {
  ok: boolean;
  error: string;
}

interface MigratedItem {
  path: string;
  text: string;
}

export class StorageMigrator {
  private static exists(p: string): boolean {
    try {
      return fs.accessSync(p);
    } catch (e) {
      return false;
    }
  }

  private static readText(p: string): string {
    return fs.readTextSync(p);
  }

  private static writeTextAtomic(p: string, text: string): void {
    const tmp: string = p + '.tmp';
    const file = fs.openSync(tmp, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
    try {
      fs.writeSync(file.fd, text);
    } finally {
      fs.closeSync(file);
    }
    fs.renameSync(tmp, p);
  }

  private static baseOf(p: string): string {
    return p.substring(p.lastIndexOf('/') + 1);
  }

  private static secureKind(base: string): string {
    if (base === 'users.json' || (base.startsWith('users.json.') && base.endsWith('.bak'))) {
      return 'users.json';
    }
    if (base === 'oauth-credentials.json' || base === 'oauth-credentials.json.bak') {
      return 'oauth-credentials.json';
    }
    return '';
  }

  /** 列出待加密的明文文件（逻辑绝对路径），仅限配置类文件 */
  private static listPlain(filesDir: string): string[] {
    const out: string[] = [];
    const dir: string = filesDir + '/webdav';
    const pushIf = (full: string, name: string): void => {
      if (StorageMigrator.secureKind(name) !== '' && StorageMigrator.exists(full)) {
        out.push(full);
      }
    };
    try {
      if (StorageMigrator.exists(dir)) {
        const names: string[] = fs.listFileSync(dir);
        for (let i = 0; i < names.length; i++) {
          pushIf(dir + '/' + names[i], names[i]);
        }
      }
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'listPlain webdav failed: %{public}s', JSON.stringify(e));
    }
    pushIf(filesDir + '/oauth-credentials.json', 'oauth-credentials.json');
    pushIf(filesDir + '/oauth-credentials.json.bak', 'oauth-credentials.json.bak');
    return out;
  }

  /** 列出待解密的 .enc 文件（对应逻辑绝对路径，去掉 .enc 后缀） */
  private static listEnc(filesDir: string): string[] {
    const out: string[] = [];
    const dir: string = filesDir + '/webdav';
    const pushIf = (encFull: string, logicalName: string): void => {
      if (StorageMigrator.secureKind(logicalName) !== '' && StorageMigrator.exists(encFull)) {
        out.push(encFull.substring(0, encFull.length - ENC_SUFFIX.length));
      }
    };
    try {
      if (StorageMigrator.exists(dir)) {
        const names: string[] = fs.listFileSync(dir);
        for (let i = 0; i < names.length; i++) {
          const n: string = names[i];
          if (n.endsWith(ENC_SUFFIX)) {
            const logical: string = n.substring(0, n.length - ENC_SUFFIX.length);
            pushIf(dir + '/' + n, logical);
          }
        }
      }
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'listEnc webdav failed: %{public}s', JSON.stringify(e));
    }
    pushIf(filesDir + '/oauth-credentials.json' + ENC_SUFFIX, 'oauth-credentials.json');
    pushIf(filesDir + '/oauth-credentials.json.bak' + ENC_SUFFIX, 'oauth-credentials.json.bak');
    return out;
  }

  /** 清理写中断残留的 .tmp 明文/密文临时文件（不参与迁移，避免明文残片落盘） */
  private static cleanTmp(filesDir: string): void {
    const dirs: string[] = [filesDir + '/webdav', filesDir];
    for (let d = 0; d < dirs.length; d++) {
      const dir: string = dirs[d];
      let names: string[] = [];
      try {
        if (!StorageMigrator.exists(dir)) {
          continue;
        }
        names = fs.listFileSync(dir);
      } catch (e) {
        continue;
      }
      for (let i = 0; i < names.length; i++) {
        const n: string = names[i];
        if (!n.endsWith('.tmp')) {
          continue;
        }
        let logical: string = n.substring(0, n.length - '.tmp'.length);
        if (logical.endsWith(ENC_SUFFIX)) {
          logical = logical.substring(0, logical.length - ENC_SUFFIX.length);
        }
        if (StorageMigrator.secureKind(logical) === '') {
          continue;
        }
        try {
          fs.unlinkSync(dir + '/' + n);
        } catch (e) {
          hilog.warn(DOMAIN, TAG, 'cleanTmp failed: %{public}s', JSON.stringify(e));
        }
      }
    }
  }

  /** 6.0.3：HUKS 会话繁忙时 seal 短暂重试，降低偶发迁移失败导致的回滚 */
  private static async sealRetry(kind: string, text: string): Promise<string> {
    let lastErr: Error = new Error('seal_failed');
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await HuksKeyService.seal(kind, text);
      } catch (e) {
        lastErr = e as Error;
      }
      if (attempt < 2) {
        await new Promise<void>((resolve: () => void) => { setTimeout(resolve, 120); });
      }
    }
    throw lastErr;
  }

  /** 6.0.3：HUKS 会话繁忙时 unseal 短暂重试 */
  private static async unsealRetry(kind: string, box: string): Promise<string> {
    let lastErr: Error = new Error('unseal_failed');
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await HuksKeyService.unseal(kind, box);
      } catch (e) {
        lastErr = e as Error;
      }
      if (attempt < 2) {
        await new Promise<void>((resolve: () => void) => { setTimeout(resolve, 120); });
      }
    }
    throw lastErr;
  }

  private static async rollbackToHuks(done: MigratedItem[]): Promise<void> {
    for (let i = done.length - 1; i >= 0; i--) {
      const item: MigratedItem = done[i];
      try {
        StorageMigrator.writeTextAtomic(item.path, item.text);
      } catch (e) {
        hilog.error(DOMAIN, TAG, 'rollback plain write failed: %{public}s', JSON.stringify(e));
      }
      try {
        if (StorageMigrator.exists(item.path + ENC_SUFFIX)) {
          fs.unlinkSync(item.path + ENC_SUFFIX);
        }
      } catch (e) {
        hilog.error(DOMAIN, TAG, 'rollback enc unlink failed: %{public}s', JSON.stringify(e));
      }
    }
  }

  private static rollbackToPlain(done: string[]): void {
    for (let i = done.length - 1; i >= 0; i--) {
      try {
        if (StorageMigrator.exists(done[i])) {
          fs.unlinkSync(done[i]);
        }
      } catch (e) {
        hilog.error(DOMAIN, TAG, 'rollback plain unlink failed: %{public}s', JSON.stringify(e));
      }
    }
  }

  /** 标准 → HUKS：校验 HUKS 可用 → 逐个加密（写 .enc → 回读校验 → 删明文）→ 复检无明文残留；失败全量回滚 */
  static async toHuks(filesDir: string): Promise<MigrationResult> {
    try {
      const ok: boolean = await HuksKeyService.probe();
      if (!ok) {
        return { ok: false, error: 'huks_unavailable' };
      }
    } catch (e) {
      return { ok: false, error: 'huks_unavailable' };
    }
    StorageMigrator.cleanTmp(filesDir);
    const plains: string[] = StorageMigrator.listPlain(filesDir);
    const done: MigratedItem[] = [];
    for (let i = 0; i < plains.length; i++) {
      const p: string = plains[i];
      const kind: string = StorageMigrator.secureKind(StorageMigrator.baseOf(p));
      try {
        const text: string = StorageMigrator.readText(p);
        const box: string = await StorageMigrator.sealRetry(kind, text);
        const enc: string = p + ENC_SUFFIX;
        StorageMigrator.writeTextAtomic(enc, box);
        const check: string = await StorageMigrator.unsealRetry(kind, StorageMigrator.readText(enc));
        if (check !== text) {
          throw new Error('verify_mismatch');
        }
        done.push({ path: p, text: text });
        fs.unlinkSync(p);
        if (StorageMigrator.exists(p)) {
          throw new Error('plain_unlink_failed');
        }
      } catch (e) {
        const msg: string = e && (e as Error).message ? (e as Error).message : 'migrate_failed';
        hilog.error(DOMAIN, TAG, 'toHuks failed at %{public}s: %{public}s', StorageMigrator.baseOf(p), msg);
        try {
          // 明文仍在（当前文件迁移失败）→ 清理可能残留的半成品 .enc
          if (StorageMigrator.exists(p) && StorageMigrator.exists(p + ENC_SUFFIX)) {
            fs.unlinkSync(p + ENC_SUFFIX);
          }
        } catch (e2) {
          // ignore
        }
        await StorageMigrator.rollbackToHuks(done);
        return { ok: false, error: msg };
      }
    }
    // 复检：若仍有明文配置（例如旧进程退出竞态写回），全量回滚并报错，杜绝明文/密文混杂
    const leftover: string[] = StorageMigrator.listPlain(filesDir);
    if (leftover.length > 0) {
      hilog.error(DOMAIN, TAG, 'toHuks plain leftover: %{public}s', leftover.join(','));
      await StorageMigrator.rollbackToHuks(done);
      return { ok: false, error: 'plain_leftover' };
    }
    return { ok: true, error: '' };
  }

  /** HUKS → 标准：逐个解密（写明文 → 读回校验 → 删 .enc）→ 复检无密文残留；失败删除已写明文（保留全部 .enc） */
  static async toStandard(filesDir: string): Promise<MigrationResult> {
    StorageMigrator.cleanTmp(filesDir);
    const encs: string[] = StorageMigrator.listEnc(filesDir);
    const written: string[] = [];
    for (let i = 0; i < encs.length; i++) {
      const p: string = encs[i];
      const kind: string = StorageMigrator.secureKind(StorageMigrator.baseOf(p));
      try {
        const box: string = StorageMigrator.readText(p + ENC_SUFFIX);
        const text: string = await StorageMigrator.unsealRetry(kind, box);
        StorageMigrator.writeTextAtomic(p, text);
        const check: string = StorageMigrator.readText(p);
        if (check !== text) {
          throw new Error('verify_mismatch');
        }
        written.push(p);
        fs.unlinkSync(p + ENC_SUFFIX);
        if (StorageMigrator.exists(p + ENC_SUFFIX)) {
          throw new Error('enc_unlink_failed');
        }
      } catch (e) {
        const msg: string = e && (e as Error).message ? (e as Error).message : 'decrypt_failed';
        hilog.error(DOMAIN, TAG, 'toStandard failed at %{public}s: %{public}s', StorageMigrator.baseOf(p), msg);
        StorageMigrator.rollbackToPlain(written);
        return { ok: false, error: msg };
      }
    }
    const leftover: string[] = StorageMigrator.listEnc(filesDir);
    if (leftover.length > 0) {
      hilog.error(DOMAIN, TAG, 'toStandard enc leftover: %{public}s', leftover.join(','));
      StorageMigrator.rollbackToPlain(written);
      return { ok: false, error: 'enc_leftover' };
    }
    return { ok: true, error: '' };
  }
}
