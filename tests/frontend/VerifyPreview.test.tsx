import { expect, open, test } from "nsh/test";
import { verifyNavigation } from "./verify-navigation";

verifyNavigation("sample workspace");

test("thread command menu gets Escape before the thread; clicking a choice keeps it local", async () => {
  const app = await open("./App.tsx", { platform: "macos", reducedMotion: true });
  await app.waitFor("id:reply-answer");
  await app.press("id:reply-answer");
  await app.type("id:reply-input", "/");
  await app.waitFor("id:slash-menu");
  await app.keyboard.press("escape");
  expect(app.shows("id:slash-menu")).toBe(false);
  expect(app.value("id:reply-input")).toBe("/");
  await app.type("id:reply-input", "p");
  await app.press("id:slash-permissions");
  await app.waitFor("id:reply-permission-ask");
  await app.keyboard.press("escape");
  expect(app.value("id:reply-input")).toBe("");
});

test("send literal slashes, including a dismissed command, as chat text", async () => {
  const app = await open("./App.tsx", { platform: "macos", reducedMotion: true });
  await app.waitFor("id:composer");
  for (const text of ["/model", "/tmp/project", "https://example.org/a/b", "notes / ideas"]) {
    await app.type("id:composer", text);
    if (text === "/model") {
      await app.waitFor("id:slash-model");
      await app.keyboard.press("escape");
    }
    expect(app.shows("id:slash-menu")).toBe(false);
    await app.submit("id:composer");
    await app.waitUntil(() => app.value("id:composer") === "" && app.texts().includes(text));
  }
}, 30000);
