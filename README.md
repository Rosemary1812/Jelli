![Jelli · 水母 — macOS 上的个人 Agent 工作空间](docs/images/jelli.svg)

<p align="center">
  <a href="#从源码运行">快速开始</a>　·　<a href="docs/guide.md">使用指南</a>　·　<a href="docs/guide.md#内核与登录">支持的内核</a>　·　<a href="docs/guide.md#命令行和定时任务">命令行</a>　·　<a href="docs/design.md">架构</a>
</p>

**Jelli（水母）** 是 macOS 上的个人 Agent 工作空间。你可以让熟悉的助手长期负责一个项目，随时请其他 Agent 加入。每个助手都有自己的名字、记忆和对话，换了内核，仍能找到它接手过的事。

## 一次协作

假设你在做一本摄影集，已经把选片清单和样张放进项目目录。打开负责这本书的助手，告诉它：

> 请新建一位叫鳐鱼的图片编辑，让她对照清单找出漏选的照片。你来检查拍摄日期，等鳐鱼回信后，给我一份需要确认的清单。先别改文件。

**分头工作。** 助手可以把核对选片的任务交给鳐鱼，同时检查日期。你能在对话里看到谁接了哪件事，以及当前进度。

**中途补充。** 如果想起封底用的是旧版样张，打开鳐鱼的任务，直接告诉她「封底以第二版为准」。每个任务都能单独继续或停止。

**回看依据。** 收到清单后，在收信助手的主对话里点开「消息来自」旁的名字，就能读到两位助手的往来。下次再做这本书，按 <kbd>⌘</kbd> <kbd>K</kbd> 搜索「选片」，就能找到相关消息和任务。

## 从源码运行

在 macOS 上准备好 Rust stable 1.97 或更高版本、Node.js 和 Git。先在终端用 **Codex、Claude Code、Pi** 或[支持的 ACP 内核](docs/guide.md#内核与登录)完成一次对话。

> [!IMPORTANT]
> 已有工作区请先按[升级指南](docs/guide.md#升级与开发环境)停止后台并备份整个数据目录。首次启动可能迁移数据库。

在新目录中检出项目并构建固定版本的 NSH：

```bash
git clone https://github.com/Rosemary1812/Jelli.git
cd Jelli
source ./scripts/rust-env
git clone --filter=blob:none --no-checkout https://github.com/longbridge/nsh.git toolchain/nsh
git -C toolchain/nsh checkout --detach b799cb02bf7b01ffec81b2d2df6b42fee56f9b74
(cd toolchain/nsh && RUSTUP_TOOLCHAIN=stable cargo build --locked -p nsh-cli)
./scripts/dev run
```

首次打开时，选择本机的 Agent 程序，给助手起名，再把工作目录设为项目所在的文件夹。之后在仓库根目录运行 `./scripts/dev run` 即可。

开发数据默认保存在 `.local/workspace-data`。关闭窗口后，后台仍会继续工作。要退出空闲后台，在同一工作树、同一数据目录配置下运行 `./scripts/dev rpc daemon_exit`。

## 深入了解

- [工作空间](docs/guide.md) · 创建助手、设置权限、并行处理任务、查看私信
- [命令行和定时任务](docs/guide.md#命令行和定时任务) · 从终端派发任务、审阅结果、安排定期工作
- [交互预览](examples/preview/README.md) · 用示例数据体验界面，无需连接模型
- [开发者工具](docs/guide.md#开发者工具) · 模拟场景、观察通信与任务树、[运行测试](docs/guide.md#验证)
