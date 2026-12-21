import { expect, open, test } from "nsh/test";
import { cropAt } from "./avatar-crop";

for (const width of [1000, 480]) {
  test(`assistant identity at ${width}px: cancel, save and reopen`, async () => {
    const app = await open("./App.tsx", { platform: "macos", localeSettings: { languages: ["zh-CN"] }, width, height: 780, colorScheme: width === 480 ? "dark" : "light", reducedMotion: true });
    await app.waitFor("编辑助手");
    await app.press("编辑助手");
    await app.waitFor("id:identity-name");
    const original = app.value("id:identity-name");
    await app.press("薄荷");
    await app.press("海星");
    await app.clear("id:identity-name");
    await app.type("id:identity-name", "未保存");
    await app.press("关闭设置");
    await app.press("编辑助手");
    expect(app.value("id:identity-name")).toBe(original);
    const animal = width === 480 ? "章鱼" : "鳐鱼";
    const color = width === 480 ? "橙色" : "海蓝";
    await app.press(color);
    await app.press(animal);
    await app.press("保存");
    await app.waitUntil(() => !app.shows("id:identity-name"));
    await app.press("编辑助手");
    await app.waitFor("id:identity-name");
    await app.waitFor("id:selected-" + animal);
    await app.waitFor("id:selected-" + color);
    await app.press("关闭设置");
  });
}

test("photo crop keeps its focus while zooming and clamps both drag axes", () => {
  const size = { width: 901, height: 601 };
  const center = cropAt(size, 1);
  expect(center).toEqual({ x: 150, y: 0, side: 601 });
  const zoom = cropAt(size, 2, center);
  expect(zoom).toEqual({ x: 300, y: 150, side: 301 });
  const corner = cropAt(size, 2, zoom, -800, 800);
  expect(corner).toEqual({ x: 600, y: 0, side: 301 });
  expect(cropAt(size, 1, corner)).toEqual({ x: 300, y: 0, side: 601 });
  expect(cropAt({ width: 1, height: 100 }, 4)).toEqual({ x: 0, y: 50, side: 1 });
});
