"use client";
// Part 4: wallet-free user decryption with the demo key pair + Cole's signed permit (docs/part4.md, docs/part4-step0.md).
// No wallet, no window.ethereum, no signer: the SDK instance has only a read provider (public RPC fallback list) and
// the web relayer. The key pair and permit are parsed by @fhevm/sdk (parseSignedDecryptionPermit verifies the
// signature and that the permit is bound to this key pair), then decryptValues asks the Zama relayer. Before it asks,
// the SDK reads the on-chain ACL: a handle Cole may not decrypt (Drew's) is refused with AclUserDecryptionError.
// Browser-only; the SDK is loaded with dynamic import() (lib/fhe.ts loadSdkModules) when this is first called, i.e.
// after a tap. This instance is separate from the wallet-bound one of lib/fhe.ts getSdk (Join / Fund), so a connected
// wallet is not touched; it is kept (not disposed) so a dispose can never reach shared SDK state.
import { createPublicClient, custom, type Hex, type PublicClient } from "viem";
import { bscTestnet } from "viem/chains";
import type { ZamaSDK } from "@zama-fhe/sdk";
import { loadSdkModules, sdkChain } from "./fhe";
import { isRevert, publicClients } from "./rpc";
import { DEMO_CONTRACT, DEMO_PERMIT_URL } from "./demo-round6";
import { checkDemoPermit, type DemoPermitFile } from "./demo-permit";
import { demoError, type DemoWatch } from "./demo-payout";
import { e2eHooks } from "./e2e";

/** Time Zama gets before the attempt counts as "too slow" (the relayer's own timeout is set to the same). */
export const DEMO_TIMEOUT_MS = 60_000;

let filePromise: Promise<DemoPermitFile> | null = null;

/** Fetches the shipped permit file (cached once it loaded) and checks its scope and dates at `nowMs`. */
export async function loadDemoPermit(nowMs: number): Promise<DemoPermitFile> {
  // Default (same-origin) credentials: on a protected Vercel preview the request must carry the share / bypass cookie,
  // otherwise Vercel answers 302 to its cross-origin login and the fetch fails (CORS).
  filePromise ??= fetch(DEMO_PERMIT_URL)
    .then(async (r) => {
      if (!r.ok) throw demoError("other", `The demo permission file did not load (HTTP ${r.status}).`);
      return (await r.json()) as DemoPermitFile;
    })
    .catch((e) => {
      filePromise = null;
      throw e?.demoKind ? e : demoError("other", `The demo permission file did not load: ${e?.message ?? e}`);
    });
  const file = await filePromise;
  const check = checkDemoPermit(file, Math.floor(nowMs / 1000));
  if (!check.ok) throw demoError(check.reason === "permit expired" ? "expired" : "other", `Demo permission: ${check.reason}`);
  return file;
}

let demoSdk: ZamaSDK | null = null;

/** Attempts running now; every BSC testnet read of the demo SDK is reported to them (start / answered or not). */
const watches = new Set<DemoWatch>();
const bsc = {
  start: () => watches.forEach((w) => w.start()),
  end: (answered: boolean) => watches.forEach((w) => w.end(answered)),
};

let readClient: PublicClient | null = null;
/** The shared public RPC client, wrapped so the demo knows when the SDK is reading the ACL on BSC testnet. */
function demoReadClient(): PublicClient {
  readClient ??= createPublicClient({
    chain: bscTestnet,
    transport: custom(
      {
        request: async ({ method, params }) => {
          bsc.start();
          try {
            const r = await publicClients.client().request({ method, params } as never);
            bsc.end(true);
            return r;
          } catch (e) {
            bsc.end(isRevert(e)); // a revert is an answer from the chain
            throw e;
          }
        },
      },
      { retryCount: 0 },
    ),
  }) as PublicClient;
  return readClient;
}

/**
 * Decrypts `handles` (ExitFair handles) with the demo permit. Throws the SDK's own error (classify with lib/demo-payout.ts).
 * `watch` (optional) is told about the BSC testnet reads of this attempt, so a failure can name BSC testnet or Zama.
 */
export async function demoDecrypt(file: DemoPermitFile, handles: Hex[], watch?: DemoWatch): Promise<Record<string, bigint>> {
  if (watch) watches.add(watch);
  try {
    return await decrypt(file, handles);
  } finally {
    if (watch) watches.delete(watch);
  }
}

async function decrypt(file: DemoPermitFile, handles: Hex[]): Promise<Record<string, bigint>> {
  const m = await loadSdkModules();
  const mock = e2eHooks()?.demoDecrypt; // offline e2e build only (lib/e2e.ts); undefined in normal builds
  if (mock) {
    const out = await mock(handles, { signer: file.serializedPermit.signerAddress, contracts: file.serializedPermit.eip712.message.contractAddresses as string[] }, bsc);
    return Object.fromEntries(handles.map((h) => [h, BigInt(out[h] ?? out[h.toLowerCase()])]));
  }
  if (!demoSdk) {
    const chain = sdkChain(m.chains.bscTestnet);
    demoSdk = new m.core.ZamaSDK(
      m.core.createConfig({
        chains: [chain],
        provider: new m.viem.ViemProvider({ publicClient: demoReadClient() }),
        relayers: { [chain.id]: m.web.web({ timeout: DEMO_TIMEOUT_MS, offloadEncrypt: false }) },
      }),
    );
  }
  const relayer = demoSdk.relayer;
  const transportKeyPair = await relayer.parseTransportKeyPair(file.transportKeyPair);
  const signedPermit = await relayer.parseSignedDecryptionPermit({ serializedPermit: file.serializedPermit, transportKeyPair });
  const out = await relayer.decryptValues({ encryptedValues: handles, contractAddress: DEMO_CONTRACT, transportKeyPair, signedPermit });
  const values: Record<string, bigint> = {};
  out.forEach((v, i) => (values[handles[i]] = BigInt((v as { value: bigint | number | string }).value)));
  return values;
}
