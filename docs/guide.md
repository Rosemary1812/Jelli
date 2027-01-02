# Jelli 使用指南

[返回首页](../README.zh-CN.md) · [升级与开发环境](#升级与开发环境) · [内核与登录](#内核与登录) · [验证](#验证) · [命令行和定时任务](#命令行和定时任务)

## 工作空间

要在手机上接着聊，先在「设置 → 实验性功能」开启 Telegram，再打开「设置 → Telegram」，按[手机接续指南](telegram.md)配对。默认话题连主助手，其他话题直达对应助手原有的会话。

首次打开时，选择并连接本机的 Agent 程序，给第一个助手起名，再开始对话。你可以说“建一个叫鳐鱼的设计 Agent，让它列出检查相册动效的三项工作”，也可以从侧栏打开鳐鱼，直接补充要求。点击顶部名字编辑身份；点击海洋吉祥物查看定时任务和资料库。聊天里的任务卡片只显示执行者、任务名称和状态。原来使用 Wuu 的助手会保留名字、对话、记忆和事项。打开该助手并连接你选择的替代内核后，即可继续。

新建 Agent 或点击聊天顶部的名字，在「形象」旁选择「上传图片」。支持 20 MB 以内的 PNG、JPEG 和 WebP。拖动、缩放后点击「使用照片」，保存后即可删除原图。头像副本保存在本地工作区，不会作为聊天附件发送。重新选择海洋生物并保存可恢复内置形象。

侧栏可以收起为头像栏，工作中的 Agent 会显示对应动效。自定义头像空闲时静止，思考时轻轻左右倾斜，回复时轻跳，后台工作时缓慢浮动，需要确认时歪头放大，出错时短暂摇晃。系统开启「减弱动态效果」时保持静止。

点击侧栏的加号或按 `⌘N` 新建 Agent。点击侧栏的“搜索工作区”或按 `⌘K`，可以跨 Agent 搜索历史消息、事项标题和目标，以及聊天附件的文件名。文件内容不参与搜索。留空时只显示 Agent，输入名称、当前活动或最近一条消息摘要中的文字也能找到对应的 Agent。用方向键选择结果，按 Enter 打开，按 Esc 关闭搜索。聊天草稿会保留。

在「设置 → 通用 → 新建 Agent 的默认权限」选择「需要确认」（初始值）、「自动审批」或「完全访问」。侧栏、命令行和 Agent 代建默认使用此设置。代建时可通过 `agent_create.permission` 单独指定 `ask`、`auto` 或 `full`，只对新身份生效，不改变全局设置、已有 Agent 或临时后台任务。代建时，只有发起方当前回合实际拥有完全访问权限才可免批，其余情况需要你本人确认。

### 让同一个 Agent 同时处理几件事

在聊天里说“把检查引擎配置和核对设计稿分成两个独立后台任务”。Agent 可以调用两次 `task_start`，省略 `target_id` 就由它自己执行；给其他 Agent 委派时继续传对方的 ID。从聊天消息、输入框上方的进行中事项或工作区搜索打开任务，可以补充要求、停止该项或查看执行目录和回报。点击头像可查看定时任务和资料库。

跨会话开发可从主对话用 `task_start` 指定 `development_key`（例如仓库名和 issue 编号）。同一发起者重复登记同一标识时会收到原事项编号，已停止的工作不会自动恢复。执行者用 `task_checkpoint` 覆盖进度摘要，委托方和执行会话通过 `task_read` 查看最近的提交、PR、验证与后续步骤。切换主会话不打断后台工作，任务回报会唤醒委托方验收。后台进程意外退出时，已经发出但结果未知的操作仍须先核查。

独立会话可以并行执行，默认没有固定的并发上限。资源有限时，可在启动后台前将环境变量 `JELLI_MAX_BACKGROUND_TASKS` 设为正整数，限制整个工作区同时运行的后台任务数。等待审批的任务仍占用名额，普通对话不占用。排队的任务可以单独停止。若系统无法创建执行线程，尚未派发的输入保留在队列中，后台会自动重试。同一会话内的消息仍按顺序处理。并发数不会随可用内存自动调整，建议在资源有限的机器上主动设置上限。

有提交的 Git 工作树根目录默认从派发时的 HEAD 建立独立工作树，未提交的修改只在原目录。可通过 `task_start.worktree` 指定原目录或同仓库已有工作树的绝对路径。不同 Agent 可以在同一目录或父子目录中并行工作。若要同时修改同一文件，建议使用独立工作树。工作树保留供查看成果和继续同一事项。重启后仅继续尚未发送的输入，已经发出且没有确定结果的事项显示“需要核查”。

### 查看 Agent 私信

发出私信时不显示提示。在收信方的主聊天中点击「消息来自」旁的名字，可以查看这两位 Agent 跨事项的只读往来。点击顶部任一名字进入对应的主聊天，按 Esc 或点击「关闭对话」返回。用户可以查看私信内容，私信不会出现在侧栏预览和工作区搜索中。

独立私信回合的普通回复记入双方往来，发送方可用 `agent_message_status` 查询回复。需要同时向用户汇报时调用 `message_user`。用户对话或事项收到即时补充时，原有回复对象不变。旧记录只折叠能辨认发送者的无事项私信，收件人不明确的回复保留原位。

### 排查点击没反应

在「设置 → 实验性功能 → 响应诊断」查看记录。也可以在开发者工具里打开同一页。点击「刷新记录」读取最新 500 条，按时间倒序显示。「只看异常和慢操作」筛选异常、被拦截的操作和耗时至少 250 毫秒的记录。界面打不开时也可以直接运行以下命令，不需要后台连接。

```sh
./scripts/diagnose-clicks
./scripts/diagnose-clicks --workspace .local/workspace-data --since 2026-12-22T15:20:00 --limit 100
```

默认读取打包客户端工作区，也支持 `JELLI_HOME` 和 `PERSONAL_HOME`。时间默认按本地时区解释，支持 `--until` 和 `--pid`。先按时间和进程找一次点击，再按同一进程内的请求编号核对耗时。多个请求可能并发，相邻记录不一定由同一次操作触发。

| 记录 | 可以确认的事实 |
| --- | --- |
| `mouseDown` / `mouseUp` | macOS 应用本地事件监视器收到了按下或松开，耗时从事件时间戳算起。时间戳缺失、晚于当前时间或相差超过一分钟时记为 untimed。没有这条记录也可能是辅助功能触发、事件未送达或记录不全。 |
| `mainStall` / `mainRecovered` | 主队列探测至少 1 秒未获响应，恢复时记录总等待。点击会唤醒探测，空闲时每 5 秒检查一次。 |
| `availability` / `replyAvailability` | 发送或回复按钮的状态。refresh、permission、sending、loading、empty 分别表示等待窗口刷新、更新权限、发送中、导入中和输入为空。 |
| `press` / `return` / `blocked` / `throw` | 已埋点的操作进入、同步返回、被条件拦截或同步抛错。未覆盖的控件和禁用按钮可能只有系统事件。 |
| `connect` / `connected` / `sent` / `received` / `done` / `error` | 本地请求依次到达的阶段，耗时从请求开始累计。sent 后无 received 表示没有记录到响应。长轮询和运行监视读取只记失败。 |
| `daemon` | 后台从收到请求到准备响应的耗时，包含在等待时间内。旧后台不提供此项。 |
| `state` / `frame` / `windowUpdate` | 状态应用、下一次 NSH 帧回调和同一窗口下一次 AppKit 更新。它们无法证明像素已显示。 |

本机响应记录独立于运行监视，默认开启。仅保存固定操作类别、阶段、时间、进程和请求编号，不保存正文、参数、文件名、坐标、按键或原始错误。工作区 `diagnostics` 下的 `interaction.jsonl` 和 `interaction.previous.jsonl` 各最多 256 KiB。重启后保留，关闭响应记录会清空并记住关闭状态。强退时尚未写入的事件可能丢失。日志不能替代调用栈。

### 开发者工具

在「设置 → 实验性功能」开启「开发者模式」，点击「打开开发者工具」。

- **场景模拟**在独立窗口运行与主窗口相同的客户端。选择单个审批、三个审批、超长命令、审批断线、任务委派、文件、交互页面、请示频道、会话恢复、跨会话审批或消息重试等场景。再次选择即重置。草稿、发送、审批和任务操作仅改变内存中的示例数据。打开真实文件、修改引擎等未模拟的操作会提示不支持。关闭开发者工具即结束模拟。
- **运行监视**只记录开启后的事件。在「通信」按助手名查找委派与报告，在「任务树」点击事项筛选关联事件。任务树以当前助手能看到的事项为准。工具事件限经过工作区接口的调用。暂停显示时后台继续记录，回放会按顺序显示最近 30 条事件，不会重新执行操作。
- **本机样本**保留最近 12 条消息的布局摘要和最近 12 项任务的状态。只统计正文长度，最多 240 字。仅保留一份，关闭调试后仍可查看，需在此页单独删除。

事件缓冲区由同一工作区的客户端共享，只在后台内存中保留最近 500 条，不记录正文、文件路径、工具参数或输出。关闭窗口仍会记录。关闭调试立即清空，后台重启或超过 30 秒未收到调试读取请求后失效。

## 升级与开发环境

**升级已有工作区前，请先备份整个数据目录。** 等任务结束，退出所有连接到该目录的客户端，在旧版代码目录中用原来的工作区设置（`JELLI_HOME` 或 `PERSONAL_HOME`）运行 `./scripts/personal rpc daemon_exit`，确认后台已退出后再复制目录。两者都未设置时，开发数据在当前工作树的 `.local/workspace-data`。

首次启动时，协议 21 的后台会在 SQLite 事务中把旧工作区按消息、成员、任务和请求回执分别保存。迁移中断可用同一版本重试。迁移后的旧格式视图只供读取。回退前先保留升级后的完整目录，再用旧版打开升级前备份的副本。回退的副本不会包含升级后的新消息。

macOS 源码开发需要 Rust stable 1.97 或更高版本和 Node。首次构建时，在工作树内检出 NSH 0.10.1 的固定提交并编译 CLI。已有共享目录或软链接时，请先确认它指向同一提交，避免切换其他项目的工具链。

首次构建请按[从源码运行](build.md)准备工具链。以下命令均在仓库根目录执行。

开发启动会构建 Rust 后台，再打开 NSH 原生客户端。脚本与界面测试默认使用 `toolchain/nsh/target/debug/nsh`。也可以通过 `NSH_BIN` 指定同一检出版本编译的 CLI。

开发和预览脚本沿用 `PATH`、`CARGO_HOME` 和 `RUSTUP_HOME`，默认选择 stable 工具链。需要为本项目单独指定 Rust 目录时，可设置 `JELLI_CARGO_HOME` 和 `JELLI_RUSTUP_HOME`，它们优先于对应的标准变量。若系统找不到 Cargo，且共享目录下有 `cargo/bin/cargo` 和 `rustup/`，可用 `git config --local jelli.rustTools /path/to/tools` 让本仓库的各工作树复用它们。

Python 3 仅用于部分测试与头像预览构建。打包客户端、后台与命令行不需要安装 Python 或 Node。请按所选 Agent CLI 的要求安装依赖并完成登录或模型配置。

新安装的桌面版和 CLI 使用 `~/Library/Application Support/Jelli/jelli.sqlite`。若新目录没有数据库而旧目录 `PersonalNSH` 中有数据库，会继续使用旧目录。每个工作区优先打开 `jelli.sqlite`，不存在时沿用 `personal.sqlite`。程序不会搬移或合并数据库。两边都有数据时，可用 `JELLI_HOME` 或 CLI 的 `--workspace` 选择目录。应用和提醒的 macOS 标识保持不变。

原有 `PERSONAL_HOME` 等配置仍生效，同名的 `JELLI_*` 优先。旧入口 `scripts/personal`、`scripts/tidepool` 分别转到 `scripts/dev`、`scripts/jelli`。重新安装 CLI 后可继续使用受安装器管理的 `tidepool` 命令。新 MCP 配置由 `jelli mcp-config` 生成，旧的绝对路径若指向已移除的构建产物，需要重新生成配置。

开发数据默认保存在当前工作树的 `.local/workspace-data`，可用 `JELLI_HOME` 覆盖。不同数据目录可以分别运行。切换聊天保留独立草稿；切换内核保留 Agent 身份和事项，原生引擎会话按内核绑定。关闭客户端窗口后后台继续工作。停止任务、退出空闲后台可通过同一数据目录运行：

```sh
./scripts/dev rpc shutdown
./scripts/dev rpc daemon_exit
```

## 内核与登录

在「设置 → 本机引擎」中，点击引擎名称查看安装命令或连接详情。点击「安装」会调用本机 Homebrew 或 npm 安装命令行工具，完成后自动检测。点击转圈的按钮可以取消，关闭设置不会停止安装。安装完成后，如有需要，先在终端登录相应工具，再点击「连接」验证。自定义 ACP 连接从列表下方的「自定义引擎」添加。

选择 Codex 会默认沿用本机 Codex 登录。在「本机引擎 → Pi」中可直接测试 Pi 连接，无需填写 OpenAI 密钥。如果当前工作区已有独立保存的 OpenAI 密钥，仍可在 Agent 的 Pi 选项下选择 OpenAI API。已有密钥仍以明文保存在当前数据目录的 `openai-api/auth.json`（权限 `0600`），与 Codex 和 Pi 的登录文件分开。

Pi 使用自己的 RPC、提供方配置与扩展。Claude Code 使用 stream-json 和 MCP，Codex 使用 app-server 和动态工具。先在终端确认对应 CLI 能完成一次对话。

如需让 Pi 复用 Codex 登录，在目标数据目录执行 `JELLI_HOME="/path/to/data" ./scripts/dev use-codex-login`，然后在 Pi 里选择 `openai-codex`。该命令会为水母私有的 Pi 配置指定登录助手。令牌按需读取，过期前一分钟内会提示刷新。已有的水母 Python 登录命令会在新版后台启动时自动升级，保留其他提供方和自定义登录命令。详见[运行时与升级验收](runtime.md)。

以下命令使用 ACP v1 的标准输入输出。Jelli 将当前工作目录及委派工具的 MCP 服务传入会话。每个命令均可用自定义 ACP 配置覆盖，参数字段填写 JSON 字符串数组，例如 `["--acp"]`。自定义程序以当前用户身份运行。使用可信的本地程序。

| 内核 | 启动命令 | 登录或提供方配置 |
| --- | --- | --- |
| Devin | `devin acp` | Devin CLI 登录或 Devin API key |
| Cursor | `cursor-agent acp` | Cursor CLI 登录或 Cursor API key |
| OpenCode | `opencode acp` | `opencode auth login` 配置的提供方 |
| Gemini CLI | `gemini --acp` | Gemini CLI 的 Google 登录或模型 API key |
| GitHub Copilot | `copilot --acp` | 有 Copilot 权限的 GitHub 账号 |
| Kimi CLI | `kimi acp` | Kimi CLI 的账号或模型配置 |
| Qwen Code | `qwen --acp` | Qwen CLI 的模型提供方配置 |
| DeepSeek Harness | `dsh --profile acp` | DeepSeek Harness 的提供方配置 |
| Grok | `grok --no-auto-update agent --no-leader stdio` | 本机 Grok 登录或 xAI key |
| Goose | `goose acp` | Goose 已配置的模型提供方 |
| Antigravity | `agy acp` | Antigravity 账号；也可使用独立 agy_acp_server |
| Kiro | `kiro-cli acp` | Kiro CLI 登录 |
| Amp | `amp-acp` | Amp 登录或 Amp API key，需另装 ACP 适配器 |
| Qoder | `qoder --acp` | Qoder CLI 登录 |

启动参数参考 [ACP Registry](https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json)、[Qoder 文档](https://docs.qoder.com/cli/acp)、[OpenCode 文档](https://opencode.ai/docs/acp/) 和 pipi 的本地启动预设。CLI 的版本、账号权限和模型额度会影响可用性。

**授权。** 工具是否需要确认由 CLI 决定。Jelli 显示内核发来的单次授权，拒绝或取消也会回送到原请求。只有永久授权选项时会取消。Jelli 没有向 ACP 内核开放客户端文件或终端 API；CLI 本身仍按其本地权限运行。

**模型。** 留空沿用 CLI 配置。填写 ACP 模型值时，Jelli 根据会话响应使用模型配置项或模型切换接口。内核没有提供接口或拒绝该值时，聊天会显示错误。

**恢复。** 每个 Agent 单独绑定原生会话。重启后优先使用内核声明的 load 或 resume。两者都未声明时，每回合新建会话，只传入最近已完成对话的至多 16,000 个字符。原生恢复失败会显示错误。Jelli 自身保存身份、事项、审阅和聊天记录。断连后执行结果不明的输入需要核查。

## 验证

开发界面时，这三种工具配合使用：

- **评审画布**供人和 Agent 一起看界面、比较方案和批注。它在[浏览器预览](../examples/preview/README.md)的示例场景外加上评审功能，交互使用模拟数据。
- **测试壳**供 Agent 或开发者在 macOS 原生界面中打开预设场景、操作控件和截图，验证改动；它使用模拟数据，不能验证真实后台或内核。使用方法见[验收路径](../AGENTS.md#先选验收路径)。
- **CI** 在提交 PR 或更新主分支后自动运行检查，为人和 Agent 提供结果。它会复用部分测试壳场景，但不能代替人工设计评审或真实客户端验收。

需要讨论设计时可以先用画布，再用测试壳验证实现，提交后查看 CI；涉及持久化、真实内核或后台时，还要用真实客户端和后台验收。

GitHub Actions 的 `macos` 必过检查会在摘要里写明本次范围。

- `docs` 只改项目或浏览器预览的 README、图标说明或 `docs/` 下的 Markdown、PNG、GIF 和 SVG 时跳过构建。
- `frontend` 在上述文档之外只新增或修改 `app/` 直属的 TS、TSX 文件、应用 SVG 或浏览器预览源码时，检查整个前端的类型，并运行逻辑、独立组件和示例工作区导航测试。命中原生接口缓存时省去 Rust 编译，缺失时执行 `./scripts/dev check` 生成声明。涉及浏览器预览或 CI 工作流时还会运行 Playwright 测试。
- `full` 覆盖其他改动，包括删除或重命名前端文件、改动导航冒烟测试和原生接口。额外运行后台、集成和真实 macOS 导航测试。推送到 `main` 或在 Actions 里手动运行 Jelli CI 也会完整验证。

本机用固定版本的 NSH、`jq` 和 `rsync` 运行 `./scripts/ci-frontend`。已有匹配当前原生代码的 `app/.nsh/types/jelli/native.d.ts` 时，加 `--check` 一起检查类型。原生代码变动后先用 `./scripts/dev check` 更新声明。

使用隔离数据库对照后台性能时，执行以下命令。使用同一份测试脚本并传入 `--daemon <旧版后台路径>` 就能测量旧版。测试通过本机接口读取和更新示例会话，不会请求模型。普通计时到响应体收完为止，启动测试还包括后台启动、兼容性探测、首屏请求及 JSON 解析。

```sh
source ./scripts/rust-env
cargo build --locked --release -p jelli
python3 tests/performance.py --counts 100 1000 10000 --repeats 31
python3 tests/performance.py --startup --counts 100 10000 --repeats 10
python3 tests/performance.py --thread --counts 10000 --repeats 31
python3 tests/performance.py --agents 8 --exchanges --counts 1000 --repeats 31
python3 tests/performance.py --receipts 5000 --counts 120 --repeats 31
```

浏览器里的 16 个交互场景见[水母预览工程](../examples/preview/README.md)。它直接编译当前工作树的前端，用示例数据运行，无需启动原生后台或连接模型。

```sh
./scripts/dev check
./scripts/dev test
cargo build -p jelli
node --test rules/tests/records-review.mjs
python3 tests/connection.py
python3 tests/recovery.py
python3 tests/permission_workspace.py
python3 tests/cli.py
python3 tests/local_setup.py
python3 tests/onboarding_ui.py
./scripts/dev avatar-test
./scripts/dev acp-test
./scripts/dev acp-test --ui
./scripts/dev acp-test --ui --target macos
python3 tests/agent_workspace.py --primary claude --worker codex
python3 tests/agent_handoff.py
python3 tests/agent_chain.py
python3 tests/parallel_tasks.py
python3 tests/parallel_ui.py
```

这些预设提供 ACP 启动配置，不代表每个 CLI 的全部功能都已支持或经过真实账号验证。需要客户端文件或终端 API 的功能暂不支持。

首次设置测试使用临时数据库和本地 ACP 测试程序，覆盖连接、起名、查看旧聊天和迁移后的恢复。ACP 协议测试使用本地子进程替身。加 `--ui` 会用 NSH 操作自定义 ACP 设置和授权按钮。用已登录的 Devin、Claude 做桌面验收时，在独立的 `JELLI_HOME` 下启动后台，再用同一环境运行 `"${NSH_BIN:-./toolchain/nsh/target/debug/nsh}" test app/AcpLive.test.tsx --target macos`。

真实引擎测试使用临时工作目录并消耗模型额度。委派测试核查执行者写出的文件、审阅结果、身份与重启后的事项。内核交接测试在执行者工作时切换委托方内核，核对投递次数。测试前运行一次开发启动，或运行 `cargo build -p jelli` 构建后台。

[记忆与验收规则的来源](../rules/README.md)

## 命令行和定时任务

按上文准备工具链后执行 `scripts/install-cli`，默认安装到 `~/.local/bin/jelli`。可用 `PREFIX` 指定其他安装目录。卸载时用同一前缀执行 `scripts/install-cli uninstall`，工作区数据保留。macOS 需要 Swift 编译通知组件，可通过 `JELLI_SIGN_IDENTITY` 指定签名身份。

`--workspace` 选择后台数据目录，与桌面的 `JELLI_HOME` 一致。默认使用打包客户端的数据目录。开发版请显式指定。助手的项目目录用 `agents edit ID --directory PATH` 设置。CLI 会连接或启动对应后台。

```sh
jelli doctor --json
jelli agents create --name 小满 --kernel grok
jelli agents list
jelli agents show "$agent"
jelli agents edit "$agent" --name 小满
jelli sessions start --agent "$agent" '帮我列出今天的安排'
jelli sessions list
jelli sessions send "$session" '按时间排序'
jelli sessions read "$session" --after 0
jelli sessions wait "$session" --timeout 120
jelli sessions stop "$session"
```

首次创建会验证本地内核连接。每个助手使用当前聊天会话，`start` 返回其 `session_id`，可附首条消息。切换内核后请重新查询会话。读取返回的 `cursor` 可作为下次的 `--after`，仍在更新的消息会再次返回，可按消息 ID 覆盖。停止仅针对指定会话，委派使用以下独立指令。

```sh
jelli tasks start --agent "$agent" --target "$worker" --title 核对 --goal '列出计算过程'
jelli tasks list
jelli tasks continue "$task" --goal '保留两位小数'
jelli tasks read "$task"
jelli tasks review "$task" --revision "$revision" --turn "$turn" --accept --summary '已核对' --evidence "$evidence"
jelli tasks stop "$other_task"
jelli events list --task "$task" --after 0
jelli events watch --session "$session" --timeout 60 --json
```

审阅需匹配报告的 `revision` 和 `turn`。有疑问可把 `--accept` 换为 `--question '待核查的问题'`。事件按游标分页，支持 `--session`、`--task`、`--schedule`。

```sh
jelli schedules create --in 30m --prompt 提醒我晒衣服 --request-id laundry-001
jelli schedules create --daily 09:00 --prompt 整理新闻
jelli schedules create --weekly 09:00 --weekdays 1,2,3,4,5 --timezone Asia/Shanghai --mode standalone --prompt 提醒我查看邮件
jelli schedules list --json
jelli schedules show "$id"
jelli schedules edit "$id" --at '2030-01-02T16:30:00+08:00' --version 1
jelli schedules test "$id"
jelli schedules pause "$recurring"
jelli schedules resume "$recurring"
jelli schedules history "$id"
jelli schedules cancel "$id"
```

`test` 只读取计划。所有计划均由助手到点执行。默认 `heartbeat` 在原对话排队，`--mode standalone` 每次新开内核上下文并把结果带回。CLI 原样保存 `--prompt`。后台离线时一次性任务在 24 小时内补跑一次，周期任务超过 60 秒的调度宽限期就跳过，按原时区继续。仅在确认未提交时最多重试两次。系统通知依赖打包的通知助手和用户授权，已投递通知无法撤回。

写操作可用 `--request-id` 重试同一请求。按命令加 `--help` 查看选项，`--json` 输出紧凑 JSON。退出码 0 表示命令成功，1 表示操作失败，2 表示参数解析失败，124 表示等待超时。会话和任务的执行结果请以返回状态为准。

`jelli mcp-config` 输出 stdio 配置，需要从活动回合继承临时凭据。没有凭据会拒绝启动 MCP。受限内核调用 CLI 时沿用回合身份或拒绝调用。桌面和普通终端使用本机用户权限，同一操作系统账户内的任意程序仍可能读取本地数据。运行不可信程序需要另外隔离系统账户或文件访问权限。
