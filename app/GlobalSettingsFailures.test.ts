import { expect, test } from "nsh/test";
import { createGlobalSettings } from "./GlobalSettings";
import { language } from "./i18n";
language.set("zh-CN");

const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test("independent read failures remain available after retry", async () => {
  const attempts: Record<string, number> = {};
  const storage = {
    async getItem(key: string): Promise<string | null> {
      attempts[key] = (attempts[key] ?? 0) + 1;
      if ((key === "appearance" || key === "chatFontSize") && attempts[key] === 1) throw Error("offline");
      return key === "chatFontSize" ? "19" : null;
    },
    async setItem(_key: string, _value: string): Promise<void> {},
  };
  const s = createGlobalSettings(false, storage);
  await flush();
  expect(s.knownAppearance()).toBe(false);
  expect(s.knownSize()).toBe(false);
  await s.retry();
  expect(s.knownAppearance()).toBe(true);
  expect(s.knownSize()).toBe(false);
  expect(s.error()).toBe("无法读取聊天字号");
  await s.retry();
  expect(s.knownSize()).toBe(true);
  expect(s.fontSize()).toBe(19);
  expect(s.error()).toBe("");
});

test("dismissing one failure keeps unrelated failures visible", async () => {
  const storage = {
    async getItem(key: string): Promise<string | null> {
      if (key === "appearance" || key === "chatFontSize") throw Error("offline");
      return null;
    },
    async setItem(_key: string, _value: string): Promise<void> {},
  };
  const s = createGlobalSettings(false, storage);
  await flush();
  expect(s.error()).toBe("无法读取外观设置");
  s.clearError();
  expect(s.error()).toBe("无法读取聊天字号");
  expect(s.canRetry()).toBe(true);
});

test("retry starts only one read and later writes cannot be overwritten", async () => {
  const read = deferred<string | null>();
  let attempts = 0;
  const storage = {
    async getItem(key: string): Promise<string | null> {
      if (key !== "chatSendMode") return null;
      if (++attempts === 1) throw Error("offline");
      return read.promise;
    },
    async setItem(_key: string, _value: string): Promise<void> {},
  };
  const s = createGlobalSettings(false, storage);
  await flush();
  const first = s.retry();
  await s.retry();
  expect(attempts).toBe(2);
  await s.chooseMode("queue");
  read.resolve("steer");
  await first;
  expect(s.sendMode()).toBe("queue");
  expect(s.error()).toBe("");
});

test("a late read does not erase a failed write", async () => {
  const read = deferred<string | null>();
  const storage = {
    getItem(key: string): Promise<string | null> { return key === "chatFontSize" ? read.promise : Promise.resolve(null); },
    async setItem(_key: string, _value: string): Promise<void> { throw Error("offline"); },
  };
  const s = createGlobalSettings(false, storage);
  await s.chooseSize(19);
  read.resolve("14");
  await flush();
  expect(s.knownSize()).toBe(false);
  expect(s.error()).toBe("无法保存聊天字号，请重试");
});
