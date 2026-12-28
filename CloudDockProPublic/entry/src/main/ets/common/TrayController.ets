import { common } from '@kit.AbilityKit';
import { image } from '@kit.ImageKit';
import { resourceManager } from '@kit.LocalizationKit';
import { statusBarManager } from '@kit.DeskTopExtensionKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { emitter } from '@kit.BasicServicesKit';
import { ServiceManager } from './ServiceManager';
import { AppSettings } from './AppSettings';
import { I18n } from './I18n';
import { TimerHub } from './TimerHub';
import { UiConfig } from './UiConfig';

const DOMAIN = 0x0001;
const TAG = 'WebDavTray';

/** 上次已渲染的托盘状态，用于去重，避免图标反复刷新抖动 */
let lastRenderedRunning: boolean | undefined = undefined;
/** 托盘状态刷新串行链：合并并发刷新，避免旧状态覆盖新状态 */
let refreshChain: Promise<void> = Promise.resolve();
let pendingRunning: boolean | undefined = undefined;
let pendingCtx: common.Context | undefined = undefined;

/** 托盘「退出」事件：扩展卡片（StatusBarPage）发起退出时通知 EntryAbility 终结自身 */
export const TRAY_EXIT_EVENT_ID: string = 'com.eric.clouddock.pro.private.tray_exit';
/** 常驻隐藏 TrayActionAbility 结束事件：EntryAbility 用进程内 emitter 通知其 terminateSelf，避免用 startAbility 重新激活隐藏实例 */
export const TRAY_SHUTDOWN_EVENT_ID: string = 'com.eric.clouddock.pro.private.tray_shutdown';

/**
 * 系统托盘（statusBarManager，PC/2in1 专有）封装。
 * 规范要点（对照 @hms.pcService.statusBarManager.d.ts）：
 *  - StatusBarItem.icons 为必填（深/浅壁纸两套图标，运行/停止两态各 2 张）
 *  - quickOperation 指定单击弹出的卡片（StatusBarViewAbility）
 *  - 右键菜单 menuAction.notifyOnly=true + menuCode 才能收到 rightMenuClick 事件
 *  - 挂载前用 isStatusBarCapabilitySupported 判断设备能力
 *  - 图标从 rawfile 异步读取，避免在 UI 线程同步 IO
 */
export class TrayController {
  static async checkServiceAlive(): Promise<boolean> {
    return await ServiceManager.isServiceAlive();
  }

  private static async loadPixelMap(resMgr: resourceManager.ResourceManager, name: string): Promise<image.PixelMap> {
    const data: Uint8Array = await resMgr.getRawFileContent(name);
    const buf: ArrayBuffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    return await image.createImageSource(buf).createPixelMap();
  }

  /** 读取运行/停止两套图标；失败返回 undefined，由调用方决定降级 */
  static async loadIcons(ctx: common.Context, running: boolean): Promise<statusBarManager.StatusBarIcon | undefined> {
    const resMgr: resourceManager.ResourceManager = ctx.resourceManager;
    const prefix = running ? 'tray_on' : 'tray_off';
    try {
      const whitePixelMap = await TrayController.loadPixelMap(resMgr, `${prefix}_white.svg`);
      const blackPixelMap = await TrayController.loadPixelMap(resMgr, `${prefix}_black.svg`);
      const icons: statusBarManager.StatusBarIcon = { white: whitePixelMap, black: blackPixelMap };
      return icons;
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'loadIcons failed: %{public}s', JSON.stringify(err));
      return undefined;
    }
  }

  /**
   * 右键菜单：平铺为一级菜单项，与系统自动追加的「退出」处于同一层级（不再合并为二级子菜单）。
   * - 打开管理页：abilityName=EntryAbility（正常拉起主窗口）
   * - 启动/停止/刷新：abilityName=TrayActionAbility（无界面，立即隐藏并结束自身），
   *   配合 menuAction.notifyOnly=true + menuCode，由 EntryAbility 的 rightMenuClick 事件处理，
   *   实现「不打开窗口完成操作」
   */
  static buildMenus(ctx: common.Context, running: boolean): Array<statusBarManager.StatusBarGroupMenu> {
    const action = (): statusBarManager.StatusBarMenuAction => {
      const a: statusBarManager.StatusBarMenuAction = {
        abilityName: 'TrayActionAbility',
        moduleName: 'entry',
        notifyOnly: true
      };
      return a;
    };
    const items: Array<statusBarManager.StatusBarMenuItem> = [
      {
        title: TrayController.text(ctx, 'tray_menu_open_admin'),
        menuCode: 'open_admin',
        menuAction: { abilityName: 'EntryAbility', moduleName: 'entry', notifyOnly: false }
      },
      {
        title: TrayController.text(ctx, 'tray_menu_copy_webdav'),
        menuCode: 'copy_webdav',
        menuAction: action()
      },
      // 菜单随服务状态切换：运行中只给「停止服务」，停止时只给「启动服务」，避免无效项
      // 当前状态对应的操作项带选中标记（StatusBarMenuItemOptions.selected，API 24+）
      running ? {
        title: TrayController.text(ctx, 'tray_menu_stop'),
        menuCode: 'stop_service',
        menuAction: action(),
        options: { selected: true }
      } : {
        title: TrayController.text(ctx, 'tray_menu_start'),
        menuCode: 'start_service',
        menuAction: action(),
        options: { selected: true }
      },
      {
        title: TrayController.text(ctx, 'tray_menu_refresh'),
        menuCode: 'check_status',
        menuAction: action()
      }
    ];
    return [items];
  }

  /** 5.3.0: 当前 WebDAV 访问地址（LAN 优先，仅本机监听或取不到 LAN 时回退 127.0.0.1） */
  static webdavUrl(): string {
    try {
      const port: number = ServiceManager.getWebdavPort();
      const localOnly: boolean = ServiceManager.isListenLocal();
      const lan: string = localOnly ? '' : ServiceManager.getLanIp();
      return 'http://' + (lan.length > 0 ? lan : '127.0.0.1') + ':' + port.toString();
    } catch (err) {
      return 'http://127.0.0.1:1900';
    }
  }

  private static buildQuickOperation(ctx: common.Context): statusBarManager.QuickOperation {
    const operation: statusBarManager.QuickOperation = {
      title: TrayController.text(ctx, 'tray_quick_title'),
      // 卡片高度按内容收紧（状态 + 地址 + 两行按钮 + 一行提示），避免大片留白
      height: 264,
      abilityName: 'StatusBarViewAbility',
      moduleName: 'entry'
    };
    return operation;
  }

  private static hoverTips(ctx: common.Context, running: boolean): string {
    if (!running) {
      return TrayController.text(ctx, 'tray_hover_stopped');
    }
    const template: string = TrayController.text(ctx, 'tray_hover_running_url');
    const url: string = TrayController.webdavUrl();
    if (template.indexOf('%s') >= 0) {
      return template.replace('%s', url);
    }
    return TrayController.text(ctx, 'tray_hover_running');
  }

  /** 上次渲染状态（供语言切换时无需等待端口探测，立即按已知状态刷新） */
  static getLastRenderedRunning(): boolean | undefined {
    return lastRenderedRunning;
  }

  /** 按资源名取多语言文案（显式读取应用语言偏好，避免跨模块静态 mode 不同步） */
  private static text(ctx: common.Context, key: string): string {
    try {
      return I18n.t(ctx, key, AppSettings.getLanguage(ctx));
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'I18n.t(%{public}s) failed: %{public}s', key, JSON.stringify(err));
      return '';
    }
  }

  /** 语言切换后重建托盘（菜单/悬停文案/卡片标题随语言即时更新） */
  static async refreshLanguage(ctx: common.Context, running: boolean): Promise<void> {
    // 1. 先原地更新右键菜单与悬停文案，不依赖托盘重建，确保语言切换立即生效
    TrayController.applyTexts(ctx, running);
    // 2. 串行重建以更新 quickOperation 标题（卡片标题）
    const task: Promise<void> = refreshChain.then(async (): Promise<void> => {
      try {
        statusBarManager.removeFromStatusBar(ctx);
      } catch (err) {
        hilog.warn(DOMAIN, TAG, 'refreshLanguage remove failed: %{public}s', JSON.stringify(err));
      }
      lastRenderedRunning = undefined;
      await TrayController.attach(ctx, running);
      // 3. 延迟补刷一次：系统托盘菜单更新存在异步/频率限制，重建后补刷避免偶现旧文案
      TimerHub.startTimeout('tray-language-refresh', UiConfig.TRAY_LANG_REFRESH_MS, (): void => {
        TrayController.applyTexts(ctx, running);
      });
    }).catch((err: Error) => {
      hilog.error(DOMAIN, TAG, 'refreshLanguage failed: %{public}s', JSON.stringify(err));
    });
    refreshChain = task;
    await task;
  }

  /** 原地更新右键菜单与悬停文案（不改动托盘挂载状态） */
  private static applyTexts(ctx: common.Context, running: boolean): void {
    try {
      statusBarManager.updateStatusBarMenu(ctx, TrayController.buildMenus(ctx, running));
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'applyTexts updateStatusBarMenu failed: %{public}s', JSON.stringify(err));
    }
    try {
      statusBarManager.updateStatusBarHoverTips(ctx, TrayController.hoverTips(ctx, running)).catch((err: Error) => {
        hilog.warn(DOMAIN, TAG, 'applyTexts updateStatusBarHoverTips failed: %{public}s', JSON.stringify(err));
      });
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'applyTexts updateStatusBarHoverTips exception: %{public}s', JSON.stringify(err));
    }
  }

  static async attach(ctx: common.Context, running: boolean): Promise<void> {
    try {
      const supported = await statusBarManager.isStatusBarCapabilitySupported(ctx);
      if (!supported) {
        hilog.warn(DOMAIN, TAG, 'status bar capability not supported on this device');
        return;
      }
      const icons = await TrayController.loadIcons(ctx, running);
      if (icons === undefined) {
        hilog.error(DOMAIN, TAG, 'attach aborted: tray icons unavailable');
        return;
      }
      const item: statusBarManager.StatusBarItem = {
        icons: icons,
        quickOperation: TrayController.buildQuickOperation(ctx),
        statusBarGroupMenu: TrayController.buildMenus(ctx, running),
        hoverTips: TrayController.hoverTips(ctx, running)
      };
      statusBarManager.addToStatusBar(ctx, item);
      lastRenderedRunning = running;
      // 官方文档：notifyOnly + menuCode 的右键菜单事件需配合 updateStatusBarMenu 生效
      TrayController.applyTexts(ctx, running);
      hilog.info(DOMAIN, TAG, 'status bar attached');
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'attach failed: %{public}s', JSON.stringify(err));
    }
  }

  /** 服务状态变化时刷新托盘图标（运行/停止两套）、悬停文案与菜单；并发调用按最新状态串行执行 */
  static refresh(ctx: common.Context, running: boolean): Promise<void> {
    pendingCtx = ctx;
    pendingRunning = running;
    refreshChain = refreshChain.then(async (): Promise<void> => {
      const targetCtx: common.Context | undefined = pendingCtx;
      const targetRunning: boolean | undefined = pendingRunning;
      pendingCtx = undefined;
      pendingRunning = undefined;
      if (targetCtx === undefined || targetRunning === undefined) {
        return;
      }
      if (lastRenderedRunning === targetRunning) {
        return;
      }
      await TrayController.applyRunning(targetCtx, targetRunning);
    }).catch((err: Error) => {
      hilog.error(DOMAIN, TAG, 'refresh failed: %{public}s', JSON.stringify(err));
    });
    return refreshChain;
  }

  private static async applyRunning(ctx: common.Context, running: boolean): Promise<void> {
    let ok: boolean = true;
    try {
      const icons = await TrayController.loadIcons(ctx, running);
      if (icons === undefined) {
        ok = false;
      } else {
        statusBarManager.updateStatusBarIcon(ctx, icons);
      }
    } catch (err) {
      ok = false;
      hilog.error(DOMAIN, TAG, 'refresh updateStatusBarIcon failed: %{public}s', JSON.stringify(err));
    }
    try {
      await statusBarManager.updateStatusBarHoverTips(ctx, TrayController.hoverTips(ctx, running));
    } catch (err) {
      ok = false;
      hilog.error(DOMAIN, TAG, 'refresh updateStatusBarHoverTips failed: %{public}s', JSON.stringify(err));
    }
    try {
      statusBarManager.updateStatusBarMenu(ctx, TrayController.buildMenus(ctx, running));
    } catch (merr) {
      ok = false;
      hilog.error(DOMAIN, TAG, 'refresh updateStatusBarMenu failed: %{public}s', JSON.stringify(merr));
    }
    if (ok) {
      lastRenderedRunning = running;
    }
  }

  /**
   * 完全退出：停止守护与服务 → 移除托盘 → 通知 EntryAbility 结束 →（卡片发起时）结束自身扩展。
   * @param fromExtension true=托盘卡片（StatusBarPage）发起；false=右键菜单（EntryAbility）发起
   */
  static async exitApp(ctx: common.Context, fromExtension: boolean): Promise<void> {
    hilog.info(DOMAIN, TAG, 'exitApp fromExtension=%{public}s', String(fromExtension));
    ServiceManager.stopGuard();
    ServiceManager.stop();
    try {
      statusBarManager.removeFromStatusBar(ctx);
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'removeFromStatusBar failed: %{public}s', JSON.stringify(err));
    }
    // 通知 UIAbility 终结自身（右键菜单发起时调用方已置 exiting 标志并自行 terminateSelf）
    try {
      emitter.emit(TRAY_EXIT_EVENT_ID, { data: {} });
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'emit exit event failed: %{public}s', JSON.stringify(err));
    }
    if (fromExtension) {
      try {
        const ext = ctx as common.UIExtensionContext;
        await ext.terminateSelf();
      } catch (err) {
        hilog.error(DOMAIN, TAG, 'extension terminateSelf failed: %{public}s', JSON.stringify(err));
      }
    }
  }
}
