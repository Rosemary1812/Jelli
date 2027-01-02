"""Exercise each catalog entry with the real daemon and a fresh, isolated workspace."""
import json
from pathlib import Path
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from harness_live import backend
from harness_scenes import APPROVALS, CHAT, prepare
from harness_fixtures import SCENES, creation_cards, wait


def check(scene, daemon):
    with tempfile.TemporaryDirectory() as folder, backend(Path(folder), daemon) as rpc:
        home = Path(folder) / "workspace"
        prepare(home, scene, rpc)
        state = rpc("snapshot")
        assert state["setup"] == "ready"
        assert {a["name"] for a in state["agents"]} >= {"小满", "阿青"}
        if scene == "Telegram":
            def check_switches(telegram, channel):
                view = rpc("snapshot")
                assert view["telegram_enabled"] is telegram
                assert view["channel_enabled"] is channel
                assert view["main_agent_id"] == state["main_agent_id"]
                if channel:
                    assert rpc("channel_read")["messages"] == []

            check_switches(False, False)
            rpc("telegram_set_enabled", enabled=True)
            check_switches(True, False)
            rpc("channel_set_enabled", enabled=True)
            rpc.restart(lambda: None)
            check_switches(True, True)
            assert rpc("telegram_status")["state"] == "off"  # Enabled but unpaired.
            rpc("telegram_set_enabled", enabled=False)
            check_switches(False, True)
            rpc.restart(lambda: None)
            check_switches(False, True)
            rpc("channel_set_enabled", enabled=False)
            check_switches(False, False)
        if scene == "三个审批":
            assert len([a for a in state["attention"] if a["kind"] == "approval"]) == 3
        if scene == "跨会话审批":
            assert len({a["agent_id"] for a in state["attention"] if a["kind"] == "approval"}) == 2
        if scene in ("任务委派", "执行中"):
            task = state["tasks"][0]
            assert rpc("task_detail", id=task["id"])["task"]["status"] == task["status"]
        if scene == "事项记录":
            task = state["tasks"][0]
            detail = rpc("task_detail", id=task["id"])
            assert detail["task"] == task and task["status"] == "completed"
            files = [f for m in detail["messages"] for c in m["content"] if c["kind"] == "files"
                     for f in json.loads(c["data"])["files"]]
            report = home / "水温汇总.pdf"
            assert len(files) == 1 and files[0]["name"] == report.name
            assert Path(files[0]["path"]).read_bytes() == report.read_bytes()
            assert rpc("snapshot")["tasks"] == state["tasks"]
            follow = rpc("task_continue", id=task["id"], goal="再核对北岸")
            assert follow["agent_id"] == task["assignee_id"] and follow["session_id"]
            wait(rpc, scene, lambda s: s["tasks"][0]["status"] == "review")
            updated = rpc("task_detail", id=task["id"])
            assert updated["task"]["revision"] == task["revision"] + 1
            assert updated["task"]["goal"] == "再核对北岸"
            assert any(m["text"] == "收到，已记录你的要求。" for m in updated["messages"])
        if scene == "正在回复":
            assert state["main_status"] == "running"
            assert any("已整理好" in m["text"] for m in state["messages"])
            rpc("main_stop")
            wait(rpc, scene, lambda s: s["main_status"] == "idle")
        if scene == "请示频道":
            before = rpc("channel_read")
            rpc("channel_send", request_id="choice", text="仅北岸", visible_seq=before["sequence"])
            wait(rpc, scene, lambda s: s["channel_pending"] == 0 and not rpc("channel_read")["busy"])
            assert rpc("channel_read")["messages"][0]["answer"] == "仅北岸"
        if scene == "消息重试":
            rpc("resume_guidance", id="question")
            wait(rpc, scene, lambda s: any(m["id"] == "reply:question" for m in s["messages"]))
        if scene == "会话恢复":
            rpc("recover_session", session=state["pi_session"], fresh=False, fork=True)
            restored = rpc("snapshot")
            assert restored["pi_session"] != state["pi_session"] and not restored["error"]
        if scene == "创建助手":
            links = creation_cards(state)
            desktop = rpc("snapshot", agentId=state["main_agent_id"], desktop=True, includeExchanges=True)["snapshot"]
            assert creation_cards(desktop) == links
            for name in ("复习助手", "写作助手"):
                target = next(a["id"] for a in state["agents"] if a["name"] == name)
                assert not rpc("snapshot", agentId=target)["messages"]
            rpc.restart(lambda: None)
            assert creation_cards(rpc("snapshot")) == links
        if scene == "会话":
            # A second preparation must never overwrite an occupied workspace.
            try:
                prepare(home, scene, rpc)
            except RuntimeError as error:
                assert "空白工作区" in str(error)
            else:
                raise AssertionError("reconfigured existing assistant")
            rpc.restart(lambda: None)
            restored = rpc("snapshot")
            assert restored["messages"] == state["messages"]
            assert restored["main_agent_id"] == state["main_agent_id"]
        print("PASS", scene, flush=True)


if __name__ == "__main__":
    catalog = json.loads((ROOT / "app/scene-descriptions.json").read_text())
    assert set(catalog) == APPROVALS | CHAT | SCENES
    binary = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "target/debug/jelli-daemon"
    for name in catalog:
        check(name, binary)
