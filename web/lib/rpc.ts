// Every public chain read goes through readChain() here. One readChain() call = one whole load: readRound()
// runs ALL its reads (currentRoundId, then getRound + participantCount) inside a single readChain(), so the limits
// below cover the whole round load, including the wallet fallback.
//
// 1. Public RPCs (config PUBLIC_RPC_URLS) through viem fallback(): http timeout 3 s, retryCount 0 (never the same
//    RPC twice for one request, straight to the next one; no retry of the whole list either), rank: false (no
//    background pings). Sticky: the RPC that last answered is tried first next time; one that failed at the
//    transport level (timeout, HTTP 429/5xx, network error) goes to the back for 60 s.
// 2. A contract revert is a real answer from the chain: no other RPC, no wallet fallback, surfaced as-is.
// 3. Only if every public RPC failed: the page's wallet (EIP-1193 provider), and only after a fresh eth_chainId
//    says it is on BSC testnet (97). On any other chain the wallet is never asked to read anything.
// 4. Budget per load: public phase 9 s (3 RPCs x 3 s), wallet eth_chainId check up to 1.5 s, the wallet read gets
//    the rest; the whole load settles (value or error) within READ_BUDGET_MS = 14 s < ROUND_LOAD_LIMIT_MS = 15 s.
//
// Pure (no React); unit-tested in test/rpc.test.ts with stubbed fetch / providers.
import { createPublicClient, custom, fallback, http, type EIP1193Provider, type PublicClient } from "viem";
import { bscTestnet } from "viem/chains";
import { CHAIN_ID, PUBLIC_RPC_URLS } from "./config";

/** Per-request timeout of each public RPC. */
export const RPC_TIMEOUT_MS = 3_000;
/** Time allowed for the public RPCs in one load (3 RPCs x 3 s); after it the wallet fallback still has time. */
export const PUBLIC_PHASE_MS = 9_000;
/** Time allowed for the wallet's eth_chainId check before a wallet read. */
export const WALLET_CHAIN_CHECK_MS = 1_500;
/** Hard upper bound for one readChain() call (= one whole round load), public + wallet. */
export const READ_BUDGET_MS = 14_000;
/** The product limit: the user sees the round or an error with Try again within this time. */
export const ROUND_LOAD_LIMIT_MS = 15_000;
/** How long an RPC that failed at the transport level is moved to the back of the list. */
export const DEMOTE_MS = 60_000;

/** All public RPCs (and the wallet, where allowed) failed. Classified as "rpc-down" (lib/errors.ts). */
export class RpcUnavailableError extends Error {
  exitfairKind = "rpc-down" as const;
  /** True when this is only withDeadline() running out of time (the read itself may still be running). */
  deadline = false;
  constructor(message: string, public cause?: unknown) {
    super(message);
    this.name = "RpcUnavailableError";
  }
}
const deadlineError = (message: string) => Object.assign(new RpcUnavailableError(message), { deadline: true });

/** Resolves/rejects like `p`, or rejects with RpcUnavailableError after `ms` (immediately if ms <= 0). */
export function withDeadline<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  if (ms <= 0) {
    p.catch(() => {});
    return Promise.reject(deadlineError(`${what}: timed out (no time left)`));
  }
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(deadlineError(`${what}: timed out after ${(ms / 1000).toFixed(1)} s`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

type Link = { name?: unknown; cause?: unknown; code?: unknown; message?: unknown; details?: unknown; data?: unknown; signature?: unknown; raw?: unknown };
const links = (e: unknown): Link[] => {
  const out: Link[] = [];
  let cur = e as Link | null;
  for (let i = 0; cur && typeof cur === "object" && i < 10; i++) {
    out.push(cur);
    if (cur.cause === cur) break;
    cur = cur.cause as Link | null;
  }
  return out;
};
const names = (e: unknown): string[] => links(e).flatMap((x) => (typeof x.name === "string" ? [x.name] : []));
const REVERT_TEXT = /execution reverted|\breverted\b|VM Exception while processing transaction: revert/i;

/**
 * True when the error is the contract reverting (a real answer from the chain): JSON-RPC code 3, an
 * "execution reverted" node message, viem's ExecutionRevertedError, or a ContractFunctionRevertedError that carries
 * revert data. (viem also wraps a bare "Internal error" on eth_call in ContractFunctionRevertedError, copying the node
 * message into `reason`; without revert data or a revert message that is an RPC failure, not a revert.)
 */
export function isRevert(e: unknown): boolean {
  return links(e).some(
    (x) =>
      x.code === 3 ||
      x.name === "ExecutionRevertedError" ||
      (x.name === "ContractFunctionRevertedError" && !!(x.data || x.signature || x.raw)) ||
      (typeof x.details === "string" && REVERT_TEXT.test(x.details)) ||
      (x.name !== "ContractFunctionRevertedError" && x.name !== "ContractFunctionExecutionError" && typeof x.message === "string" && REVERT_TEXT.test(x.message)),
  );
}

/** A real answer from the chain (a revert, or not found): asking another RPC or the wallet would not change it. */
export function isDefinitive(e: unknown): boolean {
  return isRevert(e) || names(e).some((x) => x === "TransactionReceiptNotFoundError" || x === "TransactionNotFoundError");
}

/**
 * fallback() shouldThrow: stop at a revert (do not ask the next RPC), plus viem's default rules (transaction
 * rejected -32003, user rejected 4001 / CAIP 5000, WalletConnect session settlement 7000).
 */
export function stopFallbackOn(e: Error): boolean {
  const code = (e as { code?: unknown }).code;
  return isRevert(e) || code === -32003 || code === 4001 || code === 5000 || code === 7000;
}

/** Transport-level failure (the RPC did not give a JSON-RPC answer): timeout, HTTP error status, network error. */
export function isTransportFailure(e: unknown): boolean {
  return names(e).some((x) => x === "HttpRequestError" || x === "TimeoutError");
}

export type PublicClients = {
  /** Client whose every request starts with the last RPC that answered (viem fallback, in order()). */
  client(): PublicClient;
  /** URLs in the order the next call will try them. */
  order(now?: number): string[];
};

/**
 * One viem fallback client per RPC order (created on first use, at most 3! = 6), so the RPC tried first can change
 * without probing: the RPC that answered last, then the other RPCs that have not failed recently (config order),
 * then the recently failed ones.
 * `fetchFn` is for tests only.
 */
export function makePublicClients(
  urls: readonly string[] = PUBLIC_RPC_URLS,
  opts: { timeoutMs?: number; demoteMs?: number; fetchFn?: typeof fetch } = {},
): PublicClients {
  const timeout = opts.timeoutMs ?? RPC_TIMEOUT_MS;
  const demoteMs = opts.demoteMs ?? DEMOTE_MS;
  const failedAt = new Map<string, number>();
  /** The RPC that answered last (sticky preference). */
  let lastGood: string | null = null;
  const byOrder = new Map<string, PublicClient>();
  const order = (now: number) => {
    const bad = (u: string) => {
      const t = failedAt.get(u);
      return t !== undefined && now - t <= demoteMs;
    };
    const good = urls.filter((u) => !bad(u));
    const first = lastGood && good.includes(lastGood) ? [lastGood] : [];
    return [...first, ...good.filter((u) => u !== lastGood || !first.length), ...urls.filter(bad)];
  };
  const clientFor = (list: string[]) => {
    const key = list.join(" ");
    let c = byOrder.get(key);
    if (c) return c;
    c = createPublicClient({
      chain: bscTestnet,
      transport: fallback(
        list.map((u) => http(u, { timeout, retryCount: 0, ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}) })),
        { rank: false, retryCount: 0, shouldThrow: stopFallbackOn },
      ),
    }) as PublicClient;
    (c.transport as unknown as { onResponse(fn: (r: { status: string; error?: unknown; transport: { value?: { url?: string } } }) => void): void }).onResponse(
      (r) => {
        const url = r.transport?.value?.url;
        if (!url) return;
        // A revert is an answer: that RPC works. A transport failure sends it to the back (and ends its stickiness).
        if (r.status === "success" || isRevert(r.error)) {
          failedAt.delete(url);
          lastGood = url;
        } else if (isTransportFailure(r.error)) {
          failedAt.set(url, Date.now());
          if (lastGood === url) lastGood = null;
        }
      },
    );
    byOrder.set(key, c);
    return c;
  };
  // One client for callers: every single JSON-RPC request picks its fallback order at the moment it is sent, so
  // within one multi-call read (readRound makes 3 calls) a hung RPC costs one timeout, not one per call.
  const dynamic = createPublicClient({
    chain: bscTestnet,
    transport: custom({ request: ({ method, params }) => clientFor(order(Date.now())).request({ method, params } as never) }, { retryCount: 0 }),
  }) as PublicClient;
  return {
    client: () => dynamic,
    order: (now = Date.now()) => order(now),
  };
}

// ------------------------------------------------------------------------------------------------- wallet reads

let walletProvider: EIP1193Provider | null = null;
/** Set by hooks/useWallet.ts when a wallet provider is found (null on unmount). */
export function setReadWallet(p: EIP1193Provider | null) {
  walletProvider = p;
}

const walletClients = new WeakMap<object, PublicClient>();
function walletClient(p: EIP1193Provider): PublicClient {
  let c = walletClients.get(p);
  if (!c) {
    c = createPublicClient({ chain: bscTestnet, transport: custom(p, { retryCount: 0 }) }) as PublicClient;
    walletClients.set(p, c);
  }
  return c;
}

export type ReadDeps = {
  publicClient: () => PublicClient;
  walletProvider: () => EIP1193Provider | null;
  walletClient: (p: EIP1193Provider) => PublicClient;
  publicMs: number;
  chainCheckMs: number;
  budgetMs: number;
};

export const publicClients = makePublicClients();

const defaultDeps: ReadDeps = {
  publicClient: () => publicClients.client(),
  walletProvider: () => walletProvider,
  walletClient,
  publicMs: PUBLIC_PHASE_MS,
  chainCheckMs: WALLET_CHAIN_CHECK_MS,
  budgetMs: READ_BUDGET_MS,
};

const firstLine = (e: unknown) => {
  const x = e as { shortMessage?: unknown; message?: unknown } | null;
  const m = (typeof x?.shortMessage === "string" && x.shortMessage) || (typeof x?.message === "string" && x.message) || String(e);
  return m.split("\n")[0].slice(0, 160);
};

/**
 * One whole load: runs `fn` (all of its reads) against the public RPCs; if they have not succeeded after the public
 * phase, the wallet (only on chain 97) also runs `fn`, racing the still-running public attempt - first success wins.
 * With no usable wallet the public attempt simply keeps its chance until the budget ends.
 * Always settles within deps.budgetMs. Reverts / not-found are passed through unchanged (no other RPC, no wallet).
 */
export async function readChain<T>(fn: (c: PublicClient) => Promise<T>, overrides: Partial<ReadDeps> = {}): Promise<T> {
  const d = { ...defaultDeps, ...overrides };
  const started = Date.now();
  const left = () => d.budgetMs - (Date.now() - started);
  const pub = fn(d.publicClient());
  pub.catch(() => {});
  let publicErr: unknown;
  /** The public attempt, if it was only cut by the phase deadline and is still running. */
  let stillRunning: Promise<T> | null = null;
  try {
    return await withDeadline(pub, Math.min(d.publicMs, d.budgetMs), "Public BSC testnet RPCs");
  } catch (e) {
    if (isDefinitive(e)) throw e;
    publicErr = e;
    if (e instanceof RpcUnavailableError && e.deadline) stillRunning = pub;
  }
  const down = (why: string, last?: unknown) =>
    new RpcUnavailableError(`No BSC testnet RPC answered (${firstLine(last ?? publicErr)}). ${why}`, last ?? publicErr);
  /** No usable wallet: give the running public attempt the rest of the budget, then fail clearly. */
  const publicOnly = async (why: string): Promise<T> => {
    if (!stillRunning) throw down(why);
    try {
      return await withDeadline(stillRunning, left(), "Public BSC testnet RPCs");
    } catch (e) {
      if (isDefinitive(e)) throw e;
      throw down(why, e);
    }
  };

  const p = d.walletProvider();
  if (!p) return publicOnly("No wallet to read through.");
  let chainId: number;
  try {
    chainId = Number(await withDeadline(p.request({ method: "eth_chainId" }) as Promise<unknown> as Promise<string>, Math.min(d.chainCheckMs, left()), "Wallet eth_chainId"));
  } catch {
    return publicOnly("The wallet did not say which network it is on, so it was not used.");
  }
  if (chainId !== CHAIN_ID) return publicOnly(`Your wallet is on chain ${chainId}, not BSC testnet (97), so it was not used.`);

  const viaWallet = fn(d.walletClient(p));
  viaWallet.catch(() => {});
  const attempts = stillRunning ? [viaWallet, stillRunning] : [viaWallet];
  try {
    return await withDeadline(Promise.any(attempts), left(), "Wallet RPC");
  } catch (e) {
    const errs = e instanceof AggregateError ? e.errors : [e];
    const answer = errs.find(isDefinitive);
    if (answer) throw answer;
    throw down(`Reading through your wallet failed too (${firstLine(errs[0])}).`);
  }
}
