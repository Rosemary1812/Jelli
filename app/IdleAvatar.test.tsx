import { expect, open, test } from "nsh/test";

// Run headless with tests/ui_fixture.py. A visible but inactive window
// still receives workspace updates, even when its idle avatar is at rest.
test("idle motion stops when switching apps and resumes on return", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1000, height: 780, reducedMotion: false });
  await app.waitFor("id:header-avatar-idle-animated");
  await app.setLifecycle("inactive");
  await app.waitFor("id:header-avatar-idle-still");
  await app.setLifecycle("background");
  expect(app.shows("id:header-avatar-idle-still")).toBe(true);
  await app.setLifecycle("active");
  await app.waitFor("id:header-avatar-idle-animated");
});
