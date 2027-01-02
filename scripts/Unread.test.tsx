import { expect, open, test } from "nsh/test";
import options from "./live-options.json";

for (const colorScheme of ["light", "dark"] as const) {
  test(options.scene + " · " + colorScheme, async () => {
    const app = await open("./App.tsx", { platform: "macos", width: 1000,
      height: 780, colorScheme, reducedMotion: true, localeSettings: { languages: ["zh-CN"] } });
    await app.waitFor(options.selector);
    const main = options.main;
    const away = async () => {
      await app.press("id:agent-阿青");
      await app.waitFor("给阿青发消息");
    };
    const back = async () => {
      await app.press("id:agent-小满");
      await app.waitFor("给小满发消息");
    };
    expect(app.shows("id:unread-divider")).toBe(false);
    await away();
    await app.waitFor("id:corner-unread-" + main);
    await app.wait(900);
    await back();
    await app.waitFor("id:messages >> text:/19.0/");
    if (colorScheme === "dark") await app.setViewport(520, 780);
    await app.waitFor("id:unread-divider");
    expect(app.shows("id:corner-unread-" + main)).toBe(false);
    expect(app.texts().filter(text => text === "未读").length).toBe(1);
    if (colorScheme === "dark") expect(app.layout("id:messages")!.width <= 520).toBe(true);
    if (options.output) await app.window("main").screenshot(options.output + "-" + colorScheme + ".png");
    if (colorScheme === "dark") await app.setViewport(1000, 780);
    await away();
    await back();
    expect(app.shows("id:unread-divider")).toBe(false);
  });
}
