// Step 3 Part 1 review fixes: no false "You need test BNB" flash (2c), join state survives tab switches (2d),
// past-deadline round line (3), "Getting ready…" on the capsule button while the tools load (4).
// Offline and deterministic like wallet-safety.spec.ts: MockChain answers the public RPCs, the wallet is the mock
// EIP-1193 provider and the Zama SDK is the build-time-gated stand-in of lib/e2e.ts.
import { expect, test, type Page } from "@playwright/test";
import { connect, randomAddress, waitForRound, watchConsole } from "./helpers";
import { everShown, FAY, fw, handlesOf, installMockWallet, MockChain, storedPending, type WalletOpts } from "./mocks";

test.skip(!!process.env.BASE_URL, "needs the local e2e build (NEXT_PUBLIC_EXITFAIR_E2E=1) - not available on a deployed preview");
test.use({ viewport: { width: 1280, height: 800 } });

const NO_GAS = "You need test BNB";

async function setup(page: Page, chain: MockChain, wallet?: WalletOpts) {
  const errors = watchConsole(page);
  await chain.attach(page);
  await installMockWallet(page, wallet);
  return errors;
}

async function done(page: Page, errors: string[], chain: MockChain) {
  expect(chain.external, "requests that left the machine").toEqual([]);
  expect(errors, "console errors").toEqual([]);
}

/** Navigates with the header tabs (hash routing, no reload). */
async function goTab(page: Page, view: "replay" | "join" | "round") {
  await page.getByTestId(`nav-${view}`).click();
  await expect(page.getByTestId(`nav-${view}`)).toHaveAttribute("aria-current", "page");
}

/** The Join panel is kept mounted off its tab, but hidden, inert, unfocusable and out of the accessibility tree. */
async function expectJoinHidden(page: Page) {
  const view = page.getByTestId("join-view");
  await expect(view).toBeHidden();
  await expect(view).toHaveAttribute("inert", "");
  await expect(view).toHaveAttribute("hidden", "");
  await expect(page.getByRole("heading", { name: "Join ExitFair" })).toHaveCount(0); // not in the a11y tree
  await expect(page.getByTestId("capsule")).toHaveAttribute("data-paused", "true"); // 3D scene paused
  // Nothing inside can take focus.
  const focusable = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="join-view"]')!;
    for (const el of root.querySelectorAll<HTMLElement>("button, input, a[href]")) {
      el.focus();
      if (document.activeElement === el) return el.outerHTML.slice(0, 120);
    }
    return null;
  });
  expect(focusable).toBeNull();
}

async function expectJoinShown(page: Page) {
  await expect(page.getByTestId("join-view")).toBeVisible();
  await expect(page.getByTestId("capsule")).toHaveAttribute("data-paused", "false");
}

/** Frames drawn by the 3D scene (null when WebGL is not used). */
const frames = (page: Page) =>
  page.evaluate(() => {
    const el = document.querySelector('[data-testid="capsule"]') as (HTMLElement & { __scene?: { frames(): number } }) | null;
    return el?.__scene ? el.__scene.frames() : null;
  });

// ------------------------------------------------------------------------------------------------ 2c no-gas flash

test("2c (i) unlisted wallet, balance 0 arrives before the round: never shows 'You need test BNB'", async ({ page }) => {
  const chain = new MockChain();
  chain.balance = 0n;
  const release = chain.holdRound();
  const nobody = randomAddress();
  const errors = await setup(page, chain, { address: nobody });
  await page.goto("/#join");
  await connect(page);
  // Balance (0) and hasEverJoined are read while the round is still held.
  await expect.poll(() => chain.methods.includes("eth_getBalance")).toBe(true);
  await expect(page.getByTestId("round-state")).toHaveAttribute("data-state", "loading");
  await expect(page.locator('[data-testid="eligibility"] [data-state]')).toHaveText("Checking the list");
  await expect(page.getByRole("heading", { name: "Checking the list" })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByTestId("error-message")).toHaveCount(0);

  release();
  await waitForRound(page);
  const err = page.getByTestId("error-message");
  await expect(err).toHaveAttribute("data-kind", "not-listed");
  await page.waitForTimeout(500);
  expect(await everShown(page)).not.toContain(NO_GAS);
  await done(page, errors, chain);
});

test("2c (ii) listed wallet, balance 0 arrives before the round: 'You need test BNB' only after the round loads", async ({ page }) => {
  const chain = new MockChain();
  chain.balance = 0n;
  const release = chain.holdRound();
  const errors = await setup(page, chain, { address: FAY });
  await page.goto("/#join");
  await connect(page);
  await expect.poll(() => chain.methods.includes("eth_getBalance")).toBe(true);
  await expect(page.getByTestId("round-state")).toHaveAttribute("data-state", "loading");
  await expect(page.getByRole("heading", { name: "Checking the list" })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByTestId("error-message")).toHaveCount(0);
  expect(await everShown(page)).not.toContain(NO_GAS);

  release();
  await waitForRound(page);
  const err = page.getByTestId("error-message");
  await expect(err).toHaveAttribute("data-kind", "no-gas");
  await expect(err).toContainText(NO_GAS);
  // Every snapshot that ever showed the no-gas message also showed the loaded round line.
  const snaps = (await everShown(page)).split("\n----\n").filter((t) => t.includes(NO_GAS));
  expect(snaps.length).toBeGreaterThan(0);
  for (const t of snaps) expect(t).toMatch(/Round 3 · /);
  await done(page, errors, chain);
});

// ------------------------------------------------------------------------------------------- 2d tab switches

test("2d (1) pick a price, encrypt, go to Replay and back: price and encrypted value kept, no new encryption", async ({ page }) => {
  const chain = new MockChain();
  const errors = await setup(page, chain);
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await expect(page.getByRole("heading", { name: /You have a spot in Round 3/ })).toBeVisible();
  await page.getByTestId("choose-button").click();
  await page.getByTestId("bucket-option-3").check();
  await expect(page.getByTestId("sdk-status")).toHaveAttribute("data-status", "ready", { timeout: 60_000 });
  await page.getByTestId("encrypt-button").click();
  await expect(page.getByTestId("capsule")).toHaveAttribute("data-capsule-state", "sealed");
  await expect(page.getByTestId("encrypt-status")).toHaveAttribute("data-state", "done");
  const sealedText = await page.getByTestId("encrypt-status").textContent();
  expect(await fw.encrypts(page)).toBe(1);

  await goTab(page, "replay");
  await expect(page.getByTestId("placeholder-replay")).toBeVisible();
  await expectJoinHidden(page);
  const f0 = await frames(page);
  await page.waitForTimeout(600);
  if (f0 !== null) expect(await frames(page)).toBe(f0); // no frames drawn while hidden

  await goTab(page, "join");
  await expectJoinShown(page);
  await expect(page.getByRole("heading", { name: "This is final" })).toBeVisible();
  await expect(page.getByTestId("encrypt-status")).toHaveAttribute("data-state", "done");
  await expect(page.getByTestId("encrypt-status")).toHaveText(sealedText!); // same encryption (same duration text)
  await expect(page.getByTestId("capsule")).toHaveAttribute("data-capsule-state", "sealed");
  await expect(page.getByRole("heading", { name: "This is final" }).locator("..")).toContainText("15¢ minimum");
  await page.getByTestId("change-price-button").click(); // the chosen price is still selected on the ladder
  await expect(page.getByTestId("bucket-option-3")).toBeChecked();
  expect(await fw.encrypts(page)).toBe(1);
  if (f0 !== null) await expect.poll(() => frames(page)).toBeGreaterThan(f0!); // scene resumed
  await done(page, errors, chain);
});

test("2d (2) leave while the wallet popup is open, return before it answers: Join stays locked, then pending, then joined; exactly 1 tx", async ({ page }) => {
  const chain = new MockChain();
  const errors = await setup(page, chain);
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await expect(page.getByRole("heading", { name: /You have a spot in Round 3/ })).toBeVisible();
  await page.getByTestId("choose-button").click();
  await page.getByTestId("bucket-option-3").check();
  await expect(page.getByTestId("sdk-status")).toHaveAttribute("data-status", "ready", { timeout: 60_000 });
  await page.getByTestId("encrypt-button").click();
  await expect(page.getByTestId("capsule")).toHaveAttribute("data-capsule-state", "sealed");
  await page.getByTestId("final-checkbox").check();

  await fw.hold(page, "send"); // the wallet popup stays open: eth_sendTransaction not answered yet
  await page.getByTestId("join-button").click();
  await expect.poll(() => fw.waiting(page, "send")).toBe(1);
  await expect(page.getByTestId("join-status")).toHaveAttribute("data-state", "wallet");

  await goTab(page, "round");
  await expectJoinHidden(page);
  await goTab(page, "join");
  await expectJoinShown(page);
  await expect(page.getByTestId("join-status")).toHaveAttribute("data-state", "wallet");
  await expect(page.getByTestId("join-button")).toBeDisabled();
  await expect(page.getByTestId("join-button")).toHaveText("Confirm in your wallet");
  expect(chain.txs).toHaveLength(0);

  await fw.open(page, "send"); // approved in the wallet
  await expect(page.getByTestId("join-status")).toHaveAttribute("data-state", "pending");
  await expect(page.getByTestId("join-button")).toBeDisabled();
  expect(chain.txs).toHaveLength(1);
  const hash = chain.tx().hash;
  expect((await storedPending(page, FAY))?.value.hash).toBe(hash);
  chain.mine(hash, "success");
  await expect(page.getByTestId("join-status")).toHaveAttribute("data-state", "success");
  await expect(page.getByRole("heading", { name: "You're in Round 3" })).toBeVisible();
  expect(chain.txs).toHaveLength(1);
  expect((await fw.calls(page)).filter((m) => m === "eth_sendTransaction")).toHaveLength(1);
  await done(page, errors, chain);
});

test("2d (3) decrypt, switch tabs and come back: decrypted values still show", async ({ page }) => {
  const chain = new MockChain({ joined: [FAY] });
  const errors = await setup(page, chain, {
    decryptValues: { [handlesOf(FAY).minBucket]: "3", [handlesOf(FAY).remainingClaim]: "15000000" },
  });
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await expect(page.getByTestId("already-joined")).toBeVisible();
  await expect(page.getByTestId("sdk-status")).toHaveAttribute("data-status", "ready", { timeout: 60_000 });
  await page.getByTestId("decrypt-button").click();
  await expect(page.getByTestId("decrypted-min-bucket")).toHaveAttribute("data-value", "3");

  await goTab(page, "replay");
  await expectJoinHidden(page);
  await goTab(page, "round");
  await expectJoinHidden(page);
  await goTab(page, "join");
  await expectJoinShown(page);
  await expect(page.getByTestId("decrypted-min-bucket")).toHaveAttribute("data-value", "3");
  await expect(page.getByTestId("decrypted-remaining-claim")).toHaveAttribute("data-value", "15000000");
  await expect(page.getByTestId("capsule")).toHaveAttribute("data-capsule-state", "open");
  await done(page, errors, chain);
});

test("2d (4) going back to Join with the round loaded shows no 'Checking the list'", async ({ page }) => {
  const chain = new MockChain();
  const errors = await setup(page, chain);
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await expect(page.getByRole("heading", { name: /You have a spot in Round 3/ })).toBeVisible();

  await goTab(page, "replay");
  await expectJoinHidden(page);
  const mark = (await everShown(page)).length;
  await goTab(page, "join");
  await expectJoinShown(page);
  await expect(page.getByRole("heading", { name: /You have a spot in Round 3/ })).toBeVisible();
  await expect(page.getByTestId("round-id")).toHaveText("3");
  await page.waitForTimeout(300);
  const after = (await everShown(page)).slice(mark);
  expect(after).not.toContain("Checking the list");
  expect(after).not.toContain("Reading the round from the chain");
  await done(page, errors, chain);
});

// ----------------------------------------------------------------------------------- 3 past-deadline round line

test("3 round line: 'Round 3 · Open · Closes <time>' before the deadline", async ({ page }) => {
  const chain = new MockChain();
  const errors = await setup(page, chain);
  await page.goto("/#join");
  await waitForRound(page);
  const line = page.locator("p.rnd");
  await expect(line).toHaveText(/^Round 3 · Open · Closes \S.+$/);
  await expect(page.getByTestId("round-state")).toHaveText("Open");
  await expect(page.getByTestId("round-state")).not.toHaveAttribute("data-deadline-passed", "true");
  await done(page, errors, chain);
});

test("3 round line: 'Round 3 · Joining closed · <time>' after the deadline, no 'Open'", async ({ page }) => {
  const chain = new MockChain();
  chain.deadlineOffsetSec = -3_600; // still Open on chain, deadline an hour ago
  const errors = await setup(page, chain);
  await page.goto("/#join");
  await waitForRound(page);
  const line = page.locator("p.rnd");
  await expect(line).toHaveText(/^Round 3 · Joining closed · \S.+$/);
  await expect(line).not.toContainText("Open");
  await expect(line).not.toContainText("Closes");
  await expect(page.getByTestId("round-state")).toHaveText("Joining closed");
  await expect(page.getByTestId("round-state")).toHaveAttribute("data-deadline-passed", "true");
  await expect(page.getByTestId("round-deadline")).not.toBeEmpty();
  await done(page, errors, chain);
});

// --------------------------------------------------------------------------------- 4 capsule button loading copy

test("4 capsule button: 'Getting ready…' (disabled) while the tools load, then 'Open my capsule'", async ({ page }) => {
  // Hold the page's idle callbacks: the SDK only starts loading once the page is idle (hooks/useIdle.ts).
  await page.addInitScript(() => {
    const queued: (() => void)[] = [];
    const w = window as unknown as { requestIdleCallback: (cb: () => void) => number; cancelIdleCallback: (h: number) => void; __idle: () => void };
    w.requestIdleCallback = (cb) => (queued.push(cb), queued.length);
    w.cancelIdleCallback = () => {};
    w.__idle = () => queued.splice(0).forEach((cb) => cb());
  });
  const chain = new MockChain({ joined: [FAY] });
  const errors = await setup(page, chain);
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await expect(page.getByTestId("already-joined")).toBeVisible();
  const btn = page.getByTestId("decrypt-button");
  await expect(page.getByTestId("sdk-status")).toHaveAttribute("data-status", "loading");
  await expect(btn).toHaveText("Getting ready…");
  await expect(btn).toBeDisabled();
  await page.waitForTimeout(500);
  await expect(btn).toHaveText("Getting ready…");

  await page.evaluate(() => (window as unknown as { __idle: () => void }).__idle());
  await expect(page.getByTestId("sdk-status")).toHaveAttribute("data-status", "ready", { timeout: 60_000 });
  await expect(btn).toHaveText("Open my capsule");
  await expect(btn).toBeEnabled();
  await done(page, errors, chain);
});
