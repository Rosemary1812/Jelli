import { expect, test } from "nsh/test";
import { manualUnread, restorePins, restoreReadState, rosterMarker, updateReadState } from "./roster-read";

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

test("restoring pins preserves an empty list and never promotes a new main", () => {
  expect(restorePins(null, "a")).toEqual(["a"]);
  expect(restorePins("[]", "b")).toEqual([]);
  expect(restorePins('["c","a","c"]', "b")).toEqual(["c", "a"]);
});
