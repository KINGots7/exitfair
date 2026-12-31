"use client";
// Part 4 Step 0: wallet-free user decryption with the demo key pair + Cole's signed permit (docs/part4-step0.md).
// No wallet, no window.ethereum, no signer: the SDK instance has only a read provider (public RPC fallback list) and
// the web relayer. The key pair and permit are parsed by @fhevm/sdk (parseSignedDecryptionPermit verifies the
// signature and that the permit is bound to this key pair), then decryptValues asks the Zama relayer.
// Browser-only; the SDK is loaded with dynamic import() (lib/fhe.ts loadSdkModules).
import type { Hex } from "viem";
import { loadSdkModules, sdkChain } from "./fhe";
import { publicClients } from "./rpc";
import { DEMO_CONTRACT } from "./demo-round6";
import type { DemoPermitFile } from "./demo-permit";

export type DemoDecryptResult =
  | { ok: true; values: Record<string, string> }
  | { ok: false; name: string; message: string; statusCode?: number };

/** Decrypts `handles` (all ExitFair handles) with the demo permit. Never throws: errors come back as data. */
export async function demoDecrypt(file: DemoPermitFile, handles: Hex[]): Promise<DemoDecryptResult> {
  const m = await loadSdkModules();
  const chain = sdkChain(m.chains.bscTestnet);
  const sdk = new m.core.ZamaSDK(
    m.core.createConfig({
      chains: [chain],
      provider: new m.viem.ViemProvider({ publicClient: publicClients.client() }),
      relayers: { [chain.id]: m.web.web({ timeout: 5 * 60_000, offloadEncrypt: false }) },
    }),
  );
  try {
    const relayer = sdk.relayer;
    const transportKeyPair = await relayer.parseTransportKeyPair(file.transportKeyPair);
    const signedPermit = await relayer.parseSignedDecryptionPermit({ serializedPermit: file.serializedPermit, transportKeyPair });
    const out = await relayer.decryptValues({ encryptedValues: handles, contractAddress: DEMO_CONTRACT, transportKeyPair, signedPermit });
    const values: Record<string, string> = {};
    out.forEach((v, i) => (values[handles[i]] = String((v as { value: unknown }).value)));
    return { ok: true, values };
  } catch (e) {
    const err = e as { name?: string; message?: string; statusCode?: number; status?: number };
    return { ok: false, name: err?.name ?? "Error", message: err?.message ?? String(e), statusCode: err?.statusCode ?? err?.status };
  } finally {
    sdk.dispose();
  }
}
