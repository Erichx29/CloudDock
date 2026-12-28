/**
 * NAPI bridge: spawn / stop / supervise the bundled node runtime (node.so + gui.js).
 *
 * ArkTS -> libentry.so -> fork + execv(node.so, --jitless, gui.js)
 *
 * 铁律（1.0.11 真机验证通过，勿破坏）：
 *  - OPENSSL_armcap=0：规避 OpenSSL ARM 动态 dispatch 的 SIGILL
 *  - UV_USE_IO_URING=0：应用沙箱 seccomp 拦截 io_uring_setup(425)，libuv 初始化事件循环会 SIGSYS(31)
 *  - --jitless：应用沙箱禁止 JIT 可执行内存页，V8 开 JIT 会 Check failed: 12 == errno → SIGTRAP(5)
 *  - node.so 必须保留有效 ELF `.codesign`（entry/build-profile.json5 需 nativeLib.debugSymbol.strip=false）
 *  - 管理员密码 / SESSION_SECRET 由 ArkTS 首次随机生成并落盘，经参数传入（不再硬编码）
 */
#include <napi/native_api.h>
#include <hilog/log.h>
#include <unistd.h>
#include <signal.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <sys/types.h>
#include <errno.h>
#include <cstdlib>
#include <cstring>
#include <string>

#define LOG_DOMAIN 0x0001
#define LOG_TAG "WebdavNative"

static std::string g_lastError;

static std::string GetStringArg(napi_env env, napi_value value) {
    size_t len = 0;
    if (napi_get_value_string_utf8(env, value, nullptr, 0, &len) != napi_ok) {
        return std::string();
    }
    std::string out(len, '\0');
    size_t written = 0;
    napi_get_value_string_utf8(env, value, &out[0], len + 1, &written);
    out.resize(written);
    return out;
}

static napi_value MakeString(napi_env env, const std::string &s) {
    napi_value v = nullptr;
    napi_create_string_utf8(env, s.c_str(), s.size(), &v);
    return v;
}

static napi_value MakeInt(napi_env env, int32_t n) {
    napi_value v = nullptr;
    napi_create_int32(env, n, &v);
    return v;
}

static napi_value MakeBool(napi_env env, bool b) {
    napi_value v = nullptr;
    napi_get_boolean(env, b, &v);
    return v;
}

static void SetLastError(const std::string &msg) {
    g_lastError = msg;
    OH_LOG_ERROR(LOG_APP, "startService: %{public}s", msg.c_str());
}

// startService(nodePath, scriptPath, workDir, logPath, adminPassword, sessionSecret,
//              storageMode, keychainDir, edition) -> pid (<=0 失败)
static napi_value StartService(napi_env env, napi_callback_info info) {
    size_t argc = 9;
    napi_value args[9] = {nullptr};
    napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
    if (argc < 4) {
        SetLastError("startService requires 4 args");
        return MakeInt(env, -1);
    }
    std::string nodePath = GetStringArg(env, args[0]);
    std::string scriptPath = GetStringArg(env, args[1]);
    std::string workDir = GetStringArg(env, args[2]);
    std::string logPath = GetStringArg(env, args[3]);
    std::string adminPassword = (argc >= 5) ? GetStringArg(env, args[4]) : std::string();
    std::string sessionSecret = (argc >= 6) ? GetStringArg(env, args[5]) : std::string();
    std::string storageMode = (argc >= 7) ? GetStringArg(env, args[6]) : std::string();
    std::string keychainDir = (argc >= 8) ? GetStringArg(env, args[7]) : std::string();
    std::string edition = (argc >= 9) ? GetStringArg(env, args[8]) : std::string();

    // 前置检查：路径/可执行位不对时直接给出明确错误，避免 exec 失败后子进程静默退出
    struct stat st;
    if (stat(nodePath.c_str(), &st) != 0) {
        SetLastError("node not found: " + nodePath + " (" + strerror(errno) + ")");
        return MakeInt(env, -1);
    }
    if (access(nodePath.c_str(), X_OK) != 0) {
        chmod(nodePath.c_str(), 0755);
        if (access(nodePath.c_str(), X_OK) != 0) {
            SetLastError("node not executable: " + nodePath + " (" + strerror(errno) + ")");
            return MakeInt(env, -1);
        }
    }
    if (stat(scriptPath.c_str(), &st) != 0) {
        SetLastError("script not found: " + scriptPath + " (" + strerror(errno) + ")");
        return MakeInt(env, -1);
    }
    chmod(scriptPath.c_str(), 0644);

    // 铁律环境变量
    setenv("OPENSSL_armcap", "0", 1);
    setenv("UV_USE_IO_URING", "0", 1);
    setenv("NODE_ENV", "production", 0);
    setenv("PORT", "1900", 1);
    setenv("ADMIN_PORT", "3000", 1);
    setenv("DAEMON", "1", 1);
    // 凭证由 ArkTS 传入（首次启动随机生成并落盘），为空时保留继承值
    if (!adminPassword.empty()) {
        setenv("ADMIN_PASSWORD", adminPassword.c_str(), 1);
    }
    if (!sessionSecret.empty()) {
        setenv("SESSION_SECRET", sessionSecret.c_str(), 1);
    }
    // 6.0.0：HUKS 加密增强（默认 standard）与公开版标记（清空内置凭据 + BYO 默认开）
    if (storageMode == "huks") {
        setenv("CLOUDDOCK_STORAGE_MODE", "huks", 1);
        if (!keychainDir.empty()) {
            setenv("CLOUDDOCK_KEYCHAIN_DIR", keychainDir.c_str(), 1);
        } else {
            unsetenv("CLOUDDOCK_KEYCHAIN_DIR");
        }
    } else {
        unsetenv("CLOUDDOCK_STORAGE_MODE");
        unsetenv("CLOUDDOCK_KEYCHAIN_DIR");
    }
    if (edition == "public") {
        setenv("CLOUDDOCK_PUBLIC_EDITION", "1", 1);
        setenv("CLOUDDOCK_BYO_CREDENTIALS", "1", 1);
    } else {
        unsetenv("CLOUDDOCK_PUBLIC_EDITION");
        unsetenv("CLOUDDOCK_BYO_CREDENTIALS");
    }

    // argv: node --jitless gui.js
    char *argv[4];
    argv[0] = const_cast<char *>(nodePath.c_str());
    argv[1] = const_cast<char *>("--jitless");
    argv[2] = const_cast<char *>(scriptPath.c_str());
    argv[3] = nullptr;

    int logFd = open(logPath.c_str(), O_WRONLY | O_CREAT | O_APPEND, 0644);

    // exec 失败回传管道：子进程 exec 成功后 fd 自动关闭(CLOEXEC)，父进程 read 返回 0；
    // 失败时子进程写入 errno，父进程据此返回明确错误（ENOENT/EACCES/ENOEXEC 等）
    int errPipe[2] = {-1, -1};
    if (pipe(errPipe) != 0) {
        SetLastError(std::string("pipe failed: ") + strerror(errno));
        if (logFd >= 0) {
            close(logFd);
        }
        return MakeInt(env, -1);
    }
    fcntl(errPipe[1], F_SETFD, FD_CLOEXEC);

    pid_t pid = fork();
    if (pid < 0) {
        SetLastError(std::string("fork failed: ") + strerror(errno));
        close(errPipe[0]);
        close(errPipe[1]);
        if (logFd >= 0) {
            close(logFd);
        }
        return MakeInt(env, -1);
    }

    if (pid == 0) {
        // ---- 子进程：只能调用 async-signal-safe 接口 ----
        close(errPipe[0]);
        if (!workDir.empty() && chdir(workDir.c_str()) != 0) {
            int e = errno;
            (void)write(errPipe[1], &e, sizeof(e));
            _exit(126);
        }
        if (logFd >= 0) {
            dup2(logFd, STDOUT_FILENO);
            dup2(logFd, STDERR_FILENO);
            close(logFd);
        }
        execv(nodePath.c_str(), argv);
        int e = errno;
        (void)write(errPipe[1], &e, sizeof(e));
        _exit(127);
    }

    // ---- 父进程 ----
    close(errPipe[1]);
    if (logFd >= 0) {
        close(logFd);
    }

    int childErrno = 0;
    ssize_t n = read(errPipe[0], &childErrno, sizeof(childErrno));
    close(errPipe[0]);
    if (n > 0) {
        int status = 0;
        waitpid(pid, &status, 0);
        SetLastError("exec failed: " + std::string(strerror(childErrno)) + " (errno=" +
                     std::to_string(childErrno) + ") path=" + nodePath);
        return MakeInt(env, -1);
    }

    // exec 成功后 400ms 内若子进程已死，回传退出方式（signal / exit code）
    for (int i = 0; i < 40; i++) {
        int st2 = 0;
        pid_t r = waitpid(pid, &st2, WNOHANG);
        if (r == pid) {
            std::string how;
            if (WIFSIGNALED(st2)) {
                how = "killed by signal " + std::to_string(WTERMSIG(st2));
            } else if (WIFEXITED(st2)) {
                how = "exited with code " + std::to_string(WEXITSTATUS(st2));
            } else {
                how = "terminated status=" + std::to_string(st2);
            }
            SetLastError("child died immediately: " + how);
            return MakeInt(env, -1);
        }
        usleep(10 * 1000);
    }

    g_lastError.clear();
    OH_LOG_INFO(LOG_APP, "node spawned pid=%{public}d (--jitless)", static_cast<int>(pid));
    return MakeInt(env, static_cast<int32_t>(pid));
}

// isAlive(pid) -> boolean（同时回收僵尸进程）
static napi_value IsAlive(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value args[1] = {nullptr};
    napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
    int32_t pid = 0;
    if (argc < 1 || napi_get_value_int32(env, args[0], &pid) != napi_ok || pid <= 0) {
        return MakeBool(env, false);
    }
    int status = 0;
    pid_t r = waitpid(pid, &status, WNOHANG);
    if (r == pid) {
        return MakeBool(env, false);
    }
    if (r < 0 && errno == ECHILD) {
        return MakeBool(env, kill(pid, 0) == 0);
    }
    return MakeBool(env, kill(pid, 0) == 0);
}

// stopService(pid) -> boolean
static napi_value StopService(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value args[1] = {nullptr};
    napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
    int32_t pid = 0;
    if (argc < 1 || napi_get_value_int32(env, args[0], &pid) != napi_ok || pid <= 0) {
        return MakeBool(env, false);
    }
    if (kill(pid, SIGTERM) != 0) {
        return MakeBool(env, true);
    }
    for (int i = 0; i < 30; i++) {
        int status = 0;
        pid_t r = waitpid(pid, &status, WNOHANG);
        if (r == pid) {
            return MakeBool(env, true);
        }
        if (r < 0 && errno == ECHILD) {
            return MakeBool(env, kill(pid, 0) != 0);
        }
        usleep(100 * 1000);
    }
    kill(pid, SIGKILL);
    waitpid(pid, nullptr, WNOHANG);
    return MakeBool(env, true);
}

static napi_value GetLastError(napi_env env, napi_callback_info info) {
    return MakeString(env, g_lastError);
}

static napi_value Init(napi_env env, napi_value exports) {
    OH_LOG_INFO(LOG_APP, "webdav native init");
    napi_property_descriptor desc[] = {
        {"startService", nullptr, StartService, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"stopService", nullptr, StopService, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"isAlive", nullptr, IsAlive, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"getLastError", nullptr, GetLastError, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    napi_define_properties(env, exports, sizeof(desc) / sizeof(desc[0]), desc);
    return exports;
}

static napi_module webdavModule = {
    .nm_version = 1,
    .nm_flags = 0,
    .nm_filename = __FILE__,
    .nm_register_func = Init,
    .nm_modname = "entry",
    .nm_priv = nullptr,
    .reserved = {0},
};

extern "C" __attribute__((constructor)) void RegisterWebdavModule(void) {
    napi_module_register(&webdavModule);
}
