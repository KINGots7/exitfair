// Pending join transaction: persistence + receipt watcher.
//
// As soon as the wallet returns a join hash it is stored in localStorage under
// (contract address, roundId, wallet). While a record exists for the connected wallet the Join button stays
// locked - across reloads and wallet switches. The lock is released ONLY when:
//   - the receipt has status 1  -> joined
//   - the receipt has status 0  -> reverted (the user may try again)
//   - the account's mined nonce moved past this tx's nonce, there is still no receipt for this hash, AND the
//     contract's hasEverJoined(wallet) was read successfully:
//       true  -> joined through a replacement tx (e.g. the wallet's "Speed up"): "replaced-joined"
//       false -> replaced or dropped, not joined (the user may try again): "dropped" - but ONLY after TWO such
//                checks in a row, at least DROP_CONFIRM_GAP_MS (5 s) apart, each also finding the tx itself gone
//                (no receipt, getTransaction not found). A check where the tx / a receipt shows up again or
//                hasEverJoined is true resets the count. A check with a failed read is not counted (lock stays).
//     If any of those reads fails the lock stays and polling continues.
// RPC errors and timeouts never release it: they only switch the UI to "Transaction sent, not confirmed yet".
// Pure (storage and RPC are injected): unit-tested in test/pending-tx.test.ts.
import type { Hex } from "viem";

export type PendingJoin = {
  hash: Hex;
  roundId: string;
  /** Lower-cased sender address. */
  wallet: string;
  /** ms since epoch when the wallet returned the hash. */
  sentAt: number;
  /** Transaction nonce, once the RPC has shown the tx (used to confirm a drop/replacement). */
  nonce?: number;
};

/** The parts of Storage we use (window.localStorage in the app, a Map-backed fake in unit tests). */
export type KV = {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
  key(i: number): string | null;
  readonly length: number;
};

export const PENDING_PREFIX = "exitfair:pending-join:";

export const DEFAULT_RECEIPT_POLL_MS = 4_000;
/** After this long without a receipt the UI says "Transaction sent, not confirmed yet" (polling continues). */
export const DEFAULT_RECEIPT_TIMEOUT_MS = 180_000;
/** "dropped" needs two confirming checks at least this far apart (a single check can see a lagging RPC node). */
export const DROP_CONFIRM_GAP_MS = 5_000;

export function pendingKey(contract: string, roundId: string | bigint, wallet: string): string {
  return `${PENDING_PREFIX}${contract.toLowerCase()}:${roundId.toString()}:${wallet.toLowerCase()}`;
}

const isHash = (h: unknown): h is Hex => typeof h === "string" && /^0x[0-9a-fA-F]{64}$/.test(h);

function parse(raw: string | null, wallet: string, roundId?: string): PendingJoin | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as Partial<PendingJoin>;
    if (!isHash(r.hash) || typeof r.roundId !== "string" || typeof r.wallet !== "string" || typeof r.sentAt !== "number") return null;
    if (r.wallet.toLowerCase() !== wallet.toLowerCase()) return null;
    if (roundId !== undefined && r.roundId !== roundId) return null;
    const out: PendingJoin = { hash: r.hash, roundId: r.roundId, wallet: r.wallet.toLowerCase(), sentAt: r.sentAt };
    if (typeof r.nonce === "number" && Number.isInteger(r.nonce) && r.nonce >= 0) out.nonce = r.nonce;
    return out;
  } catch {
    return null;
  }
}

/** Never throws (storage can be full, disabled or blocked). Returns false if the write failed. */
export function savePending(s: KV | null, contract: string, rec: PendingJoin): boolean {
  if (!s) return false;
  try {
    const clean: PendingJoin = { ...rec, wallet: rec.wallet.toLowerCase() };
    s.setItem(pendingKey(contract, rec.roundId, rec.wallet), JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}

export function loadPending(s: KV | null, contract: string, roundId: string | bigint, wallet: string): PendingJoin | null {
  if (!s) return null;
  try {
    return parse(s.getItem(pendingKey(contract, roundId, wallet)), wallet, roundId.toString());
  } catch {
    return null;
  }
}

/** Any pending join of this wallet on this contract, whatever the round (newest first). */
export function findPendingForWallet(s: KV | null, contract: string, wallet: string): PendingJoin | null {
  if (!s) return null;
  const prefix = `${PENDING_PREFIX}${contract.toLowerCase()}:`;
  const suffix = `:${wallet.toLowerCase()}`;
  let best: PendingJoin | null = null;
  try {
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (!k || !k.startsWith(prefix) || !k.endsWith(suffix)) continue;
      const r = parse(s.getItem(k), wallet);
      if (r && (!best || r.sentAt > best.sentAt)) best = r;
    }
  } catch {
    return best;
  }
  return best;
}

/** Removes the record only if it still holds this hash (a newer send is never wiped by an old watcher). */
export function clearPending(s: KV | null, contract: string, rec: Pick<PendingJoin, "roundId" | "wallet" | "hash">): void {
  if (!s) return;
  try {
    const k = pendingKey(contract, rec.roundId, rec.wallet);
    const cur = parse(s.getItem(k), rec.wallet);
    if (!cur || cur.hash.toLowerCase() === rec.hash.toLowerCase()) s.removeItem(k);
  } catch {
    /* ignore */
  }
}

export function browserStorage(): KV | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------------------- decision + watcher

export type ReceiptLite = { status: "success" | "reverted"; blockNumber: bigint; gasUsed: bigint };

export type PendingOutcome = "joined" | "reverted" | "replaced-joined" | "dropped" | "nonce-passed" | "pending";

/**
 * One poll's verdict. `accountNonce` is the sender's MINED transaction count (blockTag "latest").
 * `joinedOnChain` is hasEverJoined(wallet) read AFTER the nonce moved: true / false, or null/undefined when it was
 * not read (yet) or the read failed.
 *   - receipt                                   -> joined / reverted
 *   - nonce unknown, or not moved past our tx   -> pending
 *   - nonce moved past, no receipt:
 *       joinedOnChain true                      -> replaced-joined (a replacement tx joined, e.g. "Speed up")
 *       joinedOnChain false                     -> dropped (replaced or dropped; not joined)
 *       joinedOnChain unknown                   -> nonce-passed (read hasEverJoined next; the lock stays)
 */
export function decidePending(c: {
  receipt: ReceiptLite | null;
  txNonce: number | null | undefined;
  accountNonce: number | null | undefined;
  joinedOnChain?: boolean | null;
}): PendingOutcome {
  if (c.receipt) return c.receipt.status === "success" ? "joined" : "reverted";
  if (c.txNonce === null || c.txNonce === undefined || c.accountNonce === null || c.accountNonce === undefined) return "pending";
  if (c.accountNonce <= c.txNonce) return "pending";
  if (c.joinedOnChain === true) return "replaced-joined";
  if (c.joinedOnChain === false) return "dropped";
  return "nonce-passed";
}

export type WatchDeps = {
  /** null = no receipt yet. Throws on RPC failure. */
  getReceipt(hash: Hex): Promise<ReceiptLite | null>;
  /** null = the tx is not visible yet. Throws on RPC failure. */
  getTxNonce(hash: Hex): Promise<number | null>;
  /** Mined transaction count of the sender. Throws on RPC failure. */
  getMinedNonce(wallet: string): Promise<number>;
  /** ExitFair.hasEverJoined(wallet). Throws on RPC failure (the lock then stays). */
  getHasEverJoined(wallet: string): Promise<boolean>;
  /** True when the node still knows this tx hash (eth_getTransactionByHash not null). Throws on RPC failure. */
  isTxKnown(hash: Hex): Promise<boolean>;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
};

export type WatchEvents = {
  /** No receipt within timeoutMs of sentAt (fires once). */
  onTimeout?: () => void;
  /** An RPC call failed while waiting (polling continues). */
  onRpcError?: (e: unknown) => void;
  /** The tx nonce became known (persist it). */
  onNonce?: (nonce: number) => void;
};

export type WatchResult = { outcome: "joined" | "reverted" | "replaced-joined" | "dropped"; receipt?: ReceiptLite } | { outcome: "aborted" };

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });

/** Polls until the pending join resolves (joined / reverted / replaced-joined / dropped) or the signal aborts. Never gives up on its own. */
export async function watchPendingJoin(
  rec: PendingJoin,
  deps: WatchDeps,
  opts: { pollMs?: number; timeoutMs?: number; dropConfirmGapMs?: number; signal: AbortSignal },
  ev: WatchEvents = {},
): Promise<WatchResult> {
  const pollMs = opts.pollMs ?? DEFAULT_RECEIPT_POLL_MS;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_RECEIPT_TIMEOUT_MS;
  const dropGapMs = opts.dropConfirmGapMs ?? DROP_CONFIRM_GAP_MS;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  let txNonce: number | null = rec.nonce ?? null;
  let timedOut = false;
  /** Time of the first of the current run of confirming "dropped" checks (null = none yet / reset). */
  let firstDropAt: number | null = null;

  while (!opts.signal.aborted) {
    try {
      const receipt = await deps.getReceipt(rec.hash);
      if (opts.signal.aborted) break;
      let verdict = decidePending({ receipt, txNonce, accountNonce: null });
      if (verdict === "pending") {
        if (txNonce === null) {
          const n = await deps.getTxNonce(rec.hash);
          if (opts.signal.aborted) break;
          if (n !== null) {
            txNonce = n;
            ev.onNonce?.(n);
          }
        }
        if (txNonce !== null) {
          const mined = await deps.getMinedNonce(rec.wallet);
          if (opts.signal.aborted) break;
          if (decidePending({ receipt: null, txNonce, accountNonce: mined }) === "nonce-passed") {
            // Re-check the receipt AFTER reading the nonce: if our tx was the one mined, its receipt exists now.
            const again = await deps.getReceipt(rec.hash);
            if (opts.signal.aborted) break;
            if (again) return { outcome: decidePending({ receipt: again, txNonce, accountNonce: mined }) as "joined" | "reverted", receipt: again };
            // Another tx took our nonce. Did it join (wallet "Speed up") or not (cancel / drop)? Ask the contract.
            // A failed read throws into the catch below: the lock stays and we poll again.
            const joinedOnChain = await deps.getHasEverJoined(rec.wallet);
            if (opts.signal.aborted) break;
            verdict = decidePending({ receipt: null, txNonce, accountNonce: mined, joinedOnChain });
            if (verdict === "dropped") {
              // Confirm the tx itself is gone too (a lagging node can miss it). A failed read throws: not counted.
              const known = await deps.isTxKnown(rec.hash);
              if (opts.signal.aborted) break;
              if (known) {
                firstDropAt = null;
                verdict = "pending";
              } else if (firstDropAt === null) {
                firstDropAt = now();
                verdict = "pending";
              } else if (now() - firstDropAt < dropGapMs) {
                verdict = "pending"; // second confirming check too soon: wait for one at least dropGapMs later
              }
              // else: two confirming checks in a row, >= dropGapMs apart -> dropped
            } else firstDropAt = null;
          } else firstDropAt = null;
        } else firstDropAt = null;
      } else firstDropAt = null;
      if (verdict === "joined" || verdict === "reverted") return { outcome: verdict, receipt: receipt! };
      if (verdict === "replaced-joined" || verdict === "dropped") return { outcome: verdict };
    } catch (e) {
      if (opts.signal.aborted) break;
      ev.onRpcError?.(e);
    }
    if (!timedOut && now() - rec.sentAt >= timeoutMs) {
      timedOut = true;
      ev.onTimeout?.();
    }
    await sleep(pollMs, opts.signal);
  }
  return { outcome: "aborted" };
}

// ------------------------------------------------------------------------------------------- Fund screen txs
// Fund screen transactions (approve, mint, openRound, closeRound, finalizePrice, settleBatch, rebuildBatch) use the
// same lock rules as a join, under their OWN key so they never interfere with a pending join: ONE pending fund
// transaction per contract in this browser, whatever wallet is connected (any wallet may run a round step, so a
// switch to another wallet must not allow a second send of the same step). The record names the sending wallet;
// its nonce is what the dropped/replaced check reads.

export const FUND_PENDING_PREFIX = "exitfair:pending-fund:";

export type PendingFund = PendingJoin & {
  /** lib/fund.ts FundAction. */
  action: string;
  /** settleCursor / rebuildCursor when sent (decimal), for payout / prepare. */
  cursor?: string;
  /** approve: the exact allowance asked for; mint: the USDC balance it should reach (decimal base units). */
  target?: string;
  /** openRound: the list root sent. */
  root?: string;
};

export function fundPendingKey(contract: string): string {
  return `${FUND_PENDING_PREFIX}${contract.toLowerCase()}`;
}

export function saveFundPending(s: KV | null, contract: string, rec: PendingFund): boolean {
  if (!s) return false;
  try {
    s.setItem(fundPendingKey(contract), JSON.stringify({ ...rec, wallet: rec.wallet.toLowerCase() }));
    return true;
  } catch {
    return false;
  }
}

export function loadFundPending(s: KV | null, contract: string): PendingFund | null {
  if (!s) return null;
  try {
    const raw = s.getItem(fundPendingKey(contract));
    if (!raw) return null;
    const r = JSON.parse(raw) as Partial<PendingFund>;
    const base = parse(raw, String(r.wallet ?? ""));
    if (!base || typeof r.action !== "string") return null;
    const out: PendingFund = { ...base, action: r.action };
    for (const k of ["cursor", "target", "root"] as const) if (typeof r[k] === "string") out[k] = r[k];
    return out;
  } catch {
    return null;
  }
}

/** Removes the fund record only if it still holds this hash. */
export function clearFundPending(s: KV | null, contract: string, hash: string): void {
  if (!s) return;
  try {
    const cur = loadFundPending(s, contract);
    if (!cur || cur.hash.toLowerCase() === hash.toLowerCase()) s.removeItem(fundPendingKey(contract));
  } catch {
    /* ignore */
  }
}

export type TxWatchDeps = Omit<WatchDeps, "getHasEverJoined"> & {
  /** True once the step this tx was sent for has happened on chain (by this tx, a replacement, or anyone else). */
  isDone(): Promise<boolean>;
};

export type TxWatchResult = { outcome: "success" | "reverted" | "replaced-done" | "dropped"; receipt?: ReceiptLite } | { outcome: "aborted" };

/**
 * watchPendingJoin with "has the step happened" in place of hasEverJoined: same receipt polling, same nonce rule,
 * same two-check dropped confirmation, same "a failed read keeps the lock".
 */
export async function watchPendingTx(rec: PendingJoin, deps: TxWatchDeps, opts: Parameters<typeof watchPendingJoin>[2], ev: WatchEvents = {}): Promise<TxWatchResult> {
  const { isDone, ...rest } = deps;
  const r = await watchPendingJoin(rec, { ...rest, getHasEverJoined: () => isDone() }, opts, ev);
  if (r.outcome === "aborted") return r;
  if (r.outcome === "joined") return { outcome: "success", receipt: r.receipt };
  if (r.outcome === "replaced-joined") return { outcome: "replaced-done" };
  return r.outcome === "reverted" ? { outcome: "reverted", receipt: r.receipt } : { outcome: "dropped" };
}
