// Wallet-safety regressions: stale-account guard, pending-tx lock, late wallet detection, phone without wallet,
// provider-scoped chainId on reload (both reply orders), sped-up / cancelled / unreadable replaced joins.
// Fully offline and deterministic: the public RPC is answered by MockChain (e2e/mocks.ts), every other external
// request is answered 503 and must not happen, the wallet is a mock EIP-1193 provider and the Zama SDK is replaced
// by the build-time-gated stand-in of lib/e2e.ts (playwright.config.ts builds with NEXT_PUBLIC_EXITFAIR_E2E=1).
import { expect, test, type Page } from "@playwright/test";
import { checkLayout, connect, waitForRound, watchConsole } from "./helpers";
import { ELI, everShown, FAY, fw, handlesOf, installMockWallet, MockChain, storedPending, WALLET_RPC, type WalletOpts } from "./mocks";

test.skip(!!process.env.BASE_URL, "needs the local e2e build (NEXT_PUBLIC_EXITFAIR_E2E=1) - not available on a deployed preview");
test.use({ viewport: { width: 1280, height: 800 } });

async function setup(page: Page, chain: MockChain, wallet?: WalletOpts, opts: { allowHttpErrors?: boolean } = {}) {
  const errors = watchConsole(page, opts);
  await chain.attach(page);
  await installMockWallet(page, wallet);
  return errors;
}

async function done(page: Page, errors: string[], chain: MockChain) {
  expect(chain.external, "requests that left the machine").toEqual([]);
  expect(errors, "console errors").toEqual([]);
}

/** Listed wallet, not joined: choose 15¢, seal (stand-in FHE), tick "this is final". */
async function sealAndConfirm(page: Page) {
  await expect(page.getByRole("heading", { name: /You have a spot in Round 3/ })).toBeVisible();
  await page.getByTestId("choose-button").click();
  await page.getByTestId("bucket-option-3").check();
  await expect(page.getByTestId("sdk-status")).toHaveAttribute("data-status", "ready", { timeout: 60_000 });
  await page.getByTestId("encrypt-button").click();
  await expect(page.getByTestId("capsule")).toHaveAttribute("data-capsule-state", "sealed");
  await page.getByTestId("final-checkbox").check();
  await expect(page.getByTestId("join-button")).toBeEnabled();
}

async function sendJoin(page: Page, chain: MockChain) {
  await page.getByTestId("join-button").click();
  const status = page.getByTestId("join-status");
  await expect(status).toHaveAttribute("data-state", "pending");
  const hash = chain.tx().hash;
  await expect(status).toHaveAttribute("data-hash", hash);
  await expect(page.getByTestId("join-button")).toBeDisabled();
  expect((await storedPending(page, FAY))?.value).toMatchObject({ hash, roundId: "3", wallet: FAY.toLowerCase() });
  return hash;
}

const address = (page: Page) => page.getByTestId("wallet-address");

test("(a) switching wallets during decrypt: wallet A's late decrypt result never appears under wallet B", async ({ page }) => {
  const chain = new MockChain({ joined: [FAY, ELI] });
  const errors = await setup(page, chain, {
    decryptValues: {
      [handlesOf(FAY).minBucket]: "3",
      [handlesOf(FAY).remainingClaim]: "15000000",
      [handlesOf(ELI).minBucket]: "5",
      [handlesOf(ELI).remainingClaim]: "10000000",
    },
  });
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await expect(page.getByTestId("already-joined")).toBeVisible();
  await expect(page.getByTestId("sdk-status")).toHaveAttribute("data-status", "ready", { timeout: 60_000 });

  // Wallet A (fay) starts decrypting; the answer is held back.
  const gate = `decrypt:${FAY.toLowerCase()}`;
  await fw.hold(page, gate);
  await page.getByTestId("decrypt-button").click();
  await expect.poll(() => fw.waiting(page, gate)).toBe(1);
  await expect(page.getByTestId("decrypt-progress")).toContainText("Sign in your wallet");

  // Switch to wallet B (eli), then let A's result arrive.
  await fw.setAccount(page, ELI);
  await expect(address(page)).toHaveAttribute("data-address", ELI);
  const mark = (await everShown(page)).length;
  await expect(page.getByTestId("decrypt-progress")).toHaveText("");
  await fw.open(page, gate);
  await expect.poll(() => fw.waiting(page, gate)).toBe(0);
  await page.waitForTimeout(1500);

  const capsule = page.getByTestId("capsule");
  await expect(page.getByTestId("decrypted-min-bucket")).toHaveCount(0);
  await expect(capsule).toHaveAttribute("data-capsule-state", "joined");
  await expect(page.getByTestId("error-message")).toHaveCount(0);
  await expect(page.getByTestId("decrypt-button")).toBeEnabled();
  await expect(page.getByTestId("decrypt-button")).toHaveText("Open my capsule");
  expect((await everShown(page)).slice(mark)).not.toContain("Only you can see this");

  // B opens its own capsule: B's values, never A's.
  await page.getByTestId("decrypt-button").click();
  await expect(page.getByTestId("decrypted-min-bucket")).toHaveAttribute("data-value", "5");
  await expect(page.getByTestId("decrypted-remaining-claim")).toHaveAttribute("data-value", "10000000");
  await expect(capsule).toHaveAttribute("data-capsule-state", "open");
  await expect(address(page)).toHaveAttribute("data-address", ELI);
  await done(page, errors, chain);
});

test("(b) switching wallets during join: wallet A's late join confirmation never appears under wallet B", async ({ page }) => {
  const chain = new MockChain();
  const errors = await setup(page, chain);
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await sealAndConfirm(page);
  const hash = await sendJoin(page, chain);

  await fw.setAccount(page, ELI);
  await expect(address(page)).toHaveAttribute("data-address", ELI);
  await expect(page.getByRole("heading", { name: /You have a spot in Round 3/ })).toBeVisible();
  const mark = (await everShown(page)).length;

  chain.mine(hash, "success"); // A's receipt lands while B is connected
  await page.waitForTimeout(2500); // ~10 receipt polls

  const capsule = page.getByTestId("capsule");
  await expect(capsule).toHaveAttribute("data-capsule-state", "empty");
  await expect(capsule).toHaveAttribute("data-capsule-pulses", "0");
  await expect(page.getByTestId("join-tx-link")).toHaveCount(0);
  await expect(page.getByTestId("already-joined")).toHaveCount(0);
  await expect(page.getByTestId("choose-button")).toBeEnabled();
  const later = (await everShown(page)).slice(mark);
  expect(later).not.toMatch(/re in Round|Joined in block|already joined/);
  expect(later).not.toContain(hash.slice(0, 8));

  // Back to A: A's own confirmation shows there, and A's lock is released.
  await fw.setAccount(page, FAY);
  await expect(address(page)).toHaveAttribute("data-address", FAY);
  await expect(capsule).toHaveAttribute("data-capsule-state", "joined");
  await expect.poll(() => storedPending(page, FAY)).toBeNull();
  await done(page, errors, chain);
});

test("(b2) wallet A's hash returned after switching to B is kept for A only", async ({ page }) => {
  const chain = new MockChain();
  const errors = await setup(page, chain);
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await sealAndConfirm(page);
  await fw.hold(page, "send"); // wallet popup stays open
  await page.getByTestId("join-button").click();
  await expect.poll(() => fw.waiting(page, "send")).toBe(1);
  await expect(page.getByTestId("join-status")).toHaveAttribute("data-state", "wallet");

  await fw.setAccount(page, ELI);
  await expect(address(page)).toHaveAttribute("data-address", ELI);
  await fw.open(page, "send"); // A's hash arrives late
  await expect.poll(() => chain.txs.length).toBe(1);
  const hash = chain.tx().hash;
  await expect.poll(async () => (await storedPending(page, FAY))?.value.hash).toBe(hash);
  await page.waitForTimeout(1000);
  await expect(page.getByTestId("join-status")).toHaveCount(0);
  await expect(page.getByTestId("join-tx-link")).toHaveCount(0);
  expect(await storedPending(page, ELI)).toBeNull();

  await fw.setAccount(page, FAY);
  await expect(page.getByTestId("join-status")).toHaveAttribute("data-hash", hash);
  await expect(page.getByTestId("join-button")).toBeDisabled();
  await done(page, errors, chain);
});

test("(c) receipt timeout after sending: 'not confirmed yet' + BscScan link, Join stays disabled", async ({ page }) => {
  const chain = new MockChain();
  const errors = await setup(page, chain, { receiptTimeoutMs: 1500 });
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await sealAndConfirm(page);
  const hash = await sendJoin(page, chain);

  const err = page.getByTestId("error-message");
  await expect(err).toHaveAttribute("data-kind", "tx-unconfirmed", { timeout: 10_000 });
  await expect(err).toContainText("Transaction sent, not confirmed yet");
  await expect(page.getByTestId("error-tx-link")).toHaveAttribute("href", `https://testnet.bscscan.com/tx/${hash}`);
  await expect(page.getByTestId("join-button")).toBeDisabled();
  await checkLayout(page);

  // "Check again" polls again but never unlocks Join while the hash is pending.
  await page.getByTestId("error-action").click();
  await page.waitForTimeout(1000);
  await expect(page.getByTestId("join-button")).toBeDisabled();
  await expect(err).toHaveAttribute("data-kind", "tx-unconfirmed");
  expect(await storedPending(page, FAY)).not.toBeNull();

  // Polling never stopped: a late receipt still completes the join.
  chain.mine(hash, "success");
  await expect(page.getByTestId("join-status")).toHaveAttribute("data-state", "success");
  await expect(page.getByTestId("capsule")).toHaveAttribute("data-capsule-pulses", "1");
  expect(await storedPending(page, FAY)).toBeNull();
  await done(page, errors, chain);
});

test("(d) RPC failure after sending: 'not confirmed yet' + BscScan link, Join disabled, never 'Nothing was changed'", async ({ page }) => {
  const chain = new MockChain();
  chain.failAfterSend = true;
  const errors = await setup(page, chain);
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await sealAndConfirm(page);
  const hash = await sendJoin(page, chain);

  const err = page.getByTestId("error-message");
  await expect(err).toHaveAttribute("data-kind", "tx-unconfirmed", { timeout: 15_000 });
  await expect(err).toContainText("Transaction sent, not confirmed yet");
  await expect(page.getByTestId("error-tx-link")).toHaveAttribute("href", `https://testnet.bscscan.com/tx/${hash}`);
  await expect(page.getByTestId("join-button")).toBeDisabled();
  await page.getByTestId("error-action").click(); // Check again
  await page.waitForTimeout(3000);
  await expect(page.getByTestId("join-button")).toBeDisabled();
  await expect(err).toHaveAttribute("data-kind", "tx-unconfirmed");
  expect(await everShown(page)).not.toMatch(/nothing was changed/i);
  expect(await everShown(page)).not.toMatch(/nothing was sent/i);

  // RPC back + receipt: joined.
  chain.failing = false;
  chain.mine(hash, "success");
  await expect(page.getByTestId("join-status")).toHaveAttribute("data-state", "success", { timeout: 15_000 });
  expect(await everShown(page)).not.toMatch(/nothing was changed/i);
  await done(page, errors, chain);
});

test("(e) page reload while tx pending: hash restored from localStorage, Join stays locked", async ({ page }) => {
  const chain = new MockChain();
  const errors = await setup(page, chain);
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await sealAndConfirm(page);
  const hash = await sendJoin(page, chain);

  await page.reload();
  await waitForRound(page);
  await expect(address(page)).toHaveAttribute("data-address", FAY); // wallet reconnects silently
  const status = page.getByTestId("join-status");
  await expect(status).toHaveAttribute("data-state", "pending");
  await expect(status).toHaveAttribute("data-hash", hash);
  await expect(page.getByTestId("join-tx-link")).toHaveAttribute("href", `https://testnet.bscscan.com/tx/${hash}`);
  await expect(page.getByTestId("join-button")).toBeDisabled();
  await expect(page.getByTestId("choose-button")).toHaveCount(0);
  expect((await storedPending(page, FAY))?.value.hash).toBe(hash);
  await page.waitForTimeout(1500);
  await expect(page.getByTestId("join-button")).toBeDisabled();
  await checkLayout(page);

  chain.mine(hash, "success"); // polling resumed after the reload
  await expect(status).toHaveAttribute("data-state", "success");
  expect(await storedPending(page, FAY)).toBeNull();
  await done(page, errors, chain);
});

test("(f) late-loading wallet: provider + 'ethereum#initialized' after load is detected and its listeners work", async ({ page }) => {
  const chain = new MockChain();
  const errors = await setup(page, chain, { late: true });
  await page.goto("/#join");
  await waitForRound(page);
  await expect(page.getByTestId("error-message")).toHaveAttribute("data-kind", "no-wallet"); // > 1 s, nothing yet

  await fw.inject(page); // window.ethereum appears, then 'ethereum#initialized'
  await expect(page.getByTestId("error-message")).toHaveCount(0);
  await expect(page.getByTestId("connect-button")).toBeVisible();
  await expect.poll(() => fw.listenerCount(page, "accountsChanged")).toBe(1);
  expect(await fw.listenerCount(page, "chainChanged")).toBe(1);

  // accountsChanged reaches the page through the listener attached late.
  await fw.setAccount(page, FAY);
  await expect(address(page)).toHaveAttribute("data-address", FAY);
  await fw.setAccount(page, ELI);
  await expect(address(page)).toHaveAttribute("data-address", ELI);
  await fw.emit(page, "chainChanged", "0x38");
  await expect(page.getByTestId("chain-status")).toHaveText("Wrong network (chain 56)");
  expect(await fw.listenerCount(page, "accountsChanged")).toBe(1);
  await done(page, errors, chain);
});

test("(f2) EIP-6963 only wallet (no window.ethereum) is detected and connects", async ({ page }) => {
  const chain = new MockChain();
  const errors = await setup(page, chain, { late: true, eip6963Only: true });
  await page.goto("/#join");
  await waitForRound(page);
  await fw.inject(page);
  await expect(page.getByTestId("connect-button")).toBeVisible();
  await expect(page.getByTestId("error-message")).toHaveCount(0);
  await connect(page);
  await expect(address(page)).toHaveAttribute("data-address", FAY);
  expect(await fw.listenerCount(page, "accountsChanged")).toBe(1);
  await done(page, errors, chain);
});

test.describe("phone", () => {
  test.use({
    viewport: { width: 360, height: 800 },
    isMobile: true,
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  });

  test("(g) phone with no wallet at 360px: 'Open in MetaMask' + 'Copy link', no horizontal scroll", async ({ page }) => {
    const chain = new MockChain();
    const errors = watchConsole(page);
    await chain.attach(page); // no wallet installed
    await page.goto("/#join");
    await waitForRound(page);
    const err = page.getByTestId("error-message");
    await expect(err).toHaveAttribute("data-kind", "no-wallet");
    await expect(err).toContainText("Open this page in your wallet app");
    const host = new URL(page.url()).host;
    await expect(page.getByTestId("open-in-metamask")).toHaveAttribute("href", `https://metamask.app.link/dapp/${host}/`);
    await expect(page.getByTestId("open-in-metamask")).toHaveText("Open in MetaMask");
    await expect(page.getByTestId("error-action")).toHaveText("Copy link");
    await checkLayout(page);
    const box = await page.getByTestId("open-in-metamask").boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await done(page, errors, chain);
  });
});

test("(h) reverted join (receipt status 0x0): lock cleared, reverted error box, capsule back to its last true state", async ({ page }) => {
  const chain = new MockChain();
  const errors = await setup(page, chain);
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await sealAndConfirm(page);
  const capsule = page.getByTestId("capsule");
  await expect(capsule).toHaveAttribute("data-capsule-state", "sealed");
  const hash = await sendJoin(page, chain);

  chain.mine(hash, "reverted");
  const err = page.getByTestId("error-message");
  await expect(err).toHaveAttribute("data-kind", "tx-failed");
  await expect(err).toContainText("The join transaction failed");
  await expect(err).toContainText("reverted");
  await expect(page.getByTestId("error-tx-link")).toHaveAttribute("href", `https://testnet.bscscan.com/tx/${hash}`);
  await expect(page.getByTestId("join-status")).toHaveAttribute("data-state", "reverted");
  expect(await storedPending(page, FAY)).toBeNull();
  await expect(capsule).toHaveAttribute("data-capsule-state", "sealed");
  await expect(capsule).toHaveAttribute("data-capsule-pulses", "0");
  await expect(page.getByTestId("join-button")).toBeEnabled(); // lock released
  await checkLayout(page);
  await done(page, errors, chain);
});

// ------------------------------------------------------------------ chainId belongs to the provider (BUG 1)
// On load the wallet answers eth_accounts (which starts a new account session) and eth_chainId. The chainId must
// be kept whatever order the two replies arrive in.
const REPLY_ORDERS = [
  { name: "eth_accounts first", delays: { accounts: 0, chainId: 700 } },
  { name: "eth_chainId first", delays: { accounts: 700, chainId: 0 } },
] as const;

for (const order of REPLY_ORDERS) {
  test(`(i) reload, already connected + already joined, ${order.name}: 'BSC testnet' and 'Open my capsule' enabled`, async ({ page }) => {
    const chain = new MockChain({ joined: [FAY] });
    const errors = await setup(page, chain, { delays: order.delays });
    await page.goto("/#join");
    await waitForRound(page);
    await connect(page);
    await page.reload(); // returning user: the wallet remembers the site, eth_accounts answers silently
    await waitForRound(page);
    await expect(address(page)).toHaveAttribute("data-address", FAY);
    const status = page.getByTestId("chain-status");
    await expect(status).toHaveText("BSC testnet");
    await expect(status).toHaveAttribute("data-ok", "true");
    await expect(page.getByTestId("already-joined")).toBeVisible();
    await expect(page.getByTestId("sdk-status")).toHaveAttribute("data-status", "ready", { timeout: 60_000 });
    const btn = page.getByTestId("decrypt-button");
    await expect(btn).toHaveText("Open my capsule");
    await expect(btn).toBeEnabled();
    await expect(page.getByTestId("error-message")).toHaveCount(0);
    await page.waitForTimeout(1000); // later replies (the delayed one included) must not knock the chain back to unknown
    await expect(status).toHaveText("BSC testnet");
    await expect(btn).toBeEnabled();
    await done(page, errors, chain);
  });

  test(`(j) reload on the wrong network (chain 56), ${order.name}: wrong-network warning, capsule stays closed`, async ({ page }) => {
    const chain = new MockChain({ joined: [FAY] });
    const errors = await setup(page, chain, { chainId: "0x38", delays: order.delays });
    await page.goto("/#join");
    await waitForRound(page);
    await connect(page);
    await page.reload();
    await waitForRound(page);
    await expect(address(page)).toHaveAttribute("data-address", FAY);
    const status = page.getByTestId("chain-status");
    await expect(status).toHaveText("Wrong network (chain 56)");
    await expect(status).toHaveAttribute("data-ok", "false");
    const err = page.getByTestId("error-message");
    await expect(err).toHaveAttribute("data-kind", "wrong-network");
    await expect(err).toContainText("Your wallet is on another network");
    await expect(page.getByTestId("error-action")).toHaveText("Switch network");
    await expect(page.getByTestId("decrypt-button")).toBeDisabled();
    await done(page, errors, chain);
  });
}

test("(i2) accountsChanged never clears the chain; chainChanged updates it", async ({ page }) => {
  const chain = new MockChain({ joined: [FAY, ELI] });
  const errors = await setup(page, chain, { delays: { accounts: 0, chainId: 500 } });
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  const status = page.getByTestId("chain-status");
  await expect(status).toHaveText("BSC testnet");
  const mark = (await everShown(page)).length;
  await fw.setAccount(page, ELI);
  await expect(address(page)).toHaveAttribute("data-address", ELI);
  await expect(status).toHaveText("BSC testnet");
  await fw.setAccount(page, FAY);
  await expect(address(page)).toHaveAttribute("data-address", FAY);
  await expect(status).toHaveText("BSC testnet");
  expect((await everShown(page)).slice(mark)).not.toContain("Network unknown");
  await fw.emit(page, "chainChanged", "0x38");
  await expect(status).toHaveText("Wrong network (chain 56)");
  await fw.emit(page, "chainChanged", "0x61");
  await expect(status).toHaveText("BSC testnet");
  await done(page, errors, chain);
});

// ------------------------------------------------------------------ replaced join tx: ask the contract (BUG 2)
/** Send a join and wait until the watcher has learned (and stored) its nonce. */
async function sendJoinAndLearnNonce(page: Page, chain: MockChain) {
  const hash = await sendJoin(page, chain);
  await expect.poll(async () => (await storedPending(page, FAY))?.value.nonce).toBe(chain.tx(hash).nonce);
  return hash;
}

test("(k) sped-up join: nonce moved past, no receipt, hasEverJoined true -> lock cleared, joined, 'Open my capsule'", async ({ page }) => {
  const chain = new MockChain();
  const errors = await setup(page, chain, {
    decryptValues: { [handlesOf(FAY).minBucket]: "3", [handlesOf(FAY).remainingClaim]: "15000000" },
  });
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await sealAndConfirm(page);
  const hash = await sendJoinAndLearnNonce(page, chain);

  chain.replace(hash, { joined: true }); // the wallet's "Speed up" tx joined; ours never gets a receipt
  const status = page.getByTestId("join-status");
  await expect(status).toHaveAttribute("data-state", "replaced");
  await expect(status).toContainText("Joined (your wallet replaced the original transaction)");
  await expect.poll(() => storedPending(page, FAY)).toBeNull();
  await expect(page.getByRole("heading", { name: "You're in Round 3" })).toBeVisible();
  await expect(page.getByTestId("eligibility")).toHaveText("Joined");
  await expect(page.getByTestId("capsule")).toHaveAttribute("data-capsule-state", "joined");
  await expect(page.getByTestId("error-message")).toHaveCount(0);
  const shown = await everShown(page);
  expect(shown).not.toMatch(/never reached the chain/i);
  expect(shown).not.toMatch(/have not joined/i);

  const btn = page.getByTestId("decrypt-button");
  await expect(btn).toHaveText("Open my capsule");
  await expect(btn).toBeEnabled();
  await btn.click();
  await expect(page.getByTestId("decrypted-min-bucket")).toHaveAttribute("data-value", "3");
  await expect(page.getByTestId("capsule")).toHaveAttribute("data-capsule-state", "open");
  await checkLayout(page);
  await done(page, errors, chain);
});

test("(l) cancelled / dropped join: nonce moved past, no receipt, hasEverJoined false -> lock cleared, 'replaced or dropped', Join enabled", async ({ page }) => {
  const chain = new MockChain();
  const errors = await setup(page, chain);
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await sealAndConfirm(page);
  const hash = await sendJoinAndLearnNonce(page, chain);

  chain.replace(hash, { joined: false }); // cancelled: another tx with our nonce, no join
  const err = page.getByTestId("error-message");
  await expect(err).toHaveAttribute("data-kind", "tx-dropped");
  await expect(err).toContainText("Your join transaction was replaced or dropped");
  await expect(err).toContainText("has not joined");
  await expect(page.getByTestId("error-action")).toHaveText("Join again");
  await expect.poll(() => storedPending(page, FAY)).toBeNull();
  await expect(page.getByTestId("capsule")).toHaveAttribute("data-capsule-state", "sealed");
  await expect(page.getByTestId("join-button")).toBeEnabled(); // they can try again
  await checkLayout(page);
  await done(page, errors, chain);
});

test("(m) hasEverJoined read fails after the nonce moved: stays locked and keeps checking, then resolves when it works", async ({ page }) => {
  const chain = new MockChain();
  const errors = await setup(page, chain);
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await sealAndConfirm(page);
  const hash = await sendJoinAndLearnNonce(page, chain);

  chain.failJoinedRead = true;
  chain.replace(hash, { joined: true });
  const reads0 = chain.joinedReads;
  await expect.poll(() => chain.joinedReads, { timeout: 15_000 }).toBeGreaterThanOrEqual(reads0 + 3); // keeps checking
  const err = page.getByTestId("error-message");
  await expect(err).toHaveAttribute("data-kind", "tx-unconfirmed");
  await expect(err).toContainText("Transaction sent, not confirmed yet");
  await expect(page.getByTestId("join-status")).toHaveAttribute("data-state", "pending");
  await expect(page.getByTestId("join-status")).toHaveAttribute("data-hash", hash);
  await expect(page.getByTestId("join-button")).toBeDisabled();
  expect((await storedPending(page, FAY))?.value.hash).toBe(hash); // record NOT cleared
  const shown = await everShown(page);
  expect(shown).not.toMatch(/replaced or dropped/i);
  expect(shown).not.toMatch(/nothing was (changed|sent)/i);

  chain.failJoinedRead = false; // the read works again: the sped-up join is recognised
  await expect(page.getByTestId("join-status")).toHaveAttribute("data-state", "replaced", { timeout: 15_000 });
  await expect.poll(() => storedPending(page, FAY)).toBeNull();
  await expect(page.getByTestId("decrypt-button")).toHaveText("Open my capsule");
  await done(page, errors, chain);
});

test("(n) hasEverJoined read fails at the HTTP level on every public RPC AND through the wallet: Join stays locked", async ({ page }) => {
  const chain = new MockChain();
  // The wallet (chain 97) reads through its own RPC, so the wallet fallback of lib/rpc.ts is really exercised.
  const errors = await setup(page, chain, { rpc: WALLET_RPC }, { allowHttpErrors: true });
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await sealAndConfirm(page);
  const hash = await sendJoinAndLearnNonce(page, chain);

  chain.failJoinedHttp = true; // HTTP 500 for hasEverJoined on publicnode, bnbchain, drpc and the wallet's RPC
  chain.replace(hash, { joined: true });
  const hits0 = { ...chain.hits };
  const reads0 = chain.joinedReads;
  await expect.poll(() => chain.joinedReads, { timeout: 30_000 }).toBeGreaterThanOrEqual(reads0 + 8); // 2+ full rounds of 4 hosts
  for (const h of ["https://bsc-testnet-rpc.publicnode.com", "https://bsc-testnet-dataseed.bnbchain.org", "https://bsc-testnet.drpc.org", WALLET_RPC])
    expect(chain.hits[h] ?? 0, h).toBeGreaterThan(hits0[h] ?? 0);
  await expect(page.getByTestId("error-message")).toHaveAttribute("data-kind", "tx-unconfirmed");
  await expect(page.getByTestId("join-status")).toHaveAttribute("data-state", "pending");
  await expect(page.getByTestId("join-button")).toBeDisabled();
  expect((await storedPending(page, FAY))?.value.hash).toBe(hash);
  const shown = await everShown(page);
  expect(shown).not.toMatch(/replaced or dropped/i);
  expect(shown).not.toMatch(/nothing was (changed|sent)/i);

  chain.failJoinedHttp = false;
  await expect(page.getByTestId("join-status")).toHaveAttribute("data-state", "replaced", { timeout: 20_000 });
  await expect.poll(() => storedPending(page, FAY)).toBeNull();
  await done(page, errors, chain);
});
