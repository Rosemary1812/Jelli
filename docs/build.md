# Run Jelli from source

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

## Browser preview

With Node.js 20 or newer, run these commands from the repository root. Open `dist/chat.html` inside `examples/preview` in your browser. The 15 scenes use Chinese sample data and simulate interactions locally. They do not start the daemon or contact a model.

使用 Node.js 20 或更高版本，在仓库根目录执行以下命令。用浏览器打开 `examples/preview/dist/chat.html`。全部 15 个场景均使用中文示例数据，交互在浏览器内模拟。详见[预览说明](../examples/preview/README.md)。

```sh
cd examples/preview
npm ci
npm run build
```
