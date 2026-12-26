import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import {
  clearPending,
  decidePending,
  DEFAULT_RECEIPT_POLL_MS,
  DEFAULT_RECEIPT_TIMEOUT_MS,
  DROP_CONFIRM_GAP_MS,
  findPendingForWallet,
  loadPending,
  pendingKey,
  savePending,
  watchPendingJoin,
  type KV,
  type PendingJoin,
  type ReceiptLite,
  type WatchDeps,
} from "@/lib/pending-tx";
import { clearFundPending, FUND_PENDING_PREFIX, fundPendingKey, loadFundPending, saveFundPending, watchPendingTx, type PendingFund } from "@/lib/pending-tx";

const C = "0x5B5FcA6321234E7c206Da9Cf83d0FA8A41309Fe7";
const A = "0x4692A6D8eAd58ad8ef05B9DF8f7E28fA1B863E1d";
const B = "0x0a5AD7269A07f338398f4f18cB644F37c3D2bE9C";
const H1 = ("0x" + "a1".repeat(32)) as Hex;
const H2 = ("0x" + "b2".repeat(32)) as Hex;

function memStorage(): KV & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    key: (i) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  };
}

const rec = (o: Partial<PendingJoin> = {}): PendingJoin => ({ hash: H1, roundId: "3", wallet: A.toLowerCase(), sentAt: 1_000, ...o });

describe("pending join storage", () => {
  it("key is (contract, roundId, wallet) lower-cased", () => {
    expect(pendingKey(C, 3n, A)).toBe(`exitfair:pending-join:${C.toLowerCase()}:3:${A.toLowerCase()}`);
    expect(pendingKey(C.toLowerCase(), "3", A.toUpperCase().replace("0X", "0x"))).toBe(pendingKey(C, 3n, A));
  });

  it("save -> load -> find round-trips, and is per wallet", () => {
    const s = memStorage();
    expect(savePending(s, C, rec({ wallet: A }))).toBe(true);
    expect(loadPending(s, C, "3", A)).toEqual(rec());
    expect(loadPending(s, C, "3", B)).toBeNull();
    expect(loadPending(s, C, "4", A)).toBeNull();
    expect(findPendingForWallet(s, C, A)?.hash).toBe(H1);
    expect(findPendingForWallet(s, C, B)).toBeNull();
    expect(findPendingForWallet(s, "0x" + "00".repeat(20), A)).toBeNull();
  });

  it("find returns the newest pending record across rounds", () => {
    const s = memStorage();
    savePending(s, C, rec({ roundId: "3", sentAt: 1 }));
    savePending(s, C, rec({ roundId: "4", hash: H2, sentAt: 2 }));
    expect(findPendingForWallet(s, C, A)?.hash).toBe(H2);
  });

  it("garbage or tampered records are ignored", () => {
    const s = memStorage();
    s.setItem(pendingKey(C, "3", A), "{not json");
    expect(loadPending(s, C, "3", A)).toBeNull();
    s.setItem(pendingKey(C, "3", A), JSON.stringify({ ...rec(), hash: "0x1234" }));
    expect(loadPending(s, C, "3", A)).toBeNull();
    s.setItem(pendingKey(C, "3", A), JSON.stringify({ ...rec(), wallet: B.toLowerCase() }));
    expect(loadPending(s, C, "3", A)).toBeNull();
  });

  it("clear removes only the same hash (an old watcher can't wipe a newer send)", () => {
    const s = memStorage();
    savePending(s, C, rec({ hash: H2 }));
    clearPending(s, C, rec({ hash: H1 }));
    expect(loadPending(s, C, "3", A)?.hash).toBe(H2);
    clearPending(s, C, rec({ hash: H2 }));
    expect(loadPending(s, C, "3", A)).toBeNull();
  });

  it("never throws when storage is unavailable or broken", () => {
    const broken: KV = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
      key: () => {
        throw new Error("blocked");
      },
      length: 1,
    };
    expect(savePending(broken, C, rec())).toBe(false);
    expect(loadPending(broken, C, "3", A)).toBeNull();
    expect(findPendingForWallet(broken, C, A)).toBeNull();
    expect(() => clearPending(broken, C, rec())).not.toThrow();
    expect(savePending(null, C, rec())).toBe(false);
    expect(findPendingForWallet(null, C, A)).toBeNull();
  });
});

const ok: ReceiptLite = { status: "success", blockNumber: 10n, gasUsed: 21_000n };
const bad: ReceiptLite = { status: "reverted", blockNumber: 11n, gasUsed: 30_000n };

describe("decidePending (lock release rules)", () => {
  it("status 1 -> joined, status 0 -> reverted", () => {
    expect(decidePending({ receipt: ok, txNonce: null, accountNonce: null })).toBe("joined");
    expect(decidePending({ receipt: bad, txNonce: 5, accountNonce: 9 })).toBe("reverted");
  });
  it("nonce moved past only when the tx nonce is known and the mined nonce moved past it", () => {
    expect(decidePending({ receipt: null, txNonce: 5, accountNonce: 6 })).toBe("nonce-passed");
    expect(decidePending({ receipt: null, txNonce: 5, accountNonce: 5 })).toBe("pending");
    expect(decidePending({ receipt: null, txNonce: null, accountNonce: 99 })).toBe("pending");
    expect(decidePending({ receipt: null, txNonce: 5, accountNonce: null })).toBe("pending");
    // hasEverJoined alone never resolves a tx whose nonce has not been passed
    expect(decidePending({ receipt: null, txNonce: 5, accountNonce: 5, joinedOnChain: true })).toBe("pending");
    expect(decidePending({ receipt: null, txNonce: null, accountNonce: 9, joinedOnChain: false })).toBe("pending");
  });
  it("nonce moved past + no receipt: hasEverJoined decides (true = replaced-joined, false = dropped, unknown = stay locked)", () => {
    expect(decidePending({ receipt: null, txNonce: 5, accountNonce: 6, joinedOnChain: true })).toBe("replaced-joined");
    expect(decidePending({ receipt: null, txNonce: 5, accountNonce: 6, joinedOnChain: false })).toBe("dropped");
    expect(decidePending({ receipt: null, txNonce: 5, accountNonce: 6, joinedOnChain: null })).toBe("nonce-passed");
    expect(decidePending({ receipt: null, txNonce: 5, accountNonce: 6, joinedOnChain: undefined })).toBe("nonce-passed");
    // a receipt always wins over hasEverJoined
    expect(decidePending({ receipt: bad, txNonce: 5, accountNonce: 6, joinedOnChain: true })).toBe("reverted");
  });
  it("defaults are sensible for production", () => {
    expect(DEFAULT_RECEIPT_POLL_MS).toBeGreaterThanOrEqual(2_000);
    expect(DEFAULT_RECEIPT_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000);
  });
});

type Step = { receipt?: ReceiptLite | null | "throw"; tx?: number | null; mined?: number; joined?: boolean | "throw"; seen?: boolean | "throw" };

/** Fake RPC driven by a script of poll results; a virtual clock advances one pollMs per sleep. */
function fakeDeps(steps: Step[]) {
  let i = 0;
  let clock = 1_000;
  const calls: string[] = [];
  const cur = () => steps[Math.min(i, steps.length - 1)];
  const deps: WatchDeps = {
    async getReceipt() {
      calls.push("receipt");
      const r = cur().receipt;
      if (r === "throw") throw new Error("HTTP 503");
      return r ?? null;
    },
    async getTxNonce() {
      calls.push("tx");
      return cur().tx ?? null;
    },
    async getMinedNonce() {
      calls.push("nonce");
      return cur().mined ?? 0;
    },
    async getHasEverJoined() {
      calls.push("joined");
      const j = cur().joined;
      if (j === "throw") throw new Error("HTTP 503 (hasEverJoined)");
      return j ?? false;
    },
    async isTxKnown() {
      calls.push("seen");
      const v = cur().seen;
      if (v === "throw") throw new Error("HTTP 503 (getTransaction)");
      return v ?? false;
    },
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      i++;
    },
  };
  return { deps, calls };
}

describe("watchPendingJoin", () => {
  const signal = () => new AbortController().signal;

  it("keeps polling through RPC errors and the timeout, then reports joined", async () => {
    const { deps } = fakeDeps([{ receipt: "throw" }, { receipt: null }, { receipt: null }, { receipt: null }, { receipt: ok }]);
    const ev = { timeouts: 0, rpc: 0 };
    const r = await watchPendingJoin(rec(), deps, { pollMs: 100, timeoutMs: 250, signal: signal() }, {
      onTimeout: () => ev.timeouts++,
      onRpcError: () => ev.rpc++,
    });
    expect(r).toEqual({ outcome: "joined", receipt: ok });
    expect(ev).toEqual({ timeouts: 1, rpc: 1 });
  });

  it("reverted receipt releases the lock as reverted", async () => {
    const { deps } = fakeDeps([{ receipt: null }, { receipt: bad }]);
    expect(await watchPendingJoin(rec(), deps, { pollMs: 10, signal: signal() })).toEqual({ outcome: "reverted", receipt: bad });
  });

  it("dropped: nonce learned, mined nonce passes it, receipt still missing after a re-check, hasEverJoined false (confirmed twice, 5 s apart)", async () => {
    const { deps, calls } = fakeDeps([{ tx: 7, mined: 7 }, { tx: 7, mined: 8, joined: false }]);
    const nonces: number[] = [];
    const r = await watchPendingJoin(rec(), deps, { pollMs: DROP_CONFIRM_GAP_MS, signal: signal() }, { onNonce: (n) => nonces.push(n) });
    expect(r).toEqual({ outcome: "dropped" });
    expect(nonces).toEqual([7]);
    // receipt re-checked, then hasEverJoined read, then the tx looked up (not found)
    expect(calls.slice(-4)).toEqual(["nonce", "receipt", "joined", "seen"]);
    expect(calls.filter((c) => c === "seen")).toHaveLength(2); // two confirming checks
  });

  it("sped up: nonce passed, no receipt for our hash, hasEverJoined true -> replaced-joined", async () => {
    const { deps, calls } = fakeDeps([{ tx: 7, mined: 7 }, { tx: null, mined: 8, joined: true }]);
    const r = await watchPendingJoin(rec(), deps, { pollMs: 10, signal: signal() });
    expect(r).toEqual({ outcome: "replaced-joined" });
    expect(calls.slice(-3)).toEqual(["nonce", "receipt", "joined"]);
  });

  it("hasEverJoined is never read while the nonce has not moved past our tx", async () => {
    const ac = new AbortController();
    let polls = 0;
    const calls: string[] = [];
    const deps: WatchDeps = {
      getReceipt: async () => null,
      getTxNonce: async () => 7,
      getMinedNonce: async () => 7,
      getHasEverJoined: async () => (calls.push("joined"), true),
      isTxKnown: async () => (calls.push("seen"), false),
      sleep: async () => {
        if (++polls === 10) ac.abort();
      },
    };
    expect(await watchPendingJoin(rec(), deps, { pollMs: 1, signal: ac.signal })).toEqual({ outcome: "aborted" });
    expect(calls).toEqual([]);
  });

  it("failed hasEverJoined read: stays locked (rpc error, keeps polling), then resolves once the read works", async () => {
    const { deps, calls } = fakeDeps([
      { tx: 7, mined: 8, joined: "throw" },
      { tx: 7, mined: 8, joined: "throw" },
      { tx: 7, mined: 8, joined: true },
    ]);
    const errs: unknown[] = [];
    const r = await watchPendingJoin(rec(), deps, { pollMs: 10, signal: signal() }, { onRpcError: (e) => errs.push(e) });
    expect(errs).toHaveLength(2);
    expect(String(errs[0])).toMatch(/hasEverJoined/);
    expect(r).toEqual({ outcome: "replaced-joined" });
    expect(calls.filter((c) => c === "joined")).toHaveLength(3);
  });

  it("failed hasEverJoined read forever: never resolves on its own (aborted only by the caller)", async () => {
    const ac = new AbortController();
    let polls = 0;
    let rpcErrors = 0;
    const deps: WatchDeps = {
      getReceipt: async () => null,
      getTxNonce: async () => 7,
      getMinedNonce: async () => 9,
      getHasEverJoined: async () => {
        throw new Error("HTTP 503");
      },
      isTxKnown: async () => false,
      sleep: async () => {
        if (++polls === 15) ac.abort();
      },
    };
    expect(await watchPendingJoin(rec(), deps, { pollMs: 1, signal: ac.signal }, { onRpcError: () => rpcErrors++ })).toEqual({ outcome: "aborted" });
    expect(rpcErrors).toBe(15);
  });

  it("never claims dropped while the tx nonce is unknown", async () => {
    const ac = new AbortController();
    let polls = 0;
    const deps: WatchDeps = {
      getReceipt: async () => null,
      getTxNonce: async () => null,
      getMinedNonce: async () => 1_000,
      getHasEverJoined: async () => false,
      isTxKnown: async () => false,
      sleep: async () => {
        if (++polls === 20) ac.abort();
      },
    };
    expect(await watchPendingJoin(rec(), deps, { pollMs: 1, signal: ac.signal })).toEqual({ outcome: "aborted" });
    expect(polls).toBe(20);
  });

  it("a restored record (nonce already known, sentAt long ago) times out at once and can still be dropped", async () => {
    const { deps, calls } = fakeDeps([{ mined: 4 }, { mined: 5, joined: false }]);
    let timeouts = 0;
    const r = await watchPendingJoin(rec({ nonce: 4, sentAt: -1_000_000 }), deps, { pollMs: DROP_CONFIRM_GAP_MS, timeoutMs: 1_000, signal: signal() }, { onTimeout: () => timeouts++ });
    expect(r).toEqual({ outcome: "dropped" });
    expect(timeouts).toBe(1);
    expect(calls).not.toContain("tx");
  });

  it("abort stops the loop without an outcome", async () => {
    const ac = new AbortController();
    ac.abort();
    const { deps } = fakeDeps([{ receipt: ok }]);
    expect(await watchPendingJoin(rec(), deps, { signal: ac.signal })).toEqual({ outcome: "aborted" });
  });
});

describe("watchPendingJoin: 'dropped' needs two confirming checks >= 5 s apart", () => {
  const gone: Step = { tx: 7, mined: 8, joined: false, seen: false }; // nonce passed, no receipt, not joined, tx not found

  /** Runs the watcher with an explicit per-poll clock: gaps[i] = ms added by the i-th sleep. Aborts after `maxPolls`. */
  async function run(steps: Step[], gaps: number[], maxPolls = steps.length) {
    const ac = new AbortController();
    let i = 0;
    let clock = 1_000;
    const calls: string[] = [];
    const errors: unknown[] = [];
    const cur = () => steps[Math.min(i, steps.length - 1)];
    const deps: WatchDeps = {
      getReceipt: async () => {
        calls.push("receipt");
        const r = cur().receipt;
        if (r === "throw") throw new Error("HTTP 503 (receipt)");
        return r ?? null;
      },
      getTxNonce: async () => cur().tx ?? null,
      getMinedNonce: async () => cur().mined ?? 0,
      getHasEverJoined: async () => {
        calls.push("joined");
        const j = cur().joined;
        if (j === "throw") throw new Error("HTTP 503 (hasEverJoined)");
        return j ?? false;
      },
      isTxKnown: async () => {
        calls.push("seen");
        const v = cur().seen;
        if (v === "throw") throw new Error("HTTP 503 (getTransaction)");
        return v ?? false;
      },
      now: () => clock,
      sleep: async () => {
        clock += gaps[Math.min(i, gaps.length - 1)] ?? 0;
        i++;
        if (i >= maxPolls) ac.abort();
      },
    };
    const r = await watchPendingJoin(rec({ nonce: 7 }), deps, { pollMs: 1, signal: ac.signal }, { onRpcError: (e) => errors.push(e) });
    return { r, calls, errors, polls: i };
  }

  it("the gap is 5 s", () => {
    expect(DROP_CONFIRM_GAP_MS).toBe(5_000);
  });

  it("1 confirming check does not mark dropped (stays locked)", async () => {
    const { r } = await run([gone], [10_000], 1);
    expect(r).toEqual({ outcome: "aborted" });
  });

  it("2 confirming checks less than 5 s apart do not mark dropped", async () => {
    const { r, calls } = await run([gone, gone], [4_999], 2);
    expect(r).toEqual({ outcome: "aborted" });
    expect(calls.filter((c) => c === "seen")).toHaveLength(2);
  });

  it("2 confirming checks >= 5 s apart mark dropped", async () => {
    const { r, polls } = await run([gone, gone], [5_000], 5);
    expect(r).toEqual({ outcome: "dropped" });
    expect(polls).toBe(1); // decided on the second check
  });

  it("several quick confirming checks: dropped only once 5 s have passed since the first", async () => {
    const { r, polls } = await run([gone], [2_000], 10);
    expect(r).toEqual({ outcome: "dropped" });
    expect(polls).toBe(3); // checks at t=0, 2, 4 s: locked; t=6 s: dropped
  });

  it("a failed read in between keeps it locked and is not counted", async () => {
    // check 1 confirms, check 2 fails (hasEverJoined HTTP 503) 6 s later: still locked, not counted
    const a = await run([gone, { ...gone, joined: "throw" }], [6_000], 2);
    expect(a.r).toEqual({ outcome: "aborted" });
    expect(a.errors).toHaveLength(1);
    // the same with the tx lookup failing, and with the receipt read failing
    const b = await run([gone, { ...gone, seen: "throw" }], [6_000], 2);
    expect(b.r).toEqual({ outcome: "aborted" });
    expect(b.errors).toHaveLength(1);
    const c = await run([gone, { ...gone, receipt: "throw" }], [6_000], 2);
    expect(c.r).toEqual({ outcome: "aborted" });
    // only failures after one confirming check: never dropped
    const d = await run([gone, { ...gone, joined: "throw" }], [6_000], 20);
    expect(d.r).toEqual({ outcome: "aborted" });
    expect(d.errors).toHaveLength(19);
  });

  it("only failed reads from the start: never dropped", async () => {
    const { r } = await run([{ ...gone, seen: "throw" }], [10_000], 20);
    expect(r).toEqual({ outcome: "aborted" });
  });

  it("the tx showing up again resets the count", async () => {
    // t=0 confirms, t=5 s the node knows the tx again (reset), t=10 s confirms (first of a new run): still locked
    const a = await run([gone, { ...gone, seen: true }, gone], [5_000], 3);
    expect(a.r).toEqual({ outcome: "aborted" });
    // ...and a further confirming check 5 s after the new first one marks dropped
    const b = await run([gone, { ...gone, seen: true }, gone, gone], [5_000], 10);
    expect(b.r).toEqual({ outcome: "dropped" });
    expect(b.polls).toBe(3);
  });

  it("the nonce no longer passed (e.g. reorg / lagging node) resets the count", async () => {
    const a = await run([gone, { ...gone, mined: 7 }, gone], [5_000], 3);
    expect(a.r).toEqual({ outcome: "aborted" });
  });

  it("hasEverJoined true after one confirming check -> replaced-joined", async () => {
    const { r } = await run([gone, { ...gone, joined: true }], [1_000], 5);
    expect(r).toEqual({ outcome: "replaced-joined" });
  });

  it("a receipt appearing after one confirming check -> joined", async () => {
    const { r } = await run([gone, { ...gone, receipt: ok }], [1_000], 5);
    expect(r).toEqual({ outcome: "joined", receipt: ok });
  });
});

// ------------------------------------------------------------------------------------- Fund screen transactions

describe("pending fund tx (separate from joins)", () => {
  const frec = (o: Partial<PendingFund> = {}): PendingFund => ({ hash: H1, roundId: "4", wallet: A.toLowerCase(), sentAt: 1_000, action: "payout", cursor: "10", ...o });

  it("one record per contract under its own key; never seen by the join lookups", () => {
    const s = memStorage();
    expect(saveFundPending(s, C, frec({ wallet: A }))).toBe(true);
    expect(fundPendingKey(C)).toBe(`${FUND_PENDING_PREFIX}${C.toLowerCase()}`);
    expect(loadFundPending(s, C)).toEqual(frec());
    expect(findPendingForWallet(s, C, A)).toBeNull(); // a pending fund tx does not lock Join
    savePending(s, C, rec());
    expect(loadFundPending(s, C)?.action).toBe("payout"); // and a pending join does not touch it
    clearFundPending(s, C, H2); // another hash: kept
    expect(loadFundPending(s, C)).not.toBeNull();
    clearFundPending(s, C, H1);
    expect(loadFundPending(s, C)).toBeNull();
    expect(findPendingForWallet(s, C, A)?.hash).toBe(H1);
  });

  it("corrupt records are ignored", () => {
    const s = memStorage();
    s.setItem(fundPendingKey(C), "{nope");
    expect(loadFundPending(s, C)).toBeNull();
    s.setItem(fundPendingKey(C), JSON.stringify({ hash: H1, roundId: "4", wallet: A, sentAt: 1 }));
    expect(loadFundPending(s, C)).toBeNull(); // no action
  });

  const base = (o: Partial<Parameters<typeof watchPendingTx>[1]> = {}) => {
    let t = 0;
    return {
      getReceipt: async () => null,
      getTxNonce: async () => 5,
      getMinedNonce: async () => 6,
      isTxKnown: async () => false,
      isDone: async () => false,
      now: () => (t += 3_000),
      sleep: async () => {},
      ...o,
    };
  };

  it("receipt success / reverted", async () => {
    const r: ReceiptLite = { status: "success", blockNumber: 9n, gasUsed: 1n };
    expect((await watchPendingTx(frec(), base({ getReceipt: async () => r }), { signal: new AbortController().signal })).outcome).toBe("success");
    const rv: ReceiptLite = { ...r, status: "reverted" };
    expect((await watchPendingTx(frec(), base({ getReceipt: async () => rv }), { signal: new AbortController().signal })).outcome).toBe("reverted");
  });

  it("nonce moved + step done -> replaced-done; step not done -> dropped only after two checks >= 5 s apart", async () => {
    expect((await watchPendingTx(frec(), base({ isDone: async () => true }), { signal: new AbortController().signal })).outcome).toBe("replaced-done");
    let checks = 0;
    const r = await watchPendingTx(frec(), base({ isDone: async () => (checks++, false) }), { signal: new AbortController().signal });
    expect(r.outcome).toBe("dropped");
    expect(checks).toBeGreaterThanOrEqual(2);
  });

  it("a failed 'is it done' read keeps the lock (polling continues)", async () => {
    const ac = new AbortController();
    let n = 0;
    const p = watchPendingTx(
      frec(),
      base({
        isDone: async () => {
          if (++n >= 4) ac.abort();
          throw new Error("rpc down");
        },
      }),
      { signal: ac.signal },
    );
    expect((await p).outcome).toBe("aborted");
  });
});
