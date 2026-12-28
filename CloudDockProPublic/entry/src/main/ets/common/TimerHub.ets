export type TimerCallback = () => void;

interface TimerSpec {
  kind: string;
  delay: number;
  callback: TimerCallback;
  active: boolean;
  handle: number;
}

/** 定时器收敛：按业务 id 统一管理 interval/timeout，页面隐藏时暂停、恢复时重启 */
export class TimerHub {
  private static timers: Map<string, TimerSpec> = new Map<string, TimerSpec>();

  static startInterval(id: string, delay: number, callback: TimerCallback): void {
    TimerHub.stop(id);
    const spec: TimerSpec = { kind: 'interval', delay: delay, callback: callback, active: true, handle: -1 };
    spec.handle = setInterval(() => {
      callback();
    }, delay);
    TimerHub.timers.set(id, spec);
  }

  static startTimeout(id: string, delay: number, callback: TimerCallback): void {
    TimerHub.stop(id);
    const spec: TimerSpec = { kind: 'timeout', delay: delay, callback: callback, active: true, handle: -1 };
    spec.handle = setTimeout(() => {
      TimerHub.timers.delete(id);
      callback();
    }, delay);
    TimerHub.timers.set(id, spec);
  }

  static pause(id: string): void {
    const spec: TimerSpec | undefined = TimerHub.timers.get(id);
    if (spec === undefined || !spec.active) {
      return;
    }
    if (spec.kind === 'interval') {
      clearInterval(spec.handle);
    } else {
      clearTimeout(spec.handle);
    }
    spec.active = false;
    spec.handle = -1;
  }

  static resume(id: string): void {
    const spec: TimerSpec | undefined = TimerHub.timers.get(id);
    if (spec === undefined || spec.active) {
      return;
    }
    if (spec.kind === 'interval') {
      spec.handle = setInterval(() => {
        spec.callback();
      }, spec.delay);
      spec.active = true;
    } else {
      spec.handle = setTimeout(() => {
        TimerHub.timers.delete(id);
        spec.callback();
      }, spec.delay);
      spec.active = true;
    }
  }

  static stop(id: string): void {
    const spec: TimerSpec | undefined = TimerHub.timers.get(id);
    if (spec === undefined) {
      return;
    }
    if (spec.kind === 'interval') {
      clearInterval(spec.handle);
    } else {
      clearTimeout(spec.handle);
    }
    TimerHub.timers.delete(id);
  }

  static stopAll(): void {
    const ids: string[] = [];
    TimerHub.timers.forEach((spec: TimerSpec, id: string) => {
      ids.push(id);
    });
    for (let i = 0; i < ids.length; i++) {
      TimerHub.stop(ids[i]);
    }
  }

  static has(id: string): boolean {
    return TimerHub.timers.has(id);
  }
}
