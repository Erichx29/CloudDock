import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import { ServiceManager } from '../common/ServiceManager';
import { AppSettings, LangMode } from '../common/AppSettings';
import { I18n } from '../common/I18n';
import { TimerHub } from '../common/TimerHub';
import { UiConfig } from '../common/UiConfig';

/**
 * 托盘单击呼出的状态卡片（StatusBarViewAbility 页面，独立进程）。
 * 状态显示用端口探测（跨进程准确）；所有操作通过 startAbility 携带 action 委托给
 * 主进程 :webdav 的 TrayActionAbility 执行，避免卡片进程 ServiceManager 单例与主进程隔离。
 * 操作：打开管理页 / 启动或停止服务 / 刷新状态 / 退出。
 *
 * 视觉：页面容器透明，不再自行设置扩展窗口底色；颜色统一跟随系统深浅色，
 * 不再在扩展进程里覆盖应用外观，避免“文字跟应用、底色跟系统”的可读性问题。
 * 语言仍按应用内语言偏好即时切换。
 */
@Entry
@Component
struct StatusBarPage {
  @State running: boolean = false;
  @State lastCheck: string = '--';
  @State infoMsg: string = '';
  @State errorMsg: string = '';
  /** 当前语言偏好（独立进程，按 preferences 最新值刷新） */
  @State langMode: string = 'system';
  /** 本机局域网 IPv4（底部局域网地址行展示，点击可复制） */
  @State lanIp: string = '';
  @State webdavPort: number = 1900;
  @State listenLocal: boolean = false;
  /** 状态刷新序号：丢弃过期探测结果，避免并发 refreshAlive 乱序覆盖 */
  private refreshSeq: number = 0;
  private statusListener: (alive: boolean) => void = (alive: boolean): void => {
    this.running = alive;
  };

  private context(): common.UIExtensionContext | undefined {
    return this.getUIContext().getHostContext() as common.UIExtensionContext;
  }

  /** 按当前语言偏好取多语言文案（依赖 @State langMode，切换语言后自动重渲染） */
  private tr(key: string): string {
    const mode: LangMode = this.langMode === 'zh' ? 'zh' : (this.langMode === 'en' ? 'en' : 'system');
    return I18n.t(this.context(), key, mode);
  }

  /** 按资源名取多语言文案（页面内动态拼接用） */
  private rs(key: string): string {
    return this.tr(key);
  }

  /** 重新读取最新语言偏好（卡片扩展为独立进程，主窗口切换语言后需重新加载 preferences） */
  private reloadSettings(): void {
    const ctx = this.context();
    if (ctx === undefined) {
      return;
    }
    try {
      AppSettings.reload(ctx);
      ServiceManager.reloadRuntimeSettings(ctx);
      this.webdavPort = ServiceManager.getWebdavPort();
      this.listenLocal = ServiceManager.isListenLocal();
      const m = AppSettings.getLanguage(ctx);
      if (m !== this.langMode) {
        this.langMode = m;
        // 临时提示文案为旧语言，语言切换后清空避免残留
        this.infoMsg = '';
        this.errorMsg = '';
      }
    } catch (err) {
      // 读取失败保持原语言
    }
  }

  /** 委托主进程 TrayActionAbility 执行动作 */
  private delegateAction(action: string): void {
    const ctx = this.context();
    if (!ctx) {
      this.infoMsg = '';
      this.errorMsg = this.rs('tray_err_ctx');
      return;
    }
    ctx.startAbility({
      bundleName: ctx.applicationInfo.name,
      abilityName: 'TrayActionAbility',
      moduleName: 'entry',
      parameters: { action: action }
    }).catch((err: Error) => {
      this.infoMsg = '';
      this.errorMsg = this.rs('tray_err_op_prefix') + err.message;
    });
  }

  aboutToAppear(): void {
    this.reloadSettings();
    ServiceManager.addStatusListener(this.statusListener);
    this.refreshAlive();
    // 实时刷新：每 2 秒探测一次（页面可见期间，降低无效轮询）
    TimerHub.startInterval('statusbar-poll', 2000, (): void => {
      this.refreshAlive();
    });
  }

  onPageShow(): void {
    this.reloadSettings();
    TimerHub.resume('statusbar-poll');
  }

  onPageHide(): void {
    TimerHub.pause('statusbar-poll');
  }

  aboutToDisappear(): void {
    this.refreshSeq++;
    ServiceManager.removeStatusListener(this.statusListener);
    TimerHub.stop('statusbar-poll');
    TimerHub.stop('statusbar-action-refresh');
    TimerHub.stop('statusbar-action-hint');
  }

  private stamp(): string {
    const now = new Date();
    return `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}:${now.getSeconds().toString().padStart(2, '0')}`;
  }

  private async refreshAlive(): Promise<void> {
    const seq = ++this.refreshSeq;
    this.reloadSettings();
    this.lanIp = ServiceManager.getLanIp();
    const alive = await ServiceManager.isServiceAlive();
    if (seq !== this.refreshSeq) {
      return;
    }
    this.running = alive;
    this.lastCheck = this.stamp();
    // 状态达到预期后清除「正在启动/停止服务…」临时提示，避免长期停留
    if (alive && this.infoMsg === this.rs('tray_msg_starting')) {
      this.infoMsg = '';
    }
    if (!alive && this.infoMsg === this.rs('tray_msg_stopping')) {
      this.infoMsg = '';
    }
  }

  private startService(): void {
    this.errorMsg = '';
    const starting = this.rs('tray_msg_starting');
    this.infoMsg = starting;
    this.delegateAction('start_service');
    // 主进程启动需数秒，稍后开始轮询状态
    TimerHub.startTimeout('statusbar-action-refresh', 1500, (): void => {
      this.refreshAlive();
    });
    // 兜底：启动 8 秒后仍未反映到状态时收起临时提示
    TimerHub.startTimeout('statusbar-action-hint', UiConfig.STATUS_ACTION_MS, (): void => {
      if (this.infoMsg === starting) {
        this.infoMsg = '';
      }
    });
  }

  private stopService(): void {
    this.errorMsg = '';
    const stopping = this.rs('tray_msg_stopping');
    this.infoMsg = stopping;
    this.delegateAction('stop_service');
    TimerHub.startTimeout('statusbar-action-refresh', 1500, (): void => {
      this.refreshAlive();
    });
    // 兜底：停止操作 6 秒后仍未反映到状态时也收起临时提示
    TimerHub.startTimeout('statusbar-action-hint', UiConfig.STATUS_ACTION_SHORT_MS, (): void => {
      if (this.infoMsg === stopping) {
        this.infoMsg = '';
      }
    });
  }

  private openAdmin(): void {
    const ctx = this.context();
    ctx?.startAbility({
      bundleName: ctx.applicationInfo.name,
      abilityName: 'EntryAbility'
    });
  }

  private manualRefresh(): void {
    this.refreshAlive();
    this.delegateAction('check_status');
  }

  /** 点击局域网地址复制 http://<lan>:1900 */
  private async copyLan(): Promise<void> {
    if (this.lanIp === '' || this.listenLocal) {
      return;
    }
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, 'http://' + this.lanIp + ':' + this.webdavPort.toString());
      await pasteboard.getSystemPasteboard().setData(data);
      this.errorMsg = '';
      this.infoMsg = this.rs('msg_copied_lan');
    } catch (err) {
      this.infoMsg = '';
      this.errorMsg = this.rs('tray_err_op_prefix') + (err as Error).message;
    }
  }

  private exitApp(): void {
    this.errorMsg = '';
    this.infoMsg = this.rs('tray_msg_exiting');
    this.delegateAction('exit_app');
  }

  /** 停止服务前确认（官方 AlertDialog） */
  private confirmStop(): void {
    this.getUIContext().showAlertDialog({
      title: this.tr('tray_dlg_stop_title'),
      message: this.tr('tray_dlg_stop_msg'),
      primaryButton: {
        value: this.tr('btn_cancel'),
        action: () => {
          // 取消：不执行
        }
      },
      secondaryButton: {
        value: this.tr('btn_confirm'),
        action: () => {
          this.stopService();
        }
      }
    });
  }

  /** 退出应用前确认（官方 AlertDialog） */
  private confirmExit(): void {
    this.getUIContext().showAlertDialog({
      title: this.tr('tray_dlg_exit_title'),
      message: this.tr('tray_dlg_exit_msg'),
      primaryButton: {
        value: this.tr('btn_cancel'),
        action: () => {
          // 取消：不执行
        }
      },
      secondaryButton: {
        value: this.tr('btn_confirm'),
        action: () => {
          this.exitApp();
        }
      }
    });
  }

  /** 启动/停止按钮：直接读取 this.running，避免 @Builder 按值传参导致状态不刷新 */
  @Builder
  startStopButton() {
    Button() {
      Column() {
        Image($r('app.media.ic_power'))
          .width(22)
          .height(22)
          .fillColor(this.running ? $r('app.color.status_error') : $r('app.color.brand_text'))
        Text(this.running ? this.tr('tray_btn_stop') : this.tr('tray_btn_start'))
          .fontSize($r('app.float.font_caption'))
          .fontColor($r('app.color.text_secondary'))
          .fontWeight(FontWeight.Medium)
          .margin({ top: 4 })
          .maxLines(1)
          .textAlign(TextAlign.Center)
      }
      .width('100%')
      .height('100%')
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
    }
    .type(ButtonType.Normal)
    .backgroundColor(Color.Transparent)
    .padding(0)
    .width(92)
    .height(60)
    .borderRadius(12)
    .stateEffect(true)
    .onClick(() => {
      if (this.running) {
        this.confirmStop();
      } else {
        this.startService();
      }
    })
    .accessibilityGroup(true)
    .accessibilityText(this.running ? this.tr('tray_btn_stop') : this.tr('tray_btn_start'))
  }

  @Builder
  refreshButton() {
    Button() {
      Column() {
        Image($r('app.media.ic_refresh'))
          .width(22)
          .height(22)
          .fillColor($r('app.color.text_primary'))
        Text(this.tr('tray_btn_refresh'))
          .fontSize($r('app.float.font_caption'))
          .fontColor($r('app.color.text_secondary'))
          .fontWeight(FontWeight.Medium)
          .margin({ top: 4 })
          .maxLines(1)
          .textAlign(TextAlign.Center)
      }
      .width('100%')
      .height('100%')
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
    }
    .type(ButtonType.Normal)
    .backgroundColor(Color.Transparent)
    .padding(0)
    .width(92)
    .height(60)
    .borderRadius(12)
    .stateEffect(true)
    .onClick(() => {
      this.manualRefresh();
    })
    .accessibilityGroup(true)
    .accessibilityText(this.tr('tray_btn_refresh'))
  }

  @Builder
  adminButton() {
    Button() {
      Column() {
        Image($r('app.media.ic_sliders'))
          .width(22)
          .height(22)
          .fillColor($r('app.color.text_primary'))
        Text(this.tr('tray_btn_open_admin'))
          .fontSize($r('app.float.font_caption'))
          .fontColor($r('app.color.text_secondary'))
          .fontWeight(FontWeight.Medium)
          .margin({ top: 4 })
          .maxLines(1)
          .textAlign(TextAlign.Center)
      }
      .width('100%')
      .height('100%')
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
    }
    .type(ButtonType.Normal)
    .backgroundColor(Color.Transparent)
    .padding(0)
    .width(92)
    .height(60)
    .borderRadius(12)
    .stateEffect(true)
    .onClick(() => {
      this.openAdmin();
    })
    .accessibilityGroup(true)
    .accessibilityText(this.tr('tray_btn_open_admin'))
  }

  /** 底部局域网地址行：展示本机局域网 IPv4:1900，整行可点击复制 */
  @Builder
  lanRow() {
    Row() {
      Image($r('app.media.ic_server'))
        .width(20)
        .height(20)
        .fillColor($r('app.color.text_primary'))
      Text(this.tr('info_lan_label'))
        .fontSize($r('app.float.font_tray_row'))
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .margin({ left: 10 })
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Blank()
      Text(this.listenLocal ? this.rs('info_lan_local_only') : (this.lanIp !== '' ? this.lanIp + ':' + this.webdavPort.toString() : this.rs('info_lan_unavailable')))
        .fontSize($r('app.float.font_caption'))
        .fontColor((!this.listenLocal && this.lanIp !== '') ? $r('app.color.text_secondary') : $r('app.color.text_tertiary'))
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      if (!this.listenLocal && this.lanIp !== '') {
        Text(this.tr('btn_copy'))
          .fontSize($r('app.float.font_caption'))
          .fontColor($r('app.color.brand_text'))
          .fontWeight(FontWeight.Medium)
          .margin({ left: 8 })
          .maxLines(1)
      }
    }
    .width('100%')
    .height(42)
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      this.copyLan();
    })
    .accessibilityGroup(true)
    .accessibilityText(this.tr('info_lan_label') + ' ' +
      (this.listenLocal ? this.rs('info_lan_local_only') : (this.lanIp !== '' ? this.lanIp + ':' + this.webdavPort.toString() + ' ' : '')) + this.tr('a11y_copy_lan'))
  }

  @Builder
  exitRow() {
    Row() {
      Image($r('app.media.ic_exit'))
        .width(20)
        .height(20)
        .fillColor($r('app.color.status_error'))
      Text(this.tr('tray_dlg_exit_title'))
        .fontSize($r('app.float.font_tray_row'))
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.status_error'))
        .margin({ left: 10 })
        .maxLines(1)
      Blank()
    }
    .width('100%')
    .height(44)
    .alignItems(VerticalAlign.Center)
    .borderRadius(10)
    .onClick(() => {
      this.confirmExit();
    })
    .accessibilityGroup(true)
    .accessibilityText(this.tr('tray_dlg_exit_title'))
  }

  build() {
    Column() {
      // 系统托盘卡片自带标题栏，这里不再重复标题，避免出现两行「云坞Pro」

      // 主信息区：应用图标 + 状态 + 管理页地址 + 更新时间
      Row() {
        Stack({ alignContent: Alignment.TopEnd }) {
          Image($r('app.media.startIcon'))
            .width(124)
            .height(90)
            .objectFit(ImageFit.Cover)
            .borderRadius($r('app.float.radius_tray_tile'))
          Circle()
            .width(12)
            .height(12)
            .fill(this.running ? $r('app.color.status_dot_success') : $r('app.color.status_dot_error'))
            .stroke($r('app.color.card_bg'))
            .strokeWidth(2)
            .margin({ top: 8, right: 8 })
        }
        .width(124)
        .height(90)

        Column() {
          Text(this.running ? this.tr('tray_status_running') : this.tr('tray_status_stopped'))
            .fontSize($r('app.float.font_tray_hero'))
            .fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_primary'))
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Row() {
            Text(this.tr('tray_admin_label'))
              .fontSize($r('app.float.font_caption'))
              .fontColor($r('app.color.text_tertiary'))
              .width(52)
            Text('127.0.0.1:3000')
              .fontSize($r('app.float.font_body'))
              .fontColor(this.running ? $r('app.color.status_success') : $r('app.color.text_tertiary'))
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          .margin({ top: 4 })
          .alignItems(VerticalAlign.Center)
          // WebDAV 回环地址：与管理页地址同列同样式，紧贴其下
          Row() {
            Text(this.tr('tray_webdav_label'))
              .fontSize($r('app.float.font_caption'))
              .fontColor($r('app.color.text_tertiary'))
              .width(52)
            Text('127.0.0.1:' + this.webdavPort.toString())
              .fontSize($r('app.float.font_body'))
              .fontColor(this.running ? $r('app.color.status_success') : $r('app.color.text_tertiary'))
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          .margin({ top: 2 })
          .alignItems(VerticalAlign.Center)
          Text(this.tr('tray_updated_prefix') + this.lastCheck)
            .fontSize($r('app.float.font_caption'))
            .fontColor($r('app.color.text_tertiary'))
            .margin({ top: 4 })
            .maxLines(1)
        }
        .layoutWeight(1)
        .margin({ left: 14 })
        .alignItems(HorizontalAlign.Start)
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      // 三个主操作图标：启动/停止、刷新、打开管理页
      Row() {
        this.startStopButton()
        this.refreshButton()
        this.adminButton()
      }
      .width('100%')
      .justifyContent(FlexAlign.SpaceEvenly)
      .margin({ top: 8 })

      // 底部信息/菜单行：局域网地址（点击复制） + 退出应用（不再使用分割线）
      this.lanRow()
      this.exitRow()

      // 底部不再渲染 infoMsg / errorMsg 提示条：
      // 扩展卡片高度受限，提示条会把「退出应用」行顶出可视区并露出窗口白边。
      // 状态变化通过 2 秒轮询与按钮图标/文案反馈，不再占用额外高度。
    }
    .width('100%')
    .padding({ left: 18, right: 18, top: 2, bottom: 6 })
    // 容器透明，底色与文字颜色统一跟随系统深浅色，避免文字/底色不同步
    .backgroundColor(Color.Transparent)
  }
}
