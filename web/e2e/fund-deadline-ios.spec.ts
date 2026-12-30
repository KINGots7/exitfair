// iPhone fix: the Fund deadline input (datetime-local) must fit its card. iOS Safari and the MetaMask in-app browser
// size it from their native control (it was wider than the card). Runs on the Chrome project and on the WebKit
// project (playwright.config.ts: the WebKit project runs only this spec). Offline: MockChain + mock wallet.
import { expect, test } from "@playwright/test";
import { fundChain, fundDone, listText, localIn, openFund } from "./fund-helpers";
import { ROUND_LISTS } from "../lib/round-leaves";

test.skip(!!process.env.BASE_URL, "needs the local e2e build (NEXT_PUBLIC_EXITFAIR_E2E=1) - not available on a deployed preview");

for (const [width, height] of [
  [390, 844],
  [320, 700],
] as const)
  test(`Fund settings: the deadline input fits its card, no horizontal page scroll @ ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { chain } = fundChain("settled-rebuilt");
    const errors = await openFund(page, chain);
    await page.getByTestId("fund-list-input").fill(listText(ROUND_LISTS["5"]));
    await page.getByTestId("fund-list-check").click();
    await expect(page.getByTestId("fund-publish")).toHaveAttribute("data-status", "ok");
    await page.getByTestId("fund-list-next").click();
    await expect(page.getByTestId("fund-settings")).toBeVisible();

    const input = page.getByTestId("fund-deadline-input");
    const check = async (label: string) => {
      const sw = await page.evaluate(() => {
        const se = document.scrollingElement!;
        return { scrollWidth: se.scrollWidth, clientWidth: se.clientWidth };
      });
      expect(sw.scrollWidth, `${label}: page scroll width`).toBeLessThanOrEqual(sw.clientWidth);
      const ib = (await input.boundingBox())!;
      // The white card (.jp) and the settings block inside it.
      for (const sel of [".fund .jp", '[data-testid="fund-settings"]', '[data-testid="fund-step"]']) {
        const cb = (await page.locator(sel).boundingBox())!;
        expect(ib.x, `${label}: input left inside ${sel}`).toBeGreaterThanOrEqual(cb.x - 0.5);
        expect(ib.x + ib.width, `${label}: input right inside ${sel}`).toBeLessThanOrEqual(cb.x + cb.width + 0.5);
      }
      expect(ib.x + ib.width, `${label}: input inside the screen`).toBeLessThanOrEqual(width);
      // The other inputs' box: same height, visible border, padding, text on the left.
      const cs = await input.evaluate((e) => {
        const c = getComputedStyle(e);
        return { h: e.getBoundingClientRect().height, border: c.borderTopWidth, style: c.borderTopStyle, pad: c.paddingLeft, align: c.textAlign, appearance: c.appearance || c.getPropertyValue("-webkit-appearance") };
      });
      const budgetH = await page.getByTestId("fund-budget-input").evaluate((e) => e.getBoundingClientRect().height);
      expect(Math.abs(cs.h - budgetH), `${label}: same height as the budget input`).toBeLessThanOrEqual(1);
      expect(cs.style).toBe("solid");
      expect(parseFloat(cs.border)).toBeGreaterThan(0);
      expect(parseFloat(cs.pad)).toBeGreaterThan(0);
      expect(["left", "start"]).toContain(cs.align);
      expect(cs.appearance).toBe("none");
    };
    await check("empty");
    await input.fill(await localIn(page, 60));
    await expect(page.getByTestId("fund-deadline-local")).toBeVisible();
    await check("filled");
    await fundDone(errors, chain);
  });
