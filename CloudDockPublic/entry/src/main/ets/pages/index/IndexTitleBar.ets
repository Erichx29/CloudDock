@Component
export struct IndexTitleBar {
  @Prop appTitle: string = '';
  @Prop statusText: string = '';
  @Prop stageText: string = '';
  @Prop starting: boolean = false;
  @Prop running: boolean = false;
  @Prop statusDotColor: ResourceColor = Color.Transparent;
  @Prop statusColor: ResourceColor = Color.Transparent;
  @Prop titleReserve: number = 148;
  @Prop btnStop: string = '';
  @Prop btnStart: string = '';
  @Prop btnStarting: string = '';
  @Prop btnRefresh: string = '';
  @Prop btnSettings: string = '';
  onStop: () => void = (): void => {};
  onStart: () => void = (): void => {};
  onRefresh: () => void = (): void => {};
  onSettings: () => void = (): void => {};
  onMove: () => void = (): void => {};

  build() {
    Row() {
      Row() {
        Image($r('app.media.startIcon'))
          .width(40)
          .height(40)
          .borderRadius(10)
          .margin({ right: 12 })
          .accessibilityLevel('no')
        Column() {
          Text(this.appTitle)
            .fontSize($r('app.float.font_title'))
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Row() {
            Circle()
              .width(8)
              .height(8)
              .fill(this.statusDotColor)
            Text(this.statusText)
              .fontSize($r('app.float.font_caption'))
              .fontColor(this.statusColor)
              .margin({ left: 6 })
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            if (this.starting && this.stageText !== '') {
              Text('· ' + this.stageText)
                .fontSize($r('app.float.font_caption'))
                .fontColor($r('app.color.text_tertiary'))
                .margin({ left: 6 })
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
          }
          .margin({ top: 2 })
          .alignItems(VerticalAlign.Center)
          .accessibilityGroup(true)
          .accessibilityText(this.statusText)
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
      }
      .layoutWeight(1)
      .alignItems(VerticalAlign.Center)
      .onTouch((event: TouchEvent) => {
        if (event.type === TouchType.Down) {
          this.onMove();
        }
      })

      Button(this.running ? this.btnStop : (this.starting ? this.btnStarting : this.btnStart))
        .id('title-service-btn')
        .focusable(true)
        .buttonStyle(ButtonStyleMode.EMPHASIZED)
        .controlSize(ControlSize.NORMAL)
        .fontSize($r('app.float.font_button'))
        .enabled(!this.starting)
        .accessibilityText(this.running ? this.btnStop : (this.starting ? this.btnStarting : this.btnStart))
        .accessibilityDescription(this.running ? this.btnStop : (this.starting ? this.btnStarting : this.btnStart))
        .onClick(() => {
          if (this.running) {
            this.onStop();
          } else {
            this.onStart();
          }
        })
      Button(this.btnRefresh)
        .id('title-refresh-btn')
        .focusable(true)
        .buttonStyle(ButtonStyleMode.NORMAL)
        .controlSize(ControlSize.NORMAL)
        .fontSize($r('app.float.font_button'))
        .margin({ left: 8 })
        .accessibilityText(this.btnRefresh)
        .onClick(() => {
          this.onRefresh();
        })
      Button(this.btnSettings)
        .id('title-settings-btn')
        .focusable(true)
        .buttonStyle(ButtonStyleMode.NORMAL)
        .controlSize(ControlSize.NORMAL)
        .fontSize($r('app.float.font_button'))
        .margin({ left: 8 })
        .accessibilityText(this.btnSettings)
        .accessibilityDescription(this.btnSettings)
        .onClick(() => {
          this.onSettings();
        })
    }
    .width('100%')
    .height(56)
    .padding({ left: 16, right: this.titleReserve, top: 6 })
    .alignItems(VerticalAlign.Center)
  }
}
