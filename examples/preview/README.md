# 水母交互预览

从当前工作树的 `app/App.tsx` 构建 16 个独立 HTML 场景。预览只用内存中的示例数据。切换引擎、发送消息、审批和文件操作都在浏览器中模拟，不会启动后台、访问本机文件或调用模型。

## 构建和验证

使用 Node.js 20 或更高版本，在仓库根目录执行以下命令。

```sh
cd examples/preview
npm ci
npm run build
npx playwright install chromium
npm test
```

在浏览器中打开 `dist/chat.html` 进入聊天，或打开 `dist/settings.html` 查看设置。完整列表和建议窗口大小在 `dist/manifest.json` 中。其他场景包括收起侧栏、搜索、助手面板与身份编辑、窄屏新对话、三种首次连接状态、新建 Agent、对话中创建 Agent、重试、委派、审批和文件消息。刷新页面可还原示例。修改前端后重新构建，再刷新。

`bridge.tsx` 将 NSH 控件映射到浏览器，`fixture.tsx` 提供模拟服务。应用新增原生接口时，在这里适配。浏览器里的 Markdown 显示为纯文本，字体、滚动、焦点、动画及系统菜单可能与原生窗口有差异。发布前仍需在 macOS 客户端验证。

## 可选的评审画布

安装通用的 design-explore Skill 后，可将同一份清单打包成单个 HTML，支持并排对比、选取控件和批注。将下面的路径改为本地 Skill 目录。仍在 `examples/preview` 下操作。

```sh
export CANVAS_CLI=/path/to/design-explore/scripts/canvas.mjs
node "$CANVAS_CLI" dist/manifest.json dist/review.html
npm test
```

设置 `CANVAS_CLI` 后测试会通过画布运行并验证批注、重置和窄屏布局。取消该变量即可恢复独立测试。批注按版本保存在浏览器中，重新构建前请导出。生成文件包含前端代码，只分享有权分享的内容，不要提交本地评审会话文件。
