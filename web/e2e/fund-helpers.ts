// Reusable setup for the Fund screen tests and screenshots: a MockChain with the fund simulator (e2e/fund-sim.ts) in
// a named round state, the mock wallet (no keys) and the fund-screen helpers.
//
//   const { chain, sim } = fundChain("settling", { participants: 30, settleCursor: 10n });
//   await openFund(page, chain, { address: SIM_FUND });
import { expect, type Page } from "@playwright/test";
import { getAddress, type Hex } from "viem";
import { ROUND_LEAVES } from "../lib/round-leaves";
import { watchConsole } from "./helpers";
import { FundSim, MOCK_USDC, SIM_FUND, type SimRound } from "./fund-sim";
import { installMockWallet, MockChain, storedRootOf, type WalletOpts } from "./mocks";

export { MOCK_USDC, SIM_FUND };

export type FundPreset =
  /** No round has ever been opened (currentRoundId 0). */
  | "none"
  /** Latest round Settled with a price and fully prepared: the fund can open the next round. */
  | "settled-rebuilt"
  /** Open, deadline in the future. */
  | "open-before"
  /** Open, deadline passed: Close is next. */
  | "open-after"
  /** Closed: Publish the price is next. */
  | "closed"
  /** Settling: Pay out is next (settleCursor configurable). */
  | "settling"
  /** Settled, rebuildCursor < participants: Prepare next round is next. */
  | "settled-partial"
  /** Cancelled (fewer than 5 people): the fund can open the next round. */
  | "cancelled";

/** n distinct, valid, public test addresses (no keys exist for them). */
export function people(n: number): string[] {
  return Array.from({ length: n }, (_, i) => getAddress(`0x${(0xabc000 + i + 1).toString(16).padStart(40, "7")}`));
}

/** The 7 Round 4 people (stored lists for Rounds 1-5 contain them). */
export const ROUND4_PEOPLE = ROUND_LEAVES.map((l) => getAddress(l.address));

export type FundChainOpts = {
  /** Id of the CURRENT (latest) round. Default 4, so the next round is 5, whose list the app already stores. */
  roundId?: number;
  /** Participants (join order). A number = that many generated addresses; default: the 7 Round 4 people. */
  participants?: number | string[];
  settleCursor?: bigint;
  rebuildCursor?: bigint;
  /** Deadline offset from now in seconds (Open states). Defaults: open-before +1 h, open-after -60 s. */
  deadlineOffsetSec?: number;
  priceCapBucket?: number;
  winningBucket?: number;
  addedBudget?: bigint;
  fund?: string;
  usdcBalance?: bigint;
  allowance?: bigint;
};

const ZERO32 = ("0x" + "0".repeat(64)) as Hex;

/** MockChain + FundSim in `preset`. Earlier rounds are Settled + prepared, each with the root of the stored list for its id. */
export function fundChain(preset: FundPreset, o: FundChainOpts = {}) {
  const chain = new MockChain();
  const sim = new FundSim();
  chain.sim = sim;
  if (o.fund) sim.fund = o.fund;
  sim.participants = typeof o.participants === "number" ? people(o.participants) : (o.participants ?? ROUND4_PEOPLE);
  const len = BigInt(sim.participants.length);
  const now = Math.floor(Date.now() / 1000);
  const id = preset === "none" ? 0 : (o.roundId ?? 4);
  const done = (rid: number): SimRound => ({
    merkleRoot: storedRootOf(BigInt(rid)),
    deadline: BigInt(now - 86_400 * (id - rid + 1)),
    addedBudget: 100_000_000n,
    priceCapBucket: 8,
    winningBucket: 4,
    state: 4,
    joins: 0,
    settleCursor: len,
    rebuildCursor: len,
    winnerHandle: ZERO32,
  });
  for (let rid = 1; rid < id; rid++) sim.rounds.push(done(rid));
  if (id > 0) {
    const r = done(id);
    r.priceCapBucket = o.priceCapBucket ?? 8;
    r.addedBudget = o.addedBudget ?? r.addedBudget;
    const dl = (s: number) => BigInt(now + (o.deadlineOffsetSec ?? s));
    switch (preset) {
      case "settled-rebuilt":
        r.winningBucket = o.winningBucket ?? 4;
        break;
      case "open-before":
        Object.assign(r, { state: 1, deadline: dl(3600), winningBucket: 0, settleCursor: 0n, rebuildCursor: 0n });
        break;
      case "open-after":
        Object.assign(r, { state: 1, deadline: dl(-60), winningBucket: 0, settleCursor: 0n, rebuildCursor: 0n });
        break;
      case "closed":
        Object.assign(r, { state: 2, winningBucket: 0, settleCursor: 0n, rebuildCursor: 0n, winnerHandle: ("0x" + "77".repeat(32)) as Hex });
        break;
      case "settling":
        Object.assign(r, { state: 3, winningBucket: o.winningBucket ?? 4, settleCursor: o.settleCursor ?? 0n, rebuildCursor: 0n });
        break;
      case "settled-partial":
        Object.assign(r, { state: 4, winningBucket: o.winningBucket ?? 4, rebuildCursor: o.rebuildCursor ?? 0n });
        break;
      case "cancelled":
        Object.assign(r, { state: 5, winningBucket: 0, settleCursor: 0n, rebuildCursor: 0n });
        break;
    }
    sim.rounds.push(r);
  }
  if (o.usdcBalance !== undefined) sim.usdcBalance.set(sim.fund.toLowerCase(), o.usdcBalance);
  if (o.allowance !== undefined) sim.allowance.set(sim.fund.toLowerCase(), o.allowance);
  return { chain, sim };
}

/** Attaches the chain, installs the mock wallet and opens #fund. Returns the console-error collector. */
export async function openFund(page: Page, chain: MockChain, wallet: WalletOpts | null = { address: SIM_FUND }, opts: { connect?: boolean } = {}) {
  const errors = watchConsole(page);
  await chain.attach(page);
  if (wallet) await installMockWallet(page, { fundRefreshMs: 1_000, ...wallet });
  await page.goto("/#fund");
  await expect(page.getByTestId("fund-view")).toHaveAttribute("data-loaded", "true", { timeout: 30_000 });
  if (wallet && opts.connect !== false) {
    await page.getByTestId("fund-connect").click();
    await expect(page.getByTestId("fund-wallet")).toBeVisible();
  }
  return errors;
}

/** "address, claim" lines for a list. */
export const listText = (rows: ReadonlyArray<{ address: string; claim: bigint }>) =>
  rows.map((r) => `${r.address}, ${(Number(r.claim) / 10_000).toString()}`).join("\n");

/** datetime-local value `minutes` from the page's own clock, in the page's local time. */
export const localIn = (page: Page, minutes: number) =>
  page.evaluate((m) => {
    const d = new Date(Date.now() + m * 60_000);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }, minutes);

/**
 * Waits until the pending Fund tx watcher has seen the tx and stored its nonce. A test that replaces / drops the tx
 * must wait for this first: once the tx is gone the nonce can't be read, and the lock (correctly) stays.
 */
export async function nonceKnown(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i)!;
          if (k.startsWith("exitfair:pending-fund:")) return typeof JSON.parse(localStorage.getItem(k)!).nonce === "number";
        }
        return false;
      }),
    )
    .toBe(true);
}

export async function fundDone(errors: string[], chain: MockChain) {
  expect(chain.external, "requests that left the machine").toEqual([]);
  expect(errors, "console errors").toEqual([]);
  // Privacy: the Fund screen never reads an encrypted value or the leftover budget.
  for (const f of ["budgetHandle", "bucketTotal", "totalBudgetAdded", "minBucketOf", "remainingClaimOf", "lastPayoutOf"]) expect(chain.calls, f).not.toContain(f);
}
