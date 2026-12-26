// Shared fixtures for test/fhe-network*.test.ts (see the comment at the top of test/fhe-network.test.ts).
import { afterEach, beforeEach, expect, vi } from "vitest";
import { decodeFunctionData, encodeAbiParameters, parseAbi, toFunctionSelector, type EIP1193Provider, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { PUBLIC_RPC_URLS } from "@/lib/config";

export const [PUBLICNODE, DATASEED] = PUBLIC_RPC_URLS;
export const ACL = "0x9adac873ae2f737af011f0778305cff0b220ac36";
export const INPUT_VERIFIER = "0xdd378841f0125656b97818d9d371e1027df4c424";
export const KMS = "0x1f7cad0c05fded5f988683adfdb4f242b310cdcb";
const NAMES: Record<string, string> = { [ACL]: "ACL", [INPUT_VERIFIER]: "InputVerifier", [KMS]: "KMSVerifier" };
const versionAbi = parseAbi(["function getVersion() pure returns (string)"]);
export const ACCOUNT = "0x4692A6D8eAd58ad8ef05B9DF8f7E28fA1B863E1d";

export type Hit = { host: string; method: string; to?: string; fn?: string; ok: boolean };

const CONTEXT_SIGNERS = toFunctionSelector("getContextSignersAndThresholdFromExtraData(bytes)");

/** Fake node for the backup RPC (just enough for the SDK's encrypt / decrypt preflight reads). */
function answer(method: string, params: unknown[]): unknown {
  if (method === "eth_chainId") return "0x61";
  if (method === "eth_blockNumber") return "0x1000";
  if (method === "eth_call") {
    const { to, data } = params[0] as { to: string; data: Hex };
    const name = NAMES[to.toLowerCase()];
    if (name && data.startsWith("0x0d8e6e2c")) return encodeAbiParameters([{ type: "string" }], [`${name} v0.2.0`]);
    if (data.startsWith(CONTEXT_SIGNERS))
      return encodeAbiParameters([{ type: "address[]" }, { type: "uint256" }], [["0x000000000000000000000000000000000000dEaD"], 1n]);
    return encodeAbiParameters([{ type: "uint256" }], [1n]);
  }
  throw new Error(`unhandled ${method}`);
}

export function stubFetch(hits: Hit[], relayer: string[]) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const origin = new URL(url).origin;
    if (!PUBLIC_RPC_URLS.includes(origin as (typeof PUBLIC_RPC_URLS)[number])) {
      relayer.push(url);
      return new Response("unavailable", { status: 503 });
    }
    const body = JSON.parse(String(init?.body ?? "{}"));
    const reqs = Array.isArray(body) ? body : [body];
    const meta = (r: { method: string; params?: unknown[] }) => {
      const p = (r.params?.[0] ?? {}) as { to?: string; data?: Hex };
      let fn: string | undefined;
      if (r.method === "eth_call" && p.data?.startsWith("0x0d8e6e2c")) fn = decodeFunctionData({ abi: versionAbi, data: p.data }).functionName;
      return { method: r.method, to: p.to?.toLowerCase(), fn };
    };
    if (origin === PUBLICNODE) {
      for (const r of reqs) hits.push({ host: origin, ...meta(r), ok: false });
      throw new TypeError("Failed to fetch"); // what a blocked host looks like to the page
    }
    if (origin !== DATASEED) {
      for (const r of reqs) hits.push({ host: origin, ...meta(r), ok: false });
      return new Response("unavailable", { status: 503 });
    }
    const out = reqs.map((r) => {
      hits.push({ host: origin, ...meta(r), ok: true });
      return { jsonrpc: "2.0", id: r.id, result: answer(r.method, r.params ?? []) };
    });
    return new Response(JSON.stringify(Array.isArray(body) ? out : out[0]), { status: 200, headers: { "content-type": "application/json" } });
  });
}

/** Wallet stand-in for the SDK's walletClient (signs the decrypt permit with a dummy signature, never sends). */
export const wallet = {
  async request({ method }: { method: string }) {
    if (method === "eth_chainId") return "0x61";
    if (method === "eth_accounts" || method === "eth_requestAccounts") return [ACCOUNT];
    if (method === "eth_signTypedData_v4") return ("0x" + "11".repeat(64) + "1b") as Hex; // well-formed (r, s, v); never valid for any key
    throw new Error(`wallet: unexpected ${method}`);
  },
  on() {},
  removeListener() {},
} as unknown as EIP1193Provider;


/**
 * Minimal in-memory indexedDB (open / objectStore get, put, delete, clear) - just what the SDK's credential store
 * uses. With `window` defined the SDK picks its browser IndexedDB store, which Node does not have.
 */
export function fakeIndexedDB() {
  const dbs = new Map<string, Map<string, Map<unknown, unknown>>>();
  const later = (fn: () => void) => setTimeout(fn, 0);
  return {
    open(name: string) {
      const stores = dbs.get(name) ?? new Map<string, Map<unknown, unknown>>();
      const fresh = !dbs.has(name);
      dbs.set(name, stores);
      const db = {
        objectStoreNames: { contains: (s: string) => stores.has(s) },
        createObjectStore: (s: string) => void stores.set(s, new Map()),
        close() {},
        transaction(storeName: string) {
          const tx: Record<string, unknown> = {
            objectStore() {
              const store = stores.get(storeName)!;
              const req = (fn: () => unknown) => {
                const r: Record<string, unknown> = {};
                later(() => {
                  r.result = fn();
                  (r.onsuccess as (() => void) | undefined)?.();
                  (tx.oncomplete as (() => void) | undefined)?.();
                });
                return r;
              };
              return {
                get: (k: unknown) => req(() => store.get(k)),
                put: (v: { key: unknown }) => req(() => void store.set(v.key, v)),
                delete: (k: unknown) => req(() => void store.delete(k)),
                clear: () => req(() => store.clear()),
              };
            },
          };
          return tx;
        },
      };
      const r: Record<string, unknown> = { result: db };
      later(() => {
        if (fresh) (r.onupgradeneeded as (() => void) | undefined)?.();
        (r.onsuccess as (() => void) | undefined)?.();
      });
      return r;
    },
  };
}

/** Per-test setup: window (lib/fhe.ts is browser-only), indexedDB, and the stubbed fetch. */
export function useBlockedPublicnode() {
  const state = { hits: [] as Hit[], relayer: [] as string[] };
  beforeEach(() => {
    vi.resetModules();
    state.hits = [];
    state.relayer = [];
    vi.stubGlobal("window", globalThis); // Node has fetch, no Worker: the web() relayer runs inline
    vi.stubGlobal("indexedDB", fakeIndexedDB());
    vi.stubGlobal("fetch", stubFetch(state.hits, state.relayer));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  return state;
}

export const hostReads = (hits: Hit[]) => hits.filter((h) => h.fn === "getVersion");

/** publicnode was tried and never answered; every getVersion read the SDK made was answered by the backup RPC. */
export function expectBackupOnly(hits: Hit[]) {
  expect(hits.some((h) => h.host === PUBLICNODE)).toBe(true);
  expect(hits.filter((h) => h.host === PUBLICNODE && h.ok)).toEqual([]);
  const ok = hostReads(hits).filter((h) => h.ok);
  expect(ok.length).toBeGreaterThan(0);
  expect(new Set(ok.map((h) => h.host))).toEqual(new Set([DATASEED]));
}

/**
 * Wallet stand-in backed by a THROWAWAY key generated in memory for this test run (random, never stored or
 * printed, holds nothing). The SDK recovers the signer of the decrypt permit, so a dummy signature is not enough.
 */
export function ephemeralWallet() {
  const acct = privateKeyToAccount(generatePrivateKey());
  const provider = {
    async request({ method, params }: { method: string; params?: unknown[] }) {
      if (method === "eth_chainId") return "0x61";
      if (method === "eth_accounts" || method === "eth_requestAccounts") return [acct.address];
      if (method === "eth_signTypedData_v4") {
        const data = JSON.parse(String(params?.[1]));
        const { EIP712Domain: _drop, ...types } = data.types;
        void _drop;
        return acct.signTypedData({ domain: data.domain, types, primaryType: data.primaryType, message: data.message });
      }
      throw new Error(`wallet: unexpected ${method}`);
    },
    on() {},
    removeListener() {},
  } as unknown as EIP1193Provider;
  return { address: acct.address, provider };
}
