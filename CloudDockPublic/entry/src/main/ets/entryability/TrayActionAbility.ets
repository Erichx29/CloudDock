import { AbilityConstant, common, UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { emitter } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { TrayController, TRAY_EXIT_EVENT_ID, TRAY_SHUTDOWN_EVENT_ID } from '../common/TrayController';
import { ServiceManager } from '../common/ServiceManager';

const DOMAIN = 0x0001;
const TAG = 'TrayActionAbility';

/**
 * 托盘动作统一执行入口（运行在主进程 :webdav，与 EntryAbility 共享 ServiceManager 单例）。
 *
 * 常驻隐藏设计（消除点击闪窗）：
 *  - 透明启动窗（startWindowIcon=transparent.png / startWindowBackground=#00000000）
 *  - 本 Ability 单例常驻隐藏，不因动作结束自身；每次点击只触发 onNewWant/onForeground，
 *    立即 hideAbility，不再重建窗口或绘制启动页，因此肉眼看不到窗口弹出。
 *  - 仅在退出流程（shutdown action）时结束自身。
 *
 * 两种触发来源：
 *  1) 右键菜单点击：系统按 menuAction.abilityName 拉起本 Ability（want 无 action），
 *     业务由 EntryAbility 监听 rightMenuClick 执行；本 Ability 仅隐藏自身。
 *  2) 托盘卡片（独立进程）通过 startAbility 携带 want.parameters.action 委托执行：
 *     start_service / stop_service / check_status / exit_app / shutdown。
 */
export default class TrayActionAbility extends UIAbility {
  private mainWindow: window.Window | undefined = undefined;

  /** 收到 EntryAbility 的退出关闭指令时结束常驻隐藏实例，避免拖住应用进程 */
  private onShutdownEvent = (eventData: emitter.EventData): void => {
    hilog.info(DOMAIN, TAG, 'shutdown event received, terminating self');
    this.context.terminateSelf().catch((err: Error) => {
      hilog.error(DOMAIN, TAG, 'shutdown terminateSelf failed: %{public}s', JSON.stringify(err));
    });
  };

  private hideSelf(): void {
    this.context.hideAbility().catch((err: Error) => {
      hilog.error(DOMAIN, TAG, 'hideAbility failed: %{public}s', JSON.stringify(err));
    });
  }

  private makeTransparent(): void {
    if (this.mainWindow !== undefined) {
      try {
        this.mainWindow.setWindowBackgroundColor('#00000000');
      } catch (err) {
        hilog.error(DOMAIN, TAG, 'setWindowBackgroundColor failed: %{public}s', JSON.stringify(err));
      }
    }
  }

  private handleAction(want: Want): void {
    const params = want.parameters;
    const action = params !== undefined ? (params['action'] as string) : undefined;
    if (!action || action.length === 0) {
      return;
    }
    hilog.info(DOMAIN, TAG, 'handle action: %{public}s', action);
    const appCtx: common.Context = this.context.getApplicationContext();
    if (action === 'start_service') {
      ServiceManager.startAsync(appCtx).then((ok: boolean) => {
        if (!ok) {
          hilog.error(DOMAIN, TAG, 'start failed: %{public}s', ServiceManager.getLastError());
        }
        // 动作完成后主动按真实端口状态刷新托盘，兜底通知去重/并发导致的状态未同步
        ServiceManager.isServiceAlive().then((alive: boolean) => {
          TrayController.refresh(appCtx, alive);
        });
      });
    } else if (action === 'stop_service') {
      ServiceManager.stopAndWaitByUser().then(() => {
        ServiceManager.isServiceAlive().then((alive: boolean) => {
          TrayController.refresh(appCtx, alive);
        });
      });
    } else if (action === 'check_status') {
      ServiceManager.isServiceAlive().then((alive: boolean) => {
        TrayController.refresh(appCtx, alive);
      });
    } else if (action === 'exit_app') {
      // 与主进程 EntryAbility 同进程，发退出事件由其统一停服务/移除托盘/terminateSelf
      emitter.emit(TRAY_EXIT_EVENT_ID, { data: {} });
    } else if (action === 'prewarm') {
      // 应用启动阶段预先创建的常驻隐藏实例，无需执行业务，保持隐藏常驻即可
      hilog.info(DOMAIN, TAG, 'prewarmed, staying hidden');
    } else if (action === 'shutdown') {
      // 兼容保留：退出流程末尾结束自身，避免常驻隐藏 Ability 拖住应用进程
      this.onShutdownEvent({ data: {} });
    }
  }

  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(DOMAIN, TAG, 'onCreate');
    emitter.on(TRAY_SHUTDOWN_EVENT_ID, this.onShutdownEvent);
    this.hideSelf();
    this.handleAction(want);
  }

  onNewWant(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(DOMAIN, TAG, 'onNewWant');
    this.hideSelf();
    this.handleAction(want);
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    // 不加载任何页面；窗口设为全透明并立即隐藏，常驻不结束
    try {
      this.mainWindow = windowStage.getMainWindowSync();
      this.makeTransparent();
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'getMainWindowSync failed: %{public}s', JSON.stringify(err));
    }
    this.hideSelf();
  }

  onForeground(): void {
    hilog.info(DOMAIN, TAG, 'onForeground');
    this.makeTransparent();
    this.hideSelf();
  }

  onBackground(): void {
    hilog.info(DOMAIN, TAG, 'onBackground');
  }

  onDestroy(): void {
    emitter.off(TRAY_SHUTDOWN_EVENT_ID, this.onShutdownEvent);
    hilog.info(DOMAIN, TAG, 'onDestroy');
  }
}
