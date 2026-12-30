// Auto-scroll (lib/scroll.ts): page changes go to the top instantly; a new Fund / Join step brings its heading to the
// top of the screen and focuses it; "Check the list" shows its result or first error; never on the refresh, the
// countdown or the first load; instant with reduced motion. Offline: MockChain + fund simulator + mock wallet (no keys,
// nothing leaves the machine).
import { expect, test, type Locator, type Page } from "@playwright/test";
import { connect, waitForRound } from "./helpers";
import { installMockWallet, MockChain } from "./mocks";
import { fundChain, fundDone, listText, localIn, openFund, SIM_FUND } from "./fund-helpers";
import { ROUND_LISTS } from "../lib/round-leaves";

test.skip(!!process.env.BASE_URL, "needs the local e2e build (NEXT_PUBLIC_EXITFAIR_E2E=1) - not available on a deployed preview");

const ROUND5_TEXT = listText(ROUND_LISTS["5"]);

/** Records every window.scrollTo the app makes ({ top, behavior }); the tests move the page with scrollTop instead. */
async function recordScrolls(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __scrolls: { top: number; behavior: string }[] };
    w.__scrolls = [];
    const orig = window.scrollTo.bind(window);
    window.scrollTo = ((a: ScrollToOptions | number, b?: number) => {
      if (typeof a === "object") w.__scrolls.push({ top: a.top ?? 0, behavior: a.behavior ?? "auto" });
      else w.__scrolls.push({ top: b ?? 0, behavior: "auto" });
      return typeof a === "object" ? orig(a) : orig(a, b ?? 0);
    }) as typeof window.scrollTo;
  });
}
const scrolls = (page: Page) => page.evaluate(() => (window as unknown as { __scrolls: { top: number; behavior: string }[] }).__scrolls.slice());
const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));
const setScroll = (page: Page, y: number | "bottom") =>
  page.evaluate((v) => {
    const el = document.scrollingElement!;
    el.scrollTop = v === "bottom" ? el.scrollHeight : v;
  }, y);

/**
 * The heading is fully on screen (not under a header) and has focus. `atTop`: it was off screen, so the page brought
 * it to the top of the screen. Without it the heading may already have been fully visible, and then nothing scrolls.
 */
async function headingAtTop(page: Page, el: Locator, atTop = true) {
  await expect
    .poll(async () => {
      const r = await el.evaluate((n) => {
        const b = n.getBoundingClientRect();
        return { top: b.top, bottom: b.bottom, h: window.innerHeight, focused: document.activeElement === n };
      });
      // Near the top unless the page can't scroll that far (end of the page): then simply fully visible.
      const atEnd = await page.evaluate(() => Math.ceil(window.scrollY + window.innerHeight) >= document.scrollingElement!.scrollHeight - 1);
      const ok = r.top >= 0 && r.bottom <= r.h && (!atTop || r.top <= 40 || atEnd) && r.focused;
      return ok;
    })
    .toBe(true);
  await settled(page);
}

/** Waits until the page stops scrolling (a person waits for the screen to settle before the next tap). */
async function settled(page: Page) {
  let last = -1;
  await expect
    .poll(async () => {
      const y = await scrollY(page);
      const same = y === last;
      last = y;
      return same;
    }, { intervals: [250] })
    .toBe(true);
}

async function onScreen(el: Locator) {
  await expect
    .poll(() =>
      el.evaluate((n) => {
        const b = n.getBoundingClientRect();
        return b.height > 0 && b.top >= 0 && b.bottom <= window.innerHeight;
      }),
    )
    .toBe(true);
}

for (const vp of [
  { width: 390, height: 844 },
  { width: 320, height: 700 },
]) {
  test.describe(`@ ${vp.width}x${vp.height}`, () => {
    test.use({ viewport: vp, timezoneId: "Asia/Tokyo" });

    test("page change from the footer, the logo and the menu lands at the top; the same page's link too; Back keeps the browser's position", async ({ page }) => {
      const { chain } = fundChain("settled-rebuilt");
      await recordScrolls(page);
      const errors = await openFund(page, chain, { address: SIM_FUND }, { connect: false });
      // Join, scrolled to the bottom, then the footer "Fund" link.
      await page.getByTestId("nav-join").click();
      await expect(page).toHaveURL(/#join$/);
      await setScroll(page, "bottom");
      expect(await scrollY(page)).toBeGreaterThan(100);
      await page.getByTestId("footer-fund").click();
      await expect(page).toHaveURL(/#fund$/);
      await expect.poll(() => scrollY(page)).toBe(0);
      // The link of the page already shown: the top too, no new history entry.
      await setScroll(page, "bottom");
      const len = await page.evaluate(() => history.length);
      await page.getByTestId("footer-fund").click();
      await expect.poll(() => scrollY(page)).toBe(0);
      expect(await page.evaluate(() => history.length)).toBe(len);
      await expect(page).toHaveURL(/#fund$/);
      // Logo from far down the Fund screen.
      await setScroll(page, "bottom");
      await page.locator("a.brand").click();
      await expect(page).toHaveURL(/#replay$/);
      await expect.poll(() => scrollY(page)).toBe(0);
      // Menu tab from the bottom of the Replay.
      await setScroll(page, "bottom");
      await page.getByTestId("nav-round").click();
      await expect(page).toHaveURL(/#round$/);
      await expect.poll(() => scrollY(page)).toBe(0);
      // Every page change scrolled instantly.
      for (const s of await scrolls(page)) expect(s).toEqual({ top: 0, behavior: "instant" });
      // Back / Forward: the app doesn't scroll (the browser keeps its own position).
      const before = (await scrolls(page)).length;
      await page.goBack();
      await expect(page).toHaveURL(/#replay$/);
      await page.goForward();
      await expect(page).toHaveURL(/#round$/);
      await page.waitForTimeout(300);
      expect((await scrolls(page)).length).toBe(before);
      await fundDone(errors, chain);
    });

    test("Fund: list -> settings -> review -> Back shows each step's heading at the top, focused", async ({ page }) => {
      const { chain } = fundChain("settled-rebuilt");
      await recordScrolls(page);
      const errors = await openFund(page, chain);
      await page.getByTestId("fund-list-input").fill(ROUND5_TEXT);
      await page.getByTestId("fund-list-check").click();
      await expect(page.getByTestId("fund-publish")).toHaveAttribute("data-status", "ok");
      await page.getByTestId("fund-list-next").click();
      await headingAtTop(page, page.getByTestId("fund-cap").locator("legend"));
      await page.getByTestId("fund-cap-option-6").check();
      await page.getByTestId("fund-deadline-input").fill(await localIn(page, 60));
      await page.getByTestId("fund-budget-input").fill("0");
      await page.getByTestId("fund-settings-next").click();
      await headingAtTop(page, page.getByTestId("fund-review").getByRole("heading", { name: "Review" }));
      await page.getByTestId("fund-review-back").click();
      await headingAtTop(page, page.getByTestId("fund-cap").locator("legend"));
      await page.getByTestId("fund-back").click();
      await headingAtTop(page, page.getByTestId("fund-open").getByRole("heading", { name: "Open Round 5" }));
      // Smooth inside a page (motion not reduced).
      expect((await scrolls(page)).some((s) => s.behavior === "smooth")).toBe(true);
      expect(chain.txs).toHaveLength(0);
      await fundDone(errors, chain);
    });

    test("Fund: Check the list shows the first error, then the result (People / Total claims)", async ({ page }) => {
      const { chain } = fundChain("settled-rebuilt");
      const errors = await openFund(page, chain);
      // A long list with a bad line at the end: the error is under the button.
      const lines = ROUND5_TEXT.split("\n");
      await page.getByTestId("fund-list-input").fill([...lines, "0x1234, 10"].join("\n"));
      await setScroll(page, 0);
      await page.getByTestId("fund-list-check").click();
      const first = page.getByTestId("fund-list-errors").locator("li").first();
      await expect(first).toContainText("Line 9");
      await onScreen(first);
      await page.getByTestId("fund-list-input").fill(ROUND5_TEXT);
      await setScroll(page, 0);
      await page.getByTestId("fund-list-check").click();
      await expect(page.getByTestId("fund-list-count")).toHaveText("8");
      await onScreen(page.getByTestId("fund-list-count"));
      await onScreen(page.getByTestId("fund-list-total"));
      await fundDone(errors, chain);
    });

    test("Fund: the 15-second refresh and the countdown never move the page, even when the step changes", async ({ page }) => {
      const { chain, sim } = fundChain("open-before", { deadlineOffsetSec: 3600 });
      await recordScrolls(page);
      const errors = await openFund(page, chain); // refresh every 1 s here
      await expect(page.getByTestId("fund-countdown")).toBeVisible();
      await page.waitForTimeout(10_500); // past the "just pressed" window of the Connect click
      await setScroll(page, 37);
      await page.waitForTimeout(3_000); // 3 refreshes, 3 countdown ticks
      expect(await scrollY(page)).toBe(37);
      // Someone else's step shows up through the refresh (Waiting -> Close): still no move.
      sim.rounds[sim.rounds.length - 1].deadline = BigInt(Math.floor(Date.now() / 1000) - 5);
      await expect(page.getByTestId("fund-step")).toHaveAttribute("data-step", "close");
      sim.other("closeRound");
      await expect(page.getByTestId("fund-step")).toHaveAttribute("data-step", "publish");
      await page.waitForTimeout(1_500);
      expect(await scrollY(page)).toBe(37);
      expect(await scrolls(page)).toEqual([]);
      expect(chain.txs).toHaveLength(0);
      await fundDone(errors, chain);
    });

    test("Fund: reload during a pending open: no scroll on load, one openRound, then the next step's heading on screen", async ({ page }) => {
      const { chain, sim } = fundChain("settled-rebuilt");
      await recordScrolls(page);
      const errors = await openFund(page, chain);
      await page.getByTestId("fund-list-input").fill(ROUND5_TEXT);
      await page.getByTestId("fund-list-check").click();
      await page.getByTestId("fund-list-next").click();
      await page.getByTestId("fund-cap-option-6").check();
      await page.getByTestId("fund-deadline-input").fill(await localIn(page, 60));
      await page.getByTestId("fund-settings-next").click();
      await page.getByTestId("fund-open-button").click();
      await expect(page.getByTestId("fund-pending")).toHaveAttribute("data-action", "open");
      await headingAtTop(page, page.getByTestId("fund-pending").getByRole("heading"), false);
      await page.reload();
      await expect(page.getByTestId("fund-pending")).toHaveAttribute("data-action", "open");
      await expect(page.getByTestId("fund-open-button")).toHaveCount(0);
      await page.waitForTimeout(1_500);
      expect(await scrolls(page), "the app does not scroll on load").toEqual([]);
      expect(chain.sentCalls("openRound")).toHaveLength(1);
      chain.mine(undefined, "success");
      await expect(page.getByTestId("fund-step")).toHaveAttribute("data-step", "wait");
      await headingAtTop(page, page.getByRole("heading", { name: "Waiting for the deadline" }), false);
      expect(chain.sentCalls("openRound")).toHaveLength(1);
      expect(sim.applied).toEqual(["openRound"]);
      await fundDone(errors, chain);
    });

    test("Fund: a refused transaction's message is brought on screen", async ({ page }) => {
      const { chain } = fundChain("open-after");
      const errors = await openFund(page, chain);
      await page.evaluate(() => (window as unknown as { __fw: { hold(n: string): void } }).__fw.hold("reject-send"));
      await page.getByTestId("fund-close-button").click();
      await expect(page.getByTestId("fund-error")).toHaveAttribute("data-kind", "rejected");
      await onScreen(page.getByTestId("fund-error"));
      expect(chain.txs).toHaveLength(0);
      await fundDone(errors, chain);
    });

    test("Join: choose -> sealed -> sent -> joined shows each step's heading at the top, focused", async ({ page }) => {
      const chain = new MockChain();
      await recordScrolls(page);
      await chain.attach(page);
      await installMockWallet(page);
      await page.goto("/#join");
      await waitForRound(page);
      await connect(page);
      await expect(page.getByRole("heading", { name: /You have a spot in Round 3/ })).toBeVisible();
      await expect(page.getByTestId("sdk-status")).toHaveAttribute("data-status", "ready", { timeout: 60_000 });
      await page.getByTestId("choose-button").click();
      await headingAtTop(page, page.getByRole("heading", { name: "What is the least you would accept?" }), false);
      // A price tap never scrolls (the app makes no scroll call; Playwright itself may bring the option into view).
      await page.waitForTimeout(1_600);
      const n = (await scrolls(page)).length;
      await page.getByTestId("bucket-option-3").check();
      const y = await scrollY(page);
      await page.waitForTimeout(500);
      expect(await scrollY(page)).toBe(y);
      expect((await scrolls(page)).length).toBe(n);
      await page.getByTestId("encrypt-button").click();
      await headingAtTop(page, page.getByRole("heading", { name: "This is final" }), false);
      await page.getByTestId("final-checkbox").check();
      await page.getByTestId("join-button").click();
      await headingAtTop(page, page.getByRole("heading", { name: "Your join was sent" }), false);
      chain.mine(chain.tx().hash, "success");
      await headingAtTop(page, page.getByRole("heading", { name: /You.re in Round 3/ }), false);
      expect(chain.external).toEqual([]);
    });
  });
}

test.describe("reduced motion", () => {
  test.use({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce", timezoneId: "Asia/Tokyo" });
  test("in-page scrolls are instant", async ({ page }) => {
    const { chain } = fundChain("settled-rebuilt");
    await recordScrolls(page);
    const errors = await openFund(page, chain);
    await page.getByTestId("fund-list-input").fill(ROUND5_TEXT);
    await page.getByTestId("fund-list-check").click();
    await expect(page.getByTestId("fund-publish")).toHaveAttribute("data-status", "ok");
    await page.getByTestId("fund-list-next").click();
    const legend = page.getByTestId("fund-cap").locator("legend");
    // Already at its place right after the click (no animation to wait for).
    const top = await legend.evaluate((n) => n.getBoundingClientRect().top);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top).toBeLessThanOrEqual(40);
    const all = await scrolls(page);
    expect(all.length).toBeGreaterThan(0);
    for (const s of all) expect(s.behavior).toBe("instant");
    await fundDone(errors, chain);
  });
});
