import { expect, open, test } from "nsh/test";

for (const compact of [false, true]) {
  test(`${compact ? "composer" : "timeline"} gallery dismisses only on blank space`, async () => {
    const app = await open("./GalleryPreview.tsx", { width: 760, height: 600, platform: "macos", localeSettings: { languages: ["en"] } });
    if (compact) await app.press("Timeline");
    const stage = "id:gallery-stage";
    for (const shape of ["wide", "portrait"]) {
      await app.press(shape);
      await app.press(`Preview ${shape}.png`);
      await app.waitFor(stage);
      expect(app.shows("Previous")).toBe(false);
      expect(app.shows("Next")).toBe(false);
      const { width, height } = app.layout(stage)!;
      const blank = shape === "wide" ? { x: width / 2, y: 4 } : { x: 4, y: height / 2 };
      await app.press(stage); // Center: visible at any scale.
      await app.press("Zoom in");
      await app.waitFor("150%");
      // Just beyond the original image edge, but inside the zoomed image.
      const enlarged = shape === "wide" ? { x: width / 2, y: height / 2 + width * 100 / 360 * .6 }
        : { x: width / 2 + height * 100 / 320 * .6, y: height / 2 };
      await app.press(stage, { position: enlarged });
      await app.press("Zoom out");
      await app.waitFor("100%");
      await app.press(stage, { position: blank });
      await app.waitFor(stage, { state: "gone" });
    }
    await app.press("pair");
    await app.press("Preview wide.png");
    await app.press("Zoom in");
    await app.press("Next");
    await app.waitFor("label:portrait.png");
    await app.waitFor("100%");
    await app.press(stage);
    await app.press("Previous");
    await app.waitFor("label:wide.png");
    await app.press("100%"); // The rest of the toolbar isn't backdrop either.
    await app.press("id:gallery-content", { position: { x: 5, y: 5 } });
    await app.waitFor(stage, { state: "gone" });
    await app.press("Preview portrait.png");
    const box = app.layout(stage)!;
    await app.press(stage, { position: { x: 4, y: box.height / 2 } });
    await app.waitFor(stage, { state: "gone" });
    await app.press("Preview wide.png");
    await app.press("Close gallery");
    await app.waitFor(stage, { state: "gone" });
  }, 60000);
}
