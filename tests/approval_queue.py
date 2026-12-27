"""Run the macOS approval queue against two synthetic Codex requests in one turn."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from agent_workspace import ROOT, connect_assistant, until
from local_setup import rejected, running


def peer(home, restricted=False):
    def send(**packet):
        print(json.dumps(packet), flush=True)

    replies = []
    for line in sys.stdin:
        packet = json.loads(line)
        method, rid = packet.get("method"), packet.get("id")
        if method == "initialize":
            send(id=rid, result={})
        elif method == "account/read":
            send(id=rid, result={"account": {"type": "apiKey"}})
        elif method in ("thread/start", "thread/resume"):
            send(id=rid, result={"thread": {"id": "pair"}, "sandbox": {"type": "workspaceWrite"},
                                 "approvalsReviewer": "auto_review", "approvalPolicy": "on-request"})
        elif method == "turn/start":
            send(id=rid, result={"turn": {"id": "turn"}})
            for number, command in enumerate(("git status", "git diff --stat"), 51):
                params = {"command": command}
                if number == 51:
                    params["availableDecisions"] = ["accept", "acceptForSession", "decline"]
                elif restricted:
                    params.update(environmentId="demo-production", availableDecisions=["decline", "cancel"])
                send(id=number, method="item/commandExecution/requestApproval", params=params)
        elif rid in (51, 52):
            replies.append([rid, packet["result"]["decision"]])
            if len(replies) == 2:
                (home / "replies.json").write_text(json.dumps(replies))
                send(method="turn/completed", params={"turn": {"id": "turn", "status": "completed"}})


def run(home, args):
    executable = home / "peer"
    executable.write_text(f"#!{sys.executable}\n"
                          f"import sys\nsys.path.insert(0, {str(ROOT / 'tests')!r})\n"
                          f"from approval_queue import peer, Path\npeer(Path(__file__).parent, {args.restricted})\n")
    executable.chmod(0o700)
    with running(home) as rpc:
        settings = dict(rpc("snapshot")["settings"], kernel="codex", codex_path=str(executable))
        connect_assistant(rpc, settings, "小满")
        rpc("set_permission", mode="auto")
        rpc("chat", id="check", text="检查仓库状态和改动统计")
        until(lambda: len(rpc("snapshot")["approvals"]) == 2, "two simultaneous requests", 10)
        view = rpc("snapshot")
        assert view["effective_permission_mode"] == "auto"
        assert all(a["status"] == "pending" for a in view["approvals"])
        first = "acceptForSession" if args.session else "decline"
        second = "decline" if args.restricted else "accept"
        if args.restricted:
            request = view["approvals"][1]
            assert request["options"] == ["decline", "cancel"], request
            for method in ("approval", "approval_answer"):
                rejected(rpc, method, id=request["id"], decision="accept")
        if not args.before:
            rejected(rpc, "approval", id=view["approvals"][1]["id"], decision="acceptForSession")
            assert all(a["status"] == "pending" for a in rpc("snapshot")["approvals"])
        if args.daemon_only:
            for request, decision in zip(view["approvals"], (first, second)):
                rpc("approval", id=request["id"], decision=decision)
        else:
            (ROOT / ".local").mkdir(exist_ok=True)
            nsh = os.environ.get("NSH_BIN", str(ROOT / "toolchain/nsh/target/debug/nsh"))
            subprocess.run([ROOT / "scripts/nsh-isolated", nsh, "test", "app/ApprovalQueue.test.tsx", "--target", "macos",
                            "--filter", "restricted" if args.restricted else "before" if args.before else "session" if args.session else "after"],
                           env=dict(os.environ, JELLI_HOME=str(home)), cwd=ROOT, check=True)
        receipt = home / "replies.json"
        until(receipt.exists, "both decisions forwarded", 5)
        assert json.loads(receipt.read_text()) == [[51, first], [52, second]], receipt.read_text()
        print(f"PASS: {first} then {second}, both routed by request ID")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--restricted", action="store_true", help="offer only refusal decisions on request 52")
    mode.add_argument("--session", action="store_true", help="use the explicitly offered session decision")
    mode.add_argument("--before", action="store_true", help="capture the original multi-card interface")
    parser.add_argument("--daemon-only", action="store_true", help="check the fixture without launching macOS UI")
    with tempfile.TemporaryDirectory() as folder:
        run(Path(folder), parser.parse_args())
