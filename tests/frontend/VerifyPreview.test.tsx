import { expect, open, test } from "nsh/test";
import { verifyNavigation } from "./verify-navigation";

verifyNavigation("sample workspace");

test("thread: Escape keeps query, selection keeps draft, explicit send includes the reference and body", async () => {
  const app = await open("./App.tsx", { platform: "macos", reducedMotion: true });
  await app.waitFor("id:reply-answer");
  await app.press("id:reply-answer");
  await app.type("id:reply-input", "/");
  await app.waitFor("id:slash-menu");
  await app.keyboard.press("escape");
  expect(app.shows("id:slash-menu")).toBe(false);
  expect(app.value("id:reply-input")).toBe("/");
  await app.type("id:reply-input", "fore");
  await app.press("id:slash-tides");
  expect(app.value("id:reply-input")).toBe("$tides ");
  await app.type("id:reply-input", "today");
  await app.press("id:reply-send");
  await app.waitUntil(() => app.value("id:reply-input") === "" && app.shows("id:reply-panel >> $tides today"));
});

test("keyboard selects a skill; other Agent has no actions or borrowed skills", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1000, reducedMotion: true });
  await app.waitFor("id:composer");
  await app.type("id:composer", "/");
  await app.waitFor("id:slash-sample");
  await app.keyboard.press("down"); await app.keyboard.press("enter");
  expect(app.value("id:composer")).toBe("$tides ");
  await app.type("id:composer", "report"); await app.submit("id:composer");
  await app.waitUntil(() => app.texts().includes("$tides report"));
  await app.type("id:composer", "/"); await app.waitFor("id:slash-menu");
  await app.press("id:agent-阿青");
  await app.waitUntil(() => app.value("id:composer") === "");
  await app.type("id:composer", "/"); await app.submit("id:composer");
  await app.waitUntil(() => app.value("id:composer") === "" && app.texts().includes("/"));
  expect(app.shows("id:slash-menu")).toBe(false);
});

test("send literal slash text, paths and URLs", async () => {
  const app = await open("./App.tsx", { platform: "macos", reducedMotion: true });
  await app.waitFor("id:composer");
  for (const text of ["/tides", "/model", "/tmp/project", "https://example.org/a/b", "notes / ideas"]) {
    await app.type("id:composer", text);
    if (text === "/tides") { await app.waitFor("id:slash-tides"); await app.keyboard.press("escape"); }
    expect(app.shows("id:slash-menu")).toBe(false);
    await app.submit("id:composer");
    await app.waitUntil(() => app.value("id:composer") === "" && app.texts().includes(text));
  }
}, 30000);
