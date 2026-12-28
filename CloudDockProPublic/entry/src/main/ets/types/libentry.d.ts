declare module 'libentry.so' {
  /** 拉起 node 子进程（固定 --jitless + 沙箱所需环境变量），返回 pid；<=0 表示失败 */
  export const startService: (nodePath: string, scriptPath: string, workDir: string, logPath: string,
    adminPassword: string, sessionSecret: string) => number;
  /** 停止指定 pid 的 node 子进程 */
  export const stopService: (pid: number) => boolean;
  /** 探活（并回收僵尸进程） */
  export const isAlive: (pid: number) => boolean;
  /** 最近一次失败原因 */
  export const getLastError: () => string;
}
