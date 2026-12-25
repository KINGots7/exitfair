// Public RPC fallback in the browser (lib/rpc.ts): every public RPC host is answered by MockChain through
// page.route, with per-host behaviour (answer / hang / HTTP 429 / HTTP 500). Offline and deterministic.
// The only console lines ignored are Chrome's own "Failed to load resource: ... status of 429/500" network logs for
// the responses these tests fail on purpose (watchConsole allowHttpErrors); any app console error still fails.
import { expect, test, type Page } from "@playwright/test";
import { connect, RPCS, waitForRound, watchConsole } from "./helpers";
import { fw, installMockWallet, MockChain, WALLET_RPC, type HostMode, type WalletOpts } from "./mocks";

test.skip(!!process.env.BASE_URL, "needs the local e2e build (NEXT_PUBLIC_EXITFAIR_E2E=1) - not available on a deployed preview");
test.use({ viewport: { width: 1280, height: 800 } });

const [A, B, C] = RPCS;
const BACKUP_NOTICE = "Still trying. Switching to a backup connection.";

async function setup(page: Page, chain: MockChain, wallet: WalletOpts | null) {
  const errors = watchConsole(page, { allowHttpErrors: true });
  await chain.attach(page);
  if (wallet) await installMockWallet(page, { rpc: WALLET_RPC, ...wallet });
  return errors;
}

async function done(errors: string[], chain: MockChain) {
  expect(chain.external, "requests that left the machine").toEqual([]);
  expect(errors, "console errors").toEqual([]);
}

/** Wallet methods that read chain data (anything but identity / chain id). */
const READ_METHODS = /^eth_(call|getBalance|getTransaction|getTransactionReceipt|getTransactionCount|blockNumber|estimateGas|getCode|getLogs)/;

const firstFail: [string, HostMode][] = [
  ["hangs", "hang"],
  ["answers HTTP 429", 429],
  ["answers HTTP 500", 500],
];
for (const [name, mode] of firstFail) {
  // (each case: A fails, B answers)
  test(`first RPC ${name}: the round loads from the second`, async ({ page }) => {
    const chain = new MockChain();
    chain.hostMode[A] = mode;
    const errors = await setup(page, chain, null);
    const t0 = Date.now();
    await page.goto("/#join");
    await waitForRound(page);
    const ms = Date.now() - t0;
    await expect(page.getByTestId("round-id")).toHaveText("3");
    expect(chain.hits[A], "first RPC was tried").toBeGreaterThan(0);
    expect(chain.hits[B], "second RPC answered").toBeGreaterThan(0);
    expect(chain.hits[C] ?? 0, "third RPC not needed").toBe(0);
    expect(ms, "round shown in time").toBeLessThan(mode === "hang" ? 12_000 : 8_000);
    await done(errors, chain);
  });
}

test("all public RPCs fail, wallet connected on chain 97: the round loads through the wallet provider", async ({ page }) => {
  const chain = new MockChain();
  chain.allPublic(500);
  const errors = await setup(page, chain, { chainId: "0x61" });
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await expect(page.getByTestId("chain-status")).toHaveText("BSC testnet");
  await expect(page.locator('[data-testid="eligibility"] [data-state]')).toHaveAttribute("data-state", "listed");
  await expect(page.getByRole("heading", { name: /You have a spot in Round 3/ })).toBeVisible(); // hasEverJoined + balance via the wallet too
  const calls = await fw.calls(page);
  expect(calls).toContain("eth_chainId");
  expect(calls).toContain("eth_call");
  expect(chain.hits[WALLET_RPC]).toBeGreaterThan(0);
  for (const h of RPCS) expect(chain.hits[h], h).toBeGreaterThan(0); // the public ones really were tried first
  await done(errors, chain);
});

test("all public RPCs fail, wallet on chain 1: never reads through the wallet, clear error in under 15 s", async ({ page }) => {
  const chain = new MockChain();
  chain.allPublic(500);
  const errors = await setup(page, chain, { chainId: "0x1" });
  const t0 = Date.now();
  await page.goto("/#join");
  await expect(page.getByTestId("round-state")).toHaveAttribute("data-state", "error", { timeout: 15_000 });
  const ms = Date.now() - t0;
  expect(ms).toBeLessThan(15_000);
  await expect(page.getByTestId("round-state")).toHaveText("The round could not be read from the chain.");
  await expect(page.getByTestId("round-retry")).toHaveText("Try again");

  // Connected on chain 1: the wrong-network box explains it, still no wallet reads.
  await connect(page);
  await expect(page.getByTestId("error-message")).toHaveAttribute("data-kind", "wrong-network");
  await expect(page.getByTestId("error-message")).toContainText("Your wallet is on another network");
  await page.waitForTimeout(1_000);
  const calls = await fw.calls(page);
  expect(calls.filter((m) => READ_METHODS.test(m)), "reads sent to a wallet on chain 1").toEqual([]);
  expect(calls).not.toContain("eth_call");
  expect(chain.hits[WALLET_RPC] ?? 0).toBe(0);
  await done(errors, chain);
});

test("Try again (no wallet): loading shows at once, the backup notice after 5 s, then the round loads", async ({ page }) => {
  const chain = new MockChain();
  chain.allPublic(500);
  const errors = await setup(page, chain, null);
  await page.goto("/#join");
  const state = page.getByTestId("round-state");
  await expect(state).toHaveAttribute("data-state", "error", { timeout: 15_000 });

  chain.hostMode[A] = "hang";
  chain.hostMode[B] = "hang";
  chain.hostMode[C] = "ok";
  chain.hostDelay[C] = 1_500; // A and B time out (3 s each), C answers after 1.5 s per call: ~9 s in total
  const t0 = Date.now();
  await page.getByTestId("round-retry").click();
  await expect(state).toHaveAttribute("data-state", "loading", { timeout: 300 }); // immediately
  await expect(state).toHaveText("Reading the round from the chain…");
  await expect(page.getByTestId("round-slow")).toHaveCount(0);
  await expect(page.getByTestId("round-slow")).toHaveText(BACKUP_NOTICE, { timeout: 7_000 });
  expect(Date.now() - t0).toBeGreaterThanOrEqual(4_900);
  await expect(page.getByTestId("round-id")).toHaveText("3", { timeout: 10_000 });
  expect(Date.now() - t0, "whole round load").toBeLessThan(15_000);
  await expect(page.getByTestId("round-slow")).toHaveCount(0);
  await done(errors, chain);
});

test("Try again (connected, chain 97, everything down): error box goes away at once, backup notice at 5 s, clear error again in under 15 s", async ({ page }) => {
  const chain = new MockChain();
  chain.allPublic(500);
  chain.hostMode[WALLET_RPC] = 500;
  const errors = await setup(page, chain, { chainId: "0x61" });
  await page.goto("/#join");
  await connect(page);
  const err = page.getByTestId("error-message");
  await expect(err).toHaveAttribute("data-kind", "rpc-down", { timeout: 15_000 });
  await expect(err).toContainText("The BSC testnet RPC is not answering");
  await expect(page.getByTestId("error-action")).toHaveText("Try again");

  for (const h of [...RPCS, WALLET_RPC]) chain.hostMode[h] = "hang";
  const t0 = Date.now();
  await page.getByTestId("error-action").click();
  await expect(page.getByTestId("round-state")).toHaveAttribute("data-state", "loading", { timeout: 300 });
  await expect(err).toHaveCount(0, { timeout: 300 });
  await expect(page.getByTestId("round-slow")).toHaveText(BACKUP_NOTICE, { timeout: 7_000 });
  await expect(err).toHaveAttribute("data-kind", "rpc-down", { timeout: 15_000 });
  const ms = Date.now() - t0;
  expect(ms, "error shown again within the budget").toBeLessThan(15_000);
  await expect(page.getByTestId("round-state")).toHaveAttribute("data-state", "error");
  await done(errors, chain);
});

test("all 3 RPCs hang, wallet on chain 97: the whole round load succeeds through the wallet in under 15 s", async ({ page }) => {
  const chain = new MockChain();
  chain.allPublic("hang");
  const errors = await setup(page, chain, { chainId: "0x61" });
  const t0 = Date.now();
  await page.goto("/#join");
  await expect(page.getByTestId("round-id")).toHaveText("3", { timeout: 15_000 });
  const ms = Date.now() - t0;
  expect(ms).toBeLessThan(15_000);
  expect(ms).toBeGreaterThanOrEqual(8_500); // it really waited for the 3 public RPCs (3 x 3 s) first
  const calls = await fw.calls(page);
  expect(calls).toContain("eth_call");
  for (const h of RPCS) expect(chain.hits[h], h).toBeGreaterThan(0);
  await done(errors, chain);
});

test("all 3 RPCs hang, no wallet: error with Try again in under 15 s for the whole round load", async ({ page }) => {
  const chain = new MockChain();
  chain.allPublic("hang");
  const errors = await setup(page, chain, null);
  const t0 = Date.now();
  await page.goto("/#join");
  await expect(page.getByTestId("round-state")).toHaveAttribute("data-state", "error", { timeout: 15_000 });
  expect(Date.now() - t0).toBeLessThan(15_000);
  await expect(page.getByTestId("round-retry")).toHaveText("Try again");
  await done(errors, chain);
});

test("first RPC hangs: the second round load goes straight to the working RPC (hanging host not called again)", async ({ page }) => {
  test.setTimeout(60_000);
  const chain = new MockChain();
  chain.hostMode[A] = "hang";
  const errors = await setup(page, chain, null);
  await page.goto("/#join");
  await waitForRound(page);
  const aAfterFirst = chain.hits[A];
  expect(aAfterFirst).toBeGreaterThan(0);
  const before = chain.methods.filter((m) => m === "eth_call").length;
  // The 15 s poll is the second round load (3 eth_calls: currentRoundId, getRound, participantCount).
  await expect.poll(() => chain.methods.filter((m) => m === "eth_call").length, { timeout: 25_000 }).toBeGreaterThanOrEqual(before + 3);
  await page.waitForTimeout(500);
  expect(chain.hits[A], "hanging RPC called again").toBe(aAfterFirst);
  expect(chain.hits[C] ?? 0).toBe(0);
  await expect(page.getByTestId("round-id")).toHaveText("3");
  await done(errors, chain);
});

test("a contract revert is an answer: not retried on another RPC, not sent to the wallet", async ({ page }) => {
  const chain = new MockChain();
  chain.revertCalls = true;
  const errors = await setup(page, chain, { chainId: "0x61" });
  await page.goto("/#join");
  await expect(page.getByTestId("round-state")).toHaveAttribute("data-state", "error", { timeout: 15_000 });
  await page.waitForTimeout(1_000);
  expect(chain.hits[A]).toBeGreaterThan(0);
  expect(chain.hits[B] ?? 0, "second RPC asked after a revert").toBe(0);
  expect(chain.hits[C] ?? 0, "third RPC asked after a revert").toBe(0);
  expect(chain.hits[WALLET_RPC] ?? 0).toBe(0);
  expect(await fw.calls(page)).not.toContain("eth_call");
  await done(errors, chain);
});
