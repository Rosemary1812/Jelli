import { signal } from "nsh";
import { expect, test } from "nsh/test";
import { firstUnread, createReadTracker, manualUnread, sidebarAgents, restorePins, restoreReadState, rosterMarker, updateReadState } from "./roster-read";

test("existing history starts read, new replies survive restart until viewed", () => {
  const main = { id: "main", lastIncomingId: "a" };
  const helper = { id: "helper", lastIncomingId: "" };
  const read = updateReadState({}, [main, helper], "");
  expect(rosterMarker(main, read, false)).toBe(null);
  const reply = { ...helper, lastIncomingId: "b" };
  const restored = restoreReadState(JSON.stringify(read));
  const unchanged = updateReadState(restored, [main, reply], "main");
  expect(unchanged).toBe(restored);
  expect(rosterMarker(reply, unchanged, false)).toBe("unread");
  expect(rosterMarker(reply, unchanged, true)).toBe("pending");
  const viewed = updateReadState(unchanged, [main, reply], "helper");
  expect(rosterMarker(reply, viewed, true)).toBe("pending");
  expect(rosterMarker(reply, viewed, false)).toBe(null);
  const later = { ...reply, lastIncomingId: "c" };
  expect(rosterMarker(later, updateReadState(viewed, [later], ""), false)).toBe("unread");
  expect(rosterMarker(later, updateReadState(viewed, [later], "helper"), false)).toBe(null);
});

test("malformed local data and an emptied transcript don't create unread dots", () => {
  const blank = { id: "helper", lastIncomingId: "" };
  expect(restoreReadState("{")).toEqual({});
  expect(restoreReadState('{"helper":12}')).toEqual({});
  const read = updateReadState({ helper: "old" }, [blank], "");
  expect(rosterMarker(blank, read, false)).toBe(null);
  expect(rosterMarker(blank, null, true)).toBe("pending");
});

test("manual reminders survive focus and pending work, including empty chats", () => {
  const agent = { id: "a", lastIncomingId: "" };
  const read = restoreReadState(JSON.stringify({ a: manualUnread }));
  expect(rosterMarker(agent, read, false)).toBe("unread");
  const reply = { ...agent, lastIncomingId: "later" };
  const focused = updateReadState(read, [reply], "a");
  expect(rosterMarker(reply, focused, true)).toBe("pending");
  expect(rosterMarker(reply, focused, false)).toBe("unread");
  expect(rosterMarker(reply, { a: "later" }, false)).toBe(null);
});

test("legacy pins no longer control the main slot", () => {
  expect(restorePins(null, "a")).toEqual([]);
  expect(restorePins('["a","c","a"]', "a")).toEqual(["c"]);
  expect(restorePins("[]", "b")).toEqual([]);
  expect(restorePins('["c","a","c"]', "b")).toEqual(["c", "a"]);
});

test("only non-main agents appear in the list, pins first even after a main switch", () => {
  const agents = ["a", "b", "c", "d"].map(id => ({ id }));
  const pins = ["d", "gone", "c", "d"];
  expect(sidebarAgents(agents, "a", pins).map(a => a.id)).toEqual(["d", "c", "b"]);
  expect(sidebarAgents(agents, "d", pins).map(a => a.id)).toEqual(["c", "a", "b"]);
});

test("read tracking persists once per change and resets at the workspace boundary", () => {
  const visible = signal("a");
  const incoming = signal("first");
  const writes: string[] = [];
  let scans = 0;
  const tracker = createReadTracker(() => {
    scans++;
    return { agents: [{ id: "a", lastIncomingId: incoming() }], visible: visible(), selected: "a" };
  }, state => writes.push(state.a));
  tracker.restore({});
  expect(tracker.read()?.a).toBe("first");
  expect(scans).toBe(1);
  visible.set("");
  incoming.set("hidden");
  expect(tracker.read()?.a).toBe("first");
  visible.set("a");
  expect(tracker.read()?.a).toBe("hidden");
  tracker.mark({ a: manualUnread });
  incoming.set("later");
  expect(tracker.read()?.a).toBe(manualUnread);
  tracker.restore(null);
  incoming.set("other");
  expect(tracker.read()).toBe(null);
  tracker.restore({ a: "other" });
  expect(tracker.read()?.a).toBe("other");
  expect(writes).toEqual(["first", "hidden", manualUnread]);
});

test("one unread cursor survives acknowledgement, more replies and overlays until switching away", () => {
  const selected = signal("main"), incoming = signal("A"), hidden = signal(false);
  const tracker = createReadTracker(() => ({
    agents: [{ id: "main", lastIncomingId: incoming() }],
    visible: hidden() ? "" : selected(), selected: selected(),
  }), () => {});
  tracker.restore({});
  expect(tracker.unreadAfter()).toBe(undefined);
  selected.set("other");
  incoming.set("B");
  incoming.set("C");
  selected.set("main");
  expect(tracker.read()?.main).toBe("C");
  expect(tracker.unreadAfter()).toBe("A");
  hidden.set(true);
  hidden.set(false);
  incoming.set("D");
  expect(tracker.unreadAfter()).toBe("A");
  selected.set("other");
  selected.set("main");
  expect(tracker.unreadAfter()).toBe(undefined);
  tracker.restore({ main: manualUnread });
  expect(tracker.unreadAfter()).toBe(undefined);
});

test("wait for the actual page boundary and skip non-incoming rows", () => {
  const reply = (id: string) => ({ id, role: "assistant", status: "sent", text: id });
  const rows = [{ ...reply("ask"), role: "user" }, { ...reply("dm"), exchangeFrom: "peer", exchangeTo: "main" },
    { ...reply("draft"), status: "streaming" }, reply("B"), reply("C")];
  expect(firstUnread(rows, "A", true)).toBe(undefined);
  expect(firstUnread([reply("A"), ...rows], "A", true)).toBe("B");
  expect(firstUnread(rows, "", true)).toBe(undefined);
  expect(firstUnread(rows, "", false)).toBe("B");
  expect(firstUnread(rows, "deleted", false)).toBe(undefined);
  expect(firstUnread([{ ...reply("file"), text: "", content: [{}] }], "", false)).toBe("file");
});
