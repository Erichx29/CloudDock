import { common, ConfigurationConstant } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { i18n } from '@kit.LocalizationKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN = 0x0001;
const TAG = 'AppSettings';
const STORE_NAME = 'webdav_tray_settings';

const KEY_THEME = 'theme';
const KEY_LANGUAGE = 'language';
const KEY_CLOSE_HINT = 'close_hint';
const KEY_STORAGE_MODE = 'storage_mode';

/** 主题偏好：跟随系统 / 浅色 / 深色 */
export type ThemeMode = 'system' | 'light' | 'dark';
/** 语言偏好：跟随系统 / 简体中文 / English */
export type LangMode = 'system' | 'zh' | 'en';
/** 配置存储模式：标准（沙箱 0600 文件）/ HUKS 加密增强（落盘 *.enc，默认关） */
export type StorageMode = 'standard' | 'huks';

/**
 * 应用偏好（外观 / 语言 / 关闭窗口提示）。
 * 使用系统 preferences 持久化；主题通过 ApplicationContext.setColorMode 生效，
 * 语言偏好由 AppSettings 持久化 + I18n 即时解析（不再依赖 setAppPreferredLanguage，无需重启）。
 */
export class AppSettings {
  private static pref: preferences.Preferences | undefined = undefined;

  static init(ctx: common.Context): void {
    if (AppSettings.pref !== undefined) {
      return;
    }
    try {
      AppSettings.pref = preferences.getPreferencesSync(ctx, { name: STORE_NAME });
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'init preferences failed: %{public}s', JSON.stringify(err));
    }
  }

  private static store(ctx: common.Context): preferences.Preferences | undefined {
    AppSettings.init(ctx);
    return AppSettings.pref;
  }

  private static put(ctx: common.Context, key: string, value: preferences.ValueType): void {
    const p = AppSettings.store(ctx);
    if (p === undefined) {
      return;
    }
    try {
      p.putSync(key, value);
      p.flush().catch((err: Error) => {
        hilog.error(DOMAIN, TAG, 'flush failed: %{public}s', err.message);
      });
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'put failed: %{public}s', JSON.stringify(err));
    }
  }

  static getTheme(ctx: common.Context): ThemeMode {
    const p = AppSettings.store(ctx);
    if (p !== undefined) {
      try {
        const v = p.getSync(KEY_THEME, 'system') as string;
        if (v === 'light' || v === 'dark') {
          return v as ThemeMode;
        }
      } catch (err) {
        hilog.error(DOMAIN, TAG, 'getTheme failed: %{public}s', JSON.stringify(err));
      }
    }
    return 'system';
  }

  /** 设置主题偏好并立即生效 */
  static setTheme(ctx: common.Context, mode: ThemeMode): void {
    AppSettings.put(ctx, KEY_THEME, mode);
    AppSettings.applyColorMode(ctx, mode);
  }

  /** 应用主题偏好到应用级配色模式（跟随系统时清除应用覆盖） */
  static applyColorMode(ctx: common.Context, mode?: ThemeMode): void {
    const m: ThemeMode = mode !== undefined ? mode : AppSettings.getTheme(ctx);
    let colorMode: ConfigurationConstant.ColorMode = ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET;
    if (m === 'dark') {
      colorMode = ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
    } else if (m === 'light') {
      colorMode = ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT;
    }
    try {
      ctx.getApplicationContext().setColorMode(colorMode);
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'setColorMode failed: %{public}s', JSON.stringify(err));
    }
  }

  static getLanguage(ctx: common.Context): LangMode {
    const p = AppSettings.store(ctx);
    if (p !== undefined) {
      try {
        const v = p.getSync(KEY_LANGUAGE, 'system') as string;
        if (v === 'zh' || v === 'en') {
          return v as LangMode;
        }
      } catch (err) {
        hilog.error(DOMAIN, TAG, 'getLanguage failed: %{public}s', JSON.stringify(err));
      }
    }
    return 'system';
  }

  /** 设置语言偏好（即时生效由 I18n 负责，无需重启） */
  static setLanguage(ctx: common.Context, lang: LangMode): void {
    AppSettings.put(ctx, KEY_LANGUAGE, lang);
  }

  /** 重置系统级应用偏好语言为跟随系统（兼容 3.0.1 及更早版本设置过的值） */
  static resetLegacyPreferredLanguage(): void {
    try {
      i18n.System.setAppPreferredLanguage('default');
    } catch (err) {
      hilog.warn(DOMAIN, TAG, 'reset app preferred language failed: %{public}s', JSON.stringify(err));
    }
  }

  /** 清除进程内 preferences 缓存并重新读取（跨进程读取最新语言偏好时使用） */
  static reload(ctx: common.Context): void {
    try {
      preferences.removePreferencesFromCacheSync(ctx, { name: STORE_NAME });
    } catch (err) {
      // 未加载过缓存时可能抛错，忽略
    }
    AppSettings.pref = undefined;
    AppSettings.init(ctx);
  }

  static getCloseHint(ctx: common.Context): boolean {
    const p = AppSettings.store(ctx);
    if (p !== undefined) {
      try {
        return p.getSync(KEY_CLOSE_HINT, true) as boolean;
      } catch (err) {
        hilog.error(DOMAIN, TAG, 'getCloseHint failed: %{public}s', JSON.stringify(err));
      }
    }
    return true;
  }

  static setCloseHint(ctx: common.Context, enabled: boolean): void {
    AppSettings.put(ctx, KEY_CLOSE_HINT, enabled);
  }

  /** 6.0.0：配置存储模式（默认 standard；用户可在应用设置中开启 HUKS 加密增强） */
  static getStorageMode(ctx: common.Context): StorageMode {
    const p = AppSettings.store(ctx);
    if (p !== undefined) {
      try {
        const v = p.getSync(KEY_STORAGE_MODE, 'standard') as string;
        if (v === 'huks') {
          return 'huks';
        }
      } catch (err) {
        hilog.error(DOMAIN, TAG, 'getStorageMode failed: %{public}s', JSON.stringify(err));
      }
    }
    return 'standard';
  }

  static setStorageMode(ctx: common.Context, mode: StorageMode): void {
    AppSettings.put(ctx, KEY_STORAGE_MODE, mode === 'huks' ? 'huks' : 'standard');
  }
}
