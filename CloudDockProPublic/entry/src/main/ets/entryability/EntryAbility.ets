import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { window } from '@kit.ArkUI';
import { emitter, pasteboard } from '@kit.BasicServicesKit';
import { statusBarManager } from '@kit.DeskTopExtensionKit';
import { TrayController, TRAY_EXIT_EVENT_ID, TRAY_SHUTDOWN_EVENT_ID } from '../common/TrayController';
import { UiConfig } from '../common/UiConfig';
import { ServiceManager } from '../common/ServiceManager';
import { AppSettings } from '../common/AppSettings';
import { I18n, LANG_CHANGED_EVENT_ID, APP_FOREGROUND_EVENT_ID } from '../common/I18n';

const DOMAIN = 0x0001;
const TAG = 'EntryAbility';

export default class EntryAbility extends UIAbility {
  /** 是否正在执行「退出」流程 */
  private exiting: boolean = false;
  /** 是否正在关闭到托盘（等待提示展示完再隐藏窗口） */
  private closingToTray: boolean = false;
  private mainWindow: window.Window | undefined = undefined;
  /** 托盘是否已挂载（用于状态变化时自愈重挂载，避免托盘被移除后残留无服务态） */
  private trayAttached: boolean = false;

  /** 关闭窗口（X）时提示「已最小化到托盘」，可在设置中关闭该提示 */
  private showCloseHint(): void {
    try {
      if (!AppSettings.getCloseHint(this.context)) {
        return;
      }
      const win = this.mainWindow;
      if (win !== undefined) {
        win.getUIContext().getPromptAction().showToast({
          message: I18n.t(this.context, 'toast_close_hint'),
          duration: UiConfig.TOAST_SHORT_MS
        });
      }
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'showCloseHint failed: %{public}s', JSON.stringify(err));
    }
  }

  /** 隐藏主窗口到托盘（标题栏 X 与托盘「关闭窗口」共用） */
  private async hideToTray(showHintEnabled: boolean): Promise<void> {
    if (this.exiting || this.closingToTray) {
      return;
    }
    this.closingToTray = true;
    const showHint = showHintEnabled && AppSettings.getCloseHint(this.context);
    if (showHint) {
      this.showCloseHint();
    }
    // 提示 toast 依附于窗口，窗口立即隐藏会导致提示一闪而过；
    // 有提示时等提示展示完整再隐藏窗口，未开启提示时保持快速隐藏
    await new Promise<void>((resolve: () => void) => {
      setTimeout(() => {
        resolve();
      }, showHint ? UiConfig.TOAST_SHORT_MS : 120);
    });
    try {
      await this.context.hideAbility();
      hilog.info(DOMAIN, TAG, 'hidden to tray');
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'hideAbility failed: %{public}s', JSON.stringify(err));
    }
    this.closingToTray = false;
  }

  /** 标题栏关闭按钮（X）：仅隐藏到托盘，不退出；系统托盘「退出」不走此事件，可直接退出 */
  private onWindowWillClose = async (): Promise<boolean> => {
    if (this.exiting) {
      return false;
    }
    if (this.closingToTray) {
      return true;
    }
    await this.hideToTray(true);
    return true;
  };

  /** 拉起（或复用常驻隐藏的）TrayActionAbility；action 可选 */
  private startActionAbility(action?: string): void {
    const want: Want = {
      bundleName: this.context.applicationInfo.name,
      abilityName: 'TrayActionAbility',
      moduleName: 'entry'
    };
    if (action !== undefined && action.length > 0) {
      want.parameters = { action: action };
    }
    this.context.startAbility(want).catch((err: Error) => {
      hilog.error(DOMAIN, TAG, 'startActionAbility(' + (action ?? '') + ') failed: %{public}s', JSON.stringify(err));
    });
  }

  /**
   * 退出时结束常驻隐藏的 TrayActionAbility。
   * 用进程内 emitter 而非 startAbility('shutdown')：后者会重新激活隐藏实例并与其 terminateSelf 竞争，
   * 导致常驻实例残留、应用进程无法真正退出。
   */
  private shutdownActionAbility(): void {
    try {
      emitter.emit(TRAY_SHUTDOWN_EVENT_ID, { data: {} });
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'emit shutdown failed: %{public}s', JSON.stringify(err));
    }
  }

  /** 5.3.0: 托盘右键「复制 WebDAV 地址」写入系统剪贴板 */
  private copyWebdavAddress(): void {
    try {
      const url: string = TrayController.webdavUrl();
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, url);
      pasteboard.getSystemPasteboard().setData(data).catch((err: Error) => {
        hilog.error(DOMAIN, TAG, 'copy webdav url failed: %{public}s', JSON.stringify(err));
      });
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'copy webdav url exception: %{public}s', JSON.stringify(err));
    }
  }

  /** 托盘右键菜单点击（notifyOnly=true 时不拉起窗口，直接在此处理） */
  private onRightMenuClick = (eventData: emitter.EventData): void => {
    const data = eventData.data;
    if (!data) {
      return;
    }
    const menuCode = data['menuCode'] as string;
    hilog.info(DOMAIN, TAG, 'right menu click: %{public}s', menuCode);
    if (menuCode === 'start_service') {
      ServiceManager.startAsync(this.context).then((ok: boolean) => {
        if (!ok) {
          hilog.error(DOMAIN, TAG, 'tray menu start failed: %{public}s', ServiceManager.getLastError());
        }
        ServiceManager.isServiceAlive().then((alive: boolean) => {
          TrayController.refresh(this.context, alive);
        });
      });
    } else if (menuCode === 'stop_service') {
      ServiceManager.stopAndWaitByUser().then(() => {
        ServiceManager.isServiceAlive().then((alive: boolean) => {
          TrayController.refresh(this.context, alive);
        });
      });
    } else if (menuCode === 'open_admin') {
      this.context.startAbility({
        bundleName: this.context.applicationInfo.name,
        abilityName: 'EntryAbility'
      });
    } else if (menuCode === 'copy_webdav') {
      this.copyWebdavAddress();
    } else if (menuCode === 'check_status') {
      ServiceManager.isServiceAlive().then((alive: boolean) => {
        TrayController.refresh(this.context, alive);
      });
    } else if (menuCode === 'exit_app') {
      // 与卡片退出统一到同一条可靠路径
      this.performExit();
    }
  };

  /** 服务状态变化 → 托盘图标（运行/停止两态）与悬停文案同步；托盘缺失时自愈重挂载 */
  private onStatusChanged = (alive: boolean): void => {
    hilog.info(DOMAIN, TAG, 'service status changed: %{public}s', String(alive));
    if (this.exiting) {
      return;
    }
    if (!this.trayAttached) {
      hilog.info(DOMAIN, TAG, 'tray missing, re-attaching');
      TrayController.attach(this.context, alive).then(() => {
        this.trayAttached = true;
      });
      return;
    }
    TrayController.refresh(this.context, alive);
  };

  /** 卡片「退出」通过 emitter 通知 → 统一走 performExit */
  private onExitEvent = (eventData: emitter.EventData): void => {
    this.performExit();
  };

  /** 主窗口切换语言 → 按新语言重建托盘（菜单/悬停/卡片标题即时生效） */
  private onLangChanged = (eventData: emitter.EventData): void => {
    if (this.exiting) {
      return;
    }
    // 从持久化偏好重新载入语言，避免跨模块静态 mode 未同步导致偶现旧语言
    I18n.init(this.context);
    const cached: boolean | undefined = TrayController.getLastRenderedRunning();
    if (cached !== undefined) {
      // 先用已知状态立即重建/更新菜单，避免等待端口探测期间右键仍显示旧语言
      TrayController.refreshLanguage(this.context, cached).then(() => {
        this.trayAttached = true;
      });
      ServiceManager.isServiceAlive().then((alive: boolean) => {
        if (alive !== cached) {
          TrayController.refresh(this.context, alive);
        }
      });
      return;
    }
    ServiceManager.isServiceAlive().then((alive: boolean) => {
      TrayController.refreshLanguage(this.context, alive).then(() => {
        this.trayAttached = true;
      });
    });
  };

  /** 唯一退出执行路径：停服务、移除托盘、结束常驻隐藏实例并终结自身（幂等） */
  private performExit(): void {
    if (this.exiting) {
      return;
    }
    this.exiting = true;
    ServiceManager.stopGuard();
    ServiceManager.stop();
    try {
      statusBarManager.removeFromStatusBar(this.context);
      this.trayAttached = false;
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'removeFromStatusBar (exit) failed: %{public}s', JSON.stringify(err));
    }
    // 先通知常驻隐藏 TrayActionAbility 结束，稍后再终结自身，避免竞争导致进程残留
    this.shutdownActionAbility();
    setTimeout(() => {
      this.context.terminateSelf().catch((err: Error) => {
        hilog.error(DOMAIN, TAG, 'terminateSelf (exit) failed: %{public}s', JSON.stringify(err));
      });
    }, 200);
  }

  /**
   * 从桌面图标/托盘再次拉起已隐藏的主窗口：显示窗口，并与冷启动保持一致自动拉起服务。
   * 解决「停止服务 → X 关闭到托盘 → 再双击桌面图标」时页面未重建、manualStopped 残留导致不启动的问题。
   */
  onNewWant(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(DOMAIN, TAG, 'onNewWant');
    if (this.exiting) {
      return;
    }
    this.context.showAbility().then(() => {
      try {
        emitter.emit(APP_FOREGROUND_EVENT_ID, { data: {} });
      } catch (err) {
        hilog.warn(DOMAIN, TAG, 'emit foreground on new want failed: %{public}s', JSON.stringify(err));
      }
    }).catch((err: Error) => {
      hilog.error(DOMAIN, TAG, 'showAbility on new want failed: %{public}s', JSON.stringify(err));
    });
    if (ServiceManager.isManuallyStopped() || !ServiceManager.isWantRunning()) {
      ServiceManager.startAsync(this.context).then((ok: boolean) => {
        if (!ok) {
          hilog.error(DOMAIN, TAG, 'restart on new want failed: %{public}s', ServiceManager.getLastError());
        }
      });
    }
  }

  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(DOMAIN, TAG, 'onCreate');
    // 应用偏好：主题（跟随系统 / 浅色 / 深色），每次冷启动按已保存偏好应用
    AppSettings.init(this.context);
    // 3.0.1 之前用系统应用偏好语言，这里重置为跟随系统，语言改由 I18n 即时解析
    AppSettings.resetLegacyPreferredLanguage();
    I18n.init(this.context);
    AppSettings.applyColorMode(this.context);
    // 托盘交互与状态订阅在创建阶段就注册，保证窗口隐藏/未打开时右键菜单仍可用
    statusBarManager.on('rightMenuClick', this.onRightMenuClick);
    emitter.on(TRAY_EXIT_EVENT_ID, this.onExitEvent);
    emitter.on(LANG_CHANGED_EVENT_ID, this.onLangChanged);
    ServiceManager.addStatusListener(this.onStatusChanged);
    // 拉起内置 node 服务并开启守护（异步解压资产，绝不阻塞 UI 主线程）
    ServiceManager.startAsync(this.context).then((ok: boolean) => {
      if (!ok) {
        hilog.error(DOMAIN, TAG, 'auto start failed: %{public}s', ServiceManager.getLastError());
      }
    });
    // 2s 守护：兼顾网页端启停状态同步（1600 探活为本地 loopback，开销极小）
    ServiceManager.startGuard(2000);
  }

  /**
   * 状态栏/Dock 右键「关闭窗口」统一走 onPrepareToTerminate：拦截为隐藏到托盘。
   * 标题栏 X 由 windowWillClose 处理；应用自己的「退出」先置 exiting=true 再 terminateSelf，
   * 因此这里放行，保证托盘菜单「退出」仍能真正结束进程。
   */
  onPrepareToTerminate(): boolean {
    if (this.exiting) {
      hilog.info(DOMAIN, TAG, 'onPrepareToTerminate: allow exit');
      return false;
    }
    if (this.closingToTray) {
      hilog.info(DOMAIN, TAG, 'onPrepareToTerminate: closingToTray');
      return true;
    }
    hilog.info(DOMAIN, TAG, 'onPrepareToTerminate: hide to tray');
    this.hideToTray(true).catch((err: Error) => {
      hilog.error(DOMAIN, TAG, 'onPrepareToTerminate hideToTray failed: %{public}s', JSON.stringify(err));
    });
    return true;
  }

  onDestroy(): void {
    statusBarManager.off('rightMenuClick', this.onRightMenuClick);
    emitter.off(TRAY_EXIT_EVENT_ID, this.onExitEvent);
    emitter.off(LANG_CHANGED_EVENT_ID, this.onLangChanged);
    ServiceManager.removeStatusListener(this.onStatusChanged);
    // 应用销毁（含系统托盘「退出」）时停止服务与托盘，确保完全退出
    ServiceManager.stopGuard();
    ServiceManager.stop();
    try {
      statusBarManager.removeFromStatusBar(this.context);
      this.trayAttached = false;
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'removeFromStatusBar failed: %{public}s', JSON.stringify(err));
    }
    hilog.info(DOMAIN, TAG, 'onDestroy');
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    hilog.info(DOMAIN, TAG, 'onWindowStageCreate');
    let mainWin: window.Window | undefined = undefined;
    try {
      mainWin = windowStage.getMainWindowSync();
      this.mainWindow = mainWin;
      // 供页面侧调用 getTitleButtonRect()/startMoving()（自定义标题栏拖拽与三键避让）
      AppStorage.setOrCreate('windowClass', mainWin);
      mainWin.on('windowWillClose', this.onWindowWillClose);
      // 限制最小窗口尺寸，避免管理页被拖到不可用
      try {
        mainWin.setWindowLimits({ minWidth: 900, minHeight: 640 }).catch((err: Error) => {
          hilog.warn(DOMAIN, TAG, 'setWindowLimits failed: %{public}s', err.message);
        });
      } catch (lerr) {
        hilog.warn(DOMAIN, TAG, 'setWindowLimits exception: %{public}s', JSON.stringify(lerr));
      }
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'register windowWillClose failed: %{public}s', JSON.stringify(err));
    }

    windowStage.loadContent('pages/Index', (err) => {
      if (err.code) {
        hilog.error(DOMAIN, TAG, 'loadContent failed: %{public}s', JSON.stringify(err));
        return;
      }
      hilog.info(DOMAIN, TAG, 'loadContent ok');
      // 自定义沉浸式标题栏：隐藏系统标题栏（保留右上角最大化/最小化/关闭三键），
      // 内容区延伸到标题栏区域；三键区高度由 setWindowDecorHeight 控制（37~112vp）。
      if (mainWin !== undefined) {
        try {
          mainWin.setWindowDecorVisible(false);
          mainWin.setWindowDecorHeight(56);
        } catch (derr) {
          hilog.warn(DOMAIN, TAG, 'immersive title bar failed: %{public}s', JSON.stringify(derr));
        }
      }
    });

    ServiceManager.isServiceAlive().then((alive: boolean) => {
      TrayController.attach(this.context, alive).then(() => {
        this.trayAttached = true;
      });
    });

    // 6.0.3：移除 1.0.21 的 prewarm 主动拉起 TrayActionAbility。
    // TrayActionAbility 使用全透明启动窗（$color:transparent），冷启动主动创建它会在
    // 主窗口尚未铺满时短暂露出透明窗口（公开版首次启动尤其明显）。改为按需创建，
    // 并在 TrayActionAbility.onWindowStageCreate 内同步隐藏，消除启动期透明窗。
  }

  onWindowStageDestroy(): void {
    if (this.mainWindow !== undefined) {
      try {
        this.mainWindow.off('windowWillClose', this.onWindowWillClose);
      } catch (err) {
        hilog.error(DOMAIN, TAG, 'off windowWillClose failed: %{public}s', JSON.stringify(err));
      }
      this.mainWindow = undefined;
    }
    hilog.info(DOMAIN, TAG, 'onWindowStageDestroy');
  }

  onForeground(): void {
    hilog.info(DOMAIN, TAG, 'onForeground');
    // 从系统设置等外部页面返回时通知主页面刷新状态（如开机自启开关）
    try {
      emitter.emit(APP_FOREGROUND_EVENT_ID, { data: {} });
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'emit foreground event failed: %{public}s', JSON.stringify(err));
    }
  }

  onBackground(): void {
    hilog.info(DOMAIN, TAG, 'onBackground');
  }
}
