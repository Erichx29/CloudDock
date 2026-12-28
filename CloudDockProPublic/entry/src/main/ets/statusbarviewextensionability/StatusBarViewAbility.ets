import { UIExtensionContentSession, Want } from '@kit.AbilityKit';
import { StatusBarViewExtensionAbility } from '@kit.DeskTopExtensionKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { AppSettings } from '../common/AppSettings';

const DOMAIN = 0x0001;
const TAG = 'StatusBarViewAbility';

export default class StatusBarViewAbility extends StatusBarViewExtensionAbility {
  onCreate(): void {
    hilog.info(DOMAIN, TAG, 'onCreate');
  }

  onSessionCreate(want: Want, session: UIExtensionContentSession): void {
    hilog.info(DOMAIN, TAG, 'onSessionCreate: %{public}s', want.abilityName);
    try {
      // 卡片颜色统一跟随系统深浅色：显式清除扩展进程的应用级配色覆盖（COLOR_MODE_NOT_SET），
      // 不自行设置扩展窗口底色，由系统托盘弹层背景与系统资源色保持一致。
      AppSettings.reload(this.context);
      AppSettings.applyColorMode(this.context, 'system');
      session.loadContent('pages/StatusBarPage');
    } catch (err) {
      hilog.error(DOMAIN, TAG, 'loadContent failed: %{public}s', JSON.stringify(err));
    }
  }

  onForeground(): void {
    hilog.info(DOMAIN, TAG, 'onForeground');
  }

  onBackground(): void {
    hilog.info(DOMAIN, TAG, 'onBackground');
  }

  onSessionDestroy(session: UIExtensionContentSession): void {
    hilog.info(DOMAIN, TAG, 'onSessionDestroy');
  }

  onDestroy(): void {
    hilog.info(DOMAIN, TAG, 'onDestroy');
  }
}
