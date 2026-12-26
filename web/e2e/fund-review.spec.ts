// Step 3 Part 3 review fixes: Fund screen. Offline and deterministic (MockChain + fund simulator + mock wallet, no
// keys). Covers: the 7-day deadline limit (form, picker max, re-check at send), Review showing only the new round's
// cap and budget, "Last round" capsule label, step-numbered Review buttons, cents with two decimals, wording of the
// "already done" note / Pay out text / wallet failures, "Ask me again" asking again, and a pending Fund transaction
// picked up from another tab.
import { expect, test, type Page } from "@playwright/test";
import { encodeFunctionData, type Hex } from "viem";
import { everShown, fw } from "./mocks";
import { fundChain, fundDone, listText, localIn, nonceKnown, openFund, SIM_FUND } from "./fund-helpers";
import { ROUND_LISTS } from "../lib/round-leaves";
import { EXITFAIR_ADDRESS } from "../lib/config";
import { exitFairAbi } from "../lib/exitfair-abi";
import { fundPendingKey } from "../lib/pending-tx";

test.skip(!!process.env.BASE_URL, "needs the local e2e build (NEXT_PUBLIC_EXITFAIR_E2E=1) - not available on a deployed preview");
test.use({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });

const ROUND5_TEXT = listText(ROUND_LISTS["5"]);
const ROUND6_TEXT = listText(ROUND_LISTS["6"]);
const WEEK_MIN = 7 * 24 * 60;
const STEP_DONE = "This step is already done. The screen shows the next step.";
const SEND_UNKNOWN = "We can't tell if it was sent. Check your wallet's activity before trying again.";
const step = (page: Page) => page.getByTestId("fund-step");
const err = (page: Page) => page.getByTestId("fund-error");

async function listToSettings(page: Page, text = ROUND5_TEXT) {
  await page.getByTestId("fund-list-input").fill(text);
  await page.getByTestId("fund-list-check").click();
  await expect(page.getByTestId("fund-publish")).toHaveAttribute("data-status", "ok");
  await page.getByTestId("fund-list-next").click();
  await expect(page.getByTestId("fund-settings")).toBeVisible();
}

async function settings(page: Page, o: { cap?: number; minutes?: number; budget?: string } = {}) {
  await page.getByTestId(`fund-cap-option-${o.cap ?? 6}`).check();
  await page.getByTestId("fund-deadline-input").fill(await localIn(page, o.minutes ?? 60));
  await page.getByTestId("fund-budget-input").fill(o.budget ?? "0");
}

// --------------------------------------------------------------------------------------------- A1: latest deadline

test("deadline: more than 7 days away (or 2062) is refused; exactly 7 days passes; the picker's max is now + 7 days", async ({ page }) => {
  const { chain } = fundChain("settled-rebuilt");
  const errors = await openFund(page, chain);
  await listToSettings(page);
  await settings(page, { minutes: WEEK_MIN + 1 });
  await expect(page.getByTestId("fund-deadline-error")).toHaveText("The deadline must be no more than 7 days from now.");
  await expect(page.getByTestId("fund-settings-next")).toBeDisabled();
  await page.getByTestId("fund-deadline-input").fill("2062-12-26T12:00");
  await expect(page.getByTestId("fund-deadline-error")).toHaveText("The deadline must be no more than 7 days from now.");
  await expect(page.getByTestId("fund-settings-next")).toBeDisabled();
  // The picker: min = now + 10 minutes, max = now + 7 days (local time, minute precision).
  const max = await page.getByTestId("fund-deadline-input").getAttribute("max");
  expect([await localIn(page, WEEK_MIN - 1), await localIn(page, WEEK_MIN)]).toContain(max);
  await page.getByTestId("fund-deadline-input").fill(await localIn(page, WEEK_MIN));
  await expect(page.getByTestId("fund-deadline-local")).toContainText("Joining closes");
  await expect(page.getByTestId("fund-settings-next")).toBeEnabled();
  await page.getByTestId("fund-settings-next").click();
  await expect(page.getByTestId("fund-review-duration")).toHaveText(/^Open for (7 days|6 days 23 hours 59 minutes)$/);
  expect(chain.txs).toHaveLength(0);
  await fundDone(errors, chain);
});

for (const c of [
  { name: "too soon", minutes: 11, shiftMin: 2, kind: "deadline-too-soon", text: "Pick a deadline at least 10 minutes from now. Nothing was sent." },
  { name: "too late", minutes: WEEK_MIN, shiftMin: -5, kind: "deadline-too-late", text: "The deadline must be no more than 7 days from now. Nothing was sent." },
]) {
  test(`a draft that has become ${c.name} by the time Open is sent is refused; nothing is sent`, async ({ page }) => {
    const t0 = Date.now();
    await page.clock.setFixedTime(new Date(t0));
    const { chain } = fundChain("settled-rebuilt");
    const errors = await openFund(page, chain);
    await listToSettings(page);
    await settings(page, { minutes: c.minutes });
    await page.getByTestId("fund-settings-next").click();
    await expect(page.getByTestId("fund-open-button")).toBeEnabled();
    // The click's fresh read of the round is held while the clock moves on (or back).
    const release = chain.holdRound();
    await page.getByTestId("fund-open-button").click();
    await expect(page.getByTestId("fund-tx-status")).toHaveAttribute("data-state", "checking");
    await page.clock.setFixedTime(new Date(t0 + c.shiftMin * 60_000));
    release();
    await expect(err(page)).toHaveAttribute("data-kind", c.kind);
    await expect(err(page)).toContainText(c.text);
    expect(chain.txs).toHaveLength(0);
    expect(await fw.calls(page)).not.toContain("eth_sendTransaction");
    await fundDone(errors, chain);
  });
}

// --------------------------------------------------------------------------------------------- A2 + C9 + C10: review

test("review for Round 6: only the new cap and budget, 'Last round' capsule, open duration, step buttons, cents with two decimals", async ({ page }) => {
  // Round 5 is finished (cap 40¢, $100 added, price 20¢); Round 6's stored list is the same as Round 5's.
  const { chain, sim } = fundChain("settled-rebuilt", { roundId: 5, usdcBalance: 10_000_000_000n, priceCapBucket: 8, addedBudget: 100_000_000n, winningBucket: 4 });
  const errors = await openFund(page, chain);
  const facts = page.getByTestId("fund-facts");
  // Before the Open form shows... it is shown at once for the fund wallet: the old round's cap and budget are hidden.
  await expect(page.getByTestId("fund-open")).toBeVisible();
  await expect(facts).toContainText("Fund wallet");
  await expect(facts).toContainText("People joined");
  await expect(facts).not.toContainText("Price cap");
  await expect(page.getByTestId("fund-added")).toHaveCount(0);
  await expect(page.getByTestId("fund-capsule-caption")).toHaveText("Last round: 20¢");
  await listToSettings(page, ROUND6_TEXT);
  await expect(facts).not.toContainText("Price cap");
  await settings(page, { cap: 6, minutes: 135, budget: "250.50" });
  await page.getByTestId("fund-settings-next").click();
  await expect(page.getByTestId("fund-review")).toBeVisible();
  await expect(page.getByTestId("fund-review-round")).toHaveText("6");
  // "Price cap" and the budget each appear once, with the new round's values.
  const view = page.getByTestId("fund-view");
  await expect(view.locator("dt", { hasText: "Price cap" })).toHaveCount(1);
  await expect(page.getByTestId("fund-review-cap")).toHaveText("30¢ per $1");
  await expect(view.getByText("40¢ per $1")).toHaveCount(0);
  await expect(view.locator("dt", { hasText: /budget/i })).toHaveCount(1);
  await expect(page.getByTestId("fund-review-budget")).toHaveText("$250.50");
  await expect(view.getByText("$100", { exact: true })).toHaveCount(0);
  await expect(page.getByTestId("fund-capsule-caption")).toHaveText("Last round: 20¢");
  // How long the round stays open, and that it can't be changed.
  await expect(page.getByTestId("fund-review-duration")).toHaveText(/^Open for 2 hours (14|15) minutes$/);
  await expect(page.getByTestId("fund-deadline-warning")).toHaveText("The deadline can't be changed, and the round can't be closed before it.");
  // Buttons as steps.
  await expect(page.getByTestId("fund-approve-button")).toHaveText("1. Approve $250.50");
  await expect(page.getByTestId("fund-open-button")).toHaveText("2. Open Round 6");
  await expect(page.getByTestId("fund-open-button")).toBeDisabled();
  await page.getByTestId("fund-ack").check();
  chain.autoMine = true;
  await page.getByTestId("fund-approve-button").click();
  await expect(page.getByTestId("fund-approve-status")).toHaveText("Approved: exactly $250.50 test USDC.");
  await expect(page.getByTestId("fund-approve-button")).toHaveCount(0);
  await expect(page.getByTestId("fund-approve-done")).toHaveText("1. Approved $250.50 ✓");
  await expect(page.getByTestId("fund-open-button")).toHaveText("2. Open Round 6");
  await expect(page.getByTestId("fund-open-button")).toBeEnabled();
  expect(sim.applied).toEqual(["approve:250500000"]);
  await fundDone(errors, chain);
});

test("review with a $0 budget: only 'Open Round 6', no approve step", async ({ page }) => {
  const { chain } = fundChain("settled-rebuilt", { roundId: 5 });
  const errors = await openFund(page, chain);
  await listToSettings(page, ROUND6_TEXT);
  await settings(page, { minutes: 60, budget: "0" });
  await page.getByTestId("fund-settings-next").click();
  await expect(page.getByTestId("fund-open-button")).toHaveText("Open Round 6");
  await expect(page.getByTestId("fund-approve-button")).toHaveCount(0);
  await expect(page.getByTestId("fund-approve-done")).toHaveCount(0);
  await expect(page.getByTestId("fund-review-budget")).toHaveText("$0");
  expect(chain.txs).toHaveLength(0);
  await fundDone(errors, chain);
});

test("after the round is open, the facts show its cap and budget again (with two-decimal cents)", async ({ page }) => {
  const { chain } = fundChain("open-before", { priceCapBucket: 6, addedBudget: 250_500_000n });
  const errors = await openFund(page, chain);
  await expect(page.getByTestId("fund-facts")).toContainText("30¢ per $1");
  await expect(page.getByTestId("fund-added")).toHaveText("$250.50");
  await fundDone(errors, chain);
});

// --------------------------------------------------------------------------------------------- C4: already done

test("someone else (or a sped-up copy of ours) did the step: 'This step is already done' note", async ({ page }) => {
  const { chain, sim } = fundChain("open-after");
  const errors = await openFund(page, chain);
  await page.getByTestId("fund-close-button").click();
  await expect(page.getByTestId("fund-pending")).toHaveAttribute("data-action", "close");
  // The wallet's "Speed up": another tx with the same nonce closes the round; ours never gets a receipt.
  await nonceKnown(page);
  sim.other("closeRound");
  chain.replace(undefined);
  await expect(page.getByTestId("fund-notice")).toHaveText(STEP_DONE, { timeout: 20_000 });
  await expect(step(page)).toHaveAttribute("data-step", "publish");
  await expect(err(page)).toHaveCount(0);
  expect(await everShown(page)).not.toContain("someone else");
  await fundDone(errors, chain);
});

test("the step changed before sending: the same 'already done' note, nothing sent", async ({ page }) => {
  const { chain, sim } = fundChain("open-after");
  const errors = await openFund(page, chain, { address: SIM_FUND, fundRefreshMs: 600_000 });
  sim.other("closeRound");
  await page.getByTestId("fund-close-button").click();
  await expect(page.getByTestId("fund-notice")).toHaveText(STEP_DONE);
  expect(chain.txs).toHaveLength(0);
  await fundDone(errors, chain);
});

// --------------------------------------------------------------------------------------------- C5: wallet failure

test("the wallet fails after it was asked (not a refusal): 'We can't tell if it was sent', never 'nothing was sent'", async ({ page }) => {
  const { chain } = fundChain("open-after");
  const errors = await openFund(page, chain);
  await fw.hold(page, "fail-send");
  await page.getByTestId("fund-close-button").click();
  await expect(err(page)).toHaveAttribute("data-kind", "send-unknown");
  await expect(err(page)).toContainText(SEND_UNKNOWN);
  await expect(err(page)).not.toContainText(/nothing was sent/i);
  // A refusal still says nothing was sent.
  await fw.open(page, "fail-send");
  await fw.hold(page, "reject-send");
  await page.getByTestId("fund-error-action").click(); // Check again
  await page.getByTestId("fund-close-button").click();
  await expect(err(page)).toHaveAttribute("data-kind", "rejected");
  await expect(err(page)).toContainText("Nothing was sent.");
  expect(chain.txs).toHaveLength(0);
  await fundDone(errors, chain);
});

// --------------------------------------------------------------------------------------------- C7: ask me again

test("'Ask me again' after refusing Mint, Approve or Open asks the wallet again", async ({ page }) => {
  const { chain, sim } = fundChain("settled-rebuilt", { usdcBalance: 0n });
  const errors = await openFund(page, chain);
  await listToSettings(page);
  await settings(page, { budget: "100" });
  chain.autoMine = true;
  const askAgain = async (action: string) => {
    await expect(err(page)).toHaveAttribute("data-kind", "rejected");
    await expect(page.getByTestId("fund-error-action")).toHaveText("Ask me again");
    const before = (await fw.calls(page)).filter((m) => m === "eth_sendTransaction").length;
    await fw.open(page, "reject-send");
    await page.getByTestId("fund-error-action").click();
    await expect.poll(async () => (await fw.calls(page)).filter((m) => m === "eth_sendTransaction").length, { message: action }).toBe(before + 1);
    await expect(err(page)).toHaveCount(0);
  };
  // Mint.
  await fw.hold(page, "reject-send");
  await page.getByTestId("fund-mint-button").click();
  await askAgain("mint");
  await expect(page.getByTestId("fund-usdc")).toContainText("This wallet holds $1,000 test USDC.");
  await page.getByTestId("fund-settings-next").click();
  // Approve.
  await page.getByTestId("fund-ack").check();
  await fw.hold(page, "reject-send");
  await page.getByTestId("fund-approve-button").click();
  await askAgain("approve");
  await expect(page.getByTestId("fund-approve-status")).toHaveText("Approved: exactly $100 test USDC.");
  // Open.
  await fw.hold(page, "reject-send");
  await page.getByTestId("fund-open-button").click();
  await askAgain("open");
  await expect(step(page)).toHaveAttribute("data-step", "wait");
  expect(sim.applied).toEqual(["mint:1000000000", "approve:100000000", "openRound"]);
  await fundDone(errors, chain);
});

// --------------------------------------------------------------------------------------------- C8: pay out text

test("pay out text: blocked wallets are skipped, transfers alone don't show who exited", async ({ page }) => {
  const { chain } = fundChain("settling", { participants: 12 });
  const errors = await openFund(page, chain);
  await expect(page.getByTestId("fund-payout-text")).toHaveText(
    "Each transaction processes up to 10 people. Every wallet that isn't blocked gets the same kind of transfer, so the transfers alone don't show who exited.",
  );
  await expect(page.getByTestId("fund-step")).not.toContainText("nobody can tell");
  await fundDone(errors, chain);
});

// --------------------------------------------------------------------------------------------- C6: another tab

test("a Fund transaction sent in another tab shows as pending here (hash, receipt, next step); nothing is sent twice", async ({ page }) => {
  const { chain } = fundChain("open-after");
  const errorsA = await openFund(page, chain);
  const pageB = await page.context().newPage();
  const errorsB = await openFund(pageB, chain);
  await expect(pageB.getByTestId("fund-close-button")).toBeEnabled();
  await page.getByTestId("fund-close-button").click();
  await expect(page.getByTestId("fund-pending")).toHaveAttribute("data-action", "close");
  const hash = chain.tx().hash;
  // Tab B was idle: it picks the transaction up and shows it as pending, with its hash.
  await expect(pageB.getByTestId("fund-pending")).toHaveAttribute("data-hash", hash);
  await expect(pageB.getByTestId("fund-tx-link")).toHaveAttribute("href", new RegExp(hash));
  await expect(pageB.getByTestId("fund-close-button")).toHaveCount(0);
  chain.mine(hash, "success");
  await expect(step(page)).toHaveAttribute("data-step", "publish");
  await expect(step(pageB)).toHaveAttribute("data-step", "publish");
  expect(chain.sentCalls("closeRound")).toHaveLength(1);
  expect(await fw.calls(pageB)).not.toContain("eth_sendTransaction");
  await fundDone(errorsA, chain);
  await fundDone(errorsB, chain);
});

test("clicking while another tab's Fund transaction is pending picks it up instead of doing nothing", async ({ page }) => {
  const { chain } = fundChain("open-after");
  // Slow refresh: only the click can find the other tab's record (a same-tab write fires no storage event).
  const errors = await openFund(page, chain, { address: SIM_FUND, fundRefreshMs: 600_000 });
  await expect(page.getByTestId("fund-close-button")).toBeEnabled();
  // What another tab left behind: its pending closeRound on chain and its record in the shared localStorage.
  const data = encodeFunctionData({ abi: exitFairAbi, functionName: "closeRound" });
  const hash = ("0x" + "ab".repeat(32)) as Hex;
  chain.txs.push({ hash, from: SIM_FUND.toLowerCase(), nonce: 0, outcome: "pending", to: EXITFAIR_ADDRESS.toLowerCase(), data });
  await page.evaluate(
    ([k, v]) => localStorage.setItem(k, v),
    [fundPendingKey(EXITFAIR_ADDRESS), JSON.stringify({ hash, roundId: "4", wallet: SIM_FUND.toLowerCase(), sentAt: Date.now(), action: "close" })] as const,
  );
  await page.getByTestId("fund-close-button").click();
  await expect(page.getByTestId("fund-pending")).toHaveAttribute("data-hash", hash);
  await expect(page.getByTestId("fund-tx-status")).toHaveAttribute("data-state", "pending");
  expect(await fw.calls(page)).not.toContain("eth_sendTransaction");
  chain.mine(hash, "success");
  await expect(step(page)).toHaveAttribute("data-step", "publish");
  expect(chain.txs).toHaveLength(1);
  await fundDone(errors, chain);
});
