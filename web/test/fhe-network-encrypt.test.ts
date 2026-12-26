// 2a, real SDK, encrypt with publicnode blocked (see test/fhe-network.test.ts for the setup and what is verified).
import { describe, expect, it } from "vitest";
import { ACCOUNT, ACL, INPUT_VERIFIER, KMS, expectBackupOnly, hostReads, useBlockedPublicnode, wallet } from "./helpers/fhe-network";

describe("real Zama SDK, publicnode blocked: encrypt (app getSdk -> encryptMinBucket)", () => {
  const s = useBlockedPublicnode();
  it("the SDK's host-chain reads (ACL, InputVerifier, KMS getVersion) are answered by the backup RPC, then it reaches the relayer", async () => {
    const { encryptMinBucket } = await import("@/lib/fhe");
    await encryptMinBucket(wallet, ACCOUNT, 3).catch(() => {}); // fails later only at the (offline) relayer step
    expectBackupOnly(s.hits);
    const contracts = new Set(hostReads(s.hits).filter((h) => h.ok).map((h) => h.to));
    expect(contracts).toEqual(new Set([ACL, INPUT_VERIFIER, KMS]));
    // got past the host-chain reads: the next step (FHE key from the Zama relayer) was attempted
    expect(s.relayer.some((u) => u.startsWith("https://relayer.testnet.zama.org/"))).toBe(true);
  }, 60_000);
});
