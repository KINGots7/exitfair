// Step 3 Part 2: Replay (home) and Live round. Offline and deterministic: MockChain answers the public RPCs
// (e2e/mocks.ts), every other external request is recorded and fails. Replay numbers are checked against
// reports/bsc-testnet-step2.json loaded here, independently of the app's own copy.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { checkLayout, connect, randomAddress, waitForRound, watchConsole } from "./helpers";
import { fw, installMockWallet, MockChain, storedRootOf } from "./mocks";

test.skip(!!process.env.BASE_URL, "needs the local e2e build (NEXT_PUBLIC_EXITFAIR_E2E=1) - not available on a deployed preview");

const REPORT = JSON.parse(readFileSync(join(__dirname, "../../reports/bsc-testnet-step2.json"), "utf8"));
const NAMES = Object.keys(REPORT.merkle.leaves) as string[];
// Display names shown in the Replay (written out here, not imported, so the test checks lib/replay.ts DISPLAY_NAMES).
const SHOWN: Record<string, string> = { victim_ada: "Ava", victim_ben: "Ben", victim_chi: "Cole", victim_dee: "Drew", victim_eli: "Emma" };
const usd = (base: bigint) => {
  const w = base / 1_000_000n,
    f = (base % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `$${w.toLocaleString("en-US")}${f ? "." + f : ""}`;
};
const claimUsd = (units: bigint) => usd(units * 100n);
const EXPLORER_TX = "https://testnet.bscscan.com/tx/";
/** Getters that return encrypted values (never called by Replay or Live round). */
const PRIVATE_GETTERS = ["minBucketOf", "remainingClaimOf", "lastPayoutOf", "budgetHandle", "bucketTotal"];
/** Wallet methods that would open a wallet popup. */
const POPUP_METHODS = ["eth_requestAccounts", "wallet_requestPermissions", "eth_sendTransaction", "eth_signTypedData_v4", "personal_sign", "wallet_switchEthereumChain", "wallet_addEthereumChain"];

async function start(page: Page, chain: MockChain, opts: { allowHttpErrors?: boolean; refreshMs?: number } = {}) {
  const errors = watchConsole(page, { allowHttpErrors: opts.allowHttpErrors });
  await chain.attach(page);
  if (opts.refreshMs) await page.addInitScript((ms) => ((window as unknown as { __EXITFAIR_E2E__: unknown }).__EXITFAIR_E2E__ = { liveRefreshMs: ms }), opts.refreshMs);
  return errors;
}

async function finish(errors: string[], chain: MockChain) {
  expect(chain.external, "requests that left the machine").toEqual([]);
  expect(chain.calls.filter((c) => PRIVATE_GETTERS.includes(c)), "private getters called").toEqual([]);
  expect(errors, "console errors").toEqual([]);
}

/** Text elements whose content is wider than their box (cut-off text). */
const cutOff = (page: Page, root: string) =>
  page.evaluate((sel) => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(`${sel} h1, ${sel} h2, ${sel} h3, ${sel} p, ${sel} dt, ${sel} dd, ${sel} button, ${sel} a, ${sel} code, ${sel} span, ${sel} li`)) {
      const s = getComputedStyle(el);
      if (s.display === "none" || el.offsetParent === null) continue;
      if (el.scrollWidth > el.clientWidth + 1 && s.overflow !== "visible") out.push(el.textContent!.slice(0, 40));
      const b = el.getBoundingClientRect();
      if (b.right > document.documentElement.clientWidth + 1 || b.left < -1) out.push(`outside: ${el.textContent!.slice(0, 40)}`);
    }
    return out;
  }, root);

// ------------------------------------------------------------------------------------------------------- Replay

test.describe("Replay", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("home page, no wallet, all RPCs blocked: saved data labelled, all 5 steps play", async ({ page }) => {
    const chain = new MockChain();
    chain.allPublic(500);
    const errors = await start(page, chain, { allowHttpErrors: true });
    const relayer: string[] = [];
    page.on("request", (r) => r.url().includes("zama") && relayer.push(r.url()));
    await page.goto("/");
    await expect(page.getByTestId("nav-replay")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("replay-view")).toBeVisible();
    expect(await page.evaluate(() => "ethereum" in window)).toBe(false);
    await expect(page.getByTestId("replay-recorded")).toHaveText("Recorded on BSC testnet on 25 December 2026.");
    await expect(page.getByTestId("replay-test-wallets")).toContainText("These are test wallets, so their private values can be shown");
    const src = page.getByTestId("replay-source");
    await expect(src).toHaveAttribute("data-status", "saved", { timeout: 30_000 });
    await expect(src).toContainText("Saved from chain");
    await expect(src).toContainText(REPORT.round1.open.block.toLocaleString("en-US"));
    await expect(page.getByTestId("replay-list")).toHaveAttribute("data-verified", "saved"); // not claimed as verified on chain
    await expect(page.getByTestId("replay-txs").locator("a").first()).toHaveAttribute("href", EXPLORER_TX + REPORT.round1.open.tx);

    // Play all walks through every step on its own.
    await page.getByTestId("replay-play").click();
    await expect(page.getByTestId("replay-play")).toHaveText("Pause");
    const titles = ["Five people seal their lowest price", "One price for everyone: 20¢", "Everyone gets a transfer", "Round 2 finds a new price: 35¢", "Everyone gets a transfer again"];
    for (let i = 0; i < 5; i++) {
      await expect(page.getByTestId("replay-title")).toHaveText(titles[i], { timeout: 10_000 });
      await expect(page.getByTestId("replay-stepn")).toHaveText(`Step ${i + 1} of 5`);
    }
    await expect(page.getByTestId("replay-play")).toHaveText("Play all", { timeout: 10_000 });
    // Back and Next by keyboard.
    await page.getByTestId("replay-back").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("replay-stepn")).toHaveText("Step 4 of 5");
    await page.getByTestId("replay-next").focus();
    await page.keyboard.press(" ");
    await expect(page.getByTestId("replay-stepn")).toHaveText("Step 5 of 5");
    await expect(page.getByTestId("replay-next")).toBeDisabled();
    expect(relayer, "Zama relayer requests").toEqual([]);
    await finish(errors, chain);
  });

  test("never asks the wallet to connect or sign (wallet installed)", async ({ page }) => {
    const chain = new MockChain();
    chain.history = true;
    const errors = await start(page, chain);
    await installMockWallet(page);
    await page.goto("/");
    await expect(page.getByTestId("replay-source")).toHaveAttribute("data-status", /live|differs|saved/, { timeout: 30_000 });
    await page.getByTestId("replay-person-ava").click();
    for (let i = 0; i < 4; i++) await page.getByTestId("replay-next").click();
    await page.waitForTimeout(500);
    const calls = await fw.calls(page);
    expect(calls.filter((c) => POPUP_METHODS.includes(c)), "wallet popup methods").toEqual([]);
    await finish(errors, chain);
  });

  test("display names only: Ava, Ben, Cole, Drew, Emma; no old name in text, aria-labels or test ids on any step", async ({ page }) => {
    const chain = new MockChain();
    chain.history = true;
    const errors = await start(page, chain);
    await page.goto("/#replay");
    await expect(page.getByTestId("replay-source")).toHaveAttribute("data-status", /live|differs|saved/, { timeout: 30_000 });
    await expect(page.getByTestId("replay-test-wallets")).toContainText("The names are made up.");
    const OLD = /\b(Ada|Chi|Dee|Eli)\b/i;
    const scan = () =>
      page.getByTestId("replay-view").evaluate((root) => ({
        text: (root as HTMLElement).innerText,
        aria: [root, ...root.querySelectorAll("*")].flatMap((e) => [e.getAttribute("aria-label") ?? "", e.getAttribute("data-testid") ?? "", e.getAttribute("title") ?? "", e.getAttribute("alt") ?? ""]).filter(Boolean),
      }));
    const pickers = ["outsider", ...Object.values(SHOWN).map((n) => n.toLowerCase())];
    for (let s = 0; s < 5; s++) {
      if (s) await page.getByTestId("replay-next").click();
      await expect(page.getByTestId("replay-stepn")).toHaveText(`Step ${s + 1} of 5`);
      for (const who of pickers) {
        await page.getByTestId(`replay-pick-${who}`).click();
        const { text, aria } = await scan();
        expect(text.match(OLD), `step ${s + 1}, ${who}: visible text`).toBeNull();
        expect(aria.filter((a) => OLD.test(a)), `step ${s + 1}, ${who}: aria-label / test id`).toEqual([]);
        for (const n of Object.values(SHOWN)) {
          await expect(page.getByTestId(`replay-person-${n.toLowerCase()}`)).toHaveAttribute("aria-label", new RegExp(`^${n}, claim \\$`));
          await expect(page.getByTestId(`replay-pick-${n.toLowerCase()}`)).toHaveText(n);
        }
        if (who !== "outsider") await expect(page.getByTestId("replay-private-title")).toHaveText(`What only ${who[0].toUpperCase()}${who.slice(1)} sees`);
      }
    }
    await finish(errors, chain);
  });

  test("numbers, people and tx links match reports/bsc-testnet-step2.json; person selection by keyboard", async ({ page }) => {
    const chain = new MockChain();
    chain.history = true;
    chain.participants = [...NAMES.map((n) => REPORT.merkle.leaves[n].address), randomAddress()];
    const errors = await start(page, chain);
    await page.goto("/#replay");
    await expect(page.getByTestId("replay-source")).toHaveAttribute("data-status", "live", { timeout: 30_000 });
    await expect(page.getByTestId("replay-list")).toHaveAttribute("data-verified", "chain");

    const rows = async (id: string) =>
      Object.fromEntries(
        await page
          .getByTestId(id)
          .locator("div")
          .evaluateAll((els) => els.map((e) => [e.getAttribute("data-row"), e.querySelector("dd")!.textContent!.trim() || (e.querySelector("[aria-label=encrypted]") ? "encrypted" : "")])),
      );
    const w1 = Number(REPORT.round1.finalize.winner),
      w2 = Number(REPORT.round2.finalize.winner);
    const add1 = usd(BigInt(REPORT.round1.open.addedBudget)),
      add2 = usd(BigInt(REPORT.round2.open.addedBudget));
    const total = claimUsd(NAMES.reduce((a, n) => a + BigInt(REPORT.merkle.leaves[n].claimSize), 0n));
    const stepTxs = [
      [REPORT.round1.open.tx, ...NAMES.map((n) => REPORT.joins[n].tx)],
      [REPORT.round1.close.tx, REPORT.round1.finalize.tx],
      REPORT.round1.settle.map((s: { tx: string }) => s.tx),
      [REPORT.round2.open.tx, REPORT.round2.close.tx, REPORT.round2.finalize.tx],
      REPORT.round2.settle.map((s: { tx: string }) => s.tx),
    ];

    // People: names and claims from the report.
    for (const n of NAMES) {
      const name = SHOWN[n];
      await expect(page.getByTestId(`replay-person-${name.toLowerCase()}`)).toContainText(name + claimUsd(BigInt(REPORT.merkle.leaves[n].claimSize)));
    }

    for (let s = 0; s < 5; s++) {
      if (s) await page.getByTestId("replay-next").click();
      await expect(page.getByTestId("replay-stepn")).toHaveText(`Step ${s + 1} of 5`);
      const pub = await rows("replay-public");
      expect(pub["People joined"]).toBe(String(NAMES.length));
      expect(pub["Total claims"]).toBe(total);
      expect(pub["Added by the fund"]).toBe(s >= 3 ? `${add1}, then ${add2}` : add1);
      expect(pub["Round price"]).toBe(s === 0 ? "Not set yet" : `${(s <= 2 ? w1 : w2) * 5}¢`);
      expect(pub["Transfers this round"]).toBe(s === 2 || s === 4 ? `${NAMES.length} sent` : "None yet");
      expect(pub["Amounts and who exited"]).toBe("encrypted");
      const hrefs = await page.getByTestId("replay-txs").locator("a").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
      expect(hrefs).toEqual(stepTxs[s].map((t: string) => EXPLORER_TX + t));
      if (s === 0) {
        const labels = await page.getByTestId("replay-txs").locator("a").allTextContents();
        expect(labels.slice(1).map((l) => l.replace(/ · block .*/, ""))).toEqual(NAMES.map((n) => `${SHOWN[n]} joins`));
      }

      for (const [i, n] of NAMES.entries()) {
        const name = SHOWN[n];
        const pod = page.getByTestId(`replay-person-${name.toLowerCase()}`);
        await pod.focus();
        await page.keyboard.press(i % 2 ? " " : "Enter"); // Enter and Space both select
        await expect(pod).toHaveAttribute("aria-pressed", "true");
        await expect(page.getByTestId("replay-private-title")).toHaveText(`What only ${name} sees`);
        const prv = await rows("replay-private");
        const b = Number(REPORT.joins[n].bucket);
        const p1 = BigInt(REPORT.round1.lastPayout[n]),
          p2 = BigInt(REPORT.round2.lastPayout[n]);
        const claim = BigInt(REPORT.merkle.leaves[n].claimSize);
        expect(prv["Lowest price"]).toBe(b >= 1 && b <= 8 ? `${b * 5}¢` : "Never exit");
        expect(prv["Received this round"]).toBe(s === 2 ? usd(p1) : s === 4 ? usd(p2) : "Nothing yet");
        expect(prv["Received in total"]).toBe(usd((s >= 2 ? p1 : 0n) + (s >= 4 ? p2 : 0n)));
        expect(prv["Claim left"]).toBe(claimUsd(s === 4 ? BigInt(REPORT.round2.remainingClaim[n]) : s >= 2 && p1 > 0n ? 0n : claim));
      }
      // Outsider: everything private stays hidden.
      await page.getByTestId("replay-pick-outsider").click();
      await expect(page.getByTestId("replay-private-title")).toHaveText("What stays hidden");
      expect(Object.values(await rows("replay-private"))).toEqual(["encrypted", "encrypted", "encrypted", "encrypted"]);
    }
    await finish(errors, chain);
  });
});

// --------------------------------------------------------------------------------------------------- Live round

const text0 = (t: string) => t.replace(/\s+/g, " ");

const STATES: { name: string; live: MockChain["live"]; offset?: number; key: string; label: string; price?: string; progress?: string }[] = [
  { name: "Open", live: { id: 7n, state: 1 }, key: "open", label: "Open" },
  { name: "Joining closed", live: { id: 7n, state: 1 }, offset: -120, key: "joining-closed", label: "Joining closed" },
  { name: "Finding the price", live: { id: 7n, state: 2 }, offset: -120, key: "finding-price", label: "Finding the price" },
  { name: "Paying out", live: { id: 7n, state: 3, winningBucket: 4, settleCursor: 3n }, offset: -120, key: "paying-out", label: "Paying out", price: "Round price: 20¢. Sales volume is private.", progress: "3 of 6 people processed" },
  { name: "Finished", live: { id: 7n, state: 4, winningBucket: 2, settleCursor: 6n }, offset: -120, key: "finished", label: "Finished", price: "Round price: 10¢. Sales volume is private." },
  { name: "No price this round", live: { id: 7n, state: 4, winningBucket: 0 }, offset: -120, key: "no-price", label: "No price this round", price: "No round price this round. Sales volume is private." },
  { name: "Cancelled", live: { id: 7n, state: 5 }, offset: -120, key: "cancelled", label: "Cancelled" },
];

test.describe("Live round", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  for (const s of STATES)
    test(`state: ${s.name}`, async ({ page }) => {
      const chain = new MockChain();
      chain.live = s.live;
      if (s.offset !== undefined) chain.deadlineOffsetSec = s.offset;
      const errors = await start(page, chain);
      await page.goto("/#round");
      const st = page.getByTestId("live-state");
      await expect(st).toHaveAttribute("data-state", s.key, { timeout: 30_000 });
      await expect(st).toHaveText(`State: ${s.label}`);
      await expect(page.getByTestId("live-round-id")).toHaveText("7");
      await expect(page.getByTestId("live-facts")).toContainText("40¢ per $1");
      await expect(page.getByTestId("live-count")).toHaveText("6");
      await expect(page.getByTestId("live-countdown")).toHaveCount(s.key === "open" ? 1 : 0);
      if (s.key === "open") await expect(page.getByTestId("live-countdown")).toHaveText(/^\d{2}:\d{2}:\d{2}$|^\d+d \d{2}:\d{2}:\d{2}$/);
      // The fund's limit: "will pay up to" only while no price can have been set; "was" once the round is decided.
      const decided = ["paying-out", "finished", "no-price", "cancelled"].includes(s.key);
      await expect(page.getByTestId("live-limit")).toHaveText(decided ? "The fund's limit was 40¢ per $1." : "The fund will pay up to 40¢ per $1.");
      if (decided) expect(text0(await page.getByTestId("live-view").innerText())).not.toContain("will pay up to");
      if (s.key === "finished") await expect(page.getByTestId("live-view")).toContainText("Payouts are finished.");
      if (s.price) await expect(page.getByTestId("live-price")).toHaveText(s.price);
      else await expect(page.getByTestId("live-price")).toHaveCount(0);
      if (s.progress) {
        await expect(page.getByTestId("live-progress")).toContainText(s.progress);
        await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "3");
      } else await expect(page.getByTestId("live-progress")).toHaveCount(0);
      const text = await page.getByTestId("live-view").innerText();
      expect(text).not.toMatch(/\bsold\b|\bcleared\b/i);
      expect(text).not.toMatch(/Everyone gets a transfer|Every participant got a transfer|transfers sent/);
      await finish(errors, chain);
    });

  for (const n of [0, 1, 7, 30])
    for (const phone of [true, false])
      test(`${n} participants @ ${phone ? "phone 360" : "1280"}px`, async ({ page }) => {
        await page.setViewportSize(phone ? { width: 360, height: 800 } : { width: 1280, height: 900 });
        const chain = new MockChain();
        chain.live = { id: 9n, state: 1 };
        chain.participants = Array.from({ length: n }, () => randomAddress());
        const errors = await start(page, chain);
        await page.goto("/#round");
        await expect(page.getByTestId("live-count")).toHaveText(String(n), { timeout: 30_000 });
        const max = phone ? 12 : 16;
        await expect(page.getByTestId("live-scene")).toHaveAttribute("data-drawn", String(Math.min(n, max)));
        await expect(page.getByTestId("live-more")).toHaveText(n > max ? `+${n - max} more` : "");
        await expect(page.getByTestId("live-participants")).toHaveAttribute("data-count", String(n));
        if (n) {
          await expect(page.getByTestId("live-participants").locator("li")).toHaveCount(n); // full list as text
          await expect(page.getByTestId("live-participants").locator("li").last()).toContainText(chain.participants[n - 1], { ignoreCase: true });
        } else await expect(page.getByTestId("live-participants")).toHaveText("Nobody has joined yet.");
        await expect(page.getByTestId("live-capsules")).toHaveText(n === 0 ? "No sealed capsules yet" : n === 1 ? "One sealed capsule" : n === 7 ? "Seven sealed capsules" : "30 sealed capsules");
        expect(chain.calls.filter((c) => c === "participantList").length).toBeGreaterThanOrEqual(n);
        await checkLayout(page);
        await finish(errors, chain);
      });

  test("verified list shows claims; a list that does not match the on-chain root is not presented as verified", async ({ page }) => {
    const chain = new MockChain();
    chain.live = { id: 3n, merkleRoot: storedRootOf(4n) }; // round 3 with the Round 4 root -> the stored Round 3 list does not match
    const errors = await start(page, chain);
    await page.goto("/#round");
    await expect(page.getByTestId("live-list")).toHaveAttribute("data-status", "mismatch", { timeout: 30_000 });
    await expect(page.getByTestId("live-participants")).not.toContainText("Claim $");
    chain.live = { id: 4n };
    await page.reload();
    await expect(page.getByTestId("live-list")).toHaveAttribute("data-status", "verified", { timeout: 30_000 });
    await expect(page.getByTestId("live-participants").locator("li").first()).toContainText("Claim $2,000");
    await finish(errors, chain);
  });

  test("refresh keeps the screen (no loading flash); a failed refresh keeps the old data and shows its age", async ({ page }) => {
    const chain = new MockChain();
    chain.live = { id: 4n, state: 1 };
    const errors = await start(page, chain, { allowHttpErrors: true, refreshMs: 1500 });
    await page.goto("/#round");
    await expect(page.getByTestId("live-count")).toHaveText("6", { timeout: 30_000 });
    // A successful refresh with a new participant: updated in place, never back to the loading text.
    chain.participants = [...Array.from({ length: 6 }, () => randomAddress()), randomAddress()];
    await expect(page.getByTestId("live-count")).toHaveText("7", { timeout: 10_000 });
    // Every RPC fails from now on.
    chain.allPublic(500);
    await expect(page.getByTestId("live-refresh-error")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("live-refresh-error")).toContainText("Couldn't refresh the round");
    await expect(page.getByTestId("live-count")).toHaveText("7"); // old data kept
    await expect(page.getByTestId("live-state")).toHaveText("State: Open");
    await expect(page.getByTestId("live-age")).toHaveText(/Updated \d+ s ago/, { timeout: 10_000 });
    const age = async () => Number((await page.getByTestId("live-age").textContent())!.match(/Updated (\d+) s ago/)![1]);
    const a = await age();
    await page.waitForTimeout(2200);
    expect(await age()).toBeGreaterThan(a);
    const shown = await page.evaluate(() => document.querySelector('[data-testid="live-loading"]'));
    expect(shown, "loading text came back").toBeNull();
    // Chain back: the notice goes away by itself.
    chain.allPublic("ok");
    await expect(page.getByTestId("live-refresh-error")).toHaveCount(0, { timeout: 10_000 });
    expect(errors.filter((e) => !/Failed to load resource/.test(e))).toEqual([]);
    expect(chain.external).toEqual([]);
  });

  test("refresh reads participantCount and only NEW participantList indices (known ones are cached)", async ({ page }) => {
    const chain = new MockChain();
    chain.live = { id: 4n, state: 1 };
    chain.participants = Array.from({ length: 6 }, () => randomAddress());
    const errors = await start(page, chain, { refreshMs: 1000 });
    await page.goto("/#round");
    await expect(page.getByTestId("live-count")).toHaveText("6", { timeout: 30_000 });
    expect([...chain.listIndices].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);
    // Several refreshes with the same people: participantCount is read again, no participantList at all.
    const counts = chain.calls.filter((c) => c === "participantCount").length;
    await expect.poll(() => chain.calls.filter((c) => c === "participantCount").length, { timeout: 15_000 }).toBeGreaterThanOrEqual(counts + 2);
    expect(chain.listIndices).toHaveLength(6);
    // Two people join: only indices 6 and 7 are read.
    chain.participants = [...chain.participants, randomAddress(), randomAddress()];
    await expect(page.getByTestId("live-count")).toHaveText("8", { timeout: 15_000 });
    expect(chain.listIndices.slice(6).sort((a, b) => a - b)).toEqual([6, 7]);
    await expect(page.getByTestId("live-participants").locator("li").last()).toContainText(chain.participants[7], { ignoreCase: true });
    await finish(errors, chain);
  });

  test("no private value is requested or shown (wallet installed, not connected)", async ({ page }) => {
    const chain = new MockChain();
    chain.live = { id: 4n, state: 4, winningBucket: 2, settleCursor: 6n };
    const errors = await start(page, chain);
    await installMockWallet(page);
    const relayer: string[] = [];
    page.on("request", (r) => r.url().includes("zama") && relayer.push(r.url()));
    await page.goto("/#round");
    await expect(page.getByTestId("live-state")).toHaveAttribute("data-state", "finished", { timeout: 30_000 });
    await page.waitForTimeout(1000);
    const text = await page.getByTestId("live-view").innerText();
    for (const w of ["Lowest price", "Received", "Claim left", "Last payout", "exited"]) expect(text).not.toContain(w);
    expect(chain.calls.filter((c) => PRIVATE_GETTERS.includes(c))).toEqual([]);
    expect((await fw.calls(page)).filter((c) => POPUP_METHODS.includes(c) || c === "eth_signTypedData_v4")).toEqual([]);
    expect(relayer).toEqual([]);
    await finish(errors, chain);
  });
});

// ------------------------------------------------------------------------------------------- both + tab switching

for (const view of ["replay", "round"] as const)
  test(`${view} @ 320px: no horizontal scroll, no cut-off text, keyboard reachable`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 });
    const chain = new MockChain();
    chain.history = true;
    chain.live = { id: 4n, state: 3, winningBucket: 4, settleCursor: 2n };
    chain.participants = Array.from({ length: 30 }, () => randomAddress());
    const errors = await start(page, chain);
    await page.goto(`/#${view}`);
    if (view === "replay") {
      await expect(page.getByTestId("replay-source")).toHaveAttribute("data-status", /live|differs/, { timeout: 30_000 });
      await page.getByTestId("replay-person-cole").click();
      for (let i = 0; i < 4; i++) await page.getByTestId("replay-next").click();
    } else await expect(page.getByTestId("live-more")).toHaveText("+18 more", { timeout: 30_000 });
    await checkLayout(page);
    expect(await cutOff(page, `[data-testid=${view === "replay" ? "replay-view" : "live-view"}]`)).toEqual([]);
    // Keyboard: Tab (from the first link on the page) reaches the main controls with a visible focus ring.
    await page.getByRole("link", { name: "ExitFair home" }).focus();
    const want = view === "replay" ? ["replay-person-ava", "replay-play", "replay-pick-emma"] : ["nav-join"];
    const reached = new Set<string>();
    for (let i = 0; i < 40 && reached.size < want.length; i++) {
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
    expect([...reached].sort()).toEqual([...want].sort());
    await finish(errors, chain);
  });

test("only one 3D scene draws at a time; Join state survives switching through Replay and Live round", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const chain = new MockChain();
  const errors = await start(page, chain);
  await installMockWallet(page);
  await page.goto("/#join");
  await waitForRound(page);
  await connect(page);
  await page.getByTestId("choose-button").click();
  await page.getByTestId("bucket-option-5").check();

  const frames = (sel: string) =>
    page.evaluate((s) => {
      const el = document.querySelector(`[data-testid="${s}"]`) as (HTMLElement & { __scene?: { frames(): number } }) | null;
      return el?.__scene ? el.__scene.frames() : null;
    }, sel);
  const stillWhile = async (hidden: string[], shown: string) => {
    const before = await Promise.all(hidden.map(frames));
    const s0 = await frames(shown);
    // The shown scene keeps drawing (software WebGL can stall ~1 s while shaders compile, so poll).
    if (s0 !== null) await expect.poll(() => frames(shown), { timeout: 15_000 }).toBeGreaterThan(s0 + 1);
    await page.waitForTimeout(800);
    expect(await Promise.all(hidden.map(frames)), `hidden scenes drew (${hidden})`).toEqual(before);
  };

  await page.getByTestId("nav-replay").click();
  await expect(page.getByTestId("replay-scene")).toHaveAttribute("data-scene", /3d|fallback/, { timeout: 30_000 });
  await expect(page.getByTestId("join-view")).toBeHidden();
  await expect(page.getByTestId("capsule")).toHaveAttribute("data-paused", "true");
  await stillWhile(["capsule"], "replay-scene");

  await page.getByTestId("nav-round").click();
  await expect(page.getByTestId("live-scene")).toHaveAttribute("data-scene", /3d|fallback/, { timeout: 30_000 });
  await expect(page.getByTestId("replay-scene")).toHaveAttribute("data-paused", "true");
  await expect(page.getByTestId("replay-tab")).toHaveAttribute("inert", "");
  await stillWhile(["capsule", "replay-scene"], "live-scene");

  await page.getByTestId("nav-join").click();
  await expect(page.getByTestId("join-view")).toBeVisible();
  await expect(page.getByTestId("bucket-option-5")).toBeChecked(); // chosen price kept
  await expect(page.getByTestId("wallet-address")).toBeVisible(); // still connected
  await expect(page.getByTestId("round-tab")).toHaveAttribute("inert", "");
  await stillWhile(["replay-scene", "live-scene"], "capsule");
  await finish(errors, chain);
});

test.describe("reduced motion + no WebGL", () => {
  test.use({ reducedMotion: "reduce", viewport: { width: 1280, height: 900 } });
  test("replay and live round stop drawing when idle with reduced motion", async ({ page }) => {
    const chain = new MockChain();
    const errors = await start(page, chain);
    for (const [hash, id] of [
      ["/#replay", "replay-scene"],
      ["/#round", "live-scene"],
    ] as const) {
      await page.goto(hash);
      const el = page.getByTestId(id);
      await expect(el).toHaveAttribute("data-scene", /3d|fallback/, { timeout: 30_000 });
      await expect(el).toHaveAttribute("data-calm", "true");
      if ((await el.getAttribute("data-scene")) !== "3d") continue;
      type S = { frames(): number; looping(): boolean };
      const f = () => page.evaluate((s) => (document.querySelector(`[data-testid="${s}"]`) as HTMLElement & { __scene?: S }).__scene!.frames(), id);
      const looping = () => page.evaluate((s) => (document.querySelector(`[data-testid="${s}"]`) as HTMLElement & { __scene?: S }).__scene!.looping(), id);
      // Wait for the frames the scene set-up needs (slow on software WebGL), then nothing may be drawn while idle.
      // "Settled" = no frame requested any more and the count unchanged over two 1 s polls in a row: a loaded browser
      // can hold a requested frame back for seconds, so an unchanged count alone does not mean the loop stopped.
      let a = -1;
      let same = 0;
      await expect
        .poll(async () => {
          const x = await f();
          const busy = await looping();
          same = x === a && x > 0 && !busy ? same + 1 : 0;
          a = x;
          return same >= 2;
        }, { intervals: [1000], timeout: 60_000 })
        .toBe(true);
      await page.waitForTimeout(1500);
      expect(await f(), `${id} frames while idle`).toBe(a);
    }
    await finish(errors, chain);
  });
});
