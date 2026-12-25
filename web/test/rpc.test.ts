// Public RPC fallback (lib/rpc.ts): order, 4 s timeout, no retries, wallet fallback only on chain 97, hard deadline.
// fetch is stubbed per RPC host; the chain behind it is the same MockChain the offline Playwright suite uses.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EIP1193Provider } from "viem";
import { ADD_CHAIN_PARAMS, PUBLIC_RPC_URLS } from "@/lib/config";
import { readRound, pendingWatchDeps } from "@/lib/chain";
import { classifyError } from "@/lib/errors";
import { watchPendingJoin } from "@/lib/pending-tx";
import {
  makePublicClients,
  PUBLIC_PHASE_MS,
  READ_BUDGET_MS,
  RPC_TIMEOUT_MS,
  RpcUnavailableError,
  WALLET_CHAIN_CHECK_MS,
  type ReadDeps,
} from "@/lib/rpc";
import { MockChain } from "../e2e/mocks";

const [A, B, C] = PUBLIC_RPC_URLS;
type Mode = "ok" | "hang" | 429 | 500 | "rpc-error";

/** fetch stand-in: each URL behaves per `modes`; "hang" never answers but honours the abort signal like a browser. */
function fakeFetch(chain: MockChain, modes: Record<string, Mode>) {
  const hits: Record<string, number> = {};
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/\/$/, "");
    hits[url] = (hits[url] ?? 0) + 1;
    const mode = modes[url] ?? "ok";
    if (mode === "hang")
      return new Promise<Response>((_, reject) => {
        const s = init?.signal;
        if (s?.aborted) reject(s.reason);
        s?.addEventListener("abort", () => reject(s.reason ?? new DOMException("aborted", "AbortError")));
      });
    if (typeof mode === "number") return new Response("busy", { status: mode });
    const body = JSON.parse(String(init?.body));
    const one = (b: { id: number; method: string; params?: unknown[] }) =>
      mode === "rpc-error" ? { jsonrpc: "2.0", id: b.id, error: { code: -32603, message: "Internal error" } } : chain.answer(b);
    return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fn, hits };
}

/** EIP-1193 wallet stand-in that records every method and answers reads from `chain`. */
function fakeWallet(chain: MockChain, chainId: string, opts: { hang?: boolean; fail?: boolean } = {}) {
  const calls: string[] = [];
  const provider = {
    async request({ method, params }: { method: string; params?: unknown[] }) {
      calls.push(method);
      if (method === "eth_chainId") return chainId;
      if (opts.hang) return new Promise(() => {});
      if (opts.fail) throw Object.assign(new Error("wallet RPC down"), { code: -32603 });
      const r = chain.answer({ id: 1, method, params }) as { result?: unknown; error?: { message: string } };
      if (r.error) throw Object.assign(new Error(r.error.message), { code: -32000 });
      return r.result;
    },
    on() {},
    removeListener() {},
  } as unknown as EIP1193Provider;
  return { provider, calls };
}

function deps(modes: Record<string, Mode>, wallet: EIP1193Provider | null = null) {
  const chain = new MockChain();
  const f = fakeFetch(chain, modes);
  const pcs = makePublicClients(PUBLIC_RPC_URLS, { fetchFn: f.fn });
  const d: Partial<ReadDeps> = { publicClient: () => pcs.client(), walletProvider: () => wallet };
  return { d, hits: f.hits, pcs, chain };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("public RPC list", () => {
  it("is the three verified RPCs in order, also offered to the wallet when adding BSC testnet", () => {
    expect(PUBLIC_RPC_URLS).toEqual(["https://bsc-testnet-rpc.publicnode.com", "https://bsc-testnet-dataseed.bnbchain.org", "https://bsc-testnet.drpc.org"]);
    expect(ADD_CHAIN_PARAMS.rpcUrls).toEqual([...PUBLIC_RPC_URLS]);
  });

  it("the deadline is real: public phase + wallet chain check fit in the budget, and the budget is under 15 s", () => {
    expect(RPC_TIMEOUT_MS).toBeLessThanOrEqual(4_000);
    expect(PUBLIC_PHASE_MS + WALLET_CHAIN_CHECK_MS).toBeLessThanOrEqual(READ_BUDGET_MS);
    expect(READ_BUDGET_MS).toBeLessThan(15_000);
  });

  it("first RPC answers: round loads from it, the others are never called", async () => {
    const { d, hits } = deps({});
    expect((await readRound(d)).id).toBe(3n);
    expect(hits[A]).toBeGreaterThan(0);
    expect(hits[B]).toBeUndefined();
    expect(hits[C]).toBeUndefined();
  });

  it("first RPC hangs: round loads from the second after one 4 s timeout, then the hung RPC is tried last", async () => {
    const { d, hits, pcs } = deps({ [A]: "hang" });
    const t0 = Date.now();
    expect((await readRound(d)).id).toBe(3n);
    const ms = Date.now() - t0;
    expect(ms).toBeGreaterThanOrEqual(RPC_TIMEOUT_MS - 100);
    expect(ms).toBeLessThan(RPC_TIMEOUT_MS + 2_000); // one timeout, not one per call
    expect(hits[B]).toBeGreaterThan(0);
    expect(hits[A]).toBe(1); // no retry of the hung RPC
    expect(pcs.order()).toEqual([B, C, A]);
  }, 15_000);

  it("recently failed RPCs go last, the healthy ones keep config order", async () => {
    const { d, pcs } = deps({ [A]: 500, [B]: 500 });
    expect((await readRound(d)).id).toBe(3n); // A and B fail, C answers
    expect(pcs.order()).toEqual([C, A, B]);
    const t = Date.now();
    expect(pcs.order(t + 61_000)).toEqual([A, B, C]); // demotion expires after 60 s
  });

  for (const status of [429, 500] as const) {
    it(`first RPC answers HTTP ${status}: round loads from the second, no retries`, async () => {
      const { d, hits } = deps({ [A]: status });
      expect((await readRound(d)).id).toBe(3n);
      expect(hits[A]).toBe(1);
      expect(hits[B]).toBeGreaterThan(0);
      expect(hits[C]).toBeUndefined();
    });
  }

  it("a JSON-RPC error on the first RPC also falls through to the next one", async () => {
    const { d, hits } = deps({ [A]: "rpc-error" });
    expect((await readRound(d)).id).toBe(3n);
    expect(hits[B]).toBeGreaterThan(0);
  });
});

describe("wallet fallback", () => {
  it("all public RPCs fail, wallet on chain 97: round loads through the wallet provider", async () => {
    const w = fakeWallet(new MockChain(), "0x61");
    const { d } = deps({ [A]: 500, [B]: 429, [C]: 500 }, w.provider);
    expect((await readRound(d)).id).toBe(3n);
    expect(w.calls[0]).toBe("eth_chainId");
    expect(w.calls).toContain("eth_call");
  });

  it("public RPCs fine: the wallet is never asked anything", async () => {
    const w = fakeWallet(new MockChain(), "0x61");
    const { d } = deps({}, w.provider);
    await readRound(d);
    expect(w.calls).toEqual([]);
  });

  it("all public RPCs fail, wallet on chain 1: no wallet read, clear rpc-down error", async () => {
    const w = fakeWallet(new MockChain(), "0x1");
    const { d } = deps({ [A]: 500, [B]: 500, [C]: 500 }, w.provider);
    const e = await readRound(d).catch((x) => x);
    expect(e).toBeInstanceOf(RpcUnavailableError);
    expect(String(e.message)).toMatch(/wallet is on chain 1, not BSC testnet \(97\), so it was not used/);
    expect(w.calls).toEqual(["eth_chainId"]); // never eth_call / eth_getBalance / anything else
    expect(classifyError(e, "read")).toBe("rpc-down");
  });

  it("all public RPCs fail, no wallet: rpc-down error", async () => {
    const { d } = deps({ [A]: 500, [B]: 500, [C]: 500 });
    const e = await readRound(d).catch((x) => x);
    expect(e).toBeInstanceOf(RpcUnavailableError);
    expect(classifyError(e, "read")).toBe("rpc-down");
  });
});

describe("hard deadline (fake clock)", () => {
  const settleTime = async (p: Promise<unknown>) => {
    let doneAt: number | null = null;
    const t0 = Date.now();
    p.then(
      () => (doneAt = Date.now() - t0),
      () => (doneAt = Date.now() - t0),
    );
    for (let i = 0; i < 200 && doneAt === null; i++) await vi.advanceTimersByTimeAsync(100);
    return doneAt;
  };

  it("every RPC hangs and the wallet (chain 97) hangs too: error in at most 12.5 s", async () => {
    vi.useFakeTimers();
    const w = fakeWallet(new MockChain(), "0x61", { hang: true });
    const { d } = deps({ [A]: "hang", [B]: "hang", [C]: "hang" }, w.provider);
    const p = readRound(d);
    p.catch(() => {});
    const ms = await settleTime(p);
    expect(ms).not.toBeNull();
    expect(ms!).toBeLessThanOrEqual(READ_BUDGET_MS);
    expect(ms!).toBeLessThan(15_000);
    expect(await p.catch((e) => e)).toBeInstanceOf(RpcUnavailableError);
    expect(w.calls).toContain("eth_call"); // it did try the wallet within the budget
  });

  it("every RPC hangs, wallet on chain 1: error after the public phase (8.5 s), no wallet read", async () => {
    vi.useFakeTimers();
    const w = fakeWallet(new MockChain(), "0x1");
    const { d } = deps({ [A]: "hang", [B]: "hang", [C]: "hang" }, w.provider);
    const p = readRound(d);
    p.catch(() => {});
    const ms = await settleTime(p);
    expect(ms!).toBeLessThanOrEqual(PUBLIC_PHASE_MS + 200);
    expect(w.calls).toEqual(["eth_chainId"]);
  });

  it("the wallet never answers eth_chainId: still settles within the budget, no wallet read", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const silent = { request: ({ method }: { method: string }) => (calls.push(method), new Promise(() => {})) } as unknown as EIP1193Provider;
    const { d } = deps({ [A]: "hang", [B]: "hang", [C]: "hang" }, silent);
    const p = readRound(d);
    p.catch(() => {});
    const ms = await settleTime(p);
    expect(ms!).toBeLessThanOrEqual(READ_BUDGET_MS);
    expect(calls).toEqual(["eth_chainId"]);
  });
});

describe("join lock with the RPC layer", () => {
  it("a failed hasEverJoined read (all RPCs + wallet down) throws instead of answering false, so the join stays locked", async () => {
    const w = fakeWallet(new MockChain(), "0x61", { fail: true });
    const { d } = deps({ [A]: 500, [B]: 500, [C]: 500 }, w.provider);
    const rpc = pendingWatchDeps(null, d);
    await expect(rpc.getHasEverJoined("0x4692A6D8eAd58ad8ef05B9DF8f7E28fA1B863E1d")).rejects.toBeInstanceOf(RpcUnavailableError);

    // Nonce moved past our tx, no receipt, hasEverJoined unreadable: the watcher never resolves on its own.
    const ac = new AbortController();
    let polls = 0;
    let rpcErrors = 0;
    const out = await watchPendingJoin(
      { hash: `0x${"ab".repeat(32)}`, roundId: "3", wallet: "0x4692a6d8ead58ad8ef05b9df8f7e28fa1b863e1d", sentAt: Date.now(), nonce: 7 },
      {
        getReceipt: async () => null,
        getTxNonce: async () => 7,
        getMinedNonce: async () => 9,
        getHasEverJoined: rpc.getHasEverJoined,
        sleep: async () => {
          if (++polls === 3) ac.abort();
        },
      },
      { pollMs: 1, signal: ac.signal },
      { onRpcError: () => rpcErrors++ },
    );
    expect(out).toEqual({ outcome: "aborted" });
    expect(rpcErrors).toBe(3);
  });
});
