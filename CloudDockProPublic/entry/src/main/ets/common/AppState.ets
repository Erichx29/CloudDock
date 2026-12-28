export type ServiceState = 'stopped' | 'starting' | 'running' | 'stopping' | 'error';

export interface AppStateSnapshot {
  state: ServiceState;
  stageKey: string;
  stageArg: string;
  lastErrorKey: string;
  lastErrorArg: string;
  pid: number;
  startedAt: number;
  runtimeReady: boolean;
  manualStopped: boolean;
}

export type AppStateListener = (snapshot: AppStateSnapshot) => void;

/** 统一应用状态中心：服务生命周期、阶段、错误与托盘/页面共享快照 */
export class AppState {
  private static state: ServiceState = 'stopped';
  private static stageKey: string = 'stage_not_started';
  private static stageArg: string = '';
  private static lastErrorKey: string = '';
  private static lastErrorArg: string = '';
  private static pid: number = 0;
  private static startedAt: number = 0;
  private static runtimeReady: boolean = false;
  private static manualStopped: boolean = false;
  private static seq: number = 0;
  private static listeners: Map<string, AppStateListener> = new Map<string, AppStateListener>();

  static snapshot(): AppStateSnapshot {
    return {
      state: AppState.state,
      stageKey: AppState.stageKey,
      stageArg: AppState.stageArg,
      lastErrorKey: AppState.lastErrorKey,
      lastErrorArg: AppState.lastErrorArg,
      pid: AppState.pid,
      startedAt: AppState.startedAt,
      runtimeReady: AppState.runtimeReady,
      manualStopped: AppState.manualStopped
    };
  }

  static subscribe(callback: AppStateListener): () => void {
    AppState.seq++;
    const id: string = 'state_' + String(AppState.seq);
    AppState.listeners.set(id, callback);
    return (): void => {
      AppState.listeners.delete(id);
    };
  }

  private static emit(): void {
    const snap: AppStateSnapshot = AppState.snapshot();
    AppState.listeners.forEach((callback: AppStateListener, key: string) => {
      try {
        callback(snap);
      } catch (err) {
        // 监听器异常不影响其他订阅者
      }
    });
  }

  static setState(state: ServiceState): void {
    if (AppState.state === state) {
      return;
    }
    AppState.state = state;
    if (state === 'running' && AppState.startedAt === 0) {
      AppState.startedAt = Date.now();
    }
    if (state === 'stopped' || state === 'error') {
      AppState.startedAt = 0;
    }
    AppState.emit();
  }

  static setStage(key: string, arg: string = ''): void {
    AppState.stageKey = key;
    AppState.stageArg = arg;
    AppState.emit();
  }

  static setError(key: string, arg: string = ''): void {
    AppState.lastErrorKey = key;
    AppState.lastErrorArg = arg;
    if (key !== '') {
      AppState.state = 'error';
    }
    AppState.emit();
  }

  static clearError(): void {
    AppState.lastErrorKey = '';
    AppState.lastErrorArg = '';
    AppState.emit();
  }

  static setPid(pid: number): void {
    AppState.pid = pid;
    AppState.emit();
  }

  static setRuntimeReady(ready: boolean): void {
    AppState.runtimeReady = ready;
    AppState.emit();
  }

  static setManualStopped(stopped: boolean): void {
    AppState.manualStopped = stopped;
    AppState.emit();
  }
}
