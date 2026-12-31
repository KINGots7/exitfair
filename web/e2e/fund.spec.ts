// Step 3 Part 3: Fund screen. Offline and deterministic: MockChain + the fund simulator (e2e/fund-sim.ts) answer the
// public RPCs, the wallet is the mock EIP-1193 provider (no keys), public decryption is the build-time-gated stand-in
// of lib/e2e.ts. Never touches the live round.
import { expect, test, type Page } from "@playwright/test";
import { getAddress } from "viem";
import { checkLayout, connect, FAY, JOIN_TEST_NOW, randomAddress, RPCS, waitForRound } from "./helpers";
import { everShown, fw, installMockWallet, joinTestChain, MockChain } from "./mocks";
import { fundChain, fundDone, listText, nonceKnown, localIn, openFund, people, ROUND4_PEOPLE, SIM_FUND, type FundPreset } from "./fund-helpers";
import { ROUND_LISTS } from "../lib/round-leaves";
import { MOCK_PROOF } from "./fund-sim";

test.skip(!!process.env.BASE_URL, "needs the local e2e build (NEXT_PUBLIC_EXITFAIR_E2E=1) - not available on a deployed preview");
test.use({ viewport: { width: 1280, height: 900 }, timezoneId: "Asia/Tokyo" });

const ROUND5_ROOT = "0xb1a748fcc4192b71ee4089bffa12d42ae0365c493d9510b4d7ad16d7b3aa6928";
const ROUND5_TEXT = listText(ROUND_LISTS["5"]);
const step = (page: Page) => page.getByTestId("fund-step");
const err = (page: Page) => page.getByTestId("fund-error");

async function waitPending(page: Page, action: string) {
  await expect(page.getByTestId("fund-pending")).toHaveAttribute("data-action", action);
}

/** Paste the list, check it, go to settings. */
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

// --------------------------------------------------------------------------------------------- where + read-only

test("footer link opens #fund; the top menu keeps 3 tabs; without a wallet it is read-only (state + next step)", async ({ page }) => {
  const { chain } = fundChain("settled-rebuilt");
  const errors = await openFund(page, chain, null);
  await expect(page.locator("header nav a")).toHaveCount(3);
  await expect(page.getByTestId("footer-fund")).toHaveText("Fund");
  await expect(page.getByTestId("fund-round")).toHaveText("4");
  await expect(page.getByTestId("fund-state")).toHaveText("Finished");
  await expect(page.getByTestId("fund-next")).toHaveText("Next: the fund opens Round 5. Only the fund wallet can do it.");
  await expect(page.getByTestId("fund-readonly")).toBeVisible();
  await expect(step(page)).toHaveCount(0);
  await expect(page.getByTestId("fund-address")).toHaveAttribute("data-value", SIM_FUND);
  // From another tab via the footer.
  await page.goto("/#round");
  await page.getByTestId("footer-fund").click();
  await expect(page.getByTestId("fund-view")).toBeVisible();
  await expect(page.getByTestId("footer-fund")).toHaveAttribute("aria-current", "page");
  await fundDone(errors, chain);
});

test("read-only Open round shows the deadline in local time with the zone", async ({ page }) => {
  const { chain, sim } = fundChain("open-before");
  const errors = await openFund(page, chain, null);
  await expect(page.getByTestId("fund-state")).toHaveText("Open");
  const want = new Date(Number(sim.cur!.deadline) * 1000).toLocaleString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Tokyo" });
  await expect(page.getByTestId("fund-next")).toContainText(want);
  await expect(page.getByTestId("fund-next")).toContainText("GMT+9");
  await fundDone(errors, chain);
});

// --------------------------------------------------------------------------------------------- every state

const STATES: { preset: FundPreset; opts?: Parameters<typeof fundChain>[1]; step: string; label: string; extra?: (p: Page) => Promise<void> }[] = [
  { preset: "none", step: "open", label: "No round yet" },
  { preset: "settled-rebuilt", step: "open", label: "Finished" },
  { preset: "open-before", step: "wait", label: "Open", extra: async (p) => await expect(p.getByTestId("fund-deadline")).toContainText("GMT+9") },
  { preset: "open-after", step: "close", label: "Joining closed" },
  { preset: "closed", step: "publish", label: "Finding the price" },
  {
    preset: "settling",
    opts: { participants: 30, settleCursor: 10n },
    step: "payout",
    label: "Paying out",
    extra: async (p) => {
      await expect(p.getByTestId("fund-progress")).toHaveAttribute("data-done", "10");
      await expect(p.getByTestId("fund-progress")).toContainText("10 of 30 people processed");
      await expect(p.getByTestId("fund-payout-button")).toHaveText("Pay out the next 10");
    },
  },
  {
    preset: "settled-partial",
    opts: { participants: 30, rebuildCursor: 8n },
    step: "prepare",
    label: "Finished",
    extra: async (p) => {
      await expect(p.getByTestId("fund-progress")).toContainText("8 of 30 people prepared for Round 5");
      await expect(p.getByTestId("fund-prepare-button")).toHaveText("Prepare the next 8");
    },
  },
  {
    preset: "cancelled",
    opts: { participants: 3 },
    step: "open",
    label: "Cancelled",
    extra: async (p) => await expect(p.getByTestId("fund-cancelled")).toContainText("Too few people joined Round 4 (fewer than 5), so it was cancelled."),
  },
];

for (const s of STATES) {
  test(`state ${s.preset}: shows only the next step (${s.step})`, async ({ page }) => {
    const { chain } = fundChain(s.preset, s.opts);
    const errors = await openFund(page, chain);
    await expect(page.getByTestId("fund-role")).toHaveText("Fund wallet");
    await expect(page.getByTestId("fund-state")).toHaveText(s.label);
    await expect(step(page)).toHaveAttribute("data-step", s.step);
    for (const b of ["close", "publish", "payout", "prepare", "open"]) {
      const want = (s.step === "open" ? "open" : s.step) === b ? 1 : 0;
      if (b === "open") await expect(page.getByTestId("fund-open")).toHaveCount(want);
      else await expect(page.getByTestId(`fund-${b}-button`)).toHaveCount(want);
    }
    await expect(err(page)).toHaveCount(0);
    if (s.extra) await s.extra(page);
    await fundDone(errors, chain);
  });
}

// --------------------------------------------------------------------------------------------- wrong wallet

test("not the fund wallet: clear message, no open form; it can still run a permissionless step", async ({ page }) => {
  const other = randomAddress();
  const { chain, sim } = fundChain("settled-rebuilt");
  const errors = await openFund(page, chain, { address: other });
  await expect(page.getByTestId("fund-role")).toHaveText("Not the fund wallet");
  await expect(err(page)).toHaveAttribute("data-kind", "not-fund");
  await expect(err(page)).toContainText("This wallet is not the fund wallet");
  await expect(err(page)).toContainText(`Only the fund wallet (${SIM_FUND.slice(0, 8)}…${SIM_FUND.slice(-6)}) can open a round`);
  await expect(page.getByTestId("fund-open")).toHaveCount(0);
  // The same wallet closes an Open round after its deadline.
  sim.rounds.push({ ...sim.cur!, state: 1, deadline: BigInt(Math.floor(Date.now() / 1000) - 30), rebuildCursor: 0n, settleCursor: 0n, winningBucket: 0 });
  // The screen refreshes on its own (every second in this test build).
  await expect(step(page)).toHaveAttribute("data-step", "close");
  await expect(err(page)).toHaveCount(0);
  chain.autoMine = true;
  await page.getByTestId("fund-close-button").click();
  await expect(step(page)).toHaveAttribute("data-step", "publish");
  expect(chain.sentCalls("closeRound")).toHaveLength(1);
  await fundDone(errors, chain);
});

test("NotFund from the contract is explained (fund address changed after load)", async ({ page }) => {
  const { chain, sim } = fundChain("settled-rebuilt");
  // Slow refresh: the change must be met by the dry run, not by the screen's own refresh.
  const errors = await openFund(page, chain, { address: SIM_FUND, fundRefreshMs: 600_000 });
  await listToSettings(page);
  await settings(page);
  await page.getByTestId("fund-settings-next").click();
  sim.fund = randomAddress();
  await page.getByTestId("fund-open-button").click();
  await expect(err(page)).toHaveAttribute("data-kind", "not-fund");
  expect(chain.sentCalls("openRound")).toHaveLength(0);
  await fundDone(errors, chain);
});

// --------------------------------------------------------------------------------------------- list

test("list: bad addresses, duplicates, zero claims and > 4 decimals are rejected and the line is named", async ({ page }) => {
  const { chain } = fundChain("settled-rebuilt");
  const errors = await openFund(page, chain);
  const [p1, p2, p3] = people(3);
  await page.getByTestId("fund-list-input").fill([`${p1}, 10`, `0xnot-an-address, 5`, `${p1}, 12`, `${p2}, 0`, `${p3}, 1.23456`, `nonsense`].join("\n"));
  await page.getByTestId("fund-list-check").click();
  const li = page.getByTestId("fund-list-errors").locator("li");
  await expect(li).toHaveText([
    'Line 2: "0xnot-an-address" is not a valid address.',
    /^Line 3: .* is already on line 1\.$/,
    "Line 4: the claim must be more than $0.",
    "Line 5: the claim 1.23456 has more than 4 decimals. The smallest step is $0.0001.",
    'Line 6: write it as "address, claim in $".',
  ]);
  await expect(page.getByTestId("fund-list-summary")).toHaveCount(0);
  await expect(page.getByTestId("fund-list-next")).toHaveCount(0);
  await fundDone(errors, chain);
});

test("list: people count, total claims, root; who already joined carries over with the claim they joined with", async ({ page }) => {
  const { chain } = fundChain("settled-rebuilt");
  const errors = await openFund(page, chain);
  await page.getByTestId("fund-list-input").fill(ROUND5_TEXT);
  await page.getByTestId("fund-list-check").click();
  await expect(page.getByTestId("fund-list-count")).toHaveText("8");
  await expect(page.getByTestId("fund-list-total")).toHaveText("$13,500");
  await expect(page.getByTestId("fund-list-root")).toHaveAttribute("data-value", ROUND5_ROOT);
  await expect(page.getByTestId("fund-list-joined")).toHaveText("7");
  const rows = page.getByTestId("fund-person");
  await expect(rows).toHaveCount(8);
  await expect(rows.nth(0)).toHaveAttribute("data-joined", "true");
  await expect(rows.nth(0)).toContainText("Already joined: carries over. Joined with a $2,000 claim. What's left is private.");
  await expect(rows.nth(7)).toHaveAttribute("data-joined", "false");
  await expect(rows.nth(7)).toContainText("New");
  // A different claim for someone who already joined is named and blocks the list.
  const fay = ROUND_LISTS["5"][5].address;
  await page.getByTestId("fund-list-input").fill(ROUND5_TEXT.replace(`${fay}, 1500`, `${fay}, 2000`));
  await page.getByTestId("fund-list-check").click();
  await expect(page.getByTestId("fund-list-errors")).toHaveText(/Line 6: 0x4692…3E1d already joined with a \$1,500 claim and keeps it\. Write \$1,500 on this line\./);
  await expect(page.getByTestId("fund-list-next")).toBeDisabled();
  await fundDone(errors, chain);
});

test("list: someone who already joined but is not in this app's stored lists carries over, claim not checked here", async ({ page }) => {
  const extra = getAddress(randomAddress());
  const { chain } = fundChain("settled-rebuilt", { participants: [...ROUND4_PEOPLE, extra] });
  const errors = await openFund(page, chain);
  await page.getByTestId("fund-list-input").fill(`${ROUND5_TEXT}\n${extra}, 700`);
  await page.getByTestId("fund-list-check").click();
  await expect(page.getByTestId("fund-list-count")).toHaveText("9");
  const row = page.locator(`[data-testid="fund-person"][data-address="${extra}"]`);
  await expect(row).toHaveAttribute("data-joined", "true");
  await expect(row).toContainText("$700 · Already joined: carries over. Their claim isn't in this app's stored lists, so it's not checked here.");
  // People who are in the stored lists still show their own stored claim.
  await expect(page.getByTestId("fund-person").nth(0)).toContainText("Joined with a $2,000 claim. What's left is private.");
  await fundDone(errors, chain);
});

// --------------------------------------------------------------------------------------------- price buttons style

const TRANSPARENT = "rgba(0, 0, 0, 0)";

for (const width of [390, 320])
  test(`price cap legend is plain text (no button background) and doesn't overlap the options @ ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const { chain } = fundChain("settled-rebuilt");
    const errors = await openFund(page, chain);
    await listToSettings(page);
    const legend = page.locator('[data-testid="fund-cap"] legend');
    const legendSpan = legend.locator("span");
    await expect(legendSpan).toHaveText("The most the fund will pay per $1 of claim.");
    const ls = await legendSpan.evaluate((e) => {
      const c = getComputedStyle(e);
      return { bg: c.backgroundColor, radius: c.borderTopLeftRadius, weight: c.fontWeight };
    });
    expect(ls.bg).toBe(TRANSPARENT);
    expect(ls.radius).toBe("0px");
    expect(Number(ls.weight)).toBeLessThan(600);
    const opts = page.locator('[data-testid="fund-cap"] label span');
    await expect(opts).toHaveCount(8);
    // Legend and options measured in one go (same layout, same scroll position): the step-change auto-scroll can still
    // be moving the page, and boxes read in separate calls would then come from different scroll positions.
    const m = await page.evaluate(() => {
      const lg = document.querySelector('[data-testid="fund-cap"] legend')!.getBoundingClientRect();
      const os = [...document.querySelectorAll('[data-testid="fund-cap"] label span')].map((e) => ({ top: e.getBoundingClientRect().top, bg: getComputedStyle(e).backgroundColor }));
      return { legendBottom: lg.bottom, os };
    });
    m.os.forEach((o, i) => {
      expect(o.top, `option ${i} starts below the legend`).toBeGreaterThanOrEqual(m.legendBottom);
      expect(o.bg).not.toBe(TRANSPARENT);
    });
    await checkLayout(page);
    await fundDone(errors, chain);
  });

test("Join price options keep their button styling, including Never exit", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const chain = joinTestChain();
  await chain.attach(page);
  await installMockWallet(page, { address: FAY });
  await page.clock.install({ time: JOIN_TEST_NOW });
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await page.getByTestId("choose-button").click();
  const spans = page.locator('[data-testid="bucket-select"] label span');
  await expect(spans.first()).toBeVisible();
  const styles = await spans.evaluateAll((els) =>
    els.map((e) => {
      const c = getComputedStyle(e);
      return { nv: e.parentElement!.classList.contains("nv"), bg: c.backgroundColor, minH: c.minHeight, radius: c.borderTopLeftRadius, size: c.fontSize, weight: c.fontWeight, display: c.display };
    }),
  );
  expect(styles.length).toBeGreaterThan(1);
  const nv = styles.filter((s) => s.nv);
  expect(nv).toHaveLength(1);
  for (const s of styles) {
    expect(s.bg).not.toBe(TRANSPARENT);
    expect(s.radius).toBe("29px");
    expect(s.weight).toBe("750");
    expect(s.display).toBe("grid");
    expect(s.minH).toBe(s.nv ? "50px" : "58px");
    expect(s.size).toBe(s.nv ? "17px" : "20px");
  }
  // Checked option: gold button.
  await page.getByTestId("bucket-option-0").check();
  const checked = page.locator('[data-testid="bucket-select"] label.nv span');
  await expect(checked).toHaveCSS("color", "rgb(255, 255, 255)");
  // The background moves to gold with a .2s transition. A CSS transition only advances when the browser draws frames,
  // and under a loaded full run (software WebGL for the capsule) frames can stall for a long time, which left the
  // background at its start value. The transition must exist; it is then finished (Web Animations API) so the end
  // style is read without depending on frame timing.
  await expect(checked).toHaveCSS("transition-property", /(^|, )background(, |$)/);
  await expect(checked).toHaveCSS("transition-duration", /(^|, )0\.2s(, |$)/);
  await checked.evaluate((el) => el.getAnimations().forEach((a) => a.finish()));
  await expect(checked).toHaveCSS("background-color", "rgb(16, 17, 18)"); // --gold (end of the .2s transition)
});

test("publish first: root mismatch blocks opening and offers the list as a file", async ({ page }) => {
  const { chain } = fundChain("settled-rebuilt");
  const errors = await openFund(page, chain);
  await page.getByTestId("fund-list-input").fill(listText(ROUND_LISTS["4"]));
  await page.getByTestId("fund-list-check").click();
  await expect(page.getByTestId("fund-publish")).toHaveAttribute("data-status", "mismatch");
  await expect(page.getByTestId("fund-publish")).toContainText("Publish the list first.");
  await expect(page.getByTestId("fund-publish")).toContainText("This app stores a different Round 5 list");
  const dl = page.getByTestId("fund-list-download");
  await expect(dl).toHaveAttribute("download", "round-5-list.ts");
  const file = decodeURIComponent((await dl.getAttribute("href"))!.replace(/^data:text\/plain;charset=utf-8,/, ""));
  expect(file).toContain("const LIST_ROUND_5: ReadonlyArray<ListLeaf> = [");
  expect(file).toContain(`{ address: "${ROUND4_PEOPLE[0]}", claim: 20000000n }, // $2,000`);
  await expect(page.getByTestId("fund-list-next")).toBeDisabled();
  await expect(page.getByTestId("fund-settings")).toHaveCount(0);
  expect(chain.txs).toHaveLength(0);
  await fundDone(errors, chain);
});

test("publish first: no stored list for the new round id (Round 8) blocks opening", async ({ page }) => {
  const { chain } = fundChain("settled-rebuilt", { roundId: 7 });
  const errors = await openFund(page, chain);
  await page.getByTestId("fund-list-input").fill(ROUND5_TEXT);
  await page.getByTestId("fund-list-check").click();
  await expect(page.getByTestId("fund-publish")).toHaveAttribute("data-status", "missing");
  await expect(page.getByTestId("fund-publish")).toContainText("This app does not store a list for Round 8 yet.");
  await expect(page.getByTestId("fund-list-download")).toHaveAttribute("download", "round-8-list.ts");
  await expect(page.getByTestId("fund-list-next")).toBeDisabled();
  await fundDone(errors, chain);
});

test("publish first: Round 6 settled, the stored Round 7 list (same as Round 6) is recognised and opening can go on", async ({ page }) => {
  const { chain } = fundChain("settled-rebuilt", { roundId: 6 });
  const errors = await openFund(page, chain);
  await expect(page.getByTestId("fund-next")).toHaveText("Next: the fund opens Round 7. Only the fund wallet can do it.");
  await page.getByTestId("fund-list-input").fill(listText(ROUND_LISTS["7"]));
  await page.getByTestId("fund-list-check").click();
  await expect(page.getByTestId("fund-publish")).toHaveAttribute("data-status", "ok");
  await expect(page.getByTestId("fund-list-root")).toHaveAttribute("data-value", "0xb1a748fcc4192b71ee4089bffa12d42ae0365c493d9510b4d7ad16d7b3aa6928");
  await expect(page.getByTestId("fund-list-download")).toHaveCount(0);
  await expect(page.getByTestId("fund-list-next")).toBeEnabled();
  await page.getByTestId("fund-list-next").click();
  await expect(page.getByTestId("fund-settings")).toBeVisible();
  await settings(page, { minutes: 60, budget: "0" });
  await page.getByTestId("fund-settings-next").click();
  await expect(page.getByTestId("fund-review-round")).toHaveText("7");
  await expect(page.getByTestId("fund-open-button")).toHaveText("Open Round 7");
  expect(chain.txs).toHaveLength(0);
  await fundDone(errors, chain);
});

// --------------------------------------------------------------------------------------------- open a round

test("open with a budget: mint (testnet only), approve the exact amount, review, open", async ({ page }) => {
  const { chain, sim } = fundChain("settled-rebuilt", { usdcBalance: 0n });
  const errors = await openFund(page, chain);
  await listToSettings(page);
  await settings(page, { cap: 6, minutes: 90, budget: "250.5" });
  await expect(page.getByTestId("fund-warning")).toHaveText("Money you add can't be withdrawn, even if it isn't used.");
  await expect(page.getByTestId("fund-deadline-local")).toContainText("GMT+9");
  await expect(page.getByTestId("fund-budget-error")).toContainText("Mint test USDC (testnet only) or add less");
  await expect(page.getByTestId("fund-settings-next")).toBeDisabled();
  await expect(page.getByTestId("fund-mint-button")).toHaveText("Mint $1,000 test USDC (testnet only)");
  await page.getByTestId("fund-mint-button").click();
  await waitPending(page, "mint");
  chain.mine(undefined, "success");
  await expect(page.getByTestId("fund-usdc")).toContainText("This wallet holds $1,000 test USDC. Approved for ExitFair: $0.");
  await page.getByTestId("fund-settings-next").click();
  // Review everything.
  await expect(page.getByTestId("fund-review-round")).toHaveText("5");
  await expect(page.getByTestId("fund-review-people")).toHaveText("8");
  await expect(page.getByTestId("fund-review-total")).toHaveText("$13,500");
  await expect(page.getByTestId("fund-review-root")).toHaveAttribute("data-value", ROUND5_ROOT);
  await expect(page.getByTestId("fund-review-cap")).toHaveText("30¢ per $1");
  await expect(page.getByTestId("fund-review-deadline")).toContainText("GMT+9");
  await expect(page.getByTestId("fund-review-budget")).toHaveText("$250.50");
  await expect(page.getByTestId("fund-warning")).toBeVisible();
  await expect(page.getByTestId("fund-open-button")).toBeDisabled();
  await expect(page.getByTestId("fund-approve-button")).toBeDisabled(); // ack first
  await page.getByTestId("fund-ack").check();
  await page.getByTestId("fund-approve-button").click();
  await waitPending(page, "approve");
  chain.mine(undefined, "success");
  await expect(page.getByTestId("fund-approve-status")).toHaveText("Approved: exactly $250.50 test USDC.");
  await expect(page.getByTestId("fund-approve-button")).toHaveCount(0);
  await page.getByTestId("fund-open-button").click();
  await waitPending(page, "open");
  chain.mine(undefined, "success");
  await expect(step(page)).toHaveAttribute("data-step", "wait");
  await expect(page.getByTestId("fund-round")).toHaveText("5");
  await expect(page.getByTestId("fund-state")).toHaveText("Open");
  // On chain: exact approve, one open with the checked settings, nothing unlimited.
  expect(sim.applied).toEqual([`mint:1000000000`, `approve:250500000`, "openRound"]);
  const r = sim.cur!;
  expect(r.merkleRoot).toBe(ROUND5_ROOT);
  expect(r.priceCapBucket).toBe(6);
  expect(r.addedBudget).toBe(250_500_000n);
  expect(Number(r.deadline) - Date.now() / 1000).toBeGreaterThan(85 * 60);
  expect(sim.allowanceOf(SIM_FUND)).toBe(0n);
  await fundDone(errors, chain);
});

test("open with $0 budget: no approve; deadline under 10 minutes is refused", async ({ page }) => {
  const { chain, sim } = fundChain("cancelled", { participants: 3 });
  const errors = await openFund(page, chain);
  await listToSettings(page);
  await settings(page, { minutes: 5 });
  await expect(page.getByTestId("fund-deadline-error")).toHaveText("The deadline must be at least 10 minutes from now.");
  await expect(page.getByTestId("fund-settings-next")).toBeDisabled();
  await page.getByTestId("fund-deadline-input").fill(await localIn(page, 30));
  await page.getByTestId("fund-settings-next").click();
  await expect(page.getByTestId("fund-approve-button")).toHaveCount(0);
  await expect(page.getByTestId("fund-ack")).toHaveCount(0);
  chain.autoMine = true;
  await page.getByTestId("fund-open-button").click();
  await expect(step(page)).toHaveAttribute("data-step", "wait");
  expect(sim.applied).toEqual(["openRound"]);
  expect(chain.sentCalls("approve")).toHaveLength(0);
  await fundDone(errors, chain);
});

test("an existing different allowance is replaced by the exact amount (never unlimited)", async ({ page }) => {
  const { chain, sim } = fundChain("settled-rebuilt", { usdcBalance: 10_000_000_000n, allowance: 5_000_000n });
  const errors = await openFund(page, chain);
  await listToSettings(page);
  await settings(page, { budget: "100" });
  await page.getByTestId("fund-settings-next").click();
  await page.getByTestId("fund-ack").check();
  chain.autoMine = true;
  await page.getByTestId("fund-approve-button").click();
  await expect(page.getByTestId("fund-approve-status")).toHaveText("Approved: exactly $100 test USDC.");
  expect(sim.applied).toEqual(["approve:100000000"]);
  await fundDone(errors, chain);
});

// --------------------------------------------------------------------------------------------- reload recovery

test("reload during approve: exactly 1 approve transaction, the draft comes back", async ({ page }) => {
  const { chain, sim } = fundChain("settled-rebuilt", { usdcBalance: 10_000_000_000n });
  const errors = await openFund(page, chain);
  await listToSettings(page);
  await settings(page, { budget: "100" });
  await page.getByTestId("fund-settings-next").click();
  await page.getByTestId("fund-ack").check();
  await page.getByTestId("fund-approve-button").click();
  await waitPending(page, "approve");
  await page.reload();
  await waitPending(page, "approve");
  await expect(page.getByTestId("fund-approve-button")).toHaveCount(0);
  chain.mine(undefined, "success");
  await expect(page.getByTestId("fund-review")).toBeVisible();
  await expect(page.getByTestId("fund-approve-status")).toHaveText("Approved: exactly $100 test USDC.");
  await page.getByTestId("fund-ack").check();
  chain.autoMine = true;
  await page.getByTestId("fund-open-button").click();
  await expect(step(page)).toHaveAttribute("data-step", "wait");
  expect(chain.sentCalls("approve")).toHaveLength(1);
  expect(chain.sentCalls("openRound")).toHaveLength(1);
  expect(sim.applied).toEqual(["approve:100000000", "openRound"]);
  await fundDone(errors, chain);
});

test("reload during open: exactly 1 openRound transaction", async ({ page }) => {
  const { chain, sim } = fundChain("settled-rebuilt");
  const errors = await openFund(page, chain);
  await listToSettings(page);
  await settings(page);
  await page.getByTestId("fund-settings-next").click();
  await page.getByTestId("fund-open-button").click();
  await waitPending(page, "open");
  await page.reload();
  await waitPending(page, "open");
  await expect(page.getByTestId("fund-open-button")).toHaveCount(0);
  await page.waitForTimeout(1500);
  expect(chain.sentCalls("openRound")).toHaveLength(1);
  chain.mine(undefined, "success");
  await expect(step(page)).toHaveAttribute("data-step", "wait");
  expect(chain.sentCalls("openRound")).toHaveLength(1);
  expect(sim.applied).toEqual(["openRound"]);
  await fundDone(errors, chain);
});

test("reload during payout: exactly 1 settleBatch transaction for that batch", async ({ page }) => {
  const { chain, sim } = fundChain("settling", { participants: 30, settleCursor: 0n });
  const errors = await openFund(page, chain);
  await page.getByTestId("fund-payout-button").click();
  await waitPending(page, "payout");
  await page.reload();
  await waitPending(page, "payout");
  await expect(page.getByTestId("fund-payout-button")).toHaveCount(0);
  await page.waitForTimeout(1500);
  expect(chain.sentCalls("settleBatch")).toHaveLength(1);
  chain.mine(undefined, "success");
  await expect(page.getByTestId("fund-progress")).toHaveAttribute("data-done", "10");
  expect(chain.sentCalls("settleBatch")).toHaveLength(1);
  expect(sim.applied).toEqual(["settleBatch:10"]);
  await fundDone(errors, chain);
});

// --------------------------------------------------------------------------------------------- batches

test("30 people: payout (10 per tx) and prepare (8 per tx) finish in several batches, then the fund can open", async ({ page }) => {
  const { chain, sim } = fundChain("settling", { participants: 30, settleCursor: 0n });
  const errors = await openFund(page, chain);
  chain.autoMine = true;
  for (const done of [10, 20, 30]) {
    await page.getByTestId("fund-payout-button").click();
    if (done < 30) await expect(page.getByTestId("fund-progress")).toHaveAttribute("data-done", String(done));
  }
  await expect(step(page)).toHaveAttribute("data-step", "prepare");
  for (const done of [8, 16, 24, 30]) {
    await expect(page.getByTestId("fund-prepare-button")).toHaveText(`Prepare the next ${done === 30 ? 6 : 8}`);
    await page.getByTestId("fund-prepare-button").click();
    if (done < 30) await expect(page.getByTestId("fund-progress")).toHaveAttribute("data-done", String(done));
  }
  await expect(step(page)).toHaveAttribute("data-step", "open");
  expect(chain.sentCalls("settleBatch")).toHaveLength(3);
  expect(chain.sentCalls("rebuildBatch")).toHaveLength(4);
  expect(sim.applied).toEqual(["settleBatch:10", "settleBatch:10", "settleBatch:10", "rebuildBatch:8", "rebuildBatch:8", "rebuildBatch:8", "rebuildBatch:8"]);
  await fundDone(errors, chain);
});

// --------------------------------------------------------------------------------------------- someone else first

test("someone else closes the round first: the screen moves on with no error and sends nothing", async ({ page }) => {
  const { chain, sim } = fundChain("open-after");
  // Slow refresh: the click must meet the change in the fresh read before sending, not in the screen's own refresh.
  const errors = await openFund(page, chain, { address: SIM_FUND, fundRefreshMs: 600_000 });
  await expect(page.getByTestId("fund-close-button")).toBeVisible();
  sim.other("closeRound");
  await page.getByTestId("fund-close-button").click();
  await expect(step(page)).toHaveAttribute("data-step", "publish");
  await expect(page.getByTestId("fund-notice")).toHaveAttribute("data-kind", "moved");
  await expect(err(page)).toHaveCount(0);
  expect(chain.txs).toHaveLength(0);
  await fundDone(errors, chain);
});

test("someone else finishes a step while ours is pending: ours reverts, the screen moves on with no error", async ({ page }) => {
  const { chain, sim } = fundChain("open-after");
  const errors = await openFund(page, chain);
  await page.getByTestId("fund-close-button").click();
  await waitPending(page, "close");
  sim.other("closeRound");
  chain.mine(undefined, "success"); // ours is no longer valid: the simulator reverts it
  expect(chain.tx().outcome).toBe("reverted");
  await expect(step(page)).toHaveAttribute("data-step", "publish");
  await expect(page.getByTestId("fund-notice")).toHaveAttribute("data-kind", "moved");
  await expect(err(page)).toHaveCount(0);
  expect(await everShown(page)).not.toContain("The transaction failed");
  await fundDone(errors, chain);
});

test("someone else prepares the last batch first (RebuildAlreadyComplete on the dry run): no error", async ({ page }) => {
  const { chain, sim } = fundChain("settled-partial", { participants: 12, rebuildCursor: 8n });
  const errors = await openFund(page, chain, { address: SIM_FUND, fundRefreshMs: 60_000 });
  await expect(page.getByTestId("fund-prepare-button")).toBeVisible();
  sim.other("rebuildBatch", [8n]);
  await page.getByTestId("fund-prepare-button").click();
  await expect(step(page)).toHaveAttribute("data-step", "open");
  await expect(err(page)).toHaveCount(0);
  expect(chain.txs).toHaveLength(0);
  await fundDone(errors, chain);
});

// --------------------------------------------------------------------------------------------- publish the price

test("publish the price: public decryption + proof through the SDK stand-in, then finalizePrice; no price input exists", async ({ page }) => {
  const { chain, sim } = fundChain("closed");
  sim.winner = 4;
  const errors = await openFund(page, chain, { address: randomAddress(), publicWinner: 4 });
  await expect(page.locator('[data-testid="fund-view"] input:not([type=checkbox]):not([type=radio]), [data-testid="fund-view"] textarea')).toHaveCount(0);
  await fw.hold(page, "public-decrypt");
  await page.getByTestId("fund-publish-button").click();
  await expect(page.getByTestId("fund-tx-status")).toHaveAttribute("data-state", "decrypting");
  await expect(page.getByTestId("fund-publish-button")).toHaveText("Asking Zama");
  await fw.open(page, "public-decrypt");
  await waitPending(page, "publish");
  const [tx] = chain.sentCalls("finalizePrice");
  expect(tx.data).toContain(MOCK_PROOF.slice(2));
  chain.mine(undefined, "success");
  await expect(step(page)).toHaveAttribute("data-step", "payout");
  await expect(page.getByTestId("fund-state")).toHaveText("Paying out");
  await expect(page.getByTestId("fund-round")).toHaveText("4");
  await expect(page.getByTestId("fund-capsule-caption")).toHaveText("Round price 20¢");
  expect(sim.applied).toEqual(["finalizePrice:4"]);
  await fundDone(errors, chain);
});

// --------------------------------------------------------------------------------------------- messages

test("too early: the chain says the deadline is not reached", async ({ page }) => {
  const { chain, sim } = fundChain("open-before", { deadlineOffsetSec: 600 });
  // The page's clock is past the deadline, the chain's is not.
  await page.clock.setFixedTime(new Date((Number(sim.cur!.deadline) + 60) * 1000));
  const errors = await openFund(page, chain);
  await expect(step(page)).toHaveAttribute("data-step", "close");
  await page.getByTestId("fund-close-button").click();
  await expect(err(page)).toHaveAttribute("data-kind", "too-early");
  await expect(err(page)).toContainText("Too early to close the round");
  await expect(err(page)).toContainText("GMT+9");
  expect(chain.txs).toHaveLength(0);
  await fundDone(errors, chain);
});

test("too few people: closing cancels the round, with a warning before and a message after", async ({ page }) => {
  const { chain } = fundChain("open-after", { participants: 3 });
  const errors = await openFund(page, chain);
  await expect(page.getByTestId("fund-cancel-warning")).toContainText("Only 3 people have joined. At least 5 are needed, so closing cancels Round 4.");
  chain.autoMine = true;
  await page.getByTestId("fund-close-button").click();
  await expect(page.getByTestId("fund-state")).toHaveText("Cancelled");
  await expect(page.getByTestId("fund-cancelled")).toContainText("Too few people joined Round 4 (fewer than 5), so it was cancelled.");
  await expect(step(page)).toHaveAttribute("data-step", "open");
  await fundDone(errors, chain);
});

test("token paused and contract blocked: clear messages, pay out disabled; TokenPaused on the dry run too", async ({ page }) => {
  const { chain, sim } = fundChain("settling", { participants: 12 });
  sim.paused = true;
  const errors = await openFund(page, chain);
  await expect(err(page)).toHaveAttribute("data-kind", "token-paused");
  await expect(err(page)).toContainText("The payout token is paused");
  await expect(page.getByTestId("fund-payout-button")).toBeDisabled();
  sim.paused = false;
  sim.blocked = true;
  await expect(err(page)).toHaveAttribute("data-kind", "contract-blocked");
  await expect(err(page)).toContainText("ExitFair is blocked on the payout token");
  sim.blocked = false;
  await expect(err(page)).toHaveCount(0);
  await expect(page.getByTestId("fund-payout-button")).toBeEnabled();
  expect(chain.txs).toHaveLength(0);
  await fundDone(errors, chain);
});

test("TokenPaused revert on the dry run is explained", async ({ page }) => {
  const { chain, sim } = fundChain("settling", { participants: 12 });
  const errors = await openFund(page, chain, { address: SIM_FUND, fundRefreshMs: 60_000 });
  await expect(page.getByTestId("fund-payout-button")).toBeEnabled();
  // Paused between the screen's last read and the click: the fresh read before sending sees it.
  sim.paused = true;
  await page.getByTestId("fund-payout-button").click();
  await expect(err(page)).toHaveAttribute("data-kind", "token-paused");
  expect(chain.txs).toHaveLength(0);
  await fundDone(errors, chain);
});

test("low tBNB: refused before the wallet is asked", async ({ page }) => {
  const { chain } = fundChain("open-after");
  chain.balance = 1_000n;
  const errors = await openFund(page, chain);
  await page.getByTestId("fund-close-button").click();
  await expect(err(page)).toHaveAttribute("data-kind", "low-gas");
  await expect(err(page)).toContainText("Not enough test BNB for the network fee");
  expect(await fw.calls(page)).not.toContain("eth_sendTransaction");
  await fundDone(errors, chain);
});

test("rejected in the wallet: nothing sent, ask again works", async ({ page }) => {
  const { chain } = fundChain("open-after");
  const errors = await openFund(page, chain);
  await fw.hold(page, "reject-send");
  await page.getByTestId("fund-close-button").click();
  await expect(err(page)).toHaveAttribute("data-kind", "rejected");
  await expect(err(page)).toContainText("You refused the transaction in your wallet");
  expect(chain.txs).toHaveLength(0);
  await page.evaluate(() => (window as unknown as { __fw: { open(n: string): void } }).__fw.open("reject-send"));
  chain.autoMine = true;
  await page.getByTestId("fund-error-action").click();
  await expect(step(page)).toHaveAttribute("data-step", "publish");
  expect(chain.sentCalls("closeRound")).toHaveLength(1);
  await fundDone(errors, chain);
});

test("double click sends once; a wallet switch keeps the lock; a network change blocks sending", async ({ page }) => {
  const { chain } = fundChain("settling", { participants: 30 });
  const errors = await openFund(page, chain);
  await fw.hold(page, "send");
  await page.getByTestId("fund-payout-button").dblclick();
  await expect.poll(() => fw.waiting(page, "send")).toBe(1);
  await fw.open(page, "send");
  await waitPending(page, "payout");
  expect(chain.sentCalls("settleBatch")).toHaveLength(1);
  // Another wallet: the browser-wide lock stays (no second send of the same batch).
  await fw.setAccount(page, randomAddress());
  await expect(page.getByTestId("fund-role")).toHaveText("Not the fund wallet");
  await waitPending(page, "payout");
  chain.mine(undefined, "success");
  await expect(page.getByTestId("fund-progress")).toHaveAttribute("data-done", "10");
  // Wrong network.
  await fw.emit(page, "chainChanged", "0x1");
  await expect(err(page)).toHaveAttribute("data-kind", "wrong-network");
  await expect(page.getByTestId("fund-payout-button")).toBeDisabled();
  expect(chain.sentCalls("settleBatch")).toHaveLength(1);
  await fundDone(errors, chain);
});

test("dropped transaction (nonce moved, step not done, two checks): it can be sent again", async ({ page }) => {
  const { chain } = fundChain("open-after");
  const errors = await openFund(page, chain);
  await page.getByTestId("fund-close-button").click();
  await waitPending(page, "close");
  await nonceKnown(page);
  chain.replace(undefined, { joined: false });
  await expect(err(page)).toHaveAttribute("data-kind", "tx-dropped", { timeout: 20_000 });
  await expect(page.getByTestId("fund-close-button")).toBeEnabled();
  await fundDone(errors, chain);
});

test("RPC fallback: the first public RPC hangs, the screen still loads and runs a step", async ({ page }) => {
  const { chain } = fundChain("open-after");
  chain.hostMode[RPCS[0]] = "hang";
  const errors = await openFund(page, chain, { address: SIM_FUND, rpc: RPCS[1] });
  chain.autoMine = true;
  await page.getByTestId("fund-close-button").click();
  await expect(step(page)).toHaveAttribute("data-step", "publish", { timeout: 30_000 });
  await fundDone(errors, chain);
});

// --------------------------------------------------------------------------------------------- layout, keyboard, motion

test.describe("320 px, keyboard, reduced motion", () => {
  test.use({ viewport: { width: 320, height: 700 }, reducedMotion: "reduce" });
  test("open form fits 320 px, is keyboard-operable with a focus ring, capsule is calm", async ({ page }) => {
    const { chain } = fundChain("settled-rebuilt");
    const errors = await openFund(page, chain);
    await page.getByTestId("fund-list-input").fill(ROUND5_TEXT);
    await page.getByTestId("fund-list-check").click();
    await expect(page.getByTestId("fund-publish")).toHaveAttribute("data-status", "ok");
    await checkLayout(page);
    await expect(page.getByTestId("fund-capsule")).toHaveAttribute("data-calm", "true", { timeout: 15_000 });
    // Keyboard: Tab from the textarea reaches "Check the list" and "Next: settings" with a visible focus ring.
    await page.getByTestId("fund-list-input").focus();
    const want = ["fund-list-check", "fund-list-next"];
    const reached = new Set<string>();
    for (let i = 0; i < 30 && reached.size < want.length; i++) {
      await page.keyboard.press("Tab");
      const r = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        return { id: el?.getAttribute("data-testid") ?? "", outline: el ? getComputedStyle(el).outlineStyle : "none" };
      });
      if (want.includes(r.id)) {
        expect(r.outline, `focus ring on ${r.id}`).not.toBe("none");
        reached.add(r.id);
      }
    }
    expect([...reached].sort()).toEqual(want.sort());
    await page.keyboard.press("Enter"); // Next: settings
    await expect(page.getByTestId("fund-settings")).toBeVisible();
    await page.getByTestId("fund-cap-option-1").focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("fund-cap-option-2")).toBeChecked();
    await checkLayout(page);
    await fundDone(errors, chain);
  });

  test("payout progress fits 320 px", async ({ page }) => {
    const { chain } = fundChain("settling", { participants: 30, settleCursor: 10n });
    const errors = await openFund(page, chain);
    await expect(page.getByTestId("fund-progress")).toBeVisible();
    await checkLayout(page);
    await fundDone(errors, chain);
  });
});

// --------------------------------------------------------------------------------------------- small fixes

test("Join says Finished (not Settled) for a settled round with a price, like Live round", async ({ page }) => {
  const chain = new MockChain();
  chain.live = { id: 5n, state: 4, winningBucket: 7 };
  await chain.attach(page);
  await installMockWallet(page);
  await page.goto("/#join");
  await expect(page.getByTestId("round-state")).toHaveText("Finished");
  await page.getByTestId("nav-round").click();
  await expect(page.getByTestId("live-state")).toHaveText("State: Finished");
  expect(await everShown(page)).not.toMatch(/Settled/);
});

test("Replay: while the chain check runs the list line says 'Checking the live chain…'", async ({ page }) => {
  const chain = new MockChain();
  chain.history = true;
  for (const h of RPCS) chain.hostDelay[h] = 2_500;
  await chain.attach(page);
  await page.goto("/");
  await expect(page.getByTestId("replay-list")).toHaveText("Checking the live chain…");
  await expect(page.getByTestId("replay-list")).toHaveAttribute("data-verified", "checking");
  await expect(page.getByTestId("replay-list")).not.toContainText("could not be checked");
  await expect(page.getByTestId("replay-list")).toHaveAttribute("data-verified", "chain", { timeout: 30_000 });
});
