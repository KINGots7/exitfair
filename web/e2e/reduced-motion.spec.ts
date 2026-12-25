import { expect, test } from "@playwright/test";
import { waitForRound, watchConsole } from "./helpers";

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("static frame, no continuous animation", async ({ page }) => {
    const errors = watchConsole(page);
    await page.goto("/#join");
    await waitForRound(page);
    const capsule = page.getByTestId("capsule");
    await expect(capsule).toHaveAttribute("data-scene", /3d|fallback/, { timeout: 30_000 });
    await expect(capsule).toHaveAttribute("data-calm", "true");
    if ((await capsule.getAttribute("data-scene")) === "3d") {
      const frames = () => page.evaluate(() => (document.querySelector('[data-testid="capsule"]') as HTMLElement & { __scene?: { frames(): number } }).__scene?.frames() ?? -1);
      await page.waitForTimeout(1000);
      const a = await frames();
      await page.waitForTimeout(1500);
      const b = await frames();
      expect(a).toBeGreaterThan(0);
      expect(b - a, "frames drawn while idle with reduced motion").toBe(0);
    }
    expect(await page.evaluate(() => getComputedStyle(document.querySelector(".pane")!).animationName)).toBe("none");
    expect(errors).toEqual([]);
  });

  test("full motion keeps drawing (control)", async ({ browser }) => {
    const ctx = await browser.newContext({ reducedMotion: "no-preference" });
    const page = await ctx.newPage();
    await page.goto("/#join");
    const capsule = page.getByTestId("capsule");
    await expect(capsule).toHaveAttribute("data-scene", /3d|fallback/, { timeout: 30_000 });
    test.skip((await capsule.getAttribute("data-scene")) !== "3d", "no WebGL in this browser");
    const frames = () => page.evaluate(() => (document.querySelector('[data-testid="capsule"]') as HTMLElement & { __scene?: { frames(): number } }).__scene?.frames() ?? -1);
    const a = await frames();
    await page.waitForTimeout(1000);
    expect(await frames()).toBeGreaterThan(a);
    // Off-screen: the loop stops.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(500);
    const c = await frames();
    await page.waitForTimeout(1000);
    expect(await frames()).toBe(c);
    await ctx.close();
  });
});
