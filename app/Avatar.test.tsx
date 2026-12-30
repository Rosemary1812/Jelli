import { type App, expect, open, test } from "nsh/test";
import { followPointer, photoPose } from "./Avatar";
import { avatarState, type AvatarSnapshot, type AvatarState } from "./avatar-state";
import { createAvatarMotion } from "./avatar-art";
import { marineColors, marinePaint } from "./marine-paint";
import { mascots, mascotForAgent, mascotTint, swimmingPath } from "./sea-mascots";

test("saved colors follow the new palette independently of the animal", () => {
  expect(mascotTint("star", "#83b9dd85")).toBe(mascots.ray.fill);
  expect(mascotTint("star", mascots.ray.fill)).toBe(mascots.ray.fill);
  expect(mascotTint("star", "")).toBe(mascots.star.fill);
});

test("saved tint IDs render as solid Coral Sea colors", () => {
  expect(marineColors.map(color => marinePaint(color.tint))).toEqual([
    "#ff585c", "#ff9350", "#ffce45", "#19c4ae", "#399cf5", "#6675ee",
  ]);
  expect(marinePaint(mascotTint("star", "#83b9dd85"))).toBe("#399cf5");
  expect(marinePaint("#123456ff")).toBe("#123456ff");
});

test("the main agent and companions retain their marine identity", () => {
  expect(mascotForAgent("main", "main")).toBe("octopus");
  const kinds = ["a", "b", "c", "d", "e"].map(id => mascotForAgent(id, "main"));
  expect(new Set(kinds).size).toBe(5);
  for (const kind of kinds.concat("octopus")) {
    expect(mascots[kind].eyes.length).toBe(2);
    expect(swimmingPath(kind, 1) === swimmingPath(kind, 2)).toBe(false);
  }
});

test("changing state preserves the visible pose and pausing stops ambient motion", () => {
  const frame = createAvatarMotion("idle");
  frame("thinking", 100, true);
  const before = frame("thinking", 250, true);
  expect(frame("responding", 250, true)).toEqual(before);
  expect(frame("responding", 1000, false)).toEqual(frame("responding", 1800, false));
  expect(frame("idle", 1800, true).eyeHeight < .25).toBe(true);
});

test("eyes turn toward a new pointer and settle after it leaves", () => {
  const idle = { x: 0, y: 0, attention: 0 };
  const left = followPointer(idle, { x: -1, y: 0 }, 65);
  expect(left.x < 0 && left.attention > 0).toBe(true);
  const right = followPointer(left, { x: 1, y: -1 }, 130);
  expect(right.x > 0 && right.y < 0).toBe(true);
  expect(followPointer(right, undefined, 350)).toEqual(idle);
});

const idle: AvatarSnapshot = { mainStatus: "idle", error: "", messages: [], tasks: [], approvals: [] };
const message = (status: string, text = "", role = "assistant") => ({ content: [], id: "message", relatedAgentId: "", relatedTaskId: "", statusDetail: "", role, status, text, replyTo: "", at: "", editedAt: "", editHistory: [], exchangeFrom: "", exchangeTo: "", agentProse: false, agentCreated: false });

test("avatar follows live work, not historical text or completed tasks", () => {
  expect(avatarState(idle)).toBe("idle");
  expect(avatarState({ ...idle, mainStatus: "running", messages: [message("sent", "older reply"), message("streaming")] })).toBe("thinking");
  expect(avatarState({ ...idle, mainStatus: "running", messages: [message("streaming", "new reply")] })).toBe("responding");
  expect(avatarState({ ...idle, messages: [message("queued", "next", "user")] })).toBe("queued");
  expect(avatarState(idle, true)).toBe("sending");
  expect(avatarState(idle, false, true)).toBe("failed");
  expect(avatarState({ ...idle, mainStatus: "stopping" })).toBe("interrupted");
  expect(avatarState({ ...idle, messages: [message("interrupted")] })).toBe("interrupted");
  expect(avatarState({ ...idle, messages: [message("failed"), message("sent", "recovered")] })).toBe("idle");
  expect(avatarState({ ...idle, mainStatus: "running", approvals: [{ id: "request", taskId: "task", method: "approval", detail: "", status: "pending", category: "", options: [], answer: "", answeredBy: "", taskRevision: 0, eventChainDepth: 0 }] })).toBe("waiting");
  const task = { permissionCeiling: "", model: "", handoff: false, originalGoal: "", eventChainDepth: 0, requesterId: "", assigneeId: "", parentId: "", id: "task", title: "", goal: "", cwd: "", status: "running", session: "", turn: "", revision: 1, result: "", trace: "", review: "", error: "" };
  expect(avatarState({ ...idle, tasks: [task] })).toBe("working");
  expect(avatarState({ ...idle, tasks: [{ ...task, status: "completed" }] })).toBe("idle");
});

async function expectMotion(app: App, moving: boolean) {
  // Headless counts changed frames. On macOS compare the rendered frames directly.
  const frame = () => {
    try { return app.workCounts().commits; }
    catch (error) {
      if ((error as { code?: string }).code !== "ERR_NSH_TEST_UNSUPPORTED") throw error;
      return app.screenshot();
    }
  };
  await app.clock!.runFor(250); // Finish any button press feedback.
  const before = await frame();
  await app.clock!.runFor(200);
  const after = await frame();
  if (moving) expect(after).not.toEqual(before);
  else expect(after).toEqual(before);
}

for (const reducedMotion of [false, true]) {
  test(`avatar state changes and reduced motion=${reducedMotion}`, async () => {
    const app = await open("./AvatarPreview.tsx", { platform: "macos", width: 800, height: 600, reducedMotion, clock: {} });
    const states: AvatarState[] = ["thinking", "responding", "waiting", "failed", "interrupted", "working", "queued", "sending", "idle"];
    for (const state of states) {
      await app.press(`id:select-${state}`);
      await app.waitFor(`id:preview-custom-photo-${state}-${reducedMotion ? "still" : "animated"}`);
      await app.waitFor(`id:preview-avatar-${state}-${reducedMotion ? "still" : "animated"}`);
    }
    await expectMotion(app, !reducedMotion);
    await app.press("id:toggle-motion");
    await app.waitFor("id:preview-avatar-idle-still");
    await app.waitFor("id:preview-custom-photo-idle-still");
    await expectMotion(app, false);
    await app.press("id:toggle-motion");
    await app.waitFor(`id:preview-avatar-idle-${reducedMotion ? "still" : "animated"}`);
    await app.waitFor(`id:preview-custom-photo-idle-${reducedMotion ? "still" : "animated"}`);
    await expectMotion(app, !reducedMotion);
  }, 120000);
}

test("photo poses stay still at rest and one-shot gestures settle", () => {
  const rest = { x: 0, y: 0, angle: 0, scale: 1 };
  expect(photoPose("idle", 300)).toEqual(rest);
  expect(photoPose("thinking", 800).angle).toBe(5);
  expect(photoPose("thinking", 2400).angle).toBe(-5);
  expect(photoPose("responding", 350).y < 0).toBe(true);
  expect(photoPose("working", 875).y > 0).toBe(true);
  expect(photoPose("waiting", 320)).toEqual({ ...rest, angle: 10, scale: 1.06 });
  expect(photoPose("waiting", 3000)).toEqual(photoPose("waiting", 320));
  expect(photoPose("failed", 40).x > 0).toBe(true);
  expect(photoPose("failed", 120).x < 0).toBe(true);
  expect(Math.abs(photoPose("failed", 5000).x)).toBe(0);
});

test("a fast send reacts once, then a completed reply lands in two diminishing hops", () => {
  const frame = createAvatarMotion("idle");
  frame("sending", 0, true);
  expect(frame("sending", 90, true).jump < 0).toBe(true);
  frame("queued", 100, true);
  frame("thinking", 150, true);
  const peak = frame("thinking", 300, true);
  expect(peak.jump).toBe(1);
  expect(peak.eyeHeight > 1).toBe(true);
  frame("responding", 650, true);
  frame("idle", 1000, true);
  expect(frame("idle", 1300, true).jump).toBe(1);
  expect(frame("idle", 1710, true).jump).toBe(.6);
  expect(frame("idle", 2000, true).jump).toBe(0);
});

test("the eyes lead the body, glance both ways and double blink", () => {
  const frame = createAvatarMotion("idle");
  const lead = frame("idle", 790, true);
  expect(lead.gazeX > 4 && lead.angle < 2).toBe(true);
  expect(frame("idle", 980, true).angle > 4).toBe(true);
  expect(frame("idle", 4100, true).gazeX < -4).toBe(true);
  expect(frame("idle", 6230, true).eyeHeight < .2).toBe(true);
  expect(frame("idle", 6360, true).eyeHeight).toBe(1);
  expect(frame("idle", 6490, true).eyeHeight < .2).toBe(true);
});

test("work turns once through interruptions and never replays after a pause", () => {
  const frame = createAvatarMotion("idle");
  frame("working", 0, true);
  const back = frame("working", 480, true);
  expect(back.turn).toBe(Math.PI);
  expect(back.boost).toBe(1);
  expect(frame("waiting", 480, true)).toEqual(back);
  expect(frame("waiting", 750, true).turn > Math.PI).toBe(true);
  const front = frame("waiting", 1000, true);
  expect(front.turn).toBe(0);
  expect(front.lean).toBe(1);
  frame("working", 1100, true);
  expect(frame("working", 1400, true).turn > 0).toBe(true);
  expect(frame("working", 1400, false).turn).toBe(0);
  expect(frame("working", 1500, true).turn).toBe(0);
});

test("the roster completes a short reply or half turn before sleeping", async () => {
  const app = await open("./AvatarPreview.tsx", { platform: "macos", width: 800, height: 600, reducedMotion: false, clock: {} });
  for (const state of ["responding", "working"]) {
    expect(app.shows("id:preview-roster-idle-still")).toBe(true);
    await app.press("id:select-" + state);
    await app.clock!.runFor(state === "responding" ? 10 : 480);
    await app.press("id:select-idle");
    await app.clock!.runFor(320);
    expect(app.shows("id:preview-roster-idle-animated")).toBe(true);
    await app.clock!.runFor(900);
    expect(app.shows("id:preview-roster-idle-still")).toBe(true);
  }
});
