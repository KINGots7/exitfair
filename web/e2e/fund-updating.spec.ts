// After a Fund transaction confirms, the old step (and its button) must not stay on screen until the next chain read:
// "Updating the round" with no action button until a read that started after the confirmation lands, then the new
// step. Slow (no result in time) or failed read: "Check again". Offline: MockChain + fund simulator + mock wallet.
import { expect, test, type Page } from "@playwright/test";
import { everShown, installMockWallet } from "./mocks";
import { fundChain, fundDone, listText, localIn, openFund, type FundPreset } from "./fund-helpers";
import { ROUND_LISTS } from "../lib/round-leaves";
import { watchConsole } from "./helpers";

test.skip(!!process.env.BASE_URL, "needs the local e2e build (NEXT_PUBLIC_EXITFAIR_E2E=1) - not available on a deployed preview");
test.use({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo" });

const step = (page: Page) => page.getByTestId("fund-step");
const updating = (page: Page) => page.getByTestId("fund-updating");

/** While "Updating the round" shows: the exact text, and no action button anywhere in the step. */
async function expectUpdating(page: Page, checkAgain: boolean) {
  await expect(step(page)).toHaveAttribute("data-step", "updating");
  await expect(page.getByTestId("fund-updating-text")).toHaveText("Updating the round");
  await expect(step(page).locator("button.go")).toHaveCount(0);
  for (const id of ["fund-close-button", "fund-publish-button", "fund-payout-button", "fund-prepare-button", "fund-approve-button", "fund-open-button", "fund-mint-button"])
    await expect(page.getByTestId(id), id).toHaveCount(0);
  if (checkAgain) await expect(page.getByTestId("fund-check-again")).toHaveText("Check again");
  else await expect(page.getByTestId("fund-check-again")).toHaveCount(0);
}

/** Every rendered text since `marker` last showed must not contain `stale` (the old step never came back). */
async function neverAfter(page: Page, marker: string, stale: string) {
  const snaps = (await everShown(page)).split("\n----\n");
  const i = snaps.findLastIndex((t) => t.includes(marker));
  expect(i, `"${marker}" was shown`).toBeGreaterThanOrEqual(0);
  for (const t of snaps.slice(i)) expect(t).not.toContain(stale);
}

/** Opens #fund with polls far apart (so only the fresh read after the confirmation can move the screen). */
async function open(page: Page, preset: FundPreset, o: Parameters<typeof fundChain>[1] = {}, slowMs?: number) {
  const { chain, sim } = fundChain(preset, o);
  const errors = watchConsole(page);
  await chain.attach(page);
  await installMockWallet(page, { address: sim.fund, fundRefreshMs: 60_000, ...(slowMs ? { fundUpdateSlowMs: slowMs } : {}) });
  await page.goto("/#fund");
  await expect(page.getByTestId("fund-view")).toHaveAttribute("data-loaded", "true");
  await page.getByTestId("fund-connect").click();
  await expect(page.getByTestId("fund-wallet")).toBeVisible();
  return { chain, sim, errors };
}

const ROUND_STEPS = [
  { preset: "open-after" as const, button: "fund-close-button", action: "close", stale: "Close Round 4", next: "publish" },
  { preset: "closed" as const, button: "fund-publish-button", action: "publish", stale: "Publish the price", next: "payout" },
  { preset: "settling" as const, button: "fund-payout-button", action: "payout", stale: "Pay out the next", next: "prepare" },
  { preset: "settled-partial" as const, button: "fund-prepare-button", action: "prepare", stale: "Prepare the next", next: "open" },
];

for (const s of ROUND_STEPS)
  test(`${s.action}: after the receipt 'Updating the round' with no button, then the fresh read shows the ${s.next} step`, async ({ page }) => {
    const { chain, errors } = await open(page, s.preset);
    await page.getByTestId(s.button).click();
    await expect(page.getByTestId("fund-pending")).toHaveAttribute("data-action", s.action);
    // Every round read is held from here on: the screen can only move on once a read after the receipt lands.
    const release = chain.holdRound();
    chain.mine(undefined, "success");
    await expectUpdating(page, false);
    await expect(updating(page)).toBeInViewport();
    await page.waitForTimeout(1500);
    await expectUpdating(page, false); // still nothing to press while the read is out
    release();
    await expect(step(page)).toHaveAttribute("data-step", s.next);
    await neverAfter(page, "Updating the round", s.stale);
    await fundDone(errors, chain);
  });

test("approve, mint and open: 'Updating the round' after each receipt, then the form / the new round", async ({ page }) => {
  const { chain, sim, errors } = await open(page, "settled-rebuilt", { usdcBalance: 0n });
  await page.getByTestId("fund-list-input").fill(listText(ROUND_LISTS["5"]));
  await page.getByTestId("fund-list-check").click();
  await expect(page.getByTestId("fund-publish")).toHaveAttribute("data-status", "ok");
  await page.getByTestId("fund-list-next").click();
  await page.getByTestId("fund-cap-option-6").check();
  await page.getByTestId("fund-deadline-input").fill(await localIn(page, 90));
  await page.getByTestId("fund-budget-input").fill("250.5");

  // Mint.
  await page.getByTestId("fund-mint-button").click();
  await expect(page.getByTestId("fund-pending")).toHaveAttribute("data-action", "mint");
  let release = chain.holdRound();
  chain.mine(undefined, "success");
  await expectUpdating(page, false);
  release();
  await expect(page.getByTestId("fund-settings")).toBeVisible();
  await expect(page.getByTestId("fund-usdc")).toContainText("This wallet holds $1,000");

  // Approve.
  await page.getByTestId("fund-settings-next").click();
  await page.getByTestId("fund-ack").check();
  await page.getByTestId("fund-approve-button").click();
  await expect(page.getByTestId("fund-pending")).toHaveAttribute("data-action", "approve");
  release = chain.holdRound();
  chain.mine(undefined, "success");
  await expectUpdating(page, false);
  release();
  await expect(page.getByTestId("fund-review")).toBeVisible();
  await expect(page.getByTestId("fund-approve-done")).toBeVisible();
  await neverAfter(page, "Updating the round", "1. Approve $250.50");

  // Open.
  await page.getByTestId("fund-ack").check();
  await page.getByTestId("fund-open-button").click();
  await expect(page.getByTestId("fund-pending")).toHaveAttribute("data-action", "open");
  release = chain.holdRound();
  chain.mine(undefined, "success");
  await expectUpdating(page, false);
  release();
  await expect(step(page)).toHaveAttribute("data-step", "wait");
  expect(sim.applied.filter((a) => a === "openRound")).toHaveLength(1);
  await fundDone(errors, chain);
});

test("slow fresh read: 'Check again' appears; pressing it reads again and moves on", async ({ page }) => {
  const { chain, errors } = await open(page, "open-after", {}, 2_000);
  await page.getByTestId("fund-close-button").click();
  await expect(page.getByTestId("fund-pending")).toHaveAttribute("data-action", "close");
  const release = chain.holdRound();
  chain.mine(undefined, "success");
  await expectUpdating(page, false);
  await expect(page.getByTestId("fund-check-again")).toBeVisible({ timeout: 10_000 });
  await expectUpdating(page, true);
  // The held read stays held; a new read is answered.
  chain.passNewRoundReads = true;
  const before = chain.calls.filter((c) => c === "currentRoundId").length;
  await page.getByTestId("fund-check-again").click();
  await expect(step(page)).toHaveAttribute("data-step", "publish");
  expect(chain.calls.filter((c) => c === "currentRoundId").length).toBeGreaterThan(before);
  release();
  await page.waitForTimeout(500);
  await expect(step(page)).toHaveAttribute("data-step", "publish"); // the old read, landing late, changes nothing
  await neverAfter(page, "Updating the round", "Close Round 4");
  await fundDone(errors, chain);
});

test("failed fresh read: 'Check again'; it keeps the message while it reads, then moves on", async ({ page }) => {
  const { chain, errors } = await open(page, "open-after");
  await page.getByTestId("fund-close-button").click();
  await expect(page.getByTestId("fund-pending")).toHaveAttribute("data-action", "close");
  const release = chain.holdRound();
  chain.mine(undefined, "success");
  await expectUpdating(page, false);
  chain.failing = true; // every read fails from now on
  release();
  await expect(updating(page)).toHaveAttribute("data-problem", "true");
  await expectUpdating(page, true);
  // Still failing: pressing it reads again, fails again, "Check again" again (the message stays throughout).
  await page.getByTestId("fund-check-again").click();
  await expectUpdating(page, true);
  chain.failing = false;
  await page.getByTestId("fund-check-again").click();
  await expect(step(page)).toHaveAttribute("data-step", "publish");
  await neverAfter(page, "Updating the round", "Close Round 4");
  expect(chain.external).toEqual([]);
  expect(errors.filter((e) => !/mock RPC outage|Failed to load resource/.test(e))).toEqual([]);
});
