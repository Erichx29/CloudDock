import { common } from '@kit.AbilityKit';
import { i18n } from '@kit.LocalizationKit';
import { AppSettings, LangMode } from './AppSettings';

/** 语言偏好变更事件：主页面切换语言后通知 EntryAbility 重建托盘文案 */
export const LANG_CHANGED_EVENT_ID: string = 'com.eric.clouddock.pro.private.lang_changed';

/** 应用回到前台事件：EntryAbility.onForeground 发出，页面据此刷新系统状态（如开机自启） */
export const APP_FOREGROUND_EVENT_ID: string = 'com.eric.clouddock.pro.private.app_foreground';

/**
 * 应用内多语言（即时生效，无需重启）。
 *
 * 不依赖 i18n.System.setAppPreferredLanguage：该接口文档明确「冷启动后生效」，
 * 且「跟随系统（default）」在当前进程内不会刷新资源。
 * 这里改为按当前语言偏好构造差异化 ResourceManager（locale 覆盖）即时取串，
 * 主页面、托盘菜单、托盘卡片、管理页均可即时切换，且各进程按同一份偏好各自解析。
 */
export class I18n {
  private static mode: LangMode = 'system';
  private static ctx: common.Context | undefined = undefined;

  /** 冷启动时从 preferences 载入语言偏好，并保存上下文供无参取串使用 */
  static init(ctx: common.Context): void {
    I18n.ctx = ctx;
    I18n.mode = AppSettings.getLanguage(ctx);
  }

  /** 绑定上下文（ServiceManager 等工具类在入口未初始化时兜底） */
  static bind(ctx: common.Context): void {
    I18n.ctx = ctx;
  }

  static setMode(mode: LangMode): void {
    I18n.mode = mode;
  }

  static getMode(): LangMode {
    return I18n.mode;
  }

  /** 按当前语言偏好取串（无参上下文，使用最近一次 init/bind 的上下文） */
  static tr(key: string): string {
    return I18n.t(I18n.ctx, key);
  }

  /** 按当前语言偏好取串并依次替换 %s 占位符（最多两个参数） */
  static tf(key: string, arg0: string, arg1?: string): string {
    let s: string = I18n.tr(key);
    if (s.indexOf('%s') >= 0) {
      s = s.replace('%s', arg0);
    }
    if (arg1 !== undefined && s.indexOf('%s') >= 0) {
      s = s.replace('%s', arg1);
    }
    return s;
  }

  /** 解析实际生效语言：system 时取系统语言（仅支持 zh / en，其它回退中文） */
  static effective(mode?: LangMode): LangMode {
    const m: LangMode = mode !== undefined ? mode : I18n.mode;
    if (m === 'zh' || m === 'en') {
      return m;
    }
    try {
      const sys = i18n.System.getSystemLanguage();
      if (sys.toLowerCase().startsWith('en')) {
        return 'en';
      }
    } catch (err) {
      // 取系统语言失败：按中文处理
    }
    return 'zh';
  }

  private static localeTag(mode?: LangMode): string {
    return I18n.effective(mode) === 'en' ? 'en_US' : 'zh_CN';
  }

  /**
   * 按指定语言偏好取字符串资源。
   * 优先用差异化 ResourceManager（locale 覆盖）解析，失败时回退默认资源管理器。
   */
  static t(ctx: common.Context | undefined, key: string, mode?: LangMode): string {
    const c: common.Context | undefined = ctx !== undefined ? ctx : I18n.ctx;
    if (c === undefined) {
      return '';
    }
    try {
      const rm = c.resourceManager;
      const cfg = rm.getOverrideConfiguration();
      cfg.locale = I18n.localeTag(mode);
      const override = rm.getOverrideResourceManager(cfg);
      return override.getStringByNameSync(key);
    } catch (err) {
      try {
        return c.resourceManager.getStringByNameSync(key);
      } catch (e2) {
        return '';
      }
    }
  }
}
