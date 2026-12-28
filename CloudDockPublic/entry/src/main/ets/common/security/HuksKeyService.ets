/* 6.0.0：HUKS 加密增强 —— 数据加密密钥服务（持久别名 clouddock.data.aes256.v1）
 *
 * 算法：AES-256-CBC / PKCS7（密钥材料不出 HUKS 安全区），随机 16 字节 IV。
 * 密文封装（文本）："CDHK1:" + base64( 16B IV || 密文 )，明文前缀为 "<name>\n"（防文件互换）。
 * 与自检别名 clouddock.huks.probe.v1 分离：自检清理不触碰数据密钥。
 */
import { huks } from '@kit.UniversalKeystoreKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN = 0x0001;
const TAG = 'CloudDockHuksKey';
const DATA_ALIAS = 'clouddock.data.aes256.v1';
const ENC_PREFIX = 'CDHK1:';
const IV_LEN = 16;

export class HuksKeyService {
  private static keyReady: boolean = false;

  static alias(): string {
    return DATA_ALIAS;
  }

  private static encode(text: string): Uint8Array {
    return new util.TextEncoder().encodeInto(text);
  }

  private static decode(bytes: Uint8Array): string {
    return util.TextDecoder.create('utf-8').decodeToString(bytes);
  }

  private static toBase64(bytes: Uint8Array): string {
    return new util.Base64Helper().encodeToStringSync(bytes);
  }

  private static fromBase64(text: string): Uint8Array {
    return new util.Base64Helper().decodeSync(text);
  }

  private static buildProps(purpose: number, iv?: Uint8Array): huks.HuksParam[] {
    const props: huks.HuksParam[] = [
      { tag: huks.HuksTag.HUKS_TAG_ALGORITHM, value: huks.HuksKeyAlg.HUKS_ALG_AES },
      { tag: huks.HuksTag.HUKS_TAG_KEY_SIZE, value: huks.HuksKeySize.HUKS_AES_KEY_SIZE_256 },
      { tag: huks.HuksTag.HUKS_TAG_PURPOSE, value: purpose },
      { tag: huks.HuksTag.HUKS_TAG_PADDING, value: huks.HuksKeyPadding.HUKS_PADDING_PKCS7 },
      { tag: huks.HuksTag.HUKS_TAG_BLOCK_MODE, value: huks.HuksCipherMode.HUKS_MODE_CBC }
    ];
    if (iv !== undefined) {
      props.push({ tag: huks.HuksTag.HUKS_TAG_IV, value: iv });
    }
    return props;
  }

  private static async cryptData(purpose: number, iv: Uint8Array, input: Uint8Array): Promise<Uint8Array> {
    const props: huks.HuksParam[] = HuksKeyService.buildProps(purpose, iv);
    const initOptions: huks.HuksOptions = { properties: props };
    const session: huks.HuksSessionHandle = await huks.initSession(DATA_ALIAS, initOptions);
    const finishOptions: huks.HuksOptions = { properties: props, inData: input };
    try {
      const result: huks.HuksReturnResult = await huks.finishSession(session.handle, finishOptions);
      return result.outData !== undefined ? result.outData : new Uint8Array(0);
    } catch (err) {
      try {
        await huks.abortSession(session.handle, initOptions);
      } catch (e2) {
        // ignore abort failure
      }
      throw err as Error;
    }
  }

  /** 数据密钥是否存在 */
  static async keyExists(): Promise<boolean> {
    try {
      const empty: huks.HuksOptions = { properties: [] };
      const exist: boolean = await huks.isKeyItemExist(DATA_ALIAS, empty);
      return exist;
    } catch (e) {
      return false;
    }
  }

  /** 确保持久数据密钥存在（不存在则生成）；已存在则复用 */
  static async ensureKey(): Promise<void> {
    if (HuksKeyService.keyReady) {
      // 密钥可能被系统/清数据重置，缓存命中前复核存在性，避免后续会话静默失败
      if (await HuksKeyService.keyExists()) {
        return;
      }
      HuksKeyService.keyReady = false;
    }
    const exists: boolean = await HuksKeyService.keyExists();
    if (!exists) {
      const purposeAll: number = huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_ENCRYPT |
        huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_DECRYPT;
      const genOptions: huks.HuksOptions = { properties: HuksKeyService.buildProps(purposeAll) };
      await huks.generateKeyItem(DATA_ALIAS, genOptions);
      hilog.info(DOMAIN, TAG, 'huks data key generated');
    }
    HuksKeyService.keyReady = true;
  }

  /** 可用性自检：确保密钥并做一次加解密往返比对；HUKS 会话繁忙时短暂重试 */
  static async probe(): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await HuksKeyService.ensureKey();
        const sample: string = 'probe-' + Date.now().toString() + '-' + attempt;
        const box: string = await HuksKeyService.seal('probe', sample);
        const back: string = await HuksKeyService.unseal('probe', box);
        if (back === sample) {
          return true;
        }
      } catch (e) {
        const be = e as BusinessError;
        hilog.warn(DOMAIN, TAG, 'huks key probe attempt %{public}d failed: %{public}s',
          attempt + 1, be && be.message ? be.message : String(e));
      }
      if (attempt < 2) {
        await new Promise<void>((resolve: () => void) => {
          setTimeout(resolve, 150);
        });
      }
    }
    hilog.error(DOMAIN, TAG, 'huks key probe failed after 3 attempts');
    return false;
  }

  /** 加密：明文 → CDHK1 密文封装 */
  static async seal(name: string, plaintext: string): Promise<string> {
    await HuksKeyService.ensureKey();
    const ivBlob: cryptoFramework.DataBlob = cryptoFramework.createRandom().generateRandomSync(IV_LEN);
    const iv: Uint8Array = ivBlob.data;
    const payload: Uint8Array = HuksKeyService.encode(name + '\n' + plaintext);
    const cipher: Uint8Array = await HuksKeyService.cryptData(
      huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_ENCRYPT, iv, payload);
    const combined = new Uint8Array(iv.length + cipher.length);
    combined.set(iv, 0);
    combined.set(cipher, iv.length);
    return ENC_PREFIX + HuksKeyService.toBase64(combined);
  }

  /** 解密：CDHK1 密文封装 → 明文（名称前缀不匹配/格式错误/密钥不对均抛 decrypt_failed） */
  static async unseal(name: string, box: string): Promise<string> {
    await HuksKeyService.ensureKey();
    const text: string = String(box || '').trim();
    if (!text.startsWith(ENC_PREFIX)) {
      throw new Error('decrypt_failed: bad header');
    }
    let combined: Uint8Array;
    try {
      combined = HuksKeyService.fromBase64(text.substring(ENC_PREFIX.length));
    } catch (e) {
      throw new Error('decrypt_failed: bad base64');
    }
    if (combined.length <= IV_LEN) {
      throw new Error('decrypt_failed: too short');
    }
    const iv: Uint8Array = combined.slice(0, IV_LEN);
    const cipher: Uint8Array = combined.slice(IV_LEN);
    let plainBytes: Uint8Array;
    try {
      plainBytes = await HuksKeyService.cryptData(huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_DECRYPT, iv, cipher);
    } catch (e) {
      throw new Error('decrypt_failed: huks decrypt error');
    }
    const plain: string = HuksKeyService.decode(plainBytes);
    const idx: number = plain.indexOf('\n');
    if (idx < 0 || plain.substring(0, idx) !== name) {
      throw new Error('decrypt_failed: name mismatch');
    }
    return plain.substring(idx + 1);
  }
}
