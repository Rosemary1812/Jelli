"""Measure Jelli's desktop RPC path using disposable databases and no model calls.

Build with cargo build --release -p jelli. Pass --daemon to compare another
checkout. Time includes local HTTP through receipt of the body, before decoding.
"""
import argparse
import contextlib
import copy
import http.client
import json
import math
import os
from pathlib import Path
import sqlite3
import statistics
import subprocess
import tempfile
import time

from legacy_workspace import write_legacy_workspace

ROOT = Path(__file__).resolve().parents[1]


@contextlib.contextmanager
def running(binary, home, *, poll_seconds=.05):
    endpoint = home / "endpoint.json"
    endpoint.unlink(missing_ok=True)
    # Keep both generations of the daemon in this disposable workspace.
    extension = str(ROOT / "extensions/coordinator.mjs")
    env = dict(os.environ, JELLI_HOME=str(home), PERSONAL_HOME=str(home),
               JELLI_EXTENSION=extension, PERSONAL_EXTENSION=extension)
    with subprocess.Popen([binary], env=env, stdout=subprocess.DEVNULL) as proc:
        try:
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    raise RuntimeError(f"daemon exited with {proc.returncode}")
                if endpoint.exists():
                    break
                time.sleep(poll_seconds)
            else:
                raise TimeoutError("No local daemon endpoint after 30 seconds")
            address = json.loads(endpoint.read_bytes())

            def rpc(method, **args):
                body = json.dumps(dict(method=method, args=args))
                headers = {"Authorization": "Bearer " + address["token"],
                           "Content-Type": "application/json"}
                start = time.perf_counter_ns()
                with contextlib.closing(http.client.HTTPConnection(address["address"], timeout=30)) as c:
                    c.request("POST", "/rpc", body, headers)
                    raw = c.getresponse().read()
                ms = (time.perf_counter_ns() - start) / 1e6
                value = json.loads(raw)
                if "error" in value:
                    raise RuntimeError(value["error"])
                return value["result"], ms, len(raw)

            yield rpc
            rpc("daemon_exit")
            proc.wait(timeout=5)
        finally:
            if proc.poll() is None:
                proc.terminate()


def seed(binary, home, count, *, thread=False, agents=1, exchanges=False, receipts=0):
    with running(binary, home) as rpc:
        agent = rpc("snapshot")[0]["main_agent_id"]
    database = home / "jelli.sqlite"
    if not database.exists():
        database = home / "personal.sqlite"
    with sqlite3.connect(database) as db:
        data = json.loads(db.execute("SELECT body FROM agents_workspace WHERE id=1").fetchone()[0])
        member = data["members"][agent]
        member["settings"].update(kernel="codex", name="Benchmark")
        member["messages"] = [
            dict(id=str(i), role="assistant", text="x" * 1024, reply_to="0" if thread and i else "", status="sent", at=str(1700000000+i))
            for i in range(count)
        ]
        for i in range(1, agents):
            peer = copy.deepcopy(member)
            peer.update(id=f"peer-{i}", session=f"session-{i}")
            peer["settings"]["name"] = f"Peer {i}"
            if exchanges:
                for row in peer["messages"][::5]:
                    row.update(exchange_from=peer["id"], exchange_to=agent)
            data["members"][peer["id"]] = peer
        # Ordinary desktop chat does not generate these. CLI / agent callers
        # can accumulate one per request with an explicit idempotency key.
        data["receipts"] = {
            f"false:{agent}:prior-{i}": dict(
                method="chat", result=None,
                input=dict(agentId=agent, text="x" * 1024, request_id=f"prior-{i}"))
            for i in range(receipts)
        }
        write_legacy_workspace(db, data)
    return agent


def summary(samples):
    durations = sorted(ms for ms, _ in samples)
    return dict(p50_ms=round(statistics.median(durations), 3),
                p95_ms=round(durations[math.ceil(.95*len(samples))-1], 3),
                median_bytes=statistics.median(size for _, size in samples))


def measure(binary, count, repeats, *, thread=False, agents=1, exchanges=False, receipts=0, raw=False):
    with tempfile.TemporaryDirectory() as folder:
        home = Path(folder)
        agent = seed(binary, home, count, thread=thread, agents=agents, exchanges=exchanges, receipts=receipts)
        with running(binary, home) as rpc:
            samples = {name: [] for name in ("open", "unchanged", "rename", "refresh")}
            if receipts:
                samples.update(new_request=[], replay=[])
            for i in range(repeats + 1):
                def sample(label, method, **args):
                    value, ms, size = rpc(method, agentId=agent, **args)
                    if i:
                        samples[label].append((ms, size))
                    return value
                page = sample("open", "snapshot", includeExchanges=True, desktop=True)
                state = page.get("snapshot", page)
                received = ((count + 4) // 5) * (agents - 1) if exchanges else 0
                assert state["messages"][-received-1]["id"] == str(count-1)
                if "snapshot" in page:
                    assert len(state["messages"]) == min(count, 100) + received
                    assert len(page["context"]) == int(thread and count > 100)
                assert len(state["agents"]) == agents
                since = dict(includeExchanges=True, desktop=True, knownSequence=state["sequence"])
                if "snapshot" in page:
                    since["cursor"] = {field: page[field] for field in ("start", "end", "epoch")}
                unchanged = sample("unchanged", "snapshot", **since)
                assert unchanged is None or unchanged["sequence"] == state["sequence"]
                name = f"Benchmark {i}"
                sample("rename", "rename_agent", name=name)
                changed = sample("refresh", "snapshot", **since)
                assert changed.get("snapshot", changed)["settings"]["name"] == name
                if "snapshot" in page:
                    assert not changed["snapshot"]["messages"] and changed["reuse_exchanges"]
                if receipts:
                    args = dict(name=f"Unique {i}", request_id=f"new-{i}")
                    assert sample("new_request", "rename_agent", **args) is True
                    assert sample("replay", "rename_agent", **args) is True
            if raw:
                return samples
            return {name: summary(values) for name, values in samples.items()}


def startup(binary, count, repeats, *, raw=False):
    """Wall time through a compatibility probe and first page, with no UI.

    The first launch uses the old schema in both versions. The second uses
    the same directory after a clean exit. The endpoint check polls every
    2 ms. Both responses include Python JSON decoding in this metric.
    """
    samples = {"first_start": [], "restart": []}
    for i in range(repeats + 1):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            agent = seed(binary, home, count)
            for label in samples:
                start = time.perf_counter_ns()
                with running(binary, home, poll_seconds=.002) as rpc:
                    probe, _, size = rpc("snapshot", probe=True)
                    page, _, body = rpc("snapshot", desktop=True, agentId=agent, includeExchanges=True)
                    elapsed = (time.perf_counter_ns() - start) / 1e6
                    assert probe["daemon_protocol"]
                    assert page.get("snapshot", page)["messages"][-1]["id"] == str(count - 1)
                    if i:
                        samples[label].append((elapsed, size + body))
    return samples if raw else {name: summary(values) for name, values in samples.items()}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--daemon", type=Path, default=ROOT / "target/release/jelli-daemon")
    parser.add_argument("--counts", type=int, nargs="+", default=[100, 1000, 10000])
    parser.add_argument("--repeats", type=int, default=21)
    parser.add_argument("--thread", action="store_true", help="All replies refer to the first message")
    parser.add_argument("--agents", type=int, default=1, help="Independent histories of the same size")
    parser.add_argument("--exchanges", action="store_true", help="Every fifth peer row is a private exchange")
    parser.add_argument("--receipts", type=int, default=0, help="Add historical request IDs and time write and replay")
    parser.add_argument("--startup", action="store_true", help="Time startup and restart instead of warm RPCs")
    parser.add_argument("--raw", action="store_true", help="Emit each [ms, bytes] pair instead of summaries")
    options = parser.parse_args()
    if min(*options.counts, options.repeats, options.agents) < 1:
        parser.error("counts, repeats and agents must be positive")
    if options.exchanges and options.agents < 2:
        parser.error("--exchanges requires --agents of at least 2")
    if options.receipts < 0:
        parser.error("--receipts cannot be negative")
    if options.startup and (options.thread or options.agents != 1 or options.receipts):
        parser.error("--startup uses one ordinary conversation")
    for n in options.counts:
        binary = options.daemon.resolve()
        result = (startup(binary, n, options.repeats, raw=options.raw) if options.startup else
                  measure(binary, n, options.repeats, thread=options.thread, agents=options.agents,
                          exchanges=options.exchanges, receipts=options.receipts, raw=options.raw))
        print(json.dumps(dict(messages=n, runs=options.repeats, agents=options.agents,
                              thread=options.thread, exchanges=options.exchanges, receipts=options.receipts, **result)), flush=True)
