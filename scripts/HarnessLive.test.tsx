import { open, test } from "nsh/test";
import options from "./live-options.json";

for (const colorScheme of ["light", "dark"] as const) {
  test(options.scene + " · " + colorScheme, async () => {
    const app = await open("./App.tsx", { platform: "macos", width: 1000, height: 780,
      colorScheme, reducedMotion: true, localeSettings: { languages: ["zh-CN"] } });
    await app.waitFor("id:avatar");
    await app.waitFor(options.selector, { timeout: 12000 });
    if (options.output) await app.window("main").screenshot(options.output + "-" + colorScheme + ".png");
    if (options.scene === "审批断线") {
      await app.waitFor("id:reconnect", { state: "gone", timeout: 12000 });
      await app.waitFor("允许一次");
    }
    // Both hosts use the same isolated daemon. Only advance the last one.
    if (options.scene === "三个审批" && colorScheme === "dark") {
      await app.press("允许一次");
      await app.waitFor("text:2 / 3");
    }
  });
}
