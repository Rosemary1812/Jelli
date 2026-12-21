"""Exercise channel authorization and transaction boundaries through daemon RPC."""
import json
import tempfile
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from agent_workspace import until
from local_setup import LOCAL_RPC, custom, rejected, running
from permission_workspace import PI


def run(home):
    pi = home / "pi"
    pi.write_text(PI)
    pi.chmod(0o700)
    with running(home) as rpc:
        settings = custom(rpc("snapshot")["settings"])
        proof = rpc("connect_agent", **settings)
        rpc("complete_setup", **{**settings, "name": "协调", "connection": proof})
        rpc("settings", **{**settings, "name": "协调", "kernel": "pi",
                           "workspace": str(home), "pi_path": str(pi)})
        worker = rpc("agent_create", name="测试员")["id"]
        assert rpc("snapshot")["channel_enabled"] is False
        assert rpc("context")["channel_enabled"] is False
        rejected(rpc, "channel_set_enabled", enabled="true")
        rejected(rpc, "channel_read")
        rejected(rpc, "channel_send", request_id=str(uuid.uuid4()), text="不应投递")
        private = rpc("task_ask", agentId=worker, question="仅在原会话", channel=True)
        assert not private["channel"]
        assert any(m["text"] == "仅在原会话" for m in rpc("snapshot", agentId=worker)["messages"])
        assert rpc("channel_set_enabled", enabled=True)
        assert rpc("context")["channel_enabled"] is True
        assert not rpc("channel_read")["messages"]
        qid = rpc("task_ask", agentId=worker, question="哪个版本？", channel=True)["approval_id"]
        assert not rpc("channel_set_enabled", enabled=False)
        assert rpc("snapshot")["channel_pending"] == 0
        rejected(rpc, "channel_read")
    with running(home) as rpc:
        assert not rpc("snapshot")["channel_enabled"]
        assert rpc("channel_set_enabled", enabled=True)
    with running(home) as rpc, ThreadPoolExecutor() as pool:
        endpoint = json.loads((home / "endpoint.json").read_text())
        assert rpc("snapshot")["channel_enabled"]
        assert rpc("snapshot")["channel_pending"] == 1
        assert rpc("channel_read")["messages"][0]["question_id"] == qid
        request = dict(request_id=str(uuid.uuid4()), text="稳定版，另起任务做一份摘要",
                       visible_seq=rpc("channel_read")["sequence"])
        rpc("channel_send", **request)
        token = home / "channel-workspace/token"
        until(token.exists, "coordinator token", 10)

        def tool(method, **args):
            req = urllib.request.Request(
                "http://" + endpoint["address"] + "/rpc",
                data=json.dumps(dict(method=method, args=args)).encode(),
                headers={"Authorization": "Bearer " + token.read_text()},
            )
            with LOCAL_RPC.open(req, timeout=20) as response:
                return json.load(response)

        rejected(rpc, "channel_set_enabled", enabled=False)
        assert rpc("snapshot")["channel_enabled"]
        for forbidden in ["channel_set_enabled", "session_read", "agent_message", "context", "channel_send",
                          "approval_answer", "set_permission", "task_start"]:
            assert "error" in tool(forbidden, agentId=worker, enabled=True), forbidden
        assert tool("channel_context")["result"]["pending"][0]["question_id"] == qid
        answer = dict(kind="answer", question_id=qid, text="稳定版")
        start = dict(kind="start", title="摘要", text="整理摘要", target_id=worker)
        # The stale second target must roll back the first answer.
        assert "error" in tool("channel_commit", actions=[answer, dict(answer, question_id="missing")])
        assert rpc("snapshot")["channel_pending"] == 1
        for decision in ["decline", "accept"]:
            pending = pool.submit(tool, "channel_commit", actions=[answer, start])
            item = until(lambda: next(iter(rpc("channel_read")["approvals"]), None), "approval", 8)
            assert "摘要" in item["detail"] and "测试员" in item["detail"]
            assert rpc("snapshot")["channel_pending"] == 1
            rpc("approval", agentId=item["owner"], id=item["id"], decision=decision)
            result = pending.result()
            if decision == "decline":
                assert "error" in result and not rpc("snapshot")["tasks"]
            else:
                assert result["result"]["deliveries"] == 2
        assert "error" in tool("channel_commit", actions=[answer])
        assert rpc("snapshot")["channel_pending"] == 0
        assert len(rpc("snapshot")["tasks"]) == 1
        assert len(rpc("channel_send", **request)["messages"]) == 2
        print("PASS channel capability isolation, rollback, workspace approval, scoped task and replay")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        run(Path(tmp))
