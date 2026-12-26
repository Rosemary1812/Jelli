"""Populate a fresh harness workspace through the desktop daemon's public RPCs."""
from pathlib import Path
import sys

import harness_fixtures
from harness_fixtures import QUESTION, wait


APPROVALS = {"单个审批", "三个审批", "超长命令", "审批断线", "跨会话审批"}
CHAT = {"会话", "正在等待", "正在思考"}


def prepare(home, scene, rpc):
    if scene not in APPROVALS | CHAT | harness_fixtures.SCENES:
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
    proof = rpc("connect_agent", **settings)
    rpc("complete_setup", **dict(settings, name="小满", connection=proof))
    helper = rpc("create_assistant", name="阿青", mascot="ray", tint="#36b5ffff")
    if scene in harness_fixtures.SCENES:
        harness_fixtures.prepare(home, scene, rpc, helper)
        if scene == "事项记录":
            task = rpc("snapshot")["tasks"][0]
            detail = rpc("task_detail", id=task["id"])
            if detail["task"]["status"] != "completed" or not any(
                any(c["kind"] == "files" for c in m["content"]) for m in detail["messages"]
            ):
                raise RuntimeError("事项详情缺少已完成记录或附件")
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
