import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN = 0x0001;
const TAG = 'WebDavLog';
const LOG_ROTATE_BYTES = 2 * 1024 * 1024;

export class LogManager {
  static readLogTail(ctx: common.Context | undefined, maxBytes: number = 1200): string {
    if (ctx === undefined) {
      return '';
    }
    const logPath = ctx.filesDir + '/webdav/webdav.log';
    try {
      if (!fs.accessSync(logPath)) {
        return '';
      }
      const size = fs.statSync(logPath).size;
      const start = size > maxBytes ? size - maxBytes : 0;
      const buf = new ArrayBuffer(size - start);
      const fd = fs.openSync(logPath, fs.OpenMode.READ_ONLY);
      try {
        fs.readSync(fd.fd, buf, { offset: start, length: size - start });
      } finally {
        fs.closeSync(fd);
      }
      const bytes = new Uint8Array(buf);
      try {
        return util.TextDecoder.create('utf-8').decodeToString(bytes);
      } catch (derr) {
        let out = '';
        for (let i = 0; i < bytes.length; i++) {
          out += String.fromCharCode(bytes[i]);
        }
        return out;
      }
    } catch (err) {
      return '';
    }
  }

  static rotateLogIfNeeded(logPath: string): void {
    try {
      if (!fs.accessSync(logPath)) {
        return;
      }
      if (fs.statSync(logPath).size <= LOG_ROTATE_BYTES) {
        return;
      }
      const oldPath = logPath + '.1';
      try {
        if (fs.accessSync(oldPath)) {
          fs.unlinkSync(oldPath);
        }
      } catch (ignore) {
        // 删除旧轮转文件失败忽略
      }
      fs.renameSync(logPath, oldPath);
      hilog.info(DOMAIN, TAG, 'webdav.log rotated to .1');
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'rotateLogIfNeeded failed: %{public}s', JSON.stringify(err));
    }
  }
}
