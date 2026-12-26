import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { listRoot, verifiedClaim, verifyRoundList } from "@/lib/round-lists";
import { ROUND_LEAVES, ROUND_LEAVES_ROUND_ID, ROUND_LISTS } from "@/lib/round-leaves";
import record from "@/lib/step2-record.json";

const ROOTS: Record<string, Hex> = {
  "1": "0x4bb0ce85a650aeeebbd33807e1dd9193670f7828d92af91f8c630b9318778f1e",
  "2": "0x4bb0ce85a650aeeebbd33807e1dd9193670f7828d92af91f8c630b9318778f1e",
  "3": "0x8b306696158ae4b371e325ece89119efb1bf8a10bf075676858398f2b03be52c",
  "4": "0xa8a9bd473e42bcba72559e7a72c860c3bfc8af7d7dfdaaf149cdd15e6f6cc7f0",
};

describe("round lists stored by round id", () => {
  it("each stored list rebuilds its round's on-chain root", () => {
    for (const [id, root] of Object.entries(ROOTS)) expect(listRoot(ROUND_LISTS[id]), `round ${id}`).toBe(root);
  });
  it("Rounds 1 and 2 use the 5-leaf list of the step2 report", () => {
    expect(ROUND_LISTS["1"].map((l) => [l.address, l.claim.toString()])).toEqual(Object.values(record.merkle.leaves).map((l) => [l.address, l.claimSize]));
    expect(record.merkle.root).toBe(ROOTS["1"]);
  });
  it("Round 4 is still the live Join list", () => {
    expect(ROUND_LEAVES_ROUND_ID).toBe(4n);
    expect(ROUND_LISTS["4"]).toBe(ROUND_LEAVES);
  });
  it("verified only when the root matches; claims only from a verified list", () => {
    const ok = verifyRoundList(4n, ROOTS["4"]);
    expect(ok.status).toBe("verified");
    expect(verifiedClaim(ok, "0x1C4282bf1A0937d8253f1Dbe25331fbbE2644B19")).toBe(15_000_000n);
    const bad = verifyRoundList(3, ROOTS["4"]);
    expect(bad.status).toBe("mismatch");
    expect(verifiedClaim(bad, "0x4692A6D8eAd58ad8ef05B9DF8f7E28fA1B863E1d")).toBeNull();
    expect(verifyRoundList(99, ROOTS["4"]).status).toBe("no-list");
  });
});
