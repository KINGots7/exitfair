import { expect, test } from "@playwright/test";
import { CHROME } from "../playwright.config";
import { checkLayout, connect, fakeWallet, FAY, waitForRound, watchConsole } from "./helpers";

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
});

