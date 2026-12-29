# 云坞公开版（CloudDock Public）for HarmonyOS

> 版本 `6.1.10 / 6001010` ｜ 协议 **GNU AGPL-3.0** ｜ 自建凭据（BYO）

云坞公开版是一款运行在 **HarmonyOS 电脑**上的华为云盘 WebDAV 客户端，属于云坞系列的**轻量基础形态**。它把你自己的华为云盘映射为本机 WebDAV 服务，让文件管理器、剪辑软件、阅读器等支持 WebDAV 的应用直接访问云盘文件，同时提供简洁的本机管理页面，用于账号管理、配置导入导出与托盘常驻操作。

它只在你的电脑上运行，**不设自建服务器、不托管也不转存你的文件**，账号授权与配置仅保存在设备本机；主动使用「下载 / 预览 / 用其他应用打开」时，文件会在本机沙箱 `downloads/` 临时暂存，最长 24 小时后自动清理。

- **产品定位**：专注把华为云盘稳定地映射成本机 WebDAV 服务，界面简洁轻量，适合只需要「挂载 + 账号管理 + 配置备份」的用户；需要目录浏览、在线预览、下载、搜索收藏、回收站等增强功能时，请选择 [云坞Pro公开版](../CloudDockProPublic/README.md)。
- **凭据模式**：无内置凭据，BYO 默认开启，由你填写自己在华为 AGC 创建的应用凭据。
- **默认端口**：WebDAV `1910`（局域网可访问） · 管理后台 `3010`（仅本机访问）。
- **安全提示**：管理后台初始密码为 `admin123`，首次使用请立即修改；WebDAV 默认允许局域网访问，建议仅在可信网络中使用。

---

## 目录

- [核心功能](#核心功能)
- [快速开始](#快速开始)
- [从外到内的使用引导](#从外到内的使用引导)
- [应用运行原理](#应用运行原理)
- [构建说明](#构建说明)
- [目录结构](#目录结构)
- [开源许可与致谢](#开源许可与致谢)
- [项目地址](#项目地址)

---

## 核心功能

- **WebDAV 服务映射**：把华为云盘挂载为本机 WebDAV 服务，支持标准 WebDAV 客户端挂载与读写；
- **账号管理**：获取华为授权码一键填入、刷新授权、删除账号（不会删除云盘文件）；
- **管理后台**：登录与密码策略、首次使用引导、忘记密码兜底重置、中英文切换、深浅色主题；
- **配置管理**：导出 / 复制 / 校验 / 导入配置，导入前自动备份、支持历史备份恢复；
- **可选本机加密**：使用系统密钥库加密本机配置，开启或关闭时自动迁移并延续账号状态；
- **托盘常驻**：状态栏卡片与快捷菜单，关闭主窗口仅最小化到托盘，右键托盘图标退出；
- **开源与关于**：应用「设置 → 关于」与管理页「高级与关于 → 关于」提供完整开源代码许可、致谢与项目地址。

> 与云坞Pro公开版的功能差异见 [功能与版本说明](docs/功能与版本说明.md)，或参见 [仓库总 README](../README.md)。

---

## 快速开始

1. **准备自建凭据**：在华为 AGC 创建应用、启用云空间/云盘服务，配置回调地址 `http://127.0.0.1:53682/`（须与 AGC 登记一致），取得 Client ID 与 Client Secret。
2. **安装并首次启动**：打开应用，按首次使用引导选择「保留默认密码进入」或「设置自己的密码」。
3. **填写凭据**：点击「启动」打开管理页，输入管理密码登录，在「自建应用凭据（BYO）」中填入 Client ID 与 Client Secret 并保存。
4. **添加账号**：在「添加账号」中点击「获取授权码」登录华为账号，授权码自动填入；再填写用于 WebDAV 登录的用户名和密码（与华为账号密码相互独立）并提交。
5. **挂载 WebDAV**：在文件管理器或支持 WebDAV 的客户端中填写服务器地址 `http://127.0.0.1:1910`（局域网其他设备可用应用显示的局域网地址），以及上一步设置的用户名和密码。

更完整的功能引导见 [使用说明](docs/使用说明.md)。

---

## 从外到内的使用引导

本分支的界面由外到内分为「托盘与状态栏卡片 → 原生设置面板 → 本机管理页」三层，各功能模块的详细操作步骤见 [使用说明](docs/使用说明.md)：

| 层级 | 入口 | 主要模块 |
|---|---|---|
| 外层 · 托盘 | 状态栏图标 / 右键菜单 | 启动/停止服务、打开管理页、退出应用、关闭窗口最小化到托盘 |
| 中层 · 原生设置 | 应用「设置」 | 外观主题、语言、开机自启、密码策略、高级安全（配置加密）、关于（许可/致谢/项目地址） |
| 内层 · 管理页 | 浏览器打开本机管理地址 | 添加账号、账号管理、配置管理、自建应用凭据（BYO）、高级与关于（配置备份、存储模式、许可/致谢/项目地址） |

---

## 应用运行原理

云坞公开版走的是一条**精简、专用的本机链路**：ArkTS 托盘壳负责启动与守护，内置 Node.js 运行时同时跑 WebDAV 服务与本机管理页，所有文件请求实时转换为你自己的华为云盘 Drive API 调用；不设云端中转，文件内容始终留在华为云盘。

### 分层架构

```mermaid
flowchart TB
    subgraph use["① 使用方"]
        tray["托盘与状态栏卡片<br/>启动 / 停止 / 原生设置"]
        browser["本机管理页<br/>127.0.0.1:3010"]
        dav["WebDAV 客户端<br/>文件管理器 / 剪辑软件 / 同步工具"]
    end

    subgraph app["② HarmonyOS 本机沙箱"]
        ark["ArkTS 托盘壳<br/>ServiceManager · 运行资产解压 · 端口探活与守护"]
        sec["可选 HUKS 加密层<br/>HuksKeyService / KeychainBridge"]
        napi["NAPI 桥接 libentry.so<br/>fork + execv"]
        node["Node.js 子进程 node.so --jitless gui.js<br/>lib/webdav-server.js · lib/drive-fs.js<br/>lib/admin.js · lib/huawei.js · lib/credentials.js"]
        store["沙箱存储<br/>users.json / .enc · 配置备份<br/>oauth-credentials.json · .webdav_secrets.json"]
        ark <-->|"密钥服务与 .kbc 文件桥"| sec
        ark -->|"启动参数"| napi
        napi -->|"拉起守护"| node
        sec <-->|"加解密请求"| node
        node <--> store
    end

    subgraph huawei["③ 华为云端"]
        oauth["OAuth 2.0 授权与令牌刷新"]
        drive["华为云盘 Drive API"]
    end

    tray --> ark
    browser -->|"HTTP 管理请求"| node
    dav -->|"HTTP WebDAV · 端口 1910"| node
    node -->|"授权码换 token / 刷新"| oauth
    node -->|"目录 / 上传 / 下载"| drive
    oauth -.->|"回环回调 127.0.0.1:53682"| node
```

### 启动与守护

1. 首次启动把 `rawfile/webdav.zip` 异步解压到沙箱；随后读取或初始化本机管理密码与会话密钥（`.webdav_secrets.json`）。
2. `ServiceManager` 经 `ProcessLauncher` 调用 `libentry.so` 的 `startService`，以 `fork + execv` 拉起 `node.so --jitless gui.js`（`--jitless` 为 HarmonyOS 沙箱要求）。
3. `gui.js` 加载配置（v1 自动迁移到 v2），同时启动 WebDAV（`1910`）与管理后台（`3010`），并刷新各账号令牌；原生层轮询端口就绪后进入探活，子进程异常退出时自动重启。
4. 关闭主窗口仅最小化到托盘，服务继续在后台运行；右键托盘图标退出才会停止服务。

### 请求与授权链路

- **WebDAV 读写**：客户端以 Basic 用户名 / 密码访问 `http://127.0.0.1:1910` → `webdav-server.js` 校验账号 → `drive-fs.js` 通过本机路径缓存把 WebDAV 路径映射为云盘 `file_id` → `huawei.js` 调用华为 Drive API 完成列目录、下载或分片上传（单片最大 5MB），并把标准 WebDAV 响应返回客户端。文件内容流式传输，不常驻本机。
- **BYO 授权**：管理页填写你自己的 AGC 应用凭据后，点击「获取授权码」生成一次性随机 `state` → 打开华为授权页 → 回调本机回环 `127.0.0.1:53682` 并校验 `state` → 授权码自动填入并换取 `access_token` / `refresh_token`，过期自动续期。删除账号只清除本机配置，不删除云盘文件。
- **配置与可选加密**：账号配置与自建凭据默认以 `0600` 权限存于沙箱；可在原生「设置 → 高级安全 → 配置加密」开启系统密钥库加密，加解密由 ArkTS 主进程持有密钥、Node 子进程经沙箱文件桥调用，配置及备份以 `.enc` 落盘，切换时自动迁移并延续账号状态。**导出 / 复制 / 导入配置始终为明文 JSON**，便于备份与迁移。

### 网络边界

| 端口 / 地址 | 服务 | 监听范围 |
|---|---|---|
| `1910` | WebDAV 服务 | 默认允许局域网访问 |
| `3010` | 本机管理后台 | 仅本机 |
| `127.0.0.1:53682` | OAuth 本机回环回调 | 仅本机 |

---

## 构建说明

本仓库为可独立构建的 HarmonyOS（ArkTS + NAPI C++）工程，直接用 DevEco Studio 打开本目录，配置 HarmonyOS SDK 与自己的签名材料后即可编译生成 HAP。

WebDAV 服务与本机管理后台的全部运行依赖（含 74 个第三方 npm 包）已随构建资产 `entry/src/main/resources/rawfile/webdav.zip` 一并打包提供，内置 Node.js 运行时 `entry/libs/arm64-v8a/node.so` 也随仓库提供，因此**无需单独安装 node_modules 或搭建 Node.js 环境**即可编译出可正常运行的 HAP。`webdav-src/` 为对应的后台源码。若需修改后台逻辑，可在 `webdav-src/` 下执行 `npm install`（依赖版本由 `package.json` 与 `package-lock.json` 锁定），再运行 `python3 tools/pack_webdav.py` 重新生成 `webdav.zip`，最后用 DevEco Studio 编译即可。构建配置可参考 `build-profile.template.json5` 填写自己的签名材料；`entry/build-profile.json5` 已随仓库提供（含保留原生库符号的必要配置）。

> 工程内不含任何真实 OAuth Client Secret 或账号凭据；`webdav-src/lib/credentials.js` 的 `BUILTIN` 为空。内置运行时的许可声明见 `OPEN_SOURCE_NOTICE.txt`。

---

## 目录结构

| 路径 | 说明 |
|---|---|
| `entry/src/main/ets/` | ArkTS 托盘壳、设置面板、HUKS 迁移、服务管理 |
| `entry/src/main/cpp/` | NAPI C++ 子进程拉起内置 Node 运行时 |
| `entry/src/main/resources/rawfile/` | WebDAV 运行资产 `webdav.zip`、完整开源许可声明 `OPEN_SOURCE_NOTICE.txt` |
| `webdav-src/` | WebDAV 服务与 Web 管理后台（衍生自上游） |
| `docs/` | 使用说明、功能与版本说明、开源许可与致谢 |
| `LICENSE` / `NOTICE` | AGPL-3.0 全文与上游来源/修改声明 |

---

## 开源许可与致谢

本项目版权所有：Copyright (c) 2026 何弘熙/Eric。本项目基于 [RzdPai/Huawei_Cloud_Webdav](https://github.com/RzdPai/Huawei_Cloud_Webdav)（AGPL-3.0）修改而来，整体以 **GNU AGPL-3.0** 开源。完整条款见 [LICENSE](LICENSE)，上游来源、修改说明、对应源码与第三方依赖声明见 [NOTICE](NOTICE) 与 [开源许可与致谢](docs/开源许可与致谢.md)。应用与后端「关于 → 开源代码许可」可滚动查看完整许可声明并一键复制。

感谢上游项目及 `express`、`webdav-server` 等依赖库作者；点击「关于 → 致谢」可通过外部浏览器前往上游仓库。

## 项目地址

- GitHub（主站）：https://github.com/Erichx29/CloudDock
- Gitee（镜像）：https://gitee.com/Erichx29/CloudDock
- GitCode（镜像）：https://gitcode.com/Eric_0129/CloudDock
