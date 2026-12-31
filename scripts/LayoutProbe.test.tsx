import { open, test } from "nsh/test";
import options from "./probe.json";

for (const colorScheme of ["light", "dark"] as const) {
  test("layout " + colorScheme, async () => {
    const { width, height, selectors } = options;
    const app = await open("./App.tsx", { platform: "macos", width, height, colorScheme,
        reducedMotion: true, localeSettings: { languages: ["zh-CN"] } });
    for (const selector of options.ready) await app.waitFor(selector, { timeout: 12000 });
    const capture = () => Object.entries(selectors).map(([id, selector]) => {
      const box = app.layout(selector);
      if (!box) throw new Error("Missing role: " + id);
      const { x, y, width, height } = box;
      return { id, x, y, width, height };
    });
    const nodes = capture();
    await app.window("main").screenshot(options.output + "/" + colorScheme + ".png");
    if (JSON.stringify(nodes) !== JSON.stringify(capture())) throw new Error("Layout moved during capture");
    console.log("@@layout " + JSON.stringify({ colorScheme, width, height, nodes }));
  });
}
