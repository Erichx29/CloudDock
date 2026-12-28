/* 5.0.0：HUKS 自检试验（仅用于评估系统 Universal Keystore 能力，不改动 users.json）
 * 流程：清理旧别名 → 生成 AES-256-CBC 密钥（密钥不出安全区）→ 随机 IV 加密 → 解密比对 → 清理测试密钥
 */
import { huks } from '@kit.UniversalKeystoreKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN = 0x0001;
const TAG = 'CloudDockHuks';
const PROBE_ALIAS = 'clouddock.huks.probe.v1';

export interface HuksProbeResult {
  ok: boolean;
  stage: string;
  message: string;
  cipherBytes: number;
  roundtrip: boolean;
  durationMs: number;
}

function encodeText(text: string): Uint8Array {
  return new util.TextEncoder().encodeInto(text);
}

function decodeText(bytes: Uint8Array): string {
  return util.TextDecoder.create('utf-8').decodeToString(bytes);
}

function buildProps(purpose: number, iv?: Uint8Array): huks.HuksParam[] {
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

async function cryptData(alias: string, purpose: number, iv: Uint8Array, input: Uint8Array): Promise<Uint8Array> {
  const props: huks.HuksParam[] = buildProps(purpose, iv);
  const initOptions: huks.HuksOptions = { properties: props };
  const session: huks.HuksSessionHandle = await huks.initSession(alias, initOptions);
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

export class HuksProbe {
  static async run(): Promise<HuksProbeResult> {
    const started: number = Date.now();
    let stage: string = 'init';
    const emptyOptions: huks.HuksOptions = { properties: [] };
    try {
      stage = 'cleanup_old';
      try {
        await huks.deleteKeyItem(PROBE_ALIAS, emptyOptions);
      } catch (e) {
        // alias did not exist
      }
      stage = 'generate_key';
      const purposeAll: number = huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_ENCRYPT |
        huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_DECRYPT;
      const genOptions: huks.HuksOptions = { properties: buildProps(purposeAll) };
      await huks.generateKeyItem(PROBE_ALIAS, genOptions);

      const plain: string = 'clouddock-huks-probe-' + Date.now().toString();
      const randomBlob: cryptoFramework.DataBlob = cryptoFramework.createRandom().generateRandomSync(16);
      const iv: Uint8Array = randomBlob.data;

      stage = 'encrypt';
      const cipher: Uint8Array = await cryptData(PROBE_ALIAS,
        huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_ENCRYPT, iv, encodeText(plain));
      stage = 'decrypt';
      const decrypted: Uint8Array = await cryptData(PROBE_ALIAS,
        huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_DECRYPT, iv, cipher);
      const roundtrip: boolean = decodeText(decrypted) === plain;

      stage = 'cleanup';
      try {
        await huks.deleteKeyItem(PROBE_ALIAS, emptyOptions);
      } catch (e) {
        // ignore cleanup failure
      }
      hilog.info(DOMAIN, TAG, 'huks probe done ok=%{public}s cipher=%{public}d', String(roundtrip), cipher.length);
      const message: string = roundtrip ? 'AES-256-CBC/PKCS7 encrypt+decrypt roundtrip OK' : 'roundtrip mismatch';
      return {
        ok: roundtrip,
        stage: 'done',
        message: message,
        cipherBytes: cipher.length,
        roundtrip: roundtrip,
        durationMs: Date.now() - started
      };
    } catch (err) {
      const be = err as BusinessError;
      const code: number = be && be.code ? be.code : 0;
      const message: string = be && be.message ? be.message : String(err);
      hilog.error(DOMAIN, TAG, 'huks probe failed stage=%{public}s code=%{public}d msg=%{public}s',
        stage, code, message);
      return {
        ok: false,
        stage: stage,
        message: code > 0 ? ('code=' + code.toString() + ' ' + message) : message,
        cipherBytes: 0,
        roundtrip: false,
        durationMs: Date.now() - started
      };
    }
  }
}
