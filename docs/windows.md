# Windows desktop preview · Windows 桌面预览版

Jelli runs the existing NSH client and Rust daemon natively on Windows x64. These steps use local CLI engines and do not require WSL.

水母沿用 NSH 客户端和 Rust 后台，以下流程使用 Windows x64 本机的 Agent，无需 WSL。

## Build and launch · 构建与启动

Install Git, Python 3.11+, Node.js 22+, stable Rust 1.100+ for MSVC, Visual Studio Build Tools with Desktop development with C++ and a Windows SDK. Sign into Codex CLI and verify a conversation in the same Windows account. Use a short checkout path on a local NTFS volume.

请安装 Git、Python 3.11 及以上、Node.js 22 及以上、Rust stable 1.100 或更新版本（MSVC），以及带有 C++ 桌面开发工具和 Windows SDK 的 Visual Studio Build Tools。先在同一账户下登录 Codex CLI 并完成一次对话。建议使用本机 NTFS 磁盘上的短路径。

```powershell
git clone https://github.com/Rosemary1812/Jelli.git
Set-Location Jelli
python scripts/windows.py prepare
python scripts/windows.py run
```

The first build compiles NSH 0.10.1 and the Windows host. Select Codex, connect it, then name your assistant. Use Ctrl+N for a new assistant, Ctrl+K for search and Shift+Enter for a newline.

首次构建会编译锁定的 NSH 0.10.1 和 Windows 宿主。选中 Codex，验证连接后给助手起名。Ctrl+N 新建助手，Ctrl+K 搜索，Shift+Enter 换行。

| A test conversation with Codex · 测试对话 | Reopened chat and draft · 重启后恢复会话与草稿 |
| --- | --- |
| ![Windows light mode with a live test reply](images/windows-chat.png) | ![Windows dark mode with the same chat and a restored draft](images/windows-restored.png) |

Captured offscreen with a dedicated test workspace and a signed-in Codex CLI.
截图来自隔离的 Windows 离屏宿主。对话使用测试内容，回复来自已登录的 Codex CLI。

Development data defaults to `.local/workspace-data` in the checkout. A portable build defaults to `%LOCALAPPDATA%\Jelli`. For `JELLI_HOME` or `cli --workspace`, use an empty **dedicated data directory** or an existing Jelli workspace. The daemon restricts a new directory to the current user and refuses to change permissions on a nonempty directory with a different access policy. Keep the project directory separate. Back up an existing workspace with all clients and the daemon stopped before upgrading.

开发版默认在仓库的 `.local/workspace-data` 保存数据，便携版默认使用 `%LOCALAPPDATA%\Jelli`。通过 `JELLI_HOME` 或 `cli --workspace` 指定数据目录时，请使用专用空目录或已有的 Jelli 工作区，项目文件另放。后台会将新目录的访问权限限制为当前用户。如果非空目录的权限不符合要求，后台会拒绝启动并保留原权限。升级前先关闭客户端，退出后台，备份整个旧工作区。

Closing the window leaves the daemon running. After all turns finish, use `python scripts/windows.py stop` for development or `.\jelli-daemon.exe rpc daemon_exit` next to a portable executable. Use the same `JELLI_HOME` as at launch.

关闭窗口后后台继续运行。所有任务结束后，开发版用 `python scripts/windows.py stop`，便携版在程序目录执行 `.\jelli-daemon.exe rpc daemon_exit`。退出时沿用启动时的工作区设置。

## Verification · 验证

| Command | Coverage |
| --- | --- |
| `python scripts/windows.py test` | Rust, migration, ACP attachments, messaging, worktrees and recovery · Rust、文档迁移、附件、消息、并行工作树和恢复 |
| `python scripts/windows.py check` | Native declarations and TSX · 原生模块声明和类型检查 |
| `python scripts/windows.py ui-test` | Offscreen Windows host, fixture discovery, rescan and attachment paths · 离屏发现和附件路径，不调用模型 |
| `python scripts/windows.py live-test` | Codex, shortcuts, gallery, chat and draft after restarting both processes · 隔离桌面真实对话、快捷键、图库和冷启动恢复 |
| `python -X utf8 tests/engine_live.py codex` | Real chat, restart, recall, interruption and follow-up · 真实对话、重启恢复、停止和继续 |
| `python scripts/windows.py package` | Test the packaged daemon and create the unsigned portable archive, `build/windows/Jelli-Windows.zip` · 未签名便携版 |

The two live checks require a signed-in CLI, send test prompts and use account quota. They are excluded from CI. The unsigned portable build requires the Microsoft Visual C++ x64 runtime (`VCRUNTIME140.dll` and `VCRUNTIME140_1.dll`). Windows may show an unknown publisher warning. Extract the complete portable directory before opening `Jelli.exe`. Keep `jelli-daemon.exe`, `nsh` and `resources` beside it.

两项真实对话测试需要已登录的 CLI，会发送测试消息并消耗账户额度，CI 不执行。未签名的便携版依赖 Microsoft Visual C++ x64 运行库（`VCRUNTIME140.dll` 和 `VCRUNTIME140_1.dll`），Windows 可能提示发布者未知。请完整解压，再打开 `Jelli.exe`，保留同级的后台程序、`nsh` 和 `resources`。

## Compatibility · 兼容范围

- Discovery checks absolute PATH entries in order, then the user npm and local bin folders. It recognizes `.exe`, `.cmd` and `.bat`. Set `JELLI_CODEX` to an absolute executable path for an explicit selection. Desktop launches inherit a simple Windows loopback proxy when no proxy environment variables are present. For PAC, per-protocol proxies or CLI-only testing, set the proxy environment explicitly and exclude localhost.
- 搜索按 PATH 顺序进行，随后检查用户 npm 和本地 bin 目录。支持 `.exe`、`.cmd` 和 `.bat`，可用 `JELLI_CODEX` 指定绝对路径。未设置代理环境变量时，桌面端兼容 Windows 的单一本地回环代理。使用自动代理脚本、分协议代理或单独测试 CLI 时，可显式设置代理环境变量并排除本机回环地址。
- Images use the existing gallery. Common documents open with the default viewer. Other types are revealed in Explorer. Reminder results remain in chat without macOS system notifications. For interactive GenUI, read the text in chat. The Windows client does not run embedded page scripts until equivalent web isolation is available.
- 图片沿用内置预览，常用文档用默认应用打开，其余类型在资源管理器中定位。提醒结果仍写入聊天，暂不推送系统通知。遇到交互式 GenUI 时，请查看聊天中的文字内容。Windows 版暂不运行内嵌页面脚本，待具备等效的隔离机制后再支持页面交互。
