# 运行时与升级验收

## 分发与协议

水母把连接检测、Codex app-server、Claude Code stream-json、ACP v1 和 MCP 桥接编入同一个 Rust 可执行文件。Pi 继续使用直连 RPC 和随包提供的扩展。开发版、预览包和独立 CLI 都由自己的后台启动对应子命令。协议 7 引入了这次切换，避免新客户端继续复用依赖旧脚本的后台。当前版本见 [`DAEMON_PROTOCOL`](../crates/jelli/src/lib.rs)。已有工作未结束时，沿用旧版的退出保护。

TypeScript 配合 Node.js 可以用异步流和 JSON 表达协议。独立分发还需要为每个支持的平台准备、签名和更新 Node 运行时。

Rust 方案复用后台的工作区请求、权限与持久化逻辑。每轮独立进程隔离工作目录、环境和取消范围。探测和执行共享命令解析、传输及 ACP 握手。代价是要自行维护不同 CLI 的 JSON 字段、权限别名和取消时序。协议测试覆盖这些差异。外部 CLI 不继承后台的 `JELLI_*` 变量。Claude 和 ACP 只拿到单轮私有目录中的套接字，Codex 通过动态工具调用，Pi 扩展沿用本轮凭据。

## 并发与资源不足

默认不限制独立会话数。启动后台前设置 `JELLI_MAX_BACKGROUND_TASKS` 可限制工作区同时运行的后台任务数。只接受正整数，无效值会记入日志并按默认策略运行。修改后需重启后台才能生效，请先等正在执行的任务结束。

派发前先申请执行线程。申请失败时，剩余输入仍在队列中，两秒后重试。内核进程或输出读取线程启动失败时，按未发送处理，不会自动重放可能已经送达的输入。桌面端长轮询失败会直接读取快照，一秒后再轮询，避免仅因等待线程不足而禁用停止和审批。

上限只约束后台任务，不能保证系统仍有可用内存、文件描述符或线程。底层 `tiny_http 0.12` 在没有空闲连接线程时会自行创建线程，创建失败可能使监听线程退出，此时请求尚未到达水母的错误处理逻辑。若释放资源后仍无法连接，请重启后台并核查中断的任务。

## 升级与恢复

- 后台拿到数据目录锁后检查 `pi-profile/models.json` 和 `auth.json`。仅迁移已知登录助手，清理旧的重复登录命令，应用移动后更新已管理的路径。配置写入使用同目录临时文件和原子替换。手工指定的其他登录方式会保留。显式运行 `use-codex-login` 会设置该提供方的模型密钥命令。
- 登录助手读取 `CODEX_HOME/auth.json`，默认在 `~/.codex`，不会把令牌写入 Pi 配置。不要直接在终端运行 `codex-access`，它将令牌交给调用进程。
- 保留原生会话绑定、Codex 旧工具签名、ACP 历史回退和用量记录。握手时可按 ACP 服务端声明使用缓存登录。已发送请求在无法确认结果时保留待核查状态，不自动重发。

## 在 macOS 复验

```sh
./scripts/bundle-preview
./tests/bundle-runtime
```

测试启动两次预览包，使用独立临时目录，检查签名、Python 文件残留、监听进程路径、内核发现和旧配置迁移。`tests/no-python.sb` 禁止客户进程树执行 Python，保留宿主机工具。该方法模拟缺少 Python 的运行环境，无法覆盖完全未安装 Python 的系统镜像差异。

以下命令会使用所选 CLI 已登录的账号，发送三轮测试消息。测试驱动在沙箱外使用 Python，包内后台和内核在沙箱内运行。Pi 测试预置旧登录配置，可用 `TEST_PI_MODEL` 指定已启用的模型。

```sh
export TEST_DAEMON="$PWD/build/Jelli.app/Contents/MacOS/jelli-daemon"
export TEST_SANDBOX="$PWD/tests/no-python.sb"
for kernel in pi codex claude devin; do
  python3 tests/engine_live.py "$kernel" || exit 1
done
```

第一轮生成随机码，第二轮重启后台并要求复述，第三轮检测到流式文本后停止。工具和审批由 `tests/acp.py`、`tests/permission_workspace.py`、`tests/recovery.py` 和 `tests/parallel_tasks.py` 使用受控的本地协议进程验证，避免依赖模型自行决定是否申请权限。
