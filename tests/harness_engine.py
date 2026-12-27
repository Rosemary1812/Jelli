"""Exercise ACP interactions against a freshly prepared desktop harness."""
from contextlib import contextmanager
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from harness_fixtures import wait
from harness_live import backend
from harness_scenes import prepare


@contextmanager
def scenario(name):
    with tempfile.TemporaryDirectory() as tmp, backend(Path(tmp), ROOT / "target/debug/jelli-daemon") as rpc:
        prepare(Path(tmp) / "workspace", name, rpc)
        yield rpc


class HarnessEngine(unittest.TestCase):
    def test_approvals_and_second_turn(self):
        with scenario("三个审批") as rpc:
            def pending(state):
                return [a for a in state["approvals"] if a["status"] == "pending"]

            approvals = pending(rpc("snapshot"))
            self.assertEqual(len(approvals), 3)
            for index, decision in enumerate(("accept", "decline", "accept")):
                rpc("approval", id=approvals[index]["id"], decision=decision)
                wait(rpc, "三个审批", lambda s: len(pending(s)) == 2 - index)
            state = wait(rpc, "三个审批", lambda s: s["main_status"] == "idle")
            self.assertIn("已取消读取", state["messages"][-1]["text"])
            rpc("chat", id="second", text="继续")
            state = wait(rpc, "三个审批", lambda s: s["messages"][-1]["text"] == "收到，已记录你的要求。")
            self.assertEqual(pending(state), [])

    def test_cancel_in_flight(self):
        with scenario("正在思考") as rpc:
            rpc("main_stop")
            state = wait(rpc, "正在思考", lambda s: s["main_status"] == "idle")
            self.assertEqual(state["messages"][-1]["status"], "cancelled")


if __name__ == "__main__":
    unittest.main()
