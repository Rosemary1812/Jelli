"""Populate a fresh harness workspace through the desktop daemon's public RPCs."""
from pathlib import Path
import sys

import harness_fixtures
from harness_fixtures import QUESTION, wait


APPROVALS = {"单个审批", "三个审批", "超长命令", "审批断线", "跨会话审批"}
CHAT = {"会话", "定时任务", "正在等待", "正在思考"}


def prepare(home, scene, rpc):
    if scene not in APPROVALS | CHAT | harness_fixtures.SCENES | {"任务来源"}:
        raise ValueError(f"未配置真实客户端场景：{scene}")
    # Never configure an existing assistant or an endpoint in another workspace.
    if Path(rpc("status")["workspace"]).resolve() != home.resolve():
        raise RuntimeError("连接到了错误的工作区")
    initial = rpc("snapshot")
    if initial["setup"] != "new":
        raise RuntimeError("测试需要空白工作区")
    settings = dict(initial["settings"], kernel="custom", acp_name="示例引擎",
                    acp_command=sys.executable,
                    acp_args=[str(Path(__file__).resolve().with_name("harness_engine.py")), scene])
    if scene == "事项记录":
        report = home / "水温汇总.pdf"
        report.write_bytes(harness_fixtures._report())
        settings["acp_args"].append(str(report))
    proof = rpc("connect_agent", **settings)
    rpc("complete_setup", **dict(settings, name="小满", connection=proof))
    helper = rpc("create_assistant", name="阿青", mascot="ray", tint="#36b5ffff")
    if scene == "任务来源":
        tasks = {}
        config = rpc("snapshot")["settings"]
        replies = [
            ("汇总水温", "三个站点的平均水温为 18.6 °C。"),
            ("汇总水温", "北岸的两条记录已核对。"),
            ("检查附件", "表格和报告都能打开。"),
            ("检查附件", "附件中的站点名称也一致。"),
            ("汇总水温", "复核完成，平均水温不变。"),
        ]
        for count, (title, reply) in enumerate(replies, 1):
            config["acp_args"] = [config["acp_args"][0], "来源回传", reply]
            rpc("settings", **config)
            if title in tasks:
                rpc("task_continue", id=tasks[title], goal="再核对一次。")
            else:
                tasks[title] = rpc("task_start", target_id=helper, title=title, goal=title)["id"]
            wait(rpc, scene, lambda s: s["main_status"] == "idle" and
                 sum(m["role"] == "assistant" for m in s["messages"]) == count)
        return
    if scene == "定时任务":
        rpc("routine_create", frequency="weekly", weekdays=[1, 2, 3, 4, 5], time="09:00",
            title="每日新闻", mode="standalone", original_request="工作日早上九点，独立整理 AI 新闻给我。",
            prompt="查阅官方公告，整理过去 24 小时的 AI 新闻。每条附来源链接和发布时间，合并重复报道。没有更新时请说明。")
        return
    if scene in harness_fixtures.SCENES:
        harness_fixtures.prepare(home, scene, rpc, helper)
        if scene == "会话恢复":
            state = rpc("snapshot")
            assert state["settings"]["kernel"] == "codex" and state["error"].startswith("thread ")
        return

    if scene == "正在等待":
        # Keep the first turn in flight so the second message really is queued.
        rpc("chat", id="first", text="请先检查观测记录。")
        wait(rpc, scene, lambda s: s["activity"] == "正在回复")
    rpc("chat", id="question", text=QUESTION, sendMode="queue")
    if scene == "跨会话审批":
        rpc("chat", id="directory", agentId=helper, text="读取站点目录。")

    def ready(s):
        if scene in APPROVALS:
            pending = [a for a in s["approvals"] if a["status"] == "pending"]
            if len(pending) != (3 if scene == "三个审批" else 1):
                return False
            if scene == "超长命令":
                return "站点-48/" in pending[0]["detail"]
            if scene == "跨会话审批":
                return any(a["agent_id"] == helper for a in s["attention"])
            return True
        if scene == "会话":
            return s["main_status"] == "idle" and any(
                m["role"] == "assistant" and "18.6" in m["text"] for m in s["messages"])
        if scene == "正在等待":
            return any(m["id"] == "question" and m["status"] == "queued" for m in s["messages"])
        return s["main_status"] == "running" and s["activity"] == "正在回复"

    wait(rpc, scene, ready)
