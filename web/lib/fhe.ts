"use client";
// Browser-only wrapper around @zama-fhe/sdk. Every SDK import here is a dynamic import() executed from a
// client-side effect or click handler, so the SDK (and its embedded TFHE/KMS WASM) never runs during SSR
// and is split into its own lazily-loaded chunk.
import { createWalletClient, custom, type Address, type EIP1193Provider, type Hex } from "viem";
import { bscTestnet } from "viem/chains";
import type { ZamaSDK } from "@zama-fhe/sdk";
import { ENCRYPT_WORKER_URL, EXITFAIR_ADDRESS } from "./config";
import { isUserRejection as isRejection } from "./errors";
import { publicClients, type PublicClients } from "./rpc";
import { e2eHooks } from "./e2e";

type SdkModules = {
  core: typeof import("@zama-fhe/sdk");
  web: typeof import("@zama-fhe/sdk/web");
  viem: typeof import("@zama-fhe/sdk/viem");
  chains: typeof import("@zama-fhe/sdk/chains");
};

let modulesPromise: Promise<SdkModules> | null = null;

/** Loads the SDK entry points in the browser (cached). */
export function loadSdkModules(): Promise<SdkModules> {
  if (typeof window === "undefined") throw new Error("FHE SDK is browser-only");
  if (!modulesPromise) {
    const hooks = e2eHooks(); // offline e2e build only: count loads so a test can prove the SDK loads only after a tap
    if (hooks) hooks.sdkLoads = (hooks.sdkLoads ?? 0) + 1;
  }
  modulesPromise ??= Promise.all([
    import("@zama-fhe/sdk"),
    import("@zama-fhe/sdk/web"),
    import("@zama-fhe/sdk/viem"),
    import("@zama-fhe/sdk/chains"),
  ]).then(([core, web, viem, chains]) => ({ core, web, viem, chains }));
  modulesPromise.catch(() => (modulesPromise = null));
  return modulesPromise;
}

/**
 * EIP-1193 provider for the Zama SDK's own host-chain reads (`chain.network`). The SDK does NOT use the viem
 * publicClient for these: before every encrypt and decrypt it reads the ACL / InputVerifier / KMSVerifier
 * contracts (getVersion, ...) through `chain.network`, on the main thread and (forwarded over the worker boundary)
 * in the encrypt worker. A plain URL there would be a single point of failure, so every request goes through the
 * same public RPC fallback list as every other read (lib/rpc.ts: publicnode -> bnbchain dataseed -> drpc, 3 s
 * each, sticky preferred RPC, reverts are answers). @zama-fhe/sdk FheChain.network accepts `EIP1193Provider | string`.
 */
export function sdkNetwork(clients: PublicClients = publicClients): EIP1193Provider {
  const provider = {
    request: ({ method, params }: { method: string; params?: unknown }) => clients.client().request({ method, params } as never),
    // Never used by the SDK for reads (no subscriptions); present to satisfy the EIP-1193 shape.
    on: () => provider,
    removeListener: () => provider,
  };
  return provider as unknown as EIP1193Provider;
}

/** The SDK chain: the preset (relayer, ACL/KMS/InputVerifier addresses for chain 97) with `network` = sdkNetwork(). */
export function sdkChain<C extends { network: unknown }>(preset: C, clients: PublicClients = publicClients): C & { network: EIP1193Provider } {
  return { ...preset, network: sdkNetwork(clients) };
}

let cached: { key: string; sdk: ZamaSDK } | null = null;

/** One SDK instance per (wallet provider, account). Recreated when the account changes. */
export async function getSdk(ethereum: EIP1193Provider, account: Address): Promise<ZamaSDK> {
  const key = account.toLowerCase();
  if (cached?.key === key) return cached.sdk;
  const m = await loadSdkModules();
  cached?.sdk.dispose();
  // bscTestnet preset: relayerUrl https://relayer.testnet.zama.org (shared public testnet relayer, no API key),
  // ACL/KMS/InputVerifier addresses for chain 97. Only the RPC is overridden: the SDK's own host-chain reads go
  // through the public RPC fallback list (sdkNetwork), so a blocked publicnode does not break encrypt or decrypt.
  // (keyVerification stays the preset's Sepolia URL string: the SDK requires a string there, see sdkNetwork.)
  const chain = sdkChain(m.chains.bscTestnet);
  // Same public RPC fallback list as every other read (lib/rpc.ts).
  const publicClient = publicClients.client();
  const walletClient = createWalletClient({ account, chain: bscTestnet, transport: custom(ethereum) });
  const config = m.viem.createConfig({
    chains: [chain],
    publicClient,
    walletClient,
    relayers: {
      [chain.id]: m.web.web({
        timeout: 5 * 60_000,
        // Spawn the SDK's self-contained worker from a same-origin static URL (copied into public/ at build).
        offloadWorker: ENCRYPT_WORKER_URL,
      }),
    },
  });
  const sdk = new m.core.ZamaSDK(config);
  cached = { key, sdk };
  return sdk;
}

export function resetSdk() {
  cached?.sdk.dispose();
  cached = null;
}

export async function encryptMinBucket(ethereum: EIP1193Provider, account: Address, bucket: number) {
  const mock = e2eHooks()?.fhe; // offline e2e build only (lib/e2e.ts); undefined in normal builds
  if (mock) return mock.encrypt(account, bucket);
  const sdk = await getSdk(ethereum, account);
  const { encryptedValues, inputProof } = await sdk.encrypt({
    values: [{ value: BigInt(bucket), type: "euint8" }],
    contractAddress: EXITFAIR_ADDRESS,
    userAddress: account,
  });
  return { handle: encryptedValues[0] as Hex, inputProof: inputProof as Hex };
}

/** EIP-712 user decryption (the wallet is asked to sign a decrypt permit on first use). */
export async function userDecrypt(ethereum: EIP1193Provider, account: Address, handles: Hex[]) {
  const mock = e2eHooks()?.fhe; // offline e2e build only (lib/e2e.ts); undefined in normal builds
  if (mock) return mock.decrypt(account, handles);
  const sdk = await getSdk(ethereum, account);
  const out = await sdk.decryption.decryptValues(handles.map((h) => ({ encryptedValue: h, contractAddress: EXITFAIR_ADDRESS })));
  return out as Record<string, bigint | boolean | string>;
}

/**
 * Public decryption of the round's winner handle (the ONLY publicly decryptable handle in ExitFair) with its KMS
 * proof, for finalizePrice. Signer-independent (no wallet signature is asked); the SDK instance is the one bound
 * to the connected account, with the public RPC fallback list for its own reads (sdkNetwork).
 * Returns the cleartext bucket exactly as Zama returned it: the app never lets anyone type a price.
 */
export async function publicDecryptWinner(ethereum: EIP1193Provider, account: Address, winnerHandle: Hex): Promise<{ cleartext: number; proof: Hex }> {
  const mock = e2eHooks()?.fhe?.publicDecrypt; // offline e2e build only (lib/e2e.ts); undefined in normal builds
  const out = mock ? await mock([winnerHandle]) : await (await getSdk(ethereum, account)).decryption.decryptPublicValues([winnerHandle]);
  const values = out.clearValues as Record<string, unknown>;
  const raw = values[winnerHandle] ?? values[winnerHandle.toLowerCase()] ?? Object.values(values)[0];
  if (raw === undefined || raw === null) throw new Error("Zama returned no value for the winner handle");
  const n = BigInt(raw as bigint | string | number);
  if (n < 0n || n > 255n) throw new Error(`Zama returned an out-of-range price bucket (${n})`);
  return { cleartext: Number(n), proof: out.decryptionProof as Hex };
}

/** Classifies SDK errors for the UI. */
export async function classifySdkError(e: unknown): Promise<"rejected" | "retryable" | "fatal"> {
  const m = await loadSdkModules();
  if (e instanceof m.core.SigningRejectedError) return "rejected";
  if (isUserRejection(e)) return "rejected";
  if (m.core.isRetryable(e)) return "retryable";
  if (e instanceof m.core.RelayerRequestFailedError || e instanceof m.core.RpcRateLimitError) return "retryable";
  const msg = errorText(e).toLowerCase();
  if (/timeout|timed out|fetch|network|503|502|504|429|rate/.test(msg)) return "retryable";
  return "fatal";
}

export function isUserRejection(e: unknown): boolean {
  return isRejection(e);
}

export function errorText(e: unknown): string {
  if (e && typeof e === "object") {
    const any = e as { shortMessage?: string; message?: string };
    return any.shortMessage || any.message || String(e);
  }
  return String(e);
}
