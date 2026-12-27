# Jelli · 水母开发指南

## 界面设计准则

Avoid unnecessary secondary labels and descriptions, let the layout do the explaining.

能用图标清楚表达的操作，优先使用图标按钮，减少常驻文字，尤其注意中文界面的文字密度。同一操作复用已有按钮组件，保留悬停提示和无障碍名称。图标含义不明确或需要说明操作后果时，使用简短文字。

## 界面展示

展示界面时，已有功能用实际运行的界面截图或录屏，使用示例数据时注明。尚未实现的方案按产品真实样式渲染，并标明“设计预览”。不要用纯文本、代码块或字符画模拟界面布局。

## 自动化桌面隔离

自动化测试只通过 `scripts/nsh-isolated` 启动 NSH，默认离屏。不要直接执行可见的 `nsh test --target macos`、`open` 或发布包。需要可见原生交互时，使用桌面验收工具在已验证的独立虚拟屏后台启动，失败就停止该路径。只连接属于本轮、已核实离屏的宿主。不要使用全局输入或系统剪贴板。

## 先选验收路径

| 改动类型 | 验收方式 |
| --- | --- |
| 布局、样式、文案、动效或已有状态的交互 | 用测试壳子。改前、改后各跑一次 `./scripts/dev shots <相关场景>`，保存同一状态的亮暗截图；操作一次改动的控件。 |
| 新增或改变界面状态 | 在同一个 PR 更新 `app/scene-descriptions.json`、`scripts/harness_scenes.py` 的真实场景和 `scripts/harness_live.py` 的窗口断言。保留前端预览时同步 `app/simulation.ts` 和 `app/Shots.test.tsx`。 |
| 跨进程、原生模块和持久化 | 优先在隔离测试壳核对实际后台结果，重开时显式复用同一个测试目录。真实引擎、发布包与升级另用下节流程。 |

`./scripts/dev harness --list` 列出场景。`./scripts/dev harness 三个审批` 离屏运行正式客户端和独立 Rust 后台，点“允许一次”应看到第二项（2 / 3）。示例引擎不执行审批里的命令。每次启动生成新工作区，退出后清理。多个工作树通过 Git 公共目录复用匹配的 Rust 构建，见 [构建说明](docs/build.md#desktop-harness)。

`./scripts/dev shots` 在 macOS 离屏验证全部场景，将图片写到 `.local/harness-shots/`，覆盖同名图片。改动前先另存，失败时不要交付旧图。`shots --headless` 只验证、不存图。仅需内存示例时显式加 `--preview`，不能据此认定正式客户端已通过。

## 打开客户端还是重新编译

下表中的手动打开操作仅限用户主动启动。自动化验收遵循上方的隔离要求。

在包含目标改动的工作目录运行以下命令。继续同一项任务时，复用该目录、已有开发进程和 Cargo 缓存。首次配置工具链或更新 NSH 时，按 [README](README.md) 核对固定版本。

| 本次目的 | 操作 |
| --- | --- |
| 重新打开上次使用的版本 | 窗口还在就切回该窗口。已知目标应用包的位置时，直接打开它；例如在对应工作目录运行 `open "$PWD/build/Jelli.app"`。 |
| 查看当前分支或 PR 的界面 | 从该工作目录运行 `./scripts/dev run`。已有同一目录的开发客户端时继续用它。改 TSX 后保存，确认目标窗口热更新，再操作一遍改动的控件。 |
| 测试 Rust 后台或原生模块改动 | 后台改动由 `./scripts/dev run` 增量构建。改动 `app/native` 或 NSH 原生代码时，用匹配的 NSH 工具链启动，等相应宿主重建并重启。按下节核对实际运行的进程。 |
| 交付新的 macOS 应用包，或验证包内资源、签名、打包后的启动 | 运行 `./scripts/bundle-preview`，然后打开脚本输出的应用包。若旧版本仍在运行，先正常退出本任务的旧客户端，再打开新包并核对进程。 |

## 确认测到当前分支

1. **确认源码。** 在目标工作目录运行 `git status --short --branch`、`git rev-parse --show-toplevel HEAD`。记录分支、目录、提交和参与测试的未提交改动。验证 PR 时，对照 PR 的最新提交。
2. **确认窗口。** 从启动日志找到开发宿主，或从应用包找到 `Contents/MacOS/Jelli`。用 `ps -axo pid=,command=` 核对实际进程及路径，多个窗口并存时用 macOS 活动监视器或辅助功能工具核对窗口所属 PID。同一目录切过分支或重编过时，路径只能定位目录。要声称某个包对应当前代码，需要能追溯到该提交及工作树状态的构建记录；来源不明就从当前源码启动。最后在这个窗口操作一次能区分新旧版本的功能。
3. **确认后台。** 关闭窗口后后台可能仍在运行。先确认客户端使用的 `JELLI_HOME`。开发脚本默认使用当前目录的 `.local/workspace-data`，查看已有聊天时沿用用户指定的数据目录。下面的命令从该目录的 `endpoint.json` 仅读取监听端口，以便找到实际提供服务的进程。将文件路径换成此次使用的数据目录。

   ```sh
   endpoint_file="${JELLI_HOME:-$PWD/.local/workspace-data}/endpoint.json"
   port=$(plutil -extract address raw "$endpoint_file" | cut -d: -f2)
   lsof -nP -iTCP:"$port" -sTCP:LISTEN
   ```

   用监听 PID 运行 `ps -p <PID> -o pid=,lstart=,command=`，核对后台可执行文件路径和启动时间。开发后台应来自目标工作目录的 `target/debug/jelli-daemon`，打包后台应来自对应应用包。若后台早于本次重编或属于其他分支，界面检查仍可单独记录；验证后台改动需用本次构建的进程。保留其他任务正在使用的后台。

## 验收与交付

按改动选最短的真实用户路径。调整已有控件时同时验证原有交互，例如移动回复按钮后，点击它应进入聚焦视图，还能返回主对话。涉及持久化就重开验证，涉及真实内核就核对实际响应。视觉或动效修改保存同一场景的前后截图或 GIF，并打开文件检查画面。

用壳子验收时写明分支、提交、场景名和实际操作，截图注明“示例数据”，不得写成真实内核的结果。

用真客户端时，交付写明测试的分支和提交、客户端和后台来源、所用数据目录、实际走通的操作，以及仍待验证的部分。

## 标题

Issue 标题先写英文，再写中文，用 ` / ` 分隔，不强制类型前缀。例如 `Reply panel stays open after clicking outside / 点击外部后回复面板仍未关闭`。

提交和 PR 标题统一使用 `type(scope): English description / 中文描述`。类型用小写；范围可省略，省略时写成 `type: English description / 中文描述`。前缀后用半角冒号和一个空格，类型不在中文部分重复。

按改动目的选类型：`feat` 新功能、`fix` 修复缺陷、`perf` 性能优化、`refactor` 重构、`docs` 文档、`test` 测试、`chore` 日常维护、`build` 构建或依赖、`ci` 持续集成、`style` 代码格式。`perf` 用于减少耗时、内存或重复计算；只改配色、间距或动效不算性能优化。例如：

- `perf(thread): Skip rendering offscreen replies / 跳过屏外回复的渲染`
- `fix(theme): Restore button contrast in dark mode / 恢复深色模式下的按钮对比度`
- `docs: Explain title conventions / 说明标题约定`
