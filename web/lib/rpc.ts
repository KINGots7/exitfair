// Every public chain read goes through readChain() here.
//
// 1. Public RPCs (config PUBLIC_RPC_URLS) through viem fallback(): http timeout 4 s, no retries (neither per
//    transport nor for the whole fallback), no rank probing (no background pings). An RPC that failed at the
//    transport level (timeout, HTTP 429/5xx, network error) is tried LAST for the next 60 s, so one hanging RPC
//    costs 4 s once, not 4 s on every call.
// 2. Only if every public RPC failed: the page's wallet (EIP-1193 provider), and only after a fresh eth_chainId
//    says it is on BSC testnet (97). On any other chain the wallet is never asked to read anything.
// 3. A hard deadline: a readChain() call settles (value or error) within READ_BUDGET_MS = 12.5 s whatever the
//    RPCs do, so the user sees a result or a clear error in under 15 s.
//
// Pure (no React); unit-tested in test/rpc.test.ts with stubbed fetch / providers.
import { createPublicClient, custom, fallback, http, type EIP1193Provider, type PublicClient } from "viem";
import { bscTestnet } from "viem/chains";
import { CHAIN_ID, PUBLIC_RPC_URLS } from "./config";

/** Per-request timeout of each public RPC. */
export const RPC_TIMEOUT_MS = 4_000;
/** Time allowed for the public RPCs (one call can take up to 3 x 4 s; readRound() makes two in a row). */
export const PUBLIC_PHASE_MS = 8_500;
/** Time allowed for the wallet's eth_chainId check before a wallet read. */
export const WALLET_CHAIN_CHECK_MS = 2_000;
/** Hard upper bound for one readChain() call, public + wallet. Strictly under 15 s. */
export const READ_BUDGET_MS = 12_500;
/** How long an RPC that failed at the transport level is moved to the back of the list. */
export const DEMOTE_MS = 60_000;

/** All public RPCs (and the wallet, where allowed) failed. Classified as "rpc-down" (lib/errors.ts). */
export class RpcUnavailableError extends Error {
  exitfairKind = "rpc-down" as const;
  constructor(message: string, public cause?: unknown) {
    super(message);
    this.name = "RpcUnavailableError";
  }
}

/** Resolves/rejects like `p`, or rejects with RpcUnavailableError after `ms` (immediately if ms <= 0). */
export function withDeadline<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  if (ms <= 0) {
    p.catch(() => {});
    return Promise.reject(new RpcUnavailableError(`${what}: timed out (no time left)`));
  }
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new RpcUnavailableError(`${what}: timed out after ${(ms / 1000).toFixed(1)} s`)), ms);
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

type Link = { name?: unknown; cause?: unknown; data?: unknown; reason?: unknown; signature?: unknown; raw?: unknown };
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

/**
 * A real answer from the chain (not found / a decoded revert): asking another RPC or the wallet would not change it.
 * viem also labels a bare "internal error" on eth_call as ContractFunctionRevertedError, so a revert only counts
 * when it carries revert data (viem copies the node message into `reason`, so that alone proves nothing).
 */
export function isDefinitive(e: unknown): boolean {
  return links(e).some(
    (x) =>
      x.name === "TransactionReceiptNotFoundError" ||
      x.name === "TransactionNotFoundError" ||
      x.name === "ExecutionRevertedError" ||
      (x.name === "ContractFunctionRevertedError" && !!(x.data || x.signature || x.raw)),
  );
}

/** Transport-level failure (the RPC did not give a JSON-RPC answer): timeout, HTTP error status, network error. */
export function isTransportFailure(e: unknown): boolean {
  return names(e).some((x) => x === "HttpRequestError" || x === "TimeoutError");
}

export type PublicClients = {
  /** Client whose every request starts with the first RPC that has not failed recently (viem fallback, in order). */
  client(): PublicClient;
  /** URLs in the order the next call will try them. */
  order(now?: number): string[];
};

/**
 * One viem fallback client per RPC order (created on first use, at most 3! = 6), so the RPC tried first can change
 * without probing: RPCs that have not failed recently, in config order, then the recently failed ones.
 * `fetchFn` is for tests only.
 */
export function makePublicClients(
  urls: readonly string[] = PUBLIC_RPC_URLS,
  opts: { timeoutMs?: number; demoteMs?: number; fetchFn?: typeof fetch } = {},
): PublicClients {
  const timeout = opts.timeoutMs ?? RPC_TIMEOUT_MS;
  const demoteMs = opts.demoteMs ?? DEMOTE_MS;
  const failedAt = new Map<string, number>();
  const byOrder = new Map<string, PublicClient>();
  const order = (now: number) => {
    const bad = (u: string) => {
      const t = failedAt.get(u);
      return t !== undefined && now - t <= demoteMs;
    };
    return [...urls.filter((u) => !bad(u)), ...urls.filter(bad)];
  };
  const clientFor = (list: string[]) => {
    const key = list.join(" ");
    let c = byOrder.get(key);
    if (c) return c;
    c = createPublicClient({
      chain: bscTestnet,
      transport: fallback(
        list.map((u) => http(u, { timeout, retryCount: 0, ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}) })),
        { rank: false, retryCount: 0 },
      ),
    }) as PublicClient;
    (c.transport as unknown as { onResponse(fn: (r: { status: string; error?: unknown; transport: { value?: { url?: string } } }) => void): void }).onResponse(
      (r) => {
        const url = r.transport?.value?.url;
        if (!url) return;
        if (r.status === "success") failedAt.delete(url);
        else if (isTransportFailure(r.error)) failedAt.set(url, Date.now());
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
 * Runs `fn` against the public RPCs, then (only if all failed and the wallet is on chain 97) against the wallet.
 * Always settles within deps.budgetMs. Definitive answers (not found, reverted) are passed through unchanged.
 */
export async function readChain<T>(fn: (c: PublicClient) => Promise<T>, overrides: Partial<ReadDeps> = {}): Promise<T> {
  const d = { ...defaultDeps, ...overrides };
  const started = Date.now();
  const left = () => d.budgetMs - (Date.now() - started);
  let publicErr: unknown;
  try {
    return await withDeadline(fn(d.publicClient()), Math.min(d.publicMs, d.budgetMs), "Public BSC testnet RPCs");
  } catch (e) {
    if (isDefinitive(e)) throw e;
    publicErr = e;
  }
  const down = (why: string) => new RpcUnavailableError(`No BSC testnet RPC answered (${firstLine(publicErr)}). ${why}`, publicErr);

  const p = d.walletProvider();
  if (!p) throw down("No wallet to read through.");
  let chainId: number;
  try {
    chainId = Number(await withDeadline(p.request({ method: "eth_chainId" }) as Promise<unknown> as Promise<string>, Math.min(d.chainCheckMs, left()), "Wallet eth_chainId"));
  } catch {
    throw down("The wallet did not say which network it is on, so it was not used.");
  }
  if (chainId !== CHAIN_ID) throw down(`Your wallet is on chain ${chainId}, not BSC testnet (97), so it was not used.`);
  try {
    return await withDeadline(fn(d.walletClient(p)), left(), "Wallet RPC");
  } catch (e) {
    if (isDefinitive(e)) throw e;
    throw down(`Reading through your wallet failed too (${firstLine(e)}).`);
  }
}
