// 2a, real SDK, decrypt with publicnode blocked (see test/fhe-network.test.ts for the setup and what is verified).
import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { ACL, expectBackupOnly, ephemeralWallet, hostReads, useBlockedPublicnode } from "./helpers/fhe-network";

describe("real Zama SDK, publicnode blocked: decrypt (app getSdk -> userDecrypt)", () => {
  const s = useBlockedPublicnode();
  it("the SDK's host-chain reads are answered by the backup RPC, then it reaches the relayer", async () => {
    const { userDecrypt } = await import("@/lib/fhe");
    // Well-formed fhEVM handle: 21-byte hash, index 0, chain id 97 (uint64), FHE type 2 (euint8), version 0.
    const handle = ("0x" + "ab".repeat(21) + "00" + "0000000000000061" + "02" + "00") as Hex;
    const w = ephemeralWallet();
    await userDecrypt(w.provider, w.address, [handle]).catch(() => {}); // fails later only at the (offline) relayer step
    expectBackupOnly(s.hits);
    const contracts = new Set(hostReads(s.hits).filter((h) => h.ok).map((h) => h.to));
    expect(contracts.has(ACL)).toBe(true);
    expect(s.relayer.some((u) => u.startsWith("https://relayer.testnet.zama.org/"))).toBe(true);
  }, 60_000);
});
