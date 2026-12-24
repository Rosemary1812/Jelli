# 技能面板外边框复测 · e28687f

这是同一版的**上轮原图 / 本轮重拍**，不是一次新的宽度修复。`original.png` 是上轮对比图右半边的未缩放源 PNG；`recheck.png` 是从独立数据目录重新操作后取得的原图，两者逐字节一致。`guides.png` 的两条竖线标在输入框外沿，不以高亮行或文字作为测量基准。`steps.gif` 是本轮操作步骤回放（示例技能），不是桌面录屏。

| 入口 | 窗口 pt · 2× | 截图 px | 扫描 y（面板 / 输入框） | 两者左右边缘 x，含端点 | 面板减输入框 Δ左 / Δ右 |
|---|---|---|---|---|---|
| 主对话 | 900×680 | 1800×1360 | 690 / 950 | 548…1747 | 0 / 0 px |
| 引用回复 | 900×680 | 1800×1360 | 1176 / 1276 | 548…1747 | 0 / 0 px |
| 主对话 | 451×680 | 902×1360 | 690 / 950 | 40…861 | 0 / 0 px |
| 引用回复 | 451×680 | 902×1360 | 1176 / 1276 | 40…861 | 0 / 0 px |

扫描的是未缩放图片中轮廓中段连续三行的最外侧描边像素；宽窗排除侧栏。上轮对比图的**左半边**来自更早的 `a3d8f24`，该历史面板右端实测少 480 px，并非 `e28687f`。当前版的两处视觉差别是真实的：选中行底色在面板边框里面，输入框的圆角也比面板更圆。它们都不是外框宽度差；本轮没有给布局增加偏移。

## 复查原图或新截图

在仓库根目录运行（Pillow 只用于验收）。像素检查独立量两处左右边界，任一端不相等即返回非零；对新的未裁切 PNG，按实际窗口指定两条中线和会话区域。

```sh
D=docs/images/skill-picker-edges
uv run --with pillow tests/skill_picker_edges.py "$D/recheck.png" 690 950 --from-x 510
uv run --with pillow tests/skill_picker_edges.py "$D/wide-reply.png" 1176 1276 --from-x 510
uv run --with pillow tests/skill_picker_edges.py "$D/narrow-chat.png" 690 950
uv run --with pillow tests/skill_picker_edges.py "$D/narrow-reply.png" 1176 1276
```

使用生产 TSX 编译包（`197-a-vbiyi/.local/real-r1/ui`，`ceeac19` 至 `e28687f` 仅文档变化），复用 `197-pr-9pp4n` 的 AppKit host / debug daemon。离屏 host PID：87344、87343；通过隔离 endpoint 核对 daemon PID：87312、87311。数据目录分别为 `197-vovlo/.local/edges/900x680/qa-_0xdl_cu` 和 `197-vovlo/.local/edges/451x680/qa-jgfqxwos`。实际 Codex 发现示例技能，推理响应来自本机 fixture。两种尺寸均走过主对话 `/`、↓、Esc、筛选、Enter、继续编辑，确认显式发送前 0 消息、0 推理请求；引用回复经鼠标点选、继续输入，确认未新增用户消息，显式发送后核对正文及父消息。

覆盖有 / 无侧栏、主对话头像、有多个可滚动候选及单项回复、附件按钮；不是拖动滚动条时的采样。上轮暗色内存样本（400×600 pt）的已发布原尺寸裁图也测得 x=28…747，左右差 0。未测已有附件预览、非常驻系统滚动条出现时、1×、其他缩放、实体屏或系统辅助功能。
