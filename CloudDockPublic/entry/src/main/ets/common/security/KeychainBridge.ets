/* 6.0.0：HUKS 加密增强 —— 文件桥（ArkTS 主进程侧）
 *
 * Node 子进程无法直接调用 HUKS：HUKS 模式下 Node 把加解密请求写成
 * `<kbc>/req-<id>.json`，本桥在 60ms 定时器内扫描、调用 HuksKeyService 处理、
 * 写回 `<kbc>/res-<id>.json`（原子 rename），并删除请求文件。
 * 该桥仅在 HUKS 模式且 Node 服务运行期间启动（由 ServiceManager 控制）。
 */
import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { HuksKeyService } from './HuksKeyService';

const DOMAIN = 0x0001;
const TAG = 'CloudDockKbc';
const POLL_MS = 60;

interface KbcRequest {
  id?: string;
  op?: string;
  name?: string;
  data?: string;
}

interface KbcResponse {
  id: string;
  ok: boolean;
  data?: string;
  error?: string;
}

export class KeychainBridge {
  private static timer: number = -1;
  private static dir: string = '';
  private static busy: boolean = false;

  static dirOf(filesDir: string): string {
    return filesDir + '/webdav/.kbc';
  }

  static isRunning(): boolean {
    return KeychainBridge.timer >= 0;
  }

  private static exists(path: string): boolean {
    try {
      return fs.accessSync(path);
    } catch (e) {
      return false;
    }
  }

  private static writeTextAtomic(path: string, text: string): void {
    const tmp: string = path + '.tmp';
    const file = fs.openSync(tmp, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
    try {
      fs.writeSync(file.fd, text);
    } finally {
      fs.closeSync(file);
    }
    fs.renameSync(tmp, path);
  }

  private static b64Encode(text: string): string {
    return new util.Base64Helper().encodeToStringSync(new util.TextEncoder().encodeInto(text));
  }

  private static b64Decode(text: string): string {
    const bytes: Uint8Array = new util.Base64Helper().decodeSync(text);
    return util.TextDecoder.create('utf-8').decodeToString(bytes);
  }

  private static errorCode(e: Error): string {
    const msg: string = e && e.message ? e.message : '';
    if (msg.indexOf('decrypt_failed') >= 0) {
      return 'decrypt_failed';
    }
    return 'keychain_error';
  }

  /** 清理桥目录内残留的请求/响应/临时文件 */
  static clearResidual(dir: string): void {
    if (dir === '' || !KeychainBridge.exists(dir)) {
      return;
    }
    try {
      const names: string[] = fs.listFileSync(dir);
      for (let i = 0; i < names.length; i++) {
        try {
          fs.unlinkSync(dir + '/' + names[i]);
        } catch (e) {
          // ignore single file failure
        }
      }
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'clearResidual failed: %{public}s', JSON.stringify(e));
    }
  }

  static start(dir: string): void {
    KeychainBridge.stop();
    KeychainBridge.dir = dir;
    try {
      if (!KeychainBridge.exists(dir)) {
        fs.mkdirSync(dir, true);
      }
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'mkdir kbc failed: %{public}s', JSON.stringify(e));
    }
    KeychainBridge.clearResidual(dir);
    KeychainBridge.timer = setInterval((): void => {
      KeychainBridge.poll();
    }, POLL_MS);
    hilog.info(DOMAIN, TAG, 'keychain bridge started');
  }

  static stop(): void {
    if (KeychainBridge.timer >= 0) {
      clearInterval(KeychainBridge.timer);
      KeychainBridge.timer = -1;
    }
    if (KeychainBridge.dir !== '') {
      KeychainBridge.clearResidual(KeychainBridge.dir);
    }
    KeychainBridge.busy = false;
  }

  private static poll(): void {
    if (KeychainBridge.busy || KeychainBridge.dir === '') {
      return;
    }
    const dir: string = KeychainBridge.dir;
    let names: string[] = [];
    try {
      names = fs.listFileSync(dir);
    } catch (e) {
      return;
    }
    for (let i = 0; i < names.length; i++) {
      const n: string = names[i];
      if (!n.startsWith('req-') || !n.endsWith('.json')) {
        continue;
      }
      KeychainBridge.busy = true;
      KeychainBridge.handle(dir, n).finally((): void => {
        KeychainBridge.busy = false;
      });
      return; // 串行：一次只处理一个请求（Node 侧为同步单线程调用）
    }
  }

  private static async handle(dir: string, reqName: string): Promise<void> {
    const reqPath: string = dir + '/' + reqName;
    const resPath: string = dir + '/' + reqName.replace('req-', 'res-');
    let id: string = '';
    try {
      const raw: string = fs.readTextSync(reqPath);
      const req: KbcRequest = JSON.parse(raw) as KbcRequest;
      id = req.id !== undefined ? req.id : '';
      const op: string = req.op !== undefined ? req.op : '';
      const name: string = req.name !== undefined ? req.name : '';
      const data: string = req.data !== undefined ? req.data : '';
      try {
        let out: string = '';
        if (op === 'seal') {
          out = await HuksKeyService.seal(name, KeychainBridge.b64Decode(data));
        } else if (op === 'unseal') {
          const plain: string = await HuksKeyService.unseal(name, data);
          out = KeychainBridge.b64Encode(plain);
        } else {
          throw new Error('bad_op');
        }
        const res: KbcResponse = { id: id, ok: true, data: out };
        KeychainBridge.writeTextAtomic(resPath, JSON.stringify(res));
      } catch (e) {
        const err = e as Error;
        const res: KbcResponse = { id: id, ok: false, error: KeychainBridge.errorCode(err) };
        KeychainBridge.writeTextAtomic(resPath, JSON.stringify(res));
      }
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'handle req failed: %{public}s', JSON.stringify(e));
    } finally {
      try {
        if (KeychainBridge.exists(reqPath)) {
          fs.unlinkSync(reqPath);
        }
      } catch (e) {
        // ignore
      }
    }
  }
}
