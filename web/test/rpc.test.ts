// Public RPC fallback (lib/rpc.ts): order, 4 s timeout, no retries, wallet fallback only on chain 97, hard deadline.
// fetch is stubbed per RPC host; the chain behind it is the same MockChain the offline Playwright suite uses.
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeErrorResult, type EIP1193Provider } from "viem";
import { exitFairAbi } from "@/lib/exitfair-abi";
import { ADD_CHAIN_PARAMS, PUBLIC_RPC_URLS } from "@/lib/config";
import { readRound, pendingWatchDeps } from "@/lib/chain";
import { classifyError } from "@/lib/errors";
import { watchPendingJoin } from "@/lib/pending-tx";
import {
  makePublicClients,
  PUBLIC_PHASE_MS,
  READ_BUDGET_MS,
  ROUND_LOAD_LIMIT_MS,
  RPC_TIMEOUT_MS,
  isDefinitive,
  isRevert,
  readChain,
  RpcUnavailableError,
  WALLET_CHAIN_CHECK_MS,
  type ReadDeps,
} from "@/lib/rpc";
import { MockChain } from "../e2e/mocks";

const [A, B, C] = PUBLIC_RPC_URLS;
type Mode = "ok" | "hang" | 429 | 500 | "rpc-error" | "revert";
/** Revert data of the contract's NoOpenRound() custom error. */
const REVERT_DATA = encodeErrorResult({ abi: exitFairAbi, errorName: "NoOpenRound" });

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
      mode === "rpc-error"
        ? { jsonrpc: "2.0", id: b.id, error: { code: -32603, message: "Internal error" } }
        : mode === "revert" && b.method === "eth_call"
          ? { jsonrpc: "2.0", id: b.id, error: { code: 3, message: "execution reverted", data: REVERT_DATA } }
          : chain.answer(b);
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

  it("the budget is real: 3 s per RPC, public phase 3 x 3 s, wallet still has time, whole load under 15 s", () => {
    expect(RPC_TIMEOUT_MS).toBe(3_000);
    expect(PUBLIC_PHASE_MS).toBe(3 * RPC_TIMEOUT_MS);
    expect(READ_BUDGET_MS - PUBLIC_PHASE_MS - WALLET_CHAIN_CHECK_MS).toBeGreaterThanOrEqual(3_000); // wallet read time
    expect(READ_BUDGET_MS).toBeLessThan(ROUND_LOAD_LIMIT_MS);
    expect(ROUND_LOAD_LIMIT_MS).toBe(15_000);
  });

  it("first RPC answers: round loads from it, the others are never called", async () => {
    const { d, hits } = deps({});
    expect((await readRound(d)).id).toBe(3n);
    expect(hits[A]).toBeGreaterThan(0);
    expect(hits[B]).toBeUndefined();
    expect(hits[C]).toBeUndefined();
  });

  it("first RPC hangs: round loads from the second after one 3 s timeout, then the hung RPC is tried last", async () => {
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

  it("first RPC hangs: the SECOND round load goes straight to the working RPC, the hanging one is not called at all", async () => {
    const { d, hits } = deps({ [A]: "hang" });
    await readRound(d); // first load: A times out once, B answers
    expect(hits[A]).toBe(1);
    for (const k of Object.keys(hits)) delete hits[k];
    const t0 = Date.now();
    expect((await readRound(d)).id).toBe(3n);
    expect(Date.now() - t0).toBeLessThan(1_000); // no timeout waited
    expect(hits[A]).toBeUndefined();
    expect(hits[B]).toBeGreaterThan(0);
  }, 15_000);

  it("sticky: the RPC that answered last is tried first; failed ones go to the back (also after their 60 s demotion)", async () => {
    const { d, pcs } = deps({ [A]: 500, [B]: 500 });
    expect((await readRound(d)).id).toBe(3n); // A and B fail, C answers
    expect(pcs.order()).toEqual([C, A, B]);
    expect(pcs.order(Date.now() + 61_000)).toEqual([C, A, B]); // demotion over, C still preferred (it last worked)
  });

  it("sticky RPC that later fails loses its place and goes to the back", async () => {
    const modes: Record<string, Mode> = { [A]: 500 };
    const { d, pcs, hits } = deps(modes);
    await readRound(d);
    expect(pcs.order()).toEqual([B, C, A]);
    modes[B] = 429;
    for (const k of Object.keys(hits)) delete hits[k];
    expect((await readRound(d)).id).toBe(3n);
    expect(hits[A]).toBeUndefined(); // still demoted
    expect(pcs.order()).toEqual([C, A, B]); // C answered last; A and B recently failed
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

  it("all 3 RPCs hang, wallet on chain 97: the WHOLE round load succeeds through the wallet in under 15 s", async () => {
    vi.useFakeTimers();
    const w = fakeWallet(new MockChain(), "0x61");
    const { d, hits } = deps({ [A]: "hang", [B]: "hang", [C]: "hang" }, w.provider);
    const p = readRound(d);
    p.catch(() => {});
    const ms = await settleTime(p);
    expect(ms).not.toBeNull();
    expect(ms!).toBeLessThan(ROUND_LOAD_LIMIT_MS);
    expect(ms!).toBeLessThanOrEqual(PUBLIC_PHASE_MS + 200); // public phase, then the wallet answers at once
    expect((await p).id).toBe(3n);
    expect(w.calls).toContain("eth_call");
    expect([hits[A], hits[B], hits[C]]).toEqual([1, 1, 1]); // each hung RPC tried once, no retries
  });

  it("all 3 RPCs hang, no wallet: error for the whole round load in under 15 s", async () => {
    vi.useFakeTimers();
    const { d } = deps({ [A]: "hang", [B]: "hang", [C]: "hang" });
    const p = readRound(d);
    p.catch(() => {});
    const ms = await settleTime(p);
    expect(ms!).toBeLessThanOrEqual(PUBLIC_PHASE_MS + 200);
    expect(ms!).toBeLessThan(ROUND_LOAD_LIMIT_MS);
    const e = await p.catch((x) => x);
    expect(e).toBeInstanceOf(RpcUnavailableError);
    expect(classifyError(e, "read")).toBe("rpc-down");
  });

  it("a long sequence of slow reads inside one load (each answered just under 3 s) is still cut at the 14 s budget", async () => {
    vi.useFakeTimers();
    // Every RPC answers every call after 2.9 s (never a timeout). Six sequential reads in one load would take
    // 17.4 s; the wallet (chain 97) hangs. The whole load must still settle within READ_BUDGET_MS < 15 s.
    const chain = new MockChain();
    const slow = (async (_i: RequestInfo | URL, init?: RequestInit) => {
      await new Promise((r) => setTimeout(r, 2_900));
      return new Response(JSON.stringify(chain.answer(JSON.parse(String(init?.body)))), { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const pcs = makePublicClients(PUBLIC_RPC_URLS, { fetchFn: slow });
    const hung = fakeWallet(chain, "0x61", { hang: true });
    const p = readChain(
      async (c) => {
        for (let i = 0; i < 6; i++) await c.getBlockNumber({ cacheTime: 0 });
        return "done";
      },
      { publicClient: () => pcs.client(), walletProvider: () => hung.provider },
    );
    p.catch(() => {});
    const ms = await settleTime(p);
    expect(ms!).toBeLessThanOrEqual(READ_BUDGET_MS);
    expect(ms!).toBeLessThan(ROUND_LOAD_LIMIT_MS);
    expect(await p.catch((e) => e)).toBeInstanceOf(RpcUnavailableError);
  });

  it("no usable wallet: a public read still running at the 9 s phase end keeps its chance until the budget (loads at ~10 s)", async () => {
    vi.useFakeTimers();
    // A and B hang (3 s each), C answers every call after 2 s: currentRoundId at 8 s, then getRound +
    // participantCount at 10 s - past the public phase. No wallet, so the load waits for C instead of failing.
    const chain = new MockChain();
    const f = fakeFetch(chain, { [A]: "hang", [B]: "hang" });
    const slowC = (async (i: RequestInfo | URL, init?: RequestInit) => {
      if (String(i).startsWith(C)) await new Promise((r) => setTimeout(r, 2_000));
      return f.fn(i, init);
    }) as typeof fetch;
    const pcs = makePublicClients(PUBLIC_RPC_URLS, { fetchFn: slowC });
    const p = readRound({ publicClient: () => pcs.client(), walletProvider: () => null });
    p.catch(() => {});
    const ms = await settleTime(p);
    expect((await p).id).toBe(3n);
    expect(ms!).toBeGreaterThan(PUBLIC_PHASE_MS);
    expect(ms!).toBeLessThanOrEqual(READ_BUDGET_MS);
  });

  it("wallet on 97 + a public read still running: the wallet read and the public read race, first success wins", async () => {
    vi.useFakeTimers();
    const chain = new MockChain();
    const f = fakeFetch(chain, { [A]: "hang", [B]: "hang" });
    const slowC = (async (i: RequestInfo | URL, init?: RequestInit) => {
      if (String(i).startsWith(C)) await new Promise((r) => setTimeout(r, 1_500));
      return f.fn(i, init);
    }) as typeof fetch;
    const pcs = makePublicClients(PUBLIC_RPC_URLS, { fetchFn: slowC });
    const w = fakeWallet(chain, "0x61", { hang: true }); // wallet never answers reads
    const p = readRound({ publicClient: () => pcs.client(), walletProvider: () => w.provider });
    p.catch(() => {});
    const ms = await settleTime(p);
    expect((await p).id).toBe(3n); // the public read won
    expect(ms!).toBeLessThanOrEqual(READ_BUDGET_MS);
    expect(w.calls).toContain("eth_call"); // the wallet was raced
  });

  it("every RPC hangs and the wallet (chain 97) hangs too: error within the 14 s budget", async () => {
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

  it("every RPC hangs, wallet on chain 1: error after the public phase (9 s), no wallet read", async () => {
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
        isTxKnown: rpc.isTxKnown,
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

  it("a failed tx lookup (all public RPCs down) throws instead of answering 'not found', so the check is not counted as dropped", async () => {
    const { d } = deps({ [A]: 500, [B]: 500, [C]: 500 }, null);
    const rpc = pendingWatchDeps(null, d);
    await expect(rpc.isTxKnown(`0x${"ab".repeat(32)}`)).rejects.toBeInstanceOf(RpcUnavailableError);
  });
});

describe("contract reverts are answers, not RPC failures", () => {
  it("a revert on the first RPC: not retried on another RPC, not sent to the wallet, surfaced as-is", async () => {
    const w = fakeWallet(new MockChain(), "0x61");
    const { d, hits, pcs } = deps({ [A]: "revert" }, w.provider);
    const e = await readRound(d).catch((x) => x);
    expect(e).not.toBeInstanceOf(RpcUnavailableError);
    expect(e.name).toBe("ContractFunctionExecutionError");
    expect(isRevert(e)).toBe(true);
    expect(isDefinitive(e)).toBe(true);
    expect(JSON.stringify(e.cause?.data ?? {})).toMatch(/NoOpenRound/); // decoded custom error kept
    expect(hits[A]).toBe(1);
    expect(hits[B]).toBeUndefined();
    expect(hits[C]).toBeUndefined();
    expect(w.calls).toEqual([]); // the wallet was never asked anything
    expect(pcs.order()[0]).toBe(A); // a revert does not demote the RPC: it answered
  });

  it("a bare 'execution reverted' (no data) is a revert too; an HTTP-level failure or 'Internal error' is not", () => {
    expect(isRevert({ name: "RpcRequestError", code: -32000, message: "execution reverted" })).toBe(true);
    expect(isRevert({ name: "ExecutionRevertedError" })).toBe(true);
    expect(isRevert({ name: "ContractFunctionRevertedError", reason: "Internal error" })).toBe(false);
    expect(isRevert({ name: "HttpRequestError", message: "HTTP request failed. Status: 500" })).toBe(false);
    expect(isRevert({ name: "InternalRpcError", code: -32603, message: "Internal error" })).toBe(false);
  });
});
