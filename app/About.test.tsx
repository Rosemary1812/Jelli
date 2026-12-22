import { expect, open, test } from "nsh/test";

test("About opens the project, guide, feedback and developer links", async () => {
  const app = await open("./AboutPreview.tsx", { platform: "macos", width: 672, height: 640, reducedMotion: true });
  await app.waitFor("A personal workspace for local AI agents.");
  for (const label of ["GitHub", "Guide", "Feedback", "Rosemary1812"]) await app.press(label);
  const repo = "https://github.com/Rosemary1812/Jelli";
  expect(app.openedUrls()).toEqual([repo, repo + "/blob/main/docs/guide.md", repo + "/issues", "https://github.com/Rosemary1812"]);
  await app.failOpenUrls(repo + "/*");
  await app.press("Guide");
  await app.waitFor("Could not open this link. Check your default browser.");
  await app.press("Rosemary1812");
  expect(app.shows("Could not open this link. Check your default browser.")).toBe(false);
});

for (const reducedMotion of [false, true]) {
  test(`About animates only while visible, reduced motion=${reducedMotion}`, async () => {
    const app = await open("./AboutPreview.tsx", { platform: "macos", width: 672, height: 640, reducedMotion, clock: {} });
    await app.hover("id:about-mascot");
    await app.clock!.runFor(250);
    const before = app.workCounts().commits;
    await app.clock!.runFor(200);
    expect(app.workCounts().commits > before).toBe(!reducedMotion);
    await app.press("Hide");
    await app.clock!.runFor(500);
    const hidden = app.workCounts().commits;
    await app.clock!.runFor(200);
    expect(app.workCounts().commits).toBe(hidden);
  });
}
