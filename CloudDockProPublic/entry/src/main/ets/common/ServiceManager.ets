import { bundleManager, common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { connection } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { I18n } from './I18n';
import { SecretsStore, SecretsSnapshot } from './security/SecretsStore';
import { HttpProbe } from './runtime/HttpProbe';
import { LogManager } from './runtime/LogManager';
import { ProcessLauncher } from './runtime/ProcessLauncher';
import { WebdavRuntimeSettings, WebdavRuntimeSettingsStore } from './runtime/WebdavRuntimeSettings';
import { RuntimeInstaller, RuntimeInstallResult } from './runtime/RuntimeInstaller';
import { AppState } from './AppState';
import { TimerHub } from './TimerHub';
import { AppSettings } from './AppSettings';
import { KeychainBridge } from './security/KeychainBridge';
import { HuksKeyService } from './security/HuksKeyService';

const DOMAIN = 0x0001;
const TAG = 'WebDavSvc';
// 运行资产标记：2.0.0 起改为 .runtime_<versionCode>（与安装包版本绑定，发版即自动重解压）；
// 仅当取不到 bundleInfo 时回退到下面的静态常量
const RUNTIME_VERSION_FALLBACK = 'v5';
const LOG_ROTATE_BYTES = 2 * 1024 * 1024;
// 凭证文件放在 filesDir 根下（不放进 webdav 运行目录，避免影响 / 受解压流程影响）
// 文件存在 = 用户已完成首次密码选择；删除应用数据/卸载重装即不存在，回到初始默认密码
const SECRETS_FILE = '.webdav_secrets.json';
// 初始默认管理密码（与用户个人密码解耦；首次进入可选择保留默认或修改）
const DEFAULT_ADMIN_PASSWORD = 'admin123';
const DEFAULT_SESSION_SECRET = 'ab240164b920073c72aac9ffdac5b2c5d33e79c8beb0ecea';

interface SecretsFile {
  adminPassword?: string;
  sessionSecret?: string;
}

/**
 * 服务生命周期管理：
 *  1. 首次启动把 rawfile/webdav.zip 写入沙箱并用 zlib.decompressFile 异步解压（不阻塞 UI）
 *  2. 凭证：初始默认管理密码，首次进入由用户选择保留或修改，写入 filesDir/.webdav_secrets.json；
 *     覆盖安装保留沙箱凭证，清除应用数据/卸载重装后重置为初始默认密码
 *  3. 通过 libentry.so 的 fork/execv 拉起 node.so（固定 --jitless + 沙箱必需环境变量）
 *  4. 启动后校验端口就绪；探活 + 守护：子进程异常退出后自动重启
 */
export class ServiceManager {
  private static pid: number = 0;
  private static wantRunning: boolean = false;
  private static runtimeReady: boolean = false;
  private static context: common.Context | undefined = undefined;
  private static lastErrorKey: string = '';
  private static lastErrorArg: string = '';
  private static starting: Promise<boolean> | undefined = undefined;
  // 凭据变更/存储模式变更后强制重启：跳过「端口已可达则复用旧进程」，确保新环境变量注入新进程
  private static forceSpawn: boolean = false;

  /** 6.0.3：标记下次 startAsync 必须强制新起 Node 进程（复用旧进程会沿用旧 storageMode 环境变量，导致明文/密文错配） */
  static markForceSpawn(): void {
    ServiceManager.forceSpawn = true;
  }
  private static stageKey: string = 'stage_not_started';
  private static stageArg: string = '';
  private static stageAt: number = 0;
  private static adminPassword: string = DEFAULT_ADMIN_PASSWORD;
  private static sessionSecret: string = DEFAULT_SESSION_SECRET;
  private static secretsLoaded: boolean = false;
  private static initialized: boolean = false;
  private static secretsTask: Promise<void> | undefined = undefined;
  private static statusListeners: Array<(alive: boolean) => void> = [];
  private static lastNotifiedStatus: boolean | undefined = undefined;
  // 用户手动停止标记：本次进程内用户点过「停止」后，重开主窗口不再自动拉起服务
  private static manualStopped: boolean = false;
  private static appVersionName: string = '';
  private static appVersionCode: number = 0;
  private static bundleInfoLoaded: boolean = false;
  private static webdavPort: number = 1900;
  private static listenLocal: boolean = false;
  private static passwordPolicy: string = 'compat';

  static getLastError(): string {
    if (ServiceManager.lastErrorKey === '') {
      return '';
    }
    if (ServiceManager.lastErrorArg === '') {
      return I18n.tr(ServiceManager.lastErrorKey);
    }
    return I18n.tf(ServiceManager.lastErrorKey, ServiceManager.lastErrorArg);
  }

  /** 读取并缓存自身安装包信息（versionName / versionCode），失败时保持空值由调用方兜底 */
  private static loadBundleInfo(): void {
    if (ServiceManager.bundleInfoLoaded) {
      return;
    }
    ServiceManager.bundleInfoLoaded = true;
    try {
      const info = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
      ServiceManager.appVersionName = info.versionName;
      ServiceManager.appVersionCode = info.versionCode;
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'loadBundleInfo failed: %{public}s', JSON.stringify(err));
    }
  }

  /** 应用版本号（来自安装包，不再由页面硬编码） */
  static getAppVersion(): string {
    ServiceManager.loadBundleInfo();
    return ServiceManager.appVersionName !== '' ? ServiceManager.appVersionName : '2.0.0';
  }

  /** 运行资产标记名：与安装包 versionCode 绑定，发新包即自动重解压一次 */
  private static runtimeMarkerName(): string {
    ServiceManager.loadBundleInfo();
    if (ServiceManager.appVersionCode > 0) {
      return '.runtime_' + ServiceManager.appVersionCode;
    }
    return '.runtime_' + RUNTIME_VERSION_FALLBACK;
  }

  /** 是否被用户手动停止（本次进程内） */
  static isManuallyStopped(): boolean {
    return ServiceManager.manualStopped;
  }

  /** 用户主动停止：置手动停止标记并停服务；重开主窗口不会自动拉起，直到用户再点「启动」 */
  static stopByUser(): boolean {
    ServiceManager.manualStopped = true;
    AppState.setManualStopped(true);
    return ServiceManager.stop();
  }

  /** 用户主动停止并等待端口释放（托盘卡片/右键菜单入口） */
  static stopAndWaitByUser(): Promise<boolean> {
    ServiceManager.manualStopped = true;
    AppState.setManualStopped(true);
    return ServiceManager.stopAndWait();
  }

  /** 管理页（3000）是否可达（供 UI 区分「网页端停 WebDAV」与「进程掉线」） */
  static async isAdminAlive(): Promise<boolean> {
    return await ServiceManager.adminAlive();
  }

  /** 本机局域网 IPv4（取默认网络首个非回环地址），取不到返回空串 */
  static getLanIp(): string {
    try {
      const handle = connection.getDefaultNetSync();
      if (handle === undefined || handle.netId === 0) {
        return '';
      }
      const props = connection.getConnectionPropertiesSync(handle);
      const addrs = props.linkAddresses;
      for (let i = 0; i < addrs.length; i++) {
        const addr = addrs[i].address.address;
        if (addr.indexOf('.') > 0 && addr.indexOf('127.') !== 0 && addr.indexOf('0.') !== 0) {
          return addr;
        }
      }
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'getLanIp failed: %{public}s', JSON.stringify(err));
    }
    return '';
  }

  /** 汇总诊断信息（版本 / 阶段 / 错误 / pid / 日志末尾），供「复制诊断」按钮使用 */
  static buildDiagnostics(): string {
    const lines: string[] = [];
    lines.push(I18n.tf('diag_version', ServiceManager.getAppVersion(), String(ServiceManager.appVersionCode)));
    lines.push(I18n.tf('diag_stage', ServiceManager.stageLabel() + (ServiceManager.stageAt > 0 ? ' @' + new Date(ServiceManager.stageAt).toISOString() : '')));
    lines.push('wantRunning: ' + String(ServiceManager.wantRunning) + ' pid: ' + String(ServiceManager.pid));
    const last = ServiceManager.getLastError();
    lines.push('lastError: ' + (last !== '' ? last : I18n.tr('diag_none')));
    const tail = ServiceManager.readLogTail(1200);
    lines.push(I18n.tr('diag_log_tail'));
    lines.push(tail !== '' ? tail : I18n.tr('diag_empty'));
    return lines.join('\n');
  }

  /** 从沙箱 webdav/webdav-settings.json 重新读取网络与密码策略（缺省保持 1900 / lan / compat） */
  static reloadRuntimeSettings(context?: common.Context): void {
    const ctx: common.Context | undefined = context !== undefined ? context : ServiceManager.context;
    if (ctx === undefined) {
      return;
    }
    const normalized: common.Context = ServiceManager.normalizeCtx(ctx);
    const loaded: WebdavRuntimeSettings = WebdavRuntimeSettingsStore.load(normalized);
    ServiceManager.webdavPort = loaded.webdavPort;
    ServiceManager.listenLocal = loaded.listenMode === 'local';
    ServiceManager.passwordPolicy = loaded.passwordPolicy;
  }

  static getWebdavPort(): number {
    return ServiceManager.webdavPort;
  }

  static isListenLocal(): boolean {
    return ServiceManager.listenLocal;
  }

  static getPasswordPolicy(): string {
    return ServiceManager.passwordPolicy;
  }

  /** 当前管理员密码（初始默认密码，首次进入后由用户选择保留或修改） */
  static getAdminPassword(): string {
    return ServiceManager.adminPassword;
  }

  /** 初始默认管理密码（用于首次进入引导与「重置为默认密码」） */
  static getDefaultAdminPassword(): string {
    return DEFAULT_ADMIN_PASSWORD;
  }

  /** 是否已完成首次密码选择（沙箱凭证存在且有效） */
  static isInitialized(): boolean {
    return ServiceManager.initialized;
  }

  /** 重置为初始默认密码（绕过增强策略，自动重启服务生效；调用方需先校验当前密码，首次进入除外） */
  static resetAdminPassword(context: common.Context): Promise<string> {
    return ServiceManager.writeAdminPassword(context, DEFAULT_ADMIN_PASSWORD);
  }

  /**
   * 校验当前管理密码：改密码 / 重置默认密码前必须调用；首次进入选择流程除外。
   * 常量时间比较，避免逐字符提前返回。
   */
  static async verifyAdminPassword(context: common.Context, input: string): Promise<boolean> {
    const ctx: common.Context = ServiceManager.normalizeCtx(context);
    await ServiceManager.ensureSecrets(ctx);
    const a = input;
    const b = ServiceManager.adminPassword;
    if (a.length !== b.length) {
      return false;
    }
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
      diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
  }

  /** 订阅服务状态变化（启动成功/停止/异常），返回回调用于移除 */
  static addStatusListener(cb: (alive: boolean) => void): void {
    if (ServiceManager.statusListeners.indexOf(cb) < 0) {
      ServiceManager.statusListeners.push(cb);
    }
  }

  static removeStatusListener(cb: (alive: boolean) => void): void {
    const idx = ServiceManager.statusListeners.indexOf(cb);
    if (idx >= 0) {
      ServiceManager.statusListeners.splice(idx, 1);
    }
  }

  private static notifyStatus(alive: boolean): void {
    // 去重：状态未变化不通知，避免托盘图标/悬停文案抖动
    if (ServiceManager.lastNotifiedStatus === alive) {
      return;
    }
    ServiceManager.lastNotifiedStatus = alive;
    AppState.setState(alive ? 'running' : (ServiceManager.wantRunning ? 'starting' : 'stopped'));
    AppState.setPid(ServiceManager.pid);
    for (let i = 0; i < ServiceManager.statusListeners.length; i++) {
      try {
        ServiceManager.statusListeners[i](alive);
      } catch (err) {
        hilog.error(DOMAIN, TAG, 'status listener failed: %{public}s', JSON.stringify(err));
      }
    }
  }

  /** 当前阶段文案（按当前语言解析，供 UI/诊断复用） */
  private static stageLabel(): string {
    if (ServiceManager.stageArg === '') {
      return I18n.tr(ServiceManager.stageKey);
    }
    return I18n.tf(ServiceManager.stageKey, ServiceManager.stageArg);
  }

  /** 给 UI 展示的当前阶段（含停留秒数） */
  static getStageText(): string {
    const label = ServiceManager.stageLabel();
    if (ServiceManager.stageAt <= 0) {
      return label;
    }
    const sec = Math.floor((Date.now() - ServiceManager.stageAt) / 1000);
    return label + ' · ' + sec + 's';
  }

  /**
   * 统一目录基准：UIAbilityContext 与 ApplicationContext 的 filesDir 可能不同
   * （如 /data/storage/el2/base/haps/entry/files 与 /data/storage/el2/base/files），
   * 而 runtimeReady 是进程内单例缓存，若不同入口传入不同 context 会导致
   * 「运行时标记为已就绪但另一目录缺 gui.js」的偶发启动失败。
   * 这里把所有入口的 context 归一到 ApplicationContext，确保 filesDir 全局唯一。
   */
  private static normalizeCtx(ctx: common.Context): common.Context {
    try {
      const appCtx: common.Context = ctx.getApplicationContext();
      if (appCtx !== undefined && appCtx.filesDir !== undefined && appCtx.filesDir.length > 0) {
        I18n.bind(appCtx);
        return appCtx;
      }
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'normalizeCtx fallback: %{public}s', JSON.stringify(err));
    }
    I18n.bind(ctx);
    return ctx;
  }

  private static sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve: () => void) => {
      setTimeout(() => {
        resolve();
      }, ms);
    });
  }

  private static setStage(key: string, arg: string = ''): void {
    ServiceManager.stageKey = key;
    ServiceManager.stageArg = arg;
    ServiceManager.stageAt = Date.now();
    AppState.setStage(key, arg);
    hilog.info(DOMAIN, TAG, 'stage: %{public}s %{public}s', key, arg);
  }

  private static fail(key: string, arg: string = ''): boolean {
    ServiceManager.lastErrorKey = key;
    ServiceManager.lastErrorArg = arg;
    AppState.setError(key, arg);
    hilog.error(DOMAIN, TAG, 'start failed: %{public}s %{public}s', key, arg);
    return false;
  }

  /** 读取 webdav.log 末尾，供 UI 显示诊断信息 */
  /** 把 picker 返回的 uri 拆成候选访问路径：原 uri、解码后的 uri、去掉 file://docs/ 前缀的真实路径 */
  private static uriCandidates(uri: string): string[] {
    const out: string[] = [uri];
    let decoded = uri;
    try {
      decoded = decodeURIComponent(uri);
    } catch (err) {
      decoded = uri;
    }
    if (decoded !== uri) {
      out.push(decoded);
    }
    const prefixes: string[] = ['file://docs/', 'file://'];
    for (let j = 0; j < prefixes.length; j++) {
      const p = prefixes[j];
      if (decoded.indexOf(p) === 0) {
        let rest = decoded.substring(p.length);
        if (p === 'file://docs/') {
          rest = '/' + rest;
        }
        if (out.indexOf(rest) < 0) {
          out.push(rest);
        }
      }
    }
    return out;
  }

  /** 按真实路径/uri 读取文本（先 open 再按 fd 读，兼容 picker uri） */
  private static readTextByPath(path: string): string {
    const file = fs.openSync(path, fs.OpenMode.READ_ONLY);
    try {
      const stat = fs.statSync(file.fd);
      if (stat.size > 5 * 1024 * 1024) {
        throw new Error(I18n.tf('err_file_too_large', String(stat.size)));
      }
      const buf = new ArrayBuffer(stat.size);
      let len = 0;
      if (stat.size > 0) {
        len = fs.readSync(file.fd, buf);
      }
      const bytes = new Uint8Array(buf, 0, len);
      try {
        return util.TextDecoder.create('utf-8').decodeToString(bytes);
      } catch (derr) {
        let out = '';
        for (let i = 0; i < bytes.length; i++) {
          out += String.fromCharCode(bytes[i]);
        }
        return out;
      }
    } finally {
      fs.closeSync(file);
    }
  }

  /** 读取 picker 返回 uri 的文本：逐候选尝试，全部失败抛出最后一个错误 */
  /** 5.2.0：把沙箱文件按块复制到 picker 返回的 uri（兼容 file://docs/、file:// 与解码路径） */
  static copyFileToUri(srcPath: string, uri: string): string {
    const candidates = ServiceManager.uriCandidates(uri);
    let lastMsg = I18n.tr('err_write_file');
    for (let i = 0; i < candidates.length; i++) {
      try {
        const src = fs.openSync(srcPath, fs.OpenMode.READ_ONLY);
        try {
          const dst = fs.openSync(candidates[i], fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
          try {
            const buf = new ArrayBuffer(64 * 1024);
            while (true) {
              const read = fs.readSync(src.fd, buf);
              if (read <= 0) {
                break;
              }
              const outBuf: ArrayBuffer = read === buf.byteLength ? buf : buf.slice(0, read);
              fs.writeSync(dst.fd, outBuf);
            }
          } finally {
            fs.closeSync(dst);
          }
        } finally {
          fs.closeSync(src);
        }
        return candidates[i];
      } catch (err) {
        lastMsg = (err as Error).message;
      }
    }
    throw new Error(lastMsg);
  }

  static readTextFromUri(uri: string): string {
    const candidates = ServiceManager.uriCandidates(uri);
    let lastMsg = I18n.tr('err_read_file');
    for (let i = 0; i < candidates.length; i++) {
      try {
        return ServiceManager.readTextByPath(candidates[i]);
      } catch (err) {
        lastMsg = (err as Error).message;
      }
    }
    throw new Error(lastMsg);
  }

  /** 写入 picker 返回 uri 的文本：逐候选尝试，返回实际写入成功的路径 */
  static writeTextToUri(uri: string, text: string): string {
    const candidates = ServiceManager.uriCandidates(uri);
    let lastMsg = I18n.tr('err_write_file');
    for (let i = 0; i < candidates.length; i++) {
      try {
        const file = fs.openSync(candidates[i], fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
        try {
          fs.writeSync(file.fd, text);
        } finally {
          fs.closeSync(file);
        }
        return candidates[i];
      } catch (err) {
        lastMsg = (err as Error).message;
      }
    }
    throw new Error(lastMsg);
  }

  static readLogTail(maxBytes: number = 1200): string {
    return LogManager.readLogTail(ServiceManager.context, maxBytes);
  }

  static getPid(): number {
    return ProcessLauncher.getPid();
  }

  static isWantRunning(): boolean {
    return ServiceManager.wantRunning;
  }

  static isProcessAlive(): boolean {
    return ProcessLauncher.isProcessAlive();
  }

  /**
   * 服务存活判定：以 1900 WebDAV 端口为唯一真相源。
   * 前端「停止服务」会 kill 整个 node 进程（1900+3000 全关），
   * 网页「停止服务」只关 1900 而保留 3000 管理页（否则网页无法再点启动）；
   * 统一以 1900 为准，两种停止入口对前端/托盘呈现一致状态。
   * 沙箱下 fork 子进程的 waitpid/kill 探活不可靠，故不用 pid 探活决定状态。
   */
  static async isServiceAlive(): Promise<boolean> {
    ServiceManager.reloadRuntimeSettings();
    return await HttpProbe.probe(ServiceManager.webdavPort);
  }

  private static async adminAlive(): Promise<boolean> {
    return await HttpProbe.adminAlive();
  }

  // ---------- 凭证：初始默认密码 + 首次选择，写 filesDir/.webdav_secrets.json ----------

  private static randomHex(byteLen: number): string {
    const rand = cryptoFramework.createRandom();
    const blob = rand.generateRandomSync(byteLen);
    let out = '';
    for (let i = 0; i < blob.data.length; i++) {
      const h = blob.data[i].toString(16);
      out += h.length === 1 ? '0' + h : h;
    }
    return out;
  }

  private static secretsPath(ctx: common.Context): string {
    return ctx.filesDir + '/' + SECRETS_FILE;
  }

  private static async writeSecrets(ctx: common.Context, pwd: string, sec: string): Promise<boolean> {
    return await SecretsStore.save(ctx, pwd, sec);
  }

  /**
   * 加载凭证（幂等、并发安全）。
   * 读取 filesDir/.webdav_secrets.json；不存在/无效则使用初始默认密码并标记「未首次确认」。
   * 任何有效自定义密码（含用户主动设回任意值）都会保留，不再做旧密码清理，避免重启被重置。
   * 注：1.0.13 的旧文件 webdav/.secrets.json（随机密码）不再使用，启动时会尝试清理。
   */
  static ensureSecrets(context: common.Context): Promise<void> {
    const ctx: common.Context = ServiceManager.normalizeCtx(context);
    ServiceManager.context = ctx;
    if (ServiceManager.secretsLoaded) {
      return Promise.resolve();
    }
    if (ServiceManager.secretsTask !== undefined) {
      return ServiceManager.secretsTask;
    }
    const task: Promise<void> = ServiceManager.loadSecretsInner(ctx);
    ServiceManager.secretsTask = task;
    task.then(() => {
      if (ServiceManager.secretsTask === task) {
        ServiceManager.secretsTask = undefined;
      }
    }).catch(() => {
      if (ServiceManager.secretsTask === task) {
        ServiceManager.secretsTask = undefined;
      }
    });
    return task;
  }

  private static async loadSecretsInner(ctx: common.Context): Promise<void> {
    const snapshot: SecretsSnapshot = await SecretsStore.load(ctx);
    ServiceManager.adminPassword = snapshot.adminPassword;
    ServiceManager.sessionSecret = snapshot.sessionSecret;
    ServiceManager.initialized = snapshot.initialized;
    // 清理 1.0.13 遗留在 webdav 运行目录内的随机凭证文件（如存在）
    try {
      const legacy = ctx.filesDir + '/webdav/.secrets.json';
      if (fs.accessSync(legacy)) {
        fs.unlinkSync(legacy);
        hilog.info(DOMAIN, TAG, 'legacy secrets file removed');
      }
    } catch (err) {
      // 忽略清理失败
    }
    ServiceManager.secretsLoaded = true;
  }

  /**
   * 修改管理后台密码。校验通过后写入沙箱；若服务在运行则重启使其生效。
   * 返回空串表示成功，否则为失败原因。
   */
  static async setAdminPassword(context: common.Context, newPassword: string): Promise<string> {
    const ctx: common.Context = ServiceManager.normalizeCtx(context);
    const pwd = newPassword.trim();
    if (pwd.length < 4 || pwd.length > 32) {
      return I18n.tr('err_password_length');
    }
    for (let i = 0; i < pwd.length; i++) {
      const code = pwd.charCodeAt(i);
      if (code <= 0x20 || code === 0x7f) {
        return I18n.tr('err_password_chars');
      }
    }
    await ServiceManager.ensureSecrets(ctx);
    ServiceManager.reloadRuntimeSettings(ctx);
    if (ServiceManager.passwordPolicy === 'strong') {
      if (pwd.length < 10 || pwd === DEFAULT_ADMIN_PASSWORD || pwd.toLowerCase() === 'admin') {
        return I18n.tr('err_password_strong');
      }
      let classes = 0;
      if (/[a-z]/.test(pwd)) {
        classes++;
      }
      if (/[A-Z]/.test(pwd)) {
        classes++;
      }
      if (/[0-9]/.test(pwd)) {
        classes++;
      }
      if (/[^a-zA-Z0-9]/.test(pwd)) {
        classes++;
      }
      if (classes < 3) {
        return I18n.tr('err_password_strong');
      }
    }
    return await ServiceManager.writeAdminPassword(ctx, pwd);
  }

  private static async writeAdminPassword(context: common.Context, pwd: string): Promise<string> {
    const ctx: common.Context = ServiceManager.normalizeCtx(context);
    await ServiceManager.ensureSecrets(ctx);
    const newSecret = ServiceManager.randomHex(32);
    if (!(await ServiceManager.writeSecrets(ctx, pwd, newSecret))) {
      return I18n.tr('err_write_secrets');
    }
    ServiceManager.adminPassword = pwd;
    ServiceManager.sessionSecret = newSecret;
    ServiceManager.initialized = true;
    // 服务在运行 → 重启以应用新密码（gui.js 启动时读取 ADMIN_PASSWORD 环境变量）
    const wasRunning = ServiceManager.wantRunning || await ServiceManager.isServiceAlive() || await ServiceManager.adminAlive();
    if (wasRunning) {
      ServiceManager.forceSpawn = true;
      await ServiceManager.stopAndWait();
      const ok = await ServiceManager.startAsync(ctx);
      if (!ok) {
        ServiceManager.forceSpawn = false;
        return I18n.tf('err_password_saved_restart_failed', ServiceManager.getLastError());
      }
    }
    return '';
  }

  /** 启动服务（异步，不阻塞 UI）；正在启动时复用同一个 Promise，30s 兜底解除卡死状态 */
  static startAsync(context: common.Context): Promise<boolean> {
    const ctx: common.Context = ServiceManager.normalizeCtx(context);
    ServiceManager.context = ctx;
    // 用户点了启动 → 清除手动停止标记
    ServiceManager.manualStopped = false;
    AppState.setManualStopped(false);
    AppState.setState('starting');
    if (ServiceManager.starting !== undefined) {
      return ServiceManager.starting;
    }
    const task: Promise<boolean> = ServiceManager.startInner(ctx);
    ServiceManager.starting = task;
    task.then(() => {
      if (ServiceManager.starting === task) {
        ServiceManager.starting = undefined;
      }
    }).catch(() => {
      if (ServiceManager.starting === task) {
        ServiceManager.starting = undefined;
      }
    });
    setTimeout(() => {
      if (ServiceManager.starting === task) {
        ServiceManager.starting = undefined;
        ServiceManager.lastErrorKey = 'err_start_timeout';
        ServiceManager.lastErrorArg = ServiceManager.stageLabel();
        ServiceManager.setStage('stage_start_timeout');
      }
    }, 30000);
    return task;
  }

  private static async startInner(ctx: common.Context): Promise<boolean> {
    // ctx 已由 startAsync 归一化
    ServiceManager.setStage('stage_starting');
    ServiceManager.reloadRuntimeSettings(ctx);
    // 先校验/解压运行时（覆盖安装升级到 v3 会重新解压 gui.js），必须在 probe 复用之前，
    // 否则旧 node 进程仍占端口时会跳过解压、继续跑旧 gui.js
    const report: (key: string, arg: string) => void = (key: string, arg: string): void => {
      ServiceManager.setStage(key, arg);
    };
    const install: RuntimeInstallResult = await RuntimeInstaller.ensure(ctx, ServiceManager.runtimeMarkerName(), report);
    ServiceManager.runtimeReady = install.ready;
    AppState.setRuntimeReady(install.ready);
    if (!install.ready) {
      ServiceManager.wantRunning = false;
      if (install.errorKey !== '') {
        return ServiceManager.fail(install.errorKey, install.errorArg);
      }
      if (ServiceManager.lastErrorKey === '') {
        return ServiceManager.fail('err_runtime_not_ready');
      }
      return false;
    }
    const forceSpawn: boolean = ServiceManager.forceSpawn;
    ServiceManager.forceSpawn = false;
    if (forceSpawn) {
      // 凭据变更：确保旧 node 进程退出后再拉起，避免复用旧密码进程
      await ServiceManager.stopAndWait();
    }
    if (RuntimeInstaller.consumeUpgraded()) {
      // 运行时刚升级：停掉可能残留的旧 node 进程并等待端口释放，确保用新 gui.js 重启
      hilog.info(DOMAIN, TAG, 'runtime upgraded, restart node with new gui.js');
      await ServiceManager.stopAndWait();
    } else if (!forceSpawn && await HttpProbe.probe(ServiceManager.webdavPort)) {
      // WebDAV 1900 已可达（本应用或遗留进程在跑）则直接复用，不再重复 fork
      ServiceManager.wantRunning = true;
      ServiceManager.pid = 0;
      ServiceManager.lastErrorKey = '';
      ServiceManager.lastErrorArg = '';
      AppState.clearError();
      ServiceManager.setStage('stage_already_running');
      hilog.info(DOMAIN, TAG, 'webdav already reachable, skip spawn');
      ServiceManager.notifyStatus(true);
      return true;
    } else if (await ServiceManager.adminAlive()) {
      // 3000 管理页在但 1900 已关（网页端刚停止 WebDAV）：停掉旧 node 再用新进程拉起，避免 3000 端口冲突
      hilog.info(DOMAIN, TAG, 'admin alive but webdav down, recycle node');
      await ServiceManager.stopAndWait();
    }
    await ServiceManager.ensureSecrets(ctx);
    ServiceManager.reloadRuntimeSettings(ctx);
    // 6.0.0：HUKS 加密增强（默认关闭）——HUKS 模式下启动文件桥，Node 侧配置读写经此加解密
    const storageMode: string = AppSettings.getStorageMode(ctx);
    let keychainDir: string = '';
    if (storageMode === 'huks') {
      const probeOk: boolean = await HuksKeyService.probe();
      if (!probeOk) {
        ServiceManager.wantRunning = false;
        ServiceManager.setStage('stage_start_failed');
        return ServiceManager.fail('err_huks_unavailable');
      }
      keychainDir = KeychainBridge.dirOf(ctx.filesDir);
      KeychainBridge.start(keychainDir);
    }
    const root = ctx.filesDir + '/webdav';
    const nodePath: string = ProcessLauncher.findNodePath(ctx);
    if (nodePath === '') {
      ServiceManager.setStage('stage_node_missing');
      return ServiceManager.fail('err_node_not_found', ctx.bundleCodeDir + '/libs/');
    }
    const scriptPath = root + '/gui.js';
    const logPath = root + '/webdav.log';
    LogManager.rotateLogIfNeeded(logPath);
    try {
      ServiceManager.setStage('stage_launch_node');
      const pid: number = ProcessLauncher.start(nodePath, scriptPath, root, logPath,
        ServiceManager.adminPassword, ServiceManager.sessionSecret,
        storageMode, keychainDir, ServiceManager.isPublicEdition(ctx) ? 'public' : 'private');
      if (pid <= 0) {
        KeychainBridge.stop();
        ServiceManager.wantRunning = false;
        ServiceManager.setStage('stage_exec_failed');
        ServiceManager.notifyStatus(false);
        return ServiceManager.fail('err_native', 'native startService failed');
      }
      ServiceManager.pid = pid;
      ProcessLauncher.savePid(ctx, pid);
      AppState.setPid(pid);
      ServiceManager.wantRunning = true;
      ServiceManager.lastErrorKey = '';
      ServiceManager.lastErrorArg = '';
      ServiceManager.setStage('stage_started_wait_port', String(pid));
      hilog.info(DOMAIN, TAG, 'service started pid=%{public}d path=%{public}s', pid, nodePath);
      // 启动后轮询端口（最多 6s），只以端口探测为准；--jitless 下首次加载模块可能需要数秒
      let up = false;
      for (let i = 0; i < 12; i++) {
        await ServiceManager.sleep(500);
        if (await HttpProbe.probe(ServiceManager.webdavPort)) {
          up = true;
          break;
        }
      }
      if (!up) {
        KeychainBridge.stop();
        ServiceManager.wantRunning = false;
        ServiceManager.pid = 0;
        ProcessLauncher.clearPid(ctx);
        ServiceManager.setStage('stage_start_failed');
        const tail = ServiceManager.readLogTail(800);
        ServiceManager.notifyStatus(false);
        return ServiceManager.fail('err_port_not_ready', tail !== '' ? tail : I18n.tr('diag_empty'));
      }
      ServiceManager.setStage('stage_started_port_ready', String(pid));
      ServiceManager.notifyStatus(true);
      return true;
    } catch (err) {
      KeychainBridge.stop();
      ServiceManager.wantRunning = false;
      ServiceManager.setStage('stage_start_exception');
      ServiceManager.notifyStatus(false);
      return ServiceManager.fail('err_start_exception', JSON.stringify(err) + ' msg=' + (err as Error).message);
    }
  }

  /** 是否公开版（包名以 .public 结尾：清空内置凭据、默认开启 BYO） */
  static isPublicEdition(ctx: common.Context): boolean {
    try {
      const name: string = ctx.applicationInfo.name;
      return name.endsWith('.public');
    } catch (e) {
      return false;
    }
  }

  static stop(): boolean {
    ServiceManager.wantRunning = false;
    const ctx = ServiceManager.context;
    // 6.0.3：先停 Node 子进程（同步等待退出），再拆 HUKS 桥，避免 Node 未退出时请求落空超时
    ProcessLauncher.stop(ctx);
    KeychainBridge.stop();
    ServiceManager.pid = 0;
    AppState.setPid(0);
    ServiceManager.lastErrorKey = '';
    ServiceManager.lastErrorArg = '';
    ServiceManager.setStage('stage_stopped');
    ServiceManager.notifyStatus(false);
    return true;
  }

  /** 6.0.3：停止服务并等待端口、管理页与子进程彻底退出（最多 10s，多轮补杀）；切换存储模式前必须确认无旧进程写盘 */
  static async stopAndWait(): Promise<boolean> {
    const ctx: common.Context | undefined = ServiceManager.context;
    for (let round: number = 0; round < 2; round++) {
      let pid: number = ProcessLauncher.getPid();
      if (pid <= 0 && ctx !== undefined) {
        pid = ProcessLauncher.readPid(ctx);
      }
      ServiceManager.stop();
      ServiceManager.reloadRuntimeSettings();
      for (let i = 0; i < 20; i++) {
        if (!(await HttpProbe.probe(ServiceManager.webdavPort)) && !(await ServiceManager.adminAlive()) && !ProcessLauncher.isPidAlive(pid)) {
          return true;
        }
        if (i === 10 && ctx !== undefined) {
          ProcessLauncher.stop(ctx);
        }
        await ServiceManager.sleep(250);
      }
    }
    return !(await HttpProbe.probe(ServiceManager.webdavPort)) && !(await ServiceManager.adminAlive()) && !ProcessLauncher.isPidAlive(ProcessLauncher.getPid());
  }

  /** 守护：每 intervalMs 检查一次，期望运行但端口不在则按需拉起（异步，不卡 UI） */
  static startGuard(intervalMs: number): void {
    if (TimerHub.has('service-guard')) {
      return;
    }
    TimerHub.startInterval('service-guard', intervalMs, (): void => {
      if (!ServiceManager.wantRunning || ServiceManager.starting !== undefined) {
        return;
      }
      ServiceManager.reloadRuntimeSettings();
      HttpProbe.probe(ServiceManager.webdavPort).then((up: boolean) => {
        if (!ServiceManager.wantRunning || ServiceManager.starting !== undefined) {
          return;
        }
        ServiceManager.notifyStatus(up);
        if (up) {
          return;
        }
        HttpProbe.adminAlive().then((admin: boolean) => {
          if (admin || !ServiceManager.wantRunning || ServiceManager.starting !== undefined) {
            return;
          }
          hilog.warn(DOMAIN, TAG, 'node process down, restarting');
          ServiceManager.notifyStatus(false);
          const ctx = ServiceManager.context;
          if (ctx !== undefined) {
            ServiceManager.startAsync(ctx);
          }
        });
      });
    });
  }

  static stopGuard(): void {
    TimerHub.stop('service-guard');
  }
}
