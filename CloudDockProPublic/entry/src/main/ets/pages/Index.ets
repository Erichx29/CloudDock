import { webview } from '@kit.ArkWeb';
import { util } from '@kit.ArkTS';
import { common, ConfigurationConstant, autoStartupManager, Want, wantConstant } from '@kit.AbilityKit';
import { fileUri, picker } from '@kit.CoreFileKit';
import { pasteboard, emitter } from '@kit.BasicServicesKit';
import { window } from '@kit.ArkUI';
import { KeyCode } from '@kit.InputKit';
import { TrayController } from '../common/TrayController';
import { ServiceManager } from '../common/ServiceManager';
import { AppSettings, LangMode, ThemeMode, StorageMode } from '../common/AppSettings';
import { StorageMigrator, MigrationResult } from '../common/security/StorageMigrator';
import { I18n, LANG_CHANGED_EVENT_ID, APP_FOREGROUND_EVENT_ID } from '../common/I18n';
import { TimerHub } from '../common/TimerHub';
import { AppState, AppStateSnapshot } from '../common/AppState';
import { UiConfig } from '../common/UiConfig';
import { IndexTitleBar } from './index/IndexTitleBar';
import { IndexConnectionCard } from './index/IndexConnectionCard';
import { DarkEnvCallback, WebdavHostBridge, ThemeButtonParams, LangButtonParams } from './index/IndexAux';

import { DARK_WEB_CSS, buildWebI18nJs, USE_LEGACY_WEB_INJECTION } from '../common/WebUi';

@Entry
@Component
struct Index {
  controller: webview.WebviewController = new webview.WebviewController();
  @State running: boolean = false;
  @State starting: boolean = false;
  @State infoMsg: string = '';
  @State errorMsg: string = '';
  @State stageText: string = '';
  @State showPwdEditor: boolean = false;
  @State oldPwd: string = '';
  @State newPwd: string = '';
  @State confirmPwd: string = '';
  @State pwdSaving: boolean = false;
  @State pwdMsg: string = '';
  @State pwdMsgError: boolean = false;
  @State webReady: boolean = false;
  @State versionText: string = '';
  @State lanIp: string = '';
  @State webdavPort: number = 1900;
  @State listenLocal: boolean = false;
  @State passwordPolicy: string = 'compat';
  @State webError: string = '';
  @State reconnecting: boolean = false;
  @State tokenNoticeText: string = '';
  @State tokenNoticeLevel: string = '';
  // 外观 / 语言 / 关闭提示（设置面板）
  @State theme: string = 'system';
  @State language: string = 'system';
  @State closeHint: boolean = true;
  // 6.0.0：HUKS 加密增强（默认关，原生设置项）
  @State huksEnabled: boolean = false;
  @State huksBusy: boolean = false;
  @State huksSupported: boolean = true;
  @State huksMsg: string = '';
  @State showSettings: boolean = false;
  // 6.1.0：开源许可 / 致谢弹窗
  @State showLicenseDialog: boolean = false;
  @State showAckDialog: boolean = false;
  @State licenseNoticeText: string = '';
  /** 系统当前是否深色（主题=跟随系统时用于管理页深色适配） */
  @State sysDark: boolean = false;
  /** 标题栏右侧为系统三键（最大化/最小化/关闭）预留的宽度（vp） */
  @State titleReserve: number = 148;
  /** 开机自启状态：on / off / unsupported / unknown */
  @State autoStartup: string = 'unknown';
  /** 内置管理页导航状态（返回 / 前进按钮可用性） */
  @State canGoBack: boolean = false;
  @State canGoForward: boolean = false;
  // 首次进入引导：选择保留默认密码进入，或修改为自己密码
  @State showFirstRun: boolean = false;
  @State firstRunEdit: boolean = false;
  @State firstRunPwd: string = '';
  @State firstRunConfirm: string = '';
  @State firstRunBusy: boolean = false;
  @State firstRunMsg: string = '';
  @State firstRunMsgError: boolean = false;
  private webTimer: number = -1;
  private webRetryTimer: number = -1;
  private webAutoRetried: boolean = false;
  // 忘记密码备用方案：连续快速点击「刷新」累计次数与上次点击时间
  private refreshTapCount: number = 0;
  private refreshTapAt: number = 0;
  private pwdMsgTimer: number = -1;
  private infoTimer: number = -1;
  private autoStartupTicks: number = 0;
  private autoStartupSeq: number = 0;
  private settingsFocusIndex: number = 0;
  private appStateCancel: (() => void) | undefined = undefined;
  private webUrl: string = '';
  private tokenNoticeDismissed: string = '';
  private hostCtx: common.UIAbilityContext | undefined = undefined;
  /** 6.1.0：上游致谢仓库地址（外部浏览器打开） */
  private readonly upstreamRepoUrl: string = 'https://github.com/RzdPai/Huawei_Cloud_Webdav';
  /** 6.1.4：开源仓库地址（GitHub 主站，Gitee / GitCode 镜像，点击可跳转外部浏览器） */
  private readonly githubRepoUrl: string = 'https://github.com/Erichx29/CloudDock';
  private readonly giteeRepoUrl: string = 'https://gitee.com/Erichx29/CloudDock';
  private readonly gitcodeRepoUrl: string = 'https://gitcode.com/Eric_0129/CloudDock';
  /** 联系邮箱（点击可唤起系统邮件客户端） */
  private readonly contactEmail: string = '763520588@qq.com';
  private envCallback: DarkEnvCallback | undefined = undefined;
  private envCallbackId: number = -1;
  private webdavHost: WebdavHostBridge = new WebdavHostBridge(
    (text: string): void => {
      this.saveConfigToLocal(text);
    },
    (): void => {
      this.pickConfigFromLocal();
    },
    (lang: string): void => {
      this.applyWebLanguage(lang);
    },
    (text: string, level: string): void => {
      if (text === '') {
        this.tokenNoticeText = '';
        this.tokenNoticeLevel = '';
        this.tokenNoticeDismissed = '';
        return;
      }
      if (text === this.tokenNoticeDismissed) {
        return;
      }
      this.tokenNoticeText = text;
      this.tokenNoticeLevel = level;
    },
    (text: string): void => {
      this.saveDiagnosticsToLocal(text);
    },
    (path: string, fileName: string): void => {
      this.saveDownloadedToLocal(path, fileName);
    },
    (path: string, mimeType: string): void => {
      this.openDownloadedExternal(path, mimeType);
    },
    (url: string): void => {
      this.openExternalUrl(url);
    });
  private statusListener: (alive: boolean) => void = (alive: boolean): void => {
    this.handleStatus(alive);
  };
  /** 应用回到前台（如从系统设置返回）时刷新开机自启状态 */
  private onAppForeground = (eventData: emitter.EventData): void => {
    this.refreshAutoStartup();
  };

  /** 当前语言偏好（@State language 为 string，这里收敛为 LangMode） */
  private currentLangMode(): LangMode {
    if (this.language === 'zh') {
      return 'zh';
    }
    if (this.language === 'en') {
      return 'en';
    }
    return 'system';
  }

  /** 按当前语言偏好取多语言文案（读 @State language 建立依赖，切换语言后自动重渲染） */
  private tr(key: string): string {
    return I18n.t(this.hostCtx, key, this.currentLangMode());
  }

  /** 按资源名取多语言文案（动态拼接用）；上下文未就绪或缺失时返回空串 */
  private rs(key: string): string {
    return this.tr(key);
  }

  /** 管理页 Token 提醒点击后滚动到账号区 */
  private scrollToAccounts(): void {
    if (!this.webReady) {
      return;
    }
    try {
      this.controller.runJavaScript(
        "window.scrollTo && (function(){var el=document.getElementById('accountsCard'); if(el){el.scrollIntoView({behavior:'smooth',block:'start'});}})()"
      ).catch((err: Error) => {
        console.error('scrollToAccounts failed: ' + err.message);
      });
    } catch (err) {
      console.error('scrollToAccounts exception: ' + (err as Error).message);
    }
  }

  private handleStatus(alive: boolean): void {
    this.running = alive;
    if (alive) {
      const wasReconnecting = this.reconnecting;
      this.reconnecting = false;
      if (this.webReady) {
        // 重连恢复：保留页面只刷新，不重新挂载，避免表单/滚动位置丢失
        if (wasReconnecting) {
          this.refreshWeb();
        }
      } else {
        this.scheduleWeb();
      }
    } else if (ServiceManager.isWantRunning()) {
      // 异常掉线（守护会 2s 内拉起）：先确认 3000 管理页也不在（网页端只停 WebDAV 的情况保留页面）
      this.checkReconnect();
    } else {
      // 用户主动停止：卸载管理页
      this.reconnecting = false;
      this.clearWebTimer();
      this.webReady = false;
      this.webUrl = '';
      this.canGoBack = false;
      this.canGoForward = false;
    }
  }

  /** 区分「异常掉线」与「网页端只停 WebDAV」：前者盖重连遮罩，后者保留管理页可用 */
  private async checkReconnect(): Promise<void> {
    try {
      const adminUp = await ServiceManager.isAdminAlive();
      if (!this.running && ServiceManager.isWantRunning() && !adminUp) {
        this.reconnecting = true;
      } else {
        this.reconnecting = false;
      }
    } catch (err) {
      this.reconnecting = false;
    }
  }

  /** 管理页加载失败：展示提示并自动重试一次 */
  private onWebError(info: string): void {
    this.webError = info;
    if (this.webAutoRetried) {
      return;
    }
    this.webAutoRetried = true;
    if (this.webRetryTimer >= 0) {
      clearTimeout(this.webRetryTimer);
    }
    this.webRetryTimer = setTimeout(() => {
      this.webRetryTimer = -1;
      if (this.webError !== '' && this.running) {
        this.refreshWeb();
      }
    }, 1500);
  }

  private async copyText(text: string, tipKey: string): Promise<void> {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
      await pasteboard.getSystemPasteboard().setData(data);
      this.setInfoMsg(this.rs(tipKey), 4000);
    } catch (err) {
      this.setInfoMsg(this.rs('msg_copy_failed') + (err as Error).message, UiConfig.INFO_MEDIUM_MS);
    }
  }

  /** 服务就绪后再等待 800ms 让端口完全可用，然后挂载 Web 加载管理后台（避免过早加载失败） */
  private scheduleWeb(): void {
    if (this.webReady || this.webTimer >= 0) {
      return;
    }
    this.webTimer = setTimeout(() => {
      this.webTimer = -1;
      this.webReady = true;
    }, 800);
  }

  private clearWebTimer(): void {
    if (this.webTimer >= 0) {
      clearTimeout(this.webTimer);
      this.webTimer = -1;
    }
  }

  /** 密码写入并重启服务后，重新挂载 Web 使旧登录会话失效、回到登录页 */
  private reloadAdminWeb(): void {
    this.clearWebTimer();
    this.webReady = false;
    this.scheduleWeb();
  }

  private notifyWebSave(ok: boolean, msg: string): void {
    const js = 'window.__onConfigSaveResult && window.__onConfigSaveResult(' +
      (ok ? 'true' : 'false') + ',' + JSON.stringify(msg) + ')';
    try {
      this.controller.runJavaScript(js).catch((err: Error) => {
        // 页面尚未就绪时忽略回调失败
      });
    } catch (err) {
      // 忽略
    }
  }

  private notifyWebDiagnosticsSave(ok: boolean, msg: string): void {
    const js = 'window.__onDiagnosticsSaveResult && window.__onDiagnosticsSaveResult(' +
      (ok ? 'true' : 'false') + ',' + JSON.stringify(msg) + ')';
    try {
      this.controller.runJavaScript(js).catch((err: Error) => {
        // 页面尚未就绪时忽略回调失败
      });
    } catch (err) {
      // 忽略
    }
  }

  private notifyWebPick(ok: boolean, text: string, msg: string): void {
    const js = 'window.__onConfigPickResult && window.__onConfigPickResult(' +
      (ok ? 'true' : 'false') + ',' + JSON.stringify(text) + ',' + JSON.stringify(msg) + ')';
    try {
      this.controller.runJavaScript(js).catch((err: Error) => {
        // 页面尚未就绪时忽略回调失败
      });
    } catch (err) {
      // 忽略
    }
  }

  /** 管理页点「导出配置」后弹出系统保存面板：把 users.json 文本保存为本地文件 */
  private async saveConfigToLocal(text: string): Promise<void> {
    try {
      const ctx = this.hostCtx;
      if (ctx === undefined) {
        this.notifyWebSave(false, this.tr('err_context_not_ready'));
        return;
      }
      const options = new picker.DocumentSaveOptions();
      options.newFileNames = ['users.json'];
      const docPicker = new picker.DocumentViewPicker(ctx);
      const uris = await docPicker.save(options);
      if (uris === undefined || uris.length === 0 || uris[0].length === 0) {
        this.notifyWebSave(false, this.tr('msg_save_cancelled'));
        return;
      }
      const uri = uris[0];
      const saved = ServiceManager.writeTextToUri(uri, text);
      this.notifyWebSave(true, saved);
    } catch (err) {
      this.notifyWebSave(false, (err as Error).message);
    }
  }

  /** 管理页点「导出日志」后弹出系统保存面板：把诊断日志保存为本地文件 */
  private async saveDiagnosticsToLocal(text: string): Promise<void> {
    try {
      const ctx = this.hostCtx;
      if (ctx === undefined) {
        this.notifyWebDiagnosticsSave(false, this.tr('err_context_not_ready'));
        return;
      }
      const options = new picker.DocumentSaveOptions();
      options.newFileNames = ['webdav-diagnostics.log'];
      const docPicker = new picker.DocumentViewPicker(ctx);
      const uris = await docPicker.save(options);
      if (uris === undefined || uris.length === 0 || uris[0].length === 0) {
        this.notifyWebDiagnosticsSave(false, this.tr('msg_save_cancelled'));
        return;
      }
      const saved = ServiceManager.writeTextToUri(uris[0], text);
      this.notifyWebDiagnosticsSave(true, saved);
    } catch (err) {
      this.notifyWebDiagnosticsSave(false, (err as Error).message);
    }
  }

  /** 5.2.0：管理页文件「下载」——把服务端落到沙箱的副本保存到用户通过系统面板选择的位置 */
  private async saveDownloadedToLocal(path: string, fileName: string): Promise<void> {
    try {
      const ctx = this.hostCtx;
      if (ctx === undefined) {
        this.notifyWebDriveSave(false, this.tr('err_context_not_ready'));
        return;
      }
      const options = new picker.DocumentSaveOptions();
      options.newFileNames = [fileName && fileName.length > 0 ? fileName : 'download'];
      const docPicker = new picker.DocumentViewPicker(ctx);
      const uris = await docPicker.save(options);
      if (uris === undefined || uris.length === 0 || uris[0].length === 0) {
        this.notifyWebDriveSave(false, 'cancelled');
        return;
      }
      const saved = ServiceManager.copyFileToUri(path, uris[0]);
      this.notifyWebDriveSave(true, saved);
    } catch (err) {
      this.notifyWebDriveSave(false, (err as Error).message);
    }
  }

  /** 5.2.0：管理页文件「用其他应用打开」——以 fileUri + 临时读授权拉起系统应用选择 */
  private openDownloadedExternal(path: string, mimeType: string): void {
    const ctx = this.hostCtx;
    if (ctx === undefined) {
      this.notifyWebDriveOpen(false, this.tr('err_context_not_ready'));
      return;
    }
    try {
      const uri = fileUri.getUriFromPath(path);
      const params: Record<string, Object> = {};
      params[wantConstant.Params.PARAMS_STREAM] = [uri];
      const want: Want = {
        action: 'ohos.want.action.viewData',
        uri: uri,
        type: mimeType && mimeType.length > 0 ? mimeType : 'application/octet-stream',
        flags: wantConstant.Flags.FLAG_AUTH_READ_URI_PERMISSION,
        parameters: params
      };
      ctx.startAbility(want).then(() => {
        this.notifyWebDriveOpen(true, '');
      }).catch((err: Error) => {
        this.notifyWebDriveOpen(false, err.message);
      });
    } catch (err) {
      this.notifyWebDriveOpen(false, (err as Error).message);
    }
  }

  private notifyWebDriveSave(ok: boolean, msg: string): void {
    const js = 'window.__onDriveSaveResult && window.__onDriveSaveResult(' +
      (ok ? 'true' : 'false') + ',' + JSON.stringify(msg) + ')';
    try {
      this.controller.runJavaScript(js).catch((err: Error) => {
        // 页面尚未就绪时忽略回调失败
      });
    } catch (err) {
      // 忽略
    }
  }

  private notifyWebDriveOpen(ok: boolean, msg: string): void {
    const js = 'window.__onDriveOpenResult && window.__onDriveOpenResult(' +
      (ok ? 'true' : 'false') + ',' + JSON.stringify(msg) + ')';
    try {
      this.controller.runJavaScript(js).catch((err: Error) => {
        // 页面尚未就绪时忽略回调失败
      });
    } catch (err) {
      // 忽略
    }
  }

  /** 管理页点「选择 users.json 文件」：系统文件选择面板读取本地配置内容 */
  private async pickConfigFromLocal(): Promise<void> {
    try {
      const ctx = this.hostCtx;
      if (ctx === undefined) {
        this.notifyWebPick(false, '', this.tr('err_context_not_ready'));
        return;
      }
      const options = new picker.DocumentSelectOptions();
      options.maxSelectNumber = 1;
      const docPicker = new picker.DocumentViewPicker(ctx);
      const uris = await docPicker.select(options);
      if (uris === undefined || uris.length === 0 || uris[0].length === 0) {
        this.notifyWebPick(false, '', this.tr('msg_pick_cancelled'));
        return;
      }
      const text = ServiceManager.readTextFromUri(uris[0]);
      this.notifyWebPick(true, text, uris[0]);
    } catch (err) {
      this.notifyWebPick(false, '', (err as Error).message + this.tr('msg_pick_hint_suffix'));
    }
  }

  aboutToAppear(): void {
    ServiceManager.addStatusListener(this.statusListener);
    try {
      emitter.on(APP_FOREGROUND_EVENT_ID, this.onAppForeground);
    } catch (err) {
      // 监听失败不影响功能
    }
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.hostCtx = ctx;
    this.theme = AppSettings.getTheme(ctx);
    this.language = AppSettings.getLanguage(ctx);
    I18n.setMode(this.currentLangMode());
    this.closeHint = AppSettings.getCloseHint(ctx);
    this.huksEnabled = AppSettings.getStorageMode(ctx) === 'huks';
    this.refreshAutoStartup();
    // 系统深浅色跟踪（主题=跟随系统时用于管理页样式）
    this.sysDark = this.readSystemDark();
    try {
      const cb = new DarkEnvCallback((dark: boolean): void => {
        if (dark !== this.sysDark) {
          this.sysDark = dark;
          this.syncWebTheme();
        }
      });
      this.envCallback = cb;
      this.envCallbackId = ctx.getApplicationContext().on('environment', cb);
    } catch (err) {
      // 监听失败不影响功能
    }
    // 自定义标题栏：计算右侧系统三键预留宽度（窗口创建后可能稍晚就绪，延后重试一次）
    this.updateTitleReserve();
    setTimeout(() => {
      this.updateTitleReserve();
    }, 800);
    this.versionText = ServiceManager.getAppVersion();
    this.lanIp = ServiceManager.getLanIp();
    this.refreshRuntimeSettings();
    this.stageText = ServiceManager.getStageText();
    this.appStateCancel = AppState.subscribe((snap: AppStateSnapshot): void => {
      this.stageText = ServiceManager.getStageText();
    });
    TimerHub.startInterval('index-stage', 500, (): void => {
      this.stageText = ServiceManager.getStageText();
    });
    TimerHub.startInterval('index-runtime', 1500, (): void => {
      this.refreshRuntimeSettings();
    });
    // 沙箱凭证不存在（新装/清除数据/卸载重装）→ 弹出首次选择
    ServiceManager.ensureSecrets(ctx).then(() => {
      if (!ServiceManager.isInitialized()) {
        this.showFirstRun = true;
      }
    });
    // 打开应用自动启动服务，成功后由 running=true 触发 Web 挂载并自动加载管理后台
    this.autoStart();
  }

  onPageShow(): void {
    TimerHub.resume('index-stage');
    TimerHub.resume('index-runtime');
    this.refreshRuntimeSettings();
    if (this.showSettings) {
      TimerHub.resume('index-autostart');
    }
    // 从系统设置等外部页面返回时刷新开机自启状态
    this.refreshAutoStartup();
    if (this.showSettings) {
      this.startAutoStartupWatch(10);
    }
  }

  onPageHide(): void {
    TimerHub.pause('index-stage');
    TimerHub.pause('index-runtime');
    TimerHub.pause('index-autostart');
  }

  aboutToDisappear(): void {
    ServiceManager.removeStatusListener(this.statusListener);
    try {
      emitter.off(APP_FOREGROUND_EVENT_ID, this.onAppForeground);
    } catch (err) {
      // 忽略
    }
    this.stopAutoStartupWatch();
    if (this.infoTimer >= 0) {
      clearTimeout(this.infoTimer);
      this.infoTimer = -1;
    }
    if (this.envCallbackId >= 0 && this.hostCtx !== undefined) {
      try {
        this.hostCtx.getApplicationContext().off('environment', this.envCallbackId);
      } catch (err) {
        // 忽略
      }
      this.envCallbackId = -1;
      this.envCallback = undefined;
    }
    this.clearWebTimer();
    TimerHub.stop('index-stage');
    TimerHub.stop('index-runtime');
    TimerHub.stop('index-autostart');
    if (this.appStateCancel !== undefined) {
      this.appStateCancel();
      this.appStateCancel = undefined;
    }
    if (this.pwdMsgTimer >= 0) {
      clearTimeout(this.pwdMsgTimer);
      this.pwdMsgTimer = -1;
    }
    if (this.webRetryTimer >= 0) {
      clearTimeout(this.webRetryTimer);
      this.webRetryTimer = -1;
    }
  }

  /** 设置主页提示词；autoHideMs>0 时到时自动清除，避免旧提示（如首次引导提示）长期滞留 */
  private setInfoMsg(msg: string, autoHideMs: number = UiConfig.INFO_DEFAULT_MS): void {
    if (this.infoTimer >= 0) {
      clearTimeout(this.infoTimer);
      this.infoTimer = -1;
    }
    this.infoMsg = msg;
    if (msg === '' || autoHideMs <= 0) {
      return;
    }
    this.infoTimer = setTimeout(() => {
      this.infoTimer = -1;
      if (this.infoMsg === msg) {
        this.infoMsg = '';
      }
    }, autoHideMs);
  }

  /** 设置提示词；autoHide=true（改密/备用重置成功）时 5 秒后自动隐藏 */
  private setPwdMsg(msg: string, autoHide: boolean, isError: boolean): void {
    if (this.pwdMsgTimer >= 0) {
      clearTimeout(this.pwdMsgTimer);
      this.pwdMsgTimer = -1;
    }
    this.pwdMsg = msg;
    this.pwdMsgError = isError;
    if (!autoHide || msg === '') {
      return;
    }
    this.pwdMsgTimer = setTimeout(() => {
      this.pwdMsgTimer = -1;
      if (this.pwdMsg === msg) {
        this.pwdMsg = '';
      }
    }, UiConfig.PWD_MSG_MS);
  }

  private refreshWeb(): void {
    if (!this.webReady) {
      return;
    }
    try {
      this.controller.refresh();
    } catch (err) {
      // Web 尚未挂载完成时忽略
    }
  }

  private async refreshStatus(): Promise<void> {
    const alive = await TrayController.checkServiceAlive();
    this.handleStatus(alive);
  }

  /** 进入应用自动启动：已运行则直接展示管理页；否则拉起后展示（用户手动停止过则不自动拉起） */
  private async autoStart(): Promise<void> {
    if (ServiceManager.isManuallyStopped()) {
      this.running = false;
      this.infoMsg = this.rs('msg_manual_stopped');
      return;
    }
    if (await ServiceManager.isServiceAlive()) {
      this.handleStatus(true);
      return;
    }
    if (this.starting) {
      return;
    }
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.starting = true;
    this.errorMsg = '';
    this.infoMsg = this.rs('msg_auto_starting');
    try {
      const ok = await ServiceManager.startAsync(ctx);
      if (ok) {
        this.handleStatus(true);
        this.infoMsg = '';
      } else {
        this.infoMsg = '';
        this.errorMsg = ServiceManager.getLastError();
      }
    } catch (err) {
      this.infoMsg = '';
      this.errorMsg = 'auto start exception: ' + (err as Error).message;
    } finally {
      this.starting = false;
    }
  }

  private async doStart(): Promise<void> {
    if (this.starting) {
      return;
    }
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.starting = true;
    this.errorMsg = '';
    this.infoMsg = this.rs('msg_preparing_env');
    try {
      const ok = await ServiceManager.startAsync(ctx);
      if (ok) {
        this.handleStatus(true);
        this.infoMsg = '';
      } else {
        this.infoMsg = '';
        this.errorMsg = ServiceManager.getLastError();
      }
    } catch (err) {
      this.infoMsg = '';
      this.errorMsg = 'start exception: ' + (err as Error).message;
    } finally {
      this.starting = false;
    }
  }

  private doStop(): void {
    ServiceManager.stopByUser();
    this.clearWebTimer();
    this.webReady = false;
    this.running = false;
    this.reconnecting = false;
    this.webError = '';
    this.webAutoRetried = false;
    this.infoMsg = '';
    this.errorMsg = '';
  }

  /** 停止服务前确认（官方 AlertDialog） */
  private confirmStop(): void {
    this.getUIContext().showAlertDialog({
      title: this.tr('dlg_stop_title'),
      message: this.tr('dlg_stop_msg'),
      primaryButton: {
        value: this.tr('btn_cancel'),
        action: () => {
          // 取消：不执行
        }
      },
      secondaryButton: {
        value: this.tr('btn_confirm'),
        action: () => {
          this.doStop();
        }
      }
    });
  }

  /** 重置密码前确认（官方 AlertDialog，防止误触连续刷新） */
  private confirmResetPwd(): void {
    this.getUIContext().showAlertDialog({
      title: this.tr('dlg_reset_title'),
      message: this.tr('dlg_reset_msg'),
      primaryButton: {
        value: this.tr('btn_cancel'),
        action: () => {
          // 取消：不执行
        }
      },
      secondaryButton: {
        value: this.tr('btn_confirm'),
        action: () => {
          this.doFallbackResetPwd();
        }
      }
    });
  }

  /** 首次进入：保留初始默认密码，写入沙箱凭证并生效 */
  private async doFirstRunKeepDefault(): Promise<void> {
    if (this.firstRunBusy) {
      return;
    }
    this.firstRunBusy = true;
    this.firstRunMsg = this.rs('first_run_saving');
    this.firstRunMsgError = false;
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    try {
      const err = await ServiceManager.resetAdminPassword(ctx);
      if (err === '') {
        this.showFirstRun = false;
        this.errorMsg = '';
        this.setInfoMsg(this.rs('first_run_saved_keep'), UiConfig.INFO_LONG_MS);
        this.reloadAdminWeb();
      } else {
        this.firstRunMsg = this.rs('first_run_save_fail_prefix') + err;
        this.firstRunMsgError = true;
      }
    } catch (err) {
      this.firstRunMsg = this.rs('first_run_save_exception_prefix') + (err as Error).message;
      this.firstRunMsgError = true;
    } finally {
      this.firstRunBusy = false;
    }
  }

  /** 首次进入：修改为自己密码，写入沙箱凭证并生效 */
  private async doFirstRunChangePwd(): Promise<void> {
    if (this.firstRunBusy) {
      return;
    }
    const pwd = this.firstRunPwd.trim();
    if (pwd.length < 4 || pwd.length > 32) {
      this.firstRunMsg = this.rs('pwd_err_len');
      this.firstRunMsgError = true;
      return;
    }
    if (pwd !== this.firstRunConfirm.trim()) {
      this.firstRunMsg = this.rs('pwd_err_mismatch');
      this.firstRunMsgError = true;
      return;
    }
    this.firstRunBusy = true;
    this.firstRunMsg = this.rs('first_run_saving');
    this.firstRunMsgError = false;
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    try {
      const err = await ServiceManager.setAdminPassword(ctx, pwd);
      if (err === '') {
        this.showFirstRun = false;
        this.firstRunPwd = '';
        this.firstRunConfirm = '';
        this.errorMsg = '';
        this.setInfoMsg(this.rs('first_run_saved_change'), UiConfig.INFO_LONG_MS);
        this.reloadAdminWeb();
      } else {
        this.firstRunMsg = this.rs('first_run_save_fail_prefix') + err;
        this.firstRunMsgError = true;
      }
    } catch (err) {
      this.firstRunMsg = this.rs('first_run_save_exception_prefix') + (err as Error).message;
      this.firstRunMsgError = true;
    } finally {
      this.firstRunBusy = false;
    }
  }

  private async copyDefaultPwd(): Promise<void> {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN,
        ServiceManager.getDefaultAdminPassword());
      await pasteboard.getSystemPasteboard().setData(data);
      this.firstRunMsg = this.rs('first_run_copied_default');
      this.firstRunMsgError = false;
    } catch (err) {
      this.firstRunMsg = this.rs('msg_copy_failed') + ServiceManager.getDefaultAdminPassword();
      this.firstRunMsgError = true;
    }
  }

  private async doSavePwd(): Promise<void> {
    if (this.pwdSaving) {
      return;
    }
    const oldPwd = this.oldPwd.trim();
    if (oldPwd === '') {
      this.setPwdMsg(this.rs('pwd_err_old_empty'), false, true);
      return;
    }
    const pwd = this.newPwd.trim();
    if (pwd.length < 4 || pwd.length > 32) {
      this.setPwdMsg(this.rs('pwd_err_len'), false, true);
      return;
    }
    if (pwd !== this.confirmPwd.trim()) {
      this.setPwdMsg(this.rs('pwd_err_mismatch'), false, true);
      return;
    }
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.pwdSaving = true;
    this.setPwdMsg(this.rs('pwd_checking'), false, false);
    let msg = '';
    let ok = false;
    let isError = true;
    try {
      const okOld = await ServiceManager.verifyAdminPassword(ctx, oldPwd);
      if (!okOld) {
        msg = this.rs('pwd_err_old_wrong');
      } else {
        this.setPwdMsg(this.rs('pwd_saving'), false, false);
        const err = await ServiceManager.setAdminPassword(ctx, pwd);
        if (err === '') {
          this.oldPwd = '';
          this.newPwd = '';
          this.confirmPwd = '';
          this.showPwdEditor = false;
          this.errorMsg = '';
          // 改密后清掉主页旧提示（如首次引导的默认密码提示），避免与当前密码状态不一致
          this.setInfoMsg('');
          msg = this.rs('pwd_ok');
          ok = true;
          isError = false;
          this.reloadAdminWeb();
        } else {
          msg = this.rs('pwd_fail_prefix') + err;
        }
      }
    } catch (err) {
      msg = this.rs('pwd_exception_prefix') + (err as Error).message;
    } finally {
      this.pwdSaving = false;
    }
    this.setPwdMsg(msg, ok, isError);
  }

  /**
   * 刷新按钮：正常刷新状态；同时作为「忘记原密码」备用入口——
   * 2 秒内连续快速点击 5 次，弹出确认后重置为初始默认密码。
   */
  private onRefreshClick(): void {
    this.refreshWeb();
    this.refreshStatus();
    this.lanIp = ServiceManager.getLanIp();
    const now = Date.now();
    if (now - this.refreshTapAt <= 2000) {
      this.refreshTapCount += 1;
    } else {
      this.refreshTapCount = 1;
    }
    this.refreshTapAt = now;
    if (this.refreshTapCount >= 5) {
      this.refreshTapCount = 0;
      this.refreshTapAt = 0;
      this.confirmResetPwd();
    }
  }

  /** 备用方案：忘记原密码时连续点击「刷新」5 次，重置为初始默认密码并重启服务 */
  private async doFallbackResetPwd(): Promise<void> {
    if (this.pwdSaving) {
      return;
    }
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.pwdSaving = true;
    this.showPwdEditor = false;
    this.oldPwd = '';
    this.newPwd = '';
    this.confirmPwd = '';
    this.setPwdMsg('', false, false);
    let msg = '';
    try {
      const err = await ServiceManager.resetAdminPassword(ctx);
      if (err === '') {
        this.errorMsg = '';
        msg = this.rs('msg_reset_ok_prefix') + ServiceManager.getDefaultAdminPassword() +
          this.rs('msg_reset_ok_suffix');
        this.reloadAdminWeb();
      } else {
        msg = this.rs('msg_reset_fail_prefix') + err;
      }
    } catch (err) {
      msg = this.rs('msg_reset_exception_prefix') + (err as Error).message;
    } finally {
      this.pwdSaving = false;
    }
    // 重置入口在主页面（设置面板未打开），提示显示在主页提示条并保留 8 秒后自动隐藏
    this.setInfoMsg(msg, UiConfig.INFO_LONG_MS);
  }

  private applyTheme(mode: ThemeMode): void {
    this.theme = mode;
    const ctx = this.hostCtx;
    if (ctx !== undefined) {
      AppSettings.setTheme(ctx, mode);
    }
    // 管理页内容深浅色同步（不依赖 ArkWeb 自动暗化）
    this.syncWebTheme();
  }

  /** 管理页语言按钮 → 同步应用全局语言偏好（设置面板、托盘、管理页一并刷新） */
  private applyWebLanguage(lang: string): void {
    const mode: LangMode = lang === 'en' ? 'en' : 'zh';
    if (this.currentLangMode() === mode) {
      // 应用语言已是目标值，但 Web 端可能因 cookie/URL 仍停留在另一语言，主动同步一次
      this.syncWebLanguage();
      return;
    }
    this.applyLanguage(mode);
  }

  private applyLanguage(mode: LangMode): void {
    this.language = mode;
    const ctx = this.hostCtx;
    if (ctx !== undefined) {
      AppSettings.setLanguage(ctx, mode);
    }
    I18n.setMode(mode);
    // 管理页文案即时切换（注入/切换翻译脚本）
    this.syncWebLanguage();
    // 通知 EntryAbility 按新语言重建托盘菜单/悬停文案/卡片标题
    try {
      emitter.emit(LANG_CHANGED_EVENT_ID, { data: {} });
    } catch (err) {
      // 通知失败不影响主页面语言切换
    }
  }

  /** 是否为内置管理页（仅对管理页注入深色样式/翻译脚本，避免污染华为账号登录等外部页面） */
  private isAdminWebUrl(url: string): boolean {
    return url.startsWith('http://127.0.0.1:3000') || url.startsWith('http://localhost:3000');
  }

  /** 刷新内置管理页导航按钮可用状态 */
  private updateWebNav(): void {
    try {
      this.canGoBack = this.controller.accessBackward();
      this.canGoForward = this.controller.accessForward();
    } catch (err) {
      // Web 未就绪时忽略
    }
  }

  private webBack(): void {
    if (!this.canGoBack) {
      return;
    }
    try {
      this.controller.backward();
    } catch (err) {
      // 忽略
    }
    setTimeout(() => {
      this.updateWebNav();
    }, UiConfig.WEB_NAV_REFRESH_MS);
  }

  private webForward(): void {
    if (!this.canGoForward) {
      return;
    }
    try {
      this.controller.forward();
    } catch (err) {
      // 忽略
    }
    setTimeout(() => {
      this.updateWebNav();
    }, UiConfig.WEB_NAV_REFRESH_MS);
  }

  private webReload(): void {
    this.refreshWeb();
    setTimeout(() => {
      this.updateWebNav();
    }, UiConfig.WEB_NAV_REFRESH_MS);
  }

  private webHome(): void {
    try {
      this.controller.loadUrl('http://127.0.0.1:3000');
    } catch (err) {
      // 忽略
    }
    setTimeout(() => {
      this.updateWebNav();
    }, UiConfig.WEB_NAV_REFRESH_MS);
  }

  /** 把当前语言同步到管理页（注入翻译脚本；切回中文时恢复原始文案） */
  private syncWebLanguage(): void {
    if (!this.webReady || !this.isAdminWebUrl(this.webUrl)) {
      return;
    }
    const lang: string = I18n.effective(this.currentLangMode()) === 'en' ? 'en' : 'zh';
    try {
      if (!USE_LEGACY_WEB_INJECTION) {
        this.controller.runJavaScript('window.__webdavSetLanguage && window.__webdavSetLanguage("' + lang + '")')
          .catch((err: Error) => {
            // 页面未就绪时忽略
          });
        return;
      }
      this.controller.runJavaScript(buildWebI18nJs(lang)).catch((err: Error) => {
        // 页面未就绪时忽略
      });
    } catch (err) {
      // 忽略
    }
  }

  /** 查询系统「应用启动管理」中本应用的开机自启状态 */
  private refreshAutoStartup(): void {
    try {
      if (!autoStartupManager.isAutoStartupSupported()) {
        this.autoStartup = 'unsupported';
        return;
      }
      this.autoStartupSeq += 1;
      const seq = this.autoStartupSeq;
      autoStartupManager.getAutoStartupStatusForSelf().then((on: boolean) => {
        if (seq === this.autoStartupSeq) {
          this.autoStartup = on ? 'on' : 'off';
        }
      }).catch((err: Error) => {
        if (seq === this.autoStartupSeq) {
          this.autoStartup = 'unknown';
        }
      });
    } catch (err) {
      this.autoStartup = 'unknown';
    }
  }

  /**
   * 轮询自启状态：PC 上系统设置可能以独立窗口打开，应用不一定触发 onForeground，
   * 且状态写入可能有短暂延迟，因此在跳转后短时轮询，确保返回时状态能实时更新。
   */
  private startAutoStartupWatch(seconds: number): void {
    this.stopAutoStartupWatch();
    this.autoStartupTicks = seconds;
    this.refreshAutoStartup();
    TimerHub.startInterval('index-autostart', 1000, (): void => {
      if (this.autoStartupTicks <= 0) {
        this.stopAutoStartupWatch();
        return;
      }
      this.autoStartupTicks -= 1;
      this.refreshAutoStartup();
    });
  }

  private stopAutoStartupWatch(): void {
    TimerHub.stop('index-autostart');
    this.autoStartupTicks = 0;
  }

  private focusSettingsId(id: string): void {
    try {
      this.getUIContext().getFocusController().requestFocus(id);
    } catch (err) {
      // 焦点请求失败不影响功能
    }
  }

  /** 打开设置面板并把焦点移到关闭按钮，避免焦点停留在底层页面 */
  private refreshRuntimeSettings(): void {
    if (this.hostCtx !== undefined) {
      ServiceManager.reloadRuntimeSettings(this.hostCtx);
    }
    this.webdavPort = ServiceManager.getWebdavPort();
    this.listenLocal = ServiceManager.isListenLocal();
    this.passwordPolicy = ServiceManager.getPasswordPolicy();
  }

  private openSettings(): void {
    this.refreshAutoStartup();
    this.refreshRuntimeSettings();
    this.showSettings = true;
    this.settingsFocusIndex = 0;
    setTimeout(() => {
      this.focusSettingsId('settings-close-btn');
    }, 50);
  }

  private settingsFocusIds(): string[] {
    let ids: string[] = [
      'settings-close-btn',
      'settings-theme-system', 'settings-theme-light', 'settings-theme-dark',
      'settings-lang-system', 'settings-lang-zh', 'settings-lang-en',
      'settings-close-hint-toggle', 'settings-autostart-btn', 'settings-change-pwd-btn', 'settings-huks-toggle'
    ];
    if (this.showPwdEditor) {
      ids.push('settings-old-pwd', 'settings-new-pwd', 'settings-confirm-pwd', 'settings-save-pwd', 'settings-cancel-pwd');
    }
    ids.push('settings-diag-copy');
    return ids;
  }

  /** 设置面板内 Tab/Shift+Tab 循环，Esc 关闭，形成简单焦点陷阱 */
  private handleSettingsKey(event: KeyEvent): boolean {
    if (event.keyCode === KeyCode.KEYCODE_ESCAPE) {
      if (this.showLicenseDialog) {
        this.showLicenseDialog = false;
      } else if (this.showAckDialog) {
        this.showAckDialog = false;
      } else {
        this.closeSettings();
      }
      return true;
    }
    if (event.keyCode === KeyCode.KEYCODE_TAB) {
      const ids: string[] = this.settingsFocusIds();
      let shift: boolean = false;
      try {
        shift = event.getModifierKeyState ? event.getModifierKeyState(['Shift']) : false;
      } catch (err) {
        shift = false;
      }
      const step: number = shift ? -1 : 1;
      const next: number = (this.settingsFocusIndex + step + ids.length) % ids.length;
      this.settingsFocusIndex = next;
      this.focusSettingsId(ids[next]);
      return true;
    }
    return false;
  }

  private closeSettings(): void {
    this.stopAutoStartupWatch();
    this.showSettings = false;
    setTimeout(() => {
      this.focusSettingsId('title-settings-btn');
    }, 50);
  }

  /** 6.1.1：读取随包完整开源许可声明（含 AGPL-3.0 全文与全部依赖许可全文） */
  private loadLicenseNotice(): string {
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const bytes = ctx.resourceManager.getRawFileContentSync('OPEN_SOURCE_NOTICE.txt');
      return util.TextDecoder.create('utf-8').decodeToString(bytes);
    } catch (err) {
      return this.tr('settings_license_body');
    }
  }

  /** 打开开源代码许可弹窗 */
  private openLicenseDialog(): void {
    if (this.licenseNoticeText === '') {
      this.licenseNoticeText = this.loadLicenseNotice();
    }
    this.showLicenseDialog = true;
  }

  /** 6.1.0：打开致谢弹窗（含上游仓库地址与外部浏览器跳转） */
  private openAckDialog(): void {
    this.showAckDialog = true;
  }

  /** 6.1.0：通过系统外部浏览器打开 HTTPS 链接 */
  private openExternalUrl(url: string): void {
    if (!url.startsWith('https://') && !url.startsWith('mailto:')) {
      return;
    }
    const ctx = this.hostCtx;
    if (ctx === undefined) {
      return;
    }
    const want: Want = {
      action: 'ohos.want.action.viewData',
      entities: ['entity.system.browsable'],
      uri: url
    };
    ctx.startAbility(want).catch((err: Error) => {
      this.toast(this.tr('settings_ack_open_fail'));
    });
  }

  /** 跳转系统设置「应用启动管理」页面（自启动只能由用户在系统设置中开启） */
  private openAutoStartupSettings(): void {
    const ctx = this.hostCtx;
    if (ctx === undefined) {
      return;
    }
    try {
      ctx.startAbility({
        bundleName: 'com.huawei.hmos.settings',
        abilityName: 'com.huawei.hmos.settings.MainAbility',
        uri: 'pc_app_setup_settings'
      }).then(() => {
        // 跳转后轮询 2 分钟，用户返回即可看到最新状态
        this.startAutoStartupWatch(120);
      }).catch((err: Error) => {
        this.stopAutoStartupWatch();
        this.toast(this.tr('settings_autostart_open_fail'));
      });
    } catch (err) {
      this.toast(this.tr('settings_autostart_open_fail'));
    }
  }

  private autoStartupText(): string {
    if (this.autoStartup === 'on') {
      return this.tr('settings_autostart_status_on');
    }
    if (this.autoStartup === 'off') {
      return this.tr('settings_autostart_status_off');
    }
    if (this.autoStartup === 'unsupported') {
      return this.tr('settings_autostart_status_unsupported');
    }
    return this.tr('settings_autostart_status_unknown');
  }

  private setCloseHint(enabled: boolean): void {
    this.closeHint = enabled;
    const ctx = this.hostCtx;
    if (ctx !== undefined) {
      AppSettings.setCloseHint(ctx, enabled);
    }
  }

  /** 6.0.0：HUKS 加密增强开关（切换需停服务并迁移配置，先弹确认；开关先回弹，成功后才更新） */
  private onHuksToggle(isOn: boolean): void {
    if (this.huksBusy) {
      return;
    }
    const ctx = this.hostCtx;
    if (ctx === undefined) {
      this.huksEnabled = !isOn;
      return;
    }
    const current: StorageMode = AppSettings.getStorageMode(ctx);
    const target: StorageMode = isOn ? 'huks' : 'standard';
    if (current === target) {
      this.huksEnabled = isOn;
      return;
    }
    this.huksEnabled = current === 'huks';
    this.getUIContext().showAlertDialog({
      title: this.tr('dlg_huks_title'),
      message: this.tr('dlg_huks_msg'),
      primaryButton: {
        value: this.tr('btn_cancel'),
        action: () => {
          // 取消：保持原模式
        }
      },
      secondaryButton: {
        value: this.tr('btn_confirm'),
        action: () => {
          this.doSwitchStorageMode(ctx, target);
        }
      }
    });
  }

  private async doSwitchStorageMode(ctx: common.UIAbilityContext, target: StorageMode): Promise<void> {
    if (this.huksBusy) {
      return;
    }
    this.huksBusy = true;
    this.huksMsg = this.tr('huks_switch_busy');
    try {
      // 切换期间暂停守护，且必须确认旧 Node 进程已真正退出，避免其异步写盘与迁移竞争
      ServiceManager.stopGuard();
      const stopped: boolean = await ServiceManager.stopAndWait();
      if (!stopped) {
        this.huksMsg = this.tr('huks_switch_failed') + ' service_not_stopped';
        this.huksEnabled = AppSettings.getStorageMode(ctx) === 'huks';
        return;
      }
      let result: MigrationResult;
      if (target === 'huks') {
        result = await StorageMigrator.toHuks(ctx.filesDir);
      } else {
        result = await StorageMigrator.toStandard(ctx.filesDir);
      }
      if (!result.ok) {
        this.huksMsg = this.tr('huks_switch_failed') + ' ' + result.error;
        this.huksEnabled = AppSettings.getStorageMode(ctx) === 'huks';
        return;
      }
      AppSettings.setStorageMode(ctx, target);
      this.huksEnabled = target === 'huks';
      this.huksMsg = target === 'huks' ? this.tr('huks_switch_on_ok') : this.tr('huks_switch_off_ok');
    } catch (err) {
      const e = err as Error;
      this.huksMsg = this.tr('huks_switch_failed') + ' ' + (e && e.message ? e.message : '');
      this.huksEnabled = AppSettings.getStorageMode(ctx) === 'huks';
    } finally {
      // 6.0.3：无论切换成功/失败/回滚，都必须强制新起 Node 进程，
      // 让 CLOUDDOCK_STORAGE_MODE 与已迁移（或已回滚）的文件状态一致，
      // 避免复用旧进程导致「明文/密文与模式错配、账号凭据读不到」
      ServiceManager.markForceSpawn();
      ServiceManager.startGuard(2000);
      await ServiceManager.startAsync(ctx);
      this.huksBusy = false;
    }
  }

  private toast(msg: string): void {
    if (msg === '') {
      return;
    }
    try {
      this.getUIContext().getPromptAction().showToast({ message: msg, duration: UiConfig.TOAST_SHORT_MS });
    } catch (err) {
      // 忽略
    }
  }

  /** 读取系统当前是否深色 */
  private readSystemDark(): boolean {
    try {
      const ctx = this.hostCtx;
      if (ctx !== undefined) {
        return ctx.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
      }
    } catch (err) {
      // 忽略
    }
    return false;
  }

  /** 当前生效的深浅色（主题=跟随系统时看系统值） */
  private effectiveDark(): boolean {
    if (this.theme === 'dark') {
      return true;
    }
    if (this.theme === 'light') {
      return false;
    }
    return this.sysDark;
  }

  /** 把当前深浅色同步到管理页（注入/移除深色覆盖样式） */
  private syncWebTheme(): void {
    if (!this.webReady || !this.isAdminWebUrl(this.webUrl)) {
      return;
    }
    let js = '';
    if (!USE_LEGACY_WEB_INJECTION) {
      js = '(function(){var s=document.getElementById("xy_dark");if(s&&s.parentNode){s.parentNode.removeChild(s);}' +
        'if(window.__webdavSetTheme){window.__webdavSetTheme("' + (this.effectiveDark() ? 'dark' : 'light') + '");}})()';
    } else if (this.effectiveDark()) {
      js = '(function(){var s=document.getElementById("xy_dark");if(!s){s=document.createElement("style");' +
        's.id="xy_dark";(document.head||document.documentElement).appendChild(s);}' +
        's.textContent=' + JSON.stringify(DARK_WEB_CSS) + ';})()';
    } else {
      js = '(function(){var s=document.getElementById("xy_dark");if(s&&s.parentNode){s.parentNode.removeChild(s);}})()';
    }
    try {
      this.controller.runJavaScript(js).catch((err: Error) => {
        // 页面未就绪时忽略
      });
    } catch (err) {
      // 忽略
    }
  }

  /** 取主窗口实例（EntryAbility 创建时写入 AppStorage） */
  private mainWindow(): window.Window | undefined {
    return AppStorage.get<window.Window>('windowClass');
  }

  /** 计算标题栏右侧为系统三键预留的宽度 */
  private updateTitleReserve(): void {
    try {
      const win = this.mainWindow();
      if (win !== undefined) {
        const rect = win.getTitleButtonRect();
        if (rect.width > 0) {
          this.titleReserve = rect.width + 32;
        }
      }
    } catch (err) {
      // 窗口未就绪：保持默认预留
    }
  }

  /** 按住标题栏拖动窗口（系统标题栏隐藏后由应用接管） */
  private startWindowMove(): void {
    try {
      const win = this.mainWindow();
      if (win !== undefined) {
        win.startMoving().catch((err: Error) => {
          // 非自由窗口模式等场景不支持时忽略
        });
      }
    } catch (err) {
      // 忽略
    }
  }

  private statusTextRes(): string {
    if (this.running) {
      return this.tr('status_running');
    }
    if (this.starting) {
      return this.tr('status_starting');
    }
    return this.tr('status_stopped');
  }

  private statusDotColor(): ResourceColor {
    if (this.running) {
      return $r('app.color.status_dot_success');
    }
    if (this.starting) {
      return $r('app.color.status_dot_warning');
    }
    return $r('app.color.status_dot_error');
  }

  private statusColor(): ResourceColor {
    if (this.running) {
      return $r('app.color.status_success');
    }
    if (this.starting) {
      return $r('app.color.status_warning');
    }
    return $r('app.color.status_error');
  }

  private emptyTitleRes(): string {
    if (this.starting) {
      return this.tr('msg_starting_service');
    }
    if (this.running) {
      return this.tr('msg_loading_admin');
    }
    return this.tr('status_stopped');
  }

  private emptyHintRes(): string {
    if (this.starting || this.running) {
      return this.tr('msg_empty_hint');
    }
    if (ServiceManager.isManuallyStopped()) {
      return this.tr('msg_stopped_hint');
    }
    return this.tr('msg_empty_hint');
  }

  @Builder
  themeButton(params: ThemeButtonParams) {
    Button(params.label)
      .id('settings-theme-' + params.mode)
      .focusable(true)
      .fontSize($r('app.float.font_button'))
      .fontColor(this.theme === params.mode ? $r('app.color.brand_on_primary') : $r('app.color.text_secondary'))
      .backgroundColor(this.theme === params.mode ? $r('app.color.brand_primary') : $r('app.color.transparent'))
      .height($r('app.float.control_min'))
      .layoutWeight(1)
      .accessibilityText(params.label)
      .onFocus(() => {
        this.settingsFocusIndex = params.index;
      })
      .onClick(() => {
        this.applyTheme(params.mode);
      })
  }

  @Builder
  langButton(params: LangButtonParams) {
    Button(params.label)
      .id('settings-lang-' + params.mode)
      .focusable(true)
      .fontSize($r('app.float.font_button'))
      .fontColor(this.language === params.mode ? $r('app.color.brand_on_primary') : $r('app.color.text_secondary'))
      .backgroundColor(this.language === params.mode ? $r('app.color.brand_primary') : $r('app.color.transparent'))
      .height($r('app.float.control_min'))
      .layoutWeight(1)
      .accessibilityText(params.label)
      .onFocus(() => {
        this.settingsFocusIndex = params.index;
      })
      .onClick(() => {
        this.applyLanguage(params.mode);
      })
  }

  @Builder
  settingsPanel() {
    Column() {
      // 面板标题栏
      Row() {
        Text(this.tr('settings_title'))
          .fontSize($r('app.float.font_title'))
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .layoutWeight(1)
        Button(this.tr('btn_close'))
          .id('settings-close-btn')
          .focusable(true)
          .buttonStyle(ButtonStyleMode.TEXTUAL)
          .controlSize(ControlSize.SMALL)
          .fontSize($r('app.float.font_button'))
          .accessibilityText(this.tr('btn_close'))
          .onFocus(() => {
            this.settingsFocusIndex = 0;
          })
          .onClick(() => {
            this.closeSettings();
          })
      }
      .width('100%')
      .height(52)
      .padding({ left: 20, right: 12 })
      .alignItems(VerticalAlign.Center)

      Divider()
        .color($r('app.color.divider'))

      Scroll() {
        Column() {
        // 外观
        Text(this.tr('settings_section_appearance'))
          .fontSize($r('app.float.font_body'))
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .width('100%')
        Row() {
          this.themeButton({ label: this.tr('settings_theme_system'), mode: 'system', index: 1 })
          this.themeButton({ label: this.tr('settings_theme_light'), mode: 'light', index: 2 })
          this.themeButton({ label: this.tr('settings_theme_dark'), mode: 'dark', index: 3 })
        }
        .width('100%')
        .padding(4)
        .margin({ top: 8 })
        .backgroundColor($r('app.color.chip_bg'))
        .borderRadius($r('app.float.radius_control'))

        // 语言
        Text(this.tr('settings_section_language'))
          .fontSize($r('app.float.font_body'))
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .width('100%')
          .margin({ top: 20 })
        Row() {
          this.langButton({ label: this.tr('settings_lang_system'), mode: 'system', index: 4 })
          this.langButton({ label: this.tr('settings_lang_zh'), mode: 'zh', index: 5 })
          this.langButton({ label: this.tr('settings_lang_en'), mode: 'en', index: 6 })
        }
        .width('100%')
        .padding(4)
        .margin({ top: 8 })
        .backgroundColor($r('app.color.chip_bg'))
        .borderRadius($r('app.float.radius_control'))
        Text(this.tr('settings_lang_hint'))
          .fontSize($r('app.float.font_caption'))
          .fontColor($r('app.color.text_tertiary'))
          .width('100%')
          .margin({ top: 6 })

        // 服务
        Text(this.tr('settings_section_service'))
          .fontSize($r('app.float.font_body'))
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .width('100%')
          .margin({ top: 20 })
        Row() {
          Text(this.tr('settings_close_hint'))
            .fontSize($r('app.float.font_body'))
            .fontColor($r('app.color.text_primary'))
            .layoutWeight(1)
            .maxLines(2)
          Toggle({ type: ToggleType.Switch, isOn: this.closeHint })
            .id('settings-close-hint-toggle')
            .focusable(true)
            .selectedColor($r('app.color.brand_primary'))
            .accessibilityText(this.tr('settings_close_hint'))
            .onFocus(() => {
              this.settingsFocusIndex = 7;
            })
            .onChange((isOn: boolean) => {
              this.setCloseHint(isOn);
            })
        }
        .width('100%')
        .margin({ top: 8 })
        .alignItems(VerticalAlign.Center)

        // 开机自启（系统「应用启动管理」）：只能由用户在系统设置中开启，这里展示状态并跳转
        Row() {
          Column() {
            Text(this.tr('settings_autostart_label'))
              .fontSize($r('app.float.font_body'))
              .fontColor($r('app.color.text_primary'))
              .width('100%')
            Text(this.autoStartupText())
              .fontSize($r('app.float.font_caption'))
              .fontColor(this.autoStartup === 'on' ? $r('app.color.status_success') : $r('app.color.text_tertiary'))
              .width('100%')
              .margin({ top: 2 })
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)

          Button(this.tr('settings_autostart_open'))
            .id('settings-autostart-btn')
            .focusable(true)
            .buttonStyle(ButtonStyleMode.NORMAL)
            .controlSize(ControlSize.SMALL)
            .fontSize($r('app.float.font_caption'))
            .margin({ left: 12 })
            .enabled(this.autoStartup !== 'unsupported')
            .accessibilityText(this.tr('settings_autostart_open'))
            .onFocus(() => {
              this.settingsFocusIndex = 8;
            })
            .onClick(() => {
              this.openAutoStartupSettings();
            })
        }
        .width('100%')
        .margin({ top: 12 })
        .alignItems(VerticalAlign.Center)

        // 管理密码
        Text(this.tr('settings_section_password'))
          .fontSize($r('app.float.font_body'))
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .width('100%')
          .margin({ top: 20 })
        Button(this.tr('settings_change_pwd'))
          .id('settings-change-pwd-btn')
          .focusable(true)
          .buttonStyle(ButtonStyleMode.NORMAL)
          .controlSize(ControlSize.NORMAL)
          .fontSize($r('app.float.font_button'))
          .width('100%')
          .margin({ top: 8 })
          .accessibilityText(this.tr('settings_change_pwd'))
          .onFocus(() => {
            this.settingsFocusIndex = 9;
          })
          .onClick(() => {
            this.showPwdEditor = !this.showPwdEditor;
            this.oldPwd = '';
            this.newPwd = '';
            this.confirmPwd = '';
            this.pwdMsg = '';
          })
        Text(this.tr(this.passwordPolicy === 'strong' ? 'settings_pwd_policy_strong' : 'settings_pwd_policy_compat'))
          .fontSize($r('app.float.font_caption'))
          .fontColor($r('app.color.text_tertiary'))
          .width('100%')
          .margin({ top: 6 })
        if (this.showPwdEditor) {
          Column() {
            TextInput({ placeholder: this.tr('pwd_current_placeholder'), text: this.oldPwd })
              .id('settings-old-pwd')
              .focusable(true)
              .type(InputType.Password)
              .fontSize($r('app.float.font_body'))
              .fontColor($r('app.color.text_primary'))
              .placeholderColor($r('app.color.text_tertiary'))
              .caretColor($r('app.color.brand_primary'))
              .backgroundColor($r('app.color.input_bg'))
              .borderRadius($r('app.float.radius_control'))
              .height($r('app.float.control_min'))
              .width('100%')
              .onFocus(() => {
                this.settingsFocusIndex = 10;
              })
              .onChange((value: string) => {
                this.oldPwd = value;
              })
            TextInput({ placeholder: this.tr('pwd_new_placeholder'), text: this.newPwd })
              .id('settings-new-pwd')
              .focusable(true)
              .type(InputType.Password)
              .fontSize($r('app.float.font_body'))
              .fontColor($r('app.color.text_primary'))
              .placeholderColor($r('app.color.text_tertiary'))
              .caretColor($r('app.color.brand_primary'))
              .backgroundColor($r('app.color.input_bg'))
              .borderRadius($r('app.float.radius_control'))
              .height($r('app.float.control_min'))
              .width('100%')
              .margin({ top: 8 })
              .onFocus(() => {
                this.settingsFocusIndex = 11;
              })
              .onChange((value: string) => {
                this.newPwd = value;
              })
            TextInput({ placeholder: this.tr('pwd_confirm_placeholder'), text: this.confirmPwd })
              .id('settings-confirm-pwd')
              .focusable(true)
              .type(InputType.Password)
              .fontSize($r('app.float.font_body'))
              .fontColor($r('app.color.text_primary'))
              .placeholderColor($r('app.color.text_tertiary'))
              .caretColor($r('app.color.brand_primary'))
              .backgroundColor($r('app.color.input_bg'))
              .borderRadius($r('app.float.radius_control'))
              .height($r('app.float.control_min'))
              .width('100%')
              .margin({ top: 8 })
              .onFocus(() => {
                this.settingsFocusIndex = 12;
              })
              .onChange((value: string) => {
                this.confirmPwd = value;
              })
            Row() {
              Button(this.tr('pwd_save'))
                .id('settings-save-pwd')
                .focusable(true)
                .buttonStyle(ButtonStyleMode.EMPHASIZED)
                .controlSize(ControlSize.NORMAL)
                .fontSize($r('app.float.font_button'))
                .layoutWeight(1)
                .enabled(!this.pwdSaving)
                .accessibilityText(this.tr('pwd_save'))
                .onFocus(() => {
                  this.settingsFocusIndex = 13;
                })
                .onClick(() => {
                  this.doSavePwd();
                })
              Button(this.tr('btn_cancel'))
                .id('settings-cancel-pwd')
                .focusable(true)
                .buttonStyle(ButtonStyleMode.NORMAL)
                .controlSize(ControlSize.NORMAL)
                .fontSize($r('app.float.font_button'))
                .margin({ left: 8 })
                .accessibilityText(this.tr('btn_cancel'))
                .onFocus(() => {
                  this.settingsFocusIndex = 14;
                })
                .onClick(() => {
                  this.showPwdEditor = false;
                  this.oldPwd = '';
                  this.newPwd = '';
                  this.confirmPwd = '';
                  this.pwdMsg = '';
                })
            }
            .width('100%')
            .margin({ top: 8 })
          }
          .width('100%')
          .margin({ top: 8 })
        }
        if (this.pwdMsg !== '') {
          Text(this.pwdMsg)
            .fontSize($r('app.float.font_caption'))
            .fontColor(this.pwdMsgError ? $r('app.color.status_error') : $r('app.color.brand_text'))
            .width('100%')
            .padding({ left: 8, right: 8, top: 6, bottom: 6 })
            .margin({ top: 8 })
            .backgroundColor(this.pwdMsgError ? $r('app.color.status_error_bg') : $r('app.color.status_info_bg'))
            .borderRadius($r('app.float.radius_control'))
            .maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }

        // 6.0.0：高级安全（HUKS 加密增强，默认关）
        Text(this.tr('settings_section_security'))
          .fontSize($r('app.float.font_body'))
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .width('100%')
          .margin({ top: 20 })
        Row() {
          Column() {
            Text(this.tr('settings_huks_label'))
              .fontSize($r('app.float.font_body'))
              .fontColor($r('app.color.text_primary'))
              .width('100%')
            Text(this.huksEnabled ? this.tr('settings_huks_state_on') : this.tr('settings_huks_state_off'))
              .fontSize($r('app.float.font_caption'))
              .fontColor(this.huksEnabled ? $r('app.color.status_success') : $r('app.color.text_tertiary'))
              .width('100%')
              .margin({ top: 2 })
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)
          Toggle({ type: ToggleType.Switch, isOn: this.huksEnabled })
            .id('settings-huks-toggle')
            .focusable(true)
            .enabled(!this.huksBusy && this.huksSupported)
            .selectedColor($r('app.color.brand_primary'))
            .accessibilityText(this.tr('settings_huks_label'))
            .onFocus(() => {
              this.settingsFocusIndex = 11;
            })
            .onChange((isOn: boolean) => {
              this.onHuksToggle(isOn);
            })
        }
        .width('100%')
        .margin({ top: 8 })
        .alignItems(VerticalAlign.Center)
        Text(this.tr('settings_huks_hint'))
          .fontSize($r('app.float.font_caption'))
          .fontColor($r('app.color.text_tertiary'))
          .width('100%')
          .margin({ top: 6 })
        if (this.huksMsg !== '') {
          Text(this.huksMsg)
            .fontSize($r('app.float.font_caption'))
            .fontColor($r('app.color.text_secondary'))
            .width('100%')
            .margin({ top: 4 })
        }

        // 关于
        Text(this.tr('settings_section_about'))
          .fontSize($r('app.float.font_body'))
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .width('100%')
          .margin({ top: 20 })
        Row() {
          Text(this.tr('settings_version'))
            .fontSize($r('app.float.font_body'))
            .fontColor($r('app.color.text_secondary'))
          Blank()
          Text('v' + this.versionText)
            .fontSize($r('app.float.font_body'))
            .fontColor($r('app.color.text_primary'))
        }
        .width('100%')
        .height(36)
        Row() {
          Text(this.tr('settings_ports'))
            .fontSize($r('app.float.font_body'))
            .fontColor($r('app.color.text_secondary'))
          Blank()
          Text(this.tr('tray_webdav_label') + ' ' + this.webdavPort.toString() + ' · ' + this.tr('tray_admin_label') + ' 3000')
            .fontSize($r('app.float.font_body'))
            .fontColor($r('app.color.text_primary'))
        }
        .width('100%')
        .height(36)
        Row() {
          Text(this.tr('settings_license'))
            .fontSize($r('app.float.font_body'))
            .fontColor($r('app.color.text_secondary'))
          Blank()
          Text(this.tr('settings_license_value'))
            .fontSize($r('app.float.font_body'))
            .fontColor($r('app.color.text_primary'))
          Text('›')
            .fontSize($r('app.float.font_subtitle'))
            .fontColor($r('app.color.text_tertiary'))
            .margin({ left: 6 })
        }
        .width('100%')
        .height(40)
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.openLicenseDialog();
        })
        Row() {
          Text(this.tr('settings_ack'))
            .fontSize($r('app.float.font_body'))
            .fontColor($r('app.color.text_secondary'))
          Image($r('app.media.ic_github'))
            .width(16)
            .height(16)
            .fillColor($r('app.color.text_secondary'))
            .margin({ left: 8, right: 6 })
          Blank()
          Text(this.tr('settings_ack_value'))
            .fontSize($r('app.float.font_caption'))
            .fontColor($r('app.color.text_primary'))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
            .textAlign(TextAlign.End)
          Text('›')
            .fontSize($r('app.float.font_subtitle'))
            .fontColor($r('app.color.text_tertiary'))
            .margin({ left: 6 })
        }
        .width('100%')
        .height(40)
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.openAckDialog();
        })
        Row() {
          Text(this.tr('settings_project'))
            .fontSize($r('app.float.font_body'))
            .fontColor($r('app.color.text_secondary'))
        }
        .width('100%')
        .height(30)
        .alignItems(VerticalAlign.Center)
        Row() {
          Image($r('app.media.ic_github'))
            .width(16)
            .height(16)
            .fillColor($r('app.color.text_secondary'))
            .margin({ right: 8 })
          Text(this.tr('settings_repo_github'))
            .fontSize($r('app.float.font_body'))
            .fontColor($r('app.color.text_secondary'))
          Blank()
          Text(this.githubRepoUrl)
            .fontSize($r('app.float.font_caption'))
            .fontColor($r('app.color.brand_text'))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
            .textAlign(TextAlign.End)
          Text('›')
            .fontSize($r('app.float.font_subtitle'))
            .fontColor($r('app.color.text_tertiary'))
            .margin({ left: 6 })
        }
        .width('100%')
        .height(40)
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.openExternalUrl(this.githubRepoUrl);
        })
        Row() {
          Image($r('app.media.ic_gitee'))
            .width(16)
            .height(16)
            .fillColor($r('app.color.text_secondary'))
            .margin({ right: 8 })
          Text(this.tr('settings_repo_gitee'))
            .fontSize($r('app.float.font_body'))
            .fontColor($r('app.color.text_secondary'))
          Blank()
          Text(this.giteeRepoUrl)
            .fontSize($r('app.float.font_caption'))
            .fontColor($r('app.color.brand_text'))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
            .textAlign(TextAlign.End)
          Text('›')
            .fontSize($r('app.float.font_subtitle'))
            .fontColor($r('app.color.text_tertiary'))
            .margin({ left: 6 })
        }
        .width('100%')
        .height(40)
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.openExternalUrl(this.giteeRepoUrl);
        })
        Row() {
          Image($r('app.media.ic_gitcode'))
            .width(16)
            .height(16)
            .fillColor($r('app.color.text_secondary'))
            .margin({ right: 8 })
          Text(this.tr('settings_repo_gitcode'))
            .fontSize($r('app.float.font_body'))
            .fontColor($r('app.color.text_secondary'))
          Blank()
          Text(this.gitcodeRepoUrl)
            .fontSize($r('app.float.font_caption'))
            .fontColor($r('app.color.brand_text'))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
            .textAlign(TextAlign.End)
          Text('›')
            .fontSize($r('app.float.font_subtitle'))
            .fontColor($r('app.color.text_tertiary'))
            .margin({ left: 6 })
        }
        .width('100%')
        .height(40)
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.openExternalUrl(this.gitcodeRepoUrl);
        })
        Row() {
          Image($r('app.media.ic_email'))
            .width(16)
            .height(16)
            .fillColor($r('app.color.text_secondary'))
            .margin({ right: 8 })
          Text(this.tr('settings_contact'))
            .fontSize($r('app.float.font_body'))
            .fontColor($r('app.color.text_secondary'))
          Blank()
          Text(this.contactEmail)
            .fontSize($r('app.float.font_caption'))
            .fontColor($r('app.color.brand_text'))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
            .textAlign(TextAlign.End)
          Text('›')
            .fontSize($r('app.float.font_subtitle'))
            .fontColor($r('app.color.text_tertiary'))
            .margin({ left: 6 })
        }
        .width('100%')
        .height(40)
        .alignItems(VerticalAlign.Center)
        .onClick(() => {
          this.openExternalUrl('mailto:' + this.contactEmail);
        })
        Text(this.tr('settings_source_hint'))
          .fontSize($r('app.float.font_caption'))
          .fontColor($r('app.color.text_tertiary'))
          .width('100%')
          .margin({ top: 2, bottom: 4 })
        Row() {
          Text(this.tr('settings_diagnostics'))
            .fontSize($r('app.float.font_body'))
            .fontColor($r('app.color.text_secondary'))
          Blank()
          Button(this.tr('settings_diagnostics_copy'))
            .id('settings-diag-copy')
            .focusable(true)
            .buttonStyle(ButtonStyleMode.TEXTUAL)
            .controlSize(ControlSize.SMALL)
            .fontSize($r('app.float.font_caption'))
            .accessibilityText(this.tr('settings_diagnostics_copy'))
            .onFocus(() => {
              this.settingsFocusIndex = this.showPwdEditor ? 15 : 10;
            })
            .onClick(() => {
              this.copyText(ServiceManager.buildDiagnostics(), 'msg_copied_diag');
              this.toast(this.rs('msg_copied_diag'));
            })
        }
        .width('100%')
        .height(36)
        .alignItems(VerticalAlign.Center)
        Text(this.tr('settings_autostart_hint'))
          .fontSize($r('app.float.font_caption'))
          .fontColor($r('app.color.text_tertiary'))
          .width('100%')
          .margin({ top: 8, bottom: 16 })
      }
        .width('100%')
        .padding({ left: 20, right: 20, top: 12, bottom: 20 })
      }
      .width('100%')
      .constraintSize({ maxHeight: 620 })
      .scrollBar(BarState.Off)
    }
    .width(560)
    .backgroundColor($r('app.color.dialog_bg'))
    .borderRadius($r('app.float.radius_card'))
    .clip(true)
    .focusScopeId('settings-panel', true)
    .accessibilityGroup(true)
    .accessibilityDescription(this.tr('settings_title'))
    .onKeyEvent((event: KeyEvent) => {
      this.handleSettingsKey(event);
    })
    .onClick(() => {
      // 消费点击，避免冒泡到遮罩关闭
    })
  }

  @Builder
  licenseDialogCard() {
    Column() {
      Text(this.tr('settings_license_title'))
        .fontSize($r('app.float.font_title'))
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .width('100%')
      Scroll() {
        Text(this.licenseNoticeText)
          .fontSize(13)
          .fontColor($r('app.color.text_secondary'))
          .width('100%')
          .lineHeight(20)
          .margin({ top: 12 })
      }
      .width('100%')
      .layoutWeight(1)
      .margin({ top: 8, bottom: 12 })
      .scrollBar(BarState.Auto)
      Row() {
        Button(this.tr('settings_license_copy'))
          .buttonStyle(ButtonStyleMode.TEXTUAL)
          .controlSize(ControlSize.SMALL)
          .margin({ right: 8 })
          .onClick(() => {
            this.copyText(this.licenseNoticeText, 'msg_copied_diag');
            this.toast(this.rs('msg_copied_diag'));
          })
        Blank()
        Button(this.tr('btn_close'))
          .buttonStyle(ButtonStyleMode.TEXTUAL)
          .controlSize(ControlSize.SMALL)
          .onClick(() => {
            this.showLicenseDialog = false;
          })
      }
      .width('100%')
    }
    .width(640)
    .height(540)
    .padding({ left: 20, right: 20, top: 16, bottom: 16 })
    .backgroundColor($r('app.color.dialog_bg'))
    .borderRadius($r('app.float.radius_card'))
    .onClick(() => {
      // 消费点击，避免冒泡到遮罩关闭
    })
  }

  @Builder
  ackDialogCard() {
    Column() {
      Text(this.tr('settings_ack_title'))
        .fontSize($r('app.float.font_title'))
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .width('100%')
      Text(this.tr('settings_ack_body'))
        .fontSize($r('app.float.font_caption'))
        .fontColor($r('app.color.text_secondary'))
        .width('100%')
        .lineHeight(22)
        .margin({ top: 12 })
      Row() {
        Image($r('app.media.ic_github'))
          .width(18)
          .height(18)
          .fillColor($r('app.color.text_primary'))
          .margin({ right: 8 })
        Column() {
          Text(this.tr('settings_ack_repo'))
            .fontSize($r('app.float.font_caption'))
            .fontColor($r('app.color.text_tertiary'))
          Text(this.upstreamRepoUrl)
            .fontSize($r('app.float.font_body'))
            .fontColor($r('app.color.brand_text'))
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
      }
      .width('100%')
      .padding({ top: 12, bottom: 12 })
      .margin({ top: 8 })
      .alignItems(VerticalAlign.Center)
      .backgroundColor($r('app.color.card_bg'))
      .borderRadius($r('app.float.radius_control'))
      Row() {
        Blank()
        Button(this.tr('settings_ack_copy'))
          .buttonStyle(ButtonStyleMode.TEXTUAL)
          .controlSize(ControlSize.SMALL)
          .margin({ right: 8 })
          .onClick(() => {
            this.copyText(this.upstreamRepoUrl, 'msg_copied_oauth_code');
            this.toast(this.rs('msg_copied_oauth_code'));
          })
        Button(this.tr('settings_ack_open'))
          .buttonStyle(ButtonStyleMode.EMPHASIZED)
          .controlSize(ControlSize.SMALL)
          .onClick(() => {
            this.openExternalUrl(this.upstreamRepoUrl);
          })
        Button(this.tr('btn_close'))
          .buttonStyle(ButtonStyleMode.TEXTUAL)
          .controlSize(ControlSize.SMALL)
          .margin({ left: 8 })
          .onClick(() => {
            this.showAckDialog = false;
          })
      }
      .width('100%')
      .margin({ top: 8 })
    }
    .width(520)
    .padding({ left: 20, right: 20, top: 16, bottom: 16 })
    .backgroundColor($r('app.color.dialog_bg'))
    .borderRadius($r('app.float.radius_card'))
    .onClick(() => {
      // 消费点击，避免冒泡到遮罩关闭
    })
  }

  @Builder
  firstRunCard() {
    Column() {
      Text(this.tr('first_run_title'))
        .fontSize($r('app.float.font_title'))
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .width('100%')

      Row() {
        Text(this.rs('first_run_default_pwd') + ServiceManager.getDefaultAdminPassword())
          .fontSize($r('app.float.font_body'))
          .fontColor($r('app.color.brand_text'))
          .layoutWeight(1)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Button(this.tr('first_run_copy_default'))
          .buttonStyle(ButtonStyleMode.NORMAL)
          .controlSize(ControlSize.SMALL)
          .fontSize($r('app.float.font_caption'))
          .height(32)
          .margin({ left: 12 })
          .accessibilityText(this.tr('first_run_copy_default'))
          .onClick(() => {
            this.copyDefaultPwd();
          })
      }
      .width('100%')
      .margin({ top: 12 })
      .alignItems(VerticalAlign.Center)

      Text(this.tr('first_run_desc'))
        .fontSize($r('app.float.font_caption'))
        .fontColor($r('app.color.text_secondary'))
        .width('100%')
        .margin({ top: 12 })

      Text(this.tr('first_run_forgot_hint'))
        .fontSize($r('app.float.font_caption'))
        .fontColor($r('app.color.text_tertiary'))
        .width('100%')
        .margin({ top: 8 })

      Text(this.tr('first_run_tray_hint'))
        .fontSize($r('app.float.font_caption'))
        .fontColor($r('app.color.text_tertiary'))
        .width('100%')
        .margin({ top: 8 })

      if (!this.firstRunEdit) {
        Button(this.tr('first_run_keep'))
          .buttonStyle(ButtonStyleMode.EMPHASIZED)
          .controlSize(ControlSize.NORMAL)
          .fontSize($r('app.float.font_button'))
          .width('100%')
          .margin({ top: 16 })
          .enabled(!this.firstRunBusy)
          .onClick(() => {
            this.doFirstRunKeepDefault();
          })
        Button(this.tr('first_run_change'))
          .buttonStyle(ButtonStyleMode.NORMAL)
          .controlSize(ControlSize.NORMAL)
          .fontSize($r('app.float.font_button'))
          .width('100%')
          .margin({ top: 8 })
          .enabled(!this.firstRunBusy)
          .onClick(() => {
            this.firstRunEdit = true;
            this.firstRunMsg = '';
          })
      } else {
        TextInput({ placeholder: this.tr('pwd_new_placeholder'), text: this.firstRunPwd })
          .type(InputType.Password)
          .fontSize($r('app.float.font_body'))
          .fontColor($r('app.color.text_primary'))
          .placeholderColor($r('app.color.text_tertiary'))
          .caretColor($r('app.color.brand_primary'))
          .backgroundColor($r('app.color.input_bg'))
          .borderRadius($r('app.float.radius_control'))
          .height($r('app.float.control_min'))
          .width('100%')
          .margin({ top: 16 })
          .onChange((value: string) => {
            this.firstRunPwd = value;
          })
        TextInput({ placeholder: this.tr('pwd_confirm_placeholder'), text: this.firstRunConfirm })
          .type(InputType.Password)
          .fontSize($r('app.float.font_body'))
          .fontColor($r('app.color.text_primary'))
          .placeholderColor($r('app.color.text_tertiary'))
          .caretColor($r('app.color.brand_primary'))
          .backgroundColor($r('app.color.input_bg'))
          .borderRadius($r('app.float.radius_control'))
          .height($r('app.float.control_min'))
          .width('100%')
          .margin({ top: 8 })
          .onChange((value: string) => {
            this.firstRunConfirm = value;
          })
        Row() {
          Button(this.tr('first_run_save_enter'))
            .buttonStyle(ButtonStyleMode.EMPHASIZED)
            .controlSize(ControlSize.NORMAL)
            .fontSize($r('app.float.font_button'))
            .layoutWeight(1)
            .enabled(!this.firstRunBusy)
            .onClick(() => {
              this.doFirstRunChangePwd();
            })
          Button(this.tr('first_run_back'))
            .buttonStyle(ButtonStyleMode.NORMAL)
            .controlSize(ControlSize.NORMAL)
            .fontSize($r('app.float.font_button'))
            .margin({ left: 8 })
            .onClick(() => {
              this.firstRunEdit = false;
              this.firstRunMsg = '';
            })
        }
        .width('100%')
        .margin({ top: 12 })
      }

      if (this.firstRunMsg !== '') {
        Text(this.firstRunMsg)
          .fontSize($r('app.float.font_caption'))
          .fontColor(this.firstRunMsgError ? $r('app.color.status_error') : $r('app.color.brand_text'))
          .width('100%')
          .margin({ top: 8 })
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
    }
    .width(480)
    .padding(24)
    .backgroundColor($r('app.color.dialog_bg'))
    .borderRadius($r('app.float.radius_card'))
  }

  build() {
    Stack() {
      Column() {
        // 自定义标题栏：右侧预留系统三键区域；左侧为拖拽区
        IndexTitleBar({
          appTitle: this.tr('app_title'),
          statusText: this.statusTextRes(),
          stageText: this.stageText,
          starting: this.starting,
          running: this.running,
          statusDotColor: this.statusDotColor(),
          statusColor: this.statusColor(),
          titleReserve: this.titleReserve,
          btnStop: this.tr('btn_stop'),
          btnStart: this.tr('btn_start'),
          btnStarting: this.tr('btn_starting'),
          btnRefresh: this.tr('btn_refresh'),
          btnSettings: this.tr('btn_settings'),
          onStop: (): void => { this.confirmStop(); },
          onStart: (): void => { this.doStart(); },
          onRefresh: (): void => { this.onRefreshClick(); },
          onSettings: (): void => { this.openSettings(); },
          onMove: (): void => { this.startWindowMove(); }
        })

        // 连接信息栏：WebDAV / 管理页 / 局域网
        IndexConnectionCard({
          webdavLabel: this.tr('info_webdav_label'),
          adminLabel: this.tr('info_admin_label'),
          lanLabel: this.tr('info_lan_label'),
          copyLabel: this.tr('btn_copy'),
          lanUnavailable: this.rs('info_lan_unavailable'),
          lanLocalOnly: this.rs('info_lan_local_only'),
          lanIp: this.lanIp,
          webdavPort: this.webdavPort,
          listenLocal: this.listenLocal,
          lanTip: this.rs('info_lan_tip'),
          a11yWebdav: this.tr('a11y_copy_webdav'),
          a11yAdmin: this.tr('a11y_copy_admin'),
          a11yLanInfo: this.tr('a11y_lan_info'),
          a11yCopyLan: this.tr('a11y_copy_lan'),
          onCopy: (text: string, tipKey: string): void => { this.copyText(text, tipKey); }
        })

        if (this.tokenNoticeText !== '') {
          Row() {
            Text(this.tokenNoticeText)
              .fontSize($r('app.float.font_caption'))
              .fontColor(this.tokenNoticeLevel === 'error' ? $r('app.color.status_error') : $r('app.color.status_warning'))
              .layoutWeight(1)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            Button(this.tr('btn_view_accounts'))
              .buttonStyle(ButtonStyleMode.TEXTUAL)
              .controlSize(ControlSize.SMALL)
              .fontSize($r('app.float.font_caption'))
              .margin({ left: 8 })
              .onClick(() => { this.scrollToAccounts(); })
            Button(this.tr('btn_close'))
              .buttonStyle(ButtonStyleMode.TEXTUAL)
              .controlSize(ControlSize.SMALL)
              .fontSize($r('app.float.font_caption'))
              .margin({ left: 2 })
              .onClick(() => {
                this.tokenNoticeDismissed = this.tokenNoticeText;
                this.tokenNoticeText = '';
                this.tokenNoticeLevel = '';
              })
          }
          .width('100%')
          .padding({ left: 12, right: 8, top: 6, bottom: 6 })
          .backgroundColor(this.tokenNoticeLevel === 'error' ? $r('app.color.status_error_bg') : $r('app.color.status_warning_bg'))
          .borderRadius($r('app.float.radius_control'))
          .margin({ bottom: 8 })
          .alignItems(VerticalAlign.Center)
        }

        Column() {
          if (this.infoMsg !== '') {
            Text(this.infoMsg)
              .fontSize($r('app.float.font_caption'))
              .fontColor($r('app.color.brand_text'))
              .width('100%')
              .padding({ left: 12, right: 12, top: 6, bottom: 6 })
              .backgroundColor($r('app.color.status_info_bg'))
              .borderRadius($r('app.float.radius_control'))
              .margin({ bottom: 8 })
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }

          if (this.errorMsg !== '') {
            Text(this.errorMsg)
              .fontSize($r('app.float.font_caption'))
              .fontColor($r('app.color.status_error'))
              .width('100%')
              .padding({ left: 12, right: 12, top: 6, bottom: 6 })
              .backgroundColor($r('app.color.status_error_bg'))
              .borderRadius($r('app.float.radius_control'))
              .margin({ bottom: 8 })
              .maxLines(4)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }

          if (this.webError !== '') {
            Row() {
              Text(this.webError)
                .fontSize($r('app.float.font_caption'))
                .fontColor($r('app.color.status_warning'))
                .layoutWeight(1)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
              Button(this.tr('btn_retry'))
                .buttonStyle(ButtonStyleMode.TEXTUAL)
                .controlSize(ControlSize.SMALL)
                .fontSize($r('app.float.font_caption'))
                .margin({ left: 8 })
                .onClick(() => {
                  this.webError = '';
                  this.webAutoRetried = false;
                  this.refreshWeb();
                })
            }
            .width('100%')
            .padding({ left: 12, right: 8, top: 6, bottom: 6 })
            .backgroundColor($r('app.color.status_warning_bg'))
            .borderRadius($r('app.float.radius_control'))
            .margin({ bottom: 8 })
            .alignItems(VerticalAlign.Center)
          }

          if (this.webReady) {
            Column() {
              // 内置管理页导航栏：支持返回/前进/刷新/回到管理首页（跳转华为账号授权页后可返回填写授权码）
              Row() {
                Button(this.tr('web_back'))
                  .buttonStyle(ButtonStyleMode.TEXTUAL)
                  .controlSize(ControlSize.SMALL)
                  .fontSize($r('app.float.font_caption'))
                  .enabled(this.canGoBack)
                  .accessibilityText(this.tr('web_back'))
                  .onClick(() => {
                    this.webBack();
                  })
                Button(this.tr('web_forward'))
                  .buttonStyle(ButtonStyleMode.TEXTUAL)
                  .controlSize(ControlSize.SMALL)
                  .fontSize($r('app.float.font_caption'))
                  .margin({ left: 4 })
                  .enabled(this.canGoForward)
                  .accessibilityText(this.tr('web_forward'))
                  .onClick(() => {
                    this.webForward();
                  })
                Blank()
                Button(this.tr('web_reload'))
                  .buttonStyle(ButtonStyleMode.TEXTUAL)
                  .controlSize(ControlSize.SMALL)
                  .fontSize($r('app.float.font_caption'))
                  .accessibilityText(this.tr('web_reload'))
                  .onClick(() => {
                    this.webReload();
                  })
                Button(this.tr('web_home'))
                  .buttonStyle(ButtonStyleMode.TEXTUAL)
                  .controlSize(ControlSize.SMALL)
                  .fontSize($r('app.float.font_caption'))
                  .margin({ left: 4 })
                  .accessibilityText(this.tr('web_home'))
                  .onClick(() => {
                    this.webHome();
                  })
              }
              .width('100%')
              .height(44)
              .padding({ left: 8, right: 8 })
              .alignItems(VerticalAlign.Center)
              .backgroundColor($r('app.color.card_bg'))

              Divider()
                .color($r('app.color.divider'))

              Web({ src: 'http://127.0.0.1:3000', controller: this.controller })
                .javaScriptAccess(true)
                .domStorageAccess(true)
                .mixedMode(MixedMode.All)
                .darkMode(WebDarkMode.Off)
                .forceDarkAccess(false)
                .javaScriptProxy({
                  object: this.webdavHost,
                  name: 'webdavHost',
                  methodList: ['saveConfigFile', 'pickConfigFile', 'setLanguage', 'setTokenNotice', 'saveDiagnosticsFile', 'saveDownloadedFile', 'openDownloadedFile', 'openExternalUrl', 'clearOAuthCookies'],
                  controller: this.controller
                })
                .onLoadIntercept((event) => {
                  try {
                    const target = event.data.getRequestUrl();
                    if (target && (target.startsWith('https://github.com/') ||
                      target.startsWith('https://gitee.com/') || target.startsWith('https://gitcode.com/') ||
                      target.startsWith('mailto:'))) {
                      this.openExternalUrl(target);
                      return true;
                    }
                  } catch (err) {
                    // 拦截异常不阻断正常浏览
                  }
                  return false;
                })
                .onPageBegin((event) => {
                  if (event && event.url) {
                    this.webUrl = event.url;
                  }
                })
                .onPageEnd((event) => {
                  this.webError = '';
                  this.webAutoRetried = false;
                  if (event && event.url) {
                    this.webUrl = event.url;
                  } else {
                    try {
                      this.webUrl = this.controller.getUrl();
                    } catch (err) {
                      // 忽略
                    }
                  }
                  this.updateWebNav();
                  // 仅对内置管理页注入深色样式/翻译脚本；华为账号登录等外部页面保持原生样式
                  if (this.isAdminWebUrl(this.webUrl)) {
                    this.syncWebTheme();
                    this.syncWebLanguage();
                  }
                })
                .onErrorReceive((event) => {
                  try {
                    if (event && event.request && event.request.isMainFrame()) {
                      this.onWebError(this.rs('msg_web_load_failed') + event.error.getErrorInfo() +
                        '（' + event.error.getErrorCode() + '）');
                    }
                  } catch (err) {
                    this.onWebError(this.rs('msg_web_load_failed_generic'));
                  }
                })
                .width('100%')
                .layoutWeight(1)
            }
            .width('100%')
            .layoutWeight(1)
            .backgroundColor($r('app.color.card_bg'))
            .borderRadius($r('app.float.radius_card'))
            .border({ width: 1, color: $r('app.color.card_border') })
            .clip(true)
          } else {
            Column() {
              Image($r('app.media.startIcon'))
                .width(56)
                .height(56)
                .borderRadius(12)
                .opacity(this.running || this.starting ? 1 : 0.5)
                .accessibilityLevel('no')
              Text(this.emptyTitleRes())
                .fontSize($r('app.float.font_subtitle'))
                .fontWeight(FontWeight.Medium)
                .fontColor($r('app.color.text_primary'))
                .margin({ top: 16 })
                .textAlign(TextAlign.Center)
              Text(this.emptyHintRes())
                .fontSize($r('app.float.font_body'))
                .fontColor($r('app.color.text_secondary'))
                .margin({ top: 8 })
                .textAlign(TextAlign.Center)
                .maxLines(3)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
              if (!this.starting && !this.running) {
                Button(this.tr('btn_start_service'))
                  .buttonStyle(ButtonStyleMode.EMPHASIZED)
                  .controlSize(ControlSize.NORMAL)
                  .fontSize($r('app.float.font_button'))
                  .margin({ top: 16 })
                  .onClick(() => {
                    this.doStart();
                  })
              }
            }
            .width('100%')
            .layoutWeight(1)
            .justifyContent(FlexAlign.Center)
            .padding(24)
            .backgroundColor($r('app.color.card_bg'))
            .borderRadius($r('app.float.radius_card'))
            .border({ width: 1, color: $r('app.color.card_border') })
          }
        }
        .width('100%')
        .layoutWeight(1)
        .padding({ left: 16, right: 16, bottom: 16 })
      }
      .width('100%')
      .height('100%')
      .backgroundColor($r('app.color.page_bg'))

      // 异常掉线重连遮罩：保留已加载页面，恢复后刷新
      if (this.reconnecting) {
        Column() {
          LoadingProgress()
            .width(40)
            .height(40)
            .color($r('app.color.brand_primary'))
          Text(this.tr('msg_reconnecting'))
            .fontSize($r('app.float.font_body'))
            .fontColor($r('app.color.text_secondary'))
            .margin({ top: 12 })
        }
        .width('100%')
        .height('100%')
        .backgroundColor($r('app.color.reconnect_mask'))
        .justifyContent(FlexAlign.Center)
      }

      // 设置面板（自定义模态层，官方组件：Button/TextInput/Toggle/Scroll/Divider）
      if (this.showSettings) {
        Column() {
          this.settingsPanel()
        }
        .width('100%')
        .height('100%')
        .backgroundColor($r('app.color.overlay_bg'))
        .justifyContent(FlexAlign.Center)
        .onClick(() => {
          this.closeSettings();
        })
      }

      // 6.1.0：开源代码许可弹窗
      if (this.showLicenseDialog) {
        Column() {
          this.licenseDialogCard()
        }
        .width('100%')
        .height('100%')
        .backgroundColor($r('app.color.overlay_bg'))
        .justifyContent(FlexAlign.Center)
        .onClick(() => {
          this.showLicenseDialog = false;
        })
      }

      // 6.1.0：致谢弹窗（GitHub 图标 + 上游仓库地址 + 外部浏览器跳转）
      if (this.showAckDialog) {
        Column() {
          this.ackDialogCard()
        }
        .width('100%')
        .height('100%')
        .backgroundColor($r('app.color.overlay_bg'))
        .justifyContent(FlexAlign.Center)
        .onClick(() => {
          this.showAckDialog = false;
        })
      }

      // 首次使用引导（自定义模态层，覆盖窗口，必须做出选择）
      if (this.showFirstRun) {
        Column() {
          this.firstRunCard()
        }
        .width('100%')
        .height('100%')
        .backgroundColor($r('app.color.overlay_bg'))
        .justifyContent(FlexAlign.Center)
      }
    }
    .width('100%')
    .height('100%')
  }
}