"""Drive the disposable daemon through public RPCs. No direct database writes."""
import json
from pathlib import Path
import shlex
import sys
import time

from harness_engine import PROGRESS, CREATE_QUESTION, EVENT_QUESTION, EVENT_TYPE


TASKS = {"任务委派": "approval", "执行中": "running", "已完成": "completed", "事项记录": "completed",
         "事项进度": "review", "执行失败": "failed", "已停止": "cancelled"}
SCENES = set(TASKS) | {"任务来源", "正在回复", "文件", "交互页面", "请示频道", "会话恢复", "消息重试", "创建助手"}
QUESTION = "帮我汇总沿岸站点的水温。"


def wait(rpc, scene, predicate):
    deadline = time.monotonic() + 12
    while True:
        view = rpc("snapshot")
        if predicate(view):
            return view
        if time.monotonic() >= deadline:
            states = [(task["status"], task["error"]) for task in view["tasks"]]
            raise TimeoutError(f'{scene} 未就绪：{view["main_status"]} {view["error"]} {states}')
        time.sleep(.08)


def _ask(rpc, scene, text=QUESTION):
    rpc("chat", id="question", text=text)
    wait(rpc, scene, lambda s: s["main_status"] == "idle" and
         any(m["id"] == "reply:question" for m in s["messages"]))


def _delegate(rpc, scene, helper):
    # The worker keeps the requested script. The requester must also handle
    # the automatic task report, even when the worker is blocked or fails.
    config = rpc("snapshot")["settings"]
    progress = scene == "事项进度"
    config["acp_args"] = [config["acp_args"][0], "配置说明" if progress else "委派说明"]
    rpc("settings", **config)
    goal = PROGRESS["goal"] if progress else "按站点计算平均水温，并返回汇总报告。"
    _ask(rpc, scene, goal if progress else QUESTION)
    tid = rpc("task_start", target_id=helper, title=PROGRESS["title"] if progress else "汇总沿岸水温记录",
              goal=goal)["id"]

    def await_task(status):
        view = wait(rpc, scene, lambda s: any(t["id"] == tid and t["status"] == status
                                              for t in s["tasks"]))
        return next(t for t in view["tasks"] if t["id"] == tid)

    if scene == "已停止":
        await_task("running")
        rpc("task_stop", id=tid)
    elif scene in ("已完成", "事项记录"):
        task = await_task("review")
        rpc("task_review", id=tid, accept=True, requirements_revision=task["revision"],
            worker_request_id=task["turn"], summary="已核对三站点水温", evidence=[task["result"]])
    await_task(TASKS[scene])
    wait(rpc, scene, lambda s: s["main_status"] == "idle")


def _report():
    # A self-contained one-page PDF so the system preview can open the file.
    text = b"BT /F1 14 Tf 36 220 Td (Water temperature: 18.6 C) Tj ET"
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 260] "
        b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length %d >>\nstream\n%s\nendstream" % (len(text), text),
    ]
    pdf = b"%PDF-1.4\n"
    count = len(objects) + 1
    table = b"xref\n0 %d\n0000000000 65535 f \n" % count
    for number, obj in enumerate(objects, 1):
        table += b"%010d 00000 n \n" % len(pdf)
        pdf += b"%d 0 obj\n%s\nendobj\n" % (number, obj)
    return pdf + table + b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (count, len(pdf))


def replying_peer():
    # Publish a complete paragraph, but keep the turn live. The desktop only
    # exposes text after message_end, even when the engine emits text deltas.
    def send(**event):
        print(json.dumps(event), flush=True)

    for line in sys.stdin:
        packet = json.loads(line)
        command = packet["type"]
        if command == "get_state":
            send(type="response", id="state", success=True, data={})
        elif command == "prompt":
            send(type="agent_start")
            send(type="message_start", message={"role": "assistant"})
            send(type="message_end", message={"role": "assistant", "content": "已整理好 **3 个站点** 的水温记录，"})
            send(type="message_start", message={"role": "assistant"})
        elif command == "steer":
            send(type="response", command="steer", id=packet["id"], success=True)
            send(type="message_end", message={"role": "assistant", "content": "收到，已记录你的要求。"})
            send(type="agent_settled", aborted=False)
        elif command == "abort":
            send(type="agent_settled", aborted=True)


def _peer(home, name, source, code):
    # Native adapters require an executable. A shell launcher also supports
    # interpreter paths with spaces and forwards all adapter arguments.
    peer = home / name
    script = f"import sys; sys.path.insert(0, {str(source)!r})\n{code}"
    argv = shlex.join([sys.executable, "-B", "-c", script])
    peer.write_text(f'#!/bin/sh\nexec {argv} "$@"\n')
    peer.chmod(0o700)
    return str(peer)


def _replying(home, rpc, scene):
    peer = _peer(home, "sample-pi", Path(__file__).resolve().parent,
                 "from harness_fixtures import replying_peer\nreplying_peer()")
    rpc("settings", **dict(rpc("snapshot")["settings"], kernel="pi", pi_path=peer))
    rpc("chat", id="question", text=QUESTION)
    wait(rpc, scene, lambda s: s["main_status"] == "running" and
         any("已整理好" in m["text"] for m in s["messages"]))


def _recovery(home, rpc, scene):
    # Writer conflicts require the real Codex adapter. Reuse the local protocol
    # peer from the daemon recovery tests, never the user's installed Codex.
    peer = _peer(home, "sample-codex", Path(__file__).resolve().parents[1] / "tests",
                 f"from pathlib import Path\nfrom recovery import codex\nhome = Path({str(home)!r})\n"
                 "codex(home, (home / 'mode').read_text())")
    mode = home / "mode"
    mode.write_text("complete")
    rpc("settings", **dict(rpc("snapshot")["settings"], kernel="codex", codex_path=peer))
    _ask(rpc, scene, "先确认能否读取观测记录。")
    mode.write_text("active-writer")
    rpc("chat", id="blocked", text=QUESTION)
    wait(rpc, scene, lambda s: s["main_status"] == "error" and "active writer" in s["error"])


def creation_cards(state):
    """Read the two real creation messages and a non-creation event from the daemon."""
    by_id = {a["id"]: a["name"] for a in state["agents"]}
    cards = [m for m in state["messages"] if m.get("agent_created")]
    assert [by_id[m["related_agent_id"]] for m in cards] == ["复习助手", "写作助手"]
    assert all(m["role"] == "agent" and m["status"] == "sent" and not m["text"]
               and not m["related_task_id"] for m in cards)
    ordinary = [m for m in state["messages"] if m["role"] == "agent"
                and by_id.get(m.get("related_agent_id")) == "阿青" and not m["related_task_id"]]
    assert len(ordinary) == 1
    event, = ordinary
    assert event["status"] == "sent" and not event["text"] and not event.get("agent_created")
    return {"study": cards[0]["id"], "writing": cards[1]["id"], "event": event["id"]}


def _creation(rpc, scene, helper_id):
    # Full access is confined to these disposable sample agents and permits the
    # controlled ACP peer to exercise the real authenticated tool path.
    main = rpc("snapshot")["main_agent_id"]
    rpc("set_permission", mode="full")
    rpc("set_permission", agentId=helper_id, mode="full")
    rpc("event_rule_create", name="普通事件通知", event_type=EVENT_TYPE,
        source_agent_id=helper_id, target_id=main, prompt_template="处理一条普通事件。", permission="ask")
    _ask(rpc, scene, CREATE_QUESTION)
    rpc("chat", agentId=helper_id, id="ordinary-event", text=EVENT_QUESTION)
    state = wait(rpc, scene, lambda s: s["main_status"] == "idle" and
                 any(a["id"] == helper_id and a["status"] == "idle" for a in s["agents"]) and
                 any(m["text"] == "普通事件已处理。" for m in s["messages"]))
    creation_cards(state)


def prepare(home, scene, rpc, helper_id):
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
                tasks[title] = rpc("task_start", target_id=helper_id, title=title, goal=title)["id"]
            wait(rpc, scene, lambda s: s["main_status"] == "idle" and
                 sum(m["role"] == "assistant" for m in s["messages"]) == count)
        return
    if scene in TASKS:
        _delegate(rpc, scene, helper_id)
    elif scene == "创建助手":
        _creation(rpc, scene, helper_id)
    elif scene == "正在回复":
        _replying(home, rpc, scene)
    elif scene == "会话恢复":
        _recovery(home, rpc, scene)
    elif scene == "消息重试":
        workspace = Path(rpc("snapshot")["settings"]["workspace"]).resolve()
        if not workspace.is_relative_to(home.resolve()):
            raise RuntimeError("测试工作目录不在隔离目录内")
        marker = workspace / ".harness-offline"
        marker.touch(exist_ok=False)
        try:
            rpc("chat", id="question", text=QUESTION)
            view = wait(rpc, scene, lambda s: any(m["id"] == "question" and m["status"] == "not_sent"
                                                  for m in s["messages"]))
        finally:
            marker.unlink()
        rpc("recover_session", session=view["pi_session"], fresh=False)
    elif scene == "请示频道":
        _ask(rpc, scene)
        rpc("channel_set_enabled", enabled=True)
        rpc("task_ask", agentId=helper_id, channel=True, question="需要汇总哪些站点的水温？",
            options=["全部站点", "仅北岸"])
        wait(rpc, scene, lambda s: s["channel_pending"] == 1)
    elif scene == "文件":
        _ask(rpc, scene)
        report = home / "水温汇总.pdf"
        report.write_bytes(_report())
        table = home / "沿岸观测记录—三站点历史数据对照与异常备注（最终修订版）.csv"
        table.write_text("站点,平均水温 (°C)\n北岸,18.4\n东湾,19.2\n南港,18.2\n")
        rpc("present_files", files=[{"path": str(p)} for p in (report, table)])
        wait(rpc, scene, lambda s: any(c["kind"] == "files" for m in s["messages"] for c in m["content"]))
    elif scene == "交互页面":
        _ask(rpc, scene)
        rpc("present_ui", ui_id="demo-page", title="沿岸观测 · 三站点水温",
            html='<h3>水温记录</h3><p>北岸　18.4 °C</p><p>东湾　19.2 °C</p><p>南港　18.2 °C</p>'
                 '<button onclick="window.jelli.submit(\'confirm\',{})">确认数据</button>')
        wait(rpc, scene, lambda s: any(c["id"] == "demo-page" for m in s["messages"] for c in m["content"]))
    else:
        raise ValueError(f"未知场景：{scene}")
