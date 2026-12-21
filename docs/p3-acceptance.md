# Personal 开发版验收 · 2026-12-02

在 macOS 工作树 `codex/personal-agents-p3` 上，使用实际 Wuu、Codex、Claude Code、Pi 及隔离的临时工作目录核验。每个测试目录使用独立 SQLite 数据库；交给用户的客户端另外使用新的数据目录。

| 场景 | 结果与复查位置（仓库相对路径） |
|---|---|
| Wuu 独立运行 | 实际模型调用 Agent 工具，进程重启后复述工具结果。身份绑定不变。[源码来源、提取范围与复跑命令](https://github.com/Rosemary1812/Jelli/blob/ca65abb/wuu/README.md) |
| 从小满聊天创建阿青并交付事项 | Wuu → Codex、Claude → Codex、Codex → Claude 分别写出随机标记文件。检查派发关系、文件内容、审阅结果及重启后事项。最终记录分别在 `.local/workspace-check-obq6ghe8`、`.local/workspace-check-o8u8q0ps`、`.local/workspace-check-xihc_dxa` 的 verified.json |
| 阿青继续委派 | Wuu 小满 → Wuu 阿青 → Codex 开发。开发读取随机生成的文件内容，父子事项均已审阅，结果逐级回到小满。`.local/chain-15owu6_p/verified.json` |
| 在途切换内核 | 小满记住薄荷绿偏好，派给 Codex 后切换为 Claude。原身份、名字、偏好和执行者保留；Claude 收到一份报告并审阅。`.local/handoff-njwdyrmj/verified.json` |
| Pi 原生会话 | 实测相同 Agent 在后续进程中记得上一轮随机值，数据在 `.local/pi-real-n0v6qzqk` |
| 原生界面 | 真实 macOS 窗口通过双 Agent 切换、独立草稿、从聊天打开事项并跳转接收者两项测试。`.local/final-ui.log`。另测深浅色、窄窗、引用草稿及九种头像状态 |
| 审阅与中断 | 旧要求版本、错误执行回合和无来源记忆被拒绝；目录互斥、取消与未确认执行的检查包含协议测试。真实 Claude 写文件的权限请求通过 Agent 界面使用的后台接口转交；验收程序只允许指定文件和内容 |

在审查中修复了 Claude 权限请求没有回到工作空间、Agent 快速切换时名单暂时消失、旧报告可能接受新版要求等问题。Claude → Codex 的最后一次验收为该次 CLI 显式选择 gpt-6.1-terra，未改用户全局配置。网络和模型容量会影响真实运行时间；额外的重复测试曾收到模型容量不足，未计为通过。这里的交付为 P3 本机源码开发版，独立分发和跨机安装属于 P4。
