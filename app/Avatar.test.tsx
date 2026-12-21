import { expect, open, test } from "nsh/test";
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

const idle: AvatarSnapshot = { mainStatus: "idle", error: "", messages: [], tasks: [], approvals: [] };
const message = (status: string, text = "", role = "assistant") => ({ content: [], id: "message", relatedAgentId: "", relatedTaskId: "", statusDetail: "", role, status, text, replyTo: "", at: "", editedAt: "", editHistory: [], exchangeFrom: "", exchangeTo: "", agentProse: false });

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

for (const reducedMotion of [false, true]) {
  test(`avatar state changes and reduced motion=${reducedMotion}`, async () => {
    const app = await open("./AvatarPreview.tsx", { platform: "macos", width: 800, height: 600, reducedMotion });
    const states: AvatarState[] = ["thinking", "responding", "waiting", "failed", "interrupted", "working", "queued", "sending", "idle"];
    for (const state of states) {
      await app.press(`id:select-${state}`);
      await app.waitFor(`id:preview-avatar-${state}-${reducedMotion ? "still" : "animated"}`);
    }
    await app.press("id:toggle-motion");
    await app.waitFor("id:preview-avatar-idle-still");
    await app.press("id:toggle-motion");
    await app.waitFor(`id:preview-avatar-idle-${reducedMotion ? "still" : "animated"}`);
  });
}
