import { describe, expect, it } from "vitest";
import { getAddress, type Hex } from "viem";
import { listRoot, verifiedClaim, verifyRoundList } from "@/lib/round-lists";
import { joinListFor, ROUND_LEAVES, ROUND_LEAVES_ROUND_ID, ROUND_LISTS } from "@/lib/round-leaves";
import record from "@/lib/step2-record.json";

const ROOTS: Record<string, Hex> = {
  "1": "0x4bb0ce85a650aeeebbd33807e1dd9193670f7828d92af91f8c630b9318778f1e",
  "2": "0x4bb0ce85a650aeeebbd33807e1dd9193670f7828d92af91f8c630b9318778f1e",
  "3": "0x8b306696158ae4b371e325ece89119efb1bf8a10bf075676858398f2b03be52c",
  "4": "0xa8a9bd473e42bcba72559e7a72c860c3bfc8af7d7dfdaaf149cdd15e6f6cc7f0",
  "5": "0xb1a748fcc4192b71ee4089bffa12d42ae0365c493d9510b4d7ad16d7b3aa6928",
  "6": "0xb1a748fcc4192b71ee4089bffa12d42ae0365c493d9510b4d7ad16d7b3aa6928",
  "7": "0xb1a748fcc4192b71ee4089bffa12d42ae0365c493d9510b4d7ad16d7b3aa6928",
};
const ROUND5_EIGHTH = "0xFc9a6beaB775d1FBA9b6966F9346162ea2C2FbeE";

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
  it("Rounds 1-4 keep their exact lists (sizes and leaves unchanged)", () => {
    expect(ROUND_LISTS["1"]).toHaveLength(5);
    expect(ROUND_LISTS["2"]).toHaveLength(5);
    expect(ROUND_LISTS["3"]).toHaveLength(6);
    expect(ROUND_LISTS["4"]).toHaveLength(7);
    expect(ROUND_LISTS["2"]).toEqual(ROUND_LISTS["1"]);
    expect(ROUND_LISTS["3"].slice(0, 5)).toEqual(ROUND_LISTS["1"]);
    expect(ROUND_LISTS["4"].slice(0, 6)).toEqual(ROUND_LISTS["3"]);
  });
  it("Round 5 (prepared, not opened): the 7 Round 4 leaves in order + the 8th person with claim $1,500, exact root", () => {
    const r5 = ROUND_LISTS["5"];
    expect(r5).toHaveLength(8);
    expect(r5.slice(0, 7)).toEqual([...ROUND_LEAVES]);
    expect(getAddress(r5[7].address)).toBe(getAddress(ROUND5_EIGHTH));
    expect(r5[7].claim).toBe(15_000_000n);
    expect(listRoot(r5)).toBe(ROOTS["5"]);
    const ok = verifyRoundList(5n, ROOTS["5"]);
    expect(ok.status).toBe("verified");
    expect(verifiedClaim(ok, ROUND5_EIGHTH)).toBe(15_000_000n);
    expect(verifyRoundList(5n, ROOTS["4"]).status).toBe("mismatch");
    expect(verifyRoundList(4n, ROOTS["5"]).status).toBe("mismatch");
  });
  it("the Join flow picks its list by round id (Round 4 = ROUND_LEAVES, Round 5 = the 8-leaf list, unknown = empty)", () => {
    expect(joinListFor(4n)).toBe(ROUND_LEAVES);
    expect(joinListFor(5n)).toBe(ROUND_LISTS["5"]);
    expect(joinListFor("3")).toBe(ROUND_LISTS["3"]);
    expect(joinListFor(7n)).toBe(ROUND_LISTS["7"]);
    expect(joinListFor(99n)).toEqual([]);
  });
  it("Round 7 (prepared, not opened): same 8 people, order and claims as Round 6; verified against the Round 6 root", () => {
    expect(ROUND_LISTS["7"]).toEqual(ROUND_LISTS["6"]);
    expect(listRoot(ROUND_LISTS["7"])).toBe(ROOTS["7"]);
    const ok = verifyRoundList(7n, ROOTS["7"]);
    expect(ok.status).toBe("verified");
    expect(verifiedClaim(ok, ROUND5_EIGHTH)).toBe(15_000_000n);
    expect(verifyRoundList(7n, ROOTS["4"]).status).toBe("mismatch");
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
