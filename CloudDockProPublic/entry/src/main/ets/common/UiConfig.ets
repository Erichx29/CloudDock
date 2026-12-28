/** 4.1.0 集中提示时长/动效常量：避免 6000/8000/2000 等魔法数字散落，后续可升级为设置项 */
export class UiConfig {
  /** 轻量 Toast 时长（ms） */
  static readonly TOAST_SHORT_MS: number = 2000;
  /** 主页信息条默认时长（ms） */
  static readonly INFO_DEFAULT_MS: number = 6000;
  /** 首次引导/重置密码等长提示（ms） */
  static readonly INFO_LONG_MS: number = 8000;
  /** 中等时长提示（ms） */
  static readonly INFO_MEDIUM_MS: number = 5000;
  /** 改密结果提示（ms） */
  static readonly PWD_MSG_MS: number = 5000;
  /** 状态栏卡片操作结果提示（ms） */
  static readonly STATUS_ACTION_MS: number = 8000;
  /** 状态栏卡片短提示（ms） */
  static readonly STATUS_ACTION_SHORT_MS: number = 6000;
  /** 托盘语言补刷延迟（ms） */
  static readonly TRAY_LANG_REFRESH_MS: number = 600;
  /** 管理页导航状态刷新延迟（ms） */
  static readonly WEB_NAV_REFRESH_MS: number = 400;
  /** 动效快速时长（ms，与 Web tokens 对齐） */
  static readonly MOTION_FAST_MS: number = 160;
  /** 动效常规时长（ms，与 Web tokens 对齐） */
  static readonly MOTION_NORMAL_MS: number = 220;
}
