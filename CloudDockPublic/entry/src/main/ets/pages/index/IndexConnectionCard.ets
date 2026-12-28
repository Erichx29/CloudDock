interface IndexInfoCellParams {
  label: string;
  value: string;
  copyValue: string;
  a11y: string;
  tipKey: string;
}

@Component
export struct IndexConnectionCard {
  @Prop webdavLabel: string = '';
  @Prop adminLabel: string = '';
  @Prop lanLabel: string = '';
  @Prop copyLabel: string = '';
  @Prop lanUnavailable: string = '';
  @Prop lanIp: string = '';
  @Prop lanTip: string = '';
  @Prop a11yWebdav: string = '';
  @Prop a11yAdmin: string = '';
  @Prop a11yLanInfo: string = '';
  @Prop a11yCopyLan: string = '';
  @State showLanTip: boolean = false;
  onCopy: (text: string, tipKey: string) => void = (text: string, tipKey: string): void => {};

  @Builder
  infoCell(params: IndexInfoCellParams) {
    Row() {
      Column() {
        Text(params.label)
          .fontSize($r('app.float.font_caption'))
          .fontColor($r('app.color.text_secondary'))
          .maxLines(1)
        Text(params.value)
          .fontSize($r('app.float.font_body'))
          .fontColor($r('app.color.text_primary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .margin({ top: 2 })
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)

      Button(this.copyLabel)
        .buttonStyle(ButtonStyleMode.TEXTUAL)
        .controlSize(ControlSize.SMALL)
        .fontSize($r('app.float.font_caption'))
        .enabled(params.copyValue !== '')
        .accessibilityText(params.a11y)
        .onClick(() => {
          this.onCopy(params.copyValue, params.tipKey);
        })
    }
    .layoutWeight(1)
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  lanCell() {
    Row() {
      Column() {
        Row() {
          Text(this.lanLabel)
            .fontSize($r('app.float.font_caption'))
            .fontColor($r('app.color.text_secondary'))
            .maxLines(1)
          Text('ⓘ')
            .fontSize($r('app.float.font_caption'))
            .fontColor($r('app.color.brand_text'))
            .margin({ left: 4 })
            .accessibilityText(this.a11yLanInfo)
        }
        .bindPopup(this.showLanTip, {
          message: this.lanTip,
          placement: Placement.Bottom,
          enableArrow: true,
          onStateChange: (event: PopupStateChangeParam) => {
            if (!event.isVisible) {
              this.showLanTip = false;
            }
          }
        })
        .onClick(() => {
          this.showLanTip = !this.showLanTip;
        })

        Text(this.lanIp !== '' ? this.lanIp + ':1910' : this.lanUnavailable)
          .fontSize($r('app.float.font_body'))
          .fontColor(this.lanIp !== '' ? $r('app.color.text_primary') : $r('app.color.text_tertiary'))
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .margin({ top: 2 })
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)

      Button(this.copyLabel)
        .buttonStyle(ButtonStyleMode.TEXTUAL)
        .controlSize(ControlSize.SMALL)
        .fontSize($r('app.float.font_caption'))
        .enabled(this.lanIp !== '')
        .accessibilityText(this.a11yCopyLan)
        .onClick(() => {
          this.onCopy('http://' + this.lanIp + ':1910', 'msg_copied_lan');
        })
    }
    .layoutWeight(1)
    .alignItems(VerticalAlign.Center)
  }

  build() {
    Column() {
      Row() {
        this.infoCell({
          label: this.webdavLabel,
          value: '127.0.0.1:1910',
          copyValue: 'http://127.0.0.1:1910',
          a11y: this.a11yWebdav,
          tipKey: 'msg_copied_webdav'
        })
        Divider()
          .vertical(true)
          .height(28)
          .color($r('app.color.divider'))
          .margin({ left: 8, right: 8 })
        this.infoCell({
          label: this.adminLabel,
          value: '127.0.0.1:3010',
          copyValue: 'http://127.0.0.1:3010',
          a11y: this.a11yAdmin,
          tipKey: 'msg_copied_admin'
        })
        Divider()
          .vertical(true)
          .height(28)
          .color($r('app.color.divider'))
          .margin({ left: 8, right: 8 })
        this.lanCell()
      }
      .width('100%')
      .padding({ left: 16, right: 12, top: 8, bottom: 8 })
      .backgroundColor($r('app.color.card_bg'))
      .borderRadius($r('app.float.radius_card'))
      .border({ width: 1, color: $r('app.color.card_border') })
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .padding({ left: 16, right: 16, bottom: 12 })
  }
}
