import { expect, open, test } from "nsh/test";
import { language } from "./i18n";
import { failureLabel } from "./MessageRetry";

test("retry labels distinguish a writer conflict from a disconnected network", () => {
  const original = language();
  language.set("zh-CN");
  try {
    expect(failureLabel("thread 123 already has an active writer")).toBe("对话已在别处打开，请先在那里关闭");
    expect(failureLabel("ENETUNREACH")).toBe("网络中断，消息未发出");
    expect(failureLabel("thread foo unexpected error")).toBe("消息未发出");
  } finally {
    language.set(original);
  }
});

// tests/acp.py --retry-ui restores the missing engine before the retry.
test("retry the original message without submitting the current draft", async () => {
  const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width: 520, height: 680 });
  await app.waitFor("id:retry-missing");
  expect(app.shows("id:reconnect")).toBe(false);
  await app.type("id:composer", "保留这份草稿");
  await app.hover("id:retry-missing");
  await app.waitFor("text:重新发送");
  await app.press("id:retry-missing");
  await app.waitUntil(() => !app.shows("id:retry-missing"));
  expect(app.value("id:composer")).toBe("保留这份草稿");
});
