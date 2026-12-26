"""Exercise the profile against a daemon with two agents, without model calls."""

import os
import subprocess
import tempfile
from pathlib import Path

from agent_workspace import ROOT, DAEMON, connect_assistant
from local_setup import custom, running

with tempfile.TemporaryDirectory() as tmp:
    home = Path(tmp)
    with running(home) as rpc:
        connect_assistant(rpc, custom(rpc("snapshot")["settings"]), "小满")
        other = rpc("agent_create", name="阿青")["id"]
        reminder = rpc(
            "routine_create",
            frequency="once",
            in_seconds=600,
            title="晒衣服",
            prompt="晒衣服",
        )
        task = rpc(
            "routine_create",
            frequency="weekly",
            weekdays=[1, 2, 3, 4, 5],
            time="09:00",
            title="每日新闻",
            mode="standalone",
            original_request="工作日早上九点，独立整理 AI 新闻给我。",
            prompt="查阅官方公告，整理过去 24 小时的 AI 新闻。每条附来源链接和发布时间，合并重复报道。\n没有更新时请说明。",
            agentId=other,
        )
        subprocess.run(
            [
                ROOT / "scripts/nsh-isolated",
                os.environ.get("NSH_BIN", str(ROOT / "toolchain/nsh/target/debug/nsh")),
                "test",
                "app/Schedules.test.tsx",
                "--target",
                "macos",
            ],
            cwd=ROOT,
            check=True,
            env={**os.environ, "JELLI_HOME": tmp, "JELLI_DAEMON": str(DAEMON)},
        )
        plans = {p["id"]: p for p in rpc("routine_list", all=True)}
        assert plans[reminder["id"]]["state"] == "cancelled"
        updated = plans[task["id"]]
        assert updated["enabled"] and updated["version"] == 4
        assert updated["prompt"] == "仅列三条新闻并附来源"
        assert updated["original_request"] == task["original_request"]
