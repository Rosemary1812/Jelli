# Run Jelli from source

[Windows native build and tests · Windows 原生构建与测试](windows.md)

[English](../README.md) · [简体中文](../README.zh-CN.md)

On macOS, install Git, Node.js and stable Rust 1.97 or newer. Run one conversation in your preferred agent CLI to verify its configuration.

在 macOS 上安装 Git、Node.js 和 Rust stable 1.97 或更高版本。先在终端用选定的 Agent 程序完成一次对话。

> [!IMPORTANT]
> **Upgrading?** Wait for tasks to finish, quit all clients, then run `./scripts/personal rpc daemon_exit` in the old checkout with the original workspace environment. Verify the daemon has stopped and back up the entire data directory before launching. Startup can migrate the database. To roll back, use a copy of the pre-upgrade backup.
>
> **已有工作区？** 首次启动可能迁移数据库。请先按[升级指南](guide.md#升级与开发环境)退出后台，备份整个数据目录。

## First build · 首次构建

Use a fresh checkout. The commands below build the pinned NSH 0.10.1 CLI, then start the Rust daemon and native app.

在新目录中执行以下命令，构建固定版本的 NSH 0.10.1 CLI，再启动 Rust 后台和原生客户端。

```bash
git clone https://github.com/Rosemary1812/Jelli.git
cd Jelli
source ./scripts/rust-env
git clone --filter=blob:none --no-checkout https://github.com/longbridge/nsh.git toolchain/nsh
git -C toolchain/nsh checkout --detach b799cb02bf7b01ffec81b2d2df6b42fee56f9b74
(cd toolchain/nsh && RUSTUP_TOOLCHAIN=stable cargo build --locked -p nsh-cli)
./scripts/dev run
```

## Next launch · 再次启动

Run `./scripts/dev run` from the repository root. Development data lives in `.local/workspace-data` unless you set `JELLI_HOME`. Closing the window leaves the daemon running. To exit an idle daemon, run `./scripts/dev rpc daemon_exit` with the same workspace settings.

在仓库根目录运行 `./scripts/dev run`。开发数据默认保存在 `.local/workspace-data`，可通过 `JELLI_HOME` 指定目录。关闭窗口后后台仍会工作。用同一工作区配置运行 `./scripts/dev rpc daemon_exit` 可退出空闲后台。

[开发环境与兼容性](guide.md#升级与开发环境) · [验证](guide.md#验证)

## Desktop harness

```bash
./scripts/dev harness --list
./scripts/dev harness 三个审批
./scripts/dev harness --headless 会话
./scripts/dev shots 三个审批 会话
```

在 macOS 用正式的 `App.tsx`、原生模块和后台运行示例。首次启动构建开发宿主和后台，之后修改 TSX 会自动热更新。引擎脚本、Rust 或窗口配置有变动时重启命令。测试壳始终离屏运行，可用 Ctrl+C 退出。每次运行使用临时 HOME、工作区和独立应用 ID，退出即清理。临时项目移除了剪贴板、系统选择器、外链和音频授权。

普通场景用本地 ACP 引擎。正在回复通过 Pi 协议发送一段正文后保持运行，会话恢复使用 Codex 协议模拟写入冲突。审批断线在客户端读到审批后临时移走测试后台的 endpoint.json，保持断线 6.5 秒以覆盖一次长轮询后恢复，由正式客户端自动重连。场景准备走真实 RPC，不需要模型账号。工具只隔离测试数据，不是系统沙箱。

同一仓库的 Git worktree 共用 `$(git rev-parse --git-common-dir)/jelli-harness`。按 Rust 源码、锁文件、嵌入资源、NSH、编译工具与配置区分版本。匹配时直接读取同一对只读可执行文件。未命中时持锁构建，成功后整目录发布。不同目录各自保留 Cargo 中间产物。前端工作树可设置 `NSH_BIN` 指向同一 CLI，即使没有本地 `toolchain/nsh` 也能使用固定版本的干净缓存。首次构建或 Rust 改动仍须按上节准备 NSH 源码。

Run the macOS desktop entry and daemon with a temporary workspace and scripted engines. Linked worktrees share matching binaries, never sessions. Use the same `NSH_BIN` in each tree. Use `--preview` only for the old in-memory UI preview. The developer tools simulation window remains a preview. The harness runs offscreen even without an explicit flag. Its temporary manifest omits clipboard, picker, external URL and audio grants. A normal manual terminal launch with `./scripts/dev run` remains visible.

### macOS isolation

`scripts/nsh-isolated "$NSH_BIN" test app/ParallelTasks.test.tsx --target macos` illustrates the launcher. Use `python3 tests/parallel_ui.py` for the prepared fixture. The launcher forces headless mode and rejects foreground, display, port takeover and attachment options. For navigation use `./scripts/ci-smoke` with a built daemon. Only GitHub-hosted macOS CI can run `tests/bundle-runtime`.

The native Jelli development host rejects visible NSH tests even when scripts are bypassed. Set `JELLI_AUTOMATION=1` in other automation environments. A background bundle on a dedicated display needs its own data directory and a matching display name and app ID. Recheck screen ownership throughout the run. External apps, other NSH builds, old worktrees and arbitrary scripts are outside this guard. Use a separate VM for tests requiring system input, permissions or audio.

## Browser preview

With Node.js 20 or newer, run these commands from the repository root. Open `dist/chat.html` inside `examples/preview` in your browser. The 16 scenes use Chinese sample data and simulate interactions locally. They do not start the daemon or contact a model.

使用 Node.js 20 或更高版本，在仓库根目录执行以下命令。用浏览器打开 `examples/preview/dist/chat.html`。全部 16 个场景均使用中文示例数据，交互在浏览器内模拟。详见[预览说明](../examples/preview/README.md)。

```sh
cd examples/preview
npm ci
npm run build
```

## Measure a layout / 离屏布局测量

复用上面的 macOS 工具链和隔离后台。默认用「请示频道」示例数据，分别采集中文浅色、深色的同一状态。仅测量时无需 Node 或外部 Skill。

```sh
./scripts/dev measure
./scripts/dev measure --width 640 --height 780 --engine "$DESIGN_AUDIT/scripts/audit.mjs"
python3 tests/test_layout_probe.py
```

Set `DESIGN_AUDIT` to the design-audit skill directory for optional Node checks. The final line names a fresh `.local/layout/` directory. Each theme has a viewport PNG and a JSON snapshot in logical points, with the origin at top left. The engine adds a report and SVG per theme. The capture rejects moving boxes, missing roles and incorrect 1×/2× dimensions. Boxes do not measure glyph baselines or occlusion.

新增场景时复制 [sidebar-layout.json](../scripts/sidebar-layout.json)，传入 `--spec <文件>`。使用已有测试壳的 scene、等待条件 ready 和唯一的角色选择器 selectors。限定在场景稳定的初始状态，动态 ID 或需要交互的状态应先补充定位或操作步骤。采集到的每个角色都是必需的，缺失属于采集失败。用真实屏幕截图核对标尺位置。

先说明哪些元素需要一起阅读，再选约束。频道的 # 和标题构成入口，助手的头像、名称和预览构成会话。两类标题的横向起点可以不同，默认只检查各自内部的关系。仅凭坐标差不能判断是否需要改版。

规则沿 axis 计算 b 的 to 锚点减去 a 的 from 锚点，start、center、end 分别代表起点、中点和终点。默认规则均为 candidate，偏差只供评估。项目确认设计目标后才改为 approved，超出 tolerance 时引擎返回 1。省略引擎只采集，不代表规则通过。校准时在隔离副本里将频道图标右侧间距增加 4，比较图标末端到标题起点的读数，恢复后再测另一个窗口宽度。不要改写基准来消除失败。
