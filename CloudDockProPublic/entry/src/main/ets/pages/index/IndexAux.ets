/** 5.0.0 工程底座：Index 页辅助类与参数接口（从 Index.ets 拆出，无组件状态依赖） */
import { common, ConfigurationConstant, EnvironmentCallback, Configuration } from '@kit.AbilityKit';
import { webview } from '@kit.ArkWeb';
import { LangMode, ThemeMode } from '../../common/AppSettings';

/** 监听系统配置变化（深浅色切换），用于「主题=跟随系统」时同步管理页样式 */
export class DarkEnvCallback extends EnvironmentCallback {
  private onDark: (dark: boolean) => void;

  constructor(onDark: (dark: boolean) => void) {
    super();
    this.onDark = onDark;
  }

  onConfigurationUpdated(config: Configuration): void {
    this.onDark(config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK);
  }
}

/** 暴露给管理页 Web 的原生桥：保存/选择 users.json 到本地文件（ArkWeb 不支持 a[download] 直接落盘） */
export class WebdavHostBridge {
  private onSave: (text: string) => void;
  private onPick: () => void;
  private onLanguage: (lang: string) => void;
  private onTokenNotice: (text: string, level: string) => void;
  private onSaveDiagnostics: (text: string) => void;
  private onSaveDownloaded: (path: string, fileName: string) => void;
  private onOpenDownloaded: (path: string, mimeType: string) => void;
  private onOpenUrl: (url: string) => void;

  constructor(onSave: (text: string) => void, onPick: () => void, onLanguage: (lang: string) => void,
    onTokenNotice: (text: string, level: string) => void, onSaveDiagnostics: (text: string) => void,
    onSaveDownloaded: (path: string, fileName: string) => void,
    onOpenDownloaded: (path: string, mimeType: string) => void,
    onOpenUrl: (url: string) => void) {
    this.onSave = onSave;
    this.onPick = onPick;
    this.onLanguage = onLanguage;
    this.onTokenNotice = onTokenNotice;
    this.onSaveDiagnostics = onSaveDiagnostics;
    this.onSaveDownloaded = onSaveDownloaded;
    this.onOpenDownloaded = onOpenDownloaded;
    this.onOpenUrl = onOpenUrl;
  }

  saveConfigFile(text: string): void {
    this.onSave(text);
  }

  saveDiagnosticsFile(text: string): void {
    this.onSaveDiagnostics(text);
  }

  pickConfigFile(): void {
    this.onPick();
  }

  setLanguage(lang: string): void {
    this.onLanguage(lang);
  }

  setTokenNotice(text: string, level: string): void {
    this.onTokenNotice(text, level);
  }

  /** 5.2.0: 把沙箱下载副本保存到用户选择的位置（系统保存面板） */
  saveDownloadedFile(path: string, fileName: string): void {
    this.onSaveDownloaded(path, fileName);
  }

  /** 5.2.0: 以系统应用选择打开沙箱下载副本（fileUri + 临时读授权） */
  openDownloadedFile(path: string, mimeType: string): void {
    this.onOpenDownloaded(path, mimeType);
  }

  /** 6.1.0: 由管理页请求外部浏览器打开上游仓库等 HTTPS 链接 */
  openExternalUrl(url: string): void {
    if (url.startsWith('https://') || url.startsWith('mailto:')) {
      this.onOpenUrl(url);
    }
  }

  /** 6.1.8: 清除华为 OAuth 登录态 Cookie（含父域与常见路径），确保再次获取授权码可切换账号 */
  clearOAuthCookies(): void {
    const adminUrl = 'http://127.0.0.1:3000/';
    let adminCookie = '';
    try {
      adminCookie = webview.WebCookieManager.fetchCookieSync(adminUrl);
    } catch (e) {
      adminCookie = '';
    }
    if (adminCookie.length > 0) {
      // Full wipe removes every cookie including HttpOnly and parent-domain Huawei
      // sign-in cookies, which the 2-arg configCookieSync overload cannot touch.
      try {
        webview.WebCookieManager.clearAllCookiesSync();
      } catch (e) {
        // ignore
      }
      // Restore only the local admin session cookie so /api/oauth/start stays logged in.
      for (const part of adminCookie.split(';')) {
        const idx = part.indexOf('=');
        if (idx > 0) {
          const name = part.substring(0, idx).trim();
          const value = part.substring(idx + 1).trim();
          if (name.length > 0) {
            try {
              webview.WebCookieManager.configCookieSync(
                adminUrl, name + '=' + value + '; Path=/; SameSite=Lax', false, true);
            } catch (e) {
              // ignore
            }
          }
        }
      }
      return;
    }
    // Fallback: expire Huawei-domain cookies with includeHttpOnly=true only.
    const origins = [
      'https://oauth-login.cloud.huawei.com/',
      'https://login.cloud.huawei.com/',
      'https://account.cloud.huawei.com/',
      'https://hwid.cloud.huawei.com/',
      'https://cloud.huawei.com/'
    ];
    const domains = ['', 'Domain=cloud.huawei.com; ', 'Domain=.cloud.huawei.com; '];
    const paths = ['/', '/oauth2', '/oauth2/v3'];
    const expired = '=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; ';
    for (const url of origins) {
      let raw = '';
      try {
        raw = webview.WebCookieManager.fetchCookieSync(url);
      } catch (e) {
        continue;
      }
      const names: string[] = [];
      for (const part of raw.split(';')) {
        const idx = part.indexOf('=');
        if (idx > 0) {
          const name = part.substring(0, idx).trim();
          if (name.length > 0 && names.indexOf(name) < 0) {
            names.push(name);
          }
        }
      }
      for (const name of names) {
        for (const domain of domains) {
          for (const path of paths) {
            try {
              webview.WebCookieManager.configCookieSync(
                url, name + expired + domain + 'Path=' + path, false, true);
            } catch (e) {
              // ignore
            }
          }
        }
      }
    }
  }
}

/** 设置面板分段按钮参数（@Builder 按引用传参，语言切换后按钮文字可即时刷新） */
export interface ThemeButtonParams {
  label: string;
  mode: ThemeMode;
  index: number;
}

export interface LangButtonParams {
  label: string;
  mode: LangMode;
  index: number;
}
