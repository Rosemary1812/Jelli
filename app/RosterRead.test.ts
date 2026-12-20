import { expect, test } from "nsh/test";
import { restoreReadState, rosterMarker, updateReadState } from "./roster-read";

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
