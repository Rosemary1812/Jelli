import { expect, open, test } from "nsh/test";

// python3 tests/ui_fixture.py --long-exchange
// The final bubble is taller than the viewport and crosses its lower edge on entry.
test("a scrolling exchange stays clear of Close and its final line clears the fade", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1000, height: 650, reducedMotion: true });
  await app.waitFor("id:exchange-msg-5");
  await app.press("id:exchange-msg-5");
  await app.waitFor("id:private-msg-6");
  const list = app.layout("id:exchange-messages")!;
  const edge = list.y + list.height;
  const closeY = app.layout("id:close-exchange")!.y;
  const bubbleBottom = () => {
    const bubble = app.layout("id:private-msg-6")!;
    return bubble.y + bubble.height;
  };
  expect(bubbleBottom() > edge).toBe(true);
  expect(closeY - edge >= 12).toBe(true);
  await app.scroll("id:exchange-messages", 6000);
  await app.waitUntil(() => bubbleBottom() <= edge - 16);
  expect(app.layout("id:close-exchange")!.y).toBe(closeY);
  await app.press("id:close-exchange");
  await app.waitFor("id:composer");
});
