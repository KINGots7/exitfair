import { expect, test } from "@playwright/test";
import { CHROME } from "../playwright.config";
import { checkLayout, connect, fakeWallet, FAY, randomAddress, waitForRound, watchConsole } from "./helpers";
import { MockChain } from "./mocks";

test.use({ launchOptions: { executablePath: CHROME, args: ["--no-sandbox", "--disable-webgl", "--disable-3d-apis"] } });

test.describe("WebGL disabled", () => {

  for (const width of [360, 1280]) {
    test(`static fallback, page fully works @ ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      const errors = watchConsole(page);
      await fakeWallet(page, { address: FAY });
      await page.goto("/#join");
      await waitForRound(page);
      const capsule = page.getByTestId("capsule");
      await expect(capsule).toHaveAttribute("data-scene", "fallback", { timeout: 30_000 });
      await expect(page.getByTestId("capsule-fallback")).toBeVisible();
      await expect(page.locator(".scene canvas")).toHaveCount(0);
      await connect(page);
      await expect(page.getByTestId("decrypt-button")).toBeVisible();
      await expect(capsule).toHaveAttribute("data-capsule-state", "joined");
      await checkLayout(page);
      expect(errors).toEqual([]);
    });
  }

  test("replay and live round: static fallback, replay still steps and people can be picked", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    const errors = watchConsole(page);
    await page.goto("/");
    await expect(page.getByTestId("replay-scene")).toHaveAttribute("data-scene", "fallback", { timeout: 30_000 });
    await expect(page.locator(".scene canvas")).toHaveCount(0);
    await page.getByTestId("replay-person-ben").click();
    await expect(page.getByTestId("replay-private-title")).toHaveText("What only Ben sees");
    await page.getByTestId("replay-next").click();
    await expect(page.getByTestId("replay-stepn")).toHaveText("Step 2 of 5");
    await page.getByTestId("nav-round").click();
    await expect(page.getByTestId("live-scene")).toHaveAttribute("data-scene", "fallback", { timeout: 45_000 });
    await expect(page.getByTestId("live-state")).toContainText("State: ", { timeout: 45_000 });
    await checkLayout(page);
    expect(errors).toEqual([]);
  });

  for (const [w, h] of [
    [390, 844],
    [1280, 800],
  ])
    test(`live round static capsules stand in balanced rows (7 = 4 + 3) @ ${w}x${h}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      const errors = watchConsole(page);
      const chain = new MockChain();
      chain.live = { id: 9n, state: 1 };
      chain.participants = Array.from({ length: 7 }, () => randomAddress());
      await chain.attach(page);
      await page.goto("/#round");
      const scene = page.getByTestId("live-scene");
      await expect(scene).toHaveAttribute("data-scene", "fallback", { timeout: 45_000 });
      await expect(scene).toHaveAttribute("data-rows", "4,3");
      await expect(scene).toHaveAttribute("data-settled", "true");
      await scene.evaluate((el) => el.scrollIntoView({ block: "center" }));
      const rows = await scene.locator(".mini ul").evaluateAll((uls) => uls.map((ul) => [...ul.querySelectorAll("li")].map((li) => li.getBoundingClientRect().toJSON() as DOMRect)));
      expect(rows.map((r) => r.length)).toEqual([4, 3]);
      const all = rows.flat();
      const vw = await page.evaluate(() => document.documentElement.clientWidth);
      for (let i = 0; i < all.length; i++) {
        expect(all[i].left).toBeGreaterThanOrEqual(8);
        expect(all[i].right).toBeLessThanOrEqual(vw - 8);
        for (let j = i + 1; j < all.length; j++) {
          const a = all[i],
            b = all[j];
          expect(a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom, `capsule ${i} overlaps ${j}`).toBe(false);
        }
      }
      expect(Math.min(...rows[1].map((r) => r.top))).toBeGreaterThanOrEqual(Math.max(...rows[0].map((r) => r.bottom)));
      expect(chain.external).toEqual([]);
      expect(errors).toEqual([]);
    });
});
